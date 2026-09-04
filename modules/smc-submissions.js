// modules/smc-submissions.js
// ============================================================================
// Standalone SMC submission module — cut out of decree-request-entry.js so
// there is exactly one place that actually fires a real submission to the
// SMC website, and it's admin-only per its own sidebar tab.
//
// It:
//   1. Loads every case with case_status = READY_TO_SUBMIT, resolves
//      patient/plan display data, and runs the SAME readiness checks the
//      backend (decree_submission_service.py, via GitHub Actions) re-runs
//      server-side — so a row is only shown as sendable when it will
//      actually succeed, and any gap is explained in plain Arabic.
//   2. Also surfaces any OPEN decree_request_requirements row left behind
//      by a previous failed attempt for that case, so a retry shows the
//      user exactly why it failed last time.
//   3. Requires an explicit confirmation before firing (this is a real,
//      non-reversible action on the SMC website).
//   4. Calls the submit-decree-requests Edge Function, which only tells
//      GitHub Actions to start the run and returns immediately — so this
//      refreshes itself a few seconds later rather than waiting on a
//      synchronous result.
//
// IMPORTANT (carried over from the scaffold): loader.js only hides the
// sidebar BUTTON from non-admins — navigateTo() doesn't re-check role
// itself, and the current submit-decree-requests edge function doesn't
// verify the caller's identity/role at all, only that
// GITHUB_TOKEN/OWNER/REPO are configured server-side. The requireAdmin()
// check below is a client-side backstop only; the edge function still
// needs a server-side admin check (verifying the caller's Supabase JWT
// role) before this is real access control, not just UI hiding.
// ============================================================================

