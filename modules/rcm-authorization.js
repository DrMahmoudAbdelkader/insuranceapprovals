/**
 * RCM Financial Authorization Module
 *
 * Workflow:
 *   1. Physician saves a prescription → status = 'pending'
 *   2. RCM user opens this page, sees all pending prescriptions
 *   3. Opens a prescription: inspects items, edits unit prices (discounts),
 *      removes declined items, sees live running total
 *   4. Clicks "Authorize" → status = 'authorized', saves authorized_by,
 *      authorized_at, final_value, authorization_notes
 *   5. Print button generates a formal financial authorization bill
 *   6. Authorized bills remain in the "History" tab for full audit trail
 */

(function () {
    console.log('💳 RCM Authorization Module loading...');

    window.rcmAuthReady = false;

    const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';

    // Local state for the open prescription being reviewed
    let _openOrder   = null;   // full order object
    let _openItems   = [];     // editable copy of items
    let _removedIds  = new Set(); // item IDs removed in this session

    // ─────────────────────────────────────────────────────────────────────────
    // CREATE SECTION UI
    // ─────────────────────────────────────────────────────────────────────────
    function createSection() {
        const mainContainer =
            document.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen') ||
            document.querySelector('.flex-1.overflow-auto')               ||
            document.querySelector('main')                                 ||
            document.querySelector('#mainContent')                         ||
            (document.querySelectorAll('.section')[0]?.parentElement);

        if (!mainContainer) { console.error('RCM Auth: main container not found'); return false; }
        if (document.getElementById('rcmAuthSection')) return true;

        const section = document.createElement('div');
        section.id = 'rcmAuthSection';
        section.className = 'section hidden';
        section.innerHTML = `
        <div class="bg-white rounded-xl shadow p-6 mb-4">
            <div class="flex items-center justify-between mb-4">
                <div>
                    <h2 class="text-2xl font-bold">💳 التفويض المالي للوصفات الطبية</h2>
                    <p class="text-sm text-gray-500 mt-1">مراجعة وتسعير وتفويض وصفات الأطباء قبل صرفها</p>
                </div>
                <button onclick="rcmLoadOrders()"
                        class="bg-indigo-600 text-white px-4 py-2 rounded-lg text-sm hover:bg-indigo-700">
                    <i class="ri-refresh-line"></i> تحديث
                </button>
            </div>

            <!-- Tabs -->
            <div class="flex border-b mb-6">
                <button id="rcmTabPending"
                        onclick="rcmSwitchTab('pending')"
                        class="px-5 py-2 text-sm font-semibold border-b-2 border-indigo-600 text-indigo-600">
                    ⏳ بانتظار التفويض
                    <span id="rcmPendingCount" class="ml-1 bg-amber-100 text-amber-700 px-2 py-0.5 rounded-full text-xs"></span>
                </button>
                <button id="rcmTabHistory"
                        onclick="rcmSwitchTab('history')"
                        class="px-5 py-2 text-sm font-semibold text-gray-500 hover:text-gray-700">
                    ✅ سجل التفويضات
                </button>
            </div>

            <!-- Orders list -->
            <div id="rcmOrdersList">
                <div class="text-center text-gray-400 py-12">
                    <i class="ri-loader-4-line animate-spin text-2xl"></i>
                    <p class="mt-2">جاري تحميل الوصفات...</p>
                </div>
            </div>
        </div>

        <!-- ─── Authorization Panel (hidden until order selected) ─── -->
        <div id="rcmAuthPanel" class="hidden bg-white rounded-xl shadow p-6 mb-4">
            <div class="flex items-center gap-3 mb-4">
                <button onclick="rcmClosePanel()"
                        class="text-gray-400 hover:text-gray-600 text-lg">
                    <i class="ri-arrow-right-line"></i>
                </button>
                <div>
                    <h3 class="text-xl font-bold" id="rcmPanelTitle">مراجعة الوصفة</h3>
                    <p class="text-xs text-gray-500" id="rcmPanelSubtitle"></p>
                </div>
                <div class="mr-auto flex gap-2">
                    <span id="rcmPanelStatusBadge" class="px-3 py-1 rounded-full text-xs font-bold"></span>
                </div>
            </div>

            <!-- Patient & order info bar -->
            <div class="grid grid-cols-2 md:grid-cols-4 gap-3 mb-5 p-4 bg-gray-50 rounded-xl text-sm">
                <div><span class="text-gray-400 text-xs block">اسم المريض</span><strong id="rcmInfoPatient"></strong></div>
                <div><span class="text-gray-400 text-xs block">الرقم القومي</span><span id="rcmInfoNatId" class="font-mono"></span></div>
                <div><span class="text-gray-400 text-xs block">الحالة المالية</span><span id="rcmInfoFinState"></span></div>
                <div><span class="text-gray-400 text-xs block">رقم الملف</span><span id="rcmInfoFileNum" class="font-mono"></span></div>
                <div><span class="text-gray-400 text-xs block">رقم الأمر</span><strong id="rcmInfoOrderNum"></strong></div>
                <div><span class="text-gray-400 text-xs block">تاريخ الوصفة</span><span id="rcmInfoDate"></span></div>
                <div><span class="text-gray-400 text-xs block">الطبيب</span><span id="rcmInfoPhysician"></span></div>
                <div><span class="text-gray-400 text-xs block">ملاحظات</span><span id="rcmInfoNotes" class="text-xs"></span></div>
            </div>

            <!-- RCM authorization notes -->
            <div class="mb-4">
                <label class="block text-sm font-medium mb-1">ملاحظات التفويض المالي (اختياري)</label>
                <input type="text" id="rcmAuthNotes"
                       placeholder="مثال: تم تطبيق خصم 20% — فئة حكومية..."
                       class="w-full p-2 border rounded-lg text-sm">
            </div>

            <!-- Items table — editable -->
            <div class="overflow-x-auto mb-4">
                <table class="w-full text-sm border" id="rcmItemsTable">
                    <thead class="bg-indigo-50">
                        <tr>
                            <th class="p-2 border text-right">#</th>
                            <th class="p-2 border text-right">الصنف</th>
                            <th class="p-2 border text-center">الكمية</th>
                            <th class="p-2 border text-center">السعر الأصلي</th>
                            <th class="p-2 border text-center w-32">السعر النهائي (RCM)</th>
                            <th class="p-2 border text-center">الإجمالي</th>
                            <th class="p-2 border text-center w-10">إزالة</th>
                        </tr>
                    </thead>
                    <tbody id="rcmItemsBody"></tbody>
                    <tfoot>
                        <tr class="bg-indigo-50 font-bold">
                            <td colspan="5" class="p-2 border text-right">الإجمالي النهائي المعتمد</td>
                            <td class="p-2 border text-center text-indigo-700 text-base" id="rcmFinalTotal">0.00 ج.م</td>
                            <td class="p-2 border"></td>
                        </tr>
                    </tfoot>
                </table>
            </div>

            <!-- Action buttons -->
            <div id="rcmPanelActions" class="flex flex-wrap gap-3">
                <button onclick="rcmAuthorize()"
                        id="rcmAuthorizeBtn"
                        class="bg-emerald-600 text-white px-6 py-2.5 rounded-xl hover:bg-emerald-700 font-semibold">
                    <i class="ri-shield-check-line"></i> تفويض مالي نهائي
                </button>
                <button onclick="rcmPrintBill()"
                        id="rcmPrintBtn"
                        class="hidden bg-blue-600 text-white px-6 py-2.5 rounded-xl hover:bg-blue-700 font-semibold">
                    <i class="ri-printer-line"></i> طباعة الفاتورة المعتمدة
                </button>
                <button onclick="rcmClosePanel()"
                        class="bg-gray-200 text-gray-700 px-5 py-2.5 rounded-xl hover:bg-gray-300">
                    إغلاق
                </button>
            </div>
        </div>
        `;

        mainContainer.appendChild(section);
        addSidebarButton();
        return true;
    }

    // ─────────────────────────────────────────────────────────────────────────
    // SIDEBAR
    // ─────────────────────────────────────────────────────────────────────────
    function addSidebarButton() {
        const findSidebar = () => {
            for (const sel of ['.w-64 .space-y-2', '.p-4.space-y-2', '.sidebar-container']) {
                const el = document.querySelector(sel);
                if (el && el.children.length > 0) return el;
            }
            const btn = document.querySelector('.sidebar-btn');
            return btn?.parentElement || null;
        };

        const sidebar = findSidebar();
        if (!sidebar) { setTimeout(addSidebarButton, 500); return; }
        if (document.querySelector('button[data-module="rcmAuthSection"]')) return;

        const btn = document.createElement('button');
        btn.setAttribute('data-module', 'rcmAuthSection');
        btn.className = 'sidebar-btn w-full text-right p-3 rounded-lg hover:bg-gray-100 flex items-center justify-between';
        btn.innerHTML = `<span>💳 التفويض المالي</span><i class="ri-shield-check-line"></i>`;
        btn.onclick = () => {
            document.querySelectorAll('.section').forEach(s => s.classList.add('hidden'));
            document.getElementById('rcmAuthSection').classList.remove('hidden');
            rcmLoadOrders();
        };
        sidebar.appendChild(btn);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // TABS
    // ─────────────────────────────────────────────────────────────────────────
    let _currentTab = 'pending';

    function rcmSwitchTab(tab) {
        _currentTab = tab;
        document.getElementById('rcmTabPending').className =
            tab === 'pending'
                ? 'px-5 py-2 text-sm font-semibold border-b-2 border-indigo-600 text-indigo-600'
                : 'px-5 py-2 text-sm font-semibold text-gray-500 hover:text-gray-700';
        document.getElementById('rcmTabHistory').className =
            tab === 'history'
                ? 'px-5 py-2 text-sm font-semibold border-b-2 border-indigo-600 text-indigo-600'
                : 'px-5 py-2 text-sm font-semibold text-gray-500 hover:text-gray-700';
        rcmLoadOrders();
    }

    // ─────────────────────────────────────────────────────────────────────────
    // LOAD ORDERS LIST
    // ─────────────────────────────────────────────────────────────────────────
    async function rcmLoadOrders() {
        const headers = window.getHeaders ? window.getHeaders() : {};
        const list    = document.getElementById('rcmOrdersList');
        list.innerHTML = '<div class="text-center text-gray-400 py-8"><i class="ri-loader-4-line animate-spin"></i> جاري التحميل...</div>';

        try {
            const statusFilter = _currentTab === 'pending' ? 'status=eq.pending' : 'status=eq.authorized';

            const res = await axios.get(
                `${SUPABASE_URL}/rest/v1/prescription_orders`
                + `?select=*,patients(name,national_id,patient_file_number,financial_state)`
                + `&${statusFilter}&order=created_at.desc`,
                { headers }
            );

            const orders = res.data || [];

            // Count pending for badge
            if (_currentTab === 'pending') {
                document.getElementById('rcmPendingCount').textContent = orders.length || '';
            }

            if (!orders.length) {
                list.innerHTML = `<div class="text-center text-gray-400 py-12">
                    ${_currentTab === 'pending' ? '✅ لا توجد وصفات بانتظار التفويض' : 'لا توجد وصفات مفوَّضة بعد'}
                </div>`;
                return;
            }

            // Fetch physician names in batch
            const physicianIds = [...new Set(orders.map(o => o.created_by).filter(Boolean))];
            let physicianMap = {};
            if (physicianIds.length) {
                const pRes = await axios.get(
                    `${SUPABASE_URL}/rest/v1/profiles?select=id,full_name&id=in.(${physicianIds.join(',')})`,
                    { headers }
                );
                (pRes.data || []).forEach(p => { physicianMap[p.id] = p.full_name; });
            }

            // Fetch authorizer names if history tab
            let authorizerMap = {};
            if (_currentTab === 'history') {
                const authIds = [...new Set(orders.map(o => o.authorized_by).filter(Boolean))];
                if (authIds.length) {
                    const aRes = await axios.get(
                        `${SUPABASE_URL}/rest/v1/profiles?select=id,full_name&id=in.(${authIds.join(',')})`,
                        { headers }
                    );
                    (aRes.data || []).forEach(p => { authorizerMap[p.id] = p.full_name; });
                }
            }

            list.innerHTML = `
                <div class="overflow-x-auto">
                <table class="w-full text-sm border">
                    <thead class="bg-gray-100">
                        <tr>
                            <th class="p-2 border">رقم الأمر</th>
                            <th class="p-2 border">المريض</th>
                            <th class="p-2 border">الرقم القومي</th>
                            <th class="p-2 border">الحالة المالية</th>
                            <th class="p-2 border">التاريخ</th>
                            <th class="p-2 border">الطبيب</th>
                            <th class="p-2 border">الأصناف</th>
                            <th class="p-2 border">القيمة الأصلية</th>
                            ${_currentTab === 'history' ? '<th class="p-2 border">القيمة المعتمدة</th><th class="p-2 border">فوَّض بواسطة</th><th class="p-2 border">وقت التفويض</th>' : ''}
                            <th class="p-2 border">إجراء</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${orders.map(o => {
                            const physician  = physicianMap[o.created_by] || 'غير معروف';
                            const authorizer = authorizerMap[o.authorized_by] || '-';
                            const authAt     = o.authorized_at ? new Date(o.authorized_at).toLocaleString('ar-EG') : '-';
                            return `
                            <tr class="border-b hover:bg-gray-50 ${_currentTab === 'pending' ? 'bg-amber-50' : ''}">
                                <td class="p-2 border font-mono font-semibold text-xs">${o.order_number}</td>
                                <td class="p-2 border">${o.patients?.name || '-'}</td>
                                <td class="p-2 border font-mono text-xs">${o.patients?.national_id || '-'}</td>
                                <td class="p-2 border text-xs">${o.patients?.financial_state || '-'}</td>
                                <td class="p-2 border text-xs">${o.order_date}</td>
                                <td class="p-2 border text-xs">${physician}</td>
                                <td class="p-2 border text-center">${o.total_items}</td>
                                <td class="p-2 border font-semibold">${(o.total_value||0).toLocaleString()} ج.م</td>
                                ${_currentTab === 'history' ? `
                                    <td class="p-2 border font-bold text-emerald-700">${(o.final_value||0).toLocaleString()} ج.م</td>
                                    <td class="p-2 border text-xs">${authorizer}</td>
                                    <td class="p-2 border text-xs">${authAt}</td>
                                ` : ''}
                                <td class="p-2 border text-center">
                                    <button onclick="rcmOpenOrder(${o.id})"
                                            class="text-xs px-3 py-1 rounded font-semibold
                                            ${_currentTab === 'pending'
                                                ? 'bg-amber-500 text-white hover:bg-amber-600'
                                                : 'bg-blue-500 text-white hover:bg-blue-600'}">
                                        ${_currentTab === 'pending' ? '🔍 مراجعة وتفويض' : '📄 عرض'}
                                    </button>
                                </td>
                            </tr>`;
                        }).join('')}
                    </tbody>
                </table>
                </div>
            `;
        } catch(e) {
            console.error('RCM load error:', e);
            list.innerHTML = `<div class="text-center text-red-500 py-8">خطأ في تحميل البيانات: ${e.message}</div>`;
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // OPEN ORDER → REVIEW PANEL
    // ─────────────────────────────────────────────────────────────────────────
    async function rcmOpenOrder(orderId) {
        const headers = window.getHeaders ? window.getHeaders() : {};
        document.getElementById('rcmAuthPanel').classList.remove('hidden');
        document.getElementById('rcmItemsBody').innerHTML =
            '<tr><td colspan="7" class="p-4 text-center text-gray-400">جاري تحميل الأصناف...</td></tr>';

        try {
            // Fetch order
            const orderRes = await axios.get(
                `${SUPABASE_URL}/rest/v1/prescription_orders`
                + `?select=*,patients(name,national_id,patient_file_number,financial_state)`
                + `&id=eq.${orderId}`,
                { headers }
            );
            _openOrder = orderRes.data?.[0];
            if (!_openOrder) { window.showToast('لم يتم العثور على الوصفة', 'error'); return; }

            // Fetch physician name
            let physicianName = 'غير معروف';
            if (_openOrder.created_by) {
                try {
                    const pRes = await axios.get(
                        `${SUPABASE_URL}/rest/v1/profiles?select=full_name&id=eq.${_openOrder.created_by}`,
                        { headers }
                    );
                    physicianName = pRes.data?.[0]?.full_name || physicianName;
                } catch(e) {}
            }

            // Fetch items WITH service item name joined
            const itemsRes = await axios.get(
                `${SUPABASE_URL}/rest/v1/prescription_order_items`
                + `?select=*,service_items(item_name,public_price)`
                + `&order_id=eq.${orderId}`,
                { headers }
            );
            _openItems = (itemsRes.data || []).map(i => ({
                ...i,
                // Resolve item_name from the join; fall back to stored field
                item_name:     i.item_name || i.service_items?.item_name || `صنف #${i.service_item_id}`,
                // Fallback chain: public_price (already authorized) → unit_price (physician original) → catalog
                public_price:    i.public_price ?? i.unit_price ?? i.service_items?.public_price ?? 0,
                rcm_public_price: i.public_price ?? i.unit_price ?? i.service_items?.public_price ?? 0,
            }));
            _removedIds = new Set();

            // Populate info bar
            const p = _openOrder.patients || {};
            document.getElementById('rcmInfoPatient').textContent   = p.name || '-';
            document.getElementById('rcmInfoNatId').textContent     = p.national_id || '-';
            document.getElementById('rcmInfoFinState').textContent  = p.financial_state || '-';
            document.getElementById('rcmInfoFileNum').textContent   = p.patient_file_number || '-';
            document.getElementById('rcmInfoOrderNum').textContent  = _openOrder.order_number;
            document.getElementById('rcmInfoDate').textContent      = _openOrder.order_date;
            document.getElementById('rcmInfoPhysician').textContent = physicianName;
            document.getElementById('rcmInfoNotes').textContent     = _openOrder.notes || '-';
            document.getElementById('rcmPanelTitle').textContent    = `مراجعة الوصفة: ${_openOrder.order_number}`;
            document.getElementById('rcmPanelSubtitle').textContent = `${p.name || ''} — ${_openOrder.order_date}`;

            const isAuthorized = _openOrder.status === 'authorized';
            const badge = document.getElementById('rcmPanelStatusBadge');
            badge.textContent  = isAuthorized ? '✅ مفوَّضة' : '⏳ بانتظار التفويض';
            badge.className    = isAuthorized
                ? 'px-3 py-1 rounded-full text-xs font-bold bg-green-100 text-green-700'
                : 'px-3 py-1 rounded-full text-xs font-bold bg-amber-100 text-amber-700';

            // Pre-fill auth notes if already authorized
            document.getElementById('rcmAuthNotes').value = _openOrder.authorization_notes || '';

            // Show/hide action buttons
            document.getElementById('rcmAuthorizeBtn').classList.toggle('hidden', isAuthorized);
            document.getElementById('rcmPrintBtn').classList.toggle('hidden', !isAuthorized);

            rcmRenderItems(isAuthorized);
            document.getElementById('rcmAuthPanel').scrollIntoView({ behavior: 'smooth' });

        } catch(e) {
            console.error('rcmOpenOrder error:', e);
            window.showToast('خطأ في تحميل الوصفة: ' + e.message, 'error');
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // RENDER ITEMS TABLE
    // ─────────────────────────────────────────────────────────────────────────
    function rcmRenderItems(readOnly = false) {
        const tbody = document.getElementById('rcmItemsBody');
        if (!_openItems.length) {
            tbody.innerHTML = '<tr><td colspan="7" class="p-4 text-center text-gray-400">لا توجد أصناف</td></tr>';
            return;
        }

        tbody.innerHTML = _openItems.map((item, idx) => {
            const removed  = _removedIds.has(item.id);
            const rowStyle = removed ? 'opacity-40 bg-red-50 line-through' : '';
            const finalPrice = item.rcm_public_price != null ? item.rcm_public_price : item.public_price;
            const lineTotal  = removed ? 0 : item.quantity * finalPrice;

            return `
            <tr class="border-b ${rowStyle}" id="rcmItemRow_${item.id}">
                <td class="p-2 border text-center">${idx + 1}</td>
                <td class="p-2 border">${item.item_name || '-'}</td>
                <td class="p-2 border text-center">${item.quantity}</td>
                <td class="p-2 border text-center text-gray-500">${(item.public_price||0).toLocaleString()}</td>
                <td class="p-2 border text-center">
                    ${readOnly || removed
                        ? `<span class="font-semibold">${finalPrice.toLocaleString()}</span>`
                        : `<input type="number" min="0" step="0.01"
                                  value="${finalPrice}"
                                  onchange="rcmUpdateItemPrice(${item.id}, this.value)"
                                  class="w-full p-1 border rounded text-center text-sm focus:ring-2 focus:ring-indigo-300">`
                    }
                </td>
                <td class="p-2 border text-center font-semibold" id="rcmLineTotal_${item.id}">
                    ${lineTotal.toLocaleString()} ج.م
                </td>
                <td class="p-2 border text-center">
                    ${readOnly ? '—' : removed
                        ? `<button onclick="rcmRestoreItem(${item.id})" class="text-green-500 hover:text-green-700 text-xs">↩ استعادة</button>`
                        : `<button onclick="rcmRemoveItem(${item.id})" class="text-red-400 hover:text-red-600 text-lg leading-none" title="إزالة الصنف">✕</button>`
                    }
                </td>
            </tr>`;
        }).join('');

        rcmUpdateFinalTotal();
    }

    function rcmUpdateItemPrice(itemId, val) {
        const item = _openItems.find(i => i.id === itemId);
        if (!item) return;
        item.rcm_public_price = parseFloat(val) || 0;
        const finalPrice = item.rcm_public_price;
        const lineTotal  = _removedIds.has(itemId) ? 0 : item.quantity * finalPrice;
        const totalEl = document.getElementById(`rcmLineTotal_${itemId}`);
        if (totalEl) totalEl.textContent = lineTotal.toLocaleString() + ' ج.م';
        rcmUpdateFinalTotal();
    }

    function rcmRemoveItem(itemId) {
        _removedIds.add(itemId);
        rcmRenderItems(false);
    }

    function rcmRestoreItem(itemId) {
        _removedIds.delete(itemId);
        rcmRenderItems(false);
    }

    function rcmUpdateFinalTotal() {
        let total = 0;
        _openItems.forEach(item => {
            if (!_removedIds.has(item.id)) {
                const price = item.rcm_public_price != null ? item.rcm_public_price : item.public_price;
                total += item.quantity * price;
            }
        });
        const el = document.getElementById('rcmFinalTotal');
        if (el) el.textContent = total.toLocaleString('en-EG', { minimumFractionDigits: 2 }) + ' ج.م';
        return total;
    }

    function rcmClosePanel() {
        document.getElementById('rcmAuthPanel').classList.add('hidden');
        _openOrder  = null;
        _openItems  = [];
        _removedIds = new Set();
    }

    // ─────────────────────────────────────────────────────────────────────────
    // AUTHORIZE
    // ─────────────────────────────────────────────────────────────────────────
    async function rcmAuthorize() {
        if (!_openOrder) return;

        if (_openItems.filter(i => !_removedIds.has(i.id)).length === 0) {
            window.showToast('لا يمكن تفويض وصفة بدون أي صنف', 'error');
            return;
        }

        if (!confirm(`هل تريد تفويض الوصفة ${_openOrder.order_number} مالياً؟\nبعد التفويض لن يمكن تعديل هذه الوصفة.`)) return;

        const headers = window.getHeaders ? window.getHeaders() : {};
        const userId  = window.currentUser?.user?.id || null;
        const finalValue = rcmUpdateFinalTotal();
        const authNotes  = document.getElementById('rcmAuthNotes').value.trim();

        window.showToast('جاري حفظ التفويض...', 'info');

        try {
            // 1. Delete removed items from DB
            for (const rmId of _removedIds) {
                await axios.delete(
                    `${SUPABASE_URL}/rest/v1/prescription_order_items?id=eq.${rmId}`,
                    { headers }
                );
            }

            // 2. Update remaining items with RCM prices
            for (const item of _openItems) {
                if (_removedIds.has(item.id)) continue;
                const finalPrice = item.rcm_public_price != null ? item.rcm_public_price : item.public_price;
                const newTotal   = item.quantity * finalPrice;
                await axios.patch(
                    `${SUPABASE_URL}/rest/v1/prescription_order_items?id=eq.${item.id}`,
                    { public_price: finalPrice, total: newTotal },
                    { headers }
                );
            }

            // 3. Update the order itself
            const remainingCount = _openItems.filter(i => !_removedIds.has(i.id)).length;
            await axios.patch(
                `${SUPABASE_URL}/rest/v1/prescription_orders?id=eq.${_openOrder.id}`,
                {
                    status:               'authorized',
                    final_value:          finalValue,
                    total_items:          remainingCount,
                    authorized_by:        userId,
                    authorized_at:        new Date().toISOString(),
                    authorization_notes:  authNotes || null,
                },
                { headers }
            );

            window.showToast(`✅ تم التفويض المالي للوصفة ${_openOrder.order_number}`, 'success');

            // Refresh open order to show authorized view + print button
            await rcmOpenOrder(_openOrder.id);
            rcmLoadOrders();

        } catch(e) {
            console.error('rcmAuthorize error:', e);
            window.showToast('خطأ في حفظ التفويض: ' + (e.response?.data?.message || e.message), 'error');
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // PRINT AUTHORIZED BILL
    // ─────────────────────────────────────────────────────────────────────────
    async function rcmPrintBill() {
        if (!_openOrder) return;

        const headers    = window.getHeaders ? window.getHeaders() : {};
        const logoUrl    = 'https://gssqbqefjyxkegsfdnfd.supabase.co/storage/v1/object/public/logos/logo.png';
        const printDate  = new Date().toLocaleDateString('ar-EG', { year:'numeric', month:'long', day:'numeric' });
        const printTime  = new Date().toLocaleTimeString('ar-EG');

        // Fetch authorizer name
        let authorizerName = 'غير معروف';
        if (_openOrder.authorized_by) {
            try {
                const aRes = await axios.get(
                    `${SUPABASE_URL}/rest/v1/profiles?select=full_name&id=eq.${_openOrder.authorized_by}`,
                    { headers }
                );
                authorizerName = aRes.data?.[0]?.full_name || authorizerName;
            } catch(e) {}
        }

        const patient = _openOrder.patients || {};
        const activeItems = _openItems.filter(i => !_removedIds.has(i.id));
        const finalValue  = activeItems.reduce((s, i) => {
            const p = i.rcm_public_price != null ? i.rcm_public_price : i.public_price;
            return s + i.quantity * p;
        }, 0);

        const itemRows = activeItems.map((item, idx) => {
            const price = item.rcm_public_price != null ? item.rcm_public_price : item.public_price;
            const total = item.quantity * price;
            const discounted = price < item.public_price;
            return `
            <tr>
                <td style="border:1px solid #ddd;padding:5px;text-align:center;">${idx + 1}</td>
                <td style="border:1px solid #ddd;padding:5px;text-align:right;">${item.item_name || '-'}</td>
                <td style="border:1px solid #ddd;padding:5px;text-align:center;">${item.quantity}</td>
                <td style="border:1px solid #ddd;padding:5px;text-align:center;color:#888;text-decoration:${discounted?'line-through':'none'}">${(item.public_price||0).toLocaleString()}</td>
                <td style="border:1px solid #ddd;padding:5px;text-align:center;font-weight:bold;color:${discounted?'#c0392b':'#222'}">${price.toLocaleString()}</td>
                <td style="border:1px solid #ddd;padding:5px;text-align:center;font-weight:bold;">${total.toLocaleString()} ج.م</td>
            </tr>`;
        }).join('');

        const html = `<!DOCTYPE html>
<html dir="rtl">
<head>
<meta charset="UTF-8">
<title>فاتورة مالية معتمدة — ${_openOrder.order_number}</title>
<style>
    @media print { .no-print { display:none; } body { margin:0; } }
    body { font-family: 'Segoe UI', 'Tajawal', Arial, sans-serif; direction:rtl; padding:15px; font-size:10px; color:#222; background:white; }
    .header-bar { background:#1a3a5c; color:white; text-align:center; padding:8px; border-radius:5px 5px 0 0; }
    .auth-stamp { border:3px solid #1a6b3c; color:#1a6b3c; display:inline-block; padding:4px 12px; border-radius:4px; font-size:11px; font-weight:bold; transform:rotate(-2deg); margin:4px 0; }
    .info-row { display:flex; justify-content:space-between; flex-wrap:wrap; gap:4px; font-size:9px; }
    table { width:100%; border-collapse:collapse; margin:10px 0; }
    th { background:#f2f2f2; border:1px solid #ddd; padding:5px; font-size:9px; }
    .total-row { background:#d4edda; font-weight:bold; }
    .sig-line { display:inline-block; width:130px; border-top:1px solid #333; padding-top:3px; font-size:8px; text-align:center; margin:0 15px; }
    .print-btn { display:block; margin:15px auto; padding:10px 30px; background:#1a3a5c; color:white; border:none; border-radius:6px; font-size:13px; cursor:pointer; }
</style>
</head>
<body>

<div style="border:1px solid #ccc;padding:12px;border-radius:5px;">

    <!-- Header -->
    <div class="header-bar">
        <div style="font-size:10px;">Goustave Roussy International Egypt</div>
        <div style="font-size:14px;font-weight:bold;">فاتورة مالية معتمدة — Authorized Financial Bill</div>
    </div>

    <!-- Logo + auth stamp -->
    <div style="display:flex;justify-content:space-between;align-items:center;background:#f8f9fa;padding:6px 10px;">
        <img src="${logoUrl}" style="height:45px;width:auto;object-fit:contain;">
        <div style="text-align:center;">
            <div class="auth-stamp">✅ مفوَّضة مالياً</div>
            <div style="font-size:7px;color:#666;margin-top:2px;">Financially Authorized</div>
        </div>
    </div>

    <!-- Order info -->
    <div style="background:#f5f5f5;padding:8px;margin:8px 0;border-radius:4px;font-size:9px;">
        <div class="info-row">
            <span><strong>رقم الأمر:</strong> ${_openOrder.order_number}</span>
            <span><strong>تاريخ الوصفة:</strong> ${_openOrder.order_date}</span>
            <span><strong>تاريخ التفويض:</strong> ${_openOrder.authorized_at ? new Date(_openOrder.authorized_at).toLocaleDateString('ar-EG') : '-'}</span>
            <span><strong>تاريخ الطباعة:</strong> ${printDate} ${printTime}</span>
        </div>
        <div class="info-row" style="margin-top:5px;">
            <span><strong>اسم المريض:</strong> ${patient.name || '-'}</span>
            <span><strong>الرقم القومي:</strong> ${patient.national_id || '-'}</span>
            <span><strong>رقم الملف:</strong> ${patient.patient_file_number || '-'}</span>
            <span><strong>الحالة المالية:</strong> ${patient.financial_state || '-'}</span>
        </div>
        <div class="info-row" style="margin-top:5px;">
            <span><strong>فوَّض بواسطة:</strong> ${authorizerName}</span>
            ${_openOrder.authorization_notes ? `<span><strong>ملاحظات التفويض:</strong> ${_openOrder.authorization_notes}</span>` : ''}
        </div>
    </div>

    <!-- Items -->
    <table>
        <thead>
            <tr>
                <th style="width:5%">#</th>
                <th style="width:38%;text-align:right;">الصنف</th>
                <th style="width:10%">الكمية</th>
                <th style="width:15%">السعر الأصلي</th>
                <th style="width:15%">السعر المعتمد</th>
                <th style="width:17%">الإجمالي</th>
            </tr>
        </thead>
        <tbody>${itemRows}</tbody>
        <tfoot>
            <tr class="total-row">
                <td colspan="5" style="border:1px solid #ddd;padding:6px;text-align:right;font-size:10px;">
                    <strong>إجمالي قيمة الفاتورة المعتمدة</strong>
                </td>
                <td style="border:1px solid #ddd;padding:6px;font-size:12px;text-align:center;background:#d4edda;">
                    <strong>${finalValue.toLocaleString()} ج.م</strong>
                </td>
            </tr>
        </tfoot>
    </table>

    <!-- Signatures -->
    <div style="display:flex;justify-content:space-around;align-items:flex-end;margin-top:30px;padding-top:10px;">
        <span class="sig-line">توقيع المسؤول المالي (RCM)<br>${authorizerName}</span>
        <span class="sig-line">توقيع الصيدلي / منفذ الأمر</span>
        <span class="sig-line">توقيع المريض / ولي الأمر</span>
    </div>

    <div style="text-align:center;font-size:7px;color:#aaa;margin-top:8px;border-top:1px dashed #ddd;padding-top:4px;">
        وثيقة مالية رسمية معتمدة — Official Authorized Financial Document | ${_openOrder.order_number}
    </div>
</div>

<button class="print-btn no-print" onclick="window.print()">🖨️ طباعة الفاتورة</button>

</body>
</html>`;

        const win = window.open('', '_blank', 'width=800,height=700');
        if (!win) { window.showToast('الرجاء السماح بالنوافذ المنبثقة', 'error'); return; }
        win.document.write(html);
        win.document.close();
        setTimeout(() => win.print(), 600);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // INIT
    // ─────────────────────────────────────────────────────────────────────────
    function init() {
        console.log('💳 Initializing RCM Authorization Module...');
        try {
            createSection();

            // Expose globals
            window.rcmLoadOrders      = rcmLoadOrders;
            window.rcmSwitchTab       = rcmSwitchTab;
            window.rcmOpenOrder       = rcmOpenOrder;
            window.rcmClosePanel      = rcmClosePanel;
            window.rcmUpdateItemPrice = rcmUpdateItemPrice;
            window.rcmRemoveItem      = rcmRemoveItem;
            window.rcmRestoreItem     = rcmRestoreItem;
            window.rcmAuthorize       = rcmAuthorize;
            window.rcmPrintBill       = rcmPrintBill;

            console.log('✅ RCM Authorization Module ready');
            window.rcmAuthReady = true;
        } catch(e) {
            console.error('❌ RCM Authorization Module failed:', e);
            window.rcmAuthReady = false;
        }
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();