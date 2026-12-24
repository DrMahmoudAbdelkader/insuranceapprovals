/**
 * sf-integrity.js — «سلامة بيانات نفقة الدولة» (State-fund ledger integrity + notes review)
 * ─────────────────────────────────────────────────────────────────────────────────────────────
 * Proves (or exposes) that the saved purchasings (audit_sf_service_lines) are exactly what the two SMC dashboards claim, and lets you
 * watch how the notes-date logic split each line over its real dispensing dates.
 *
 *   1. نظرة عامة     last verification per site (dashboard vs ledger, per card), run history, and the «ledger proof»
 *                    (Σ lines = Σ pieces = Σ daily table) which runs only when you press the button.
 *   2. الفروقات      every receipt whose ledger total differs from the dashboard, classified:
 *                      explained (SMC side):  EMPTY_PAGE (SMC lists a total but the page has no rows) · SMC_INTERNAL (SMC's page does not add up to SMC's list)
 *                      unexplained (ours):    UNREAD · LEDGER_GAP  -> re-read automatically by the next sync
 *   3. بحث عن فاتورة  by receipt number / decree number / national id: the dashboard total, the registry, and every ledger line with its split dates.
 *   4. مراجعة الملاحظات  the lines whose notes the parser interpreted (dates, quantities, rejected, flags). Mark as checked, or CORRECT the dates:
 *                    the correction is stored (audit_sf_notes_overrides) and the next sync rebuilds that line with your dates (value never changes).
 *
 * LOAD: every list is a paginated slice (25 / 50 / 100) read with filters and an index; nothing loads the 380k lines. Two heavy aggregates are on-demand buttons.
 * ACCESS: module id 'sfintegrity' (owner-granted in إدارة المستخدمين; features: override, review). The database enforces the same grants (sfi_can()).
 * Loader hook: window.loadSfIntegrity() · ready flag: window.sfIntegrityReady
 */
