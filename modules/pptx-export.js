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
 *     Élite Care itself (its direct revenue is 0 by definition).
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
    const ELITE_KEY = 'Élite Care';   // the department stored as "الاقتصادي"
    const PPTX_DEPT_SLIDES = [
        { key: 'Daycare',                          matchNames: ['داي كير'] },
        // Surgical Department = department 9 (العمليات) ONLY. Surgery and endoscopy are both recorded under it
        // (dept.kinds → "Surgery vs Endoscopy" slide). الجراحات is a DIFFERENT department with its own entry below —
        // merging them double-counted patients and mixed revenues.
        { key: 'Surgical Department',              matchNames: ['العمليات'] },
        { key: 'Surgeries Department',           matchNames: ['الجراحات', 'الجراحه', 'الجراحة'] },
        { key: 'Radiology',                        matchNames: ['الأشعه', 'الأشعة'] },
        { key: 'Interventional Radiology',         matchNames: ['الأشعه التداخليه', 'الأشعة التداخلية'] },
        { key: 'Lab',                              matchNames: ['المعمل'] },
        { key: 'BMT (Bone Marrow Transplant)',     matchNames: ['زرع النخاع'], kind: 'bmt' },
        { key: 'ICU',                              matchNames: ['العناية المركزة'], kind: 'icu' },
        { key: ELITE_KEY,                          matchNames: ['الاقتصادي', 'Élite Care', 'Elite Care'] },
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
                if (!map[nm]) map[nm] = { revenue: 0, directRevenue: 0, patients: 0, visitsRaw: 0, catBreakdown: [], endoValue: 0, endoPatients: 0, kinds: null, daily: {}, dailyRev: {} };
                map[nm].revenue += Number(d.revenue || 0);
                map[nm].directRevenue += Number(d.directRevenue ?? d.revenueExcludingEconomy ?? d.ownRevenue ?? d.directRev ?? d.revenue ?? 0);
                map[nm].patients += Number(d.patients || 0);
                map[nm].endoValue += Number((d.endo && d.endo.value) || 0);
                map[nm].endoPatients += Number((d.endo && d.endo.patients) || 0);
                if (d.kinds) {
                    if (!map[nm].kinds) map[nm].kinds = { surgery: { value: 0, patients: 0, visits: 0 }, endoscopy: { value: 0, patients: 0, visits: 0 }, untagged: { value: 0, patients: 0, visits: 0 } };
                    ['surgery', 'endoscopy', 'untagged'].forEach(k => {
                        map[nm].kinds[k].value += Number((d.kinds[k] && d.kinds[k].value) || 0);
                        map[nm].kinds[k].visits += Number((d.kinds[k] && d.kinds[k].visits) || 0);
                        map[nm].kinds[k].patients += Number((d.kinds[k] && d.kinds[k].patients) || 0);
                    });
                }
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
            const mkKinds = () => ({ surgery: { value: 0, patients: 0, visits: 0 }, endoscopy: { value: 0, patients: 0, visits: 0 }, untagged: { value: 0, patients: 0, visits: 0 } });
            let aKinds = null, bKinds = null;
            const addKinds = (acc, k) => { if (!k) return acc; acc = acc || mkKinds(); ['surgery', 'endoscopy', 'untagged'].forEach(x => { acc[x].value += k[x].value; acc[x].patients += k[x].patients; acc[x].visits += (k[x].visits || 0); }); return acc; };
            let aCats = [], bCats = [];
            let aDaily = {}, bDaily = {}, aDailyRev = {}, bDailyRev = {};
            let wA = null, wB = null;
            cfg.matchNames.forEach(nm => {
                const a = aByName[nm], b = bByName[nm];
                if (a) {
                    aRev += a.revenue; aDirectRev += a.directRevenue; aPatients += a.patients; aVisitsRaw += a.visitsRaw; aEndoV += a.endoValue; aEndoP += a.endoPatients; aKinds = addKinds(aKinds, a.kinds); aCats.push(...a.catBreakdown);
                    Object.entries(a.daily).forEach(([k, v]) => { aDaily[k] = (aDaily[k] || 0) + v; });
                    Object.entries(a.dailyRev).forEach(([k, v]) => { aDailyRev[k] = (aDailyRev[k] || 0) + v; });
                }
                if (b) {
                    bRev += b.revenue; bDirectRev += b.directRevenue; bPatients += b.patients; bVisitsRaw += b.visitsRaw; bEndoV += b.endoValue; bEndoP += b.endoPatients; bKinds = addKinds(bKinds, b.kinds); bCats.push(...b.catBreakdown);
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
                wd: { current: wA, previous: wB },   // this department's OWN working days (used by every per-WD figure on its slides)
                kinds: (aKinds || bKinds) ? { current: aKinds || mkKinds(), previous: bKinds || mkKinds() } : null,
                endo: (aEndoV > 0 || bEndoV > 0) ? { current: { value: aEndoV, patients: aEndoP }, previous: { value: bEndoV, patients: bEndoP } } : null,
                outliers: (!lastCompare._isEx && (oc.count || op.count)) ? { current: oc, previous: op, viaEconomy: null } : null,
                exSummary: null,
                admissions,
                dailyVisits: hasDaily ? { current: dailyCur, previous: dailyPrev, revenueCurrent: hasDailyRev ? dailyRevCur : null, revenuePrevious: hasDailyRev ? dailyRevPrev : null, offsetCurrent: weekOffset(fromA), offsetPrevious: weekOffset(fromB) } : null,
                visits: { current: aVisitsRaw, previous: bVisitsRaw },   // patient × day, department level
                visitsPerWd: { current: aVisitsRaw / wA, previous: bVisitsRaw / wB },
                revenuePerWd: { current: aRev / wA, previous: bRev / wB },
                totalPeriodRevenue: { current: aRev, previous: bRev },
                directRevenuePerWd: { current: (cfg.key === ELITE_KEY ? 0 : aDirectRev / wA), previous: (cfg.key === ELITE_KEY ? 0 : bDirectRev / wB) },
                directPeriodRevenue: { current: (cfg.key === ELITE_KEY ? 0 : aDirectRev), previous: (cfg.key === ELITE_KEY ? 0 : bDirectRev) },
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
        const directDepartments = departments.filter(d => d.name !== ELITE_KEY);

        // Departments that have revenue but no slide of their own (typically the pre-migration Economy fallback
        // department, or one that only ever received Élite Care services). Without them the cross-department chart
        // silently lost their money.
        const covered = new Set(PPTX_DEPT_SLIDES.flatMap(c => c.matchNames));
        const otherDepartments = [];
        [...new Set([...Object.keys(aByName), ...Object.keys(bByName)])].forEach(nm => {
            if (covered.has(nm) || nm === 'Unknown') return;
            const a = aByName[nm] || { revenue: 0, directRevenue: 0 }, b = bByName[nm] || { revenue: 0, directRevenue: 0 };
            if (!(a.revenue > 0 || b.revenue > 0)) return;
            const wa = deptWdA(nm) || wdA, wb = deptWdB(nm) || wdB;
            otherDepartments.push({ name: nm, kind: null,
                revenuePerWd: { current: a.revenue / wa, previous: b.revenue / wb },
                totalPeriodRevenue: { current: a.revenue, previous: b.revenue } });
        });
        // Full-revenue view: every department's revenue INCLUDING what it delivered under Élite Care.
        // Élite Care itself is not a bar (its money already sits inside the delivering departments).
        const fullDepartments = [...directDepartments, ...otherDepartments];

        // Private - Cash sub-categories (Private / Economy / Private - Satellite Daycare / PMI), both periods.
        const csA = mA.cashSplit || null, csB = mB.cashSplit || null;
        const cashSplit = (csA || csB) ? (() => {
            const kinds = ['private', 'economy', 'satellite', 'pmi'];
            const pick = (cs, k) => (cs && (cs.parts || []).find(p => p.kind === k)) || null;
            return {
                label: (csA && csA.label) || (csB && csB.label) || 'Private - Cash',
                parts: kinds.map(k => {
                    const a = pick(csA, k), b = pick(csB, k);
                    const names = [...new Set([...(a ? a.depts : []), ...(b ? b.depts : [])].map(d => d.name))];
                    return {
                        kind: k, label: (a && a.label) || (b && b.label) || k,
                        current: { revenue: a ? a.revenue : 0, patients: a ? a.patients : 0, visits: a ? (a.visits || 0) : 0 },
                        previous: { revenue: b ? b.revenue : 0, patients: b ? b.patients : 0, visits: b ? (b.visits || 0) : 0 },
                        depts: names.map(nm => {
                            const da = a && a.depts.find(d => d.name === nm), db = b && b.depts.find(d => d.name === nm);
                            return { name: nm, current: { revenue: da ? da.revenue : 0, share: da ? da.share : 0 }, previous: { revenue: db ? db.revenue : 0, share: db ? db.share : 0 } };
                        }).sort((x, y) => y.current.revenue - x.current.revenue || y.previous.revenue - x.previous.revenue),
                    };
                }),
            };
        })() : null;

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
                revenuePerPatient: { current: mA.totalPatients ? mA.totalRevenue / mA.totalPatients : 0, previous: mB.totalPatients ? mB.totalRevenue / mB.totalPatients : 0 },
            },
            departments,
            directDepartments,
            fullDepartments,
            cashSplit,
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
            const prev = out[name] || { name, patients: 0, visits: 0, revenue: 0, directRevenue: 0 };
            prev.patients += Number(r.patients ?? r.patientCount ?? r.count ?? 0);
            prev.visits += Number(r.visits ?? 0);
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
        slide.addText('GUSTAVE ROUSSY International Egypt', T({ x: 0, y: 4.05, w: L.W, h: 0.4, align: 'center', fontSize: 14, bold: true, color: 'A9C4CC', charSpacing: 2, valign: 'middle' }));
    }

    function outlierBannerRuns(lead, rest) {
        return [{ text: lead + '  ', options: { bold: true } }, { text: rest }];
    }

    function addKpiSlide(pptx, payload, opts) {
        opts = opts || {};
        const slide = newSlide(pptx);
        const k = payload.kpiSummary, pm = payload.monthLabelPrevious;
        addHeader(slide, opts.exMode ? 'Executive KPI Summary — Excluding Outliers' : 'Executive KPI Summary',
            `${pm} vs ${payload.monthLabelCurrent} — Visits = patient × day (a patient seen on 3 days = 3 visits); Unique Patients = distinct people`);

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
            mk('Visits / Working Day', k.visitsPerWd, '1dp'), mk('Unique Patients', k.totalPatients, 'int'), mk('Revenue / Unique Patient', k.revenuePerPatient || { current: 0, previous: 0 }, 'int'),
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
            slide.addText('* Outlier revenue attributed to this department through Élite Care.', T({ x: r.x, y: noteY, w: r.w, h: r.y + r.h - noteY, fontSize: 10, italic: true, color: COLORS.gray, valign: 'top' }));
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
        const r = addPanel(pptx, slide, x, y, w, h, `Daily ${hasRev ? 'visits & direct revenue' : 'visits'} — ${pm} vs ${cm} (aligned by weekday)`);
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
            { name: `Direct revenue — ${pm}`, labels, values: place(d.revenuePrevious, offP) },
            { name: `Direct revenue — ${cm}`, labels, values: place(d.revenueCurrent, offC) },
        ];
        slide.addChart([
            { type: pptx.charts.LINE, data: visitsSeries, options: { chartColors: [COLORS.grayLight, COLORS.teal], lineSize: 2.25, lineDash: 'solid', lineDataSymbol: 'circle', lineDataSymbolSize: 5 } },
            { type: pptx.charts.LINE, data: revSeries, options: { chartColors: ['E8C27A', 'C2410C'], lineSize: 1.75, lineDash: 'dash', lineDataSymbol: 'diamond', lineDataSymbolSize: 6, secondaryValAxis: true, secondaryCatAxis: true } },
        ], Object.assign({}, box, font, legend, {
            valAxes: [
                { showValAxisTitle: true, valAxisTitle: 'Visits', valAxisTitleFontSize: 9, valAxisTitleColor: COLORS.teal, valAxisLabelFormatCode: '#,##0', valGridLine: { color: 'E3EBEB', size: 0.5 } },
                { showValAxisTitle: true, valAxisTitle: 'Direct revenue (EGP)', valAxisTitleFontSize: 9, valAxisTitleColor: 'C2410C', valAxisLabelFormatCode: '#,##0', valAxisLabelColor: 'C2410C', valGridLine: { style: 'none' } },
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

    /* Slim strip under the cards: unique patients, visits and the two revenue-per-unit ratios, both periods. */
    function addPatientStrip(pptx, slide, payload, dept, y, h) {
        const pm = payload.monthLabelPrevious;
        const rpp = (rev, n) => (n > 0 ? rev / n : 0);
        const cells = [
            { label: dept.name === 'Satellite Daycare' ? 'PATIENTS (1 PER ENTRY)' : 'UNIQUE PATIENTS', cur: dept.patients.current, prev: dept.patients.previous },
            { label: 'TOTAL VISITS (patient × day)', cur: dept.visits.current, prev: dept.visits.previous },
            { label: 'REVENUE / UNIQUE PATIENT', cur: rpp(dept.totalPeriodRevenue.current, dept.patients.current), prev: rpp(dept.totalPeriodRevenue.previous, dept.patients.previous) },
            { label: 'REVENUE / VISIT', cur: rpp(dept.totalPeriodRevenue.current, dept.visits.current), prev: rpp(dept.totalPeriodRevenue.previous, dept.visits.previous) },
        ];
        slide.addShape(pptx.ShapeType.roundRect, { x: L.MX, y, w: L.CW, h, rectRadius: 0.06, fill: { color: COLORS.cardBg }, line: { color: COLORS.border, width: 0.75 } });
        const cw = L.CW / cells.length;
        cells.forEach((c, i) => {
            const x = L.MX + i * cw, ch = changeInfo(c.cur, c.prev), col = ch.kind === 'down' ? COLORS.downTextAlt : (ch.kind === 'up' ? COLORS.upTextAlt : COLORS.neutralText);
            slide.addText(c.label, T({ x: x + 0.2, y: y + 0.05, w: cw - 0.3, h: 0.22, fontSize: 9, bold: true, color: COLORS.tealSubtle, charSpacing: 1, valign: 'middle' }));
            slide.addText([
                { text: fmtInt(c.cur) + '  ', options: { bold: true, fontSize: 15, color: COLORS.teal } },
                { text: ch.text, options: { bold: true, fontSize: 10, color: col } },
                { text: `   (${fmtInt(c.prev)} in ${abbr(pm)})`, options: { fontSize: 9, color: COLORS.gray } },
            ], T({ x: x + 0.2, y: y + 0.27, w: cw - 0.3, h: h - 0.32, valign: 'middle' }));
        });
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
        if (dept.endo && !dept.kinds && !icu) panels.push({ weight: 1.0, draw: (x, y, w, h) => drawEndoPanel(pptx, slide, payload, dept, x, y, w, h) });
        if (dept.outliers && !icu) {
            panels.push({ weight: 1.15, draw: (x, y, w, h) => drawOutlierPanel(pptx, slide, payload, dept, x, y, w, h) });
            if (dept.exMode) panels.push({ weight: 1.5, draw: (x, y, w, h) => drawMethodPanel(pptx, slide, payload, dept, x, y, w, h) });
            else if (dept.exSummary) panels.push({ weight: 1.45, draw: (x, y, w, h) => drawExclusionPanel(pptx, slide, payload, dept, x, y, w, h) });
        }
        const STRIP_H = 0.62, G2 = 0.12;

        if (icu) {
            // 3 + 2 grid; the free slot of row 2 hosts the outlier panel (when there is one). Strip at the bottom.
            const a = dept.admissions, rowH = 2.1, row2Y = L.TOP + rowH + G2 + 0.06;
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
            addPatientStrip(pptx, slide, payload, dept, row2Y + rowH + G2, STRIP_H);
            return;
        }

        const first = bmt
            ? { label: 'Avg. Stay per Patient (days)', current: dept.admissions.avgStay.current, previous: dept.admissions.avgStay.previous, previousMonth: pm, fmt: 'days' }
            : { label: 'Visits per Working Day', current: dept.visitsPerWd.current, previous: dept.visitsPerWd.previous, previousMonth: pm, fmt: '1dp' };
        const cards = [first, ...revCards];
        const showChart = !panels.length && !bmt && dept.dailyVisits && !dept.exMode;
        const cardH = (panels.length || showChart) ? 1.75 : 2.4;
        addCardRow(pptx, slide, cards, L.TOP, cardH);
        const stripY = L.TOP + cardH + G2;
        addPatientStrip(pptx, slide, payload, dept, stripY, STRIP_H);
        const bandY = stripY + STRIP_H + G2, bandH = L.BOT - bandY;
        if (panels.length) addPanelBand(slide, panels, bandY, bandH);
        else if (showChart) drawDailyChartPanel(pptx, slide, payload, dept, L.MX, bandY, L.CW, bandH);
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
        addBanner(pptx, slide, L.TOP - 0.05, 0.55, [{ text: 'Direct revenue only — the Élite Care collection component is removed from this comparison.', options: {} }], 'info');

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
        addHeader(slide, `${dept.name} | Financial Category Mix`, `${pm} vs ${cm} · unique patients, visits and revenue by financial category`);
        const catsA = dept.categoryBreakdown.previous || [], catsB = dept.categoryBreakdown.current || [];
        const totalA = catsA.reduce((n, r) => n + (r.revenue || 0), 0), totalB = catsB.reduce((n, r) => n + (r.revenue || 0), 0);
        // Headline numbers are the department's REAL totals (same as the dashboard card). Summing the table's own
        // columns would count a patient once per category and a visit once per category.
        const patsA = dept.patients.previous, patsB = dept.patients.current, visA = dept.visits.previous, visB = dept.visits.current;
        const catPatsB = catsB.reduce((n, r) => n + (r.patients || 0), 0), catPatsA = catsA.reduce((n, r) => n + (r.patients || 0), 0);
        const wdC = (dept.wd && dept.wd.current) || payload.wdCurrent || 1, wdP = (dept.wd && dept.wd.previous) || payload.wdPrevious || 1;
        addCardRow(pptx, slide, [
            { label: dept.name === 'Satellite Daycare' ? 'Patients (1 per entry)' : 'Unique Patients', current: patsB, previous: patsA, previousMonth: pm, fmt: 'int' },
            { label: 'Total Visits (patient × day)', current: visB, previous: visA, previousMonth: pm, fmt: 'int' },
            { label: 'Total Period Revenue', current: totalB, previous: totalA, previousMonth: pm, fmt: 'int' },
        ], L.TOP, CARD_H_COMPACT);

        const rows = capWithOther([...new Set([...catsA, ...catsB].map(r => r.name))].map(name => {
            const a = catsA.find(r => r.name === name) || { name }, b = catsB.find(r => r.name === name) || { name };
            return { name, aPatients: a.patients || 0, bPatients: b.patients || 0, aVisits: a.visits || 0, bVisits: b.visits || 0, aRevenue: a.revenue || 0, bRevenue: b.revenue || 0 };
        }).sort((a, b) => b.bRevenue - a.bRevenue), 7, 'Other');

        const bandY = L.TOP + CARD_H_COMPACT + L.GAP, bandH = L.BOT - bandY - 0.25;
        if (!rows.length) {
            const e = addPanel(pptx, slide, L.MX, bandY, L.CW, bandH, null);
            slide.addText('No financial-category data was recorded for this department in either period.', T({ x: e.x, y: e.y, w: e.w, h: e.h, fontSize: 14, italic: true, color: COLORS.tealSubtle, align: 'center', valign: 'middle' }));
            return;
        }
        const tableW = 8.3, panelX = L.MX + tableW + L.GAP, panelW = L.CW - tableW - L.GAP;
        const pa = abbr(pm), pc = abbr(cm);
        const header = ['Financial Category', `Pts ${pa}`, `Pts ${pc}`, `Visits ${pa}`, `Visits ${pc}`, `Rev ${pa}`, `Rev ${pc}`, 'Rev Δ'];
        const body = rows.map(r => [r.name, fmtInt(r.aPatients), fmtInt(r.bPatients), fmtInt(r.aVisits), fmtInt(r.bVisits), fmtInt(r.aRevenue), fmtInt(r.bRevenue), ch2cell(r.bRevenue, r.aRevenue)]);
        body.push([{ text: 'Department total', bold: true }, fmtInt(patsA), fmtInt(patsB), fmtInt(visA), fmtInt(visB), fmtInt(totalA), fmtInt(totalB), ch2cell(totalB, totalA)]);
        const rowH = Math.min(0.42, bandH / (body.length + 1));
        addStyledTable(slide, [header, ...body], { x: L.MX, y: bandY, w: tableW, colW: [2.0, 0.7, 0.7, 0.8, 0.8, 1.1, 1.1, 1.1], rowH, fontSize: 10, totalRow: true });
        if (catPatsB > patsB || catPatsA > patsA) {
            slide.addText('Total row = real department totals. A patient (or visit) billed under several categories appears in each category row, so the rows can add up to more.',
                T({ x: L.MX, y: L.BOT - 0.2, w: L.CW, h: 0.22, fontSize: 9, italic: true, color: COLORS.tealSubtle, valign: 'middle' }));
        }

        // Insight panel (dark): derived directly from the table rows.
        const real = rows.filter(r => r.name !== 'Other');
        const top = real[0];
        const mover = real.slice().sort((a, b) => Math.abs(b.bRevenue - b.aRevenue) - Math.abs(a.bRevenue - a.aRevenue))[0];
        const p = addPanel(pptx, slide, panelX, bandY, panelW, bandH, 'Reading the change', { dark: true });
        const ch = changeInfo(totalB, totalA);
        slide.addText(`${fmtInt(totalB)} EGP`, T({ x: p.x, y: p.y, w: p.w, h: 0.5, fontSize: 24, bold: true, color: 'FFFFFF', valign: 'middle' }));
        slide.addText(`${ch.text}  vs ${pm}`, T({ x: p.x, y: p.y + 0.5, w: p.w, h: 0.28, fontSize: 13, bold: true, color: ch.kind === 'down' ? 'F5B3A8' : 'ADE5C8', valign: 'middle' }));
        const rwB = totalB / wdC, rwA = totalA / wdP, chw = changeInfo(rwB, rwA);
        slide.addText(`${fmtInt(rwB)} EGP / working day (${chw.text})`, T({ x: p.x, y: p.y + 0.8, w: p.w, h: 0.26, fontSize: 11, color: 'C8D9DC', valign: 'middle' }));
        let yy = p.y + 1.15;
        if (top && totalB > 0 && yy + 0.8 <= p.y + p.h + 0.1) {
            slide.addText('LARGEST CATEGORY', T({ x: p.x, y: yy, w: p.w, h: 0.22, fontSize: 9, bold: true, color: 'A9C4CC', charSpacing: 1, valign: 'middle' }));
            // name and figure on separate lines: Arabic names must never share a line with numbers (bidi mixing)
            slide.addText(top.name, T({ x: p.x, y: yy + 0.23, w: p.w, h: 0.28, fontSize: 13, bold: true, color: 'FFFFFF', valign: 'middle' }));
            slide.addText(`${fmt1(top.bRevenue / totalB * 100)}% of period revenue`, T({ x: p.x, y: yy + 0.51, w: p.w, h: 0.24, fontSize: 11, color: 'C8D9DC', valign: 'middle' }));
            yy += 0.82;
        }
        if (mover && (mover.bRevenue - mover.aRevenue) !== 0 && yy + 0.8 <= p.y + p.h + 0.1) {
            const dv = mover.bRevenue - mover.aRevenue;
            slide.addText('LARGEST MOVER', T({ x: p.x, y: yy, w: p.w, h: 0.22, fontSize: 9, bold: true, color: 'A9C4CC', charSpacing: 1, valign: 'middle' }));
            slide.addText(mover.name, T({ x: p.x, y: yy + 0.23, w: p.w, h: 0.28, fontSize: 13, bold: true, color: 'FFFFFF', valign: 'middle' }));
            slide.addText(`${dv >= 0 ? '+' : '−'}${fmtInt(Math.abs(dv))} EGP vs ${pm}`, T({ x: p.x, y: yy + 0.51, w: p.w, h: 0.24, fontSize: 11, color: 'C8D9DC', valign: 'middle' }));
        }
    }

    /* Cross-department chart: FULL revenue per working day — each department's own revenue PLUS what it delivered
     * under Élite Care. Élite Care itself is not a bar (its money is already inside the delivering departments). */
    function addDirectOverviewSlide(pptx, payload) {
        const slide = newSlide(pptx);
        const pm = payload.monthLabelPrevious, cm = payload.monthLabelCurrent;
        addHeader(slide, 'Departmental Revenue per Working Day', `${pm} vs ${cm} · full department revenue, including each department's Élite Care share`);
        const items = (payload.fullDepartments || payload.directDepartments || [])
            .filter(d => d.revenuePerWd.current > 0 || d.revenuePerWd.previous > 0)
            .sort((a, b) => b.revenuePerWd.current - a.revenuePerWd.current);
        if (!items.length) return;
        const r = addPanel(pptx, slide, L.MX, L.TOP, L.CW, L.CH, null);
        const labels = items.map(d => d.name);
        slide.addChart(pptx.charts.BAR, [
            { name: pm, labels, values: items.map(d => Math.round(d.revenuePerWd.previous)) },
            { name: cm, labels, values: items.map(d => Math.round(d.revenuePerWd.current)) },
        ], {
            x: r.x - 0.05, y: r.y - 0.1, w: r.w + 0.1, h: r.h + 0.2, barDir: 'bar', barGrouping: 'clustered', chartColors: [COLORS.grayLight, COLORS.teal], barGapWidthPct: 50,
            showValue: true, dataLabelPosition: 'outEnd', dataLabelFontFace: 'Arial', dataLabelFontSize: 10, dataLabelColor: COLORS.gray, dataLabelFormatCode: '#,##0',
            showLegend: true, legendPos: 't', legendFontFace: 'Arial', legendFontSize: 12, legendColor: COLORS.gray,
            catAxisLabelFontFace: 'Arial', catAxisLabelFontSize: 11, catAxisLabelColor: COLORS.teal, catAxisOrientation: 'maxMin',
            valAxisHidden: true, valGridLine: { style: 'none' }, catGridLine: { style: 'none' },
        });
    }

    /* Surgery vs endoscopy inside one department (department 9 العمليات): revenue, unique patients and visits. */
    function addSurgeryEndoSlide(pptx, payload, dept) {
        const slide = newSlide(pptx);
        const pm = payload.monthLabelPrevious, cm = payload.monthLabelCurrent, pa = abbr(pm), pc = abbr(cm);
        addHeader(slide, `${dept.name} — Surgery vs Endoscopy`, `${pm} vs ${cm} · both recorded under ${dept.name}; each department figure below is the real total, not a sum of the two`);
        const c = dept.kinds.current, p = dept.kinds.previous;
        const hasUntagged = c.untagged.value > 0 || p.untagged.value > 0 || c.untagged.patients > 0 || p.untagged.patients > 0;
        const H = CARD_H_COMPACT, g = 0.15;
        addCardRow(pptx, slide, [
            { label: 'Surgery Revenue', current: c.surgery.value, previous: p.surgery.value, previousMonth: pm, fmt: 'int' },
            { label: 'Endoscopy Revenue', current: c.endoscopy.value, previous: p.endoscopy.value, previousMonth: pm, fmt: 'int' },
            { label: 'Department Total Revenue', current: dept.totalPeriodRevenue.current, previous: dept.totalPeriodRevenue.previous, previousMonth: pm, fmt: 'int' },
        ], L.TOP, H);
        addCardRow(pptx, slide, [
            { label: 'Surgery — Unique Patients', current: c.surgery.patients, previous: p.surgery.patients, previousMonth: pm, fmt: 'int' },
            { label: 'Endoscopy — Unique Patients', current: c.endoscopy.patients, previous: p.endoscopy.patients, previousMonth: pm, fmt: 'int' },
            { label: 'Department — Unique Patients', current: dept.patients.current, previous: dept.patients.previous, previousMonth: pm, fmt: 'int' },
        ], L.TOP + H + g, H);
        const rpv = (v, n) => (n > 0 ? v / n : 0);
        const line = (label, o, prev) => [label, fmtInt(prev.visits), fmtInt(o.visits), ch2cell(o.visits, prev.visits), fmtInt(rpv(prev.value, prev.visits)), fmtInt(rpv(o.value, o.visits)), ch2cell(rpv(o.value, o.visits), rpv(prev.value, prev.visits))];
        const body = [line('Surgery', c.surgery, p.surgery), line('Endoscopy', c.endoscopy, p.endoscopy)];
        if (hasUntagged) body.push(line('No choice saved (older entries)', c.untagged, p.untagged));
        body.push(line('Department total', { visits: dept.visits.current, value: dept.totalPeriodRevenue.current }, { visits: dept.visits.previous, value: dept.totalPeriodRevenue.previous }));
        const tY = L.TOP + 2 * H + 2 * g + 0.05, rowH = Math.min(0.34, (L.BOT - tY - 0.3) / (body.length + 1));
        addStyledTable(slide, [['Visits (patient × day)', `Visits ${pa}`, `Visits ${pc}`, 'Visits Δ', `Rev/Visit ${pa}`, `Rev/Visit ${pc}`, 'Rev/Visit Δ'], ...body], {
            x: L.MX, y: tY, w: L.CW, colW: [3.9, 1.3, 1.3, 1.2, 1.5, 1.5, 1.433], rowH, fontSize: 10, totalRow: true,
        });
        slide.addText('A patient with both a surgery and an endoscopy counts in each kind but once in the department’s unique total.',
            T({ x: L.MX, y: L.BOT - 0.2, w: L.CW, h: 0.22, fontSize: 9, italic: true, color: COLORS.tealSubtle, valign: 'middle' }));
    }

    /* Private - Cash sub-categories: summary table + per-department shares. */
    function addCashSplitSlides(pptx, payload) {
        const cs = payload.cashSplit;
        if (!cs || !cs.parts.some(x => x.current.revenue > 0 || x.previous.revenue > 0 || x.current.patients > 0 || x.previous.patients > 0)) return;
        const pm = payload.monthLabelPrevious, cm = payload.monthLabelCurrent, pa = abbr(pm), pc = abbr(cm);
        const slide = newSlide(pptx);
        addHeader(slide, `${cs.label} — Sub-categories`, `${pm} vs ${cm} · Private, Economy, Private - Satellite Daycare and Private Medical Insurance (PMI)`);
        const sum = (sel) => cs.parts.reduce((n, x) => n + sel(x), 0);
        const body = cs.parts.map(x => [x.label, fmtInt(x.previous.patients), fmtInt(x.current.patients), ch2cell(x.current.patients, x.previous.patients),
            fmtInt(x.previous.visits), fmtInt(x.current.visits),
            fmtInt(x.previous.revenue), fmtInt(x.current.revenue), ch2cell(x.current.revenue, x.previous.revenue)]);
        const tp = sum(x => x.previous.patients), tc = sum(x => x.current.patients), vp = sum(x => x.previous.visits), vc = sum(x => x.current.visits), rp = sum(x => x.previous.revenue), rc = sum(x => x.current.revenue);
        body.push([{ text: 'Sum of the four rows', bold: true }, fmtInt(tp), fmtInt(tc), ch2cell(tc, tp), fmtInt(vp), fmtInt(vc), fmtInt(rp), fmtInt(rc), ch2cell(rc, rp)]);
        addStyledTable(slide, [['Sub-category', `Pts ${pa}`, `Pts ${pc}`, 'Pts Δ', `Visits ${pa}`, `Visits ${pc}`, `Rev ${pa}`, `Rev ${pc}`, 'Rev Δ'], ...body], {
            x: L.MX, y: L.TOP, w: L.CW, colW: [3.5, 0.9, 0.9, 0.95, 1.0, 1.0, 1.5, 1.5, 0.883], rowH: 0.5, fontSize: 11, totalRow: true,
        });
        slide.addText('Pts = unique patients, Visits = patient × day, counted inside each sub-category — a patient in two sub-categories appears in both, so the last row is a plain sum and not a hospital total. PMI covers every corporate category other than State Fund, HIO, UHIA and Private; those categories also have their own rows in the hospital category table, so PMI overlaps with them.',
            T({ x: L.MX, y: L.TOP + 0.5 * (body.length + 1) + 0.2, w: L.CW, h: 0.8, fontSize: 11, italic: true, color: COLORS.tealSubtle, valign: 'top' }));

        // Department shares, one block per sub-category (top 3 + Other).
        const slide2 = newSlide(pptx);
        addHeader(slide2, `${cs.label} — Department Share`, `${pm} vs ${cm} · which department the money of each sub-category belongs to`);
        const rows = [];
        cs.parts.forEach(x => {
            if (!x.depts.length) return;
            const top = x.depts.slice(0, 3), rest = x.depts.slice(3);
            const list = rest.length ? [...top, { name: 'Other departments',
                current: { revenue: rest.reduce((n, d) => n + d.current.revenue, 0), share: rest.reduce((n, d) => n + d.current.share, 0) },
                previous: { revenue: rest.reduce((n, d) => n + d.previous.revenue, 0), share: rest.reduce((n, d) => n + d.previous.share, 0) } }] : top;
            list.forEach((d, i) => rows.push([{ text: i === 0 ? x.label : '', bold: true }, d.name, fmtInt(d.previous.revenue), fmtInt(d.current.revenue), `${fmt1(d.current.share)}%`, ch2cell(d.current.revenue, d.previous.revenue)]));
        });
        if (rows.length) {
            const rowH = Math.min(0.4, (L.BOT - L.TOP) / (rows.length + 1));
            addStyledTable(slide2, [['Sub-category', 'Department', `Rev ${pa}`, `Rev ${pc}`, `Share ${pc}`, 'Rev Δ'], ...rows], {
                x: L.MX, y: L.TOP, w: L.CW, colW: [3.6, 3.2, 1.6, 1.6, 1.0, 1.133], rowH, fontSize: rowH < 0.32 ? 10 : 11, align: ['left', 'left', 'right', 'right', 'right', 'right'],
            });
        }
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
            const base = opts.exMode ? 'Élite Care — Service Types, Excluding Outliers' : 'Élite Care — Comparison by Service Type';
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
        addHeader(slide, 'Hospital-Wide Financial Category Breakdown', `${pm} vs ${cm} · unique patients, visits and revenue by category`);
        const a = payload.categoryBreakdown.previous || [], b = payload.categoryBreakdown.current || [];
        const rows = capWithOther([...new Set([...a, ...b].map(r => r.name))].map(name => {
            const x = a.find(r => r.name === name) || { name }, y = b.find(r => r.name === name) || { name };
            return { name, patientsA: x.patients || 0, patientsB: y.patients || 0, visitsA: x.visits || 0, visitsB: y.visits || 0, revenueA: x.revenue || 0, revenueB: y.revenue || 0 };
        }).sort((x, y) => y.revenueB - x.revenueB), 9, 'Other');
        if (!rows.length) {
            const e = addPanel(pptx, slide, L.MX, L.TOP, L.CW, L.CH, null);
            slide.addText('No hospital-wide financial-category data is available for the selected periods.', T({ x: e.x, y: e.y, w: e.w, h: e.h, fontSize: 14, italic: true, color: COLORS.tealSubtle, align: 'center', valign: 'middle' }));
            return;
        }
        const wP = payload.wdPrevious || 1, wC = payload.wdCurrent || 1;
        const k = payload.kpiSummary;
        const sum = key => rows.reduce((s, r) => s + r[key], 0);
        const mk = r => [r.name, fmtInt(r.patientsA), fmtInt(r.patientsB), fmtInt(r.visitsA), fmtInt(r.visitsB), fmtInt(r.revenueA), fmtInt(r.revenueB), fmtInt(r.revenueA / wP), fmtInt(r.revenueB / wC), ch2cell(r.revenueB, r.revenueA)];
        // Total row = REAL hospital totals (unique patients / visits de-duplicated across categories), not the column sums.
        const tot = { name: 'Hospital total', patientsA: k.totalPatients.previous, patientsB: k.totalPatients.current, visitsA: k.totalVisits.previous, visitsB: k.totalVisits.current, revenueA: sum('revenueA'), revenueB: sum('revenueB') };
        const body = [...rows.map(mk), mk(tot).map((c, i) => (i === 0 ? { text: 'Hospital total', bold: true } : c))];
        const rowH = Math.min(0.46, (L.BOT - 0.4 - L.TOP) / (body.length + 1));
        addStyledTable(slide, [['Financial Category', `Pts ${pa}`, `Pts ${pc}`, `Visits ${pa}`, `Visits ${pc}`, `Rev ${pa}`, `Rev ${pc}`, `Rev/WD ${pa}`, `Rev/WD ${pc}`, 'Rev Δ'], ...body], {
            x: L.MX, y: L.TOP, w: L.CW, colW: [2.55, 0.8, 0.8, 0.9, 0.9, 1.35, 1.35, 1.15, 1.15, 1.183], rowH, fontSize: 10, totalRow: true,
        });
        slide.addText(`Pts = unique patients, Visits = patient × day. Category rows count a patient in every category they were billed under, so they can add up to more than the Hospital total row (which is de-duplicated). Rev/WD = revenue ÷ working days (${pm}: ${payload.wdPrevious}, ${cm}: ${payload.wdCurrent}).`,
            T({ x: L.MX, y: L.BOT - 0.38, w: L.CW, h: 0.4, fontSize: 9, italic: true, color: COLORS.tealSubtle, valign: 'top' }));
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
            if (dept.kinds) addSurgeryEndoSlide(pptx, payload, dept);
            addDeptSlide(pptx, payload, dept);
            if (excl && dept.outliers) {
                const ed = excl.departments.find(x => x.name === dept.name);
                if (ed) addDeptSlide(pptx, excl, { ...ed, outliers: dept.outliers, exMode: true });
            }
            if (!(SKIP_EMPTY_DIRECT_VIEW && (dept.name === ELITE_KEY || !hasEconomicComponent(dept)))) addDeptDirectSlide(pptx, payload, dept);
            addDeptCategorySlide(pptx, payload, dept);
            if (dept.name === ELITE_KEY && payload.economyServiceTypes) {
                addEconomyServiceTypeSlides(pptx, payload, payload.economyServiceTypes);
                if (excl && excl.economyServiceTypes && dept.outliers && (dept.outliers.current.count || dept.outliers.previous.count)) {
                    addEconomyServiceTypeSlides(pptx, excl, excl.economyServiceTypes, { exMode: true, outliers: dept.outliers });
                }
            }
        });
        addHospitalCategorySlide(pptx, payload);
        addCashSplitSlides(pptx, payload);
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