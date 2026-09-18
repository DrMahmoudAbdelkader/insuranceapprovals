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
        let offset = 0;
        let rows = [];
        for (;;) {
            const response = await axios.get(url, {
                headers: {
                    ...getHeaders(),
                    'Range-Unit': 'items',
                    Range: `${offset}-${offset + chunkSize - 1}`,
                },
            });
            const page = response.data || [];
            rows = rows.concat(page);
            const contentRange = response.headers?.['content-range']; // "start-end/total"
            const total = contentRange && contentRange.includes('/') ? Number(contentRange.split('/')[1]) : null;
            if (page.length < chunkSize) break; // last page
            if (total && rows.length >= total) break;
            offset += chunkSize;
            if (offset > 50000) break; // sanity guard against a runaway loop
        }
        return rows;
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
    const SMC_ERROR_TABS = [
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

    function getSmcTabMeta() {
        return [
            { key: 'ready', label: 'جاهز للإرسال (بلا خطأ سابق)', icon: 'ri-checkbox-circle-line' },
            ...SMC_ERROR_TABS.map(t => ({ key: t.key, label: t.label, icon: t.icon })),
            SMC_OTHER_ERRORS_TAB,
        ];
    }

    // ─── state ──────────────────────────────────────────────────────────
    let smcCaseRows = [];
    let smcRequirementsByCase = new Map();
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
    let smcReviewRows = [];
    // Groups of smcReviewRows keyed by patient identifier (nationalId or
    // patientName) — built once in loadSmcSubmissionData() and used by
    // renderSmcReviewQueue() to show all of a patient's pending entries
    // together under one review card, so the operator sees "Patient X has
    // 3 entries waiting" rather than 3 separate cards for the same PDF.
    // Task 5: this is the frontend complement to the backend dedup in
    // decree_submission_prepare.py's pending_review_by_patient dict.
    let smcReviewGroupsByPatient = new Map();
    let smcFinalizing = false;

    // Filters only take effect once the user presses the "بحث" (Search)
    // button — matches the requested workflow (pick a date range / rule,
    // then hit Search) instead of filtering live on every keystroke.
    // Sort-by is intentionally NOT part of this object: it stays live,
    // reading straight from the <select> in getFilteredSmcCaseRows(), same
    // as before.
    let smcAppliedFilters = { idQuery: '', planQuery: '', dateFrom: '', dateTo: '', statusFilter: 'all' };

    // Case ids the user has explicitly ticked to send as a batch. Cleared
    // whenever a new search is applied or the data is reloaded, since a
    // selection only ever makes sense against the filtered result it was
    // made from.
    let smcSelectedIds = new Set();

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
                <div id="smcTabBar" class="smc-tab-bar"></div>
                <div class="flex items-center justify-between flex-wrap gap-3 mb-3">
                    <div id="smcSummary" class="dre-muted"></div>
                    <div class="flex gap-2">
                        <button id="smcRefreshBtn" class="px-3 py-2 rounded-lg bg-slate-100 text-slate-600 hover:bg-slate-200"><i class="ri-refresh-line"></i> تحديث القائمة</button>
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
                    <div class="smc-filter-field"><label for="smcSortBy">ترتيب حسب</label>
                        <select id="smcSortBy">
                            <option value="date_desc">الأحدث أولاً</option>
                            <option value="date_asc">الأقدم أولاً</option>
                            <option value="patient_name">اسم المريض (أ-ي)</option>
                            <option value="plan_name">اسم الخطة (أ-ي)</option>
                            <option value="status">الحالة (يحتاج مراجعة أولاً)</option>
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
        section.querySelector('#smcRefreshBtn').addEventListener('click', loadSmcSubmissionData);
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
        smcAppliedFilters = { idQuery: '', planQuery: '', dateFrom: '', dateTo: '', statusFilter: 'all' };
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
    function getRowsForTab(tabKey) {
        if (tabKey === 'ready') return smcCaseRows.filter(r => !r.errorTab);
        return smcCaseRows.filter(r => r.errorTab === tabKey);
    }

    function getFilteredSmcCaseRows() {
        const section = getSection();
        const { idQuery: idQueryRaw, planQuery: planQueryRaw, dateFrom, dateTo, statusFilter } = smcAppliedFilters;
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
            'الخطة العلاجية': r.planName || '',
            'نص الخطة': r.planText || '',
            'تاريخ الإنشاء': r.created_at || '',
            'جاهز للإرسال؟': r.ready ? 'جاهز' : 'يحتاج مراجعة',
            'أسباب عدم الجاهزية': (r.issues || []).join(' | '),
            'متطلبات مفتوحة': (r.openRequirements || []).join(' | '),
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
            const catalogUrl = `${SUPABASE_URL}/rest/v1/decree_treatment_plans?select=id,reception_display_name,mdt_treatment_plan_text,website_submission_treatment_plan,website_protocol_code&is_active=eq.true`;
            const catalogPromise = needsCatalog
                ? fetchAllRows(catalogUrl).then(data => ({ data }))
                : Promise.resolve(null);
            const [patientsRes, officialRes, customRes, catalogRes] = await Promise.all([
                patientIdsToFetch.length ? axios.get(`${SUPABASE_URL}/rest/v1/patients?select=id,name,national_id,patient_file_number&id=in.(${patientIdsToFetch.join(',')})`, { headers: getHeaders() }) : Promise.resolve({ data: [] }),
                officialPlanIds.length ? axios.get(`${SUPABASE_URL}/rest/v1/decree_treatment_plans?select=id,reception_display_name,mdt_treatment_plan_text,website_submission_treatment_plan,website_protocol_code&id=in.(${officialPlanIds.join(',')})`, { headers: getHeaders() }) : Promise.resolve({ data: [] }),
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
            }
            const patientById = Object.fromEntries((patientsRes.data || []).map(p => [p.id, p]));
            const officialPlanById = Object.fromEntries((officialRes.data || []).map(p => [p.id, p]));
            const customPlanById = Object.fromEntries((customRes.data || []).map(p => [p.id, p]));
            const newRows = found.map(c => buildSmcCaseRow(c, patientById[c.patient_id], resolvePlanForCase(c, officialPlanById, customPlanById)));
            smcCaseRows = [...smcCaseRows, ...newRows];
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
        if (action === 'smc-send-one') {
            const btn = event.target.closest('[data-case-id]');
            submitToSmc([Number(btn?.dataset.caseId)]);
        }
        if (action === 'smc-review-one') {
            const btn = event.target.closest('[data-case-id]');
            openReviewModal(Number(btn?.dataset.caseId), { autoFinalize: false });
        }
        if (action === 'smc-master-review') {
            reviewAllPendingDocuments();
        }
        if (action === 'smc-finalize-approved-one') {
            const btn = event.target.closest('[data-case-id]');
            finalizeApprovedCases([Number(btn?.dataset.caseId)]);
        }
        if (action === 'smc-finalize-approved-all') {
            finalizeApprovedCases(smcReviewRows.filter(r => r.kind === 'approved_pending_finalize').map(r => Number(r.caseId)));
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
            issues.push(`نوع الورم "${escapeHtml(c.tumor_type_custom || 'غير محدد')}" غير معروف بالكامل ولم يُربط بعد بنوع ورم حقيقي يستخدمه السكربت — يحتاج أحد المسؤولين لربطه من إعدادات أنواع الأورام قبل أن يمكن إرساله.`);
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
            issues,
            openRequirements,
            // Which tab this row belongs in — null means "no prior error",
            // i.e. it stays in the plain ready-to-submit tab. See
            // classifySmcErrorTab() / SMC_ERROR_TABS above.
            errorTab: classifySmcErrorTab(openRequirements),
            ready: issues.length === 0,
        };
    }

    async function loadSmcSubmissionData() {
        const root = getSection()?.querySelector('#smcResults');
        if (root) root.innerHTML = '<div class="text-center text-slate-400 py-10">جارٍ التحميل...</div>';
        clearSmcMessage();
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
                axios.get(`${SUPABASE_URL}/rest/v1/decree_request_requirements?select=case_id,requirement_text,created_at&status=eq.OPEN&order=created_at.desc`, { headers: getHeaders() }),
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
                axios.get(`${SUPABASE_URL}/rest/v1/decree_request_attempts?select=id,case_id,document_review_status,pipeline_state&document_review_status=in.(pending_review,awaiting_linked_review,approved)&order=created_at.desc`, { headers: getHeaders() }),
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
                smcSelectedIds.clear();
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
            const catalogUrl = `${SUPABASE_URL}/rest/v1/decree_treatment_plans?select=id,reception_display_name,mdt_treatment_plan_text,website_submission_treatment_plan,website_protocol_code&is_active=eq.true`;
            const catalogPromise = fetchAllRows(catalogUrl).then(data => ({ data }));
            const [patientsRes, officialRes, customRes, catalogRes] = await Promise.all([
                patientIds.length ? axios.get(`${SUPABASE_URL}/rest/v1/patients?select=id,name,national_id,patient_file_number&id=in.(${patientIds.join(',')})`, { headers: getHeaders() }) : Promise.resolve({ data: [] }),
                officialPlanIds.length ? axios.get(`${SUPABASE_URL}/rest/v1/decree_treatment_plans?select=id,reception_display_name,mdt_treatment_plan_text,website_submission_treatment_plan&id=in.(${officialPlanIds.join(',')})`, { headers: getHeaders() }) : Promise.resolve({ data: [] }),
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
                    return c && c.case_status !== 'SUBMITTED';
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
                        reviewUrl: pipelineState.review_url || null,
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
            smcCaseRows = rawCases.map(c => buildSmcCaseRow(c, patientById[c.patient_id], resolvePlanForCase(c, officialPlanById, customPlanById)));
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
        if (!smcReviewRows.length) { wrap.classList.add('hidden'); root.innerHTML = ''; return; }
        wrap.classList.remove('hidden');

        const primaryCount = smcReviewRows.filter(r => r.kind === 'primary').length;
        const approvedRows = smcReviewRows.filter(r => r.kind === 'approved_pending_finalize');

        // Master-key bar: one button walks through every 'primary' row in
        // a single dialog (label + approve each, back to back, no
        // closing/reopening in between); once approved cases pile up
        // (from that flow OR from reviewing them individually earlier),
        // a second button sends all of them to finalize in one go.
        const controlsHtml = `
            <div class="flex items-center gap-2 flex-wrap mb-2">
                ${primaryCount > 0 ? `
                    <button data-action="smc-master-review" class="px-3 py-1.5 rounded-lg text-sm bg-indigo-700 text-white hover:bg-indigo-800 font-semibold">
                        <i class="ri-key-2-line"></i> مراجعة وترخيص الكل (${primaryCount})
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
                action = `<button data-action="smc-review-one" data-case-id="${Number(r.caseId)}" class="px-3 py-1.5 rounded-lg text-sm bg-indigo-600 text-white hover:bg-indigo-700">
                               <i class="ri-file-search-line"></i> مراجعة المستند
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
                    <div class="text-xs text-slate-400 mt-0.5">${escapeHtml(TUMOR_TYPE_LABELS.get(r.tumorType) || r.tumorType || '')}${r.preRequestId ? ` · طلب MDT رقم ${escapeHtml(r.preRequestId)}` : ''}</div>
                    ${r.openRequirements && r.openRequirements.length ? `<div class="mt-2 space-y-1">${r.openRequirements.map(t => `<div class="text-xs text-rose-800 bg-rose-100 rounded px-2 py-1"><i class="ri-close-circle-line"></i> محاولة سابقة فشلت: ${escapeHtml(t)}</div>`).join('')}</div>` : ''}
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
            'مرتبط بطلب رقم': r.linkedPrimaryCaseId ?? '',
            'نوع الورم': TUMOR_TYPE_LABELS.get(r.tumorType) || r.tumorType || '',
            'محاولات سابقة فشلت': (r.openRequirements || []).join(' | '),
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
                onApproved: () => {
                    closeReviewModal();
                    finish({ approved: true, caseId: row.caseId });
                    if (autoFinalize) finalizeAfterApproval(row.caseId);
                    else loadSmcSubmissionData();
                },
            });
        });
    }

    async function reviewAllPendingDocuments() {
        const rows = smcReviewRows.filter(r => r.kind === 'primary' && r.reviewUrl);
        if (!rows.length || smcFinalizing) return;
        if (!global.confirm(`سيتم فتح ${rows.length} ملفاً للمراجعة بالتتابع. بعد اعتماد كل ملف سيُرفع إلى التخزين السحابي، ولن يبدأ التوقيع والتقديم إلا بعد اختيارك زر الإرسال لاحقاً. هل تريد المتابعة؟`)) return;
        for (const row of rows) {
            const result = await openReviewModal(row.caseId, { autoFinalize: false });
            if (!result.approved) break;
            // Give the approval PATCH/upload a moment to settle before the
            // next dialog; the next patient still uses its own shared PDF.
            await new Promise(resolve => setTimeout(resolve, 150));
        }
        await loadSmcSubmissionData();
        toast('انتهت مراجعة الملفات المتاحة. اختر الإرسال الفردي أو إرسال الموافق عليها كلها.', 'success');
    }

    async function finalizeApprovedCases(caseIds) {
        const ids = [...new Set((caseIds || []).map(Number).filter(Number.isFinite))];
        if (!ids.length || smcFinalizing) return;
        if (!global.confirm(`سيبدأ الآن التوقيع والتقديم لعدد ${ids.length} من الطلبات التي تمت الموافقة على مستنداتها. هل تريد المتابعة؟`)) return;
        smcFinalizing = true;
        let succeeded = 0;
        let failed = 0;
        try {
            for (const caseId of ids) {
                try {
                    await axios.post(`${SUPABASE_URL}/functions/v1/submit-decree-requests`,
                        { phase: 'finalize', case_ids: [caseId] }, { headers: getHeaders() });
                    succeeded += 1;
                } catch (error) {
                    failed += 1;
                    console.warn('[smc-submissions] finalize failed', caseId, error);
                }
            }
            showSmcMessage(`تم بدء التوقيع والتقديم لـ ${succeeded} طلب${failed ? `، وفشل بدء ${failed} طلب — يمكنك إعادة المحاولة منفرداً` : ''}.`, failed ? 'partial' : 'success');
            toast(failed ? `اكتمل ${succeeded} واحتاج ${failed} إلى إعادة المحاولة` : 'تم بدء كل طلبات التوقيع والتقديم', failed ? 'partial' : 'success');
        } finally {
            smcFinalizing = false;
            setTimeout(loadSmcSubmissionData, 8000);
            setTimeout(loadSmcSubmissionData, 30000);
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

    function renderSmcSubmissionPanel() {
        renderSmcReviewQueue();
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
        const readyCount = smcCaseRows.filter(r => r.ready).length;
        const blockedCount = smcCaseRows.length - readyCount;
        const errorRowCount = smcCaseRows.filter(r => r.errorTab).length;
        if (summaryEl) {
            summaryEl.textContent = smcCaseRows.length
                ? `${smcCaseRows.length} طلب بحالة "جاهز للتقديم" · ${readyCount} جاهز فعلياً للإرسال${blockedCount ? ` · ${blockedCount} يحتاج مراجعة قبل الإرسال` : ''}${errorRowCount ? ` · ${errorRowCount} تم نقلها إلى تبويبات الأخطاء بعد محاولة سابقة` : ''}`
                : 'لا توجد طلبات بحالة "جاهز للتقديم" حالياً.';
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
        const filtersActive = Boolean(smcAppliedFilters.idQuery || smcAppliedFilters.planQuery || smcAppliedFilters.dateFrom || smcAppliedFilters.dateTo || smcAppliedFilters.statusFilter !== 'all');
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
            <div class="dre-card p-4 mb-2 flex items-start justify-between gap-3 flex-wrap ${r.ready ? '' : 'border-amber-300'}" style="${r.ready ? '' : 'background:#fffbeb;'}">
                <div class="flex items-start gap-3 flex-1 min-w-[240px]">
                    ${r.ready
                        ? `<input type="checkbox" class="smc-row-checkbox mt-1" data-action="smc-select-row" data-case-id="${Number(r.id)}" ${smcSelectedIds.has(Number(r.id)) ? 'checked' : ''}>`
                        : `<span class="mt-1 w-[1.05rem]"></span>`}
                    <div class="flex-1">
                        <div class="font-bold text-slate-800 flex items-center flex-wrap gap-2">
                            <span>${escapeHtml(r.patientName)}${r.patientFileNumber ? ` <span class="dre-muted font-normal">· ملف ${escapeHtml(r.patientFileNumber)}</span>` : ''}</span>
                            ${r.nationalId ? `<button type="button" data-action="smc-copy-national-id" data-value="${escapeHtml(r.nationalId)}" title="نسخ الرقم القومي" class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-mono font-semibold bg-slate-100 text-slate-700 hover:bg-slate-200 border border-slate-200"><i class="ri-file-copy-line"></i> ${escapeHtml(r.nationalId)}</button>` : ''}
                        </div>
                        <div class="text-sm text-slate-600 mt-0.5">${escapeHtml(r.planName)}</div>
                        <div class="text-xs text-slate-400 mt-0.5">${escapeHtml(TUMOR_TYPE_LABELS.get(r.tumor_type) || r.tumor_type || 'بلا نوع ورم محدد')}</div>
                        ${r.issues.length ? `<div class="mt-2 space-y-1">${r.issues.map(i => `<div class="text-xs text-amber-800 bg-amber-100 rounded px-2 py-1"><i class="ri-error-warning-line"></i> ${escapeHtml(i)}</div>`).join('')}</div>` : ''}
                        ${r.openRequirements.length ? `<div class="mt-2 space-y-1">${r.openRequirements.map(t => `<div class="text-xs text-rose-800 bg-rose-100 rounded px-2 py-1"><i class="ri-close-circle-line"></i> محاولة سابقة فشلت: ${escapeHtml(t)}</div>`).join('')}</div>` : ''}
                    </div>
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
        // IMPORTANT: an explicitly-passed array (even an empty one, e.g.
        // "send all filtered" when the current filter happens to match
        // zero ready rows) must NEVER silently fall back to "every ready
        // row in the whole module" — that was the exact bug being fixed
        // here. Only a genuine null/undefined (no argument at all) falls
        // back to the full ready set; every call site in this file now
        // always passes an explicit array, so that fallback is effectively
        // unreachable, kept only as a defensive default.
        const targetIds = Array.isArray(caseIds) ? caseIds : smcCaseRows.filter(r => r.ready).map(r => Number(r.id));
        if (!targetIds.length) { showSmcMessage('لا توجد طلبات جاهزة للإرسال ضمن الفلاتر/التحديد الحالي — راجع رسائل التنبيه أعلاه أو عدّل الفلاتر.', 'partial'); return; }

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
            toast('تم إرسال أمر البدء ', 'success');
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

    console.log('✅ SMC submissions module loaded');
})(window);