/**
 * decree-request-entry.js
 *
 * Fast decree-request registration module for the existing vanilla JS/Supabase app.
 * Requires: axios, XLSX, shared-utils.js, and the SQL schema in
 * decree_request_schema_and_seed.sql.
 *
 * The browser never writes directly to the request tables. It calls the
 * SECURITY DEFINER RPC create_decree_request_case(), which validates the patient,
 * catalog plan, review requirement, and active duplicate rule atomically.
 */
(function (global) {
    'use strict';

    const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';
    const SECTION_ID = 'decreeRequestEntrySection';
    const READY_FLAG = 'decreeRequestEntryReady';
    const ALLOWED_ROLES = ['admin', 'manager', 'staff', 'rcm_authorizer'];
    // Deletion is destructive, so the button itself is only shown to these
    // roles. This is a UI convenience, not the real security boundary — the
    // delete_decree_request_case RPC must re-check the role itself (same
    // pattern as create_decree_request_case) since a hidden button never
    // stops a direct API call.
    const DELETE_ALLOWED_ROLES = ['admin', 'manager'];
    const CATALOG_LIMIT = 1000;
    const CASE_LIMIT = 500;
    const SEARCH_DEBOUNCE_MS = 220;

    const TUMOR_TYPES = [
        ['BREAST_CANCER', 'سرطان الثدي'],
        ['BLOOD_RELATED_TUMORS', 'أورام الدم'],
        ['COLORECTAL_CANCER', 'سرطان القولون والمستقيم'],
        ['LUNG_CANCER', 'سرطان الرئة'],
        ['PROSTATE_CANCER', 'سرطان البروستاتا'],
        ['LYMPHOMA', 'سرطان الغدد الليمفاوية'],
        ['LIVER_CANCER', 'سرطان الكبد'],
        ['BLADDER_CANCER', 'سرطان المثانة'],
        ['BRAIN_CNS', 'أورام المخ والجهاز العصبي المركزي'],
        ['GYNECOLOGICAL_CANCER', 'أورام النساء'],
        ['BONE_SOFT_TISSUE', 'أورام العظام والأنسجة الرخوة'],
        ['OTHER_ONCOLOGY', 'ورم أخر بالأورام'],
        ['OTHER_CUSTOM', 'أخرى / مخصص'],
    ];

    const TUMOR_TYPE_LABELS = new Map(TUMOR_TYPES);

    let initialized = false;
    let catalog = [];
    let aliases = [];
    let selectedPatient = null;
    let selectedPlan = null;
    let selectedCustomPlan = null;
    let caseRows = [];
    let editingAttempt = null;
    let editingCase = null;
    let editingCasePlan = null;
    let canDeleteCases = false;
    let currentPatientSearchToken = 0;
    let patientSearchTimer = null;
    let submitting = false;

    global[READY_FLAG] = true;

    function getHeaders() {
        return global.getHeaders ? global.getHeaders() : {};
    }

    function toast(message, type = 'info') {
        if (typeof global.showToast === 'function') global.showToast(message, type);
        else console[type === 'error' ? 'error' : 'log'](message);
    }

    function escapeHtml(value) {
        return String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;');
    }

    function asArray(value) {
        if (Array.isArray(value)) return value.filter(Boolean).map(String);
        if (value === null || value === undefined || value === '') return [];
        const s = String(value).trim();
        if (s.startsWith('{') && s.endsWith('}')) {
            return s.slice(1, -1).split(',').map(x => x.replace(/^"|"$/g, '').trim()).filter(Boolean);
        }
        return s.split('|').map(x => x.trim()).filter(Boolean);
    }

    function formatMoney(value) {
        if (value === null || value === undefined || value === '') return '-';
        const n = Number(value);
        return Number.isFinite(n) ? n.toLocaleString('en-US', { maximumFractionDigits: 2 }) : escapeHtml(value);
    }

    function formatDateTime(value) {
        if (!value) return '-';
        const d = new Date(value);
        return Number.isNaN(d.getTime()) ? String(value) : d.toLocaleString('en-GB');
    }

    function getSection() {
        return document.getElementById(SECTION_ID);
    }

    function ensureSection() {
        const existing = getSection();
        if (existing) return existing;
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
            <style>
                #${SECTION_ID} .dre-card { background:#fff; border-radius:1rem; box-shadow:0 1px 4px rgba(15,23,42,.10); }
                #${SECTION_ID} .dre-label { display:block; font-size:.82rem; font-weight:700; color:#334155; margin-bottom:.35rem; }
                #${SECTION_ID} .dre-input { width:100%; padding:.65rem .75rem; border:1px solid #cbd5e1; border-radius:.65rem; outline:none; background:#fff; }
                #${SECTION_ID} .dre-input:focus { border-color:#6366f1; box-shadow:0 0 0 3px rgba(99,102,241,.12); }
                #${SECTION_ID} .dre-dropdown { position:absolute; inset-inline:0; top:calc(100% + .25rem); z-index:70; max-height:260px; overflow:auto; background:#fff; border:1px solid #cbd5e1; border-radius:.65rem; box-shadow:0 12px 24px rgba(15,23,42,.14); }
                #${SECTION_ID} .dre-result { padding:.65rem .75rem; cursor:pointer; border-bottom:1px solid #f1f5f9; }
                #${SECTION_ID} .dre-result:hover { background:#eef2ff; }
                #${SECTION_ID} .dre-plan-chip { position:relative; border:1px solid #c7d2fe; background:#eef2ff; color:#3730a3; border-radius:.65rem; padding:.45rem .65rem; cursor:pointer; text-align:right; }
                #${SECTION_ID} .dre-plan-chip:hover { background:#e0e7ff; }
                #${SECTION_ID} .dre-plan-usage { position:absolute; top:-8px; right:-8px; background:#4f46e5; color:#fff; font-size:.65rem; font-weight:700; border-radius:999px; min-width:20px; height:20px; display:flex; align-items:center; justify-content:center; padding:0 5px; box-shadow:0 1px 3px rgba(0,0,0,.25); }
                #${SECTION_ID} .dre-plan-usage.dre-plan-new { background:#94a3b8; }
                #${SECTION_ID} .dre-selected { border:2px solid #4f46e5; background:#eef2ff; }
                #${SECTION_ID} .dre-muted { color:#64748b; font-size:.76rem; }
                #${SECTION_ID} .dre-table th, #${SECTION_ID} .dre-table td { padding:.55rem; border:1px solid #e2e8f0; vertical-align:top; }
                #${SECTION_ID} .dre-table th { background:#f8fafc; white-space:nowrap; }
                #${SECTION_ID} .dre-status { display:inline-block; border-radius:999px; padding:.2rem .55rem; font-size:.72rem; font-weight:700; }
                #${SECTION_ID} .dre-status-ready { background:#dbeafe; color:#1d4ed8; }
                #${SECTION_ID} .dre-status-open { background:#fef3c7; color:#92400e; }
                #${SECTION_ID} .dre-status-final { background:#dcfce7; color:#166534; }
                #${SECTION_ID} .dre-status-closed { background:#e2e8f0; color:#475569; }
            </style>
            <div dir="rtl" class="space-y-6">
                <div class="dre-card p-6 border-r-4 border-indigo-600">
                    <div class="flex flex-wrap items-center justify-between gap-3">
                        <div>
                            <h2 class="text-2xl font-bold text-slate-800">تسجيل طلب قرار علاجي</h2>
                            <p class="text-sm text-slate-500 mt-1">اختيار المريض والخطة الموحدة ثم إنشاء طلب واحد قابل للتتبع والتصدير.</p>
                        </div>
                        <div class="flex gap-2">
                            <button id="dreRefreshBtn" class="px-4 py-2 rounded-lg bg-indigo-600 text-white hover:bg-indigo-700"><i class="ri-refresh-line"></i> تحديث</button>
                            <button id="dreClearBtn" class="px-4 py-2 rounded-lg bg-slate-200 text-slate-700 hover:bg-slate-300"><i class="ri-eraser-line"></i> مسح</button>
                        </div>
                    </div>
                    <div id="dreAccessNotice" class="hidden mt-4 p-3 rounded-lg bg-rose-50 text-rose-700 border border-rose-200"></div>
                </div>

                <div class="grid grid-cols-1 xl:grid-cols-2 gap-6">
                    <div class="dre-card p-5">
                        <div class="flex items-center justify-between mb-3">
                            <h3 class="font-bold text-slate-700">1. اختيار المريض</h3>
                            <span class="dre-muted">يُحفظ رقم المريض الداخلي فقط</span>
                        </div>
                        <div class="relative">
                            <label class="dre-label" for="drePatientSearch">بحث بالرقم القومي أو الاسم أو رقم الملف *</label>
                            <input id="drePatientSearch" class="dre-input" autocomplete="off" placeholder="اكتب حرفين على الأقل...">
                            <div id="drePatientDropdown" class="dre-dropdown hidden"></div>
                        </div>
                        <div id="dreSelectedPatient" class="mt-3"></div>
                        <div id="dreNewPatientPanel" class="hidden mt-4 p-4 rounded-lg bg-sky-50 border border-sky-200">
                            <h4 class="font-bold text-sky-800 mb-2">إضافة مريض جديد</h4>
                            <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
                                <div><label class="dre-label" for="dreNewPatientNationalId">الرقم القومي 14 رقم *</label><input id="dreNewPatientNationalId" class="dre-input" inputmode="numeric" maxlength="14"></div>
                                <div><label class="dre-label" for="dreNewPatientName">اسم المريض *</label><input id="dreNewPatientName" class="dre-input"></div>
                            </div>
                            <div class="flex gap-2 mt-3">
                                <button data-action="create-patient" class="px-4 py-2 rounded-lg bg-sky-600 text-white hover:bg-sky-700">حفظ واختيار المريض</button>
                                <button data-action="cancel-new-patient" class="px-4 py-2 rounded-lg bg-white border text-slate-600 hover:bg-slate-50">إلغاء</button>
                            </div>
                        </div>
                    </div>

                    <div class="dre-card p-5">
                        <div class="flex items-center justify-between mb-3">
                            <h3 class="font-bold text-slate-700">2. نوع الورم</h3>
                            <span class="dre-muted">يُستخدم للتقارير والسياق</span>
                        </div>
                        <label class="dre-label" for="dreTumorType">اختر نوع الورم *</label>
                        <select id="dreTumorType" class="dre-input">
                            <option value="">اختر نوع الورم</option>
                            ${TUMOR_TYPES.map(([value, label]) => `<option value="${value}">${label}</option>`).join('')}
                        </select>
                        <div id="dreCustomTumorBox" class="hidden mt-3">
                            <label class="dre-label" for="dreCustomTumor">اكتب نوع الورم *</label>
                            <input id="dreCustomTumor" class="dre-input" placeholder="النوع غير الموجود بالقائمة">
                        </div>
                    </div>
                </div>

                <div class="dre-card p-5">
                    <div class="flex flex-wrap items-center justify-between gap-3 mb-3">
                        <div>
                            <h3 class="font-bold text-slate-700">3. اختيار الخطة العلاجية الموحدة</h3>
                            <p class="dre-muted mt-1">الأسماء المختصرة للعرض، مع حفظ الاسم الرسمي والكود والقيمة خلفياً.</p>
                        </div>
                        <div class="w-full md:w-96 relative">
                            <label class="dre-label" for="drePlanSearch">بحث في الخطط والاختصارات المعتمدة *</label>
                            <input id="drePlanSearch" class="dre-input" autocomplete="off" placeholder="ابحث باسم الخطة...">
                            <div id="drePlanDropdown" class="dre-dropdown hidden"></div>
                        </div>
                    </div>
                    <div class="flex items-center gap-2 mb-2">
                        <span class="text-xs font-bold text-slate-500">الأكثر استخدامًا</span>
                        <span class="dre-muted">— تُرتّب تلقائيًا حسب طلباتكم الفعلية وتتحدّث بعد كل طلب جديد</span>
                    </div>
                    <div id="drePopularPlans" class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 mb-4"></div>
                    <div id="dreSelectedPlan" class="p-4 rounded-xl border border-dashed border-slate-300 text-slate-400 text-center">لم يتم اختيار خطة بعد</div>
                    <div id="dreCustomPlanPanel" class="hidden mt-4 p-4 rounded-xl bg-amber-50 border border-amber-200">
                        <div class="flex items-center justify-between gap-3 mb-3"><div><h4 class="font-bold text-amber-900">إضافة خطة مخصصة غير موجودة بالقائمة</h4><p class="dre-muted">ستُحفظ كمراجعة يدوية، ويمكن ترك كود الموقع فارغاً إذا لم يكن معروفاً بعد.</p></div><button data-action="cancel-custom-plan" class="text-amber-700 hover:text-rose-600"><i class="ri-close-line text-xl"></i></button></div>
                        <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
                            <div><label class="dre-label" for="dreCustomPlanName">اسم الخطة الذي سيظهر للمستخدم *</label><input id="dreCustomPlanName" class="dre-input" maxlength="250" placeholder="اكتب اسم الخطة المحدد"></div>
                            <div><label class="dre-label" for="dreCustomWebsitePlanName">الاسم المطلوب في الموقع</label><input id="dreCustomWebsitePlanName" class="dre-input" maxlength="300" placeholder="إن كان مختلفاً عن الاسم المختصر"></div>
                            <div><label class="dre-label" for="dreCustomWebsiteCode">كود الموقع إن كان معروفاً</label><input id="dreCustomWebsiteCode" class="dre-input" inputmode="numeric" maxlength="30" placeholder="اختياري — مراجعة مطلوبة إن تُرك فارغاً"></div>
                            <div><label class="dre-label" for="dreCustomValue">القيمة الحالية إن كانت معروفة</label><input id="dreCustomValue" class="dre-input" type="number" min="0" step="0.01" placeholder="اختياري"></div>
                        </div>
                        <div class="mt-3"><label class="dre-label" for="dreCustomCycleCategory">نوع الدورة</label><select id="dreCustomCycleCategory" class="dre-input"><option value="NON_CYCLE">خطة غير دورية</option><option value="CYCLE_1_REFERENCE">مرجع الدورة الأولى</option><option value="MAINTENANCE_GENERAL">جرعات المتابعة العامة</option></select></div>
                        <div class="flex gap-2 mt-3"><button data-action="save-custom-plan" class="px-4 py-2 rounded-lg bg-amber-600 text-white hover:bg-amber-700">اعتماد الخطة المخصصة لهذه الحالة</button><button data-action="cancel-custom-plan" class="px-4 py-2 rounded-lg bg-white border text-slate-600">إلغاء</button></div>
                    </div>
                </div>

                <div class="dre-card p-5">
                    <div class="flex items-center justify-between mb-3">
                        <h3 class="font-bold text-slate-700">4. ملاحظات</h3>
                        <span class="dre-muted">اختياري</span>
                    </div>
                    <textarea id="dreNotes" class="dre-input" rows="2" placeholder="ملاحظات تشغيلية، سبب التجديد، أو معلومات يحتاجها المراجع..."></textarea>
                </div>

                <div class="dre-card p-5">
                    <div class="flex items-center justify-between gap-3 mb-3">
                        <div>
                            <h3 class="font-bold text-slate-700">5. تأكيد وإنشاء الطلب</h3>
                            <p class="dre-muted">سيتم منع الطلب المكرر المفتوح لنفس المريض والخطة وحالة الدورة.</p>
                        </div>
                        <button id="dreSubmitBtn" class="px-6 py-3 rounded-lg bg-emerald-600 text-white font-bold hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed"><i class="ri-send-plane-line"></i> إنشاء الطلب</button>
                    </div>
                    <div id="dreSubmitMessage" class="hidden p-3 rounded-lg"></div>
                </div>

                <div class="dre-card p-5">
                    <div class="flex flex-wrap items-end justify-between gap-3 mb-4">
                        <div>
                            <h3 class="font-bold text-slate-700">الطلبات المسجلة حديثاً</h3>
                            <p class="dre-muted">للتأكد من رقم الحالة والطلب قبل التصدير.</p>
                        </div>
                        <div class="flex flex-wrap gap-2 items-end">
                            <div><label class="dre-label" for="dreCaseStatus">الحالة</label><select id="dreCaseStatus" class="dre-input"><option value="all">الكل</option><option value="READY_TO_SUBMIT">جاهز للتقديم</option><option value="PENDING">معلق</option><option value="ADMIN_LETTER">خطاب إداري</option><option value="FINAL_APPROVED">مقبول نهائي</option><option value="FINAL_DECLINED">مرفوض نهائي</option><option value="CLOSED">مغلق</option></select></div>
                            <div><label class="dre-label" for="dreCaseSearch">بحث</label><input id="dreCaseSearch" class="dre-input" placeholder="المريض أو الخطة أو الرقم"></div>
                            <button id="dreExportBtn" class="px-4 py-2 rounded-lg bg-emerald-600 text-white hover:bg-emerald-700"><i class="ri-file-excel-2-line"></i> تصدير Excel</button>
                        </div>
                    </div>
                    <div id="dreCasesResults" class="overflow-x-auto"></div>
                    <div id="dreCaseUpdatePanel" class="hidden mt-5 p-4 rounded-xl bg-amber-50 border border-amber-200">
                        <div class="flex items-center justify-between gap-3 mb-3"><h4 class="font-bold text-amber-900">تحديث حالة محاولة التقديم</h4><button data-action="cancel-case-update" class="text-amber-700 hover:text-rose-600"><i class="ri-close-line text-xl"></i></button></div>
                        <input type="hidden" id="dreUpdateAttemptId">
                        <div class="grid grid-cols-1 md:grid-cols-3 gap-3">
                            <div><label class="dre-label">رقم الحالة</label><input id="dreUpdateCaseId" class="dre-input bg-white" readonly></div>
                            <div><label class="dre-label" for="dreUpdateWebsiteRequestId">رقم طلب الموقع</label><input id="dreUpdateWebsiteRequestId" class="dre-input" placeholder="بعد التقديم على الموقع"></div>
                            <div><label class="dre-label" for="dreUpdateStatus">حالة المحاولة</label><select id="dreUpdateStatus" class="dre-input"><option value="READY_TO_SUBMIT">جاهز للتقديم</option><option value="SUBMITTED">تم التقديم</option><option value="PENDING">معلق</option><option value="ADMIN_LETTER">خطاب إداري</option><option value="RESUBMISSION">إعادة تقديم</option><option value="FINAL_APPROVED">مقبول نهائي</option><option value="FINAL_DECLINED">مرفوض نهائي</option><option value="CANCELLED">ملغى</option></select></div>
                        </div>
                        <div class="mt-3"><label class="dre-label" for="dreUpdateResponseText">نص الرد أو الخطاب الإداري</label><textarea id="dreUpdateResponseText" class="dre-input" rows="3" placeholder="الصق نص رد الموقع هنا عند الحاجة..."></textarea></div>
                        <div class="flex gap-2 mt-3"><button id="dreSaveCaseUpdateBtn" class="px-4 py-2 rounded-lg bg-amber-600 text-white hover:bg-amber-700">حفظ التحديث</button><button data-action="cancel-case-update" class="px-4 py-2 rounded-lg bg-white border text-slate-600">إلغاء</button></div>
                    </div>
                    <div id="dreCaseEditPanel" class="hidden mt-5 p-4 rounded-xl bg-indigo-50 border border-indigo-200">
                        <div class="flex items-center justify-between gap-3 mb-3"><h4 class="font-bold text-indigo-900">تعديل بيانات الطلب</h4><button data-action="cancel-case-edit" class="text-indigo-700 hover:text-rose-600"><i class="ri-close-line text-xl"></i></button></div>
                        <input type="hidden" id="dreEditCaseId">
                        <input type="hidden" id="dreEditPlanId">
                        <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
                            <div><label class="dre-label">رقم الحالة</label><input id="dreEditCaseIdDisplay" class="dre-input bg-white" readonly></div>
                            <div><label class="dre-label">المريض</label><input id="dreEditPatientDisplay" class="dre-input bg-white" readonly></div>
                        </div>
                        <div class="mt-3 relative">
                            <label class="dre-label" for="dreEditPlanSearch">الخطة العلاجية *</label>
                            <input id="dreEditPlanSearch" class="dre-input" autocomplete="off" placeholder="ابحث لتغيير الخطة، أو اتركها كما هي...">
                            <div id="dreEditPlanDropdown" class="dre-dropdown hidden"></div>
                            <p id="dreEditPlanWarning" class="hidden mt-2 text-xs text-rose-600">تنبيه: هذه الخطة المسجلة حالياً غير موجودة ضمن القائمة المعتمدة النشطة — ابحث واختر خطة بديلة.</p>
                        </div>
                        <div class="grid grid-cols-1 md:grid-cols-2 gap-3 mt-3">
                            <div>
                                <label class="dre-label" for="dreEditTumorType">نوع الورم *</label>
                                <select id="dreEditTumorType" class="dre-input">
                                    <option value="">اختر نوع الورم</option>
                                    ${TUMOR_TYPES.map(([value, label]) => `<option value="${value}">${label}</option>`).join('')}
                                </select>
                            </div>
                            <div><label class="dre-label" for="dreEditDiagnosisCode">كود التشخيص</label><input id="dreEditDiagnosisCode" class="dre-input" placeholder="اتركه فارغاً إذا لم يكن مطلوباً"></div>
                        </div>
                        <div id="dreEditCustomTumorBox" class="hidden mt-3"><label class="dre-label" for="dreEditCustomTumor">اكتب نوع الورم *</label><input id="dreEditCustomTumor" class="dre-input" placeholder="النوع غير الموجود بالقائمة"></div>
                        <div class="mt-3"><label class="dre-label" for="dreEditNotes">ملاحظات</label><textarea id="dreEditNotes" class="dre-input" rows="3"></textarea></div>
                        <p class="dre-muted mt-2">لتغيير المريض نفسه، يُفضّل حذف هذا الطلب وإنشاء طلب جديد بدلاً من التعديل، حفاظاً على سجل الطلبات المكررة. تغيير الخطة العلاجية هنا متاح ومسموح.</p>
                        <div class="flex gap-2 mt-3"><button id="dreSaveCaseEditBtn" class="px-4 py-2 rounded-lg bg-indigo-600 text-white hover:bg-indigo-700">حفظ التعديل</button><button data-action="cancel-case-edit" class="px-4 py-2 rounded-lg bg-white border text-slate-600">إلغاء</button></div>
                    </div>
                </div>
            </div>`;

        wireEvents(section);
        return section;
    }

    function wireEvents(section) {
        const patientInput = section.querySelector('#drePatientSearch');
        const planInput = section.querySelector('#drePlanSearch');
        const tumorSelect = section.querySelector('#dreTumorType');
        const caseSearch = section.querySelector('#dreCaseSearch');
        const status = section.querySelector('#dreCaseStatus');

        patientInput.addEventListener('input', () => {
            clearTimeout(patientSearchTimer);
            patientSearchTimer = setTimeout(searchPatientsUI, SEARCH_DEBOUNCE_MS);
        });
        patientInput.addEventListener('focus', searchPatientsUI);
        planInput.addEventListener('input', filterPlansUI);
        planInput.addEventListener('focus', filterPlansUI);
        tumorSelect.addEventListener('change', toggleCustomTumor);
        caseSearch.addEventListener('input', renderCases);
        status.addEventListener('change', renderCases);
        section.querySelector('#dreSubmitBtn').addEventListener('click', submitCase);
        section.querySelector('#dreClearBtn').addEventListener('click', clearForm);
        section.querySelector('#dreRefreshBtn').addEventListener('click', refreshAll);
        section.querySelector('#dreExportBtn').addEventListener('click', exportCases);
        section.querySelector('#dreSaveCaseUpdateBtn').addEventListener('click', saveCaseUpdate);
        section.querySelector('#dreSaveCaseEditBtn').addEventListener('click', saveCaseEdit);
        section.querySelector('#dreEditTumorType').addEventListener('change', toggleEditCustomTumor);
        section.querySelector('#dreEditPlanSearch').addEventListener('input', filterEditPlansUI);
        section.querySelector('#dreEditPlanSearch').addEventListener('focus', filterEditPlansUI);
        section.addEventListener('click', handleClick);
    }

    async function getRoleName() {
        try {
            if (typeof global.getSharedRole === 'function') {
                const r = await global.getSharedRole();
                return typeof r === 'string' ? r : r?.role || '';
            }
        } catch (_) {}
        return global.currentUserRole || localStorage.getItem('_cachedUserRole') || '';
    }

    async function requireAllowedRole() {
        const role = await getRoleName();
        if (!ALLOWED_ROLES.includes(role)) {
            const notice = getSection()?.querySelector('#dreAccessNotice');
            if (notice) {
                notice.textContent = 'هذه الوحدة متاحة لمستخدمي RCM المخولين فقط.';
                notice.classList.remove('hidden');
            }
            throw new Error('غير مصرح باستخدام وحدة تسجيل طلبات القرارات');
        }
        canDeleteCases = DELETE_ALLOWED_ROLES.includes(role);
        return role;
    }

    function handleClick(event) {
        const patient = event.target.closest('[data-patient-id]');
        if (patient) {
            const id = Number(patient.dataset.patientId);
            const found = patient._patientObject || null;
            if (found) selectPatient(found);
            else selectPatient({ id, name: patient.dataset.name, national_id: patient.dataset.nationalId, patient_file_number: patient.dataset.fileNumber });
            return;
        }
        const plan = event.target.closest('[data-plan-id]');
        if (plan) {
            const found = catalog.find(x => Number(x.id) === Number(plan.dataset.planId));
            if (found) selectPlan(found);
            return;
        }
        const editPlan = event.target.closest('[data-edit-plan-id]');
        if (editPlan) {
            const found = catalog.find(x => Number(x.id) === Number(editPlan.dataset.editPlanId));
            if (found) selectEditPlan(found);
            return;
        }
        const action = event.target.closest('[data-action]')?.dataset.action;
        if (action === 'show-new-patient') showNewPatientPanel();
        if (action === 'cancel-new-patient') hideNewPatientPanel();
        if (action === 'create-patient') createPatient();
    }

    async function loadCatalog() {
        const base = `${SUPABASE_URL}/rest/v1/decree_treatment_plans?select=*&is_active=eq.true&approved_for_automatic_use=eq.true&order=frequency_rank.asc,reception_display_name.asc&limit=${CATALOG_LIMIT}`;
        const aliasUrl = `${SUPABASE_URL}/rest/v1/decree_treatment_plan_aliases?select=treatment_plan_id,alias_text,normalized_alias&approved=eq.true&limit=${CATALOG_LIMIT}`;
        const [planResponse, aliasResponse] = await Promise.all([
            axios.get(base, { headers: getHeaders() }),
            axios.get(aliasUrl, { headers: getHeaders() }),
        ]);
        catalog = (planResponse.data || []).map(p => ({
            ...p,
            diagnosis_codes: asArray(p.diagnosis_codes),
            diagnosis_names: asArray(p.diagnosis_names),
            aliases: [],
        }));
        aliases = aliasResponse.data || [];
        const byId = new Map(catalog.map(p => [String(p.id), p]));
        aliases.forEach(a => byId.get(String(a.treatment_plan_id))?.aliases.push(a.alias_text));
        renderPopularPlans();
        renderPlanResults('');
    }

    function planMatches(plan, query) {
        if (!query) return true;
        const q = query.toLowerCase();
        return [plan.reception_display_name, plan.website_submission_treatment_plan, plan.website_protocol_code, plan.plan_group_id, ...(plan.aliases || [])]
            .filter(Boolean).join(' ').toLowerCase().includes(q);
    }

    function filterPlansUI() {
        const query = getSection()?.querySelector('#drePlanSearch')?.value?.trim() || '';
        renderPlanResults(query);
    }

    function cycleCategoryLabel(cat) {
        if (cat === 'CYCLE_1_REFERENCE') return 'مرجع الدورة الأولى';
        if (cat === 'MAINTENANCE_GENERAL') return 'جرعات المتابعة';
        return 'خطة غير دورية';
    }

    // Usage counts are derived live from the submitted-request history
    // (caseRows, loaded from decree_request_case_export) rather than a
    // fixed catalog column — so the quick-pick order tracks what staff are
    // actually submitting and updates itself after every new request.
    // Matched by website_protocol_code first (stable/unique), falling back
    // to the display name for older rows that may not carry a code.
    function computeUsageCounts() {
        const counts = new Map();
        caseRows.forEach(r => {
            const key = r.website_protocol_code || r.reception_display_name;
            if (!key) return;
            counts.set(key, (counts.get(key) || 0) + 1);
        });
        return counts;
    }

    function renderPopularPlans() {
        const root = getSection()?.querySelector('#drePopularPlans');
        if (!root) return;
        const usage = computeUsageCounts();
        const usageFor = (p) => usage.get(p.website_protocol_code) ?? usage.get(p.reception_display_name) ?? 0;
        const popular = catalog.slice().sort((a, b) => {
            const diff = usageFor(b) - usageFor(a);
            if (diff !== 0) return diff;
            // Plans with no submission history yet fall back to the
            // catalog's default rank, so newly-approved plans still show up.
            return Number(a.frequency_rank || 999999) - Number(b.frequency_rank || 999999);
        }).slice(0, 12);
        root.innerHTML = popular.length ? popular.map(p => {
            const count = usageFor(p);
            const badge = count > 0
                ? `<span class="dre-plan-usage" title="عدد مرات الاستخدام">${count}</span>`
                : `<span class="dre-plan-usage dre-plan-new" title="لا يوجد سجل استخدام بعد">جديد</span>`;
            return `
            <button class="dre-plan-chip ${selectedPlan?.id === p.id ? 'dre-selected' : ''}" data-plan-id="${Number(p.id)}">
                ${badge}
                <div class="font-semibold text-sm">${escapeHtml(p.reception_display_name)}</div>
                <div class="text-xs opacity-70 mt-1">${escapeHtml(cycleCategoryLabel(p.cycle_category))}</div>
            </button>`;
        }).join('') : '<div class="dre-muted">لا توجد خطط معتمدة محملة.</div>';
    }

    function renderPlanResults(query) {
        const root = getSection()?.querySelector('#drePlanDropdown');
        if (!root) return;
        const results = catalog.filter(p => planMatches(p, query)).slice(0, 80);
        // The "add custom plan" affordance used to appear only when the
        // search returned zero matches. That left staff stuck whenever the
        // list showed a few near-misses but nothing that actually fit the
        // specific plan they needed. It now always renders (as long as the
        // user has typed something), appended below whatever results exist,
        // so a suboptimal match is never the only option.
        const resultsHtml = results.length
            ? results.map(p => `
            <div class="dre-result" data-plan-id="${Number(p.id)}">
                <div class="font-semibold text-slate-700">${escapeHtml(p.reception_display_name)}</div>
                <div class="dre-muted">${escapeHtml(cycleCategoryLabel(p.cycle_category))}</div>
                ${p.aliases?.length ? `<div class="text-xs text-indigo-500 mt-1">اختصار: ${escapeHtml(p.aliases.slice(0, 2).join(' / '))}</div>` : ''}
            </div>`).join('')
            : '<div class="p-3 text-sm text-slate-500">لا توجد نتيجة معتمدة لهذه العبارة.</div>';
        const customButtonHtml = query
            ? `<div class="p-3 border-t"><button data-action="show-custom-plan" class="w-full px-3 py-2 rounded-lg bg-amber-600 text-white hover:bg-amber-700"><i class="ri-add-line"></i> ${results.length ? 'لم تجد الخطة المطلوبة؟ أضف خطة مخصصة ومراجعتها' : 'إضافة خطة مخصصة ومراجعتها'}</button></div>`
            : '';
        root.innerHTML = resultsHtml + customButtonHtml;
        root.classList.toggle('hidden', !query);
    }

    function showCustomPlanPanel() {
        const section = getSection();
        const query = section?.querySelector('#drePlanSearch')?.value.trim() || '';
        section?.querySelector('#dreCustomPlanPanel')?.classList.remove('hidden');
        if (query && !section.querySelector('#dreCustomPlanName').value) section.querySelector('#dreCustomPlanName').value = query;
        section?.querySelector('#drePlanDropdown')?.classList.add('hidden');
        section?.querySelector('#dreCustomPlanName')?.focus();
    }

    function hideCustomPlanPanel() {
        getSection()?.querySelector('#dreCustomPlanPanel')?.classList.add('hidden');
    }

    function saveCustomPlanDraft() {
        const section = getSection();
        const name = section?.querySelector('#dreCustomPlanName')?.value.trim() || '';
        const websiteName = section?.querySelector('#dreCustomWebsitePlanName')?.value.trim() || name;
        const websiteCode = section?.querySelector('#dreCustomWebsiteCode')?.value.trim() || null;
        const valueRaw = section?.querySelector('#dreCustomValue')?.value.trim() || '';
        const value = valueRaw === '' ? null : Number(valueRaw);
        const cycle = section?.querySelector('#dreCustomCycleCategory')?.value || 'NON_CYCLE';
        if (name.length < 2) return toast('اكتب اسم الخطة المخصصة أولاً', 'error');
        if (valueRaw !== '' && (!Number.isFinite(value) || value < 0)) return toast('قيمة الخطة غير صحيحة', 'error');
        if (websiteCode && !/^\d+$/.test(websiteCode)) return toast('كود الموقع يجب أن يكون رقمياً أو اتركه فارغاً للمراجعة', 'error');
        selectedPlan = null;
        selectedCustomPlan = { name, websiteName, websiteCode, value, cycle };
        const root = section.querySelector('#dreSelectedPlan');
        root.className = 'p-4 rounded-xl border-2 border-amber-500 bg-amber-50';
        root.innerHTML = `<div class="flex items-start justify-between gap-3"><div><div class="text-lg font-bold text-amber-900">${escapeHtml(name)}</div><div class="text-sm text-amber-800 mt-1">خطة مخصصة — تحتاج مراجعة قبل التقديم</div></div><button data-action="clear-plan" class="text-slate-500 hover:text-rose-600"><i class="ri-close-line text-xl"></i></button></div><div class="grid grid-cols-2 md:grid-cols-3 gap-2 mt-3 text-sm"><div class="bg-white rounded-lg p-2"><div class="dre-muted">اسم الموقع</div><strong>${escapeHtml(websiteName)}</strong></div><div class="bg-white rounded-lg p-2"><div class="dre-muted">كود الموقع</div><strong>${escapeHtml(websiteCode || 'مراجعة يدوية')}</strong></div><div class="bg-white rounded-lg p-2"><div class="dre-muted">نوع الدورة</div><strong>${escapeHtml(cycleCategoryLabel(cycle))}</strong></div></div>`;
        section.querySelector('#drePlanSearch').value = name;
        hideCustomPlanPanel();
        toast('تم تجهيز الخطة المخصصة لهذه الحالة، وستُحفظ كمراجعة يدوية', 'info');
    }

    function selectPlan(plan) {
        selectedPlan = plan;
        selectedCustomPlan = null;
        const root = getSection()?.querySelector('#dreSelectedPlan');
        const search = getSection()?.querySelector('#drePlanSearch');
        if (search) search.value = plan.reception_display_name || '';
        if (root) {
            const diagnoses = plan.diagnosis_codes?.length ? plan.diagnosis_codes.map((code, i) => `${code}${plan.diagnosis_names?.[i] ? ` — ${plan.diagnosis_names[i]}` : ''}`).join(' | ') : 'غير محدد';
            root.className = 'p-4 rounded-xl border-2 border-indigo-500 bg-indigo-50';
            root.innerHTML = `
                <div class="flex flex-wrap items-start justify-between gap-3">
                    <div>
                        <div class="text-lg font-bold text-indigo-900">${escapeHtml(plan.reception_display_name)}</div>
                        <div class="text-sm text-indigo-700 mt-1">${escapeHtml(cycleCategoryLabel(plan.cycle_category))}</div>
                    </div>
                    <button data-action="clear-plan" class="text-slate-500 hover:text-rose-600"><i class="ri-close-line text-xl"></i></button>
                </div>
                <div class="mt-3 text-sm">
                    <div class="bg-white rounded-lg p-2 inline-block"><span class="dre-muted">التشخيص:</span> <strong>${plan.diagnosis_required ? 'يلزم تأكيد كود' : 'لا يلزم'}</strong></div>
                </div>
                ${plan.diagnosis_required ? `<div class="mt-1 text-xs text-slate-600"><strong>سياق التشخيص:</strong> ${escapeHtml(diagnoses)}</div>` : ''}
                ${plan.diagnosis_required ? `<div class="mt-3"><label class="dre-label" for="dreDiagnosisCode">اختر كود التشخيص المطلوب لتحديد كود الموقع *</label><select id="dreDiagnosisCode" class="dre-input"><option value="">اختر كود التشخيص</option>${plan.diagnosis_codes.map((c, i) => `<option value="${escapeHtml(c)}">${escapeHtml(c)} — ${escapeHtml(plan.diagnosis_names?.[i] || '')}</option>`).join('')}</select></div>` : ''}
            `;
        }
        getSection()?.querySelector('#drePlanDropdown')?.classList.add('hidden');
        renderPopularPlans();
    }

    function clearSelectedPlan() {
        selectedPlan = null;
        selectedCustomPlan = null;
        const root = getSection()?.querySelector('#dreSelectedPlan');
        if (root) {
            root.className = 'p-4 rounded-xl border border-dashed border-slate-300 text-slate-400 text-center';
            root.textContent = 'لم يتم اختيار خطة بعد';
        }
        const section = getSection();
        const input = section?.querySelector('#drePlanSearch');
        if (input) input.value = '';
        section?.querySelector('#dreCustomPlanName') && (section.querySelector('#dreCustomPlanName').value = '');
        section?.querySelector('#dreCustomWebsitePlanName') && (section.querySelector('#dreCustomWebsitePlanName').value = '');
        section?.querySelector('#dreCustomWebsiteCode') && (section.querySelector('#dreCustomWebsiteCode').value = '');
        section?.querySelector('#dreCustomValue') && (section.querySelector('#dreCustomValue').value = '');
        hideCustomPlanPanel();
        renderPopularPlans();
    }

    function selectPatient(patient) {
        selectedPatient = patient;
        const section = getSection();
        const root = section?.querySelector('#dreSelectedPatient');
        if (root) root.innerHTML = `
            <div class="p-3 rounded-lg bg-emerald-50 border border-emerald-200">
                <div class="flex items-center justify-between gap-3">
                    <div><div class="font-bold text-emerald-800">${escapeHtml(patient.name)}</div><div class="text-xs text-emerald-700 mt-1">الرقم القومي: ${escapeHtml(patient.national_id || '-')} · رقم الملف: ${escapeHtml(patient.patient_file_number || '-')}</div></div>
                    <button data-action="clear-patient" class="text-emerald-700 hover:text-rose-600"><i class="ri-close-line text-xl"></i></button>
                </div>
            </div>`;
        section?.querySelector('#drePatientSearch')?.classList.add('hidden');
        section?.querySelector('#drePatientDropdown')?.classList.add('hidden');
        hideNewPatientPanel();
    }

    function clearSelectedPatient() {
        selectedPatient = null;
        const section = getSection();
        section?.querySelector('#drePatientSearch')?.classList.remove('hidden');
        const root = section?.querySelector('#dreSelectedPatient');
        if (root) root.innerHTML = '';
    }

    async function searchPatientsUI() {
        const section = getSection();
        if (!section || selectedPatient) return;
        const input = section.querySelector('#drePatientSearch');
        const dropdown = section.querySelector('#drePatientDropdown');
        const query = input.value.trim();
        if (query.length < 2) {
            dropdown.classList.add('hidden');
            return;
        }
        const token = ++currentPatientSearchToken;
        let results = [];
        try {
            if (typeof global.searchPatients === 'function') results = await global.searchPatients(query, 20);
            else {
                const enc = encodeURIComponent(query);
                const url = `${SUPABASE_URL}/rest/v1/patients?select=id,name,national_id,patient_file_number,financial_state&or=(name.ilike.*${enc}*,national_id.ilike.*${enc}*,patient_file_number.ilike.*${enc}*)&limit=20`;
                results = (await axios.get(url, { headers: getHeaders() })).data || [];
            }
        } catch (error) {
            toast('تعذر البحث عن المريض', 'error');
            return;
        }
        if (token !== currentPatientSearchToken) return;
        dropdown.innerHTML = results.length ? results.map((p, i) => `
            <div class="dre-result" data-patient-id="${Number(p.id)}" data-name="${escapeHtml(p.name)}" data-national-id="${escapeHtml(p.national_id || '')}" data-file-number="${escapeHtml(p.patient_file_number || '')}">
                <div class="font-semibold text-slate-700">${escapeHtml(p.name)}</div>
                <div class="dre-muted">${escapeHtml(p.national_id || '-')} · ملف ${escapeHtml(p.patient_file_number || '-')}</div>
            </div>`).join('') : `
            <div class="p-3 text-sm text-slate-500">لم يتم العثور على مريض بهذا البحث.</div>
            <div class="p-3 border-t"><button data-action="show-new-patient" class="w-full px-3 py-2 rounded-lg bg-sky-600 text-white hover:bg-sky-700"><i class="ri-user-add-line"></i> إضافة مريض جديد</button></div>`;
        dropdown.classList.remove('hidden');
    }

    function showNewPatientPanel() {
        const section = getSection();
        section?.querySelector('#dreNewPatientPanel')?.classList.remove('hidden');
        section?.querySelector('#drePatientDropdown')?.classList.add('hidden');
        section?.querySelector('#dreNewPatientNationalId')?.focus();
    }

    function hideNewPatientPanel() {
        getSection()?.querySelector('#dreNewPatientPanel')?.classList.add('hidden');
    }

    async function createPatient() {
        const section = getSection();
        const nationalId = section?.querySelector('#dreNewPatientNationalId')?.value.trim() || '';
        const name = section?.querySelector('#dreNewPatientName')?.value.trim() || '';
        if (!/^\d{14}$/.test(nationalId)) {
            toast('الرقم القومي يجب أن يتكون من 14 رقماً بالضبط', 'error');
            return;
        }
        if (!name) {
            toast('اسم المريض مطلوب', 'error');
            return;
        }
        try {
            const existing = await axios.get(`${SUPABASE_URL}/rest/v1/patients?select=id,name,national_id,patient_file_number&national_id=eq.${encodeURIComponent(nationalId)}&limit=1`, { headers: getHeaders() });
            if ((existing.data || []).length) {
                selectPatient(existing.data[0]);
                toast('هذا الرقم القومي موجود بالفعل؛ تم اختيار المريض الموجود', 'info');
                return;
            }
            const response = await axios.post(`${SUPABASE_URL}/rest/v1/patients`, {
                name,
                national_id: nationalId,
                patient_file_number: null,
                financial_state: null,
            }, { headers: { ...getHeaders(), Prefer: 'return=representation' } });
            const patient = Array.isArray(response.data) ? response.data[0] : response.data;
            if (!patient?.id) throw new Error('لم يتم إرجاع رقم المريض بعد الإضافة');
            selectPatient(patient);
            toast('تمت إضافة المريض واختياره', 'success');
        } catch (error) {
            const message = error.response?.data?.message || error.response?.data?.hint || error.message || 'خطأ في إضافة المريض';
            toast(message, 'error');
        }
    }

    function toggleCustomTumor() {
        const section = getSection();
        const isCustom = section?.querySelector('#dreTumorType')?.value === 'OTHER_CUSTOM';
        section?.querySelector('#dreCustomTumorBox')?.classList.toggle('hidden', !isCustom);
    }

    function statusBadge(status) {
        const s = String(status || '');
        let cls = 'dre-status-ready';
        if (['PENDING', 'ADMIN_LETTER', 'RESUBMISSION'].includes(s)) cls = 'dre-status-open';
        if (s === 'FINAL_APPROVED') cls = 'dre-status-final';
        if (['FINAL_DECLINED', 'CANCELLED', 'CLOSED'].includes(s)) cls = 'dre-status-closed';
        return `<span class="dre-status ${cls}">${escapeHtml(s || '-')}</span>`;
    }

    function getVisibleCases() {
        const section = getSection();
        const query = section?.querySelector('#dreCaseSearch')?.value.trim().toLowerCase() || '';
        const status = section?.querySelector('#dreCaseStatus')?.value || 'all';
        return caseRows.filter(r => {
            if (status !== 'all' && r.case_status !== status) return false;
            if (!query) return true;
            return [r.patient_name, r.national_id, r.patient_file_number, r.reception_display_name, r.website_protocol_code, r.website_request_id, r.case_id]
                .filter(Boolean).join(' ').toLowerCase().includes(query);
        });
    }

    function renderCases() {
        const root = getSection()?.querySelector('#dreCasesResults');
        if (!root) return;
        const data = getVisibleCases();
        if (!data.length) {
            root.innerHTML = '<div class="text-center text-slate-400 py-10">لا توجد طلبات في الفلتر الحالي</div>';
            return;
        }
        // Deliberately simplified for the on-screen view: internal DB fields
        // like the decree's protocol code and monetary value aren't shown
        // here (they'd only add noise for day-to-day data entry) but they
        // remain fully available — along with every other stored column —
        // in the Excel export via exportCases(). Search still matches
        // against code/national ID even though those columns aren't shown.
        root.innerHTML = `<table class="dre-table w-full text-sm"><thead><tr>
            <th>الحالة</th><th>التاريخ</th><th>المريض</th><th>الخطة المختصرة</th><th>رقم طلب الموقع</th><th>الحالة التفصيلية</th><th>إجراءات</th>
        </tr></thead><tbody>${data.map(r => `<tr>
            <td>${statusBadge(r.case_status)}</td>
            <td>${escapeHtml(formatDateTime(r.created_at))}</td>
            <td><strong>${escapeHtml(r.patient_name || '-')}</strong><div class="dre-muted">ملف ${escapeHtml(r.patient_file_number || '-')}</div></td>
            <td>${escapeHtml(r.reception_display_name || '-')}</td>
            <td class="font-mono">${escapeHtml(r.website_request_id || '-')}</td>
            <td>${statusBadge(r.attempt_status || r.case_status)}</td>
            <td>
                <div class="flex flex-wrap gap-1">
                    <button data-action="edit-case" data-attempt-id="${Number(r.attempt_id || 0)}" class="px-2 py-1 rounded-lg bg-amber-100 text-amber-800 hover:bg-amber-200" title="تحديث حالة محاولة التقديم">تحديث الحالة</button>
                    <button data-action="edit-case-details" data-case-id="${Number(r.case_id || 0)}" class="px-2 py-1 rounded-lg bg-indigo-100 text-indigo-800 hover:bg-indigo-200" title="تعديل نوع الورم/الملاحظات">تعديل</button>
                    ${canDeleteCases ? `<button data-action="delete-case" data-case-id="${Number(r.case_id || 0)}" data-case-label="${escapeHtml(r.patient_name || '')} — ${escapeHtml(r.reception_display_name || '')}" class="px-2 py-1 rounded-lg bg-rose-100 text-rose-800 hover:bg-rose-200" title="حذف الطلب نهائياً"><i class="ri-delete-bin-line"></i> حذف</button>` : ''}
                </div>
            </td>
        </tr>`).join('')}</tbody></table>`;
    }

    async function loadCases() {
        const base = `${SUPABASE_URL}/rest/v1/decree_request_case_export?select=*&order=created_at.desc`;
        try {
            if (typeof global.fetchAllPages === 'function') caseRows = await global.fetchAllPages(base, getHeaders(), CASE_LIMIT);
            else caseRows = (await axios.get(`${base}&limit=${CASE_LIMIT}`, { headers: getHeaders() })).data || [];
            renderCases();
        } catch (error) {
            const root = getSection()?.querySelector('#dreCasesResults');
            if (root) root.innerHTML = `<div class="p-4 rounded-lg bg-amber-50 border border-amber-200 text-amber-800">لم يتم تحميل السجل. تأكد من تشغيل SQL الخاص بالوحدة. ${escapeHtml(error.message)}</div>`;
        }
    }

    function openCaseUpdate(attemptId) {
        const row = caseRows.find(r => Number(r.attempt_id) === Number(attemptId));
        if (!row) return toast('لم يتم العثور على محاولة التقديم', 'error');
        editingAttempt = row;
        const section = getSection();
        section.querySelector('#dreUpdateAttemptId').value = row.attempt_id || '';
        section.querySelector('#dreUpdateCaseId').value = row.case_id || '';
        section.querySelector('#dreUpdateWebsiteRequestId').value = row.website_request_id || '';
        section.querySelector('#dreUpdateStatus').value = row.attempt_status || row.case_status || 'READY_TO_SUBMIT';
        section.querySelector('#dreUpdateResponseText').value = row.response_text || '';
        section.querySelector('#dreCaseUpdatePanel').classList.remove('hidden');
        section.querySelector('#dreUpdateWebsiteRequestId').focus();
    }

    function closeCaseUpdate() {
        editingAttempt = null;
        getSection()?.querySelector('#dreCaseUpdatePanel')?.classList.add('hidden');
    }

    async function saveCaseUpdate() {
        if (!editingAttempt) return;
        const section = getSection();
        const attemptId = Number(section.querySelector('#dreUpdateAttemptId').value);
        const websiteRequestId = section.querySelector('#dreUpdateWebsiteRequestId').value.trim() || null;
        const attemptStatus = section.querySelector('#dreUpdateStatus').value;
        const responseText = section.querySelector('#dreUpdateResponseText').value.trim() || null;
        try {
            await axios.post(`${SUPABASE_URL}/rest/v1/rpc/update_decree_request_attempt`, {
                p_attempt_id: attemptId,
                p_website_request_id: websiteRequestId,
                p_attempt_status: attemptStatus,
                p_response_text: responseText,
            }, { headers: { ...getHeaders(), Prefer: 'return=representation' } });
            closeCaseUpdate();
            await loadCases();
            toast('تم تحديث محاولة التقديم والحالة', 'success');
        } catch (error) {
            toast(error.response?.data?.message || error.response?.data?.hint || error.message || 'تعذر تحديث المحاولة', 'error');
        }
    }

    // ─── Edit an already-submitted entry (plan / tumor type / diagnosis / notes) ───
    // The patient on an existing case is intentionally left alone here — swapping
    // the patient is a "delete and re-create" operation, not an edit. The
    // treatment plan, however, IS editable: a wrong plan is the single most
    // common data-entry mistake, so this is exactly the case the delete/edit
    // buttons exist for.
    function openCaseEdit(caseId) {
        const row = caseRows.find(r => Number(r.case_id) === Number(caseId));
        if (!row) return toast('لم يتم العثور على الطلب', 'error');
        editingCase = row;
        const section = getSection();
        section.querySelector('#dreEditCaseId').value = row.case_id || '';
        section.querySelector('#dreEditCaseIdDisplay').value = row.case_id || '';
        section.querySelector('#dreEditPatientDisplay').value = row.patient_name || '';
        section.querySelector('#dreEditTumorType').value = row.tumor_type || '';
        section.querySelector('#dreEditCustomTumor').value = row.tumor_type_custom || '';
        section.querySelector('#dreEditDiagnosisCode').value = row.diagnosis_code || '';
        section.querySelector('#dreEditNotes').value = row.notes || '';
        toggleEditCustomTumor();

        // Try to resolve the case's current plan against the loaded catalog
        // (matched by protocol code first, falling back to display name) so
        // the search box starts pre-filled with what's already on the case.
        const currentPlan = row.plan_source === 'CUSTOM' ? null : catalog.find(p =>
            (row.website_protocol_code && p.website_protocol_code === row.website_protocol_code) ||
            (!row.website_protocol_code && p.reception_display_name === row.reception_display_name));
        const warning = section.querySelector('#dreEditPlanWarning');
        if (currentPlan) {
            editingCasePlan = currentPlan;
            section.querySelector('#dreEditPlanId').value = currentPlan.id;
            section.querySelector('#dreEditPlanSearch').value = currentPlan.reception_display_name || '';
            warning.classList.add('hidden');
        } else {
            // Plan may have since been deactivated/renamed — case still holds
            // its old id/name, but it won't be selectable again unchanged.
            editingCasePlan = null;
            section.querySelector('#dreEditPlanId').value = '';
            section.querySelector('#dreEditPlanSearch').value = row.reception_display_name || '';
            warning.classList.remove('hidden');
        }
        section.querySelector('#dreEditPlanDropdown').classList.add('hidden');

        section.querySelector('#dreCaseEditPanel').classList.remove('hidden');
        section.querySelector('#dreCaseEditPanel').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }

    function closeCaseEdit() {
        editingCase = null;
        editingCasePlan = null;
        getSection()?.querySelector('#dreCaseEditPanel')?.classList.add('hidden');
    }

    function toggleEditCustomTumor() {
        const section = getSection();
        const isCustom = section?.querySelector('#dreEditTumorType')?.value === 'OTHER_CUSTOM';
        section?.querySelector('#dreEditCustomTumorBox')?.classList.toggle('hidden', !isCustom);
    }

    function filterEditPlansUI() {
        const section = getSection();
        const query = section?.querySelector('#dreEditPlanSearch')?.value?.trim() || '';
        const root = section?.querySelector('#dreEditPlanDropdown');
        if (!root) return;
        const results = catalog.filter(p => planMatches(p, query)).slice(0, 80);
        root.innerHTML = results.length ? results.map(p => `
            <div class="dre-result" data-edit-plan-id="${Number(p.id)}">
                <div class="font-semibold text-slate-700">${escapeHtml(p.reception_display_name)}</div>
                <div class="dre-muted">${escapeHtml(cycleCategoryLabel(p.cycle_category))}</div>
            </div>`).join('') : '<div class="p-3 text-sm text-slate-400">لا توجد نتيجة معتمدة.</div>';
        root.classList.remove('hidden');
    }

    function selectEditPlan(plan) {
        editingCasePlan = plan;
        const section = getSection();
        section.querySelector('#dreEditPlanId').value = plan.id;
        section.querySelector('#dreEditPlanSearch').value = plan.reception_display_name || '';
        section.querySelector('#dreEditPlanDropdown').classList.add('hidden');
        section.querySelector('#dreEditPlanWarning').classList.add('hidden');
    }

    async function saveCaseEdit() {
        if (!editingCase) return;
        const section = getSection();
        const caseId = Number(section.querySelector('#dreEditCaseId').value);
        const tumorType = section.querySelector('#dreEditTumorType').value;
        const customTumor = section.querySelector('#dreEditCustomTumor').value.trim();
        const diagnosisCode = section.querySelector('#dreEditDiagnosisCode').value.trim() || null;
        const notes = section.querySelector('#dreEditNotes').value.trim() || null;
        if (!editingCasePlan) return toast('اختر الخطة العلاجية من نتائج البحث أولاً', 'error');
        if (!tumorType) return toast('اختر نوع الورم أولاً', 'error');
        if (tumorType === 'OTHER_CUSTOM' && !customTumor) return toast('اكتب نوع الورم المخصص', 'error');
        if (editingCasePlan.diagnosis_required && !diagnosisCode) return toast('هذه الخطة تحتاج كود تشخيص', 'error');

        const btn = section.querySelector('#dreSaveCaseEditBtn');
        btn.disabled = true;
        try {
            const response = await axios.post(`${SUPABASE_URL}/rest/v1/rpc/update_decree_request_case_details`, {
                p_case_id: caseId,
                p_treatment_plan_id: Number(editingCasePlan.id),
                p_tumor_type: tumorType,
                p_tumor_type_custom: tumorType === 'OTHER_CUSTOM' ? customTumor : null,
                p_diagnosis_code: diagnosisCode,
                p_notes: notes,
            }, { headers: { ...getHeaders(), Prefer: 'return=representation' } });
            const result = Array.isArray(response.data) ? response.data[0] : response.data;
            if (result?.duplicate) {
                toast(`يوجد طلب مفتوح آخر بنفس المريض والخطة الجديدة. رقم الحالة: ${result.case_id}`, 'error');
                return;
            }
            closeCaseEdit();
            await loadCases();
            toast('تم حفظ تعديلات الطلب', 'success');
        } catch (error) {
            const raw = error.response?.data?.message || error.response?.data?.hint || error.message || 'تعذر حفظ التعديل';
            const map = {
                NOT_AUTHORIZED: 'ليس لديك صلاحية تعديل طلبات القرارات.',
                CASE_NOT_FOUND: 'لم يتم العثور على الطلب.',
                PLAN_NOT_FOUND: 'الخطة غير موجودة أو غير مفعلة.',
                DIAGNOSIS_CONFIRMATION_REQUIRED: 'يجب إدخال كود التشخيص لهذه الخطة.',
                CUSTOM_TUMOR_TYPE_REQUIRED: 'نوع الورم المخصص مطلوب.',
                TUMOR_TYPE_REQUIRED: 'اختر نوع الورم.',
                CASE_ALREADY_SUBMITTED: 'لا يمكن تعديل بيانات الخطة بعد تسجيل التقديم على الموقع؛ أنشئ متابعة/محاولة جديدة إذا لزم الأمر.',
            };
            toast(map[raw] || raw, 'error');
        } finally {
            btn.disabled = false;
        }
    }

    // ─── Delete a wrongly-added entry ─────────────────────────────────────────
    // Goes through the delete_decree_request_case RPC rather than a direct
    // REST DELETE, matching the rest of this module's rule that the browser
    // never writes to the request tables directly — the RPC is where role
    // checks, audit logging, and any "don't delete once submitted to the
    // site" business rule should live.
    async function deleteCase(caseId, label) {
        if (!caseId) return;
        const confirmed = global.confirm(`سيتم حذف هذا الطلب نهائياً${label ? `:\n${label}` : ''}\nهل أنت متأكد؟`);
        if (!confirmed) return;
        try {
            await axios.post(`${SUPABASE_URL}/rest/v1/rpc/delete_decree_request_case`, {
                p_case_id: Number(caseId),
            }, { headers: getHeaders() });
            caseRows = caseRows.filter(r => Number(r.case_id) !== Number(caseId));
            renderCases();
            toast('تم حذف الطلب', 'success');
        } catch (error) {
            toast(error.response?.data?.message || error.response?.data?.hint || error.message || 'تعذر حذف الطلب', 'error');
        }
    }

    async function submitCase() {
        if (submitting) return;
        const section = getSection();
        const message = section?.querySelector('#dreSubmitMessage');
        const tumorType = section?.querySelector('#dreTumorType')?.value || '';
        const customTumor = section?.querySelector('#dreCustomTumor')?.value.trim() || '';
        const notes = section?.querySelector('#dreNotes')?.value.trim() || '';
        const diagnosisCode = section?.querySelector('#dreDiagnosisCode')?.value || null;
        if (!selectedPatient) return showSubmitError('اختر المريض أولاً');
        if (!selectedPlan && !selectedCustomPlan) return showSubmitError('اختر خطة علاجية أو أضف خطة مخصصة أولاً');
        if (!tumorType) return showSubmitError('اختر نوع الورم أولاً');
        if (tumorType === 'OTHER_CUSTOM' && !customTumor) return showSubmitError('اكتب نوع الورم المخصص');
        if (selectedPlan?.diagnosis_required && !diagnosisCode) return showSubmitError('هذه الخطة تحتاج تأكيد كود التشخيص قبل الإرسال');

        submitting = true;
        const button = section.querySelector('#dreSubmitBtn');
        button.disabled = true;
        button.innerHTML = '<i class="ri-loader-4-line ri-spin"></i> جارٍ الإنشاء...';
        if (message) message.classList.add('hidden');
        try {
            const rpcBody = selectedCustomPlan ? {
                p_patient_id: Number(selectedPatient.id),
                p_treatment_plan_id: null,
                p_tumor_type: tumorType,
                p_tumor_type_custom: tumorType === 'OTHER_CUSTOM' ? customTumor : null,
                p_diagnosis_code: diagnosisCode,
                p_notes: notes || null,
                p_website_request_id: null,
                p_custom_plan_name: selectedCustomPlan.name,
                p_custom_website_plan_name: selectedCustomPlan.websiteName,
                p_custom_website_protocol_code: selectedCustomPlan.websiteCode,
                p_custom_full_value: selectedCustomPlan.value,
                p_custom_cycle_category: selectedCustomPlan.cycle,
            } : {
                p_patient_id: Number(selectedPatient.id),
                p_treatment_plan_id: Number(selectedPlan.id),
                p_tumor_type: tumorType,
                p_tumor_type_custom: tumorType === 'OTHER_CUSTOM' ? customTumor : null,
                p_diagnosis_code: diagnosisCode,
                p_notes: notes || null,
                p_website_request_id: null,
                p_custom_plan_name: null,
                p_custom_website_plan_name: null,
                p_custom_website_protocol_code: null,
                p_custom_full_value: null,
                p_custom_cycle_category: null,
            };
            const response = await axios.post(`${SUPABASE_URL}/rest/v1/rpc/create_decree_request_case_v2`, rpcBody, { headers: { ...getHeaders(), Prefer: 'return=representation' } });
            const result = Array.isArray(response.data) ? response.data[0] : response.data;
            if (result?.duplicate) {
                showSubmitError(`يوجد طلب مفتوح بالفعل لنفس المريض والخطة. رقم الحالة الحالي: ${result.case_id}`, 'warning');
            } else {
                showSubmitSuccess(`تم إنشاء الطلب بنجاح. رقم الحالة الداخلي: ${result?.case_id || '-'}، ورقم محاولة التقديم: ${result?.attempt_id || '-'}.`);
                clearForm(false);
                await loadCases();
            }
        } catch (error) {
            const raw = error.response?.data?.message || error.response?.data?.hint || error.message || 'تعذر إنشاء الطلب';
            const map = {
                NOT_AUTHORIZED: 'ليس لديك صلاحية إنشاء طلبات القرارات.',
                PATIENT_NOT_FOUND: 'المريض غير موجود.',
                PLAN_NOT_FOUND: 'الخطة غير موجودة أو غير مفعلة.',
                DIAGNOSIS_CONFIRMATION_REQUIRED: 'يجب تأكيد كود التشخيص لهذه الخطة.',
                DIAGNOSIS_CODE_NOT_ALLOWED: 'كود التشخيص المختار لا ينتمي إلى هذه الخطة؛ اختر كوداً من القائمة.',
                CUSTOM_TUMOR_TYPE_REQUIRED: 'نوع الورم المخصص مطلوب.',
                CUSTOM_PLAN_NAME_REQUIRED: 'اسم الخطة المخصصة مطلوب.',
                CUSTOM_PLAN_REVIEW_REQUIRED: 'الخطة المخصصة تحتاج مراجعة قبل التقديم.',
            };
            showSubmitError(map[raw] || raw);
        } finally {
            submitting = false;
            button.disabled = false;
            button.innerHTML = '<i class="ri-send-plane-line"></i> إنشاء الطلب';
        }
    }

    function showSubmitError(text, kind = 'error') {
        const message = getSection()?.querySelector('#dreSubmitMessage');
        if (!message) return;
        message.className = `p-3 rounded-lg ${kind === 'warning' ? 'bg-amber-50 text-amber-800 border border-amber-200' : 'bg-rose-50 text-rose-700 border border-rose-200'}`;
        message.textContent = text;
        message.classList.remove('hidden');
        toast(text, kind === 'warning' ? 'info' : 'error');
    }

    function showSubmitSuccess(text) {
        const message = getSection()?.querySelector('#dreSubmitMessage');
        if (!message) return;
        message.className = 'p-3 rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-200';
        message.textContent = text;
        message.classList.remove('hidden');
        toast(text, 'success');
    }

    function clearForm(showMessage = true) {
        const section = getSection();
        clearSelectedPatient();
        clearSelectedPlan();
        if (!section) return;
        section.querySelector('#drePatientSearch').value = '';
        section.querySelector('#dreNewPatientNationalId').value = '';
        section.querySelector('#dreNewPatientName').value = '';
        section.querySelector('#dreTumorType').value = '';
        section.querySelector('#dreCustomTumor').value = '';
        section.querySelector('#dreNotes').value = '';
        section.querySelector('#dreCustomPlanName').value = '';
        section.querySelector('#dreCustomWebsitePlanName').value = '';
        section.querySelector('#dreCustomWebsiteCode').value = '';
        section.querySelector('#dreCustomValue').value = '';
        section.querySelector('#dreCustomCycleCategory').value = 'NON_CYCLE';
        section.querySelector('#dreDiagnosisCode')?.remove();
        section.querySelector('#dreCustomTumorBox').classList.add('hidden');
        section.querySelector('#dreSubmitMessage').classList.add('hidden');
        hideNewPatientPanel();
        if (showMessage) toast('تم مسح نموذج طلب القرار', 'info');
    }

    async function refreshAll() {
        try {
            await requireAllowedRole();
            await Promise.all([loadCatalog(), loadCases()]);
            toast('تم تحديث قائمة الخطط وسجل الطلبات', 'success');
        } catch (error) {
            if (error.message !== 'غير مصرح باستخدام وحدة تسجيل طلبات القرارات') toast(error.message, 'error');
        }
    }

    function exportCases() {
        const data = getVisibleCases();
        if (!data.length) return toast('لا توجد بيانات لتصديرها', 'error');
        if (!global.XLSX) return toast('مكتبة Excel غير متاحة', 'error');
        const rows = data.map(r => ({
            'رقم الحالة الداخلي': r.case_id,
            'تاريخ الإنشاء': r.created_at,
            'حالة الحالة': r.case_status,
            'اسم المريض': r.patient_name,
            'الرقم القومي': r.national_id,
            'رقم الملف': r.patient_file_number,
            'نوع الورم': TUMOR_TYPE_LABELS.get(r.tumor_type) || r.tumor_type,
            'نوع الورم المخصص': r.tumor_type_custom || '',
            'كود التشخيص': r.diagnosis_code || '',
            'نوع الدورة': r.cycle_category,
            'مصدر الخطة': r.plan_source || 'OFFICIAL',
            'اسم الخطة المختصر': r.reception_display_name,
            'اسم الخطة الرسمي': r.website_submission_treatment_plan,
            'كود بروتوكول الموقع': r.website_protocol_code,
            'القيمة الحالية': r.current_full_value,
            'رقم محاولة التقديم': r.attempt_id,
            'رقم طلب الموقع': r.website_request_id || '',
            'حالة محاولة التقديم': r.attempt_status || '',
            'نص الرد': r.response_text || '',
            'ملاحظات': r.notes || '',
        }));
        const ws = global.XLSX.utils.json_to_sheet(rows);
        const wb = global.XLSX.utils.book_new();
        global.XLSX.utils.book_append_sheet(wb, ws, 'Decree Requests');
        global.XLSX.writeFile(wb, `decree_requests_${new Date().toISOString().slice(0, 10)}.xlsx`);
        toast('تم تصدير طلبات القرارات إلى Excel', 'success');
    }

    // Additional click actions that are not handled by the generic data-id path.
    const originalHandleClick = handleClick;
    handleClick = function (event) {
        const action = event.target.closest('[data-action]')?.dataset.action;
        if (action === 'clear-patient') { clearSelectedPatient(); return; }
        if (action === 'clear-plan') { clearSelectedPlan(); return; }
        if (action === 'show-custom-plan') { showCustomPlanPanel(); return; }
        if (action === 'cancel-custom-plan') { hideCustomPlanPanel(); return; }
        if (action === 'save-custom-plan') { saveCustomPlanDraft(); return; }
        if (action === 'edit-case') { openCaseUpdate(Number(event.target.closest('[data-attempt-id]')?.dataset.attemptId)); return; }
        if (action === 'cancel-case-update') { closeCaseUpdate(); return; }
        if (action === 'edit-case-details') { openCaseEdit(Number(event.target.closest('[data-case-id]')?.dataset.caseId)); return; }
        if (action === 'cancel-case-edit') { closeCaseEdit(); return; }
        if (action === 'delete-case') {
            const btn = event.target.closest('[data-case-id]');
            deleteCase(Number(btn?.dataset.caseId), btn?.dataset.caseLabel || '');
            return;
        }
        originalHandleClick(event);
    };

    global.loadDecreeRequestEntry = async function () {
        const section = renderShell();
        if (section) section.classList.remove('hidden');
        await requireAllowedRole();
        await Promise.all([loadCatalog(), loadCases()]);
    };

    console.log('✅ Decree request entry module loaded');
})(window);