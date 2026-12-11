/**
 * Treasury ⇄ Revenue Matching — audit module (v1)
 *
 * Implements the final matching rules from Treasury_Revenue_Matching_Logic.md:
 *   · Revenue side  : DIRECT rows only (Main = Sub). Cross-department copies are never a match target.
 *   · Treasury side : voided receipts (status closed / مغلق) are dropped and reported separately.
 *   · Receipt groups (by procedure):
 *       B  deposit / settlement  (دفعة تحت الحساب, تسوية الحساب, حجز بالداخل) → never matched, patient ledger only
 *       C  direct add-on         (فتح ملف, مرافق, غيار, طباعة افلام, دخول معمل بزل)         → never matched, added to revenue as-is
 *       D  co-payment            (نسبة تحمل)                                  → linked to the patient's same-day service
 *       E  service receipt       (everything else)                            → exact match
 *   · Exact match = same day + same patient + exact amount, strictly one receipt ↔ one revenue row.
 *       pass 1 by patient id, pass 2 by patient name (whitespace-free). Receipts processed in receipt-number order.
 *   · Leftovers are diagnosed (amount differs / date mismatch / no revenue record) but still count as "to add".
 *
 * Manual work: every receipt can be linked to revenue rows by hand, marked settled (nothing to add), confirmed as
 * add-on, or moved to another group. Decisions are stored in public.treasury_match_decisions (treasury_match_decisions.sql)
 * and the totals are recomputed instantly. Other modules (e.g. the dashboard treasury view) read the final numbers via:
 *       window.TreasuryMatching.load(from, to)  -> Promise<summary>
 *       window.TreasuryMatching.getSummary()    -> last summary (or null)
 *   and listen to the 'treasury-matching-updated' window event (detail = summary).
 */
