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

// EGRESS FIX: the entries list and the revenue report used `select=*` (every column of
// revenue_entries - ~40 of them - for up to thousands of rows). These screens only read the
// columns below (renderRevenueRows, buildRevenueTableModule, buildExportRows, summary cards).
// decree_tumor_type_custom is only ever READ by this app; if the column does not exist the
// server answers 400, and the callers retry once without it (see _revSelectRetry).
const REV_COLS_BASE = 'id,revenue_date,decree_number,department_id,sub_department_id,economy_actual_department_id,'
    + 'patient_id,financial_category_id,total_value,service_type,service_type_other,contractor_name,created_by,'
    + 'needs_decree_renewal,decree_renewal_name,decree_tumor_type,notes';
let _revHasTumorCustom = true;
// surgery_service_kind ('surgery' | 'endoscopy') is the NEW column added for the
// العمليات department's (id 9) جراحه / مناظير choice (moved from الجراحات, which is now a regular department). Like decree_tumor_type_custom it is
// optional on the read side: if the migration has not been run yet the server answers
// 400 and the list/report simply retry without it (see _revSelectRetry) instead of
// breaking the whole screen.
let _revHasSurgeryKind = true;
function revEntryCols() {
    return REV_COLS_BASE + (_revHasTumorCustom ? ',decree_tumor_type_custom' : '')
        + (_revHasSurgeryKind ? ',surgery_service_kind' : '')
        + ',patients(name,national_id)';
}
async function _revSelectRetry(query, run) {
    try { return await run(query); }
    catch (e) {
        if (e && e.response && e.response.status === 400 && (_revHasTumorCustom || _revHasSurgeryKind)) {
            // Step 1: assume only the NEW column is missing (keeps tumor-custom working).
            if (_revHasSurgeryKind) {
                _revHasSurgeryKind = false;
                try { return await run(query.replace(',surgery_service_kind', '')); }
                catch (e2) {
                    if (!(_revHasTumorCustom && e2 && e2.response && e2.response.status === 400)) throw e2;
                    e = e2;
                }
            }
            // Step 2: the tumor-custom column is missing too.
            if (_revHasTumorCustom) {
                _revHasTumorCustom = false;
                return await run(query.replace(',surgery_service_kind', '').replace(',decree_tumor_type_custom', ''));
            }
        }
        throw e;
    }
}
    let patientSearchTimeout = null;
    let editingRevenueId = null;

    // ═══ PERFORMANCE SETTINGS (revenue entries table) ═══════════════════════════
    // The entries table shows ONLY the last REV_LIST_LIMIT entries. Nothing is sent to the
    // server while the user types: a search is ONE request, fired by the search button / Enter.
    const REV_LIST_LIMIT      = 25;     // rows shown by default
    const REV_SEARCH_LIMIT    = 100;    // max rows a server search returns
    const REV_RENDER_CAP      = 500;    // report: max rows drawn per table (totals/export still use ALL rows)
    const REV_LIST_MIN_GAP_MS = 20000;  // non-forced list reloads closer than this are skipped
    let _revListInFlight = null;
    let _revListLastAt   = 0;
    let _revUserNameCache = {};

    // financial_categories used to be a per-row server join (~15% of every payload). The
    // categories are already loaded in memory, so resolve the name here instead.
    function _revAttachCategory(rows) {
        const m = new Map((financialCategories || []).map(c => [String(c.id), c.category_name]));
        return rows.map(r => {
            const nm = r.financial_category_id != null ? m.get(String(r.financial_category_id)) : null;
            return { ...r, financial_categories: nm ? { category_name: nm } : null };
        });
    }

    // Only ask the server for user names we have not seen yet.
    async function _revResolveUserNames(data) {
        const need = [...new Set(data.map(r => r.created_by).filter(id => id && !(id in _revUserNameCache)))];
        if (need.length) {
            const names = await fetchUserNamesBatch(need);
            Object.assign(_revUserNameCache, names || {});
        }
        data.forEach(r => { r.created_by_name = _revUserNameCache[r.created_by] || 'غير معروف'; });
    }

    // Report fetch WITHOUT the extra count=exact request, in small waves (3 pages at a time
    // instead of 20+ at once) and with a stable order (see generateRevenueReport).
    async function _revFetchRows(baseQuery, headers, pageSize = 1000, wave = 3) {
        async function page(offset) {
            const url = `${baseQuery}&limit=${pageSize}&offset=${offset}`;
            for (let attempt = 0; ; attempt++) {
                try { const r = await axios.get(url, { headers }); return r.data || []; }
                catch (e) {
                    const st = e && e.response && e.response.status;
                    if ((st && st >= 400 && st < 500) || attempt >= 2) throw e;   // 4xx: caller decides (column retry)
                    await new Promise(res => setTimeout(res, 800 * Math.pow(2, attempt)));
                }
            }
        }
        const out = [];
        let offset = 0;
        while (true) {
            const results = await Promise.all(Array.from({ length: wave }, (_, i) => page(offset + i * pageSize)));
            let done = false;
            for (const r of results) { for (const row of r) out.push(row); if (r.length < pageSize) { done = true; break; } }
            if (done || out.length >= 200000) break;
            offset += wave * pageSize;
        }
        return out;
    }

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
        // The Economy department is being renamed to "Private Patients Department".
        if (/private\s*patient/i.test(deptName)) return true;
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
    // "Other" lets staff record a center that is not in the list above: picking it
    // opens a small dialog where the center's name is typed/pasted. The name that
    // is typed is what gets stored in contractor_name (so reports show the real
    // center name, not the word "Other").
    const CONTRACTOR_OTHER_VALUE = 'Other';
    function isSatelliteDaycareDept(dept) {
        return !!dept && dept.name_ar === SATELLITE_DAYCARE_DEPT_NAME;
    }

    // Satellite Daycare patients are NOT hospital patients — they only come to
    // collect a medication from the satellite pharmacy, so there is no real patient
    // file to attach the revenue to. Every Satellite Daycare submission is therefore
    // saved against ONE fixed placeholder row in the patients table (looked up by
    // name; see ensureSatellitePatient). Because all of those entries share one
    // patient_id, the dashboard / revenue-stats / PowerPoint count each Satellite
    // Daycare ENTRY as one patient for that department instead of counting unique
    // patient ids (which would always be 1).
    const SATELLITE_PATIENT_NAME = 'Satellite Daycare Patient';
    const SATELLITE_PATIENT_NATIONAL_ID = 'SATELLITE-DAYCARE';
    let _satellitePatient = null; // { id, name, national_id } once resolved

    // ── Surgery department: surgery vs. endoscopy ────────────────────────────
    // The العمليات department (id 9) takes one extra mandatory choice per entry —
    // surgery (جراحه) or endoscopy (مناظير). الجراحات (id 6) is a regular department again. Stored in revenue_entries.surgery_service_kind
    // as 'surgery' / 'endoscopy'. NOTE: this is NOT the same field as service_type
    // (دواء / تحليل دم / ...), which surgery entries still carry independently.
    // Matched by name (same convention as the other keyword lists). Deliberately does NOT match الجراحات any more.
    const SURGERY_DEPT_KEYWORDS = ['العمليات'];
    const SURGERY_KINDS = { surgery: 'جراحه', endoscopy: 'مناظير' };
    function isSurgeryDept(dept) {
        return !!dept && !!dept.name_ar && SURGERY_DEPT_KEYWORDS.some(kw => dept.name_ar.includes(kw));
    }
    function surgeryKindLabel(r) {
        return (r && r.surgery_service_kind && SURGERY_KINDS[r.surgery_service_kind]) || '';
    }

    // ── Treasury Pay-In Slip config (ايصال توريد نقديه بالخزينه) ──────────────
    // A FULLY STANDALONE module — own patient search, own manually-entered
    // amount, own optional department field. Deliberately NOT tied to the
    // revenue-entry save flow: most procedure types here don't map onto "the
    // revenue entry just saved" (administrative/financial line items with no
    // providing department, a co-pay % rather than a full service value, an
    // inpatient deposit with no service value at all yet). Its own values
    // are never added into revenue_entries totals — kept as a fully separate
    // figure, structured so a future dashboard can total it on its own.
    // Stored in treasury_payins with its own independent, sequential
    // numbering (payin_number) — separate from revenue_entries.id.
    const TREASURY_PAYINS_TABLE = 'treasury_payins';
    const TREASURY_PAYINS_DELETED_TABLE = 'treasury_payins_deleted';

    // "كشف - د/" doctor consultations are NOT tied to a department — when
    // this marker is picked, the form instead asks for the doctor's name
    // (pick from the list below, or type one in if not listed). The stored
    // procedure_type becomes "كشف - د/ <name>".
    const PAYSLIP_DOCTOR_MARKER = 'كشف - د/';
    const PAYSLIP_DOCTOR_NAMES = [
        'محمد طارق', 'شيماء لاشين', 'محمد الكيلاني', 'شريف نجيب',
        'تامر النحاس', 'خالد عبد العزيز', 'البروفسير', 'حنان عزت',
        'احمد مرسي', 'امينة العيسوي', 'احمد نجيب', 'احمد حامد',
        'احمد الحسيني', 'نرمين مصطفي',
    ];

    const PAYSLIP_PROCEDURE_TYPES = [
        'خدمات غير مغطاه', 'فتح ملف', PAYSLIP_DOCTOR_MARKER, 'تحاليل',
        'دخول معمل بزل', 'اشعة', 'Day Care', 'مرافق', 'بنك الدم',
        'تسوية الحساب', 'استرداد', 'غيار', 'نسبه تحمل', 'دفعة تحت الحساب',
        'الأدوية', 'المستلزمات', 'كشف', 'Daycare', 'الطوارئ', 'الباثولوجي',
        'كشف - الجمارك', 'حجز بالداخل', 'جراحه', 'كشف نسبه تحمل',
        'طباعة افلام','زرع نخاع',
    ];
    // Procedure types that ARE an actual clinical department's service — the
    // main-department dropdown appears only for these. Doctor consultations
    // (PAYSLIP_DOCTOR_MARKER) are explicitly excluded — "nothing to be
    // linked to a specific department" — as are all administrative/
    // financial line items (فتح ملف / مرافق / تسوية الحساب / نسبة تحمل /
    // دفعة تحت الحساب / استرداد / دخول معمل بزل / المستلزمات / حجز بالداخل
    // / غيار).
    const PAYSLIP_DEPT_LINKED_TYPES = new Set([
        'تحاليل', 'اشعة', 'طباعة افلام', 'بنك الدم', 'الباثولوجي',
        'Day Care', 'Daycare', 'الطوارئ', 'جراحه', 'الأدوية', 'كشف',
        'كشف - الجمارك', 'كشف نسبه تحمل',
    ]);
    // The advance-payment type, and the two types that later reconcile it —
    // when the user picks a settlement type, the form looks up this
    // patient's prior دفعة تحت الحساب slips so one can be linked via
    // related_payin_id (amount shown for reference — never auto-copied).
    const PAYSLIP_ADVANCE_TYPE = 'دفعة تحت الحساب';
    const PAYSLIP_SETTLEMENT_TYPES = ['تسوية الحساب', 'استرداد'];

    let editingPayslipId = null;          // id of the treasury_payins row currently being edited (list view)
    let _payslipSelectedPatientId = null;
    let _payslipSelectedAdvance = null;   // { id, number, amount } of the linked دفعة تحت الحساب slip, for settlement/refund types

    // A row starting with "كشف - د/ <name>" is a doctor consultation —
    // pulls the doctor's name back out for editing.
    function parseConsultationDoctor(procedureType) {
        const prefix = PAYSLIP_DOCTOR_MARKER + ' ';
        if (typeof procedureType === 'string' && procedureType.startsWith(prefix)) {
            return procedureType.slice(prefix.length).trim();
        }
        return null;
    }

    function payslipDoctorOptionsHtml(selectedName) {
        const isKnown = PAYSLIP_DOCTOR_NAMES.includes(selectedName);
        return `<option value="">اختر اسم الطبيب</option>` +
            PAYSLIP_DOCTOR_NAMES.map(n => `<option value="${n}" ${n === selectedName ? 'selected' : ''}>${n}</option>`).join('') +
            `<option value="__other__" ${(!isKnown && selectedName) ? 'selected' : ''}>أخرى (اكتب الاسم)</option>`;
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
        const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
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
        // Old name "الاقتصادي" and the new name "Private Patients Department" (a typo'd
        // "Departement" is tolerated too) both identify the same department.
        if (/private\s*patient/i.test(deptName)) return true;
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
        const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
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
                        <p id="revenueSatellitePatientNote" class="hidden text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg p-2 mt-2">
                            قسم Satellite Daycare: يتم ربط كل إيراد تلقائياً بالمريض الثابت «${SATELLITE_PATIENT_NAME}» — لا حاجة لاختيار مريض.
                        </p>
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
                         SURGERY / ENDOSCOPY — appears only when main dept = العمليات (id 9).
                         Mandatory. Stored in surgery_service_kind and used by the
                         dashboard + PowerPoint to show how much of the operations
                         department's total came from endoscopy services.
                    ═══════════════════════════════════════════════════════════ -->
                    <div id="surgeryKindSection" class="hidden mb-4 p-3 bg-violet-50 border border-violet-300 rounded-xl">
                        <label class="block text-sm font-bold mb-2 text-violet-700">تصنيف الخدمة بقسم العمليات *</label>
                        <select id="revenueSurgeryKind" class="w-full p-2 border rounded-lg">
                            <option value="">اختر: جراحه / مناظير</option>
                            <option value="surgery">جراحه</option>
                            <option value="endoscopy">مناظير</option>
                        </select>
                        <p class="text-xs text-violet-600 mt-1">اختر «مناظير» إذا كانت الخدمة منظاراً، وإلا اختر «جراحه».</p>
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
                        <select id="revenueContractorName" class="w-full p-2 border rounded-lg" onchange="onContractorChange()">
                            <option value="">اختر المتعاقد</option>
                            ${CONTRACTOR_OPTIONS.map(c => `<option value="${c}">${c}</option>`).join('')}
                            <option value="${CONTRACTOR_OTHER_VALUE}">Other</option>
                        </select>
                        <input type="hidden" id="revenueContractorOtherName">
                        <div id="revenueContractorOtherChip" class="hidden mt-2 flex items-center justify-between gap-2 p-2 bg-white border border-amber-300 rounded-lg text-sm">
                            <span>المركز: <strong id="revenueContractorOtherText"></strong></span>
                            <button type="button" onclick="openOtherCenterDialog()" class="text-blue-600 text-xs underline">تعديل</button>
                        </div>
                    </div>

                    <div class="mb-4">
                        <label class="block text-sm font-medium mb-2">الفئة المالية *</label>
                        <select id="revenueFinancialCategory" class="w-full p-2 border rounded-lg">
                            <option value="">اختر الفئة المالية</option>
                        </select>
                        <p id="revenueSatelliteCategoryNote" class="hidden text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg p-2 mt-2">
                            قسم Satellite Daycare: الفئة المالية ثابتة دائماً (اقتصادي) — لا يمكن تغييرها.
                        </p>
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
        const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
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

            const payslipDeptSelect = document.getElementById('payslipMainDepartment');
            if (payslipDeptSelect) {
                payslipDeptSelect.innerHTML = '<option value="">اختر القسم</option>' +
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

            // Custom dropdown order: pinned categories first (by id), then the rest alphabetically.
            // Sorting the shared array once means all three dropdowns below get the same order.
            const PINNED_CATEGORY_ORDER = [4, 1, 6, 2]; // نفقة الدوله, التأمين الصحي الحكومي, تأمين صحي شامل, اقتصادي
            financialCategories = [...financialCategories].sort((a, b) => {
                const ai = PINNED_CATEGORY_ORDER.indexOf(a.id);
                const bi = PINNED_CATEGORY_ORDER.indexOf(b.id);
                if (ai !== -1 && bi !== -1) return ai - bi;
                if (ai !== -1) return -1;
                if (bi !== -1) return 1;
                return (a.category_name || '').trim().localeCompare((b.category_name || '').trim(), 'ar');
            });

            // Deactivated categories (is_active = false) stay in `financialCategories` so old
            // entries still resolve their name and the report filter can still find them, but
            // they are NOT offered when creating a new entry / payslip.
            const activeFinancialCategories = financialCategories.filter(c => c.is_active !== false);

            const catSelect = document.getElementById('revenueFinancialCategory');
            if (catSelect) {
                catSelect.innerHTML = '<option value="">اختر الفئة المالية</option>' + 
                    activeFinancialCategories.map(c => `<option value="${c.id}">${c.category_name}</option>`).join('');
            }

            const payslipCatSelect = document.getElementById('payslipFinancialCategory');
            if (payslipCatSelect) {
                payslipCatSelect.innerHTML = '<option value="">اختر الفئة المالية</option>' +
                    activeFinancialCategories.map(c => `<option value="${c.id}">${c.category_name}</option>`).join('');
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

    // ── Search term → ONE server filter ────────────────────────────────────────
    // mode: auto | name | nid | decree.   auto: letters only → name; 8+ digits → national id;
    // anything else containing a digit (short numbers, 123/2026, AB-12 ...) → decree number.
    function _revBuildSearch(term, mode) {
        const t = String(term || '').replace(/[%*,()\\"]/g, ' ').replace(/\s+/g, ' ').trim();
        if (!t) return null;
        let m = mode || 'auto';
        if (m === 'auto') {
            if (!/\d/.test(t)) m = 'name';
            else if (/^\d{8,}$/.test(t)) m = 'nid';
            else m = 'decree';
        }
        const pat = encodeURIComponent('*' + t.replace(/ /g, '*') + '*');
        if (m === 'name')   return { mode: m, inner: true,  filter: `&patients.name=ilike.${pat}` };
        if (m === 'nid')    return { mode: m, inner: true,  filter: `&patients.national_id=ilike.${pat}` };
        return                     { mode: 'decree', inner: false, filter: `&decree_number=ilike.${pat}` };
    }

    function _revEsc(v) { return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;'); }

    // Shared search bar (list mode = server search, report mode = filter of rows already loaded).
    function _revSearchBarHtml({ value = '', listMode = true, mode = 'auto', summary = '' }) {
        const sel = (v, l) => `<option value="${v}" ${mode === v ? 'selected' : ''}>${l}</option>`;
        return `
            <div class="mb-3 flex flex-wrap gap-2 items-center">
                <div class="flex-1 min-w-[260px] flex flex-wrap gap-2">
                    <input type="text" id="revenueEntrySearch" value="${_revEsc(value)}"
                           placeholder="${listMode ? 'اكتب الاسم أو الرقم القومي أو رقم القرار ثم اضغط بحث' : 'بحث داخل نتائج التقرير ثم اضغط بحث'}"
                           class="flex-1 min-w-[180px] p-2 border rounded-lg text-sm focus:ring-2 focus:ring-blue-300"
                           onkeydown="if(event.key==='Enter'){event.preventDefault();filterRevenueEntries();}">
                    ${listMode ? `<select id="revenueEntrySearchMode" class="p-2 border rounded-lg text-sm">
                        ${sel('auto', 'تلقائي')}${sel('name', 'الاسم')}${sel('nid', 'الرقم القومي')}${sel('decree', 'رقم القرار')}
                    </select>` : ''}
                    <button type="button" id="revenueEntrySearchBtn" onclick="filterRevenueEntries()"
                            class="bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-lg text-sm whitespace-nowrap">🔍 بحث</button>
                    <button type="button" onclick="clearRevenueEntrySearch()"
                            class="bg-gray-100 hover:bg-gray-200 text-gray-700 px-3 py-2 rounded-lg text-sm whitespace-nowrap">✖ مسح</button>
                </div>
                <div id="revenueEntriesSummary"
                     class="text-sm bg-blue-50 border border-blue-200 rounded-lg px-3 py-2 whitespace-nowrap">${summary}</div>
            </div>`;
    }

    // Public entry point. Bursts are collapsed (one request in flight at a time) and a plain
    // refresh within REV_LIST_MIN_GAP_MS is skipped unless { force: true } (after save/delete).
    function loadRevenueEntriesList(opts) {
        opts = opts || {};
        if (_revListInFlight) return _revListInFlight;
        const st = window._revenueSearchState;
        const plainListOnScreen = !!document.getElementById('revenueEntriesTbody')
            && !window._revenueReportMode && !(st && st.term);
        if (!opts.force && plainListOnScreen && Date.now() - _revListLastAt < REV_LIST_MIN_GAP_MS) {
            return Promise.resolve();
        }
        _revListInFlight = _loadRevenueEntriesListImpl('', 'auto').finally(() => { _revListInFlight = null; });
        return _revListInFlight;
    }

    async function _loadRevenueEntriesListImpl(term, mode) {
        const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        const userId = getCurrentUserId();
        const viewAll = await canViewAllData();
        const adminUser = await isAdminUser();

        // Skip if we cannot identify the user and they're not admin/manager
        if (!viewAll && !userId) return;

        const container = document.getElementById('revenueReportResults');
        if (!container) return;

        const search = term ? _revBuildSearch(term, mode) : null;
        if (term && !search) return;

        try {
            let select = revEntryCols();
            if (search && search.inner) select = select.replace('patients(name,national_id)', 'patients!inner(name,national_id)');
            // id.desc as tie-breaker keeps the order stable
            let query = `${SUPABASE_URL}/rest/v1/revenue_entries?select=${select}&order=created_at.desc,id.desc`
                      + `&limit=${search ? REV_SEARCH_LIMIT : REV_LIST_LIMIT}`;
            if (search) query += search.filter;

            // If not admin/manager, filter by user
            if (!viewAll) query += `&created_by=eq.${userId}`;

            // dept_viewer: restrict to allowed departments only
            const allowedDepts = window.currentUserAllowedDeptIds || [];
            if (allowedDepts.length > 0) query += `&department_id=in.(${allowedDepts.join(',')})`;

            const response = await _revSelectRetry(query, q => axios.get(q, { headers: headers }));
            let data = response.data || [];

            // Resolve department / category names client-side from already-loaded arrays
            data = data.map(r => ({
                ...r,
                main_department: { name_ar: departments.find(d => d.id === r.department_id)?.name_ar || '-' },
                sub_department: { name_ar: departments.find(d => d.id === r.sub_department_id)?.name_ar || '-' },
                economy_actual_department_name: r.economy_actual_department_id
                    ? (departments.find(d => d.id === r.economy_actual_department_id)?.name_ar || '-')
                    : null
            }));
            data = _revAttachCategory(data);

            if (viewAll && data.length > 0) await _revResolveUserNames(data);

            window._revenueEntriesData    = data;
            window._revenueEntriesViewAll = viewAll;
            window._revenueEntriesUserId  = userId;
            window._revenueEntriesIsAdmin = adminUser;
            window._revenueSearchState    = { term: term || '', mode: (search && search.mode) || mode || 'auto', rawMode: mode || 'auto' };

            container.innerHTML = generateRevenueTableWithSearch(data, viewAll, userId, adminUser, window._revenueSearchState);
            window._revenueReportMode = false; // list is what's on screen now
            if (!term) _revListLastAt = Date.now();
        } catch(e) {
            console.error('Error loading revenue entries:', e);
            if (term && window.showToast) window.showToast('تعذر تنفيذ البحث — حاول مرة أخرى', 'error');
        }
    }

    // Search button / Enter. NOTHING is sent while the user is typing.
    //  • entries list  → exactly ONE server request
    //  • report on screen → filters the rows already in memory (no request at all)
    function filterRevenueEntries() {
        const input = document.getElementById('revenueEntrySearch');
        const term = (input?.value || '').trim();

        if (window._revenueReportMode) { _revApplyReportSearch(term); return Promise.resolve(); }
        if (!term) return clearRevenueEntrySearch();
        if (term.length < 2) { window.showToast && window.showToast('اكتب حرفين على الأقل للبحث', 'error'); return Promise.resolve(); }
        if (_revListInFlight) return _revListInFlight;           // a request is already running

        const mode = document.getElementById('revenueEntrySearchMode')?.value || 'auto';
        const btn = document.getElementById('revenueEntrySearchBtn');
        if (btn) { btn.disabled = true; btn.textContent = '... جاري البحث'; }
        _revListInFlight = _loadRevenueEntriesListImpl(term, mode).finally(() => {
            _revListInFlight = null;
            const b = document.getElementById('revenueEntrySearchBtn');
            if (b) { b.disabled = false; b.textContent = '🔍 بحث'; }
        });
        return _revListInFlight;
    }

    function clearRevenueEntrySearch() {
        const input = document.getElementById('revenueEntrySearch');
        if (input) input.value = '';
        if (window._revenueReportMode) { _revApplyReportSearch(''); return Promise.resolve(); }
        const st = window._revenueSearchState;
        if (st && st.term) return loadRevenueEntriesList({ force: true });   // back to the last 25
        return Promise.resolve();
    }

    // Report mode: filter the rows already downloaded (no server call) and redraw capped tables.
    function _revReportHaystack(r) {
        return [r.patients?.name, String(r.patients?.national_id || ''), r.decree_number, r.main_department?.name_ar, r.sub_department?.name_ar]
            .filter(Boolean).join(' ').toLowerCase();
    }
    function _revApplyReportSearch(term) {
        const t = String(term || '').trim().toLowerCase();
        const rows = t ? currentRevenueData.filter(r => _revReportHaystack(r).includes(t)) : currentRevenueData;
        const holder = document.getElementById('revenueReportContent');
        if (holder) holder.innerHTML = buildReportContentHtml(rows, window._revenueReportViewAll, window._revenueReportAdmin, REV_RENDER_CAP);
        const summary = document.getElementById('revenueEntriesSummary');
        if (summary) {
            const total = rows.reduce((s, r) => s + (r.total_value || 0), 0);
            summary.innerHTML = t
                ? `<strong>نتائج البحث:</strong> ${rows.length} إدخال — إجمالي: <strong>${Math.round(total).toLocaleString()} ج.م</strong>`
                : `<strong>إجمالي الإيرادات:</strong> ${total.toLocaleString()} ج.م &nbsp;|&nbsp; <strong>عدد العمليات:</strong> ${rows.length}`;
        }
    }
    function _revDropFromReport(ids) {
        currentRevenueData = currentRevenueData.filter(r => !ids.includes(r.id));
        _revRenderReport(window._revenueReportViewAll, window._revenueReportAdmin);
    }

    function generateRevenueTableWithSearch(data, viewAll, userId, adminUser, ctx) {
        ctx = ctx || {};
        const totalRevenue = data.reduce((sum, r) => sum + (r.total_value || 0), 0);
        const money = `<strong>${Math.round(totalRevenue).toLocaleString()} ج.م</strong>`;
        const summary = ctx.term
            ? `<strong>نتائج البحث:</strong> ${data.length} إدخال${data.length >= REV_SEARCH_LIMIT ? ` (أول ${REV_SEARCH_LIMIT} فقط — ضيّق البحث)` : ''} — إجمالي: ${money}`
            : `<strong>${viewAll ? 'آخر' : 'آخر إدخالاتك:'} ${data.length} ${viewAll ? 'إدخال' : ''}</strong> — إجمالي: ${money}`;

        return `
            ${_revSearchBarHtml({ value: ctx.term || '', listMode: true, mode: ctx.rawMode || 'auto', summary })}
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
            return `<tr><td colspan="${cols}" class="p-4 text-center text-gray-400">لا توجد نتائج</td></tr>`;
        }
        return data.map(r => {
            // Edit: own entry always; admin/manager can edit any
            const canEdit   = viewAll || (userId && r.created_by === userId);
            // Delete: admin ONLY — no one else regardless of viewAll or ownership
            const canDelete = adminUser;
            const isCross   = r.department_id !== r.sub_department_id;
            const rowBg     = r.total_value === 0 ? 'bg-purple-50' : isCross ? 'bg-orange-50' : '';
            const searchKey = [r.patients?.name, String(r.patients?.national_id || ''), r.decree_number, r.main_department?.name_ar, r.sub_department?.name_ar].filter(Boolean).join(' ').toLowerCase();
            let svcType   = r.service_type ? (r.service_type === 'أخرى' ? `أخرى (${r.service_type_other || '-'})` : r.service_type) : '-';
            if (surgeryKindLabel(r)) svcType += `<div class="mt-0.5 text-violet-700 bg-violet-50 border border-violet-200 rounded px-1 inline-block">🔬 ${surgeryKindLabel(r)}</div>`;
            const tumorType = tumorTypeLabelForRow(r);
            return `
            <tr class="border-b hover:bg-gray-50 ${rowBg}" data-search="${searchKey.replace(/"/g,'&quot;')}" data-revenue="${r.total_value || 0}">
                <td class="p-2 border">${r.revenue_date}</td>
                <td class="p-2 border font-mono text-xs">${r.decree_number || '-'}</td>
                <td class="p-2 border">${r.patients?.name || '-'}</td>
                <td class="p-2 border text-xs">${revNidBtn(r.patients?.national_id)}</td>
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

        const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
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

    // Click-to-copy national ID button (same behaviour as the SMC submissions module)
    function revNidBtn(nid) {
        const v = String(nid == null ? '' : nid).trim();
        if (!v || v === '-') return '-';
        const safe = v.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
        return `<button type="button" onclick="revCopyNid(this)" data-value="${safe}" title="نسخ الرقم القومي" class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-mono font-semibold bg-slate-100 text-slate-700 hover:bg-slate-200 border border-slate-200"><i class="ri-file-copy-line"></i> ${safe}</button>`;
    }
    window.revCopyNid = function (btn) {
        const value = (btn && btn.dataset && btn.dataset.value) || '';
        if (!value) return;
        const toast = (m, t) => { if (window.showToast) window.showToast(m, t); };
        const fallback = () => {
            try {
                const ta = document.createElement('textarea');
                ta.value = value; ta.style.position = 'fixed'; ta.style.opacity = '0';
                document.body.appendChild(ta); ta.select();
                const ok = document.execCommand('copy');
                document.body.removeChild(ta);
                toast(ok ? 'تم نسخ الرقم القومي' : 'تعذر نسخ الرقم القومي', ok ? 'success' : 'error');
            } catch (e) { toast('تعذر نسخ الرقم القومي', 'error'); }
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(value).then(() => toast('تم نسخ الرقم القومي', 'success')).catch(fallback);
        } else fallback();
    };

    function selectPatientForRevenue(id, name, nationalId) {
        document.getElementById('revenuePatientSearch').value = `${name} (${nationalId})`;
        document.getElementById('revenuePatientId').value = id;
        document.getElementById('revenuePatientDropdown').classList.add('hidden');
        updatePatientCrossBalance();
    }

    // Edit revenue entry
    async function editRevenueEntry(id) {
        const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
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
                {
                    // An old entry may use a category that has since been deactivated: add it as a
                    // temporary, clearly-marked option so the edit form doesn't blank it out.
                    const catSel = document.getElementById('revenueFinancialCategory');
                    catSel.querySelectorAll('option[data-inactive]').forEach(o => o.remove());
                    if (entry.financial_category_id != null && !catSel.querySelector(`option[value="${entry.financial_category_id}"]`)) {
                        const cat = financialCategories.find(c => String(c.id) === String(entry.financial_category_id));
                        const opt = document.createElement('option');
                        opt.value = entry.financial_category_id;
                        opt.dataset.inactive = '1';
                        opt.textContent = (cat?.category_name || entry.financial_category_id) + ' (غير مفعّلة)';
                        catSel.appendChild(opt);
                    }
                    catSel.value = entry.financial_category_id;
                }
                // Satellite Daycare keeps its frozen category even when an older entry is opened for edit.
                if (isSatelliteDaycareDept(departments.find(d => d.id === parseInt(entry.department_id)))) applySatelliteCategoryMode(true);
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

                // Restore contractor selection for Satellite Daycare entries.
                // A stored name that is not one of the fixed centers was entered via "Other".
                if (!document.getElementById('revenueContractorSection').classList.contains('hidden') && entry.contractor_name) {
                    setContractorFromValue(entry.contractor_name);
                }

                // Restore surgery / endoscopy choice (العمليات only).
                if (!document.getElementById('surgeryKindSection').classList.contains('hidden')) {
                    const kindSel = document.getElementById('revenueSurgeryKind');
                    if (kindSel) kindSel.value = entry.surgery_service_kind || '';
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

        const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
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
                loadRevenueEntriesList({ force: true });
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
            const deleterName = deleterId ? await getUserName(deleterId) : 'غير معروف';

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
                _revDropFromReport(rowsToDelete.map(r => r.id));   // redraw from memory, no re-download
            } else {
                loadRevenueEntriesList({ force: true });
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

        const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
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

        // ── Surgery / endoscopy choice: only for العمليات (id 9). ────────────
        const surgerySection = document.getElementById('surgeryKindSection');
        if (surgerySection) {
            if (isSurgeryDept(dept)) {
                surgerySection.classList.remove('hidden');
            } else {
                surgerySection.classList.add('hidden');
                const kSel = document.getElementById('revenueSurgeryKind');
                if (kSel) kSel.value = '';
            }
        }

        // ── Satellite Daycare: patient is auto-assigned (fixed placeholder). ──
        applySatellitePatientMode(needsContractor);
        applySatelliteCategoryMode(needsContractor);

        updatePatientCrossBalance();

        // Re-evaluate the providing department for whatever service type is
        // (still) selected now that the main department may have changed.
        onServiceTypeChange();
    }

    // ── Satellite Daycare patient auto-assignment ────────────────────────────
    // Finds (or, if the table allows it, creates) the single placeholder patient
    // that every Satellite Daycare entry is saved against. Throws an Error with an
    // Arabic message when it cannot be resolved, so the caller can toast it.
    async function ensureSatellitePatient() {
        if (_satellitePatient && _satellitePatient.id) return _satellitePatient;
        const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        const found = await axios.get(
            `${SUPABASE_URL}/rest/v1/patients?select=id,name,national_id&name=eq.${encodeURIComponent(SATELLITE_PATIENT_NAME)}&order=id.asc&limit=1`,
            { headers }
        );
        if (found.data && found.data[0]) { _satellitePatient = found.data[0]; return _satellitePatient; }
        try {
            const created = await axios.post(
                `${SUPABASE_URL}/rest/v1/patients?select=id,name,national_id`,
                { name: SATELLITE_PATIENT_NAME, national_id: SATELLITE_PATIENT_NATIONAL_ID },
                { headers: { ...headers, Prefer: 'return=representation' } }
            );
            if (created.data && created.data[0]) { _satellitePatient = created.data[0]; return _satellitePatient; }
        } catch (e) {
            console.error('Could not auto-create the Satellite Daycare patient:', e);
        }
        throw new Error(`لم يتم العثور على المريض الثابت «${SATELLITE_PATIENT_NAME}» في جدول المرضى — يرجى إضافته مرة واحدة (راجع ملف SQL المرفق).`);
    }

    // true  → lock the patient field to the placeholder patient and hide the search.
    // false → give the field back (and clear it if it still holds the placeholder).
    function applySatellitePatientMode(on) {
        const searchEl = document.getElementById('revenuePatientSearch');
        const idEl     = document.getElementById('revenuePatientId');
        const noteEl   = document.getElementById('revenueSatellitePatientNote');
        if (!searchEl || !idEl) return;
        if (on) {
            searchEl.readOnly = true;
            searchEl.classList.add('bg-gray-100', 'text-gray-500');
            noteEl?.classList.remove('hidden');
            document.getElementById('revenuePatientDropdown')?.classList.add('hidden');
            // Show the label immediately; the id is filled in as soon as it resolves
            // (and is re-checked again at save time, so a slow lookup can never lose it).
            searchEl.value = SATELLITE_PATIENT_NAME;
            ensureSatellitePatient().then(p => {
                // Still on Satellite Daycare? (user may have switched department meanwhile)
                if (searchEl.readOnly) {
                    idEl.value = p.id;
                    searchEl.value = `${p.name} (${p.national_id || ''})`;
                }
            }).catch(err => {
                console.error(err);
                window.showToast(err.message, 'error');
            });
        } else {
            const wasSatellite = searchEl.readOnly;
            searchEl.readOnly = false;
            searchEl.classList.remove('bg-gray-100', 'text-gray-500');
            noteEl?.classList.add('hidden');
            if (wasSatellite) { searchEl.value = ''; idEl.value = ''; }
        }
    }

    // ── Satellite Daycare: financial category is frozen to 2 (اقتصادي) ────────
    // Every Satellite Daycare submission is the same fixed financial category, so the
    // dropdown is locked to it (and re-forced at save time, see _doSaveRevenueEntry).
    const SATELLITE_FIXED_CATEGORY_ID = 2;
    function applySatelliteCategoryMode(on) {
        const sel    = document.getElementById('revenueFinancialCategory');
        const noteEl = document.getElementById('revenueSatelliteCategoryNote');
        if (!sel) return;
        if (on) {
            sel.value = String(SATELLITE_FIXED_CATEGORY_ID);
            sel.disabled = true;
            sel.dataset.satLocked = '1';
            sel.classList.add('bg-gray-100', 'text-gray-500');
            noteEl?.classList.remove('hidden');
        } else {
            const wasLocked = sel.dataset.satLocked === '1';
            sel.disabled = false;
            delete sel.dataset.satLocked;
            sel.classList.remove('bg-gray-100', 'text-gray-500');
            noteEl?.classList.add('hidden');
            if (wasLocked) sel.value = '';
        }
    }

    // ── "Other" center dialog (Satellite Daycare contractor field) ───────────
    function onContractorChange() {
        const sel = document.getElementById('revenueContractorName');
        if (!sel) return;
        if (sel.value === CONTRACTOR_OTHER_VALUE) {
            openOtherCenterDialog();
        } else {
            document.getElementById('revenueContractorOtherName').value = '';
            document.getElementById('revenueContractorOtherChip')?.classList.add('hidden');
        }
    }

    function _showOtherCenterChip(name) {
        const chip = document.getElementById('revenueContractorOtherChip');
        const txt  = document.getElementById('revenueContractorOtherText');
        if (txt) txt.textContent = name || '';
        if (chip) chip.classList.toggle('hidden', !name);
    }

    function setContractorFromValue(value) {
        const sel = document.getElementById('revenueContractorName');
        const hid = document.getElementById('revenueContractorOtherName');
        if (!sel || !hid) return;
        if (CONTRACTOR_OPTIONS.includes(value)) {
            sel.value = value; hid.value = ''; _showOtherCenterChip('');
        } else {
            sel.value = CONTRACTOR_OTHER_VALUE; hid.value = value || ''; _showOtherCenterChip(value || '');
        }
    }

    function openOtherCenterDialog() {
        document.getElementById('otherCenterDialogOverlay')?.remove();
        const current = document.getElementById('revenueContractorOtherName')?.value || '';
        const overlay = document.createElement('div');
        overlay.id = 'otherCenterDialogOverlay';
        overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:10000;display:flex;align-items:center;justify-content:center;padding:16px;';
        overlay.innerHTML = `
            <div dir="rtl" style="background:#fff;border-radius:12px;max-width:420px;width:100%;padding:20px;box-shadow:0 10px 30px rgba(0,0,0,.25);">
                <h3 style="font-weight:700;font-size:16px;margin-bottom:6px;">اسم المركز المحوِّل</h3>
                <p style="font-size:12px;color:#6b7280;margin-bottom:10px;">الصق أو اكتب اسم المركز الذي تم تحويل المريض منه.</p>
                <input type="text" id="otherCenterNameInput" autocomplete="off"
                       style="width:100%;padding:8px;border:1px solid #d1d5db;border-radius:8px;" placeholder="اسم المركز">
                <div style="display:flex;gap:8px;margin-top:14px;">
                    <button type="button" id="otherCenterOkBtn" style="flex:1;background:#059669;color:#fff;padding:8px;border-radius:8px;">تأكيد</button>
                    <button type="button" id="otherCenterCancelBtn" style="flex:1;background:#d1d5db;color:#374151;padding:8px;border-radius:8px;">إلغاء</button>
                </div>
            </div>`;
        document.body.appendChild(overlay);
        const input = document.getElementById('otherCenterNameInput');
        input.value = current;
        input.focus();
        const close = () => overlay.remove();
        const confirmName = () => {
            const name = input.value.trim();
            if (!name) { input.style.borderColor = '#dc2626'; return; }
            document.getElementById('revenueContractorOtherName').value = name;
            _showOtherCenterChip(name);
            close();
        };
        document.getElementById('otherCenterOkBtn').onclick = confirmName;
        document.getElementById('otherCenterCancelBtn').onclick = () => {
            // Cancelled with no name ever given → drop the "Other" selection again.
            if (!document.getElementById('revenueContractorOtherName').value) {
                document.getElementById('revenueContractorName').value = '';
                _showOtherCenterChip('');
            }
            close();
        };
        input.addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); confirmName(); } });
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
        const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        try {
            // Paginate with the Range header — the catalog is well past the
            // 1000-row server cap (same reason decree-request-entry.js pages).
            const cols = 'id,reception_display_name,cancer_type_group,default_request_category,'
                + 'diagnosis_required,diagnosis_codes,diagnosis_names,'
                + 'mdt_treatment_plan_text,medical_report_treatment_plan_text';
            // EGRESS FIX: ?limit=&offset= instead of a Range header (a Range
            // header disables gzip in the browser — see decree-request-entry.js).
            let offset = 0, rows = [], total = null;
            for (;;) {
                const res = await axios.get(
                    `${SUPABASE_URL}/rest/v1/decree_treatment_plans?select=${cols}&is_active=eq.true&order=frequency_rank.asc,reception_display_name.asc&limit=1000&offset=${offset}`,
                    { headers: offset === 0 ? { ...headers, Prefer: 'count=exact' } : headers }
                );
                const page = res.data || [];
                rows = rows.concat(page);
                if (offset === 0) {
                    const cr = res.headers?.['content-range'];
                    const t = cr && cr.includes('/') ? parseInt(cr.split('/')[1], 10) : NaN;
                    total = Number.isFinite(t) ? t : null;
                }
                if (!page.length) break;
                offset += page.length;
                if (total != null && rows.length >= total) break;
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

    // ── Pre-submit decree duplicate-risk warning (mirrors decree-requests) ────
    // Calls the SAME check_decree_duplicate_risk RPC the decree-requests module
    // calls before letting a new case be created for a patient, so a
    // revenue-originated request gets the same heads-up. Advisory only, exactly
    // like the same-day revenue-entry warning above it — proceeding is always
    // the person's call, never blocked.
    const DECREE_DUP_MATCH_LABELS = {
        pending: 'طلب قيد المراجعة (لم يُحسم بعد)',
        final: 'طلب محسوم سابقاً (قرار نهائى / خطاب إداري)',
        unsubmitted: 'طلب جاهز للتقديم لم يُرسل بعد',
    };
    async function checkRevenueDecreeDuplicateRisk(patientId) {
        const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        try {
            const res = await axios.post(`${SUPABASE_URL}/rest/v1/rpc/check_decree_duplicate_risk`,
                { p_patient_id: Number(patientId) }, { headers });
            return Array.isArray(res.data) ? res.data : [];
        } catch (err) {
            // Never let the risk-check itself block a legitimate save.
            console.error('[revenue] check_decree_duplicate_risk failed', err);
            return [];
        }
    }
    function formatRevenueDecreeDuplicateWarning(matches) {
        const lines = matches.map(m => {
            const kind = DECREE_DUP_MATCH_LABELS[m.match_type] || m.match_type;
            const status = m.status_raw || m.status_bucket || m.case_status || '-';
            const req = m.request_number ? ` — رقم الطلب: ${m.request_number}` : '';
            const plan = m.treatment_plan ? ` — الخطة: ${m.treatment_plan}` : '';
            return `• ${kind} (منذ ${m.days_ago} يوم) — الحالة: ${status}${req}${plan}`;
        });
        return `⚠️ تنبيه: يوجد طلب/طلبات قرار سابقة لهذا المريض قد تكون مكررة:\n\n` +
            lines.join('\n') +
            `\n\nتأكد أن هذا الطلب ليس تكراراً لطلب سابق.\n` +
            `اضغط "OK" للمتابعة وإنشاء الطلب رغم ذلك، أو "Cancel" للتراجع.`;
    }

    async function syncRevenueDecreeRequestCase(revenueEntryId, patientId, snap, existingCaseId, forceDuplicate = false) {
        const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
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

            const userId = getCurrentUserId();
            const submittedBy = userId ? await getUserName(userId) : null;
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
                p_force_duplicate: !!forceDuplicate,
            };
            const res = await axios.post(`${SUPABASE_URL}/rest/v1/rpc/create_decree_request_case_v2`, rpcBody,
                { headers: { ...headers, Prefer: 'return=representation' } });
            const result = Array.isArray(res.data) ? res.data[0] : res.data;
            // An open request for the same patient + plan already exists.
            // Normally this was already surfaced by the pre-submit warning
            // above (forceDuplicate would then be true and we'd never get
            // here) — this is a fallback for the rare case where the RPC's
            // own check catches something the pre-submit risk check didn't.
            // Ask once, and if confirmed, resubmit with the override so the
            // user is never simply stuck.
            if (result?.duplicate) {
                if (!forceDuplicate && confirm(
                    `يوجد طلب قرار مفتوح بالفعل لنفس المريض ونفس الخطة (رقم الحالة ${result.case_id}).\n` +
                    `هل تريد إنشاء طلب جديد رغم ذلك؟`
                )) {
                    return syncRevenueDecreeRequestCase(revenueEntryId, patientId, snap, existingCaseId, true);
                }
                return { status: 'duplicate', caseId: result.case_id };
            }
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

        const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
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

    // ── Large-value confirmation (tafqeet) ───────────────────────────────────
    // Any revenue entry above this amount makes the user confirm the value, written
    // out in Arabic words, before it is saved. Guards against an extra zero typed by mistake.
    const LARGE_REVENUE_CONFIRM_THRESHOLD = 100000;

    function arabicNumberToWords(n) {
        n = Math.floor(Number(n));
        if (!isFinite(n) || n <= 0) return 'صفر';
        const ones = ['', 'واحد', 'اثنان', 'ثلاثة', 'أربعة', 'خمسة', 'ستة', 'سبعة', 'ثمانية', 'تسعة',
            'عشرة', 'أحد عشر', 'اثنا عشر', 'ثلاثة عشر', 'أربعة عشر', 'خمسة عشر', 'ستة عشر',
            'سبعة عشر', 'ثمانية عشر', 'تسعة عشر'];
        const tens = ['', '', 'عشرون', 'ثلاثون', 'أربعون', 'خمسون', 'ستون', 'سبعون', 'ثمانون', 'تسعون'];
        const hundreds = ['', 'مائة', 'مائتان', 'ثلاثمائة', 'أربعمائة', 'خمسمائة', 'ستمائة', 'سبعمائة', 'ثمانمائة', 'تسعمائة'];
        // [singular, dual, plural]
        const scales = [null, ['ألف', 'ألفان', 'آلاف'], ['مليون', 'مليونان', 'ملايين'], ['مليار', 'ملياران', 'مليارات']];

        function below1000(x) {
            const parts = [];
            const h = Math.floor(x / 100), r = x % 100;
            if (h) parts.push(hundreds[h]);
            if (r) {
                if (r < 20) parts.push(ones[r]);
                else {
                    const u = r % 10, t = Math.floor(r / 10);
                    parts.push(u ? ones[u] + ' و' + tens[t] : tens[t]);
                }
            }
            return parts.join(' و');
        }

        const groups = [];
        let rest = n, i = 0;
        while (rest > 0 && i < scales.length) {
            const g = i === scales.length - 1 ? rest : rest % 1000; // anything above billions stays in the top group
            rest = i === scales.length - 1 ? 0 : Math.floor(rest / 1000);
            if (g) {
                let txt;
                if (i === 0) txt = below1000(g);
                else if (g === 1) txt = scales[i][0];
                else if (g === 2) txt = scales[i][1];
                else if (g <= 10) txt = below1000(g) + ' ' + scales[i][2];
                else txt = below1000(g) + ' ' + scales[i][0];
                groups.unshift(txt);
            }
            i++;
        }
        return groups.join(' و');
    }

    function revenueAmountInArabicWords(value) {
        const [intStr, decStr] = Number(value).toFixed(2).split('.');
        const pounds = parseInt(intStr, 10);
        const piasters = parseInt(decStr, 10);
        let txt = arabicNumberToWords(pounds) + ' جنيه';
        if (piasters > 0) txt += ' و' + arabicNumberToWords(piasters) + ' قرش';
        return txt;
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
        let patientId           = document.getElementById('revenuePatientId').value;
        const decreeNumber      = document.getElementById('revenueDecreeNumber').value.trim();
        const revenueDate       = document.getElementById('revenueDate').value;
        const departmentId      = document.getElementById('revenueDepartment').value;
        let financialCategoryId = document.getElementById('revenueFinancialCategory').value;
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
        const contractorSelValue   = document.getElementById('revenueContractorName')?.value || '';
        const contractorOtherName  = document.getElementById('revenueContractorOtherName')?.value.trim() || '';
        // "Other" → the typed center name is what gets stored/reported.
        const contractorName       = contractorSelValue === CONTRACTOR_OTHER_VALUE ? contractorOtherName : contractorSelValue;
        const surgeryKindVisible   = !document.getElementById('surgeryKindSection').classList.contains('hidden');
        const surgeryKind          = document.getElementById('revenueSurgeryKind')?.value || '';

        // Satellite Daycare: patient is the fixed placeholder, resolved here (not only on
        // dept-change) so a slow lookup or a stale form can never save the wrong patient.
        const isSatelliteSelected  = isSatelliteDaycareDept(departments.find(d => d.id === parseInt(departmentId)));
        if (isSatelliteSelected) {
            financialCategoryId = String(SATELLITE_FIXED_CATEGORY_ID);   // frozen category
            try {
                const sp = await ensureSatellitePatient();
                patientId = String(sp.id);
                document.getElementById('revenuePatientId').value = sp.id;
            } catch (spErr) {
                window.showToast(spErr.message, 'error');
                return;
            }
        }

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
        {
            // Block deactivated categories for new entries; an edited old entry may keep its own.
            const cat = financialCategories.find(c => String(c.id) === String(financialCategoryId));
            const keptOnEdit = !!document.querySelector('#revenueFinancialCategory option[data-inactive]:checked');
            if (cat && cat.is_active === false && !keptOnEdit) {
                window.showToast('هذه الفئة المالية لم تعد مفعّلة، الرجاء اختيار فئة أخرى', 'error'); return;
            }
        }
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
        if (contractorSectionVisible && !contractorSelValue) {
            window.showToast('الرجاء اختيار اسم المتعاقد', 'error');
            return;
        }
        if (contractorSectionVisible && contractorSelValue === CONTRACTOR_OTHER_VALUE && !contractorOtherName) {
            window.showToast('الرجاء كتابة اسم المركز المحوِّل (Other)', 'error');
            openOtherCenterDialog();
            return;
        }
        if (surgeryKindVisible && !surgeryKind) {
            window.showToast('الرجاء اختيار تصنيف الخدمة: جراحه أو مناظير', 'error');
            return;
        }

        const numericValue = parseFloat(totalValue);
        if (!totalValue || numericValue <= 0) {
            window.showToast('الرجاء إدخال قيمة صحيحة للإيراد', 'error');
            return;
        }

        // ── Large-value confirmation ─────────────────────────────────────────
        // Above the threshold, show the amount written in words so the user can
        // catch a typo (e.g. an extra zero). OK = continue saving, Cancel = go
        // back to the form to fix the number (nothing is saved or cleared).
        if (numericValue > LARGE_REVENUE_CONFIRM_THRESHOLD) {
            const confirmLarge = confirm(
                '⚠️ تنبيه: قيمة الإيراد كبيرة\n\n' +
                'أنت على وشك تسجيل إيراد بقيمة:\n' +
                numericValue.toLocaleString('en-US') + ' ج.م\n' +
                '(' + revenueAmountInArabicWords(numericValue) + ' فقط لا غير)\n\n' +
                'هل أنت متأكد من صحة هذا المبلغ؟\n' +
                'اضغط "OK" للتأكيد وتسجيل الإيراد، أو "Cancel" للرجوع وتعديل الرقم.'
            );
            if (!confirmLarge) {
                const valEl = document.getElementById('revenueValue');
                if (valEl) { valEl.focus(); valEl.select && valEl.select(); }
                return;
            }
        }

        const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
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

        // ── Same-day duplicate warning (new entries only) ────────────────────
        // Mirrors the decree-requests module's "prior entry for this patient"
        // warning: before inserting, check whether this patient already has
        // another DIRECT revenue entry (main dept = sub dept — cross-tracking
        // rows are deliberately excluded) on this exact revenue_date. This is
        // a heads-up only, never a hard block — the user reviews the prior
        // entry's department (and service type + providing department, when
        // that prior entry carried one) and chooses OK to continue or Cancel
        // to stop and re-check before creating a possible duplicate.
        if (!editingRevenueId && !isSatelliteSelected) {
            try {
                const dupCheckRes = await axios.get(
                    `${SUPABASE_URL}/rest/v1/revenue_entries?select=department_id,sub_department_id,service_type,service_type_other,providing_department_id` +
                    `&patient_id=eq.${parseInt(patientId)}&revenue_date=eq.${revenueDate}`,
                    { headers }
                );
                const priorDirectEntries = (dupCheckRes.data || [])
                    .filter(r => r.department_id === r.sub_department_id);

                if (priorDirectEntries.length > 0) {
                    const lines = priorDirectEntries.map(r => {
                        const deptName = departments.find(d => d.id === r.department_id)?.name_ar || '-';
                        let line = `• من قسم: ${deptName}`;
                        if (r.service_type && r.providing_department_id) {
                            const providingName = departments.find(d => d.id === r.providing_department_id)?.name_ar || '-';
                            const svcName = r.service_type === 'أخرى' && r.service_type_other ? r.service_type_other : r.service_type;
                            line += ` — بخدمة: ${svcName} — القسم المقدّم للخدمة: ${providingName}`;
                        }
                        return line;
                    });
                    const proceed = confirm(
                        `⚠️ تنبيه: يوجد إيراد مباشر مسجل من قبل لنفس المريض في نفس تاريخ الخدمة (${revenueDate}):\n\n` +
                        lines.join('\n') +
                        `\n\n — تأكد أن هذا الإيراد ليس تكراراً لإيراد سابق.\n` +
                        `اضغط "OK" للمتابعة وتسجيل هذا الإيراد، أو "Cancel" للتراجع.`
                    );
                    if (!proceed) return;
                }
            } catch (dupErr) {
                // Never let the duplicate-check itself block a legitimate save.
                console.error('Error checking for prior same-day direct revenue entries:', dupErr);
            }
        }

        // ── Decree duplicate-risk warning (same message the decree-requests ──
        // module shows, via the same check_decree_duplicate_risk RPC) — only
        // relevant when this save is about to create a NEW decree case. Like
        // the same-day check above, this is advisory only: the person reviews
        // the prior request(s) and chooses OK to continue or Cancel to stop.
        let decreeForceDuplicate = false;
        if (wantsDecree && decreeSnap && !decreeExistingCaseId) {
            const riskMatches = await checkRevenueDecreeDuplicateRisk(patientId);
            if (riskMatches.length) {
                const proceedDecree = confirm(formatRevenueDecreeDuplicateWarning(riskMatches));
                if (!proceedDecree) return;
                // Already warned and confirmed — skip create_decree_request_case_v2's
                // own duplicate block instead of asking the person a second time.
                decreeForceDuplicate = true;
            }
        }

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
                // Surgery / endoscopy tag lives on the DIRECT row only (the cross row is a
                // tracking mirror and is never counted as the department's own revenue).
                if (surgeryKindVisible) directEntry.surgery_service_kind = surgeryKind;
                else if (editingRevenueId && _revHasSurgeryKind) directEntry.surgery_service_kind = null;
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
                        const crossRes = await axios.post(`${SUPABASE_URL}/rest/v1/revenue_entries?select=id`, crossEntry, { headers: { ...headers, Prefer: 'return=representation' } });
                        const newCrossId = crossRes.data?.[0]?.id;
                        if (newCrossId) {
                            await axios.patch(`${SUPABASE_URL}/rest/v1/revenue_entries?id=eq.${editingRevenueId}`, { linked_entry_id: newCrossId }, { headers });
                            await axios.patch(`${SUPABASE_URL}/rest/v1/revenue_entries?id=eq.${newCrossId}`, { linked_entry_id: editingRevenueId }, { headers });
                        }
                    }
                    window.showToast('✅ تم تحديث الإيراد وقيد التتبع المتقاطع المرتبط به', 'success');
                    cancelEditRevenue();
                } else {
                    const directRes = await axios.post(`${SUPABASE_URL}/rest/v1/revenue_entries?select=id`, directEntry, { headers: { ...headers, Prefer: 'return=representation' } });
                    const directId  = directRes.data?.[0]?.id;
                    savedEntryId = directId || null;

                    const crossRes  = await axios.post(`${SUPABASE_URL}/rest/v1/revenue_entries?select=id`, { ...crossEntry, linked_entry_id: directId }, { headers: { ...headers, Prefer: 'return=representation' } });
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
                    reportDecreeSyncResult(await syncRevenueDecreeRequestCase(savedEntryId, patientId, decreeSnap, decreeExistingCaseId, decreeForceDuplicate));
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
                    submittedBy:       userId ? await getUserName(userId) : 'غير معروف',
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
                if (surgeryKindVisible) revenueData.surgery_service_kind = surgeryKind;
                else if (editingRevenueId && _revHasSurgeryKind) revenueData.surgery_service_kind = null;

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
                    const revenueRes = await axios.post(`${SUPABASE_URL}/rest/v1/revenue_entries?select=id`, revenueData, { headers: { ...headers, Prefer: 'return=representation' } });
                    savedEntryId = revenueRes.data?.[0]?.id || null;
                    window.showToast('تم تسجيل الإيراد بنجاح', 'success');
                    clearRevenueForm();
                }

                // Decree request: create the real case (same RPC as the decree
                // requests module) so smc-submissions.js can read it.
                if (decreeFields.needs_decree_renewal && savedEntryId) {
                    reportDecreeSyncResult(await syncRevenueDecreeRequestCase(savedEntryId, patientId, decreeSnap, decreeExistingCaseId, decreeForceDuplicate));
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
                    submittedBy:       userId ? await getUserName(userId) : 'غير معروف',
                    printedAt:         new Date().toLocaleString('ar-EG'),
                };
                _lastReceiptData = receiptData;
                _showPrintReceiptBtn();
            }

            loadTodayStats();
            // EGRESS FIX: removed generateRevenueReport() here - it re-downloaded the whole
            // date range (select=*, joins, all pages) after every single save, and
            // loadRevenueEntriesList() below replaced it on screen anyway.
            loadRevenueEntriesList({ force: true });

        } catch(e) {
            console.error('Save error:', e);
            const errMsg = e.response?.data?.message || e.message || '';
            if (/surgery_service_kind/.test(errMsg)) {
                window.showToast('عمود surgery_service_kind غير موجود في جدول revenue_entries — شغّل ملف الـ SQL المرفق مرة واحدة ثم أعد المحاولة', 'error');
            } else {
                window.showToast('خطأ في التسجيل: ' + errMsg, 'error');
            }
        }
    }

    // ══════════════════════════════════════════════════════════════════════
    // TREASURY PAY-IN SLIP (ايصال توريد نقديه بالخزينه) — standalone module
    // ══════════════════════════════════════════════════════════════════════

    // ── Patient search (own instance — separate ids from the revenue form's
    //    so the two modules never interfere with each other). ────────────────
    let _payslipPatientSearchTimeout = null;
    async function searchPatientsForPayslip() {
        const searchTerm = document.getElementById('payslipPatientSearch').value.trim();
        const dropdown = document.getElementById('payslipPatientDropdown');
        if (searchTerm.length < 2) { dropdown.classList.add('hidden'); return; }

        clearTimeout(_payslipPatientSearchTimeout);
        _payslipPatientSearchTimeout = setTimeout(async () => {
            const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
            const headers = window.getHeaders ? window.getHeaders() : {};
            try {
                const res = await axios.get(
                    `${SUPABASE_URL}/rest/v1/patients?or=(name.ilike.*${searchTerm}*,national_id.ilike.*${searchTerm}*)&select=id,name,national_id&limit=15`,
                    { headers }
                );
                const results = res.data || [];
                dropdown.innerHTML = results.length
                    ? results.map(p => `
                        <div class="p-2 hover:bg-gray-100 cursor-pointer text-sm"
                             onclick='selectPatientForPayslip(${p.id}, ${JSON.stringify(p.name)}, ${JSON.stringify(p.national_id || "")})'>
                            ${p.name} <span class="text-gray-400 text-xs">(${p.national_id || '-'})</span>
                        </div>`).join('')
                    : `<div class="p-2 text-sm text-gray-400">لا توجد نتائج</div>`;
                dropdown.classList.remove('hidden');
            } catch (e) {
                console.error('Error searching patients for payslip:', e);
            }
        }, 300);
    }

    function selectPatientForPayslip(id, name, nationalId) {
        document.getElementById('payslipPatientSearch').value = `${name} (${nationalId || '-'})`;
        document.getElementById('payslipPatientId').value = id;
        document.getElementById('payslipPatientDropdown').classList.add('hidden');
        _payslipSelectedPatientId = id;
        // Re-run the advance-payment lookup if a settlement type is already chosen.
        onPayslipProcedureTypeChange();
    }

    // ── Procedure-type-driven UI: shows/hides the department field, the
    //    doctor-name field, and the "link to advance payment" box depending
    //    on which type is picked. ─────────────────────────────────────────────
    function onPayslipProcedureTypeChange() {
        const type = document.getElementById('payslipProcedureType')?.value || '';

        const deptBox = document.getElementById('payslipDeptBox');
        const isDeptLinked = PAYSLIP_DEPT_LINKED_TYPES.has(type);
        if (deptBox) deptBox.classList.toggle('hidden', !isDeptLinked);
        if (!isDeptLinked) {
            const sel = document.getElementById('payslipMainDepartment');
            if (sel) sel.value = '';
        }

        const doctorBox = document.getElementById('payslipDoctorBox');
        const isDoctor = type === PAYSLIP_DOCTOR_MARKER;
        if (doctorBox) doctorBox.classList.toggle('hidden', !isDoctor);
        if (!isDoctor) {
            const doctorSel = document.getElementById('payslipDoctorSelect');
            const doctorOther = document.getElementById('payslipDoctorOther');
            if (doctorSel) doctorSel.value = '';
            if (doctorOther) { doctorOther.value = ''; doctorOther.classList.add('hidden'); }
        }

        const settleBox = document.getElementById('payslipAdvanceLinkBox');
        const isSettlement = PAYSLIP_SETTLEMENT_TYPES.includes(type);
        if (settleBox) settleBox.classList.toggle('hidden', !isSettlement);
        _payslipSelectedAdvance = null;
        if (isSettlement && _payslipSelectedPatientId) {
            loadAdvancePaymentsForPatient(_payslipSelectedPatientId);
        } else if (settleBox) {
            document.getElementById('payslipAdvanceLinkList').innerHTML = '';
        }
    }

    function onPayslipDoctorSelectChange() {
        const val = document.getElementById('payslipDoctorSelect')?.value || '';
        const other = document.getElementById('payslipDoctorOther');
        if (other) other.classList.toggle('hidden', val !== '__other__');
    }

    // Looks up this patient's prior دفعة تحت الحساب slips so one can be
    // linked (related_payin_id) to the تسوية الحساب / استرداد slip being
    // created now. Purely informational/optional — never enforced, since a
    // patient might legitimately not have one on file.
    async function loadAdvancePaymentsForPatient(patientId) {
        const listEl = document.getElementById('payslipAdvanceLinkList');
        if (!listEl) return;
        listEl.innerHTML = `<div class="text-xs text-gray-400">جاري البحث عن دفعات مقدمة سابقة...</div>`;

        const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        try {
            const query = `${SUPABASE_URL}/rest/v1/${TREASURY_PAYINS_TABLE}` +
                `?patient_id=eq.${patientId}&procedure_type=eq.${encodeURIComponent(PAYSLIP_ADVANCE_TYPE)}` +
                `&status=neq.closed&order=payin_number.desc&limit=10`;
            const res = await axios.get(query, { headers });
            const advances = res.data || [];
            if (!advances.length) {
                listEl.innerHTML = `<div class="text-xs text-amber-700">⚠️ لا توجد دفعات مقدمة سابقة مسجّلة لهذا المريض — يمكنك المتابعة بدون ربط إذا لزم الأمر.</div>`;
                return;
            }
            listEl.innerHTML = advances.map(a => `
                <label class="flex items-center gap-2 text-xs p-1.5 border rounded-lg cursor-pointer hover:bg-amber-50 mb-1">
                    <input type="radio" name="payslipAdvanceRadio" value="${a.id}"
                           onchange='selectAdvancePayment(${a.id}, ${a.payin_number}, ${a.amount || 0})'>
                    <span>إيصال #${a.payin_number} — ${a.revenue_date} — <strong>${(a.amount || 0).toLocaleString()} ج.م</strong></span>
                </label>
            `).join('');
        } catch (e) {
            console.error('Error loading advance payments:', e);
            listEl.innerHTML = `<div class="text-xs text-red-600">خطأ في تحميل الدفعات المقدمة</div>`;
        }
    }

    function selectAdvancePayment(id, number, amount) {
        _payslipSelectedAdvance = { id, number, amount };
    }

    function clearPayslipForm() {
        document.getElementById('payslipPatientSearch').value = '';
        document.getElementById('payslipPatientId').value = '';
        document.getElementById('payslipFinancialCategory').value = '';
        document.getElementById('payslipProcedureType').value = '';
        document.getElementById('payslipMainDepartment').value = '';
        document.getElementById('payslipDeptBox')?.classList.add('hidden');
        document.getElementById('payslipDoctorBox')?.classList.add('hidden');
        document.getElementById('payslipDoctorSelect').value = '';
        document.getElementById('payslipDoctorOther').value = '';
        document.getElementById('payslipDoctorOther').classList.add('hidden');
        document.getElementById('payslipAdvanceLinkBox')?.classList.add('hidden');
        document.getElementById('payslipAdvanceLinkList').innerHTML = '';
        document.getElementById('payslipAmount').value = '';
        document.getElementById('payslipNotes').value = '';
        document.getElementById('payslipDate').value = todayISO();
        _payslipSelectedPatientId = null;
        _payslipSelectedAdvance = null;
    }

    // Creates the treasury_payins row (payin_number is auto-assigned by the
    // DB identity column — sequential and independent of revenue_entries.id)
    // and immediately prints it.
    async function savePayslipEntry() {
        const patientId       = document.getElementById('payslipPatientId').value;
        const patientNameRaw  = document.getElementById('payslipPatientSearch').value;
        const patientName     = patientNameRaw.split('(')[0].trim();
        const patientNatId    = patientNameRaw.match(/\(([^)]+)\)/)?.[1] || '-';
        const financialCategoryId = document.getElementById('payslipFinancialCategory').value;
        let   procedureType   = document.getElementById('payslipProcedureType').value;
        const deptVisible      = !document.getElementById('payslipDeptBox').classList.contains('hidden');
        const mainDeptId       = deptVisible ? document.getElementById('payslipMainDepartment').value : '';
        const amount            = parseFloat(document.getElementById('payslipAmount').value);
        const notes             = document.getElementById('payslipNotes').value.trim();
        const revenueDate       = document.getElementById('payslipDate').value;

        if (!patientId)       { window.showToast('الرجاء اختيار مريض', 'error'); return; }
        if (!financialCategoryId) { window.showToast('الرجاء اختيار الفئة المالية', 'error'); return; }
        if (financialCategories.find(c => String(c.id) === String(financialCategoryId))?.is_active === false) {
            window.showToast('هذه الفئة المالية لم تعد مفعّلة، الرجاء اختيار فئة أخرى', 'error'); return;
        }
        if (!procedureType)   { window.showToast('الرجاء اختيار نوع الاجراء', 'error'); return; }

        // Doctor consultation — resolve the actual doctor name and fold it
        // into the stored procedure_type; never linked to a department.
        if (procedureType === PAYSLIP_DOCTOR_MARKER) {
            const doctorSel = document.getElementById('payslipDoctorSelect').value;
            const doctorName = doctorSel === '__other__'
                ? document.getElementById('payslipDoctorOther').value.trim()
                : doctorSel;
            if (!doctorName) { window.showToast('الرجاء اختيار اسم الطبيب أو كتابته', 'error'); return; }
            procedureType = `${PAYSLIP_DOCTOR_MARKER} ${doctorName}`;
        }

        if (deptVisible && !mainDeptId) { window.showToast('الرجاء اختيار القسم', 'error'); return; }
        if (!amount || amount <= 0) { window.showToast('الرجاء إدخال قيمة صحيحة', 'error'); return; }
        if (!revenueDate)     { window.showToast('الرجاء اختيار التاريخ', 'error'); return; }

        if (PAYSLIP_SETTLEMENT_TYPES.includes(procedureType) && !_payslipSelectedAdvance) {
            const proceed = confirm('لم يتم ربط هذا الإيصال بدفعة مقدمة سابقة (دفعة تحت الحساب). هل أنت متأكد من المتابعة بدون ربط؟');
            if (!proceed) return;
        }

        const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        const userId  = getCurrentUserId();
        const rcmName = await getUserName(userId);
        const catName = financialCategories.find(c => c.id === parseInt(financialCategoryId))?.category_name || '-';
        const deptName = deptVisible ? (departments.find(d => d.id === parseInt(mainDeptId))?.name_ar || '-') : null;

        const payload = {
            revenue_entry_id:        null,
            related_payin_id:        _payslipSelectedAdvance?.id || null,
            patient_id:              parseInt(patientId),
            patient_name:            patientName || null,
            patient_national_id:     patientNatId || null,
            financial_category_id:   parseInt(financialCategoryId),
            financial_category_name: catName,
            main_department_id:      deptVisible ? parseInt(mainDeptId) : null,
            main_department_name:    deptName,
            procedure_type:          procedureType,
            amount:                  amount,
            revenue_date:            revenueDate,
            notes:                   notes || null,
            created_by:              userId,
            created_by_name:         rcmName,
        };

        try {
            const res = await axios.post(
                `${SUPABASE_URL}/rest/v1/${TREASURY_PAYINS_TABLE}`,
                payload,
                { headers: { ...headers, Prefer: 'return=representation' } }
            );
            const row = res.data?.[0];
            if (!row) {
                window.showToast('⚠️ تعذر إنشاء إيصال التوريد بالخزينة', 'error');
                return;
            }
            window.showToast(`✅ تم إنشاء إيصال توريد بالخزينة رقم #${row.payin_number}`, 'success');
            // Carry the linked advance slip's number along just for
            // printing — not a DB column, printTreasuryPayslip reads it if present.
            if (_payslipSelectedAdvance) row.related_payin_number = _payslipSelectedAdvance.number;
            printTreasuryPayslip(row);
            clearPayslipForm();
            loadTreasuryPayslips(1);
        } catch (e) {
            console.error('Error creating treasury pay-in slip:', e);
            window.showToast('⚠️ تعذر إنشاء إيصال التوريد بالخزينة: ' + (e.response?.data?.message || e.message), 'error');
        }
    }

    // Prints the pay-in slip as an official document — reference code, a
    // Treasury stamp box, and two copies ("نسخة الخزينة" + "نسخة المريض") in
    // both A4 and receipt (80mm) print modes: on A4 each copy gets its own
    // full page (page-break-after on the first copy) so neither copy can
    // ever run onto or split across a page boundary; on a receipt printer
    // both copies print one after another on the roll, separated by a
    // dashed cut line. A closed slip prints with a clear "مُلغى" watermark
    // so it can never be mistaken for a live one.
    function printTreasuryPayslip(data) {
        const logoUrl = 'https://mafonoitqwwztotgigjg.supabase.co/storage/v1/object/public/logos/logo.png';
        const printedAt = new Date().toLocaleString('ar-EG');
        const isEdited = data.status === 'edited';
        const isClosed = data.status === 'closed';
        const refCode = `TPS-${data.payin_number ?? '0'}`;

        const buildSlip = () => `
    <div class="logo-row"><img src="${logoUrl}" alt="Logo"></div>
    <div class="header-bar">
        ايصال توريد نقديه بالخزينه
        <div class="header-sub">Goustave Roussy International Egypt — Treasury Pay-In Slip</div>
    </div>
    <div class="serial-row">رقم الإيصال <span class="serial-num">#${data.payin_number ?? '—'}</span></div>
    <div class="ref-row">المرجع: ${refCode}</div>
    ${isEdited && !isClosed ? `<div class="edited-badge">⚠️ نسخة معدّلة — Reprint</div>` : ''}
    ${isClosed ? `<div class="closed-badge">🚫 إيصال مُغلق — لم يتم توريده للخزينة</div>` : ''}

    <div class="row"><span class="label">اسم المريض</span><span class="value">${data.patient_name || '-'}</span></div>
    <div class="row"><span class="label">الرقم القومي</span><span class="value">${data.patient_national_id || '-'}</span></div>
    <div class="row"><span class="label">الفئة المالية</span><span class="value">${data.financial_category_name || '-'}</span></div>
    ${data.main_department_name ? `<div class="row"><span class="label">القسم الرئيسي</span><span class="value">${data.main_department_name}</span></div>` : ''}
    <div class="row"><span class="label">نوع الاجراء</span><span class="value">${data.procedure_type || '-'}</span></div>
    ${data.related_payin_number ? `<div class="row"><span class="label">مرتبط بدفعة مقدمة</span><span class="value">إيصال #${data.related_payin_number}</span></div>` : ''}
    <div class="row"><span class="label">التاريخ</span><span class="value">${data.revenue_date || '-'}</span></div>
    ${data.notes ? `<div class="row"><span class="label">ملاحظات</span><span class="value">${data.notes}</span></div>` : ''}

    <div class="amount-box">
        <span class="amount-label">المبلغ المطلوب توريده بالخزينة</span>
        ${(data.amount || 0).toLocaleString()} ج.م
    </div>

    <div class="row"><span class="label">أنشأه</span><span class="value">${data.created_by_name || '-'}</span></div>
    <div class="row"><span class="label">وقت الطباعة</span><span class="value">${printedAt}</span></div>

    <div class="sig-area">
        يُقدَّم هذا الإيصال إلى أمين الخزينة لسداد المبلغ الموضح أعلاه.
        <div class="sig-row">
            <span class="sig-line">توقيع RCM</span>
            <span class="sig-line">توقيع المريض</span>
        </div>
        <div class="stamp-box">مكان ختم واستلام الخزينة</div>
    </div>

    <div class="footer-note">
        ⚠️ هذا الإيصال لا يُعتبر سند قبض رسمياً إلا بعد ختم وتوقيع الخزينة
    </div>`;

        const html = `<!DOCTYPE html>
<html dir="rtl">
<head>
<meta charset="UTF-8">
<title>ايصال توريد نقديه بالخزينه #${data.payin_number}</title>
<style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    @page { margin: 3mm; }
    @media print { .no-print { display: none !important; } }
    body {
        font-family: 'Segoe UI', 'Tajawal', Arial, sans-serif;
        direction: rtl; width: 74mm; max-width: 74mm; margin: 0 auto;
        background: white; font-size: 9px; color: #222; padding: 4px;
    }
    .slip-wrap { position: relative; border: 1.5px solid #7a4f01; border-radius: 4px; padding: 6px; overflow: hidden; }
    .serial-row { text-align: center; font-size: 9px; color: #7a4f01; font-weight: bold; letter-spacing: .3px; margin: -2px 0 1px; }
    .serial-num { font-size: 13px; }
    .ref-row { text-align: center; font-size: 6.5px; color: #999; letter-spacing: .5px; margin-bottom: 4px; }
    .copy-label { display: block; text-align: center; font-size: 8px; color: #7a4f01; font-weight: bold; margin-bottom: 2px; }
    /* Both copies always print — one after another on a receipt roll, or
       one per page on A4 — and a single copy is never split mid-content. */
    .slip-wrap { page-break-inside: avoid; break-inside: avoid; }
    .copy-2 { display: block; margin-top: 6mm; border-top: 2px dashed #999; padding-top: 5mm; }
    @media print and (min-width: 150mm) {
        @page { margin: 8mm; }
        body { width: 100%; max-width: 100%; padding: 0; font-size: 12px; }
        .slip-wrap { width: 70%; margin: 6mm auto; padding: 16px 20px; border-width: 2px; }
        .logo-row img { height: 55px; }
        .header-bar { font-size: 15px; padding: 10px; }
        .header-sub { font-size: 10px; }
        .serial-row { font-size: 14px; margin: 2px 0 2px; }
        .serial-num { font-size: 20px; }
        .ref-row { font-size: 9px; margin-bottom: 8px; }
        .row { font-size: 11px; padding: 5px 0; }
        .amount-box { font-size: 18px; padding: 12px; }
        .sig-area { font-size: 10px; }
        .sig-line { width: 120px; }
        .stamp-box { width: 160px; height: 70px; font-size: 9px; }
        .footer-note { font-size: 9px; }
        .copy-label { font-size: 11px; margin-bottom: 4px; }
        /* On A4, give each copy its own full page instead of stacking them
           with just a dashed line — that stacking is what let the patient
           copy run past the page boundary and get cut off. */
        .copy-first { page-break-after: always; break-after: page; }
        /* A tiny top margin here isn't decorative — some print engines clip
           a bordered box's top edge when it lands exactly at the page-break
           boundary, which is why the patient copy's frame line was missing
           on A4. Nudging it down a bit keeps the border clear of that edge. */
        .copy-2 { margin-top: 5mm; border-top: none; padding-top: 0; }
    }
    .logo-row { text-align: center; margin-bottom: 4px; }
    .logo-row img { height: 38px; width: auto; object-fit: contain; }
    .header-bar {
        background: #7a4f01; color: white; text-align: center; padding: 5px;
        border-radius: 3px; font-size: 10px; font-weight: bold; margin-bottom: 5px;
    }
    .header-sub { font-size: 7px; opacity: 0.9; margin-top: 1px; }
    .edited-badge {
        text-align: center; background: #fff3cd; color: #8B4513; font-weight: bold;
        font-size: 8px; padding: 3px; border-radius: 3px; border: 1px solid #8B451344; margin-bottom: 5px;
    }
    .closed-badge {
        text-align: center; background: #fde2e2; color: #b91c1c; font-weight: bold;
        font-size: 8px; padding: 3px; border-radius: 3px; border: 1px solid #b91c1c55; margin-bottom: 5px;
    }
    .row { display: flex; justify-content: space-between; font-size: 8px; padding: 2px 0; border-bottom: 1px dotted #eee; }
    .row:last-child { border-bottom: none; }
    .label { color: #666; }
    .value { font-weight: bold; color: #111; text-align: left; max-width: 60%; word-break: break-word; }
    .amount-box {
        background: #7a4f01; color: white; text-align: center; padding: 6px;
        border-radius: 3px; margin: 6px 0; font-size: 13px; font-weight: bold;
    }
    .amount-box .amount-label { display: block; font-size: 8px; font-weight: normal; opacity: .9; margin-bottom: 2px; }
    .sig-area { border-top: 1px dashed #aaa; margin-top: 8px; padding-top: 6px; font-size: 7.5px; color: #555; }
    .sig-row { display: flex; justify-content: space-around; margin-top: 10px; text-align: center; }
    .sig-line { display: inline-block; width: 80px; border-top: 1px solid #333; padding-top: 2px; font-size: 7px; }
    .stamp-box {
        width: 90px; height: 42px; border: 1px dashed #7a4f01; border-radius: 3px;
        margin: 8px auto 0; display: flex; align-items: center; justify-content: center;
        text-align: center; font-size: 6.5px; color: #7a4f01; font-weight: bold; padding: 2px;
    }
    .footer-note { text-align: center; font-size: 7px; color: #8B4513; margin-top: 6px; border-top: 1px dashed #ddd; padding-top: 4px; font-weight: bold; }
    .print-btn { display: block; width: 100%; background: #7a4f01; color: white; border: none; padding: 8px; border-radius: 4px; font-size: 12px; cursor: pointer; margin-top: 8px; }
    .watermark {
        position: absolute; top: 40%; left: 50%; transform: translate(-50%, -50%) rotate(-25deg);
        font-size: 22px; font-weight: bold; color: rgba(185, 28, 28, 0.28); border: 4px solid rgba(185, 28, 28, 0.28);
        padding: 4px 14px; border-radius: 6px; pointer-events: none; white-space: nowrap;
    }
    @media print and (min-width: 150mm) { .watermark { font-size: 40px; padding: 8px 24px; } }
</style>
</head>
<body>
<div class="copy-label">نسخة الخزينة — Treasury Copy</div>
<div class="slip-wrap copy-first">
    ${isClosed ? `<div class="watermark">مُلغى</div>` : ''}
    ${buildSlip()}
</div>
<div class="copy-label">نسخة المريض — Patient Copy</div>
<div class="slip-wrap copy-2">
    ${isClosed ? `<div class="watermark">مُلغى</div>` : ''}
    ${buildSlip()}
</div>
<button class="print-btn no-print" onclick="window.print()">🖨️ طباعة الإيصال</button>
</body>
</html>`;

        const win = window.open('', '_blank', 'width=380,height=760');
        if (!win) {
            window.showToast('الرجاء السماح بالنوافذ المنبثقة لطباعة إيصال التوريد', 'error');
            return;
        }
        win.document.write(html);
        win.document.close();
        setTimeout(() => win.print(), 600);
    }

    // ── Treasury Revenue browse/list section ──────────────────────────────────
    // A separate sidebar section listing every pay-in slip created so far,
    // independent of the main revenue entries list/report above. Values
    // here are never added into revenue_entries totals — kept out on
    // purpose so this can later feed its own dashboard visualization.
    function createTreasuryPayslipsSection() {
        const mainContainer = document.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen');
        if (!mainContainer) return false;
        if (document.getElementById('treasuryPayslipsSection')) return true;

        const section = document.createElement('div');
        section.id = 'treasuryPayslipsSection';
        section.className = 'section hidden';
        section.innerHTML = `
            <div class="bg-white rounded-xl shadow p-6 mb-6">
                <h2 class="text-xl font-bold mb-4">🧾 إيصال توريد نقدية بالخزينة جديد — ايصال توريد نقديه بالخزينه</h2>
                <p class="text-xs text-gray-500 mb-4">وحدة مستقلة عن تسجيل الإيراد — القيمة تُدخل يدوياً دائماً، وقيمها لا تُحتسب ضمن إجمالي الإيرادات.</p>

                <div class="grid md:grid-cols-2 gap-4 mb-4">
                    <div class="relative">
                        <label class="block text-sm font-medium mb-2">المريض *</label>
                        <input type="text" id="payslipPatientSearch" placeholder="ابحث بالاسم أو الرقم القومي..."
                               class="w-full p-2 border rounded-lg" oninput="searchPatientsForPayslip()" autocomplete="off">
                        <input type="hidden" id="payslipPatientId">
                        <div id="payslipPatientDropdown" class="hidden absolute z-20 bg-white border rounded-lg shadow-lg w-full max-h-52 overflow-y-auto mt-1"></div>
                    </div>
                    <div>
                        <label class="block text-sm font-medium mb-2">الفئة المالية *</label>
                        <select id="payslipFinancialCategory" class="w-full p-2 border rounded-lg">
                            <option value="">اختر الفئة المالية</option>
                        </select>
                    </div>
                </div>

                <div class="grid md:grid-cols-2 gap-4 mb-4">
                    <div>
                        <label class="block text-sm font-medium mb-2">نوع الاجراء *</label>
                        <select id="payslipProcedureType" class="w-full p-2 border rounded-lg" onchange="onPayslipProcedureTypeChange()">
                            <option value="">اختر نوع الاجراء</option>
                            ${PAYSLIP_PROCEDURE_TYPES.map(t => `<option value="${t}">${t === PAYSLIP_DOCTOR_MARKER ? 'كشف - د/ (اختر اسم الطبيب)' : t}</option>`).join('')}
                        </select>
                    </div>
                    <div id="payslipDeptBox" class="hidden">
                        <label class="block text-sm font-medium mb-2">القسم *</label>
                        <select id="payslipMainDepartment" class="w-full p-2 border rounded-lg">
                            <option value="">اختر القسم</option>
                        </select>
                    </div>
                </div>

                <div id="payslipDoctorBox" class="hidden mb-4 p-3 bg-blue-50 border border-blue-300 rounded-xl">
                    <label class="block text-sm font-bold mb-2 text-blue-700">اسم الطبيب *</label>
                    <select id="payslipDoctorSelect" class="w-full p-2 border rounded-lg" onchange="onPayslipDoctorSelectChange()">
                        ${payslipDoctorOptionsHtml('')}
                    </select>
                    <input type="text" id="payslipDoctorOther" class="hidden w-full p-2 border rounded-lg mt-2" placeholder="اكتب اسم الطبيب">
                </div>

                <div id="payslipAdvanceLinkBox" class="hidden mb-4 p-3 bg-amber-50 border border-amber-300 rounded-xl">
                    <label class="block text-sm font-bold mb-2 text-amber-700">ربط بدفعة تحت الحساب سابقة (اختياري لكن يُنصح به)</label>
                    <div id="payslipAdvanceLinkList" class="space-y-1"></div>
                </div>

                <div class="grid md:grid-cols-2 gap-4 mb-4">
                    <div>
                        <label class="block text-sm font-medium mb-2">القيمة (ج.م) *</label>
                        <input type="number" id="payslipAmount" placeholder="0.00" step="0.01" class="w-full p-2 border rounded-lg">
                    </div>
                    <div>
                        <label class="block text-sm font-medium mb-2">التاريخ *</label>
                        <input type="date" id="payslipDate" class="w-full p-2 border rounded-lg">
                    </div>
                </div>

                <div class="mb-4">
                    <label class="block text-sm font-medium mb-2">ملاحظات</label>
                    <textarea id="payslipNotes" rows="2" class="w-full p-2 border rounded-lg" placeholder="أي ملاحظات إضافية..."></textarea>
                </div>

                <button onclick="savePayslipEntry()" class="bg-indigo-600 text-white px-6 py-2 rounded-lg hover:bg-indigo-700">
                    <i class="ri-printer-line"></i> حفظ وطباعة الإيصال
                </button>
            </div>

            <div class="bg-white rounded-xl shadow p-6">
                <div class="flex justify-between items-center mb-4 flex-wrap gap-2">
                    <h2 class="text-xl font-bold">📋 سجل إيصالات التوريد — Treasury Revenue</h2>
                    <button onclick="exportTreasuryPayslipsToExcel()" class="bg-emerald-600 text-white px-4 py-2 rounded-lg text-sm">
                        <i class="ri-file-excel-line"></i> تصدير Excel (حسب الفترة المحددة)
                    </button>
                    <button id="trOpenReconBtn" type="button" onclick="window.openTreasuryRecon && window.openTreasuryRecon()" class="hidden bg-sky-600 text-white px-4 py-2 rounded-lg text-sm">
                        <i class="ri-scales-3-line"></i> مطابقة الخزينة مع الإيرادات
                    </button>
                </div>

                <div id="payslipEditBox" class="hidden mb-4 p-4 bg-amber-50 border border-amber-300 rounded-xl">
                    <h3 class="font-bold text-amber-700 mb-2">تعديل إيصال التوريد #<span id="payslipEditNumber"></span></h3>
                    <p class="text-xs text-amber-600 mb-2">يمكن تعديل نوع الاجراء والقيمة والملاحظات فقط. لتغيير المريض أو القسم، أغلق أو احذف هذا الإيصال وأنشئ إيصالاً جديداً.</p>
                    <div class="grid md:grid-cols-3 gap-3">
                        <div>
                            <label class="block text-xs font-medium mb-1">نوع الاجراء</label>
                            <select id="payslipEditProcedureType" class="w-full p-2 border rounded-lg text-sm" onchange="onPayslipEditProcedureTypeChange()">
                                ${PAYSLIP_PROCEDURE_TYPES.map(t => `<option value="${t}">${t === PAYSLIP_DOCTOR_MARKER ? 'كشف - د/ (اختر اسم الطبيب)' : t}</option>`).join('')}
                            </select>
                        </div>
                        <div>
                            <label class="block text-xs font-medium mb-1">القيمة (ج.م)</label>
                            <input type="number" id="payslipEditAmount" step="0.01" class="w-full p-2 border rounded-lg text-sm">
                        </div>
                        <div>
                            <label class="block text-xs font-medium mb-1">ملاحظات</label>
                            <input type="text" id="payslipEditNotes" class="w-full p-2 border rounded-lg text-sm">
                        </div>
                    </div>
                    <div id="payslipEditDoctorBox" class="hidden mt-3">
                        <label class="block text-xs font-medium mb-1">اسم الطبيب</label>
                        <select id="payslipEditDoctorSelect" class="w-full p-2 border rounded-lg text-sm" onchange="onPayslipEditDoctorSelectChange()"></select>
                        <input type="text" id="payslipEditDoctorOther" class="hidden w-full p-2 border rounded-lg text-sm mt-2" placeholder="اكتب اسم الطبيب">
                    </div>
                    <div class="flex gap-2 mt-3">
                        <button onclick="saveTreasuryPayslipEdit()" class="bg-amber-600 text-white px-4 py-2 rounded-lg text-sm"><i class="ri-save-line"></i> حفظ وإعادة الطباعة</button>
                        <button onclick="cancelEditTreasuryPayslip()" class="bg-gray-300 text-gray-700 px-4 py-2 rounded-lg text-sm">إلغاء</button>
                    </div>
                </div>

                <div class="mb-3 flex flex-wrap gap-2 items-center">
                    <input type="text" id="payslipSearch" placeholder="🔍 بحث بالاسم أو الرقم القومي أو رقم الإيصال..."
                           class="flex-1 min-w-[200px] p-2 border rounded-lg text-sm" oninput="filterTreasuryPayslips()">
                    <input type="date" id="payslipFilterStart" class="p-2 border rounded-lg text-sm">
                    <input type="date" id="payslipFilterEnd" class="p-2 border rounded-lg text-sm">
                    <button onclick="loadTreasuryPayslips(1)" class="bg-indigo-600 text-white px-4 py-2 rounded-lg text-sm">تصفية</button>
                    <select id="payslipPageSize" class="p-2 border rounded-lg text-sm" onchange="changePayslipPageSize()" title="عدد الصفوف في الصفحة">
                        <option value="25">25 / صفحة</option>
                        <option value="50" selected>50 / صفحة</option>
                        <option value="100">100 / صفحة</option>
                        <option value="200">200 / صفحة</option>
                    </select>
                    <div id="payslipsSummary" class="text-sm bg-indigo-50 border border-indigo-200 rounded-lg px-3 py-2"></div>
                </div>

                <div class="overflow-x-auto max-h-[500px] overflow-y-auto">
                    <table class="w-full text-sm border">
                        <thead class="bg-gray-100 sticky top-0">
                            <tr>
                                <th class="p-2 border">#</th>
                                <th class="p-2 border">التاريخ</th>
                                <th class="p-2 border">المريض</th>
                                <th class="p-2 border">الرقم القومي</th>
                                <th class="p-2 border">نوع الاجراء</th>
                                <th class="p-2 border">القسم</th>
                                <th class="p-2 border">الفئة المالية</th>
                                <th class="p-2 border">القيمة</th>
                                <th class="p-2 border">الحالة</th>
                                <th class="p-2 border">بواسطة</th>
                                <th class="p-2 border">إجراءات</th>
                            </tr>
                        </thead>
                        <tbody id="payslipsTbody">
                            <tr><td colspan="11" class="p-4 text-center text-gray-400">جاري التحميل...</td></tr>
                        </tbody>
                    </table>
                </div>
                <div id="payslipsPager" class="flex flex-wrap items-center justify-between gap-2 mt-3 text-sm"></div>
            </div>
        `;
        mainContainer.appendChild(section);
        document.getElementById('payslipDate').value = todayISO();
        return true;
    }

    function addTreasuryPayslipsSidebarButton() {
        let sidebar = document.querySelector('.w-64 .space-y-2');
        if (!sidebar) sidebar = document.querySelector('.p-4.space-y-2');
        if (!sidebar) sidebar = document.querySelector('.w-64.bg-white.shadow-md .p-4.space-y-2');
        if (!sidebar) {
            const buttons = document.querySelectorAll('.sidebar-btn');
            if (buttons.length > 0 && buttons[0].parentElement) sidebar = buttons[0].parentElement;
        }
        if (!sidebar) return false;
        if (document.querySelector('button[data-module="treasuryPayslipsSection"]')) return true;

        const button = document.createElement('button');
        button.setAttribute('data-module', 'treasuryPayslipsSection');
        button.className = 'sidebar-btn w-full text-right p-3 rounded-lg hover:bg-gray-100 flex items-center justify-between';
        button.innerHTML = `<span>🧾 إيصالات الخزينة</span><i class="ri-receipt-line"></i>`;
        button.onclick = () => {
            document.querySelectorAll('.section').forEach(sec => sec.classList.add('hidden'));
            const sec = document.getElementById('treasuryPayslipsSection');
            if (sec) sec.classList.remove('hidden');
            document.querySelectorAll('.sidebar-btn').forEach(btn => btn.classList.remove('bg-gray-100'));
            button.classList.add('bg-gray-100');
            cancelEditTreasuryPayslip();
            loadTreasuryPayslips(1);
        };
        sidebar.appendChild(button);
        return true;
    }

    let _treasuryPayslipsData = [];      // rows of the CURRENT PAGE only
    let _payslipPage = 1;
    let _payslipPageSize = 50;
    let _payslipTotalCount = 0;
    let _payslipSearchTimer = null;
    let _payslipLoadSeq = 0;             // ignore stale responses when user clicks quickly

    // Shared filter (dates + search) -> PostgREST query-string fragment.
    // Used by the paged list, the totals summary AND the full Excel export so
    // all three always describe exactly the same set of rows.
    function buildPayslipFilterQS() {
        const start = document.getElementById('payslipFilterStart')?.value || '';
        const end   = document.getElementById('payslipFilterEnd')?.value || '';
        let qs = '';
        if (start) qs += `&revenue_date=gte.${start}`;
        if (end)   qs += `&revenue_date=lte.${end}`;
        // strip characters that have meaning inside a PostgREST or=() filter
        const term = (document.getElementById('payslipSearch')?.value || '').trim().replace(/[,()*%\\]/g, ' ').trim();
        if (term) {
            const enc = encodeURIComponent(term);
            const conds = [`patient_name.ilike.*${enc}*`, `patient_national_id.ilike.*${enc}*`];
            if (/^\d+$/.test(term)) conds.push(`payin_number.eq.${term}`);
            qs += `&or=(${conds.join(',')})`;
        }
        return qs;
    }

    // Search box: now runs on the server (across ALL pages), debounced.
    function filterTreasuryPayslips() {
        clearTimeout(_payslipSearchTimer);
        _payslipSearchTimer = setTimeout(() => loadTreasuryPayslips(1), 400);
    }

    function changePayslipPageSize() {
        _payslipPageSize = parseInt(document.getElementById('payslipPageSize')?.value, 10) || 50;
        loadTreasuryPayslips(1);
    }

    function gotoPayslipPage(p) { loadTreasuryPayslips(p); }

    // page === undefined -> stay on the current page (used after edit/close/delete)
    async function loadTreasuryPayslips(page) {
        window.AccessControl?.ready().then(() => document.getElementById('trOpenReconBtn')?.classList.toggle('hidden', !window.AccessControl.canUse('dashboard', 'treasury')));
        const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        if (typeof page === 'number') _payslipPage = Math.max(1, page);
        const seq = ++_payslipLoadSeq;
        const filterQS = buildPayslipFilterQS();
        const base = `${SUPABASE_URL}/rest/v1/${TREASURY_PAYINS_TABLE}`;

        try {
            const offset = (_payslipPage - 1) * _payslipPageSize;
            const pageUrl = `${base}?select=*&order=payin_number.desc&limit=${_payslipPageSize}&offset=${offset}${filterQS}`;
            const res = await axios.get(pageUrl, { headers: { ...headers, Prefer: 'count=exact' } });
            if (seq !== _payslipLoadSeq) return;

            const range = res.headers && (res.headers['content-range'] || res.headers['Content-Range']);
            let total = range && range.includes('/') ? parseInt(range.split('/')[1], 10) : NaN;
            if (Number.isNaN(total)) total = offset + (res.data || []).length;
            _payslipTotalCount = total;

            // Page fell off the end (e.g. last row of last page deleted) -> go back
            const lastPage = Math.max(1, Math.ceil(total / _payslipPageSize));
            if (_payslipPage > lastPage) { _payslipPage = lastPage; return loadTreasuryPayslips(lastPage); }

            _treasuryPayslipsData = res.data || [];
            renderTreasuryPayslipRows(_treasuryPayslipsData);
            renderPayslipPager();
            loadPayslipTotals(filterQS, seq);   // fire-and-forget, light query
        } catch (e) {
            console.error('Error loading treasury payslips:', e);
            window.showToast('خطأ في تحميل إيصالات التوريد بالخزينة', 'error');
        }
    }

    // Totals over ALL filtered rows (not just the visible page). Only pulls
    // two tiny columns, so it stays cheap even with thousands of rows.
    async function loadPayslipTotals(filterQS, seq) {
        const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        const summaryEl = document.getElementById('payslipsSummary');
        if (!summaryEl) return;
        try {
            const rows = await fetchAllPages(
                `${SUPABASE_URL}/rest/v1/${TREASURY_PAYINS_TABLE}?select=amount,status&order=id.asc${filterQS}`, headers);
            if (seq !== _payslipLoadSeq) return;
            if (!rows.length) { summaryEl.innerHTML = ''; return; }
            // Closed slips never went to Treasury — excluded from the total on
            // purpose, shown separately for transparency.
            const active = rows.filter(r => r.status !== 'closed');
            const closed = rows.filter(r => r.status === 'closed');
            const total = active.reduce((a, r) => a + (r.amount || 0), 0);
            const closedTotal = closed.reduce((a, r) => a + (r.amount || 0), 0);
            summaryEl.innerHTML =
                `<strong>عدد الإيصالات:</strong> ${active.length} &nbsp;|&nbsp; <strong>الإجمالي:</strong> ${total.toLocaleString()} ج.م` +
                (closed.length ? ` &nbsp;|&nbsp; <span class="text-red-600">مغلقة: ${closed.length} (${closedTotal.toLocaleString()} ج.م غير محتسبة)</span>` : '');
        } catch (e) {
            console.error('Error loading payslip totals:', e);
        }
    }

    function renderPayslipPager() {
        const el = document.getElementById('payslipsPager');
        if (!el) return;
        const total = _payslipTotalCount;
        if (!total) { el.innerHTML = ''; return; }
        const lastPage = Math.max(1, Math.ceil(total / _payslipPageSize));
        const from = (_payslipPage - 1) * _payslipPageSize + 1;
        const to = Math.min(total, _payslipPage * _payslipPageSize);
        const btn = (label, p, disabled) =>
            `<button ${disabled ? 'disabled' : `onclick="gotoPayslipPage(${p})"`} class="px-3 py-1 border rounded-lg ${disabled ? 'text-gray-300 cursor-not-allowed' : 'hover:bg-gray-100'}">${label}</button>`;
        el.innerHTML =
            `<div class="text-gray-600">عرض ${from}–${to} من ${total.toLocaleString()} إيصال</div>` +
            `<div class="flex items-center gap-1">` +
                btn('«', 1, _payslipPage <= 1) + btn('‹ السابق', _payslipPage - 1, _payslipPage <= 1) +
                `<span class="px-2">صفحة ${_payslipPage} / ${lastPage}</span>` +
                btn('التالي ›', _payslipPage + 1, _payslipPage >= lastPage) + btn('»', lastPage, _payslipPage >= lastPage) +
            `</div>`;
    }

    function renderTreasuryPayslipRows(data) {
        const tbody = document.getElementById('payslipsTbody');
        if (!tbody) return;
        if (!data.length) {
            tbody.innerHTML = `<tr><td colspan="11" class="p-4 text-center text-gray-400">لا توجد إيصالات</td></tr>`;
            const summaryEl = document.getElementById('payslipsSummary');
            if (summaryEl) summaryEl.innerHTML = '';
            return;
        }

        tbody.innerHTML = data.map(r => {
            const isClosed = r.status === 'closed';
            const rowClass = isClosed ? 'border-b bg-red-50/60 text-gray-400' : 'border-b hover:bg-gray-50';
            const nameClass = isClosed ? 'line-through' : '';
            const statusHtml = isClosed
                ? '<span class="text-red-600 font-bold">🚫 مغلق</span>'
                : (r.status === 'edited' ? '<span class="text-amber-600">معدّل</span>' : '<span class="text-emerald-600">نشط</span>');
            const actionsHtml = isClosed
                ? `<button onclick="reprintTreasuryPayslip(${r.id})" class="text-indigo-500 hover:text-indigo-700 text-xs px-1.5 py-0.5 border border-indigo-300 rounded hover:bg-indigo-50"><i class="ri-printer-line"></i> طباعة</button>
                   <button onclick="reopenTreasuryPayslip(${r.id})" class="text-emerald-600 hover:text-emerald-800 text-xs px-1.5 py-0.5 border border-emerald-300 rounded hover:bg-emerald-50 mr-1"><i class="ri-refresh-line"></i> إعادة فتح</button>
                   <button onclick="deleteTreasuryPayslip(${r.id})" class="text-red-500 hover:text-red-700 text-xs px-1.5 py-0.5 border border-red-300 rounded hover:bg-red-50 mr-1"><i class="ri-delete-bin-line"></i> حذف</button>`
                : `<button onclick="reprintTreasuryPayslip(${r.id})" class="text-indigo-500 hover:text-indigo-700 text-xs px-1.5 py-0.5 border border-indigo-300 rounded hover:bg-indigo-50"><i class="ri-printer-line"></i> طباعة</button>
                   <button onclick="editTreasuryPayslip(${r.id})" class="text-blue-500 hover:text-blue-700 text-xs px-1.5 py-0.5 border border-blue-300 rounded hover:bg-blue-50 mr-1"><i class="ri-edit-line"></i> تعديل</button>
                   <button onclick="closeTreasuryPayslip(${r.id})" class="text-orange-500 hover:text-orange-700 text-xs px-1.5 py-0.5 border border-orange-300 rounded hover:bg-orange-50 mr-1"><i class="ri-close-circle-line"></i> إغلاق</button>
                   <button onclick="deleteTreasuryPayslip(${r.id})" class="text-red-500 hover:text-red-700 text-xs px-1.5 py-0.5 border border-red-300 rounded hover:bg-red-50 mr-1"><i class="ri-delete-bin-line"></i> حذف</button>`;

            return `
            <tr class="${rowClass}" data-search="${[r.patient_name, r.patient_national_id, r.payin_number].filter(Boolean).join(' ').toLowerCase()}">
                <td class="p-2 border font-mono">#${r.payin_number}</td>
                <td class="p-2 border">${r.revenue_date || '-'}</td>
                <td class="p-2 border ${nameClass}">${r.patient_name || '-'}</td>
                <td class="p-2 border font-mono text-xs">${r.patient_national_id || '-'}</td>
                <td class="p-2 border text-xs">${r.procedure_type || '-'}</td>
                <td class="p-2 border text-xs">${r.main_department_name || '-'}</td>
                <td class="p-2 border text-xs">${r.financial_category_name || '-'}</td>
                <td class="p-2 border font-semibold ${nameClass}">${(r.amount || 0).toLocaleString()} ج.م</td>
                <td class="p-2 border text-xs">${statusHtml}</td>
                <td class="p-2 border text-xs">${r.created_by_name || '-'}</td>
                <td class="p-2 border whitespace-nowrap">${actionsHtml}</td>
            </tr>`;
        }).join('');
    }

    async function reprintTreasuryPayslip(id) {
        const row = _treasuryPayslipsData.find(r => r.id === id);
        if (!row) { window.showToast('تعذر العثور على الإيصال', 'error'); return; }
        if (row.related_payin_id && !row.related_payin_number) {
            let advance = _treasuryPayslipsData.find(r => r.id === row.related_payin_id);
            if (!advance) {
                // linked advance slip may sit on another page — fetch just its number
                try {
                    const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
                    const headers = window.getHeaders ? window.getHeaders() : {};
                    const r = await axios.get(`${SUPABASE_URL}/rest/v1/${TREASURY_PAYINS_TABLE}?select=payin_number&id=eq.${row.related_payin_id}`, { headers });
                    advance = (r.data || [])[0];
                } catch (e) { console.error('advance lookup failed', e); }
            }
            if (advance) row.related_payin_number = advance.payin_number;
        }
        printTreasuryPayslip(row);
    }

    function editTreasuryPayslip(id) {
        const row = _treasuryPayslipsData.find(r => r.id === id);
        if (!row) { window.showToast('تعذر العثور على الإيصال', 'error'); return; }
        editingPayslipId = id;
        document.getElementById('payslipEditBox').classList.remove('hidden');
        document.getElementById('payslipEditNumber').textContent = row.payin_number;
        document.getElementById('payslipEditProcedureType').value =
            parseConsultationDoctor(row.procedure_type) !== null ? PAYSLIP_DOCTOR_MARKER : (row.procedure_type || '');
        document.getElementById('payslipEditAmount').value = row.amount || 0;
        document.getElementById('payslipEditNotes').value = row.notes || '';
        onPayslipEditProcedureTypeChange(parseConsultationDoctor(row.procedure_type));
        document.getElementById('payslipEditBox').scrollIntoView({ behavior: 'smooth' });
    }

    function onPayslipEditProcedureTypeChange(presetDoctorName) {
        const type = document.getElementById('payslipEditProcedureType').value;
        const box = document.getElementById('payslipEditDoctorBox');
        const isDoctor = type === PAYSLIP_DOCTOR_MARKER;
        box.classList.toggle('hidden', !isDoctor);
        if (!isDoctor) return;
        const selected = presetDoctorName || '';
        document.getElementById('payslipEditDoctorSelect').innerHTML = payslipDoctorOptionsHtml(selected);
        const otherBox = document.getElementById('payslipEditDoctorOther');
        const isKnown = PAYSLIP_DOCTOR_NAMES.includes(selected);
        if (selected && !isKnown) {
            otherBox.value = selected;
            otherBox.classList.remove('hidden');
        } else {
            otherBox.value = '';
            otherBox.classList.add('hidden');
        }
    }

    function onPayslipEditDoctorSelectChange() {
        const val = document.getElementById('payslipEditDoctorSelect').value;
        document.getElementById('payslipEditDoctorOther').classList.toggle('hidden', val !== '__other__');
    }

    function cancelEditTreasuryPayslip() {
        editingPayslipId = null;
        document.getElementById('payslipEditBox')?.classList.add('hidden');
    }

    async function saveTreasuryPayslipEdit() {
        if (!editingPayslipId) return;
        let procedureType = document.getElementById('payslipEditProcedureType').value;
        const amount = parseFloat(document.getElementById('payslipEditAmount').value);
        const notes = document.getElementById('payslipEditNotes').value.trim();

        if (!procedureType) { window.showToast('الرجاء اختيار نوع الاجراء', 'error'); return; }
        if (procedureType === PAYSLIP_DOCTOR_MARKER) {
            const sel = document.getElementById('payslipEditDoctorSelect').value;
            const doctorName = sel === '__other__'
                ? document.getElementById('payslipEditDoctorOther').value.trim()
                : sel;
            if (!doctorName) { window.showToast('الرجاء اختيار اسم الطبيب أو كتابته', 'error'); return; }
            procedureType = `${PAYSLIP_DOCTOR_MARKER} ${doctorName}`;
        }
        if (!amount || amount <= 0) { window.showToast('الرجاء إدخال قيمة صحيحة', 'error'); return; }

        const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};

        try {
            const res = await axios.patch(
                `${SUPABASE_URL}/rest/v1/${TREASURY_PAYINS_TABLE}?id=eq.${editingPayslipId}`,
                { procedure_type: procedureType, amount, notes: notes || null, status: 'edited', updated_at: new Date().toISOString() },
                { headers: { ...headers, Prefer: 'return=representation' } }
            );
            const row = res.data?.[0];
            window.showToast('✅ تم تحديث إيصال التوريد', 'success');
            cancelEditTreasuryPayslip();
            await loadTreasuryPayslips();
            if (row) printTreasuryPayslip(row);
        } catch (e) {
            console.error('Error updating treasury payslip:', e);
            window.showToast('خطأ في تحديث إيصال التوريد', 'error');
        }
    }

    // Closes a slip WITHOUT deleting it — for when a patient postpones the
    // service after the slip was already printed, so the amount will never
    // actually be paid in at Treasury. The row stays in the table (audit
    // trail, sequence intact) but is visually struck out and excluded from
    // the active total. Reversible via reopenTreasuryPayslip.
    async function closeTreasuryPayslip(id) {
        const reason = prompt('سبب الإغلاق (مثال: المريض أجّل الخدمة):');
        if (reason === null) return;

        const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        const userId  = getCurrentUserId();
        const userName = userId ? await getUserName(userId) : 'غير معروف';

        try {
            await axios.patch(
                `${SUPABASE_URL}/rest/v1/${TREASURY_PAYINS_TABLE}?id=eq.${id}`,
                {
                    status: 'closed',
                    closed_at: new Date().toISOString(),
                    closed_by: userId,
                    closed_by_name: userName,
                    closed_reason: reason || null,
                },
                { headers: { ...headers, Prefer: 'return=minimal' } }
            );
            window.showToast('🚫 تم إغلاق إيصال التوريد — لن يُحتسب ضمن الإجمالي', 'success');
            loadTreasuryPayslips();
        } catch (e) {
            console.error('Error closing treasury payslip:', e);
            window.showToast('خطأ في إغلاق إيصال التوريد', 'error');
        }
    }

    async function reopenTreasuryPayslip(id) {
        if (!confirm('إعادة فتح هذا الإيصال وإعادته إلى قائمة الإيصالات النشطة؟')) return;

        const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};

        try {
            await axios.patch(
                `${SUPABASE_URL}/rest/v1/${TREASURY_PAYINS_TABLE}?id=eq.${id}`,
                { status: 'active', closed_at: null, closed_by: null, closed_by_name: null, closed_reason: null },
                { headers: { ...headers, Prefer: 'return=minimal' } }
            );
            window.showToast('✅ تمت إعادة فتح إيصال التوريد', 'success');
            loadTreasuryPayslips();
        } catch (e) {
            console.error('Error reopening treasury payslip:', e);
            window.showToast('خطأ في إعادة فتح إيصال التوريد', 'error');
        }
    }

    // Admin-only, same as deleteRevenueEntry — archives to
    // treasury_payins_deleted before removing the live row, so the audit
    // trail (and the reason, e.g. "wrong patient selected") survives.
    // NOTE: because payin_number is a DB identity column, deleting a slip
    // leaves a gap in the sequence (the number is never reused) — this is
    // intentional and matches how revenue_entries_deleted already works.
    // For "patient postponed the service" use closeTreasuryPayslip instead
    // — it keeps the slip on record with its number intact.
    async function deleteTreasuryPayslip(id) {
        const admin = await isAdminUser();
        if (!admin) {
            window.showToast('❌ حذف إيصالات التوريد مخصص للمدير العام فقط', 'error');
            return;
        }
        const reason = prompt('⚠️ سيتم حذف إيصال التوريد نهائياً وأرشفته. سبب الحذف:');
        if (reason === null) return;

        const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};

        try {
            const row = _treasuryPayslipsData.find(r => r.id === id);
            if (!row) { window.showToast('تعذر العثور على الإيصال', 'error'); return; }

            const deleterId = getCurrentUserId();
            const deleterName = deleterId ? await getUserName(deleterId) : 'غير معروف';

            await axios.post(
                `${SUPABASE_URL}/rest/v1/${TREASURY_PAYINS_DELETED_TABLE}`,
                {
                    original_id: row.id,
                    payin_number: row.payin_number,
                    payin_snapshot: row,
                    patient_id: row.patient_id,
                    patient_name: row.patient_name,
                    amount: row.amount,
                    revenue_date: row.revenue_date,
                    deleted_by: deleterId,
                    deleted_by_name: deleterName,
                    deletion_reason: reason || null,
                },
                { headers: { ...headers, Prefer: 'return=minimal' } }
            );
            await axios.delete(`${SUPABASE_URL}/rest/v1/${TREASURY_PAYINS_TABLE}?id=eq.${id}`, { headers });

            window.showToast('✅ تم حذف إيصال التوريد وأرشفته', 'success');
            loadTreasuryPayslips();
        } catch (e) {
            console.error('Error deleting treasury payslip:', e);
            window.showToast('⚠️ تعذر حذف إيصال التوريد', 'error');
        }
    }

    async function exportTreasuryPayslipsToExcel() {
        const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        let allRows;
        try {
            window.showToast('جاري تجهيز كل الإيصالات للتصدير...', 'info');
            // Exports EVERYTHING matching the current filters (dates + search),
            // independent of which page is on screen.
            allRows = await fetchAllPages(
                `${SUPABASE_URL}/rest/v1/${TREASURY_PAYINS_TABLE}?select=*&order=payin_number.desc${buildPayslipFilterQS()}`, headers);
        } catch (e) {
            console.error('Export fetch failed:', e);
            window.showToast('فشل تحميل البيانات للتصدير', 'error');
            return;
        }
        if (!allRows.length) { window.showToast('لا توجد بيانات للتصدير', 'error'); return; }
        const rows = allRows.map(r => ({
            'رقم الإيصال': r.payin_number,
            'التاريخ': r.revenue_date,
            'المريض': r.patient_name,
            'الرقم القومي': r.patient_national_id,
            'نوع الاجراء': r.procedure_type,
            'القسم': r.main_department_name || '-',
            'الفئة المالية': r.financial_category_name,
            'القيمة': r.amount,
            'الحالة': r.status === 'closed' ? 'مغلق' : (r.status === 'edited' ? 'معدّل' : 'نشط'),
            'سبب الإغلاق': r.closed_reason || '-',
            'تم بواسطة': r.created_by_name,
            'ملاحظات': r.notes || '-',
        }));
        const ws = XLSX.utils.json_to_sheet(rows);
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, 'إيصالات الخزينة');
        const start = document.getElementById('payslipFilterStart')?.value || 'الكل';
        const end   = document.getElementById('payslipFilterEnd')?.value || 'الكل';
        XLSX.writeFile(wb, `treasury_payins_${start}_to_${end}.xlsx`);
        window.showToast(`تم تصدير ${rows.length} إيصال بنجاح`, 'success');
    }

    // ── Revenue Receipt Printer ───────────────────────────────────────────────
    // Prints a thermal-receipt-sized confirmation slip (80mm width).
    // Used as proof that RCM has recorded the service — must be attached to
    // the medical order form before the department provides the service.
    function printRevenueReceipt(data) {
        const logoUrl = 'https://mafonoitqwwztotgigjg.supabase.co/storage/v1/object/public/logos/logo.png';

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
        document.querySelectorAll('#revenueFinancialCategory option[data-inactive]').forEach(o => o.remove());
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

        // Reset contractor section (incl. the "Other" center name)
        document.getElementById('revenueContractorSection')?.classList.add('hidden');
        const contractorSel = document.getElementById('revenueContractorName');
        if (contractorSel) contractorSel.value = '';
        const contractorOther = document.getElementById('revenueContractorOtherName');
        if (contractorOther) contractorOther.value = '';
        _showOtherCenterChip('');

        // Reset surgery / endoscopy choice
        document.getElementById('surgeryKindSection')?.classList.add('hidden');
        const surgeryKindSel = document.getElementById('revenueSurgeryKind');
        if (surgeryKindSel) surgeryKindSel.value = '';

        // Give the patient field back (Satellite Daycare locks it)
        applySatellitePatientMode(false);
        applySatelliteCategoryMode(false);

        // Re-enable save button
        const saveBtn = document.getElementById('saveRevenueBtn');
        if (saveBtn) { saveBtn.disabled = false; saveBtn.classList.remove('opacity-50', 'cursor-not-allowed'); }
    }

    // Load today's statistics
    async function loadTodayStats() {
        const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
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
    function buildRevenueTableModule(rows, viewAll, adminUser, cap = Infinity) {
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
                ${rows.slice(0, cap).map(r => {
                    const searchKey = [r.patients?.name, String(r.patients?.national_id || ''), r.decree_number, r.main_department?.name_ar, r.sub_department?.name_ar].filter(Boolean).join(' ').toLowerCase().replace(/"/g, '&quot;');
                    let svcType = r.service_type ? (r.service_type === 'أخرى' ? `أخرى (${r.service_type_other || '-'})` : r.service_type) : '-';
                    if (surgeryKindLabel(r)) svcType += `<div class="mt-0.5 text-violet-700 bg-violet-50 border border-violet-200 rounded px-1 inline-block text-xs">🔬 ${surgeryKindLabel(r)}<\/div>`;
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
                ${rows.length > cap ? `<tr><td colspan="${colSpanBase + 3}" class="p-2 text-center text-amber-700 bg-amber-50">⚠️ يتم عرض أول ${cap} من ${rows.length} عملية — استخدم البحث أو التصدير لعرض الباقي (الإجمالي أدناه يشمل الكل)</td></tr>` : ''}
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

        const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        const userId = getCurrentUserId();
        const viewAll = await canViewAllData();
        const adminUser = await isAdminUser();

        if (!viewAll && !userId) {
            window.showToast('الرجاء تسجيل الدخول لعرض التقرير', 'error');
            return;
        }

        try {
            let query = `${SUPABASE_URL}/rest/v1/revenue_entries?select=${revEntryCols()}&revenue_date=gte.${startDate}&revenue_date=lte.${endDate}&order=revenue_date.desc,id.desc`;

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
            let data = await _revSelectRetry(query, q => _revFetchRows(q, headers));

            // Resolve department names client-side from already-loaded departments array
            data = data.map(r => ({
                ...r,
                main_department: { name_ar: departments.find(d => d.id === r.department_id)?.name_ar || '-' },
                sub_department: { name_ar: departments.find(d => d.id === r.sub_department_id)?.name_ar || '-' },
                economy_actual_department_name: r.economy_actual_department_id
                    ? (departments.find(d => d.id === r.economy_actual_department_id)?.name_ar || '-')
                    : null
            }));
            data = _revAttachCategory(data);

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

            _revRenderReport(viewAll, adminUser);
        } catch(e) {
            console.error('Report error:', e);
            window.showToast('خطأ في إنشاء التقرير: ' + (e.response?.data?.message || e.message), 'error');
        }
    }

    // Draws summary cards + tables from currentRevenueData (no server call).
    function _revRenderReport(viewAll, adminUser) {
            // Store for client-side search filtering (persists across report re-renders)
            window._revenueEntriesData    = currentRevenueData;
            window._revenueReportMode     = true;
            window._revenueReportViewAll  = viewAll;
            window._revenueReportAdmin    = adminUser;

            const totalRevenue = currentRevenueData.reduce((sum, r) => sum + r.total_value, 0);
            // Satellite Daycare entries all share ONE placeholder patient id, so unique ids
            // would always give 1 for them: every Satellite Daycare ENTRY counts as a patient,
            // every other department still counts unique patient ids.
            const _isSatRow = r => (r.main_department?.name_ar === SATELLITE_DAYCARE_DEPT_NAME)
                || (r.patients?.national_id === SATELLITE_PATIENT_NATIONAL_ID);
            const totalPatients = new Set(currentRevenueData.filter(r => !_isSatRow(r)).map(r => r.patient_id)).size
                + currentRevenueData.filter(r => _isSatRow(r) && r.department_id === r.sub_department_id).length;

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

            document.getElementById('revenueReportResults').innerHTML =
                _revSearchBarHtml({
                    value: '', listMode: false,
                    summary: `<strong>إجمالي الإيرادات:</strong> ${totalRevenue.toLocaleString()} ج.م &nbsp;|&nbsp; <strong>عدد العمليات:</strong> ${currentRevenueData.length}`
                })
                + (adminUser ? `<div class="mb-2 px-3 py-1.5 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700 font-semibold">
                    🔐 وضع المدير العام — صلاحية الحذف مفعّلة لحسابك فقط
                </div>` : '')
                + `<div id="revenueReportContent">${buildReportContentHtml(currentRevenueData, viewAll, adminUser, REV_RENDER_CAP)}</div>`;
    }

    // The two report tables (direct / cross). cap limits DRAWN rows only; totals use all rows.
    function buildReportContentHtml(rows, viewAll, adminUser, cap) {
        const directData = rows.filter(r => r.department_id === r.sub_department_id);
        const crossData  = rows.filter(r => r.department_id !== r.sub_department_id);
        return `
            <div class="mb-6">
                <div class="flex items-center gap-2 mb-3">
                    <span class="inline-block w-3 h-3 rounded-full bg-emerald-500"></span>
                    <h3 class="font-bold text-emerald-700">الإيرادات المباشرة <span class="text-gray-500 font-normal text-sm">(القسم المقدم = القسم المحصل)</span></h3>
                    <span class="ml-auto text-sm font-bold text-emerald-700">${directData.reduce((s,r)=>s+(r.total_value||0),0).toLocaleString()} ج.م</span>
                </div>
                ${buildRevenueTableModule(directData, viewAll, adminUser, cap)}
            </div>
            <div>
                <div class="flex items-center gap-2 mb-3">
                    <span class="inline-block w-3 h-3 rounded-full bg-orange-500"></span>
                    <h3 class="font-bold text-orange-700">الخدمات المتقاطعة <span class="text-gray-500 font-normal text-sm">(قسم مقدم الخدمة يختلف عن قسم التحصيل)</span></h3>
                    <span class="ml-auto text-sm font-bold text-orange-700">${crossData.reduce((s,r)=>s+(r.total_value||0),0).toLocaleString()} ج.م</span>
                </div>
                ${buildRevenueTableModule(crossData, viewAll, adminUser, cap)}
            </div>`;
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
            'تصنيف الخدمة (جراحه/مناظير)': surgeryKindLabel(r) || '-',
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
        let content = document.getElementById('revenueReportResults').innerHTML;
        if (window._revenueReportMode && currentRevenueData.length) {
            content = buildReportContentHtml(currentRevenueData, window._revenueReportViewAll, window._revenueReportAdmin, Infinity);
        }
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
            createTreasuryPayslipsSection();
            // NOTE: no addTreasuryPayslipsSidebarButton() call here — the
            // treasury-payslips tab is now a first-class entry in loader.js's
            // SIDEBAR_BUTTONS / NAV_GROUPS / getSectionId(), so the router-driven
            // sidebar renders and wires its nav item itself. The old manual
            // DOM-injection approach below is unused but left in place in case
            // any other code still calls it directly.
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
            window.onContractorChange = onContractorChange;
            window.openOtherCenterDialog = openOtherCenterDialog;
            window.onNeedsDecreeRenewalChange = onNeedsDecreeRenewalChange;
            window.filterDecreeRenewalNames = filterDecreeRenewalNames;
            window.selectDecreeRenewalName = selectDecreeRenewalName;
            window.printRevenueReceipt = printRevenueReceipt;
            window.filterRevenueEntries = filterRevenueEntries;
            window.clearRevenueEntrySearch = clearRevenueEntrySearch;
            // Task 3: structured decree request handlers (called from inline HTML).
            window.onRevenueTumorTypeChange = onRevenueTumorTypeChange;
            window.filterRevenuePlanSearch = filterRevenuePlanSearch;
            window.selectRevenuePlan = selectRevenuePlan;

            // Treasury pay-in slip (ايصال توريد نقديه بالخزينه) handlers
            window.searchPatientsForPayslip = searchPatientsForPayslip;
            window.selectPatientForPayslip = selectPatientForPayslip;
            window.onPayslipProcedureTypeChange = onPayslipProcedureTypeChange;
            window.onPayslipDoctorSelectChange = onPayslipDoctorSelectChange;
            window.onPayslipEditProcedureTypeChange = onPayslipEditProcedureTypeChange;
            window.onPayslipEditDoctorSelectChange = onPayslipEditDoctorSelectChange;
            window.selectAdvancePayment = selectAdvancePayment;
            window.savePayslipEntry = savePayslipEntry;
            window.clearPayslipForm = clearPayslipForm;
            window.loadTreasuryPayslips = loadTreasuryPayslips;
            window.filterTreasuryPayslips = filterTreasuryPayslips;
            window.changePayslipPageSize = changePayslipPageSize;
            window.gotoPayslipPage = gotoPayslipPage;
            window.reprintTreasuryPayslip = reprintTreasuryPayslip;
            window.editTreasuryPayslip = editTreasuryPayslip;
            window.cancelEditTreasuryPayslip = cancelEditTreasuryPayslip;
            window.saveTreasuryPayslipEdit = saveTreasuryPayslipEdit;
            window.closeTreasuryPayslip = closeTreasuryPayslip;
            window.reopenTreasuryPayslip = reopenTreasuryPayslip;
            window.deleteTreasuryPayslip = deleteTreasuryPayslip;
            window.exportTreasuryPayslipsToExcel = exportTreasuryPayslipsToExcel;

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

/* ════════════════════════════════════════════════════════════════════════════
 * TREASURY vs REVENUE RECONCILIATION  (2026-12)
 * ────────────────────────────────────────────────────────────────────────────
 * A stand-alone view — separate from the dashboard — that takes every treasury
 * pay-in slip (treasury_payins, the "إيصالات الخزينة" tab) of a month and tries
 * to find the revenue entry (revenue_entries) it belongs to.
 *
 * WHAT IT SHOWS
 *   · treasury collected per month, broken down by category / procedure type /
 *     department / day / weekday / user / patient / eligibility group / amount band;
 *   · for every slip: is there a matching revenue entry?
 *        - head-to-head  : same patient, same value (also 2+ entries that add up to
 *                          the slip, or 2+ slips that add up to one entry)
 *        - co-pay        : patient of a CO-PAY-ELIGIBLE financial category (everything
 *                          except Private/Cash 2, State fund 4, HIO 1, UHIA 6) whose
 *                          slip is only a share of the recorded service value
 *        - date differs / value differs / both  (shown only in the hidden
 *                          "matching breakdown" panel, exportable to Excel)
 *        - absent from revenue;
 *   · "what-if": the month's revenue as recorded vs. as it would be if the values
 *     that are on treasury slips but absent from revenue were added to it;
 *   · reverse check: cash revenue entries that have no treasury slip.
 *
 * WHAT IT CANNOT SEE (also printed inside the view)
 *   · money collected by the treasury that was never meant to pass through the RCM
 *     department to get a treasury pay-in slip;
 *   · every service of the departments created AFTER "Satellite Daycare": they do not
 *     pass through RCM, so they cannot be matched against this log.
 *   The result is a screening tool: it must still be validated against the actual log
 *   kept by the Treasury itself.
 * ════════════════════════════════════════════════════════════════════════════ */
(function () {
    'use strict';
    if (window.TreasuryRecon) return;   // already loaded

    const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
    const SLIPS_TABLE  = 'treasury_payins';

    /* ───────────────────────── CONFIGURATION ───────────────────────── */
    // Financial categories that are NOT eligible for a co-pay (the patient pays everything
    // himself, or the state pays everything). 2 = Private/Cash, 4 = State fund, 1 = HIO,
    // 6 = UHIA; 24 / 26 are the retired duplicates that were merged into 1 / 4.
    // EVERY OTHER category is co-pay eligible.
    const NOT_COPAY_ELIGIBLE_CAT_IDS = new Set([1, 2, 4, 6, 24, 26]);
    const GOVT_CAT_IDS   = new Set([1, 4, 6, 24, 26]);
    const CASH_CAT_ID    = 2;
    const CASH_LABEL     = 'Cash - Private';
    // Departments created AFTER this one do not pass through RCM (no treasury pay-in slip).
    const OUT_OF_RCM_AFTER_DEPT_NAME = 'Satellite Daycare';
    // Procedure types that are money movements, not services — there is no service entry to
    // find in revenue for them, so they are excluded from matching by default (the user can
    // switch each one back on in the view).
    const DEFAULT_EXCLUDED_TYPES = ['دفعة تحت الحساب', 'تسوية الحساب', 'استرداد'];
    const AMOUNT_TOL      = 0.01;     // EGP — two values this close are "the same"
    const MAX_COMBINE     = 8;        // max number of entries/slips combined into one match
    const MAX_WINDOW_DAYS = 10;       // data is always fetched ±10 days around the period
    const TYPICAL_COPAY_PCTS = [5, 10, 15, 20, 25, 30, 35, 40, 45, 50];

    /* ───────────────────────── PURE ENGINE ───────────────────────── */
    const E = {};
    E.isCopayEligible = id => id != null && id !== '' && !NOT_COPAY_ELIGIBLE_CAT_IDS.has(Number(id));
    E.dayDiff = (a, b) => Math.round((Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z')) / 86400000);   // a - b
    E.addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
    const near = (a, b) => Math.abs(a - b) <= AMOUNT_TOL;

    // smallest-size subset (size >= minSize) of `items` ({v}) whose values add up to target
    E.subsetSum = function (items, target, minSize, maxSize) {
        const n = items.length;
        const top = Math.min(maxSize || MAX_COMBINE, n);
        for (let size = minSize; size <= top; size++) {
            const pick = [];
            const rec = (start, left, sum) => {
                if (left === 0) return near(sum, target);
                for (let i = start; i <= n - left; i++) {
                    if (sum + items[i].v > target + AMOUNT_TOL) continue;       // values are positive → prune
                    pick.push(i);
                    if (rec(i + 1, left - 1, sum + items[i].v)) return true;
                    pick.pop();
                }
                return false;
            };
            if (rec(0, size, 0)) return pick.map(i => items[i]);
        }
        return null;
    };
    const copayScore = ratio => Math.min(...TYPICAL_COPAY_PCTS.map(p => Math.abs(ratio * 100 - p)));

    /* slips:   [{id, patient_id, revenue_date, amount, financial_category_id, status, main_department_id, procedure_type}]
     * entries: [{id, patient_id, revenue_date, total_value, financial_category_id, department_id, sub_department_id, is_refunded}]
     * opt:     { windowDays, satelliteDeptId, excludedTypes:Set }
     * returns  { results: Map(slipId -> verdict), usedEntryIds:Set, directEntries:[…] }          */
    E.match = function (slips, entries, opt) {
        const W = Math.max(0, Math.min(MAX_WINDOW_DAYS, opt.windowDays == null ? 3 : opt.windowDays));
        const excluded = opt.excludedTypes || new Set();
        const out = new Map();
        const used = new Set();

        // revenue entries usable for matching: real direct (non-cross), non-refunded, positive value
        const direct = entries.filter(e => {
            if (e.is_refunded === true) return false;
            if (!(Number(e.total_value) > 0)) return false;
            if (e.sub_department_id && e.department_id !== e.sub_department_id) return false;
            return !!e.patient_id;
        }).map(e => ({ id: e.id, pid: String(e.patient_id), date: e.revenue_date, v: Number(e.total_value),
                        cat: e.financial_category_id, dept: e.sub_department_id || e.department_id, raw: e }));
        const entById = new Map(direct.map(e => [e.id, e]));

        const byPatE = new Map();
        direct.forEach(e => { if (!byPatE.has(e.pid)) byPatE.set(e.pid, []); byPatE.get(e.pid).push(e); });

        // 1) pre-classification (no matching attempted)
        const pool = [];
        slips.forEach(s => {
            const amount = Number(s.amount) || 0;
            const base = { slip: s, amount, eligible: E.isCopayEligible(s.financial_category_id), entries: [], entryValue: 0 };
            if (s.status === 'closed') { out.set(s.id, { ...base, status: 'closed', reason: 'Closed slip — never delivered to the treasury.' }); return; }
            if (opt.satelliteDeptId != null && s.main_department_id != null && Number(s.main_department_id) > Number(opt.satelliteDeptId)) {
                out.set(s.id, { ...base, status: 'out_of_scope', reason: 'Department created after Satellite Daycare — these services do not pass through RCM, so they cannot be matched.' }); return;
            }
            if (excluded.has(s.procedure_type)) {
                out.set(s.id, { ...base, status: 'excluded_type', reason: 'Procedure type "' + s.procedure_type + '" is a money movement (advance / settlement / refund), not a service — excluded from matching.' }); return;
            }
            if (!s.patient_id) { out.set(s.id, { ...base, status: 'absent', reason: 'Slip has no patient — nothing to match against.' }); return; }
            pool.push({ ...base, id: s.id, pid: String(s.patient_id), date: s.revenue_date, a: amount, cat: s.financial_category_id });
        });

        // 2) per-patient matching, strongest evidence first
        const byPatS = new Map();
        pool.forEach(s => { if (!byPatS.has(s.pid)) byPatS.set(s.pid, []); byPatS.get(s.pid).push(s); });

        const finish = (s, status, kind, ents, extra) => {
            const evalue = ents.reduce((t, e) => t + e.v, 0);
            ents.forEach(e => used.add(e.id));
            const nearest = ents.slice().sort((x, y) => Math.abs(E.dayDiff(s.date, x.date)) - Math.abs(E.dayDiff(s.date, y.date)))[0];
            out.set(s.id, {
                slip: s.slip, amount: s.a, eligible: s.eligible, status, kind,
                entries: ents.map(e => ({ id: e.id, date: e.date, value: e.v, cat: e.cat, dept: e.dept })),
                entryValue: evalue,
                valueDiff: s.a - evalue,
                ratio: evalue > 0 ? s.a / evalue : null,
                dateDiff: nearest ? E.dayDiff(s.date, nearest.date) : null,
                ...extra,
            });
        };
        const pending = list => list.filter(s => !out.has(s.id));

        byPatS.forEach((S, pid) => {
            const En = byPatE.get(pid) || [];
            const free = () => En.filter(e => !used.has(e.id));
            S.sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : y.a - x.a));

            // A — same day, same value, 1 slip ↔ 1 entry
            pending(S).forEach(s => {
                const e = free().find(e => e.date === s.date && near(e.v, s.a));
                if (e) finish(s, 'match_exact', 'single', [e], { reason: 'Same patient, same day, same value.' });
            });
            // B1 — same day, the slip equals the SUM of several entries
            pending(S).forEach(s => {
                const day = free().filter(e => e.date === s.date);
                const sub = day.length > 1 ? E.subsetSum(day, s.a, 2) : null;
                if (sub) finish(s, 'match_exact', 'entries_combined', sub, { reason: 'Slip value equals the sum of ' + sub.length + ' revenue entries of the same day.' });
            });
            // B2 — same day, SEVERAL slips add up to ONE entry (paid in instalments / split slips)
            free().forEach(e => {
                const day = pending(S).filter(s => s.date === e.date).map(s => ({ ...s, v: s.a }));
                const sub = day.length > 1 ? E.subsetSum(day, e.v, 2) : null;
                if (sub) sub.forEach(x => {
                    const s = S.find(q => q.id === x.id);
                    finish(s, 'match_exact', 'slips_combined', [e], { reason: sub.length + ' slips of the same day add up to this one revenue entry (#' + e.id + ', ' + e.v + ').', splitGroup: sub.map(q => q.id), valueDiff: 0, ratio: null });
                });
            });
            // C — same day, co-pay: patient of an eligible category paid only a share of the service value
            pending(S).filter(s => s.eligible).forEach(s => {
                const day = free().filter(e => e.date === s.date && e.v > s.a + AMOUNT_TOL);
                if (day.length) {
                    const best = day.slice().sort((x, y) => copayScore(s.a / x.v) - copayScore(s.a / y.v))[0];
                    finish(s, 'match_copay', 'single', [best], { reason: 'Co-pay-eligible category — slip is ' + (s.a / best.v * 100).toFixed(1) + '% of the recorded service value.' });
                    return;
                }
                const all = free().filter(e => e.date === s.date);
                const tot = all.reduce((t, e) => t + e.v, 0);
                if (all.length > 1 && tot > s.a + AMOUNT_TOL) {
                    finish(s, 'match_copay', 'entries_combined', all, { reason: 'Co-pay-eligible category — slip is ' + (s.a / tot * 100).toFixed(1) + '% of the same-day revenue (' + all.length + ' entries).' });
                }
            });
            // D — same day, value differs (not explainable as co-pay)
            pending(S).forEach(s => {
                const day = free().filter(e => e.date === s.date);
                if (!day.length) return;
                const best = day.slice().sort((x, y) => Math.abs(x.v - s.a) - Math.abs(y.v - s.a))[0];
                const higher = s.a > best.v;
                finish(s, 'diff_value', 'single', [best], { reason: 'Same day, but treasury collected ' + (higher ? 'MORE' : 'LESS') + ' than the revenue entry' + (s.eligible || higher ? '' : ' (category is not co-pay eligible, so a partial value is not expected)') + '.' });
            });
            if (W > 0) {
                const inWin = s => free().filter(e => { const d = Math.abs(E.dayDiff(s.date, e.date)); return d > 0 && d <= W; });
                // E — other day, same value (or sum of same-day entries)
                pending(S).forEach(s => {
                    const c = inWin(s);
                    const one = c.filter(e => near(e.v, s.a)).sort((x, y) => Math.abs(E.dayDiff(s.date, x.date)) - Math.abs(E.dayDiff(s.date, y.date)))[0];
                    if (one) { finish(s, 'diff_date', 'single', [one], { reason: 'Same value, but recorded on a different day.' }); return; }
                    const dates = [...new Set(c.map(e => e.date))].sort((x, y) => Math.abs(E.dayDiff(s.date, x)) - Math.abs(E.dayDiff(s.date, y)));
                    for (const d of dates) {
                        const same = c.filter(e => e.date === d);
                        const sub = same.length > 1 ? E.subsetSum(same, s.a, 2) : null;
                        if (sub) { finish(s, 'diff_date', 'entries_combined', sub, { reason: 'Slip equals the sum of ' + sub.length + ' entries recorded on another day.' }); return; }
                    }
                });
                // F — other day AND co-pay share
                pending(S).filter(s => s.eligible).forEach(s => {
                    const c = inWin(s).filter(e => e.v > s.a + AMOUNT_TOL);
                    if (!c.length) return;
                    const best = c.slice().sort((x, y) => (Math.abs(E.dayDiff(s.date, x.date)) - Math.abs(E.dayDiff(s.date, y.date))) || (copayScore(s.a / x.v) - copayScore(s.a / y.v)))[0];
                    finish(s, 'diff_both', 'copay', [best], { reason: 'Co-pay share (' + (s.a / best.v * 100).toFixed(1) + '%) of an entry recorded on a different day.', copayExplained: true });
                });
                // G — other day AND other value
                pending(S).forEach(s => {
                    const c = inWin(s);
                    if (!c.length) return;
                    const best = c.slice().sort((x, y) => (Math.abs(E.dayDiff(s.date, x.date)) - Math.abs(E.dayDiff(s.date, y.date))) || (Math.abs(x.v - s.a) - Math.abs(y.v - s.a)))[0];
                    finish(s, 'diff_both', 'single', [best], { reason: 'Nearest entry of this patient (±' + W + ' days) — both the day and the value differ.' });
                });
            }
            // leftovers — either revenue exists for the patient somewhere nearby, or nothing at all
            pending(S).forEach(s => {
                const any = En.length > 0;
                const allUsed = En.length > 0 && En.every(e => used.has(e.id));
                out.set(s.id, {
                    slip: s.slip, amount: s.a, eligible: s.eligible, entries: [], entryValue: 0,
                    status: any ? 'unresolved_patient' : 'absent',
                    reason: any
                        ? (allUsed ? 'All of this patient\'s revenue entries in the loaded period are already matched to other slips.'
                                   : 'Patient has revenue entries in the loaded period, but none within ±' + W + ' days of this slip.')
                        : 'No revenue entry exists for this patient in the loaded period.',
                });
            });
        });

        // 3) reverse check — cash revenue entries (category 2) that no slip accounts for
        return { results: out, used, direct, entById };
    };

    E.NOT_RCM_NOTE = 'Not via RCM';
    window.__TreasuryReconEngine = E;

    /* ───────────────────────── UI / DATA LAYER ───────────────────────── */
    const STATUS_META = {
        match_exact:        { label: 'Matched — head to head',            color: '#16a34a', bg: 'bg-green-100 text-green-800',   bucket: 'exact'   },
        match_copay:        { label: 'Matched — co-pay',                  color: '#0d9488', bg: 'bg-teal-100 text-teal-800',     bucket: 'copay'   },
        diff_date:          { label: 'Date differs',                      color: '#f59e0b', bg: 'bg-amber-100 text-amber-800',   bucket: 'diff'    },
        diff_value:         { label: 'Value differs',                     color: '#f97316', bg: 'bg-orange-100 text-orange-800', bucket: 'diff'    },
        diff_both:          { label: 'Date & value differ',               color: '#ef4444', bg: 'bg-red-100 text-red-800',       bucket: 'diff'    },
        unresolved_patient: { label: 'Patient has revenue — no match',    color: '#a855f7', bg: 'bg-purple-100 text-purple-800', bucket: 'unres'   },
        absent:             { label: 'Absent from revenue',               color: '#dc2626', bg: 'bg-rose-100 text-rose-800',     bucket: 'absent'  },
        out_of_scope:       { label: 'Not via RCM (dept after Satellite)', color: '#64748b', bg: 'bg-slate-200 text-slate-700',   bucket: 'nomatch' },
        excluded_type:      { label: 'Excluded type (advance/settle/refund)', color: '#94a3b8', bg: 'bg-slate-100 text-slate-600', bucket: 'nomatch' },
        closed:             { label: 'Closed slip (not collected)',       color: '#cbd5e1', bg: 'bg-gray-100 text-gray-500',     bucket: 'closed'  },
    };
    const BUCKETS = ['exact', 'copay', 'diff', 'unres', 'absent', 'nomatch'];
    const BUCKET_LABEL = { exact: 'Head-to-head', copay: 'Co-pay', diff: 'Date/value differences', unres: 'Unresolved', absent: 'Absent', nomatch: 'Not matchable' };

    const S = {
        loaded: false, loading: false, from: null, to: null, windowDays: 3,
        slips: [], entries: [], cats: [], depts: [], satelliteId: null,
        excludedTypes: new Set(DEFAULT_EXCLUDED_TYPES),
        res: null, rows: [], cashNoSlip: [], baseRevenue: 0, prevMonth: null,
        what: { absent: true, unres: false, shortfall: false, nomatch: false },
        tab: 'category', sort: {}, charts: {}, filterStatus: 'all', search: '',
        showDiff: false, diffShowAll: false,
    };

    const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const money = n => (Number(n) || 0).toLocaleString('en-US', { maximumFractionDigits: 2 });
    const int = n => Math.round(Number(n) || 0).toLocaleString('en-US');
    const pct = (a, b) => b > 0 ? (a / b * 100) : 0;
    const toast = (m, t) => { if (window.showToast) window.showToast(m, t || 'info'); else console.log(m); };
    const headers = () => (window.getHeaders ? window.getHeaders() : {});
    const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const weekday = d => WEEKDAYS[new Date(d + 'T00:00:00Z').getUTCDay()];

    async function fetchAll(base) {
        if (typeof window.fetchAllPages === 'function') return window.fetchAllPages(base, headers(), 1000);
        let off = 0, all = [];
        for (;;) {
            const r = await axios.get(`${base}&limit=1000&offset=${off}`, { headers: headers() });
            const rows = r.data || []; all = all.concat(rows);
            if (rows.length < 1000) break; off += 1000;
        }
        return all;
    }
    async function refData(key, url) {
        const run = () => axios.get(url, { headers: headers() }).then(r => r.data || []);
        return window.getCachedReferenceData ? window.getCachedReferenceData(key, run, 30 * 60 * 1000) : run();
    }
    const catLabel = id => {
        if (id == null) return 'No category';
        if (Number(id) === CASH_CAT_ID) return CASH_LABEL;
        const c = S.cats.find(c => Number(c.id) === Number(id));
        return c ? c.category_name : ('Category #' + id);
    };
    const deptLabel = id => {
        if (id == null || id === '') return 'No department on slip';
        const d = S.depts.find(d => Number(d.id) === Number(id));
        return d ? d.name_ar : ('Dept #' + id);
    };
    const groupOfCat = id => Number(id) === CASH_CAT_ID ? 'Private / Cash (2)' : GOVT_CAT_IDS.has(Number(id)) ? 'Government (State fund / HIO / UHIA)' : 'Co-pay eligible (other categories)';

    /* ── period helpers ── */
    function monthBounds(ym) {
        const [y, m] = ym.split('-').map(Number);
        const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
        return { from: `${ym}-01`, to: `${ym}-${String(last).padStart(2, '0')}` };
    }
    const curMonth = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
    function prevMonthOf(ym) { const [y, m] = ym.split('-').map(Number); const d = new Date(Date.UTC(y, m - 2, 1)); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`; }

    /* ── load + match ── */
    async function loadAll() {
        if (S.loading) return;
        const mode = document.getElementById('trMode').value;
        let from, to;
        if (mode === 'month') { const b = monthBounds(document.getElementById('trMonth').value || curMonth()); from = b.from; to = b.to; }
        else { from = document.getElementById('trFrom').value; to = document.getElementById('trTo').value; }
        if (!from || !to || from > to) { toast('Please choose a valid period', 'error'); return; }
        S.windowDays = Math.max(0, Math.min(MAX_WINDOW_DAYS, parseInt(document.getElementById('trWindow').value, 10) || 0));
        S.loading = true; S.from = from; S.to = to;
        setBody('<div class="py-16 text-center text-gray-400 animate-pulse"><i class="ri-loader-4-line text-4xl"></i><p class="mt-3">Loading treasury slips and revenue entries…</p></div>');
        try {
            const [cats, depts] = await Promise.all([
                refData('financial_categories_id_name', `${SUPABASE_URL}/rest/v1/financial_categories?select=id,category_name&order=category_name.asc`),
                refData('departments_all_id_name', `${SUPABASE_URL}/rest/v1/departments?select=id,name_ar&order=name_ar.asc`),
            ]);
            S.cats = cats; S.depts = depts.map(d => ({ ...d, id: Number(d.id) }));
            const sat = S.depts.find(d => (d.name_ar || '').includes(OUT_OF_RCM_AFTER_DEPT_NAME));
            S.satelliteId = sat ? sat.id : null;

            const exFrom = E.addDays(from, -MAX_WINDOW_DAYS), exTo = E.addDays(to, MAX_WINDOW_DAYS);
            const slipsQ = `${SUPABASE_URL}/rest/v1/${SLIPS_TABLE}?select=*&revenue_date=gte.${from}&revenue_date=lte.${to}&order=revenue_date.asc,payin_number.asc`;
            const entCols = 'id,revenue_date,department_id,sub_department_id,economy_actual_department_id,patient_id,financial_category_id,total_value,service_type,is_refunded,linked_entry_id';
            const entQ = `${SUPABASE_URL}/rest/v1/revenue_entries?select=${entCols}&revenue_date=gte.${exFrom}&revenue_date=lte.${exTo}&order=revenue_date.asc,id.asc`;
            const [slips, entries] = await Promise.all([fetchAll(slipsQ), fetchAll(entQ)]);
            S.slips = slips; S.entries = entries;

            // previous-month comparison (amount only, cheap)
            S.prevMonth = null;
            if (mode === 'month') {
                try {
                    const pb = monthBounds(prevMonthOf(document.getElementById('trMonth').value || curMonth()));
                    const prev = await fetchAll(`${SUPABASE_URL}/rest/v1/${SLIPS_TABLE}?select=amount,status&revenue_date=gte.${pb.from}&revenue_date=lte.${pb.to}&order=id.asc`);
                    const act = prev.filter(r => r.status !== 'closed');
                    S.prevMonth = { count: act.length, amount: act.reduce((t, r) => t + (Number(r.amount) || 0), 0), label: prevMonthOf(document.getElementById('trMonth').value || curMonth()) };
                } catch (e) { console.warn('prev month load failed', e); }
            }
            S.loaded = true;
            S.loading = false;
            recompute();
            renderAll();
        } catch (err) {
            S.loading = false;
            console.error('Treasury reconciliation load error:', err);
            setBody(`<div class="py-12 text-center"><p class="text-red-600 font-semibold">Failed to load data</p><p class="text-xs text-gray-400 mt-1">${esc(err.message || err)}</p></div>`);
        }
    }

    function recompute() {
        const m = E.match(S.slips, S.entries, { windowDays: S.windowDays, satelliteDeptId: S.satelliteId, excludedTypes: S.excludedTypes });
        S.res = m;
        S.rows = S.slips.map(s => {
            const r = m.results.get(s.id);
            return { ...r, slip: s, meta: STATUS_META[r.status], bucket: STATUS_META[r.status].bucket };
        });
        // reverse check — cash entries in the period with no slip behind them
        const satName = id => (deptLabel(id) || '').includes('Satellite');
        S.cashNoSlip = m.direct.filter(e => e.date >= S.from && e.date <= S.to && Number(e.cat) === CASH_CAT_ID && !m.used.has(e.id)
            && !(S.satelliteId != null && e.dept != null && Number(e.dept) > S.satelliteId) && !satName(e.dept));
        S.outOfRcmRevenue = m.direct.filter(e => e.date >= S.from && e.date <= S.to && S.satelliteId != null && Number(e.dept) > S.satelliteId)
            .reduce((t, e) => t + e.v, 0);
        // base revenue = every direct, non-refunded entry of the period (same basis as the dashboard's total),
        // including entries without a patient / with zero value that matching itself has to skip
        S.baseRevenue = S.entries.filter(e => e.revenue_date >= S.from && e.revenue_date <= S.to && e.is_refunded !== true
            && !(e.sub_department_id && e.department_id !== e.sub_department_id)).reduce((t, e) => t + (Number(e.total_value) || 0), 0);
    }

    /* ── aggregation helpers ── */
    const live = () => S.rows.filter(r => r.status !== 'closed');
    function aggregate(rows, keyFn, labelFn) {
        const m = new Map();
        rows.forEach(r => {
            const k = keyFn(r);
            let g = m.get(k);
            if (!g) { g = { key: k, label: labelFn ? labelFn(r, k) : k, count: 0, amount: 0, max: 0, exact: 0, copay: 0, diff: 0, unres: 0, absent: 0, nomatch: 0, patients: new Set() }; m.set(k, g); }
            g.count++; g.amount += r.amount; g.max = Math.max(g.max, r.amount); g[r.bucket] += r.amount;
            if (r.slip.patient_id) g.patients.add(r.slip.patient_id);
        });
        return [...m.values()].map(g => ({ ...g, patientCount: g.patients.size, avg: g.count ? g.amount / g.count : 0 }));
    }
    const matchRate = g => pct(g.exact + g.copay, g.amount - g.nomatch);

    /* ── what-if: added value ── */
    function addedFor(r) {
        if (r.status === 'absent' && S.what.absent) return r.amount;
        if (r.status === 'unresolved_patient' && S.what.unres) return r.amount;
        if ((r.status === 'diff_value' || r.status === 'diff_both') && S.what.shortfall && !r.copayExplained && r.valueDiff > AMOUNT_TOL) return r.valueDiff;
        if ((r.status === 'out_of_scope' || r.status === 'excluded_type') && S.what.nomatch) return r.amount;
        return 0;
    }

    /* ═════════════════════════ RENDERING ═════════════════════════ */
    function setBody(html) { const el = document.getElementById('trBody'); if (el) el.innerHTML = html; }

    function kpi(title, value, sub, cls) {
        return `<div class="rounded-xl p-3 border ${cls || 'bg-white border-gray-200'}"><div class="text-[11px] uppercase tracking-wide text-gray-500 font-semibold">${title}</div>
                <div class="text-xl font-bold mt-1">${value}</div><div class="text-[11px] text-gray-500 mt-0.5">${sub || ''}</div></div>`;
    }

    function renderAll() {
        const rows = live();
        const total = rows.reduce((t, r) => t + r.amount, 0);
        const B = {}; BUCKETS.forEach(b => B[b] = { amount: 0, count: 0 });
        rows.forEach(r => { B[r.bucket].amount += r.amount; B[r.bucket].count++; });
        const closed = S.rows.filter(r => r.status === 'closed');
        const closedAmt = closed.reduce((t, r) => t + r.amount, 0);
        const matchable = total - B.nomatch.amount;
        const matchedAmt = B.exact.amount + B.copay.amount;
        const amounts = rows.map(r => r.amount).sort((a, b) => a - b);
        const median = amounts.length ? (amounts.length % 2 ? amounts[(amounts.length - 1) / 2] : (amounts[amounts.length / 2 - 1] + amounts[amounts.length / 2]) / 2) : 0;
        const days = new Set(rows.map(r => r.slip.revenue_date));
        const patients = new Set(rows.map(r => r.slip.patient_id).filter(Boolean));
        const prev = S.prevMonth;
        const delta = prev && prev.amount > 0 ? ((total - prev.amount) / prev.amount * 100) : null;

        const added = rows.reduce((t, r) => t + addedFor(r), 0);

        setBody(`
        <div class="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-6 gap-3 mb-4">
            ${kpi('Treasury collected', money(total) + ' <span class="text-xs font-normal">EGP</span>', `${int(rows.length)} slips · ${int(patients.size)} patients` + (delta != null ? ` · <span class="${delta >= 0 ? 'text-green-600' : 'text-red-600'}">${delta >= 0 ? '▲' : '▼'} ${Math.abs(delta).toFixed(1)}% vs ${prev.label}</span>` : ''), 'bg-sky-50 border-sky-200')}
            ${kpi('Matched head-to-head', money(B.exact.amount), `${int(B.exact.count)} slips · ${pct(B.exact.amount, matchable).toFixed(1)}% of matchable`, 'bg-green-50 border-green-200')}
            ${kpi('Matched as co-pay', money(B.copay.amount), `${int(B.copay.count)} slips · ${pct(B.copay.amount, matchable).toFixed(1)}% of matchable`, 'bg-teal-50 border-teal-200')}
            ${kpi('Date / value differences', money(B.diff.amount), `${int(B.diff.count)} slips · see matching breakdown`, 'bg-amber-50 border-amber-200')}
            ${kpi('Absent from revenue', money(B.absent.amount), `${int(B.absent.count)} slips · ${pct(B.absent.amount, matchable).toFixed(1)}% of matchable`, 'bg-rose-50 border-rose-200')}
            ${kpi('Not matchable', money(B.nomatch.amount), `${int(B.nomatch.count)} slips · outside RCM / advance / settle / refund`, 'bg-slate-50 border-slate-200')}
        </div>
        <div class="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-6 gap-3 mb-4">
            ${kpi('Unresolved', money(B.unres.amount), `${int(B.unres.count)} slips · patient has other revenue`, 'bg-purple-50 border-purple-200')}
            ${kpi('Overall match rate', pct(matchedAmt, matchable).toFixed(1) + '%', `${money(matchedAmt)} of ${money(matchable)} matchable`)}
            ${kpi('Closed slips (excluded)', money(closedAmt), `${int(closed.length)} slips never reached the treasury`, 'bg-gray-50 border-gray-200')}
            ${kpi('Average / median slip', money(total / (rows.length || 1)) + ' / ' + money(median), `largest ${money(amounts[amounts.length - 1] || 0)}`)}
            ${kpi('Active days', int(days.size), `${money(total / (days.size || 1))} per collection day`)}
            ${kpi('Cash revenue w/o slip', money(S.cashNoSlip.reduce((t, e) => t + e.v, 0)), `${int(S.cashNoSlip.length)} cash entries · reverse check`, 'bg-orange-50 border-orange-200')}
        </div>

        ${renderWhatIf(rows, added)}

        <div class="bg-white rounded-xl shadow-sm border border-gray-200 mb-4">
            <div class="px-4 py-3 border-b flex flex-wrap items-center gap-2">
                <span class="font-bold text-gray-700 mr-2">Breakdowns</span>
                ${[['category', 'Financial category'], ['type', 'Procedure type'], ['dept', 'Department'], ['group', 'Eligibility group'], ['day', 'Day'], ['weekday', 'Weekday'], ['user', 'Entered by'], ['patient', 'Patients (top)'], ['band', 'Amount band'], ['status', 'Match status'], ['slips', 'All slips']]
                    .map(([k, l]) => `<button onclick="TreasuryRecon.setTab('${k}')" class="px-3 py-1 rounded-full text-xs border ${S.tab === k ? 'bg-sky-600 text-white border-sky-700' : 'bg-white text-gray-600 border-gray-300 hover:bg-gray-50'}">${l}</button>`).join('')}
            </div>
            <div id="trTab" class="p-3 overflow-x-auto"></div>
        </div>

        <div class="grid md:grid-cols-2 gap-4 mb-4">
            <div class="bg-white rounded-xl shadow-sm border border-gray-200 p-3"><div class="font-bold text-gray-700 text-sm mb-2">Daily treasury collection by match status</div><div style="height:260px"><canvas id="trDayChart"></canvas></div></div>
            <div class="bg-white rounded-xl shadow-sm border border-gray-200 p-3"><div class="font-bold text-gray-700 text-sm mb-2">Share of treasury value by match result</div><div style="height:260px"><canvas id="trStatusChart"></canvas></div></div>
        </div>

        ${renderDiffPanelShell()}
        `);
        renderTab();
        renderCharts(rows);
        if (S.showDiff) renderDiffPanel();
    }

    /* ── what-if section ── */
    function renderWhatIf(rows, added) {
        const base = S.baseRevenue;
        const adj = base + added;
        const opt = (k, label, hint) => `<label class="flex items-start gap-1.5 text-xs text-gray-700 cursor-pointer" title="${hint}"><input type="checkbox" ${S.what[k] ? 'checked' : ''} onchange="TreasuryRecon.toggleWhat('${k}', this.checked)" class="mt-0.5"> <span>${label}</span></label>`;

        // by category
        const rec = new Map();
        S.entries.filter(e => e.revenue_date >= S.from && e.revenue_date <= S.to && e.is_refunded !== true && !(e.sub_department_id && e.department_id !== e.sub_department_id))
            .forEach(e => { const k = catLabel(e.financial_category_id); rec.set(k, (rec.get(k) || 0) + (Number(e.total_value) || 0)); });
        const add = new Map();
        rows.forEach(r => { const a = addedFor(r); if (a) { const k = catLabel(r.slip.financial_category_id); add.set(k, (add.get(k) || 0) + a); } });
        const keys = [...new Set([...rec.keys(), ...add.keys()])];
        const catRows = keys.map(k => ({ k, rec: rec.get(k) || 0, add: add.get(k) || 0 })).sort((a, b) => (b.rec + b.add) - (a.rec + a.add));

        // by department
        const recD = new Map();
        S.entries.filter(e => e.revenue_date >= S.from && e.revenue_date <= S.to && e.is_refunded !== true && !(e.sub_department_id && e.department_id !== e.sub_department_id))
            .forEach(e => { const k = deptLabel(e.sub_department_id || e.department_id); recD.set(k, (recD.get(k) || 0) + (Number(e.total_value) || 0)); });
        const addD = new Map();
        rows.forEach(r => { const a = addedFor(r); if (a) { const k = deptLabel(r.slip.main_department_id); addD.set(k, (addD.get(k) || 0) + a); } });
        const dk = [...new Set([...recD.keys(), ...addD.keys()])];
        const deptRows = dk.map(k => ({ k, rec: recD.get(k) || 0, add: addD.get(k) || 0 })).sort((a, b) => (b.rec + b.add) - (a.rec + a.add));

        const tbl = (title, list) => `
            <div class="overflow-x-auto"><table class="w-full text-xs"><thead><tr class="text-gray-400 border-b"><th class="text-left py-1">${title}</th><th class="text-right">Recorded</th><th class="text-right">+ Treasury-only</th><th class="text-right">Adjusted</th><th class="text-right">Uplift</th></tr></thead><tbody>
            ${list.map(x => `<tr class="border-b border-gray-50"><td class="py-1">${esc(x.k)}</td><td class="text-right">${money(x.rec)}</td><td class="text-right ${x.add ? 'text-rose-600 font-semibold' : 'text-gray-300'}">${x.add ? '+' + money(x.add) : '—'}</td><td class="text-right font-semibold">${money(x.rec + x.add)}</td><td class="text-right text-gray-500">${x.rec > 0 && x.add ? '+' + (x.add / x.rec * 100).toFixed(1) + '%' : (x.add ? 'new' : '')}</td></tr>`).join('')}
            </tbody></table></div>`;

        return `
        <div class="bg-white rounded-xl shadow-sm border border-rose-200 mb-4">
            <div class="px-4 py-3 border-b bg-rose-50 rounded-t-xl flex flex-wrap items-center justify-between gap-2">
                <div><span class="font-bold text-rose-800">What-if — month revenue if the treasury-only values were added</span>
                <span class="text-xs text-rose-600 ml-2">${S.from} → ${S.to}</span></div>
            </div>
            <div class="p-4">
                <div class="grid md:grid-cols-3 gap-3 mb-3">
                    ${kpi('Revenue as recorded', money(base) + ' EGP', 'direct entries, refunds excluded (same basis as the dashboard)')}
                    ${kpi('Treasury-only value added', '+ ' + money(added) + ' EGP', `${int(rows.filter(r => addedFor(r) > 0).length)} slips`, 'bg-rose-50 border-rose-200')}
                    ${kpi('Revenue if added', money(adj) + ' EGP', base > 0 ? `<b class="text-rose-700">+${(added / base * 100).toFixed(2)}%</b> vs recorded` : '', 'bg-emerald-50 border-emerald-200')}
                </div>
                <div class="flex flex-wrap gap-x-6 gap-y-1 mb-3 p-2 bg-gray-50 rounded-lg">
                    <span class="text-xs font-semibold text-gray-500 mr-1">Add to revenue:</span>
                    ${opt('absent', 'Slips absent from revenue', 'No revenue entry exists for the patient')}
                    ${opt('unres', 'Unresolved (patient has other revenue)', 'The patient has revenue entries but none that can be paired with the slip')}
                    ${opt('shortfall', 'Shortfall where treasury > revenue', 'Only the excess of the slip over the matched entry, for value-differs rows that are not co-pay')}
                    ${opt('nomatch', 'Not-matchable slips (outside RCM / advance / settle / refund)', 'Normally NOT part of revenue — switch on only to see the effect')}
                </div>
                <div class="grid lg:grid-cols-2 gap-4">${tbl('Financial category', catRows)}${tbl('Department (slip department)', deptRows)}</div>
                <p class="text-[11px] text-gray-400 mt-2">Treasury-only value is attributed to the slip's own financial category / department; slips without a department stay under "No department on slip".</p>
            </div>
        </div>`;
    }

    /* ── generic sortable table ── */
    function sortRows(list, id, def) {
        const st = S.sort[id] || def || { k: null, dir: -1 };
        if (!st.k) return list;
        return list.slice().sort((a, b) => {
            const x = a[st.k], y = b[st.k];
            if (typeof x === 'string' || typeof y === 'string') return String(x == null ? '' : x).localeCompare(String(y == null ? '' : y), 'ar') * st.dir;
            return ((x || 0) - (y || 0)) * st.dir;
        });
    }
    function th(id, key, label, cls) {
        const st = S.sort[id] || {};
        const arrow = st.k === key ? (st.dir > 0 ? ' ▲' : ' ▼') : '';
        return `<th class="py-1.5 px-2 ${cls || 'text-right'} cursor-pointer select-none hover:text-sky-600 whitespace-nowrap" onclick="TreasuryRecon.sortBy('${id}','${key}')">${label}${arrow}</th>`;
    }
    function groupTable(id, firstCol, groups) {
        const tot = groups.reduce((t, g) => { ['count', 'amount', 'exact', 'copay', 'diff', 'unres', 'absent', 'nomatch'].forEach(k => t[k] += g[k]); return t; }, { count: 0, amount: 0, exact: 0, copay: 0, diff: 0, unres: 0, absent: 0, nomatch: 0 });
        groups.forEach(g => { g.share = pct(g.amount, tot.amount); g.rate = matchRate(g); });
        const list = sortRows(groups, id, { k: 'amount', dir: -1 });
        const cells = g => `<td class="text-right px-2">${int(g.count)}</td><td class="text-right px-2 font-semibold">${money(g.amount)}</td><td class="text-right px-2 text-gray-500">${money(g.avg)}</td>
            <td class="text-right px-2 text-gray-500">${g.share == null ? '' : g.share.toFixed(1) + '%'}</td>
            <td class="text-right px-2 text-green-700">${g.exact ? money(g.exact) : '—'}</td><td class="text-right px-2 text-teal-700">${g.copay ? money(g.copay) : '—'}</td>
            <td class="text-right px-2 text-amber-700">${g.diff ? money(g.diff) : '—'}</td><td class="text-right px-2 text-purple-700">${g.unres ? money(g.unres) : '—'}</td>
            <td class="text-right px-2 text-rose-700 font-semibold">${g.absent ? money(g.absent) : '—'}</td><td class="text-right px-2 text-slate-500">${g.nomatch ? money(g.nomatch) : '—'}</td>
            <td class="text-right px-2">${(g.amount - g.nomatch) > 0 ? g.rate.toFixed(0) + '%' : '—'}</td>`;
        return `<table class="w-full text-xs"><thead><tr class="text-gray-400 border-b">
            ${th(id, 'label', firstCol, 'text-left')}${th(id, 'count', 'Slips')}${th(id, 'amount', 'Amount')}${th(id, 'avg', 'Avg')}${th(id, 'share', 'Share')}
            ${th(id, 'exact', 'Head-to-head')}${th(id, 'copay', 'Co-pay')}${th(id, 'diff', 'Differences')}${th(id, 'unres', 'Unresolved')}${th(id, 'absent', 'Absent')}${th(id, 'nomatch', 'Not matchable')}${th(id, 'rate', 'Match %')}</tr></thead>
            <tbody>${list.map(g => `<tr class="border-b border-gray-50 hover:bg-gray-50"><td class="py-1.5 px-2">${esc(g.label)}</td>${cells(g)}</tr>`).join('')}</tbody>
            <tfoot><tr class="font-bold border-t-2"><td class="py-1.5 px-2">Total</td>${cells({ ...tot, avg: tot.count ? tot.amount / tot.count : 0, share: 100, rate: matchRate(tot) })}</tr></tfoot></table>`;
    }

    function renderTab() {
        const el = document.getElementById('trTab'); if (!el) return;
        const rows = live();
        let html = '';
        switch (S.tab) {
            case 'category': html = groupTable('t_cat', 'Financial category', aggregate(rows, r => String(r.slip.financial_category_id), r => catLabel(r.slip.financial_category_id))); break;
            case 'type': html = groupTable('t_type', 'Procedure type', aggregate(rows, r => r.slip.procedure_type || '—', r => r.slip.procedure_type || '—')); break;
            case 'dept': html = groupTable('t_dept', 'Department (slip)', aggregate(rows, r => String(r.slip.main_department_id), r => deptLabel(r.slip.main_department_id))); break;
            case 'group': html = groupTable('t_grp', 'Eligibility group', aggregate(rows, r => groupOfCat(r.slip.financial_category_id), r => groupOfCat(r.slip.financial_category_id)))
                + '<p class="text-[11px] text-gray-400 mt-2">Co-pay-eligible = every financial category except Private/Cash (2), State fund (4), Health insurance (1) and Universal health insurance (6).</p>'; break;
            case 'day': html = groupTable('t_day', 'Day', aggregate(rows, r => r.slip.revenue_date, r => r.slip.revenue_date + ' (' + weekday(r.slip.revenue_date).slice(0, 3) + ')')); break;
            case 'weekday': html = groupTable('t_wd', 'Weekday', aggregate(rows, r => weekday(r.slip.revenue_date), r => weekday(r.slip.revenue_date)))
                + '<p class="text-[11px] text-gray-400 mt-2">"Avg" is the average slip; use the Day tab for per-day totals.</p>'; break;
            case 'user': html = groupTable('t_user', 'Entered by', aggregate(rows, r => r.slip.created_by_name || '—', r => r.slip.created_by_name || '—')); break;
            case 'patient': {
                const g = aggregate(rows, r => String(r.slip.patient_id), r => (r.slip.patient_name || '—') + ' · ' + (r.slip.patient_national_id || '-')).sort((a, b) => b.amount - a.amount).slice(0, 50);
                html = '<p class="text-[11px] text-gray-400 mb-1">Top 50 patients by treasury value.</p>' + groupTable('t_pat', 'Patient', g); break;
            }
            case 'band': {
                const bands = [[0, 100, '< 100'], [100, 500, '100 – 499'], [500, 1000, '500 – 999'], [1000, 5000, '1,000 – 4,999'], [5000, 20000, '5,000 – 19,999'], [20000, Infinity, '≥ 20,000']];
                const lab = a => (bands.find(b => a >= b[0] && a < b[1]) || bands[0])[2];
                html = groupTable('t_band', 'Slip amount band', aggregate(rows, r => lab(r.amount), r => lab(r.amount))); break;
            }
            case 'status': html = renderStatusTable(rows); break;
            case 'slips': html = renderSlipsTable(); break;
        }
        el.innerHTML = html;
    }

    function renderStatusTable(rows) {
        const tot = rows.reduce((t, r) => t + r.amount, 0);
        const g = aggregate(rows, r => r.status, r => STATUS_META[r.status].label);
        const list = sortRows(g, 't_status', { k: 'amount', dir: -1 });
        return `<table class="w-full text-xs"><thead><tr class="text-gray-400 border-b">${th('t_status', 'label', 'Match result', 'text-left')}${th('t_status', 'count', 'Slips')}${th('t_status', 'amount', 'Amount')}<th class="text-right px-2">Share</th></tr></thead>
        <tbody>${list.map(x => `<tr class="border-b border-gray-50"><td class="py-1.5 px-2"><span class="px-2 py-0.5 rounded-full ${STATUS_META[x.key].bg}">${x.label}</span></td><td class="text-right px-2">${int(x.count)}</td><td class="text-right px-2 font-semibold">${money(x.amount)}</td><td class="text-right px-2 text-gray-500">${pct(x.amount, tot).toFixed(1)}%</td></tr>`).join('')}</tbody></table>`;
    }

    function slipRowView(r) {
        const s = r.slip;
        return {
            no: s.payin_number, date: s.revenue_date, patient: s.patient_name || '—', nid: s.patient_national_id || '', type: s.procedure_type || '—',
            dept: deptLabel(s.main_department_id), cat: catLabel(s.financial_category_id), amount: r.amount, status: r.meta.label, statusKey: r.status,
            user: s.created_by_name || '—', entryValue: r.entryValue, ref: r,
        };
    }
    function renderSlipsTable() {
        const q = S.search.trim().toLowerCase();
        let list = S.rows.filter(r => S.filterStatus === 'all' || r.status === S.filterStatus)
            .map(slipRowView).filter(v => !q || [v.no, v.patient, v.nid, v.type, v.dept, v.cat, v.user].join(' ').toLowerCase().includes(q));
        const total = list.reduce((t, v) => t + v.amount, 0);
        list = sortRows(list, 't_slips', { k: 'no', dir: -1 });
        const shown = list.slice(0, 500);
        return `<div class="flex flex-wrap gap-2 mb-2 items-center">
            <input type="text" value="${esc(S.search)}" placeholder="🔍 patient / national id / slip # / type…" class="border rounded-lg px-2 py-1 text-xs flex-1 min-w-[200px]" oninput="TreasuryRecon.setSearch(this.value)">
            <select class="border rounded-lg px-2 py-1 text-xs" onchange="TreasuryRecon.setStatusFilter(this.value)"><option value="all">All results</option>${Object.entries(STATUS_META).map(([k, m]) => `<option value="${k}" ${S.filterStatus === k ? 'selected' : ''}>${m.label}</option>`).join('')}</select>
            <span class="text-xs text-gray-500">${int(list.length)} slips · ${money(total)} EGP${list.length > shown.length ? ' · showing first 500 (Excel has all)' : ''}</span></div>
        <table class="w-full text-xs"><thead><tr class="text-gray-400 border-b">${th('t_slips', 'no', '#', 'text-left')}${th('t_slips', 'date', 'Date', 'text-left')}${th('t_slips', 'patient', 'Patient', 'text-left')}${th('t_slips', 'type', 'Type', 'text-left')}${th('t_slips', 'dept', 'Dept', 'text-left')}${th('t_slips', 'cat', 'Category', 'text-left')}${th('t_slips', 'amount', 'Amount')}${th('t_slips', 'entryValue', 'Matched revenue')}${th('t_slips', 'status', 'Result', 'text-left')}</tr></thead>
        <tbody>${shown.map(v => `<tr class="border-b border-gray-50 hover:bg-gray-50" title="${esc(v.ref.reason)}"><td class="px-2 py-1 font-mono">#${esc(v.no)}</td><td class="px-2">${esc(v.date)}</td><td class="px-2">${esc(v.patient)}<span class="text-gray-400 text-[10px] block">${esc(v.nid)}</span></td><td class="px-2">${esc(v.type)}</td><td class="px-2">${esc(v.dept)}</td><td class="px-2">${esc(v.cat)}</td><td class="px-2 text-right font-semibold">${money(v.amount)}</td><td class="px-2 text-right text-gray-500">${v.entryValue ? money(v.entryValue) : '—'}</td><td class="px-2"><span class="px-2 py-0.5 rounded-full ${STATUS_META[v.statusKey].bg}">${esc(v.status)}</span></td></tr>`).join('')}</tbody></table>`;
    }

    /* ── charts ── */
    function renderCharts(rows) {
        if (typeof Chart === 'undefined') return;
        Object.values(S.charts).forEach(c => { try { c.destroy(); } catch (e) {} }); S.charts = {};
        const dayMap = new Map();
        rows.forEach(r => { const d = r.slip.revenue_date; if (!dayMap.has(d)) dayMap.set(d, {}); const o = dayMap.get(d); o[r.bucket] = (o[r.bucket] || 0) + r.amount; });
        const days = [...dayMap.keys()].sort();
        const colors = { exact: '#16a34a', copay: '#0d9488', diff: '#f59e0b', unres: '#a855f7', absent: '#dc2626', nomatch: '#94a3b8' };
        const c1 = document.getElementById('trDayChart');
        if (c1) S.charts.day = new Chart(c1, { type: 'bar', data: { labels: days.map(d => d.slice(5)), datasets: BUCKETS.map(b => ({ label: BUCKET_LABEL[b], data: days.map(d => (dayMap.get(d)[b] || 0)), backgroundColor: colors[b] })) },
            options: { responsive: true, maintainAspectRatio: false, scales: { x: { stacked: true }, y: { stacked: true } }, plugins: { legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 10 } } } } } });
        const tot = BUCKETS.map(b => rows.filter(r => r.bucket === b).reduce((t, r) => t + r.amount, 0));
        const c2 = document.getElementById('trStatusChart');
        if (c2) S.charts.status = new Chart(c2, { type: 'doughnut', data: { labels: BUCKETS.map(b => BUCKET_LABEL[b]), datasets: [{ data: tot, backgroundColor: BUCKETS.map(b => colors[b]) }] },
            options: { responsive: true, maintainAspectRatio: false, cutout: '55%', plugins: { legend: { position: 'right', labels: { boxWidth: 10, font: { size: 10 } } }, tooltip: { callbacks: { label: c => ` ${money(c.parsed)} EGP (${pct(c.parsed, tot.reduce((a, b) => a + b, 0)).toFixed(1)}%)` } } } } });
    }

    /* ── hidden matching-breakdown panel ── */
    function renderDiffPanelShell() {
        return `<div class="bg-white rounded-xl shadow-sm border border-gray-200 mb-4">
            <div class="px-4 py-3 flex flex-wrap items-center justify-between gap-2">
                <div><span class="font-bold text-gray-700">Matching breakdown</span><span class="text-xs text-gray-400 ml-2">slips whose revenue entry has a different day or value, unresolved slips, and the reverse check</span></div>
                <div class="flex gap-2"><button onclick="TreasuryRecon.toggleDiff()" class="px-3 py-1.5 rounded-lg text-xs bg-amber-500 text-white hover:bg-amber-600">${S.showDiff ? 'Hide' : 'Show'} matching breakdown</button>
                <button onclick="TreasuryRecon.exportDiff()" class="px-3 py-1.5 rounded-lg text-xs bg-emerald-600 text-white hover:bg-emerald-700"><i class="ri-file-excel-line"></i> Export matching log (Excel)</button></div>
            </div>
            <div id="trDiff" class="${S.showDiff ? '' : 'hidden'} border-t p-3 overflow-x-auto"></div></div>`;
    }
    function diffRows() {
        return S.rows.filter(r => S.diffShowAll ? r.status !== 'closed' : ['diff_date', 'diff_value', 'diff_both', 'unresolved_patient'].includes(r.status));
    }
    function renderDiffPanel() {
        const el = document.getElementById('trDiff'); if (!el) return;
        const rows = diffRows().sort((a, b) => (a.slip.revenue_date < b.slip.revenue_date ? -1 : 1));
        const entriesTxt = r => r.entries.length ? r.entries.map(e => `#${e.id} · ${e.date} · ${money(e.value)} · ${esc(catLabel(e.cat))} · ${esc(deptLabel(e.dept))}`).join('<br>') : '<span class="text-gray-300">—</span>';
        el.innerHTML = `
        <div class="flex flex-wrap items-center gap-3 mb-2 text-xs">
            <label class="flex items-center gap-1"><input type="checkbox" ${S.diffShowAll ? 'checked' : ''} onchange="TreasuryRecon.setDiffAll(this.checked)"> Show the complete matching log (also fully matched / absent / not-matchable slips)</label>
            <span class="text-gray-500">Date window: ±${S.windowDays} day(s) — change it in the filters above.</span>
        </div>
        <table class="w-full text-xs"><thead><tr class="text-gray-400 border-b"><th class="text-left px-2">Slip</th><th class="text-left px-2">Patient</th><th class="text-left px-2">Slip date</th><th class="text-right px-2">Slip value</th><th class="text-left px-2">Slip category</th><th class="text-left px-2">Matched revenue entries</th><th class="text-right px-2">Revenue value</th><th class="text-right px-2">Δ value</th><th class="text-right px-2">Δ days</th><th class="text-left px-2">Result</th><th class="text-left px-2">Why</th></tr></thead>
        <tbody>${rows.map(r => `<tr class="border-b border-gray-50 align-top"><td class="px-2 font-mono">#${esc(r.slip.payin_number)}</td><td class="px-2">${esc(r.slip.patient_name || '—')}</td><td class="px-2">${esc(r.slip.revenue_date)}</td><td class="px-2 text-right font-semibold">${money(r.amount)}</td><td class="px-2">${esc(catLabel(r.slip.financial_category_id))}${r.eligible ? '<span class="block text-[10px] text-teal-600">co-pay eligible</span>' : ''}</td><td class="px-2">${entriesTxt(r)}</td><td class="px-2 text-right">${r.entryValue ? money(r.entryValue) : '—'}</td><td class="px-2 text-right ${r.valueDiff ? (r.valueDiff > 0 ? 'text-rose-600' : 'text-amber-600') : ''}">${r.entries.length ? (r.valueDiff > 0 ? '+' : '') + money(r.valueDiff) : '—'}</td><td class="px-2 text-right">${r.dateDiff == null ? '—' : r.dateDiff}</td><td class="px-2"><span class="px-2 py-0.5 rounded-full whitespace-nowrap ${r.meta.bg}">${esc(r.meta.label)}</span></td><td class="px-2 text-gray-500">${esc(r.reason || '')}</td></tr>`).join('') || '<tr><td colspan="11" class="text-center text-gray-400 py-4">Nothing to show.</td></tr>'}</tbody></table>
        <h4 class="font-bold text-sm text-gray-700 mt-5 mb-1">Reverse check — cash revenue entries with no treasury slip (${int(S.cashNoSlip.length)} · ${money(S.cashNoSlip.reduce((t, e) => t + e.v, 0))} EGP)</h4>
        <p class="text-[11px] text-gray-400 mb-1">Category "${CASH_LABEL}" entries of the period that no slip accounts for (Satellite Daycare and departments after it are left out). A missing slip can mean the cash never went through the treasury — or the slip was written on another day/for another value.</p>
        <table class="w-full text-xs"><thead><tr class="text-gray-400 border-b"><th class="text-left px-2">Entry</th><th class="text-left px-2">Date</th><th class="text-left px-2">Department</th><th class="text-right px-2">Value</th><th class="text-left px-2">Patient id</th></tr></thead>
        <tbody>${S.cashNoSlip.slice(0, 300).map(e => `<tr class="border-b border-gray-50"><td class="px-2 font-mono">#${e.id}</td><td class="px-2">${e.date}</td><td class="px-2">${esc(deptLabel(e.dept))}</td><td class="px-2 text-right font-semibold">${money(e.v)}</td><td class="px-2">${esc(e.pid)}</td></tr>`).join('')}</tbody></table>`;
    }

    /* ── Excel export ── */
    function wsFrom(rows, widths) {
        const ws = XLSX.utils.json_to_sheet(rows.length ? rows : [{ Note: 'No data' }]);
        const keys = Object.keys(rows[0] || { Note: '' });
        ws['!cols'] = keys.map((k, i) => ({ wch: (widths && widths[i]) || Math.min(45, Math.max(10, k.length + 2)) }));
        return ws;
    }
    function groupRowsForExcel(label, groups) {
        return groups.sort((a, b) => b.amount - a.amount).map(g => ({
            [label]: g.label, Slips: g.count, Amount: +g.amount.toFixed(2), 'Avg slip': +g.avg.toFixed(2), Patients: g.patientCount,
            'Head-to-head': +g.exact.toFixed(2), 'Co-pay': +g.copay.toFixed(2), 'Date/value differences': +g.diff.toFixed(2),
            Unresolved: +g.unres.toFixed(2), Absent: +g.absent.toFixed(2), 'Not matchable': +g.nomatch.toFixed(2), 'Match %': +matchRate(g).toFixed(1),
        }));
    }
    function matchLogRows(rows) {
        return rows.map(r => ({
            'Slip #': r.slip.payin_number, 'Slip date': r.slip.revenue_date, Patient: r.slip.patient_name || '', 'National id': r.slip.patient_national_id || '',
            'Procedure type': r.slip.procedure_type || '', Department: deptLabel(r.slip.main_department_id), 'Slip category': catLabel(r.slip.financial_category_id),
            'Co-pay eligible': r.eligible ? 'Yes' : 'No', 'Slip amount': r.amount, Status: r.slip.status || 'active', 'Entered by': r.slip.created_by_name || '',
            Result: r.meta.label, 'Match kind': r.kind || '',
            'Revenue entry ids': r.entries.map(e => e.id).join(', '), 'Revenue dates': r.entries.map(e => e.date).join(', '),
            'Revenue value': r.entryValue || '', 'Δ value (slip − revenue)': r.entries.length ? +r.valueDiff.toFixed(2) : '',
            'Δ days (slip − revenue)': r.dateDiff == null ? '' : r.dateDiff, 'Slip ÷ revenue %': r.ratio ? +(r.ratio * 100).toFixed(1) : '',
            'Revenue categories': [...new Set(r.entries.map(e => catLabel(e.cat)))].join(', '), 'Revenue departments': [...new Set(r.entries.map(e => deptLabel(e.dept)))].join(', '),
            Why: r.reason || '',
        }));
    }
    function cashNoSlipRows() { return S.cashNoSlip.map(e => ({ 'Revenue entry': e.id, Date: e.date, Department: deptLabel(e.dept), Value: e.v, 'Patient id': e.pid })); }

    function exportDiff() {
        if (!S.loaded) return;
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, wsFrom(matchLogRows(S.rows.filter(r => ['diff_date', 'diff_value', 'diff_both', 'unresolved_patient'].includes(r.status)))), 'Differences');
        XLSX.utils.book_append_sheet(wb, wsFrom(matchLogRows(S.rows)), 'Full matching log');
        XLSX.utils.book_append_sheet(wb, wsFrom(cashNoSlipRows()), 'Cash revenue w-o slip');
        XLSX.writeFile(wb, `Treasury_matching_log_${S.from}_to_${S.to}.xlsx`);
    }
    function exportAll() {
        if (!S.loaded) { toast('Load a period first', 'error'); return; }
        const rows = live();
        const wb = XLSX.utils.book_new();
        const total = rows.reduce((t, r) => t + r.amount, 0);
        const B = {}; BUCKETS.forEach(b => B[b] = { amount: 0, count: 0 });
        rows.forEach(r => { B[r.bucket].amount += r.amount; B[r.bucket].count++; });
        const added = rows.reduce((t, r) => t + addedFor(r), 0);
        const sum = [
            ['Period', `${S.from} → ${S.to}`], ['Date window (days)', S.windowDays],
            ['Treasury collected (non-closed slips)', total], ['Slips', rows.length],
            ...BUCKETS.map(b => [BUCKET_LABEL[b], B[b].amount, B[b].count + ' slips']),
            ['Closed slips (excluded)', S.rows.filter(r => r.status === 'closed').reduce((t, r) => t + r.amount, 0)],
            ['Revenue as recorded (direct, no refunds)', S.baseRevenue], ['Treasury-only value added (current what-if switches)', added],
            ['Revenue if added', S.baseRevenue + added], ['Cash revenue entries without a slip', S.cashNoSlip.reduce((t, e) => t + e.v, 0)],
            [], ['Notes'], ['• Money the treasury collected without an RCM pay-in slip is NOT visible here.'],
            ['• Services of the departments created after Satellite Daycare do not pass through RCM and cannot be matched.'],
            ['• This is a screening result — validate against the actual treasury log.'],
        ];
        XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(sum), 'Summary');
        const gs = [['By category', 'Financial category', aggregate(rows, r => String(r.slip.financial_category_id), r => catLabel(r.slip.financial_category_id))],
            ['By procedure type', 'Procedure type', aggregate(rows, r => r.slip.procedure_type || '—', r => r.slip.procedure_type || '—')],
            ['By department', 'Department', aggregate(rows, r => String(r.slip.main_department_id), r => deptLabel(r.slip.main_department_id))],
            ['By eligibility group', 'Group', aggregate(rows, r => groupOfCat(r.slip.financial_category_id), r => groupOfCat(r.slip.financial_category_id))],
            ['By day', 'Day', aggregate(rows, r => r.slip.revenue_date, r => r.slip.revenue_date + ' (' + weekday(r.slip.revenue_date) + ')')],
            ['By weekday', 'Weekday', aggregate(rows, r => weekday(r.slip.revenue_date), r => weekday(r.slip.revenue_date))],
            ['By user', 'Entered by', aggregate(rows, r => r.slip.created_by_name || '—', r => r.slip.created_by_name || '—')],
            ['By patient', 'Patient', aggregate(rows, r => String(r.slip.patient_id), r => (r.slip.patient_name || '—') + ' · ' + (r.slip.patient_national_id || '-'))]];
        gs.forEach(([name, label, g]) => { const data = groupRowsForExcel(label, g); if (name === 'By day') data.sort((a, b) => String(a[label]).localeCompare(String(b[label]))); XLSX.utils.book_append_sheet(wb, wsFrom(data), name); });
        XLSX.utils.book_append_sheet(wb, wsFrom(matchLogRows(S.rows)), 'All slips + match');
        XLSX.utils.book_append_sheet(wb, wsFrom(matchLogRows(S.rows.filter(r => r.status === 'absent'))), 'Absent from revenue');
        XLSX.utils.book_append_sheet(wb, wsFrom(matchLogRows(S.rows.filter(r => ['diff_date', 'diff_value', 'diff_both', 'unresolved_patient'].includes(r.status)))), 'Differences');
        XLSX.utils.book_append_sheet(wb, wsFrom(cashNoSlipRows()), 'Cash revenue w-o slip');
        XLSX.writeFile(wb, `Treasury_vs_Revenue_${S.from}_to_${S.to}.xlsx`);
    }

    /* ═════════════════════════ SECTION SHELL ═════════════════════════ */
    function noteBox() {
        const after = S.depts.filter(d => S.satelliteId != null && d.id > S.satelliteId).map(d => d.name_ar);
        return `<details class="mb-4 bg-amber-50 border border-amber-300 rounded-xl p-3 text-xs text-amber-900" open>
            <summary class="font-bold cursor-pointer">⚠ What this view can NOT detect — read before relying on the numbers</summary>
            <ul class="list-disc pr-5 pl-5 mt-2 space-y-1">
                <li>Any amount collected by the treasury that was <b>not meant to pass through the RCM department</b> to get a treasury pay-in slip never appears here — it exists only in the treasury's own log.</li>
                <li>All services of the departments created <b>after "${OUT_OF_RCM_AFTER_DEPT_NAME}"</b> do not pass through RCM, so they cannot be matched against this log${S.satelliteId == null ? ' <b class="text-red-600">(department "' + OUT_OF_RCM_AFTER_DEPT_NAME + '" was not found, so this rule is currently NOT applied)</b>' : ''}. Slips of such departments are classed "Not matchable"${after.length ? ': <span class="text-gray-600">' + esc(after.join('، ')) + '</span>' : ''}.</li>
                <li>Matching = same patient, then same value / same day first; co-pay shares are recognised only for co-pay-eligible categories (all except Private/Cash, State fund, HIO, UHIA). Differences are never forced into a match — they are listed in the <i>Matching breakdown</i>.</li>
                <li>This is a screening tool: the result must still be <b>validated against the actual log kept at the Treasury</b>.</li>
            </ul></details>`;
    }

    function buildSection() {
        if (document.getElementById('treasuryReconSection')) return document.getElementById('treasuryReconSection');
        const host = document.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen') || (document.getElementById('dashboardSection') && document.getElementById('dashboardSection').parentElement);
        if (!host) return null;
        const sec = document.createElement('div');
        sec.id = 'treasuryReconSection';
        sec.className = 'section hidden';
        sec.setAttribute('dir', 'ltr');
        sec.style.textAlign = 'left';
        sec.innerHTML = `
        <div class="flex flex-wrap items-start justify-between gap-3 mb-4">
            <div><h2 class="text-2xl font-bold text-gray-800 flex items-center gap-2"><span class="inline-block w-1 h-7 rounded-full bg-sky-500"></span>Treasury vs Revenue</h2>
            <p class="text-xs text-gray-400 mt-1 ml-3">Treasury pay-in slips reconciled against revenue entries · separate from the dashboard totals</p></div>
            <div class="flex flex-wrap items-end gap-2 bg-white border border-gray-200 rounded-xl p-2 shadow-sm">
                <div><label class="block text-[10px] text-gray-400">Period</label><select id="trMode" class="border rounded-lg px-2 py-1 text-xs" onchange="TreasuryRecon.modeChanged()"><option value="month">Month</option><option value="range">Custom range</option></select></div>
                <div id="trMonthBox"><label class="block text-[10px] text-gray-400">Month</label><input type="month" id="trMonth" class="border rounded-lg px-2 py-1 text-xs"></div>
                <div id="trRangeBox" class="hidden flex gap-1"><div><label class="block text-[10px] text-gray-400">From</label><input type="date" id="trFrom" class="border rounded-lg px-2 py-1 text-xs"></div><div><label class="block text-[10px] text-gray-400">To</label><input type="date" id="trTo" class="border rounded-lg px-2 py-1 text-xs"></div></div>
                <div><label class="block text-[10px] text-gray-400" title="How many days apart a slip and its revenue entry may be recorded and still be paired (shown as 'date differs')">Date window</label><select id="trWindow" class="border rounded-lg px-2 py-1 text-xs">${[0, 1, 2, 3, 5, 7, 10].map(n => `<option value="${n}" ${n === 3 ? 'selected' : ''}>±${n} day${n === 1 ? '' : 's'}</option>`).join('')}</select></div>
                <button onclick="TreasuryRecon.load()" class="px-3 py-1.5 rounded-lg text-xs bg-sky-600 text-white hover:bg-sky-700"><i class="ri-refresh-line"></i> Load</button>
                <button onclick="TreasuryRecon.exportAll()" class="px-3 py-1.5 rounded-lg text-xs bg-emerald-600 text-white hover:bg-emerald-700"><i class="ri-file-excel-line"></i> Export Excel</button>
            </div>
        </div>
        <div id="trTypes"></div>
        <div id="trNote"></div>
        <div id="trBody"><div class="py-16 text-center text-gray-400">Choose a month and press <b>Load</b>.</div></div>`;
        host.appendChild(sec);
        document.getElementById('trMonth').value = curMonth();
        return sec;
    }

    function renderTypeChips() {
        const el = document.getElementById('trTypes'); if (!el) return;
        const types = [...new Set([...S.slips.map(s => s.procedure_type).filter(Boolean), ...DEFAULT_EXCLUDED_TYPES])].sort();
        const doctors = types.filter(t => t.startsWith('كشف - د/'));
        el.innerHTML = S.loaded ? `<details class="mb-3 bg-white border border-gray-200 rounded-xl p-3 text-xs"><summary class="cursor-pointer font-semibold text-gray-600">Procedure types left OUT of matching (${S.excludedTypes.size}) — click to change</summary>
            <div class="flex flex-wrap gap-2 mt-2">${types.filter(t => !t.startsWith('كشف - د/')).map(t => `<label class="px-2 py-1 rounded-full border ${S.excludedTypes.has(t) ? 'bg-slate-200 border-slate-400' : 'bg-white border-gray-300'} cursor-pointer"><input type="checkbox" class="mr-1" ${S.excludedTypes.has(t) ? 'checked' : ''} onchange="TreasuryRecon.toggleType(this.dataset.t, this.checked)" data-t="${esc(t)}">${esc(t)}</label>`).join('')}
            ${doctors.length ? `<span class="text-gray-400 self-center">(+ ${doctors.length} doctor consultation types, always matched)</span>` : ''}</div>
            <p class="text-[11px] text-gray-400 mt-1">Ticked types are money movements without a service entry (advance payment, account settlement, refund) and are reported as "Not matchable".</p></details>` : '';
        const nb = document.getElementById('trNote'); if (nb) nb.innerHTML = noteBox();
    }

    async function open() {
        await window.AccessControl?.ready();
        if (!window.AccessControl?.canUse('dashboard', 'treasury')) { toast('You do not have permission to view Treasury reconciliation.', 'error'); return; }
        const sec = buildSection();
        if (!sec) { toast('Could not mount the Treasury reconciliation view.', 'error'); return; }
        document.querySelectorAll('.section').forEach(x => x.classList.add('hidden'));
        sec.classList.remove('hidden');
        document.querySelectorAll('.sidebar-btn').forEach(b => b.classList.remove('bg-gray-100'));
        const nb = document.getElementById('trNote'); if (nb) nb.innerHTML = noteBox();
        if (!S.loaded && !S.loading) loadAll().then(renderTypeChips);
        window.scrollTo(0, 0);
    }

    // entry points: sidebar button (best effort) + a button inside the Treasury tab
    function addEntryPoints() {
        try {
            const exportBtn = document.querySelector('#treasuryPayslipsSection button[onclick^="exportTreasuryPayslipsToExcel"]');
            if (exportBtn && !document.getElementById('trOpenReconBtn')) {
                const b = document.createElement('button');
                b.id = 'trOpenReconBtn'; b.type = 'button';
                b.className = 'hidden bg-sky-600 text-white px-4 py-2 rounded-lg text-sm ml-2';
                b.innerHTML = '<i class="ri-scales-3-line"></i> مطابقة الخزينة مع الإيرادات';
                b.onclick = open;
                exportBtn.parentElement.appendChild(b);
            }
        } catch (e) { /* cosmetic */ }
    }
    let tries = 0;
    const timer = setInterval(() => { addEntryPoints(); if (++tries > 60 || document.getElementById('trOpenReconBtn')) clearInterval(timer); }, 1000);

    window.TreasuryRecon = {
        open, load: () => loadAll().then(renderTypeChips), exportAll, exportDiff,
        modeChanged() { const m = document.getElementById('trMode').value; document.getElementById('trMonthBox').classList.toggle('hidden', m !== 'month'); document.getElementById('trRangeBox').classList.toggle('hidden', m === 'month'); },
        setTab(t) { S.tab = t; renderAll(); },
        sortBy(id, k) { const cur = S.sort[id] || {}; S.sort[id] = { k, dir: cur.k === k ? -cur.dir : (k === 'label' || k === 'type' || k === 'patient' || k === 'status' ? 1 : -1) }; renderTab(); },
        toggleWhat(k, v) { S.what[k] = !!v; renderAll(); },
        toggleType(t, on) { if (on) S.excludedTypes.add(t); else S.excludedTypes.delete(t); recompute(); renderAll(); renderTypeChips(); },
        setSearch(v) { S.search = v; clearTimeout(S._st); S._st = setTimeout(renderTab, 250); },
        setStatusFilter(v) { S.filterStatus = v; renderTab(); },
        toggleDiff() { S.showDiff = !S.showDiff; renderAll(); },
        setDiffAll(v) { S.diffShowAll = !!v; renderDiffPanel(); },
        _state: S,
    };
    window.openTreasuryRecon = open;
    console.log('🏦 Treasury vs Revenue reconciliation module loaded');
})();
