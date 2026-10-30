/* ══ HEALTH-INSURANCE WORKFLOW (hi-*) ══ page: «تكوين الحِزم (Bundles)» ══ */
/**
 * Bundle builder (hi-bundle-builder.js) — v2
 *
 * A bundle is a named list of catalogue items + quantities. In «صرف جديد» (hi-dispensing.js) one click copies the whole bundle into the cart
 * (quantity = the bundle quantity, price = the CURRENT catalogue price), so repeated protocols are submitted in seconds.
 *
 * WAYS TO BUILD A BUNDLE (all of them end in the same editable DRAFT, grouped by service type):
 *   1. Open a saved bill → ➕ any of its items (or all of them) → remove / add / change quantities → save.   (bills from several dates can be mixed)
 *   2. «الأصناف الأكثر تكراراً»: the items used most often in the loaded period, grouped by service type, one click to add each.
 *   3. «حزم مقترحة»: recurring bills detected automatically — bills that share the same core items and differ by at most 1–2 items.
 *      One click turns the shared core (with the usual quantity) into a draft; the items that vary are offered as optional ➕ chips.
 *   4. Free search in the whole catalogue (Arabic-normalised, same logic as the dispensing search).
 *   5. ✏️ on a saved bundle → loads it into the draft → edit → «حفظ التعديلات».
 *
 * HOW A BILL IS STORED (no separate bills table): one press of «حفظ» on the dispensing screen = one row per item in `purchases`,
 *   all sharing the same approval_id + service_date + created_at.  «رقم الصرف» = the id of the first row of that group.
 *
 * TAB «تحديث أسعار التأمين»: the items used most in the analysed period, with the prices users actually typed on the bills. When users keep entering a price that differs
 *   from the catalogue's hi_price (the column hi-dispensing.js proposes), that price is suggested; one click (or a batch) PATCHes service_items_backup.hi_price. Session undo list included.
 *   After a change it fires `hi-prices-changed` so hi-dispensing reloads its catalogue.
 * WRITES TO:  service_items_backup.hi_price (price tab only) · hi_bundles (name, note, match_text, is_active, sort_order) · hi_bundle_items (bundle_id, service_item_id, quantity, sort_order)
 * READS FROM: purchases · service_items_backup · service_types · approvals(+patients) · hi_bundles · hi_bundle_items
 * INTEGRITY WITH hi-dispensing.js (v4.7+): it reads ONLY active bundles that have ≥1 item, resolves every service_item_id against service_items_backup
 *   (is_active = true) and re-prices at the current catalogue price. So this page: (a) only offers catalogue items (never «صنف آخر» lines — they have no code),
 *   (b) warns before saving items that are inactive in the catalogue (they would be skipped at dispensing time), (c) tells hi-dispensing to reload its bundle
 *   buttons through the `hi-bundles-changed` window event after every save / toggle / delete.
 *
 * Who sees it: nobody by default — tick it per user in إدارة المستخدمين (loader.js id 'hibundles', allowedRoles [] → fails closed).
 * Wiring: loader.js → SIDEBAR_BUTTONS id 'hibundles' · section 'hiBundleBuilderSection' · window.loadHiBundleBuilder() on open.
 */
