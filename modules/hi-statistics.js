/* ══ HEALTH-INSURANCE WORKFLOW (hi-*) ══ page: «إحصائيات التأمين الصحي» ══ NEW ══ */
/**
 * hi-statistics.js — one screen that answers "where do the insurance purchases stand?" for any period.
 *
 * Sidebar id: 'histats' · section: #histatsSection · entry point: window.loadHiStats() (called by loader.js navigateTo)
 *
 * PERIOD (service_date of the purchase)
 *   • totals by service category: count · quantity · gross · discount · net · share · claimed / unclaimed / ready-to-claim
 *   • claim pipeline: claimed (waiting) · closed · modified · rejected — value and count; unclaimed split into
 *       READY (approval already expired -> can be claimed now) and WAITING (approval still active)
 *   • approvals: valid during the period · issued in it · expired in it   +   today's snapshot: active / expiring in 30 days / expired
 *   • claims printed in the period with a per-category value matrix (rows = claims, columns = categories, last row = totals)
 *   • by usufruct law · top patients · top items · trend (daily or monthly)
 * ALL-TIME SNAPSHOT (independent of the period): backlog of unclaimed purchases of expired approvals (value + approvals count).
 *
 * Money rules come from window.HIClaims.rules (hi-claims.js) so the "net after discount" here is exactly what the printed
 * final invoices show; if that module is missing the same defaults (10 %, no discount on medication/consumables) are used.
 * Refunded purchases are excluded from every total and reported on their own line.
 * Excel export: Summary · Categories · Laws · Patients · Items · Claims-by-category.
 */