(function () {
    'use strict';

    const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
    const CASH_CAT_ID = 2;
    const PLACEHOLDER_AMOUNT = 1.0;

    /* ── helpers ─────────────────────────────────────────────────────────── */
    const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const r2 = n => Math.round((Number(n) || 0) * 100) / 100;
    const fmt = n => (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const fmt0 = n => Math.round(Number(n) || 0).toLocaleString('en-US');
    const iso = d => { const y = d.getFullYear(), m = String(d.getMonth() + 1).padStart(2, '0'), dd = String(d.getDate()).padStart(2, '0'); return `${y}-${m}-${dd}`; };
    const addDays = (s, n) => { const d = new Date(s + 'T00:00:00'); d.setDate(d.getDate() + n); return iso(d); };
    const dayDiff = (a, b) => Math.round((new Date(a + 'T00:00:00') - new Date(b + 'T00:00:00')) / 86400000);
    function normAr(s) {
        return String(s ?? '').replace(/[\u064B-\u065F\u0670]/g, '')
            .replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/\s+/g, ' ').trim().toLowerCase();
    }
    const nameKey = s => String(s ?? '').replace(/\s+/g, '').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').toLowerCase();
    const headers = () => (window.getHeaders ? window.getHeaders() : {});
    async function fetchAll(url) {
        if (typeof window.fetchAllPages === 'function') return window.fetchAllPages(url, headers(), 1000);
        let off = 0, all = [];
        for (;;) {
            const r = await axios.get(`${url}&limit=1000&offset=${off}`, { headers: headers() });
            const rows = r.data || [];
            all = all.concat(rows);
            if (rows.length < 1000) break;
            off += 1000;
        }
        return all;
    }
    const pick = (row, cands) => { for (const c of cands) if (row && row[c] !== undefined && row[c] !== null && row[c] !== '') return row[c]; return null; };
    const hasCol = (rows, cands) => rows.length ? cands.find(c => c in rows[0]) || null : null;

    /* ── receipt groups ──────────────────────────────────────────────────── */
    const B_PROCS = ['دفعه تحت الحساب', 'تسويه الحساب', 'حجز بالداخل'].map(normAr);
    const C_PROCS = ['فتح ملف', 'مرافق', 'غيار', 'طباعه افلام', 'دخول معمل بزل'].map(normAr);
    const D_PROCS = ['نسبه تحمل'].map(normAr);
    function groupOf(proc) {
        const p = normAr(proc);
        if (B_PROCS.includes(p)) return 'B';
        if (C_PROCS.includes(p)) return 'C';
        if (D_PROCS.includes(p)) return 'D';
        if (p === normAr('استرداد')) return 'R';
        return 'E';
    }
    const GROUP_LABEL = { B: 'B · Deposit / settlement', C: 'C · Direct add-on', D: 'D · Co-payment', E: 'E · Service receipt', R: 'R · Refund (استرداد)' };
    const VOID_STATUS = ['closed', 'مغلق'];
    const EDIT_STATUS = ['معدل', 'معدّل', 'edited', 'modified'];

    /* ── state ───────────────────────────────────────────────────────────── */
    const st = {
        from: null, to: null, loading: false, error: null, warn: [],
        tab: 'overview', search: '', fCat: '', fProc: '', sort: {}, page: 0, pageSize: 100,
        treasury: [], revenue: [], patients: {}, cats: {}, depts: {}, decisions: {}, decisionsOk: true,
        cols: {}, result: null, summary: null, modal: null,
    };

    /* ── data loading ────────────────────────────────────────────────────── */
    async function loadData(from, to) {
        const lo = addDays(from, -7), hi = addDays(to, 7);
        const base = SUPABASE_URL + '/rest/v1/';
        const [tre, rev, cats, depts] = await Promise.all([
            fetchAll(`${base}treasury_payins?select=*&revenue_date=gte.${from}&revenue_date=lte.${to}&order=revenue_date.asc`),
            fetchAll(`${base}revenue_entries?select=id,department_id,sub_department_id,total_value,patient_id,revenue_date,is_refunded,financial_category_id,service_type,economy_actual_department_id&revenue_date=gte.${lo}&revenue_date=lte.${hi}&order=revenue_date.asc`),
            fetchAll(`${base}financial_categories?select=id,category_name&order=id.asc`).catch(() => []),
            fetchAll(`${base}departments?select=id,name_ar&order=id.asc`).catch(() => []),
        ]);
        st.treasury = tre; st.revenue = rev;
        st.cats = {}; cats.forEach(c => { st.cats[Number(c.id)] = String(c.category_name || '').replace(/^["'\s]+|["'\s]+$/g, '').trim(); });
        st.depts = {}; depts.forEach(d => { st.depts[Number(d.id)] = d.name_ar; });
        st.warn = [];

        // column auto-detection (treasury_payins schema is not fixed in code)
        // exact treasury_payins columns (verified against the live schema)
        st.cols = { amount: 'amount', proc: 'procedure_type', no: 'payin_number', cashier: 'created_by_name', dept: 'main_department_name', status: 'status', notes: 'notes' };

        // patients (name + national id) for every patient id that appears on either side
        const ids = new Set();
        tre.forEach(r => r.patient_id && ids.add(String(r.patient_id)));
        rev.forEach(r => r.patient_id && ids.add(String(r.patient_id)));
        const list = [...ids]; st.patients = {};
        const chunks = []; for (let i = 0; i < list.length; i += 100) chunks.push(list.slice(i, i + 100));
        for (let i = 0; i < chunks.length; i += 6) {
            await Promise.all(chunks.slice(i, i + 6).map(async ch => {
                try {
                    const r = await axios.get(`${base}patients?select=*&id=in.(${ch.join(',')})`, { headers: headers() });
                    (r.data || []).forEach(p => {
                        st.patients[String(p.id)] = { name: p.name || '', nid: String(p.national_id ?? '') };
                    });
                } catch (e) { console.warn('[treasury-matching] patients lookup failed', e); }
            }));
        }
        await loadDecisions();
    }

    async function loadDecisions() {
        try {
            const rows = await fetchAll(`${SUPABASE_URL}/rest/v1/treasury_match_decisions?select=*`);
            st.decisions = {}; rows.forEach(d => { st.decisions[d.receipt_key] = d; });
            st.decisionsOk = true;
        } catch (e) {
            st.decisions = {}; st.decisionsOk = false;
            st.warn.push('Table treasury_match_decisions not found — run treasury_match_decisions.sql in Supabase to enable manual actions. Matching itself still works.');
        }
    }

    /* ── matching engine ─────────────────────────────────────────────────── */
    const pName = pid => (st.patients[String(pid)] || {}).name || '';
    const pNid = pid => (st.patients[String(pid)] || {}).nid || '';
    const catLabel = id => id ? (st.cats[Number(id)] || ('#' + id)) : '—';
    const deptLabel = id => id ? (st.depts[Number(id)] || ('#' + id)) : '—';

    function compute() {
        const C = st.cols;
        const decisions = st.decisions;
        const inRange = d => d >= st.from && d <= st.to;

        // revenue: DIRECT, not refunded (cross-dept copies never a target)
        const rev = st.revenue.filter(e => {
            const direct = !e.sub_department_id || e.department_id === e.sub_department_id;
            return direct && e.is_refunded !== true;
        }).map(e => ({
            id: String(e.id), date: e.revenue_date, pid: e.patient_id ? String(e.patient_id) : '',
            amt: r2(e.total_value), catId: e.financial_category_id, dept: e.sub_department_id || e.department_id,
            svc: e.service_type || '', name: pName(e.patient_id), used: null,
        }));
        const revById = {}; rev.forEach(r => { revById[r.id] = r; });
        const byIdKey = new Map(), byNameKey = new Map(), byPat = new Map();
        const push = (m, k, v) => { if (!m.has(k)) m.set(k, []); m.get(k).push(v); };
        rev.forEach(r => {
            if (r.pid) push(byIdKey, `${r.date}|${r.pid}|${r.amt}`, r);
            if (r.name) push(byNameKey, `${r.date}|${nameKey(r.name)}|${r.amt}`, r);
            if (r.pid) push(byPat, r.pid, r);
        });

        // treasury receipts
        const rows = st.treasury.map((t, i) => {
            const pid = t.patient_id ? String(t.patient_id) : '';
            const procRaw = C.proc ? String(t[C.proc] ?? '').trim() : '';
            const status = C.status ? String(t[C.status] ?? '').trim() : '';
            const dateVal = String(pick(t, ['revenue_date', 'payin_date', 'date', 'created_at']) || '').slice(0, 10);
            const noRaw = C.no ? t[C.no] : t.id;
            const deptRaw = C.dept ? t[C.dept] : null;
            return {
                key: String(t.id), no: noRaw, noNum: Number(noRaw) || i, date: dateVal, pid,
                name: pName(pid) || String(t.patient_name || ''), nid: pNid(pid) || String(t.patient_national_id || ''),
                recName: String(t.patient_name || ''), relatedPayin: t.related_payin_id,
                proc: procRaw, amount: r2(t[C.amount]), status,
                catId: t.financial_category_id, cat: catLabel(t.financial_category_id) !== ('#' + t.financial_category_id) ? catLabel(t.financial_category_id) : String(t.financial_category_name || '').trim(),
                dept: String(deptRaw || ''), cashier: t[C.cashier] ?? '',
                notes: t[C.notes] ?? '',
                group: null, outcome: null, reason: '', revs: [], addOn: 0, flags: [], decision: decisions[String(t.id)] || null,
            };
        });

        const live = [];
        rows.forEach(r => {
            if (VOID_STATUS.includes(r.status.toLowerCase()) || VOID_STATUS.includes(r.status)) { r.group = '—'; r.outcome = 'voided'; r.reason = 'Receipt voided (status closed)'; return; }
            r.group = groupOf(r.proc);
            if (r.decision && r.decision.action === 'reclass' && r.decision.group_override) r.group = r.decision.group_override;
            live.push(r);
        });

        // 1) manual links first
        live.forEach(r => {
            const d = r.decision;
            if (!d) return;
            if (d.action === 'link') {
                const linked = (d.revenue_entry_ids || []).map(id => revById[String(id)]).filter(Boolean);
                linked.forEach(x => { x.used = r.key; });
                r.revs = linked; r.outcome = 'matched_manual';
                const sum = r2(linked.reduce((s, x) => s + x.amt, 0));
                r.reason = `Manually linked to ${linked.length || (d.revenue_entry_ids || []).length} revenue row(s), total ${fmt(sum)}` + (sum !== r.amount ? ` (receipt ${fmt(r.amount)}, diff ${fmt(r.amount - sum)})` : '') + (d.note ? ' — ' + d.note : '');
            } else if (d.action === 'settled') {
                r.outcome = 'settled'; r.reason = 'Reviewed — nothing to add' + (d.note ? ': ' + d.note : '');
            } else if (d.action === 'addon') {
                r.outcome = 'forced_addon'; r.addOn = r.amount; r.reason = 'Reviewed — confirmed as add-on' + (d.note ? ': ' + d.note : '');
            }
        });

        // 2) groups B and C (never matched)
        live.forEach(r => {
            if (r.outcome) return;
            if (r.group === 'B') { r.outcome = 'deposit'; r.reason = 'Deposit / settlement — held in patient ledger, not matched'; }
            else if (r.group === 'C') { r.outcome = 'addon_direct'; r.addOn = r.amount; r.reason = 'Direct add-on service — added to revenue as-is'; }
            else if (r.group === 'R') { r.outcome = 'refund'; r.reason = 'Refund receipt' + (r.relatedPayin ? ` of receipt #${r.relatedPayin}` : '') + ' — not matched; review manually'; }
        });

        // 3) group E exact matching, receipt-number order
        const E = live.filter(r => !r.outcome && r.group === 'E').sort((a, b) => a.noNum - b.noNum);
        const takeFirst = arr => (arr || []).find(x => !x.used);
        E.forEach(r => {
            let hit = r.pid ? takeFirst(byIdKey.get(`${r.date}|${r.pid}|${r.amount}`)) : null;
            let how = 'matched_id';
            if (!hit && r.name) { hit = takeFirst(byNameKey.get(`${r.date}|${nameKey(r.name)}|${r.amount}`)); how = 'matched_name'; }
            if (hit) {
                hit.used = r.key; r.revs = [hit]; r.outcome = how;
                r.reason = how === 'matched_id' ? 'Exact: same day + patient + amount' : 'Exact by patient name (ID differs / missing)';
            }
        });

        // 3b) aggregate tier: one receipt = SUM of several still-unused same-day rows of the same patient (by ID)
        const findSubset = (cands, target) => {
            const n = cands.length;
            if (n < 2 || n > 14) return null;
            const tgt = Math.round(target * 100);
            const vals = cands.map(x => Math.round(x.amt * 100));
            let found = null;
            const dfs = (i, left, picked) => {
                if (found) return;
                if (left === 0 && picked.length >= 2) { found = picked.slice(); return; }
                if (i >= n || left < 0 || picked.length >= 8) return;
                picked.push(i); dfs(i + 1, left - vals[i], picked); picked.pop();
                dfs(i + 1, left, picked);
            };
            dfs(0, tgt, []);
            return found ? found.map(i => cands[i]) : null;
        };
        E.forEach(r => {
            if (r.outcome || !r.pid || r.amount <= 0) return;
            const cands = (byPat.get(r.pid) || []).filter(x => x.date === r.date && !x.used && x.amt > 0);
            const hit = findSubset(cands, r.amount);
            if (hit) {
                hit.forEach(x => { x.used = r.key; });
                r.revs = hit; r.outcome = 'matched_aggregate';
                r.reason = `Aggregate: receipt equals the sum of ${hit.length} same-day revenue rows of this patient`;
            }
        });

        // 4) diagnose leftovers (they still count as "to add")
        const sameDayRows = r => (byPat.get(r.pid) || []).filter(x => x.date === r.date);
        const diagnose = r => {
            const mine = r.pid ? (byPat.get(r.pid) || []) : (r.name ? rev.filter(x => x.name && nameKey(x.name) === nameKey(r.name)) : []);
            const sd = mine.filter(x => x.date === r.date);
            r.addOn = r.amount;
            if (sd.length) {
                const billed = r2(sd.reduce((s, x) => s + x.amt, 0));
                r.revs = sd; r.outcome = 'unmatched_amount';
                const econ = r.catId === CASH_CAT_ID;
                let v;
                if (!sd.some(x => x.catId === r.catId)) v = 'Category differs from that day\'s revenue';
                else if (econ) v = r.amount < billed ? 'Partial payment / deposit against economy revenue' : 'Cash exceeds economy revenue — verify';
                else v = r.amount <= billed ? `Plausible co-pay (${billed ? (r.amount / billed * 100).toFixed(0) : 0}% of billed)` : 'Cash exceeds billed value — verify';
                r.reason = `Same patient + day in revenue (billed ${fmt(billed)}), amount differs · ${v}`;
                return;
            }
            if (mine.length) {
                const near = mine.reduce((b, x) => (!b || Math.abs(dayDiff(x.date, r.date)) < Math.abs(dayDiff(b.date, r.date)) ? x : b), null);
                const lag = dayDiff(near.date, r.date);
                r.revs = mine.filter(x => x.date === near.date); r.outcome = 'unmatched_date';
                r.reason = `Patient has revenue only on other dates — nearest ${near.date} (${lag > 0 ? '+' : ''}${lag} d)` + (Math.abs(lag) <= 3 ? ' · possible date mismatch' : '');
                return;
            }
            r.outcome = 'unmatched_none'; r.reason = 'No revenue entry for this patient in the loaded window';
        };
        E.forEach(r => { if (!r.outcome) diagnose(r); });

        // 5) group D co-payments
        live.filter(r => !r.outcome && r.group === 'D').forEach(r => {
            const sd = r.pid ? sameDayRows(r) : [];
            if (sd.length) {
                const billed = r2(sd.reduce((s, x) => s + x.amt, 0));
                r.revs = sd; r.outcome = 'copay_linked';
                r.reason = `Co-payment linked to same-day service (billed ${fmt(billed)}): ${billed ? (r.amount / billed * 100).toFixed(0) : 0}%` + (r.amount > billed ? ' · exceeds billed value — verify' : '');
            } else { r.outcome = 'copay_unlinked'; r.addOn = r.amount; r.reason = 'Co-payment with no revenue for the patient that day — added'; }
        });

        // 6) data-quality flags
        const dupCount = new Map();
        live.forEach(r => { const k = `${r.date}|${r.pid || nameKey(r.name)}|${normAr(r.proc)}|${r.amount}`; dupCount.set(k, (dupCount.get(k) || 0) + 1); r._dk = k; });
        live.forEach(r => {
            if (dupCount.get(r._dk) > 1) r.flags.push('Possible duplicate');
            if (r.amount <= PLACEHOLDER_AMOUNT) r.flags.push('Placeholder amount');
            if (EDIT_STATUS.includes(r.status)) r.flags.push('Receipt edited');
            if (r.nid && !/^\d{14}$/.test(r.nid)) r.flags.push('ID not 14 digits');
            if (!r.pid) r.flags.push('No patient linked');
        });

        // 7) reverse direction: economy revenue with no receipt
        const receiptDays = new Set(live.map(r => `${r.date}|${r.pid}`));
        const depositors = new Set(live.filter(r => r.group === 'B').map(r => r.pid));
        const receiptPats = new Set(live.map(r => r.pid));
        const revOnly = rev.filter(x => inRange(x.date) && x.catId === CASH_CAT_ID && !x.used).map(x => {
            let kind = 'No receipt at all';
            if (receiptDays.has(`${x.date}|${x.pid}`)) kind = 'Same-day receipt exists, other amount';
            else if (depositors.has(x.pid)) kind = 'Patient has deposits (covered by ledger?)';
            else if (receiptPats.has(x.pid)) kind = 'Patient paid on other days';
            return { ...x, kind, dname: deptLabel(x.dept), cat: catLabel(x.catId) };
        });

        // 8) deposit ledger (economy cash − economy services) per depositing patient
        const ledger = [];
        const ledgerPats = new Set([...depositors].filter(Boolean));
        ledgerPats.forEach(pid => {
            const cash = r2(live.filter(r => r.pid === pid && (r.group === 'B' || r.catId === CASH_CAT_ID)).reduce((s, r) => s + r.amount, 0));
            const dep = r2(live.filter(r => r.pid === pid && r.group === 'B').reduce((s, r) => s + r.amount, 0));
            const svc = r2(rev.filter(x => x.pid === pid && x.catId === CASH_CAT_ID && inRange(x.date)).reduce((s, x) => s + x.amt, 0));
            ledger.push({ pid, name: pName(pid), nid: pNid(pid), deposits: dep, cash, services: svc, balance: r2(cash - svc) });
        });

        // summary
        const sum = (arr, f) => r2(arr.reduce((s, r) => s + f(r), 0));
        const cnt = (o) => rows.filter(r => r.outcome === o);
        const S = {
            from: st.from, to: st.to, generatedAt: new Date().toISOString(),
            receipts: { count: rows.length, amount: sum(rows, r => r.amount) },
            voided: { count: cnt('voided').length, amount: sum(cnt('voided'), r => r.amount) },
            groups: {},
            matched: {
                byId: { count: cnt('matched_id').length, amount: sum(cnt('matched_id'), r => r.amount) },
                byName: { count: cnt('matched_name').length, amount: sum(cnt('matched_name'), r => r.amount) },
                aggregate: { count: cnt('matched_aggregate').length, amount: sum(cnt('matched_aggregate'), r => r.amount) },
                manual: { count: cnt('matched_manual').length, amount: sum(cnt('matched_manual'), r => r.amount) },
            },
            refunds: { count: cnt('refund').length, amount: sum(cnt('refund'), r => r.amount) },
            unmatched: {
                amountDiffers: { count: cnt('unmatched_amount').length, amount: sum(cnt('unmatched_amount'), r => r.amount) },
                dateMismatch: { count: cnt('unmatched_date').length, amount: sum(cnt('unmatched_date'), r => r.amount) },
                noRevenue: { count: cnt('unmatched_none').length, amount: sum(cnt('unmatched_none'), r => r.amount) },
            },
            settled: { count: cnt('settled').length, amount: sum(cnt('settled'), r => r.amount) },
            deposits: { count: cnt('deposit').length, amount: sum(cnt('deposit'), r => r.amount) },
            addOn: {}, flagged: live.filter(r => r.flags.length).length,
            pendingReview: live.filter(r => ['unmatched_amount', 'unmatched_date', 'unmatched_none', 'copay_unlinked'].includes(r.outcome) && !r.decision).length,
            revenueOnlyEconomy: { count: revOnly.length, amount: sum(revOnly, r => r.amt) },
        };
        ['B', 'C', 'D', 'E', 'R'].forEach(g => { const a = live.filter(r => r.group === g); S.groups[g] = { count: a.length, amount: sum(a, r => r.amount) }; });
        const mt = ['byId', 'byName', 'aggregate', 'manual'].map(k => S.matched[k]);
        S.matchedTotal = { count: mt.reduce((s, x) => s + x.count, 0), amount: r2(mt.reduce((s, x) => s + x.amount, 0)) };
        S.reviewed = { count: live.filter(r => r.decision).length };
        const byCat = {};
        live.filter(r => r.addOn > 0).forEach(r => { const k = r.cat || '—'; byCat[k] = byCat[k] || { name: k, count: 0, amount: 0 }; byCat[k].count++; byCat[k].amount = r2(byCat[k].amount + r.addOn); });
        S.addOnByCategory = Object.values(byCat).sort((a, b) => b.amount - a.amount);
        const addRows = live.filter(r => r.addOn > 0);
        S.addOn = {
            total: sum(addRows, r => r.addOn),
            directAddOn: sum(live.filter(r => r.outcome === 'addon_direct'), r => r.addOn),
            unmatchedServices: sum(live.filter(r => ['unmatched_amount', 'unmatched_date', 'unmatched_none'].includes(r.outcome)), r => r.addOn),
            copayUnlinked: sum(live.filter(r => r.outcome === 'copay_unlinked'), r => r.addOn),
            confirmedManual: sum(live.filter(r => r.outcome === 'forced_addon'), r => r.addOn),
            heldDeposits: S.deposits.amount,
        };
        return { rows, live, rev, revOnly, ledger, summary: S };
    }

    function recompute() {
        st.result = compute();
        st.summary = st.result.summary;
        try { window.dispatchEvent(new CustomEvent('treasury-matching-updated', { detail: st.summary })); } catch (_) {}
    }

    /* ── tabs ────────────────────────────────────────────────────────────── */
    const OUT_BADGE = {
        matched_id: ['Matched · ID', 'bg-emerald-100 text-emerald-700'], matched_name: ['Matched · name', 'bg-teal-100 text-teal-700'],
        matched_manual: ['Matched · manual', 'bg-indigo-100 text-indigo-700'], unmatched_amount: ['Amount differs', 'bg-amber-100 text-amber-700'],
        unmatched_date: ['Date mismatch', 'bg-orange-100 text-orange-700'], unmatched_none: ['No revenue', 'bg-rose-100 text-rose-700'],
        deposit: ['Deposit', 'bg-sky-100 text-sky-700'], addon_direct: ['Direct add-on', 'bg-violet-100 text-violet-700'],
        copay_linked: ['Co-pay linked', 'bg-lime-100 text-lime-700'], copay_unlinked: ['Co-pay unlinked', 'bg-rose-100 text-rose-700'],
        settled: ['Settled (manual)', 'bg-gray-200 text-gray-700'], forced_addon: ['Add-on (manual)', 'bg-fuchsia-100 text-fuchsia-700'],
        voided: ['Voided', 'bg-gray-100 text-gray-500'],
        matched_aggregate: ['Matched · aggregate', 'bg-cyan-100 text-cyan-700'], refund: ['Refund', 'bg-stone-200 text-stone-700'],
    };
    const TABS = [
        { k: 'overview', label: 'Overview' },
        { k: 'pending', label: 'Needs review', f: r => ['unmatched_amount', 'unmatched_date', 'unmatched_none', 'copay_unlinked'].includes(r.outcome) && !r.decision, tone: 'rose' },
        { k: 'u_amount', label: 'Unmatched · amount differs', f: r => r.outcome === 'unmatched_amount' },
        { k: 'u_date', label: 'Unmatched · date mismatch', f: r => r.outcome === 'unmatched_date' },
        { k: 'u_none', label: 'Unmatched · no revenue', f: r => r.outcome === 'unmatched_none' },
        { k: 'm_id', label: 'Matched · by ID', f: r => r.outcome === 'matched_id' },
        { k: 'm_name', label: 'Matched · by name', f: r => r.outcome === 'matched_name' },
        { k: 'm_agg', label: 'Matched · aggregate (sum)', f: r => r.outcome === 'matched_aggregate' },
        { k: 'm_manual', label: 'Matched · manual', f: r => r.outcome === 'matched_manual' },
        { k: 'refunds', label: 'Refunds', f: r => r.group === 'R' },
        { k: 'copay', label: 'Co-payments (D)', f: r => r.group === 'D' },
        { k: 'addons', label: 'Direct add-ons (C)', f: r => r.group === 'C' },
        { k: 'deposits', label: 'Deposits (B)', f: r => r.group === 'B' },
        { k: 'ledger', label: 'Deposit ledger' },
        { k: 'revonly', label: 'Economy revenue w/o receipt' },
        { k: 'reviewed', label: 'Reviewed manually', f: r => !!r.decision },
        { k: 'quality', label: 'Data quality', f: r => r.flags.length > 0 },
        { k: 'voided', label: 'Voided', f: r => r.outcome === 'voided' },
    ];

    const RCOLS = [
        { k: 'no', label: 'Receipt #', get: r => r.no, sv: r => r.noNum, num: true },
        { k: 'date', label: 'Date', get: r => r.date },
        { k: 'name', label: 'Patient', get: r => r.name || '—' },
        { k: 'nid', label: 'National ID', get: r => r.nid || '—' },
        { k: 'proc', label: 'Procedure', get: r => r.proc || '—' },
        { k: 'cat', label: 'Category', get: r => r.cat },
        { k: 'amount', label: 'Amount', get: r => fmt(r.amount), sv: r => r.amount, num: true },
        { k: 'outcome', label: 'Outcome', get: r => { const b = OUT_BADGE[r.outcome] || [r.outcome, '']; return `<span class="px-2 py-0.5 rounded-full text-[11px] font-medium ${b[1]}">${b[0]}</span>`; }, sv: r => r.outcome, html: true },
        { k: 'addOn', label: 'To add', get: r => r.addOn ? fmt(r.addOn) : '—', sv: r => r.addOn, num: true },
        { k: 'rev', label: 'Revenue rows', get: r => r.revs.length ? r.revs.slice(0, 3).map(x => `${x.date} · ${esc(deptLabel(x.dept))} · ${fmt(x.amt)}`).join('<br>') + (r.revs.length > 3 ? `<br>+${r.revs.length - 3} more` : '') : '—', sv: r => r.revs.length, html: true },
        { k: 'reason', label: 'Why', get: r => esc(r.reason) + (r.flags.length ? `<div class="text-[10px] text-rose-600 mt-0.5">⚑ ${esc(r.flags.join(' · '))}</div>` : ''), html: true },
        { k: 'act', label: '', get: r => r.outcome === 'voided' ? '' : `<button onclick="window._tm.openAction('${esc(r.key)}')" class="px-2 py-1 text-xs rounded bg-indigo-600 text-white hover:bg-indigo-700">${r.decision ? 'Edit' : 'Inspect'}</button>`, html: true, nosort: true },
    ];

    /* ── generic table ───────────────────────────────────────────────────── */
    function sortedFiltered(rows, cols, tab) {
        let out = rows;
        if (st.fCat) out = out.filter(r => (r.cat || r.catName) === st.fCat);
        if (st.fProc) out = out.filter(r => (r.proc || '') === st.fProc);
        const q = st.search.trim().toLowerCase();
        if (q) out = out.filter(r => cols.some(c => !c.nosort && String(c.html ? '' : c.get(r)).toLowerCase().includes(q)) || String(r.reason || '').toLowerCase().includes(q) || String(r.nid || '').includes(q) || String(r.name || '').toLowerCase().includes(q));
        const s = st.sort[tab];
        if (s) {
            const c = cols.find(x => x.k === s.col);
            if (c) out = [...out].sort((a, b) => {
                const va = c.sv ? c.sv(a) : c.get(a), vb = c.sv ? c.sv(b) : c.get(b);
                const cmp = (typeof va === 'number' && typeof vb === 'number') ? va - vb : String(va).localeCompare(String(vb), 'ar');
                return s.dir === 'asc' ? cmp : -cmp;
            });
        }
        return out;
    }
    function tableHtml(rows, cols, tab) {
        const total = rows.length, pages = Math.max(1, Math.ceil(total / st.pageSize));
        if (st.page >= pages) st.page = pages - 1;
        const slice = rows.slice(st.page * st.pageSize, (st.page + 1) * st.pageSize);
        const s = st.sort[tab] || {};
        const head = cols.map(c => `<th class="py-2 px-3 font-semibold text-gray-600 text-xs ${c.num ? 'text-right' : 'text-left'} ${c.nosort ? '' : 'cursor-pointer hover:text-indigo-600'} whitespace-nowrap" ${c.nosort ? '' : `onclick="window._tm.sort('${tab}','${c.k}')"`}>${c.label}${s.col === c.k ? (s.dir === 'asc' ? ' ▲' : ' ▼') : ''}</th>`).join('');
        const body = slice.map((r, i) => `<tr class="${i % 2 ? 'bg-gray-50/60' : ''} hover:bg-indigo-50/40 align-top">${cols.map(c => `<td class="py-2 px-3 text-sm ${c.num ? 'text-right tabular-nums' : ''}">${c.html ? c.get(r) : esc(c.get(r))}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="${cols.length}" class="text-center text-gray-400 py-8">Nothing in this chunk</td></tr>`;
        return `<div class="overflow-auto border border-gray-100 rounded-lg" style="max-height:62vh"><table class="w-full"><thead class="sticky top-0 bg-white shadow-sm"><tr>${head}</tr></thead><tbody class="divide-y divide-gray-50">${body}</tbody></table></div>
        <div class="flex items-center justify-between mt-2 text-xs text-gray-500"><span>${fmt0(total)} row(s)</span>
        <span class="flex items-center gap-2"><button onclick="window._tm.page(-1)" class="px-2 py-1 border rounded ${st.page ? '' : 'opacity-40'}">‹</button> ${st.page + 1} / ${pages} <button onclick="window._tm.page(1)" class="px-2 py-1 border rounded ${st.page < pages - 1 ? '' : 'opacity-40'}">›</button></span></div>`;
    }

    /* ── rendering ───────────────────────────────────────────────────────── */
    function kpi(label, count, amount, tone, tab) {
        return `<div class="rounded-xl border p-3 bg-${tone}-50 border-${tone}-200 ${tab ? 'cursor-pointer hover:shadow' : ''}" ${tab ? `onclick="window._tm.tab('${tab}')"` : ''}>
            <div class="text-xs text-gray-500">${label}</div><div class="text-lg font-bold text-${tone}-700">${fmt0(amount)} <span class="text-xs font-normal">EGP</span></div>
            <div class="text-xs text-gray-400">${count === null ? '' : fmt0(count) + ' receipt(s)'}</div></div>`;
    }
    function overviewHtml() {
        const S = st.summary;
        return `<div class="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
            ${kpi('All receipts', S.receipts.count, S.receipts.amount, 'slate')}
            ${kpi('Voided (excluded)', S.voided.count, S.voided.amount, 'gray', 'voided')}
            ${kpi('B · Deposits held in ledger', S.groups.B.count, S.groups.B.amount, 'sky', 'deposits')}
            ${kpi('C · Direct add-ons', S.groups.C.count, S.groups.C.amount, 'violet', 'addons')}
            ${kpi('D · Co-payments', S.groups.D.count, S.groups.D.amount, 'lime', 'copay')}
            ${kpi('E · Service receipts', S.groups.E.count, S.groups.E.amount, 'indigo')}
            ${kpi('Matched by ID', S.matched.byId.count, S.matched.byId.amount, 'emerald', 'm_id')}
            ${kpi('Matched by name', S.matched.byName.count, S.matched.byName.amount, 'teal', 'm_name')}
            ${kpi('Matched · aggregate (sum of rows)', S.matched.aggregate.count, S.matched.aggregate.amount, 'cyan', 'm_agg')}
            ${kpi('Matched manually', S.matched.manual.count, S.matched.manual.amount, 'indigo', 'm_manual')}
            ${kpi('Refund receipts', S.refunds.count, S.refunds.amount, 'stone', 'refunds')}
            ${kpi('Unmatched · amount differs', S.unmatched.amountDiffers.count, S.unmatched.amountDiffers.amount, 'amber', 'u_amount')}
            ${kpi('Unmatched · date mismatch', S.unmatched.dateMismatch.count, S.unmatched.dateMismatch.amount, 'orange', 'u_date')}
            ${kpi('Unmatched · no revenue record', S.unmatched.noRevenue.count, S.unmatched.noRevenue.amount, 'rose', 'u_none')}
        </div>
        <div class="rounded-xl border-2 border-emerald-300 bg-emerald-50 p-4 mb-4">
            <div class="text-sm font-bold text-emerald-800 mb-2">Cash to add to month revenue (not present in revenue entries)</div>
            <div class="text-2xl font-bold text-emerald-700 mb-2">${fmt(S.addOn.total)} EGP</div>
            <div class="grid grid-cols-2 md:grid-cols-4 gap-2 text-xs text-gray-700">
                <div>Direct add-ons (C): <b>${fmt(S.addOn.directAddOn)}</b></div>
                <div>Unmatched service receipts (E): <b>${fmt(S.addOn.unmatchedServices)}</b></div>
                <div>Unlinked co-payments (D): <b>${fmt(S.addOn.copayUnlinked)}</b></div>
                <div>Manually confirmed add-ons: <b>${fmt(S.addOn.confirmedManual)}</b></div>
            </div>
            <div class="text-xs text-gray-500 mt-2">Held in patient ledger, NOT added: ${fmt(S.addOn.heldDeposits)} · Settled manually (nothing to add): ${fmt(S.settled.amount)} (${S.settled.count})</div>
        </div>
        <div class="grid grid-cols-2 md:grid-cols-3 gap-3">
            ${kpi('Needs your review', S.pendingReview, st.result.live.filter(r => ['unmatched_amount', 'unmatched_date', 'unmatched_none', 'copay_unlinked'].includes(r.outcome) && !r.decision).reduce((s, r) => s + r.amount, 0), 'rose', 'pending')}
            ${kpi('Flagged (data quality)', S.flagged, 0, 'amber', 'quality')}
            ${kpi('Economy revenue with no receipt', S.revenueOnlyEconomy.count, S.revenueOnlyEconomy.amount, 'sky', 'revonly')}
        </div>
        <p class="text-xs text-gray-400 mt-4">Rules: revenue side = Direct rows only (cross-dept copies ignored) · exact match = same day + patient + amount, one receipt ↔ one revenue row, by ID then by name · deposits (B) and add-ons (C) are never matched · leftovers are diagnosed but still counted as "to add" until you settle them.</p>`;
    }
    function ledgerHtml() {
        const cols = [
            { k: 'name', label: 'Patient', get: r => r.name || '—' }, { k: 'nid', label: 'National ID', get: r => r.nid || '—' },
            { k: 'deposits', label: 'Deposits (B)', get: r => fmt(r.deposits), sv: r => r.deposits, num: true },
            { k: 'cash', label: 'Economy cash + deposits', get: r => fmt(r.cash), sv: r => r.cash, num: true },
            { k: 'services', label: 'Economy services', get: r => fmt(r.services), sv: r => r.services, num: true },
            { k: 'balance', label: 'Balance (cash − services)', get: r => `<span class="${r.balance < 0 ? 'text-rose-600' : 'text-emerald-600'} font-semibold">${fmt(r.balance)}</span>`, sv: r => r.balance, num: true, html: true },
            { k: 'act', label: 'Reading', get: r => r.balance < 0 ? 'Owes — request top-up / closing payment' : 'Credit held — refund due or services not yet entered', html: false, nosort: true },
        ];
        return tableHtml(sortedFiltered(st.result.ledger, cols, 'ledger'), cols, 'ledger') + '<p class="text-xs text-gray-400 mt-2">Only the loaded date range is visible; deposits before it are not counted.</p>';
    }
    function revOnlyHtml() {
        const cols = [
            { k: 'date', label: 'Date', get: r => r.date }, { k: 'name', label: 'Patient', get: r => r.name || '—' },
            { k: 'nid', label: 'National ID', get: r => pNid(r.pid) || '—' }, { k: 'dname', label: 'Department', get: r => r.dname },
            { k: 'svc', label: 'Service type', get: r => r.svc || '—' },
            { k: 'amt', label: 'Amount', get: r => fmt(r.amt), sv: r => r.amt, num: true }, { k: 'kind', label: 'Situation', get: r => r.kind },
        ];
        return tableHtml(sortedFiltered(st.result.revOnly, cols, 'revonly'), cols, 'revonly') + '<p class="text-xs text-gray-400 mt-2">Economy (cash) revenue rows that no receipt was matched to — the reverse gap. To link one to a receipt, open that receipt in "Needs review" and pick this row.</p>';
    }

    function render() {
        const el = document.getElementById('treasurymatchingSection');
        if (!el) return;
        const tabsHtml = TABS.map(t => {
            let n = '';
            if (st.result && t.f) n = ` <span class="text-[10px] opacity-70">(${st.result.rows.filter(t.f).length})</span>`;
            if (st.result && t.k === 'ledger') n = ` <span class="text-[10px] opacity-70">(${st.result.ledger.length})</span>`;
            if (st.result && t.k === 'revonly') n = ` <span class="text-[10px] opacity-70">(${st.result.revOnly.length})</span>`;
            return `<button onclick="window._tm.tab('${t.k}')" class="px-3 py-1.5 rounded-full text-xs font-medium border whitespace-nowrap ${st.tab === t.k ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'}">${t.label}${n}</button>`;
        }).join('');
        let content = '<div class="text-center text-gray-400 py-16">Choose a date range and press Load.</div>';
        if (st.loading) content = '<div class="text-center text-gray-400 py-16 animate-pulse">Loading treasury receipts, revenue entries and patient names…</div>';
        else if (st.error) content = `<div class="text-center text-rose-600 py-10">${esc(st.error)}</div>`;
        else if (st.result) {
            if (st.tab === 'overview') content = overviewHtml();
            else {
                const tab = TABS.find(t => t.k === st.tab);
                let inner;
                if (st.tab === 'ledger') inner = ledgerHtml();
                else if (st.tab === 'revonly') inner = revOnlyHtml();
                else {
                    const rows = st.result.rows.filter(tab.f);
                    const cats = [...new Set(rows.map(r => r.cat))].sort(), procs = [...new Set(rows.map(r => r.proc).filter(Boolean))].sort();
                    const sel = (id, val, opts, ph) => `<select onchange="window._tm.filter('${id}',this.value)" class="border border-gray-200 rounded-lg px-2 py-1.5 text-xs"><option value="">${ph}</option>${opts.map(o => `<option ${o === val ? 'selected' : ''} value="${esc(o)}">${esc(o)}</option>`).join('')}</select>`;
                    const filtered = sortedFiltered(rows, RCOLS, st.tab);
                    inner = `<div class="flex flex-wrap gap-2 mb-2">${sel('fCat', st.fCat, cats, 'All categories')}${sel('fProc', st.fProc, procs, 'All procedures')}</div>
                        <div class="text-xs text-gray-500 mb-2">Receipts: <b>${fmt0(filtered.length)}</b> · amount <b>${fmt(filtered.reduce((s, r) => s + r.amount, 0))}</b> · to add <b>${fmt(filtered.reduce((s, r) => s + r.addOn, 0))}</b></div>` + tableHtml(filtered, RCOLS, st.tab);
                }
                content = inner;
            }
        }
        const warn = st.warn.map(w => `<div class="mb-2 p-2 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-800">⚠ ${esc(w)}</div>`).join('');
        el.innerHTML = `
        <div class="flex flex-wrap gap-3 items-end justify-between mb-4">
            <div><h2 class="text-2xl font-bold text-gray-800 flex items-center gap-2"><span class="inline-block w-1 h-7 rounded-full bg-rose-500"></span>Treasury ⇄ Revenue Matching</h2>
            <p class="text-xs text-gray-400 mt-1 ml-3">Exact-match audit with manual settlement · totals feed the dashboard treasury view</p></div>
            <div class="flex flex-wrap gap-2 items-end">
                <button onclick="window._tm.preset('prev')" class="px-3 py-1.5 rounded-full text-xs border bg-white hover:bg-gray-50">Previous month</button>
                <button onclick="window._tm.preset('cur')" class="px-3 py-1.5 rounded-full text-xs border bg-white hover:bg-gray-50">Current month</button>
                <input type="date" id="tmFrom" value="${st.from || ''}" class="text-xs border border-gray-300 rounded px-2 py-1.5"/>
                <input type="date" id="tmTo" value="${st.to || ''}" class="text-xs border border-gray-300 rounded px-2 py-1.5"/>
                <button onclick="window._tm.reload()" class="px-4 py-1.5 rounded-full text-sm font-medium bg-indigo-600 text-white hover:bg-indigo-700">Load</button>
                ${st.result ? '<button onclick="window._tm.exportCsv()" class="px-3 py-1.5 rounded-full text-xs border bg-white hover:bg-gray-50">Export this chunk (CSV)</button>' : ''}
            </div></div>
        ${warn}
        <div class="flex gap-2 overflow-x-auto pb-2 mb-3">${tabsHtml}</div>
        ${st.result && st.tab !== 'overview' ? `<div class="mb-2"><input id="tmSearch" value="${esc(st.search)}" oninput="window._tm.search(this.value)" placeholder="Search patient name, national ID, reason…" class="border border-gray-200 rounded-lg px-3 py-1.5 text-sm w-full max-w-md"/></div>` : ''}
        <div class="bg-white rounded-xl shadow-sm p-4">${content}</div>
        <div id="tmModal"></div>`;
        const s = document.getElementById('tmSearch'); if (s && st._focusSearch) { s.focus(); s.setSelectionRange(s.value.length, s.value.length); }
        if (st.modal) renderModal();
    }

    /* ── manual action modal ─────────────────────────────────────────────── */
    function renderModal() {
        const host = document.getElementById('tmModal');
        if (!host) return;
        const m = st.modal; if (!m) { host.innerHTML = ''; return; }
        const r = st.result.rows.find(x => x.key === m.key); if (!r) { host.innerHTML = ''; return; }
        const rev = st.result.rev;
        const mine = rev.filter(x => (r.pid && x.pid === r.pid) || (r.name && x.name && nameKey(x.name) === nameKey(r.name)))
            .sort((a, b) => Math.abs(dayDiff(a.date, r.date)) - Math.abs(dayDiff(b.date, r.date)));
        const q = (m.q || '').trim().toLowerCase();
        const other = q ? rev.filter(x => !mine.includes(x) && (String(x.name).toLowerCase().includes(q) || String(x.amt).includes(q) || String(pNid(x.pid)).includes(q))).slice(0, 40) : [];
        const d = r.decision;
        const line = x => {
            const usedByOther = x.used && x.used !== r.key;
            const checked = m.sel.has(x.id);
            return `<tr class="${usedByOther ? 'opacity-50' : ''}"><td class="px-2 py-1"><input type="checkbox" ${checked ? 'checked' : ''} ${usedByOther ? 'disabled' : ''} onchange="window._tm.toggleRev('${x.id}',this.checked)"></td>
            <td class="px-2 py-1 text-xs">${x.date} <span class="text-gray-400">(${dayDiff(x.date, r.date) > 0 ? '+' : ''}${dayDiff(x.date, r.date)}d)</span></td><td class="px-2 py-1 text-xs">${esc(x.name || '—')}</td>
            <td class="px-2 py-1 text-xs">${esc(deptLabel(x.dept))}</td><td class="px-2 py-1 text-xs">${esc(catLabel(x.catId))}</td><td class="px-2 py-1 text-xs text-right">${fmt(x.amt)}</td>
            <td class="px-2 py-1 text-[10px] text-gray-500">${usedByOther ? 'already matched' : (x.used === r.key ? 'linked to this receipt' : 'free')}</td></tr>`;
        };
        const selSum = r2([...m.sel].reduce((s, id) => s + ((rev.find(x => x.id === id) || {}).amt || 0), 0));
        host.innerHTML = `<div class="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4" onclick="if(event.target===this)window._tm.closeModal()">
        <div class="bg-white rounded-xl shadow-xl w-full max-w-4xl max-h-[90vh] overflow-y-auto" dir="ltr">
            <div class="px-5 py-3 border-b flex justify-between items-center"><div class="font-bold text-gray-800">Receipt #${esc(r.no)} · ${esc(r.name || 'Unknown patient')}</div><button onclick="window._tm.closeModal()" class="text-gray-400 hover:text-gray-700 text-xl">&times;</button></div>
            <div class="p-5 space-y-4">
                <div class="grid grid-cols-2 md:grid-cols-4 gap-2 text-xs"><div><span class="text-gray-400">Date</span><br><b>${r.date}</b></div><div><span class="text-gray-400">Amount</span><br><b>${fmt(r.amount)}</b></div>
                <div><span class="text-gray-400">Procedure</span><br><b>${esc(r.proc || '—')}</b></div><div><span class="text-gray-400">Category</span><br><b>${esc(r.cat)}</b></div>
                <div><span class="text-gray-400">National ID</span><br><b>${esc(r.nid || '—')}</b></div><div><span class="text-gray-400">Group</span><br><b>${GROUP_LABEL[r.group] || r.group}</b></div>
                <div class="col-span-2"><span class="text-gray-400">Current verdict</span><br><b>${esc(r.reason)}</b></div></div>
                ${!st.decisionsOk ? '<div class="p-2 rounded bg-amber-50 text-xs text-amber-800">Decisions table missing — run treasury_match_decisions.sql first.</div>' : ''}
                <div><div class="text-sm font-semibold text-gray-700 mb-1">Link to revenue row(s) <span class="text-xs font-normal text-gray-400">— this patient's direct rows, nearest date first</span></div>
                <div class="border rounded-lg overflow-auto" style="max-height:220px"><table class="w-full"><tbody>${mine.map(line).join('') || '<tr><td class="p-3 text-xs text-gray-400">No revenue rows for this patient in the loaded window.</td></tr>'}</tbody></table></div>
                <div class="mt-2 flex gap-2 items-center"><input value="${esc(m.q || '')}" onkeydown="if(event.key==='Enter')window._tm.modalSearch(this.value)" placeholder="Search another patient by name / ID / amount, then Enter" class="border border-gray-200 rounded-lg px-3 py-1.5 text-xs flex-1"/></div>
                ${other.length ? `<div class="border rounded-lg overflow-auto mt-2" style="max-height:180px"><table class="w-full"><tbody>${other.map(line).join('')}</tbody></table></div>` : ''}
                <div class="text-xs text-gray-500 mt-1">Selected: <b>${m.sel.size}</b> row(s), total <b>${fmt(selSum)}</b> vs receipt <b>${fmt(r.amount)}</b> (difference ${fmt(r.amount - selSum)})</div></div>
                <div><label class="text-xs text-gray-500">Note (kept with the decision)</label><textarea id="tmNote" rows="2" class="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm">${esc(m.note ?? (d ? d.note || '' : ''))}</textarea></div>
                <div class="flex flex-wrap gap-2">
                    <button onclick="window._tm.saveAction('link')" ${m.sel.size ? '' : 'disabled'} class="px-3 py-2 rounded-lg text-sm text-white ${m.sel.size ? 'bg-indigo-600 hover:bg-indigo-700' : 'bg-gray-300'}">Link selected rows</button>
                    <button onclick="window._tm.saveAction('settled')" class="px-3 py-2 rounded-lg text-sm text-white bg-gray-600 hover:bg-gray-700">Mark settled — nothing to add</button>
                    <button onclick="window._tm.saveAction('addon')" class="px-3 py-2 rounded-lg text-sm text-white bg-fuchsia-600 hover:bg-fuchsia-700">Confirm as add-on</button>
                    <select id="tmReclass" class="border border-gray-200 rounded-lg px-2 text-sm"><option value="">Move to group…</option>${['B', 'C', 'D', 'E'].map(g => `<option value="${g}">${GROUP_LABEL[g]}</option>`).join('')}</select>
                    <button onclick="window._tm.saveAction('reclass')" class="px-3 py-2 rounded-lg text-sm text-white bg-sky-600 hover:bg-sky-700">Reclassify</button>
                    ${d ? '<button onclick="window._tm.clearDecision()" class="px-3 py-2 rounded-lg text-sm border border-rose-300 text-rose-600 hover:bg-rose-50">Clear my decision</button>' : ''}
                </div>
            </div></div></div>`;
    }

    async function writeDecision(key, payload) {
        const h = { ...headers(), 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=representation' };
        const r = await axios.post(`${SUPABASE_URL}/rest/v1/treasury_match_decisions?on_conflict=receipt_key`, [{ receipt_key: key, ...payload }], { headers: h });
        const row = (r.data || [])[0] || { receipt_key: key, ...payload };
        st.decisions[key] = row;
    }

    /* ── CSV export of the current chunk ─────────────────────────────────── */
    function exportCsv() {
        if (!st.result) return;
        const tab = TABS.find(t => t.k === st.tab); let head, lines;
        const q = v => `"${String(v ?? '').replace(/"/g, '""').replace(/<br>/g, ' | ').replace(/<[^>]+>/g, '')}"`;
        if (st.tab === 'ledger') { head = ['Patient', 'National ID', 'Deposits', 'Cash', 'Services', 'Balance']; lines = st.result.ledger.map(r => [r.name, r.nid, r.deposits, r.cash, r.services, r.balance]); }
        else if (st.tab === 'revonly') { head = ['Date', 'Patient', 'Department', 'Amount', 'Situation']; lines = st.result.revOnly.map(r => [r.date, r.name, r.dname, r.amt, r.kind]); }
        else {
            const rows = sortedFiltered(tab && tab.f ? st.result.rows.filter(tab.f) : st.result.rows, RCOLS, st.tab);
            head = ['Receipt', 'Date', 'Patient', 'National ID', 'Procedure', 'Category', 'Amount', 'Group', 'Outcome', 'To add', 'Why', 'Revenue rows'];
            lines = rows.map(r => [r.no, r.date, r.name, r.nid, r.proc, r.cat, r.amount, r.group, (OUT_BADGE[r.outcome] || [r.outcome])[0], r.addOn, r.reason, r.revs.map(x => `${x.date} ${fmt(x.amt)}`).join(' | ')]);
        }
        const csv = '\uFEFF' + [head, ...lines].map(l => l.map(q).join(',')).join('\n');
        const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
        a.download = `treasury_matching_${st.tab}_${st.from}_${st.to}.csv`; document.body.appendChild(a); a.click(); a.remove();
    }

    /* ── public handlers ─────────────────────────────────────────────────── */
    async function runLoad() {
        st.loading = true; st.error = null; st.page = 0; render();
        try { await loadData(st.from, st.to); recompute(); }
        catch (e) { console.error('[treasury-matching]', e); st.error = 'Failed to load: ' + (e.message || e); st.result = null; }
        st.loading = false; render();
        return st.summary;
    }
    window._tm = {
        tab(k) { st.tab = k; st.page = 0; st.search = ''; st.fCat = ''; st.fProc = ''; st._focusSearch = false; render(); },
        search(v) { st.search = v; st.page = 0; st._focusSearch = true; render(); },
        filter(id, v) { st[id] = v; st.page = 0; render(); },
        sort(tab, col) { const s = st.sort[tab]; st.sort[tab] = (s && s.col === col) ? { col, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { col, dir: 'asc' }; render(); },
        page(d) { st.page = Math.max(0, st.page + d); render(); },
        preset(w) {
            const n = new Date(), y = n.getFullYear(), mo = n.getMonth();
            const a = w === 'prev' ? new Date(y, mo - 1, 1) : new Date(y, mo, 1), b = w === 'prev' ? new Date(y, mo, 0) : n;
            st.from = iso(a); st.to = iso(b); runLoad();
        },
        reload() { st.from = document.getElementById('tmFrom')?.value || st.from; st.to = document.getElementById('tmTo')?.value || st.to; if (st.from && st.to) runLoad(); },
        exportCsv,
        openAction(key) {
            const r = st.result.rows.find(x => x.key === key); if (!r) return;
            st.modal = { key, sel: new Set((r.decision && r.decision.action === 'link') ? (r.decision.revenue_entry_ids || []).map(String) : []), q: '', note: null };
            render();
        },
        closeModal() { st.modal = null; const h = document.getElementById('tmModal'); if (h) h.innerHTML = ''; },
        toggleRev(id, on) { if (!st.modal) return; st.modal.note = document.getElementById('tmNote')?.value ?? st.modal.note; on ? st.modal.sel.add(id) : st.modal.sel.delete(id); renderModal(); },
        modalSearch(v) { if (!st.modal) return; st.modal.note = document.getElementById('tmNote')?.value ?? st.modal.note; st.modal.q = v; renderModal(); },
        async saveAction(action) {
            const m = st.modal; if (!m) return;
            if (!st.decisionsOk) { alert('Run treasury_match_decisions.sql in Supabase first.'); return; }
            const note = document.getElementById('tmNote')?.value || '';
            const payload = { action, note, revenue_entry_ids: [], group_override: null };
            if (action === 'link') { if (!m.sel.size) return; payload.revenue_entry_ids = [...m.sel]; }
            if (action === 'reclass') { const g = document.getElementById('tmReclass')?.value; if (!g) { alert('Choose the target group first.'); return; } payload.group_override = g; }
            try { await writeDecision(m.key, payload); window._tm.closeModal(); recompute(); render(); window.showToast && window.showToast('Saved — totals updated', 'success'); }
            catch (e) { console.error(e); alert('Save failed: ' + (e.response?.data?.message || e.message)); }
        },
        async clearDecision() {
            const m = st.modal; if (!m) return;
            try { await axios.delete(`${SUPABASE_URL}/rest/v1/treasury_match_decisions?receipt_key=eq.${encodeURIComponent(m.key)}`, { headers: headers() }); delete st.decisions[m.key]; window._tm.closeModal(); recompute(); render(); }
            catch (e) { alert('Failed: ' + (e.response?.data?.message || e.message)); }
        },
    };

    /* Headless API for the dashboard treasury view */
    window.TreasuryMatching = {
        async load(from, to) { st.from = from; st.to = to; st.loading = true; try { await loadData(from, to); recompute(); } finally { st.loading = false; } return st.summary; },
        getSummary() { return st.summary; },
    };

    window.loadTreasuryMatching = function () {
        const sec = document.getElementById('treasurymatchingSection');
        if (!sec) return;
        if (!st.from) { const n = new Date(); st.from = iso(new Date(n.getFullYear(), n.getMonth(), 1)); st.to = iso(n); }
        render();
        if (!st.result && !st.loading) runLoad();
    };

    window.treasuryMatchingReady = true;
    console.log('🧾 Treasury matching module loaded');
})();
