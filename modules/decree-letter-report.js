/* Admin-letters report for decree status tracking. RESOLVED: a later request of the same plan group was approved.
   PENDING: a later request is under review. UNRESOLVED: action needed. Computed from rows already loaded. */
(function (root) {
    'use strict';
    const norm = t => String(t || '').replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).toLowerCase().replace(/[\u064B-\u065F\u0640]/g, '')
        .replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/[^a-z0-9\u0621-\u064A]+/g, ' ').trim();
    // test: which LETTERS are reported. broad: drug / brand names that count as the same plan in a LATER request.
    const GROUPS = [
        ['تاكسان', /تاكسان|تاكسوتير|دوسيتاكل|دوستاكل/, /تاكسان|تاكسوتير|تاكسول|دوسيتاكل|دوستاكل|docetaxel|paclitaxel|ابراكسان/],
        ['أنثراسيكلين', /anthracyclin|انثراسيكلين/, /anthracyclin|انثراسيكلين|ادريا|doxorubicin|epirubicin|(^| )ac( |$)/],
        ['هرموني تاموكسيفين', /تاموكس/, /تاموكس|tamoxifen|نولفادكس/],
        ['هرموني خط ثاني', /هرموني.{0,12}خط ثاني|خط ثاني.{0,12}هرموني|اروماتيز/, /هرموني.{0,12}خط ثاني|خط ثاني.{0,12}هرموني|اروماتيز|فيمارا|ليتروزول|اروماسين|اريميدكس|انستروزول|فلفسترانت|فازو?لودكس/],
        ['تدعيمي', /^(علاج )?تدعيمي/, /^(علاج )?تدعيمي/],
    ];
    // later-request wording matched by its core drugs (from the decree description map)
    const BY_DRUG = {"علاج كيماوي fec ومتابعه وابحاث جرعات":"أنثراسيكلين","فلفسترانت كخط ثاني للعلاج لمرضي مستجيبي العلاج الهرموني قرار اول جرعات والمتابعه":"هرموني خط ثاني","فلفسترانت كخط ثاني للعلاج لمرضي مستجيبي العلاج الهرموني قرار ثاني جرعات والمتابعه":"هرموني خط ثاني","فلفسترانت كخط ثاني للعلاج لمرضي مستجيبي العلاج الهرموني قرار رابع جرعات والمتابعه":"هرموني خط ثاني","علاج هرموني خط ثالث":"هرموني خط ثاني","خط علاج كيماوي اول للورم المنتشر طبقا لبروتكول flot عدد جرعات للشراء الموحد للمستشفيات حد اقصي قرارين شامل التحاليل والعلاج الدوائي المصاحب للجرعه":"تاكسان","علاج كيماوي ما بعد الجراحه طبقا لبروتوكول flot عدد جرعات للشراء الموحد للمستشفيات حد اقصي قرار شامل التحاليل والعلاج الدوائي المصاحب للجرعه":"تاكسان","علاج كيماوي ما قبل الجراحه طبقا لبروتوكول flot عدد جرعات للشراء الموحد للمستشفيات حد اقصي قرارين شامل التحاليل والعلاج الدوائي المصاحب للجرعه":"تاكسان","بروتوكول علاج كيميائي خط ثاني gemcitabine docetaxel جرعات مع التحليل و العلاج التدعيمي":"تاكسان","علاج هرموني ودوائي وابحاث":"هرموني خط ثاني","علاج كيماوي تاكسان جرعات شامل التحاليل و المتابعه":"تاكسان","علاج بالتاموكسفين المصاحب للزولاديكس تحت الجلد اشهر ودوائي وابحاث":"هرموني تاموكسيفين","علاج هرموني تاموكسفين المصاحب للزولاديكس تحت الجلد اشهر ودوائي وابحاث":"هرموني تاموكسيفين","فلفسترانت كخط اول للعلاج قرار اول جرعات شامل المتابعه والتحاليل":"هرموني خط ثاني","فلفسترانت كخط ثاني للعلاج لمرضي مستجيبي العلاج الهرموني قرار اول جرعات شامل المتابعه والتحاليل":"هرموني خط ثاني","فلفسترانت كخط اول للعلاج قرار ثالث جرعات شامل المتابعه والتحاليل":"هرموني خط ثاني","فلفسترانت كخط اول للعلاج قرار ثاني جرعات شامل المتابعه والتحاليل":"هرموني خط ثاني","علاج بمثبطات cdk خط ثاني قرار ثامن جرعات والمتابعه":"هرموني خط ثاني","مثبط cdk و فلفسترانت كخط ثاني للعلاج لمرضي مستجيبي العلاج الهرموني قرار سابع جرعات والمتابعه":"هرموني خط ثاني","علاج هرموني خط ثاني":"هرموني خط ثاني","علاج هرموني خط ثاني ودوائي وابحاث":"هرموني خط ثاني","علاج بمثبطات cdk خط ثاني قرار اول جرعات والمتابعه ويجدد وفقا للاستجابه":"هرموني خط ثاني","علاج بمثبطات cdk خط ثاني قرار ثالث جرعات والمتابعه ويجدد وفقا للاستجابه":"هرموني خط ثاني","علاج بمثبطات cdk خط ثاني قرار ثامن جرعات والمتابعه ويجدد وفقا للاستجابه":"هرموني خط ثاني","علاج بمثبطات cdk خط ثاني قرار ثاني جرعات والمتابعه ويجدد وفقا للاستجابه":"هرموني خط ثاني","علاج بمثبطات cdk خط ثاني قرار خامس جرعات والمتابعه ويجدد وفقا للاستجابه":"هرموني خط ثاني","علاج بمثبطات cdk خط ثاني قرار رابع جرعات والمتابعه ويجدد وفقا للاستجابه":"هرموني خط ثاني","علاج بمثبطات cdk خط ثاني قرار سابع جرعات والمتابعه ويجدد وفقا للاستجابه":"هرموني خط ثاني","علاج بمثبطات cdk خط ثاني قرار سادس جرعات والمتابعه ويجدد وفقا للاستجابه":"هرموني خط ثاني","مثبط cdk و فلفسترانت كخط ثاني للعلاج لمرضي مستجيبي العلاج الهرموني قرار تاسع جرعات والمتابعه ويجدد وفقا للاستجابه":"هرموني خط ثاني","مثبط cdk و فلفسترانت كخط ثاني للعلاج لمرضي مستجيبي العلاج الهرموني قرار ثالث جرعات والمتابعه ويجدد وفقا للاستجابه":"هرموني خط ثاني","مثبط cdk و فلفسترانت كخط ثاني للعلاج لمرضي مستجيبي العلاج الهرموني قرار ثامن جرعات والمتابعه ويجدد وفقا للاستجابه":"هرموني خط ثاني","مثبط cdk و فلفسترانت كخط ثاني للعلاج لمرضي مستجيبي العلاج الهرموني قرار ثاني جرعات والمتابعه ويجدد وفقا للاستجابه":"هرموني خط ثاني","مثبط cdk و فلفسترانت كخط ثاني للعلاج لمرضي مستجيبي العلاج الهرموني قرار خامس جرعات والمتابعه ويجدد وفقا للاستجابه":"هرموني خط ثاني","مثبط cdk و فلفسترانت كخط ثاني للعلاج لمرضي مستجيبي العلاج الهرموني قرار رابع جرعات والمتابعه ويجدد وفقا للاستجابه":"هرموني خط ثاني","مثبط cdk و فلفسترانت كخط ثاني للعلاج لمرضي مستجيبي العلاج الهرموني قرار سابع جرعات والمتابعه ويجدد وفقا للاستجابه":"هرموني خط ثاني","مثبط cdk و فلفسترانت كخط ثاني للعلاج لمرضي مستجيبي العلاج الهرموني قرار سادس جرعات والمتابعه ويجدد وفقا للاستجابه":"هرموني خط ثاني","فلفسترانت كخط اول للعلاج قرار رابع جرعات شامل المتابعه والتحاليل":"هرموني خط ثاني","علاج هرموني خط ثاني مثبطات الاروماتيز ودوائي وابحاث":"هرموني خط ثاني","علاج هرموني خط اول تاموكسيفين ودوائي وابحاث":"هرموني تاموكسيفين","علاج هرموني خط ثالث اكسيميستان ودوائي وابحاث":"هرموني خط ثاني","علاج هرموني خط ثاني زولاديكس ودوائي وابحاث":"هرموني خط ثاني","بروتوكول علاج كيميائي خط علاج اول لحالات angiosarcoma paclitaxel جرعات مع التحليل و العلاج التدعيمي":"تاكسان","خط علاج كيماوي ثاني للورم المنتشر طبقا للبروتكول taxanes جرعات للشراء الموحد للمستشفيات حد اقصي قرارين شامل التحاليل والعلاج الدوائي المصاحب للجرعه":"تاكسان","علاج كيماوي تاكسان دوسيتاكل جرعات شامل الفحوصات والمتابعه":"تاكسان","علاج كيماوي خط ثاني جرعه واحده":"تاكسان","علاج كيماوي تاكسان دوسيتاكل جرعات شامل المتابعه والتحاليل":"تاكسان","بروتوكول علاج كيماوي للورم المنتشر platinum paclitaxel جرعات مع التحليل والعلاج التدعيمي":"تاكسان","بروتوكول علاج كيماوي ما بعد الجراحه platinum paclitaxel جرعات قرار واحد فقط مع الابحاث والعلاج التدعيمي":"تاكسان","بروتوكول علاج كيماوي خط ثاني paclitaxel ifosfzmide cisplatin tip جرعات مع التحليل والعلاج التدعيمي":"تاكسان","مثبط cdk و فلفسترانت كخط ثاني للعلاج لمرضي مستجيبي العلاج الهرموني قرار اول جرعات والمتابعه ويجدد وفقا للاستجابه":"هرموني خط ثاني"};
    const WORDING = /التجديد في نهاي|القرار السابق|قرار\S* السابق|اللجنه السابقه|سابق شامل/;
    const groupOfPlan = (t, broad) => { const n = norm(t), g = GROUPS.find(x => x[broad ? 2 : 1].test(n));
        return g ? g[0] : (broad && BY_DRUG[n.replace(/\d+/g, ' ').replace(/\s+/g, ' ').trim()]) || null; };
    const day = v => String(v || '').slice(0, 10);
    const letterDay = r => day(r.admin_letter_committee_date || r.decision_date || r.submitted_at);
    const after = (a, b) => day(a.submitted_at) > day(b.submitted_at) || (day(a.submitted_at) === day(b.submitted_at) && Number(a.request_number) > Number(b.request_number));

    function build(rows, inPeriod) {
        const byPatient = new Map(), cases = new Map();
        for (const r of rows) if (r.national_id) (byPatient.get(r.national_id) || byPatient.set(r.national_id, []).get(r.national_id)).push(r);
        for (const r of rows) {
            const group = r.tracking_bucket === 'admin_letter' && groupOfPlan(r.treatment_plan_text);
            if (!group || !r.national_id || !WORDING.test(norm(r.admin_letter_response_text)) || (inPeriod && !inPeriod(letterDay(r)))) continue;
            const key = r.national_id + '|' + group, c = cases.get(key);
            if (!c) cases.set(key, { group, letter: r, letters: 1 });
            else { c.letters++; if (after(r, c.letter)) c.letter = r; }
        }
        return [...cases.values()].map(c => {
            const later = byPatient.get(c.letter.national_id).filter(r => after(r, c.letter) && groupOfPlan(r.treatment_plan_text, true) === c.group)
                .sort((a, b) => after(a, b) ? -1 : 1);                       // newest first
            const ok = later.find(r => r.tracking_bucket === 'approved'), open = later.find(r => r.tracking_bucket === 'pending' || r.tracking_bucket === 'awaiting_first_sync');
            const outcome = ok ? 'RESOLVED' : open ? 'PENDING' : 'UNRESOLVED', match = ok || open || later[0];
            const action = ok ? 'للتوثيق فقط' : open ? 'متابعة الطلب الجاري' : !match ? 'لم يقدم طلب جديد — يلزم تقديم طلب'
                : match.tracking_bucket === 'admin_letter' ? 'خطاب إداري مرة أخرى — يلزم إعادة التقديم' : 'الطلب اللاحق ملغى — يلزم إعادة التقديم';
            return { ...c, outcome, match, action };
        }).sort((a, b) => letterDay(a.letter).localeCompare(letterDay(b.letter)));
    }

    const SHEETS = [['UNRESOLVED', 'تحتاج إجراء', 'FFB91C1C'], ['PENDING', 'قيد المتابعة', 'FFB45309'], ['RESOLVED', 'تم الحل', 'FF15803D']];
    function sheet(wb, name, color, title, head, data, widths) {
        const ws = wb.addWorksheet(name, { views: [{ rightToLeft: true, state: 'frozen', ySplit: 3 }], pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 } });
        ws.columns = widths.map(width => ({ width }));
        ws.mergeCells(1, 1, 1, head.length);
        Object.assign(ws.getCell(1, 1), { value: title, font: { bold: true, size: 15, color: { argb: color } } });
        const edge = { style: 'thin', color: { argb: 'FFCBD5E1' } };
        [head, ...data].forEach((values, i) => {
            const row = ws.getRow(3 + i); row.values = values;
            row.eachCell({ includeEmpty: true }, cell => {
                cell.border = { top: edge, bottom: edge, left: edge, right: edge };
                cell.alignment = { vertical: 'top', wrapText: true, horizontal: 'right' };
                if (!i) { cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: color } }; cell.font = { bold: true, color: { argb: 'FFFFFFFF' } }; }
                else if (i % 2 === 0) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
            });
        });
        if (data.length) ws.autoFilter = { from: { row: 3, column: 1 }, to: { row: 3, column: head.length } };
    }
    function workbook(ExcelJS, cases, label) {
        const wb = new ExcelJS.Workbook(), count = (g, o) => cases.filter(c => (!g || c.group === g) && (!o || c.outcome === o)).length;
        const sum = [...GROUPS.map(g => g[0]), null].map(g => [g || 'الإجمالي', count(g), ...SHEETS.map(s => count(g, s[0]))]);
        sheet(wb, 'الملخص', 'FF1E3A8A', `تقرير الخطابات الإدارية (تجديد / قرار سابق) — ${label}`, ['خطة العلاج', 'عدد الحالات', ...SHEETS.map(s => s[1])], sum, [28, 16, 16, 16, 16]);
        const note = ['الحالة = مريض + مجموعة خطة، وتقيم على أحدث خطاب لها.', 'تم الحل: طلب لاحق لنفس المجموعة صدر له قرار نهائي.', 'قيد المتابعة: طلب لاحق ما زال تحت المراجعة.', 'تحتاج إجراء: لا يوجد طلب لاحق معتمد أو جار.'];
        note.forEach(t => wb.getWorksheet('الملخص').addRow([t]));
        for (const [key, name, color] of SHEETS) {
            const data = cases.filter(c => c.outcome === key).map((c, i) => [i + 1, c.letter.patient_name, c.letter.national_id, c.group, c.letter.treatment_plan_text, c.letter.request_number,
                letterDay(c.letter), c.letter.admin_letter_response_text, c.letters, c.match ? c.match.request_number : '—', c.match ? day(c.match.submitted_at) : '—',
                c.match ? c.match.treatment_plan_text : '—', c.match ? c.match.live_status : '—', (c.match && c.match.decree_number) || '—', c.action]);
            sheet(wb, name, color, `${name} — ${data.length} حالة`, ['م', 'اسم المريض', 'الرقم القومي', 'المجموعة', 'خطة العلاج', 'رقم الطلب', 'تاريخ الخطاب', 'نص الخطاب', 'عدد الخطابات',
                'الطلب اللاحق', 'تاريخه', 'خطته', 'حالته', 'رقم القرار', 'الإجراء المطلوب'], data, [5, 28, 17, 18, 36, 12, 13, 36, 9, 12, 13, 30, 15, 15, 30]);
        }
        return wb;
    }
    // Mail report: needs-action cases whose letter is one of the two recurring responses; one sheet, fewer columns.
    const forMail = c => { const t = norm(c.letter.admin_letter_response_text);
        return c.outcome === 'UNRESOLVED' && /التجديد في نهاي|القرار السابق شامل/.test(t) && !/متوف|وفاه|الجرعات/.test(t); };
    function mailWorkbook(ExcelJS, cases, label) {
        const wb = new ExcelJS.Workbook(), data = cases.filter(forMail).map((c, i) => [i + 1, c.letter.patient_name, c.letter.national_id, c.group,
            c.letter.treatment_plan_text, c.letter.request_number, letterDay(c.letter), c.letter.admin_letter_response_text]);
        sheet(wb, 'تحتاج إجراء', 'FFB91C1C', `حالات تحتاج إجراء — ${data.length} حالة — ${label}`,
            ['م', 'اسم المريض', 'الرقم القومي', 'المجموعة', 'خطة العلاج', 'رقم الطلب', 'تاريخ الخطاب', 'نص الخطاب'], data, [5, 30, 18, 18, 42, 13, 14, 48]);
        wb.worksheets[0].pageSetup.printTitlesRow = '3:3';
        return wb;
    }
    async function download({ rows, inPeriod, label, toast, mail }) {
        if (!root.ExcelJS) return toast('مكتبة Excel غير متاحة', 'error');
        const cases = build(rows, inPeriod);
        if (!cases.length || (mail && !cases.some(forMail))) return toast('لا توجد خطابات مطابقة في هذه الفترة', 'error');
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([await (mail ? mailWorkbook : workbook)(root.ExcelJS, cases, label).xlsx.writeBuffer()]));
        a.download = `${mail ? 'admin_letters_for_mail' : 'admin_letters_report'}_${new Date().toISOString().slice(0, 10)}.xlsx`; a.click(); URL.revokeObjectURL(a.href);
    }
    root.DecreeLetterReport = { build, workbook, mailWorkbook, download, groupOfPlan };
    if (typeof module !== 'undefined') module.exports = root.DecreeLetterReport;
})(typeof window !== 'undefined' ? window : globalThis);