(function (global) {
    'use strict';

    const SECTION_ID = 'smcSubmissionsSection';
    const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';
    const ALLOWED_ROLES = ['admin'];

    // Kept in sync with TUMOR_TYPES in decree-request-entry.js — needed
    // here only to show a human-readable tumor-type label per case. If
    // that list changes there, mirror the change here too (a shared
    // constants file is the real fix; noted as a follow-up, not done here
    // to avoid silently touching decree-request-entry.js's file again).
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
        ['BONE_CANCER', 'سرطان بالعظام'],
        ['SOFT_TISSUE_SARCOMA', 'سرطان بالانسجه الرخوه'],
        ['COLON_CANCER', 'سرطان القولون'],
        ['RECTAL_CANCER_WITH_COLONIC_STRICTURE', 'سرطان مستقيم + ضيق بالقولون'],
        ['CERVICAL_CANCER', 'سرطان بعنق الرحم'],
        ['CLITORAL_CANCER', 'سرطان بالبظر'],
        ['LIP_CANCER', 'سرطان الشفه'],
        ['PELVIC_CANCER', 'سرطان بالحوض'],
        ['PHARYNGEAL_CANCER', 'سرطان بالبلعوم'],
        ['NASAL_CAVITY_CANCER', 'سرطان بداخل الانف'],
        ['PARANASAL_SINUS_CANCER', 'سرطان بالجيوب الانفيه'],
        ['LARYNGEAL_CANCER', 'سرطان بالحنجره'],
        ['HEAD_AND_NECK_CANCER', 'سرطان بالرأس والرقبه'],
        ['KIDNEY_CANCER', 'سرطان الكلي'],
        ['ESOPHAGEAL_CANCER', 'سرطان المرىء'],
        ['ANAL_CANCER', 'سرطان بالشرج'],
        ['BILE_DUCT_CANCER', 'سرطان القنوات المراريه'],
        ['ADRENAL_GLAND_CANCER', 'سرطان بالغده الكظريه'],
        ['PLEURAL_MESOTHELIOMA', 'سرطان بالغشاء البللوري'],
        ['SKIN_CANCER', 'سرطان بالجلد'],
        ['TONGUE_CANCER', 'سرطان باللسان'],
        ['ORAL_CAVITY_CANCER', 'سرطان بالفم'],
        ['PALATE_CANCER', 'سرطان سقف الفم'],
        ['SALIVARY_GLAND_CANCER', 'سرطان بالغده اللعابيه'],
        ['URETERAL_CANCER', 'سرطان بالحالب'],
        ['NEUROBLASTOMA', 'سرطان بالعقد العصبيه'],
        ['HEPATITIS_C_WITH_SUSPECTED_HEPATIC_FOCAL_LESION', 'التهاب كبدي سي واشتباه بؤره سرطانيه بالكبد'],
        ['LIVER_CIRRHOSIS_WITH_SUSPECTED_HEPATIC_FOCAL_LESION', 'تليف كبدي وسكر بالدم وتضخم بالطحال واشتباه بؤره سرطانيه بالكبد'],
        ['PLASMA_CELL_CANCER', 'سرطان بالخلايا البلازميه'],
        ['BLADDER_CANCER_STATUS_POST_RESECTION', 'ما بعد استئصال ورم سرطاني بالمثانه'],
        ['CANCER_REQUIRING_BLOOD_TRANSFUSION', 'مريض سرطان يحتاج نقل دم ومشتقاته'],
        ['MYCOSIS_FUNGOIDES', 'سرطان بالجلد (M.F)'],
        ['NEURAL_CELL_CANCER', 'سرطان بالخلايا العصبيه'],
        ['JAW_TUMOR_STATUS_POST_RESECTION_WITH_BONE_DEFORMITY', 'ما بعد استئصال ورم سرطاني بالفك مع تشوه بعظام الفك'],
        ['RECURRENT_TREATMENT_RESISTANT_NEUROENDOCRINE_TUMOR', 'ورم سرطاني بالغدد العصبيه مرتجع غير مستجيب للعلاج'],
        ['OTHER_ONCOLOGY', 'ورم أخر بالأورام'],
        ['OTHER_CUSTOM', 'أخرى / مخصص'],
    ];
    const TUMOR_TYPE_LABELS = new Map(TUMOR_TYPES);

    // ─── state ──────────────────────────────────────────────────────────
    let smcCaseRows = [];
    let smcRequirementsByCase = new Map();
    let smcCancerAliases = new Set();
    let smcSending = false;
    let initialized = false;

    // NEW: cases whose latest attempt is stuck at document_review_status
    // = 'pending_review' (case_status = 'PENDING', so they never show up
    // in the READY_TO_SUBMIT query above). Each row carries the attempt's
    // id + pipeline_state (which holds review_url) alongside the case's
    // own display fields, same shape as smcCaseRows.
    let smcReviewRows = [];
    let smcFinalizing = false;

    // DocumentReview.mount() needs pdf.js + pdf-lib as globals (see
    // document-review.js's header comment) — loaded lazily here, once,
    // the first time a review modal is actually opened, so pages that
    // never open one never pay for the CDN fetch.
    let docReviewDepsPromise = null;
    function loadScript(src) {
        return new Promise((resolve, reject) => {
            const s = document.createElement('script');
            s.src = src;
            s.onload = resolve;
            s.onerror = () => reject(new Error(`تعذر تحميل ${src}`));
            document.head.appendChild(s);
        });
    }
    async function ensureDocReviewDeps() {
        if (docReviewDepsPromise) return docReviewDepsPromise;
        docReviewDepsPromise = (async () => {
            if (typeof global.pdfjsLib === 'undefined') {
                // FIXED BUG: cdnjs no longer ships a classic <script>
                // build of pdf.js at this version — 4.0.379 only publishes
                // ES-module files (pdf.min.mjs), so the old
                // <script src=".../pdf.min.js"> 404s outright ("تعذر
                // تحميل"). Load it as a real ES module via dynamic
                // import() instead, then expose it as the plain global
                // `pdfjsLib` that document-review.js expects — the module
                // namespace object works as a drop-in for that global.
                global.pdfjsLib = await import('https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.0.379/pdf.min.mjs');
                global.pdfjsLib.GlobalWorkerOptions.workerSrc =
                    'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.0.379/pdf.worker.min.mjs';
            }
            if (typeof global.PDFLib === 'undefined') {
                await loadScript('https://cdnjs.cloudflare.com/ajax/libs/pdf-lib/1.17.1/pdf-lib.min.js');
            }
            if (typeof global.DocumentReview === 'undefined') {
                await loadScript('modules/document-review.js');
            }
        })();
        return docReviewDepsPromise;
    }

    // ─── shared helpers (same delegation pattern as decree-request-entry.js) ──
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

    async function getRoleName() {
        try {
            if (typeof global.getSharedRole === 'function') {
                const r = await global.getSharedRole();
                return typeof r === 'string' ? r : r?.role || '';
            }
        } catch (_) {}
        return global.currentUserRole || localStorage.getItem('_cachedUserRole') || '';
    }

    // ─── shell (rendered once, then this module owns everything inside it) ──
    function renderShell(section) {
        section.innerHTML = `
            <div class="dre-card p-5">
                <h2 class="text-lg font-bold text-slate-800 mb-1"><i class="ri-send-plane-2-line"></i> الإرسال إلى SMC</h2>
                <div class="mb-4 p-3 rounded-lg bg-sky-50 border border-sky-200 text-sm text-sky-800">
  . راجع كل طلب أدناه قبل الإرسال — أي طلب ناقص بيانات يظهر عليه سبب واضح ولا يمكن إرساله حتى تُحل المشكلة. ستتحدث حالة كل طلب هنا تلقائياً بعد الإرسال.
                </div>
                <div id="smcReviewSection" class="hidden mb-4">
                    <h3 class="text-sm font-bold text-indigo-800 mb-2"><i class="ri-file-search-line"></i> بانتظار مراجعة المستند قبل الإرسال</h3>
                    <div id="smcReviewResults"></div>
                </div>
                <div class="flex flex-wrap items-center justify-between gap-3 mb-4">
                    <div id="smcSummary" class="dre-muted"></div>
                    <div class="flex gap-2">
                        <button id="smcRefreshBtn" class="px-3 py-2 rounded-lg bg-slate-100 text-slate-600 hover:bg-slate-200"><i class="ri-refresh-line"></i> تحديث القائمة</button>
                        <button id="smcSubmitReadyBtn" class="px-4 py-2 rounded-lg bg-emerald-600 text-white font-bold hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed"><i class="ri-send-plane-fill"></i> إرسال كل الطلبات الجاهزة</button>
                    </div>
                </div>
                <div id="smcMessage" class="hidden p-3 rounded-lg mb-3"></div>
                <div id="smcResults"></div>
            </div>
        `;
        section.querySelector('#smcRefreshBtn').addEventListener('click', loadSmcSubmissionData);
        section.querySelector('#smcSubmitReadyBtn').addEventListener('click', () => submitToSmc(null));
        section.addEventListener('click', handleClick);
    }

    function handleClick(event) {
        const action = event.target.closest('[data-action]')?.dataset.action;
        if (action === 'smc-send-one') {
            const btn = event.target.closest('[data-case-id]');
            submitToSmc([Number(btn?.dataset.caseId)]);
        }
        if (action === 'smc-review-one') {
            const btn = event.target.closest('[data-case-id]');
            openReviewModal(Number(btn?.dataset.caseId));
        }
    }

    // ─── data + submission logic (unchanged from the original tab) ────────
    async function loadSmcSubmissionData() {
        const root = getSection()?.querySelector('#smcResults');
        if (root) root.innerHTML = '<div class="text-center text-slate-400 py-10">جارٍ التحميل...</div>';
        clearSmcMessage();
        try {
            const [casesRes, reqRes, aliasRes, reviewAttemptsRes] = await Promise.all([
                axios.get(`${SUPABASE_URL}/rest/v1/decree_request_cases?select=*&case_status=eq.READY_TO_SUBMIT&order=created_at.asc`, { headers: getHeaders() }),
                axios.get(`${SUPABASE_URL}/rest/v1/decree_request_requirements?select=case_id,requirement_text,created_at&status=eq.OPEN&order=created_at.desc`, { headers: getHeaders() }),
                axios.get(`${SUPABASE_URL}/rest/v1/cancer_type_aliases?select=module_cancer_code&is_active=eq.true`, { headers: getHeaders() }),
                // NEW: cases currently parked waiting for a human to review
                // the freshly-extracted document (case_status = 'PENDING',
                // so the READY_TO_SUBMIT query above never sees them).
                axios.get(`${SUPABASE_URL}/rest/v1/decree_request_attempts?select=id,case_id,pipeline_state&document_review_status=eq.pending_review&order=created_at.desc`, { headers: getHeaders() }),
            ]);
            const rawCases = casesRes.data || [];
            const reviewAttempts = reviewAttemptsRes.data || [];

            smcRequirementsByCase = new Map();
            (reqRes.data || []).forEach(r => {
                if (!smcRequirementsByCase.has(r.case_id)) smcRequirementsByCase.set(r.case_id, []);
                smcRequirementsByCase.get(r.case_id).push(r.requirement_text);
            });
            smcCancerAliases = new Set((aliasRes.data || []).map(a => a.module_cancer_code));

            if (!rawCases.length && !reviewAttempts.length) {
                smcCaseRows = [];
                smcReviewRows = [];
                renderSmcSubmissionPanel();
                return;
            }

            // Cases behind the pending-review attempts aren't in rawCases
            // (they're case_status = 'PENDING', excluded by that query) —
            // fetch them separately so review rows can show a name/plan too.
            const reviewCaseIds = [...new Set(reviewAttempts.map(a => a.case_id).filter(Boolean))];
            const reviewCasesRes = reviewCaseIds.length
                ? await axios.get(`${SUPABASE_URL}/rest/v1/decree_request_cases?select=*&id=in.(${reviewCaseIds.join(',')})`, { headers: getHeaders() })
                : { data: [] };
            const reviewCaseById = Object.fromEntries((reviewCasesRes.data || []).map(c => [c.id, c]));

            const patientIds = [...new Set([
                ...rawCases.map(c => c.patient_id),
                ...Object.values(reviewCaseById).map(c => c.patient_id),
            ].filter(Boolean))];
            const officialPlanIds = [...new Set(rawCases.filter(c => c.plan_source === 'OFFICIAL').map(c => c.treatment_plan_id).filter(Boolean))];
            const customPlanIds = [...new Set(rawCases.filter(c => c.plan_source !== 'OFFICIAL').map(c => c.custom_treatment_plan_id).filter(Boolean))];

            const [patientsRes, officialRes, customRes] = await Promise.all([
                patientIds.length ? axios.get(`${SUPABASE_URL}/rest/v1/patients?select=id,name,national_id,patient_file_number&id=in.(${patientIds.join(',')})`, { headers: getHeaders() }) : Promise.resolve({ data: [] }),
                officialPlanIds.length ? axios.get(`${SUPABASE_URL}/rest/v1/decree_treatment_plans?select=id,reception_display_name,mdt_treatment_plan_text,website_submission_treatment_plan&id=in.(${officialPlanIds.join(',')})`, { headers: getHeaders() }) : Promise.resolve({ data: [] }),
                customPlanIds.length ? axios.get(`${SUPABASE_URL}/rest/v1/decree_custom_treatment_plans?select=id,reception_display_name,mdt_treatment_plan_text,website_submission_treatment_plan&id=in.(${customPlanIds.join(',')})`, { headers: getHeaders() }) : Promise.resolve({ data: [] }),
            ]);

            const patientById = Object.fromEntries((patientsRes.data || []).map(p => [p.id, p]));
            const officialPlanById = Object.fromEntries((officialRes.data || []).map(p => [p.id, p]));
            const customPlanById = Object.fromEntries((customRes.data || []).map(p => [p.id, p]));

            // NEW: build the review-queue rows — one per pending_review
            // attempt, carrying exactly what DocumentReview.mount() needs
            // (caseId, reviewUrl, nationalId) plus display fields.
            smcReviewRows = reviewAttempts.map(a => {
                const c = reviewCaseById[a.case_id];
                const patient = c ? patientById[c.patient_id] : null;
                const pipelineState = (typeof a.pipeline_state === 'string')
                    ? (() => { try { return JSON.parse(a.pipeline_state); } catch (_) { return {}; } })()
                    : (a.pipeline_state || {});
                return {
                    attemptId: a.id,
                    caseId: a.case_id,
                    patientName: patient?.name || (c ? `مريض #${c.patient_id}` : `طلب #${a.case_id}`),
                    patientFileNumber: patient?.patient_file_number || '',
                    nationalId: patient?.national_id || '',
                    tumorType: c?.tumor_type || '',
                    reviewUrl: pipelineState.review_url || null,
                    preRequestId: pipelineState.pre_request_id || '',
                };
            }).filter(r => r.reviewUrl); // no review_url means nothing to mount yet — shouldn't happen, but don't render a dead button if it does

            smcCaseRows = rawCases.map(c => {
                const patient = patientById[c.patient_id];
                const plan = c.plan_source === 'OFFICIAL' ? officialPlanById[c.treatment_plan_id] : customPlanById[c.custom_treatment_plan_id];
                const planText = plan ? (plan.mdt_treatment_plan_text || plan.website_submission_treatment_plan || '') : '';

                const issues = [];
                if (!patient) issues.push('لم يتم العثور على بيانات المريض المرتبط بهذا الطلب — تحقق من ربط الطلب بالمريض الصحيح.');
                if (!c.tumor_type) issues.push('لم يتم تحديد نوع الورم لهذا الطلب — عدّل الطلب وحدد نوع الورم.');
                else if (!smcCancerAliases.has(c.tumor_type)) issues.push(`نوع الورم "${escapeHtml(TUMOR_TYPE_LABELS.get(c.tumor_type) || c.tumor_type)}" غير مربوط بعد بأنواع الأورام التي يستخدمها السكربت — يحتاج أحد المسؤولين لربطه من إعدادات أنواع الأورام قبل أن يمكن إرساله.`);
                if (!plan) issues.push('لا توجد خطة علاجية مرتبطة بهذا الطلب — أضف خطة علاجية قبل الإرسال.');
                else if (!planText.trim()) issues.push('الخطة العلاجية المرتبطة بهذا الطلب لا تحتوي على نص — أكمل نص الخطة قبل الإرسال.');

                return {
                    ...c,
                    patientName: patient?.name || `مريض #${c.patient_id}`,
                    patientFileNumber: patient?.patient_file_number || '',
                    planName: plan?.reception_display_name || 'بلا خطة',
                    issues,
                    openRequirements: smcRequirementsByCase.get(c.id) || [],
                    ready: issues.length === 0,
                };
            });
            renderSmcSubmissionPanel();
        } catch (error) {
            const root2 = getSection()?.querySelector('#smcResults');
            if (root2) root2.innerHTML = `<div class="p-4 rounded-lg bg-amber-50 border border-amber-200 text-amber-800">تعذر تحميل قائمة الإرسال. تأكد من تشغيل SQL الخاص بجداول cancer_type_aliases / decree_request_requirements. ${escapeHtml(error.response?.data?.message || error.message)}</div>`;
        }
    }

    function clearSmcMessage() {
        const el = getSection()?.querySelector('#smcMessage');
        if (el) { el.className = 'hidden p-3 rounded-lg mb-3'; el.innerHTML = ''; }
    }

    function showSmcMessage(html, kind) {
        const el = getSection()?.querySelector('#smcMessage');
        if (!el) return;
        const classes = {
            success: 'p-3 rounded-lg mb-3 bg-emerald-50 border border-emerald-200 text-emerald-800',
            partial: 'p-3 rounded-lg mb-3 bg-amber-50 border border-amber-200 text-amber-800',
            error: 'p-3 rounded-lg mb-3 bg-rose-50 border border-rose-200 text-rose-800',
        };
        el.className = classes[kind] || classes.partial;
        el.innerHTML = html;
    }

    // NEW: separate card for the review queue, rendered above the normal
    // ready/blocked list. Kept as its own root (#smcReviewResults) so
    // refreshing one doesn't have to re-render the other.
    function renderSmcReviewQueue() {
        const root = getSection()?.querySelector('#smcReviewResults');
        const wrap = getSection()?.querySelector('#smcReviewSection');
        if (!root || !wrap) return;
        if (!smcReviewRows.length) { wrap.classList.add('hidden'); root.innerHTML = ''; return; }
        wrap.classList.remove('hidden');
        root.innerHTML = smcReviewRows.map(r => `
            <div class="dre-card p-4 mb-2 flex items-center justify-between gap-3 flex-wrap" style="background:#eff6ff;">
                <div class="flex-1 min-w-[240px]">
                    <div class="font-bold text-slate-800">${escapeHtml(r.patientName)}${r.patientFileNumber ? ` <span class="dre-muted font-normal">· ملف ${escapeHtml(r.patientFileNumber)}</span>` : ''}</div>
                    <div class="text-xs text-slate-400 mt-0.5">${escapeHtml(TUMOR_TYPE_LABELS.get(r.tumorType) || r.tumorType || '')}${r.preRequestId ? ` · طلب MDT رقم ${escapeHtml(r.preRequestId)}` : ''}</div>
                </div>
                <button data-action="smc-review-one" data-case-id="${Number(r.caseId)}" class="px-3 py-1.5 rounded-lg text-sm bg-indigo-600 text-white hover:bg-indigo-700">
                    <i class="ri-file-search-line"></i> مراجعة المستند
                </button>
            </div>
        `).join('');
    }

    function closeReviewModal() {
        const el = document.getElementById('smcReviewModal');
        if (el) el.remove();
    }

    async function openReviewModal(caseId) {
        const row = smcReviewRows.find(r => Number(r.caseId) === Number(caseId));
        if (!row) { toast('تعذر العثور على بيانات هذا الطلب — حدّث القائمة وحاول مرة أخرى.', 'error'); return; }

        closeReviewModal();
        const overlay = document.createElement('div');
        overlay.id = 'smcReviewModal';
        overlay.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.6);z-index:9999;display:flex;align-items:center;justify-content:center;padding:16px;';
        overlay.innerHTML = `
            <div class="dre-card" style="width:96vw;height:92vh;max-width:1600px;background:#fff;position:relative;display:flex;flex-direction:column;padding:14px;">
                <button id="smcReviewClose" style="position:absolute;top:10px;left:10px;z-index:1;" class="px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-600"><i class="ri-close-line"></i></button>
                <div id="smcReviewMountPoint" style="flex:1;min-height:0;"><div class="text-center text-slate-400 py-10">جارِ التحميل…</div></div>
            </div>`;
        document.body.appendChild(overlay);
        overlay.addEventListener('click', (e) => { if (e.target === overlay) closeReviewModal(); });
        overlay.querySelector('#smcReviewClose').addEventListener('click', closeReviewModal);

        try {
            await ensureDocReviewDeps();
        } catch (e) {
            overlay.querySelector('#smcReviewMountPoint').innerHTML =
                `<div class="p-4 rounded-lg bg-rose-50 border border-rose-200 text-rose-800">${escapeHtml(e.message)}</div>`;
            return;
        }

        global.DocumentReview.mount(overlay.querySelector('#smcReviewMountPoint'), {
            caseId: row.caseId,
            reviewUrl: row.reviewUrl,
            nationalId: row.nationalId,
            onApproved: () => {
                closeReviewModal();
                finalizeAfterApproval(row.caseId);
            },
        });
    }

    // Called right after document-review.js's own uploadAndApprove()
    // succeeds (document_review_status is already 'approved' server-side
    // at this point) — fires the SAME phase="finalize" call the module's
    // "موافقة ومتابعة" button was always meant to make, then refreshes
    // both lists so the case reappears as submitted once the run lands.
    async function finalizeAfterApproval(caseId) {
        if (smcFinalizing) return;
        smcFinalizing = true;
        showSmcMessage('تمت الموافقة على المستند — جارٍ بدء التوقيع والتقديم على موقع المجالس الطبيه…', 'partial');
        try {
            const res = await axios.post(
                `${SUPABASE_URL}/functions/v1/submit-decree-requests`,
                { phase: 'finalize', case_ids: [Number(caseId)] },
                { headers: getHeaders() },
            );
            showSmcMessage(`<strong>تم بدء التوقيع والتقديم.</strong> ${escapeHtml(res.data?.message || 'حدّث القائمة خلال دقيقة لمتابعة النتيجة.')}`, 'success');
            toast('تم بدء إكمال الطلب بعد الموافقة على المستند', 'success');
        } catch (error) {
            showSmcMessage(`تعذر بدء التوقيع والتقديم بعد الموافقة: ${escapeHtml(error.response?.data?.error || error.message)}. المستند معتمد بالفعل — يمكنك إعادة المحاولة من نفس الطلب.`, 'error');
        } finally {
            smcFinalizing = false;
            setTimeout(loadSmcSubmissionData, 8000);
            setTimeout(loadSmcSubmissionData, 30000);
        }
    }

    function renderSmcSubmissionPanel() {
        renderSmcReviewQueue();
        const root = getSection()?.querySelector('#smcResults');
        const summaryEl = getSection()?.querySelector('#smcSummary');
        const submitBtn = getSection()?.querySelector('#smcSubmitReadyBtn');
        if (!root) return;
        const readyCount = smcCaseRows.filter(r => r.ready).length;
        const blockedCount = smcCaseRows.length - readyCount;
        if (summaryEl) {
            summaryEl.textContent = smcCaseRows.length
                ? `${smcCaseRows.length} طلب بحالة "جاهز للتقديم" · ${readyCount} جاهز فعلياً للإرسال${blockedCount ? ` · ${blockedCount} يحتاج مراجعة قبل الإرسال` : ''}`
                : 'لا توجد طلبات بحالة "جاهز للتقديم" حالياً.';
        }
        if (submitBtn) submitBtn.disabled = readyCount === 0 || smcSending;
        if (!smcCaseRows.length) {
            root.innerHTML = '<div class="text-center text-slate-400 py-10">لا توجد طلبات جاهزة للمراجعة الآن.</div>';
            return;
        }
        root.innerHTML = smcCaseRows.map(r => `
            <div class="dre-card p-4 mb-2 flex items-start justify-between gap-3 flex-wrap ${r.ready ? '' : 'border-amber-300'}" style="${r.ready ? '' : 'background:#fffbeb;'}">
                <div class="flex-1 min-w-[240px]">
                    <div class="font-bold text-slate-800">${escapeHtml(r.patientName)}${r.patientFileNumber ? ` <span class="dre-muted font-normal">· ملف ${escapeHtml(r.patientFileNumber)}</span>` : ''}</div>
                    <div class="text-sm text-slate-600 mt-0.5">${escapeHtml(r.planName)}</div>
                    <div class="text-xs text-slate-400 mt-0.5">${escapeHtml(TUMOR_TYPE_LABELS.get(r.tumor_type) || r.tumor_type || 'بلا نوع ورم محدد')}</div>
                    ${r.issues.length ? `<div class="mt-2 space-y-1">${r.issues.map(i => `<div class="text-xs text-amber-800 bg-amber-100 rounded px-2 py-1"><i class="ri-error-warning-line"></i> ${escapeHtml(i)}</div>`).join('')}</div>` : ''}
                    ${r.openRequirements.length ? `<div class="mt-2 space-y-1">${r.openRequirements.map(t => `<div class="text-xs text-rose-800 bg-rose-100 rounded px-2 py-1"><i class="ri-close-circle-line"></i> محاولة سابقة فشلت: ${escapeHtml(t)}</div>`).join('')}</div>` : ''}
                </div>
                <div class="flex flex-col items-end gap-2">
                    ${r.ready ? `<span class="dre-status dre-status-ready">جاهز للإرسال</span>` : `<span class="dre-status dre-status-open">يحتاج مراجعة</span>`}
                    <button data-action="smc-send-one" data-case-id="${Number(r.id)}" ${r.ready ? '' : 'disabled'} class="px-3 py-1.5 rounded-lg text-sm bg-sky-600 text-white hover:bg-sky-700 disabled:opacity-40 disabled:cursor-not-allowed"><i class="ri-send-plane-line"></i> إرسال هذا الطلب</button>
                </div>
            </div>
        `).join('');
    }

    async function submitToSmc(caseIds) {
        if (smcSending) return;
        const targetIds = (caseIds && caseIds.length) ? caseIds : smcCaseRows.filter(r => r.ready).map(r => Number(r.id));
        if (!targetIds.length) { showSmcMessage('لا توجد طلبات جاهزة للإرسال الآن — راجع رسائل التنبيه أعلاه لمعرفة سبب عدم الجاهزية.', 'partial'); return; }

        const confirmed = global.confirm(
            `سيتم إرسال ${targetIds.length} طلب${targetIds.length > 1 ? '(ات)' : ''} فعلياً إلى موقع المجالس الطبيه الآن.\n` +
            `هذا إجراء حقيقي على موقع المجالس الطبيه ولا يمكن التراجع عنه بعد الإرسال.\n` +
            `تأكد أنك راجعت بيانات كل طلب أعلاه قبل المتابعة.\n\nهل تريد المتابعة؟`
        );
        if (!confirmed) return;

        smcSending = true;
        const submitBtn = getSection()?.querySelector('#smcSubmitReadyBtn');
        if (submitBtn) submitBtn.disabled = true;
        showSmcMessage('جارٍ بدء الإرسال إلى موقع المجالس الطبيه — المعالجة الفعلية قد تستغرق بضع دقائق (تصفح الموقع وإنشاء ملفات PDF لكل طلب). لا تغلق الصفحة؛ ستتحدث حالة كل طلب هنا تلقائياً.', 'partial');

        try {
            const res = await axios.post(`${SUPABASE_URL}/functions/v1/submit-decree-requests`, { case_ids: targetIds }, { headers: getHeaders() });
            showSmcMessage(`<strong>تم بدء الإرسال.</strong> ${escapeHtml(res.data?.message || 'سيتم تحديث حالة كل طلب تلقائياً عند انتهاء المعالجة.')}`, 'success');
            toast('تم إرسال أمر البدء إلى GitHub Actions', 'success');
            setTimeout(loadSmcSubmissionData, 8000);
            setTimeout(loadSmcSubmissionData, 30000);
        } catch (error) {
            showSmcMessage(`تعذر بدء الإرسال: ${escapeHtml(error.response?.data?.error || error.message)}. لم يتم تغيير أي طلب — يمكنك المحاولة مرة أخرى.`, 'error');
        } finally {
            smcSending = false;
            if (submitBtn) submitBtn.disabled = smcCaseRows.filter(r => r.ready).length === 0;
        }
    }

    // ─── entry point (called by loader.js on navigation to this tab) ──────
    global.loadSmcSubmissions = async function loadSmcSubmissions() {
        const section = ensureSection();
        if (!section) {
            console.warn('[smc-submissions] could not find/create a container for #smcSubmissionsSection.');
            return;
        }
        section.classList.remove('hidden');

        const role = await getRoleName();
        if (!ALLOWED_ROLES.includes(role)) {
            section.innerHTML = `
                <div class="p-6 rounded-xl border-2 border-rose-300 bg-rose-50 text-rose-800">
                    <i class="ri-shield-cross-line text-lg"></i>
                    هذه الصفحة متاحة للمشرفين (admin) فقط.
                </div>`;
            return;
        }

        if (!initialized) {
            renderShell(section);
            initialized = true;
        }
        await loadSmcSubmissionData();
    };

    console.log('✅ SMC submissions module loaded');
})(window);