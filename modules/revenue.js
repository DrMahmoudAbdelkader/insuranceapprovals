/**
 * Revenue Management Module - Daily revenue entry and reporting
 * OPTIMIZED: Batch user name fetching + caching
 */

(function() {
    console.log('💰 Revenue Management Module loading...');

    window.revenueModuleReady = false;

    let allPatients = [];
    let departments = [];
    let financialCategories = [];
    let currentRevenueData = [];
    let patientSearchTimeout = null;
    let editingRevenueId = null;

    // ── Cross-revenue dept config ─────────────────────────────────────────────
    // NOTE: this list is now used ONLY to decide whether to show the "patient
    // cross-revenue balance" box (see updatePatientCrossBalance). It no longer
    // controls whether the providing-department field appears — that is now
    // driven entirely by the selected SERVICE TYPE (see SERVICE_TYPE_DEPT_ID_MAP
    // and onServiceTypeChange below), so it applies uniformly to every
    // service-type department, not just these 3.
    // Edit this list to match your actual department names (spelling variants
    // included, since ة/ه endings are used inconsistently in the DB).
    const CROSS_REVENUE_DEPT_KEYWORDS = [
        'العمليات',
        'زرع النخاع', 'زراعة النخاع', 'زراعة نخاع',
        'العناية المركزة', 'العنايه المركزه',
        'الرعاية المركزة', 'الرعايه المركزه',
        'الرعاية', 'الرعايه',   // I.C.U recorded under its short name (dept 4)
    ];

    // ── Service type → providing department mapping ───────────────────────────
    // The providing department (the dept that PHYSICALLY delivered the
    // service) is now derived automatically from the chosen service type,
    // instead of being freely picked by the user. This is what creates the
    // linked direct+cross row pair (see _doSaveRevenueEntry) whenever the
    // providing dept differs from the main dept the user selected.
    //
    //   - 'دواء' is special: the user must pick WHICH of the 3 pharmacies
    //     actually dispensed the medication (a pharmacy dept can't be inferred
    //     from the service type alone).
    //   - Every other mapped service type auto-fills a single fixed dept —
    //     no user choice, nothing to get wrong. 'رعايه' (critical care) is
    //     one of these: it always resolves to الرعايه / I.C.U (dept 4), so an
    //     Economy or Surgery bill for I.C.U care is attributed to the I.C.U
    //     without anyone having to pick a department by hand.
    //   - Service types NOT in this map (مستلزمات / إقامة / رسوم مرافق /
    //     أتعاب طبيب / رسوم خدمة تمريضية / رسوم إشراف طبي / أخرى) are fees
    //     inherent to the treating department itself — there is no separate
    //     physical department that "provides" them, so no cross-tracking row
    //     is ever created for them.
    //
    // IDs below match your actual departments table (update if it changes):
    //   2  = داي كير (Outpatient Daycare)     10 = المعمل (LAB)
    //   13 = صيدلية الخارجي (Outpatient Pharmacy)  11 = الأشعه (SCAN)
    //   15 = صيدلية الداخلي (Inpatient Pharmacy)   12 = الأشعه التداخليه (INTRV)
    //                                          16 = بنك الدم (Blood Bank)
    //                                          17 = باثولوجي (Pathology)
    //                                          9  = العمليات (Operations / OR)
    //                                          4  = الرعايه (I.C.U / Critical Care)
    const PHARMACY_DEPT_IDS = [2, 13, 15];

    // I.C.U / الرعايه — department id 4 in the departments table.
    // Declared as a named constant because it is referenced in three places
    // below (the service-type map, the service-type-department check, and the
    // cross-revenue keyword check) and an id is immune to the ة/ه spelling
    // variants that the name-based lists have to work around.
    const ICU_DEPT_ID = 4;

    const SERVICE_TYPE_DEPT_ID_MAP = {
        'تحليل دم':      10, // المعمل / LAB
        'أشعة':          11, // الأشعه / SCAN
        'أشعه تداخليه':  12, // الأشعه التداخليه / INTRV
        'باثولوجي':      17, // باثولوجي / PA
        'بنك الدم':      16, // بنك الدم / BB
        'عمليات':        9,  // العمليات / OR
        'رعايه':         ICU_DEPT_ID, // الرعايه / I.C.U — critical-care service
                                      // physically delivered by the I.C.U, whoever
                                      // collected the money (Economy, Surgery, ER…).
        // 'دواء' handled separately in onServiceTypeChange — user picks
        // among PHARMACY_DEPT_IDS rather than a single fixed value.
    };

    // ── Service-type tracking config ──────────────────────────────────────────
    // These departments are the ones where a single submission can legitimately
    // represent different underlying service types (medication, lab, scan, ...).
    // Business rule: a providing department will not accept a bill that mixes
    // service types — every bill covers exactly ONE service type — so the type
    // is fully known at submission time, and tagging it here costs nothing extra.
    // NOTE: the 3 cross-revenue departments above are ALSO always service-type
    // departments — every cross-revenue entry must carry a service type.
    // Edit this list to match your actual department names (Arabic spelling
    // variants included, since ة/ه endings are used inconsistently in the DB).
    const SERVICE_TYPE_DEPT_KEYWORDS = [
        'العناية المركزة', 'العنايه المركزه',
        'الرعاية المركزة', 'الرعايه المركزه',
        'الرعاية', 'الرعايه',   // I.C.U recorded under its short name (dept 4)
        'زرع النخاع', 'زراعة النخاع', 'زراعة نخاع',
        'العمليات',
        'الطوارئ',
        'الاقتصادي',
        'الجراحات', 'الجراحه',
        'طب الأطفال', 'الاطفال',
        'قسم الداخلي اورام', 'الداخلي أورام', 'داخلي اورام',
        'العيادات الخارجية', 'العيادات الخارجيه',
    ];
    // Departments that ALWAYS take a service type, matched by id rather than
    // by name. Belt-and-braces next to the keyword list above: if dept 4 is
    // ever renamed in the departments table, the dropdown keeps appearing.
    const SERVICE_TYPE_DEPT_IDS = [ICU_DEPT_ID];
    const SERVICE_TYPES = [
        'دواء', 'تحليل دم', 'أشعة', 'أشعه تداخليه', 'باثولوجي',
        'بنك الدم', 'عمليات', 'رعايه', 'مستلزمات', 'إقامة', 'رسوم مرافق', 'أتعاب طبيب',
        'رسوم خدمة تمريضية', 'رسوم إشراف طبي', 'أخرى',
    ];
    function isServiceTypeDept(deptName, deptId) {
        if (deptId !== null && deptId !== undefined && deptId !== ''
            && SERVICE_TYPE_DEPT_IDS.includes(Number(deptId))) return true;
        if (!deptName) return false;
        return SERVICE_TYPE_DEPT_KEYWORDS.some(kw => deptName.includes(kw));
    }

    // ── Decree-renewal tracking config ────────────────────────────────────────
    // These 4 departments are the ones where a patient may need an existing
    // government decree ("قرار") renewed. When one of them is picked as the
    // MAIN department, an extra mandatory question appears asking whether the
    // patient needs a decree renewal, and — if so — which decree.
    // IDs are matched directly against the departments table (not name text),
    // consistent with PHARMACY_DEPT_IDS / SERVICE_TYPE_DEPT_ID_MAP above — this
    // is immune to spelling variants and safe even if a department is renamed.
    //   2  = داي كير (Outpatient Daycare)
    //   7  = الطوارئ (Emergency Department)
    //   10 = المعمل (LAB)
    //   13 = صيدلية الخارجي (Outpatient Pharmacy)
    // Update this list if these departments are ever removed/re-created with
    // new IDs in your departments table.
    const DECREE_RENEWAL_DEPT_IDS = [2, 7, 10, 13];
    function isDecreeRenewalDept(deptId) {
        if (deptId === null || deptId === undefined || deptId === '') return false;
        return DECREE_RENEWAL_DEPT_IDS.includes(Number(deptId));
    }

    // ── Satellite Daycare tracking config ───────────────────────────────────
    // "Satellite Daycare" is a plain department that behaves EXACTLY like the
    // داي كير (Daycare Pharmacy) direct-submission logic: no service type,
    // no providing department, no decree-renewal question (its dept id is
    // simply never added to DECREE_RENEWAL_DEPT_IDS above). The one extra
    // thing it needs is a mandatory "contractor" field, since this
    // department dispenses medications to OTHER centers on behalf of one of
    // a small set of external contractors. Matched by name (not id) since
    // the department id is only known once it's created in the DB.
    const SATELLITE_DAYCARE_DEPT_NAME = 'Satellite Daycare';
    const CONTRACTOR_OPTIONS = ['Avicenna', 'Sphinex', 'New Giza Hospital'];
    function isSatelliteDaycareDept(dept) {
        return !!dept && dept.name_ar === SATELLITE_DAYCARE_DEPT_NAME;
    }

    // ── Structured decree request state (Task 3) ─────────────────────────────
    // When a user answers "نعم" to the decree renewal question they make
    // exactly TWO choices — cancer type, then treatment plan — and NOTHING
    // else is ever added to this form for decrees. Every other property of a
    // decree request (tumor code, request category Scan/Surgery/blank, MDT
    // form text, medical-report text, website code, diagnosis codes...) is a
    // property of the chosen plan row in decree_treatment_plans, so it is
    // resolved from that plan, exactly like decree-request-entry.js does.
    //
    // On save, a REAL decree request case is created through the very same
    // RPC decree-request-entry.js uses (create_decree_request_case_v2) — see
    // syncRevenueDecreeRequestCase() below — which is what makes it visible
    // to smc-submissions.js like any other request. The case id is stored on
    // the revenue row in revenue_entries.decree_request_case_id (this is also
    // how the other modules tell revenue-originated requests apart).
    //
    // NO custom cancer types and NO custom treatment plans, ever: the user can
    // only pick from what the official catalog offers. Nothing free-typed can
    // reach the request, so it can't disturb the submission process.
    //
    // revenue_entries columns used: decree_tumor_type, decree_treatment_plan_id,
    // decree_request_case_id (see
    // decree_revenue_link_migration.sql).
    // All nullable — older entries without them still work.
    let _decreeStructuredCancerGroup = '';     // choice #1: raw catalog cancer_type_group (Arabic)
    let _decreeStructuredTumorType = '';       // derived from choice #1, e.g. 'BREAST_CANCER'
    let _decreeStructuredPlanId = null;        // choice #2: decree_treatment_plans.id
    let _decreeStructuredPlanName = '';        // display name for the selected plan

    // Tumor types list — same as decree-request-entry.js TUMOR_TYPES.
    // Kept in sync manually (a shared constants file is the real fix).
    const DECREE_TUMOR_TYPES = [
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

    // ── Tumor-type derivation — MUST stay identical to decree-request-entry.js ──
    // decree-request-entry.js never lets staff pick the coarse tumor code
    // separately: it derives it (deriveTumorTypeFromCancerGroup) from the raw
    // catalog `cancer_type_group` chosen in dropdown #1 and sends that as
    // p_tumor_type / p_tumor_type_custom. The revenue module must send the
    // exact same values or its cases would be classified differently from
    // every other case (and could land on OTHER_CUSTOM => "needs review" in
    // smc-submissions.js). Kept in sync manually with that file's
    // TUMOR_TYPES / CANCER_TYPE_GROUP_TO_SUBMISSION_LABEL (a shared
    // constants file is the real fix).
    function _normalizeArabicForMatch(t) {
        if (!t) return '';
        return t.replace(/ى/g, 'ي').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه')
            .replace(/\([^)]*\)/g, '')
            .replace(/\s+/g, ' ').trim();
    }
    const _DECREE_TUMOR_CODE_BY_NORMALIZED_LABEL = new Map(
        DECREE_TUMOR_TYPES.map(([code, label]) => [_normalizeArabicForMatch(label), code])
    );
    // Raw cancer_type_group values the submission script can resolve (the
    // KEYS of CANCER_TYPE_GROUP_TO_SUBMISSION_LABEL in decree-request-entry.js).
    const _DECREE_KNOWN_SUBMISSION_GROUPS = new Set([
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
    function deriveDecreeTumorFromCancerGroup(cancerTypeGroup) {
        const raw = (cancerTypeGroup || '').trim();
        if (!raw) return { tumorType: 'OTHER_CUSTOM', customTumor: '' };
        const code = _DECREE_TUMOR_CODE_BY_NORMALIZED_LABEL.get(_normalizeArabicForMatch(raw));
        if (code) return { tumorType: code, customTumor: raw };
        if (_DECREE_KNOWN_SUBMISSION_GROUPS.has(raw)) return { tumorType: 'OTHER_ONCOLOGY', customTumor: raw };
        return { tumorType: 'OTHER_CUSTOM', customTumor: raw };
    }

    // A cancer type may be offered/used ONLY if it is a real, recognised one
    // (i.e. it never derives to OTHER_CUSTOM). Catalog groups the submission
    // script can't resolve are simply not selectable here.
    function isAllowedDecreeCancerGroup(group) {
        const g = (group || '').trim();
        return !!g && deriveDecreeTumorFromCancerGroup(g).tumorType !== 'OTHER_CUSTOM';
    }

    // Request category (a property of the chosen plan): same labels and same
    // submission mapping (blank / Surgery / Scan) as decree-request-entry.js.
    const DECREE_CATEGORY_LABELS = {
        scan: 'أشعة', medication: 'علاج دوائي', surgery: 'جراحة', radiotherapy: 'علاج إشعاعي',
        intervention: 'Intervention', pathology: 'باثولوجي', other: 'أخرى',
    };
    const DECREE_CATEGORY_SUBMISSION_VALUE = { scan: 'Scan', surgery: 'Surgery' };
    function decreeCategoryLabel(cat) {
        return DECREE_CATEGORY_LABELS[(cat || '').toLowerCase()] || cat || 'غير مصنف';
    }
    function decreeCategorySubmissionValue(cat) {
        return DECREE_CATEGORY_SUBMISSION_VALUE[(cat || '').toLowerCase()] || '';
    }

    // Most-common decree names — used ONLY as an offline fallback if the
    // live catalog fetch below fails (e.g. network hiccup on load). The
    // field is NOT restricted to these either way: the user can always
    // type a different name if the one they need isn't suggested.
    const DECREE_RENEWAL_NAMES_FALLBACK = [
        'علاج هرموني',
        'هرموني + زولادكس',
        'تاموكسفين',
        'تاموكسفين + زولادكس',
        'ارومازين',
        'ارومازين + زولادكس',
        'موجه ايبرانس',
        'موجه تايكرب',
        'زيلودا',
        'زيلودا + تايكرب',
        'موجه فيسجو',
        'موجه كادسيلا',
        'موجه هيرسبتن وريدي',
        'موجه هيرسبتن تحت الجلد',
        'كيماوي تاكسول',
        'كيماوي تاكسول+كاربوبلاتين',
        'كيماوي ادريا+اندوكسان',
        'ايبرانس + فولفسترانت',
        'فولفسترانت',
        'زولادكس',
        'اليمتا + كاربوبلاتين',
        'فلكيد',
        'R-CHOP',
        'FOLFOX',
        'FOLFRINOX',
        'VDR',
        'ABVD',
        'كيماوي امراض دم',
        'مناعي كيترودا',
        'موجه فيكتيبكس',
    ];

    // Live suggestion list for the "اسم القرار المطلوب تجديده" combobox —
    // loaded from decree_treatment_plans (same table/column the decree
    // request-entry module's plan catalog reads: reception_display_name,
    // is_active=true), so both modules suggest the exact same set of
    // treatment plan names. This keeps the free-typed text on this field
    // consistent with what decree-request-entry.js stores, which matters
    // for the "التكرارات المحتملة" cross-module matching (it matches on
    // reception_display_name equality via decree_tracker_plan_mapping).
    // Populated by loadDecreeTreatmentPlanNames() (see loadRevenueData()
    // below); starts out as the static fallback so the field still works
    // if that fetch hasn't completed yet or fails.
    let DECREE_RENEWAL_NAMES = [...DECREE_RENEWAL_NAMES_FALLBACK];

    async function loadDecreeTreatmentPlanNames() {
        const SUPABASE_URL = 'https://qayhkvtgkflxvlhstiuz.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        // Pulls from BOTH sources the decree-request-entry.js catalog does:
        // the official catalog (decree_treatment_plans) AND custom plans
        // added from that module (decree_custom_treatment_plans, is_active
        // = true means "not yet promoted into the official catalog" — see
        // promoteCustomPlan() in decree-request-entry.js). Without the
        // second query, any custom plan typed in over there never appeared
        // as a suggestion here, so the two modules drifted out of sync on
        // exactly the plans that need it most (brand-new/unreviewed ones).
        // Official catalog ONLY — custom treatment plans are never suggested.
        const catalogUrl = `${SUPABASE_URL}/rest/v1/decree_treatment_plans?select=reception_display_name&is_active=eq.true&order=frequency_rank.asc,reception_display_name.asc&limit=1000`;
        try {
            const catalogRes = await axios.get(catalogUrl, { headers });
            const names = [...new Set((catalogRes.data || []).map(p => p.reception_display_name).filter(Boolean))];
            if (names.length) DECREE_RENEWAL_NAMES = names;
        } catch (e) {
            console.error('Error loading decree treatment plan names (using fallback list):', e);
        }
    }

    // ── Economy ("الاقتصادي") tracking config ─────────────────────────────────
    // Economy patients are recorded with main=sub="الاقتصادي" on purpose (that's
    // the workflow staff already know, and it's what makes the entry count as
    // direct revenue). But an economy patient is always physically served by
    // some real department — ICU, O.R, Lab, etc. This field captures WHICH
    // department actually served them, without changing the main/sub dept
    // selection staff are used to.
    const ECONOMY_DEPT_KEYWORDS = ['الاقتصادي'];
    function isEconomyDept(deptName) {
        if (!deptName) return false;
        return ECONOMY_DEPT_KEYWORDS.some(kw => deptName.includes(kw));
    }

    let _lastReceiptData = null;  // stores last saved receipt so the print button can re-use it
    let _isSavingRevenue = false; // guards saveRevenueEntry() against double-submit (slow-network double-clicks)
    let editingLinkedCrossId = null; // when editing a cross-revenue dept entry, the id of its linked pair row
    let editingOriginalRevenueDate = null; // the revenue_date this entry had BEFORE editing started (see validateRevenueDate)
    let editingDecreeCaseId = null;        // decree_request_cases.id already created from the entry being edited (never created twice)
    let editingLegacyDecree = false;       // entry was saved as needs_decree_renewal=true BEFORE the two-choice flow (has a name only)

    // ── Revenue-date guardrails ────────────────────────────────────────────────
    // Three rules, enforced on every save (new entry AND edit):
    //   1. Must be a real, complete calendar date (catches things like
    //      "01-08-0026" or "01-00-2026" that a browser date-picker normally
    //      can't produce, but that have slipped in before via manual typing
    //      or other entry points).
    //   2. Must not fall before the earliest allowed date, which is the 1st
    //      of the current month EXCEPT during a grace window: on the 1st-3rd
    //      of a new month, entries dated in the PREVIOUS month are still
    //      allowed (closed months, past the grace window, shouldn't receive
    //      new/changed entries).
    //   3. Must not be later than today (can't log revenue for the future).
    // EXCEPTION: when editing an existing entry and the date field hasn't
    // been changed from what it already was, rule 2 is skipped — otherwise
    // no one could ever fix a typo in an old (but correctly-dated) entry
    // from a prior month. Rules 1 and 3 still always apply.
    function todayISO() {
        const d = new Date();
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }
    function currentMonthStartISO() {
        const d = new Date();
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
    }
    // Grace period: entries dated in a given month remain allowed until the
    // END of the 3rd day of the FOLLOWING month (inclusive) — e.g. an August
    // entry can still be entered through Sep 3rd; from Sep 4th onward only
    // September (or later) dates are accepted. This slides forward every
    // month automatically — no per-month hardcoding needed.
    const REVENUE_ENTRY_GRACE_DAYS = 3;
    function minAllowedRevenueDateISO() {
        const d = new Date();
        // While we're still inside the grace window (day <= 3), the floor is
        // the 1st of LAST month; otherwise it's the 1st of THIS month.
        // new Date(y, m-1, 1) rolls back across a year boundary correctly
        // (e.g. month -1 in January becomes December of the prior year).
        const monthStart = d.getDate() <= REVENUE_ENTRY_GRACE_DAYS
            ? new Date(d.getFullYear(), d.getMonth() - 1, 1)
            : new Date(d.getFullYear(), d.getMonth(), 1);
        return `${monthStart.getFullYear()}-${String(monthStart.getMonth() + 1).padStart(2, '0')}-01`;
    }
    // Confirms the string is not just well-formed but an actual calendar
    // date (rejects "2026-00-01", "2026-02-30", "0026-08-01", etc.).
    function isRealCalendarDate(dateStr) {
        if (typeof dateStr !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
        const [y, m, d] = dateStr.split('-').map(Number);
        if (y < 2000 || y > 2100) return false; // guards against typos like 0026
        if (m < 1 || m > 12) return false;
        const dt = new Date(y, m - 1, d);
        return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
    }
    // Returns null if valid, or an Arabic error message if not.
    function validateRevenueDate(dateStr, { isEdit = false, unchanged = false } = {}) {
        if (!isRealCalendarDate(dateStr)) {
            return 'تاريخ الإيراد غير صالح — الرجاء التأكد من اليوم والشهر والسنة كاملين وبشكل صحيح';
        }
        if (dateStr > todayISO()) {
            return 'لا يمكن تسجيل إيراد بتاريخ في المستقبل — التاريخ المدخل بعد تاريخ اليوم';
        }
        if (!(isEdit && unchanged) && dateStr < minAllowedRevenueDateISO()) {
            return 'لا يمكن تسجيل إيراد بتاريخ يقع في شهر سابق — الشهور السابقة مقفلة، الرجاء اختيار تاريخ ضمن الشهر الحالي';
        }
        return null;
    }

    // ── PATCH A: Role loading — delegate to shared-utils.js (single cache, zero extra API calls) ──
    async function _loadRole() {
        if (typeof window.getSharedRole === 'function') {
            return window.getSharedRole();   // already cached after login
        }
        // Fallback for edge case where shared-utils.js isn't loaded yet
        const role = window.currentUserRole || localStorage.getItem('_cachedUserRole') || 'staff';
        return {
            role,
            viewAll:     ['admin', 'manager', 'supervisor', 'viewer'].includes(role),
            isAdmin:     role === 'admin',
            allowedDepts: window.currentUserAllowedDeptIds || [],
        };
    }

    // ── PATCH B: User-name lookup — delegate to shared-utils.js (global cache) ──
    async function fetchUserNamesBatch(userIds) {
        if (typeof window.fetchUserNamesBatch === 'function') {
            return window.fetchUserNamesBatch(userIds);
        }
        // Fallback — inline single-call implementation if shared-utils isn't present
        if (!userIds || userIds.length === 0) return {};
        const unique = [...new Set(userIds.filter(Boolean))];
        if (unique.length === 0) return {};
        const SUPABASE_URL = 'https://qayhkvtgkflxvlhstiuz.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        try {
            const response = await axios.get(
                `${SUPABASE_URL}/rest/v1/profiles?select=id,full_name&id=in.(${unique.join(',')})`,
                { headers }
            );
            const map = {};
            response.data.forEach(p => { map[p.id] = p.full_name || 'غير معروف'; });
            unique.forEach(id => { if (!map[id]) map[id] = 'غير معروف'; });
            return map;
        } catch(e) {
            const map = {};
            unique.forEach(id => { map[id] = 'غير معروف'; });
            return map;
        }
    }

    // ── PATCH C: Paginated fetcher — delegate to shared-utils.js (same retry logic, no duplication) ──
    // NOTE: window.fetchAllPages (shared-utils.js) is what actually runs whenever that
    // file is loaded — it is NOT included in what was reviewed here. If it still walks
    // offsets one page at a time (the pattern this local fallback used to have), that is
    // very likely the real source of the "separate calls / lag while importing" behavior
    // across BOTH this module and the prescribing dashboard, since they both defer to it.
    // Apply the same count-first/parallel-pages approach there for the fix to take effect
    // app-wide. This local fallback (used only when shared-utils.js isn't loaded) now uses
    // that approach too, so it's fast even without shared-utils.js.
    async function fetchAllPages(baseQuery, headers, pageSize = 1000) {
        if (typeof window.fetchAllPages === 'function') {
            return window.fetchAllPages(baseQuery, headers, pageSize);
        }
        const MAX_RETRY = 3;
        const CONCURRENCY = 6;

        async function fetchPage(offset) {
            const pageUrl = `${baseQuery}&limit=${pageSize}&offset=${offset}`;
            for (let attempt = 0; attempt < MAX_RETRY; attempt++) {
                try { const response = await axios.get(pageUrl, { headers }); return response.data || []; }
                catch (e) { if (attempt === MAX_RETRY - 1) throw e; await new Promise(r => setTimeout(r, 800 * Math.pow(2, attempt))); }
            }
            return [];
        }

        let total = null;
        try {
            const sep = baseQuery.includes('?') ? '&' : '?';
            const r = await axios.get(`${baseQuery}${sep}limit=1`, { headers: { ...headers, Prefer: 'count=exact' } });
            const range = r.headers && (r.headers['content-range'] || r.headers['Content-Range']);
            if (range && range.includes('/')) total = parseInt(range.split('/')[1], 10);
            if (Number.isNaN(total)) total = null;
        } catch (e) { /* fall through to sequential walk below */ }

        if (total != null) {
            const offsets = [];
            for (let o = 0; o < Math.min(total, 200000); o += pageSize) offsets.push(o);
            const results = new Array(offsets.length);
            let cursor = 0;
            async function worker() {
                while (cursor < offsets.length) {
                    const i = cursor++;
                    results[i] = await fetchPage(offsets[i]);
                }
            }
            await Promise.all(Array.from({ length: Math.min(CONCURRENCY, offsets.length) }, worker));
            return results.flat();
        }

        // Fallback: sequential walk (original behavior) when total is unknown.
        let allData = [], offset = 0;
        while (true) {
            const pageData = await fetchPage(offset);
            allData = allData.concat(pageData);
            if (pageData.length < pageSize) break;
            offset += pageSize;
            if (offset > 200000) break;
        }
        return allData;
    }

    // Get user name by ID — delegates to fetchUserNamesBatch (shared-utils cache)
    async function getUserName(userId) {
        if (!userId) return 'غير معروف';
        const nameMap = await fetchUserNamesBatch([userId]);
        return nameMap[userId] || 'غير معروف';
    }

    // Create Revenue section
    function createRevenueSection() {
        const mainContainer = document.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen');
        if (!mainContainer) return false;

        if (document.getElementById('revenueSection')) return true;

        const revenueSection = document.createElement('div');
        revenueSection.id = 'revenueSection';
        revenueSection.className = 'section hidden';
        revenueSection.innerHTML = `
            <div class="grid md:grid-cols-2 gap-6">
                <!-- Entry Form -->
                <div class="bg-white rounded-xl shadow p-6">
                    <div class="flex justify-between items-center mb-4">
                        <h2 class="text-xl font-bold">تسجيل إيرادات يومية</h2>
                        <div id="editModeIndicator" class="hidden text-amber-600 bg-amber-50 px-3 py-1 rounded-lg text-sm">
                            <i class="ri-edit-line"></i> وضع التعديل
                        </div>
                    </div>

                    <div class="mb-4 relative">
                        <label class="block text-sm font-medium mb-2">البحث عن مريض *</label>
                        <input type="text" id="revenuePatientSearch" placeholder="ابحث بالاسم أو الرقم القومي أو رقم الملف" 
                               class="w-full p-2 border rounded-lg" autocomplete="off">
                        <input type="hidden" id="revenuePatientId">
                        <div id="revenuePatientDropdown" class="absolute z-50 w-full bg-white border rounded-lg shadow-lg max-h-60 overflow-y-auto hidden" style="top: 100%; left: 0; right: 0;"></div>
                    </div>

                    <div class="mb-4">
                        <label class="block text-sm font-medium mb-2">رقم القرار (اختياري)</label>
                        <input type="text" id="revenueDecreeNumber" placeholder="مثال: 202536047230" 
                               class="w-full p-2 border rounded-lg">
                        <p class="text-xs text-gray-500 mt-1">رقم القرار غير مطلوب - يمكن تركه فارغاً. هذا الحقل منفصل تماماً عن رقم الوصفة أدناه.</p>
                    </div>

                    <!-- ══════════════════════════════════════════════════════════
                         PRESCRIPTION NUMBER — a separate box from "رقم القرار"
                         above. Auto-populated (read-only) by
                         prescription-import-revenue.js whenever a revenue
                         entry is being registered for an imported/saved
                         economy prescription, so it lands in the dedicated
                         economy_prescription_number column, never mixed into
                         decree_number. Hidden/empty for ordinary manual
                         revenue entries not tied to a prescription.
                    ═══════════════════════════════════════════════════════════ -->
                    <div id="revenueEconomyPrescriptionNumberBox" class="mb-4 hidden p-3 bg-indigo-50 border border-indigo-200 rounded-xl">
                        <label class="block text-sm font-bold mb-1 text-indigo-700">رقم الوصفة (تلقائي)</label>
                        <input type="text" id="revenueEconomyPrescriptionNumber" readonly
                               class="w-full p-2 border rounded-lg bg-white text-gray-700">
                        <p class="text-xs text-indigo-600 mt-1">يُعبَّأ تلقائياً من صفحة استيراد الوصفة ولا يمكن تعديله يدوياً.</p>
                    </div>

                    <div class="mb-4">
                        <label class="block text-sm font-medium mb-2">تاريخ تقديم الخدمة *</label>
                        <input type="date" id="revenueDate" class="w-full p-2 border rounded-lg">
                    </div>

                    <div class="mb-4">
                        <label class="block text-sm font-medium mb-2">القسم الرئيسي *</label>
                        <select id="revenueDepartment" class="w-full p-2 border rounded-lg" onchange="onMainDeptChange()">
                            <option value="">اختر القسم الرئيسي</option>
                        </select>
                    </div>

                    <div class="mb-4">
                        <label class="block text-sm font-medium mb-2">القسم الفرعي *</label>
                        <select id="revenueSubDepartment" class="w-full p-2 border rounded-lg bg-gray-100 text-gray-500" disabled>
                            <option value="">اختر القسم الرئيسي أولاً</option>
                        </select>
                        <p class="text-xs text-gray-500 mt-1">
                            يتم ضبط القسم الفرعي تلقائياً = القسم الرئيسي دائماً، ولا يمكن للمستخدم تغييره.
                            بالنسبة للأقسام الثلاثة ذات الإيراد المتقاطع (العمليات / زرع النخاع / الرعاية المركزة)
                            سيقوم النظام بإنشاء قيد التتبع المتقاطع تلقائياً من خلال حقل "القسم المقدِّم فعلياً" أدناه.
                        </p>
                    </div>

                    <!-- ══════════════════════════════════════════════════════════
                         PATIENT CROSS-REVENUE BALANCE — appears when a patient
                         AND a cross-revenue main dept (العمليات / زرع النخاع /
                         الرعاية المركزة) are both selected. Shows the sum of all
                         PRIOR direct entries (main=sub=this dept) for this patient
                         in this dept, i.e. real revenue already collected from
                         them here — cross/tracking rows are never included.
                    ═══════════════════════════════════════════════════════════ -->
                    <div id="patientCrossBalanceBox" class="hidden mb-4 p-3 bg-cyan-50 border border-cyan-300 rounded-xl text-sm">
                        <div class="flex items-center justify-between">
                            <span class="font-bold text-cyan-700">💳 الرصيد الحالي لهذا المريض في هذا القسم</span>
                            <span id="patientCrossBalanceValue" class="font-bold text-cyan-800 text-lg">0 ج.م</span>
                        </div>
                        <p class="text-xs text-cyan-600 mt-1">مجموع الإيرادات المباشرة المسجّلة سابقاً لهذا المريض في هذا القسم (لا يشمل قيود التتبع المتقاطع).</p>
                    </div>

                    <!-- ══════════════════════════════════════════════════════════
                         PROVIDING DEPARTMENT — appears only when main dept is one
                         of the 3 cross-revenue departments (العمليات / زرع النخاع /
                         الرعاية المركزة). Mandatory. On save, the system creates
                         the direct entry (main=sub=this dept) PLUS an automatic
                         linked cross-tracking entry (main=providing dept,
                         sub=this dept) — no other department needs to submit
                         anything themselves.
                    ═══════════════════════════════════════════════════════════ -->
                    <div id="providingDepartmentSection" class="hidden mb-4 p-3 bg-orange-50 border border-orange-300 rounded-xl">
                        <label class="block text-sm font-bold mb-2 text-orange-700">القسم الذي قدّم الخدمة فعلياً *</label>
                        <select id="revenueProvidingDept" class="w-full p-2 border rounded-lg">
                            <option value="">اختر القسم المقدِّم للخدمة</option>
                        </select>
                        <p id="providingDeptHint" class="text-xs text-orange-600 mt-1">
                            يتم تحديد القسم المقدِّم للخدمة تلقائياً حسب نوع الخدمة المختارة أعلاه.
                        </p>
                    </div>

                    <!-- ══════════════════════════════════════════════════════════
                         SERVICE-TYPE DROPDOWN — appears for all mixed-service
                         departments, including the 3 cross-revenue departments
                         above (mandatory for them too). Uses the full service
                         type list as-is.
                    ═══════════════════════════════════════════════════════════ -->
                    <div id="serviceTypeSection" class="hidden mb-4 p-3 bg-teal-50 border border-teal-300 rounded-xl">
                        <label class="block text-sm font-bold mb-2 text-teal-700">نوع الخدمة المقدمة *</label>
                        <select id="revenueServiceType" class="w-full p-2 border rounded-lg" onchange="onServiceTypeChange()">
                            <option value="">اختر نوع الخدمة</option>
                            ${SERVICE_TYPES.map(t => `<option value="${t}">${t}</option>`).join('')}
                        </select>
                        <textarea id="revenueServiceTypeOther" rows="2" placeholder="حدد نوع الخدمة (أخرى)..."
                                  class="hidden w-full p-2 border rounded-lg mt-2"></textarea>
                        <p class="text-xs text-teal-600 mt-1">
                            هذا القسم قد يقدم أكثر من نوع خدمة — حدد نوع الخدمة في هذه الفاتورة بدقة لضمان صحة تتبع صرف الأدوية والخدمات.
                            كل فاتورة يجب أن تحمل نوع خدمة واحد فقط — إن احتوت الحالة على أكثر من نوع خدمة، سجّل فاتورة منفصلة لكل نوع.
                        </p>
                    </div>

                    <!-- ══════════════════════════════════════════════════════════
                         ECONOMY ACTUAL-DEPARTMENT TRACKER — appears only when
                         main dept = "الاقتصادي". Main/Sub dept selection stays
                         exactly "الاقتصادي"/"الاقتصادي" as staff already do it
                         (so it still counts as direct revenue) — this field only
                         adds WHERE the economy patient was actually served, so
                         it can be broken down by real department later.
                         Now driven automatically by the selected service type
                         (see onServiceTypeChange) — only shown at all when it
                         needs a value from staff (دواء: pick the pharmacy) or
                         to confirm an auto-filled mapped department. For
                         fee-type service types it stays hidden and is set to
                         Economy's own id automatically at save time.
                    ═══════════════════════════════════════════════════════════ -->
                    <div id="economyActualDeptSection" class="hidden mb-4 p-3 bg-sky-50 border border-sky-300 rounded-xl">
                        <label class="block text-sm font-bold mb-2 text-sky-700">القسم الذي تلقى فيه المريض الخدمة فعلياً *</label>
                        <select id="revenueEconomyActualDept" class="w-full p-2 border rounded-lg">
                            <option value="">اختر القسم الفعلي</option>
                        </select>
                        <p id="economyActualDeptHint" class="text-xs text-sky-600 mt-1">
                                                            اختر قسم الداخلي اورام في حالة تلقي  المريض للخدمه بالدور الرابع V.I.P
                        </p>
                    </div>

                    <!-- ══════════════════════════════════════════════════════════
                         DECREE-RENEWAL QUESTION — appears only when main dept is
                         one of: داي كير / صيدلية الخارجي / الطوارئ / المعمل.
                         Mandatory. If "نعم" is chosen, the decree-name box below
                         also becomes mandatory before the entry can be saved.
                    ═══════════════════════════════════════════════════════════ -->
                    <div id="revenueDecreeRenewalSection" class="hidden mb-4 p-3 bg-rose-50 border border-rose-300 rounded-xl">
                        <label class="block text-sm font-bold mb-2 text-rose-700">هل يحتاج المريض الي تجديد قرار؟ *</label>
                        <select id="revenueNeedsDecreeRenewal" class="w-full p-2 border rounded-lg" onchange="onNeedsDecreeRenewalChange()">
                            <option value="">اختر</option>
                            <option value="نعم">نعم</option>
                            <option value="لا">لا</option>
                        </select>

                        <div id="revenueDecreeRenewalNameBox" class="hidden mt-3 relative">
                            <label class="block text-sm font-bold mb-2 text-rose-700">اسم القرار المطلوب تجديده *</label>
                            <input type="text" id="revenueDecreeRenewalName" placeholder="اكتب اسم القرار أو ابحث عنه في القائمة..."
                                   class="w-full p-2 border rounded-lg" autocomplete="off"
                                   oninput="filterDecreeRenewalNames()" onfocus="filterDecreeRenewalNames()">
                            <div id="revenueDecreeRenewalNameDropdown"
                                 class="absolute z-50 w-full bg-white border rounded-lg shadow-lg max-h-60 overflow-y-auto hidden"
                                 style="top: 100%; left: 0; right: 0;"></div>
                            <p class="text-xs text-rose-600 mt-1">اختر من القائمة أو اكتب اسماً غير موجود بها.</p>
                        </div>
                        <!-- Structured decree request — EXACTLY two choices: cancer type, then
                             treatment plan. Nothing else is asked here. Category (Scan/Surgery/blank),
                             MDT text, medical-report text and the tumor code all come from the chosen
                             plan, and on save a real decree request case is created (same RPC as
                             decree-request-entry.js) so smc-submissions.js reads it like any other. -->
                        <div id="revenueDecreeStructuredBox" class="hidden mt-3 p-3 rounded-lg bg-rose-50 border border-rose-200">
                            <p class="text-xs text-rose-700 font-semibold mb-2">اختر نوع السرطان ثم الخطة العلاجية — باقي بيانات الطلب (الفئة، نص MDT، نص التقرير الطبي) تُؤخذ تلقائياً من الخطة.</p>
                            <div class="mb-2">
                                <label class="block text-xs font-bold mb-1 text-rose-700">١. نوع السرطان *</label>
                                <select id="revenueDecreeTumorType" class="w-full p-2 border rounded-lg text-sm" onchange="onRevenueTumorTypeChange()">
                                    <option value="">اختر نوع السرطان</option>
                                </select>
                            </div>
                            <div id="revenueDecreePlanBox" class="hidden">
                                <label class="block text-xs font-bold mb-1 text-rose-700">٢. الخطة العلاجية *</label>
                                <div class="relative">
                                    <input type="text" id="revenueDecreePlanSearch" placeholder="ابحث في الخطط المعتمدة..."
                                           class="w-full p-2 border rounded-lg text-sm" autocomplete="off"
                                           oninput="filterRevenuePlanSearch()" onfocus="filterRevenuePlanSearch()">
                                    <div id="revenueDecreePlanDropdown"
                                         class="absolute z-50 w-full bg-white border rounded-lg shadow-lg max-h-48 overflow-y-auto hidden"
                                         style="top: 100%; left: 0; right: 0;"></div>
                                </div>
                                <div id="revenueDecreePlanSelected" class="hidden mt-1 p-2 rounded bg-emerald-50 border border-emerald-200 text-xs text-emerald-800"></div>
                            </div>
                        </div>
                    </div>

                    <!-- ══════════════════════════════════════════════════════════
                         CONTRACTOR — appears only when main dept = "Satellite
                         Daycare". Mandatory. Records which external contractor
                         the dispensed medication was for.
                    ═══════════════════════════════════════════════════════════ -->
                    <div id="revenueContractorSection" class="hidden mb-4 p-3 bg-amber-50 border border-amber-300 rounded-xl">
                        <label class="block text-sm font-bold mb-2 text-amber-700">اسم المتعاقد *</label>
                        <select id="revenueContractorName" class="w-full p-2 border rounded-lg">
                            <option value="">اختر المتعاقد</option>
                            ${CONTRACTOR_OPTIONS.map(c => `<option value="${c}">${c}</option>`).join('')}
                        </select>
                    </div>

                    <div class="mb-4">
                        <label class="block text-sm font-medium mb-2">الفئة المالية *</label>
                        <select id="revenueFinancialCategory" class="w-full p-2 border rounded-lg">
                            <option value="">اختر الفئة المالية</option>
                        </select>
                    </div>

                    <div class="mb-4" id="revenueValueContainer">
                        <label class="block text-sm font-medium mb-2">قيمة الإيراد (ج.م) *</label>
                        <input type="number" id="revenueValue" placeholder="0.00" class="w-full p-2 border rounded-lg" step="0.01">
                    </div>

                    <div class="mb-4">
                        <label class="block text-sm font-medium mb-2">ملاحظات</label>
                        <textarea id="revenueNotes" rows="2" class="w-full p-2 border rounded-lg" placeholder="أي ملاحظات إضافية..."></textarea>
                    </div>

                    <div class="flex gap-3">
                        <button onclick="saveRevenueEntry()" id="saveRevenueBtn" class="bg-emerald-600 text-white flex-1 py-2 rounded-lg hover:bg-emerald-700">
                            <i class="ri-save-line"></i> تسجيل الإيراد
                        </button>
                        <button onclick="cancelEditRevenue()" id="cancelEditBtn" class="bg-gray-300 text-gray-700 flex-1 py-2 rounded-lg hover:bg-gray-400 hidden">
                            <i class="ri-close-line"></i> إلغاء التعديل
                        </button>
                    </div>
                </div>

                <!-- Today's Quick Stats -->
                <div class="bg-white rounded-xl shadow p-6">
                    <h2 class="text-xl font-bold mb-4">إحصائيات اليوم</h2>
                    <div id="todayStats" class="space-y-3">
                        <div class="text-center text-gray-400 py-8">جاري التحميل...</div>
                    </div>
                </div>
            </div>

            <!-- Reports Section -->
            <div class="mt-6 bg-white rounded-xl shadow p-6">
                <h2 class="text-xl font-bold mb-4">تقارير الإيرادات</h2>

                <div class="grid md:grid-cols-4 lg:grid-cols-7 gap-3 mb-4">
                    <div>
                        <label class="block text-sm font-medium mb-1">من تاريخ</label>
                        <input type="date" id="revenueReportStartDate" class="w-full p-2 border rounded-lg">
                    </div>
                    <div>
                        <label class="block text-sm font-medium mb-1">إلى تاريخ</label>
                        <input type="date" id="revenueReportEndDate" class="w-full p-2 border rounded-lg">
                    </div>
                    <div>
                        <label class="block text-sm font-medium mb-1">القسم الرئيسي</label>
                        <select id="revenueReportDepartment" class="w-full p-2 border rounded-lg">
                            <option value="all">جميع الأقسام الرئيسية</option>
                        </select>
                    </div>
                    <div>
                        <label class="block text-sm font-medium mb-1">القسم الفرعي</label>
                        <select id="revenueReportSubDepartment" class="w-full p-2 border rounded-lg">
                            <option value="all">جميع الأقسام الفرعية</option>
                        </select>
                    </div>
                    <div>
                        <label class="block text-sm font-medium mb-1">الفئة المالية</label>
                        <select id="revenueReportFinancialCategory" class="w-full p-2 border rounded-lg">
                            <option value="all">جميع الفئات</option>
                        </select>
                    </div>
                    <div id="revenueReportUserContainer" class="hidden">
                        <label class="block text-sm font-medium mb-1">الموظف</label>
                        <select id="revenueReportUser" class="w-full p-2 border rounded-lg">
                            <option value="all">جميع الموظفين</option>
                        </select>
                    </div>
                    <div class="flex items-end">
                        <button onclick="generateRevenueReport()" class="bg-indigo-600 text-white w-full py-2 rounded-lg">
                            <i class="ri-bar-chart-line"></i> عرض التقرير
                        </button>
                    </div>
                </div>
                <p class="text-xs text-gray-500 mb-4">يمكنك دمج أكثر من فلتر معاً (مثال: موظف + قسم رئيسي + فترة زمنية) — النتيجة تطابق كل الشروط المحددة.</p>

                <div id="revenueSummaryCards" class="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4"></div>

                <div id="revenueReportResults" class="overflow-x-auto max-h-[400px] overflow-y-auto">
                    <div class="text-center text-gray-400 py-8">اختر الفترة لعرض التقرير</div>
                </div>

                <div class="flex flex-wrap gap-3 mt-4">
                    <button onclick="exportDirectToExcel()" class="bg-emerald-600 text-white px-4 py-2 rounded-lg text-sm">
                        <i class="ri-file-excel-line"></i> تصدير الإيرادات المباشرة
                    </button>
                    <button onclick="exportCrossToExcel()" class="bg-orange-500 text-white px-4 py-2 rounded-lg text-sm">
                        <i class="ri-file-excel-line"></i> تصدير الخدمات المتقاطعة
                    </button>
                    <button onclick="printRevenueReport()" class="bg-gray-600 text-white px-4 py-2 rounded-lg text-sm">
                        <i class="ri-printer-line"></i> طباعة
                    </button>
                </div>
            </div>
        `;

        mainContainer.appendChild(revenueSection);
        console.log('✅ Revenue section created');
        return true;
    }

    function addRevenueSidebarButton() {
        let sidebar = document.querySelector('.w-64 .space-y-2');
        if (!sidebar) sidebar = document.querySelector('.p-4.space-y-2');
        if (!sidebar) sidebar = document.querySelector('.w-64.bg-white.shadow-md .p-4.space-y-2');

        if (!sidebar) {
            const buttons = document.querySelectorAll('.sidebar-btn');
            if (buttons.length > 0 && buttons[0].parentElement) {
                sidebar = buttons[0].parentElement;
            }
        }

        if (!sidebar) return false;

        if (document.querySelector('button[data-module="revenueSection"]')) return true;

        const button = document.createElement('button');
        button.setAttribute('data-module', 'revenueSection');
        button.className = 'sidebar-btn w-full text-right p-3 rounded-lg hover:bg-gray-100 flex items-center justify-between';
        button.innerHTML = `<span>💰 الإيرادات اليومية</span><i class="ri-money-dollar-circle-line"></i>`;
        button.onclick = () => {
            document.querySelectorAll('.section').forEach(sec => sec.classList.add('hidden'));
            const revenueSec = document.getElementById('revenueSection');
            if (revenueSec) revenueSec.classList.remove('hidden');
            document.querySelectorAll('.sidebar-btn').forEach(btn => btn.classList.remove('bg-gray-100'));
            button.classList.add('bg-gray-100');
            cancelEditRevenue();
            loadRevenueEntriesList();
        };
        sidebar.appendChild(button);
        console.log('✅ Revenue sidebar button added');
        return true;
    }

    // Get current user ID
    function getCurrentUserId() {
        if (window.currentUser && window.currentUser.user && window.currentUser.user.id) {
            return window.currentUser.user.id;
        }

        const accessToken = localStorage.getItem('access_token');
        if (accessToken) {
            try {
                const payload = JSON.parse(atob(accessToken.split('.')[1]));
                if (payload.sub) {
                    return payload.sub;
                }
            } catch(e) {}
        }
        return null;
    }

    // Both functions now use the shared _loadRole() cache — zero duplicate API calls
    async function canViewAllData() { return (await _loadRole()).viewAll; }
    async function isAdminUser()    { return (await _loadRole()).isAdmin; }

    // Load departments and financial categories
    async function loadRevenueData() {
        const SUPABASE_URL = 'https://qayhkvtgkflxvlhstiuz.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};

        // Fired in parallel with the rest of this function — it only
        // touches DECREE_RENEWAL_NAMES (used by filterDecreeRenewalNames()
        // on demand), so it doesn't need to block anything below.
        loadDecreeTreatmentPlanNames();

        try {
            console.log('Loading departments...');
            departments = await window.getCachedReferenceData(
                'departments_active_id_name',
                () => axios.get(`${SUPABASE_URL}/rest/v1/departments?select=id,name_ar&is_active=eq.true&order=name_ar.asc`, { headers }).then(r => r.data),
                30 * 60 * 1000
            );
            console.log(`Loaded ${departments.length} departments`);

            // dept_viewer: restrict visible departments to their assigned ones
            const allowedDepts = window.currentUserAllowedDeptIds || [];
            const visibleDepts = allowedDepts.length > 0
                ? departments.filter(d => allowedDepts.includes(d.id) || allowedDepts.includes(String(d.id)))
                : departments;

            const deptSelect = document.getElementById('revenueDepartment');
            if (deptSelect) {
                deptSelect.innerHTML = '<option value="">اختر القسم الرئيسي</option>' + 
                    visibleDepts.map(d => `<option value="${d.id}">${d.name_ar}</option>`).join('');
            }

            // Note: revenueSubDepartment is now a locked/disabled field that is
            // always populated dynamically to mirror the selected main
            // department (see onMainDeptChange) — no need to pre-fill it here.

            const economyDeptSelect = document.getElementById('revenueEconomyActualDept');
            if (economyDeptSelect) {
                const realDepts = visibleDepts.filter(d => !isEconomyDept(d.name_ar));
                economyDeptSelect.innerHTML = '<option value="">اختر القسم الفعلي</option>' +
                    realDepts.map(d => `<option value="${d.id}">${d.name_ar}</option>`).join('');
            }

            const reportDeptSelect = document.getElementById('revenueReportDepartment');
            if (reportDeptSelect) {
                const label = allowedDepts.length > 0 ? 'أقسامي المعيَّنة' : 'جميع الأقسام الرئيسية';
                reportDeptSelect.innerHTML = `<option value="all">${label}</option>` + 
                    visibleDepts.map(d => `<option value="${d.id}">${d.name_ar}</option>`).join('');
            }

            const reportSubDeptSelect = document.getElementById('revenueReportSubDepartment');
            if (reportSubDeptSelect) {
                reportSubDeptSelect.innerHTML = '<option value="all">جميع الأقسام الفرعية</option>' + 
                    visibleDepts.map(d => `<option value="${d.id}">${d.name_ar}</option>`).join('');
            }

            console.log('Loading financial categories...');
            financialCategories = await window.getCachedReferenceData(
                'financial_categories',
                () => axios.get(`${SUPABASE_URL}/rest/v1/financial_categories?select=*&order=category_name.asc`, { headers }).then(r => r.data),
                30 * 60 * 1000
            );
            console.log(`Loaded ${financialCategories.length} categories`);

            const catSelect = document.getElementById('revenueFinancialCategory');
            if (catSelect) {
                catSelect.innerHTML = '<option value="">اختر الفئة المالية</option>' + 
                    financialCategories.map(c => `<option value="${c.id}">${c.category_name}</option>`).join('');
            }

            const reportCatSelect = document.getElementById('revenueReportFinancialCategory');
            if (reportCatSelect) {
                reportCatSelect.innerHTML = '<option value="all">جميع الفئات</option>' + 
                    financialCategories.map(c => `<option value="${c.id}">${c.category_name}</option>`).join('');
            }

            // Populate "submitted by" filter — only meaningful for roles that can
            // already see other people's entries (regular staff only ever see
            // their own data anyway, so the dropdown stays hidden for them).
            const reportUserSelect = document.getElementById('revenueReportUser');
            const reportUserContainer = document.getElementById('revenueReportUserContainer');
            if (reportUserSelect && reportUserContainer) {
                const viewAllForFilter = await canViewAllData();
                if (viewAllForFilter) {
                    try {
                        const profilesRes = await axios.get(
                            `${SUPABASE_URL}/rest/v1/profiles?select=id,full_name&order=full_name.asc`,
                            { headers }
                        );
                        const users = profilesRes.data || [];
                        reportUserSelect.innerHTML = '<option value="all">جميع الموظفين</option>' +
                            users.map(u => `<option value="${u.id}">${u.full_name || 'غير معروف'}</option>`).join('');
                        reportUserContainer.classList.remove('hidden');
                    } catch(e) {
                        console.error('Error loading users for report filter:', e);
                    }
                }
            }

            console.log('✅ Revenue data loaded successfully');
        } catch(e) {
            console.error('Error loading revenue data:', e);
        }
    }

    // Load revenue entries list for editing - OPTIMIZED with batch user name fetching
    async function loadRevenueEntriesList() {
        const SUPABASE_URL = 'https://qayhkvtgkflxvlhstiuz.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        const userId = getCurrentUserId();
        const viewAll = await canViewAllData();
        const adminUser = await isAdminUser();

        // Skip if we cannot identify the user and they're not admin/manager
        if (!viewAll && !userId) return;

        try {
            let query = `${SUPABASE_URL}/rest/v1/revenue_entries?select=*,patients(name,national_id),financial_categories(category_name)&order=created_at.desc&limit=100`;

            // If not admin/manager, filter by user
            if (!viewAll) {
                query += `&created_by=eq.${userId}`;
            }

            // dept_viewer: restrict to allowed departments only
            const allowedDepts = window.currentUserAllowedDeptIds || [];
            if (allowedDepts.length > 0) {
                query += `&department_id=in.(${allowedDepts.join(',')})`;
            }

            const response = await axios.get(query, { headers: headers });
            let data = response.data;

            // Resolve department names client-side from already-loaded departments array
            data = data.map(r => ({
                ...r,
                main_department: { name_ar: departments.find(d => d.id === r.department_id)?.name_ar || '-' },
                sub_department: { name_ar: departments.find(d => d.id === r.sub_department_id)?.name_ar || '-' },
                economy_actual_department_name: r.economy_actual_department_id
                    ? (departments.find(d => d.id === r.economy_actual_department_id)?.name_ar || '-')
                    : null
            }));

            // OPTIMIZED: Batch fetch ALL user names in ONE API call
            if (viewAll && data.length > 0) {
                const userIds = data.map(r => r.created_by).filter(id => id);
                if (userIds.length > 0) {
                    const userNames = await fetchUserNamesBatch(userIds);
                    for (let i = 0; i < data.length; i++) {
                        data[i].created_by_name = userNames[data[i].created_by] || 'غير معروف';
                    }
                }
            }

            const container = document.getElementById('revenueReportResults');
            if (!container) return;

            if (data.length === 0) {
                return;
            }

            // Store data globally so search filter can access it
            window._revenueEntriesData    = data;
            window._revenueEntriesViewAll = viewAll;
            window._revenueEntriesUserId  = userId;
            window._revenueEntriesIsAdmin = adminUser;

            const tableHtml = generateRevenueTableWithSearch(data, viewAll, userId, adminUser);
            container.innerHTML = tableHtml;
            window._revenueReportMode = false; // list is what's on screen now

        } catch(e) {
            console.error('Error loading revenue entries:', e);
        }
    }

    // Filter entries table by national ID, patient name, decree number, or department.
    // Uses data-search / data-revenue attributes on each <tr> for show/hide — no HTML
    // rebuild on every keystroke, so no TypeError from null total_value.
    function filterRevenueEntries() {
        const term = (document.getElementById('revenueEntrySearch')?.value || '').trim().toLowerCase();
        const data = window._revenueEntriesData || [];

        // Collect all searchable rows from EITHER the regular list OR the report content
        const allRows = Array.from(
            document.querySelectorAll(
                '#revenueEntriesTbody tr[data-search], #revenueReportContent tr[data-search]'
            )
        );

        if (!allRows.length) {
            // No rows stamped with data-search yet — table not rendered or is stale
            if (!window._revenueReportMode) loadRevenueEntriesList();
            return;
        }

        let visibleCount = 0, visibleRevenue = 0;

        allRows.forEach(row => {
            const haystack = row.getAttribute('data-search') || '';
            const matches  = !term || haystack.includes(term);
            row.style.display = matches ? '' : 'none';
            if (matches) {
                visibleCount++;
                visibleRevenue += parseFloat(row.getAttribute('data-revenue') || '0') || 0;
            }
        });

        // Update summary strip
        const summary = document.getElementById('revenueEntriesSummary');
        if (summary) {
            const viewAll = window._revenueEntriesViewAll || window._revenueReportViewAll;
            if (term) {
                summary.innerHTML =
                    `<strong>نتائج البحث:</strong> ${visibleCount} إدخال — إجمالي: <strong>${Math.round(visibleRevenue).toLocaleString()} ج.م</strong>`;
            } else {
                const total = data.reduce((s, r) => s + (r.total_value || 0), 0);
                const label = viewAll ? 'إجمالي الإيرادات' : 'إجمالي إيراداتك';
                summary.innerHTML =
                    `<strong>${label}:</strong> ${total.toLocaleString()} ج.م &nbsp;|&nbsp; <strong>عدد الإدخالات:</strong> ${allRows.length}`;
            }
        }
    }

    function generateRevenueTableWithSearch(data, viewAll, userId, adminUser) {
        const totalRevenue = data.reduce((sum, r) => sum + r.total_value, 0);

        return `
            <!-- Search bar -->
            <div class="mb-3 flex flex-wrap gap-2 items-center">
                <div class="flex-1 min-w-[200px] relative">
                    <input type="text" id="revenueEntrySearch"
                           placeholder="🔍  بحث بالاسم، الرقم القومي، أو رقم القرار..."
                           class="w-full p-2 pl-8 border rounded-lg text-sm focus:ring-2 focus:ring-blue-300"
                           oninput="filterRevenueEntries()">
                </div>
                <div id="revenueEntriesSummary"
                     class="text-sm bg-blue-50 border border-blue-200 rounded-lg px-3 py-2 whitespace-nowrap">
                    <strong>${viewAll ? 'إجمالي الإيرادات:' : 'إجمالي إيراداتك:'}</strong> ${totalRevenue.toLocaleString()} ج.م
                    &nbsp;|&nbsp; <strong>عدد الإدخالات:</strong> ${data.length}
                </div>
            </div>
            ${adminUser ? `<div class="mb-2 px-3 py-1.5 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700 font-semibold">
                🔐 وضع المدير العام — صلاحية الحذف مفعّلة لحسابك فقط
            </div>` : ''}
            <!-- Table -->
            <div class="overflow-x-auto">
            <table class="w-full text-sm border">
                <thead class="bg-gray-100 sticky top-0">
                    <tr>
                        <th class="p-2 border">التاريخ</th>
                        <th class="p-2 border">رقم القرار</th>
                        <th class="p-2 border">المريض</th>
                        <th class="p-2 border">الرقم القومي</th>
                        <th class="p-2 border">القسم الرئيسي</th>
                        <th class="p-2 border">القسم الفرعي</th>
                        <th class="p-2 border">الفئة المالية</th>
                        <th class="p-2 border">نوع الخدمة</th>
                        <th class="p-2 border">نوع الورم</th>
                        <th class="p-2 border">المتعاقد</th>
                        <th class="p-2 border">القيمة</th>
                        ${viewAll ? '<th class="p-2 border">تم بواسطة</th>' : ''}
                        <th class="p-2 border">إجراءات</th>
                    </tr>
                </thead>
                <tbody id="revenueEntriesTbody">
                    ${renderRevenueRows(data, viewAll, userId, adminUser)}
                </tbody>
                <tfoot class="bg-gray-100 font-bold">
                    <tr>
                        <td colspan="9" class="p-2 border text-right">الإجمالي</td>
                        <td class="p-2 border">${totalRevenue.toLocaleString()} ج.م</td>
                        ${viewAll ? '<td class="p-2 border"></td>' : ''}
                        <td class="p-2 border"></td>
                    </tr>
                </tfoot>
            </table>
            </div>
        `;
    }

    // Task 3 (table display): maps a decree_tumor_type code to its Arabic
    // label using the same DECREE_TUMOR_TYPES list the entry-form dropdown
    // uses, so the column always matches what was actually picked. Falls
    // back to the free-text decree_tumor_type_custom (older/edge-case rows)
    // and then to '-' when neither is set.
    function tumorTypeLabelForRow(r) {
        if (!r.decree_tumor_type) return r.decree_tumor_type_custom || '-';
        return DECREE_TUMOR_TYPES.find(([code]) => code === r.decree_tumor_type)?.[1]
            || r.decree_tumor_type_custom
            || r.decree_tumor_type;
    }

    function renderRevenueRows(data, viewAll, userId, adminUser) {
        if (data.length === 0) {
            const cols = 12 + (viewAll ? 1 : 0);
            return `<tr><td colspan="${cols}" class="p-4 text-center text-gray-400">لا توجد نتائج تطابق البحث</td></tr>`;
        }
        return data.map(r => {
            // Edit: own entry always; admin/manager can edit any
            const canEdit   = viewAll || (userId && r.created_by === userId);
            // Delete: admin ONLY — no one else regardless of viewAll or ownership
            const canDelete = adminUser;
            const isCross   = r.department_id !== r.sub_department_id;
            const rowBg     = r.total_value === 0 ? 'bg-purple-50' : isCross ? 'bg-orange-50' : '';
            const searchKey = [r.patients?.name, String(r.patients?.national_id || ''), r.decree_number, r.main_department?.name_ar, r.sub_department?.name_ar].filter(Boolean).join(' ').toLowerCase();
            const svcType   = r.service_type ? (r.service_type === 'أخرى' ? `أخرى (${r.service_type_other || '-'})` : r.service_type) : '-';
            const tumorType = tumorTypeLabelForRow(r);
            return `
            <tr class="border-b hover:bg-gray-50 ${rowBg}" data-search="${searchKey.replace(/"/g,'&quot;')}" data-revenue="${r.total_value || 0}">
                <td class="p-2 border">${r.revenue_date}</td>
                <td class="p-2 border font-mono text-xs">${r.decree_number || '-'}</td>
                <td class="p-2 border">${r.patients?.name || '-'}</td>
                <td class="p-2 border font-mono text-xs">${r.patients?.national_id || '-'}</td>
                <td class="p-2 border text-xs">${r.main_department?.name_ar || '-'}${r.economy_actual_department_name ? `<div class="mt-0.5 text-sky-700 bg-sky-50 border border-sky-200 rounded px-1 inline-block">📍 ${r.economy_actual_department_name}</div>` : ''}</td>
                <td class="p-2 border text-xs ${isCross ? 'text-orange-700 font-semibold' : ''}">${r.sub_department?.name_ar || '-'}</td>
                <td class="p-2 border text-xs">${r.financial_categories?.category_name || '-'}</td>
                <td class="p-2 border text-xs ${r.service_type === 'دواء' ? 'text-teal-700 font-semibold' : ''}">${svcType}</td>
                <td class="p-2 border text-xs">${tumorType}</td>
                <td class="p-2 border text-xs">${r.contractor_name || '-'}</td>
                <td class="p-2 border font-semibold ${(r.total_value || 0) === 0 ? 'text-purple-600' : ''}">${(r.total_value || 0).toLocaleString()} ج.م</td>
                ${viewAll ? `<td class="p-2 border text-xs">${r.created_by_name || 'غير معروف'}</td>` : ''}
                <td class="p-2 border whitespace-nowrap">
                    ${canEdit ? `<button onclick="editRevenueEntry(${r.id})" class="text-blue-500 hover:text-blue-700 text-xs px-1.5 py-0.5 border border-blue-300 rounded hover:bg-blue-50"><i class="ri-edit-line"></i> تعديل</button>` : ''}
                    ${canDelete ? `<button onclick="deleteRevenueEntry(${r.id})" class="text-red-500 hover:text-red-700 text-xs px-1.5 py-0.5 border border-red-300 rounded hover:bg-red-50 mr-1"><i class="ri-delete-bin-line"></i> حذف</button>` : ''}
                </td>
            </tr>`;
        }).join('');
    }

    // Search patients with debounce for large database
    async function searchPatientsForRevenue() {
        const searchTerm = document.getElementById('revenuePatientSearch').value.trim();
        const dropdown = document.getElementById('revenuePatientDropdown');

        if (searchTerm.length < 2) {
            dropdown.classList.add('hidden');
            return;
        }

        const SUPABASE_URL = 'https://qayhkvtgkflxvlhstiuz.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};

        if (patientSearchTimeout) clearTimeout(patientSearchTimeout);

        patientSearchTimeout = setTimeout(async () => {
            try {
                const response = await axios.get(
                    `${SUPABASE_URL}/rest/v1/patients?select=id,name,national_id,patient_file_number&or=(name.ilike.%25${encodeURIComponent(searchTerm)}%25,national_id.ilike.%25${encodeURIComponent(searchTerm)}%25,patient_file_number.ilike.%25${encodeURIComponent(searchTerm)}%25)&limit=50&order=name.asc`,
                    { headers: headers }
                );

                const results = response.data;

                if (results.length > 0) {
                    dropdown.innerHTML = results.map(p => `
                        <div class="dropdown-item p-3 border-b cursor-pointer hover:bg-gray-100" 
                             onclick="selectPatientForRevenue(${p.id}, '${p.name.replace(/'/g, "\\'")}', '${p.national_id}')">
                            <div class="font-semibold">${p.name}</div>
                            <div class="text-sm text-gray-600">📄 ${p.national_id} ${p.patient_file_number ? '| ملف: ' + p.patient_file_number : ''}</div>
                        </div>
                    `).join('');
                    dropdown.classList.remove('hidden');
                } else {
                    dropdown.innerHTML = '<div class="dropdown-item p-3 text-gray-500">❌ لا توجد نتائج تطابق البحث</div>';
                    dropdown.classList.remove('hidden');
                }
            } catch(e) {
                console.error('Search error:', e);
                dropdown.innerHTML = '<div class="dropdown-item p-3 text-red-500">خطأ في البحث</div>';
                dropdown.classList.remove('hidden');
            }
        }, 300);
    }

    function selectPatientForRevenue(id, name, nationalId) {
        document.getElementById('revenuePatientSearch').value = `${name} (${nationalId})`;
        document.getElementById('revenuePatientId').value = id;
        document.getElementById('revenuePatientDropdown').classList.add('hidden');
        updatePatientCrossBalance();
    }

    // Edit revenue entry
    async function editRevenueEntry(id) {
        const SUPABASE_URL = 'https://qayhkvtgkflxvlhstiuz.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};

        try {
            const response = await axios.get(
                `${SUPABASE_URL}/rest/v1/revenue_entries?select=*,patients(id,name,national_id)&id=eq.${id}`,
                { headers: headers }
            );

            if (response.data && response.data.length > 0) {
                let entry = response.data[0];
                let linkedEntry = null;

                // ── If this entry is part of a linked direct/cross pair (one of
                //    the 3 cross-revenue departments), fetch its linked partner
                //    too and normalize so `entry` = the direct row (main=sub)
                //    and `linkedEntry` = the cross-tracking row. ──────────────
                if (entry.linked_entry_id) {
                    const linkedRes = await axios.get(
                        `${SUPABASE_URL}/rest/v1/revenue_entries?select=*&id=eq.${entry.linked_entry_id}`,
                        { headers }
                    );
                    linkedEntry = (linkedRes.data && linkedRes.data[0]) || null;

                    if (linkedEntry && entry.department_id !== entry.sub_department_id) {
                        // The row that was clicked is actually the CROSS row —
                        // swap so `entry` always ends up as the direct row.
                        const tmp = entry;
                        entry = linkedEntry;
                        linkedEntry = tmp;
                    }
                }

                editingRevenueId = entry.id;
                editingLinkedCrossId = linkedEntry ? linkedEntry.id : null;
                editingOriginalRevenueDate = entry.revenue_date; // baseline for the "unchanged old date" exception in validateRevenueDate
                editingDecreeCaseId = entry.decree_request_case_id || null;
                editingLegacyDecree = !!entry.needs_decree_renewal && !entry.decree_treatment_plan_id && !entry.decree_request_case_id;

                document.getElementById('revenuePatientId').value = entry.patient_id;
                document.getElementById('revenuePatientSearch').value = `${entry.patients?.name} (${entry.patients?.national_id})`;
                document.getElementById('revenueDecreeNumber').value = entry.decree_number || '';
                const editPrescriptionRef = document.getElementById('revenueEconomyPrescriptionNumber');
                if (editPrescriptionRef) {
                    editPrescriptionRef.value = entry.economy_prescription_number || '';
                    document.getElementById('revenueEconomyPrescriptionNumberBox')
                        ?.classList.toggle('hidden', !entry.economy_prescription_number);
                }
                document.getElementById('revenueDate').value = entry.revenue_date;
                // Editing an older (but legitimately-dated) entry: relax the
                // picker's min so its existing date doesn't show as
                // out-of-range. validateRevenueDate() still allows this only
                // because the date is unchanged; picking a NEW past-month
                // date is still rejected on save.
                {
                    const dInput = document.getElementById('revenueDate');
                    if (dInput) {
                        dInput.min = entry.revenue_date < minAllowedRevenueDateISO() ? entry.revenue_date : minAllowedRevenueDateISO();
                        dInput.max = todayISO();
                    }
                }
                document.getElementById('revenueDepartment').value = entry.department_id;
                onMainDeptChange(); // shows/hides providing-dept & service-type sections for this dept
                document.getElementById('revenueFinancialCategory').value = entry.financial_category_id;
                document.getElementById('revenueValue').value = entry.total_value;
                document.getElementById('revenueNotes').value = entry.notes || '';

                // Restore service-type selection if this entry has one and the
                // section is applicable for its department. This also derives
                // the providing-department field for normal cross-revenue
                // departments, AND the economy actual-department field for
                // Economy (see onServiceTypeChange) — prefer the entry's own
                // economy_actual_department_id as the fallback source of
                // truth (falling back to a legacy linked entry's department
                // only if that's absent), so a value outside the current
                // mapping still displays correctly instead of showing blank.
                if (entry.service_type && !document.getElementById('serviceTypeSection').classList.contains('hidden')) {
                    document.getElementById('revenueServiceType').value = entry.service_type;
                    onServiceTypeChange(entry.economy_actual_department_id || (linkedEntry ? linkedEntry.department_id : undefined));
                    if (entry.service_type === 'أخرى') {
                        document.getElementById('revenueServiceTypeOther').value = entry.service_type_other || '';
                    }
                }

                // Fee-type Economy entries (إقامة / أتعاب طبيب / etc.) have no
                // service_type mapping and no visible dropdown — but if this
                // legacy entry was tagged to a REAL department (not Economy
                // itself) despite being a fee-type, still surface it so it's
                // not silently lost on save.
                if (!entry.service_type && entry.economy_actual_department_id
                    && entry.economy_actual_department_id !== entry.department_id) {
                    onServiceTypeChange(entry.economy_actual_department_id);
                }

                // Restore decree-renewal answer if this entry's dept requires it
                if (!document.getElementById('revenueDecreeRenewalSection').classList.contains('hidden') && entry.needs_decree_renewal !== null && entry.needs_decree_renewal !== undefined) {
                    const needSel = document.getElementById('revenueNeedsDecreeRenewal');
                    if (needSel) needSel.value = entry.needs_decree_renewal ? 'نعم' : 'لا';
                    onNeedsDecreeRenewalChange();
                    if (entry.needs_decree_renewal && entry.decree_renewal_name) {
                        document.getElementById('revenueDecreeRenewalName').value = entry.decree_renewal_name;
                    }
                    // Restore both structured choices (cancer type + plan).
                    if (entry.needs_decree_renewal && entry.decree_treatment_plan_id) {
                        await _restoreDecreeStructuredFromEntry(entry);
                    }
                }

                // Restore contractor selection for Satellite Daycare entries
                if (!document.getElementById('revenueContractorSection').classList.contains('hidden') && entry.contractor_name) {
                    const contractorSel = document.getElementById('revenueContractorName');
                    if (contractorSel) contractorSel.value = entry.contractor_name;
                }

                document.getElementById('editModeIndicator').classList.remove('hidden');
                document.getElementById('saveRevenueBtn').innerHTML = '<i class="ri-save-line"></i> تحديث الإيراد';
                document.getElementById('cancelEditBtn').classList.remove('hidden');

                document.getElementById('revenueSection').scrollIntoView({ behavior: 'smooth' });

                window.showToast(
                    linkedEntry ? 'يمكنك الآن تعديل الإيراد — سيتم تحديث القيدين المرتبطين معاً' : 'يمكنك الآن تعديل البيانات',
                    'info'
                );
            }
        } catch(e) {
            console.error('Error loading entry for edit:', e);
            window.showToast('خطأ في تحميل البيانات للتعديل', 'error');
        }
    }

    // Delete revenue entry (own entries for staff; any entry for admin/manager)
    async function deleteRevenueEntry(id) {
        // ── Admin-only guard ──────────────────────────────────────────────────
        const admin = await isAdminUser();
        if (!admin) {
            window.showToast('❌ الحذف مخصص للمدير العام فقط — ليس لديك صلاحية هذه العملية', 'error');
            return;
        }

        const reason = prompt('⚠️ سيتم حذف هذا الإيراد نهائياً وأرشفته في سجل الحذف.\nيمكنك إضافة سبب الحذف (اختياري):');
        if (reason === null) return; // user pressed Cancel on the prompt itself

        const SUPABASE_URL = 'https://qayhkvtgkflxvlhstiuz.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};

        try {
            // ── Step 1: fetch the full live entry so we archive everything ──────
            const fetchRes = await axios.get(
                `${SUPABASE_URL}/rest/v1/revenue_entries?id=eq.${id}&select=*,patients(name)`,
                { headers }
            );
            const entry = fetchRes.data && fetchRes.data[0];
            if (!entry) {
                window.showToast('لم يتم العثور على الإيراد (ربما تم حذفه بالفعل)', 'error');
                loadRevenueEntriesList();
                return;
            }

            // ── Step 1b: if this entry is one half of a linked direct/cross pair
            //    (one of the 3 cross-revenue departments), fetch its partner too
            //    so both rows get archived and deleted together — never leaving
            //    an orphaned cross-tracking row behind. ─────────────────────────
            let linkedEntry = null;
            if (entry.linked_entry_id) {
                const linkedRes = await axios.get(
                    `${SUPABASE_URL}/rest/v1/revenue_entries?id=eq.${entry.linked_entry_id}&select=*,patients(name)`,
                    { headers }
                );
                linkedEntry = (linkedRes.data && linkedRes.data[0]) || null;
            }
            const rowsToDelete = linkedEntry ? [entry, linkedEntry] : [entry];

            if (linkedEntry) {
                const confirmPair = confirm(
                    'هذا الإيراد مرتبط بقيد تتبع متقاطع آخر (إيراد مباشر + خدمة متقاطعة لنفس العملية).\n' +
                    'سيتم حذف القيدين معاً للحفاظ على تطابق البيانات. هل تريد المتابعة؟'
                );
                if (!confirmPair) return;
            }

            // ── Step 2: identify who is deleting it ──────────────────────────────
            const deleterId = getCurrentUserId();
            const deleterName = window.currentUserProfile?.full_name
                || window.currentUser?.user?.email?.split('@')[0]
                || 'غير معروف';

            // ── Step 3: write the audit/archive row(s) BEFORE deleting the live
            //    one(s). All rows are archived first; only if every archive
            //    insert succeeds do we proceed to delete the live rows. ─────────
            for (const row of rowsToDelete) {
                const archiveRow = {
                    original_id: row.id,
                    entry_snapshot: row,
                    revenue_date: row.revenue_date,
                    total_value: row.total_value,
                    patient_id: row.patient_id,
                    patient_name: row.patients?.name || null,
                    department_id: row.department_id,
                    sub_department_id: row.sub_department_id,
                    decree_number: row.decree_number || null,
                    notes: row.notes || null,
                    deleted_by: deleterId,
                    deleted_by_name: deleterName,
                    deletion_reason: reason || null
                };

                await axios.post(
                    `${SUPABASE_URL}/rest/v1/revenue_entries_deleted`,
                    archiveRow,
                    { headers: { ...headers, Prefer: 'return=minimal' } }
                );
            }

            // ── Step 4: break the mutual linked_entry_id reference FIRST ─────────
            //    The direct/cross pair points at each other via linked_entry_id.
            //    Deleting either row while the other still references it violates
            //    the revenue_entries_linked_entry_id_fkey constraint (23503).
            //    Nulling both sides out first removes the reference cleanly so the
            //    deletes below never hit that constraint, regardless of order.
            if (linkedEntry) {
                for (const row of rowsToDelete) {
                    await axios.patch(
                        `${SUPABASE_URL}/rest/v1/revenue_entries?id=eq.${row.id}`,
                        { linked_entry_id: null },
                        { headers: { ...headers, Prefer: 'return=minimal' } }
                    );
                }
            }

            // ── Step 5: only now delete the live entry/entries ───────────────────
            for (const row of rowsToDelete) {
                await axios.delete(`${SUPABASE_URL}/rest/v1/revenue_entries?id=eq.${row.id}`, { headers });
            }

            window.showToast(
                linkedEntry ? '✅ تم حذف القيدين المرتبطين وحفظ نسخة منهما في سجل الحذف' : '✅ تم حذف الإيراد وحفظ نسخة منه في سجل الحذف',
                'success'
            );
            // Refresh whichever view is currently on screen — the entries list
            // and the filtered report share the same results container, so
            // always calling loadRevenueEntriesList() here would silently drop
            // any active report filters (date range / dept / user / category).
            if (window._revenueReportMode) {
                generateRevenueReport();
            } else {
                loadRevenueEntriesList();
            }
            loadTodayStats();
        } catch(e) {
            console.error('Error deleting entry:', e);
            // If an archive insert failed, we deliberately never reach the
            // axios.delete calls above, so the live entry/entries are safe.
            window.showToast('⚠️ تعذر حذف الإيراد — لم يتم الحذف حفاظاً على سجل الإيرادات', 'error');
        }
    }

    // View / browse deleted revenue entries (admin only)
    async function loadDeletedRevenueEntries(limit = 200) {
        const admin = await isAdminUser();
        if (!admin) {
            window.showToast('❌ سجل الحذف مخصص للمدير العام فقط', 'error');
            return [];
        }

        const SUPABASE_URL = 'https://qayhkvtgkflxvlhstiuz.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};

        try {
            const res = await axios.get(
                `${SUPABASE_URL}/rest/v1/revenue_entries_deleted?select=*&order=deleted_at.desc&limit=${limit}`,
                { headers }
            );
            return res.data || [];
        } catch(e) {
            console.error('Error loading deleted revenue entries:', e);
            window.showToast('خطأ في تحميل سجل الحذف', 'error');
            return [];
        }
    }

    // Cancel edit
    function cancelEditRevenue() {
        editingRevenueId = null;
        editingLinkedCrossId = null;
        editingOriginalRevenueDate = null;
        editingDecreeCaseId = null;
        editingLegacyDecree = false;
        clearRevenueForm();
        document.getElementById('editModeIndicator').classList.add('hidden');
        document.getElementById('saveRevenueBtn').innerHTML = '<i class="ri-save-line"></i> تسجيل الإيراد';
        document.getElementById('cancelEditBtn').classList.add('hidden');
        loadRevenueEntriesList();
    }

    // ── Cross-revenue dept detection ──────────────────────────────────────────
    function isCrossRevenueDept(deptName) {
        if (!deptName) return false;
        return CROSS_REVENUE_DEPT_KEYWORDS.some(kw => deptName.includes(kw));
    }

    // ── Called when main dept changes ─────────────────────────────────────────
    function onMainDeptChange() {
        const mainId  = document.getElementById('revenueDepartment').value;
        const dept    = departments.find(d => d.id === parseInt(mainId));

        // Sub department is ALWAYS locked to the main department — there is no
        // manual cross-department entry left anywhere in the system. For the 3
        // cross-revenue depts, the actual cross-tracking row is generated
        // automatically from the "providing department" field below.
        const subSelect = document.getElementById('revenueSubDepartment');
        if (mainId) {
            subSelect.innerHTML = `<option value="${mainId}">${dept ? dept.name_ar : ''}</option>`;
            subSelect.value = mainId;
        } else {
            subSelect.innerHTML = '<option value="">اختر القسم الرئيسي أولاً</option>';
        }

        const valueSection = document.getElementById('revenueValueContainer');
        valueSection.querySelector('label').textContent = 'قيمة الإيراد (ج.م) *';

        // ── Providing-department section: reset here on every main-dept change.
        //    It is NOT tied to which main department was picked anymore — it's
        //    re-derived from the selected service type below (onServiceTypeChange),
        //    since a change of main dept can flip whether the mapped providing
        //    dept counts as "the same" (direct) or "different" (cross-tracked).
        const providingSection = document.getElementById('providingDepartmentSection');
        if (providingSection) {
            providingSection.classList.add('hidden');
            const psel = document.getElementById('revenueProvidingDept');
            if (psel) { psel.value = ''; psel.disabled = false; }
        }

        // ── Service-type dropdown: for all mixed-service departments,
        //    including the 3 cross-revenue departments (mandatory for them). ──
        const serviceTypeSection = document.getElementById('serviceTypeSection');
        const needsServiceType   = dept && isServiceTypeDept(dept.name_ar, dept.id);
        if (serviceTypeSection) {
            if (needsServiceType) {
                serviceTypeSection.classList.remove('hidden');
            } else {
                serviceTypeSection.classList.add('hidden');
                const sel = document.getElementById('revenueServiceType');
                const oth = document.getElementById('revenueServiceTypeOther');
                if (sel) sel.value = '';
                if (oth) { oth.value = ''; oth.classList.add('hidden'); }
            }
        }

        // ── Economy actual-department tracker: visibility & content are now
        //    driven entirely by the selected SERVICE TYPE, exactly like
        //    providingDepartmentSection (see onServiceTypeChange, called at
        //    the bottom of this function). Just reset it here on every
        //    main-dept change.
        const economySection = document.getElementById('economyActualDeptSection');
        if (economySection) {
            economySection.classList.add('hidden');
            const econSel = document.getElementById('revenueEconomyActualDept');
            if (econSel) { econSel.value = ''; econSel.disabled = false; econSel.classList.remove('bg-gray-100', 'text-gray-500'); }
        }

        // ── Decree-renewal question: only for داي كير / صيدلية الخارجي /
        //    الطوارئ / المعمل (matched by department ID, see DECREE_RENEWAL_DEPT_IDS). ──
        const revenueDecreeRenewalQuestion = document.getElementById('revenueDecreeRenewalSection');
        const needsDecreeRenewalQuestion = dept && isDecreeRenewalDept(dept.id);
        if (revenueDecreeRenewalQuestion) {
            if (needsDecreeRenewalQuestion) {
                revenueDecreeRenewalQuestion.classList.remove('hidden');
            } else {
                revenueDecreeRenewalQuestion.classList.add('hidden');
                const needSel = document.getElementById('revenueNeedsDecreeRenewal');
                if (needSel) needSel.value = '';
                document.getElementById('revenueDecreeRenewalNameBox')?.classList.add('hidden');
                const nameInput = document.getElementById('revenueDecreeRenewalName');
                if (nameInput) nameInput.value = '';
                document.getElementById('revenueDecreeRenewalNameDropdown')?.classList.add('hidden');
                _clearDecreeStructuredState();
            }
        }

        // ── Contractor field: only for Satellite Daycare. ────────────────────
        const contractorSection = document.getElementById('revenueContractorSection');
        const needsContractor   = isSatelliteDaycareDept(dept);
        if (contractorSection) {
            if (needsContractor) {
                contractorSection.classList.remove('hidden');
            } else {
                contractorSection.classList.add('hidden');
                const cSel = document.getElementById('revenueContractorName');
                if (cSel) cSel.value = '';
            }
        }

        updatePatientCrossBalance();

        // Re-evaluate the providing department for whatever service type is
        // (still) selected now that the main department may have changed.
        onServiceTypeChange();
    }

    // ── Called when the "needs decree renewal?" dropdown changes ──────────────
    function onNeedsDecreeRenewalChange() {
        const val = document.getElementById('revenueNeedsDecreeRenewal')?.value;
        // Fix (Task 3 wiring bug): revenueDecreeRenewalNameBox is the OLD
        // free-text "اكتب اسم القرار..." box. It predates the structured
        // tumor-type + plan-search flow below and was never removed when
        // that flow was added — so users were seeing 3 boxes (legacy name +
        // tumor type + plan search) instead of the intended 2. It now stays
        // permanently hidden; the underlying #revenueDecreeRenewalName input
        // is NOT removed from the DOM (other code paths, and
        // decree-renewal-patient-tracker.js's decree_renewal_name column,
        // still read/write it), it's just never shown to the user again.
        // selectRevenuePlan() below auto-fills its value from the chosen
        // plan, so validation and backward-compat data both still work.
        const nameBox = document.getElementById('revenueDecreeRenewalNameBox');
        const structuredBox = document.getElementById('revenueDecreeStructuredBox');
        if (val === 'نعم') {
            // Task 3: show structured decree request fields and populate tumor type dropdown.
            if (structuredBox) {
                structuredBox.classList.remove('hidden');
                populateRevenueTumorTypeDropdown();
            }
        } else {
            nameBox?.classList.add('hidden');
            const nameInput = document.getElementById('revenueDecreeRenewalName');
            if (nameInput) nameInput.value = '';
            document.getElementById('revenueDecreeRenewalNameDropdown')?.classList.add('hidden');
            // Task 3: hide and reset structured fields.
            if (structuredBox) structuredBox.classList.add('hidden');
            _clearDecreeStructuredState();
        }
    }

    // ── Searchable decree-name combobox ────────────────────────────────────────
    // Filters DECREE_RENEWAL_NAMES against whatever the user has typed so far
    // and renders the matches as clickable suggestions. The input's own text
    // is always what actually gets saved, so typing a name not in the list is
    // perfectly valid — the dropdown is purely a convenience.
    function filterDecreeRenewalNames() {
        const input    = document.getElementById('revenueDecreeRenewalName');
        const dropdown = document.getElementById('revenueDecreeRenewalNameDropdown');
        if (!input || !dropdown) return;

        const query = input.value.trim().toLowerCase();
        const matches = query
            ? DECREE_RENEWAL_NAMES.filter(n => n.toLowerCase().includes(query))
            : DECREE_RENEWAL_NAMES;

        if (matches.length === 0) {
            dropdown.innerHTML = `<div class="p-2 text-sm text-gray-400">لا توجد نتائج مطابقة — يمكنك كتابة الاسم يدوياً</div>`;
        } else {
            dropdown.innerHTML = matches.map(n => `
                <div class="p-2 text-sm hover:bg-rose-50 cursor-pointer border-b last:border-b-0"
                     onclick="selectDecreeRenewalName('${n.replace(/'/g, "\\'")}')">${n}</div>
            `).join('');
        }
        dropdown.classList.remove('hidden');
    }

    function selectDecreeRenewalName(name) {
        const input = document.getElementById('revenueDecreeRenewalName');
        if (input) input.value = name;
        document.getElementById('revenueDecreeRenewalNameDropdown')?.classList.add('hidden');
    }

    // ── Structured decree request helpers ─────────────────────────────────────
    // Exactly two choices: (1) cancer type = a raw catalog cancer_type_group
    // (the same list the decree-requests module's first dropdown shows),
    // (2) treatment plan from that cancer type. Category, MDT text, medical
    // report text and the tumor code are read from the plan / derived from the
    // cancer type — never typed here.

    // Cached plan catalog, loaded lazily the first time the box is opened.
    // Only columns that decree-request-entry.js / smc-submissions.js also read.
    let _revenuePlanCatalog = null;
    async function _ensureRevenuePlanCatalog() {
        if (_revenuePlanCatalog) return _revenuePlanCatalog;
        const SUPABASE_URL = 'https://qayhkvtgkflxvlhstiuz.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        try {
            // Paginate with the Range header — the catalog is well past the
            // 1000-row server cap (same reason decree-request-entry.js pages).
            const cols = 'id,reception_display_name,cancer_type_group,default_request_category,'
                + 'diagnosis_required,diagnosis_codes,diagnosis_names,'
                + 'mdt_treatment_plan_text,medical_report_treatment_plan_text';
            let offset = 0, rows = [];
            for (;;) {
                const res = await axios.get(
                    `${SUPABASE_URL}/rest/v1/decree_treatment_plans?select=${cols}&is_active=eq.true&order=frequency_rank.asc,reception_display_name.asc`,
                    { headers: { ...headers, 'Range-Unit': 'items', Range: `${offset}-${offset + 999}` } }
                );
                const page = res.data || [];
                rows = rows.concat(page);
                const cr = res.headers?.['content-range'];
                const total = cr && cr.includes('/') ? Number(cr.split('/')[1]) : null;
                if (page.length < 1000) break;
                if (total && rows.length >= total) break;
                offset += 1000;
                if (offset > 50000) break;
            }
            _revenuePlanCatalog = rows;
        } catch (e) {
            console.error('Error loading decree plan catalog for revenue module:', e);
            _revenuePlanCatalog = null; // don't cache a failure — retry next time the box is used
            return [];
        }
        return _revenuePlanCatalog;
    }

    function _getSelectedRevenuePlan() {
        if (!_decreeStructuredPlanId || !_revenuePlanCatalog) return null;
        return _revenuePlanCatalog.find(p => Number(p.id) === Number(_decreeStructuredPlanId)) || null;
    }

    // Postgres arrays normally arrive as JSON arrays; tolerate a "{a,b}" string too.
    function _decreeAsArray(v) {
        if (Array.isArray(v)) return v;
        if (typeof v === 'string' && v.startsWith('{') && v.endsWith('}')) {
            return v.slice(1, -1).split(',').map(x => x.replace(/^"|"$/g, '').trim()).filter(Boolean);
        }
        return [];
    }

    // Choice #1 dropdown: every distinct raw cancer_type_group in the catalog.
    async function populateRevenueTumorTypeDropdown() {
        const sel = document.getElementById('revenueDecreeTumorType');
        if (!sel) return;
        const catalog = await _ensureRevenuePlanCatalog();
        const groups = [...new Set(catalog.map(p => p.cancer_type_group).filter(isAllowedDecreeCancerGroup))]
            .sort((a, b) => a.localeCompare(b, 'ar'));
        if (sel.options.length - 1 === groups.length) return; // already populated
        const keep = _decreeStructuredCancerGroup;
        sel.innerHTML = '';
        const first = document.createElement('option');
        first.value = ''; first.textContent = 'اختر نوع السرطان';
        sel.appendChild(first);
        groups.forEach(g => {
            const opt = document.createElement('option');
            opt.value = g; opt.textContent = g;
            sel.appendChild(opt);
        });
        if (keep && groups.includes(keep)) sel.value = keep;
    }

    // Cancer type changed: derive the tumor code exactly like the decree
    // module does, reset the plan choice, reveal the plan picker.
    function onRevenueTumorTypeChange() {
        const sel = document.getElementById('revenueDecreeTumorType');
        const planBox = document.getElementById('revenueDecreePlanBox');
        const group = sel?.value || '';
        _decreeStructuredCancerGroup = group;
        _decreeStructuredTumorType = group && isAllowedDecreeCancerGroup(group)
            ? deriveDecreeTumorFromCancerGroup(group).tumorType : '';
        _decreeStructuredPlanId = null;
        _decreeStructuredPlanName = '';
        const planInput = document.getElementById('revenueDecreePlanSearch');
        if (planInput) planInput.value = '';
        const nameInput = document.getElementById('revenueDecreeRenewalName');
        if (nameInput) nameInput.value = '';
        document.getElementById('revenueDecreePlanSelected')?.classList.add('hidden');
        document.getElementById('revenueDecreePlanDropdown')?.classList.add('hidden');
        if (planBox) planBox.classList.toggle('hidden', !group);
    }

    // Choice #2: ONLY the catalog plans of the chosen cancer type, narrowed by
    // what's typed. There is no search outside the chosen cancer type and no
    // way to type a plan of your own — the plan's cancer type therefore always
    // equals the cancer type chosen above.
    async function filterRevenuePlanSearch() {
        const input = document.getElementById('revenueDecreePlanSearch');
        const dropdown = document.getElementById('revenueDecreePlanDropdown');
        if (!input || !dropdown) return;
        const query = input.value.trim().toLowerCase();
        const catalog = await _ensureRevenuePlanCatalog();
        const group = _decreeStructuredCancerGroup;
        let list = catalog.filter(p => p.cancer_type_group === group);
        if (query.length >= 2) list = list.filter(p => (p.reception_display_name || '').toLowerCase().includes(query));
        if (!list.length) {
            dropdown.innerHTML = '<div class="p-2 text-sm text-gray-400">لا توجد نتائج ضمن هذا النوع — اختر من القائمة فقط</div>';
            dropdown.classList.remove('hidden');
            return;
        }
        const esc = v => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        dropdown.innerHTML = list.slice(0, 50).map(p => `
            <div class="p-2 text-sm hover:bg-indigo-50 cursor-pointer border-b last:border-b-0"
                 onclick="selectRevenuePlan(${Number(p.id)})">
                ${esc(p.reception_display_name || '-')}
                <span class="text-xs text-gray-400 mr-1">(${esc(decreeCategoryLabel(p.default_request_category))})</span>
                ${p.diagnosis_required ? '<span class="text-xs text-amber-600 mr-1">⚠ كود تشخيص</span>' : ''}
            </div>`).join('');
        dropdown.classList.remove('hidden');
    }

    function selectRevenuePlan(planId) {
        const plan = (_revenuePlanCatalog || []).find(p => Number(p.id) === Number(planId));
        if (!plan) return;
        // Guard: only a catalog plan of the chosen cancer type can be selected.
        if (_decreeStructuredCancerGroup && plan.cancer_type_group !== _decreeStructuredCancerGroup) return;
        _decreeStructuredPlanId = Number(plan.id);
        _decreeStructuredPlanName = plan.reception_display_name || '';
        const input = document.getElementById('revenueDecreePlanSearch');
        if (input) input.value = _decreeStructuredPlanName;
        document.getElementById('revenueDecreePlanDropdown')?.classList.add('hidden');
        // The legacy free-text name box is permanently hidden and mirrors the
        // chosen plan. ALWAYS overwrite (it used to keep the first plan's name
        // if the user changed their mind, which fed a stale name to the tracker).
        const nameInput = document.getElementById('revenueDecreeRenewalName');
        if (nameInput) nameInput.value = _decreeStructuredPlanName;

        // Read-only preview of what the request will carry — all from the plan.
        const esc = v => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        const sub = decreeCategorySubmissionValue(plan.default_request_category);
        const hasMdt = !!(plan.mdt_treatment_plan_text || '').trim();
        const hasReport = !!(plan.medical_report_treatment_plan_text || '').trim();
        const codes = _decreeAsArray(plan.diagnosis_codes);
        let notes = '';
        if (!hasMdt) notes += '<div class="mt-1 text-amber-700">⚠ هذه الخطة لا تحتوي نص MDT — سيظهر الطلب في وحدة SMC "يحتاج مراجعة" حتى يُستكمل من كتالوج الخطط.</div>';
        if (plan.diagnosis_required && codes.length !== 1) notes += '<div class="mt-1 text-amber-700">⚠ هذه الخطة تتطلب تأكيد كود التشخيص — لا يمكن إنشاء الطلب تلقائياً من الإيرادات، سيلزم إدخاله من وحدة طلبات القرارات.</div>';
        const box = document.getElementById('revenueDecreePlanSelected');
        if (box) {
            box.innerHTML = `✓ ${esc(_decreeStructuredPlanName)}`
                + `<div class="mt-1 text-emerald-700">الفئة: ${esc(decreeCategoryLabel(plan.default_request_category))} (${esc(sub || 'فارغ')})`
                + ` · نص MDT: ${hasMdt ? '✓' : '✗'} · نص التقرير الطبي: ${hasReport ? '✓' : '✗'}</div>` + notes;
            box.classList.remove('hidden');
        }
    }

    // Restores both choices when an existing entry is opened for editing.
    // The cancer type is always the chosen plan's own catalog cancer_type_group
    // (nothing custom is stored). Entries without a catalog plan restore nothing.
    async function _restoreDecreeStructuredFromEntry(entry) {
        const catalog = await _ensureRevenuePlanCatalog();
        await populateRevenueTumorTypeDropdown();
        const plan = entry.decree_treatment_plan_id
            ? catalog.find(p => Number(p.id) === Number(entry.decree_treatment_plan_id)) : null;
        const sel = document.getElementById('revenueDecreeTumorType');
        if (!sel) return;
        const groups = [...sel.options].map(o => o.value).filter(Boolean);
        const group = plan?.cancer_type_group || '';
        if (group && groups.includes(group)) { sel.value = group; onRevenueTumorTypeChange(); }
        if (plan) selectRevenuePlan(plan.id);
    }

    // Resets the structured decree request state (called from clearRevenueForm).
    function _clearDecreeStructuredState() {
        _decreeStructuredCancerGroup = '';
        _decreeStructuredTumorType = '';
        _decreeStructuredPlanId = null;
        _decreeStructuredPlanName = '';
        const sel = document.getElementById('revenueDecreeTumorType');
        if (sel) sel.value = '';
        const planInput = document.getElementById('revenueDecreePlanSearch');
        if (planInput) planInput.value = '';
        document.getElementById('revenueDecreePlanSelected')?.classList.add('hidden');
        document.getElementById('revenueDecreePlanDropdown')?.classList.add('hidden');
        document.getElementById('revenueDecreePlanBox')?.classList.add('hidden');
        document.getElementById('revenueDecreeStructuredBox')?.classList.add('hidden');
    }

    // ── Create the REAL decree request case for a saved revenue entry ─────────
    // Calls the same SECURITY DEFINER RPC decree-request-entry.js uses, with the
    // same 14 parameters (PostgREST matches the FULL parameter list, so adding
    // or dropping one breaks the call — deliberately NOT extended here). The
    // request therefore lands in decree_request_cases like any other and is
    // read by smc-submissions.js unchanged. The revenue row keeps the case id
    // in decree_request_case_id, which is how the other modules recognise
    // revenue-originated requests without any change to the RPC or views.
    //
    // `snap` is captured BEFORE the form is cleared (clearRevenueForm() wipes
    // the state right after a save): { plan, cancerGroup }.
    // Never throws — the revenue entry is already saved; this only reports.
    const DECREE_CREATE_ERRORS = {
        NOT_AUTHORIZED: 'ليس لديك صلاحية إنشاء طلبات القرارات.',
        PATIENT_NOT_FOUND: 'المريض غير موجود.',
        PLAN_NOT_FOUND: 'الخطة غير موجودة أو غير مفعلة.',
        DIAGNOSIS_CONFIRMATION_REQUIRED: 'هذه الخطة تحتاج تأكيد كود التشخيص.',
        DIAGNOSIS_CODE_NOT_ALLOWED: 'كود التشخيص لا ينتمي إلى هذه الخطة.',
    };
    async function syncRevenueDecreeRequestCase(revenueEntryId, patientId, snap, existingCaseId) {
        const SUPABASE_URL = 'https://qayhkvtgkflxvlhstiuz.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        try {
            // Editing an entry that already produced a case: never create a
            // second one (it may already be reviewed/submitted).
            if (existingCaseId) return { status: 'already_linked', caseId: existingCaseId };
            if (!snap || !snap.plan || !snap.cancerGroup) return { status: 'skipped' };
            const plan = snap.plan;
            // Catalog-only guard (defence in depth; the form already enforces it).
            if (plan.cancer_type_group !== snap.cancerGroup || !isAllowedDecreeCancerGroup(snap.cancerGroup)) {
                return { status: 'error', message: 'نوع السرطان أو الخطة غير معتمد — لا يُسمح بأنواع أو خطط مخصصة.' };
            }
            const { tumorType, customTumor } = deriveDecreeTumorFromCancerGroup(snap.cancerGroup);

            // Plans that need a diagnosis code: only automatable when the plan
            // has exactly one allowed code (nothing to choose). Otherwise the
            // request has to be completed from the decree requests module —
            // this form must not grow extra fields.
            let diagnosisCode = null;
            if (plan.diagnosis_required) {
                const codes = _decreeAsArray(plan.diagnosis_codes);
                if (codes.length === 1) diagnosisCode = codes[0];
                else return { status: 'needs_diagnosis' };
            }

            const submittedBy = window.currentUserProfile?.full_name
                || window.currentUser?.user?.email?.split('@')[0] || null;
            // Same body shape as decree-request-entry.js buildPayloadFromCurrentForm()
            const rpcBody = {
                p_patient_id: Number(patientId),
                p_treatment_plan_id: Number(plan.id),
                p_tumor_type: tumorType,
                p_tumor_type_custom: customTumor,
                p_diagnosis_code: diagnosisCode,
                p_notes: null,
                p_website_request_id: null,
                p_custom_plan_name: null,
                p_custom_website_plan_name: null,
                p_custom_website_protocol_code: null,
                p_custom_full_value: null,
                p_custom_cycle_category: null,
                p_needs_document_update: false,
                p_submitted_by: submittedBy,
            };
            const res = await axios.post(`${SUPABASE_URL}/rest/v1/rpc/create_decree_request_case_v2`, rpcBody,
                { headers: { ...headers, Prefer: 'return=representation' } });
            const result = Array.isArray(res.data) ? res.data[0] : res.data;
            // An open request for the same patient + plan already exists: the
            // RPC refuses to create another. Nothing is linked (the existing
            // case belongs to whoever created it), the user is told.
            if (result?.duplicate) return { status: 'duplicate', caseId: result.case_id };
            const caseId = result?.case_id;
            if (!caseId) return { status: 'error', message: 'لم يتم إرجاع رقم الحالة من الخادم.' };
            try {
                await axios.patch(`${SUPABASE_URL}/rest/v1/revenue_entries?id=eq.${revenueEntryId}`,
                    { decree_request_case_id: caseId }, { headers });
            } catch (linkErr) {
                console.error('Decree case created but could not be linked to the revenue entry:', linkErr);
                return { status: 'created_unlinked', caseId };
            }
            return { status: 'created', caseId };
        } catch (e) {
            const raw = e.response?.data?.message || e.response?.data?.hint || e.message || 'تعذر إنشاء طلب القرار';
            return { status: 'error', message: DECREE_CREATE_ERRORS[raw] || raw };
        }
    }

    function reportDecreeSyncResult(r) {
        if (!r) return;
        const t = (msg, kind) => window.showToast(msg, kind);
        if (r.status === 'created') t(`✅ تم إنشاء طلب القرار (رقم الحالة ${r.caseId}) — سيظهر في وحدة الإرسال إلى SMC`, 'success');
        else if (r.status === 'created_unlinked') t(`تم إنشاء طلب القرار (رقم ${r.caseId}) لكن تعذر ربطه بقيد الإيراد — تأكد من تشغيل decree_revenue_link_migration.sql`, 'error');
        else if (r.status === 'duplicate') t(`لم يتم إنشاء طلب جديد: يوجد طلب قرار مفتوح بالفعل لنفس المريض والخطة (رقم الحالة ${r.caseId})`, 'info');
        else if (r.status === 'needs_diagnosis') t('تم حفظ الإيراد، لكن هذه الخطة تحتاج كود تشخيص — أنشئ طلبها من وحدة طلبات القرارات', 'info');
        else if (r.status === 'error') t(`تم حفظ الإيراد لكن تعذر إنشاء طلب القرار: ${r.message}`, 'error');
    }

    // ── Called when the service-type dropdown changes ─────────────────────────
    // Also drives the providing-department field: for 'دواء' the user picks
    // one of the 3 pharmacies; for every other mapped service type the
    // providing dept is filled in automatically and locked; for unmapped
    // (fee-type) service types, no providing dept applies at all.
    //
    // `preserveDeptId`, when passed (used only by editRevenueEntry), keeps an
    // existing entry's actual providing-department value visible even if it
    // falls outside the current mapping (e.g. an older entry recorded before
    // this mapping existed) — so editing it never silently blanks the field.
    function onServiceTypeChange(preserveDeptId) {
        const val   = document.getElementById('revenueServiceType')?.value;
        const other = document.getElementById('revenueServiceTypeOther');
        if (val === 'أخرى') {
            other?.classList.remove('hidden');
        } else if (other) {
            other.classList.add('hidden');
            other.value = '';
        }

        const providingSection = document.getElementById('providingDepartmentSection');
        const psel = document.getElementById('revenueProvidingDept');
        const hint = document.getElementById('providingDeptHint');
        if (!providingSection || !psel) return;

        const mainId = parseInt(document.getElementById('revenueDepartment').value) || null;
        const mainDept = departments.find(d => d.id === mainId);

        // ── Economy department: unified handling ────────────────────────────
        // Economy never uses providingDepartmentSection / the generic
        // cross-revenue mechanism (that's what caused the earlier attribution
        // bug — it force-nulled economy_actual_department_id). Instead, the
        // SAME service-type → department mapping that would normally drive
        // providingDepartmentSection is applied directly to
        // economyActualDeptSection, so staff set service type ONCE and the
        // "actual department" is derived automatically — no second manual
        // step, and no separate providing-department row is ever created.
        //   - Mapped service types (تحليل دم/أشعة/أشعه تداخليه/باثولوجي/بنك
        //     الدم): auto-filled and locked, same as the old providing-dept
        //     auto-fill used to do.
        //   - 'دواء': the one genuinely ambiguous case (3 pharmacies) — shown
        //     as an editable dropdown restricted to just the pharmacies.
        //   - Everything else (إقامة / مستلزمات / رسوم مرافق / أتعاب طبيب /
        //     رسوم خدمة تمريضية / رسوم إشراف طبي / أخرى — fees intrinsic to
        //     Economy admission itself, not delivered by another physical
        //     department): section stays hidden; economy_actual_department_id
        //     defaults to Economy's own id at save time (see
        //     _doSaveRevenueEntry) — correct and expected, no user input
        //     needed.
        if (mainDept && isEconomyDept(mainDept.name_ar)) {
            providingSection.classList.add('hidden');
            psel.value = '';
            psel.disabled = false;
            psel.classList.remove('bg-gray-100', 'text-gray-500');

            const econSection = document.getElementById('economyActualDeptSection');
            const econSel     = document.getElementById('revenueEconomyActualDept');
            const econHint    = document.getElementById('economyActualDeptHint');
            if (!econSection || !econSel) return;

            const lockEcon = (deptId) => {
                const d = departments.find(dep => dep.id === deptId);
                econSection.classList.remove('hidden');
                econSel.innerHTML = `<option value="${deptId}">${d ? d.name_ar : deptId}</option>`;
                econSel.value = String(deptId);
                econSel.disabled = true;
                econSel.classList.add('bg-gray-100', 'text-gray-500');
                if (econHint) econHint.textContent = 'تم تحديد القسم الفعلي تلقائياً حسب نوع الخدمة — لا يمكن تغييره يدوياً.';
            };
            const hideEcon = () => {
                econSection.classList.add('hidden');
                econSel.value = '';
                econSel.disabled = false;
                econSel.classList.remove('bg-gray-100', 'text-gray-500');
            };

            if (val === 'دواء') {
                let ids = PHARMACY_DEPT_IDS;
                if (preserveDeptId && !ids.includes(preserveDeptId)) ids = [preserveDeptId, ...ids];
                econSection.classList.remove('hidden');
                econSel.disabled = false;
                econSel.classList.remove('bg-gray-100', 'text-gray-500');
                econSel.innerHTML = '<option value="">اختر الصيدلية</option>' + ids.map(id => {
                    const d = departments.find(dep => dep.id === id);
                    return `<option value="${id}">${d ? d.name_ar : id}</option>`;
                }).join('');
                if (preserveDeptId) econSel.value = String(preserveDeptId);
                if (econHint) econHint.textContent = 'اختر الصيدلية التي صرفت الدواء فعلياً.';
            } else if (val && SERVICE_TYPE_DEPT_ID_MAP[val] != null) {
                lockEcon(preserveDeptId || SERVICE_TYPE_DEPT_ID_MAP[val]);
            } else if (preserveDeptId) {
                // Editing a legacy entry whose economy_actual_department_id
                // doesn't match any current mapping — still show it.
                lockEcon(preserveDeptId);
            } else {
                hideEcon();
            }
            return;
        }

        const showAuto = (deptId) => {
            const d = departments.find(dep => dep.id === deptId);
            providingSection.classList.remove('hidden');
            psel.innerHTML = `<option value="${deptId}">${d ? d.name_ar : deptId}</option>`;
            psel.value = String(deptId);
            psel.disabled = true;
            psel.classList.add('bg-gray-100', 'text-gray-500');
            if (hint) hint.textContent = 'تم تحديد القسم المقدِّم تلقائياً حسب نوع الخدمة — لا يمكن تغييره يدوياً.';
        };
        const hideSection = () => {
            providingSection.classList.add('hidden');
            psel.value = '';
            psel.disabled = false;
            psel.classList.remove('bg-gray-100', 'text-gray-500');
        };

        if (val === 'دواء') {
            let ids = PHARMACY_DEPT_IDS.filter(id => id !== mainId);
            // Preserve a legacy providing-dept value that's no longer in the
            // pharmacy list, so an old entry doesn't get silently blanked.
            if (preserveDeptId && !ids.includes(preserveDeptId)) ids = [preserveDeptId, ...ids];

            if (!preserveDeptId && PHARMACY_DEPT_IDS.includes(mainId)) {
                // Main dept IS a pharmacy dispensing to itself — no cross needed.
                hideSection();
                return;
            }

            providingSection.classList.remove('hidden');
            psel.disabled = false;
            psel.classList.remove('bg-gray-100', 'text-gray-500');
            psel.innerHTML = '<option value="">اختر الصيدلية</option>' + ids.map(id => {
                const d = departments.find(dep => dep.id === id);
                return `<option value="${id}">${d ? d.name_ar : id}</option>`;
            }).join('');
            if (preserveDeptId) psel.value = String(preserveDeptId);
            if (hint) hint.textContent = 'اختر الصيدلية التي صرفت الدواء فعلياً.';
        } else if (val && SERVICE_TYPE_DEPT_ID_MAP[val] != null) {
            const mappedId = SERVICE_TYPE_DEPT_ID_MAP[val];
            const finalId  = preserveDeptId || mappedId;
            if (finalId === mainId) {
                // The mapped providing dept IS the main dept — direct entry, no cross row.
                hideSection();
            } else {
                showAuto(finalId);
            }
        } else {
            // No service type selected, or a fee-type with no dedicated
            // providing department (مستلزمات / إقامة / رسوم مرافق / أتعاب
            // طبيب / رسوم خدمة تمريضية / رسوم إشراف طبي / أخرى).
            hideSection();
        }
    }

    // ── Patient cross-revenue balance lookup ──────────────────────────────────
    // Shows the sum of PRIOR direct entries (main=sub=cross-revenue dept) for
    // the selected patient in the selected cross-revenue dept. Direct entries
    // only — cross/tracking rows are never included, to avoid double counting.
    async function updatePatientCrossBalance() {
        const box   = document.getElementById('patientCrossBalanceBox');
        const valEl = document.getElementById('patientCrossBalanceValue');
        if (!box || !valEl) return;

        const patientId = document.getElementById('revenuePatientId')?.value;
        const mainId     = document.getElementById('revenueDepartment')?.value;
        const dept       = departments.find(d => d.id === parseInt(mainId));
        const isCross    = dept ? isCrossRevenueDept(dept.name_ar) : false;

        if (!patientId || !mainId || !isCross) {
            box.classList.add('hidden');
            return;
        }

        const SUPABASE_URL = 'https://qayhkvtgkflxvlhstiuz.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};

        try {
            const res = await axios.get(
                `${SUPABASE_URL}/rest/v1/revenue_entries?select=total_value` +
                `&patient_id=eq.${patientId}&department_id=eq.${mainId}&sub_department_id=eq.${mainId}`,
                { headers }
            );
            const total = (res.data || []).reduce((s, r) => s + (r.total_value || 0), 0);
            valEl.textContent = total.toLocaleString() + ' ج.م';
            box.classList.remove('hidden');
        } catch (e) {
            console.error('Error loading patient cross-revenue balance:', e);
            box.classList.add('hidden');
        }
    }

    // Save or update revenue entry
    async function saveRevenueEntry() {
        // ── Double-submit guard ────────────────────────────────────────────────
        // Prevents duplicate revenue_entries rows when the network is slow: the
        // success toast/UI reset can be delayed, so a user re-clicking "save"
        // before the first request resolves used to fire a second (or third...)
        // insert. This flag + immediate button lock makes repeated clicks no-ops
        // until the in-flight request finishes (success OR failure).
        if (_isSavingRevenue) return;
        _isSavingRevenue = true;

        const saveBtnEl = document.getElementById('saveRevenueBtn');
        const saveBtnOriginalHTML = saveBtnEl ? saveBtnEl.innerHTML : '';
        if (saveBtnEl) {
            saveBtnEl.disabled = true;
            saveBtnEl.classList.add('opacity-60', 'cursor-not-allowed');
            saveBtnEl.innerHTML = '<i class="ri-loader-4-line animate-spin"></i> جارٍ الحفظ...';
        }

        try {
            await _doSaveRevenueEntry();
        } finally {
            _isSavingRevenue = false;
            if (saveBtnEl) {
                saveBtnEl.disabled = false;
                saveBtnEl.classList.remove('opacity-60', 'cursor-not-allowed');
                saveBtnEl.innerHTML = saveBtnOriginalHTML || '<i class="ri-save-line"></i> تسجيل الإيراد';
            }
        }
    }

    // Actual save logic — unchanged business logic, just wrapped by the guard above.
    async function _doSaveRevenueEntry() {
        const patientId         = document.getElementById('revenuePatientId').value;
        const decreeNumber      = document.getElementById('revenueDecreeNumber').value.trim();
        const revenueDate       = document.getElementById('revenueDate').value;
        const departmentId      = document.getElementById('revenueDepartment').value;
        const financialCategoryId = document.getElementById('revenueFinancialCategory').value;
        const totalValue        = document.getElementById('revenueValue').value;
        const notes             = document.getElementById('revenueNotes').value;
        const serviceTypeVisible = !document.getElementById('serviceTypeSection').classList.contains('hidden');
        const serviceType        = document.getElementById('revenueServiceType')?.value || '';
        const serviceTypeOther   = document.getElementById('revenueServiceTypeOther')?.value.trim() || '';
        const economySectionVisible = !document.getElementById('economyActualDeptSection').classList.contains('hidden');
        const economyActualDeptId   = document.getElementById('revenueEconomyActualDept')?.value || '';
        const providingSectionVisible = !document.getElementById('providingDepartmentSection').classList.contains('hidden');
        const providingDeptId       = document.getElementById('revenueProvidingDept')?.value || '';
        const economyPrescriptionNumber = document.getElementById('revenueEconomyPrescriptionNumber')?.value.trim() || '';
        const revenueDecreeRenewalQuestionVisible = !document.getElementById('revenueDecreeRenewalSection').classList.contains('hidden');
        const needsDecreeRenewal   = document.getElementById('revenueNeedsDecreeRenewal')?.value || '';
        const decreeRenewalName    = document.getElementById('revenueDecreeRenewalName')?.value.trim() || '';
        const contractorSectionVisible = !document.getElementById('revenueContractorSection').classList.contains('hidden');
        const contractorName       = document.getElementById('revenueContractorName')?.value || '';

        // Sub department is always locked to main department — no manual
        // cross-dept selection anywhere in the system anymore.
        const subDepartmentId = departmentId;

        // ── Validation ────────────────────────────────────────────────────────
        if (!patientId)    { window.showToast('الرجاء اختيار مريض', 'error'); return; }
        if (!revenueDate)  { window.showToast('الرجاء اختيار تاريخ الخدمة', 'error'); return; }
        {
            const isEdit    = !!editingRevenueId;
            const unchanged = isEdit && revenueDate === editingOriginalRevenueDate;
            const dateError = validateRevenueDate(revenueDate, { isEdit, unchanged });
            if (dateError) { window.showToast(dateError, 'error'); return; }
        }
        if (!departmentId) { window.showToast('الرجاء اختيار القسم الرئيسي', 'error'); return; }
        if (!financialCategoryId) { window.showToast('الرجاء اختيار الفئة المالية', 'error'); return; }
        if (serviceTypeVisible) {
            if (!serviceType) { window.showToast('الرجاء اختيار نوع الخدمة المقدمة', 'error'); return; }
            if (serviceType === 'أخرى' && !serviceTypeOther) { window.showToast('الرجاء تحديد نوع الخدمة في حقل "أخرى"', 'error'); return; }
        }
        if (economySectionVisible && !economyActualDeptId) {
            window.showToast('الرجاء اختيار القسم الذي تلقى فيه المريض الخدمة فعلياً', 'error');
            return;
        }
        if (providingSectionVisible && !providingDeptId) {
            window.showToast('الرجاء اختيار القسم الذي قدّم الخدمة فعلياً', 'error');
            return;
        }
        if (revenueDecreeRenewalQuestionVisible) {
            if (!needsDecreeRenewal) {
                window.showToast('الرجاء تحديد ما إذا كان المريض يحتاج الي تجديد قرار', 'error');
                return;
            }
            if (needsDecreeRenewal === 'نعم') {
                // The two choices (cancer type + plan) are what produces the
                // decree request, so both are mandatory. Only an OLD entry that
                // was saved before this flow existed (name only, no case) may
                // still be edited without them.
                const legacyOk = !!editingRevenueId && editingLegacyDecree
                    && !_decreeStructuredCancerGroup && !_decreeStructuredPlanId && !!decreeRenewalName;
                if (!legacyOk) {
                    if (!_decreeStructuredCancerGroup) { window.showToast('الرجاء اختيار نوع السرطان لطلب القرار', 'error'); return; }
                    if (!_decreeStructuredPlanId)      { window.showToast('الرجاء اختيار الخطة العلاجية لطلب القرار', 'error'); return; }
                    // Catalog only — no custom cancer type, no custom plan.
                    const chosenPlan = _getSelectedRevenuePlan();
                    if (!chosenPlan || chosenPlan.cancer_type_group !== _decreeStructuredCancerGroup || !isAllowedDecreeCancerGroup(_decreeStructuredCancerGroup)) {
                        window.showToast('يجب اختيار نوع السرطان والخطة من القوائم المعتمدة فقط', 'error'); return;
                    }
                }
            }
        }
        if (contractorSectionVisible && !contractorName) {
            window.showToast('الرجاء اختيار اسم المتعاقد', 'error');
            return;
        }

        const numericValue = parseFloat(totalValue);
        if (!totalValue || numericValue <= 0) {
            window.showToast('الرجاء إدخال قيمة صحيحة للإيراد', 'error');
            return;
        }

        const SUPABASE_URL = 'https://qayhkvtgkflxvlhstiuz.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        const userId  = getCurrentUserId();

        const baseData = {
            patient_id:           parseInt(patientId),
            revenue_date:         revenueDate,
            financial_category_id:parseInt(financialCategoryId),
            notes:                notes || null,
            created_by:           userId,
        };
        if (decreeNumber) baseData.decree_number = decreeNumber;
        if (economyPrescriptionNumber) baseData.economy_prescription_number = economyPrescriptionNumber;

        // ── Decree-renewal columns ───────────────────────────────────────────
        // Deliberately NOT part of baseData: baseData is spread into BOTH rows
        // of a cross-revenue pair, and a decree request belongs to exactly
        // ONE of them — the direct row (main=sub). Spreading these onto the
        // cross-tracking row is what used to create the phantom duplicate
        // (same patient / plan / date) in the tracker and SMC lists. They
        // are merged into the direct/standard row only; the cross row gets
        // NO_DECREE_FIELDS (all null, which also cleans legacy cross rows on edit).
        //
        // needs_decree_renewal: true/false when the question applied to this
        // dept, null otherwise. decree_renewal_name is only ever set when the
        // answer was "نعم". decree_renewal_processed defaults to false on
        // every new "نعم" entry so it shows up as pending in the tracker
        // module; left untouched on edits so a previously-processed renewal
        // doesn't silently reset to pending.
        const wantsDecree = revenueDecreeRenewalQuestionVisible && needsDecreeRenewal === 'نعم';
        const NO_DECREE_FIELDS = {
            needs_decree_renewal: null,
            decree_renewal_name: null,
            decree_tumor_type: null,
            decree_treatment_plan_id: null,
        };
        const decreeFields = {
            needs_decree_renewal: revenueDecreeRenewalQuestionVisible ? wantsDecree : null,
            decree_renewal_name:  wantsDecree ? decreeRenewalName : null,
            decree_tumor_type: null,
            decree_treatment_plan_id: null,
        };
        if (!editingRevenueId && wantsDecree) decreeFields.decree_renewal_processed = false;
        if (wantsDecree) {
            // Structured fields: same shape decree-request-entry.js records.
            if (_decreeStructuredCancerGroup) decreeFields.decree_tumor_type = _decreeStructuredTumorType;
            if (_decreeStructuredPlanId) decreeFields.decree_treatment_plan_id = _decreeStructuredPlanId;
        }
        // Snapshot for syncRevenueDecreeRequestCase() — clearRevenueForm() wipes
        // the live state right after a successful save.
        const decreeSnap = (wantsDecree && _decreeStructuredPlanId && _decreeStructuredCancerGroup)
            ? { plan: _getSelectedRevenuePlan(), cancerGroup: _decreeStructuredCancerGroup } : null;
        const decreeExistingCaseId = editingDecreeCaseId;

        // ── Contractor column ────────────────────────────────────────────────
        // Only set for Satellite Daycare entries; null for every other
        // department (matches the null-when-not-applicable pattern used above
        // for the decree-renewal columns).
        baseData.contractor_name = contractorSectionVisible ? contractorName : null;

        const mainDeptId = parseInt(departmentId);
        const mainDeptNameStd = departments.find(d => d.id === mainDeptId)?.name_ar || '-';
        const catNameStd      = financialCategories.find(c => c.id === parseInt(financialCategoryId))?.category_name || '-';
        const patientNameStd  = document.getElementById('revenuePatientSearch').value.split('(')[0].trim();
        const patientNatIdStd = document.getElementById('revenuePatientSearch').value.match(/\(([^)]+)\)/)?.[1] || '-';

        try {
            if (providingSectionVisible) {
                // ══════════════════════════════════════════════════════════════
                // CROSS-REVENUE FLOW — triggered whenever the selected service
                // type maps to a providing department different from the main
                // department (see onServiceTypeChange). A single user submission
                // creates TWO linked rows:
                //   1) direct entry : main=sub=this dept  → real collected revenue
                //   2) cross entry  : main=providing dept, sub=this dept → tracking
                //      only (main≠sub — never double-counted as revenue)
                // The two rows are linked both ways via linked_entry_id so any
                // future edit or delete keeps them in sync.
                // ══════════════════════════════════════════════════════════════
                const providingDeptIdInt  = parseInt(providingDeptId);
                const providingDeptName  = departments.find(d => d.id === providingDeptIdInt)?.name_ar || '';

                const directEntry = { ...baseData, ...decreeFields,
                    department_id:            mainDeptId,
                    sub_department_id:        mainDeptId,
                    total_value:              numericValue,
                    service_type:             serviceType || null,
                    service_type_other:       serviceType === 'أخرى' ? serviceTypeOther : null,
                    economy_actual_department_id: null,
                    providing_department_id:  providingDeptIdInt,
                };
                const crossEntry = { ...baseData, ...NO_DECREE_FIELDS,
                    department_id:            providingDeptIdInt,
                    sub_department_id:        mainDeptId,
                    total_value:              numericValue,
                    service_type:             serviceType || null,
                    service_type_other:       serviceType === 'أخرى' ? serviceTypeOther : null,
                    economy_actual_department_id: null,
                    providing_department_id:  null,
                    notes: (notes ? notes + ' | ' : '') + `تتبع متقاطع — قدّمها: ${providingDeptName} ← حصّلها: ${mainDeptNameStd}`,
                };

                let savedEntryId = editingRevenueId || null;

                if (editingRevenueId) {
                    // Update the direct row
                    await axios.patch(`${SUPABASE_URL}/rest/v1/revenue_entries?id=eq.${editingRevenueId}`, directEntry, { headers });

                    if (editingLinkedCrossId) {
                        // Update the existing cross row (providing dept may have changed)
                        await axios.patch(`${SUPABASE_URL}/rest/v1/revenue_entries?id=eq.${editingLinkedCrossId}`, crossEntry, { headers });
                    } else {
                        // Legacy row with no linked partner yet — create one now and link both ways
                        const crossRes = await axios.post(`${SUPABASE_URL}/rest/v1/revenue_entries`, crossEntry, { headers: { ...headers, Prefer: 'return=representation' } });
                        const newCrossId = crossRes.data?.[0]?.id;
                        if (newCrossId) {
                            await axios.patch(`${SUPABASE_URL}/rest/v1/revenue_entries?id=eq.${editingRevenueId}`, { linked_entry_id: newCrossId }, { headers });
                            await axios.patch(`${SUPABASE_URL}/rest/v1/revenue_entries?id=eq.${newCrossId}`, { linked_entry_id: editingRevenueId }, { headers });
                        }
                    }
                    window.showToast('✅ تم تحديث الإيراد وقيد التتبع المتقاطع المرتبط به', 'success');
                    cancelEditRevenue();
                } else {
                    const directRes = await axios.post(`${SUPABASE_URL}/rest/v1/revenue_entries`, directEntry, { headers: { ...headers, Prefer: 'return=representation' } });
                    const directId  = directRes.data?.[0]?.id;
                    savedEntryId = directId || null;

                    const crossRes  = await axios.post(`${SUPABASE_URL}/rest/v1/revenue_entries`, { ...crossEntry, linked_entry_id: directId }, { headers: { ...headers, Prefer: 'return=representation' } });
                    const crossId   = crossRes.data?.[0]?.id;

                    if (directId && crossId) {
                        await axios.patch(`${SUPABASE_URL}/rest/v1/revenue_entries?id=eq.${directId}`, { linked_entry_id: crossId }, { headers });
                    }

                    window.showToast('✅ تم تسجيل الإيراد — تم إنشاء قيد التتبع المتقاطع تلقائياً', 'success');
                    clearRevenueForm();
                }

                // Decree request: created ONCE, for the direct row only (savedEntryId
                // is the direct row in both the new and the edit branch above).
                if (decreeFields.needs_decree_renewal && savedEntryId) {
                    reportDecreeSyncResult(await syncRevenueDecreeRequestCase(savedEntryId, patientId, decreeSnap, decreeExistingCaseId));
                }

                // Lets prescription-import-revenue.js know this exact
                // service-type group is now actually persisted, so it can
                // lock that row instead of relying on a timing guess.
                if (economyPrescriptionNumber) {
                    window.dispatchEvent(new CustomEvent('revenue:entry-saved', {
                        detail: {
                            entryId: savedEntryId,
                            economyPrescriptionNumber,
                            serviceType: serviceType || null,
                            totalValue: numericValue,
                            decreeNumber: decreeNumber || null,
                        }
                    }));
                }

                const receiptData = {
                    type: 'cross',
                    entryId:           savedEntryId,
                    patientName:       patientNameStd,
                    patientId:         patientId,
                    patientNatId:      patientNatIdStd,
                    decreeNumber,
                    date:              revenueDate,
                    mainDept:          providingDeptName,   // القسم المقدِّم فعلياً
                    subDept:           mainDeptNameStd,      // القسم المحصِّل
                    financialCategory: catNameStd,
                    totalValue:        numericValue,
                    notes,
                    bundleRows:        [],
                    submittedBy:       window.currentUserProfile?.full_name || window.currentUser?.user?.email?.split('@')[0] || 'غير معروف',
                    printedAt:         new Date().toLocaleString('ar-EG'),
                };
                _lastReceiptData = receiptData;
                _showPrintReceiptBtn();

            } else {
                // ── Standard single entry — every non-cross-revenue department.
                //    main = sub always (locked). Covers plain departments,
                //    service-type departments, and Economy (with its own
                //    "actual department" tag). ──────────────────────────────────
                const revenueData = {
                    ...baseData,
                    ...decreeFields,
                    department_id:     mainDeptId,
                    sub_department_id: mainDeptId,
                    total_value:       numericValue,
                    providing_department_id: null,
                };

                if (serviceTypeVisible) {
                    revenueData.service_type       = serviceType;
                    revenueData.service_type_other = serviceType === 'أخرى' ? serviceTypeOther : null;
                } else {
                    revenueData.service_type       = null;
                    revenueData.service_type_other = null;
                }

                // Economy: auto-derive the "actually served by" department.
                //   - Mapped/دواء case: economySectionVisible is true, the
                //     dropdown holds the (auto-filled-and-locked, or
                //     staff-picked pharmacy) department — use it.
                //   - Fee-type case (إقامة / أتعاب طبيب / etc.): no dedicated
                //     providing department exists — these charges belong to
                //     Economy admission itself, so default to Economy's own
                //     id. This keeps economy_actual_department_id populated
                //     for every Economy entry with no exceptions, which is
                //     what makes the dashboard's per-real-department
                //     breakdown sum back exactly to Economy's total revenue.
                if (economySectionVisible && economyActualDeptId) {
                    revenueData.economy_actual_department_id = parseInt(economyActualDeptId);
                } else if (isEconomyDept(mainDeptNameStd)) {
                    revenueData.economy_actual_department_id = mainDeptId;
                } else {
                    revenueData.economy_actual_department_id = null;
                }

                let savedEntryId = editingRevenueId || null;

                if (editingRevenueId) {
                    await axios.patch(`${SUPABASE_URL}/rest/v1/revenue_entries?id=eq.${editingRevenueId}`, revenueData, { headers });
                    window.showToast('تم تحديث الإيراد بنجاح', 'success');
                    cancelEditRevenue();
                } else {
                    const revenueRes = await axios.post(`${SUPABASE_URL}/rest/v1/revenue_entries`, revenueData, { headers: { ...headers, Prefer: 'return=representation' } });
                    savedEntryId = revenueRes.data?.[0]?.id || null;
                    window.showToast('تم تسجيل الإيراد بنجاح', 'success');
                    clearRevenueForm();
                }

                // Decree request: create the real case (same RPC as the decree
                // requests module) so smc-submissions.js can read it.
                if (decreeFields.needs_decree_renewal && savedEntryId) {
                    reportDecreeSyncResult(await syncRevenueDecreeRequestCase(savedEntryId, patientId, decreeSnap, decreeExistingCaseId));
                }

                // Lets prescription-import-revenue.js know this exact
                // service-type group is now actually persisted, so it can
                // lock that row instead of relying on a timing guess.
                if (economyPrescriptionNumber) {
                    window.dispatchEvent(new CustomEvent('revenue:entry-saved', {
                        detail: {
                            entryId: savedEntryId,
                            economyPrescriptionNumber,
                            serviceType: revenueData.service_type || null,
                            totalValue: numericValue,
                            decreeNumber: decreeNumber || null,
                        }
                    }));
                }

                const receiptData = {
                    type:              'direct',
                    entryId:           savedEntryId,
                    patientName:       patientNameStd,
                    patientId:         patientId,
                    patientNatId:      patientNatIdStd,
                    decreeNumber,
                    date:              revenueDate,
                    mainDept:          mainDeptNameStd,
                    subDept:           mainDeptNameStd,
                    financialCategory: catNameStd,
                    contractorName:    contractorSectionVisible ? contractorName : null,
                    totalValue:        numericValue,
                    notes,
                    bundleRows:        [],
                    submittedBy:       window.currentUserProfile?.full_name || window.currentUser?.user?.email?.split('@')[0] || 'غير معروف',
                    printedAt:         new Date().toLocaleString('ar-EG'),
                };
                _lastReceiptData = receiptData;
                _showPrintReceiptBtn();
            }

            loadTodayStats();
            // EGRESS FIX: removed generateRevenueReport() here - it re-downloaded the whole
            // date range (select=*, joins, all pages) after every single save, and
            // loadRevenueEntriesList() below replaced it on screen anyway.
            loadRevenueEntriesList();

        } catch(e) {
            console.error('Save error:', e);
            window.showToast('خطأ في التسجيل: ' + (e.response?.data?.message || e.message), 'error');
        }
    }

    // ── Revenue Receipt Printer ───────────────────────────────────────────────
    // Prints a thermal-receipt-sized confirmation slip (80mm width).
    // Used as proof that RCM has recorded the service — must be attached to
    // the medical order form before the department provides the service.
    function printRevenueReceipt(data) {
        const logoUrl = 'https://qayhkvtgkflxvlhstiuz.supabase.co/storage/v1/object/public/logos/logo.png';

        // Type label and color
        const typeMap = {
            direct:   { label: 'إيراد مباشر',          color: '#1a6b3c', bg: '#d4edda' },
            cross:    { label: 'خدمة متقاطعة',         color: '#8B4513', bg: '#fff3cd' },
            bundle:   { label: 'قرار حكومي مجمّع',     color: '#1B3A6B', bg: '#d6e4f0' },
            tracking: { label: 'تتبع مساهمة (صفر)',    color: '#6A0DAD', bg: '#f3e5f5' },
        };
        const typeInfo = typeMap[data.type] || typeMap.direct;

        // Bundle breakdown rows
        const bundleSection = data.bundleRows && data.bundleRows.length > 0 ? `
            <div style="margin:6px 0;border-top:1px dashed #ccc;padding-top:6px;">
                <div style="font-size:8px;font-weight:bold;color:#333;margin-bottom:3px;">توزيع الخدمات المشاركة:</div>
                ${data.bundleRows.map(r => `
                    <div style="display:flex;justify-content:space-between;font-size:8px;padding:1px 0;">
                        <span style="color:#555;">${r.deptName}</span>
                        <span style="font-weight:bold;">${(r.value||0).toLocaleString()} ج.م</span>
                    </div>
                `).join('')}
                <div style="display:flex;justify-content:space-between;font-size:8px;padding:2px 0;border-top:1px solid #ccc;margin-top:2px;font-weight:bold;">
                    <span>إجمالي القرار</span>
                    <span>${(data.totalValue||0).toLocaleString()} ج.م</span>
                </div>
            </div>` : '';

        const html = `<!DOCTYPE html>
<html dir="rtl">
<head>
<meta charset="UTF-8">
<title>إيصال إيراد</title>
<style>
    * { box-sizing: border-box; margin: 0; padding: 0; }

    /* No fixed "size" here on purpose — leaving it unset lets the paper that
       is actually chosen in the print dialog (thermal roll vs A4) drive the
       page box, which is what makes the A4 auto-detection below possible.
       Regular receipt-printer output is completely unaffected and prints
       exactly as it always has. */
    @page {
        margin: 3mm;
    }
    @media print {
        .no-print { display: none !important; }
    }
    body {
        font-family: 'Segoe UI', 'Tajawal', Arial, sans-serif;
        direction: rtl;
        width: 74mm;
        max-width: 74mm;
        margin: 0 auto;
        background: white;
        font-size: 9px;
        color: #222;
        padding: 4px;
    }
    .receipt-wrap {
        border: 1px solid #333;
        border-radius: 4px;
        padding: 6px;
    }
    .serial-row {
        text-align: center;
        font-size: 7.5px;
        color: #444;
        letter-spacing: .3px;
        margin: -2px 0 5px;
    }
    .serial-num { font-weight: bold; color: #1a3a5c; }

    /* ── A4 (or any paper ≥150mm wide) auto-detected layout ──────────────────
       Chrome/Edge re-evaluate this the instant the paper size is switched in
       the print-preview "Paper size" dropdown, so this toggles automatically
       between a receipt printer (~80mm, never matches) and A4 — no separate
       button or setting needed. The card is capped to ~65% of A4 width and
       ~50%+ of A4 height, centered, leaving the rest of the sheet blank. */
    @media print and (min-width: 150mm) {
        @page { margin: 10mm; }
        body {
            width: 100%;
            max-width: 100%;
            display: flex;
            justify-content: center;
            padding: 0;
            font-size: 12px;
        }
        .receipt-wrap {
            width: 65%;
            min-height: 150mm; /* ~50%+ of A4's 297mm height */
            margin: 15mm auto 0;
            padding: 16px 20px;
            border-width: 1.5px;
        }
        .logo-row img { height: 60px; }
        .header-bar { font-size: 15px; padding: 10px; }
        .header-sub { font-size: 10px; }
        .serial-row { font-size: 11px; margin: 2px 0 8px; }
        .type-badge { font-size: 12px; padding: 6px; }
        .row { font-size: 11px; padding: 5px 0; }
        .total-box { font-size: 16px; padding: 10px; }
        .sig-area { font-size: 10px; }
        .sig-line { width: 90px; }
        .footer-note { font-size: 9px; }
    }
    .logo-row {
        text-align: center;
        margin-bottom: 4px;
    }
    .logo-row img {
        height: 38px;
        width: auto;
        object-fit: contain;
    }
    .header-bar {
        background: #1a3a5c;
        color: white;
        text-align: center;
        padding: 4px;
        border-radius: 3px;
        font-size: 9px;
        font-weight: bold;
        margin-bottom: 5px;
    }
    .header-sub {
        font-size: 7px;
        opacity: 0.85;
        margin-top: 1px;
    }
    .type-badge {
        text-align: center;
        background: ${typeInfo.bg};
        color: ${typeInfo.color};
        font-weight: bold;
        font-size: 8.5px;
        padding: 3px;
        border-radius: 3px;
        border: 1px solid ${typeInfo.color}44;
        margin-bottom: 5px;
    }
    .row {
        display: flex;
        justify-content: space-between;
        font-size: 8px;
        padding: 2px 0;
        border-bottom: 1px dotted #eee;
    }
    .row:last-child { border-bottom: none; }
    .label { color: #666; }
    .value { font-weight: bold; color: #111; text-align: left; max-width: 55%; word-break: break-word; }
    .total-box {
        background: #1a3a5c;
        color: white;
        text-align: center;
        padding: 5px;
        border-radius: 3px;
        margin: 6px 0;
        font-size: 11px;
        font-weight: bold;
    }
    .sig-area {
        border-top: 1px dashed #aaa;
        margin-top: 8px;
        padding-top: 5px;
        text-align: center;
        font-size: 7.5px;
        color: #555;
    }
    .sig-line {
        display: inline-block;
        width: 60px;
        border-top: 1px solid #333;
        margin: 10px 6px 0;
        font-size: 7px;
    }
    .footer-note {
        text-align: center;
        font-size: 7px;
        color: #888;
        margin-top: 5px;
        border-top: 1px dashed #ddd;
        padding-top: 4px;
    }
    .print-btn {
        display: block;
        width: 100%;
        background: #1a3a5c;
        color: white;
        border: none;
        padding: 8px;
        border-radius: 4px;
        font-size: 12px;
        cursor: pointer;
        margin-top: 8px;
    }
</style>
</head>
<body>

<div class="receipt-wrap">
    <!-- Logo -->
    <div class="logo-row">
        <img src="${logoUrl}" alt="Logo">
    </div>

    <!-- Header bar -->
    <div class="header-bar">
        إيصال تسجيل إيراد
        <div class="header-sub">Goustave Roussy International Egypt — Revenue Entry Receipt</div>
    </div>

    <!-- Serial number — matches this entry's id in the revenue_entries table -->
    <div class="serial-row">رقم الإيصال / Serial No. <span class="serial-num">#${data.entryId ?? '—'}</span></div>

    <!-- Entry type badge -->
    <div class="type-badge">● ${typeInfo.label}</div>

    <!-- Patient info -->
    <div class="row"><span class="label">اسم المريض</span><span class="value">${data.patientName || '-'}</span></div>
    <div class="row"><span class="label">الرقم القومي</span><span class="value">${data.patientNatId || '-'}</span></div>
    ${data.decreeNumber ? `<div class="row"><span class="label">رقم القرار</span><span class="value">${data.decreeNumber}</span></div>` : ''}
    <div class="row"><span class="label">تاريخ الخدمة</span><span class="value">${data.date || '-'}</span></div>

    <!-- Department info -->
    <div class="row"><span class="label">القسم المقدِّم</span><span class="value">${data.mainDept || '-'}</span></div>
    <div class="row"><span class="label">القسم المحصِّل</span><span class="value">${data.subDept || '-'}</span></div>
    <div class="row"><span class="label">الفئة المالية</span><span class="value">${data.financialCategory || '-'}</span></div>
    ${data.contractorName ? `<div class="row"><span class="label">اسم المتعاقد</span><span class="value">${data.contractorName}</span></div>` : ''}

    ${data.notes ? `<div class="row"><span class="label">ملاحظات</span><span class="value">${data.notes}</span></div>` : ''}

    <!-- Bundle breakdown if applicable -->
    ${bundleSection}

    <!-- Total -->
    <div class="total-box">
        ${data.type === 'tracking' ? 'تتبع مساهمة — قيمة صفر' : `القيمة المسجّلة: ${(data.totalValue||0).toLocaleString()} ج.م`}
    </div>

    <!-- Submitted by & time -->
    <div class="row"><span class="label">سجّل بواسطة</span><span class="value">${data.submittedBy}</span></div>
    <div class="row"><span class="label">وقت الطباعة</span><span class="value">${data.printedAt}</span></div>

    <!-- Signature area -->
    <div class="sig-area">
        يُرفق هذا الإيصال بطلب الخدمة كإثبات لتسجيل الإيراد
        <br>
        <span class="sig-line">توقيع RCM</span>
        <span class="sig-line">توقيع القسم</span>
    </div>

    <!-- Footer -->
    <div class="footer-note">
        ⚠️ لا تُقدَّم الخدمة إلا بعد إرفاق هذا الإيصال بأمر الخدمة
    </div>
</div>

<button class="print-btn no-print" onclick="window.print()">🖨️ طباعة الإيصال</button>

</body>
</html>`;

        const win = window.open('', '_blank', 'width=380,height=650');
        if (!win) {
            window.showToast('الرجاء السماح بالنوافذ المنبثقة لطباعة الإيصال', 'error');
            return;
        }
        win.document.write(html);
        win.document.close();
        setTimeout(() => win.print(), 600);
    }

    // ── Print receipt helpers ─────────────────────────────────────────────────
    function _showPrintReceiptBtn() {
        let btn = document.getElementById('printLastReceiptBtn');
        if (!btn) {
            btn = document.createElement('button');
            btn.id = 'printLastReceiptBtn';
            btn.type = 'button';
            btn.className = 'flex items-center gap-2 px-4 py-2 bg-amber-500 hover:bg-amber-600 text-white rounded-lg text-sm font-semibold transition shadow';
            btn.innerHTML = '<i class="ri-printer-line"></i> طباعة الإيصال';
            btn.onclick = () => { if (_lastReceiptData) printRevenueReceipt(_lastReceiptData); };
            // Insert next to the save button
            const saveBtn = document.getElementById('saveRevenueBtn');
            if (saveBtn && saveBtn.parentElement) {
                saveBtn.parentElement.insertBefore(btn, saveBtn.nextSibling);
            } else {
                // Fallback: prepend to the revenue section
                const sec = document.getElementById('revenueSection');
                if (sec) sec.prepend(btn);
            }
        }
        btn.classList.remove('hidden');
        // Hide again after 5 minutes to avoid clutter
        clearTimeout(btn._hideTimer);
        btn._hideTimer = setTimeout(() => { btn.classList.add('hidden'); }, 5 * 60 * 1000);
    }

    // Expose globally so other scripts can print the last receipt if needed
    window.printLastRevenueReceipt = function () {
        if (_lastReceiptData) { printRevenueReceipt(_lastReceiptData); }
        else window.showToast('لا يوجد إيصال محفوظ — سجّل إيراداً أولاً', 'error');
    };

    function clearRevenueForm() {
        document.getElementById('revenuePatientSearch').value = '';
        document.getElementById('revenuePatientId').value = '';
        document.getElementById('revenueDecreeNumber').value = '';
        document.getElementById('revenueDate').value = todayISO();
        // Constrain the native date picker to the current month → today.
        // (This is a UX aid only — validateRevenueDate() in _doSaveRevenueEntry
        // is what actually enforces the rule, so it can't be bypassed by typing
        // a date directly or editing the DOM.)
        {
            const dInput = document.getElementById('revenueDate');
            if (dInput) { dInput.min = minAllowedRevenueDateISO(); dInput.max = todayISO(); }
        }
        document.getElementById('revenueDepartment').value = '';
        document.getElementById('revenueSubDepartment').innerHTML = '<option value="">اختر القسم الرئيسي أولاً</option>';
        document.getElementById('revenueFinancialCategory').value = '';
        document.getElementById('revenueValue').value = '';
        document.getElementById('revenueNotes').value = '';

        document.getElementById('revenueValueContainer')?.querySelector('label') &&
            (document.getElementById('revenueValueContainer').querySelector('label').textContent = 'قيمة الإيراد (ج.م) *');

        // Reset providing-department section
        document.getElementById('providingDepartmentSection')?.classList.add('hidden');
        const provSel = document.getElementById('revenueProvidingDept');
        if (provSel) provSel.value = '';

        // Reset patient cross-revenue balance panel
        document.getElementById('patientCrossBalanceBox')?.classList.add('hidden');

        // Reset service-type section
        document.getElementById('serviceTypeSection')?.classList.add('hidden');
        const stSel = document.getElementById('revenueServiceType');
        if (stSel) stSel.value = '';
        const stOther = document.getElementById('revenueServiceTypeOther');
        if (stOther) { stOther.value = ''; stOther.classList.add('hidden'); }

        // Reset economy actual-department section
        document.getElementById('economyActualDeptSection')?.classList.add('hidden');
        const econSel = document.getElementById('revenueEconomyActualDept');
        if (econSel) { econSel.value = ''; econSel.disabled = false; econSel.classList.remove('bg-gray-100', 'text-gray-500'); }

        // Reset decree-renewal section
        document.getElementById('revenueDecreeRenewalSection')?.classList.add('hidden');
        const needSel = document.getElementById('revenueNeedsDecreeRenewal');
        if (needSel) needSel.value = '';
        document.getElementById('revenueDecreeRenewalNameBox')?.classList.add('hidden');
        const decreeNameInput = document.getElementById('revenueDecreeRenewalName');
        if (decreeNameInput) decreeNameInput.value = '';
        document.getElementById('revenueDecreeRenewalNameDropdown')?.classList.add('hidden');
        // Task 3: reset structured decree request state.
        _clearDecreeStructuredState();

        // Reset contractor section
        document.getElementById('revenueContractorSection')?.classList.add('hidden');
        const contractorSel = document.getElementById('revenueContractorName');
        if (contractorSel) contractorSel.value = '';

        // Re-enable save button
        const saveBtn = document.getElementById('saveRevenueBtn');
        if (saveBtn) { saveBtn.disabled = false; saveBtn.classList.remove('opacity-50', 'cursor-not-allowed'); }
    }

    // Load today's statistics
    async function loadTodayStats() {
        const SUPABASE_URL = 'https://qayhkvtgkflxvlhstiuz.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        const today = new Date().toISOString().split('T')[0];
        const viewAll = await canViewAllData();
        const userId = getCurrentUserId();

        if (!viewAll && !userId) {
            document.getElementById('todayStats').innerHTML = '<div class="text-center text-gray-400 py-8">لا توجد إيرادات اليوم</div>';
            return;
        }

        try {
            let query = `${SUPABASE_URL}/rest/v1/revenue_entries?select=department_id,sub_department_id,total_value,decree_number,created_by&revenue_date=eq.${today}`;

            if (!viewAll) {
                query += `&created_by=eq.${userId}`;
            }

            const response = await axios.get(query, { headers });
            const data = response.data;

            const totalRevenue = data.reduce((sum, r) => sum + r.total_value, 0);
            const totalEntries = data.length;

            const deptStats = {};
            data.forEach(r => {
                const dept = departments.find(d => d.id === r.department_id);
                const deptName = dept?.name_ar || 'غير معروف';
                deptStats[deptName] = (deptStats[deptName] || 0) + r.total_value;
            });

            const subDeptStats = {};
            data.forEach(r => {
                if (r.sub_department_id) {
                    const subDept = departments.find(d => d.id === r.sub_department_id);
                    const subDeptName = subDept?.name_ar || 'غير معروف';
                    subDeptStats[subDeptName] = (subDeptStats[subDeptName] || 0) + r.total_value;
                }
            });

            // OPTIMIZED: Batch fetch user names for stats
            const userMap = new Map();
            if (viewAll && data.length > 0) {
                const userIds = data.map(r => r.created_by).filter(id => id);
                const uniqueUserIds = [...new Set(userIds)];
                if (uniqueUserIds.length > 0) {
                    const batchNames = await fetchUserNamesBatch(uniqueUserIds);
                    for (const [id, name] of Object.entries(batchNames)) {
                        userMap.set(id, name);
                    }
                }
            }

            const userStats = {};
            for (const r of data) {
                let userName = 'غير معروف';
                if (viewAll && r.created_by) {
                    userName = userMap.get(r.created_by) || 'غير معروف';
                } else if (!viewAll) {
                    userName = 'أنا';
                }
                userStats[userName] = (userStats[userName] || 0) + r.total_value;
            }

            const statsHtml = `
                <div class="bg-blue-50 p-3 rounded-lg text-center">
                    <div class="text-2xl font-bold text-blue-600">${totalRevenue.toLocaleString()} ج.م</div>
                    <div class="text-sm text-gray-600">إجمالي إيرادات اليوم</div>
                </div>
                <div class="bg-green-50 p-3 rounded-lg text-center">
                    <div class="text-2xl font-bold text-green-600">${totalEntries}</div>
                    <div class="text-sm text-gray-600">عدد العمليات</div>
                </div>
                <div class="col-span-2">
                    <div class="font-semibold mb-2">حسب القسم الرئيسي:</div>
                    ${Object.entries(deptStats).map(([dept, amount]) => `
                        <div class="flex justify-between text-sm py-1 border-b">
                            <span>${dept}</span>
                            <span class="font-bold">${amount.toLocaleString()} ج.م</span>
                        </div>
                    `).join('')}
                    ${Object.keys(subDeptStats).length > 0 ? `
                        <div class="font-semibold mb-2 mt-3">حسب القسم الفرعي:</div>
                        ${Object.entries(subDeptStats).map(([dept, amount]) => `
                            <div class="flex justify-between text-sm py-1 border-b">
                                <span>${dept}</span>
                                <span class="font-bold">${amount.toLocaleString()} ج.م</span>
                            </div>
                        `).join('')}
                    ` : ''}
                    <div class="font-semibold mb-2 mt-3">حسب الموظف:</div>
                    ${Object.entries(userStats).map(([user, amount]) => `
                        <div class="flex justify-between text-sm py-1 border-b">
                            <span>${user}</span>
                            <span class="font-bold">${amount.toLocaleString()} ج.م</span>
                        </div>
                    `).join('')}
                </div>
            `;

            document.getElementById('todayStats').innerHTML = statsHtml;

        } catch(e) {
            console.error('Error loading today stats:', e);
            document.getElementById('todayStats').innerHTML = '<div class="text-center text-gray-400 py-8">لا توجد إيرادات اليوم</div>';
        }
    }

    // Module-level helper — renders one revenue table (direct or cross).
    // Each <tr> carries data-search (for instant show/hide) and data-revenue (for totals).
    function buildRevenueTableModule(rows, viewAll, adminUser) {
        if (rows.length === 0) return '<div class="text-center text-gray-400 py-4">لا توجد إدخالات</div>';
        const subTotal = rows.reduce((s, r) => s + (r.total_value || 0), 0);
        const colSpanBase = viewAll ? 11 : 10;
        return `
        <div class="overflow-x-auto">
        <table class="w-full text-sm border">
            <thead class="bg-gray-100 sticky top-0">
                <tr>
                    <th class="p-2 border">التاريخ</th>
                    <th class="p-2 border">رقم القرار</th>
                    <th class="p-2 border">المريض</th>
                    <th class="p-2 border">الرقم القومي</th>
                    <th class="p-2 border">القسم المقدم للخدمة</th>
                    <th class="p-2 border">القسم المحصل للإيراد</th>
                    <th class="p-2 border">الفئة المالية</th>
                    <th class="p-2 border">نوع الخدمة</th>
                    <th class="p-2 border">المتعاقد</th>
                    <th class="p-2 border">القيمة (ج.م)</th>
                    ${viewAll ? '<th class="p-2 border">تم بواسطة</th>' : ''}
                    <th class="p-2 border">ملاحظات</th>
                    <th class="p-2 border">إجراءات</th>
                </tr>
            </thead>
            <tbody>
                ${rows.map(r => {
                    const searchKey = [r.patients?.name, String(r.patients?.national_id || ''), r.decree_number, r.main_department?.name_ar, r.sub_department?.name_ar].filter(Boolean).join(' ').toLowerCase().replace(/"/g, '&quot;');
                    const svcType = r.service_type ? (r.service_type === 'أخرى' ? `أخرى (${r.service_type_other || '-'})` : r.service_type) : '-';
                    return `
                    <tr class="border-b hover:bg-gray-50" data-search="${searchKey}" data-revenue="${r.total_value || 0}">
                        <td class="p-2 border">${r.revenue_date}<\/td>
                        <td class="p-2 border font-mono">${r.decree_number || '-'}<\/td>
                        <td class="p-2 border">${r.patients?.name || '-'}<\/td>
                        <td class="p-2 border">${r.patients?.national_id || '-'}<\/td>
                        <td class="p-2 border">${r.main_department?.name_ar || '-'}${r.economy_actual_department_name ? `<div class="mt-0.5 text-sky-700 bg-sky-50 border border-sky-200 rounded px-1 inline-block text-xs">📍 ${r.economy_actual_department_name}<\/div>` : ''}<\/td>
                        <td class="p-2 border">${r.sub_department?.name_ar || '-'}<\/td>
                        <td class="p-2 border">${r.financial_categories?.category_name || '-'}<\/td>
                        <td class="p-2 border ${r.service_type === 'دواء' ? 'text-teal-700 font-semibold' : ''}">${svcType}<\/td>
                        <td class="p-2 border">${r.contractor_name || '-'}<\/td>
                        <td class="p-2 border font-bold">${(r.total_value || 0).toLocaleString()} ج.م<\/td>
                        ${viewAll ? `<td class="p-2 border">${r.created_by_name || '-'}<\/td>` : ''}
                        <td class="p-2 border">${r.notes || '-'}<\/td>
                        <td class="p-2 border whitespace-nowrap">
                            <button onclick="editRevenueEntry(${r.id})" class="text-blue-500 hover:text-blue-700 text-sm"><i class="ri-edit-line"><\/i> تعديل<\/button>
                            ${adminUser ? `<button onclick="deleteRevenueEntry(${r.id})" class="text-red-500 hover:text-red-700 text-sm mr-2"><i class="ri-delete-bin-line"><\/i> حذف<\/button>` : ''}
                        <\/td>
                    <\/tr>`;
                }).join('')}
            </tbody>
            <tfoot class="bg-gray-100 font-bold">
                <tr><td colspan="${colSpanBase}" class="p-2 border text-left">الإجمالي (${rows.length} عملية)<\/td><td class="p-2 border">${subTotal.toLocaleString()} ج.م<\/td><td colspan="2" class="p-2 border"><\/td><\/tr>
            </tfoot>
        </table>
        </div>`;
    }

    // Generate revenue report - OPTIMIZED with batch user name fetching
    async function generateRevenueReport() {
        const startDate = document.getElementById('revenueReportStartDate').value;
        const endDate = document.getElementById('revenueReportEndDate').value;
        const departmentId = document.getElementById('revenueReportDepartment').value;
        const subDepartmentId = document.getElementById('revenueReportSubDepartment').value;
        const financialCategoryId = document.getElementById('revenueReportFinancialCategory').value;
        const filterUserId = document.getElementById('revenueReportUser')?.value || 'all';

        if (!startDate || !endDate) {
            window.showToast('الرجاء اختيار الفترة الزمنية', 'error');
            return;
        }

        const SUPABASE_URL = 'https://qayhkvtgkflxvlhstiuz.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        const userId = getCurrentUserId();
        const viewAll = await canViewAllData();
        const adminUser = await isAdminUser();

        if (!viewAll && !userId) {
            window.showToast('الرجاء تسجيل الدخول لعرض التقرير', 'error');
            return;
        }

        try {
            let query = `${SUPABASE_URL}/rest/v1/revenue_entries?select=*,patients(name,national_id),financial_categories(category_name)&revenue_date=gte.${startDate}&revenue_date=lte.${endDate}&order=revenue_date.desc`;

            if (departmentId !== 'all') {
                query += `&department_id=eq.${departmentId}`;
            }
            if (subDepartmentId !== 'all') {
                query += `&sub_department_id=eq.${subDepartmentId}`;
            }
            if (financialCategoryId !== 'all') {
                query += `&financial_category_id=eq.${financialCategoryId}`;
            }
            if (!viewAll) {
                query += `&created_by=eq.${userId}`;
            } else if (filterUserId !== 'all') {
                // Only privileged roles ever see this filter (dropdown is hidden
                // otherwise), so this never conflicts with the !viewAll branch above.
                query += `&created_by=eq.${filterUserId}`;
            }

            // dept_viewer: restrict to their allowed departments (overrides any user selection)
            const allowedDepts = window.currentUserAllowedDeptIds || [];
            if (allowedDepts.length > 0 && departmentId === 'all') {
                // Replace any department filter with allowed scope
                query = query.replace(/&department_id=eq\.\d+/, '');
                query += `&department_id=in.(${allowedDepts.join(',')})`;
            }

            // Use paginated fetch to get ALL rows beyond the default 1000-row Supabase cap
            let data = await fetchAllPages(query, headers);

            // Resolve department names client-side from already-loaded departments array
            data = data.map(r => ({
                ...r,
                main_department: { name_ar: departments.find(d => d.id === r.department_id)?.name_ar || '-' },
                sub_department: { name_ar: departments.find(d => d.id === r.sub_department_id)?.name_ar || '-' },
                economy_actual_department_name: r.economy_actual_department_id
                    ? (departments.find(d => d.id === r.economy_actual_department_id)?.name_ar || '-')
                    : null
            }));

            // OPTIMIZED: Batch fetch ALL user names in ONE API call
            if (viewAll && data.length > 0) {
                const userIds = data.map(r => r.created_by).filter(id => id);
                if (userIds.length > 0) {
                    const userNames = await fetchUserNamesBatch(userIds);
                    for (let i = 0; i < data.length; i++) {
                        data[i].created_by_name = userNames[data[i].created_by] || 'غير معروف';
                    }
                }
            }

            currentRevenueData = data.map(r => ({
                ...r,
                created_by_name: r.created_by_name || 'غير معروف'
            }));

            // Store for client-side search filtering (persists across report re-renders)
            window._revenueEntriesData    = currentRevenueData;
            window._revenueReportMode     = true;
            window._revenueReportViewAll  = viewAll;

            const totalRevenue = currentRevenueData.reduce((sum, r) => sum + r.total_value, 0);
            const totalPatients = new Set(currentRevenueData.map(r => r.patient_id)).size;

            const deptSummary = {};
            currentRevenueData.forEach(r => {
                const deptName = r.main_department?.name_ar || 'غير معروف';
                deptSummary[deptName] = (deptSummary[deptName] || 0) + r.total_value;
            });

            document.getElementById('revenueSummaryCards').innerHTML = `
                <div class="bg-blue-50 p-3 rounded-lg text-center">
                    <div class="text-xl font-bold text-blue-600">${totalRevenue.toLocaleString()} ج.م</div>
                    <div class="text-xs text-gray-600">إجمالي الإيرادات</div>
                </div>
                <div class="bg-green-50 p-3 rounded-lg text-center">
                    <div class="text-xl font-bold text-green-600">${totalPatients}</div>
                    <div class="text-xs text-gray-600">عدد المرضى</div>
                </div>
                <div class="bg-purple-50 p-3 rounded-lg text-center">
                    <div class="text-xl font-bold text-purple-600">${currentRevenueData.length}</div>
                    <div class="text-xs text-gray-600">عدد العمليات</div>
                </div>
                <div class="bg-orange-50 p-3 rounded-lg text-center">
                    <div class="text-xl font-bold text-orange-600">${Object.keys(deptSummary).length}</div>
                    <div class="text-xs text-gray-600">الأقسام النشطة</div>
                </div>
            `;

            if (currentRevenueData.length === 0) {
                document.getElementById('revenueReportResults').innerHTML = '<div class="text-center text-gray-400 py-8">لا توجد بيانات في هذه الفترة</div>';
                return;
            }

            // Split into direct (main=sub) and cross (main≠sub)
            const directData = currentRevenueData.filter(r => r.department_id === r.sub_department_id);
            const crossData  = currentRevenueData.filter(r => r.department_id !== r.sub_department_id);

            // Preserve any active search term so re-renders don't lose the filter
            const existingSearch = document.getElementById('revenueEntrySearch')?.value || '';

            document.getElementById('revenueReportResults').innerHTML = `
                <!-- Persistent search bar — stays visible across all report views -->
                <div class="mb-3 flex flex-wrap gap-2 items-center">
                    <div class="flex-1 min-w-[200px] relative">
                        <input type="text" id="revenueEntrySearch"
                               value="${existingSearch.replace(/"/g, '&quot;')}"
                               placeholder="🔍  بحث بالاسم، الرقم القومي، رقم القرار، أو القسم..."
                               class="w-full p-2 pl-8 border rounded-lg text-sm focus:ring-2 focus:ring-blue-300"
                               oninput="filterRevenueEntries()">
                    </div>
                    <div id="revenueEntriesSummary"
                         class="text-sm bg-blue-50 border border-blue-200 rounded-lg px-3 py-2 whitespace-nowrap">
                        <strong>إجمالي الإيرادات:</strong> ${totalRevenue.toLocaleString()} ج.م
                        &nbsp;|&nbsp; <strong>عدد العمليات:</strong> ${currentRevenueData.length}
                    </div>
                </div>
                ${adminUser ? `<div class="mb-2 px-3 py-1.5 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700 font-semibold">
                    🔐 وضع المدير العام — صلاحية الحذف مفعّلة لحسابك فقط
                </div>` : ''}
                <!-- Report tables — replaced by filterRevenueEntries on search -->
                <div id="revenueReportContent">
                    <div class="mb-6">
                        <div class="flex items-center gap-2 mb-3">
                            <span class="inline-block w-3 h-3 rounded-full bg-emerald-500"></span>
                            <h3 class="font-bold text-emerald-700">الإيرادات المباشرة <span class="text-gray-500 font-normal text-sm">(القسم المقدم = القسم المحصل)</span></h3>
                            <span class="ml-auto text-sm font-bold text-emerald-700">${directData.reduce((s,r)=>s+r.total_value,0).toLocaleString()} ج.م</span>
                        </div>
                        ${buildRevenueTableModule(directData, viewAll, adminUser)}
                    </div>
                    <div>
                        <div class="flex items-center gap-2 mb-3">
                            <span class="inline-block w-3 h-3 rounded-full bg-orange-500"></span>
                            <h3 class="font-bold text-orange-700">الخدمات المتقاطعة <span class="text-gray-500 font-normal text-sm">(قسم مقدم الخدمة يختلف عن قسم التحصيل)</span></h3>
                            <span class="ml-auto text-sm font-bold text-orange-700">${crossData.reduce((s,r)=>s+r.total_value,0).toLocaleString()} ج.م</span>
                        </div>
                        ${buildRevenueTableModule(crossData, viewAll, adminUser)}
                    </div>
                </div>
            `;

        } catch(e) {
            console.error('Report error:', e);
            window.showToast('خطأ في إنشاء التقرير: ' + (e.response?.data?.message || e.message), 'error');
        }
    }

    function buildExportRows(rows) {
        return rows.map(r => ({
            'التاريخ': r.revenue_date,
            'رقم القرار': r.decree_number || '-',
            'المريض': r.patients?.name || '-',
            'الرقم القومي': r.patients?.national_id || '-',
            'القسم المقدم للخدمة': r.main_department?.name_ar || '-',
            'القسم المحصل للإيراد': r.sub_department?.name_ar || '-',
            'الفئة المالية': r.financial_categories?.category_name || '-',
            'نوع الخدمة': r.service_type ? (r.service_type === 'أخرى' ? `أخرى - ${r.service_type_other || ''}` : r.service_type) : '-',
            'القسم الفعلي (اقتصادي)': r.economy_actual_department_name || '-',
            'اسم المتعاقد': r.contractor_name || '-',
            'يحتاج تجديد قرار': r.needs_decree_renewal === true ? 'نعم' : (r.needs_decree_renewal === false ? 'لا' : '-'),
            'اسم القرار المطلوب تجديده': r.decree_renewal_name || '-',
            'القيمة (ج.م)': r.total_value,
            'تم بواسطة': r.created_by_name || '-',
            'ملاحظات': r.notes || '-'
        }));
    }

    function exportDirectToExcel() {
        const rows = currentRevenueData.filter(r => r.department_id === r.sub_department_id);
        if (!rows.length) { window.showToast('لا توجد إيرادات مباشرة للتصدير', 'error'); return; }
        const ws = XLSX.utils.json_to_sheet(buildExportRows(rows));
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, 'الإيرادات المباشرة');
        XLSX.writeFile(wb, `direct_revenue_${new Date().toISOString().slice(0,10)}.xlsx`);
        window.showToast('تم تصدير الإيرادات المباشرة بنجاح', 'success');
    }

    function exportCrossToExcel() {
        const rows = currentRevenueData.filter(r => r.department_id !== r.sub_department_id);
        if (!rows.length) { window.showToast('لا توجد خدمات متقاطعة للتصدير', 'error'); return; }
        const ws = XLSX.utils.json_to_sheet(buildExportRows(rows));
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, 'الخدمات المتقاطعة');
        XLSX.writeFile(wb, `cross_revenue_${new Date().toISOString().slice(0,10)}.xlsx`);
        window.showToast('تم تصدير الخدمات المتقاطعة بنجاح', 'success');
    }

    function printRevenueReport() {
        const content = document.getElementById('revenueReportResults').innerHTML;
        const summary = document.getElementById('revenueSummaryCards').innerHTML;
        const startDate = document.getElementById('revenueReportStartDate').value;
        const endDate = document.getElementById('revenueReportEndDate').value;

        const printWindow = window.open('', '_blank');
        printWindow.document.write(`
            <html dir="rtl">
            <head><title>تقرير الإيرادات - ${startDate} إلى ${endDate}</title>
            <style>
                body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; margin: 20px; font-size: 12px; }
                table { width: 100%; border-collapse: collapse; margin-top: 20px; }
                th, td { border: 1px solid #ddd; padding: 6px; text-align: right; }
                th { background-color: #f2f2f2; }
                .summary { display: flex; gap: 20px; margin-bottom: 20px; flex-wrap: wrap; }
                .summary-card { padding: 10px; border: 1px solid #ddd; border-radius: 5px; text-align: center; min-width: 120px; }
                @media print {
                    body { margin: 0; padding: 10px; }
                }
            </style>
            </head>
            <body>
            <h2>تقرير الإيرادات</h2>
            <p>الفترة: من ${startDate} إلى ${endDate}</p>
            <div class="summary">${summary}</div>
            ${content}
            </body>
            </html>
        `);
        printWindow.document.close();
        printWindow.print();
    }

    function setupClickOutside() {
        document.addEventListener('click', function(e) {
            const dropdown = document.getElementById('revenuePatientDropdown');
            const searchInput = document.getElementById('revenuePatientSearch');
            if (dropdown && searchInput) {
                if (!searchInput.contains(e.target) && !dropdown.contains(e.target)) {
                    dropdown.classList.add('hidden');
                }
            }

            const decreeDropdown = document.getElementById('revenueDecreeRenewalNameDropdown');
            const decreeInput = document.getElementById('revenueDecreeRenewalName');
            if (decreeDropdown && decreeInput) {
                if (!decreeInput.contains(e.target) && !decreeDropdown.contains(e.target)) {
                    decreeDropdown.classList.add('hidden');
                }
            }
        });
    }

    function attachEventListeners() {
        const searchInput = document.getElementById('revenuePatientSearch');
        if (searchInput) {
            searchInput.removeEventListener('input', searchPatientsForRevenue);
            searchInput.addEventListener('input', searchPatientsForRevenue);
        }

        const today = todayISO();
        const dateInput = document.getElementById('revenueDate');
        if (dateInput) {
            dateInput.value = today;
            // Same grace-period constraint as clearRevenueForm().
            dateInput.min = minAllowedRevenueDateISO();
            dateInput.max = today;
        }

        const now = new Date();
        const firstDay = new Date(now.getFullYear(), now.getMonth(), 1).toISOString().split('T')[0];
        const lastDay = new Date(now.getFullYear(), now.getMonth() + 1, 0).toISOString().split('T')[0];

        const startDateInput = document.getElementById('revenueReportStartDate');
        const endDateInput = document.getElementById('revenueReportEndDate');
        if (startDateInput) startDateInput.value = firstDay;
        if (endDateInput) endDateInput.value = lastDay;

        setupClickOutside();
    }

    async function init() {
        console.log('💰 Initializing Revenue Management Module...');

        try {
            createRevenueSection();
            addRevenueSidebarButton();
            await loadRevenueData();
            attachEventListeners();
            await loadTodayStats();
            // EGRESS FIX: the report used to be generated here on every page load and was
            // immediately overwritten by the entries list below (same container). The report is
            // now generated only when the user clicks the report button.
            await loadRevenueEntriesList();

            window.searchPatientsForRevenue = searchPatientsForRevenue;
            window.selectPatientForRevenue = selectPatientForRevenue;
            window.saveRevenueEntry = saveRevenueEntry;
            window.editRevenueEntry = editRevenueEntry;
            window.cancelEditRevenue = cancelEditRevenue;
            window.deleteRevenueEntry = deleteRevenueEntry;
            window.loadDeletedRevenueEntries = loadDeletedRevenueEntries;
            window.generateRevenueReport = generateRevenueReport;
            window.exportDirectToExcel = exportDirectToExcel;
            window.exportCrossToExcel = exportCrossToExcel;
            window.printRevenueReport = printRevenueReport;
            window.onMainDeptChange = onMainDeptChange;
            window.onServiceTypeChange = onServiceTypeChange;
            window.onNeedsDecreeRenewalChange = onNeedsDecreeRenewalChange;
            window.filterDecreeRenewalNames = filterDecreeRenewalNames;
            window.selectDecreeRenewalName = selectDecreeRenewalName;
            window.printRevenueReceipt = printRevenueReceipt;
            window.filterRevenueEntries = filterRevenueEntries;
            // Task 3: structured decree request handlers (called from inline HTML).
            window.onRevenueTumorTypeChange = onRevenueTumorTypeChange;
            window.filterRevenuePlanSearch = filterRevenuePlanSearch;
            window.selectRevenuePlan = selectRevenuePlan;

            console.log('✅ Revenue Management Module ready');
            window.revenueModuleReady = true;

        } catch(e) {
            console.error('❌ Revenue Management Module failed:', e);
            window.revenueModuleReady = false;
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();