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
    }

    // ─── data + submission logic (unchanged from the original tab) ────────
    async function loadSmcSubmissionData() {
        const root = getSection()?.querySelector('#smcResults');
        if (root) root.innerHTML = '<div class="text-center text-slate-400 py-10">جارٍ التحميل...</div>';
        clearSmcMessage();
        try {
            const [casesRes, reqRes, aliasRes] = await Promise.all([
                axios.get(`${SUPABASE_URL}/rest/v1/decree_request_cases?select=*&case_status=eq.READY_TO_SUBMIT&order=created_at.asc`, { headers: getHeaders() }),
                axios.get(`${SUPABASE_URL}/rest/v1/decree_request_requirements?select=case_id,requirement_text,created_at&status=eq.OPEN&order=created_at.desc`, { headers: getHeaders() }),
                axios.get(`${SUPABASE_URL}/rest/v1/cancer_type_aliases?select=module_cancer_code&is_active=eq.true`, { headers: getHeaders() }),
            ]);
            const rawCases = casesRes.data || [];

            smcRequirementsByCase = new Map();
            (reqRes.data || []).forEach(r => {
                if (!smcRequirementsByCase.has(r.case_id)) smcRequirementsByCase.set(r.case_id, []);
                smcRequirementsByCase.get(r.case_id).push(r.requirement_text);
            });
            smcCancerAliases = new Set((aliasRes.data || []).map(a => a.module_cancer_code));

            if (!rawCases.length) {
                smcCaseRows = [];
                renderSmcSubmissionPanel();
                return;
            }

            const patientIds = [...new Set(rawCases.map(c => c.patient_id).filter(Boolean))];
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

    function renderSmcSubmissionPanel() {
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