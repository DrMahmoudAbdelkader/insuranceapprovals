/**
 * pending-billing-reconciler.js  —  «مطابقة الخدمات المعلقة مع الفواتير»
 *
 * PURPOSE
 *   Enhanced Monitor entries that are still "pending to be submitted" although the service was in fact already invoiced on SMC
 *   (the user forgot «تم التسجيل») poison every module that counts pending entries (top-up, open-decree tracker, value left,
 *   claims-audit "not claimed yet").  This screen shows what the nightly engine (pending_billing_matcher.py) found in the saved
 *   receipts (audit_sf_service_lines, refreshed every 24 h) and lets an authorised person clear them.
 *
 * THE ENGINE DECIDES NOTHING FINAL, THE SCREEN ONLY READS
 *   pbm_findings   one row per pending order: proposal status + the ledger pieces that cover each item (evidence)
 *   pbm_item_map   Enhanced-Monitor item name -> shared canonical item (the "map items" tab fills the gaps part by part)
 *   Every write goes through a SECURITY DEFINER RPC that re-checks the grant in the database:
 *     pbm_apply_decision (apply) · pbm_map_item (mapitems) · pbm_request_run via Edge Function trigger-pbm-run (runnow)
 *   Moving an order = the same flag Enhanced Monitor uses (status='completed') + pending_decree_orders.completed_via/completed_by
 *   + an append-only row in pbm_decisions.  «إرجاع إلى المعلّق» undoes it.
 *
 * ACCESS  module id 'pendingbillingrecon' — owner-granted only (allowedRoles [] in loader.js, MODULE_META in access-control.js).
 *   features:  apply (confirm / send / reject / undo) · mapitems (map items) · runnow (match now / sync + match)
 *
 * LOADER CONTRACT  window.loadPendingBillingRecon()  +  window.pendingBillingReconReady = true
 * SECTION          #pendingBillingReconSection
 */
