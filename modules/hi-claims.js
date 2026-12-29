/* v32 (Dec 2026) — PDF text no longer drops below its cell (pages are drawn by the browser's own engine) · physician signatures 5b–10b on department bills. */
/* v31 (Dec 2026) — PRINT WITHOUT CLAIM: fixed the button (it read the document-type boxes as approvals) · optional signatures + stamp · print, one PDF, or one PDF per approval. */
/* v30 (Dec 2026) — PRINTED PAGES CENTRED: equal left and right margins on portrait pages and landscape covers. */
/* v29 (Dec 2026) — DEPARTMENT BILLS PRINT IN COLOUR (header bars + column headings), with or without the browser's «Background graphics» option. */
/* v26 (Dec 2026) — PAGE LAYOUT, SIGNATURE KEPT WITH ITS CONTENT, PAGE LOCATOR + PAGE NUMBERS
 *  • Signature + stamp row no longer lands alone on an extra page. Every document (invoice, bill, medical report, cover) is measured after it is built (claimPager, runs inside the printed HTML itself,
 *    so it works for «طباعة», «⬇ HTML», the PDF server and the in-browser PDF alike):
 *      1) if only a little spills to one more page (typically just the signature row) the spacing is squeezed in 3 gentle steps (cell padding → logo / margins / signature size → a slight zoom), the lightest step that removes the extra page wins;
 *      2) if squeezing is not enough, the signature row travels with the last ≥110px of content (never alone), and a table's total row never travels alone either;
 *      3) pages that do continue repeat the table header (thead), like the browser used to.
 *  • Every printed page has a footer: bottom-left, faint, abbreviated LOCATOR «CLAIM · C3/12 · R7 · p2/5 · FIN» = claim · cover 3 of 12 · row 7 in that cover's table · page 2 of the 5 pages of that approval's papers · document type
 *    (INV detailed invoice · FIN final invoice · STB stay bill · VIS visit invoice · RPT medical report · CV cover · MC main cover); centre: «document name — page j of m» (pages inside that one document); right: approval number.
 *  • Page numbers run across ALL papers of one approval (invoices, bills, report) in print order, so a mixed-up pile can be put back in order; covers are numbered inside their own cover.
 *  • Pages are real fixed A4 frames (A4 − 8mm margins; covers A4 landscape) so the footer position and the page count are identical in print, PDF server and in-browser PDF.
 */
/* v23 (Dec 2026) — PRINTING CENTER TAB («مركز الطباعة») — STAGE 1
 *  • The claims screen now has two tabs: «إنشاء المطالبة» (unchanged) and «🖨 مركز الطباعة».
 *  • Printing center: pick the CURRENT claim (the approvals selected in the first tab) or ANY PREVIOUS claim (list of financial_claims, search, ✔ = exact first-print copy) and tick what to print:
 *    invoices (both / detailed / final / none) · medical reports · cover letters (law + branch) · main cover page · signatures + stamp · covers Excel. Output: print parts / PDF and/or Excel.
 *  • Reprint of previous claims moved here (the old name box was removed from the first tab). window.reprintClaimSnapshot is unchanged, so other pages keep working.
 *  • Covers Excel: the per-cover sheets are gone; kept = «الملخص», «تفصيل الأغطية» (one cover per row) and «كل الأغطية» (all covers, vertical). XL_SHEET_PER_COVER = true brings them back.
 *  • New print options: claimType «none» (no invoices) and ctx.noCovers (no cover letters).
 */
/* v25 (Dec 2026) — STAGE 3: setting of every line (outpatient / inpatient / ICU / O.R); Final invoice rows split by setting on mixed approvals; consultation fees = own row with visit counts, never on an invoice;
 *    final bills for inpatient stay / ICU stay / O.R (ctx.stayBills); one checkbox prints invoices for ALL service categories; consumables invoice signed by Physician / Nurse.
 */
/* v24 (Dec 2026) — STAGE 2: PER-VISIT SERVICE INVOICES (ctx.visitInv / visitOther): medication, scan + interventional radiology, blood bank, consumables; one invoice per approval + category + dispensing date.
 */
/* v22 (Dec 2026) — APPROVALS THAT MIX AN INPATIENT STAY AND OUTPATIENT VISITS
 *  • A stay inside the approval with other dated bills OUTSIDE the stay is NORMAL: those days are outpatient visits (visit fee rules unchanged) and are no longer flagged.
 *  • The ONLY date error left (besides future dates): a stay period (stay_from → stay_to) that starts before the approval's issue date or ends after its expiry date (or ends before it starts).
 *  • Such an approval now prints TWO medical reports: «Inpatient» (stay services) and «Outpatient» (visits outside the stay). Pure inpatient / pure outpatient approvals still print one report.
 *  • «🔍 مراجعة وتصحيح» edits the stay period (from / to, days recalculated) of a stay line that leaves the approval frame.
 */
/* v20 (Nov 2026) — EXACT REPRINT OF A CLAIMED CLAIM
 *  • Creating a real claim now also stores a FROZEN PRINT COPY (table hi_claim_snapshots, sql/hi_claim_snapshots.sql): the approvals exactly as printed (patient data, branch, diagnosis, items, discount, serials, order),
 *    the print options (type / report / signatures / main cover / covers only), the print date, the printing user, the discount % and the part size. It is written once and never changed.
 *  • «إعادة طباعة» in the claims-reports page (and the name box here) rebuilds the claim from that copy only — no live approval / patient / price / catalogue data is read, and the print clock is pinned
 *    to the first print (print date, main-cover date, the patient's age in the medical report) — so the reprint is the same document, in the same order and the same parts.
 *  • A claim created BEFORE this version has no copy: it is rebuilt from the current database (best effort, clearly flagged) and the owner / admin may «حفظ كنسخة أصلية» once it has been checked against the paper print.
 */
/* v19 (Nov 2026) — CLAIM PRINTING OPTIONS
 *  • «طباعة الأغطية فقط» (checkbox claimCoversOnly): prints only the covers (law + branch) — no invoices, no medical reports. Works for the trial, a real claim and «إعادة طباعة».
 *  • «غطاء رئيسي للمطالبة» (checkbox claimMainCover): adds ONE portrait main cover as the first page — logo, claim name (the one typed / chosen while printing) + Index,
 *    total BEFORE discount, discount, total AFTER discount, approvals / covers count, printing date and the organization stamp. Totals are always those of the WHOLE claim, even when it is printed in parts (the main cover is in part 1).
 */
/* v18.1 (Nov 2026) — OUTPATIENT VISIT FEE = SEPARATE LINES: oral visit = «كشف طبي» 40 · IV / injectable visit = «كشف طبي» 40 + «إشراف طبي» 75 (= 115).
 *    Old entries (one «إشراف طبي» 75 line per IV visit) are fixed by «احتساب ومراجعة»: the 75 line is kept and the missing 40 «كشف طبي» line is added. A wrong 75 on an oral-only visit is removed.
/* v16-v17 (Nov 2026) — CHANGES IN THIS FILE
 *  • Visit fee: route comes from the COMPLETED catalogue (service_items_backup.administration_route / route_detail; run hi_med_standard_names.sql) → hi_med_route table → drug-name rules.
 *    One fee per visit (approval + date): oral only = كشف طبي 40, any IV/injectable = إشراف طبي 75 (FEE_75_IV_ONLY switches to IV-only). Discharge day counts as inside the stay;
 *    stays on ANY approval of the same patient count. A fee the user locked in the dispensing screen (notes = visit_fee:manual) or typed by hand is never changed, only reported.
 *    Days with only labs/scans/supplies get no new fee unless the box «احتساب … بدون أدوية» is ticked.
 *  • Medical report writes «active ingredient + strength + dosage form» (e.g. Paclitaxel 300 mg Vial) instead of the trade name; column «نوع الحالة» (outpatient / ward / ICU / O.R) in the selection table.
 *  • A real claim prints its own Index (financial_claims.id) beside its name; a trial print has no index and writes nothing.
 *  • A visit-fee line the database refuses (e.g. service date before the approval issue date) is skipped and listed in a downloadable failed-fees report; all other fees are still saved.
 *  • Print center: «⬇ PDF» per part and «PDF لكل الأجزاء» (direct PDF download, rendered one document at a time).
 */
/* ══ HEALTH-INSURANCE WORKFLOW (hi-*) ══ page: «المطالبات المالية» · v4 (expired-by-default + sorting + redesigned selection screen) · v9 medical report: medication type (service_items_backup.med_class, else drug-name rules) ══ */
/**
 * Financial Claims Module - Complete claim generation system
 * FIX: Eliminated N+1 query loops with batch fetching
 * Modified: Summary final invoice, full-width logo banner, smaller fonts
 * v3 (insurance claim cover):
 *   - discount now applies to EVERY service category except medication / consumables
 *   - every approval gets its own final invoice with a globally unique serial number
 *     (allocated atomically by the DB: rpc/allocate_final_invoice_serials)
 *   - cover letter redesigned: grouped by patient.usufruct_law ("قانون الانتفاع"), max 30 rows per cover,
 *     columns = name, national id, approval no., insurance no., law, final-invoice serial, net value, branch
 *   - patients.insurance_number is read from the patients table; usufruct_law is read from approvals.usufruct_law (v29), the patient's law is only a fallback for an approval with none
 *     (see sql/insurance_claim_migration.sql)
 */

(function() {
    console.log('💰 Financial Claims Module loading...');
    window.HIClaimsVersion = 'v32';
    
    window.financialClaimsReady = false;
    
    const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
    const U = window.RCM;                       // shared helpers (shared-utils.js must load first)
    const esc = v => (U ? U.escapeHtml(v) : String(v ?? ''));
    const fmt = v => (U ? U.money(v) : String(v ?? 0));
    let _generating = false;                    // double-click guard
    // approval-letter wording that older data left in the diagnosis column is NOT a diagnosis → treated as «not recorded» (hi-diagnosis.js cleanDx)
    const dxOf = v => { const s = String(v || '').trim(); return (s && window.HIDiagnosis) ? window.HIDiagnosis.cleanDx(s) : s; };
    // v30 — no insurance number recorded → the national ID IS the insurance number (printed exactly like a typed one, no remark)
    const insOf = p => { const ins = String(p?.insurance_number || '').trim(); if (ins && ins !== '-') return ins; const nid = String(p?.national_id || '').trim(); return /^[23]\d{13}$/.test(nid) ? nid : ''; };
    let MC_READY = true;                        // service_items_backup.med_class exists (sql/hi_med_class.sql) — falls back to the name rules when it does not
    let STD_READY = true;                       // service_items_backup.standard_name / administration_route … exist (sql/hi_med_standard_names.sql) — falls back to the drug-name rules when they do not
    const STD_COLS = 'standard_name,active_ingredient,strength,dosage_form,administration_route,route_detail';
    const sib = () => `service_items_backup(item_name,type_id${MC_READY ? ',med_class' : ''}${STD_READY ? ',' + STD_COLS : ''},service_types(type_name))`;
    const isMissingStd = e => (e?.response?.data?.code === '42703' || e?.response?.status === 400) && /standard_name|active_ingredient|administration_route|route_detail|dosage_form|strength/i.test(String(e?.response?.data?.message || e?.message || ''));
    // paged purchases read that survives a database where the optional catalogue columns do not exist yet
    async function fetchPurchasesRetry(urlFn, headers) {
        for (let i = 0; i < 3; i++) {
            try { return await window.fetchAllPages(urlFn(), headers); }
            catch (e) {
                if (STD_READY && isMissingStd(e)) { STD_READY = false; continue; }
                if (MC_READY && isMissingMedClass(e)) { MC_READY = false; continue; }
                throw e;
            }
        }
        return window.fetchAllPages(urlFn(), headers);
    }
    const isMissingMedClass = e => e?.response?.data?.code === '42703' || /med_class/i.test(String(e?.response?.data?.message || e?.message || ''));
    let DX_READY = true;                        // approvals.diagnosis exists (hi_workflow_v6.sql)
    
    // Store current claim data
    let currentApprovals = [];
    let selectedApprovalIds = new Set();
    let currentClaimId = null;
    
    // ── Discount rule ───────────────────────────────────────────────────────────
    // Every service category gets the discount EXCEPT medication and consumables.
    // >>> CONFIRM both values below against your service_types.type_name list <<<
    const DISCOUNT_PERCENT = 10;
    // v20 — what the print builders use as «now» and as the discount %. Normally the live clock and DISCOUNT_PERCENT; buildClaimHtml pins them to the values of the FIRST print while a saved claim is reprinted (and always resets them)
    let _printAt = null, _pct = DISCOUNT_PERCENT;
    const BRANCH_NAME = 'فرع القاهرة';             // main branch: its covers print first (spelling unified with the insurer's list: ة)
    // official branch names (as in the insurer's Excel) — every spelling variant stored in approvals.branch (ه/ة, ى/ي, extra spaces) prints with this one
    const KNOWN_BRANCHES = ['فرع القاهرة', 'فرع الجيزة', 'فرع القليوبية', 'رئاسة الهيئة', 'فرع الشرقية', 'فرع الفيوم', 'فرع بنى سويف', 'فرع المنيا', 'فرع المنوفية', 'فرع كفر الشيخ', 'فرع سوهاج', 'فرع البحيرة', 'فرع دمياط', 'فرع قنا', 'فرع الغربية'];
    const COVER_MAX_ROWS = 30;
    const OPEN_FROM_DATE = '2000-01-01';        // «no start date» for databases whose financial_claims.date_from is NOT NULL
    // Arabic: substring match. English: WHOLE WORDS only.
    const NO_DISCOUNT_AR = ['دواء', 'ادوية', 'أدوية', 'أدويه', 'صيدل', 'مستهلك', 'مستلزم'];
    const NO_DISCOUNT_EN = /\b(medications?|medicines?|drugs?|pharmacy|consumables?|supplies)\b/i;
    
    // ── one-off «صنف آخر» lines and stay periods (purchases.custom_item_name / custom_type_id / stay_from / stay_to) ──
    // A custom line has no catalogue item: its custom_type_id (a real service_types row) decides the group it is printed and discounted under,
    // exactly like a catalogue item of that type.
    // v7 — ONE canonical category per service. The price list still carries legacy Arabic categories (e.g. «تحاليل طبية» next to «Lab Investigation»):
    // a one-off item filed under the legacy name used to print as a separate table / separate row of the final invoice.
    // Every category is mapped to the canonical one the dispensing screen shows, and groups are keyed by that canonical name.
    const CANON_ORDER = ['Medication', 'Lab Investigation', 'Scan/Radiology', 'Pathology', 'Intervention_Radiology', 'O.R', 'Medical Care & Consultations',
        'Specialty & Therapy Services', 'رسوم اقامه', 'Consumables', 'Blood Transfusion', 'Other_Services'];
    const TYPE_ALIAS_RAW = {
        'تحاليل طبية': 'Lab Investigation', 'تحاليل': 'Lab Investigation', 'تحليل طبية': 'Lab Investigation', 'معمل': 'Lab Investigation',
        'أشعة عادية': 'Scan/Radiology', 'أشعة مقطعية': 'Scan/Radiology', 'رنين مغناطيسي': 'Scan/Radiology', 'موجات صوتية ودوبلر': 'Scan/Radiology', 'مسح ذري وعلاج إشعاعي': 'Scan/Radiology', 'أشعة': 'Scan/Radiology',
        'باثولوجي': 'Pathology', 'باثولوجى': 'Pathology',
        'أشعة تداخلية وقسطرة': 'Intervention_Radiology',
        'رسم فتح غرفة العمليات': 'O.R', 'أجهزة غرفة العمليات': 'O.R', 'أتعاب الجراحين': 'O.R', 'أتعاب التخدير': 'O.R',
        'الرعاية الطبية والاستشارات': 'Medical Care & Consultations', 'العيادة الخارجية والكشوفات': 'Medical Care & Consultations',
        'خدمات الأقسام التخصصية': 'Specialty & Therapy Services', 'العلاج الطبيعي': 'Specialty & Therapy Services', 'الغسيل الكلوي': 'Specialty & Therapy Services', 'طب الأسنان': 'Specialty & Therapy Services',
        'اقامه': 'رسوم اقامه', 'إقامة داخلية': 'رسوم اقامه', 'رسوم مرافق مريض': 'رسوم اقامه', 'الرعاية المركزة والحضانات': 'رسوم اقامه',
        'رسوم فتح غرفه القسم الداخلي': 'رسوم اقامه', 'رسوم فتح غرفه قسم البرايفت': 'رسوم اقامه'
    };
    let _aliasNorm = null;
    function canonType(rawName) {
        const raw = String(rawName || '').replace(/\s+/g, ' ').trim();
        if (!raw) return 'أخرى';
        if (CANON_ORDER.includes(raw)) return raw;
        if (!_aliasNorm) { _aliasNorm = {}; Object.keys(TYPE_ALIAS_RAW).forEach(k => { _aliasNorm[norm(k)] = TYPE_ALIAS_RAW[k]; }); CANON_ORDER.forEach(k => { _aliasNorm[norm(k)] = k; }); }
        const hit = _aliasNorm[norm(raw)];
        if (hit) return hit;
        // v8: a residence-type category under any other name (ICU, intermediate care, incubators, patient/companion stay) is still «رسوم اقامه»
        if (/رعاية مركزة|الرعاية المركزة|الرعاية المتوسطة|حضان|اقام|إقام/.test(raw)) return 'رسوم اقامه';
        return raw;
    }
    function purchaseTypeName(p) {
        if (p.custom_type_id) return canonType(p.custom_type?.type_name || 'أخرى');
        return canonType(p.service_items_backup?.service_types?.type_name || 'أخرى');
    }
    function purchaseTypeId(p) { return purchaseTypeName(p); }          // group key = canonical category name
    // print order of the categories inside one bill (fixed, not "whatever was dispensed first")
    function orderGroups(byType) {
        const rank = k => { const i = CANON_ORDER.indexOf(k); return i < 0 ? 999 : i; };
        const out = {};
        Object.keys(byType).sort((x, y) => rank(x) - rank(y) || String(x).localeCompare(String(y), 'ar')).forEach(k => { out[k] = byType[k]; });
        return out;
    }
    function purchaseItemName(p) {
        return p.custom_item_name || p.service_items_backup?.item_name || 'غير معروف';
    }

    // ── v6: monthly claim naming ────────────────────────────────────────────────
    // ONE real claim per month, printed at the start of the month and named after the month it is printed in (NOV-2026, DEC-2026 …).
    const MONTHS_EN = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
    function monthClaimLabel(d) { d = d || new Date(); return `${MONTHS_EN[d.getMonth()]}-${d.getFullYear()}`; }
    // how many claims already carry this month's label (NOV-2026, NOV-2026-2 …)
    async function countMonthClaims(label) {
        try {
            const r = await axios.get(`${SUPABASE_URL}/rest/v1/financial_claims?select=id&claim_number=ilike.${encodeURIComponent(label)}*`,
                { headers: { ...(window.getHeaders ? window.getHeaders() : {}), Prefer: 'count=exact', Range: '0-0', 'Range-Unit': 'items' } });
            const m = /\/(\d+)$/.exec(r.headers?.['content-range'] || '');
            return m ? Number(m[1]) : (r.data || []).length;
        } catch (e) { console.warn('month claim count failed', e?.message); return 0; }
    }
    // rename the claim the server just created (CL-2026-11-001) to its monthly name; keeps the server number when the rename is refused
    async function nameClaimByMonth(claimId, label, existing) {
        const name = existing > 0 ? `${label}-${existing + 1}` : label;
        try {
            const r = await axios.patch(`${SUPABASE_URL}/rest/v1/financial_claims?id=eq.${encodeURIComponent(claimId)}`, { claim_number: name },
                { headers: { ...(window.getHeaders ? window.getHeaders() : {}), Prefer: 'return=representation' } });
            if ((r.data || []).length === 1) return name;
        } catch (e) { console.warn('claim rename failed', e?.message); }
        return null;
    }
    // a «صنف آخر» line is appended AFTER the catalogue lines of its category (inside the same bill, same subtotal, same discount rule)
    const isCustomLine = p => !!p.custom_item_name;
    // v5: the rule lives in service_types.is_discountable (same flag the server uses when it freezes the claim);
    // the keyword rule below is only the fallback while that column does not exist yet
    let NON_DISCOUNT_TYPES = null;
    async function loadDiscountRules() {
        try {
            const r = await axios.get(`${SUPABASE_URL}/rest/v1/service_types?select=type_name,is_discountable`, { headers: window.getHeaders ? window.getHeaders() : {} });
            NON_DISCOUNT_TYPES = new Set((r.data || []).filter(t => t.is_discountable === false).map(t => String(t.type_name || '')));
        } catch (_) { NON_DISCOUNT_TYPES = null; }
    }
    function isDiscountedService(serviceTypeName) {
        const name = String(serviceTypeName || '');
        if (NON_DISCOUNT_TYPES) return !NON_DISCOUNT_TYPES.has(name);
        const excluded = NO_DISCOUNT_AR.some(w => name.includes(w)) || NO_DISCOUNT_EN.test(name);
        return !excluded;
    }
    
    // Fills discount_value / net on every type group and returns {gross, net} for the approval
    function applyDiscounts(purchasesByType) {
        let gross = 0, net = 0;
        for (const t of Object.values(purchasesByType)) {
            t.discount_value = t.isDiscounted ? U.round2(t.subtotal * DISCOUNT_PERCENT / 100) : 0;
            t.net = U.round2(t.subtotal - t.discount_value);
            gross = U.round2(gross + t.subtotal);
            net = U.round2(net + t.net);
        }
        return { gross, net };
    }
    
    // ═══════════════════════════════════════════════════════════════════════════
    // v4 — claim selection screen
    //   • DEFAULT: only approvals that are EXPIRED as of the "as-of" date are listed (a claim is raised after the approval ended).
    //     Purchases of still-active approvals are an EXCEPTION: they stay hidden (with a visible counter) until the user ticks
    //     "إدراج الموافقات السارية" — switching it needs no new search.
    //   • "as-of" date = min(period end, today) unless the user edits it; expired  <=>  expiry_date < as-of.
    //   • Sorting (also by clicking a header): approval start date, expiry date, gross value, net value, patient, approval no.,
    //     insurance no., law, purchases count — either direction. The printed invoices / covers follow the chosen order.
    //   • Selection survives sorting / filtering; patients with missing insurance data cannot be ticked (edit button on the row).
    // ═══════════════════════════════════════════════════════════════════════════
    const V = { q: '', law: '', data: 'all', includeActive: false, sort: 'expiry_date', dir: 'asc', asOf: '', asOfTouched: false, svc: { on: false, from: '', to: '' }, svcOut: [] };
    const SORTS = {
        expiry_date:      { label: 'تاريخ انتهاء الموافقة',       get: a => a.expiry_raw || '' },
        issue_date:       { label: 'تاريخ بدء (إصدار) الموافقة',  get: a => a.issue_raw || '' },
        total_value:      { label: 'القيمة الإجمالية (قبل الخصم)', get: a => a.total_value, num: true },
        net_total:        { label: 'القيمة بعد الخصم',            get: a => a.net_total, num: true },
        patient_name:     { label: 'اسم المريض',                  get: a => a.patient_name || '' },
        approval_number:  { label: 'رقم الموافقة',                get: a => a.approval_number || '' },
        insurance_number: { label: 'الرقم التأميني',              get: a => a.insurance_number || '' },
        usufruct_law:     { label: 'قانون الانتفاع',              get: a => a.usufruct_law || '' },
        purchases_count:  { label: 'عدد المشتريات',               get: a => a.purchases_count, num: true },
        // v17 — review sorts: the entries that need fixing come first (they never decide the printed order, see orderedSelected)
        dx_missing_first:   { label: '⚠ بدون تشخيص أولًا',                get: a => a.diagnosis ? 1 : 0, num: true, diag: true },
        ins_missing_first:  { label: '⚠ بدون رقم تأميني / قانون أولًا',   get: a => (a.insurance_number && a.usufruct_law) ? 1 : 0, num: true, diag: true },
        issues_count:       { label: '⚠ الأكثر ملاحظات أولًا (الكل)',      get: a => a._pr ? a._pr.count : 0, num: true, diag: true, dir: 'desc' },
        date_problems:      { label: '⚠ مشاكل التواريخ أولًا (مستقبلي / إقامة خارج فترة الموافقة)', get: a => a._pr ? (a._pr.future + a._pr.outside) : 0, num: true, diag: true, dir: 'desc' },
    };
    const norm = s => String(s ?? '').toLowerCase().replace(/[\u064B-\u065F\u0670\u0640]/g, '').replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').trim();
    const $ = id => document.getElementById(id);
    const nz = v => (v === '' || v === null || v === undefined);

    const addDaysISO = (iso, n) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
    // v13 — the cut-off is INCLUSIVE: «حتى تاريخ X» = approvals whose expiry_date <= X (before: < X, so an approval expiring ON the cut-off day fell between two claims).
    // Default cut-off = the period end, but never later than yesterday (an approval expiring today is still valid today).
    function defaultAsOf(dateTo) {
        const today = U ? U.localISODate() : new Date().toISOString().slice(0, 10), yest = addDaysISO(today, -1);
        return (dateTo && dateTo < yest) ? dateTo : yest;
    }
    // the real upper bound of the claim = the earlier of «إلى تاريخ» and «تاريخ الاحتساب» (both inclusive)
    function claimUpper() {
        if (V.svc.on) return V.asOf || $('claimAsOf')?.value || '';
        const to = $('claimDateTo')?.value || '', as = V.asOf || $('claimAsOf')?.value || '';
        return (to && as) ? (to < as ? to : as) : (to || as);
    }
    // recompute expired/active for every found approval against the as-of date
    function applyAsOf(list, asOf) {
        (list || currentApprovals).forEach(a => {
            a.isExpired = !!a.expiry_raw && a.expiry_raw <= (asOf || V.asOf);
            a.status = a.isExpired ? 'منتهي' : 'نشط';
            a.status_class = a.isExpired ? 'text-red-600' : 'text-green-600';
        });
    }
    function sortApprovals(list, key, dir) {
        const s = SORTS[key] || SORTS.expiry_date, mul = dir === 'desc' ? -1 : 1;
        return [...list].sort((a, b) => {
            const x = s.get(a), y = s.get(b), ex = nz(x), ey = nz(y);
            if (ex !== ey) return ex ? 1 : -1;                                   // empty values last, whatever the direction
            const c = s.num ? (x - y) : String(x).localeCompare(String(y), 'ar', { numeric: true });
            return c ? c * mul : (a.id - b.id);
        });
    }
    const missingFields = a => [!a.insurance_number && 'الرقم التأميني', !a.usufruct_law && 'قانون الانتفاع', DX_READY && !cleanName(a.diagnosis) && 'التشخيص'].filter(Boolean);
    const incomplete = a => missingFields(a).length > 0;
    // v17 — what is still wrong with an approval BEFORE its claim is printed (the same checks the medical-report warning uses, but per line so they can be fixed)
    //   future  = purchase lines dated after today · outside = STAY LINES whose period (stay_from → stay_to) leaves the approval's own frame [issue_date … expiry_date] (or ends before it starts).
    //   v22: dated bills outside a stay are NOT a problem — an approval may hold an inpatient stay and, around it, ordinary outpatient visits.
    function dateIssues(a) {
        if (a._di) return a._di;
        const today = U.localISODate ? U.localISODate() : new Date().toISOString().slice(0, 10);
        const iss = String(a.issue_raw || '').slice(0, 10), exp = String(a.expiry_raw || '').slice(0, 10);
        const future = [], outside = []; let sMin = '', sMax = '', icuNoDates = false;
        for (const t of Object.values(a.purchases_by_type || {})) for (const it of t.items) {
            const nm = String(it.item_name || ''), d = /^\d{4}-\d{2}-\d{2}/.test(it.service_date || '') ? it.service_date.slice(0, 10) : '';
            if (d && d > today) future.push({ t: t.type_name, it, d });
            if (it.stay_from && it.stay_to && !it.fee) {
                const f = it.stay_from.slice(0, 10), e2 = it.stay_to.slice(0, 10);
                if (stayKind(nm)) { if (!sMin || f < sMin) sMin = f; if (!sMax || e2 > sMax) sMax = e2; }
                const why = [];
                if (iss && f < iss) why.push('بداية الإقامة قبل بداية الموافقة');
                if (exp && e2 > exp) why.push('نهاية الإقامة بعد انتهاء الموافقة');
                if (e2 < f) why.push('نهاية الإقامة قبل بدايتها');
                if (why.length) outside.push({ t: t.type_name, it, d: f, stay: true, f, e: e2, why });
            }
            if (stayKind(nm) === 'icu' && !(it.stay_from && it.stay_to)) icuNoDates = true;
        }
        return (a._di = { future, outside, sMin, sMax, icuNoDates, iss, exp });
    }
    function probs(a) {
        const d = dateIssues(a);
        const p = { noDx: !cleanName(a.diagnosis), noIns: !a.insurance_number, noLaw: !a.usufruct_law, badNid: !parseNationalId(a.patient_national_id).valid,
                    future: d.future.length, outside: d.outside.length, icuNoDates: d.icuNoDates };
        p.count = (p.noDx ? 1 : 0) + (p.noIns ? 1 : 0) + (p.noLaw ? 1 : 0) + (p.badNid ? 1 : 0) + (p.future ? 1 : 0) + (p.outside ? 1 : 0) + (p.icuNoDates ? 1 : 0);
        return p;
    }
    const refreshProbs = list => (list || currentApprovals).forEach(a => { a._pr = probs(a); });
    const DATA_FILTERS = {
        missing: incomplete, complete: a => !incomplete(a),
        anyissue: a => a._pr && a._pr.count > 0, nodx: a => a._pr && a._pr.noDx, noins: a => !a.insurance_number, nolaw: a => !a.usufruct_law,
        nonid: a => a._pr && a._pr.badNid, future: a => a._pr && a._pr.future > 0, outside: a => a._pr && a._pr.outside > 0, icunodates: a => a._pr && a._pr.icuNoDates
    };
    function eligible(a) { return V.includeActive || a.isExpired; }
    function visibleApprovals() {
        let rows = currentApprovals.filter(eligible);
        const words = norm(V.q).split(/\s+/).filter(Boolean);
        if (words.length) rows = rows.filter(a => { const hay = norm([a.patient_name, a.patient_national_id, a.approval_number, a.insurance_number, a.usufruct_law].join(' ')); return words.every(w => hay.includes(w)); });
        if (V.law) rows = rows.filter(a => (a.usufruct_law || '') === V.law);
        if (DATA_FILTERS[V.data]) rows = rows.filter(DATA_FILTERS[V.data]);
        return sortApprovals(rows, V.sort, V.dir);
    }
    // approvals to print: exactly the ticked ones, in the order the user sees
    // (a review sort such as «بدون تشخيص أولًا» is for finding problems — it never changes the printed order)
    function orderedSelected() { const rev = SORTS[V.sort]?.diag; return sortApprovals(currentApprovals.filter(a => selectedApprovalIds.has(a.id) && eligible(a)), rev ? 'expiry_date' : V.sort, rev ? 'asc' : V.dir); }

    // ═══ service-period selection: an approval enters the claim only when EVERY unclaimed line was dispensed inside [from … to] (both inclusive) ═══
    // A stay line counts with its whole period (stay_from → stay_to); a line with no date can never be proven inside, so it keeps the approval out.
    const isoDay = v => /^\d{4}-\d{2}-\d{2}/.test(String(v || '')) ? String(v).slice(0, 10) : '';
    function periodCheck(purchases, from, to) {
        const r = { inLines: 0, outLines: 0, noDate: 0, before: 0, after: 0, inValue: 0, outValue: 0, first: '', last: '' };
        for (const p of purchases) {
            const days = [p.service_date, p.stay_from, p.stay_to].map(isoDay).filter(Boolean).sort();
            const value = U.round2(U.num(p.quantity) * U.num(p.unit_price));
            const lo = days[0], hi = days[days.length - 1];
            if (lo && (!r.first || lo < r.first)) r.first = lo;
            if (hi && (!r.last || hi > r.last)) r.last = hi;
            if (lo && lo >= from && hi <= to) { r.inLines++; r.inValue = U.round2(r.inValue + value); continue; }
            r.outLines++; r.outValue = U.round2(r.outValue + value);
            if (!lo) r.noDate++; else { if (lo < from) r.before++; if (hi > to) r.after++; }
        }
        r.ok = r.outLines === 0 && r.inLines > 0;
        return r;
    }
    const LEFT_REASONS = {
        partial: 'جزء من الصرف داخل الفترة وجزء خارجها',
        before:  'كل الصرف قبل الفترة',
        after:   'كل الصرف بعد الفترة',
        outside: 'كل الصرف خارج الفترة (قبلها وبعدها)',
        nodate:  'صرف بدون تاريخ',
        active:  'داخل الفترة لكن الموافقة لم تنتهِ'
    };
    function leftReason(a) {
        const c = a.period;
        if (c.ok) return 'active';
        if (c.inLines) return 'partial';
        if (c.noDate) return 'nodate';
        return (c.before && c.after) ? 'outside' : c.before ? 'before' : 'after';
    }
    // everything found but NOT listed: outside the period + (inside the period but still active and not included)
    const leftovers = () => V.svc.on ? V.svcOut.concat(currentApprovals.filter(a => !eligible(a))) : [];
    function renderLeftovers() {
        const box = $('claimLeftovers'); if (!box) return;
        const list = leftovers().sort((x, y) => y.net_total - x.net_total);
        if (!V.svc.on) { box.innerHTML = ''; return; }
        const sum = (l, f) => U.round2(l.reduce((s, a) => s + f(a), 0));
        const head = `<h3 class="text-lg font-extrabold mb-1">الموافقات المتبقية خارج فترة الخدمة <span dir="ltr">${esc(V.svc.from)} → ${esc(V.svc.to)}</span></h3>`;
        if (!list.length) { box.innerHTML = head + '<div class="text-green-700 font-bold">✓ لا توجد موافقات متبقية</div>'; return; }
        const td = (v, cls) => `<td class="p-2 border ${cls || 'text-center'}">${v}</td>`;
        const th = v => `<th class="p-2 border text-right">${v}</th>`;
        const groups = Object.keys(LEFT_REASONS).map(k => [k, list.filter(a => leftReason(a) === k)]).filter(g => g[1].length);
        const sumRow = (label, l, cls) => `<tr class="${cls || ''}">${td(label, 'text-right')}${td(l.length)}${td(fmt(sum(l, a => a.period.inValue)))}${td(fmt(sum(l, a => a.period.outValue)))}${td(fmt(sum(l, a => a.total_value)))}${td(fmt(sum(l, a => a.net_total)))}</tr>`;
        box.innerHTML = head + `
            <p class="text-sm text-gray-600 mb-3">العدد <b>${list.length}</b> — الإجمالي قبل الخصم <b>${fmt(sum(list, a => a.total_value))}</b> ج.م — الصافي <b>${fmt(sum(list, a => a.net_total))}</b> ج.م</p>
            <table class="w-full text-sm border mb-3"><thead class="bg-gray-100"><tr>${['السبب', 'العدد', 'قيمة صرف داخل الفترة', 'قيمة صرف خارج الفترة', 'الإجمالي', 'الصافي'].map(th).join('')}</tr></thead>
                <tbody>${groups.map(([k, l]) => sumRow(LEFT_REASONS[k], l)).join('')}${sumRow('الإجمالي', list, 'font-extrabold bg-gray-50')}</tbody></table>
            <button type="button" data-hi-left-csv class="px-4 py-2 rounded-lg bg-emerald-600 text-white font-bold mb-3">⬇ تنزيل قائمة المتبقي (Excel / CSV)</button>
            <details><summary class="cursor-pointer font-bold">عرض الموافقات المتبقية (${list.length})</summary>
            <div class="overflow-auto mt-2" style="max-height:480px"><table class="w-full text-sm border"><thead class="bg-gray-100"><tr>${['المريض', 'رقم الموافقة', 'انتهاء الموافقة', 'أول صرف', 'آخر صرف', 'بنود داخل / خارج', 'قيمة داخل', 'قيمة خارج', 'الإجمالي', 'الصافي', 'السبب'].map(th).join('')}</tr></thead>
                <tbody>${list.map(a => `<tr>${td(`<b>${esc(a.patient_name)}</b><div class="text-xs text-gray-500" dir="ltr">${esc(a.patient_national_id)}</div>`, 'text-right')}${td(esc(a.approval_number))}${td(esc(a.expiry_date))}${td(esc(a.period.first || '—'))}${td(esc(a.period.last || '—'))}${td(`${a.period.inLines} / ${a.period.outLines}`)}${td(fmt(a.period.inValue))}${td(fmt(a.period.outValue))}${td(fmt(a.total_value))}${td(fmt(a.net_total))}${td(LEFT_REASONS[leftReason(a)], 'text-right text-xs')}</tr>`).join('')}</tbody></table></div></details>`;
    }
    function downloadLeftoversCsv() {
        const q = v => { let s = String(v ?? ''); if (/^[=+\-@]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };
        const id = v => q(v && v !== '-' ? '\t' + v : '');       // keeps Excel from turning long ids into 2.9E+13
        const rows = [['المريض', 'الرقم القومي', 'رقم الموافقة', 'تاريخ الإصدار', 'تاريخ الانتهاء', 'أول صرف', 'آخر صرف', 'بنود داخل الفترة', 'بنود خارج الفترة', 'قيمة داخل الفترة', 'قيمة خارج الفترة', 'الإجمالي', 'الصافي', 'السبب'].map(q)]
            .concat(leftovers().map(a => [q(a.patient_name), id(a.patient_national_id), id(a.approval_number), q(a.issue_date), q(a.expiry_date), q(a.period.first), q(a.period.last), a.period.inLines, a.period.outLines, a.period.inValue, a.period.outValue, a.total_value, a.net_total, q(LEFT_REASONS[leftReason(a)])]));
        downloadBytes('\ufeff' + rows.map(r => r.join(',')).join('\r\n'), `leftover_approvals_${V.svc.from}_${V.svc.to}.csv`, 'text/csv;charset=utf-8');
    }
    // the screen's results are stale as soon as the selection rule changes
    function resetClaimResults() {
        currentApprovals = []; selectedApprovalIds = new Set(); V.svcOut = [];
        V.svc = { on: false, from: '', to: '' };
        renderClaimsView();
        const res = $('approvalsForClaimResults'); if (res) res.innerHTML = '<div class="text-center text-gray-400 py-8">اختر الفترة الزمنية ثم اضغط بحث</div>';
    }

    function createClaimsSection() {
        const mainContainer = document.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen');
        if (!mainContainer) { console.error('Main container not found'); return false; }
        if (document.getElementById('claimsSection')) return true;

        const claimsSection = document.createElement('div');
        claimsSection.id = 'claimsSection';
        claimsSection.className = 'section hidden';
        claimsSection.innerHTML = `
            <div dir="rtl" class="flex gap-2 mb-4" id="claimsTabBar">
                <button type="button" data-claims-tab="create" class="px-5 py-2.5 rounded-xl font-bold bg-indigo-600 text-white">📄 إنشاء المطالبة</button>
                <button type="button" data-claims-tab="print" class="px-5 py-2.5 rounded-xl font-bold bg-white border text-gray-700">🖨 مركز الطباعة</button>
            </div>
            <div id="claimsTabCreate">
            <details class="bg-white rounded-2xl shadow p-6 mb-6" dir="rtl">
                <summary class="cursor-pointer font-bold">طباعة مستندات مريض بدون مطالبة</summary>
                <p class="text-xs text-gray-600 my-2">للصرف غير المُطالَب به فقط. لا تُنشأ مطالبة ولا يتغير أي شيء في قاعدة البيانات.</p>
                <div class="flex gap-2"><input id="rptOnlyQ" type="text" class="flex-1 p-2.5 border rounded-xl" placeholder="اسم المريض أو الرقم القومي" autocomplete="off" onkeydown="if(event.key==='Enter')reportOnlySearch()">
                    <button type="button" onclick="reportOnlySearch()" class="bg-indigo-600 text-white px-6 rounded-xl font-bold">بحث</button></div>
                <div id="rptOnlyResults" class="mt-3"></div>
            </details>
            <div class="bg-white rounded-2xl shadow p-6 mb-6" dir="rtl">
                <div class="flex flex-wrap items-center justify-between gap-2 mb-5">
                    <div>
                        <h2 class="text-2xl font-extrabold">المطالبات المالية — التأمين الصحي</h2>
                        <p class="text-sm text-gray-500 mt-1">المطالبة تُبنى على <b>الموافقات المنتهية</b> في تاريخ الاحتساب: تُطالَب <b>كل</b> مشتريات الموافقة (بغض النظر عن تاريخ الصرف). ما يتبقى غير مُطالَب به هو صرف موافقات لم تنتهِ بعد. الموافقات السارية استثناء يُفعَّل يدويًا.</p>
                    </div>
                </div>
                <div class="grid md:grid-cols-5 gap-4 mb-4">
                    <div><label class="block text-xs font-bold text-gray-600 mb-1">من تاريخ انتهاء الموافقة (شامل — اختياري)</label><input type="date" id="claimDateFrom" class="w-full p-2.5 border rounded-xl"></div>
                    <div><label class="block text-xs font-bold text-gray-600 mb-1">إلى تاريخ انتهاء الموافقة (شامل — نهاية الفترة)</label><input type="date" id="claimDateTo" class="w-full p-2.5 border rounded-xl"></div>
                    <div><label class="block text-xs font-bold text-gray-600 mb-1">تاريخ الاحتساب — تُطالَب الموافقات المنتهية حتى هذا التاريخ (شاملًا)</label><input type="date" id="claimAsOf" class="w-full p-2.5 border rounded-xl"></div>
                    <div><label class="block text-xs font-bold text-gray-600 mb-1">نوع المطالبة</label>
                        <select id="claimType" class="w-full p-2.5 border rounded-xl">
                            <option value="both">كلا الفاتورتين (Detailed + Final)</option>
                            <option value="detailed">تفصيلية فقط (Detailed Invoice)</option>
                            <option value="final">نهائية فقط (Final Invoice)</option>
                            <option value="report">التقارير الطبية فقط</option>
                            <option value="none">بدون فواتير (من مركز الطباعة)</option>
                        </select></div>
                    <div class="flex items-end"><button onclick="searchApprovalsForClaim()" class="bg-indigo-600 text-white px-6 py-2.5 rounded-xl w-full hover:bg-indigo-700 font-bold"><i class="ri-search-line"></i> بحث</button></div>
                </div>
                <div class="p-3 rounded-xl border-2 border-emerald-300 bg-emerald-50 mb-2">
                    <label class="flex items-start gap-2 cursor-pointer"><input type="checkbox" id="claimSvcOn" class="mt-1">
                        <span class="text-sm"><b>الاختيار حسب فترة تقديم الخدمة (تاريخ الصرف)</b> — تُدرج الموافقة فقط إذا كان <b>كل</b> صرفها غير المُطالَب به داخل الفترة. بند واحد خارجها يستبعد الموافقة كلها، وتظهر في جدول «المتبقي». عند التفعيل لا تُستخدم خانتا انتهاء الموافقة.</span></label>
                    <div class="grid md:grid-cols-2 gap-4 mt-2">
                        <div><label class="block text-xs font-bold text-gray-600 mb-1">فترة الخدمة من (شامل)</label><input type="date" id="claimSvcFrom" class="w-full p-2.5 border rounded-xl" disabled></div>
                        <div><label class="block text-xs font-bold text-gray-600 mb-1">فترة الخدمة إلى (شامل)</label><input type="date" id="claimSvcTo" class="w-full p-2.5 border rounded-xl" disabled></div>
                    </div>
                </div>
                <div class="p-3 rounded-xl border border-indigo-200 bg-indigo-50 text-sm mb-2">المطالبة الحقيقية تُطبع <b>مرة واحدة كل شهر</b> وتُسمّى باسم شهر الطباعة: المطالبة القادمة ستحمل الاسم <b id="claimMonthLabel" dir="ltr">${monthClaimLabel()}</b>.
                    استخدم زر «معاينة» لتجربة الطباعة دون تسجيل مطالبة.</div>
                <div class="flex flex-wrap items-center gap-3 p-3 rounded-xl border border-gray-200 mb-2">
                    <label class="text-sm font-bold" for="claimName">اسم المطالبة (اختياري)</label>
                    <input id="claimName" type="text" dir="ltr" maxlength="60" placeholder="اتركه فارغًا لاسم الشهر الحالي، أو اكتب أي اسم (مثال: SEP-2026)" class="p-2 border rounded-lg w-80" autocomplete="off">
                    <span class="text-xs text-gray-500">يُستخدم الاسم في المعاينة والطباعة والتسجيل. الاسم المكرر لمطالبة موجودة يُرفض.</span>
                </div>
                <div class="p-3 rounded-xl border border-sky-200 bg-sky-50 text-xs text-gray-700 mb-2"><b>مطالبتان متتاليتان؟</b> حدّد لكل مطالبة نطاق <b>انتهاء الموافقات</b> بدقة، مثلًا: الأولى «من» (فارغ) «إلى» 30-09-2026، والثانية «من» 01-10-2026 «إلى» تاريخ القطع. التواريخ شاملة والنطاقان لا يتداخلان.
                    المعاينة <b>لا تسجّل شيئًا</b>: مشتريات المطالبة الأولى تبقى «غير مُطالَب بها» حتى تنشئها فعليًا، لذلك ضبط «من» في الثانية هو ما يمنع دخول موافقات الأولى فيها.</div>
                <label class="flex items-center gap-2 p-3 rounded-xl border border-gray-200 cursor-pointer mb-2">
                    <input type="checkbox" id="claimAttachReport" checked>
                    <span class="text-sm"><b>إرفاق التقرير الطبي</b> لكل موافقة بعد مستنداتها (يُبنى تلقائيًا من بيانات الصرف)</span>
                </label>
                <label class="flex items-center gap-2 p-3 rounded-xl border border-gray-200 cursor-pointer mb-2">
                    <input type="checkbox" id="claimSign" checked>
                    <span class="text-sm"><b>توقيع وختم المطالبة</b> — الفواتير والأغطية (توقيع 1/2/3 + الختم) والتقارير الطبية (توقيع 4 + الختم) بحبر أزرق</span>
                </label>
                <div class="p-3 rounded-xl border border-teal-300 bg-teal-50 mb-2 space-y-2">
                    <label class="flex items-start gap-2 cursor-pointer">
                        <input type="checkbox" id="claimCoversExcel" class="mt-1">
                        <span class="text-sm"><b>تصدير الأغطية أيضًا كملف Excel</b> — ملف .xlsx (ورقة ملخص + ورقة بكل الأغطية + بدون ورقة لكل غطاء) يُنزَّل بجانب الطباعة / PDF. ينطبق على المعاينة وإنشاء المطالبة. وفي «أجزاء الطباعة» يوجد زر Excel دائمًا.</span>
                    </label>
                    <label class="flex items-start gap-2 cursor-pointer">
                        <input type="checkbox" id="claimCoversOnly" class="mt-1">
                        <span class="text-sm"><b>طباعة الأغطية فقط</b> — تُطبع أغطية المطالبة (قانون الانتفاع + الفرع) بدون الفواتير ولا التقارير الطبية. تنطبق على المعاينة وإنشاء المطالبة وإعادة الطباعة.</span>
                    </label>
                    <label class="flex items-start gap-2 cursor-pointer">
                        <input type="checkbox" id="claimMainCover" class="mt-1">
                        <span class="text-sm"><b>إضافة غطاء رئيسي للمطالبة</b> — صفحة أولى بالشعار واسم المطالبة (المُدخَل عند الطباعة) وإجمالي القيمة قبل وبعد الخصم وتاريخ الطباعة وختم المؤسسة.</span>
                    </label>
                </div>
                <label class="flex items-start gap-2 p-3 rounded-xl border border-amber-300 bg-amber-50 cursor-pointer mb-2">
                    <input type="checkbox" id="claimIncludeActive" class="mt-1">
                    <span class="text-sm"><b>إدراج الموافقات السارية (استثناء)</b> — مشتريات موافقات لم تنتهِ بعد في تاريخ الاحتساب. لا تُفعّله إلا لمطالبة استثنائية.</span>
                </label>
                <div id="claimHiddenNote"></div>
                <div class="flex flex-wrap items-center gap-3 p-3 rounded-xl border border-gray-200 mb-2">
                    <label class="text-sm font-bold" for="claimBatchSize">حجم دفعة الطباعة (موافقات لكل جزء)</label>
                    <select id="claimBatchSize" class="p-2 border rounded-lg"><option>20</option><option>30</option><option selected>40</option><option>50</option><option>75</option><option>100</option></select>
                    <span class="text-xs text-gray-500">المطالبة الأكبر من الدفعة لا تُفتح كمستند واحد: تظهر نافذة «أجزاء الطباعة» (طباعة/حفظ PDF لكل جزء، أو حفظ كل الأجزاء ودمجها في PDF واحد). الأجزاء الأصغر أخف وأسرع.</span>
                </div>
                <div class="p-3 rounded-xl border border-gray-200 text-sm text-gray-700">🖨 <b>إعادة طباعة مطالبة سابقة</b> وخيارات الطباعة الموسّعة أصبحت في تبويب <b>«مركز الطباعة»</b> أعلاه.</div>
                <div class="flex flex-wrap items-center gap-3 p-3 rounded-xl border border-amber-300 bg-amber-50 mt-2">
                    <span class="text-sm font-bold">🧾 الكشف الطبي (40) + الإشراف الطبي (75 للوريدي = 115) للصرف المسجَّل سابقًا</span>
                    <button type="button" onclick="backfillVisitFees()" class="bg-amber-600 text-white px-4 py-2 rounded-lg hover:bg-amber-700 font-bold">احتساب ومراجعة قبل التطبيق</button>
                    <span class="text-xs text-gray-600">يفحص كل الصرف غير المُطالَب به، ويعرض النتيجة والأدوية غير المصنفة (فموي/حقن) قبل أن يكتب أي شيء.</span>
                    <label class="flex items-center gap-2 text-xs w-full"><input type="checkbox" id="claimFeeNonMed"> <span>احتساب «كشف طبي 40» أيضًا لأيام العيادة الخارجية <b>بدون أدوية</b> (تحاليل / أشعة / مستلزمات فقط). الافتراضي: الكشف / الإشراف لأيام الصرف الدوائي فقط. يُقرأ عند «بحث» وعند «احتساب ومراجعة».</span></label>
                </div>
                <div class="flex flex-wrap items-center gap-3 p-3 rounded-xl border border-teal-300 bg-teal-50 mt-2">
                    <span class="text-sm font-bold">🧪 مستلزمات الجلسات الوريدية (≈60) وأيام الإقامة (≈110) للصرف المسجَّل سابقًا</span>
                    <button type="button" onclick="backfillConsumables()" class="bg-teal-600 text-white px-4 py-2 rounded-lg hover:bg-teal-700 font-bold">معاينة المستلزمات قبل التطبيق</button>
                    <span class="text-xs text-gray-600">يعرض الأصناف بالضبط وعدد المرضى والموافقات قبل أي كتابة، ويستبعد الموافقات المُطالَب بها والقابلة للمطالبة.</span>
                </div>
            </div>

            <div id="claimResultsWrap" class="bg-white rounded-2xl shadow p-6" dir="rtl">
                <div id="claimToolbar" class="hidden mb-4">
                    <div class="grid md:grid-cols-5 gap-3">
                        <input id="claimFilterQ" type="text" placeholder="تصفية: مريض / رقم قومي / رقم موافقة / رقم تأميني" class="p-2.5 border rounded-xl md:col-span-2" autocomplete="off">
                        <select id="claimFilterLaw" class="p-2.5 border rounded-xl"><option value="">كل القوانين</option></select>
                        <select id="claimFilterData" class="p-2.5 border rounded-xl"><option value="all">كل البيانات</option><option value="anyissue">⚠ أي ملاحظة (للمراجعة)</option><option value="nodx">بدون تشخيص</option><option value="noins">بدون رقم تأميني</option><option value="nolaw">بدون قانون انتفاع</option><option value="missing">بيانات التأمين ناقصة (رقم أو قانون)</option><option value="nonid">رقم قومي غير صالح</option><option value="future">صرف بتاريخ مستقبلي</option><option value="outside">إقامة خارج فترة الموافقة</option><option value="icunodates">إقامة رعاية مركزة بدون فترة</option><option value="complete">بيانات التأمين مكتملة</option></select>
                        <div class="flex gap-2"><select id="claimSort" class="p-2.5 border rounded-xl flex-1">${Object.entries(SORTS).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join('')}</select>
                            <button type="button" id="claimDir" class="px-3 border rounded-xl bg-gray-50 hover:bg-gray-100" title="عكس الاتجاه">↑</button></div>
                    </div>
                </div>
                <div id="claimSummary" class="mb-4"></div>
                <div id="claimActionsPanel" class="hidden mb-4 flex flex-wrap items-center gap-3">
                    <button onclick="selectAllApprovals()" class="bg-gray-600 text-white px-4 py-2 rounded-lg hover:bg-gray-700"><i class="ri-checkbox-line"></i> تحديد المعروض</button>
                    <button onclick="deselectAllApprovals()" class="bg-gray-500 text-white px-4 py-2 rounded-lg hover:bg-gray-600"><i class="ri-checkbox-blank-line"></i> إلغاء التحديد</button>
                    <label class="flex items-center gap-1 text-sm"><input type="checkbox" id="claimPvVisit" checked> فواتير الأقسام (للمعاينة)</label>
                    <label class="flex items-center gap-1 text-sm"><input type="checkbox" id="claimPvStay" checked> فواتير الإقامة (للمعاينة)</label>
                    <button onclick="previewClaim()" class="bg-amber-500 text-white px-5 py-2 rounded-lg hover:bg-amber-600 font-bold" title="طباعة تجريبية — لا تُسجَّل مطالبة ولا تتغير حالة أي صرف"><i class="ri-eye-line"></i> معاينة (بدون تسجيل)</button>
                    <button onclick="generateClaim()" class="bg-emerald-600 text-white px-6 py-2 rounded-lg hover:bg-emerald-700 font-bold"><i class="ri-printer-line"></i> إنشاء المطالبة وطباعتها</button>
                    <span id="claimSelInfo" class="text-sm text-gray-600"></span>
                </div>
                <div id="approvalsForClaimResults" class="overflow-x-auto">
                    <div class="text-center text-gray-400 py-8">اختر الفترة الزمنية ثم اضغط بحث</div>
                </div>
                <div id="claimLeftovers" class="mt-6"></div>
            </div>
            </div>
            <div id="claimsTabPrint" class="hidden" dir="rtl">
                <div class="bg-white rounded-2xl shadow p-6 mb-6">
                    <h2 class="text-2xl font-extrabold mb-1">🖨 مركز الطباعة</h2>
                    <p class="text-sm text-gray-500 mb-4">اختر المطالبة (الحالية أو سابقة) ثم حدّد ما يُطبع. إعادة طباعة مطالبة سابقة تتم من نسختها الأصلية المحفوظة (✔) كما طُبعت أول مرة.</p>
                    <div class="grid md:grid-cols-2 gap-4">
                        <div class="p-3 border rounded-xl space-y-2">
                            <div class="font-bold text-sm">١) المطالبة</div>
                            <label class="flex items-center gap-2 text-sm"><input type="radio" name="pctSrc" value="prev" checked> مطالبة سابقة</label>
                            <label class="flex items-center gap-2 text-sm"><input type="radio" name="pctSrc" value="cur"> المطالبة الحالية (الموافقات المحددة في تبويب الإنشاء) — <span id="pctCurInfo" class="text-gray-600"></span></label>
                        </div>
                        <div class="p-3 border rounded-xl space-y-2">
                            <div class="font-bold text-sm">٢) ما يُطبع</div>
                            <div><label class="text-xs font-bold" for="pctInv">فواتير المطالبة</label>
                                <select id="pctInv" class="w-full p-2 border rounded-lg"><option value="both">كلا الفاتورتين (Detailed + Final)</option><option value="detailed">تفصيلية فقط</option><option value="final">نهائية فقط</option><option value="none">بدون فواتير</option></select></div>
                            <label class="flex items-center gap-2 text-sm"><input type="checkbox" id="pctReport" checked> التقارير الطبية</label>
                            <label class="flex items-center gap-2 text-sm"><input type="checkbox" id="pctVisit"> فواتير الخدمات (كل الفئات) — فاتورة لكل فئة ولكل تاريخ صرف: أدوية · تحاليل · أشعة وأشعة تداخلية · باثولوجي · بنك الدم · مستلزمات · عمليات… (بدون رسوم الكشف)</label>
                            <label class="flex items-center gap-2 text-sm"><input type="checkbox" id="pctStay"> الفواتير النهائية للإقامة الداخلية / العناية المركزة / غرفة العمليات</label>
                            <label class="flex items-center gap-2 text-sm"><input type="checkbox" id="pctCovers" checked> خطابات الأغطية (قانون الانتفاع + الفرع)</label>
                            <label class="flex items-center gap-2 text-sm"><input type="checkbox" id="pctMain"> الغطاء الرئيسي للمطالبة (صفحة الإجماليات + تفصيل الأغطية)</label>
                            <label class="flex items-center gap-2 text-sm"><input type="checkbox" id="pctSign" checked> توقيع وختم المطالبة</label>
                            <label class="flex items-center gap-2 text-sm p-2 rounded-lg bg-sky-50 border border-sky-300"><input type="checkbox" id="pctHio"> <b>إرفاق تلقائي لموقع الهيئة</b> — ملف PDF ملوّن لكل موافقة بما تم اختياره هنا (بدون الأغطية)</label>
                            <label class="flex items-center gap-2 text-sm"><input type="checkbox" id="pctExcel"> ملف Excel للأغطية (الملخص + تفصيل الأغطية + كل الأغطية)</label>
                            <label class="flex items-center gap-2 text-sm p-2 rounded-lg bg-fuchsia-50 border border-fuchsia-300"><input type="checkbox" id="pctCoversOnly"> <b>الأغطية فقط</b> — بدون فواتير ولا تقارير (يتجاهل بقية الاختيارات أعلاه ما عدا الغطاء الرئيسي والتوقيع)</label>
                            <label class="flex items-center gap-2 text-sm"><input type="checkbox" id="pctBig" checked> تكبير الخطوط في كل المحتوى (نحو +3 نقاط: 10 → 13 · 12 → 14)</label>
                        </div>
                    </div>
                    <div id="pctPrevBox" class="mt-4">
                        <div class="flex flex-wrap items-center gap-2 mb-2">
                            <input id="pctFilter" type="text" placeholder="بحث باسم المطالبة أو رقمها (Index)" class="p-2 border rounded-lg w-72" autocomplete="off">
                            <button type="button" id="pctReload" class="px-3 py-2 rounded-lg border text-sm">↻ تحديث القائمة</button>
                            <span id="pctPrevMsg" class="text-xs text-gray-600"></span>
                        </div>
                        <div id="pctList" class="border rounded-xl overflow-auto" style="max-height:360px"></div>
                    </div>
                    <div class="flex flex-wrap items-center gap-3 mt-4">
                        <button type="button" id="pctRunPrev" class="bg-emerald-600 text-white px-6 py-2.5 rounded-xl font-bold hover:bg-emerald-700">🖨 تجهيز الطباعة للمطالبة المختارة</button>
                        <button type="button" id="pctFixSerials" class="bg-white border border-amber-500 text-amber-700 px-5 py-2.5 rounded-xl font-bold hover:bg-amber-50">🛠 تصحيح أرقام الفواتير النهائية وحفظ نسخة مصححة</button>
                        <button type="button" id="pctFixBranches" class="bg-white border border-sky-500 text-sky-700 px-5 py-2.5 rounded-xl font-bold hover:bg-sky-50">🏢 تحديث الفروع في المطالبة المختارة</button>
                        <button type="button" id="pctRunPreview" class="hidden bg-amber-500 text-white px-5 py-2.5 rounded-xl font-bold">👁 معاينة (بدون تسجيل)</button>
                        <button type="button" id="pctRunCur" class="hidden bg-emerald-600 text-white px-6 py-2.5 rounded-xl font-bold">إنشاء المطالبة وطباعتها</button>
                        <button type="button" id="pctRunCoversPdf" class="bg-fuchsia-700 text-white px-5 py-2.5 rounded-xl font-bold hover:bg-fuchsia-800" title="الغطاء الرئيسي + كل الأغطية فقط في ملف PDF واحد (للمطالبة المختارة، أو معاينة بدون تسجيل للمطالبة الحالية)">🗂 الأغطية فقط — ملف PDF واحد</button>
                    </div>
                </div>
            </div>
        `;
        mainContainer.appendChild(claimsSection);
        wireClaimsUi();
        wirePrintTab();
        return true;
    }

    function wireClaimsUi() {
        const today = U ? U.localISODate() : new Date().toISOString().slice(0, 10);
        const m = U && U.monthBounds ? U.monthBounds() : null;
        if ($('claimDateFrom') && m) { $('claimDateTo').value = m.last; }      // v5: «من» is optional (approval expiry), left empty
        V.asOf = defaultAsOf($('claimDateTo')?.value || today); if ($('claimAsOf')) $('claimAsOf').value = V.asOf;
        $('claimDateTo')?.addEventListener('change', () => { if (!V.asOfTouched) { V.asOf = defaultAsOf($('claimDateTo').value); $('claimAsOf').value = V.asOf; } });
        $('claimAsOf')?.addEventListener('change', () => { V.asOfTouched = true; V.asOf = $('claimAsOf').value || defaultAsOf($('claimDateTo').value); if (currentApprovals.length) { applyAsOf(); pruneSelection(); renderClaimsView(); } });
        $('claimIncludeActive')?.addEventListener('change', () => { V.includeActive = $('claimIncludeActive').checked; pruneSelection(); renderClaimsView(); });
        const debounced = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
        $('claimFilterQ')?.addEventListener('input', debounced(() => { V.q = $('claimFilterQ').value; renderClaimsView(); }, 200));
        $('claimFilterLaw')?.addEventListener('change', () => { V.law = $('claimFilterLaw').value; renderClaimsView(); });
        $('claimFilterData')?.addEventListener('change', () => { V.data = $('claimFilterData').value; renderClaimsView(); });
        $('claimSort')?.addEventListener('change', () => { V.sort = $('claimSort').value; if (SORTS[V.sort]?.dir) V.dir = SORTS[V.sort].dir; else if (SORTS[V.sort]?.diag) V.dir = 'asc'; renderClaimsView(); });
        $('claimDir')?.addEventListener('click', () => { V.dir = V.dir === 'asc' ? 'desc' : 'asc'; renderClaimsView(); });
        $('claimSvcOn')?.addEventListener('change', () => {
            const on = $('claimSvcOn').checked;
            ['claimSvcFrom', 'claimSvcTo'].forEach(i => { $(i).disabled = !on; });
            ['claimDateFrom', 'claimDateTo'].forEach(i => { $(i).disabled = on; });
            // a finished approval may end after the service period, so the cut-off defaults to yesterday here
            if (!V.asOfTouched) { V.asOf = defaultAsOf(on ? '' : $('claimDateTo').value); $('claimAsOf').value = V.asOf; }
            resetClaimResults();
        });
        ['claimSvcFrom', 'claimSvcTo'].forEach(i => $(i)?.addEventListener('change', resetClaimResults));
        $('claimLeftovers')?.addEventListener('click', ev => { if (ev.target.closest('[data-hi-left-csv]')) downloadLeftoversCsv(); });
        const res = $('approvalsForClaimResults');
        res?.addEventListener('change', ev => {
            const cb = ev.target.closest && ev.target.closest('.approval-checkbox');
            if (cb) { const id = parseInt(cb.dataset.id, 10); if (cb.checked) selectedApprovalIds.add(id); else selectedApprovalIds.delete(id); updateSelectedCount(); }
            else if (ev.target.id === 'selectAllCheckbox') toggleSelectAll();
        });
        res?.addEventListener('click', ev => {
            const th = ev.target.closest && ev.target.closest('th[data-sort]');
            if (th) { const k = th.dataset.sort; if (V.sort === k) V.dir = V.dir === 'asc' ? 'desc' : 'asc'; else { V.sort = k; V.dir = SORTS[k]?.dir || 'asc'; } renderClaimsView(); return; }
            const fx = ev.target.closest && ev.target.closest('[data-hi-fix-dates]');
            if (fx) { openDateFix(fx.dataset.hiFixDates); return; }
            const dxb = ev.target.closest && ev.target.closest('[data-hi-edit-dx]');
            if (dxb) { editDiagnosis(dxb.dataset.hiEditDx); return; }
            const ed = ev.target.closest && ev.target.closest('[data-hi-edit-patient]');
            if (ed && window.HIPatientInsurance) window.HIPatientInsurance.editForPatient(ed.dataset.hiEditPatient, { onSaved: async () => { await fillLawFromPatient(ed.dataset.hiEditPatient); searchApprovalsForClaim(); } });
        });
        $('claimHiddenNote')?.addEventListener('click', ev => { if (ev.target.closest('[data-show-active]')) { V.includeActive = true; $('claimIncludeActive').checked = true; renderClaimsView(); } });
    }

    // v7 — the medical report prints a REAL diagnosis (approvals.diagnosis), never the approval's treatment text.
    // Typing it once per patient is enough: the same text can be applied to the patient's other approvals that have none.
    async function editDiagnosis(approvalId) {
        const a = currentApprovals.find(x => x.id === Number(approvalId)); if (!a) return;
        const HD = window.HIDiagnosis;
        let dx;
        if (HD) {
            // v8: the shared dialog — suggestion from the diagnosis map + a dropdown of the clinic's diagnoses (or free text)
            const siblingTexts = currentApprovals.filter(x => x.patient_id === a.patient_id).map(x => x.description).filter(Boolean);
            const sug = HD.suggest(siblingTexts.length ? siblingTexts : [a.description], a.patient_national_id, a.usufruct_law);
            const known = HD.knownFor(a.patient_national_id);
            dx = await HD.pick({ title: 'تشخيص المريض (يُطبع في التقرير الطبي)', patientName: a.patient_name, nationalId: a.patient_national_id, approvalNumber: a.approval_number,
                                 sug: known ? { label: known, p: 1, tier: 'high', prec: 1, alts: [] } : sug, current: a.diagnosis || '', evidence: siblingTexts });
            if (dx === null) return;
            if (!(await HD.save(a.patient_id, dx, a.id))) return;          // this approval + every other approval of the patient that has none
            a.diagnosis = dx;
            currentApprovals.forEach(x => { if (x.patient_id === a.patient_id && !x.diagnosis) x.diagnosis = dx; });
            renderClaimsView();
            return;
        }
        // fallback when hi-diagnosis.js is not loaded: the old prompt
        const v = prompt(`التشخيص كما سيُطبع في التقرير الطبي — المريض: ${a.patient_name}`, a.diagnosis || '');
        if (v === null) return;
        dx = v.replace(/\s+/g, ' ').trim();
        const h = { ...(window.getHeaders ? window.getHeaders() : {}), Prefer: 'return=minimal' };
        try {
            await axios.patch(`${SUPABASE_URL}/rest/v1/approvals?id=eq.${encodeURIComponent(a.id)}`, { diagnosis: dx || null }, { headers: h });
            a.diagnosis = dx;
            if (dx && a.patient_id != null) {
                await axios.patch(`${SUPABASE_URL}/rest/v1/approvals?patient_id=eq.${encodeURIComponent(a.patient_id)}&diagnosis=is.null`, { diagnosis: dx }, { headers: h });
                currentApprovals.forEach(x => { if (x.patient_id === a.patient_id && !x.diagnosis) x.diagnosis = dx; });
            }
            renderClaimsView();
        } catch (e) {
            console.error('diagnosis save', e);
            window.showToast(e?.response?.data?.code === '42703' ? 'نفّذ ملف hi_workflow_v6.sql أولاً (عمود التشخيص غير موجود)' : 'تعذر حفظ التشخيص: ' + U.errMsg(e), 'error');
        }
    }

    function pruneSelection() {
        const ok = new Set(currentApprovals.filter(a => eligible(a) && !incomplete(a)).map(a => a.id));
        [...selectedApprovalIds].forEach(id => { if (!ok.has(id)) selectedApprovalIds.delete(id); });
    }

    async function searchApprovalsForClaim() {
        const dateFrom = $('claimDateFrom').value;
        const dateTo = $('claimDateTo').value;
        const resultsEl = $('approvalsForClaimResults');
        const svc = { on: !!$('claimSvcOn')?.checked, from: $('claimSvcFrom')?.value || '', to: $('claimSvcTo')?.value || '' };
        if (svc.on) {
            if (!svc.from || !svc.to) { window.showToast('اختر تاريخي فترة الخدمة (من / إلى)', 'error'); return; }
            if (svc.from > svc.to) { window.showToast('بداية فترة الخدمة بعد نهايتها', 'error'); return; }
        } else {
            if (!dateTo) { window.showToast('الرجاء اختيار تاريخ نهاية الفترة', 'error'); return; }
            if (dateFrom && dateFrom > dateTo) { window.showToast('تاريخ البداية بعد تاريخ النهاية', 'error'); return; }
        }
        V.svc = svc; V.svcOut = [];
        V.asOf = $('claimAsOf').value || defaultAsOf(svc.on ? '' : dateTo);
        V.includeActive = $('claimIncludeActive').checked;

        resultsEl.innerHTML = '<div class="text-center text-gray-400 py-8"><i class="ri-loader-4-line animate-spin text-xl"></i><p class="mt-2">جاري البحث...</p></div>';
        try {
            const headers = window.getHeaders ? window.getHeaders() : {};
            // UNCLAIMED, non-refunded purchases in the service_date range (claim_id IS NULL = never billed twice). Paged: PostgREST caps at 1000.
            await loadDiscountRules(); await loadRouteMap();
            const buildPurchasesUrl = () =>
                `${SUPABASE_URL}/rest/v1/purchases` +
                `?select=id,quantity,unit_price,service_date,approval_id,is_refunded,` +
                `custom_item_name,custom_type_id,custom_type:service_types!custom_type_id(type_name),stay_from,stay_to,notes,` +
                `${sib()},approvals!inner(id)` +
                // v5: purchases are picked by the APPROVAL's dates, never by the dispensing date:
                // every unclaimed purchase of an approval that is expired at the as-of date is taken, whenever it was dispensed
                // service-period mode reads ALL unclaimed lines: whole approvals must be checked, and the leftovers counted
                (svc.on ? '' : (V.includeActive ? `&approvals.issue_date=lte.${encodeURIComponent(dateTo)}` : `&approvals.expiry_date=lte.${encodeURIComponent(claimUpper())}`) +
                    (dateFrom ? `&approvals.expiry_date=gte.${encodeURIComponent(dateFrom)}` : '')) +
                `&is_refunded=not.is.true&claim_id=is.null&order=approval_id.asc,id.asc`;
            const allPurchases = await fetchPurchasesRetry(buildPurchasesUrl, headers);
            if (allPurchases.length === 0) {
                window.showToast(svc.on ? 'لا توجد مشتريات غير مُطالَب بها' : `لا توجد مشتريات غير مُطالَب بها لموافقات تنتهي ${dateFrom ? 'من ' + dateFrom + ' ' : ''}حتى ${claimUpper()}`, 'info');
                currentApprovals = []; selectedApprovalIds = new Set(); renderClaimsView();
                return;
            }
            const purchasesByApproval = {};
            for (const p of allPurchases) (purchasesByApproval[p.approval_id] = purchasesByApproval[p.approval_id] || []).push(p);
            const uniqueApprovalIds = Object.keys(purchasesByApproval);

            // chunked IN() lookups that THROW on failure (a missing approval would silently produce a wrong total)
            const approvalMap = {};
            const apRows = await fetchApprovalRows(uniqueApprovalIds);
            apRows.forEach(a => { approvalMap[a.id] = a; });
            _patientStays = await loadPatientStays(apRows);                  // v16: residence periods of the patient on ANY of his approvals
            const patientIds = [...new Set(Object.values(approvalMap).map(a => a.patient_id).filter(Boolean))];
            const patientMap = {};
            (await U.fetchIn('patients', 'id', patientIds, 'id,name,national_id,insurance_number,usufruct_law')).forEach(p => { patientMap[p.id] = p; });

            const results = [];
            for (const approvalId of uniqueApprovalIds) {
                const approval = approvalMap[approvalId];
                const patient = approval ? patientMap[approval.patient_id] : null;
                const purchases = purchasesByApproval[approvalId];
                // one shared grouping (custom «صنف آخر» lines join the category they were dispensed under, appended after catalogue lines)
                const { totalValue, purchasesByType, feePlan } = groupPurchases(purchases, true, { extraStays: staysOfApproval(approval), includeNonMed: feeNonMed() });
                const totals = applyDiscounts(purchasesByType);
                results.push({
                    id: parseInt(approvalId, 10),
                    approval_number: approval?.approval_number || `#${approvalId}`,
                    issue_date: approval?.issue_date || '-', issue_raw: approval?.issue_date || '',
                    expiry_date: approval?.expiry_date || '-', expiry_raw: approval?.expiry_date || '',
                    patient_id: approval?.patient_id ?? null,
                    patient_name: patient?.name || 'غير معروف',
                    patient_national_id: patient?.national_id || '-',
                    description: approval?.description || '',
                    diagnosis: dxOf(approval?.diagnosis),
                    insurance_number: insOf(patient),
                    usufruct_law: approval?.usufruct_law || patient?.usufruct_law || '',      // v29: the approval's own law first
                    branch: branchOf(approval?.branch),
                    total_value: totalValue,
                    net_total: totals.net,
                    final_serial: null,
                    purchases_by_type: purchasesByType,
                    purchases_count: purchases.length,
                    fee_plan: feePlan, kinds: feePlan ? feePlan.kinds : null,
                    purchase_ids: purchases.map(p => p.id),      // exactly what the user sees = exactly what gets stamped
                    period: svc.on ? periodCheck(purchases.filter(p => !feePlan?.removeIds.includes(p.id)), svc.from, svc.to) : null,
                    isExpired: false, status: '', status_class: ''
                });
            }
            currentApprovals = svc.on ? results.filter(a => a.period.ok) : results;
            V.svcOut = svc.on ? results.filter(a => !a.period.ok) : [];
            if (!BR_READY) window.showToast('⚠ عمود «الفرع» غير موجود — نفّذ sql/01_approvals_branch_schema.sql', 'error');
            selectedApprovalIds = new Set();
            applyAsOf(); applyAsOf(V.svcOut);
            const hidden = results.filter(a => !a.isExpired).length;
            renderClaimsView();
            if (svc.on) { window.showToast(`${currentApprovals.filter(eligible).length} موافقة كل صرفها داخل فترة الخدمة — ${leftovers().length} متبقية`, 'success'); return; }
            window.showToast(`تم العثور على ${results.length} موافقة (${results.length - hidden} منتهية${hidden ? ` · ${hidden} سارية${V.includeActive ? '' : ' مخفية'}` : ''}) — انتهاء الموافقة ${dateFrom ? 'من ' + dateFrom + ' ' : ''}حتى ${V.includeActive ? V.asOf : claimUpper()} شاملًا`, 'success');
        } catch (e) {
            console.error('Search error:', e);
            window.showToast('خطأ في البحث: ' + U.errMsg(e), 'error');
            resultsEl.innerHTML = '<div class="text-center text-red-500 py-8">حدث خطأ في تحميل البيانات</div>';
        }
    }

    function displayApprovalsForClaim() { renderClaimsView(); }       // kept: older callers

    // v16 — what kind of case each approval is (read from its saved lines): outpatient visits / ward / ICU / O.R. …
    function kindBadges(k) {
        if (!k) return '';
        const b = (t, bg, fg) => `<span style="display:inline-block;margin:1px;padding:1px 7px;border-radius:999px;font-size:11px;font-weight:700;background:${bg};color:${fg}">${t}</span>`;
        const out = [];
        if (k.out) out.push(b(`عيادة خارجية ×${k.out}`, '#e0f2fe', '#075985'));
        if (k.ward) out.push(b('إقامة داخلية', '#ede9fe', '#5b21b6'));
        if (k.icu) out.push(b('رعاية مركزة', '#ffe4e6', '#9f1239'));
        if (k.imc) out.push(b('رعاية متوسطة', '#ffedd5', '#9a3412'));
        if (k.nicu) out.push(b('حضانة', '#fce7f3', '#9d174d'));
        if (k.or) out.push(b('عمليات O.R', '#dcfce7', '#166534'));
        return out.join('') || '<span class="text-gray-400 text-xs">—</span>';
    }
    function renderClaimsView() {
        const container = $('approvalsForClaimResults');
        const actionsPanel = $('claimActionsPanel');
        if (!container) return;
        const toolbar = $('claimToolbar'), summary = $('claimSummary'), note = $('claimHiddenNote');
        renderLeftovers();

        // sort / filter controls reflect state
        if ($('claimSort')) $('claimSort').value = V.sort;
        if ($('claimDir')) $('claimDir').textContent = V.dir === 'asc' ? '↑' : '↓';

        if (!currentApprovals.length) {
            container.innerHTML = '<div class="text-center text-gray-400 py-8">لا توجد موافقات مع مشتريات غير مُطالَب بها في هذه الفترة</div>';
            actionsPanel.classList.add('hidden'); toolbar.classList.add('hidden'); summary.innerHTML = ''; note.innerHTML = '';
            return;
        }
        toolbar.classList.remove('hidden');
        refreshProbs();
        // law dropdown from what was found
        const lawSel = $('claimFilterLaw');
        const laws = [...new Set(currentApprovals.map(a => a.usufruct_law).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ar'));
        if (lawSel && lawSel.dataset.sig !== laws.join('|')) { lawSel.innerHTML = '<option value="">كل القوانين</option>' + laws.map(l => `<option value="${esc(l)}">${esc(l)}</option>`).join(''); lawSel.dataset.sig = laws.join('|'); lawSel.value = V.law; }

        const hiddenActive = currentApprovals.filter(a => !a.isExpired).length;
        note.innerHTML = (!V.includeActive && hiddenActive)
            ? `<div class="p-3 rounded-xl bg-blue-50 border border-blue-200 text-sm flex flex-wrap items-center justify-between gap-2"><span>${hiddenActive} موافقة <b>سارية</b> لها مشتريات في هذه الفترة غير معروضة (لم تنتهِ حتى ${esc(V.asOf)}).</span><button type="button" data-show-active="1" class="px-3 py-1 rounded-lg bg-white border border-blue-300 text-blue-700 font-semibold">إدراجها</button></div>`
            : (V.includeActive && hiddenActive ? `<div class="p-3 rounded-xl bg-amber-50 border border-amber-300 text-sm">⚠ القائمة تتضمن ${hiddenActive} موافقة سارية (إدراج استثنائي) — تظهر بلون مميز.</div>` : '');

        const rows = visibleApprovals();
        const gross = rows.reduce((s, a) => s + a.total_value, 0), net = rows.reduce((s, a) => s + a.net_total, 0);
        const exp = rows.filter(a => a.isExpired).length, act = rows.length - exp, miss = rows.filter(incomplete).length;
        const byType = {};
        rows.forEach(a => Object.values(a.purchases_by_type).forEach(t => { const o = byType[t.type_name] = byType[t.type_name] || { gross: 0, net: 0 }; o.gross += t.subtotal; o.net += t.net; }));
        const card = (label, val, cls) => `<div class="rounded-xl border p-3 ${cls || 'bg-gray-50'}"><div class="text-xs text-gray-500">${label}</div><div class="text-lg font-extrabold">${val}</div></div>`;
        summary.innerHTML = `<div class="grid grid-cols-2 md:grid-cols-6 gap-3">
            ${card('الموافقات المعروضة', rows.length)}${card('منتهية', exp, 'bg-red-50')}${card('سارية (استثناء)', act, act ? 'bg-amber-50' : 'bg-gray-50')}
            ${card('بيانات ناقصة', miss, miss ? 'bg-amber-50' : 'bg-gray-50')}${card('الإجمالي قبل الخصم', fmt(gross) + ' ج.م', 'bg-blue-50')}${card('الصافي بعد الخصم', fmt(net) + ' ج.م', 'bg-green-50')}</div>
            <div class="flex flex-wrap gap-2 mt-3">${Object.entries(byType).sort((a, b) => b[1].net - a[1].net).map(([k, v]) => `<span class="px-3 py-1 rounded-full bg-slate-100 text-xs">${esc(k)}: <b>${fmt(v.net)}</b> <span class="text-gray-400">(قبل الخصم ${fmt(v.gross)})</span></span>`).join('')}</div>`;

        actionsPanel.classList.remove('hidden');
        const arrow = k => V.sort === k ? (V.dir === 'asc' ? ' ▲' : ' ▼') : '';
        const th = (k, label) => `<th class="p-3 border text-right cursor-pointer select-none whitespace-nowrap" data-sort="${k}">${label}${arrow(k)}</th>`;
        const selectable = rows.filter(a => !incomplete(a));
        const flt = $('claimFilterData');
        if (flt) { flt.querySelectorAll('option').forEach(o => { const f = DATA_FILTERS[o.value]; if (!f) return; if (!o.dataset.base) o.dataset.base = o.textContent; const n = currentApprovals.filter(eligible).filter(f).length; o.textContent = `${o.dataset.base} (${n})`; }); flt.value = V.data; }
        container.innerHTML = `
            <table class="w-full text-sm border">
                <thead class="bg-gray-100"><tr>
                    <th class="p-3 border w-10"><input type="checkbox" id="selectAllCheckbox" ${selectable.length && selectable.every(a => selectedApprovalIds.has(a.id)) ? 'checked' : ''}></th>
                    ${th('patient_name', 'المريض')}${th('approval_number', 'رقم الموافقة')}${th('issue_date', 'تاريخ الإصدار')}${th('expiry_date', 'تاريخ الانتهاء')}
                    <th class="p-3 border text-right">الحالة</th><th class="p-3 border text-right">نوع الحالة</th>${th('insurance_number', 'الرقم التأميني')}${th('usufruct_law', 'قانون الانتفاع')}<th class="p-3 border text-right">التشخيص (للتقرير الطبي)</th>${th('purchases_count', 'عدد المشتريات')}${th('date_problems', 'ملاحظات التواريخ')}${th('total_value', 'الإجمالي')}${th('net_total', 'بعد الخصم')}
                </tr></thead>
                <tbody>${rows.length ? rows.map(a => {
                    const bad = incomplete(a);
                    return `<tr class="border-b ${a.isExpired ? '' : 'bg-amber-50'} ${bad ? 'opacity-90' : ''}">
                        <td class="p-3 border text-center"><input type="checkbox" class="approval-checkbox" data-id="${a.id}" ${selectedApprovalIds.has(a.id) ? 'checked' : ''} ${bad ? `disabled title="ناقص: ${missingFields(a).join('، ')}"` : ''}></td>
                        <td class="p-3 border"><div class="font-semibold">${esc(a.patient_name)}</div><div class="text-xs text-gray-500" dir="ltr">${esc(a.patient_national_id)}</div></td>
                        <td class="p-3 border font-mono" dir="ltr">${esc(a.approval_number)}</td>
                        <td class="p-3 border">${esc(a.issue_date)}</td>
                        <td class="p-3 border ${a.isExpired ? 'text-red-600 font-bold' : ''}">${esc(a.expiry_date)}</td>
                        <td class="p-3 border"><span class="${a.status_class} font-semibold">${esc(a.status)}</span></td>
                        <td class="p-3 border" style="min-width:120px">${kindBadges(a.kinds)}</td>
                        <td class="p-3 border ${a.insurance_number ? '' : 'text-red-600'}">${esc(a.insurance_number || 'ناقص')}</td>
                        <td class="p-3 border ${a.usufruct_law ? '' : 'text-red-600'}">${esc(a.usufruct_law || 'ناقص')}${(!a.insurance_number || !a.usufruct_law) && a.patient_id != null ? ` <button type="button" data-hi-edit-patient="${esc(a.patient_id)}" class="mr-1 px-2 py-0.5 text-xs border rounded bg-white hover:bg-gray-100">✏️ إدخال</button>` : ''}</td>
                        <td class="p-3 border" style="min-width:170px">${a.diagnosis ? `<span class="text-xs" dir="auto">${esc(a.diagnosis)}</span>` : '<span class="text-amber-700 text-xs font-semibold">⚠ غير مُسجَّل</span>'}${DX_READY ? ` <button type="button" data-hi-edit-dx="${a.id}" class="mr-1 px-2 py-0.5 text-xs border rounded bg-white hover:bg-gray-100">✏️</button>` : ''}</td>
                        <td class="p-3 border text-center">${a.purchases_count}</td>
                        <td class="p-3 border text-xs" style="min-width:150px">${problemBadges(a)}</td>
                        <td class="p-3 border text-center">${fmt(a.total_value)}</td>
                        <td class="p-3 border text-center font-semibold">${fmt(a.net_total)}</td>
                    </tr>`;
                }).join('') : '<tr><td colspan="14" class="p-6 text-center text-gray-400">لا توجد نتائج مطابقة للتصفية</td></tr>'}</tbody>
            </table>`;
        updateSelectedCount();
    }

    function problemBadges(a) {
        const p = a._pr || probs(a), b = (t, bg, fg) => `<span style="display:inline-block;margin:1px;padding:1px 7px;border-radius:999px;font-size:11px;font-weight:700;background:${bg};color:${fg}">${t}</span>`;
        const out = [];
        if (p.future) out.push(b(`تاريخ مستقبلي ×${p.future}`, '#fee2e2', '#991b1b'));
        if (p.outside) out.push(b(`إقامة خارج الموافقة ×${p.outside}`, '#ffedd5', '#9a3412'));
        if (p.icuNoDates) out.push(b('إقامة بدون فترة', '#fef9c3', '#854d0e'));
        if (p.badNid) out.push(b('رقم قومي غير صالح', '#f3e8ff', '#6b21a8'));
        const fix = (p.future || p.outside) ? ` <button type="button" data-hi-fix-dates="${a.id}" class="px-2 py-0.5 text-xs border rounded bg-white hover:bg-gray-100">🔍 مراجعة وتصحيح</button>` : '';
        return (out.join('') || '<span class="text-green-700">✓</span>') + fix;
    }
    // v17 — review the exact purchase lines behind «future date» / «outside the stay period», and correct their dates (purchases.service_date)
    function openDateFix(approvalId) {
        const a = currentApprovals.find(x => x.id === Number(approvalId)); if (!a) return;
        document.getElementById('hiDateFixOv')?.remove();
        const ov = document.createElement('div'); ov.id = 'hiDateFixOv'; ov.dir = 'rtl';
        ov.style.cssText = 'position:fixed;inset:0;z-index:99999;background:rgba(15,23,42,.55);display:flex;align-items:center;justify-content:center;padding:16px';
        let changed = false;
        const today = U.localISODate ? U.localISODate() : new Date().toISOString().slice(0, 10);
        const close = () => { ov.remove(); if (changed) { window.showToast('تم تعديل التواريخ — جارٍ إعادة البحث لإعادة احتساب الكشف/الإشراف', 'info'); searchApprovalsForClaim(); } };
        const draw = () => {
            const d = dateIssues(a), rows = [], seen = new Map();
            d.future.forEach(L => { const r = { L, why: ['تاريخ مستقبلي'] }; rows.push(r); seen.set(L, r); });
            d.outside.forEach(L => rows.push({ L, why: L.why }));
            rows.sort((x, y) => String(x.L.d).localeCompare(String(y.L.d)));
            const stay = `فترة الموافقة: <b dir="ltr">${esc(d.iss || '—')} → ${esc(d.exp || '—')}</b>` + (d.sMin ? ` · فترة الإقامة المسجّلة: <b dir="ltr">${esc(d.sMin)} → ${esc(d.sMax)}</b>` : '');
            ov.innerHTML = `<div style="background:#fff;border-radius:14px;max-width:1000px;width:100%;max-height:90vh;overflow:auto;padding:18px">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:10px"><div><b>${esc(a.patient_name)}</b> — <span dir="ltr" class="font-mono">${esc(a.approval_number)}</span></div><button type="button" id="hdfClose" class="px-3 py-1 border rounded-lg bg-gray-50">إغلاق</button></div>
                <div class="text-sm text-gray-600" style="margin:6px 0 10px">${stay} · اليوم: <span dir="ltr">${esc(today)}</span> — صحّح التاريخ ثم اضغط حفظ على السطر.</div>
                ${rows.length ? `<table class="w-full text-sm border"><thead class="bg-gray-100"><tr><th class="p-2 border text-right">الصنف</th><th class="p-2 border text-right">الفئة</th><th class="p-2 border">الكمية</th><th class="p-2 border text-right">المشكلة</th><th class="p-2 border">التاريخ</th><th class="p-2 border"></th></tr></thead><tbody>${rows.map((r, i) => r.L.stay
                    ? `<tr><td class="p-2 border">${esc(r.L.it.item_name)}</td><td class="p-2 border">${esc(r.L.t)}</td><td class="p-2 border text-center">${esc(r.L.it.quantity)} يوم</td><td class="p-2 border text-red-700">${esc(r.why.join(' + '))}</td>
                        <td class="p-2 border" dir="ltr"><input type="date" data-from="${i}" value="${esc(r.L.f)}" class="p-1 border rounded"> → <input type="date" data-to="${i}" value="${esc(r.L.e)}" class="p-1 border rounded"></td>
                        <td class="p-2 border" style="white-space:nowrap">${d.iss ? `<button type="button" data-setf="${esc(d.iss)}" data-row="${i}" class="px-2 py-0.5 text-xs border rounded bg-white">بداية الموافقة</button> ` : ''}${d.exp ? `<button type="button" data-sett="${esc(d.exp)}" data-row="${i}" class="px-2 py-0.5 text-xs border rounded bg-white">نهاية الموافقة</button> ` : ''}<button type="button" data-savestay="${i}" class="px-3 py-0.5 text-xs rounded bg-emerald-600 text-white font-bold">💾 حفظ</button></td></tr>`
                    : r.L.it.id == null
                    ? `<tr><td class="p-2 border">${esc(r.L.it.item_name)}</td><td class="p-2 border">${esc(r.L.t)}</td><td class="p-2 border text-center">${esc(r.L.it.quantity)}</td><td class="p-2 border text-red-700">${esc(r.why.join(' + '))}</td><td class="p-2 border text-center" dir="ltr">${esc(r.L.d)}</td><td class="p-2 border text-xs text-gray-500">رسم تلقائي — يُعاد احتسابه من تواريخ الصرف</td></tr>`
                    : `<tr><td class="p-2 border">${esc(r.L.it.item_name)}</td><td class="p-2 border">${esc(r.L.t)}</td><td class="p-2 border text-center">${esc(r.L.it.quantity)}</td><td class="p-2 border text-red-700">${esc(r.why.join(' + '))}</td>
                        <td class="p-2 border"><input type="date" data-row="${i}" value="${esc(r.L.d)}" class="p-1 border rounded" dir="ltr"></td>
                        <td class="p-2 border" style="white-space:nowrap"><button type="button" data-save="${i}" class="px-3 py-0.5 text-xs rounded bg-emerald-600 text-white font-bold">💾 حفظ</button></td></tr>`).join('')}</tbody></table>`
                    : '<div class="p-6 text-center text-green-700 font-bold">✓ لا توجد ملاحظات تواريخ متبقية لهذه الموافقة</div>'}
            </div>`;
            ov.querySelector('#hdfClose').onclick = close;
            ov.querySelectorAll('[data-setf]').forEach(btn => { btn.onclick = () => { ov.querySelector(`input[data-from="${btn.dataset.row}"]`).value = btn.dataset.setf; }; });
            ov.querySelectorAll('[data-sett]').forEach(btn => { btn.onclick = () => { ov.querySelector(`input[data-to="${btn.dataset.row}"]`).value = btn.dataset.sett; }; });
            // v22: save a corrected STAY PERIOD — must lie inside the approval frame; the day count (= quantity) is recalculated with the bill's rule (to − from, a same-day stay = 1)
            ov.querySelectorAll('[data-savestay]').forEach(btn => {
                btn.onclick = async () => {
                    const r = rows[Number(btn.dataset.savestay)], i = btn.dataset.savestay;
                    const f = ov.querySelector(`input[data-from="${i}"]`).value, t = ov.querySelector(`input[data-to="${i}"]`).value;
                    if (!/^\d{4}-\d{2}-\d{2}$/.test(f) || !/^\d{4}-\d{2}-\d{2}$/.test(t)) { window.showToast('اختر تاريخي البداية والنهاية', 'error'); return; }
                    if (t < f) { window.showToast('نهاية الإقامة قبل بدايتها', 'error'); return; }
                    if ((d.iss && f < d.iss) || (d.exp && t > d.exp)) { window.showToast('فترة الإقامة ما زالت خارج فترة الموافقة (' + (d.iss || '—') + ' → ' + (d.exp || '—') + ')', 'error'); return; }
                    const days = Math.max(1, Math.round((Date.parse(t) - Date.parse(f)) / 86400000));
                    btn.disabled = true;
                    try {
                        const h = { ...(window.getHeaders ? window.getHeaders() : {}), 'Content-Type': 'application/json', Prefer: 'return=representation' };
                        const res = await axios.patch(`${SUPABASE_URL}/rest/v1/purchases?id=eq.${encodeURIComponent(r.L.it.id)}&claim_id=is.null`, { stay_from: f, stay_to: t, quantity: days }, { headers: h });
                        if (!Array.isArray(res.data) || !res.data.length) throw new Error('لم يُحفظ التعديل — لا توجد صلاحية أو أن السطر أُدرج في مطالبة');
                        r.L.it.stay_from = f; r.L.it.stay_to = t; r.L.it.quantity = days; a._di = null; changed = true;
                        refreshProbs([a]); draw();
                    } catch (e) { btn.disabled = false; window.showToast('تعذر حفظ فترة الإقامة: ' + U.errMsg(e), 'error'); }
                };
            });
            ov.querySelectorAll('[data-set]').forEach(btn => { btn.onclick = () => { ov.querySelector(`input[data-row="${btn.dataset.row}"]`).value = btn.dataset.set; }; });
            ov.querySelectorAll('[data-save]').forEach(btn => {
                btn.onclick = async () => {
                    const r = rows[Number(btn.dataset.save)], val = ov.querySelector(`input[data-row="${btn.dataset.save}"]`).value;
                    if (!/^\d{4}-\d{2}-\d{2}$/.test(val)) { window.showToast('اختر تاريخًا صحيحًا', 'error'); return; }
                    btn.disabled = true;
                    try {
                        const h = { ...(window.getHeaders ? window.getHeaders() : {}), 'Content-Type': 'application/json', Prefer: 'return=representation' };
                        const res = await axios.patch(`${SUPABASE_URL}/rest/v1/purchases?id=eq.${encodeURIComponent(r.L.it.id)}&claim_id=is.null`, { service_date: val }, { headers: h });
                        if (!Array.isArray(res.data) || !res.data.length) throw new Error('لم يُحفظ التعديل — لا توجد صلاحية أو أن السطر أُدرج في مطالبة');
                        r.L.it.service_date = val; a._di = null; changed = true;
                        refreshProbs([a]); draw();
                    } catch (e) { btn.disabled = false; window.showToast('تعذر حفظ التاريخ: ' + U.errMsg(e), 'error'); }
                };
            });
        };
        ov.addEventListener('click', e => { if (e.target === ov) close(); });
        document.body.appendChild(ov); draw();
    }

    function toggleSelectAll() {
        const on = $('selectAllCheckbox')?.checked;
        visibleApprovals().filter(a => !incomplete(a)).forEach(a => { if (on) selectedApprovalIds.add(a.id); else selectedApprovalIds.delete(a.id); });
        renderClaimsView();
    }
    function selectAllApprovals() { visibleApprovals().filter(a => !incomplete(a)).forEach(a => selectedApprovalIds.add(a.id)); renderClaimsView(); }
    function deselectAllApprovals() { selectedApprovalIds.clear(); renderClaimsView(); }
    function updateSelectedCount() {
        const info = $('claimSelInfo');
        const sel = currentApprovals.filter(a => selectedApprovalIds.has(a.id));
        if (info) info.innerHTML = `المحدد: <b>${sel.length}</b> موافقة — الصافي <b>${fmt(sel.reduce((s, a) => s + a.net_total, 0))}</b> ج.م${sel.some(a => !a.isExpired) ? ' <span class="text-amber-700 font-semibold">(تتضمن موافقات سارية)</span>' : ''}`;
        const all = $('selectAllCheckbox');
        if (all) { const vis = visibleApprovals().filter(a => !incomplete(a)); all.checked = vis.length > 0 && vis.every(a => selectedApprovalIds.has(a.id)); }
        const countSpan = $('selectedCount'); if (countSpan) countSpan.innerText = selectedApprovalIds.size;
    }

    // exported at load time so tests / other modules (hi-statistics.js) can use the same rules lazily
    window.HIClaims = { visitFeePlan: (p, o) => visitFeePlan(p, o), groupPurchases: (p, f, o) => groupPurchases(p, f, o), stdMedName: p => stdMedName(p), stdRoute, medRoute, buildApprovalReportHtml: (a, l, pv) => buildApprovalReportHtml(a, l, pv), makeCoverGroups: (l) => makeCoverGroups(l), planParts: (c, n) => planParts(c, n), ensureSigAssets: () => ensureSigAssets(), branchOf: (v) => branchOf(v), rules: { DISCOUNT_PERCENT, BRANCH_NAME, COVER_MAX_ROWS, isDiscountedService, applyDiscounts }, groupPurchases, buildClaimHtml, sortApprovals, applyAsOf, defaultAsOf, SORTS, _state: V,
        partHtml: (c, p) => partHtml(c, p), snapshotOf, saveClaimSnapshot, loadClaimSnapshot, reprintClaim: reprintClaimById, rebuildClaimFromDb, exportCoversExcel: c => exportCoversExcel(c) };   // v20 / v21
    window.searchApprovalsForClaim = searchApprovalsForClaim;
    window.selectAllApprovals = selectAllApprovals;
    window.deselectAllApprovals = deselectAllApprovals;
    window.toggleSelectAll = toggleSelectAll;
    window.updateSelectedCount = updateSelectedCount;
    
    // v16 — a REAL claim has two identifiers: the NAME the user typed (claim_number, e.g. «October claim») and its own INDEX (financial_claims.id) that every
    // purchase of the claim points to (purchases.claim_id). Both are printed on the covers / invoices of a real claim; a trial print shows neither the index nor changes any row.
    let _claimIndex = null;
    const claimLabelHtml = n => esc(n) + (_claimIndex != null ? ` <small>(Index #${esc(_claimIndex)})</small>` : '');
    // Claim numbers: read-increment-write from the browser races (two users get the same number).
    // 1) preferred: atomic RPC next_claim_number (see sql/rcm_integration_fixes.sql)
    // 2) fallback: optimistic increment — PATCH only succeeds if last_sequence is still the value we read
    // 3) last resort: timestamp suffix. Returns {claimNumber, sequence, year, month}.
    async function generateClaimNumber() {
        const headers = window.getHeaders ? window.getHeaders() : {};
        const now = new Date();
        const year = now.getFullYear();
        const month = String(now.getMonth() + 1).padStart(2, '0');
        const build = seq => ({ claimNumber: `CL-${year}-${month}-${String(seq).padStart(3, '0')}`, sequence: seq, year, month: now.getMonth() + 1 });
        
        try {
            const r = await axios.post(`${SUPABASE_URL}/rest/v1/rpc/next_claim_number`,
                { p_year: year, p_month: now.getMonth() + 1 }, { headers });
            const seq = parseInt(Array.isArray(r.data) ? (r.data[0]?.next_claim_number ?? r.data[0]) : r.data, 10);
            if (Number.isFinite(seq) && seq > 0) return build(seq);
        } catch (e) {
            if (e?.response?.status !== 404) console.warn('next_claim_number RPC failed, using fallback', e?.message);
        }
        
        try {
            for (let attempt = 0; attempt < 6; attempt++) {
                const cur = await axios.get(
                    `${SUPABASE_URL}/rest/v1/claim_sequences?select=id,last_sequence&year=eq.${year}&month=eq.${month}`,
                    { headers });
                if (cur.data && cur.data.length) {
                    const row = cur.data[0];
                    const next = (parseInt(row.last_sequence, 10) || 0) + 1;
                    const upd = await axios.patch(
                        `${SUPABASE_URL}/rest/v1/claim_sequences?id=eq.${row.id}&last_sequence=eq.${row.last_sequence}`,
                        { last_sequence: next }, { headers: { ...headers, Prefer: 'return=representation' } });
                    if ((upd.data || []).length === 1) return build(next);   // we won; otherwise someone else did -> retry
                } else {
                    try {
                        await axios.post(`${SUPABASE_URL}/rest/v1/claim_sequences`,
                            { year, month, last_sequence: 1 }, { headers: { ...headers, Prefer: 'return=minimal' } });
                        return build(1);
                    } catch (e) { /* unique violation: another user created it first -> loop and increment */ }
                }
            }
        } catch (e) {
            console.warn('Could not generate sequence number, using fallback:', e);
        }
        const fallbackSeq = Date.now() % 1000000;
        return build(fallbackSeq);
    }
    
    // Undo a half-created claim so purchases are never left stamped to a claim that failed
    async function rollbackClaim(claimId, headers) {
        const h = { ...headers, Prefer: 'return=minimal' };
        try { await axios.delete(`${SUPABASE_URL}/rest/v1/final_invoices?claim_id=eq.${claimId}`, { headers: h }); } catch (e) { console.error('rollback final_invoices', e); }
        try { await axios.patch(`${SUPABASE_URL}/rest/v1/purchases?claim_id=eq.${claimId}`, { claim_id: null, claim_status: 'not_claimed' }, { headers: h }); } catch (e) { console.error('rollback purchases', e); }
        try { await axios.delete(`${SUPABASE_URL}/rest/v1/claim_approvals?claim_id=eq.${claimId}`, { headers: h }); } catch (e) { console.error('rollback claim_approvals', e); }
        try { await axios.delete(`${SUPABASE_URL}/rest/v1/financial_claims?id=eq.${claimId}`, { headers: h }); } catch (e) { console.error('rollback claim', e); }
    }
    
    // ── v14 · outpatient visit fees ─────────────────────────────────────────────
    // Every outpatient visit (a distinct dispensing date that is NOT inside a residence period and has no O.R. line) where medications were dispensed is billed
    // «كشف طبي» 40 ج.م on every medication visit, PLUS «إشراف طبي» 75 ج.م as a second line when the visit has chemotherapy / any parenteral medication (IV visit = 115).
    // Residence = any stay line (ICU, inpatient ward, intermediate care, incubator …), an O.R. line, or an accommodation line of that date.
    const PARENTERAL_RE = /\b(inj(?:ection)?|amp(?:oule)?s?|vials?|iv|infus(?:ion)?|infu|parenteral|syringe|p\.?s)\b|حقن|وريد|تسريب|امبول|أمبول|فيال|سرنج|محاليل/i;
    // parenteral-only drugs whose catalogue name carries no form word (brand / Arabic names) — extend freely; the table hi_med_route always wins
    const PAR_DRUG_RE = /asparaginase|enoxaparin|exapine|clexane|كلكسان|rocephin|ceftriaxone|روسفين|روسيفين|سيفترياكسون|ميرونام|meropenem|ماكسيبيم|maxipime|cefepime|تيراتام|tazocin|piperacillin|vancomycin|فانكوميسين|amikacin|اميكين|امكين|carboplatin|كاربوبلاتين|cisplatin|oxaliplatin|gemcitabine|جميزار|gemzar|fluorouracil|فلورويوراسيل|5-?fu|topotecan|doxorubicin|epirubicin|paclitaxel|docetaxel|vincristine|vinblastine|cytarabine|bleomycin|ifosfamide|bortezomib|rituximab|trastuzumab|bevacizumab|zoledron|solu-?cortef|سوليوكورتيف|denosumab|filgrastim|neupogen|نيوبوجين|نيبوجين|نيوجين|نبوجين|heparin|insulin|انسولين|perfalgan|برفلجان|kcl|potassium chloride|sodium chloride|dextrose|glucose|amino acid|kidmin|amiparen|human albumin|الابومين/i;
    let ROUTE_MAP = {};                                  // norm(name) → 'oral' | 'parenteral' (table hi_med_route, edited from the review window)
    async function loadRouteMap() {
        try {
            const rows = await window.fetchAllPages(`${SUPABASE_URL}/rest/v1/hi_med_route?select=name_key,route&order=name_key.asc`, window.getHeaders ? window.getHeaders() : {});
            ROUTE_MAP = {}; rows.forEach(r => { ROUTE_MAP[r.name_key] = r.route; });
        } catch (e) { ROUTE_MAP = ROUTE_MAP || {}; console.warn('hi_med_route not available (run hi_med_route.sql)', e?.message); }
    }
    // ── v16 · route of a medication ───────────────────────────────────────────
    //   (1) hi_med_route table (hand-marked in the review window) → (2) the COMPLETED catalogue (service_items_backup.administration_route /
    //   route_detail, loaded by sql/hi_med_standard_names.sql) → (3) drug-name rules (only for items that have no catalogue row, e.g. one-off «صنف آخر» drugs).
    const FEE_75_IV_ONLY = false;     // false = ANY injectable (IV / IM / SC / infiltration) makes the visit «إشراف طبي 75» · true = only a drug whose route_detail contains IV
    function stdRoute(std) {
        if (!std) return null;
        const ar = String(std.administration_route || '').trim().toLowerCase(), rd = String(std.route_detail || '').trim().toLowerCase();
        if (!ar && !rd) return null;
        if (/service fee/.test(rd)) return 'parenteral';                       // chemotherapy day-care session
        if (FEE_75_IV_ONLY) return /(^|[^a-z])iv([^a-z]|$)/.test(rd) ? 'parenteral' : 'oral';
        if (ar === 'parenteral' || /(^|[^a-z])(iv|im|sc)([^a-z]|$)|injectable|infiltration/.test(rd)) return 'parenteral';
        if (ar === 'oral' || ar.indexOf('other') === 0) return 'oral';
        return null;                                                           // «Not applicable» → fall through to the name rules
    }
    // → 'parenteral' | 'oral', and WHY (table / catalog / rule / default) so the review list can show what was guessed
    function medRoute(name, medGroup, std) {
        const key = norm(name), t = ROUTE_MAP[key];
        if (t === 'parenteral' || t === 'oral') return { route: t, src: 'table' };
        const sr = stdRoute(std);
        if (sr) return { route: sr, src: 'catalog' };
        if (medGroup === 'fluids' || PARENTERAL_RE.test(name) || PAR_DRUG_RE.test(name)) return { route: 'parenteral', src: 'rule' };
        if (/\b(tab(?:let)?s?|caps?(?:ule)?s?|syrup|susp(?:ension)?|cream|oint(?:ment)?|drops?|gel|sachet|lozenge|mouth ?wash)\b|اقراص|أقراص|قرص|كبسول|شراب|كريم|مرهم|نقط|قطرة/i.test(name)) return { route: 'oral', src: 'rule' };
        return { route: 'oral', src: 'default' };
    }
    const COMPANION_RE = /مرافق|ممرضة خاصة|سرير رضيع/;
    const FEE_LOCK = 'visit_fee:manual', FEE_AUTO = 'visit_fee:auto';          // purchases.notes marker: a fee the user CHOSE against the warning is never re-computed
    // Every residence period of a patient on ANY of his approvals (claimed or not): a dispensing date inside one of them is inpatient — loaded once per search / backfill
    let _patientStays = {};                                                    // patient_id → [[from,to],…]
    async function loadPatientStays(apRows) {
        const out = {};
        try {
            const headers = window.getHeaders ? window.getHeaders() : {};
            const pids = [...new Set((apRows || []).map(a => a.patient_id).filter(v => v != null))];
            if (!pids.length) return out;
            const sibs = await U.fetchIn('approvals', 'patient_id', pids, 'id,patient_id');
            const pidOf = {}; sibs.forEach(a => { pidOf[a.id] = a.patient_id; });
            const ids = Object.keys(pidOf);
            for (let i = 0; i < ids.length; i += 150) {
                const url = `${SUPABASE_URL}/rest/v1/purchases?select=approval_id,stay_from,stay_to,custom_item_name,service_items_backup(item_name)&approval_id=in.(${ids.slice(i, i + 150).join(',')})&stay_from=not.is.null&stay_to=not.is.null&is_refunded=not.is.true&order=id.asc`;
                (await window.fetchAllPages(url, headers)).forEach(r => {
                    const nm = String(r.custom_item_name || r.service_items_backup?.item_name || '');
                    if (COMPANION_RE.test(nm)) return;
                    const pid = pidOf[r.approval_id]; (out[pid] = out[pid] || []).push([String(r.stay_from).slice(0, 10), String(r.stay_to).slice(0, 10)]);
                });
            }
        } catch (e) { console.warn('patient stays unavailable — fees use the approval\'s own stays only', e?.message); }
        return out;
    }
    const feeNonMed = () => $('claimFeeNonMed')?.checked === true;
    const staysOfApproval = a => (a && a.patient_id != null && _patientStays[a.patient_id]) || [];
    // The visit fee of ONE approval. opts = { extraStays:[[from,to]…] (the patient's stays on his other approvals), includeNonMed:bool }
    //  • a VISIT = one dispensing date of the approval that is outside every residence period and has no O.R. line (discharge day counts as inside the stay)
    //  • the fee is ONE per visit however many bills were saved that day: oral only → «كشف طبي» 40 · any IV / injectable medication → «إشراف طبي» 75
    //  • a day with only labs / scans / supplies gets NO new fee unless opts.includeNonMed (then 40); a fee that already exists there is respected
    //  • a fee line the user chose against the IV warning (notes = visit_fee:manual) or typed by hand (any other amount) is never changed — only reported
    // v18.1 — TWO separate lines: «كشف طبي» 40 on every medication visit; «إشراف طبي» 75 as an EXTRA line when the visit has any IV / injectable drug (= 115).
    const FEE_EXAM = ['كشف طبي', 40], FEE_SUP = ['إشراف طبي', 75];
    const FEE_NAME_RE = /^\s*(كشف طبي|[إا]شراف طبي)\s*$/;
    const isSupName = n => /[إا]شراف/.test(String(n || ''));
    function visitFeePlan(purchases, opts) {
        opts = opts || {};
        const iso = v => /^\d{4}-\d{2}-\d{2}/.test(String(v || '')) ? String(v).slice(0, 10) : '';
        const rows = purchases.map(p => ({ p, type: purchaseTypeName(p), name: String(purchaseItemName(p) || ''), date: iso(p.service_date), from: iso(p.stay_from), to: iso(p.stay_to), locked: String(p.notes || '') === FEE_LOCK }));
        const stays = (opts.extraStays || []).slice(), inp = new Set();
        const kinds = { out: 0, outMed: 0, or: false, icu: false, imc: false, ward: false, nicu: false };
        rows.forEach(r => {
            if (r.from && r.to && !COMPANION_RE.test(r.name)) { stays.push([r.from, r.to]); const k = stayKind(r.name); if (k) kinds[k] = true; else kinds.ward = true; }
            if (r.type === 'O.R') kinds.or = true;
            if (r.date && (r.type === 'O.R' || (r.type === 'رسوم اقامه' && !(r.from && r.to)))) { inp.add(r.date); if (r.type !== 'O.R') kinds.ward = true; }
        });
        const inInp = d => inp.has(d) || stays.some(([f, t]) => d >= f && d <= t);
        const visits = new Map(), other = new Set();
        rows.forEach(r => {
            if (!r.date || FEE_NAME_RE.test(r.name) || inInp(r.date)) return;
            if (r.type !== 'Medication') { if (!(r.from && r.to)) other.add(r.date); return; }
            const v = visits.get(r.date) || { par: false, names: [] }; visits.set(r.date, v);
            const g = reportClassify(r.type, r.name, r.p.service_items_backup?.med_class);
            const mr = medRoute(r.name, g, isCustomLine(r.p) ? null : r.p.service_items_backup);
            if (mr.route === 'parenteral') v.par = true;
            v.names.push({ name: r.name, src: mr.src, route: mr.route });
        });
        const nonMedDays = [...other].filter(d => !visits.has(d));
        const feeDay = d => visits.has(d) || (opts.includeNonMed && other.has(d));
        const wantSup = d => !!(visits.has(d) && visits.get(d).par);
        const haveE = new Set(), haveS = new Set(), lockedDays = new Map(), removeIds = [], add = [], conflicts = [];
        const isFeeRow = r => FEE_NAME_RE.test(r.name) && !r.from;
        const setOf = r => isSupName(r.name) ? haveS : haveE;
        // pass 1 — fee lines that must stay: hand-typed amounts and user-locked ones (they claim their own line first, so an automatic line never doubles them)
        rows.forEach(r => {
            if (!isFeeRow(r) || !r.date) return;
            const price = Number(r.p.unit_price), auto = price === 40 || price === 75;
            if (inInp(r.date)) { if (auto || r.locked) { if (r.p.id != null) removeIds.push(r.p.id); } else setOf(r).add(r.date); return; }   // residence day: an automatic fee is wrong
            if (r.locked) lockedDays.set(r.date, (lockedDays.get(r.date) || 0) + price);
            if (!auto || r.locked) setOf(r).add(r.date);
        });
        // pass 2 — automatic lines: «كشف» kept when it is 40, «إشراف» kept when it is 75 AND the visit is IV; anything else (wrong amount, duplicate, 75 on an oral visit) is removed
        rows.forEach(r => {
            if (!isFeeRow(r) || !r.date || inInp(r.date)) return;
            const price = Number(r.p.unit_price), auto = price === 40 || price === 75;
            if (!auto || r.locked) return;
            const sup = isSupName(r.name), set = sup ? haveS : haveE;
            if (lockedDays.has(r.date)) { if (!set.has(r.date)) set.add(r.date); else if (r.p.id != null) removeIds.push(r.p.id); return; }   // a locked visit is never re-computed
            if (feeDay(r.date)) {
                if (!set.has(r.date) && price === (sup ? FEE_SUP[1] : FEE_EXAM[1]) && (!sup || wantSup(r.date))) set.add(r.date);
                else if (r.p.id != null) removeIds.push(r.p.id);
            } else if (!set.has(r.date)) set.add(r.date);                      // a fee on a day without medication: respected, never deleted
            else if (r.p.id != null) removeIds.push(r.p.id);                   // …but a second one of the same kind is a duplicate
        });
        // locked visits whose saved lines differ from what the drugs need: reported, never changed
        lockedDays.forEach((price, d) => {
            if (!visits.has(d)) return;
            const needSup = wantSup(d);
            if (needSup !== haveS.has(d) || !haveE.has(d)) conflicts.push({ date: d, price, want: needSup ? FEE_EXAM[1] + FEE_SUP[1] : FEE_EXAM[1], names: visits.get(d).names.filter(n => n.route === 'parenteral').map(n => n.name) });
        });
        const feeDays = new Set([...visits.keys()].concat(opts.includeNonMed ? [...other] : []));
        feeDays.forEach(d => {
            if (lockedDays.has(d)) return;
            if (!haveE.has(d)) add.push({ date: d, name: FEE_EXAM[0], amount: FEE_EXAM[1] });
            if (wantSup(d) && !haveS.has(d)) add.push({ date: d, name: FEE_SUP[0], amount: FEE_SUP[1] });
        });
        const names = []; visits.forEach(v => v.names.forEach(n => names.push(n)));
        kinds.outMed = visits.size; kinds.out = visits.size + nonMedDays.length;
        return { add, removeIds, names, conflicts, nonMedDays: nonMedDays.length, kinds };
    }
    let _feeTypeId = null;
    // v18 — a fee line the database REFUSES (e.g. «service date is before the approval issue date») is skipped and reported; every other line is still saved.
    // The batch is split in halves until the refused row is isolated (so 1 bad row never blocks 500 good ones). Auth / network / server errors still stop the run.
    async function insertFeeRows(rows, headers, failed) {
        if (!rows.length) return 0;
        try { await axios.post(`${SUPABASE_URL}/rest/v1/purchases`, rows, { headers: { ...headers, Prefer: 'return=minimal' } }); return rows.length; }
        catch (e) {
            const st = e?.response?.status;
            if (!e?.response || st === 401 || st === 403 || st >= 500) throw e;
            if (rows.length === 1) { failed.push({ row: rows[0], error: String(e?.response?.data?.message || e?.response?.data?.details || U.errMsg(e) || 'rejected') }); return 0; }
            const mid = rows.length >> 1;
            return (await insertFeeRows(rows.slice(0, mid), headers, failed)) + (await insertFeeRows(rows.slice(mid), headers, failed));
        }
    }
    async function materializeVisitFees(approvals, headers) {
        const out = { added: 0, failed: [] };
        const plans = approvals.filter(a => a.fee_plan && (a.fee_plan.add.length || a.fee_plan.removeIds.length));
        if (!plans.length) return out;
        if (_feeTypeId == null) {
            const r = await axios.get(`${SUPABASE_URL}/rest/v1/service_types?select=id,type_name`, { headers });
            const hit = (r.data || []).find(t => canonType(t.type_name) === 'Medical Care & Consultations');
            if (!hit) throw new Error('لا يوجد تصنيف «Medical Care & Consultations» في service_types لتسجيل الكشف الطبي');
            _feeTypeId = hit.id;
        }
        const uid = window.currentUser?.user?.id || null;
        const rows = plans.flatMap(a => a.fee_plan.add.map(f => ({ approval_id: a.id, service_item_id: null, quantity: 1, unit_price: f.amount, service_date: f.date, custom_item_name: f.name, custom_type_id: _feeTypeId, created_by: uid, notes: FEE_AUTO })));
        const del = plans.flatMap(a => a.fee_plan.removeIds);
        for (let i = 0; i < del.length; i += 200)
            await axios.delete(`${SUPABASE_URL}/rest/v1/purchases?id=in.(${del.slice(i, i + 200).join(',')})&claim_id=is.null`, { headers: { ...headers, Prefer: 'return=minimal' } });
        for (let i = 0; i < rows.length; i += 500) out.added += await insertFeeRows(rows.slice(i, i + 500), headers, out.failed);
        plans.forEach(a => { a.fee_plan = { add: [], removeIds: [] }; });
        return out;
    }
    function groupPurchases(purchases, withFees, feeOpts) {
        let feePlan = null;
        if (withFees) {
            feePlan = visitFeePlan(purchases, feeOpts);
            if (feePlan.removeIds.length || feePlan.add.length) {
                const drop = new Set(feePlan.removeIds);
                purchases = purchases.filter(p => !drop.has(p.id)).concat(feePlan.add.map(f => ({ id: null, quantity: 1, unit_price: f.amount, service_date: f.date, custom_item_name: f.name, custom_type_id: -1, custom_type: { type_name: 'Medical Care & Consultations' } })));
            }
        }
        let totalValue = 0;
        const purchasesByType = {};
        for (const p of purchases) {
            const typeName = purchaseTypeName(p), typeId = purchaseTypeId(p);
            const itemTotal = U.round2(U.num(p.quantity) * U.num(p.unit_price));
            totalValue = U.round2(totalValue + itemTotal);
            if (!purchasesByType[typeId]) purchasesByType[typeId] = { type_name: typeName, items: [], subtotal: 0, isDiscounted: isDiscountedService(typeName) };
            purchasesByType[typeId].items.push({ id: p.id ?? null, item_name: purchaseItemName(p), quantity: p.quantity, unit_price: p.unit_price, total: itemTotal,
                service_date: p.service_date || '-', stay_from: p.stay_from || '', stay_to: p.stay_to || '', is_custom: isCustomLine(p),
                med_class: isCustomLine(p) ? '' : String(p.service_items_backup?.med_class || '').trim(),
                std_name: stdMedName(p), route: isCustomLine(p) ? '' : String(p.service_items_backup?.route_detail || p.service_items_backup?.administration_route || ''),
                fee: FEE_NAME_RE.test(purchaseItemName(p)) && !p.stay_from });
            purchasesByType[typeId].subtotal = U.round2(purchasesByType[typeId].subtotal + itemTotal);
        }
        // «صنف آخر» lines go after the catalogue lines of their category (same bill, same subtotal, same discount)
        Object.values(purchasesByType).forEach(t => { t.items = [...t.items.filter(i => !i.is_custom), ...t.items.filter(i => i.is_custom)]; });
        return { totalValue, purchasesByType: orderGroups(purchasesByType), feePlan };
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // v11 — BATCHED PRINTING («أجزاء الطباعة»)
    //   A claim of thousands of pages cannot be one HTML document (the browser must lay out every page before it prints → freezes / crashes).
    //   The claim is split into parts of N approvals (invoices + reports of those approvals only) + one last part with the covers of the WHOLE claim.
    //   Every part is built only when its button is clicked, and can be printed directly or saved as an .html file (open it → Print → «Save as PDF»).
    // ═══════════════════════════════════════════════════════════════════════════
    function getBatchSize() { return Math.max(10, Number($('claimBatchSize')?.value) || 40); }
    // A part = WHOLE covers only: the claim is first cut into covers (law + branch, ≤ COVER_MAX_ROWS patients), then covers are packed into parts
    // up to the batch size (a single cover is never split, so a part can exceed the batch size by at most one cover).
    function planParts(ctx, size) {
        if (ctx.coversOnly || (ctx.noCovers && ctx.claimType === 'none' && !ctx.withReport && !ctx.visitInv && !ctx.stayBills)) size = Math.max(size, 600);                 // v19: covers only → few, light pages per part
        // v20: a claim that was first printed as ONE document (not in parts) is reprinted as one document in the same order — one part holding every approval
        if (ctx.single && ctx.approvals.length) return [{ groups: makeCoverGroups(ctx.approvals), rows: [...ctx.approvals], from: 1, to: ctx.approvals.length }];
        const parts = []; let cur = null, n = 0;
        makeCoverGroups(ctx.approvals).forEach(g => {
            if (!cur || (cur.rows.length && cur.rows.length + g.rows.length > size)) { cur = { groups: [], rows: [], from: n + 1 }; parts.push(cur); }
            cur.groups.push(g); cur.rows.push(...g.rows); n += g.rows.length; cur.to = n;
        });
        return parts;
    }
    function partHtml(ctx, part) {
        // v19: the main cover (whole-claim totals) goes in the first part only; «covers only» drops the invoices / reports of the part
        const withMain = !!ctx.mainCover && part.from === 1;
        return buildClaimHtml(part.rows, ctx.claimNumber, ctx.dateFrom, ctx.dateTo, ctx.totalValue, ctx.claimType,
            { preview: false, claimIndex: ctx.claimIndex, withReport: ctx.withReport, asOf: ctx.asOf, coverGroups: ctx.noCovers ? [] : part.groups, locGroups: part.groups, visitInv: !!ctx.visitInv, visitOther: !!ctx.visitOther, stayBills: !!ctx.stayBills, coverTotal: ctx.approvals.length, sign: ctx.sign,
              onlyCovers: !!ctx.coversOnly, mainCover: withMain, mainTotals: withMain ? claimTotals(ctx.approvals) : null,
              printedAt: ctx.printedAt, supervisor: ctx.supervisor, discountPct: ctx.discountPct });
    }
    function partFileName(ctx, part, idx) { return `${String(ctx.claimNumber).replace(/[^\w\-]+/g, '_')}_part-${String(idx + 1).padStart(3, '0')}.html`; }
    function renderPrintCenter() {
        const ctx = _pc, box = $('printCenterList'); if (!ctx || !box) return;
        box.innerHTML = ctx.parts.map((p, i) => {
            const brs = [...new Set(p.groups.map(g => g.branch))].filter(b => b !== BRANCH_NAME);
            const label = `الجزء ${i + 1} من ${ctx.parts.length} — الموافقات ${p.from} إلى ${p.to} (${p.rows.length} موافقة · ${p.groups.length} غطاء)${ctx.mainCover && i === 0 ? ' + الغطاء الرئيسي' : ''}${brs.length ? ' — فروع: ' + brs.join('، ') : ''}`;
            const done = ctx.done.has(i), busy = ctx.busy === i;
            return `<div class="flex flex-wrap items-center justify-between gap-2 p-2 border-b ${done ? 'bg-green-50' : ''}">
                <span class="text-sm">${done ? '✔ ' : ''}${esc(label)}</span>
                <span class="flex gap-2"><button type="button" data-pc="print" data-i="${i}" ${ctx.busy != null ? 'disabled' : ''} class="px-3 py-1 rounded-lg bg-emerald-600 text-white text-sm disabled:opacity-50">${busy ? '… جاري التجهيز' : '🖨 طباعة / PDF'}</button>
                <button type="button" data-pc="pdf" data-i="${i}" ${ctx.busy != null ? 'disabled' : ''} class="px-3 py-1 rounded-lg bg-rose-600 text-white text-sm disabled:opacity-50">⬇ PDF</button>
                <button type="button" data-pc="save" data-i="${i}" ${ctx.busy != null ? 'disabled' : ''} class="px-3 py-1 rounded-lg bg-white border text-sm disabled:opacity-50">⬇ HTML</button></span></div>`;
        }).join('');
    }
    let _pc = null;
    // Print one part through a hidden frame of THIS page: no pop-up window (blocked / left open / frozen after the first part), one part at a time.
    // The tab title becomes the file name Chrome proposes for «Save as PDF».
    function printHtmlInFrame(html, fileTitle) {
        return new Promise((resolve, reject) => {
            const f = document.createElement('iframe'); f.setAttribute('aria-hidden', 'true');
            f.style.cssText = 'position:fixed;right:0;bottom:0;width:1px;height:1px;border:0;opacity:0;pointer-events:none';
            document.body.appendChild(f);
            const oldTitle = document.title; document.title = fileTitle;
            let finished = false;
            const done = err => { if (finished) return; finished = true; document.title = oldTitle; setTimeout(() => f.remove(), 1500); err ? reject(err) : resolve(); };
            try {
                const w = f.contentWindow, d = w.document; d.open(); d.write(html); d.close();
                w.addEventListener('afterprint', () => done());
                setTimeout(() => {                                          // let layout + images settle before the print dialog
                    try { w.focus(); w.print(); setTimeout(() => done(), 800); } catch (e) { done(e); }
                }, 600);
            } catch (e) { done(e); }
        });
    }
    const _sleep = ms => new Promise(r => setTimeout(r, ms));
    // ═══════════════════════════════════════════════════════════════════════════
    // v17 — DIRECT PDF DOWNLOAD («⬇ PDF») — no print dialog, no Chrome layout of thousands of pages
    //   Every part of the print center can be saved as a PDF file straight from the page. The part is rendered ONE DOCUMENT AT A TIME
    //   (an invoice / a report / a cover) so memory stays flat, each document is cut into A4 pages (covers: A4 landscape) and appended to one PDF.
    //   Libraries (html2canvas + pdf-lib) are loaded from cdnjs on first use only. The PDF is image-based (pages are pictures): ~60-100 KB per page.
    //   For a claim of thousands of pages: use «PDF لكل الأجزاء» (one file per part) — the files are small enough to open and print one by one.
    // ═══════════════════════════════════════════════════════════════════════════
    function loadScriptOnce(src, test) {
        return new Promise((res, rej) => {
            if (test()) return res();
            const s = document.createElement('script'); s.src = src;
            s.onload = () => (test() ? res() : rej(new Error('مكتبة PDF لم تُحمَّل')));
            s.onerror = () => rej(new Error('تعذر تحميل مكتبة PDF من الإنترنت — تحقق من الاتصال'));
            document.head.appendChild(s);
        });
    }
    async function ensurePdfLibs() {
        await loadScriptOnce('https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js', () => typeof window.html2canvas === 'function');
        await loadScriptOnce('https://cdnjs.cloudflare.com/ajax/libs/pdf-lib/1.17.1/pdf-lib.min.js', () => !!window.PDFLib);
    }
    // the claim's <style> restricted to ONE container (so rendering a part never restyles the application); @media / @page blocks are dropped
    function scopeCss(css, scope) {
        css = String(css || '').replace(/\/\*[\s\S]*?\*\//g, '');
        let out = '', i = 0;
        while (i < css.length) {
            const ob = css.indexOf('{', i); if (ob < 0) break;
            const sel = css.slice(i, ob).trim();
            let depth = 1, j = ob + 1;
            while (j < css.length && depth) { const c = css[j]; if (c === '{') depth++; else if (c === '}') depth--; j++; }
            const body = css.slice(ob + 1, j - 1); i = j;
            if (!sel || sel[0] === '@') continue;
            const scoped = sel.split(',').map(x => x.trim()).filter(Boolean).map(x => /^(html|body)\b/i.test(x) ? x.replace(/^(html|body)\b/i, scope) : `${scope} ${x}`);
            out += `${[...new Set(scoped)].join(',')}{${body}}\n`;
        }
        return out;
    }
    const PDF_PX = { portrait: 794, landscape: 1123 };       // A4 at 96 dpi
    const PDF_SCALE = 1.4;                                   // raster resolution (1.25 = ~20% faster / smaller, text still sharp)
    const PDF_MAX_CANVAS_PX = 15000;                         // a tall canvas silently goes blank past ~16k px → long documents are rendered in slices
    const LOGO_URL = 'https://mafonoitqwwztotgigjg.supabase.co/storage/v1/object/public/logos/logo.png';
    let _logoData = null;
    // the logo is fetched ONCE and embedded as a data URI: no network / decode per document (the HAR showed 3 logo requests for every document)
    async function logoDataUrl() {
        if (_logoData !== null) return _logoData;
        try {
            const r = await fetch(LOGO_URL); if (!r.ok) throw new Error('HTTP ' + r.status);
            const b = await r.blob();
            _logoData = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = rej; fr.readAsDataURL(b); });
        } catch (e) { console.warn('logo inline failed', e?.message); _logoData = ''; }
        return _logoData;
    }
    // v18 — WHY IT WAS SLOW: html2canvas clones the WHOLE host document (the entire application DOM + every stylesheet: remixicon css/font, tailwind …)
    //   into a new iframe on EVERY call, i.e. once per invoice / report / cover. Now the documents are rendered inside ONE small dedicated iframe that
    //   holds only the claim's own CSS, so each call clones a few KB instead of the application. Images are inlined once (logo) and tall documents are sliced.
    // the stage is a whole A4 sheet per frame (8mm margins as padding), so one frame = exactly one PDF page; the footer sits where it sits in print (8mm margin + 3mm spare)
    const PAGED_STAGE_CSS = `#pdfStage .pgf{margin:0!important;padding:8mm 8mm 0!important;box-sizing:border-box!important;width:210mm!important;height:297mm!important;box-shadow:none!important;outline:0!important}#pdfStage .pgf.land{width:297mm!important;height:210mm!important}#pdfStage .pgfoot{left:8mm!important;right:8mm!important;bottom:11mm!important}`;
    function renderPagedFrame(html) {
        return new Promise((resolve, reject) => {
            const f = document.createElement('iframe'); f.setAttribute('aria-hidden', 'true');
            f.style.cssText = 'position:fixed;left:-30000px;top:0;width:1200px;height:1200px;border:0;visibility:hidden;pointer-events:none';
            document.body.appendChild(f);
            try { const d = f.contentDocument; d.open(); d.write(html); d.close(); } catch (e) { f.remove(); return reject(e); }
            let tries = 0;
            const tick = () => { const w = f.contentWindow; if (w && w.__claimPaged) return resolve(f); if (++tries > 400) { f.remove(); return reject(new Error('page engine timeout')); } setTimeout(tick, 50); };
            tick();
        });
    }
    // v32 — pages are photographed by the browser's OWN engine (SVG foreignObject): text sits where print puts it and Arabic keeps its spaces.
    //   html2canvas re-draws text itself and the application's «img{display:block}» rule pushed every line down, out of its cell. It stays as the fallback.
    async function nativeShot(stage, css, W, H, y, h) {
        if ([...stage.querySelectorAll('img')].some(im => !String(im.getAttribute('src')).startsWith('data:'))) throw new Error('image not embedded');
        const xml = new XMLSerializer().serializeToString(stage);
        const style = `<style>${css.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</style>`;
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W * PDF_SCALE}" height="${h * PDF_SCALE}" viewBox="0 0 ${W} ${h}">`
            + `<foreignObject x="0" y="${-y}" width="${W}" height="${H + 16}"><div xmlns="http://www.w3.org/1999/xhtml" dir="rtl" style="width:${W}px">${style}${xml}</div></foreignObject></svg>`;
        const img = new Image();
        img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
        await img.decode();
        const c = document.createElement('canvas'); c.width = Math.round(W * PDF_SCALE); c.height = Math.round(h * PDF_SCALE);
        const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
        g.getImageData(0, 0, 1, 1);                                   // throws here (not later) when this browser refuses to read the canvas back
        return c;
    }
    async function libraryShot(stage, W, H, y, h) {
        const fix = document.createElement('style'); fix.textContent = 'body > div > img{display:inline-block!important}';   // its font-measuring probe
        document.head.appendChild(fix);
        try { return await window.html2canvas(stage, { scale: PDF_SCALE, useCORS: true, backgroundColor: '#ffffff', logging: false, width: W, height: h, x: 0, y, windowWidth: W, windowHeight: H + 16, scrollX: 0, scrollY: 0 }); }
        finally { fix.remove(); }
    }
    async function htmlToPdfBytes(html, progress, shouldStop) {
        await ensurePdfLibs();
        // v26: the claim HTML carries its own page engine; run it in a hidden frame and rasterise the resulting A4 frames (one frame = one PDF page, footer + numbering included)
        let live = null;
        if (html.indexOf('data-claim-pager') > -1) { try { live = await renderPagedFrame(html); } catch (e) { console.warn('page engine (in-browser pdf) failed → plain pages', e); live = null; } }
        const doc = live ? live.contentDocument : new DOMParser().parseFromString(html, 'text/html');
        const css = [...doc.querySelectorAll('style')].map(x => x.textContent).join('\n');
        const blocks = [...doc.body.children].filter(el => el.nodeType === 1 && el.tagName !== 'SCRIPT');
        const logo = await logoDataUrl();
        if (logo) doc.querySelectorAll('img').forEach(im => { if (im.getAttribute('src') === LOGO_URL) im.setAttribute('src', logo); });
        const fr = document.createElement('iframe'); fr.setAttribute('aria-hidden', 'true');
        fr.style.cssText = 'position:fixed;left:-30000px;top:0;width:1200px;height:1200px;border:0;visibility:hidden;pointer-events:none';
        document.body.appendChild(fr);
        try {
            const fd = fr.contentDocument; fd.open();
            fd.write(`<!DOCTYPE html><html dir="rtl"><head><meta charset="UTF-8"><style>html,body{margin:0;padding:0;background:#fff}${scopeCss(css, '#pdfStage')}${live ? PAGED_STAGE_CSS : ''}</style></head><body><div id="pdfStage" dir="rtl" style="background:#fff;font-size:9px;direction:rtl;padding:${live ? 0 : 8}px;box-sizing:border-box"></div></body></html>`);
            fd.close();
            const pageCssText = fd.querySelector('style').textContent;
            const stage = fd.getElementById('pdfStage');
            const { PDFDocument } = window.PDFLib, pdf = await PDFDocument.create();
            const jpegOf = c => new Promise(r => c.toBlob(r, 'image/jpeg', 0.74));
            let done = 0;
            for (const el of blocks) {
                if (shouldStop && shouldStop()) throw new Error('أُوقف التحويل');
                const land = el.classList.contains('cover-page'), W = land ? PDF_PX.landscape : PDF_PX.portrait;
                stage.style.width = W + 'px'; stage.innerHTML = '';
                stage.appendChild(fd.importNode(el, true));
                await Promise.all([...stage.querySelectorAll('img')].map(im => im.complete ? 0 : new Promise(r => { im.onload = im.onerror = r; })));
                const H = Math.ceil(stage.scrollHeight); fr.style.width = W + 'px'; fr.style.height = (H + 16) + 'px';
                const PW = land ? 841.89 : 595.28, PH = land ? 595.28 : 841.89;
                const pageH = Math.floor(W * PDF_SCALE * (land ? 210 / 297 : 297 / 210)), pageCss = pageH / PDF_SCALE;      // one A4 page in canvas px / css px
                const pages = Math.max(1, Math.ceil(H / pageCss)), perRender = Math.max(1, Math.floor(PDF_MAX_CANVAS_PX / pageH));
                for (let p0 = 0; p0 < pages; p0 += perRender) {
                    if (shouldStop && shouldStop()) throw new Error('أُوقف التحويل');
                    const n = Math.min(perRender, pages - p0), y = p0 * pageCss, h = Math.min(n * pageCss, H - y);
                    const shotH = Math.max(1, Math.ceil(h));
                    let canvas;
                    try { canvas = await nativeShot(stage, pageCssText, W, H, y, shotH); }
                    catch (e) { console.warn('native page rendering unavailable → html2canvas', e?.message); canvas = await libraryShot(stage, W, H, y, shotH); }
                    for (let k = 0; k < n; k++) {
                        const sh = Math.min(pageH, canvas.height - k * pageH); if (sh < 4) continue;
                        let blob;
                        if (k === 0 && sh === canvas.height) blob = await jpegOf(canvas);                  // whole canvas is one page: encode it directly, no copy
                        else {
                            const tmp = document.createElement('canvas'); tmp.width = canvas.width; tmp.height = sh;
                            const cx = tmp.getContext('2d'); cx.fillStyle = '#fff'; cx.fillRect(0, 0, tmp.width, sh); cx.drawImage(canvas, 0, k * pageH, canvas.width, sh, 0, 0, canvas.width, sh);
                            blob = await jpegOf(tmp); tmp.width = 0;
                        }
                        const img = await pdf.embedJpg(await blob.arrayBuffer());
                        const page = pdf.addPage([PW, PH]);
                        page.drawImage(img, { x: 0, y: PH - PW * (sh / canvas.width), width: PW, height: PW * (sh / canvas.width) });
                    }
                    canvas.width = 0;
                }
                stage.innerHTML = ''; done++;
                if (progress) progress(done, blocks.length);
                if (done % 8 === 0) await _sleep(0);                       // let the browser breathe / free memory
            }
            return await pdf.save({ useObjectStreams: false });             // pages are already-compressed JPEGs: object-stream packing only costs time
        } finally { fr.remove(); if (live) live.remove(); }
    }
    function downloadBytes(bytes, fileName, mime) {
        const url = URL.createObjectURL(new Blob([bytes], { type: mime || 'application/pdf' }));
        const a = document.createElement('a'); a.href = url; a.download = fileName; document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60000);
    }
    // ═══ v18 — OPTIONAL PDF SERVER (claim-pdf-server: headless Chrome) ═══
    //   When it is running, «⬇ PDF» and «PDF واحد للمطالبة كلها» are rendered there: vector PDF, real selectable text, ~2 s per 100+ pages, nothing heavy in the browser.
    //   If it is not reachable everything silently falls back to the in-browser renderer above. Settings (per browser):
    //   localStorage.claimPdfServer = 'http://localhost:3001' (default) · localStorage.claimPdfServerToken = the server's TOKEN (if it has one)
    const pdfSrvUrl = () => { try { return (localStorage.getItem('claimPdfServer') || 'http://localhost:3001').replace(/\/+$/, ''); } catch (e) { return 'http://localhost:3001'; } };
    const pdfSrvToken = () => { try { return localStorage.getItem('claimPdfServerToken') || ''; } catch (e) { return ''; } };
    const srvFetch = (path, opts) => { opts = opts || {}; opts.headers = { ...(opts.headers || {}), 'x-token': pdfSrvToken() }; return fetch(pdfSrvUrl() + path, opts); };
    let _srvOk = null;
    async function pdfServerUp(force) {
        if (_srvOk !== null && !force) return _srvOk;
        try { const c = new AbortController(), t = setTimeout(() => c.abort(), 1500); const r = await srvFetch('/health', { signal: c.signal }); clearTimeout(t); _srvOk = r.ok; } catch (e) { _srvOk = false; }
        return _srvOk;
    }
    async function srvPostHtml(path, html) {
        const r = await srvFetch(path, { method: 'POST', headers: { 'Content-Type': 'text/html;charset=utf-8' }, body: html });
        if (!r.ok) throw new Error('PDF server HTTP ' + r.status);
        return r;
    }
    // v27 — the covers of a claim (main cover + every cover letter, no invoices, no reports) as ONE PDF file. PDF server when it runs, else the in-browser renderer.
    async function coversOnlyPdf(ctx) {
        const msg = t => { const m = $('printCenterMsg'); if (m) m.textContent = t; };
        if (!ctx || !Array.isArray(ctx.approvals) || !ctx.approvals.length) { window.showToast('لا توجد موافقات لطباعة أغطيتها', 'error'); return false; }
        const sign = ctx.sign !== false ? await ensureSigAssets() : false;
        const c2 = { ...ctx, sign, coversOnly: true, noCovers: false, single: true, visitInv: false, visitOther: false, stayBills: false };
        const html = partHtml(c2, planParts(c2, 600)[0]);
        const file = String(c2.claimNumber).replace(/[^\w\-\u0600-\u06FF]+/g, '_') + '_covers.pdf';
        window.showToast('جاري تجهيز ملف PDF للأغطية فقط…', 'info'); msg('الأغطية فقط: جاري إنشاء PDF واحد…');
        try {
            let bytes = null;
            if (await pdfServerUp(true)) {
                try { bytes = new Uint8Array(await (await srvPostHtml('/pdf', html)).arrayBuffer()); }
                catch (e) { console.warn('pdf server failed → in-browser fallback', e); _srvOk = null; }
            }
            if (!bytes) bytes = await htmlToPdfBytes(html, (d, n) => msg(`الأغطية فقط: تحويل ${d} / ${n} مستند…`), null);
            downloadBytes(bytes, file, 'application/pdf');
            msg(`✔ تم حفظ الأغطية فقط في ملف PDF واحد (${(bytes.length / 1048576).toFixed(1)} MB)`);
            window.showToast(`تم حفظ أغطية المطالبة ${ctx.claimNumber} في ملف PDF واحد`, 'success');
            return true;
        } catch (e) { console.error('covers pdf', e); window.showToast('تعذر إنشاء PDF الأغطية: ' + U.errMsg(e), 'error'); return false; }
    }
    // ═══ HIO ATTACHMENT: each approval's papers, built by the same code as the print center, are handed to the HIO worker,
    //   which prints them to a colour PDF with Chrome and attaches it to the pending invoice. Covers are claim-level and left out.
    let _hioWanted = false;                                    // set only by the printing center's checkbox
    const HIO_FILES = SUPABASE_URL + '/storage/v1/object/';
    const hioHeaders = type => { const h = { ...(window.getHeaders ? window.getHeaders() : {}) }; delete h['Content-Type']; if (type) h['Content-Type'] = type; return h; };
    async function hioSentBefore(id) {
        const r = await fetch(HIO_FILES + 'list/hio-docs', { method: 'POST', headers: hioHeaders('application/json'), body: JSON.stringify({ prefix: `${id}/claim`, limit: 100 }) });
        if (!r.ok) throw new Error('تعذر قراءة الملفات المحفوظة: ' + await r.text());
        return (await r.json()).some(f => String(f.name).startsWith('sent_'));
    }
    async function sendHioPack(ctx) {
        const say = t => { const m = $('printCenterMsg'); if (m) m.textContent = t; };
        if (!ctx || ctx.coversOnly || !(ctx.approvals || []).length) { window.showToast('الإرفاق يحتاج فواتير أو تقارير، وليس «الأغطية فقط»', 'error'); return; }
        const missing = [];
        if (!ctx.sign) missing.push('التوقيع والختم');
        if (ctx.claimType === 'none' || ctx.claimType === 'report') missing.push('فاتورة المطالبة');
        if (!ctx.withReport) missing.push('التقرير الطبي');
        if (!ctx.visitInv) missing.push('فواتير الأقسام');
        if (missing.length && !confirm(`المرفق لن يحتوي على: ${missing.join('، ')}.\nمتابعة؟`)) return;
        if (ctx.claimIndex == null && !confirm('هذه معاينة (مطالبة غير مسجلة). رفعها على موقع الهيئة؟')) return;
        let list = ctx.approvals;
        if (list.length > 500) { window.showToast('الحد ٥٠٠ موافقة في المرة الواحدة', 'error'); return; }
        if (!confirm(`سيُرفع مرفق لكل موافقة (${list.length}) على فاتورتها المعلقة بموقع الهيئة. المرفق لا يمكن حذفه من البرنامج. متابعة؟`)) return;
        try {
            say('التحقق من المرفقات المرسلة سابقاً…');
            const before = [];
            for (const a of list) if (await hioSentBefore(a.id)) before.push(a);
            if (before.length && !confirm(`${before.length} موافقة سبق رفع مرفق لها.\nOK = ارفع نسخة ثانية لها أيضاً\nCancel = تخطَّها`)) list = list.filter(a => !before.includes(a));
            if (!list.length) { say('لا يوجد ما يُرفع'); return; }
            const groups = makeCoverGroups(ctx.approvals), stamp = Date.now();
            let n = 0;
            for (const a of list) {
                const html = buildClaimHtml([a], ctx.claimNumber, ctx.dateFrom, ctx.dateTo, a.total_value, ctx.claimType,
                    { preview: false, claimIndex: ctx.claimIndex, withReport: ctx.withReport, asOf: ctx.asOf, coverGroups: [], locGroups: groups, coverTotal: ctx.approvals.length,
                      visitInv: !!ctx.visitInv, visitOther: !!ctx.visitOther, stayBills: !!ctx.stayBills, sign: ctx.sign, onlyCovers: false, mainCover: false,
                      printedAt: ctx.printedAt, supervisor: ctx.supervisor, discountPct: ctx.discountPct });
                const r = await fetch(`${HIO_FILES}hio-docs/${a.id}/claim/pack_${stamp}.html`, { method: 'POST', headers: hioHeaders('text/html'), body: new Blob([html], { type: 'text/html' }) });
                if (!r.ok) throw new Error(await r.text());
                say(`تجهيز مرفقات الهيئة: ${++n} / ${list.length}`);
                await _sleep(0);
            }
            const r = await fetch(SUPABASE_URL + '/functions/v1/hio', { method: 'POST', headers: hioHeaders('application/json'), body: JSON.stringify({ action: 'start', mode: 'attach', ids: list.map(a => String(a.id)) }) });
            const j = await r.json().catch(() => ({}));
            if (!r.ok) throw new Error(r.status === 409 ? 'هناك تشغيلة أخرى جارية. انتظر انتهاءها ثم أعد المحاولة.' : (j.error || 'HTTP ' + r.status));
            say(`✔ بدأ رفع ${list.length} مرفق. تابع النتيجة (وكود التحقق إن طُلب) في شاشة الرفع لموقع الهيئة.`);
        } catch (e) { console.error('hio pack', e); say('تعذر الإرفاق: ' + U.errMsg(e)); window.showToast('تعذر الإرفاق: ' + U.errMsg(e), 'error'); }
    }

    async function openPrintCenter(ctx) {
        const size = ctx.batchSize || getBatchSize();            // v20: a saved claim keeps the part size it was first printed with
        const sign = ctx.sign !== false ? await ensureSigAssets() : false;
        const parts = planParts(ctx, size);
        _pc = { ...ctx, sign, parts, done: new Set(), busy: null };
        const srvUp = await pdfServerUp(true);
        let ov = $('printCenter'); if (ov) ov.remove();
        ov = document.createElement('div'); ov.id = 'printCenter';
        ov.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:9998;display:flex;align-items:center;justify-content:center;padding:16px';
        ov.innerHTML = `<div dir="rtl" class="bg-white rounded-2xl shadow-xl w-full max-w-2xl max-h-full flex flex-col">
            <div class="p-4 border-b"><div class="flex items-start justify-between gap-3"><div><h3 class="text-lg font-extrabold">أجزاء الطباعة — المطالبة <span dir="ltr">${esc(ctx.claimNumber)}</span>${ctx.claimIndex != null ? ` <small dir="ltr" style="color:#64748b">(Index #${esc(ctx.claimIndex)})</small>` : ' <small style="color:#b45309">(تجربة — بلا رقم تسلسلي)</small>'}</h3>
                <p class="text-xs text-gray-600 mt-1">${ctx.approvals.length} موافقة في ${parts.length} جزء. ${ctx.coversOnly ? '<b>طباعة الأغطية فقط</b> (بدون فواتير أو تقارير).' : 'كل جزء يحتوي فواتير وتقارير موافقاته <b>وأغطيتها</b>،'}${ctx.mainCover ? ' الغطاء الرئيسي في أول جزء.' : ''} والغطاء (قانون انتفاع + فرع، حتى ${COVER_MAX_ROWS} مريض) لا يُقسَّم بين جزئين.${sign ? ' التوقيعات والختم مُضافة.' : ' <b style="color:#b45309">بدون توقيع وختم.</b>'}</p>
                ${ctx.snapshotInfo ? `<p class="text-xs mt-1" style="color:#047857"><b>✔ نسخة طبق الأصل من الطباعة الأولى</b> — محفوظة بتاريخ ${esc(fmtDateTime(ctx.snapshotInfo.savedAt))}. لا تتأثر بأي تعديل لاحق في الموافقات أو الأسعار أو بيانات المرضى.</p>` : ''}
                ${ctx.reconstructed ? `<p class="text-xs mt-1" style="color:#b45309"><b>⚠ إعادة بناء من البيانات الحالية</b> — هذه المطالبة أُنشئت قبل تفعيل حفظ نسخة الطباعة، فقد تختلف عن الطباعة الأولى إذا تغيّرت بيانات الموافقات أو المرضى أو الأصناف بعدها.${ctx.canFreeze ? ` إذا طابقت الورق المطبوع فاعتمدها: <button type="button" data-pc="freeze" class="px-2 py-0.5 rounded border border-amber-600 text-amber-800 text-xs">حفظ كنسخة أصلية</button>` : ''}</p>` : ''}
                <p class="text-xs text-gray-600 mt-1"><b>PDF واحد للمطالبة كلها:</b> اضغط «حفظ كل الأجزاء» ثم شغّل الأداة <span dir="ltr">claim_to_pdf.py</span> على مجلد التنزيلات فتدمجها في ملف PDF واحد باسم المطالبة. أو اختر «حفظ بصيغة PDF» في نافذة الطباعة لكل جزء.</p></div>
                <button type="button" data-pc="close" class="px-3 py-1 rounded-lg border">إغلاق</button></div>
                <div class="flex flex-wrap gap-2 mt-3"><button type="button" data-pc="printall" class="px-3 py-1 rounded-lg bg-emerald-700 text-white text-sm">🖨 طباعة / PDF لكل الأجزاء تباعًا</button>
                <button type="button" data-pc="saveall" class="px-3 py-1 rounded-lg bg-indigo-600 text-white text-sm">⬇ حفظ كل الأجزاء (HTML)</button>
                <button type="button" data-pc="pdfall" class="px-3 py-1 rounded-lg bg-rose-700 text-white text-sm">⬇ PDF لكل الأجزاء (ملف لكل جزء)</button>
                <button type="button" data-pc="xlsx" class="px-3 py-1 rounded-lg bg-green-700 text-white text-sm">📊 الأغطية Excel (المطالبة كلها)</button>
                <button type="button" data-pc="coverspdf" class="px-3 py-1 rounded-lg bg-fuchsia-800 text-white text-sm">🗂 الأغطية فقط — PDF واحد</button>
                <button type="button" data-pc="hio" class="px-3 py-1 rounded-lg bg-sky-700 text-white text-sm">📎 إرفاق لموقع الهيئة</button>
                ${srvUp ? `<button type="button" data-pc="pdfone" class="px-3 py-1 rounded-lg bg-fuchsia-700 text-white text-sm">⚡ PDF واحد للمطالبة كلها (سريع — سيرفر PDF)</button>` : ''}
                <button type="button" data-pc="stop" class="px-3 py-1 rounded-lg bg-white border border-rose-400 text-rose-700 text-sm">⏹ إيقاف</button></div>
                <div id="printCenterMsg" class="text-xs text-gray-700 mt-2"></div></div>
            <div id="printCenterList" class="overflow-y-auto"></div></div>`;
        document.body.appendChild(ov);
        const baseName = () => String(_pc.claimNumber).replace(/[^\w\-\u0600-\u06FF]+/g, '_');
        const runPart = async (i, how) => {
            const part = _pc.parts[i];
            _pc.busy = i; renderPrintCenter(); await _sleep(60);                       // let the button repaint before the heavy build
            try {
                const html = partHtml(_pc, part);
                const msg = t => { const m = $('printCenterMsg'); if (m) m.textContent = t; };
                if (how === 'pdf' && await pdfServerUp()) {
                    try {
                        msg(`الجزء ${i + 1}: جاري التحويل على سيرفر PDF…`);
                        const bytes = new Uint8Array(await (await srvPostHtml('/pdf', html)).arrayBuffer());
                        downloadBytes(bytes, partFileName(_pc, part, i).replace(/\.html$/, '.pdf'), 'application/pdf');
                        msg(`✔ تم حفظ PDF للجزء ${i + 1} (${(bytes.length / 1048576).toFixed(1)} MB)`);
                        _pc.done.add(i); return;
                    } catch (e) { console.warn('pdf server failed → in-browser fallback', e); _srvOk = null; msg('تعذر سيرفر PDF — التحويل داخل المتصفح (أبطأ)…'); }
                }
                if (how === 'pdf') {
                    const bytes = await htmlToPdfBytes(html, (d, n) => msg(`الجزء ${i + 1}: تحويل ${d} / ${n} مستند إلى PDF…`), () => _stop);
                    downloadBytes(bytes, partFileName(_pc, part, i).replace(/\.html$/, '.pdf'), 'application/pdf');
                    msg(`✔ تم حفظ PDF للجزء ${i + 1} (${(bytes.length / 1048576).toFixed(1)} MB)`);
                } else if (how === 'print') await printHtmlInFrame(html, `${baseName()}_part-${String(i + 1).padStart(3, '0')}`);
                else {
                    const url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
                    const a = document.createElement('a'); a.href = url; a.download = partFileName(_pc, part, i); document.body.appendChild(a); a.click(); a.remove();
                    setTimeout(() => URL.revokeObjectURL(url), 60000);
                }
                _pc.done.add(i);
            } finally { _pc.busy = null; renderPrintCenter(); }
        };
        // the WHOLE claim as one PDF: parts are rendered on the server (2 at a time), kept there, then merged in order and downloaded once
        const pdfOneFile = async () => {
            const msg = t => { const m = $('printCenterMsg'); if (m) m.textContent = t; };
            if (!(await pdfServerUp(true))) { window.showToast('سيرفر PDF غير متاح — شغّله أولًا (claim-pdf-server)', 'error'); return; }
            const job = 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7), n = _pc.parts.length; let next = 0, finished = 0, t0 = Date.now();
            _pc.busy = -1; renderPrintCenter();
            try {
                const worker = async () => {
                    while (next < n && !_stop) {
                        const i = next++;
                        await srvPostHtml(`/job/${job}/part/${i}`, partHtml(_pc, _pc.parts[i]));
                        _pc.done.add(i); finished++; msg(`PDF واحد: تم تجهيز ${finished} / ${n} جزء…`);
                    }
                };
                await Promise.all([worker(), worker()]);
                if (_stop) { window.showToast('أُوقف التحويل', 'info'); return; }
                msg('دمج الأجزاء في ملف واحد…');
                const r = await srvFetch(`/job/${job}/merge`); if (!r.ok) throw new Error('merge HTTP ' + r.status);
                const bytes = new Uint8Array(await r.arrayBuffer());
                downloadBytes(bytes, baseName() + '.pdf', 'application/pdf');
                msg(`✔ تم حفظ المطالبة كاملة في ملف واحد (${(bytes.length / 1048576).toFixed(1)} MB) خلال ${Math.round((Date.now() - t0) / 1000)} ث`);
            } catch (e) { console.error('pdf one file', e); window.showToast('تعذر إنشاء PDF واحد: ' + U.errMsg(e), 'error'); }
            finally { _pc.busy = null; renderPrintCenter(); srvFetch(`/job/${job}`, { method: 'DELETE' }).catch(() => {}); }
        };
        let _stop = false;
        ov.addEventListener('click', async ev => {
            const b = ev.target.closest && ev.target.closest('[data-pc]'); if (!b) return;
            const act = b.dataset.pc;
            if (act === 'close' || act === 'stop') { _stop = true; if (act === 'close') ov.remove(); else window.showToast('سيتوقف التحويل عند نهاية المستند الجاري', 'info'); return; }
            if (_pc.busy != null) return;
            _stop = false;
            try {
                if (act === 'freeze') {
                    if (!confirm('سيتم حفظ هذه النسخة كنسخة أصلية نهائية لهذه المطالبة، وكل إعادة طباعة بعد ذلك ستكون منها ولا يمكن تعديلها من الشاشة. هل طابقتها بالورق المطبوع؟')) return;
                    const fr = await saveClaimSnapshot(_pc);
                    if (fr.ok) { _pc.reconstructed = false; b.style.display = 'none'; window.showToast('تم حفظ النسخة الأصلية — ستُعاد طباعة المطالبة منها من الآن', 'success'); }
                    else window.showToast(fr.message || 'تعذر حفظ النسخة', 'error');
                    return;
                }
                if (act === 'xlsx') { await exportCoversExcel(_pc); return; }
                if (act === 'coverspdf') { _pc.busy = -1; try { await coversOnlyPdf(_pc); } finally { _pc.busy = null; } return; }
                if (act === 'pdfone') { await pdfOneFile(); return; }
                if (act === 'hio') { _pc.busy = -1; try { await sendHioPack(_pc); } finally { _pc.busy = null; } return; }
                if (act === 'print' || act === 'save' || act === 'pdf') await runPart(Number(b.dataset.i), act);
                else if (act === 'printall' || act === 'saveall' || act === 'pdfall') {
                    if (act === 'printall' && !confirm(`ستظهر نافذة الطباعة ${_pc.parts.length} مرة، مرة لكل جزء (اختر «حفظ بصيغة PDF» أو الطابعة). متابعة؟`)) return;
                    for (let i = 0; i < _pc.parts.length && !_stop; i++) { await runPart(i, act === 'printall' ? 'print' : act === 'pdfall' ? 'pdf' : 'save'); await _sleep(act === 'printall' ? 300 : 500); }
                }
            } catch (e) { console.error('print part', e); window.showToast('تعذر تجهيز هذا الجزء: ' + U.errMsg(e), 'error'); }
        });
        renderPrintCenter();
        if (_hioWanted) { _hioWanted = false; const mine = _pc; mine.busy = -1; sendHioPack(mine).finally(() => { mine.busy = null; if (_pc === mine) renderPrintCenter(); }); }
    }
    window.openPrintCenter = openPrintCenter;

    // ═══════════════════════════════════════════════════════════════════════════
    // v20 — FIRST-PRINT COPY («نسخة الطباعة الأولى») + REPRINT
    //   A real claim stores, once, everything its printout was built from (hi_claim_snapshots, insert-only):
    //   the approvals in printed order with their patient data / branch / diagnosis / items / discount / final-invoice serials, the print options,
    //   the print date, the printing user, the discount % and the part size. A reprint reads ONLY that copy — it never touches live approvals, patients, prices or the catalogue.
    // ═══════════════════════════════════════════════════════════════════════════
    const SNAP_TABLE = 'hi_claim_snapshots', SNAP_VERSION = 1;
    // every approval field the print builders read — nothing else is stored (fee_plan / purchase_ids / on-screen helpers are not needed to print)
    const SNAP_AP_FIELDS = ['id', 'approval_number', 'issue_date', 'issue_raw', 'expiry_date', 'expiry_raw', 'patient_id', 'patient_name', 'patient_national_id', 'description', 'diagnosis',
        'insurance_number', 'usufruct_law', 'branch', 'total_value', 'net_total', 'final_serial', 'purchases_by_type', 'purchases_count', 'isExpired', 'status', 'status_class'];
    const SNAP_CTX_FIELDS = ['claimNumber', 'claimIndex', 'dateFrom', 'dateTo', 'totalValue', 'claimType', 'withReport', 'asOf', 'sign', 'coversOnly', 'mainCover',
        'printedAt', 'supervisor', 'discountPct', 'batchSize', 'single'];
    const fmtDateTime = v => { try { return new Date(v).toLocaleString('ar-EG'); } catch (_) { return String(v || ''); } };
    function snapshotOf(ctx) {
        const o = { v: SNAP_VERSION };
        SNAP_CTX_FIELDS.forEach(k => { if (ctx[k] !== undefined) o[k] = ctx[k]; });
        o.approvals = ctx.approvals.map(a => { const x = {}; SNAP_AP_FIELDS.forEach(k => { if (a[k] !== undefined) x[k] = a[k]; }); return x; });
        return o;
    }
    // gzip + base64 keeps even a claim of thousands of approvals to a few MB; browsers without CompressionStream store plain JSON
    const _b64 = bytes => { let t = ''; for (let i = 0; i < bytes.length; i += 0x8000) t += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return btoa(t); };
    const _unb64 = b64 => { const t = atob(b64), u = new Uint8Array(t.length); for (let i = 0; i < t.length; i++) u[i] = t.charCodeAt(i); return u; };
    async function _gzip(text) { return new Uint8Array(await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer()); }
    async function _gunzip(bytes) { return await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text(); }
    const isNoSnapTable = e => e?.response?.status === 404 || /PGRST205|42P01|hi_claim_snapshots/i.test(String(e?.response?.data?.code || '') + ' ' + String(e?.response?.data?.message || ''));

    // insert-only: if a copy already exists the FIRST one is kept (resolution=ignore-duplicates)
    async function saveClaimSnapshot(ctx) {
        if (!ctx || ctx.claimIndex == null || !Array.isArray(ctx.approvals) || !ctx.approvals.length) return { ok: false, skipped: true, message: '' };
        try {
            const json = JSON.stringify(snapshotOf(ctx));
            let encoding = 'json', payload = json;
            if (typeof CompressionStream === 'function') {
                try { payload = _b64(await _gzip(json)); encoding = 'gzip-b64'; } catch (e) { console.warn('snapshot gzip failed — storing plain JSON', e); payload = json; encoding = 'json'; }
            }
            const headers = window.getHeaders ? window.getHeaders() : {};
            await axios.post(`${SUPABASE_URL}/rest/v1/${SNAP_TABLE}?on_conflict=claim_id`,
                { claim_id: ctx.claimIndex, version: SNAP_VERSION, encoding, payload, approvals_count: ctx.approvals.length, size_bytes: json.length, printed_at: ctx.printedAt || null },
                { headers: { ...headers, 'Content-Type': 'application/json', Prefer: 'resolution=ignore-duplicates,return=minimal' } });
            return { ok: true };
        } catch (e) {
            console.error('claim snapshot not saved', e);
            return { ok: false, message: isNoSnapTable(e) ? 'نفّذ ملف hi_claim_snapshots.sql في قاعدة البيانات أولًا.' : U.errMsg(e) };
        }
    }
    // → { snap, created_at } | null (no copy, or the table is not installed yet)
    async function loadClaimSnapshot(claimId) {
        // v28: the newest corrected revision (hi_claim_snapshot_revisions) wins; the original frozen copy stays untouched underneath
        try {
            const h = window.getHeaders ? window.getHeaders() : {};
            const rr = await axios.get(`${SUPABASE_URL}/rest/v1/hi_claim_snapshot_revisions?select=claim_id,rev,version,encoding,payload,created_at&claim_id=eq.${encodeURIComponent(claimId)}&order=rev.desc&limit=1`, { headers: h });
            const rv = (rr.data || [])[0];
            if (rv) {
                const js = rv.encoding === 'gzip-b64' ? await _gunzip(_unb64(rv.payload)) : rv.payload;
                const sn = JSON.parse(js);
                if (sn && Array.isArray(sn.approvals) && sn.approvals.length) return { snap: sn, created_at: rv.created_at, rev: rv.rev };
            }
        } catch (e) { if (!isNoSnapTable(e)) console.warn('revision lookup failed — using the original copy', e?.message); }
        return await loadBaseSnapshot(claimId);
    }
    async function loadBaseSnapshot(claimId) {
        const headers = window.getHeaders ? window.getHeaders() : {};
        let row;
        try {
            const r = await axios.get(`${SUPABASE_URL}/rest/v1/${SNAP_TABLE}?select=claim_id,version,encoding,payload,created_at&claim_id=eq.${encodeURIComponent(claimId)}&limit=1`, { headers });
            row = (r.data || [])[0];
        } catch (e) { if (isNoSnapTable(e)) return null; throw e; }
        if (!row) return null;
        const json = row.encoding === 'gzip-b64' ? await _gunzip(_unb64(row.payload)) : row.payload;
        const snap = JSON.parse(json);
        if (!snap || !Array.isArray(snap.approvals) || !snap.approvals.length) throw new Error('نسخة الطباعة المحفوظة تالفة أو فارغة');
        return { snap, created_at: row.created_at };
    }

    const DEFAULT_PRINT_OPTIONS = { claimType: 'both', sign: true, coversOnly: false, mainCover: false, withReport: true };
    // the options currently ticked in THIS module's screen (used only by the name box next to «إنشاء المطالبة», for claims that have no saved copy)
    function uiPrintOptions() {
        const claimType = $('claimType')?.value || 'both';
        return { claimType, sign: wantSignFlag(), coversOnly: wantCoversOnly(), mainCover: wantMainCover(), withReport: !wantCoversOnly() && (claimType === 'report' || $('claimAttachReport')?.checked !== false) };
    }

    // A claim created BEFORE v20 has no frozen copy: rebuild it from the database (best effort). What the claim row still remembers is used — print date, printing user, period,
    // the final-invoice serials (they were allocated in printed order, so they also give back the printed order). Everything else is today's data.
    async function rebuildClaimFromDb(claimId, claimNumber, o) {
        const headers = window.getHeaders ? window.getHeaders() : {};
        const cr = await axios.get(`${SUPABASE_URL}/rest/v1/financial_claims?select=*&id=eq.${encodeURIComponent(claimId)}`, { headers });
        const claim = (cr.data || [])[0];
        if (!claim) throw new Error('المطالبة غير موجودة');
        await loadDiscountRules();
        const url = () => `${SUPABASE_URL}/rest/v1/purchases?select=id,quantity,unit_price,service_date,approval_id,custom_item_name,custom_type_id,custom_type:service_types!custom_type_id(type_name),stay_from,stay_to,notes,${sib()}&claim_id=eq.${encodeURIComponent(claimId)}&order=approval_id.asc,id.asc`;
        const purchases = await fetchPurchasesRetry(url, headers);
        if (!purchases.length) throw new Error('هذه المطالبة لا تحتوي مشتريات');
        const byAp = {}; purchases.forEach(p => (byAp[p.approval_id] = byAp[p.approval_id] || []).push(p));
        const ids = Object.keys(byAp);
        const apRows = await fetchApprovalRows(ids);
        const apMap = {}; apRows.forEach(a => { apMap[a.id] = a; });
        const pIds = [...new Set(apRows.map(a => a.patient_id).filter(Boolean))];
        const pMap = {}; (await U.fetchIn('patients', 'id', pIds, 'id,name,national_id,insurance_number,usufruct_law')).forEach(p => { pMap[p.id] = p; });
        // final-invoice serials stored for this claim (column names guessed: the first serial-like column wins)
        const serialByAp = {};
        try {
            const frRows = await window.fetchAllPages(`${SUPABASE_URL}/rest/v1/final_invoices?select=*&claim_id=eq.${encodeURIComponent(claimId)}&order=id.asc`, headers);   // v28: ALL pages (the API caps one request at 1000 rows)
            const col = ['serial', 'serial_number', 'invoice_serial', 'final_serial', 'invoice_number', 'number'].find(c => frRows.some(r => r[c] != null));
            if (col) frRows.forEach(r => { serialByAp[r.approval_id] = r[col]; });
        } catch (e) { console.warn('final_invoices read failed', e?.message); }
        // who printed it, when and for which period — the claim row remembers
        const printedAt = claim.generated_at || null;
        let supervisor = '';
        try {   // direct lookup: the shared fetchIn turns a uuid into a number (profiles?id=in.(9) → 400)
            if (claim.generated_by) { const pr = await axios.get(`${SUPABASE_URL}/rest/v1/profiles?select=id,full_name&id=eq.${encodeURIComponent(claim.generated_by)}`, { headers }); supervisor = pr.data?.[0]?.full_name || ''; }
        } catch (e) { console.warn('claim author not loaded', e?.message); }
        const d10 = v => (v ? String(v).slice(0, 10) : '');
        const dateFrom = d10(claim.date_from) !== OPEN_FROM_DATE ? d10(claim.date_from) : '', dateTo = d10(claim.date_to);
        const genDay = printedAt ? U.localISODate(new Date(printedAt)) : U.localISODate();
        const yest = addDaysISO(genDay, -1);
        const asOf = (dateTo && dateTo < yest) ? dateTo : yest;             // same default the claim screen proposes on the day the claim was made
        const list = ids.map(id => {
            const ap = apMap[id] || {}, pt = pMap[ap.patient_id] || {};
            const g = groupPurchases(byAp[id]); const tot = applyDiscounts(g.purchasesByType);
            return { id: parseInt(id, 10), approval_number: ap.approval_number || `#${id}`, issue_date: ap.issue_date || '-', issue_raw: ap.issue_date || '', expiry_date: ap.expiry_date || '-', expiry_raw: ap.expiry_date || '',
                patient_id: ap.patient_id ?? null, patient_name: pt.name || 'غير معروف', patient_national_id: pt.national_id || '-', description: ap.description || '', diagnosis: dxOf(ap.diagnosis),
                insurance_number: insOf(pt), usufruct_law: ap.usufruct_law || pt.usufruct_law || '', branch: branchOf(ap.branch), total_value: g.totalValue, net_total: tot.net, final_serial: serialByAp[id] ?? null,
                purchases_by_type: g.purchasesByType, purchases_count: byAp[id].length, isExpired: false, status: '', status_class: '' };
        });
        applyAsOf(list, asOf);
        const bySerial = list.every(a => a.final_serial != null && a.final_serial !== '');
        const sorted = bySerial
            ? [...list].sort((a, b) => (Number(a.final_serial) - Number(b.final_serial)) || String(a.final_serial).localeCompare(String(b.final_serial)))
            : sortApprovals(list, 'expiry_date', 'asc');
        if (!bySerial) window.showToast('تعذر قراءة أرقام الفواتير النهائية لبعض الموافقات — ستظهر "-" ولن يُعرف الترتيب الأصلي', 'error');
        return { approvals: sorted, claimNumber: claim.claim_number || claimNumber, claimIndex: claim.id, dateFrom, dateTo, totalValue: U.round2(sorted.reduce((s, a) => s + a.total_value, 0)),
            claimType: o.claimType, withReport: o.withReport, asOf, sign: o.sign, coversOnly: o.coversOnly, mainCover: o.mainCover, single: false, batchSize: getBatchSize(),
            printedAt, supervisor: supervisor || undefined, discountPct: DISCOUNT_PERCENT, reconstructed: true };
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // v22 — COVERS AS A DESIGNED EXCEL WORKBOOK (.xlsx, ExcelJS) + COVER BREAKDOWN + REPRINT OPTIONS
    //   Same covers as the printed ones (makeCoverGroups: law + branch, ≤ COVER_MAX_ROWS patients, whole claim), same columns, same order.
    //   Workbook: «الملخص» (main cover) · «تفصيل الأغطية» (one line per cover: patients, value before / after discount, content) ·
    //   «كل الأغطية» (every cover under its own heading band with the claim logo, page break between covers) · one sheet per cover (same design).
    //   ExcelJS is loaded from cdnjs on first use; if it cannot be loaded an Excel-readable .xls (HTML) with the same layout is saved instead.
    // ═══════════════════════════════════════════════════════════════════════════
    const wantCoversExcel = () => $('claimCoversExcel')?.checked === true;
    const XL_SHEET_PER_COVER = false;      // v23: the per-cover sheets are not exported any more (true brings them back)
    const COVER_XL_HEAD = ['#', 'اسم المريض', 'الرقم القومي', 'رقم الموافقة', 'الرقم التأميني', 'قانون الانتفاع', 'رقم الفاتورة النهائية', 'القيمة بعد الخصم', 'اسم الفرع'];
    const COVER_XL_W = [5, 32, 17, 18, 18, 24, 13, 14, 18];
    const SUM_XL_W = [30, 30, 22, 22];
    const BR_HEAD = ['الغطاء', 'وصف المحتوى', 'عدد المرضى', 'القيمة قبل الخصم', 'القيمة بعد الخصم'];
    const BR_W = [10, 72, 12, 18, 18];
    const xlNum = v => { const n = Number(v); return (v !== '' && v != null && isFinite(n)) ? n : (v == null ? '' : v); };
    // description of what a cover contains: its law, branch, part and the alphabetical patient range
    function coverDesc(c) {
        const n = c.rows.length, first = String(c.rows[0]?.patient_name || ''), last = String(c.rows[n - 1]?.patient_name || '');
        return `غطاء قانون الانتفاع «${c.law}» — فرع «${c.branch}» — المرضى من «${first}» إلى «${last}»`;
    }
    // one line per cover of the WHOLE claim — used by the printed 2nd page of the main cover and by the Excel breakdown sheet
    function coverBreakdown(covers) {
        return covers.map(c => ({ idx: c.idx, total: c.total, desc: coverDesc(c), count: c.rows.length,
            gross: U.round2(c.rows.reduce((s, a) => s + U.num(a.total_value), 0)), net: U.round2(c.rows.reduce((s, a) => s + U.num(a.net_total), 0)) }));
    }
    function coverApprovalRow(a, i) {
        return [i + 1, String(a.patient_name || ''), String(a.patient_national_id || ''), String(a.approval_number || ''), String(a.insurance_number || '-'), String(a.usufruct_law || '-'),
            a.final_serial == null ? '-' : xlNum(a.final_serial), U.round2(U.num(a.net_total)), branchOf(a.branch)];
    }
    function coversMeta(ctx) {
        const covers = makeCoverGroups(ctx.approvals), t = claimTotals(ctx.approvals);
        const pd = ctx.printedAt ? new Date(ctx.printedAt) : new Date();
        const pds = `${String(pd.getDate()).padStart(2, '0')}/${String(pd.getMonth() + 1).padStart(2, '0')}/${pd.getFullYear()}`;
        const period = (ctx.dateFrom || ctx.dateTo) ? `${ctx.dateFrom ? (dmy(ctx.dateFrom) || ctx.dateFrom) : '…'} → ${ctx.dateTo ? (dmy(ctx.dateTo) || ctx.dateTo) : '…'}` : '';
        return { covers, t, pds, period, asOfTxt: dmy(ctx.asOf) || ctx.asOf || '-', nameCell: String(ctx.claimNumber) + (ctx.claimIndex != null ? ` (Index #${ctx.claimIndex})` : ''),
            breakdown: coverBreakdown(covers), file: `${String(ctx.claimNumber).replace(/[^\w\-\u0600-\u06FF]+/g, '_')}_covers` };
    }
    async function logoImageInfo() {
        const url = await logoDataUrl(); if (!url) return null;
        const dim = await new Promise(res => { const im = new Image(); im.onload = () => res({ w: im.naturalWidth, h: im.naturalHeight }); im.onerror = () => res(null); im.src = url; });
        if (!dim || !dim.w || !dim.h) return null;
        return { url, ext: /^data:image\/jpe?g/i.test(url) ? 'jpeg' : 'png', ratio: dim.w / dim.h };
    }
    const XL = { navy: 'FF2C3E50', gold: 'FFB8860B', grey: 'FFF8F9FA', head: 'FFF2F2F2', blue: 'FFE8F4F8', green: 'FFD4EDDA', info: 'FFF5F5F5', line: 'FFBBBBBB', zebra: 'FFFAFAFA' };
    const xlFill = argb => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });
    const xlBox = { top: { style: 'thin', color: { argb: XL.line } }, left: { style: 'thin', color: { argb: XL.line } }, bottom: { style: 'thin', color: { argb: XL.line } }, right: { style: 'thin', color: { argb: XL.line } } };
    const xlPx = w => Math.round(w * 7 + 5);
    // a merged cell (columns c1..c2 of row r) with text + style
    function xlCell(ws, r, c1, c2, text, o) {
        o = o || {};
        if (c2 > c1) ws.mergeCells(r, c1, r, c2);
        const cell = ws.getCell(r, c1);
        cell.value = text;
        cell.font = { name: 'Arial', size: o.size || 10, bold: !!o.bold, color: { argb: o.color || 'FF000000' } };
        cell.alignment = { horizontal: o.align || 'center', vertical: 'middle', wrapText: o.wrap !== false, readingOrder: 'rtl' };
        if (o.fill) for (let c = c1; c <= c2; c++) ws.getCell(r, c).fill = xlFill(o.fill);
        if (o.box) for (let c = c1; c <= c2; c++) ws.getCell(r, c).border = xlBox;
        if (o.bottom) for (let c = c1; c <= c2; c++) ws.getCell(r, c).border = { bottom: { style: 'medium', color: { argb: o.bottom } } };
        if (o.numFmt) cell.numFmt = o.numFmt;
        return cell;
    }
    // the claim logo centred on a banner row (same logo.png as the PDF claims)
    function xlLogo(ws, X, widths, rowNo, hPt) {
        if (!X.logo || X.imgId == null) return;
        const cols = widths.map(xlPx), total = cols.reduce((a, b) => a + b, 0), rowPx = hPt * 96 / 72;
        let h = rowPx - 10, w = h * X.logo.ratio;
        if (w > total * 0.5) { w = total * 0.5; h = w / X.logo.ratio; }
        let x = (total - w) / 2, c = 0; while (c < cols.length - 1 && x >= cols[c]) { x -= cols[c]; c++; }
        ws.addImage(X.imgId, { tl: { col: c + x / cols[c], row: rowNo - 1 + ((rowPx - h) / 2) / rowPx }, ext: { width: Math.round(w), height: Math.round(h) }, editAs: 'oneCell' });
    }
    function xlBanner(ws, X, widths, r, n) {                 // company band + logo band → next free row
        xlCell(ws, r, 1, n, 'Goustave Roussy International Egypt', { fill: XL.navy, color: 'FFFFFFFF', size: 12, bold: true }); ws.getRow(r).height = 22;
        xlCell(ws, r + 1, 1, n, '', { fill: XL.grey }); ws.getRow(r + 1).height = 50; xlLogo(ws, X, widths, r + 1, 50);
        return r + 2;
    }
    function xlSheet(wb, X, name, widths, landscape) {
        let s = String(name).replace(/[\\\/\?\*\[\]:]/g, '_').trim().slice(0, 28) || 'Sheet', u = s, j = 1;
        while (X.used.has(u.toLowerCase())) u = s.slice(0, 25) + '_' + (++j);
        X.used.add(u.toLowerCase());
        const ws = wb.addWorksheet(u, { views: [{ rightToLeft: true, showGridLines: false }], pageSetup: { paperSize: 9, orientation: landscape ? 'landscape' : 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0, margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.5, header: 0.2, footer: 0.2 } } });
        ws.columns = widths.map(w => ({ width: w }));
        return ws;
    }
    // ONE cover: heading (company + logo + title + claim / law / branch lines), table, total, page break → next free row
    function xlCoverBlock(ws, X, r, c, M) {
        const n = COVER_XL_HEAD.length;
        r = xlBanner(ws, X, COVER_XL_W, r, n);
        xlCell(ws, r, 1, n, 'غطاء مطالبة مالية - Claim Cover Letter', { color: XL.navy, size: 15, bold: true, bottom: XL.gold }); ws.getRow(r).height = 30; r++;
        const info = (parts) => { parts.forEach(([c1, c2, t]) => xlCell(ws, r, c1, c2, t, { fill: XL.info, bold: true, size: 10, box: true })); ws.getRow(r).height = 20; r++; };
        info([[1, 5, `رقم المطالبة: ${M.nameCell}`], [6, 9, `الغطاء: ${c.idx}`]]);
        info([[1, 5, `قانون الانتفاع: ${c.law}`], [6, 9, `الفرع: ${c.branch}`]]);
        COVER_XL_HEAD.forEach((h, i) => { const cell = ws.getCell(r, i + 1); cell.value = h; cell.font = { name: 'Arial', size: 10, bold: true }; cell.fill = xlFill(XL.head); cell.border = xlBox; cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true, readingOrder: 'rtl' }; });
        ws.getRow(r).height = 28; r++;
        c.rows.forEach((a, i) => {
            coverApprovalRow(a, i).forEach((v, k) => {
                const cell = ws.getCell(r, k + 1); cell.value = v; cell.font = { name: 'Arial', size: 10 }; cell.border = xlBox;
                if (i % 2) cell.fill = xlFill(XL.zebra);
                cell.alignment = { horizontal: k === 1 ? 'right' : 'center', vertical: 'middle', wrapText: true, readingOrder: k === 1 ? 'rtl' : 'ltr' };
                if (k === 7) cell.numFmt = '#,##0.00'; else if (k === 6 && typeof v === 'number') cell.numFmt = '0'; else if (typeof v === 'string' && k !== 1) cell.numFmt = '@';
            });
            ws.getRow(r).height = 20; r++;
        });
        const net = U.round2(c.rows.reduce((s, a) => s + U.num(a.net_total), 0));
        xlCell(ws, r, 1, 7, `إجمالي هذا الغطاء (${c.rows.length} فاتورة)`, { fill: XL.blue, bold: true, box: true, align: 'left' });
        xlCell(ws, r, 8, 8, net, { fill: XL.blue, bold: true, box: true, numFmt: '#,##0.00' }); xlCell(ws, r, 9, 9, '', { fill: XL.blue, box: true });
        ws.getRow(r).height = 22; r++;
        xlCell(ws, r, 1, n, `إجمالي عدد الموافقات في المطالبة: ${M.t.count}`, { size: 9, color: 'FF555555' }); r++;
        ws.getRow(r).addPageBreak();                          // the next cover starts on a new printed page
        return r + 2;
    }
    function xlSummarySheet(wb, X, ctx, M) {
        const ws = xlSheet(wb, X, 'الملخص', SUM_XL_W, false), n = SUM_XL_W.length;
        let r = xlBanner(ws, X, SUM_XL_W, 1, n);
        xlCell(ws, r, 1, n, 'الغطاء الرئيسي للمطالبة المالية', { color: XL.navy, size: 18, bold: true, bottom: XL.gold }); ws.getRow(r).height = 34; r++;
        xlCell(ws, r, 1, n, 'INSURANCE CLAIM — MAIN COVER', { color: 'FF6B7280', size: 10 }); r += 2;
        xlCell(ws, r, 1, n, 'اسم المطالبة · Claim Name', { color: 'FF475569', size: 10, fill: 'FFEEF3F8', box: true }); r++;
        xlCell(ws, r, 1, n, M.nameCell, { color: 'FF1F2D3D', size: 26, bold: true, fill: 'FFEEF3F8', box: true }); ws.getRow(r).height = 48; r += 2;
        const row = (label, val, o) => { o = o || {}; xlCell(ws, r, 1, 2, label, { bold: true, align: 'right', box: true, size: o.size || 12, fill: o.fill }); xlCell(ws, r, 3, 4, val, { bold: !!o.bold, box: true, size: o.size || 12, numFmt: typeof val === 'number' && !o.int ? '#,##0.00 "ج.م"' : undefined, fill: o.fill }); ws.getRow(r).height = o.h || 26; r++; };
        row('تاريخ الطباعة', M.pds); row('الفترة', M.period || '-');
        row('عدد الموافقات', M.t.count, { int: true }); row('عدد الأغطية', M.t.covers, { int: true });
        row('إجمالي القيمة قبل الخصم', M.t.gross, { bold: true }); row(`قيمة الخصم (${_pct}% على الفئات الخاضعة للخصم)`, M.t.disc, { bold: true });
        row('إجمالي القيمة بعد الخصم', M.t.net, { bold: true, size: 16, fill: XL.green, h: 36 });
        return ws;
    }
    function xlBreakdownSheet(wb, X, M) {
        const ws = xlSheet(wb, X, 'تفصيل الأغطية', BR_W, false), n = BR_W.length;
        let r = xlBanner(ws, X, BR_W, 1, n);
        xlCell(ws, r, 1, n, `تفصيل أغطية المطالبة — ${M.nameCell}`, { color: XL.navy, size: 15, bold: true, bottom: XL.gold }); ws.getRow(r).height = 30; r += 2;
        BR_HEAD.forEach((h, i) => { const cell = ws.getCell(r, i + 1); cell.value = h; cell.font = { name: 'Arial', size: 10, bold: true, color: { argb: 'FFFFFFFF' } }; cell.fill = xlFill(XL.navy); cell.border = xlBox; cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true, readingOrder: 'rtl' }; });
        ws.getRow(r).height = 26; const headRow = r; r++;
        M.breakdown.forEach((b, i) => {
            const vals = [b.idx, b.desc, b.count, b.gross, b.net];
            vals.forEach((v, k) => {
                const cell = ws.getCell(r, k + 1); cell.value = v; cell.font = { name: 'Arial', size: 10 }; cell.border = xlBox;
                if (i % 2) cell.fill = xlFill(XL.zebra);
                cell.alignment = { horizontal: k === 1 ? 'right' : 'center', vertical: 'middle', wrapText: true, readingOrder: 'rtl' };
                if (k >= 3) cell.numFmt = '#,##0.00';
            });
            ws.getRow(r).height = Math.max(20, Math.ceil(b.desc.length / 68) * 15 + 4); r++;
        });
        xlCell(ws, r, 1, 2, `الإجمالي (${M.breakdown.length} غطاء)`, { fill: XL.green, bold: true, box: true, align: 'left', size: 11 });
        xlCell(ws, r, 3, 3, M.t.count, { fill: XL.green, bold: true, box: true, size: 11 });
        xlCell(ws, r, 4, 4, M.t.gross, { fill: XL.green, bold: true, box: true, size: 11, numFmt: '#,##0.00' });
        xlCell(ws, r, 5, 5, M.t.net, { fill: XL.green, bold: true, box: true, size: 11, numFmt: '#,##0.00' }); ws.getRow(r).height = 24;
        ws.views = [{ rightToLeft: true, showGridLines: false, state: 'frozen', ySplit: headRow }];
        return ws;
    }
    // fallback when ExcelJS cannot be loaded: an Excel-readable HTML file with the same structure (logo + one heading per cover)
    async function coversXlsHtml(ctx, M) {
        const logo = await logoDataUrl(), e = esc, f = v => U.round2(U.num(v)).toLocaleString('en-US', { minimumFractionDigits: 2 });
        const head = t => `<table border="0" width="100%"><tr><td colspan="9" style="background:#2c3e50;color:#fff;text-align:center;font-weight:bold">Goustave Roussy International Egypt</td></tr>`
            + `<tr><td colspan="9" style="background:#f8f9fa;text-align:center;height:60px">${logo ? `<img src="${logo}" height="50">` : ''}</td></tr>`
            + `<tr><td colspan="9" style="text-align:center;font-size:16pt;font-weight:bold;color:#2c3e50;border-bottom:3px solid #b8860b">${e(t)}</td></tr></table>`;
        const txt = 'style="mso-number-format:\'\\@\';border:1px solid #bbb;text-align:center"';
        let h = `<html dir="rtl"><head><meta charset="UTF-8"></head><body>${head('الغطاء الرئيسي للمطالبة المالية')}<table border="1"><tr><td>اسم المطالبة</td><td>${e(M.nameCell)}</td></tr><tr><td>تاريخ الطباعة</td><td>${M.pds}</td></tr><tr><td>عدد الموافقات</td><td>${M.t.count}</td></tr><tr><td>عدد الأغطية</td><td>${M.t.covers}</td></tr><tr><td>قبل الخصم</td><td>${f(M.t.gross)}</td></tr><tr><td>الخصم</td><td>${f(M.t.disc)}</td></tr><tr><td>بعد الخصم</td><td>${f(M.t.net)}</td></tr></table><br>`;
        h += `${head('تفصيل أغطية المطالبة')}<table border="1"><tr>${BR_HEAD.map(x => `<th style="background:#2c3e50;color:#fff">${x}</th>`).join('')}</tr>${M.breakdown.map(b => `<tr><td ${txt}>${b.idx}</td><td>${e(b.desc)}</td><td>${b.count}</td><td>${f(b.gross)}</td><td>${f(b.net)}</td></tr>`).join('')}</table><br>`;
        M.covers.forEach(c => {
            h += `${head('غطاء مطالبة مالية - Claim Cover Letter')}<table border="1"><tr><td colspan="5">رقم المطالبة: ${e(M.nameCell)}</td><td colspan="4">الغطاء: ${c.idx}</td></tr><tr><td colspan="5">قانون الانتفاع: ${e(c.law)}</td><td colspan="4">الفرع: ${e(c.branch)}</td></tr><tr>${COVER_XL_HEAD.map(x => `<th style="background:#f2f2f2">${x}</th>`).join('')}</tr>`
                + c.rows.map((a, i) => `<tr>${coverApprovalRow(a, i).map((v, k) => `<td ${txt}>${e(k === 7 ? f(v) : v)}</td>`).join('')}</tr>`).join('')
                + `<tr style="background:#e8f4f8;font-weight:bold"><td colspan="7">إجمالي هذا الغطاء (${c.rows.length} فاتورة)</td><td>${f(c.rows.reduce((s, a) => s + U.num(a.net_total), 0))}</td><td></td></tr></table><br style="page-break-before:always">`;
        });
        return h + '</body></html>';
    }
    async function exportCoversExcel(ctx) {
        if (!ctx || !Array.isArray(ctx.approvals) || !ctx.approvals.length) { window.showToast('لا توجد موافقات لتصدير أغطيتها', 'error'); return false; }
        const M = coversMeta(ctx);
        try {
            await loadScriptOnce('https://cdnjs.cloudflare.com/ajax/libs/exceljs/4.4.0/exceljs.min.js', () => !!window.ExcelJS);
            const wb = new window.ExcelJS.Workbook(); wb.creator = 'Goustave Roussy International Egypt'; wb.created = new Date();
            const logo = await logoImageInfo(), X = { logo, imgId: null, used: new Set() };
            if (logo) X.imgId = wb.addImage({ base64: logo.url, extension: logo.ext });
            xlSummarySheet(wb, X, ctx, M);
            xlBreakdownSheet(wb, X, M);
            const wsAll = xlSheet(wb, X, 'كل الأغطية', COVER_XL_W, true); let r = 1;
            M.covers.forEach(c => { r = xlCoverBlock(wsAll, X, r, c, M); });
            if (XL_SHEET_PER_COVER) M.covers.forEach(c => { const ws = xlSheet(wb, X, `${c.idx}-${c.law}-${c.branch}`, COVER_XL_W, true); xlCoverBlock(ws, X, 1, c, M); });   // v23: off — only the 3 shared sheets
            const bytes = await wb.xlsx.writeBuffer();
            downloadBytes(bytes, M.file + '.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
            window.showToast(`تم حفظ أغطية المطالبة ${ctx.claimNumber} كملف Excel (${M.covers.length} غطاء)`, 'success');
            return true;
        } catch (e) {
            console.warn('ExcelJS unavailable — saving an Excel-readable .xls instead', e);
            try {
                downloadBytes('\ufeff' + await coversXlsHtml(ctx, M), M.file + '.xls', 'application/vnd.ms-excel');
                window.showToast('تعذر تحميل مكتبة Excel — حُفظ ملف .xls بنفس التنظيم (قد يطلب Excel تأكيد فتحه)', 'info');
                return true;
            } catch (e2) { console.error('covers excel', e2); window.showToast('تعذر إنشاء ملف Excel: ' + U.errMsg(e2), 'error'); return false; }
        }
    }
    window.exportClaimCoversExcel = exportCoversExcel;

    // The reprint options window — the same choices the claims screen offers when a claim is printed, plus the output format.
    // ctx = the claim as it was printed first (its own options are the defaults). Resolves null when cancelled.
    function askReprintOptions(ctx, claimNumber) {
        return new Promise(resolve => {
            $('reprintOptsOv')?.remove();
            const ov = document.createElement('div'); ov.id = 'reprintOptsOv';
            ov.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:9999;display:flex;align-items:center;justify-content:center;padding:16px';
            const ck = (id, label, on) => `<label class="flex items-start gap-2 p-2 border rounded-lg cursor-pointer"><input type="checkbox" id="${id}" ${on ? 'checked' : ''} class="mt-1"><span class="text-sm">${label}</span></label>`;
            const ty = ctx.claimType || 'both';
            ov.innerHTML = `<div dir="rtl" class="bg-white rounded-2xl shadow-xl w-full max-w-xl p-5 space-y-3 max-h-full overflow-auto">
                <h3 class="text-lg font-extrabold">إعادة طباعة المطالبة <span dir="ltr">${esc(claimNumber)}</span></h3>
                <p class="text-xs text-gray-600">المحتوى هو نفسه المحفوظ للمطالبة؛ الخيارات تحدد فقط ما يُطبع منه وصيغة الإخراج. الأغطية والغطاء الرئيسي (صفحتان: الإجماليات + تفصيل كل غطاء) يمكن تصديرها PDF أو Excel.</p>
                <div><label class="block text-xs font-bold mb-1" for="rpType">نوع المطالبة</label><select id="rpType" class="w-full p-2 border rounded-lg">
                    ${[['both', 'كلا الفاتورتين (Detailed + Final)'], ['detailed', 'تفصيلية فقط (Detailed Invoice)'], ['final', 'نهائية فقط (Final Invoice)'], ['report', 'التقارير الطبية فقط']].map(([v, t]) => `<option value="${v}" ${v === ty ? 'selected' : ''}>${t}</option>`).join('')}</select></div>
                ${ck('rpReport', '<b>إرفاق التقرير الطبي</b> لكل موافقة', ctx.withReport !== false)}
                ${ck('rpSign', '<b>توقيع وختم المطالبة</b> (بحبر أزرق)', ctx.sign !== false)}
                ${ck('rpMain', '<b>الغطاء الرئيسي للمطالبة</b> — صفحة الإجماليات + صفحة تفصيل الأغطية (سطر لكل غطاء)', !!ctx.mainCover)}
                ${ck('rpCovers', '<b>الأغطية فقط</b> — بدون الفواتير ولا التقارير الطبية', !!ctx.coversOnly)}
                <div class="p-2 border rounded-lg bg-green-50 space-y-1"><div class="text-xs font-bold">صيغة الإخراج</div>
                    <label class="flex items-center gap-2 text-sm"><input type="radio" name="rpOut" value="print" checked> طباعة / PDF (أجزاء الطباعة)</label>
                    <label class="flex items-center gap-2 text-sm"><input type="radio" name="rpOut" value="xlsx"> Excel — الأغطية + تفصيل الأغطية (ملف .xlsx)</label>
                    <label class="flex items-center gap-2 text-sm"><input type="radio" name="rpOut" value="both"> الاثنان معًا</label></div>
                <div class="flex gap-2 justify-end"><button type="button" id="rpCancel" class="px-4 py-2 rounded-lg border">إلغاء</button><button type="button" id="rpOk" class="px-5 py-2 rounded-lg bg-emerald-600 text-white font-bold">متابعة</button></div></div>`;
            document.body.appendChild(ov);
            const done = v => { ov.remove(); resolve(v); };
            ov.querySelector('#rpCancel').onclick = () => done(null);
            ov.addEventListener('click', e => { if (e.target === ov) done(null); });
            ov.querySelector('#rpOk').onclick = () => {
                const claimType = ov.querySelector('#rpType').value, coversOnly = ov.querySelector('#rpCovers').checked;
                done({ output: ov.querySelector('input[name="rpOut"]:checked').value,
                    print: { claimType, coversOnly, mainCover: ov.querySelector('#rpMain').checked, sign: ov.querySelector('#rpSign').checked, withReport: !coversOnly && (claimType === 'report' || ov.querySelector('#rpReport').checked) } });
            };
        });
    }

    // Reprint a real claim: the frozen copy when there is one (exact), otherwise the flagged rebuild. Always through the print center (no pop-up window).
    // opt = { canFreeze: bool (show «حفظ كنسخة أصلية» on a rebuilt claim), options: print options for a rebuild,
    //         askOptions: true → the options window (type / report / signatures / main cover / covers only / PDF or Excel),
    //         format: 'xlsx' → download the covers as Excel instead of opening the print center · coversOnly: true → print center with the covers only (PDF / print) }
    // v30 — a reprint must be complete too: ONLY blank values are filled (the stored frozen copy is not changed)
    async function completeForReprint(list) {
        list.forEach(a => { if (!a.insurance_number || a.insurance_number === '-') a.insurance_number = insOf({ national_id: a.patient_national_id }); });
        const gaps = list.filter(a => !a.usufruct_law || !cleanName(a.diagnosis));
        if (gaps.length) {
            const now = {}; (await fetchApprovalRows(gaps.map(a => a.id))).forEach(r => { now[r.id] = r; });
            gaps.forEach(a => { const r = now[a.id]; if (!r) return; if (!a.usufruct_law) a.usufruct_law = r.usufruct_law || ''; if (!cleanName(a.diagnosis)) a.diagnosis = dxOf(r.diagnosis); });
        }
        const still = list.filter(incomplete);
        if (!still.length) return true;
        const lines = still.slice(0, 10).map(a => `• ${a.patient_name} (${a.approval_number}): ${missingFields(a).join('، ')}`).join('\n');
        alert(`لا يمكن إعادة الطباعة — بيانات ناقصة في ${still.length} موافقة:\n${lines}${still.length > 10 ? '\n…' : ''}\n\nأكملها في قاعدة البيانات ثم أعد الطباعة.`);
        return false;
    }

    async function reprintClaimById(claimId, claimNumber, opt) {
        opt = opt || {};
        if (claimId == null || claimId === '') { window.showToast('معرّف المطالبة غير معروف', 'error'); return; }
        window.showToast('جاري تحميل المطالبة...', 'info');
        try {
            let ctx;
            const saved = await loadClaimSnapshot(claimId);
            if (saved) {
                ctx = { ...saved.snap, claimIndex: saved.snap.claimIndex != null ? saved.snap.claimIndex : claimId };
                delete ctx.v;
                ctx.snapshotInfo = { savedAt: saved.created_at };
            } else {
                if (!confirm(`المطالبة ${claimNumber || ''} أُنشئت قبل تفعيل حفظ نسخة الطباعة، فلا توجد منها نسخة طبق الأصل.\n\nسيتم إعادة بنائها من البيانات الحالية (تاريخ الطباعة والمستخدم والفترة وترتيب الفواتير مأخوذة من سجل المطالبة)، وقد تختلف عن الطباعة الأولى إذا تغيّرت البيانات بعدها.\n\nهل تريد المتابعة؟`)) return;
                ctx = await rebuildClaimFromDb(claimId, claimNumber, { ...DEFAULT_PRINT_OPTIONS, ...(opt.options || {}), ...(opt.coversOnly ? { coversOnly: true } : {}) });
                ctx.canFreeze = !!opt.canFreeze;
            }
            if (!(await completeForReprint(ctx.approvals))) return;
            let output = opt.output || (opt.format === 'xlsx' ? 'xlsx' : 'print');
            if (opt.override) Object.assign(ctx, opt.override);                 // v23: options chosen in the printing center win over the saved ones
            if (opt.askOptions) {
                const o = await askReprintOptions(ctx, claimNumber);
                if (!o) return;
                Object.assign(ctx, o.print); output = o.output;
            }
            if (opt.coversOnly) ctx.coversOnly = true;
            if (output === 'coverspdf') { await coversOnlyPdf(ctx); return; }
            if (output === 'xlsx' || output === 'both') await exportCoversExcel(ctx);
            if (output !== 'xlsx') await openPrintCenter(ctx);
        } catch (e) { console.error('reprint claim', e); window.showToast('تعذر تجهيز المطالبة: ' + U.errMsg(e), 'error'); }
    }
    window.reprintClaimSnapshot = reprintClaimById;

    // the name box of the claims screen — same behaviour, found by claim name
    async function reprintExistingClaim() {
        const no = String($('reprintClaimNo')?.value || '').trim();
        if (!no) { window.showToast('اكتب اسم المطالبة (مثال: NOV-2026)', 'error'); return; }
        const headers = window.getHeaders ? window.getHeaders() : {};
        try {
            const cr = await axios.get(`${SUPABASE_URL}/rest/v1/financial_claims?select=id,claim_number&claim_number=eq.${encodeURIComponent(no)}`, { headers });
            if (!(cr.data || []).length) { window.showToast('لا توجد مطالبة بهذا الاسم', 'error'); return; }
            if (cr.data.length > 1) { window.showToast('يوجد أكثر من مطالبة بهذا الاسم — اكتب الاسم الكامل (مثال NOV-2026-2)', 'error'); return; }
            await reprintClaimById(cr.data[0].id, cr.data[0].claim_number, { options: uiPrintOptions(), askOptions: true });
        } catch (e) { console.error('reprint claim', e); window.showToast('تعذر تجهيز المطالبة: ' + U.errMsg(e), 'error'); }
    }
    window.reprintExistingClaim = reprintExistingClaim;

    // ═══════════════════════════════════════════════════════════════════════════
    // v23 — PRINTING CENTER TAB («مركز الطباعة») — current claim or any previous claim, one set of print options
    // ═══════════════════════════════════════════════════════════════════════════
    let _pcOpt = null;                                       // options only the printing center sets (noCovers) — read by generateClaim for the current claim
    const PCT = { claims: [], snaps: new Set(), sel: null, loaded: false, loading: false };
    function pctSrc() { return document.querySelector('input[name="pctSrc"]:checked')?.value || 'prev'; }
    function pctOptions() {
        const only = $('pctCoversOnly')?.checked === true;                       // v27: explicit «covers only»
        const inv = only ? 'none' : $('pctInv').value, report = !only && $('pctReport').checked, visit = !only && $('pctVisit').checked, visitOther = visit, stay = !only && $('pctStay').checked,
            covers = only || $('pctCovers').checked, main = $('pctMain').checked, sign = $('pctSign').checked, excel = $('pctExcel').checked;
        const claimType = inv === 'none' ? (report ? 'report' : 'none') : inv;
        return { inv, report, covers, main, sign, excel, only,
            printable: inv !== 'none' || report || visit || stay || covers || main,
            ctxOpts: { claimType, withReport: report, sign, coversOnly: only || (inv === 'none' && !report && !visit && !stay && covers), mainCover: main, noCovers: !covers, visitInv: visit, visitOther, stayBills: stay } };
    }
    // v27: covers of the chosen claim → ONE PDF (previous claim: from its saved copy · current claim: a trial run that registers nothing)
    async function pctRunCoversPdf() {
        const o = pctOptions();
        if (pctSrc() === 'cur') {
            if (!selectedApprovalIds.size) { window.showToast('حدّد الموافقات من تبويب الإنشاء أولًا', 'error'); return; }
            $('claimSign').checked = o.sign; $('claimCoversOnly').checked = true; $('claimMainCover').checked = o.main;
            _pcOpt = { noCovers: false, visitInv: false, visitOther: false, stayBills: false, forceCenter: true, coversPdf: true };
            try { await generateClaim(true); } finally { _pcOpt = null; }
            return;
        }
        if (!PCT.sel) { window.showToast('اختر مطالبة من القائمة', 'error'); return; }
        const c = PCT.claims.find(x => String(x.id) === String(PCT.sel)); if (!c) return;
        await reprintClaimById(c.id, c.claim_number, { options: { ...o.ctxOpts, coversOnly: true }, override: { ...o.ctxOpts, coversOnly: true, noCovers: false }, output: 'coverspdf' });
    }
    function pctShowTab(tab) {
        $('claimsTabCreate')?.classList.toggle('hidden', tab !== 'create');
        $('claimsTabPrint')?.classList.toggle('hidden', tab !== 'print');
        document.querySelectorAll('#claimsTabBar [data-claims-tab]').forEach(b => {
            const on = b.dataset.claimsTab === tab;
            b.className = 'px-5 py-2.5 rounded-xl font-bold ' + (on ? 'bg-indigo-600 text-white' : 'bg-white border text-gray-700');
        });
        if (tab === 'print') { pctSyncSource(); if (!PCT.loaded && !PCT.loading) pctLoadClaims(); }
    }
    function pctSyncSource() {
        const cur = pctSrc() === 'cur';
        $('pctPrevBox')?.classList.toggle('hidden', cur);
        $('pctRunPrev')?.classList.toggle('hidden', cur);
        $('pctFixSerials')?.classList.toggle('hidden', cur); $('pctFixBranches')?.classList.toggle('hidden', cur);
        $('pctRunPreview')?.classList.toggle('hidden', !cur);
        $('pctRunCur')?.classList.toggle('hidden', !cur);
        const n = selectedApprovalIds.size;
        if ($('pctCurInfo')) $('pctCurInfo').textContent = n ? `${n} موافقة محددة` : 'لا توجد موافقات محددة — حدّدها من تبويب الإنشاء';
    }
    async function pctLoadClaims() {
        PCT.loading = true; const msg = $('pctPrevMsg'); if (msg) msg.textContent = 'جاري تحميل المطالبات…';
        const headers = window.getHeaders ? window.getHeaders() : {};
        try {
            const r = await axios.get(`${SUPABASE_URL}/rest/v1/financial_claims?select=*&order=id.desc&limit=500`, { headers });
            PCT.claims = r.data || [];
            try { const sr = await axios.get(`${SUPABASE_URL}/rest/v1/${SNAP_TABLE}?select=claim_id&limit=5000`, { headers }); PCT.snaps = new Set((sr.data || []).map(x => String(x.claim_id))); }
            catch (e) { PCT.snaps = new Set(); }
            PCT.loaded = true; if (msg) msg.textContent = `${PCT.claims.length} مطالبة`;
            pctRenderList();
        } catch (e) { console.error('print center claims', e); if (msg) msg.textContent = ''; window.showToast('تعذر تحميل قائمة المطالبات: ' + U.errMsg(e), 'error'); }
        finally { PCT.loading = false; }
    }
    function pctRenderList() {
        const box = $('pctList'); if (!box) return;
        const q = String($('pctFilter')?.value || '').trim().toLowerCase();
        const rows = PCT.claims.filter(c => !q || String(c.claim_number || '').toLowerCase().includes(q) || String(c.id) === q);
        const d10 = v => String(v || '').slice(0, 10);
        const gross = c => { const k = ['gross', 'total_value', 'total_gross', 'total_amount'].find(x => c[x] != null); return k ? fmt(c[k]) : ''; };
        if (!rows.length) { box.innerHTML = '<div class="p-4 text-center text-gray-400 text-sm">لا توجد مطالبات مطابقة</div>'; return; }
        box.innerHTML = `<table class="w-full text-sm"><thead class="bg-gray-50 sticky top-0"><tr><th class="p-2"></th><th class="p-2 text-right">الاسم</th><th class="p-2">Index</th><th class="p-2">تاريخ الإنشاء</th><th class="p-2">الفترة</th><th class="p-2">القيمة</th><th class="p-2">النسخة</th></tr></thead><tbody>${rows.map(c => {
            const snap = PCT.snaps.has(String(c.id));
            return `<tr class="border-t ${String(PCT.sel) === String(c.id) ? 'bg-emerald-50' : ''}"><td class="p-2"><input type="radio" name="pctClaim" value="${esc(c.id)}" ${String(PCT.sel) === String(c.id) ? 'checked' : ''}></td>
                <td class="p-2 text-right font-bold" dir="ltr">${esc(c.claim_number || '')}</td><td class="p-2 text-center">${esc(c.id)}</td><td class="p-2 text-center">${esc(dmy(c.generated_at || c.created_at) || '')}</td>
                <td class="p-2 text-center text-xs">${esc(dmy(c.date_from) && d10(c.date_from) !== OPEN_FROM_DATE ? dmy(c.date_from) : '…')} → ${esc(dmy(c.date_to) || '…')}</td><td class="p-2 text-center">${gross(c)}</td>
                <td class="p-2 text-center text-xs">${snap ? '<span style="color:#047857">✔ أصلية</span>' : '<span style="color:#b45309">⚠ إعادة بناء</span>'}</td></tr>`;
        }).join('')}</tbody></table>`;
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // v28 — FIX MISSING FINAL-INVOICE NUMBERS («-») AND SAVE A CORRECTED COPY (hi_claim_snapshot_revisions, sql/hi_claim_snapshot_revisions.sql)
    //   The number printed on a final bill / in the covers «رقم الفاتورة» is the serial allocated to that approval when the claim was created (final_invoices, claim_id + approval_id).
    //   «-» means that the copy / rebuild being printed did not find that serial. This tool reads the serials from final_invoices, puts them into the claim's saved copy (or the rebuild) and stores the result
    //   as a NEW revision. The original frozen copy is never touched; every later reprint uses the newest revision.
    // ═══════════════════════════════════════════════════════════════════════════
    const REV_TABLE = 'hi_claim_snapshot_revisions';
    const noSerial = v => v == null || String(v).trim() === '' || String(v).trim() === '-';
    async function pctSerialsFromDb(claimId, headers) {
        // the API returns at most 1000 rows per request (a claim can have more approvals than that) → read every page
        const rows = await window.fetchAllPages(`${SUPABASE_URL}/rest/v1/final_invoices?select=*&claim_id=eq.${encodeURIComponent(claimId)}&order=id.asc`, headers);
        if (!rows.length) return { map: {}, col: null, rows: 0 };
        const known = ['serial', 'serial_number', 'invoice_serial', 'final_serial', 'invoice_number', 'number'];
        const skip = /^(id|approval_id|claim_id|patient_id|created_at|updated_at|created_by)$/i;
        let col = known.find(c => rows.some(x => !noSerial(x[c])));
        if (!col) col = Object.keys(rows[0]).find(c => !skip.test(c) && /serial|invoice|number|no$/i.test(c) && rows.some(x => !noSerial(x[c])));
        const map = {}; if (col) rows.forEach(x => { if (!noSerial(x[col])) map[x.approval_id] = x[col]; });
        return { map, col, rows: rows.length };
    }
    async function saveClaimRevision(ctx, reason) {
        try {
            const headers = window.getHeaders ? window.getHeaders() : {};
            const last = await axios.get(`${SUPABASE_URL}/rest/v1/${REV_TABLE}?select=rev&claim_id=eq.${encodeURIComponent(ctx.claimIndex)}&order=rev.desc&limit=1`, { headers });
            const rev = (Number(last.data?.[0]?.rev) || 0) + 1;
            const json = JSON.stringify(snapshotOf(ctx));
            let encoding = 'json', payload = json;
            if (typeof CompressionStream === 'function') { try { payload = _b64(await _gzip(json)); encoding = 'gzip-b64'; } catch (e) { payload = json; encoding = 'json'; } }
            await axios.post(`${SUPABASE_URL}/rest/v1/${REV_TABLE}`, { claim_id: ctx.claimIndex, rev, version: SNAP_VERSION, encoding, payload, approvals_count: ctx.approvals.length, size_bytes: json.length, printed_at: ctx.printedAt || null, reason: reason || null },
                { headers: { ...headers, 'Content-Type': 'application/json', Prefer: 'return=minimal' } });
            return { ok: true, rev };
        } catch (e) {
            console.error('claim revision not saved', e);
            return { ok: false, message: isNoSnapTable(e) ? 'نفّذ ملف hi_claim_snapshot_revisions.sql في قاعدة البيانات أولًا.' : U.errMsg(e) };
        }
    }
    async function fixClaimSerials(claimId, claimNumber) {
        const headers = window.getHeaders ? window.getHeaders() : {};
        window.showToast('جاري فحص أرقام الفواتير النهائية...', 'info');
        let ctx, from;
        const saved = await loadClaimSnapshot(claimId);
        if (saved) { ctx = { ...saved.snap, claimIndex: saved.snap.claimIndex != null ? saved.snap.claimIndex : claimId }; delete ctx.v; from = 'النسخة المحفوظة'; }
        else {
            if (!confirm(`المطالبة ${claimNumber || ''} ليس لها نسخة محفوظة، وسيُعاد بناؤها من البيانات الحالية ثم تُحفظ نسخة مصححة منها. متابعة؟`)) return;
            ctx = await rebuildClaimFromDb(claimId, claimNumber, { ...DEFAULT_PRINT_OPTIONS }); from = 'إعادة بناء من البيانات الحالية';
        }
        const miss = ctx.approvals.filter(a => noSerial(a.final_serial));
        if (!miss.length) { window.showToast(`كل الفواتير النهائية (${ctx.approvals.length}) مرقّمة بالفعل — لا يلزم تصحيح`, 'success'); return; }
        const { map, col, rows } = await pctSerialsFromDb(claimId, headers);
        let fixed = 0;
        miss.forEach(a => { const v = map[a.id]; if (!noSerial(v)) { a.final_serial = v; fixed++; } });
        const still = miss.filter(a => noSerial(a.final_serial));
        const list = still.slice(0, 15).map(a => `${a.approval_number} — ${a.patient_name}`).join('\n');
        if (!fixed) { alert(`لم يُعثر على أي رقم فاتورة نهائية مسجّل لهذه الموافقات (${miss.length}) في جدول final_invoices لهذه المطالبة (صفوف الجدول: ${rows}${col ? ' · عمود الرقم: ' + col : ' · لم يُعرف عمود الرقم'}).\n\nلم يُحفظ شيء.\n${list}`); return; }
        if (still.length && !confirm(`تم العثور على أرقام ${fixed} فاتورة من أصل ${miss.length}، وسيبقى ${still.length} بدون رقم لأنه غير مسجّل في final_invoices:\n${list}\n\nهل تريد حفظ نسخة مصححة جزئيًا؟`)) return;
        if (!still.length && !confirm(`تم العثور على أرقام كل الفواتير الناقصة (${fixed}) من العمود «${col}». سيُحفظ نسخة مصححة جديدة (المصدر: ${from}) ولا تُمس النسخة الأصلية. متابعة؟`)) return;
        if (!still.length && ctx.approvals.every(a => !noSerial(a.final_serial)) && !saved) ctx.approvals.sort((a, b) => Number(a.final_serial) - Number(b.final_serial));
        const res = await saveClaimRevision(ctx, `تصحيح أرقام الفواتير النهائية: ${fixed} رقم (${from})`);
        if (res.ok) { window.showToast(`تم حفظ النسخة المصححة رقم ${res.rev} — كل إعادة طباعة من الآن تخرج بالأرقام الجديدة${still.length ? ` (بقي ${still.length} بدون رقم)` : ''}`, 'success'); PCT.loaded = false; pctLoadClaims(); }
        else window.showToast(res.message || 'تعذر حفظ النسخة المصححة', 'error');
    }
    async function pctFixSerials() {
        if (!PCT.sel) { window.showToast('اختر مطالبة من القائمة', 'error'); return; }
        const c = PCT.claims.find(x => String(x.id) === String(PCT.sel)); if (!c) return;
        await fixClaimSerials(c.id, c.claim_number);
    }

    // a saved claim prints from its frozen copy: copy the CURRENT approvals.branch into a new revision (dates, serials, order and values stay as they are)
    async function pctFixBranches() {
        const c = PCT.sel && PCT.claims.find(x => String(x.id) === String(PCT.sel));
        if (!c) { window.showToast('اختر مطالبة من القائمة', 'error'); return; }
        const saved = await loadClaimSnapshot(c.id);
        if (!saved) { window.showToast('هذه المطالبة ليس لها نسخة محفوظة — إعادة طباعتها تقرأ الفروع الحالية مباشرة', 'info'); return; }
        const ctx = { ...saved.snap, claimIndex: saved.snap.claimIndex != null ? saved.snap.claimIndex : c.id }; delete ctx.v;
        const now = {}; (await fetchApprovalRows(ctx.approvals.map(a => a.id))).forEach(r => { now[r.id] = r; });
        if (!BR_READY) throw new Error('تعذر قراءة عمود الفرع');
        let changed = 0;
        ctx.approvals.forEach(a => {
            const r = now[a.id]; if (!r || !r.branch) return;
            const br = branchOf(r.branch);
            if (br !== branchOf(a.branch)) { a.branch = br; changed++; }
        });
        if (!changed) { window.showToast('فروع النسخة المحفوظة مطابقة لقاعدة البيانات — لا يلزم تحديث', 'success'); return; }
        if (!confirm(`المطالبة ${c.claim_number || ''}: سيتغير فرع ${changed} موافقة من ${ctx.approvals.length}. ستُحفظ نسخة مصححة جديدة ولا تُمس الأصلية. متابعة؟`)) return;
        const res = await saveClaimRevision(ctx, `تحديث الفروع: ${changed} موافقة`);
        if (!res.ok) { window.showToast(res.message || 'تعذر حفظ النسخة المصححة', 'error'); return; }
        window.showToast(`تم حفظ النسخة المصححة رقم ${res.rev} — أعد طباعة الأغطية الآن`, 'success'); PCT.loaded = false; pctLoadClaims();
    }
    async function pctRunPrevious() {
        const o = pctOptions();
        if (!PCT.sel) { window.showToast('اختر مطالبة من القائمة', 'error'); return; }
        if (!o.printable && !o.excel) { window.showToast('حدّد ما تريد طباعته أو تصديره', 'error'); return; }
        const c = PCT.claims.find(x => String(x.id) === String(PCT.sel)); if (!c) return;
        _hioWanted = $('pctHio')?.checked === true && !o.only;
        try { await reprintClaimById(c.id, c.claim_number, { options: o.ctxOpts, override: o.ctxOpts, canFreeze: true, output: o.printable ? (o.excel ? 'both' : 'print') : 'xlsx' }); }
        finally { _hioWanted = false; }
    }
    // current claim: the options are copied into the first tab's own controls, then the normal preview / create flow runs (nothing else changes)
    function pctRunCurrent(preview) {
        const o = pctOptions();
        if (!o.printable) { window.showToast('للمطالبة الحالية اختر عنصرًا واحدًا على الأقل للطباعة (الـ Excel وحده غير كافٍ)', 'error'); return; }
        $('claimType').value = o.ctxOpts.claimType;
        $('claimAttachReport').checked = o.report; $('claimSign').checked = o.sign;
        $('claimCoversOnly').checked = o.ctxOpts.coversOnly; $('claimMainCover').checked = o.main; $('claimCoversExcel').checked = o.excel;
        _pcOpt = { noCovers: !o.covers, visitInv: o.ctxOpts.visitInv, visitOther: o.ctxOpts.visitOther, stayBills: o.ctxOpts.stayBills, forceCenter: o.ctxOpts.coversOnly };
        _hioWanted = $('pctHio')?.checked === true && !o.only;
        if (_hioWanted) _pcOpt.forceCenter = true;
        const p = generateClaim(preview === true);       // called synchronously inside the click (pop-up rules)
        Promise.resolve(p).finally(() => { _pcOpt = null; _hioWanted = false; });
    }
    function wirePrintTab() {
        const sec = $('claimsSection'); if (!sec) return;
        sec.addEventListener('click', ev => {
            const t = ev.target.closest && ev.target.closest('[data-claims-tab]'); if (t) { pctShowTab(t.dataset.claimsTab); return; }
            const id = ev.target.id;
            if (id === 'pctReload') pctLoadClaims();
            else if (id === 'pctRunPrev') pctRunPrevious().catch(e => window.showToast('تعذر التجهيز: ' + U.errMsg(e), 'error'));
            else if (id === 'pctFixSerials') pctFixSerials().catch(e => window.showToast('تعذر التصحيح: ' + U.errMsg(e), 'error'));
            else if (id === 'pctFixBranches') pctFixBranches().catch(e => window.showToast('تعذر تحديث الفروع: ' + U.errMsg(e), 'error'));
            else if (id === 'pctRunPreview') pctRunCurrent(true);
            else if (id === 'pctRunCur') pctRunCurrent(false);
            else if (id === 'pctRunCoversPdf') pctRunCoversPdf().catch(e => window.showToast('تعذر التجهيز: ' + U.errMsg(e), 'error'));
        });
        sec.addEventListener('change', ev => {
            if (ev.target.name === 'pctSrc') pctSyncSource();
            else if (ev.target.name === 'pctClaim') { PCT.sel = ev.target.value; pctRenderList(); }
        });
        $('pctFilter')?.addEventListener('input', () => pctRenderList());
    }
    window.openClaimsPrintCenter = () => pctShowTab('print');

    // ═══ v15 — backfill of visit fees over ALL unclaimed purchases (same rules as the claim: one source of truth) ═══
    async function backfillVisitFees() {
        const headers = window.getHeaders ? window.getHeaders() : {};
        let ov = $('feeBackfill'); if (ov) ov.remove();
        ov = document.createElement('div'); ov.id = 'feeBackfill'; ov.dir = 'rtl';
        ov.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:9998;display:flex;align-items:center;justify-content:center;padding:16px';
        ov.innerHTML = '<div style="background:#fff;border-radius:16px;max-width:900px;width:100%;max-height:90vh;overflow:auto;padding:20px"><div id="fbBody">جاري قراءة الصرف غير المُطالَب به… قد يستغرق دقيقة</div></div>';
        document.body.appendChild(ov);
        const body = () => $('fbBody');
        let plans = [], unclassified = new Map();
        const compute = async (reload) => {
            if (reload || !plans.length) {
                if (reload !== 'keep') {
                    const url = () => `${SUPABASE_URL}/rest/v1/purchases?select=id,quantity,unit_price,service_date,approval_id,custom_item_name,custom_type_id,custom_type:service_types!custom_type_id(type_name),stay_from,stay_to,notes,${sib()}&is_refunded=not.is.true&claim_id=is.null&order=approval_id.asc,id.asc`;
                    const rows = await fetchPurchasesRetry(url, headers);
                    compute.rows = rows;
                }
            }
            const by = {}; compute.rows.forEach(p => (by[p.approval_id] = by[p.approval_id] || []).push(p));
            if (reload !== 'keep') { compute.apRows = await fetchApprovalRows(Object.keys(by)); _patientStays = await loadPatientStays(compute.apRows); compute.patientOf = {}; compute.apRows.forEach(a => { compute.patientOf[a.id] = a.patient_id; }); }
            plans = []; unclassified = new Map(); compute.conflicts = []; compute.nonMed = 0; compute.kindsN = { par: 0, oral: 0 };
            const inclNM = feeNonMed();
            Object.keys(by).forEach(id => {
                const pl = visitFeePlan(by[id], { extraStays: ((_patientStays[compute.patientOf?.[id]]) || []), includeNonMed: inclNM });
                (pl.conflicts || []).forEach(c => compute.conflicts.push({ approval_id: id, ...c })); compute.nonMed += pl.nonMedDays || 0;
                (pl.names || []).forEach(n => { if (n.src === 'default') { const k = norm(n.name); const o = unclassified.get(k) || { name: n.name, n: 0 }; o.n++; unclassified.set(k, o); } });
                if (pl.add.length || pl.removeIds.length) plans.push({ id: Number(id), fee_plan: pl });
            });
        };
        const render = () => {
            const add = plans.flatMap(p => p.fee_plan.add), n40 = add.filter(f => f.amount === 40).length, n75 = add.length - n40;
            const del = plans.reduce((n, p) => n + p.fee_plan.removeIds.length, 0), total = add.reduce((s, f) => s + f.amount, 0);
            body().innerHTML = `<h3 style="font-weight:800;font-size:18px;margin-bottom:8px">احتساب الكشف / الإشراف للصرف السابق</h3>
              <div style="line-height:2">موافقات ستتأثر: <b>${plans.length}</b> · كشف طبي (40): <b>${n40}</b> · إشراف طبي (75): <b>${n75}</b> · إجمالي المضاف: <b>${U.round2(total)} ج.م</b> · أسطر قديمة ستُستبدل/تُحذف: <b>${del}</b></div>
              <div style="line-height:1.9;font-size:13px;color:#334155">أيام عيادة خارجية بدون أدوية: <b>${compute.nonMed}</b> ${feeNonMed() ? '(محتسبة 40 — الخيار مفعَّل)' : '(لا تُضاف لها رسوم — فعّل الخيار في الصفحة لإضافتها)'} · أسطر أدخلها المستخدم يدويًا ضد التحذير: <b>${compute.conflicts.length}</b>${compute.conflicts.length ? ' — محفوظة كما هي، راجعها:<div dir="ltr" style="max-height:90px;overflow:auto;font-size:12px;color:#7c2d12">' + compute.conflicts.slice(0, 40).map(c => `approval ${esc(c.approval_id)} · ${esc(c.date)} · saved ${c.price} but visit needs ${c.want}${c.names.length ? ' (' + esc(c.names.slice(0, 3).join(', ')) + ')' : ''}`).join('<br>') + '</div>' : ''}</div>
              <div style="margin:10px 0;padding:10px;border-radius:10px;background:${unclassified.size ? '#fffbeb' : '#f0fdf4'};border:1px solid ${unclassified.size ? '#f59e0b' : '#10b981'}">
                ${unclassified.size ? `⚠ <b>${unclassified.size}</b> اسم دواء ليس في كتالوج الأسماء القياسية ولم تُعرف طريقته (احتُسب «فموي» افتراضيًا). راجعها: ما كان حقنًا يرفع الزيارة إلى 115 (كشف 40 + إشراف 75).` : '✔ كل الأدوية معروفة الطريقة (كتالوج / قاعدة).'}
                ${unclassified.size ? '<div style="margin-top:6px"><button type="button" id="fbReview" style="background:#d97706;color:#fff;border:0;border-radius:8px;padding:6px 12px;font-weight:700">مراجعة الأدوية غير المصنفة</button></div>' : ''}</div>
              <div style="display:flex;gap:8px;flex-wrap:wrap"><button type="button" id="fbApply" ${plans.length ? '' : 'disabled'} style="background:#059669;color:#fff;border:0;border-radius:8px;padding:8px 16px;font-weight:800">تطبيق الآن (يُسجَّل في الصرف)</button>
                <button type="button" id="fbClose" style="background:#e2e8f0;border:0;border-radius:8px;padding:8px 16px">إغلاق</button></div>
              <div id="fbMsg" style="margin-top:10px;font-size:13px"></div>`;
            $('fbClose').onclick = () => ov.remove();
            if ($('fbReview')) $('fbReview').onclick = review;
            $('fbApply').onclick = async () => {
                if (!confirm(`سيُسجَّل ${add.length} سطر (كشف/إشراف) على ${plans.length} موافقة، ويُحذف/يُستبدل ${del} سطر قديم. متابعة؟`)) return;
                $('fbApply').disabled = true;
                try {
                    const CH = 100; let done = 0, added = 0; const failed = [];
                    for (let i = 0; i < plans.length; i += CH) { const slice = plans.slice(i, i + CH); const r = await materializeVisitFees(slice, headers); added += r.added; failed.push(...r.failed); done += slice.length; $('fbMsg').textContent = `… ${done} / ${plans.length} موافقة — سُجّل ${added}${failed.length ? ' · مرفوض ' + failed.length : ''}`; }
                    plans = [];
                    const apOf = {}; (compute.apRows || []).forEach(a => { apOf[a.id] = a; });
                    const frows = failed.map(f => { const a = apOf[f.row.approval_id] || {}; return { approval_id: f.row.approval_id, approval_number: a.approval_number || '', issue_date: String(a.issue_date || '').slice(0, 10), expiry_date: String(a.expiry_date || '').slice(0, 10), visit_date: f.row.service_date, fee: f.row.custom_item_name, amount: f.row.unit_price, reason: f.error }; })
                        .sort((x, y) => String(x.approval_number).localeCompare(String(y.approval_number)) || String(x.visit_date).localeCompare(String(y.visit_date)));
                    $('fbMsg').innerHTML = `<b style="color:#047857">✔ تم تسجيل ${added} سطر كشف/إشراف. لن تتكرر عند إعادة التشغيل.</b>` + (frows.length
                        ? `<div style="margin-top:8px;padding:8px;border:1px solid #f59e0b;background:#fffbeb;border-radius:10px"><b style="color:#b45309">⚠ ${frows.length} رسم لم يُسجَّل (رفضته قاعدة البيانات) — تم تخطيها وتسجيل الباقي:</b>
                           <div style="max-height:200px;overflow:auto;margin-top:6px"><table dir="ltr" style="width:100%;font-size:12px;border-collapse:collapse"><tr style="background:#fef3c7"><th>approval</th><th>issue</th><th>visit date</th><th>fee</th><th>reason</th></tr>${frows.map(r => `<tr style="border-top:1px solid #fde68a"><td>${esc(r.approval_number || r.approval_id)}</td><td>${esc(r.issue_date)}</td><td>${esc(r.visit_date)}</td><td>${esc(r.fee)} ${esc(r.amount)}</td><td>${esc(r.reason)}</td></tr>`).join('')}</table></div>
                           <button type="button" id="fbFailCsv" style="margin-top:6px;background:#d97706;color:#fff;border:0;border-radius:8px;padding:6px 12px;font-weight:700">⬇ تنزيل تقرير الرسوم الفاشلة (CSV)</button></div>` : '');
                    if (frows.length) $('fbFailCsv').onclick = () => {
                        const cols = ['approval_id', 'approval_number', 'issue_date', 'expiry_date', 'visit_date', 'fee', 'amount', 'reason'], q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
                        downloadBytes('\ufeff' + [cols.join(',')].concat(frows.map(r => cols.map(c => q(r[c])).join(','))).join('\r\n'), `failed_visit_fees_${(U.localISODate ? U.localISODate() : '')}.csv`, 'text/csv;charset=utf-8');
                    };
                } catch (e) { console.error(e); $('fbMsg').innerHTML = '<b style="color:#b91c1c">تعذر التطبيق: ' + esc(U.errMsg(e)) + '</b> — أعد التشغيل، لن يتكرر ما سُجّل.'; $('fbApply').disabled = false; }
            };
        };
        const review = () => {
            const list = [...unclassified.entries()].sort((a, b) => b[1].n - a[1].n);
            body().innerHTML = `<h3 style="font-weight:800;font-size:18px">مراجعة الأدوية غير المصنفة (${list.length})</h3>
              <div style="font-size:13px;color:#475569;margin:6px 0">علّم ما هو <b>حقن / وريدي</b> فقط؛ الباقي يبقى فموي (40). يُحفظ اختيارك في جدول hi_med_route ويُطبَّق دائمًا على أي صرف قادم.</div>
              <div style="max-height:55vh;overflow:auto;border:1px solid #e2e8f0;border-radius:10px"><table style="width:100%;font-size:13px">${list.map(([k, o], i) => `<tr style="border-bottom:1px solid #f1f5f9"><td style="padding:4px 8px"><label><input type="checkbox" data-k="${esc(k)}"> حقن</label></td><td dir="ltr" style="padding:4px 8px;text-align:left">${esc(o.name)}</td><td style="padding:4px 8px;color:#64748b">${o.n}×</td></tr>`).join('')}</table></div>
              <div style="margin-top:10px;display:flex;gap:8px"><button type="button" id="fbSave" style="background:#2563eb;color:#fff;border:0;border-radius:8px;padding:8px 16px;font-weight:800">حفظ وإعادة الحساب</button><button type="button" id="fbBack" style="background:#e2e8f0;border:0;border-radius:8px;padding:8px 16px">رجوع</button></div><div id="fbMsg" style="margin-top:8px"></div>`;
            $('fbBack').onclick = render;
            $('fbSave').onclick = async () => {
                const rows = [...body().querySelectorAll('input[data-k]')].map(c => ({ name_key: c.dataset.k, route: c.checked ? 'parenteral' : 'oral' }));
                try {
                    for (let i = 0; i < rows.length; i += 500)
                        await axios.post(`${SUPABASE_URL}/rest/v1/hi_med_route?on_conflict=name_key`, rows.slice(i, i + 500), { headers: { ...headers, Prefer: 'resolution=merge-duplicates,return=minimal' } });
                    rows.forEach(r => { ROUTE_MAP[r.name_key] = r.route; });
                    await compute('keep'); render();
                } catch (e) { $('fbMsg').innerHTML = '<b style="color:#b91c1c">تعذر الحفظ: ' + esc(U.errMsg(e)) + ' — نفّذ ملف hi_med_route.sql أولًا</b>'; }
            };
        };
        try { await loadDiscountRules(); await loadRouteMap(); await compute(true); render(); }
        catch (e) { console.error(e); body().innerHTML = '<b style="color:#b91c1c">تعذر القراءة: ' + esc(U.errMsg(e)) + '</b> <button id="fbClose">إغلاق</button>'; $('fbClose').onclick = () => ov.remove(); }
    }
    window.backfillVisitFees = backfillVisitFees;

    // ═══ v19 — automatic consumables for IV outpatient visits and inpatient stay days (preview first, nothing is written before «تطبيق») ═══
    //  • an outpatient visit that needs the «إشراف طبي» fee (any IV / injectable drug, 40 + 75 = 115) and has NO consumables line that day gets the IV-session bundle (about 60 EGP)
    //  • every day of an inpatient stay (stay_from .. the day before stay_to; a same-day stay counts as 1 day) with NO consumables line gets the inpatient daily bundle (about 110 EGP)
    //  • never touches a claimed approval (any purchase already carries a claim) nor a claimable one (expired at the as-of date), never a refunded line, never a day outside the approval dates
    //  • the bundles below are the ONLY place to change items / quantities; prices are read from service_items_backup.hi_price at run time
    const CONS_TAG_IV = 'consumables:iv_visit', CONS_TAG_STAY = 'consumables:stay_day';
    const CONS_IV = [[1328, 1], [1388, 1], [1291, 1], [1420, 2], [1419, 2], [1322, 2], [1382, 2], [1298, 1]];                              // cannula G18, IV set, cannula fixator, syringes 10/5 ml, plaster, gloves, extension line
    const CONS_STAY = [[1388, 2], [1420, 3], [1419, 3], [1382, 6], [1291, 1], [1290, 2], [1484, 1], [1472, 1], [1421, 1], [1322, 1]];     // IV sets, syringes, gloves, fixator, steri-pad, bed sheet, diaper, 20 ml syringe, plaster
    const isoAddDays = (d, n) => { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
    function consumablesPlan(purchases, extraStays) {
        const iso = v => /^\d{4}-\d{2}-\d{2}/.test(String(v || '')) ? String(v).slice(0, 10) : '';
        const rows = purchases.map(p => ({ p, type: purchaseTypeName(p), name: String(purchaseItemName(p) || ''), date: iso(p.service_date), from: iso(p.stay_from), to: iso(p.stay_to) }));
        const stays = (extraStays || []).slice(), own = [], inp = new Set();
        rows.forEach(r => {
            if (r.from && r.to && !COMPANION_RE.test(r.name)) { stays.push([r.from, r.to]); own.push([r.from, r.to]); }
            if (r.date && (r.type === 'O.R' || (r.type === 'رسوم اقامه' && !(r.from && r.to)))) inp.add(r.date);
        });
        const inInp = d => inp.has(d) || stays.some(([f, t]) => d >= f && d <= t);
        const iv = new Set(), have = new Set();
        rows.forEach(r => {
            if (!r.date) return;
            if (r.type === 'Consumables') have.add(r.date);
            if (r.type !== 'Medication' || FEE_NAME_RE.test(r.name) || inInp(r.date)) return;
            const g = reportClassify(r.type, r.name, r.p.service_items_backup?.med_class);
            const mr = medRoute(r.name, g, isCustomLine(r.p) ? null : r.p.service_items_backup);
            if (mr.route === 'parenteral') iv.add(r.date);
        });
        const stay = new Set();
        own.forEach(([f, t]) => { const end = t > f ? isoAddDays(t, -1) : f; for (let d = f, k = 0; d <= end && k < 400; d = isoAddDays(d, 1), k++) stay.add(d); });
        return { iv, stay, have };
    }
    async function backfillConsumables() {
        const headers = window.getHeaders ? window.getHeaders() : {};
        let ov = $('consBackfill'); if (ov) ov.remove();
        ov = document.createElement('div'); ov.id = 'consBackfill'; ov.dir = 'rtl';
        ov.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:9998;display:flex;align-items:center;justify-content:center;padding:16px';
        ov.innerHTML = '<div style="background:#fff;border-radius:16px;max-width:1000px;width:100%;max-height:92vh;overflow:auto;padding:20px"><div id="cbBody">جاري قراءة الصرف… قد يستغرق دقيقة</div></div>';
        document.body.appendChild(ov);
        const body = () => $('cbBody');
        const today = (U.localISODate ? U.localISODate() : new Date().toISOString().slice(0, 10));
        const st = { asOf: today, exclClaimable: true, plans: [], prices: {}, names: {}, cnt: {}, rows: null, apRows: null, claimed: null, patientOf: {}, nameOf: {} };
        const loadPrices = async () => {
            const ids = [...new Set(CONS_IV.concat(CONS_STAY).map(x => x[0]))];
            const r = await axios.get(`${SUPABASE_URL}/rest/v1/service_items_backup?select=id,item_name,hi_price,type_id&id=in.(${ids.join(',')})`, { headers });
            (r.data || []).forEach(x => { st.prices[x.id] = Number(x.hi_price); st.names[x.id] = x.item_name; if (Number(x.type_id) !== 5) throw new Error('الصنف ' + x.id + ' ليس من فئة المستلزمات'); });
            const miss = ids.filter(i => !(st.prices[i] > 0)); if (miss.length) throw new Error('أصناف بدون سعر أو غير موجودة في service_items_backup: ' + miss.join(', '));
        };
        const bundleTotal = b => U.round2(b.reduce((s, [id, q]) => s + st.prices[id] * q, 0));
        const compute = async (reload) => {
            if (reload) {
                const url = () => `${SUPABASE_URL}/rest/v1/purchases?select=id,quantity,unit_price,service_date,approval_id,custom_item_name,custom_type_id,custom_type:service_types!custom_type_id(type_name),stay_from,stay_to,notes,${sib()}&is_refunded=not.is.true&claim_id=is.null&order=approval_id.asc,id.asc`;
                st.rows = await fetchPurchasesRetry(url, headers);
                st.claimed = new Set((await window.fetchAllPages(`${SUPABASE_URL}/rest/v1/purchases?select=approval_id&claim_id=not.is.null&order=approval_id.asc`, headers)).map(r => String(r.approval_id)));
                const ids = [...new Set(st.rows.map(p => String(p.approval_id)))];
                st.apRows = await fetchApprovalRows(ids); _patientStays = await loadPatientStays(st.apRows);
                st.patientOf = {}; st.apRows.forEach(a => { st.patientOf[a.id] = a.patient_id; });
                try { const pr = await U.fetchIn('patients', 'id', [...new Set(st.apRows.map(a => a.patient_id).filter(v => v != null))], 'id,name'); pr.forEach(p => { st.nameOf[p.id] = p.name; }); } catch (e) { console.warn('patient names unavailable', e?.message); }
            }
            const by = {}; st.rows.forEach(p => (by[p.approval_id] = by[p.approval_id] || []).push(p));
            const apOf = {}; st.apRows.forEach(a => { apOf[a.id] = a; });
            const patCons = {};                                                   // patient → dates that already have a consumables line on ANY of his open approvals
            Object.keys(by).forEach(id => { const pid = st.patientOf[id]; by[id].forEach(p => { if (purchaseTypeName(p) === 'Consumables') { const d = String(p.service_date || '').slice(0, 10); (patCons[pid] = patCons[pid] || new Set()).add(d); } }); });
            st.plans = []; st.cnt = { approvals: Object.keys(by).length, claimed: 0, claimable: 0, outFrame: 0, noFrame: 0 };
            Object.keys(by).forEach(id => {
                const a = apOf[id]; if (!a) return;
                if (st.claimed.has(String(id))) { st.cnt.claimed++; return; }
                if (st.exclClaimable && a.expiry_date && String(a.expiry_date).slice(0, 10) < st.asOf) { st.cnt.claimable++; return; }
                const pid = a.patient_id, pl = consumablesPlan(by[id], _patientStays[pid] ? _patientStays[pid].filter(x => true) : []);
                const lo = String(a.issue_date || '').slice(0, 10), hi = String(a.expiry_date || '').slice(0, 10);
                const ok = d => { if (!pl.have.has(d) && !(patCons[pid] && patCons[pid].has(d))) { if ((lo && d < lo) || (hi && d > hi)) { st.cnt.outFrame++; return false; } return true; } return false; };
                const ivD = [...pl.iv].filter(ok).sort(), stD = [...pl.stay].filter(ok).sort();
                if (ivD.length || stD.length) st.plans.push({ id: Number(id), a, pid, ivD, stD });
            });
            st.plans.sort((x, y) => String(x.a.approval_number).localeCompare(String(y.a.approval_number)));
        };
        const lines = () => st.plans.flatMap(p => [].concat(
            p.ivD.flatMap(d => CONS_IV.map(([i, q]) => ({ p, date: d, kind: 'IV', item: i, qty: q, price: st.prices[i], tag: CONS_TAG_IV }))),
            p.stD.flatMap(d => CONS_STAY.map(([i, q]) => ({ p, date: d, kind: 'STAY', item: i, qty: q, price: st.prices[i], tag: CONS_TAG_STAY })))));
        const render = () => {
            const L = lines(), tot = U.round2(L.reduce((s, l) => s + l.qty * l.price, 0));
            const nIv = st.plans.reduce((n, p) => n + p.ivD.length, 0), nSt = st.plans.reduce((n, p) => n + p.stD.length, 0);
            const pats = new Set(st.plans.map(p => p.pid)).size;
            const bt = (title, b) => `<div style="flex:1;min-width:300px"><b>${title}</b> — ${bundleTotal(b)} ج.م لكل يوم<table style="width:100%;font-size:12px;margin-top:4px;border-collapse:collapse">${b.map(([i, q]) => `<tr style="border-bottom:1px solid #f1f5f9"><td style="padding:2px 4px">${esc(st.names[i] || i)}</td><td>${q} × ${st.prices[i]}</td><td>${U.round2(q * st.prices[i])}</td></tr>`).join('')}</table></div>`;
            body().innerHTML = `<h3 style="font-weight:800;font-size:18px;margin-bottom:8px">مستلزمات الجلسات الوريدية وأيام الإقامة — معاينة قبل التطبيق</h3>
              <div style="display:flex;gap:12px;flex-wrap:wrap;align-items:center;font-size:13px;margin-bottom:8px">
                <label>تاريخ الاستحقاق (as-of): <input type="date" id="cbAsOf" value="${st.asOf}" style="border:1px solid #cbd5e1;border-radius:6px;padding:2px 6px"></label>
                <label><input type="checkbox" id="cbExcl" ${st.exclClaimable ? 'checked' : ''}> استبعاد الموافقات القابلة للمطالبة (المنتهية حتى هذا التاريخ)</label>
                <button type="button" id="cbRecalc" style="background:#2563eb;color:#fff;border:0;border-radius:8px;padding:4px 12px;font-weight:700">إعادة الحساب</button></div>
              <div style="line-height:2">مرضى: <b>${pats}</b> · موافقات ستتأثر: <b>${st.plans.length}</b> · أيام جلسة وريدية: <b>${nIv}</b> · أيام إقامة: <b>${nSt}</b> · أسطر ستُسجَّل: <b>${L.length}</b> · الإجمالي: <b>${tot} ج.م</b></div>
              <div style="font-size:12px;color:#475569;line-height:1.9">موافقات مستبعدة: مُطالَب بها <b>${st.cnt.claimed}</b> · قابلة للمطالبة (منتهية) <b>${st.cnt.claimable}</b> · أيام خارج تواريخ الموافقة تم تجاهلها <b>${st.cnt.outFrame}</b></div>
              <div style="display:flex;gap:16px;flex-wrap:wrap;margin:10px 0;padding:10px;border:1px solid #e2e8f0;border-radius:10px">${bt('حزمة الجلسة الوريدية (كشف 115)', CONS_IV)}${bt('حزمة يوم الإقامة', CONS_STAY)}</div>
              <div style="max-height:40vh;overflow:auto;border:1px solid #e2e8f0;border-radius:10px"><table dir="rtl" style="width:100%;font-size:12px;border-collapse:collapse"><tr style="background:#f1f5f9;position:sticky;top:0"><th>الموافقة</th><th>المريض</th><th>جلسات وريدية (تواريخ)</th><th>أيام إقامة</th><th>ج.م</th></tr>
              ${st.plans.map(p => { const v = U.round2(p.ivD.length * bundleTotal(CONS_IV) + p.stD.length * bundleTotal(CONS_STAY)); return `<tr style="border-bottom:1px solid #f1f5f9"><td dir="ltr">${esc(p.a.approval_number)}</td><td>${esc(st.nameOf[p.pid] || p.pid)}</td><td>${p.ivD.length ? p.ivD.length + ' : ' + esc(p.ivD.join(' ')) : '-'}</td><td>${p.stD.length ? p.stD.length + ' : ' + esc(p.stD[0] + ' → ' + p.stD[p.stD.length - 1]) : '-'}</td><td>${v}</td></tr>`; }).join('')}</table></div>
              <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px"><button type="button" id="cbApply" ${L.length ? '' : 'disabled'} style="background:#059669;color:#fff;border:0;border-radius:8px;padding:8px 16px;font-weight:800">تطبيق وتسجيل ${L.length} سطر</button>
                <button type="button" id="cbCsv" ${L.length ? '' : 'disabled'} style="background:#d97706;color:#fff;border:0;border-radius:8px;padding:8px 16px;font-weight:700">⬇ تنزيل الأسطر بالتفصيل (CSV)</button>
                <button type="button" id="cbClose" style="background:#e2e8f0;border:0;border-radius:8px;padding:8px 16px">إغلاق</button></div><div id="cbMsg" style="margin-top:10px;font-size:13px"></div>`;
            $('cbClose').onclick = () => ov.remove();
            $('cbRecalc').onclick = async () => { st.asOf = $('cbAsOf').value || today; st.exclClaimable = $('cbExcl').checked; await compute(false); render(); };
            $('cbCsv').onclick = () => {
                const cols = ['approval_number', 'patient', 'date', 'kind', 'item_id', 'item_name', 'qty', 'unit_price', 'line_total'], q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
                const data = L.map(l => ({ approval_number: l.p.a.approval_number, patient: st.nameOf[l.p.pid] || l.p.pid, date: l.date, kind: l.kind === 'IV' ? 'جلسة وريدية' : 'يوم إقامة', item_id: l.item, item_name: st.names[l.item], qty: l.qty, unit_price: l.price, line_total: U.round2(l.qty * l.price) }));
                downloadBytes('\ufeff' + [cols.join(',')].concat(data.map(r => cols.map(c => q(r[c])).join(','))).join('\r\n'), `consumables_backfill_preview_${today}.csv`, 'text/csv;charset=utf-8');
            };
            $('cbApply').onclick = async () => {
                if (!confirm(`سيُسجَّل ${L.length} سطر مستلزمات (${U.round2(tot)} ج.م) على ${st.plans.length} موافقة لـ ${pats} مريض. متابعة؟`)) return;
                $('cbApply').disabled = true;
                try {
                    const uid = window.currentUser?.user?.id || null, failed = [];
                    const rows = L.map(l => ({ approval_id: l.p.id, service_item_id: l.item, quantity: l.qty, unit_price: l.price, service_date: l.date, created_by: uid, notes: l.tag }));
                    let added = 0; for (let i = 0; i < rows.length; i += 500) { added += await insertFeeRows(rows.slice(i, i + 500), headers, failed); $('cbMsg').textContent = `تم ${added} / ${rows.length}…`; }
                    st.plans = [];
                    $('cbMsg').innerHTML = `<b style="color:#047857">✔ تم تسجيل ${added} سطر مستلزمات. لن تتكرر عند إعادة التشغيل (اليوم الذي فيه مستلزمات لا يُضاف له شيء).</b>` + (failed.length ? `<div style="margin-top:8px;padding:8px;border:1px solid #f59e0b;background:#fffbeb;border-radius:10px"><b style="color:#b45309">⚠ ${failed.length} سطر رفضته قاعدة البيانات وتم تخطيه:</b><div style="max-height:160px;overflow:auto;font-size:12px" dir="ltr">${failed.slice(0, 200).map(f => esc(`${f.row.approval_id} ${f.row.service_date} item ${f.row.service_item_id}: ${f.error}`)).join('<br>')}</div></div>` : '');
                } catch (e) { console.error(e); $('cbMsg').innerHTML = '<b style="color:#b91c1c">تعذر التطبيق: ' + esc(U.errMsg(e)) + '</b> — أعد المعاينة، لن يتكرر ما سُجّل.'; $('cbApply').disabled = false; }
            };
        };
        try { await loadDiscountRules(); await loadRouteMap(); await loadPrices(); await compute(true); render(); }
        catch (e) { console.error(e); body().innerHTML = '<b style="color:#b91c1c">تعذر القراءة: ' + esc(U.errMsg(e)) + '</b> <button id="cbClose">إغلاق</button>'; $('cbClose').onclick = () => ov.remove(); }
    }
    window.backfillConsumables = backfillConsumables;

    // ═══ one patient's documents (invoices, report, service / stay bills) for UNCLAIMED dispensings, printed with NO claim and NO database write ═══
    let _rpt = [], _rptSeq = 0;
    async function reportOnlySearch() {
        const box = $('rptOnlyResults');
        const q = String($('rptOnlyQ').value || '').replace(/[*(),"\\%]/g, ' ').replace(/\s+/g, ' ').trim();
        if (q.length < 3) { window.showToast('اكتب 3 أحرف أو أرقام على الأقل', 'error'); return; }
        const seq = ++_rptSeq, headers = window.getHeaders ? window.getHeaders() : {};
        _rpt = []; box.innerHTML = 'جاري البحث...';
        try {
            const like = encodeURIComponent('*' + q.replace(/ /g, '*') + '*');
            const found = (await axios.get(`${SUPABASE_URL}/rest/v1/patients?select=id,name,national_id,insurance_number,usufruct_law&or=(name.ilike.${like},national_id.ilike.${like})&order=name.asc&limit=30`, { headers })).data || [];
            if (seq !== _rptSeq) return;
            if (!found.length) { box.innerHTML = 'لا يوجد مريض بهذا الاسم أو الرقم'; return; }
            await loadDiscountRules(); await loadRouteMap();
            const lines = await fetchPurchasesRetry(() => `${SUPABASE_URL}/rest/v1/purchases?select=id,quantity,unit_price,service_date,approval_id,is_refunded,custom_item_name,custom_type_id,custom_type:service_types!custom_type_id(type_name),stay_from,stay_to,notes,${sib()},approvals!inner(id,patient_id)&approvals.patient_id=in.(${found.map(p => p.id).join(',')})&is_refunded=not.is.true&claim_id=is.null&order=approval_id.asc,id.asc`, headers);
            const by = {};
            lines.forEach(p => (by[p.approval_id] = by[p.approval_id] || []).push(p));
            const rows = Object.keys(by).length ? await fetchApprovalRows(Object.keys(by)) : [];
            const stays = await loadPatientStays(rows);
            if (seq !== _rptSeq) return;
            const keep = _patientStays;                 // the claim search owns this cache: borrow it, then give it back
            _patientStays = stays;
            try {
                _rpt = rows.map(a => {
                    const p = found.find(x => String(x.id) === String(a.patient_id)) || {};
                    const g = groupPurchases(by[a.id], true, { extraStays: staysOfApproval(a), includeNonMed: feeNonMed() });
                    const dates = by[a.id].map(x => String(x.service_date || '').slice(0, 10)).filter(Boolean).sort();
                    return { id: a.id, approval_number: a.approval_number || `#${a.id}`, issue_date: a.issue_date || '-', issue_raw: a.issue_date || '',
                        expiry_date: a.expiry_date || '-', expiry_raw: a.expiry_date || '', patient_id: a.patient_id, patient_name: p.name || 'غير معروف',
                        patient_national_id: p.national_id || '-', insurance_number: insOf(p), usufruct_law: a.usufruct_law || p.usufruct_law || '',
                        description: a.description || '', diagnosis: dxOf(a.diagnosis), branch: branchOf(a.branch), purchases_by_type: g.purchasesByType,
                        total_value: g.totalValue, net_total: applyDiscounts(g.purchasesByType).net, final_serial: null, fee_plan: g.feePlan, kinds: g.feePlan?.kinds || null,
                        count: by[a.id].length, first: dates[0] || '-', last: dates[dates.length - 1] || '-' };
                }).sort((a, b) => a.patient_name.localeCompare(b.patient_name, 'ar') || String(b.expiry_raw).localeCompare(a.expiry_raw));
            } finally { _patientStays = keep; }
            if (!_rpt.length) { box.innerHTML = 'لا يوجد صرف غير مُطالَب به لهذا البحث'; return; }
            const ids = [...new Set(_rpt.map(a => a.patient_id))];
            box.innerHTML = (ids.length > 1 ? `<select class="p-2 border rounded-lg w-full mb-2" onchange="reportOnlyPatient(this.value)"><option value="">اختر المريض (${ids.length})</option>${ids.map(id => { const a = _rpt.find(x => x.patient_id === id); return `<option value="${esc(id)}">${esc(a.patient_name)} — ${esc(a.patient_national_id)}</option>`; }).join('')}</select>` : '') +
                _rpt.map((a, i) => `<div class="rpt-row border rounded-xl p-3 mb-2 ${ids.length > 1 ? 'hidden' : ''}" data-pid="${esc(a.patient_id)}">
                    <label class="flex gap-2 text-sm"><input type="checkbox" value="${i}" ${ids.length > 1 ? '' : 'checked'}><span><b>${esc(a.patient_name)}</b> · موافقة <b dir="ltr">${esc(a.approval_number)}</b> · ${a.count} بند · صرف من ${esc(a.first)} إلى ${esc(a.last)}</span></label>
                    <input type="text" data-dx="${i}" value="${esc(a.diagnosis)}" placeholder="التشخيص (للطباعة فقط، لا يُحفظ)" class="w-full p-2 border rounded-lg mt-2 text-sm"></div>`).join('') +
                '<div class="flex flex-wrap gap-4 text-sm my-3"><label class="flex items-center gap-1"><input type="checkbox" id="rptDocDet" checked> الفاتورة التفصيلية</label><label class="flex items-center gap-1"><input type="checkbox" id="rptDocFin" checked> الفاتورة النهائية</label><label class="flex items-center gap-1"><input type="checkbox" id="rptDocRep" checked> التقرير الطبي</label><label class="flex items-center gap-1"><input type="checkbox" id="rptDocVis" checked> فواتير الخدمات (فاتورة لكل فئة ولكل تاريخ صرف)</label><label class="flex items-center gap-1"><input type="checkbox" id="rptDocStay" checked> الفواتير النهائية للإقامة / العناية المركزة / العمليات</label></div>' +
                '<div class="flex flex-wrap gap-4 text-sm my-3"><label class="flex items-center gap-1 font-bold"><input type="checkbox" id="rptSign"> طباعة بالتوقيع والختم</label></div>' +
                '<fieldset class="flex flex-wrap gap-4 text-sm my-3"><legend class="font-bold mb-1">طريقة الإخراج</legend><label class="flex items-center gap-1"><input type="radio" name="rptOut" value="print" checked> طباعة</label><label class="flex items-center gap-1"><input type="radio" name="rptOut" value="one"> ملف PDF واحد لكل الموافقات المختارة</label><label class="flex items-center gap-1"><input type="radio" name="rptOut" value="each"> ملف PDF منفصل لكل موافقة</label></fieldset>' +
                '<button type="button" id="rptGo" onclick="reportOnlyPrint()" class="bg-emerald-600 text-white px-6 py-2 rounded-lg font-bold">تنفيذ (بدون مطالبة)</button><div id="rptMsg" class="text-xs text-gray-700 mt-2" role="status"></div>';
        } catch (e) {
            if (seq !== _rptSeq) return;
            console.error('report-only search', e); box.innerHTML = 'تعذر البحث: ' + esc(U.errMsg(e));
        }
    }
    function reportOnlyPatient(pid) {            // one patient at a time: switching clears the previous ticks
        document.querySelectorAll('#rptOnlyResults .rpt-row').forEach(r => {
            const on = r.dataset.pid === pid;
            r.classList.toggle('hidden', !on); r.querySelector('input[type=checkbox]').checked = on;
        });
    }
    let _rptBusy = false;
    async function reportOnlyPdfBytes(html, progress) {          // PDF server when it runs, else rendered in the browser
        if (await pdfServerUp()) {
            try { return new Uint8Array(await (await srvPostHtml('/pdf', html)).arrayBuffer()); }
            catch (e) { console.warn('pdf server failed → in-browser fallback', e); _srvOk = null; }
        }
        return htmlToPdfBytes(html, progress);
    }
    async function reportOnlyPrint() {
        if (_rptBusy) return;
        // only the APPROVAL rows: the document-type boxes below them are checkboxes too
        const list = [...document.querySelectorAll('#rptOnlyResults .rpt-row input[type=checkbox]:checked')].map(c => ({ ..._rpt[c.value], diagnosis: document.querySelector(`#rptOnlyResults [data-dx="${c.value}"]`).value.trim() }));
        if (!list.length) { window.showToast('اختر موافقة واحدة على الأقل', 'error'); return; }
        const on = k => $('rptDoc' + k).checked;
        const det = on('Det'), fin = on('Fin'), withReport = on('Rep'), visitInv = on('Vis'), stayBills = on('Stay');
        if (!(det || fin || withReport || visitInv || stayBills)) { window.showToast('اختر مستندًا واحدًا على الأقل', 'error'); return; }
        const docType = det && fin ? 'both' : det ? 'detailed' : fin ? 'final' : withReport ? 'report' : 'none';
        const wantSign = $('rptSign').checked, out = document.querySelector('#rptOnlyResults input[name=rptOut]:checked').value;
        const bad = list.map(a => ({ a, issues: [...new Set([...missingFields(a).map(f => 'ناقص: ' + f), ...(withReport ? reportIssues(a) : [])])] })).filter(x => x.issues.length);
        if (bad.length && !confirm(bad.map(x => `${x.a.approval_number}: ${x.issues.join(' · ')}`).join('\n') + '\n\nطباعة رغم ذلك؟')) return;
        const w = out === 'print' ? U.openPrintWindow('مستندات المريض') : null;      // inside the click, before any await
        if (out === 'print' && !w) { window.showToast('الرجاء السماح بالنوافذ المنبثقة للطباعة', 'error'); return; }
        const msg = t => { const m = $('rptMsg'); if (m) m.textContent = t; };
        const btn = $('rptGo'); _rptBusy = true; if (btn) btn.disabled = true;
        try {
            msg('جاري التجهيز...');
            const sign = wantSign ? await ensureSigAssets() : false;
            // a signed printout was asked for: never hand out an unsigned one instead
            if (wantSign && !sign) { if (w) w.close(); msg('تعذر تحميل ملفات التوقيع والختم — لم يتم إنشاء أي مستند'); return; }
            const build = rows => buildClaimHtml(rows, '-', '', '', U.round2(rows.reduce((t, a) => t + a.total_value, 0)), docType, { withReport, visitInv, visitOther: visitInv, stayBills, skipCovers: true, coverGroups: [], locGroups: [], sign, stampVisits: sign });
            const hasPages = html => html.includes('<div class="page-break');
            const title = `مستندات - ${list[0].patient_name}`;
            const fileName = t => `${t.replace(/[\\/:*?"<>|]+/g, '-')}.pdf`;
            if (out !== 'each') {
                const html = build(list);
                if (!hasPages(html)) { if (w) w.close(); msg('لا توجد مستندات من الأنواع المختارة لهذه الموافقات'); return; }
                if (w) { U.writeAndPrint(w, html.replace(/<title>[^<]*<\/title>/, () => `<title>${esc(title)}</title>`)); msg(''); return; }
                const bytes = await reportOnlyPdfBytes(html, (d, n) => msg(`تحويل ${d} / ${n} مستند إلى PDF...`));
                downloadBytes(bytes, fileName(title), 'application/pdf');
                msg('✔ تم حفظ ملف PDF واحد');
                return;
            }
            const empty = [], used = new Set(); let saved = 0;
            for (let i = 0; i < list.length; i++) {
                const a = list[i], html = build([a]);
                if (!hasPages(html)) { empty.push(a.approval_number); continue; }
                let name = `${title} - ${a.approval_number}`;
                if (used.has(name)) name += ` (${a.id})`;
                used.add(name);
                const bytes = await reportOnlyPdfBytes(html, (d, n) => msg(`الملف ${i + 1} من ${list.length}: ${d} / ${n}`));
                downloadBytes(bytes, fileName(name), 'application/pdf');
                saved++;
                await _sleep(600);                                       // browsers drop downloads fired back to back
            }
            msg(`✔ تم حفظ ${saved} ملف PDF` + (empty.length ? ` · بدون مستندات من الأنواع المختارة: ${empty.join('، ')}` : ''));
        } catch (e) { if (w) w.close(); console.error('report-only print', e); msg(''); window.showToast('تعذر الطباعة: ' + U.errMsg(e), 'error'); }
        finally { _rptBusy = false; if (btn) btn.disabled = false; }
    }
    window.reportOnlySearch = reportOnlySearch;
    window.reportOnlyPatient = reportOnlyPatient;
    window.reportOnlyPrint = reportOnlyPrint;

    window.previewClaim = () => generateClaim(true);

    async function generateClaim(preview) {
        preview = preview === true;                            // onclick passes an Event otherwise
        if (_generating) return;
        if (selectedApprovalIds.size === 0) {
            window.showToast('الرجاء اختيار موافقة واحدة على الأقل', 'error');
            return;
        }
        
        applyAsOf();
        const selectedApprovals = orderedSelected();           // same order as on screen
        if (!selectedApprovals.length) { window.showToast('لا توجد موافقات مؤهلة ضمن التحديد', 'error'); return; }
        // v30 — nothing is printed (trial or real) while an approval misses a printed detail
        const lacking = selectedApprovals.filter(incomplete);
        if (lacking.length) {
            const lines = lacking.slice(0, 10).map(a => `• ${a.patient_name} (${a.approval_number}): ${missingFields(a).join('، ')}`).join('\n');
            alert(`لا يمكن الطباعة — بيانات ناقصة في ${lacking.length} موافقة:\n${lines}${lacking.length > 10 ? '\n…' : ''}\n\nأكملها أو ألغِ تحديد هذه الموافقات.`);
            return;
        }
        const activeCount = selectedApprovals.filter(a => !a.isExpired).length;
        if (!preview && activeCount && !confirm(`المطالبة تتضمن ${activeCount} موافقة سارية (لم تنتهِ في تاريخ الاحتساب ${V.asOf}). هل تريد المتابعة؟`)) return;
        // in service-period mode the printed period is the service period
        const dateFrom = V.svc.on ? V.svc.from : document.getElementById('claimDateFrom').value;
        const dateTo = V.svc.on ? V.svc.to : document.getElementById('claimDateTo').value;
        const claimType = document.getElementById('claimType').value;
        const coversOnly = wantCoversOnly(), mainCover = wantMainCover();       // v19 print options
        const coversOnlyNow = wantCoversOnly();
        // the two «preview» checkboxes apply to «معاينة» only; the printing center keeps its own options
        const pvVisit = preview && !_pcOpt && !coversOnlyNow && $('claimPvVisit')?.checked === true, pvStay = preview && !_pcOpt && !coversOnlyNow && $('claimPvStay')?.checked === true;
        const visitInv = pvVisit || !!(_pcOpt && _pcOpt.visitInv), visitOther = pvVisit || !!(_pcOpt && _pcOpt.visitOther), stayBills = pvStay || !!(_pcOpt && _pcOpt.stayBills);
        const noCovers = !!(_pcOpt && _pcOpt.noCovers);                        // v23: set by the printing center (no cover letters)
        const withReport = !coversOnly && (claimType === 'report' || $('claimAttachReport')?.checked !== false);
        const customName = String($('claimName')?.value || '').replace(/\s+/g, ' ').trim();
        const label = customName || monthClaimLabel();
        
        // open the print window NOW (inside the click) — after an await the popup blocker refuses it
        // v11: a big claim is NOT printed as one document (thousands of pages freeze / crash the browser) — it goes to the batched «print center»
        const batchSize = getBatchSize();
        const isBig = !!(_pcOpt && _pcOpt.forceCenter) || selectedApprovals.length > (coversOnly ? Math.max(batchSize, 600) : batchSize);      // covers alone are light: one document up to ~600 approvals
        const printWindow = isBig ? null : U.openPrintWindow(preview ? 'معاينة المطالبة' : 'المطالبة المالية');
        if (!printWindow && !isBig) window.showToast('الرجاء السماح بالنوافذ المنبثقة للطباعة', 'error');
        
        _generating = true;
        window.showToast(preview ? 'جاري تجهيز المعاينة (لن تُسجَّل مطالبة)...' : 'جاري إنشاء المطالبة...', 'info');
        const headers = window.getHeaders ? window.getHeaders() : {};
        
        // ── PREVIEW: nothing is written — but the printout is IDENTICAL to the real claim (no watermark, same pages, same covers) ──
        if (preview) {
            try {
                const next = await predictNextSerial(headers);        // the serials the server would give, in printed order (blank «-» when it cannot be known)
                const all = selectedApprovals.map((a, i) => ({ ...a, final_serial: next != null ? next + i : null }));
                const total = U.round2(all.reduce((s, a) => s + a.total_value, 0));
                const bad = withReport ? all.map(a => ({ a, list: reportIssues(a) })).filter(x => x.list.length) : [];
                if (bad.length) window.showToast(`ملاحظات على ${bad.length} تقرير طبي (لا تظهر في الطباعة): ` + bad.slice(0, 3).map(x => `${x.a.patient_name}: ${x.list.join(' · ')}`).join(' | '), 'info');
                if (_pcOpt && _pcOpt.coversPdf) await coversOnlyPdf({ approvals: all, claimNumber: label, dateFrom, dateTo, totalValue: total, claimType, asOf: claimUpper(), sign: wantSignFlag(), mainCover, claimIndex: null });
                else if (isBig) await openPrintCenter({ approvals: all, claimNumber: label, dateFrom, dateTo, totalValue: total, claimType, withReport, asOf: claimUpper(), sign: wantSignFlag(), coversOnly, mainCover, noCovers, visitInv, visitOther, stayBills });
                else {
                    const html = buildClaimHtml(all, label, dateFrom, dateTo, total, claimType, { preview: false, withReport, asOf: claimUpper(), sign: await signFlag(), onlyCovers: coversOnly, mainCover, visitInv, visitOther, stayBills, coverGroups: noCovers ? [] : undefined });
                    if (printWindow) U.writeAndPrint(printWindow, html);
                }
                if (wantCoversExcel()) await exportCoversExcel({ approvals: all, claimNumber: label, dateFrom, dateTo, asOf: claimUpper(), claimIndex: null });
                window.showToast('تجربة فقط — لم تُسجَّل أي مطالبة ولم يتغير شيء في قاعدة البيانات', 'info');
            } catch (e) {
                console.error('Preview error:', e);
                if (printWindow && !printWindow.closed) printWindow.close();
                window.showToast('خطأ في المعاينة: ' + U.errMsg(e), 'error');
            } finally { _generating = false; }
            return;
        }

        try {
            // medical reports: nothing is created until the person has seen what is still wrong (missing diagnosis, bad national id, future dates)
            if (withReport) {
                const bad = selectedApprovals.map(a => ({ a, list: reportIssues(a) })).filter(x => x.list.length);
                if (bad.length) {
                    const lines = bad.slice(0, 8).map(x => `• ${x.a.patient_name} (${x.a.approval_number}): ${x.list.join(' · ')}`).join('\n');
                    if (!confirm(`ملاحظات على التقارير الطبية (${bad.length} موافقة):\n${lines}${bad.length > 8 ? '\n…' : ''}\n\nهل تريد إنشاء المطالبة رغم ذلك؟`)) {
                        if (printWindow && !printWindow.closed) printWindow.close();
                        _generating = false;
                        return;
                    }
                }
            }
            // a typed name must be free (a different claim may not carry it); the automatic monthly name asks before it becomes NOV-2026-2
            let existing = 0;
            if (customName) {
                if (await claimNameTaken(customName)) { if (printWindow && !printWindow.closed) printWindow.close(); window.showToast(`يوجد مطالبة باسم «${customName}» بالفعل — اختر اسمًا آخر`, 'error'); return; }
            } else existing = await countMonthClaims(label);
            if (!customName && existing > 0 && !confirm(`توجد بالفعل مطالبة باسم ${label} (عددها ${existing}). المطالبة الحقيقية تُطبع مرة واحدة شهريًا — هل تريد إنشاء مطالبة إضافية باسم ${label}-${existing + 1}؟`)) {
                if (printWindow && !printWindow.closed) printWindow.close();
                _generating = false;
                return;
            }
            await loadDiscountRules();
            // the server claims EVERY unclaimed line of an approval, so re-check: a line may have been dispensed since the search
            if (V.svc.on) {
                const ids = selectedApprovals.map(a => a.id), late = new Set();
                for (let i = 0; i < ids.length; i += 100) {
                    const lines = await window.fetchAllPages(`${SUPABASE_URL}/rest/v1/purchases?select=id,quantity,unit_price,service_date,stay_from,stay_to,approval_id&approval_id=in.(${ids.slice(i, i + 100).join(',')})&claim_id=is.null&is_refunded=not.is.true&order=id.asc`, headers);
                    const removed = new Set(selectedApprovals.flatMap(a => a.fee_plan?.removeIds || []));
                    lines.filter(p => !removed.has(p.id) && !periodCheck([p], V.svc.from, V.svc.to).ok).forEach(p => late.add(p.approval_id));
                }
                if (late.size) {
                    if (printWindow && !printWindow.closed) printWindow.close();
                    window.showToast(`لم تُنشأ المطالبة: ${late.size} موافقة أصبح لها صرف خارج فترة الخدمة. أعد البحث.`, 'error');
                    return;
                }
            }
            // v14: the visit fees shown in the trial become real purchase lines BEFORE the server freezes the claim (so its gross/net include them);
            // wrong legacy fee lines (a fee on a residence day) are removed. Idempotent: a second run finds nothing left to do.
            const feeRes = await materializeVisitFees(selectedApprovals, headers);
            if (feeRes.failed.length) window.showToast(`تعذر تسجيل ${feeRes.failed.length} رسم كشف/إشراف (رفضتها قاعدة البيانات) — المطالبة تُكمل بدونها؛ افتح «احتساب ومراجعة» لتقرير التفاصيل`, 'error');
            // v5: ONE atomic server call — claim number, claim, approvals (with frozen gross/discount/net + patient snapshot),
            // every unclaimed purchase of those approvals, and the final-invoice serials. All of it happens or none of it.
            // v17: «من» is optional, but financial_claims.date_from is NOT NULL in some databases (error 23502) — the real claim failed while the trial (which writes nothing) worked.
            // First try without a start date; if the database insists on one, retry with an open start date (no purchase is excluded by it).
            // Permanent fix: sql/hi_claims_date_from_nullable.sql (then the empty value is stored as NULL and this retry is never needed).
            const createClaim = from => axios.post(`${SUPABASE_URL}/rest/v1/rpc/hi_create_claim`, {
                p_approval_ids: selectedApprovals.map(a => a.id), p_cutoff: V.includeActive ? V.asOf : addDaysISO(claimUpper(), 1), p_from: from,   // the server's cut-off is «before X», ours is «up to X» → X+1
                p_discount_percent: DISCOUNT_PERCENT, p_include_active: V.includeActive
            }, { headers: { ...headers, 'Content-Type': 'application/json' } });
            let res;
            const pFrom = V.svc.on ? null : (dateFrom || null);   // the service period is not an approval-expiry filter
            try { res = await createClaim(pFrom); }
            catch (e1) {
                const body = e1?.response?.data || {};
                if (!pFrom && (body.code === '23502' || /date_from/i.test(String(body.message || ''))) && /date_from/i.test(String(body.message || ''))) res = await createClaim(OPEN_FROM_DATE);
                else throw e1;
            }
            const r = res.data || {};
            if (!r.ok) throw new Error('تعذر إنشاء المطالبة');
            // v6: the claim is named after the month it is printed in (the server number CL-… stays as fallback)
            const monthName = await nameClaimByMonth(r.claim_id, label, customName ? 0 : existing);
            const claimNumber = monthName || r.claim_number;
            if (!monthName) window.showToast(`تعذر تسمية المطالبة ${label} — بقي رقمها ${r.claim_number}`, 'error'); else if (customName && $('claimName')) $('claimName').value = '';
            const totalValue = U.round2(r.gross);
            currentClaimId = r.claim_id; const claimIndex = r.claim_id;
            // From here on the claim EXISTS. The code below only prepares the printout from what the database really claimed.
            let html = null, bigCtx = null, snapCtx = null, snapP = null;
            try {
                const purchases = await window.fetchAllPages(
                    `${SUPABASE_URL}/rest/v1/purchases?select=id,quantity,unit_price,service_date,approval_id,custom_item_name,custom_type_id,custom_type:service_types!custom_type_id(type_name),stay_from,stay_to,notes,` +
                    `${sib()}&claim_id=eq.${encodeURIComponent(r.claim_id)}&order=approval_id.asc,id.asc`, headers);
                const byAp = {}; purchases.forEach(p => (byAp[p.approval_id] = byAp[p.approval_id] || []).push(p));
                const serialByApproval = {}; (r.serials || []).forEach(x => { serialByApproval[x.approval_id] = x.serial; });
                const drift = [];
                for (const a of selectedApprovals) {
                    const list = byAp[a.id] || [];
                    const g = groupPurchases(list);
                    a.total_value = g.totalValue; a.purchases_by_type = g.purchasesByType; a.purchases_count = list.length;
                    a.net_total = applyDiscounts(g.purchasesByType).net;
                    a.final_serial = serialByApproval[a.id];
                    if (a.final_serial == null) throw new Error('تعذر قراءة الرقم المسلسل للفاتورة النهائية');
                    const frozen = (r.approvals || []).find(x => Number(x.approval_id) === Number(a.id));
                    if (frozen && Math.abs(U.num(frozen.net) - a.net_total) > 0.01) drift.push(a.approval_number);
                }
                if (drift.length) window.showToast('تنبيه: اختلاف في حساب الخصم بين الطباعة وما سُجّل في المطالبة للموافقات: ' + drift.slice(0, 5).join('، ') + ' — راجع قاعدة الخصم (is_discountable)', 'error');
                // v20 — the print clock, the printing user, the discount % and the part size are fixed NOW; the first print uses them and they are stored with the frozen copy,
                // so a reprint from the reports page is the same document (same date, same age in the medical report, same order, same parts)
                const frozen = { printedAt: new Date().toISOString(), supervisor: U.userDisplayName(), discountPct: DISCOUNT_PERCENT };
                if (isBig) {
                    bigCtx = { approvals: selectedApprovals, claimNumber, claimIndex, dateFrom, dateTo, totalValue, claimType, withReport, asOf: claimUpper(), sign: wantSignFlag(), coversOnly, mainCover, noCovers, visitInv, visitOther, stayBills, single: false, batchSize, ...frozen };
                    snapCtx = bigCtx;
                } else {
                    const signUsed = await signFlag();
                    html = buildClaimHtml(selectedApprovals, claimNumber, dateFrom, dateTo, totalValue, claimType, { preview: false, claimIndex, withReport, asOf: claimUpper(), sign: signUsed, onlyCovers: coversOnly, mainCover, visitInv, visitOther, stayBills, coverGroups: noCovers ? [] : undefined, ...frozen });
                    snapCtx = { approvals: selectedApprovals, claimNumber, claimIndex, dateFrom, dateTo, totalValue, claimType, withReport, asOf: claimUpper(), sign: signUsed, coversOnly, mainCover, single: true, batchSize, ...frozen };
                }
                snapP = saveClaimSnapshot(snapCtx);          // stored once, never changed (insert-only table)
            } catch (pe) {
                console.error('claim print preparation failed', pe);
                window.showToast(`تم إنشاء المطالبة ${esc(claimNumber)} لكن تعذر تجهيز الطباعة: ${U.errMsg(pe)}`, 'error');
            }
            if (html && printWindow) U.writeAndPrint(printWindow, html);
            else if (printWindow && !printWindow.closed) printWindow.close();
            if (snapCtx && wantCoversExcel()) await exportCoversExcel(snapCtx);
            if (snapP) { const sr = await snapP; if (!sr.ok) window.showToast(`المطالبة ${esc(claimNumber)} أُنشئت لكن تعذر حفظ نسخة الطباعة — لن تكون إعادة طباعتها طبق الأصل. ${sr.message || ''}`, 'error'); }
            if (html) window.showToast(`تم إنشاء المطالبة ${esc(claimNumber)} بنجاح`, 'success');
            if (bigCtx) { window.showToast(`تم إنشاء المطالبة ${esc(claimNumber)} — اطبع الأجزاء من نافذة الطباعة`, 'success'); await openPrintCenter(bigCtx); }
            return finishClaim();
        } catch(e) {
            console.error('Claim generation error:', e);
            if (printWindow && !printWindow.closed) printWindow.close();
            const m = String(U.errMsg(e) || '');
            window.showToast(e?.response?.status === 404 && /hi_create_claim|PGRST202/.test(m) ? 'نفّذ ملف hi_workflow_v5.sql في قاعدة البيانات أولاً' : 'خطأ في إنشاء المطالبة: ' + m, 'error');
        } finally {
            _generating = false;
        }
        await searchApprovalsForClaim();
    }
    async function claimNameTaken(name) {
        try {
            const r = await axios.get(`${SUPABASE_URL}/rest/v1/financial_claims?select=id&claim_number=eq.${encodeURIComponent(name)}&limit=1`, { headers: window.getHeaders ? window.getHeaders() : {} });
            return (r.data || []).length > 0;
        } catch (e) { console.warn('claim name check failed', e?.message); return false; }
    }
    // the next final-invoice serial (used only to print the expected numbers on a trial run; a real claim takes its serials from the server)
    async function predictNextSerial(headers) {
        try {
            const cols = ['serial', 'serial_number', 'invoice_serial', 'final_serial', 'invoice_number', 'number'];
            const probe = await axios.get(`${SUPABASE_URL}/rest/v1/final_invoices?select=*&limit=1`, { headers });
            const row = (probe.data || [])[0]; if (!row) return null;
            const col = cols.find(c => row[c] != null && /^\d+$/.test(String(row[c])));
            if (!col) return null;
            const top = await axios.get(`${SUPABASE_URL}/rest/v1/final_invoices?select=${col}&order=${col}.desc&limit=1`, { headers });
            const v = Number((top.data || [])[0]?.[col]);
            return Number.isFinite(v) ? v + 1 : null;
        } catch (e) { console.warn('serial prediction failed', e?.message); return null; }
    }
    async function finishClaim() { _generating = false; await searchApprovalsForClaim(); }
    
    function generateDetailedInvoice(approval, logoUrl, supervisorName, now, claimNumber) {
        let html = `<div class="page-break" style="border: 1px solid #ddd; margin-bottom: 15px; padding: 10px; border-radius: 5px;">
            <div style="background: #2c3e50; color: white; text-align: center; padding: 5px; margin: -10px -10px 10px -10px; border-radius: 5px 5px 0 0;">
                <div style="font-size: 11px;">Goustave Roussy International Egypt</div>
                <div style="font-size: 14px; font-weight: bold;">فاتورة تفصيلية - Detailed Invoice</div>
            </div>
            
            <!-- Full Width Logo Banner -->
            <div style="width: 100%; background: #f8f9fa; text-align: center; padding: 5px 0; margin-bottom: 10px;">
                <img src="${logoUrl}" style="height: 50px; width: auto; object-fit: contain;">
            </div>
            
            <div style="background: #f5f5f5; padding: 6px; margin: 8px 0; border-radius: 4px; font-size: 10px;">
                <div style="display: flex; justify-content: space-between; flex-wrap: wrap;">
                    <span><strong>المريض:</strong> ${esc(approval.patient_name)}</span>
                    <span><strong>الرقم القومي:</strong> ${esc(approval.patient_national_id)}</span>
                    <span><strong>رقم الموافقة:</strong> ${esc(approval.approval_number)}</span>
                    <span><strong>تاريخ الإصدار:</strong> ${esc(approval.issue_date)}</span>
                </div>
                <div style="display: flex; justify-content: space-between; margin-top: 4px;">
                    <span><strong>رقم المطالبة:</strong> ${claimLabelHtml(claimNumber)}</span>
                    <span><strong>التاريخ:</strong> ${now}</span>
                    <span><strong>المشرف:</strong> ${esc(supervisorName)}</span>
                </div>
            </div>`;
        
        const serviceTypes = Object.keys(approval.purchases_by_type);
        let isFirst = true;
        
        for (const typeId of serviceTypes) {
            const typeData = approval.purchases_by_type[typeId];
            if (!isFirst) html += `<hr style="margin: 12px 0; border-top: 1px solid #ccc;">`;
            isFirst = false;
            
            html += `<div style="font-size: 11px; font-weight: bold; background: #e8f4f8; padding: 4px; margin: 6px 0; border-radius: 3px;">نوع الخدمة: ${esc(typeData.type_name)}</div>
            <table style="width: 100%; border-collapse: collapse; font-size: 8px;">
                <thead><tr style="background: #f2f2f2;">
                    <th style="border: 1px solid #ddd; padding: 4px;">الصنف</th>
                    <th style="border: 1px solid #ddd; padding: 4px;">الكمية</th>
                    <th style="border: 1px solid #ddd; padding: 4px;">سعر الوحدة</th>
                    <th style="border: 1px solid #ddd; padding: 4px;">تاريخ الصرف</th>
                    <th style="border: 1px solid #ddd; padding: 4px;">الإجمالي</th>
                </tr></thead>
                <tbody>`;
            
            for (const item of typeData.items) {
                const stay = item.stay_from && item.stay_to;
                html += `<tr><td style="border: 1px solid #ddd; padding: 4px;">${esc(item.item_name)}${item.is_custom ? ' <span style="font-size:7px;color:#555;">(صنف آخر)</span>' : ''}${stay ? `<div style="font-size: 7px; color: #444;">فترة الإقامة: من ${esc(item.stay_from)} إلى ${esc(item.stay_to)}</div>` : ''}</td>
                <td style="border: 1px solid #ddd; padding: 4px;">${item.quantity}${stay ? ' يوم' : ''}</td>
                <td style="border: 1px solid #ddd; padding: 4px;">${fmt(item.unit_price)}${stay ? ' / يوم' : ''}</td>
                <td style="border: 1px solid #ddd; padding: 4px;">${item.service_date || '-'}</td>
                <td style="border: 1px solid #ddd; padding: 4px;">${fmt(item.total)}</td></tr>`;
            }
            
            html += `<tr style="background: #f9f9f9; font-weight: bold;">
                <td colspan="4" style="border: 1px solid #ddd; padding: 4px; text-align: left;">الإجمالي</td>
                <td style="border: 1px solid #ddd; padding: 4px;">${fmt(typeData.subtotal)} ج.م</td>
            </tr></tbody></table>`;
        }
        
        html += _signOn ? `${sigFooter('inv', approval.id)}</div>` : `<div class="sigrow" style="margin-top: 12px; display: flex; justify-content: space-between; padding-top: 8px; font-size: 9px;">
            <div style="width: 150px; text-align: center; border-top: 1px solid #000; padding-top: 3px;">التوقيع</div>
            <div style="width: 150px; text-align: center; border-top: 1px solid #000; padding-top: 3px;">ختم المؤسسة</div>
        </div></div>`;
        
        return html;
    }
    
    // ═══════════════════════════════════════════════════════════════════════════
    // v24 — PER-VISIT SERVICE INVOICES (Stage 2) — one invoice per (approval + category + dispensing date); several services of the same category and day share ONE invoice
    //   Medication · Scan/Radiology · Intervention radiology (scan shape) · Blood transfusion · Consumables — each with its own layout and signature places.
    //   Other categories (lab, pathology, consultations, …) get a generic invoice only when «خدمات أخرى» is ticked. Stay lines, residence and O.R are NOT here (inpatient / ICU / O.R = Stage 3).
    //   Values are the full (pre-discount) values; the discount is shown on the final invoice per category, as before.
    // ═══════════════════════════════════════════════════════════════════════════
    const VISIT_KINDS = {
        'Medication':             { shape: 'med',   color: '#1e5aa8', title: 'فاتورة صرف أدوية', en: 'Medication Dispensing Invoice', dateLabel: 'تاريخ الصرف', sigs: ['الصيدلي (اسم وتوقيع)', 'الطبيب المعالج (اسم وتوقيع)'] },
        'Scan/Radiology':         { shape: 'scan',  color: '#6b3fa0', title: 'فاتورة خدمات الأشعة', en: 'Radiology Services Invoice', dateLabel: 'تاريخ الخدمة', sigs: ['الطبيب الطالب للخدمة (اسم وتوقيع)'] },
        'Intervention_Radiology': { shape: 'scan',  color: '#8a3f7a', title: 'فاتورة الأشعة التداخلية', en: 'Interventional Radiology Invoice', dateLabel: 'تاريخ الخدمة', sigs: ['الطبيب الطالب للخدمة (اسم وتوقيع)'] },
        'Blood Transfusion':      { shape: 'blood', color: '#b3261e', title: 'فاتورة بنك الدم', en: 'Blood Bank Invoice', dateLabel: 'تاريخ الخدمة', sigs: ['مسؤول بنك الدم (اسم وتوقيع)', 'الطبيب المعالج (اسم وتوقيع)'] },
        'Consumables':            { shape: 'cons',  color: '#0f766e', title: 'فاتورة المستلزمات الطبية', en: 'Medical Consumables Invoice', dateLabel: 'تاريخ الصرف', sigs: ['الطبيب / الممرض — Physician / Nurse (اسم وتوقيع)'] }
    };
    const VISIT_SKIP = ['رسوم اقامه'];                        // stay lines are on the final stay bill; O.R services DO get invoices; consultation fees never do
    function visitInvoiceHtml(approval, logoUrl, claimNumber, typeName, date, items, kind, setLabel) {
        const K = kind || { shape: 'gen', color: '#475569', title: `فاتورة خدمات — ${typeName}`, en: 'Services Invoice', dateLabel: 'تاريخ الخدمة', sigs: ['الطبيب المعالج (اسم وتوقيع)'] };
        const th = (t, w) => `<th style="border:1px solid ${K.color};padding:4px;background:${K.color};color:#fff;${w ? 'width:' + w + ';' : ''}">${t}</th>`;
        const td = (v, al) => `<td style="border:1px solid #cbd5e1;padding:4px;text-align:${al || 'center'}">${v}</td>`;
        const total = U.round2(items.reduce((s, i) => s + U.num(i.total), 0));
        let head, rows;
        if (K.shape === 'scan' || K.shape === 'gen') {
            head = th('#', '6%') + th('الخدمة المُجراة') + th(K.dateLabel, '16%') + th('السعر', '16%');
            rows = items.map((i, n) => `<tr>${td(n + 1)}${td(esc(i.item_name) + (U.num(i.quantity) > 1 ? ` <small>× ${esc(i.quantity)}</small>` : ''), 'right')}${td(esc(dmy(date) || date))}${td(fmt(i.total))}</tr>`).join('');
        } else {
            head = th('#', '6%') + th(K.shape === 'blood' ? 'وحدة / خدمة الدم' : K.shape === 'cons' ? 'الصنف (مستلزم طبي)' : 'الصنف') + th('الكمية', '10%') + th('سعر الوحدة', '14%') + th('الإجمالي', '16%');
            rows = items.map((i, n) => `<tr>${td(n + 1)}${td(esc(i.item_name), 'right')}${td(esc(i.quantity))}${td(fmt(i.unit_price))}${td(fmt(i.total))}</tr>`).join('');
        }
        const span = K.shape === 'scan' || K.shape === 'gen' ? 3 : 4;
        const doctor = _signOn && PHYSICIAN_SIGS[typeName];
        const doctorInk = t => (doctor && _SIGS[doctor[0]] && t.includes('الطبيب') ? inkEl(doctor[0], 160, 66, Number(approval.id) || 0, 17, { bottom: 4 }) : '');
        const sigBox = t => `<div style="flex:1;text-align:center;font-size:9px"><div style="height:70px;position:relative">${doctorInk(t)}</div><div style="border-top:1px solid #000;padding-top:3px;margin:0 12px">${t}</div></div>`;
        return `<div class="page-break" data-dn="${esc(K.title)}" style="border:2px solid ${K.color};border-radius:6px;padding:10px;margin-bottom:12px;font-size:10px">
            <div style="background:${K.color};color:#fff;text-align:center;padding:6px;margin:-10px -10px 8px -10px;border-radius:4px 4px 0 0">
                <div style="font-size:10px">Goustave Roussy International Egypt</div>
                <div style="font-size:14px;font-weight:bold">${esc(K.title)} — ${esc(K.en)}</div></div>
            <div style="background:#f8f9fa;text-align:center;padding:4px 0;margin-bottom:8px"><img src="${logoUrl}" style="height:46px;width:auto;object-fit:contain"></div>
            <div style="background:#f5f5f5;padding:6px;border-radius:4px;margin-bottom:8px">
                <div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:4px"><span><strong>المريض:</strong> ${esc(approval.patient_name)}</span><span><strong>الرقم القومي:</strong> ${esc(approval.patient_national_id)}</span>
                    <span><strong>رقم الموافقة:</strong> ${esc(approval.approval_number)}</span><span><strong>الرقم التأميني:</strong> ${esc(approval.insurance_number || '-')}</span></div>
                <div style="display:flex;justify-content:space-between;margin-top:4px"><span><strong>${esc(K.dateLabel)}:</strong> <span style="font-size:12px;font-weight:bold">${esc(dmy(date) || date)}</span></span><span><strong>تاريخ إصدار الموافقة:</strong> ${esc(approval.issue_date)}</span><span><strong>رقم المطالبة:</strong> ${claimLabelHtml(claimNumber)}</span>${setLabel ? `<span><strong>الحالة:</strong> ${esc(setLabel)}</span>` : ''}</div></div>
            <table style="width:100%;border-collapse:collapse;font-size:10px"><thead><tr>${head}</tr></thead><tbody>${rows}
                <tr style="background:#eef2f7;font-weight:bold"><td colspan="${span}" style="border:1px solid #cbd5e1;padding:5px;text-align:left">إجمالي الفاتورة</td><td style="border:1px solid #cbd5e1;padding:5px;text-align:center">${fmt(total)} ج.م</td></tr></tbody></table>
            <div class="sigrow" style="display:flex;gap:16px;margin-top:24px;direction:rtl;break-inside:avoid;page-break-inside:avoid">${K.sigs.map(sigBox).join('')}</div>${_stampVisits ? visitStampHtml(approval.id) : ''}</div>`;
    }
    // organisation stamp only: the names on these invoices (pharmacist, physician, nurse…) sign by hand
    function visitStampHtml(seed) {
        const TS = 147, H = 150, R = stampReach(TS, H, -12);
        return `<div class="sigrow" style="display:flex;justify-content:flex-end;padding:${R.above}px 40px ${Math.max(14, R.below)}px;break-inside:avoid;page-break-inside:avoid"><div style="position:relative;width:220px;height:${H}px">${inkEl('st', TS, TS, seed, 13, { bottom: -12 })}<div style="position:absolute;left:8%;right:8%;bottom:0;border-top:1px solid #000;padding-top:3px;font-size:9px;text-align:center">ختم المؤسسة</div></div></div>`;
    }
    function generateVisitInvoices(approval, logoUrl, claimNumber, withOther) {
        // every service category gets its own invoice per visit (approval + category + dispensing date + setting), EXCEPT consultation fees (كشف / إشراف طبي):
        // those are an add-on claimed on the final invoice, never a service on an invoice. Stay / residence lines are on the final stay bill.
        const M = stayModel(approval), st = new Set();
        Object.values(approval.purchases_by_type || {}).forEach(t => (t.items || []).forEach(x => st.add(settingOf(x, t.type_name, M).setting)));
        const label = st.size > 1 || (st.size === 1 && !st.has('out'));          // name the setting on the invoice only when the approval has a stay / O.R
        let html = '';
        for (const key of Object.keys(approval.purchases_by_type || {})) {
            const t = approval.purchases_by_type[key], name = t.type_name || key;
            if (VISIT_SKIP.includes(name) || name === FEE_TYPE) continue;
            const K = VISIT_KINDS[name], groups = {};
            (t.items || []).forEach(i => {
                if (i.stay_from || i.fee) return;
                const sg = settingOf(i, name, M).setting, d = i.service_date || '-', gk = sg + '|' + d;
                (groups[gk] = groups[gk] || { sg, d, items: [] }).items.push(i);
            });
            Object.values(groups).sort((a, b) => String(a.d).localeCompare(String(b.d))).forEach(g => { html += visitInvoiceHtml(approval, logoUrl, claimNumber, name, g.d, g.items, K, label ? SETTING_AR[g.sg] : ''); });
        }
        return html;
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // v25 — STAGE 3: SETTING OF EVERY LINE (outpatient / inpatient stay / ICU stay / O.R), MIXED-APPROVAL ROWS, CONSULTATION-FEE ROW, FINAL STAY BILLS
    //   Every purchase line belongs to exactly ONE setting, so nothing is counted twice:
    //     O.R category → «or» · date inside an ICU stay → «icu» · date inside an inpatient stay (ward / intermediate / incubator) → «ward» · everything else → «out».
    //   Stay periods come from the approval's own stay lines (stay_from → stay_to; companion / private-nurse lines never define a stay; the discharge day is inside the stay).
    // ═══════════════════════════════════════════════════════════════════════════
    const SETTING_LABEL = { icu: 'ICU', ward: 'Inpatient', or: 'O.R', out: 'Outpatient' };
    const SETTING_AR = { icu: 'عناية مركزة', ward: 'إقامة داخلية', or: 'عمليات', out: 'عيادة خارجية' };
    const FEE_TYPE = 'Medical Care & Consultations';
    function stayModel(approval) {
        const raw = { icu: [], ward: [] };
        const items = [];
        Object.values(approval.purchases_by_type || {}).forEach(t => (t.items || []).forEach(i => items.push({ i, t })));
        items.forEach(({ i }) => {
            if (!(i.stay_from && i.stay_to) || COMPANION_RE.test(i.item_name)) return;
            const k = stayKind(i.item_name);
            if (k) raw[k === 'icu' ? 'icu' : 'ward'].push([String(i.stay_from).slice(0, 10), String(i.stay_to).slice(0, 10)]);
        });
        if (!raw.icu.length && !raw.ward.length) items.forEach(({ i }) => { if (i.stay_from && i.stay_to && !COMPANION_RE.test(i.item_name) && !i.fee) raw.ward.push([String(i.stay_from).slice(0, 10), String(i.stay_to).slice(0, 10)]); });
        return { icu: mergeIntervals(raw.icu), ward: mergeIntervals(raw.ward) };
    }
    function segIndex(M, bucket, d) { return M[bucket].findIndex(([f, t]) => d >= f && d <= t); }
    // → { setting, seg } for one line
    function settingOf(it, typeName, M) {
        const d = /^\d{4}-\d{2}-\d{2}/.test(String(it.service_date || '')) ? String(it.service_date).slice(0, 10) : '';
        const sf = it.stay_from ? String(it.stay_from).slice(0, 10) : '';
        const probe = sf || d;
        if (canonType(typeName) === 'O.R') return { setting: 'or', seg: 0 };
        if (probe) {
            let s = segIndex(M, 'icu', probe); if (s >= 0) return { setting: 'icu', seg: s };
            s = segIndex(M, 'ward', probe); if (s >= 0) return { setting: 'ward', seg: s };
        }
        return { setting: 'out', seg: 0 };
    }
    // «Consultation fees (outpatient visits: 5 × 40 · parenteral-medication visits: 3 × 115)» — visits are counted per date; a visit with an «إشراف طبي» line is a parenteral one
    function feeNote(feeItems) {
        const byDate = {};
        feeItems.forEach(i => { const d = i.service_date || '-'; (byDate[d] = byDate[d] || { sup: false, sum: 0 }); byDate[d].sum += U.num(i.total); if (isSupName(i.item_name)) byDate[d].sup = true; });
        const oral = Object.values(byDate).filter(v => !v.sup), par = Object.values(byDate).filter(v => v.sup);
        const avg = a => U.round2(a.reduce((s, v) => s + v.sum, 0) / a.length);
        const parts = [];
        if (oral.length) parts.push(`زيارات عيادة خارجية: ${oral.length} × ${fmt(avg(oral))}`);
        if (par.length) parts.push(`زيارات أدوية وريدية / حقن: ${par.length} × ${fmt(avg(par))}`);
        return parts.length ? ` <span style="font-size:8px;color:#555;font-weight:normal">(${parts.join(' · ')})</span>` : '';
    }
    // rows of the FINAL invoice: one per (category, setting, fee/non-fee). Settings are named only when the approval really mixes more than one.
    // The discount of a category is split between its rows by value; the last row takes the rounding difference, so the totals equal the category's own discount.
    function finalRows(approval) {
        const M = stayModel(approval), cells = [];
        const present = new Set();
        const types = Object.keys(approval.purchases_by_type || {});
        const perType = types.map(k => {
            const t = approval.purchases_by_type[k], map = {};
            (t.items || []).forEach(i => {
                const s = settingOf(i, t.type_name, M).setting, fee = !!i.fee, key = s + '|' + (fee ? 'f' : 'x');
                present.add(s);
                (map[key] = map[key] || { setting: s, fee, sub: 0, items: [] }); map[key].sub = U.round2(map[key].sub + U.num(i.total)); map[key].items.push(i);
            });
            return { k, t, rows: Object.values(map) };
        });
        const mixed = present.size > 1;
        perType.forEach(({ t, rows }) => {
            const totalDisc = t.isDiscounted ? U.num(t.discount_value != null ? t.discount_value : U.round2(t.subtotal * _pct / 100)) : 0;
            let used = 0;
            rows.forEach((r, n) => {
                r.disc = !t.isDiscounted ? 0 : (n === rows.length - 1 ? U.round2(totalDisc - used) : U.round2(r.sub * _pct / 100));
                used = U.round2(used + r.disc);
                const base = r.fee ? `رسوم الكشف الطبي — Consultation fees${feeNote(r.items)}` : esc(t.type_name);
                cells.push({ type_name: t.type_name, label_html: base + (mixed && !(r.setting === 'or' && canonType(t.type_name) === 'O.R') ? ` <span style="font-size:8px;color:#444">(${SETTING_LABEL[r.setting]})</span>` : ''),
                    subtotal: r.sub, discount_percent: t.isDiscounted ? _pct : 0, discount_value: r.disc, total_after_discount: U.round2(r.sub - r.disc), setting: r.setting, fee: r.fee });
            });
        });
        return cells;
    }
    // ── final bills for the inpatient stay / ICU stay / O.R (style of the ICU bill: navy gradient bar, patient + stay block, one row per service type, totals) ──
    const OR_ROWS = [['open', 'رسم فتح غرفة العمليات'], ['surgeon', 'أتعاب الجراحين'], ['anes', 'أتعاب التخدير'], ['device', 'أجهزة غرفة العمليات'], ['gas', 'غازات'], ['proc', 'إجراءات / عمليات أخرى']];
    function buildStayBills(approval, logoUrl, claimNumber, now) {
        const M = stayModel(approval), flat = [];
        Object.values(approval.purchases_by_type || {}).forEach(t => (t.items || []).forEach(i => { const s = settingOf(i, t.type_name, M); flat.push({ i, t, ...s, kind: stayKind(i.item_name) }); }));
        const bills = [];
        ['icu', 'ward'].forEach(b => M[b].forEach(([f, to], idx) => {
            const mine = flat.filter(x => x.setting === b && x.seg === idx);
            const rows = [], stayLines = mine.filter(x => x.kind && x.i.stay_from);
            rows.push({ name: 'الإقامة — Stay', t: stayLines[0]?.t, sub: U.round2(stayLines.reduce((s, x) => s + U.num(x.i.total), 0)) });
            const rest = mine.filter(x => !(x.kind && x.i.stay_from));
            const extra = {}; rest.filter(x => canonType(x.t.type_name) === 'رسوم اقامه' && !x.i.fee).forEach(x => { const n = String(x.i.item_name || '').replace(/\s*\(صنف آخر.*?\)/, '').trim(); (extra[n] = extra[n] || []).push(x); });
            Object.keys(extra).forEach(n => rows.push({ name: n, t: extra[n][0].t, sub: U.round2(extra[n].reduce((s, x) => s + U.num(x.i.total), 0)) }));
            let cum = 0;                              // the stay rows share ONE category discount: round on the running total so they add up to the final invoice
            rows.forEach(r => { if (!(r.t && r.t.isDiscounted)) return; const prev = U.round2(cum * _pct / 100); cum = U.round2(cum + r.sub); r.disc = U.round2(U.round2(cum * _pct / 100) - prev); });
            const seen = new Set();
            CANON_ORDER.filter(c => c !== 'رسوم اقامه' && c !== 'O.R').forEach(c => { seen.add(c); const xs = rest.filter(x => canonType(x.t.type_name) === c && !x.i.fee); rows.push({ name: c, t: xs[0]?.t, sub: U.round2(xs.reduce((s, x) => s + U.num(x.i.total), 0)), tn: c }); });
            const other = {}; rest.forEach(x => { const c = canonType(x.t.type_name); if (!seen.has(c) && c !== 'رسوم اقامه' && !x.i.fee) (other[c] = other[c] || []).push(x); });
            Object.keys(other).forEach(c => rows.push({ name: c, t: other[c][0].t, sub: U.round2(other[c].reduce((s, x) => s + U.num(x.i.total), 0)), tn: c }));
            bills.push({ kind: b, title: b === 'icu' ? ['فاتورة الرعاية المركزة', 'Intensive Care Patient Bill'] : ['فاتورة الإقامة الداخلية', 'Inpatient Final Bill'], from: f, to, days: nDays(f, to), rows });
        }));
        const orLines = flat.filter(x => x.setting === 'or');
        if (orLines.length) {
            const rows = OR_ROWS.map(([k, name]) => { const xs = orLines.filter(x => orKind(x.i.item_name) === k); return { name, t: xs[0]?.t || orLines[0].t, sub: U.round2(xs.reduce((s, x) => s + U.num(x.i.total), 0)) }; });
            const ds = orLines.map(x => String(x.i.service_date || '').slice(0, 10)).filter(Boolean).sort();
            bills.push({ kind: 'or', title: ['فاتورة غرفة العمليات', 'Operating Room Final Bill'], from: ds[0] || '', to: ds[ds.length - 1] || '', days: 0, rows });
        }
        return bills.map(b => stayBillHtml(approval, logoUrl, claimNumber, now, b)).join('');
    }
    function stayBillHtml(approval, logoUrl, claimNumber, now, b) {
        let before = 0, after = 0;
        const body = b.rows.map((r, n) => {
            const disc = r.disc != null ? r.disc : (r.t && r.t.isDiscounted && r.sub ? U.round2(r.sub * _pct / 100) : 0), net = U.round2(r.sub - disc);
            before = U.round2(before + r.sub); after = U.round2(after + net);
            const td = (v, al) => `<td style="padding:5px 8px;text-align:${al || 'center'};border-bottom:1px solid #e2e8f0">${v}</td>`;
            return `<tr style="background:${n % 2 ? '#fff' : '#f8fafc'}">${td(esc(r.name), 'right')}${td(r.sub ? fmt(r.sub) : '')}${td(disc ? fmt(disc) : (r.sub ? '-' : ''))}${td(r.sub ? fmt(net) : '')}</tr>`;
        }).join('');
        const dd = v => esc(dmy(v) || v || '-');
        const meta = (k, v) => `<tr><td style="color:#555;padding:2px 0;width:38%">${k}</td><td style="font-weight:bold">${v}</td></tr>`;
        return `<div class="page-break" data-dn="${esc(b.title[0])}" style="border:1px solid #c8d8e8;border-radius:6px;padding:10px;margin-bottom:12px;font-size:10px">
            <div style="text-align:center;margin-bottom:6px"><img src="${logoUrl}" style="height:46px;width:auto;object-fit:contain"></div>
            <div style="background:linear-gradient(135deg,#1e3a5f,#2d6a9f);color:#fff;text-align:center;padding:8px 0;border-radius:6px;margin-bottom:8px;-webkit-print-color-adjust:exact;print-color-adjust:exact">
                <div style="font-size:15px;font-weight:bold">${b.title[0]} — ${b.title[1]}</div><div style="font-size:9px;opacity:.85;margin-top:2px">${esc(approval.approval_number)} · ${claimLabelHtml(claimNumber)}</div></div>
            <table style="width:100%;border-collapse:collapse;margin-bottom:8px"><tr>
                <td style="width:50%;vertical-align:top"><table style="width:100%;border:0">${meta('اسم المريض:', esc(approval.patient_name))}${meta('الرقم القومي:', esc(approval.patient_national_id))}${meta('رقم الموافقة:', esc(approval.approval_number))}${meta('الرقم التأميني:', esc(approval.insurance_number || '-'))}</table></td>
                <td style="width:50%;vertical-align:top;border-right:1px solid #dde"><table style="width:100%;border:0">${meta('رقم الفاتورة النهائية:', esc(approval.final_serial ?? '-'))}${meta('تاريخ الطباعة:', esc(now))}${meta(b.kind === 'or' ? 'تواريخ العمليات:' : 'فترة الإقامة:', `${dd(b.from)} → ${dd(b.to)}`)}${b.kind === 'or' ? '' : meta('عدد أيام الإقامة:', `${b.days} يوم`)}</table></td></tr></table>
            <table style="width:100%;border-collapse:collapse;font-size:10px"><thead><tr>
                <th style="padding:6px 8px;text-align:right;color:#000 !important;font-weight:bold">الخدمة / البيان</th><th style="padding:6px 8px;color:#000 !important;font-weight:bold">القيمة قبل الخصم (ج.م)</th><th style="padding:6px 8px;color:#000 !important;font-weight:bold">قيمة الخصم (ج.م)</th><th style="padding:6px 8px;color:#000 !important;font-weight:bold">القيمة بعد الخصم (ج.م)</th></tr></thead>
                <tbody>${body}</tbody>
                <tfoot><tr style="background:#e8f4f8;font-weight:bold"><td style="padding:6px 8px;text-align:right">الإجمالي</td><td style="text-align:center">${fmt(before)}</td><td style="text-align:center">${fmt(U.round2(before - after))}</td><td style="text-align:center;background:#d4edda">${fmt(after)} ج.م</td></tr></tfoot></table>
            ${_signOn ? sigFooter('final', approval.id) : `<div class="sigrow" style="margin-top:18px;display:flex;justify-content:space-between;font-size:9px"><div style="width:150px;text-align:center;border-top:1px solid #000;padding-top:3px">التوقيع</div><div style="width:150px;text-align:center;border-top:1px solid #000;padding-top:3px">ختم المؤسسة</div></div>`}</div>`;
    }

    function generateFinalInvoice(approval, logoUrl, supervisorName, now, claimNumber) {
        // v25: one row per category — and per setting (Inpatient / ICU / O.R / Outpatient) when the approval mixes them; consultation fees are their own row with the visit counts
        const summaryRows = finalRows(approval);
        const grandTotalBeforeDiscount = U.round2(summaryRows.reduce((t, r) => t + r.subtotal, 0));
        const grandTotalAfterDiscount = U.round2(summaryRows.reduce((t, r) => t + r.total_after_discount, 0));
        
        let html = `<div class="page-break" style="border: 1px solid #ddd; margin-bottom: 15px; padding: 10px; border-radius: 5px;">
            <div style="background: #2c3e50; color: white; text-align: center; padding: 5px; margin: -10px -10px 10px -10px; border-radius: 5px 5px 0 0;">
                <div style="font-size: 11px;">Goustave Roussy International Egypt</div>
                <div style="font-size: 14px; font-weight: bold;">فاتورة نهائية - Final Invoice</div>
            </div>
            
            <!-- Full Width Logo Banner -->
            <div style="width: 100%; background: #f8f9fa; text-align: center; padding: 5px 0; margin-bottom: 10px;">
                <img src="${logoUrl}" style="height: 50px; width: auto; object-fit: contain;">
            </div>
            
            <div style="background: #f5f5f5; padding: 6px; margin: 8px 0; border-radius: 4px; font-size: 10px;">
                <div style="display: flex; justify-content: space-between; flex-wrap: wrap;">
                    <span><strong>المريض:</strong> ${esc(approval.patient_name)}</span>
                    <span><strong>الرقم القومي:</strong> ${esc(approval.patient_national_id)}</span>
                    <span><strong>رقم الموافقة:</strong> ${esc(approval.approval_number)}</span>
                    <span><strong>تاريخ الإصدار:</strong> ${esc(approval.issue_date)}</span>
                </div>
                <div style="display: flex; justify-content: space-between; margin-top: 4px;">
                    <span><strong>رقم المطالبة:</strong> ${claimLabelHtml(claimNumber)}</span>
                    <span><strong>التاريخ:</strong> ${now}</span>
                    <span><strong>المشرف:</strong> ${esc(supervisorName)}</span>
                </div>
                <div style="display: flex; justify-content: space-between; margin-top: 4px;">
                    <span><strong>رقم الفاتورة النهائية:</strong> ${esc(approval.final_serial ?? '-')}</span>
                    <span><strong>الرقم التأميني:</strong> ${esc(approval.insurance_number || '-')}</span>
                    <span><strong>قانون الانتفاع:</strong> ${esc(approval.usufruct_law || '-')}</span>
                    <span><strong>الفرع:</strong> ${esc(branchOf(approval.branch))}</span>
                </div>
            </div>
            
            <!-- Summary Table (One row per service type) -->
            <table style="width: 100%; border-collapse: collapse; font-size: 10px; margin: 10px 0;">
                <thead>
                    <tr style="background: #f2f2f2;">
                        <th style="border: 1px solid #ddd; padding: 6px;">نوع الخدمة</th>
                        <th style="border: 1px solid #ddd; padding: 6px;">القيمة قبل الخصم (ج.م)</th>
                        <th style="border: 1px solid #ddd; padding: 6px;">نسبة الخصم</th>
                        <th style="border: 1px solid #ddd; padding: 6px;">قيمة الخصم (ج.م)</th>
                        <th style="border: 1px solid #ddd; padding: 6px;">القيمة بعد الخصم (ج.م)</th>
                    </tr>
                </thead>
                <tbody>
                    ${summaryRows.map(row => `
                        <tr>
                            <td style="border: 1px solid #ddd; padding: 6px;">${row.label_html}</td>
                            <td style="border: 1px solid #ddd; padding: 6px; text-align: center;">${fmt(row.subtotal)}</td>
                            <td style="border: 1px solid #ddd; padding: 6px; text-align: center;">${row.discount_percent > 0 ? row.discount_percent + '%' : '-'}</td>
                            <td style="border: 1px solid #ddd; padding: 6px; text-align: center;">${row.discount_value > 0 ? fmt(row.discount_value) : '-'}</td>
                            <td style="border: 1px solid #ddd; padding: 6px; text-align: center;">${fmt(row.total_after_discount)}</td>
                        </tr>
                    `).join('')}
                </tbody>
                <tfoot>
                    <tr style="background: #e8f4f8; font-weight: bold;">
                        <td style="border: 1px solid #ddd; padding: 6px; text-align: left;"><strong>الإجمالي</strong></td>
                        <td style="border: 1px solid #ddd; padding: 6px; text-align: center;">${fmt(grandTotalBeforeDiscount)}</td>
                        <td style="border: 1px solid #ddd; padding: 6px;"></td>
                        <td style="border: 1px solid #ddd; padding: 6px; text-align: center;">${fmt(grandTotalBeforeDiscount - grandTotalAfterDiscount)}</td>
                        <td style="border: 1px solid #ddd; padding: 6px; text-align: center; background: #d4edda; font-size: 11px;">${fmt(grandTotalAfterDiscount)} ج.م</td>
                    </tr>
                </tfoot>
            </table>
            
            ${_signOn ? sigFooter('final4', approval.id) : `<div class="sigrow" style="margin-top: 30px; display: flex; gap: 10px; direction: rtl; padding: 0 40px; font-size: 9px; break-inside: avoid; page-break-inside: avoid;">${['موظف حسابات المرضى', 'مدير حسابات المرضى', 'مدير الشئون المالية والإدارية', 'يعتمد'].map(l => `<div style="flex: 1 1 0; min-width: 0; margin: 0 8%; padding-top: 3px; border-top: 1px solid #000; text-align: center; height: 60px; box-sizing: border-box;">${l}</div>`).join('')}</div>`}
        </div>`;
        
        return html;
    }
    
    // ═══════════════════════════════════════════════════════════════════════════
    // v6 — automatic medical report (one per approval, printed right after that approval's invoices)
    //   Built ONLY from the approval's dispensed lines + patient/approval data: identification (name, National ID, age, sex, nationality)
    //   is derived from the record, dates are real service dates printed DD/MM/YYYY, so none of the manual-typing mistakes can occur.
    //   Structure follows Insurance_Medical_Report_Template_Spec.md: header, ID table, Diagnosis, [admission], dated encounters, [closing summary], signature + stamp.
    // ═══════════════════════════════════════════════════════════════════════════
    // ── v9: medication TYPE for the medical report ──────────────────────────────
    // service_items has ONE «Medication» category, so the type of a drug is read from its name (brand or generic; the Arabic part is ignored).
    // The first rule that matches wins, in this order: hormonal → targeted → chemotherapy → contrast → anaesthesia.
    // A medication that matches nothing is «supportive» (antibiotics, antiemetics, steroids, fluids, vitamins, calcium, painkillers …).
    // To correct ONE item without touching the patterns, add a lower-case fragment of its name to REPORT_MED_OVERRIDES.
    const REPORT_MED_OVERRIDES = {
        // 'name fragment': any class key of REPORT_GROUPS, e.g. 'chemo' | 'antibiotic' | 'bone' | 'supportive'
    };
    const REPORT_MED_RULES = [
        ['other', /daycare|day care/],   // chemo day-care session fee: a service, not a drug
        ['contrast', /omnipaque|omniscan|iohexol|iodixanol|visipaque|ultravist|optiray|gadolin/],   // contrast media dispensed with a scan
        ['anesthesia', /isoflurane|sevoflurane|desflurane|propofol|atracurium|rocuronium|sugammadex|thiopental|bupivac|sunnypivacaine|precedex|dexmedetomidin|medrelaxmidine|ketam|midazolam|midathetic|lidocaine|lignocaine|debocaine|mepecaine|articaine|alexadricaine|epistigmin|neostigmin/],   // anaesthetics, sedation, neuromuscular blockers / reversal, local anaesthetics
        ['somatostatin', /octreotid|sandostatin|lanreotid|somatuline/],   // somatostatin analogues
        ['hormonal', /letroz|aromalock|femapent|ovutroz|letroume|trexozola|anastroz|aromasin|exemestan|tamoxif|nolvadex|fulvestrant|faslodex|zoladex|goserelin|casodex|bicalutamid|zytiga|abirater|erleada|apalutamid|enzalutamid|xtandi|leuprol|lupron|triptorelin|decapeptyl|megestrol|nateran/],   // anti-cancer endocrine therapy only
        ['targeted', /verzenio|abemaciclib|ibrance|palbokim|palbociclib|kisqali|ribociclib|calquence|acalabrutinib|imbruvica|ibrutinib|venclexta|venetoclax|tasigna|nilotinib|dasatinib|dassiword|imatinib|carcemia|glivec|gefitinib|iressa|erlotinib|tarceva|osimertinib|tagrisso|lapatinib|tykerb|votrient|pazopanib|sunitinib|suninevel|sutent|sorafenib|nexavar|regorafenib|lenvatinib|everolimus|afinitor|jakavi|ruxolitinib|lynparza|olaparib|niraparib|zejula|velcade|bortezomib|lenalidom|immunomide|revlimid|thalidom|vesanoid|\btretinoin|avegra|avastin|abevmy|bevacizum|kadcyla|enhertu|herceptin|herticad|ogivri|trastuz|phesgo|pertuzum|perjeta|rixathon|acellbia|mabthera|rituxim|vectibix|panitumum|erbitux|cetuximab|polivy|adcertis|adcetris|brentuximab|darzalex|daratumum|rybrevant|amivantamab|tecentriq|atezolizumab|keytruda|pembrolizum|opdivo|nivolumab|imfinzi|durvalumab|yervoy|ipilimumab|lobrena|lorbrena|lorlatinib|deruxtecan/],   // targeted agents, monoclonal antibodies, immunotherapy, CDK4/6, PARP, kinase and proteasome inhibitors
        ['chemo', /endoxan|cyclophosph|holoxan|ifosfam|tabine|cytarabin|cytosar|eupizar|gemciabin|gemcitab|gemzar|bleocel|bleomycin|capecitab|capecitagit|xeloda|carbotinol|carboplatin|cisplatin|oxaliplatin|paclitax|unitaxel|taxol|docetax|eutaxer|taxotere|doxorubic|doxorex|adricin|adriamycin|epirubicin|idarubicin|daunorubicin|etopul|etoposid|vepesid|fludara|fludarabin|cladribine|cosmegen|dactinomycin|dacarbazin|irinotel|irinovar|irinotecan|topotecan|hydroxyurea|mercaptopurin|purinethol|methotrexate|unitrexate|\bmtx\b|pemetrex|eupitrexed|alimta|melphalan|myleran|busulfan|santrone|mitoxantron|mitomycin|mustbenda|bendamustin|navelbine|vinorelbin|vinblastin|vinracine|vincristin|oncovin|spectrila|asparaginase|erwinase|lonsurf|temodal|temozolom|chemtheraz|evralicare|unistin|utoral|azacitidine|vidaza|decitabine|\b5-?fu\b|fluorouracil|chemtherez/],   // cytotoxic chemotherapy
        ['chemoprotect', /folinobiogen|nyrin|uromes|mesna|leucovorin|calcium folinate|dexrazox|amifostin|rasburic/],   // rescue / protectants given with chemotherapy
        ['hematopoietic', /filgrastim|zarzio|geneleukim|nplate|romiplostim|neupogen|pegfilgrastim|epoetin|eprex|darbepoetin|versapenia|eltrombopag|mozifor|plerixafor/],   // G-CSF, thrombopoietin and erythropoietin products
        ['immuno', /sandimmun|neoral|cyclospor|prograf|adport|tacrolim|cellcept|mycophenol|simponi|golimumab|actemra|tocilizumab|azathioprin|imuran/],   // immunosuppressants and non-oncology biologics
        ['endocrine', /euthyrox|t4-thyro|levothyrox|carbimazol|steronate|norethister|desmopressin|cabergolin/],   // thyroid and other non-cancer hormones
        ['corticosteroid', /dexamethason|methabiogen|epicopred|prednisol|predsol|xilone|methylpred|solu-medrol|hydrocortison|cortilon|betafos|betamethason/],   // systemic corticosteroids
        ['antiemetic', /ondametic|ondansetron|danset|danasetron|ondalenz|rotadansetron|granitryl|em ex|granisetron|palono|emegrand|palotech|emend|aprepitant|vomifraton|primperan|metoclop|motilium|domperidon/],   // 5-HT3 / NK1 antagonists, metoclopramide, domperidone
        ['analgesic', /adwiflam|anti-cox|celecoxib|diclac|dolphin|olfen|diclofenac|declophen|medexaflam|amadol|tramadol|fentanyl|fentadure|nalfin|nalufine|nalbuphin|sunny morph|morphin|paracetamol|cetal|pentamol|paracpimol|rotapyrtic|medalgesic|ibuprofen|adolor|ketorol|brufen|alphintern|xolamol|oplex|ibuprofin|sunnymorph/],   // analgesics, NSAIDs, opioids
        ['antifungal', /ambisome|conazoglob|fluconazol|unifungi|fungican|trefluc|ergoconazol|fungilimit|vfend|voricon|ecalta|candistan|micona|terbin|lamifen|nystatin|itracon|miconaz|naviluca/],   // antifungals
        ['antiviral', /aciclovir|acyclovir|aciglotir|acivirax|zovirax|virustat|valcyte|valganciclovir|ganciclovir|gavir/],   // antivirals
        ['antibiotic', /alfaclindamycin|clindam|amikacin|\be mox|\be-mox|\bemox|megamox|augmentin|ultracillin|sulbin|validoctam|cefaxone|epicphin|ceftriax|pimfast|kempopim|cefepim|cefotax|plucefox|zavicefta|fortum|velosef|duricef|ciprocin|\bcipro|quinospan|levofloxacin|lebactovo|tavanic|moxiflox|colomy|colixin|rotacolibiotic|colisti|vanco|vetopharm|tygacil|tigacyclex|tegasterk|linezol|averozolid|elixozolid|linezox|lizezomentin|oxazolid|ameropem|winpenem|sunnymerop|meropenem|tazocin|zithotrac|azyldrox|azithro|metrogypton|cidogyl|flazol|trichogyl|metronidazol|flagyl|septazole|sutrim|co-trimoxazol|epigent|gentamicin|macrofuran|vibramycin|mupirax|mupiro|fusidic|unistafusin|gramycin|gastrobiotic|rifaximin|xithrone|zactaject|aztreonam|trustnal|bivatracin|tobrin|amoxicillin|ampicillin|sulfamethoxazol|trimethoprim|averzolid/],   // antibacterials (incl. topical antibacterials)
        ['topical', /dexatrol|epidexone|tobradex|kenacomb|quadriderm|daktacort|texacort|babay|helarium|hepta panthenol|extrauma|algesal|ointment|cream|oral spray|orex|tears naturale|betadine|uccmadin|oxogen peroxide|lead sub acetate|calamine|hyfresh|tantum|polyfresh|sediproct|iruxol|faktu|rivivoderm|revivoderm|hyalo|frost topical|sulfax|thrombexx|gtn|ekmasonid|wouncure|topical powder/],   // non-anti-infective creams, ointments, eye/ear drops, antiseptics
        ['bone', /xgeva|prolia|denosumab|osteozomet|bonemic|calbitin|zoledron|solu-?cortef|سوليوكورتيف|zometa|bone care|alfacalcidol|cal preg|d\.dep|\bcalcium\b(?! gluconate)|sunnyshift|boneimc/],   // bone-modifying agents, calcium, vitamin D
        ['vitamin', /folic|b-com|vitayami|feroglobin|ruta-c|octozinc|zinctron|methyltechno|methylcobal|carnitol|l-carnitine|omega-3|sideral|\biron\b|ferro|ferrous|vitamin|\bzinc\b|milga|c-retard/],   // vitamins, minerals, supplements
        ['anticoag', /clexane|enoxaparin|arixtra|fondaparinux|heparin|eliquis|apixaban|rivaflowva|rivarospire|rivaroxaban|brilique|ticagrelor|aggrex|clopex|clopidogrel|juspirin|aspirin|sedonase|streptokinase|warfarin|juspr|iksaront|pixcolt|andoriv/],   // anticoagulants, antiplatelets, thrombolytics
        ['hemostatic', /dicynone|ethamsylat|tranex|hemoxamine|haemokion|novoseven|etamsylat|vitamin k/],   // hemostatics
        ['antidiabetic', /insulin|lantus|actrapid|diamicron|galvus|forxiga|metformin|glucophage|gliclazid/],   // antidiabetics and insulin
        ['antihistamine', /\bavil|zyrtec|levohistam|nostamine|chlorpheniramine|cetirizin|loratadin/],   // antihistamines
        ['respiratory', /ambroxol|bronchicum|pulmicort|flixotide|asmakast|montelukast|ipratropium|asmatropim|aminophylline|farcolin|acetylcysteine|mucobrave|tussistop|salbutamol/],   // respiratory agents and mucolytics
        ['renal', /renavelamer|sevelamer|urosolvin|omnic|tamsulosin|no uric|feburic|allopurinol|febuxostat|aminorenocare|ketosteril|starkoprex|viavag|tadalafil|sildenafil/],   // renal, urological, gout
        ['neuro', /levepex|levnoseiz|tiratam|levetiracetam|phenytin|phenytoin|epicopentin|octoconval|gabalepsy|conventin|andopentin|gralipentin|gabapentin|duloxetin|tryptizol|amitriptylin|quetiapin|melatonin|night calm|sirdalud|tizanidin|dantrelax|chloral|olapex|olanzapin|karbalta|inadilvox|epilog|cerebromab/],   // anticonvulsants, neuropathic-pain agents, psychotropics, muscle relaxants
        ['cardio', /amlodipin|amillo|amilo|vasopine|regcor|norvasc|aldomet|bisocard|concor|bisoprolol|carvid|carvedilol|captopril|cardura|cardixin|digoxin|cordarone|amiodaron|exforge|erastapex|nitromak|nitronal|nitrong|isoptin|verapamil|inderal|propranolol|procoralan|vastarel|metacardia|tritace|ramipril|rosuvastatin|\bator\b|lipona|selokenzoc|metoprolol|lasilactone|furosemid|spironolacton|midodrine|omegapress|trental|daflon|nimodopin|nimodipin|epilat|nevilob|nebivolol|examide|betacor|alkapress|amiron|aprezine|bradipect|tareg|fleboton|methyldopa|diosmin/],   // cardiovascular, lipid-lowering, diuretics, vasoactive
        ['critical', /adrenamax|adrenalin|epinephrin|noradrenalin|norephrine|levopharine|dobutamin|ephedrin|atropin|phenylephrin|vasopressin/],   // emergency / critical-care vasoactive drugs
        ['fluids', /glucose|sodium chloride|ringer|potassium|magnesium sulf|sodium bicarbonate|mannitol|calcium gluconate|sterile water|purified water|glycophos|dextrose|sanso potassium|voluven|human albumin|albumin/],   // IV fluids, electrolytes, plasma expanders
        ['nutrition', /amiparen|aminoleban|kidmin|aminoven|smofkabiven|dipeptiven|addaven|forticare|ensure|pediasure|peptamen|neo-mune|blendra|supportan|bio gainers|growth formula|paediment|nutri/],   // parenteral and enteral nutrition
        ['gastro', /downoprazole|esmatac|ezogast|esovaxole|esomeprazol|neximash|pangestazol|pantopi|antopral|pantroglob|protofix|pantoprazol|rabep|controloc|esmoproton|futapan|vonoprazan|famotak|famotidin|antodine|mucosta|ganaton|itomash|alkapride|flatidyl|gasiflatyl|simethicon|stomigas|constipride|duphalac|golden lax|minalax|picolax|enemax|glycerin magnesia|lolawest|mepasil|hepamarin|lacteol|enterogermina|pravotin|racecarrhea|stoprrhea|lopranest|loperamid|eucarbon|spasmofree|visceralgine|spasmotalin|gast-reg|gastro|treato ulc|ambezim|bengride|purgaton|bional|epicogel|glycerin|conistova|tritone|prucalopride/],   // acid suppression, motility, laxatives, antispasmodics, probiotics, hepatic
    ];
    function classifyMedication(itemName) {
        const n = String(itemName || '').toLowerCase().replace(/\s+/g, ' ');
        for (const k of Object.keys(REPORT_MED_OVERRIDES)) if (k && n.includes(String(k).toLowerCase())) return { group: REPORT_MED_OVERRIDES[k], rule: 'override: ' + k };
        for (const [g, re] of REPORT_MED_RULES) { const m = re.exec(n); if (m) return { group: g, rule: m[0] }; }
        return { group: 'supportive', rule: '' };
    }
    const REPORT_GROUPS = [
        ['labs', 'Labs'],
        ['chemo', 'Chemotherapy'],
        ['targeted', 'Targeted therapy / immunotherapy'],
        ['hormonal', 'Hormonal treatment'],
        ['somatostatin', 'Somatostatin analogues'],
        ['chemoprotect', 'Chemotherapy rescue / protectants'],
        ['hematopoietic', 'Hematopoietic growth factors'],
        ['immuno', 'Immunosuppressants & biologics'],
        ['corticosteroid', 'Corticosteroids'],
        ['antiemetic', 'Antiemetics & prokinetics'],
        ['analgesic', 'Analgesics & anti-inflammatory'],
        ['antibiotic', 'Antibiotics'],
        ['antifungal', 'Antifungals'],
        ['antiviral', 'Antivirals'],
        ['bone', 'Bone agents, calcium & vitamin D'],
        ['vitamin', 'Vitamins & minerals'],
        ['gastro', 'Gastrointestinal & hepatic'],
        ['anticoag', 'Anticoagulants / antiplatelets / thrombolytics'],
        ['hemostatic', 'Hemostatics'],
        ['cardio', 'Cardiovascular'],
        ['antidiabetic', 'Antidiabetic / insulin'],
        ['respiratory', 'Respiratory & mucolytics'],
        ['antihistamine', 'Antihistamines'],
        ['neuro', 'Neuro-psychiatric / anticonvulsants / muscle relaxants'],
        ['endocrine', 'Endocrine (thyroid & other hormones)'],
        ['renal', 'Renal / urological / gout'],
        ['fluids', 'IV fluids & electrolytes'],
        ['nutrition', 'Nutritional support'],
        ['topical', 'Topical, eye / ear & antiseptics'],
        ['critical', 'Emergency & critical-care drugs'],
        ['supportive', 'Other supportive medications'],
        ['anesthesia', 'Anaesthetics & sedation'],
        ['contrast', 'Contrast media'],
        ['blood', 'Blood transfusion'],
        ['radiology', 'Radiology / Investigations'],
        ['pathology', 'Pathology'],
        ['procedures', 'Procedures / Interventions'],
        ['consult', 'Medical care & consultations'],
        ['specialty', 'Specialty & therapy services'],
        ['accommodation', 'Accommodation'],
        ['other', 'Other services']
    ];
    // category (service_types.type_name) → report group; medication is split by drug name (chemo / targeted / hormonal / supportive …, see classifyMedication)
    function reportClassify(typeName, itemName, medClass) {
        const c = canonType(typeName), n = String(itemName || ''), mc = String(medClass || '').trim().toLowerCase();
        switch (c) {
            case 'Medication': return /ursodeoxychol|ursodiol|exosirylic/i.test(n) ? 'gastro' : (mc || classifyMedication(n).group);
            case 'Consumables': return 'supplies';
            case 'Lab Investigation': return 'labs';
            case 'Blood Transfusion': return 'blood';
            case 'Intervention_Radiology': case 'O.R': return 'procedures';
            case 'Pathology': return 'pathology';
            case 'Scan/Radiology': return 'radiology';
            case 'Medical Care & Consultations': return 'consult';
            case 'Specialty & Therapy Services': return 'specialty';
            case 'رسوم اقامه': return 'accommodation';
            case 'Other_Services': return 'other';
        }
        const t = String(c).toLowerCase();                       // unknown category: best-effort by words
        if (/medicat|دواء|ادوية|أدوية|صيدل/.test(t)) return mc || classifyMedication(n).group;
        if (/consumable|مستهلك|مستلزم|suppl/.test(t)) return 'supplies';
        if (/lab|معمل|تحليل|تحاليل/.test(t)) return 'labs';
        if (/blood|دم/.test(t)) return 'blood';
        if (/patholog|باثولوج|عينات/.test(t)) return 'pathology';
        if (/interven|عمليات|جراح|^o\.?r$/.test(t)) return 'procedures';
        if (/scan|radiol|اشع|أشع/.test(t)) return 'radiology';
        if (/اقام|إقام|accommod|room|رعاية مركزة|الرعاية المركزة|الرعاية المتوسطة|حضان/.test(t)) return 'accommodation';
        if (/consult|medical care|استشار|رعاي/.test(t)) return 'consult';
        if (/specialty|therapy|علاج/.test(t)) return 'specialty';
        if (/اقام|إقام|accommod|room/.test(t)) return 'accommodation';
        return 'other';
    }
    // v8 · ICU patients — the medical report is built from the ICU residence lines (stay periods + devices), not only from dated drug lines
    const ICU_DEV_RULES = [
        [/الاكسجين المستخدم عن طريق جهاز التنفس|الأكسجين المستخدم عن طريق جهاز التنفس/, 'oxygen delivered through the ventilator'],
        [/جهاز التنفس الصناعي/, 'mechanical ventilation'],
        [/المونيتور|مونيتور/, 'continuous cardiac / vital-signs monitoring'],
        [/مضخة محاليل|سرنجة محاليل/, 'infusion / syringe pump therapy'],
        [/الاكسجين|الأكسجين/, 'oxygen therapy'],
        [/مرتبة هوائية/, 'air mattress (pressure-ulcer prevention)'],
        [/قسطرة وريدية/, 'central venous catheter insertion'],
        [/صدمات كهربائية/, 'cardiac defibrillation']
    ];
    function icuCollect(icu, typeName, it) {
        const nm = String(it.item_name || '');
        if (reportClassify(typeName, nm, '') !== 'accommodation') return;
        if (/الرعاية المركزة/.test(nm) && /[اإ]قام/.test(nm) && it.stay_from && it.stay_to) { icu.core.push([it.stay_from.slice(0, 10), it.stay_to.slice(0, 10)]); return; }
        for (const [re, label] of ICU_DEV_RULES) {
            if (!re.test(nm)) continue;
            const d = icu.dev[label] = icu.dev[label] || { days: 0, times: 0 };
            if (it.stay_from) d.days += Number(it.quantity) || 0; else d.times += Number(it.quantity) || 0;
            return;
        }
    }
    function mergeIntervals(list) {
        const a = list.slice().sort((x, y) => x[0].localeCompare(y[0])), out = [];
        for (const [f, t] of a) { const l = out[out.length - 1]; if (l && f <= l[1]) { if (t > l[1]) l[1] = t; } else out.push([f, t]); }
        return out;
    }
    // Egyptian national ID: d1 century (2→19xx, 3→20xx), d2-7 YYMMDD, d13 odd=male / even=female
    function parseNationalId(nid, ref) {
        const s = String(nid || '').replace(/\D/g, '');
        if (s.length !== 14 || !/^[23]/.test(s)) return { valid: false, age: null, ageText: '', sex: '' };
        const y = (s[0] === '2' ? 1900 : 2000) + Number(s.slice(1, 3)), m = Number(s.slice(3, 5)), d = Number(s.slice(5, 7));
        if (m < 1 || m > 12 || d < 1 || d > 31) return { valid: false, age: null, ageText: '', sex: '' };
        const now = ref || new Date();
        let age = now.getFullYear() - y;
        if (now.getMonth() + 1 < m || (now.getMonth() + 1 === m && now.getDate() < d)) age--;
        if (age < 0 || age > 120) return { valid: false, age: null, ageText: '', sex: '' };
        return { valid: true, age, ageText: age < 18 ? `${age} year${age === 1 ? '' : 's'}` : String(age), sex: Number(s[12]) % 2 ? 'male' : 'female' };
    }
    const dmy = iso => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || '')); return m ? `${m[3]}/${m[2]}/${m[1]}` : ''; };
    const cleanName = s => String(s || '').replace(/\s+/g, ' ').trim();
    // The report is written in English: of a bilingual catalogue name ("CBC — صورة دم كامله", "VALCYTE 450 mg -tab-ROCHE - فالسايت …") keep the Latin part,
    // and drop pack / manufacturer tails ("-TAB-ROCHE", "-VIAL-HIKMA", "-BOTTLE-OTUSKA EGYPT"). Arabic-only names stay as they are.
    function reportName(raw) {
        const s = cleanName(raw);
        const parts = s.split(/\s+[-—–]\s+/).map(x => x.trim()).filter(Boolean);
        const lat = parts.filter(x => /[A-Za-z]/.test(x) && !/[\u0600-\u06FF]/.test(x));
        if (!lat.length) { const tr = arEn(s); if (tr) return tr; }      // v10: Arabic-only catalogue name with a known English term (ECG, …)
        let out = lat.length ? lat.join(' - ') : s;
        out = out.replace(/\s*-\s*(TAB|TABS|TABLETS?|CAPS?|CAPSULES?|VIALS?|AMPS?|AMPOULES?|BOTTLE|INJ|INF|INFUS|SYRUP|SUSP|SUPP|CREAM|OINT|GEL|DROPS?|SACHETS?|SPRAY|PEN|PFS|CART)\b[\s\S]*$/i, '');
        out = out.replace(/[\s\-–—]+$/, '').replace(/^[\s\-–—]+/, '');
        out = out.replace(/\(\s+/g, '(').replace(/\s+\)/g, ')').replace(/\s{2,}/g, ' ');       // «SGPT (ALT )» → «SGPT (ALT)»
        return out || s;
    }
    // v16 — a medication is written in the report by its ACTIVE INGREDIENT + strength + dosage form («Paclitaxel 300 mg Vial»), never by its trade name.
    // Source: the completed catalogue (service_items_backup.active_ingredient / strength / dosage_form, sql/hi_med_standard_names.sql).
    // Items that have no catalogue row (or one-off «صنف آخر» lines) return '' and keep the old cleaned catalogue name.
    function stdMedName(p) {
        const s = p && p.service_items_backup; if (!s || (p && p.custom_item_name)) return '';
        const ai = cleanName(s.active_ingredient), st = cleanName(s.strength), df = cleanName(s.dosage_form);
        if (ai && df) return [ai, st, df].filter(Boolean).join(' ');
        const sn = cleanName(String(s.standard_name || '').replace(/\s*\([^)]*\)\s*$/, ''));     // standard name without the «(Brand)» tail
        return sn;
    }
    // what must be right BEFORE a report is printed (shown in red on a preview, asked about before a real claim)
    function reportIssues(approval) {
        const out = [];
        const today = U.localISODate ? U.localISODate() : new Date().toISOString().slice(0, 10);
        const dates = [];
        for (const t of Object.values(approval.purchases_by_type || {})) for (const it of t.items) if (/^\d{4}-\d{2}-\d{2}/.test(it.service_date || '')) dates.push(it.service_date.slice(0, 10));
        if (dates.some(d => d > today)) out.push('يوجد تاريخ صرف مستقبلي — راجع البيانات');
        if (!parseNationalId(approval.patient_national_id).valid) out.push('الرقم القومي غير صالح — تعذر استنتاج السن والنوع');
        if (!cleanName(approval.diagnosis)) out.push('التشخيص غير مُسجَّل لهذه الموافقة');
        // v22: stay checks — an ICU residence line saved without its period, and a stay period outside the approval's own frame.
        //      Bills dated outside a stay are ordinary outpatient visits (never an error).
        const dI = dateIssues(approval);
        if (dI.icuNoDates) out.push('إقامة الرعاية المركزة بدون فترة (من – إلى) — لن تظهر مدة الإقامة في التقرير');
        if (dI.outside.length) out.push('فترة إقامة تقع خارج فترة الموافقة (من تاريخ الإصدار إلى الانتهاء) — راجع تواريخ الإقامة');
        return out;
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // v10 — INPATIENT / ICU / O.R. medical report
    //   Outpatients keep the dated-encounter layout above. A patient with a stay period (ICU, intermediate care, ward, incubator) or with
    //   O.R. service items gets a written report instead, built ONLY from the saved lines:
    //     1. Admission     — where the patient stayed and for how many days (ICU is always «via the Emergency Department»)
    //     2. Operation     — the O.R. items define the procedure; the fee / device / gas / anaesthesia items complete the description
    //     3. ICU course    — respiratory support, monitoring, pumps, oxygen, air mattress, nursing + specialist care (from the ICU lines)
    //     4. Procedures    — dated: central line, intubation, defibrillation, dialysis, chest tube, interventions
    //     5. Daily course  — per day: investigations (grouped into panels), imaging, treatment written by purpose, blood products;
    //                        consecutive identical days are merged into one range
    //     6. Nursing care  — what the consumed supplies show was actually done (intubation, suction, urinary catheter, NG feeding …)
    //     7. Summary
    //   The day count is the same rule as the bill: discharge date − admission date, a same-day stay counts as 1 day.
    // ═══════════════════════════════════════════════════════════════════════════
    // Arabic-only catalogue names → English wording for the (English) report. First match wins. Extend freely.
    const AR_EN_TERMS = [
        [/رسم قلب بالصدى|ايكو|إيكو/, 'Echocardiogram'],
        [/رسم قلب 24 ساعة|الهولتر/, 'Holter monitoring'],
        [/^\s*رسم (?:ال)?قلب(?: عادي| العادى)?\s*$/, 'ECG'],
        [/أشعة (?:على )?(?:ال)?صدر|اشعة (?:على )?(?:ال)?صدر/, 'Chest X-Ray'],
        [/مقطعية/, 'CT scan'],
        [/رنين/, 'MRI'],
        [/موجات صوتية|سونار/, 'Ultrasound'],
        [/تركيب انبوبة صدرية|تركيب أنبوبة صدرية/, 'Chest tube insertion'],
        [/تركيب قسطرة وريدية|قسطرة وريدية/, 'Central venous catheter insertion'],
        [/تركيب قسطرة (?:عادية|عانة|سره)/, 'Urinary / suprapubic catheter insertion'],
        [/جلسة غسيل بروتوني/, 'Peritoneal dialysis session'],
        [/جلسة غسيل كلوي/, 'Hemodialysis session'],
        [/رسم تركيب قسطرة/, 'Dialysis catheter insertion'],
        [/فتح خراج/, 'Abscess incision and drainage'],
        [/منظار قنوات مراري/, 'ERCP'],
        [/منظار مرئ ومعدة/, 'Upper GI endoscopy'],
        [/منظار قولون/, 'Colonoscopy'],
        [/استئصال المرارة/, 'Laparoscopic cholecystectomy'],
        [/مناظير البطن/, 'Laparoscopic surgery'],
        [/جراحة القلب المفتوح/, 'Open-heart surgery'],
        [/جلسة جهاز الاستنشاق/, 'Nebulizer session'],
        [/جلسة تمارين|جلسة مساج|جلسة كهربائية|جلسة ليزر/, 'Physiotherapy session'],
        [/الكشف بواسطة الاستشار/, 'Consultant examination'], [/الكشف بواسطة الخبير/, 'Expert examination'], [/الكشف بواسطة الأخصائي|الكشف بواسطة الاخصائي/, 'Specialist examination'], [/تشاور بين استشاريين/, 'Inter-consultant consultation'],
        [/غسيل المعدة/, 'Gastric lavage'],
        [/بذل (?:البلوري|البطن)/, 'Aspiration / paracentesis']
    ];
    const arEn = s => { const t = String(s || ''); for (const [re, en] of AR_EN_TERMS) if (re.test(t)) return en; return ''; };

    const ICU_SUPPORT = [                                // residence lines of an ICU patient → what was delivered
        ['ventO2',   /الاكسجين المستخدم عن طريق جهاز التنفس|الأكسجين المستخدم عن طريق جهاز التنفس/],
        ['vent',     /جهاز التنفس الصناعي/],
        ['monitor',  /المونيتور|مونيتور/],
        ['pump',     /مضخة محاليل|سرنجة محاليل/],
        ['o2',       /الاكسجين|الأكسجين/],
        ['mattress', /مرتبة هوائية/],
        ['cvp',      /قسطرة وريدية/],
        ['shock',    /صدمات كهربائية|صدمات القلب/]
    ];
    // the consumed supplies → what nursing / procedures they show (several supplies map to ONE phrase; brands never appear)
    const SUPPLY_RULES = [
        ['intub',   'endotracheal intubation',                 /e\.?\s?t\.?\s?tube|endotracheal|انبوبة حنجرية|حنجرية/i],
        ['trach',   'tracheostomy tube care',                  /tube trach|tracheost|شق حنجري/i],
        ['circuit', 'mechanical ventilation (ventilator circuit)', /circuit ventilator|ventilator circuit|وصله تنفس|وصلة تنفس/i],
        ['suction', 'airway suctioning',                       /suction catheter|catheter suction|قسطرة سكشن|شفط قسطرة|سكشن/i],
        ['ambu',    'manual ventilation (Ambu bag)',           /ambo ?bag|ambu ?bag|امبوباج/i],
        ['airway',  'oropharyngeal airway',                    /air ?way|ممر هوائ/i],
        ['cvc',     'central venous access',                   /central venous|\bcvc\b|سنتر لاين/i],
        ['foley',   'urinary catheterization',                 /foley|nelaton|فولي|نيلتون|urine bag|كيس بول/i],
        ['ngt',     'nasogastric tube feeding',                /ryle|nasogastric|\bngt?\b|رايل|معدية/i],
        ['gluc',    'bedside blood-glucose monitoring',        /glucose|lancet|care ?sense|strips|شريط سكر|شكاكة|جهاز سكر/i],
        ['ecg',     'continuous ECG monitoring',               /electrode|الكترود/i],
        ['iv',      'IV access / infusion therapy',          /i\.?v ?set|iv ?cannula|cannula|كانيولا|stop?c?ock|3 way|محبس|diflow|infusion set|وريد جهاز/i],
        ['drain',   'surgical wound drainage',                 /portovac|drain|بورتوفاك/i],
        ['chest',   'chest drain care',                        /انبوبة صدرية|chest tube|intercostal/i],
        ['wound',   'aseptic wound dressing',    /gauze|cotton|surgical gauze|dressing|شاش|قطن|غيار|bandage/i],
        ['hyg',     'bedside hygiene care', /diaper|gown|حفاض|جاون/i]
    ];
    const LAB_PANELS = [                                 // [label, regex, list the tests in brackets]
        ['CBC',                  /\bcbc\b|complete blood|صورة دم/i, false],
        ['ABG',                  /\babg\b|blood gas/i, false],
        ['cultures',             /culture|c\/s|sensitivity/i, true],
        ['renal function',       /urea|\bbun\b|creatinine|egfr|uric/i, true],
        ['electrolytes',         /sodium|potassium|chloride|calcium|magnesium|phosph/i, true],
        ['liver function',       /sgpt|sgot|\balt\b|\bast\b|bilirubin|albumin|alk(?:aline)? phos|ggt/i, true],
        ['coagulation profile',  /\binr\b|\bpt\b|\bptt\b|aptt|prothrombin|fibrinogen|d-?dimer/i, true],
        ['cardiac markers',      /troponin|ck-?mb|\bbnp\b|\bldh\b/i, true],
        ['inflammatory markers', /\bcrp\b|procalcitonin|\besr\b/i, true],
        ['glucose',              /glucose|\brbs\b|hba1c/i, true]
    ];
    const TREAT_LABEL = {                                // drug class → how it reads in a treatment plan
        antibiotic: 'Antibiotic therapy', antifungal: 'Antifungal therapy', antiviral: 'Antiviral therapy',
        gastro: 'Gastric protection / GI therapy', anticoag: 'Anticoagulation', hemostatic: 'Hemostatic agents',
        cardio: 'Cardiovascular drugs', critical: 'Vasoactive / emergency drugs', fluids: 'IV fluids and electrolyte correction',
        nutrition: 'Nutritional support', analgesic: 'Analgesia / antipyretic', antiemetic: 'Antiemetic',
        corticosteroid: 'Corticosteroids', neuro: 'Neuro-psychiatric / anticonvulsant therapy', respiratory: 'Respiratory therapy',
        antidiabetic: 'Glycemic control', renal: 'Renal / urological drugs', supportive: 'Other supportive medications',
        anesthesia: 'Sedation / anaesthesia', hematopoietic: 'Hematopoietic growth factors', vitamin: 'Vitamins & minerals',
        bone: 'Bone agents, calcium & vitamin D', immuno: 'Immunosuppressants', endocrine: 'Endocrine therapy', topical: 'Topical therapy'
    };
    const OR_GRADE = [[/بسيطة/, 'simple'], [/صغرى/, 'minor'], [/متوسطة/, 'intermediate'], [/كبرى/, 'major'], [/متقدمة/, 'advanced'], [/مهارة خاص/, 'special-skill'], [/ذات طابع خاص/, 'special']];
    const OR_DEVICE_EN = [[/c-?arm/i, 'C-arm fluoroscopy'], [/الكي الكهربائي|الدياثرمى/, 'electrocautery'], [/ميكروسكوب/, 'operating microscope'], [/صدمات القلب/, 'defibrillator'],
        [/مونيتور/, 'monitor'], [/تنفس صناعي/, 'mechanical ventilator'], [/ثاقب|منشار/, 'power drill / saw'], [/الفاكو|الكتاراكت|عدسه/, 'phaco / cataract equipment']];
    const GENERAL_AN = /propofol|sevoflurane|isoflurane|desflurane|thiopental|ketam|atracurium|rocuronium|sugammadex|fentanyl|precedex|dexmedetomidin|midazolam/i;
    const LOCAL_AN = /bupivac|sunnypivacaine|lidocaine|lignocaine|debocaine|mepecaine|articaine/i;

    function orKind(name) {
        const n = String(name || '');
        if (/رسم فتح غرفة العمليات/.test(n)) return 'open';
        if (/أتعاب جراح/.test(n)) return 'surgeon';
        if (/أتعاب تخدير|إشراف طبي استشاري التخدير/.test(n)) return 'anes';
        if (/^\s*جهاز|رسم جهاز/.test(n)) return 'device';
        if (/غاز الأكسجين بغرفة العمليات/.test(n)) return 'gas';
        return 'proc';
    }
    const orGrade = n => { for (const [re, g] of OR_GRADE) if (re.test(n)) return g; return ''; };
    function stayKind(name) {                            // which kind of stay does a residence line define (null = not the patient's own stay)
        const n = String(name || '');
        if (/مرافق|ممرضة خاصة|سرير رضيع/.test(n)) return null;
        if (/الرعاية المركزة/.test(n) && /[اإ]قام/.test(n)) return 'icu';
        if (/الرعاية المتوسطة/.test(n) && /[اإ]قام/.test(n)) return 'imc';
        if (/حضان/.test(n) && /[اإ]قام/.test(n)) return 'nicu';
        if (/إقامة مريض|اقامه مريض|^\s*رسوم اقامه|فتح غرفه/.test(n)) return 'ward';
        return null;
    }
    const tidy = s => String(s || '').replace(/\(\s+/g, '(').replace(/\s+\)/g, ')').replace(/\s{2,}/g, ' ').trim();
    const uniq = a => [...new Set(a.filter(Boolean))];
    const nDays = (f, t) => Math.max(1, Math.round((Date.parse(t) - Date.parse(f)) / 86400000));
    const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
    const joinAnd = a => a.length < 2 ? (a[0] || '') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1];
    const cap = s => s.charAt(0).toUpperCase() + s.slice(1);

    function labText(items) {                            // [{raw, name}] → "CBC, renal function (Urea or Bun, Creatinine in Serum), …"
        const buckets = LAB_PANELS.map(() => []), rest = [];
        items.forEach(it => {
            const i = LAB_PANELS.findIndex(p => p[1].test(it.raw) || p[1].test(it.name));
            if (i < 0) rest.push(it.name); else buckets[i].push(it.name);
        });
        const parts = [];
        LAB_PANELS.forEach((p, i) => { const ns = uniq(buckets[i]); if (ns.length) parts.push(p[2] ? `${p[0]} (${ns.join(', ')})` : p[0]); });
        return parts.concat(uniq(rest)).join(', ');
    }
    function treatText(groups) {                         // { group → Set(names) } → "Antibiotic therapy (X); IV fluids … (Y, Z)"
        const knownDrug = new Set(REPORT_MED_RULES.map(r => r[0]).concat(['supportive']));
        const order = REPORT_GROUPS.map(g => g[0]).filter(k => knownDrug.has(k));
        const inReport = new Set(REPORT_GROUPS.map(g => g[0]));
        const extra = Object.keys(groups).filter(k => !inReport.has(k) && groups[k] && groups[k].size);   // a free-text med_class
        return order.concat(extra).filter(k => groups[k] && groups[k].size)
            .map(k => `${TREAT_LABEL[k] || (REPORT_GROUPS.find(g => g[0] === k) || [0, cap(k)])[1]} (${[...groups[k]].join(', ')})`).join('; ');
    }

    // ── the whole written report body for an inpatient / ICU / O.R. approval ──
    function stayReportBody(lines, allStays, pid) {
        const D = dmy, e = esc;
        const sec = t => `<div class="ln hd"><b>${t}</b></div>`, ln = t => `<div class="ln">${t}</div>`;
        // 1) stay segments (same kind merged; companion / private-nurse nights never define the patient's stay)
        const raw = { icu: [], imc: [], ward: [], nicu: [] }, care = [];
        lines.forEach(l => {
            if (!(l.from && l.to)) return;
            const k = l.group === 'accommodation' ? stayKind(l.name) : null;
            if (k) raw[k].push([l.from, l.to]);
            else if (l.group === 'consult' && /رعاية طبية/.test(l.name)) care.push([l.from, l.to]);
        });
        let segs = [];
        Object.keys(raw).forEach(k => mergeIntervals(raw[k]).forEach(([f, t]) => segs.push({ kind: k, f, t })));
        if (!segs.length && care.length) mergeIntervals(care).forEach(([f, t]) => segs.push({ kind: 'ward', f, t }));
        if (!segs.length && allStays.length) mergeIntervals(allStays).forEach(([f, t]) => segs.push({ kind: 'ward', f, t }));
        segs.sort((a, b) => a.f.localeCompare(b.f) || a.t.localeCompare(b.t));
        const KIND = { icu: 'Intensive Care Unit (ICU)', imc: 'Intermediate Care Unit', ward: 'inpatient department', nicu: 'neonatal incubator unit' };
        const span = s => s.f === s.t ? `on ${D(s.f)} (1 day)` : `from ${D(s.f)} to ${D(s.t)} (${plural(nDays(s.f, s.t), 'day')})`;
        const dayOf = k => segs.filter(s => s.kind === k).reduce((n, s) => n + nDays(s.f, s.t), 0);
        const orL = lines.filter(l => canonType(l.type) === 'O.R');
        const out = [];

        // 2) admission
        out.push(sec('Admission:'));
        if (!segs.length) out.push(ln('The patient was admitted for a surgical procedure (details below).'));
        segs.forEach((s, i) => {
            if (i === 0) out.push(ln(s.kind === 'icu'
                ? `The patient presented to the Emergency Department and, owing to the severity of the condition, was transferred to the ${KIND.icu}, where intensive care was delivered ${span(s)}.`
                : `The patient was admitted to the ${KIND[s.kind]} ${span(s)}.`));
            else out.push(ln(`The patient was then transferred to the ${KIND[s.kind]} ${span(s)}.`));
        });
        if (segs.length > 1) out.push(ln(`Total hospital stay: from ${D(segs[0].f)} to ${D(segs[segs.length - 1].t)} (${plural(nDays(segs[0].f, segs[segs.length - 1].t), 'day')}).`));

        // 3) operation(s) — the O.R. items define what was done
        const byOr = new Map();
        orL.forEach(l => {
            const d = l.date || ''; if (!byOr.has(d)) byOr.set(d, { proc: [], grade: '', anes: false, dev: [], gas: false });
            const o = byOr.get(d), k = orKind(l.name);
            if (k === 'proc') o.proc.push(l.rname);
            else if (k === 'open' || k === 'surgeon') o.grade = o.grade || orGrade(l.name);
            else if (k === 'anes') o.anes = true;
            else if (k === 'device') { const m = OR_DEVICE_EN.find(x => x[0].test(l.name)); o.dev.push(m ? m[1] : l.rname); }
            else if (k === 'gas') o.gas = true;
        });
        const orDates = [...byOr.keys()].sort();
        if (orDates.length) {
            out.push(sec('Operation:'));
            orDates.forEach(d => {
                const o = byOr.get(d);
                const agents = uniq(lines.filter(l => l.group === 'anesthesia' && l.date === d).map(l => l.rname));
                const allProc = uniq(o.proc);
                const local = allProc.some(x => /موضعي|local/i.test(x)) || (agents.length && agents.every(a => LOCAL_AN.test(a)) && !o.anes);
                const kind = agents.some(a => GENERAL_AN.test(a)) ? 'general anaesthesia' : (agents.some(a => LOCAL_AN.test(a)) || local) ? 'local / regional anaesthesia' : (o.anes ? 'anaesthesia' : '');
                const lc = x => /^[A-Z][a-z]/.test(x) ? x.charAt(0).toLowerCase() + x.slice(1) : x;     // «Chest tube insertion» → «chest tube insertion», «ERCP» stays
                const what = allProc.length ? joinAnd(allProc.map(lc)) : `a ${o.grade ? o.grade + ' ' : ''}surgical operation`;
                out.push(ln(`${d ? 'On ' + D(d) + ' the' : 'The'} patient underwent ${e(what)} in the operating room${allProc.length && o.grade ? ` (${o.grade} operation)` : ''}${kind ? ' under ' + kind : ''}${agents.length ? ` (${e(agents.join(', '))})` : ''}.`));
                const sup = uniq(o.dev).concat(o.gas ? ['oxygen gas'] : []);
                if (sup.length) out.push(ln(`Operating-room support: ${e(joinAnd(sup))}.`));
            });
        }

        // 4) ICU course — only what the saved ICU lines show
        const sup = {};
        lines.filter(l => l.group === 'accommodation').forEach(l => {
            for (const [k, re] of ICU_SUPPORT) if (re.test(l.name)) {
                const s = sup[k] = sup[k] || { days: 0, times: 0, dates: [] };
                if (l.from) s.days += l.qty; else s.times += l.qty;
                if (l.date) s.dates.push(l.date);
                return;
            }
        });
        const supplyHit = key => lines.some(l => l.group === 'supplies' && SUPPLY_RULES.find(r => r[0] === key)[2].test(l.rawName));
        const intubated = !!sup.vent || supplyHit('intub');                       // airway secured
        const ventilated = !!sup.vent || !!sup.ventO2 || supplyHit('circuit');    // ventilator service, ventilator oxygen or ventilator circuit
        const nursing = lines.some(l => l.group === 'accommodation' && /الرعاية (?:المركزة|المتوسطة)/.test(l.name) && /خدمة تمريضية/.test(l.name));
        const spec = lines.some(l => l.group === 'accommodation' && /الرعاية (?:المركزة|المتوسطة)/.test(l.name) && /رعاية أخصائي/.test(l.name));
        const dd = s => s && s.days ? ` (${plural(s.days, 'day')})` : '';
        const critical = uniq(lines.filter(l => l.group === 'critical').map(l => l.rname));
        const icuL = [];
        if (nursing && spec) icuL.push('Round-the-clock specialised nursing care with daily specialist medical supervision was provided.');
        else if (nursing) icuL.push('Round-the-clock specialised nursing care was provided.');
        else if (spec) icuL.push('Daily specialist medical supervision was provided.');
        const vtxt = `${sup.vent && sup.vent.days ? ` (${plural(sup.vent.days, 'day')})` : ''}${sup.ventO2 ? ', with oxygen delivered through the ventilator' + dd(sup.ventO2) : ''}`;
        if (intubated && ventilated) icuL.push(`The patient was intubated and mechanically ventilated${vtxt}.`);
        else if (ventilated) icuL.push(`The patient received mechanical ventilatory support${vtxt}.`);
        else if (intubated) icuL.push('The airway was secured with an endotracheal tube.');
        if (sup.o2) icuL.push(`Supplemental oxygen therapy was given${dd(sup.o2)}.`);
        if (sup.monitor) icuL.push(`Continuous cardiac and vital-signs monitoring was maintained${dd(sup.monitor)}.`);
        if (sup.pump) icuL.push(`Fluids and medications were delivered through infusion / syringe pumps${dd(sup.pump)}.`);
        if (critical.length) icuL.push(`Hemodynamic support with vasoactive / emergency drugs: ${e(critical.join(', '))}.`);
        if (sup.mattress) icuL.push(`An air mattress was used for pressure-ulcer prevention${dd(sup.mattress)}.`);
        if (segs.some(s => s.kind === 'icu') || icuL.length) { out.push(sec('ICU course:')); icuL.forEach(t => out.push(ln(t))); }

        // 5) dated procedures
        const ev = [], add = (d, t) => ev.push({ d: d || '', t });
        if (sup.cvp) (sup.cvp.dates.length ? uniq(sup.cvp.dates) : ['']).forEach(d => add(d, 'central venous catheter inserted' + (sup.cvp.times > 1 ? ` (x${sup.cvp.times})` : '')));
        if (sup.shock) (sup.shock.dates.length ? uniq(sup.shock.dates) : ['']).forEach(d => add(d, 'cardiac defibrillation (resuscitation)' + (sup.shock.times > 1 ? ` (x${sup.shock.times})` : '')));
        lines.filter(l => l.group === 'specialty' && /تركيب|قسطرة|انبوبة صدرية|غسيل|البذل|جلسة غسيل/.test(l.name)).forEach(l => add(l.date, l.rname));
        lines.filter(l => l.group === 'procedures' && canonType(l.type) !== 'O.R').forEach(l => add(l.date, l.rname));
        const evBy = new Map();
        ev.forEach(x => { if (!evBy.has(x.d)) evBy.set(x.d, new Set()); evBy.get(x.d).add(x.t); });
        if (evBy.size) {
            out.push(sec('Procedures:'));
            [...evBy.keys()].sort().forEach(d => out.push(ln(`${d ? 'On ' + D(d) + ': ' : ''}${e(cap([...evBy.get(d)].join('; ')))}.`)));
        }

        // 6) daily course
        const days = new Map();
        const get = d => { if (!days.has(d)) days.set(d, { labs: [], path: [], img: [], drugs: {}, blood: [], other: [], supplies: false }); return days.get(d); };
        lines.forEach(l => {
            if (!l.date) return;
            const g = l.group;
            if (g === 'accommodation' || g === 'procedures') return;
            if (g === 'consult' && /رعاية طبية|إشراف طبي استشاري/.test(l.name)) return;                 // daily-care / anaesthesia-supervision fee lines are billing, not clinical events
            if (g === 'specialty' && /تركيب|قسطرة|انبوبة صدرية|غسيل|البذل|جلسة غسيل/.test(l.name)) return;  // already under «Procedures»
            const x = get(l.date);
            if (g === 'labs') x.labs.push({ raw: l.rawName, name: tidy(l.rname) });
            else if (g === 'pathology') x.path.push(l.rname);
            else if (g === 'radiology') x.img.push(l.rname);
            else if (g === 'blood') { if (!/container|sealer|irradiation|قربه|لحام/i.test(l.rawName)) for (let k = 0; k < (l.qty || 1); k++) x.blood.push(l.rname); }
            else if (g === 'supplies') x.supplies = true;
            else if (g === 'consult' || g === 'specialty' || g === 'other') x.other.push(l.rname);
            else if (g === 'anesthesia' && byOr.size) return;                                           // shown under «Operation»
            else (x.drugs[g] = x.drugs[g] || new Set()).add(l.rname);
        });
        const dayHtml = x => {
            const p = [];
            if (x.labs.length) p.push(ln(`<b>Investigations:</b> ${e(labText(x.labs))}.`));
            if (x.path.length) p.push(ln(`<b>Pathology:</b> ${e(uniq(x.path).join(', '))}.`));
            if (x.img.length) p.push(ln(`<b>Imaging / diagnostics:</b> ${e(uniq(x.img).join(', '))}.`));
            const tt = treatText(x.drugs); if (tt) p.push(ln(`<b>Treatment:</b> ${e(tt)}.`));
            if (x.blood.length) p.push(ln(`<b>Blood products:</b> ${e(uniq(x.blood).map(n => { const q = x.blood.filter(v => v === n).length; return q > 1 ? `${n} × ${q}` : n; }).join(', '))}.`));
            if (x.other.length) p.push(ln(`<b>Consultations / therapies:</b> ${e(uniq(x.other).join(', '))}.`));
            if (x.supplies) p.push(ln('<b>Medical supplies:</b> consumed.'));
            return p.join('');
        };
        const dates = [...days.keys()].sort(), blocks = [];
        dates.forEach(d => {
            const h = dayHtml(days.get(d)), last = blocks[blocks.length - 1];
            if (!h) return;                                   // e.g. the day of surgery that only had anaesthetics (already under «Operation»)
            if (last && last.h === h && Date.parse(d) - Date.parse(last.to) === 86400000) last.to = d; else blocks.push({ from: d, to: d, h });
        });
        if (blocks.length) {
            out.push(sec('Plan of treatment and daily course:'));
            blocks.forEach(b => out.push(`<div class="enc"><div class="dt">${b.from === b.to ? 'On ' + D(b.from) : 'From ' + D(b.from) + ' to ' + D(b.to)}</div>${b.h}</div>`));
        }

        // 7) nursing care & procedures shown by the supplies
        const done = SUPPLY_RULES.filter(r => lines.some(l => l.group === 'supplies' && r[2].test(l.rawName))).map(r => r[1]);
        const anySupplies = lines.some(l => l.group === 'supplies');
        if (anySupplies) {
            out.push(sec('Nursing care and procedures:'));
            out.push(ln(done.length ? `The supplies consumed reflect: ${e(joinAnd(done))}. The patient consumed the required medical supplies during hospitalization.`
                : 'The patient consumed the required medical supplies during hospitalization.'));
        }

        // 8) summary
        const nLab = lines.filter(l => l.group === 'labs').length, nImg = lines.filter(l => l.group === 'radiology').length;
        const nDrug = uniq(lines.filter(l => !['labs', 'radiology', 'pathology', 'blood', 'procedures', 'consult', 'specialty', 'accommodation', 'supplies', 'other', 'contrast'].includes(l.group)).map(l => l.rname)).length;
        const nBlood = lines.filter(l => l.group === 'blood' && !/container|sealer|irradiation|قربه|لحام/i.test(l.rawName)).reduce((s, l) => s + (l.qty || 1), 0);
        const bits = [];
        if (dayOf('icu')) bits.push(`${plural(dayOf('icu'), 'day')} of intensive care`);
        if (dayOf('imc')) bits.push(`${plural(dayOf('imc'), 'day')} of intermediate care`);
        if (dayOf('ward')) bits.push(`${plural(dayOf('ward'), 'day')} of inpatient care`);
        if (dayOf('nicu')) bits.push(`${plural(dayOf('nicu'), 'day')} of incubator care`);
        if (orDates.length) bits.push(orDates.length === 1 ? 'a surgical operation' : `${orDates.length} operative sessions`);
        if (ventilated) bits.push('mechanical ventilatory support'); else if (intubated) bits.push('airway management');
        if (sup.monitor) bits.push('continuous monitoring');
        if (nDrug) bits.push(`${plural(nDrug, 'medication')}`);
        if (nLab) bits.push(`${plural(nLab, 'laboratory investigation')}`);
        if (nImg) bits.push(`${plural(nImg, 'imaging / diagnostic study')}`.replace('studys', 'studies'));
        if (nBlood) bits.push(`${plural(nBlood, 'blood-product unit')}`);
        if (bits.length) { out.push(sec('Summary:')); out.push(ln(`During the hospital stay the patient received ${e(joinAnd(bits))}.`)); }
        return out.join('');
    }

    function buildApprovalReportHtml(approval, logoUrl, preview) {
        const enc = new Map();                                // service_date → { group → Set(names), supplies }
        const stays = [];
        const lines = [];                                     // v10: every dispensed line with its report group (drives the inpatient / ICU / O.R. report)
        const icu = { core: [], dev: {} };
        const today = U.localISODate ? U.localISODate() : new Date().toISOString().slice(0, 10);
        for (const t of Object.values(approval.purchases_by_type || {})) {
            for (const it of t.items) {
                if (it.fee) continue;                         // «كشف طبي / إشراف طبي» = billing lines, not clinical events
                icuCollect(icu, t.type_name, it);
                const date = /^\d{4}-\d{2}-\d{2}/.test(it.service_date) ? it.service_date.slice(0, 10) : '';
                if (it.stay_from && it.stay_to) stays.push([it.stay_from.slice(0, 10), it.stay_to.slice(0, 10)]);
                const g = reportClassify(t.type_name, it.item_name, it.med_class);
                lines.push({ group: g, name: String(it.item_name || ''), rawName: String(it.item_name || ''), rname: it.std_name || reportName(it.item_name), type: t.type_name, date,
                    from: it.stay_from ? it.stay_from.slice(0, 10) : '', to: it.stay_to ? it.stay_to.slice(0, 10) : '', qty: Number(it.quantity) || 0 });
                if (!date) continue;
                if (!enc.has(date)) enc.set(date, { supplies: false, groups: {} });
                const e = enc.get(date);
                if (g === 'supplies') { e.supplies = true; continue; }
                if (g === 'accommodation') continue;          // shown as the admission block, not as a drug/service line
                (e.groups[g] = e.groups[g] || new Set()).add(it.std_name || reportName(it.item_name));
            }
        }
        // merge overlapping / touching admission intervals
        stays.sort((a, b) => a[0].localeCompare(b[0]));
        const adm = [];
        for (const [f, t] of stays) {
            const last = adm[adm.length - 1];
            if (last && f <= last[1]) { if (t > last[1]) last[1] = t; } else adm.push([f, t]);
        }
        const inpatient = adm.length > 0;
        const hasOR = lines.some(l => canonType(l.type) === 'O.R');
        const stayCase = inpatient || hasOR;                  // v10: inpatient / ICU / O.R. → written report
        const dates = [...enc.keys()].sort();
        if (!inpatient) dates.reverse();                      // outpatient: newest first · inpatient: oldest first
        const pid = parseNationalId(approval.patient_national_id, _printAt);      // v20: the age is the age AT THE FIRST PRINT, not at the reprint
        const warn = preview ? reportIssues(approval) : [];
        const dx = cleanName(approval.diagnosis);              // a real diagnosis — never the approval's treatment text
        const idRow = (k, v) => `<td class="k">${k}</td><td>${esc(v || '—')}</td>`;
        const list = set => [...set].map(esc).join(', ');
        const encHtml = d => {
            const e = enc.get(d);
            const knownKeys = new Set(REPORT_GROUPS.map(x => x[0]));
            const extraGroups = Object.keys(e.groups).filter(k => !knownKeys.has(k)).map(k => [k, k.charAt(0).toUpperCase() + k.slice(1)]);   // a free-text med_class prints as its own heading
            const lines = [...REPORT_GROUPS, ...extraGroups].filter(([k]) => e.groups[k] && e.groups[k].size).map(([k, label]) => `<div class="ln"><b>${label}:</b> ${list(e.groups[k])}</div>`).join('');
            return `<div class="enc"><div class="dt">On ${dmy(d)}</div>${lines}${e.supplies ? '<div class="ln"><b>Medical supplies:</b> consumed</div>' : ''}</div>`;
        };
        const encounters = dates.map(encHtml).join('') || '<div class="ln">No dated services.</div>';
        // v14: one report for a patient who was admitted AND came as an outpatient: inpatient / ICU period first, then the outpatient visits outside it
        const stayIv = lines.filter(l => l.from && l.to && !COMPANION_RE.test(l.name)).map(l => [l.from, l.to]);
        const inpDay = new Set(lines.filter(l => l.date && !(l.from && l.to) && (canonType(l.type) === 'O.R' || l.group === 'accommodation')).map(l => l.date));
        const isInpDate = d => inpDay.has(d) || stayIv.some(([f, t]) => d >= f && d <= t);
        const outDates = [...enc.keys()].filter(d => !isInpDate(d) && (Object.keys(enc.get(d).groups).length || enc.get(d).supplies)).sort();
        const mixed = stayCase && outDates.length > 0;     // v22: stay + outpatient visits on the same approval → TWO reports (inpatient · outpatient)
        // closing summary (inpatient): merged from all encounters
        let closing = '';
        if (inpatient) {
            const all = k => { const s = new Set(); enc.forEach(e => (e.groups[k] || []).forEach(x => s.add(x))); return s; };
            const NON_DRUG = new Set(['contrast', 'anesthesia', 'other']);   // every drug class printed above goes into the protocol, except these
            const TREAT = REPORT_MED_RULES.map(r => r[0]).concat(['supportive']).filter(k => !NON_DRUG.has(k));   // drug groups listed in the closing «Treatment protocol»; a free-text class counts as one too
            const drugs = new Set();
            enc.forEach(x => Object.keys(x.groups).forEach(k => { if (TREAT.includes(k) || !REPORT_GROUPS.some(g => g[0] === k)) all(k).forEach(n => drugs.add(n)); }));
            const anySupplies = [...enc.values()].some(e => e.supplies);
            closing = `<div class="sum">
                ${drugs.size ? `<div class="ln"><b>Treatment protocol:</b> ${list(drugs)}</div>` : ''}
                ${anySupplies ? '<div class="ln"><b>Medical supplies:</b> The patient consumed the required medical supplies during hospitalization.</div>' : ''}
                ${all('labs').size ? `<div class="ln"><b>Workup:</b> ${list(all('labs'))}</div>` : ''}
                ${all('radiology').size ? `<div class="ln"><b>Radiology:</b> ${list(all('radiology'))}</div>` : ''}
            </div>`;
        }
        const admission = adm.map(([f, t]) => `<div class="ln">Pt admitted on ${dmy(f)} then discharged on ${dmy(t)}</div>`).join('');
        // ICU: the intensive-care period(s) and the support given, taken from the saved ICU residence lines
        const dayCount = (f, t) => Math.max(1, Math.round((Date.parse(t) - Date.parse(f)) / 86400000));
        const icuPeriods = mergeIntervals(icu.core).map(([f, t]) => { const n = dayCount(f, t); return `<div class="ln"><b>ICU:</b> Pt was managed in the Intensive Care Unit from ${dmy(f)} to ${dmy(t)} (${n} day${n === 1 ? '' : 's'}) with 24-hour nursing care and daily specialist medical supervision.</div>`; }).join('');
        const icuSupport = Object.keys(icu.dev).length
            ? `<div class="ln"><b>ICU support:</b> ${Object.entries(icu.dev).map(([k, v]) => esc(k) + (v.days ? ` (${v.days} day${v.days === 1 ? '' : 's'})` : v.times > 1 ? ` (x${v.times})` : '')).join(', ')}</div>` : '';
        // one printed report page-set: kind = '' (single report) | 'Inpatient' | 'Outpatient'
        const page = (kind, body, showWarn) => `<div class="page-break mr" data-dn="Medical report${kind ? ' (' + kind + ')' : ''}" data-lang="en">
            <table class="mrwrap"><thead><tr><td class="mrhead">Medical report${kind ? ' (' + kind + ')' : ''} — ${esc(approval.patient_name)} — ID ${esc(approval.patient_national_id)} — Approval ${esc(approval.approval_number)}</td></tr></thead><tbody><tr><td class="mrbody">
                <div class="mrlogo"><img src="${logoUrl}" alt="Logo"></div>
                <h2>Medical report</h2><div class="sub">Health Insurance${kind ? ' — ' + (kind === 'Inpatient' ? 'Inpatient stay services' : 'Outpatient visits') : ''}</div>
                <table class="mrid"><tr>${idRow('Patient name', approval.patient_name)}${idRow('National ID', approval.patient_national_id)}</tr>
                    <tr>${idRow('Age', pid.ageText)}${idRow('Sex', pid.sex)}</tr>
                    <tr>${idRow('Nationality', 'Egyptian')}${idRow('Approval no.', approval.approval_number)}</tr></table>
                <div class="ln"><b>Diagnosis:</b> ${dx ? esc(dx) : '<span class="dxblank">&nbsp;</span>'}</div>
                ${body}
                ${showWarn && warn.length ? `<div class="mrwarn">${warn.map(esc).join(' · ')}</div>` : ''}
                ${_signOn ? mrSignHtml(approval) : '<div class="mrsign"><div class="sg">DOCTOR signature</div><div class="stamp">GRI-E stamp</div></div>'}
            </td></tr></tbody></table></div>`;
        if (mixed) {
            // report 1 — the stay: stay lines, O.R. / accommodation days and every dispensing dated inside the stay (discharge day included)
            const inpLines = lines.filter(l => (l.from && l.to) || !l.date || isInpDate(l.date));
            // report 2 — the visits outside the stay, newest first (the ordinary outpatient layout)
            const outBody = `<div class="ln hd"><b>Pt came to hospital at:</b></div>${outDates.slice().reverse().map(encHtml).join('')}`;
            return page('Inpatient', stayReportBody(inpLines, adm, pid), true) + page('Outpatient', outBody, false);
        }
        return page('', stayCase ? stayReportBody(lines, adm, pid) : `${admission}${icuPeriods}${icuSupport}
                <div class="ln hd"><b>Pt came to hospital at:</b></div>
                ${encounters}
                ${closing}`, true);
    }
    const REPORT_CSS = `
        .mr { direction: ltr; text-align: left; font-family: Arial, 'Segoe UI', sans-serif; font-size: 11px; }
        .mr table.mrwrap { border: 0; page-break-inside: auto; } .mr .mrwrap > thead { display: table-header-group; }
        .mr td.mrhead { border: 0; border-bottom: 1px solid #999; font-size: 8px; color: #555; text-align: left; padding: 2px 0; }
        .mr td.mrbody { border: 0; text-align: left; font-size: 11px; padding: 6px 4px; }
        .mr .mrlogo { text-align: center; background: #f8f9fa; padding: 5px 0; margin-bottom: 6px; } .mr .mrlogo img { height: 55px; }
        .mr h2 { text-align: center; margin: 6px 0 0; font-size: 18px; letter-spacing: .5px; }
        .mr .sub { text-align: center; color: #444; font-size: 11px; margin-bottom: 8px; }
        .mr table.mrid { margin: 6px 0 10px; page-break-inside: avoid; } .mr table.mrid td { font-size: 11px; padding: 5px 7px; text-align: left; } .mr td.k { background: #eef3f7; font-weight: bold; width: 17%; }
        .mr .dxblank { display: inline-block; min-width: 320px; border-bottom: 1px solid #000; }
        .mr .ln { margin: 3px 0; line-height: 1.5; } .mr .ln.hd { margin-top: 10px; }
        .mr .enc { break-inside: avoid; page-break-inside: avoid; margin: 7px 0 7px 8px; padding-left: 8px; border-left: 3px solid #2c3e50; }
        .mr .dt { font-weight: bold; color: #2c3e50; } .mr .sum { margin-top: 12px; padding-top: 6px; border-top: 1px dashed #999; }
        .mr .mrsign { display: flex; justify-content: space-between; align-items: flex-end; margin-top: 28px; break-inside: avoid; page-break-inside: avoid; }
        .mr .sg { width: 190px; border-top: 1px solid #000; padding-top: 3px; text-align: center; } .mr .stamp { width: 110px; height: 110px; border: 1px dashed #888; border-radius: 50%; display: flex; align-items: center; justify-content: center; color: #aaa; font-size: 9px; }
        .mr .mrwarn { margin-top: 8px; padding: 4px; border: 1px solid #c0392b; color: #c0392b; font-size: 9px; }
        .pv-mark { position: fixed; top: 0; left: 0; right: 0; bottom: 0; overflow: hidden; display: flex; align-items: center; justify-content: center; pointer-events: none; z-index: 9999; }
        .pv-mark span { font-size: 80px; font-weight: bold; color: rgba(200,0,0,.12); transform: rotate(-25deg); white-space: nowrap; }
        html, body { height: auto; } body > *:last-child { page-break-after: avoid; break-after: avoid; }`;
    window.HIMedicalReport = { buildApprovalReportHtml, stayReportBody, classify: reportClassify, classifyMedication, parseNationalId, reportName, reportIssues, canonType };


    // ═══════════════════════════════════════════════════════════════════════════
    // v12 — approval BRANCH, cover groups (law + branch), blue-ink STAMP & SIGNATURES
    // ═══════════════════════════════════════════════════════════════════════════
    // the branch printed for an approval = approvals.branch; an approval without one falls back to the default branch
    const _brKey = s => String(s || '').replace(/\s+/g, ' ').trim().replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه');
    const _KNOWN_BR = new Map(KNOWN_BRANCHES.map(b => [_brKey(b), b]));
    // approvals.branch → the printed branch: official spelling when it is one of the known branches, as typed otherwise, «غير محدد» when empty
    const branchOf = v => { const t = String(v || '').replace(/\s+/g, ' ').trim(); return t ? (_KNOWN_BR.get(_brKey(t)) || t) : BRANCH_NAME; };   // no branch recorded → falls back to «فرع القاهرة» so every printed approval has a branch
    let BR_READY = true;                        // approvals.branch exists (sql/hi_approval_branch.sql)
    let LAW_READY = true;                       // approvals.usufruct_law exists (sql/09_approval_level_law.sql) — the law is read from the APPROVAL, the patient's law is only the fallback
    // v29 — the usufruct law belongs to the approval. The patient dialog still edits the PATIENT's law; this copies it only onto that patient's approvals that have NO law yet
    // (an approval that already carries a law — e.g. one already in a sent claim — is never touched).
    async function fillLawFromPatient(patientId) {
        try {
            const h = window.getHeaders ? window.getHeaders() : {};
            const pr = await axios.get(`${SUPABASE_URL}/rest/v1/patients?select=usufruct_law&id=eq.${encodeURIComponent(patientId)}&limit=1`, { headers: h });
            const law = String(pr.data?.[0]?.usufruct_law || '').trim(); if (!law) return;
            await axios.patch(`${SUPABASE_URL}/rest/v1/approvals?patient_id=eq.${encodeURIComponent(patientId)}&or=(usufruct_law.is.null,usufruct_law.eq.)`, { usufruct_law: law }, { headers: { ...h, 'Content-Type': 'application/json', Prefer: 'return=minimal' } });
        } catch (e) { console.warn('law fill skipped', e?.message); }
    }
    async function fetchApprovalRows(ids) {
        for (;;) {
            const cols = 'id,approval_number,issue_date,expiry_date,patient_id,status,description' + (DX_READY ? ',diagnosis' : '') + (BR_READY ? ',branch' : '') + (LAW_READY ? ',usufruct_law' : '');
            try { return await U.fetchIn('approvals', 'id', ids, cols); }
            catch (e) {
                const m = String(e?.response?.data?.message || e?.message || '');
                const bad = e?.response?.data?.code === '42703' || e?.response?.status === 400;
                if (bad) {
                    if (LAW_READY && /usufruct_law/i.test(m)) { LAW_READY = false; try { window.showToast('⚠ عمود قانون الانتفاع غير موجود في جدول approvals — يُقرأ من المريض مؤقتًا. نفّذ sql/09_approval_level_law.sql', 'error'); } catch (_) {} continue; }
                    if (BR_READY && (/branch/i.test(m) || !/diagnosis/i.test(m))) { BR_READY = false; try { window.showToast('⚠ عمود «الفرع» غير موجود في جدول approvals — كل الموافقات ستُطبع «'+BRANCH_NAME+'». نفّذ sql/01_approvals_branch_schema.sql', 'error'); } catch (_) {} continue; }
                    if (DX_READY) { DX_READY = false; continue; }
                }
                throw e;
            }
        }
    }
    // Covers are made on the WHOLE claim: one set per (usufruct law + approval branch), COVER_MAX_ROWS patients at most per cover.
    // The printing parts are then built from whole covers only, so a cover is never cut between two parts.
    function makeCoverGroups(list) {
        const m = new Map();
        [...list].sort((a, b) => String(a.patient_name).localeCompare(String(b.patient_name), 'ar')).forEach(a => {
            const law = a.usufruct_law || 'غير محدد', br = branchOf(a.branch), k = law + '\u0001' + br;
            if (!m.has(k)) m.set(k, { law, branch: br, rows: [] });
            m.get(k).rows.push(a);
        });
        const dflt = g => (g.branch === BRANCH_NAME ? 0 : 1);
        const gs = [...m.values()].sort((x, y) => x.law.localeCompare(y.law, 'ar') || (dflt(x) - dflt(y)) || x.branch.localeCompare(y.branch, 'ar'));
        const out = [];
        gs.forEach(g => {
            const parts = Math.ceil(g.rows.length / COVER_MAX_ROWS);
            for (let i = 0; i < parts; i++) out.push({ law: g.law, branch: g.branch, part: i + 1, parts, rows: g.rows.slice(i * COVER_MAX_ROWS, (i + 1) * COVER_MAX_ROWS) });
        });
        out.forEach((c, i) => { c.idx = i + 1; c.total = out.length; });
        return out;
    }

    // ── stamp & signatures: the SAME files as the ICU bill module (sig1=1.png, sig2=3.png, sig3=2.png, sig4=6.png, stamp.png) ──
    // Every image is re-inked once (blue ballpoint / blue stamp pad) on a canvas and embedded ONCE per printed document as a CSS background.
    const SIG_BASE = `${SUPABASE_URL}/storage/v1/object/public/logos/signatures`;
    const SIG_FILES = { s1: '1.png', s2: '3.png', s3: '2.png', s4: '6.png', st: 'stamp.png' };
    // v32 — the physician's signature on each department bill, same storage folder as the files above
    const PHYSICIAN_SIGS = { 'Medication': ['p_med', '5b.png'], 'Lab Investigation': ['p_lab', '6b.png'], 'Scan/Radiology': ['p_scan', '7b.png'], 'Intervention_Radiology': ['p_scan', '7b.png'],
        'Consumables': ['p_cons', '8b.png'], 'Blood Transfusion': ['p_blood', '9b.png'], 'Pathology': ['p_path', '10b.png'] };
    let _SIGS = null, _signOn = false, _stampVisits = false;
    // the images live under fixed names (1.png … 6.png, stamp.png): when a file is REPLACED in storage the browser / CDN keep serving the old copy
    // for up to an hour. A fresh query string per page load + cache:'reload' makes every page load read the current files from storage.
    const _SIG_VER = Date.now();
    const _noise = (x, y) => { const n = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453; return n - Math.floor(n); };
    async function _inkify(file, isStamp) {
        const res = await fetch(`${SIG_BASE}/${file}?v=${_SIG_VER}`, { cache: 'reload' });
        if (!res.ok) throw new Error(`${file}: HTTP ${res.status}`);
        const bmp = await createImageBitmap(await res.blob());
        const k = Math.min(1, (isStamp ? 460 : 380) / Math.max(bmp.width, bmp.height));     // print-size is ≤ 2.5 in: more pixels only make the PDF heavy
        const w = Math.max(1, Math.round(bmp.width * k)), h = Math.max(1, Math.round(bmp.height * k));
        const c = document.createElement('canvas'); c.width = w; c.height = h;
        const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(bmp, 0, 0, w, h);
        const im = g.getImageData(0, 0, w, h), d = im.data;
        const dark = isStamp ? [26, 52, 172] : [20, 38, 152], light = isStamp ? [78, 118, 218] : [58, 88, 205];
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
            const i = (y * w + x) * 4, a = d[i + 3] / 255;
            if (a < 0.02) { d[i + 3] = 0; continue; }
            const r = d[i], gg = d[i + 1], b = d[i + 2];
            const lum = (0.299 * r + 0.587 * gg + 0.114 * b) / 255, sat = (Math.max(r, gg, b) - Math.min(r, gg, b)) / 255;
            const ink = Math.min(1, Math.max(0, (1 - lum) * 1.3 + sat * 0.4)) * a;      // darkness = amount of ink (works for black-on-transparent and black-on-white files)
            if (ink < 0.07) { d[i + 3] = 0; continue; }
            const t = 0.5 + 0.25 * Math.sin(x * 0.045 + y * 0.031) + 0.25 * Math.sin(y * 0.057 - x * 0.023);
            const press = isStamp ? 0.72 + 0.28 * (0.6 * t + 0.4 * _noise(x, y)) : 0.9 + 0.1 * _noise(x, y);   // uneven stamp-pad pressure / pen pressure
            const mix = Math.min(1, ink * 1.1);
            d[i] = light[0] + (dark[0] - light[0]) * mix; d[i + 1] = light[1] + (dark[1] - light[1]) * mix; d[i + 2] = light[2] + (dark[2] - light[2]) * mix;
            d[i + 3] = Math.round(255 * Math.min(1, Math.pow(ink, 0.75) * press * 0.97));
        }
        g.putImageData(im, 0, 0);
        if (!isStamp) return { url: c.toDataURL('image/png') };
        // the stamp is pressed at a slightly different angle every time: 4 pre-rotated copies (rotation is baked in, so printing needs no CSS transform per page)
        const MAXA = 10 * Math.PI / 180, W = Math.ceil(w * Math.cos(MAXA) + h * Math.sin(MAXA)), H = Math.ceil(w * Math.sin(MAXA) + h * Math.cos(MAXA));
        const urls = [-9, -3.5, 4, 9.5].map(deg => {
            const v = document.createElement('canvas'); v.width = W; v.height = H;
            const vg = v.getContext('2d'); vg.translate(W / 2, H / 2); vg.rotate(deg * Math.PI / 180); vg.drawImage(c, -w / 2, -h / 2);
            return v.toDataURL('image/png');
        });
        return { urls, W, H, m: Math.max(w, h) };
    }
    async function ensureSigAssets() {
        if (_SIGS) return true;
        try {
            const out = {}, dim = {};
            await Promise.all(Object.entries(SIG_FILES).map(async ([k, f]) => {
                const r = await _inkify(f, k === 'st');
                if (k === 'st') { r.urls.forEach((u, i) => { out['st' + i] = u; }); dim.st = { W: r.W, H: r.H, m: r.m }; } else out[k] = r.url;
            }));
            // a physician file that is missing leaves only that place blank; the other signatures still print
            const missing = [];
            await Promise.all(Object.entries(Object.fromEntries(Object.values(PHYSICIAN_SIGS))).map(async ([k, f]) => {
                try { out[k] = (await _inkify(f, false)).url; } catch (e) { console.warn('physician signature', f, e?.message); missing.push(f); }
            }));
            if (missing.length) window.showToast('ملفات توقيع الطبيب غير موجودة (سيبقى مكانها فارغًا): ' + missing.join('، '), 'error');
            out.dim = dim; _SIGS = out; return true;
        } catch (e) {
            console.error('signature assets', e);
            window.showToast('تعذر تحميل ملفات التوقيع والختم — ستُطبع الصفحات بدون توقيع: ' + (e?.message || ''), 'error');
            return false;
        }
    }
    const wantSignFlag = () => $('claimSign')?.checked !== false;
    const wantCoversOnly = () => $('claimCoversOnly')?.checked === true;     // v19
    const wantMainCover = () => $('claimMainCover')?.checked === true;       // v19
    async function signFlag() { return wantSignFlag() ? await ensureSigAssets() : false; }
    function signCss() {
        if (!_signOn || !_SIGS) return '';
        return `.ink{position:absolute;background-repeat:no-repeat;background-size:contain;background-position:center;-webkit-print-color-adjust:exact;print-color-adjust:exact;pointer-events:none}`
            + ['s1', 's2', 's3', 's4', 'st0', 'st1', 'st2', 'st3', 'p_med', 'p_lab', 'p_scan', 'p_cons', 'p_blood', 'p_path'].filter(k => _SIGS[k]).map(k => `.ink.${k}{background-image:url("${_SIGS[k]}")}`).join('')
            + `.cover-page .logo-container{padding:2px 0;margin-bottom:4px}.cover-page .logo-container img{height:34px}.cover-page h3{margin:3px 0!important}.cover-page th,.cover-page td{padding:1px 3px;line-height:1.15}`;
    }
    const _j = (seed, k) => { const n = Math.sin((Number(seed) + 1) * 12.9898 + k * 78.233) * 43758.5453; return (n - Math.floor(n)) * 2 - 1; };
    // one stamp / signature, placed with a small deterministic tilt and offset (no two pages look machine-identical)
    function inkEl(key, w, h, seed, k, o) {
        o = o || {};
        const dx = (7 * _j(seed, k + 1)).toFixed(1), dy = (4 * _j(seed, k + 2)).toFixed(1), bottom = (o.bottom != null ? o.bottom : 14) + Number(dy);
        if (key === 'st') {                                  // w = the stamp's visual size; the baked-rotation canvas is a little larger than the stamp itself
            const D = _SIGS.dim.st, ew = Math.round(w * D.W / D.m), eh = Math.round(w * D.H / D.m), v = Math.min(3, Math.floor((_j(seed, k) + 1) * 2));
            return `<div class="ink st${v}" style="width:${ew}px;height:${eh}px;left:50%;margin-left:${Math.round(-ew / 2 + Number(dx))}px;bottom:${Math.round(bottom - (eh - w) / 2)}px"></div>`;
        }
        return `<div class="ink ${key}" style="width:${w}px;height:${h}px;left:50%;margin-left:${Math.round(-w / 2 + Number(dx))}px;bottom:${Math.round(bottom)}px"></div>`;
    }
    // The stamp's canvas is larger than the ring itself (the rotation is baked in) and inkEl() jitters it by up to ±4px, so it sticks out of the box it is
    // positioned against. stampReach() measures how far (above / below) so the caller can keep that room INSIDE its break-avoid box:
    // anything outside the box is not moved with it, and a page break there cuts the stamp in two (ring on one page, half on the next).
    function stampReach(TS, boxH, bottom) {
        const D = _SIGS.dim.st, eh = Math.round(TS * D.H / D.m), pad = (eh - TS) / 2;
        return { above: Math.max(0, Math.ceil(bottom + 4 - pad + eh - boxH)), below: Math.max(0, Math.ceil(4 - bottom + pad)) };
    }
    // signature row of the bills / covers (RTL: the first column is the rightmost). Stamp 30% smaller than before (270 / 210 → 189 / 147), signatures larger, all over their lines.
    //   inv   (detailed invoice) : signature = sig2 · institution stamp
    //   final (final invoice)    : stamp · sig2 (موظف حسابات المرضى) · sig1 (رئيس حسابات المرضى) · sig3 (مدير الشئون المالية والإدارية)
    //   final4 (v27)             : the per-service-type final invoice only: موظف حسابات المرضى · مدير حسابات المرضى · مدير الشئون المالية والإدارية · يعتمد (stamp), one row, equal columns
    //   cover                    : same four as the final invoice, a little smaller so a 30-row cover still fits one landscape page
    function sigFooter(kind, seed) {
        const big = kind !== 'cover';
        const SW = big ? 230 : 200, SH = big ? 100 : 84, TS = big ? 189 : 147, H = big ? 215 : 165;
        const R = stampReach(TS, H, -12);
        const col = (label, ink) => `<div style="position:relative;flex:1 1 0;min-width:0;height:${H}px">${ink}<div style="position:absolute;left:8%;right:8%;bottom:0;border-top:1px solid #000;padding-top:3px;font-size:9px;text-align:center">${label}</div></div>`;
        const sig = (key, n) => inkEl(key, SW, SH, seed, n, { bottom: 16 });
        const stamp = inkEl('st', TS, TS, seed, 9, { bottom: -12, rot: 8 });
        const cols = kind === 'inv'
            ? [col('التوقيع — موظف حسابات المرضى', sig('s2', 1)), col('ختم المؤسسة', stamp)]
            : kind === 'final4'
            ? [col('موظف حسابات المرضى', sig('s2', 1)), col('مدير حسابات المرضى', sig('s1', 4)), col('مدير الشئون المالية والإدارية', sig('s3', 7)), col('يعتمد', stamp)]
            : [col('ختم المؤسسة', stamp), col('موظف حسابات المرضى', sig('s2', 1)), col('رئيس حسابات المرضى', sig('s1', 4)), col('مدير الشئون المالية والإدارية', sig('s3', 7))];
        // the room the stamp needs is PADDING of the break-avoid row (not margin): if the row moves to the next page the whole stamp moves with it
        return `<div class="sigrow" style="display:flex;gap:10px;direction:rtl;padding:${R.above}px 40px ${Math.max(14, R.below)}px;margin-top:${big ? 30 : 16}px;break-inside:avoid;page-break-inside:avoid">${cols.join('')}</div>`;
    }
    // medical report: doctor signature = sig4 (+ the stamp, 30% smaller than before: 220 → 154)
    function mrSignHtml(a) {
        const seed = Number(a.id) || 0, TS = 154, CH = 190, R = stampReach(TS, CH, -10);
        return `<div class="mrsign" style="height:${CH + R.above + R.below}px;padding:${R.above}px 0 ${R.below}px;box-sizing:border-box;margin-top:34px"><div class="sg" style="position:relative;margin-bottom:6px;margin-left:30px">${inkEl('s4', 230, 100, seed, 11, { bottom: 14 })}DOCTOR signature</div><div style="position:relative;width:110px;height:100px;margin-right:70px">${inkEl('st', TS, TS, seed, 5, { bottom: -10, rot: 8 })}</div></div>`;
    }

    // ═══ v19 — MAIN COVER OF THE CLAIM (غطاء رئيسي) ═══
    //   One portrait page: logo · claim name (+ Index of a real claim) · total BEFORE discount · discount · total AFTER discount · printing date · organization stamp.
    //   Totals are those of the WHOLE claim (claimTotals over every approval), never of one printing part.
    function claimTotals(list) {
        const gross = U.round2(list.reduce((t, a) => t + U.num(a.total_value), 0)), net = U.round2(list.reduce((t, a) => t + U.num(a.net_total), 0));
        const coverList = makeCoverGroups(list);
        return { gross, net, disc: U.round2(gross - net), count: list.length, covers: coverList.length, coverList };
    }
    const MAIN_COVER_CSS = `
            .main-cover { page-break-after: always; break-after: page; height: 258mm; box-sizing: border-box; padding: 4mm; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
            .main-cover .mc-in { height: 100%; box-sizing: border-box; border: 3px double #2c3e50; border-radius: 8px; display: flex; flex-direction: column; overflow: hidden; background: #fff; }
            .main-cover .mc-band { background: #2c3e50; color: #fff; text-align: center; padding: 10px 6px; font-size: 15px; font-weight: bold; letter-spacing: .5px; }
            .main-cover .mc-logo { background: #f8f9fa; text-align: center; padding: 10px 0; border-bottom: 3px solid #b8860b; }
            .main-cover .mc-logo img { height: 80px; width: auto; object-fit: contain; }
            .main-cover .mc-title { text-align: center; margin: 16px 0 6px; }
            .main-cover .mc-title .ar { font-size: 28px; font-weight: bold; color: #2c3e50; }
            .main-cover .mc-title .en { font-size: 13px; color: #6b7280; letter-spacing: 1px; margin-top: 2px; }
            .main-cover .mc-name { margin: 10px 40px; border: 2px solid #2c3e50; border-radius: 10px; background: #eef3f8; text-align: center; padding: 10px 8px; }
            .main-cover .mc-name .lb { font-size: 12px; color: #475569; }
            .main-cover .mc-name .v { font-size: 38px; font-weight: bold; color: #1f2d3d; direction: ltr; letter-spacing: 1px; line-height: 1.25; word-break: break-all; }
            .main-cover .mc-name .ix { font-size: 12px; color: #64748b; direction: ltr; }
            .main-cover table.mc-vals { width: calc(100% - 80px); margin: 10px 40px; border-collapse: collapse; }
            .main-cover table.mc-vals td { border: 1px solid #cbd5e1; padding: 12px 14px; font-size: 16px; text-align: right; }
            .main-cover table.mc-vals td.n { text-align: left; font-weight: bold; direction: ltr; white-space: nowrap; }
            .main-cover table.mc-vals td small { display: block; font-size: 10px; color: #64748b; font-weight: normal; }
            .main-cover table.mc-vals tr.mc-net td { background: #d4edda; font-size: 22px; font-weight: bold; border-color: #86b999; padding: 16px 14px; }
            .main-cover .mc-meta { display: flex; gap: 10px; margin: 8px 40px; }
            .main-cover .mc-meta div { flex: 1 1 0; border: 1px solid #cbd5e1; border-radius: 8px; text-align: center; padding: 7px 4px; background: #f8fafc; }
            .main-cover .mc-meta small { display: block; font-size: 10px; color: #64748b; }
            .main-cover .mc-meta b { font-size: 14px; color: #1f2d3d; direction: ltr; unicode-bidi: plaintext; }
            .main-cover .mc-foot { margin-top: auto; padding-bottom: 14px; display: flex; justify-content: center; }
            .main-cover2 { page-break-after: always; break-after: page; box-sizing: border-box; padding: 4mm; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
            .main-cover2 .mc-band { background: #2c3e50; color: #fff; text-align: center; padding: 8px 6px; font-size: 14px; font-weight: bold; }
            .main-cover2 .mc-logo { background: #f8f9fa; text-align: center; padding: 6px 0; border-bottom: 3px solid #b8860b; }
            .main-cover2 .mc-logo img { height: 60px; width: auto; object-fit: contain; }
            .main-cover2 h3 { text-align: center; font-size: 16px; color: #2c3e50; margin: 10px 0 2px; }
            .main-cover2 .mc2-sub { text-align: center; font-size: 11px; color: #64748b; margin-bottom: 8px; }
            .main-cover2 table.mc2 { width: 100%; border-collapse: collapse; page-break-inside: auto; }
            .main-cover2 table.mc2 thead { display: table-header-group; }
            .main-cover2 table.mc2 tr { page-break-inside: avoid; break-inside: avoid; }
            .main-cover2 table.mc2 th { background: #2c3e50; color: #fff; font-size: 10px; padding: 6px 4px; border: 1px solid #2c3e50; }
            .main-cover2 table.mc2 td { border: 1px solid #cbd5e1; padding: 5px 5px; font-size: 9px; text-align: center; }
            .main-cover2 table.mc2 td.d { text-align: right; line-height: 1.5; }
            .main-cover2 table.mc2 td.n { direction: ltr; white-space: nowrap; }
            .main-cover2 table.mc2 tr:nth-child(even) td { background: #f8fafc; }
            .main-cover2 table.mc2 tfoot td { background: #d4edda; font-weight: bold; font-size: 11px; border-color: #86b999; }`;
    function buildMainCoverHtml(claimNumber, logoUrl, t, o) {
        o = o || {};
        const d = _printAt || new Date(), pd = `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
        const seed = Number(_claimIndex) || 0, TS = 170, H = 180;
        const R = _signOn ? stampReach(TS, H, -12) : { above: 0, below: 0 };
        const stamp = _signOn
            ? `<div style="position:relative;width:260px;height:${H}px;margin:0 auto">${inkEl('st', TS, TS, seed, 9, { bottom: -12, rot: 8 })}<div style="position:absolute;left:8%;right:8%;bottom:0;border-top:1px solid #000;padding-top:3px;font-size:11px;text-align:center">ختم المؤسسة</div></div>`
            : `<div style="width:220px;height:110px;margin:0 auto;border:1px dashed #888;border-radius:8px;display:flex;align-items:flex-end;justify-content:center;padding-bottom:6px;box-sizing:border-box;font-size:11px">ختم المؤسسة</div>`;
        const period = (o.dateFrom || o.dateTo) ? `${o.dateFrom ? dmy(o.dateFrom) || o.dateFrom : '…'} → ${o.dateTo ? dmy(o.dateTo) || o.dateTo : '…'}` : '';
        return `<div class="main-cover" data-dn="الغطاء الرئيسي" data-code="MC"><div class="mc-in">
            <div class="mc-band">Goustave Roussy International Egypt</div>
            <div class="mc-logo"><img src="${logoUrl}" alt="Logo"></div>
            <div class="mc-title"><div class="ar">الغطاء الرئيسي للمطالبة المالية</div><div class="en">INSURANCE CLAIM — MAIN COVER</div></div>
            <div class="mc-name"><div class="lb">اسم المطالبة · Claim Name</div><div class="v">${esc(claimNumber)}</div>${_claimIndex != null ? `<div class="ix">Index #${esc(_claimIndex)}</div>` : ''}</div>
            <table class="mc-vals">
                <tr><td>إجمالي القيمة قبل الخصم<small>Total before discount</small></td><td class="n">${fmt(t.gross)} ج.م</td></tr>
                <tr><td>قيمة الخصم<small>Discount (${_pct}% على الفئات الخاضعة للخصم)</small></td><td class="n">${fmt(t.disc)} ج.م</td></tr>
                <tr class="mc-net"><td>إجمالي القيمة بعد الخصم<small>Total after discount</small></td><td class="n">${fmt(t.net)} ج.م</td></tr>
            </table>
            <div class="mc-meta">
                <div><small>تاريخ الطباعة</small><b>${pd}</b></div>
                <div><small>عدد الموافقات</small><b>${t.count}</b></div>
                <div><small>عدد الأغطية</small><b>${t.covers}</b></div>
            </div>
            ${period ? `<div style="text-align:center;font-size:11px;color:#475569;margin-top:4px">الفترة: <span dir="ltr">${esc(period)}</span></div>` : ''}
            <div class="mc-foot" style="padding-top:${R.above}px;padding-bottom:${Math.max(14, R.below)}px">${stamp}</div>
        </div></div>${buildCoverBreakdownPage(claimNumber, logoUrl, t)}`;
    }
    // v22 — 2nd page of the main cover: ONE LINE PER COVER of the whole claim — its patients, value before / after discount and a description of its content
    function buildCoverBreakdownPage(claimNumber, logoUrl, t) {
        const bd = coverBreakdown(t.coverList || []);
        if (!bd.length) return '';
        const rows = bd.map(b => `<tr><td>${b.idx}</td><td class="d">${esc(b.desc)}</td><td>${b.count}</td><td class="n">${fmt(b.gross)}</td><td class="n">${fmt(b.net)}</td></tr>`).join('');
        return `<div class="main-cover2" data-dn="تفصيل الأغطية" data-code="MC">
            <div class="mc-band">Goustave Roussy International Egypt</div>
            <div class="mc-logo"><img src="${logoUrl}" alt="Logo"></div>
            <h3>تفصيل أغطية المطالبة <span dir="ltr">${esc(claimNumber)}</span>${_claimIndex != null ? ` <small dir="ltr" style="color:#64748b">(Index #${esc(_claimIndex)})</small>` : ''}</h3>
            <div class="mc2-sub">سطر لكل غطاء: عدد المرضى · القيمة قبل الخصم · القيمة بعد الخصم · وصف المحتوى</div>
            <table class="mc2"><thead><tr><th style="width:9%">الغطاء</th><th>وصف المحتوى</th><th style="width:9%">عدد المرضى</th><th style="width:15%">القيمة قبل الخصم (ج.م)</th><th style="width:15%">القيمة بعد الخصم (ج.م)</th></tr></thead>
                <tbody>${rows}</tbody>
                <tfoot><tr><td colspan="2" style="text-align:left">الإجمالي (${bd.length} غطاء)</td><td>${t.count}</td><td class="n">${fmt(t.gross)}</td><td class="n">${fmt(t.net)}</td></tr></tfoot></table>
        </div>`;
    }

    // v20 — opts.printedAt (ISO) / opts.supervisor / opts.discountPct come from the frozen copy of a saved claim; without them the live values are used (trial print, first print of a new claim before it is frozen)
    // ═══════════════════════════════════════════════════════════════════════════
    // v26 — PAGE ENGINE (claimPager). Its source is embedded in every printed HTML (see pagerScript), so it must stay self-contained: no variable of this module may be used inside it.
    //   Frames: portrait = A4 − 8mm margins (194 × 278mm, 3mm spare), cover = A4 landscape − 8mm (281 × 191mm). Each document is measured at that exact width, cut only between «atoms» (table rows,
    //   encounters, signature rows, short blocks), and every page becomes one frame with its footer. @page margin is 8mm; the PDF server must honour the CSS @page (it already does for the landscape covers).
    // ═══════════════════════════════════════════════════════════════════════════
    function claimPager(cfg) {
        var D = document, root = D.documentElement;
        if (root.getAttribute('data-paged')) return;
        var MM = 96 / 25.4, FOOT = 15, SMALL = 150, TAILF = 0.30, GLUE_MIN = 110, LEVELS = ['sq1', 'sq2', 'sq3'];
        var GEO = { p: { w: 194, h: 273, cls: '' }, l: { w: 281, h: 186, cls: ' land cover-page' } };      // printable box (A4 minus 8mm margins) and the page frame height (3 mm spare)
        var body = D.body, host = D.createElement('div');
        host.style.cssText = 'position:absolute;left:0;top:0;visibility:hidden;pointer-events:none';
        body.appendChild(host);
        var blocks = [].slice.call(body.children).filter(function (e) {
            return e !== host && e.classList && (e.classList.contains('page-break') || e.classList.contains('main-cover') || e.classList.contains('main-cover2'));
        });
        function atr(el, k) { return el.getAttribute(k) || ''; }

        // ── atoms: the smallest pieces that must not be cut by a page boundary (table rows, encounters, signature rows, short blocks) ──
        function collect(b, top0, cap) {
            var out = [];
            (function walk(rootEl, inHead) {
                var kids = rootEl.children;
                for (var i = 0; i < kids.length; i++) {
                    var c = kids[i], tn = c.tagName;
                    if (/^(SCRIPT|STYLE|COLGROUP|COL|BR)$/.test(tn)) continue;
                    var cs = getComputedStyle(c); if (cs.display === 'none') continue;
                    var r = c.getBoundingClientRect(); if (r.height < 0.5) continue;
                    var a = { el: c, t: r.top - top0, bt: r.bottom - top0, k: inHead, g: false, sig: false };
                    if (tn === 'TABLE' || tn === 'THEAD' || tn === 'TBODY' || tn === 'TFOOT') {
                        if (tn === 'TABLE' && r.height <= SMALL) { out.push(a); continue; }              // a short table stays in one piece
                        walk(c, inHead || tn === 'THEAD'); continue;
                    }
                    if (tn === 'TR') { if (r.height > cap * 0.6) walk(c, false); else out.push(a); continue; }
                    a.sig = c.classList.contains('sigrow') || c.classList.contains('mrsign');
                    var av = cs.breakInside === 'avoid' || cs.pageBreakInside === 'avoid', inl = true;
                    for (var j = 0; j < c.children.length; j++) { if (getComputedStyle(c.children[j]).display.indexOf('inline') !== 0) { inl = false; break; } }
                    if (a.sig || av || inl || r.height <= SMALL || /flex|grid/.test(cs.display)) {
                        var nx = c.nextElementSibling;
                        if (tn === 'HR' || (nx && nx.tagName === 'TABLE')) a.k = true;                       // heading / rule stays with the table that follows
                        out.push(a);
                    } else walk(c, false);
                }
            })(b, false);
            // a table's last row (the «الإجمالي» row) never travels alone to the next page
            for (var n = 1; n < out.length; n++) {
                var e = out[n].el;
                if (e.tagName === 'TR' && out[n - 1].el.tagName === 'TR' && e.closest('table') === out[n - 1].el.closest('table') &&
                    (e.parentNode.tagName === 'TFOOT' || e === e.parentNode.lastElementChild)) out[n - 1].k = true;
            }
            // the signature / stamp row is glued to the last ≥110px of content before it, so it can never sit alone on a page
            var s = out.length;
            while (s > 0 && out[s - 1].sig) s--;
            if (s < out.length) {
                for (var q = s; q < out.length - 1; q++) out[q].g = true;
                var acc = 0, cnt = 0;
                for (var m = s - 1; m >= 0 && (acc < GLUE_MIN || cnt < 2); m--) { out[m].g = true; acc += out[m].bt - out[m].t; cnt++; }
            }
            return out;
        }
        // ── page plan: where every page starts. Pages after the first of a table repeat that table's header (thead) ──
        function plan(A, H, cap, headFn, glue) {
            var pages = [], i = 0, y0 = 0, N = A.length, guard = 0, Hc = Math.ceil(H);
            while (guard++ < 80) {
                var heads = pages.length ? headFn(A[i], y0) : [], hh = pages.length ? 4 : 0;       // 4px of air under a repeated header
                heads.forEach(function (h) { hh += h.h; });
                var room = cap - hh, j = i;
                while (j < N && Math.ceil(A[j].bt) - y0 <= room) j++;
                if (j >= N) { pages.push({ y0: y0, y1: Math.min(Hc, y0 + Math.floor(room)), heads: heads, hh: hh, sp: pages.length ? 4 : 0 }); break; }
                while (j > i + 1 && (A[j - 1].k || (glue && A[j - 1].g))) j--;
                if (j <= i) j = i + 1;
                var y1 = Math.floor(A[j].t);                                                         // integer cuts: no 1px sliver of the next row on this page
                pages.push({ y0: y0, y1: y1, heads: heads, hh: hh, sp: pages.length ? 4 : 0 });
                y0 = y1; i = j;
            }
            return pages;
        }
        function analyse(b, cap) {
            var br = b.getBoundingClientRect(), H = br.height, top0 = br.top, z = parseFloat(getComputedStyle(b).zoom) || 1;
            var A = collect(b, top0, cap);
            if (!A.length) { var one = [{ y0: 0, y1: Math.min(Math.ceil(H), Math.floor(cap)), heads: [], hh: 0, sp: 0 }]; return { H: H, p0: one, p1: one, tail0: H, z: z }; }
            function headFn(a, y0) {
                var hs = [], e = a.el.parentNode;
                while (e && e !== b) {
                    if (e.tagName === 'TABLE' && e.tHead && !e.tHead.contains(a.el) && e.getBoundingClientRect().top - top0 < y0 - 1) {
                        var tr = e.getBoundingClientRect(), th = e.tHead;
                        hs.unshift({ tbl: e, h: th.getBoundingClientRect().height, left: (tr.left - br.left) / z, w: tr.width / z,
                            cw: [].map.call(th.rows, function (row) { return [].map.call(row.cells, function (c) { return c.getBoundingClientRect().width / z; }); }) });
                    }
                    e = e.parentNode;
                }
                return hs;
            }
            var p0 = plan(A, H, cap, headFn, false), p1 = plan(A, H, cap, headFn, true);
            return { H: H, p0: p0, p1: p1, tail0: H - p0[p0.length - 1].y0, z: z };
        }
        // ── fit one document: if only a little spills to an extra page (typically just the signature row) squeeze the spacing until it fits the page(s) before it ──
        function fit(b, cap) {
            var H = b.getBoundingClientRect().height;
            if (H <= cap + 14) return { pages: [{ y0: 0, y1: Math.min(Math.ceil(H), Math.floor(cap)), heads: [], hh: 0, sp: 0 }], sq: '', glued: false, z: 1 };
            var base = analyse(b, cap), best = base, lvl = '';
            if (base.p0.length >= 2 && base.tail0 <= TAILF * cap) {
                for (var i = 0; i < LEVELS.length; i++) {
                    b.classList.add(LEVELS[i]);
                    var t = analyse(b, cap);
                    if (t.p1.length < base.p1.length) { best = t; lvl = LEVELS[i]; break; }
                    b.classList.remove(LEVELS[i]);
                }
            }
            return { pages: best.p1, sq: lvl, glued: best.p1.length > best.p0.length || best.p1[best.p1.length - 1].y0 !== best.p0[best.p0.length - 1].y0, z: best.z };
        }
        function overlay(b, heads, z) {
            var sh = b.cloneNode(false); sh.removeAttribute('class'); sh.className = b.className;
            sh.style.cssText = 'margin:0;padding:0;border:0;background:none;box-shadow:none;height:auto';
            heads.forEach(function (h) {
                var box = D.createElement('div'); box.style.cssText = 'margin-left:' + h.left + 'px;width:' + h.w + 'px;overflow:hidden';
                var tb = D.createElement('table'); tb.className = h.tbl.className; tb.setAttribute('style', h.tbl.getAttribute('style') || '');
                tb.style.width = '100%'; tb.style.tableLayout = 'fixed'; tb.style.margin = '0';
                var th = h.tbl.tHead.cloneNode(true);
                [].forEach.call(th.rows, function (row, ri) { [].forEach.call(row.cells, function (c, ci) { if (h.cw[ri] && h.cw[ri][ci]) c.style.width = h.cw[ri][ci] + 'px'; }); });
                tb.appendChild(th); box.appendChild(tb); sh.appendChild(box);
            });
            sh.className += ' pgh';
            return sh;
        }
        var recs = [], squeezed = 0, glued = 0;
        blocks.forEach(function (b) {
            var land = b.classList.contains('cover-page'), g = land ? GEO.l : GEO.p, cap = g.h * MM - FOOT;
            var ph = D.createComment('pg'); body.insertBefore(ph, b);
            host.style.width = (g.w * MM) + 'px'; host.appendChild(b);
            var res = fit(b, cap), frames = [];
            if (res.sq) { squeezed++; b.setAttribute('data-sq', res.sq); } if (res.glued) glued++;
            res.pages.forEach(function (pg, k) {
                var f = D.createElement('section'); f.className = 'pgf' + g.cls;
                if (pg.heads.length) f.appendChild(overlay(b, pg.heads, res.z));
                var clip = D.createElement('div'); clip.className = 'pgc'; clip.style.height = Math.max(1, pg.y1 - pg.y0) + 'px'; if (pg.sp) clip.style.marginTop = pg.sp + 'px';
                var inner = D.createElement('div'); if (pg.y0) inner.style.marginTop = (-pg.y0) + 'px';
                inner.appendChild(k ? b.cloneNode(true) : b); clip.appendChild(inner); f.appendChild(clip);
                var ft = D.createElement('div'); ft.className = 'pgfoot'; f.appendChild(ft);
                frames.push(f);
            });
            // the clones are taken from the final state of b, so the first frame (which holds b itself) is filled last
            frames.forEach(function (f) { body.insertBefore(f, ph); });
            body.removeChild(ph);
            recs.push({ b: b, frames: frames, n: frames.length });
        });
        body.removeChild(host);
        // ── numbering: locator (faint, bottom-left) + page k of N inside the approval + page j of m inside the document ──
        var tot = {}, run = {};
        recs.forEach(function (r) { var ap = atr(r.b, 'data-appr'); if (ap) tot[ap] = (tot[ap] || 0) + r.n; });
        recs.forEach(function (r) {
            var b = r.b, ap = atr(r.b, 'data-appr'), cv = atr(b, 'data-cv'), cvt = atr(b, 'data-cvt'), row = atr(b, 'data-row'), code = atr(b, 'data-code'),
                dn = atr(b, 'data-dn'), en = atr(b, 'data-lang') === 'en', apno = atr(b, 'data-apno'), base = ap ? (run[ap] || 0) : 0;
            r.frames.forEach(function (f, i) {
                var j = i + 1, parts = [cfg.claim];
                if (cv) parts.push('C' + cv + (cvt ? '/' + cvt : ''));
                if (row) parts.push('R' + row);
                if (ap) parts.push('p' + (base + j) + '/' + tot[ap]); else parts.push('p' + j + '/' + r.n);
                if (code) parts.push(code);
                var L = D.createElement('span'); L.className = 'pgloc'; L.textContent = parts.join(' · ');
                var M = D.createElement('span'); M.className = 'pgdoc';
                M.textContent = (dn ? dn + ' — ' : '') + (en ? 'Page ' + j + ' of ' + r.n : 'صفحة ' + j + ' من ' + r.n);
                var R = D.createElement('span'); R.className = 'pgap'; R.textContent = apno ? (en ? 'Approval ' : 'موافقة ') + apno : '';
                var ft = f.querySelector('.pgfoot'); ft.appendChild(L); ft.appendChild(M); ft.appendChild(R);
            });
            if (ap) run[ap] = base + r.n;
        });
        root.setAttribute('data-paged', '1');
        window.__claimPaged = { blocks: recs.length, pages: recs.reduce(function (s, r) { return s + r.n; }, 0), squeezed: squeezed, glued: glued };
    }
        const PAGER_CSS = `
@page { size: A4 portrait; margin: 8mm; }
.pgf { position: relative; box-sizing: border-box; width: 194mm; height: 273mm; overflow: hidden; break-after: page; page-break-after: always; break-inside: avoid; }
.pgf.land { width: 281mm; height: 186mm; page: cover; }
.pgf:last-child { break-after: auto; page-break-after: auto; }
.pgc { overflow: hidden; }
.pgf .page-break { page-break-before: auto !important; break-before: auto !important; margin-bottom: 0 !important; }
.pgf .main-cover, .pgf .main-cover2 { page-break-after: auto !important; break-after: auto !important; }
.pgfoot { position: absolute; left: 0; right: 0; bottom: 0; height: 13px; display: grid; grid-template-columns: 1fr auto 1fr; align-items: end; direction: ltr; font: 6.5px/1 Arial, sans-serif; color: #8a9bb4; white-space: nowrap; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.pgfoot .pgloc { text-align: left; letter-spacing: .2px; } .pgfoot .pgdoc { text-align: center; font-size: 7.5px; color: #64748b; padding: 0 10px; direction: rtl; unicode-bidi: plaintext; } .pgfoot .pgap { text-align: right; }
html[data-paged] body { margin: 0; padding: 0; }
@media screen { html[data-paged] body { background: #e5e7eb; padding: 10px 0; } .pgf { margin: 0 auto 14px; background: #fff; box-shadow: 0 0 5px rgba(0,0,0,.3); } }
.sq1 td, .sq1 th { padding-top: 2px !important; padding-bottom: 2px !important; } .sq1 img { height: 38px !important; }
.sq1 .mr .enc { margin-top: 4px !important; margin-bottom: 4px !important; } .sq1 .mr .ln { margin-top: 2px !important; margin-bottom: 2px !important; } .sq1 .sigrow, .sq1 .mrsign { zoom: .9; }
.sq2 { zoom: .96; } .sq2 td, .sq2 th { padding-top: 1px !important; padding-bottom: 1px !important; } .sq2 img { height: 32px !important; }
.sq2 .mr .enc { margin-top: 3px !important; margin-bottom: 3px !important; } .sq2 .mr .ln { margin-top: 1px !important; margin-bottom: 1px !important; line-height: 1.35 !important; } .sq2 .sigrow, .sq2 .mrsign { zoom: .8; }
.sq3 { zoom: .92; } .sq3 td, .sq3 th { padding-top: 1px !important; padding-bottom: 1px !important; } .sq3 img { height: 28px !important; }
/* v30: every sheet is centred (left = right) whatever the print dialog's margin setting; frames are 5mm shorter so the 8mm top offset always fits */
@page { size: A4 portrait; margin: 0; }
@page cover { size: A4 landscape; margin: 0; }
@media print { html[data-paged] body .pgf { margin-left: auto !important; margin-right: auto !important; position: relative; top: 8mm; } }
.sq3 .mr .enc { margin-top: 2px !important; margin-bottom: 2px !important; } .sq3 .mr .ln { margin-top: 1px !important; margin-bottom: 1px !important; line-height: 1.3 !important; } .sq3 .sigrow, .sq3 .mrsign { zoom: .7; }`;
    // v27 — FONT SIZE OF THE WHOLE PRINTOUT. Small text grows the most (≈ ×1.28 at 8px, ×1.22 at 10px), large text less (≈ ×1.17 at 12px, ×1.06 from 16px up):
    // like Word 10 → 13 and 12 → 14. Switched by the «تكبير الخطوط» box of the printing center (default on); BOOST_MAX caps the growth.
    const fontBoost = () => { const el = $('pctBig'); return el ? el.checked : true; };
    const bumpPx = x => Math.round(x * Math.max(1.06, 1.45 - 0.0225 * x) * 10) / 10;
    const bumpFonts = html => html.replace(/font-size\s*:\s*(\d+(?:\.\d+)?)px/g, (m, n) => 'font-size:' + bumpPx(Number(n)) + 'px');
    function pagerScript(claimNumber) {
        const label = String(claimNumber == null ? '' : claimNumber) + (_claimIndex != null ? ' #' + _claimIndex : '');
        const cfg = JSON.stringify({ claim: label }).replace(/</g, '\\u003c');
        return `<script data-claim-pager>(function(){var f=${claimPager.toString()};var c=${cfg};function go(){try{f(c)}catch(e){console.error('claim pager',e)}}if(document.readyState==='complete')go();else window.addEventListener('load',go)})()</scr` + `ipt>`;
    }
    // where every approval sits in the claim: cover x of y, row n of that cover (the «#» column of the cover letter)
    function buildLoc(groups) {
        const m = new Map();
        (groups || []).forEach(c => c.rows.forEach((a, i) => m.set(a.id, { cv: c.idx, cvt: c.total, row: i + 1 })));
        return m;
    }
    // stamps every page-block an approval's generator produced with its approval / cover / row / document code (read by claimPager)
    function tagDocs(html, a, code, dn, loc) {
        const at = (loc && loc.get(a.id)) || {};
        const attrs = ` data-appr="${esc(a.id)}" data-code="${code}" data-apno="${esc(a.approval_number || '')}"` + (at.cv ? ` data-cv="${at.cv}" data-cvt="${at.cvt}" data-row="${at.row}"` : '');
        return html.replace(/<div class="page-break([^"]*)"( data-dn="[^"]*")?/g, (m, cls, d) => `<div class="page-break${cls}"${d || ` data-dn="${esc(dn)}"`}${attrs}`);
    }

    function buildClaimHtml(approvals, claimNumber, dateFrom, dateTo, totalValue, claimType, opts) {
        opts = opts || {};
        const pinned = opts.printedAt ? new Date(opts.printedAt) : null;
        _printAt = pinned && !isNaN(pinned) ? pinned : null;
        _pct = opts.discountPct != null && isFinite(Number(opts.discountPct)) ? Number(opts.discountPct) : DISCOUNT_PERCENT;
        try { return buildClaimHtmlCore(approvals, claimNumber, dateFrom, dateTo, totalValue, claimType, opts); }
        finally { _printAt = null; _pct = DISCOUNT_PERCENT; }
    }
    function buildClaimHtmlCore(approvals, claimNumber, dateFrom, dateTo, totalValue, claimType, opts) {
        opts = opts || {};
        _claimIndex = opts.claimIndex != null ? opts.claimIndex : null;      // v16: the real claim's own id (financial_claims.id) is printed beside its name; a trial print has none
        _signOn = !!opts.sign && !!_SIGS;
        _stampVisits = _signOn && !!opts.stampVisits;
        const logoUrl = 'https://mafonoitqwwztotgigjg.supabase.co/storage/v1/object/public/logos/logo.png';
        const supervisorName = opts.supervisor || U.userDisplayName();
        const now = (_printAt || new Date()).toLocaleDateString('ar-EG');
        
        let printContent = `<!DOCTYPE html><html dir="rtl"><head><meta charset="UTF-8"><title>المطالبة المالية - ${esc(claimNumber)}</title>
        <style>
            * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }   /* v29: coloured department-bill design */
            @media print {
                body { margin: 0; padding: 5px; }
                * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }   /* coloured headers must survive browser printing */
                .page-break { page-break-before: always; }
                table { page-break-inside: avoid; }
            }
            body {
                font-family: 'Segoe UI', 'Tajawal', Arial, sans-serif;
                direction: rtl;
                margin: 0;
                padding: 8px;
                background: white;
                font-size: 9px;
            }
            table {
                width: 100%;
                border-collapse: collapse;
            }
            th, td {
                border: 1px solid #ddd;
                padding: 4px;
                text-align: center;
                font-size: 8px;
            }
            th {
                background-color: #f2f2f2;
                font-size: 9px;
            }
            .signature-line {
                width: 150px;
                text-align: center;
                border-top: 1px solid #000;
                padding-top: 3px;
                font-size: 8px;
            }
            @page cover { size: A4 landscape; margin: 8mm; }
            .cover-page { page: cover; }
            .cover-page table { page-break-inside: auto; }
            .cover-page th, .cover-page td { padding: 2px 3px; }
            .logo-container {
                width: 100%;
                background: #f8f9fa;
                text-align: center;
                padding: 5px 0;
                margin-bottom: 10px;
            }
            .logo-container img {
                height: 50px;
                width: auto;
                object-fit: contain;
            }
            ${REPORT_CSS}
            ${MAIN_COVER_CSS}
            ${signCss()}
            /*@@PAGER_CSS@@*/
        </style><!--@@PAGER@@--></head><body>`;
        
        // per approval, in the on-screen order: detailed invoice → final invoice → medical report; the covers follow
        const wantDetailed = claimType === 'detailed' || claimType === 'both';
        const wantFinal = claimType === 'final' || claimType === 'both';
        const wantReport = opts.withReport !== false || claimType === 'report';
        // v11 — batched printing: a part prints only its own approvals (docs) and/or the covers of the WHOLE claim
        const docList = opts.onlyCovers ? [] : approvals;
        const coverList = opts.skipCovers ? [] : (opts.coverApprovals || approvals);
        const coverAsOf = opts.asOf || V.asOf;
        const covers = opts.coverGroups || (opts.skipCovers ? [] : makeCoverGroups(coverList));          // v26: built before the documents so every page can be located (cover x · row y)
        const loc = buildLoc(opts.locGroups || (covers.length ? covers : makeCoverGroups(approvals)));
        if (opts.mainCover) printContent += buildMainCoverHtml(claimNumber, logoUrl, opts.mainTotals || claimTotals(approvals), { dateFrom, dateTo, asOf: coverAsOf });     // v19: first page
        for (const approval of docList) {
            if (wantDetailed) printContent += tagDocs(generateDetailedInvoice(approval, logoUrl, supervisorName, now, claimNumber), approval, 'INV', 'فاتورة تفصيلية', loc);
            if (wantFinal) printContent += tagDocs(generateFinalInvoice(approval, logoUrl, supervisorName, now, claimNumber), approval, 'FIN', 'فاتورة نهائية', loc);
            if (opts.stayBills) printContent += tagDocs(buildStayBills(approval, logoUrl, claimNumber, now), approval, 'STB', 'فاتورة إقامة', loc);       // v25
            if (opts.visitInv) printContent += tagDocs(generateVisitInvoices(approval, logoUrl, claimNumber, !!opts.visitOther), approval, 'VIS', 'فاتورة خدمات', loc);       // v24
            if (wantReport) printContent += tagDocs(buildApprovalReportHtml(approval, logoUrl, false), approval, 'RPT', 'Medical report', loc);
        }
        
        // v12 — covers: one set per (قانون الانتفاع + approval branch), max COVER_MAX_ROWS patients per cover; built on the WHOLE claim (never cut between parts)
        const coverTotal = opts.coverTotal || coverList.length;
                covers.forEach(c => {
            const coverNet = U.round2(c.rows.reduce((s, a) => s + a.net_total, 0));
            printContent += `<div class="page-break cover-page" data-dn="غطاء المطالبة" data-code="CV" data-cv="${c.idx}" data-cvt="${c.total}" style="border: 2px solid #2c3e50; padding: 10px; text-align: center;">
                <div class="logo-container"><img src="${logoUrl}" alt="Logo"></div>
                <h3 style="font-size: 14px; margin: 6px 0;">غطاء مطالبة مالية - Claim Cover Letter</h3>
                <div style="font-size: 10px; display: flex; justify-content: space-between; margin: 4px 0;">
                    <span><strong>رقم المطالبة:</strong> ${claimLabelHtml(claimNumber)}</span>
                    <span><strong>قانون الانتفاع:</strong> ${esc(c.law)}</span>
                    <span><strong>الفرع:</strong> ${esc(c.branch)}</span>
                    <span><strong>الغطاء:</strong> ${c.idx}</span>
                </div>
                <table style="width: 100%; margin: 6px 0;">
                    <thead><tr><th>#</th><th>اسم المريض</th><th>الرقم القومي</th><th>رقم الموافقة</th><th>الرقم التأميني</th><th>قانون الانتفاع</th><th>رقم الفاتورة النهائية</th><th>القيمة بعد الخصم</th><th>اسم الفرع</th></tr></thead>
                    <tbody>${c.rows.map((a, i) => `<tr><td>${i + 1}</td><td>${esc(a.patient_name)}</td><td>${esc(a.patient_national_id)}</td><td>${esc(a.approval_number)}</td><td>${esc(a.insurance_number || '-')}</td><td>${esc(a.usufruct_law || '-')}</td><td>${esc(a.final_serial ?? '-')}</td><td>${fmt(a.net_total)}</td><td>${esc(branchOf(a.branch))}</td></tr>`).join('')}</tbody>
                    <tfoot><tr style="font-weight: bold; background: #e8f4f8;"><td colspan="7" style="text-align: left;">إجمالي هذا الغطاء (${c.rows.length} فاتورة)</td><td>${fmt(coverNet)}</td><td></td></tr></tfoot>
                </table>
                <div style="font-size: 9px; margin-top: 6px;">إجمالي عدد الموافقات في المطالبة: ${coverTotal}</div>
                ${_signOn ? sigFooter('cover', c.idx) : `<div class="sigrow" style="display: flex; justify-content: space-between; margin-top: 18px;"><div class="signature-line">التوقيع: ${esc(supervisorName)}</div><div class="signature-line">ختم المؤسسة</div></div>`}
            </div>`;
        });
        
        printContent += `</body></html>`;
        // v27: every font of the claim is enlarged BEFORE the page engine (and its small footer) is added, so the page count and the cuts are measured on the final sizes
        if (fontBoost()) printContent = bumpFonts(printContent);
        return printContent.replace('/*@@PAGER_CSS@@*/', () => PAGER_CSS).replace('<!--@@PAGER@@-->', () => pagerScript(claimNumber));
    }
    
    async function init() {
        console.log('💰 Initializing Financial Claims Module...');
        try {
            if (!window.RCM) throw new Error('shared-utils.js (window.RCM) must load before financial-claims.js');
            createClaimsSection();
            window.searchApprovalsForClaim = searchApprovalsForClaim;
            window.selectAllApprovals = selectAllApprovals;
            window.deselectAllApprovals = deselectAllApprovals;
            window.toggleSelectAll = toggleSelectAll;
            window.updateSelectedCount = updateSelectedCount;
            window.generateClaim = generateClaim;
            console.log('✅ Financial Claims Module ready (performance optimized)');
            window.financialClaimsReady = true;
        } catch(e) {
            console.error('❌ Financial Claims Module failed:', e);
            window.financialClaimsReady = false;
        }
    }
    
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();