(function () {
    'use strict';
    console.log('📈 HI Statistics module loading...');
    window.hiStatisticsReady = false;

    const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
    const U = window.RCM;
    const esc = v => (U && U.escapeHtml ? U.escapeHtml(v) : String(v ?? '').replace(/[&<>"'`]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' }[c])));
    const num = v => { const n = typeof v === 'number' ? v : parseFloat(v); return Number.isFinite(n) ? n : 0; };
    const r2 = v => Math.round((num(v) + Number.EPSILON) * 100) / 100;
    const fmt = v => num(v).toLocaleString('en-US', { maximumFractionDigits: 2 });
    const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : 0);
    const $ = id => document.getElementById(id);
    const toast = (m, t) => (window.showToast ? window.showToast(m, t) : console.log(m));
    const hdrs = () => (window.getHeaders ? window.getHeaders() : {});
    const errMsg = e => (U && U.errMsg ? U.errMsg(e) : (e?.response?.data?.message || e?.message || ''));
    const localISO = (d = new Date()) => { const p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };
    const addDays = (iso, n) => { const [y, m, d] = iso.split('-').map(Number); return localISO(new Date(y, m - 1, d + n)); };

    /* ── discount rules (shared with hi-claims.js when loaded) ── */
    const NO_DISC_AR = ['دواء', 'ادوية', 'أدوية', 'أدويه', 'صيدل', 'مستهلك', 'مستلزم'];
    const NO_DISC_EN = /\b(medications?|medicines?|drugs?|pharmacy|consumables?|supplies)\b/i;
    function rules() {
        const r = window.HIClaims && window.HIClaims.rules;
        return {
            pct: r ? r.DISCOUNT_PERCENT : 10,
            discounted: r ? r.isDiscountedService : (n => { const s = String(n || ''); return !(NO_DISC_AR.some(w => s.includes(w)) || NO_DISC_EN.test(s)); })
        };
    }

    /* ══════════════════ PURE AGGREGATION (unit-tested in smoke-test.js) ══════════════════
     * ctx: { purchases, approvals:[], patients:[], claims:[], claimPurchases:[], claimApprovals:[], users:{}, from, to, today,
     *        backlogPurchases:[], backlogApprovals:[], snapshot:{active,expiring30,expired}, rules:{pct,discounted} }          */
    // one-off «صنف آخر» lines carry a real service category (custom_type_id → service_types) and count under it like catalogue items
    const catOf = p => p.custom_type_id ? (p.custom_type?.type_name || 'أخرى') : (p.service_items_backup?.service_types?.type_name || 'أخرى');
    const gross = p => r2(num(p.quantity) * num(p.unit_price));

    // discount is applied per (approval × category) group exactly like the final invoice does
    function groupNet(purchases, R) {
        const groups = new Map();
        purchases.forEach(p => {
            const cat = catOf(p), k = `${p.approval_id}|${cat}`;
            let g = groups.get(k); if (!g) { g = { cat, approval_id: p.approval_id, claim_id: p.claim_id ?? null, gross: 0 }; groups.set(k, g); }
            g.gross = r2(g.gross + gross(p));
        });
        groups.forEach(g => { g.discount = R.discounted(g.cat) ? r2(g.gross * R.pct / 100) : 0; g.net = r2(g.gross - g.discount); });
        return groups;
    }

    function aggregate(ctx) {
        const R = ctx.rules || rules(), today = ctx.today, from = ctx.from, to = ctx.to;
        const apById = new Map((ctx.approvals || []).map(a => [a.id, a]));
        const ptById = new Map((ctx.patients || []).map(p => [p.id, p]));
        const expiredNow = a => !!a && !!a.expiry_date && a.expiry_date < today;

        const all = ctx.purchases || [];
        const refunded = all.filter(p => p.is_refunded === true);
        const live = all.filter(p => p.is_refunded !== true);

        // ---- categories
        const groups = groupNet(live, R);
        const cats = new Map();
        const cat = name => { let c = cats.get(name); if (!c) { c = { name, count: 0, qty: 0, gross: 0, discount: 0, net: 0, claimed: 0, ready: 0, waiting: 0 }; cats.set(name, c); } return c; };
        live.forEach(p => {
            const c = cat(catOf(p)), g = gross(p); c.count++; c.qty += num(p.quantity); c.gross = r2(c.gross + g);
            if (p.claim_id != null) c.claimed = r2(c.claimed + g);
            else if (expiredNow(apById.get(p.approval_id))) c.ready = r2(c.ready + g); else c.waiting = r2(c.waiting + g);
        });
        groups.forEach(g => { const c = cat(g.cat); c.discount = r2(c.discount + g.discount); c.net = r2(c.net + g.net); });

        const totals = { count: live.length, gross: 0, discount: 0, net: 0, claimed: 0, ready: 0, waiting: 0, refundedCount: refunded.length, refundedValue: r2(refunded.reduce((s, p) => s + gross(p), 0)) };
        cats.forEach(c => { ['gross', 'discount', 'net', 'claimed', 'ready', 'waiting'].forEach(k => { totals[k] = r2(totals[k] + c[k]); }); });
        const categories = [...cats.values()].sort((a, b) => b.gross - a.gross).map(c => ({ ...c, share: pct(c.gross, totals.gross) }));

        // ---- approvals
        const aps = ctx.approvals || [];
        const approvals = {
            validDuring: aps.filter(a => a.issue_date <= to && a.expiry_date >= from).length,
            issued: aps.filter(a => a.issue_date >= from && a.issue_date <= to).length,
            expiredIn: aps.filter(a => a.expiry_date >= from && a.expiry_date <= to).length,
            withPurchases: new Set(live.map(p => p.approval_id)).size,
            activeNow: ctx.snapshot?.active ?? null, expiring30: ctx.snapshot?.expiring30 ?? null, expiredAll: ctx.snapshot?.expired ?? null,
        };

        // ---- laws / patients / items
        const laws = new Map(), pats = new Map(), items = new Map();
        const netByApproval = new Map(); groups.forEach(g => netByApproval.set(g.approval_id, r2((netByApproval.get(g.approval_id) || 0) + g.net)));
        live.forEach(p => {
            const ap = apById.get(p.approval_id), pt = ap ? ptById.get(ap.patient_id) : null, g = gross(p);
            const law = ap?.usufruct_law || 'غير محدد';
            let L = laws.get(law); if (!L) { L = { law, patients: new Set(), approvals: new Set(), gross: 0 }; laws.set(law, L); }
            if (ap) { L.patients.add(ap.patient_id); L.approvals.add(ap.id); } L.gross = r2(L.gross + g);
            const pk = ap ? ap.patient_id : 'x';
            let P = pats.get(pk); if (!P) { P = { id: pk, name: pt?.name || 'غير معروف', national_id: pt?.national_id || '', law, approvals: new Set(), count: 0, gross: 0 }; pats.set(pk, P); }
            P.approvals.add(p.approval_id); P.count++; P.gross = r2(P.gross + g);
            const ik = p.custom_item_name || p.service_items_backup?.item_name || 'غير معروف';
            let I = items.get(ik); if (!I) { I = { name: ik, cat: catOf(p), qty: 0, gross: 0, count: 0 }; items.set(ik, I); }
            I.qty += num(p.quantity); I.gross = r2(I.gross + g); I.count++;
        });
        // net per law (sum of approval nets)
        const lawRows = [...laws.values()].map(L => ({ law: L.law, patients: L.patients.size, approvals: L.approvals.size, gross: L.gross, net: r2([...L.approvals].reduce((s, id) => s + (netByApproval.get(id) || 0), 0)) })).sort((a, b) => b.gross - a.gross);
        const topPatients = [...pats.values()].map(P => ({ ...P, approvals: P.approvals.size })).sort((a, b) => b.gross - a.gross).slice(0, 10);
        const topItems = [...items.values()].sort((a, b) => b.gross - a.gross).slice(0, 10);

        // ---- trend
        const days = Math.round((new Date(to) - new Date(from)) / 86400000) + 1, monthly = days > 62, buckets = new Map();
        live.forEach(p => { const d = String(p.service_date || ''); if (!d) return; const k = monthly ? d.slice(0, 7) : d; buckets.set(k, r2((buckets.get(k) || 0) + gross(p))); });
        const trend = [...buckets.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([k, v]) => ({ key: k, gross: v }));

        // ---- claims printed in the period
        const claimNames = new Set(), cp = (ctx.claimPurchases || []).filter(p => p.is_refunded !== true);
        const cpByClaim = new Map(); cp.forEach(p => { (cpByClaim.get(p.claim_id) || cpByClaim.set(p.claim_id, []).get(p.claim_id)).push(p); claimNames.add(catOf(p)); });
        const caByClaim = new Map(); (ctx.claimApprovals || []).forEach(ca => { (caByClaim.get(ca.claim_id) || caByClaim.set(ca.claim_id, []).get(ca.claim_id)).push(ca); });
        const claimCats = [...claimNames].sort((a, b) => a.localeCompare(b, 'ar'));
        const claims = (ctx.claims || []).map(c => {
            const rows = cpByClaim.get(c.id) || [], byCat = {}; claimCats.forEach(n => { byCat[n] = 0; });
            rows.forEach(p => { byCat[catOf(p)] = r2((byCat[catOf(p)] || 0) + gross(p)); });
            const g = groupNet(rows, R); let net = 0; g.forEach(x => { net = r2(net + x.net); });
            const cas = caByClaim.get(c.id) || [];
            return { id: c.id, number: c.claim_number || c.id, generated_at: c.generated_at, status: c.status, by: (ctx.users || {})[c.generated_by] || '', approvals: cas.length || c.total_approvals || 0,
                expiredAtClaim: cas.filter(x => x.approval_status_at_claim === 'expired').length, activeAtClaim: cas.filter(x => x.approval_status_at_claim === 'active').length,
                recordedTotal: num(c.total_value), byCat, gross: r2(Object.values(byCat).reduce((s, v) => s + v, 0)), net };
        }).sort((a, b) => String(b.generated_at).localeCompare(String(a.generated_at)));
        const claimTotals = { byCat: {}, gross: 0, net: 0, count: claims.length, approvals: 0 };
        claimCats.forEach(n => { claimTotals.byCat[n] = r2(claims.reduce((s, c) => s + (c.byCat[n] || 0), 0)); });
        claims.forEach(c => { claimTotals.gross = r2(claimTotals.gross + c.gross); claimTotals.net = r2(claimTotals.net + c.net); claimTotals.approvals += c.approvals; });
        const byStatus = {}; claims.forEach(c => { const s = byStatus[c.status] = byStatus[c.status] || { count: 0, gross: 0 }; s.count++; s.gross = r2(s.gross + c.gross); });

        // ---- all-time backlog
        const bApById = new Map((ctx.backlogApprovals || []).map(a => [a.id, a]));
        let bGross = 0; const bApprovals = new Set(); const bGroups = groupNet((ctx.backlogPurchases || []).filter(p => expiredNow(bApById.get(p.approval_id))), R);
        (ctx.backlogPurchases || []).forEach(p => { if (expiredNow(bApById.get(p.approval_id))) { bGross = r2(bGross + gross(p)); bApprovals.add(p.approval_id); } });
        let bNet = 0; bGroups.forEach(g => { bNet = r2(bNet + g.net); });
        const backlog = { approvals: bApprovals.size, gross: bGross, net: bNet };

        return { totals, categories, approvals, laws: lawRows, topPatients, topItems, trend, monthly, claims, claimCats, claimTotals, claimStatus: byStatus, backlog };
    }

    /* ══════════════════ DATA ══════════════════ */
    async function getAll(url) {
        if (typeof window.fetchAllPages === 'function') return window.fetchAllPages(url, hdrs());
        const out = [];
        for (let from = 0; ; from += 1000) {
            const r = await axios.get(url, { headers: { ...hdrs(), Range: `${from}-${from + 999}`, 'Range-Unit': 'items' } });
            const rows = r.data || []; out.push(...rows); if (rows.length < 1000) break;
        }
        return out;
    }
    async function countOf(query) {
        const r = await axios.get(`${SUPABASE_URL}/rest/v1/approvals?select=id&${query}`, { headers: { ...hdrs(), Prefer: 'count=exact', Range: '0-0', 'Range-Unit': 'items' } });
        const m = /\/(\d+)$/.exec(r.headers?.['content-range'] || ''); return m ? Number(m[1]) : null;
    }
    const fetchIn = (t, c, ids, s) => (U && U.fetchIn ? U.fetchIn(t, c, ids, s) : Promise.resolve([]));
    const PSEL = 'id,quantity,unit_price,service_date,approval_id,claim_id,claim_status,is_refunded,custom_item_name,custom_type_id,custom_type:service_types!custom_type_id(type_name),stay_from,stay_to,service_items_backup(item_name,type_id,service_types(type_name))';

    let _seq = 0, _last = null;
    async function fetchAndAggregate(from, to, seq) {
        const today = localISO(), enc = encodeURIComponent;
        const [purchases, apOverlap, claims, backlogPurchases, active, expiring30, expired] = await Promise.all([
            getAll(`${SUPABASE_URL}/rest/v1/purchases?select=${PSEL}&service_date=gte.${enc(from)}&service_date=lte.${enc(to)}&order=id.asc`),
            getAll(`${SUPABASE_URL}/rest/v1/approvals?select=id,approval_number,issue_date,expiry_date,status,patient_id,usufruct_law&issue_date=lte.${enc(to)}&expiry_date=gte.${enc(from)}&order=id.asc`),
            getAll(`${SUPABASE_URL}/rest/v1/financial_claims?select=*&generated_at=gte.${enc(from)}&generated_at=lt.${enc(addDays(to, 1))}&order=generated_at.desc,id.desc`),
            getAll(`${SUPABASE_URL}/rest/v1/purchases?select=id,quantity,unit_price,approval_id,custom_item_name,custom_type_id,custom_type:service_types!custom_type_id(type_name),service_items_backup(item_name,type_id,service_types(type_name))&claim_id=is.null&is_refunded=not.is.true&order=id.asc`),
            countOf(`status=eq.active&expiry_date=gte.${today}`).catch(() => null),
            countOf(`status=eq.active&expiry_date=gte.${today}&expiry_date=lte.${addDays(today, 30)}`).catch(() => null),
            countOf(`or=(status.eq.expired,expiry_date.lt.${today})`).catch(() => null),
        ]);
        if (seq !== _seq) return null;
        // approvals referenced by purchases / backlog but outside the overlap query
        const have = new Set(apOverlap.map(a => a.id));
        const need = [...new Set([...purchases, ...backlogPurchases].map(p => p.approval_id).filter(id => id != null && !have.has(id)))];
        const extra = await fetchIn('approvals', 'id', need, 'id,approval_number,issue_date,expiry_date,status,patient_id,usufruct_law');
        const approvals = [...apOverlap, ...extra];
        const apIdx = new Map(approvals.map(a => [a.id, a]));
        const pIds = [...new Set(purchases.map(p => apIdx.get(p.approval_id)?.patient_id).filter(Boolean))];
        const [patients, claimPurchases, claimApprovals, users] = await Promise.all([
            fetchIn('patients', 'id', pIds, 'id,name,national_id,insurance_number,usufruct_law'),
            fetchIn('purchases', 'claim_id', claims.map(c => c.id), PSEL),
            fetchIn('claim_approvals', 'claim_id', claims.map(c => c.id), 'claim_id,approval_id,approval_status_at_claim,total_value'),
            Promise.resolve([]),
        ]);
        const uids = [...new Set(claims.map(c => c.generated_by).filter(v => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(v))))];
        const userMap = {}; if (uids.length) { try { const r = await axios.get(`${SUPABASE_URL}/rest/v1/profiles?select=id,full_name&id=in.(${uids.map(enc).join(',')})`, { headers: hdrs() }); (r.data || []).forEach(u => { userMap[u.id] = u.full_name; }); } catch (_) {} }
        if (seq !== _seq) return null;
        const data = aggregate({ purchases, approvals, patients, claims, claimPurchases, claimApprovals, users: userMap, from, to, today, backlogPurchases, backlogApprovals: approvals, snapshot: { active, expiring30, expired }, rules: rules() });
        data.meta = { from, to, today, purchases: purchases.length };
        return data;
    }

    /* ══════════════════ UI ══════════════════ */
    function injectStyles() {
        if ($('hiStatsStyles')) return;
        const st = document.createElement('style'); st.id = 'hiStatsStyles';
        st.textContent = `.hs-card{background:#fff;border:1px solid #e2e8f0;border-radius:16px;padding:16px;box-shadow:0 1px 2px rgba(15,23,42,.04)}
        .hs-kpi{border-radius:14px;padding:14px;border:1px solid #e2e8f0}.hs-kpi .l{font-size:12px;color:#64748b}.hs-kpi .v{font-size:21px;font-weight:800;margin-top:2px}.hs-kpi .s{font-size:11px;color:#94a3b8;margin-top:2px}
        .hs-bar{height:8px;border-radius:99px;background:#e2e8f0;overflow:hidden}.hs-bar>i{display:block;height:100%;background:linear-gradient(90deg,#6366f1,#8b5cf6)}
        .hs-t{width:100%;border-collapse:collapse;font-size:13px}.hs-t th{background:#f8fafc;color:#475569;text-align:right;padding:9px 10px;border-bottom:1px solid #e2e8f0;white-space:nowrap}.hs-t td{padding:9px 10px;border-bottom:1px solid #f1f5f9}
        .hs-t tfoot td{font-weight:800;background:#f8fafc}.hs-h{font-size:15px;font-weight:800;margin-bottom:10px}
        .hs-chip{padding:6px 12px;border-radius:999px;background:#eef2ff;color:#4338ca;font-size:12px;font-weight:700;border:0;cursor:pointer}.hs-chip:hover{background:#e0e7ff}
        .hs-trend{display:flex;align-items:flex-end;gap:3px;height:120px;overflow-x:auto;padding-bottom:4px}.hs-trend>div{flex:1 0 12px;background:#818cf8;border-radius:4px 4px 0 0;min-height:2px}`;
        document.head.appendChild(st);
    }

    function createSection() {
        const main = document.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen');
        if (!main) return false;
        if ($('histatsSection')) return true;
        injectStyles();
        const s = document.createElement('div'); s.id = 'histatsSection'; s.className = 'section hidden'; s.dir = 'rtl';
        s.innerHTML = `
          <div class="hs-card" style="margin-bottom:16px">
            <div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:10px;align-items:center;margin-bottom:12px">
              <div><div style="font-size:22px;font-weight:800">إحصائيات التأمين الصحي</div><div style="font-size:12px;color:#64748b">مشتريات الموافقات والمطالبات خلال الفترة + الوضع الحالي</div></div>
              <button type="button" id="hsExport" class="hs-chip" style="padding:8px 16px">⬇ تصدير Excel</button>
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:12px" id="hsPresets">
              ${[['month', 'هذا الشهر'], ['lastmonth', 'الشهر الماضي'], ['30', 'آخر 30 يوم'], ['quarter', 'هذا الربع'], ['year', 'هذه السنة'], ['all', 'كل الفترة']].map(([k, l]) => `<button type="button" class="hs-chip" data-p="${k}">${l}</button>`).join('')}
            </div>
            <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end">
              <div><label style="display:block;font-size:12px;font-weight:700;color:#475569">من (تاريخ الصرف)</label><input id="hsFrom" type="date" style="padding:8px;border:1px solid #cbd5e1;border-radius:10px"></div>
              <div><label style="display:block;font-size:12px;font-weight:700;color:#475569">إلى</label><input id="hsTo" type="date" style="padding:8px;border:1px solid #cbd5e1;border-radius:10px"></div>
              <button type="button" id="hsGo" style="padding:9px 22px;border-radius:10px;background:#4f46e5;color:#fff;font-weight:800;border:0;cursor:pointer">تحديث</button>
            </div>
          </div>
          <div id="hsBody"><div class="hs-card" style="text-align:center;color:#94a3b8;padding:30px">اختر الفترة ثم اضغط تحديث</div></div>`;
        main.appendChild(s);
        const set = (a, b) => { $('hsFrom').value = a; $('hsTo').value = b; };
        $('hsPresets').addEventListener('click', e => {
            const b = e.target.closest('[data-p]'); if (!b) return; const n = new Date(), y = n.getFullYear(), m = n.getMonth(); const p = b.dataset.p;
            if (p === 'month') set(localISO(new Date(y, m, 1)), localISO(new Date(y, m + 1, 0)));
            else if (p === 'lastmonth') set(localISO(new Date(y, m - 1, 1)), localISO(new Date(y, m, 0)));
            else if (p === '30') set(addDays(localISO(), -29), localISO());
            else if (p === 'quarter') { const q = Math.floor(m / 3) * 3; set(localISO(new Date(y, q, 1)), localISO(new Date(y, q + 3, 0))); }
            else if (p === 'year') set(`${y}-01-01`, `${y}-12-31`);
            else set('2000-01-01', localISO());
            run();
        });
        $('hsGo').onclick = run; $('hsExport').onclick = exportExcel;
        const n = new Date(); set(localISO(new Date(n.getFullYear(), n.getMonth(), 1)), localISO(new Date(n.getFullYear(), n.getMonth() + 1, 0)));
        return true;
    }

    const kpi = (label, val, sub, bg) => `<div class="hs-kpi" style="background:${bg || '#fff'}"><div class="l">${label}</div><div class="v">${val}</div>${sub ? `<div class="s">${sub}</div>` : ''}</div>`;

    function render(d) {
        const body = $('hsBody'); if (!body) return;
        const t = d.totals, a = d.approvals, b = d.backlog;
        const maxTrend = Math.max(1, ...d.trend.map(x => x.gross));
        const statusLbl = { claimed: 'قيد الانتظار', closed: 'مغلقة', modified: 'معدّلة (مرتجع)', rejected: 'مرفوضة' };
        body.innerHTML = `
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:12px;margin-bottom:16px">
          ${kpi('إجمالي المشتريات (قبل الخصم)', fmt(t.gross) + ' ج.م', `${t.count.toLocaleString()} عملية`, '#eef2ff')}
          ${kpi('الصافي بعد الخصم', fmt(t.net) + ' ج.م', `خصم ${fmt(t.discount)} (${pct(t.discount, t.gross)}%)`, '#ecfdf5')}
          ${kpi('تمت المطالبة بها', fmt(t.claimed) + ' ج.م', `${pct(t.claimed, t.gross)}% من الإجمالي`, '#f0f9ff')}
          ${kpi('جاهز للمطالبة (موافقة منتهية)', fmt(t.ready) + ' ج.م', `${pct(t.ready, t.gross)}% — يمكن مطالبته الآن`, '#fef2f2')}
          ${kpi('بانتظار انتهاء الموافقة', fmt(t.waiting) + ' ج.م', `${pct(t.waiting, t.gross)}% — موافقات سارية`, '#fffbeb')}
          ${kpi('مرتجعات الفترة', fmt(t.refundedValue) + ' ج.م', `${t.refundedCount} عملية (غير محسوبة في الإجماليات)`, '#f8fafc')}
        </div>

        <div class="hs-card" style="margin-bottom:16px;background:#fff7ed;border-color:#fed7aa">
          <div class="hs-h">الوضع الحالي (لا يتأثر بالفترة)</div>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:12px">
            ${kpi('متأخرات جاهزة للمطالبة', fmt(b.gross) + ' ج.م', `${b.approvals.toLocaleString()} موافقة منتهية لم تُطالب — صافي ${fmt(b.net)}`, '#fff')}
            ${kpi('موافقات سارية الآن', a.activeNow ?? '—', '', '#fff')}
            ${kpi('تنتهي خلال 30 يومًا', a.expiring30 ?? '—', '', '#fff')}
            ${kpi('موافقات منتهية (الإجمالي)', a.expiredAll ?? '—', '', '#fff')}
          </div>
        </div>

        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:12px;margin-bottom:16px">
          ${kpi('موافقات سارية خلال الفترة', a.validDuring.toLocaleString(), '', '#fff')}
          ${kpi('موافقات صدرت في الفترة', a.issued.toLocaleString(), '', '#fff')}
          ${kpi('موافقات انتهت في الفترة', a.expiredIn.toLocaleString(), '', '#fff')}
          ${kpi('موافقات لها مشتريات', a.withPurchases.toLocaleString(), '', '#fff')}
          ${kpi('مطالبات صدرت في الفترة', d.claimTotals.count.toLocaleString(), `${fmt(d.claimTotals.gross)} قبل الخصم · ${fmt(d.claimTotals.net)} صافي`, '#fff')}
          ${Object.entries(d.claimStatus).map(([k, v]) => kpi(`مطالبات ${statusLbl[k] || esc(k)}`, v.count, fmt(v.gross) + ' ج.م', '#fff')).join('')}
        </div>

        <div class="hs-card" style="margin-bottom:16px"><div class="hs-h">حسب فئة الخدمة</div><div style="overflow:auto"><table class="hs-t">
          <thead><tr><th>الفئة</th><th>العمليات</th><th>الكمية</th><th>الإجمالي</th><th>الخصم</th><th>الصافي</th><th>تمت مطالبتها</th><th>جاهز للمطالبة</th><th>بانتظار الانتهاء</th><th style="min-width:130px">النسبة</th></tr></thead>
          <tbody>${d.categories.map(c => `<tr><td style="font-weight:700">${esc(c.name)}</td><td>${c.count.toLocaleString()}</td><td>${fmt(c.qty)}</td><td>${fmt(c.gross)}</td><td>${fmt(c.discount)}</td><td style="font-weight:700">${fmt(c.net)}</td><td>${fmt(c.claimed)}</td><td style="color:#b91c1c">${fmt(c.ready)}</td><td style="color:#b45309">${fmt(c.waiting)}</td><td><div class="hs-bar"><i style="width:${c.share}%"></i></div><span style="font-size:11px;color:#64748b">${c.share}%</span></td></tr>`).join('') || '<tr><td colspan="10" style="text-align:center;color:#94a3b8;padding:20px">لا توجد مشتريات في هذه الفترة</td></tr>'}</tbody>
          <tfoot><tr><td>الإجمالي</td><td>${t.count.toLocaleString()}</td><td></td><td>${fmt(t.gross)}</td><td>${fmt(t.discount)}</td><td>${fmt(t.net)}</td><td>${fmt(t.claimed)}</td><td>${fmt(t.ready)}</td><td>${fmt(t.waiting)}</td><td></td></tr></tfoot></table></div></div>

        <div class="hs-card" style="margin-bottom:16px"><div class="hs-h">المطالبات التي صدرت في الفترة — القيمة لكل فئة (قبل الخصم)</div><div style="overflow:auto"><table class="hs-t">
          <thead><tr><th>رقم المطالبة</th><th>التاريخ</th><th>الحالة</th><th>موافقات (منتهية/سارية)</th>${d.claimCats.map(n => `<th>${esc(n)}</th>`).join('')}<th>الإجمالي</th><th>الصافي</th></tr></thead>
          <tbody>${d.claims.map(c => `<tr><td style="font-family:monospace">${esc(c.number)}</td><td>${esc(String(c.generated_at || '').slice(0, 10))}</td><td>${esc(statusLbl[c.status] || c.status)}</td><td>${c.approvals} <span style="color:#94a3b8;font-size:11px">(${c.expiredAtClaim}/${c.activeAtClaim})</span></td>${d.claimCats.map(n => `<td>${c.byCat[n] ? fmt(c.byCat[n]) : '—'}</td>`).join('')}<td style="font-weight:700">${fmt(c.gross)}</td><td>${fmt(c.net)}</td></tr>`).join('') || `<tr><td colspan="${6 + d.claimCats.length}" style="text-align:center;color:#94a3b8;padding:20px">لا توجد مطالبات في هذه الفترة</td></tr>`}</tbody>
          <tfoot><tr><td colspan="3">الإجمالي (${d.claimTotals.count})</td><td>${d.claimTotals.approvals}</td>${d.claimCats.map(n => `<td>${fmt(d.claimTotals.byCat[n])}</td>`).join('')}<td>${fmt(d.claimTotals.gross)}</td><td>${fmt(d.claimTotals.net)}</td></tr></tfoot></table></div>
          <div style="font-size:11px;color:#94a3b8;margin-top:6px">القيم من مشتريات كل مطالبة غير المرتجعة؛ قد تختلف عن «قيمة المطالبة» المسجلة إذا حدث مرتجع بعد الإصدار.</div></div>

        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(340px,1fr));gap:16px;margin-bottom:16px">
          <div class="hs-card"><div class="hs-h">حسب قانون الانتفاع</div><div style="overflow:auto"><table class="hs-t"><thead><tr><th>القانون</th><th>مرضى</th><th>موافقات</th><th>الإجمالي</th><th>الصافي</th></tr></thead><tbody>${d.laws.map(l => `<tr><td>${esc(l.law)}</td><td>${l.patients}</td><td>${l.approvals}</td><td>${fmt(l.gross)}</td><td>${fmt(l.net)}</td></tr>`).join('') || '<tr><td colspan="5" style="text-align:center;color:#94a3b8">—</td></tr>'}</tbody></table></div></div>
          <div class="hs-card"><div class="hs-h">أعلى 10 مرضى قيمةً</div><div style="overflow:auto"><table class="hs-t"><thead><tr><th>المريض</th><th>الموافقات</th><th>العمليات</th><th>الإجمالي</th></tr></thead><tbody>${d.topPatients.map(p => `<tr><td><b>${esc(p.name)}</b><div style="font-size:11px;color:#94a3b8" dir="ltr">${esc(p.national_id)}</div></td><td>${p.approvals}</td><td>${p.count}</td><td>${fmt(p.gross)}</td></tr>`).join('') || '<tr><td colspan="4" style="text-align:center;color:#94a3b8">—</td></tr>'}</tbody></table></div></div>
          <div class="hs-card"><div class="hs-h">أعلى 10 أصناف قيمةً</div><div style="overflow:auto"><table class="hs-t"><thead><tr><th>الصنف</th><th>الفئة</th><th>الكمية</th><th>الإجمالي</th></tr></thead><tbody>${d.topItems.map(i => `<tr><td>${esc(i.name)}</td><td style="font-size:11px;color:#64748b">${esc(i.cat)}</td><td>${fmt(i.qty)}</td><td>${fmt(i.gross)}</td></tr>`).join('') || '<tr><td colspan="4" style="text-align:center;color:#94a3b8">—</td></tr>'}</tbody></table></div></div>
        </div>

        <div class="hs-card"><div class="hs-h">اتجاه المشتريات (${d.monthly ? 'شهريًا' : 'يوميًا'})</div>
          <div class="hs-trend">${d.trend.map(x => `<div style="height:${Math.max(2, Math.round((x.gross / maxTrend) * 100))}%" title="${esc(x.key)}: ${fmt(x.gross)} ج.م"></div>`).join('') || '<div style="color:#94a3b8">—</div>'}</div>
          <div style="display:flex;justify-content:space-between;font-size:11px;color:#94a3b8;margin-top:4px"><span>${esc(d.trend[0]?.key || '')}</span><span>الأعلى: ${fmt(maxTrend)} ج.م</span><span>${esc(d.trend[d.trend.length - 1]?.key || '')}</span></div></div>`;
    }

    async function run() {
        const from = $('hsFrom')?.value, to = $('hsTo')?.value, body = $('hsBody');
        if (!from || !to) { toast('اختر الفترة', 'error'); return; }
        if (from > to) { toast('تاريخ البداية بعد تاريخ النهاية', 'error'); return; }
        const seq = ++_seq;
        body.innerHTML = '<div class="hs-card" style="text-align:center;color:#94a3b8;padding:40px">جاري حساب الإحصائيات…</div>';
        try {
            const d = await fetchAndAggregate(from, to, seq);
            if (!d || seq !== _seq) return;
            _last = d; render(d);
        } catch (e) {
            if (seq !== _seq) return;
            console.error('hi-statistics', e);
            body.innerHTML = '<div class="hs-card" style="color:#dc2626;text-align:center;padding:30px">تعذر تحميل الإحصائيات: ' + esc(errMsg(e)) + '</div>';
        }
    }

    function exportExcel() {
        if (!_last) { toast('لا توجد بيانات للتصدير', 'error'); return; }
        if (window.AccessControl && !window.AccessControl.canAccess('histats')) { toast('غير مصرح لك بالتصدير', 'error'); return; }
        if (typeof XLSX === 'undefined') { toast('مكتبة Excel غير محمّلة', 'error'); return; }
        const d = _last, safe = v => (typeof v === 'string' && /^[=+\-@\t\r]/.test(v)) ? "'" + v : v, wb = XLSX.utils.book_new();
        const sheet = (name, rows) => XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows.length ? rows : [{}]), name);
        sheet('Summary', [
            { البند: 'من', القيمة: d.meta.from }, { البند: 'إلى', القيمة: d.meta.to },
            { البند: 'عدد العمليات', القيمة: d.totals.count }, { البند: 'الإجمالي قبل الخصم', القيمة: d.totals.gross }, { البند: 'الخصم', القيمة: d.totals.discount }, { البند: 'الصافي', القيمة: d.totals.net },
            { البند: 'تمت المطالبة', القيمة: d.totals.claimed }, { البند: 'جاهز للمطالبة', القيمة: d.totals.ready }, { البند: 'بانتظار انتهاء الموافقة', القيمة: d.totals.waiting },
            { البند: 'مرتجعات', القيمة: d.totals.refundedValue }, { البند: 'متأخرات جاهزة للمطالبة (كل الفترات)', القيمة: d.backlog.gross },
            { البند: 'موافقات سارية خلال الفترة', القيمة: d.approvals.validDuring }, { البند: 'موافقات صدرت', القيمة: d.approvals.issued }, { البند: 'موافقات انتهت', القيمة: d.approvals.expiredIn }]);
        sheet('Categories', d.categories.map(c => ({ الفئة: safe(c.name), العمليات: c.count, الكمية: c.qty, الإجمالي: c.gross, الخصم: c.discount, الصافي: c.net, 'تمت مطالبتها': c.claimed, 'جاهز للمطالبة': c.ready, 'بانتظار الانتهاء': c.waiting, 'النسبة %': c.share })));
        sheet('Laws', d.laws.map(l => ({ القانون: safe(l.law), مرضى: l.patients, موافقات: l.approvals, الإجمالي: l.gross, الصافي: l.net })));
        sheet('Patients', d.topPatients.map(p => ({ المريض: safe(p.name), 'الرقم القومي': safe(p.national_id), موافقات: p.approvals, عمليات: p.count, الإجمالي: p.gross })));
        sheet('Items', d.topItems.map(i => ({ الصنف: safe(i.name), الفئة: safe(i.cat), الكمية: i.qty, الإجمالي: i.gross })));
        sheet('Claims', d.claims.map(c => { const o = { 'رقم المطالبة': safe(String(c.number)), التاريخ: String(c.generated_at || '').slice(0, 10), الحالة: c.status, موافقات: c.approvals }; d.claimCats.forEach(n => { o[safe(n)] = c.byCat[n] || 0; }); o['الإجمالي'] = c.gross; o['الصافي'] = c.net; return o; }));
        XLSX.writeFile(wb, `hi_statistics_${d.meta.from}_${d.meta.to}.xlsx`);
    }

    function loadHiStats() { if (!$('histatsSection')) createSection(); if (!_last) run(); }

    window.loadHiStats = loadHiStats;
    window.HIStatistics = { aggregate, groupNet, run };

    function init() {
        try { createSection(); window.hiStatisticsReady = true; console.log('✅ HI Statistics module ready'); }
        catch (e) { console.error('❌ HI Statistics failed', e); window.hiStatisticsReady = false; }
    }
    if (typeof document !== 'undefined' && document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
