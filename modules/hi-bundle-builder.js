/* ══ HEALTH-INSURANCE WORKFLOW (hi-*) ══ page: «تكوين الحِزم (Bundles) من فاتورة مسجّلة» ══ */
/**
 * Bundle builder (hi-bundle-builder.js)
 *
 * Pick an ALREADY SAVED dispensing bill → its items appear with their codes and quantities → untick what you do not want,
 * type the bundle name → «حفظ كحزمة». The codes are copied into the bundle tables, so nobody has to look codes up by hand.
 *
 * HOW A BILL IS STORED (no separate bills table):
 *   one press of «حفظ» on the dispensing screen = one row per item in `purchases`, all sharing the same
 *   approval_id + service_date + created_at.  «رقم الصرف» = the id of the first row of that group.
 *
 * WRITES TO:  hi_bundles (name, note, match_text, is_active, sort_order)  ·  hi_bundle_items (bundle_id, service_item_id, quantity, sort_order)
 * READS FROM: purchases · service_items_backup · approvals(+patients) · hi_bundles · hi_bundle_items
 * Lines typed as «صنف آخر» (service_item_id = NULL, custom name) have no catalogue code → they cannot be part of a bundle and are shown greyed out.
 *
 * Who sees it: nobody by default — tick it per user in إدارة المستخدمين (loader.js id 'hibundles', allowedRoles [] → fails closed).
 * Wiring: loader.js → SIDEBAR_BUTTONS id 'hibundles' · section 'hiBundleBuilderSection' · window.loadHiBundleBuilder() on open.
 */