(function (global) {
    'use strict';
    const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
    const SECTION_ID = 'sfIntegritySection', MODULE_ID = 'sfintegrity', TITLE = 'سلامة بيانات نفقة الدولة';
    const AC = () => global.AccessControl;
    const canOverride = () => !!(AC() && AC().canUse(MODULE_ID, 'override'));
    const canReview = () => !!(AC() && AC().canUse(MODULE_ID, 'review'));
    const hdrs = () => (global.getHeaders ? global.getHeaders() : {});
    const $ = id => document.getElementById(id);
    const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const toast = (m, t) => { if (typeof global.showToast === 'function') global.showToast(m, t); else console.log('[toast]', t, m); };
    const num = v => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
    const money = v => v == null ? '—' : num(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const fmt = v => v == null ? '—' : num(v).toLocaleString('en-US');
    const day = v => (v ? String(v).slice(0, 10) : '—');
    const clean = s => String(s || '').replace(/[^A-Za-z0-9\u0600-\u06FF._-]/g, '').slice(0, 40);      // value inside an eq. filter: no way to inject extra filter syntax
    const ageH = ts => ts ? (Date.now() - new Date(ts).getTime()) / 36e5 : null;

    const FLAGS = {
        far_date_review: 'تاريخ بعيد (احتُسب — راجعه)', far_or_invalid_dropped: 'تاريخ غير صالح (أُهمل)', other_month: 'تواريخ في شهر آخر', stay_dates_ignored: 'تواريخ دخول/خروج (تُجاهلت)', day_list: 'قائمة أيام',
        fraction_ignored: 'كسر جرعة (تُجاهل)', out_of_window_dropped: 'خارج النطاق (أُهمل)', token_skipped_as_dose: 'اعتُبر جرعة وليس تاريخاً — راجعه', manual_override: 'تصحيح يدوي', undated_fallback: 'تاريخ غير مقروء — استُخدم تاريخ التسجيل',
    };
    const KINDS = { none: 'بلا تواريخ', qty: 'كميات بتواريخ', dates: 'تواريخ', rejected: 'مرفوضة' };
    const CLASSES = { EMPTY_PAGE: 'صفحة الفاتورة بلا بنود (SMC)', SMC_INTERNAL: 'مجموع بنود SMC ≠ إجماليها (SMC)', UNREAD: 'لم تُقرأ بعد', LEDGER_GAP: 'نقص عندنا — ستُقرأ تلقائياً' };

    const S = {
        tab: 'overview', size: 25, loading: false, overview: null, proof: null, stats: null,
        diffs: { page: 0, site: '', ex: 'un', klass: '', q: '', sort: 'dash_total.desc', rows: [], total: 0 },
        look: { q: '', page: 0, data: null },
        dups: { page: 0, from: new Date(Date.now() - 90 * 864e5).toISOString().slice(0, 10), to: new Date().toISOString().slice(0, 10), klass: '', state: 'open', cat: '', q: '', rows: [], total: 0, excess: 0, by: {} },
        rules: { page: 0, state: 'unreviewed', flag: '', q: '', rows: [], total: 0 },
        notes: { page: 0, kind: '', flag: '', state: 'unreviewed', q: '', from: '', to: '', changed: false, sort: 'main_date.desc', rows: [], total: 0, sel: new Set() },
    };

    /* ─── network ─── */
    async function rest(path, count) {
        const h = { ...hdrs() }; if (count) h.Prefer = 'count=exact';
        const r = await global.axios.get(`${SUPABASE_URL}/rest/v1/${path}`, { headers: h });
        let total = null; const cr = r.headers && (r.headers['content-range'] || r.headers['Content-Range']); if (cr) { const m = /\/(\d+)$/.exec(cr); if (m) total = Number(m[1]); }
        return { data: r.data || [], total };
    }
    async function rpc(name, body) { const r = await global.axios.post(`${SUPABASE_URL}/rest/v1/rpc/${name}`, body || {}, { headers: hdrs() }); return r.data; }
    const errText = e => (e && e.response && e.response.data && (e.response.data.message || e.response.data.error)) || (e && e.message) || 'خطأ';

    /* ─── shell ─── */
    const SHELL = `
<div dir="rtl" class="space-y-4" id="sfiBody">
  <div class="bg-white rounded-xl shadow p-4 flex flex-wrap items-center gap-3">
    <h2 class="text-xl font-bold text-gray-800"><i class="ri-shield-check-line"></i> ${TITLE}</h2>
    <div class="flex gap-1 mr-auto flex-wrap" id="sfiTabs"></div>
  </div>
  <div id="sfiMain"></div>
  <div id="sfiModal" class="hidden fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4"></div>
</div>`;
    const TABS = [['overview', 'نظرة عامة'], ['diffs', 'الفروقات مع اللوحة'], ['lookup', 'بحث عن فاتورة'], ['notes', 'مراجعة الملاحظات'], ['rules', 'قواعد الملاحظات'], ['dups', 'تكرار الفوترة']];

    function ensureSection() {
        let sec = $(SECTION_ID);
        if (!sec) {
            const main = document.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen') || document.querySelector('main .flex-1') || document.querySelector('main') || document.body;
            sec = document.createElement('div'); sec.id = SECTION_ID; sec.className = 'section hidden'; main.appendChild(sec);
        }
        return sec;
    }
    function mountShell(sec) {
        if (!sec.querySelector('#sfiBody')) sec.innerHTML = SHELL;
        if (!sec.dataset.sfiWired) { wire(sec); sec.dataset.sfiWired = '1'; }
    }
    function renderTabs() {
        $('sfiTabs').innerHTML = TABS.map(([k, l]) => `<button data-act="tab" data-tab="${k}" class="px-3 py-1.5 rounded-lg text-sm ${S.tab === k ? 'bg-indigo-600 text-white' : 'bg-gray-100 text-gray-700 hover:bg-gray-200'}">${l}</button>`).join('');
    }
    function badge(txt, cls) { return `<span class="inline-block px-2 py-0.5 rounded text-xs ${cls}">${esc(txt)}</span>`; }
    const okB = '<span class="text-emerald-700">✔ مطابق</span>', badB = '<span class="text-rose-700 font-bold">✘ غير مطابق</span>';
    function pager(p, total, act) {
        const pages = Math.max(1, Math.ceil(total / S.size));
        return `<div class="flex items-center gap-2 text-sm mt-3"><span>${fmt(total)} سجل</span>
          <button data-act="${act}" data-d="-1" class="px-2 py-1 bg-gray-100 rounded" ${p <= 0 ? 'disabled' : ''}>السابق</button>
          <span>${p + 1} / ${pages}</span>
          <button data-act="${act}" data-d="1" class="px-2 py-1 bg-gray-100 rounded" ${p + 1 >= pages ? 'disabled' : ''}>التالي</button>
          <select data-act="size" class="border rounded px-1 py-1">${[25, 50, 100].map(n => `<option value="${n}" ${S.size === n ? 'selected' : ''}>${n}</option>`).join('')}</select></div>`;
    }

    /* ─── 1. overview ─── */
    async function loadOverview() {
        $('sfiMain').innerHTML = '<div class="bg-white rounded-xl shadow p-6 text-gray-400">جاري التحميل…</div>';
        try { S.overview = await rpc('sfi_overview'); } catch (e) { $('sfiMain').innerHTML = `<div class="bg-white rounded-xl shadow p-6 text-rose-700">${esc(errText(e))}</div>`; return; }
        renderOverview();
    }
    function siteCard(site, s, lastOk) {
        const name = site === 'new' ? 'الموقع الجديد' : 'الموقع القديم';
        if (!s) return `<div class="bg-white rounded-xl shadow p-4"><b>${name}</b><div class="text-gray-400 mt-2">لا توجد مزامنة مسجلة.</div></div>`;
        const age = ageH(lastOk), stale = age == null || age > 36;
        const cards = s.cards && typeof s.cards === 'object' ? s.cards : {};
        const rows = Object.keys(cards).filter(k => !k.startsWith('_')).sort().map(k => {
            const c = cards[k] || {}, miss = num(c.missing) - num(c.explained_missing), diff = num(c.mismatched) - num(c.explained_mismatched);
            return `<tr class="border-t"><td class="p-1 font-mono">${esc(k)}</td><td class="p-1">${fmt(c.dash_receipts)}</td><td class="p-1">${fmt(c.ledger_receipts)}</td><td class="p-1">${money(c.dash_value)}</td><td class="p-1">${money(c.ledger_value)}</td>
              <td class="p-1 ${miss ? 'text-rose-700 font-bold' : ''}">${fmt(miss)}</td><td class="p-1 ${diff ? 'text-rose-700 font-bold' : ''}">${fmt(diff)}</td><td class="p-1 text-amber-700">${fmt(num(c.explained_missing) + num(c.explained_mismatched))}</td></tr>`;
        }).join('');
        const ex = cards._explained || {};
        return `<div class="bg-white rounded-xl shadow p-4"><div class="flex items-center gap-2"><b>${name}</b>
            ${s.verified ? badge('اللوحة = الدفتر', 'bg-emerald-100 text-emerald-800') : badge('فروقات غير مفسّرة', 'bg-rose-100 text-rose-800')}
            ${stale ? badge('المزامنة قديمة (> 36 ساعة)', 'bg-amber-100 text-amber-800') : ''}</div>
          <div class="text-xs text-gray-500 mt-1">آخر تشغيل: ${esc(day(s.run_at))} · الحالة: ${esc(s.status)} · آخر نجاح: ${esc(lastOk ? String(lastOk).replace('T', ' ').slice(0, 16) : '—')}</div>
          <div class="text-sm mt-2">Σ الفروق غير المفسّرة: <b class="${num(s.verify_diff) ? 'text-rose-700' : 'text-emerald-700'}">${money(s.verify_diff)}</b>
            ${ex.receipts ? ` · مفسّرة (جانب SMC): <b class="text-amber-700">${fmt(ex.receipts)}</b> فاتورة بقيمة ${money(ex.value)}` : ''}</div>
          ${s.error ? `<div class="text-xs text-rose-700 mt-1">${esc(s.error)}</div>` : ''}
          <div class="overflow-x-auto mt-2"><table class="w-full text-xs"><thead class="bg-gray-50"><tr><th class="p-1 text-right">البطاقة</th><th class="p-1 text-right">فواتير اللوحة</th><th class="p-1 text-right">فواتير الدفتر</th><th class="p-1 text-right">قيمة اللوحة</th><th class="p-1 text-right">قيمة الدفتر</th><th class="p-1 text-right">ناقصة</th><th class="p-1 text-right">مختلفة</th><th class="p-1 text-right">مفسّرة</th></tr></thead><tbody>${rows || '<tr><td colspan="8" class="p-2 text-gray-400">لا تفاصيل بطاقات</td></tr>'}</tbody></table></div></div>`;
    }
    function renderOverview() {
        const o = S.overview || {}, meta = o.meta || {}, P = S.proof;
        const proof = P ? `<div class="mt-2 text-sm">${P.ok ? okB : badB} — Σ الأسطر <b>${money(P.sum_lines)}</b> = Σ القطع <b>${money(P.sum_pieces)}</b> = Σ الجدول اليومي <b>${money(P.sum_daily)}</b>
            · ${fmt(P.lines)} سطر / ${fmt(P.pieces)} قطعة · أسطر لا يساوي مجموع قطعها قيمتها: <b class="${P.lines_not_adding_up ? 'text-rose-700' : ''}">${fmt(P.lines_not_adding_up)}</b></div>` : '';
        const hist = (o.history || []).map(h => `<tr class="border-t"><td class="p-1">${esc(String(h.run_at).replace('T', ' ').slice(0, 16))}</td><td class="p-1">${esc(h.site)}</td><td class="p-1">${esc(h.status)}</td><td class="p-1">${h.verified ? '✔' : '✘'}</td><td class="p-1">${money(h.verify_diff)}</td><td class="p-1">${fmt(h.receipts_new)} / ${fmt(h.receipts_changed)} / ${fmt(h.receipts_removed)}</td></tr>`).join('');
        const dif = (o.diffs || []).map(d => `<tr class="border-t"><td class="p-1">${esc(d.site)}</td><td class="p-1">${esc(CLASSES[d.class] || d.class)}</td><td class="p-1">${d.explained ? badge('مفسّر', 'bg-amber-100 text-amber-800') : badge('غير مفسّر', 'bg-rose-100 text-rose-800')}</td><td class="p-1">${fmt(d.n)}</td><td class="p-1">${money(d.value)}</td></tr>`).join('');
        $('sfiMain').innerHTML = `<div class="space-y-4">
          <div class="grid md:grid-cols-2 gap-4">${siteCard('new', (o.sites || {}).new, (o.last_ok || {}).new)}${siteCard('old', (o.sites || {}).old, (o.last_ok || {}).old)}</div>
          <div class="bg-white rounded-xl shadow p-4"><div class="flex items-center gap-3 flex-wrap"><b>إثبات الدفتر</b>
              <span class="text-xs text-gray-500">الدفتر: ${fmt(meta.lines)} سطر · ${money(meta.total)} ج.م · آخر تحديث ${esc(day(meta.built_at))}</span>
              <button data-act="proof" class="px-3 py-1 bg-indigo-600 text-white rounded text-sm mr-auto">تشغيل الإثبات الآن</button></div>${proof}
            <div class="text-xs text-gray-500 mt-1">يقارن ثلاثة مجاميع مستقلة؛ يجب أن تتطابق تماماً. يعمل عند الضغط فقط لأنه يمسح الجدول كله.</div></div>
          <div class="grid md:grid-cols-2 gap-4">
            <div class="bg-white rounded-xl shadow p-4"><b>الفروقات الحالية حسب التصنيف</b><table class="w-full text-sm mt-2"><thead class="bg-gray-50"><tr><th class="p-1 text-right">الموقع</th><th class="p-1 text-right">التصنيف</th><th class="p-1 text-right">الحالة</th><th class="p-1 text-right">العدد</th><th class="p-1 text-right">Σ|الفرق|</th></tr></thead><tbody>${dif || '<tr><td colspan="5" class="p-2 text-emerald-700">لا فروقات</td></tr>'}</tbody></table>
              <div class="text-xs text-gray-500 mt-2">Σ اللوحة = Σ الدفتر + Σ المفسّر + Σ غير المفسّر. المفسّر = سببه جانب SMC ولا يمكن للدفتر إصلاحه، لكنه مسجّل ومعروض هنا.</div></div>
            <div class="bg-white rounded-xl shadow p-4"><b>آخر 20 تشغيلاً</b><div class="overflow-x-auto"><table class="w-full text-xs mt-2"><thead class="bg-gray-50"><tr><th class="p-1 text-right">الوقت</th><th class="p-1 text-right">الموقع</th><th class="p-1 text-right">الحالة</th><th class="p-1 text-right">مطابق</th><th class="p-1 text-right">فرق</th><th class="p-1 text-right">جديد/معدّل/محذوف</th></tr></thead><tbody>${hist}</tbody></table></div></div></div></div>`;
    }
    async function runProof() {
        const b = document.querySelector('[data-act="proof"]'); if (b) { b.disabled = true; b.textContent = 'جاري الحساب…'; }
        try { S.proof = await rpc('sfi_ledger_proof'); } catch (e) { toast('تعذّر الإثبات: ' + errText(e), 'error'); }
        renderOverview();
    }

    /* ─── 2. differences ─── */
    async function loadDiffs() {
        const D = S.diffs, f = [];
        if (D.site) f.push(`site=eq.${D.site}`);
        if (D.ex === 'un') f.push('explained=eq.false'); else if (D.ex === 'ex') f.push('explained=eq.true');
        if (D.klass) f.push(`class=eq.${clean(D.klass)}`);
        const q = clean(D.q); if (q) f.push(`or=(receipt_id.eq.${q},decree_number.eq.${q})`);
        const path = `sfi_verify_diffs?select=*&${f.join('&')}&order=${D.sort},receipt_id.asc&limit=${S.size}&offset=${D.page * S.size}`;
        try { const r = await rest(path, true); D.rows = r.data; D.total = r.total == null ? r.data.length : r.total; } catch (e) { toast(errText(e), 'error'); }
        renderDiffs();
    }
    function renderDiffs() {
        const D = S.diffs;
        const sel = (id, opts, v) => `<select id="${id}" data-act="dfilter" class="border rounded px-2 py-1 text-sm">${opts.map(([k, l]) => `<option value="${k}" ${v === k ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
        const rows = D.rows.map(r => `<tr class="border-t hover:bg-gray-50"><td class="p-2">${esc(r.site)}</td><td class="p-2 font-mono"><a href="#" data-act="gotolook" data-q="${esc(r.receipt_id)}" class="text-indigo-700">${esc(r.receipt_id)}</a></td><td class="p-2 font-mono">${esc(r.decree_number)}</td><td class="p-2">${esc(r.card)}</td>
            <td class="p-2">${money(r.dash_total)}</td><td class="p-2">${money(r.ledger_value)}</td><td class="p-2 ${num(r.dash_total) - num(r.ledger_value) ? 'font-bold' : ''}">${money(num(r.dash_total) - num(r.ledger_value))}</td>
            <td class="p-2">${fmt(r.items_count)}</td><td class="p-2">${r.explained ? badge('مفسّر', 'bg-amber-100 text-amber-800') : badge('غير مفسّر', 'bg-rose-100 text-rose-800')} <span class="text-xs">${esc(CLASSES[r.class] || r.class)}</span></td><td class="p-2 text-xs text-gray-600">${esc(r.why)}</td></tr>`).join('');
        $('sfiMain').innerHTML = `<div class="bg-white rounded-xl shadow p-4"><div class="flex flex-wrap gap-2 items-center mb-3">
            ${sel('sfiDSite', [['', 'كل المواقع'], ['new', 'الجديد'], ['old', 'القديم']], D.site)}${sel('sfiDEx', [['un', 'غير المفسّرة'], ['ex', 'المفسّرة (SMC)'], ['all', 'الكل']], D.ex)}
            ${sel('sfiDClass', [['', 'كل التصنيفات'], ...Object.entries(CLASSES)], D.klass)}${sel('sfiDSort', [['dash_total.desc', 'الأعلى قيمة'], ['dash_total.asc', 'الأقل قيمة'], ['checked_at.desc', 'الأحدث فحصاً']], D.sort)}
            <input id="sfiDQ" data-act="dfilter" class="border rounded px-2 py-1 text-sm" placeholder="رقم فاتورة أو قرار" value="${esc(D.q)}"></div>
          <div class="overflow-x-auto"><table class="w-full text-sm"><thead class="bg-gray-50"><tr><th class="p-2 text-right">الموقع</th><th class="p-2 text-right">الفاتورة</th><th class="p-2 text-right">القرار</th><th class="p-2 text-right">البطاقة</th><th class="p-2 text-right">اللوحة</th><th class="p-2 text-right">الدفتر</th><th class="p-2 text-right">الفرق</th><th class="p-2 text-right">بنود الصفحة</th><th class="p-2 text-right">التصنيف</th><th class="p-2 text-right">السبب</th></tr></thead>
            <tbody>${rows || '<tr><td colspan="10" class="p-4 text-emerald-700">لا توجد فروقات بهذا الفلتر</td></tr>'}</tbody></table></div>${pager(D.page, D.total, 'dpage')}</div>`;
    }

    /* ─── 3. lookup ─── */
    async function doLookup() {
        const L = S.look; if (!clean(L.q)) { renderLookup(); return; }
        $('sfiMain').querySelector('#sfiLookRes') && ($('sfiLookRes').innerHTML = '<div class="text-gray-400 p-4">جاري البحث…</div>');
        try { L.data = await rpc('sfi_receipt_lookup', { p_q: clean(L.q), p_offset: L.page * S.size, p_limit: S.size }); } catch (e) { toast(errText(e), 'error'); L.data = null; }
        renderLookup();
    }
    function renderLookup() {
        const L = S.look, d = L.data;
        let body = '<div class="text-gray-400 p-4">اكتب رقم فاتورة أو رقم قرار أو رقماً قومياً ثم ابحث.</div>';
        if (d) {
            const regs = (d.registry || []).map(r => `<tr class="border-t"><td class="p-1">${esc(r.source_site)}</td><td class="p-1 font-mono">${esc(r.receipt_id)}</td><td class="p-1 font-mono">${esc(r.decree_number)}</td><td class="p-1">${esc(r.status)} ${esc(r.card || '')}</td><td class="p-1">${money(r.receipt_value)}</td><td class="p-1">${fmt(r.items_count)}</td><td class="p-1">${money(r.items_value)}</td><td class="p-1">${esc(day(r.registered_at))}</td><td class="p-1 text-xs">${esc(r.note || '')}${r.removed_at ? ' · محذوفة ' + esc(r.removed_at) : ''}</td></tr>`).join('');
            const sums = {}; (d.lines || []).forEach(l => { if (!l.removed_at) sums[l.receipt_id] = (sums[l.receipt_id] || 0) + num(l.line_value); });
            const lines = (d.lines || []).map(l => {
                const reg = (d.registry || []).find(r => r.receipt_id === l.receipt_id);
                const ch = (l.pieces || []).map(p => `<span class="inline-block bg-indigo-50 text-indigo-800 rounded px-1 ml-1 text-xs">${esc(day(p.d))}: ${money(p.v)}</span>`).join('');
                const fl = (l.flags || []).map(f => badge(FLAGS[f] || f, 'bg-amber-100 text-amber-800')).join(' ');
                return `<tr class="border-t ${l.removed_at ? 'opacity-50' : ''}"><td class="p-1 font-mono">${esc(l.receipt_id)}</td><td class="p-1">${esc(l.item_name)}</td><td class="p-1">${esc(day(l.main_date))}</td><td class="p-1">${fmt(l.quantity)}</td><td class="p-1">${money(l.line_value)}</td>
                  <td class="p-1">${ch}</td><td class="p-1 text-xs" title="${esc(l.notes || '')}">${esc(String(l.notes || '').slice(0, 60))} ${fl}</td>
                  <td class="p-1">${l.removed_at ? badge('محذوف', 'bg-gray-200 text-gray-700') : (canOverride() && l.notes != null ? `<button data-act="editdates" data-key="${esc(l.line_key)}" data-main="${esc(day(l.main_date))}" data-dates="${esc((l.pieces || []).map(p => day(p.d)).join(','))}" class="text-indigo-700 text-xs">تصحيح التواريخ</button>` : '')}</td></tr>`;
            }).join('');
            const cmp = Object.keys(sums).map(rid => { const reg = (d.registry || []).find(r => r.receipt_id === rid); if (!reg || reg.receipt_value == null) return ''; const df = num(reg.receipt_value) - sums[rid]; return `<span class="ml-3 text-sm">فاتورة <b>${esc(rid)}</b>: اللوحة ${money(reg.receipt_value)} − الدفتر ${money(sums[rid])} = <b class="${Math.abs(df) > 0.5 ? 'text-rose-700' : 'text-emerald-700'}">${money(df)}</b></span>`; }).join('');
            body = `<div class="overflow-x-auto"><div class="font-bold mb-1">سجل الفواتير (آخر قراءة)</div><table class="w-full text-xs"><thead class="bg-gray-50"><tr><th class="p-1 text-right">الموقع</th><th class="p-1 text-right">الفاتورة</th><th class="p-1 text-right">القرار</th><th class="p-1 text-right">الحالة</th><th class="p-1 text-right">إجمالي اللوحة</th><th class="p-1 text-right">بنود</th><th class="p-1 text-right">مجموع البنود</th><th class="p-1 text-right">تاريخ التسجيل</th><th class="p-1 text-right">ملاحظة</th></tr></thead><tbody>${regs || '<tr><td colspan="9" class="p-2 text-gray-400">لا شيء في السجل</td></tr>'}</tbody></table></div>
              <div class="my-2">${cmp}</div>
              <div class="overflow-x-auto"><div class="font-bold mb-1">أسطر الدفتر وتقسيمها على تواريخ الصرف</div><table class="w-full text-xs"><thead class="bg-gray-50"><tr><th class="p-1 text-right">الفاتورة</th><th class="p-1 text-right">الصنف</th><th class="p-1 text-right">تاريخ الصرف الأساسي</th><th class="p-1 text-right">الكمية</th><th class="p-1 text-right">قيمة السطر</th><th class="p-1 text-right">التقسيم على التواريخ</th><th class="p-1 text-right">الملاحظات</th><th class="p-1"></th></tr></thead><tbody>${lines || '<tr><td colspan="8" class="p-2 text-gray-400">لا أسطر</td></tr>'}</tbody></table></div>${pager(L.page, d.total || 0, 'lpage')}`;
        }
        $('sfiMain').innerHTML = `<div class="bg-white rounded-xl shadow p-4"><div class="flex gap-2 mb-3"><input id="sfiLQ" class="border rounded px-2 py-1 flex-1" placeholder="رقم الفاتورة / رقم القرار / الرقم القومي" value="${esc(L.q)}"><button data-act="lookup" class="px-3 py-1 bg-indigo-600 text-white rounded">بحث</button></div><div id="sfiLookRes">${body}</div></div>`;
    }

    /* ─── 4. notes review ─── */
    async function loadNotes() {
        const N = S.notes, f = ['removed_at=is.null'];
        if (N.kind) f.push(`kind=eq.${clean(N.kind)}`); if (N.flag) f.push(`flags=cs.{${clean(N.flag)}}`); if (N.state) f.push(`review_state=eq.${clean(N.state)}`);
        if (N.from) f.push(`main_date=gte.${clean(N.from)}`); if (N.to) f.push(`main_date=lte.${clean(N.to)}`);
        const q = clean(N.q); if (q) f.push(`or=(receipt_id.eq.${q},patient_id.eq.${q},decree_number.eq.${q})`);
        const path = `audit_sf_line_notes?select=line_key,receipt_id,decree_number,patient_id,item_name,main_date,quantity,line_value,notes,kind,flags,dates,date_raw,review_state,reviewed_dates&${f.join('&')}&order=${N.sort},line_key.asc&limit=${S.size}&offset=${N.page * S.size}`;
        try { const r = await rest(path, true); N.rows = r.data; N.total = r.total == null ? r.data.length : r.total; } catch (e) { toast(errText(e), 'error'); }
        renderNotes();
    }
    function renderNotes() {
        const N = S.notes, st = S.stats;
        const sel = (id, opts, v) => `<select id="${id}" data-act="nfilter" class="border rounded px-2 py-1 text-sm">${opts.map(([k, l]) => `<option value="${k}" ${v === k ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
        const rows = N.rows.map(r => {
            const changed = r.review_state === 'ok' && JSON.stringify(r.reviewed_dates || []) !== JSON.stringify(r.dates || []);
            return `<tr class="border-t align-top"><td class="p-1">${canReview() ? `<input type="checkbox" data-act="nsel" data-key="${esc(r.line_key)}" ${N.sel.has(r.line_key) ? 'checked' : ''}>` : ''}</td>
              <td class="p-1 font-mono"><a href="#" data-act="gotolook" data-q="${esc(r.receipt_id)}" class="text-indigo-700">${esc(r.receipt_id)}</a></td><td class="p-1">${esc(r.item_name)}<div class="text-xs text-gray-500">${esc(r.patient_id || '')}</div></td>
              <td class="p-1">${esc(day(r.main_date))}</td><td class="p-1 text-xs" style="max-width:260px;white-space:pre-wrap" title="${esc(r.notes || '')}">${esc(String(r.notes || '').replace(/_x000D_/g, ' ⏎ ').slice(0, 220))}</td>
              <td class="p-1">${esc(KINDS[r.kind] || r.kind || '—')}</td><td class="p-1">${(r.dates || []).map(d => `<span class="inline-block bg-indigo-50 text-indigo-800 rounded px-1 ml-1 text-xs">${esc(day(d))}</span>`).join('')}${r.date_raw ? `<div class="text-xs text-rose-700">تاريخ خام: ${esc(r.date_raw)}</div>` : ''}</td>
              <td class="p-1">${(r.flags || []).map(f => badge(FLAGS[f] || f, 'bg-amber-100 text-amber-800')).join(' ')}</td><td class="p-1">${r.review_state === 'ok' ? badge(changed ? 'تغيّر بعد المراجعة' : 'روجع', changed ? 'bg-rose-100 text-rose-800' : 'bg-emerald-100 text-emerald-800') : r.review_state === 'corrected' ? badge('مصحّح', 'bg-indigo-100 text-indigo-800') : badge('لم يُراجع', 'bg-gray-100 text-gray-700')}</td>
              <td class="p-1 whitespace-nowrap">${canReview() ? `<button data-act="nok" data-key="${esc(r.line_key)}" class="text-emerald-700 text-xs ml-2">✔ صحيح</button>` : ''}${canOverride() ? `<button data-act="editdates" data-key="${esc(r.line_key)}" data-main="${esc(day(r.main_date))}" data-dates="${esc((r.dates || []).join(','))}" class="text-indigo-700 text-xs">✎ تصحيح</button>` : ''}</td></tr>`;
        }).join('');
        const statLine = st ? `<div class="text-xs text-gray-600 mb-2">لم يُراجع: <b>${fmt((st.by_state || {}).unreviewed)}</b> · روجع: ${fmt((st.by_state || {}).ok)} · مصحّح: ${fmt((st.by_state || {}).corrected)} · تغيّر بعد المراجعة: <b class="${st.changed_since_review ? 'text-rose-700' : ''}">${fmt(st.changed_since_review)}</b> · محلَّل بإصدار قديم: ${fmt(st.old_parser)}</div>` : '';
        $('sfiMain').innerHTML = `<div class="bg-white rounded-xl shadow p-4"><div class="flex flex-wrap gap-2 items-center mb-2">
            ${sel('sfiNKind', [['', 'كل الأنواع'], ...Object.entries(KINDS)], N.kind)}${sel('sfiNFlag', [['', 'كل العلامات'], ...Object.entries(FLAGS)], N.flag)}
            ${sel('sfiNState', [['unreviewed', 'لم يُراجع'], ['ok', 'روجع'], ['corrected', 'مصحّح'], ['', 'الكل']], N.state)}${sel('sfiNSort', [['main_date.desc', 'الأحدث'], ['main_date.asc', 'الأقدم'], ['line_value.desc', 'الأعلى قيمة']], N.sort)}
            <input type="date" id="sfiNFrom" data-act="nfilter" class="border rounded px-1 py-1 text-sm" value="${esc(N.from)}"><input type="date" id="sfiNTo" data-act="nfilter" class="border rounded px-1 py-1 text-sm" value="${esc(N.to)}">
            <input id="sfiNQ" data-act="nfilter" class="border rounded px-2 py-1 text-sm" placeholder="فاتورة / قرار / رقم قومي" value="${esc(N.q)}">
            <button data-act="nstats" class="px-2 py-1 bg-gray-100 rounded text-sm">إحصاءات الجودة</button>
            ${canReview() ? `<button data-act="nselpage" class="px-2 py-1 bg-gray-100 rounded text-sm">تحديد الصفحة</button><button data-act="nbulkok" class="px-2 py-1 bg-emerald-600 text-white rounded text-sm">✔ تعليم المحدد كصحيح (${N.sel.size})</button>` : ''}</div>${statLine}
          <div class="overflow-x-auto"><table class="w-full text-sm"><thead class="bg-gray-50"><tr><th class="p-1"></th><th class="p-1 text-right">الفاتورة</th><th class="p-1 text-right">الصنف / المريض</th><th class="p-1 text-right">التاريخ الأساسي</th><th class="p-1 text-right">الملاحظات</th><th class="p-1 text-right">تفسير المحلل</th><th class="p-1 text-right">تواريخ الصرف الناتجة</th><th class="p-1 text-right">علامات</th><th class="p-1 text-right">الحالة</th><th class="p-1"></th></tr></thead><tbody>${rows || '<tr><td colspan="10" class="p-4 text-gray-400">لا سجلات بهذا الفلتر</td></tr>'}</tbody></table></div>${pager(N.page, N.total, 'npage')}</div>`;
    }
    function editDates(key, main, datesCsv) {
        const extra = datesCsv.split(',').filter(d => d && d !== main);
        const m = $('sfiModal'); m.classList.remove('hidden');
        m.innerHTML = `<div class="bg-white rounded-xl shadow-xl p-5 w-full max-w-lg" dir="rtl"><div class="font-bold mb-2">تصحيح تواريخ الصرف للسطر</div>
          <div class="text-sm mb-2">التاريخ الأساسي (ثابت): <b>${esc(main)}</b></div>
          <label class="text-sm">التواريخ الإضافية (YYYY-MM-DD، مفصولة بفاصلة؛ فارغ = لا إضافية)</label>
          <textarea id="sfiEdDates" class="border rounded w-full p-2 text-sm font-mono" rows="3">${esc(extra.join(', '))}</textarea>
          <label class="text-sm">ملاحظة</label><input id="sfiEdNote" class="border rounded w-full p-2 text-sm" placeholder="سبب التصحيح">
          <div class="text-xs text-gray-500 mt-2">قيمة السطر لا تتغير، يتغير توزيعها على التواريخ فقط. يُطبَّق في المزامنة التالية (الليلة)، كل تاريخ ضمن ±92 يوماً من الأساسي وليس في المستقبل.</div>
          <div class="flex gap-2 mt-3"><button data-act="eds" data-key="${esc(key)}" class="px-3 py-1 bg-indigo-600 text-white rounded">حفظ</button>
            <button data-act="edrm" data-key="${esc(key)}" class="px-3 py-1 bg-gray-100 rounded">إزالة التصحيح</button><button data-act="closemodal" class="px-3 py-1 bg-gray-100 rounded mr-auto">إغلاق</button></div></div>`;
    }
    async function saveOverride(key, remove) {
        try {
            let dates = null;
            if (!remove) {
                const raw = ($('sfiEdDates').value || '').split(/[,،\s]+/).filter(Boolean);
                const bad = raw.find(d => !/^\d{4}-\d{2}-\d{2}$/.test(d)); if (bad) { toast('تاريخ غير صالح: ' + bad, 'error'); return; }
                dates = raw.map(d => ({ d, q: null }));
            }
            await rpc('sfi_set_override', { p_line_key: key, p_dates: dates, p_note: ($('sfiEdNote').value || '').slice(0, 300) || null });
            toast(remove ? 'أُزيل التصحيح — يُطبَّق في المزامنة التالية' : 'حُفظ التصحيح — يُطبَّق في المزامنة التالية', 'success');
            $('sfiModal').classList.add('hidden'); if (S.tab === 'notes') loadNotes(); else doLookup();
        } catch (e) { toast(errText(e), 'error'); }
    }
    async function markOk(keys) {
        if (!keys.length) return;
        try { await rpc('sfi_mark_reviewed', { p_line_keys: keys, p_state: 'ok' }); toast(`عُلّم ${keys.length} سطر كصحيح`, 'success'); keys.forEach(k => S.notes.sel.delete(k)); loadNotes(); }
        catch (e) { toast(errText(e), 'error'); }
    }

    /* ─── 5. notes rules: decide once for a whole family of notes ─── */
    const RULE_TXT = { ignore: 'ليست تواريخ صرف (جرعات/تكرار)', dates: 'هي تواريخ صرف' };
    async function loadRules() {
        const R = S.rules;
        try {
            const r = await rpc('sfi_notes_shapes', { p_state: R.state, p_flag: R.flag || null, p_q: R.q || null, p_limit: S.size, p_offset: R.page * S.size });
            R.rows = r.rows || []; R.total = r.total || 0;
        } catch (e) { toast(errText(e), 'error'); }
        renderRules();
    }
    function renderRules() {
        const R = S.rules, can = canOverride(), pages = Math.max(1, Math.ceil(R.total / S.size));
        const sel = (id, opts, v) => `<select id="${id}" data-act="rfilter" class="border rounded px-2 py-1 text-sm">${opts.map(([k, l]) => `<option value="${k}" ${v === k ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
        const btn = (i, a, txt, extra) => `<button data-act="rrule" data-i="${i}" data-action="${a}" class="px-2 py-1 text-xs border rounded ${extra || ''}">${txt}</button>`;
        const rows = R.rows.map((r, i) => `<tr class="border-t align-top">
            <td class="p-2 text-xs" dir="auto" style="max-width:300px;white-space:pre-wrap"><div class="font-mono text-gray-500">${esc(r.shape)}</div>${(r.examples || []).slice(0, 3).map(x => `<div class="text-gray-800">${esc(String(x).replace(/_x000D_/g, ' ').slice(0, 120))}</div>`).join('')}</td>
            <td class="p-2">${fmt(r.lines)}<div class="text-xs text-gray-500">${fmt(r.receipts)} إيصال</div></td><td class="p-2" dir="ltr">${money(r.value)}</td>
            <td class="p-2">${(r.flags || []).map(f => badge(FLAGS[f] || f, 'bg-amber-100 text-amber-800')).join(' ')}</td>
            <td class="p-2">${r.rule ? badge(RULE_TXT[r.rule] || r.rule, 'bg-indigo-100 text-indigo-800') : '<span class="text-gray-400">—</span>'}</td>
            <td class="p-2 whitespace-nowrap">${can ? btn(i, 'dates', RULE_TXT.dates) + ' ' + btn(i, 'ignore', RULE_TXT.ignore) + (r.rule ? ' ' + btn(i, '', 'إلغاء القاعدة', 'text-rose-700') : '') : ''}</td></tr>`).join('');
        $('sfiMain').innerHTML = `<div class="bg-white rounded-xl shadow p-4 space-y-3">
          <div class="text-sm text-gray-600">كل صف يمثل <b>عائلة</b> ملاحظات لها نفس الشكل (الأرقام تُكتب #). القرار يُطبَّق على كل الأسطر الحالية والمستقبلية بعد المزامنة الليلية، وتصحيح السطر الفردي يسبقه.</div>
          <div class="flex flex-wrap gap-2 items-center">${sel('sfiRState', [['unreviewed', 'غير مراجع'], ['', 'الكل']], R.state)}${sel('sfiRFlag', [['', 'كل التنبيهات'], ...Object.entries(FLAGS)], R.flag)}
            <input id="sfiRQ" data-act="rfilter" value="${esc(R.q)}" placeholder="بحث في نص الملاحظة" class="border rounded px-2 py-1 text-sm"><span class="text-sm text-gray-500">${fmt(R.total)} عائلة</span></div>
          <div class="overflow-x-auto"><table class="w-full text-sm text-right"><thead><tr class="bg-gray-100"><th class="p-2">الشكل وأمثلة</th><th class="p-2">أسطر</th><th class="p-2">القيمة</th><th class="p-2">تنبيهات</th><th class="p-2">القاعدة</th><th class="p-2"></th></tr></thead>
            <tbody>${rows || '<tr><td colspan="6" class="p-4 text-gray-500">لا نتائج.</td></tr>'}</tbody></table></div>
          <div class="flex gap-2 items-center"><button data-act="rpage" data-d="-1" class="px-2 border rounded">السابق</button><span class="text-sm">${R.page + 1} / ${pages}</span><button data-act="rpage" data-d="1" class="px-2 border rounded">التالي</button></div></div>`;
    }
    async function setRule(i, action) {
        const r = S.rules.rows[i]; if (!r) return;
        const msg = action ? `قاعدة «${RULE_TXT[action]}» على ${fmt(r.lines)} سطر في ${fmt(r.receipts)} إيصال (${money(r.value)} ج).\nستُعاد قراءة الإيصالات القابلة للتعديل في المزامنة الليلية (النهائية لا تُقرأ من جديد).\nمتابعة؟` : 'إلغاء هذه القاعدة؟';
        if (!global.confirm(msg)) return;
        try { await rpc('sfi_rule_set', { p_shape: r.shape, p_action: action || null, p_comment: null }); toast('تم حفظ القاعدة', 'success'); loadRules(); }
        catch (e) { toast(errText(e), 'error'); }
    }

    /* ─── 6. duplicate billing: same patient + item + service date on more than one line ─── */
    const DUP_CLASS = { same_decree: ['نفس القرار — إيصالات مختلفة', 'bg-rose-100 text-rose-800'], cross_decree: ['قرارات مختلفة', 'bg-amber-100 text-amber-800'], same_receipt: ['نفس الإيصال', 'bg-gray-100 text-gray-700'] };
    async function loadDups() {
        const U = S.dups;
        try {
            const r = await rpc('sfi_dup_groups', { p_from: U.from, p_to: U.to, p_class: U.klass, p_state: U.state, p_cat: U.cat, p_q: U.q, p_limit: S.size, p_offset: U.page * S.size });
            U.rows = r.rows || []; U.total = r.total || 0; U.excess = r.excess_total || 0; U.by = r.by_class || {};
        } catch (e) { toast(errText(e), 'error'); }
        renderDups();
    }
    function renderDups() {
        const U = S.dups, can = canReview(), pages = Math.max(1, Math.ceil(U.total / S.size));
        const sel = (id, opts, v) => `<select id="${id}" data-act="ufilter" class="border rounded px-2 py-1 text-sm">${opts.map(([k, l]) => `<option value="${k}" ${v === k ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
        const kpi = (t, v) => `<div class="bg-gray-50 rounded-lg p-3"><div class="text-xs text-gray-500">${t}</div><div class="text-lg font-bold" dir="ltr">${v}</div></div>`;
        const btn = (k, st, txt, cls) => `<button data-act="ureview" data-key="${esc(k)}" data-state="${st}" class="px-2 py-0.5 text-xs border rounded ${cls || ''}">${txt}</button>`;
        const rows = U.rows.map(r => {
            const c = DUP_CLASS[r.klass] || [r.klass, 'bg-gray-100'];
            const mem = (r.members || []).map(m => `<div class="text-xs whitespace-nowrap"><a href="#" data-act="gotolook" data-q="${esc(m.receipt_id)}" class="text-indigo-700 underline" dir="ltr">${esc(m.receipt_id)}</a> · قرار ${esc(m.decree || '—')} · ${esc(m.status || '—')} · كمية ${fmt(m.quantity ?? m.qty)} · <span dir="ltr">${money(m.value)}</span>${m.site === 'old' ? ' · قديم' : ''}</div>`).join('');
            return `<tr class="border-t align-top"><td class="p-2"><a href="#" data-act="gotolook" data-q="${esc(r.patient_id)}" class="text-indigo-700 underline" dir="ltr">${esc(r.patient_id)}</a></td>
              <td class="p-2 text-xs" style="max-width:240px">${esc(r.item)}</td><td class="p-2" dir="ltr">${esc(day(r.service_date))}</td><td class="p-2">${badge(c[0], c[1])}${r.state ? '<div class="mt-1">' + badge(r.state === 'legit' ? 'سليم' : 'تكرار مؤكد', r.state === 'legit' ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-200 text-rose-900') + '</div>' : ''}</td>
              <td class="p-2" dir="ltr">${fmt(r.pieces)} / ${fmt(r.receipts)}</td><td class="p-2" dir="ltr">${money(r.total)}</td><td class="p-2 font-bold" dir="ltr">${money(r.excess)}</td><td class="p-2">${mem}</td>
              <td class="p-2 whitespace-nowrap">${can ? btn(r.key, 'legit', 'سليم (مبرر)', 'text-emerald-700') + ' ' + btn(r.key, 'confirmed', 'تكرار مؤكد', 'text-rose-700') + (r.state ? ' ' + btn(r.key, '', 'إلغاء') : '') : ''}</td></tr>`;
        }).join('');
        const by = k => (U.by[k] ? `${fmt(U.by[k].groups)} · ${money(U.by[k].excess)}` : '0');
        $('sfiMain').innerHTML = `<div class="bg-white rounded-xl shadow p-4 space-y-3">
          <div class="text-sm text-gray-600">نفس المريض + نفس الصنف + نفس تاريخ الصرف على أكثر من سطر. «الفائض» = إجمالي المجموعة ناقص أغلى سطر (المبلغ المعرّض للخطر إذا كان سطر واحد فقط سليمًا). الأسطر المحذوفة لا تُحسب.</div>
          <div class="flex flex-wrap gap-2 items-center">من <input type="date" id="sfiUFrom" data-act="ufilter" value="${esc(U.from)}" class="border rounded px-2 py-1 text-sm"> إلى <input type="date" id="sfiUTo" data-act="ufilter" value="${esc(U.to)}" class="border rounded px-2 py-1 text-sm">
            ${sel('sfiUClass', [['', 'تكرار حقيقي محتمل (نفس القرار + قرارات مختلفة)'], ['same_decree', 'نفس القرار فقط'], ['cross_decree', 'قرارات مختلفة فقط'], ['same_receipt', 'داخل نفس الإيصال'], ['all', 'الكل']], U.klass)}
            ${sel('sfiUState', [['open', 'غير مراجع'], ['confirmed', 'تكرار مؤكد'], ['legit', 'سليم'], ['all', 'الكل']], U.state)}${sel('sfiUCat', [['', 'دواء وخدمات'], ['drug', 'أدوية'], ['service', 'خدمات']], U.cat)}
            <input id="sfiUQ" data-act="ufilter" value="${esc(U.q)}" placeholder="مريض / إيصال / قرار / صنف" class="border rounded px-2 py-1 text-sm"></div>
          <div class="grid grid-cols-2 md:grid-cols-4 gap-2">${kpi('مجموعات مكررة', fmt(U.total))}${kpi('الفائض المعرّض للخطر', money(U.excess))}${kpi('نفس القرار', by('same_decree'))}${kpi('قرارات مختلفة', by('cross_decree'))}</div>
          <div class="overflow-x-auto"><table class="w-full text-sm text-right"><thead><tr class="bg-gray-100"><th class="p-2">المريض</th><th class="p-2">الصنف</th><th class="p-2">تاريخ الصرف</th><th class="p-2">النوع</th><th class="p-2">أسطر / إيصالات</th><th class="p-2">الإجمالي</th><th class="p-2">الفائض</th><th class="p-2">الأسطر</th><th class="p-2"></th></tr></thead>
            <tbody>${rows || '<tr><td colspan="9" class="p-4 text-gray-500">لا نتائج في هذه الفترة.</td></tr>'}</tbody></table></div>
          <div class="flex gap-2 items-center"><button data-act="upage" data-d="-1" class="px-2 border rounded">السابق</button><span class="text-sm">${U.page + 1} / ${pages}</span><button data-act="upage" data-d="1" class="px-2 border rounded">التالي</button></div></div>`;
    }
    async function reviewDup(key, state) {
        try { await rpc('sfi_dup_review', { p_keys: [key], p_state: state || null, p_note: null }); toast('تم الحفظ', 'success'); loadDups(); }
        catch (e) { toast(errText(e), 'error'); }
    }

    /* ─── events ─── */
    function go(tab) {
        S.tab = tab; renderTabs();
        if (tab === 'overview') loadOverview(); else if (tab === 'diffs') loadDiffs(); else if (tab === 'lookup') renderLookup(); else if (tab === 'rules') loadRules(); else if (tab === 'dups') loadDups(); else loadNotes();
    }
    function wire(sec) {
        sec.addEventListener('click', ev => {
            const t = ev.target.closest('[data-act]'); if (!t) return; const a = t.dataset.act;
            if (['dfilter', 'nfilter', 'rfilter', 'ufilter', 'size', 'nsel'].includes(a) && t.tagName !== 'BUTTON' && ev.type === 'click' && t.tagName !== 'A') return;   // inputs act on change
            if (a === 'tab') go(t.dataset.tab);
            else if (a === 'proof') runProof();
            else if (a === 'dpage') { S.diffs.page = Math.max(0, S.diffs.page + Number(t.dataset.d)); loadDiffs(); }
            else if (a === 'upage') { S.dups.page = Math.max(0, S.dups.page + Number(t.dataset.d)); loadDups(); }
            else if (a === 'ureview') reviewDup(t.dataset.key, t.dataset.state);
            else if (a === 'rpage') { S.rules.page = Math.max(0, S.rules.page + Number(t.dataset.d)); loadRules(); }
            else if (a === 'rrule') setRule(Number(t.dataset.i), t.dataset.action);
            else if (a === 'npage') { S.notes.page = Math.max(0, S.notes.page + Number(t.dataset.d)); loadNotes(); }
            else if (a === 'lpage') { S.look.page = Math.max(0, S.look.page + Number(t.dataset.d)); doLookup(); }
            else if (a === 'lookup') { S.look.q = $('sfiLQ').value; S.look.page = 0; doLookup(); }
            else if (a === 'gotolook') { ev.preventDefault(); S.look.q = t.dataset.q; S.look.page = 0; S.tab = 'lookup'; renderTabs(); doLookup(); }
            else if (a === 'nstats') { rpc('sfi_notes_stats').then(r => { S.stats = r; renderNotes(); }).catch(e => toast(errText(e), 'error')); }
            else if (a === 'nok') markOk([t.dataset.key]);
            else if (a === 'nbulkok') markOk([...S.notes.sel]);
            else if (a === 'nselpage') { S.notes.rows.forEach(r => S.notes.sel.add(r.line_key)); renderNotes(); }
            else if (a === 'editdates') editDates(t.dataset.key, t.dataset.main, t.dataset.dates || '');
            else if (a === 'eds') saveOverride(t.dataset.key, false);
            else if (a === 'edrm') saveOverride(t.dataset.key, true);
            else if (a === 'closemodal') $('sfiModal').classList.add('hidden');
        });
        sec.addEventListener('change', ev => {
            const t = ev.target.closest('[data-act]'); if (!t) return; const a = t.dataset.act;
            if (a === 'size') { S.size = Number(t.value) || 25; S.diffs.page = S.notes.page = S.look.page = S.rules.page = S.dups.page = 0; if (S.tab === 'diffs') loadDiffs(); else if (S.tab === 'notes') loadNotes(); else if (S.tab === 'rules') loadRules(); else if (S.tab === 'dups') loadDups(); else if (S.tab === 'lookup') doLookup(); }
            else if (a === 'dfilter') { const D = S.diffs; D.site = $('sfiDSite').value; D.ex = $('sfiDEx').value; D.klass = $('sfiDClass').value; D.sort = $('sfiDSort').value; D.q = $('sfiDQ').value; D.page = 0; loadDiffs(); }
            else if (a === 'nfilter') { const N = S.notes; N.kind = $('sfiNKind').value; N.flag = $('sfiNFlag').value; N.state = $('sfiNState').value; N.sort = $('sfiNSort').value; N.from = $('sfiNFrom').value; N.to = $('sfiNTo').value; N.q = $('sfiNQ').value; N.page = 0; loadNotes(); }
            else if (a === 'ufilter') { const U = S.dups; U.from = $('sfiUFrom').value || U.from; U.to = $('sfiUTo').value || U.to; U.klass = $('sfiUClass').value; U.state = $('sfiUState').value; U.cat = $('sfiUCat').value; U.q = $('sfiUQ').value.trim(); U.page = 0; loadDups(); }
            else if (a === 'rfilter') { const R = S.rules; R.state = $('sfiRState').value; R.flag = $('sfiRFlag').value; R.q = $('sfiRQ').value; R.page = 0; loadRules(); }
            else if (a === 'nsel') { if (t.checked) S.notes.sel.add(t.dataset.key); else S.notes.sel.delete(t.dataset.key); renderNotes(); }
        });
        sec.addEventListener('keydown', ev => { if (ev.key === 'Enter' && ev.target.id === 'sfiLQ') { S.look.q = ev.target.value; S.look.page = 0; doLookup(); } });
    }

    async function open() {
        const sec = ensureSection();
        if (!AC()) { sec.innerHTML = '<div class="p-6 text-red-600" dir="rtl">تعذّر التحقق من الصلاحيات (access-control.js غير محمّل).</div>'; return; }   // fail closed
        if (!AC().guard(SECTION_ID, MODULE_ID, TITLE)) return;
        mountShell(sec); sec.classList.remove('hidden'); renderTabs(); go(S.tab);
    }
    global.loadSfIntegrity = open;
    global.sfIntegrityReady = true;
    console.log('✅ SF Integrity ready');
})(typeof window !== 'undefined' ? window : globalThis);
