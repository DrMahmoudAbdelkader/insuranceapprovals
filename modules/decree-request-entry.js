/**
 * decree-request-entry.js
 *
 * Fast decree-request registration module for the existing vanilla JS/Supabase app.
 * Requires: axios, XLSX, shared-utils.js, and the SQL schema in
 * decree_request_schema_and_seed.sql.
 *
 * The browser never writes directly to the request tables. It calls the
 * SECURITY DEFINER RPC create_decree_request_case_v2(), which validates the
 * patient, catalog plan (or custom-plan draft), review requirement, and
 * active duplicate rule atomically.
 *
 * IMPORTANT — "Could not find the function public.create_decree_request_case_v2(...)
 * in the schema cache": this is NOT a bug in this file. PostgREST (Supabase's
 * REST layer) only lets you call a Postgres function by name when a function
 * with EXACTLY that name and EXACTLY those parameter names already exists in
 * the `public` schema and PostgREST's cached view of the schema is aware of
 * it. That error means one of:
 *   1. create_decree_request_case_v2 was never created in the database
 *      (e.g. this JS was updated to call the "v2" custom-plan-aware RPC but
 *      the matching SQL migration was never run), or
 *   2. it exists but with different/misspelled parameter names than the
 *      p_* names sent below, or
 *   3. it was just created/altered and PostgREST's schema cache hasn't
 *      refreshed yet — in Supabase, run `NOTIFY pgrst, 'reload schema';` in
 *      the SQL editor (or Project Settings → API → "Reload schema") after
 *      creating/changing any RPC function.
 * Fix this from decree_request_schema_and_seed.sql (or the Supabase SQL
 * editor) by creating/replacing a function whose signature matches these
 * parameter names exactly: p_patient_id, p_treatment_plan_id, p_tumor_type,
 * p_tumor_type_custom, p_diagnosis_code, p_notes, p_website_request_id,
 * p_custom_plan_name, p_custom_website_plan_name,
 * p_custom_website_protocol_code, p_custom_full_value,
 * p_custom_cycle_category, p_needs_document_update, p_submitted_by —
 * returning at least case_id, attempt_id, and a boolean duplicate flag
 * (this file already handles that shape below).
 *
 * NOTE ON p_submitted_by: captures the logged-in user's display name at the
 * moment they create a case (see getUsername()/currentUsername below),
 * resolved via shared-utils.js's window.fetchUserNamesBatch() against
 * profiles.full_name for the current session's user id, falling back to
 * the auth email if full_name is empty. Like p_needs_document_update, this
 * needs matching SQL support that is NOT in this file:
 *   1. add a `submitted_by text` column to the underlying request table
 *      (populated once, at creation — not overwritten on later edits),
 *   2. accept `p_submitted_by text default null` in
 *      create_decree_request_case_v2(...), and
 *   3. expose it as `submitted_by` in the decree_request_case_export view.
 * Until that migration is run, this extra parameter will make PostgREST
 * reject the whole call with "Could not find the function..." (see the
 * IMPORTANT note at the very top of this file — PostgREST matches on the
 * FULL parameter list, so one unrecognized p_* argument breaks the call
 * for everyone, not just this field). Ship the SQL migration BEFORE or
 * IN THE SAME DEPLOY as this JS change, not after.
 *
 * NOTE ON p_needs_document_update: this boolean answers "هل يوجد للمريض
 * مستندات تحتاج الي تحديث او اضافه لملفه الطبي؟". It was added on the JS
 * side only (see NEEDS_DOC_UPDATE_YES/NO below) — for it to actually
 * persist and come back in exports, the SQL side needs matching changes
 * that are NOT in this file:
 *   1. add a `needs_document_update boolean not null default false` column
 *      to the underlying request table,
 *   2. accept `p_needs_document_update boolean default false` in both
 *      create_decree_request_case_v2(...) and
 *      update_decree_request_case_details(...), and
 *   3. expose it as `needs_document_update` in the decree_request_case_export
 *      view, since that view is what populates caseRows/exportCases() below.
 * Until that migration is run, this extra parameter will make PostgREST
 * reject EVERY create_decree_request_case_v2 call outright with "Could not
 * find the function..." (see the IMPORTANT note at the very top of this
 * file — PostgREST matches on the FULL parameter list, so this is not a
 * "degrades gracefully" situation). Ship the SQL migration BEFORE or IN
 * THE SAME DEPLOY as this JS change, not after, or case creation breaks
 * for all users until you do.
 *
 * NOTE ON map_custom_treatment_plan_to_existing: the "خطط مخصصة تنتظر
 * الاعتماد" admin panel now asks the approver to pick, for each pending
 * custom plan, the SAME cancer-type -> category -> matched-plan cascade
 * the main form uses, landing on whichever already-existing catalog plan
 * the custom submission actually duplicates (the vast majority of custom
 * plans turn out to match a plan that already exists — the submitting
 * user just didn't find it). Confirming that cascade calls this RPC,
 * which is NOT in this file and does not exist yet — see
 * mapCustomPlanToExisting() below for the exact required SQL shape
 * (clone the matched plan's fields, override only
 * reception_display_name, retire the custom row). Ship it the same way
 * as the other RPCs noted above: before or in the same deploy as this
 * JS change, or the "ربط بالخطة المطابقة" button will fail for everyone
 * with "Could not find the function..." (see the IMPORTANT note at the
 * very top of this file).
 */
