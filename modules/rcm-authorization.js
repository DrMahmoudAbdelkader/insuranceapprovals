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

    const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
    const T_ADMISSIONS  = 'economy_daily_admissions';
    const T_PHYSICIANS  = 'economy_physicians';
    const T_FINCATS      = 'financial_categories';
    const T_NATIONALITIES = 'economy_nationalities';

    // A value is only worth resolving through a lookup table if it actually
    // looks like a bigint FK (economy_daily_admissions.nationality can be
    // EITHER a real economy_nationalities.id OR free-typed text, since that
    // combobox allows custom entries — financial_status is always an id).
    function looksLikeId(value) {
        return value != null && /^\d+$/.test(String(value).trim());
    }

    // Same admission-snapshot lookup physician-prescription.js does for the
    // pending-bill header — duplicated here (rather than imported) since
    // this is a separate, independently-loaded module, so the FINAL
    // authorized bill header carries the same inherited admission data
    // (name / national ID / MR code / DOB / age / treating physician /
    // referring physician / phone / nationality / financial status)
    // instead of just the bare patients-table row.
    function rcmCalcAge(birthDateIso) {
        if (!birthDateIso) return null;
        const dob = new Date(birthDateIso);
        if (isNaN(dob.getTime())) return null;
        const now = new Date();
        let age = now.getFullYear() - dob.getFullYear();
        const monthDiff = now.getMonth() - dob.getMonth();
        if (monthDiff < 0 || (monthDiff === 0 && now.getDate() < dob.getDate())) age--;
        return age >= 0 ? age : null;
    }

    async function rcmFetchAdmissionSnapshot(nationalId, headers) {
        if (!nationalId) return null;
        try {
            const admRes = await axios.get(
                `${SUPABASE_URL}/rest/v1/${T_ADMISSIONS}`
                + `?select=arabic_name,national_id,his_mr,local_patient_id,birth_date,phone,nationality,`
                + `physician_id,referring_physician_id,financial_status,admission_date`
                + `&national_id=eq.${encodeURIComponent(nationalId)}`
                + `&order=admission_date.desc&limit=1`,
                { headers }
            );
            const admission = admRes.data?.[0];
            if (!admission) return null;

            const physicianIds = [admission.physician_id, admission.referring_physician_id].filter(Boolean);
            let physicianNameById = {};
            if (physicianIds.length) {
                try {
                    const physRes = await axios.get(
                        `${SUPABASE_URL}/rest/v1/${T_PHYSICIANS}?select=id,full_name&id=in.(${physicianIds.join(',')})`,
                        { headers }
                    );
                    (physRes.data || []).forEach(p => { physicianNameById[p.id] = p.full_name; });
                } catch (e) { console.warn('rcmFetchAdmissionSnapshot: physician lookup failed', e); }
            }

            // financial_status is always stored as a financial_categories.id;
            // nationality is stored as an economy_nationalities.id ONLY when
            // picked from the list — free-typed values are already the plain
            // text and must be left alone rather than looked up.
            let financialStatusName = admission.financial_status;
            if (looksLikeId(admission.financial_status)) {
                try {
                    const finRes = await axios.get(
                        `${SUPABASE_URL}/rest/v1/${T_FINCATS}?select=category_name&id=eq.${encodeURIComponent(admission.financial_status)}`,
                        { headers }
                    );
                    financialStatusName = finRes.data?.[0]?.category_name || admission.financial_status;
                } catch (e) { console.warn('rcmFetchAdmissionSnapshot: financial_categories lookup failed', e); }
            }
            let nationalityName = admission.nationality;
            if (looksLikeId(admission.nationality)) {
                try {
                    const natRes = await axios.get(
                        `${SUPABASE_URL}/rest/v1/${T_NATIONALITIES}?select=name&id=eq.${encodeURIComponent(admission.nationality)}`,
                        { headers }
                    );
                    nationalityName = natRes.data?.[0]?.name || admission.nationality;
                } catch (e) { console.warn('rcmFetchAdmissionSnapshot: economy_nationalities lookup failed', e); }
            }

            return {
                name: admission.arabic_name,
                national_id: admission.national_id,
                mr_code: admission.his_mr || admission.local_patient_id,
                birth_date: admission.birth_date || null,
                age: rcmCalcAge(admission.birth_date),
                treating_physician_name: physicianNameById[admission.physician_id] || '-',
                referral_physician_name: physicianNameById[admission.referring_physician_id] || '-',
                phone: admission.phone,
                nationality: nationalityName,
                financial_status: financialStatusName,
                financial_status_id: looksLikeId(admission.financial_status) ? Number(admission.financial_status) : null,
            };
        } catch (e) {
            console.error('rcmFetchAdmissionSnapshot failed:', e);
            return null;
        }
    }

    // Local state for the open prescription being reviewed
    let _openOrder   = null;   // full order object
    let _openItems   = [];     // editable copy of items
    let _removedIds  = new Set(); // item IDs removed in this session

    // Isolated revenue-entry state for the RCM shortcut. This intentionally
    // reuses the same revenue_entries contract as revenue.js without changing
    // the standalone Revenue module or its existing save/edit flow.
    let _rcmRevenueGroups = {};
    let _rcmRevenueCategories = [];
    let _rcmRevenueDepartments = [];
    let _rcmRevenueAdmission = null;
    let _rcmRevenueSavedGroups = new Set();

    function rcmRevenueEscape(value) {
        return String(value ?? '').replace(/[&<>"']/g, ch => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        }[ch]));
    }

    function rcmRevenueGroup(item) {
        const raw = String(item.service_type || item.type_name || item.service_items?.service_type || item.service_items?.type_name || '').toLowerCase();
        if (raw.includes('دواء') || raw.includes('med')) return 'دواء';
        if (raw.includes('أشع') || raw.includes('rad')) return 'أشعة';
        if (raw.includes('تحليل') || raw.includes('lab')) return 'تحليل دم';
        return raw || 'غير محدد';
    }

    // The #rcmAuthPanel node's original parent inside #rcmAuthSection (the
    // standalone RCM tab used by RCM staff to browse ALL pending
    // prescriptions). Captured once, the first time the panel is placed
    // anywhere. Used to send the panel "home" whenever it's opened from
    // that standalone list, after it may have been embedded elsewhere.
    let _rcmPanelHome = null;

    // Physically relocates the (single, shared) #rcmAuthPanel DOM node —
    // preserving all its live event handlers/state — rather than cloning
    // it. Passing no target sends it back to its original home inside the
    // RCM tab. Passing a container embeds it there instead (used to embed
    // the panel directly inside the physician-prescription wizard's own
    // Step 3, so a physician can finish authorization without ever
    // leaving that page — see the 'rx:ready-for-authorization' listener
    // below).
    function rcmPlacePanel(targetContainer) {
        const panel = document.getElementById('rcmAuthPanel');
        if (!panel) return;
        if (!_rcmPanelHome) _rcmPanelHome = panel.parentElement;
        const dest = targetContainer || _rcmPanelHome;
        if (dest && panel.parentElement !== dest) {
            if (targetContainer) targetContainer.innerHTML = '';
            dest.appendChild(panel);
        }
    }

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

            <!-- Authorized-history date filter; ignored on pending tab -->
            <div id="rcmHistoryFilters" class="hidden flex flex-wrap items-end gap-3 mb-4 p-3 bg-blue-50 rounded-lg">
                <label class="text-sm">من تاريخ<input id="rcmHistoryFrom" type="date" class="block mt-1 p-2 border rounded"></label>
                <label class="text-sm">إلى تاريخ<input id="rcmHistoryTo" type="date" class="block mt-1 p-2 border rounded"></label>
                <button onclick="rcmLoadOrders()" class="bg-blue-600 text-white px-4 py-2 rounded">تطبيق</button>
                <button onclick="rcmClearHistoryFilters()" class="bg-gray-200 px-4 py-2 rounded">مسح</button>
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

            <!-- RCM-local economy revenue entry shortcut -->
            <div id="rcmRevenueEntryPanel" class="hidden mb-5 border border-teal-200 bg-teal-50 rounded-xl p-4">
                <div class="flex items-start justify-between gap-3 mb-3">
                    <div>
                        <h4 class="font-bold text-teal-800"><i class="ri-money-dollar-circle-line"></i> تسجيل إيرادات الوصفة</h4>
                        <p class="text-xs text-teal-700 mt-1">القيم التالية محسوبة من الأصناف بعد أي تعديل أو حذف. راجعها، ثم سجّل كل نوع خدمة من نفس نافذة المراجعة قبل التفويض.</p>
                    </div>
                    <span id="rcmRevenueAdmissionState" class="text-xs bg-white border border-teal-200 rounded px-2 py-1"></span>
                </div>
                <div id="rcmRevenueRows" class="space-y-2"></div>
                <div id="rcmRevenueStatus" class="mt-3 text-sm"></div>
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
        document.getElementById('rcmHistoryFilters')?.classList.toggle('hidden', tab !== 'history');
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

    function rcmClearHistoryFilters() {
        const from = document.getElementById('rcmHistoryFrom');
        const to = document.getElementById('rcmHistoryTo');
        if (from) from.value = '';
        if (to) to.value = '';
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
            const dateFilters = [];
            if (_currentTab === 'history') {
                const from = document.getElementById('rcmHistoryFrom')?.value;
                const to = document.getElementById('rcmHistoryTo')?.value;
                if (from) dateFilters.push(`order_date=gte.${encodeURIComponent(from)}`);
                if (to) dateFilters.push(`order_date=lte.${encodeURIComponent(to)}`);
            }

            const res = await axios.get(
                `${SUPABASE_URL}/rest/v1/prescription_orders`
                + `?select=*,patients(name,national_id,patient_file_number,financial_state)`
                + `&${statusFilter}${dateFilters.length ? '&' + dateFilters.join('&') : ''}&order=order_date.desc,created_at.desc`,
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
    async function rcmOpenOrder(orderId, embedTarget) {
        // No embedTarget → panel goes/stays in its home location (the
        // standalone RCM tab). This is what makes opening an order from
        // that tab's list correctly pull the panel back out of the
        // prescription wizard if it was left embedded there.
        rcmPlacePanel(embedTarget || null);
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
                // FIX (42703): service_items has no `service_type` column —
                // only `type_name`. That's exactly why rcmRevenueGroup()
                // already falls back through both item.service_items?.type_name
                // and item.service_items?.service_type; the latter can never
                // exist, so this embed was 400ing every single time an order
                // was opened. type_name alone is enough for that fallback.
                + `?select=*,service_items(item_name,public_price,type_name)`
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
            rcmPrepareRevenueEntry(isAuthorized);
            document.getElementById('rcmAuthPanel').scrollIntoView({ behavior: 'smooth' });

        } catch(e) {
            console.error('rcmOpenOrder error:', e);
            window.showToast('خطأ في تحميل الوصفة: ' + e.message, 'error');
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // RCM-LOCAL ECONOMY REVENUE ENTRY
    // ─────────────────────────────────────────────────────────────────────────
    function rcmRevenueProviderOptions(group) {
        const names = id => _rcmRevenueDepartments.find(d => Number(d.id) === Number(id))?.name_ar || `قسم ${id}`;
        if (group === 'دواء') {
            return [2, 13, 15].map(id => `<option value="${id}">${rcmRevenueEscape(names(id))}</option>`).join('');
        }
        const mapped = group === 'تحليل دم' ? 10 : group === 'أشعة' ? 11 : null;
        if (!mapped) return '<option value="">غير محدد</option>';
        return `<option value="${mapped}">${rcmRevenueEscape(names(mapped))}</option>`;
    }

    function rcmRevenueBuildGroups() {
        const groups = {};
        _openItems.forEach(item => {
            if (_removedIds.has(item.id)) return;
            const group = rcmRevenueGroup(item);
            const price = Number(item.rcm_public_price != null ? item.rcm_public_price : item.public_price || 0);
            groups[group] = (groups[group] || 0) + Number(item.quantity || 0) * price;
        });
        return groups;
    }

    function rcmRenderRevenueRows() {
        const panel = document.getElementById('rcmRevenueEntryPanel');
        const rows = document.getElementById('rcmRevenueRows');
        if (!panel || !rows || !_openOrder || _openOrder.status === 'authorized') {
            panel?.classList.add('hidden');
            return;
        }
        _rcmRevenueGroups = rcmRevenueBuildGroups();
        const groups = Object.entries(_rcmRevenueGroups);
        if (!groups.length) {
            panel.classList.add('hidden');
            return;
        }
        panel.classList.remove('hidden');
        const defaultCategory = _rcmRevenueAdmission?.financial_status_id || '';
        const categoryOptions = _rcmRevenueCategories.length
            ? _rcmRevenueCategories.map(c => `<option value="${c.id}" ${Number(c.id) === Number(defaultCategory) ? 'selected' : ''}>${rcmRevenueEscape(c.category_name)}</option>`).join('')
            : `<option value="${defaultCategory}">${rcmRevenueEscape(_openOrder.patients?.financial_state || 'الحالة المالية')}</option>`;
        const state = _rcmRevenueAdmission?.financial_status || _openOrder.patients?.financial_state || '-';
        const stateEl = document.getElementById('rcmRevenueAdmissionState');
        if (stateEl) stateEl.textContent = `الحالة المالية: ${state}`;
        rows.innerHTML = groups.map(([group, total]) => {
            const safeGroup = rcmRevenueEscape(group);
            const saved = _rcmRevenueSavedGroups.has(group);
            const isMedication = group === 'دواء';
            return `<div class="grid grid-cols-1 md:grid-cols-6 gap-2 items-center bg-white border rounded-lg p-2" data-rcm-revenue-group="${safeGroup}">
                <strong class="text-teal-800">${safeGroup}</strong>
                <input type="date" class="p-2 border rounded bg-gray-50" value="${rcmRevenueEscape(_openOrder.order_date)}" readonly>
                <input type="number" min="0" step="0.01" class="p-2 border rounded" data-rcm-revenue-value value="${Number(total).toFixed(2)}" ${saved ? 'disabled' : ''}>
                <select class="p-2 border rounded" data-rcm-revenue-category ${saved ? 'disabled' : ''}>${categoryOptions}</select>
                <select class="p-2 border rounded ${isMedication ? '' : 'bg-gray-100 text-gray-500'}" data-rcm-revenue-provider ${isMedication || !saved ? '' : 'disabled'} ${!isMedication ? 'disabled' : ''}>${rcmRevenueProviderOptions(group)}</select>
                <button class="bg-teal-600 text-white rounded px-3 py-2 disabled:opacity-40" data-rcm-revenue-save ${saved ? 'disabled' : ''} onclick="rcmSaveRevenueGroup('${safeGroup}')">${saved ? '✓ تم تسجيل الإيراد' : 'تسجيل الإيراد'}</button>
            </div>`;
        }).join('');
    }

    async function rcmPrepareRevenueEntry(isAuthorized) {
        _rcmRevenueSavedGroups = new Set();
        if (isAuthorized || !_openOrder) {
            document.getElementById('rcmRevenueEntryPanel')?.classList.add('hidden');
            return;
        }
        const headers = window.getHeaders ? window.getHeaders() : {};
        try {
            const nationalId = _openOrder.patients?.national_id;
            const [admission, categoryRes, departmentRes, savedRes] = await Promise.all([
                rcmFetchAdmissionSnapshot(nationalId, headers),
                axios.get(`${SUPABASE_URL}/rest/v1/${T_FINCATS}?select=id,category_name&is_active=eq.true&order=category_name`, { headers }),
                axios.get(`${SUPABASE_URL}/rest/v1/departments?select=id,name_ar`, { headers }),
                axios.get(`${SUPABASE_URL}/rest/v1/revenue_entries?select=service_type&economy_prescription_number=eq.${encodeURIComponent(_openOrder.order_number)}&patient_id=eq.${encodeURIComponent(_openOrder.patient_id)}&revenue_date=eq.${encodeURIComponent(_openOrder.order_date)}&department_id=eq.8&sub_department_id=eq.8`, { headers }),
            ]);
            _rcmRevenueAdmission = admission || {
                financial_status: _openOrder.patients?.financial_state || '-',
                financial_status_id: null,
            };
            _rcmRevenueCategories = categoryRes.data || [];
            _rcmRevenueDepartments = departmentRes.data || [];
            (savedRes.data || []).forEach(row => { if (row.service_type) _rcmRevenueSavedGroups.add(rcmRevenueGroup(row)); });
            rcmRenderRevenueRows();
        } catch (error) {
            console.error('RCM revenue shortcut preparation failed:', error);
            const status = document.getElementById('rcmRevenueStatus');
            if (status) status.innerHTML = '<span class="text-red-600">تعذر تجهيز تسجيل الإيرادات من بيانات الدخول.</span>';
        }
    }

    async function rcmSaveRevenueGroup(group) {
        if (!_openOrder || _rcmRevenueSavedGroups.has(group)) return;
        const row = document.querySelector(`[data-rcm-revenue-group="${CSS.escape(group)}"]`);
        if (!row) return;
        const value = Number(row.querySelector('[data-rcm-revenue-value]')?.value || 0);
        const financialCategoryId = Number(row.querySelector('[data-rcm-revenue-category]')?.value || 0);
        const providerId = Number(row.querySelector('[data-rcm-revenue-provider]')?.value || 0);
        if (!financialCategoryId) return window.showToast('الرجاء تحديد الفئة المالية للحالة', 'error');
        if (!providerId) return window.showToast('تعذر تحديد القسم المقدِّم للخدمة', 'error');
        if (value <= 0) return window.showToast('الرجاء إدخال قيمة صحيحة للإيراد', 'error');
        const button = row.querySelector('[data-rcm-revenue-save]');
        if (button) { button.disabled = true; button.textContent = 'جارٍ الحفظ...'; }
        try {
            const headers = window.getHeaders ? window.getHeaders() : {};
            const payload = {
                patient_id: Number(_openOrder.patient_id),
                revenue_date: _openOrder.order_date,
                financial_category_id: financialCategoryId,
                total_value: value,
                department_id: 8,
                sub_department_id: 8,
                providing_department_id: providerId,
                service_type: group,
                service_type_other: null,
                economy_prescription_number: _openOrder.order_number,
                notes: `تسجيل إيراد وصفة اقتصادية من شاشة التفويض — ${_openOrder.order_number}`,
                created_by: window.currentUser?.user?.id || null,
            };
            const response = await axios.post(`${SUPABASE_URL}/rest/v1/revenue_entries`, payload, { headers: { ...headers, Prefer: 'return=representation' } });
            _rcmRevenueSavedGroups.add(group);
            button?.removeAttribute('disabled');
            if (button) { button.disabled = true; button.textContent = '✓ تم تسجيل الإيراد'; }
            document.getElementById('rcmRevenueStatus').innerHTML = `<span class="text-emerald-700">تم تسجيل إيراد ${rcmRevenueEscape(group)} بقيمة ${value.toFixed(2)} ج.م.</span>`;
            window.dispatchEvent(new CustomEvent('revenue:entry-saved', { detail: { entryId: response.data?.[0]?.id || null, economyPrescriptionNumber: _openOrder.order_number, serviceType: group, totalValue: value } }));
            await rcmCheckRevenueCoverage();
        } catch (error) {
            console.error('RCM revenue entry save failed:', error);
            if (button) { button.disabled = false; button.textContent = 'تسجيل الإيراد'; }
            window.showToast('تعذر تسجيل الإيراد: ' + (error.response?.data?.message || error.message), 'error');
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
        if (_openOrder?.status !== 'authorized') rcmRenderRevenueRows();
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

    async function rcmCheckRevenueCoverage() {
        if (!_openOrder) return { ok: false, missing: ['الوصفة'] };
        const active = _openItems.filter(i => !_removedIds.has(i.id));
        const expected = {};
        active.forEach(item => {
            const group = rcmRevenueGroup(item);
            const price = item.rcm_public_price != null ? item.rcm_public_price : item.public_price;
            expected[group] = (expected[group] || 0) + Number(item.quantity || 0) * Number(price || 0);
        });
        const headers = window.getHeaders ? window.getHeaders() : {};
        // FIX: this used to branch on source_system ('HIS' → economy_prescription_number,
        // else → decree_number). But prescription-import-revenue.js now
        // ALWAYS links its revenue entries via economy_prescription_number
        // for every prescription created through that module — HIS-imported
        // or manually typed — and never writes the order number into
        // decree_number (that field is reserved for a genuine, separate
        // decree reference the user may optionally enter). Branching on
        // source_system therefore silently failed the coverage check for
        // every manually-entered (non-HIS) prescription. Always match on
        // economy_prescription_number here.
        const linkageFilter = `economy_prescription_number=eq.${encodeURIComponent(_openOrder.order_number)}`;
        const query = `${SUPABASE_URL}/rest/v1/revenue_entries?select=service_type,total_value,department_id,sub_department_id,patient_id,economy_prescription_number&${linkageFilter}&patient_id=eq.${encodeURIComponent(_openOrder.patient_id)}&revenue_date=eq.${encodeURIComponent(_openOrder.order_date)}`;
        const response = await axios.get(query, { headers });
        const actual = {};
        (response.data || []).forEach(entry => {
            // Cross-tracking rows are deliberately excluded; only the direct
            // revenue row counts toward authorization.
            if (entry.department_id != null && entry.sub_department_id != null && String(entry.department_id) !== String(entry.sub_department_id)) return;
            const group = rcmRevenueGroup(entry);
            actual[group] = (actual[group] || 0) + Number(entry.total_value || 0);
        });
        const missing = [];
        Object.entries(expected).forEach(([group, amount]) => {
            const received = actual[group] || 0;
            if (Math.abs(received - amount) > 0.01) {
                missing.push(`${group}: المطلوب ${amount.toFixed(2)} — المسجل ${received.toFixed(2)}`);
            }
        });
        return { ok: missing.length === 0, missing, expected, actual };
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

        try {
            const coverage = await rcmCheckRevenueCoverage();
            if (!coverage.ok) {
                window.showToast('لا يمكن التفويض قبل تسجيل الإيرادات المطابقة: ' + coverage.missing.join(' | '), 'error');
                return;
            }
        } catch (revenueError) {
            console.error('Revenue coverage check failed:', revenueError);
            window.showToast('تعذر التحقق من قيود الإيرادات. لم يتم التفويض.', 'error');
            return;
        }

        if (!confirm(`هل تريد تفويض الوصفة ${_openOrder.order_number} مالياً؟\nبعد التفويض لن يمكن تعديل هذه الوصفة.`)) return;

        const headers = window.getHeaders ? window.getHeaders() : {};
        const userId  = window.currentUser?.user?.id || null;
        const finalValue = rcmUpdateFinalTotal();
        const authNotes  = document.getElementById('rcmAuthNotes').value.trim();

        window.showToast('جاري حفظ التفويض...', 'info');

        try {
            // The database RPC applies item removals, RCM prices, revenue
            // revalidation, and authorization in one transaction.
            const itemUpdates = _openItems
                .filter(item => !_removedIds.has(item.id))
                .map(item => ({
                    id: item.id,
                    public_price: item.rcm_public_price != null ? item.rcm_public_price : item.public_price
                }));
            const rpcResponse = await axios.post(
                `${SUPABASE_URL}/rest/v1/rpc/authorize_prescription_atomic`,
                {
                    p_order_id: _openOrder.id,
                    p_authorization_notes: authNotes || null,
                    p_item_updates: itemUpdates,
                    p_removed_item_ids: Array.from(_removedIds)
                },
                { headers }
            );
            if (!rpcResponse.data) throw new Error('لم يتم إرجاع نتيجة التفويض من الخادم');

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
        const logoUrl    = 'https://mafonoitqwwztotgigjg.supabase.co/storage/v1/object/public/logos/logo.png';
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

        const patientRow = _openOrder.patients || {};
        const admission  = await rcmFetchAdmissionSnapshot(patientRow.national_id, headers);
        // Admission snapshot wins when present — falls back to the bare
        // patients-table row (name/national_id/patient_file_number/
        // financial_state) for patients with no saved admission yet.
        const patient = {
            name:              admission?.name || patientRow.name,
            national_id:       admission?.national_id || patientRow.national_id,
            mr_code:           admission?.mr_code || patientRow.patient_file_number,
            birth_date:        admission?.birth_date,
            age:               admission?.age,
            treating_physician: admission?.treating_physician_name,
            referral_physician: admission?.referral_physician_name,
            phone:             admission?.phone,
            nationality:       admission?.nationality,
            financial_state:   admission?.financial_status || patientRow.financial_state,
        };
        const activeItems = _openItems.filter(i => !_removedIds.has(i.id));
        const finalValue  = activeItems.reduce((s, i) => {
            const p = i.rcm_public_price != null ? i.rcm_public_price : i.public_price;
            return s + i.quantity * p;
        }, 0);

        // ── Group by service type — each group prints on its own page. ─────────
        // Mirrors rcmRevenueGroup()/revenueGroupFor() so a group here lines up
        // with the same service-type revenue entry that funded it.
        const groupOrder = ['دواء', 'أشعة', 'تحليل دم'];
        const groups = {};
        activeItems.forEach(item => {
            const label = rcmRevenueGroup(item);
            (groups[label] || (groups[label] = [])).push(item);
        });
        const orderedLabels = [
            ...groupOrder.filter(l => groups[l]),
            ...Object.keys(groups).filter(l => !groupOrder.includes(l)),
        ];

        // ── Providing department per group ──────────────────────────────────
        // The bill header used to just print the internal group label
        // ('تحليل دم' / 'دواء' / 'أشعة'), then (wrongly) the row's MAIN
        // department_id. Per the revenue_entries schema there is a
        // dedicated providing_department_id column for exactly this —
        // the actual SERVICE PROVIDING DEPARTMENT chosen when the revenue
        // entry was saved (for medication one of "صيدلية الداي كير" /
        // "صيدلية الخارجي" / "صيدلية الداخلي"; for scans "الأشعة" /
        // "الأشعة التداخلية"; for labs "المعمل"; etc). That's what must
        // drive the header, not department_id/sub_department_id. Falls
        // back to sub_department_id then department_id only for older rows
        // saved before providing_department_id existed.
        const deptByGroup = {};
        try {
            const [deptRes, revRes] = await Promise.all([
                axios.get(`${SUPABASE_URL}/rest/v1/departments?select=id,name_ar`, { headers }),
                axios.get(
                    `${SUPABASE_URL}/rest/v1/revenue_entries?select=service_type,department_id,sub_department_id,providing_department_id`
                    + `&economy_prescription_number=eq.${encodeURIComponent(_openOrder.order_number)}`
                    + `&patient_id=eq.${encodeURIComponent(_openOrder.patient_id)}`
                    + `&revenue_date=eq.${encodeURIComponent(_openOrder.order_date)}`,
                    { headers }
                ),
            ]);
            const deptNameById = {};
            (deptRes.data || []).forEach(d => { deptNameById[d.id] = d.name_ar; });
            (revRes.data || []).forEach(entry => {
                const group = rcmRevenueGroup(entry);
                const providingId = entry.providing_department_id ?? entry.sub_department_id ?? entry.department_id;
                if (providingId != null && deptNameById[providingId] && !deptByGroup[group]) {
                    deptByGroup[group] = deptNameById[providingId];
                }
            });
        } catch (e) {
            console.error('rcmPrintBill: providing-department lookup failed', e);
        }

        function buildItemRows(items) {
            return items.map((item, idx) => {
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
        }

        function buildPage(label, items, pageNum, pageCount) {
            const groupTotal = items.reduce((s, i) => {
                const p = i.rcm_public_price != null ? i.rcm_public_price : i.public_price;
                return s + i.quantity * p;
            }, 0);
            const deptName = deptByGroup[label] || label;
            return `
<div class="print-page">
    <div style="border:1px solid #ccc;padding:12px;border-radius:5px;">

        <!-- Header -->
        <div class="header-bar">
            <div style="font-size:10px;">Goustave Roussy International Egypt</div>
            <div style="font-size:14px;font-weight:bold;">فاتورة مالية معتمدة — Authorized Financial Bill</div>
            <div class="dept-banner">${deptName}</div>
            <div style="font-size:8px;margin-top:2px;opacity:0.85;">صفحة ${pageNum} من ${pageCount}</div>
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
                <span><strong>رقم الملف:</strong> ${patient.mr_code || '-'}</span>
                <span><strong>الحالة المالية:</strong> ${patient.financial_state || '-'}</span>
            </div>
            <div class="info-row" style="margin-top:5px;">
                <span><strong>تاريخ الميلاد:</strong> ${patient.birth_date || '-'}</span>
                <span><strong>السن:</strong> ${patient.age != null ? patient.age : '-'}</span>
                <span><strong>الجنسية:</strong> ${patient.nationality || '-'}</span>
                <span><strong>الهاتف:</strong> ${patient.phone || '-'}</span>
            </div>
            <div class="info-row" style="margin-top:5px;">
                <span><strong>الطبيب المعالج:</strong> ${patient.treating_physician || '-'}</span>
                <span><strong>الطبيب المحوِّل:</strong> ${patient.referral_physician || '-'}</span>
                <span><strong>فوَّض بواسطة:</strong> ${authorizerName}</span>
            </div>
            ${_openOrder.authorization_notes ? `<div class="info-row" style="margin-top:5px;"><span><strong>ملاحظات التفويض:</strong> ${_openOrder.authorization_notes}</span></div>` : ''}
        </div>

        <!-- Items for this service type only -->
        <table>
            <thead>
                <tr>
                    <th style="width:5%">#</th>
                    <th style="width:38%;text-align:right;">الصنف</th>
                    <th style="width:10%">الكمية</th>
                    <th style="width:15%">السعر</th>
                    <th style="width:15%">السعر النهائي</th>
                    <th style="width:17%">الإجمالي</th>
                </tr>
            </thead>
            <tbody>${buildItemRows(items)}</tbody>
            <tfoot>
                <tr class="total-row">
                    <td colspan="5" style="border:1px solid #ddd;padding:6px;text-align:right;font-size:10px;">
                        <strong>إجمالي الفاتورة</strong>
                    </td>
                    <td style="border:1px solid #ddd;padding:6px;font-size:12px;text-align:center;background:#d4edda;">
                        <strong>${groupTotal.toLocaleString()} ج.م</strong>
                    </td>
                </tr>
            </tfoot>
        </table>

        <!-- Signatures -->
        <div style="display:flex;justify-content:space-around;align-items:flex-end;margin-top:16px;padding-top:10px;">
            <span class="sig-line">توقيع المسؤول المالي (RCM)<br>${authorizerName}</span>
            <span class="sig-line">توقيع الصيدلي / منفذ الأمر</span>
            <span class="sig-line">توقيع المريض / ولي الأمر</span>
        </div>

        <div style="text-align:center;font-size:7px;color:#aaa;margin-top:8px;border-top:1px dashed #ddd;padding-top:4px;">
            وثيقة مالية رسمية معتمدة — Official Authorized Financial Document | ${_openOrder.order_number} — ${label}
        </div>
    </div>
</div>`;
        }

        const pages = orderedLabels
            .map((label, i) => buildPage(label, groups[label], i + 1, orderedLabels.length))
            .join('');

        const html = `<!DOCTYPE html>
<html dir="rtl">
<head>
<meta charset="UTF-8">
<title>فاتورة مالية معتمدة — ${_openOrder.order_number}</title>
<style>
    /* Tight page margins — the browser's own print margins on top of a
       full-height body were what pushed a short, single-group bill onto a
       near-empty second page. */
    @page { size: A4; margin: 8mm; }
    @media print {
        .no-print { display:none; }
        body { margin:0; padding:0; }
        /* Each service type prints on its own physical page — but only
           actually breaks when there IS a next group; a single-group bill
           (the common case) now has nothing here forcing a second page. */
        .print-page { page-break-after: always; }
        .print-page:last-child { page-break-after: auto; }
    }
    body { font-family: 'Segoe UI', 'Tajawal', Arial, sans-serif; direction:rtl; padding:15px; font-size:10px; color:#222; background:white; }
    .print-page:not(:last-child) { border-bottom: 2px dashed #ccc; margin-bottom: 15px; padding-bottom: 10px; }
    .header-bar { background:#1a3a5c; color:white; text-align:center; padding:8px; border-radius:5px 5px 0 0; }
    /* Providing-department banner — this is what tells whoever receives the
       printed bill which department (pharmacy / lab / radiology / ...) it's
       for, so it needs to be legible at a glance, not a small subtitle. */
    .dept-banner { font-size:16px; font-weight:800; margin-top:4px; letter-spacing:0.3px; }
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

${pages}

<button class="print-btn no-print" onclick="window.print()">🖨️ طباعة الفاتورة (${orderedLabels.length} صفحة/صفحات)</button>

</body>
</html>`;

        // In-page popup (same modal physician-prescription.js uses) instead
        // of a new browser tab — no pop-up blocker prompt, stays on this
        // page. Falls back to the old new-tab behavior only if that module
        // somehow hasn't loaded.
        if (window.rxOpenPrintPopup) {
            window.rxOpenPrintPopup(html, `فاتورة مالية معتمدة — ${_openOrder.order_number}`);
        } else {
            const win = window.open('', '_blank', 'width=800,height=700');
            if (!win) { window.showToast('الرجاء السماح بالنوافذ المنبثقة', 'error'); return; }
            win.document.write(html);
            win.document.close();
            setTimeout(() => win.print(), 600);
        }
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
            window.rcmSaveRevenueGroup = rcmSaveRevenueGroup;

            console.log('✅ RCM Authorization Module ready');
            window.rcmAuthReady = true;
        } catch(e) {
            console.error('❌ RCM Authorization Module failed:', e);
            window.rcmAuthReady = false;
        }
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();

    // ─────────────────────────────────────────────────────────────────────────
    // EMBEDDED HANDOFF FROM THE PRESCRIPTION WIZARD
    //
    // prescription-import-revenue.js dispatches 'rx:ready-for-authorization'
    // once revenue matching passes and the wizard moves to Step 3. Previously
    // nothing here listened for it, so the physician still had to leave the
    // prescription page and go find the same order again in the standalone
    // RCM tab to actually authorize it. This relocates the real #rcmAuthPanel
    // node into the wizard's #rxAuthorizationSlot and opens the order there
    // — same panel, same functions (rcmAuthorize/rcmPrintBill/etc. all keep
    // working unchanged), just physically inside the prescription page.
    // ─────────────────────────────────────────────────────────────────────────
    window.addEventListener('rx:ready-for-authorization', event => {
        const detail = event.detail || {};
        if (!detail.orderId) return;
        createSection(); // idempotent — guarantees #rcmAuthPanel exists even
                          // if the standalone RCM tab was never visited
        const slot = document.getElementById('rxAuthorizationSlot');
        rcmOpenOrder(detail.orderId, slot || undefined);
    });
})();