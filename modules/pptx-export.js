/**
 * pptx-export.js — Automatic "Performance Review" PowerPoint generator
 * ──────────────────────────────────────────────────────────────────────
 * WHY THIS EXISTS
 * ----------------
 * The July_27_2026_Performance_Review.pptx template you supplied is NOT an
 * editable PowerPoint underneath — every data slide (KPI summary, Daycare,
 * Surgical, Radiology, Interventional Radiology, Lab, BMT, ICU, Private/
 * Economic) is a single flat picture (screenshotted from another tool and
 * pasted in — you can see the small "NotebookLM" watermark in the corner
 * of several of them). There is no live text in those slides to search-
 * and-replace, which is why nothing could be "extracted into" it
 * automatically before now.
 *
 * This module instead REBUILDS those same-looking cards as real,
 * data-driven PowerPoint shapes — same dark-teal palette, same rounded
 * white cards, same colored up/down pill — so every number, every month
 * label and every arrow is generated fresh from your dashboard's own
 * normalized (per-working-day) figures each time you run it. Nothing is
 * hand-copied from Excel again.
 *
 * WHAT IT COVERS
 * ---------------
 * Only the slides your revenue module actually has numbers for:
 *   - Title slide (auto period labels)
 *   - Executive KPI summary (whole-hospital normalized totals)
 *   - One "Performance Comparison: <month> vs <month>" slide per revenue
 *     department (Daycare, Surgical, Radiology, Interventional Radiology,
 *     Lab, BMT, ICU, Private/Economic) — Visits/Working Day, Revenue/
 *     Working Day, Total Period Revenue, each with the prior month's
 *     value and a %-change pill.
 *   - Departmental Revenue per Working Day — Direct, Excluding Economy:
 *     one cross-department bar chart built from each department's OWN
 *     `directRevenue` (never inflated by Economy-attributed money), and
 *     the Economy/Private department itself is left off this particular
 *     chart entirely, so it reads as "what every real department's own
 *     service actually generated" with no Economy money mixed in
 *     anywhere on the slide.
 *   - Per-department "Patients & Revenue by Financial Category" slide,
 *     one per department card (built from dashboard.js's own
 *     `deptList[i].catBreakdown`), both periods side-by-side.
 *   - Hospital-Wide Financial Category Breakdown slide — total period
 *     revenue, revenue/working day, and patients/working day per
 *     financial category, both periods (built from `catList`, the same
 *     source the dashboard's own category-comparison table uses).
 *   - Thank-you slide
 *
 * It deliberately does NOT try to reproduce the call-center, physician-
 * breakdown, daily-trend, or reservation-vs-actual slides — dashboard.js
 * has no source data for those, so fabricating a "matching" slide for
 * them would just be silently wrong numbers wearing the right colors.
 * Build those manually, or hook up their real source and extend
 * PPTX_DEPT_SLIDES / buildPayloadFromCompare below the same way.
 *
 * HOW TO WIRE IT UP
 * -------------------
 * Load this file the same way dept-normalization.js is loaded, BEFORE
 * dashboard.js:
 *
 *   <script src="dept-normalization.js"></script>
 *   <script src="pptx-export.js"></script>
 *   <script src="dashboard.js"></script>
 *
 * Then, inside dashboard.js, add a method next to exportCompareExcel()
 * (see the exportComparePowerpoint() snippet in the accompanying patch)
 * that calls:
 *
 *   const payload = PptxExport.buildPayloadFromCompare(lastCompare, {
 *     deptName,               // (id) => name_ar, already in dashboard.js
 *     computeWorkingDays: (name, from, to) =>
 *       window.DeptNormalization.computeWorkingDays(name, from, to),
 *   });
 *   await PptxExport.exportComparePowerpoint(payload, 'Performance_Review.pptx');
 *
 * Wire that method to a toolbar button (mirrors the existing
 * "Export Excel" button) and every export from then on automatically
 * uses whatever period A/B is currently selected on the dashboard —
 * set the period once, click the button, get the deck.
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.PptxExport = factory();
    }
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    /* ── Visual language, sampled from the supplied template's own card
     * images (image7.png / image9.png) so the regenerated slides read as
     * the same deck, not a reskin. ─────────────────────────────────── */
    const COLORS = {
        teal:       '0B4650', // titles, icon circles, big numbers
        tealSubtle: '5C7B7E', // subtitles / secondary labels
        cardBg:     'FFFFFF',
        slideBg:    'F4F7F7',
        navy:       '0E2A3A', // title-slide background
        gray:       '667085', // "N in <Month>" comparison text
        upBg:       'ADE5C8',
        upText:     '1D5F39',
        downBg:     'D1725E',
        downText:   'FFFFFF',
        neutralBg:  'E4E7EB',
        neutralText:'4B5563',
        // Plain-text (not pill) versions of up/down, for table cells sitting
        // directly on a white card/table background.
        upTextAlt:   '1D7A48',
        downTextAlt: 'B3261E',
        tableHeaderBg: '0B4650',
        tableRowAlt:   'EEF3F3',
    };

    const ICONS = { visits: '\uD83D\uDC65', revenue: '\u2B50', total: '\uD83D\uDCCA' };

    /* ── Department slide configuration ────────────────────────────────
     * key            → display title on the slide
     * matchNames     → dashboard department name_ar values folded into
     *                  this one card (e.g. Daycare + Satellite Daycare)
     * Order here is the order slides are generated in.
     */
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
    // Table-cell version of pctChange: plain text + a text color, rather
    // than the card pill's background/text pair — used by every table
    // rendered on a white background (category-breakdown slides).
    function pctCell(current, previous) {
        const { pct, label } = pctChange(current, previous);
        if (pct === null) return { text: label, color: COLORS.neutralText };
        const text = `${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%`;
        return { text, color: pct >= 0 ? COLORS.upTextAlt : COLORS.downTextAlt };
    }
    // Rolls every row after the first (MAX-1) rows of an already-sorted
    // (largest-first) list into a single trailing "Other" row, so category
    // tables stay a fixed, readable height no matter how many financial
    // categories exist. Numeric fields are summed; `name` becomes otherLabel.
    function capWithOther(rows, max, otherLabel) {
        if (rows.length <= max) return rows;
        const kept = rows.slice(0, max - 1);
        const rest = rows.slice(max - 1);
        const numericKeys = Object.keys(rows[0]).filter(k => k !== 'name');
        const other = { name: otherLabel };
        numericKeys.forEach(k => { other[k] = rest.reduce((s, r) => s + (r[k] || 0), 0); });
        return [...kept, other];
    }
    function monthLabel(dateStr) {
        return new Date(dateStr + 'T00:00:00').toLocaleDateString('en-US', { month: 'long' });
    }
    function monthYearShort(dateStr) {
        return new Date(dateStr + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
    }
    function dayRangeLabel(from, to) {
        const a = new Date(from + 'T00:00:00'), b = new Date(to + 'T00:00:00');
        const sameMonth = a.getMonth() === b.getMonth() && a.getFullYear() === b.getFullYear();
        const monthFmt = d => d.toLocaleDateString('en-US', { month: 'short' });
        if (sameMonth) return `${monthFmt(a)} ${a.getDate()}–${b.getDate()}, ${b.getFullYear()}`;
        return `${monthFmt(a)} ${a.getDate()} – ${monthFmt(b)} ${b.getDate()}, ${b.getFullYear()}`;
    }

    /* ──────────────────────────────────────────────────────────────────
     * buildPayloadFromCompare(lastCompare, helpers)
     * ──────────────────────────────────────────────────────────────────
     * Turns the dashboard's raw comparison state into the plain-data
     * payload the renderer below consumes. Nothing here touches the
     * DOM or the network — pure data shaping — so it can be unit-tested
     * with a mock `lastCompare` object (see generate_demo.js).
     *
     * Convention: Period A = CURRENT period, Period B = PREVIOUS
     * (comparison) period — matches the "87.9 / 80.1 in June" pattern
     * on the template cards (big number = current, small caption =
     * previous month).
     */
    function buildPayloadFromCompare(lastCompare, helpers) {
        const { mA, mB, wdA, wdB, fromA, toA, fromB, toB } = lastCompare;
        // Admissions-module figures (ICU bed-day %, BMT avg length of stay),
        // fetched by dashboard.js's fetchAdmissionsForCompare(). May be null.
        const adm = lastCompare.adm || null;
        const deptName = helpers.deptName;
        const computeWorkingDays = helpers.computeWorkingDays;

        const deptWdA = name => computeWorkingDays(name, fromA, toA);
        const deptWdB = name => computeWorkingDays(name, fromB, toB);

        // id -> resolved name_ar, and a raw-metrics-by-name lookup for both periods
        function byName(metrics) {
            const map = {};
            (metrics.deptList || []).forEach(d => {
                const nm = deptName ? deptName(d.id) : d.name;
                if (!map[nm]) map[nm] = { revenue: 0, directRevenue: 0, patients: 0, visitsRaw: 0, catBreakdown: [] };
                map[nm].revenue += Number(d.revenue || 0);
                map[nm].directRevenue += Number(d.directRevenue ?? d.revenueExcludingEconomy ?? d.ownRevenue ?? d.directRev ?? d.revenue ?? 0);
                map[nm].patients += Number(d.patients || 0);
                map[nm].visitsRaw += Object.values(d.dailyPats || {}).reduce((s, v) => s + Number(v || 0), 0);
                map[nm].catBreakdown.push(...toCategoryRows(d.catBreakdown));
            });
            return map;
        }
        const aByName = byName(mA);
        const bByName = byName(mB);

        const departments = PPTX_DEPT_SLIDES.map(cfg => {
            let aRev = 0, bRev = 0, aDirectRev = 0, bDirectRev = 0, aPatients = 0, bPatients = 0;
            let aVisitsRaw = 0, bVisitsRaw = 0;
            let aCats = [], bCats = [];
            let wA = null, wB = null;
            cfg.matchNames.forEach(nm => {
                const a = aByName[nm], b = bByName[nm];
                if (a) { aRev += a.revenue; aDirectRev += a.directRevenue; aPatients += a.patients; aVisitsRaw += a.visitsRaw; aCats.push(...a.catBreakdown); }
                if (b) { bRev += b.revenue; bDirectRev += b.directRevenue; bPatients += b.patients; bVisitsRaw += b.visitsRaw; bCats.push(...b.catBreakdown); }
                // All matchNames for a given card share the same normalization
                // rule in dept-normalization.js, so the first resolvable name
                // gives the correct divisor for the whole group.
                if (wA === null) wA = deptWdA(nm);
                if (wB === null) wB = deptWdB(nm);
            });
            wA = wA || wdA; wB = wB || wdB;
            // ICU / BMT: visits are not the meaningful number — attach the
            // admissions-module metrics instead (rendered by addDeptSlide).
            let admissions = null;
            if (cfg.kind === 'bmt') {
                admissions = {
                    avgStay: {
                        current: adm && adm.bmtA ? adm.bmtA.avgStayDays : null,
                        previous: adm && adm.bmtB ? adm.bmtB.avgStayDays : null,
                    },
                };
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
            return {
                name: cfg.key,
                kind: cfg.kind || null,
                admissions,
                visitsPerWd: { current: aVisitsRaw / wA, previous: bVisitsRaw / wB },
                revenuePerWd: { current: aRev / wA, previous: bRev / wB },
                totalPeriodRevenue: { current: aRev, previous: bRev },
                directRevenuePerWd: { current: (cfg.key === 'Private (Economic)' ? 0 : aDirectRev / wA), previous: (cfg.key === 'Private (Economic)' ? 0 : bDirectRev / wB) },
                directPeriodRevenue: { current: (cfg.key === 'Private (Economic)' ? 0 : aDirectRev), previous: (cfg.key === 'Private (Economic)' ? 0 : bDirectRev) },
                patients: { current: aPatients, previous: bPatients },
                categoryBreakdown: { current: normalizeCategories(aCats), previous: normalizeCategories(bCats) },
            };
        });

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
            categoryBreakdown: { current: categoriesA, previous: categoriesB },
            wdCurrent: wdA,
            wdPrevious: wdB,
            directWdCurrent: wdA,
            directWdPrevious: wdB,
        };
    }

    /* ──────────────────────────────────────────────────────────────────
     * buildComparePptx(PptxGenJSCtor, payload) → pptx instance
     * ──────────────────────────────────────────────────────────────── */
    function buildComparePptx(PptxGenJSCtor, payload) {
        const pptx = new PptxGenJSCtor();
        pptx.layout = 'LAYOUT_WIDE'; // 13.33 x 7.5 in

        const SLIDE_W = 13.333;
        addTitleSlide(pptx, payload, SLIDE_W);
        if (payload.kpiSummary) addKpiSlide(pptx, payload, SLIDE_W);
        payload.departments.forEach(dept => {
            addDeptSlide(pptx, payload, dept, SLIDE_W);
            addDeptExcludedRevenueSlide(pptx, payload, dept, SLIDE_W);
            addDeptCategorySlide(pptx, payload, dept, SLIDE_W);
        });
        addHospitalCategorySlide(pptx, payload, SLIDE_W);
        addThankYouSlide(pptx, SLIDE_W);
        return pptx;
    }

    function addTitleSlide(pptx, payload, SLIDE_W) {
        const slide = pptx.addSlide();
        slide.background = { color: COLORS.navy };
        slide.addText('Gustave Roussy International — Egypt', {
            x: 0.7, y: 1.5, w: SLIDE_W - 1.4, h: 0.5,
            fontFace: 'Arial', fontSize: 16, color: 'A9C4CC', isTextBox: true,
        });
        slide.addText(`${payload.monthLabelCurrent} Revenue & Volume Review`, {
            x: 0.7, y: 1.95, w: SLIDE_W - 1.4, h: 1.0,
            fontFace: 'Arial', fontSize: 34, bold: true, color: 'FFFFFF', isTextBox: true,
        });
        slide.addText('Executive Departmental Performance Comparison', {
            x: 0.7, y: 2.85, w: SLIDE_W - 1.4, h: 0.5,
            fontFace: 'Arial', fontSize: 16, color: 'CBD9DC', isTextBox: true,
        });

        const boxY = 3.7, boxH = 0.95, boxW = 4.6, gap = 0.6;
        const box1X = (SLIDE_W - (boxW * 2 + gap)) / 2;
        const box2X = box1X + boxW + gap;
        [
            { x: box1X, label: 'Comparison Period', value: payload.subtitlePrevious },
            { x: box2X, label: 'Current Period', value: payload.subtitleCurrent },
        ].forEach(b => {
            slide.addShape('roundRect', { x: b.x, y: boxY, w: boxW, h: boxH, rectRadius: 0.08, fill: { color: '15414F' }, line: { color: '2B5F6C', width: 1 } });
            slide.addText(b.label, { x: b.x, y: boxY + 0.12, w: boxW, h: 0.3, align: 'center', fontFace: 'Arial', fontSize: 12, color: '9FC2C9', isTextBox: true });
            slide.addText(b.value, { x: b.x, y: boxY + 0.44, w: boxW, h: 0.4, align: 'center', fontFace: 'Arial', fontSize: 14, bold: true, color: 'FFFFFF', isTextBox: true });
        });

        slide.addText(
            'All daily operational metrics (Visits and Revenue per Working Day) have been normalized by actual working day ' +
            'counts to ensure a true, frictionless comparison. Total Period Revenue reflects absolute financial output.',
            { x: 0.7, y: 5.1, w: SLIDE_W - 1.4, h: 0.6, align: 'center', fontFace: 'Arial', fontSize: 10.5, italic: true, color: '8FAAAF', isTextBox: true }
        );
        slide.addText('GUSTAVE ROUSSY', { x: 0.7, y: SLIDE_W > 0 ? 6.85 : 6.85, w: 3, h: 0.4, fontFace: 'Arial', fontSize: 12, bold: true, color: 'FFFFFF', isTextBox: true });
    }

    function addThankYouSlide(pptx, SLIDE_W) {
        const slide = pptx.addSlide();
        slide.background = { color: COLORS.navy };
        slide.addText('Thank you', {
            x: 0, y: 3.1, w: SLIDE_W, h: 1.0, align: 'center',
            fontFace: 'Arial', fontSize: 30, color: 'FFFFFF', isTextBox: true,
        });
        slide.addText('GUSTAVE ROUSSY', {
            x: 0, y: 4.1, w: SLIDE_W, h: 0.4, align: 'center',
            fontFace: 'Arial', fontSize: 13, bold: true, color: 'FFFFFF', isTextBox: true,
        });
    }

    /* Shared card row used by both the KPI summary slide and every
     * department slide — `cards` is an array of {icon, label, current,
     * previous, fmt} where fmt is 'int' | '1dp'. */
    function addCardRow(slide, cards, opts) {
        const { startX, startY, cardW, cardH, gap } = opts;
        cards.forEach((c, i) => {
            const x = startX + i * (cardW + gap);
            const y = startY;

            slide.addShape('roundRect', {
                x, y, w: cardW, h: cardH, rectRadius: 0.06,
                fill: { color: COLORS.cardBg },
                shadow: { type: 'outer', color: '000000', opacity: 0.18, blur: 8, offset: 3, angle: 90 },
                line: { color: 'E7ECEC', width: 0.75 },
            });

            // Fixed internal layout — content must fit within the SMALLEST
            // cardH this function is ever called with (the two-row KPI
            // slide, cardH 2.7"). Verified against 150dpi renders: with
            // these offsets the pill's bottom edge sits at y+2.54, leaving
            // a margin inside a 2.7" card and, on the taller (3.15") dept
            // slide cards, extra breathing room below.
            const iconD = 0.56;
            slide.addShape('ellipse', {
                x: x + 0.28, y: y + 0.26, w: iconD, h: iconD,
                fill: { color: COLORS.teal }, line: { type: 'none' },
            });
            slide.addText(c.icon, {
                x: x + 0.28, y: y + 0.26, w: iconD, h: iconD, align: 'center', valign: 'middle',
                fontSize: 18, isTextBox: true,
            });

            slide.addText(c.label, {
                x: x + 0.28, y: y + 0.92, w: cardW - 0.56, h: 0.3,
                fontFace: 'Arial', fontSize: 13, color: COLORS.teal, isTextBox: true,
            });

            const missing = c.current == null;
            const fmtVal = v => v == null ? '—' : (c.fmt === 'pct' ? `${fmt1(v)}%` : (c.fmt === '1dp' || c.fmt === 'days') ? fmt1(v) : fmtInt(v));
            const current = fmtVal(c.current);
            slide.addText(current, {
                x: x + 0.28, y: y + 1.22, w: cardW - 0.56, h: 0.55,
                fontFace: 'Arial', fontSize: 27, bold: true, color: COLORS.teal, isTextBox: true,
            });

            const prevStr = fmtVal(c.previous);
            slide.addText(c.fmt === 'days' && c.previous != null ? `${prevStr} days in ${c.previousMonth}` : `${prevStr} in ${c.previousMonth}`, {
                x: x + 0.28, y: y + 1.8, w: cardW - 0.56, h: 0.28,
                fontFace: 'Arial', fontSize: 11.5, color: COLORS.gray, isTextBox: true,
            });

            // Occupancy cards show the change in percentage POINTS (78% → 82%
            // is +4.0 pp), every other card the relative % change.
            let { pct, label } = (c.current == null || c.previous == null) ? { pct: null, label: '—' } : pctChange(c.current, c.previous);
            let ppDelta = null;
            if (c.fmt === 'pct' && c.current != null && c.previous != null) { ppDelta = c.current - c.previous; pct = ppDelta; }
            const isUp = pct === null ? label === 'New' : pct >= 0;
            const pillText = pct === null ? label : ppDelta !== null
                ? `${pct >= 0 ? '\u25B2' : '\u25BC'} ${pct >= 0 ? '+' : ''}${pct.toFixed(1)} pp`
                : `${pct >= 0 ? '\u25B2' : '\u25BC'} ${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%`;
            const pillFill = pct === null ? COLORS.neutralBg : (isUp ? COLORS.upBg : COLORS.downBg);
            const pillTextColor = pct === null ? COLORS.neutralText : (isUp ? COLORS.upText : COLORS.downText);
            const pillW = 1.5, pillH = 0.38;
            slide.addShape('roundRect', {
                x: x + (cardW - pillW) / 2, y: y + 2.16, w: pillW, h: pillH, rectRadius: pillH / 2,
                fill: { color: pillFill }, line: { type: 'none' },
            });
            slide.addText(pillText, {
                x: x + (cardW - pillW) / 2, y: y + 2.16, w: pillW, h: pillH, align: 'center', valign: 'middle',
                fontFace: 'Arial', fontSize: 13, bold: true, color: pillTextColor, isTextBox: true, margin: 0,
            });
        });
    }

    function addDeptSlide(pptx, payload, dept, SLIDE_W) {
        const slide = pptx.addSlide();
        slide.background = { color: COLORS.slideBg };

        slide.addText(dept.name, {
            x: 0.55, y: 0.35, w: SLIDE_W - 1.1, h: 0.65,
            fontFace: 'Arial', fontSize: 30, bold: true, color: COLORS.teal, isTextBox: true,
        });
        slide.addText(`Performance Comparison: ${payload.monthLabelPrevious} vs ${payload.monthLabelCurrent}`, {
            x: 0.55, y: 0.98, w: SLIDE_W - 1.1, h: 0.4,
            fontFace: 'Arial', fontSize: 14, color: COLORS.tealSubtle, isTextBox: true,
        });

        const cardW = 3.78, gap = 0.3;
        const totalW = cardW * 3 + gap * 2;
        const startX = (SLIDE_W - totalW) / 2;

        const pm = payload.monthLabelPrevious;
        const revCards = [
            { icon: ICONS.revenue, label: 'Revenue per Working Day', current: dept.revenuePerWd.current, previous: dept.revenuePerWd.previous, previousMonth: pm, fmt: 'int' },
            { icon: ICONS.total, label: 'Total Period Revenue', current: dept.totalPeriodRevenue.current, previous: dept.totalPeriodRevenue.previous, previousMonth: pm, fmt: 'int' },
        ];
        if (dept.kind === 'icu' && dept.admissions) {
            // ICU: bed-days occupancy (total + State fund incl. UHIA + Private)
            // replaces the visits card. Two rows, same geometry as the KPI slide.
            const a = dept.admissions;
            if (a.elapsedDays && a.daysInMonth && a.elapsedDays < a.daysInMonth) {
                slide.addText(`${payload.monthLabelCurrent} counted month-to-date: ${a.elapsedDays} of ${a.daysInMonth} days`, {
                    x: 0.55, y: 1.2, w: SLIDE_W - 1.1, h: 0.3,
                    fontFace: 'Arial', fontSize: 11, italic: true, color: COLORS.tealSubtle, isTextBox: true,
                });
            }
            const w3 = 2.95, g3 = 0.28, sx3 = (SLIDE_W - (w3 * 3 + g3 * 2)) / 2;
            addCardRow(slide, [
                { icon: ICONS.total, label: 'ICU Bed-Days Occupancy', current: a.total.current, previous: a.total.previous, previousMonth: pm, fmt: 'pct' },
                { icon: ICONS.visits, label: 'State Fund + UHIA Beds', current: a.state.current, previous: a.state.previous, previousMonth: pm, fmt: 'pct' },
                { icon: ICONS.visits, label: 'Private Beds', current: a.private.current, previous: a.private.previous, previousMonth: pm, fmt: 'pct' },
            ], { startX: sx3, startY: 1.5, cardW: w3, cardH: 2.6, gap: g3 });
            const sx2 = (SLIDE_W - (w3 * 2 + g3)) / 2;
            addCardRow(slide, revCards, { startX: sx2, startY: 4.45, cardW: w3, cardH: 2.6, gap: g3 });
        } else if (dept.kind === 'bmt' && dept.admissions) {
            // BMT: average length of stay per patient (days) replaces visits.
            addCardRow(slide, [
                { icon: ICONS.visits, label: 'Avg. Stay per Patient (days)', current: dept.admissions.avgStay.current, previous: dept.admissions.avgStay.previous, previousMonth: pm, fmt: 'days' },
                ...revCards,
            ], { startX, startY: 1.7, cardW, cardH: 2.85, gap });
        } else {
            addCardRow(slide, [
                { icon: ICONS.visits, label: 'Visits per Working Day', current: dept.visitsPerWd.current, previous: dept.visitsPerWd.previous, previousMonth: pm, fmt: '1dp' },
                ...revCards,
            ], { startX, startY: 1.7, cardW, cardH: 2.85, gap });
        }

        slide.addText('GUSTAVE ROUSSY', {
            x: SLIDE_W - 2.3, y: 6.95, w: 2, h: 0.35,
            fontFace: 'Arial', fontSize: 10, bold: true, color: COLORS.tealSubtle, isTextBox: true,
        });
    }

    function addKpiSlide(pptx, payload, SLIDE_W) {
        const slide = pptx.addSlide();
        slide.background = { color: COLORS.slideBg };
        const k = payload.kpiSummary;

        slide.addText('Executive KPI Summary', {
            x: 0.55, y: 0.35, w: SLIDE_W - 1.1, h: 0.55,
            fontFace: 'Arial', fontSize: 26, bold: true, color: COLORS.teal, isTextBox: true,
        });
        slide.addText(`${payload.monthLabelPrevious} vs ${payload.monthLabelCurrent} — normalized per working day`, {
            x: 0.55, y: 0.92, w: SLIDE_W - 1.1, h: 0.4,
            fontFace: 'Arial', fontSize: 13, color: COLORS.tealSubtle, isTextBox: true,
        });

        const cardW = 2.95, gap = 0.28;
        const totalW = cardW * 3 + gap * 2;
        const startX = (SLIDE_W - totalW) / 2;
        const row1 = [
            { icon: ICONS.total, label: 'Total Revenue (EGP)', current: k.totalRevenue.current, previous: k.totalRevenue.previous, fmt: 'int' },
            { icon: ICONS.revenue, label: 'Revenue / Working Day', current: k.revenuePerWd.current, previous: k.revenuePerWd.previous, fmt: 'int' },
            { icon: ICONS.visits, label: 'Total Visits', current: k.totalVisits.current, previous: k.totalVisits.previous, fmt: 'int' },
        ];
        const row2 = [
            { icon: ICONS.visits, label: 'Visits / Working Day', current: k.visitsPerWd.current, previous: k.visitsPerWd.previous, fmt: '1dp' },
            { icon: ICONS.total, label: 'Unique Patients', current: k.totalPatients.current, previous: k.totalPatients.previous, fmt: 'int' },
            { icon: ICONS.visits, label: 'Patients / Working Day', current: k.patientsPerWd.current, previous: k.patientsPerWd.previous, fmt: '1dp' },
        ];
        // cardH 2.6" comfortably contains the card content (pill bottom
        // edge at +2.54"); rowStep 2.95" leaves a clean 0.35" gap between
        // row 1's cards and row 2's, and a ~0.45" margin below row 2 —
        // verified against a 150dpi render, no overlap either place.
        const kpiCardH = 2.6, rowStep = 2.95, kpiStartY = 1.5;
        [row1, row2].forEach((row, i) => {
            addCardRow(slide, row.map(c => ({ ...c, previousMonth: payload.monthLabelPrevious })),
                { startX, startY: kpiStartY + i * rowStep, cardW, cardH: kpiCardH, gap });
        });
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

    function addTableHeader(slide, x, y, widths, labels) {
        let cx = x;
        labels.forEach((label, i) => {
            slide.addShape('rect', { x: cx, y, w: widths[i], h: 0.42, fill: { color: COLORS.tableHeaderBg }, line: { color: COLORS.tableHeaderBg, width: 0.5 } });
            slide.addText(label, { x: cx + 0.06, y: y + 0.07, w: widths[i] - 0.12, h: 0.25, fontFace: 'Arial', fontSize: 9.5, bold: true, color: 'FFFFFF', align: i === 0 ? 'left' : 'right', margin: 0, isTextBox: true });
            cx += widths[i];
        });
    }

    // CONVENTION (matches addModernCategoryRows / addHospitalCategorySlide):
    //   rowsA = PREVIOUS period rows, rowsB = CURRENT period rows.
    // (Not the dashboard's "Period A = current" naming — columns are labelled
    // with month names to avoid that ambiguity.)
    function addCategoryTable(slide, rowsA, rowsB, payload, opts) {
        const { x, y, w, h, title, includeDirect } = opts;
        slide.addText(title, { x, y, w, h: 0.35, fontFace: 'Arial', fontSize: 16, bold: true, color: COLORS.teal, isTextBox: true });
        const rows = capWithOther([...new Set([...rowsA, ...rowsB].map(r => r.name))].map(name => {
            const a = rowsA.find(r => r.name === name) || { name };
            const b = rowsB.find(r => r.name === name) || { name };
            return { name, aPatients: a.patients || 0, bPatients: b.patients || 0, aRevenue: a.revenue || 0, bRevenue: b.revenue || 0, aDirect: a.directRevenue || 0, bDirect: b.directRevenue || 0 };
        }).sort((a, b) => b.aRevenue - a.aRevenue), 7, 'Other');
        const widths = includeDirect ? [2.45, 1.15, 1.15, 1.05, 1.35, 1.35] : [2.65, 1.2, 1.2, 1.25, 1.35];
        const labels = includeDirect ? [ 'Financial Category', `Patients ${payload.monthLabelPrevious}`, `Patients ${payload.monthLabelCurrent}`, `Rev / WD ${payload.monthLabelPrevious}`, `Rev / WD ${payload.monthLabelCurrent}`, 'Change'] : ['Financial Category', `Patients ${payload.monthLabelPrevious}`, `Patients ${payload.monthLabelCurrent}`, `Revenue ${payload.monthLabelPrevious}`, `Revenue ${payload.monthLabelCurrent}`];
        addTableHeader(slide, x, y + 0.4, widths, labels);
        const rowH = Math.min(0.46, (h - 0.92) / Math.max(rows.length, 1));
        rows.forEach((r, i) => {
            const ry = y + 0.82 + i * rowH;
            const fill = i % 2 ? COLORS.tableRowAlt : 'FFFFFF';
            let cx = x;
            const vals = includeDirect
                ? [r.name, fmtInt(r.aPatients), fmtInt(r.bPatients), fmt1(r.aDirect / (payload.directWdPrevious || 1)), fmt1(r.bDirect / (payload.directWdCurrent || 1)), pctCell(r.bRevenue, r.aRevenue).text]
                : [r.name, fmtInt(r.aPatients), fmtInt(r.bPatients), fmtInt(r.aRevenue), fmtInt(r.bRevenue)];
            vals.forEach((v, j) => {
                slide.addShape('rect', { x: cx, y: ry, w: widths[j], h: rowH, fill: { color: fill }, line: { color: 'D9E2E2', width: 0.35 } });
                slide.addText(String(v), { x: cx + 0.06, y: ry + Math.max(0.03, (rowH - 0.2) / 2), w: widths[j] - 0.12, h: 0.2, fontFace: 'Arial', fontSize: rowH < 0.4 ? 8 : 9, color: j === 0 ? COLORS.teal : COLORS.gray, bold: j === 0, align: j === 0 ? 'left' : 'right', margin: 0, isTextBox: true });
                cx += widths[j];
            });
        });
    }

    function addMiniKpi(slide, x, y, w, label, current, previous, fmt, previousMonth, accent) {
        slide.addShape('roundRect', { x, y, w, h: 1.05, rectRadius: 0.06, fill: { color: 'FFFFFF' }, line: { color: 'E3EBEB', width: 0.7 }, shadow: { type: 'outer', color: '000000', opacity: 0.12, blur: 5, offset: 2, angle: 90 } });
        slide.addShape('rect', { x, y, w: 0.08, h: 1.05, fill: { color: accent }, line: { type: 'none' } });
        slide.addText(label, { x: x + 0.22, y: y + 0.15, w: w - 0.35, h: 0.2, fontFace: 'Arial', fontSize: 9.5, color: COLORS.tealSubtle, bold: true, isTextBox: true });
        slide.addText(fmt === '1dp' ? fmt1(current) : fmtInt(current), { x: x + 0.22, y: y + 0.38, w: w - 0.35, h: 0.35, fontFace: 'Arial', fontSize: 21, bold: true, color: COLORS.teal, isTextBox: true });
        // % change vs previous period (right-aligned on the value line)
        const kc = pctCell(current, previous);
        slide.addText(kc.text, { x: x + w - 1.35, y: y + 0.45, w: 1.2, h: 0.25, fontFace: 'Arial', fontSize: 12, bold: true, color: kc.color, align: 'right', isTextBox: true });
        slide.addText(`${fmt === '1dp' ? fmt1(previous) : fmtInt(previous)} in ${previousMonth}`, { x: x + 0.22, y: y + 0.76, w: w - 0.35, h: 0.18, fontFace: 'Arial', fontSize: 8.5, color: COLORS.gray, isTextBox: true });
    }

    function addModernCategoryRows(slide, rowsA, rowsB, x, y, w, h, payload) {
        const names = [...new Set([...rowsA, ...rowsB].map(r => r.name))];
        const rows = capWithOther(names.map(name => { const a = rowsA.find(r => r.name === name) || { name }; const b = rowsB.find(r => r.name === name) || { name }; return { name, aPatients: a.patients || 0, bPatients: b.patients || 0, aRevenue: a.revenue || 0, bRevenue: b.revenue || 0 }; }).sort((a,b) => b.aRevenue - a.aRevenue), 6, 'Other');
        const rowH = Math.min(0.42, h / Math.max(rows.length + 1, 1));
        slide.addShape('roundRect', { x, y, w, h, rectRadius: 0.05, fill: { color: 'FFFFFF' }, line: { color: 'E3EBEB', width: 0.7 }, shadow: { type: 'outer', color: '000000', opacity: 0.1, blur: 5, offset: 2, angle: 90 } });
        slide.addText('Financial category detail', { x: x + 0.2, y: y + 0.16, w: w - 0.4, h: 0.25, fontFace: 'Arial', fontSize: 12, bold: true, color: COLORS.teal, isTextBox: true });
        const headerY = y + 0.52;
        // Columns (x offsets inside the card): category | patients prev | patients cur |
        // revenue prev | revenue cur | revenue change. Month abbreviations keep headers
        // on one line. NOTE: rowsA = PREVIOUS period, rowsB = CURRENT period here.
        const prevAbbr = String(payload.monthLabelPrevious).slice(0, 3), curAbbr = String(payload.monthLabelCurrent).slice(0, 3);
        const cols = { name: [0.25, 1.4], pP: [1.65, 0.65], pC: [2.3, 0.65], pChg: [2.95, 1.05], rP: [4.0, 0.8], rC: [4.8, 0.8], chg: [5.6, 1.4] };
        const hdr = (key, label, align) => slide.addText(label, { x: x + cols[key][0], y: headerY, w: cols[key][1], h: 0.18, fontFace: 'Arial', fontSize: 8.5, bold: true, color: COLORS.tealSubtle, align, isTextBox: true });
        hdr('name', 'Category', 'left');
        hdr('pP', `Pts ${prevAbbr}`, 'right'); hdr('pC', `Pts ${curAbbr}`, 'right'); hdr('pChg', 'Pts change', 'right');
        hdr('rP', `Rev ${prevAbbr}`, 'right'); hdr('rC', `Rev ${curAbbr}`, 'right');
        hdr('chg', 'Rev change', 'right');
        const cell = (key, ry, text, color, bold) => slide.addText(text, { x: x + cols[key][0], y: ry + 0.03, w: cols[key][1], h: 0.18, fontFace: 'Arial', fontSize: 9, color, bold: !!bold, align: key === 'name' ? 'left' : 'right', isTextBox: true });
        rows.forEach((r, i) => {
            const ry = y + 0.78 + i * rowH;
            slide.addShape('roundRect', { x: x + 0.15, y: ry - 0.04, w: w - 0.3, h: rowH - 0.03, rectRadius: 0.025, fill: { color: i % 2 ? 'F5F8F8' : 'FFFFFF' }, line: { type: 'none' } });
            cell('name', ry, r.name, COLORS.teal, true);
            cell('pP', ry, fmtInt(r.aPatients), COLORS.gray);
            cell('pC', ry, fmtInt(r.bPatients), COLORS.teal);
            const pp = pctCell(r.bPatients, r.aPatients); // (current, previous)
            cell('pChg', ry, pp.text, pp.color, true);
            cell('rP', ry, fmtInt(r.aRevenue), COLORS.gray);
            cell('rC', ry, fmtInt(r.bRevenue), COLORS.teal);
            const pc = pctCell(r.bRevenue, r.aRevenue); // (current, previous)
            cell('chg', ry, pc.text, pc.color, true);
        });
    }

    function addDeptCategorySlide(pptx, payload, dept, SLIDE_W) {
        const slide = pptx.addSlide(); slide.background = { color: COLORS.slideBg };
        slide.addText(`${dept.name} | Financial Category Mix`, { x: 0.55, y: 0.35, w: SLIDE_W - 1.1, h: 0.55, fontFace: 'Arial', fontSize: 27, bold: true, color: COLORS.teal, isTextBox: true });
        slide.addText(`${payload.monthLabelPrevious} vs ${payload.monthLabelCurrent} | patients and revenue by financial category`, { x: 0.55, y: 0.93, w: SLIDE_W - 1.1, h: 0.25, fontFace: 'Arial', fontSize: 12.5, color: COLORS.tealSubtle, isTextBox: true });
        const catsA = dept.categoryBreakdown.previous || [], catsB = dept.categoryBreakdown.current || [];
        const totalA = catsA.reduce((n,r) => n + (r.revenue || 0), 0), totalB = catsB.reduce((n,r) => n + (r.revenue || 0), 0);
        const patsA = catsA.reduce((n,r) => n + (r.patients || 0), 0), patsB = catsB.reduce((n,r) => n + (r.patients || 0), 0);
        addMiniKpi(slide, 0.7, 1.35, 3.85, 'TOTAL PATIENTS', patsB, patsA, 'int', payload.monthLabelPrevious, '3E9B85');
        addMiniKpi(slide, 4.75, 1.35, 3.85, 'TOTAL PERIOD REVENUE', totalB, totalA, 'int', payload.monthLabelPrevious, '0B4650');
        addMiniKpi(slide, 8.8, 1.35, 3.85, 'REVENUE / WORKING DAY', totalB / (payload.wdCurrent || 1), totalA / (payload.wdPrevious || 1), 'int', payload.monthLabelPrevious, 'D19A3A');
        addModernCategoryRows(slide, catsA, catsB, 0.7, 2.75, 7.25, 3.55, payload);
        slide.addShape('roundRect', { x: 8.2, y: 2.75, w: 4.45, h: 3.55, rectRadius: 0.05, fill: { color: '0B4650' }, line: { color: '0B4650', width: 0.5 } });
        slide.addText('Reading the change', { x: 8.55, y: 3.15, w: 3.75, h: 0.3, fontFace: 'Arial', fontSize: 17, bold: true, color: 'FFFFFF', isTextBox: true });
        slide.addText(`Current period revenue\n${fmtInt(totalB)} EGP`, { x: 8.55, y: 3.75, w: 3.75, h: 0.75, fontFace: 'Arial', fontSize: 20, bold: true, color: 'FFFFFF', isTextBox: true });
        const ch = pctCell(totalB, totalA);
        slide.addText(`${ch.text} vs ${payload.monthLabelPrevious}`, { x: 8.55, y: 4.75, w: 3.75, h: 0.35, fontFace: 'Arial', fontSize: 15, bold: true, color: ch.color === COLORS.upTextAlt ? 'ADE5C8' : 'F5B3A8', isTextBox: true });
        slide.addText('The table keeps the category-level patient counts visible while the KPI cards preserve the clean department-slide hierarchy.', { x: 8.55, y: 5.35, w: 3.55, h: 0.55, fontFace: 'Arial', fontSize: 10.5, color: 'C8D9DC', isTextBox: true });
        slide.addText('GUSTAVE ROUSSY', { x: SLIDE_W - 2.3, y: 6.95, w: 2, h: 0.35, fontFace: 'Arial', fontSize: 10, bold: true, color: COLORS.tealSubtle, isTextBox: true });
    }

    function addDeptExcludedRevenueSlide(pptx, payload, dept, SLIDE_W) {
        const slide = pptx.addSlide(); slide.background = { color: 'ECF5F3' };
        slide.addText(`${dept.name} | Direct Revenue View`, { x: 0.55, y: 0.35, w: SLIDE_W - 1.1, h: 0.55, fontFace: 'Arial', fontSize: 27, bold: true, color: COLORS.teal, isTextBox: true });
        slide.addText(`Economic-attributed revenue excluded | ${payload.monthLabelPrevious} vs ${payload.monthLabelCurrent}`, { x: 0.55, y: 0.93, w: SLIDE_W - 1.1, h: 0.25, fontFace: 'Arial', fontSize: 12.5, color: COLORS.tealSubtle, isTextBox: true });
        slide.addShape('roundRect', { x: 0.7, y: 1.45, w: 12.0, h: 0.55, rectRadius: 0.05, fill: { color: 'D5ECE5' }, line: { color: 'B9DDD3', width: 0.6 } });
        slide.addText('This view isolates the department’s direct revenue and removes the Private / Economic collection component from the department comparison.', { x: 0.95, y: 1.62, w: 11.5, h: 0.2, fontFace: 'Arial', fontSize: 11, color: COLORS.upText, isTextBox: true });
        addMiniKpi(slide, 0.7, 2.35, 3.8, 'DIRECT REVENUE / WORKING DAY', dept.directRevenuePerWd.current, dept.directRevenuePerWd.previous, 'int', payload.monthLabelPrevious, '3E9B85');
        addMiniKpi(slide, 4.77, 2.35, 3.8, 'DIRECT PERIOD REVENUE', dept.directPeriodRevenue.current, dept.directPeriodRevenue.previous, 'int', payload.monthLabelPrevious, '0B4650');
        addMiniKpi(slide, 8.84, 2.35, 3.8, 'REMOVED ECONOMIC COMPONENT', Math.max(0, dept.totalPeriodRevenue.current - dept.directPeriodRevenue.current), Math.max(0, dept.totalPeriodRevenue.previous - dept.directPeriodRevenue.previous), 'int', payload.monthLabelPrevious, 'D19A3A');
        slide.addShape('roundRect', { x: 0.7, y: 3.75, w: 12.0, h: 2.0, rectRadius: 0.05, fill: { color: 'FFFFFF' }, line: { color: 'D7E8E4', width: 0.7 }, shadow: { type: 'outer', color: '000000', opacity: 0.1, blur: 5, offset: 2, angle: 90 } });
        slide.addText('Direct revenue interpretation', { x: 1.05, y: 4.15, w: 4.5, h: 0.3, fontFace: 'Arial', fontSize: 17, bold: true, color: COLORS.teal, isTextBox: true });
        const ch = pctCell(dept.directRevenuePerWd.current, dept.directRevenuePerWd.previous);
        slide.addText(`${fmtInt(dept.directRevenuePerWd.current)} EGP / working day`, { x: 1.05, y: 4.75, w: 4.5, h: 0.45, fontFace: 'Arial', fontSize: 23, bold: true, color: COLORS.teal, isTextBox: true });
        slide.addText(`${ch.text} normalized change vs ${payload.monthLabelPrevious}`, { x: 1.05, y: 5.25, w: 5, h: 0.25, fontFace: 'Arial', fontSize: 11, bold: true, color: ch.color, isTextBox: true });
        slide.addText('Use this companion slide with the standard department slide: the standard view shows all-over department revenue, while this view shows the comparable direct contribution after Economic exclusion.', { x: 6.1, y: 4.15, w: 5.95, h: 0.85, fontFace: 'Arial', fontSize: 13, color: COLORS.gray, isTextBox: true });
        slide.addText('GUSTAVE ROUSSY', { x: SLIDE_W - 2.3, y: 6.95, w: 2, h: 0.35, fontFace: 'Arial', fontSize: 10, bold: true, color: COLORS.tealSubtle, isTextBox: true });
    }

    function addDirectRevenueSlide(pptx, payload, SLIDE_W) {
        const slide = pptx.addSlide(); slide.background = { color: COLORS.slideBg };
        slide.addText('Departmental Normalized Revenue — Excluding Economic', { x: 0.55, y: 0.35, w: SLIDE_W - 1.1, h: 0.55, fontFace: 'Arial', fontSize: 25, bold: true, color: COLORS.teal, isTextBox: true });
        slide.addText(`${payload.monthLabelPrevious} vs ${payload.monthLabelCurrent} | Economic / Private collections are excluded from this view`, { x: 0.55, y: 0.93, w: SLIDE_W - 1.1, h: 0.3, fontFace: 'Arial', fontSize: 12, color: COLORS.tealSubtle, isTextBox: true });
        const items = payload.directDepartments || [];
        const max = Math.max(1, ...items.flatMap(d => [d.directRevenuePerWd.current, d.directRevenuePerWd.previous]));
        const chartX = 0.8, chartY = 1.55, chartW = 11.8, chartH = 4.65, groupH = chartH / Math.max(items.length, 1);
        items.forEach((d, i) => {
            const y = chartY + i * groupH;
            slide.addText(d.name, { x: chartX, y: y + 0.03, w: 2.35, h: 0.25, fontFace: 'Arial', fontSize: 10.5, bold: true, color: COLORS.teal, isTextBox: true });
            const baseX = chartX + 2.5, barW = 7.9;
            slide.addShape('rect', { x: baseX, y, w: barW * d.directRevenuePerWd.previous / max, h: 0.18, fill: { color: '9FB8BC' }, line: { type: 'none' } });
            slide.addShape('rect', { x: baseX, y: y + 0.24, w: barW * d.directRevenuePerWd.current / max, h: 0.18, fill: { color: COLORS.teal }, line: { type: 'none' } });
            slide.addText(`${fmtInt(d.directRevenuePerWd.previous)}  |  ${fmtInt(d.directRevenuePerWd.current)}`, { x: baseX + barW + 0.12, y: y + 0.06, w: 1.25, h: 0.32, fontFace: 'Arial', fontSize: 8.5, color: COLORS.gray, isTextBox: true });
        });
        slide.addText('Gray = comparison period    Teal = current period', { x: chartX + 2.5, y: 6.45, w: 4.5, h: 0.25, fontFace: 'Arial', fontSize: 10, color: COLORS.gray, italic: true, isTextBox: true });
    }

    function addHospitalCategorySlide(pptx, payload, SLIDE_W) {
        const slide = pptx.addSlide(); slide.background = { color: COLORS.slideBg };
        slide.addText('Hospital-Wide Financial Category Breakdown', { x: 0.45, y: 0.3, w: SLIDE_W - 0.9, h: 0.55, fontFace: 'Arial', fontSize: 25, bold: true, color: COLORS.teal, isTextBox: true });
        slide.addText(`${payload.monthLabelPrevious} vs ${payload.monthLabelCurrent} | total-period figures from the dashboard comparison logic`, { x: 0.45, y: 0.88, w: SLIDE_W - 0.9, h: 0.3, fontFace: 'Arial', fontSize: 12, color: COLORS.tealSubtle, isTextBox: true });
        const a = payload.categoryBreakdown.previous || [], b = payload.categoryBreakdown.current || [];
        const rows = capWithOther([...new Set([...a, ...b].map(r => r.name))].map(name => { const x = a.find(r => r.name === name) || { name }; const y = b.find(r => r.name === name) || { name }; return { name, patientsA: x.patients || 0, patientsB: y.patients || 0, revenueA: x.revenue || 0, revenueB: y.revenue || 0 }; }).sort((x, y) => y.revenueB - x.revenueB), 8, 'Other');
        const widths = [2.8, 1.35, 1.35, 1.7, 1.7, 1.35, 1.35];
        addTableHeader(slide, 0.45, 1.32, widths, ['Financial Category', `Patients ${payload.monthLabelPrevious}`, `Patients ${payload.monthLabelCurrent}`, `Revenue ${payload.monthLabelPrevious}`, `Revenue ${payload.monthLabelCurrent}`, `Rev / WD ${payload.monthLabelPrevious}`, `Rev / WD ${payload.monthLabelCurrent}`]);
        const rowH = 0.5;
        rows.forEach((r, i) => { const ry = 1.74 + i * rowH; let x = 0.45; const vals = [r.name, fmtInt(r.patientsA), fmtInt(r.patientsB), fmtInt(r.revenueA), fmtInt(r.revenueB), fmt1(r.revenueA / (payload.wdPrevious || 1)), fmt1(r.revenueB / (payload.wdCurrent || 1))]; vals.forEach((v, j) => { slide.addShape('rect', { x, y: ry, w: widths[j], h: rowH, fill: { color: i % 2 ? COLORS.tableRowAlt : 'FFFFFF' }, line: { color: 'D9E2E2', width: 0.35 } }); slide.addText(String(v), { x: x + 0.06, y: ry + 0.14, w: widths[j] - 0.12, h: 0.22, fontFace: 'Arial', fontSize: 9.5, color: j === 0 ? COLORS.teal : COLORS.gray, bold: j === 0, align: j === 0 ? 'left' : 'right', margin: 0, isTextBox: true }); x += widths[j]; }); });
        slide.addText('This table contains the full period totals and normalized revenue figures used by the comparison logic; no dashboard comparison number is omitted.', { x: 0.55, y: 6.15, w: SLIDE_W - 1.1, h: 0.35, fontFace: 'Arial', fontSize: 10, italic: true, color: COLORS.tealSubtle, isTextBox: true });
    }

    /* ── Browser download helper ─────────────────────────────────────
     * Mirrors dashboard.js's ensureExcelJS() pattern: lazily load
     * pptxgenjs from CDN only when actually needed, in the browser. */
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
