/*
 * Patient Decree-Renewal Tracker
 *
 * This is intentionally separate from modules/decree-renewal.js. The existing
 * module handles decree-renewal operations; this module tracks the patients
 * submitted from Revenue as needing a renewal.
 *
 * Each row is shown in the SAME design a decree request has in
 * decree-request-entry.js / smc-submissions.js: cancer type, request category
 * (Scan / Surgery / blank), MDT form text and medical-report text — all
 * resolved from the treatment plan the revenue user chose (revenue.js stores
 * decree_treatment_plan_id + the chosen cancer type). "تصدير ملف التقديم"
 * writes the exact 5-column, header-less sheet the submission script reads
 * (same as decree-request-entry.js exportSubmissionOnly()).
 *
 * ONE row per request: a cross-revenue submission is stored as a direct row
 * plus a linked cross-tracking row (department_id != sub_department_id) with
 * the same patient/plan/date. Only the direct row is a request, so cross rows
 * are excluded completely (see loadData()).
 */
(function () {
    'use strict';

    const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';
    const SECTION_ID = 'decreeRenewalPatientTrackerSection';
    const READY_FLAG = 'decreeRenewalPatientTrackerReady';
    const DATE_INPUT_OPTIONS = { year: 'numeric', month: '2-digit', day: '2-digit' };

    // ── Submission design (kept in sync with decree-request-entry.js) ───────
    // Raw catalog cancer_type_group (Arabic) -> the exact English label the
    // submission script resolves in Column C. Same table as
    // CANCER_TYPE_GROUP_TO_SUBMISSION_LABEL there; keep them in step (a shared
    // constants file is the real fix).
    const CANCER_TYPE_GROUP_TO_SUBMISSION_LABEL = new Map([
        ['اشتباه سرطان ثدي تحت التشخيص - مبادرة', 'Suspected Breast Cancer Under Diagnosis (Initiative)'],
        ['اورام بالوجه', 'Facial Tumor'],
        ['سرطان الرئة', 'Lung Cancer'],
        ['سرطان بالجلد', 'Skin Cancer'],
        ['سرطان الكلي', 'Kidney Cancer'],
        ['سرطان بعنق الرحم', 'Cervical Cancer'],
        ['اورام بالفك', 'Jaw Tumor'],
        ['اورام ليمفاويه', 'Lymphoma'],
        ['ثانويات سرطانيه غير معلومه المصدر', 'Spreaded Tumor'],
        ['سرطان بالحالب', 'Ureteral Cancer'],
        ['سرطان  بالعظام', 'Bone Cancer'],
        ['سرطان الانسجه الرخوه', 'Soft Tissue Sarcoma'],
        ['سرطان البنكرياس', 'Pancreatic Cancer'],
        ['سرطان الثدي', 'Breast Cancer'],
        ['سرطان القنوات المراريه', 'Bile Duct Cancer'],
        ['سرطان القولون', 'Colon Cancer'],
        ['سرطان الكبد', 'Liver Cancer'],
        ['سرطان المثانه البوليه', 'Bladder Cancer'],
        ['سرطان المرىء', 'Esophageal Cancer'],
        ['سرطان المعده', 'Gastric Cancer'],
        ['سرطان بالبلعوم', 'Pharyngeal Cancer'],
        ['سرطان بالثدي (مبادرة)', 'Breast Cancer'],
        ['سرطان بالحنجره', 'Laryngeal Cancer'],
        ['سرطان بالحوض', 'Pelvic Cancer'],
        ['سرطان بالخصيه', 'Testicular Cancer'],
        ['سرطان بالغشاء البللوري', 'Pleural Mesothelioma'],
        ['سرطان بالخلايا البلازميه', 'Plasma Cell Cancer'],
        ['سرطان باللسان', 'Tongue Cancer'],
        ['اورام بالصدر', 'Chest Tumor'],
        ['اورام خبيثة بالنخاع', 'Malignant Bone Marrow Tumor'],
        ['ما بعد استئصال ورم سرطاني بالمثانه', 'Bladder Cancer, Status Post Resection'],
        ['انيميا نقص الحديد غير مستجيبه للعلاج واشتباة وجود اورام', 'Treatment-Resistant Iron-Deficiency Anemia with Suspected Tumor'],
        ['سرطان بالغده الكظريه', 'Adrenal Gland Cancer'],
        ['سرطان بالجيوب الانفيه', 'Paranasal Sinus Cancer'],
        ['سرطان بالفم', 'Oral Cavity Cancer'],
        ['سرطان بالخلايا العصبيه', 'Neural Cell Cancer'],
        ['مريض سرطان يحتاج نقل دم ومشتقاته', 'Cancer Requiring Blood Transfusion'],
        ['سرطان بالرأس والرقبه', 'Head and Neck Cancer'],
        ['سرطان بالشرج', 'Anal Cancer'],
        ['سرطان بالعقد العصبيه (Neuoroblastoma)', 'Neuroblastoma'],
        ['سرطان بالغده اللعابيه', 'Salivary Gland Cancer'],
        ['سرطان بداخل الانف', 'Nasal Cavity Cancer'],
        ['سرطان سقف الفم', 'Palate Cancer'],
        ['ورم سرطانى بالغدد العصبيه مرتجع غير مستجيب للعلاج', 'Recurrent Treatment-Resistant Neuroendocrine Tumor'],
        ['اورام بالاذن', 'Ear Tumor'],
        ['اورام بالساق', 'Leg Tumor'],
        ['اورام بالعين', 'Eye Tumor'],
        ['اورام باللثه', 'Gum Tumor'],
        ['اورام خبيثة بالغدد الصماء', 'Malignant Endocrine Gland Tumor'],
        ['تصلب تليفي مع اورام بالمخ', 'Fibrous Sclerosis with Brain Tumors'],
        ['التهاب كبدي سي واشتباه بؤره سرطانيه بالكبد', 'Hepatitis C with Suspected Hepatic Focal Lesion'],
        ['تليف كبدي وسكر بالدم وتضخم بالطحال واشتباه بؤره سرطانيه بالكبد', 'Liver Cirrhosis with Suspected Hepatic Focal Lesion'],
        ['سرطان الشفه', 'Lip Cancer'],
        ['سرطان بالبظر', 'Clitoral Cancer'],
        ['تليف كبدي+استسقاء+اورام كبد', 'Liver Cirrhosis with Ascites and Liver Tumors'],
        ['اورام حميده بالعظام', 'Benign Bone Tumor'],
        ['اورام بالعقد الليمفاويه بالبطن', 'Abdominal Lymph Node Tumor'],
        ['كشف مبكر اورام الرئه (مبادره)', 'Early Lung Cancer Detection (Initiative)'],
        ['كشف مبكر اورام بروستاتا (مبادره)', 'Early Prostate Cancer Detection (Initiative)'],
        ['سرطان بالجلد (.M.F)', 'Mycosis Fungoides'],
        ['ما بعد استئصال ورم سرطاني بالفك مع تشوه بعظام الفك', 'Jaw Tumor, Status Post Resection with Bone Deformity'],
        ['سرطان مستقيم + ضيق بالقولون', 'Rectal Cancer with Colonic Stricture'],
        ['سرطان المبيض', 'Ovarian Cancer'],
        ['سرطان الثدي (شامل المبادرة)', 'Breast Cancer']
    ]);
    function submissionCancerTypeLabel(group) {
        return CANCER_TYPE_GROUP_TO_SUBMISSION_LABEL.get((group || '').trim()) || null;
    }
    // Column D: the script only distinguishes Surgery / Scan; everything else is blank.
    const CATEGORY_LABELS = {
        scan: 'أشعة', medication: 'علاج دوائي', surgery: 'جراحة', radiotherapy: 'علاج إشعاعي',
        intervention: 'Intervention', pathology: 'باثولوجي', other: 'أخرى',
    };
    function categoryLabel(cat) { return CATEGORY_LABELS[(cat || '').toLowerCase()] || cat || '-'; }
    function submissionCategoryValue(cat) {
        const key = (cat || '').toLowerCase();
        return key === 'scan' ? 'Scan' : key === 'surgery' ? 'Surgery' : '';
    }
    const CASE_STATUS_LABELS = {
        READY_TO_SUBMIT: 'جاهز للتقديم', PENDING: 'معلق', ADMIN_LETTER: 'خطاب إداري', RESUBMISSION: 'إعادة تقديم',
        FINAL_APPROVED: 'مقبول نهائي', FINAL_DECLINED: 'مرفوض نهائي', SUBMITTED: 'تم الإرسال', CLOSED: 'مغلق', CANCELLED: 'ملغي',
    };

    // Plans / cases resolved for the rows currently loaded (see loadData()).
    let planById = new Map();
    let caseById = new Map();

    let rows = [];
    let departments = [];
    let chart = null;
    let initialized = false;
    // Ids the user has ticked in the results table, for the bulk
    // "mark selected as processed/pending" toolbar. Kept across
    // re-renders (search/filter changes) so a partially-built selection
    // isn't lost while narrowing down the list.
    let selectedIds = new Set();

    window[READY_FLAG] = true;

    function headers() {
        return window.getHeaders ? window.getHeaders() : {};
    }

    async function currentRole() {
        if (typeof window.getSharedRole === 'function') {
            const role = await window.getSharedRole();
            return typeof role === 'string' ? role : role?.role;
        }
        return window.currentUserRole || localStorage.getItem('_cachedUserRole') || 'staff';
    }

    async function requireAdmin() {
        const role = await currentRole();
        if (role !== 'admin') {
            throw new Error('هذه الصفحة متاحة للمدير العام فقط');
        }
        return true;
    }

    function escapeHtml(value) {
        return String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;');
    }

    function todayIso() {
        return new Date().toISOString().slice(0, 10);
    }

    function monthStartIso() {
        const d = new Date();
        d.setDate(1);
        return d.toISOString().slice(0, 10);
    }

    function showToast(message, type) {
        if (typeof window.showToast === 'function') window.showToast(message, type);
        else console[type === 'error' ? 'error' : 'log'](message);
    }

    function ensureSection() {
        if (document.getElementById(SECTION_ID)) return document.getElementById(SECTION_ID);
        const container = document.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen')
            || document.querySelector('main .flex-1')
            || document.querySelector('main')
            || document.body;
        if (!container) return null;

        const section = document.createElement('section');
        section.id = SECTION_ID;
        section.className = 'section hidden';
        container.appendChild(section);
        return section;
    }

    function renderShell() {
        const section = ensureSection();
        if (!section) return null;
        if (initialized) return section;
        initialized = true;

        section.innerHTML = `
            <div class="space-y-6" dir="rtl">
                <div class="bg-white rounded-xl shadow p-6 border-r-4 border-indigo-600">
                    <div class="flex flex-wrap items-center justify-between gap-3">
                        <div>
                            <h2 class="text-2xl font-bold text-gray-800">متابعة مرضى تجديد القرارات</h2>
                            <p class="text-sm text-gray-500 mt-1">متابعة طلبات التجديد التي تم إدخالها من صفحة الإيرادات فقط. هذه الصفحة مستقلة عن وحدة تنفيذ تجديد القرارات.</p>
                        </div>
                        <div class="flex gap-2">
                            <button id="decreeRenewalTrackerRefresh" class="px-4 py-2 rounded-lg bg-indigo-600 text-white hover:bg-indigo-700">
                                <i class="ri-refresh-line"></i> تحديث
                            </button>
                            <button id="decreeRenewalTrackerExport" class="px-4 py-2 rounded-lg bg-emerald-600 text-white hover:bg-emerald-700">
                                <i class="ri-file-excel-2-line"></i> تصدير Excel
                            </button>
                            <button id="decreeRenewalTrackerExportSubmission" class="px-4 py-2 rounded-lg bg-sky-600 text-white hover:bg-sky-700" title="ملف بدون صف عناوين بنفس تصميم ملف التقديم الذي يقرؤه سكربت الإرسال">
                                <i class="ri-send-plane-line"></i> تصدير ملف التقديم
                            </button>
                        </div>
                    </div>
                    <div class="mt-3 px-3 py-2 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-sm">
                        <i class="ri-lock-line"></i> هذه الوحدة متاحة لحسابات <strong>admin</strong> فقط.
                    </div>
                </div>

                <div id="decreeRenewalTrackerSummary" class="grid grid-cols-1 md:grid-cols-4 gap-4"></div>

                <div class="bg-white rounded-xl shadow p-6">
                    <div class="grid grid-cols-1 md:grid-cols-6 gap-3 items-end">
                        <div>
                            <label class="block text-sm font-semibold mb-1">من تاريخ</label>
                            <input id="decreeRenewalTrackerStart" type="date" value="${monthStartIso()}" class="w-full p-2 border rounded-lg">
                        </div>
                        <div>
                            <label class="block text-sm font-semibold mb-1">إلى تاريخ</label>
                            <input id="decreeRenewalTrackerEnd" type="date" value="${todayIso()}" class="w-full p-2 border rounded-lg">
                        </div>
                        <div>
                            <label class="block text-sm font-semibold mb-1">الحالة</label>
                            <select id="decreeRenewalTrackerStatus" class="w-full p-2 border rounded-lg">
                                <option value="all">الكل</option>
                                <option value="pending" selected>لم تتم المعالجة</option>
                                <option value="processed">تمت المعالجة</option>
                            </select>
                        </div>
                        <div>
                            <label class="block text-sm font-semibold mb-1">القسم الرئيسي</label>
                            <select id="decreeRenewalTrackerDepartment" class="w-full p-2 border rounded-lg">
                                <option value="all">كل الأقسام</option>
                            </select>
                        </div>
                        <div>
                            <label class="block text-sm font-semibold mb-1">طلب القرار</label>
                            <select id="decreeRenewalTrackerCaseFilter" class="w-full p-2 border rounded-lg">
                                <option value="all">الكل</option>
                                <option value="with_case">له طلب قرار (في SMC)</option>
                                <option value="no_case">بدون طلب قرار</option>
                            </select>
                        </div>
                        <div>
                            <button id="decreeRenewalTrackerApply" class="w-full px-4 py-2 rounded-lg bg-slate-700 text-white hover:bg-slate-800">
                                <i class="ri-search-line"></i> بحث
                            </button>
                        </div>
                    </div>
                    <div class="mt-3">
                        <input id="decreeRenewalTrackerSearch" type="search" placeholder="بحث باسم المريض أو الرقم القومي أو رقم الملف أو اسم القرار أو نوع السرطان..." class="w-full p-2 border rounded-lg">
                    </div>
                </div>

                <div class="grid grid-cols-1 lg:grid-cols-3 gap-6">
                    <div class="lg:col-span-1 bg-white rounded-xl shadow p-5">
                        <h3 class="font-bold text-gray-700 mb-3">ملخص حسب اسم القرار</h3>
                        <div id="decreeRenewalTrackerChart" class="space-y-2"></div>
                    </div>
                    <div class="lg:col-span-2 bg-white rounded-xl shadow p-5">
                        <div id="decreeRenewalTrackerResults"></div>
                    </div>
                </div>
            </div>`;

        document.getElementById('decreeRenewalTrackerRefresh').onclick = loadData;
        document.getElementById('decreeRenewalTrackerApply').onclick = loadData;
        document.getElementById('decreeRenewalTrackerExport').onclick = exportExcel;
        document.getElementById('decreeRenewalTrackerExportSubmission').onclick = exportSubmissionFile;
        document.getElementById('decreeRenewalTrackerCaseFilter').onchange = renderResults;
        document.getElementById('decreeRenewalTrackerSearch').oninput = renderResults;
        // Delegated once here (not re-attached in renderResults, which
        // rebuilds this container's innerHTML on every search/filter
        // change) so row checkboxes and the bulk toolbar keep working
        // after every re-render.
        const results = document.getElementById('decreeRenewalTrackerResults');
        results.addEventListener('change', handleResultsChange);
        results.addEventListener('click', handleResultsClick);
        return section;
    }

    function handleResultsChange(event) {
        const rowCheckbox = event.target.closest('[data-row-id]');
        if (rowCheckbox) {
            const id = Number(rowCheckbox.dataset.rowId);
            if (rowCheckbox.checked) selectedIds.add(id); else selectedIds.delete(id);
            renderResults();
            return;
        }
        if (event.target.id === 'decreeRenewalTrackerSelectAll') {
            const data = visibleRows();
            if (event.target.checked) data.forEach(r => selectedIds.add(Number(r.id)));
            else data.forEach(r => selectedIds.delete(Number(r.id)));
            renderResults();
        }
    }

    function handleResultsClick(event) {
        const action = event.target.closest('[data-action]')?.dataset.action;
        if (action === 'bulk-mark-processed') bulkSetProcessed(true);
        if (action === 'bulk-mark-pending') bulkSetProcessed(false);
        if (action === 'bulk-clear-selection') { selectedIds.clear(); renderResults(); }
    }

    async function loadDepartments() {
        try {
            const response = await axios.get(`${SUPABASE_URL}/rest/v1/departments?select=id,name_ar&is_active=eq.true&order=name_ar.asc`, { headers: headers() });
            departments = response.data || [];
        } catch (error) {
            console.warn('Could not load departments for decree-renewal tracker', error);
            departments = [];
        }

        const select = document.getElementById('decreeRenewalTrackerDepartment');
        if (!select) return;
        const previous = select.value;
        select.innerHTML = '<option value="all">كل الأقسام</option>' + departments.map(d =>
            `<option value="${escapeHtml(d.id)}">${escapeHtml(d.name_ar)}</option>`
        ).join('');
        if ([...select.options].some(o => o.value === previous)) select.value = previous;
    }

    function selectedFilters() {
        const start = document.getElementById('decreeRenewalTrackerStart')?.value;
        const end = document.getElementById('decreeRenewalTrackerEnd')?.value;
        if (!start || !end) throw new Error('الرجاء اختيار الفترة الزمنية');
        if (start > end) throw new Error('تاريخ البداية يجب أن يسبق تاريخ النهاية');
        return {
            start,
            end,
            status: document.getElementById('decreeRenewalTrackerStatus')?.value || 'pending',
            departmentId: document.getElementById('decreeRenewalTrackerDepartment')?.value || 'all',
        };
    }

    async function loadData() {
        try {
            await requireAdmin();
            renderShell();
            const filters = selectedFilters();
            const query = new URLSearchParams();
            query.set('select', '*,patients(id,name,national_id,patient_file_number)');
            query.set('needs_decree_renewal', 'eq.true');
            // PostgREST accepts repeated query keys for two operators on one column.
            query.append('revenue_date', `gte.${filters.start}`);
            query.append('revenue_date', `lte.${filters.end}`);
            query.set('order', 'revenue_date.desc,created_at.desc');
            if (filters.status === 'pending') query.set('decree_renewal_processed', 'eq.false');
            if (filters.status === 'processed') query.set('decree_renewal_processed', 'eq.true');
            if (filters.departmentId !== 'all') query.set('department_id', `eq.${filters.departmentId}`);

            const response = await axios.get(`${SUPABASE_URL}/rest/v1/revenue_entries?${query.toString()}`, { headers: headers() });
            // ONE row per request. A cross-revenue submission is stored as a
            // direct row (department_id === sub_department_id) plus a linked
            // cross-tracking row (department_id !== sub_department_id) with the
            // same patient, plan and date. Only the direct row is the request —
            // cross rows are excluded completely so nothing shows twice. (Done
            // here because PostgREST can't compare two columns in a filter.)
            rows = (response.data || []).filter(r => Number(r.department_id) === Number(r.sub_department_id));
            await resolvePlansAndCases(rows);

            if (typeof window.fetchUserNamesBatch === 'function' && rows.length) {
                const ids = rows.map(r => r.created_by).filter(Boolean);
                const names = await window.fetchUserNamesBatch(ids);
                rows.forEach(r => { r.created_by_name = names[r.created_by] || 'غير معروف'; });
            }

            renderResults();
        } catch (error) {
            console.error('Decree-renewal tracker load error:', error);
            const results = document.getElementById('decreeRenewalTrackerResults');
            if (results) results.innerHTML = `<div class="p-4 rounded-lg bg-red-50 text-red-700">${escapeHtml(error.message)}</div>`;
            showToast(error.message, 'error');
        }
    }

    // Loads the treatment plans and linked decree-request cases behind the
    // loaded rows so each row can be shown in the decree-request design.
    // Non-fatal: rows still render (name only) if either lookup fails.
    async function resolvePlansAndCases(list) {
        planById = new Map();
        caseById = new Map();
        const chunk = (arr, n) => { const out = []; for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n)); return out; };
        const planIds = [...new Set(list.map(r => r.decree_treatment_plan_id).filter(Boolean))];
        const caseIds = [...new Set(list.map(r => r.decree_request_case_id).filter(Boolean))];
        try {
            for (const ids of chunk(planIds, 150)) {
                const res = await axios.get(`${SUPABASE_URL}/rest/v1/decree_treatment_plans?select=id,reception_display_name,cancer_type_group,default_request_category,mdt_treatment_plan_text,medical_report_treatment_plan_text&id=in.(${ids.join(',')})`, { headers: headers() });
                (res.data || []).forEach(p => planById.set(Number(p.id), p));
            }
        } catch (error) { console.warn('Could not load decree plans for tracker', error); }
        try {
            for (const ids of chunk(caseIds, 150)) {
                const res = await axios.get(`${SUPABASE_URL}/rest/v1/decree_request_cases?select=id,case_status&id=in.(${ids.join(',')})`, { headers: headers() });
                (res.data || []).forEach(c => caseById.set(Number(c.id), c));
            }
        } catch (error) { console.warn('Could not load decree request cases for tracker', error); }
        list.forEach(r => {
            const plan = planById.get(Number(r.decree_treatment_plan_id)) || null;
            // The cancer type is the chosen catalog plan's own cancer type
            // (revenue only allows catalog choices — nothing custom).
            const group = plan?.cancer_type_group || '';
            r._plan = plan;
            r._cancerGroup = group;
            r._cancerLabel = group ? submissionCancerTypeLabel(group) : null;      // English (Column C)
            r._category = plan ? submissionCategoryValue(plan.default_request_category) : '';  // Surgery / Scan / '' (Column D)
            r._categoryAr = plan ? categoryLabel(plan.default_request_category) : '-';
            r._mdt = (plan?.mdt_treatment_plan_text || '').trim();                  // Column E
            r._report = (plan?.medical_report_treatment_plan_text || plan?.reception_display_name || '').trim(); // Column B
            r._case = r.decree_request_case_id ? (caseById.get(Number(r.decree_request_case_id)) || { id: r.decree_request_case_id, case_status: null }) : null;
        });
    }

    function visibleRows() {
        const query = (document.getElementById('decreeRenewalTrackerSearch')?.value || '').trim().toLowerCase();
        const caseFilter = document.getElementById('decreeRenewalTrackerCaseFilter')?.value || 'all';
        let list = rows;
        if (caseFilter === 'with_case') list = list.filter(r => !!r.decree_request_case_id);
        if (caseFilter === 'no_case') list = list.filter(r => !r.decree_request_case_id);
        if (!query) return list;
        return list.filter(r => [
            r.patients?.name,
            r.patients?.national_id,
            r.patients?.patient_file_number,
            r.decree_number,
            r.decree_renewal_name,
            r._cancerGroup,
            r._cancerLabel,
            r._plan?.reception_display_name,
            departments.find(d => Number(d.id) === Number(r.department_id))?.name_ar,
        ].filter(Boolean).join(' ').toLowerCase().includes(query));
    }

    function formatDate(value) {
        if (!value) return '-';
        try { return new Date(`${value}T00:00:00`).toLocaleDateString('ar-EG', DATE_INPUT_OPTIONS); }
        catch (_) { return value; }
    }

    // Splits a timestamptz value (e.g. "2026-08-27T12:43:06.33737+00:00")
    // into a plain dd-mm-yyyy date string and a plain hh:mm:ss time string,
    // for Excel exports. A single cell holding the raw ISO string with
    // fractional seconds/offset is treated as TEXT by Excel and can't be
    // sorted chronologically — splitting it into two plainly-formatted
    // columns lets Excel recognize and sort each one correctly.
    function splitDateTimeParts(value) {
        if (!value) return { date: '', time: '' };
        const d = new Date(value);
        if (Number.isNaN(d.getTime())) return { date: String(value), time: '' };
        const pad = n => String(n).padStart(2, '0');
        return {
            date: `${pad(d.getDate())}-${pad(d.getMonth() + 1)}-${d.getFullYear()}`,
            time: `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`,
        };
    }

    // revenue_date is a plain `date` column (no time component) — just
    // reformat "yyyy-mm-dd" into "dd-mm-yyyy" for correct Excel sorting.
    function formatDateOnlyForExport(value) {
        if (!value) return '';
        const match = String(value).match(/^(\d{4})-(\d{2})-(\d{2})/);
        if (!match) return String(value);
        const [, year, month, day] = match;
        return `${day}-${month}-${year}`;
    }

    function renderSummary(data) {
        const pending = data.filter(r => r.decree_renewal_processed !== true).length;
        const processed = data.filter(r => r.decree_renewal_processed === true).length;
        const patients = new Set(data.map(r => r.patient_id)).size;
        const names = new Set(data.map(r => r.decree_renewal_name).filter(Boolean)).size;
        const cards = [
            ['إجمالي الطلبات', data.length, 'indigo'],
            ['لم تتم المعالجة', pending, 'rose'],
            ['تمت المعالجة', processed, 'emerald'],
            ['مرضى / قرارات مختلفة', `${patients} / ${names}`, 'sky'],
        ];
        document.getElementById('decreeRenewalTrackerSummary').innerHTML = cards.map(([label, value, color]) => `
            <div class="bg-${color}-50 border border-${color}-200 rounded-xl p-4 text-center">
                <div class="text-2xl font-bold text-${color}-700">${escapeHtml(value)}</div>
                <div class="text-sm text-gray-600 mt-1">${escapeHtml(label)}</div>
            </div>`).join('');
    }

    function renderChart(data) {
        const chartRoot = document.getElementById('decreeRenewalTrackerChart');
        if (!chartRoot) return;
        const counts = {};
        data.forEach(r => { const name = r.decree_renewal_name || 'غير محدد'; counts[name] = (counts[name] || 0) + 1; });
        const entries = Object.entries(counts).sort((a, b) => b[1] - a[1]);
        const max = entries[0]?.[1] || 1;
        chartRoot.innerHTML = entries.length ? entries.map(([name, count]) => `
            <div class="text-sm">
                <div class="flex justify-between gap-2 mb-1"><span class="truncate" title="${escapeHtml(name)}">${escapeHtml(name)}</span><strong>${count}</strong></div>
                <div class="h-2 bg-gray-100 rounded-full overflow-hidden"><div class="h-full bg-indigo-500 rounded-full" style="width:${Math.max(4, Math.round(count / max * 100))}%"></div></div>
            </div>`).join('') : '<div class="text-gray-400 text-sm">لا توجد بيانات</div>';
    }

    function renderResults() {
        const data = visibleRows();
        const results = document.getElementById('decreeRenewalTrackerResults');
        if (!results) return;
        renderSummary(data);
        renderChart(data);
        // Drop selected ids that fell out of the current search/filter so
        // the toolbar count and "select all" checkbox stay accurate.
        const visibleIdSet = new Set(data.map(r => Number(r.id)));
        [...selectedIds].forEach(id => { if (!visibleIdSet.has(id)) selectedIds.delete(id); });
        if (!data.length) {
            results.innerHTML = '<div class="text-center text-gray-400 py-10">لا توجد طلبات تجديد في نطاق البحث المحدد</div>';
            return;
        }
        const allSelected = data.length > 0 && data.every(r => selectedIds.has(Number(r.id)));
        results.innerHTML = `
            <div class="flex items-center justify-between mb-3 flex-wrap gap-2">
                <h3 class="font-bold text-gray-700">الطلبات (${data.length})</h3>
                <span class="text-xs text-gray-500">يمكن تغيير الحالة من زر الإجراء لكل طلب، أو تحديد عدة طلبات ومعالجتها معاً</span>
            </div>
            <div class="flex items-center justify-between mb-2 p-2 rounded-lg ${selectedIds.size ? 'bg-indigo-50 border border-indigo-200' : ''} flex-wrap gap-2">
                <span class="text-sm ${selectedIds.size ? 'text-indigo-800 font-semibold' : 'text-gray-400'}">${selectedIds.size ? `تم تحديد ${selectedIds.size} طلب` : 'لم يتم تحديد أي طلب'}</span>
                <div class="flex gap-2">
                    <button data-action="bulk-mark-processed" ${selectedIds.size ? '' : 'disabled'} class="px-3 py-1.5 rounded-lg text-sm bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-40 disabled:cursor-not-allowed"><i class="ri-check-double-line"></i> تحديد المحدد كمعالج</button>
                    <button data-action="bulk-mark-pending" ${selectedIds.size ? '' : 'disabled'} class="px-3 py-1.5 rounded-lg text-sm bg-amber-100 text-amber-700 hover:bg-amber-200 disabled:opacity-40 disabled:cursor-not-allowed"><i class="ri-arrow-go-back-line"></i> إرجاع المحدد للمعلّق</button>
                    <button data-action="bulk-clear-selection" ${selectedIds.size ? '' : 'disabled'} class="px-3 py-1.5 rounded-lg text-sm bg-gray-100 text-gray-600 hover:bg-gray-200 disabled:opacity-40 disabled:cursor-not-allowed">إلغاء التحديد</button>
                </div>
            </div>
            <div class="overflow-x-auto">
                <table class="w-full text-sm border">
                    <thead class="bg-gray-100"><tr>
                        <th class="p-2 border"><input type="checkbox" id="decreeRenewalTrackerSelectAll" ${allSelected ? 'checked' : ''}></th>
                        <th class="p-2 border">التاريخ</th><th class="p-2 border">المريض</th><th class="p-2 border">الرقم القومي</th>
                        <th class="p-2 border">رقم الملف</th><th class="p-2 border">القسم</th>
                        <th class="p-2 border">نوع السرطان</th><th class="p-2 border">الفئة</th><th class="p-2 border">اسم القرار / الخطة</th>
                        <th class="p-2 border">نص MDT</th><th class="p-2 border">نص التقرير الطبي</th>
                        <th class="p-2 border">طلب القرار (SMC)</th>
                        <th class="p-2 border">رقم القرار</th><th class="p-2 border">الحالة</th><th class="p-2 border">تاريخ المعالجة</th><th class="p-2 border">الإجراء</th>
                    </tr></thead>
                    <tbody>${data.map(r => {
                        const processed = r.decree_renewal_processed === true;
                        const dept = departments.find(d => Number(d.id) === Number(r.department_id))?.name_ar || '-';
                        const id = Number(r.id);
                        return `<tr class="border-b hover:bg-gray-50">
                            <td class="p-2 border text-center"><input type="checkbox" data-row-id="${id}" ${selectedIds.has(id) ? 'checked' : ''}></td>
                            <td class="p-2 border whitespace-nowrap">${escapeHtml(formatDate(r.revenue_date))}</td>
                            <td class="p-2 border">${escapeHtml(r.patients?.name || '-')}</td>
                            <td class="p-2 border font-mono">${escapeHtml(r.patients?.national_id || '-')}</td>
                            <td class="p-2 border font-mono">${escapeHtml(r.patients?.patient_file_number || '-')}</td>
                            <td class="p-2 border">${escapeHtml(dept)}</td>
                            <td class="p-2 border">${r._cancerLabel
                                ? `<div>${escapeHtml(r._cancerGroup)}</div><div class="text-xs text-gray-400 font-mono">${escapeHtml(r._cancerLabel)}</div>`
                                : (r._cancerGroup ? `<span title="لا يوجد اسم تقديم مطابق لهذا النوع في السكربت" class="text-amber-700">${escapeHtml(r._cancerGroup)} ⚠</span>` : '<span class="text-gray-400">-</span>')}</td>
                            <td class="p-2 border whitespace-nowrap">${r._plan ? `${escapeHtml(r._categoryAr)} <span class="text-xs text-gray-400">(${escapeHtml(r._category || 'فارغ')})</span>` : '<span class="text-gray-400">-</span>'}</td>
                            <td class="p-2 border font-semibold">${escapeHtml(r._plan?.reception_display_name || r.decree_renewal_name || '-')}</td>
                            <td class="p-2 border max-w-[220px] truncate" title="${escapeHtml(r._mdt)}">${r._mdt ? escapeHtml(r._mdt) : (r._plan ? '<span class="text-amber-700">✗ ناقص</span>' : '<span class="text-gray-400">-</span>')}</td>
                            <td class="p-2 border max-w-[220px] truncate" title="${escapeHtml(r._report)}">${r._report ? escapeHtml(r._report) : '<span class="text-gray-400">-</span>'}</td>
                            <td class="p-2 border whitespace-nowrap">${r._case
                                ? `<span class="px-2 py-1 rounded-full text-xs bg-sky-100 text-sky-700">#${escapeHtml(r._case.id)} · ${escapeHtml(CASE_STATUS_LABELS[r._case.case_status] || r._case.case_status || '-')}</span>`
                                : '<span class="text-xs text-gray-400">بدون طلب</span>'}</td>
                            <td class="p-2 border font-mono">${escapeHtml(r.decree_number || '-')}</td>
                            <td class="p-2 border"><span class="px-2 py-1 rounded-full text-xs ${processed ? 'bg-emerald-100 text-emerald-700' : 'bg-rose-100 text-rose-700'}">${processed ? 'تمت المعالجة' : 'لم تتم المعالجة'}</span></td>
                            <td class="p-2 border whitespace-nowrap">${escapeHtml(formatDate(r.decree_renewal_processed_at))}</td>
                            <td class="p-2 border whitespace-nowrap">
                                <button onclick="window.toggleDecreeRenewalPatientProcessed(${id}, ${processed ? 'false' : 'true'})" class="px-2 py-1 rounded ${processed ? 'bg-amber-100 text-amber-700' : 'bg-emerald-100 text-emerald-700'}">
                                    <i class="ri-${processed ? 'arrow-go-back' : 'check'}-line"></i> ${processed ? 'إرجاع للمعلّق' : 'تحديد كمعالج'}
                                </button>
                            </td>
                        </tr>`;
                    }).join('')}</tbody>
                </table>
            </div>`;
    }

    async function toggleProcessed(id, processed) {
        try {
            await requireAdmin();
            const processedAt = processed ? new Date().toISOString() : null;
            await axios.patch(`${SUPABASE_URL}/rest/v1/revenue_entries?id=eq.${encodeURIComponent(id)}`, {
                decree_renewal_processed: Boolean(processed),
                decree_renewal_processed_at: processedAt,
            }, { headers: headers() });
            const row = rows.find(r => Number(r.id) === Number(id));
            if (row) { row.decree_renewal_processed = Boolean(processed); row.decree_renewal_processed_at = processedAt; }
            renderResults();
            showToast(processed ? 'تم تحديد طلب التجديد كمعالج' : 'تم إرجاع طلب التجديد إلى قائمة المعلّق', 'success');
        } catch (error) {
            console.error('Decree-renewal tracker update error:', error);
            showToast(error.message, 'error');
        }
    }

    // Bulk version of toggleProcessed() — applies to every currently
    // selected row in one request instead of one click per row. Only
    // touches decree_renewal_processed / decree_renewal_processed_at;
    // no other field is required or written.
    async function bulkSetProcessed(processed) {
        if (!selectedIds.size) return;
        try {
            await requireAdmin();
            const ids = [...selectedIds];
            const processedAt = processed ? new Date().toISOString() : null;
            await axios.patch(
                `${SUPABASE_URL}/rest/v1/revenue_entries?id=in.(${ids.join(',')})`,
                { decree_renewal_processed: Boolean(processed), decree_renewal_processed_at: processedAt },
                { headers: headers() }
            );
            const idSet = new Set(ids);
            rows.forEach(r => {
                if (idSet.has(Number(r.id))) {
                    r.decree_renewal_processed = Boolean(processed);
                    r.decree_renewal_processed_at = processedAt;
                }
            });
            showToast(processed ? `تم تحديد ${ids.length} طلب كمعالج` : `تم إرجاع ${ids.length} طلب إلى المعلّق`, 'success');
            renderResults();
        } catch (error) {
            console.error('Decree-renewal tracker bulk update error:', error);
            showToast(error.message, 'error');
        }
    }

    function exportExcel() {
        // If some rows are ticked, export just those (the "markdown many
        // or all of them" request) — otherwise fall back to everything
        // currently visible under the active search/filter, same as before.
        const base = visibleRows();
        const data = selectedIds.size ? base.filter(r => selectedIds.has(Number(r.id))) : base;
        if (!data.length) { showToast('لا توجد بيانات لتصديرها', 'error'); return; }
        if (!window.XLSX) { showToast('مكتبة Excel غير متاحة', 'error'); return; }
        const exportRows = data.map(r => {
            const processedParts = splitDateTimeParts(r.decree_renewal_processed_at);
            return {
                'تاريخ تقديم الخدمة': formatDateOnlyForExport(r.revenue_date) || '-',
                'اسم المريض': r.patients?.name || '-',
                'الرقم القومي': r.patients?.national_id || '-',
                'رقم الملف': r.patients?.patient_file_number || '-',
                'القسم الرئيسي': departments.find(d => Number(d.id) === Number(r.department_id))?.name_ar || '-',
                'نوع السرطان': r._cancerGroup || '-',
                'نوع السرطان (اسم التقديم)': r._cancerLabel || '-',
                'الفئة': r._plan ? r._categoryAr : '-',
                'فئة التقديم (Surgery/Scan/فارغ)': r._plan ? r._category : '',
                'اسم القرار المطلوب تجديده': r._plan?.reception_display_name || r.decree_renewal_name || '-',
                'نص خطة MDT': r._mdt || '',
                'نص التقرير الطبي': r._report || '',
                'رقم طلب القرار': r._case ? r._case.id : '',
                'حالة طلب القرار': r._case ? (CASE_STATUS_LABELS[r._case.case_status] || r._case.case_status || '') : 'بدون طلب',
                'رقم القرار': r.decree_number || '-',
                'الحالة': r.decree_renewal_processed === true ? 'تمت المعالجة' : 'لم تتم المعالجة',
                'تاريخ المعالجة': processedParts.date,
                'وقت المعالجة': processedParts.time,
                'تم الإدخال بواسطة': r.created_by_name || '-',
                'ملاحظات': r.notes || '-',
            };
        });
        const ws = XLSX.utils.json_to_sheet(exportRows);
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, 'طلبات تجديد القرارات');
        const start = document.getElementById('decreeRenewalTrackerStart')?.value || todayIso();
        const end = document.getElementById('decreeRenewalTrackerEnd')?.value || todayIso();
        XLSX.writeFile(wb, `decree_renewal_patients_${start}_${end}.xlsx`);
        showToast('تم تصدير بيانات طلبات التجديد بنجاح', 'success');
    }

    // The lean, submission-only sheet — the SAME 5 columns, in the SAME order,
    // with NO header row, that decree-request-entry.js exportSubmissionOnly()
    // writes and the submission script reads:
    //   A national ID | B medical-report text (falls back to plan name)
    //   C English cancer-type label | D Surgery / Scan / blank | E MDT text
    // Rows the script would fail are skipped with a count instead of being
    // exported with blank/wrong data. Rows that already have a real decree
    // request case (visible in SMC submissions) can be excluded so the same
    // request is not submitted twice.
    function exportSubmissionFile() {
        const base = visibleRows();
        let data = selectedIds.size ? base.filter(r => selectedIds.has(Number(r.id))) : base;
        if (!data.length) { showToast('لا توجد بيانات لتصديرها', 'error'); return; }
        if (!window.XLSX) { showToast('مكتبة Excel غير متاحة', 'error'); return; }
        const withCase = data.filter(r => r.decree_request_case_id);
        let excludedWithCase = 0;
        if (withCase.length) {
            const exclude = window.confirm(
                `${withCase.length} من ${data.length} طلب لديه طلب قرار قائم بالفعل في وحدة الإرسال إلى SMC.\n` +
                `تصديرها هنا ثم إرسالها يدوياً سيُنشئ طلباً مكرراً لنفس المريض والخطة.\n\n` +
                `موافق = استبعادها من الملف (موصى به)\nإلغاء = تضمينها`);
            if (exclude) { data = data.filter(r => !r.decree_request_case_id); excludedWithCase = withCase.length; }
        }
        const skipped = { noPlan: 0, noId: 0, noMdt: 0, noCancer: 0 };
        const out = [];
        data.forEach(r => {
            if (!r._plan) { skipped.noPlan++; return; }
            if (!r.patients?.national_id) { skipped.noId++; return; }
            if (!r._mdt) { skipped.noMdt++; return; }
            if (!r._cancerLabel) { skipped.noCancer++; return; }
            out.push([r.patients.national_id, r._report, r._cancerLabel, r._category, r._mdt]);
        });
        if (!out.length) { showToast('لا توجد طلبات صالحة للتصدير ضمن الفلتر الحالي', 'error'); return; }
        // aoa_to_sheet (not json_to_sheet): json_to_sheet writes a header row,
        // which the script would process as a patient.
        const ws = XLSX.utils.aoa_to_sheet(out);
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, 'Submission');
        XLSX.writeFile(wb, `decree_submission_from_revenue_${todayIso()}.xlsx`);
        const skippedTotal = skipped.noPlan + skipped.noId + skipped.noMdt + skipped.noCancer;
        showToast(
            `تم تصدير ${out.length} طلب (بدون صف عناوين)` +
            (excludedWithCase ? ` — استُبعد ${excludedWithCase} لديه طلب قائم` : '') +
            (skippedTotal ? ` — تم تخطي ${skippedTotal} (${skipped.noPlan} بدون خطة، ${skipped.noId} بدون رقم قومي، ${skipped.noMdt} بدون نص MDT، ${skipped.noCancer} نوع سرطان غير مطابق)` : ''),
            skippedTotal ? 'info' : 'success');
    }

    window.loadDecreeRenewalPatientTracker = async function () {
        const section = renderShell();
        if (section) section.classList.remove('hidden');
        await requireAdmin();
        await loadDepartments();
        await loadData();
    };
    window.toggleDecreeRenewalPatientProcessed = toggleProcessed;

    console.log('✅ Patient decree-renewal tracker module loaded (admin only)');
})();
