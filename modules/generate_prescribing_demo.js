/**
 * generate_prescribing_demo.js — exercises prescribing-pptx-export.js the way
 * prescribing-dashboard.js will, with a lastCompare shaped like the real one
 * (same field names as computeMetrics / computeMdtMetrics) and the real
 * pptxgenjs library, to prove the deck builds before it is wired in.
 */
const PptxGenJS = require('pptxgenjs');
const PrescribingPptxExport = require('./prescribing-pptx-export.js');

let seed = 7;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const set = n => new Set(Array.from({ length: n }, (_, i) => 'MR' + i));

function metrics(scale, wd) {
    const byType = { LAB: Math.round(5200 * scale), PA: Math.round(640 * scale), SCAN: Math.round(2900 * scale), IR: Math.round(210 * scale), OTHER: 12 };
    const total = Object.values(byType).reduce((a, b) => a + b, 0);
    const cancelled = Math.round(total * 0.06), registered = Math.round(total * 0.71), ordered = Math.round(total * 0.2);
    const prescribed = Math.round(2300 * scale);
    // Same shape as computeMetrics().conversion: { all, daycare, outpatient }, each with
    // per-service rows that count revenue from that service's OWN department only.
    const convGroup = share => {
        const rows = ['LAB', 'PA', 'SCAN', 'IR'].map(t => {
            const p = Math.round(byType[t] / 3.2 * share);
            const c = Math.round(p * (0.45 + rnd() * 0.35));
            return { type: t, prescribed: p, converted: c, rate: p ? 100 * c / p : 0 };
        });
        const presc = Math.round(prescribed * share), conv = Math.round(presc * (0.5 + rnd() * 0.2));
        return { prescribed: presc, converted: conv, rate: presc ? 100 * conv / presc : 0, serviceTypeConversion: rows };
    };
    const conversion = { all: convGroup(1), daycare: convGroup(0.35), outpatient: convGroup(0.65) };
    const stc = conversion.all.serviceTypeConversion;
    const doctors = ['Dr. Ahmed Hassan', 'Dr. Mona Salem', 'Dr. Karim Adel', 'Dr. Laila Fathy', 'Dr. Omar Nabil', 'Dr. Sara Mostafa', 'Dr. Youssef Gamal', 'Dr. Heba Ramadan', 'Dr. Tarek Ali', 'Dr. Dina Samir'];
    const tests = ['CBC', 'Creatinine', 'ALT (SGPT)', 'CT Chest with contrast', 'MRI Brain', 'PET-CT Whole Body', 'Bilirubin Total', 'Porta-Cath Insertion', 'CA 15-3', 'Ultrasound Abdomen', 'الأشعة المقطعية على الصدر'];
    return {
        total, totalOrders: Math.round(total / 3), uniquePatients: prescribed + 40,
        byType, cancelledCount: cancelled, registeredCount: registered, orderedCount: ordered,
        cancelRate: 100 * cancelled / total, prescribedPatientCount: prescribed,
        prescribedByType: { LAB: set(Math.round(prescribed * 0.8)), PA: set(Math.round(prescribed * 0.1)), SCAN: set(Math.round(prescribed * 0.45)), IR: set(Math.round(prescribed * 0.04)) },
        convertedPatientCount: Math.round(prescribed * 0.62), conversionRate: 62 + (rnd() - 0.5) * 8,
        serviceTypeConversion: stc, conversion, workingDays: wd,
        docTotal: 1000, docDocumented: 700, docRate: 70 + (rnd() - 0.5) * 10,
        docByTypeList: [{ type: 'SCAN', total: 900, documented: 640, rate: 71 + rnd() * 3 }, { type: 'IR', total: 100, documented: 60, rate: 60 + rnd() * 5 }],
        taAvg: 3.1 + rnd(), taMedian: 2 + rnd(),
        physicianList: doctors.map((n, i) => ({ name: n, total: Math.round((600 - i * 45) * scale * (0.85 + rnd() * 0.3)), patients: set(10) })),
        testList: tests.map((n, i) => ({ name: n, count: Math.round((900 - i * 70) * scale * (0.85 + rnd() * 0.3)) })),
    };
}
function mdt(scale) {
    const cats = { PORTACATH: 30, CLIP_MARKER: 18, CVC: 9, NEPHROSTOMY: 5, SONO_GUIDED: 7 };
    const categoryList = Object.entries(cats).map(([code, v]) => ({ code, total: Math.round(v * scale * (0.8 + rnd() * 0.4)) }));
    const inst = categoryList.reduce((a, c) => a + c.total, 0);
    return { totalMdtForms: Math.round(210 * scale), totalRequestRows: inst - 6, totalRequestInstances: inst, docRate: 55 + rnd() * 20, categoryList };
}

// Dashboard convention (same as the revenue dashboard): A = CURRENT period (July), B = BASELINE (June).
// Change % = (A - B) / B.
const wdA = 23, wdB = 21;
const lastCompare = {
    mA: metrics(1.0, wdA), mB: metrics(0.9, wdB), mmA: mdt(1.0), mmB: mdt(0.9), wdA, wdB,
    fromA: '2026-07-01', toA: '2026-07-31', fromB: '2026-06-01', toB: '2026-06-30',
};

const payload = PrescribingPptxExport.buildPayloadFromCompare(lastCompare, { normalization: 'outpatient', currentPeriod: 'A' });
console.log('Labels:', payload.labelPrevious, '→', payload.labelCurrent);
console.log('KPI investigations/WD:', payload.kpiSummary.investigationsPerWd);
const k = payload.kpiSummary;
const expected = (k.investigationsPerWd.current - k.investigationsPerWd.previous) / k.investigationsPerWd.previous * 100;
console.log('Expected change (A-B)/B for investigations/WD: ' + expected.toFixed(1) + '%');
console.log('Conversion Daycare / Outpatient (current vs baseline):',
    k.conversionDaycare.current.toFixed(1), k.conversionDaycare.previous.toFixed(1), '|',
    k.conversionOutpatient.current.toFixed(1), k.conversionOutpatient.previous.toFixed(1));
const pptx = PrescribingPptxExport.buildComparePptx(PptxGenJS, payload);
pptx.writeFile({ fileName: process.argv[2] || 'demo_prescribing_output.pptx' })
    .then(() => console.log('Wrote deck'))
    .catch(e => { console.error('writeFile failed:', e); process.exit(1); });
