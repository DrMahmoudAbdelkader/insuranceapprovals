/**
 * generate_demo.js — exercises pptx-export.js exactly the way dashboard.js
 * will, using a lastCompare object shaped like the real one, plus the real
 * dept-normalization.js and pptxgenjs (not mocks) — to prove the module
 * actually produces a valid, correctly-numbered deck before wiring it into
 * the live page.
 */
const PptxGenJS = require('pptxgenjs');

// dept-normalization.js does `(function (global) {...})(window)` — under
// Node `window` doesn't exist yet, so define it (pointing at `global`)
// before requiring, the same way it would exist in a browser.
if (typeof global.window === 'undefined') {
    global.window = global;
}
require('./dept-normalization.js'); // attaches window.DeptNormalization
const PptxExport = require('./pptx-export.js');

const DEPTS = [
    { id: 1, name_ar: 'داي كير' },
    { id: 2, name_ar: 'Satellite Daycare' },
    { id: 3, name_ar: 'الجراحات' },
    { id: 4, name_ar: 'الأشعة' },
    { id: 5, name_ar: 'الأشعه التداخليه' },
    { id: 6, name_ar: 'المعمل' },
    { id: 7, name_ar: 'زرع النخاع' },
    { id: 8, name_ar: 'العناية المركزة' },
    { id: 9, name_ar: 'الاقتصادي' },
];
function deptName(id) { const d = DEPTS.find(d => d.id === id); return d ? d.name_ar : 'Unknown'; }

// Build a deterministic-but-plausible daily-patient map across a date range.
function dailyPats(from, to, baseline) {
    const out = {};
    let cur = new Date(from + 'T00:00:00');
    const end = new Date(to + 'T00:00:00');
    let i = 0;
    while (cur <= end) {
        const iso = cur.toISOString().slice(0, 10);
        out[iso] = Math.max(0, Math.round(baseline + Math.sin(i / 3) * baseline * 0.15));
        cur.setDate(cur.getDate() + 1);
        i++;
    }
    return out;
}
function sumVals(obj) { return Object.values(obj).reduce((s, v) => s + v, 0); }

function buildDeptList(from, to, revBase, patBase) {
    return DEPTS.map((d, idx) => {
        const dp = dailyPats(from, to, patBase + idx * 3);
        const patients = sumVals(dp);
        const revenue = Math.round((revBase + idx * 15000) * (patients / (patBase + idx * 3 || 1)) / 30);
        return { id: d.id, revenue, patients, dailyPats: dp };
    });
}

const fromA = '2026-07-01', toA = '2026-07-31'; // current period: July
const fromB = '2026-06-01', toB = '2026-06-30'; // comparison period: June

const deptListA = buildDeptList(fromA, toA, 420000, 34);
const deptListB = buildDeptList(fromB, toB, 395000, 31);

function totals(deptList) {
    return {
        totalRevenue: deptList.reduce((s, d) => s + d.revenue, 0),
        totalVisits: deptList.reduce((s, d) => s + sumVals(d.dailyPats), 0),
        totalPatients: deptList.reduce((s, d) => s + d.patients, 0),
    };
}

// Fakes the extra fields dashboard.js's computeMetricsFull() now provides:
//  · deptList[x].endo   — Surgery: endoscopy value + patients
//  · econSvcList        — Economy per-service-type totals + the department each was added to
//  · outliers / ex      — single entries > 500,000 (July only here), and the SAME metrics with them removed.
//    One outlier is Economy-attributed to ICU, so ICU changes in `ex` although it has no direct outlier.
function withExtras(m, tag) {
    const A = tag === 'A';
    m.deptList.find(d => d.id === 3).endo = { value: Math.round(m.deptList.find(d => d.id === 3).revenue * 0.22), patients: 14 + (A ? 3 : 0) };
    m.econSvcList = [
        { service: 'دواء',     value: 820000 * (A ? 1.1 : 1), depts: [{ id: 6, name: 'المعمل', value: 1 }, { id: 2, name: 'Satellite Daycare', value: 1 }] },
        { service: 'تحليل دم', value: 410000 * (A ? 0.9 : 1), depts: [{ id: 6, name: 'المعمل', value: 1 }] },
        { service: 'إقامة',    value: 300000, depts: [{ id: 9, name: 'الاقتصادي', value: 1 }] },
        { service: 'رعايه',    value: A ? 760000 : 0, depts: [{ id: 8, name: 'العناية المركزة', value: 1 }] },
    ];
    if (A) {
        m.outliers = { count: 2, value: 1300000, byDept: [
            { id: 9, name: 'الاقتصادي', count: 1, value: 700000, months: { '2026-07': { count: 1, value: 700000 } } },
            { id: 3, name: 'الجراحات', count: 1, value: 600000, months: { '2026-07': { count: 1, value: 600000 } } } ] };
        const ex = JSON.parse(JSON.stringify(m)); delete ex.outliers; delete ex.ex;
        ex.deptList.find(d => d.id === 9).revenue -= 700000;
        ex.deptList.find(d => d.id === 8).revenue -= 700000;   // Economy 'رعايه' outlier attributed to ICU
        ex.deptList.find(d => d.id === 3).revenue -= 600000;
        ex.econSvcList.find(x => x.service === 'رعايه').value -= 700000;
        ex.totalRevenue -= 1300000; m.ex = ex;
    } else { m.outliers = { count: 0, value: 0, byDept: [] }; m.ex = null; }
    return m;
}
const mA = withExtras({ deptList: deptListA, ...totals(deptListA) }, 'A');
const mB = withExtras({ deptList: deptListB, ...totals(deptListB) }, 'B');

const wdA = window.DeptNormalization.computeWorkingDays('__default__', fromA, toA);
const wdB = window.DeptNormalization.computeWorkingDays('__default__', fromB, toB);

const lastCompare = {
    mA, mB, wdA, wdB, fromA, toA, fromB, toB,
    labelA: 'July 2026', labelB: 'June 2026',
    // Same shape dashboard.js's fetchAdmissionsForCompare() returns.
    adm: {
        icuA: { pct: 84.6, elapsedDays: 31, daysInMonth: 31 }, icuB: { pct: 79.2, elapsedDays: 30, daysInMonth: 30 },
        icuCatA: { state: { pct: 91.3 }, private: { pct: 72.4 } }, icuCatB: { state: { pct: 86.0 }, private: { pct: 68.1 } },
        bmtA: { avgStayDays: 21.4, patientCount: 9 }, bmtB: { avgStayDays: 18.7, patientCount: 11 },
    },
};

const payload = PptxExport.buildPayloadFromCompare(lastCompare, {
    deptName,
    computeWorkingDays: (name, from, to) => window.DeptNormalization.computeWorkingDays(name, from, to),
});

console.log('Payload built. Departments:', payload.departments.map(d => d.name));
console.log('KPI totalRevenue', payload.kpiSummary.totalRevenue);

const pptx = PptxExport.buildComparePptx(PptxGenJS, payload);
pptx.writeFile({ fileName: '/home/claude/work/demo_output.pptx' }).then(() => {
    console.log('Wrote demo_output.pptx');
}).catch(e => {
    console.error('writeFile failed:', e);
    process.exit(1);
});
