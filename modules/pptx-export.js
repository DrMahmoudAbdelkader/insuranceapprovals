/**
 * pptx-export.js — Automatic "Performance Review" PowerPoint generator  (v2 — layout rebuild)
 * ──────────────────────────────────────────────────────────────────────
 * WHAT CHANGED IN v2
 * ------------------
 * The data layer (buildPayloadFromCompare) is unchanged apart from one
 * addition — per-department daily visit series for the new trend chart.
 * The whole RENDERING layer was rebuilt on a single design system so that
 * every slide shares the same grid, sizes and behaviour:
 *
 *   · One grid      : 13.333 x 7.5 in, 0.6 in side margins, header zone 0.38–1.35,
 *                     content zone 1.55–6.80, footer (brand + slide number) 7.02.
 *                     Everything is positioned from the constants in `L`.
 *   · One header    : title + subtitle sit at the same coordinates on every slide.
 *   · One card      : KPI cards come in two fixed geometries (regular / compact)
 *                     and the number size is derived from the space available.
 *   · Panels, not footnotes : outlier details, the "without outliers" comparison,
 *                     the endoscopy hint and the method note are now structured
 *                     panels with small tables — they are laid out side by side in
 *                     a reserved band under the cards, so they can never overlap
 *                     the cards or each other, whatever the combination.
 *   · Native tables and charts : category tables, the economy service table, the
 *                     hospital table, the daily-visits trend, the direct/economic
 *                     split and the cross-department chart are real PowerPoint
 *                     tables/charts (editable, they never spill out of their cells).
 *   · No emoji icons : emoji rendered differently on every machine; cards are now
 *                     pure shapes + text.
 *   · Slide numbers + footer come from the slide layout (master), not per slide.
 *
 * Slides that carried no information are no longer generated:
 *   · "Direct Revenue View" is skipped when the department has no Economy-attributed
 *     component in either period (it would be a copy of the standard slide), and for
 *     Private (Economic) itself (its direct revenue is 0 by definition).
 *     Set SKIP_EMPTY_DIRECT_VIEW = false below to restore them.
 *
 * HOW TO WIRE IT UP (unchanged)
 * -----------------------------
 *   <script src="dept-normalization.js"></script>
 *   <script src="pptx-export.js"></script>
 *   <script src="dashboard.js"></script>
 *
 *   const payload = PptxExport.buildPayloadFromCompare(lastCompare, { deptName, computeWorkingDays });
 *   await PptxExport.exportComparePowerpoint(payload, 'Performance_Review.pptx');
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.PptxExport = factory();
    }
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    /* ── Switches ──────────────────────────────────────────────────── */
    const SKIP_EMPTY_DIRECT_VIEW = true;   // drop "Direct Revenue View" slides that would repeat the standard slide
    const SKIP_EMPTY_DEPARTMENTS = true;   // drop departments with no revenue, patients or visits in BOTH periods
    const SHOW_DIRECT_OVERVIEW   = true;   // cross-department "direct revenue / working day" chart slide

    /* ── Palette ───────────────────────────────────────────────────── */
    const COLORS = {
        teal:       '0B4650',
        tealSubtle: '5C7B7E',
        cardBg:     'FFFFFF',
        slideBg:    'F4F7F7',
        navy:       '0E2A3A',
        gray:       '4B5A60',   // body/secondary text (darker than v1 for contrast)
        grayLight:  '9FB8BC',   // "previous period" series colour
        border:     'E1E8E8',
        upBg:       'ADE5C8',
        upText:     '1D5F39',
        downBg:     'D1725E',
        downText:   'FFFFFF',
        neutralBg:  'E4E7EB',
        neutralText:'4B5563',
        upTextAlt:  '1D7A48',
        downTextAlt:'B3261E',
        tableHeaderBg: '0B4650',
        tableRowAlt:   'EEF3F3',
        tableLine:     'D9E2E2',
        amber:      'D19A3A',
        green:      '3E9B85',
        warnBg:     'FDECEA',
        warnLine:   'F2B8B5',
        warnText:   '8A1F17',
        infoBg:     'E3F1EE',
        infoLine:   'B9DDD3',
        endoBg:     'EDE9FE',
        endoLine:   'C4B5FD',
        endoText:   '5B21B6',
    };

    /* ── Grid (inches) — every coordinate below derives from these ─── */
    const L = {
        W: 13.333, H: 7.5,
        MX: 0.6,                       // left/right margin
        CW: 13.333 - 1.2,              // content width = 12.133
        TITLE_Y: 0.38, TITLE_H: 0.6,
        SUB_Y: 1.0,   SUB_H: 0.35,
        TOP: 1.55,                     // top of content zone
        BOT: 6.8,                      // bottom of content zone
        GAP: 0.3,                      // standard gap between blocks
        FOOT_Y: 7.02,
    };
    L.CH = L.BOT - L.TOP;              // content height = 5.25
    const CARD_W = (L.CW - 2 * L.GAP) / 3;   // 3 cards per row = 3.844
    const CARD_H_COMPACT = 1.65;

    const MASTER_CONTENT = 'GR_CONTENT';
    const MASTER_DARK = 'GR_DARK';

    /* ── Department slide configuration ────────────────────────────── */
    const PPTX_DEPT_SLIDES = [
        { key: 'Daycare',                          matchNames: ['داي كير'] },
        { key: 'Surgical Department',              matchNames: ['العمليات', 'الجراحة', 'الجراحات'] },
        { key: 'Radiology',                        matchNames: ['الأشعه', 'الأشعة'] },
        { key: 'Interventional Radiology',         matchNames: ['الأشعه التداخليه', 'الأشعة التداخلية'] },
        { key: 'Lab',                              matchNames: ['المعمل'] },
        { key: 'BMT (Bone Marrow Transplant)',     matchNames: ['زرع النخاع'], kind: 'bmt' },
        { key: 'ICU',                              matchNames: ['العناية المركزة'], kind: 'icu' },
        { key: 'Private (Economic)',               matchNames: ['الاقتصادي'] },
        { key: 'Outpatient Pharmacy',              matchNames: ['صيدلية الخارجي'] },
        { key: 'Emergency Department',             matchNames: ['الطوارئ'] },
        { key: 'Satellite Daycare',                matchNames: ['Satellite Daycare'] },
    ];

    /* ── Small formatting helpers ──────────────────────────────────── */
    function round(n) { return Math.round(n || 0); }
    function fmtInt(n) { return round(n).toLocaleString('en-US'); }
    function fmt1(n) { return (n || 0).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 }); }
    function pctChange(current, previous) {
        if (previous > 0) return { pct: (current - previous) / previous * 100, label: null };
        if (current > 0) return { pct: null, label: 'New' };
        return { pct: null, label: '—' };
    }
    function pctCell(current, previous) {
        const { pct, label } = pctChange(current, previous);
        if (pct === null) return { text: label, color: COLORS.neutralText };
        const text = `${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%`;
        return { text, color: pct >= 0 ? COLORS.upTextAlt : COLORS.downTextAlt };
    }
    function capWithOther(rows, max, otherLabel) {
        if (rows.length <= max) return rows;
        const kept = rows.slice(0, max - 1);
        const rest = rows.slice(max - 1);
        const numericKeys = Object.keys(rows[0]).filter(k => k !== 'name');
        const other = { name: otherLabel };
        numericKeys.forEach(k => { other[k] = rest.reduce((s, r) => s + (r[k] || 0), 0); });
        return [...kept, other];
    }
    const abbr = s => String(s || '').slice(0, 3);

    /* ── Outlier / endoscopy text helpers ──────────────────────────── */
    const OUTLIER_THRESHOLD = 500000;
    function monthLabelFromKey(ym) { return new Date(ym + '-01T00:00:00').toLocaleDateString('en-US', { month: 'long' }); }
    function monthsOf(m) {
        const set = new Set();
        ((m.outliers && m.outliers.byDept) || []).forEach(o => Object.keys(o.months || {}).forEach(mo => set.add(mo)));
        return [...set].sort();
    }
    function monthsText(months) { return (months || []).map(monthLabelFromKey).join(', '); }
    function outlierSideText(o) {
        if (!o || !o.count) return 'none';
        return `${o.count} outlier ${o.count > 1 ? 'entries' : 'entry'} in ${monthsText(o.months)} worth ${fmtInt(o.value)} EGP`;
    }
    function periodOutlierText(label, o) { return (o && o.count) ? outlierSideText(o) : `no outliers in ${label}`; }
    function bothPeriodsText(payload, o) {
        if (!(o.current && o.current.count) && !(o.previous && o.previous.count)) return 'no outlier entries were recorded directly in this department';
        return `${periodOutlierText(payload.monthLabelCurrent, o.current)}; ${periodOutlierText(payload.monthLabelPrevious, o.previous)}`;
    }
    function monthLabel(dateStr) { return new Date(dateStr + 'T00:00:00').toLocaleDateString('en-US', { month: 'long' }); }
    function dayRangeLabel(from, to) {
        const a = new Date(from + 'T00:00:00'), b = new Date(to + 'T00:00:00');
        const sameMonth = a.getMonth() === b.getMonth() && a.getFullYear() === b.getFullYear();
        const monthFmt = d => d.toLocaleDateString('en-US', { month: 'short' });
        if (sameMonth) return `${monthFmt(a)} ${a.getDate()}–${b.getDate()}, ${b.getFullYear()}`;
        return `${monthFmt(a)} ${a.getDate()} – ${monthFmt(b)} ${b.getDate()}, ${b.getFullYear()}`;
    }
    // First day of the week for the weekday-aligned daily chart (JS getDay(): 0=Sun … 6=Sat).
    // Egypt's week runs Saturday → Friday, so Friday (the weekly closure) always lands in the last column.
    const WEEK_START_DAY = 6;
    const WEEKDAY_ABBR = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    // How many columns the period's first day sits from the start of its week (0 … 6).
    function weekOffset(from) {
        return (new Date(from + 'T00:00:00').getDay() - WEEK_START_DAY + 7) % 7;
    }
    // daily visits keyed by ISO date -> array indexed by day-of-period (0 = first day), zero-filled.
    function dailySeries(map, from, to) {
        const start = new Date(from + 'T00:00:00'), end = new Date(to + 'T00:00:00');
        const n = Math.max(1, Math.round((end - start) / 86400000) + 1);
        const arr = new Array(n).fill(0);
        Object.keys(map || {}).forEach(iso => {
            const idx = Math.round((new Date(iso + 'T00:00:00') - start) / 86400000);
            if (idx >= 0 && idx < n) arr[idx] += Number(map[iso] || 0);
        });
        return arr;
    }

    /* ══════════════════════════════════════════════════════════════════
     * buildPayloadFromCompare(lastCompare, helpers)
     * Convention: Period A = CURRENT period, Period B = PREVIOUS period.
     * ══════════════════════════════════════════════════════════════════ */
    function buildPayloadFromCompare(lastCompare, helpers) {
        const { mA, mB, wdA, wdB, fromA, toA, fromB, toB } = lastCompare;
        const adm = lastCompare.adm || null;
        const deptName = helpers.deptName;
        const computeWorkingDays = helpers.computeWorkingDays;

        const deptWdA = name => computeWorkingDays(name, fromA, toA);
        const deptWdB = name => computeWorkingDays(name, fromB, toB);

        function byName(metrics) {
            const map = {};
            (metrics.deptList || []).forEach(d => {
                const nm = deptName ? deptName(d.id) : d.name;
                if (!map[nm]) map[nm] = { revenue: 0, directRevenue: 0, patients: 0, visitsRaw: 0, catBreakdown: [], endoValue: 0, endoPatients: 0, daily: {}, dailyRev: {} };
                map[nm].revenue += Number(d.revenue || 0);
                map[nm].directRevenue += Number(d.directRevenue ?? d.revenueExcludingEconomy ?? d.ownRevenue ?? d.directRev ?? d.revenue ?? 0);
                map[nm].patients += Number(d.patients || 0);
                map[nm].endoValue += Number((d.endo && d.endo.value) || 0);
                map[nm].endoPatients += Number((d.endo && d.endo.patients) || 0);
                map[nm].visitsRaw += Object.values(d.dailyPats || {}).reduce((s, v) => s + Number(v || 0), 0);
                Object.entries(d.dailyPats || {}).forEach(([iso, v]) => { map[nm].daily[iso] = (map[nm].daily[iso] || 0) + Number(v || 0); });
                Object.entries(d.dailyRev || {}).forEach(([iso, v]) => { map[nm].dailyRev[iso] = (map[nm].dailyRev[iso] || 0) + Number(v || 0); });
                map[nm].catBreakdown.push(...toCategoryRows(d.catBreakdown));
            });
            return map;
        }
        const aByName = byName(mA);
        const bByName = byName(mB);

        const departments = PPTX_DEPT_SLIDES.map(cfg => {
            let aRev = 0, bRev = 0, aDirectRev = 0, bDirectRev = 0, aPatients = 0, bPatients = 0;
            let aVisitsRaw = 0, bVisitsRaw = 0;
            let aEndoV = 0, bEndoV = 0, aEndoP = 0, bEndoP = 0;
            let aCats = [], bCats = [];
            let aDaily = {}, bDaily = {}, aDailyRev = {}, bDailyRev = {};
            let wA = null, wB = null;
            cfg.matchNames.forEach(nm => {
                const a = aByName[nm], b = bByName[nm];
                if (a) {
                    aRev += a.revenue; aDirectRev += a.directRevenue; aPatients += a.patients; aVisitsRaw += a.visitsRaw; aEndoV += a.endoValue; aEndoP += a.endoPatients; aCats.push(...a.catBreakdown);
                    Object.entries(a.daily).forEach(([k, v]) => { aDaily[k] = (aDaily[k] || 0) + v; });
                    Object.entries(a.dailyRev).forEach(([k, v]) => { aDailyRev[k] = (aDailyRev[k] || 0) + v; });
                }
                if (b) {
                    bRev += b.revenue; bDirectRev += b.directRevenue; bPatients += b.patients; bVisitsRaw += b.visitsRaw; bEndoV += b.endoValue; bEndoP += b.endoPatients; bCats.push(...b.catBreakdown);
                    Object.entries(b.daily).forEach(([k, v]) => { bDaily[k] = (bDaily[k] || 0) + v; });
                    Object.entries(b.dailyRev).forEach(([k, v]) => { bDailyRev[k] = (bDailyRev[k] || 0) + v; });
                }
                if (wA === null) wA = deptWdA(nm);
                if (wB === null) wB = deptWdB(nm);
            });
            wA = wA || wdA; wB = wB || wdB;
            let admissions = null;
            if (cfg.kind === 'bmt') {
                admissions = { avgStay: {
                    current: adm && adm.bmtA ? adm.bmtA.avgStayDays : null,
                    previous: adm && adm.bmtB ? adm.bmtB.avgStayDays : null,
                } };
            } else if (cfg.kind === 'icu') {
                const pick = (o, k) => (o ? (k ? (o[k] ? o[k].pct : null) : o.pct) : null);
                admissions = {
                    total:   { current: pick(adm && adm.icuA), previous: pick(adm && adm.icuB) },
                    state:   { current: pick(adm && adm.icuCatA, 'state'), previous: pick(adm && adm.icuCatB, 'state') },
                    private: { current: pick(adm && adm.icuCatA, 'private'), previous: pick(adm && adm.icuCatB, 'private') },
                    elapsedDays: adm && adm.icuA ? adm.icuA.elapsedDays : null,
                    daysInMonth: adm && adm.icuA ? adm.icuA.daysInMonth : null,
                };
            }
            const outInfo = metrics => {
                const res = { count: 0, value: 0, months: [] };
                ((metrics.outliers && metrics.outliers.byDept) || []).forEach(o => {
                    const nm = deptName ? deptName(o.id) : o.name;
                    if (!cfg.matchNames.includes(nm)) return;
                    res.count += o.count; res.value += o.value;
                    Object.keys(o.months || {}).forEach(mo => { if (!res.months.includes(mo)) res.months.push(mo); });
                });
                res.months.sort();
                return res;
            };
            const oc = outInfo(mA), op = outInfo(mB);
            const dailyCur = dailySeries(aDaily, fromA, toA), dailyPrev = dailySeries(bDaily, fromB, toB);
            const dailyRevCur = dailySeries(aDailyRev, fromA, toA), dailyRevPrev = dailySeries(bDailyRev, fromB, toB);
            const hasDailyRev = (dailyRevCur.some(v => v > 0) || dailyRevPrev.some(v => v > 0));
            const hasDaily = (dailyCur.some(v => v > 0) || dailyPrev.some(v => v > 0));
            return {
                name: cfg.key,
                kind: cfg.kind || null,
                endo: (aEndoV > 0 || bEndoV > 0) ? { current: { value: aEndoV, patients: aEndoP }, previous: { value: bEndoV, patients: bEndoP } } : null,
                outliers: (!lastCompare._isEx && (oc.count || op.count)) ? { current: oc, previous: op, viaEconomy: null } : null,
                exSummary: null,
                admissions,
                dailyVisits: hasDaily ? { current: dailyCur, previous: dailyPrev, revenueCurrent: hasDailyRev ? dailyRevCur : null, revenuePrevious: hasDailyRev ? dailyRevPrev : null, offsetCurrent: weekOffset(fromA), offsetPrevious: weekOffset(fromB) } : null,
                visitsPerWd: { current: aVisitsRaw / wA, previous: bVisitsRaw / wB },
                revenuePerWd: { current: aRev / wA, previous: bRev / wB },
                totalPeriodRevenue: { current: aRev, previous: bRev },
                directRevenuePerWd: { current: (cfg.key === 'Private (Economic)' ? 0 : aDirectRev / wA), previous: (cfg.key === 'Private (Economic)' ? 0 : bDirectRev / wB) },
                directPeriodRevenue: { current: (cfg.key === 'Private (Economic)' ? 0 : aDirectRev), previous: (cfg.key === 'Private (Economic)' ? 0 : bDirectRev) },
                patients: { current: aPatients, previous: bPatients },
                categoryBreakdown: { current: normalizeCategories(aCats), previous: normalizeCategories(bCats) },
            };
        });

        // ── Outliers: same builder re-run on the dashboard's pre-computed "excluding outliers" metrics ──
        const isEx = !!lastCompare._isEx;
        const hasOut = !isEx && ((mA.outliers && mA.outliers.count) || (mB.outliers && mB.outliers.count));
        const excl = hasOut
            ? buildPayloadFromCompare({ ...lastCompare, mA: mA.ex || mA, mB: mB.ex || mB, _isEx: true }, helpers)
            : null;
        if (excl) {
            departments.forEach(d => {
                const ed = excl.departments.find(x => x.name === d.name);
                if (!ed) return;
                const dC = d.totalPeriodRevenue.current - ed.totalPeriodRevenue.current;
                const dP = d.totalPeriodRevenue.previous - ed.totalPeriodRevenue.previous;
                const direct = d.outliers ? d.outliers : null;
                const viaC = Math.max(0, dC - (direct ? direct.current.value : 0));
                const viaP = Math.max(0, dP - (direct ? direct.previous.value : 0));
                if (!direct && (viaC > 0.5 || viaP > 0.5)) {
                    d.outliers = { current: { count: 0, value: 0, months: [] }, previous: { count: 0, value: 0, months: [] }, viaEconomy: { current: viaC, previous: viaP } };
                } else if (direct && (viaC > 0.5 || viaP > 0.5)) {
                    direct.viaEconomy = { current: viaC, previous: viaP };
                }
                if (d.outliers) d.exSummary = { revenuePerWd: ed.revenuePerWd, totalPeriodRevenue: ed.totalPeriodRevenue, visitsPerWd: ed.visitsPerWd };
            });
        }
        const outlierSummary = hasOut ? {
            threshold: OUTLIER_THRESHOLD,
            current:  { count: (mA.outliers && mA.outliers.count) || 0, value: (mA.outliers && mA.outliers.value) || 0, months: monthsOf(mA) },
            previous: { count: (mB.outliers && mB.outliers.count) || 0, value: (mB.outliers && mB.outliers.value) || 0, months: monthsOf(mB) },
        } : null;

        // ── Economy: comparison BY SERVICE TYPE — per-working-day normalization only ──
        const econName = 'الاقتصادي';
        const econWdA = deptWdA(econName) || wdA, econWdB = deptWdB(econName) || wdB;
        const svcA = mA.econSvcList || [], svcB = mB.econSvcList || [];
        const svcNames = [...new Set([...svcA, ...svcB].map(x => x.service))];
        const economyServiceTypes = svcNames.length ? {
            wdCurrent: econWdA, wdPrevious: econWdB,
            rows: svcNames.map(sv => {
                const ra = svcA.find(x => x.service === sv), rb = svcB.find(x => x.service === sv);
                const dv = {};
                [ra, rb].forEach(r => r && r.depts.forEach(d => { dv[d.name] = (dv[d.name] || 0) + d.value; }));
                const depts = Object.entries(dv).sort((a, b) => b[1] - a[1]).map(e => e[0]);
                return { service: sv, depts, current: (ra ? ra.value : 0) / econWdA, previous: (rb ? rb.value : 0) / econWdB,
                         currentTotal: ra ? ra.value : 0, previousTotal: rb ? rb.value : 0 };
            }).sort((a, b) => Math.max(b.current, b.previous) - Math.max(a.current, a.previous)),
        } : null;

        const avgRevA = mA.totalRevenue / wdA, avgRevB = mB.totalRevenue / wdB;
        const avgVisitsA = (mA.totalVisits || 0) / wdA, avgVisitsB = (mB.totalVisits || 0) / wdB;
        const avgPatsA = mA.totalPatients / wdA, avgPatsB = mB.totalPatients / wdB;
        const categoriesA = normalizeCategories(mA.catList || mA.categories || mA.financialCategories || []);
        const categoriesB = normalizeCategories(mB.catList || mB.categories || mB.financialCategories || []);
        const directDepartments = departments.filter(d => d.name !== 'Private (Economic)');

        return {
            monthLabelCurrent: monthLabel(fromA),
            monthLabelPrevious: monthLabel(fromB),
            subtitleCurrent: `${dayRangeLabel(fromA, toA)} | ${wdA} Working Days`,
            subtitlePrevious: `${dayRangeLabel(fromB, toB)} | ${wdB} Working Days`,
            kpiSummary: {
                totalRevenue: { current: mA.totalRevenue, previous: mB.totalRevenue },
                revenuePerWd: { current: avgRevA, previous: avgRevB },
                totalVisits: { current: mA.totalVisits || 0, previous: mB.totalVisits || 0 },
                visitsPerWd: { current: avgVisitsA, previous: avgVisitsB },
                totalPatients: { current: mA.totalPatients, previous: mB.totalPatients },
                patientsPerWd: { current: avgPatsA, previous: avgPatsB },
            },
            departments,
            directDepartments,
            outlierSummary,
            hasPresentedOutliers: departments.some(d => !!d.outliers),
            excl,
            economyServiceTypes,
            categoryBreakdown: { current: categoriesA, previous: categoriesB },
            wdCurrent: wdA,
            wdPrevious: wdB,
            directWdCurrent: wdA,
            directWdPrevious: wdB,
        };
    }

    function toCategoryRows(rows) {
        if (Array.isArray(rows)) return rows;
        if (rows && typeof rows === 'object') return Object.entries(rows).map(([name, value]) => ({ name, ...(value || {}) }));
        return [];
    }
    function normalizeCategories(rows) {
        const out = {};
        toCategoryRows(rows).forEach(r => {
            const name = String(r.name ?? r.category ?? r.categoryName ?? r.financialCategory ?? r.type ?? 'Unclassified');
            const prev = out[name] || { name, patients: 0, revenue: 0, directRevenue: 0 };
            prev.patients += Number(r.patients ?? r.patientCount ?? r.count ?? 0);
            prev.revenue += Number(r.revenue ?? r.totalRevenue ?? r.amount ?? 0);
            prev.directRevenue += Number(r.directRevenue ?? r.revenue ?? r.totalRevenue ?? r.amount ?? 0);
            out[name] = prev;
        });
        return Object.values(out).sort((a, b) => b.revenue - a.revenue);
    }

    /* ══════════════════════════════════════════════════════════════════
     * DESIGN-SYSTEM PRIMITIVES
     * Every slide is assembled from these — nothing below positions a
     * shape with a hand-typed coordinate except through the grid `L`.
     * ══════════════════════════════════════════════════════════════════ */
    const T = (o) => Object.assign({ fontFace: 'Arial', isTextBox: true, margin: 0 }, o);   // text defaults
    const shadow = () => ({ type: 'outer', color: '000000', opacity: 0.12, blur: 6, offset: 2, angle: 90 }); // fresh object per call

    function newSlide(pptx) { return pptx.addSlide({ masterName: MASTER_CONTENT }); }

    function addHeader(slide, title, subtitle) {
        slide.addText(title, T({
            x: L.MX, y: L.TITLE_Y, w: L.CW, h: L.TITLE_H, fontSize: title.length > 52 ? 24 : 28,
            bold: true, color: COLORS.teal, valign: 'middle', fit: 'shrink',
        }));
        if (subtitle) slide.addText(subtitle, T({
            x: L.MX, y: L.SUB_Y, w: L.CW, h: L.SUB_H, fontSize: 14, color: COLORS.tealSubtle, valign: 'middle',
        }));
    }

    /* Change descriptor -> pill colours */
    function changeInfo(current, previous, fmt) {
        if (current == null || previous == null) return { text: '—', kind: 'neutral' };
        if (fmt === 'pct') {
            const d = current - previous;
            return { text: `${d >= 0 ? '\u25B2' : '\u25BC'} ${d >= 0 ? '+' : ''}${d.toFixed(1)} pp`, kind: d >= 0 ? 'up' : 'down' };
        }
        const { pct, label } = pctChange(current, previous);
        if (pct === null) return { text: label, kind: 'neutral' };
        return { text: `${pct >= 0 ? '\u25B2' : '\u25BC'} ${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%`, kind: pct >= 0 ? 'up' : 'down' };
    }
    function pillColors(kind) {
        if (kind === 'up') return { fill: COLORS.upBg, text: COLORS.upText };
        if (kind === 'down') return { fill: COLORS.downBg, text: COLORS.downText };
        return { fill: COLORS.neutralBg, text: COLORS.neutralText };
    }
    function addPill(pptx, slide, x, y, w, h, ch, fontSize, forceNeutral) {
        const c = pillColors(forceNeutral ? 'neutral' : ch.kind);
        slide.addText(ch.text, {
            shape: pptx.ShapeType.roundRect, rectRadius: h / 2, x, y, w, h,
            fill: { color: c.fill }, line: { type: 'none' },
            fontFace: 'Arial', fontSize, bold: true, color: c.text, align: 'center', valign: 'middle', margin: 0,
        });
    }
    function fmtValue(v, fmt) {
        if (v == null) return '—';
        if (fmt === 'pct') return `${fmt1(v)}%`;
        if (fmt === '1dp' || fmt === 'days') return fmt1(v);
        return fmtInt(v);
    }

    /* KPI card — regular (h >= 1.9) or compact (h < 1.9) geometry. */
    function addCard(pptx, slide, o) {
        const { x, y, w, h } = o;
        const compact = h < 1.9, pad = 0.28;
        const ch = changeInfo(o.current, o.previous, o.fmt);
        const prevText = o.previous == null ? 'no data in ' + o.previousMonth
            : (o.fmt === 'days' ? `${fmtValue(o.previous, o.fmt)} days in ${o.previousMonth}` : `${fmtValue(o.previous, o.fmt)} in ${o.previousMonth}`);
        slide.addShape(pptx.ShapeType.roundRect, {
            x, y, w, h, rectRadius: 0.08, fill: { color: COLORS.cardBg }, line: { color: COLORS.border, width: 0.75 }, shadow: shadow(),
        });
        if (!compact) {
            const pillH = 0.38, pillY = y + h - 0.18 - pillH;
            const prevH = 0.32, prevY = pillY - 0.04 - prevH;
            const valY = y + 0.5, valH = Math.max(0.5, prevY - valY);
            slide.addText(o.label, T({ x: x + pad, y: y + 0.18, w: w - 2 * pad, h: 0.3, fontSize: 13, bold: true, color: COLORS.tealSubtle, valign: 'middle' }));
            slide.addText(fmtValue(o.current, o.fmt), T({ x: x + pad, y: valY, w: w - 2 * pad, h: valH, fontSize: valH >= 0.9 ? 34 : 28, bold: true, color: COLORS.teal, valign: 'middle' }));
            slide.addText(prevText, T({ x: x + pad, y: prevY, w: w - 2 * pad, h: prevH, fontSize: 12, color: COLORS.gray, valign: 'middle' }));
            addPill(pptx, slide, x + pad, pillY, 1.6, pillH, ch, 13, o.neutral);
        } else {
            const rowH = 0.32, rowY = y + h - 0.16 - rowH, pillW = 1.25;
            slide.addText(o.label, T({ x: x + pad, y: y + 0.14, w: w - 2 * pad, h: 0.3, fontSize: 12, bold: true, color: COLORS.tealSubtle, valign: 'middle' }));
            slide.addText(fmtValue(o.current, o.fmt), T({ x: x + pad, y: y + 0.46, w: w - 2 * pad, h: rowY - (y + 0.46) - 0.02, fontSize: 26, bold: true, color: COLORS.teal, valign: 'middle' }));
            slide.addText(prevText, T({ x: x + pad, y: rowY, w: w - 2 * pad - pillW - 0.1, h: rowH, fontSize: 11, color: COLORS.gray, valign: 'middle' }));
            addPill(pptx, slide, x + w - pad - pillW, rowY, pillW, rowH, ch, 12, o.neutral);
        }
    }

    /* Row of up to 3 equal cards on the grid. */
    function addCardRow(pptx, slide, cards, y, h, opts) {
        opts = opts || {};
        const n = cards.length;
        const rowW = n * CARD_W + (n - 1) * L.GAP;
        const x0 = opts.align === 'left' ? L.MX : L.MX + (L.CW - rowW) / 2;
        cards.forEach((c, i) => addCard(pptx, slide, Object.assign({}, c, { x: x0 + i * (CARD_W + L.GAP), y, w: CARD_W, h })));
    }

    /* White panel with a title; returns the inner content rectangle. */
    function addPanel(pptx, slide, x, y, w, h, title, opts) {
        opts = opts || {};
        const dark = !!opts.dark;
        slide.addShape(pptx.ShapeType.roundRect, {
            x, y, w, h, rectRadius: 0.08,
            fill: { color: dark ? COLORS.teal : COLORS.cardBg }, line: { color: dark ? COLORS.teal : COLORS.border, width: 0.75 },
            shadow: dark ? undefined : shadow(),
        });
        if (title) slide.addText(title, T({ x: x + 0.25, y: y + 0.16, w: w - 0.5, h: 0.32, fontSize: 14, bold: true, color: dark ? 'FFFFFF' : COLORS.teal, valign: 'middle' }));
        return { x: x + 0.25, y: y + (title ? 0.55 : 0.25), w: w - 0.5, h: h - (title ? 0.55 : 0.25) - 0.15 };
    }

    /* Full-width message banner (warning / info). Text sits in its own box on the same coordinates. */
    function addBanner(pptx, slide, y, h, runs, kind) {
        const warn = kind !== 'info';
        slide.addShape(pptx.ShapeType.roundRect, {
            x: L.MX, y, w: L.CW, h, rectRadius: 0.06,
            fill: { color: warn ? COLORS.warnBg : COLORS.infoBg }, line: { color: warn ? COLORS.warnLine : COLORS.infoLine, width: 0.75 },
        });
        slide.addText(runs, T({ x: L.MX + 0.25, y, w: L.CW - 0.5, h, fontSize: 12, color: warn ? COLORS.warnText : COLORS.upText, valign: 'middle' }));
    }

    /* Native table with the deck's table style. `rows` = array of arrays of strings / {text, color, bold}.
     * First row is the header. colW must sum to w. */
    function addStyledTable(slide, rows, o) {
        const fontSize = o.fontSize || 11;
        const data = rows.map((row, ri) => row.map((cell, ci) => {
            const c = (cell && typeof cell === 'object') ? cell : { text: cell };
            const align = (o.align && o.align[ci]) || (ci === 0 ? 'left' : 'right');
            if (ri === 0) {
                return { text: String(c.text), options: { bold: true, color: 'FFFFFF', fill: { color: COLORS.tableHeaderBg }, align, valign: 'middle', fontSize } };
            }
            const isTotal = o.totalRow && ri === rows.length - 1;
            return { text: String(c.text), options: {
                color: c.color || (ci === 0 ? COLORS.teal : COLORS.gray),
                bold: c.bold != null ? c.bold : (ci === 0 || isTotal),
                fill: { color: isTotal ? 'D5ECE5' : (ri % 2 === 0 ? COLORS.tableRowAlt : 'FFFFFF') },
                align, valign: 'middle', fontSize,
            } };
        }));
        slide.addTable(data, {
            x: o.x, y: o.y, w: o.w, colW: o.colW, rowH: o.rowH, fontFace: 'Arial', fontSize,
            border: { type: 'solid', pt: 0.5, color: COLORS.tableLine }, margin: o.margin || [0, 0.08, 0, 0.08],
        });
    }
    const ch2cell = (cur, prev) => { const p = pctCell(cur, prev); return { text: p.text, color: p.color, bold: true }; };

    /* ══════════════════════════════════════════════════════════════════
     * SLIDES
     * ══════════════════════════════════════════════════════════════════ */
    function addTitleSlide(pptx, payload) {
        const slide = pptx.addSlide({ masterName: MASTER_DARK });
        slide.addText('GUSTAVE ROUSSY INTERNATIONAL — EGYPT', T({ x: L.MX + 0.1, y: 1.35, w: L.CW - 0.2, h: 0.4, fontSize: 14, bold: true, color: 'A9C4CC', charSpacing: 2, valign: 'middle' }));
        slide.addText(`${payload.monthLabelCurrent} Revenue & Volume Review`, T({ x: L.MX + 0.1, y: 1.8, w: L.CW - 0.2, h: 1.0, fontSize: 40, bold: true, color: 'FFFFFF', valign: 'middle' }));
        slide.addText('Executive Departmental Performance Comparison', T({ x: L.MX + 0.1, y: 2.8, w: L.CW - 0.2, h: 0.45, fontSize: 18, color: 'CBD9DC', valign: 'middle' }));

        const boxY = 3.85, boxH = 1.15, boxW = 5.6, gap = 0.4;
        [
            { x: L.MX + 0.1, label: 'COMPARISON PERIOD', value: payload.subtitlePrevious },
            { x: L.MX + 0.1 + boxW + gap, label: 'CURRENT PERIOD', value: payload.subtitleCurrent },
        ].forEach(b => {
            slide.addShape(pptx.ShapeType.roundRect, { x: b.x, y: boxY, w: boxW, h: boxH, rectRadius: 0.08, fill: { color: '15414F' }, line: { color: '2B5F6C', width: 1 } });
            slide.addText(b.label, T({ x: b.x + 0.3, y: boxY + 0.18, w: boxW - 0.6, h: 0.3, fontSize: 12, bold: true, color: '9FC2C9', charSpacing: 1, valign: 'middle' }));
            slide.addText(b.value, T({ x: b.x + 0.3, y: boxY + 0.52, w: boxW - 0.6, h: 0.45, fontSize: 17, bold: true, color: 'FFFFFF', valign: 'middle' }));
        });

        slide.addText('Daily operational metrics (Visits and Revenue per Working Day) are normalized by actual working-day counts for a like-for-like comparison. Total Period Revenue reflects absolute financial output.',
            T({ x: L.MX + 0.1, y: 5.4, w: 11.2, h: 0.7, fontSize: 12, italic: true, color: '9DB6BB', valign: 'top' }));
        slide.addText('GUSTAVE ROUSSY', T({ x: L.MX + 0.1, y: L.FOOT_Y, w: 4, h: 0.3, fontSize: 12, bold: true, color: 'FFFFFF', valign: 'middle' }));
    }

    function addThankYouSlide(pptx) {
        const slide = pptx.addSlide({ masterName: MASTER_DARK });
        slide.addText('Thank you', T({ x: 0, y: 3.0, w: L.W, h: 1.0, align: 'center', fontSize: 36, color: 'FFFFFF', valign: 'middle' }));
        slide.addText('GUSTAVE ROUSSY Interanational Egypt', T({ x: 0, y: 4.05, w: L.W, h: 0.4, align: 'center', fontSize: 14, bold: true, color: 'A9C4CC', charSpacing: 2, valign: 'middle' }));
    }

    function outlierBannerRuns(lead, rest) {
        return [{ text: lead + '  ', options: { bold: true } }, { text: rest }];
    }

    function addKpiSlide(pptx, payload, opts) {
        opts = opts || {};
        const slide = newSlide(pptx);
        const k = payload.kpiSummary, pm = payload.monthLabelPrevious;
        addHeader(slide, opts.exMode ? 'Executive KPI Summary — Excluding Outliers' : 'Executive KPI Summary',
            `${pm} vs ${payload.monthLabelCurrent} — normalized per working day`);

        const os = opts.outlierSummary || payload.outlierSummary;
        let gridY = L.TOP;
        if (os) {
            const body = bothPeriodsText(payload, os);
            const runs = opts.exMode
                ? outlierBannerRuns('Outliers removed.', `Entries above ${fmtInt(OUTLIER_THRESHOLD)} EGP (bone marrow excluded) were removed from both periods — ${body}.`)
                : outlierBannerRuns('Outliers included.', `These figures include entries above ${fmtInt(OUTLIER_THRESHOLD)} EGP (bone marrow excluded) — ${body}.${payload.hasPresentedOutliers ? ' The next slide shows the figures without them.' : ''}`);
            addBanner(pptx, slide, L.TOP - 0.05, 0.7, runs, opts.exMode ? 'info' : 'warn');
            gridY = L.TOP + 0.8;
        }
        const cardH = (L.BOT - gridY - L.GAP) / 2;
        const mk = (label, kk, fmt) => ({ label, current: kk.current, previous: kk.previous, previousMonth: pm, fmt });
        addCardRow(pptx, slide, [
            mk('Total Revenue (EGP)', k.totalRevenue, 'int'), mk('Revenue / Working Day', k.revenuePerWd, 'int'), mk('Total Visits', k.totalVisits, 'int'),
        ], gridY, cardH);
        addCardRow(pptx, slide, [
            mk('Visits / Working Day', k.visitsPerWd, '1dp'), mk('Unique Patients', k.totalPatients, 'int'), mk('Patients / Working Day', k.patientsPerWd, '1dp'),
        ], gridY + cardH + L.GAP, cardH);
    }

    /* ── Panels used under the cards of a department slide ─────────── */
    function drawEndoPanel(pptx, slide, payload, dept, x, y, w, h) {
        const e = dept.endo, pm = payload.monthLabelPrevious, cm = payload.monthLabelCurrent;
        const r = addPanel(pptx, slide, x, y, w, h, 'Endoscopy (مناظير)');
        const share = dept.totalPeriodRevenue.current > 0 ? e.current.value / dept.totalPeriodRevenue.current * 100 : 0;
        slide.addText(fmtInt(e.current.value), T({ x: r.x, y: r.y, w: r.w, h: 0.55, fontSize: 28, bold: true, color: COLORS.endoText, valign: 'middle' }));
        slide.addText(`EGP in ${cm} · ${fmtInt(e.current.patients)} patient${e.current.patients === 1 ? '' : 's'}`, T({ x: r.x, y: r.y + 0.58, w: r.w, h: 0.28, fontSize: 12, color: COLORS.gray, valign: 'middle' }));
        slide.addText(`${fmt1(share)}% of department revenue`, T({ x: r.x, y: r.y + 0.88, w: r.w, h: 0.28, fontSize: 12, bold: true, color: COLORS.endoText, valign: 'middle' }));
        slide.addText(`${pm}: ${fmtInt(e.previous.value)} EGP`, T({ x: r.x, y: r.y + 1.2, w: r.w, h: 0.26, fontSize: 11, color: COLORS.gray, valign: 'middle' }));
        slide.addText(`${fmtInt(e.previous.patients)} patient${e.previous.patients === 1 ? '' : 's'} in ${pm}`, T({ x: r.x, y: r.y + 1.46, w: r.w, h: 0.26, fontSize: 11, color: COLORS.gray, valign: 'middle' }));
    }

    function drawOutlierPanel(pptx, slide, payload, dept, x, y, w, h) {
        const o = dept.outliers, pm = payload.monthLabelPrevious, cm = payload.monthLabelCurrent;
        const r = addPanel(pptx, slide, x, y, w, h, dept.exMode ? 'Outliers removed' : `Outliers (> ${fmtInt(OUTLIER_THRESHOLD)} EGP)`);
        const rows = [
            ['', pm, cm],
            ['Entries', o.previous.count ? String(o.previous.count) : 'none', o.current.count ? String(o.current.count) : 'none'],
            ['Value', o.previous.count ? fmtInt(o.previous.value) : '—', o.current.count ? fmtInt(o.current.value) : '—'],
        ];
        const v = o.viaEconomy;
        if (v && (v.current > 0.5 || v.previous > 0.5)) rows.push(['Via Economy*', v.previous > 0.5 ? fmtInt(v.previous) : '—', v.current > 0.5 ? fmtInt(v.current) : '—']);
        const rowH = 0.33;
        addStyledTable(slide, rows, { x: r.x, y: r.y, w: r.w, colW: [r.w * 0.38, r.w * 0.31, r.w * 0.31], rowH, fontSize: 11 });
        const viaOn = v && (v.current > 0.5 || v.previous > 0.5);
        const noteY = r.y + rows.length * rowH + 0.07;
        if (viaOn && r.y + r.h - noteY >= 0.3) {
            slide.addText('* Outlier revenue attributed to this department through Private (Economic).', T({ x: r.x, y: noteY, w: r.w, h: r.y + r.h - noteY, fontSize: 10, italic: true, color: COLORS.gray, valign: 'top' }));
        } else if (!viaOn && r.y + r.h - noteY >= 0.3) {
            slide.addText(`Single entries above ${fmtInt(OUTLIER_THRESHOLD)} EGP; bone marrow excluded.`, T({ x: r.x, y: noteY, w: r.w, h: r.y + r.h - noteY, fontSize: 10, italic: true, color: COLORS.gray, valign: 'top' }));
        }
    }

    function drawExclusionPanel(pptx, slide, payload, dept, x, y, w, h) {
        const ex = dept.exSummary, pm = abbr(payload.monthLabelPrevious), cm = abbr(payload.monthLabelCurrent);
        const r = addPanel(pptx, slide, x, y, w, h, 'If outliers were excluded');
        const row = (label, p, fmt) => [label, fmt(p.previous), fmt(p.current), ch2cell(p.current, p.previous)];
        const rows = [['Metric', pm, cm, 'Change'], row('Rev / WD', ex.revenuePerWd, fmtInt), row('Revenue', ex.totalPeriodRevenue, fmtInt)];
        if (!dept.kind) rows.push(row('Visits / WD', ex.visitsPerWd, fmt1));
        const rowH = 0.33;
        addStyledTable(slide, rows, { x: r.x, y: r.y, w: r.w, colW: [r.w * 0.25, r.w * 0.265, r.w * 0.265, r.w * 0.22], rowH, fontSize: 11 });
        if (r.h - rows.length * rowH >= 0.35) slide.addText('Full comparison on the next slide.', T({ x: r.x, y: r.y + rows.length * rowH + 0.08, w: r.w, h: 0.28, fontSize: 10, italic: true, color: COLORS.gray, valign: 'top' }));
    }

    function drawMethodPanel(pptx, slide, payload, dept, x, y, w, h) {
        const r = addPanel(pptx, slide, x, y, w, h, 'How to read this slide');
        slide.addText(`Every entry above ${fmtInt(OUTLIER_THRESHOLD)} EGP (bone marrow excluded) is removed from BOTH periods. Revenue, patients, financial categories and Economy attribution are then recomputed and normalized per working day, so the comparison stays like-for-like.`,
            T({ x: r.x, y: r.y, w: r.w, h: r.h, fontSize: 12, color: COLORS.gray, valign: 'top' }));
    }

    /* Weekday-aligned daily curves. Visits (primary axis, solid line + circle markers) and revenue
     * (secondary axis, dashed line + diamond markers), previous vs current period. Column k is the same
     * weekday in both periods. Revenue = DIRECT daily revenue (Economy attribution has no daily split). */
    function drawDailyChartPanel(pptx, slide, payload, dept, x, y, w, h) {
        const pm = payload.monthLabelPrevious, cm = payload.monthLabelCurrent;
        const d = dept.dailyVisits;
        const hasRev = !!(d.revenueCurrent && d.revenuePrevious);
        const r = addPanel(pptx, slide, x, y, w, h, `Daily ${hasRev ? 'visits & revenue' : 'visits'} — ${pm} vs ${cm} (aligned by weekday)`);
        const offC = d.offsetCurrent || 0, offP = d.offsetPrevious || 0;
        const first = Math.min(offC, offP);                        // drop empty leading columns
        const last = Math.max(offC + d.current.length, offP + d.previous.length);
        const labels = Array.from({ length: last - first }, (_, i) => WEEKDAY_ABBR[(WEEK_START_DAY + first + i) % 7]);
        const place = (arr, off) => labels.map((_, i) => { const j = first + i - off; return (j >= 0 && j < arr.length) ? arr[j] : null; });
        const box = { x: r.x - 0.05, y: r.y - 0.1, w: r.w + 0.1, h: r.h + 0.15 };
        const font = { catAxisLabelFontFace: 'Arial', catAxisLabelFontSize: 8, catAxisLabelColor: COLORS.gray, valAxisLabelFontFace: 'Arial', valAxisLabelFontSize: 10, valAxisLabelColor: COLORS.gray };
        const legend = { showLegend: true, legendPos: 't', legendFontFace: 'Arial', legendFontSize: 10, legendColor: COLORS.gray };
        const visitsSeries = [
            { name: `Visits — ${pm}`, labels, values: place(d.previous, offP) },
            { name: `Visits — ${cm}`, labels, values: place(d.current, offC) },
        ];
        if (!hasRev) {
            slide.addChart(pptx.charts.LINE, visitsSeries, Object.assign({}, box, font, legend, {
                chartColors: [COLORS.grayLight, COLORS.teal], lineSize: 2.5, lineDataSymbol: 'circle', lineDataSymbolSize: 5,
                valAxisLabelFormatCode: '#,##0', valGridLine: { color: 'E3EBEB', size: 0.5 }, catGridLine: { style: 'solid', color: 'EEF3F3', size: 0.5 },
            }));
            return;
        }
        const revSeries = [
            { name: `Revenue — ${pm}`, labels, values: place(d.revenuePrevious, offP) },
            { name: `Revenue — ${cm}`, labels, values: place(d.revenueCurrent, offC) },
        ];
        slide.addChart([
            { type: pptx.charts.LINE, data: visitsSeries, options: { chartColors: [COLORS.grayLight, COLORS.teal], lineSize: 2.25, lineDash: 'solid', lineDataSymbol: 'circle', lineDataSymbolSize: 5 } },
            { type: pptx.charts.LINE, data: revSeries, options: { chartColors: ['E8C27A', 'C2410C'], lineSize: 1.75, lineDash: 'dash', lineDataSymbol: 'diamond', lineDataSymbolSize: 6, secondaryValAxis: true, secondaryCatAxis: true } },
        ], Object.assign({}, box, font, legend, {
            valAxes: [
                { showValAxisTitle: true, valAxisTitle: 'Visits', valAxisTitleFontSize: 9, valAxisTitleColor: COLORS.teal, valAxisLabelFormatCode: '#,##0', valGridLine: { color: 'E3EBEB', size: 0.5 } },
                { showValAxisTitle: true, valAxisTitle: 'Revenue (EGP)', valAxisTitleFontSize: 9, valAxisTitleColor: 'C2410C', valAxisLabelFormatCode: '#,##0', valAxisLabelColor: 'C2410C', valGridLine: { style: 'none' } },
            ],
            catAxes: [{ catAxisLabelFontSize: 8 }, { catAxisHidden: true }],
            catGridLine: { style: 'solid', color: 'EEF3F3', size: 0.5 },
        }));
    }

    /* Lays out a list of panel specs side by side in the band [y, y+h]. */
    function addPanelBand(slide, specs, y, h) {
        if (specs.length === 1) { specs[0].draw(L.MX, y, CARD_W, h); return; }   // a lone panel keeps card width, aligned with the first card
        const total = L.CW - L.GAP * (specs.length - 1), sum = specs.reduce((s, p) => s + p.weight, 0);
        let x = L.MX;
        specs.forEach(p => { const w = total * p.weight / sum; p.draw(x, y, w, h); x += w + L.GAP; });
    }

    function addDeptSlide(pptx, payload, dept) {
        const slide = newSlide(pptx);
        const pm = payload.monthLabelPrevious, cm = payload.monthLabelCurrent;
        const icu = dept.kind === 'icu' && dept.admissions, bmt = dept.kind === 'bmt' && dept.admissions;
        let sub = `Performance comparison: ${pm} vs ${cm}`;
        if (icu && dept.admissions.elapsedDays && dept.admissions.daysInMonth && dept.admissions.elapsedDays < dept.admissions.daysInMonth) {
            sub += ` · ${cm} counted month-to-date (${dept.admissions.elapsedDays} of ${dept.admissions.daysInMonth} days)`;
        }
        addHeader(slide, dept.exMode ? `${dept.name} — Excluding Outliers` : dept.name, sub);

        const revCards = [
            { label: 'Revenue per Working Day', current: dept.revenuePerWd.current, previous: dept.revenuePerWd.previous, previousMonth: pm, fmt: 'int' },
            { label: 'Total Period Revenue', current: dept.totalPeriodRevenue.current, previous: dept.totalPeriodRevenue.previous, previousMonth: pm, fmt: 'int' },
        ];
        const panels = [];
        if (dept.endo && !icu) panels.push({ weight: 1.0, draw: (x, y, w, h) => drawEndoPanel(pptx, slide, payload, dept, x, y, w, h) });
        if (dept.outliers && !icu) {
            panels.push({ weight: 1.15, draw: (x, y, w, h) => drawOutlierPanel(pptx, slide, payload, dept, x, y, w, h) });
            if (dept.exMode) panels.push({ weight: 1.5, draw: (x, y, w, h) => drawMethodPanel(pptx, slide, payload, dept, x, y, w, h) });
            else if (dept.exSummary) panels.push({ weight: 1.45, draw: (x, y, w, h) => drawExclusionPanel(pptx, slide, payload, dept, x, y, w, h) });
        }

        if (icu) {
            // 3 + 2 grid; the free slot of row 2 hosts the outlier panel (when there is one).
            const a = dept.admissions, rowH = 2.4, row2Y = L.TOP + rowH + L.GAP;
            addCardRow(pptx, slide, [
                { label: 'ICU Bed-Days Occupancy', current: a.total.current, previous: a.total.previous, previousMonth: pm, fmt: 'pct' },
                { label: 'State Fund + UHIA Beds', current: a.state.current, previous: a.state.previous, previousMonth: pm, fmt: 'pct' },
                { label: 'Private Beds', current: a.private.current, previous: a.private.previous, previousMonth: pm, fmt: 'pct' },
            ], L.TOP, rowH);
            if (dept.outliers) {
                addCardRow(pptx, slide, revCards, row2Y, rowH, { align: 'left' });
                drawOutlierPanel(pptx, slide, payload, dept, L.MX + 2 * (CARD_W + L.GAP), row2Y, CARD_W, rowH);
            } else {
                addCardRow(pptx, slide, revCards, row2Y, rowH);
            }
            return;
        }

        const first = bmt
            ? { label: 'Avg. Stay per Patient (days)', current: dept.admissions.avgStay.current, previous: dept.admissions.avgStay.previous, previousMonth: pm, fmt: 'days' }
            : { label: 'Visits per Working Day', current: dept.visitsPerWd.current, previous: dept.visitsPerWd.previous, previousMonth: pm, fmt: '1dp' };
        const cards = [first, ...revCards];
        const showChart = !panels.length && !bmt && dept.dailyVisits && !dept.exMode;
        if (panels.length || showChart) {
            const cardH = showChart ? 2.05 : 2.3, bandY = L.TOP + cardH + L.GAP, bandH = L.BOT - bandY;
            addCardRow(pptx, slide, cards, L.TOP, cardH);
            if (panels.length) addPanelBand(slide, panels, bandY, bandH);
            else drawDailyChartPanel(pptx, slide, payload, dept, L.MX, bandY, L.CW, bandH);
        } else {
            const cardH = 2.9;   // nothing to show underneath: centre one larger row in the content zone
            addCardRow(pptx, slide, cards, L.TOP + (L.CH - cardH) / 2, cardH);
        }
    }

    function isEmptyDept(d) {
        const z = p => !(Math.abs(p.current) > 0 || Math.abs(p.previous) > 0);
        return z(d.totalPeriodRevenue) && z(d.patients) && z(d.visitsPerWd);
    }

    /* Direct revenue view — only for departments that actually have an Economy-attributed component. */
    function hasEconomicComponent(dept) {
        return Math.max(0, dept.totalPeriodRevenue.current - dept.directPeriodRevenue.current) > 0.5
            || Math.max(0, dept.totalPeriodRevenue.previous - dept.directPeriodRevenue.previous) > 0.5;
    }
    function addDeptDirectSlide(pptx, payload, dept) {
        const slide = newSlide(pptx);
        const pm = payload.monthLabelPrevious, cm = payload.monthLabelCurrent;
        addHeader(slide, `${dept.name} | Direct Revenue View`, `Economic-attributed revenue excluded · ${pm} vs ${cm}`);
        addBanner(pptx, slide, L.TOP - 0.05, 0.55, [{ text: 'Direct revenue only — the Private / Economic collection component is removed from this comparison.', options: {} }], 'info');

        const cardY = L.TOP + 0.7, removedC = Math.max(0, dept.totalPeriodRevenue.current - dept.directPeriodRevenue.current), removedP = Math.max(0, dept.totalPeriodRevenue.previous - dept.directPeriodRevenue.previous);
        addCardRow(pptx, slide, [
            { label: 'Direct Revenue / Working Day', current: dept.directRevenuePerWd.current, previous: dept.directRevenuePerWd.previous, previousMonth: pm, fmt: 'int' },
            { label: 'Direct Period Revenue', current: dept.directPeriodRevenue.current, previous: dept.directPeriodRevenue.previous, previousMonth: pm, fmt: 'int' },
            { label: 'Removed Economic Component', current: removedC, previous: removedP, previousMonth: pm, fmt: 'int', neutral: true },
        ], cardY, CARD_H_COMPACT);

        const bandY = cardY + CARD_H_COMPACT + L.GAP, bandH = L.BOT - bandY, chartW = 7.0, gap = L.GAP;
        const r = addPanel(pptx, slide, L.MX, bandY, chartW, bandH, 'Total period revenue (EGP millions): direct vs Economic');
        slide.addChart(pptx.charts.BAR, [
            { name: 'Direct', labels: [pm, cm], values: [dept.directPeriodRevenue.previous, dept.directPeriodRevenue.current] },
            { name: 'Economic-attributed', labels: [pm, cm], values: [removedP, removedC] },
        ], {
            x: r.x - 0.05, y: r.y - 0.1, w: r.w + 0.1, h: r.h + 0.15, barDir: 'bar', barGrouping: 'stacked', chartColors: [COLORS.teal, COLORS.amber], barGapWidthPct: 45,
            showValue: true, dataLabelPosition: 'ctr', dataLabelFontFace: 'Arial', dataLabelFontSize: 11, dataLabelColor: 'FFFFFF', dataLabelFormatCode: '#,##0.00,,"M"',
            showLegend: true, legendPos: 'b', legendFontFace: 'Arial', legendFontSize: 11, legendColor: COLORS.gray,
            catAxisLabelFontFace: 'Arial', catAxisLabelFontSize: 11, catAxisLabelColor: COLORS.gray, catAxisOrientation: 'maxMin',
            valAxisHidden: true, valGridLine: { style: 'none' }, catGridLine: { style: 'none' },
        });

        const px = L.MX + chartW + gap, pw = L.CW - chartW - gap;
        const p = addPanel(pptx, slide, px, bandY, pw, bandH, 'Direct revenue per working day');
        const ch = changeInfo(dept.directRevenuePerWd.current, dept.directRevenuePerWd.previous);
        slide.addText(fmtInt(dept.directRevenuePerWd.current), T({ x: p.x, y: p.y, w: p.w, h: 0.7, fontSize: 36, bold: true, color: COLORS.teal, valign: 'middle' }));
        slide.addText('EGP / working day', T({ x: p.x, y: p.y + 0.72, w: p.w, h: 0.3, fontSize: 13, color: COLORS.gray, valign: 'middle' }));
        addPill(pptx, slide, p.x, p.y + 1.2, 1.6, 0.38, ch, 13);
        slide.addText(`normalized change vs ${pm}`, T({ x: p.x + 1.75, y: p.y + 1.2, w: p.w - 1.75, h: 0.38, fontSize: 12, color: COLORS.gray, valign: 'middle' }));
    }

    /* Financial category slide for one department. */
    function addDeptCategorySlide(pptx, payload, dept) {
        const slide = newSlide(pptx);
        const pm = payload.monthLabelPrevious, cm = payload.monthLabelCurrent;
        addHeader(slide, `${dept.name} | Financial Category Mix`, `${pm} vs ${cm} · patients and revenue by financial category`);
        const catsA = dept.categoryBreakdown.previous || [], catsB = dept.categoryBreakdown.current || [];
        const totalA = catsA.reduce((n, r) => n + (r.revenue || 0), 0), totalB = catsB.reduce((n, r) => n + (r.revenue || 0), 0);
        const patsA = catsA.reduce((n, r) => n + (r.patients || 0), 0), patsB = catsB.reduce((n, r) => n + (r.patients || 0), 0);
        addCardRow(pptx, slide, [
            { label: 'Total Patients', current: patsB, previous: patsA, previousMonth: pm, fmt: 'int' },
            { label: 'Total Period Revenue', current: totalB, previous: totalA, previousMonth: pm, fmt: 'int' },
            { label: 'Revenue / Working Day', current: totalB / (payload.wdCurrent || 1), previous: totalA / (payload.wdPrevious || 1), previousMonth: pm, fmt: 'int' },
        ], L.TOP, CARD_H_COMPACT);

        const rows = capWithOther([...new Set([...catsA, ...catsB].map(r => r.name))].map(name => {
            const a = catsA.find(r => r.name === name) || { name }, b = catsB.find(r => r.name === name) || { name };
            return { name, aPatients: a.patients || 0, bPatients: b.patients || 0, aRevenue: a.revenue || 0, bRevenue: b.revenue || 0 };
        }).sort((a, b) => b.bRevenue - a.bRevenue), 7, 'Other');

        const bandY = L.TOP + CARD_H_COMPACT + L.GAP, bandH = L.BOT - bandY;
        if (!rows.length) {
            const e = addPanel(pptx, slide, L.MX, bandY, L.CW, bandH, null);
            slide.addText('No financial-category data was recorded for this department in either period.', T({ x: e.x, y: e.y, w: e.w, h: e.h, fontSize: 14, italic: true, color: COLORS.tealSubtle, align: 'center', valign: 'middle' }));
            return;
        }
        const tableW = 8.0, panelX = L.MX + tableW + L.GAP, panelW = L.CW - tableW - L.GAP;
        const pa = abbr(pm), pc = abbr(cm);
        const header = ['Financial Category', `Pts ${pa}`, `Pts ${pc}`, 'Pts Δ', `Rev ${pa}`, `Rev ${pc}`, 'Rev Δ'];
        const body = rows.map(r => [r.name, fmtInt(r.aPatients), fmtInt(r.bPatients), ch2cell(r.bPatients, r.aPatients), fmtInt(r.aRevenue), fmtInt(r.bRevenue), ch2cell(r.bRevenue, r.aRevenue)]);
        const rowH = Math.min(0.42, bandH / (body.length + 1));
        addStyledTable(slide, [header, ...body], { x: L.MX, y: bandY, w: tableW, colW: [2.2, 0.85, 0.85, 0.85, 1.15, 1.15, 0.95], rowH, fontSize: 11 });

        // Insight panel (dark): derived directly from the table rows.
        const real = rows.filter(r => r.name !== 'Other');
        const top = real[0];
        const mover = real.slice().sort((a, b) => Math.abs(b.bRevenue - b.aRevenue) - Math.abs(a.bRevenue - a.aRevenue))[0];
        const p = addPanel(pptx, slide, panelX, bandY, panelW, bandH, 'Reading the change', { dark: true });
        const ch = changeInfo(totalB, totalA);
        slide.addText(`${fmtInt(totalB)} EGP`, T({ x: p.x, y: p.y, w: p.w, h: 0.55, fontSize: 26, bold: true, color: 'FFFFFF', valign: 'middle' }));
        slide.addText(`${ch.text}  vs ${pm}`, T({ x: p.x, y: p.y + 0.58, w: p.w, h: 0.32, fontSize: 14, bold: true, color: ch.kind === 'down' ? 'F5B3A8' : 'ADE5C8', valign: 'middle' }));
        let yy = p.y + 0.98;
        if (top && totalB > 0) {
            slide.addText('LARGEST CATEGORY', T({ x: p.x, y: yy, w: p.w, h: 0.25, fontSize: 10, bold: true, color: 'A9C4CC', charSpacing: 1, valign: 'middle' }));
            // name and figure on separate lines: Arabic names must never share a line with numbers (bidi mixing)
            slide.addText(top.name, T({ x: p.x, y: yy + 0.26, w: p.w, h: 0.3, fontSize: 14, bold: true, color: 'FFFFFF', valign: 'middle' }));
            slide.addText(`${fmt1(top.bRevenue / totalB * 100)}% of period revenue`, T({ x: p.x, y: yy + 0.56, w: p.w, h: 0.26, fontSize: 12, color: 'C8D9DC', valign: 'middle' }));
            yy += 0.88;
        }
        if (mover && (mover.bRevenue - mover.aRevenue) !== 0 && yy + 0.85 <= p.y + p.h + 0.1) {
            const dv = mover.bRevenue - mover.aRevenue;
            slide.addText('LARGEST MOVER', T({ x: p.x, y: yy, w: p.w, h: 0.25, fontSize: 10, bold: true, color: 'A9C4CC', charSpacing: 1, valign: 'middle' }));
            slide.addText(mover.name, T({ x: p.x, y: yy + 0.26, w: p.w, h: 0.3, fontSize: 14, bold: true, color: 'FFFFFF', valign: 'middle' }));
            slide.addText(`${dv >= 0 ? '+' : '−'}${fmtInt(Math.abs(dv))} EGP vs ${pm}`, T({ x: p.x, y: yy + 0.56, w: p.w, h: 0.26, fontSize: 12, color: 'C8D9DC', valign: 'middle' }));
        }
    }

    /* Cross-department chart: direct revenue per working day, Economy excluded. */
    function addDirectOverviewSlide(pptx, payload) {
        const slide = newSlide(pptx);
        const pm = payload.monthLabelPrevious, cm = payload.monthLabelCurrent;
        addHeader(slide, 'Departmental Revenue per Working Day — Direct', `${pm} vs ${cm} · Economic / Private collections excluded from every bar`);
        const items = (payload.directDepartments || []).filter(d => d.directRevenuePerWd.current > 0 || d.directRevenuePerWd.previous > 0);
        if (!items.length) return;
        const r = addPanel(pptx, slide, L.MX, L.TOP, L.CW, L.CH, null);
        const labels = items.map(d => d.name);
        slide.addChart(pptx.charts.BAR, [
            { name: pm, labels, values: items.map(d => Math.round(d.directRevenuePerWd.previous)) },
            { name: cm, labels, values: items.map(d => Math.round(d.directRevenuePerWd.current)) },
        ], {
            x: r.x - 0.05, y: r.y - 0.1, w: r.w + 0.1, h: r.h + 0.2, barDir: 'bar', barGrouping: 'clustered', chartColors: [COLORS.grayLight, COLORS.teal], barGapWidthPct: 50,
            showValue: true, dataLabelPosition: 'outEnd', dataLabelFontFace: 'Arial', dataLabelFontSize: 10, dataLabelColor: COLORS.gray, dataLabelFormatCode: '#,##0',
            showLegend: true, legendPos: 't', legendFontFace: 'Arial', legendFontSize: 12, legendColor: COLORS.gray,
            catAxisLabelFontFace: 'Arial', catAxisLabelFontSize: 11, catAxisLabelColor: COLORS.teal, catAxisOrientation: 'maxMin',
            valAxisHidden: true, valGridLine: { style: 'none' }, catGridLine: { style: 'none' },
        });
    }

    /* Economy: every service type's revenue per working day in both periods. */
    const SVC_EN = { 'دواء': 'Medication', 'تحليل دم': 'Lab Tests', 'أشعة': 'Radiology', 'أشعه تداخليه': 'Interventional Radiology', 'باثولوجي': 'Pathology',
        'بنك الدم': 'Blood Bank', 'عمليات': 'Operations', 'رعايه': 'Critical Care (ICU)', 'مستلزمات': 'Supplies', 'إقامة': 'Accommodation',
        'رسوم مرافق': 'Facility Fees', 'أتعاب طبيب': 'Physician Fees', 'رسوم خدمة تمريضية': 'Nursing Fees', 'رسوم إشراف طبي': 'Medical Supervision Fees', 'أخرى': 'Other', 'Untagged': 'Untagged' };
    function addEconomyServiceTypeSlides(pptx, payload, svc, opts) {
        opts = opts || {};
        const pm = payload.monthLabelPrevious, cm = payload.monthLabelCurrent, pa = abbr(pm), pc = abbr(cm);
        const svcLabel = k => SVC_EN[k] ? (SVC_EN[k] === k ? k : `${SVC_EN[k]} (${k})`) : k;
        const deptText = r => r.service === 'Untagged' ? 'Economic (no service type)' : (r.depts.slice(0, 2).join(', ') + (r.depts.length > 2 ? ` +${r.depts.length - 2}` : ''));
        const rows = svc.rows;
        const totalPrev = rows.reduce((s, r) => s + r.previous, 0), totalCur = rows.reduce((s, r) => s + r.current, 0);
        // capacity from the free height: >= 0.28 in per row, minus header and total rows
        const PER_SLIDE = Math.floor((L.BOT - (opts.exMode && opts.outliers ? L.TOP + 0.7 : L.TOP)) / 0.28) - 2;
        const pages = Math.max(1, Math.ceil(rows.length / PER_SLIDE));
        const perPage = Math.ceil(rows.length / pages);
        for (let pg = 0; pg < pages; pg++) {
            const slide = newSlide(pptx);
            const base = opts.exMode ? 'Private (Economic) — Service Types, Excluding Outliers' : 'Private (Economic) — Comparison by Service Type';
            addHeader(slide, base + (pages > 1 ? ` (${pg + 1}/${pages})` : ''), `${pm} vs ${cm} · revenue per working day (${svc.wdPrevious} vs ${svc.wdCurrent} working days)`);
            let tableY = L.TOP;
            if (opts.exMode && opts.outliers) {
                addBanner(pptx, slide, L.TOP - 0.05, 0.55, outlierBannerRuns('Outliers removed.', `${bothPeriodsText(payload, opts.outliers)}.`), 'info');
                tableY = L.TOP + 0.7;
            }
            const chunk = rows.slice(pg * perPage, (pg + 1) * perPage);
            const last = pg === pages - 1;
            const body = chunk.map(r => [svcLabel(r.service), deptText(r), fmt1(r.previous), fmt1(r.current), ch2cell(r.current, r.previous)]);
            if (last) body.push([{ text: 'Total', bold: true }, '', fmt1(totalPrev), fmt1(totalCur), ch2cell(totalCur, totalPrev)]);
            const rowH = Math.min(0.42, (L.BOT - tableY) / (body.length + 1));
            addStyledTable(slide, [['Service Type', 'Added to Department', `Rev / WD ${pa}`, `Rev / WD ${pc}`, 'Change'], ...body], {
                x: L.MX, y: tableY, w: L.CW, colW: [3.6, 3.7, 1.75, 1.75, 1.333], rowH, fontSize: rowH < 0.34 ? 10 : 11, totalRow: last, align: ['left', 'left', 'right', 'right', 'right'],
            });
        }
    }

    function addHospitalCategorySlide(pptx, payload) {
        const slide = newSlide(pptx);
        const pm = payload.monthLabelPrevious, cm = payload.monthLabelCurrent, pa = abbr(pm), pc = abbr(cm);
        addHeader(slide, 'Hospital-Wide Financial Category Breakdown', `${pm} vs ${cm} · period totals and revenue per working day`);
        const a = payload.categoryBreakdown.previous || [], b = payload.categoryBreakdown.current || [];
        const rows = capWithOther([...new Set([...a, ...b].map(r => r.name))].map(name => {
            const x = a.find(r => r.name === name) || { name }, y = b.find(r => r.name === name) || { name };
            return { name, patientsA: x.patients || 0, patientsB: y.patients || 0, revenueA: x.revenue || 0, revenueB: y.revenue || 0 };
        }).sort((x, y) => y.revenueB - x.revenueB), 9, 'Other');
        if (!rows.length) {
            const e = addPanel(pptx, slide, L.MX, L.TOP, L.CW, L.CH, null);
            slide.addText('No hospital-wide financial-category data is available for the selected periods.', T({ x: e.x, y: e.y, w: e.w, h: e.h, fontSize: 14, italic: true, color: COLORS.tealSubtle, align: 'center', valign: 'middle' }));
            return;
        }
        const wP = payload.wdPrevious || 1, wC = payload.wdCurrent || 1;
        const sum = k => rows.reduce((s, r) => s + r[k], 0);
        const mk = r => [r.name, fmtInt(r.patientsA), fmtInt(r.patientsB), fmtInt(r.revenueA), fmtInt(r.revenueB), fmtInt(r.revenueA / wP), fmtInt(r.revenueB / wC), ch2cell(r.revenueB, r.revenueA)];
        const tot = { name: 'Total', patientsA: sum('patientsA'), patientsB: sum('patientsB'), revenueA: sum('revenueA'), revenueB: sum('revenueB') };
        const body = [...rows.map(mk), mk(tot).map((c, i) => (i === 0 ? { text: 'Total', bold: true } : c))];
        const rowH = Math.min(0.46, (L.BOT - 0.4 - L.TOP) / (body.length + 1));
        addStyledTable(slide, [['Financial Category', `Pts ${pa}`, `Pts ${pc}`, `Rev ${pa}`, `Rev ${pc}`, `Rev/WD ${pa}`, `Rev/WD ${pc}`, 'Rev Δ'], ...body], {
            x: L.MX, y: L.TOP, w: L.CW, colW: [2.7, 1.1, 1.1, 1.55, 1.55, 1.5, 1.5, 1.133], rowH, fontSize: 11, totalRow: true,
        });
        slide.addText(`Revenue / WD = period revenue ÷ working days (${pm}: ${payload.wdPrevious}, ${cm}: ${payload.wdCurrent}). Totals include every category shown, including “Other”.`,
            T({ x: L.MX, y: L.BOT - 0.3, w: L.CW, h: 0.3, fontSize: 10, italic: true, color: COLORS.tealSubtle, valign: 'middle' }));
    }

    /* ══════════════════════════════════════════════════════════════════
     * buildComparePptx(PptxGenJSCtor, payload) → pptx instance
     * ══════════════════════════════════════════════════════════════════ */
    function buildComparePptx(PptxGenJSCtor, payload) {
        const pptx = new PptxGenJSCtor();
        pptx.layout = 'LAYOUT_WIDE';   // 13.333 x 7.5 in
        pptx.title = `${payload.monthLabelCurrent} Performance Review`;
        pptx.company = 'Gustave Roussy International — Egypt';

        // Layouts: footer + slide number live on the layout, never on a slide.
        pptx.defineSlideMaster({
            title: MASTER_CONTENT,
            background: { color: COLORS.slideBg },
            objects: [{ text: { text: 'GUSTAVE ROUSSY', options: { x: L.MX, y: L.FOOT_Y, w: 4, h: 0.3, fontFace: 'Arial', fontSize: 10, bold: true, color: COLORS.tealSubtle, valign: 'middle', margin: 0 } } }],
            slideNumber: { x: L.W - L.MX - 1, y: L.FOOT_Y, w: 1, h: 0.3, fontFace: 'Arial', fontSize: 10, color: COLORS.tealSubtle, align: 'right' },
        });
        pptx.defineSlideMaster({ title: MASTER_DARK, background: { color: COLORS.navy } });

        addTitleSlide(pptx, payload);
        const excl = payload.excl || null;
        if (payload.kpiSummary) {
            addKpiSlide(pptx, payload);
            if (excl && excl.kpiSummary && payload.hasPresentedOutliers) addKpiSlide(pptx, excl, { exMode: true, outlierSummary: payload.outlierSummary });
        }
        if (SHOW_DIRECT_OVERVIEW) addDirectOverviewSlide(pptx, payload);

        payload.departments.forEach(dept => {
            if (SKIP_EMPTY_DEPARTMENTS && isEmptyDept(dept)) return;
            addDeptSlide(pptx, payload, dept);
            if (excl && dept.outliers) {
                const ed = excl.departments.find(x => x.name === dept.name);
                if (ed) addDeptSlide(pptx, excl, { ...ed, outliers: dept.outliers, exMode: true });
            }
            if (!(SKIP_EMPTY_DIRECT_VIEW && (dept.name === 'Private (Economic)' || !hasEconomicComponent(dept)))) addDeptDirectSlide(pptx, payload, dept);
            addDeptCategorySlide(pptx, payload, dept);
            if (dept.name === 'Private (Economic)' && payload.economyServiceTypes) {
                addEconomyServiceTypeSlides(pptx, payload, payload.economyServiceTypes);
                if (excl && excl.economyServiceTypes && dept.outliers && (dept.outliers.current.count || dept.outliers.previous.count)) {
                    addEconomyServiceTypeSlides(pptx, excl, excl.economyServiceTypes, { exMode: true, outliers: dept.outliers });
                }
            }
        });
        addHospitalCategorySlide(pptx, payload);
        addThankYouSlide(pptx);
        return pptx;
    }

    /* ── Browser download helper ─────────────────────────────────── */
    function ensurePptxGenJS() {
        if (typeof window === 'undefined') return Promise.resolve(null);
        if (window.PptxGenJS) return Promise.resolve(window.PptxGenJS);
        return new Promise(resolve => {
            const s = document.createElement('script');
            s.src = 'https://cdn.jsdelivr.net/npm/pptxgenjs@3.12.0/dist/pptxgen.bundle.js';
            s.onload = () => resolve(window.PptxGenJS);
            s.onerror = () => { console.warn('PptxGenJS unavailable'); resolve(null); };
            document.head.appendChild(s);
        });
    }

    async function exportComparePowerpoint(payload, filename) {
        const PptxGenJSCtor = await ensurePptxGenJS();
        if (!PptxGenJSCtor) {
            if (typeof window !== 'undefined' && window.showToast) window.showToast('PowerPoint export library failed to load', 'error');
            else console.error('PptxGenJS failed to load');
            return;
        }
        const pptx = buildComparePptx(PptxGenJSCtor, payload);
        await pptx.writeFile({ fileName: filename || 'Performance_Review.pptx' });
    }

    return {
        PPTX_DEPT_SLIDES,
        buildPayloadFromCompare,
        buildComparePptx,
        exportComparePowerpoint,
        ensurePptxGenJS,
    };
});