(function () {
    'use strict';
    window.hiBundleBuilderReady = false;

    const SUPABASE_URL = 'https://rwvxhoubyztyeeyhamrn.supabase.co';
    const ID_CHUNK = 120;
    const MAX_LINES = 10000;           // purchase lines analysed per period (≈ several hundred bills)
    const MIN_CLUSTER_BILLS = 3;       // a recurring pattern needs at least this many bills
    const CORE_SHARE = 0.6;            // an item belongs to the bundle core when it is in ≥60% of the cluster's bills
    const FREQ_TOP_PER_TYPE = 8;

    const $ = id => document.getElementById(id);
    const esc = v => String(v == null ? '' : v).replace(/[&<>"'`]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' }[c]));
    const hdr = () => (window.getHeaders ? window.getHeaders() : {});
    const toast = (m, t) => { if (window.showToast) window.showToast(m, t || 'info'); else console.log(m); };
    const num = v => { const n = Number(v); return isFinite(n) ? n : 0; };
    const errMsg = e => e?.response?.data?.message || e?.message || '';
    const clean = s => String(s == null ? '' : s).replace(/&amp;/gi, '&').trim();
    const chunk = (arr, n) => { const out = []; for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n)); return out; };
    const isoDay = d => { const p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };
    const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';
    const norm = s => String(s == null ? '' : s).toLowerCase()
        .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
        .replace(/[إأآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
        .replace(/[٠-٩]/g, d => AR_DIGITS.indexOf(d))
        .replace(/\s+/g, ' ').trim();
    const median = arr => { const a = arr.filter(x => isFinite(x)).sort((x, y) => x - y); if (!a.length) return 1; const m = a.length >> 1; return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; };
    const niceQty = q => { const r = Math.round(num(q) * 100) / 100; return r > 0 ? r : 1; };
    const emitChanged = () => { try { window.dispatchEvent(new CustomEvent('hi-bundles-changed')); } catch (_) { /* old browser */ } };

    const S = {
        from: '', to: '', q: '', bills: [], loading: false, seq: 0, truncated: false,
        preview: null,                                   // the bill whose items are shown for picking
        draft: { id: null, name: '', note: '', match: '', lines: [] },     // lines: [{code, qty}]
        bundles: [], bundleItems: {},                    // bundleItems: bundle_id → [{service_item_id, quantity, sort_order}]
        cat: { items: [], byId: {}, types: {}, typeOrder: [], promise: null },
        tab: 'bundles', prices: {}, pf: { type: '', q: '', mode: 'diff', min: 2 }, newPrice: {}, psel: new Set(), plog: [],
        freq: {}, clusters: [], tFilter: '', fq: '', showAll: false, addTerm: '', addType: '',
        busy: false, built: false
    };

    /* ══════════════ data ══════════════ */
    async function getAll(url, max) {
        const out = [], cap = max || 20000;
        for (let off = 0; off < cap; off += 1000) {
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

    // the whole catalogue (ALL rows, inactive ones flagged) + the service types → names, types, search index
    function loadCatalog() {
        if (S.cat.promise) return S.cat.promise;
        S.cat.promise = (async () => {
            const [types, items] = await Promise.all([
                axios.get(`${SUPABASE_URL}/rest/v1/service_types?select=id,type_name,is_active,display_order&order=display_order.asc,type_name.asc&limit=1000`, { headers: hdr() })
                    .then(r => r.data || []).catch(() => []),
                (() => {
                    const get = sel => getAll(`${SUPABASE_URL}/rest/v1/service_items_backup?select=${sel}&order=id.asc`, 60000);
                    return get('id,item_name,type_id,is_active,hi_price,public_price').catch(e => { if (e?.response?.status !== 400) throw e; S.cat.noPrice = true; return get('id,item_name,type_id,is_active'); });
                })()
            ]);
            const tmap = {}, order = [];
            types.forEach((t, i) => { tmap[String(t.id)] = { id: t.id, name: clean(t.type_name), order: t.display_order == null ? 999 + i : num(t.display_order) }; });
            const byId = {};
            items.forEach(r => { r.name = clean(r.item_name); r._n = norm(r.name); r.active = r.is_active !== false; byId[String(r.id)] = r; });
            Object.values(tmap).sort((a, b) => a.order - b.order || a.name.localeCompare(b.name, 'ar')).forEach(t => order.push(String(t.id)));
            S.cat.items = items; S.cat.byId = byId; S.cat.types = tmap; S.cat.typeOrder = order;
            return true;
        })().catch(e => { S.cat.promise = null; throw e; });
        return S.cat.promise;
    }
    const itemOf = code => S.cat.byId[String(code)] || null;
    const typeKeyOf = code => { const it = itemOf(code); return it && it.type_id != null && S.cat.types[String(it.type_id)] ? String(it.type_id) : '_none'; };
    const typeName = k => k === '_none' ? 'بدون نوع' : (S.cat.types[k]?.name || 'بدون نوع');
    const typeRank = k => { const i = S.cat.typeOrder.indexOf(k); return i < 0 ? 9999 : i; };
    const nameOf = code => itemOf(code)?.name || ('#' + code);

    // group purchases rows into bills (same approval + service date + submission time)
    async function buildBills(lines) {
        const groups = new Map();
        lines.forEach(r => {
            const k = `${r.approval_id}|${r.service_date || ''}|${r.created_at || ''}`;
            if (!groups.has(k)) groups.set(k, []);
            groups.get(k).push(r);
        });
        const aps = await lookup('approvals', 'id,approval_number,patients(name)', lines.map(l => l.approval_id));
        const apById = {}; aps.forEach(a => { apById[a.id] = a; });
        const bills = [];
        groups.forEach(rows => {
            rows.sort((a, b) => num(a.id) - num(b.id));
            const f = rows[0], ap = apById[f.approval_id] || {};
            bills.push({
                billNo: f.id, serviceDate: f.service_date || '', patient: ap.patients?.name || '', approvalNo: ap.approval_number || '',
                lines: rows.map(r => ({
                    id: r.id, code: r.service_item_id, custom: !!r.custom_item_name || r.service_item_id == null,
                    name: r.custom_item_name ? clean(r.custom_item_name) : nameOf(r.service_item_id),
                    qty: num(r.quantity), price: num(r.unit_price)
                }))
            });
        });
        bills.sort((a, b) => b.billNo - a.billNo);
        return bills;
    }

    async function loadBills() {
        const my = ++S.seq; S.loading = true; renderBills(); renderFreq(); renderClusters();
        try {
            await loadCatalog();                                   // names + types must be known before bills are built
            const lines = await getAll(`${SUPABASE_URL}/rest/v1/purchases?select=${COLS}&service_date=gte.${S.from}&service_date=lte.${S.to}&order=created_at.desc,id.desc`, MAX_LINES);
            const bills = await buildBills(lines);
            if (my !== S.seq) return;
            S.truncated = lines.length >= MAX_LINES;
            S.bills = bills; analyse();
        } catch (e) { if (my === S.seq) { S.bills = []; S.freq = {}; S.clusters = []; toast('تعذر تحميل الفواتير: ' + errMsg(e), 'error'); } }
        finally { if (my === S.seq) { S.loading = false; renderFreqCtl(); renderBills(); renderFreq(); renderClusters(); renderPrices(); } }
    }

    // direct lookup by the number shown in the app (= id of the bill's first row)
    async function openByNumber() {
        const n = parseInt(($('hbNo').value || '').replace(/\D/g, ''), 10);
        if (!n) { toast('اكتب رقم الصرف', 'error'); return; }
        try {
            await loadCatalog();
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

    /* ══════════════ analysis: frequent items + recurring bills ══════════════ */
    const billQty = b => {                                   // code → total quantity inside ONE bill (catalogue lines only)
        const q = new Map();
        b.lines.forEach(l => { if (!l.custom && l.code != null && l.qty > 0) q.set(l.code, (q.get(l.code) || 0) + l.qty); });
        return q;
    };

    function analyse() {
        // 1) how many bills contain each item, and its usual quantity
        const f = {};
        S.bills.forEach(b => billQty(b).forEach((qty, code) => {
            const o = f[code] || (f[code] = { code, bills: 0, qtys: [] });
            o.bills++; o.qtys.push(qty);
        }));
        Object.values(f).forEach(o => { o.qty = niceQty(median(o.qtys)); });
        S.freq = f;

        // prices users actually typed on the bills: code → { n: lines, p: Map(price → {count, last}) }
        const pr = {};
        S.bills.forEach(b => b.lines.forEach(l => {
            if (l.custom || l.code == null || !(l.price > 0)) return;
            const o = pr[l.code] || (pr[l.code] = { code: l.code, n: 0, p: new Map() });
            const k = Math.round(l.price * 100) / 100, e = o.p.get(k) || { price: k, count: 0, last: '' };
            e.count++; if ((b.serviceDate || '') > e.last) e.last = b.serviceDate || ''; o.p.set(k, e); o.n++;
        }));
        S.prices = pr;

        // 2) recurring bills: identical item-sets are merged first, the most common sets seed the clusters,
        //    and a set joins a cluster when it differs from the seed by at most 2 items on each side (Jaccard ≥ 0.6)
        const nodes = new Map();
        S.bills.forEach(b => {
            const q = billQty(b); if (q.size < 2) return;
            const key = [...q.keys()].map(String).sort().join(',');
            let n = nodes.get(key); if (!n) { n = { set: new Set(q.keys()), bills: [] }; nodes.set(key, n); }
            n.bills.push({ b, q });
        });
        const list = [...nodes.values()].sort((a, b) => b.bills.length - a.bills.length || b.set.size - a.set.size);
        const clusters = [];
        list.forEach(n => {
            let best = null, bestJ = 0;
            for (const c of clusters) {
                let inter = 0; n.set.forEach(x => { if (c.seed.has(x)) inter++; });
                const onlyN = n.set.size - inter, onlyC = c.seed.size - inter, j = inter / (inter + onlyN + onlyC);
                if (onlyN <= 2 && onlyC <= 2 && j >= 0.6 && j > bestJ) { best = c; bestJ = j; }
            }
            if (best) best.nodes.push(n); else clusters.push({ seed: n.set, nodes: [n] });
        });
        S.clusters = clusters.map(c => {
            const members = c.nodes.flatMap(n => n.bills), total = members.length;
            const cnt = new Map(), qs = new Map();
            members.forEach(m => m.q.forEach((qty, code) => { cnt.set(code, (cnt.get(code) || 0) + 1); if (!qs.has(code)) qs.set(code, []); qs.get(code).push(qty); }));
            const core = [], variable = [];
            cnt.forEach((k, code) => {
                const it = { code, count: k, share: k / total, qty: niceQty(median(qs.get(code))) };
                if (it.share >= CORE_SHARE) core.push(it); else if (k >= 2) variable.push(it);
            });
            core.sort((a, b) => typeRank(typeKeyOf(a.code)) - typeRank(typeKeyOf(b.code)) || b.share - a.share);
            variable.sort((a, b) => b.count - a.count);
            return { total, core, variable: variable.slice(0, 6), patients: new Set(members.map(m => m.b.patient).filter(Boolean)).size };
        }).filter(c => c.total >= MIN_CLUSTER_BILLS && c.core.length >= 2)
          .sort((a, b) => (b.total * b.core.length) - (a.total * a.core.length)).slice(0, 15);
        markExisting();
    }

    // a suggested cluster that already exists as a saved bundle (≥80% overlap) is tagged so nobody builds it twice
    function markExisting() {
        S.clusters.forEach(c => {
            c.existing = null;
            const core = new Set(c.core.map(x => String(x.code)));
            for (const b of S.bundles) {
                const its = (S.bundleItems[b.id] || []).map(i => String(i.service_item_id)); if (!its.length) continue;
                const inter = its.filter(x => core.has(x)).length, j = inter / (its.length + core.size - inter);
                if (j >= 0.8) { c.existing = b.name; break; }
            }
        });
    }

    /* ══════════════ draft ══════════════ */
    const draftHas = code => S.draft.lines.some(l => String(l.code) === String(code));
    function addToDraft(code, qty) {
        const q = niceQty(qty), l = S.draft.lines.find(x => String(x.code) === String(code));
        const id = itemOf(code)?.id ?? code;                       // keep the catalogue's own id type (number), not the string from a data-attribute
        if (l) l.qty = niceQty(num(l.qty) + q); else S.draft.lines.push({ code: id, qty: q });
    }
    function newDraft() { S.draft = { id: null, name: '', note: '', match: '', lines: [] }; }
    function draftIsDirty() { return S.draft.lines.length > 0 || S.draft.name.trim() || S.draft.id != null; }
    function refreshAll() { renderDraft(); renderPreview(); renderFreq(); renderClusters(); renderAddResults(); }
    const fmt = v => (Math.round(num(v) * 100) / 100).toFixed(2);

    function selectBill(b) { S.preview = b; renderBills(); renderPreview(); const p = $('hbPrev'); if (p && p.scrollIntoView) p.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }

    function groupLinesByType(lines, codeOf) {               // → [{key, name, lines:[...]}] in service-type order
        const g = new Map();
        lines.forEach(l => { const k = typeKeyOf(codeOf(l)); if (!g.has(k)) g.set(k, []); g.get(k).push(l); });
        return [...g.entries()].sort((a, b) => typeRank(a[0]) - typeRank(b[0])).map(([key, ls]) => ({ key, name: typeName(key), lines: ls }));
    }

    /* ══════════════ UI ══════════════ */
    function injectStyles() {
        if ($('hbStyles')) return;
        const st = document.createElement('style'); st.id = 'hbStyles';
        st.textContent = `
        .hb-wrap{max-width:1350px;margin:0 auto;font-family:inherit}
        .hb-hero{background:linear-gradient(135deg,#4338ca,#6366f1);color:#fff;border-radius:16px;padding:18px 22px;margin-bottom:14px}
        .hb-hero h2{margin:0 0 4px;font-size:20px;font-weight:800}.hb-hero p{margin:0;font-size:13px;opacity:.92;line-height:1.8}
        .hb-grid{display:grid;grid-template-columns:1fr 1fr;gap:14px;align-items:start}@media(max-width:1000px){.hb-grid{grid-template-columns:1fr}}
        .hb-card{background:#fff;border:1px solid #e2e8f0;border-radius:14px;padding:14px;margin-bottom:14px}
        .hb-card h3{margin:0 0 4px;font-size:15px;font-weight:800;color:#1e293b}.hb-card .hb-help{font-size:12px;color:#64748b;margin-bottom:10px;line-height:1.7}
        .hb-row{display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end;margin-bottom:8px}
        .hb-row label{display:block;font-size:11.5px;font-weight:700;color:#64748b;margin-bottom:3px}
        .hb-in{border:1px solid #cbd5e1;border-radius:8px;padding:7px 10px;font-size:13px;background:#fff}
        .hb-btn{border:0;border-radius:8px;padding:8px 14px;font-size:13px;font-weight:700;cursor:pointer;background:#4f46e5;color:#fff}
        .hb-btn.sec{background:#e2e8f0;color:#334155}.hb-btn.red{background:#dc2626}.hb-btn.grn{background:#059669}.hb-btn:disabled{opacity:.5;cursor:default}
        .hb-btn.sm{padding:4px 10px;font-size:12px}
        .hb-list{max-height:330px;overflow:auto;border:1px solid #e2e8f0;border-radius:10px}
        .hb-bill{padding:8px 12px;border-bottom:1px solid #f1f5f9;cursor:pointer;font-size:12.5px}
        .hb-bill:hover{background:#eef2ff}.hb-bill.on{background:#e0e7ff}
        .hb-bill b{color:#4338ca}.hb-sub{color:#64748b;font-size:11.5px}
        table.hb-t{width:100%;border-collapse:collapse;font-size:12.5px}
        .hb-t th{background:#f8fafc;text-align:right;padding:6px 8px;font-size:11.5px;color:#475569;border-bottom:1px solid #e2e8f0}
        .hb-t td{padding:6px 8px;border-bottom:1px solid #f1f5f9;vertical-align:middle}
        .hb-t tr.hb-th td{background:#eef2ff;color:#3730a3;font-weight:800;font-size:12px;padding:5px 8px}
        .hb-t tr.off td{opacity:.5}.hb-empty{padding:18px;text-align:center;color:#94a3b8;font-size:13px}
        .hb-q{width:74px}.hb-tag{display:inline-block;background:#fef3c7;color:#92400e;border-radius:6px;padding:1px 6px;font-size:11px;margin-inline-start:4px}
        .hb-tag.bad{background:#fee2e2;color:#991b1b}.hb-tag.ok{background:#d1fae5;color:#065f46}
        .hb-clu{border:1px solid #e2e8f0;border-radius:12px;padding:10px 12px;margin-bottom:8px;background:#fafaff}
        .hb-clu-top{display:flex;gap:8px;align-items:center;flex-wrap:wrap;justify-content:space-between}
        .hb-clu-names{font-size:12px;color:#334155;line-height:1.8;margin-top:6px}
        .hb-chip{display:inline-block;border:1px dashed #a5b4fc;border-radius:999px;padding:2px 10px;margin:2px;font-size:11.5px;background:#fff;cursor:pointer;color:#3730a3}
        .hb-chip:hover{background:#eef2ff}.hb-chip.done{opacity:.45;cursor:default;border-style:solid}
        .hb-tabs{display:flex;gap:8px;margin-bottom:14px}.hb-tab{border:0;border-radius:10px;padding:9px 18px;font-size:14px;font-weight:800;cursor:pointer;background:#e2e8f0;color:#334155}.hb-tab.on{background:#4f46e5;color:#fff}
        .hb-chip.cur{border-style:solid;background:#d1fae5;border-color:#34d399;color:#065f46;cursor:default}.hb-up{color:#b45309;font-weight:800}.hb-dn{color:#0369a1;font-weight:800}
        .hb-res{max-height:260px;overflow:auto;border:1px solid #e2e8f0;border-radius:10px;margin-top:6px}
        .hb-res:empty{display:none}
        .hb-ri{display:flex;justify-content:space-between;gap:8px;align-items:center;padding:6px 10px;border-bottom:1px solid #f1f5f9;font-size:12.5px;cursor:pointer}
        .hb-ri:hover{background:#eef2ff}.hb-ri small{color:#64748b}
        `;
        document.head.appendChild(st);
    }

    function renderBills() {
        const box = $('hbBills'); if (!box) return;
        if (S.loading) { box.innerHTML = '<div class="hb-empty">⏳ جارٍ التحميل…</div>'; return; }
        const q = norm(S.q);
        const list = S.bills.filter(b => !q || norm([b.billNo, b.patient, b.approvalNo, ...b.lines.map(l => l.name)].join(' | ')).includes(q)).slice(0, 300);
        box.innerHTML = list.length ? list.map(b => `
            <div class="hb-bill ${S.preview && S.preview.billNo === b.billNo ? 'on' : ''}" data-hb="pick" data-no="${esc(b.billNo)}">
              <b dir="ltr">#${esc(b.billNo)}</b> · ${esc(b.serviceDate)} · ${b.lines.length} صنف
              <div class="hb-sub">${esc(b.patient || '—')} ${b.approvalNo ? '· موافقة ' + esc(b.approvalNo) : ''}</div>
            </div>`).join('') : '<div class="hb-empty">لا توجد فواتير في هذه الفترة</div>';
        const info = $('hbPeriodInfo');
        if (info) info.innerHTML = S.bills.length ? `${S.bills.length} فاتورة في الفترة` + (S.truncated ? ` <span class="hb-tag bad">تم الاكتفاء بآخر ${MAX_LINES} سطر — ضيّق الفترة</span>` : '') : '';
    }

    function renderPreview() {
        const box = $('hbPrev'); if (!box) return;
        const b = S.preview;
        if (!b) { box.innerHTML = '<div class="hb-empty">اختر فاتورة من القائمة (أو اكتب رقم الصرف) لتظهر أصنافها هنا — ثم أضف منها ما تريد إلى المسودة</div>'; return; }
        const groups = groupLinesByType(b.lines.filter(l => !l.custom), l => l.code);
        const custom = b.lines.filter(l => l.custom);
        const usable = b.lines.filter(l => !l.custom && l.qty > 0).length;
        box.innerHTML = `
          <div class="hb-sub" style="margin-bottom:6px">فاتورة <b dir="ltr">#${esc(b.billNo)}</b> · ${esc(b.serviceDate)} · ${esc(b.patient || '')}</div>
          <div class="hb-row"><button class="hb-btn sm grn" data-hb="prevall">➕ أضف كل الأصناف للمسودة (${usable})</button>
            <button class="hb-btn sm sec" data-hb="prevnew">⟲ ابدأ مسودة جديدة من هذه الفاتورة</button></div>
          <div class="hb-list" style="max-height:300px"><table class="hb-t"><tbody>${groups.map(g => `
            <tr class="hb-th"><td colspan="4">${esc(g.name)}</td></tr>
            ${g.lines.map(l => { const it = itemOf(l.code), inD = draftHas(l.code); return `
            <tr>
              <td dir="ltr"><b>${esc(l.code)}</b></td>
              <td>${esc(l.name)}${it && !it.active ? '<span class="hb-tag bad">غير فعّال بالقائمة</span>' : ''}</td>
              <td>× ${esc(l.qty)}</td>
              <td>${inD ? '<span class="hb-tag ok">في المسودة ✓</span>' : `<button class="hb-btn sm" data-hb="prevadd" data-code="${esc(l.code)}" data-qty="${esc(l.qty)}">➕</button>`}</td>
            </tr>`; }).join('')}`).join('')}
            ${custom.map(l => `<tr class="off"><td>—</td><td>${esc(l.name)} <span class="hb-tag">صنف آخر — بلا كود</span></td><td>× ${esc(l.qty)}</td><td></td></tr>`).join('')}
          </tbody></table></div>`;
    }

    function renderFreqCtl() {
        const box = $('hbFreqCtl'); if (!box) return;
        const used = new Set(Object.keys(S.freq).map(c => typeKeyOf(c)));
        const opts = S.cat.typeOrder.filter(k => used.has(k)).concat(used.has('_none') ? ['_none'] : []);
        box.innerHTML = `
          <div class="hb-row">
            <div><label>نوع الخدمة</label><select id="hbTypeSel" class="hb-in"><option value="">كل الأنواع (الأعلى تكراراً لكل نوع)</option>${opts.map(k => `<option value="${esc(k)}" ${S.tFilter === k ? 'selected' : ''}>${esc(typeName(k))}</option>`).join('')}</select></div>
            <div style="flex:1;min-width:140px"><label>بحث داخل الأصناف المتكررة</label><input id="hbFq" class="hb-in" style="width:100%" value="${esc(S.fq)}" placeholder="اكتب جزءاً من اسم الصنف"></div>
          </div>`;
    }
    function renderFreq() {
        const box = $('hbFreq'); if (!box) return;
        if (S.loading) { box.innerHTML = '<div class="hb-empty">⏳ جارٍ التحليل…</div>'; return; }
        const all = Object.values(S.freq).filter(o => itemOf(o.code));
        if (!all.length) { box.innerHTML = '<div class="hb-empty">لا توجد أصناف في هذه الفترة</div>'; return; }
        const q = norm(S.fq);
        const rows = all.filter(o => (!S.tFilter || typeKeyOf(o.code) === S.tFilter) && (!q || itemOf(o.code)._n.includes(q)));
        const groups = new Map();
        rows.forEach(o => { const k = typeKeyOf(o.code); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(o); });
        const ordered = [...groups.entries()].sort((a, b) => typeRank(a[0]) - typeRank(b[0]));
        if (!ordered.length) { box.innerHTML = '<div class="hb-empty">لا توجد نتائج</div>'; return; }
        const limit = (S.tFilter || q) ? 60 : FREQ_TOP_PER_TYPE;
        box.innerHTML = `<div class="hb-list" style="max-height:420px"><table class="hb-t"><tbody>${ordered.map(([k, arr]) => {
            arr.sort((a, b) => b.bills - a.bills || nameOf(a.code).localeCompare(nameOf(b.code), 'ar'));
            return `<tr class="hb-th"><td colspan="3">${esc(typeName(k))} <small>(${arr.length} صنف)</small></td></tr>` + arr.slice(0, limit).map(o => `
              <tr><td>${esc(nameOf(o.code))}${itemOf(o.code).active ? '' : '<span class="hb-tag bad">غير فعّال</span>'}
                    <div class="hb-sub">في ${o.bills} فاتورة · الكمية المعتادة ${esc(o.qty)}</div></td>
                  <td dir="ltr"><small>${esc(o.code)}</small></td>
                  <td>${draftHas(o.code) ? '<span class="hb-tag ok">✓</span>' : `<button class="hb-btn sm" data-hb="freqadd" data-code="${esc(o.code)}" data-qty="${esc(o.qty)}">➕</button>`}</td></tr>`).join('')
                + (arr.length > limit ? `<tr><td colspan="3" class="hb-sub">… و ${arr.length - limit} صنف آخر — اختر نوع الخدمة أو اكتب في البحث لعرضها</td></tr>` : '');
        }).join('')}</tbody></table></div>`;
    }

    function renderClusters() {
        const box = $('hbClusters'); if (!box) return;
        if (S.loading) { box.innerHTML = '<div class="hb-empty">⏳ جارٍ التحليل…</div>'; return; }
        if (!S.clusters.length) { box.innerHTML = `<div class="hb-empty">لم تُكتشف فواتير متكررة (يلزم ${MIN_CLUSTER_BILLS} فواتير أو أكثر بنفس الأصناف الأساسية). وسّع الفترة الزمنية ثم اضغط «تحديث».</div>`; return; }
        box.innerHTML = S.clusters.map((c, i) => `
          <div class="hb-clu">
            <div class="hb-clu-top"><div><b>${c.total} فاتورة متشابهة</b> <span class="hb-sub">· ${c.patients} مريض · ${c.core.length} صنف أساسي</span>
              ${c.existing ? `<span class="hb-tag ok">موجودة كحزمة: ${esc(c.existing)}</span>` : ''}</div>
              <button class="hb-btn sm grn" data-hb="cluse" data-i="${i}">🧩 استخدمها كأساس لحزمة</button></div>
            <div class="hb-clu-names">${c.core.map(x => `${esc(nameOf(x.code))} <small>×${esc(x.qty)}</small>`).join(' · ')}</div>
            ${c.variable.length ? `<div class="hb-clu-names"><span class="hb-sub">أصناف تتغيّر من فاتورة لأخرى (اختيارية):</span>
              ${c.variable.map(x => draftHas(x.code) ? `<span class="hb-chip done">${esc(nameOf(x.code))} ✓</span>` : `<span class="hb-chip" data-hb="chipadd" data-code="${esc(x.code)}" data-qty="${esc(x.qty)}" title="في ${x.count} من ${c.total} فاتورة">➕ ${esc(nameOf(x.code))} <small>(${x.count}/${c.total})</small></span>`).join('')}</div>` : ''}
          </div>`).join('');
    }

    function renderDraft() {
        const box = $('hbDraft'); if (!box) return;
        const d = S.draft;
        const groups = groupLinesByType(d.lines, l => l.code);
        const inactive = d.lines.filter(l => { const it = itemOf(l.code); return !it || !it.active; }).length;
        box.innerHTML = `
          ${d.id != null ? `<div class="hb-tag" style="margin-bottom:8px">✏️ تعديل الحزمة رقم ${esc(d.id)}</div>` : ''}
          <div class="hb-list" style="max-height:340px">${d.lines.length ? `<table class="hb-t"><thead><tr><th>كود</th><th>الصنف</th><th>الكمية</th><th></th></tr></thead><tbody>${groups.map(g => `
            <tr class="hb-th"><td colspan="4">${esc(g.name)} <small>(${g.lines.length})</small></td></tr>
            ${g.lines.map(l => { const it = itemOf(l.code); return `
            <tr><td dir="ltr"><b>${esc(l.code)}</b></td>
              <td>${esc(nameOf(l.code))}${!it ? '<span class="hb-tag bad">غير موجود بالقائمة</span>' : (!it.active ? '<span class="hb-tag bad">غير فعّال بالقائمة</span>' : '')}</td>
              <td><input class="hb-in hb-q" type="number" min="0" step="any" data-hb="qty" data-code="${esc(l.code)}" value="${esc(l.qty)}"></td>
              <td><button class="hb-btn sm red" data-hb="rm" data-code="${esc(l.code)}" title="حذف من الحزمة">✕</button></td></tr>`; }).join('')}`).join('')}</tbody></table>`
            : '<div class="hb-empty">المسودة فارغة — أضف أصناف من فاتورة، من الأصناف المتكررة، من الحزم المقترحة، أو بالبحث أعلاه</div>'}</div>
          ${inactive ? `<div class="hb-sub" style="color:#b91c1c;margin-top:6px">⚠ ${inactive} صنف غير فعّال/غير موجود بالقائمة الحالية — سيتجاهله شاشة الصرف.</div>` : ''}
          <div class="hb-row" style="margin-top:12px">
            <div style="flex:1;min-width:220px"><label>اسم الحزمة *</label><input id="hbName" class="hb-in" style="width:100%" placeholder="مثال: بروتوكول …" value="${esc(d.name)}"></div>
            <div style="flex:1;min-width:220px"><label>ملاحظة (اختياري)</label><input id="hbNote" class="hb-in" style="width:100%" value="${esc(d.note)}"></div>
          </div>
          <div class="hb-row"><div style="flex:1"><label>كلمات البحث (match_text) — اختياري، تُملأ باسم الحزمة إن تُركت فارغة</label><input id="hbMatch" class="hb-in" style="width:100%" value="${esc(d.match)}"></div></div>
          <div class="hb-row"><button class="hb-btn" id="hbSave" data-hb="save">💾 ${d.id != null ? 'حفظ التعديلات' : 'حفظ كحزمة'} (${d.lines.length} صنف)</button>
            <button class="hb-btn sec" data-hb="clear">${d.id != null ? 'إلغاء التعديل' : 'تفريغ المسودة'}</button></div>`;
    }

    // free catalogue search to add any item
    function searchCatalog(term, typeId) {
        const toks = norm(term).split(' ').filter(Boolean); if (!toks.length) return [];
        const out = [];
        for (const it of S.cat.items) {
            if (!it.active) continue;
            if (typeId && String(it.type_id) !== String(typeId)) continue;
            let ok = true, score = 0;
            for (const t of toks) { const p = it._n.indexOf(t); if (p < 0) { ok = false; break; } score += p === 0 ? 3 : (it._n.charAt(p - 1) === ' ' ? 2 : 0); }
            if (ok) out.push([score, S.freq[it.id]?.bills || (window.__hiPop && window.__hiPop[String(it.id)]) || 0, it]);
        }
        out.sort((a, b) => (b[0] - a[0]) || (b[1] - a[1]) || a[2].name.localeCompare(b[2].name, 'ar'));
        return out.slice(0, 40).map(x => x[2]);
    }
    function renderAddResults() {
        const box = $('hbAddRes'); if (!box) return;
        if (!norm(S.addTerm)) { box.innerHTML = ''; return; }
        const res = searchCatalog(S.addTerm, S.addType);
        box.innerHTML = res.length ? res.map(it => `<div class="hb-ri" data-hb="searchadd" data-code="${esc(it.id)}">
            <div>${esc(it.name)} <small>· ${esc(typeName(typeKeyOf(it.id)))}${S.freq[it.id] ? ` · ${S.freq[it.id].bills} فاتورة` : ''}</small></div>
            ${draftHas(it.id) ? '<span class="hb-tag ok">في المسودة ✓</span>' : '<span class="hb-btn sm">➕</span>'}</div>`).join('') : '<div class="hb-empty">لا توجد أصناف مطابقة</div>';
    }


    /* ══════════════ price tab: update hi_price from what users really typed ══════════════ */
    function pinfo(code) {
        const o = S.prices[code], it = itemOf(code); if (!o || !it) return null;
        const entries = [...o.p.values()].sort((a, b) => b.count - a.count || (b.last > a.last ? 1 : -1) || b.price - a.price);
        const cur = num(it.hi_price), best = entries[0];
        const sugg = best && Math.abs(best.price - cur) >= 0.005 && best.count >= 2 ? best.price : null;   // the typed price repeats AND differs from the catalogue
        return { code, it, n: o.n, entries, cur, pub: num(it.public_price), sugg };
    }
    const wantedPrice = pi => { const v = S.newPrice[pi.code]; return v !== undefined && v !== '' ? Math.round(num(v) * 100) / 100 : (pi.sugg != null ? pi.sugg : 0); };

    function renderPCtl() {
        const box = $('hbPCtl'); if (!box) return;
        const used = new Set(Object.keys(S.prices).map(c => typeKeyOf(c)));
        const opts = S.cat.typeOrder.filter(k => used.has(k)).concat(used.has('_none') ? ['_none'] : []);
        const pf = S.pf;
        box.innerHTML = `<div class="hb-row">
          <div><label>عرض</label><select class="hb-in" data-hb="pmode"><option value="diff" ${pf.mode === 'diff' ? 'selected' : ''}>المقترح تغييرها فقط</option><option value="all" ${pf.mode === 'all' ? 'selected' : ''}>كل الأصناف المتكررة</option></select></div>
          <div><label>نوع الخدمة</label><select class="hb-in" data-hb="ptype"><option value="">الكل</option>${opts.map(k => `<option value="${esc(k)}" ${pf.type === k ? 'selected' : ''}>${esc(typeName(k))}</option>`).join('')}</select></div>
          <div><label>أقل عدد استخدامات</label><select class="hb-in" data-hb="pmin">${[1, 2, 3, 5, 10].map(n => `<option value="${n}" ${pf.min === n ? 'selected' : ''}>${n}</option>`).join('')}</select></div>
          <div style="flex:1;min-width:150px"><label>بحث بالاسم</label><input class="hb-in" style="width:100%" data-hb="pq" value="${esc(pf.q)}"></div>
        </div>`;
    }

    const deltaHtml = d => d == null ? '—' : `<span class="${d > 0 ? 'hb-up' : 'hb-dn'}" dir="ltr">${d > 0 ? '+' : ''}${d.toFixed(1)}%</span>`;
    function updatePRow(code) {                               // refresh only the «difference» cell of one row — the table is NOT re-drawn, so nothing scrolls or loses focus
        const pi = pinfo(code), td = document.querySelector(`#hbPrices [data-pdelta="${(window.CSS && CSS.escape) ? CSS.escape(String(code)) : code}"]`);
        if (!pi || !td) return;
        const want = wantedPrice(pi); td.innerHTML = deltaHtml(pi.cur > 0 && want > 0 ? (want - pi.cur) / pi.cur * 100 : null);
    }
    function updatePSelCount() {
        const btn = document.querySelector('#hbPrices [data-hb="papplysel"]'); if (!btn) return;
        const n = [...document.querySelectorAll('#hbPrices input[data-hb="psel"]')].filter(x => x.checked).length;
        btn.textContent = `💾 تطبيق المحدد (${n})`; btn.disabled = !n;
    }
    function renderPrices() {
        renderPCtl();
        const box = $('hbPrices'); if (!box) return;
        if (S.cat.noPrice) { box.innerHTML = '<div class="hb-empty">عمود hi_price غير موجود في service_items_backup</div>'; return; }
        if (S.loading) { box.innerHTML = '<div class="hb-empty">⏳ جارٍ التحليل…</div>'; return; }
        const q = norm(S.pf.q);
        let rows = Object.keys(S.prices).map(pinfo).filter(Boolean).filter(pi =>
            pi.n >= S.pf.min && (!S.pf.type || typeKeyOf(pi.code) === S.pf.type) && (!q || pi.it._n.includes(q)) && (S.pf.mode === 'all' || pi.sugg != null));
        rows.sort((a, b) => (b.sugg != null) - (a.sugg != null) || b.n - a.n);
        const total = rows.length; rows = rows.slice(0, 200);
        if (!rows.length) { box.innerHTML = `<div class="hb-empty">${S.pf.mode === 'diff' ? '✅ لا توجد أصناف متكررة بسعر مختلف عن سعر القائمة في هذه الفترة (أو وسّع الفترة / خفّض الحد الأدنى للاستخدام)' : 'لا توجد أصناف'}</div>`; return; }
        const nSel = rows.filter(pi => S.psel.has(String(pi.code))).length;
        box.innerHTML = `<div class="hb-row"><button class="hb-btn sm sec" data-hb="pselall">☑ تحديد كل المقترحات الظاهرة</button><button class="hb-btn sm sec" data-hb="pselnone">☐ إلغاء التحديد</button>
            <button class="hb-btn sm grn" data-hb="papplysel" ${nSel ? '' : 'disabled'}>💾 تطبيق المحدد (${nSel})</button><span class="hb-sub">${total} صنف${total > 200 ? ' — عُرض أول 200' : ''}</span></div>
          <div class="hb-list" style="max-height:560px"><table class="hb-t"><thead><tr><th></th><th>الصنف</th><th>سعر القائمة الحالي</th><th>الأسعار المُدخلة بالفواتير</th><th>السعر الجديد</th><th>الفرق</th><th></th></tr></thead><tbody>${rows.map(pi => {
            const c = String(pi.code), want = wantedPrice(pi), d = pi.cur > 0 && want > 0 ? (want - pi.cur) / pi.cur * 100 : null;
            return `<tr>
              <td><input type="checkbox" data-hb="psel" data-code="${esc(c)}" ${S.psel.has(c) ? 'checked' : ''}></td>
              <td>${esc(pi.it.name)}${pi.it.active ? '' : '<span class="hb-tag bad">غير فعّال</span>'}<div class="hb-sub">${esc(typeName(typeKeyOf(c)))} · ${pi.n} استخدام</div></td>
              <td dir="ltr"><b>${pi.cur > 0 ? fmt(pi.cur) : '<span class="hb-tag bad">بلا سعر تأمين</span>'}</b>${pi.cur > 0 ? '' : (pi.pub > 0 ? `<div class="hb-sub">سعر عام ${fmt(pi.pub)}</div>` : '')}</td>
              <td>${pi.entries.slice(0, 5).map(e => Math.abs(e.price - pi.cur) < 0.005
                    ? `<span class="hb-chip cur" title="يطابق سعر القائمة">${fmt(e.price)} ×${e.count}</span>`
                    : `<span class="hb-chip" data-hb="pchip" data-code="${esc(c)}" data-price="${e.price}" title="آخر استخدام ${esc(e.last)} — اضغط لاختياره">${fmt(e.price)} ×${e.count}</span>`).join('')}</td>
              <td><input class="hb-in hb-q" type="number" min="0" step="0.01" data-hb="pnew" data-code="${esc(c)}" value="${want > 0 ? fmt(want) : ''}" style="width:90px"></td>
              <td data-pdelta="${esc(c)}">${deltaHtml(d)}</td>
              <td><button class="hb-btn sm" data-hb="papply" data-code="${esc(c)}">تطبيق</button></td></tr>`;
        }).join('')}</tbody></table></div>`;
    }

    function renderPLog() {
        const card = $('hbPLogCard'), box = $('hbPLog'); if (!card || !box) return;
        card.style.display = S.plog.length ? '' : 'none';
        box.innerHTML = `<table class="hb-t"><tbody>${S.plog.slice(0, 15).map((l, i) => `<tr><td>${esc(nameOf(l.code))}</td><td dir="ltr">${l.old > 0 ? fmt(l.old) : '—'} ← ${fmt(l.new)}</td>
            <td>${l.undone ? '<span class="hb-tag">تم التراجع</span>' : `<button class="hb-btn sm sec" data-hb="pundo" data-i="${i}">↩ تراجع</button>`}</td></tr>`).join('')}</tbody></table>`;
    }

    async function patchPrice(code, value) {                 // → true / false ; verifies that a row really changed (RLS could silently match 0 rows)
        const r = await axios.patch(`${SUPABASE_URL}/rest/v1/service_items_backup?id=eq.${encodeURIComponent(code)}`, { hi_price: value }, { headers: { ...hdr(), Prefer: 'return=representation' } });
        return Array.isArray(r.data) && r.data.length > 0;
    }
    async function applyPrices(codes) {
        if (S.busy) return;
        const jobs = [];
        codes.forEach(c => {
            const pi = pinfo(c); if (!pi) return;
            const v = wantedPrice(pi);
            if (!(v > 0)) { toast(`«${pi.it.name}»: السعر الجديد غير صالح`, 'error'); return; }
            if (Math.abs(v - pi.cur) < 0.005) return;
            jobs.push({ pi, v });
        });
        if (!jobs.length) { toast('لا توجد تغييرات لتطبيقها', 'info'); return; }
        const big = jobs.filter(j => j.pi.cur > 0 && Math.abs(j.v - j.pi.cur) / j.pi.cur > 0.5).length;
        if (!confirm(`سيتم تحديث سعر التأمين (hi_price) لـ ${jobs.length} صنف في قاعدة البيانات${big ? `\n⚠ منها ${big} صنف بتغيير يتجاوز 50% — راجعها جيداً` : ''}\nمتابعة؟`)) return;
        S.busy = true; let ok = 0; const fail = [];
        try {
            for (const j of jobs) {
                try {
                    if (await patchPrice(j.pi.code, j.v)) {
                        j.pi.it.hi_price = j.v; ok++;
                        S.plog.unshift({ code: j.pi.code, old: j.pi.cur, new: j.v });
                        S.psel.delete(String(j.pi.code)); delete S.newPrice[j.pi.code];
                    } else fail.push(j.pi.it.name + ' (لم يُحدَّث — صلاحيات؟)');
                } catch (e) { fail.push(j.pi.it.name + ': ' + errMsg(e)); }
            }
        } finally { S.busy = false; }
        if (ok) { try { window.dispatchEvent(new CustomEvent('hi-prices-changed')); } catch (_) { /* ignore */ } }
        toast(`تم تحديث ${ok} صنف` + (fail.length ? ` — تعذر ${fail.length}: ${fail.slice(0, 3).join(' | ')}` : ''), fail.length ? 'warning' : 'success');
        renderPrices(); renderPLog();
    }
    async function undoPrice(i) {
        const l = S.plog[i]; if (!l || l.undone || S.busy) return;
        const it = itemOf(l.code); if (!it) return;
        S.busy = true;
        try {
            if (!(await patchPrice(l.code, l.old > 0 ? l.old : null))) throw new Error('لم يُحدَّث');
            it.hi_price = l.old > 0 ? l.old : null; l.undone = true;
            try { window.dispatchEvent(new CustomEvent('hi-prices-changed')); } catch (_) { /* ignore */ }
            toast('تم التراجع عن التعديل', 'success');
        } catch (e) { toast('تعذر التراجع: ' + errMsg(e), 'error'); }
        finally { S.busy = false; }
        renderPrices(); renderPLog();
    }
    function setTab(t) {
        S.tab = t;
        const a = $('hbTabBundles'), b = $('hbTabPrices'); if (a) a.style.display = t === 'bundles' ? '' : 'none'; if (b) b.style.display = t === 'prices' ? '' : 'none';
        document.querySelectorAll('.hb-tab').forEach(x => x.classList.toggle('on', x.dataset.tab === t));
        if (t === 'prices') { renderPrices(); renderPLog(); }
    }

    /* ══════════════ saved bundles ══════════════ */
    async function loadBundles() {
        try {
            let bs;
            try { bs = (await axios.get(`${SUPABASE_URL}/rest/v1/hi_bundles?select=id,name,note,match_text,is_active,sort_order,created_at&order=sort_order.asc,id.asc&limit=1000`, { headers: hdr() })).data || []; }
            catch (e) { if (e?.response?.status !== 400) throw e; bs = (await axios.get(`${SUPABASE_URL}/rest/v1/hi_bundles?select=id,name,note,is_active,sort_order,created_at&order=sort_order.asc,id.asc&limit=1000`, { headers: hdr() })).data || []; }
            S.bundles = bs; S.bundleItems = {};
            for (const part of chunk(bs.map(b => b.id), 25)) {                           // 25 bundles per request + paging: never truncated at 1000 rows
                const url = `${SUPABASE_URL}/rest/v1/hi_bundle_items?select=bundle_id,service_item_id,quantity,sort_order&bundle_id=in.(${part.join(',')})&order=bundle_id.asc,sort_order.asc,service_item_id.asc`;
                (await getAll(url, 20000)).forEach(i => { (S.bundleItems[i.bundle_id] = S.bundleItems[i.bundle_id] || []).push(i); });
            }
            S.bundles.forEach(b => { b.n = (S.bundleItems[b.id] || []).length; });
            markExisting();
        } catch (e) { S.bundles = []; S.bundleItems = {}; toast('تعذر تحميل الحِزم: ' + errMsg(e), 'error'); }
        renderBundles(); renderClusters();
    }
    function renderBundles() {
        const box = $('hbBundles'); if (!box) return;
        box.innerHTML = S.bundles.length ? `<table class="hb-t"><thead><tr><th>#</th><th>الاسم</th><th>الأصناف</th><th>الحالة</th><th></th></tr></thead><tbody>${S.bundles.map(b => `
            <tr><td dir="ltr">${esc(b.id)}</td><td><b>${esc(b.name)}</b>${b.note ? `<div class="hb-sub">${esc(b.note)}</div>` : ''}</td><td>${b.n}</td>
            <td>${b.is_active ? '✅ فعّالة' : '⏸ موقوفة'}${b.n ? '' : ' <span class="hb-tag bad">بلا أصناف — لن تظهر بالصرف</span>'}</td>
            <td style="white-space:nowrap"><button class="hb-btn sm" data-hb="edit" data-id="${esc(b.id)}">✏️ تعديل الأصناف</button>
                <button class="hb-btn sm sec" data-hb="toggle" data-id="${esc(b.id)}">${b.is_active ? 'إيقاف' : 'تفعيل'}</button>
                <button class="hb-btn sm sec" data-hb="rename" data-id="${esc(b.id)}">تسمية</button>
                <button class="hb-btn sm red" data-hb="del" data-id="${esc(b.id)}">حذف</button></td></tr>`).join('')}</tbody></table>`
            : '<div class="hb-empty">لا توجد حِزم بعد</div>';
    }

    /* ══════════════ actions ══════════════ */
    function editBundle(id) {
        const b = S.bundles.find(x => String(x.id) === String(id)); if (!b) return;
        if (draftIsDirty() && !confirm('المسودة الحالية ستُستبدل ببيانات هذه الحزمة. متابعة؟')) return;
        const its = [...(S.bundleItems[b.id] || [])].sort((x, y) => num(x.sort_order) - num(y.sort_order));
        S.draft = { id: b.id, name: clean(b.name), note: b.note || '', match: b.match_text || '', lines: its.map(i => ({ code: i.service_item_id, qty: niceQty(i.quantity) })) };
        refreshAll();
        const d = $('hbDraftCard'); if (d && d.scrollIntoView) d.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    async function saveBundle() {
        if (S.busy) return;
        const d = S.draft;
        const name = clean(d.name);
        if (!name) { toast('اكتب اسم الحزمة', 'error'); const n = $('hbName'); if (n) n.focus(); return; }
        const lines = d.lines.filter(l => l.code != null && num(l.qty) > 0);
        if (!lines.length) { toast('أضف صنفاً واحداً على الأقل بكمية أكبر من صفر', 'error'); return; }
        const bad = lines.filter(l => { const it = itemOf(l.code); return !it || !it.active; });
        if (bad.length && !confirm(`${bad.length} صنف غير فعّال أو غير موجود بالقائمة (لن يُضاف عند الصرف). هل تريد حفظه ضمن الحزمة رغم ذلك؟`)) return;
        if (S.bundles.some(b => String(b.id) !== String(d.id) && clean(b.name) === name) && !confirm('توجد حزمة بنفس الاسم. هل تريد المتابعة؟')) return;

        // items in service-type order (that is the order the dispensing screen drops them into the cart)
        const ordered = groupLinesByType(lines, l => l.code).flatMap(g => g.lines);
        const rows = bid => ordered.map((l, i) => ({ bundle_id: bid, service_item_id: l.code, quantity: niceQty(l.qty), sort_order: i + 1 }));
        const meta = { name, note: clean(d.note) || null, match_text: clean(d.match) || name };

        S.busy = true; const btn = $('hbSave'); if (btn) btn.disabled = true;
        let createdId = null, backup = null, editId = d.id;
        try {
            if (editId == null) {
                const nextSort = S.bundles.reduce((m, b) => Math.max(m, num(b.sort_order)), 0) + 1;
                const post = body => axios.post(`${SUPABASE_URL}/rest/v1/hi_bundles`, [body], { headers: { ...hdr(), Prefer: 'return=representation' } });
                let r;
                try { r = await post({ ...meta, is_active: true, sort_order: nextSort }); }
                catch (e) { if (/match_text/i.test(errMsg(e))) { const { match_text, ...m2 } = meta; r = await post({ ...m2, is_active: true, sort_order: nextSort }); } else throw e; }
                createdId = (r.data || [])[0]?.id;
                if (createdId == null) throw new Error('لم يُرجع الخادم رقم الحزمة');
                await axios.post(`${SUPABASE_URL}/rest/v1/hi_bundle_items`, rows(createdId), { headers: { ...hdr(), Prefer: 'return=minimal' } });
                toast(`تم حفظ الحزمة «${name}» بعدد ${ordered.length} صنف`, 'success');
            } else {
                backup = (S.bundleItems[editId] || []).map(i => ({ bundle_id: editId, service_item_id: i.service_item_id, quantity: i.quantity, sort_order: i.sort_order }));
                const patch = body => axios.patch(`${SUPABASE_URL}/rest/v1/hi_bundles?id=eq.${editId}`, body, { headers: { ...hdr(), Prefer: 'return=minimal' } });
                try { await patch(meta); }
                catch (e) { if (/match_text/i.test(errMsg(e))) { const { match_text, ...m2 } = meta; await patch(m2); } else throw e; }
                await axios.delete(`${SUPABASE_URL}/rest/v1/hi_bundle_items?bundle_id=eq.${editId}`, { headers: hdr() });
                try { await axios.post(`${SUPABASE_URL}/rest/v1/hi_bundle_items`, rows(editId), { headers: { ...hdr(), Prefer: 'return=minimal' } }); }
                catch (e) {                                           // put the old items back so the bundle is never left empty
                    if (backup.length) { try { await axios.post(`${SUPABASE_URL}/rest/v1/hi_bundle_items`, backup, { headers: { ...hdr(), Prefer: 'return=minimal' } }); } catch (_) { /* best effort */ } }
                    throw e;
                }
                toast(`تم تعديل الحزمة «${name}» (${ordered.length} صنف)`, 'success');
            }
            newDraft(); await loadBundles(); refreshAll(); emitChanged();
        } catch (e) {
            if (createdId != null) { try { await axios.delete(`${SUPABASE_URL}/rest/v1/hi_bundles?id=eq.${createdId}`, { headers: hdr() }); } catch (_) { /* best effort rollback */ } }
            toast('تعذر حفظ الحزمة: ' + errMsg(e), 'error');
            if (editId != null) await loadBundles();
        } finally { S.busy = false; const b2 = $('hbSave'); if (b2) b2.disabled = false; }
    }

    async function patchBundle(id, patch) {
        try { await axios.patch(`${SUPABASE_URL}/rest/v1/hi_bundles?id=eq.${id}`, patch, { headers: { ...hdr(), Prefer: 'return=minimal' } }); await loadBundles(); emitChanged(); }
        catch (e) { toast('تعذر التعديل: ' + errMsg(e), 'error'); }
    }
    async function deleteBundle(id) {
        const b = S.bundles.find(x => String(x.id) === String(id)); if (!b) return;
        if (!confirm(`حذف الحزمة «${b.name}» وكل أصنافها نهائياً؟`)) return;
        try {
            await axios.delete(`${SUPABASE_URL}/rest/v1/hi_bundle_items?bundle_id=eq.${id}`, { headers: hdr() });
            await axios.delete(`${SUPABASE_URL}/rest/v1/hi_bundles?id=eq.${id}`, { headers: hdr() });
            if (String(S.draft.id) === String(id)) newDraft();
            toast('تم حذف الحزمة', 'success'); await loadBundles(); refreshAll(); emitChanged();
        } catch (e) { toast('تعذر الحذف: ' + errMsg(e), 'error'); }
    }


    /* ══════════════ keep the scroll position of every list when it is re-drawn ══════════════ */
    // Re-drawing a list (innerHTML) resets its scrollTop to 0 — that was the «jumps back to the start of the list» bug.
    // Every renderer is wrapped: the scroll offsets of the containers (and of the page) are captured before and put back after,
    // and the focused field (same data-hb + data-code, or same id) gets its focus back.
    const SCROLL_BOXES = ['hbFreq', 'hbPrices', 'hbBills', 'hbPrev', 'hbDraft', 'hbAddRes', 'hbClusters', 'hbBundles', 'hbPLog'];
    function scrollSnap() {
        const boxes = SCROLL_BOXES.map(id => {
            const el = $(id); if (!el) return null;
            return { id, top: el.scrollTop, inner: [...el.querySelectorAll('.hb-list, .hb-res')].map(x => x.scrollTop) };
        }).filter(Boolean);
        const a = document.activeElement;
        const focus = a && a !== document.body && a.closest && a.closest('#hiBundleBuilderSection')
            ? { id: a.id || '', hb: a.dataset ? a.dataset.hb || '' : '', code: a.dataset ? a.dataset.code || '' : '', start: a.selectionStart, end: a.selectionEnd } : null;
        return { boxes, x: window.scrollX, y: window.scrollY, focus };
    }
    function scrollRestore(sn) {
        sn.boxes.forEach(b => {
            const el = $(b.id); if (!el) return;
            const lists = [...el.querySelectorAll('.hb-list, .hb-res')];
            lists.forEach((l, i) => { if (b.inner[i] != null) l.scrollTop = b.inner[i]; });
            el.scrollTop = b.top;
        });
        if (window.scrollY !== sn.y || window.scrollX !== sn.x) window.scrollTo(sn.x, sn.y);
        const f = sn.focus;
        if (f && !(document.activeElement && document.activeElement.closest && document.activeElement.closest('#hiBundleBuilderSection') && document.activeElement !== document.body)) {
            let el = f.id ? $(f.id) : null;
            if (!el && f.hb) el = document.querySelector(`#hiBundleBuilderSection [data-hb="${f.hb}"]${f.code ? `[data-code="${(window.CSS && CSS.escape) ? CSS.escape(f.code) : f.code}"]` : ''}`);
            if (el && el.focus) { try { el.focus({ preventScroll: true }); if (f.start != null && el.setSelectionRange && el.type !== 'number') el.setSelectionRange(f.start, f.end); } catch (_) { /* ignore */ } }
        }
    }
    const keepScroll = fn => function () { const sn = scrollSnap(); const r = fn.apply(this, arguments); scrollRestore(sn); return r; };
    renderBills = keepScroll(renderBills); renderPreview = keepScroll(renderPreview); renderFreq = keepScroll(renderFreq);
    renderClusters = keepScroll(renderClusters); renderDraft = keepScroll(renderDraft); renderAddResults = keepScroll(renderAddResults);
    renderBundles = keepScroll(renderBundles); renderPrices = keepScroll(renderPrices); renderPLog = keepScroll(renderPLog);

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
        const today = new Date(), past = new Date(); past.setDate(past.getDate() - 60);
        S.to = S.to || isoDay(today); S.from = S.from || isoDay(past);
        sec.innerHTML = `
        <div class="hb-wrap">
          <div class="hb-hero"><h2>🧩 تكوين الحِزم</h2>
            <p>ابنِ الحزمة من فاتورة سابقة، أو من الأصناف الأكثر تكراراً مقسّمة حسب نوع الخدمة، أو من فواتير متكررة يكتشفها النظام تلقائياً — ثم أضف أو احذف ما تشاء قبل الحفظ. تظهر الحزمة بعدها كزر واحد في شاشة «صرف جديد».</p></div>
          <div class="hb-card"><h3>الفترة المحلَّلة</h3>
            <div class="hb-help">تُستخدم الفترة لعرض الفواتير ولاكتشاف الأصناف والفواتير المتكررة — كلما اتسعت الفترة كان الاكتشاف أدق.</div>
            <div class="hb-row"><div><label>من (تاريخ الصرف)</label><input id="hbFrom" type="date" class="hb-in" value="${S.from}"></div>
              <div><label>إلى</label><input id="hbTo" type="date" class="hb-in" value="${S.to}"></div>
              <button class="hb-btn sec" data-hb="reload">تحديث</button><span id="hbPeriodInfo" class="hb-sub"></span></div></div>
          <div class="hb-tabs"><button class="hb-tab on" data-hb="tab" data-tab="bundles">🧩 الحِزم</button><button class="hb-tab" data-hb="tab" data-tab="prices">💲 تحديث أسعار التأمين</button></div>
          <div id="hbTabBundles">
          <div class="hb-grid">
            <div>
              <div class="hb-card"><h3>1) حزم مقترحة من الفواتير المتكررة</h3>
                <div class="hb-help">فواتير تتكرر بنفس الأصناف الأساسية مع اختلاف صنف أو صنفين فقط — مرشّحة لتصبح حزماً توفّر وقت الإدخال.</div>
                <div id="hbClusters"></div></div>
              <div class="hb-card"><h3>2) الأصناف الأكثر تكراراً حسب نوع الخدمة</h3>
                <div class="hb-help">الأصناف التي يستخدمها المستخدمون فعلاً في الفواتير، مرتبة بعدد الفواتير. اضغط ➕ لإضافة الصنف بكميته المعتادة.</div>
                <div id="hbFreqCtl"></div><div id="hbFreq"></div></div>
              <div class="hb-card"><h3>3) أو اختر فاتورة محددة</h3>
                <div class="hb-row"><div><label>رقم الصرف (كما يظهر في السجل)</label><input id="hbNo" class="hb-in" dir="ltr" placeholder="مثال: 12345"></div><button class="hb-btn" data-hb="byno">فتح</button>
                  <div style="flex:1;min-width:150px"><label>بحث (مريض / صنف / رقم)</label><input id="hbQ" class="hb-in" style="width:100%"></div></div>
                <div class="hb-list" id="hbBills"></div>
                <div id="hbPrev" style="margin-top:10px"></div></div>
            </div>
            <div>
              <div class="hb-card" id="hbDraftCard"><h3>4) مسودة الحزمة</h3>
                <div class="hb-help">كل ما تضيفه من اليسار يظهر هنا مجمّعاً حسب نوع الخدمة. عدّل الكميات أو احذف أو أضف أي صنف من القائمة الكاملة.</div>
                <div class="hb-row"><div style="flex:1;min-width:200px"><label>➕ إضافة صنف من القائمة الكاملة</label><input id="hbAddIn" class="hb-in" style="width:100%" placeholder="اكتب اسم الصنف…" autocomplete="off"></div>
                  <div><label>النوع</label><select id="hbAddType" class="hb-in"><option value="">الكل</option></select></div></div>
                <div class="hb-res" id="hbAddRes"></div>
                <div id="hbDraft" style="margin-top:10px"></div></div>
              <div class="hb-card"><h3>الحِزم المحفوظة</h3><div id="hbBundles"></div></div>
            </div>
          </div>
          </div>
          <div id="hbTabPrices" style="display:none">
            <div class="hb-card"><h3>💲 أسعار التأمين (hi_price) للأصناف الأكثر استخداماً</h3>
              <div class="hb-help">لكل صنف متكرر في فواتير الفترة المحددة: السعر المسجّل حالياً بالقائمة مقابل الأسعار التي أدخلها المستخدمون فعلاً. إذا تكرر سعر مختلف أكثر من مرة يُقترح كسعر صحيح. التعديل يُكتب مباشرة في عمود hi_price الذي تقرأه شاشة الصرف.</div>
              <div id="hbPCtl"></div><div id="hbPrices"></div></div>
            <div class="hb-card" id="hbPLogCard" style="display:none"><h3>آخر التعديلات (في هذه الجلسة)</h3><div id="hbPLog"></div></div>
          </div>
        </div>`;
        bind(sec); S.built = true; return true;
    }

    function fillAddTypes() {
        const sel = $('hbAddType'); if (!sel) return;
        sel.innerHTML = '<option value="">الكل</option>' + S.cat.typeOrder.map(k => `<option value="${esc(k)}" ${S.addType === k ? 'selected' : ''}>${esc(typeName(k))}</option>`).join('');
    }

    function bind(sec) {
        sec.addEventListener('click', e => {
            const t = e.target.closest('[data-hb]'); if (!t) return;
            const a = t.dataset.hb, code = t.dataset.code;
            if (a === 'pick') { const b = S.bills.find(x => String(x.billNo) === t.dataset.no); if (b) selectBill(b); }
            else if (a === 'byno') openByNumber();
            else if (a === 'reload') { S.from = $('hbFrom').value || S.from; S.to = $('hbTo').value || S.to; loadBills(); }
            else if (a === 'save') saveBundle();
            else if (a === 'clear') { if (!draftIsDirty() || confirm(S.draft.id != null ? 'إلغاء التعديل؟ ستفقد التغييرات غير المحفوظة.' : 'تفريغ المسودة؟')) { newDraft(); refreshAll(); } }
            else if (a === 'prevadd' || a === 'freqadd' || a === 'chipadd') { addToDraft(code, t.dataset.qty); refreshAll(); }
            else if (a === 'searchadd') { addToDraft(code, 1); refreshAll(); const i = $('hbAddIn'); if (i) i.focus(); }
            else if (a === 'prevall') { (S.preview?.lines || []).filter(l => !l.custom && l.qty > 0).forEach(l => { if (!draftHas(l.code)) addToDraft(l.code, l.qty); }); refreshAll(); }
            else if (a === 'prevnew') {
                if (draftIsDirty() && !confirm('ستُستبدل المسودة الحالية. متابعة؟')) return;
                newDraft(); (S.preview?.lines || []).filter(l => !l.custom && l.qty > 0).forEach(l => addToDraft(l.code, l.qty)); refreshAll();
            }
            else if (a === 'cluse') {
                const c = S.clusters[parseInt(t.dataset.i, 10)]; if (!c) return;
                if (draftIsDirty() && !confirm('ستُستبدل المسودة الحالية. متابعة؟')) return;
                newDraft(); c.core.forEach(x => addToDraft(x.code, x.qty)); refreshAll();
                const d = $('hbDraftCard'); if (d && d.scrollIntoView) d.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }
            else if (a === 'tab') setTab(t.dataset.tab);
            else if (a === 'pchip') { S.newPrice[code] = t.dataset.price; const inp = document.querySelector(`#hbPrices input[data-hb="pnew"][data-code="${(window.CSS && CSS.escape) ? CSS.escape(code) : code}"]`); if (inp) inp.value = fmt(t.dataset.price); updatePRow(code); }
            else if (a === 'papply') applyPrices([code]);
            else if (a === 'papplysel') applyPrices([...S.psel]);
            else if (a === 'pselnone') { S.psel.clear(); renderPrices(); }
            else if (a === 'pselall') { Object.keys(S.prices).map(pinfo).filter(pi => pi && pi.sugg != null && pi.n >= S.pf.min && (!S.pf.type || typeKeyOf(pi.code) === S.pf.type)).forEach(pi => S.psel.add(String(pi.code))); renderPrices(); }
            else if (a === 'pundo') undoPrice(parseInt(t.dataset.i, 10));
            else if (a === 'rm') { S.draft.lines = S.draft.lines.filter(l => String(l.code) !== String(code)); refreshAll(); }
            else if (a === 'edit') editBundle(t.dataset.id);
            else if (a === 'toggle') { const b = S.bundles.find(x => String(x.id) === t.dataset.id); if (b) patchBundle(b.id, { is_active: !b.is_active }); }
            else if (a === 'rename') { const b = S.bundles.find(x => String(x.id) === t.dataset.id); const nm = b && prompt('الاسم الجديد للحزمة', b.name); if (nm && nm.trim()) patchBundle(b.id, { name: nm.trim() }); }
            else if (a === 'del') deleteBundle(t.dataset.id);
        });
        sec.addEventListener('change', e => {
            const t = e.target;
            if (t.dataset.hb === 'qty') { const l = S.draft.lines.find(x => String(x.code) === String(t.dataset.code)); if (l) l.qty = num(t.value); }
            else if (t.dataset.hb === 'psel') { if (t.checked) S.psel.add(String(t.dataset.code)); else S.psel.delete(String(t.dataset.code)); updatePSelCount(); }
            else if (t.dataset.hb === 'pnew') { S.newPrice[t.dataset.code] = t.value; updatePRow(t.dataset.code); }
            else if (t.dataset.hb === 'pmode') { S.pf.mode = t.value; renderPrices(); }
            else if (t.dataset.hb === 'ptype') { S.pf.type = t.value; renderPrices(); }
            else if (t.dataset.hb === 'pmin') { S.pf.min = parseInt(t.value, 10) || 1; renderPrices(); }
            else if (t.id === 'hbTypeSel') { S.tFilter = t.value; renderFreq(); }
            else if (t.id === 'hbAddType') { S.addType = t.value; renderAddResults(); }
        });
        let timer, t2;
        sec.addEventListener('input', e => {
            const id = e.target.id;
            if (id === 'hbQ') { clearTimeout(timer); timer = setTimeout(() => { S.q = e.target.value; renderBills(); }, 200); }
            else if (id === 'hbFq') { clearTimeout(t2); t2 = setTimeout(() => { S.fq = e.target.value; renderFreq(); }, 150); }
            else if (id === 'hbAddIn') { clearTimeout(t2); t2 = setTimeout(async () => { S.addTerm = e.target.value; try { await loadCatalog(); } catch (_) { /* toast on load */ } renderAddResults(); }, 150); }
            else if (e.target.dataset.hb === 'pq') { clearTimeout(t2); t2 = setTimeout(() => { S.pf.q = e.target.value; renderPrices(); const el = document.querySelector('[data-hb=pq]'); if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } }, 250); }
            else if (id === 'hbName') S.draft.name = e.target.value;
            else if (id === 'hbNote') S.draft.note = e.target.value;
            else if (id === 'hbMatch') S.draft.match = e.target.value;
        });
        sec.addEventListener('keydown', e => { if (e.target.id === 'hbNo' && e.key === 'Enter') openByNumber(); });
    }

    /* ══════════════ public API ══════════════ */
    async function loadHiBundleBuilder() {            // called by loader.js every time the page is opened
        if (!buildSection()) return;
        renderDraft(); renderPreview(); renderBills(); renderClusters(); renderFreq();
        try { await loadCatalog(); fillAddTypes(); } catch (e) { toast('تعذر تحميل قائمة الخدمات: ' + errMsg(e), 'error'); return; }
        await loadBundles();                           // before the analysis so «موجودة كحزمة» tags are right
        if (!S.bills.length && !S.loading) await loadBills(); else { renderFreqCtl(); refreshAll(); }
        renderFreqCtl(); renderPrices();
    }

    function init() {
        try {
            buildSection();
            window.loadHiBundleBuilder = loadHiBundleBuilder;
            window.hiBundleBuilderReady = true;
            console.log('✅ Bundle builder ready (v2 — build from bills / frequent items by type / recurring-bill detection / edit saved bundles)');
        } catch (e) { console.error('❌ Bundle builder failed:', e); window.hiBundleBuilderReady = false; }
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();