(function (global) {
    'use strict';

    const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
    const SECTION_ID = 'pendingBillingReconSection';
    const MODULE_ID = 'pendingbillingrecon';
    const TITLE = 'مطابقة الخدمات المعلقة مع الفواتير';
    const STALE_HOURS = 36;
    const ALL_CAP = 5000;

    /* ─── small helpers ─────────────────────────────────────────────────────────────────────────── */
    const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const num = v => Number(v || 0);
    const money = v => num(v).toLocaleString('en-US', { maximumFractionDigits: 2 });
    const qtyFmt = v => (v == null ? '—' : String(Math.round(num(v) * 1000) / 1000));
    const fDate = v => (v ? String(v).slice(0, 10) : '—');
    const fTime = v => { if (!v) return '—'; const d = new Date(v); return isNaN(d) ? '—' : d.toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' }); };
    const headers = (extra) => Object.assign({}, (global.getHeaders ? global.getHeaders() : {}), extra || {});
    const toast = (m, t) => { if (typeof global.showToast === 'function') global.showToast(m, t || 'info'); else console.log('[pbm]', t || 'info', m); };
    const can = f => !!(global.AccessControl && global.AccessControl.canUse(MODULE_ID, f));
    const sanitize = s => String(s || '').replace(/[(),*"'\\%{}]/g, ' ').trim();
    const $ = id => document.getElementById(id);

    async function rest(path, opts) {
        const r = await axios.get(`${SUPABASE_URL}/rest/v1/${path}`, { headers: headers(opts && opts.headers), validateStatus: () => true });
        if (r.status >= 400) throw new Error((r.data && (r.data.message || r.data.error)) || `HTTP ${r.status}`);
        return r;
    }
    async function rpc(fn, body) {
        const r = await axios.post(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, body || {}, { headers: headers(), validateStatus: () => true });
        if (r.status >= 400) throw new Error((r.data && (r.data.message || r.data.error)) || `HTTP ${r.status}`);
        return r.data;
    }

    /* ─── vocabulary ────────────────────────────────────────────────────────────────────────────── */
    const ORDER_STATUS = {
        ALL_SOLID:       { t: 'مقترح بقوة',          c: 'bg-green-100 text-green-800',  tip: 'كل الأصناف وُجدت مفوترة بنفس التاريخ والكمية' },
        ALL_MATCHED:     { t: 'مقترح',               c: 'bg-lime-100 text-lime-800',    tip: 'كل الأصناف وُجدت مفوترة (مع اختلاف في التاريخ بالأيام أو في القيمة)' },
        PARTLY_BILLED:   { t: 'مفوتر جزئياً',        c: 'bg-amber-100 text-amber-800',  tip: 'بعض الأصناف أو بعض الكمية فقط وُجد في الفواتير' },
        NOT_FOUND:       { t: 'غير موجود بالفواتير', c: 'bg-gray-200 text-gray-700',    tip: 'لم نجد أي فاتورة تغطيه — غالباً معلّق فعلاً' },
        TOO_NEW:         { t: 'أحدث من المزامنة',    c: 'bg-sky-100 text-sky-800',      tip: 'حُفظ بعد آخر مزامنة للفواتير — لا يمكن الحكم عليه بعد' },
        CANNOT_EVALUATE: { t: 'تعذّر التقييم',       c: 'bg-purple-100 text-purple-800', tip: 'صنف غير مربوط أو لا رقم قومي أو بيانات الفواتير قديمة' },
    };
    const ITEM_STATUS = {
        SOLID: ['مطابق بقوة', 'text-green-700'], STRONG: ['مطابق', 'text-lime-700'], PARTIAL: ['جزئي', 'text-amber-700'],
        NO_MATCH: ['غير موجود', 'text-gray-600'], UNMAPPED: ['صنف غير مربوط', 'text-purple-700'], TOO_NEW: ['أحدث من المزامنة', 'text-sky-700'],
        STALE: ['بيانات الفواتير قديمة', 'text-purple-700'], NO_NID: ['لا رقم قومي', 'text-purple-700'], IGNORED: ['مُتجاهل', 'text-gray-400'],
    };
    const REASONS = {
        other_decree: 'الفاتورة تحت قرار مختلف', value_differs: 'القيمة تختلف عن الفاتورة', value_far_from_receipt: 'القيمة بعيدة جداً عن الفاتورة (تحقق من الوحدة)',
        date_shifted: 'التاريخ مختلف بفارق أيام', receipt_quantity_unknown: 'كمية الفاتورة غير معروفة', no_national_id: 'المريض بلا رقم قومي',
        ledger_stale: 'بيانات الفواتير أقدم من 36 ساعة', too_new: 'حُفظ بعد آخر مزامنة', no_items: 'الطلب بلا أصناف', all_items_ignored: 'كل الأصناف مُتجاهلة',
    };
    const reasonText = r => (r.startsWith('unmapped_items:') ? `أصناف غير مربوطة: ${r.split(':')[1]}` : (REASONS[r] || r));
    const SKIP_WHY = { already_completed: 'مُسجَّل بالفعل', no_finding: 'لا نتيجة مطابقة له', not_open: 'غير مفتوح', order_not_found: 'الطلب غير موجود',
        not_moved_by_module: 'لم يُنقل بواسطة هذه الوحدة' };
    const skipText = w => (w.startsWith('status_') ? `حالته (${(ORDER_STATUS[w.slice(7)] || {}).t || w.slice(7)}) لا تسمح بالتأكيد` : (SKIP_WHY[w] || w));
    const badge = s => { const m = ORDER_STATUS[s] || { t: s, c: 'bg-gray-100 text-gray-700', tip: '' }; return `<span class="px-2 py-0.5 rounded-full text-xs font-semibold ${m.c}" title="${esc(m.tip)}">${esc(m.t)}</span>`; };

    /* ─── tabs ──────────────────────────────────────────────────────────────────────────────────── */
    const OPEN = ['is_open=eq.true', 'user_state=is.null'];
    const TABS = {
        strong:   { label: 'مقترح بقوة',          f: [...OPEN, 'status=eq.ALL_SOLID'],            cnt: c => (c.open || {}).ALL_SOLID },
        proposed: { label: 'مقترح',               f: [...OPEN, 'status=eq.ALL_MATCHED'],          cnt: c => (c.open || {}).ALL_MATCHED },
        partly:   { label: 'مفوتر جزئياً',        f: [...OPEN, 'status=eq.PARTLY_BILLED'],        cnt: c => (c.open || {}).PARTLY_BILLED },
        notfound: { label: 'غير موجود بالفواتير', f: [...OPEN, 'status=eq.NOT_FOUND'],            cnt: c => (c.open || {}).NOT_FOUND },
        cannot:   { label: 'تعذّر التقييم / جديد', f: [...OPEN, 'status=in.(CANNOT_EVALUATE,TOO_NEW)'], cnt: c => num((c.open || {}).CANNOT_EVALUATE) + num((c.open || {}).TOO_NEW) },
        all:      { label: 'كل المعلّق',          f: [...OPEN],                                   cnt: c => Object.values(c.open || {}).reduce((a, b) => a + num(b), 0) },
        moved:    { label: 'تم نقلها (مُسجَّلة)',  f: ['user_state=in.(confirmed_billed,sent_submitted)'], cnt: c => c.moved },
        rejected: { label: 'مرفوضة المقترح',      f: ['user_state=eq.rejected'],                   cnt: c => c.rejected },
        map:      { label: 'ربط الأصناف',         f: [],                                          cnt: c => c.unmapped },
    };

    const COLS = [
        ['patient_name', 'المريض'], ['decree_number', 'القرار'], ['created_by_name', 'أنشأه'], ['dispensing_date', 'تاريخ الصرف'],
        ['item_summary', 'الأصناف'], ['total_value', 'القيمة'], ['status', 'الحالة'], ['score', 'الدرجة'],
    ];

    const S = {
        tab: 'strong', page: 1, pageSize: 25, sort: { col: 'score', dir: 'desc' },
        f: { status: '', user: '', dFrom: '', dTo: '', cFrom: '', cTo: '', type: '', decree: '', q: '', minScore: '', otherDecree: false },
        rows: [], total: 0, sel: new Map(), expanded: new Set(), details: {}, counts: {}, runs: [], users: [], types: [],
        mapStatus: 'pending', mapRows: [], mapQ: '', canon: null, busy: false, poll: null, loadSeq: 0,
    };

    /* ─── shell ─────────────────────────────────────────────────────────────────────────────────── */
    const SHELL = `
      <div class="bg-white rounded-xl shadow p-4 md:p-6" dir="rtl">
        <div class="flex flex-wrap items-start justify-between gap-3 mb-3">
          <div>
            <h2 class="text-xl font-bold text-gray-800 flex items-center gap-2"><i class="ri-scales-3-line text-blue-600"></i> ${esc(TITLE)}</h2>
            <p class="text-xs text-gray-500 mt-1">الطلبات المعلّقة في «متابعة القرارات المغلقة» التي قد تكون فُوترت بالفعل على SMC. المقارنة بالمريض لا برقم القرار، والقرار النهائي لك.</p>
          </div>
          <div class="flex flex-wrap gap-2" id="pbmRunBtns"></div>
        </div>
        <div id="pbmBanner" class="mb-3"></div>
        <div id="pbmTabs" class="flex flex-wrap gap-1 border-b mb-3"></div>
        <div id="pbmFilters" class="mb-3"></div>
        <div id="pbmBulk" class="mb-2"></div>
        <div id="pbmBody"></div>
        <div id="pbmPager" class="mt-3"></div>
      </div>
      <div id="pbmModal" class="hidden fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-3" dir="rtl"></div>`;

    const CSS = `#X{--l:#e2e8f0;--a:#4f46e5}
#X>div:first-child{background:#f8fafc;border:1px solid var(--l);border-radius:20px;box-shadow:none}
#X h2{font-size:1.4rem}
#X button{border-radius:10px;transition:filter .15s,box-shadow .15s}#X button:hover{filter:brightness(.95);box-shadow:0 2px 8px #0f172a1a}
#X input:not([type=checkbox]),#X select{border:1px solid var(--l);border-radius:10px;padding:7px 10px;background:#fff}
#X input:focus,#X select:focus{outline:2px solid var(--a);outline-offset:1px}
#X #pbmTabs{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px;border:0}
#X #pbmTabs button{background:#fff;border:1px solid var(--l);padding:10px;color:#475569;display:flex;flex-direction:column-reverse;align-items:center;gap:2px}
#X #pbmTabs button span{background:none;font-size:1.25rem;font-weight:700;color:#0f172a}
#X #pbmTabs button[data-on]{background:var(--a);border-color:var(--a);color:#fff}#X #pbmTabs button[data-on] span{color:#fff}
#X #pbmFilters:not(:empty),#X #pbmBanner>*{background:#fff;border:1px solid var(--l);border-radius:14px;padding:12px}
#X #pbmBody{background:#fff;border-radius:14px}
#X #pbmBody>.overflow-x-auto,#X #pbmBody>div>table{max-height:70vh;overflow:auto;border-radius:14px}
#X #pbmBody table th{position:sticky;top:0;z-index:2;background:#eef2ff;color:#3730a3;padding:10px 8px}
#X #pbmBody table td{padding-top:10px;padding-bottom:10px}
#X #pbmBody tbody tr:nth-child(even){background:#f8fafc}#X #pbmBody tbody tr:hover{background:#eef2ff}`.replace(/#X/g, '#' + SECTION_ID);

    // Creates (or finds) the section element only; the screen itself is built after the access check passes.
    function ensureSection() {
        let sec = $(SECTION_ID);
        if (!sec) {
            const main = document.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen') || document.querySelector('main .flex-1') || document.querySelector('main') || document.body;
            sec = document.createElement('div'); sec.id = SECTION_ID; sec.className = 'section hidden'; main.appendChild(sec);
        }
        return sec;
    }
    function mountShell(sec) {
        if (!sec.querySelector('#pbmBody')) sec.innerHTML = SHELL;       // also replaces the loader's «جاري تحميل…» placeholder / a lock message
        if (!sec.dataset.pbmWired) { wire(sec); sec.dataset.pbmWired = '1'; }   // listeners are attached exactly once
        return sec;
    }

    /* ─── data loading ──────────────────────────────────────────────────────────────────────────── */
    const LIST_COLS = 'order_id,patient_id,national_id,patient_name,decree_number,created_by,created_by_name,order_created_at,dispensing_date,dispensing_max,total_value,items_count,'
        + 'service_type_names,item_summary,status,score,reasons,unmapped_items,other_decree,evaluated_at,user_state,user_state_by_name,user_state_at,user_note,resurfaced';

    function filterParts() {
        const p = [...TABS[S.tab].f], f = S.f;
        if (f.status) p.push(`status=eq.${encodeURIComponent(f.status)}`);
        if (f.user) p.push(`created_by=eq.${encodeURIComponent(f.user)}`);
        if (f.dFrom) p.push(`dispensing_date=gte.${f.dFrom}`);
        if (f.dTo) p.push(`dispensing_date=lte.${f.dTo}`);
        if (f.cFrom) p.push(`order_created_at=gte.${f.cFrom}T00:00:00`);
        if (f.cTo) p.push(`order_created_at=lte.${f.cTo}T23:59:59`);
        if (f.type) p.push(`service_type_names=cs.{"${sanitize(f.type)}"}`);
        if (f.decree) p.push(`decree_number=ilike.*${encodeURIComponent(sanitize(f.decree))}*`);
        if (f.q) { const q = encodeURIComponent(sanitize(f.q)); if (q) p.push(`or=(patient_name.ilike.*${q}*,national_id.ilike.*${q}*)`); }
        if (f.minScore !== '') p.push(`score=gte.${num(f.minScore)}`);
        if (f.otherDecree) p.push('other_decree=eq.true');
        return p;
    }

    async function loadCounts() {
        try { S.counts = (await rpc('pbm_counts')) || {}; } catch (e) { console.warn('pbm_counts', e); }
        try { S.runs = (await rest('pbm_runs?select=id,trigger,mode,status,requested_at,started_at,finished_at,ledger_asof,stats,error,github_run_url&order=id.desc&limit=3')).data || []; } catch (_) { /* optional */ }
    }

    async function loadFilterLists() {
        try {
            const rows = (await rest('pbm_findings?select=created_by,created_by_name,service_type_names&limit=5000')).data || [];
            const u = new Map(), t = new Set();
            rows.forEach(r => { if (r.created_by) u.set(r.created_by, r.created_by_name || r.created_by); (r.service_type_names || []).forEach(x => t.add(x)); });
            S.users = [...u.entries()].sort((a, b) => String(a[1]).localeCompare(String(b[1])));
            S.types = [...t].sort();
        } catch (_) { /* filters stay empty */ }
    }

    async function loadRows() {
        const seq = ++S.loadSeq;
        if (S.tab === 'map') return loadMap();
        $('pbmBody').innerHTML = '<div class="py-10 text-center text-gray-400">جاري التحميل…</div>';
        const lim = S.pageSize === 'all' ? ALL_CAP : S.pageSize, off = S.pageSize === 'all' ? 0 : (S.page - 1) * lim;
        const q = `pbm_findings?select=${LIST_COLS}&${filterParts().join('&')}&order=${S.sort.col}.${S.sort.dir}.nullslast,order_id.asc&limit=${lim}&offset=${off}`;
        try {
            const r = await rest(q, { headers: { Prefer: 'count=exact' } });
            if (seq !== S.loadSeq) return;
            S.rows = r.data || [];
            const cr = (r.headers && (r.headers['content-range'] || r.headers['Content-Range'])) || '';
            S.total = Number((cr.split('/')[1]) || S.rows.length) || S.rows.length;
        } catch (e) { $('pbmBody').innerHTML = `<div class="p-6 text-red-600">تعذّر التحميل: ${esc(e.message)}</div>`; return; }
        renderAll();
    }

    async function reloadAll(keepPage) {
        if (!keepPage) S.page = 1;
        await loadCounts(); renderBanner(); renderTabs(); renderRunBtns();
        await loadRows();
    }

    /* ─── rendering ─────────────────────────────────────────────────────────────────────────────── */
    function renderAll() { renderTabs(); renderFilters(); renderBulk(); renderTable(); renderPager(); }

    function renderRunBtns() {
        const el = $('pbmRunBtns'); if (!el) return;
        const busy = S.busy ? 'disabled' : '';
        el.innerHTML = (can('runnow') ? `
            <button data-act="run" ${busy} class="px-3 py-2 rounded bg-blue-600 text-white text-sm disabled:opacity-50"><i class="ri-play-line"></i> مطابقة الآن</button>
            <button data-act="runsync" ${busy} class="px-3 py-2 rounded bg-indigo-600 text-white text-sm disabled:opacity-50" title="يقرأ الفواتير من SMC أولاً (قد يستغرق وقتاً) ثم يطابق تلقائياً"><i class="ri-refresh-line"></i> مزامنة SMC ثم مطابقة</button>` : '')
            + `<button data-act="reload" class="px-3 py-2 rounded bg-gray-100 text-gray-700 text-sm"><i class="ri-restart-line"></i> تحديث</button>`;
    }

    function renderBanner() {
        const el = $('pbmBanner'); if (!el) return;
        const done = (S.runs || []).find(r => r.status === 'done'), last = (S.runs || [])[0];
        let html = '';
        if (!done) html = '<div class="p-3 rounded bg-amber-50 text-amber-800 text-sm">لم يُنفَّذ أي تشغيل بعد — شغّل المطابقة لأول مرة.</div>';
        else {
            const asof = done.ledger_asof && done.ledger_asof.asof, st = done.stats || {};
            const age = asof ? (Date.now() - new Date(asof + 'Z').getTime()) / 36e5 : null;
            const stale = age == null || age > STALE_HOURS;
            html = `<div class="p-3 rounded text-sm ${stale ? 'bg-red-50 text-red-800' : 'bg-gray-50 text-gray-700'} flex flex-wrap gap-x-5 gap-y-1">
                <span><b>آخر مطابقة:</b> ${fTime(done.finished_at)}</span>
                <span><b>بيانات الفواتير حتى:</b> ${asof ? fTime(asof + 'Z') : 'غير معروف'}${stale ? ' ⚠ أقدم من 36 ساعة: «غير موجود» لا يُعتمد عليه' : ''}</span>
                <span><b>طلبات:</b> ${esc(st.orders ?? '—')}</span><span><b>مرضى:</b> ${esc(st.patients ?? '—')}</span>
                ${done.github_run_url ? `<a class="text-blue-600" target="_blank" rel="noopener" href="${esc(done.github_run_url)}">سجل التشغيل</a>` : ''}</div>`;
        }
        if (last && last.status === 'error') html += `<div class="mt-2 p-3 rounded bg-red-50 text-red-700 text-sm">فشل آخر تشغيل: ${esc(last.error || '')}</div>`;
        if (last && (last.status === 'requested' || last.status === 'running')) html += `<div class="mt-2 p-3 rounded bg-blue-50 text-blue-800 text-sm">${last.status === 'running' ? 'التشغيل جارٍ الآن…' : 'طلب التشغيل بانتظار GitHub…'} (${last.mode === 'sync_match' ? 'مزامنة ثم مطابقة' : 'مطابقة'})</div>`;
        el.innerHTML = html;
    }

    function renderTabs() {
        const el = $('pbmTabs'); if (!el) return;
        el.innerHTML = Object.entries(TABS).map(([k, t]) => {
            const n = t.cnt(S.counts || {});
            return `<button data-act="tab" data-tab="${k}" ${S.tab === k ? 'data-on' : ''} class="px-3 py-2 text-sm border-b-2 ${S.tab === k ? 'border-blue-600 text-blue-700 font-semibold' : 'border-transparent text-gray-500 hover:text-gray-800'}">${esc(t.label)}${n != null ? ` <span class="text-xs bg-gray-100 rounded-full px-1.5">${num(n)}</span>` : ''}</button>`;
        }).join('');
    }

    function renderFilters() {
        const el = $('pbmFilters'); if (!el) return;
        if (S.tab === 'map') {
            el.innerHTML = `<div class="flex flex-wrap gap-2 items-center text-sm">
              <select id="pbmMapStatus" class="border rounded px-2 py-1"><option value="pending" ${S.mapStatus === 'pending' ? 'selected' : ''}>بانتظار الربط</option><option value="mapped" ${S.mapStatus === 'mapped' ? 'selected' : ''}>المربوطة</option><option value="ignored" ${S.mapStatus === 'ignored' ? 'selected' : ''}>المُتجاهلة</option></select>
              <input id="pbmMapQ" value="${esc(S.mapQ)}" placeholder="بحث باسم الصنف" class="border rounded px-2 py-1 w-64">
              <span class="text-xs text-gray-500">الربط يُطبَّق في المطابقة التالية (يمكنك تشغيلها بزر «مطابقة الآن»).</span></div>`;
            return;
        }
        const f = S.f, sel = (v, cur) => (v === cur ? 'selected' : '');
        el.innerHTML = `<div class="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-2 text-sm">
          <input id="pbmQ" value="${esc(f.q)}" placeholder="اسم المريض / الرقم القومي" class="border rounded px-2 py-1 col-span-2">
          <select id="pbmFStatus" class="border rounded px-2 py-1"><option value="">كل الحالات</option>${Object.entries(ORDER_STATUS).map(([k, m]) => `<option value="${k}" ${sel(k, f.status)}>${esc(m.t)}</option>`).join('')}</select>
          <select id="pbmFUser" class="border rounded px-2 py-1"><option value="">كل المستخدمين</option>${S.users.map(([id, n]) => `<option value="${esc(id)}" ${sel(id, f.user)}>${esc(n)}</option>`).join('')}</select>
          <select id="pbmFType" class="border rounded px-2 py-1"><option value="">كل أنواع الخدمة</option>${S.types.map(t => `<option value="${esc(t)}" ${sel(t, f.type)}>${esc(t)}</option>`).join('')}</select>
          <input id="pbmFDecree" value="${esc(f.decree)}" placeholder="رقم القرار" class="border rounded px-2 py-1">
          <label class="flex items-center gap-1 text-xs text-gray-500">صرف من <input id="pbmFDFrom" type="date" value="${esc(f.dFrom)}" class="border rounded px-1 py-1 text-sm"></label>
          <label class="flex items-center gap-1 text-xs text-gray-500">إلى <input id="pbmFDTo" type="date" value="${esc(f.dTo)}" class="border rounded px-1 py-1 text-sm"></label>
          <label class="flex items-center gap-1 text-xs text-gray-500">أُنشئ من <input id="pbmFCFrom" type="date" value="${esc(f.cFrom)}" class="border rounded px-1 py-1 text-sm"></label>
          <label class="flex items-center gap-1 text-xs text-gray-500">إلى <input id="pbmFCTo" type="date" value="${esc(f.cTo)}" class="border rounded px-1 py-1 text-sm"></label>
          <input id="pbmFScore" type="number" min="0" max="100" value="${esc(f.minScore)}" placeholder="أقل درجة" class="border rounded px-2 py-1">
          <label class="flex items-center gap-1 text-xs"><input id="pbmFOther" type="checkbox" ${f.otherDecree ? 'checked' : ''}> فاتورة تحت قرار مختلف</label>
          <button data-act="clearfilters" class="px-2 py-1 rounded bg-gray-100 text-gray-600">مسح الفلاتر</button>
          <button data-act="export" class="px-2 py-1 rounded bg-emerald-600 text-white"><i class="ri-file-excel-2-line"></i> تصدير CSV</button></div>`;
    }

    function renderBulk() {
        const el = $('pbmBulk'); if (!el) return;
        if (S.tab === 'map') { el.innerHTML = ''; return; }
        const n = S.sel.size, canApply = can('apply');
        const inMoved = S.tab === 'moved', inRej = S.tab === 'rejected';
        el.innerHTML = `<div class="flex flex-wrap items-center gap-2 text-sm p-2 rounded ${n ? 'bg-blue-50' : 'bg-gray-50'}">
          <span class="font-semibold">محدد: ${n}</span>
          <button data-act="selmatching" class="px-2 py-1 rounded bg-white border">تحديد كل نتائج الفلتر (${S.total})</button>
          <button data-act="selnone" class="px-2 py-1 rounded bg-white border" ${n ? '' : 'disabled'}>إلغاء التحديد</button>
          ${canApply ? (inMoved || inRej
            ? `<button data-act="bulk" data-d="returned_pending" class="px-3 py-1 rounded bg-gray-700 text-white" ${n ? '' : 'disabled'}>${inRej ? 'إلغاء الرفض' : 'إرجاع إلى المعلّق'}</button>`
            : `<button data-act="bulk" data-d="confirmed_billed" class="px-3 py-1 rounded bg-green-600 text-white" ${n ? '' : 'disabled'}><i class="ri-check-double-line"></i> تأكيد: فُوتر بالفعل</button>
               <button data-act="bulk" data-d="sent_submitted" class="px-3 py-1 rounded bg-blue-600 text-white" ${n ? '' : 'disabled'}><i class="ri-send-plane-line"></i> إرسال إلى المُسجَّلة</button>
               <button data-act="bulk" data-d="rejected" class="px-3 py-1 rounded bg-gray-500 text-white" ${n ? '' : 'disabled'}>رفض المقترح</button>`)
            : '<span class="text-xs text-gray-500">عرض فقط — ليست لديك صلاحية التنفيذ</span>'}</div>`;
    }

    function dateRange(r) { const a = fDate(r.dispensing_date), b = r.dispensing_max ? fDate(r.dispensing_max) : a; return a === b ? a : `${a} ← ${b}`; }
    function scoreBar(s) { const v = Math.max(0, Math.min(100, num(s))); return `<div class="w-16 h-2 bg-gray-200 rounded"><div class="h-2 rounded ${v >= 90 ? 'bg-green-500' : v >= 60 ? 'bg-lime-500' : v > 0 ? 'bg-amber-500' : 'bg-gray-300'}" style="width:${v}%"></div></div><span class="text-xs text-gray-500">${v}</span>`; }

    function renderTable() {
        const body = $('pbmBody'); if (!body) return;
        if (S.tab === 'map') return;
        if (!S.rows.length) { body.innerHTML = '<div class="py-10 text-center text-gray-400">لا توجد نتائج.</div>'; return; }
        const allChecked = S.rows.every(r => S.sel.has(r.order_id));
        const th = ([k, l]) => `<th class="p-2 text-right cursor-pointer select-none whitespace-nowrap" data-act="sort" data-col="${k}">${l}${S.sort.col === k ? (S.sort.dir === 'asc' ? ' ▲' : ' ▼') : ''}</th>`;
        const rows = S.rows.map(r => {
            const open = S.expanded.has(r.order_id);
            const moved = r.user_state ? `<div class="text-[11px] text-gray-500">${r.user_state === 'rejected' ? 'رُفض' : 'نُقل'} بواسطة ${esc(r.user_state_by_name || '')} ${fTime(r.user_state_at)}</div>` : '';
            return `<tr class="border-t ${open ? 'bg-blue-50/40' : 'hover:bg-gray-50'}">
              <td class="p-2"><input type="checkbox" data-act="selrow" data-id="${r.order_id}" ${S.sel.has(r.order_id) ? 'checked' : ''}></td>
              <td class="p-2"><button data-act="expand" data-id="${r.order_id}" class="text-gray-500">${open ? '▾' : '◂'}</button></td>
              <td class="p-2"><div class="font-medium">${esc(r.patient_name || '—')}</div><div class="text-[11px] text-gray-400" dir="ltr">${esc(r.national_id || 'بلا رقم قومي')}</div></td>
              <td class="p-2 text-xs" dir="ltr">${esc(r.decree_number || '—')}</td>
              <td class="p-2 text-xs">${esc(r.created_by_name || '—')}</td>
              <td class="p-2 text-xs whitespace-nowrap">${esc(dateRange(r))}</td>
              <td class="p-2 text-xs max-w-xs"><div class="truncate" title="${esc(r.item_summary)}">${esc(r.item_summary || '')}</div><div class="text-[11px] text-gray-400">${esc((r.service_type_names || []).join('، '))}</div></td>
              <td class="p-2 text-xs whitespace-nowrap">${money(r.total_value)}</td>
              <td class="p-2">${badge(r.status)}${r.resurfaced ? ' <span class="text-[10px] bg-orange-100 text-orange-700 rounded px-1" title="كان مرفوضاً وظهر دليل جديد">دليل جديد</span>' : ''}${r.other_decree ? ' <span class="text-[10px] bg-indigo-100 text-indigo-700 rounded px-1">قرار مختلف</span>' : ''}${moved}</td>
              <td class="p-2">${scoreBar(r.score)}</td></tr>
              ${open ? `<tr class="bg-blue-50/40"><td colspan="10" class="p-3" id="pbmDetail${r.order_id}">${detailHtml(r)}</td></tr>` : ''}`;
        }).join('');
        body.innerHTML = `<div class="overflow-x-auto border rounded"><table class="min-w-full text-sm"><thead class="bg-gray-100 text-gray-600 text-xs"><tr>
          <th class="p-2"><input type="checkbox" data-act="selpage" ${allChecked ? 'checked' : ''} title="تحديد كل المعروض في الصفحة"></th><th></th>${COLS.map(th).join('')}</tr></thead><tbody>${rows}</tbody></table></div>`;
    }

    function renderPager() {
        const el = $('pbmPager'); if (!el) return;
        if (S.tab === 'map') { el.innerHTML = ''; return; }
        const size = S.pageSize === 'all' ? S.total : S.pageSize, pages = Math.max(1, Math.ceil(S.total / (size || 1)));
        const opt = v => `<option value="${v}" ${String(S.pageSize) === String(v) ? 'selected' : ''}>${v === 'all' ? 'الكل' : v}</option>`;
        el.innerHTML = `<div class="flex flex-wrap items-center justify-between gap-2 text-sm">
          <div>عرض <select id="pbmPageSize" class="border rounded px-1 py-0.5">${[25, 50, 100, 'all'].map(opt).join('')}</select> من ${S.total}${S.pageSize === 'all' && S.total > ALL_CAP ? ` <span class="text-amber-600">(المعروض أول ${ALL_CAP} فقط — ضيّق الفلتر)</span>` : ''}</div>
          ${S.pageSize === 'all' ? '' : `<div class="flex items-center gap-2"><button data-act="page" data-p="${S.page - 1}" class="px-2 py-1 border rounded" ${S.page <= 1 ? 'disabled' : ''}>السابق</button><span>${S.page} / ${pages}</span><button data-act="page" data-p="${S.page + 1}" class="px-2 py-1 border rounded" ${S.page >= pages ? 'disabled' : ''}>التالي</button></div>`}</div>`;
    }

    /* ─── expanded row: the proposal and its evidence ───────────────────────────────────────────── */
    function detailHtml(r) {
        const d = S.details[r.order_id];
        if (!d) return '<div class="text-gray-400 text-sm">جاري تحميل الدليل…</div>';
        if (d.error) return `<div class="text-red-600 text-sm">${esc(d.error)}</div>`;
        const canApply = can('apply'), open = r.user_state == null || r.user_state === 'rejected';
        const items = (d.items || []).map(it => {
            const st = ITEM_STATUS[it.status] || [it.status, ''];
            const reasons = (it.reasons || []).map(x => `<span class="text-[11px] bg-gray-100 rounded px-1">${esc(REASONS[x] || x)}</span>`).join(' ');
            const pieces = (it.pieces || []).map(p => `<tr class="border-t">
                <td class="p-1" dir="ltr">${esc(p.receipt_id)}</td><td class="p-1" dir="ltr">${esc(p.decree || '—')}</td>
                <td class="p-1">${esc(p.receipt_status || '—')}${p.claim_no ? ` <span class="text-[10px] text-gray-400" dir="ltr">مطالبة ${esc(p.claim_no)}</span>` : ''}</td>
                <td class="p-1 whitespace-nowrap">${esc(fDate(p.date))}${p.dd ? ` <span class="text-amber-600 text-[11px]">(${p.dd > 0 ? '±' : ''}${p.dd} يوم)</span>` : ''}${p.kind && p.kind !== 'none' ? ' <span class="text-[10px] bg-sky-100 text-sky-700 rounded px-1" title="تاريخ مأخوذ من ملاحظات الفاتورة">ملاحظات</span>' : ''}</td>
                <td class="p-1">${esc(p.item)}</td><td class="p-1">${qtyFmt(p.qty)} / ${qtyFmt(p.piece_qty)}</td><td class="p-1">${money(p.value)} / ${money(p.piece_value)}</td><td class="p-1 text-[11px]">${esc(p.site || '')}</td></tr>`).join('');
            return `<div class="border rounded bg-white p-2 mb-2">
              <div class="flex flex-wrap justify-between gap-2 text-sm"><div><b>${esc(it.name)}</b> <span class="text-gray-500">× ${qtyFmt(it.qty)} · ${money(it.value)} ج.م · ${esc(fDate(it.date))}</span></div>
              <div class="${st[1]} font-semibold">${esc(st[0])}${it.status === 'PARTIAL' ? ` ${Math.round(num(it.coverage) * 100)}%` : ''}</div></div>
              <div class="text-[11px] text-gray-400 my-1">هوية الصنف: ${it.conf === 'mapped' ? 'مربوط' : it.conf === 'auto' ? 'مطابقة تلقائية' : it.conf === 'ignored' ? 'مُتجاهل' : 'غير مربوط'} ${it.canon ? `· <span dir="ltr">${esc(it.canon)}</span>` : ''} ${reasons}</div>
              ${pieces ? `<div class="overflow-x-auto"><table class="min-w-full text-xs"><thead class="text-gray-500"><tr><th class="p-1 text-right">الإيصال</th><th class="p-1 text-right">القرار</th><th class="p-1 text-right">حالة الإيصال</th><th class="p-1 text-right">تاريخ الخدمة</th><th class="p-1 text-right">الصنف بالفاتورة</th><th class="p-1 text-right">كمية (مستخدمة/القطعة)</th><th class="p-1 text-right">قيمة (مستخدمة/القطعة)</th><th class="p-1 text-right">الموقع</th></tr></thead><tbody>${pieces}</tbody></table></div>` : '<div class="text-xs text-gray-400">لا توجد قطعة فاتورة مطابقة.</div>'}</div>`;
        }).join('');
        const reasons = (r.reasons || []).map(x => `<span class="text-[11px] bg-amber-50 text-amber-700 rounded px-1">${esc(reasonText(x))}</span>`).join(' ');
        const btn = (act, d2, cls, txt, extra) => `<button data-act="${act}" data-d="${d2}" data-id="${r.order_id}" class="px-3 py-1 rounded text-sm ${cls}" ${extra || ''}>${txt}</button>`;
        const actions = !canApply ? '' : (open ? `
            ${['ALL_SOLID', 'ALL_MATCHED'].includes(r.status) ? btn('one', 'confirmed_billed', 'bg-green-600 text-white', 'تأكيد: فُوتر بالفعل ← مُسجَّل') : ''}
            ${r.status === 'PARTLY_BILLED' ? btn('one', 'confirmed_billed_partial', 'bg-amber-600 text-white', 'تأكيد رغم الجزئي (تحقق أولاً)') : ''}
            ${btn('one', 'sent_submitted', 'bg-blue-600 text-white', 'إرسال إلى المُسجَّلة (قرار يدوي)')}
            ${r.user_state === 'rejected' ? btn('one', 'returned_pending', 'bg-gray-700 text-white', 'إلغاء الرفض') : btn('one', 'rejected', 'bg-gray-500 text-white', 'رفض المقترح')}`
            : btn('one', 'returned_pending', 'bg-gray-700 text-white', 'إرجاع إلى المعلّق'));
        return `<div>
          <div class="flex flex-wrap items-center gap-2 mb-2">${badge(r.status)} <span class="text-xs text-gray-500">الدرجة ${num(r.score)} · قرار الطلب ${esc(r.decree_number || '—')} · أُنشئ ${fTime(r.order_created_at)}</span> ${reasons}</div>
          ${r.user_note ? `<div class="text-xs text-gray-600 mb-2">ملاحظة: ${esc(r.user_note)}</div>` : ''}
          ${items}
          <div class="flex flex-wrap gap-2 mt-2">${actions}
            <button data-act="ledger" data-id="${r.order_id}" class="px-3 py-1 rounded text-sm bg-white border"><i class="ri-list-check-2"></i> كل مشتريات المريض المحفوظة بعد ذلك</button>
            ${can('runnow') ? `<button data-act="rerun" data-id="${r.order_id}" class="px-3 py-1 rounded text-sm bg-white border" title="يعيد تقييم هذا الطلب فقط على بيانات الفواتير المحفوظة"><i class="ri-restart-line"></i> إعادة تقييم</button>` : ''}</div></div>`;
    }

    async function loadDetail(id) {
        if (S.details[id]) return;
        try { const r = (await rest(`pbm_findings?select=items&order_id=eq.${id}`)).data || []; S.details[id] = { items: (r[0] && r[0].items) || [] }; }
        catch (e) { S.details[id] = { error: 'تعذّر تحميل الدليل: ' + e.message }; }
        const row = S.rows.find(x => x.order_id === id), cell = $('pbmDetail' + id);
        if (row && cell) cell.innerHTML = detailHtml(row);
    }

    /* ─── "I'm not convinced": every saved purchasing of the patient ───────────────────────────── */
    async function openLedger(id, all) {
        const r = S.rows.find(x => x.order_id === id); if (!r) return;
        if (!r.national_id) { toast('المريض بلا رقم قومي — لا يمكن عرض مشترياته.', 'warning'); return; }
        const from = all ? null : (() => { const d = new Date(r.dispensing_date || Date.now()); d.setDate(d.getDate() - 7); return d.toISOString().slice(0, 10); })();
        showModal(`<div class="bg-white rounded-xl shadow-xl w-full max-w-6xl max-h-[90vh] overflow-hidden flex flex-col"><div class="p-3 border-b font-bold">مشتريات ${esc(r.patient_name || '')} المحفوظة${from ? ' منذ ' + from : ''}</div><div class="p-6 text-gray-400">جاري التحميل…</div></div>`);
        try {
            const [rows, others] = await Promise.all([
                rpc('pbm_patient_ledger', { p_national_id: r.national_id, p_from: from, p_limit: 1500 }),
                rest(`pbm_findings?select=order_id,items&national_id=eq.${encodeURIComponent(r.national_id)}&is_open=eq.true&order_id=neq.${id}`).then(x => x.data || []).catch(() => []),
            ]);
            const mine = new Set(), other = new Map();
            ((S.details[id] || {}).items || []).forEach(it => (it.pieces || []).forEach(p => mine.add(p.line_key + '.' + p.piece_no)));
            others.forEach(o => (o.items || []).forEach(it => (it.pieces || []).forEach(p => other.set(p.line_key + '.' + p.piece_no, o.order_id))));
            S._ledger = { id, rows: rows || [], mine, other, from };
            renderLedger();
        } catch (e) { showModal(`<div class="bg-white rounded-xl p-6 max-w-md text-red-600">تعذّر التحميل: ${esc(e.message)}<div class="mt-3"><button data-act="closemodal" class="px-3 py-1 border rounded">إغلاق</button></div></div>`); }
    }

    function renderLedger() {
        const L = S._ledger; if (!L) return;
        const q = (($('pbmLedgerQ') || {}).value || '').trim().toLowerCase();
        const byReceipt = new Map();
        L.rows.filter(x => !q || [x.item_name, x.receipt_id, x.decree_number].join(' ').toLowerCase().includes(q)).forEach(x => {
            const k = x.receipt_id + '|' + x.decree_number; if (!byReceipt.has(k)) byReceipt.set(k, []); byReceipt.get(k).push(x);
        });
        const body = [...byReceipt.entries()].map(([k, rows]) => {
            const h = rows[0];
            return `<div class="border rounded mb-2"><div class="bg-gray-100 px-2 py-1 text-xs flex flex-wrap gap-3"><b dir="ltr">إيصال ${esc(h.receipt_id)}</b><span dir="ltr">قرار ${esc(h.decree_number || '—')}</span><span>الحالة: ${esc(h.receipt_status || '—')} ${esc(h.receipt_status_text || '')}</span>${h.claim_no ? `<span>مطالبة ${esc(h.claim_no)}</span>` : ''}<span>إجمالي ${money(h.receipt_value)}</span><span>${esc(h.source_site || '')}</span></div>
              <table class="min-w-full text-xs"><tbody>${rows.map(x => {
                const key = x.line_key + '.' + x.piece_no, isMine = L.mine.has(key), o = L.other.get(key);
                return `<tr class="border-t ${isMine ? 'bg-green-50' : o ? 'bg-orange-50' : ''}"><td class="p-1">${esc(fDate(x.service_date))}${x.kind && x.kind !== 'none' ? ` <span class="text-[10px] bg-sky-100 text-sky-700 rounded px-1">ملاحظات (الأصل ${esc(fDate(x.main_date))})</span>` : ''}</td><td class="p-1">${esc(x.item_name)}</td><td class="p-1">كمية السطر ${qtyFmt(x.quantity)}</td><td class="p-1">${money(x.value)} من ${money(x.line_value)}</td><td class="p-1">${isMine ? '<span class="text-green-700 font-semibold">يغطّي هذا الطلب</span>' : o ? `<span class="text-orange-700">استُهلك بطلب معلّق آخر #${o}</span>` : ''}</td></tr>`;
              }).join('')}</tbody></table></div>`;
        }).join('') || '<div class="p-6 text-gray-400 text-center">لا توجد مشتريات محفوظة.</div>';
        showModal(`<div class="bg-white rounded-xl shadow-xl w-full max-w-6xl max-h-[90vh] overflow-hidden flex flex-col">
          <div class="p-3 border-b flex flex-wrap items-center gap-2"><b>كل المشتريات المحفوظة للمريض ${L.from ? 'منذ ' + esc(L.from) : '(من البداية)'} — ${L.rows.length} سطر</b>
            <input id="pbmLedgerQ" value="${esc(q)}" placeholder="بحث بالصنف / الإيصال / القرار" class="border rounded px-2 py-1 text-sm">
            ${L.from ? `<button data-act="ledgerall" data-id="${L.id}" class="px-2 py-1 border rounded text-sm">عرض من البداية</button>` : ''}
            <button data-act="closemodal" class="px-3 py-1 border rounded text-sm mr-auto">إغلاق</button></div>
          <div class="p-3 overflow-y-auto">${body}</div></div>`);
        const inp = $('pbmLedgerQ'); if (inp) { inp.addEventListener('input', renderLedger); if (q) { inp.focus(); inp.setSelectionRange(q.length, q.length); } }
    }

    function showModal(html) { const m = $('pbmModal'); if (!m) return; m.innerHTML = html; m.classList.remove('hidden'); }
    function closeModal() { const m = $('pbmModal'); if (m) { m.classList.add('hidden'); m.innerHTML = ''; } }

    /* ─── decisions ─────────────────────────────────────────────────────────────────────────────── */
    const DEC = {
        confirmed_billed: { t: 'تأكيد: فُوتر بالفعل', verb: 'سيُنقل إلى «مُسجَّل» ويختفي من المعلّق في كل الوحدات', note: false },
        sent_submitted:   { t: 'إرسال إلى المُسجَّلة', verb: 'سيُنقل إلى «مُسجَّل» بقرار يدوي منك دون الاعتماد على المطابقة', note: true },
        rejected:         { t: 'رفض المقترح', verb: 'يبقى معلّقاً ولن يُقترح مجدداً إلا إذا ظهر دليل جديد', note: true },
        returned_pending: { t: 'إرجاع إلى المعلّق', verb: 'يعود الطلب إلى «معلّق» في متابعة القرارات المغلقة', note: false },
    };

    function askDecision(ids, decision, statusCount, partial) {
        const m = DEC[decision]; if (!m) return Promise.resolve(null);
        const rows = Object.entries(statusCount).map(([s, n]) => `<li>${n} × ${esc((ORDER_STATUS[s] || { t: s }).t)}</li>`).join('');
        const warn = decision === 'sent_submitted' && (statusCount.NOT_FOUND || statusCount.CANNOT_EVALUATE || statusCount.TOO_NEW)
            ? '<div class="mt-2 p-2 rounded bg-red-50 text-red-700 text-xs">تنبيه: بين المحدد طلبات لا دليل على فوترتها. تأكد أنك تريد تسجيلها يدوياً.</div>' : '';
        const incl = decision === 'confirmed_billed' && statusCount.PARTLY_BILLED
            ? `<label class="flex items-center gap-2 mt-2 text-xs"><input id="pbmAllowPartial" type="checkbox" ${partial ? 'checked' : ''}> تضمين «المفوتر جزئياً» (${statusCount.PARTLY_BILLED}) — تأكيد إضافي مطلوب</label>` : '';
        return new Promise(resolve => {
            showModal(`<div class="bg-white rounded-xl shadow-xl w-full max-w-md p-4"><div class="font-bold mb-1">${esc(m.t)} — ${ids.length} طلب</div>
              <ul class="text-sm list-disc pr-5 text-gray-700">${rows}</ul><div class="text-sm text-gray-600 mt-2">${esc(m.verb)}.</div>${warn}${incl}
              ${m.note ? '<textarea id="pbmNote" rows="2" placeholder="ملاحظة (اختياري)" class="w-full border rounded mt-2 p-2 text-sm"></textarea>' : ''}
              <div class="flex gap-2 justify-end mt-3"><button id="pbmNo" class="px-3 py-1 border rounded">إلغاء</button><button id="pbmYes" class="px-4 py-1 rounded bg-blue-600 text-white">تنفيذ</button></div></div>`);
            $('pbmNo').onclick = () => { closeModal(); resolve(null); };
            $('pbmYes').onclick = () => { const out = { note: ($('pbmNote') || {}).value || null, allowPartial: !!($('pbmAllowPartial') || {}).checked }; closeModal(); resolve(out); };
        });
    }

    async function runDecision(idList, decision, statusMap) {
        if (!can('apply')) { toast('ليست لديك صلاحية التنفيذ', 'error'); return; }
        const partialMode = decision === 'confirmed_billed_partial'; if (partialMode) decision = 'confirmed_billed';
        const sc = {}; idList.forEach(id => { const s = statusMap.get(id) || '?'; sc[s] = (sc[s] || 0) + 1; });
        const ans = await askDecision(idList, decision, sc, partialMode); if (!ans) return;
        let ids = idList;
        if (decision === 'confirmed_billed') {
            const allow = partialMode || ans.allowPartial;
            ids = idList.filter(id => ['ALL_SOLID', 'ALL_MATCHED'].includes(statusMap.get(id)) || (allow && statusMap.get(id) === 'PARTLY_BILLED'));
            if (!ids.length) { toast('لا يوجد بين المحدد ما يصلح للتأكيد.', 'warning'); return; }
        }
        S.busy = true; let applied = 0; const skipped = [];
        try {
            for (let i = 0; i < ids.length; i += 500) {
                const res = await rpc('pbm_apply_decision', { p_order_ids: ids.slice(i, i + 500), p_decision: decision, p_note: ans.note, p_allow_partial: partialMode || ans.allowPartial });
                applied += num(res.applied); (res.skipped || []).forEach(s => skipped.push(s));
            }
        } catch (e) { toast('تعذّر التنفيذ: ' + e.message, 'error'); S.busy = false; await reloadAll(true); return; }
        S.busy = false;
        ids.forEach(id => S.sel.delete(id));
        const why = {}; skipped.forEach(s => { why[s.why] = (why[s.why] || 0) + 1; });
        toast(`تم تنفيذ ${applied} من ${ids.length}` + (skipped.length ? ' — تخطّي: ' + Object.entries(why).map(([w, n]) => `${n} (${skipText(w)})`).join('، ') : ''), skipped.length ? 'warning' : 'success');
        // other modules cache the pending list — tell them it changed
        try { if (global.AppCache && global.AppCache.invalidate) global.AppCache.invalidate('pending_decree_orders_full'); } catch (_) { /* optional */ }
        try { global.dispatchEvent(new CustomEvent('pbm:applied', { detail: { decision, applied } })); } catch (_) { /* optional */ }
        await reloadAll(true);
    }

    /* ─── mapping tab ───────────────────────────────────────────────────────────────────────────── */
    async function loadCanon() {
        if (S.canon) return;
        const rows = (await rest('pbm_item_map?select=canonical,label,n_seen&side=eq.smc&canonical=not.is.null&order=n_seen.desc&limit=3000')).data || [];
        const m = new Map(); rows.forEach(r => { if (!m.has(r.canonical)) m.set(r.canonical, r.label || r.canonical); });
        S.canon = [...m.entries()].map(([c, l]) => ({ c, l }));
    }

    async function loadMap() {
        ['pbmFilters', 'pbmBulk', 'pbmPager'].forEach(i => { if ($(i)) $(i).innerHTML = ''; });
        // self-load: a cached old loader.js must not leave the previous tab's rows under this tab
        if (!global.PBMMapping) {
            $('pbmBody').textContent = 'جاري التحميل…';
            try {
                await new Promise((ok, no) => { const s = document.createElement('script'); s.src = 'modules/pbm-mapping.js?v=20261216b'; s.onload = ok; s.onerror = no; document.head.appendChild(s); });
            } catch (_) { $('pbmBody').textContent = 'تعذّر تحميل modules/pbm-mapping.js — تأكد من رفع الملف'; return; }
        }
        if (S.tab !== 'map') return;
        return global.PBMMapping.render($('pbmBody'), { rest, rpc, toast, canMap: can('mapitems') });
    }

    async function loadMapOld() {
        $('pbmBody').innerHTML = '<div class="py-10 text-center text-gray-400">جاري التحميل…</div>';
        try {
            await loadCanon();
            const qq = sanitize(S.mapQ);
            const st = S.mapStatus;
            const src = st === 'pending' ? '' : '&source=eq.user';
            const r = await rest(`pbm_item_map?select=id,raw_text,status,canonical,label,affected_orders,suggestions,source,mapped_at&side=eq.em&status=eq.${st}${src}${qq ? `&raw_text=ilike.*${encodeURIComponent(qq)}*` : ''}&order=affected_orders.desc,raw_text.asc&limit=300`);
            S.mapRows = r.data || [];
        } catch (e) { $('pbmBody').innerHTML = `<div class="p-6 text-red-600">تعذّر التحميل: ${esc(e.message)}</div>`; return; }
        renderFilters(); renderBulk(); renderPager();
        const canMap = can('mapitems');
        const opts = (S.canon || []).map(x => `<option value="${esc(x.l)}" label="${esc(x.c)}"></option>`).join('');
        const rows = S.mapRows.map(m => {
            const sug = (m.suggestions || []).map(s => `<button data-act="mapsug" data-id="${m.id}" data-c="${esc(s.canonical)}" class="px-2 py-0.5 rounded bg-blue-50 text-blue-700 text-xs border border-blue-200" title="تشابه ${s.score}">${esc(s.label)}</button>`).join(' ');
            return `<tr class="border-t"><td class="p-2 text-sm font-medium">${esc(m.raw_text)}</td><td class="p-2 text-xs">${num(m.affected_orders)}</td>
              <td class="p-2">${m.status === 'mapped' ? `<span class="text-green-700 text-xs">← ${esc(m.label || m.canonical)}</span>` : m.status === 'ignored' ? '<span class="text-gray-500 text-xs">مُتجاهل</span>' : (sug || '<span class="text-xs text-gray-400">لا اقتراحات</span>')}</td>
              <td class="p-2">${canMap ? `<div class="flex gap-1 items-center"><input list="pbmCanonList" data-mapinput="${m.id}" placeholder="ابحث عن الصنف في فواتير SMC" class="border rounded px-2 py-1 text-xs w-56">
                <button data-act="mapsel" data-id="${m.id}" class="px-2 py-1 rounded bg-green-600 text-white text-xs">ربط</button>
                ${m.status === 'ignored' ? '' : `<button data-act="mapignore" data-id="${m.id}" class="px-2 py-1 rounded bg-gray-200 text-xs" title="خدمة لا تظهر في فواتير SMC">تجاهل</button>`}
                ${m.status !== 'pending' ? `<button data-act="mapreset" data-id="${m.id}" class="px-2 py-1 rounded bg-white border text-xs">إعادة للانتظار</button>` : ''}</div>` : '<span class="text-xs text-gray-400">عرض فقط</span>'}</td></tr>`;
        }).join('');
        $('pbmBody').innerHTML = `<datalist id="pbmCanonList">${opts}</datalist>
          <div class="text-xs text-gray-500 mb-2">كل اسم صنف في متابعة القرارات المغلقة لا يطابق أي صنف بفواتير SMC يظهر هنا. اختر الصنف المقابل (أو «تجاهل»)، وسيُستخدم الربط في كل المطابقات القادمة. الأسماء ذات أكبر عدد طلبات متأثرة أولاً.</div>
          ${S.mapRows.length ? `<div class="overflow-x-auto border rounded"><table class="min-w-full"><thead class="bg-gray-100 text-xs text-gray-600"><tr><th class="p-2 text-right">اسم الصنف (متابعة القرارات)</th><th class="p-2 text-right">طلبات متأثرة</th><th class="p-2 text-right">اقتراحات / الربط الحالي</th><th class="p-2 text-right">إجراء</th></tr></thead><tbody>${rows}</tbody></table></div>` : '<div class="py-10 text-center text-gray-400">لا توجد أصناف في هذه القائمة.</div>'}`;
    }

    async function doMap(id, status, canonical) {
        try { await rpc('pbm_map_item', { p_id: id, p_status: status, p_canonical: canonical || null }); toast('تم الحفظ — يُطبَّق في المطابقة التالية', 'success'); await loadCounts(); renderTabs(); await loadMap(); }
        catch (e) { toast('تعذّر الحفظ: ' + e.message, 'error'); }
    }

    /* ─── runs ──────────────────────────────────────────────────────────────────────────────────── */
    async function requestRun(mode, scope) {
        if (!can('runnow')) return;
        if (mode === 'sync_match' && !confirm('سيقرأ النظام الفواتير من موقع SMC أولاً (قد يستغرق وقتاً طويلاً) ثم تعمل المطابقة تلقائياً. متابعة؟')) return;
        S.busy = true; renderRunBtns();
        try {
            const r = await axios.post(`${SUPABASE_URL}/functions/v1/trigger-pbm-run`, { mode, scope: scope || {} }, { headers: headers(), validateStatus: () => true });
            if (r.status >= 400) throw new Error((r.data && r.data.error) || `HTTP ${r.status}`);
            toast(mode === 'sync_match' ? 'تم إرسال طلب المزامنة — ستعمل المطابقة تلقائياً بعد انتهائها.' : 'تم إرسال طلب المطابقة…', 'info');
            pollRun(r.data.request_id, mode === 'sync_match' ? 3 * 36e5 : 20 * 6e4, mode === 'sync_match' ? 30000 : 4000);
        } catch (e) { S.busy = false; renderRunBtns(); toast('تعذّر بدء التشغيل: ' + e.message, 'error'); }
    }

    function pollRun(id, maxMs, every) {
        clearInterval(S.poll); const t0 = Date.now();
        const tick = async () => {
            try {
                const r = (await rest(`pbm_runs?select=status,error&id=eq.${id}`)).data[0];
                if (r && (r.status === 'done' || r.status === 'error')) {
                    clearInterval(S.poll); S.busy = false;
                    toast(r.status === 'done' ? 'اكتملت المطابقة' : 'فشل التشغيل: ' + (r.error || ''), r.status === 'done' ? 'success' : 'error');
                    S.details = {}; await reloadAll(true); return;
                }
                await loadCounts(); renderBanner();
            } catch (_) { /* keep polling */ }
            if (Date.now() - t0 > maxMs) { clearInterval(S.poll); S.busy = false; renderRunBtns(); toast('انتهت مهلة الانتظار — راجع سجل GitHub Actions.', 'warning'); }
        };
        S.poll = setInterval(tick, every);
    }

    /* ─── export ────────────────────────────────────────────────────────────────────────────────── */
    async function exportCsv() {
        try {
            const idsQ = S.sel.size ? `&order_id=in.(${[...S.sel.keys()].slice(0, 2000).join(',')})` : '';
            const parts = S.sel.size ? [] : filterParts();
            const rows = (await rest(`pbm_findings?select=${LIST_COLS}${parts.length ? '&' + parts.join('&') : ''}${idsQ}&order=${S.sort.col}.${S.sort.dir}.nullslast,order_id.asc&limit=${ALL_CAP}`)).data || [];
            const head = ['order_id', 'المريض', 'الرقم القومي', 'القرار', 'أنشأه', 'تاريخ الصرف', 'الأصناف', 'القيمة', 'الحالة', 'الدرجة', 'الأسباب', 'أنواع الخدمة', 'حالة المستخدم'];
            const cell = v => { const s = String(v ?? ''); return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
            const lines = [head.join(',')].concat(rows.map(r => [r.order_id, r.patient_name, r.national_id, r.decree_number, r.created_by_name, r.dispensing_date, r.item_summary, r.total_value,
                (ORDER_STATUS[r.status] || {}).t || r.status, r.score, (r.reasons || []).map(reasonText).join(' | '), (r.service_type_names || []).join(' | '), r.user_state || ''].map(cell).join(',')));
            const blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
            const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `pending-billing-${new Date().toISOString().slice(0, 10)}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
        } catch (e) { toast('تعذّر التصدير: ' + e.message, 'error'); }
    }

    /* ─── events ────────────────────────────────────────────────────────────────────────────────── */
    function readFilters() {
        const v = id => ($(id) || {}).value || '';
        S.f = { q: v('pbmQ'), status: v('pbmFStatus'), user: v('pbmFUser'), type: v('pbmFType'), decree: v('pbmFDecree'), dFrom: v('pbmFDFrom'), dTo: v('pbmFDTo'),
            cFrom: v('pbmFCFrom'), cTo: v('pbmFCTo'), minScore: v('pbmFScore'), otherDecree: !!($('pbmFOther') || {}).checked };
    }
    let debounce = null;

    function wire(sec) {
        sec.addEventListener('click', async ev => {
            const el = ev.target.closest('[data-act]'); if (!el) return;
            const act = el.dataset.act, id = el.dataset.id ? Number(el.dataset.id) : null;
            if (act === 'tab') { S.tab = el.dataset.tab; S.page = 1; S.expanded.clear(); renderTabs(); return loadRows(); }
            if (act === 'reload') { S.details = {}; return reloadAll(true); }
            if (act === 'run') return requestRun('match');
            if (act === 'runsync') return requestRun('sync_match');
            if (act === 'rerun') return requestRun('match', { order_ids: [id] });
            if (act === 'sort') { const c = el.dataset.col; S.sort = { col: c, dir: S.sort.col === c && S.sort.dir === 'desc' ? 'asc' : 'desc' }; S.page = 1; return loadRows(); }
            if (act === 'page') { S.page = Math.max(1, Number(el.dataset.p)); return loadRows(); }
            if (act === 'clearfilters') { S.f = { status: '', user: '', dFrom: '', dTo: '', cFrom: '', cTo: '', type: '', decree: '', q: '', minScore: '', otherDecree: false }; S.page = 1; return loadRows(); }
            if (act === 'export') return exportCsv();
            if (act === 'expand') {
                if (S.expanded.has(id)) S.expanded.delete(id); else S.expanded.add(id);
                renderTable(); if (S.expanded.has(id)) loadDetail(id); return;
            }
            if (act === 'selrow') { if (el.checked) { const r = S.rows.find(x => x.order_id === id); S.sel.set(id, r ? r.status : '?'); } else S.sel.delete(id); return renderBulk(); }
            if (act === 'selpage') { S.rows.forEach(r => { if (el.checked) S.sel.set(r.order_id, r.status); else S.sel.delete(r.order_id); }); renderTable(); return renderBulk(); }
            if (act === 'selnone') { S.sel.clear(); renderTable(); return renderBulk(); }
            if (act === 'selmatching') {
                try {
                    const rows = (await rest(`pbm_findings?select=order_id,status&${filterParts().join('&')}&order=order_id.asc&limit=${ALL_CAP}`)).data || [];
                    rows.forEach(r => S.sel.set(r.order_id, r.status));
                    toast(`تم تحديد ${rows.length} طلب` + (S.total > ALL_CAP ? ` (الحد الأقصى ${ALL_CAP})` : ''), 'info');
                } catch (e) { toast(e.message, 'error'); }
                renderTable(); return renderBulk();
            }
            if (act === 'bulk') return runDecision([...S.sel.keys()], el.dataset.d, S.sel);
            if (act === 'one') { const r = S.rows.find(x => x.order_id === id); return runDecision([id], el.dataset.d, new Map([[id, r ? r.status : '?']])); }
            if (act === 'ledger') return openLedger(id, false);
            if (act === 'ledgerall') return openLedger(id, true);
            if (act === 'closemodal') return closeModal();
            if (act === 'mapsug') return doMap(id, 'mapped', el.dataset.c);
            if (act === 'mapsel') {
                const inp = sec.querySelector(`[data-mapinput="${id}"]`), label = (inp && inp.value || '').trim();
                const hit = (S.canon || []).find(x => x.l === label); if (!hit) { toast('اختر الصنف من القائمة المقترحة', 'warning'); return; }
                return doMap(id, 'mapped', hit.c);
            }
            if (act === 'mapignore') return doMap(id, 'ignored');
            if (act === 'mapreset') return doMap(id, 'pending');
        });
        sec.addEventListener('change', ev => {
            const t = ev.target;
            if (t.id === 'pbmPageSize') { S.pageSize = t.value === 'all' ? 'all' : Number(t.value); S.page = 1; return loadRows(); }
            if (t.id === 'pbmMapStatus') { S.mapStatus = t.value; return loadMap(); }
            if (t.id && t.id.startsWith('pbmF') || t.id === 'pbmQ') { readFilters(); S.page = 1; loadRows(); }
        });
        sec.addEventListener('input', ev => {
            const t = ev.target;
            if (t.id === 'pbmMapQ') { S.mapQ = t.value; clearTimeout(debounce); debounce = setTimeout(loadMap, 350); }
            else if (t.id === 'pbmQ' || t.id === 'pbmFDecree' || t.id === 'pbmFScore') { clearTimeout(debounce); debounce = setTimeout(() => { readFilters(); S.page = 1; loadRows(); }, 450); }
        });
    }

    /* ─── entry point ───────────────────────────────────────────────────────────────────────────── */
    async function open() {
        const sec = ensureSection();
        if (!global.AccessControl) { sec.innerHTML = '<div class="p-6 text-red-600" dir="rtl">تعذّر التحقق من الصلاحيات (access-control.js غير محمّل).</div>'; return; }   // fail closed
        if (!global.AccessControl.guard(SECTION_ID, MODULE_ID, TITLE)) return;
        mountShell(sec);
        if (!$('pbmStyle')) { const st = document.createElement('style'); st.id = 'pbmStyle'; st.textContent = CSS; document.head.appendChild(st); }
        await Promise.all([loadCounts(), loadFilterLists()]);
        renderBanner(); renderRunBtns(); renderTabs(); renderFilters();
        // land on the first tab that has something, so the page never opens empty
        const c = S.counts || {}, order = ['strong', 'proposed', 'partly', 'notfound', 'cannot', 'all'];
        if (!(TABS[S.tab].cnt(c) > 0)) S.tab = order.find(k => num(TABS[k].cnt(c)) > 0) || 'all';
        await loadRows();
    }

    function init() {
        try {
            global.loadPendingBillingRecon = open;
            global.pendingBillingReconReady = true;
            console.log('✅ Pending Billing Reconciler ready');
        } catch (e) { console.error('❌ Pending Billing Reconciler failed:', e); }
    }
    global.__pbm = { S, filterParts, ORDER_STATUS, reasonText, skipText };   // test hook only
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})(window);
