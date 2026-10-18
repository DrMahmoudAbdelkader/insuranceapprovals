/* ══ HEALTH-INSURANCE WORKFLOW (hi-*) ══ page: «صرف جديد» · formerly purchases-enhanced.js ══ */
/**
 * Purchases Enhanced Module — Multi-item dispensing
 *
 * FIXES in this version
 *  1. DEAD DROPDOWN: the item dropdown read window.allServiceItemsForSearch /
 *     window.serviceTypes, but index.html declares those with top-level `let`,
 *     which never creates window properties -> always undefined -> "no items
 *     match" for every search. The module now reads window.* (bridged by the
 *     index.html patch) and, if that is empty, loads the catalog itself via
 *     AppCache, so it works with or without the bridge.
 *  2. SPLIT STATE: cart + selected patient lived in two different places (the
 *     `let` in index.html and window.* here). Single source now: window.cartItems.
 *  3. DOUBLE SUBMIT: the save button could be clicked twice -> duplicate dispense
 *     rows. Guarded with a lock + button disabled.
 *  4. FALSE "SAVE FAILED": loadDashboard() was awaited inside the same try block
 *     as the insert, so a dashboard error showed "خطأ في حفظ البيانات" AFTER the
 *     data was saved -> users re-entered it -> duplicates. Separated.
 *  5. Approval validity is re-checked at submit (it may have expired since the
 *     patient was selected) and expired approvals are no longer offered.
 *  6. Same item at a different price is a separate cart line (before, the second
 *     price was silently discarded and the first one kept).
 *  7. Price is pre-filled from the catalog (public_price) when available.
 *  8. Escaping: patient / item names went into innerHTML and inline onclick
 *     strings (a name containing ' or " broke the handler; stored XSS). Uses
 *     data-attributes + one delegated click handler.
 *  9. Search is debounced and out-of-order responses are ignored.
 */

