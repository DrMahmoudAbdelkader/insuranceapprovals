/* ══ HEALTH-INSURANCE WORKFLOW (hi-*) ══ page: «المطالبات المالية» · v4 (expired-by-default + sorting + redesigned selection screen) ══ */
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
    function purchaseTypeName(p) {
        if (p.custom_type_id) return p.custom_type?.type_name || 'أخرى';
        return p.service_items_backup?.service_types?.type_name || 'أخرى';
    }
    function purchaseTypeId(p) { return p.custom_type_id || p.service_items_backup?.type_id || 'unknown'; }
    function purchaseItemName(p) {
        return p.custom_item_name || p.service_items_backup?.item_name || 'غير معروف';
    }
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
                        </select></div>
                    <div class="flex items-end"><button onclick="searchApprovalsForClaim()" class="bg-indigo-600 text-white px-6 py-2.5 rounded-xl w-full hover:bg-indigo-700 font-bold"><i class="ri-search-line"></i> بحث</button></div>
                </div>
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
            const ed = ev.target.closest && ev.target.closest('[data-hi-edit-patient]');
            if (ed && window.HIPatientInsurance) window.HIPatientInsurance.editForPatient(ed.dataset.hiEditPatient, { onSaved: () => searchApprovalsForClaim() });
        });
        $('claimHiddenNote')?.addEventListener('click', ev => { if (ev.target.closest('[data-show-active]')) { V.includeActive = true; $('claimIncludeActive').checked = true; renderClaimsView(); } });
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
            const allPurchases = await window.fetchAllPages(
                `${SUPABASE_URL}/rest/v1/purchases` +
                `?select=id,quantity,unit_price,service_date,approval_id,is_refunded,` +
                `custom_item_name,custom_type_id,custom_type:service_types!custom_type_id(type_name),stay_from,stay_to,` +
                `service_items_backup(item_name,type_id,service_types(type_name)),approvals!inner(id)` +
                // v5: purchases are picked by the APPROVAL's dates, never by the dispensing date:
                // every unclaimed purchase of an approval that is expired at the as-of date is taken, whenever it was dispensed
                (V.includeActive ? `&approvals.issue_date=lte.${encodeURIComponent(dateTo)}` : `&approvals.expiry_date=lt.${encodeURIComponent(V.asOf)}`) +
                (dateFrom ? `&approvals.expiry_date=gte.${encodeURIComponent(dateFrom)}` : '') +
                `&is_refunded=neq.true&claim_id=is.null&order=approval_id.asc,id.asc`,
                headers
            );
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
            (await U.fetchIn('approvals', 'id', uniqueApprovalIds, 'id,approval_number,issue_date,expiry_date,patient_id,status')).forEach(a => { approvalMap[a.id] = a; });
            const patientIds = [...new Set(Object.values(approvalMap).map(a => a.patient_id).filter(Boolean))];
            const patientMap = {};
            (await U.fetchIn('patients', 'id', patientIds, 'id,name,national_id,insurance_number,usufruct_law')).forEach(p => { patientMap[p.id] = p; });

            const results = [];
            for (const approvalId of uniqueApprovalIds) {
                const approval = approvalMap[approvalId];
                const patient = approval ? patientMap[approval.patient_id] : null;
                const purchases = purchasesByApproval[approvalId];
                let totalValue = 0;
                const purchasesByType = {};
                for (const p of purchases) {
                    const typeName = purchaseTypeName(p);
                    const typeId = purchaseTypeId(p);          // same service category id as catalogue items → one group per category
                    const itemTotal = U.round2(U.num(p.quantity) * U.num(p.unit_price));
                    totalValue = U.round2(totalValue + itemTotal);
                    if (!purchasesByType[typeId]) purchasesByType[typeId] = { type_name: typeName, items: [], subtotal: 0, isDiscounted: isDiscountedService(typeName) };
                    purchasesByType[typeId].items.push({
                        item_name: purchaseItemName(p), quantity: p.quantity, unit_price: p.unit_price, total: itemTotal, service_date: p.service_date || '-',
                        stay_from: p.stay_from || '', stay_to: p.stay_to || ''          // stay line: quantity = days, unit_price = ONE day
                    });
                    purchasesByType[typeId].subtotal = U.round2(purchasesByType[typeId].subtotal + itemTotal);
                }
                const totals = applyDiscounts(purchasesByType);
                results.push({
                    id: parseInt(approvalId, 10),
                    approval_number: approval?.approval_number || `#${approvalId}`,
                    issue_date: approval?.issue_date || '-', issue_raw: approval?.issue_date || '',
                    expiry_date: approval?.expiry_date || '-', expiry_raw: approval?.expiry_date || '',
                    patient_id: approval?.patient_id ?? null,
                    patient_name: patient?.name || 'غير معروف',
                    patient_national_id: patient?.national_id || '-',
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
                    <th class="p-3 border text-right">الحالة</th>${th('insurance_number', 'الرقم التأميني')}${th('usufruct_law', 'قانون الانتفاع')}${th('purchases_count', 'عدد المشتريات')}${th('total_value', 'الإجمالي')}${th('net_total', 'بعد الخصم')}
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
                        <td class="p-3 border text-center">${a.purchases_count}</td>
                        <td class="p-3 border text-center">${fmt(a.total_value)}</td>
                        <td class="p-3 border text-center font-semibold">${fmt(a.net_total)}</td>
                    </tr>`;
                }).join('') : '<tr><td colspan="11" class="p-6 text-center text-gray-400">لا توجد نتائج مطابقة للتصفية</td></tr>'}</tbody>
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
    window.HIClaims = { rules: { DISCOUNT_PERCENT, BRANCH_NAME, COVER_MAX_ROWS, isDiscountedService, applyDiscounts }, sortApprovals, applyAsOf, defaultAsOf, SORTS, _state: V };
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
                service_date: p.service_date || '-', stay_from: p.stay_from || '', stay_to: p.stay_to || '' });
            purchasesByType[typeId].subtotal = U.round2(purchasesByType[typeId].subtotal + itemTotal);
        }
        return { totalValue, purchasesByType };
    }

    async function generateClaim() {
        if (_generating) return;
        if (selectedApprovalIds.size === 0) {
            window.showToast('الرجاء اختيار موافقة واحدة على الأقل', 'error');
            return;
        }
        
        applyAsOf();
        const selectedApprovals = orderedSelected();           // same order as on screen
        if (!selectedApprovals.length) { window.showToast('لا توجد موافقات مؤهلة ضمن التحديد', 'error'); return; }
        const activeCount = selectedApprovals.filter(a => !a.isExpired).length;
        if (activeCount && !confirm(`المطالبة تتضمن ${activeCount} موافقة سارية (لم تنتهِ في تاريخ الاحتساب ${V.asOf}). هل تريد المتابعة؟`)) return;
        const dateFrom = document.getElementById('claimDateFrom').value;
        const dateTo = document.getElementById('claimDateTo').value;
        const claimType = document.getElementById('claimType').value;
        
        // open the print window NOW (inside the click) — after an await the popup blocker refuses it
        const printWindow = U.openPrintWindow('المطالبة المالية');
        if (!printWindow) window.showToast('الرجاء السماح بالنوافذ المنبثقة للطباعة', 'error');
        
        _generating = true;
        window.showToast('جاري إنشاء المطالبة...', 'info');
        let claimId = null;
        const headers = window.getHeaders ? window.getHeaders() : {};
        
        try {
            // the cover needs both patient values: stop BEFORE anything is created or stamped
            const incomplete = selectedApprovals.filter(a => !a.insurance_number || !a.usufruct_law);
            if (incomplete.length) {
                const names = [...new Set(incomplete.map(a => a.patient_name))].slice(0, 8).join('، ');
                throw new Error(`بيانات ناقصة (الرقم التأميني / قانون الانتفاع) للمرضى: ${names}${incomplete.length > 8 ? ' ...' : ''} — أكملها أو ألغِ تحديد هذه الموافقات`);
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
            const claimNumber = r.claim_number;
            const totalValue = U.round2(r.gross);
            currentClaimId = r.claim_id;
            // From here on the claim EXISTS. The code below only prepares the printout from what the database really claimed.
            let html = null;
            try {
                const purchases = await window.fetchAllPages(
                    `${SUPABASE_URL}/rest/v1/purchases?select=id,quantity,unit_price,service_date,approval_id,custom_item_name,custom_type_id,custom_type:service_types!custom_type_id(type_name),stay_from,stay_to,` +
                    `service_items_backup(item_name,type_id,service_types(type_name))&claim_id=eq.${encodeURIComponent(r.claim_id)}&order=approval_id.asc,id.asc`, headers);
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
                html = buildClaimHtml(selectedApprovals, claimNumber, dateFrom, dateTo, totalValue, claimType);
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
                html += `<tr><td style="border: 1px solid #ddd; padding: 4px;">${esc(item.item_name)}${stay ? `<div style="font-size: 7px; color: #444;">فترة الإقامة: من ${esc(item.stay_from)} إلى ${esc(item.stay_to)}</div>` : ''}</td>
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
    
    function buildClaimHtml(approvals, claimNumber, dateFrom, dateTo, totalValue, claimType) {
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
        </style></head><body>`;
        
        if (claimType === 'detailed' || claimType === 'both') {
            for (const approval of approvals) {
                printContent += generateDetailedInvoice(approval, logoUrl, supervisorName, now, claimNumber);
            }
        }
        
        if (claimType === 'final' || claimType === 'both') {
            for (const approval of approvals) {
                printContent += generateFinalInvoice(approval, logoUrl, supervisorName, now, claimNumber);
            }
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
                    <span><strong>الفترة:</strong> من ${esc(dateFrom)} إلى ${esc(dateTo)}</span>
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
