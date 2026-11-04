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
 *   - patients.insurance_number / patients.usufruct_law are read from the patients table
 *     (see sql/insurance_claim_migration.sql)
 */

(function() {
    console.log('💰 Financial Claims Module loading...');
    
    window.financialClaimsReady = false;
    
    const SUPABASE_URL = 'https://rwvxhoubyztyeeyhamrn.supabase.co';
    const U = window.RCM;                       // shared helpers (shared-utils.js must load first)
    const esc = v => (U ? U.escapeHtml(v) : String(v ?? ''));
    const fmt = v => (U ? U.money(v) : String(v ?? 0));
    let _generating = false;                    // double-click guard
    // approval-letter wording that older data left in the diagnosis column is NOT a diagnosis → treated as «not recorded» (hi-diagnosis.js cleanDx)
    const dxOf = v => { const s = String(v || '').trim(); return (s && window.HIDiagnosis) ? window.HIDiagnosis.cleanDx(s) : s; };
    let MC_READY = true;                        // service_items_backup.med_class exists (sql/hi_med_class.sql) — falls back to the name rules when it does not
    const sib = () => `service_items_backup(item_name,type_id${MC_READY ? ',med_class' : ''},service_types(type_name))`;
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
    const BRANCH_NAME = 'فرع القاهره';
    const COVER_MAX_ROWS = 30;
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
    const V = { q: '', law: '', data: 'all', includeActive: false, sort: 'expiry_date', dir: 'asc', asOf: '', asOfTouched: false };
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
    };
    const norm = s => String(s ?? '').toLowerCase().replace(/[\u064B-\u065F\u0670\u0640]/g, '').replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').trim();
    const $ = id => document.getElementById(id);
    const nz = v => (v === '' || v === null || v === undefined);

    function defaultAsOf(dateTo) {
        const today = U ? U.localISODate() : new Date().toISOString().slice(0, 10);
        return (dateTo && dateTo < today) ? dateTo : today;
    }
    // recompute expired/active for every found approval against the as-of date
    function applyAsOf(list, asOf) {
        (list || currentApprovals).forEach(a => {
            a.isExpired = !!a.expiry_raw && a.expiry_raw < (asOf || V.asOf);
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
    const incomplete = a => !a.insurance_number || !a.usufruct_law;
    function eligible(a) { return V.includeActive || a.isExpired; }
    function visibleApprovals() {
        let rows = currentApprovals.filter(eligible);
        const words = norm(V.q).split(/\s+/).filter(Boolean);
        if (words.length) rows = rows.filter(a => { const hay = norm([a.patient_name, a.patient_national_id, a.approval_number, a.insurance_number, a.usufruct_law].join(' ')); return words.every(w => hay.includes(w)); });
        if (V.law) rows = rows.filter(a => (a.usufruct_law || '') === V.law);
        if (V.data === 'missing') rows = rows.filter(incomplete); else if (V.data === 'complete') rows = rows.filter(a => !incomplete(a));
        return sortApprovals(rows, V.sort, V.dir);
    }
    // approvals to print: exactly the ticked ones, in the order the user sees
    function orderedSelected() { return sortApprovals(currentApprovals.filter(a => selectedApprovalIds.has(a.id) && eligible(a)), V.sort, V.dir); }

    function createClaimsSection() {
        const mainContainer = document.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen');
        if (!mainContainer) { console.error('Main container not found'); return false; }
        if (document.getElementById('claimsSection')) return true;

        const claimsSection = document.createElement('div');
        claimsSection.id = 'claimsSection';
        claimsSection.className = 'section hidden';
        claimsSection.innerHTML = `
            <div class="bg-white rounded-2xl shadow p-6 mb-6" dir="rtl">
                <div class="flex flex-wrap items-center justify-between gap-2 mb-5">
                    <div>
                        <h2 class="text-2xl font-extrabold">المطالبات المالية — التأمين الصحي</h2>
                        <p class="text-sm text-gray-500 mt-1">المطالبة تُبنى على <b>الموافقات المنتهية</b> في تاريخ الاحتساب: تُطالَب <b>كل</b> مشتريات الموافقة (بغض النظر عن تاريخ الصرف). ما يتبقى غير مُطالَب به هو صرف موافقات لم تنتهِ بعد. الموافقات السارية استثناء يُفعَّل يدويًا.</p>
                    </div>
                </div>
                <div class="grid md:grid-cols-5 gap-4 mb-4">
                    <div><label class="block text-xs font-bold text-gray-600 mb-1">من تاريخ انتهاء الموافقة (اختياري)</label><input type="date" id="claimDateFrom" class="w-full p-2.5 border rounded-xl"></div>
                    <div><label class="block text-xs font-bold text-gray-600 mb-1">إلى تاريخ (نهاية الفترة)</label><input type="date" id="claimDateTo" class="w-full p-2.5 border rounded-xl"></div>
                    <div><label class="block text-xs font-bold text-gray-600 mb-1">تاريخ الاحتساب — تُطالَب الموافقات المنتهية قبله</label><input type="date" id="claimAsOf" class="w-full p-2.5 border rounded-xl"></div>
                    <div><label class="block text-xs font-bold text-gray-600 mb-1">نوع المطالبة</label>
                        <select id="claimType" class="w-full p-2.5 border rounded-xl">
                            <option value="both">كلا الفاتورتين (Detailed + Final)</option>
                            <option value="detailed">تفصيلية فقط (Detailed Invoice)</option>
                            <option value="final">نهائية فقط (Final Invoice)</option>
                            <option value="report">التقارير الطبية فقط</option>
                        </select></div>
                    <div class="flex items-end"><button onclick="searchApprovalsForClaim()" class="bg-indigo-600 text-white px-6 py-2.5 rounded-xl w-full hover:bg-indigo-700 font-bold"><i class="ri-search-line"></i> بحث</button></div>
                </div>
                <div class="p-3 rounded-xl border border-indigo-200 bg-indigo-50 text-sm mb-2">المطالبة الحقيقية تُطبع <b>مرة واحدة كل شهر</b> وتُسمّى باسم شهر الطباعة: المطالبة القادمة ستحمل الاسم <b id="claimMonthLabel" dir="ltr">${monthClaimLabel()}</b>.
                    استخدم زر «معاينة» لتجربة الطباعة دون تسجيل مطالبة.</div>
                <label class="flex items-center gap-2 p-3 rounded-xl border border-gray-200 cursor-pointer mb-2">
                    <input type="checkbox" id="claimAttachReport" checked>
                    <span class="text-sm"><b>إرفاق التقرير الطبي</b> لكل موافقة بعد مستنداتها (يُبنى تلقائيًا من بيانات الصرف)</span>
                </label>
                <label class="flex items-start gap-2 p-3 rounded-xl border border-amber-300 bg-amber-50 cursor-pointer mb-2">
                    <input type="checkbox" id="claimIncludeActive" class="mt-1">
                    <span class="text-sm"><b>إدراج الموافقات السارية (استثناء)</b> — مشتريات موافقات لم تنتهِ بعد في تاريخ الاحتساب. لا تُفعّله إلا لمطالبة استثنائية.</span>
                </label>
                <div id="claimHiddenNote"></div>
            </div>

            <div id="claimResultsWrap" class="bg-white rounded-2xl shadow p-6" dir="rtl">
                <div id="claimToolbar" class="hidden mb-4">
                    <div class="grid md:grid-cols-5 gap-3">
                        <input id="claimFilterQ" type="text" placeholder="تصفية: مريض / رقم قومي / رقم موافقة / رقم تأميني" class="p-2.5 border rounded-xl md:col-span-2" autocomplete="off">
                        <select id="claimFilterLaw" class="p-2.5 border rounded-xl"><option value="">كل القوانين</option></select>
                        <select id="claimFilterData" class="p-2.5 border rounded-xl"><option value="all">كل البيانات</option><option value="complete">بيانات التأمين مكتملة</option><option value="missing">بيانات التأمين ناقصة</option></select>
                        <div class="flex gap-2"><select id="claimSort" class="p-2.5 border rounded-xl flex-1">${Object.entries(SORTS).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join('')}</select>
                            <button type="button" id="claimDir" class="px-3 border rounded-xl bg-gray-50 hover:bg-gray-100" title="عكس الاتجاه">↑</button></div>
                    </div>
                </div>
                <div id="claimSummary" class="mb-4"></div>
                <div id="claimActionsPanel" class="hidden mb-4 flex flex-wrap items-center gap-3">
                    <button onclick="selectAllApprovals()" class="bg-gray-600 text-white px-4 py-2 rounded-lg hover:bg-gray-700"><i class="ri-checkbox-line"></i> تحديد المعروض</button>
                    <button onclick="deselectAllApprovals()" class="bg-gray-500 text-white px-4 py-2 rounded-lg hover:bg-gray-600"><i class="ri-checkbox-blank-line"></i> إلغاء التحديد</button>
                    <button onclick="previewClaim()" class="bg-amber-500 text-white px-5 py-2 rounded-lg hover:bg-amber-600 font-bold" title="طباعة تجريبية — لا تُسجَّل مطالبة ولا تتغير حالة أي صرف"><i class="ri-eye-line"></i> معاينة (بدون تسجيل)</button>
                    <button onclick="generateClaim()" class="bg-emerald-600 text-white px-6 py-2 rounded-lg hover:bg-emerald-700 font-bold"><i class="ri-printer-line"></i> إنشاء المطالبة وطباعتها</button>
                    <span id="claimSelInfo" class="text-sm text-gray-600"></span>
                </div>
                <div id="approvalsForClaimResults" class="overflow-x-auto">
                    <div class="text-center text-gray-400 py-8">اختر الفترة الزمنية ثم اضغط بحث</div>
                </div>
            </div>
        `;
        mainContainer.appendChild(claimsSection);
        wireClaimsUi();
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
        $('claimSort')?.addEventListener('change', () => { V.sort = $('claimSort').value; renderClaimsView(); });
        $('claimDir')?.addEventListener('click', () => { V.dir = V.dir === 'asc' ? 'desc' : 'asc'; renderClaimsView(); });
        const res = $('approvalsForClaimResults');
        res?.addEventListener('change', ev => {
            const cb = ev.target.closest && ev.target.closest('.approval-checkbox');
            if (cb) { const id = parseInt(cb.dataset.id, 10); if (cb.checked) selectedApprovalIds.add(id); else selectedApprovalIds.delete(id); updateSelectedCount(); }
            else if (ev.target.id === 'selectAllCheckbox') toggleSelectAll();
        });
        res?.addEventListener('click', ev => {
            const th = ev.target.closest && ev.target.closest('th[data-sort]');
            if (th) { const k = th.dataset.sort; if (V.sort === k) V.dir = V.dir === 'asc' ? 'desc' : 'asc'; else { V.sort = k; V.dir = 'asc'; } renderClaimsView(); return; }
            const dxb = ev.target.closest && ev.target.closest('[data-hi-edit-dx]');
            if (dxb) { editDiagnosis(dxb.dataset.hiEditDx); return; }
            const ed = ev.target.closest && ev.target.closest('[data-hi-edit-patient]');
            if (ed && window.HIPatientInsurance) window.HIPatientInsurance.editForPatient(ed.dataset.hiEditPatient, { onSaved: () => searchApprovalsForClaim() });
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
        if (!dateTo) { window.showToast('الرجاء اختيار تاريخ نهاية الفترة', 'error'); return; }
        if (dateFrom && dateFrom > dateTo) { window.showToast('تاريخ البداية بعد تاريخ النهاية', 'error'); return; }
        V.asOf = $('claimAsOf').value || defaultAsOf(dateTo);
        V.includeActive = $('claimIncludeActive').checked;

        resultsEl.innerHTML = '<div class="text-center text-gray-400 py-8"><i class="ri-loader-4-line animate-spin text-xl"></i><p class="mt-2">جاري البحث...</p></div>';
        try {
            const headers = window.getHeaders ? window.getHeaders() : {};
            // UNCLAIMED, non-refunded purchases in the service_date range (claim_id IS NULL = never billed twice). Paged: PostgREST caps at 1000.
            await loadDiscountRules();
            const buildPurchasesUrl = () =>
                `${SUPABASE_URL}/rest/v1/purchases` +
                `?select=id,quantity,unit_price,service_date,approval_id,is_refunded,` +
                `custom_item_name,custom_type_id,custom_type:service_types!custom_type_id(type_name),stay_from,stay_to,` +
                `${sib()},approvals!inner(id)` +
                // v5: purchases are picked by the APPROVAL's dates, never by the dispensing date:
                // every unclaimed purchase of an approval that is expired at the as-of date is taken, whenever it was dispensed
                (V.includeActive ? `&approvals.issue_date=lte.${encodeURIComponent(dateTo)}` : `&approvals.expiry_date=lt.${encodeURIComponent(V.asOf)}`) +
                (dateFrom ? `&approvals.expiry_date=gte.${encodeURIComponent(dateFrom)}` : '') +
                `&is_refunded=not.is.true&claim_id=is.null&order=approval_id.asc,id.asc`;
            let allPurchases;
            try { allPurchases = await window.fetchAllPages(buildPurchasesUrl(), headers); }
            catch (e) { if (MC_READY && isMissingMedClass(e)) { MC_READY = false; allPurchases = await window.fetchAllPages(buildPurchasesUrl(), headers); } else throw e; }
            if (allPurchases.length === 0) {
                window.showToast('لا توجد مشتريات غير مُطالَب بها لموافقات منتهية قبل تاريخ الاحتساب', 'info');
                currentApprovals = []; selectedApprovalIds = new Set(); renderClaimsView();
                return;
            }
            const purchasesByApproval = {};
            for (const p of allPurchases) (purchasesByApproval[p.approval_id] = purchasesByApproval[p.approval_id] || []).push(p);
            const uniqueApprovalIds = Object.keys(purchasesByApproval);

            // chunked IN() lookups that THROW on failure (a missing approval would silently produce a wrong total)
            const approvalMap = {};
            let apRows;
            try { apRows = await U.fetchIn('approvals', 'id', uniqueApprovalIds, 'id,approval_number,issue_date,expiry_date,patient_id,status,description,diagnosis'); DX_READY = true; }
            catch (e) {
                if (e?.response?.data?.code === '42703' || /diagnosis/i.test(String(e?.response?.data?.message || e?.message || ''))) {   // column not created yet → old behaviour, reports print a blank diagnosis line
                    DX_READY = false; apRows = await U.fetchIn('approvals', 'id', uniqueApprovalIds, 'id,approval_number,issue_date,expiry_date,patient_id,status,description');
                } else throw e;
            }
            apRows.forEach(a => { approvalMap[a.id] = a; });
            const patientIds = [...new Set(Object.values(approvalMap).map(a => a.patient_id).filter(Boolean))];
            const patientMap = {};
            (await U.fetchIn('patients', 'id', patientIds, 'id,name,national_id,insurance_number,usufruct_law')).forEach(p => { patientMap[p.id] = p; });

            const results = [];
            for (const approvalId of uniqueApprovalIds) {
                const approval = approvalMap[approvalId];
                const patient = approval ? patientMap[approval.patient_id] : null;
                const purchases = purchasesByApproval[approvalId];
                // one shared grouping (custom «صنف آخر» lines join the category they were dispensed under, appended after catalogue lines)
                const { totalValue, purchasesByType } = groupPurchases(purchases);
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
                    insurance_number: patient?.insurance_number || '',
                    usufruct_law: patient?.usufruct_law || '',
                    total_value: totalValue,
                    net_total: totals.net,
                    final_serial: null,
                    purchases_by_type: purchasesByType,
                    purchases_count: purchases.length,
                    purchase_ids: purchases.map(p => p.id),      // exactly what the user sees = exactly what gets stamped
                    isExpired: false, status: '', status_class: ''
                });
            }
            currentApprovals = results;
            selectedApprovalIds = new Set();
            applyAsOf();
            const hidden = results.filter(a => !a.isExpired).length;
            renderClaimsView();
            window.showToast(`تم العثور على ${results.length} موافقة (${results.length - hidden} منتهية${hidden ? ` · ${hidden} سارية${V.includeActive ? '' : ' مخفية'}` : ''})`, 'success');
        } catch (e) {
            console.error('Search error:', e);
            window.showToast('خطأ في البحث: ' + U.errMsg(e), 'error');
            resultsEl.innerHTML = '<div class="text-center text-red-500 py-8">حدث خطأ في تحميل البيانات</div>';
        }
    }

    function displayApprovalsForClaim() { renderClaimsView(); }       // kept: older callers

    function renderClaimsView() {
        const container = $('approvalsForClaimResults');
        const actionsPanel = $('claimActionsPanel');
        if (!container) return;
        const toolbar = $('claimToolbar'), summary = $('claimSummary'), note = $('claimHiddenNote');

        // sort / filter controls reflect state
        if ($('claimSort')) $('claimSort').value = V.sort;
        if ($('claimDir')) $('claimDir').textContent = V.dir === 'asc' ? '↑' : '↓';

        if (!currentApprovals.length) {
            container.innerHTML = '<div class="text-center text-gray-400 py-8">لا توجد موافقات مع مشتريات غير مُطالَب بها في هذه الفترة</div>';
            actionsPanel.classList.add('hidden'); toolbar.classList.add('hidden'); summary.innerHTML = ''; note.innerHTML = '';
            return;
        }
        toolbar.classList.remove('hidden');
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
            ${card('بيانات تأمين ناقصة', miss, miss ? 'bg-amber-50' : 'bg-gray-50')}${card('الإجمالي قبل الخصم', fmt(gross) + ' ج.م', 'bg-blue-50')}${card('الصافي بعد الخصم', fmt(net) + ' ج.م', 'bg-green-50')}</div>
            <div class="flex flex-wrap gap-2 mt-3">${Object.entries(byType).sort((a, b) => b[1].net - a[1].net).map(([k, v]) => `<span class="px-3 py-1 rounded-full bg-slate-100 text-xs">${esc(k)}: <b>${fmt(v.net)}</b> <span class="text-gray-400">(قبل الخصم ${fmt(v.gross)})</span></span>`).join('')}</div>`;

        actionsPanel.classList.remove('hidden');
        const arrow = k => V.sort === k ? (V.dir === 'asc' ? ' ▲' : ' ▼') : '';
        const th = (k, label) => `<th class="p-3 border text-right cursor-pointer select-none whitespace-nowrap" data-sort="${k}">${label}${arrow(k)}</th>`;
        const selectable = rows.filter(a => !incomplete(a));
        container.innerHTML = `
            <table class="w-full text-sm border">
                <thead class="bg-gray-100"><tr>
                    <th class="p-3 border w-10"><input type="checkbox" id="selectAllCheckbox" ${selectable.length && selectable.every(a => selectedApprovalIds.has(a.id)) ? 'checked' : ''}></th>
                    ${th('patient_name', 'المريض')}${th('approval_number', 'رقم الموافقة')}${th('issue_date', 'تاريخ الإصدار')}${th('expiry_date', 'تاريخ الانتهاء')}
                    <th class="p-3 border text-right">الحالة</th>${th('insurance_number', 'الرقم التأميني')}${th('usufruct_law', 'قانون الانتفاع')}<th class="p-3 border text-right">التشخيص (للتقرير الطبي)</th>${th('purchases_count', 'عدد المشتريات')}${th('total_value', 'الإجمالي')}${th('net_total', 'بعد الخصم')}
                </tr></thead>
                <tbody>${rows.length ? rows.map(a => {
                    const bad = incomplete(a);
                    return `<tr class="border-b ${a.isExpired ? '' : 'bg-amber-50'} ${bad ? 'opacity-90' : ''}">
                        <td class="p-3 border text-center"><input type="checkbox" class="approval-checkbox" data-id="${a.id}" ${selectedApprovalIds.has(a.id) ? 'checked' : ''} ${bad ? 'disabled title="بيانات التأمين ناقصة"' : ''}></td>
                        <td class="p-3 border"><div class="font-semibold">${esc(a.patient_name)}</div><div class="text-xs text-gray-500" dir="ltr">${esc(a.patient_national_id)}</div></td>
                        <td class="p-3 border font-mono" dir="ltr">${esc(a.approval_number)}</td>
                        <td class="p-3 border">${esc(a.issue_date)}</td>
                        <td class="p-3 border ${a.isExpired ? 'text-red-600 font-bold' : ''}">${esc(a.expiry_date)}</td>
                        <td class="p-3 border"><span class="${a.status_class} font-semibold">${esc(a.status)}</span></td>
                        <td class="p-3 border ${a.insurance_number ? '' : 'text-red-600'}">${esc(a.insurance_number || 'ناقص')}</td>
                        <td class="p-3 border ${a.usufruct_law ? '' : 'text-red-600'}">${esc(a.usufruct_law || 'ناقص')}${bad && a.patient_id != null ? ` <button type="button" data-hi-edit-patient="${esc(a.patient_id)}" class="mr-1 px-2 py-0.5 text-xs border rounded bg-white hover:bg-gray-100">✏️ إدخال</button>` : ''}</td>
                        <td class="p-3 border" style="min-width:170px">${a.diagnosis ? `<span class="text-xs" dir="auto">${esc(a.diagnosis)}</span>` : '<span class="text-amber-700 text-xs font-semibold">⚠ غير مُسجَّل</span>'}${DX_READY ? ` <button type="button" data-hi-edit-dx="${a.id}" class="mr-1 px-2 py-0.5 text-xs border rounded bg-white hover:bg-gray-100">✏️</button>` : ''}</td>
                        <td class="p-3 border text-center">${a.purchases_count}</td>
                        <td class="p-3 border text-center">${fmt(a.total_value)}</td>
                        <td class="p-3 border text-center font-semibold">${fmt(a.net_total)}</td>
                    </tr>`;
                }).join('') : '<tr><td colspan="12" class="p-6 text-center text-gray-400">لا توجد نتائج مطابقة للتصفية</td></tr>'}</tbody>
            </table>`;
        updateSelectedCount();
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
    window.HIClaims = { rules: { DISCOUNT_PERCENT, BRANCH_NAME, COVER_MAX_ROWS, isDiscountedService, applyDiscounts }, groupPurchases, buildClaimHtml, sortApprovals, applyAsOf, defaultAsOf, SORTS, _state: V };
    window.searchApprovalsForClaim = searchApprovalsForClaim;
    window.selectAllApprovals = selectAllApprovals;
    window.deselectAllApprovals = deselectAllApprovals;
    window.toggleSelectAll = toggleSelectAll;
    window.updateSelectedCount = updateSelectedCount;
    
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
    
    function groupPurchases(purchases) {
        let totalValue = 0;
        const purchasesByType = {};
        for (const p of purchases) {
            const typeName = purchaseTypeName(p), typeId = purchaseTypeId(p);
            const itemTotal = U.round2(U.num(p.quantity) * U.num(p.unit_price));
            totalValue = U.round2(totalValue + itemTotal);
            if (!purchasesByType[typeId]) purchasesByType[typeId] = { type_name: typeName, items: [], subtotal: 0, isDiscounted: isDiscountedService(typeName) };
            purchasesByType[typeId].items.push({ item_name: purchaseItemName(p), quantity: p.quantity, unit_price: p.unit_price, total: itemTotal,
                service_date: p.service_date || '-', stay_from: p.stay_from || '', stay_to: p.stay_to || '', is_custom: isCustomLine(p),
                med_class: isCustomLine(p) ? '' : String(p.service_items_backup?.med_class || '').trim() });
            purchasesByType[typeId].subtotal = U.round2(purchasesByType[typeId].subtotal + itemTotal);
        }
        // «صنف آخر» lines go after the catalogue lines of their category (same bill, same subtotal, same discount)
        Object.values(purchasesByType).forEach(t => { t.items = [...t.items.filter(i => !i.is_custom), ...t.items.filter(i => i.is_custom)]; });
        return { totalValue, purchasesByType: orderGroups(purchasesByType) };
    }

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
        const activeCount = selectedApprovals.filter(a => !a.isExpired).length;
        if (!preview && activeCount && !confirm(`المطالبة تتضمن ${activeCount} موافقة سارية (لم تنتهِ في تاريخ الاحتساب ${V.asOf}). هل تريد المتابعة؟`)) return;
        const dateFrom = document.getElementById('claimDateFrom').value;
        const dateTo = document.getElementById('claimDateTo').value;
        const claimType = document.getElementById('claimType').value;
        const withReport = claimType === 'report' || $('claimAttachReport')?.checked !== false;
        const label = monthClaimLabel();
        
        // open the print window NOW (inside the click) — after an await the popup blocker refuses it
        const printWindow = U.openPrintWindow(preview ? 'معاينة المطالبة' : 'المطالبة المالية');
        if (!printWindow) window.showToast('الرجاء السماح بالنوافذ المنبثقة للطباعة', 'error');
        
        _generating = true;
        window.showToast(preview ? 'جاري تجهيز المعاينة (لن تُسجَّل مطالبة)...' : 'جاري إنشاء المطالبة...', 'info');
        const headers = window.getHeaders ? window.getHeaders() : {};
        
        // ── PREVIEW: nothing is written — no claim number, no stamping of purchases, no final-invoice serials ──
        if (preview) {
            try {
                const copy = selectedApprovals.map(a => ({ ...a, final_serial: '(معاينة)' }));
                const total = U.round2(copy.reduce((s, a) => s + a.total_value, 0));
                const html = buildClaimHtml(copy, `${label} (معاينة)`, dateFrom, dateTo, total, claimType, { preview: true, withReport });
                if (printWindow) U.writeAndPrint(printWindow, html);
                window.showToast('هذه معاينة فقط — لم تُسجَّل أي مطالبة', 'info');
            } catch (e) {
                console.error('Preview error:', e);
                if (printWindow && !printWindow.closed) printWindow.close();
                window.showToast('خطأ في المعاينة: ' + U.errMsg(e), 'error');
            } finally { _generating = false; }
            return;
        }
        
        try {
            // the cover needs both patient values: stop BEFORE anything is created or stamped
            const incomplete = selectedApprovals.filter(a => !a.insurance_number || !a.usufruct_law);
            if (incomplete.length) {
                const names = [...new Set(incomplete.map(a => a.patient_name))].slice(0, 8).join('، ');
                throw new Error(`بيانات ناقصة (الرقم التأميني / قانون الانتفاع) للمرضى: ${names}${incomplete.length > 8 ? ' ...' : ''} — أكملها أو ألغِ تحديد هذه الموافقات`);
            }
            // medical reports: nothing is created until the person has seen what is still wrong (missing diagnosis, bad national id, future dates)
            if (withReport) {
                const bad = selectedApprovals.map(a => ({ a, list: reportIssues(a) })).filter(x => x.list.length);
                if (bad.length) {
                    const lines = bad.slice(0, 8).map(x => `• ${x.a.patient_name} (${x.a.approval_number}): ${x.list.join(' · ')}`).join('\n');
                    if (!confirm(`ملاحظات على التقارير الطبية (${bad.length} موافقة):\n${lines}${bad.length > 8 ? '\n…' : ''}\n\nسيُطبع سطر التشخيص فارغًا لمن لا تشخيص له. هل تريد إنشاء المطالبة رغم ذلك؟`)) {
                        if (printWindow && !printWindow.closed) printWindow.close();
                        _generating = false;
                        return;
                    }
                }
            }
            // one real claim per month: warn when this month's claim already exists
            const existing = await countMonthClaims(label);
            if (existing > 0 && !confirm(`توجد بالفعل مطالبة باسم ${label} (عددها ${existing}). المطالبة الحقيقية تُطبع مرة واحدة شهريًا — هل تريد إنشاء مطالبة إضافية باسم ${label}-${existing + 1}؟`)) {
                if (printWindow && !printWindow.closed) printWindow.close();
                _generating = false;
                return;
            }
            await loadDiscountRules();
            // v5: ONE atomic server call — claim number, claim, approvals (with frozen gross/discount/net + patient snapshot),
            // every unclaimed purchase of those approvals, and the final-invoice serials. All of it happens or none of it.
            const res = await axios.post(`${SUPABASE_URL}/rest/v1/rpc/hi_create_claim`, {
                p_approval_ids: selectedApprovals.map(a => a.id), p_cutoff: V.asOf, p_from: dateFrom || null,
                p_discount_percent: DISCOUNT_PERCENT, p_include_active: V.includeActive
            }, { headers: { ...headers, 'Content-Type': 'application/json' } });
            const r = res.data || {};
            if (!r.ok) throw new Error('تعذر إنشاء المطالبة');
            // v6: the claim is named after the month it is printed in (the server number CL-… stays as fallback)
            const monthName = await nameClaimByMonth(r.claim_id, label, existing);
            const claimNumber = monthName || r.claim_number;
            if (!monthName) window.showToast(`تعذر تسمية المطالبة ${label} — بقي رقمها ${r.claim_number}`, 'error');
            const totalValue = U.round2(r.gross);
            currentClaimId = r.claim_id;
            // From here on the claim EXISTS. The code below only prepares the printout from what the database really claimed.
            let html = null;
            try {
                const purchases = await window.fetchAllPages(
                    `${SUPABASE_URL}/rest/v1/purchases?select=id,quantity,unit_price,service_date,approval_id,custom_item_name,custom_type_id,custom_type:service_types!custom_type_id(type_name),stay_from,stay_to,` +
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
                html = buildClaimHtml(selectedApprovals, claimNumber, dateFrom, dateTo, totalValue, claimType, { preview: false, withReport });
            } catch (pe) {
                console.error('claim print preparation failed', pe);
                window.showToast(`تم إنشاء المطالبة ${esc(claimNumber)} لكن تعذر تجهيز الطباعة: ${U.errMsg(pe)}`, 'error');
            }
            if (html && printWindow) U.writeAndPrint(printWindow, html);
            else if (printWindow && !printWindow.closed) printWindow.close();
            if (html) window.showToast(`تم إنشاء المطالبة ${esc(claimNumber)} بنجاح`, 'success');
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
                    <span><strong>رقم المطالبة:</strong> ${esc(claimNumber)}</span>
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
        
        html += `<div style="margin-top: 12px; display: flex; justify-content: space-between; padding-top: 8px; font-size: 9px;">
            <div style="width: 150px; text-align: center; border-top: 1px solid #000; padding-top: 3px;">التوقيع</div>
            <div style="width: 150px; text-align: center; border-top: 1px solid #000; padding-top: 3px;">ختم المؤسسة</div>
        </div></div>`;
        
        return html;
    }
    
    function generateFinalInvoice(approval, logoUrl, supervisorName, now, claimNumber) {
        // Calculate summary per service type
        const serviceTypes = Object.keys(approval.purchases_by_type);
        const summaryRows = [];
        let grandTotalBeforeDiscount = 0;
        let grandTotalAfterDiscount = 0;
        
        for (const typeId of serviceTypes) {
            const typeData = approval.purchases_by_type[typeId];
            const hasDiscount = typeData.isDiscounted;
            const discountPercent = hasDiscount ? DISCOUNT_PERCENT : 0;
            const typeSubtotal = typeData.subtotal;
            const discountValue = typeData.discount_value || 0;
            const typeTotalAfterDiscount = U.round2(typeSubtotal - discountValue);
            
            grandTotalBeforeDiscount += typeSubtotal;
            grandTotalAfterDiscount += typeTotalAfterDiscount;
            
            summaryRows.push({
                type_name: typeData.type_name,
                subtotal: typeSubtotal,
                discount_percent: discountPercent,
                discount_value: discountValue,
                total_after_discount: typeTotalAfterDiscount
            });
        }
        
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
                    <span><strong>رقم المطالبة:</strong> ${esc(claimNumber)}</span>
                    <span><strong>التاريخ:</strong> ${now}</span>
                    <span><strong>المشرف:</strong> ${esc(supervisorName)}</span>
                </div>
                <div style="display: flex; justify-content: space-between; margin-top: 4px;">
                    <span><strong>رقم الفاتورة النهائية:</strong> ${esc(approval.final_serial ?? '-')}</span>
                    <span><strong>الرقم التأميني:</strong> ${esc(approval.insurance_number || '-')}</span>
                    <span><strong>قانون الانتفاع:</strong> ${esc(approval.usufruct_law || '-')}</span>
                    <span><strong>الفرع:</strong> ${BRANCH_NAME}</span>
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
                            <td style="border: 1px solid #ddd; padding: 6px;">${esc(row.type_name)}</td>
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
            
            <div style="margin-top: 15px; display: flex; justify-content: space-between; padding-top: 10px; font-size: 9px;">
                <div style="width: 150px; text-align: center; border-top: 1px solid #000; padding-top: 3px;">التوقيع</div>
                <div style="width: 150px; text-align: center; border-top: 1px solid #000; padding-top: 3px;">ختم المؤسسة</div>
            </div>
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
        ['antiviral', /aciclovir|acyclovir|aciglotir|acivirax|zovirax|virustat|valcyte|valganciclovir|ganciclovir|gavir|exosirylic/],   // antivirals
        ['antibiotic', /alfaclindamycin|clindam|amikacin|\be mox|\be-mox|\bemox|megamox|augmentin|ultracillin|sulbin|validoctam|cefaxone|epicphin|ceftriax|pimfast|kempopim|cefepim|cefotax|plucefox|zavicefta|fortum|velosef|duricef|ciprocin|\bcipro|quinospan|levofloxacin|lebactovo|tavanic|moxiflox|colomy|colixin|rotacolibiotic|colisti|vanco|vetopharm|tygacil|tigacyclex|tegasterk|linezol|averozolid|elixozolid|linezox|lizezomentin|oxazolid|ameropem|winpenem|sunnymerop|meropenem|tazocin|zithotrac|azyldrox|azithro|metrogypton|cidogyl|flazol|trichogyl|metronidazol|flagyl|septazole|sutrim|co-trimoxazol|epigent|gentamicin|macrofuran|vibramycin|mupirax|mupiro|fusidic|unistafusin|gramycin|gastrobiotic|rifaximin|xithrone|zactaject|aztreonam|trustnal|bivatracin|tobrin|amoxicillin|ampicillin|sulfamethoxazol|trimethoprim|averzolid/],   // antibacterials (incl. topical antibacterials)
        ['topical', /dexatrol|epidexone|tobradex|kenacomb|quadriderm|daktacort|texacort|babay|helarium|hepta panthenol|extrauma|algesal|ointment|cream|oral spray|orex|tears naturale|betadine|uccmadin|oxogen peroxide|lead sub acetate|calamine|hyfresh|tantum|polyfresh|sediproct|iruxol|faktu|rivivoderm|revivoderm|hyalo|frost topical|sulfax|thrombexx|gtn|ekmasonid|wouncure|topical powder/],   // non-anti-infective creams, ointments, eye/ear drops, antiseptics
        ['bone', /xgeva|prolia|denosumab|osteozomet|bonemic|calbitin|zoledron|zometa|bone care|alfacalcidol|cal preg|d\.dep|\bcalcium\b(?! gluconate)|sunnyshift|boneimc/],   // bone-modifying agents, calcium, vitamin D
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
            case 'Medication': return mc || classifyMedication(n).group;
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
    // what must be right BEFORE a report is printed (shown in red on a preview, asked about before a real claim)
    function reportIssues(approval) {
        const out = [];
        const today = U.localISODate ? U.localISODate() : new Date().toISOString().slice(0, 10);
        const dates = [];
        for (const t of Object.values(approval.purchases_by_type || {})) for (const it of t.items) if (/^\d{4}-\d{2}-\d{2}/.test(it.service_date || '')) dates.push(it.service_date.slice(0, 10));
        if (dates.some(d => d > today)) out.push('يوجد تاريخ صرف مستقبلي — راجع البيانات');
        if (!parseNationalId(approval.patient_national_id).valid) out.push('الرقم القومي غير صالح — تعذر استنتاج السن والنوع');
        if (!cleanName(approval.diagnosis)) out.push('التشخيص غير مُسجَّل لهذه الموافقة');
        // v10: stay checks — an ICU residence line saved without its period, and services dated outside the stay
        let sMin = '', sMax = '', icuNoDates = false;
        const dated = [];
        for (const t of Object.values(approval.purchases_by_type || {})) for (const it of t.items) {
            const nm = String(it.item_name || '');
            if (it.stay_from && it.stay_to && stayKind(nm)) { const f = it.stay_from.slice(0, 10), e2 = it.stay_to.slice(0, 10); if (!sMin || f < sMin) sMin = f; if (!sMax || e2 > sMax) sMax = e2; }
            if (stayKind(nm) === 'icu' && !(it.stay_from && it.stay_to)) icuNoDates = true;
            if (/^\d{4}-\d{2}-\d{2}/.test(it.service_date || '') && canonType(t.type_name) !== 'O.R' && reportClassify(t.type_name, nm, '') !== 'accommodation') dated.push(it.service_date.slice(0, 10));
        }
        if (icuNoDates) out.push('إقامة الرعاية المركزة بدون فترة (من – إلى) — لن تظهر مدة الإقامة في التقرير');
        if (sMin && dated.some(d => d < sMin || d > sMax)) out.push('يوجد صرف بتاريخ خارج فترة الإقامة — راجع التواريخ');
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
            else if (g === 'blood') { if (!/container|sealer|irradiation|قربه|لحام/i.test(l.rawName)) x.blood.push(l.rname); }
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
            if (x.blood.length) p.push(ln(`<b>Blood products:</b> ${e(uniq(x.blood).join(', '))}.`));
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
        const nBlood = lines.filter(l => l.group === 'blood' && !/container|sealer|irradiation|قربه|لحام/i.test(l.rawName)).length;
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
                icuCollect(icu, t.type_name, it);
                const date = /^\d{4}-\d{2}-\d{2}/.test(it.service_date) ? it.service_date.slice(0, 10) : '';
                if (it.stay_from && it.stay_to) stays.push([it.stay_from.slice(0, 10), it.stay_to.slice(0, 10)]);
                const g = reportClassify(t.type_name, it.item_name, it.med_class);
                lines.push({ group: g, name: String(it.item_name || ''), rawName: String(it.item_name || ''), rname: reportName(it.item_name), type: t.type_name, date,
                    from: it.stay_from ? it.stay_from.slice(0, 10) : '', to: it.stay_to ? it.stay_to.slice(0, 10) : '', qty: Number(it.quantity) || 0 });
                if (!date) continue;
                if (!enc.has(date)) enc.set(date, { supplies: false, groups: {} });
                const e = enc.get(date);
                if (g === 'supplies') { e.supplies = true; continue; }
                if (g === 'accommodation') continue;          // shown as the admission block, not as a drug/service line
                (e.groups[g] = e.groups[g] || new Set()).add(reportName(it.item_name));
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
        const pid = parseNationalId(approval.patient_national_id);
        const warn = preview ? reportIssues(approval) : [];
        const dx = cleanName(approval.diagnosis);              // a real diagnosis — never the approval's treatment text
        const idRow = (k, v) => `<td class="k">${k}</td><td>${esc(v || '—')}</td>`;
        const list = set => [...set].map(esc).join(', ');
        const encounters = dates.map(d => {
            const e = enc.get(d);
            const knownKeys = new Set(REPORT_GROUPS.map(x => x[0]));
            const extraGroups = Object.keys(e.groups).filter(k => !knownKeys.has(k)).map(k => [k, k.charAt(0).toUpperCase() + k.slice(1)]);   // a free-text med_class prints as its own heading
            const lines = [...REPORT_GROUPS, ...extraGroups].filter(([k]) => e.groups[k] && e.groups[k].size).map(([k, label]) => `<div class="ln"><b>${label}:</b> ${list(e.groups[k])}</div>`).join('');
            return `<div class="enc"><div class="dt">On ${dmy(d)}</div>${lines}${e.supplies ? '<div class="ln"><b>Medical supplies:</b> consumed</div>' : ''}</div>`;
        }).join('') || '<div class="ln">No dated services.</div>';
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
        return `<div class="page-break mr">
            <table class="mrwrap"><thead><tr><td class="mrhead">Medical report — ${esc(approval.patient_name)} — ID ${esc(approval.patient_national_id)} — Approval ${esc(approval.approval_number)}</td></tr></thead><tbody><tr><td class="mrbody">
                <div class="mrlogo"><img src="${logoUrl}" alt="Logo"></div>
                <h2>Medical report</h2><div class="sub">Health Insurance</div>
                <table class="mrid"><tr>${idRow('Patient name', approval.patient_name)}${idRow('National ID', approval.patient_national_id)}</tr>
                    <tr>${idRow('Age', pid.ageText)}${idRow('Sex', pid.sex)}</tr>
                    <tr>${idRow('Nationality', 'Egyptian')}${idRow('Approval no.', approval.approval_number)}</tr></table>
                <div class="ln"><b>Diagnosis:</b> ${dx ? esc(dx) : '<span class="dxblank">&nbsp;</span>'}</div>
                ${stayCase ? stayReportBody(lines, adm, pid) : `${admission}${icuPeriods}${icuSupport}
                <div class="ln hd"><b>Pt came to hospital at:</b></div>
                ${encounters}
                ${closing}`}
                ${warn.length ? `<div class="mrwarn">${warn.map(esc).join(' · ')}</div>` : ''}
                <div class="mrsign"><div class="sg">DOCTOR signature</div><div class="stamp">GRI-E stamp</div></div>
            </td></tr></tbody></table></div>`;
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

    function buildClaimHtml(approvals, claimNumber, dateFrom, dateTo, totalValue, claimType, opts) {
        opts = opts || {};
        const logoUrl = 'https://rwvxhoubyztyeeyhamrn.supabase.co/storage/v1/object/public/logos/logo.png';
        const supervisorName = U.userDisplayName();
        const now = new Date().toLocaleDateString('ar-EG');
        
        let printContent = `<!DOCTYPE html><html dir="rtl"><head><meta charset="UTF-8"><title>المطالبة المالية - ${esc(claimNumber)}</title>
        <style>
            @media print {
                body { margin: 0; padding: 5px; }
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
        </style></head><body>${opts.preview ? '<div class="pv-mark"><span>PREVIEW - معاينة</span></div>' : ''}`;
        
        // per approval, in the on-screen order: detailed invoice → final invoice → medical report; the covers follow
        const wantDetailed = claimType === 'detailed' || claimType === 'both';
        const wantFinal = claimType === 'final' || claimType === 'both';
        const wantReport = opts.withReport !== false || claimType === 'report';
        for (const approval of approvals) {
            if (wantDetailed) printContent += generateDetailedInvoice(approval, logoUrl, supervisorName, now, claimNumber);
            if (wantFinal) printContent += generateFinalInvoice(approval, logoUrl, supervisorName, now, claimNumber);
            if (wantReport) printContent += buildApprovalReportHtml(approval, logoUrl, !!opts.preview);
        }
        
        // Cover letters: one set per usufruct law ("قانون الانتفاع"), max COVER_MAX_ROWS patients per cover
        const byLaw = new Map();
        [...approvals]
            .sort((a, b) => String(a.patient_name).localeCompare(String(b.patient_name), 'ar'))
            .forEach(a => {
                const key = a.usufruct_law || 'غير محدد';
                if (!byLaw.has(key)) byLaw.set(key, []);
                byLaw.get(key).push(a);
            });
        const covers = [];
        [...byLaw.keys()].sort((a, b) => a.localeCompare(b, 'ar')).forEach(law => {
            const list = byLaw.get(law);
            const parts = Math.ceil(list.length / COVER_MAX_ROWS);
            for (let i = 0; i < parts; i++) covers.push({ law, part: i + 1, parts, rows: list.slice(i * COVER_MAX_ROWS, (i + 1) * COVER_MAX_ROWS) });
        });
        
        covers.forEach((c, ci) => {
            const coverNet = U.round2(c.rows.reduce((s, a) => s + a.net_total, 0));
            printContent += `<div class="page-break cover-page" style="border: 2px solid #2c3e50; padding: 10px; text-align: center;">
                <div class="logo-container"><img src="${logoUrl}" alt="Logo"></div>
                <h3 style="font-size: 14px; margin: 6px 0;">غطاء مطالبة مالية - Claim Cover Letter</h3>
                <div style="font-size: 10px; display: flex; justify-content: space-between; margin: 4px 0;">
                    <span><strong>رقم المطالبة:</strong> ${esc(claimNumber)}</span>
                    <span><strong>تاريخ الاحتساب:</strong> ${esc(dmy(V.asOf) || V.asOf)} <small>(الموافقات المنتهية قبل هذا التاريخ)</small></span>
                    <span><strong>قانون الانتفاع:</strong> ${esc(c.law)}</span>
                    <span><strong>الغطاء:</strong> ${c.part} / ${c.parts} (${ci + 1} من ${covers.length})</span>
                </div>
                <table style="width: 100%; margin: 6px 0;">
                    <thead><tr><th>#</th><th>اسم المريض</th><th>الرقم القومي</th><th>رقم الموافقة</th><th>الرقم التأميني</th><th>قانون الانتفاع</th><th>تاريخ الإصدار</th><th>الحالة</th><th>رقم الفاتورة النهائية</th><th>القيمة بعد الخصم</th><th>اسم الفرع</th></tr></thead>
                    <tbody>${c.rows.map((a, i) => `<tr><td>${i + 1}</td><td>${esc(a.patient_name)}</td><td>${esc(a.patient_national_id)}</td><td>${esc(a.approval_number)}</td><td>${esc(a.insurance_number || '-')}</td><td>${esc(a.usufruct_law || '-')}</td><td>${esc(a.issue_date)}</td><td>${esc(a.status)}</td><td>${esc(a.final_serial ?? '-')}</td><td>${fmt(a.net_total)}</td><td>${BRANCH_NAME}</td></tr>`).join('')}</tbody>
                    <tfoot><tr style="font-weight: bold; background: #e8f4f8;"><td colspan="9" style="text-align: left;">إجمالي هذا الغطاء (${c.rows.length} فاتورة)</td><td>${fmt(coverNet)}</td><td></td></tr></tfoot>
                </table>
                <div style="font-size: 9px; margin-top: 6px;">إجمالي عدد الموافقات في المطالبة: ${approvals.length}</div>
                <div style="display: flex; justify-content: space-between; margin-top: 18px;"><div class="signature-line">التوقيع: ${esc(supervisorName)}</div><div class="signature-line">ختم المؤسسة</div></div>
            </div>`;
        });
        
        printContent += `</body></html>`;
        return printContent;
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