(function () {
    'use strict';
    window.hiBundleBuilderReady = false;

    const SUPABASE_URL = 'https://rwvxhoubyztyeeyhamrn.supabase.co';
    const ID_CHUNK = 120, MAX_LINES = 3000;

    const $ = id => document.getElementById(id);
    const esc = v => String(v == null ? '' : v).replace(/[&<>"'`]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' }[c]));
    const hdr = () => (window.getHeaders ? window.getHeaders() : {});
    const toast = (m, t) => { if (window.showToast) window.showToast(m, t || 'info'); else console.log(m); };
    const num = v => { const n = Number(v); return isFinite(n) ? n : 0; };
    const errMsg = e => e?.response?.data?.message || e?.message || '';
    const clean = s => String(s == null ? '' : s).replace(/&amp;/gi, '&').trim();
    const chunk = (arr, n) => { const out = []; for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n)); return out; };
    const isoDay = d => { const p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };
    const money = v => (Math.round(num(v) * 100) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

    const S = {
        from: '', to: '', q: '', bills: [], loading: false, seq: 0,
        sel: null,            // the bill being turned into a bundle: { billNo, lines:[{...,use,qty}] }
        bundles: [], busy: false
    };

    /* ══════════════ data ══════════════ */
    async function getAll(url) {
        const out = [];
        for (let off = 0; off < MAX_LINES; off += 1000) {
            const r = await axios.get(url + `&limit=1000&offset=${off}`, { headers: hdr() });
            const rows = r.data || []; out.push(...rows);
            if (rows.length < 1000) break;
        }
        return out;
    }
    async function lookup(table, select, ids, col) {
        const out = [], want = [...new Set(ids.filter(x => x != null))];
        for (const part of chunk(want, ID_CHUNK)) {
            const r = await axios.get(`${SUPABASE_URL}/rest/v1/${table}?select=${select}&${col || 'id'}=in.(${part.map(encodeURIComponent).join(',')})&limit=1000`, { headers: hdr() });
            out.push(...(r.data || []));
        }
        return out;
    }
    const COLS = 'id,approval_id,service_item_id,quantity,unit_price,service_date,created_at,custom_item_name';

    // group purchases rows into bills (same approval + service date + submission time)
    async function buildBills(lines) {
        const groups = new Map();
        lines.forEach(r => {
            const k = `${r.approval_id}|${r.service_date || ''}|${r.created_at || ''}`;
            if (!groups.has(k)) groups.set(k, []);
            groups.get(k).push(r);
        });
        const [items, aps] = await Promise.all([
            lookup('service_items_backup', 'id,item_name', lines.map(l => l.service_item_id)),
            lookup('approvals', 'id,approval_number,patients(name)', lines.map(l => l.approval_id))
        ]);
        const itemName = {}; items.forEach(i => { itemName[i.id] = clean(i.item_name); });
        const apById = {}; aps.forEach(a => { apById[a.id] = a; });
        const bills = [];
        groups.forEach(rows => {
            rows.sort((a, b) => num(a.id) - num(b.id));
            const f = rows[0], ap = apById[f.approval_id] || {};
            bills.push({
                billNo: f.id, serviceDate: f.service_date || '', patient: ap.patients?.name || '', approvalNo: ap.approval_number || '',
                lines: rows.map(r => ({
                    id: r.id, code: r.service_item_id, custom: !!r.custom_item_name || r.service_item_id == null,
                    name: r.custom_item_name ? clean(r.custom_item_name) : (itemName[r.service_item_id] || ('#' + r.service_item_id)),
                    qty: num(r.quantity), price: num(r.unit_price)
                }))
            });
        });
        bills.sort((a, b) => b.billNo - a.billNo);
        return bills;
    }

    async function loadBills() {
        const my = ++S.seq; S.loading = true; renderBills();
        try {
            const lines = await getAll(`${SUPABASE_URL}/rest/v1/purchases?select=${COLS}&service_date=gte.${S.from}&service_date=lte.${S.to}&order=created_at.desc,id.desc`);
            const bills = await buildBills(lines);
            if (my !== S.seq) return;
            S.bills = bills;
        } catch (e) { if (my === S.seq) { S.bills = []; toast('تعذر تحميل الفواتير: ' + errMsg(e), 'error'); } }
        finally { if (my === S.seq) { S.loading = false; renderBills(); } }
    }

    // direct lookup by the number shown in the app (= id of the bill's first row)
    async function openByNumber() {
        const n = parseInt(($('hbNo').value || '').replace(/\D/g, ''), 10);
        if (!n) { toast('اكتب رقم الصرف', 'error'); return; }
        try {
            const r = await axios.get(`${SUPABASE_URL}/rest/v1/purchases?select=${COLS}&id=eq.${n}`, { headers: hdr() });
            const row = (r.data || [])[0];
            if (!row) { toast('لا توجد فاتورة بهذا الرقم', 'error'); return; }
            let u = `${SUPABASE_URL}/rest/v1/purchases?select=${COLS}&approval_id=eq.${row.approval_id}&service_date=eq.${row.service_date}&order=id.asc`;
            u += row.created_at ? `&created_at=eq.${encodeURIComponent(row.created_at)}` : '&created_at=is.null';
            const rows = await getAll(u);
            const bills = await buildBills(rows);
            if (bills[0]) selectBill(bills[0]);
        } catch (e) { toast('تعذر فتح الفاتورة: ' + errMsg(e), 'error'); }
    }

    /* ══════════════ UI ══════════════ */
    function selectBill(b) {
        S.sel = {
            billNo: b.billNo, patient: b.patient, serviceDate: b.serviceDate,
            lines: b.lines.map(l => ({ ...l, use: !l.custom }))
        };
        renderPicker();
        const nm = $('hbName'); if (nm) nm.focus();
    }

    function injectStyles() {
        if ($('hbStyles')) return;
        const st = document.createElement('style'); st.id = 'hbStyles';
        st.textContent = `
        .hb-wrap{max-width:1250px;margin:0 auto;font-family:inherit}
        .hb-hero{background:linear-gradient(135deg,#4338ca,#6366f1);color:#fff;border-radius:16px;padding:18px 22px;margin-bottom:14px}
        .hb-hero h2{margin:0 0 4px;font-size:20px;font-weight:800}.hb-hero p{margin:0;font-size:13px;opacity:.92}
        .hb-grid{display:grid;grid-template-columns:1fr 1fr;gap:14px}@media(max-width:1000px){.hb-grid{grid-template-columns:1fr}}
        .hb-card{background:#fff;border:1px solid #e2e8f0;border-radius:14px;padding:14px;margin-bottom:14px}
        .hb-card h3{margin:0 0 10px;font-size:15px;font-weight:800;color:#1e293b}
        .hb-row{display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end;margin-bottom:8px}
        .hb-row label{display:block;font-size:11.5px;font-weight:700;color:#64748b;margin-bottom:3px}
        .hb-in{border:1px solid #cbd5e1;border-radius:8px;padding:7px 10px;font-size:13px;background:#fff}
        .hb-btn{border:0;border-radius:8px;padding:8px 14px;font-size:13px;font-weight:700;cursor:pointer;background:#4f46e5;color:#fff}
        .hb-btn.sec{background:#e2e8f0;color:#334155}.hb-btn.red{background:#dc2626}.hb-btn:disabled{opacity:.5;cursor:default}
        .hb-list{max-height:430px;overflow:auto;border:1px solid #e2e8f0;border-radius:10px}
        .hb-bill{padding:8px 12px;border-bottom:1px solid #f1f5f9;cursor:pointer;font-size:12.5px}
        .hb-bill:hover{background:#eef2ff}.hb-bill.on{background:#e0e7ff}
        .hb-bill b{color:#4338ca}.hb-sub{color:#64748b;font-size:11.5px}
        table.hb-t{width:100%;border-collapse:collapse;font-size:12.5px}
        .hb-t th{background:#f8fafc;text-align:right;padding:6px 8px;font-size:11.5px;color:#475569;border-bottom:1px solid #e2e8f0}
        .hb-t td{padding:6px 8px;border-bottom:1px solid #f1f5f9;vertical-align:middle}
        .hb-t tr.off td{opacity:.45}.hb-empty{padding:18px;text-align:center;color:#94a3b8;font-size:13px}
        .hb-q{width:70px}.hb-tag{display:inline-block;background:#fef3c7;color:#92400e;border-radius:6px;padding:1px 6px;font-size:11px}
        `;
        document.head.appendChild(st);
    }

    function renderBills() {
        const box = $('hbBills'); if (!box) return;
        if (S.loading) { box.innerHTML = '<div class="hb-empty">⏳ جارٍ التحميل…</div>'; return; }
        const q = (S.q || '').trim().toLowerCase();
        const list = S.bills.filter(b => !q || [b.billNo, b.patient, b.approvalNo, ...b.lines.map(l => l.name)].join(' | ').toLowerCase().includes(q)).slice(0, 300);
        box.innerHTML = list.length ? list.map(b => `
            <div class="hb-bill ${S.sel && S.sel.billNo === b.billNo ? 'on' : ''}" data-hb="pick" data-no="${esc(b.billNo)}">
              <b dir="ltr">#${esc(b.billNo)}</b> · ${esc(b.serviceDate)} · ${b.lines.length} صنف
              <div class="hb-sub">${esc(b.patient || '—')} ${b.approvalNo ? '· موافقة ' + esc(b.approvalNo) : ''}</div>
            </div>`).join('') : '<div class="hb-empty">لا توجد فواتير في هذه الفترة</div>';
    }

    function renderPicker() {
        const box = $('hbSel'); if (!box) return;
        renderBills();
        const s = S.sel;
        if (!s) { box.innerHTML = '<div class="hb-empty">اختر فاتورة من القائمة أو اكتب رقم الصرف</div>'; return; }
        const rows = s.lines.map((l, i) => `
            <tr class="${l.use ? '' : 'off'}">
              <td><input type="checkbox" data-hb="use" data-i="${i}" ${l.use ? 'checked' : ''} ${l.custom ? 'disabled' : ''}></td>
              <td dir="ltr"><b>${l.code == null ? '—' : esc(l.code)}</b></td>
              <td>${esc(l.name)} ${l.custom ? '<span class="hb-tag">صنف آخر — بلا كود</span>' : ''}</td>
              <td><input class="hb-in hb-q" type="number" min="0" step="any" data-hb="qty" data-i="${i}" value="${esc(l.qty)}" ${l.custom ? 'disabled' : ''}></td>
            </tr>`).join('');
        const n = s.lines.filter(l => l.use).length;
        box.innerHTML = `
          <div class="hb-sub" style="margin-bottom:6px">فاتورة <b dir="ltr">#${esc(s.billNo)}</b> · ${esc(s.serviceDate)} · ${esc(s.patient || '')}</div>
          <div class="hb-list" style="max-height:300px"><table class="hb-t"><thead><tr><th></th><th>كود الصنف</th><th>الصنف</th><th>الكمية في الحزمة</th></tr></thead><tbody>${rows}</tbody></table></div>
          <div class="hb-row" style="margin-top:12px">
            <div style="flex:1;min-width:220px"><label>اسم الحزمة *</label><input id="hbName" class="hb-in" style="width:100%" placeholder="مثال: بروتوكول …"></div>
            <div style="flex:1;min-width:220px"><label>ملاحظة (اختياري)</label><input id="hbNote" class="hb-in" style="width:100%"></div>
          </div>
          <div class="hb-row"><div style="flex:1"><label>كلمات البحث (match_text) — اختياري، تُملأ باسم الحزمة إن تُركت فارغة</label><input id="hbMatch" class="hb-in" style="width:100%"></div></div>
          <div class="hb-row"><button class="hb-btn" id="hbSave" data-hb="save">💾 حفظ كحزمة (${n} صنف)</button><button class="hb-btn sec" data-hb="clear">إلغاء</button></div>`;
    }

    async function loadBundles() {
        try {
            const r = await axios.get(`${SUPABASE_URL}/rest/v1/hi_bundles?select=id,name,note,is_active,sort_order,created_at&order=sort_order.asc,id.asc&limit=1000`, { headers: hdr() });
            S.bundles = r.data || [];
            const its = S.bundles.length ? await lookup('hi_bundle_items', 'bundle_id', S.bundles.map(b => b.id), 'bundle_id') : [];
            const cnt = {}; its.forEach(i => { cnt[i.bundle_id] = (cnt[i.bundle_id] || 0) + 1; });
            S.bundles.forEach(b => { b.n = cnt[b.id] || 0; });
        } catch (e) { S.bundles = []; toast('تعذر تحميل الحِزم: ' + errMsg(e), 'error'); }
        renderBundles();
    }
    function renderBundles() {
        const box = $('hbBundles'); if (!box) return;
        box.innerHTML = S.bundles.length ? `<table class="hb-t"><thead><tr><th>#</th><th>الاسم</th><th>الأصناف</th><th>الحالة</th><th></th></tr></thead><tbody>${S.bundles.map(b => `
            <tr><td dir="ltr">${esc(b.id)}</td><td><b>${esc(b.name)}</b>${b.note ? `<div class="hb-sub">${esc(b.note)}</div>` : ''}</td><td>${b.n}</td>
            <td>${b.is_active ? '✅ فعّالة' : '⏸ موقوفة'}</td>
            <td style="white-space:nowrap"><button class="hb-btn sec" data-hb="toggle" data-id="${esc(b.id)}">${b.is_active ? 'إيقاف' : 'تفعيل'}</button>
                <button class="hb-btn sec" data-hb="rename" data-id="${esc(b.id)}">تسمية</button>
                <button class="hb-btn red" data-hb="del" data-id="${esc(b.id)}">حذف</button></td></tr>`).join('')}</tbody></table>`
            : '<div class="hb-empty">لا توجد حِزم بعد</div>';
    }

    /* ══════════════ actions ══════════════ */
    async function saveBundle() {
        if (S.busy || !S.sel) return;
        const name = ($('hbName').value || '').trim();
        if (!name) { toast('اكتب اسم الحزمة', 'error'); return; }
        // same item on several lines → one bundle line with the summed quantity
        const merged = new Map();
        S.sel.lines.filter(l => l.use && l.code != null && num(l.qty) > 0).forEach(l => merged.set(l.code, (merged.get(l.code) || 0) + num(l.qty)));
        if (!merged.size) { toast('اختر صنفاً واحداً على الأقل بكمية أكبر من صفر', 'error'); return; }
        if (S.bundles.some(b => b.name.trim() === name) && !confirm('توجد حزمة بنفس الاسم. هل تريد المتابعة؟')) return;

        S.busy = true; const btn = $('hbSave'); if (btn) btn.disabled = true;
        let bundleId = null;
        try {
            const nextSort = S.bundles.reduce((m, b) => Math.max(m, num(b.sort_order)), 0) + 1;
            const r = await axios.post(`${SUPABASE_URL}/rest/v1/hi_bundles`, [{
                name, note: ($('hbNote').value || '').trim() || null, match_text: ($('hbMatch').value || '').trim() || name, is_active: true, sort_order: nextSort
            }], { headers: { ...hdr(), Prefer: 'return=representation' } });
            bundleId = (r.data || [])[0]?.id;
            if (bundleId == null) throw new Error('لم يُرجع الخادم رقم الحزمة');
            const items = [...merged.entries()].map(([code, qty], i) => ({ bundle_id: bundleId, service_item_id: code, quantity: qty, sort_order: i + 1 }));
            await axios.post(`${SUPABASE_URL}/rest/v1/hi_bundle_items`, items, { headers: { ...hdr(), Prefer: 'return=minimal' } });
            toast(`تم حفظ الحزمة «${name}» بعدد ${items.length} صنف`, 'success');
            S.sel = null; renderPicker(); await loadBundles();
        } catch (e) {
            if (bundleId != null) { try { await axios.delete(`${SUPABASE_URL}/rest/v1/hi_bundles?id=eq.${bundleId}`, { headers: hdr() }); } catch (_) { /* best effort rollback */ } }
            toast('تعذر حفظ الحزمة: ' + errMsg(e), 'error');
        } finally { S.busy = false; const b2 = $('hbSave'); if (b2) b2.disabled = false; }
    }

    async function patchBundle(id, patch) {
        try { await axios.patch(`${SUPABASE_URL}/rest/v1/hi_bundles?id=eq.${id}`, patch, { headers: { ...hdr(), Prefer: 'return=minimal' } }); await loadBundles(); }
        catch (e) { toast('تعذر التعديل: ' + errMsg(e), 'error'); }
    }
    async function deleteBundle(id) {
        const b = S.bundles.find(x => String(x.id) === String(id)); if (!b) return;
        if (!confirm(`حذف الحزمة «${b.name}» وكل أصنافها نهائياً؟`)) return;
        try {
            await axios.delete(`${SUPABASE_URL}/rest/v1/hi_bundle_items?bundle_id=eq.${id}`, { headers: hdr() });
            await axios.delete(`${SUPABASE_URL}/rest/v1/hi_bundles?id=eq.${id}`, { headers: hdr() });
            toast('تم حذف الحزمة', 'success'); await loadBundles();
        } catch (e) { toast('تعذر الحذف: ' + errMsg(e), 'error'); }
    }

    /* ══════════════ section ══════════════ */
    function buildSection() {
        if (S.built && $('hbBills')) return true;
        let sec = $('hiBundleBuilderSection');
        if (!sec) {
            const main = document.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen') || document.querySelector('main .flex-1') || document.querySelector('main');
            if (!main) return false;
            sec = document.createElement('div'); sec.id = 'hiBundleBuilderSection'; sec.className = 'section hidden'; main.appendChild(sec);
        }
        injectStyles(); sec.dir = 'rtl';
        const today = new Date(), past = new Date(); past.setDate(past.getDate() - 14);
        S.to = S.to || isoDay(today); S.from = S.from || isoDay(past);
        sec.innerHTML = `
        <div class="hb-wrap">
          <div class="hb-hero"><h2>🧩 تكوين الحِزم من فاتورة مسجّلة</h2><p>اختر فاتورة صرف سابقة، حدّد الأصناف التي تريدها، سمِّ الحزمة، وتُحفظ بأكوادها مباشرة بدون البحث عن الأكواد يدوياً.</p></div>
          <div class="hb-grid">
            <div>
              <div class="hb-card"><h3>1) اختر الفاتورة</h3>
                <div class="hb-row"><div><label>رقم الصرف (كما يظهر في السجل)</label><input id="hbNo" class="hb-in" dir="ltr" placeholder="مثال: 12345"></div><button class="hb-btn" data-hb="byno">فتح</button></div>
                <div class="hb-row"><div><label>من (تاريخ الصرف)</label><input id="hbFrom" type="date" class="hb-in" value="${S.from}"></div>
                  <div><label>إلى</label><input id="hbTo" type="date" class="hb-in" value="${S.to}"></div>
                  <div style="flex:1;min-width:150px"><label>بحث (مريض / صنف / رقم)</label><input id="hbQ" class="hb-in" style="width:100%"></div>
                  <button class="hb-btn sec" data-hb="reload">تحديث</button></div>
                <div class="hb-list" id="hbBills"></div></div>
            </div>
            <div>
              <div class="hb-card"><h3>2) حدّد الأصناف واحفظ الحزمة</h3><div id="hbSel"></div></div>
            </div>
          </div>
          <div class="hb-card"><h3>الحِزم المحفوظة</h3><div id="hbBundles"></div></div>
        </div>`;
        bind(sec); S.built = true; return true;
    }

    function bind(sec) {
        sec.addEventListener('click', e => {
            const t = e.target.closest('[data-hb]'); if (!t) return;
            const a = t.dataset.hb;
            if (a === 'pick') { const b = S.bills.find(x => String(x.billNo) === t.dataset.no); if (b) selectBill(b); }
            else if (a === 'byno') openByNumber();
            else if (a === 'reload') { S.from = $('hbFrom').value || S.from; S.to = $('hbTo').value || S.to; loadBills(); }
            else if (a === 'save') saveBundle();
            else if (a === 'clear') { S.sel = null; renderPicker(); }
            else if (a === 'toggle') { const b = S.bundles.find(x => String(x.id) === t.dataset.id); if (b) patchBundle(b.id, { is_active: !b.is_active }); }
            else if (a === 'rename') { const b = S.bundles.find(x => String(x.id) === t.dataset.id); const nm = b && prompt('الاسم الجديد للحزمة', b.name); if (nm && nm.trim()) patchBundle(b.id, { name: nm.trim() }); }
            else if (a === 'del') deleteBundle(t.dataset.id);
        });
        sec.addEventListener('change', e => {
            const t = e.target, i = parseInt(t.dataset.i, 10);
            if (t.dataset.hb === 'use' && S.sel?.lines[i]) {
                S.sel.lines[i].use = t.checked;
                const keepName = $('hbName')?.value, keepNote = $('hbNote')?.value, keepMatch = $('hbMatch')?.value;
                renderPicker();
                if ($('hbName')) { $('hbName').value = keepName || ''; $('hbNote').value = keepNote || ''; $('hbMatch').value = keepMatch || ''; }
            } else if (t.dataset.hb === 'qty' && S.sel?.lines[i]) S.sel.lines[i].qty = num(t.value);
        });
        let timer; sec.addEventListener('input', e => { if (e.target.id === 'hbQ') { clearTimeout(timer); timer = setTimeout(() => { S.q = e.target.value; renderBills(); }, 200); } });
        sec.addEventListener('keydown', e => { if (e.target.id === 'hbNo' && e.key === 'Enter') openByNumber(); });
    }

    /* ══════════════ public API ══════════════ */
    function loadHiBundleBuilder() {            // called by loader.js every time the page is opened
        if (!buildSection()) return;
        renderPicker();
        if (!S.bills.length && !S.loading) loadBills();
        loadBundles();
    }

    function init() {
        try {
            buildSection();
            window.loadHiBundleBuilder = loadHiBundleBuilder;
            window.hiBundleBuilderReady = true;
            console.log('✅ Bundle builder ready');
        } catch (e) { console.error('❌ Bundle builder failed:', e); window.hiBundleBuilderReady = false; }
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
