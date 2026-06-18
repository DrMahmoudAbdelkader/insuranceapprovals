/**
 * Physician Prescription Module
 * EMR-style prescription form for physicians
 * Saves to prescription_orders + prescription_order_items tables
 */

(function() {
    console.log('💊 Physician Prescription Module loading...');

    window.physicianPrescriptionReady = false;

    let selectedPatient = null;
    let prescriptionRows = [];
    let rowCounter = 0;
    let serviceItemsCache = {};   // categoryId -> [{id, item_name, public_price, cost_percentage}]
    let categoriesCache = [];
    let rowItemsMap = {};          // rid -> items[] loaded for that row's category

    // ─────────────────────────────────────────────
    // BUILD UI
    // ─────────────────────────────────────────────
    function createPrescriptionSection() {
        const mainContainer = document.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen')
            || document.querySelector('.flex-1.overflow-auto')
            || document.querySelector('main')
            || document.querySelector('#mainContent')
            || document.querySelector('.main-content')
            || (document.querySelectorAll('.section')[0]?.parentElement);
        if (!mainContainer) { console.error('Prescription: main container not found'); return false; }
        if (document.getElementById('prescriptionSection')) return true;

        console.log('Creating Physician Prescription section...');

        const section = document.createElement('div');
        section.id = 'prescriptionSection';
        section.className = 'section hidden';
        section.innerHTML = `
        <div class="bg-white rounded-xl shadow p-6 mb-6">
            <h2 class="text-2xl font-bold mb-2">وصفة طبية - Physician Prescription</h2>
            <p class="text-gray-500 text-sm mb-6">أدخل بيانات المريض والأصناف المطلوبة ثم اضغط حفظ وطباعة</p>

            <!-- ── Patient Search ── -->
            <div class="bg-gray-50 rounded-xl p-4 mb-6 border">
                <h3 class="font-semibold mb-3 text-indigo-700"><i class="ri-user-search-line"></i> بحث عن المريض</h3>
                <div class="flex gap-3">
                    <input type="text" id="rxPatientSearch"
                        placeholder="ابحث بالاسم أو الرقم القومي أو رقم الملف..."
                        class="flex-1 p-3 border rounded-xl"
                        oninput="rxSearchPatient()">
                    <button onclick="rxSearchPatient()" class="bg-indigo-600 text-white px-5 py-2 rounded-xl hover:bg-indigo-700">
                        <i class="ri-search-line"></i> بحث
                    </button>
                </div>
                <div id="rxPatientResults" class="mt-3"></div>
                <div id="rxSelectedPatient" class="hidden mt-3 p-3 bg-indigo-50 border border-indigo-200 rounded-xl text-sm"></div>
            </div>

            <!-- ── Order Date ── -->
            <div class="grid md:grid-cols-2 gap-4 mb-6">
                <div>
                    <label class="block text-sm font-medium mb-1">تاريخ الوصفة</label>
                    <input type="date" id="rxOrderDate" class="w-full p-3 border rounded-xl">
                </div>
                <div>
                    <label class="block text-sm font-medium mb-1">ملاحظات الطبيب (اختياري)</label>
                    <input type="text" id="rxNotes" placeholder="أي ملاحظات..." class="w-full p-3 border rounded-xl">
                </div>
            </div>

            <!-- ── Items Table ── -->
            <div class="mb-4">
                <h3 class="font-semibold mb-3 text-indigo-700"><i class="ri-list-check-2"></i> الأصناف المطلوبة</h3>
                <div class="overflow-x-auto">
                    <table class="w-full text-sm border" id="rxItemsTable">
                        <thead class="bg-gray-100">
                            <tr>
                                <th class="p-3 border">#</th>
                                <th class="p-3 border">الفئة / Category</th>
                                <th class="p-3 border">الصنف / Item</th>
                                <th class="p-3 border w-24">الكمية</th>
                                <th class="p-3 border w-32">السعر العلني (ج.م)</th>
                                <th class="p-3 border w-28">النسبة %</th>
                                <th class="p-3 border w-32">الإجمالي (ج.م)</th>
                                <th class="p-3 border w-16">حذف</th>
                            </tr>
                        </thead>
                        <tbody id="rxItemsBody">
                        </tbody>
                        <tfoot>
                            <tr class="bg-indigo-50 font-bold">
                                <td colspan="6" class="p-3 border text-left">الإجمالي الكلي</td>
                                <td class="p-3 border text-center" id="rxGrandTotal">0.00 ج.م</td>
                                <td class="p-3 border"></td>
                            </tr>
                        </tfoot>
                    </table>
                </div>
                <button onclick="rxAddRow()" class="mt-3 bg-gray-700 text-white px-4 py-2 rounded-lg hover:bg-gray-800 text-sm">
                    <i class="ri-add-line"></i> إضافة صنف
                </button>
            </div>

            <!-- ── Actions ── -->
            <div id="rxActionsPanel" class="flex gap-3 mt-6">
                <button onclick="rxSubmitPrescription()" class="bg-emerald-600 text-white px-8 py-3 rounded-xl hover:bg-emerald-700 font-semibold">
                    <i class="ri-printer-line"></i> حفظ وطباعة الوصفة
                </button>
                <button onclick="rxReset()" class="bg-gray-400 text-white px-6 py-3 rounded-xl hover:bg-gray-500">
                    <i class="ri-refresh-line"></i> تفريغ النموذج
                </button>
            </div>
        </div>
        `;

        mainContainer.appendChild(section);
        return true;
    }

    // ─────────────────────────────────────────────
    // PATIENT SEARCH
    // ─────────────────────────────────────────────
    async function rxSearchPatient() {
        const query = document.getElementById('rxPatientSearch').value.trim();
        const resultsEl = document.getElementById('rxPatientResults');
        if (query.length < 2) { resultsEl.innerHTML = ''; return; }

        const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};

        try {
            const [byName, byNatId, byFile] = await Promise.all([
                axios.get(`${SUPABASE_URL}/rest/v1/patients?select=id,name,national_id,patient_file_number,financial_state&name=ilike.*${query}*&limit=10`, { headers }),
                axios.get(`${SUPABASE_URL}/rest/v1/patients?select=id,name,national_id,patient_file_number,financial_state&national_id=ilike.*${query}*&limit=10`, { headers }),
                axios.get(`${SUPABASE_URL}/rest/v1/patients?select=id,name,national_id,patient_file_number,financial_state&patient_file_number=ilike.*${query}*&limit=10`, { headers })
            ]);

            const seen = new Set();
            const patients = [...(byName.data||[]), ...(byNatId.data||[]), ...(byFile.data||[])].filter(p => {
                if (seen.has(p.id)) return false;
                seen.add(p.id);
                return true;
            });

            if (patients.length === 0) {
                resultsEl.innerHTML = '<div class="text-gray-400 text-sm py-2">لا توجد نتائج</div>';
                return;
            }

            resultsEl.innerHTML = patients.map(p => `
                <div class="flex justify-between items-center p-2 hover:bg-indigo-50 rounded-lg cursor-pointer border-b text-sm"
                     onclick="rxSelectPatient(${JSON.stringify(p).replace(/"/g,'&quot;')})">
                    <span class="font-medium">${p.name}</span>
                    <span class="text-gray-500 text-xs">رقم قومي: ${p.national_id || '-'} | ملف: ${p.patient_file_number || '-'}</span>
                </div>
            `).join('');
        } catch(e) {
            resultsEl.innerHTML = '<div class="text-red-400 text-sm">خطأ في البحث</div>';
        }
    }

    function rxSelectPatient(patient) {
        selectedPatient = patient;
        document.getElementById('rxPatientResults').innerHTML = '';
        document.getElementById('rxPatientSearch').value = patient.name;

        const el = document.getElementById('rxSelectedPatient');
        el.classList.remove('hidden');
        el.innerHTML = `
            <div class="flex flex-wrap gap-4">
                <span><strong>المريض:</strong> ${patient.name}</span>
                <span><strong>الرقم القومي:</strong> ${patient.national_id || '-'}</span>
                <span><strong>رقم الملف:</strong> ${patient.patient_file_number || '-'}</span>
                <span><strong>الحالة المالية:</strong> ${patient.financial_state || '-'}</span>
            </div>
        `;
    }

    // ─────────────────────────────────────────────
    // CATEGORIES & ITEMS
    // ─────────────────────────────────────────────
    async function rxLoadCategories() {
        if (categoriesCache.length > 0) return categoriesCache;
        const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        try {
            const res = await axios.get(`${SUPABASE_URL}/rest/v1/service_types?select=id,type_name&is_active=eq.true&order=display_order,type_name`, { headers });
            categoriesCache = res.data || [];
        } catch(e) {
            console.error('Error loading categories:', e);
            categoriesCache = [];
        }
        return categoriesCache;
    }

    async function rxLoadItems(categoryId) {
        if (serviceItemsCache[categoryId]) return serviceItemsCache[categoryId];
        const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        try {
            // Try full columns first; fall back gracefully if price columns don't exist yet
            try {
                const res = await axios.get(
                    `${SUPABASE_URL}/rest/v1/service_items?select=id,item_name,public_price,cost_percentage&type_id=eq.${categoryId}&order=item_name&limit=5000`,
                    { headers }
                );
                serviceItemsCache[categoryId] = res.data || [];
            } catch(e) {
                console.warn('Price columns not found, falling back to id+item_name only:', e.response?.status);
                const res = await axios.get(
                    `${SUPABASE_URL}/rest/v1/service_items?select=id,item_name&type_id=eq.${categoryId}&order=item_name&limit=5000`,
                    { headers }
                );
                serviceItemsCache[categoryId] = (res.data || []).map(i => ({
                    ...i, public_price: null, cost_percentage: null
                }));
            }
        } catch(e) {
            console.error('Error loading items:', e);
            serviceItemsCache[categoryId] = [];
        }
        return serviceItemsCache[categoryId];
    }

    // ─────────────────────────────────────────────
    // ROWS MANAGEMENT
    // ─────────────────────────────────────────────
    async function rxAddRow() {
        const categories = await rxLoadCategories();
        rowCounter++;
        const rid = rowCounter;

        const categoryOptions = categories.map(c =>
            `<option value="${c.id}">${c.type_name}</option>`
        ).join('');

        const tbody = document.getElementById('rxItemsBody');
        const tr = document.createElement('tr');
        tr.id = `rxRow_${rid}`;
        tr.className = 'border-b';
        tr.innerHTML = `
            <td class="p-3 border text-center text-gray-500 font-semibold">${rid}</td>
            <td class="p-2 border" style="min-width:160px;">
                <select class="w-full p-2 border rounded-lg text-sm" onchange="rxOnCategoryChange(this, ${rid})">
                    <option value="">-- اختر الفئة --</option>
                    ${categoryOptions}
                </select>
            </td>
            <td class="p-2 border" style="min-width:320px;position:relative;">
                <div class="flex items-center gap-1">
                    <input type="text" id="rxItemSearch_${rid}"
                        placeholder="اكتب اسم الصنف للبحث..."
                        class="w-full p-2 border rounded-lg text-sm"
                        oninput="rxFilterItems(${rid})"
                        onfocus="rxShowItemDropdown(${rid})"
                        onblur="rxHideDropdown(${rid})"
                        autocomplete="off"
                        disabled>
                    <span id="rxItemLoading_${rid}" class="hidden text-xs text-gray-400 whitespace-nowrap">⏳</span>
                </div>
                <input type="hidden" id="rxItemId_${rid}">
                <div id="rxItemDropdown_${rid}"
                     class="hidden bg-white border rounded-lg shadow-xl overflow-y-auto"
                     style="max-height:260px;z-index:9999;min-width:320px;">
                </div>
                <div id="rxItemSelected_${rid}" class="text-xs text-indigo-600 mt-1 hidden"></div>
            </td>
            <td class="p-2 border" style="min-width:80px;">
                <input type="number" id="rxQty_${rid}" value="1" min="1"
                    class="w-full p-2 border rounded-lg text-sm text-center"
                    oninput="rxCalcRow(${rid})">
            </td>
            <td class="p-2 border" style="min-width:110px;">
                <input type="number" id="rxPrice_${rid}" value="0" readonly
                    class="w-full p-2 border rounded-lg text-sm text-center bg-gray-50">
            </td>
            <td class="p-2 border text-center" style="min-width:70px;">
                <span id="rxCostPct_${rid}" class="text-xs text-gray-500 font-mono">-</span>
            </td>
            <td class="p-2 border text-center font-semibold" id="rxRowTotal_${rid}" style="min-width:90px;">0.00</td>
            <td class="p-2 border text-center">
                <button onclick="rxRemoveRow(${rid})" class="text-red-500 hover:text-red-700 text-lg">
                    <i class="ri-delete-bin-line"></i>
                </button>
            </td>
        `;
        tbody.appendChild(tr);
        prescriptionRows.push(rid);
    }

    async function rxOnCategoryChange(select, rid) {
        const categoryId = select.value;
        const searchInput = document.getElementById(`rxItemSearch_${rid}`);
        const itemIdInput = document.getElementById(`rxItemId_${rid}`);
        const dropdown = document.getElementById(`rxItemDropdown_${rid}`);
        const loadingSpan = document.getElementById(`rxItemLoading_${rid}`);
        const selectedLabel = document.getElementById(`rxItemSelected_${rid}`);

        // Reset row item fields
        if (searchInput) { searchInput.value = ''; searchInput.disabled = true; }
        if (itemIdInput) { itemIdInput.value = ''; delete itemIdInput.dataset.itemName; }
        if (dropdown) dropdown.classList.add('hidden');
        if (selectedLabel) selectedLabel.classList.add('hidden');
        rowItemsMap[rid] = [];

        document.getElementById(`rxPrice_${rid}`).value = '0';
        document.getElementById(`rxCostPct_${rid}`).textContent = '-';
        rxCalcRow(rid);

        if (!categoryId) return;

        if (loadingSpan) loadingSpan.classList.remove('hidden');

        const items = await rxLoadItems(categoryId);
        rowItemsMap[rid] = items;

        if (loadingSpan) loadingSpan.classList.add('hidden');
        if (searchInput) {
            searchInput.disabled = false;
            searchInput.placeholder = `ابحث من ${items.length} صنف...`;
            searchInput.focus();
        }
    }

    // ── Typeahead filter — uses position:fixed to escape overflow:auto clipping ──
    function rxFilterItems(rid) {
        const searchInput = document.getElementById(`rxItemSearch_${rid}`);
        const dropdown = document.getElementById(`rxItemDropdown_${rid}`);
        if (!searchInput || !dropdown) return;

        // Clear previous confirmed selection when user retypes
        const itemIdInput = document.getElementById(`rxItemId_${rid}`);
        if (itemIdInput) { itemIdInput.value = ''; delete itemIdInput.dataset.itemName; }

        const query = searchInput.value.trim().toLowerCase();
        const items = rowItemsMap[rid] || [];

        if (!query) {
            dropdown.classList.add('hidden');
            return;
        }

        const filtered = items.filter(i => i.item_name.toLowerCase().includes(query)).slice(0, 80);

        if (filtered.length === 0) {
            dropdown.innerHTML = '<div class="p-3 text-gray-400 text-sm text-center">لا توجد نتائج مطابقة</div>';
        } else {
            dropdown.innerHTML = filtered.map(i => {
                const priceLabel = i.public_price ? `<span class="text-xs text-gray-400 mr-2">${parseFloat(i.public_price).toLocaleString()} ج.م</span>` : '';
                return `<div class="px-3 py-2 border-b hover:bg-indigo-50 cursor-pointer text-sm flex justify-between items-center"
                    onmousedown="event.preventDefault(); rxSelectItem(${rid}, '${i.id}', ${JSON.stringify(i.item_name).replace(/"/g, '&quot;')}, ${i.public_price || 0}, '${i.cost_percentage || ''}')">
                    <span>${i.item_name}</span>
                    ${priceLabel}
                </div>`;
            }).join('');
        }

        // Move to <body> so no table overflow/clip can ever contain it
        if (dropdown.parentElement !== document.body) {
            document.body.appendChild(dropdown);
        }

        const rect = searchInput.getBoundingClientRect();
        dropdown.style.cssText = `
            position: fixed;
            top: ${rect.bottom + 2}px;
            left: ${rect.left}px;
            width: ${Math.max(rect.width, 320)}px;
            max-height: 260px;
            overflow-y: auto;
            z-index: 99999;
            background: white;
            border: 1px solid #c7d2fe;
            border-radius: 8px;
            box-shadow: 0 8px 24px rgba(0,0,0,0.15);
            display: block;
        `;
        dropdown.classList.remove('hidden');
    }

    function rxSelectItem(rid, itemId, itemName, price, costPct) {
        const searchInput = document.getElementById(`rxItemSearch_${rid}`);
        const itemIdInput = document.getElementById(`rxItemId_${rid}`);
        const dropdown = document.getElementById(`rxItemDropdown_${rid}`);
        const selectedLabel = document.getElementById(`rxItemSelected_${rid}`);

        if (searchInput) searchInput.value = itemName;
        if (itemIdInput) {
            itemIdInput.value = itemId;
            itemIdInput.dataset.itemName = itemName;
        }
        // Close dropdown: both class AND inline style to override the fixed positioning
        if (dropdown) {
            dropdown.classList.add('hidden');
            dropdown.style.display = 'none';
        }
        if (selectedLabel) {
            selectedLabel.textContent = '✓ تم اختيار: ' + itemName;
            selectedLabel.classList.remove('hidden');
        }

        const priceVal = parseFloat(price) || 0;
        document.getElementById(`rxPrice_${rid}`).value = priceVal.toFixed(2);
        document.getElementById(`rxCostPct_${rid}`).textContent = costPct ? costPct + '%' : '-';
        rxCalcRow(rid);
    }

    function rxShowItemDropdown(rid) {
        const searchInput = document.getElementById(`rxItemSearch_${rid}`);
        if (searchInput && searchInput.value.trim()) {
            rxFilterItems(rid);
        }
    }

    function rxHideDropdown(rid) {
        setTimeout(() => {
            const dropdown = document.getElementById(`rxItemDropdown_${rid}`);
            if (dropdown) {
                dropdown.classList.add('hidden');
                dropdown.style.display = 'none';
            }
        }, 200);
    }

    function rxCalcRow(rid) {
        const qty = parseFloat(document.getElementById(`rxQty_${rid}`)?.value) || 0;
        const price = parseFloat(document.getElementById(`rxPrice_${rid}`)?.value) || 0;
        const total = qty * price;
        const totalEl = document.getElementById(`rxRowTotal_${rid}`);
        if (totalEl) totalEl.textContent = total.toLocaleString('en-EG', {minimumFractionDigits:2});

        rxUpdateGrandTotal();
    }

    function rxUpdateGrandTotal() {
        let grand = 0;
        prescriptionRows.forEach(rid => {
            const qty = parseFloat(document.getElementById(`rxQty_${rid}`)?.value) || 0;
            const price = parseFloat(document.getElementById(`rxPrice_${rid}`)?.value) || 0;
            grand += qty * price;
        });
        const el = document.getElementById('rxGrandTotal');
        if (el) el.textContent = grand.toLocaleString('en-EG', {minimumFractionDigits:2}) + ' ج.م';
        return grand;
    }

    function rxRemoveRow(rid) {
        const tr = document.getElementById(`rxRow_${rid}`);
        if (tr) tr.remove();
        prescriptionRows = prescriptionRows.filter(r => r !== rid);
        rxUpdateGrandTotal();
    }

    // ─────────────────────────────────────────────
    // ORDER NUMBER GENERATION
    // ─────────────────────────────────────────────
    async function rxGenerateOrderNumber() {
        const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        const now = new Date();
        const year = now.getFullYear();
        const month = String(now.getMonth() + 1).padStart(2, '0');
        try {
            const seqRes = await axios.get(
                `${SUPABASE_URL}/rest/v1/prescription_sequences?select=id,last_sequence&year=eq.${year}&month=eq.${month}`,
                { headers }
            );
            let sequence = 1;
            if (seqRes.data && seqRes.data.length > 0) {
                sequence = seqRes.data[0].last_sequence + 1;
                await axios.patch(
                    `${SUPABASE_URL}/rest/v1/prescription_sequences?id=eq.${seqRes.data[0].id}`,
                    { last_sequence: sequence },
                    { headers }
                );
            } else {
                await axios.post(
                    `${SUPABASE_URL}/rest/v1/prescription_sequences`,
                    { year, month, last_sequence: sequence },
                    { headers }
                );
            }
            return `PO-${year}-${month}-${String(sequence).padStart(3, '0')}`;
        } catch(e) {
            return `PO-${year}-${month}-${Date.now()}`;
        }
    }

    // ─────────────────────────────────────────────
    // SUBMIT
    // ─────────────────────────────────────────────
    async function rxSubmitPrescription() {
        if (!selectedPatient) {
            window.showToast('الرجاء اختيار مريض أولاً', 'error');
            return;
        }

        const orderDate = document.getElementById('rxOrderDate').value;
        if (!orderDate) {
            window.showToast('الرجاء تحديد تاريخ الوصفة', 'error');
            return;
        }

        if (prescriptionRows.length === 0) {
            window.showToast('الرجاء إضافة صنف واحد على الأقل', 'error');
            return;
        }

        const items = [];
        for (const rid of prescriptionRows) {
            const itemIdInput = document.getElementById(`rxItemId_${rid}`);
            const qty = parseFloat(document.getElementById(`rxQty_${rid}`)?.value) || 0;
            const price = parseFloat(document.getElementById(`rxPrice_${rid}`)?.value) || 0;
            const pctText = document.getElementById(`rxCostPct_${rid}`)?.textContent || '';
            const costPct = parseFloat(pctText) || null;
            const itemId = itemIdInput?.value;
            const itemName = itemIdInput?.dataset.itemName || document.getElementById(`rxItemSearch_${rid}`)?.value.trim() || '';

            if (!itemId) {
                window.showToast(`الرجاء اختيار الصنف في السطر رقم ${rid}`, 'error');
                return;
            }
            if (qty <= 0) {
                window.showToast(`الرجاء إدخال كمية صحيحة في السطر رقم ${rid}`, 'error');
                return;
            }

            items.push({
                service_item_id: parseInt(itemId),
                item_name: itemName,
                quantity: qty,
                unit_price: price,
                cost_percentage: costPct,
                total: qty * price
            });
        }

        const grandTotal = items.reduce((s, i) => s + i.total, 0);
        const notes = document.getElementById('rxNotes').value.trim();
        const currentUser = window.currentUser;
        const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};

        window.showToast('جاري حفظ الوصفة...', 'info');

        try {
            const orderNumber = await rxGenerateOrderNumber();

            const orderData = {
                order_number: orderNumber,
                patient_id: selectedPatient.id,
                order_date: orderDate,
                total_value: grandTotal,
                total_items: items.length,
                notes: notes || null,
                status: 'pending',
                created_by: currentUser?.user?.id || null
            };

            const orderRes = await axios.post(
                `${SUPABASE_URL}/rest/v1/prescription_orders`,
                orderData,
                { headers: { ...headers, 'Prefer': 'return=representation' } }
            );

            let orderId = null;
            if (orderRes.data) {
                if (Array.isArray(orderRes.data) && orderRes.data.length > 0) orderId = orderRes.data[0].id;
                else if (orderRes.data.id) orderId = orderRes.data.id;
            }

            if (orderId) {
                const lineItems = items.map(item => ({
                    order_id: orderId,
                    service_item_id: item.service_item_id,
                    quantity: item.quantity,
                    unit_price: item.unit_price,
                    cost_percentage: item.cost_percentage,
                    total: item.total
                }));
                await axios.post(
                    `${SUPABASE_URL}/rest/v1/prescription_order_items`,
                    lineItems,
                    { headers }
                );
            }

            await rxPrintForm(selectedPatient, items, orderNumber, orderDate, grandTotal, notes);
            window.showToast(`تم حفظ الوصفة ${orderNumber} بنجاح`, 'success');

        } catch(e) {
            console.error('Prescription submit error:', e);
            window.showToast('خطأ في حفظ الوصفة: ' + (e.response?.data?.message || e.message), 'error');
        }
    }

    // ─────────────────────────────────────────────
    // PRINT
    // ─────────────────────────────────────────────
    async function rxPrintForm(patient, items, orderNumber, orderDate, grandTotal, notes) {
        const logoUrl = 'https://gssqbqefjyxkegsfdnfd.supabase.co/storage/v1/object/public/logos/logo.png';
        const currentUser = window.currentUser;
        const physicianName = currentUser?.user?.email?.split('@')[0] || 'الطبيب المعالج';
        const printDate = new Date().toLocaleDateString('ar-EG');

        let itemRows = items.map((item, idx) => `
            <tr>
                <td class="col-num">${idx + 1}</td>
                <td class="col-name">${item.item_name}</td>
                <td class="col-qty">${item.quantity}</td>
                <td class="col-price">${item.unit_price.toLocaleString()} ج.م</td>
                <td class="col-pct">${item.cost_percentage != null ? item.cost_percentage + '%' : '-'}</td>
                <td class="col-total" style="font-weight:bold;">${item.total.toLocaleString()} ج.م</td>
            </tr>
        `).join('');

        const html = `<!DOCTYPE html>
<html dir="rtl">
<head>
<meta charset="UTF-8">
<title>وصفة طبية - ${orderNumber}</title>
<style>
    @media print {
        body { margin: 0; padding: 5px; }
        .no-print { display: none; }
        table { table-layout: fixed; width: 100%; }
        th, td { font-size: 8px !important; padding: 4px !important; word-break: break-word; }
        .col-num   { width: 5%; }
        .col-name  { width: 38%; text-align: right !important; }
        .col-qty   { width: 10%; }
        .col-price { width: 17%; }
        .col-pct   { width: 10%; }
        .col-total { width: 20%; }
    }
    body {
        font-family: 'Segoe UI', 'Tajawal', Arial, sans-serif;
        direction: rtl;
        margin: 0;
        padding: 10px;
        background: white;
        font-size: 10px;
    }
    table { width: 100%; border-collapse: collapse; table-layout: fixed; }
    th, td { border: 1px solid #ddd; padding: 5px; text-align: center; font-size: 9px; }
    th { background-color: #f2f2f2; font-size: 10px; }
    .col-num   { width: 5%; }
    .col-name  { width: 38%; text-align: right; }
    .col-qty   { width: 10%; }
    .col-price { width: 17%; }
    .col-pct   { width: 10%; }
    .col-total { width: 20%; }
    .header-bar { background: #1a3a5c; color: white; text-align: center; padding: 6px; border-radius: 5px 5px 0 0; }
    .info-box { background: #f5f5f5; padding: 8px; margin: 8px 0; border-radius: 4px; font-size: 10px; }
    .signature-line { width: 150px; text-align: center; border-top: 1px solid #000; padding-top: 3px; font-size: 8px; display: inline-block; margin: 0 20px; }
    .total-row { background: #e8f4f8; font-weight: bold; }
    .stamp-box { border: 2px dashed #aaa; width: 100px; height: 60px; display: inline-block; margin: 0 20px; text-align: center; font-size: 8px; color: #aaa; padding-top: 20px; vertical-align: top; }
</style>
</head>
<body>

<div style="border: 1px solid #ddd; padding: 10px; border-radius: 5px;">
    <!-- Header -->
    <div class="header-bar">
        <div style="font-size:11px;">Goustave Roussy International Egypt</div>
        <div style="font-size:14px;font-weight:bold;">أمر صرف طبي - Medical Prescription Order</div>
    </div>

    <!-- Logo -->
    <div style="width:100%;background:#f8f9fa;text-align:center;padding:5px 0;margin-bottom:10px;">
        <img src="${logoUrl}" style="height:50px;width:auto;object-fit:contain;">
    </div>

    <!-- Order Info -->
    <div class="info-box">
        <div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:4px;">
            <span><strong>رقم الأمر:</strong> ${orderNumber}</span>
            <span><strong>تاريخ الوصفة:</strong> ${orderDate}</span>
            <span><strong>تاريخ الطباعة:</strong> ${printDate}</span>
        </div>
        <div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:4px;margin-top:4px;">
            <span><strong>اسم المريض:</strong> ${patient.name}</span>
            <span><strong>الرقم القومي:</strong> ${patient.national_id || '-'}</span>
            <span><strong>رقم الملف:</strong> ${patient.patient_file_number || '-'}</span>
            <span><strong>الحالة المالية:</strong> ${patient.financial_state || '-'}</span>
        </div>
        <div style="margin-top:4px;">
            <span><strong>الطبيب المعالج:</strong> ${physicianName}</span>
            ${notes ? `<span style="margin-right:20px;"><strong>ملاحظات:</strong> ${notes}</span>` : ''}
        </div>
    </div>

    <!-- Items Table -->
    <table style="margin:10px 0;font-size:9px;">
        <thead>
            <tr>
                <th class="col-num">#</th>
                <th class="col-name">اسم الصنف / Item Name</th>
                <th class="col-qty">الكمية / Qty</th>
                <th class="col-price">السعر العلني / Unit Price</th>
                <th class="col-pct">النسبة %</th>
                <th class="col-total">الإجمالي / Total</th>
            </tr>
        </thead>
        <tbody>
            ${itemRows}
        </tbody>
        <tfoot>
            <tr class="total-row">
                <td colspan="5" style="border:1px solid #ddd;padding:6px;text-align:right;font-size:10px;"><strong>إجمالي قيمة الأمر</strong></td>

                <td style="border:1px solid #ddd;padding:6px;font-size:11px;background:#d4edda;"><strong>${grandTotal.toLocaleString()} ج.م</strong></td>
            </tr>
        </tfoot>
    </table>

    <!-- Signatures -->
    <div style="display:flex;justify-content:space-between;align-items:flex-end;margin-top:25px;padding-top:10px;">
        <div class="signature-line">توقيع الطبيب<br>${physicianName}</div>
        <div class="stamp-box">ختم المؤسسة</div>
        <div class="signature-line">توقيع المسؤول المالي</div>
        <div class="signature-line">امضاء الصيدلي</div>
    </div>
</div>

</body>
</html>`;

        const win = window.open('', '_blank');
        win.document.write(html);
        win.document.close();
        setTimeout(() => win.print(), 500);
    }

    // ─────────────────────────────────────────────
    // RESET
    // ─────────────────────────────────────────────
    function rxReset() {
        selectedPatient = null;
        prescriptionRows = [];
        rowCounter = 0;
        rowItemsMap = {};
        document.getElementById('rxPatientSearch').value = '';
        document.getElementById('rxPatientResults').innerHTML = '';
        document.getElementById('rxSelectedPatient').classList.add('hidden');
        document.getElementById('rxOrderDate').value = '';
        document.getElementById('rxNotes').value = '';
        document.getElementById('rxItemsBody').innerHTML = '';
        document.getElementById('rxGrandTotal').textContent = '0.00 ج.م';
    }

    // ─────────────────────────────────────────────
    // SET DEFAULT DATE
    // ─────────────────────────────────────────────
    function rxSetDefaultDate() {
        const dateInput = document.getElementById('rxOrderDate');
        if (dateInput && !dateInput.value) {
            dateInput.value = new Date().toISOString().split('T')[0];
        }
    }

    // ─────────────────────────────────────────────
    // INIT
    // ─────────────────────────────────────────────
    function init() {
        console.log('💊 Initializing Physician Prescription Module...');
        try {
            createPrescriptionSection();

            // Expose globals
            window.rxSearchPatient = rxSearchPatient;
            window.rxSelectPatient = rxSelectPatient;
            window.rxAddRow = rxAddRow;
            window.rxRemoveRow = rxRemoveRow;
            window.rxOnCategoryChange = rxOnCategoryChange;
            window.rxFilterItems = rxFilterItems;
            window.rxSelectItem = rxSelectItem;
            window.rxShowItemDropdown = rxShowItemDropdown;
            window.rxHideDropdown = rxHideDropdown;
            window.rxCalcRow = rxCalcRow;
            window.rxSubmitPrescription = rxSubmitPrescription;
            window.rxReset = rxReset;

            // Hook into section visibility to set default date
            const observer = new MutationObserver(() => {
                const section = document.getElementById('prescriptionSection');
                if (section && !section.classList.contains('hidden')) {
                    rxSetDefaultDate();
                }
            });
            setTimeout(() => {
                const section = document.getElementById('prescriptionSection');
                if (section) observer.observe(section, { attributes: true, attributeFilter: ['class'] });
            }, 3000);

            console.log('✅ Physician Prescription Module ready');
            window.physicianPrescriptionReady = true;
        } catch(e) {
            console.error('❌ Physician Prescription Module failed:', e);
            window.physicianPrescriptionReady = false;
        }
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();