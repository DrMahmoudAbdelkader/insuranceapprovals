/**
 * prescribing-pptx-export.js — "Prescribing Performance Review" PowerPoint
 * ──────────────────────────────────────────────────────────────────────
 * The prescription-module twin of pptx-export.js (revenue). Same dark-teal
 * palette, same rounded white KPI cards with a green/red change pill, same
 * title / thank-you slides and footer — but every number comes from the
 * Prescribing Dashboard's own `lastCompare` object, so nothing is copied by
 * hand.
 *
 * SLIDES PRODUCED
 *  1  Title (period labels + working days + normalization rule + change formula)
 *  2  Executive KPI Summary (8 cards — Daycare and Outpatient conversion shown separately)
 *  3-6 One slide per investigation service — Lab, Pathology, Radiology (Scan),
 *     Intervention Radiology: Requests / Working Day, Total Requests, Prescribed
 *     Patients, plus Daycare and Outpatient conversion counted ONLY against that
 *     service's own department revenue
 *  7  Requested Investigations per Working Day — grey/teal bar comparison
 *  8  Conversion — Daycare   (per department + overall, Period A vs Period B)
 *  9  Conversion — Outpatient (per department + overall, Period A vs Period B)
 * 10  Order Status, Turnaround & Same-Day Documentation
 * 11  Top Prescribing Physicians
 * 12  Top Requested Tests
 * 13  MDT Intervention Requests
 * 14  Thank-you
 *
 * PERIOD CONVENTION (same as the revenue dashboard)
 *  Period A = CURRENT period, Period B = BASELINE it is compared against.
 *      Change %  = (A − B) ÷ B      Change pp = A − B  (rates)
 *  Pass helpers.currentPeriod = 'B' to flip it. The dashboard passes the value
 *  of its A_IS_CURRENT flag, so screen, Excel and deck always agree.
 *
 * WIRING (inside prescribing-dashboard.js — see the patch file)
 *   <script src="prescribing-pptx-export.js"></script>   // before the dashboard
 *   const payload = PrescribingPptxExport.buildPayloadFromCompare(lastCompare, {
 *       normalization: state.compareNormalization,
 *       interventionTypes: INTERVENTION_TYPES,
 *   });
 *   await PrescribingPptxExport.exportComparePowerpoint(payload, 'Prescribing_Review.pptx');
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.PrescribingPptxExport = factory();
    }
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    /* ── Visual language: identical to pptx-export.js ─────────────────── */
    const COLORS = {
        teal: '0B4650', tealSubtle: '5C7B7E', cardBg: 'FFFFFF', slideBg: 'F4F7F7',
        navy: '0E2A3A', gray: '667085',
        upBg: 'ADE5C8', upText: '1D5F39', downBg: 'D1725E', downText: 'FFFFFF',
        neutralBg: 'E4E7EB', neutralText: '4B5563',
        upTextAlt: '1D7A48', downTextAlt: 'B3261E',
        tableHeaderBg: '0B4650', tableRowAlt: 'EEF3F3',
    };
    const ICONS = { list: '\uD83D\uDCCB', patients: '\uD83D\uDC65', total: '\uD83D\uDCCA', rate: '\uD83C\uDFAF', doc: '\uD83D\uDCC4' };
    const SLIDE_W = 13.333;

    /* The 4 investigation-providing services (same codes as the dashboard) */
    const SERVICE_TYPES = [
        { code: 'LAB',  title: 'Lab',                    dept: 'Laboratory',              note: 'Order type LAB — laboratory investigations requested by the clinics.' },
        { code: 'PA',   title: 'Pathology',              dept: 'Pathology',               note: 'Order type PA — pathology requests.' },
        { code: 'SCAN', title: 'Radiology (Scan)',       dept: 'Radiology',               note: 'RAD orders, excluding the recognised intervention-radiology test list.' },
        { code: 'IR',   title: 'Intervention Radiology', dept: 'Intervention Radiology', note: 'Recognised interventional tests (Porta-Cath, central venous catheter, clip marker, nephrostomy, sono-guided procedures).' },
    ];
    const DEFAULT_INTERVENTION_TYPES = {
        PORTACATH: 'Porta-Cath Insertion/Removal', CLIP_MARKER: 'Clip Marker Insertion',
        CVC: 'Central Venous Catheter Insertion', NEPHROSTOMY: 'Nephrostomy Tube Insertion',
        SONO_GUIDED: 'Sonar-Guided Procedure',
    };

    /* ── Formatting helpers ─────────────────────────────────────────── */
    function round(n) { return Math.round(n || 0); }
    function fmtInt(n) { return round(n).toLocaleString('en-US'); }
    function fmt1(n) { return (n || 0).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 }); }
    function fmtDash1(n) { return n === null || n === undefined || isNaN(n) ? '—' : fmt1(n); }
    function sizeOf(x) { return x instanceof Set ? x.size : Array.isArray(x) ? x.length : Number(x || 0); }
    function trunc(s, n) { s = String(s == null ? '' : s); return s.length > n ? s.slice(0, n - 1) + '…' : s; }
    function pctChange(current, previous) {
        if (previous > 0) return { pct: (current - previous) / previous * 100, label: null };
        if (current > 0) return { pct: null, label: 'New' };
        return { pct: null, label: '—' };
    }
    function pctCell(current, previous) {
        const { pct, label } = pctChange(current, previous);
        if (pct === null) return { text: label, color: COLORS.neutralText };
        return { text: `${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%`, color: pct >= 0 ? COLORS.upTextAlt : COLORS.downTextAlt };
    }
    function ppCell(current, previous) {
        const d = (current || 0) - (previous || 0);
        if (Math.abs(d) < 0.05) return { text: '—', color: COLORS.neutralText };
        return { text: `${d >= 0 ? '+' : ''}${d.toFixed(1)} pp`, color: d >= 0 ? COLORS.upTextAlt : COLORS.downTextAlt };
    }
    // Neutral cell: used where "up" is not automatically "good" (cancellations, turnaround)
    function neutralPct(current, previous) {
        const c = pctCell(current, previous);
        return { text: c.text, color: COLORS.neutralText };
    }

    /* ── Period labels ─────────────────────────────────────────────────
     * Full calendar month  → "July"  (adds the year only if the two periods
     *                         fall in different years)
     * Any other range      → "Jul 1–15"  /  "Jul 20 – Aug 5"            */
    function parse(d) { return new Date(d + 'T00:00:00'); }
    function isFullMonth(from, to) {
        const a = parse(from), b = parse(to);
        const last = new Date(a.getFullYear(), a.getMonth() + 1, 0).getDate();
        return a.getDate() === 1 && a.getMonth() === b.getMonth() && a.getFullYear() === b.getFullYear() && b.getDate() === last;
    }
    function shortLabel(from, to, withYear) {
        const a = parse(from), b = parse(to);
        const mon = d => d.toLocaleDateString('en-US', { month: 'short' });
        const yr = withYear ? `, ${b.getFullYear()}` : '';
        if (isFullMonth(from, to)) return a.toLocaleDateString('en-US', { month: 'long' }) + (withYear ? ` ${a.getFullYear()}` : '');
        if (from === to) return `${mon(a)} ${a.getDate()}${yr}`;
        if (a.getMonth() === b.getMonth() && a.getFullYear() === b.getFullYear()) return `${mon(a)} ${a.getDate()}–${b.getDate()}${yr}`;
        return `${mon(a)} ${a.getDate()} – ${mon(b)} ${b.getDate()}${yr}`;
    }
    function rangeLabel(from, to) {
        const a = parse(from), b = parse(to);
        const mon = d => d.toLocaleDateString('en-US', { month: 'short' });
        if (a.getMonth() === b.getMonth() && a.getFullYear() === b.getFullYear()) return `${mon(a)} ${a.getDate()}–${b.getDate()}, ${b.getFullYear()}`;
        return `${mon(a)} ${a.getDate()} – ${mon(b)} ${b.getDate()}, ${b.getFullYear()}`;
    }

    /* ──────────────────────────────────────────────────────────────────
     * buildPayloadFromCompare(lastCompare, helpers) → plain-data payload
     * No DOM, no network — unit-testable with a mock lastCompare.
     * ────────────────────────────────────────────────────────────────── */
    function buildPayloadFromCompare(lastCompare, helpers) {
        helpers = helpers || {};
        const { mA, mB, mmA, mmB, wdA, wdB, fromA, toA, fromB, toB } = lastCompare;
        const A = { m: mA, mm: mmA || {}, wd: wdA || 1, from: fromA, to: toA };
        const B = { m: mB, mm: mmB || {}, wd: wdB || 1, from: fromB, to: toB };
        const useA = helpers.currentPeriod !== 'B'; // default: Period A is the current period
        const cur = useA ? A : B, prev = useA ? B : A;
        const pair = fn => ({ current: fn(cur), previous: fn(prev) });
        const perWd = fn => pair(c => fn(c) / c.wd);
        const types = helpers.interventionTypes || DEFAULT_INTERVENTION_TYPES;

        const withYear = parse(cur.from).getFullYear() !== parse(prev.from).getFullYear();
        /* Conversion lookups. lastCompare.m*.conversion = { all, daycare, outpatient },
         * each with { prescribed, converted, rate, serviceTypeConversion[] } where the
         * per-service rows already count ONLY revenue booked in that service's own department. */
        const ZERO = { prescribed: 0, converted: 0, rate: 0 };
        const convGroup = (c, src) => {
            const g = c.m.conversion && c.m.conversion[src];
            if (g) return g;
            if (src === 'all') return { prescribed: c.m.prescribedPatientCount || 0, converted: c.m.convertedPatientCount || 0, rate: c.m.conversionRate || 0, serviceTypeConversion: c.m.serviceTypeConversion || [] };
            return { ...ZERO, serviceTypeConversion: [] };
        };
        const convSvc = (c, src, code) => (convGroup(c, src).serviceTypeConversion || []).find(x => x.type === code) || ZERO;
        const convBlock = get => ({
            prescribed: pair(c => get(c).prescribed || 0),
            converted: pair(c => get(c).converted || 0),
            rate: pair(c => get(c).rate || 0),
        });
        const byType = (c, code) => (c.m.byType || {})[code] || 0;

        const serviceTypes = SERVICE_TYPES.map(s => ({
            code: s.code, name: s.title, note: s.note, revenueDept: s.dept,
            requests: pair(c => byType(c, s.code)),
            requestsPerWd: perWd(c => byType(c, s.code)),
            prescribedPatients: pair(c => sizeOf((c.m.prescribedByType || {})[s.code])),
            conversion: convBlock(c => convSvc(c, 'all', s.code)),               // Daycare + Outpatient pooled
            conversionBySource: {
                daycare: convBlock(c => convSvc(c, 'daycare', s.code)),
                outpatient: convBlock(c => convSvc(c, 'outpatient', s.code)),
            },
        }));

        const conversionBySource = {};
        ['daycare', 'outpatient'].forEach(src => {
            conversionBySource[src] = {
                label: src === 'daycare' ? 'Daycare' : 'Outpatient',
                overall: convBlock(c => convGroup(c, src)),
                services: SERVICE_TYPES.map(s => ({ code: s.code, name: s.title, revenueDept: s.dept, ...convBlock(c => convSvc(c, src, s.code)) })),
            };
        });

        const mix = [
            ...serviceTypes.map(s => ({ name: s.name, current: s.requestsPerWd.current, previous: s.requestsPerWd.previous })),
            { name: 'MDT Intervention Requests', ...perWd(c => c.mm.totalRequestInstances || 0) },
        ];

        // Order status — collapse "Ordered8"/"Canceled7"-style codes into 3 buckets (+ Other)
        const statusRows = [
            { name: 'Ordered', ...pair(c => c.m.orderedCount || 0) },
            { name: 'Registered', ...pair(c => c.m.registeredCount || 0) },
            { name: 'Canceled', ...pair(c => c.m.cancelledCount || 0) },
            { name: 'Other', ...pair(c => Math.max(0, (c.m.total || 0) - (c.m.orderedCount || 0) - (c.m.registeredCount || 0) - (c.m.cancelledCount || 0))) },
        ];

        // Physicians / tests: union of both periods, ranked by CURRENT volume
        const topList = (listOf, keyOf, limit) => {
            const index = c => { const o = {}; (listOf(c) || []).forEach(r => { o[r.name] = r; }); return o; };
            const ci = index(cur), pi = index(prev);
            const names = [...new Set([...Object.keys(ci), ...Object.keys(pi)])];
            return names.map(name => {
                const cv = ci[name] ? keyOf(ci[name]) : 0, pv = pi[name] ? keyOf(pi[name]) : 0;
                return { name, current: cv, previous: pv, currentPerWd: cv / cur.wd, previousPerWd: pv / prev.wd };
            }).sort((a, b) => (b.current - a.current) || (b.previous - a.previous)).slice(0, limit);
        };

        const mdtCat = (c, code) => { const x = (c.mm.categoryList || []).find(r => r.code === code); return x ? x.total : 0; };

        return {
            tagCurrent: useA ? 'Period A' : 'Period B', tagPrevious: useA ? 'Period B' : 'Period A',
            labelCurrent: shortLabel(cur.from, cur.to, withYear),
            labelPrevious: shortLabel(prev.from, prev.to, withYear),
            subtitleCurrent: `${rangeLabel(cur.from, cur.to)} | ${cur.wd} Working Days`,
            subtitlePrevious: `${rangeLabel(prev.from, prev.to)} | ${prev.wd} Working Days`,
            normalization: helpers.normalization === 'daycare' ? 'daycare' : 'outpatient',
            wdCurrent: cur.wd, wdPrevious: prev.wd,
            kpiSummary: {
                totalInvestigations: pair(c => c.m.total || 0),
                investigationsPerWd: perWd(c => c.m.total || 0),
                prescribedPatients: pair(c => c.m.prescribedPatientCount || 0),
                patientsPerWd: perWd(c => c.m.prescribedPatientCount || 0),
                conversionRate: pair(c => c.m.conversionRate || 0),
                conversionDaycare: pair(c => convGroup(c, 'daycare').rate || 0),
                conversionOutpatient: pair(c => convGroup(c, 'outpatient').rate || 0),
                cancelRate: pair(c => c.m.cancelRate || 0),
                docRate: pair(c => c.m.docRate || 0),
            },
            serviceTypes, mix, conversionBySource,
            conversion: convBlock(c => convGroup(c, 'all')),
            status: {
                rows: statusRows,
                total: pair(c => c.m.total || 0),
                cancelRate: pair(c => c.m.cancelRate || 0),
                taAvg: pair(c => c.m.taAvg), taMedian: pair(c => c.m.taMedian),
                docRate: pair(c => c.m.docRate || 0),
                docByType: ['SCAN', 'IR'].map(t => {
                    const g = c => (c.m.docByTypeList || []).find(x => x.type === t) || { total: 0, documented: 0, rate: 0 };
                    return { name: t === 'SCAN' ? 'Radiology (Scan)' : 'Intervention Radiology', total: pair(c => g(c).total), rate: pair(c => g(c).rate) };
                }),
            },
            physicians: topList(c => c.m.physicianList, r => r.total || 0, 8),
            tests: topList(c => c.m.testList, r => r.count || 0, 8),
            mdt: {
                cases: pair(c => c.mm.totalMdtForms || 0),
                requestingCases: pair(c => c.mm.totalRequestRows || 0),
                instances: pair(c => c.mm.totalRequestInstances || 0),
                instancesPerWd: perWd(c => c.mm.totalRequestInstances || 0),
                docRate: pair(c => c.mm.docRate || 0),
                categories: Object.keys(types).map(code => {
                    const cv = mdtCat(cur, code), pv = mdtCat(prev, code);
                    return { name: types[code], current: cv, previous: pv, currentPerWd: cv / cur.wd, previousPerWd: pv / prev.wd };
                }),
            },
        };
    }

    /* ──────────────────────────────────────────────────────────────────
     * buildComparePptx(PptxGenJSCtor, payload) → pptx instance
     * ────────────────────────────────────────────────────────────────── */
    function buildComparePptx(PptxGenJSCtor, payload) {
        const pptx = new PptxGenJSCtor();
        pptx.layout = 'LAYOUT_WIDE'; // 13.33 x 7.5 in
        addTitleSlide(pptx, payload);
        addKpiSlide(pptx, payload);
        payload.serviceTypes.forEach(s => addServiceSlide(pptx, payload, s));
        addMixSlide(pptx, payload);
        addConversionSlide(pptx, payload, 'daycare');
        addConversionSlide(pptx, payload, 'outpatient');
        addStatusSlide(pptx, payload);
        addRankSlide(pptx, payload, 'Top Prescribing Physicians', 'requests by requesting physician', 'Physician', payload.physicians);
        addRankSlide(pptx, payload, 'Top Requested Tests', 'most requested investigations', 'Test', payload.tests);
        addMdtSlide(pptx, payload);
        addThankYouSlide(pptx);
        return pptx;
    }

    /* ── Shared building blocks ──────────────────────────────────────── */
    function addHeading(slide, title, subtitle, size) {
        slide.addText(title, { x: 0.55, y: 0.35, w: SLIDE_W - 1.1, h: 0.6, fontFace: 'Arial', fontSize: size || 27, bold: true, color: COLORS.teal, isTextBox: true });
        slide.addText(subtitle, { x: 0.55, y: 0.95, w: SLIDE_W - 1.1, h: 0.3, fontFace: 'Arial', fontSize: 12.5, color: COLORS.tealSubtle, isTextBox: true });
    }
    function addFooter(slide) {
        slide.addText('GUSTAVE ROUSSY', { x: SLIDE_W - 2.3, y: 6.95, w: 2, h: 0.35, fontFace: 'Arial', fontSize: 10, bold: true, color: COLORS.tealSubtle, isTextBox: true });
    }
    function newSlide(pptx) { const s = pptx.addSlide(); s.background = { color: COLORS.slideBg }; return s; }
    function fmtVal(v, f) { return f === '1dp' ? fmt1(v) : f === 'pct' ? `${fmt1(v)}%` : fmtInt(v); }

    function addTitleSlide(pptx, p) {
        const slide = pptx.addSlide();
        slide.background = { color: COLORS.navy };
        slide.addText('Gustave Roussy International — Egypt', { x: 0.7, y: 1.5, w: SLIDE_W - 1.4, h: 0.5, fontFace: 'Arial', fontSize: 16, color: 'A9C4CC', isTextBox: true });
        slide.addText(`${p.labelCurrent} Prescribing & Investigations Review`, { x: 0.7, y: 1.95, w: SLIDE_W - 1.4, h: 1.0, fontFace: 'Arial', fontSize: 34, bold: true, color: 'FFFFFF', isTextBox: true });
        slide.addText('Executive Prescription Performance Comparison', { x: 0.7, y: 2.85, w: SLIDE_W - 1.4, h: 0.5, fontFace: 'Arial', fontSize: 16, color: 'CBD9DC', isTextBox: true });
        const boxY = 3.7, boxH = 0.95, boxW = 4.6, gap = 0.6;
        const box1X = (SLIDE_W - (boxW * 2 + gap)) / 2, box2X = box1X + boxW + gap;
        [{ x: box1X, label: `Baseline Period (${p.tagPrevious})`, value: p.subtitlePrevious }, { x: box2X, label: `Current Period (${p.tagCurrent})`, value: p.subtitleCurrent }].forEach(b => {
            slide.addShape('roundRect', { x: b.x, y: boxY, w: boxW, h: boxH, rectRadius: 0.08, fill: { color: '15414F' }, line: { color: '2B5F6C', width: 1 } });
            slide.addText(b.label, { x: b.x, y: boxY + 0.12, w: boxW, h: 0.3, align: 'center', fontFace: 'Arial', fontSize: 12, color: '9FC2C9', isTextBox: true });
            slide.addText(b.value, { x: b.x, y: boxY + 0.44, w: boxW, h: 0.4, align: 'center', fontFace: 'Arial', fontSize: 14, bold: true, color: 'FFFFFF', isTextBox: true });
        });
        const rule = p.normalization === 'daycare' ? 'Fridays excluded' : 'Fridays and national holidays excluded';
        slide.addText(
            `All per-working-day figures are normalized by actual working days (${rule}) for a true like-for-like comparison. ` +
            'Total figures reflect the absolute volume in each period.',
            { x: 0.7, y: 5.1, w: SLIDE_W - 1.4, h: 0.6, align: 'center', fontFace: 'Arial', fontSize: 10.5, italic: true, color: '8FAAAF', isTextBox: true });
        slide.addText(`Change % = (${p.tagCurrent} − ${p.tagPrevious}) ÷ ${p.tagPrevious}. Rate changes are percentage-point (pp) differences. Conversion counts only revenue booked in the matching department.`,
            { x: 0.7, y: 5.75, w: SLIDE_W - 1.4, h: 0.5, align: 'center', fontFace: 'Arial', fontSize: 10.5, italic: true, color: '8FAAAF', isTextBox: true });
        slide.addText('GUSTAVE ROUSSY', { x: 0.7, y: 6.85, w: 3, h: 0.4, fontFace: 'Arial', fontSize: 12, bold: true, color: 'FFFFFF', isTextBox: true });
    }

    function addThankYouSlide(pptx) {
        const slide = pptx.addSlide();
        slide.background = { color: COLORS.navy };
        slide.addText('Thank you', { x: 0, y: 3.1, w: SLIDE_W, h: 1.0, align: 'center', fontFace: 'Arial', fontSize: 30, color: 'FFFFFF', isTextBox: true });
        slide.addText('GUSTAVE ROUSSY', { x: 0, y: 4.1, w: SLIDE_W, h: 0.4, align: 'center', fontFace: 'Arial', fontSize: 13, bold: true, color: 'FFFFFF', isTextBox: true });
    }

    /* Big KPI card row — identical geometry to pptx-export.js. `pp: true`
     * makes the pill show a percentage-POINT difference (for rates).
     * `invert: true` colours a DECREASE green (e.g. cancellation rate).
     * opts.compact shrinks label/sub text for 4-across layouts. */
    function addCardRow(slide, cards, opts) {
        const { startX, startY, cardW, cardH, gap, compact } = opts;
        const labelSize = compact ? 11 : 13, prevSize = compact ? 10 : 11.5;
        cards.forEach((c, i) => {
            const x = startX + i * (cardW + gap), y = startY;
            slide.addShape('roundRect', { x, y, w: cardW, h: cardH, rectRadius: 0.06, fill: { color: COLORS.cardBg }, shadow: { type: 'outer', color: '000000', opacity: 0.18, blur: 8, offset: 3, angle: 90 }, line: { color: 'E7ECEC', width: 0.75 } });
            const iconD = 0.56;
            slide.addShape('ellipse', { x: x + 0.28, y: y + 0.26, w: iconD, h: iconD, fill: { color: COLORS.teal }, line: { type: 'none' } });
            slide.addText(c.icon, { x: x + 0.28, y: y + 0.26, w: iconD, h: iconD, align: 'center', valign: 'middle', fontSize: 18, isTextBox: true });
            slide.addText(c.label, { x: x + 0.28, y: y + 0.92, w: cardW - 0.56, h: 0.3, fontFace: 'Arial', fontSize: labelSize, color: COLORS.teal, isTextBox: true });
            slide.addText(fmtVal(c.current, c.fmt), { x: x + 0.28, y: y + 1.22, w: cardW - 0.56, h: 0.55, fontFace: 'Arial', fontSize: 27, bold: true, color: COLORS.teal, isTextBox: true });
            slide.addText(`${fmtVal(c.previous, c.fmt)} in ${c.previousLabel}`, { x: x + 0.28, y: y + 1.8, w: cardW - 0.56, h: 0.28, fontFace: 'Arial', fontSize: prevSize, color: COLORS.gray, isTextBox: true });

            const tone = up => { const good = c.invert ? !up : up; return good ? { fill: COLORS.upBg, text: COLORS.upText } : { fill: COLORS.downBg, text: COLORS.downText }; };
            let pillText, pillFill, pillTextColor;
            if (c.pp) {
                const d = c.current - c.previous;
                if (Math.abs(d) < 0.05) { pillText = '—'; pillFill = COLORS.neutralBg; pillTextColor = COLORS.neutralText; }
                else { const up = d >= 0, t = tone(up); pillText = `${up ? '\u25B2' : '\u25BC'} ${up ? '+' : ''}${d.toFixed(1)} pp`; pillFill = t.fill; pillTextColor = t.text; }
            } else {
                const { pct, label } = pctChange(c.current, c.previous);
                if (pct === null) { pillText = label; pillFill = COLORS.neutralBg; pillTextColor = COLORS.neutralText; }
                else { const up = pct >= 0, t = tone(up); pillText = `${up ? '\u25B2' : '\u25BC'} ${up ? '+' : ''}${pct.toFixed(1)}%`; pillFill = t.fill; pillTextColor = t.text; }
            }
            const pillW = 1.5, pillH = 0.38;
            slide.addShape('roundRect', { x: x + (cardW - pillW) / 2, y: y + 2.16, w: pillW, h: pillH, rectRadius: pillH / 2, fill: { color: pillFill }, line: { type: 'none' } });
            slide.addText(pillText, { x: x + (cardW - pillW) / 2, y: y + 2.16, w: pillW, h: pillH, align: 'center', valign: 'middle', fontFace: 'Arial', fontSize: 13, bold: true, color: pillTextColor, isTextBox: true, margin: 0 });
        });
    }

    /* Slim KPI tile with a coloured accent bar (same as addMiniKpi) */
    function addMiniKpi(slide, x, y, w, label, current, previous, f, previousLabel, accent) {
        slide.addShape('roundRect', { x, y, w, h: 1.05, rectRadius: 0.06, fill: { color: 'FFFFFF' }, line: { color: 'E3EBEB', width: 0.7 }, shadow: { type: 'outer', color: '000000', opacity: 0.12, blur: 5, offset: 2, angle: 90 } });
        slide.addShape('rect', { x, y, w: 0.08, h: 1.05, fill: { color: accent }, line: { type: 'none' } });
        slide.addText(label, { x: x + 0.22, y: y + 0.15, w: w - 0.35, h: 0.2, fontFace: 'Arial', fontSize: 9.5, color: COLORS.tealSubtle, bold: true, isTextBox: true });
        slide.addText(f === 'dash1' ? fmtDash1(current) : fmtVal(current, f), { x: x + 0.22, y: y + 0.38, w: w - 0.35, h: 0.35, fontFace: 'Arial', fontSize: 21, bold: true, color: COLORS.teal, isTextBox: true });
        slide.addText(`${f === 'dash1' ? fmtDash1(previous) : fmtVal(previous, f)} in ${previousLabel}`, { x: x + 0.22, y: y + 0.76, w: w - 0.35, h: 0.18, fontFace: 'Arial', fontSize: 8.5, color: COLORS.gray, isTextBox: true });
    }

    /* Native (editable) PowerPoint table in the deck's teal header / zebra style.
     * A cell can be a string or { text, color, bold }. */
    function addTable(slide, x, y, colW, headers, rows, opts) {
        opts = opts || {};
        const fontSize = opts.fontSize || 10.5, rowH = opts.rowH || 0.42;
        const head = headers.map((h, i) => ({ text: h, options: { bold: true, color: 'FFFFFF', fill: { color: COLORS.tableHeaderBg }, align: i === 0 ? 'left' : 'right', valign: 'middle', fontFace: 'Arial', fontSize } }));
        const body = rows.map((r, ri) => r.map((cell, ci) => {
            const o = cell && typeof cell === 'object' ? cell : { text: cell };
            return { text: String(o.text), options: { fontFace: 'Arial', fontSize, bold: ci === 0 || !!o.bold, color: o.color || (ci === 0 ? COLORS.teal : COLORS.gray), fill: { color: ri % 2 ? COLORS.tableRowAlt : 'FFFFFF' }, align: ci === 0 ? 'left' : 'right', valign: 'middle' } };
        }));
        slide.addTable([head, ...body], { x, y, w: colW.reduce((s, v) => s + v, 0), colW, rowH, border: { type: 'solid', pt: 0.5, color: 'D9E2E2' } });
    }

    /* ── Slides ──────────────────────────────────────────────────────── */
    function addKpiSlide(pptx, p) {
        const slide = newSlide(pptx), k = p.kpiSummary, pl = p.labelPrevious;
        addHeading(slide, 'Executive KPI Summary', `${pl} (${p.tagPrevious}) vs ${p.labelCurrent} (${p.tagCurrent}) — normalized per working day`, 26);
        const cardW = 2.85, gap = 0.25, startX = (SLIDE_W - (cardW * 4 + gap * 3)) / 2;
        const row1 = [
            { icon: ICONS.list, label: 'Total Investigations', current: k.totalInvestigations.current, previous: k.totalInvestigations.previous, fmt: 'int' },
            { icon: ICONS.total, label: 'Investigations / Working Day', current: k.investigationsPerWd.current, previous: k.investigationsPerWd.previous, fmt: '1dp' },
            { icon: ICONS.patients, label: 'Unique Prescribed Patients', current: k.prescribedPatients.current, previous: k.prescribedPatients.previous, fmt: 'int' },
            { icon: ICONS.patients, label: 'Patients / Working Day', current: k.patientsPerWd.current, previous: k.patientsPerWd.previous, fmt: '1dp' },
        ];
        const row2 = [
            { icon: ICONS.rate, label: 'Daycare Conversion', current: k.conversionDaycare.current, previous: k.conversionDaycare.previous, fmt: 'pct', pp: true },
            { icon: ICONS.rate, label: 'Outpatient Conversion', current: k.conversionOutpatient.current, previous: k.conversionOutpatient.previous, fmt: 'pct', pp: true },
            { icon: ICONS.doc, label: 'Same-Day Scan/IR Docs', current: k.docRate.current, previous: k.docRate.previous, fmt: 'pct', pp: true },
            { icon: ICONS.list, label: 'Cancellation Rate', current: k.cancelRate.current, previous: k.cancelRate.previous, fmt: 'pct', pp: true, invert: true },
        ];
        [row1, row2].forEach((row, i) => addCardRow(slide, row.map(c => ({ ...c, previousLabel: pl })), { startX, startY: 1.5 + i * 2.95, cardW, cardH: 2.6, gap, compact: true }));
        addFooter(slide);
    }

    function addServiceSlide(pptx, p, s) {
        const slide = newSlide(pptx), pl = p.labelPrevious;
        addHeading(slide, s.name, `Performance Comparison: ${pl} (${p.tagPrevious}) vs ${p.labelCurrent} (${p.tagCurrent})`, 30);
        const cardW = 3.78, gap = 0.3, startX = (SLIDE_W - (cardW * 3 + gap * 2)) / 2;
        addCardRow(slide, [
            { icon: ICONS.total, label: 'Requests per Working Day', current: s.requestsPerWd.current, previous: s.requestsPerWd.previous, fmt: '1dp' },
            { icon: ICONS.list, label: 'Total Period Requests', current: s.requests.current, previous: s.requests.previous, fmt: 'int' },
            { icon: ICONS.patients, label: 'Prescribed Patients', current: s.prescribedPatients.current, previous: s.prescribedPatients.previous, fmt: 'int' },
        ].map(c => ({ ...c, previousLabel: pl })), { startX, startY: 1.35, cardW, cardH: 2.6, gap });
        // Conversion — Daycare and Outpatient shown separately, revenue from THIS department only
        const cx2 = (SLIDE_W - (cardW * 2 + gap)) / 2;
        const d = s.conversionBySource.daycare.rate, o = s.conversionBySource.outpatient.rate;
        addCardRow(slide, [
            { icon: ICONS.rate, label: `Daycare Conversion → ${s.revenueDept}`, current: d.current, previous: d.previous, fmt: 'pct', pp: true },
            { icon: ICONS.rate, label: `Outpatient Conversion → ${s.revenueDept}`, current: o.current, previous: o.previous, fmt: 'pct', pp: true },
        ].map(c => ({ ...c, previousLabel: pl })), { startX: cx2, startY: 4.1, cardW, cardH: 2.6, gap, compact: true });
        slide.addText(`${s.note} Conversion = prescribed ${s.name} patients with direct revenue in the ${s.revenueDept} department only.`,
            { x: 0.55, y: 6.82, w: 10.3, h: 0.5, fontFace: 'Arial', fontSize: 10, italic: true, color: COLORS.tealSubtle, isTextBox: true });
        addFooter(slide);
    }

    function addMixSlide(pptx, p) {
        const slide = newSlide(pptx);
        addHeading(slide, 'Requested Services per Working Day', `${p.labelPrevious} vs ${p.labelCurrent} | normalized request volume by service`, 25);
        const items = p.mix;
        const max = Math.max(1, ...items.flatMap(d => [d.current, d.previous]));
        const chartX = 0.8, chartY = 1.6, chartH = 4.6, groupH = chartH / items.length, baseX = chartX + 3.0, barW = 6.6;
        items.forEach((d, i) => {
            const y = chartY + i * groupH;
            slide.addText(d.name, { x: chartX, y: y + 0.1, w: 2.9, h: 0.5, fontFace: 'Arial', fontSize: 12, bold: true, color: COLORS.teal, isTextBox: true });
            slide.addShape('rect', { x: baseX, y, w: Math.max(0.02, barW * d.previous / max), h: 0.28, fill: { color: '9FB8BC' }, line: { type: 'none' } });
            slide.addShape('rect', { x: baseX, y: y + 0.34, w: Math.max(0.02, barW * d.current / max), h: 0.28, fill: { color: COLORS.teal }, line: { type: 'none' } });
            slide.addText(`${fmt1(d.previous)}  |  ${fmt1(d.current)}`, { x: baseX + barW + 0.15, y: y + 0.02, w: 1.6, h: 0.3, fontFace: 'Arial', fontSize: 10.5, color: COLORS.gray, isTextBox: true });
            const ch = pctCell(d.current, d.previous);
            slide.addText(ch.text, { x: baseX + barW + 0.15, y: y + 0.34, w: 1.6, h: 0.3, fontFace: 'Arial', fontSize: 11, bold: true, color: ch.color, isTextBox: true });
        });
        slide.addText('Gray = comparison period    Teal = current period', { x: baseX, y: 6.45, w: 5, h: 0.25, fontFace: 'Arial', fontSize: 10, color: COLORS.gray, italic: true, isTextBox: true });
        addFooter(slide);
    }

    function addConversionSlide(pptx, p, src) {
        const slide = newSlide(pptx), pl = p.labelPrevious, b = p.conversionBySource[src], o = b.overall;
        addHeading(slide, `Prescription → Revenue Conversion — ${b.label}`, `${pl} (${p.tagPrevious}) vs ${p.labelCurrent} (${p.tagCurrent}) | ${b.label.toLowerCase()} prescribed patients who generated direct revenue`, 24);
        addMiniKpi(slide, 0.7, 1.4, 3.85, `${b.label.toUpperCase()} PRESCRIBED PATIENTS`, o.prescribed.current, o.prescribed.previous, 'int', pl, '3E9B85');
        addMiniKpi(slide, 4.75, 1.4, 3.85, `${b.label.toUpperCase()} CONVERTED PATIENTS`, o.converted.current, o.converted.previous, 'int', pl, '0B4650');
        addMiniKpi(slide, 8.8, 1.4, 3.85, `${b.label.toUpperCase()} CONVERSION RATE`, o.rate.current, o.rate.previous, 'pct', pl, 'D19A3A');
        const row = (name, dept, x) => [name, dept,
            fmtInt(x.prescribed.previous), fmtInt(x.prescribed.current), fmtInt(x.converted.previous), fmtInt(x.converted.current),
            `${fmt1(x.rate.previous)}%`, `${fmt1(x.rate.current)}%`, ppCell(x.rate.current, x.rate.previous)];
        const rows = b.services.map(s => row(s.name, `${s.revenueDept} only`, s));
        rows.push(row({ text: 'All services', bold: true }, 'Any of the 4 departments', o));
        addTable(slide, 0.7, 2.75, [2.3, 2.35, 1.0, 1.0, 1.0, 1.0, 1.05, 1.05, 1.2],
            ['Service', 'Revenue counted from', 'Presc. Prev.', 'Presc. Curr.', 'Conv. Prev.', 'Conv. Curr.', 'Rate Prev.', 'Rate Curr.', 'Change (pp)'], rows, { rowH: 0.48, fontSize: 10 });
        slide.addText('A prescribed patient counts as converted only when a direct revenue entry exists in the department that matches the service (Lab → Laboratory, Pathology → Pathology, Scan → Radiology, Intervention Radiology → Intervention Radiology). The "All services" row counts revenue in any of the four departments. Change is the percentage-point difference between the two periods.',
            { x: 0.7, y: 6.0, w: SLIDE_W - 1.4, h: 0.7, fontFace: 'Arial', fontSize: 10, italic: true, color: COLORS.tealSubtle, isTextBox: true });
        addFooter(slide);
    }

    function addStatusSlide(pptx, p) {
        const slide = newSlide(pptx), pl = p.labelPrevious, s = p.status;
        addHeading(slide, 'Order Status, Turnaround & Documentation', `Prev. = ${pl}   |   Curr. = ${p.labelCurrent}`, 25);
        const w = 2.85, g = 0.2;
        addMiniKpi(slide, 0.7, 1.4, w, 'CANCELLATION RATE', s.cancelRate.current, s.cancelRate.previous, 'pct', pl, 'D1725E');
        addMiniKpi(slide, 0.7 + (w + g), 1.4, w, 'AVG TURNAROUND (DAYS)', s.taAvg.current, s.taAvg.previous, 'dash1', pl, '0B4650');
        addMiniKpi(slide, 0.7 + 2 * (w + g), 1.4, w, 'MEDIAN TURNAROUND (DAYS)', s.taMedian.current, s.taMedian.previous, 'dash1', pl, '3E9B85');
        addMiniKpi(slide, 0.7 + 3 * (w + g), 1.4, w, 'SCAN/IR SAME-DAY DOC RATE', s.docRate.current, s.docRate.previous, 'pct', pl, 'D19A3A');

        slide.addText('Order status', { x: 0.7, y: 2.7, w: 5.6, h: 0.35, fontFace: 'Arial', fontSize: 16, bold: true, color: COLORS.teal, isTextBox: true });
        const statusRows = s.rows.map(r => [r.name, fmtInt(r.previous), fmtInt(r.current), r.name === 'Canceled' ? neutralPct(r.current, r.previous) : pctCell(r.current, r.previous)]);
        statusRows.push([{ text: 'Total lines', bold: true }, fmtInt(s.total.previous), fmtInt(s.total.current), pctCell(s.total.current, s.total.previous)]);
        addTable(slide, 0.7, 3.1, [2.0, 1.2, 1.2, 1.2], ['Status', 'Prev.', 'Curr.', 'Change'], statusRows, { rowH: 0.48 });

        slide.addText('Same-day documentation (Scan / IR)', { x: 6.5, y: 2.7, w: 6.2, h: 0.35, fontFace: 'Arial', fontSize: 16, bold: true, color: COLORS.teal, isTextBox: true });
        const docRows = s.docByType.map(d => [d.name, fmtInt(d.total.previous), fmtInt(d.total.current), `${fmt1(d.rate.previous)}%`, `${fmt1(d.rate.current)}%`]);
        addTable(slide, 6.5, 3.1, [2.4, 0.95, 0.95, 0.95, 0.95], ['Service', 'Orders Prev.', 'Orders Curr.', 'Rate Prev.', 'Rate Curr.'], docRows, { rowH: 0.48, fontSize: 10 });
        slide.addText('Turnaround = days between order date and scheduled date. A Scan/IR order is documented when a medical report for the patient exists on the same day as the order.',
            { x: 6.5, y: 4.75, w: 6.2, h: 0.7, fontFace: 'Arial', fontSize: 10, italic: true, color: COLORS.tealSubtle, isTextBox: true });
        addFooter(slide);
    }

    function addRankSlide(pptx, p, title, sub, firstCol, list) {
        const slide = newSlide(pptx);
        addHeading(slide, title, `${p.labelPrevious} vs ${p.labelCurrent} | ${sub}, ranked by current-period volume`, 26);
        const rows = list.map(r => {
            const ch = pctCell(r.currentPerWd, r.previousPerWd);
            return [trunc(r.name, 58), fmtInt(r.previous), fmtInt(r.current), fmt1(r.previousPerWd), fmt1(r.currentPerWd), ch];
        });
        addTable(slide, 0.65, 1.5, [4.9, 1.4, 1.4, 1.4, 1.4, 1.5],
            [firstCol, 'Requests Prev.', 'Requests Curr.', '/ WD Prev.', '/ WD Curr.', 'Change'], rows, { rowH: 0.5 });
        slide.addText('Change is calculated on the per-working-day figures, so it is not distorted by periods of different length.',
            { x: 0.65, y: 6.3, w: SLIDE_W - 1.3, h: 0.3, fontFace: 'Arial', fontSize: 10, italic: true, color: COLORS.tealSubtle, isTextBox: true });
        addFooter(slide);
    }

    function addMdtSlide(pptx, p) {
        const slide = newSlide(pptx), pl = p.labelPrevious, m = p.mdt;
        addHeading(slide, 'MDT Intervention Requests', `${pl} vs ${p.labelCurrent} | intervention services requested in MDT outcomes`, 26);
        addMiniKpi(slide, 0.7, 1.4, 3.85, 'MDT CASES', m.cases.current, m.cases.previous, 'int', pl, '3E9B85');
        addMiniKpi(slide, 4.75, 1.4, 3.85, 'CASES REQUESTING AN INTERVENTION', m.requestingCases.current, m.requestingCases.previous, 'int', pl, '0B4650');
        addMiniKpi(slide, 8.8, 1.4, 3.85, 'INTERVENTION REQUESTS / WORKING DAY', m.instancesPerWd.current, m.instancesPerWd.previous, '1dp', pl, 'D19A3A');
        const rows = m.categories.map(c => [c.name, fmtInt(c.previous), fmtInt(c.current), fmt1(c.previousPerWd), fmt1(c.currentPerWd), pctCell(c.currentPerWd, c.previousPerWd)]);
        rows.push([{ text: 'All intervention requests', bold: true }, fmtInt(m.instances.previous), fmtInt(m.instances.current), fmt1(m.instancesPerWd.previous), fmt1(m.instancesPerWd.current), pctCell(m.instancesPerWd.current, m.instancesPerWd.previous)]);
        addTable(slide, 0.7, 2.75, [4.4, 1.5, 1.5, 1.5, 1.5, 1.6],
            ['Intervention type', 'Requests Prev.', 'Requests Curr.', '/ WD Prev.', '/ WD Curr.', 'Change'], rows, { rowH: 0.48 });
        slide.addText(`Same-day MDT intervention documentation: ${fmt1(m.docRate.current)}% in ${p.labelCurrent} vs ${fmt1(m.docRate.previous)}% in ${pl}. One MDT case can request more than one intervention.`,
            { x: 0.7, y: 6.3, w: SLIDE_W - 1.4, h: 0.4, fontFace: 'Arial', fontSize: 10, italic: true, color: COLORS.tealSubtle, isTextBox: true });
        addFooter(slide);
    }

    /* ── Browser download helper (same CDN pattern as pptx-export.js) ── */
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
        const Ctor = await ensurePptxGenJS();
        if (!Ctor) {
            if (typeof window !== 'undefined' && window.showToast) window.showToast('PowerPoint export library failed to load', 'error');
            else console.error('PptxGenJS failed to load');
            return;
        }
        const pptx = buildComparePptx(Ctor, payload);
        await pptx.writeFile({ fileName: filename || 'Prescribing_Review.pptx' });
    }

    return { SERVICE_TYPES, buildPayloadFromCompare, buildComparePptx, exportComparePowerpoint, ensurePptxGenJS };
});
