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
//   5. Two separate sources, as top-level tabs: requests created in the
//      decree-requests module, and requests created from the revenue module
//      (recognised through revenue_entries.decree_request_case_id — see
//      SMC_LINK_SQL). Revenue entries that have no request yet can be IMPORTED
//      (openRevenueImport): real cases are created through the same RPC the
//      decree-requests module uses, then link back to the revenue row.
//      Same-patient + same-plan requests are flagged as possible duplicates.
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
    const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
    const ALLOWED_ROLES = ['admin'];

    // Supabase/PostgREST enforces its OWN server-side row cap (project
    // Settings -> API -> "Max Rows", default 1000) on every request,
    // completely independent of the `?limit=` query param — a request for
    // limit=20000 against a project still capped at 1000 silently comes
    // back with only the first 1000 rows and no error. This file used to
    // route large fetches through `global.fetchAllPages(url, headers,
    // limit)`, assuming it was the same battle-tested pagination helper
    // decree-request-entry.js uses for its own catalog load — but that
    // file's actual helper is a DIFFERENT, local, non-global function
    // (`fetchAllRows`, scoped to that file only), so `global.fetchAllPages`
    // was an unverified assumption, not a shared helper. If it doesn't
    // exist (or behaves differently than assumed), every "large fetch"
    // here silently fell back to the same capped axios.get(...&limit=...)
    // this was meant to fix. Ported directly here instead, so the fix
    // doesn't depend on anything outside this file: pages with the Range
    // header and reads Content-Range to know when it's done, exactly like
    // decree-request-entry.js's fetchAllRows().
    async function fetchAllRows(url, chunkSize = 1000) {
        // EGRESS FIX: pages with ?limit=&offset= QUERY PARAMS, not a `Range`
        // header. Any request carrying a Range header makes the browser send
        // "Accept-Encoding: identity", which switches gzip OFF — every page
        // used to come back at full size (roughly 13x larger on the wire),
        // and that was the main thing exhausting Supabase's egress quota.
        // Query-param paging keeps gzip on. The REAL total still comes from
        // Content-Range (Prefer: count=exact, first page only), and the
        // offset advances by the rows actually received, so a server-side
        // max-rows cap below chunkSize can never silently truncate results.
        const clean = String(url)
            .replace(/([?&])(limit|offset)=\d+/g, '$1')
            .replace(/&&+/g, '&').replace('?&', '?').replace(/[?&]+$/, '');
        const sep = clean.includes('?') ? '&' : '?';
        let offset = 0, rows = [], total = null;
        for (;;) {
            const headers = offset === 0 ? { ...getHeaders(), Prefer: 'count=exact' } : getHeaders();
            const response = await axios.get(`${clean}${sep}limit=${chunkSize}&offset=${offset}`, { headers });
            const page = response.data || [];
            rows = rows.concat(page);
            if (offset === 0) {
                const cr = response.headers?.['content-range']; // "start-end/total"
                const t = cr && cr.includes('/') ? parseInt(cr.split('/')[1], 10) : NaN;
                total = Number.isFinite(t) ? t : null;
            }
            if (!page.length) break;
            offset += page.length;
            if (total != null && rows.length >= total) break;
            if (offset > 50000) break; // sanity guard against a runaway loop
        }
        return rows;
    }


    // EGRESS FIX: the active plan catalog (~2,300 rows, ~1 MB of JSON) was being
    // re-downloaded in full on EVERY open / refresh of this tab. It changes
    // rarely, so keep it for 10 minutes per browser tab (sessionStorage).
    // The "تحديث القائمة" button clears it, so a manual refresh is always fresh.
    const SMC_CATALOG_TTL_MS = 10 * 60 * 1000;
    function smcCachedCatalog(url) {
        const load = () => fetchAllRows(url);
        return typeof global.getCachedReferenceData === 'function'
            ? global.getCachedReferenceData('smc_official_plan_catalog', load, SMC_CATALOG_TTL_MS)
            : load();
    }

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
        ['OVARIAN_CANCER', 'سرطان المبيض'],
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
    // What to SHOW as a case's cancer type: the patient's actual cancer type
    // (decree-request-entry.js always stores the plans-table cancer_type_group
    // text in tumor_type_custom), not the coarse legacy code label — so
    // OTHER_ONCOLOGY cases show e.g. "لوكيميا" instead of "ورم أخر بالأورام".
    function smcCancerTypeText(code, custom) {
        const c = String(custom || '').replace(/\s+/g, ' ').trim();
        return c || TUMOR_TYPE_LABELS.get(code) || code || '';
    }

    // ─── error-tab classification ──────────────────────────────────────
    // A case with an OPEN decree_request_requirements row (i.e. it was
    // actually run once already and came back with an error) is pulled
    // OUT of the plain "ready to submit, never attempted" list and
    // routed into one of these dedicated tabs instead, based on which
    // known failure signature its requirement_text matches. Matching is
    // done against stable substrings of the message (never the dynamic
    // parts — patient id, MDT number, pre_request_id — which differ per
    // row), so it keeps matching even as those numbers change.
    // Order matters: the first matching entry wins, checked top to bottom.
    // «تنبيه قبل الإرسال»: topup_gate.py (python) holds a top-up retry back the FIRST time when something is missing (invoices, cycle
    // counts, a manual SMC request, an uncorrected ID card ...) and writes an open requirement that starts with this text. It is a
    // WARNING, not a failure: pressing «إرسال» again shows it, and when the user confirms with OK the page writes a row into
    // topup_gate_acks and the request is sent anyway (see submitToSmc / collectGateWarnings).
    const GATE_WARN_RE = /^\s*تنبيه قبل الإرسال:/;
    const GATE_WARN_HELP_CUT = ' — إن رأيت أنه لا يمنع الإرسال';   // the python text appends a how-to sentence after this: the page shows its own
    // Same wording as ID_CARD_WARNING in topup_gate.py / decree-topup.js. Shown BEFORE the first send for an ID-card letter whose
    // card has not been corrected, so one OK is enough.
    const ID_CARD_WARNING = 'بطاقة الرقم القومي الجديدة يجب أن تُضاف عبر «ملف المريض». فحص بطاقة الخطابات الإدارية يقرأ سجل الإضافات، '
        + 'والبطاقة التي تُعتمد عبر «إرسال طلبات SMC» فقط لا تُسجَّل فيه فيبقى الخطاب بانتظار البطاقة. '
        + 'إن أرسلت الآن فسيُرسل الطلب بملف المريض كما هو دون ضمان وجود البطاقة الجديدة فيه.';
    const NO_PATIENT_FILE_RE = /لا يوجد ملف لهذا المريض في الأرشيف الدائم|لم يتم العثور على مستند المريض لا في الأرشيف الدائم|لم يُعثر على مستند المريض/;
    const SMC_ERROR_TABS = [
        {
            key: 'gate_warning',
            label: 'تنبيهات قبل الإرسال (يمكن الإرسال بعد الموافقة)',
            icon: 'ri-alert-line',
            match: (text) => GATE_WARN_RE.test(text),
        },
        {
            // the MDT was already created but the patient has no file anywhere: start the file from «ملف المريض» (scanned papers), then resend
            key: 'no_patient_file',
            label: 'لا يوجد ملف للمريض (ابدأ الملف ثم أعد الإرسال)',
            icon: 'ri-folder-warning-line',
            match: (text) => NO_PATIENT_FILE_RE.test(text),
        },
        {
            key: 'max_open_requests',
            label: 'وصل الحد الأقصى للطلبات المفتوحة',
            icon: 'ri-lock-2-line',
            match: (text) => /max-open-requests limit|MaxNumberOfRequestsReached/i.test(text),
        },
        {
            key: 'no_patient_data',
            label: 'تعذر إيجاد بيانات المريض',
            icon: 'ri-user-search-line',
            match: (text) => /SearchSSN returned no patient data|PreRequest\/SearchSSN/i.test(text),
        },
        {
            key: 'session_expired',
            label: 'انتهت الجلسة أثناء التوقيع',
            icon: 'ri-refresh-line',
            match: (text) => /gave up after \d+ reconnect attempts|logged-out SMC page|session expired/i.test(text),
        },
    ];
    // Catch-all for any OPEN requirement whose text doesn't match one of
    // the three known signatures above — keeps an unrecognized failure
    // visible in its own tab instead of it silently staying mixed into
    // the "no prior error" ready list (which is the exact thing this
    // whole change is meant to prevent).
    const SMC_OTHER_ERRORS_TAB = { key: 'other_errors', label: 'أخطاء أخرى', icon: 'ri-error-warning-line' };
    // «يحتاج معالجة في وحدة الخطابات الإدارية»: the patient has an OPEN administrative letter for the SAME plan that nobody has worked
    // yet in decree-topup.js (not linked to any request, not covered/superseded). topup_gate.py / the edge gate refuse to send such a
    // request, so it is moved out of the plain ready list BEFORE the first send (it used to move only after a failed attempt, and
    // only when the gate wrote a requirement). Cleared automatically once the letter is linked to the request (or closed) in the top-up module.
    const SMC_ALL_TAB = { key: 'all', label: 'الكل (كل التبويبات)', icon: 'ri-stack-line' };
    const SMC_TOPUP_TAB = { key: 'needs_topup', label: 'يحتاج معالجة في وحدة الخطابات الإدارية', icon: 'ri-mail-forbid-line' };

    // Returns the tab key a case row belongs in based on its
    // openRequirements text, or null if it has no prior error at all
    // (i.e. it genuinely belongs in the plain "ready to submit" tab).
    function classifySmcErrorTab(openRequirements) {
        const texts = openRequirements || [];
        if (!texts.length) return null;
        // FIXED: only the MOST RECENT open requirement decides the tab.
        // texts[0] is the latest one because loadSmcSubmissionData()
        // fetches decree_request_requirements ordered by
        // created_at.desc, so per-case arrays come out newest-first.
        // The old code looped over every open requirement (oldest
        // included) and returned the first one that matched a known
        // signature — so a case whose newest failure was a NEW/
        // unrecognized reason kept getting classified under an older,
        // already-open requirement's tab as long as that older one
        // matched something in SMC_ERROR_TABS. That's exactly why a
        // case would log the new error but never actually move: an
        // older still-open requirement (never closed) was winning the
        // match. Now only the latest requirement's text is checked —
        // if it matches a known signature it goes there, otherwise it
        // goes straight to "other_errors" (not to any older match).
        const latest = texts[0];
        const hit = SMC_ERROR_TABS.find(t => t.match(latest));
        return hit ? hit.key : SMC_OTHER_ERRORS_TAB.key;
    }

    // ─── failure-message translation (concise, unambiguous Arabic) ─────────
    // The Python pipeline (Unified_Decree_Submission_Pipeline.py,
    // decree_common.py, decree_submission_prepare/finalize.py) stores its
    // failure reason in decree_request_requirements.requirement_text —
    // either raw English exception text written for developers, or long
    // Arabic that wraps a raw "{exc}". That text is deliberately left
    // untouched in the database/scripts (it is the technical hint, and
    // classifySmcErrorTab() above matches against it). THIS layer only
    // changes what the operator SEES: each known signature is rewritten as
    // one short Arabic sentence stating (1) what happened and (2) what to
    // do. The dynamic numbers (MDT #, file size, codes) are kept. The
    // original text stays one click away under "التفاصيل الفنية".
    // Rules are checked top to bottom, first match wins — keep specific
    // rules above general ones. To support a new failure, add ONE rule.
    const SMC_AR_RE = /[\u0600-\u06FF]/;

    // MDT number found in a message (English "MDT #123" / "prid=123" /
    // "pre_request_id=123", or Arabic "MDT رقم 123" / "رقم مبدئي: 123").
    function smcMdtId(text) {
        const m = String(text).match(/MDT\s*(?:#|رقم)?\s*(\d{3,})|prid=(\d+)|pre_request_id=(\d+)|رقم مبدئي:\s*(\d+)/i);
        return m ? (m[1] || m[2] || m[3] || m[4] || '') : '';
    }
    // " (MDT #123)" — for sentences that don't already say "MDT" right before it.
    function smcMdtTag(text) { const id = smcMdtId(text); return id ? ` (MDT #${id})` : ''; }
    // " #123" — for sentences where the word MDT comes right before it.
    function smcMdtNo(text) { const id = smcMdtId(text); return id ? ` #${id}` : ''; }

    const SMC_STAGE_AR = [
        [/MDT reuse check/i, 'فحص MDT السابق'],
        [/MDT re-creation/i, 'إعادة إنشاء MDT'],
        [/MDT creation/i, 'إنشاء MDT'],
        [/MDT render\/sign/i, 'طباعة وتوقيع نموذج MDT'],
        [/UHI edit/i, 'تعديل بيانات التأمين وإعادة طباعة MDT'],
        [/Final upload/i, 'رفع الملف النهائي'],
    ];
    function smcStageAr(label) {
        const hit = SMC_STAGE_AR.find(([re]) => re.test(label));
        return hit ? hit[1] : label;
    }
    function smcCauseAr(inner) {
        if (/logged-out|session expired|login page|session was (not|rejected)/i.test(inner)) return 'انتهاء الجلسة';
        if (/timed out|timeout/i.test(inner)) return 'انتهاء مهلة تحميل الصفحة';
        return 'انقطاع الاتصال بالموقع';
    }

    const SMC_REQUIREMENT_RULES = [
        // a pre-send WARNING from topup_gate.py (not a failure): shown as-is without the "previous attempt failed" wording
        { re: GATE_WARN_RE, level: 'warn',
          build: (m, t) => { const body = t.replace(GATE_WARN_RE, '').trim(); const i = body.indexOf(GATE_WARN_HELP_CUT);
              return (i > 0 ? body.slice(0, i) : body) + ' — إن رأيت أنه لا يمنع الإرسال فاضغط «إرسال» ووافق على رسالة التنبيه وسيُرسل الطلب.'; } },
        // ── limits / duplicates on the SMC site ───────────────────────────
        { re: /max-open-requests limit|MaxNumberOfRequestsReached/i,
          build: (m, t) => `وصل المريض للحد الأقصى للطلبات المفتوحة على موقع SMC${smcMdtTag(t)}. تم إنشاء MDT بنجاح ولم يتأثر. أعد إرسال هذا الطلب لاحقاً بعد إغلاق أحد طلبات المريض المفتوحة الأخرى.` },
        { re: /PatientRequestAlreadyExist/i,
          build: (m, t) => `يوجد طلب مسجل بالفعل للمريض على موقع SMC مرتبط بهذا الـ MDT${smcMdtNo(t)} — غالباً تم إرساله سابقاً. تحقق من قائمة طلبات المريض على الموقع قبل إعادة الإرسال حتى لا يتكرر الطلب.` },
        { re: /no fallback diagnosis code left/i,
          build: () => 'للمريض طلبات مفتوحة بنفس التشخيص، وجُرّبت كل أكواد التشخيص البديلة دون جدوى. أعد الإرسال بعد إغلاق أحد طلباته المفتوحة.' },
        { re: /exempt from the re-coding fallback/i,
          build: (m, t) => {
              const code = (t.match(/diagnosis code (\S+) is exempt/i) || [])[1];
              return `للمريض طلب مفتوح بنفس التشخيص${code ? ` (${code})` : ''}، ولا يمكن تغيير كود التشخيص لهذا النوع. راجع طلبات المريض المفتوحة على موقع SMC.`;
          } },
        { re: /SMC rejected the upload of MDT/i,
          build: (m, t) => `رفض الموقع رفع الملف${smcMdtTag(t)}: للمريض طلب مفتوح بنفس التشخيص.` },
        { re: /Diagnosis code .* is not in SMC's diagnosis table/i,
          build: (m, t) => {
              const mm = t.match(/Diagnosis code '([^']*)'(?: \(([^)]*)\))?/);
              const code = mm ? mm[1] : '';
              const name = mm && mm[2] ? ` (${mm[2]})` : '';
              return `كود التشخيص ${code}${name} غير موجود في جدول تشخيصات الموقع، ولم يتم إنشاء MDT. صحّح كود التشخيص لنوع الورم هذا.`;
          } },

        // ── session / network ─────────────────────────────────────────────
        { re: /^\s*\[(.+?)\] gave up after (\d+) reconnect attempts:([\s\S]*)$/i,
          build: (m) => `فشل الاتصال بموقع SMC أثناء «${smcStageAr(m[1])}» بعد ${m[2]} محاولات إعادة اتصال (السبب المرجّح: ${smcCauseAr(m[3])}). أعد المحاولة.` },
        { re: /re-login failed after network interruption/i,
          build: () => 'تعذر تسجيل الدخول من جديد على موقع SMC بعد انقطاع الاتصال. أعد المحاولة.' },
        { re: /non-object JSON payload|desynced session/i,
          build: () => 'استجابة غير صالحة من الموقع (الجلسة غير متزامنة). أعد المحاولة وسيُعاد تسجيل الدخول تلقائياً.' },
        { re: /logged-out SMC|session expired/i,
          build: (m, t) => `انتهت جلسة الدخول على موقع SMC أثناء تجهيز نموذج MDT${smcMdtNo(t)}. أعد المحاولة.` },
        { re: /__RequestVerificationToken/i,
          build: () => 'تعذر قراءة رمز الأمان من صفحة الموقع (غالباً انتهت الجلسة). أعد المحاولة.' },

        // ── MDT form / print page ─────────────────────────────────────────
        { re: /also returned HTTP 404 on its print page/i,
          build: (m, t) => `نموذج الطباعة ما زال غير متاح (404) حتى بعد إنشاء MDT بديل أكثر من مرة${smcMdtTag(t)}. توقف النظام عن إعادة الإنشاء — راجع الطلب يدوياً على موقع SMC.` },
        { re: /cannot be replaced \(/i,
          build: (m, t) => `تعذر استبدال MDT${smcMdtNo(t)}: لا يوجد نص خطة علاجية محفوظ للطلب لإنشاء MDT جديد منه.` },
        { re: /Could not load Requests\/Create page/i,
          build: (m, t) => `تعذر فتح صفحة إنشاء الطلب${smcMdtTag(t)} — غالباً أُنشئ طلب على هذا الـ MDT من قبل، أو أن كود التشخيص غير معروف للموقع.` },
        { re: /Could not fetch MDT print page .*HTTP 404|no printable form/i,
          build: (m, t) => `نموذج MDT${smcMdtNo(t)} غير متاح للطباعة على الموقع (404).` },
        { re: /Could not fetch MDT print page .*HTTP (\d+)/i,
          build: (m, t) => `تعذر تحميل نموذج MDT${smcMdtNo(t)} من الموقع (HTTP ${m[1]}) — ستتم إعادة المحاولة تلقائياً.` },
        { re: /Chromium timed out/i,
          build: (m, t) => `انتهت مهلة تحويل نموذج MDT${smcMdtNo(t)} إلى PDF. أعد المحاولة.` },
        { re: /Chromium render failed/i,
          build: () => 'فشل تحويل نموذج MDT إلى PDF. أعد المحاولة.' },
        { re: /Could not load PreRequest\/(Create|Edit)/i,
          build: (m, t) => `تعذر تحميل صفحة ${m[1] === 'Edit' ? 'تعديل' : 'إنشاء'} MDT من الموقع${smcMdtTag(t)}. أعد المحاولة.` },

        // ── patient lookup / MDT creation ─────────────────────────────────
        { re: /SearchSSN returned no patient data|PreRequest\/SearchSSN/i,
          build: () => 'الموقع لم يُرجع بيانات لهذا الرقم القومي. تأكد من صحة الرقم القومي ومن تسجيل المريض على موقع SMC.' },
        { re: /Could not determine patient full name/i,
          build: () => 'تعذر تحديد اسم المريض من بيانات الموقع.' },
        { re: /Create did not return a request number/i,
          build: () => 'لم يُرجع الموقع رقم MDT بعد الإنشاء — غالباً فشل الإنشاء. أعد المحاولة، وإن تكرر بلّغ المسؤول.' },
        { re: /UHI-exclusion fallback failed/i,
          build: () => 'فشل تعديل بيانات التأمين (UHI) على MDT قبل إعادة طباعته.' },

        // ── final upload ──────────────────────────────────────────────────
        { re: /^\s*Upload validation errors:([\s\S]*)$/i,
          build: (m) => `رفض الموقع الملف المرفوع للأسباب التالية:${m[1].replace(/\s+/g, ' ')}` },
        { re: /Upload response looks like a login page/i,
          build: () => 'رفض الموقع رفع الملف لأن الجلسة انتهت. أعد المحاولة.' },
        { re: /did not confirm the request/i,
          build: (m, t) => {
              const size = (t.match(/PDF sent: ([\d.]+) MB/) || [])[1];
              return `لم يؤكد الموقع استلام الطلب بعد رفع الملف${size ? ` (حجم الملف ${size} MB)` : ''} ولم تظهر رسالة خطأ واضحة. تحقق من قائمة طلبات المريض على الموقع قبل إعادة الإرسال.`;
          } },
        { re: /Merged PDF is ([\d.]+) MB and could not be compressed under ([\d.]+) MB/i,
          build: (m) => `حجم الملف النهائي ${m[1]} MB وتعذر ضغطه تحت الحد المسموح (${m[2]} MB) — سيرفضه الموقع. قلّل حجم مستند المريض ثم أعد المحاولة.` },
        { re: /Merged PDF write failed|Re-merged PDF .* write failed/i,
          build: () => 'فشل تجميع ملف PDF النهائي (الملف غير موجود أو حجمه غير طبيعي). أعد المحاولة.' },

        // ── server set-up problems (not the operator's fault) ─────────────
        { re: /Amiri font not found/i,
          build: () => 'خط Amiri غير مثبت على خادم التنفيذ (GitHub Actions) — خطأ في الإعداد، بلّغ المسؤول.' },
        { re: /(Signature|Stamp) file not found/i,
          build: (m) => `ملف ${/signature/i.test(m[1]) ? 'التوقيع' : 'الختم'} غير موجود على خادم التنفيذ — خطأ في الإعداد، بلّغ المسؤول.` },

        // ── Arabic messages written by the scripts (shortened) ────────────
        { re: /^\s*فشل إنشاء طلب MDT — حاول مرة أخرى بعد قليل\.\s*\(([\s\S]*)\)\s*$/,
          build: (m) => `فشل إنشاء طلب MDT: ${smcInnerReason(m[1], 'سبب غير معروف — أعد المحاولة بعد قليل.')}` },
        { re: /^\s*(?:خطأ غير متوقع أثناء تجهيز هذا الطلب|حدث خطأ غير متوقع أثناء الإرسال)[^(]*\(([\s\S]*)\)\s*$/,
          build: (m) => `خطأ غير متوقع أثناء تجهيز الطلب: ${smcInnerReason(m[1], 'راجع الطلب يدوياً أو أعد المحاولة.')}` },
        { re: /^\s*تعذر تنزيل المستند المعتمد — ([\s\S]*)$/,
          build: (m) => `تعذر تنزيل المستند المعتمد من التخزين: ${smcInnerReason(m[1], 'أعد المحاولة.')}` },
        { re: /تعذر رفعه للمراجعة على Cloudflare R2/,
          build: () => 'تم استخراج مستند المريض لكن تعذر رفعه للمراجعة (Cloudflare R2). أعد المحاولة.' },
        { re: /ملف المريض محفوظ ومصنّف من قبل/, level: 'info',
          build: (m, t) => `بانتظار مراجعة الأوراق الجديدة فقط${smcMdtTag(t)}. راجعها ثم اضغط «موافقة ومتابعة».` },
        { re: /وتم استخراج مستند مريض جديد يحتاج مراجعة/, level: 'info',
          build: (m, t) => `بانتظار مراجعة مستند المريض${smcMdtTag(t)}. راجعه ثم اضغط «موافقة ومتابعة».` },
        { re: /^\s*لم يتم التعرف على نوع الورم "([^"]*)"/,
          build: (m) => `نوع الورم «${m[1]}» غير معرّف في النظام. أضفه في جدول cancer_type_aliases أو في قائمة الأنواع بالسكربت.` },
        { re: /^\s*لم يتم العثور على بيانات المريض \(id=(\d+)\)/,
          build: (m) => `بيانات المريض غير موجودة في النظام (id=${m[1]}) — لا يمكن تحديد الرقم القومي.` },
        { re: /^\s*فئة الطلب "([^"]*)" غير معروفة/,
          build: (m) => `فئة الطلب «${m[1]}» غير صالحة. المسموح: scan أو surgery أو فارغ (عادي).` },
        { re: /لا يوجد ملف لهذا المريض في الأرشيف الدائم/,
          build: (m, t) => `لا يوجد ملف لهذا المريض لا في الأرشيف الدائم ولا على موقع SMC. تم إنشاء MDT${smcMdtNo(t)} بالفعل — افتح «ملف المريض» وابدأ الملف من الأوراق الممسوحة ثم أعد الإرسال (سيُستخدم نفس الـ MDT).` },
        { re: /لم يتم العثور على مستند المريض لا في الأرشيف الدائم/,
          build: (m, t) => `لم يُعثر على مستند المريض (لا في الأرشيف الدائم ولا موقع SMC ولا أرشيف CMIS). تم إنشاء MDT${smcMdtNo(t)} بالفعل — أضف مستند المريض ثم أعد المحاولة.` },
        { re: /حالة مراجعة المستند الحالية هي/,
          build: () => 'لا يمكن إكمال الطلب — لم تتم الموافقة على مستنده بعد. وافق على المستند من الوحدة أولاً.' },
        { re: /pipeline_state فارغ/,
          build: () => 'لا توجد بيانات محفوظة لإكمال الطلب — أعد الإرسال من البداية.' },
        { re: /^\s*Submission failed at the sign\/report\/merge\/upload stage/i,
          build: () => 'فشل الطلب أثناء التوقيع أو التقرير أو الدمج أو الرفع دون تحديد السبب. أعد المحاولة.' },
    ];

    // Used by the Arabic "wrapper" rules above, whose text embeds a raw
    // "{exc}": translate the inner part if we know it, else the fallback.
    function smcInnerReason(inner, fallback) {
        const r = translateSmcRequirement(inner);
        return r.known ? r.text : fallback;
    }

    // Returns { text, level, known, changed }.
    //   known   - a rule matched (or it was already Arabic and left alone)
    //   changed - text differs from the original (show "التفاصيل الفنية")
    function translateSmcRequirement(raw) {
        const t = String(raw == null ? '' : raw).trim();
        for (const rule of SMC_REQUIREMENT_RULES) {
            const m = t.match(rule.re);
            if (m) return { text: rule.build(m, t), level: rule.level || 'error', known: true, changed: true };
        }
        if (SMC_AR_RE.test(t)) return { text: t, level: 'error', known: true, changed: false };
        return {
            text: 'حدث خطأ غير متوقع أثناء الإرسال. أعد المحاولة، وإن تكرر بلّغ المسؤول وأرفق «التفاصيل الفنية».',
            level: 'error', known: false, changed: !!t,
        };
    }

    // One failure/notice line, used by every list that shows open requirements.
    function renderSmcRequirementChip(raw) {
        const r = translateSmcRequirement(raw);
        const info = r.level === 'info';
        const warn = r.level === 'warn';
        const cls = info ? 'text-sky-800 bg-sky-100' : warn ? 'text-amber-900 bg-amber-100 border border-amber-300' : 'text-rose-800 bg-rose-100';
        const icon = info ? 'ri-information-line' : warn ? 'ri-alert-line' : 'ri-close-circle-line';
        const prefix = info ? '' : warn ? 'تنبيه: ' : 'محاولة سابقة فشلت: ';
        const details = r.changed
            ? `<details class="mt-1 opacity-70"><summary class="cursor-pointer">التفاصيل الفنية</summary><div dir="ltr" class="mt-1 font-mono text-left whitespace-pre-wrap break-words">${escapeHtml(String(raw))}</div></details>`
            : '';
        return `<div class="text-xs ${cls} rounded px-2 py-1"><i class="${icon}"></i> ${prefix}${escapeHtml(r.text)}${details}</div>`;
    }

    // Plain-text version (Excel exports).
    function smcRequirementPlainText(raw) { return translateSmcRequirement(raw).text; }

    // Arabic reason for "could not start the run" (edge function / GitHub
    // refused). index.ts passes GitHub's raw JSON body through on a refused
    // dispatch, so error.response.data.error is usually undefined and the
    // operator used to see axios's English "Request failed with status code 422".
    function smcStartErrorArabic(error) {
        const res = error && error.response;
        const d = res && res.data;
        const status = res && res.status;
        const msg = String((d && (d.error || d.message)) || (error && error.message) || '');
        if (d && d.error && SMC_AR_RE.test(d.error)) return d.error;             // already Arabic from the edge function
        if (!res) return 'تعذر الاتصال بالخادم. تحقق من الإنترنت ثم أعد المحاولة.';
        if (/requires exactly one case_id/i.test(msg)) return 'يجب اختيار طلب واحد فقط عند «موافقة ومتابعة».';
        if (/not configured/i.test(msg)) return 'إعدادات GitHub غير مكتملة في الـ Edge Function — بلّغ المسؤول.';
        if (/bad credentials|resource not accessible|personal access token/i.test(msg)) return 'رمز الوصول إلى GitHub غير صالح أو لا يملك صلاحية تشغيل الـ workflows — بلّغ المسؤول.';
        if (status === 401 || status === 403) return 'انتهت صلاحية تسجيل دخولك أو لا تملك الصلاحية. أعد تسجيل الدخول ثم حاول مجدداً.';
        if (status === 404) return 'لم يُعثر على ملف الـ workflow أو المستودع على GitHub — بلّغ المسؤول.';
        if (status === 422) return 'رفض GitHub تشغيل الـ workflow (غالباً الملف على GitHub لا يحتوي على المدخلات المطلوبة أو الفرع غير موجود) — بلّغ المسؤول.';
        if (status === 429) return 'عدد كبير من الطلبات خلال وقت قصير. انتظر قليلاً ثم أعد المحاولة.';
        return `خطأ غير متوقع من الخادم (${status}). أعد المحاولة، وإن تكرر بلّغ المسؤول.`;
    }


    // ─── pending top-up letters (decree-topup.js) ───────────────────────────
    // Same readiness rules as isReady()/isNoPrevious() in decree-topup.js — keep the two in step.
    const SMC_TOPUP_OPEN_EXCL = ['SUBMITTED', 'RESOLVED', 'WAIT_FOR_EXPIRY', 'DISMISSED'];
    const SMC_TOPUP_CONTINUOUS = ['hormonal', 'zoladex', 'hormonal_zoladex', 'tamoxifen', 'aromasin', 'tamoxifen_zoladex'];
    function smcTopupKind(c) { const k = (c && c.kind) || 'TOPUP'; return k === 'PREV_REPORT' ? 'PREV_INCLUSIVE' : k; }
    function smcTopupIsReady(c) {
        if (c.status === 'READY') return true;
        const kind = smcTopupKind(c);
        if (kind !== 'TOPUP' && kind !== 'PREV_INCLUSIVE') return false;
        const manual = ((c.manual_decree_numbers || []).length > 0) || ((c.manual_receipt_ids || []).length > 0);
        const noPrev = c.evidence_status === 'NO_PREVIOUS_DECREE' && c.lookup_status === 'DONE' && !manual
            && String(c.evidence_message || '').trim().startsWith('لا يوجد قرار سابق');
        if (noPrev) return kind !== 'PREV_INCLUSIVE';
        return (SMC_TOPUP_CONTINUOUS.includes(String(c.protocol_key || '').toLowerCase()) || kind === 'PREV_INCLUSIVE') && c.evidence_status === 'READY';
    }
    // «القرار السابق شامل» with NO earlier decree of the same plan: there is nothing to attach, so a request that already exists for the patient + plan
    // simply goes out as a NORMAL request (same rule as «إعادة الطلب كطلب عادي» in the top-up module). Such a letter is never a blocker.
    function smcTopupIsInclNoPrev(c) {
        if (smcTopupKind(c) !== 'PREV_INCLUSIVE') return false;
        const manual = ((c.manual_decree_numbers || []).length > 0) || ((c.manual_receipt_ids || []).length > 0);
        return c.evidence_status === 'NO_PREVIOUS_DECREE' && c.lookup_status === 'DONE' && !manual
            && String(c.evidence_message || '').trim().startsWith('لا يوجد قرار سابق');
    }
    const SMC_EVIDENCE_AR = { PENDING: 'الفواتير بانتظار الطلب', FETCHING: 'جارٍ طلب الفواتير', FAILED: 'فشل استخراج الفواتير', NEEDS_REVIEW: 'الفواتير تحتاج مراجعة',
        NEEDS_PROTOCOL: 'يلزم تحديد البروتوكول', REPORT_PENDING: 'بانتظار التقرير', NO_PREVIOUS_DECREE: 'لا يوجد قرار سابق' };
    const SMC_TOPUP_KIND_AR = { TOPUP: 'تجديد في نهاية المدة', PREV_INCLUSIVE: 'القرار السابق شامل', ID_CARD: 'بطاقة الرقم القومي' };

    // A letter that is ALREADY linked to a request but not complete yet (invoices not extracted / cycle counts missing): the edge gate
    // skips such a request with «تم تخطي N طلب ينتظر استكمال التجديد/الخطابات الإدارية». ID-card letters only warn, never block.
    function smcTopupLinkedIncomplete(k) {
        if (smcTopupKind(k) === 'ID_CARD') return false;
        if (smcTopupIsReady(k)) return false;
        const manual = ((k.manual_decree_numbers || []).length > 0) || ((k.manual_receipt_ids || []).length > 0);
        const noPrev = k.evidence_status === 'NO_PREVIOUS_DECREE' && k.lookup_status === 'DONE' && !manual
            && String(k.evidence_message || '').trim().startsWith('لا يوجد قرار سابق');
        if (noPrev) return false;            // no earlier decree: the request goes out normally
        return true;
    }
    const SMC_TOPUP_SELECT = 'id,kind,status,patient_id,plan_id,topup_case_id,request_number,resolved_by_case_id,evidence_status,evidence_message,lookup_status,protocol_key,manual_decree_numbers,manual_receipt_ids,id_fixed_at,detected_at,national_id,source_case_id';
    // ID-card letters only block / flag a request while they are RECENT and genuinely unresolved:
    //   - older than a month (by the letter's committee date, else the date the system detected it) -> ignored, it was long since handled;
    //   - id_fixed_at set (card corrected)                                                            -> ignored;
    //   - the patient has a National-ID page saved in «ملف المريض» at/after the letter date           -> ignored (even if the letter was not
    //     marked yet), and offered to «مزامنة البطاقات» so the top-up module catches up.
    const SMC_ID_LETTER_MAX_DAYS = 30;
    const SMC_ID_CODES = ['ID_FRONT', 'ID_BACK', 'ID_FRONT_BACK'];
    const smcCleanNid = (v) => String(v || '').replace(/[^a-zA-Z0-9]/g, '');
    async function smcFilterIdCardLetters(cands) {
        const idRows = cands.filter(k => smcTopupKind(k) === 'ID_CARD');
        smcIdCardPending = [];
        if (!idRows.length) return cands;
        const committee = new Map();                                  // source case id -> committee date of the letter
        try {
            const sids = [...new Set(idRows.map(k => Number(k.source_case_id)).filter(Number.isFinite))];
            for (let i = 0; i < sids.length; i += 100) {
                const res = await axios.get(`${SUPABASE_URL}/rest/v1/decree_smc_status_tracking?select=case_id,admin_letter_committee_date&case_id=in.(${sids.slice(i, i + 100).join(',')})`, { headers: getHeaders() });
                (res.data || []).forEach(t => { if (t.admin_letter_committee_date) committee.set(Number(t.case_id), t.admin_letter_committee_date); });
            }
        } catch (e) { console.warn('[smc-submissions] letter dates not loaded', e?.message || e); }
        const letterMs = (k) => { const d = Date.parse(committee.get(Number(k.source_case_id)) || k.detected_at || ''); return Number.isFinite(d) ? d : NaN; };
        const cutoff = Date.now() - SMC_ID_LETTER_MAX_DAYS * 86400000;
        const live = idRows.filter(k => !k.id_fixed_at && !(letterMs(k) < cutoff));
        const byNid = new Map();                                      // nid -> [{ id, at }] ID-card additions
        const rejected = new Map();                                   // candidate id -> Set of addition ids the user rejected («البطاقة غير سارية»)
        try {
            const nids = [...new Set(live.map(k => smcCleanNid(k.national_id)).filter(n => n.length >= 6))];
            for (let i = 0; i < nids.length; i += 50) {
                const res = await axios.get(`${SUPABASE_URL}/rest/v1/patient_document_additions?select=id,national_id,added_at,doc_codes&national_id=in.(${nids.slice(i, i + 50).join(',')})&order=added_at.desc&limit=2000`, { headers: getHeaders() });
                (res.data || []).forEach(a => {
                    if (!(Array.isArray(a.doc_codes) ? a.doc_codes : []).some(c => SMC_ID_CODES.includes(c))) return;
                    const n = smcCleanNid(a.national_id); if (!byNid.has(n)) byNid.set(n, []);
                    byNid.get(n).push({ id: String(a.id), at: Date.parse(a.added_at) });
                });
            }
            const lids = live.map(k => Number(k.id)).filter(Number.isFinite);
            for (let i = 0; i < lids.length; i += 100) {
                const res = await axios.get(`${SUPABASE_URL}/rest/v1/decree_topup_candidates?select=id,idcard_rejected_ids&id=in.(${lids.slice(i, i + 100).join(',')})`, { headers: getHeaders() });
                (res.data || []).forEach(r => rejected.set(Number(r.id), new Set((r.idcard_rejected_ids || []).map(String))));
            }
        } catch (e) { console.warn('[smc-submissions] patient-file additions not loaded', e?.message || e); }
        const drop = new Set();
        idRows.forEach(k => {
            const lm = letterMs(k);
            if (k.id_fixed_at || lm < cutoff) { drop.add(k); return; }
            const rej = rejected.get(Number(k.id)) || new Set();
            const dayStart = Number.isFinite(lm) ? Date.parse(new Date(lm).toISOString().slice(0, 10)) : NaN;   // the nightly job compares dates, not times
            const added = (byNid.get(smcCleanNid(k.national_id)) || []).some(a => !rej.has(a.id) && (!Number.isFinite(dayStart) || a.at >= dayStart));
            smcIdCardPending.push({ id: k.id, national_id: k.national_id, letterDate: Number.isFinite(lm) ? new Date(lm).toISOString() : null, added });
            if (added) drop.add(k);
        });
        return cands.filter(k => !drop.has(k));
    }
    let smcTopupSkippedIds = new Set();   // ids the edge function itself reported as skipped on the last send (when it reports them)

    // Best effort: any failure just leaves the map empty (nothing is hidden, the python gate still protects the send).
    async function loadSmcTopupBlocks(cases) {
        const map = new Map();
        const add = (caseId, k) => { const key = Number(caseId); if (!map.has(key)) map.set(key, []); map.get(key).push(k); };
        // 1) letters of the same patient + plan that nobody linked yet (still to be worked in the top-up module)
        try {
            const official = (cases || []).filter(c => c.plan_source === 'OFFICIAL' && c.treatment_plan_id && c.patient_id);
            const patientIds = [...new Set(official.map(c => Number(c.patient_id)))];
            const cands = [];
            for (let i = 0; i < patientIds.length; i += 100) {
                const chunk = patientIds.slice(i, i + 100);
                const res = await axios.get(`${SUPABASE_URL}/rest/v1/decree_topup_overview?select=${SMC_TOPUP_SELECT}`
                    + `&patient_id=in.(${chunk.join(',')})&topup_case_id=is.null&status=not.in.(${SMC_TOPUP_OPEN_EXCL.join(',')})`, { headers: getHeaders() });
                cands.push(...(res.data || []));
            }
            if (cands.length) { const kept = await smcFilterIdCardLetters(cands); cands.splice(0, cands.length, ...kept); }
            if (cands.length) {
                // letters already covered (a newer letter / a later final decree / a later request under review) need no request
                const covered = new Set();
                try {
                    const ids = cands.map(c => Number(c.id));
                    for (let i = 0; i < ids.length; i += 100) {
                        const res = await axios.get(`${SUPABASE_URL}/rest/v1/decree_topup_triage?select=candidate_id,triage&candidate_id=in.(${ids.slice(i, i + 100).join(',')})`, { headers: getHeaders() });
                        (res.data || []).forEach(t => { if (['SUPERSEDED', 'RESOLVED_FINAL', 'UNDER_REVIEW'].includes(t.triage)) covered.add(Number(t.candidate_id)); });
                    }
                } catch (e) { console.warn('[smc-submissions] triage not loaded', e?.message || e); }
                for (const c of official) {
                    cands.filter(k => Number(k.patient_id) === Number(c.patient_id) && Number(k.plan_id) === Number(c.treatment_plan_id)
                        && !k.resolved_by_case_id && !covered.has(Number(k.id)))
                        .forEach(k => add(c.id, { ...k, linked: false, ready: smcTopupIsReady(k) || smcTopupIsInclNoPrev(k), noPrev: smcTopupIsInclNoPrev(k) }));
                }
            }
        } catch (err) { console.warn('[smc-submissions] top-up lookup (unlinked) skipped', err?.message || err); }
        // 2) letters already LINKED to one of these requests whose top-up work is not complete
        try {
            const caseIds = [...new Set((cases || []).map(c => Number(c.id)).filter(Number.isFinite))];
            for (let i = 0; i < caseIds.length; i += 100) {
                const chunk = caseIds.slice(i, i + 100);
                const res = await axios.get(`${SUPABASE_URL}/rest/v1/decree_topup_overview?select=${SMC_TOPUP_SELECT}`
                    + `&topup_case_id=in.(${chunk.join(',')})&status=not.in.(${SMC_TOPUP_OPEN_EXCL.join(',')})`, { headers: getHeaders() });
                (res.data || []).forEach(k => { if (smcTopupLinkedIncomplete(k)) add(k.topup_case_id, { ...k, linked: true, ready: false }); });
            }
        } catch (err) { console.warn('[smc-submissions] top-up lookup (linked) skipped', err?.message || err); }
        // 3) anything the edge function reported as skipped on the last send, even if the lookups above did not catch it
        smcTopupSkippedIds.forEach(id => { if (!map.has(Number(id)) && (cases || []).some(c => Number(c.id) === Number(id))) add(id, { id: 0, kind: 'TOPUP', linked: true, ready: false, reported: true }); });
        // A letter that is already READY in the top-up module is DONE as far as handling goes: it must not hold the request in
        // «يحتاج معالجة في وحدة الخطابات». It is kept apart (smcTopupReadyByCase) so the row can offer «ربط بالخطاب الجاهز» and the send
        // links it automatically (otherwise the top-up module would later create a second request for the same letter).
        for (const [cid, list] of [...map.entries()]) {
            const readyOnes = list.filter(k => k.ready && !k.linked);
            if (!readyOnes.length) continue;
            smcTopupReadyByCase.set(cid, readyOnes);
            const rest = list.filter(k => !(k.ready && !k.linked));
            if (rest.length) map.set(cid, rest); else map.delete(cid);
        }
        return map;
    }

    // «مزامنة البطاقات»: ID-card letters of the patients on this screen whose card was already added in «ملف المريض» are marked fixed in the
    // top-up module (same RPC as «تم تصحيح البطاقة»), then the list reloads. Only these patients are read - no table scan, nothing in the background.
    let smcSyncingIds = false;
    async function syncSmcIdCards() {
        if (smcSyncingIds) return;
        if (!global.PatientFiles || !global.PatientFiles.syncIdCards) { toast('وحدة ملف المريض غير محمّلة — افتحها مرة من القائمة ثم أعد المحاولة.', 'error'); return; }
        smcSyncingIds = true;
        const btn = getSection()?.querySelector('#smcSyncIdBtn'); if (btn) btn.disabled = true;
        try {
            const res = smcIdCardPending.length ? await global.PatientFiles.syncIdCards(smcIdCardPending) : { fixed: [], notFound: [], checked: 0 };
            toast(res.checked ? `فُحص ${res.checked} خطاب بطاقة — صُحّح ${res.fixed.length}، وبقي ${res.notFound.length} بانتظار بطاقة جديدة` : 'لا توجد خطابات بطاقة مفتوحة حديثة لهذه الطلبات', res.fixed.length ? 'success' : 'partial');
        } catch (e) { toast(`تعذرت المزامنة: ${e?.response?.data?.message || e?.message || ''}`, 'error'); }
        finally { smcSyncingIds = false; if (btn) btn.disabled = false; }
        await loadSmcSubmissionData();
    }
    // a card was just saved in «ملف المريض»: that module already fixed the patient's letters; only tell the user to reload (no automatic DB work)
    if (!global.__smcPfListener) {
        global.__smcPfListener = true;
        global.addEventListener('patientfile:saved', (ev) => {
            if (ev.detail && ev.detail.idCard && getSection()?.querySelector('#smcResults')) showSmcMessage('حُفظت بطاقة لمريض في «ملف المريض» — اضغط «تحديث القائمة» لينتقل طلبه من تبويب «الخطابات الإدارية».', 'partial');
        });
    }

    // Links the request to the letter that is already READY in the top-up module (same RPC decree-topup.js uses), so the
    // request is sent through the normal top-up logic without creating a second request there.
    async function linkSmcCaseToTopup(caseId, candId) {
        try {
            await axios.post(`${SUPABASE_URL}/rest/v1/rpc/topup_link_case`, { p_id: Number(candId), p_case_id: Number(caseId) }, { headers: { ...getHeaders(), 'Content-Type': 'application/json' } });
            toast('تم ربط الطلب بالخطاب الإداري — أصبح جاهزاً للإرسال', 'success');
            await loadSmcSubmissionData();
        } catch (err) {
            toast(`تعذر الربط: ${err?.response?.data?.message || err?.message || ''}`, 'error');
        }
    }

    function getSmcTabMeta() {
        return [
            { key: 'ready', label: 'جاهز للإرسال (بلا خطأ سابق)', icon: 'ri-checkbox-circle-line' },
            SMC_TOPUP_TAB,
            ...SMC_ERROR_TABS.map(t => ({ key: t.key, label: t.label, icon: t.icon })),
            SMC_OTHER_ERRORS_TAB,
            // every request of every tab at once (tabs above stay as they are): select across issue types and send together
            SMC_ALL_TAB,
        ];
    }

    // ─── state ──────────────────────────────────────────────────────────
    let smcCaseRows = [];
    let smcRequirementsByCase = new Map();
    let smcReqNewestAt = new Map();         // case id -> created_at of its newest OPEN requirement
    let smcLastAttemptAt = new Map();       // case id -> created_at of its newest submission attempt
    let smcIdCardPending = [];              // ID-card letters still unfixed after the last load (fed to «مزامنة البطاقات»)
    // case id -> open top-up letters (decree_topup_overview rows) of the same patient + plan that still need work in the top-up module
    let smcTopupBlockByCase = new Map();
    let smcTopupReadyByCase = new Map();    // case id -> unlinked letters that are already READY in the top-up module (do NOT block the request)
    let smcCancerAliases = new Set();
    let smcSending = false;
    let initialized = false;
    // Full active official-plan catalog (id, reception_display_name,
    // mdt_treatment_plan_text, website_submission_treatment_plan,
    // website_protocol_code) — refreshed each loadSmcSubmissionData() call
    // and reused by resolvePlanForCase()/maybeExpandSmcSearchFromServer()
    // to resolve a custom plan that was later "tied" to an official one.
    // See resolvePlanForCase() for why this is needed.
    let smcOfficialCatalog = [];

    // NEW: cases whose latest attempt is stuck at document_review_status
    // = 'pending_review' OR 'awaiting_linked_review' (case_status =
    // 'PENDING' either way, so they never show up in the READY_TO_SUBMIT
    // query above). Each row carries the attempt's id + pipeline_state
    // (which holds review_url for the 'pending_review' kind) alongside
    // the case's own display fields, same shape as smcCaseRows.
    //   kind: 'primary' - genuinely needs a human to review the document;
    //         gets the "مراجعة المستند" button.
    //   kind: 'linked'  - a sibling case for the SAME patient as a
    //         'primary' row elsewhere in this list, whose document is the
    //         one being reviewed there — never asked for a second review
    //         (see decree_submission_prepare.py's link_sibling_to_
    //         pending_review()). Shown informationally only, no button,
    //         so it doesn't just silently disappear from the screen —
    //         it auto-finalizes the moment the primary case is approved.
    // Every row also carries reviewMode (from pipeline_state.review_mode,
    // written by decree_submission_prepare.py):
    //   'full'  - the whole freshly-extracted file needs labeling (default,
    //             also what attempts created before this field existed are).
    //   'delta' - the patient's file is ALREADY labeled in R2; the document
    //             being opened holds ONLY the NEW DMS archive pages. The
    //             operator labels just those; the document-review edge
    //             function stores them at delta/<id>.pdf and finalize
    //             appends them to the labeled file. Nothing in the upload
    //             code below differs between the two modes: it always PUTs
    //             to whatever put_url the edge function hands back.
    let smcReviewRows = [];
    // Groups of smcReviewRows keyed by patient identifier (nationalId or
    // patientName) — built once in loadSmcSubmissionData() and used by
    // renderSmcReviewQueue() to show all of a patient's pending entries
    // together under one review card, so the operator sees "Patient X has
    // 3 entries waiting" rather than 3 separate cards for the same PDF.
    // Task 5: this is the frontend complement to the backend dedup in
    // decree_submission_prepare.py's pending_review_by_patient dict.
    let smcReviewGroupsByPatient = new Map();
    // Ghost rows: review attempts that can never be acted on (a 'linked'
    // row whose primary is gone, a stale attempt on a case that already
    // moved on, a superseded older attempt). They are kept OUT of
    // smcReviewRows and offered for one-click bulk cleanup instead.
    let smcOrphanReviewRows = [];
    let smcFinalizing = false;

    // Batch document review (label many files back-to-back, upload later).
    // caseId -> { blob, nationalId, patientName, finishedAt }. Holds the
    // finished (labeled + cleaned) PDFs IN THIS PAGE'S MEMORY only, until the
    // operator presses "اعتماد ورفع المنتهية" — which uploads them all to R2
    // and marks them approved in one go. Lost on page reload/close (a
    // beforeunload warning is registered below for that reason).
    let smcFinishedDocs = new Map();
    let smcBatchUploading = false;
    const DOC_REVIEW_FN = () => `${SUPABASE_URL}/functions/v1/document-review`;
    const DOC_BATCH_SIZE = 25;          // must stay <= MAX_BATCH in document-review/index.ts
    const DOC_UPLOAD_CONCURRENCY = 3;   // parallel PUTs to R2
    window.addEventListener('beforeunload', (e) => {
        if (smcFinishedDocs.size > 0) { e.preventDefault(); e.returnValue = ''; }
    });

    // Filters only take effect once the user presses the "بحث" (Search)
    // button — matches the requested workflow (pick a date range / rule,
    // then hit Search) instead of filtering live on every keystroke.
    // Sort-by is intentionally NOT part of this object: it stays live,
    // reading straight from the <select> in getFilteredSmcCaseRows(), same
    // as before.
    let smcAppliedFilters = { idQuery: '', planQuery: '', dateFrom: '', dateTo: '', statusFilter: 'all', dupFilter: 'all' };

    // Case ids the user has explicitly ticked to send as a batch. Cleared
    // whenever a new search is applied or the data is reloaded, since a
    // selection only ever makes sense against the filtered result it was
    // made from.
    let smcSelectedIds = new Set();

    // ─── revenue-originated requests + possible duplicates ──────────────────
    // A request created from the revenue module is a normal decree_request_cases
    // row (same RPC as decree-request-entry.js), so it is read here exactly
    // like any other. revenue.js stores the case id on the revenue row
    // (revenue_entries.decree_request_case_id); that link is how it is
    // recognised, highlighted and filtered — no change to the RPC/view needed.
    let smcRevenueLinks = new Map();   // Number(case_id) -> { entryId, revenueDate }
    // Other (non-READY) cases of the same patients, used to flag "same
    // patient + same treatment plan" against requests already sent/pending.
    let smcOtherCases = [];
    // decree_custom_treatment_plans rows referenced by smcOtherCases (only
    // fetched for the plan ids actually needed) — Number(id) -> row. Lets
    // an "other" case's plan be resolved by NAME against smcOfficialCatalog,
    // the same way resolvePlanForCase()/smcPlanKeyForCase() already do for
    // this module's own rows (see resolveOtherCasePlanKey() below for why
    // this was missing and caused real duplicates to go unflagged).
    let smcOtherCustomPlanById = {};
    // decree_smc_status_tracking view rows (see decree-status-tracking.js —
    // same view, same daily-synced live SMC status) for the case ids in
    // smcOtherCases — Number(case_id) -> row. Gives the ACTUAL live status
    // text (e.g. "لجنة طبية", "خطاب ادارى") instead of the coarser
    // case_status column, and the admin-letter response text when the live
    // status is an admin letter. Best-effort: only covers cases that were
    // actually submitted and have reached at least one sync.
    let smcOtherCaseTrackingById = new Map();
    // decree_request_attempts.response_text (latest attempt per case) for the
    // cases in smcOtherCases — Number(case_id) -> text. This is the SAME
    // field decree-request-entry.js's manual "تحديث الحالة" panel writes
    // (dreUpdateResponseText / update_decree_request_attempt), and is the
    // fallback source for smcOtherCaseStatusInfo() when
    // decree_smc_status_tracking has nothing (see that function's comment).
    let smcOtherCaseAttemptTextById = new Map();
    // Latest attempt (by created_at) per prior case — Number(case_id) ->
    // { website_request_id, smc_status_raw, smc_status_normalized }. This is
    // what the daily sync (decree_status_and_letters_sync.py) writes its
    // result to, so it carries the real SMC status even for a case whose
    // case_status has already moved to FINAL_DECLINED / FINAL_APPROVED /
    // CANCELLED and therefore no longer appears in decree_smc_status_tracking
    // (until decree_smc_status_tracking_FIX.sql is applied). Read straight
    // from the table, exactly like decree-request-entry.js does.
    let smcOtherCaseLatestAttemptById = new Map();
    // CANCELLED = the request was withdrawn before ever being valid.
    // CLOSED = a person manually reviewed the request and decided it no
    // longer needs to be submitted (see closeSmcCase() below) — both mean
    // "this is not a live prior request", so neither should flag a new
    // request for the same patient+plan as a duplicate.
    const SMC_DUP_IGNORED_STATUSES = new Set(['CANCELLED', 'CLOSED']);
    // Business rule: a prior request only counts against a NEW one if it was
    // made within this many days before today. Applied server-side (see
    // loadSmcSourceAndDuplicateContext) on decree_request_cases.created_at.
    const SMC_DUP_LOOKBACK_DAYS = 30;

    // TOP-LEVEL SPLIT: requests are shown in two separate places —
    //   'decree'  - requests created in the decree-requests module (unchanged
    //               behaviour), and
    //   'revenue' - requests created from the revenue module.
    // Each has its own ready tab + error tabs, counts, filters, select-all and
    // "send visible" — nothing in one can be reached from the other. Duplicate
    // detection still looks at ALL cases, so a revenue request that repeats a
    // decree-module request (same patient + same plan) is flagged either way.
    let smcSource = 'decree';
    // Revenue requests (direct rows with a catalog plan, not processed) that have
    // no decree_request_cases row yet — null until counted / when counting fails.
    let smcPendingImportCount = null;
    // Non-empty when revenue_entries.decree_request_case_id could not be read —
    // almost always because that column was never added (see the SQL shown in
    // the notice). Without it no request can be recognised as revenue-made.
    let smcRevenueLinksError = '';

    // Which tab is currently shown: 'ready' (no prior error) or one of
    // the SMC_ERROR_TABS/.SMC_OTHER_ERRORS_TAB keys. All filtering,
    // sorting, select-all and "send visible" actions act only within
    // whichever tab is active — see getFilteredSmcCaseRows().
    let smcActiveTab = 'ready';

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
            <style>
                /* Scoped to this section only — mirrors the same
                   dre-search-box treatment used in decree-request-entry.js,
                   but with a more modern, clearly-recognizable look:
                   bigger radius, a real border + soft shadow, a visible
                   focus ring, and an obvious hover state. */
                #${SECTION_ID} .smc-filter-bar {
                    display:flex; flex-wrap:wrap; align-items:flex-end; gap:1rem;
                    padding:1.1rem 1.1rem .9rem; margin-bottom:1rem;
                    border:1px solid #e0e7ff; border-radius:1rem;
                    background:linear-gradient(180deg,#f8faff 0%,#f4f6fb 100%);
                    box-shadow:0 1px 2px rgba(15,23,42,.04), inset 0 1px 0 #fff;
                }
                #${SECTION_ID} .smc-filter-field { display:flex; flex-direction:column; gap:.3rem; }
                #${SECTION_ID} .smc-filter-field label {
                    font-size:.72rem; font-weight:700; color:#475569; letter-spacing:.01em;
                }
                #${SECTION_ID} .dre-search-box { position:relative; min-width:230px; }
                #${SECTION_ID} .dre-search-icon {
                    position:absolute; top:50%; transform:translateY(-50%); right:.75rem;
                    color:#818cf8; font-size:1rem; pointer-events:none;
                }
                #${SECTION_ID} .smc-filter-bar input,
                #${SECTION_ID} .smc-filter-bar select {
                    border:1.5px solid #cbd5e1; border-radius:.6rem;
                    background:#ffffff; padding:.55rem .8rem; font-size:.88rem;
                    color:#1e293b; transition:border-color .15s ease, box-shadow .15s ease, background .15s ease;
                }
                #${SECTION_ID} .dre-search-input { padding-right:2.2rem; }
                #${SECTION_ID} .smc-filter-bar input::placeholder { color:#94a3b8; }
                #${SECTION_ID} .smc-filter-bar input:hover,
                #${SECTION_ID} .smc-filter-bar select:hover { border-color:#a5b4fc; }
                #${SECTION_ID} .smc-filter-bar input:focus,
                #${SECTION_ID} .smc-filter-bar select:focus {
                    border-color:#6366f1; box-shadow:0 0 0 3px #e0e7ff; outline:none; background:#fff;
                }
                #${SECTION_ID} .smc-date-sep { color:#94a3b8; font-size:.8rem; padding-bottom:.6rem; }
                #${SECTION_ID} .smc-search-btn {
                    display:inline-flex; align-items:center; gap:.4rem;
                    padding:.6rem 1.3rem; border-radius:.6rem; font-weight:700; font-size:.9rem;
                    background:linear-gradient(180deg,#6366f1,#4f46e5); color:#fff; border:none;
                    box-shadow:0 2px 6px rgba(79,70,229,.35);
                    transition:transform .1s ease, box-shadow .15s ease, background .15s ease;
                }
                #${SECTION_ID} .smc-search-btn:hover { background:linear-gradient(180deg,#5457e6,#4338ca); box-shadow:0 3px 10px rgba(79,70,229,.45); }
                #${SECTION_ID} .smc-search-btn:active { transform:translateY(1px); }
                #${SECTION_ID} .smc-reset-btn {
                    font-size:.8rem; color:#64748b; text-decoration:underline; text-underline-offset:2px;
                    padding:.6rem .3rem; background:none; border:none; cursor:pointer;
                }
                #${SECTION_ID} .smc-reset-btn:hover { color:#334155; }
                #${SECTION_ID} .smc-select-bar {
                    display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:.6rem;
                    padding:.55rem .9rem; margin-bottom:.6rem; border-radius:.6rem;
                    background:#eef2ff; border:1px solid #e0e7ff;
                }
                #${SECTION_ID} .smc-select-bar label { display:flex; align-items:center; gap:.5rem; font-size:.85rem; color:#3730a3; font-weight:600; cursor:pointer; }
                #${SECTION_ID} .smc-row-checkbox, #${SECTION_ID} #smcSelectAllFiltered { width:1.05rem; height:1.05rem; accent-color:#4f46e5; cursor:pointer; }
                /* Tab bar: one button per tab (ready + each error type),
                   each carrying a live count badge. */
                #${SECTION_ID} .smc-tab-bar { display:flex; flex-wrap:wrap; gap:.5rem; margin-bottom:1rem; }
                #${SECTION_ID} .smc-tab-btn {
                    display:inline-flex; align-items:center; gap:.4rem;
                    padding:.5rem 1rem; border-radius:.7rem; font-size:.85rem; font-weight:600;
                    background:#f1f5f9; color:#475569; border:1.5px solid transparent; cursor:pointer;
                    transition:background .15s ease, color .15s ease, border-color .15s ease;
                }
                #${SECTION_ID} .smc-tab-btn:hover { background:#e2e8f0; }
                #${SECTION_ID} .smc-tab-btn.smc-tab-active { background:#eef2ff; color:#3730a3; border-color:#a5b4fc; }
                #${SECTION_ID} .smc-tab-count {
                    display:inline-flex; align-items:center; justify-content:center;
                    min-width:1.4rem; height:1.4rem; padding:0 .35rem; border-radius:999px;
                    background:#cbd5e1; color:#1e293b; font-size:.75rem; font-weight:700;
                }
                #${SECTION_ID} .smc-tab-btn.smc-tab-active .smc-tab-count { background:#6366f1; color:#fff; }
            </style>
            <div class="dre-card p-5">
                <h2 class="text-lg font-bold text-slate-800 mb-1"><i class="ri-send-plane-2-line"></i> الإرسال إلى SMC</h2>
                <div class="mb-4 p-3 rounded-lg bg-sky-50 border border-sky-200 text-sm text-sky-800">
  . راجع كل طلب أدناه قبل الإرسال — أي طلب ناقص بيانات يظهر عليه سبب واضح ولا يمكن إرساله حتى تُحل المشكلة. ستتحدث حالة كل طلب هنا تلقائياً بعد الإرسال.
                </div>
                <div id="smcReviewSection" class="hidden mb-4">
                    <div class="flex items-center justify-between flex-wrap gap-2 mb-2">
                        <h3 class="text-sm font-bold text-indigo-800"><i class="ri-file-search-line"></i> بانتظار مراجعة المستند قبل الإرسال</h3>
                        <button id="smcReviewExportBtn" class="px-3 py-1.5 rounded-lg text-xs bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100" type="button"><i class="ri-file-excel-2-line"></i> تصدير Excel</button>
                    </div>
                    <div id="smcReviewResults"></div>
                </div>
                <div id="smcSourceBar" class="mb-3"></div>
                <div id="smcTabBar" class="smc-tab-bar"></div>
                <div class="flex items-center justify-between flex-wrap gap-3 mb-3">
                    <div id="smcSummary" class="dre-muted"></div>
                    <div class="flex gap-2">
                        <button id="smcRefreshBtn" class="px-3 py-2 rounded-lg bg-slate-100 text-slate-600 hover:bg-slate-200"><i class="ri-refresh-line"></i> تحديث القائمة</button>
                        <button id="smcSyncIdBtn" class="px-3 py-2 rounded-lg bg-amber-50 text-amber-800 border border-amber-200 hover:bg-amber-100" type="button" title="يحدّث وحدة الخطابات الإدارية بالبطاقات التي أُضيفت في «ملف المريض» ثم يعيد تحميل القائمة"><i class="ri-id-card-line"></i> مزامنة البطاقات</button>
                        <button id="smcImportBtn" class="px-3 py-2 rounded-lg bg-indigo-50 text-indigo-700 border border-indigo-200 hover:bg-indigo-100" type="button" title="إنشاء طلبات قرارات حقيقية لقيود الإيرادات التي لا يوجد لها طلب بعد"><i class="ri-download-cloud-2-line"></i> استيراد من الإيرادات</button>
                        <button id="smcExportBtn" class="px-3 py-2 rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100" type="button"><i class="ri-file-excel-2-line"></i> تصدير Excel</button>
                        <button id="smcSubmitReadyBtn" class="px-4 py-2 rounded-lg bg-emerald-600 text-white font-bold hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed"><i class="ri-send-plane-fill"></i> إرسال كل الجاهز الظاهر بعد الفلترة</button>
                        <button id="smcSendSelectedBtn" class="px-4 py-2 rounded-lg bg-indigo-600 text-white font-bold hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-not-allowed" disabled><i class="ri-checkbox-multiple-line"></i> إرسال المحدد (0)</button>
                    </div>
                </div>
                <div class="smc-filter-bar">
                    <div class="smc-filter-field"><label for="smcSearchId">بحث بالرقم القومي أو اسم المريض</label>
                        <div class="dre-search-box"><i class="ri-user-search-line dre-search-icon"></i><input id="smcSearchId" class="dre-search-input" placeholder="الرقم القومي، رقم الملف، أو اسم المريض"></div>
                    </div>
                    <div class="smc-filter-field"><label for="smcSearchPlan">بحث بنص الخطة العلاجية</label>
                        <div class="dre-search-box"><i class="ri-file-text-line dre-search-icon"></i><input id="smcSearchPlan" class="dre-search-input" placeholder="اكتب كلمة أو جزء من نص الخطة"></div>
                    </div>
                    <div class="smc-filter-field"><label for="smcDateFrom">من تاريخ</label>
                        <input type="date" id="smcDateFrom">
                    </div>
                    <div class="smc-date-sep">إلى</div>
                    <div class="smc-filter-field"><label for="smcDateTo">إلى تاريخ</label>
                        <input type="date" id="smcDateTo">
                    </div>
                    <div class="smc-filter-field"><label for="smcStatusFilter">الحالة</label>
                        <select id="smcStatusFilter">
                            <option value="all">الكل</option>
                            <option value="ready">جاهز للإرسال فقط</option>
                            <option value="blocked">يحتاج مراجعة فقط</option>
                        </select>
                    </div>
                    <div class="smc-filter-field"><label for="smcDupFilter">التكرار</label>
                        <select id="smcDupFilter">
                            <option value="all">الكل</option>
                            <option value="dup">تكرار محتمل فقط</option>
                            <option value="nodup">بدون تكرار</option>
                        </select>
                    </div>
                    <div class="smc-filter-field"><label for="smcSortBy">ترتيب حسب</label>
                        <select id="smcSortBy">
                            <option value="date_desc">الأحدث أولاً</option>
                            <option value="date_asc">الأقدم أولاً</option>
                            <option value="patient_name">اسم المريض (أ-ي)</option>
                            <option value="plan_name">اسم الخطة (أ-ي)</option>
                            <option value="status">الحالة (يحتاج مراجعة أولاً)</option>
                            <option value="source_revenue">الإيرادات أولاً</option>
                            <option value="dup_first">التكرار المحتمل أولاً</option>
                        </select>
                    </div>
                    <button id="smcApplyFiltersBtn" class="smc-search-btn"><i class="ri-search-line"></i> بحث</button>
                    <button id="smcResetFiltersBtn" class="smc-reset-btn" type="button">إعادة تعيين الفلاتر</button>
                </div>
                <div id="smcMessage" class="hidden p-3 rounded-lg mb-3"></div>
                <div id="smcResultCount" class="dre-muted text-sm mb-2"></div>
                <div class="smc-select-bar">
                    <label><input type="checkbox" id="smcSelectAllFiltered" data-action="smc-select-all"> تحديد كل الطلبات الجاهزة الظاهرة بعد الفلترة</label>
                    <span id="smcSelectedCountHint" class="text-xs text-indigo-700"></span>
                </div>
                <div id="smcResults"></div>
            </div>
        `;
        section.querySelector('#smcRefreshBtn').addEventListener('click', () => {
            try { sessionStorage.removeItem('_refcache_smc_official_plan_catalog'); } catch (_) {}
            loadSmcSubmissionData();
        });
        section.querySelector('#smcSyncIdBtn').addEventListener('click', syncSmcIdCards);
        section.querySelector('#smcImportBtn').addEventListener('click', () => openRevenueImport());
        section.querySelector('#smcExportBtn').addEventListener('click', exportSmcResults);
        section.querySelector('#smcReviewExportBtn').addEventListener('click', exportSmcReviewQueue);
        // "إرسال كل الجاهز الظاهر بعد الفلترة": sends ONLY the ready rows
        // that are actually in front of the user right now (i.e. after
        // the currently-applied search/date-range/status rule), never the
        // full underlying smcCaseRows set — computed fresh at click time
        // via getFilteredReadyIds() so it can never go stale.
        section.querySelector('#smcSubmitReadyBtn').addEventListener('click', () => submitToSmc(getFilteredReadyIds()));
        section.querySelector('#smcSendSelectedBtn').addEventListener('click', () => submitToSmc([...smcSelectedIds]));

        // Every filter (ID/name, plan text, date range, status rule) only
        // takes effect once "بحث" is pressed — typing/choosing a value
        // just edits the draft, it never re-renders on its own. Sort-by is
        // the one exception left live, per request, and Enter in any text
        // field also triggers the search (nicer than forcing a mouse click).
        section.querySelector('#smcApplyFiltersBtn').addEventListener('click', applySmcFilters);
        section.querySelector('#smcResetFiltersBtn').addEventListener('click', resetSmcFilters);
        ['#smcSearchId', '#smcSearchPlan', '#smcDateFrom', '#smcDateTo'].forEach(sel => {
            section.querySelector(sel).addEventListener('keydown', (e) => {
                if (e.key === 'Enter') { e.preventDefault(); applySmcFilters(); }
            });
        });
        section.querySelector('#smcSortBy').addEventListener('change', renderSmcSubmissionPanel);
        section.addEventListener('click', handleClick);
    }

    // Reads the current filter-bar values, freezes them into
    // smcAppliedFilters, drops any existing selection (a selection is only
    // meaningful against the batch it was made from), then re-renders —
    // this is the ONLY place that changes what getFilteredSmcCaseRows()
    // returns for search/date/status, i.e. the actual "hit search" step.
    function applySmcFilters() {
        const section = getSection();
        const dateFrom = section?.querySelector('#smcDateFrom')?.value || '';
        const dateTo = section?.querySelector('#smcDateTo')?.value || '';
        if (dateFrom && dateTo && dateFrom > dateTo) {
            toast('تاريخ "من" يجب أن يكون قبل تاريخ "إلى"', 'error');
            return;
        }
        smcAppliedFilters = {
            idQuery: section?.querySelector('#smcSearchId')?.value.trim() || '',
            planQuery: (section?.querySelector('#smcSearchPlan')?.value || '').trim(),
            dateFrom,
            dateTo,
            statusFilter: section?.querySelector('#smcStatusFilter')?.value || 'all',
            dupFilter: section?.querySelector('#smcDupFilter')?.value || 'all',
        };
        smcSelectedIds.clear();
        renderSmcSubmissionPanel();
        maybeExpandSmcSearchFromServer();
    }

    function resetSmcFilters() {
        const section = getSection();
        ['#smcSearchId', '#smcSearchPlan', '#smcDateFrom', '#smcDateTo'].forEach(sel => {
            const el = section?.querySelector(sel);
            if (el) el.value = '';
        });
        const statusEl = section?.querySelector('#smcStatusFilter');
        if (statusEl) statusEl.value = 'all';
        smcAppliedFilters = { idQuery: '', planQuery: '', dateFrom: '', dateTo: '', statusFilter: 'all', dupFilter: 'all' };
        ['#smcDupFilter'].forEach(sel => { const el = section?.querySelector(sel); if (el) el.value = 'all'; });
        smcSelectedIds.clear();
        renderSmcSubmissionPanel();
    }

    // The ready-and-currently-visible case ids — i.e. exactly what "إرسال
    // كل الجاهز الظاهر بعد الفلترة" and the "تحديد الكل" checkbox act on.
    function getFilteredReadyIds() {
        return getFilteredSmcCaseRows().filter(r => r.ready).map(r => Number(r.id));
    }

    // Date-only comparison against created_at (a full ISO timestamp): "من"
    // is midnight of that day, "إلى" is the last instant of that day, so
    // picking the same day for both still matches everything created on it.
    function isWithinSmcDateRange(createdAt, dateFrom, dateTo) {
        if (!dateFrom && !dateTo) return true;
        if (!createdAt) return false;
        const created = new Date(createdAt);
        if (Number.isNaN(created.getTime())) return false;
        if (dateFrom && created < new Date(`${dateFrom}T00:00:00`)) return false;
        if (dateTo && created > new Date(`${dateTo}T23:59:59.999`)) return false;
        return true;
    }

    // Guards against a slower, superseded server search resolving after a
    // newer one and clobbering its (more current) results.
    let smcSearchExpandToken = 0;

    // Converts Arabic-Indic (٠-٩) and Extended Arabic-Indic/Persian (۰-۹)
    // digits to plain Western 0-9, and strips spaces/dashes. This is the
    // fix for "searching by the 14-digit ID returns nothing": national IDs
    // get typed (and sometimes stored) in whichever digit script the
    // keyboard defaults to, so a plain .includes() only matches when both
    // sides happen to use the same digit shapes. Applying this to both the
    // typed query and the stored national_id/file-number before comparing
    // makes the match digit-script-independent.
    function normalizeDigits(value) {
        return String(value ?? '')
            .replace(/[\u0660-\u0669]/g, d => String(d.charCodeAt(0) - 0x0660))
            .replace(/[\u06F0-\u06F9]/g, d => String(d.charCodeAt(0) - 0x06F0))
            .replace(/[\s\-]/g, '');
    }

    // Comparators for each #smcSortBy option. created_at is an ISO string
    // on every row (decree_request_cases is select=*), so a plain string
    // compare already sorts it correctly chronologically without needing
    // to parse Date objects first.
    const SMC_SORT_COMPARATORS = {
        date_desc: (a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')),
        date_asc: (a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')),
        patient_name: (a, b) => (a.patientName || '').localeCompare(b.patientName || '', 'ar'),
        plan_name: (a, b) => (a.planName || '').localeCompare(b.planName || '', 'ar'),
        // Blocked ("needs review") rows first, so whatever still needs
        // attention surfaces at the top instead of being buried among
        // already-ready rows.
        status: (a, b) => Number(a.ready) - Number(b.ready),
        // Revenue-originated first, then by patient so a patient's requests sit together.
        source_revenue: (a, b) => (Number(b.sourceModule === 'revenue') - Number(a.sourceModule === 'revenue'))
            || (a.patientName || '').localeCompare(b.patientName || '', 'ar'),
        // Possible duplicates first, grouped by patient so the pair/group sits together for review.
        dup_first: (a, b) => (Number(b.possibleDuplicate) - Number(a.possibleDuplicate))
            || (a.patientName || '').localeCompare(b.patientName || '', 'ar')
            || (a.planName || '').localeCompare(b.planName || '', 'ar'),
    };

    // The ID box matches either an ID number (digits-only, script-
    // normalized) OR the patient's name; the plan box is free text against
    // the treatment plan's own wording. Two boxes ANDed together, plus the
    // status filter and sort-by dropdowns.
    // The rows that belong in a given tab: 'ready' is everything with NO
    // prior error (errorTab === null); every other tab key is an exact
    // match against errorTab. This is the single source of truth for
    // "which tab is a row in", used both by the tab-bar counts and by
    // getFilteredSmcCaseRows() below.
    // Is this row in the source (decree / revenue) that is currently open?
    function rowInScope(r) {
        return smcSource === 'revenue' ? r.sourceModule === 'revenue' : r.sourceModule !== 'revenue';
    }
    function getRowsForTab(tabKey) {
        const scoped = smcCaseRows.filter(rowInScope);
        if (tabKey === 'all') return scoped;
        if (tabKey === 'ready') return scoped.filter(r => !r.errorTab);
        return scoped.filter(r => r.errorTab === tabKey);
    }

    function getFilteredSmcCaseRows() {
        const section = getSection();
        const { idQuery: idQueryRaw, planQuery: planQueryRaw, dateFrom, dateTo, statusFilter, dupFilter = 'all' } = smcAppliedFilters;
        const idQueryDigits = normalizeDigits(idQueryRaw);
        const idQueryText = idQueryRaw.toLowerCase();
        const planQuery = planQueryRaw.toLowerCase();
        // Sort-by is the one control left live (not part of the "hit
        // search" step), so it's still read straight from the <select>.
        const sortBy = section?.querySelector('#smcSortBy')?.value || 'date_desc';
        // Scoped to whichever tab is active — a case that has moved into
        // an error tab is never matched here while "ready" is active, and
        // vice versa, regardless of what the search/date/status filters
        // say. This is what actually keeps the tabs separate.
        const baseRows = getRowsForTab(smcActiveTab);
        const filtered = baseRows.filter(r => {
            if (idQueryRaw) {
                const idHaystack = normalizeDigits([r.nationalId, r.patientFileNumber, r.id].filter(Boolean).join(' '));
                const nameMatches = (r.patientName || '').toLowerCase().includes(idQueryText);
                const idMatches = idQueryDigits && idHaystack.includes(idQueryDigits);
                if (!idMatches && !nameMatches) return false;
            }
            if (planQuery) {
                const planHaystack = [r.patientName, r.planName, r.planText].filter(Boolean).join(' ').toLowerCase();
                if (!planHaystack.includes(planQuery)) return false;
            }
            if (!isWithinSmcDateRange(r.created_at, dateFrom, dateTo)) return false;
            if (statusFilter === 'ready' && !r.ready) return false;
            if (statusFilter === 'blocked' && r.ready) return false;
            if (dupFilter === 'dup' && !r.possibleDuplicate) return false;
            if (dupFilter === 'nodup' && r.possibleDuplicate) return false;
            return true;
        });
        const comparator = SMC_SORT_COMPARATORS[sortBy] || SMC_SORT_COMPARATORS.date_desc;
        return filtered.slice().sort(comparator);
    }

    // Exports exactly what's currently on screen — same tab, same
    // search/date-range/status filters, same sort order as
    // getFilteredSmcCaseRows() — so there's never a mismatch between what
    // the user is looking at and what lands in the sheet. Mirrors the
    // XLSX export pattern already used in decree-request-entry.js.
    function exportSmcResults() {
        const rows = getFilteredSmcCaseRows();
        if (!rows.length) return toast('لا توجد بيانات لتصديرها ضمن الفلاتر الحالية', 'error');
        if (!global.XLSX) return toast('مكتبة Excel غير متاحة', 'error');
        const tabLabel = getSmcTabMeta().find(t => t.key === smcActiveTab)?.label || smcActiveTab;
        const exportRows = rows.map(r => ({
            'اسم المريض': r.patientName || '',
            'رقم الملف': r.patientFileNumber || '',
            'الرقم القومي': r.nationalId || '',
            'المصدر': r.sourceModule === 'revenue' ? 'وحدة الإيرادات' : 'طلبات القرارات (مباشر)',
            'نوع السرطان': smcCancerTypeText(r.tumor_type, r.tumor_type_custom),
            'الفئة': r.categoryLabel || '',
            'فئة التقديم (Surgery/Scan/فارغ)': r.categoryValue || '',
            'الخطة العلاجية': r.planName || '',
            'نص الخطة (MDT)': r.mdtText || '',
            'نص التقرير الطبي': r.reportText || '',
            'تكرار محتمل': r.possibleDuplicate ? r.duplicateNote : '',
            'تاريخ الإنشاء': r.created_at || '',
            'جاهز للإرسال؟': r.ready ? 'جاهز' : 'يحتاج مراجعة',
            'أسباب عدم الجاهزية': (r.issues || []).join(' | '),
            'متطلبات مفتوحة': (r.openRequirements || []).map(smcRequirementPlainText).join(' | '),
        }));
        const ws = global.XLSX.utils.json_to_sheet(exportRows);
        const wb = global.XLSX.utils.book_new();
        global.XLSX.utils.book_append_sheet(wb, ws, String(tabLabel).slice(0, 30) || 'SMC');
        global.XLSX.writeFile(wb, `smc_submission_${smcActiveTab}_${new Date().toISOString().slice(0, 10)}.xlsx`);
    }

    // ─── server-side search fallback ───────────────────────────────────
    // smcCaseRows only ever holds cases that are (a) case_status =
    // READY_TO_SUBMIT and (b) whatever Supabase/PostgREST returned for
    // that query without an explicit page size — which defaults to a
    // server-side row cap (commonly 1000) if never set. Either of those
    // means a request that genuinely exists can still be completely
    // absent from smcCaseRows, so no amount of fixing the in-memory match
    // logic would ever find it. This does a live, two-step lookup
    // (patients by ID/name -> their cases) and merges any hits in — but
    // only once the local search has already come up empty, so normal
    // typing stays instant.
    async function maybeExpandSmcSearchFromServer() {
        const section = getSection();
        const { idQuery: idQueryRaw, planQuery: planQueryRaw } = smcAppliedFilters;
        if (!idQueryRaw && !planQueryRaw) return;
        if (getFilteredSmcCaseRows().length > 0) return;
        const token = ++smcSearchExpandToken;
        const countEl = section?.querySelector('#smcResultCount');
        if (countEl) countEl.textContent = 'جارٍ البحث في كل الطلبات...';
        try {
            let patientIds = null;
            if (idQueryRaw) {
                const idDigits = normalizeDigits(idQueryRaw);
                const orParts = [];
                if (idDigits) { orParts.push(`national_id.ilike.*${idDigits}*`); orParts.push(`patient_file_number.ilike.*${idDigits}*`); }
                orParts.push(`name.ilike.*${escapeIlikeValue(idQueryRaw)}*`);
                const res = await axios.get(`${SUPABASE_URL}/rest/v1/patients?select=id&or=(${orParts.join(',')})&limit=50`, { headers: getHeaders() });
                patientIds = (res.data || []).map(p => p.id);
                if (!patientIds.length) { if (token === smcSearchExpandToken) renderSmcSubmissionPanel(); return; }
            }
            let casesUrl = `${SUPABASE_URL}/rest/v1/decree_request_cases?select=*&case_status=eq.READY_TO_SUBMIT`;
            if (patientIds) casesUrl += `&patient_id=in.(${patientIds.join(',')})`;
            const casesRes = await axios.get(casesUrl, { headers: getHeaders() });
            if (token !== smcSearchExpandToken) return; // a newer search superseded this one
            const existingIds = new Set(smcCaseRows.map(r => Number(r.id)));
            const found = (casesRes.data || []).filter(c => !existingIds.has(Number(c.id)));
            if (!found.length) { renderSmcSubmissionPanel(); return; }

            const patientIdsToFetch = [...new Set(found.map(c => c.patient_id).filter(Boolean))];
            const officialPlanIds = [...new Set(found.filter(c => c.plan_source === 'OFFICIAL').map(c => c.treatment_plan_id).filter(Boolean))];
            const customPlanIds = [...new Set(found.filter(c => c.plan_source !== 'OFFICIAL').map(c => c.custom_treatment_plan_id).filter(Boolean))];
            // Only re-fetch the catalog here if the main load hasn't
            // already populated it — loadSmcSubmissionData() now fetches
            // the full active catalog on every load, so this branch is a
            // safety net for the case where a search happens before the
            // first load has resolved.
            const needsCatalog = !smcOfficialCatalog.length && customPlanIds.length > 0;
            // FIXED: the official catalog table has 2000+ rows in
            // practice, which is well past PostgREST/Supabase's default
            // server-side max-rows cap (commonly 1000) — that cap
            // silently overrides a client-passed ?limit=. A plain
            // axios.get with &limit= here was only ever getting back a
            // partial catalog, so any custom plan whose matching official
            // row fell outside that partial page would still fail to
            // resolve. fetchAllRows() (defined near the top of this file)
            // pages through with the Range header instead, so nothing is
            // silently dropped.
            const catalogUrl = `${SUPABASE_URL}/rest/v1/decree_treatment_plans?select=id,reception_display_name,mdt_treatment_plan_text,website_submission_treatment_plan,website_protocol_code,default_request_category,medical_report_treatment_plan_text&is_active=eq.true`;
            const catalogPromise = needsCatalog
                ? smcCachedCatalog(catalogUrl).then(data => ({ data }))
                : Promise.resolve(null);
            const [patientsRes, officialRes, customRes, catalogRes] = await Promise.all([
                patientIdsToFetch.length ? axios.get(`${SUPABASE_URL}/rest/v1/patients?select=id,name,national_id,patient_file_number&id=in.(${patientIdsToFetch.join(',')})`, { headers: getHeaders() }) : Promise.resolve({ data: [] }),
                officialPlanIds.length ? axios.get(`${SUPABASE_URL}/rest/v1/decree_treatment_plans?select=id,reception_display_name,mdt_treatment_plan_text,website_submission_treatment_plan,website_protocol_code,default_request_category,medical_report_treatment_plan_text&id=in.(${officialPlanIds.join(',')})`, { headers: getHeaders() }) : Promise.resolve({ data: [] }),
                customPlanIds.length ? axios.get(`${SUPABASE_URL}/rest/v1/decree_custom_treatment_plans?select=id,reception_display_name,mdt_treatment_plan_text,website_submission_treatment_plan,website_protocol_code&id=in.(${customPlanIds.join(',')})`, { headers: getHeaders() }) : Promise.resolve({ data: [] }),
                // resolvePlanForCase() needs the full official catalog to
                // check whether any of these custom plans were later tied
                // to an official one — fetch it if the main load hasn't
                // already populated smcOfficialCatalog.
                catalogPromise,
            ]);
            if (token !== smcSearchExpandToken) return;
            // FIXED: previously this result was fetched but never
            // assigned anywhere (dead no-op below it), so
            // smcOfficialCatalog stayed [] forever and resolvePlanForCase()
            // could never find a tied official plan. Assign it here.
            if (needsCatalog && catalogRes) {
                smcOfficialCatalog = catalogRes.data || [];
                rebuildSmcOfficialCatalogIndex();
            }
            const patientById = Object.fromEntries((patientsRes.data || []).map(p => [p.id, p]));
            const officialPlanById = Object.fromEntries((officialRes.data || []).map(p => [p.id, p]));
            const customPlanById = Object.fromEntries((customRes.data || []).map(p => [p.id, p]));
            const extraTopup = await loadSmcTopupBlocks(found);
            extraTopup.forEach((v, k) => smcTopupBlockByCase.set(k, v));
            const newRows = found.map(c => buildSmcCaseRow(c, patientById[c.patient_id], resolvePlanForCase(c, officialPlanById, customPlanById)));
            smcCaseRows = [...smcCaseRows, ...newRows];
            computeSmcDuplicates();
            renderSmcSubmissionPanel();
        } catch (error) {
            if (token !== smcSearchExpandToken) return;
            console.warn('[smc-submissions] server-side search expansion failed', error);
            renderSmcSubmissionPanel();
        }
    }

    // Same escaping rationale as decree-request-entry.js: PostgREST's
    // or=(...) syntax treats comma/parenthesis as structural.
    function escapeIlikeValue(value) {
        return String(value ?? '').replace(/[(),]/g, ' ').trim();
    }

    function handleClick(event) {
        const action = event.target.closest('[data-action]')?.dataset.action;
        if (action === 'smc-source') {
            const source = event.target.closest('[data-source]')?.dataset.source;
            if (source && source !== smcSource) {
                smcSource = source;
                smcActiveTab = 'ready';
                smcSelectedIds.clear();
                renderSmcSubmissionPanel();
            }
        }
        if (action === 'smc-open-import') {
            openRevenueImport();
        }
        if (action === 'smc-open-topup') {
            if (typeof global.navigateTo === 'function') global.navigateTo('decreetopup');
            else toast('افتح «متابعة الخطابات الإداريه» من القائمة الجانبية', 'partial');
        }
        if (action === 'smc-link-topup') {
            const btn = event.target.closest('[data-case-id]');
            linkSmcCaseToTopup(Number(btn?.dataset.caseId), Number(btn?.dataset.candId));
        }
        if (action === 'smc-send-one') {
            const btn = event.target.closest('[data-case-id]');
            submitToSmc([Number(btn?.dataset.caseId)]);
        }
        if (action === 'smc-close-one') {
            const btn = event.target.closest('[data-case-id]');
            closeSmcCase(Number(btn?.dataset.caseId));
        }
        if (action === 'smc-toggle-admin-letter') {
            const btn = event.target.closest('[data-target]');
            const target = document.getElementById(btn?.dataset.target || '');
            if (target) {
                const showing = target.style.display !== 'none';
                target.style.display = showing ? 'none' : 'block';
                btn.textContent = showing ? 'عرض نص الخطاب الإداري' : 'إخفاء نص الخطاب الإداري';
            }
        }
        if (action === 'smc-review-one') {
            const btn = event.target.closest('[data-case-id]');
            openReviewModal(Number(btn?.dataset.caseId), { autoFinalize: false });
        }
        if (action === 'smc-discard-delta') {
            const btn = event.target.closest('[data-case-id]');
            discardDeltaPagesOne(Number(btn?.dataset.caseId));
        }
        if (action === 'smc-master-review') {
            reviewAllPendingDocuments();
        }
        if (action === 'smc-upload-finished') {
            uploadFinishedDocs();
        }
        if (action === 'smc-finalize-approved-one') {
            const btn = event.target.closest('[data-case-id]');
            finalizeApprovedCases([Number(btn?.dataset.caseId)]);
        }
        if (action === 'smc-finalize-approved-all') {
            finalizeApprovedCases(smcReviewRows.filter(r => r.kind === 'approved_pending_finalize').map(r => Number(r.caseId)));
        }
        if (action === 'smc-clear-orphans') {
            clearOrphanReviewRows();
        }
        if (action === 'smc-dismiss-review') {
            const btn = event.target.closest('[data-attempt-id]');
            dismissReviewAttempt(Number(btn?.dataset.attemptId), Number(btn?.dataset.caseId));
        }
        // Per-row "mark this one" checkbox — only ready rows render one.
        if (action === 'smc-select-row') {
            const cb = event.target;
            const id = Number(cb.dataset.caseId);
            if (cb.checked) smcSelectedIds.add(id); else smcSelectedIds.delete(id);
            renderSmcSubmissionPanel();
        }
        if (action === 'smc-copy-national-id') {
            const btn = event.target.closest('[data-value]');
            const value = btn?.dataset.value || '';
            if (!value) return;
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(value)
                    .then(() => toast('تم نسخ الرقم القومي', 'success'))
                    .catch(() => toast('تعذر نسخ الرقم القومي', 'error'));
            } else {
                toast('النسخ التلقائي غير متاح في هذا المتصفح', 'error');
            }
        }
        // Switch which tab is shown (ready vs. one of the error tabs).
        // Clears the current selection, since a selection only ever makes
        // sense against the rows it was made from, and those rows are
        // about to disappear from view.
        if (action === 'smc-switch-tab') {
            const btn = event.target.closest('[data-tab]');
            const tab = btn?.dataset.tab;
            if (tab && tab !== smcActiveTab) {
                smcActiveTab = tab;
                smcSelectedIds.clear();
                renderSmcSubmissionPanel();
            }
        }
        // "تحديد الكل" — marks/unmarks every ready row currently visible
        // (i.e. after whatever filter is applied right now), not the
        // entire underlying set.
        if (action === 'smc-select-all') {
            const cb = event.target;
            const ids = getFilteredReadyIds();
            if (cb.checked) ids.forEach(id => smcSelectedIds.add(id));
            else ids.forEach(id => smcSelectedIds.delete(id));
            renderSmcSubmissionPanel();
        }
    }

    // ─── data + submission logic (unchanged from the original tab) ────────
    // Same normalization decree-request-entry.js's normalizePlanName() uses
    // — trims, lowercases, collapses whitespace — so two spellings of the
    // same plan name compare equal.
    function normalizePlanName(name) {
        return (name || '').trim().toLowerCase().replace(/\s+/g, ' ');
    }

    // Resolves the ACTUAL plan that should govern a case's data — NOT
    // necessarily the plan the case's own plan_source/treatment_plan_id/
    // custom_treatment_plan_id snapshot points to.
    //
    // Why: "ربط الخطة المخصصة بخطة موجودة" (mapCustomPlanToExisting() in
    // decree-request-entry.js) clones the matched official plan's data
    // into a brand-new decree_treatment_plans row (same display name as
    // the custom plan) and retires the original custom plan row — but it
    // deliberately does NOT repoint the case's own custom_treatment_plan_id
    // FK to that new row (see the NOTE ON map_custom_treatment_plan_to_existing
    // at the top of decree-request-entry.js). So a case created against a
    // custom plan that was LATER tied to an official one still has
    // plan_source = 'CUSTOM' and an FK pointing at the now-retired custom
    // row, which is exactly why it kept showing up here as "needs review"
    // even though decree-request-entry.js's export already read it
    // correctly — that file's catalogPlanForCase() never trusts the
    // FK/plan_source snapshot either; it re-resolves fresh, every time, by
    // matching the plan's NAME against the live catalog. This mirrors that
    // same logic here.
    function resolvePlanForCase(c, officialPlanById, customPlanById) {
        if (c.plan_source === 'OFFICIAL') return officialPlanById[c.treatment_plan_id] || null;
        const customRow = customPlanById[c.custom_treatment_plan_id] || null;
        if (!customRow) return null;
        const targetName = normalizePlanName(customRow.reception_display_name);
        if (!targetName) return customRow;
        const byName = smcOfficialCatalog.filter(p => normalizePlanName(p.reception_display_name) === targetName);
        if (!byName.length) return customRow; // never tied to an official plan — still genuinely custom
        // Prefer whichever match has the most complete data, same
        // tie-break scoring as catalogPlanForCase().
        return byName.sort((a, b) => {
            const score = p => Number(Boolean(p.website_protocol_code)) + Number(Boolean(p.website_submission_treatment_plan)) + Number(Boolean(p.mdt_treatment_plan_text));
            return score(b) - score(a);
        })[0];
    }

    // Request category (property of the plan) — same labels / submission
    // mapping (Surgery / Scan / blank) as decree-request-entry.js.
    const SMC_CATEGORY_LABELS = {
        scan: 'أشعة', medication: 'علاج دوائي', surgery: 'جراحة', radiotherapy: 'علاج إشعاعي',
        intervention: 'Intervention', pathology: 'باثولوجي', other: 'أخرى',
    };
    function smcCategoryLabel(cat) { return SMC_CATEGORY_LABELS[(cat || '').toLowerCase()] || (cat ? cat : ''); }
    function smcCategoryValue(cat) {
        const k = (cat || '').toLowerCase();
        return k === 'scan' ? 'Scan' : k === 'surgery' ? 'Surgery' : '';
    }

    // Fast id -> catalog row lookup for smcOfficialCatalog, rebuilt every
    // time that array is (re)loaded — see the two assignment sites
    // (loadSmcSubmissionData() and maybeExpandSmcSearchFromServer()), each
    // followed immediately by rebuildSmcOfficialCatalogIndex(). Used only
    // to resolve an "other" case's raw treatment_plan_id to its name below.
    let smcOfficialCatalogById = new Map();
    function rebuildSmcOfficialCatalogIndex() {
        smcOfficialCatalogById = new Map(smcOfficialCatalog.map(p => [Number(p.id), p]));
    }

    // Identity of "the same treatment plan" for duplicate detection AND for
    // closeSmcCase()'s group-close (see below).
    //
    // FIXED — was previously keyed off the catalog row's raw numeric id
    // (O<treatment_plan_id> / C<custom_treatment_plan_id>). That silently
    // assumed each real-world plan has exactly one catalog row. It doesn't:
    // decree_treatment_plans can contain (and, in practice, does contain)
    // more than one row with the very same reception_display_name — two
    // different catalog ids for what staff would call "the same plan".
    // When that happens, two cases that are, in every way that matters to a
    // human, duplicates of each other end up with DIFFERENT raw plan keys
    // (O101 vs O202) purely because whatever created each case happened to
    // resolve the plan name to a different one of the duplicate catalog
    // rows. The practical symptom this caused: computeSmcDuplicates() never
    // grouped the two as siblings, so closing one did nothing for the
    // other — and if a later process (e.g. revenue.js's auto-create RPC,
    // re-resolving the plan by name on its own schedule) happened to land
    // on the OTHER duplicate catalog id next time, a brand-new
    // decree_request_cases row appeared for the same patient+plan, which
    // looked to the user like the request they'd just closed had come back
    // — repeatedly, "relapsing", exactly as reported.
    //
    // CORRECTED — identity must be scoped by CANCER TYPE, not plan name
    // alone. This catalog deliberately files the same generic plan name
    // (e.g. "مزيد من الابحاث والفحوصات") under MANY different
    // cancer_type_group values — one row per cancer type, by design (see
    // smcDeriveTumor() below, and how it's used when a case is created: the
    // case's own tumor_type/tumor_type_custom is derived directly from the
    // chosen plan row's cancer_type_group at creation time). So a name-only
    // identity would have silently merged unrelated plans across different
    // cancer types into one "duplicate" group — a real correctness bug an
    // earlier pass of this fix had, caught before it shipped. Identity is
    // now NORMALIZED PLAN NAME *plus* the case's own cancer-type identity
    // (smcTumorIdentity(), same OTHER_CUSTOM/OTHER_ONCOLOGY handling
    // smcCancerTypeText()/smcDeriveTumor() already use elsewhere in this
    // file, with Arabic-aware normalization via smcNormalizeArabic() for
    // the free-text case). Two catalog rows with the same name under
    // DIFFERENT cancer types now correctly stay separate; two rows with the
    // same name under the SAME cancer type (the actual duplicate-catalog-id
    // bug this was written for) still collapse to one identity. The
    // id-based key is kept ONLY as a last-resort fallback for a row with no
    // resolvable plan name at all (never attached to a plan).
    function smcTumorIdentity(tumorType, tumorTypeCustom) {
        if (!tumorType) return '_';
        if (tumorType === 'OTHER_CUSTOM' || tumorType === 'OTHER_ONCOLOGY') {
            const custom = smcNormalizeArabic(tumorTypeCustom || '');
            return custom ? `${tumorType}:${custom}` : tumorType;
        }
        return tumorType;
    }
    function smcPlanIdentity(name, tumorType, tumorTypeCustom) {
        const normalized = normalizePlanName(name);
        return normalized ? `N:${smcTumorIdentity(tumorType, tumorTypeCustom)}|${normalized}` : null;
    }
    function smcPlanKeyForCase(c, plan) {
        const byName = smcPlanIdentity(plan?.reception_display_name, c.tumor_type, c.tumor_type_custom);
        if (byName) return byName;
        if (c.plan_source === 'OFFICIAL') return `O${c.treatment_plan_id}`;
        return `C${c.custom_treatment_plan_id}`;
    }

    // Same identity resolution as smcPlanKeyForCase(), but for an "other"
    // (already-existing, non-READY) case from smcOtherCases instead of one
    // of this module's own rows. Resolves BOTH plan_source cases by
    // name+cancer-type now (official: via smcOfficialCatalogById; custom:
    // via smcOtherCustomPlanById, tied-to-official custom plans included).
    // Needs o.tumor_type/o.tumor_type_custom — see the select list in
    // loadSmcSourceAndDuplicateContext()'s decree_request_cases query.
    function resolveOtherCasePlanKey(o) {
        if (o.plan_source === 'OFFICIAL') {
            const row = smcOfficialCatalogById.get(Number(o.treatment_plan_id));
            const byName = smcPlanIdentity(row?.reception_display_name, o.tumor_type, o.tumor_type_custom);
            if (byName) return byName;
            return `O${o.treatment_plan_id}`;
        }
        const customRow = smcOtherCustomPlanById[o.custom_treatment_plan_id] || null;
        const targetName = normalizePlanName(customRow?.reception_display_name);
        if (targetName) {
            const byName = smcOfficialCatalog.filter(p => normalizePlanName(p.reception_display_name) === targetName);
            if (byName.length) return smcPlanIdentity(byName[0].reception_display_name, o.tumor_type, o.tumor_type_custom);
        }
        return `C${o.custom_treatment_plan_id}`;
    }

    // Human-readable "what's going on with this prior request right now".
    // Source priority, most to least authoritative:
    //   1. decree_smc_status_tracking (live daily-synced SMC status + letter
    //      text) — but that view only covers what it returns (after
    //      decree_smc_status_tracking_FIX.sql: every submitted case; before
    //      it: only case_status='SUBMITTED', so a request that had already
    //      reached قرار نهائى / خطاب ادارى / ملغى was missing from it).
    //   2. the case's LATEST ATTEMPT row read directly
    //      (smcOtherCaseLatestAttemptById) — the daily sync writes
    //      smc_status_raw / smc_status_normalized there, so this works for
    //      every submitted case regardless of the view.
    //   3. the coarse case_status label, for a case never submitted.
    //
    // isAdminLetter here means "show the letter / response text for this
    // prior request": true for an SMC admin letter however it got recorded
    // — the sync stamps خطاب ادارى as case_status FINAL_DECLINED (see
    // BUCKET_TO_CASE_STATUS in decree_status_and_letters_sync.py), a manual
    // "تحديث الحالة" can stamp the literal ADMIN_LETTER, and the attempt's
    // own smc_status_normalized says Admin_Letter in both cases. A
    // FINAL_DECLINED case with no such marker is still a refusal with a
    // reason, so its saved response text is shown too.
    //
    // `maps` is optional: { tracking, latestAttempt, attemptText } (each a
    // Map keyed by Number(case_id)). Omitted = this module's own smcOther*
    // maps (the main list). The revenue-import dialog passes its own maps,
    // built by smcLoadCaseStatusMaps(), so it never touches the main list's state.
    function smcOtherCaseStatusInfo(o, maps) {
        const tracking = (maps?.tracking || smcOtherCaseTrackingById).get(Number(o.id));
        const attempt = (maps?.latestAttempt || smcOtherCaseLatestAttemptById).get(Number(o.id)) || {};
        const attemptText = (maps?.attemptText || smcOtherCaseAttemptTextById).get(Number(o.id)) || '';
        const isAdminLetter = (tracking && tracking.tracking_bucket === 'admin_letter')
            || attempt.smc_status_normalized === 'Admin_Letter'
            || o.case_status === 'ADMIN_LETTER'
            || o.case_status === 'FINAL_DECLINED';
        return {
            label: (tracking && tracking.live_status)
                || attempt.smc_status_raw
                || SMC_CASE_STATUS_LABELS[o.case_status]
                || o.case_status,
            requestNumber: attempt.website_request_id || '',
            isAdminLetter,
            adminLetterText: (tracking && tracking.admin_letter_response_text) || attemptText || '',
            adminLetterDate: (tracking && tracking.admin_letter_committee_date) || '',
        };
    }

    // Display name for an "other" case (any plan_source) — same resolution
    // order as resolveOtherCasePlanKey() but returning the human-readable
    // name instead of the identity key. Used by the per-row "recent
    // requests for this patient" strip below, where (unlike the same-plan
    // duplicate box) every OTHER plan needs to be named, not just matched.
    //
    // FIXED: a case whose plan doesn't resolve to one of OUR saved plans
    // (official catalog or decree_custom_treatment_plans) — most commonly
    // an admin-letter (خطاب ادارى) case created against a plan that isn't
    // one of our own saved ones — used to fall straight to "بلا خطة", which
    // reads as "no plan at all" when there really is one, just not a saved
    // one. Now it falls back to decree_smc_status_tracking.treatment_plan_text
    // before finally giving up and saying "بلا خطة".
    //
    // NOTE on what that column actually is (confirmed via
    // pg_get_viewdef): it is NOT scraped off the SMC website by the daily
    // status sync. It's `decree_request_attempts.website_submission_treatment_plan`
    // — the treatment-plan text THIS APP itself submitted to SMC, snapshotted
    // onto the attempt at submission time. Since the view only includes cases
    // that have an attempt with a website_request_id (i.e. were actually
    // submitted), this is populated for every row — a case with no plan text
    // here means "never actually submitted to SMC", not "submitted but
    // untracked".
    //
    // Deliberately READ-ONLY: this text is only ever displayed here. It is
    // never written into decree_treatment_plans or
    // decree_custom_treatment_plans — an unmatched plan must stay
    // unmatched and NOT get silently added to the saved-plans catalog.
    //
    // `maps` is optional — same shape/meaning as smcOtherCaseStatusInfo()'s
    // second argument (the revenue-import dialog passes its own maps so it
    // never touches this module's own state).
    function smcOtherCasePlanName(o, maps) {
        if (o.plan_source === 'OFFICIAL') {
            const name = smcOfficialCatalogById.get(Number(o.treatment_plan_id))?.reception_display_name;
            if (name) return name;
        } else {
            const name = smcOtherCustomPlanById[o.custom_treatment_plan_id]?.reception_display_name;
            if (name) return name;
        }
        const tracking = (maps?.tracking || smcOtherCaseTrackingById).get(Number(o.id));
        const raw = (tracking?.treatment_plan_text || '').trim();
        return raw || 'بلا خطة';
    }

    // ─── per-row "recent requests for this patient" quick-scan strip ────────
    // Requested addition: under every entry, a compact line (or two) of
    // every OTHER request made for that SAME patient in the last
    // SMC_DUP_LOOKBACK_DAYS days — plan name, then its current status, with
    // an expand toggle for the admin-letter response text when there is
    // one — so an uncaught duplicate (a plan that doesn't match this row's
    // own plan closely enough to trip computeSmcDuplicates(), or simply
    // something worth a second look) can be caught by eye before sending,
    // without leaving this page. Reuses smcOtherCases — the exact same
    // per-patient, 30-day-window data computeSmcDuplicates() already loads
    // — just scoped to patient_id only here instead of patient_id+planKey,
    // so it covers ALL of that patient's recent requests, not only ones
    // for this row's specific plan.
    function smcPatientRecentRequests(r) {
        return smcOtherCases
            .filter(o => Number(o.patient_id) === Number(r.patient_id))
            .map(o => ({ id: o.id, caseStatus: o.case_status, createdAt: o.created_at, planName: smcOtherCasePlanName(o), ...smcOtherCaseStatusInfo(o) }))
            .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    }

    // Small, distinctly-coloured, one-line-per-request strip — deliberately
    // NOT the same rose "possible duplicate" styling as renderSmcDuplicateBox()
    // (this shows regardless of whether computeSmcDuplicates() flagged
    // anything), so the two visually read as different things: that box is
    // "the system caught a likely duplicate", this strip is "here's the
    // patient's recent history, you judge it".
    function smcRecentRequestColor(it) {
        if (it.isAdminLetter) return '#be123c';                                   // rose — needs a look
        if (it.caseStatus === 'FINAL_APPROVED') return '#15803d';                 // green — resolved fine
        if (it.caseStatus === 'CANCELLED' || it.caseStatus === 'CLOSED') return '#94a3b8'; // muted grey — inactive
        return '#0369a1';                                                         // blue — still in progress
    }
    function renderSmcRecentRequestsStrip(r) {
        const items = smcPatientRecentRequests(r);
        if (!items.length) return '';
        const shown = items.slice(0, 6);
        const line = shown.map(it => {
            const respId = `smc-hist-resp-${Number(r.id)}-${Number(it.id)}`;
            const toggle = it.isAdminLetter
                ? (it.adminLetterText
                    ? ` <span data-action="smc-toggle-admin-letter" data-target="${respId}" style="cursor:pointer;text-decoration:underline;color:#be123c;">عرض نص الخطاب الإداري</span><span id="${respId}" style="display:none;white-space:pre-wrap;background:#fff7ed;border:1px solid #fed7aa;border-radius:4px;padding:2px 5px;margin-inline-start:4px;color:#7c2d12;">${escapeHtml(it.adminLetterText)}${it.adminLetterDate ? ` (لجنة ${escapeHtml(it.adminLetterDate)})` : ''}</span>`
                    : ` <span style="opacity:.65;">— لا يوجد نص خطاب محفوظ بعد</span>`)
                : '';
            return `<span style="color:${smcRecentRequestColor(it)};"><strong>${escapeHtml(it.planName)}</strong>: ${escapeHtml(it.label)}</span>${toggle}`;
        }).join('<span style="color:#cbd5e1;"> &nbsp;|&nbsp; </span>');
        const moreBit = items.length > shown.length ? `<span class="dre-muted"> +${items.length - shown.length} أخرى</span>` : '';
        return `<div class="mt-1" style="font-size:10.5px;line-height:1.7;">
            <span class="dre-muted" style="font-size:10.5px;">طلبات سابقة لهذا المريض خلال آخر ${SMC_DUP_LOOKBACK_DAYS} يوم (${items.length}):</span>
            ${line}${moreBit}
        </div>`;
    }

    // Marks "same patient + same treatment plan" for review BEFORE submission:
    //  - other rows in this list for the same patient/plan (any source), and
    //  - requests for the same patient/plan already in another status
    //    (sent, pending, approved... — cancelled/closed ones are ignored),
    //    made within the last SMC_DUP_LOOKBACK_DAYS days (older prior
    //    requests are not held against a new one — see loadSmcSourceAndDuplicateContext,
    //    which fetches smcOtherCases already restricted to that window).
    // Nothing is blocked or removed automatically; the row is highlighted so a
    // person revises it and removes the extra request first.
    function computeSmcDuplicates() {
        const groups = new Map();
        smcCaseRows.forEach(r => {
            const key = `${r.patient_id}|${r.planKey}`;
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push(r);
        });
        const otherByKey = new Map();
        smcOtherCases.forEach(o => {
            if (SMC_DUP_IGNORED_STATUSES.has(o.case_status)) return;
            const key = `${o.patient_id}|${resolveOtherCasePlanKey(o)}`;
            if (!otherByKey.has(key)) otherByKey.set(key, []);
            otherByKey.get(key).push(o);
        });
        smcCaseRows.forEach(r => {
            const key = `${r.patient_id}|${r.planKey}`;
            const siblings = (groups.get(key) || []).filter(x => Number(x.id) !== Number(r.id));
            const others = (otherByKey.get(key) || []).filter(o => Number(o.id) !== Number(r.id));
            r.duplicateSiblingIds = siblings.map(x => Number(x.id));
            r.duplicateOthers = others.map(o => ({ id: o.id, status: o.case_status, ...smcOtherCaseStatusInfo(o) }));
            r.possibleDuplicate = siblings.length > 0 || others.length > 0;
            const parts = [];
            if (siblings.length) parts.push(`${siblings.length} طلب آخر جاهز لنفس المريض والخطة (${siblings.map(x => `#${x.id} ${x.sourceModule === 'revenue' ? 'من الإيرادات' : 'من طلبات القرارات'}`).join('، ')})`);
            if (others.length) parts.push(`طلب سابق (خلال آخر ${SMC_DUP_LOOKBACK_DAYS} يوم) لنفس المريض والخطة: ${r.duplicateOthers.map(o => `#${o.id} (${o.label})${o.isAdminLetter && o.adminLetterText ? ' — نص الخطاب: ' + o.adminLetterText : (o.isAdminLetter ? ' — لا يوجد نص خطاب محفوظ بعد' : '')}`).join('، ')}`);
            r.duplicateNote = parts.join(' | ');
        });
    }

    // ─── manually closing a request that turns out not to be needed ─────────
    // For a request a person reviews and decides should NOT go out (patient
    // was discharged, plan was replaced, decree already covers it under a
    // different case, etc.) — sets case_status = 'CLOSED' directly on
    // decree_request_cases. This is the SAME status value decree-request-entry.js's
    // own status filter already lists (dreCaseStatus 'CLOSED'); this module
    // just adds the actual write path for it.
    //   - The row disappears from here immediately: the READY_TO_SUBMIT-only
    //     query that builds smcCaseRows will simply no longer return it on
    //     the next load, and it's also removed from the in-memory list right
    //     away for instant feedback.
    //   - It stops counting as a prior/duplicate request for this
    //     patient+plan (see SMC_DUP_IGNORED_STATUSES above) — both here and
    //     the next time revenue.js's create_decree_request_case_v2 RPC call
    //     re-checks for an existing request, PROVIDED that RPC's own
    //     duplicate check excludes CLOSED the same way — that lives in
    //     Postgres, outside these JS files, so it needs confirming/updating
    //     separately if it currently treats any existing row as a duplicate
    //     regardless of status.
    //
    // FIXED — GROUP CLOSE. This used to close only the single row clicked.
    // That is exactly what produced the "I close it, reload, and it's back"
    // relapse: with several READY_TO_SUBMIT rows for the same patient+plan
    // (created against different duplicate decree_treatment_plans catalog
    // ids — see smcPlanKeyForCase()'s comment above), closing ONE of them
    // still left the others sitting there, marked "possible duplicate",
    // which looked like the same entry coming back on every reload. Closing
    // now always closes the WHOLE currently-visible duplicate group in one
    // action — the clicked row plus every sibling computeSmcDuplicates()
    // found for the same patient+plan identity — with one shared reason and
    // one confirmation, in a single batched PATCH. A case that is not part
    // of a duplicate group still closes exactly as before (a group of one).
    async function closeSmcCase(caseId) {
        const row = smcCaseRows.find(r => Number(r.id) === Number(caseId));
        if (!row) return;
        // Recomputed fresh from the live list (not just the cached
        // duplicateSiblingIds on the row) so this can never miss a sibling
        // that was added to smcCaseRows after the last computeSmcDuplicates()
        // pass (e.g. via maybeExpandSmcSearchFromServer()).
        const group = smcCaseRows.filter(r => Number(r.patient_id) === Number(row.patient_id) && r.planKey === row.planKey);
        const groupIds = group.map(r => Number(r.id));
        const promptMsg = groupIds.length > 1
            ? `سبب إغلاق الطلب (سيتم إغلاق ${groupIds.length} طلبات معاً — كلها لنفس المريض ونفس الخطة، ولن تظهر بعد الآن كطلبات مطلوب إرسالها، ولن تُحتسب طلبات سابقة لنفس المريض/الخطة):\n${row.patientName} — ${row.planName}\n(الطلبات: ${groupIds.map(id => `#${id}`).join('، ')})`
            : `سبب إغلاق الطلب (لن يظهر بعد الآن كطلب مطلوب إرساله، ولن يُحتسب كطلب سابق لنفس المريض/الخطة):\n${row.patientName} — ${row.planName}`;
        const reason = global.prompt(promptMsg, '');
        if (reason === null) return; // cancelled
        try {
            const notedReason = reason.trim() ? `[أُغلق يدوياً${groupIds.length > 1 ? ' — ضمن مجموعة تكرار' : ''}] ${reason.trim()}` : `[أُغلق يدوياً${groupIds.length > 1 ? ' — ضمن مجموعة تكرار' : ''}]`;
            // Each row can carry different existing notes, so notes are
            // appended per-row (one PATCH per id) rather than overwritten
            // with a single shared value; case_status is set on all of them
            // together via the same in.() filter PostgREST already uses
            // elsewhere in this file for batched updates.
            // FIXED — silent no-op close. decree_request_cases has RLS enabled
            // but (per the table's own policy list) only a SELECT policy —
            // there is no UPDATE policy for this table at all. Under Postgres
            // RLS, a command with no matching policy simply touches ZERO
            // rows; it is not a permission error. Without `Prefer:
            // return=representation` PostgREST answers 204 No Content either
            // way, so this PATCH looked like it succeeded even when it
            // updated nothing — the row vanished from THIS PAGE (removed from
            // smcCaseRows locally) but case_status in the database never
            // actually changed to CLOSED, so a reload re-fetched it as
            // READY_TO_SUBMIT again. That's the exact "I close it, refresh,
            // it's back" bug. Real fix is a DB-side UPDATE policy on
            // decree_request_cases (see the SQL delivered alongside this
            // file) — this change is the defense-in-depth half: ask
            // PostgREST to return the updated rows and check we actually got
            // one back per id, so a future silent 0-row "success" surfaces as
            // a visible error instead of quietly reverting on reload.
            const patchResults = await Promise.all(group.map(r => {
                const newNotes = [r.notes, notedReason].filter(Boolean).join('\n');
                return axios.patch(`${SUPABASE_URL}/rest/v1/decree_request_cases?id=eq.${Number(r.id)}`,
                    { case_status: 'CLOSED', notes: newNotes },
                    { headers: { ...getHeaders(), Prefer: 'return=representation' } });
            }));
            const noopIds = group
                .map((r, i) => ({ id: Number(r.id), updated: Array.isArray(patchResults[i].data) && patchResults[i].data.length > 0 }))
                .filter(x => !x.updated)
                .map(x => x.id);
            if (noopIds.length) {
                toast(`تعذر إغلاق ${noopIds.length === group.length ? 'الطلب' : 'بعض الطلبات'} فعلياً (لم يتغير شيء في قاعدة البيانات — على الأرجح صلاحية UPDATE مفقودة على decree_request_cases): ${noopIds.map(id => `#${id}`).join('، ')}`, 'error');
            }
            const closedIds = groupIds.filter(id => !noopIds.includes(id));
            const closedSet = new Set(closedIds);
            smcCaseRows = smcCaseRows.filter(r => !closedSet.has(Number(r.id)));
            closedIds.forEach(id => smcSelectedIds.delete(id));
            computeSmcDuplicates();
            renderSmcSubmissionPanel();
            if (closedIds.length) {
                toast(closedIds.length > 1
                    ? `تم إغلاق ${closedIds.length} طلبات فعلياً — لن تظهر بعد الآن كطلبات مطلوب إرسالها`
                    : 'تم إغلاق الطلب فعلياً — لن يظهر بعد الآن كطلب مطلوب إرساله', 'success');
            }
        } catch (error) {
            toast(error.response?.data?.message || error.response?.data?.hint || error.message || 'تعذر إغلاق الطلب', 'error');
        }
    }

    // Loads revenue->case links and the same patients' other cases. Both are
    // best-effort: a failure (e.g. decree_revenue_link_migration.sql not run
    // yet) only means no revenue badge / fewer duplicate hints, never a blank list.
    // LOAD FIX: this used to download EVERY revenue entry that has a linked case (tens of thousands of rows) on every load.
    // Now only the links of the cases actually on screen are read (chunks of 200 ids).
    async function fetchRevenueLinksFor(caseIds) {
        const ids = [...new Set((caseIds || []).filter(Boolean).map(Number))];
        const out = [];
        for (let i = 0; i < ids.length; i += 200) {
            const res = await axios.get(`${SUPABASE_URL}/rest/v1/revenue_entries?select=id,revenue_date,decree_request_case_id&decree_request_case_id=in.(${ids.slice(i, i + 200).join(',')})`, { headers: getHeaders() });
            out.push(...(res.data || []));
        }
        return out;
    }
    async function loadSmcSourceAndDuplicateContext(patientIds, caseIds) {
        try {
            const links = await fetchRevenueLinksFor(caseIds);
            smcRevenueLinks = new Map(links.map(l => [Number(l.decree_request_case_id), { entryId: l.id, revenueDate: l.revenue_date }]));
            smcRevenueLinksError = '';
        } catch (error) {
            console.warn('[smc-submissions] could not load revenue->case links (has decree_revenue_link_migration.sql been run?)', error.response?.data?.message || error.message);
            smcRevenueLinks = new Map();
            smcRevenueLinksError = error.response?.data?.message || error.message || 'خطأ غير معروف';
        }
        smcOtherCases = [];
        smcOtherCustomPlanById = {};
        smcOtherCaseTrackingById = new Map();
        smcOtherCaseAttemptTextById = new Map();
        smcOtherCaseLatestAttemptById = new Map();
        try {
            const ids = [...new Set((patientIds || []).filter(Boolean))];
            const cutoffIso = new Date(Date.now() - SMC_DUP_LOOKBACK_DAYS * 24 * 60 * 60 * 1000).toISOString();
            for (let i = 0; i < ids.length; i += 100) {
                const chunk = ids.slice(i, i + 100);
                const res = await axios.get(`${SUPABASE_URL}/rest/v1/decree_request_cases?select=id,patient_id,plan_source,treatment_plan_id,custom_treatment_plan_id,case_status,created_at,tumor_type,tumor_type_custom&patient_id=in.(${chunk.join(',')})&case_status=neq.READY_TO_SUBMIT&created_at=gte.${cutoffIso}`, { headers: getHeaders() });
                smcOtherCases = smcOtherCases.concat(res.data || []);
            }

            // Resolve custom-plan NAMES for any "other" case that was created
            // against a custom plan, so resolveOtherCasePlanKey() can match it
            // by name against smcOfficialCatalog (see that function's comment —
            // this is the fix for duplicates that were previously missed).
            const customIds = [...new Set(smcOtherCases.filter(o => o.plan_source !== 'OFFICIAL').map(o => o.custom_treatment_plan_id).filter(Boolean))];
            if (customIds.length) {
                const res = await axios.get(`${SUPABASE_URL}/rest/v1/decree_custom_treatment_plans?select=id,reception_display_name&id=in.(${customIds.join(',')})`, { headers: getHeaders() });
                smcOtherCustomPlanById = Object.fromEntries((res.data || []).map(p => [p.id, p]));
            }

            // Live SMC status (same view decree-status-tracking.js reads) for
            // the "other" cases, so the duplicate flag can show what's
            // ACTUALLY happening with the prior request (e.g. "لجنة طبية")
            // instead of just the coarse case_status column, and surface the
            // admin-letter response text when there is one. Best-effort: a
            // case with no sync yet (or the view/migration not present)
            // simply falls back to the case_status label in smcOtherCaseStatusInfo().
            const caseIds = smcOtherCases.map(o => o.id).filter(Boolean);
            for (let i = 0; i < caseIds.length; i += 100) {
                const chunk = caseIds.slice(i, i + 100);
                try {
                    const res = await axios.get(`${SUPABASE_URL}/rest/v1/decree_smc_status_tracking?select=case_id,live_status,tracking_bucket,admin_letter_response_text,admin_letter_committee_date,treatment_plan_text&case_id=in.(${chunk.join(',')})`, { headers: getHeaders() });
                    (res.data || []).forEach(t => smcOtherCaseTrackingById.set(Number(t.case_id), t));
                } catch (trackingError) {
                    console.warn('[smc-submissions] could not load live SMC status for prior requests (decree_smc_status_tracking.sql run?)', trackingError.response?.data?.message || trackingError.message);
                    break; // don't keep retrying per-chunk once the view itself is missing
                }
            }

            // Read the prior cases' attempts directly (same table
            // decree-request-entry.js reads) for two things the view can't
            // reliably give: (a) the latest attempt's real SMC status +
            // request number, and (b) the admin-letter response text —
            // decree_request_attempts.response_text, the same field the
            // daily sync fills and the manual "تحديث الحالة" panel edits.
            // Ordered newest-first, so the first row seen per case is its
            // latest attempt and the first non-empty response_text seen is
            // the most recent letter text. NOTE: no response_text filter
            // here any more — the old `response_text=not.is.null` filter
            // also hid the status of every attempt that had no text yet.
            for (let i = 0; i < caseIds.length; i += 100) {
                const chunk = caseIds.slice(i, i + 100);
                try {
                    const res = await axios.get(`${SUPABASE_URL}/rest/v1/decree_request_attempts?select=case_id,website_request_id,response_text,smc_status_raw,smc_status_normalized,created_at&case_id=in.(${chunk.join(',')})&order=created_at.desc&limit=5000`, { headers: getHeaders() });
                    (res.data || []).forEach(a => {
                        const cid = Number(a.case_id);
                        if (!smcOtherCaseLatestAttemptById.has(cid)) {
                            smcOtherCaseLatestAttemptById.set(cid, {
                                website_request_id: a.website_request_id || '',
                                smc_status_raw: a.smc_status_raw || '',
                                smc_status_normalized: a.smc_status_normalized || '',
                            });
                        }
                        if (!smcOtherCaseAttemptTextById.has(cid) && a.response_text) {
                            smcOtherCaseAttemptTextById.set(cid, a.response_text);
                        }
                    });
                } catch (attemptError) {
                    console.warn('[smc-submissions] could not load attempts for prior requests', attemptError.response?.data?.message || attemptError.message);
                    break;
                }
            }
        } catch (error) {
            console.warn('[smc-submissions] could not load other cases for duplicate check', error.response?.data?.message || error.message);
            smcOtherCases = [];
        }
    }

    // Builds one smcCaseRows entry from a raw case + its already-resolved
    // patient/plan. Factored out so both the normal load (all
    // READY_TO_SUBMIT cases) and maybeExpandSmcSearchFromServer() (a
    // targeted fetch of specific cases when the local search comes up
    // empty) build rows the exact same way.
    function buildSmcCaseRow(c, patient, plan) {
        // planText (used for search + display) can fall back to the
        // website name so search still finds the row by whatever text it
        // has. The READINESS check below deliberately does NOT use this
        // fallback — mdtText is checked on its own.
        const mdtText = plan?.mdt_treatment_plan_text || '';
        const planText = plan ? (mdtText || plan.website_submission_treatment_plan || '') : '';

        const issues = [];
        if (!patient) issues.push('لم يتم العثور على بيانات المريض المرتبط بهذا الطلب — تحقق من ربط الطلب بالمريض الصحيح.');
        // FIXED: this used to gate on smcCancerAliases.has(c.tumor_type)
        // for EVERY tumor_type, including OTHER_ONCOLOGY — but
        // OTHER_ONCOLOGY is, by decree-request-entry.js's own
        // deriveTumorTypeFromCancerGroup() design, always a REAL,
        // already-catalogued cancer type (its exact diagnosis text lives
        // in tumor_type_custom and is guaranteed to be one the pipeline's
        // TUMOR_TYPE_ALIASES already recognizes — see
        // decree_submission_prepare.py's resolution order) — it just
        // isn't one of the ~42 fixed dropdown codes. Blocking it here on
        // an admin-maintained cancer_type_aliases row that was never
        // actually required was exactly why cases decree-request-entry.js
        // showed as ready kept showing here as "غير مربوط". Only
        // OTHER_CUSTOM — a cancer_type_group with genuinely NO match
        // anywhere, the one case the pipeline truly cannot resolve on its
        // own — still needs a human-added mapping before it can go out.
        if (!c.tumor_type) issues.push('لم يتم تحديد نوع الورم لهذا الطلب — عدّل الطلب وحدد نوع الورم.');
        else if (c.tumor_type === 'OTHER_CUSTOM' && !smcCancerAliases.has(c.tumor_type))
            issues.push(`نوع الورم مسجّل كـ «مخصص» ("${escapeHtml(c.tumor_type_custom || 'غير محدد')}") — لم يعد مسموحاً. افتح الطلب في وحدة طلبات القرارات ← تعديل ← اختر نوع السرطان الفعلي للمريض من القائمة ثم احفظ.`);
        if (!plan) issues.push('لا توجد خطة علاجية مرتبطة بهذا الطلب — أضف خطة علاجية قبل الإرسال.');
        // Deliberately checks mdtText, NOT the fallback-inclusive planText
        // — a plan that only has the website name filled in (no real MDT
        // text) must NOT be marked ready, because the submission script
        // sends this exact "نص خطة MDT" field as the treatment plan.
        // Letting a website-name-only plan through here is what was
        // causing the site to receive the website name where the MDT text
        // belonged.
        else if (!mdtText.trim()) issues.push('الخطة العلاجية المرتبطة بهذا الطلب لا تحتوي على "نص خطة MDT" — يوجد فقط الاسم الرسمي للموقع، وهذا غير كافٍ لأن السكربت يرسل نص خطة MDT تحديداً. أكمل نص خطة MDT من كتالوج الخطط قبل الإرسال.');

        const openRequirements = smcRequirementsByCase.get(c.id) || [];
        // an open administrative letter of the same patient + plan that still has to be worked in the top-up module
        const topupBlock = smcTopupBlockByCase.get(Number(c.id)) || null;
        const topupReady = smcTopupReadyByCase.get(Number(c.id)) || null;     // READY letter: informational only, never a block
        if (topupBlock) {
            const names = topupBlock.map(k => k.reported ? 'خطاب إداري' : `${SMC_TOPUP_KIND_AR[smcTopupKind(k)] || 'خطاب'}${k.request_number ? ` — طلب #${k.request_number}` : ''}${(k.linked && SMC_EVIDENCE_AR[k.evidence_status]) ? ` — ${SMC_EVIDENCE_AR[k.evidence_status]}` : ''}`).join('، ');
            issues.push(topupBlock.every(k => k.linked)
                ? `هذا الطلب مرتبط بخطاب إداري (${names}) لم يكتمل بعد (الفواتير أو عدد الدورات أو التقرير) فلن يُرسل. أكمله من «متابعة الخطابات الإداريه».`
                : `للمريض خطاب إداري مفتوح لنفس الخطة (${names}) لم يُعالج بعد. عالجه من «متابعة الخطابات الإداريه» ثم يعود هذا الطلب جاهزاً للإرسال.`);
        }
        const baseErrorTab = classifySmcErrorTab(openRequirements);
        // the newest OPEN requirement was written BEFORE the last submission attempt: that attempt left no new error row, so the text shown
        // (and the tab it decides) may describe an older attempt - flagged on the row instead of silently trusted
        const reqAt = Date.parse(smcReqNewestAt.get(c.id) || ''), attAt = Date.parse(smcLastAttemptAt.get(Number(c.id)) || '');
        const staleRequirement = !!(openRequirements.length && Number.isFinite(reqAt) && Number.isFinite(attAt) && reqAt + 60000 < attAt);
        return {
            ...c,
            patientName: patient?.name || `مريض #${c.patient_id}`,
            patientFileNumber: patient?.patient_file_number || '',
            // national_id wasn't carried onto the row before — needed so
            // the search box below can match by ID number, same as the
            // decree-request-entry cases tab.
            nationalId: patient?.national_id || '',
            planName: plan?.reception_display_name || 'بلا خطة',
            // Full treatment-plan text (MDT submission text, falling back
            // to the official website wording) kept on the row too, so a
            // search can match text that's part of the plan but not in
            // its short display name.
            planText,
            // Same data decree-request-entry.js shows/export for a request —
            // all read from the plan: category (Scan/Surgery/blank), MDT form
            // text and medical-report text.
            categoryLabel: smcCategoryLabel(plan?.default_request_category),
            categoryValue: smcCategoryValue(plan?.default_request_category),
            mdtText: mdtText,
            reportText: plan?.medical_report_treatment_plan_text || '',
            planKey: smcPlanKeyForCase(c, plan),
            // 'revenue' when the request was created from the revenue module.
            sourceModule: smcRevenueLinks.has(Number(c.id)) ? 'revenue' : 'decree_request_entry',
            revenueDate: smcRevenueLinks.get(Number(c.id))?.revenueDate || null,
            possibleDuplicate: false,
            duplicateNote: '',
            duplicateSiblingIds: [],
            duplicateOthers: [],
            issues,
            openRequirements,
            staleRequirement,
            staleRequirementAt: staleRequirement ? smcReqNewestAt.get(c.id) : null,
            lastAttemptAt: smcLastAttemptAt.get(Number(c.id)) || null,
            // Which tab this row belongs in — null means "no prior error",
            // i.e. it stays in the plain ready-to-submit tab. See
            // classifySmcErrorTab() / SMC_ERROR_TABS above.
            // the top-up tab wins over «no error» / the gate warning / «other errors»; real SMC-side errors keep their own tab
            errorTab: (topupBlock && (!baseErrorTab || ['gate_warning', 'other_errors'].includes(baseErrorTab))) ? SMC_TOPUP_TAB.key : baseErrorTab,
            topupBlock,
            topupReady,
            ready: issues.length === 0,
        };
    }

    // OPEN requirements, newest first. Two fixes versus the old plain GET: (1) it is PAGED - a plain GET stops at the server row cap
    // (1000) and OPEN rows pile up for every case ever failed, so a case could lose its newest error; (2) ties on created_at are broken
    // by id.desc, so «the newest requirement» is always the same row on every load (the tab never depends on arbitrary row order).
    async function smcFetchOpenRequirements() {
        const base = `${SUPABASE_URL}/rest/v1/decree_request_requirements?select=case_id,requirement_text,created_at&status=eq.OPEN`;
        let data;
        try { data = await fetchAllRows(`${base}&order=created_at.desc,id.desc`); }
        catch (_) { data = await fetchAllRows(`${base}&order=created_at.desc`); }
        return { data };
    }
    // newest attempt time per ready case - only used to flag a requirement that is OLDER than the last attempt (see staleRequirement)
    async function smcLoadLastAttemptTimes(caseIds) {
        smcLastAttemptAt = new Map();
        for (let i = 0; i < caseIds.length; i += 100) {
            try {
                const res = await axios.get(`${SUPABASE_URL}/rest/v1/decree_request_attempts?select=case_id,created_at&case_id=in.(${caseIds.slice(i, i + 100).join(',')})&order=created_at.desc&limit=2000`, { headers: getHeaders() });
                (res.data || []).forEach(a => { const k = Number(a.case_id); if (!smcLastAttemptAt.has(k)) smcLastAttemptAt.set(k, a.created_at); });
            } catch (e) { console.warn('[smc-submissions] last-attempt times not loaded', e?.message || e); break; }
        }
    }

    async function loadSmcSubmissionData() {
        const root = getSection()?.querySelector('#smcResults');
        if (root) root.innerHTML = '<div class="text-center text-slate-400 py-10">جارٍ التحميل...</div>';
        clearSmcMessage();
        // Not awaited: only feeds the notice above the tabs, must never delay the list.
        refreshRevenueImportCount();
        try {
            // PostgREST's default row cap (commonly 1000) applies here
            // regardless of any ?limit= passed — the exact symptom
            // reported earlier ("1000 طلب", a suspiciously round number).
            // fetchAllRows() pages through with the Range header so a
            // request past that point still loads in full.
            const readyCasesUrl = `${SUPABASE_URL}/rest/v1/decree_request_cases?select=*&case_status=eq.READY_TO_SUBMIT&order=created_at.asc`;
            const readyCasesPromise = fetchAllRows(readyCasesUrl).then(data => ({ data }));
            const [casesRes, reqRes, aliasRes, reviewAttemptsRes] = await Promise.all([
                readyCasesPromise,
                smcFetchOpenRequirements(),
                axios.get(`${SUPABASE_URL}/rest/v1/cancer_type_aliases?select=module_cancer_code&is_active=eq.true`, { headers: getHeaders() }),
                // NEW: cases currently parked waiting for a human to review
                // the freshly-extracted document (case_status = 'PENDING',
                // so the READY_TO_SUBMIT query above never sees them) —
                // PLUS same-patient sibling cases parked at
                // 'awaiting_linked_review' (see smcReviewRows comment
                // above), so those don't just vanish from view either.
                // FIXED: now also fetches 'approved' attempts — these are
                // cases that were labeled/approved (via the review modal
                // or the master-key flow below) but never actually had
                // phase="finalize" triggered afterward. Before this, an
                // approved-but-not-yet-finalized case had NOWHERE to
                // render: gone from this list (wrong status) AND not yet
                // in the ready list (case_status is still 'PENDING' until
                // finalize succeeds) — it just silently vanished from the
                // screen. Stale rows whose case already reached
                // case_status='SUBMITTED' are filtered out below (by
                // reviewCaseById), since write_submission_result() never
                // touches document_review_status, so a long-finalized
                // attempt would otherwise show up here forever too.
                // LOAD FIX: was decree_request_attempts?...&document_review_status=in.(...approved) - EVERY attempt ever approved, each with its whole
                // pipeline_state JSON, filtered down in the browser. smc_review_queue (patient_file_hardening.sql) does the same filtering in the
                // database (live cases only, newest attempt per case) and returns just the 5 fields this screen reads.
                axios.get(`${SUPABASE_URL}/rest/v1/smc_review_queue?select=id,case_id,document_review_status,pipeline_state&order=id.desc&limit=500`, { headers: getHeaders() }),
            ]);
            const rawCases = casesRes.data || [];
            const reviewAttempts = reviewAttemptsRes.data || [];

            smcRequirementsByCase = new Map();
            smcReqNewestAt = new Map();
            (reqRes.data || []).forEach(r => {
                if (!smcRequirementsByCase.has(r.case_id)) smcRequirementsByCase.set(r.case_id, []);
                smcRequirementsByCase.get(r.case_id).push(r.requirement_text);
                if (!smcReqNewestAt.has(r.case_id)) smcReqNewestAt.set(r.case_id, r.created_at);   // rows arrive newest-first
            });
            smcCancerAliases = new Set((aliasRes.data || []).map(a => a.module_cancer_code));

            if (!rawCases.length && !reviewAttempts.length) {
                smcCaseRows = [];
                smcRevenueLinks = new Map();
                smcOtherCases = [];
                smcReviewRows = [];
                smcOrphanReviewRows = [];
                smcSelectedIds.clear();
                renderSmcSubmissionPanel();
                return;
            }

            // Cases behind the pending-review attempts aren't in rawCases
            // (they're case_status = 'PENDING', excluded by that query) —
            // fetch them separately so review rows can show a name/plan too.
            const reviewCaseIds = [...new Set(reviewAttempts.map(a => a.case_id).filter(Boolean))];
            const reviewCasesRes = reviewCaseIds.length
                ? await axios.get(`${SUPABASE_URL}/rest/v1/decree_request_cases?select=id,patient_id,case_status,tumor_type,tumor_type_custom&id=in.(${reviewCaseIds.join(',')})`, { headers: getHeaders() })
                : { data: [] };
            const reviewCaseById = Object.fromEntries((reviewCasesRes.data || []).map(c => [c.id, c]));

            // FIX (ghost rows #1): the attempts query above returns EVERY
            // attempt in a review status, not just each case's latest one.
            // A retry creates a new attempt, but the older one keeps its
            // 'pending_review' / 'awaiting_linked_review' / 'approved'
            // value forever, so it kept rendering as a dead row. Look up
            // each case's newest attempt (id + number only — tiny payload)
            // and treat every older attempt as superseded.
            // smc_review_queue already returns only each case's NEWEST attempt, so the extra attempts query that used to run here is gone.
            const latestAttemptByCase = {};
            // FIX (ghost rows #2): only SUBMITTED was treated as "finished".
            // Cases that ended CLOSED / CANCELLED / ADMIN_LETTER /
            // FINAL_DECLINED (or were sent back to READY_TO_SUBMIT) kept
            // their review attempt and showed up here forever.
            const SMC_REVIEW_DEAD_CASE_STATUSES = new Set(['SUBMITTED', 'CLOSED', 'CANCELLED', 'ADMIN_LETTER', 'FINAL_DECLINED', 'READY_TO_SUBMIT']);

            const patientIds = [...new Set([
                ...rawCases.map(c => c.patient_id),
                ...Object.values(reviewCaseById).map(c => c.patient_id),
            ].filter(Boolean))];
            const officialPlanIds = [...new Set(rawCases.filter(c => c.plan_source === 'OFFICIAL').map(c => c.treatment_plan_id).filter(Boolean))];
            const customPlanIds = [...new Set(rawCases.filter(c => c.plan_source !== 'OFFICIAL').map(c => c.custom_treatment_plan_id).filter(Boolean))];

            // The official catalog table has 2000+ active rows in
            // practice — past PostgREST/Supabase's default server-side
            // max-rows cap (commonly 1000), which silently overrides a
            // client-passed ?limit=. A plain axios.get with &limit= here
            // was only ever getting back a partial catalog, so any custom
            // plan whose matching official row fell outside that partial
            // page still failed to resolve and kept showing "no MDT text"
            // even though the tie itself, and the target plan's data,
            // were both fine. fetchAllRows() pages through the full
            // catalog with the Range header instead.
            const catalogUrl = `${SUPABASE_URL}/rest/v1/decree_treatment_plans?select=id,reception_display_name,mdt_treatment_plan_text,website_submission_treatment_plan,website_protocol_code,default_request_category,medical_report_treatment_plan_text&is_active=eq.true`;
            const catalogPromise = smcCachedCatalog(catalogUrl).then(data => ({ data }));
            const [patientsRes, officialRes, customRes, catalogRes] = await Promise.all([
                patientIds.length ? axios.get(`${SUPABASE_URL}/rest/v1/patients?select=id,name,national_id,patient_file_number&id=in.(${patientIds.join(',')})`, { headers: getHeaders() }) : Promise.resolve({ data: [] }),
                officialPlanIds.length ? axios.get(`${SUPABASE_URL}/rest/v1/decree_treatment_plans?select=id,reception_display_name,mdt_treatment_plan_text,website_submission_treatment_plan,website_protocol_code,default_request_category,medical_report_treatment_plan_text&id=in.(${officialPlanIds.join(',')})`, { headers: getHeaders() }) : Promise.resolve({ data: [] }),
                customPlanIds.length ? axios.get(`${SUPABASE_URL}/rest/v1/decree_custom_treatment_plans?select=id,reception_display_name,mdt_treatment_plan_text,website_submission_treatment_plan&id=in.(${customPlanIds.join(',')})`, { headers: getHeaders() }) : Promise.resolve({ data: [] }),
                // Full active official catalog, fetched on every load (not
                // just in the search-expansion fallback) so
                // resolvePlanForCase() can tell whether a custom plan was
                // later tied to an official one.
                catalogPromise,
            ]);

            const patientById = Object.fromEntries((patientsRes.data || []).map(p => [p.id, p]));
            const officialPlanById = Object.fromEntries((officialRes.data || []).map(p => [p.id, p]));
            const customPlanById = Object.fromEntries((customRes.data || []).map(p => [p.id, p]));
            smcOfficialCatalog = catalogRes.data || [];
            rebuildSmcOfficialCatalogIndex();

            // NEW: build the review-queue rows — one per pending_review OR
            // awaiting_linked_review attempt, carrying exactly what
            // DocumentReview.mount() needs (caseId, reviewUrl, nationalId)
            // plus display fields. 'linked' rows never had their own
            // review_url written (link_sibling_to_pending_review() in
            // decree_submission_prepare.py deliberately doesn't upload a
            // second copy or set one) — they're informational only, so
            // reviewUrl staying null for them is expected, not a bug.
            smcReviewRows = reviewAttempts
                .filter(a => {
                    // Drop stale rows: attempt still says 'approved' or
                    // 'awaiting_linked_review' but the case already made
                    // it all the way to SUBMITTED in a previous run (or
                    // the case row is gone entirely) — nothing left to do,
                    // these would otherwise sit here forever since neither
                    // finalize.py nor prepare.py ever revisits
                    // document_review_status once a case is SUBMITTED.
                    const c = reviewCaseById[a.case_id];
                    if (!c || SMC_REVIEW_DEAD_CASE_STATUSES.has(c.case_status)) return false;
                    // superseded by a newer attempt on the same case
                    if (latestAttemptByCase[a.case_id] && latestAttemptByCase[a.case_id] !== a.id) return false;
                    return true;
                })
                .map(a => {
                    const c = reviewCaseById[a.case_id];
                    const patient = patientById[c.patient_id];
                    const pipelineState = (typeof a.pipeline_state === 'string')
                        ? (() => { try { return JSON.parse(a.pipeline_state); } catch (_) { return {}; } })()
                        : (a.pipeline_state || {});
                    const kind = a.document_review_status === 'awaiting_linked_review' ? 'linked'
                        : a.document_review_status === 'approved' ? 'approved_pending_finalize'
                        : 'primary';
                    return {
                        attemptId: a.id,
                        caseId: a.case_id,
                        kind,
                        patientName: patient?.name || `مريض #${c.patient_id}`,
                        patientFileNumber: patient?.patient_file_number || '',
                        nationalId: patient?.national_id || '',
                        tumorType: c?.tumor_type || '',
                        tumorTypeCustom: c?.tumor_type_custom || '',
                        reviewUrl: pipelineState.review_url || null,
                        reviewMode: pipelineState.review_mode === 'delta' ? 'delta' : 'full',
                        deltaCount: Array.isArray(pipelineState.delta_ids) ? pipelineState.delta_ids.length : 0,
                        preRequestId: pipelineState.pre_request_id || '',
                        linkedPrimaryCaseId: pipelineState.linked_primary_case_id ?? null,
                        // Any OPEN decree_request_requirements row for this case —
                        // e.g. a previous finalize attempt that failed on the SMC
                        // site ("max entries reached" etc). See comment above
                        // reviewAttemptsRes: the backend currently leaves
                        // document_review_status='approved' on failure instead of
                        // moving the case to a distinct error state, so without
                        // this the operator has no way to tell "just approved,
                        // never finalized" apart from "already failed once" —
                        // both look identical in this queue otherwise.
                        openRequirements: smcRequirementsByCase.get(a.case_id) || [],
                    };
                })
                // a 'primary' row with no review_url has nothing to mount
                // yet — shouldn't happen, but don't render a dead button
                // if it does. 'linked'/'approved_pending_finalize' rows
                // don't need one (nothing left to review for either).
                .filter(r => r.kind !== 'primary' || r.reviewUrl);

            // FIX (ghost rows #3): a 'linked' row only means something while
            // its primary/approved row is on screen. The filter above drops
            // a primary with no review_url, and primaries disappear once
            // approved+finalized — leaving their linked siblings behind
            // saying "waiting for patient's document" with nothing to
            // review. Those orphans are moved out of the queue and offered
            // for bulk cleanup.
            smcOrphanReviewRows = [];
            {
                const liveCaseIds = new Set(smcReviewRows.filter(r => r.kind !== 'linked').map(r => Number(r.caseId)));
                const liveKeys = new Set(smcReviewRows.filter(r => r.kind !== 'linked').map(r => r.nationalId || `patient:${r.patientName}`));
                smcReviewRows = smcReviewRows.filter(r => {
                    if (r.kind !== 'linked') return true;
                    const hasPrimary = r.linkedPrimaryCaseId != null
                        ? liveCaseIds.has(Number(r.linkedPrimaryCaseId))
                        : liveKeys.has(r.nationalId || `patient:${r.patientName}`);
                    if (!hasPrimary) smcOrphanReviewRows.push(r);
                    return hasPrimary;
                });
            }

            // Defensive UI deduplication for legacy duplicate attempts: only
            // one actual document-review card is shown per patient. Sibling
            // rows remain informational, but never create a second review
            // action for the same PDF.
            const seenReviewPatients = new Set();
            smcReviewRows = smcReviewRows.filter(r => {
                if (r.kind !== 'primary' && r.kind !== 'approved_pending_finalize') return true;
                const key = r.nationalId || `patient:${r.patientName}`;
                if (seenReviewPatients.has(key)) return false;
                seenReviewPatients.add(key);
                return true;
            });

            // Task 5 (frontend): build per-patient groups so the review queue
            // can show all of a patient's pending entries under one card.
            // Key = nationalId (preferred) or patient name as fallback.
            smcReviewGroupsByPatient = new Map();
            smcReviewRows.forEach(r => {
                const key = r.nationalId || `patient:${r.patientName}`;
                if (!smcReviewGroupsByPatient.has(key)) smcReviewGroupsByPatient.set(key, []);
                smcReviewGroupsByPatient.get(key).push(r);
            });


            // FIXED: use resolvePlanForCase() here too (previously this
            // used the raw FK lookup directly, which is the call site
            // that actually populates the normal list you see on open —
            // resolvePlanForCase() was only ever wired into the search-
            // expansion fallback, so this main view never benefited from
            // the "tie custom plan to official plan" resolution at all).
            await loadSmcSourceAndDuplicateContext(rawCases.map(c => c.patient_id), rawCases.map(c => c.id));
            smcTopupReadyByCase = new Map();
            smcTopupBlockByCase = await loadSmcTopupBlocks(rawCases);
            await smcLoadLastAttemptTimes(rawCases.map(c => Number(c.id)).filter(Number.isFinite));
            smcCaseRows = rawCases.map(c => buildSmcCaseRow(c, patientById[c.patient_id], resolvePlanForCase(c, officialPlanById, customPlanById)));
            computeSmcDuplicates();
            // Prune selections pointing at ids that no longer exist in the
            // freshly-loaded set (e.g. a case that just got sent/removed by
            // another tab) — keeps the "(N)" count on the send-selected
            // button honest after a background refresh.
            const stillPresentIds = new Set(smcCaseRows.map(r => Number(r.id)));
            [...smcSelectedIds].forEach(id => { if (!stillPresentIds.has(id)) smcSelectedIds.delete(id); });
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
        if (!smcReviewRows.length && !smcOrphanReviewRows.length) { wrap.classList.add('hidden'); root.innerHTML = ''; return; }
        wrap.classList.remove('hidden');

        const primaryCount = smcReviewRows.filter(r => r.kind === 'primary' && r.reviewUrl && !smcFinishedDocs.has(Number(r.caseId))).length;
        const finishedCount = smcFinishedDocs.size;
        const approvedRows = smcReviewRows.filter(r => r.kind === 'approved_pending_finalize');

        // Master-key bar: one button walks through every 'primary' row in
        // a single dialog (label + approve each, back to back, no
        // closing/reopening in between); once approved cases pile up
        // (from that flow OR from reviewing them individually earlier),
        // a second button sends all of them to finalize in one go.
        const controlsHtml = `
            <div class="flex items-center gap-2 flex-wrap mb-2">
                ${smcOrphanReviewRows.length > 0 ? `
                    <button data-action="smc-clear-orphans" title="طلبات عالقة بلا مستند للمراجعة — إزالتها دفعة واحدة" class="px-3 py-1.5 rounded-lg text-sm bg-rose-50 text-rose-700 border border-rose-200 hover:bg-rose-100 font-semibold">
                        <i class="ri-brush-2-line"></i> تنظيف الصفوف العالقة (${smcOrphanReviewRows.length})
                    </button>` : ''}
                ${primaryCount > 0 ? `
                    <button data-action="smc-master-review" class="px-3 py-1.5 rounded-lg text-sm bg-indigo-700 text-white hover:bg-indigo-800 font-semibold">
                        <i class="ri-key-2-line"></i> مراجعة الكل بالتتابع (${primaryCount})
                    </button>` : ''}
                ${finishedCount > 0 ? `
                    <button data-action="smc-upload-finished" class="px-3 py-1.5 rounded-lg text-sm bg-amber-600 text-white hover:bg-amber-700 font-semibold" ${smcBatchUploading ? 'disabled' : ''}>
                        <i class="ri-upload-cloud-2-line"></i> اعتماد ورفع المنتهية (${finishedCount})
                    </button>` : ''}
                ${approvedRows.length > 0 ? `
                    <button data-action="smc-finalize-approved-all" class="px-3 py-1.5 rounded-lg text-sm bg-emerald-600 text-white hover:bg-emerald-700 font-semibold">
                        <i class="ri-send-plane-2-fill"></i> إرسال كل الموافق عليها للتوقيع (${approvedRows.length})
                    </button>` : ''}
            </div>`;

        // Task 5 (frontend): render grouped by patient — all of a patient's
        // pending entries appear under one card so the operator sees the
        // full picture (e.g. "3 entries for this patient, one PDF to review").
        // 'linked' rows (same-patient siblings of a 'primary' row already
        // in this list) get a plain informational badge — nothing to
        // review a second time, it finishes automatically once the
        // primary case is approved. 'approved_pending_finalize' rows were
        // already labeled/approved (individually or via the master-key
        // flow) but haven't been sent for signing yet — get their own
        // "send" button, so choosing "one by one" after the master flow
        // is always possible, not just "all at once".
        const patientGroupCards = [];
        smcReviewGroupsByPatient.forEach((groupRows, _patientKey) => {
            // The primary/approved row drives the card; linked rows are shown
            // as sub-items underneath it.
            const primaryRow = groupRows.find(r => r.kind === 'primary' || r.kind === 'approved_pending_finalize') || groupRows[0];
            const linkedRows = groupRows.filter(r => r !== primaryRow);
            const r = primaryRow;
            const bg = r.kind === 'linked' ? '#f8fafc' : r.kind === 'approved_pending_finalize' ? '#ecfdf5' : '#eff6ff';
            let action;
            if (r.kind === 'linked') {
                action = `<span class="px-3 py-1.5 rounded-lg text-sm bg-slate-100 text-slate-500">
                               <i class="ri-time-line"></i> بانتظار مراجعة مستند المريض${r.linkedPrimaryCaseId ? ` (طلب #${Number(r.linkedPrimaryCaseId)})` : ''} — سيُستكمل تلقائياً
                           </span>`;
            } else if (r.kind === 'approved_pending_finalize') {
                action = `<span class="px-2 py-1 rounded text-xs bg-emerald-100 text-emerald-700 font-semibold">تمت الموافقة</span>
                           <button data-action="smc-finalize-approved-one" data-case-id="${Number(r.caseId)}" class="px-3 py-1.5 rounded-lg text-sm bg-emerald-600 text-white hover:bg-emerald-700">
                               <i class="ri-send-plane-2-line"></i> إرسال للتوقيع
                           </button>`;
            } else {
                const finishedBadge = smcFinishedDocs.has(Number(r.caseId))
                    ? (smcFinishedDocs.get(Number(r.caseId))?.discard
                        ? `<span class="px-2 py-1 rounded text-xs bg-slate-200 text-slate-700 font-semibold"><i class="ri-delete-bin-line"></i> أوراق مستبعدة — بانتظار الاعتماد</span>`
                        : `<span class="px-2 py-1 rounded text-xs bg-amber-100 text-amber-800 font-semibold"><i class="ri-hourglass-line"></i> منتهي — بانتظار الرفع</span>`)
                    : '';
                const discardBtn = (r.reviewMode === 'delta' && !smcFinishedDocs.has(Number(r.caseId)))
                    ? `<button data-action="smc-discard-delta" data-case-id="${Number(r.caseId)}" title="كل الأوراق الجديدة غير ذات صلة — استخدم ملف المريض المصنّف كما هو" class="px-3 py-1.5 rounded-lg text-sm bg-slate-100 text-slate-700 hover:bg-slate-200 border border-slate-300"><i class="ri-delete-bin-line"></i> لا توجد أوراق مناسبة</button>`
                    : '';
                const deltaBadge = r.reviewMode === 'delta'
                    ? `<span class="px-2 py-1 rounded text-xs bg-amber-50 text-amber-800 border border-amber-300 font-semibold" title="ملف المريض مصنّف سابقاً — ستظهر لك الأوراق الجديدة من أرشيف DMS فقط وتُضاف تلقائياً إلى الملف المصنّف"><i class="ri-file-add-line"></i> أوراق جديدة فقط</span>`
                    : '';
                action = `${deltaBadge}${finishedBadge}${discardBtn}<button data-action="smc-review-one" data-case-id="${Number(r.caseId)}" class="px-3 py-1.5 rounded-lg text-sm bg-indigo-600 text-white hover:bg-indigo-700">
                               <i class="ri-file-search-line"></i> ${r.reviewMode === 'delta' ? 'مراجعة الأوراق الجديدة' : 'مراجعة المستند'}
                           </button>`;
            }
            // Show sibling count badge if this patient has multiple entries
            const siblingBadge = (groupRows.length > 1)
                ? `<span class="ml-1 px-2 py-0.5 rounded-full text-xs bg-indigo-100 text-indigo-700 font-semibold" title="عدد الطلبات لهذا المريض في هذه الدفعة">${groupRows.length} طلبات</span>`
                : '';
            // Linked sibling sub-items. FIXED: previously these had no
            // cancel control at all — only the card's single "display" row
            // (primaryRow) got the dismiss button. If that display row
            // ever got resolved elsewhere and a group ended up with ONLY
            // orphaned 'linked' rows left (no primary/approved row to pick
            // as primaryRow), the fallback `groupRows[0]` became the
            // display row and every OTHER linked row in that group stayed
            // permanently un-cancellable — no button anywhere reached
            // them. Every entry now gets its own dismiss button so any one
            // of them can be forced back to the queue individually.
            const linkedHtml = linkedRows.map(lr => `
                <div class="mt-1.5 pr-3 border-r-2 border-slate-200 text-xs text-slate-500 flex items-center gap-2 flex-wrap">
                    <span>
                        <i class="ri-links-line"></i>
                        طلب #${Number(lr.caseId)}${lr.preRequestId ? ` · MDT ${escapeHtml(lr.preRequestId)}` : ''}
                        ${lr.kind === 'linked' ? '— سيُستكمل تلقائياً بعد الموافقة على المستند' : ''}
                    </span>
                    ${lr.kind === 'approved_pending_finalize' ? `<button data-action="smc-finalize-approved-one" data-case-id="${Number(lr.caseId)}" class="px-2 py-0.5 rounded text-xs bg-emerald-600 text-white hover:bg-emerald-700"><i class="ri-send-plane-2-line"></i> إرسال</button>` : ''}
                    <button data-action="smc-dismiss-review" data-attempt-id="${Number(lr.attemptId)}" data-case-id="${Number(lr.caseId)}" title="تجاهل هذا الطلب تحديداً وإعادته لقائمة الجاهزين" class="px-1.5 py-0.5 rounded text-xs bg-slate-100 text-slate-400 hover:bg-rose-50 hover:text-rose-600">
                        <i class="ri-close-line"></i>
                    </button>
                </div>`).join('');
            patientGroupCards.push(`
            <div class="dre-card p-4 mb-2 flex items-start justify-between gap-3 flex-wrap" style="background:${bg};">
                <div class="flex-1 min-w-[240px]">
                    <div class="font-bold text-slate-800 flex items-center flex-wrap gap-2">
                        <span>${escapeHtml(r.patientName)}${r.patientFileNumber ? ` <span class="dre-muted font-normal">· ملف ${escapeHtml(r.patientFileNumber)}</span>` : ''}${siblingBadge}</span>
                        ${r.nationalId ? `<button type="button" data-action="smc-copy-national-id" data-value="${escapeHtml(r.nationalId)}" title="نسخ الرقم القومي" class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-mono font-semibold bg-slate-100 text-slate-700 hover:bg-slate-200 border border-slate-200"><i class="ri-file-copy-line"></i> ${escapeHtml(r.nationalId)}</button>` : ''}
                    </div>
                    <div class="text-xs text-slate-400 mt-0.5">${escapeHtml(smcCancerTypeText(r.tumorType, r.tumorTypeCustom))}${r.preRequestId ? ` · طلب MDT رقم ${escapeHtml(r.preRequestId)}` : ''}</div>
                    ${r.openRequirements && r.openRequirements.length ? `<div class="mt-2 space-y-1">${r.openRequirements.map(t => renderSmcRequirementChip(t)).join('')}</div>` : ''}
                    ${linkedHtml}
                </div>
                <div class="flex items-center gap-2">
                    ${action}
                    <button data-action="smc-dismiss-review" data-attempt-id="${Number(r.attemptId)}" data-case-id="${Number(r.caseId)}" title="تجاهل هذا الطلب من قائمة المراجعة وإعادته إلى قائمة الجاهزين للإرسال من جديد" class="px-2 py-1.5 rounded-lg text-sm bg-slate-100 text-slate-400 hover:bg-rose-50 hover:text-rose-600">
                        <i class="ri-close-line"></i>
                    </button>
                </div>
            </div>`);
        });
        root.innerHTML = controlsHtml + patientGroupCards.join('');
    }

    // Exports the review-queue card list (document-review-pending cases) —
    // a separate data source (smcReviewRows) from the tabbed submission
    // panel below it, so it gets its own export button/function rather
    // than being folded into exportSmcResults().
    function exportSmcReviewQueue() {
        if (!smcReviewRows.length) return toast('لا توجد طلبات بانتظار المراجعة حالياً', 'error');
        if (!global.XLSX) return toast('مكتبة Excel غير متاحة', 'error');
        const kindLabels = {
            primary: 'بانتظار مراجعة المستند',
            linked: 'مرتبط — سيُستكمل تلقائياً',
            approved_pending_finalize: 'تمت الموافقة — بانتظار الإرسال للتوقيع',
        };
        const exportRows = smcReviewRows.map(r => ({
            'اسم المريض': r.patientName || '',
            'رقم الملف': r.patientFileNumber || '',
            'الرقم القومي': r.nationalId || '',
            'رقم الطلب (الحالة)': r.caseId ?? '',
            'رقم طلب MDT': r.preRequestId || '',
            'الحالة': kindLabels[r.kind] || r.kind || '',
            'نوع المراجعة': r.reviewMode === 'delta' ? 'أوراق جديدة فقط' : 'الملف كاملاً',
            'مرتبط بطلب رقم': r.linkedPrimaryCaseId ?? '',
            'نوع الورم': smcCancerTypeText(r.tumorType, r.tumorTypeCustom),
            'محاولات سابقة فشلت': (r.openRequirements || []).map(smcRequirementPlainText).join(' | '),
        }));
        const ws = global.XLSX.utils.json_to_sheet(exportRows);
        const wb = global.XLSX.utils.book_new();
        global.XLSX.utils.book_append_sheet(wb, ws, 'ReviewQueue');
        global.XLSX.writeFile(wb, `smc_review_queue_${new Date().toISOString().slice(0, 10)}.xlsx`);
    }

    function closeReviewModal() {
        const el = document.getElementById('smcReviewModal');
        if (el) el.remove();
    }

    // Opens one review dialog. Approval only marks the shared document as
    // approved; it does NOT start finalization. This lets the operator review
    // every patient PDF first, then finalize all approved requests together or
    // one at a time.
    function openReviewModal(caseId, options = {}) {
        const { autoFinalize = false } = options;
        return new Promise(async (resolve) => {
            const row = smcReviewRows.find(r => Number(r.caseId) === Number(caseId));
            if (!row) {
                toast('تعذر العثور على بيانات هذا الطلب — حدّث القائمة وحاول مرة أخرى.', 'error');
                resolve({ approved: false, reason: 'missing' });
                return;
            }

            closeReviewModal();
            const overlay = document.createElement('div');
            overlay.id = 'smcReviewModal';
            overlay.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.6);z-index:9999;display:flex;align-items:center;justify-content:center;padding:16px;';
            overlay.innerHTML = `
                <div class="dre-card" style="width:96vw;height:92vh;max-width:1600px;background:#fff;position:relative;display:flex;flex-direction:column;padding:14px;">
                    <button id="smcReviewClose" style="position:absolute;top:10px;left:10px;z-index:1;" class="px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-600"><i class="ri-close-line"></i></button>
                    ${row.reviewMode === 'delta' ? `<button id="smcReviewDiscard" type="button" style="position:absolute;top:10px;left:52px;z-index:1;" class="px-3 py-1 rounded-lg text-sm bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-300" title="كل الأوراق الجديدة غير ذات صلة"><i class="ri-delete-bin-line"></i> لا توجد أوراق مناسبة</button>` : ''}
                    <div id="smcReviewMountPoint" style="flex:1;min-height:0;"><div class="text-center text-slate-400 py-10">جارِ التحميل…</div></div>
                </div>`;
            document.body.appendChild(overlay);
            let settled = false;
            const finish = (result) => {
                if (settled) return;
                settled = true;
                resolve(result);
            };
            const closeAndCancel = () => { closeReviewModal(); finish({ approved: false, reason: 'closed' }); };
            overlay.addEventListener('click', (e) => { if (e.target === overlay) closeAndCancel(); });
            overlay.querySelector('#smcReviewClose').addEventListener('click', closeAndCancel);
            const discardBtnEl = overlay.querySelector('#smcReviewDiscard');
            if (discardBtnEl) {
                discardBtnEl.addEventListener('click', async () => {
                    if (!global.confirm('هل تريد استبعاد كل الأوراق الجديدة باعتبارها غير ذات صلة؟ سيُستخدم ملف المريض المصنّف الحالي كما هو.')) return;
                    discardBtnEl.disabled = true;
                    const [r] = await discardDeltaCases([row.caseId]);
                    if (r && r.ok) {
                        closeReviewModal();
                        finish({ approved: true, caseId: row.caseId, discarded: true });
                        toast('تم استبعاد الأوراق الجديدة واعتماد الطلب.', 'success');
                        if (autoFinalize) finalizeAfterApproval(row.caseId);
                        else loadSmcSubmissionData();
                    } else {
                        discardBtnEl.disabled = false;
                        toast(r?.error || 'تعذر استبعاد الأوراق الجديدة.', 'error');
                    }
                });
            }

            try {
                await ensureDocReviewDeps();
            } catch (e) {
                overlay.querySelector('#smcReviewMountPoint').innerHTML =
                    `<div class="p-4 rounded-lg bg-rose-50 border border-rose-200 text-rose-800">${escapeHtml(e.message)}</div>`;
                finish({ approved: false, reason: 'dependencies' });
                return;
            }

            global.DocumentReview.mount(overlay.querySelector('#smcReviewMountPoint'), {
                caseId: row.caseId,
                reviewUrl: row.reviewUrl,
                nationalId: row.nationalId,
                reviewMode: row.reviewMode,
                onApproved: () => {
                    closeReviewModal();
                    finish({ approved: true, caseId: row.caseId });
                    if (autoFinalize) finalizeAfterApproval(row.caseId);
                    else loadSmcSubmissionData();
                },
            });
        });
    }

    // ─── Batch review ────────────────────────────────────────────────────────
    // One dialog for the whole session. The operator labels/cleans a file; the
    // moment its last page is decided, document-review.js hands back the
    // finished PDF (kept in memory in smcFinishedDocs) and the NEXT file
    // loads automatically — no button to press, nothing is sent anywhere yet. At any point (mid-way or after the last file) the
    // "اعتماد ورفع المنتهية" button uploads every finished PDF to R2 and marks
    // those cases approved, all at once. Skipped files stay pending.
    //
    // Relies on DocumentReview.mount() supporting { deferUpload: true,
    // onFinished({ pdfBytes }) } (already implemented in document-review.js):
    // it does not upload anything itself, it calls onFinished automatically
    // when every page of the file has a decision.
    function normalizePdfBlob(pdf) {
        if (pdf instanceof Blob) return pdf;
        return new Blob([pdf], { type: 'application/pdf' });
    }

    async function runPool(items, limit, worker) {
        let next = 0;
        const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
            while (next < items.length) {
                const i = next++;
                await worker(items[i], i);
            }
        });
        await Promise.all(runners);
    }

    function docReviewErrorText(error) {
        return error?.response?.data?.error || error?.response?.data?.message || error?.message || String(error);
    }

    // "No relevant new pages" approval (delta reviews only). The operator looked
    // at the new DMS archive pages and none of them belong in the patient's file,
    // so there is NOTHING to upload — and an empty/near-empty delta file is
    // exactly what the edge function used to refuse (409), leaving the case
    // stuck and finalize failing. This asks the edge function to approve the case
    // without an upload; finalize then submits the patient's existing labeled
    // file unchanged and records the discarded archive papers in the merge log.
    // Returns [{ case_id, ok, error? }].
    async function discardDeltaCases(caseIds) {
        const ids = [...new Set((caseIds || []).map(Number).filter(Number.isFinite))];
        const out = [];
        for (let start = 0; start < ids.length; start += DOC_BATCH_SIZE) {
            const chunk = ids.slice(start, start + DOC_BATCH_SIZE);
            try {
                const res = await axios.post(DOC_REVIEW_FN(), { action: 'confirm_no_new_pages_batch', case_ids: chunk }, { headers: getHeaders() });
                (res.data?.results || []).forEach(r => out.push({ case_id: Number(r.case_id), ok: !!r.ok, error: r.error }));
            } catch (e) {
                chunk.forEach(id => out.push({ case_id: id, ok: false, error: docReviewErrorText(e) }));
            }
        }
        return out;
    }

    // One-click version for a single delta card ("no relevant pages").
    async function discardDeltaPagesOne(caseId) {
        const row = smcReviewRows.find(r => Number(r.caseId) === Number(caseId));
        if (!row || row.reviewMode !== 'delta') {
            toast('هذا الخيار متاح فقط لمراجعة «الأوراق الجديدة فقط».', 'error');
            return;
        }
        if (smcBatchUploading || smcFinalizing) return;
        if (!global.confirm(`هل تريد استبعاد كل الأوراق الجديدة (${row.deltaCount || 0}) لهذا المريض باعتبارها غير ذات صلة؟\nسيُستخدم ملف المريض المصنّف الحالي كما هو، ولن تظهر هذه الأوراق للمراجعة مرة أخرى.`)) return;
        const [r] = await discardDeltaCases([caseId]);
        smcFinishedDocs.delete(Number(caseId));
        if (r && r.ok) {
            toast('تم استبعاد الأوراق الجديدة واعتماد الطلب — يمكنك الآن إرساله للتوقيع.', 'success');
        } else {
            showSmcMessage(`تعذر استبعاد الأوراق الجديدة للطلب #${Number(caseId)}: ${escapeHtml(r?.error || 'خطأ غير معروف')}`, 'error');
        }
        await loadSmcSubmissionData();
    }

    // Uploads every finished document (in chunks) and approves them. Files
    // that fail stay in smcFinishedDocs so the button can simply be pressed
    // again to retry just those.
    async function uploadFinishedDocs(onProgress) {
        if (smcBatchUploading) return null;
        const entries = [...smcFinishedDocs.entries()];
        if (!entries.length) { toast('لا توجد ملفات منتهية بانتظار الرفع.', 'info'); return null; }
        smcBatchUploading = true;
        renderSmcReviewQueue();
        const total = entries.length;
        let processed = 0;
        let approved = 0;
        const failures = [];
        const report = (text) => { if (typeof onProgress === 'function') onProgress(text); };
        report(`جارِ الرفع… 0/${total}`);
        // Entries the operator marked "no relevant new pages" have no PDF to
        // upload — they go straight to confirm_no_new_pages_batch.
        const discardEntries = entries.filter(([, d]) => d && d.discard);
        const uploadEntries = entries.filter(([, d]) => !(d && d.discard));
        try {
            if (discardEntries.length) {
                report('جارِ اعتماد الاستبعاد…');
                const discardResults = await discardDeltaCases(discardEntries.map(([id]) => id));
                discardResults.forEach(r => {
                    if (r.ok) { smcFinishedDocs.delete(Number(r.case_id)); approved += 1; }
                    else failures.push({ caseId: Number(r.case_id), error: r.error || 'فشل الاعتماد.' });
                    processed += 1;
                });
            }
            for (let start = 0; start < uploadEntries.length; start += DOC_BATCH_SIZE) {
                const chunk = uploadEntries.slice(start, start + DOC_BATCH_SIZE);
                const chunkIds = chunk.map(([id]) => id);

                let urlResults;
                try {
                    const res = await axios.post(DOC_REVIEW_FN(), { action: 'get_put_urls', case_ids: chunkIds }, { headers: getHeaders() });
                    urlResults = res.data?.results || [];
                } catch (e) {
                    chunkIds.forEach(id => failures.push({ caseId: id, error: docReviewErrorText(e) }));
                    processed += chunkIds.length;
                    continue;
                }
                const urlByCase = new Map(urlResults.map(r => [Number(r.case_id), r]));

                const uploadedIds = [];
                await runPool(chunk, DOC_UPLOAD_CONCURRENCY, async ([caseId, doc]) => {
                    const u = urlByCase.get(caseId);
                    if (!u || !u.ok || !u.put_url) {
                        failures.push({ caseId, error: u?.error || 'لم يتم الحصول على رابط الرفع.' });
                    } else {
                        try {
                            const resp = await fetch(u.put_url, { method: 'PUT', headers: { 'Content-Type': 'application/pdf' }, body: doc.blob });
                            if (!resp.ok) throw new Error(`رفض التخزين السحابي الرفع (HTTP ${resp.status})`);
                            uploadedIds.push(caseId);
                        } catch (e) {
                            failures.push({ caseId, error: docReviewErrorText(e) });
                        }
                    }
                    processed += 1;
                    report(`جارِ الرفع… ${processed}/${total}`);
                });
                if (!uploadedIds.length) continue;

                report('جارِ الاعتماد…');
                try {
                    const res = await axios.post(DOC_REVIEW_FN(), { action: 'confirm_uploaded_batch', case_ids: uploadedIds }, { headers: getHeaders() });
                    (res.data?.results || []).forEach(r => {
                        if (r.ok) { smcFinishedDocs.delete(Number(r.case_id)); approved += 1; }
                        else failures.push({ caseId: Number(r.case_id), error: r.error || 'فشل الاعتماد.' });
                    });
                } catch (e) {
                    uploadedIds.forEach(id => failures.push({ caseId: id, error: docReviewErrorText(e) }));
                }
            }
        } finally {
            smcBatchUploading = false;
        }

        if (failures.length) {
            const lines = failures.map(f => `طلب #${Number(f.caseId)}: ${escapeHtml(f.error)}`).join('<br>');
            showSmcMessage(`تم اعتماد ${approved} ملف وفشل ${failures.length}. الملفات الفاشلة ما زالت محفوظة — اضغط زر الرفع مجدداً لإعادة المحاولة.<br>${lines}`, approved ? 'partial' : 'error');
            toast(`اعتماد ${approved} — فشل ${failures.length}`, approved ? 'partial' : 'error');
        } else {
            toast(`تم رفع واعتماد ${approved} ملف. يمكنك الآن اختيار الإرسال للتوقيع.`, 'success');
        }
        report(failures.length ? `فشل ${failures.length} — أعد المحاولة` : `تم اعتماد ${approved}`);
        await loadSmcSubmissionData();
        return { approved, failed: failures.length, failures };
    }

    async function reviewAllPendingDocuments() {
        if (smcFinalizing || smcBatchUploading) return;
        const queue = smcReviewRows.filter(r => r.kind === 'primary' && r.reviewUrl && !smcFinishedDocs.has(Number(r.caseId)));
        if (!queue.length) { toast('لا توجد ملفات جديدة للمراجعة.', 'info'); return; }

        try {
            await ensureDocReviewDeps();
        } catch (e) {
            toast(e.message, 'error');
            return;
        }

        closeReviewModal();
        const overlay = document.createElement('div');
        overlay.id = 'smcReviewModal';
        overlay.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.6);z-index:9999;display:flex;align-items:center;justify-content:center;padding:16px;';
        overlay.innerHTML = `
            <div class="dre-card" style="width:96vw;height:92vh;max-width:1600px;background:#fff;position:relative;display:flex;flex-direction:column;padding:14px;">
                <div class="flex items-center gap-3 flex-wrap mb-2 pb-2 border-b border-slate-200">
                    <div id="smcBatchProgress" class="font-bold text-slate-700 text-sm"></div>
                    <div id="smcBatchStatus" class="text-xs text-slate-500"></div>
                    <div class="flex items-center gap-2 flex-wrap" style="margin-inline-start:auto;">
                        <button id="smcBatchDiscard" type="button" class="px-3 py-1.5 rounded-lg text-sm bg-slate-100 text-slate-700 hover:bg-slate-200 border border-slate-300" title="كل الأوراق الجديدة غير ذات صلة — استخدم ملف المريض المصنّف كما هو"><i class="ri-delete-bin-line"></i> لا توجد أوراق مناسبة</button>
                        <button id="smcBatchSkip" type="button" class="px-3 py-1.5 rounded-lg text-sm bg-slate-100 text-slate-700 hover:bg-slate-200"><i class="ri-skip-forward-line"></i> تخطي الملف</button>
                        <button id="smcBatchUpload" type="button" class="px-3 py-1.5 rounded-lg text-sm bg-emerald-600 text-white hover:bg-emerald-700 font-semibold"></button>
                        <button id="smcBatchClose" type="button" class="px-3 py-1.5 rounded-lg text-sm bg-slate-100 text-slate-600 hover:bg-slate-200"><i class="ri-close-line"></i> إغلاق</button>
                    </div>
                </div>
                <div id="smcReviewMountPoint" style="flex:1;min-height:0;"></div>
            </div>`;
        document.body.appendChild(overlay);
        // NOTE: deliberately no click-outside-to-close here — a stray click
        // must never throw away a half-labeled document.

        const q = (sel) => overlay.querySelector(sel);
        let index = 0;
        let instance = null;
        let closed = false;

        const refreshBar = () => {
            if (!overlay.isConnected) return;
            const finished = smcFinishedDocs.size;
            q('#smcBatchProgress').textContent = index < queue.length
                ? `ملف ${index + 1} من ${queue.length}${queue[index].reviewMode === 'delta' ? ' — أوراق جديدة فقط' : ''}`
                : 'تمت مراجعة كل الملفات';
            if (!smcBatchUploading) q('#smcBatchStatus').textContent = `منتهية بانتظار الرفع: ${finished}`;
            const btn = q('#smcBatchUpload');
            btn.disabled = finished === 0 || smcBatchUploading;
            btn.innerHTML = `<i class="ri-upload-cloud-2-line"></i> اعتماد ورفع المنتهية (${finished})`;
            q('#smcBatchSkip').disabled = index >= queue.length;
            // only a delta review (new archive pages of an already-labeled patient) can be discarded
            q('#smcBatchDiscard').style.display = (index < queue.length && queue[index].reviewMode === 'delta') ? '' : 'none';
        };

        // Stage a "no relevant new pages" decision for the current delta row; it
        // is sent by the same «اعتماد ورفع المنتهية» button, with no upload.
        const stageDiscard = (row) => {
            smcFinishedDocs.set(Number(row.caseId), {
                discard: true,
                blob: null,
                nationalId: row.nationalId,
                patientName: row.patientName,
                finishedAt: Date.now(),
            });
            index++;
            mountCurrent();
        };

        const destroyInstance = () => {
            if (instance && typeof instance.destroy === 'function') { try { instance.destroy(); } catch (_) { /* ignore */ } }
            instance = null;
        };

        const mountCurrent = () => {
            if (closed || !overlay.isConnected) return;
            destroyInstance();
            while (index < queue.length && smcFinishedDocs.has(Number(queue[index].caseId))) index++;
            refreshBar();
            const mountEl = q('#smcReviewMountPoint');
            if (index >= queue.length) {
                mountEl.innerHTML = `<div class="text-center text-slate-600 py-16">
                    <div style="font-size:42px;color:#059669;"><i class="ri-checkbox-circle-line"></i></div>
                    <div class="font-bold mt-2">انتهت مراجعة كل الملفات</div>
                    <div class="text-sm text-slate-500 mt-1">اضغط «اعتماد ورفع المنتهية» لرفعها كلها إلى التخزين السحابي واعتمادها دفعة واحدة، ثم أغلق النافذة.</div>
                </div>`;
                return;
            }
            const row = queue[index];
            const myIndex = index;
            mountEl.innerHTML = '';
            instance = global.DocumentReview.mount(mountEl, {
                caseId: row.caseId,
                reviewUrl: row.reviewUrl,
                nationalId: row.nationalId,
                reviewMode: row.reviewMode,
                deferUpload: true,
                onFinished: (result) => {
                    if (closed || myIndex !== index) return;   // stale callback
                    const pdf = result && (result.pdfBytes || result.blob || result);
                    // The operator deleted EVERY new page of a delta review: the
                    // labeler hands back nothing / an empty PDF, which can never be
                    // uploaded (edge function refuses < 1 KB). Treat it as an explicit
                    // "no relevant pages" decision — after confirming, so a labeler
                    // glitch can't silently drop real pages.
                    const pdfSize = pdf ? (pdf.size ?? pdf.byteLength ?? pdf.length ?? 0) : 0;
                    if (row.reviewMode === 'delta' && (!pdf || pdfSize < 1000)) {
                        if (global.confirm('لم يتبقَّ أي ورقة بعد المراجعة. هل تريد استبعاد كل الأوراق الجديدة واستخدام ملف المريض المصنّف الحالي كما هو؟')) {
                            stageDiscard(row);
                        } else {
                            toast('لم يتم حفظ شيء — راجع الأوراق مرة أخرى أو اضغط «تخطي الملف».', 'info');
                        }
                        return;
                    }
                    if (!pdf) { toast('لم يُرجع المراجع ملف PDF النهائي — لم يتم حفظ هذا الملف.', 'error'); return; }
                    smcFinishedDocs.set(Number(row.caseId), {
                        blob: normalizePdfBlob(pdf),
                        nationalId: row.nationalId,
                        patientName: row.patientName,
                        finishedAt: Date.now(),
                    });
                    index++;
                    mountCurrent();
                },
            });
        };

        q('#smcBatchSkip').addEventListener('click', () => { index++; mountCurrent(); });
        q('#smcBatchDiscard').addEventListener('click', () => {
            const row = queue[index];
            if (!row || row.reviewMode !== 'delta') return;
            if (!global.confirm('هل تريد استبعاد كل الأوراق الجديدة لهذا المريض باعتبارها غير ذات صلة؟ سيُستخدم ملفه المصنّف الحالي كما هو.')) return;
            stageDiscard(row);
        });

        q('#smcBatchUpload').addEventListener('click', async () => {
            q('#smcBatchUpload').disabled = true;
            await uploadFinishedDocs((text) => { if (overlay.isConnected) q('#smcBatchStatus').textContent = text; });
            refreshBar();
        });

        q('#smcBatchClose').addEventListener('click', () => {
            if (smcBatchUploading) { toast('انتظر انتهاء الرفع الجاري.', 'info'); return; }
            if (smcFinishedDocs.size > 0 && !global.confirm(`لديك ${smcFinishedDocs.size} ملف منتهٍ لم يُرفع بعد. ستبقى محفوظة في هذه الصفحة ويمكنك رفعها من زر «اعتماد ورفع المنتهية» في قائمة المراجعة، لكنها ستضيع إذا أُغلقت الصفحة أو أُعيد تحميلها. هل تريد الإغلاق؟`)) return;
            closed = true;
            destroyInstance();
            closeReviewModal();
            renderSmcReviewQueue();
        });

        mountCurrent();
    }

    async function finalizeApprovedCases(caseIds) {
        const ids = [...new Set((caseIds || []).map(Number).filter(Number.isFinite))];
        if (!ids.length || smcFinalizing) return;
        if (!global.confirm(`سيبدأ الآن التوقيع والتقديم لعدد ${ids.length} من الطلبات التي تمت الموافقة على مستنداتها. هل تريد المتابعة؟`)) return;
        smcFinalizing = true;
        let succeeded = 0;
        let failed = 0;
        let lastStartReason = '';
        try {
            for (const caseId of ids) {
                try {
                    await axios.post(`${SUPABASE_URL}/functions/v1/submit-decree-requests`,
                        { phase: 'finalize', case_ids: [caseId] }, { headers: getHeaders() });
                    succeeded += 1;
                } catch (error) {
                    failed += 1;
                    lastStartReason = smcStartErrorArabic(error);
                    console.warn('[smc-submissions] finalize failed', caseId, error);
                }
            }
            showSmcMessage(`تم بدء التوقيع والتقديم لـ ${succeeded} طلب${failed ? `، وفشل بدء ${failed} طلب (${escapeHtml(lastStartReason)}) — يمكنك إعادة المحاولة منفرداً` : ''}. ستصلك رسالة في مركز الإشعارات عند انتهاء كل طلب، ورسالة أخيرة عند انتهاء الجميع.`, failed ? 'partial' : 'success');
            if (typeof global.decreeNotificationsRefresh === 'function') global.decreeNotificationsRefresh();
            toast(failed ? `اكتمل ${succeeded} واحتاج ${failed} إلى إعادة المحاولة` : 'تم بدء كل طلبات التوقيع والتقديم', failed ? 'partial' : 'success');
        } finally {
            smcFinalizing = false;
            setTimeout(() => { if (!document.hidden) loadSmcSubmissionData(); }, 20000);   // LOAD FIX: one reload (was two), only if the tab is visible
        }
    }

    async function dismissReviewAttempt(attemptId, caseId) {
        if (!attemptId || !caseId) return;
        if (!global.confirm('سيُزال هذا الملف من قائمة المراجعة. إذا كان الطلب لا يزال بانتظار المراجعة فعلاً سيعود إلى قائمة الجاهزين للإرسال من جديد؛ وإذا كان قد تقدّم بالفعل (تم إرساله مثلاً) فسيُزال فقط من قائمة الانتظار دون المساس بحالته الحالية. هل تريد المتابعة؟')) return;
        try {
            // FIXED: the old version did this as two separate PATCHes over
            // the RLS-constrained REST API (clear the attempt, then flip
            // the case back to READY_TO_SUBMIT). That's exactly what broke
            // for "ghost" entries whose case had already moved on (e.g. an
            // orphaned linked-sibling row whose primary was resolved a
            // different way): the first PATCH would succeed, the second
            // would get silently blocked by RLS and throw — which stopped
            // the function before the toast/reload, so the ghost kept
            // showing and gave the exact same error on every retry even
            // though half the reset had already gone through.
            //
            // cancel_review_attempt() is a SECURITY DEFINER Postgres
            // function: it always clears the attempt, and only resets the
            // case's status if the case is still genuinely stuck in
            // PENDING/DRAFT — bypassing RLS entirely, so this now works
            // for ANY entry regardless of its current state. Use this same
            // call for any future "force this back into the queue"
            // emergency case too.
            const res = await axios.post(
                `${SUPABASE_URL}/rest/v1/rpc/cancel_review_attempt`,
                { p_attempt_id: attemptId, p_case_id: caseId },
                { headers: getHeaders() }
            );
            const row = Array.isArray(res.data) ? res.data[0] : res.data;
            smcFinishedDocs.delete(Number(caseId));   // never approve a dismissed case later
            if (!row || !row.attempt_cleared) {
                throw new Error('تعذر إيجاد محاولة المراجعة لإزالتها — قد تكون أُزيلت بالفعل من مكان آخر.');
            }
            if (row.case_reset) {
                toast('تمت إزالة محاولة المراجعة وإعادة الطلب إلى قائمة الجاهزين.', 'success');
            } else if (row.case_status_after) {
                toast(`تمت إزالة محاولة المراجعة من قائمة الانتظار. حالة الطلب حالياً "${row.case_status_after}" ولم تتغيّر.`, 'success');
            } else {
                toast('تمت إزالة محاولة المراجعة (الطلب نفسه لم يعد موجوداً).', 'success');
            }
            await loadSmcSubmissionData();
        } catch (error) {
            showSmcMessage(`تعذر إزالة محاولة المراجعة: ${escapeHtml(error.response?.data?.message || error.message)}`, 'error');
        }
    }

    // One-click cleanup for ghost rows (see smcOrphanReviewRows). Uses the
    // same SECURITY DEFINER cancel_review_attempt() as the per-row X button,
    // so it is safe for any case state: it always clears the attempt and
    // only resets the case when it is genuinely stuck in PENDING/DRAFT.
    async function clearOrphanReviewRows() {
        const rows = smcOrphanReviewRows.slice();
        if (!rows.length) return;
        if (!global.confirm(`سيتم إزالة ${rows.length} طلب عالق لا يحتوي على مستند للمراجعة. الطلبات التي لا تزال معلّقة ستعود إلى قائمة الجاهزين للإرسال، وغيرها لن تتغير حالتها. هل تريد المتابعة؟`)) return;
        let ok = 0, failed = 0;
        for (let i = 0; i < rows.length; i += 5) {
            await Promise.all(rows.slice(i, i + 5).map(async (r) => {
                try {
                    await axios.post(`${SUPABASE_URL}/rest/v1/rpc/cancel_review_attempt`,
                        { p_attempt_id: r.attemptId, p_case_id: r.caseId }, { headers: getHeaders() });
                    smcFinishedDocs.delete(Number(r.caseId));
                    ok += 1;
                } catch (e) {
                    failed += 1;
                    console.warn('[smc-submissions] orphan cleanup failed', r.caseId, e);
                }
            }));
        }
        toast(failed ? `تمت إزالة ${ok} وتعذّرت ${failed}` : `تمت إزالة ${ok} صف عالق`, failed ? 'partial' : 'success');
        await loadSmcSubmissionData();
    }

    // Kept for compatibility with older callers; approval no longer
    // finalizes automatically in the new batch-review workflow.
    async function finalizeAfterApproval(caseId) {
        return finalizeApprovedCases([caseId]);
    }

    // Renders the tab bar with a live count per tab, and highlights
    // whichever tab is currently active. Called on every panel render so
    // the counts stay accurate as data loads/changes/moves between tabs.
    function renderSmcTabBar() {
        const bar = getSection()?.querySelector('#smcTabBar');
        if (!bar) return;
        bar.innerHTML = getSmcTabMeta().map(t => {
            const count = getRowsForTab(t.key).length;
            const active = t.key === smcActiveTab;
            return `<button type="button" data-action="smc-switch-tab" data-tab="${t.key}" class="smc-tab-btn ${active ? 'smc-tab-active' : ''}">
                <i class="${t.icon}"></i> ${escapeHtml(t.label)} <span class="smc-tab-count">${count}</span>
            </button>`;
        }).join('');
    }

    // Per-row "possible duplicate" box: one line per prior request (id +
    // its live status), with an expand/collapse toggle for the admin-letter
    // response text when that prior request's live status is an admin
    // letter — same toggle pattern as decree-status-tracking.js's own
    // admin_letter rows, so it's a scan-and-click, not a wall of text.
    function renderSmcDuplicateBox(r) {
        const otherLines = (r.duplicateOthers || []).map(o => {
            const respId = `smc-dup-resp-${r.id}-${o.id}`;
            const adminBit = o.isAdminLetter
                ? (o.adminLetterText
                    ? `<div><span class="dre-status-open" style="cursor:pointer;color:#1d4ed8;" data-action="smc-toggle-admin-letter" data-target="${respId}">عرض نص الخطاب الإداري</span><div id="${respId}" class="mt-1 p-2 rounded bg-white border border-rose-200" style="display:none; white-space:pre-wrap;">${escapeHtml(o.adminLetterText)}${o.adminLetterDate ? `<div class="dre-muted mt-1">تاريخ اللجنة: ${escapeHtml(o.adminLetterDate)}</div>` : ''}</div></div>`
                    : `<div class="dre-muted">لا يوجد نص خطاب محفوظ بعد لهذا الطلب — راجعه من وحدة متابعة حالة الطلبات.</div>`)
                : '';
            const reqBit = o.requestNumber ? ` <span class="dre-muted">(رقم طلب SMC: ${escapeHtml(o.requestNumber)})</span>` : '';
            return `<div class="mt-1">#${Number(o.id)} — <strong>${escapeHtml(o.label)}</strong>${reqBit}${adminBit}</div>`;
        }).join('');
        const siblingBit = r.duplicateSiblingIds.length
            ? `<div class="mt-1">${r.duplicateSiblingIds.length} طلب آخر جاهز الآن لنفس المريض والخطة ضمن هذه القائمة نفسها.</div>` : '';
        return `<div class="mt-2 text-xs text-rose-800 bg-rose-100 border border-rose-300 rounded px-2 py-1">
            <i class="ri-file-copy-2-line"></i> <strong>تكرار محتمل</strong> — يوجد طلب سابق لنفس المريض/الخطة خلال آخر ${SMC_DUP_LOOKBACK_DAYS} يوم. راجع الطلب وأزل المكرر قبل الإرسال.
            ${otherLines}${siblingBit}
        </div>`;
    }

    function renderSmcSubmissionPanel() {
        renderSmcReviewQueue();
        renderSmcSourceBar();
        renderSmcTabBar();
        const section = getSection();
        const root = section?.querySelector('#smcResults');
        const summaryEl = section?.querySelector('#smcSummary');
        const countEl = section?.querySelector('#smcResultCount');
        const submitBtn = section?.querySelector('#smcSubmitReadyBtn');
        const sendSelectedBtn = section?.querySelector('#smcSendSelectedBtn');
        const selectAllCb = section?.querySelector('#smcSelectAllFiltered');
        const selectedHintEl = section?.querySelector('#smcSelectedCountHint');
        if (!root) return;
        // Counts below are for the source currently open (decree / revenue).
        const scopedRows = smcCaseRows.filter(rowInScope);
        const sourceLabel = smcSource === 'revenue' ? 'من وحدة الإيرادات' : 'من وحدة طلبات القرارات';
        const readyCount = scopedRows.filter(r => r.ready).length;
        const blockedCount = scopedRows.length - readyCount;
        const errorRowCount = scopedRows.filter(r => r.errorTab).length;
        const dupCount = scopedRows.filter(r => r.possibleDuplicate).length;
        if (summaryEl) {
            summaryEl.textContent = scopedRows.length
                ? `${scopedRows.length} طلب ${sourceLabel} بحالة "جاهز للتقديم" · ${readyCount} جاهز فعلياً للإرسال${blockedCount ? ` · ${blockedCount} يحتاج مراجعة قبل الإرسال` : ''}${errorRowCount ? ` · ${errorRowCount} تم نقلها إلى تبويبات الأخطاء بعد محاولة سابقة` : ''}${dupCount ? ` · ⚠ ${dupCount} تكرار محتمل يحتاج مراجعة` : ''}`
                : `لا توجد طلبات ${sourceLabel} بحالة "جاهز للتقديم" حالياً.`;
        }

        // The current tab's own rows (before search/date/status filters),
        // used for the tab-specific empty state and the "N من M" count.
        const tabRows = getRowsForTab(smcActiveTab);
        const activeTabLabel = getSmcTabMeta().find(t => t.key === smcActiveTab)?.label || '';

        if (!tabRows.length) {
            if (countEl) countEl.textContent = '';
            if (submitBtn) submitBtn.disabled = true;
            if (sendSelectedBtn) { sendSelectedBtn.disabled = true; sendSelectedBtn.innerHTML = '<i class="ri-checkbox-multiple-line"></i> إرسال المحدد (0)'; }
            if (selectAllCb) { selectAllCb.checked = false; selectAllCb.disabled = true; }
            if (selectedHintEl) selectedHintEl.textContent = '';
            root.innerHTML = `<div class="text-center text-slate-400 py-10">لا توجد طلبات ضمن "${escapeHtml(activeTabLabel)}" حالياً.</div>`;
            return;
        }

        // getFilteredSmcCaseRows() reflects exactly whatever was applied
        // by the last "بحث" click (plus the always-live sort), scoped to
        // the active tab — this is the ONLY set every button/checkbox
        // below acts on, so "send all" and "select all" can never reach
        // past the filtered rows shown here into another tab or the full
        // underlying smcCaseRows.
        const data = getFilteredSmcCaseRows();
        const filtersActive = Boolean(smcAppliedFilters.idQuery || smcAppliedFilters.planQuery || smcAppliedFilters.dateFrom || smcAppliedFilters.dateTo || smcAppliedFilters.statusFilter !== 'all' || smcAppliedFilters.dupFilter !== 'all');
        const filteredReadyIds = data.filter(r => r.ready).map(r => Number(r.id));

        if (countEl) {
            countEl.textContent = !filtersActive
                ? ''
                : (data.length === 0 ? 'لا توجد طلبات مطابقة للفلاتر المطبّقة ضمن هذا التبويب' : `${data.length} من ${tabRows.length} طلب مطابق للفلاتر المطبّقة ضمن "${escapeHtml(activeTabLabel)}" (${filteredReadyIds.length} جاهز للإرسال)`);
        }

        if (submitBtn) {
            submitBtn.disabled = filteredReadyIds.length === 0 || smcSending;
            submitBtn.innerHTML = `<i class="ri-send-plane-fill"></i> إرسال كل الجاهز الظاهر بعد الفلترة (${filteredReadyIds.length})`;
        }
        if (selectAllCb) {
            selectAllCb.disabled = filteredReadyIds.length === 0;
            const allSelected = filteredReadyIds.length > 0 && filteredReadyIds.every(id => smcSelectedIds.has(id));
            selectAllCb.checked = allSelected;
            selectAllCb.indeterminate = !allSelected && filteredReadyIds.some(id => smcSelectedIds.has(id));
        }
        const selectedInView = filteredReadyIds.filter(id => smcSelectedIds.has(id)).length;
        if (selectedHintEl) {
            selectedHintEl.textContent = smcSelectedIds.size
                ? `${smcSelectedIds.size} طلب محدد للإرسال${selectedInView !== smcSelectedIds.size ? ` (${selectedInView} منها ضمن النتائج الحالية)` : ''}`
                : '';
        }
        if (sendSelectedBtn) {
            sendSelectedBtn.disabled = smcSelectedIds.size === 0 || smcSending;
            sendSelectedBtn.innerHTML = `<i class="ri-checkbox-multiple-line"></i> إرسال المحدد (${smcSelectedIds.size})`;
        }

        if (!data.length) {
            root.innerHTML = '<div class="text-center text-slate-400 py-10">لا توجد طلبات مطابقة للفلاتر المطبّقة.</div>';
            return;
        }
        root.innerHTML = data.map(r => `
            <div class="dre-card p-4 mb-2 flex items-start justify-between gap-3 flex-wrap ${r.possibleDuplicate ? 'border-rose-400' : (r.ready ? '' : 'border-amber-300')}" style="${r.possibleDuplicate ? 'background:#fff1f2;' : (r.ready ? (r.sourceModule === 'revenue' ? 'border-right:4px solid #6366f1;' : '') : 'background:#fffbeb;')}">
                <div class="flex items-start gap-3 flex-1 min-w-[240px]">
                    ${r.ready
                        ? `<input type="checkbox" class="smc-row-checkbox mt-1" data-action="smc-select-row" data-case-id="${Number(r.id)}" ${smcSelectedIds.has(Number(r.id)) ? 'checked' : ''}>`
                        : `<span class="mt-1 w-[1.05rem]"></span>`}
                    <div class="flex-1">
                        <div class="font-bold text-slate-800 flex items-center flex-wrap gap-2">
                            ${r.sourceModule === 'revenue' ? `<span class="dre-status dre-status-open" title="أُنشئ هذا الطلب من وحدة الإيرادات${r.revenueDate ? ' — تاريخ الإيراد ' + escapeHtml(r.revenueDate) : ''}"><i class="ri-money-dollar-circle-line"></i> من الإيرادات</span>` : ''}
                            ${r.possibleDuplicate ? '<span class="dre-status" style="background:#fee2e2;color:#991b1b;"><i class="ri-alert-line"></i> تكرار محتمل</span>' : ''}
                            <span>${escapeHtml(r.patientName)}${r.patientFileNumber ? ` <span class="dre-muted font-normal">· ملف ${escapeHtml(r.patientFileNumber)}</span>` : ''}</span>
                            ${r.nationalId ? `<button type="button" data-action="smc-copy-national-id" data-value="${escapeHtml(r.nationalId)}" title="نسخ الرقم القومي" class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-mono font-semibold bg-slate-100 text-slate-700 hover:bg-slate-200 border border-slate-200"><i class="ri-file-copy-line"></i> ${escapeHtml(r.nationalId)}</button>` : ''}
                        </div>
                        <div class="text-sm text-slate-600 mt-0.5">${escapeHtml(r.planName)}</div>
                        ${smcActiveTab === 'all' ? `<div class="mt-1"><span class="smc-tab-count" style="padding:.1rem .5rem;">${escapeHtml(getSmcTabMeta().find(t => t.key === (r.errorTab || 'ready'))?.label || '')}</span></div>` : ''}
                        <div class="text-xs text-slate-400 mt-0.5">${escapeHtml(smcCancerTypeText(r.tumor_type, r.tumor_type_custom) || 'بلا نوع ورم محدد')}${r.categoryLabel ? ` · الفئة: ${escapeHtml(r.categoryLabel)} (${escapeHtml(r.categoryValue || 'فارغ')})` : ''} · MDT: ${r.mdtText ? '✓' : '<span class="text-amber-700">✗</span>'} · التقرير الطبي: ${r.reportText ? '✓' : '<span class="text-amber-700">✗</span>'}</div>
                        ${r.possibleDuplicate ? renderSmcDuplicateBox(r) : ''}
                        ${renderSmcRecentRequestsStrip(r)}
                        ${r.issues.length ? `<div class="mt-2 space-y-1">${r.issues.map(i => `<div class="text-xs text-amber-800 bg-amber-100 rounded px-2 py-1"><i class="ri-error-warning-line"></i> ${escapeHtml(i)}</div>`).join('')}</div>` : ''}
                        ${r.topupReady ? `<div class="mt-2 text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded px-2 py-1"><i class="ri-links-line"></i> الخطاب الإداري (${escapeHtml(r.topupReady.map(k => SMC_TOPUP_KIND_AR[smcTopupKind(k)] || 'خطاب').join('، '))}) ${r.topupReady.some(k => k.noPrev) ? 'لا يوجد له قرار سابق لنفس الخطة (يُرسل كطلب عادي)' : 'جاهز في وحدة الخطابات'} — لا يمنع الإرسال، ويُربط بهذا الطلب تلقائياً عند الإرسال (أو اربطه الآن بالزر).</div>` : ''}
                        ${r.openRequirements.length ? `<div class="mt-2 space-y-1">${r.openRequirements.map(t => renderSmcRequirementChip(t)).join('')}</div>` : ''}
                        ${r.staleRequirement ? `<div class="mt-1 text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-1"><i class="ri-history-line"></i> الخطأ أعلاه سُجّل في ${escapeHtml(String(r.staleRequirementAt || '').slice(0, 16).replace('T', ' '))} — قبل آخر محاولة إرسال (${escapeHtml(String(r.lastAttemptAt || '').slice(0, 16).replace('T', ' '))}) التي لم تسجّل خطأً جديداً، فقد لا يكون هو سبب فشلها الأخير.</div>` : ''}
                    </div>
                </div>
                <div class="flex flex-col items-end gap-2">
                    ${r.ready ? `<span class="dre-status dre-status-ready">جاهز للإرسال</span>` : `<span class="dre-status dre-status-open">يحتاج مراجعة</span>`}
                    ${r.topupBlock ? `<button data-action="smc-open-topup" class="px-3 py-1.5 rounded-lg text-sm bg-amber-600 text-white hover:bg-amber-700"><i class="ri-mail-forbid-line"></i> فتح متابعة الخطابات الإدارية</button>` : ''}
                    ${r.topupReady ? `<button data-action="smc-link-topup" data-case-id="${Number(r.id)}" data-cand-id="${Number(r.topupReady[0].id)}" title="الخطاب جاهز للتجديد في وحدة الخطابات — اربط هذا الطلب به بدل إنشاء طلب ثانٍ" class="px-3 py-1.5 rounded-lg text-sm bg-emerald-600 text-white hover:bg-emerald-700"><i class="ri-links-line"></i> ربط بالخطاب الجاهز</button>` : ''}
                    <button data-action="smc-send-one" data-case-id="${Number(r.id)}" ${r.ready ? '' : 'disabled'} class="px-3 py-1.5 rounded-lg text-sm bg-sky-600 text-white hover:bg-sky-700 disabled:opacity-40 disabled:cursor-not-allowed"><i class="ri-send-plane-line"></i> إرسال هذا الطلب</button>
                    <button data-action="smc-close-one" data-case-id="${Number(r.id)}" title="اجعل هذا الطلب غير مطلوب — يختفي من القائمة ولا يُحتسب تكراراً بعد الآن" class="px-3 py-1.5 rounded-lg text-sm bg-slate-100 text-slate-700 hover:bg-slate-200 border border-slate-300"><i class="ri-close-circle-line"></i> إغلاق الطلب</button>
                </div>
            </div>
        `).join('');
    }

    // Warnings that apply to the chosen cases. [{ caseId, name, text, scope }]
    //   * server: the newest OPEN requirement of the case starts with «تنبيه قبل الإرسال:» (topup_gate.py held it back)  -> scope ALL
    //   * ID card: the case is the retry request of an ID-card letter (decree_topup_overview.kind = ID_CARD) whose card was not
    //     marked corrected -> the ID-card note, shown before the first send                                               -> scope ID_CARD
    // The ID-card lookup is best-effort: any problem there just means no up-front note (the python gate still warns on the first run).
    async function collectGateWarnings(targetIds) {
        const out = new Map();
        const nameOf = (id) => (smcCaseRows.find(r => Number(r.id) === Number(id))?.patientName) || `طلب #${id}`;
        for (const id of targetIds) {
            const latest = (smcRequirementsByCase.get(Number(id)) || [])[0];
            if (latest && GATE_WARN_RE.test(latest)) {
                let t = latest.replace(GATE_WARN_RE, '').trim();
                const cut = t.indexOf(GATE_WARN_HELP_CUT);
                if (cut > 0) t = t.slice(0, cut);
                out.set(Number(id), { caseId: Number(id), name: nameOf(id), text: t, scope: 'ALL' });
            }
        }
        // ID-card note: only for letters whose card is REALLY still missing. A card already saved in «ملف المريض» after the letter date is
        // detected here (small lookup of just these patients) and the letter is marked fixed on the spot - the old code only looked at
        // id_fixed_at, which stays empty until the nightly job / the sync button runs, so it kept warning about cards you had already added.
        let idLookupOk = false;
        const stillMissing = new Set();                         // case ids with an ID-card letter whose card is really missing
        const missingCands = new Map();                         // case id -> ids of its unfixed ID-card letters (marked corrected once the user confirms)
        try {
            const pend = [];                                    // unfixed ID-card letters of the chosen cases
            for (let i = 0; i < targetIds.length; i += 100) {
                const chunk = targetIds.slice(i, i + 100).map(Number).filter(Number.isFinite);
                if (!chunk.length) continue;
                const res = await axios.get(`${SUPABASE_URL}/rest/v1/decree_topup_overview?select=id,kind,status,id_fixed_at,topup_case_id,national_id,detected_at,source_case_id&topup_case_id=in.(${chunk.join(',')})`, { headers: getHeaders() });
                for (const c of res.data || []) {
                    if (c.kind !== 'ID_CARD' || c.id_fixed_at) continue;
                    if (['SUBMITTED', 'RESOLVED', 'DISMISSED'].includes(c.status)) continue;
                    pend.push(c);
                }
            }
            const fixedIds = new Set();
            if (pend.length && global.PatientFiles && global.PatientFiles.syncIdCards) {
                const committee = new Map();
                try {
                    const sids = [...new Set(pend.map(c => Number(c.source_case_id)).filter(Number.isFinite))];
                    for (let i = 0; i < sids.length; i += 100) {
                        const r2 = await axios.get(`${SUPABASE_URL}/rest/v1/decree_smc_status_tracking?select=case_id,admin_letter_committee_date&case_id=in.(${sids.slice(i, i + 100).join(',')})`, { headers: getHeaders() });
                        (r2.data || []).forEach(t => { if (t.admin_letter_committee_date) committee.set(Number(t.case_id), t.admin_letter_committee_date); });
                    }
                } catch (_) { /* detected_at is the fallback */ }
                const res2 = await global.PatientFiles.syncIdCards(pend.map(c => ({ id: c.id, national_id: c.national_id, letterDate: committee.get(Number(c.source_case_id)) || c.detected_at || null })));
                (res2.fixed || []).forEach(id => fixedIds.add(Number(id)));
            }
            pend.forEach(c => { if (fixedIds.has(Number(c.id))) return; const cid = Number(c.topup_case_id); stillMissing.add(cid); if (!missingCands.has(cid)) missingCands.set(cid, []); missingCands.get(cid).push(Number(c.id)); });
            idLookupOk = true;
        } catch (err) { console.warn('[smc-submissions] ID-card warning lookup skipped', err?.message || err); }
        if (idLookupOk) {
            // the server's older «تنبيه قبل الإرسال» text about the card stays on the request until the next run replaces it - drop it once the card is in
            for (const [cid, w] of [...out.entries()]) { if (w.scope === 'ALL' && String(w.text).includes('بطاقة الرقم القومي الجديدة') && !stillMissing.has(cid)) out.delete(cid); }
            stillMissing.forEach(cid => { if (!out.has(cid)) out.set(cid, { caseId: cid, name: nameOf(cid), text: ID_CARD_WARNING, scope: 'ID_CARD', candIds: missingCands.get(cid) || [] }); });
        }
        // a warning the user already confirmed with OK (topup_gate_acks, written by recordGateAcks) must not come back on every later send
        try {
            const acked = new Map();
            for (let i = 0; i < targetIds.length; i += 100) {
                const chunk = targetIds.slice(i, i + 100).map(Number).filter(Number.isFinite);
                if (!chunk.length) continue;
                const res = await axios.get(`${SUPABASE_URL}/rest/v1/topup_gate_acks?select=case_id,scope,warning_text&case_id=in.(${chunk.join(',')})`, { headers: getHeaders() });
                (res.data || []).forEach(a => acked.set(Number(a.case_id), a));
            }
            for (const [cid, w] of [...out.entries()]) {
                const a = acked.get(Number(cid));
                if (a && a.scope === w.scope && (w.scope === 'ID_CARD' || String(a.warning_text || '') === String(w.text || '').slice(0, 1000))) out.delete(cid);
            }
        } catch (err) { console.warn('[smc-submissions] gate acks not loaded', err?.message || err); }
        return [...out.values()];
    }

    async function recordGateAcks(warnings) {
        const rows = warnings.map(w => ({ case_id: w.caseId, scope: w.scope, warning_text: String(w.text || '').slice(0, 1000), acked_at: new Date().toISOString() }));
        await axios.post(`${SUPABASE_URL}/rest/v1/topup_gate_acks?on_conflict=case_id`, rows,
            { headers: { ...getHeaders(), 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal' } });
    }

    async function submitToSmc(caseIds) {
        if (smcSending) return;
        // IMPORTANT: an explicitly-passed array (even an empty one, e.g.
        // "send all filtered" when the current filter happens to match
        // zero ready rows) must NEVER silently fall back to "every ready
        // row in the whole module" — that was the exact bug being fixed
        // here. Only a genuine null/undefined (no argument at all) falls
        // back to the full ready set; every call site in this file now
        // always passes an explicit array, so that fallback is effectively
        // unreachable, kept only as a defensive default.
        const targetIds = Array.isArray(caseIds) ? caseIds : smcCaseRows.filter(r => rowInScope(r) && r.ready).map(r => Number(r.id));
        if (!targetIds.length) { showSmcMessage('لا توجد طلبات جاهزة للإرسال ضمن الفلاتر/التحديد الحالي — راجع رسائل التنبيه أعلاه أو عدّل الفلاتر.', 'partial'); return; }

        // Prepare sessions: 1 running + 1 queued is the maximum. Refuse a third BEFORE the confirm
        // (the edge function enforces the same rule server-side; this is just the early, friendly stop).
        if (notifState.prepareActive >= 2) {
            showSmcMessage('<strong>لا يمكن بدء جلسة إرسال جديدة الآن.</strong> توجد جلسة قيد التنفيذ وأخرى في الانتظار بالفعل؛ ستُلغى أي جلسة ثالثة. انتظر حتى تنتهي إحداهما — ستصلك رسالة في مركز الإشعارات.', 'error');
            toast('مرفوض: جلستا إرسال قيد التنفيذ/الانتظار بالفعل', 'error');
            return;
        }
        const queueWarning = notifState.prepareActive === 1
            ? '⚠ توجد جلسة إرسال قيد التنفيذ الآن. ستُوضع هذه الجلسة في قائمة الانتظار وتبدأ تلقائياً فور انتهاء الأولى (ولن يمكن بدء جلسة ثالثة قبل ذلك).\n\n'
            : '';
        const dupTargets = smcCaseRows.filter(r => targetIds.includes(Number(r.id)) && r.possibleDuplicate);
        const dupWarning = dupTargets.length
            ? `⚠ تنبيه: ${dupTargets.length} من الطلبات المحددة عليها علامة "تكرار محتمل" (نفس المريض ونفس الخطة). تأكد أنها ليست مكررة قبل المتابعة.\n\n`
            : '';
        // PRE-SEND WARNINGS (never a block): what topup_gate.py held back last time + the ID-card note. Confirmed with the same OK.
        const gateWarnings = await collectGateWarnings(targetIds);
        const gateWarning = gateWarnings.length
            ? `⚠ تنبيه (لن يمنع الإرسال إن وافقت):\n${gateWarnings.slice(0, 6).map(w => `• ${w.name}: ${w.text}`).join('\n')}`
                + `${gateWarnings.length > 6 ? `\n• و${gateWarnings.length - 6} حالات أخرى بتنبيهات مشابهة` : ''}\n` +
                `بالضغط على «موافق» تؤكد أنك اطلعت على التنبيه وسيُرسل الطلب كما هو.\n` +
                `${gateWarnings.some(w => w.scope === 'ID_CARD') ? 'وتُسجَّل بطاقة هذه الحالات «مصحّحة» في وحدة الخطابات فلا يتكرر هذا التنبيه.\n' : ''}\n`
            : '';
        const linkTargets = targetIds.map(id => ({ caseId: Number(id), cand: (smcCaseRows.find(r => Number(r.id) === Number(id))?.topupReady || [])[0] })).filter(x => x.cand && x.cand.id);
        const linkNote = linkTargets.length ? `🔗 ${linkTargets.length} طلب له خطاب إداري جاهز في وحدة الخطابات — سيُربط به تلقائياً قبل الإرسال.\n\n` : '';
        const confirmed = global.confirm(
            queueWarning + dupWarning + gateWarning + linkNote +
            `سيتم إرسال ${targetIds.length} طلب${targetIds.length > 1 ? '(ات)' : ''} فعلياً إلى موقع المجالس الطبيه الآن.\n` +
            `هذا إجراء حقيقي على موقع المجالس الطبيه ولا يمكن التراجع عنه بعد الإرسال.\n` +
            `تأكد أنك راجعت بيانات كل طلب أعلاه قبل المتابعة.\n\nهل تريد المتابعة؟`
        );
        if (!confirmed) return;

        // the user pressed OK on the warning(s): remember it per case so the python gate lets the request through
        if (gateWarnings.length) {
            try {
                await recordGateAcks(gateWarnings);
            } catch (err) {
                showSmcMessage(`<strong>تعذر تسجيل موافقتك على التنبيه</strong> فلم يُرسل شيء: ${escapeHtml(err?.response?.data?.message || err?.message || '')}. `
                    + 'شغّل ملف topup_gate_acks.sql في Supabase (مرة واحدة) ثم أعد المحاولة.', 'error');
                return;
            }
        }

        // the user confirmed the ID-card note: those letters are marked corrected (same RPC as «تم تصحيح البطاقة») so neither this page nor the
        // top-up module keeps flagging them. Best effort - a failure here never stops the send.
        const idCands = [...new Set(gateWarnings.filter(w => w.scope === 'ID_CARD').flatMap(w => w.candIds || []))];
        for (const cid of idCands) {
            try { await axios.post(`${SUPABASE_URL}/rest/v1/rpc/topup_mark_id_fixed`, { p_id: Number(cid), p_note: 'تأكيد المستخدم عند الإرسال من «إرسال طلبات SMC»' }, { headers: { ...getHeaders(), 'Content-Type': 'application/json' } }); }
            catch (err) { console.warn('[smc-submissions] mark id fixed failed', cid, err?.response?.data?.message || err?.message || err); }
        }

        for (const t of linkTargets) {
            try { await axios.post(`${SUPABASE_URL}/rest/v1/rpc/topup_link_case`, { p_id: Number(t.cand.id), p_case_id: t.caseId }, { headers: { ...getHeaders(), 'Content-Type': 'application/json' } }); }
            catch (err) {
                showSmcMessage(`<strong>تعذر ربط الطلب #${t.caseId} بالخطاب الجاهز</strong> فلم يُرسل شيء: ${escapeHtml(err?.response?.data?.message || err?.message || '')}`, 'error');
                return;
            }
        }

        smcSending = true;
        const submitBtn = getSection()?.querySelector('#smcSubmitReadyBtn');
        if (submitBtn) submitBtn.disabled = true;
        showSmcMessage('جارٍ بدء الإرسال إلى موقع المجالس الطبيه — المعالجة الفعلية قد تستغرق بضع دقائق (تصفح الموقع وإنشاء ملفات PDF لكل طلب). لا تغلق الصفحة؛ ستتحدث حالة كل طلب هنا تلقائياً.', 'partial');

        try {
            const res = await axios.post(`${SUPABASE_URL}/functions/v1/submit-decree-requests`, { case_ids: targetIds }, { headers: getHeaders() });
            // the edge function may list the requests it skipped (field name unknown): remember them so they land in the top-up tab
            const skippedRaw = res.data?.skipped_topup || res.data?.skipped_case_ids || res.data?.skipped_ids || res.data?.skipped || [];
            smcTopupSkippedIds = new Set((Array.isArray(skippedRaw) ? skippedRaw : []).map(x => Number(x?.case_id ?? x?.id ?? x)).filter(Number.isFinite));
            if (res.data?.queued) {
                showSmcMessage(`<strong>وُضعت الجلسة في قائمة الانتظار.</strong> ${escapeHtml(res.data.message || '')}`, 'partial');
                toast('الجلسة في قائمة الانتظار حتى تنتهي الجلسة الجارية', 'partial');
            } else {
                showSmcMessage(`<strong>تم بدء الإرسال.</strong> ${escapeHtml(res.data?.message || 'سيتم تحديث حالة كل طلب تلقائياً عند انتهاء المعالجة.')}`, 'success');
                toast('تم إرسال أمر البدء ', 'success');
            }
            if (typeof global.decreeNotificationsRefresh === 'function') global.decreeNotificationsRefresh();
            setTimeout(() => { if (!document.hidden) loadSmcSubmissionData(); }, 20000);   // LOAD FIX: one reload (was two), only if the tab is visible
        } catch (error) {
            if (error.response?.data?.code === 'PREPARE_LIMIT') {
                showSmcMessage(`<strong>تم رفض الطلب.</strong> ${escapeHtml(error.response.data.error)}`, 'error');
                toast('مرفوض: لا يمكن بدء جلسة ثالثة', 'error');
                if (typeof global.decreeNotificationsRefresh === 'function') global.decreeNotificationsRefresh();
            } else {
                showSmcMessage(`تعذر بدء الإرسال: ${escapeHtml(smcStartErrorArabic(error))} لم يتم تغيير أي طلب — يمكنك المحاولة مرة أخرى.`, 'error');
            }
        } finally {
            smcSending = false;
            if (submitBtn) submitBtn.disabled = smcCaseRows.filter(r => rowInScope(r) && r.ready).length === 0;
        }
    }

    // The two sources as top-level tabs (decree-requests module / revenue module),
    // plus the notices that belong with them. Re-rendered on every panel render so
    // counts follow the data.
    const SMC_LINK_SQL = "alter table public.revenue_entries\n  add column if not exists decree_request_case_id bigint\n  references public.decree_request_cases(id) on delete set null;\ncreate index if not exists revenue_entries_decree_request_case_id_idx\n  on public.revenue_entries (decree_request_case_id) where decree_request_case_id is not null;\nnotify pgrst, 'reload schema';";
    function renderSmcSourceBar() {
        const el = getSection()?.querySelector('#smcSourceBar');
        if (!el) return;
        const revenueTotal = smcCaseRows.filter(r => r.sourceModule === 'revenue').length;
        const decreeTotal = smcCaseRows.length - revenueTotal;
        const btn = (source, icon, label, count) => `<button type="button" data-action="smc-source" data-source="${source}" class="smc-tab-btn ${smcSource === source ? 'smc-tab-active' : ''}" style="font-size:.95rem;padding:.6rem 1.2rem;"><i class="${icon}"></i> ${label} <span class="smc-tab-count">${count}</span></button>`;
        el.innerHTML = `
            <div class="flex items-center flex-wrap gap-2">
                ${btn('decree', 'ri-file-list-3-line', 'طلبات وحدة القرارات', decreeTotal)}
                ${btn('revenue', 'ri-money-dollar-circle-line', 'طلبات وحدة الإيرادات', revenueTotal)}
            </div>
            ${smcSource === 'revenue' ? `<div class="text-xs mt-2 text-indigo-800">طلبات أُنشئت من وحدة الإيرادات (نعم ← تجديد قرار). راجع بياناتها هنا ثم أرسلها. أي طلب لنفس المريض والخطة عند طلب آخر يظهر عليه «تكرار محتمل».</div>` : ''}
            ${smcRevenueLinksError ? `
            <div class="mt-2 p-3 rounded-lg bg-rose-50 border border-rose-300 text-sm text-rose-900">
                <div><i class="ri-error-warning-line"></i> <strong>تعذر تمييز طلبات الإيرادات:</strong> لا يمكن قراءة ربط قيود الإيرادات بالطلبات (${escapeHtml(smcRevenueLinksError)}). غالباً عمود <code>decree_request_case_id</code> غير موجود في جدول <code>revenue_entries</code> — إلى أن يُضاف، تظهر كل الطلبات تحت «وحدة القرارات» ولا يمكن ربط طلبات الإيرادات. شغّل هذا في Supabase SQL Editor ثم حدّث الصفحة:</div>
                <pre dir="ltr" class="mt-2 p-2 rounded bg-white border text-xs overflow-auto" style="user-select:all;">${escapeHtml(SMC_LINK_SQL)}</pre>
                <div class="text-xs mt-1">(إن كان نوع <code>decree_request_cases.id</code> ليس bigint فغيّر النوع في السطر الثاني ليطابقه.)</div>
            </div>` : ''}
            ${smcPendingImportCount > 0 ? `
            <div class="mt-2 flex items-center flex-wrap gap-2 p-2 rounded bg-amber-50 border border-amber-300 text-sm text-amber-900">
                <i class="ri-alert-line"></i>
                <span><strong>${smcPendingImportCount}</strong> قيد من وحدة الإيرادات (نعم ← تجديد قرار) بلا طلب قرار فعلي بعد، فلا يظهر هنا.</span>
                <button type="button" data-action="smc-open-import" class="px-3 py-1 rounded-lg text-xs font-bold bg-amber-600 text-white hover:bg-amber-700"><i class="ri-download-cloud-2-line"></i> مراجعة وإدراج</button>
            </div>` : ''}`;
    }

    // ═══════════════════════════════════════════════════════════════════════
    // Import revenue-module decree requests INTO this module
    // ═══════════════════════════════════════════════════════════════════════
    // A revenue entry only becomes a real decree request (a decree_request_cases
    // row) at the moment it is saved in revenue.js. Every entry saved BEFORE that
    // logic existed — and every entry whose automatic creation was skipped
    // (plan needs a diagnosis code, an identical request was already open, ...) —
    // sits in revenue_entries / the decree-renewal tracker with NO case behind
    // it, so this module (which only ever reads decree_request_cases) could never
    // see it. This block closes that gap: it finds those entries, shows them for
    // review, and creates the missing cases through the SAME RPC
    // (create_decree_request_case_v2) and the SAME tumor-type derivation the
    // decree-requests module and revenue.js use, then links the case back onto
    // the revenue row (revenue_entries.decree_request_case_id). From that moment
    // they are ordinary READY_TO_SUBMIT cases — read, validated, highlighted and
    // sent exactly like every other request here.
    //
    // Only DIRECT revenue rows are considered (department_id = sub_department_id):
    // the linked cross-tracking row of a cross-revenue entry carries the same
    // patient/plan/date and is never a request. Rows already marked processed in
    // the tracker are treated as already submitted and skipped.
    //
    // Kept in sync with revenue.js / decree-request-entry.js (a shared constants
    // file is the real fix): the known cancer-group list below and
    // smcDeriveTumor() must stay identical to their deriveTumorTypeFromCancerGroup().
    const SMC_KNOWN_SUBMISSION_GROUPS = new Set([
        'اشتباه سرطان ثدي تحت التشخيص - مبادرة',
        'اورام بالوجه',
        'سرطان الرئة',
        'سرطان بالجلد',
        'سرطان الكلي',
        'سرطان بعنق الرحم',
        'اورام بالفك',
        'اورام ليمفاويه',
        'ثانويات سرطانيه غير معلومه المصدر',
        'سرطان بالحالب',
        'سرطان  بالعظام',
        'سرطان الانسجه الرخوه',
        'سرطان البنكرياس',
        'سرطان الثدي',
        'سرطان القنوات المراريه',
        'سرطان القولون',
        'سرطان الكبد',
        'سرطان المثانه البوليه',
        'سرطان المرىء',
        'سرطان المعده',
        'سرطان بالبلعوم',
        'سرطان بالثدي (مبادرة)',
        'سرطان بالحنجره',
        'سرطان بالحوض',
        'سرطان بالخصيه',
        'سرطان بالغشاء البللوري',
        'سرطان بالخلايا البلازميه',
        'سرطان باللسان',
        'اورام بالصدر',
        'اورام خبيثة بالنخاع',
        'ما بعد استئصال ورم سرطاني بالمثانه',
        'انيميا نقص الحديد غير مستجيبه للعلاج واشتباة وجود اورام',
        'سرطان بالغده الكظريه',
        'سرطان بالجيوب الانفيه',
        'سرطان بالفم',
        'سرطان بالخلايا العصبيه',
        'مريض سرطان يحتاج نقل دم ومشتقاته',
        'سرطان بالرأس والرقبه',
        'سرطان بالشرج',
        'سرطان بالعقد العصبيه (Neuoroblastoma)',
        'سرطان بالغده اللعابيه',
        'سرطان بداخل الانف',
        'سرطان سقف الفم',
        'ورم سرطانى بالغدد العصبيه مرتجع غير مستجيب للعلاج',
        'اورام بالاذن',
        'اورام بالساق',
        'اورام بالعين',
        'اورام باللثه',
        'اورام خبيثة بالغدد الصماء',
        'تصلب تليفي مع اورام بالمخ',
        'التهاب كبدي سي واشتباه بؤره سرطانيه بالكبد',
        'تليف كبدي وسكر بالدم وتضخم بالطحال واشتباه بؤره سرطانيه بالكبد',
        'سرطان الشفه',
        'سرطان بالبظر',
        'تليف كبدي+استسقاء+اورام كبد',
        'اورام حميده بالعظام',
        'اورام بالعقد الليمفاويه بالبطن',
        'كشف مبكر اورام الرئه (مبادره)',
        'كشف مبكر اورام بروستاتا (مبادره)',
        'سرطان بالجلد (.M.F)',
        'ما بعد استئصال ورم سرطاني بالفك مع تشوه بعظام الفك',
        'سرطان مستقيم + ضيق بالقولون',
        'سرطان المبيض',
        'سرطان الثدي (شامل المبادرة)'
    ]);
    function smcNormalizeArabic(t) {
        if (!t) return '';
        return t.replace(/ى/g, 'ي').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه')
            .replace(/\([^)]*\)/g, '')
            .replace(/\s+/g, ' ').trim();
    }
    const SMC_TUMOR_CODE_BY_NORMALIZED_LABEL = new Map(
        TUMOR_TYPES.map(([code, label]) => [smcNormalizeArabic(label), code])
    );
    function smcDeriveTumor(cancerTypeGroup) {
        const raw = (cancerTypeGroup || '').trim();
        if (!raw) return { tumorType: 'OTHER_CUSTOM', customTumor: '' };
        const code = SMC_TUMOR_CODE_BY_NORMALIZED_LABEL.get(smcNormalizeArabic(raw));
        if (code) return { tumorType: code, customTumor: raw };
        if (SMC_KNOWN_SUBMISSION_GROUPS.has(raw)) return { tumorType: 'OTHER_ONCOLOGY', customTumor: raw };
        return { tumorType: 'OTHER_CUSTOM', customTumor: raw };
    }
    function smcAsArray(v) {
        if (Array.isArray(v)) return v;
        if (typeof v === 'string' && v.startsWith('{') && v.endsWith('}')) {
            return v.slice(1, -1).split(',').map(x => x.replace(/^"|"$/g, '').trim()).filter(Boolean);
        }
        return [];
    }

    const SMC_CASE_STATUS_LABELS = {
        READY_TO_SUBMIT: 'جاهز للتقديم', PENDING: 'معلق', ADMIN_LETTER: 'خطاب إداري', RESUBMISSION: 'إعادة تقديم',
        FINAL_APPROVED: 'مقبول نهائي', FINAL_DECLINED: 'مرفوض نهائي', SUBMITTED: 'تم الإرسال', CLOSED: 'مغلق', CANCELLED: 'ملغي',
    };
    // A request for the same patient+plan in one of these states is still in
    // play, so importing another one is unchecked by default (finished ones —
    // approved/declined/closed — are normal for a RENEWAL and stay checked, only
    // flagged).
    const SMC_ACTIVE_CASE_STATUSES = new Set(['READY_TO_SUBMIT', 'PENDING', 'SUBMITTED', 'RESUBMISSION', 'DRAFT']);
    const SMC_CREATE_ERRORS = {
        NOT_AUTHORIZED: 'ليس لديك صلاحية إنشاء طلبات القرارات.',
        PATIENT_NOT_FOUND: 'المريض غير موجود.',
        PLAN_NOT_FOUND: 'الخطة غير موجودة أو غير مفعلة.',
        DIAGNOSIS_CONFIRMATION_REQUIRED: 'هذه الخطة تحتاج تأكيد كود التشخيص.',
        DIAGNOSIS_CODE_NOT_ALLOWED: 'كود التشخيص لا ينتمي إلى هذه الخطة.',
    };
    const IMPORT_MODAL_ID = 'smcRevenueImportModal';
    let smcImportState = null;

    function smcCurrentUserName() {
        return global.currentUserProfile?.full_name
            || global.currentUser?.user?.email?.split('@')[0] || null;
    }

    function chunkArray(arr, n) {
        const out = [];
        for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
        return out;
    }

    // Cheap count for the banner: direct, unprocessed revenue entries that carry
    // a catalog plan but have no request yet. Best-effort — a failure (e.g.
    // decree_revenue_link_migration.sql not run) just hides the notice.
    let _revImportCountAt = 0;
    async function refreshRevenueImportCount(force) {
        if (!force && _revImportCountAt && Date.now() - _revImportCountAt < 60000) { renderSmcSourceBar(); return; }   // LOAD FIX: at most once a minute unless an action asks for it
        try {
            const rows = await fetchAllRows(`${SUPABASE_URL}/rest/v1/revenue_entries?select=id,department_id,sub_department_id,decree_renewal_processed&needs_decree_renewal=eq.true&decree_request_case_id=is.null&decree_treatment_plan_id=not.is.null&order=id.asc`);
            smcPendingImportCount = rows.filter(r => Number(r.department_id) === Number(r.sub_department_id) && r.decree_renewal_processed !== true).length;
            _revImportCountAt = Date.now();
            if (smcRevenueLinksError && smcRevenueLinks.size === 0) smcRevenueLinksError = '';
        } catch (error) {
            smcPendingImportCount = null;
            if (!smcRevenueLinksError) smcRevenueLinksError = error.response?.data?.message || error.message || 'خطأ غير معروف';
            console.warn('[smc-submissions] could not count un-imported revenue requests', error.response?.data?.message || error.message);
        }
        renderSmcSourceBar();
    }

    // Live SMC status + admin-letter text for a set of case ids, returned as
    // maps (NOT written into the module-level smcOther* state, which belongs
    // to the main list). Same three sources, same priority, as
    // loadSmcSourceAndDuplicateContext() — read by smcOtherCaseStatusInfo(o, maps):
    //   tracking      decree_smc_status_tracking (live status + letter text)
    //   latestAttempt newest decree_request_attempts row per case (real SMC status + request no.)
    //   attemptText   newest non-empty attempt response_text (the letter text)
    // Best-effort: a missing view/table only means coarser status labels.
    async function smcLoadCaseStatusMaps(caseIds) {
        const maps = { tracking: new Map(), latestAttempt: new Map(), attemptText: new Map() };
        const ids = [...new Set((caseIds || []).filter(Boolean).map(Number))];
        for (const chunk of chunkArray(ids, 100)) {
            try {
                const res = await axios.get(`${SUPABASE_URL}/rest/v1/decree_smc_status_tracking?select=case_id,live_status,tracking_bucket,admin_letter_response_text,admin_letter_committee_date,treatment_plan_text&case_id=in.(${chunk.join(',')})`, { headers: getHeaders() });
                (res.data || []).forEach(t => maps.tracking.set(Number(t.case_id), t));
            } catch (error) {
                console.warn('[smc-submissions] import: could not load live SMC status', error.response?.data?.message || error.message);
                break;
            }
        }
        for (const chunk of chunkArray(ids, 100)) {
            try {
                const res = await axios.get(`${SUPABASE_URL}/rest/v1/decree_request_attempts?select=case_id,website_request_id,response_text,smc_status_raw,smc_status_normalized,created_at&case_id=in.(${chunk.join(',')})&order=created_at.desc&limit=5000`, { headers: getHeaders() });
                (res.data || []).forEach(a => {
                    const cid = Number(a.case_id);
                    if (!maps.latestAttempt.has(cid)) {
                        maps.latestAttempt.set(cid, {
                            website_request_id: a.website_request_id || '',
                            smc_status_raw: a.smc_status_raw || '',
                            smc_status_normalized: a.smc_status_normalized || '',
                        });
                    }
                    if (!maps.attemptText.has(cid) && a.response_text) maps.attemptText.set(cid, a.response_text);
                });
            } catch (error) {
                console.warn('[smc-submissions] import: could not load attempts', error.response?.data?.message || error.message);
                break;
            }
        }
        return maps;
    }

    // Everything the review modal needs, resolved once per open.
    async function loadRevenueImportCandidates(opts) {
        const entriesUrl = `${SUPABASE_URL}/rest/v1/revenue_entries?select=id,revenue_date,department_id,sub_department_id,patient_id,created_by,decree_treatment_plan_id,decree_renewal_name,decree_renewal_processed,patients(id,name,national_id,patient_file_number)&needs_decree_renewal=eq.true&decree_request_case_id=is.null&order=revenue_date.asc,id.asc`;
        const fetched = await fetchAllRows(entriesUrl);
        const onlyIds = opts.entryIds && opts.entryIds.length ? new Set(opts.entryIds.map(Number)) : null;

        const stats = { processedSkipped: 0, crossSkipped: 0, notEligibleFromSelection: 0 };
        const direct = [];
        fetched.forEach(r => {
            if (onlyIds && !onlyIds.has(Number(r.id))) return;
            if (Number(r.department_id) !== Number(r.sub_department_id)) { stats.crossSkipped++; return; }
            if (r.decree_renewal_processed === true) { stats.processedSkipped++; return; }
            direct.push(r);
        });
        if (onlyIds) stats.notEligibleFromSelection = Math.max(0, onlyIds.size - direct.length);

        const legacy = direct.filter(r => !r.decree_treatment_plan_id);
        const withPlan = direct.filter(r => r.decree_treatment_plan_id);

        const planById = new Map();
        const planIds = [...new Set(withPlan.map(r => Number(r.decree_treatment_plan_id)))];
        for (const ids of chunkArray(planIds, 100)) {
            const res = await axios.get(`${SUPABASE_URL}/rest/v1/decree_treatment_plans?select=id,reception_display_name,cancer_type_group,default_request_category,mdt_treatment_plan_text,medical_report_treatment_plan_text,diagnosis_required,diagnosis_codes,diagnosis_names,is_active&id=in.(${ids.join(',')})`, { headers: getHeaders() });
            (res.data || []).forEach(p => planById.set(Number(p.id), p));
        }

        // Every request these patients have in decree_request_cases from the last
        // SMC_DUP_LOOKBACK_DAYS days — ANY plan, ANY status (including READY_TO_SUBMIT,
        // which the main list's "other cases" query leaves out because those are
        // rows of the main list itself). Two uses:
        //   1. "same plan" ones drive the duplicate flag (cancelled/closed ones are
        //      shown but never counted — same rule as SMC_DUP_IGNORED_STATUSES);
        //   2. the full list is shown as text under each row, so a person can
        //      verify a duplicate — or confirm there is none — without leaving the dialog.
        // If this lookup FAILS the rows must not look "clean": historyFailed is set
        // and the dialog says the check could not be made.
        const historyByPatient = new Map();   // Number(patient_id) -> [history item], newest first
        let historyFailed = false;
        try {
            const patientIds = [...new Set(withPlan.map(r => Number(r.patient_id)).filter(Boolean))];
            const cutoffIso = new Date(Date.now() - SMC_DUP_LOOKBACK_DAYS * 24 * 60 * 60 * 1000).toISOString();
            let cases = [];
            for (const ids of chunkArray(patientIds, 100)) {
                const res = await axios.get(`${SUPABASE_URL}/rest/v1/decree_request_cases?select=id,patient_id,plan_source,treatment_plan_id,custom_treatment_plan_id,case_status,created_at,tumor_type,tumor_type_custom&patient_id=in.(${ids.join(',')})&created_at=gte.${cutoffIso}&order=created_at.desc`, { headers: getHeaders() });
                cases = cases.concat(res.data || []);
            }
            if (cases.length) {
                // Plan names + MDT text of those cases (official and custom plans).
                const officialById = new Map(planById);
                const missingOfficial = [...new Set(cases.filter(c => c.plan_source === 'OFFICIAL' && c.treatment_plan_id && !officialById.has(Number(c.treatment_plan_id))).map(c => Number(c.treatment_plan_id)))];
                for (const ids of chunkArray(missingOfficial, 100)) {
                    const res = await axios.get(`${SUPABASE_URL}/rest/v1/decree_treatment_plans?select=id,reception_display_name,mdt_treatment_plan_text&id=in.(${ids.join(',')})`, { headers: getHeaders() });
                    (res.data || []).forEach(p => officialById.set(Number(p.id), p));
                }
                const customById = new Map();
                const customIds = [...new Set(cases.filter(c => c.plan_source !== 'OFFICIAL' && c.custom_treatment_plan_id).map(c => Number(c.custom_treatment_plan_id)))];
                for (const ids of chunkArray(customIds, 100)) {
                    const res = await axios.get(`${SUPABASE_URL}/rest/v1/decree_custom_treatment_plans?select=id,reception_display_name,mdt_treatment_plan_text&id=in.(${ids.join(',')})`, { headers: getHeaders() });
                    (res.data || []).forEach(p => customById.set(Number(p.id), p));
                }
                const maps = await smcLoadCaseStatusMaps(cases.map(c => c.id));
                cases.forEach(c => {
                    const isOfficial = c.plan_source === 'OFFICIAL';
                    const p = isOfficial ? officialById.get(Number(c.treatment_plan_id)) : customById.get(Number(c.custom_treatment_plan_id));
                    // FIXED: same as smcOtherCasePlanName() — a plan that isn't
                    // one of our saved ones now falls back to
                    // decree_smc_status_tracking.treatment_plan_text (the
                    // text actually submitted to SMC for that attempt — see
                    // the NOTE on smcOtherCasePlanName() above) instead of
                    // showing nothing (which importHistoryHtml() then
                    // rendered as "خطة غير معروفة"). Display-only — never
                    // saved as a plan.
                    const planName = p?.reception_display_name
                        || (maps.tracking.get(Number(c.id))?.treatment_plan_text || '').trim()
                        || '';
                    const pid = Number(c.patient_id);
                    if (!historyByPatient.has(pid)) historyByPatient.set(pid, []);
                    historyByPatient.get(pid).push({
                        id: Number(c.id), status: c.case_status, createdAt: c.created_at,
                        isCustom: !isOfficial,
                        officialPlanId: isOfficial ? Number(c.treatment_plan_id) : null,
                        planName, planNameKey: normalizePlanName(planName),
                        planMdt: p?.mdt_treatment_plan_text || '',
                        ignored: SMC_DUP_IGNORED_STATUSES.has(c.case_status),
                        info: smcOtherCaseStatusInfo(c, maps),
                    });
                });
            }
        } catch (error) {
            historyFailed = true;
            console.warn('[smc-submissions] import: could not load the patients\' recent requests for the duplicate check', error.response?.data?.message || error.message);
        }

        // Who created each revenue entry — recorded as the request's submitter.
        let namesById = {};
        try {
            if (typeof global.fetchUserNamesBatch === 'function') {
                const uids = [...new Set(withPlan.map(r => r.created_by).filter(Boolean))];
                if (uids.length) namesById = await global.fetchUserNamesBatch(uids) || {};
            }
        } catch (_) { namesById = {}; }

        const rows = withPlan.map(entry => {
            const plan = planById.get(Number(entry.decree_treatment_plan_id)) || null;
            const patient = entry.patients || null;
            const row = { entry, plan, patient, blocked: '', dxCodes: [], dxNames: [], dxChoice: '', needsDx: false, dupBatch: null, dupExisting: [], activeExisting: false, history: [], historyFailed };
            if (!plan || plan.is_active === false) row.blocked = 'الخطة غير موجودة أو غير مفعلة في الكتالوج';
            else if (!patient) row.blocked = 'لم يتم العثور على بيانات المريض';
            else if (!patient.national_id) row.blocked = 'لا يوجد رقم قومي للمريض — لا يمكن تقديم الطلب';
            else if (smcDeriveTumor(plan.cancer_type_group).tumorType === 'OTHER_CUSTOM') row.blocked = 'نوع السرطان لهذه الخطة غير معتمد لدى سكربت الإرسال';
            if (!row.blocked && plan.diagnosis_required) {
                row.dxCodes = smcAsArray(plan.diagnosis_codes);
                row.dxNames = smcAsArray(plan.diagnosis_names);
                if (row.dxCodes.length === 1) row.dxChoice = row.dxCodes[0];
                else if (row.dxCodes.length > 1) row.needsDx = true;
                else row.blocked = 'الخطة تتطلب كود تشخيص ولا توجد أكواد مسموحة لها في الكتالوج';
            }
            // The patient's requests of the last 30 days, each marked "same plan" or not.
            // Same plan = the same official plan id, or a CUSTOM-plan request whose plan NAME
            // equals this plan's name (a custom plan later tied to an official one keeps
            // plan_source='CUSTOM' — see resolveOtherCasePlanKey for the same reasoning).
            const planNameKey = plan ? normalizePlanName(plan.reception_display_name) : '';
            row.history = (historyByPatient.get(Number(entry.patient_id)) || []).map(h => ({
                ...h,
                samePlan: !!plan && (h.officialPlanId === Number(plan.id) || (h.isCustom && !!planNameKey && h.planNameKey === planNameKey)),
            }));
            if (!row.blocked) {
                row.dupExisting = row.history.filter(h => h.samePlan && !h.ignored);
                row.activeExisting = row.dupExisting.some(c => SMC_ACTIVE_CASE_STATUSES.has(c.status));
            }
            return row;
        });

        importRecomputeBatchDuplicates(rows);

        return { rows, legacy, stats, namesById };
    }

    // Same patient + same plan twice inside the list itself: only the first
    // (earliest) is a request, the rest are flagged and left unchecked.
    // Re-run after a row is cleared so a row is never left pointing at an
    // entry that is no longer in the list.
    function importRecomputeBatchDuplicates(rows) {
        const firstByKey = new Map();
        rows.forEach(row => {
            row.dupBatch = null;
            if (row.blocked) return;
            const key = `${row.entry.patient_id}|${row.plan.id}`;
            if (!firstByKey.has(key)) firstByKey.set(key, row);
            else row.dupBatch = firstByKey.get(key).entry.id;
        });
    }

    function importRowCanInject(row) {
        return !row.blocked && (!row.needsDx || !!row.dxChoice);
    }
    function importRowDefaultChecked(row) {
        return importRowCanInject(row) && !row.dupBatch && !row.activeExisting;
    }

    function closeRevenueImportModal() {
        if (smcImportState?.running) return;
        document.getElementById(IMPORT_MODAL_ID)?.remove();
        smcImportState = null;
    }

    async function openRevenueImport(opts = {}) {
        const role = await getRoleName();
        if (!ALLOWED_ROLES.includes(role)) { toast('هذه الميزة متاحة للمشرفين (admin) فقط', 'error'); return; }
        if (smcImportState?.running) return;
        document.getElementById(IMPORT_MODAL_ID)?.remove();

        const overlay = document.createElement('div');
        overlay.id = IMPORT_MODAL_ID;
        overlay.dir = 'rtl';
        overlay.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.6);z-index:9998;display:flex;align-items:center;justify-content:center;padding:16px;';
        overlay.innerHTML = `
            <div class="dre-card" style="width:96vw;height:92vh;max-width:1500px;background:#fff;display:flex;flex-direction:column;padding:16px;">
                <div class="flex items-center justify-between gap-3 mb-2">
                    <h3 class="text-lg font-bold text-slate-800"><i class="ri-download-cloud-2-line"></i> استيراد طلبات القرارات من الإيرادات إلى وحدة الإرسال</h3>
                    <button type="button" data-imp-action="close" class="px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-600"><i class="ri-close-line"></i></button>
                </div>
                <div id="smcImportBody" style="flex:1;min-height:0;overflow:auto;"><div class="text-center text-slate-400 py-10">جارٍ فحص قيود الإيرادات...</div></div>
                <div id="smcImportFooter" class="mt-3 pt-3 border-t flex items-center justify-between flex-wrap gap-2"></div>
            </div>`;
        document.body.appendChild(overlay);
        smcImportState = { rows: [], legacy: [], stats: {}, namesById: {}, selected: new Set(), expanded: new Set(), running: false, progress: 0, total: 0, results: [], loading: true, opts };

        overlay.addEventListener('click', (e) => {
            const action = e.target.closest('[data-imp-action]')?.dataset.impAction;
            if (action === 'close') closeRevenueImportModal();
            if (action === 'run') runRevenueImport();
            if (action === 'select-default' && smcImportState) {
                smcImportState.selected = new Set(smcImportState.rows.filter(importRowDefaultChecked).map(r => Number(r.entry.id)));
                renderRevenueImportModal();
            }
            if (action === 'clear' && smcImportState) { smcImportState.selected.clear(); renderRevenueImportModal(); }
            if (action === 'toggle' && smcImportState) {
                // Expand/collapse a plan text or admin-letter text under a row. Kept in state
                // (not just in the DOM) so it survives the re-render every checkbox click causes.
                const key = e.target.closest('[data-imp-action="toggle"]').dataset.key;
                if (smcImportState.expanded.has(key)) smcImportState.expanded.delete(key); else smcImportState.expanded.add(key);
                renderRevenueImportModal();
            }
            if (action === 'clear-entry') {
                const btn = e.target.closest('[data-imp-action="clear-entry"]');
                clearRevenueEntryFromImport(Number(btn.dataset.entry));
            }
            if (action === 'link') {
                const btn = e.target.closest('[data-imp-action="link"]');
                linkRevenueEntryToCase(Number(btn.dataset.entry), Number(btn.dataset.case));
            }
            if (action === 'force-create') {
                const btn = e.target.closest('[data-imp-action="force-create"]');
                forceCreateDuplicateForEntry(Number(btn.dataset.entry));
            }
            if (e.target === overlay) closeRevenueImportModal();
        });
        overlay.addEventListener('change', (e) => {
            const st = smcImportState;
            if (!st || st.running) return;
            const rowCb = e.target.closest('[data-imp-row]');
            if (rowCb) {
                const id = Number(rowCb.dataset.impRow);
                if (rowCb.checked) st.selected.add(id); else st.selected.delete(id);
                renderRevenueImportModal();
                return;
            }
            const dx = e.target.closest('[data-imp-dx]');
            if (dx) {
                const id = Number(dx.dataset.impDx);
                const row = st.rows.find(r => Number(r.entry.id) === id);
                if (row) {
                    row.dxChoice = dx.value;
                    if (dx.value) st.selected.add(id); else st.selected.delete(id);
                }
                renderRevenueImportModal();
            }
        });

        try {
            const data = await loadRevenueImportCandidates(opts);
            if (!smcImportState) return; // closed while loading
            smcImportState.rows = data.rows;
            smcImportState.legacy = data.legacy;
            smcImportState.stats = data.stats;
            smcImportState.namesById = data.namesById;
            smcImportState.selected = new Set(data.rows.filter(importRowDefaultChecked).map(r => Number(r.entry.id)));
            smcImportState.loading = false;
            renderRevenueImportModal();
        } catch (error) {
            const body = overlay.querySelector('#smcImportBody');
            if (body) body.innerHTML = `<div class="p-4 rounded-lg bg-rose-50 border border-rose-200 text-rose-800">تعذر تحميل قيود الإيرادات: ${escapeHtml(error.response?.data?.message || error.message)}<div class="text-xs mt-1">تأكد من تشغيل decree_revenue_link_migration.sql (عمود decree_request_case_id).</div></div>`;
            if (smcImportState) smcImportState.loading = false;
        }
    }

    // Text list of everything this patient requested in the last SMC_DUP_LOOKBACK_DAYS
    // days (any plan, any status), shown under each row of the import dialog. Lets a
    // person check a flagged duplicate really is the same treatment plan — and, on a
    // row that was NOT flagged, confirm the patient has nothing recent. A line marked
    // "نفس الخطة" is the one that raised the flag; admin-letter lines can expand to the
    // letter's response text; the plan text (MDT) expands too so plans can be compared.
    function importHistoryHtml(st, row) {
        const eid = Number(row.entry.id);
        const isOpen = (k) => st.expanded.has(k);
        const toggle = (k, label) => `<button type="button" data-imp-action="toggle" data-key="${escapeHtml(k)}" class="text-indigo-700 underline">${label}</button>`;
        if (row.historyFailed) {
            return `<div class="mt-2 text-xs px-2 py-1 rounded bg-rose-50 border border-rose-200 text-rose-800">⚠ تعذر تحميل طلبات هذا المريض السابقة — لا يمكن التحقق من التكرار. لا تعتبر غياب التنبيه دليلاً على عدم وجود طلب سابق.</div>`;
        }
        if (!row.history.length) {
            return `<div class="mt-2 text-xs text-emerald-700">لا توجد أي طلبات قرارات لهذا المريض خلال آخر ${SMC_DUP_LOOKBACK_DAYS} يوم — لا يوجد تكرار.</div>`;
        }
        const tone = (c) => {
            if (c.ignored) return 'bg-slate-100 text-slate-500';
            if (c.status === 'FINAL_APPROVED') return 'bg-emerald-100 text-emerald-800';
            if (c.info.isAdminLetter) return 'bg-rose-100 text-rose-800';
            return 'bg-sky-100 text-sky-800';
        };
        const lines = row.history.map((c, i) => {
            const planKey = `${eid}-${c.id}-plan`, letterKey = `${eid}-${c.id}-letter`;
            const canLink = c.samePlan && !c.ignored && !smcRevenueLinks.has(Number(c.id));
            return `<div class="py-1 ${i ? 'border-t' : ''} ${c.ignored ? 'opacity-60' : ''}">
                <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span class="font-mono">#${c.id}</span>
                    <span class="text-slate-500">${c.createdAt ? escapeHtml(String(c.createdAt).slice(0, 10)) : '-'}</span>
                    ${c.samePlan ? '<span class="px-1.5 py-0.5 rounded bg-rose-600 text-white">نفس الخطة</span>' : '<span class="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">خطة مختلفة</span>'}
                    <span class="font-semibold text-slate-800">${escapeHtml(c.planName || 'خطة غير معروفة')}</span>
                    <span class="px-1.5 py-0.5 rounded ${tone(c)}">${escapeHtml(c.info.label)}</span>
                    ${c.info.requestNumber ? `<span class="text-slate-500">(رقم طلب SMC: ${escapeHtml(c.info.requestNumber)})</span>` : ''}
                    ${c.ignored ? '<span class="text-slate-500">(لا يُحتسب كتكرار)</span>' : ''}
                </div>
                <div class="flex flex-wrap items-center gap-x-3 gap-y-1 mt-1">
                    ${c.planMdt ? toggle(planKey, isOpen(planKey) ? 'إخفاء نص الخطة' : 'عرض نص الخطة') : ''}
                    ${c.info.isAdminLetter ? toggle(letterKey, isOpen(letterKey) ? 'إخفاء نص الخطاب الإداري' : 'عرض نص الخطاب الإداري') : ''}
                    ${canLink ? `<button type="button" data-imp-action="link" data-entry="${eid}" data-case="${Number(c.id)}" class="px-2 py-0.5 rounded border border-indigo-300 text-indigo-700 bg-white hover:bg-indigo-50" title="اعتبر الطلب القائم #${escapeHtml(c.id)} هو طلب هذا القيد (ربط فقط، بدون إنشاء طلب جديد)">ربط بالطلب #${escapeHtml(c.id)}</button>` : ''}
                </div>
                ${c.planMdt && isOpen(planKey) ? `<div class="mt-1 p-2 rounded bg-slate-50 border text-slate-700" style="white-space:pre-wrap;">${escapeHtml(c.planMdt)}</div>` : ''}
                ${c.info.isAdminLetter && isOpen(letterKey) ? `<div class="mt-1 p-2 rounded bg-rose-50 border border-rose-200 text-rose-900" style="white-space:pre-wrap;">${c.info.adminLetterText
                    ? escapeHtml(c.info.adminLetterText) + (c.info.adminLetterDate ? `<div class="text-slate-500 mt-1">تاريخ اللجنة: ${escapeHtml(c.info.adminLetterDate)}</div>` : '')
                    : 'لا يوجد نص خطاب محفوظ بعد لهذا الطلب — راجعه من وحدة متابعة حالة الطلبات.'}</div>` : ''}
            </div>`;
        }).join('');
        const sameCount = row.history.filter(c => c.samePlan && !c.ignored).length;
        return `<div class="mt-2 text-xs border rounded bg-white p-2">
            <div class="font-semibold text-slate-700 mb-1">طلبات المريض خلال آخر ${SMC_DUP_LOOKBACK_DAYS} يوم (${row.history.length})${sameCount ? ` · <span class="text-rose-700">${sameCount} بنفس الخطة</span>` : ''}</div>
            ${lines}
        </div>`;
    }

    function renderRevenueImportModal() {
        const overlay = document.getElementById(IMPORT_MODAL_ID);
        const st = smcImportState;
        if (!overlay || !st || st.loading) return;
        const body = overlay.querySelector('#smcImportBody');
        const footer = overlay.querySelector('#smcImportFooter');
        const scrollTop = body.scrollTop;

        const injectable = st.rows.filter(importRowCanInject).length;
        const blocked = st.rows.filter(r => r.blocked).length;
        const selectedCount = st.rows.filter(r => st.selected.has(Number(r.entry.id)) && importRowCanInject(r)).length;

        const notes = [];
        if (st.stats.processedSkipped) notes.push(`${st.stats.processedSkipped} طلب تمت معالجته في صفحة المتابعة (يُعامل كمُرسَل — لم يُدرج)`);
        if (st.stats.crossSkipped) notes.push(`${st.stats.crossSkipped} صف تتبع متقاطع مستبعد (ليس طلباً)`);
        if (st.stats.notEligibleFromSelection) notes.push(`${st.stats.notEligibleFromSelection} من المحدد غير مؤهل (له طلب بالفعل أو تمت معالجته)`);
        if (st.legacy.length) notes.push(`${st.legacy.length} قيد قديم بلا خطة معتمدة (اسم نصي فقط) — لا يمكن إنشاء طلب له تلقائياً`);

        const fmtDate = (v) => v ? escapeHtml(String(v).slice(0, 10)) : '-';
        const statusChips = (row) => {
            const chips = [];
            if (row.blocked) chips.push(`<span class="inline-block text-xs px-2 py-0.5 rounded bg-rose-100 text-rose-800">⛔ ${escapeHtml(row.blocked)}</span>`);
            if (row.dupBatch) chips.push(`<span class="inline-block text-xs px-2 py-0.5 rounded bg-amber-100 text-amber-800">مكرر داخل القائمة — نفس المريض والخطة (قيد #${escapeHtml(row.dupBatch)})</span>`);
            if (row.dupExisting.length) {
                chips.push(`<span class="inline-block text-xs px-2 py-0.5 rounded ${row.activeExisting ? 'bg-rose-100 text-rose-800' : 'bg-amber-100 text-amber-800'}">${row.activeExisting ? '⚠ يوجد طلب قائم' : 'طلب سابق منتهي'} لنفس المريض والخطة: ${row.dupExisting.map(c => `#${escapeHtml(c.id)} (${escapeHtml(c.info.label)})`).join('، ')}</span>`);
            }
            if (!row.blocked && !(row.plan?.mdt_treatment_plan_text || '').trim()) chips.push(`<span class="inline-block text-xs px-2 py-0.5 rounded bg-amber-100 text-amber-800">الخطة بلا نص MDT — سيظهر "يحتاج مراجعة" حتى يُستكمل</span>`);
            if (row.needsDx) chips.push(`<select data-imp-dx="${Number(row.entry.id)}" class="text-xs border rounded px-1 py-0.5"><option value="">اختر كود التشخيص (مطلوب)</option>${row.dxCodes.map((c, i) => `<option value="${escapeHtml(c)}" ${row.dxChoice === c ? 'selected' : ''}>${escapeHtml(c)}${row.dxNames[i] ? ' — ' + escapeHtml(row.dxNames[i]) : ''}</option>`).join('')}</select>`);
            return chips.join(' ');
        };

        const tableRows = st.rows.map(row => {
            const id = Number(row.entry.id);
            const canInject = importRowCanInject(row);
            const warn = row.dupBatch || row.dupExisting.length;
            return `<tr class="border-b ${row.blocked ? 'bg-slate-50 text-slate-400' : (warn ? 'bg-amber-50' : '')}">
                <td class="p-2 text-center"><input type="checkbox" class="smc-row-checkbox" data-imp-row="${id}" ${st.selected.has(id) && canInject ? 'checked' : ''} ${canInject && !st.running ? '' : 'disabled'}></td>
                <td class="p-2 whitespace-nowrap">${fmtDate(row.entry.revenue_date)}</td>
                <td class="p-2"><div class="font-semibold">${escapeHtml(row.patient?.name || `مريض #${row.entry.patient_id}`)}</div><div class="text-xs font-mono text-slate-500">${escapeHtml(row.patient?.national_id || '-')}</div></td>
                <td class="p-2 text-xs">${escapeHtml(row.plan?.cancer_type_group || '-')}</td>
                <td class="p-2"><div>${escapeHtml(row.plan?.reception_display_name || row.entry.decree_renewal_name || '-')}</div>${row.plan ? `<div class="text-xs text-slate-400">الفئة: ${escapeHtml(smcCategoryLabel(row.plan.default_request_category) || 'فارغ')} (${escapeHtml(smcCategoryValue(row.plan.default_request_category) || 'فارغ')}) · MDT: ${(row.plan.mdt_treatment_plan_text || '').trim() ? '✓' : '✗'} · التقرير: ${(row.plan.medical_report_treatment_plan_text || '').trim() ? '✓' : '✗'}</div>` : ''}</td>
                <td class="p-2" style="min-width:380px;">${statusChips(row) || '<span class="text-emerald-700 text-xs">جاهز للإدراج</span>'}
                    ${importHistoryHtml(st, row)}
                    <div class="mt-2"><button type="button" data-imp-action="clear-entry" data-entry="${id}" ${st.running ? 'disabled' : ''} class="text-xs px-2 py-1 rounded border border-emerald-300 text-emerald-800 bg-white hover:bg-emerald-50 disabled:opacity-40" title="اعتبار هذا القيد مُعالَجاً دون إنشاء طلب — لن يظهر في هذه القائمة مرة أخرى">✓ مكرر مؤكد / غير مطلوب — إزالة من القائمة</button></div></td>
            </tr>`;
        }).join('');

        const resultsHtml = st.results.length ? (() => {
            const by = (s) => st.results.filter(r => r.status === s);
            const created = by('created'), unlinked = by('created_unlinked'), dup = by('duplicate'), err = by('error');
            const label = (r) => `${escapeHtml(r.row.patient?.name || '')} — ${escapeHtml(r.row.plan?.reception_display_name || '')}`;
            return `<div class="mt-4 p-3 rounded-lg border ${err.length || unlinked.length ? 'bg-amber-50 border-amber-300' : 'bg-emerald-50 border-emerald-300'} text-sm">
                <div class="font-bold mb-1">نتيجة الإدراج: ${created.length} طلب أُنشئ بنجاح${dup.length ? ` · ${dup.length} رُفض لأنه مكرر (طلب مفتوح لنفس المريض والخطة)` : ''}${unlinked.length ? ` · ${unlinked.length} أُنشئ لكن تعذر ربطه بقيد الإيراد` : ''}${err.length ? ` · ${err.length} فشل` : ''}</div>
                ${created.length ? '<div class="text-emerald-800">الطلبات الجديدة ظهرت الآن في وحدة الإرسال (جاهز للتقديم) بعلامة "من الإيرادات".</div>' : ''}
                ${dup.map(r => `<div class="text-amber-800">• مكرر: ${label(r)} — الطلب القائم رقم #${escapeHtml(r.caseId)} ${smcRevenueLinks.has(Number(r.caseId)) ? '' : `<button type="button" data-imp-action="link" data-entry="${Number(r.row.entry.id)}" data-case="${Number(r.caseId)}" class="text-xs px-2 py-0.5 rounded border border-indigo-300 text-indigo-700 bg-white hover:bg-indigo-50">هذا هو طلب هذا القيد — ربط</button>`} <button type="button" data-imp-action="force-create" data-entry="${Number(r.row.entry.id)}" class="text-xs px-2 py-0.5 rounded border border-rose-300 text-rose-700 bg-white hover:bg-rose-50">إنشاء طلب جديد رغم التكرار</button></div>`).join('')}
                ${unlinked.map(r => `<div class="text-amber-800">• أُنشئ #${escapeHtml(r.caseId)} دون ربط: ${label(r)} — تأكد من تشغيل decree_revenue_link_migration.sql</div>`).join('')}
                ${err.map(r => `<div class="text-rose-800">• فشل: ${label(r)} — ${escapeHtml(r.message)}</div>`).join('')}
            </div>`;
        })() : '';

        const legacyHtml = st.legacy.length ? `<details class="mt-4 text-sm"><summary class="cursor-pointer text-slate-600">${st.legacy.length} قيد قديم بلا خطة معتمدة (لا يمكن إدراجه تلقائياً) — عرض</summary>
            <div class="mt-2 max-h-48 overflow-auto border rounded p-2 bg-slate-50 text-xs">${st.legacy.slice(0, 300).map(r => `<div>${fmtDate(r.revenue_date)} · ${escapeHtml(r.patients?.name || `مريض #${r.patient_id}`)} · ${escapeHtml(r.patients?.national_id || '-')} · ${escapeHtml(r.decree_renewal_name || 'بدون اسم')}</div>`).join('')}${st.legacy.length > 300 ? `<div>... و${st.legacy.length - 300} أخرى</div>` : ''}</div>
            <div class="mt-1 text-xs text-slate-500">هذه قيود أُدخلت قبل اعتماد اختيار (نوع السرطان + الخطة) في وحدة الإيرادات فلا تحمل خطة من الكتالوج. أنشئ طلبها من وحدة طلبات القرارات إذا لزم.</div></details>` : '';

        body.innerHTML = `
            <div class="p-3 rounded-lg bg-sky-50 border border-sky-200 text-sm text-sky-800 mb-3">
                هذه قيود من وحدة الإيرادات (نعم ← تجديد قرار) لا يوجد لها طلب قرار بعد، فلا تراها وحدة الإرسال. راجع القائمة ثم اضغط «إدراج المحدد» لإنشاء طلب حقيقي لكل قيد بنفس مسار وحدة طلبات القرارات — يظهر بعدها هنا بحالة «جاهز للتقديم» وعليه علامة «من الإيرادات»، ويُفحص تكراره مع بقية الطلبات قبل الإرسال.
                ${st.opts.entryIds && st.opts.entryIds.length ? `<div class="mt-1 text-xs">الاستيراد مقصور على ${st.opts.entryIds.length} قيد حددته من صفحة المتابعة.</div>` : ''}
            </div>
            <div class="text-sm text-slate-700 mb-2"><strong>${st.rows.length}</strong> قيد بخطة معتمدة · <span class="text-emerald-700"><strong>${injectable}</strong> قابل للإدراج</span>${blocked ? ` · <span class="text-rose-700"><strong>${blocked}</strong> لا يمكن إدراجه</span>` : ''}</div>
            ${notes.length ? `<div class="text-xs text-slate-500 mb-2">${notes.map(n => `• ${escapeHtml(n)}`).join('<br>')}</div>` : ''}
            ${st.rows.length ? `
            <div class="flex items-center gap-2 mb-2">
                <button type="button" data-imp-action="select-default" ${st.running ? 'disabled' : ''} class="px-3 py-1 rounded-lg text-xs bg-indigo-50 text-indigo-700 border border-indigo-200 hover:bg-indigo-100 disabled:opacity-40">تحديد القابل للإدراج بدون تكرار</button>
                <button type="button" data-imp-action="clear" ${st.running ? 'disabled' : ''} class="px-3 py-1 rounded-lg text-xs bg-slate-100 text-slate-600 hover:bg-slate-200 disabled:opacity-40">إلغاء التحديد</button>
            </div>
            <div class="overflow-x-auto"><table class="w-full text-sm border">
                <thead class="bg-slate-100"><tr><th class="p-2 w-8"></th><th class="p-2 text-right">تاريخ الإيراد</th><th class="p-2 text-right">المريض</th><th class="p-2 text-right">نوع السرطان</th><th class="p-2 text-right">الخطة</th><th class="p-2 text-right">الحالة / ملاحظات</th></tr></thead>
                <tbody>${tableRows}</tbody>
            </table></div>` : '<div class="text-center text-slate-400 py-8">لا توجد قيود إيرادات بخطة معتمدة تنتظر الإدراج.</div>'}
            ${resultsHtml}
            ${legacyHtml}`;
        body.scrollTop = scrollTop;

        footer.innerHTML = `
            <div id="smcImportProgress" class="text-sm text-slate-600">${st.running ? `جارٍ الإدراج ${st.progress} من ${st.total}...` : ''}</div>
            <div class="flex gap-2">
                <button type="button" data-imp-action="close" ${st.running ? 'disabled' : ''} class="px-4 py-2 rounded-lg bg-slate-100 text-slate-700 hover:bg-slate-200 disabled:opacity-40">إغلاق</button>
                <button type="button" data-imp-action="run" ${selectedCount && !st.running ? '' : 'disabled'} class="px-4 py-2 rounded-lg bg-indigo-600 text-white font-bold hover:bg-indigo-700 disabled:opacity-40 disabled:cursor-not-allowed"><i class="ri-download-2-line"></i> إدراج المحدد في وحدة الإرسال (${selectedCount})</button>
            </div>`;
    }

    // Links a revenue entry to an ALREADY existing request (no new request is
    // created and the request itself is not touched). For the case where the
    // request was created earlier — e.g. by revenue.js before the link column
    // existed — but never linked back, so re-creating it would just be refused
    // as a duplicate.
    async function linkRevenueEntryToCase(entryId, caseId) {
        const st = smcImportState;
        if (!st || st.running || !entryId || !caseId) return;
        if (smcRevenueLinks.has(Number(caseId))) { toast(`الطلب #${caseId} مرتبط بالفعل بقيد إيراد آخر`, 'error'); return; }
        if (!global.confirm(`سيتم اعتبار الطلب القائم #${caseId} هو طلب هذا القيد.\nهذا ربط فقط — لن يُنشأ طلب جديد ولن يتغير الطلب نفسه.\n\nتأكد أن الطلب #${caseId} أُنشئ فعلاً من الإيرادات لنفس المريض. متابعة؟`)) return;
        try {
            await axios.patch(`${SUPABASE_URL}/rest/v1/revenue_entries?id=eq.${entryId}`, { decree_request_case_id: caseId }, { headers: getHeaders() });
        } catch (error) {
            toast(`تعذر الربط: ${error.response?.data?.message || error.message}`, 'error');
            return;
        }
        const row = st.rows.find(r => Number(r.entry.id) === Number(entryId));
        smcRevenueLinks.set(Number(caseId), { entryId, revenueDate: row?.entry.revenue_date || null });
        st.rows = st.rows.filter(r => Number(r.entry.id) !== Number(entryId));
        st.selected.delete(Number(entryId));
        st.results = st.results.filter(r => !(r.status === 'duplicate' && Number(r.row.entry.id) === Number(entryId)));
        toast(`تم ربط القيد بالطلب #${caseId}`, 'success');
        renderRevenueImportModal();
        global.dispatchEvent(new CustomEvent('smc:revenue-import-done', { detail: { linked: 1 } }));
        refreshRevenueImportCount(true);
        if (initialized) await loadSmcSubmissionData();
    }

    // Takes a revenue entry OFF this list without creating a request — for when a
    // person has checked the row(s) under it and the treatment was already
    // requested, so it must not keep coming back every time the dialog opens.
    //
    // It sets decree_renewal_processed = true (+ _at), which is exactly what
    // "تحديد كمعالج" in the renewal patient tracker sets and what
    // loadRevenueImportCandidates() already skips ("تمت معالجته في صفحة المتابعة").
    // So: no new column/migration, the entry shows there as "تمت المعالجة" with the
    // time, and "إرجاع للمعلّق" over there puts it back on this list. The entry is
    // not linked to any case, so no request is badged "من الإيرادات" by mistake.
    async function clearRevenueEntryFromImport(entryId) {
        const st = smcImportState;
        if (!st || st.running || !entryId) return;
        const row = st.rows.find(r => Number(r.entry.id) === Number(entryId));
        if (!row) return;
        const sameIds = row.dupExisting.map(c => `#${c.id} (${c.info.label})`).join('، ');
        const msg = `سيتم اعتبار قيد الإيراد هذا مُعالَجاً دون إنشاء طلب قرار جديد:\n` +
            `${row.patient?.name || `مريض #${row.entry.patient_id}`} — ${row.plan?.reception_display_name || row.entry.decree_renewal_name || '-'} — ${String(row.entry.revenue_date || '').slice(0, 10)}\n\n` +
            (sameIds
                ? `الطلب القائم لنفس الخطة (خلال آخر ${SMC_DUP_LOOKBACK_DAYS} يوم): ${sameIds}\n\n`
                : `⚠ لم يُعثر على طلب لنفس الخطة خلال آخر ${SMC_DUP_LOOKBACK_DAYS} يوم — تأكد أنه غير مطلوب فعلاً.\n\n`) +
            `لن يظهر هذا القيد في هذه القائمة مرة أخرى.\nللتراجع: صفحة متابعة تجديد القرارات ← «إرجاع للمعلّق».\n\nمتابعة؟`;
        if (!global.confirm(msg)) return;
        try {
            await axios.patch(`${SUPABASE_URL}/rest/v1/revenue_entries?id=eq.${Number(entryId)}`,
                { decree_renewal_processed: true, decree_renewal_processed_at: new Date().toISOString() }, { headers: getHeaders() });
        } catch (error) {
            toast(`تعذرت الإزالة: ${error.response?.data?.message || error.message}`, 'error');
            return;
        }
        st.rows = st.rows.filter(r => Number(r.entry.id) !== Number(entryId));
        st.selected.delete(Number(entryId));
        st.stats.processedSkipped = (st.stats.processedSkipped || 0) + 1;
        importRecomputeBatchDuplicates(st.rows);
        toast('تمت إزالة القيد من القائمة', 'success');
        renderRevenueImportModal();
        global.dispatchEvent(new CustomEvent('smc:revenue-import-done', { detail: { cleared: 1 } }));
        refreshRevenueImportCount(true);
    }

    // One RPC call for one revenue row. Never throws.
    async function createCaseForRevenueRow(row, namesById, forceDuplicate = false) {
        const { entry, plan } = row;
        try {
            const { tumorType, customTumor } = smcDeriveTumor(plan.cancer_type_group);
            // Same 14-parameter body decree-request-entry.js / revenue.js send —
            // PostgREST matches the FULL parameter list, so none is added/dropped.
            const rpcBody = {
                p_patient_id: Number(entry.patient_id),
                p_treatment_plan_id: Number(plan.id),
                p_tumor_type: tumorType,
                p_tumor_type_custom: customTumor,
                p_diagnosis_code: plan.diagnosis_required ? (row.dxChoice || null) : null,
                p_notes: null,
                p_website_request_id: null,
                p_custom_plan_name: null,
                p_custom_website_plan_name: null,
                p_custom_website_protocol_code: null,
                p_custom_full_value: null,
                p_custom_cycle_category: null,
                p_needs_document_update: false,
                p_submitted_by: (entry.created_by && namesById[entry.created_by]) || smcCurrentUserName(),
                p_force_duplicate: !!forceDuplicate,
            };
            const res = await axios.post(`${SUPABASE_URL}/rest/v1/rpc/create_decree_request_case_v2`, rpcBody,
                { headers: { ...getHeaders(), Prefer: 'return=representation' } });
            const result = Array.isArray(res.data) ? res.data[0] : res.data;
            if (result?.duplicate) return { status: 'duplicate', caseId: result.case_id };
            const caseId = result?.case_id;
            if (!caseId) return { status: 'error', message: 'لم يتم إرجاع رقم الحالة من الخادم.' };
            try {
                await axios.patch(`${SUPABASE_URL}/rest/v1/revenue_entries?id=eq.${entry.id}`,
                    { decree_request_case_id: caseId }, { headers: getHeaders() });
            } catch (linkError) {
                console.error('[smc-submissions] import: case created but not linked to revenue entry', entry.id, linkError);
                return { status: 'created_unlinked', caseId };
            }
            return { status: 'created', caseId };
        } catch (error) {
            const raw = error.response?.data?.message || error.response?.data?.hint || error.message || 'تعذر إنشاء طلب القرار';
            return { status: 'error', message: SMC_CREATE_ERRORS[raw] || raw };
        }
    }

    // Lets a person explicitly override a flagged duplicate for one row from
    // the results list, using the same p_force_duplicate the RPC already
    // supports (decree-request-entry.js's screen has always had this path;
    // the batch import previously only offered "link", never "create anyway").
    async function forceCreateDuplicateForEntry(entryId) {
        const st = smcImportState;
        if (!st || st.running) return;
        const row = st.rows.find(r => Number(r.entry.id) === Number(entryId));
        if (!row) return;
        if (!global.confirm('سيتم إنشاء طلب قرار جديد لنفس المريض والخطة رغم وجود طلب سابق. تأكد أن هذا مقصود فعلاً. متابعة؟')) return;
        const outcome = await createCaseForRevenueRow(row, st.namesById, true);
        st.results = st.results.filter(r => !(r.status === 'duplicate' && Number(r.row.entry.id) === Number(entryId)));
        st.results.push({ row, ...outcome });
        if (outcome.status === 'created' || outcome.status === 'created_unlinked') {
            st.rows = st.rows.filter(r => Number(r.entry.id) !== Number(entryId));
            st.selected.delete(Number(entryId));
        }
        renderRevenueImportModal();
        if (outcome.status === 'created') {
            global.dispatchEvent(new CustomEvent('smc:revenue-import-done', { detail: { created: 1 } }));
            refreshRevenueImportCount(true);
            if (initialized) await loadSmcSubmissionData();
        }
    }

    async function runRevenueImport() {
        const st = smcImportState;
        if (!st || st.running) return;
        const targets = st.rows.filter(r => st.selected.has(Number(r.entry.id)) && importRowCanInject(r));
        if (!targets.length) { toast('لم يتم تحديد أي قيد قابل للإدراج', 'error'); return; }
        const withWarn = targets.filter(r => r.dupBatch || r.dupExisting.length).length;
        if (!global.confirm(
            `سيتم إنشاء ${targets.length} طلب قرار فعلي في النظام (يظهر في وحدة الإرسال بحالة «جاهز للتقديم»).\n` +
            (withWarn ? `\n⚠ ${withWarn} منها لنفس المريض والخطة لطلب آخر — ستُعلَّم «تكرار محتمل» ويجب مراجعتها قبل الإرسال.\n` : '') +
            `\nلن يُرسل شيء إلى موقع المجالس الطبية الآن — الإرسال خطوة منفصلة بعد مراجعتك.\n\nهل تريد المتابعة؟`)) return;

        st.running = true; st.progress = 0; st.total = targets.length; st.results = [];
        renderRevenueImportModal();
        for (const row of targets) {
            const outcome = await createCaseForRevenueRow(row, st.namesById);
            st.results.push({ row, ...outcome });
            st.progress += 1;
            const el = document.getElementById('smcImportProgress');
            if (el) el.textContent = `جارٍ الإدراج ${st.progress} من ${st.total}...`;
        }
        st.running = false;
        // Rows that became requests leave the list; the rest stay for another try.
        const doneIds = new Set(st.results.filter(r => r.status === 'created' || r.status === 'created_unlinked').map(r => Number(r.row.entry.id)));
        st.rows = st.rows.filter(r => !doneIds.has(Number(r.entry.id)));
        st.selected = new Set([...st.selected].filter(id => !doneIds.has(id)));
        renderRevenueImportModal();

        const created = st.results.filter(r => r.status === 'created').length;
        toast(`تم إنشاء ${created} طلب قرار من ${targets.length}`, created === targets.length ? 'success' : 'info');
        global.dispatchEvent(new CustomEvent('smc:revenue-import-done', { detail: { created } }));
        refreshRevenueImportCount(true);
        if (initialized) {
            if (created) { smcSource = 'revenue'; smcSelectedIds.clear(); }   // jump to where the new requests are
            await loadSmcSubmissionData();
        }
    }

    // ═══════════════════════════════════════════════════════════════════════
    // Notification center (bell) — run notices for prepare / finalize
    // ═══════════════════════════════════════════════════════════════════════
    // Rows come from decree_notifications (written by the edge function and the
    // workflows — see decree_notifications.sql). Rows older than 24h are
    // deleted server-side (hourly) and ignored here regardless.
    //
    // ONE small RPC (decree_feed) does all the polling: every 60s while nothing
    // is running, every 15s while a session/finalize is active or just started,
    // nothing at all while the tab is hidden. Realtime is deliberately not used.
    const NOTIF_TOAST_TYPE = { success: 'success', info: 'info', warning: 'partial', error: 'error' };
    const NOTIF_COLORS = {
        success: ['#ecfdf5', '#10b981', '#065f46'], info: ['#eff6ff', '#3b82f6', '#1e3a8a'],
        warning: ['#fffbeb', '#f59e0b', '#78350f'], error: ['#fef2f2', '#ef4444', '#7f1d1d']
    };
    const notifState = {
        items: [], prepareActive: 0, prepareWaiting: 0, finalizeActive: 0,
        lastToastId: null, timer: null, fastUntil: 0, open: false, mounted: false
    };

    function notifAgo(iso) {
        const sec = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
        if (sec < 45) return 'الآن';
        if (sec < 3600) return `منذ ${Math.round(sec / 60)} دقيقة`;
        return `منذ ${Math.round(sec / 3600)} ساعة`;
    }

    function renderNotifications() {
        const root = document.getElementById('decreeNotifRoot');
        if (!root) return;
        const unread = notifState.items.filter(n => !n.read_at).length;
        const badge = root.querySelector('#decreeNotifBadge');
        badge.textContent = unread > 9 ? '9+' : String(unread);
        badge.style.display = unread ? 'flex' : 'none';

        const running = [];
        if (notifState.prepareActive > 0) running.push(`جلسة إرسال قيد التنفيذ${notifState.prepareWaiting > 0 ? ' · وجلسة في الانتظار' : ''}`);
        if (notifState.finalizeActive > 0) running.push(`${notifState.finalizeActive} عملية توقيع وتقديم جارية`);
        const strip = root.querySelector('#decreeNotifRunning');
        strip.innerHTML = running.length
            ? running.map(t => `<div><i class="ri-loader-4-line"></i> ${escapeHtml(t)}</div>`).join('')
            : '<span style="color:#64748b">لا توجد عمليات جارية الآن</span>';

        const list = root.querySelector('#decreeNotifList');
        list.innerHTML = notifState.items.length ? notifState.items.map(n => {
            const [bg, bar, fg] = NOTIF_COLORS[n.level] || NOTIF_COLORS.info;
            return `<div data-notif-id="${Number(n.id)}" style="cursor:pointer;background:${bg};border-right:4px solid ${bar};color:${fg};padding:8px 10px;margin-bottom:6px;border-radius:8px;${n.read_at ? 'opacity:.6;' : ''}">
                <div style="display:flex;justify-content:space-between;gap:8px;font-weight:700;font-size:13px;"><span>${escapeHtml(n.title)}</span>${n.read_at ? '' : '<span style="width:8px;height:8px;border-radius:50%;background:' + bar + ';flex:none;margin-top:4px"></span>'}</div>
                ${n.body ? `<div style="font-size:12px;margin-top:3px;line-height:1.5">${escapeHtml(n.body)}</div>` : ''}
                <div style="font-size:11px;opacity:.7;margin-top:4px">${notifAgo(n.created_at)}</div>
            </div>`;
        }).join('') : '<div style="text-align:center;color:#94a3b8;font-size:13px;padding:24px 0">لا توجد إشعارات</div>';
    }

    function applyNotifFeed(feed) {
        const wasBusy = notifState.prepareActive > 0 || notifState.finalizeActive > 0;
        notifState.prepareActive = Number(feed.prepare_active || 0);
        notifState.prepareWaiting = Number(feed.prepare_waiting || 0);
        notifState.finalizeActive = Number(feed.finalize_active || 0);
        notifState.items = Array.isArray(feed.notifications) ? feed.notifications : [];
        // a send / sign session just ENDED: every case it touched now has a new last attempt (and maybe a new error), so the list is re-read
        // once - before, it was re-read a single time 20 s after pressing send, i.e. long before the session finished, and the rows kept
        // showing the previous attempt's error under the previous tab until someone pressed «تحديث القائمة».
        if (wasBusy && !(notifState.prepareActive > 0 || notifState.finalizeActive > 0) && !document.hidden && getSection()?.querySelector('#smcResults')) {
            setTimeout(() => { try { loadSmcSubmissionData(); } catch (_) { /* */ } }, 4000);
        }

        const maxId = notifState.items.reduce((m, n) => Math.max(m, Number(n.id)), 0);
        if (notifState.lastToastId === null) {
            notifState.lastToastId = maxId;            // first load: old items only light the badge, no toast flood
        } else {
            notifState.items.filter(n => Number(n.id) > notifState.lastToastId && !n.read_at)
                .sort((a, b) => a.id - b.id)
                .forEach(n => toast(`${n.title}${n.body ? ' — ' + n.body : ''}`, NOTIF_TOAST_TYPE[n.level] || 'info'));
            notifState.lastToastId = Math.max(notifState.lastToastId, maxId);
        }
        renderNotifications();
    }

    function scheduleNotifPoll() {
        clearTimeout(notifState.timer);
        const fast = notifState.prepareActive > 0 || notifState.finalizeActive > 0 || Date.now() < notifState.fastUntil;
        notifState.timer = setTimeout(pollNotifications, fast ? 30000 : 120000);   // LOAD FIX: was 15 s / 60 s
    }

    async function pollNotifications() {
        clearTimeout(notifState.timer);
        if (!document.hidden) {
            try {
                const res = await axios.post(`${SUPABASE_URL}/rest/v1/rpc/decree_feed`, {}, { headers: getHeaders() });
                applyNotifFeed(res.data || {});
            } catch (e) {
                console.warn('[smc-submissions] notification poll failed', e?.response?.status || e?.message);
            }
        }
        scheduleNotifPoll();
    }

    // Call after dispatching something: polls now and keeps the fast cadence for 2 minutes.
    global.decreeNotificationsRefresh = function (fastMs = 120000) {
        notifState.fastUntil = Date.now() + fastMs;
        pollNotifications();
    };

    async function notifMarkRead(ids) {
        ids = ids.filter(Boolean);
        if (!ids.length) return;
        const now = new Date().toISOString();
        notifState.items.forEach(n => { if (ids.includes(Number(n.id))) n.read_at = now; });
        renderNotifications();
        try {
            await axios.patch(`${SUPABASE_URL}/rest/v1/decree_notifications?id=in.(${ids.join(',')})`,
                { read_at: now }, { headers: getHeaders() });
        } catch (e) { console.warn('[smc-submissions] mark-read failed', e?.message); }
    }

    async function notifClearAll() {
        const ids = notifState.items.map(n => Number(n.id));
        if (!ids.length) return;
        notifState.items = [];
        renderNotifications();
        try {
            await axios.delete(`${SUPABASE_URL}/rest/v1/decree_notifications?id=in.(${ids.join(',')})`, { headers: getHeaders() });
        } catch (e) { console.warn('[smc-submissions] clear failed', e?.message); }
    }

    function mountNotificationBell() {
        if (notifState.mounted || document.getElementById('decreeNotifRoot')) return;
        notifState.mounted = true;
        const root = document.createElement('div');
        root.id = 'decreeNotifRoot';
        root.setAttribute('dir', 'rtl');
        root.style.cssText = 'position:fixed;top:12px;left:14px;z-index:9998;font-family:inherit;';
        root.innerHTML = `
            <button type="button" id="decreeNotifBtn" title="مركز الإشعارات" style="position:relative;width:42px;height:42px;border-radius:50%;background:#fff;border:1px solid #cbd5e1;box-shadow:0 2px 8px rgba(0,0,0,.15);font-size:20px;cursor:pointer;">
                <i class="ri-notification-3-line"></i>
                <span id="decreeNotifBadge" style="display:none;position:absolute;top:-4px;right:-4px;min-width:18px;height:18px;padding:0 4px;border-radius:9px;background:#ef4444;color:#fff;font-size:11px;font-weight:700;align-items:center;justify-content:center;">0</span>
            </button>
            <div id="decreeNotifPanel" style="display:none;position:absolute;top:50px;left:0;width:340px;max-width:92vw;max-height:70vh;overflow:auto;background:#fff;border:1px solid #cbd5e1;border-radius:12px;box-shadow:0 8px 24px rgba(0,0,0,.2);padding:10px;">
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
                    <strong style="font-size:14px;">الإشعارات</strong>
                    <span>
                        <button type="button" id="decreeNotifReadAll" style="font-size:12px;color:#2563eb;margin-left:10px;">تعليم الكل كمقروء</button>
                        <button type="button" id="decreeNotifClear" style="font-size:12px;color:#dc2626;">مسح الكل</button>
                    </span>
                </div>
                <div id="decreeNotifRunning" style="font-size:12px;background:#f1f5f9;border-radius:8px;padding:6px 10px;margin-bottom:8px;"></div>
                <div id="decreeNotifList"></div>
                <div style="font-size:11px;color:#94a3b8;text-align:center;margin-top:6px;">تُحذف الإشعارات تلقائياً بعد 24 ساعة</div>
            </div>`;
        document.body.appendChild(root);

        const panel = root.querySelector('#decreeNotifPanel');
        root.querySelector('#decreeNotifBtn').addEventListener('click', (e) => {
            e.stopPropagation();
            notifState.open = !notifState.open;
            panel.style.display = notifState.open ? 'block' : 'none';
            if (notifState.open) pollNotifications();
        });
        document.addEventListener('click', (e) => {
            if (notifState.open && !root.contains(e.target)) { notifState.open = false; panel.style.display = 'none'; }
        });
        root.querySelector('#decreeNotifReadAll').addEventListener('click', () =>
            notifMarkRead(notifState.items.filter(n => !n.read_at).map(n => Number(n.id))));
        root.querySelector('#decreeNotifClear').addEventListener('click', notifClearAll);
        root.querySelector('#decreeNotifList').addEventListener('click', (e) => {
            const row = e.target.closest('[data-notif-id]');
            if (row) notifMarkRead([Number(row.dataset.notifId)]);
        });
        document.addEventListener('visibilitychange', () => { if (!document.hidden) pollNotifications(); });
        renderNotifications();
    }

    // Admin-only, like the rest of this module. The role may not have resolved yet at load time, so retry a few times.
    async function bootNotifications(attempt = 0) {
        const role = await getRoleName();
        if (ALLOWED_ROLES.includes(role)) { mountNotificationBell(); pollNotifications(); }
        else if (attempt < 10) setTimeout(() => bootNotifications(attempt + 1), 3000);
    }
    setTimeout(bootNotifications, 2000);

    // ─── entry point (called by loader.js on navigation to this tab) ──────
    global.loadSmcSubmissions = async function loadSmcSubmissions() {
        const section = ensureSection();
        if (!section) {
            console.warn('[smc-submissions] could not find/create a container for #smcSubmissionsSection.');
            return;
        }
        section.classList.remove('hidden');

        // BUGFIX (sort/filter bar "disappears after a second"): the role
        // check used to re-run and rebuild section.innerHTML on EVERY call
        // to loadSmcSubmissions(), not just the first. Since this function
        // re-fires on every navigation back to this tab, a second call's
        // getRoleName() can resolve a beat behind the first — any
        // transient/racy read (a network round trip inside
        // global.getSharedRole() that hasn't settled yet) then wipes the
        // ALREADY-RENDERED shell (filter bar, sort dropdown, results — all
        // of it, since it's one section.innerHTML write) and replaces it
        // with the "admins only" block. That's exactly the "options show
        // for a second then vanish" symptom. Fix: gate the role check
        // behind `initialized` too, so access is verified exactly once per
        // page session — after that, this module owns the shell for good
        // (per the renderShell comment) and every later call only unhides
        // it and refreshes #smcResults.
        if (!initialized) {
            const role = await getRoleName();
            if (!ALLOWED_ROLES.includes(role)) {
                section.innerHTML = `
                    <div class="p-6 rounded-xl border-2 border-rose-300 bg-rose-50 text-rose-800">
                        <i class="ri-shield-cross-line text-lg"></i>
                        هذه الصفحة متاحة للمشرفين (admin) فقط.
                    </div>`;
                // Deliberately NOT setting initialized = true here — a
                // role check that failed because getSharedRole() hadn't
                // resolved yet should get a real retry on the next
                // navigation, not be stuck showing this screen forever.
                return;
            }
            renderShell(section);
            initialized = true;
        }
        await loadSmcSubmissionData();
    };

    // Lets other modules (the decree-renewal tracker) open the import review for
    // specific revenue entries: window.smcOpenRevenueImport({ entryIds: [..] }).
    global.smcOpenRevenueImport = openRevenueImport;

    console.log('✅ SMC submissions module loaded');
})(window);