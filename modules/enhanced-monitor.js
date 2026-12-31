/**
 * Enhanced Monitor Module - Closed Decrees Monitoring with Multi-Item Support
 * OPTIMIZED: Batch user name fetching + batch item fetching + ROLE CACHING
 * All existing features preserved: search previous submissions, decree warnings, cart, etc.
 * PERMISSION: All users can view all submissions, edit restricted to admins/managers/owners
 */

(function() {
    console.log('🔧 Enhanced Monitor Module loading...');

    window.enhancedMonitorReady = false;

    let serviceTypes = [];
    let serviceItems = [];
    let filteredServiceItems = [];
    let patientSearchTimeout = null;
    let itemSearchTimeout = null;
    let editingOrderId = null;
    let cartItems = [];

    // ============ DISPENSING DATE (v-dispensing-date) ============
    // New entries must be dated on/after this day; the date can never be in the future
    // (the SMC submission script rejects future dispensing dates).
    const EM_DISPENSING_MIN_DATE = '2026-10-22';
    let emSessionDispensingDate = '';   // set once by the user, kept after each save
    let emEditOriginalDate = '';        // the date the order had when it was opened for edit

    function emTodayLocal() {
        const d = new Date();
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }
    function emFmtDate(iso) {
        if (!iso) return '—';
        const p = String(iso).slice(0, 10).split('-');
        return p.length === 3 ? `${p[2]}/${p[1]}/${p[0]}` : iso;
    }
    function emOnDispensingDateChange(v) {
        if (!editingOrderId) emSessionDispensingDate = v || '';
    }

    // ============ TABS / SORT / FILTER / SELECTION STATE (Pending vs Registered) ============
    let emLastLoadKey = '';          // filters of the last successful load (lets tab re-entry reuse the data)
    let emLastLoadAt = 0;
    let emAllOrders = [];            // full fetched dataset (both pending + registered/completed)
    let emCurrentTab = 'pending';    // 'pending' | 'registered'
    let emSortField = 'created_at';
    let emSortDir = 'desc';          // 'asc' | 'desc'
    let emStatusFilter = 'all';      // 'all' | 'open' | 'closed'  (pending tab only)
    let emSelectedIds = new Set();   // ids marked/checked by the user for bulk action
    let emViewAllCached = false;
    let emCurrentUserIdCached = null;

    // Cache for user names
    const userNameCache = new Map();

    // Cache for user role (5 minutes)
    let cachedUserRole = null;
    let cachedUserRoleTime = null;
    const ROLE_CACHE_DURATION = 5 * 60 * 1000; // 5 minutes

    // OPTIMIZED: Fetch multiple user names in a single API call
    async function fetchUserNamesBatch(userIds) {
        if (!userIds || userIds.length === 0) return {};

        // Remove duplicates
        const uniqueIds = [...new Set(userIds.filter(id => id))];
        if (uniqueIds.length === 0) return {};

        const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};

        try {
            // LOG/EGRESS FIX: only ask the server for names that are not cached yet
            const nameMap = {};
            const missingIds = [];
            uniqueIds.forEach(id => {
                if (userNameCache.has(id)) nameMap[id] = userNameCache.get(id);
                else missingIds.push(id);
            });
            if (!missingIds.length) return nameMap;   // everything cached: no request at all

            const response = await axios.get(
                `${SUPABASE_URL}/rest/v1/profiles?select=id,full_name&id=in.(${missingIds.join(',')})`,
                { headers: headers }
            );

            response.data.forEach(profile => {
                nameMap[profile.id] = profile.full_name || 'غير معروف';
                // Also update cache
                userNameCache.set(profile.id, profile.full_name || 'غير معروف');
            });

            // Fill in missing ones
            uniqueIds.forEach(id => {
                if (!nameMap[id]) {
                    nameMap[id] = 'غير معروف';
                    if (!userNameCache.has(id)) userNameCache.set(id, 'غير معروف');
                }
            });

            return nameMap;
        } catch(e) {
            console.error('Error fetching user names batch:', e);
            const fallback = {};
            uniqueIds.forEach(id => fallback[id] = 'غير معروف');
            return fallback;
        }
    }

    // Get user name by ID (with caching for any remaining individual lookups)
    async function getUserName(userId) {
        if (!userId) return 'غير معروف';

        // Check cache first
        if (userNameCache.has(userId)) {
            return userNameCache.get(userId);
        }

        const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};

        try {
            const response = await axios.get(
                `${SUPABASE_URL}/rest/v1/profiles?select=full_name&id=eq.${userId}`,
                { headers: headers }
            );
            let name = 'غير معروف';
            if (response.data && response.data.length > 0 && response.data[0].full_name) {
                name = response.data[0].full_name;
            }
            // Cache the result
            userNameCache.set(userId, name);
            return name;
        } catch(e) {
            console.warn('Could not get user name:', e);
            return 'غير معروف';
        }
    }

    // Create the enhanced monitor section
    function createEnhancedMonitorSection() {
        const mainContainer = document.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen');
        if (!mainContainer) return false;

        if (document.getElementById('enhancedMonitorSection')) return true;

        const monitorSection = document.createElement('div');
        monitorSection.id = 'enhancedMonitorSection';
        monitorSection.className = 'section hidden';
        monitorSection.innerHTML = `
            <div class="bg-white rounded-xl shadow p-6 mb-6">
                <div class="flex justify-between items-center mb-6">
                    <h2 class="text-2xl font-bold">تسجيل خدمات لقرار مغلق</h2>
                    <div id="emEditModeIndicator" class="hidden text-amber-600 bg-amber-50 px-3 py-1 rounded-lg text-sm">
                        <i class="ri-edit-line"></i> وضع التعديل
                    </div>
                </div>

                <!-- Search Existing Submissions -->
                <div class="bg-gray-50 rounded-lg p-4 mb-6">
                    <h3 class="font-bold mb-3">🔍 البحث عن خدمات مسجلة سابقاً</h3>
                    <div class="grid md:grid-cols-3 gap-3">
                        <div>
                            <label class="block text-sm font-medium mb-1">رقم القرار</label>
                            <input type="text" id="searchDecreeNumber" placeholder="أدخل رقم القرار" 
                                   class="w-full p-2 border rounded-lg">
                        </div>
                        <div>
                            <label class="block text-sm font-medium mb-1">المريض</label>
                            <input type="text" id="searchPatientName" placeholder="اسم المريض" 
                                   class="w-full p-2 border rounded-lg">
                        </div>
                        <div class="flex items-end">
                            <button onclick="searchExistingSubmissions()" class="bg-indigo-600 text-white w-full py-2 rounded-lg">
                                <i class="ri-search-line"></i> بحث
                            </button>
                        </div>
                    </div>
                    <div id="searchResults" class="mt-3 hidden">
                        <div class="text-sm text-gray-600 mb-2">النتائج:</div>
                        <div id="searchResultsList" class="max-h-40 overflow-y-auto"></div>
                    </div>
                </div>

                <!-- Main Form -->
                <div class="grid md:grid-cols-2 gap-6">
                    <!-- Patient Search -->
                    <div class="relative">
                        <label class="block text-sm font-medium mb-2">المريض *</label>
                        <input type="text" id="emPatientSearch" placeholder="ابحث بالاسم أو الرقم القومي أو رقم الملف" 
                               class="w-full p-3 border rounded-xl" autocomplete="off">
                        <input type="hidden" id="emPatientId">
                        <div id="emPatientDropdown" class="absolute z-50 w-full bg-white border rounded-xl shadow-lg max-h-60 overflow-y-auto hidden" style="top: 100%; left: 0; right: 0;"></div>
                    </div>

                    <!-- Decree Number -->
                    <div>
                        <label class="block text-sm font-medium mb-2">رقم القرار *</label>
                        <input type="text" id="emDecreeNumber" placeholder="مثال: 202536047230" 
                               class="w-full p-3 border rounded-xl" onblur="checkExistingServicesForDecree()">
                        <div id="existingServicesWarning" class="hidden mt-2 p-2 bg-yellow-50 border border-yellow-300 rounded-lg text-sm text-yellow-800">
                            <i class="ri-alert-line"></i> <span id="existingServicesMessage"></span>
                        </div>
                    </div>
                </div>

                <!-- Dispensing date: set once, applies to every service in the cart -->
                <div class="grid md:grid-cols-2 gap-6 mt-4">
                    <div>
                        <label class="block text-sm font-medium mb-2">تاريخ الصرف *</label>
                        <input type="date" id="emDispensingDate" max="${emTodayLocal()}"
                               class="w-full p-3 border rounded-xl" onchange="emOnDispensingDateChange(this.value)">
                        <div class="text-xs text-gray-500 mt-1">يُطبَّق على كل الخدمات في السلة، ويبقى محفوظاً بعد الحفظ لتسجيل قرارات أخرى بنفس التاريخ (من ${EM_DISPENSING_MIN_DATE.split('-').reverse().join('/')} فصاعداً)</div>
                    </div>
                </div>

                <!-- Cart Section -->
                <div class="mt-6 border rounded-xl p-4 bg-gray-50">
                    <h3 class="font-bold mb-3">🛒 سلة الخدمات</h3>

                    <!-- Add Item Form -->
                    <div class="grid md:grid-cols-5 gap-3 mb-4">
                        <div>
                            <label class="block text-sm font-medium mb-1">نوع الخدمة</label>
                            <select id="cartServiceType" class="w-full p-2 border rounded-lg" onchange="filterCartServiceItems()">
                                <option value="">اختر نوع الخدمة</option>
                            </select>
                        </div>
                        <div class="relative">
                            <label class="block text-sm font-medium mb-1">الخدمة</label>
                            <input type="text" id="cartServiceItemSearch" 
                                   placeholder="ابحث عن الخدمة..." 
                                   class="w-full p-2 border rounded-lg" 
                                   autocomplete="off"
                                   onkeyup="filterCartServiceItemsBySearch()"
                                   onfocus="showCartServiceItemsDropdown()">
                            <div id="cartServiceItemDropdown" class="absolute z-50 w-full bg-white border rounded-lg shadow-lg max-h-40 overflow-y-auto hidden"></div>
                            <input type="hidden" id="cartSelectedServiceItemId">
                        </div>
                        <div>
                            <label class="block text-sm font-medium mb-1">الكمية</label>
                            <input type="number" id="emCartQuantity" class="w-full p-2 border rounded-lg" value="1" min="1" step="1">
                        </div>
                        <div>
                            <label class="block text-sm font-medium mb-1">سعر الوحدة (ج.م)</label>
                            <input type="number" id="cartUnitPrice" class="w-full p-2 border rounded-lg" value="0" min="0" step="0.01">
                        </div>
                        <div class="flex items-end">
                            <button onclick="emAddItemToCart()" class="bg-emerald-600 text-white w-full py-2 rounded-lg">
                                <i class="ri-add-line"></i> إضافة
                            </button>
                        </div>
                    </div>

                    <!-- Cart Items Table -->
                    <div class="overflow-x-auto max-h-60 overflow-y-auto">
                        <table class="w-full text-sm border">
                            <thead class="bg-gray-100 sticky top-0">
                                <tr>
                                    <th class="p-2 border">الخدمة</th>
                                    <th class="p-2 border">النوع</th>
                                    <th class="p-2 border">الكمية</th>
                                    <th class="p-2 border">سعر الوحدة</th>
                                    <th class="p-2 border">الإجمالي</th>
                                    <th class="p-2 border"></th>
                                </tr>
                            </thead>
                            <tbody id="emCartItemsBody">
                                <tr><td colspan="6" class="text-center text-gray-400 py-4">لا توجد خدمات مضافة</td></tr>
                            </tbody>
                            <tfoot class="bg-gray-50">
                                <tr class="font-bold">
                                    <td colspan="4" class="p-2 border text-left">الإجمالي الكلي</td>
                                    <td id="cartGrandTotal" class="p-2 border">0 ج.م</td>
                                    <td class="p-2 border">
                                        <button onclick="emClearCart()" class="text-red-500 text-sm">
                                            <i class="ri-delete-bin-line"></i> تفريغ
                                        </button>
                                    </td>
                                </tr>
                            </tfoot>
                        </table>
                    </div>
                </div>

                <!-- Notes -->
                <div class="mt-4">
                    <label class="block text-sm font-medium mb-2">ملاحظات إضافية</label>
                    <textarea id="emMonitorNotes" rows="2" class="w-full p-3 border rounded-xl" 
                              placeholder="أي ملاحظات إضافية..."></textarea>
                </div>

                <div class="flex gap-3 mt-6">
                    <button onclick="savePendingDecreeEnhanced()" id="saveMonitorBtn" class="bg-amber-600 text-white px-6 py-3 rounded-xl hover:bg-amber-700">
                        <i class="ri-save-line"></i> تسجيل الخدمات للمتابعة
                    </button>
                    <button onclick="clearMonitorFormEnhanced()" id="cancelMonitorBtn" class="bg-gray-300 text-gray-700 px-6 py-3 rounded-xl hover:bg-gray-400">
                        <i class="ri-refresh-line"></i> مسح
                    </button>
                </div>
            </div>

            <!-- Pending Decrees List -->
            <div class="bg-white rounded-xl shadow overflow-hidden">
                <div class="p-4 border-b bg-gray-50">
                    <div class="flex flex-wrap justify-between items-center gap-3">
                        <h3 class="font-bold text-lg">الخدمات المسجلة لقرارات مغلقة</h3>
                        <div class="flex flex-wrap items-center gap-2">
                            <div class="flex items-center gap-1">
                                <label class="text-xs text-gray-500 whitespace-nowrap">عدد النتائج:</label>
                                <select id="enhancedDecreePageSize" class="p-1.5 border rounded-lg text-sm" onchange="loadPendingDecreesEnhanced()">
                                    <option value="10">آخر 10</option>
                                    <option value="25">آخر 25</option>
                                    <option value="50">آخر 50</option>
                                    <option value="all">الكل</option>
                                </select>
                            </div>
                            <div class="flex items-center gap-1">
                                <label class="text-xs text-gray-500 whitespace-nowrap">صرف من:</label>
                                <input type="date" id="enhancedDecreeFilterFrom" class="p-1.5 border rounded-lg text-sm">
                            </div>
                            <div class="flex items-center gap-1">
                                <label class="text-xs text-gray-500 whitespace-nowrap">صرف إلى:</label>
                                <input type="date" id="enhancedDecreeFilterTo" class="p-1.5 border rounded-lg text-sm">
                            </div>
                            <div class="flex items-center gap-1">
                                <input type="text" id="enhancedDecreeSearch" dir="auto" autocomplete="off"
                                    placeholder="بحث: رقم القرار / الرقم القومي / اسم المريض"
                                    class="p-1.5 border rounded-lg text-sm w-64"
                                    oninput="emOnSearchInput()" onkeydown="if(event.key==='Enter'){emRunSearchNow();}">
                                <button onclick="emClearSearch()" title="مسح البحث" class="text-gray-400 hover:text-gray-600 px-1"><i class="ri-close-circle-line"></i></button>
                            </div>
                            <div class="flex items-center gap-1">
                                <label class="text-xs text-gray-500 whitespace-nowrap">المستخدم:</label>
                                <select id="enhancedDecreeUserFilter" class="p-1.5 border rounded-lg text-sm" onchange="renderEnhancedDecreesTable()">
                                    <option value="">كل المستخدمين</option>
                                </select>
                            </div>
                            <button onclick="loadPendingDecreesEnhanced()" class="bg-indigo-600 text-white px-3 py-1.5 rounded-lg text-sm hover:bg-indigo-700 flex items-center gap-1">
                                <i class="ri-search-line"></i> بحث
                            </button>
                            <button onclick="exportEnhancedDecreesToExcel()" class="bg-emerald-600 text-white px-3 py-1.5 rounded-lg text-sm hover:bg-emerald-700 flex items-center gap-1">
                                <i class="ri-file-excel-line"></i> تصدير Excel
                            </button>
                            <button onclick="loadPendingDecreesEnhanced(true)" class="text-gray-500 hover:text-gray-700 px-2 py-1.5 rounded-lg text-sm border hover:bg-gray-100 flex items-center gap-1">
                                <i class="ri-refresh-line"></i> إعادة تعيين
                            </button>
                        </div>
                    </div>
                </div>

                <!-- Tabs: Pending (still needs submission) vs Registered (already submitted at SMC) -->
                <div class="flex border-b bg-gray-50 px-4">
                    <button onclick="switchEnhancedDecreeTab('pending')" id="emTabBtnPending"
                            class="px-4 py-2.5 text-sm font-semibold border-b-2 -mb-px transition-colors">
                        <i class="ri-time-line"></i> قيد الانتظار (لم تُسجل بعد)
                        <span id="emTabPendingCount" class="ml-1 bg-amber-100 text-amber-800 rounded-full px-2 py-0.5 text-xs">0</span>
                    </button>
                    <button onclick="switchEnhancedDecreeTab('registered')" id="emTabBtnRegistered"
                            class="px-4 py-2.5 text-sm font-semibold border-b-2 -mb-px transition-colors">
                        <i class="ri-check-double-line"></i> تم التسجيل (مُسجلة على SMC)
                        <span id="emTabRegisteredCount" class="ml-1 bg-emerald-100 text-emerald-800 rounded-full px-2 py-0.5 text-xs">0</span>
                    </button>
                </div>

                <div id="pendingDecreesListEnhanced" class="p-4">
                    <div class="text-center text-gray-400 py-8">جاري التحميل...</div>
                </div>
            </div>
        `;

        mainContainer.appendChild(monitorSection);
        console.log('✅ Enhanced Monitor section created');

        addSidebarButton();

        return true;
    }

    function addSidebarButton() {
        if (document.querySelector('button[data-module="enhancedMonitorSection"]')) return true;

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

        const button = document.createElement('button');
        button.setAttribute('data-module', 'enhancedMonitorSection');
        button.className = 'sidebar-btn w-full text-right p-3 rounded-lg hover:bg-gray-100 flex items-center justify-between';
        button.innerHTML = `<span>متابعة القرارات المغلقة</span><i class="ri-eye-line"></i>`;
        button.onclick = () => {
            document.querySelectorAll('.section').forEach(sec => sec.classList.add('hidden'));
            const section = document.getElementById('enhancedMonitorSection');
            if (section) {
                section.classList.remove('hidden');
                cancelEdit();
                loadPendingDecreesEnhanced(false, { reuseMs: 120000 });
            }
            document.querySelectorAll('.sidebar-btn').forEach(btn => btn.classList.remove('bg-gray-100'));
            button.classList.add('bg-gray-100');
        };
        sidebar.appendChild(button);
        console.log('✅ Enhanced Monitor sidebar button added');
        return true;
    }

    // ============ HELPER FUNCTIONS ============

    function escapeHtml(text) {
        if (!text) return '';
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }

    function getCurrentUserId() {
        if (window.currentUser && window.currentUser.user && window.currentUser.user.id) {
            return window.currentUser.user.id;
        }
        const accessToken = localStorage.getItem('access_token');
        if (accessToken) {
            try {
                const payload = JSON.parse(atob(accessToken.split('.')[1]));
                if (payload.sub) return payload.sub;
            } catch(e) {}
        }
        return null;
    }

    // OPTIMIZED: canViewAllData with caching (5 minutes)
    async function canViewAllData() {
        // Check cache first
        if (cachedUserRole && cachedUserRoleTime && (Date.now() - cachedUserRoleTime < ROLE_CACHE_DURATION)) {
            const role = cachedUserRole;
            return role === 'admin' || role === 'manager';
        }

        const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        const userId = getCurrentUserId();
        if (!userId) return false;

        try {
            if (window.currentUserProfile && window.currentUserProfile.role) {
                const role = window.currentUserProfile.role;
                cachedUserRole = role;
                cachedUserRoleTime = Date.now();
                return role === 'admin' || role === 'manager';
            }
            const response = await axios.get(
                `${SUPABASE_URL}/rest/v1/profiles?select=role&id=eq.${userId}`,
                { headers: headers }
            );
            if (response.data && response.data.length > 0) {
                const role = response.data[0].role;
                cachedUserRole = role;
                cachedUserRoleTime = Date.now();
                return role === 'admin' || role === 'manager';
            }
        } catch(e) {
            console.error('Error checking role:', e);
        }
        return false;
    }

    // ============ PATIENT SEARCH - SERVER-SIDE (WORKING) ============

    async function searchPatientsForMonitor() {
        const searchTerm = document.getElementById('emPatientSearch').value.trim();
        const dropdown = document.getElementById('emPatientDropdown');

        console.log('🔍 Search triggered for:', searchTerm);

        if (searchTerm.length < 2) {
            dropdown.classList.add('hidden');
            return;
        }

        const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};

        // Clear previous timeout
        if (patientSearchTimeout) clearTimeout(patientSearchTimeout);

        // Debounce the search - wait 400ms after user stops typing
        patientSearchTimeout = setTimeout(async () => {
            try {
                console.log('🚀 Making API call for:', searchTerm);

                // Server-side search using Supabase REST API with ilike operators
                const response = await axios.get(
                    `${SUPABASE_URL}/rest/v1/patients?select=id,name,national_id,patient_file_number&or=(name.ilike.%25${encodeURIComponent(searchTerm)}%25,national_id.ilike.%25${encodeURIComponent(searchTerm)}%25,patient_file_number.ilike.%25${encodeURIComponent(searchTerm)}%25)&limit=50&order=name.asc`,
                    { headers: headers }
                );

                const results = response.data;
                console.log(`✅ API returned ${results.length} patients`);

                if (results.length > 0) {
                    dropdown.innerHTML = results.map(p => `
                        <div class="dropdown-item p-3 border-b cursor-pointer hover:bg-gray-100" 
                             onclick="selectPatientForMonitor(${p.id}, '${escapeHtml(p.name || '').replace(/'/g, "\\'")}', '${escapeHtml(p.national_id || '')}')">
                            <div class="font-semibold">${escapeHtml(p.name)}</div>
                            <div class="text-sm text-gray-600">📄 ${escapeHtml(p.national_id || 'لا يوجد')} ${p.patient_file_number ? '| ملف: ' + escapeHtml(p.patient_file_number) : ''}</div>
                        </div>
                    `).join('');
                    dropdown.classList.remove('hidden');
                } else {
                    dropdown.innerHTML = '<div class="dropdown-item p-3 text-gray-500">❌ لا توجد نتائج تطابق البحث</div>';
                    dropdown.classList.remove('hidden');
                }
            } catch(e) {
                console.error('❌ Patient search error:', e);
                dropdown.innerHTML = '<div class="dropdown-item p-3 text-red-500">⚠️ خطأ في البحث: ' + (e.message || 'unknown') + '</div>';
                dropdown.classList.remove('hidden');
            }
        }, 400);
    }

    function selectPatientForMonitor(id, name, nationalId) {
        console.log('✅ Patient selected:', name);
        document.getElementById('emPatientSearch').value = `${name} (${nationalId})`;
        document.getElementById('emPatientId').value = id;
        document.getElementById('emPatientDropdown').classList.add('hidden');
        // Re-check existing services after patient selection
        checkExistingServicesForDecree();
    }

    // ============ CHECK EXISTING SERVICES ============

    async function checkExistingServicesForDecree() {
        const decreeNumber = document.getElementById('emDecreeNumber').value.trim();
        const patientId = document.getElementById('emPatientId').value;

        if (!decreeNumber) {
            document.getElementById('existingServicesWarning').classList.add('hidden');
            return;
        }

        const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};

        try {
            let query = `${SUPABASE_URL}/rest/v1/pending_decree_orders?select=id,decree_number,patient_id,status,items:pending_decree_items(*),patients(name)&decree_number=eq.${decreeNumber}&status=neq.completed`;

            const response = await axios.get(query, { headers: headers });
            const orders = response.data;

            if (orders.length > 0) {
                let totalValue = 0;
                let itemCount = 0;
                let orderDetails = [];

                for (const order of orders) {
                    if (order.items) {
                        for (const item of order.items) {
                            totalValue += item.total_value;
                            itemCount++;
                            orderDetails.push({
                                patientName: order.patients?.name,
                                itemName: item.service_item_name,
                                value: item.total_value
                            });
                        }
                    }
                }

                const warningDiv = document.getElementById('existingServicesWarning');
                const messageSpan = document.getElementById('existingServicesMessage');

                if (orderDetails.length > 0) {
                    let detailsHtml = `<div class="font-semibold">⚠️ يوجد ${orderDetails.length} خدمة مسجلة سابقاً على هذا القرار:</div>`;
                    detailsHtml += `<ul class="mt-1 list-disc pr-5">`;
                    for (const detail of orderDetails) {
                        detailsHtml += `<li>${escapeHtml(detail.patientName)} - ${escapeHtml(detail.itemName)} (${detail.value.toLocaleString()} ج.م)</li>`;
                    }
                    detailsHtml += `</ul>`;
                    detailsHtml += `<div class="mt-2 text-red-600 font-semibold">إجمالي القيمة المسجلة سابقاً: ${totalValue.toLocaleString()} ج.م</div>`;
                    detailsHtml += `<div class="mt-1 text-amber-700">يرجى التأكد من أن رصيد القرار يغطي هذه القيمة بالإضافة إلى قيمة الخدمات الجديدة.</div>`;

                    messageSpan.innerHTML = detailsHtml;
                    warningDiv.classList.remove('hidden');
                } else {
                    warningDiv.classList.add('hidden');
                }
            } else {
                document.getElementById('existingServicesWarning').classList.add('hidden');
            }
        } catch(e) {
            console.error('Error checking existing services:', e);
        }
    }

    async function searchExistingSubmissions() {
        const decreeNumber = document.getElementById('searchDecreeNumber').value.trim();
        const patientName = document.getElementById('searchPatientName').value.trim();

        if (!decreeNumber && !patientName) {
            window.showToast('الرجاء إدخال رقم القرار أو اسم المريض للبحث', 'error');
            return;
        }

        const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        const viewAll = await canViewAllData();
        const userId = getCurrentUserId();

        try {
            let query = `${SUPABASE_URL}/rest/v1/pending_decree_orders?select=*,patients(name,national_id),items:pending_decree_items(*)&status=neq.completed&order=created_at.desc`;

            if (decreeNumber) {
                query += `&decree_number=ilike.%25${encodeURIComponent(decreeNumber)}%25`;
            }

            const response = await axios.get(query, { headers: headers });
            let orders = response.data;

            // Filter by patient name client-side
            if (patientName) {
                orders = orders.filter(o => o.patients?.name?.toLowerCase().includes(patientName.toLowerCase()));
            }

            // All users can VIEW all decree submissions for reference
            // (edit/modify is restricted in the main list below)

            const resultsDiv = document.getElementById('searchResults');
            const resultsList = document.getElementById('searchResultsList');

            if (orders.length === 0) {
                resultsList.innerHTML = '<div class="text-gray-500 p-2">لا توجد نتائج</div>';
                resultsDiv.classList.remove('hidden');
                return;
            }

            // Always batch-fetch user names so every user can see who made each submission
            let userNames = {};
            if (orders.length > 0) {
                const userIds = orders.map(o => o.created_by).filter(id => id);
                if (userIds.length > 0) {
                    userNames = await fetchUserNamesBatch(userIds);
                }
            }

            let totalValue = 0;
            let totalItems = 0;

            resultsList.innerHTML = orders.map(order => {
                const orderTotal = order.items?.reduce((sum, i) => sum + i.total_value, 0) || 0;
                totalValue += orderTotal;
                totalItems += order.items?.length || 0;
                const createdByName = userNames[order.created_by] || 'غير معروف';
                const isOwnOrder = order.created_by === userId;
                return `
                    <div class="border rounded-lg p-2 mb-2 bg-white">
                        <div class="flex justify-between items-center">
                            <div>
                                <span class="font-bold">${escapeHtml(order.patients?.name)}</span>
                                <span class="text-gray-600 text-sm mr-2">قرار: ${escapeHtml(order.decree_number)}</span>
                            </div>
                            <span class="text-amber-600 font-bold">${orderTotal.toLocaleString()} ج.م</span>
                        </div>
                        <div class="text-sm text-gray-500 mt-1">
                            ${order.items?.map(i => `• ${escapeHtml(i.service_item_name)} (${i.quantity} × ${i.unit_price.toLocaleString()}) = ${i.total_value.toLocaleString()} ج.م`).join('<br>') || 'لا توجد خدمات'}
                        </div>
                        <div class="text-xs text-gray-400 mt-1">تاريخ التسجيل: ${new Date(order.created_at).toLocaleDateString('ar-EG')} — تاريخ الصرف: ${emFmtDate(order.dispensing_date)}</div>
                        <div class="text-xs text-gray-400">تم بواسطة: ${escapeHtml(createdByName)}</div>
                    </div>
                `;
            }).join('');

            resultsDiv.classList.remove('hidden');

            const summaryHtml = `<div class="bg-blue-50 p-2 rounded mt-2 text-sm">📊 إجمالي ${totalItems} خدمة بقيمة ${totalValue.toLocaleString()} ج.م</div>`;
            resultsList.insertAdjacentHTML('beforeend', summaryHtml);

        } catch(e) {
            console.error('Search error:', e);
            window.showToast('خطأ في البحث', 'error');
        }
    }

    // ============ LOAD SERVICE DATA ============

    async function loadServiceData() {
        const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};

        // EGRESS FIX: this catalogue was re-downloaded in full (service_types +
        // every active service_items_backup row) on every page load for every
        // user. It changes rarely, so go through the app's shared reference-data
        // cache (same helper dashboard.js uses) with a 6-hour TTL. Falls back to
        // the old direct fetch if the helper isn't available.
        const cached = (key, fetchFn, ttl) =>
            (typeof window.getCachedReferenceData === 'function')
                ? window.getCachedReferenceData(key, fetchFn, ttl)
                : fetchFn();
        const SIX_HOURS = 6 * 60 * 60 * 1000;

        try {
            serviceTypes = await cached('em_service_types', async () => {
                const typesRes = await axios.get(`${SUPABASE_URL}/rest/v1/service_types?select=id,type_name&order=type_name.asc`, { headers });
                return typesRes.data || [];
            }, SIX_HOURS);

            const typeSelect = document.getElementById('cartServiceType');
            if (typeSelect) {
                typeSelect.innerHTML = '<option value="">اختر نوع الخدمة</option>' + 
                    serviceTypes.map(t => `<option value="${t.id}">${t.type_name === 'medications' ? 'أدوية' : 
                                                                      t.type_name === 'labs' ? 'تحاليل' :
                                                                      t.type_name === 'scans' ? 'أشعة' :
                                                                      t.type_name === 'consumables' ? 'مستهلكات' : t.type_name}</option>`).join('');
            }

            serviceItems = await cached('em_service_items_backup_active', async () => {
                // Paginated fetch to bypass Supabase 1000-row cap
                const PAGE = 900;
                let allItems = [], offset = 0;
                while (true) {
                    const chunk = await axios.get(
                        `${SUPABASE_URL}/rest/v1/service_items_backup?select=id,item_name,type_id,cost_percentage&is_active=eq.true&order=id.asc&limit=${PAGE}&offset=${offset}`,
                        { headers }
                    );
                    const rows = chunk.data || [];
                    allItems = allItems.concat(rows);
                    if (rows.length < PAGE) break;
                    offset += PAGE;
                }
                return allItems;
            }, SIX_HOURS);

            console.log(`Loaded ${serviceTypes.length} types and ${serviceItems.length} items`);
        } catch(e) {
            console.error('Error loading service data:', e);
        }
    }

    // ============ CART FUNCTIONS ============

    function filterCartServiceItems() {
        const typeId = document.getElementById('cartServiceType').value;
        if (!typeId) {
            filteredServiceItems = [];
            return;
        }
        filteredServiceItems = serviceItems.filter(item => String(item.type_id) === String(typeId));
        showCartServiceItemsDropdown();
    }

    function filterCartServiceItemsBySearch() {
        const searchTerm = document.getElementById('cartServiceItemSearch').value.trim();
        const typeId = document.getElementById('cartServiceType').value;

        if (itemSearchTimeout) clearTimeout(itemSearchTimeout);

        itemSearchTimeout = setTimeout(() => {
            let filtered = serviceItems;
            if (typeId) filtered = filtered.filter(item => item.type_id == typeId);
            if (searchTerm.length >= 2) {
                filtered = filtered.filter(item => 
                    item.item_name.toLowerCase().includes(searchTerm.toLowerCase())
                );
            }
            filteredServiceItems = filtered;
            showCartServiceItemsDropdown();
        }, 300);
    }

    function showCartServiceItemsDropdown() {
        const dropdown = document.getElementById('cartServiceItemDropdown');
        if (filteredServiceItems.length === 0) {
            dropdown.innerHTML = '<div class="dropdown-item p-2 text-gray-500">لا توجد خدمات</div>';
            dropdown.classList.remove('hidden');
            return;
        }
        dropdown.innerHTML = filteredServiceItems.map(item => `
            <div class="dropdown-item p-2 border-b cursor-pointer hover:bg-gray-100" 
                 onclick="selectCartServiceItem('${item.id}', '${escapeHtml(item.item_name).replace(/'/g, "\\'")}')">
                <div class="font-semibold">${escapeHtml(item.item_name)}</div>
                <div class="text-xs text-gray-500">${serviceTypes.find(t => t.id == item.type_id)?.type_name || ''}</div>
            </div>
        `).join('');
        dropdown.classList.remove('hidden');
    }

    function selectCartServiceItem(id, name) {
        document.getElementById('cartServiceItemSearch').value = name;
        document.getElementById('cartSelectedServiceItemId').value = id;
        document.getElementById('cartServiceItemDropdown').classList.add('hidden');

        // NOTE: service_items_backup has no reliable price data (cost_percentage
        // is not populated for it), so unlike the old service_items-backed
        // lookup, the unit price is intentionally left as-is here — always
        // entered manually and validated (> 0) on add to cart.
        const priceInput = document.getElementById('cartUnitPrice');
        if (priceInput) {
            priceInput.value = '';
        }
    }

    function emAddItemToCart() {
        const serviceItemId = document.getElementById('cartSelectedServiceItemId').value;
        const serviceName = document.getElementById('cartServiceItemSearch').value;
        const serviceTypeId = document.getElementById('cartServiceType').value;
        const quantity = parseFloat(document.getElementById('emCartQuantity').value) || 1;
        const unitPrice = parseFloat(document.getElementById('cartUnitPrice').value) || 0;

        if (!serviceItemId) {
            window.showToast('الرجاء اختيار خدمة', 'error');
            return;
        }
        if (quantity <= 0) {
            window.showToast('الكمية يجب أن تكون أكبر من صفر', 'error');
            return;
        }
        if (unitPrice <= 0) {
            window.showToast('سعر الوحدة يجب أن يكون أكبر من صفر', 'error');
            return;
        }

        const typeName = serviceTypes.find(t => t.id == serviceTypeId)?.type_name || 'أخرى';
        const total = quantity * unitPrice;

        cartItems.push({
            service_item_id: parseInt(serviceItemId),
            service_item_name: serviceName,
            service_type_id: parseInt(serviceTypeId),
            service_type_name: typeName,
            quantity: quantity,
            unit_price: unitPrice,
            total_value: total
        });

        renderCartTable();

        document.getElementById('cartServiceItemSearch').value = '';
        document.getElementById('cartSelectedServiceItemId').value = '';
        document.getElementById('emCartQuantity').value = '1';
        document.getElementById('cartUnitPrice').value = '';

        window.showToast('تم إضافة الخدمة', 'success');
    }

    function renderCartTable() {
        const tbody = document.getElementById('emCartItemsBody');
        let grandTotal = 0;

        if (cartItems.length === 0) {
            tbody.innerHTML = '<tr><td colspan="6" class="text-center text-gray-400 py-4">لا توجد خدمات مضافة</td></tr>';
            document.getElementById('cartGrandTotal').innerHTML = '0 ج.م';
            return;
        }

        tbody.innerHTML = cartItems.map((item, index) => {
            grandTotal += item.total_value;
            return `
                <tr class="border-b">
                    <td class="p-2">${escapeHtml(item.service_item_name)}</td>
                    <td class="p-2">${escapeHtml(item.service_type_name)}</td>
                    <td class="p-2">${item.quantity}</td>
                    <td class="p-2">${item.unit_price.toLocaleString()} ج.م</td>
                    <td class="p-2">${item.total_value.toLocaleString()} ج.م</td>
                    <td class="p-2">
                        <button onclick="emRemoveCartItem(${index})" class="text-red-500 hover:text-red-700">
                            <i class="ri-delete-bin-line"></i>
                        </button>
                    </td>
                </tr>
            `;
        }).join('');

        document.getElementById('cartGrandTotal').innerHTML = `${grandTotal.toLocaleString()} ج.م`;
    }

    function emRemoveCartItem(index) {
        cartItems.splice(index, 1);
        renderCartTable();
    }

    function emClearCart() {
        if (cartItems.length > 0 && confirm('هل أنت متأكد من تفريغ السلة؟')) {
            cartItems = [];
            renderCartTable();
            window.showToast('تم تفريغ السلة', 'info');
        }
    }

    // ============ SAVE FUNCTION ============
    async function savePendingDecreeEnhanced() {
        const patientId = document.getElementById('emPatientId').value;
        const decreeNumber = document.getElementById('emDecreeNumber').value.trim();
        const notes = document.getElementById('emMonitorNotes').value;

        console.log('Saving - Patient ID:', patientId, 'Decree:', decreeNumber);

        if (!patientId) {
            window.showToast('الرجاء اختيار مريض', 'error');
            return;
        }
        if (!decreeNumber) {
            window.showToast('الرجاء إدخال رقم القرار', 'error');
            return;
        }
        if (cartItems.length === 0) {
            window.showToast('الرجاء إضافة خدمة واحدة على الأقل', 'error');
            return;
        }

        // ── dispensing date (required) ──
        const dispensingDate = (document.getElementById('emDispensingDate')?.value || '').trim();
        if (!dispensingDate) {
            window.showToast('الرجاء تحديد تاريخ الصرف', 'error');
            return;
        }
        if (dispensingDate > emTodayLocal()) {
            window.showToast('تاريخ الصرف لا يمكن أن يكون في المستقبل', 'error');
            return;
        }
        // Editing an old order and leaving its date untouched keeps it (even if older than the minimum).
        const keepOwnDate = !!(editingOrderId && emEditOriginalDate && dispensingDate === emEditOriginalDate);
        if (!keepOwnDate && dispensingDate < EM_DISPENSING_MIN_DATE) {
            window.showToast(`تاريخ الصرف يجب أن يكون ${EM_DISPENSING_MIN_DATE.split('-').reverse().join('/')} أو بعده`, 'error');
            return;
        }
        const itemDateOf = (item) => (keepOwnDate && item.dispensing_date) ? item.dispensing_date : dispensingDate;
        const orderDate = cartItems.map(itemDateOf).sort().pop();   // latest dispensing date among the lines

        const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};

        try {
            // Check existing orders for this decree
            const existingCheck = await axios.get(
                `${SUPABASE_URL}/rest/v1/pending_decree_orders?select=id,items:pending_decree_items(*)&decree_number=eq.${decreeNumber}&status=neq.completed`,
                { headers: headers }
            );

            let existingTotalValue = 0;
            for (const order of existingCheck.data) {
                if (order.items) {
                    for (const item of order.items) {
                        existingTotalValue += item.total_value;
                    }
                }
            }

            const newTotalValue = cartItems.reduce((sum, item) => sum + item.total_value, 0);
            const totalWithExisting = existingTotalValue + newTotalValue;

            if (existingTotalValue > 0) {
                const confirmMessage = `⚠️ تحذير: يوجد خدمات مسجلة سابقاً على هذا القرار بقيمة ${existingTotalValue.toLocaleString()} ج.م\n\n` +
                    `قيمة الخدمات الجديدة: ${newTotalValue.toLocaleString()} ج.م\n` +
                    `الإجمالي المطلوب: ${totalWithExisting.toLocaleString()} ج.م\n\n` +
                    `يرجى التأكد من أن رصيد القرار يغطي هذا المبلغ.\n\n` +
                    `هل تريد المتابعة مع تسجيل هذه الخدمات؟`;

                if (!confirm(confirmMessage)) {
                    window.showToast('تم إلغاء تسجيل الخدمات', 'info');
                    return;
                }
            }

            const userId = getCurrentUserId();

            // Build the item rows once — used by both the create and edit
            // paths below via a single atomic bulk insert (one INSERT with
            // multiple rows). If ANY row violates a constraint (e.g. a
            // service_item_id that no longer exists in service_items_backup),
            // Postgres rejects the whole statement — nothing partial gets
            // written, unlike the old per-item loop which could insert some
            // items, then throw on a later one and silently stop.
            const buildItemRows = (orderId) => cartItems.map(item => ({
                order_id: orderId,
                service_item_id: item.service_item_id,
                service_item_name: item.service_item_name,
                service_type_id: item.service_type_id,
                service_type_name: item.service_type_name,
                quantity: item.quantity,
                unit_price: item.unit_price,
                total_value: item.total_value,
                dispensing_date: itemDateOf(item)
            }));

            const insertItems = (orderId) => axios.post(
                `${SUPABASE_URL}/rest/v1/pending_decree_items`,
                buildItemRows(orderId),
                { headers: headers }
            );

            if (editingOrderId) {
                // Update order metadata first (harmless on its own).
                await axios.patch(`${SUPABASE_URL}/rest/v1/pending_decree_orders?id=eq.${editingOrderId}`, {
                    patient_id: parseInt(patientId),
                    decree_number: decreeNumber,
                    notes: notes || null,
                    dispensing_date: orderDate,
                    updated_at: new Date().toISOString()
                }, { headers: headers });

                // Remember the OLD item ids before touching anything, so we
                // can remove them only after the new ones are confirmed saved.
                const oldItemsRes = await axios.get(
                    `${SUPABASE_URL}/rest/v1/pending_decree_items?select=id&order_id=eq.${editingOrderId}`,
                    { headers: headers }
                );
                const oldItemIds = (oldItemsRes.data || []).map(r => r.id);

                // Insert the NEW items first. If this throws, we stop here —
                // the old items are still intact and the decree is never
                // left blank.
                await insertItems(editingOrderId);

                // Only now remove the old rows.
                if (oldItemIds.length) {
                    await axios.delete(
                        `${SUPABASE_URL}/rest/v1/pending_decree_items?id=in.(${oldItemIds.join(',')})`,
                        { headers: headers }
                    );
                }

                window.showToast('تم تحديث القرار بنجاح', 'success');
            } else {
                // Create new order
                const orderResponse = await axios.post(`${SUPABASE_URL}/rest/v1/pending_decree_orders`, {
                    patient_id: parseInt(patientId),
                    decree_number: decreeNumber,
                    notes: notes || null,
                    dispensing_date: orderDate,
                    current_status: 'closed',
                    status: 'pending',
                    created_by: userId
                }, { 
                    headers: {
                        ...headers,
                        'Prefer': 'return=representation'
                    }
                });

                console.log('Order response:', orderResponse.data);

                // Extract order ID from response
                let orderId = null;

                if (orderResponse.data) {
                    if (Array.isArray(orderResponse.data) && orderResponse.data.length > 0) {
                        orderId = orderResponse.data[0].id;
                    } else if (orderResponse.data.id) {
                        orderId = orderResponse.data.id;
                    } else if (typeof orderResponse.data === 'number') {
                        orderId = orderResponse.data;
                    }
                }

                // If still no orderId, fetch it
                if (!orderId) {
                    console.log('Fetching order ID from database...');
                    const fetchResponse = await axios.get(
                        `${SUPABASE_URL}/rest/v1/pending_decree_orders?select=id&decree_number=eq.${decreeNumber}&created_by=eq.${userId}&order=created_at.desc&limit=1`,
                        { headers: headers }
                    );
                    if (fetchResponse.data && fetchResponse.data.length > 0) {
                        orderId = fetchResponse.data[0].id;
                    }
                }

                if (!orderId) {
                    throw new Error('Could not retrieve created order ID');
                }

                console.log('Created order with ID:', orderId);

                // Insert all items in one atomic request. If it fails, roll
                // back the order we just created instead of leaving a blank,
                // zero-value entry sitting in the list.
                try {
                    await insertItems(orderId);
                } catch (itemsError) {
                    console.error('Item insert failed — rolling back order:', itemsError);
                    try {
                        await axios.delete(`${SUPABASE_URL}/rest/v1/pending_decree_orders?id=eq.${orderId}`, { headers: headers });
                    } catch (rollbackError) {
                        console.error('Rollback of empty order also failed:', rollbackError);
                    }
                    throw itemsError;
                }

                window.showToast(`تم تسجيل ${cartItems.length} خدمة للمتابعة`, 'success');
            }

            cancelEdit();
            clearMonitorFormEnhanced();
            loadPendingDecreesEnhanced();

        } catch(e) {
            console.error('Save error:', e);
            const serverMessage = e.response?.data?.message || e.response?.data?.hint || e.response?.data?.details;
            window.showToast('خطأ في حفظ الخدمات: ' + (serverMessage || e.message) + ' — لم يتم تسجيل قرار فارغ.', 'error');
        }
    }

    // ============ LOAD PENDING DECREES - FULLY OPTIMIZED (PRESERVES YOUR PERMISSIONS) ============

    let _lastEnhancedDecreeData = [];

    function exportEnhancedDecreesToExcel() {
        // Exports the CURRENT tab's data (respecting active user filter + sort),
        // so "قيد الانتظار" and "تم التسجيل" can be exported separately.
        const dataToExport = emAllOrders && emAllOrders.length ? emGetCurrentTabOrders() : _lastEnhancedDecreeData;
        if (!dataToExport || !dataToExport.length) {
            if (window.showToast) window.showToast('لا توجد بيانات للتصدير — قم بالتصفية أولاً', 'error');
            else alert('لا توجد بيانات للتصدير');
            return;
        }
        const rows = [];
        dataToExport.forEach(order => {
            const items = order.items || [];
            const statusLabel = order.status === 'completed' ? 'تم التسجيل' : 'قيد الانتظار';
            if (items.length === 0) {
                rows.push({
                    'المريض':           order.patients?.name || order.patient_id,
                    'الرقم القومي':     order.patients?.national_id || '-',
                    'رقم القرار':       order.decree_number,
                    'حالة التسجيل':     statusLabel,
                    'تاريخ الصرف':      order.dispensing_date || '-',
                    'الخدمة':           '-',
                    'نوع الخدمة':       '-',
                    'الكمية':           '-',
                    'سعر الوحدة':       '-',
                    'إجمالي الخدمة':    '-',
                    'إجمالي القرار':    (order.total_value || 0).toLocaleString() + ' ج.م',
                    'تاريخ التسجيل':    order.created_at ? new Date(order.created_at).toLocaleDateString('ar-EG') : '-',
                    'تم بواسطة':        order.created_by_name || '-',
                    'تاريخ النقل':      order.completed_at ? new Date(order.completed_at).toLocaleString('ar-EG') : '-',
                    'نقل بواسطة':       order.completed_by_name || '-',
                    'ملاحظات':          order.notes || '-'
                });
            } else {
                items.forEach(item => {
                    rows.push({
                        'المريض':           (order.patients?.name || order.patient_id),
                        'الرقم القومي':     (order.patients?.national_id || '-'),
                        'رقم القرار':       order.decree_number,
                        'حالة التسجيل':     statusLabel,
                        'تاريخ الصرف':      item.dispensing_date || order.dispensing_date || '-',
                        'الخدمة':           item.service_item_name || '-',
                        'نوع الخدمة':       item.service_type_name || '-',
                        'الكمية':           item.quantity,
                        'سعر الوحدة':       (item.unit_price || 0).toLocaleString() + ' ج.م',
                        'إجمالي الخدمة':    (item.total_value || 0).toLocaleString() + ' ج.م',
                        'إجمالي القرار':    (order.total_value || 0).toLocaleString() + ' ج.م',
                        'تاريخ التسجيل':    (order.created_at ? new Date(order.created_at).toLocaleDateString('ar-EG') : '-'),
                        'تم بواسطة':        (order.created_by_name || '-'),
                        'تاريخ النقل':      order.completed_at ? new Date(order.completed_at).toLocaleString('ar-EG') : '-',
                        'نقل بواسطة':       order.completed_by_name || '-',
                        'ملاحظات':          (order.notes || '-')
                    });
                });
            }
        });
        const ws = XLSX.utils.json_to_sheet(rows);
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, 'ClosedDecrees');
        const fromDate = document.getElementById('enhancedDecreeFilterFrom')?.value || '';
        const toDate   = document.getElementById('enhancedDecreeFilterTo')?.value   || '';
        const tabLabel = emCurrentTab === 'registered' ? 'registered' : 'pending';
        const label = (fromDate && toDate) ? `${fromDate}_to_${toDate}` : new Date().toISOString().slice(0, 10);
        XLSX.writeFile(wb, `closed_decrees_${tabLabel}_${label}.xlsx`);
        if (window.showToast) window.showToast(`تم تصدير ${dataToExport.length} قرار (${rows.length} سطر) بنجاح`, 'success');
    }

    async function loadPendingDecreesEnhanced(clearFilters = false, opts = {}) {
        if (clearFilters) {
            const fromEl = document.getElementById('enhancedDecreeFilterFrom');
            const toEl   = document.getElementById('enhancedDecreeFilterTo');
            const pageSizeEl = document.getElementById('enhancedDecreePageSize');
            if (fromEl) fromEl.value = '';
            if (toEl)   toEl.value   = '';
            if (pageSizeEl) pageSizeEl.value = '10';
            const searchEl = document.getElementById('enhancedDecreeSearch');
            if (searchEl) searchEl.value = '';
        }
        const fromDate = document.getElementById('enhancedDecreeFilterFrom')?.value || '';
        const toDate   = document.getElementById('enhancedDecreeFilterTo')?.value   || '';
        const hasPeriodFilter = !!(fromDate || toDate);
        const pageSizeValue = document.getElementById('enhancedDecreePageSize')?.value || '10';
        // Search term: strip characters that would break the PostgREST or=() / ilike syntax
        const searchTerm = (document.getElementById('enhancedDecreeSearch')?.value || '').replace(/[,()*%\\]/g, ' ').trim();

        // LOG/EGRESS FIX: re-opening the tab with the same filters within reuseMs re-renders
        // the data already in memory instead of re-downloading every order and item.
        const emLoadKey = [fromDate, toDate, pageSizeValue, searchTerm].join('|');
        if (opts && opts.reuseMs && emAllOrders.length && emLoadKey === emLastLoadKey
            && (Date.now() - emLastLoadAt) < opts.reuseMs) {
            renderEnhancedDecreesTable();
            return;
        }

        const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        const userId = getCurrentUserId();
        const viewAll = await canViewAllData();

        try {
            // ── Paginated orders fetch (bypasses Supabase 1000-row default cap) ──
            // Default view: only the last N entries (per enhancedDecreePageSize).
            // If a from/to period filter is active and the user hits "بحث",
            // that takes priority and returns every entry in the period,
            // regardless of the page-size dropdown.
            const PAGE = 500;   // orders per request (their items come embedded, so one request = orders + items)
            let orders = [];
            let ordersOffset = 0;

            // Search (decree number / patient name / national id): runs on the whole
            // table, ignoring the "last N" size; the date range still applies if set.
            let searchFilter = '';
            if (searchTerm) {
                const pat = encodeURIComponent(searchTerm);
                let patientIds = [];
                try {
                    const pr = await axios.get(
                        `${SUPABASE_URL}/rest/v1/patients?select=id&or=(name.ilike.*${pat}*,national_id.ilike.*${pat}*)&limit=500`,
                        { headers }
                    );
                    patientIds = (pr.data || []).map(p => p.id);
                } catch (e) { console.warn('patient search failed', e); }
                const parts = [`decree_number.ilike.*${pat}*`];
                if (patientIds.length) parts.push(`patient_id.in.(${patientIds.join(',')})`);
                searchFilter = `&or=(${parts.join(',')})`;
            }

            if (!hasPeriodFilter && !searchTerm && pageSizeValue !== 'all') {
                // Simple "last N" view — single request, no need to paginate.
                const q = `${SUPABASE_URL}/rest/v1/pending_decree_orders?select=*,patients(name,national_id),items:pending_decree_items(*)&order=created_at.desc&limit=${parseInt(pageSizeValue, 10)}`;
                const chunk = await axios.get(q, { headers });
                orders = chunk.data || [];
            } else {
                while (true) {
                    let q = `${SUPABASE_URL}/rest/v1/pending_decree_orders?select=*,patients(name,national_id),items:pending_decree_items(*)&order=created_at.desc&limit=${PAGE}&offset=${ordersOffset}`;
                    q += searchFilter;
                    if (fromDate) q += `&dispensing_date=gte.${fromDate}`;
                    if (toDate)   q += `&dispensing_date=lte.${toDate}`;
                    const chunk = await axios.get(q, { headers });
                    const rows = chunk.data || [];
                    orders = orders.concat(rows);
                    if (rows.length < PAGE) break;
                    ordersOffset += PAGE;
                }
            }

            if (orders.length === 0) {
                emAllOrders = [];
                document.getElementById('pendingDecreesListEnhanced').innerHTML = searchTerm
                    ? `<div class="text-center text-gray-400 py-8">لا توجد نتائج للبحث عن "${escapeHtml(searchTerm)}"</div>`
                    : '<div class="text-center text-gray-400 py-8">لا توجد خدمات مسجلة لقرارات مغلقة</div>';
                return;
            }

            // LOG/EGRESS FIX: items now arrive embedded in the orders query above.
            // The old code made one extra request per 200 orders (plus extra pages), each with a
            // different URL, so every one also triggered its own CORS preflight (2 log lines each).

            // Calculate totals and attach items
            for (let i = 0; i < orders.length; i++) {
                const items = Array.isArray(orders[i].items) ? orders[i].items : [];
                orders[i].items = items;
                orders[i].total_value = items.reduce((sum, item) => sum + item.total_value, 0);
                orders[i].item_count = items.length;
            }

            // Always batch-fetch user names for all rows (preserves your "show all" permission)
            const allUserIds = orders.flatMap(o => [o.created_by, o.completed_by]).filter(id => id);
            if (allUserIds.length > 0) {
                const userNames = await fetchUserNamesBatch(allUserIds);
                for (let i = 0; i < orders.length; i++) {
                    orders[i].created_by_name = userNames[orders[i].created_by] || 'غير معروف';
                    orders[i].completed_by_name = orders[i].completed_by ? (userNames[orders[i].completed_by] || 'غير معروف') : '';
                }
            }

            // Store full dataset (both pending + registered) for client-side tabs/sort/filter/export
            emAllOrders = orders;
            emLastLoadKey = emLoadKey;
            emLastLoadAt = Date.now();
            _lastEnhancedDecreeData = orders; // kept for backward compatibility
            emViewAllCached = viewAll;
            emCurrentUserIdCached = userId;
            emSelectedIds.clear();

            const scopeLabel = searchTerm
                ? `نتائج البحث عن "${escapeHtml(searchTerm)}"`
                : hasPeriodFilter
                ? `كل النتائج ضمن الفترة المحددة`
                : (pageSizeValue === 'all' ? 'كل النتائج' : `آخر ${pageSizeValue}`);
            emScopeLabel = scopeLabel;

            populateEmUserFilterOptions(orders);
            renderEnhancedDecreesTable();
        } catch(e) {
            console.error('Error loading pending decrees:', e);
            document.getElementById('pendingDecreesListEnhanced').innerHTML = '<div class="text-center text-red-500 py-8">خطأ في تحميل البيانات</div>';
        }
    }

    // ============ SEARCH (decree number / patient name / national id) ============

    let emSearchTimer = null;
    function emOnSearchInput() {
        clearTimeout(emSearchTimer);
        const v = (document.getElementById('enhancedDecreeSearch')?.value || '').trim();
        if (v.length > 0 && v.length < 3) return;   // wait for 3+ characters (Enter still searches immediately)
        emSearchTimer = setTimeout(() => loadPendingDecreesEnhanced(), 700);
    }
    function emRunSearchNow() {
        clearTimeout(emSearchTimer);
        loadPendingDecreesEnhanced();
    }
    function emClearSearch() {
        const el = document.getElementById('enhancedDecreeSearch');
        if (!el || !el.value) return;
        el.value = '';
        emRunSearchNow();
    }

    // ============ TABS ============

    function switchEnhancedDecreeTab(tab) {
        emAnchorId = null;
        emCurrentTab = tab;
        emStatusFilter = 'all';
        emSelectedIds.clear();
        if (tab === 'pending' && emSortField.startsWith('completed_')) { emSortField = 'created_at'; emSortDir = 'desc'; }
        renderEnhancedDecreesTable();
    }

    function updateEmTabButtonsUI(pendingCount, registeredCount) {
        const pendingBtn = document.getElementById('emTabBtnPending');
        const registeredBtn = document.getElementById('emTabBtnRegistered');
        const pendingCountEl = document.getElementById('emTabPendingCount');
        const registeredCountEl = document.getElementById('emTabRegisteredCount');
        if (pendingCountEl) pendingCountEl.textContent = pendingCount;
        if (registeredCountEl) registeredCountEl.textContent = registeredCount;
        if (pendingBtn) {
            pendingBtn.className = 'px-4 py-2.5 text-sm font-semibold border-b-2 -mb-px transition-colors ' +
                (emCurrentTab === 'pending' ? 'border-amber-600 text-amber-700' : 'border-transparent text-gray-500 hover:text-gray-700');
        }
        if (registeredBtn) {
            registeredBtn.className = 'px-4 py-2.5 text-sm font-semibold border-b-2 -mb-px transition-colors ' +
                (emCurrentTab === 'registered' ? 'border-emerald-600 text-emerald-700' : 'border-transparent text-gray-500 hover:text-gray-700');
        }
    }

    // ============ USER FILTER ============

    function populateEmUserFilterOptions(orders) {
        const sel = document.getElementById('enhancedDecreeUserFilter');
        if (!sel) return;
        const current = sel.value;
        const names = [...new Set(orders.map(o => o.created_by_name).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ar'));
        sel.innerHTML = '<option value="">كل المستخدمين</option>' +
            names.map(n => `<option value="${escapeHtml(n)}" ${n === current ? 'selected' : ''}>${escapeHtml(n)}</option>`).join('');
    }

    // ============ SORTING ============

    function emSortBy(field) {
        emAnchorId = null;
        if (emSortField === field) {
            emSortDir = emSortDir === 'asc' ? 'desc' : 'asc';
        } else {
            emSortField = field;
            // first click: numbers and dates high/new first, text A to Z, status open first
            emSortDir = ['item_count', 'total_value', 'dispensing_date', 'created_at', 'completed_at'].includes(field) ? 'desc' : 'asc';
        }
        renderEnhancedDecreesTable();
    }

    // Status filter: shows only open or only closed entries, so "select all" and the
    // bulk action apply to exactly that group. Selections that fall out of view are dropped.
    function emSetStatusFilter(mode) {
        emStatusFilter = mode;
        const visible = new Set(emGetCurrentTabOrders().map(o => o.id));
        [...emSelectedIds].forEach(id => { if (!visible.has(id)) emSelectedIds.delete(id); });
        renderEnhancedDecreesTable();
    }

    // Explicit status-sort buttons: dir 'asc' = open first, 'desc' = closed first, 'off' = back to newest first
    function emSortByStatus(mode) {
        emAnchorId = null;
        if (mode === 'off') { emSortField = 'created_at'; emSortDir = 'desc'; }
        else { emSortField = 'status'; emSortDir = mode; }
        renderEnhancedDecreesTable();
    }

    function emSortIcon(field) {
        if (emSortField !== field) return '<i class="ri-arrow-up-down-line text-gray-300"></i>';
        return emSortDir === 'asc' ? '<i class="ri-arrow-up-line text-indigo-600"></i>' : '<i class="ri-arrow-down-line text-indigo-600"></i>';
    }

    function emGetSortValue(order, field) {
        switch (field) {
            case 'status':
                // Rank: open (needs registering) = 0, closed/pending = 1, registered = 2
                // so ascending puts "open" rows first, descending puts "closed" first.
                if (order.status === 'completed') return 2;
                return order.current_status === 'open' ? 0 : 1;
            case 'patient': return (order.patients?.name || '').toString();
            case 'decree_number': return (order.decree_number || '').toString();
            case 'total_value': return order.total_value || 0;
            case 'item_count': return order.item_count || 0;
            case 'dispensing_date': return (order.dispensing_date || '').toString();
            case 'created_by_name': return (order.created_by_name || '').toString();
            case 'completed_by_name': return (order.completed_by_name || '').toString();
            case 'completed_at': return order.completed_at ? new Date(order.completed_at).getTime() : '';
            case 'created_at':
            default: return order.created_at ? new Date(order.created_at).getTime() : 0;
        }
    }

    // ============ SELECTION (MARKING ROWS) ============

    function emGetCurrentTabOrders() {
        const userFilter = document.getElementById('enhancedDecreeUserFilter')?.value || '';
        let list = emAllOrders.filter(o => emCurrentTab === 'pending' ? o.status !== 'completed' : o.status === 'completed');
        if (userFilter) list = list.filter(o => o.created_by_name === userFilter);
        if (emCurrentTab === 'pending' && emStatusFilter !== 'all') {
            list = list.filter(o => (o.current_status === 'open') === (emStatusFilter === 'open'));
        }
        list = list.slice().sort((a, b) => {
            const va = emGetSortValue(a, emSortField);
            const vb = emGetSortValue(b, emSortField);
            let cmp;
            if (typeof va === 'number' && typeof vb === 'number') cmp = va - vb;
            else if (va === '' || vb === '') return (va === '') - (vb === ''); // empty values always last
            else cmp = va.toString().localeCompare(vb.toString(), 'ar', { numeric: true });
            if (cmp === 0 && emSortField === 'status') {
                // within the same status keep newest registrations first
                return emGetSortValue(b, 'created_at') - emGetSortValue(a, 'created_at');
            }
            return emSortDir === 'asc' ? cmp : -cmp;
        });
        return list;
    }

    function toggleEmSelectAll(checkbox) {
        emAnchorId = null;
        const ids = emGetCurrentTabOrders().map(o => o.id);
        if (checkbox.checked) ids.forEach(id => emSelectedIds.add(id));
        else ids.forEach(id => emSelectedIds.delete(id));
        renderEnhancedDecreesTable();
    }

    // Range selection: Shift+click (like Excel), or the "from - to" button for touch screens.
    // The range follows the order currently on screen.
    let emAnchorId = null;
    let emRangeMode = false;

    function toggleEmRowSelect(id, checkbox, event) {
        const ids = emGetCurrentTabOrders().map(o => o.id);
        const from = ids.indexOf(emAnchorId);
        const to = ids.indexOf(id);
        const isRange = from !== -1 && (emRangeMode || event?.shiftKey);
        const affected = isRange ? ids.slice(Math.min(from, to), Math.max(from, to) + 1) : [id];
        affected.forEach(x => checkbox.checked ? emSelectedIds.add(x) : emSelectedIds.delete(x));
        // In button mode each pair of clicks is one block
        emAnchorId = (emRangeMode && isRange) ? null : id;
        renderEnhancedDecreesTable();
    }

    function toggleEmRangeMode() {
        emRangeMode = !emRangeMode;
        emAnchorId = null;
        renderEnhancedDecreesTable();
    }

    function clearEmSelection() {
        emAnchorId = null;
        emSelectedIds.clear();
        renderEnhancedDecreesTable();
    }

    // ============ MARK AS REGISTERED / UNDO (single row) ============

    async function markPurchasingRegistered(id) {
        if (!confirm('تأكيد: هل تم تسجيل هذه الخدمة فعلياً على موقع SMC؟ سيتم نقلها إلى تبويب "تم التسجيل" واستبعادها من إجمالي القيم المعلقة على القرار.')) return;
        await emPatchOrdersStatus([id], 'completed');
    }

    async function markPurchasingUnregistered(id) {
        if (!confirm('تأكيد: هل تريد التراجع عن تسجيل هذه الخدمة وإعادتها إلى قائمة "قيد الانتظار"؟')) return;
        await emPatchOrdersStatus([id], 'pending');
    }

    // Saves the status change with the submitter. If the completed_by column does not
    // exist yet, the status is still saved without it.
    async function emPatchWithSubmitter(url, payload, headers) {
        try {
            await axios.patch(url, payload, { headers });
        } catch (e) {
            if (!String(e.response?.data?.message || '').includes('completed_by')) throw e;
            console.warn('completed_by column is missing: submitter was not saved');
            const { completed_by, ...rest } = payload;
            await axios.patch(url, rest, { headers });
        }
    }

    async function emPatchOrdersStatus(ids, status) {
        if (!ids || ids.length === 0) return;
        const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        const payload = status === 'completed'
            ? { status: 'completed', completed_at: new Date().toISOString(), completed_by: getCurrentUserId() }
            : { status: 'pending', completed_at: null, completed_by: null };
        try {
            await emPatchWithSubmitter(
                `${SUPABASE_URL}/rest/v1/pending_decree_orders?id=in.(${ids.join(',')})`,
                payload,
                headers
            );
            window.showToast(
                status === 'completed'
                    ? `تم تسجيل ${ids.length} خدمة كـ "تم التسجيل" بنجاح`
                    : `تم إرجاع ${ids.length} خدمة إلى "قيد الانتظار"`,
                'success'
            );
            emSelectedIds.clear();
            emAnchorId = null;
            await loadPendingDecreesEnhanced();
        } catch (e) {
            console.error('Error updating status:', e);
            window.showToast('خطأ: ' + e.message, 'error');
        }
    }

    // ============ BULK ACTIONS ============

    async function bulkMarkSelectedAsRegistered() {
        const ids = [...emSelectedIds];
        if (ids.length === 0) return;
        if (!confirm(`تأكيد: هل تم تسجيل ${ids.length} خدمة محددة فعلياً على موقع SMC؟ سيتم نقلها جميعاً إلى تبويب "تم التسجيل".`)) return;
        await emPatchOrdersStatus(ids, 'completed');
    }

    async function bulkMarkSelectedAsPending() {
        const ids = [...emSelectedIds];
        if (ids.length === 0) return;
        if (!confirm(`تأكيد: هل تريد إرجاع ${ids.length} خدمة محددة إلى "قيد الانتظار"؟`)) return;
        await emPatchOrdersStatus(ids, 'pending');
    }

    // ============ RENDER TABLE (client-side: tab + sort + user filter + selection) ============

    let emScopeLabel = '';

    function renderEnhancedDecreesTable() {
        const container = document.getElementById('pendingDecreesListEnhanced');
        if (!container) return;

        const pendingCount = emAllOrders.filter(o => o.status !== 'completed').length;
        const registeredCount = emAllOrders.filter(o => o.status === 'completed').length;
        updateEmTabButtonsUI(pendingCount, registeredCount);

        if (emAllOrders.length === 0) {
            container.innerHTML = '<div class="text-center text-gray-400 py-8">لا توجد خدمات مسجلة لقرارات مغلقة</div>';
            return;
        }

        const orders = emGetCurrentTabOrders();
        const viewAll = emViewAllCached;
        const userId = emCurrentUserIdCached;
        const isPendingTab = emCurrentTab === 'pending';
        const tabTotalValue = orders.reduce((sum, o) => sum + (o.total_value || 0), 0);
        const allChecked = orders.length > 0 && orders.every(o => emSelectedIds.has(o.id));

        container.innerHTML = `
            <div class="flex flex-wrap justify-between items-center mb-2 gap-2">
                ${isPendingTab ? `
                <div class="flex items-center gap-1 text-xs">
                    <span class="text-gray-500 ml-1">عرض:</span>
                    ${[['all','الكل'],['open','🟢 مفتوح'],['closed','🔴 مغلق']].map(([m,l]) => {
                        const uf = document.getElementById('enhancedDecreeUserFilter')?.value || '';
                        const base = emAllOrders.filter(o => o.status !== 'completed' && (!uf || o.created_by_name === uf));
                        const n = m === 'all' ? base.length : base.filter(o => (o.current_status === 'open') === (m === 'open')).length;
                        const active = emStatusFilter === m;
                        return `<button onclick="emSetStatusFilter('${m}')" class="px-3 py-1.5 rounded-lg border ${active ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50'}">${l} (${n})</button>`;
                    }).join('')}
                </div>` : ''}
                <div class="flex items-center gap-1 text-xs">
                    <span class="text-gray-500 ml-1">ترتيب حسب الحالة:</span>
                    ${[['asc','🟢 مفتوح أولاً'],['desc','🔴 مغلق أولاً'],['off','الأحدث']].map(([m,l]) => {
                        const active = m === 'off' ? emSortField !== 'status' : (emSortField === 'status' && emSortDir === m);
                        return `<button onclick="emSortByStatus('${m}')" class="px-3 py-1.5 rounded-lg border ${active ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50'}">${l}</button>`;
                    }).join('')}
                </div>
                <div class="text-xs text-gray-500">${emScopeLabel} — ${orders.length} قرار في هذا التبويب
                    ${isPendingTab ? `<span class="text-amber-700 font-semibold">— إجمالي القيم المعلقة: ${tabTotalValue.toLocaleString()} ج.م</span>` : `<span class="text-emerald-700 font-semibold">— إجمالي القيم المسجلة: ${tabTotalValue.toLocaleString()} ج.م</span>`}
                </div>
            </div>

            ${emSelectedIds.size > 0 ? `
                <div class="flex items-center justify-between bg-amber-50 border border-amber-200 rounded-lg p-2 mb-2 text-sm">
                    <span>${emSelectedIds.size} عنصر محدد</span>
                    <div class="flex gap-2">
                        ${isPendingTab ? `
                            <button onclick="bulkMarkSelectedAsRegistered()" class="bg-emerald-600 text-white px-3 py-1.5 rounded-lg text-xs hover:bg-emerald-700">
                                <i class="ri-check-double-line"></i> تسجيل المحدد كـ "تم التسجيل"
                            </button>
                        ` : `
                            <button onclick="bulkMarkSelectedAsPending()" class="bg-amber-600 text-white px-3 py-1.5 rounded-lg text-xs hover:bg-amber-700">
                                <i class="ri-arrow-go-back-line"></i> إرجاع المحدد لـ "قيد الانتظار"
                            </button>
                        `}
                        <button onclick="clearEmSelection()" class="text-gray-500 px-3 py-1.5 text-xs hover:text-gray-700">إلغاء التحديد</button>
                    </div>
                </div>
            ` : ''}

            <div class="flex flex-wrap items-center gap-2 mb-2 text-xs">
                <button onclick="toggleEmRangeMode()" class="px-3 py-1.5 rounded-lg border ${emRangeMode ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50'}">↕ تحديد من – إلى</button>
                <span class="text-gray-500">${!emRangeMode ? 'أو حدد أول صف ثم اضغط Shift مع آخر صف'
                    : (emAnchorId === null ? 'حدد أول صف في المجموعة' : 'الآن حدد آخر صف في المجموعة')}</span>
            </div>

            <div class="overflow-x-auto">
                <table class="w-full text-sm">
                    <thead class="bg-gray-100">
                        <tr>
                            <th class="p-3 text-center w-8">
                                <input type="checkbox" ${allChecked ? 'checked' : ''} onchange="toggleEmSelectAll(this)" title="تحديد/إلغاء تحديد الكل">
                            </th>
                            <th class="p-3 text-right cursor-pointer select-none" onclick="emSortBy('patient')">المريض ${emSortIcon('patient')}</th>
                            <th class="p-3 text-right cursor-pointer select-none" onclick="emSortBy('decree_number')">رقم القرار ${emSortIcon('decree_number')}</th>
                            <th class="p-3 text-right cursor-pointer select-none" onclick="emSortBy('status')" title="ترتيب حسب الحالة (مفتوح / مغلق)">الحالة ${emSortIcon('status')}</th>
                            <th class="p-3 text-right cursor-pointer select-none" onclick="emSortBy('item_count')">عدد الخدمات ${emSortIcon('item_count')}</th>
                            <th class="p-3 text-right cursor-pointer select-none" onclick="emSortBy('total_value')">القيمة الإجمالية ${emSortIcon('total_value')}</th>
                            <th class="p-3 text-right cursor-pointer select-none" onclick="emSortBy('dispensing_date')">تاريخ الصرف ${emSortIcon('dispensing_date')}</th>
                            <th class="p-3 text-right cursor-pointer select-none" onclick="emSortBy('created_at')">تاريخ التسجيل ${emSortIcon('created_at')}</th>
                            <th class="p-3 text-right cursor-pointer select-none" onclick="emSortBy('created_by_name')">تم بواسطة ${emSortIcon('created_by_name')}</th>
                            ${isPendingTab ? '' : `
                            <th class="p-3 text-right cursor-pointer select-none" onclick="emSortBy('completed_at')">تاريخ النقل ${emSortIcon('completed_at')}</th>
                            <th class="p-3 text-right cursor-pointer select-none" onclick="emSortBy('completed_by_name')">نقل بواسطة ${emSortIcon('completed_by_name')}</th>
                            `}
                            <th class="p-3 text-right">إجراءات</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${orders.length === 0 ? `
                            <tr><td colspan="${isPendingTab ? 10 : 12}" class="text-center text-gray-400 py-8">
                                ${isPendingTab ? 'لا توجد خدمات قيد الانتظار' : 'لا توجد خدمات مسجلة بعد'}
                            </td></tr>
                        ` : orders.map(order => `
                            <tr class="border-b hover:bg-gray-50 ${emSelectedIds.has(order.id) ? 'bg-amber-50' : ''}">
                                <td class="p-3 text-center">
                                    <input type="checkbox" ${emSelectedIds.has(order.id) ? 'checked' : ''} onclick="toggleEmRowSelect(${order.id}, this, event)">
                                </td>
                                <td class="p-3">${escapeHtml(order.patients?.name || String(order.patient_id))}</td>
                                <td class="p-3 font-mono">${escapeHtml(order.decree_number)}</td>
                                <td class="p-3">
                                    ${order.status === 'completed'
                                        ? '<span class="status-registered text-emerald-700">✅ تم التسجيل</span>'
                                        : (order.current_status === 'open'
                                            ? '<span class="status-open">🟢 مفتوح - يحتاج تسجيل</span>'
                                            : '<span class="status-closed">🔴 مغلق - قيد الانتظار</span>')
                                    }
                                </td>
                                <td class="p-3">${order.item_count || 0}</td>
                                <td class="p-3">${(order.total_value || 0).toLocaleString()} ج.م<\/td>
                                <td class="p-3 whitespace-nowrap">${emFmtDate(order.dispensing_date)}</td>
                                <td class="p-3">${new Date(order.created_at).toLocaleDateString('ar-EG')}</td>
                                <td class="p-3">${escapeHtml(order.created_by_name || 'غير معروف')}<\/td>
                                ${isPendingTab ? '' : `
                                <td class="p-3 whitespace-nowrap">${order.completed_at ? new Date(order.completed_at).toLocaleString('ar-EG') : '-'}</td>
                                <td class="p-3">${escapeHtml(order.completed_by_name || 'غير مسجل')}</td>
                                `}
                                <td class="p-3 whitespace-nowrap">
                                    <button onclick="viewOrderDetails(${order.id})" class="text-indigo-500 hover:text-indigo-700 text-sm ml-1">
                                        <i class="ri-eye-line"></i> عرض
                                    </button>
                                    ${(viewAll || order.created_by === userId) ? (
                                        isPendingTab ? `
                                            <button onclick="markPurchasingRegistered(${order.id})" class="bg-green-500 text-white px-2 py-1 rounded text-xs ml-1 hover:bg-green-600">
                                                <i class="ri-check-line"></i> تم التسجيل
                                            </button>
                                            <button onclick="editOrder(${order.id})" class="text-blue-500 hover:text-blue-700 text-sm ml-1">
                                                <i class="ri-edit-line"></i> تعديل
                                            </button>
                                        ` : `
                                            <button onclick="markPurchasingUnregistered(${order.id})" class="text-amber-600 hover:text-amber-800 text-sm ml-1">
                                                <i class="ri-arrow-go-back-line"></i> تراجع
                                            </button>
                                        `
                                    ) : ''}
                                    ${viewAll ? `<button onclick="openDeleteOrderDialog(${order.id})" class="text-red-500 hover:text-red-700 text-sm">
                                            <i class="ri-delete-bin-line"></i> حذف
                                        </button>` : ''}
                                </td>
                            </tr>
                        `).join('')}
                    </tbody>
                 </table>
            </div>
        `;
    }

    async function viewOrderDetails(orderId) {
        const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};

        try {
            const orderRes = await axios.get(
                `${SUPABASE_URL}/rest/v1/pending_decree_orders?select=*,patients(name,national_id)&id=eq.${orderId}`,
                { headers: headers }
            );
            const itemsRes = await axios.get(
                `${SUPABASE_URL}/rest/v1/pending_decree_items?select=*&order_id=eq.${orderId}`,
                { headers: headers }
            );

            const order = orderRes.data[0];
            const items = itemsRes.data;

            let itemsHtml = '';
            let grandTotal = 0;
            for (const item of items) {
                grandTotal += item.total_value;
                itemsHtml += `
                    <tr class="border-b">
                        <td class="p-2 border">${escapeHtml(item.service_item_name) || '-'}</td>
                        <td class="p-2 border">${escapeHtml(item.service_type_name) || '-'}</td>
                        <td class="p-2 border">${item.quantity}</td>
                        <td class="p-2 border whitespace-nowrap">${emFmtDate(item.dispensing_date || order.dispensing_date)}</td>
                        <td class="p-2 border">${item.unit_price.toLocaleString()} ج.م</td>
                        <td class="p-2 border">${item.total_value.toLocaleString()} ج.م</td>
                      </tr>
                `;
            }

            // Create modal if doesn't exist
            if (!document.getElementById('detailModal')) {
                const modal = document.createElement('div');
                modal.id = 'detailModal';
                modal.className = 'hidden fixed inset-0 bg-black bg-opacity-50 z-50 items-center justify-center';
                modal.innerHTML = `
                    <div class="bg-white rounded-xl p-6 max-w-3xl w-full mx-4 max-h-[80vh] overflow-y-auto">
                        <div class="flex justify-between items-center mb-4">
                            <h3 id="modalTitle" class="text-xl font-bold"></h3>
                            <button onclick="document.getElementById('detailModal').classList.add('hidden')" class="text-gray-500 hover:text-gray-700">
                                <i class="ri-close-line text-2xl"></i>
                            </button>
                        </div>
                        <div id="modalContent"></div>
                    </div>
                `;
                document.body.appendChild(modal);
            }

            document.getElementById('modalTitle').innerHTML = 'تفاصيل الخدمات المسجلة';
            document.getElementById('modalContent').innerHTML = `
                <div class="space-y-4">
                    <div class="grid grid-cols-2 gap-3">
                        <div><strong>المريض:</strong> ${escapeHtml(order.patients?.name)}</div>
                        <div><strong>رقم القرار:</strong> ${escapeHtml(order.decree_number)}</div>
                        <div><strong>الحالة:</strong> ${order.current_status === 'open' ? '🟢 مفتوح' : '🔴 مغلق'}</div>
                        <div><strong>تاريخ التسجيل:</strong> ${new Date(order.created_at).toLocaleDateString('ar-EG')}</div>
                        <div><strong>تاريخ الصرف:</strong> ${emFmtDate(order.dispensing_date)}</div>
                        ${order.notes ? `<div class="col-span-2"><strong>ملاحظات:</strong> ${escapeHtml(order.notes)}</div>` : ''}
                    </div>

                    <div><strong>الخدمات المسجلة:</strong></div>
                    <div class="overflow-x-auto">
                        <table class="w-full text-sm border">
                            <thead class="bg-gray-100">
                                <tr><th class="p-2 border">الخدمة</th><th class="p-2 border">النوع</th><th class="p-2 border">الكمية</th><th class="p-2 border">تاريخ الصرف</th><th class="p-2 border">سعر الوحدة</th><th class="p-2 border">الإجمالي</th></tr>
                            </thead>
                            <tbody>${itemsHtml || '<tr><td colspan="6" class="text-center p-2">لا توجد خدمات</td></tr>'}</tbody>
                            <tfoot><tr class="bg-gray-50 font-bold"><td colspan="5" class="p-2 border">الإجمالي</td><td class="p-2 border">${grandTotal.toLocaleString()} ج.م</td></tr></tfoot>
                        </table>
                    </div>
                </div>
            `;
            document.getElementById('detailModal').classList.remove('hidden');
            document.getElementById('detailModal').classList.add('flex');
        } catch(e) {
            window.showToast('خطأ في تحميل التفاصيل', 'error');
        }
    }

    async function editOrder(orderId) {
        const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};

        try {
            const orderRes = await axios.get(
                `${SUPABASE_URL}/rest/v1/pending_decree_orders?select=*,patients(id,name,national_id)&id=eq.${orderId}`,
                { headers: headers }
            );

            if (!orderRes.data || orderRes.data.length === 0) {
                window.showToast('لم يتم العثور على القرار', 'error');
                return;
            }

            const order = orderRes.data[0];

            const itemsRes = await axios.get(
                `${SUPABASE_URL}/rest/v1/pending_decree_items?select=*&order_id=eq.${orderId}`,
                { headers: headers }
            );

            editingOrderId = orderId;

            // Use correct element IDs (emPatientId, emPatientSearch, emDecreeNumber, emMonitorNotes)
            document.getElementById('emPatientId').value = order.patient_id;
            document.getElementById('emPatientSearch').value = `${order.patients?.name} (${order.patients?.national_id})`;
            document.getElementById('emDecreeNumber').value = order.decree_number;
            document.getElementById('emMonitorNotes').value = order.notes || '';

            const itemDates = itemsRes.data.map(i => i.dispensing_date).filter(Boolean).sort();
            emEditOriginalDate = order.dispensing_date || (itemDates.length ? itemDates[itemDates.length - 1] : '');
            const dateEl = document.getElementById('emDispensingDate');
            if (dateEl) dateEl.value = emEditOriginalDate;

            cartItems = itemsRes.data.map(item => ({
                dispensing_date: item.dispensing_date || null,
                service_item_id: item.service_item_id,
                service_item_name: item.service_item_name,
                service_type_id: item.service_type_id,
                service_type_name: item.service_type_name,
                quantity: item.quantity,
                unit_price: item.unit_price,
                total_value: item.total_value
            }));

            renderCartTable();

            document.getElementById('emEditModeIndicator').classList.remove('hidden');
            const saveBtn = document.getElementById('saveMonitorBtn');
            if (saveBtn) saveBtn.innerHTML = '<i class="ri-save-line"></i> تحديث الخدمات';

            document.getElementById('enhancedMonitorSection').scrollIntoView({ behavior: 'smooth' });
            window.showToast('يمكنك الآن تعديل الخدمات', 'info');
        } catch(e) {
            console.error('Error loading order for edit:', e);
            window.showToast('خطأ في تحميل البيانات للتعديل', 'error');
        }
    }

    async function markDecreeCompletedEnhanced(id) {
        if (!confirm('تأكيد تنفيذ الإجراء على هذا القرار؟')) return;

        const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};

        try {
            await emPatchWithSubmitter(`${SUPABASE_URL}/rest/v1/pending_decree_orders?id=eq.${id}`,
                { status: 'completed', completed_at: new Date().toISOString(), completed_by: getCurrentUserId() },
                headers);
            window.showToast('تم تسجيل الإجراء بنجاح', 'success');
            loadPendingDecreesEnhanced();
        } catch(e) {
            window.showToast('خطأ: ' + e.message, 'error');
        }
    }

    // ============ DELETE ORDER (ADMIN/MANAGER ONLY) ============

    let pendingDeleteOrderId = null;
    const DELETE_REASONS = [
        'تم تسجيلها بالخطأ (تكرار خدمة)',
        'تم إلغاء القرار من الجهة المختصة',
        'بيانات خاطئة تم إدخالها (مريض / قرار / خدمة)',
        'تم تنفيذ القرار ونسي حذفه من القائمة',
        'تسجيل مكرر لنفس القرار على أكثر من صف',
        'أخرى'
    ];

    function ensureDeleteOrderModal() {
        if (document.getElementById('emDeleteOrderModal')) return;
        const modal = document.createElement('div');
        modal.id = 'emDeleteOrderModal';
        modal.className = 'hidden fixed inset-0 bg-black bg-opacity-50 z-50 items-center justify-center';
        modal.innerHTML = `
            <div class="bg-white rounded-xl p-6 max-w-md w-full mx-4">
                <div class="flex justify-between items-center mb-4">
                    <h3 class="text-lg font-bold text-red-600"><i class="ri-error-warning-line"></i> حذف القرار</h3>
                    <button onclick="closeDeleteOrderDialog()" class="text-gray-500 hover:text-gray-700">
                        <i class="ri-close-line text-2xl"></i>
                    </button>
                </div>
                <p class="text-sm text-gray-600 mb-3">سيتم نقل هذا القرار وكل الخدمات المسجلة عليه إلى سجل المراجعة، ثم حذفه من القائمة الحالية. هذا الإجراء متاح للمشرفين فقط ولا يمكن التراجع عنه من هنا.</p>
                <label class="block text-sm font-medium mb-1">سبب الحذف *</label>
                <select id="emDeleteReasonSelect" class="w-full p-2 border rounded-lg mb-2" onchange="toggleDeleteReasonOther()">
                    <option value="">اختر السبب</option>
                    ${DELETE_REASONS.map(r => `<option value="${escapeHtml(r)}">${escapeHtml(r)}</option>`).join('')}
                </select>
                <textarea id="emDeleteReasonOther" rows="2" class="w-full p-2 border rounded-lg hidden" placeholder="يرجى كتابة السبب..."></textarea>
                <div class="flex gap-2 mt-4">
                    <button onclick="confirmDeleteOrder()" class="bg-red-600 text-white px-4 py-2 rounded-lg flex-1 hover:bg-red-700">
                        <i class="ri-delete-bin-line"></i> تأكيد الحذف
                    </button>
                    <button onclick="closeDeleteOrderDialog()" class="bg-gray-300 text-gray-700 px-4 py-2 rounded-lg flex-1 hover:bg-gray-400">
                        إلغاء
                    </button>
                </div>
            </div>
        `;
        document.body.appendChild(modal);
    }

    function toggleDeleteReasonOther() {
        const select = document.getElementById('emDeleteReasonSelect');
        const other = document.getElementById('emDeleteReasonOther');
        if (!select || !other) return;
        if (select.value === 'أخرى') {
            other.classList.remove('hidden');
        } else {
            other.classList.add('hidden');
            other.value = '';
        }
    }

    async function openDeleteOrderDialog(orderId) {
        // Guard again here, in case a stale button somehow rendered for a non-admin.
        const viewAll = await canViewAllData();
        if (!viewAll) {
            window.showToast('هذا الإجراء متاح للمشرفين فقط', 'error');
            return;
        }
        pendingDeleteOrderId = orderId;
        ensureDeleteOrderModal();
        document.getElementById('emDeleteReasonSelect').value = '';
        document.getElementById('emDeleteReasonOther').value = '';
        document.getElementById('emDeleteReasonOther').classList.add('hidden');
        document.getElementById('emDeleteOrderModal').classList.remove('hidden');
        document.getElementById('emDeleteOrderModal').classList.add('flex');
    }

    function closeDeleteOrderDialog() {
        pendingDeleteOrderId = null;
        const modal = document.getElementById('emDeleteOrderModal');
        if (modal) {
            modal.classList.add('hidden');
            modal.classList.remove('flex');
        }
    }

    async function confirmDeleteOrder() {
        if (!pendingDeleteOrderId) return;

        const select = document.getElementById('emDeleteReasonSelect');
        const otherText = document.getElementById('emDeleteReasonOther').value.trim();
        const selectedReason = select.value;

        if (!selectedReason) {
            window.showToast('الرجاء اختيار سبب الحذف', 'error');
            return;
        }
        if (selectedReason === 'أخرى' && !otherText) {
            window.showToast('الرجاء كتابة سبب الحذف', 'error');
            return;
        }
        const reason = selectedReason === 'أخرى' ? otherText : selectedReason;

        const viewAll = await canViewAllData();
        if (!viewAll) {
            window.showToast('هذا الإجراء متاح للمشرفين فقط', 'error');
            closeDeleteOrderDialog();
            return;
        }

        const orderId = pendingDeleteOrderId;
        const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};

        try {
            const orderRes = await axios.get(
                `${SUPABASE_URL}/rest/v1/pending_decree_orders?select=*,patients(name,national_id)&id=eq.${orderId}`,
                { headers }
            );
            if (!orderRes.data || orderRes.data.length === 0) {
                window.showToast('لم يتم العثور على القرار', 'error');
                closeDeleteOrderDialog();
                return;
            }
            const order = orderRes.data[0];

            const itemsRes = await axios.get(
                `${SUPABASE_URL}/rest/v1/pending_decree_items?select=*&order_id=eq.${orderId}`,
                { headers }
            );
            const items = itemsRes.data || [];
            const totalValue = items.reduce((sum, i) => sum + (i.total_value || 0), 0);
            const deletedByUserId = getCurrentUserId();

            // 1) Archive a full copy to the review table FIRST. Only delete
            //    from the live tables once the archive write is confirmed,
            //    so a failed archive never results in silently lost data.
            await axios.post(`${SUPABASE_URL}/rest/v1/pending_decree_deletions`, {
                original_order_id: order.id,
                patient_id: order.patient_id,
                patient_name: order.patients?.name || null,
                patient_national_id: order.patients?.national_id || null,
                decree_number: order.decree_number,
                notes: order.notes || null,
                current_status: order.current_status,
                status: order.status,
                total_value: totalValue,
                items: items,
                original_created_by: order.created_by,
                original_created_at: order.created_at,
                deletion_reason: reason,
                deleted_by: deletedByUserId
            }, { headers });

            // 2) Now remove the live rows — items first, then the order.
            if (items.length > 0) {
                await axios.delete(`${SUPABASE_URL}/rest/v1/pending_decree_items?order_id=eq.${orderId}`, { headers });
            }
            await axios.delete(`${SUPABASE_URL}/rest/v1/pending_decree_orders?id=eq.${orderId}`, { headers });

            window.showToast('تم حذف القرار ونقله لسجل المراجعة', 'success');
            closeDeleteOrderDialog();
            loadPendingDecreesEnhanced();
        } catch(e) {
            console.error('Delete order error:', e);
            const serverMessage = e.response?.data?.message || e.response?.data?.hint || e.response?.data?.details;
            window.showToast('خطأ أثناء الحذف: ' + (serverMessage || e.message), 'error');
        }
    }

    function cancelEdit() {
        editingOrderId = null;
        emEditOriginalDate = '';
        document.getElementById('emEditModeIndicator').classList.add('hidden');
        const saveBtn = document.getElementById('saveMonitorBtn');
        if (saveBtn) saveBtn.innerHTML = '<i class="ri-save-line"></i> تسجيل الخدمات للمتابعة';
    }

    function clearMonitorFormEnhanced() {
        document.getElementById('emPatientSearch').value = '';
        document.getElementById('emPatientId').value = '';
        document.getElementById('emDecreeNumber').value = '';
        document.getElementById('emMonitorNotes').value = '';
        document.getElementById('cartServiceType').value = '';
        document.getElementById('cartServiceItemSearch').value = '';
        document.getElementById('cartSelectedServiceItemId').value = '';
        document.getElementById('emCartQuantity').value = '1';
        document.getElementById('cartUnitPrice').value = '';
        document.getElementById('existingServicesWarning').classList.add('hidden');
        document.getElementById('searchResults').classList.add('hidden');
        document.getElementById('searchDecreeNumber').value = '';
        document.getElementById('searchPatientName').value = '';

        cartItems = [];
        renderCartTable();
        cancelEdit();
        // The dispensing date is deliberately NOT cleared: it is set once and reused for the next entries.
        const dateEl = document.getElementById('emDispensingDate');
        if (dateEl) dateEl.value = emSessionDispensingDate;
    }

    function setupClickOutside() {
        document.addEventListener('click', function(e) {
            const patientDropdown = document.getElementById('emPatientDropdown');
            const patientInput = document.getElementById('emPatientSearch');
            if (patientDropdown && patientInput && !patientInput.contains(e.target) && !patientDropdown.contains(e.target)) {
                patientDropdown.classList.add('hidden');
            }

            const itemDropdown = document.getElementById('cartServiceItemDropdown');
            const itemInput = document.getElementById('cartServiceItemSearch');
            if (itemDropdown && itemInput && !itemInput.contains(e.target) && !itemDropdown.contains(e.target)) {
                itemDropdown.classList.add('hidden');
            }
        });
    }

    function attachEventListeners() {
        const searchInput = document.getElementById('emPatientSearch');
        if (searchInput) {
            searchInput.removeEventListener('input', searchPatientsForMonitor);
            searchInput.addEventListener('input', searchPatientsForMonitor);
        }
        setupClickOutside();
    }

    async function init() {
        console.log('🔧 Initializing Enhanced Monitor Module...');

        try {
            createEnhancedMonitorSection();

            // Expose globals immediately (before async ops) so handlers work right away
            window.searchPatientsForMonitor = searchPatientsForMonitor;
            window.selectPatientForMonitor = selectPatientForMonitor;
            window.filterCartServiceItems = filterCartServiceItems;
            window.filterCartServiceItemsBySearch = filterCartServiceItemsBySearch;
            window.showCartServiceItemsDropdown = showCartServiceItemsDropdown;
            window.selectCartServiceItem = selectCartServiceItem;
            window.emAddItemToCart = emAddItemToCart;
            window.emRemoveCartItem = emRemoveCartItem;
            window.emClearCart = emClearCart;
            window.savePendingDecreeEnhanced = savePendingDecreeEnhanced;
            window.loadPendingDecreesEnhanced = loadPendingDecreesEnhanced;
            window.exportEnhancedDecreesToExcel = exportEnhancedDecreesToExcel;
            window.viewOrderDetails = viewOrderDetails;
            window.editOrder = editOrder;
            window.markDecreeCompletedEnhanced = markDecreeCompletedEnhanced;
            window.cancelEdit = cancelEdit;
            window.emOnDispensingDateChange = emOnDispensingDateChange;
            window.clearMonitorFormEnhanced = clearMonitorFormEnhanced;
            window.checkExistingServicesForDecree = checkExistingServicesForDecree;
            window.searchExistingSubmissions = searchExistingSubmissions;
            window.openDeleteOrderDialog = openDeleteOrderDialog;
            window.closeDeleteOrderDialog = closeDeleteOrderDialog;
            window.confirmDeleteOrder = confirmDeleteOrder;
            window.toggleDeleteReasonOther = toggleDeleteReasonOther;

            // Tabs / sorting / filtering / selection / registration
            window.switchEnhancedDecreeTab = switchEnhancedDecreeTab;
            window.renderEnhancedDecreesTable = renderEnhancedDecreesTable;
            window.emSortBy = emSortBy;
            window.emSortByStatus = emSortByStatus;
            window.emSetStatusFilter = emSetStatusFilter;
            window.emOnSearchInput = emOnSearchInput;
            window.emRunSearchNow = emRunSearchNow;
            window.emClearSearch = emClearSearch;
            window.toggleEmSelectAll = toggleEmSelectAll;
            window.toggleEmRowSelect = toggleEmRowSelect;
            window.toggleEmRangeMode = toggleEmRangeMode;
            window.clearEmSelection = clearEmSelection;
            window.markPurchasingRegistered = markPurchasingRegistered;
            window.markPurchasingUnregistered = markPurchasingUnregistered;
            window.bulkMarkSelectedAsRegistered = bulkMarkSelectedAsRegistered;
            window.bulkMarkSelectedAsPending = bulkMarkSelectedAsPending;

            await loadServiceData();
            attachEventListeners();
            await loadPendingDecreesEnhanced();

            console.log('✅ Enhanced Monitor Module ready');
            window.enhancedMonitorReady = true;
        } catch(e) {
            console.error('❌ Enhanced Monitor Module failed:', e);
            window.enhancedMonitorReady = false;
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