(function () {
    'use strict';

    if (!window.RCM) { console.error('purchases-enhanced: shared-utils.js (window.RCM) is required'); return; }
    const U = window.RCM;
    const SUPABASE_URL = 'https://rwvxhoubyztyeeyhamrn.supabase.co';
    const $ = id => document.getElementById(id);
    const MAX_DROPDOWN = 60;

    let _submitting = false;
    const _patientSeq = U.sequence();

    // ── shared state accessors ───────────────────────────────────────────────
    function cart() {
        if (!Array.isArray(window.cartItems)) window.cartItems = [];
        return window.cartItems;
    }

    async function ensureCatalog() {
        // purchases.service_item_id references service_items_backup (not service_items).
        // Always fetch this FK-backed catalog so displayed IDs are insertable IDs,
        // and read the patient selling price from public_price (editable in the cart).
        if (!window.__purchaseCatalogPromise) {
            window.__purchaseCatalogPromise = (async () => {
                const params = new URLSearchParams({
                    select: 'id,type_id,item_name,public_price,is_active',
                    is_active: 'eq.true',
                    order: 'item_name.asc',
                    limit: '10000'
                });
                const response = await axios.get(
                    `${SUPABASE_URL}/rest/v1/service_items_backup?${params.toString()}`,
                    { headers: window.getHeaders() }
                );
                const rows = Array.isArray(response.data) ? response.data : [];
                window.allServiceItemsForSearch = rows;
                window.allServiceItems = rows;
                return rows;
            })().catch(error => {
                window.__purchaseCatalogPromise = null;
                throw error;
            });
        }
        try {
            await window.__purchaseCatalogPromise;
        } catch (e) {
            console.warn('Failed to load FK-backed purchase catalog:', e);
            throw e;
        }
        if (!(Array.isArray(window.serviceTypes) && window.serviceTypes.length) && window.AppCache) {
            try {
                const r = await window.AppCache.getServiceTypes(false);
                if (!r.error && r.data) window.serviceTypes = r.data;
            } catch (e) { console.warn('Failed to load service types:', e); }
        }
    }

    // ── Patient search ───────────────────────────────────────────────────────
    async function _searchPatientsNow() {
        const input = $('purchasePatientSearch');
        const resultsDiv = $('purchasePatientResults');
        if (!input || !resultsDiv) return;
        const term = input.value.trim();
        if (term.length < 2) { resultsDiv.classList.add('hidden'); return; }

        const tok = _patientSeq.next();
        try {
            const safe = encodeURIComponent(U.searchTerm(term));
            const patients = typeof window.searchPatients === 'function'
                ? await window.searchPatients(term, 50)
                : (await axios.get(
                    `${SUPABASE_URL}/rest/v1/patients?select=id,name,national_id,patient_file_number` +
                    `&or=(name.ilike.*${safe}*,national_id.ilike.*${safe}*,patient_file_number.ilike.*${safe}*)` +
                    `&order=name.asc&limit=50`, { headers: window.getHeaders() })).data || [];
            if (!_patientSeq.isCurrent(tok)) return;       // a newer keystroke already replaced this search

            if (patients.length) {
                resultsDiv.innerHTML = patients.map(p => `
                    <div class="p-3 border-b cursor-pointer hover:bg-gray-100 pe-patient-row"
                         data-id="${U.escapeHtml(p.id)}" data-name="${U.escapeHtml(p.name)}" data-nid="${U.escapeHtml(p.national_id || '')}">
                        <div class="font-semibold">${U.escapeHtml(p.name)}</div>
                        <div class="text-sm text-gray-600">
                            الرقم القومي: ${U.escapeHtml(p.national_id || '-')}
                            ${p.patient_file_number ? '| رقم الملف: ' + U.escapeHtml(p.patient_file_number) : ''}
                        </div>
                    </div>`).join('');
            } else {
                resultsDiv.innerHTML = '<div class="p-3 text-center text-gray-500">لا توجد نتائج</div>';
            }
            resultsDiv.classList.remove('hidden');
        } catch (e) {
            console.error('Search error:', e);
            resultsDiv.innerHTML = '<div class="p-3 text-center text-red-500">خطأ في البحث</div>';
            resultsDiv.classList.remove('hidden');
        }
    }
    const searchPatientsForPurchase = U.debounce(_searchPatientsNow, 300);

    async function selectPatientForPurchase(id, name, nationalId) {
        $('purchasePatientSearch').value = `${name}${nationalId ? ` (${nationalId})` : ''}`;
        window.selectedPatientForPurchase = id;
        $('purchasePatientResults').classList.add('hidden');
        $('purchaseForm').classList.remove('hidden');
        window.cartItems = [];
        renderCartTable();
        if ($('purchaseDate') && !$('purchaseDate').value) $('purchaseDate').value = U.localISODate();   // convenience: default to today
        ensureCatalog();                                    // warm the item list while the user picks an approval

        // insurance number + usufruct law of this patient (health-insurance patients only) with a deliberate edit button
        let bar = $('hiInsuranceBar');
        if (!bar) { bar = document.createElement('div'); bar.id = 'hiInsuranceBar'; const sa = $('purchaseApproval'); sa.parentNode.insertBefore(bar, sa); }
        if (window.HIPatientInsurance) window.HIPatientInsurance.mountBar(bar, id); else bar.innerHTML = '';

        const selectApproval = $('purchaseApproval');
        selectApproval.innerHTML = '<option value="">جاري التحميل...</option>';
        try {
            const today = U.localISODate();
            // only approvals that are still valid today (status can lag until updateExpiredApprovals runs)
            const res = await axios.get(
                `${SUPABASE_URL}/rest/v1/approvals?select=id,approval_number,description,expiry_date` +
                `&patient_id=eq.${U.intId(id)}&status=eq.active` +
                `&or=(expiry_date.is.null,expiry_date.gte.${today})&order=issue_date.desc,id.desc`,
                { headers: window.getHeaders() }
            );
            const rows = res.data || [];
            if (rows.length) {
                selectApproval.innerHTML = '<option value="">اختر الموافقة</option>' + rows.map(a =>
                    `<option value="${U.escapeHtml(a.id)}" data-desc="${U.escapeHtml(a.description || '')}">` +
                    `${U.escapeHtml(a.approval_number)} - ${U.escapeHtml(a.description || 'بدون وصف')}` +
                    `${a.expiry_date ? ' (ينتهي ' + U.escapeHtml(a.expiry_date) + ')' : ''}</option>`).join('');
                if (rows.length === 1) { selectApproval.value = String(rows[0].id); onApprovalChange(); }   // convenience
            } else {
                selectApproval.innerHTML = '<option value="">لا توجد موافقات سارية لهذا المريض</option>';
                U.toast('لا توجد موافقات سارية لهذا المريض', 'warning');
            }
        } catch (e) {
            console.error('Error loading approvals:', e);
            selectApproval.innerHTML = '<option value="">تعذر تحميل الموافقات</option>';
            U.toast('خطأ في تحميل الموافقات', 'error');
        }
    }

    function onApprovalChange() {
        const sel = $('purchaseApproval');
        const descDiv = $('approvalDescription');
        if (!sel || !descDiv) return;
        const opt = sel.options[sel.selectedIndex];
        descDiv.innerText = (sel.value && opt) ? 'الوصف: ' + (opt.dataset.desc || '') : '';
    }

    // ── Service item dropdown ────────────────────────────────────────────────
    async function showServiceItemsDropdown() {
        const searchInput = $('serviceItemSearchInput');
        const dropdown = $('serviceItemsDropdown');
        if (!searchInput || !dropdown) return;
        try {
            await ensureCatalog();
        } catch (e) {
            dropdown.innerHTML = '<div class="dropdown-item text-red-500">تعذر تحميل قائمة الأصناف</div>';
            dropdown.classList.remove('hidden');
            U.toast('تعذر تحميل قائمة الأصناف: ' + U.errMsg(e), 'error');
            return;
        }

        const term = searchInput.value.trim().toLowerCase();
        const typeId = $('purchaseType') ? $('purchaseType').value : '';
        let filtered = window.allServiceItemsForSearch || [];
        if (term)   filtered = filtered.filter(i => (i.item_name || '').toLowerCase().includes(term));
        if (typeId) filtered = filtered.filter(i => String(i.type_id) === String(typeId));

        const types = window.serviceTypes || [];
        if (filtered.length) {
            const shown = filtered.slice(0, MAX_DROPDOWN);
            dropdown.innerHTML = shown.map(item => `
                <div class="dropdown-item pe-item-row" data-id="${U.escapeHtml(item.id)}" data-name="${U.escapeHtml(item.item_name)}"
                     data-price="${item.public_price != null ? U.escapeHtml(item.public_price) : ''}">
                    <div class="font-semibold">${U.escapeHtml(item.item_name)}</div>
                    <div class="text-xs text-gray-500">${U.escapeHtml(types.find(t => t.id == item.type_id)?.type_name || '')}</div>
                </div>`).join('') +
                (filtered.length > shown.length
                    ? `<div class="dropdown-item text-gray-400 text-xs">يوجد ${filtered.length - shown.length} صنف آخر — أكمل الكتابة لتضييق النتائج</div>` : '');
        } else {
            dropdown.innerHTML = '<div class="dropdown-item text-gray-500">❌ لا توجد أصناف تطابق البحث</div>';
        }
        dropdown.classList.remove('hidden');
    }
    const filterServiceItemsDropdown = U.debounce(showServiceItemsDropdown, 150);

    function selectServiceItem(id, name, price) {
        $('serviceItemSearchInput').value = name;
        $('selectedServiceItemId').value = id;
        $('serviceItemsDropdown').classList.add('hidden');
        const priceInput = $('cartPrice');
        if (priceInput && !priceInput.value) {
            let p = price;
            if (p === undefined) { const it = (window.allServiceItemsForSearch || []).find(i => String(i.id) === String(id)); p = it && it.public_price; }
            if (p !== undefined && p !== null && p !== '' && U.num(p) > 0) priceInput.value = U.num(p); // default only; cartPrice stays editable
        }
        if ($('cartQuantity')) $('cartQuantity').focus();
    }

    // ── Cart ─────────────────────────────────────────────────────────────────
    function addItemToCart() {
        const itemId   = U.intId($('selectedServiceItemId').value);
        const itemName = $('serviceItemSearchInput').value.trim();
        const quantity = parseInt($('cartQuantity').value, 10);
        const price    = U.round2($('cartPrice').value);

        if (itemId === null || !itemName)    { U.toast('اختر صنفاً من القائمة أولاً', 'error'); return; }
        if (!(quantity > 0))                 { U.toast('الكمية يجب أن تكون أكبر من صفر', 'error'); return; }
        if (!(price > 0))                    { U.toast('السعر يجب أن يكون أكبر من صفر', 'error'); return; }

        const items = cart();
        // merge only when it is the same item AT THE SAME PRICE
        const existing = items.find(i => i.service_item_id === itemId && U.round2(i.unit_price) === price);
        if (existing) {
            existing.quantity += quantity;
            existing.total = U.round2(existing.quantity * existing.unit_price);
        } else {
            items.push({ service_item_id: itemId, item_name: itemName, quantity, unit_price: price, total: U.round2(quantity * price) });
        }
        renderCartTable();

        $('cartQuantity').value = '1';
        $('cartPrice').value = '';
        $('serviceItemSearchInput').value = '';
        $('selectedServiceItemId').value = '';
        U.toast('تم إضافة الصنف', 'success');
    }

    function renderCartTable() {
        const tbody = $('cartItemsBody');
        if (!tbody) return;
        const items = cart();
        if (!items.length) {
            tbody.innerHTML = '<tr><td colspan="5" class="p-3 text-center text-gray-400">لا توجد أصناف في السلة</td></tr>';
            $('cartTotal').innerText = '0.00';
            return;
        }
        let total = 0;
        tbody.innerHTML = items.map((item, idx) => {
            total += item.total;
            return `<tr class="border-b">
                <td class="p-2">${U.escapeHtml(item.item_name)}</td>
                <td class="p-2 text-center">${U.escapeHtml(item.quantity)}</td>
                <td class="p-2 text-center">${U.money(item.unit_price, 2)}</td>
                <td class="p-2 text-center">${U.money(item.total, 2)}</td>
                <td class="p-2 text-center"><button onclick="removeCartItem(${idx})" class="text-red-500 hover:text-red-700"><i class="ri-delete-bin-line"></i></button></td>
            </tr>`;
        }).join('');
        $('cartTotal').innerText = U.money(total, 2);
    }

    function removeCartItem(idx) {
        cart().splice(idx, 1);
        renderCartTable();
    }

    // ── Submit ───────────────────────────────────────────────────────────────
    async function submitMultiPurchase() {
        if (_submitting) return;
        const approvalId  = U.intId($('purchaseApproval').value);
        const serviceDate = $('purchaseDate').value;
        const items       = cart();

        if (approvalId === null)        { U.toast('اختر الموافقة', 'error'); return; }
        if (!/^\d{4}-\d{2}-\d{2}$/.test(serviceDate)) { U.toast('أدخل تاريخ الخدمة', 'error'); return; }
        if (!items.length)              { U.toast('أضف أصنافاً', 'error'); return; }
        if (serviceDate > U.localISODate() && !confirm('تاريخ الخدمة في المستقبل. هل تريد المتابعة؟')) return;

        const btn = document.querySelector('[onclick*="submitMultiPurchase"]');
        _submitting = true;
        if (btn) { btn.disabled = true; btn.classList.add('opacity-50'); }

        let saved = false;
        try {
            // the approval may have expired / been cancelled since it was selected
            const chk = await axios.get(`${SUPABASE_URL}/rest/v1/approvals?select=status,expiry_date&id=eq.${approvalId}`, { headers: window.getHeaders() });
            const ap = chk.data && chk.data[0];
            if (!ap || ap.status !== 'active' || (ap.expiry_date && ap.expiry_date < serviceDate)) {
                U.toast('هذه الموافقة لم تعد سارية في تاريخ الخدمة المحدد', 'error');
                return;
            }

            // first dispensing for a health-insurance patient who still has no الرقم التأميني / قانون الانتفاع: mandatory dialog.
            // Fails CLOSED: without the helper module nothing is saved.
            const HI = window.HIPatientInsurance;
            if (!HI) { U.toast('وحدة بيانات التأمين غير محمّلة — أعد تحميل الصفحة', 'error'); return; }
            if (!(await HI.ensureForPatient(window.selectedPatientForPurchase))) { U.toast('لم يتم حفظ الصرف: الرقم التأميني وقانون الانتفاع إلزاميان للمريض', 'error'); return; }
            const hb = $('hiInsuranceBar'); if (hb) HI.mountBar(hb, window.selectedPatientForPurchase);

            const uid = window.currentUser?.user?.id || null;
            const purchases = items.map(item => ({
                approval_id:     approvalId,
                service_item_id: item.service_item_id,
                quantity:        item.quantity,
                unit_price:      item.unit_price,
                service_date:    serviceDate,
                created_by:      uid
            }));

            // one request = one transaction: all lines are saved or none are
            await axios.post(`${SUPABASE_URL}/rest/v1/purchases`, purchases,
                { headers: { ...window.getHeaders(), Prefer: 'return=minimal' } });
            saved = true;

            U.toast(`تم تسجيل ${items.length} صنف بنجاح`, 'success');
            window.cartItems = [];
            renderCartTable();
            $('purchaseForm').classList.add('hidden');
            $('purchasePatientSearch').value = '';
            $('purchaseDate').value = '';
            $('purchaseApproval').innerHTML = '<option value="">اختر الموافقة</option>';
            if ($('approvalDescription')) $('approvalDescription').innerText = '';
            if ($('hiInsuranceBar')) $('hiInsuranceBar').innerHTML = '';
            window.selectedPatientForPurchase = null;
        } catch (e) {
            console.error('Submit error:', e);
            U.toast('خطأ في حفظ البيانات: ' + U.errMsg(e), 'error');
        } finally {
            _submitting = false;
            if (btn) { btn.disabled = false; btn.classList.remove('opacity-50'); }
        }

        // dashboard refresh is best-effort and must never look like a save failure
        if (saved && typeof window.loadDashboard === 'function') {
            try { await window.loadDashboard(); } catch (e) { console.warn('dashboard refresh failed (data was saved):', e); }
        }
    }

    // ── one delegated click handler for the two dropdowns ────────────────────
    function _wireDelegation() {
        if (window.__peDelegated) return;
        window.__peDelegated = true;
        document.addEventListener('click', ev => {
            const p = ev.target.closest && ev.target.closest('.pe-patient-row');
            if (p) { selectPatientForPurchase(p.dataset.id, p.dataset.name, p.dataset.nid); return; }
            const it = ev.target.closest && ev.target.closest('.pe-item-row');
            if (it) selectServiceItem(it.dataset.id, it.dataset.name, it.dataset.price === '' ? undefined : it.dataset.price);
        });
    }
    _wireDelegation();

    // Expose functions globally (names unchanged — index.html inline handlers keep working)
    window.searchPatientsForPurchase  = searchPatientsForPurchase;
    window.selectPatientForPurchase   = selectPatientForPurchase;
    window.onApprovalChange           = onApprovalChange;
    window.showServiceItemsDropdown   = showServiceItemsDropdown;
    window.filterServiceItemsDropdown = filterServiceItemsDropdown;
    window.selectServiceItem          = selectServiceItem;
    window.addItemToCart              = addItemToCart;
    window.renderCartTable            = renderCartTable;
    window.removeCartItem             = removeCartItem;
    window.submitMultiPurchase        = submitMultiPurchase;

    console.log('✅ Purchases Enhanced module loaded');
})();