(function (global) {
    'use strict';

    const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
    const SECTION_ID = 'decreeRequestEntrySection';
    const READY_FLAG = 'decreeRequestEntryReady';
    const ALLOWED_ROLES = ['admin', 'manager', 'staff', 'rcm_authorizer'];
    // Deletion is destructive, but the button is now shown to every allowed
    // role (same set as ALLOWED_ROLES), not just admin/manager. This is a
    // UI convenience, not the real security boundary — the
    // delete_decree_request_case RPC must be updated to match (same
    // pattern as create_decree_request_case) since a visible button does
    // nothing if the RPC still rejects non-admin/manager callers server-side.
    const DELETE_ALLOWED_ROLES = ALLOWED_ROLES;
    // Who can promote a custom plan into the official catalog (see the
    // "خطط مخصصة تنتظر الاعتماد" admin panel and promoteCustomPlan() below).
    // Mirrors delete rights — same trust level.
    const PROMOTE_ALLOWED_ROLES = ['admin', 'manager'];
    // 1580 active plans as of the new cascading catalog, plus room to grow
    // (custom plans promoted into the catalog, more cancer types added
    // later) without silently truncating the list again.
    const CATALOG_LIMIT = 5000;
    const CASE_LIMIT = 500;
    // Arabic labels for default_request_category, shown in the cascade's
    // 2nd dropdown and wherever a category needs to be displayed.
    const REQUEST_CATEGORY_LABELS = {
        scan: 'أشعة',
        medication: 'علاج دوائي',
        surgery: 'جراحة',
        radiotherapy: 'علاج إشعاعي',
        intervention: 'Intervention',
        pathology: 'باثولوجي',
        other: 'أخرى',
    };
    // Fixed display order for the category dropdown (not alphabetical) —
    // medication first, then scan, surgery, intervention, pathology,
    // radiotherapy, other. Any category key not listed here falls back to
    // the end, sorted alphabetically among itself, so an unexpected new
    // category value still shows up instead of silently vanishing.
    const REQUEST_CATEGORY_ORDER = ['medication', 'scan', 'surgery', 'intervention', 'pathology', 'radiotherapy', 'other'];
    function categoryLabel(cat) {
        return REQUEST_CATEGORY_LABELS[(cat || '').toLowerCase()] || cat || 'غير مصنف';
    }
    function categorySortRank(cat) {
        const idx = REQUEST_CATEGORY_ORDER.indexOf((cat || '').toLowerCase());
        return idx === -1 ? REQUEST_CATEGORY_ORDER.length : idx;
    }

    // ─── Cancer-type -> submission (Python pipeline) English label ─────
    // Keyed by the EXACT raw catalog `cancer_type_group` text (Arabic),
    // sourced from All_Diag_Codes.xlsx (the app's full cancer-type/diag-code
    // export) plus one hand-added entry for the breast-cancer bucket, which
    // is worded slightly differently live ('... (شامل المبادرة)') than in
    // that file. Values are the exact english_label text registered for that
    // diag code in Unified_Decree_Submission_Pipeline_1.py's TUMOR_TYPE_CONFIG
    // (or one of its _EXTRA_ALIASES) — the submission script resolves Column C
    // by exact case-insensitive match against that label, so these two files
    // must be kept in sync: any cancer type added to one needs the same
    // diag code + English label added to the other.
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
        // Breast-cancer bucket's actual live cancer_type_group wording
        // (differs from the plain 'سرطان الثدي' / 'سرطان بالثدي (مبادرة)'
        // entries above) — maps to the same default Breast Cancer type.
        ['سرطان الثدي (شامل المبادرة)', 'Breast Cancer'],
        // ── Added 2026-09-20: the 24 cancer_type_group values of the unified
        // plans table that had NO entry here (they were the ones falling to
        // OTHER_CUSTOM). These English labels are NEW to this file — each
        // MUST equal the english_label registered for that diagnosis in
        // Unified_Decree_Submission_Pipeline.py (_add_generic_tumor_type /
        // TUMOR_TYPE_ALIASES), or the Excel submission export will skip it.
        ["التكسير المناعي للصفائح الدمويه للبالغين مابعد فشل الاستجابه للعلاج ب(كورتيزون-او مثبطات المناعه-)", 'Adult Immune Thrombocytopenia After Failure of Corticosteroid or Immunosuppressant Therapy'],
        ["اللوكيميا الحاده", 'Acute Leukemia'],
        ["اللوكيميا الليمفاويه المزمنه (CLL 17P deletion)", 'Chronic Lymphocytic Leukemia (17p Deletion)'],
        ["اللوكيميا الميلوديه الحاده (AML)", 'Acute Myeloid Leukemia'],
        ["اللوكيميا الميلوديه المزمنه", 'Chronic Myeloid Leukemia'],
        ["لوكيميا", 'Leukemia'],
        ["لوكيميا شعريه", 'Hairy Cell Leukemia'],
        ["ورم بالغدة الثيموسية", 'Thymic Tumor'],
        ["ورم بالغدة الدرقية", 'Thyroid Cancer'],
        ["ورم بالمخ والغده النخاميه", 'Brain and Pituitary Tumor'],
        ["ورم خبيث بالبروستاتا", 'Prostate Cancer'],
        ["ورم خبيث بالرحم", 'Uterine Cancer'],
        ["ورم خبيث بالفرج", 'Vulvar Cancer'],
        ["ورم خبيث بالقصبة الهوائية", 'Tracheal Cancer'],
        ["ورم خبيث بالقضيب", 'Penile Cancer'],
        ["ورم خبيث باللوزتين", 'Tonsil Cancer'],
        ["ورم خبيث بالمرارة", 'Gallbladder Cancer'],
        ["ورم خبيث بالمستقيم", 'Rectal Cancer'],
        ["ورم خبيث بالمشيمة", 'Placental Cancer'],
        ["ورم خبيث بالملتحمه", 'Conjunctival Cancer'],
        ["ورم خبيث بالمهبل", 'Vaginal Cancer'],
        ["ورم خبيث بحوض الكلية", 'Renal Pelvis Cancer'],
        ["ورم خبيث بفروه الراس", 'Scalp Cancer'],
        ["ورم خبيث فى الغدة النكفية", 'Parotid Gland Cancer'],
    ]);
    // Same map keyed by whitespace-collapsed text, so a group written with a
    // double space ("سرطان  بالعظام") resolves the same as the single-space one.
    const CANCER_TYPE_GROUP_LABEL_COLLAPSED = new Map(
        [...CANCER_TYPE_GROUP_TO_SUBMISSION_LABEL].map(([k, v]) => [String(k).replace(/\s+/g, ' ').trim(), v])
    );
    function submissionCancerTypeLabel(rawCancerTypeGroup) {
        const raw = (rawCancerTypeGroup || '').trim();
        return CANCER_TYPE_GROUP_TO_SUBMISSION_LABEL.get(raw)
            || CANCER_TYPE_GROUP_LABEL_COLLAPSED.get(raw.replace(/\s+/g, ' '))
            || null;
    }

    // ─── Category (الفئة) -> submission Column D value ──────────────────
    // The Python pipeline only distinguishes 'surgery' / 'scan' / 'pet-ct'
    // from an ordinary request (blank Column D) — it has no concept of
    // 'intervention' / 'pathology' / 'radiotherapy' / 'other', so those (and
    // 'medication') export blank, i.e. an ordinary request using the tumor
    // type's own default proc_id. Adjust here if the script later grows a
    // dedicated category for one of these.
    const REQUEST_CATEGORY_TO_SUBMISSION_VALUE = {
        medication: '',
        scan: 'Scan',
        surgery: 'Surgery',
        intervention: '',
        pathology: '',
        radiotherapy: '',
        other: '',
    };
    function submissionCategoryValue(cat) {
        const key = (cat || '').toLowerCase();
        return key in REQUEST_CATEGORY_TO_SUBMISSION_VALUE ? REQUEST_CATEGORY_TO_SUBMISSION_VALUE[key] : '';
    }


    const DUP_LIMIT = 2000;
    // Cross-module duplicate detection reads directly from the tracker
    // module's source table (decree-renewal-patient-tracker.js does the
    // same, and only needs SELECT — no RPC involved).
    const TRACKER_TABLE = 'revenue_entries';
    const PLAN_MAPPING_TABLE = 'decree_tracker_plan_mapping';
    const DUP_OVERRIDE_TABLE = 'decree_duplicate_overrides';
    const SEARCH_DEBOUNCE_MS = 220;
    // Custom plans typed in by staff (via "أضف خطة مخصصة") aren't real rows
    // in decree_treatment_plans yet — they only become real catalog entries
    // once someone reviews/approves them server-side. Until then they used
    // to vanish the moment the form was cleared, so the exact same custom
    // plan had to be re-typed from scratch every single time. They're now
    // cached here (via localStorage, per browser/device) and merged into the
    // plan dropdown/search results, so a custom plan added once shows up
    // again for reuse without waiting for a DB migration/admin approval.
    const LOCAL_CUSTOM_PLANS_KEY = 'dre_local_custom_plans_v1';

    // ---- Custom-plan creation is now CLOSED ---------------------------
    // ~99% of the custom plans typed in over the past several days turned
    // out to already exist in the official catalog under a cancer type or
    // wording the requester didn't check — every one of those becomes a
    // near-duplicate row that an admin then has to manually map back onto
    // the real plan (see mapCustomPlanToExisting()/renderCustomPlanAdminPanel()
    // below). Per instruction, staff can no longer create a brand-new
    // custom plan OR a brand-new custom cancer type at all — the "add
    // custom plan" panel (#dreCustomPlanPanel) has been repurposed into a
    // "لم أجد الخطة المطلوبة" flow: it forces one more real search
    // (reusing the exact same catalog search as the main cascade + the
    // inverted "search all plans" box), and if that genuinely comes up
    // empty, requires picking the CLOSEST existing plan and writing a
    // mandatory note describing the exact plan that was actually needed —
    // see showCustomPlanPanel()/confirmClosestPlanWithNote() below. This
    // constant deliberately does NOT hide serverCustomPlans/localCustomPlans
    // already on file (see LOCAL_CUSTOM_PLANS_KEY above) — those are
    // historical/pending items for admins to resolve via the mapping
    // panel, not new ones staff are creating.
    //
    // NOTE: the free-text creation fields/handler (name/website name/code/
    // value/cycle inputs, saveCustomPlanDraft()) were physically removed
    // from the template and code, not just hidden behind this flag — so
    // flipping this back to `true` alone will NOT restore the old "create
    // a new custom plan" UI. It's kept as a single documented marker of the
    // policy decision (and is checked nowhere else); re-enabling creation
    // would mean re-adding those fields/handler, not just this flag.
    const ALLOW_NEW_CUSTOM_PLANS = false;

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

        // --- Added from the new cancer-type list (ICD-11 code kept only as a
        // trailing comment for reference — this module has no ICD-code field
        // on tumor_type itself; diagnosis_code is a separate, plan-level
        // field, see p_diagnosis_code elsewhere in this file). Entries whose
        // English name already matched an existing row above (Breast, Lung,
        // Liver, Bladder Cancer) were skipped, not duplicated. The items
        // below overlap in scope with an existing umbrella row (Bone and
        // Soft Tissue / Colorectal / Gynecological) but were kept as their
        // own specific entries per explicit confirmation.
        ['BONE_CANCER', 'سرطان بالعظام'], // C40.9
        ['SOFT_TISSUE_SARCOMA', 'سرطان بالانسجه الرخوه'], // C49.9
        ['COLON_CANCER', 'سرطان القولون'], // C18.9
        ['RECTAL_CANCER_WITH_COLONIC_STRICTURE', 'سرطان مستقيم + ضيق بالقولون'], // AB31.5
        ['CERVICAL_CANCER', 'سرطان بعنق الرحم'], // C53.9
        ['OVARIAN_CANCER', 'سرطان المبيض'], // 2C73
        ['CLITORAL_CANCER', 'سرطان بالبظر'], // AA93.6
        ['LIP_CANCER', 'سرطان الشفه'], // C44.0
        ['PELVIC_CANCER', 'سرطان بالحوض'], // U55.5
        ['PHARYNGEAL_CANCER', 'سرطان بالبلعوم'], // C13.9
        ['NASAL_CAVITY_CANCER', 'سرطان بداخل الانف'], // C30.0
        ['PARANASAL_SINUS_CANCER', 'سرطان بالجيوب الانفيه'], // C31.9
        ['LARYNGEAL_CANCER', 'سرطان بالحنجره'], // C32.9
        ['HEAD_AND_NECK_CANCER', 'سرطان بالرأس والرقبه'], // C76.0
        ['KIDNEY_CANCER', 'سرطان الكلي'], // C64.9
        ['ESOPHAGEAL_CANCER', 'سرطان المرىء'], // C15.9
        ['ANAL_CANCER', 'سرطان بالشرج'], // C21.0
        ['BILE_DUCT_CANCER', 'سرطان القنوات المراريه'], // C24.9
        ['ADRENAL_GLAND_CANCER', 'سرطان بالغده الكظريه'], // C74.9
        ['PLEURAL_MESOTHELIOMA', 'سرطان بالغشاء البللوري'], // C38.4
        ['SKIN_CANCER', 'سرطان بالجلد'], // C44.9
        ['TONGUE_CANCER', 'سرطان باللسان'], // C02.9
        ['ORAL_CAVITY_CANCER', 'سرطان بالفم'], // C04.9
        ['PALATE_CANCER', 'سرطان سقف الفم'], // C05.9
        ['SALIVARY_GLAND_CANCER', 'سرطان بالغده اللعابيه'], // C08.9
        ['URETERAL_CANCER', 'سرطان بالحالب'], // AA51.9
        ['NEUROBLASTOMA', 'سرطان بالعقد العصبيه'], // AB10.8
        ['HEPATITIS_C_WITH_SUSPECTED_HEPATIC_FOCAL_LESION', 'التهاب كبدي سي واشتباه بؤره سرطانيه بالكبد'], // AA59.2
        ['LIVER_CIRRHOSIS_WITH_SUSPECTED_HEPATIC_FOCAL_LESION', 'تليف كبدي وسكر بالدم وتضخم بالطحال واشتباه بؤره سرطانيه بالكبد'], // U94.4
        ['PLASMA_CELL_CANCER', 'سرطان بالخلايا البلازميه'], // AB23.9
        ['BLADDER_CANCER_STATUS_POST_RESECTION', 'ما بعد استئصال ورم سرطاني بالمثانه'], // AB12.8
        ['CANCER_REQUIRING_BLOOD_TRANSFUSION', 'مريض سرطان يحتاج نقل دم ومشتقاته'], // AB18.9
        ['MYCOSIS_FUNGOIDES', 'سرطان بالجلد (M.F)'], // U86.9
        ['NEURAL_CELL_CANCER', 'سرطان بالخلايا العصبيه'], // AB27.6
        ['JAW_TUMOR_STATUS_POST_RESECTION_WITH_BONE_DEFORMITY', 'ما بعد استئصال ورم سرطاني بالفك مع تشوه بعظام الفك'], // AB30.0
        ['RECURRENT_TREATMENT_RESISTANT_NEUROENDOCRINE_TUMOR', 'ورم سرطاني بالغدد العصبيه مرتجع غير مستجيب للعلاج'], // AB45.1

        ['OTHER_ONCOLOGY', 'ورم أخر بالأورام'],
    ];

    const TUMOR_TYPE_LABELS = new Map(TUMOR_TYPES);

    // ─── Cancer types: ONE source of truth ───────────────────────────────
    // decree_treatment_plans.cancer_type_group. Every cancer-type list in this
    // module (the main "نوع السرطان" box, the edit form, the cases filter and
    // the admin mapping cascade) is built at runtime from the loaded catalog
    // by orderedCancerTypeKeys() below — there is no second hand-typed list to
    // drift out of sync any more. "أخرى / مخصص" (OTHER_CUSTOM) NO LONGER EXISTS:
    // it is neither offered anywhere nor ever produced by the code below, and
    // the DB trigger in decree_cancer_type_lockdown.sql rejects it server-side.
    //
    // WHY entries used to become "custom": deriveTumorTypeFromCancerGroup()
    // used to fall through to OTHER_CUSTOM for any cancer_type_group that was
    // in neither TUMOR_TYPES nor CANCER_TYPE_GROUP_TO_SUBMISSION_LABEL. After
    // the plans table was unified, 24 of its groups (515 plans — leukemia,
    // thyroid, prostate, rectum, uterus, brain/pituitary, gallbladder, ...)
    // were in neither list, so every patient with one of those cancers got
    // OTHER_CUSTOM and SMC flagged the entry for editing.
    function collapseWs(t) {
        return String(t == null ? '' : t).replace(/\s+/g, ' ').trim();
    }
    // Loose fold used ONLY to find which catalog group a stored/typed text
    // refers to (never to decide a tumor code): Arabic letter variants folded,
    // dots removed, whitespace collapsed. Parentheses are kept on purpose so
    // "سرطان بالجلد" and "سرطان بالجلد (.M.F)" can never collide.
    function foldArabicForGroupMatch(t) {
        return collapseWs(t).replace(/ى/g, 'ي').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/\./g, '');
    }
    function normalizeArabicForMatch(t) {
        if (!t) return '';
        return t.replace(/ى/g, 'ي').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه')
            .replace(/\([^)]*\)/g, '') // drop parenthetical qualifiers, e.g. "(شامل المبادرة)"
            .replace(/\s+/g, ' ').trim();
    }
    // Distinct raw cancer_type_group values of the loaded catalog (cached per
    // catalog array, since loadCatalog() replaces the array on every load).
    let _cancerGroupsCacheRef = null;
    let _cancerGroupsCache = [];
    function catalogCancerGroups() {
        if (_cancerGroupsCacheRef !== catalog) {
            _cancerGroupsCacheRef = catalog;
            _cancerGroupsCache = [...new Set(catalog.map(p => p.cancer_type_group).filter(Boolean))];
        }
        return _cancerGroupsCache;
    }
    // Returns the catalog's EXACT cancer_type_group string that `text` refers
    // to (exact -> whitespace-collapsed -> letter-folded), or '' if it is not
    // one of the plans table's cancer types.
    function canonicalCancerGroup(text) {
        const t = collapseWs(text);
        if (!t) return '';
        const groups = catalogCancerGroups();
        let hit = groups.find(g => g === text);
        if (!hit) hit = groups.find(g => collapseWs(g) === t);
        if (!hit) { const f = foldArabicForGroupMatch(t); hit = groups.find(g => foldArabicForGroupMatch(g) === f); }
        return hit || '';
    }

    // Explicit cancer_type_group -> legacy tumor_type code, for the groups
    // that already had a code the pipeline/alias table knows. Keyed by the
    // whitespace-collapsed group text, EXACT match only (the previous fuzzy
    // match dropped parentheses, which made "سرطان بالجلد" collide with
    // "سرطان بالجلد (M.F)" so plain skin-cancer patients were being stored as
    // MYCOSIS_FUNGOIDES / u86.9). Every group NOT listed here is filed under
    // OTHER_ONCOLOGY with the raw group text in tumor_type_custom — that is a
    // REAL, official cancer type (never "custom"), exactly as before.
    const CANCER_GROUP_TO_TUMOR_CODE = new Map([
        ["سرطان بالغده الكظريه", 'ADRENAL_GLAND_CANCER'],
        ["سرطان بالشرج", 'ANAL_CANCER'],
        ["سرطان القنوات المراريه", 'BILE_DUCT_CANCER'],
        ["ما بعد استئصال ورم سرطاني بالمثانه", 'BLADDER_CANCER_STATUS_POST_RESECTION'],
        ["سرطان بالعظام", 'BONE_CANCER'],
        ["سرطان الثدي", 'BREAST_CANCER'],
        ["مريض سرطان يحتاج نقل دم ومشتقاته", 'CANCER_REQUIRING_BLOOD_TRANSFUSION'],
        ["سرطان بعنق الرحم", 'CERVICAL_CANCER'],
        ["سرطان بالبظر", 'CLITORAL_CANCER'],
        ["سرطان القولون", 'COLON_CANCER'],
        ["سرطان المرىء", 'ESOPHAGEAL_CANCER'],
        ["سرطان بالرأس والرقبه", 'HEAD_AND_NECK_CANCER'],
        ["التهاب كبدي سي واشتباه بؤره سرطانيه بالكبد", 'HEPATITIS_C_WITH_SUSPECTED_HEPATIC_FOCAL_LESION'],
        ["ما بعد استئصال ورم سرطاني بالفك مع تشوه بعظام الفك", 'JAW_TUMOR_STATUS_POST_RESECTION_WITH_BONE_DEFORMITY'],
        ["سرطان الكلي", 'KIDNEY_CANCER'],
        ["سرطان بالحنجره", 'LARYNGEAL_CANCER'],
        ["سرطان الشفه", 'LIP_CANCER'],
        ["سرطان الكبد", 'LIVER_CANCER'],
        ["تليف كبدي وسكر بالدم وتضخم بالطحال واشتباه بؤره سرطانيه بالكبد", 'LIVER_CIRRHOSIS_WITH_SUSPECTED_HEPATIC_FOCAL_LESION'],
        ["سرطان الرئة", 'LUNG_CANCER'],
        ["سرطان بالجلد (.M.F)", 'MYCOSIS_FUNGOIDES'],
        ["سرطان بداخل الانف", 'NASAL_CAVITY_CANCER'],
        ["سرطان بالخلايا العصبيه", 'NEURAL_CELL_CANCER'],
        ["سرطان بالعقد العصبيه (Neuoroblastoma)", 'NEUROBLASTOMA'],
        ["سرطان بالفم", 'ORAL_CAVITY_CANCER'],
        ["سرطان المبيض", 'OVARIAN_CANCER'],
        ["سرطان سقف الفم", 'PALATE_CANCER'],
        ["سرطان بالجيوب الانفيه", 'PARANASAL_SINUS_CANCER'],
        ["سرطان بالحوض", 'PELVIC_CANCER'],
        ["سرطان بالبلعوم", 'PHARYNGEAL_CANCER'],
        ["سرطان بالخلايا البلازميه", 'PLASMA_CELL_CANCER'],
        ["سرطان بالغشاء البللوري", 'PLEURAL_MESOTHELIOMA'],
        ["سرطان مستقيم + ضيق بالقولون", 'RECTAL_CANCER_WITH_COLONIC_STRICTURE'],
        ["ورم سرطانى بالغدد العصبيه مرتجع غير مستجيب للعلاج", 'RECURRENT_TREATMENT_RESISTANT_NEUROENDOCRINE_TUMOR'],
        ["سرطان بالغده اللعابيه", 'SALIVARY_GLAND_CANCER'],
        ["سرطان بالجلد", 'SKIN_CANCER'],
        ["سرطان باللسان", 'TONGUE_CANCER'],
        ["سرطان بالحالب", 'URETERAL_CANCER'],
    ]);

    // tumorType is '' ONLY when no cancer type was given — callers must treat
    // that as "cancer type is mandatory" and stop. It is never OTHER_CUSTOM.
    // customTumor always carries the verbatim cancer_type_group text.
    function deriveTumorTypeFromCancerGroup(cancerTypeGroup) {
        const raw = String(cancerTypeGroup || '').trim();
        if (!raw) return { tumorType: '', customTumor: '' };
        const code = CANCER_GROUP_TO_TUMOR_CODE.get(collapseWs(raw)) || 'OTHER_ONCOLOGY';
        return { tumorType: code, customTumor: raw };
    }

    // English label used ONLY in the Excel export (exportCases() below) —
    // the dropdown itself stays Arabic-only for ease of picking. Derived
    // automatically from each tumor type's existing snake_case code, e.g.
    // BREAST_CANCER -> "BreastCancer", LYMPHOMA -> "Lymphoma", so it never
    // drifts out of sync with TUMOR_TYPES above.
    function toPascalCase(code) {
        return String(code)
            .split('_')
            .filter(Boolean)
            .map(word => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
            .join('');
    }
    const TUMOR_TYPE_EXPORT_LABELS = new Map(TUMOR_TYPES.map(([code]) => [code, toPascalCase(code)]));

    // "هل يوجد للمريض مستندات تحتاج الي تحديث او اضافه لملفه الطبي؟" — the
    // dropdown always opens on NO/"لا" unless the user explicitly changes
    // it. Values are the literal strings that also end up in the Excel
    // export column (see exportCases()), so no extra translation step.
    const NEEDS_DOC_UPDATE_NO = 'NO';
    const NEEDS_DOC_UPDATE_YES = 'YES';

    let initialized = false;
    let catalog = [];
    let aliases = [];
    // Server-side custom plans (decree_custom_treatment_plans, is_active=
    // true) — the shared, cross-user/cross-device source of truth for
    // custom plans anyone has added before. Loaded in loadCatalog() so it
    // always reflects the same server state the "التكرارات المحتملة"
    // matching and the revenue module's dropdown both read from.
    let serverCustomPlans = [];
    // Locally-cached custom plans (see LOCAL_CUSTOM_PLANS_KEY above) — now
    // only a fallback for the brief window between saving a brand-new
    // custom plan and the next loadCatalog() refresh; serverCustomPlans is
    // the canonical list once it's loaded. Loaded once at module init and
    // kept in sync with localStorage.
    let localCustomPlans = [];
    let selectedPatient = null;
    let selectedPlan = null;
    let selectedCustomPlan = null;
    let caseRows = [];
    let editingAttempt = null;
    let editingCase = null;
    let editingCasePlan = null;
    let canDeleteCases = false;
    // Cascading plan-selection state (step 3): narrows the catalog to
    // just this cancer type + category before the plan search is even
    // enabled, so staff can't land on the wrong plan family by accident.
    // Populated from catalog.cancer_type_group / catalog.default_request_category
    // — see renderCancerTypeOptions()/renderCategoryOptions().
    let selectedCancerTypeGroup = '';
    let selectedRequestCategory = '';
    // Inverted plan search ("لا أعرف نوع السرطان؟ ابحث في كل الخطط"): lets
    // staff find a plan by name/protocol code across the WHOLE catalog,
    // ignoring the cancer-type/category cascade above, for when they know
    // the plan but not which cancer type it's filed under. See
    // toggleGlobalPlanSearch()/renderGlobalPlanResults() below.
    let globalPlanSearchActive = false;
    // Current grouped results of the inverted search — one entry per
    // distinct plan name, each holding every catalog row (i.e. every
    // cancer type) that name appears under. Indexed by
    // data-global-plan-group-index in the dropdown; see
    // renderGlobalPlanResults()/handleClick().
    let globalPlanGroups = [];
    // The specific catalog rows offered in the currently-open
    // dreCrossCancerTypeModal (i.e. one plan-group's rows when it spans
    // more than one cancer type). Indexed by data-cross-variant-index;
    // see openCrossCancerTypeModal()/handleClick().
    let crossCancerModalVariants = [];
    // Inverted-search results for the custom-plan approval panel, kept per
    // pending row so re-rendering one row never mixes another row's results.
    let customPlanGlobalSearchGroups = new Map();
    let crossCancerModalContext = { mode: 'main', customPlanId: null };
    // Grouped catalog matches shown in the "possible existing matches" box
    // inside the "add custom plan" panel (dreCustomPlanPanel) — see
    // renderCustomPlanExistingMatches()/showCustomPlanPanel() below.
    // Indexed by data-custom-panel-group-index.
    let customPlanExistingGroups = [];

    // Whether the logged-in user can promote a custom plan into the
    // official catalog (see PROMOTE_ALLOWED_ROLES / requireAllowedRole()).
    let canPromoteCustomPlans = false;
    // Per-pending-custom-plan draft state for the "ربط بخطة موجودة" admin
    // cascade (cancer type -> category -> matched plan), keyed by
    // decree_custom_treatment_plans.id. Deliberately separate from
    // selectedCancerTypeGroup/selectedRequestCategory above — those drive
    // the ONE shared main-form cascade, while the admin panel can have
    // several pending custom plans open with different in-progress
    // selections at once, and must never clobber whatever the admin
    // already has picked in the main request form above it.
    // See renderCustomPlanAdminPanel()/mapCustomPlanToExisting() below.
    let customPlanMappingDraft = new Map();
    function getMappingDraft(customPlanId) {
        if (!customPlanMappingDraft.has(customPlanId)) {
            customPlanMappingDraft.set(customPlanId, { cancerTypeKey: '', category: '', matchedPlanId: '', globalSearchQuery: '' });

        }
        return customPlanMappingDraft.get(customPlanId);
    }
    // Ids ticked in the requests table, for the bulk "mark selected as
    // done" toolbar. This is a lightweight, separate marker
    // (marked_done_at) from the formal case_status/attempt_status
    // workflow above — no request id or response text required, just a
    // timestamp of when it was marked.
    let selectedCaseIds = new Set();
    // Which sub-tab of the cases card is showing: the normal requests
    // list, or the cross-module duplicates view.
    let activeCasesTab = 'requests';
    // Duplicates tab state — loaded lazily the first time that tab is
    // opened (see loadDuplicatesData()).
    let dupDataLoaded = false;
    let dupTrackerRows = [];       // rows from revenue_entries (the tracker module's source table)
    let dupMappings = [];          // decree_tracker_plan_mapping rows
    let dupOverrides = [];         // decree_duplicate_overrides rows (confirmed "not a duplicate")
    let dupShowConfirmed = false;  // toggle: include already-confirmed-not-duplicate pairs in the list
    // Unified tab state — combines this module's requests with the
    // revenue module's renewal entries via decree_all_requests_export
    // (see SQL migration). Loaded lazily the first time that tab opens.
    let uniDataLoaded = false;
    let uniRows = [];
    // SMC submission is handled entirely by the separate smc-submissions.js
    // module (its own admin-only sidebar tab) — this module no longer holds
    // any submission state or fires anything at the SMC website.
    let currentPatientSearchToken = 0;
    let patientSearchTimer = null;
    // Debounce timer + staleness token for the Cases-tab server-side
    // search expansion (maybeExpandSearchFromServer()) — see its comment
    // below for why this exists.
    let caseSearchExpandTimer = null;
    let searchExpandToken = 0;
    let submitting = false;
    // Queue of extra decree requests for the SAME patient, staged locally in
    // the browser and only sent to the server when "إنشاء الطلب/الطلبات" is
    // clicked. Each is submitted as its own create_decree_request_case_v2
    // call, so each becomes its own case_id / row in the export — this is
    // what lets one visit to the module produce several Excel lines.
    let queuedRequests = [];
    // Tracks the currently keyboard-highlighted row (by index) for each
    // search dropdown, so ArrowUp/ArrowDown/Enter work the same way across
    // the patient, plan, and edit-plan search boxes.
    const dropdownActiveIndex = new Map();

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

    // Converts Arabic-Indic (٠-٩) and Extended Arabic-Indic/Persian (۰-۹)
    // digits to plain Western 0-9, and strips spaces/dashes. National IDs
    // get typed and stored in either digit script depending on the input
    // method (Arabic keyboards default to Arabic-Indic numerals), so a
    // plain .includes() search silently finds nothing the moment the two
    // sides use different digit shapes — this normalizes both sides of any
    // ID-number comparison so that mismatch can't happen.
    function normalizeDigits(value) {
        return String(value ?? '')
            .replace(/[\u0660-\u0669]/g, d => String(d.charCodeAt(0) - 0x0660))
            .replace(/[\u06F0-\u06F9]/g, d => String(d.charCodeAt(0) - 0x06F0))
            .replace(/[\s\-]/g, '');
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

    // Splits a timestamptz value (e.g. "2026-08-27T12:43:06.33737+00:00")
    // into a plain dd-mm-yyyy date string and a plain hh:mm:ss time string,
    // for Excel exports. Excel treats a single cell holding the raw ISO
    // string with fractional seconds/offset as TEXT, so it can't sort it
    // chronologically — splitting into two plainly-formatted columns lets
    // Excel recognize and sort each correctly. Uses the browser's local
    // timezone, same as formatDateTime()/toLocaleString() above.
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
                #${SECTION_ID} .dre-dropdown {
                    position:absolute; inset-inline-end:0; top:calc(100% + .25rem); z-index:80;
                    width:320%; min-width:100%; max-width:min(1100px, 95vw);
                    max-height:520px;
                    overflow:auto; background:#fff; border:1px solid #cbd5e1; border-radius:.65rem; box-shadow:0 16px 32px rgba(15,23,42,.18);
                }
                /* Patient dropdown only: the shared 320% width above pushes
                   it past the page edge on this narrower (half-width) card,
                   clipping the first letters of patient names. Kept as its
                   own ID rule (higher specificity than .dre-dropdown) so
                   the plan/edit-plan dropdowns keep their original width. */
                #${SECTION_ID} #drePatientDropdown {
                    width:100%; min-width:100%; max-width:min(480px, 92vw);
                }
                #${SECTION_ID} .dre-result { padding:.65rem .75rem; cursor:pointer; border-bottom:1px solid #f1f5f9; scroll-margin:.5rem; }
                #${SECTION_ID} .dre-result:hover { background:#eef2ff; }
                #${SECTION_ID} .dre-result.dre-result-active { background:#c7d2fe; box-shadow:inset 3px 0 0 #4f46e5; }
                #${SECTION_ID} .dre-dropdown-hint { padding:.4rem .75rem; font-size:.72rem; color:#94a3b8; border-bottom:1px solid #f1f5f9; background:#f8fafc; position:sticky; top:0; }
                #${SECTION_ID} .dre-review-badge { display:inline-block; font-size:.68rem; font-weight:700; color:#92400e; background:#fef3c7; border:1px solid #fde68a; border-radius:999px; padding:.05rem .5rem; margin-inline-start:.4rem; }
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
                /* Search boxes with a leading icon (dreCaseSearchId,
                   dreCaseSearchPlan, dreUniSearch, and the smc-submissions
                   equivalents) — a plain bare <input> with no visual
                   affordance read as unfinished, so these get an icon,
                   consistent padding, and a focus ring like the rest of
                   the form controls. */
                #${SECTION_ID} .dre-search-box { position:relative; min-width:220px; }
                #${SECTION_ID} .dre-search-icon { position:absolute; top:50%; transform:translateY(-50%); right:.65rem; color:#94a3b8; font-size:.95rem; pointer-events:none; }
                #${SECTION_ID} .dre-search-input { padding-right:2rem; }
                #${SECTION_ID} .dre-search-input:focus { border-color:#6366f1; box-shadow:0 0 0 2px #e0e7ff; outline:none; }
                /* Generic searchable-select wrapper (makeSelectSearchable())
                   — turns any plain <select> into a type-to-filter box.
                   The real <select> stays in the DOM (needed so its
                   .value/.disabled/'change' event keep working for all
                   existing code) but is visually hidden; the visible
                   text input + filtered list live on top of it. */
                #${SECTION_ID} .dre-searchable-select { position:relative; min-width:180px; }
                #${SECTION_ID} .dre-searchable-native { position:absolute; opacity:0; height:0; width:0; padding:0; margin:0; border:0; pointer-events:none; }
                /* Selects wrapped by makeSelectSearchable() live inside
                   narrow grid columns (e.g. the 3-up cancer-type/category/
                   plan cascade), unlike the wide free-text patient/plan
                   search boxes .dre-dropdown's shared 320% width was
                   designed for. Without this override, a wrapped select's
                   dropdown blows past its column and floats over whatever
                   is below it (the "huge overlapping box" bug). */
                #${SECTION_ID} .dre-searchable-select .dre-dropdown { width:100%; min-width:100%; max-width:100%; }
                /* Cross-cancer-type disambiguation modal (inverted plan
                   search) — see openCrossCancerTypeModal(). */
                #${SECTION_ID} .dre-modal-overlay { position:fixed; inset:0; z-index:200; background:rgba(15,23,42,.55); display:flex; align-items:center; justify-content:center; padding:1rem; }
                /* The ID-qualified rule above is more specific than Tailwind's
                   .hidden utility. Without this override, the modal is visible
                   immediately on module load and remains visible after close(). */
                #${SECTION_ID} .dre-modal-overlay.hidden { display:none; }

                #${SECTION_ID} .dre-modal-panel { background:#fff; border-radius:1rem; box-shadow:0 24px 48px rgba(15,23,42,.28); max-width:34rem; width:100%; max-height:80vh; overflow:auto; padding:1.25rem; }
                #${SECTION_ID} .dre-cross-variant { display:block; width:100%; text-align:right; border:1px solid #e2e8f0; border-radius:.65rem; padding:.75rem; cursor:pointer; background:#fff; }
                #${SECTION_ID} .dre-cross-variant:hover { border-color:#818cf8; background:#eef2ff; }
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

                <div class="grid grid-cols-1 gap-6">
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
                </div>

                <div class="dre-card p-5">
                    <div class="flex flex-wrap items-center justify-between gap-3 mb-3">
                        <div>
                            <h3 class="font-bold text-slate-700">2. الخطة العلاجية — حسب نوع السرطان والفئة</h3>
                            <p class="dre-muted mt-1">١) اختر نوع السرطان الفعلي للمريض (إلزامي أولاً) ثم ٢) الفئة ثم ٣) الخطة — أو استخدم «البحث في كل الخطط» بعد اختيار النوع؛ ولن يتغير نوع سرطان المريض مهما كان النوع الذي تتبع له الخطة.</p>
                        </div>
                        <button type="button" id="dreGlobalPlanToggle" class="text-xs font-semibold text-indigo-600 hover:text-indigo-800 hover:underline whitespace-nowrap">
                            <i class="ri-search-eye-line"></i> لا أجد الخطة ضمن هذا النوع؟ ابحث في كل الخطط
                        </button>
                    </div>
                    <div class="grid grid-cols-1 md:grid-cols-3 gap-3 mb-4">
                        <div>
                            <label class="dre-label" for="dreCancerType">نوع السرطان الفعلي للمريض * (إلزامي أولاً)</label>
                            <select id="dreCancerType" class="dre-input"><option value="">اختر نوع السرطان</option></select>
                            <div id="dreCancerTypeWarning" class="hidden text-xs text-rose-600 mt-1"></div>
                        </div>
                        <div>
                            <label class="dre-label" for="dreRequestCategory">فئة الخطة *</label>
                            <select id="dreRequestCategory" class="dre-input" disabled><option value="">اختر نوع السرطان أولاً</option></select>
                        </div>
                        <div class="relative">
                            <label class="dre-label" for="drePlanSearch">بحث في الخطط المعتمدة *</label>
                            <input id="drePlanSearch" class="dre-input" autocomplete="off" placeholder="اختر نوع السرطان والفئة أولاً" disabled>
                            <div id="drePlanDropdown" class="dre-dropdown hidden"></div>
                        </div>
                    </div>
                    <!-- Inverted search: for when staff know the PLAN they need but not
                         which cancer type it's filed under. Searches the full catalog
                         regardless of the cascade above; if the matched plan name turns
                         out to exist under more than one cancer type, dreCrossCancerTypeModal
                         (rendered near the end of this template) opens so the user can pick
                         the exact one — see toggleGlobalPlanSearch()/renderGlobalPlanResults()
                         /openCrossCancerTypeModal() below. -->
                    <div id="dreGlobalPlanSearchWrap" class="hidden mb-4 p-3 rounded-lg bg-indigo-50 border border-indigo-200 relative">
                        <label class="dre-label" for="dreGlobalPlanSearch">بحث في كل الخطط بكل أنواع السرطان (بدون تحديد النوع أولاً)</label>
                        <input id="dreGlobalPlanSearch" class="dre-input" autocomplete="off" placeholder="اكتب اسم الخطة أو كود البروتوكول...">
                        <p class="dre-muted mt-1">اختر الخطة من النتائج — إذا كانت موجودة ضمن أكثر من نوع سرطان، سنطلب منك تحديد النوع المقصود.</p>
                        <div id="dreGlobalPlanDropdown" class="dre-dropdown hidden"></div>
                    </div>
                    <div class="flex items-center gap-2 mb-2">
                        <span class="text-xs font-bold text-slate-500">الأكثر استخدامًا</span>
                        <span class="dre-muted">— ضمن نوع السرطان والفئة المختارين، مرتبة حسب طلباتكم الفعلية</span>
                    </div>
                    <div id="drePopularPlans" class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 mb-4"></div>
                    <div id="dreSelectedPlan" class="p-4 rounded-xl border border-dashed border-slate-300 text-slate-400 text-center">لم يتم اختيار خطة بعد</div>
                    <div id="dreCustomPlanPanel" class="hidden mt-4 p-4 rounded-xl bg-amber-50 border border-amber-200">
                        <!-- CLOSED: staff can no longer create a brand-new custom plan or
                             custom cancer type here (see ALLOW_NEW_CUSTOM_PLANS above) — the
                             ~99% of "custom" plans added in the past were near-duplicates of
                             a plan that already existed under a wording/cancer-type the
                             requester didn't check. This panel now only opens after BOTH the
                             normal cascade search and the inverted "بحث في كل الخطط" search
                             have already come up empty, and it forces one more full-catalog
                             search below before allowing the closest existing plan to be
                             picked — no free-text "create" fields remain. -->
                        <div class="flex items-center justify-between gap-3 mb-3">
                            <div>
                                <h4 class="font-bold text-amber-900">لم يتم العثور على الخطة — اختر الأقرب وسجّل ما كنت تبحث عنه</h4>
                                <p class="dre-muted">لم يعد بالإمكان إضافة خطة أو نوع سرطان مخصص جديد. ابحث جيداً أدناه (بنفس منطق البحث في كل الخطط)، ثم اختر أقرب خطة موجودة فعلاً واكتب في الملاحظة بالضبط الخطة التي كنت تبحث عنها ولم تجدها — ستراجعها الإدارة لاحقاً.</p>
                            </div>
                            <button data-action="cancel-custom-plan" class="text-amber-700 hover:text-rose-600"><i class="ri-close-line text-xl"></i></button>
                        </div>
                        <!-- Search EVERY cancer type (official catalog + shared/local
                             custom plans already on file) for a substring match — the SAME
                             planMatches()/grouping logic as the inverted search above and the
                             admin mapping panel, so a plan filed under a cancer type the
                             requester didn't think to check under still surfaces. See
                             renderCustomPlanExistingMatches()/showCustomPlanPanel(). -->
                        <div class="relative mb-3 p-3 rounded-lg bg-indigo-50 border border-indigo-200">
                            <label class="dre-label" for="dreCustomPlanExistingSearch">ابحث مرة أخرى بكل أنواع السرطان قبل المتابعة *</label>
                            <input id="dreCustomPlanExistingSearch" class="dre-input" autocomplete="off" placeholder="اكتب اسم الخطة أو كود البروتوكول...">
                            <p class="dre-muted mt-1">اختر النتيجة الأقرب لما تحتاجه — إذا كانت موجودة ضمن أكثر من نوع سرطان، سنطلب منك تحديد النوع المقصود.</p>
                            <div id="dreCustomPlanExistingDropdown" class="dre-dropdown hidden"></div>
                        </div>
                        <div id="dreCustomPlanChosenBox" class="hidden mb-3 p-3 rounded-lg bg-white border border-emerald-300">
                            <div class="text-xs font-bold text-emerald-700 mb-1">الخطة الأقرب المختارة مؤقتاً:</div>
                            <div id="dreCustomPlanChosenName" class="font-semibold text-slate-700"></div>
                        </div>
                        <div>
                            <label class="dre-label" for="dreCustomPlanNote">اكتب هنا بالضبط الخطة/نوع السرطان الذي كنت تبحث عنه ولم تجده *</label>
                            <textarea id="dreCustomPlanNote" class="dre-input" rows="3" placeholder="مثال: كنت أبحث عن خطة كذا لنوع سرطان كذا ولم أجدها ضمن أي نتيجة"></textarea>
                        </div>
                        <div class="flex gap-2 mt-3">
                            <button data-action="confirm-closest-plan" class="px-4 py-2 rounded-lg bg-amber-600 text-white hover:bg-amber-700">تأكيد اختيار الأقرب مع الملاحظة</button>
                            <button data-action="cancel-custom-plan" class="px-4 py-2 rounded-lg bg-white border text-slate-600">إلغاء</button>
                        </div>
                    </div>
                </div>

                <div id="dreCustomPlanAdminPanel" class="hidden dre-card p-5"></div>

                <div class="dre-card p-5">
                    <div class="flex items-center justify-between mb-3">
                        <h3 class="font-bold text-slate-700">3. ملاحظات</h3>
                        <span class="dre-muted">اختياري</span>
                    </div>
                    <textarea id="dreNotes" class="dre-input" rows="2" placeholder="ملاحظات تشغيلية، سبب التجديد، أو معلومات يحتاجها المراجع..."></textarea>
                    <div class="mt-4 p-4 rounded-xl border-2 border-amber-300 bg-amber-50">
                        <div class="flex items-center gap-2 mb-2">
                            <i class="ri-file-warning-line text-amber-600 text-lg"></i>
                            <label class="font-bold text-amber-900" for="dreNeedsDocUpdate">
                                هل يوجد للمريض مستندات تحتاج الي تحديث او اضافه لملفه الطبي؟
                            </label>
                        </div>
                        <select id="dreNeedsDocUpdate" class="dre-input font-bold text-base border-2 border-amber-400 bg-white">
                            <option value="${NEEDS_DOC_UPDATE_NO}" selected>لا</option>
                            <option value="${NEEDS_DOC_UPDATE_YES}">نعم</option>
                        </select>
                    </div>
                </div>

                <div class="dre-card p-5 border-r-4 border-indigo-300">
                    <div class="flex flex-wrap items-center justify-between gap-3 mb-3">
                        <div>
                            <h3 class="font-bold text-slate-700">4. طلبات إضافية لنفس المريض (اختياري)</h3>
                            <p class="dre-muted mt-1">لديك أكثر من خطة/طلب لهذا المريض؟ اختر نوع الورم مرة واحدة، ثم اختر الخطة الأولى — تُضاف تلقائياً للقائمة بالأسفل بمجرد اكتمالها، ثم اختر الخطة التالية وهكذا (زر "إضافة للقائمة" اختياري وللاستخدام اليدوي فقط). كل طلب في القائمة يُنشأ كسطر منفصل بالسجل والتصدير عند الضغط على "إنشاء الطلب" بالأسفل.</p>
                        </div>
                        <button id="dreAddToQueueBtn" type="button" class="shrink-0 px-4 py-2 rounded-lg bg-indigo-100 text-indigo-800 font-semibold hover:bg-indigo-200"><i class="ri-add-line"></i> إضافة للقائمة</button>
                    </div>
                    <div id="dreQueueList" class="space-y-2"></div>
                </div>

                <div class="dre-card p-5">
                    <div class="flex items-center justify-between gap-3 mb-3">
                        <div>
                            <h3 class="font-bold text-slate-700">5. تأكيد وإنشاء الطلب</h3>
                            <p class="dre-muted">سيتم منع الطلب المكرر المفتوح لنفس المريض والخطة وحالة الدورة.</p>
                        </div>
                        <button id="dreSubmitBtn" class="px-6 py-3 rounded-lg bg-emerald-600 text-white font-bold hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed"><i class="ri-send-plane-line"></i> إنشاء الطلب</button>
                    </div>
                    <p id="dreSubmitHint" class="hidden dre-muted mb-2">سيتم إنشاء جميع الطلبات المضافة للقائمة أعلاه، بالإضافة إلى طلب النموذج الحالي (الخطة المختارة الآن) إن كان مكتملاً — كل طلب كسطر مستقل في السجل والتصدير.</p>
                    <div id="dreSubmitMessage" class="hidden p-3 rounded-lg"></div>
                </div>

                <div class="dre-card p-5">
                    <div class="flex flex-wrap items-end justify-between gap-3 mb-4">
                        <div>
                            <h3 class="font-bold text-slate-700">الطلبات المسجلة حديثاً</h3>
                            <p class="dre-muted">للتأكد من رقم الحالة والطلب قبل التصدير.</p>
                        </div>
                        <div class="flex gap-2">
                            <button data-action="switch-cases-tab" data-tab="requests" id="dreTabRequestsBtn" class="px-4 py-2 rounded-lg bg-indigo-600 text-white">الطلبات</button>
                            <button data-action="switch-cases-tab" data-tab="unified" id="dreTabUnifiedBtn" class="px-4 py-2 rounded-lg bg-slate-100 text-slate-600 hover:bg-slate-200">كل الطلبات (طلبات القرارات + الإيرادات)</button>
                            <button data-action="switch-cases-tab" data-tab="duplicates" id="dreTabDuplicatesBtn" class="px-4 py-2 rounded-lg bg-slate-100 text-slate-600 hover:bg-slate-200">التكرارات المحتملة</button>
                            <button data-action="switch-cases-tab" data-tab="deleted" id="dreTabDeletedBtn" class="px-4 py-2 rounded-lg bg-slate-100 text-slate-600 hover:bg-slate-200">سجل المحذوفات</button>
                        </div>
                    </div>

                    <div id="dreCasesTabRequests">
                        <div class="flex flex-wrap items-end justify-between gap-3 mb-4">
                            <div class="flex flex-wrap gap-2 items-end">
                                <div><label class="dre-label" for="dreCaseStatus">الحالة</label><select id="dreCaseStatus" class="dre-input"><option value="all">الكل</option><option value="READY_TO_SUBMIT">جاهز للتقديم</option><option value="SUBMITTED">تم الإرسال</option><option value="PENDING">معلق</option><option value="ADMIN_LETTER">خطاب إداري</option><option value="FINAL_APPROVED">مقبول نهائي</option><option value="FINAL_DECLINED">مرفوض نهائي</option><option value="CANCELLED">ملغي</option><option value="CLOSED">مغلق</option></select></div>
                                <div><label class="dre-label" for="dreCaseTumorType">نوع السرطان</label><select id="dreCaseTumorType" class="dre-input"><option value="all">الكل</option></select></div>
                                <div><label class="dre-label" for="dreCaseSubmittedBy">تم الإنشاء بواسطة</label><select id="dreCaseSubmittedBy" class="dre-input"><option value="all">الكل</option></select></div>
                                <div><label class="dre-label" for="dreCaseSource">المصدر</label><select id="dreCaseSource" class="dre-input">
                                    <option value="all">الكل</option>
                                    <option value="decree_request_entry">طلبات القرارات (مباشر)</option>
                                    <option value="revenue">وحدة الإيرادات</option>
                                </select></div>
                                <div><label class="dre-label" for="dreCaseDateFrom">من تاريخ</label><input id="dreCaseDateFrom" type="date" class="dre-input"></div>
                                <div><label class="dre-label" for="dreCaseDateTo">إلى تاريخ</label><input id="dreCaseDateTo" type="date" class="dre-input"></div>
                                <div><label class="dre-label" for="dreCaseSearchId">بحث بالرقم القومي أو اسم المريض</label>
                                    <div class="dre-search-box"><i class="ri-user-search-line dre-search-icon"></i><input id="dreCaseSearchId" class="dre-input dre-search-input" placeholder="الرقم القومي، رقم الملف، رقم الطلب، أو اسم المريض"></div>
                                </div>
                                <div><label class="dre-label" for="dreCaseSearchPlan">بحث بنص الخطة العلاجية</label>
                                    <div class="dre-search-box"><i class="ri-file-text-line dre-search-icon"></i><input id="dreCaseSearchPlan" class="dre-input dre-search-input" placeholder="اكتب كلمة أو جزء من نص الخطة"></div>
                                </div>
                                <div><label class="dre-label" for="dreCasesPageSize">عدد الصفوف المعروضة</label><select id="dreCasesPageSize" class="dre-input">
                                    <option value="25" selected>آخر 25 طلب</option>
                                    <option value="50">آخر 50 طلب</option>
                                    <option value="100">آخر 100 طلب</option>
                                    <option value="all">كل الطلبات</option>
                                </select></div>
                            </div>
                            <button id="dreExportBtn" class="px-4 py-2 rounded-lg bg-emerald-600 text-white hover:bg-emerald-700"><i class="ri-file-excel-2-line"></i> تصدير Excel (الطلبات المعروضة فقط)</button>
                            <button id="dreExportSubmissionBtn" class="px-4 py-2 rounded-lg bg-indigo-600 text-white hover:bg-indigo-700"><i class="ri-send-plane-line"></i> تصدير ملف التقديم فقط</button>
                        </div>
                        <div id="dreCasesResultCount" class="dre-muted mb-2"></div>
                        <div id="dreCasesBulkBar" class="flex items-center justify-between mb-2 p-2 rounded-lg flex-wrap gap-2"></div>
                        <div id="dreCasesResults" class="overflow-x-auto"></div>
                    </div>

                    <div id="dreCasesTabUnified" class="hidden">
                        <div class="mb-4 p-3 rounded-lg bg-sky-50 border border-sky-200 text-sm text-sky-800">
                            هذا التبويب يجمع طلبات القرارات (هذه الوحدة) وطلبات تجديد القرارات المسجلة من وحدة الإيرادات في جدول واحد، مع عمود "المصدر" لمعرفة من أين جاء كل سطر. هذا للعرض والتصدير فقط — التعديل والحذف يتمّان من التبويب الخاص بكل وحدة.
                        </div>
                        <div class="flex flex-wrap items-end justify-between gap-3 mb-4">
                            <div class="flex flex-wrap gap-2 items-end">
                                <div><label class="dre-label" for="dreUniSource">المصدر</label><select id="dreUniSource" class="dre-input">
                                    <option value="all">الكل</option>
                                    <option value="DECREE_REQUEST">طلبات القرارات</option>
                                    <option value="REVENUE">وحدة الإيرادات (التجديد)</option>
                                </select></div>
                                <div><label class="dre-label" for="dreUniDateFrom">من تاريخ</label><input id="dreUniDateFrom" type="date" class="dre-input"></div>
                                <div><label class="dre-label" for="dreUniDateTo">إلى تاريخ</label><input id="dreUniDateTo" type="date" class="dre-input"></div>
                                <div><label class="dre-label" for="dreUniSearch">بحث</label>
                                    <div class="dre-search-box"><i class="ri-search-line dre-search-icon"></i><input id="dreUniSearch" class="dre-input dre-search-input" placeholder="المريض أو الخطة أو الرقم القومي"></div>
                                </div>
                                <div><label class="dre-label" for="dreUniPageSize">عدد الصفوف المعروضة</label><select id="dreUniPageSize" class="dre-input">
                                    <option value="25" selected>آخر 25</option>
                                    <option value="50">آخر 50</option>
                                    <option value="100">آخر 100</option>
                                    <option value="all">الكل</option>
                                </select></div>
                            </div>
                            <button id="dreUniExportBtn" class="px-4 py-2 rounded-lg bg-emerald-600 text-white hover:bg-emerald-700"><i class="ri-file-excel-2-line"></i> تصدير Excel (المعروض فقط)</button>
                        </div>
                        <div id="dreUniResultCount" class="dre-muted mb-2"></div>
                        <div id="dreUniResults" class="overflow-x-auto"></div>
                    </div>

                    <div id="dreCasesTabDuplicates" class="hidden">
                        <div class="mb-4 p-3 rounded-lg bg-sky-50 border border-sky-200 text-sm text-sky-800">
                            يقارن هذا التبويب طلبات التجديد المسجلة من صفحة الإيرادات (وحدة المتابعة) بطلبات القرارات المسجلة هنا، بناءً على نفس المريض ونفس الخطة العلاجية (بعد الربط أدناه)، لاكتشاف التكرار المحتمل بين الوحدتين.
                        </div>
                        <div id="dreMappingPanel" class="mb-5"></div>
                        <div class="flex items-center justify-between mb-3 flex-wrap gap-2">
                            <h4 class="font-bold text-slate-700">التكرارات المحتملة</h4>
                            <label class="flex items-center gap-2 text-sm text-slate-600">
                                <input type="checkbox" id="dreDupShowConfirmed"> إظهار المؤكد أنها ليست تكراراً أيضاً
                            </label>
                        </div>
                        <div id="dreDuplicatesResults" class="overflow-x-auto"></div>
                    </div>

                    <div id="dreCasesTabDeleted" class="hidden">
                        <div class="mb-4 p-3 rounded-lg bg-rose-50 border border-rose-200 text-sm text-rose-800">
                            كل طلب محذوف يُحفظ هنا تلقائياً قبل حذفه (مع الحالة، الطلبات المرفقة، ومن قام بالحذف ومتى)، ويمكن استعادته في أي وقت بنفس رقمه الأصلي.
                        </div>
                        <div id="dreDeletedResultCount" class="dre-muted mb-2"></div>
                        <div id="dreDeletedResults" class="overflow-x-auto"></div>
                    </div>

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
                                <label class="dre-label" for="dreEditTumorType">نوع السرطان الفعلي للمريض *</label>
                                <select id="dreEditTumorType" class="dre-input">
                                    <option value="">اختر نوع السرطان</option>
                                </select>
                                <p id="dreEditCancerTypeHint" class="hidden mt-1 text-xs text-rose-600"></p>
                            </div>
                            <div><label class="dre-label" for="dreEditDiagnosisCode">كود التشخيص</label><input id="dreEditDiagnosisCode" class="dre-input" placeholder="اتركه فارغاً إذا لم يكن مطلوباً"></div>
                        </div>
                        <div class="mt-3"><label class="dre-label" for="dreEditNotes">ملاحظات</label><textarea id="dreEditNotes" class="dre-input" rows="3"></textarea></div>
                        <div class="mt-3 p-4 rounded-xl border-2 border-amber-300 bg-amber-50">
                            <div class="flex items-center gap-2 mb-2">
                                <i class="ri-file-warning-line text-amber-600 text-lg"></i>
                                <label class="font-bold text-amber-900" for="dreEditNeedsDocUpdate">
                                    هل يوجد للمريض مستندات تحتاج الي تحديث او اضافه لملفه الطبي؟
                                </label>
                            </div>
                            <select id="dreEditNeedsDocUpdate" class="dre-input font-bold text-base border-2 border-amber-400 bg-white">
                                <option value="${NEEDS_DOC_UPDATE_NO}">لا</option>
                                <option value="${NEEDS_DOC_UPDATE_YES}">نعم</option>
                            </select>
                        </div>
                        <p class="dre-muted mt-2">لتغيير المريض نفسه، يُفضّل حذف هذا الطلب وإنشاء طلب جديد بدلاً من التعديل، حفاظاً على سجل الطلبات المكررة. تغيير الخطة العلاجية هنا متاح ومسموح.</p>
                        <div class="flex gap-2 mt-3"><button id="dreSaveCaseEditBtn" class="px-4 py-2 rounded-lg bg-indigo-600 text-white hover:bg-indigo-700">حفظ التعديل</button><button data-action="cancel-case-edit" class="px-4 py-2 rounded-lg bg-white border text-slate-600">إلغاء</button></div>
                    </div>
                </div>

                <!-- Disambiguation modal for the inverted ("search all cancer
                     types") plan search — see openCrossCancerTypeModal(). Only
                     shown when the chosen plan name matches rows under more
                     than one cancer type; picking one calls chooseGlobalPlanRow(). -->
                <div id="dreCrossCancerTypeModal" class="hidden dre-modal-overlay">
                    <div class="dre-modal-panel">
                        <div class="flex items-start justify-between gap-3 mb-1">
                            <h3 class="font-bold text-slate-800">هذه الخطة موجودة ضمن أكثر من نوع سرطان</h3>
                            <button data-action="close-cross-cancer-modal" class="text-slate-400 hover:text-rose-600"><i class="ri-close-line text-xl"></i></button>
                        </div>
                        <p class="dre-muted mb-3" id="dreCrossCancerTypeModalSubtitle"></p>
                        <div id="dreCrossCancerTypeOptions" class="space-y-2"></div>
                    </div>
                </div>
            </div>`;

        wireEvents(section);
        return section;
    }

    // ─── Keyboard navigation for search dropdowns (patient / plan / edit-plan) ──
    // Shared by every dropdown built from a list of `.dre-result` rows (plus
    // the optional "add custom plan" row). ArrowDown/ArrowUp move a highlight,
    // Enter picks the highlighted row (or the first row if nothing has been
    // highlighted yet, so a fast typist can just type + Enter), Escape closes
    // the dropdown without picking anything.
    function getDropdownItems(dropdownEl) {
        return Array.from(dropdownEl.querySelectorAll('.dre-result[data-patient-id], .dre-result[data-plan-id], .dre-result[data-edit-plan-id], .dre-result[data-global-plan-group-index], .dre-result[data-custom-global-group-index], .dre-result[data-custom-panel-group-index], .dre-result[data-custom-panel-server-id], .dre-result[data-custom-panel-local-id], [data-action="show-custom-plan"]'));
    }

    function highlightDropdownItem(dropdownEl, index) {
        const items = getDropdownItems(dropdownEl);
        items.forEach(el => el.classList.remove('dre-result-active'));
        if (index >= 0 && index < items.length) {
            items[index].classList.add('dre-result-active');
            items[index].scrollIntoView({ block: 'nearest' });
        }
        dropdownActiveIndex.set(dropdownEl, index);
    }

    function resetDropdownHighlight(dropdownEl) {
        if (dropdownEl) dropdownActiveIndex.set(dropdownEl, -1);
    }

    function handleDropdownKeydown(event, dropdownEl) {
        if (!dropdownEl || dropdownEl.classList.contains('hidden')) return;
        const items = getDropdownItems(dropdownEl);
        if (!items.length) return;
        let index = dropdownActiveIndex.has(dropdownEl) ? dropdownActiveIndex.get(dropdownEl) : -1;
        if (event.key === 'ArrowDown') {
            event.preventDefault();
            index = (index + 1) % items.length;
            highlightDropdownItem(dropdownEl, index);
        } else if (event.key === 'ArrowUp') {
            event.preventDefault();
            index = index <= 0 ? items.length - 1 : index - 1;
            highlightDropdownItem(dropdownEl, index);
        } else if (event.key === 'Enter') {
            event.preventDefault();
            const target = items[index >= 0 ? index : 0];
            target?.click();
        } else if (event.key === 'Escape') {
            dropdownEl.classList.add('hidden');
            resetDropdownHighlight(dropdownEl);
        }
    }

    function dropdownHintHtml() {
        return '<div class="dre-dropdown-hint">استخدم الأسهم ↑ ↓ للتنقل، واضغط Enter للاختيار، أو Esc للإغلاق</div>';
    }

    // ─── Generic "searchable select" enhancement ────────────────────────
    // Wraps a plain <select> in a small text-input + filterable dropdown
    // (same visual language/keyboard nav as the patient/plan search boxes
    // above — dre-dropdown/dre-result/handleDropdownKeydown) so long
    // option lists (cancer types, categories, matched plans, statuses,
    // submitters...) can be typed-to-filter instead of scrolled through
    // one-by-one. The underlying <select> stays in the DOM (visually
    // hidden via .dre-searchable-native) and remains the single source
    // of truth for .value/.disabled/'change' — picking an item in the
    // custom list just sets select.value and dispatches a real 'change'
    // event on it, so every existing addEventListener('change', ...) and
    // querySelector(...).value read elsewhere in this file keeps working
    // completely unchanged.
    //
    // IDEMPOTENT + safe to call repeatedly: if the select is already
    // wrapped, this just refreshes the visible text/option list instead
    // of wrapping twice. Call it again any time a select's <option>s or
    // .value get rewritten by other code (rewriting innerHTML or setting
    // .value directly does NOT fire a 'change' event on its own, so the
    // visible search box needs an explicit nudge to catch up) — see the
    // call sites next to renderCancerTypeOptions(), renderCategoryOptions(),
    // populateSubmittedByFilter(), openCaseUpdate(), openCaseEdit(),
    // selectPlan(), renderCustomPlanAdminPanel(), and renderMappingPanel().
    // Selects that get torn down and rebuilt wholesale (their parent's
    // innerHTML replaced, e.g. the per-row mapping cascade and the
    // duplicate-tracker plan-mapping panel) are brand-new nodes on every
    // render and simply get freshly wrapped each time, which is expected.
    function makeSelectSearchable(select) {
        if (!select) return;
        const existingWrapper = select.parentElement;
        if (existingWrapper?.classList?.contains('dre-searchable-select')) {
            syncSearchableSelectDisplay(select);
            return;
        }
        const wrapper = document.createElement('div');
        wrapper.className = 'dre-searchable-select';
        select.parentNode.insertBefore(wrapper, select);
        wrapper.appendChild(select);
        select.classList.add('dre-searchable-native');
        select.tabIndex = -1;

        const input = document.createElement('input');
        input.type = 'text';
        input.autocomplete = 'off';
        input.className = 'dre-input dre-searchable-input';
        wrapper.appendChild(input);

        const dropdown = document.createElement('div');
        dropdown.className = 'dre-dropdown hidden';
        wrapper.appendChild(dropdown);

        function openList(filterText) {
            if (select.disabled) return;
            const q = (filterText || '').trim().toLowerCase();
            // Exclude the placeholder option (value="", e.g. "اختر نوع
            // السرطان") from the results — it's an instruction, not a
            // real choice, and should never appear as a clickable row.
            const matches = Array.from(select.options)
                .filter(o => o.value !== '')
                .filter(o => !q || o.textContent.toLowerCase().includes(q));
            dropdown.innerHTML = matches.length
                ? dropdownHintHtml() + matches.map(o => `<div class="dre-result" data-search-select-value="${escapeHtml(o.value)}">${escapeHtml(o.textContent)}</div>`).join('')
                : '<div class="p-3 text-sm text-slate-500">لا توجد نتائج مطابقة</div>';
            dropdown.classList.remove('hidden');
            resetDropdownHighlight(dropdown);
        }

        input.addEventListener('focus', () => openList(''));
        input.addEventListener('input', () => openList(input.value));
        input.addEventListener('keydown', (e) => handleDropdownKeydown(e, dropdown));
        // A blur fired by clicking a dropdown item would otherwise hide
        // the dropdown before the click's own handler runs, so the hide
        // is delayed slightly — same pattern used for the patient/plan
        // search boxes elsewhere in this file.
        input.addEventListener('blur', () => setTimeout(() => dropdown.classList.add('hidden'), 150));
        dropdown.addEventListener('mousedown', (event) => {
            event.preventDefault();
            const item = event.target.closest('[data-search-select-value]');
            if (!item) return;
            select.value = item.dataset.searchSelectValue;
            select.dispatchEvent(new Event('change', { bubbles: true }));
            dropdown.classList.add('hidden');
        });
        // Keeps the visible input text correct whenever the select's
        // value changes THROUGH a real 'change' event (including the
        // dispatch two lines above, and any other code that fires one).
        select.addEventListener('change', () => syncSearchableSelectDisplay(select));

        syncSearchableSelectDisplay(select);
    }

    function syncSearchableSelectDisplay(select) {
        const wrapper = select.parentElement;
        const input = wrapper?.querySelector(':scope > input.dre-searchable-input');
        if (!input) return;
        const opt = select.options[select.selectedIndex];
        // A real selection is any option with a non-empty value; the
        // value="" option is always the "اختر..." instruction, never an
        // actual choice, so it must never be written into the input as
        // if the user had typed/selected it — it belongs in the greyed
        // placeholder attribute instead.
        const hasRealSelection = !!(opt && opt.value !== '');
        input.value = hasRealSelection ? opt.textContent : '';
        input.disabled = select.disabled;
        input.placeholder = opt ? opt.textContent : 'اكتب للبحث أو اختر...';
        input.classList.toggle('bg-slate-100', select.disabled);
    }

    function wireEvents(section) {
        const patientInput = section.querySelector('#drePatientSearch');
        const planInput = section.querySelector('#drePlanSearch');
        const cancerTypeSelect = section.querySelector('#dreCancerType');
        const requestCategorySelect = section.querySelector('#dreRequestCategory');
        const caseSearchId = section.querySelector('#dreCaseSearchId');
        const caseSearchPlan = section.querySelector('#dreCaseSearchPlan');
        const status = section.querySelector('#dreCaseStatus');

        const patientDropdown = section.querySelector('#drePatientDropdown');
        const planDropdown = section.querySelector('#drePlanDropdown');
        const editPlanInput = section.querySelector('#dreEditPlanSearch');
        const editPlanDropdown = section.querySelector('#dreEditPlanDropdown');

        patientInput.addEventListener('input', () => {
            clearTimeout(patientSearchTimer);
            patientSearchTimer = setTimeout(searchPatientsUI, SEARCH_DEBOUNCE_MS);
        });
        patientInput.addEventListener('focus', searchPatientsUI);
        patientInput.addEventListener('keydown', (e) => handleDropdownKeydown(e, patientDropdown));
        planInput.addEventListener('input', filterPlansUI);
        planInput.addEventListener('focus', filterPlansUI);
        planInput.addEventListener('keydown', (e) => handleDropdownKeydown(e, planDropdown));
        const globalPlanToggle = section.querySelector('#dreGlobalPlanToggle');
        const globalPlanInput = section.querySelector('#dreGlobalPlanSearch');
        const globalPlanDropdown = section.querySelector('#dreGlobalPlanDropdown');
        globalPlanToggle?.addEventListener('click', toggleGlobalPlanSearch);
        globalPlanInput?.addEventListener('input', filterGlobalPlansUI);
        globalPlanInput?.addEventListener('focus', filterGlobalPlansUI);
        globalPlanInput?.addEventListener('keydown', (e) => handleDropdownKeydown(e, globalPlanDropdown));
        // "Possible existing matches" search inside the "add custom plan"
        // panel — see renderCustomPlanExistingMatches() above. This input
        // is a single fixed element in the template (unlike the per-row
        // mapping-global-search inputs below), so it's wired directly
        // rather than via delegation.
        const customPlanExistingInput = section.querySelector('#dreCustomPlanExistingSearch');
        const customPlanExistingDropdown = section.querySelector('#dreCustomPlanExistingDropdown');
        customPlanExistingInput?.addEventListener('input', () => renderCustomPlanExistingMatches(customPlanExistingInput.value));
        customPlanExistingInput?.addEventListener('focus', () => renderCustomPlanExistingMatches(customPlanExistingInput.value));
        customPlanExistingInput?.addEventListener('keydown', (e) => handleDropdownKeydown(e, customPlanExistingDropdown));
        cancerTypeSelect.addEventListener('change', (e) => onCancerTypeChange(e.target.value));
        requestCategorySelect.addEventListener('change', (e) => onRequestCategoryChange(e.target.value));
        // The diagnosis-code <select> only exists in the DOM once a plan
        // that requires one has been picked (it's injected by selectPlan),
        // so it's wired via delegation instead of a direct listener.
        section.addEventListener('input', (event) => {
            const input = event.target.closest('input[data-mapping-global-search="true"]');
            if (input) renderCustomPlanGlobalSearchResults(Number(input.dataset.customPlanId), input.value);
        });
        section.addEventListener('focusin', (event) => {
            const input = event.target.closest('input[data-mapping-global-search="true"]');
            if (input && input.value.trim().length >= 2) renderCustomPlanGlobalSearchResults(Number(input.dataset.customPlanId), input.value);
        });
        section.addEventListener('keydown', (event) => {
            const input = event.target.closest('input[data-mapping-global-search="true"]');
            if (!input) return;
            const dropdown = section.querySelector(`[data-mapping-global-dropdown="true"][data-custom-plan-id="${Number(input.dataset.customPlanId)}"]`);
            handleDropdownKeydown(event, dropdown);
        });
        section.addEventListener('change', (event) => {

            if (event.target.id === 'dreDiagnosisCode') { maybeAutoQueueCurrentSelection(); return; }
            // Delegated the same way as dreDiagnosisCode above: the
            // mapping-cascade <select>s only exist once a pending custom
            // plan is rendered in renderCustomPlanAdminPanel(), and there
            // can be several — one triplet per pending custom plan — so
            // they're identified by data-mapping-field/data-custom-plan-id
            // rather than a fixed id.
            const mappingField = event.target.dataset.mappingField;
            const mappingCustomPlanId = event.target.dataset.customPlanId;
            if (mappingField && mappingCustomPlanId) {
                const id = Number(mappingCustomPlanId);
                const value = event.target.value;
                if (mappingField === 'cancerType') onMappingCancerTypeChange(id, value);
                else if (mappingField === 'category') onMappingCategoryChange(id, value);
                else if (mappingField === 'plan') onMappingPlanChange(id, value);
            }
        });
        caseSearchId.addEventListener('input', () => {
            renderCases();
            clearTimeout(caseSearchExpandTimer);
            caseSearchExpandTimer = setTimeout(maybeExpandSearchFromServer, SEARCH_DEBOUNCE_MS);
        });
        caseSearchPlan.addEventListener('input', () => {
            renderCases();
            clearTimeout(caseSearchExpandTimer);
            caseSearchExpandTimer = setTimeout(maybeExpandSearchFromServer, SEARCH_DEBOUNCE_MS);
        });
        status.addEventListener('change', renderCases);
        section.querySelector('#dreCaseTumorType').addEventListener('change', renderCases);
        section.querySelector('#dreCaseSubmittedBy').addEventListener('change', renderCases);
        section.querySelector('#dreCaseSource').addEventListener('change', renderCases);
        section.querySelector('#dreCaseDateFrom').addEventListener('change', renderCases);
        section.querySelector('#dreCaseDateTo').addEventListener('change', renderCases);
        section.querySelector('#dreCasesPageSize').addEventListener('change', renderCases);
        section.querySelector('#dreUniSource').addEventListener('change', renderUnified);
        section.querySelector('#dreUniDateFrom').addEventListener('change', renderUnified);
        section.querySelector('#dreUniDateTo').addEventListener('change', renderUnified);
        section.querySelector('#dreUniSearch').addEventListener('input', renderUnified);
        section.querySelector('#dreUniPageSize').addEventListener('change', renderUnified);
        section.querySelector('#dreUniExportBtn').addEventListener('click', exportUnified);
        section.querySelector('#dreDupShowConfirmed').addEventListener('change', (e) => {
            dupShowConfirmed = e.target.checked;
            renderDuplicates();
        });
        // Delegated: the bulk toolbar and cases table are rebuilt on
        // every renderCases() call, so their checkboxes/buttons are
        // wired here once instead of per-render.
        section.querySelector('#dreCasesBulkBar').addEventListener('click', handleCasesBulkBarClick);
        section.querySelector('#dreCasesResults').addEventListener('change', handleCasesResultsChange);
        section.querySelector('#dreSubmitBtn').addEventListener('click', submitCase);
        section.querySelector('#dreAddToQueueBtn').addEventListener('click', addCurrentFormToQueue);
        section.querySelector('#dreClearBtn').addEventListener('click', clearForm);
        section.querySelector('#dreRefreshBtn').addEventListener('click', refreshAll);
        section.querySelector('#dreExportBtn').addEventListener('click', exportCases);
        section.querySelector('#dreExportSubmissionBtn').addEventListener('click', exportSubmissionOnly);
        section.querySelector('#dreSaveCaseUpdateBtn').addEventListener('click', saveCaseUpdate);
        section.querySelector('#dreSaveCaseEditBtn').addEventListener('click', saveCaseEdit);
        editPlanInput.addEventListener('input', filterEditPlansUI);
        editPlanInput.addEventListener('focus', filterEditPlansUI);
        editPlanInput.addEventListener('keydown', (e) => handleDropdownKeydown(e, editPlanDropdown));
        section.addEventListener('click', handleClick);
        // Enhance every persistent <select> on the page with the
        // type-to-filter search box (see makeSelectSearchable() above).
        // Selects that get rebuilt dynamically later (dreCancerType,
        // dreRequestCategory, dreCaseSubmittedBy, dreDiagnosisCode, the
        // per-row mapping cascade, the duplicate-tracker plan mapping)
        // are (re-)enhanced right after whatever code rewrites their
        // options/value — see the comment on makeSelectSearchable().
        // dreRequestCategory (فئة الخطة) is deliberately excluded: it's a
        // short, fixed list (see REQUEST_CATEGORY_ORDER) that never grows
        // the way cancer types/plans do, so it stays a plain <select>
        // rather than being wrapped in a search box.
        [
            'dreCancerType',
            'dreNeedsDocUpdate', 'dreCaseStatus', 'dreCaseTumorType',
            'dreCaseSubmittedBy', 'dreCaseSource', 'dreCasesPageSize', 'dreUniSource',
            'dreUniPageSize', 'dreUpdateStatus', 'dreEditTumorType',
            'dreEditNeedsDocUpdate',
        ].forEach(id => makeSelectSearchable(section.querySelector(`#${id}`)));
        renderQueueList();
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

    // Resolves the logged-in user's display name, so it can be stamped onto
    // every submitted entry as p_submitted_by (see buildPayloadFromCurrentForm
    // below). shared-utils.js has no dedicated "get current username" call,
    // but it does expose fetchUserNamesBatch() (profiles.full_name lookup,
    // shared cache) — so we resolve the current user's id the same way
    // getSharedRole() does internally, then reuse that existing batch lookup
    // for a single id. Falls back to the auth email if profiles.full_name is
    // empty/'غير معروف', and to '' only if there's no session at all.
    function getCurrentUserId() {
        if (global.currentUser?.user?.id) return global.currentUser.user.id;
        const token = localStorage.getItem('access_token');
        if (token) {
            try { return JSON.parse(atob(token.split('.')[1])).sub; } catch (_) {}
        }
        return null;
    }

    async function getUsername() {
        try {
            const userId = getCurrentUserId();
            if (userId && typeof global.fetchUserNamesBatch === 'function') {
                const names = await global.fetchUserNamesBatch([userId]);
                const name = names?.[userId];
                if (name && name !== 'غير معروف') return name;
            }
        } catch (_) {}
        return global.currentUser?.user?.email || '';
    }

    // Cached once per page load (see requireAllowedRole()) rather than
    // re-resolved on every submit, so a slow/failed getSharedUser() call
    // can't delay or block case creation — submission still proceeds with
    // whatever username was resolved at load time (possibly '').
    let currentUsername = '';

    async function requireAllowedRole() {
        const role = await getRoleName();
        currentUsername = await getUsername();
        if (!ALLOWED_ROLES.includes(role)) {
            const notice = getSection()?.querySelector('#dreAccessNotice');
            if (notice) {
                notice.textContent = 'هذه الوحدة متاحة لمستخدمي RCM المخولين فقط.';
                notice.classList.remove('hidden');
            }
            throw new Error('غير مصرح باستخدام وحدة تسجيل طلبات القرارات');
        }
        canDeleteCases = DELETE_ALLOWED_ROLES.includes(role);
        canPromoteCustomPlans = PROMOTE_ALLOWED_ROLES.includes(role);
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
        const customGlobalGroup = event.target.closest('[data-custom-global-group-index]');
        if (customGlobalGroup) {
            const customPlanId = Number(customGlobalGroup.dataset.customPlanId);
            const groups = customPlanGlobalSearchGroups.get(customPlanId) || [];
            const group = groups[Number(customGlobalGroup.dataset.customGlobalGroupIndex)];
            if (!group) return;
            if (group.rows.length === 1) chooseCustomPlanGlobalRow(customPlanId, group.rows[0]);
            else openCrossCancerTypeModal(group, { mode: 'mapping', customPlanId });
            return;
        }
        // "Possible existing matches" box inside the "add custom plan"
        // panel — see renderCustomPlanExistingMatches()/showCustomPlanPanel().
        const customPanelGroup = event.target.closest('[data-custom-panel-group-index]');
        if (customPanelGroup) {
            const group = customPlanExistingGroups[Number(customPanelGroup.dataset.customPanelGroupIndex)];
            if (!group) return;
            if (group.rows.length === 1) choosePlanFromCustomPanel(group.rows[0]);
            else openCrossCancerTypeModal(group, { mode: 'customPanel', customPlanId: null });
            return;
        }
        const customPanelServer = event.target.closest('[data-custom-panel-server-id]');
        if (customPanelServer) {
            hideCustomPlanPanel();
            applyServerCustomPlan(Number(customPanelServer.dataset.customPanelServerId));
            toast('توجد بالفعل خطة مخصصة قريبة من هذا الاسم — تم اختيارها بدلاً من إنشاء خطة جديدة', 'info');
            return;
        }
        const customPanelLocal = event.target.closest('[data-custom-panel-local-id]');
        if (customPanelLocal) {
            const found = localCustomPlans.find(p => Number(p.id) === Number(customPanelLocal.dataset.customPanelLocalId));
            if (found) {
                hideCustomPlanPanel();
                applyLocalCustomPlan(found);
                toast('توجد بالفعل خطة مخصصة قريبة من هذا الاسم على هذا الجهاز — تم اختيارها بدلاً من إنشاء خطة جديدة', 'info');
            }
            return;
        }
        const globalGroup = event.target.closest('[data-global-plan-group-index]');

        if (globalGroup) {
            const group = globalPlanGroups[Number(globalGroup.dataset.globalPlanGroupIndex)];
            if (!group) return;
            if (group.rows.length === 1) chooseGlobalPlanRow(group.rows[0]);
            else openCrossCancerTypeModal(group);
            return;
        }
        const crossVariant = event.target.closest('[data-cross-variant-index]');
        if (crossVariant) {
            const row = crossCancerModalVariants[Number(crossVariant.dataset.crossVariantIndex)];
            if (row) {
                if (crossCancerModalContext.mode === 'mapping') chooseCustomPlanGlobalRow(crossCancerModalContext.customPlanId, row);
                else if (crossCancerModalContext.mode === 'customPanel') choosePlanFromCustomPanel(row);
                else chooseGlobalPlanRow(row);
            }
            return;
        }

        // The X button always closes. A direct hit on the overlay itself
        // (event.target === the overlay, i.e. a real backdrop click, not
        // a click somewhere inside the panel that merely bubbled up to
        // it) closes too — checked by identity rather than .closest() so
        // clicks anywhere inside the white panel are never mistaken for
        // a backdrop click.
        if (event.target.closest('button[data-action="close-cross-cancer-modal"]')) {
            closeCrossCancerTypeModal();
            return;
        }
        if (event.target.id === 'dreCrossCancerTypeModal') {
            closeCrossCancerTypeModal();
            return;
        }
        const editPlan = event.target.closest('[data-edit-plan-id]');
        if (editPlan) {
            const found = catalog.find(x => Number(x.id) === Number(editPlan.dataset.editPlanId));
            if (found) selectEditPlan(found);
            return;
        }
        const localPlan = event.target.closest('[data-local-plan-id]');
        if (localPlan) {
            const found = localCustomPlans.find(x => Number(x.id) === Number(localPlan.dataset.localPlanId));
            if (found) applyLocalCustomPlan(found);
            return;
        }
        const serverPlan = event.target.closest('[data-server-custom-plan-id]');
        if (serverPlan) {
            applyServerCustomPlan(Number(serverPlan.dataset.serverCustomPlanId));
            return;
        }
        const action = event.target.closest('[data-action]')?.dataset.action;
        if (action === 'show-new-patient') showNewPatientPanel();
        if (action === 'cancel-new-patient') hideNewPatientPanel();
        if (action === 'create-patient') createPatient();
    }

    // ---- Locally-cached custom plans ---------------------------------
    // See LOCAL_CUSTOM_PLANS_KEY comment above for why these exist.

    function loadLocalCustomPlans() {
        try {
            const raw = localStorage.getItem(LOCAL_CUSTOM_PLANS_KEY);
            const parsed = raw ? JSON.parse(raw) : [];
            localCustomPlans = Array.isArray(parsed) ? parsed : [];
        } catch (_) {
            localCustomPlans = [];
        }
    }

    function persistLocalCustomPlans() {
        try {
            localStorage.setItem(LOCAL_CUSTOM_PLANS_KEY, JSON.stringify(localCustomPlans));
        } catch (_) {
            // localStorage can throw (private mode, quota, etc.) — the
            // current-session draft still works via selectedCustomPlan,
            // it just won't be remembered for next time.
        }
    }

    // Adds (or updates, if the name already matches) a custom plan to the
    // local cache so it appears in the dropdown next time, without needing
    // a server round-trip or admin approval.
    function rememberLocalCustomPlan(plan) {
        const key = plan.name.trim().toLowerCase();
        const idx = localCustomPlans.findIndex(p => p.name.trim().toLowerCase() === key);
        const record = {
            id: idx >= 0 ? localCustomPlans[idx].id : Date.now(),
            name: plan.name,
            websiteName: plan.websiteName,
            websiteCode: plan.websiteCode,
            value: plan.value,
            cycle: plan.cycle,
            savedAt: new Date().toISOString(),
        };
        if (idx >= 0) localCustomPlans[idx] = record;
        else localCustomPlans.unshift(record);
        persistLocalCustomPlans();
    }

    function localCustomPlanMatches(plan, query) {
        if (!query) return true;
        const q = query.toLowerCase();
        return [plan.name, plan.websiteName, plan.websiteCode].filter(Boolean).join(' ').toLowerCase().includes(q);
    }

    // Re-selects a previously-saved local custom plan the same way
    // saveCustomPlanDraft() applies a brand-new one, so it can be reused
    // with one click instead of re-typing everything.
    function applyLocalCustomPlan(plan) {
        selectedPlan = null;
        selectedCustomPlan = { name: plan.name, websiteName: plan.websiteName, websiteCode: plan.websiteCode, value: plan.value, cycle: plan.cycle };
        renderSelectedCustomPlanCard(selectedCustomPlan);
        const section = getSection();
        if (section) section.querySelector('#drePlanSearch').value = plan.name;
        getSection()?.querySelector('#drePlanDropdown')?.classList.add('hidden');
        toast('تم استخدام الخطة المخصصة المحفوظة مسبقاً', 'info');
        maybeAutoQueueCurrentSelection();
    }

    // ---- Server-shared custom plans (decree_custom_treatment_plans) ---
    // Selects a custom plan that was previously added by ANY user/device
    // (loaded into serverCustomPlans by loadCatalog()) — the cross-device
    // counterpart to applyLocalCustomPlan(). This is what lets someone
    // reuse a custom plan a colleague already added instead of re-typing
    // the same name/code/value from scratch.
    function applyServerCustomPlan(id) {
        const plan = serverCustomPlans.find(p => Number(p.id) === Number(id));
        if (!plan) return;
        selectedPlan = null;
        selectedCustomPlan = {
            name: plan.reception_display_name,
            websiteName: plan.website_submission_treatment_plan || plan.reception_display_name,
            websiteCode: plan.website_protocol_code || null,
            value: plan.full_value ?? null,
            cycle: plan.cycle_category || 'NON_CYCLE',
            // Kept so submitCase() can tell the RPC this draft already has a
            // matching server-side row instead of letting it create a
            // second, near-duplicate decree_custom_treatment_plans entry.
            serverCustomPlanId: plan.id,
        };
        renderSelectedCustomPlanCard(selectedCustomPlan);
        const section = getSection();
        if (section) section.querySelector('#drePlanSearch').value = plan.reception_display_name;
        getSection()?.querySelector('#drePlanDropdown')?.classList.add('hidden');
        toast('تم استخدام خطة مخصصة مضافة سابقاً (متاحة لكل المستخدمين)', 'info');
        maybeAutoQueueCurrentSelection();
    }

    // Supabase/PostgREST enforces its OWN server-side row cap (project
    // Settings -> API -> "Max Rows", default 1000) on every request,
    // completely independent of the `?limit=` query param — a request for
    // limit=5000 against a project still capped at 1000 silently comes
    // back with only the first 1000 rows and no error. With
    // frequency_rank tied at 999999 for most plans, the query's secondary
    // sort (reception_display_name.asc) takes over, so a 1000-row cap
    // cuts the catalog off partway through the Arabic alphabet — losing
    // everything from roughly "ه"/"و"/"ي" onward. That matches this bug
    // exactly: hormonal plans (all named "هرموني ...") missing from
    // search while confirmed present and active in the DB. Paginating
    // with the Range header fetches every page regardless of that
    // project setting, so the catalog is never silently short.
    // EGRESS FIX: fetch AT MOST `maxRows` rows (newest first, as ordered by the
    // url). CASE_LIMIT / DUP_LIMIT are row CAPS, but they used to be handed to
    // fetchAllPages() as its *page size*, which then walked the WHOLE table
    // (plus a count(*) over the heavy view) on every load/refresh. This pages
    // with ?limit=&offset= (gzip stays on), advances by the rows actually
    // received (so a server max-rows cap can't truncate silently), makes no
    // count request, and stops at maxRows.
    async function fetchUpTo(url, maxRows, pageSize = 500) {
        const clean = String(url)
            .replace(/([?&])(limit|offset)=\d+/g, '$1')
            .replace(/&&+/g, '&').replace('?&', '?').replace(/[?&]+$/, '');
        const sep = clean.includes('?') ? '&' : '?';
        let offset = 0, rows = [];
        while (rows.length < maxRows) {
            const want = Math.min(pageSize, maxRows - rows.length);
            const res = await axios.get(`${clean}${sep}limit=${want}&offset=${offset}`, { headers: getHeaders() });
            const page = res.data || [];
            rows = rows.concat(page);
            if (page.length < want) break;   // short page = end of data (pageSize 500 is below Supabase's default 1000 max-rows cap)
            offset += page.length;
        }
        return rows;
    }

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

    let _catalogFetchedAt = 0, _catalogRaw = null;
    const CATALOG_OPEN_CACHE_MS = 5 * 60 * 1000;
    async function loadCatalog(opts) {
        // Load every ACTIVE plan, not just the ones flagged
        // approved_for_automatic_use — that flag turned out to be the exact
        // inverse of review_required (i.e. it silently excluded every plan
        // that needs review from search entirely, ~387 of 500 rows,
        // including almost all "هرموني" plans). Search should surface every
        // active plan; review_required is now shown as a badge on the
        // result instead of being a hidden gate. See renderPlanResults()
        // and selectPlan() for where that badge is rendered.
        const base = `${SUPABASE_URL}/rest/v1/decree_treatment_plans?select=id,plan_group_id,cycle_category,reception_display_name,website_submission_treatment_plan,website_protocol_code,current_full_value,diagnosis_codes,diagnosis_names,diagnosis_required,review_required,frequency_rank,is_active,created_at,default_request_category,mdt_treatment_plan_text,medical_report_treatment_plan_text,cancer_type_group,approved_for_automatic_use&is_active=eq.true&order=frequency_rank.asc,reception_display_name.asc&limit=${CATALOG_LIMIT}`;
        const aliasUrl = `${SUPABASE_URL}/rest/v1/decree_treatment_plan_aliases?select=treatment_plan_id,alias_text,normalized_alias&approved=eq.true&limit=${CATALOG_LIMIT}`;
        // Custom plans previously added by ANY user (this module or the
        // revenue module reads the same table) — is_active=false means
        // it's either been promoted into the official catalog already
        // (see promoteCustomPlan()) or manually retired, so it's excluded
        // from search either way.
        const customUrl = `${SUPABASE_URL}/rest/v1/decree_custom_treatment_plans?select=*&is_active=eq.true&order=reception_display_name.asc&limit=${CATALOG_LIMIT}`;
        const reuseCatalog = opts && opts.cached && _catalogRaw && (Date.now() - _catalogFetchedAt) < CATALOG_OPEN_CACHE_MS;
        // decree_treatment_plan_aliases may not exist in this project (it 404s on
        // every load). Remember that for the session instead of retrying.
        const aliasesMissing = sessionStorage.getItem('_dre_aliases_missing') === '1';
        const [planRows, aliasRows, customRows] = reuseCatalog ? _catalogRaw : await Promise.all([
            fetchAllRows(base),
            // Non-fatal, same reasoning as customUrl below: aliases are a
            // pure search-convenience layer (extra synonyms to match
            // against), never required for the plan catalog itself to
            // load. A missing/misconfigured table here used to take down
            // the ENTIRE catalog load via an unhandled Promise.all
            // rejection — including the cancer-type/category dropdowns,
            // which have nothing to do with aliases — so this is now
            // caught the same way customUrl already was.
            aliasesMissing ? Promise.resolve([]) : fetchAllRows(aliasUrl).catch(error => {
                if (error && error.response && error.response.status === 404) {
                    try { sessionStorage.setItem('_dre_aliases_missing', '1'); } catch (e) { /* ignore */ }
                }
                console.error('Error loading treatment plan aliases:', error);
                return [];
            }),
            fetchAllRows(customUrl).catch(error => {
                // Non-fatal: search still works with just the official
                // catalog + this browser's local cache if this fails (e.g.
                // an RLS policy blocking read access — see notes on the
                // table). Log it so it's discoverable, don't block loading.
                console.error('Error loading server custom treatment plans:', error);
                return [];
            }),
        ]);
        if (!reuseCatalog) { _catalogRaw = [planRows, aliasRows, customRows]; _catalogFetchedAt = Date.now(); }
        catalog = planRows.map(p => ({
            ...p,
            diagnosis_codes: asArray(p.diagnosis_codes),
            diagnosis_names: asArray(p.diagnosis_names),
            aliases: [],
        }));
        aliases = aliasRows;
        serverCustomPlans = customRows;
        const byId = new Map(catalog.map(p => [String(p.id), p]));
        aliases.forEach(a => byId.get(String(a.treatment_plan_id))?.aliases.push(a.alias_text));
        dreLog(`catalog loaded: ${catalog.length} active rows, ${serverCustomPlans.length} server custom plans`);
        renderCancerTypeOptions();
        renderCategoryOptions();
        renderPopularPlans();
        renderPlanResults('');
        renderCustomPlanAdminPanel();
    }

    function planMatches(plan, query) {
        if (!query) return true;
        const q = query.toLowerCase();
        return [plan.reception_display_name, plan.website_submission_treatment_plan, plan.website_protocol_code, plan.plan_group_id, ...(plan.aliases || [])]
            .filter(Boolean).join(' ').toLowerCase().includes(q);
    }

    // Same normalization the server-side RPC uses for its own dedup check
    // (see v_normalized in create_decree_request_case_v2): trim, lowercase,
    // collapse internal whitespace. Used here purely to decide whether the
    // "add custom plan" panel should open, or whether we should just
    // reuse an existing plan instead — see showCustomPlanPanel().
    function normalizePlanName(name) {
        return (name || '').trim().toLowerCase().replace(/\s+/g, ' ');
    }

    // Looks for an existing plan — official catalog, server-shared custom
    // plan, or this-browser-only draft — whose name normalizes to the
    // same thing as the given name. Used to stop staff from re-creating a
    // custom plan that (functionally) already exists, so the plan list
    // doesn't accumulate near-duplicate spellings of the same plan.
    function findExistingPlanMatch(name) {
        const target = normalizePlanName(name);
        if (!target) return null;
        const catalogHit = catalog.find(p => normalizePlanName(p.reception_display_name) === target);
        if (catalogHit) return { type: 'catalog', plan: catalogHit };
        const serverHit = serverCustomPlans.find(p => normalizePlanName(p.reception_display_name) === target);
        if (serverHit) return { type: 'server-custom', plan: serverHit };
        const localHit = localCustomPlans.find(p => normalizePlanName(p.name) === target);
        if (localHit) return { type: 'local-custom', plan: localHit };
        return null;
    }

    // The "possible existing matches" search inside the "add custom plan"
    // panel (#dreCustomPlanExistingSearch/#dreCustomPlanExistingDropdown).
    // Unlike findExistingPlanMatch() above (exact-name check, one result,
    // used only to silently reuse a literal duplicate), this is a
    // SUBSTRING search across the full catalog + shared/local custom
    // plans — same planMatches()/grouping approach as
    // renderGlobalPlanResults() and renderCustomPlanGlobalSearchResults()
    // — so a plan filed under a cancer type the requester wouldn't have
    // guessed still surfaces, with every distinct name shown and, if a
    // name spans more than one cancer type, a disambiguation step before
    // it's picked. See showCustomPlanPanel()/handleClick() for how a
    // result here gets selected.
    function renderCustomPlanExistingMatches(query) {
        const dropdown = getSection()?.querySelector('#dreCustomPlanExistingDropdown');
        if (!dropdown) return;
        const q = (query || '').trim();
        if (q.length < 2) {
            dropdown.innerHTML = '<div class="p-3 text-sm text-slate-500">اكتب حرفين على الأقل للبحث بكل أنواع السرطان.</div>';
            dropdown.classList.remove('hidden');
            customPlanExistingGroups = [];
            return;
        }
        const matched = catalog.filter(p => planMatches(p, q));
        const groupsByName = new Map();
        matched.forEach(p => {
            const key = normalizePlanName(p.reception_display_name);
            if (!groupsByName.has(key)) groupsByName.set(key, { name: p.reception_display_name, rows: [] });
            groupsByName.get(key).rows.push(p);
        });
        const groups = [...groupsByName.values()].slice(0, 60);
        customPlanExistingGroups = groups;
        dreLog(`custom-plan existing-match search "${q}" -> ${matched.length} catalog row(s), ${groups.length} distinct plan name(s)`);

        const serverResults = serverCustomPlans.filter(p => planMatches({ reception_display_name: p.reception_display_name, website_submission_treatment_plan: p.website_submission_treatment_plan, website_protocol_code: p.website_protocol_code }, q)).slice(0, 20);
        const localResults = localCustomPlans.filter(p => localCustomPlanMatches(p, q)).slice(0, 20);

        const catalogHtml = groups.map((g, i) => {
            const cancerLabels = [...new Set(g.rows.map(r => bucketLabelForKey(bucketKeyForGroup(r.cancer_type_group))))];
            const multi = g.rows.length > 1;
            return `
            <div class="dre-result" data-custom-panel-group-index="${i}">
                <div class="font-semibold text-slate-700">${escapeHtml(g.name)}${multi ? `<span class="dre-review-badge" style="color:#3730a3;background:#e0e7ff;border-color:#c7d2fe;">ضمن ${g.rows.length} أنواع سرطان</span>` : ''}</div>
                <div class="dre-muted">${escapeHtml(multi ? cancerLabels.slice(0, 3).join(' · ') + (cancerLabels.length > 3 ? ' …' : '') : cancerLabels[0] || '')}</div>
            </div>`;
        }).join('');
        const serverHtml = serverResults.length
            ? `<div class="dre-dropdown-hint">خطط مخصصة مضافة سابقاً (متاحة لكل المستخدمين)</div>` + serverResults.map(p => `
            <div class="dre-result" data-custom-panel-server-id="${Number(p.id)}">
                <div class="font-semibold text-amber-700">${escapeHtml(p.reception_display_name)}<span class="dre-review-badge">مخصصة — تحتاج مراجعة</span></div>
            </div>`).join('')
            : '';
        const localHtml = localResults.length
            ? `<div class="dre-dropdown-hint">خطط مخصصة محفوظة سابقاً على هذا الجهاز فقط</div>` + localResults.map(p => `
            <div class="dre-result" data-custom-panel-local-id="${Number(p.id)}">
                <div class="font-semibold text-amber-700">${escapeHtml(p.name)}<span class="dre-review-badge">مخصصة محلياً</span></div>
            </div>`).join('')
            : '';

        const anyResults = groups.length || serverResults.length || localResults.length;
        dropdown.innerHTML = anyResults
            ? dropdownHintHtml() + catalogHtml + serverHtml + localHtml
            : '<div class="p-3 text-sm text-slate-500">لا توجد نتيجة مطابقة ضمن أي نوع سرطان — يمكنك المتابعة بإنشاء خطة مخصصة جديدة أدناه.</div>';
        dropdown.classList.remove('hidden');
        resetDropdownHighlight(dropdown);
    }

    // Step once a match is picked from #dreCustomPlanExistingDropdown
    // (directly, or after disambiguating cancer type via
    // dreCrossCancerTypeModal). Since custom-plan creation is closed (see
    // ALLOW_NEW_CUSTOM_PLANS above), this no longer selects the plan and
    // closes the panel immediately — it just marks it as the pending
    // "closest match" and waits for the mandatory note + explicit confirm
    // (confirmClosestPlanWithNote()), so the reason it wasn't an exact
    // match is always captured for whoever reviews it later.
    let pendingClosestPlanRow = null;
    function choosePlanFromCustomPanel(row) {
        pendingClosestPlanRow = row;
        closeCrossCancerTypeModal();
        const section = getSection();
        const box = section?.querySelector('#dreCustomPlanChosenBox');
        const nameEl = section?.querySelector('#dreCustomPlanChosenName');
        if (nameEl) nameEl.textContent = row.reception_display_name || '';
        box?.classList.remove('hidden');
        section?.querySelector('#dreCustomPlanExistingDropdown')?.classList.add('hidden');
        section?.querySelector('#dreCustomPlanNote')?.focus();
    }

    // Confirms the pending closest-match plan chosen via
    // choosePlanFromCustomPanel() together with the mandatory note
    // describing the plan the user actually needed but couldn't find.
    // Replaces saveCustomPlanDraft() — there is no longer a path here that
    // creates a brand-new custom plan; every submission through this panel
    // resolves to a REAL existing catalog row, with the gap recorded as a
    // note for later review instead of a near-duplicate catalog entry.
    function confirmClosestPlanWithNote() {
        const section = getSection();
        const note = section?.querySelector('#dreCustomPlanNote')?.value.trim() || '';
        if (!pendingClosestPlanRow) return toast('اختر أولاً أقرب خطة من نتائج البحث أعلاه', 'error');
        if (note.length < 5) return toast('اكتب ملاحظة توضح بالضبط الخطة التي كنت تبحث عنها ولم تجدها', 'error');
        selectPlan(pendingClosestPlanRow);
        // #dreNotes is read directly into p_notes at submission time (see
        // the RPC call sites below), so writing into it here is enough for
        // the note to travel with the request without any extra state.
        const notesEl = section?.querySelector('#dreNotes');
        const marker = `⚠️ لم يتم العثور على الخطة المطلوبة — تم اختيار الأقرب "${pendingClosestPlanRow.reception_display_name}" بدلاً منها. الخطة/النوع الذي كان يبحث عنه المستخدم فعلاً: ${note}`;
        if (notesEl) notesEl.value = notesEl.value.trim() ? `${notesEl.value}\n${marker}` : marker;
        pendingClosestPlanRow = null;
        hideCustomPlanPanel();
        toast('تم اختيار أقرب خطة موجودة وتسجيل ملاحظة بالخطة المطلوبة فعلاً للمراجعة', 'info');
    }

    // ---- Admin: promote a custom plan into the official catalog -------
    // "خطط مخصصة تنتظر الاعتماد" — every row currently in serverCustomPlans
    // IS the pending-approval queue (loadCatalog() only fetches
    // is_active=eq.true, and promotion flips a plan to is_active=false —
    // see promoteCustomPlan() below), so this panel doesn't need its own
    // query. Hidden entirely for anyone without canPromoteCustomPlans.
    // For every pending custom plan, the approver now walks the SAME
    // 3-step cascade the main form uses (cancer type -> category ->
    // plan) to point it at whichever official plan it actually
    // duplicates, then confirms with "ربط بالخطة المطابقة واعتماد" —
    // see mapCustomPlanToExisting() below. That's the PRIMARY, expected
    // path: it makes submitting a genuinely-new custom plan more
    // effortful (three deliberate choices) than just re-checking whether
    // it already exists in the catalog, which is the intended nudge.
    // "إضافتها كخطة مستقلة جديدة" (promoteCustomPlan(), unchanged) is kept
    // as a secondary, de-emphasized escape hatch for the rare plan that
    // genuinely has no existing match yet.
    function renderCustomPlanAdminPanel() {
        const root = getSection()?.querySelector('#dreCustomPlanAdminPanel');
        if (!root) return;
        if (!canPromoteCustomPlans) { root.classList.add('hidden'); root.innerHTML = ''; return; }
        root.classList.remove('hidden');
        if (!serverCustomPlans.length) {
            root.innerHTML = `
                <div class="flex items-center justify-between mb-3"><h3 class="font-bold text-slate-700">خطط مخصصة تنتظر الاعتماد</h3></div>
                <div class="dre-muted">لا توجد خطط مخصصة تنتظر الاعتماد حالياً.</div>`;
            return;
        }
        const bucketKeys = orderedCancerTypeBucketKeys();
        root.innerHTML = `
            <div class="flex items-center justify-between mb-3">
                <h3 class="font-bold text-slate-700">خطط مخصصة تنتظر الاعتماد</h3>
                <span class="dre-muted">${serverCustomPlans.length} خطة — اختر نوع السرطان ثم الفئة ثم الخطة الرسمية المطابقة لكل خطة قبل اعتمادها</span>
            </div>
            <div class="space-y-3">
                ${serverCustomPlans.map(p => {
                    const draft = getMappingDraft(p.id);
                    // Keep a stale category/matched-plan from drifting out
                    // of sync if a higher step changed (e.g. re-picking
                    // cancer type after already picking category) — the
                    // <select> re-render below already resets these on
                    // change, but this also covers a catalog refresh
                    // (loadCatalog() -> renderCustomPlanAdminPanel())
                    // making a previously-valid choice invalid.
                    const cats = categoriesForCancerTypeKey(draft.cancerTypeKey);
                    if (draft.category && !cats.includes(draft.category)) draft.category = '';
                    const plans = plansForCancerTypeAndCategory(draft.cancerTypeKey, draft.category);
                    if (draft.matchedPlanId && !plans.some(pl => String(pl.id) === String(draft.matchedPlanId))) draft.matchedPlanId = '';
                    return `
                    <div class="p-3 rounded-lg bg-amber-50 border border-amber-200 space-y-3">
                        <div>
                            <div class="font-semibold text-amber-900">${escapeHtml(p.reception_display_name)}</div>
                            <div class="dre-muted">${escapeHtml(p.website_submission_treatment_plan || '')}${p.website_protocol_code ? ' · كود: ' + escapeHtml(p.website_protocol_code) : ' · بدون كود موقع'}${p.full_value != null ? ' · القيمة: ' + escapeHtml(String(p.full_value)) : ''} · ${escapeHtml(cycleCategoryLabel(p.cycle_category))}</div>
                        </div>
                        <div class="grid grid-cols-1 md:grid-cols-3 gap-2">
                            <div>
                                <label class="dre-label">1. نوع السرطان</label>
                                <select class="dre-input" data-mapping-field="cancerType" data-custom-plan-id="${Number(p.id)}">
                                    <option value="">اختر نوع السرطان</option>
                                    ${bucketKeys.map(k => `<option value="${escapeHtml(k)}" ${k === draft.cancerTypeKey ? 'selected' : ''}>${escapeHtml(bucketLabelForKey(k))}</option>`).join('')}
                                </select>
                            </div>
                            <div>
                                <label class="dre-label">2. الفئة</label>
                                <select class="dre-input" data-mapping-field="category" data-custom-plan-id="${Number(p.id)}" ${draft.cancerTypeKey ? '' : 'disabled'}>
                                    <option value="">${draft.cancerTypeKey ? 'اختر الفئة' : 'اختر نوع السرطان أولاً'}</option>
                                    ${cats.map(c => `<option value="${escapeHtml(c)}" ${c === draft.category ? 'selected' : ''}>${escapeHtml(categoryLabel(c))}</option>`).join('')}
                                </select>
                            </div>
                            <div>
                                <label class="dre-label">3. الخطة الرسمية المطابقة</label>
                                <select class="dre-input" data-mapping-field="plan" data-custom-plan-id="${Number(p.id)}" ${draft.category ? '' : 'disabled'}>
                                    <option value="">${draft.category ? 'اختر الخطة المطابقة' : 'اختر الفئة أولاً'}</option>
                                    ${plans.map(pl => `<option value="${Number(pl.id)}" ${String(pl.id) === String(draft.matchedPlanId) ? 'selected' : ''}>${escapeHtml(pl.reception_display_name)}</option>`).join('')}
                                </select>
                            </div>
                        </div>
                        <div class="rounded-lg border border-indigo-200 bg-indigo-50 p-3 relative">
                            <!-- FIX: this wrapper was missing the "relative" class, unlike every other
                                 .dre-dropdown host in this file (dreGlobalPlanSearchWrap,
                                 the "add custom plan" existing-match box, etc). .dre-dropdown
                                 is position:absolute (see CSS above), so without a positioned
                                 ancestor here it was anchoring to whatever positioned element
                                 happened to be further up the tree instead of right below this
                                 input — which is exactly why this "بحث عكسي" dropdown never
                                 visibly appeared where the admin was looking, even though it
                                 was rendering the same result markup as the working searches. -->
                            <div class="flex items-center justify-between gap-2">
                                <label class="dre-label mb-0">لا تعرف نوع السرطان؟ ابحث عن الخطة في كل الأنواع</label>
                                <span class="text-xs text-indigo-700">بحث عكسي</span>
                            </div>
                            <input class="dre-input mt-1" data-mapping-global-search="true" data-custom-plan-id="${Number(p.id)}" autocomplete="off" placeholder="اكتب اسم الخطة أو كود البروتوكول..." value="${escapeHtml(draft.globalSearchQuery || '')}">
                            <div class="dre-muted mt-1">إذا ظهرت الخطة تحت أكثر من نوع سرطان، اختر النوع الصحيح من النافذة التالية.</div>
                            <div class="dre-dropdown hidden" data-mapping-global-dropdown="true" data-custom-plan-id="${Number(p.id)}"></div>
                        </div>
                        <div class="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-amber-200">
                            <button data-action="map-custom-plan" data-custom-plan-id="${Number(p.id)}" data-custom-plan-name="${escapeHtml(p.reception_display_name)}" class="px-3 py-2 rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 text-sm disabled:opacity-40 disabled:cursor-not-allowed" ${draft.matchedPlanId ? '' : 'disabled'}><i class="ri-link"></i> ربط بالخطة المطابقة واعتماد</button>
                            <button data-action="promote-custom-plan" data-custom-plan-id="${Number(p.id)}" data-custom-plan-name="${escapeHtml(p.reception_display_name)}" class="px-2 py-1.5 rounded-lg bg-transparent text-slate-500 hover:text-slate-700 hover:underline text-xs">لا يوجد ما يطابقها — إضافتها كخطة مستقلة جديدة</button>
                        </div>
                    </div>`;
                }).join('')}
            </div>`;
        // Only "نوع السرطان" (cancer type) and "الخطة الرسمية المطابقة"
        // (matched plan) get the search box — those two lists are large
        // and growing. "الفئة" (category) is a short fixed list and is
        // deliberately left as a plain <select>.
        root.querySelectorAll('select[data-mapping-field="cancerType"], select[data-mapping-field="plan"]').forEach(makeSelectSearchable);
        root.querySelectorAll('input[data-mapping-global-search="true"]').forEach(input => {
            const id = Number(input.dataset.customPlanId);
            renderCustomPlanGlobalSearchResults(id, input.value || '');
        });
    }

    function renderCustomPlanGlobalSearchResults(customPlanId, query) {
        const root = getSection()?.querySelector(`[data-mapping-global-dropdown="true"][data-custom-plan-id="${customPlanId}"]`);
        if (!root) return;
        const q = (query || '').trim();
        const draft = getMappingDraft(customPlanId);
        draft.globalSearchQuery = query || '';
        if (q.length < 2) {
            customPlanGlobalSearchGroups.set(customPlanId, []);
            if (!q) {
                root.innerHTML = '';
                root.classList.add('hidden');
            } else {
                root.innerHTML = '<div class="p-3 text-sm text-slate-500">اكتب حرفين على الأقل للبحث في كل الخطط.</div>';
                root.classList.remove('hidden');
            }
            return;
        }
        const matched = catalog.filter(p => planMatches(p, q));
        const byName = new Map();
        matched.forEach(p => {
            const key = normalizePlanName(p.reception_display_name);
            if (!byName.has(key)) byName.set(key, { name: p.reception_display_name, rows: [] });
            byName.get(key).rows.push(p);
        });
        const groups = [...byName.values()].slice(0, 60);
        customPlanGlobalSearchGroups.set(customPlanId, groups);
        root.innerHTML = groups.length
            ? dropdownHintHtml() + groups.map((g, i) => {
                const labels = [...new Set(g.rows.map(r => bucketLabelForKey(bucketKeyForGroup(r.cancer_type_group))))];
                return `<div class="dre-result" data-custom-global-group-index="${i}" data-custom-plan-id="${customPlanId}">
                    <div class="font-semibold text-slate-700">${escapeHtml(g.name)}${g.rows.length > 1 ? `<span class="dre-review-badge" style="color:#3730a3;background:#e0e7ff;border-color:#c7d2fe;">ضمن ${g.rows.length} أنواع سرطان</span>` : ''}</div>
                    <div class="dre-muted">${escapeHtml(labels.slice(0, 3).join(' · ') + (labels.length > 3 ? ' …' : ''))}</div>
                </div>`;
            }).join('')
            : '<div class="p-3 text-sm text-slate-500">لا توجد نتيجة مطابقة ضمن أي نوع سرطان.</div>';
        root.classList.remove('hidden');
        resetDropdownHighlight(root);
    }

    function chooseCustomPlanGlobalRow(customPlanId, row) {
        const draft = getMappingDraft(customPlanId);
        draft.cancerTypeKey = bucketKeyForGroup(row.cancer_type_group);
        draft.category = row.default_request_category || '';
        draft.matchedPlanId = String(row.id);
        draft.globalSearchQuery = row.reception_display_name || draft.globalSearchQuery;
        closeCrossCancerTypeModal();
        renderCustomPlanAdminPanel();
    }

    // ---- Admin: mapping-cascade change handlers (per pending plan) ----
    function onMappingCancerTypeChange(customPlanId, value) {
        const draft = getMappingDraft(customPlanId);
        draft.cancerTypeKey = value;
        draft.category = '';
        draft.globalSearchQuery = '';

        draft.matchedPlanId = '';
        renderCustomPlanAdminPanel();
    }
    function onMappingCategoryChange(customPlanId, value) {
        const draft = getMappingDraft(customPlanId);
        draft.category = value;
        draft.matchedPlanId = '';
        draft.globalSearchQuery = '';

        renderCustomPlanAdminPanel();
    }
    function onMappingPlanChange(customPlanId, value) {
        const draft = getMappingDraft(customPlanId);
        draft.matchedPlanId = value;
        draft.globalSearchQuery = '';
        renderCustomPlanAdminPanel();

    }

    // Promotes one custom plan into the real catalog (decree_treatment_plans)
    // via a SECURITY DEFINER RPC — NOT a direct client-side insert/update,
    // matching this module's rule that the browser never writes to the
    // request/catalog tables directly (see the "browser never writes
    // directly" note in the file header). The RPC is expected to, in one
    // transaction:
    //   1. insert a new decree_treatment_plans row copied from the custom
    //      plan's fields (review_required defaulting to true, since a
    //      website_protocol_code may still be missing/unverified), and
    //   2. set decree_custom_treatment_plans.is_active = false on the
    //      promoted row, so loadCatalog()'s is_active=eq.true filters stop
    //      returning it as "pending" and it now only ever loads through
    //      the official catalog going forward — for every module that
    //      reads decree_treatment_plans (this one, revenue.js's dropdown,
    //      and decree-renewal-patient-tracker.js).
    // This RPC does NOT exist yet — see promote_custom_treatment_plan in
    // the SQL migration notes bundled with this change; until it's created
    // in Supabase this will fail the same way create_decree_request_case_v2
    // does when its SQL hasn't shipped (see file header).
    async function promoteCustomPlan(id, name) {
        if (!canPromoteCustomPlans) return;
        const confirmed = global.confirm(`اعتماد "${name}" كخطة علاجية رسمية؟\nستظهر بعد ذلك كخطة عادية في كل الوحدات ولن تُعرض كخطة مخصصة بعد الآن.`);
        if (!confirmed) return;
        try {
            await axios.post(`${SUPABASE_URL}/rest/v1/rpc/promote_custom_treatment_plan`, {
                p_custom_plan_id: Number(id),
            }, { headers: getHeaders() });
            toast(`تم اعتماد "${name}" كخطة رسمية`, 'success');
            await loadCatalog();
        } catch (error) {
            toast(error.response?.data?.message || error.response?.data?.hint || error.message || 'تعذر اعتماد الخطة المخصصة', 'error');
        }
    }

    // ---- Admin: map a custom plan onto an already-existing plan -------
    // The PREFERRED alternative to promoteCustomPlan() above, for the
    // ~99% of custom plans that turn out to duplicate an official plan
    // that already exists — the submitting user just couldn't find it.
    // Rather than inserting the custom submission's OWN (often
    // incomplete/unverified) fields as a brand-new catalog row, this
    // clones EVERY field from the matched existing plan — cancer type,
    // category, MDT/medical-report text, website protocol code, cycle
    // category, diagnosis codes, etc. — into a new decree_treatment_plans
    // row, swapping in ONLY the reception_display_name the requesting
    // user actually typed. That keeps their familiar wording searchable
    // going forward while guaranteeing every downstream consumer
    // (catalogPlanForCase(), exportCases(), exportSubmissionOnly()) sees
    // the SAME correct plan data as the matched plan — the whole point
    // of asking for a match instead of accepting a fresh, unverified
    // duplicate.
    //
    // This RPC does NOT exist yet — same situation as
    // create_decree_request_case_v2 / promote_custom_treatment_plan (see
    // file header and promoteCustomPlan() above). It needs a SECURITY
    // DEFINER Postgres function named EXACTLY
    // map_custom_treatment_plan_to_existing with parameters
    // p_custom_plan_id bigint, p_matched_treatment_plan_id bigint, that
    // in ONE transaction:
    //   1. reads the row p_matched_treatment_plan_id from
    //      decree_treatment_plans,
    //   2. reads reception_display_name for p_custom_plan_id from
    //      decree_custom_treatment_plans,
    //   3. inserts a NEW decree_treatment_plans row copying every column
    //      from the matched row EXCEPT id/created_at (and any other
    //      auto-generated/identity columns), overriding ONLY
    //      reception_display_name with the custom plan's name from
    //      step 2,
    //   4. sets decree_custom_treatment_plans.is_active = false on
    //      p_custom_plan_id — identical bookkeeping to
    //      promote_custom_treatment_plan, so loadCatalog()'s
    //      is_active=eq.true filter stops returning it as "pending"
    //      either way, and
    //   5. (recommended) records the link for audit — e.g. a nullable
    //      `mapped_from_custom_plan_id bigint` column on the new
    //      decree_treatment_plans row pointing back to p_custom_plan_id
    //      — so a manually-mapped alias can later be told apart from a
    //      plan that was promoted as genuinely new.
    // Until that migration ships, this call fails the same way
    // create_decree_request_case_v2 does when its SQL hasn't shipped
    // (see the IMPORTANT note at the very top of this file).
    async function mapCustomPlanToExisting(customPlanId, matchedPlanId, name) {
        if (!canPromoteCustomPlans) return;
        if (!matchedPlanId) { toast('اختر نوع السرطان ثم الفئة ثم الخطة المطابقة أولاً', 'error'); return; }
        const matched = catalog.find(p => Number(p.id) === Number(matchedPlanId));
        const confirmed = global.confirm(
            `ربط "${name}" بالخطة الموجودة "${matched?.reception_display_name || matchedPlanId}"؟\n`
            + `ستُضاف لقائمة الخطط الرسمية باسم "${name}" لكن بكل بيانات الخطة المطابقة `
            + `(نوع السرطان، الفئة، نصوص التقرير الطبي والـ MDT، كود الموقع...)، `
            + `ولن تُعرض كخطة مخصصة بعد الآن.`
        );
        if (!confirmed) return;
        try {
            await axios.post(`${SUPABASE_URL}/rest/v1/rpc/map_custom_treatment_plan_to_existing`, {
                p_custom_plan_id: Number(customPlanId),
                p_matched_treatment_plan_id: Number(matchedPlanId),
            }, { headers: getHeaders() });
            toast(`تم ربط "${name}" بالخطة المطابقة واعتمادها`, 'success');
            customPlanMappingDraft.delete(Number(customPlanId));
            await loadCatalog();
        } catch (error) {
            toast(error.response?.data?.message || error.response?.data?.hint || error.message || 'تعذر ربط الخطة المخصصة بالخطة الموجودة', 'error');
        }
    }

    // ---- Cascading cancer type -> category -> plan (step 3) ----------

    // ─── Cancer-type list order (single function for EVERY list) ─────────
    // Pinned first, in exactly this order (patient-facing quick picks):
    //   1. سرطان الثدي   2. الدم (لوكيميا)   3. المخ والجهاز العصبي المركزي
    //   (ورم بالمخ والغده النخاميه)   4. القولون
    // NOTE: the plans table has no group literally named "أمراض الدم" or
    // "اورام المخ والجهاز العصبي المركزي" — pinned entries below are the plans
    // table's own group text, so rename them here ONLY if the table changes.
    // After the pinned four, groups are ordered by how many cases they already
    // have in the loaded request history (busiest first), then by number of
    // plans in the catalog, then alphabetically — so the common tumor types
    // stay near the top with no manual upkeep.
    const CANCER_TYPE_PINNED_BUCKETS = [
        { key: 'سرطان الثدي', label: null, groups: ['سرطان الثدي'] },
        { key: 'لوكيميا', label: null, groups: ['لوكيميا'] },
        { key: 'ورم بالمخ والغده النخاميه', label: null, groups: ['ورم بالمخ والغده النخاميه'] },
        { key: 'سرطان القولون', label: null, groups: ['سرطان القولون'] },
    ];
    // raw cancer_type_group -> bucket key (only set for grouped values;
    // everything else maps to itself, i.e. is its own "bucket").
    const RAW_GROUP_TO_BUCKET_KEY = new Map();
    CANCER_TYPE_PINNED_BUCKETS.forEach(b => b.groups.forEach(g => RAW_GROUP_TO_BUCKET_KEY.set(g, b.key)));
    function bucketKeyForGroup(rawGroup) {
        return RAW_GROUP_TO_BUCKET_KEY.get(rawGroup) || rawGroup;
    }
    function bucketLabelForKey(key) {
        // Display only: collapse the stray double spaces some groups carry
        // ("سرطان  بالعظام"). The option VALUE stays the exact raw group.
        return CANCER_TYPE_PINNED_BUCKETS.find(b => b.key === key)?.label || collapseWs(key);
    }
    // Every raw cancer_type_group a dropdown selection should match — the
    // full merged list for a bucket, or just the value itself otherwise.
    function rawGroupsForKey(key) {
        const bucket = CANCER_TYPE_PINNED_BUCKETS.find(b => b.key === key);
        return bucket ? bucket.groups : [key];
    }

    // ─── Generic (non-global-state) cascade lookups ─────────────────────
    // Same cancer-type -> category -> plan cascade logic as
    // renderCancerTypeOptions()/renderCategoryOptions()/
    // cascadeFilteredCatalog() above, but taking the key/category as
    // plain arguments instead of reading/writing the shared
    // selectedCancerTypeGroup/selectedRequestCategory module state. The
    // admin "ربط بخطة موجودة" mapping cascade (renderCustomPlanAdminPanel()
    // below) needs its OWN independent cascade per pending custom plan —
    // several can be mid-selection at once, keyed by
    // customPlanMappingDraft — and none of that may ever clobber
    // whatever the admin already has picked in the main request form.
    // How many existing cases each cancer type has (patient truth stored on
    // the case only — legacy rows without it are ignored, not guessed).
    function cancerTypeCaseCounts() {
        const counts = new Map();
        (caseRows || []).forEach(r => {
            const g = canonicalCancerGroup(r.tumor_type_custom);
            if (g) counts.set(g, (counts.get(g) || 0) + 1);
        });
        return counts;
    }
    // THE ordered list of cancer types — used by the main box, the edit form,
    // the cases filter and the admin mapping cascade. Values are exact raw
    // cancer_type_group strings from the plans table.
    function orderedCancerTypeKeys() {
        const planCounts = new Map();
        catalog.forEach(p => { if (p.cancer_type_group) planCounts.set(p.cancer_type_group, (planCounts.get(p.cancer_type_group) || 0) + 1); });
        const all = [...planCounts.keys()];
        const pinned = CANCER_TYPE_PINNED_BUCKETS
            .map(b => all.find(g => collapseWs(g) === collapseWs(b.key)))
            .filter(Boolean);
        const caseCounts = cancerTypeCaseCounts();
        const rest = all.filter(g => !pinned.includes(g)).sort((a, b) =>
            (caseCounts.get(b) || 0) - (caseCounts.get(a) || 0)
            || planCounts.get(b) - planCounts.get(a)
            || a.localeCompare(b, 'ar'));
        return [...pinned, ...rest];
    }
    function orderedCancerTypeBucketKeys() {
        return orderedCancerTypeKeys();
    }
    function categoriesForCancerTypeKey(key) {
        if (!key) return [];
        const groups = rawGroupsForKey(key);
        return [...new Set(catalog
            .filter(p => groups.includes(p.cancer_type_group))
            .map(p => p.default_request_category)
            .filter(Boolean))]
            .sort((a, b) => categorySortRank(a) - categorySortRank(b));
    }
    function plansForCancerTypeAndCategory(key, category) {
        if (!key || !category) return [];
        const groups = rawGroupsForKey(key);
        return catalog.filter(p => groups.includes(p.cancer_type_group) && p.default_request_category === category);
    }

    // ─── Debug helpers (plan search) ────────────────────────────────────
    // Passive logging is opt-in: run `window.__dreDebug = true` in the
    // browser console, then search again — every cascade/search step logs
    // what it saw. window.dreInspectPlan(term) works regardless of that
    // flag and can be called any time to see, catalog-wide, why a given
    // plan is or isn't showing up right now: window.dreInspectPlan('فيمارا')
    function dreLog(...args) {
        if (typeof window !== 'undefined' && window.__dreDebug === true) console.log('[DRE]', ...args);
    }
    if (typeof window !== 'undefined') {
        window.dreInspectPlan = function (term) {
            const hits = catalog.filter(p => planMatches(p, term));
            const currentGroups = selectedCancerTypeGroup ? rawGroupsForKey(selectedCancerTypeGroup) : [];
            console.table(hits.map(p => ({
                name: p.reception_display_name,
                cancer_type_group: p.cancer_type_group,
                category: p.default_request_category,
                is_active: p.is_active,
                review_required: p.review_required,
                in_current_selection: currentGroups.includes(p.cancer_type_group) && p.default_request_category === selectedRequestCategory,
            })));
            console.log(`[DRE] "${term}" -> ${hits.length} match(es) across the FULL loaded catalog (${catalog.length} active rows total).`,
                `Current cascade: cancer type = "${selectedCancerTypeGroup || '(none)'}" -> raw groups [${currentGroups.join(', ')}], category = "${selectedRequestCategory || '(none)'}".`);
            return hits;
        };
    }

    function renderCancerTypeOptions() {
        const select = getSection()?.querySelector('#dreCancerType');
        if (!select) return;
        const rawGroups = catalogCancerGroups();
        const orderedKeys = orderedCancerTypeKeys();
        const current = selectedCancerTypeGroup;
        select.innerHTML = '<option value="">اختر نوع السرطان</option>'
            + orderedKeys.map(k => `<option value="${escapeHtml(k)}" ${k === current ? 'selected' : ''}>${escapeHtml(bucketLabelForKey(k))}</option>`).join('');
        // If the catalog itself loaded fine (plans exist) but not a single
        // one carries cancer_type_group, that's almost never "no data" —
        // it's PostgREST's schema cache still not knowing about a column
        // that was added after it last built its schema, so `select=*`
        // silently omits it from every row. Surface that plainly instead
        // of leaving an empty dropdown with no explanation.
        const warning = getSection()?.querySelector('#dreCancerTypeWarning');
        if (warning) {
            const looksLikeStaleCache = catalog.length > 0 && rawGroups.length === 0;
            warning.classList.toggle('hidden', !looksLikeStaleCache);
            if (looksLikeStaleCache) {
                warning.textContent = 'لا تظهر أي أنواع سرطان رغم وجود خطط في الكتالوج — على الأغلب ذاكرة PostgREST التخزينية لم تُحدَّث بعد. من لوحة Supabase: Project Settings → API → Reload schema cache، ثم أعد تحميل الصفحة.';
            }
        }
        // If the previously selected group no longer exists in the loaded
        // catalog (e.g. after a refresh), fall back cleanly instead of
        // leaving the UI pointed at a dead value.
        if (current && !orderedKeys.includes(current)) {
            selectedCancerTypeGroup = '';
            selectedRequestCategory = '';
        }
        makeSelectSearchable(select);
        renderCaseFilterCancerTypeOptions();
        updateGlobalSearchToggleState();
    }

    // Cases-tab filter: same list, same order, same values as the main box.
    function renderCaseFilterCancerTypeOptions() {
        const sel = getSection()?.querySelector('#dreCaseTumorType');
        if (!sel) return;
        const cur = sel.value || 'all';
        const keys = orderedCancerTypeKeys();
        sel.innerHTML = '<option value="all">الكل</option>'
            + keys.map(k => `<option value="${escapeHtml(k)}">${escapeHtml(bucketLabelForKey(k))}</option>`).join('');
        sel.value = keys.includes(cur) ? cur : 'all';
        makeSelectSearchable(sel);
    }

    // Best-known cancer_type_group for an existing case row: the stored
    // patient value if it is a real plans-table group, otherwise (legacy rows
    // only) the group whose legacy code equals the row's tumor_type — but
    // only when that is unambiguous. '' means "unknown, ask the user".
    function cancerGroupForCaseRow(row) {
        const stored = canonicalCancerGroup(row?.tumor_type_custom);
        if (stored) return stored;
        const code = row?.tumor_type;
        if (code && code !== 'OTHER_ONCOLOGY' && code !== 'OTHER_CUSTOM') {
            const hits = [...CANCER_GROUP_TO_TUMOR_CODE.entries()]
                .filter(([, c]) => c === code)
                .map(([g]) => canonicalCancerGroup(g))
                .filter(Boolean);
            if (hits.length === 1) return hits[0];
        }
        return '';
    }

    function renderCategoryOptions() {
        const select = getSection()?.querySelector('#dreRequestCategory');
        const planInput = getSection()?.querySelector('#drePlanSearch');
        if (!select) return;
        if (!selectedCancerTypeGroup) {
            select.disabled = true;
            select.innerHTML = '<option value="">اختر نوع السرطان أولاً</option>';
            if (planInput) { planInput.disabled = true; planInput.placeholder = 'اختر نوع السرطان والفئة أولاً'; }
            makeSelectSearchable(select);
            return;
        }
        const cats = [...new Set(catalog
            .filter(p => rawGroupsForKey(selectedCancerTypeGroup).includes(p.cancer_type_group))
            .map(p => p.default_request_category)
            .filter(Boolean))]
            .sort((a, b) => categorySortRank(a) - categorySortRank(b));
        const current = selectedRequestCategory;
        select.disabled = false;
        select.innerHTML = '<option value="">اختر الفئة</option>'
            + cats.map(c => `<option value="${escapeHtml(c)}" ${c === current ? 'selected' : ''}>${escapeHtml(categoryLabel(c))}</option>`).join('');
        if (current && !cats.includes(current)) selectedRequestCategory = '';
        if (planInput) {
            const ready = Boolean(selectedRequestCategory);
            planInput.disabled = !ready;
            planInput.placeholder = ready ? 'ابحث باسم الخطة...' : 'اختر الفئة أولاً';
        }
        makeSelectSearchable(select);
    }

    function onCancerTypeChange(value) {
        selectedCancerTypeGroup = value;
        selectedRequestCategory = '';
        // The cross-cancer-type search only makes sense once the patient's
        // cancer type is set — close it if the type was just cleared.
        if (!value && globalPlanSearchActive) toggleGlobalPlanSearch();
        updateGlobalSearchToggleState();
        clearSelectedPlan({ keepCascade: true });
        renderCategoryOptions();
        renderPopularPlans();
        renderPlanResults('');
    }

    function onRequestCategoryChange(value) {
        selectedRequestCategory = value;
        clearSelectedPlan({ keepCascade: true });
        renderCategoryOptions(); // refreshes the plan-search enabled state
        renderPopularPlans();
        renderPlanResults('');
    }

    // Keeps the category dropdown in sync whenever a plan gets picked
    // through a path that bypasses the cascade (the "الأكثر استخدامًا"
    // quick-pick chips, the inverted "لا أعرف نوع السرطان" global search,
    // and the cross-cancer-type disambiguation modal).
    //
    // IMPORTANT: this used to also overwrite selectedCancerTypeGroup with
    // the PLAN's own cancer_type_group — that was the actual bug. The
    // whole point of the inverted search / cross-cancer-type modal is to
    // find a plan that's filed under a DIFFERENT cancer type than the
    // patient's real one; syncing the cascade's cancer-type dropdown to
    // match the plan meant that field silently stopped meaning "what the
    // patient has" and started meaning "wherever this plan happens to be
    // catalogued" the moment someone used that search. "1. نوع السرطان *"
    // is patient truth and must only ever be set by the person, via
    // onCancerTypeChange() — never inferred from a plan. See the matching
    // note on buildPayloadFromCurrentForm()'s tumorType derivation.
    //
    // Category IS still synced from the plan: it's a service-type
    // classification (scan/medication/surgery/...), not a diagnosis, and
    // isn't the field that was reported broken.
    function syncCascadeToPlan(plan) {
        if (!plan) return;
        selectedRequestCategory = plan.default_request_category || selectedRequestCategory;
        renderCategoryOptions();
        // If the patient's actual cancer type still hasn't been chosen at
        // all (most likely: they went straight to the inverted "بحث في كل
        // الخطط" search before touching dropdown #1), nudge them — it's
        // required at submit time regardless, but a nudge now is better
        // than discovering it's missing after everything else is filled in.
        if (!selectedCancerTypeGroup) {
            toast('اختر الآن نوع السرطان الفعلي الذي يعاني منه المريض (قد يختلف عن نوع السرطان المصنّفة تحته هذه الخطة بالكتالوج)', 'info');
        }
    }

    function filterPlansUI() {
        const query = getSection()?.querySelector('#drePlanSearch')?.value?.trim() || '';
        renderPlanResults(query);
    }

    // ─── Inverted plan search ("لا أعرف نوع السرطان؟ ابحث في كل الخطط") ──
    // Normal flow: cancer type -> category -> plan. This is the reverse,
    // for staff who know the PLAN they need but not which cancer type
    // it's filed under: search the full catalog by name/code, then (only
    // if that name turns out to exist under more than one cancer type)
    // ask which one to actually attach.
    const GLOBAL_TOGGLE_OPEN_HTML = '<i class="ri-search-eye-line"></i> لا أجد الخطة ضمن هذا النوع؟ ابحث في كل الخطط';
    const GLOBAL_TOGGLE_CLOSE_HTML = '<i class="ri-close-line"></i> إغلاق البحث في كل الخطط';
    // The patient's cancer type is MANDATORY and must be chosen FIRST. The
    // search-all-plans box only changes which PLAN gets picked — it never
    // changes the case's cancer type (see syncCascadeToPlan()).
    function updateGlobalSearchToggleState() {
        const toggle = getSection()?.querySelector('#dreGlobalPlanToggle');
        if (!toggle) return;
        const locked = !selectedCancerTypeGroup && !globalPlanSearchActive;
        toggle.classList.toggle('opacity-50', locked);
        toggle.title = locked ? 'اختر نوع السرطان الفعلي للمريض أولاً' : 'البحث في خطط كل أنواع السرطان — لن يغيّر نوع سرطان المريض';
    }
    function requireCancerTypeFirst() {
        if (selectedCancerTypeGroup) return true;
        toast('اختر نوع السرطان الفعلي للمريض أولاً — هو إلزامي قبل اختيار الخطة أو البحث في كل الخطط', 'error');
        const sel = getSection()?.querySelector('#dreCancerType');
        sel?.closest('.dre-searchable-select')?.querySelector('.dre-searchable-input')?.focus();
        return false;
    }
    function toggleGlobalPlanSearch() {
        if (!globalPlanSearchActive && !requireCancerTypeFirst()) return;
        globalPlanSearchActive = !globalPlanSearchActive;
        const wrap = getSection()?.querySelector('#dreGlobalPlanSearchWrap');
        const toggle = getSection()?.querySelector('#dreGlobalPlanToggle');
        const input = getSection()?.querySelector('#dreGlobalPlanSearch');
        const dropdown = getSection()?.querySelector('#dreGlobalPlanDropdown');
        if (wrap) wrap.classList.toggle('hidden', !globalPlanSearchActive);
        if (toggle) toggle.innerHTML = globalPlanSearchActive ? GLOBAL_TOGGLE_CLOSE_HTML : GLOBAL_TOGGLE_OPEN_HTML;
        updateGlobalSearchToggleState();
        if (globalPlanSearchActive) {
            input?.focus();
        } else if (input) {
            input.value = '';
            dropdown?.classList.add('hidden');
            globalPlanGroups = [];
        }
    }

    function filterGlobalPlansUI() {
        const query = getSection()?.querySelector('#dreGlobalPlanSearch')?.value?.trim() || '';
        renderGlobalPlanResults(query);
    }

    // Groups matches by exact reception_display_name — the same plan
    // "text" (per the user's own framing) can legitimately be filed
    // under several cancer_type_group values (e.g. a biopsy/imaging plan
    // that applies the same way to more than one cancer site), and those
    // should collapse into ONE result the user picks once, not one
    // confusing duplicate row per cancer type.
    function renderGlobalPlanResults(query) {
        const dropdown = getSection()?.querySelector('#dreGlobalPlanDropdown');
        if (!dropdown) return;
        const q = query.trim();
        if (q.length < 2) {
            dropdown.innerHTML = '<div class="p-3 text-sm text-slate-500">اكتب حرفين على الأقل لعرض النتائج من كل أنواع السرطان.</div>';
            dropdown.classList.remove('hidden');
            globalPlanGroups = [];
            return;
        }
        const matched = catalog.filter(p => planMatches(p, q));
        const groupsByName = new Map();
        matched.forEach(p => {
            const key = normalizePlanName(p.reception_display_name);
            if (!groupsByName.has(key)) groupsByName.set(key, { name: p.reception_display_name, rows: [] });
            groupsByName.get(key).rows.push(p);
        });
        const groups = [...groupsByName.values()]
            .sort((a, b) => Number(!!a.rows.every(r => r.review_required)) - Number(!!b.rows.every(r => r.review_required)))
            .slice(0, 60);
        globalPlanGroups = groups;
        dreLog(`global search "${q}" -> ${matched.length} row(s) across full catalog, ${groups.length} distinct plan name(s) shown`);
        dropdown.innerHTML = groups.length
            ? dropdownHintHtml() + groups.map((g, i) => {
                const cancerLabels = [...new Set(g.rows.map(r => bucketLabelForKey(bucketKeyForGroup(r.cancer_type_group))))];
                const multi = g.rows.length > 1;
                return `
            <div class="dre-result" data-global-plan-group-index="${i}">
                <div class="font-semibold text-slate-700">${escapeHtml(g.name)}${multi ? `<span class="dre-review-badge" style="color:#3730a3;background:#e0e7ff;border-color:#c7d2fe;">ضمن ${g.rows.length} أنواع سرطان</span>` : ''}</div>
                <div class="dre-muted">${escapeHtml(multi ? cancerLabels.slice(0, 3).join(' · ') + (cancerLabels.length > 3 ? ' …' : '') : cancerLabels[0] || '')}</div>
            </div>`;
            }).join('')
            : `<div class="p-3 text-sm text-slate-500">لا توجد نتيجة مطابقة ضمن أي نوع سرطان.</div>
               <div class="p-3 border-t"><button data-action="show-custom-plan" class="w-full px-3 py-2 rounded-lg bg-amber-600 text-white hover:bg-amber-700"><i class="ri-search-eye-line"></i> لم أجدها إطلاقاً — اختر الأقرب وسجّل ملاحظة</button></div>`;
        dropdown.classList.remove('hidden');
        resetDropdownHighlight(dropdown);
    }

    // Final step of BOTH the direct (single cancer type) and disambiguated
    // (post-modal) paths through the inverted search — just hands off to
    // the normal selectPlan(), which already syncs the cascade dropdowns
    // to whichever cancer_type_group/category the chosen row actually has.
    function chooseGlobalPlanRow(row) {
        selectPlan(row);
        closeCrossCancerTypeModal();
        // Collapse the inverted-search box back down now that a plan is
        // picked — the normal cascade above is now showing the right
        // cancer type/category for it, so there's nothing left to search.
        if (globalPlanSearchActive) toggleGlobalPlanSearch();
    }

    function openCrossCancerTypeModal(group, context = { mode: 'main', customPlanId: null }) {
        crossCancerModalContext = context;
        crossCancerModalVariants = group.rows;

        const modal = getSection()?.querySelector('#dreCrossCancerTypeModal');
        const subtitle = getSection()?.querySelector('#dreCrossCancerTypeModalSubtitle');
        const options = getSection()?.querySelector('#dreCrossCancerTypeOptions');
        if (!modal || !options) return;
        if (subtitle) subtitle.textContent = `"${group.name}" موجودة ضمن ${group.rows.length} أنواع سرطان مختلفة — اختر النوع الذي تحتاجه لهذا الطلب:`;
        options.innerHTML = group.rows.map((r, i) => {
            const diagnoses = r.diagnosis_names?.length ? r.diagnosis_names.filter(Boolean).join(' | ') : '';
            return `
            <button type="button" class="dre-cross-variant" data-cross-variant-index="${i}">
                <div class="font-semibold text-indigo-900">${escapeHtml(bucketLabelForKey(bucketKeyForGroup(r.cancer_type_group)))}</div>
                <div class="dre-muted mt-0.5">${escapeHtml(categoryLabel(r.default_request_category))} · ${escapeHtml(cycleCategoryLabel(r.cycle_category))}${r.website_protocol_code ? ' · كود: ' + escapeHtml(String(r.website_protocol_code)) : ''}</div>
                ${diagnoses ? `<div class="text-xs text-slate-500 mt-1">${escapeHtml(diagnoses)}</div>` : ''}
            </button>`;
        }).join('');
        modal.classList.remove('hidden');
    }

    function closeCrossCancerTypeModal() {
        crossCancerModalVariants = [];
        crossCancerModalContext = { mode: 'main', customPlanId: null };

        getSection()?.querySelector('#dreCrossCancerTypeModal')?.classList.add('hidden');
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
        if (!selectedCancerTypeGroup || !selectedRequestCategory) {
            root.innerHTML = '<div class="dre-muted col-span-full">اختر نوع السرطان ثم الفئة لعرض أكثر الخطط استخدامًا ضمنهما.</div>';
            return;
        }
        const usage = computeUsageCounts();
        const usageFor = (p) => usage.get(p.website_protocol_code) ?? usage.get(p.reception_display_name) ?? 0;
        const popular = cascadeFilteredCatalog().slice().sort((a, b) => {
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
                <div class="font-semibold text-sm">${escapeHtml(p.reception_display_name)}${p.review_required ? '<span class="dre-review-badge">تحتاج مراجعة</span>' : ''}</div>
                <div class="text-xs opacity-70 mt-1">${escapeHtml(cycleCategoryLabel(p.cycle_category))}</div>
            </button>`;
        }).join('') : '<div class="dre-muted">لا توجد خطط معتمدة محملة.</div>';
    }

    // Plans in the currently selected cancer type + category only — the
    // pool every plan-selection UI (popular chips, search results) draws
    // from once the cascade is complete. Empty until both are chosen.
    function cascadeFilteredCatalog() {
        if (!selectedCancerTypeGroup || !selectedRequestCategory) return [];
        const groups = rawGroupsForKey(selectedCancerTypeGroup);
        return catalog.filter(p => groups.includes(p.cancer_type_group) && p.default_request_category === selectedRequestCategory);
    }

    function renderPlanResults(query) {
        const root = getSection()?.querySelector('#drePlanDropdown');
        if (!root) return;
        if (!selectedCancerTypeGroup || !selectedRequestCategory) {
            root.innerHTML = '<div class="p-3 text-sm text-slate-500">اختر نوع السرطان ثم الفئة أولاً لعرض الخطط المتاحة.</div>';
            root.classList.toggle('hidden', !query);
            return;
        }
        const pool = cascadeFilteredCatalog();
        // Ready-to-submit plans (no review needed) surface first so the
        // fastest path stays fast, but plans that need review are still
        // shown right below — never hidden — since search must find every
        // active plan, not just the pre-approved subset.
        const matched = pool.filter(p => planMatches(p, query));
        const results = matched
            .sort((a, b) => Number(!!a.review_required) - Number(!!b.review_required))
            .slice(0, 80);
        dreLog(`search "${query}" -> pool=${pool.length} matched=${matched.length} shown=${results.length}${matched.length > 80 ? ' (CAPPED at 80 — some matches are hidden, consider narrowing the search or raising the cap)' : ''}`,
            { selectedCancerTypeGroup, selectedRequestCategory });
        // The "add custom plan" affordance used to appear only when the
        // search returned zero matches. That left staff stuck whenever the
        // list showed a few near-misses but nothing that actually fit the
        // specific plan they needed. It now always renders (as long as the
        // user has typed something), appended below whatever results exist,
        // so a suboptimal match is never the only option.
        const resultsHtml = results.length
            ? results.map(p => `
            <div class="dre-result" data-plan-id="${Number(p.id)}">
                <div class="font-semibold text-slate-700">${escapeHtml(p.reception_display_name)}${p.review_required ? '<span class="dre-review-badge">تحتاج مراجعة</span>' : ''}</div>
                <div class="dre-muted">${escapeHtml(cycleCategoryLabel(p.cycle_category))}</div>
                ${p.aliases?.length ? `<div class="text-xs text-indigo-500 mt-1">اختصار: ${escapeHtml(p.aliases.slice(0, 2).join(' / '))}</div>` : ''}
            </div>`).join('')
            : '<div class="p-3 text-sm text-slate-500">لا توجد نتيجة معتمدة لهذه العبارة.</div>';
        // Custom plans anyone has added before — server-shared ones first
        // (decree_custom_treatment_plans, visible to every user/device),
        // then any local-only drafts not yet reflected there (see
        // serverCustomPlans / localCustomPlans comments above). Deduped by
        // normalized name so a plan doesn't show up twice while its local
        // draft and server copy both exist.
        const serverResults = serverCustomPlans.filter(p => planMatches({ reception_display_name: p.reception_display_name, website_submission_treatment_plan: p.website_submission_treatment_plan, website_protocol_code: p.website_protocol_code }, query)).slice(0, 20);
        const serverNormalizedNames = new Set(serverResults.map(p => normalizePlanName(p.reception_display_name)));
        const localResults = localCustomPlans
            .filter(p => localCustomPlanMatches(p, query))
            .filter(p => !serverNormalizedNames.has(normalizePlanName(p.name)))
            .slice(0, 20);
        const serverResultsHtml = serverResults.length
            ? `<div class="dre-dropdown-hint">خطط مخصصة مضافة سابقاً (متاحة لكل المستخدمين)</div>` + serverResults.map(p => `
            <div class="dre-result" data-server-custom-plan-id="${Number(p.id)}">
                <div class="font-semibold text-amber-700">${escapeHtml(p.reception_display_name)}<span class="dre-review-badge">مخصصة — تحتاج مراجعة</span></div>
                <div class="dre-muted">${escapeHtml(cycleCategoryLabel(p.cycle_category))}</div>
            </div>`).join('')
            : '';
        const localResultsHtml = localResults.length
            ? `<div class="dre-dropdown-hint">خطط مخصصة محفوظة سابقاً على هذا الجهاز فقط</div>` + localResults.map(p => `
            <div class="dre-result" data-local-plan-id="${Number(p.id)}">
                <div class="font-semibold text-amber-700">${escapeHtml(p.name)}<span class="dre-review-badge">مخصصة محلياً</span></div>
                <div class="dre-muted">${escapeHtml(cycleCategoryLabel(p.cycle))}</div>
            </div>`).join('')
            : '';
        // No more "add a custom plan" affordance (see ALLOW_NEW_CUSTOM_PLANS
        // above) — the button now opens the "couldn't find it" panel, which
        // forces one more full-catalog search and only allows picking the
        // CLOSEST existing plan plus a mandatory note, never creating a new
        // catalog/custom-plan row. Also nudges toward the inverted
        // "بحث في كل الخطط" box, since most of these misses were plans filed
        // under a different cancer type, not genuinely missing plans.
        const customButtonHtml = query
            ? `<div class="p-3 border-t"><button data-action="show-custom-plan" class="w-full px-3 py-2 rounded-lg bg-amber-600 text-white hover:bg-amber-700"><i class="ri-search-eye-line"></i> لم تجد الخطة المطلوبة؟ جرّب «بحث في كل الخطط» أعلاه، وإن لم تنجح فاختر الأقرب هنا</button></div>`
            : '';
        root.innerHTML = (query && results.length ? dropdownHintHtml() : '') + resultsHtml + serverResultsHtml + localResultsHtml + customButtonHtml;
        root.classList.toggle('hidden', !query);
        resetDropdownHighlight(root);
    }

    // Opens the "couldn't find it" panel — but only when the typed name
    // genuinely doesn't match anything already on file (official catalog,
    // a shared custom plan, or a local draft). If it matches, we select
    // that existing plan directly instead of making staff go through the
    // closest-match/note flow at all. Custom-plan creation is closed (see
    // ALLOW_NEW_CUSTOM_PLANS above) — every path out of this panel now
    // resolves to a REAL existing catalog row (see
    // confirmClosestPlanWithNote()), never a brand-new custom entry.
    function showCustomPlanPanel() {
        const section = getSection();
        const query = section?.querySelector('#drePlanSearch')?.value.trim() || '';
        const existing = query ? findExistingPlanMatch(query) : null;
        if (existing) {
            if (existing.type === 'catalog') selectPlan(existing.plan);
            else if (existing.type === 'server-custom') applyServerCustomPlan(existing.plan.id);
            else applyLocalCustomPlan(existing.plan);
            toast('توجد بالفعل خطة بنفس هذا الاسم — تم اختيارها', 'info');
            return;
        }
        section?.querySelector('#dreCustomPlanPanel')?.classList.remove('hidden');
        section?.querySelector('#drePlanDropdown')?.classList.add('hidden');
        // Pre-fill and run the "search again, everywhere" box (see
        // renderCustomPlanExistingMatches() above) with the same query —
        // an exact-name miss here doesn't mean the plan is genuinely
        // missing, just that it isn't filed under an identical
        // name/cancer type, so staff get one more real chance to find it
        // before falling back to "closest match + note".
        const existingSearchInput = section?.querySelector('#dreCustomPlanExistingSearch');
        if (existingSearchInput) {
            existingSearchInput.value = query;
            renderCustomPlanExistingMatches(query);
            existingSearchInput.focus();
        }
    }

    function hideCustomPlanPanel() {
        const section = getSection();
        section?.querySelector('#dreCustomPlanPanel')?.classList.add('hidden');
        const existingSearchInput = section?.querySelector('#dreCustomPlanExistingSearch');
        if (existingSearchInput) existingSearchInput.value = '';
        section?.querySelector('#dreCustomPlanExistingDropdown')?.classList.add('hidden');
        section?.querySelector('#dreCustomPlanChosenBox')?.classList.add('hidden');
        const noteEl = section?.querySelector('#dreCustomPlanNote');
        if (noteEl) noteEl.value = '';
        customPlanExistingGroups = [];
        pendingClosestPlanRow = null;
    }

    // saveCustomPlanDraft() (brand-new custom plan creation) has been
    // removed — see ALLOW_NEW_CUSTOM_PLANS above. Its button
    // (data-action="save-custom-plan") is replaced by
    // data-action="confirm-closest-plan" -> confirmClosestPlanWithNote().
    // rememberLocalCustomPlan()/applyLocalCustomPlan() are kept below only
    // to keep already-saved local drafts from previous sessions selectable.

    // Shared by applyLocalCustomPlan()/applyServerCustomPlan() (re-selecting
    // a previously-saved custom plan that already exists) and
    // applyLocalCustomPlan() (re-selecting a previously-saved one) so both
    // paths render an identical "custom plan" summary card.
    function renderSelectedCustomPlanCard(plan) {
        const root = getSection()?.querySelector('#dreSelectedPlan');
        if (!root) return;
        root.className = 'p-4 rounded-xl border-2 border-amber-500 bg-amber-50';
        root.innerHTML = `<div class="flex items-start justify-between gap-3"><div><div class="text-lg font-bold text-amber-900">${escapeHtml(plan.name)}</div><div class="text-sm text-amber-800 mt-1">خطة مخصصة — تحتاج مراجعة قبل التقديم</div></div><button data-action="clear-plan" class="text-slate-500 hover:text-rose-600"><i class="ri-close-line text-xl"></i></button></div><div class="grid grid-cols-2 md:grid-cols-3 gap-2 mt-3 text-sm"><div class="bg-white rounded-lg p-2"><div class="dre-muted">اسم الموقع</div><strong>${escapeHtml(plan.websiteName)}</strong></div><div class="bg-white rounded-lg p-2"><div class="dre-muted">كود الموقع</div><strong>${escapeHtml(plan.websiteCode || 'مراجعة يدوية')}</strong></div><div class="bg-white rounded-lg p-2"><div class="dre-muted">نوع الدورة</div><strong>${escapeHtml(cycleCategoryLabel(plan.cycle))}</strong></div></div>`;
    }

    function selectPlan(plan) {
        if (!requireCancerTypeFirst()) return;
        selectedPlan = plan;
        selectedCustomPlan = null;
        syncCascadeToPlan(plan);
        const root = getSection()?.querySelector('#dreSelectedPlan');
        const search = getSection()?.querySelector('#drePlanSearch');
        if (search) search.value = plan.reception_display_name || '';
        if (root) {
            const diagnoses = plan.diagnosis_codes?.length ? plan.diagnosis_codes.map((code, i) => `${code}${plan.diagnosis_names?.[i] ? ` — ${plan.diagnosis_names[i]}` : ''}`).join(' | ') : 'غير محدد';
            root.className = `p-4 rounded-xl border-2 ${plan.review_required ? 'border-amber-400 bg-amber-50' : 'border-indigo-500 bg-indigo-50'}`;
            root.innerHTML = `
                <div class="flex flex-wrap items-start justify-between gap-3">
                    <div>
                        <div class="text-lg font-bold ${plan.review_required ? 'text-amber-900' : 'text-indigo-900'}">${escapeHtml(plan.reception_display_name)}${plan.review_required ? '<span class="dre-review-badge">تحتاج مراجعة</span>' : ''}</div>
                        <div class="text-sm ${plan.review_required ? 'text-amber-800' : 'text-indigo-700'} mt-1">${escapeHtml(cycleCategoryLabel(plan.cycle_category))}</div>
                    </div>
                    <button data-action="clear-plan" class="text-slate-500 hover:text-rose-600"><i class="ri-close-line text-xl"></i></button>
                </div>
                ${plan.review_required ? '<div class="mt-2 text-xs text-amber-800">هذه الخطة غير مُعتمدة تلقائياً في النظام (تحتاج مراجعة). إذا رفض النظام إنشاء الطلب بها، راجع مسؤول قائمة الخطط لاعتمادها.</div>' : ''}
                <div class="mt-3 text-sm">
                    <div class="bg-white rounded-lg p-2 inline-block"><span class="dre-muted">التشخيص:</span> <strong>${plan.diagnosis_required ? 'يلزم تأكيد كود' : 'لا يلزم'}</strong></div>
                </div>
                ${plan.diagnosis_required ? `<div class="mt-1 text-xs text-slate-600"><strong>سياق التشخيص:</strong> ${escapeHtml(diagnoses)}</div>` : ''}
                ${plan.diagnosis_required ? `<div class="mt-3"><label class="dre-label" for="dreDiagnosisCode">اختر كود التشخيص المطلوب لتحديد كود الموقع *</label><select id="dreDiagnosisCode" class="dre-input"><option value="">اختر كود التشخيص</option>${plan.diagnosis_codes.map((c, i) => `<option value="${escapeHtml(c)}">${escapeHtml(c)} — ${escapeHtml(plan.diagnosis_names?.[i] || '')}</option>`).join('')}</select></div>` : ''}
            `;
            makeSelectSearchable(root.querySelector('#dreDiagnosisCode'));
        }
        getSection()?.querySelector('#drePlanDropdown')?.classList.add('hidden');
        renderPopularPlans();
        // Complete already (no diagnosis code needed)? Queues immediately.
        // Otherwise waits for the diagnosis-code <select> above to be
        // filled in (see the #dreDiagnosisCode change listener in
        // wireEvents), so nothing gets queued half-finished.
        maybeAutoQueueCurrentSelection();
    }

    function clearSelectedPlan(opts = {}) {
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
        // opts.keepCascade=true is used by onCancerTypeChange/
        // onRequestCategoryChange, which are already changing the cascade
        // themselves — resetting it again here would fight that change.
        // The plain "x" clear-plan button (opts empty) does reset it, since
        // clearing the plan with no other context is a fresh start.
        if (!opts.keepCascade) {
            selectedCancerTypeGroup = '';
            selectedRequestCategory = '';
            renderCancerTypeOptions();
            renderCategoryOptions();
        }
        // (The old free-text custom-plan-creation fields these guarded lines
        // used to clear no longer exist — see the note in clearForm() below —
        // hideCustomPlanPanel() clears everything the replacement panel needs.)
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
        // Handles picking a treatment plan before picking the patient —
        // now that a patient is selected, a plan chosen earlier can queue.
        maybeAutoQueueCurrentSelection();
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
        dropdown.innerHTML = results.length ? dropdownHintHtml() + results.map((p, i) => `
            <div class="dre-result" data-patient-id="${Number(p.id)}" data-name="${escapeHtml(p.name)}" data-national-id="${escapeHtml(p.national_id || '')}" data-file-number="${escapeHtml(p.patient_file_number || '')}">
                <div class="font-semibold text-slate-700">${escapeHtml(p.name)}</div>
                <div class="dre-muted">${escapeHtml(p.national_id || '-')} · ملف ${escapeHtml(p.patient_file_number || '-')}</div>
            </div>`).join('') : `
            <div class="p-3 text-sm text-slate-500">لم يتم العثور على مريض بهذا البحث.</div>
            <div class="p-3 border-t"><button data-action="show-new-patient" class="w-full px-3 py-2 rounded-lg bg-sky-600 text-white hover:bg-sky-700"><i class="ri-user-add-line"></i> إضافة مريض جديد</button></div>`;
        dropdown.classList.remove('hidden');
        resetDropdownHighlight(dropdown);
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

    // Highlights a case created from the revenue module's decree-renewal
    // question (source_module = 'revenue') so staff can tell it apart from
    // one entered directly here, without it needing to look or behave any
    // differently otherwise — it's the exact same case row either way.
    //
    // HOW a case is known to be revenue-originated: revenue.js stores the
    // case id it created on the revenue row (revenue_entries.
    // decree_request_case_id). loadRevenueCaseLinks() reads those links and
    // tagRevenueSourcedCases() stamps r.source_module = 'revenue' on the
    // matching caseRows. This deliberately does NOT depend on any change to
    // create_decree_request_case_v2 or to the decree_request_case_export view
    // (adding a p_* parameter to that RPC breaks every call until the SQL is
    // deployed — see the IMPORTANT note at the top of this file).
    let revenueCaseLinks = new Map(); // Number(case_id) -> { entryId, revenueDate }
    // LOAD FIX: used to download EVERY revenue entry with a linked case on each call (and it is called twice per
    // load). Now only the links for the case ids passed in are read, in chunks of 200.
    async function loadRevenueCaseLinks(caseIds) {
        try {
            const ids = [...new Set((caseIds || []).filter(v => v != null).map(Number))];
            const next = new Map();
            for (let i = 0; i < ids.length; i += 200) {
                const res = await axios.get(`${SUPABASE_URL}/rest/v1/${TRACKER_TABLE}?select=id,revenue_date,decree_request_case_id&decree_request_case_id=in.(${ids.slice(i, i + 200).join(',')})`, { headers: getHeaders() });
                for (const r of res.data || []) next.set(Number(r.decree_request_case_id), { entryId: r.id, revenueDate: r.revenue_date });
            }
            revenueCaseLinks = next;
        } catch (error) {
            // Column not created yet (decree_revenue_link_migration.sql not run) or no read access.
            console.warn('[DRE] could not load revenue->case links', error.response?.data?.message || error.message);
            revenueCaseLinks = new Map();
        }
    }
    function tagRevenueSourcedCases() {
        caseRows.forEach(r => {
            if (revenueCaseLinks.has(Number(r.case_id))) r.source_module = 'revenue';
        });
    }
    function caseSourceBadge(r) {
        if ((r.source_module || 'decree_request_entry') !== 'revenue') return '';
        return '<span class="dre-status dre-status-open" title="تم إنشاء هذا الطلب تلقائياً من وحدة الإيرادات">من الإيرادات</span>';
    }

    function statusBadge(status) {
        const s = String(status || '');
        let cls = 'dre-status-ready';
        if (['PENDING', 'ADMIN_LETTER', 'RESUBMISSION'].includes(s)) cls = 'dre-status-open';
        if (s === 'FINAL_APPROVED') cls = 'dre-status-final';
        if (['FINAL_DECLINED', 'CANCELLED', 'CLOSED'].includes(s)) cls = 'dre-status-closed';
        return `<span class="dre-status ${cls}">${escapeHtml(s || '-')}</span>`;
    }

    // Real SMC status column ("الحالة التفصيلية"). attempt_status is only
    // this app's own workflow value (it stays SUBMITTED for the whole life
    // of a sent request — the daily sync never changes it), so on its own it
    // could never show what SMC actually answered. The daily sync
    // (decree_status_and_letters_sync.py) writes the real answer to
    // smc_status_raw / smc_status_normalized on the attempt, and
    // decree_request_case_export_FIX.sql exposes them on this view. When
    // present they are shown first (Arabic text exactly as on the SMC site);
    // the workflow value is kept underneath, small, for reference. Falls
    // back to the old behaviour for a row with no sync result yet — or if
    // the view has not been updated yet (the fields are then undefined).
    function detailedStatusHtml(r) {
        const raw = String(r.smc_status_raw || '').trim();
        if (!raw) return statusBadge(r.attempt_status || r.case_status);
        const bucket = String(r.smc_status_normalized || '');
        let cls = 'dre-status-ready';
        if (bucket === 'Approved') cls = 'dre-status-final';
        else if (bucket === 'Admin_Letter') cls = 'dre-status-open';
        else if (bucket.startsWith('Cancelled')) cls = 'dre-status-closed';
        const workflow = String(r.attempt_status || r.case_status || '');
        return `<span class="dre-status ${cls}" title="الحالة الفعلية على موقع SMC (تُحدَّث يومياً)">${escapeHtml(raw)}</span>`
            + (workflow ? `<div class="dre-muted" style="font-size:10px;">${escapeHtml(workflow)}</div>` : '');
    }

    // Every row already carries response_text from decree_request_case_export
    // (it's what pre-fills dreUpdateResponseText when "تحديث الحالة" is
    // opened — see openCaseUpdate() — and what exportCases() puts in the
    // Excel column 'نص الرد'). This adds a plain expand/collapse right under
    // the status badge, using data already loaded — no new fetch.
    //
    // WHEN IT SHOWS: this used to key on attempt_status === 'ADMIN_LETTER',
    // which the daily sync never sets (it leaves attempt_status at
    // SUBMITTED and stamps the CASE instead — خطاب ادارى becomes case_status
    // FINAL_DECLINED, see BUCKET_TO_CASE_STATUS in the sync script), so a
    // request the sync found at خطاب ادارى showed no letter at all. It now
    // shows for any admin-letter outcome however it was recorded: the
    // manual ADMIN_LETTER value on either the case or the attempt, the
    // sync's FINAL_DECLINED, or the attempt's smc_status_normalized =
    // 'Admin_Letter'.
    function renderAdminLetterHint(r) {
        const isLetter = r.attempt_status === 'ADMIN_LETTER'
            || r.case_status === 'ADMIN_LETTER'
            || r.case_status === 'FINAL_DECLINED'
            || r.smc_status_normalized === 'Admin_Letter';
        if (!isLetter) return '';
        const text = (r.response_text || '').trim();
        if (!text) return '<div class="dre-muted" style="font-size:11px;">لم يُسحب نص الخطاب بعد (تسحبه المزامنة اليومية تلقائياً) — أو أضِفه يدوياً من «تحديث الحالة».</div>';
        const respId = `dre-admin-letter-${Number(r.case_id || 0)}`;
        return `<div style="margin-top:4px;">
            <span style="color:#2563eb;cursor:pointer;font-size:11px;" data-action="toggle-admin-letter-text" data-target="${respId}">عرض نص الخطاب</span>
            <div id="${respId}" style="display:none;white-space:pre-wrap;font-size:11px;margin-top:4px;padding:6px;border-radius:6px;background:#fff7ed;border:1px solid #fed7aa;max-width:320px;">${escapeHtml(text)}</div>
        </div>`;
    }

    // Single source of truth for "what's currently on screen" — used by
    // both renderCases() and exportCases(), so the export always matches
    // exactly what the user is looking at (same filters + same row cap).
    // getFilteredCases() applies every filter but NOT the row-count cap —
    // it's split out so the result count shown to the user (see
    // renderCases()) can say "X من Y طلب مطابق" instead of just X.
    function getFilteredCases() {
        const section = getSection();
        // Two independent boxes, ANDed together: the first box matches
        // either an ID number (digits-only, with Arabic-Indic numerals
        // normalized to Western so an ID typed or stored in either digit
        // script still matches) OR the patient's name (plain lowercase
        // substring); the second is a free-text box for anything that
        // lives inside the treatment plan's wording. Splitting them avoids
        // the old single combined box either over-matching (a stray digit
        // inside plan text) or under-matching (a digit-script mismatch
        // made the ID silently never match anything).
        const idQueryRaw = section?.querySelector('#dreCaseSearchId')?.value.trim() || '';
        const idQueryDigits = normalizeDigits(idQueryRaw);
        const idQueryText = idQueryRaw.toLowerCase();
        const planQuery = (section?.querySelector('#dreCaseSearchPlan')?.value || '').trim().toLowerCase();
        const status = section?.querySelector('#dreCaseStatus')?.value || 'all';
        const tumorType = section?.querySelector('#dreCaseTumorType')?.value || 'all';
        const submittedBy = section?.querySelector('#dreCaseSubmittedBy')?.value || 'all';
        const source = section?.querySelector('#dreCaseSource')?.value || 'all';
        const dateFrom = section?.querySelector('#dreCaseDateFrom')?.value || '';
        const dateTo = section?.querySelector('#dreCaseDateTo')?.value || '';
        return caseRows.filter(r => {
            if (status !== 'all' && r.case_status !== status) return false;
            if (tumorType !== 'all' && collapseWs(cancerGroupForCaseRow(r)) !== collapseWs(tumorType)) return false;
            if (submittedBy !== 'all' && (r.submitted_by || '') !== submittedBy) return false;
            // Rows created before the source_module column existed have no
            // value at all — treat those as 'decree_request_entry' (this
            // module), since that's the only place a case could come from
            // before the revenue module could create real cases.
            if (source !== 'all' && (r.source_module || 'decree_request_entry') !== source) return false;
            if (dateFrom) {
                const created = r.created_at ? new Date(r.created_at) : null;
                if (!created || Number.isNaN(created.getTime()) || created < new Date(`${dateFrom}T00:00:00`)) return false;
            }
            if (dateTo) {
                const created = r.created_at ? new Date(r.created_at) : null;
                if (!created || Number.isNaN(created.getTime()) || created > new Date(`${dateTo}T23:59:59.999`)) return false;
            }
            if (idQueryRaw) {
                const idHaystack = normalizeDigits([r.national_id, r.patient_file_number, r.case_id, r.website_request_id].filter(Boolean).join(' '));
                const nameHaystack = (r.patient_name || '').toLowerCase();
                const idMatches = idQueryDigits && idHaystack.includes(idQueryDigits);
                const nameMatches = nameHaystack.includes(idQueryText);
                if (!idMatches && !nameMatches) return false;
            }
            if (planQuery) {
                // Every treatment-plan text field that could realistically
                // hold the keyword the user typed: the catalog/custom
                // plan's display name, its official "اسم الخطة الرسمي" /
                // medical-report wording, the MDT submission-script text,
                // the free-text notes, and the diagnosis code/names.
                // r.diagnosis_names comes back as an array from
                // decree_request_case_export, so it's joined first.
                const diagnosisNames = Array.isArray(r.diagnosis_names) ? r.diagnosis_names.filter(Boolean).join(' ') : '';
                const planHaystack = [
                    r.patient_name,
                    r.reception_display_name,
                    r.custom_plan_name,
                    r.website_protocol_code,
                    r.website_submission_treatment_plan,
                    r.medical_report_treatment_plan_text,
                    r.mdt_treatment_plan_text,
                    r.diagnosis_code,
                    diagnosisNames,
                    r.notes,
                ].filter(Boolean).join(' ').toLowerCase();
                if (!planHaystack.includes(planQuery)) return false;
            }
            return true;
        });
    }

    // ─── server-side search fallback ───────────────────────────────────
    // loadCases() only ever loads the CASE_LIMIT (500) most recent
    // requests — that's the actual reason a correctly-typed ID or plan
    // keyword can still show "no results": the request may simply be
    // older than that window and was never fetched into caseRows in the
    // first place, so no amount of fixing the in-memory matching logic
    // helps. This queries Supabase directly (not limited to that window)
    // and merges any hits into caseRows, but ONLY when the local search
    // came up empty — so normal browsing/searching within the recent
    // window stays instant and never hits the network.
    async function maybeExpandSearchFromServer() {
        const section = getSection();
        const idQueryRaw = section?.querySelector('#dreCaseSearchId')?.value.trim() || '';
        const planQueryRaw = (section?.querySelector('#dreCaseSearchPlan')?.value || '').trim();
        if (!idQueryRaw && !planQueryRaw) return;
        if (getFilteredCases().length > 0) return; // already have local matches, no need to reach out
        const token = ++searchExpandToken;
        const countEl = section?.querySelector('#dreCasesResultCount');
        if (countEl) countEl.textContent = 'جارٍ البحث في كل الطلبات المحفوظة (وليس فقط الأحدث)...';
        try {
            const orParts = [];
            const idDigits = normalizeDigits(idQueryRaw);
            if (idDigits) {
                ['national_id', 'patient_file_number', 'website_request_id'].forEach(col => orParts.push(`${col}.ilike.*${idDigits}*`));
                if (/^\d+$/.test(idDigits)) orParts.push(`case_id.eq.${idDigits}`);
            }
            if (idQueryRaw) {
                orParts.push(`patient_name.ilike.*${escapeIlikeValue(idQueryRaw)}*`);
            }
            if (planQueryRaw) {
                const q = escapeIlikeValue(planQueryRaw);
                ['reception_display_name', 'custom_plan_name', 'website_protocol_code', 'website_submission_treatment_plan', 'medical_report_treatment_plan_text', 'mdt_treatment_plan_text', 'notes', 'diagnosis_code']
                    .forEach(col => orParts.push(`${col}.ilike.*${q}*`));
            }
            if (!orParts.length) return;
            const url = `${SUPABASE_URL}/rest/v1/decree_request_case_export?select=*&or=(${orParts.join(',')})&order=created_at.desc&limit=100`;
            const res = await axios.get(url, { headers: getHeaders() });
            if (token !== searchExpandToken) return; // a newer search superseded this one
            const found = res.data || [];
            if (found.length) {
                const existingIds = new Set(caseRows.map(r => r.case_id));
                const merged = found.filter(r => !existingIds.has(r.case_id));
                if (merged.length) caseRows = [...caseRows, ...merged];
            }
            renderCases();
            if (found.length) { await loadDreRawPlanText(); renderCases(); }
        } catch (error) {
            if (token !== searchExpandToken) return;
            console.warn('[DRE] server-side search expansion failed', error);
            renderCases();
        }
    }

    // PostgREST's or=(...) syntax treats comma/parenthesis/period as
    // structural, so a search value containing them would otherwise break
    // the filter (or get silently misparsed) — strip them since they're
    // never meaningful inside a plan-text/name search term anyway.
    function escapeIlikeValue(value) {
        return String(value ?? '').replace(/[(),]/g, ' ').trim();
    }

    // Applies the row-count cap (25/50/100/all) on top of getFilteredCases().
    // caseRows is already ordered newest-first (loadCases() sorts by
    // created_at.desc server-side), so slicing the first N here is exactly
    // "last N submitted requests matching the current filters".
    function getVisibleCases() {
        const filtered = getFilteredCases();
        const section = getSection();
        const pageSize = section?.querySelector('#dreCasesPageSize')?.value || '25';
        if (pageSize === 'all') return filtered;
        const n = Number(pageSize) || 25;
        return filtered.slice(0, n);
    }

    // Rebuilds the "تم الإنشاء بواسطة" filter dropdown from whatever
    // submitted_by values actually exist in the loaded data, preserving
    // the currently-selected value if it's still present. Called after
    // every loadCases() so newly-seen submitters show up automatically.
    function populateSubmittedByFilter() {
        const select = getSection()?.querySelector('#dreCaseSubmittedBy');
        if (!select) return;
        const previous = select.value;
        const names = [...new Set(caseRows.map(r => r.submitted_by).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ar'));
        select.innerHTML = '<option value="all">الكل</option>' + names.map(name => `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`).join('');
        if (names.includes(previous)) select.value = previous;
        makeSelectSearchable(select);
    }

    function renderCasesBulkBar() {
        const bar = getSection()?.querySelector('#dreCasesBulkBar');
        if (!bar) return;
        const n = selectedCaseIds.size;
        bar.className = `flex items-center justify-between mb-2 p-2 rounded-lg flex-wrap gap-2 ${n ? 'bg-indigo-50 border border-indigo-200' : ''}`;
        bar.innerHTML = `
            <span class="text-sm ${n ? 'text-indigo-800 font-semibold' : 'text-gray-400'}">${n ? `تم تحديد ${n} طلب` : 'لم يتم تحديد أي طلب'}</span>
            <div class="flex gap-2">
                <button data-action="bulk-mark-cases-done" ${n ? '' : 'disabled'} class="px-3 py-1.5 rounded-lg text-sm bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-40 disabled:cursor-not-allowed"><i class="ri-check-double-line"></i> تحديد المحدد كمنتهي</button>
                <button data-action="bulk-unmark-cases-done" ${n ? '' : 'disabled'} class="px-3 py-1.5 rounded-lg text-sm bg-amber-100 text-amber-700 hover:bg-amber-200 disabled:opacity-40 disabled:cursor-not-allowed"><i class="ri-arrow-go-back-line"></i> إلغاء التحديد كمنتهي</button>
                <button data-action="bulk-clear-case-selection" ${n ? '' : 'disabled'} class="px-3 py-1.5 rounded-lg text-sm bg-gray-100 text-gray-600 hover:bg-gray-200 disabled:opacity-40 disabled:cursor-not-allowed">إلغاء التحديد</button>
            </div>`;
    }

    function handleCasesBulkBarClick(event) {
        const action = event.target.closest('[data-action]')?.dataset.action;
        if (action === 'bulk-mark-cases-done') bulkSetCasesMarkedDone(true);
        if (action === 'bulk-unmark-cases-done') bulkSetCasesMarkedDone(false);
        if (action === 'bulk-clear-case-selection') { selectedCaseIds.clear(); renderCases(); }
    }

    function handleCasesResultsChange(event) {
        const rowCheckbox = event.target.closest('[data-case-row-id]');
        if (rowCheckbox) {
            const id = Number(rowCheckbox.dataset.caseRowId);
            if (rowCheckbox.checked) selectedCaseIds.add(id); else selectedCaseIds.delete(id);
            renderCases();
            return;
        }
        if (event.target.id === 'dreCasesSelectAll') {
            const data = getVisibleCases();
            if (event.target.checked) data.forEach(r => selectedCaseIds.add(Number(r.case_id)));
            else data.forEach(r => selectedCaseIds.delete(Number(r.case_id)));
            renderCases();
        }
    }

    // Bulk, lightweight "mark done" — separate from the formal
    // case_status/attempt_status workflow above. Only stamps/clears
    // marked_done_at; no request id or response text required.
    async function bulkSetCasesMarkedDone(markedDone) {
        if (!selectedCaseIds.size) return;
        try {
            const ids = [...selectedCaseIds];
            await axios.post(`${SUPABASE_URL}/rest/v1/rpc/bulk_set_decree_request_cases_marked_done`, {
                p_case_ids: ids,
                p_marked_done: Boolean(markedDone),
            }, { headers: getHeaders() });
            // marking done now also closes case_status server-side (and
            // unmarking restores whatever it was before, see
            // fix_marked_done_status.sql), so we can't just patch
            // marked_done_at locally anymore — refetch to pick up the
            // real case_status.
            toast(markedDone ? `تم تحديد ${ids.length} طلب كمنتهي` : `تم إلغاء تحديد ${ids.length} طلب كمنتهي`, 'success');
            await loadCases();
            uniDataLoaded = false;
            if (activeCasesTab === 'unified') await loadUnifiedData();
        } catch (error) {
            toast(error.response?.data?.message || error.message, 'error');
        }
    }

    // ─── per-row "recent requests for this patient" strip ──────────────────
    // Requested addition: under every request in this table, the same
    // compact "طلبات سابقة لهذا المريض خلال آخر 30 يوم" line that already
    // ships in smc-submissions.js's list — plan name, then current status,
    // with an expand toggle for the admin-letter response text — so a
    // person can see this patient's recent decree history without leaving
    // this table. Built entirely from caseRows (already loaded for the
    // whole table), so it costs no extra request-per-row.
    const DRE_RECENT_LOOKBACK_DAYS = 30;

    // case_id -> decree_smc_status_tracking.treatment_plan_text. Loaded ONLY
    // for rows whose reception_display_name is empty (i.e. the request
    // wasn't made against one of our saved plans). Used purely to DISPLAY
    // that wording in the strip below — never written back anywhere, so an
    // unmatched plan is shown as-is and is never turned into a new row in
    // decree_treatment_plans or decree_custom_treatment_plans.
    //
    // NOTE on what this column actually is (confirmed via pg_get_viewdef):
    // it is `decree_request_attempts.website_submission_treatment_plan` —
    // the plan text THIS APP submitted to SMC, snapshotted at submission
    // time — NOT text scraped off SMC's site by any sync script. The view
    // only includes cases with an actual submitted attempt, so this is
    // populated for every such case; a case missing here was never
    // submitted to SMC at all, which is why "بلا خطة" is still correct for it.
    let dreRawPlanTextByCaseId = new Map();

    async function loadDreRawPlanText() {
        dreRawPlanTextByCaseId = new Map();
        const unresolvedIds = [...new Set(
            caseRows.filter(r => !((r.reception_display_name || '').trim())).map(r => Number(r.case_id)).filter(Boolean)
        )];
        if (!unresolvedIds.length) return;
        for (let i = 0; i < unresolvedIds.length; i += 100) {
            const chunk = unresolvedIds.slice(i, i + 100);
            try {
                const res = await axios.get(`${SUPABASE_URL}/rest/v1/decree_smc_status_tracking?select=case_id,treatment_plan_text&case_id=in.(${chunk.join(',')})`, { headers: getHeaders() });
                (res.data || []).forEach(t => {
                    const text = (t.treatment_plan_text || '').trim();
                    if (text) dreRawPlanTextByCaseId.set(Number(t.case_id), text);
                });
            } catch (error) {
                // Best-effort: if decree_smc_status_tracking isn't set up here,
                // these rows just fall through to "بلا خطة" below, same as before.
                console.warn('[decree-request-entry] could not load raw SMC plan text for unresolved plans', error.response?.data?.message || error.message);
                break;
            }
        }
    }

    // Display name for ANY case row (this table's own rows, reused for the
    // "other requests" strip too): the resolved plan name if there is one,
    // else the raw SMC-website wording caught for that specific case, else
    // "بلا خطة" as the genuine last resort (a case with nothing recorded
    // anywhere yet).
    function dreCasePlanDisplayName(r) {
        const resolved = (r.reception_display_name || '').trim();
        if (resolved) return resolved;
        const raw = dreRawPlanTextByCaseId.get(Number(r.case_id));
        return raw || 'بلا خطة';
    }

    // Same admin-letter detection detailedStatusHtml()/renderAdminLetterHint()
    // already use for a row's own status column, reused here so a sibling
    // request's status in the strip always matches what its own row would
    // show if it were the one on screen.
    function dreCaseIsAdminLetter(r) {
        return r.attempt_status === 'ADMIN_LETTER'
            || r.case_status === 'ADMIN_LETTER'
            || r.case_status === 'FINAL_DECLINED'
            || r.smc_status_normalized === 'Admin_Letter';
    }
    function dreCaseStatusLabel(r) {
        const raw = String(r.smc_status_raw || '').trim();
        return raw || String(r.attempt_status || r.case_status || '-');
    }
    function dreRecentRequestColor(r) {
        if (dreCaseIsAdminLetter(r)) return '#be123c';                                   // rose — needs a look
        if (r.case_status === 'FINAL_APPROVED') return '#15803d';                        // green — resolved fine
        if (r.case_status === 'CANCELLED' || r.case_status === 'CLOSED') return '#94a3b8'; // muted grey — inactive
        return '#0369a1';                                                                // blue — still in progress
    }

    // Every OTHER request for the same patient within the last
    // DRE_RECENT_LOOKBACK_DAYS days, newest first — excludes the row itself.
    function dreOtherRecentRequests(r) {
        if (r.patient_id == null) return [];
        const cutoff = Date.now() - DRE_RECENT_LOOKBACK_DAYS * 24 * 60 * 60 * 1000;
        return caseRows.filter(o =>
            o.patient_id != null && Number(o.patient_id) === Number(r.patient_id)
            && Number(o.case_id) !== Number(r.case_id)
            && o.created_at && new Date(o.created_at).getTime() >= cutoff
        ).sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    }

    // Renders as an extra table row right under the request's own row (see
    // renderCases()), spanning every column so the strip reads as one line
    // under the request rather than a column of its own.
    function renderDreRecentRequestsRow(r) {
        const items = dreOtherRecentRequests(r);
        if (!items.length) return '';
        const shown = items.slice(0, 6);
        const line = shown.map(it => {
            const respId = `dre-hist-resp-${Number(r.case_id)}-${Number(it.case_id)}`;
            const isLetter = dreCaseIsAdminLetter(it);
            const text = (it.response_text || '').trim();
            const toggle = isLetter
                ? (text
                    ? ` <span data-action="toggle-admin-letter-text" data-target="${respId}" style="cursor:pointer;text-decoration:underline;color:#be123c;">عرض نص الخطاب</span><span id="${respId}" style="display:none;white-space:pre-wrap;background:#fff7ed;border:1px solid #fed7aa;border-radius:4px;padding:2px 5px;margin-inline-start:4px;color:#7c2d12;">${escapeHtml(text)}</span>`
                    : ` <span style="opacity:.65;">— لا يوجد نص خطاب محفوظ بعد</span>`)
                : '';
            return `<span style="color:${dreRecentRequestColor(it)};"><strong>${escapeHtml(dreCasePlanDisplayName(it))}</strong>: ${escapeHtml(dreCaseStatusLabel(it))}</span>${toggle}`;
        }).join('<span style="color:#cbd5e1;"> &nbsp;|&nbsp; </span>');
        const moreBit = items.length > shown.length ? `<span class="dre-muted"> +${items.length - shown.length} أخرى</span>` : '';
        return `<tr><td></td><td colspan="7" style="padding-top:0;padding-bottom:8px;">
            <div style="font-size:10.5px;line-height:1.7;">
                <span class="dre-muted" style="font-size:10.5px;">طلبات سابقة لهذا المريض خلال آخر ${DRE_RECENT_LOOKBACK_DAYS} يوم (${items.length}):</span>
                ${line}${moreBit}
            </div>
        </td></tr>`;
    }

    function renderCases() {
        const root = getSection()?.querySelector('#dreCasesResults');
        if (!root) return;
        const data = getVisibleCases();
        const totalMatching = getFilteredCases().length;
        const countEl = getSection()?.querySelector('#dreCasesResultCount');
        if (countEl) {
            countEl.textContent = totalMatching === 0
                ? 'لا توجد طلبات مطابقة'
                : (data.length < totalMatching
                    ? `عرض ${data.length} من ${totalMatching} طلب مطابق للفلاتر الحالية`
                    : `${totalMatching} طلب مطابق للفلاتر الحالية`);
        }
        renderCasesBulkBar();
        // Drop selected ids that fell out of the current search/filter.
        const visibleIdSet = new Set(data.map(r => Number(r.case_id)));
        [...selectedCaseIds].forEach(id => { if (!visibleIdSet.has(id)) selectedCaseIds.delete(id); });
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
        const allSelected = data.length > 0 && data.every(r => selectedCaseIds.has(Number(r.case_id)));
        root.innerHTML = `<table class="dre-table w-full text-sm"><thead><tr>
            <th><input type="checkbox" id="dreCasesSelectAll" ${allSelected ? 'checked' : ''}></th>
            <th>الحالة</th><th>التاريخ</th><th>المريض</th><th>الخطة المختصرة</th><th>رقم طلب الموقع</th><th>الحالة التفصيلية</th><th>منتهي</th><th>إجراءات</th>
        </tr></thead><tbody>${data.map(r => {
            const caseId = Number(r.case_id || 0);
            return `<tr>
            <td><input type="checkbox" data-case-row-id="${caseId}" ${selectedCaseIds.has(caseId) ? 'checked' : ''}></td>
            <td>${statusBadge(r.case_status)}</td>
            <td>${escapeHtml(formatDateTime(r.created_at))}</td>
            <td><strong>${escapeHtml(r.patient_name || '-')}</strong> ${caseSourceBadge(r)}<div class="dre-muted">ملف ${escapeHtml(r.patient_file_number || '-')}${r.submitted_by ? ' · بواسطة ' + escapeHtml(r.submitted_by) : ''}</div></td>
            <td>${escapeHtml(r.reception_display_name || '-')}</td>
            <td class="font-mono">${escapeHtml(r.website_request_id || '-')}</td>
            <td>${detailedStatusHtml(r)}${renderAdminLetterHint(r)}</td>
            <td>${r.marked_done_at ? `<span class="dre-status dre-status-final" title="${escapeHtml(formatDateTime(r.marked_done_at))}"><i class="ri-check-line"></i> ${escapeHtml(formatDateTime(r.marked_done_at))}</span>` : '<span class="dre-muted">-</span>'}</td>
            <td>
                <div class="flex flex-wrap gap-1">
                    <button data-action="edit-case" data-attempt-id="${Number(r.attempt_id || 0)}" class="px-2 py-1 rounded-lg bg-amber-100 text-amber-800 hover:bg-amber-200" title="تحديث حالة محاولة التقديم">تحديث الحالة</button>
                    <button data-action="edit-case-details" data-case-id="${caseId}" class="px-2 py-1 rounded-lg bg-indigo-100 text-indigo-800 hover:bg-indigo-200" title="تعديل نوع الورم/الملاحظات">تعديل</button>
                    ${canDeleteCases ? `<button data-action="delete-case" data-case-id="${caseId}" data-case-label="${escapeHtml(r.patient_name || '')} — ${escapeHtml(r.reception_display_name || '')}" class="px-2 py-1 rounded-lg bg-rose-100 text-rose-800 hover:bg-rose-200" title="حذف الطلب نهائياً"><i class="ri-delete-bin-line"></i> حذف</button>` : ''}
                </div>
            </td>
        </tr>${renderDreRecentRequestsRow(r)}`;
        }).join('')}</tbody></table>`;
    }

    // Module-open calls pass {cached:true} and reuse the case list fetched in the
    // last 5 minutes (navigating away and back used to re-download ~0.9 MB each
    // time). Every write path and the manual refresh call loadCases() with no
    // argument, which ALWAYS re-fetches, so edits are never hidden.
    let _casesFetchedAt = 0;
    const CASES_OPEN_CACHE_MS = 5 * 60 * 1000;
    async function loadCases(opts) {
        const base = `${SUPABASE_URL}/rest/v1/decree_request_case_export?select=case_id,created_at,case_status,tumor_type,tumor_type_custom,diagnosis_code,cycle_category,notes,patient_id,patient_name,national_id,patient_file_number,plan_group_id,reception_display_name,website_submission_treatment_plan,website_protocol_code,current_full_value,attempt_id,website_request_id,attempt_status,response_text,needs_document_update,submitted_by,plan_source,marked_done_at,smc_status_raw,smc_status_normalized&order=created_at.desc`;
        try {
            const canReuse = opts && opts.cached && caseRows && caseRows.length && (Date.now() - _casesFetchedAt) < CASES_OPEN_CACHE_MS;
            if (!canReuse) {
                caseRows = await fetchUpTo(base, CASE_LIMIT);
                _casesFetchedAt = Date.now();
            }
            await loadRevenueCaseLinks(caseRows.map(r => r.case_id));
            tagRevenueSourcedCases();
            populateSubmittedByFilter();
            renderCancerTypeOptions(); // re-rank cancer types by real case volume
            // Best-effort, not awaited-before-render: renders once with
            // whatever plan names are already resolved, then re-renders once
            // the raw SMC-caught text for unresolved plans (if any) is in —
            // so the recent-requests strip added below never blocks the
            // main table from appearing.
            renderCases();
            await loadDreRawPlanText();
            renderCases();
        } catch (error) {
            const root = getSection()?.querySelector('#dreCasesResults');
            if (root) root.innerHTML = `<div class="p-4 rounded-lg bg-amber-50 border border-amber-200 text-amber-800">لم يتم تحميل السجل. تأكد من تشغيل SQL الخاص بالوحدة. ${escapeHtml(error.message)}</div>`;
        }
    }

    // ─── Unified tab (this module's requests + revenue module's renewals) ──
    // Reads from decree_all_requests_export, a UNION view (see SQL
    // migration) that tags every row with a literal `source` column:
    // 'DECREE_REQUEST' for rows from this module, 'REVENUE' for rows from
    // the revenue module's decree-renewal tracker. View-only — no
    // create/edit/delete here, that stays in each module's own tab.
    //
    // Task 2 fix: the view may include ALL revenue_entries rows (not just
    // those with needs_decree_renewal=true). We filter client-side on
    // source='REVENUE' rows to only keep those that are genuine decree
    // requests — same predicate the tracker module uses:
    // needs_decree_renewal=true. If the view already filters this, the
    // extra client-side check is a no-op. If the view exposes a
    // needs_decree_renewal column, we use it; otherwise we rely on the
    // view already being correct (the SQL migration should include the
    // WHERE needs_decree_renewal=true clause for REVENUE rows).
    async function loadUnifiedData() {
        const root = getSection()?.querySelector('#dreUniResults');
        const base = `${SUPABASE_URL}/rest/v1/decree_all_requests_export?select=*&order=created_at.desc`;
        try {
            // Task 2 (hardened): decree_all_requests_export is a SQL view that
            // lives only in Supabase — it's not in this repo, so whether its
            // REVENUE rows are actually pre-filtered to
            // needs_decree_renewal=true (and whether it even exposes that
            // column) can't be confirmed from the code. Trusting it silently
            // (the old fallback below) means a view without that filter would
            // leak every revenue_entries row into this tab with no visible
            // symptom. Instead, fetch the authoritative id set directly from
            // revenue_entries with a server-side eq.true filter — the exact
            // same source-of-truth query the tracker module and the
            // Duplicates tab (loadDuplicatesData) already use — and use that
            // as the one and only filter for REVENUE-sourced rows. This makes
            // correctness independent of how the view was actually defined.
            // Task 4: also select department_id/sub_department_id (to drop
            // cross-tracking rows) and decree_request_case_id (to drop rows
            // that now have a real linked case, since those already appear
            // as their own DECREE_REQUEST row with source_revenue_entry_id
            // set — keeping both would show the exact same request twice).
            // decree_request_case_id only exists once
            // decree_revenue_link_migration.sql has run. Before that, PostgREST
            // answers 400 to any request naming it — which used to blank this
            // whole tab — so fall back to the column-less query (every row then
            // simply counts as "no linked case", the pre-migration behaviour).
            const idsUrlFull = `${SUPABASE_URL}/rest/v1/${TRACKER_TABLE}?select=id,department_id,sub_department_id,decree_request_case_id&needs_decree_renewal=eq.true`;
            const idsUrlBasic = `${SUPABASE_URL}/rest/v1/${TRACKER_TABLE}?select=id,department_id,sub_department_id&needs_decree_renewal=eq.true`;
            const fetchIdRows = async () => {
                try {
                    if (typeof global.fetchAllPages === 'function') return await global.fetchAllPages(idsUrlFull, getHeaders(), DUP_LIMIT);
                    return (await axios.get(`${idsUrlFull}&limit=${DUP_LIMIT}`, { headers: getHeaders() })).data || [];
                } catch (e) {
                    if (e.response?.status !== 400) throw e;
                    if (typeof global.fetchAllPages === 'function') return await global.fetchAllPages(idsUrlBasic, getHeaders(), DUP_LIMIT);
                    return (await axios.get(`${idsUrlBasic}&limit=${DUP_LIMIT}`, { headers: getHeaders() })).data || [];
                }
            };
            let rows, realRevenueIdRows;
            [rows, realRevenueIdRows] = await Promise.all([
                fetchUpTo(base, CASE_LIMIT + DUP_LIMIT),
                fetchIdRows(),
            ]);
            // Task 2 (kept) + Task 4 (extended): the authoritative
            // REVENUE-row id set is now DIRECT rows only
            // (department_id === sub_department_id) that do NOT already
            // have a real decree_request_cases row linked — those are
            // legacy/free-text-only renewals that never became a real case
            // yet, which is exactly the set the old "Unified" view is
            // useful for surfacing.
            const realRevenueIds = new Set(
                (realRevenueIdRows || [])
                    .filter(r => r.department_id === r.sub_department_id && !r.decree_request_case_id)
                    .map(r => String(r.id))
            );
            uniRows = rows.filter(r => {
                if (r.source !== 'REVENUE') return true; // keep all DECREE_REQUEST rows
                return realRevenueIds.has(String(r.source_id));
            });
            // A DECREE_REQUEST row whose case was created from the revenue
            // module is shown (and filtered/exported) as a revenue row — it is
            // the ONE row for that request, since the matching REVENUE row was
            // dropped above (it has a linked case). Matched on r.case_id only:
            // source_id's meaning for DECREE_REQUEST rows isn't guaranteed to
            // be the case id, and a wrong match would mislabel unrelated rows.
            await loadRevenueCaseLinks(rows.filter(r => r.source === 'DECREE_REQUEST' && r.case_id != null).map(r => r.case_id));
            uniRows.forEach(r => {
                if (r.source === 'DECREE_REQUEST' && r.case_id != null && revenueCaseLinks.has(Number(r.case_id))) r.source = 'REVENUE';
            });
            uniDataLoaded = true;
            renderUnified();
        } catch (error) {
            if (root) root.innerHTML = `<div class="p-4 rounded-lg bg-amber-50 border border-amber-200 text-amber-800">لم يتم تحميل الجدول الموحد. تأكد من تشغيل SQL الخاص بـ decree_all_requests_export. ${escapeHtml(error.message)}</div>`;
        }
    }

    function uniSourceBadge(source) {
        if (source === 'REVENUE') return '<span class="dre-status dre-status-open">وحدة الإيرادات</span>';
        return '<span class="dre-status dre-status-ready">طلبات القرارات</span>';
    }

    // Same split as getFilteredCases()/getVisibleCases() above: filtering
    // is separated from the row-count cap so the result-count line can
    // show "X من Y" and so exportUnified() can reuse exactly what's
    // filtered+capped on screen.
    function getFilteredUnified() {
        const section = getSection();
        const query = section?.querySelector('#dreUniSearch')?.value.trim().toLowerCase() || '';
        const source = section?.querySelector('#dreUniSource')?.value || 'all';
        const dateFrom = section?.querySelector('#dreUniDateFrom')?.value || '';
        const dateTo = section?.querySelector('#dreUniDateTo')?.value || '';
        return uniRows.filter(r => {
            if (source !== 'all' && r.source !== source) return false;
            if (dateFrom) {
                const created = r.created_at ? new Date(r.created_at) : null;
                if (!created || Number.isNaN(created.getTime()) || created < new Date(`${dateFrom}T00:00:00`)) return false;
            }
            if (dateTo) {
                const created = r.created_at ? new Date(r.created_at) : null;
                if (!created || Number.isNaN(created.getTime()) || created > new Date(`${dateTo}T23:59:59.999`)) return false;
            }
            if (!query) return true;
            // normalizeDigits() on both sides so an ID typed with
            // Arabic-Indic numerals still matches one stored in Western
            // digits (or vice versa) — same fix as getFilteredCases().
            const haystack = [r.patient_name, r.national_id, r.patient_file_number, r.plan_or_decree_name, r.decree_number, r.source_id]
                .filter(Boolean).join(' ').toLowerCase();
            return haystack.includes(query) || normalizeDigits(haystack).includes(normalizeDigits(query));
        });
    }

    function getVisibleUnified() {
        const filtered = getFilteredUnified();
        const section = getSection();
        const pageSize = section?.querySelector('#dreUniPageSize')?.value || '25';
        if (pageSize === 'all') return filtered;
        const n = Number(pageSize) || 25;
        return filtered.slice(0, n);
    }

    function renderUnified() {
        const root = getSection()?.querySelector('#dreUniResults');
        if (!root) return;
        if (!uniDataLoaded) { root.innerHTML = '<div class="text-center text-slate-400 py-10">جارٍ التحميل...</div>'; return; }
        const data = getVisibleUnified();
        const totalMatching = getFilteredUnified().length;
        const countEl = getSection()?.querySelector('#dreUniResultCount');
        if (countEl) {
            countEl.textContent = totalMatching === 0
                ? 'لا توجد سجلات مطابقة'
                : (data.length < totalMatching
                    ? `عرض ${data.length} من ${totalMatching} سجل مطابق للفلاتر الحالية`
                    : `${totalMatching} سجل مطابق للفلاتر الحالية`);
        }
        if (!data.length) {
            root.innerHTML = '<div class="text-center text-slate-400 py-10">لا توجد سجلات في الفلتر الحالي</div>';
            return;
        }
        root.innerHTML = `<table class="dre-table w-full text-sm"><thead><tr>
            <th>المصدر</th><th>التاريخ</th><th>المريض</th><th>الخطة / القرار</th><th>رقم القرار</th><th>الحالة</th><th>منتهي بتاريخ</th>
        </tr></thead><tbody>${data.map(r => `<tr>
            <td>${uniSourceBadge(r.source)}</td>
            <td>${escapeHtml(formatDateTime(r.created_at))}</td>
            <td><strong>${escapeHtml(r.patient_name || '-')}</strong><div class="dre-muted">ملف ${escapeHtml(r.patient_file_number || '-')}</div></td>
            <td>${escapeHtml(r.plan_or_decree_name || '-')}</td>
            <td class="font-mono">${escapeHtml(r.decree_number || '-')}</td>
            <td>${statusBadge(r.status_text)}</td>
            <td>${r.marked_done_at ? escapeHtml(formatDateTime(r.marked_done_at)) : '<span class="dre-muted">-</span>'}</td>
        </tr>`).join('')}</tbody></table>`;
    }

    function exportUnified() {
        const data = getVisibleUnified();
        if (!data.length) return toast('لا توجد بيانات لتصديرها', 'error');
        if (!global.XLSX) return toast('مكتبة Excel غير متاحة', 'error');
        const rows = data.map(r => {
            const createdParts = splitDateTimeParts(r.created_at);
            const markedDoneParts = splitDateTimeParts(r.marked_done_at);
            return {
                'المصدر': r.source === 'REVENUE' ? 'وحدة الإيرادات' : 'طلبات القرارات',
                'رقم السجل': r.source_id,
                'تاريخ الإنشاء': createdParts.date,
                'وقت الإنشاء': createdParts.time,
                'اسم المريض': r.patient_name,
                'الرقم القومي': r.national_id,
                'رقم الملف': r.patient_file_number,
                'الخطة / القرار': r.plan_or_decree_name,
                'رقم القرار': r.decree_number || '',
                'نوع الورم': r.tumor_type ? (TUMOR_TYPE_EXPORT_LABELS.get(r.tumor_type) || r.tumor_type) : '',
                'مصدر الخطة': r.plan_source || '',
                'تم الإنشاء بواسطة': r.submitted_by || '',
                'الحالة': r.status_text,
                'تاريخ التحديد كمنتهي': markedDoneParts.date,
                'وقت التحديد كمنتهي': markedDoneParts.time,
                'ملاحظات': r.notes || '',
            };
        });
        const ws = global.XLSX.utils.json_to_sheet(rows);
        const wb = global.XLSX.utils.book_new();
        global.XLSX.utils.book_append_sheet(wb, ws, 'All Requests');
        global.XLSX.writeFile(wb, `decree_all_requests_${new Date().toISOString().slice(0, 10)}.xlsx`);
        toast('تم تصدير الجدول الموحد إلى Excel', 'success');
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
        makeSelectSearchable(section.querySelector('#dreUpdateStatus'));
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
            uniDataLoaded = false;
            if (activeCasesTab === 'unified') await loadUnifiedData();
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
        renderEditCancerTypeOptions(row);
        section.querySelector('#dreEditDiagnosisCode').value = row.diagnosis_code || '';
        section.querySelector('#dreEditNotes').value = row.notes || '';
        section.querySelector('#dreEditNeedsDocUpdate').value = row.needs_document_update ? NEEDS_DOC_UPDATE_YES : NEEDS_DOC_UPDATE_NO;
        makeSelectSearchable(section.querySelector('#dreEditNeedsDocUpdate'));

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

    // Edit form's cancer-type list: the SAME ordered list as the main box
    // (built from the plans table), preselected from the case itself. The
    // old free-text "custom tumor" box and the hardcoded TUMOR_TYPES list are
    // gone. The plan chosen in this form NEVER decides the cancer type.
    function renderEditCancerTypeOptions(row) {
        const section = getSection();
        const select = section?.querySelector('#dreEditTumorType');
        if (!select) return;
        const current = cancerGroupForCaseRow(row);
        select.innerHTML = '<option value="">اختر نوع السرطان</option>'
            + orderedCancerTypeKeys().map(k => `<option value="${escapeHtml(k)}">${escapeHtml(bucketLabelForKey(k))}</option>`).join('');
        select.value = current;
        makeSelectSearchable(select);
        const hint = section.querySelector('#dreEditCancerTypeHint');
        if (hint) {
            hint.classList.toggle('hidden', !!current);
            hint.textContent = current ? '' : `النوع المسجل حالياً على هذا الطلب («${row?.tumor_type_custom || row?.tumor_type || '—'}») ليس ضمن أنواع السرطان المعتمدة — اختر النوع الصحيح للمريض ثم احفظ.`;
        }
    }

    function filterEditPlansUI() {
        const section = getSection();
        const query = section?.querySelector('#dreEditPlanSearch')?.value?.trim() || '';
        const root = section?.querySelector('#dreEditPlanDropdown');
        if (!root) return;
        const results = catalog.filter(p => planMatches(p, query))
            .sort((a, b) => Number(!!a.review_required) - Number(!!b.review_required))
            .slice(0, 80);
        root.innerHTML = (results.length ? dropdownHintHtml() : '') + (results.length ? results.map(p => `
            <div class="dre-result" data-edit-plan-id="${Number(p.id)}">
                <div class="font-semibold text-slate-700">${escapeHtml(p.reception_display_name)}${p.review_required ? '<span class="dre-review-badge">تحتاج مراجعة</span>' : ''}</div>
                <div class="dre-muted">${escapeHtml(cycleCategoryLabel(p.cycle_category))}</div>
            </div>`).join('') : '<div class="p-3 text-sm text-slate-400">لا توجد نتيجة معتمدة.</div>');
        root.classList.remove('hidden');
        resetDropdownHighlight(root);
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
        const diagnosisCode = section.querySelector('#dreEditDiagnosisCode').value.trim() || null;
        const notes = section.querySelector('#dreEditNotes').value.trim() || null;
        const needsDocUpdate = section.querySelector('#dreEditNeedsDocUpdate').value === NEEDS_DOC_UPDATE_YES;
        if (!editingCasePlan) return toast('اختر الخطة العلاجية من نتائج البحث أولاً', 'error');
        // Cancer type = the patient's own, picked from the plans-table list.
        // It is NOT inferred from the plan chosen above (that was the old
        // behaviour and is why editing a case silently changed its cancer
        // type to wherever the plan happened to be filed).
        const cancerGroup = canonicalCancerGroup(section.querySelector('#dreEditTumorType').value);
        if (!cancerGroup) return toast('اختر نوع السرطان الفعلي للمريض من القائمة أولاً', 'error');
        if (editingCasePlan.diagnosis_required && !diagnosisCode) return toast('هذه الخطة تحتاج كود تشخيص', 'error');
        const { tumorType, customTumor: effectiveCustomTumor } = deriveTumorTypeFromCancerGroup(cancerGroup);

        const btn = section.querySelector('#dreSaveCaseEditBtn');
        btn.disabled = true;
        try {
            let rpcBody = {
                p_case_id: caseId,
                p_treatment_plan_id: Number(editingCasePlan.id),
                p_tumor_type: tumorType,
                p_tumor_type_custom: effectiveCustomTumor,
                p_diagnosis_code: diagnosisCode,
                p_notes: notes,
                p_needs_document_update: needsDocUpdate,
            };
            let response = await axios.post(`${SUPABASE_URL}/rest/v1/rpc/update_decree_request_case_details`, rpcBody, { headers: { ...getHeaders(), Prefer: 'return=representation' } });
            let result = Array.isArray(response.data) ? response.data[0] : response.data;
            if (result?.duplicate) {
                // FIX — same policy as submitCase()'s create-flow duplicate
                // handling below: this used to be an unconditional hard block
                // (toast + return, no way past it) even though the user is
                // deliberately re-pointing an EXISTING case at a new plan and
                // may well know it's not a real duplicate. Now it warns with
                // the specific conflicting case id and lets the user force it
                // through via p_force_duplicate, same as create does.
                const forceIt = global.confirm(
                    `يوجد طلب مفتوح آخر بنفس المريض ونفس الخطة الجديدة (رقم الحالة: ${result.case_id}).\n\n`
                    + `هل تريد حفظ هذا التعديل رغم ذلك؟`
                );
                if (!forceIt) return;
                rpcBody = { ...rpcBody, p_force_duplicate: true };
                response = await axios.post(`${SUPABASE_URL}/rest/v1/rpc/update_decree_request_case_details`, rpcBody, { headers: { ...getHeaders(), Prefer: 'return=representation' } });
                result = Array.isArray(response.data) ? response.data[0] : response.data;
                if (result?.duplicate) {
                    // The RPC still refused it even after p_force_duplicate —
                    // means the DB function doesn't accept/honor that param
                    // yet (see the SQL migration needed alongside this fix).
                    toast(`تعذر تجاوز التكرار — يبدو أن دالة update_decree_request_case_details لا تدعم p_force_duplicate بعد. رقم الحالة المتعارض: ${result.case_id}`, 'error');
                    return;
                }
            }
            closeCaseEdit();
            await loadCases();
            uniDataLoaded = false;
            if (activeCasesTab === 'unified') await loadUnifiedData();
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
                ...CANCER_TYPE_ERROR_MAP,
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
            uniDataLoaded = false;
            if (activeCasesTab === 'unified') await loadUnifiedData();
            toast('تم حذف الطلب', 'success');
        } catch (error) {
            toast(error.response?.data?.message || error.response?.data?.hint || error.message || 'تعذر حذف الطلب', 'error');
        }
    }

    // Error codes the create_decree_request_case_v2 RPC is expected to raise,
    // mapped to Arabic messages. Reused for every item in a batch submit.
    const CANCER_TYPE_ERROR_MAP = {
        CUSTOM_TUMOR_TYPE_NOT_ALLOWED: 'نوع الورم «المخصص» لم يعد مسموحاً — اختر نوع السرطان من القائمة (حدّث الصفحة بـ Ctrl+F5 إن كانت نسخة قديمة).',
        CANCER_TYPE_REQUIRED: 'نوع السرطان الفعلي للمريض إلزامي.',
        CANCER_TYPE_NOT_IN_TREATMENT_PLANS: 'نوع السرطان غير موجود ضمن أنواع السرطان في جدول الخطط — حدّث الصفحة (Ctrl+F5) ثم اختر من القائمة.',
    };
    const CREATE_ERROR_MAP = {
        ...CANCER_TYPE_ERROR_MAP,
        NOT_AUTHORIZED: 'ليس لديك صلاحية إنشاء طلبات القرارات.',
        PATIENT_NOT_FOUND: 'المريض غير موجود.',
        PLAN_NOT_FOUND: 'الخطة غير موجودة أو غير مفعلة.',
        DIAGNOSIS_CONFIRMATION_REQUIRED: 'يجب تأكيد كود التشخيص لهذه الخطة.',
        DIAGNOSIS_CODE_NOT_ALLOWED: 'كود التشخيص المختار لا ينتمي إلى هذه الخطة؛ اختر كوداً من القائمة.',
        CUSTOM_TUMOR_TYPE_REQUIRED: 'نوع الورم المخصص مطلوب.',
        CUSTOM_PLAN_NAME_REQUIRED: 'اسم الخطة المخصصة مطلوب.',
        CUSTOM_PLAN_REVIEW_REQUIRED: 'الخطة المخصصة تحتاج مراجعة قبل التقديم.',
    };

    // Builds one RPC-ready payload from whatever is currently filled in the
    // plan/tumor/diagnosis/notes part of the form (patient is deliberately
    // left out — it's filled in at submit time so a queued item always uses
    // whichever patient is selected when the batch is actually sent).
    // Returns { label, rpcBody } or null if the form isn't valid yet.
    // `silent: true` skips the on-screen error message — used when this is
    // just an optional extra item being folded into a bigger batch.
    function buildPayloadFromCurrentForm({ silent = false } = {}) {
        const section = getSection();
        const notes = section?.querySelector('#dreNotes')?.value.trim() || '';
        const diagnosisCode = section?.querySelector('#dreDiagnosisCode')?.value || null;
        const needsDocUpdate = (section?.querySelector('#dreNeedsDocUpdate')?.value || NEEDS_DOC_UPDATE_NO) === NEEDS_DOC_UPDATE_YES;
        if (!selectedPlan && !selectedCustomPlan) { if (!silent) showSubmitError('اختر خطة علاجية أولاً'); return null; }
        if (!selectedCancerTypeGroup) { if (!silent) showSubmitError('اختر نوع السرطان أولاً'); return null; }
        // Derived from "1. نوع السرطان *" ONLY — this is the patient's
        // actual diagnosis and it is the single source of truth for the
        // case's stored cancer type, always. It used to prefer the
        // SELECTED PLAN's own cancer_type_group instead whenever a
        // catalog plan was chosen — which sounds "more precise" but is
        // exactly backwards once you factor in the inverted/"لا أعرف نوع
        // السرطان" search and the cross-cancer-type modal: those exist
        // specifically so staff can find a plan that's filed under some
        // OTHER cancer type than the one the patient actually has (e.g. a
        // breast-cancer patient needing "Brain MRI With Contrast", which
        // only happens to be catalogued under Eye Tumors). Preferring the
        // plan's cancer_type_group meant every such case got silently
        // reported and exported under the WRONG cancer type. The plan
        // search/disambiguation above is for finding the right catalog
        // row (procedure code, MDT text, value) ONLY — it must never
        // decide what cancer type gets recorded. See also
        // syncCascadeToPlan(), which no longer touches
        // selectedCancerTypeGroup for the same reason.
        const cancerGroup = canonicalCancerGroup(selectedCancerTypeGroup);
        if (!cancerGroup) { if (!silent) showSubmitError('نوع السرطان المختار ليس ضمن أنواع السرطان المعتمدة — اختره من القائمة'); return null; }
        const { tumorType, customTumor } = deriveTumorTypeFromCancerGroup(cancerGroup);
        if (!tumorType || tumorType === 'OTHER_CUSTOM') { if (!silent) showSubmitError('اختر نوع السرطان أولاً'); return null; }
        if (selectedPlan?.diagnosis_required && !diagnosisCode) { if (!silent) showSubmitError('هذه الخطة تحتاج تأكيد كود التشخيص قبل الإرسال'); return null; }
        const label = selectedPlan ? selectedPlan.reception_display_name : (selectedCustomPlan?.name || 'خطة مخصصة');
        const rpcBody = selectedCustomPlan ? {
            p_patient_id: null,
            p_treatment_plan_id: null,
            p_tumor_type: tumorType,
            p_tumor_type_custom: customTumor,// always sent now, not just for OTHER_CUSTOM - see deriveTumorTypeFromCancerGroup() note
            p_diagnosis_code: diagnosisCode,
            p_notes: notes || null,
            p_website_request_id: null,
            p_custom_plan_name: selectedCustomPlan.name,
            p_custom_website_plan_name: selectedCustomPlan.websiteName,
            p_custom_website_protocol_code: selectedCustomPlan.websiteCode,
            p_custom_full_value: selectedCustomPlan.value,
            p_custom_cycle_category: selectedCustomPlan.cycle,
            p_needs_document_update: needsDocUpdate,
            p_submitted_by: currentUsername || null,
        } : {
            p_patient_id: null,
            p_treatment_plan_id: Number(selectedPlan.id),
            p_tumor_type: tumorType,
            p_tumor_type_custom: customTumor,// always sent now, not just for OTHER_CUSTOM - see deriveTumorTypeFromCancerGroup() note
            p_diagnosis_code: diagnosisCode,
            p_notes: notes || null,
            p_website_request_id: null,
            p_custom_plan_name: null,
            p_custom_website_plan_name: null,
            p_custom_website_protocol_code: null,
            p_custom_full_value: null,
            p_custom_cycle_category: null,
            p_needs_document_update: needsDocUpdate,
            p_submitted_by: currentUsername || null,
        };
        return { label, rpcBody };
    }

    // Resets only the plan/tumor/diagnosis/notes fields so the patient stays
    // selected — used after adding an item to the queue, so the next request
    // for the same patient can be filled in immediately without re-searching
    // the patient.
    // Resets only the plan/diagnosis/notes fields so the patient AND tumor
    // type stay selected — the tumor type is chosen once per visit and
    // applies to every treatment plan added to the queue afterwards; only
    // the plan itself (and its diagnosis code / notes, which are
    // plan-specific) need to be re-picked for each additional request.
    function resetPlanAndClinicalFieldsOnly() {
        const section = getSection();
        clearSelectedPlan({ keepCascade: true });
        if (!section) return;
        section.querySelector('#dreNotes').value = '';
        const needsDocUpdateSelect = section.querySelector('#dreNeedsDocUpdate');
        if (needsDocUpdateSelect) needsDocUpdateSelect.value = NEEDS_DOC_UPDATE_NO;
        section.querySelector('#dreDiagnosisCode')?.remove();
        // Tumor type is derived from the cascade selection (kept as-is by
        // clearSelectedPlan({keepCascade:true}) above), not a separate field
        // to reset here.
        section.querySelector('#dreSubmitMessage').classList.add('hidden');
    }

    function addCurrentFormToQueue() {
        if (!selectedPatient) return showSubmitError('اختر المريض أولاً قبل إضافة طلبات للقائمة');
        const payload = buildPayloadFromCurrentForm();
        if (!payload) return;
        queuedRequests.push(payload);
        renderQueueList();
        resetPlanAndClinicalFieldsOnly();
        toast('تمت إضافة الطلب للقائمة — يمكنك إضافة طلب آخر أو الضغط على "إنشاء الطلب"', 'success');
        getSection()?.querySelector('#drePlanSearch')?.focus();
    }

    // Auto-queues the currently selected treatment plan the moment its
    // selection is actually complete (patient + tumor type + plan, plus
    // diagnosis code / custom tumor name if that plan needs one) — so
    // picking a plan is enough by itself; there's no separate "add to
    // queue" button to press. Called after every action that could
    // complete a selection: choosing a catalog plan, saving/reusing a
    // custom plan, and changing tumor type / custom tumor / diagnosis code
    // for a plan that was picked before those were filled in.
    // Silently does nothing if the selection isn't complete yet (e.g. the
    // plan needs a diagnosis code and none is chosen yet) or if a plan was
    // already queued — buildPayloadFromCurrentForm's own validation is
    // reused here so "complete" means exactly what submission requires.
    function maybeAutoQueueCurrentSelection() {
        if (!selectedPlan && !selectedCustomPlan) return;
        if (!selectedPatient) return;
        const payload = buildPayloadFromCurrentForm({ silent: true });
        if (!payload) return;
        queuedRequests.push(payload);
        renderQueueList();
        resetPlanAndClinicalFieldsOnly();
        toast(`تمت إضافة "${payload.label}" تلقائياً للقائمة — اختر العلاج التالي، أو اضغط "إنشاء الطلب" للإنهاء`, 'success');
        getSection()?.querySelector('#drePlanSearch')?.focus();
    }

    function removeQueuedRequest(index) {
        if (index < 0 || index >= queuedRequests.length) return;
        queuedRequests.splice(index, 1);
        renderQueueList();
    }

    function renderQueueList() {
        const section = getSection();
        const root = section?.querySelector('#dreQueueList');
        updateSubmitButtonLabel();
        if (!root) return;
        if (!queuedRequests.length) {
            root.innerHTML = '<div class="dre-muted">لا توجد طلبات مضافة للقائمة بعد. اختياري — يمكنك الضغط على "إنشاء الطلب" بالأسفل لإرسال طلب واحد فقط دون استخدام هذه القائمة.</div>';
            return;
        }
        root.innerHTML = queuedRequests.map((q, i) => `
            <div class="flex items-center justify-between gap-3 p-3 rounded-lg bg-indigo-50 border border-indigo-200">
                <div>
                    <div class="font-semibold text-indigo-900">${i + 1}. ${escapeHtml(q.label)}</div>
                    <div class="dre-muted">${escapeHtml(collapseWs(q.rpcBody.p_tumor_type_custom) || TUMOR_TYPE_LABELS.get(q.rpcBody.p_tumor_type) || '-')}${q.rpcBody.p_diagnosis_code ? ' · كود التشخيص: ' + escapeHtml(q.rpcBody.p_diagnosis_code) : ''}${q.rpcBody.p_needs_document_update ? ' · <span class="text-amber-700 font-semibold">يوجد مستندات تحتاج تحديث/إضافة</span>' : ''}</div>
                </div>
                <button type="button" data-action="remove-queue-item" data-queue-index="${i}" class="text-slate-500 hover:text-rose-600" title="إزالة من القائمة"><i class="ri-close-line text-xl"></i></button>
            </div>`).join('');
    }

    function updateSubmitButtonLabel() {
        if (submitting) return;
        const section = getSection();
        const btn = section?.querySelector('#dreSubmitBtn');
        const hint = section?.querySelector('#dreSubmitHint');
        if (!btn) return;
        const n = queuedRequests.length;
        btn.innerHTML = n
            ? `<i class="ri-send-plane-line"></i> إنشاء الطلبات (${n} بالقائمة + طلب النموذج الحالي إن اكتمل)`
            : '<i class="ri-send-plane-line"></i> إنشاء الطلب';
        hint?.classList.toggle('hidden', !n);
    }

    // Duplicate-request warning (submit-time). Reads ONLY from data the
    // nightly decree_status_and_letters_sync.py run already wrote to
    // decree_request_attempts/decree_request_cases via check_decree_duplicate_risk()
    // — no live SMC call, so this stays fast enough to run synchronously
    // before every submission. See decree_duplicate_check_and_view_fix.sql.
    const DUPLICATE_MATCH_LABELS = {
        pending: 'طلب قيد المراجعة',
        final: 'طلب صدر له قرار',
        unsubmitted: 'طلب لم يُرسل للموقع بعد',
    };

    // Only past entries made within this many days of "now" are considered
    // at all (for either the hard block or the soft warning below). Older
    // entries are ignored completely, as if they didn't exist.
    const DUPLICATE_LOOKBACK_DAYS = 30;

    // This front-end check is informational only — it NEVER denies a
    // submission on its own, no matter what the match is (a successfully
    // accepted prior request, ADMIN_LETTER/"خطاب إداري" = already refused so
    // a new follow-up attempt is expected and normal, PENDING, SUBMITTED,
    // RESUBMISSION, FINAL_DECLINED, or a match with no resolved current
    // status). Every case just goes into the same dismissable "here's the
    // history for this patient, continue anyway?" warning below; the user
    // clicks OK and the new entry gets created regardless.
    //
    // isFinalApprovedMatch() is kept only to word the warning more strongly
    // when a prior request already has a final approval on file (a case
    // where a second request is almost certainly unnecessary) — it no
    // longer gates whether submission is allowed.
    //
    // Confirmed against check_decree_duplicate_risk()'s SQL: for a final
    // match (match_type: 'final'), status_bucket is a.smc_status_normalized
    // and is literally 'Approved' for an accepted decree, or 'Admin_Letter'
    // for a refusal — so we match on that exact value, with the raw Arabic
    // text as a defensive fallback only.
    function isFinalApprovedMatch(m) {
        const bucket = String(m?.status_bucket || '');
        const raw = String(m?.status_raw || '');
        return bucket === 'Approved'
            || raw.includes('مقبول نهائي')
            || raw.includes('قرار نهائ');
    }

    function isWithinLookbackWindow(dateStr) {
        if (!dateStr) return false;
        const d = new Date(dateStr);
        if (isNaN(d.getTime())) return false;
        const cutoff = Date.now() - DUPLICATE_LOOKBACK_DAYS * 24 * 60 * 60 * 1000;
        return d.getTime() >= cutoff;
    }

    async function checkDuplicateDecreeRisk(patientId) {
        try {
            const response = await axios.post(
                `${SUPABASE_URL}/rest/v1/rpc/check_decree_duplicate_risk`,
                { p_patient_id: Number(patientId) },
                { headers: getHeaders() }
            );
            const all = Array.isArray(response.data) ? response.data : [];
            // Entries older than the lookback window are treated as if they
            // don't exist at all — for both the hard block and the warning.
            return all.filter(m => isWithinLookbackWindow(m.reference_date));
        } catch (error) {
            // Never let a failed duplicate-check block a real submission —
            // log it and let the user proceed with no warning shown.
            console.error('checkDuplicateDecreeRisk failed', error);
            return [];
        }
    }

    // Admin-letter warning (top-up module). Informational ONLY - never blocks. Letters older than DUPLICATE_LOOKBACK_DAYS
    // (30 days) are ignored completely. Fails silent: a failed lookup shows nothing.
    async function checkRecentAdminLetters(patientId) {
        try {
            const cutoff = new Date(Date.now() - DUPLICATE_LOOKBACK_DAYS * 24 * 60 * 60 * 1000).toISOString();
            const res = await axios.get(
                `${SUPABASE_URL}/rest/v1/decree_topup_candidates?select=id,kind,request_number,detected_at,status`
                + `&patient_id=eq.${Number(patientId)}&status=not.in.(SUBMITTED,DISMISSED,RESOLVED)&detected_at=gte.${encodeURIComponent(cutoff)}&order=detected_at.desc&limit=10`,
                { headers: getHeaders() });
            return Array.isArray(res.data) ? res.data : [];
        } catch (error) {
            console.warn('checkRecentAdminLetters failed', error);
            return [];
        }
    }

    function buildAdminLetterWarning(letters) {
        const lines = letters.map(l => `• خطاب إداري${l.request_number ? ` (طلب #${l.request_number})` : ''} — بتاريخ ${formatDDMMYYYY(l.detected_at)}`).join('\n');
        return `⚠️ تنبيه: استلم هذا المريض خلال آخر ${DUPLICATE_LOOKBACK_DAYS} يوماً خطاباً إدارياً لم يُغلق بعد:\n${lines}\n\nإن كان الخطاب جاهزاً للتجديد في «متابعة الخطابات الإدارية» فسيُربط هذا الطلب به تلقائياً بعد إنشائه، وإلا فعالج الخطاب هناك أولاً (قد يلزم إرفاق فواتير القرار السابق).`;
    }

    function formatDDMMYYYY(dateStr) {
        if (!dateStr) return 'تاريخ غير معروف';
        const d = new Date(dateStr);
        if (isNaN(d.getTime())) return 'تاريخ غير معروف';
        const dd = String(d.getDate()).padStart(2, '0');
        const mm = String(d.getMonth() + 1).padStart(2, '0');
        const yyyy = d.getFullYear();
        return `${dd}-${mm}-${yyyy}`;
    }

    function buildDuplicateWarningMessage(matches) {
        const lines = matches.map(m => {
            const label = DUPLICATE_MATCH_LABELS[m.match_type] || m.match_type;
            const plan = m.treatment_plan || 'غير محدد';
            const status = m.status_raw || '—';
            return `• ${label} ( ${m.request_number || ''}) — خطة: ${plan} — الحالة: ${status} — بتاريخ ${formatDDMMYYYY(m.reference_date)}`;
        }).join('\n');
        const needsWebsiteCheck = matches.some(m => m.match_type === 'final' && m.status_bucket === 'Admin_Letter');
        // A prior FINAL_APPROVED match doesn't stop submission — it just
        // earns a stronger caution line, since a second request for an
        // already-approved case is almost always unnecessary (but the
        // person submitting may know something the history doesn't show,
        // e.g. a fresh recurrence), so it's still their call.
        const hasFinalApproved = matches.some(isFinalApprovedMatch);
        return (
            `⚠️ تنبيه: يوجد لهذا المريض ${matches.length} طلب سابق:\n${lines}\n\n` +
            (hasFinalApproved
                ? 'يوجد من بين هذه الطلبات طلب سابق صدر له قرار نهائي بالقبول — يُرجى التأكد أن هذا الطلب الجديد ليس تكراراً لنفس الحالة قبل المتابعة'
                : 'يرجى التأكد أن هذا الطلب ليس تكراراً لطلب سابق') +
            (needsWebsiteCheck ? '، ويُفضّل مراجعة موقع المجالس الطبية المتخصصة للاطلاع على آخر تحديث قبل إنشاء الطلب' : '') +
            `.\n\nهل تريد المتابعة وإنشاء الطلب رغم ذلك؟`
        );
    }

    async function recordDuplicateWarningAck(attemptId, matches) {
        if (!attemptId) return;
        try {
            await axios.post(
                `${SUPABASE_URL}/rest/v1/rpc/record_decree_duplicate_warning`,
                { p_attempt_id: Number(attemptId), p_details: { matches } },
                { headers: getHeaders() }
            );
        } catch (error) {
            // KPI-tracking only — never surfaced to the user, never retried.
            console.error('recordDuplicateWarningAck failed', error);
        }
    }


    // ─── auto-link to an administrative letter that is already READY in the top-up module ──────────────────────────
    // Used to be: create the request here, then go to «متابعة الخطابات الإداريه», press «إنشاء الطلب» (which created a SECOND request),
    // and only then send. Now, when the patient has an open letter for the SAME plan that the top-up module already shows as ready
    // to re-request, the request just created here is linked to it (same RPC decree-topup.js uses: topup_link_case) and can be sent
    // from «إرسال طلبات SMC» straight away. Letters that are NOT ready yet are never linked: they must still be worked in the top-up module.
    // Readiness = isReady()/isNoPrevious() of decree-topup.js (keep in step).
    const TOPUP_CONTINUOUS_PROTOCOLS = ['hormonal', 'zoladex', 'hormonal_zoladex', 'tamoxifen', 'aromasin', 'tamoxifen_zoladex'];
    function topupCandidateIsReady(c) {
        if (c.status === 'READY') return true;
        const kind = c.kind === 'PREV_REPORT' ? 'PREV_INCLUSIVE' : (c.kind || 'TOPUP');
        if (kind !== 'TOPUP' && kind !== 'PREV_INCLUSIVE') return false;       // ID_CARD becomes READY only through the DB (card corrected)
        const manual = ((c.manual_decree_numbers || []).length > 0) || ((c.manual_receipt_ids || []).length > 0);
        const noPrev = c.evidence_status === 'NO_PREVIOUS_DECREE' && c.lookup_status === 'DONE' && !manual
            && String(c.evidence_message || '').trim().startsWith('لا يوجد قرار سابق');
        if (noPrev) return kind !== 'PREV_INCLUSIVE';
        return (TOPUP_CONTINUOUS_PROTOCOLS.includes(String(c.protocol_key || '').toLowerCase()) || kind === 'PREV_INCLUSIVE') && c.evidence_status === 'READY';
    }
    // Returns the linked letter's request number (or '') — never throws: a failure here must not affect the created request.
    async function autoLinkReadyTopup(patientId, planId, caseId) {
        try {
            if (!patientId || !planId || !caseId) return null;
            const res = await axios.get(
                `${SUPABASE_URL}/rest/v1/decree_topup_overview?select=id,kind,status,request_number,resolved_by_case_id,evidence_status,evidence_message,lookup_status,protocol_key,manual_decree_numbers,manual_receipt_ids`
                + `&patient_id=eq.${Number(patientId)}&plan_id=eq.${Number(planId)}&topup_case_id=is.null&status=not.in.(SUBMITTED,RESOLVED,WAIT_FOR_EXPIRY,DISMISSED)&order=id.desc`,
                { headers: getHeaders() });
            const ready = (res.data || []).find(c => !c.resolved_by_case_id && topupCandidateIsReady(c));
            if (!ready) return null;
            await axios.post(`${SUPABASE_URL}/rest/v1/rpc/topup_link_case`, { p_id: Number(ready.id), p_case_id: Number(caseId) },
                { headers: { ...getHeaders(), 'Content-Type': 'application/json' } });
            return { id: ready.id, requestNumber: ready.request_number || '' };
        } catch (error) {
            console.warn('autoLinkReadyTopup failed', error);
            return null;
        }
    }

    async function submitCase() {
        if (submitting) return;
        const section = getSection();
        const message = section?.querySelector('#dreSubmitMessage');
        if (!selectedPatient) return showSubmitError('اختر المريض أولاً');

        // The current form is folded silently into the batch — if it's
        // empty/incomplete and there's already at least one queued item that
        // is fine (the queued items alone are still a valid batch); if it's
        // the ONLY thing being submitted, show the normal validation errors.
        const hasQueue = queuedRequests.length > 0;
        const currentPayload = buildPayloadFromCurrentForm({ silent: hasQueue });
        if (!currentPayload && !hasQueue) return;
        const batch = currentPayload ? [...queuedRequests, currentPayload] : [...queuedRequests];
        if (!batch.length) return showSubmitError('أضف طلباً واحداً على الأقل قبل الإنشاء');

        // Duplicate-request check — fast DB-only check (see
        // check_decree_duplicate_risk), synchronous with submission since
        // it never calls SMC live. Only past entries within
        // DUPLICATE_LOOKBACK_DAYS are considered at all (checkDuplicateDecreeRisk
        // already filters those out). This NEVER denies submission by
        // itself — admin-letter/"خطاب إداري" refusals expect a follow-up
        // request, and even a still-pending or already-approved prior
        // request is just shown to the user as context. The user reviews
        // the case history in the dialog and clicks OK to proceed, or
        // Cancel to go fix something first — either way it's their call.
        const duplicateMatches = await checkDuplicateDecreeRisk(selectedPatient.id);
        if (duplicateMatches.length) {
            const proceed = global.confirm(buildDuplicateWarningMessage(duplicateMatches));
            if (!proceed) return;
        }
        // Warning only (never a block): an open administrative letter received in the last 30 days.
        const recentLetters = await checkRecentAdminLetters(selectedPatient.id);
        if (recentLetters.length && !global.confirm(buildAdminLetterWarning(recentLetters) + '\n\nهل تريد المتابعة؟')) return;

        submitting = true;
        const button = section.querySelector('#dreSubmitBtn');
        button.disabled = true;
        if (message) message.classList.add('hidden');

        const outcomes = [];
        for (let i = 0; i < batch.length; i++) {
            const item = batch[i];
            button.innerHTML = batch.length > 1
                ? `<i class="ri-loader-4-line ri-spin"></i> جارٍ إنشاء الطلب ${i + 1} من ${batch.length}...`
                : '<i class="ri-loader-4-line ri-spin"></i> جارٍ الإنشاء...';
            try {
                let rpcBody = { ...item.rpcBody, p_patient_id: Number(selectedPatient.id) };
                let response = await axios.post(`${SUPABASE_URL}/rest/v1/rpc/create_decree_request_case_v2`, rpcBody, { headers: { ...getHeaders(), Prefer: 'return=representation' } });
                let result = Array.isArray(response.data) ? response.data[0] : response.data;
                if (result?.duplicate) {
                    // FIX — this used to be an unconditional hard block with no
                    // way past it, even after the user had already dismissed the
                    // front-end warning above (checkDuplicateDecreeRisk). This is
                    // create_decree_request_case_v2's OWN separate check (only
                    // fires on a prior FINAL_APPROVED case for this exact
                    // patient+plan+cycle within 30 days) — it used to silently
                    // overrule the user's "continue anyway" decision. Same policy
                    // as the front-end warning now applies here: warn with the
                    // specific case id, then let the user force it through via
                    // p_force_duplicate if they choose to.
                    const forceIt = global.confirm(
                        `يوجد طلب سابق صدر له قرار نهائي بالقبول لنفس المريض ونفس الخطة (رقم الحالة: ${result.case_id}) خلال آخر 30 يوماً.\n\n`
                        + `هل تريد إنشاء هذا الطلب كطلب جديد رغم ذلك؟`
                    );
                    if (forceIt) {
                        rpcBody = { ...rpcBody, p_force_duplicate: true };
                        response = await axios.post(`${SUPABASE_URL}/rest/v1/rpc/create_decree_request_case_v2`, rpcBody, { headers: { ...getHeaders(), Prefer: 'return=representation' } });
                        result = Array.isArray(response.data) ? response.data[0] : response.data;
                    }
                }
                if (result?.duplicate) {
                    outcomes.push({ item, ok: false, text: `مكرر — يوجد طلب مفتوح بالفعل لنفس المريض والخطة (رقم الحالة الحالي: ${result.case_id})` });
                } else {
                    const linked = await autoLinkReadyTopup(selectedPatient.id, rpcBody.p_treatment_plan_id, result?.case_id);
                    outcomes.push({ item, ok: true, text: `تم — رقم الحالة: ${result?.case_id || '-'}، رقم محاولة التقديم: ${result?.attempt_id || '-'}`
                        + (linked ? ` — رُبط تلقائياً بالخطاب الإداري الجاهز${linked.requestNumber ? ` (طلب #${linked.requestNumber})` : ''}؛ أرسله من «إرسال طلبات SMC» دون إعادة طلبه من وحدة الخطابات` : '') });
                    if (duplicateMatches.length && result?.attempt_id) {
                        await recordDuplicateWarningAck(result.attempt_id, duplicateMatches);
                    }
                }
            } catch (error) {
                const raw = error.response?.data?.message || error.response?.data?.hint || error.message || 'تعذر إنشاء الطلب';
                outcomes.push({ item, ok: false, text: CREATE_ERROR_MAP[raw] || raw });
            }
        }

        const successCount = outcomes.filter(o => o.ok).length;
        const summary = outcomes.map((o, i) => `${i + 1}. ${escapeHtmlPlain(o.item.label)}: ${o.text}`).join(' | ');
        if (successCount === outcomes.length) {
            showSubmitSuccess(outcomes.length > 1
                ? `تم إنشاء ${successCount} طلبات بنجاح كسطور منفصلة. ${summary}`
                : `تم إنشاء الطلب بنجاح. ${summary}`);
            queuedRequests = [];
            clearForm(false);
        } else {
            // Keep the failed items queued for a quick retry instead of
            // losing the work; successful ones are done and left out.
            queuedRequests = outcomes.filter(o => !o.ok).map(o => o.item);
            resetPlanAndClinicalFieldsOnly();
            renderQueueList();
            showSubmitError(successCount
                ? `تم إنشاء ${successCount} من ${outcomes.length} طلبات. الطلبات غير الناجحة أُعيدت إلى القائمة لإعادة المحاولة. التفاصيل: ${summary}`
                : `تعذر إنشاء الطلبات. التفاصيل: ${summary}`,
                successCount ? 'warning' : 'error');
        }
        // Refresh both the case list and the plan catalog — a submitted
        // custom plan may since have been reviewed/approved server-side
        // into a real catalog row, and this is what makes that show up in
        // the dropdown without the user having to hit "تحديث" by hand.
        await Promise.all([loadCases(), loadCatalog()]);
        // Invalidate the unified tab's cached data (it's lazily loaded) so
        // it re-fetches next time it's opened, instead of showing stale
        // rows after a new case was just created here.
        uniDataLoaded = false;
        if (activeCasesTab === 'unified') await loadUnifiedData();
        submitting = false;
        button.disabled = false;
        updateSubmitButtonLabel();
    }

    // showSubmitError/showSubmitSuccess set textContent (not innerHTML), so
    // the batch summary text doesn't need HTML-escaping for safety — but it
    // does get read back into that same summary string, so keep it plain.
    function escapeHtmlPlain(value) {
        return String(value ?? '');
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
        queuedRequests = [];
        if (!section) { renderQueueList(); return; }
        section.querySelector('#drePatientSearch').value = '';
        section.querySelector('#dreNewPatientNationalId').value = '';
        section.querySelector('#dreNewPatientName').value = '';
        section.querySelector('#dreNotes').value = '';
        const needsDocUpdateSelectClear = section.querySelector('#dreNeedsDocUpdate');
        if (needsDocUpdateSelectClear) { needsDocUpdateSelectClear.value = NEEDS_DOC_UPDATE_NO; makeSelectSearchable(needsDocUpdateSelectClear); }
        // The old free-text custom-plan-creation fields (#dreCustomPlanName /
        // #dreCustomWebsitePlanName / #dreCustomWebsiteCode / #dreCustomValue /
        // #dreCustomCycleCategory) no longer exist in the DOM — that panel was
        // replaced by the "search again -> pick closest -> note" flow (see
        // ALLOW_NEW_CUSTOM_PLANS above). This used to unconditionally call
        // .value = '' on those removed elements, which threw
        // "Cannot set properties of null" and broke the clear-form button
        // entirely. hideCustomPlanPanel() (below, via clearSelectedPlan())
        // already clears the replacement panel's own note/search fields, so
        // nothing else is needed here.
        section.querySelector('#dreDiagnosisCode')?.remove();
        section.querySelector('#dreSubmitMessage').classList.add('hidden');
        hideNewPatientPanel();
        renderQueueList();
        if (showMessage) toast('تم مسح نموذج طلب القرار والقائمة', 'info');
    }

    async function refreshAll() {
        try {
            await requireAllowedRole();
            await Promise.all([loadCatalog(), loadCases()]);
            if (activeCasesTab === 'duplicates') await loadDuplicatesData();
            if (activeCasesTab === 'unified') await loadUnifiedData();
            toast('تم تحديث قائمة الخطط وسجل الطلبات', 'success');
        } catch (error) {
            if (error.message !== 'غير مصرح باستخدام وحدة تسجيل طلبات القرارات') toast(error.message, 'error');
        }
    }

    // ─── Duplicates tab ───────────────────────────────────────────────
    // Cross-references the tracker module's source rows (revenue_entries,
    // filtered the same way decree-renewal-patient-tracker.js does) against
    // this module's own caseRows, matching on patient + treatment plan.
    // The tracker's decree_renewal_name is free text, so a small mapping
    // table (decree_tracker_plan_mapping) ties each distinct tracker plan
    // name to a real decree_treatment_plans row before matching runs.

    function switchCasesTab(tab) {
        activeCasesTab = ['duplicates', 'unified', 'deleted'].includes(tab) ? tab : 'requests';
        const section = getSection();
        if (!section) return;
        section.querySelector('#dreCasesTabRequests').classList.toggle('hidden', activeCasesTab !== 'requests');
        section.querySelector('#dreCasesTabUnified').classList.toggle('hidden', activeCasesTab !== 'unified');
        section.querySelector('#dreCasesTabDuplicates').classList.toggle('hidden', activeCasesTab !== 'duplicates');
        section.querySelector('#dreCasesTabDeleted').classList.toggle('hidden', activeCasesTab !== 'deleted');
        const activeCls = 'px-4 py-2 rounded-lg bg-indigo-600 text-white';
        const inactiveCls = 'px-4 py-2 rounded-lg bg-slate-100 text-slate-600 hover:bg-slate-200';
        section.querySelector('#dreTabRequestsBtn').className = activeCasesTab === 'requests' ? activeCls : inactiveCls;
        section.querySelector('#dreTabUnifiedBtn').className = activeCasesTab === 'unified' ? activeCls : inactiveCls;
        section.querySelector('#dreTabDuplicatesBtn').className = activeCasesTab === 'duplicates' ? activeCls : inactiveCls;
        section.querySelector('#dreTabDeletedBtn').className = activeCasesTab === 'deleted' ? activeCls : inactiveCls;
        if (activeCasesTab === 'duplicates') loadDuplicatesData();
        if (activeCasesTab === 'unified') loadUnifiedData();
        if (activeCasesTab === 'deleted') loadDeletedData();
    }

    // ─── Deleted-cases log (سجل المحذوفات) ─────────────────────────────
    // Reads decree_request_cases_deleted, the snapshot table
    // delete_decree_request_case() writes to before it deletes the real
    // row (see decree_request_cases_deleted_archive.sql / the RPC itself).
    // Purely a browse+restore view: this tab never writes to
    // decree_request_cases directly, restoring goes through the
    // restore_decree_request_case RPC so the same role check and the
    // archive's own restored_at bookkeeping stay server-side.
    const DELETED_TABLE = 'decree_request_cases_deleted';
    let deletedRows = [];

    async function loadDeletedData() {
        const root = getSection()?.querySelector('#dreDeletedResults');
        const countEl = getSection()?.querySelector('#dreDeletedResultCount');
        if (root) root.innerHTML = '<p class="dre-muted">جارٍ التحميل...</p>';
        try {
            const url = `${SUPABASE_URL}/rest/v1/${DELETED_TABLE}?select=*&order=deleted_at.desc&limit=500`;
            const res = await axios.get(url, { headers: getHeaders() });
            deletedRows = res.data || [];
            if (countEl) countEl.textContent = `عدد السجلات: ${deletedRows.length}`;
            renderDeletedRows();
        } catch (error) {
            const message = error.response?.data?.message || error.message || 'خطأ غير معروف';
            if (root) root.innerHTML = `<div style="padding:16px; border-radius:8px; background:#fef3c7; color:#92400e;">تعذر تحميل سجل المحذوفات. ${escapeHtml(message)}</div>`;
        }
    }

    function renderDeletedRows() {
        const root = getSection()?.querySelector('#dreDeletedResults');
        if (!root) return;
        if (!deletedRows.length) {
            root.innerHTML = '<p class="dre-muted">لا توجد طلبات محذوفة.</p>';
            return;
        }
        const rowsHtml = deletedRows.map(r => {
            const c = r.case_snapshot || {};
            const restored = !!r.restored_at;
            return `<tr class="${restored ? 'opacity-50' : ''}">
                <td>${Number(r.original_id)}</td>
                <td>${escapeHtml(c.tumor_type_custom || c.tumor_type || '')}</td>
                <td>${escapeHtml(c.case_status || '')}</td>
                <td>${formatDateTime(r.deleted_at)}</td>
                <td>${escapeHtml(r.deleted_by_name || '')} (${escapeHtml(r.deleted_by_role || '')})</td>
                <td>${escapeHtml(r.deletion_reason || '-')}</td>
                <td>${restored
                    ? `تمت الاستعادة (${formatDateTime(r.restored_at)})`
                    : `<button data-action="restore-deleted-case" data-archive-id="${Number(r.id)}" class="px-2 py-1 rounded-lg bg-emerald-100 text-emerald-800 hover:bg-emerald-200"><i class="ri-arrow-go-back-line"></i> استعادة</button>`}
                </td>
            </tr>`;
        }).join('');
        root.innerHTML = `<table class="dre-table w-full text-sm">
            <thead><tr>
                <th>رقم الطلب الأصلي</th>
                <th>نوع السرطان</th>
                <th>الحالة عند الحذف</th>
                <th>تاريخ الحذف</th>
                <th>حذف بواسطة</th>
                <th>سبب الحذف</th>
                <th>إجراء</th>
            </tr></thead>
            <tbody>${rowsHtml}</tbody>
        </table>`;
    }

    async function restoreDeletedCase(archiveId) {
        if (!archiveId) return;
        const confirmed = global.confirm('سيتم استعادة هذا الطلب المحذوف إلى قائمة الطلبات النشطة. هل أنت متأكد؟');
        if (!confirmed) return;
        try {
            await axios.post(`${SUPABASE_URL}/rest/v1/rpc/restore_decree_request_case`, {
                p_archive_id: Number(archiveId),
            }, { headers: getHeaders() });
            toast('تم استعادة الطلب', 'success');
            await loadDeletedData();
            // The restored case now belongs back in the main list/exports.
            await loadCases();
            uniDataLoaded = false;
        } catch (error) {
            toast(error.response?.data?.message || error.response?.data?.hint || error.message || 'تعذر استعادة الطلب', 'error');
        }
    }

    async function loadDuplicatesData() {
        const root = getSection()?.querySelector('#dreDuplicatesResults');
        try {
            const trackerSelect = 'id,revenue_date,decree_renewal_name,patient_id,department_id,sub_department_id,patients(id,name,national_id,patient_file_number)';
            const trackerBase = `${SUPABASE_URL}/rest/v1/${TRACKER_TABLE}?select=${trackerSelect}&needs_decree_renewal=eq.true`;
            const [trackerRes, mappingRes, overrideRes] = await Promise.all([
                // Task 4: decree_request_case_id=is.null excludes rows that
                // now create a REAL decree_request_cases row on save (see
                // syncRevenueDecreeRequestCase() in revenue.js) — those
                // already appear correctly in the main "طلبات القرارات" tab
                // and would otherwise be flagged here as a false-positive
                // duplicate of themselves. department_id/sub_department_id
                // are fetched so the client-side filter right below can drop
                // cross-tracking rows (department_id != sub_department_id) —
                // PostgREST can't compare two columns to each other in a
                // query filter, so this has to happen after the fetch.
                // Falls back to the same query without the case-link filter when
                // decree_revenue_link_migration.sql hasn't been run yet (400).
                axios.get(`${trackerBase}&decree_request_case_id=is.null&order=revenue_date.desc&limit=${DUP_LIMIT}`, { headers: getHeaders() })
                    .catch(e => {
                        if (e.response?.status !== 400) throw e;
                        return axios.get(`${trackerBase}&order=revenue_date.desc&limit=${DUP_LIMIT}`, { headers: getHeaders() });
                    }),
                axios.get(`${SUPABASE_URL}/rest/v1/${PLAN_MAPPING_TABLE}?select=*`, { headers: getHeaders() }),
                axios.get(`${SUPABASE_URL}/rest/v1/${DUP_OVERRIDE_TABLE}?select=*`, { headers: getHeaders() }),
            ]);
            dupTrackerRows = (trackerRes.data || []).filter(r => r.department_id === r.sub_department_id);
            dupMappings = mappingRes.data || [];
            dupOverrides = overrideRes.data || [];
            dupDataLoaded = true;
            renderMappingPanel();
            renderDuplicates();
        } catch (error) {
            if (root) root.innerHTML = `<div class="p-4 rounded-lg bg-amber-50 border border-amber-200 text-amber-800">لم يتم تحميل بيانات التكرارات. تأكد من تشغيل SQL الخاص بالربط. ${escapeHtml(error.message)}</div>`;
        }
    }

    // Matches a tracker row to caseRows by (mapped treatment plan) AND
    // (patient_id if present on both sides, else national_id text match).
    function computeDuplicatePairs() {
        const mappingByName = new Map(dupMappings.map(m => [m.tracker_treatment_name, m]));
        const overrideKey = (trackerRowId, caseId) => `${trackerRowId}:${caseId}`;
        const overriddenSet = new Set(dupOverrides.map(o => overrideKey(o.tracker_row_id, o.request_case_id)));
        const pairs = [];
        dupTrackerRows.forEach(tRow => {
            const mapping = mappingByName.get(tRow.decree_renewal_name);
            if (!mapping) return; // unmapped tracker plan names can't be matched yet
            const plan = catalog.find(p => Number(p.id) === Number(mapping.treatment_plan_id));
            if (!plan) return;
            const tNationalId = tRow.patients?.national_id;
            const tPatientId = tRow.patient_id ?? tRow.patients?.id;
            caseRows.forEach(cRow => {
                const patientMatches = (tPatientId != null && cRow.patient_id != null)
                    ? Number(tPatientId) === Number(cRow.patient_id)
                    : (tNationalId && cRow.national_id && String(tNationalId) === String(cRow.national_id));
                if (!patientMatches) return;
                const planMatches = cRow.plan_source !== 'CUSTOM' && cRow.reception_display_name === plan.reception_display_name;
                if (!planMatches) return;
                const key = overrideKey(Number(tRow.id), Number(cRow.case_id));
                pairs.push({ trackerRow: tRow, caseRow: cRow, plan, overridden: overriddenSet.has(key) });
            });
        });
        return pairs;
    }

    function renderMappingPanel() {
        const root = getSection()?.querySelector('#dreMappingPanel');
        if (!root) return;
        const mappedNames = new Set(dupMappings.map(m => m.tracker_treatment_name));
        const distinctNames = [...new Set(dupTrackerRows.map(r => r.decree_renewal_name).filter(Boolean))].sort();
        const unmapped = distinctNames.filter(n => !mappedNames.has(n));
        const planOptionsHtml = catalog.map(p => `<option value="${Number(p.id)}">${escapeHtml(p.reception_display_name)}</option>`).join('');
        root.innerHTML = `
            <div class="p-4 rounded-xl bg-slate-50 border border-slate-200">
                <h4 class="font-bold text-slate-700 mb-2">ربط أسماء خطط وحدة المتابعة بالخطط المعتمدة</h4>
                <p class="dre-muted mb-3">أسماء القرارات في وحدة المتابعة نص حر — اربط كل اسم بخطة من القائمة المعتمدة هنا مرة واحدة، ليتم استخدامه تلقائياً في حساب التكرارات.</p>
                ${unmapped.length ? `
                    <div class="space-y-2 mb-4">
                        ${unmapped.map(name => `
                            <div class="flex flex-wrap items-center gap-2 bg-white p-2 rounded-lg border">
                                <span class="text-sm font-semibold flex-1 min-w-[160px]">${escapeHtml(name)}</span>
                                <select class="dre-input w-auto" data-map-select="${escapeHtml(name)}"><option value="">اختر الخطة المعتمدة...</option>${planOptionsHtml}</select>
                                <button data-action="save-plan-mapping" data-map-name="${escapeHtml(name)}" class="px-3 py-1.5 rounded-lg text-sm bg-indigo-600 text-white hover:bg-indigo-700">حفظ</button>
                            </div>`).join('')}
                    </div>` : '<div class="text-sm text-emerald-700 mb-4"><i class="ri-check-line"></i> كل أسماء خطط وحدة المتابعة مرتبطة حالياً.</div>'}
                ${dupMappings.length ? `
                    <details>
                        <summary class="text-sm text-slate-600 cursor-pointer">الروابط الحالية (${dupMappings.length})</summary>
                        <div class="mt-2 space-y-1">
                            ${dupMappings.map(m => {
                                const plan = catalog.find(p => Number(p.id) === Number(m.treatment_plan_id));
                                return `<div class="flex items-center justify-between text-sm bg-white p-2 rounded-lg border">
                                    <span>${escapeHtml(m.tracker_treatment_name)} <i class="ri-arrow-left-line mx-1"></i> ${escapeHtml(plan?.reception_display_name || '؟')}</span>
                                    <button data-action="remove-plan-mapping" data-map-id="${Number(m.id)}" class="text-rose-600 hover:text-rose-800 text-xs">إزالة الربط</button>
                                </div>`;
                            }).join('')}
                        </div>
                    </details>` : ''}
            </div>`;
        root.querySelectorAll('select[data-map-select]').forEach(makeSelectSearchable);
    }

    async function saveMapping(name) {
        const select = getSection()?.querySelector(`[data-map-select="${CSS.escape(name)}"]`);
        const planId = Number(select?.value);
        if (!planId) { toast('اختر الخطة أولاً', 'error'); return; }
        try {
            await axios.post(`${SUPABASE_URL}/rest/v1/${PLAN_MAPPING_TABLE}`, {
                tracker_treatment_name: name,
                treatment_plan_id: planId,
            }, { headers: { ...getHeaders(), Prefer: 'resolution=merge-duplicates,return=representation' } });
            toast('تم حفظ الربط', 'success');
            await loadDuplicatesData();
        } catch (error) {
            toast(error.response?.data?.message || error.message, 'error');
        }
    }

    async function removeMapping(mapId) {
        try {
            await axios.delete(`${SUPABASE_URL}/rest/v1/${PLAN_MAPPING_TABLE}?id=eq.${encodeURIComponent(mapId)}`, { headers: getHeaders() });
            toast('تم إزالة الربط', 'success');
            await loadDuplicatesData();
        } catch (error) {
            toast(error.response?.data?.message || error.message, 'error');
        }
    }

    async function markNotDuplicate(trackerRowId, caseId) {
        try {
            await axios.post(`${SUPABASE_URL}/rest/v1/${DUP_OVERRIDE_TABLE}`, {
                tracker_row_id: trackerRowId,
                request_case_id: caseId,
                marked_by: currentUsername || null,
            }, { headers: { ...getHeaders(), Prefer: 'resolution=merge-duplicates,return=representation' } });
            toast('تم تأكيد أن هذا ليس تكراراً', 'success');
            await loadDuplicatesData();
        } catch (error) {
            toast(error.response?.data?.message || error.message, 'error');
        }
    }

    async function undoNotDuplicate(trackerRowId, caseId) {
        try {
            await axios.delete(`${SUPABASE_URL}/rest/v1/${DUP_OVERRIDE_TABLE}?tracker_row_id=eq.${encodeURIComponent(trackerRowId)}&request_case_id=eq.${encodeURIComponent(caseId)}`, { headers: getHeaders() });
            toast('تم التراجع — هذا الزوج مُعلَّم كتكرار محتمل مرة أخرى', 'success');
            await loadDuplicatesData();
        } catch (error) {
            toast(error.response?.data?.message || error.message, 'error');
        }
    }

    function downloadDuplicateCase(caseId) {
        const r = caseRows.find(x => Number(x.case_id) === Number(caseId));
        if (!r) { toast('لم يتم العثور على الطلب', 'error'); return; }
        if (!global.XLSX) { toast('مكتبة Excel غير متاحة', 'error'); return; }
        const createdParts = splitDateTimeParts(r.created_at);
        const ws = global.XLSX.utils.json_to_sheet([{
            'رقم الحالة الداخلي': r.case_id,
            'تاريخ الإنشاء': createdParts.date,
            'وقت الإنشاء': createdParts.time,
            'حالة الحالة': r.case_status,
            'اسم المريض': r.patient_name,
            'الرقم القومي': r.national_id,
            'رقم الملف': r.patient_file_number,
            'اسم الخطة المختصر': r.reception_display_name,
            'اسم الخطة الرسمي': r.website_submission_treatment_plan,
            'رقم طلب الموقع': r.website_request_id || '',
            'حالة محاولة التقديم': r.attempt_status || '',
            'حالة SMC الفعلية': r.smc_status_raw || '',
        }]);
        const wb = global.XLSX.utils.book_new();
        global.XLSX.utils.book_append_sheet(wb, ws, 'Request');
        global.XLSX.writeFile(wb, `decree_request_case_${r.case_id}.xlsx`);
    }

    function renderDuplicates() {
        const root = getSection()?.querySelector('#dreDuplicatesResults');
        if (!root) return;
        if (!dupDataLoaded) { root.innerHTML = '<div class="text-center text-slate-400 py-10">جارٍ التحميل...</div>'; return; }
        const allPairs = computeDuplicatePairs();
        const pairs = dupShowConfirmed ? allPairs : allPairs.filter(p => !p.overridden);
        if (!pairs.length) {
            root.innerHTML = `<div class="text-center text-slate-400 py-10">${allPairs.length ? 'لا توجد تكرارات محتملة غير مؤكدة حالياً' : 'لا توجد تكرارات محتملة في البيانات الحالية'}</div>`;
            return;
        }
        root.innerHTML = `<table class="dre-table w-full text-sm"><thead><tr>
            <th>المريض</th><th>الرقم القومي</th><th>الخطة</th><th>تاريخ وحدة المتابعة</th><th>تاريخ طلب القرار</th><th>حالة الطلب</th><th>الحالة</th><th>إجراءات</th>
        </tr></thead><tbody>${pairs.map(p => `<tr class="${p.overridden ? 'opacity-60' : ''}">
            <td><strong>${escapeHtml(p.caseRow.patient_name || p.trackerRow.patients?.name || '-')}</strong></td>
            <td class="font-mono">${escapeHtml(p.caseRow.national_id || p.trackerRow.patients?.national_id || '-')}</td>
            <td>${escapeHtml(p.plan.reception_display_name)}</td>
            <td>${escapeHtml(formatDateTime(p.trackerRow.revenue_date))}</td>
            <td>${escapeHtml(formatDateTime(p.caseRow.created_at))}</td>
            <td>${statusBadge(p.caseRow.case_status)}</td>
            <td>${p.overridden ? '<span class="dre-status dre-status-closed">مؤكد أنه ليس تكراراً</span>' : '<span class="dre-status dre-status-open">تكرار محتمل</span>'}</td>
            <td>
                <div class="flex flex-wrap gap-1">
                    ${p.overridden
                        ? `<button data-action="undo-not-duplicate" data-tracker-row-id="${Number(p.trackerRow.id)}" data-case-id="${Number(p.caseRow.case_id)}" class="px-2 py-1 rounded-lg bg-amber-100 text-amber-800 hover:bg-amber-200">تراجع</button>`
                        : `<button data-action="mark-not-duplicate" data-tracker-row-id="${Number(p.trackerRow.id)}" data-case-id="${Number(p.caseRow.case_id)}" class="px-2 py-1 rounded-lg bg-slate-100 text-slate-700 hover:bg-slate-200">ليس تكراراً</button>`}
                    <button data-action="download-duplicate-case" data-case-id="${Number(p.caseRow.case_id)}" class="px-2 py-1 rounded-lg bg-emerald-100 text-emerald-800 hover:bg-emerald-200"><i class="ri-download-2-line"></i> تحميل</button>
                </div>
            </td>
        </tr>`).join('')}</tbody></table>`;
    }

    // Resolve every case to the canonical catalog row used for export.
    //
    // A custom plan that was mapped by the admin is copied into the official
    // catalog with the custom reception name but with the genuine matched
    // plan's protocol/MDT/website/cancer-type fields. Historical case rows
    // created before that mapping can still contain null custom-plan fields,
    // so protocol-code-only lookup is insufficient. Resolve by protocol first,
    // then by normalized reception name (the mapping RPC preserves that name).
    // The patient's ACTUAL cancer type for this case, independent of
    // wherever the matched plan happens to be filed in the catalog. Used
    // by exportCases() and exportSubmissionOnly() below instead of each
    // reading plan.cancer_type_group directly — see the note on
    // buildPayloadFromCurrentForm()'s tumorType derivation and
    // syncCascadeToPlan() for why the plan's own cancer_type_group is the
    // WRONG source once the inverted "لا أعرف نوع السرطان" search or the
    // cross-cancer-type modal is involved. Returns raw Arabic text
    // matching CANCER_TYPE_GROUP_TO_SUBMISSION_LABEL's keys, or null.
    function caseCancerTypeGroupAr(r, plan) {
        // r.tumor_type_custom is populated for every case created after
        // this fix, for ANY cancer type — not just OTHER_CUSTOM — see
        // deriveTumorTypeFromCancerGroup(). It's the verbatim text the
        // user picked in "1. نوع السرطان *", so it's authoritative
        // whenever present.
        const stored = (r.tumor_type_custom || '').trim();
        if (stored) return stored;
        // Legacy fallback for cases created BEFORE this fix, where
        // tumor_type_custom was only saved for OTHER_CUSTOM — the real
        // patient cancer type was never preserved for those older rows,
        // so this falls back to the old (imprecise) behavior. If that row
        // was created via the inverted/cross-cancer-type search, this can
        // still be wrong; there is no way to recover the true value after
        // the fact for rows this old.
        return plan?.cancer_type_group || null;
    }

    function catalogPlanForCase(r) {
        const protocol = r.website_protocol_code || r.website_protocol || null;
        if (protocol) {
            const byProtocol = catalog.find(p => String(p.website_protocol_code) === String(protocol));
            if (byProtocol) return byProtocol;
        }
        const caseName = normalizePlanName(r.reception_display_name || r.custom_plan_name || '');
        if (!caseName) return null;
        const sameName = catalog.filter(p => normalizePlanName(p.reception_display_name) === caseName);
        if (!sameName.length) return null;
        // Prefer the row that has complete official submission data. This
        // avoids selecting an incomplete legacy/custom row if both versions
        // are still present in the loaded catalog.
        return sameName.sort((a, b) => {
            const score = p => Number(Boolean(p.website_protocol_code))
                + Number(Boolean(p.website_submission_treatment_plan))
                + Number(Boolean(p.mdt_treatment_plan_text))
                + Number(Boolean(p.cancer_type_group));
            return score(b) - score(a);
        })[0];
    }

    // The "illustrated" export — full detail, for exploring a case, NOT
    // for feeding the submission script (that's exportSubmissionOnly()
    // below). Rewritten to fix two related bugs:
    //
    // 1. "Real cancer types mislabeled as custom": this used to decide
    //    custom-vs-official from the case's OWN stored r.tumor_type /
    //    r.tumor_type_custom fields, set once at submission time. Once an
    //    admin later maps/promotes a plan into the official catalog (see
    //    mapCustomPlanToExisting()), those stored fields go stale — the
    //    row is now genuinely official but still carried its old
    //    OTHER_CUSTOM tag. "Custom" is now decided fresh, every export,
    //    from whether catalogPlanForCase() actually resolves a plan AND
    //    that plan's own plan_source is official — the live truth, not a
    //    snapshot from submission time.
    // 2. "Same value lands in a different column depending on the row":
    //    the free-text cancer type and the resolved cancer type used to
    //    live in two separate columns that both got populated depending
    //    on an unrelated fuzzy-match outcome (see the old
    //    deriveTumorTypeFromCancerGroup() before its fix above). Now
    //    exactly ONE of 'نوع السرطان' / 'نوع سرطان غير معتمد (نص حر)' is
    //    ever filled per row, driven by the single isUnresolvedCustom
    //    flag below — never both, never neither.
    //
    // Also now includes, in English, every value exportSubmissionOnly()
    // computes for the actual submission (national ID, English cancer
    // type label, submission category value, MDT text) plus a
    // 'صالح للتصدير للتقديم؟' flag mirroring that export's own skip
    // rules, so this sheet can be used to fully audit/investigate a case
    // without needing the lean submission file at all.
    function exportCases() {
        const data = getVisibleCases();
        if (!data.length) return toast('لا توجد بيانات لتصديرها', 'error');
        if (!global.XLSX) return toast('مكتبة Excel غير متاحة', 'error');
        const rows = data.map(r => {
            const createdParts = splitDateTimeParts(r.created_at);
            const markedDoneParts = splitDateTimeParts(r.marked_done_at);
            const plan = catalogPlanForCase(r);
            const isUnresolvedCustom = !plan || (r.plan_source && r.plan_source !== 'OFFICIAL');
            const cancerTypeGroupAr = caseCancerTypeGroupAr(r, plan) || '';
            const cancerTypeEn = cancerTypeGroupAr ? submissionCancerTypeLabel(cancerTypeGroupAr) : null;
            return {
                'رقم الحالة الداخلي': r.case_id,
                'تاريخ الإنشاء': createdParts.date,
                'وقت الإنشاء': createdParts.time,
                'حالة الحالة': r.case_status,
                'اسم المريض': r.patient_name,
                'الرقم القومي': r.national_id,
                'رقم الملف': r.patient_file_number,
                'تم الإنشاء بواسطة': r.submitted_by || '',
                'المصدر': (r.source_module || 'decree_request_entry') === 'revenue' ? 'وحدة الإيرادات' : 'طلبات القرارات (مباشر)',
                'كود التشخيص': r.diagnosis_code || '',
                'هل يوجد للمريض مستندات تحتاج الي تحديث او اضافه لملفه الطبي': r.needs_document_update ? 'YES' : 'NO',
                'نوع الدورة': plan?.cycle_category || r.cycle_category || '',
                'مصدر الخطة': isUnresolvedCustom ? 'مخصصة — تحتاج مراجعة' : 'رسمية (OFFICIAL)',
                // Exactly one of these two is ever populated per row — see
                // the isUnresolvedCustom note above.
                'نوع السرطان': !isUnresolvedCustom ? cancerTypeGroupAr : '',
                'نوع السرطان (English — كما يستخدمه سكربت التقديم)': !isUnresolvedCustom ? (cancerTypeEn || '') : '',
                'نوع سرطان غير معتمد (نص حر)': isUnresolvedCustom ? (r.tumor_type_custom || cancerTypeGroupAr || r.reception_display_name || '') : '',
                'فئة الخطة': plan ? categoryLabel(plan.default_request_category) : '',
                'فئة التقديم (كما يتوقعها السكربت — Surgery/Scan/فارغ)': plan ? submissionCategoryValue(plan.default_request_category) : '',
                'اسم الخطة المختصر': plan?.reception_display_name || r.reception_display_name || '',
                'الاسم الطبي للخطة': plan?.medical_report_treatment_plan_text || r.medical_report_treatment_plan_text || '',
                'اسم الخطة الرسمي': plan?.website_submission_treatment_plan || r.website_submission_treatment_plan || '',
                'نص خطة MDT (يستخدمه سكربت التقديم)': plan?.mdt_treatment_plan_text || '',
                'كود بروتوكول الموقع': plan?.website_protocol_code || r.website_protocol_code || '',
                'القيمة الحالية': plan?.full_value ?? r.current_full_value ?? '',
                // Mirrors exportSubmissionOnly()'s own skip conditions, so a
                // row that would be silently dropped from the submission
                // file is visible here with the reason.
                'صالح للتصدير لملف التقديم؟': !isUnresolvedCustom && r.national_id && cancerTypeEn
                    ? 'YES'
                    : `NO — ${isUnresolvedCustom ? 'خطة غير معتمدة بعد' : (!r.national_id ? 'بدون رقم قومي' : 'نوع السرطان غير مطابق لقائمة السكربت')}`,

                'رقم محاولة التقديم': r.attempt_id,
                'رقم طلب الموقع': r.website_request_id || '',
                'حالة محاولة التقديم': r.attempt_status || '',
                'حالة SMC الفعلية': r.smc_status_raw || '',
                'نص الرد': r.response_text || '',
                'ملاحظات': r.notes || '',
                'تاريخ التحديد كمنتهي': markedDoneParts.date,
                'وقت التحديد كمنتهي': markedDoneParts.time,
            };
        });
        const ws = global.XLSX.utils.json_to_sheet(rows);
        const wb = global.XLSX.utils.book_new();
        global.XLSX.utils.book_append_sheet(wb, ws, 'Decree Requests');
        global.XLSX.writeFile(wb, `decree_requests_${new Date().toISOString().slice(0, 10)}.xlsx`);
        toast('تم تصدير طلبات القرارات إلى Excel', 'success');
    }

    // The lean, submission-only export: exactly the 5 columns the MDT
    // submission script (Unified_Decree_Submission_Pipeline_1.py) expects,
    // in ITS column order/meaning — NOT the app's own Arabic display
    // labels:
    //   Col A: patient national ID (SSN) — NOT the internal DB id
    //          (r.patient_id / "itis id"). The script uses this value as
    //          CITIZENSSN/PatientSSN and to derive the birthdate, so it
    //          must be the real national ID.
    //   Col B: treatment-plan / decree description text (unchanged).
    //   Col C: tumor type — must be the exact English label the Python
    //          script's TUMOR_TYPE_ALIASES/_EXTRA_ALIASES resolve
    //          case-insensitively (see CANCER_TYPE_GROUP_TO_SUBMISSION_LABEL
    //          above), NOT the raw Arabic cancer_type_group text — the
    //          live Arabic wording (e.g. suffixes like "(شامل المبادرة)")
    //          usually doesn't match the script's registered arabic_name
    //          strings exactly, since alias matching there is exact-string,
    //          not fuzzy.
    //   Col D: request category — blank for an ordinary request
    //          (medication, and anything the script has no dedicated
    //          category for), "Surgery", or "Scan" (see
    //          REQUEST_CATEGORY_TO_SUBMISSION_VALUE above).
    //   Col E: MDT treatment-plan text (unchanged).
    // Custom (unreviewed) plans are skipped since they have no catalog
    // entry to join against yet. Rows whose cancer_type_group has no
    // registered English-label mapping are ALSO skipped (rather than
    // exported with wrong/blank data) since the Python script would just
    // fail them anyway with "Unrecognized tumor type" — better to catch
    // it here with a clear count than let it silently fail per-row on
    // submission. Rows missing a national ID are skipped for the same
    // reason (the script can't SSN-lookup a blank/undefined value).
    //
    // IMPORTANT: the Python script's load_queue() assumes NO header row
    // ("row 1 = first patient") — every row it reads is fed straight into
    // the submission flow, so a header row would itself be processed as a
    // (garbage) patient row. This export therefore writes ONLY data rows,
    // no header, to match that contract exactly.
    function exportSubmissionOnly() {
        const data = getVisibleCases();
        if (!data.length) return toast('لا توجد بيانات لتصديرها', 'error');
        if (!global.XLSX) return toast('مكتبة Excel غير متاحة', 'error');
        const skippedNoPlan = [];
        const skippedNoNationalId = [];
        const skippedNoCancerTypeMapping = [];
        // Rows whose plan has no real MDT text get skipped rather than
        // exported with a blank Col E — an empty MDT cell is exactly what
        // was letting the submission script fall back to the plan's
        // "اسم الخطة الرسمي" (website name) as if it were the MDT text.
        // Skipping here forces the plan to be completed in the catalog
        // before its cases can ever be submitted with the wrong text.
        const skippedNoMdtText = [];
        const rows = [];
        data.forEach(r => {
            const plan = catalogPlanForCase(r);
            if (!plan) { skippedNoPlan.push(r.patient_name || r.case_id); return; }
            if (!r.national_id) { skippedNoNationalId.push(r.patient_name || r.case_id); return; }
            if (!plan.mdt_treatment_plan_text || !plan.mdt_treatment_plan_text.trim()) {
                skippedNoMdtText.push(`${r.patient_name || r.case_id} (خطة: ${plan.reception_display_name || '—'})`);
                return;
            }
            const cancerTypeGroupAr = caseCancerTypeGroupAr(r, plan);
            const cancerTypeLabel = cancerTypeGroupAr ? submissionCancerTypeLabel(cancerTypeGroupAr) : null;
            if (!cancerTypeLabel) { skippedNoCancerTypeMapping.push(`${r.patient_name || r.case_id} (${cancerTypeGroupAr || '—'})`); return; }
            rows.push([
                r.national_id,
                plan.medical_report_treatment_plan_text || plan.reception_display_name,
                cancerTypeLabel,
                submissionCategoryValue(plan.default_request_category),
                plan.mdt_treatment_plan_text,
            ]);
        });
        if (!rows.length) return toast('لا توجد طلبات صالحة للتصدير ضمن الفلتر الحالي', 'error');
        // aoa_to_sheet (array-of-arrays), NOT json_to_sheet — json_to_sheet
        // always writes a header row of the object keys, which the Python
        // script must never see (see note above).
        const ws = global.XLSX.utils.aoa_to_sheet(rows);
        const wb = global.XLSX.utils.book_new();
        global.XLSX.utils.book_append_sheet(wb, ws, 'Submission');
        global.XLSX.writeFile(wb, `decree_submission_only_${new Date().toISOString().slice(0, 10)}.xlsx`);
        const skippedTotal = skippedNoPlan.length + skippedNoNationalId.length + skippedNoCancerTypeMapping.length + skippedNoMdtText.length;
        if (skippedNoCancerTypeMapping.length) {
            console.warn('[DRE] Skipped — no English submission label mapped for these cancer types:', skippedNoCancerTypeMapping);
        }
        if (skippedNoMdtText.length) {
            console.warn('[DRE] Skipped — plan has no MDT text (Col E would have been blank/wrong):', skippedNoMdtText);
        }
        toast(
            skippedTotal
                ? `تم التصدير (بدون صف عناوين) — تم تخطي ${skippedTotal} طلب `
                    + `(${skippedNoPlan.length} خطط مخصصة، ${skippedNoNationalId.length} بدون رقم قومي، `
                    + `${skippedNoMdtText.length} بدون نص خطة MDT، `
                    + `${skippedNoCancerTypeMapping.length} نوع سرطان غير مطابق — راجع الـ console)`
                : 'تم تصدير ملف التقديم (بدون صف عناوين، كما يتوقع سكربت التقديم)',
            skippedTotal ? 'info' : 'success'
        );
    }

    const originalHandleClick = handleClick;
    handleClick = function (event) {
        const action = event.target.closest('[data-action]')?.dataset.action;
        if (action === 'clear-patient') { clearSelectedPatient(); return; }
        if (action === 'clear-plan') { clearSelectedPlan(); return; }
        if (action === 'show-custom-plan') { showCustomPlanPanel(); return; }
        if (action === 'cancel-custom-plan') { hideCustomPlanPanel(); return; }
        if (action === 'confirm-closest-plan') { confirmClosestPlanWithNote(); return; }
        if (action === 'promote-custom-plan') {
            const btn = event.target.closest('[data-custom-plan-id]');
            promoteCustomPlan(Number(btn?.dataset.customPlanId), btn?.dataset.customPlanName || '');
            return;
        }
        if (action === 'map-custom-plan') {
            const btn = event.target.closest('[data-custom-plan-id]');
            const id = Number(btn?.dataset.customPlanId);
            const draft = getMappingDraft(id);
            mapCustomPlanToExisting(id, Number(draft.matchedPlanId), btn?.dataset.customPlanName || '');
            return;
        }
        if (action === 'edit-case') { openCaseUpdate(Number(event.target.closest('[data-attempt-id]')?.dataset.attemptId)); return; }
        if (action === 'toggle-admin-letter-text') {
            const btn = event.target.closest('[data-target]');
            const target = document.getElementById(btn?.dataset.target || '');
            if (target) {
                const showing = target.style.display !== 'none';
                target.style.display = showing ? 'none' : 'block';
                btn.textContent = showing ? 'عرض نص الخطاب' : 'إخفاء نص الخطاب';
            }
            return;
        }
        if (action === 'cancel-case-update') { closeCaseUpdate(); return; }
        if (action === 'edit-case-details') { openCaseEdit(Number(event.target.closest('[data-case-id]')?.dataset.caseId)); return; }
        if (action === 'cancel-case-edit') { closeCaseEdit(); return; }
        if (action === 'delete-case') {
            const btn = event.target.closest('[data-case-id]');
            deleteCase(Number(btn?.dataset.caseId), btn?.dataset.caseLabel || '');
            return;
        }
        if (action === 'restore-deleted-case') {
            const btn = event.target.closest('[data-archive-id]');
            restoreDeletedCase(Number(btn?.dataset.archiveId));
            return;
        }
        if (action === 'remove-queue-item') {
            removeQueuedRequest(Number(event.target.closest('[data-queue-index]')?.dataset.queueIndex));
            return;
        }
        if (action === 'switch-cases-tab') { switchCasesTab(event.target.closest('[data-tab]')?.dataset.tab); return; }
        if (action === 'save-plan-mapping') { saveMapping(event.target.closest('[data-map-name]')?.dataset.mapName); return; }
        if (action === 'remove-plan-mapping') { removeMapping(Number(event.target.closest('[data-map-id]')?.dataset.mapId)); return; }
        if (action === 'mark-not-duplicate') {
            const btn = event.target.closest('[data-tracker-row-id]');
            markNotDuplicate(Number(btn?.dataset.trackerRowId), Number(btn?.dataset.caseId));
            return;
        }
        if (action === 'undo-not-duplicate') {
            const btn = event.target.closest('[data-tracker-row-id]');
            undoNotDuplicate(Number(btn?.dataset.trackerRowId), Number(btn?.dataset.caseId));
            return;
        }
        if (action === 'download-duplicate-case') {
            downloadDuplicateCase(Number(event.target.closest('[data-case-id]')?.dataset.caseId));
            return;
        }
        originalHandleClick(event);
    };

    global.loadDecreeRequestEntry = async function () {
        loadLocalCustomPlans();
        const section = renderShell();
        if (section) section.classList.remove('hidden');
        await requireAllowedRole();
        await Promise.all([loadCatalog({ cached: true }), loadCases({ cached: true })]);
    };

    console.log('✅ Decree request entry module loaded');
})(window);