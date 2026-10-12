/**
 * Purchases Enhanced Module — Multi-item dispensing
 * FIX: Patient search now uses a single OR query (was 3 parallel calls).
 * Extracted from index.html inline script.
 */

(function () {
    'use strict';

    const SUPABASE_URL = 'https://rwvxhoubyztyeeyhamrn.supabase.co';

    // ── Patient search for purchases ─────────────────────────────────────────
    // FIX: replaced 3 parallel axios.get calls with one OR-filter query via
    // window.searchPatients (shared-utils.js). Cuts Supabase load by 66%.

    async function searchPatientsForPurchase() {
        const searchTerm = document.getElementById('purchasePatientSearch').value.trim();
        const resultsDiv = document.getElementById('purchasePatientResults');

        if (searchTerm.length < 2) {
            resultsDiv.classList.add('hidden');
            return;
        }

        try {
            // Use global searchPatients function if available (single optimized query)
            let patients = [];
            if (typeof window.searchPatients === 'function') {
                patients = await window.searchPatients(searchTerm, 50);
            } else {
                // Fallback: use optimized OR query directly
                const response = await axios.get(
                    `${SUPABASE_URL}/rest/v1/patients?select=id,name,national_id,patient_file_number&order=name.asc&or=(name.ilike.%25${encodeURIComponent(searchTerm)}%25,national_id.ilike.%25${encodeURIComponent(searchTerm)}%25,patient_file_number.ilike.%25${encodeURIComponent(searchTerm)}%25)&limit=50`,
                    { headers: window.getHeaders() }
                );
                patients = response.data || [];
            }

            if (patients.length > 0) {
                resultsDiv.innerHTML = patients.map(p => `
                    <div class="p-3 border-b cursor-pointer hover:bg-gray-100" onclick="selectPatientForPurchase(${p.id}, '${p.name.replace(/'/g, "\\'")}', '${p.national_id || ''}')">
                        <div class="font-semibold">${p.name}</div>
                        <div class="text-sm text-gray-600">
                            الرقم القومي: ${p.national_id || '-'}
                            ${p.patient_file_number ? '| رقم الملف: ' + p.patient_file_number : ''}
                        </div>
                    </div>`).join('');
                resultsDiv.classList.remove('hidden');
            } else {
                resultsDiv.innerHTML = '<div class="p-3 text-center text-gray-500">لا توجد نتائج</div>';
                resultsDiv.classList.remove('hidden');
            }
        } catch (e) {
            console.error('Search error:', e);
            resultsDiv.innerHTML = '<div class="p-3 text-center text-red-500">خطأ في البحث</div>';
            resultsDiv.classList.remove('hidden');
        }
    }

    async function selectPatientForPurchase(id, name, nationalId) {
        document.getElementById('purchasePatientSearch').value = `${name} (${nationalId})`;
        // selectedPatientForPurchase is declared in the main script
        window.selectedPatientForPurchase = id;
        document.getElementById('purchasePatientResults').classList.add('hidden');
        document.getElementById('purchaseForm').classList.remove('hidden');
        // cartItems is declared in the main script
        window.cartItems = [];
        renderCartTable();

        try {
            const approvalsRes = await axios.get(
                `${SUPABASE_URL}/rest/v1/approvals?select=id,approval_number,description&patient_id=eq.${id}&status=eq.active`,
                { headers: window.getHeaders() }
            );
            const selectApproval = document.getElementById('purchaseApproval');
            if (approvalsRes.data.length) {
                selectApproval.innerHTML = '<option value="">اختر الموافقة</option>' +
                    approvalsRes.data.map(a => 
                        `<option value="${a.id}">${a.approval_number} - ${a.description || 'بدون وصف'}</option>`
                    ).join('');
            } else {
                selectApproval.innerHTML = '<option value="">لا توجد موافقات سارية لهذا المريض</option>';
                window.showToast('لا توجد موافقات سارية لهذا المريض', 'warning');
            }
        } catch (e) {
            console.error('Error loading approvals:', e);
            window.showToast('خطأ في تحميل الموافقات', 'error');
        }
    }

    // ── Approval change handler ───────────────────────────────────────────────

    function onApprovalChange() {
        const sel = document.getElementById('purchaseApproval');
        const descDiv = document.getElementById('approvalDescription');
        if (sel.value && sel.selectedIndex > 0) {
            const selectedText = sel.options[sel.selectedIndex]?.text;
            if (selectedText) descDiv.innerText = 'الوصف: ' + (selectedText.split(' - ')[1] || '');
        } else {
            descDiv.innerText = '';
        }
    }

    // ── Service item dropdown ─────────────────────────────────────────────────

    function showServiceItemsDropdown() {
        const searchInput = document.getElementById('serviceItemSearchInput');
        const searchTerm  = searchInput.value.trim();
        const dropdown    = document.getElementById('serviceItemsDropdown');

        // allServiceItemsForSearch and serviceTypes are declared in the main script
        let filtered = window.allServiceItemsForSearch || [];
        if (searchTerm) {
            filtered = filtered.filter(item =>
                item.item_name.toLowerCase().includes(searchTerm.toLowerCase())
            );
        }

        const typeId = document.getElementById('purchaseType').value;
        if (typeId) {
            filtered = filtered.filter(item => String(item.type_id) === String(typeId));
        }

        const serviceTypes = window.serviceTypes || [];

        if (filtered.length > 0) {
            dropdown.innerHTML = filtered.map(item => `
                <div class="dropdown-item" onclick="selectServiceItem('${item.id}', '${item.item_name.replace(/'/g, "\\'")}')">
                    <div class="font-semibold">${item.item_name}</div>
                    <div class="text-xs text-gray-500">${serviceTypes.find(t => t.id == item.type_id)?.type_name || ''}</div>
                </div>`).join('');
            dropdown.classList.remove('hidden');
        } else {
            dropdown.innerHTML = '<div class="dropdown-item text-gray-500">❌ لا توجد أصناف تطابق البحث</div>';
            dropdown.classList.remove('hidden');
        }
    }

    function filterServiceItemsDropdown() {
        showServiceItemsDropdown();
    }

    function selectServiceItem(id, name) {
        document.getElementById('serviceItemSearchInput').value  = name;
        document.getElementById('selectedServiceItemId').value   = id;
        document.getElementById('serviceItemsDropdown').classList.add('hidden');
    }

    // ── Cart management ───────────────────────────────────────────────────────

    function addItemToCart() {
        const itemId   = document.getElementById('selectedServiceItemId').value;
        const itemName = document.getElementById('serviceItemSearchInput').value;
        const quantity = parseInt(document.getElementById('cartQuantity').value) || 1;
        const price    = parseFloat(document.getElementById('cartPrice').value) || 0;

        if (!itemId || !itemName) { window.showToast('اختر صنفاً أولاً', 'error'); return; }
        if (quantity <= 0)        { window.showToast('الكمية يجب أن تكون أكبر من صفر', 'error'); return; }
        if (price <= 0)           { window.showToast('السعر يجب أن يكون أكبر من صفر', 'error'); return; }

        const cartItems = window.cartItems || [];
        const existingItem = cartItems.find(item => item.service_item_id === parseInt(itemId));
        if (existingItem) {
            existingItem.quantity += quantity;
            existingItem.total = existingItem.quantity * existingItem.unit_price;
        } else {
            cartItems.push({
                service_item_id: parseInt(itemId),
                item_name: itemName,
                quantity,
                unit_price: price,
                total: quantity * price
            });
        }
        window.cartItems = cartItems;
        renderCartTable();

        document.getElementById('cartQuantity').value           = '1';
        document.getElementById('cartPrice').value              = '';
        document.getElementById('serviceItemSearchInput').value = '';
        document.getElementById('selectedServiceItemId').value  = '';
        window.showToast('تم إضافة الصنف', 'success');
    }

    function renderCartTable() {
        const tbody = document.getElementById('cartItemsBody');
        const cartItems = window.cartItems || [];
        let total = 0;
        
        if (cartItems.length === 0) {
            tbody.innerHTML = '<tr><td colspan="5" class="p-3 text-center text-gray-400">لا توجد أصناف في السلة</td></tr>';
            document.getElementById('cartTotal').innerText = '0.00';
            return;
        }
        
        tbody.innerHTML = cartItems.map((item, idx) => {
            total += item.total;
            return `<tr class="border-b">
                <td class="p-2">${item.item_name}</td>
                <td class="p-2 text-center">${item.quantity}</td>
                <td class="p-2 text-center">${item.unit_price.toFixed(2)}</td>
                <td class="p-2 text-center">${item.total.toFixed(2)}</td>
                <td class="p-2 text-center"><button onclick="removeCartItem(${idx})" class="text-red-500 hover:text-red-700"><i class="ri-delete-bin-line"></i></button></td>
            </tr>`;
        }).join('');
        document.getElementById('cartTotal').innerText = total.toFixed(2);
    }

    function removeCartItem(idx) {
        const cartItems = window.cartItems || [];
        cartItems.splice(idx, 1);
        window.cartItems = cartItems;
        renderCartTable();
    }

    async function submitMultiPurchase() {
        const approvalId  = document.getElementById('purchaseApproval').value;
        const serviceDate = document.getElementById('purchaseDate').value;
        const cartItems   = window.cartItems || [];

        if (!approvalId)           { window.showToast('اختر الموافقة', 'error'); return; }
        if (!serviceDate)          { window.showToast('أدخل تاريخ الخدمة', 'error'); return; }
        if (cartItems.length === 0){ window.showToast('أضف أصنافاً', 'error'); return; }

        try {
            // Batch insert all purchases in one call
            const purchases = cartItems.map(item => ({
                approval_id:     parseInt(approvalId),
                service_item_id: item.service_item_id,
                quantity:        item.quantity,
                unit_price:      item.unit_price,
                service_date:    serviceDate,
                created_by:      window.currentUser?.user?.id || null
            }));

            await axios.post(
                `${SUPABASE_URL}/rest/v1/purchases`,
                purchases,
                { headers: { ...window.getHeaders(), 'Prefer': 'return=minimal' } }
            );

            window.showToast(`تم تسجيل ${cartItems.length} صنف بنجاح`, 'success');
            window.cartItems = [];
            renderCartTable();
            document.getElementById('purchaseForm').classList.add('hidden');
            document.getElementById('purchasePatientSearch').value = '';
            document.getElementById('purchaseDate').value = '';
            document.getElementById('purchaseApproval').innerHTML = '<option value="">اختر الموافقة</option>';
            if (typeof window.loadDashboard === 'function') await window.loadDashboard();
        } catch (e) {
            console.error('Submit error:', e);
            window.showToast('خطأ في حفظ البيانات: ' + (e.response?.data?.message || e.message), 'error');
        }
    }

    // Expose functions globally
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

    console.log('✅ Purchases Enhanced module loaded (performance optimized)');
})();