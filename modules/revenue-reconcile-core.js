/**
 * revenue-reconcile-core.js — pure matching engine for the Revenue Auditing Module.
 *
 * Compares AUDIT entries (revenue_audit_entries, recorded by auditors) against ORIGINAL entries
 * (revenue_entries, recorded by RCM). No DOM, no network, no mutation of the inputs, so it can be
 * unit-tested in Node (tests/reconcile-core.test.js) and reused anywhere.
 *
 * ─── WHAT IS COMPARED ────────────────────────────────────────────────────────────────────────
 * Only DIRECT rows are compared (department_id = sub_department_id, or sub_department_id null).
 * That is the same rule revenue-stats.js uses for "real revenue". The cross-revenue TRACKING row
 * that revenue.js creates next to a direct row (department = providing dept, sub = collecting dept)
 * is NOT an independent service: it mirrors the direct row, so comparing it would double count.
 * Its information survives on the direct row as providing_department_id /
 * economy_actual_department_id, which is what we use as the "sub-department" dimension:
 *   effective provider = economy_actual_department_id ?? providing_department_id ?? department_id
 * (On a direct row sub_department_id always equals department_id, so comparing it would never find
 *  a difference — the providing department is where sub-department mistakes actually show up.)
 *
 * ─── IDENTIFY vs EVALUATE ────────────────────────────────────────────────────────────────────
 *   Identify the service : same patient + service date (± dateWindowDays)         [hard requirement]
 *   Prefer, when choosing : same main dept, same service type, close value, same category [scoring]
 *   Evaluate once matched : date, main dept, provider (sub-dept), service type, category,
 *                           surgery kind, value                                     [discrepancies]
 * A different value (or department, or category …) therefore never stops two entries from being
 * recognised as the same service — it is reported as a discrepancy instead.
 *
 * ─── PIPELINE ────────────────────────────────────────────────────────────────────────────────
 *  0. Exact-signature pairing (identical on every field) → EXACT. Surplus identical entries are
 *     held back, NOT paired arbitrarily.
 *  1. Fuzzy matching per patient with a score; a pair is accepted only when it is the unique best
 *     for BOTH sides (margin `ambiguityMargin`). Otherwise the whole cluster → REVIEW, never an
 *     arbitrary association.
 *  2. Leftovers: identical-to-an-already-matched entry → POTENTIAL_DUPLICATE; else MISSING_*.
 *
 * A repeated patient/date combination is NEVER an error by itself; POTENTIAL_DUPLICATE requires an
 * entry identical on every compared field to one that is already matched.
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.RevenueReconcileCore = factory();
})(typeof window !== 'undefined' ? window : globalThis, function () {
    'use strict';

    const STATUS = {
        EXACT: 'EXACT',                         // A. matches on everything
        MISMATCH: 'MISMATCH',                   // B / E. same service, one or more differences (see flags)
        MISSING_IN_ORIGINAL: 'MISSING_IN_ORIGINAL', // C. audited, never submitted by RCM  → possible leakage
        MISSING_IN_AUDIT: 'MISSING_IN_AUDIT',   // D. submitted by RCM, not audited      → coverage gap
        POTENTIAL_DUPLICATE: 'POTENTIAL_DUPLICATE', // F.
        REVIEW: 'REVIEW',                       // several equally plausible matches → human decision
    };
    const FLAG = { VALUE: 'VALUE', CLASSIFICATION: 'CLASSIFICATION', DATE: 'DATE' };

    const DEFAULTS = {
        dateWindowDays: 3,        // how far apart two entries' service dates may be and still be "the same service"
        valueTolerance: 0.01,     // EGP; |Δ| at or below this is "equal"
        valueFalloff: 0.5,        // relative value gap at which a value stops contributing to the match score
        minLinkScore: 30,         // below this two entries are treated as unrelated (same patient+date+exact value alone = 32 → linked)
        ambiguityMargin: 6,       // a runner-up within this many points makes a pairing ambiguous
        weights: { dept: 35, service: 25, value: 20, date: 12, category: 8 },   // sums to 100
        satellitePatientId: null, // placeholder patient of Satellite Daycare → compared as daily totals, not per patient
        satelliteDeptIds: [],     // department ids that are Satellite Daycare (needed with the option above)
    };

    // ───────────────────────────── normalisation ─────────────────────────────
    const normAr = t => String(t == null ? '' : t)
        .replace(/[\u064B-\u0652\u0640]/g, '')           // tashkeel + tatweel
        .replace(/ى/g, 'ي').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه')
        .replace(/\s+/g, ' ').trim().toLowerCase();
    const cents = v => Math.round((Number(v) || 0) * 100);
    const idOrNull = v => (v === null || v === undefined || v === '') ? null : Number(v);

    function isDirect(r) {
        return r.sub_department_id === null || r.sub_department_id === undefined
            || Number(r.sub_department_id) === Number(r.department_id);
    }

    function normalise(r, source) {
        const dept = idOrNull(r.department_id);
        const providing = idOrNull(r.economy_actual_department_id) ?? idOrNull(r.providing_department_id) ?? dept;
        const svc = r.service_type === 'أخرى' && r.service_type_other ? r.service_type_other : r.service_type;
        const n = {
            source,
            id: r.id,
            raw: r,
            patient: idOrNull(r.patient_id),
            date: String(r.revenue_date || '').slice(0, 10),
            dayNo: Math.round(Date.UTC(...String(r.revenue_date || '1970-01-01').slice(0, 10).split('-').map((x, i) => i === 1 ? +x - 1 : +x)) / 864e5),
            dept,
            provider: providing,
            service: normAr(svc),
            category: idOrNull(r.financial_category_id),
            surgery: r.surgery_service_kind || '',
            contractor: normAr(r.contractor_name),
            cents: cents(r.total_value),
        };
        n.sig = [n.patient, n.date, n.dept, n.provider, n.service, n.category, n.surgery, n.cents].join('|');
        return n;
    }

    // ───────────────────────────── scoring ─────────────────────────────
    function score(a, o, opt) {
        const dd = Math.abs(a.dayNo - o.dayNo);
        if (a.patient !== o.patient || dd > opt.dateWindowDays) return -1;
        const w = opt.weights;
        const tolC = Math.round(opt.valueTolerance * 100);
        const vd = Math.abs(a.cents - o.cents);
        const big = Math.max(Math.abs(a.cents), Math.abs(o.cents), 1);
        // Partial credit only for values that are CLOSE (0 at a relative gap of `valueFalloff`, default 50%).
        // A value 80% away says nothing about being the same service, so it earns nothing.
        const valueFit = vd <= tolC ? 1 : Math.max(0, 1 - (vd / big) / opt.valueFalloff);
        return (a.dept === o.dept ? w.dept : 0)
            + (a.service === o.service ? w.service : 0)
            + valueFit * w.value
            + (1 - dd / (opt.dateWindowDays + 1)) * w.date
            + (a.category === o.category ? w.category : 0);
    }

    // ───────────────────────────── comparison of a matched pair ─────────────────────────────
    function compare(a, o, opt) {
        const fields = [];
        if (a.dept !== o.dept) fields.push('main_department');
        if (a.provider !== o.provider) fields.push('sub_department');
        if (a.service !== o.service) fields.push('service_type');
        if (a.category !== o.category) fields.push('financial_category');
        if (a.surgery !== o.surgery && (a.surgery || o.surgery)) fields.push('surgery_kind');
        const dateDiffDays = a.dayNo - o.dayNo;                       // + = audit later than original
        const valueDelta = (a.cents - o.cents) / 100;                 // + = audit higher than original
        const flags = [];
        if (fields.length) flags.push(FLAG.CLASSIFICATION);
        if (Math.abs(valueDelta) > opt.valueTolerance + 1e-9) flags.push(FLAG.VALUE);
        if (dateDiffDays !== 0) flags.push(FLAG.DATE);
        return { fields, flags, dateDiffDays, valueDelta };
    }

    const pairKey = (a, o) => `A${a ? a.id : '-'}|O${o ? o.id : '-'}`;

    // ───────────────────────────── main entry ─────────────────────────────
    /**
     * @param {Array} auditRows     rows of revenue_audit_entries (deleted/cancelled already excluded by caller)
     * @param {Array} originalRows  rows of revenue_entries
     * @param {Object} options      see DEFAULTS
     */
    function reconcile(auditRows, originalRows, options) {
        const opt = Object.assign({}, DEFAULTS, options || {});
        opt.weights = Object.assign({}, DEFAULTS.weights, (options || {}).weights || {});
        const satDepts = new Set((opt.satelliteDeptIds || []).map(Number));
        const isSat = r => opt.satellitePatientId != null && Number(r.patient_id) === Number(opt.satellitePatientId)
            && (!satDepts.size || satDepts.has(Number(r.department_id)));

        const stats = { auditTotalRows: auditRows.length, originalTotalRows: originalRows.length,
            auditCrossRowsIgnored: 0, originalCrossRowsIgnored: 0, satelliteRows: 0 };
        const take = (rows, source) => {
            const out = [], sat = [];
            for (const r of rows) {
                if (!isDirect(r)) { stats[source === 'A' ? 'auditCrossRowsIgnored' : 'originalCrossRowsIgnored']++; continue; }
                if (isSat(r)) { sat.push(r); stats.satelliteRows++; continue; }
                out.push(normalise(r, source));
            }
            return [out, sat];
        };
        const [A, satA] = take(auditRows, 'A');
        const [O, satO] = take(originalRows, 'O');

        const findings = [];
        const matchedSigs = new Set();       // signatures that have at least one exact pair (duplicate detection)
        const usedA = new Set(), usedO = new Set();

        // ── Stage 0: exact signature pairing ───────────────────────────────────
        const bySigO = new Map();
        for (const o of O) { if (!bySigO.has(o.sig)) bySigO.set(o.sig, []); bySigO.get(o.sig).push(o); }
        for (const a of A) {
            const list = bySigO.get(a.sig);
            if (list && list.length) {
                const o = list.shift();
                usedA.add(a); usedO.add(o); matchedSigs.add(a.sig);
                findings.push({ key: pairKey(a, o), status: STATUS.EXACT, flags: [], fields: [], audit: a.raw, original: o.raw,
                    score: 100, dateDiffDays: 0, valueDelta: 0 });
            }
        }

        // ── Stage 1: fuzzy matching with ambiguity detection ───────────────────
        let restA = A.filter(a => !usedA.has(a)), restO = O.filter(o => !usedO.has(o));
        const reviewGroups = [];
        for (let guard = 0; guard < 10000; guard++) {
            // candidate edges per patient (patient equality is the first gate inside score())
            const byPatO = new Map();
            for (const o of restO) { if (!byPatO.has(o.patient)) byPatO.set(o.patient, []); byPatO.get(o.patient).push(o); }
            const edgesA = new Map(), edgesO = new Map();
            for (const a of restA) {
                for (const o of (byPatO.get(a.patient) || [])) {
                    const s = score(a, o, opt);
                    if (s < opt.minLinkScore) continue;
                    if (!edgesA.has(a)) edgesA.set(a, []); edgesA.get(a).push({ o, s });
                    if (!edgesO.has(o)) edgesO.set(o, []); edgesO.get(o).push({ a, s });
                }
            }
            if (!edgesA.size) break;
            const topOf = list => {
                const best = Math.max(...list.map(e => e.s));
                return list.filter(e => e.s >= best - opt.ambiguityMargin);
            };
            const accepted = [];
            for (const [a, list] of edgesA) {
                const topA = topOf(list);
                if (topA.length !== 1) continue;
                const o = topA[0].o;
                const topO = topOf(edgesO.get(o));
                if (topO.length === 1 && topO[0].a === a) accepted.push({ a, o, s: topA[0].s });
            }
            if (!accepted.length) {
                // nothing is unambiguous any more → every remaining linked cluster goes to human review
                const seen = new Set();
                for (const a of edgesA.keys()) {
                    if (seen.has(a)) continue;
                    const cA = new Set(), cO = new Set(), stack = [{ a }];
                    while (stack.length) {
                        const n = stack.pop();
                        if (n.a) {
                            if (cA.has(n.a)) continue; cA.add(n.a);
                            for (const e of (edgesA.get(n.a) || [])) stack.push({ o: e.o });
                        } else {
                            if (cO.has(n.o)) continue; cO.add(n.o);
                            for (const e of (edgesO.get(n.o) || [])) stack.push({ a: e.a });
                        }
                    }
                    cA.forEach(x => seen.add(x));
                    reviewGroups.push({ audit: [...cA], original: [...cO] });
                }
                break;
            }
            for (const { a, o, s } of accepted) {
                usedA.add(a); usedO.add(o);
                const c = compare(a, o, opt);
                findings.push({ key: pairKey(a, o), status: c.flags.length ? STATUS.MISMATCH : STATUS.EXACT,
                    flags: c.flags, fields: c.fields, audit: a.raw, original: o.raw, score: Math.round(s),
                    dateDiffDays: c.dateDiffDays, valueDelta: c.valueDelta });
            }
            restA = restA.filter(a => !usedA.has(a)); restO = restO.filter(o => !usedO.has(o));
        }
        for (const g of reviewGroups) {
            g.audit.forEach(a => usedA.add(a)); g.original.forEach(o => usedO.add(o));
            findings.push({ key: 'R:' + [...g.audit.map(a => 'A' + a.id), ...g.original.map(o => 'O' + o.id)].sort().join(','),
                status: STATUS.REVIEW, flags: [], fields: [],
                audit: g.audit.map(a => a.raw), original: g.original.map(o => o.raw),
                audits: g.audit.map(a => a.raw), originals: g.original.map(o => o.raw),
                note: 'REVIEW_AMBIGUOUS' });
        }

        // ── Stage 2: leftovers ─────────────────────────────────────────────────
        const sameSourceCount = new Map();
        for (const r of A) sameSourceCount.set('A' + r.sig, (sameSourceCount.get('A' + r.sig) || 0) + 1);
        for (const r of O) sameSourceCount.set('O' + r.sig, (sameSourceCount.get('O' + r.sig) || 0) + 1);
        for (const a of A) {
            if (usedA.has(a)) continue;
            const dup = matchedSigs.has(a.sig);
            findings.push({ key: pairKey(a, null), status: dup ? STATUS.POTENTIAL_DUPLICATE : STATUS.MISSING_IN_ORIGINAL,
                flags: sameSourceCount.get('A' + a.sig) > 1 && !dup ? ['SAME_SOURCE_REPEAT'] : [], fields: [],
                audit: a.raw, original: null, side: dup ? 'audit' : undefined });
        }
        for (const o of O) {
            if (usedO.has(o)) continue;
            const dup = matchedSigs.has(o.sig);
            findings.push({ key: pairKey(null, o), status: dup ? STATUS.POTENTIAL_DUPLICATE : STATUS.MISSING_IN_AUDIT,
                flags: sameSourceCount.get('O' + o.sig) > 1 && !dup ? ['SAME_SOURCE_REPEAT'] : [], fields: [],
                audit: null, original: o.raw, side: dup ? 'original' : undefined });
        }

        return { findings, summary: summarise(findings, stats), satellite: satelliteTotals(satA, satO), options: opt, stats };
    }

    // ───────────────────────────── Satellite Daycare (shared placeholder patient) ─────────────────────────────
    // Every Satellite Daycare entry hangs on ONE placeholder patient, so per-patient matching is meaningless.
    // They are compared as daily totals per (date, department, contractor).
    function satelliteTotals(satA, satO) {
        const m = new Map();
        const add = (r, side) => {
            const k = [String(r.revenue_date).slice(0, 10), r.department_id, normAr(r.contractor_name)].join('|');
            if (!m.has(k)) m.set(k, { date: String(r.revenue_date).slice(0, 10), department_id: r.department_id,
                contractor: r.contractor_name || '', auditCount: 0, originalCount: 0, auditValue: 0, originalValue: 0 });
            const e = m.get(k); e[side + 'Count']++; e[side + 'Value'] += cents(r.total_value) / 100;
        };
        satA.forEach(r => add(r, 'audit')); satO.forEach(r => add(r, 'original'));
        return [...m.values()].map(e => Object.assign(e, {
            countDiff: e.auditCount - e.originalCount,
            valueDiff: Math.round((e.auditValue - e.originalValue) * 100) / 100,
        })).sort((x, y) => x.date < y.date ? -1 : x.date > y.date ? 1 : 0);
    }

    // ───────────────────────────── summary ─────────────────────────────
    function summarise(findings, stats) {
        const c = {}; Object.values(STATUS).forEach(s => c[s] = 0);
        const f = { VALUE: 0, CLASSIFICATION: 0, DATE: 0 };
        const cf = { main_department: 0, sub_department: 0, service_type: 0, financial_category: 0, surgery_kind: 0 };
        let missingInOriginalValue = 0, missingInAuditValue = 0, matchedValueGap = 0, duplicateValue = 0;
        const money = r => cents(r && r.total_value) / 100;
        for (const x of findings) {
            c[x.status]++;
            (x.flags || []).forEach(g => { if (g in f) f[g]++; });
            (x.fields || []).forEach(g => { if (g in cf) cf[g]++; });
            if (x.status === STATUS.MISSING_IN_ORIGINAL) missingInOriginalValue += money(x.audit);
            if (x.status === STATUS.MISSING_IN_AUDIT) missingInAuditValue += money(x.original);
            if (x.status === STATUS.POTENTIAL_DUPLICATE) duplicateValue += money(x.audit || x.original);
            if (x.status === STATUS.MISMATCH) matchedValueGap += x.valueDelta || 0;
        }
        const r2 = v => Math.round(v * 100) / 100;
        return {
            counts: c, flags: f, classificationFields: cf,
            values: { missingInOriginal: r2(missingInOriginalValue), missingInAudit: r2(missingInAuditValue),
                      matchedValueGap: r2(matchedValueGap), potentialDuplicates: r2(duplicateValue) },
            coverage: stats,
        };
    }

    return { reconcile, summarise, compare, normalise, isDirect, STATUS, FLAG, DEFAULTS, _normAr: normAr };
});
