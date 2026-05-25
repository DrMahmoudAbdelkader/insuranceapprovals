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
    let patientSearchTimeout = null;
    let editingRevenueId = null;

    // Cache for user names
    const userNameCache = new Map();

    // OPTIMIZED: Fetch multiple user names in a single API call
    async function fetchUserNamesBatch(userIds) {
        if (!userIds || userIds.length === 0) return {};

        // Remove duplicates
        const uniqueIds = [...new Set(userIds.filter(id => id))];
        if (uniqueIds.length === 0) return {};

        const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};

        try {
            // Single API call for ALL users
            const response = await axios.get(
                `${SUPABASE_URL}/rest/v1/profiles?select=id,full_name&id=in.(${uniqueIds.join(',')})`,
                { headers: headers }
            );

            const nameMap = {};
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

    // Paginated fetcher — bypasses Supabase's default 1000-row cap
    async function fetchAllPages(baseQuery, headers) {
        const pageSize = 1000;
        let allData = [];
        let offset = 0;

        while (true) {
            const pageUrl = `${baseQuery}&limit=${pageSize}&offset=${offset}`;
            const response = await axios.get(pageUrl, { headers });
            const pageData = response.data || [];
            allData = allData.concat(pageData);
            if (pageData.length < pageSize) break;
            offset += pageSize;
            if (offset > 200000) break; // hard safety ceiling
        }

        return allData;
    }

    // Get user name by ID (with caching for any remaining individual lookups)
    async function getUserName(userId) {
        if (!userId) return 'غير معروف';

        // Check cache first
        if (userNameCache.has(userId)) {
            return userNameCache.get(userId);
        }

        const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';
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
                        <div id="revenuePatientDropdown" class="absolute z-50 w-full bg-white border rounded-lg shadow-lg max-h-60 overflow-y-auto hidden" style="top: 100%; left: 0; right: 0;"></div>
                    </div>

                    <div class="mb-4">
                        <label class="block text-sm font-medium mb-2">رقم القرار (اختياري)</label>
                        <input type="text" id="revenueDecreeNumber" placeholder="مثال: 202536047230" 
                               class="w-full p-2 border rounded-lg">
                        <p class="text-xs text-gray-500 mt-1">رقم القرار غير مطلوب - يمكن تركه فارغاً</p>
                    </div>

                    <div class="mb-4">
                        <label class="block text-sm font-medium mb-2">تاريخ تقديم الخدمة *</label>
                        <input type="date" id="revenueDate" class="w-full p-2 border rounded-lg">
                    </div>

                    <div class="mb-4">
                        <label class="block text-sm font-medium mb-2">القسم الرئيسي *</label>
                        <select id="revenueDepartment" class="w-full p-2 border rounded-lg">
                            <option value="">اختر القسم الرئيسي</option>
                        </select>
                    </div>

                    <div class="mb-4">
                        <label class="block text-sm font-medium mb-2">القسم الفرعي *</label>
                        <select id="revenueSubDepartment" class="w-full p-2 border rounded-lg">
                            <option value="">اختر القسم الفرعي</option>
                        </select>
                        <div class="mt-2 rounded-lg overflow-hidden border border-blue-200 text-xs">
                            <div class="bg-blue-600 text-white px-3 py-1 font-bold">دليل اختيار القسم الرئيسي والفرعي</div>
                            <div class="bg-emerald-50 border-b border-blue-100 px-3 py-2 flex items-start gap-2">
                                <span class="text-emerald-600 font-bold mt-0.5">●</span>
                                <div>
                                    <span class="font-bold text-emerald-700">إيراد مباشر:</span>
                                    <span class="text-gray-700"> اختر <strong>نفس القسم</strong> في الرئيسي والفرعي — القسم قدّم الخدمة <u>وحصّل</u>  إيرادها بنفسه - قام بتسميح الخدمه - .</span>
                                </div>
                            </div>
                            <div class="bg-orange-50 px-3 py-2 flex items-start gap-2">
                                <span class="text-orange-500 font-bold mt-0.5">●</span>
                                <div>
                                    <span class="font-bold text-orange-700">خدمة متقاطعة:</span>
                                    <span class="text-gray-700"> اختر <strong>قسمين مختلفين</strong> — <strong>القسم الرئيسي</strong> هو الذي <u>قدّم الخدمة</u> فعلياً، و<strong>القسم الفرعي</strong> هو الذي <u>حصّل الإيراد</u> (قام بتسميح الخدمه).</span>
                                </div>
                            </div>
                        </div>
                    </div>

                    <div class="mb-4">
                        <label class="block text-sm font-medium mb-2">الفئة المالية *</label>
                        <select id="revenueFinancialCategory" class="w-full p-2 border rounded-lg">
                            <option value="">اختر الفئة المالية</option>
                        </select>
                    </div>

                    <div class="mb-4">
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

                <div class="grid md:grid-cols-6 gap-3 mb-4">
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
                    <div class="flex items-end">
                        <button onclick="generateRevenueReport()" class="bg-indigo-600 text-white w-full py-2 rounded-lg">
                            <i class="ri-bar-chart-line"></i> عرض التقرير
                        </button>
                    </div>
                </div>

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

    // Check if current user is admin or manager (can see all data)
    async function canViewAllData() {
        const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        const userId = getCurrentUserId();

        if (!userId) return false;

        try {
            const response = await axios.get(
                `${SUPABASE_URL}/rest/v1/profiles?select=role&id=eq.${userId}`,
                { headers: headers }
            );
            if (response.data && response.data.length > 0) {
                const role = response.data[0].role;
                return role === 'admin' || role === 'manager';
            }
        } catch(e) {
            console.error('Error checking role:', e);
        }
        return false;
    }

    // Load departments and financial categories
    async function loadRevenueData() {
        const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};

        try {
            console.log('Loading departments...');
            const deptRes = await axios.get(`${SUPABASE_URL}/rest/v1/departments?select=id,name_ar&is_active=eq.true&order=name_ar.asc`, { headers });
            departments = deptRes.data;
            console.log(`Loaded ${departments.length} departments`);

            const deptSelect = document.getElementById('revenueDepartment');
            if (deptSelect) {
                deptSelect.innerHTML = '<option value="">اختر القسم الرئيسي</option>' + 
                    departments.map(d => `<option value="${d.id}">${d.name_ar}</option>`).join('');
            }

            const subDeptSelect = document.getElementById('revenueSubDepartment');
            if (subDeptSelect) {
                subDeptSelect.innerHTML = '<option value="">اختر القسم الفرعي</option>' + 
                    departments.map(d => `<option value="${d.id}">${d.name_ar}</option>`).join('');
            }

            const reportDeptSelect = document.getElementById('revenueReportDepartment');
            if (reportDeptSelect) {
                reportDeptSelect.innerHTML = '<option value="all">جميع الأقسام الرئيسية</option>' + 
                    departments.map(d => `<option value="${d.id}">${d.name_ar}</option>`).join('');
            }

            const reportSubDeptSelect = document.getElementById('revenueReportSubDepartment');
            if (reportSubDeptSelect) {
                reportSubDeptSelect.innerHTML = '<option value="all">جميع الأقسام الفرعية</option>' + 
                    departments.map(d => `<option value="${d.id}">${d.name_ar}</option>`).join('');
            }

            console.log('Loading financial categories...');
            const catRes = await axios.get(`${SUPABASE_URL}/rest/v1/financial_categories?select=*&order=category_name.asc`, { headers });
            financialCategories = catRes.data;
            console.log(`Loaded ${financialCategories.length} categories`);

            const catSelect = document.getElementById('revenueFinancialCategory');
            if (catSelect) {
                catSelect.innerHTML = '<option value="">اختر الفئة المالية</option>' + 
                    financialCategories.map(c => `<option value="${c.id}">${c.category_name}</option>`).join('');
            }

            const reportCatSelect = document.getElementById('revenueReportFinancialCategory');
            if (reportCatSelect) {
                reportCatSelect.innerHTML = '<option value="all">جميع الفئات</option>' + 
                    financialCategories.map(c => `<option value="${c.id}">${c.category_name}</option>`).join('');
            }

            console.log('✅ Revenue data loaded successfully');
        } catch(e) {
            console.error('Error loading revenue data:', e);
        }
    }

    // Load revenue entries list for editing - OPTIMIZED with batch user name fetching
    async function loadRevenueEntriesList() {
        const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        const userId = getCurrentUserId();
        const viewAll = await canViewAllData();

        // Skip if we cannot identify the user and they're not admin/manager
        if (!viewAll && !userId) return;

        try {
            let query = `${SUPABASE_URL}/rest/v1/revenue_entries?select=*,patients(name,national_id),financial_categories(category_name)&order=created_at.desc&limit=100`;

            // If not admin/manager, filter by user
            if (!viewAll) {
                query += `&created_by=eq.${userId}`;
            }

            const response = await axios.get(query, { headers: headers });
            let data = response.data;

            // Resolve department names client-side from already-loaded departments array
            data = data.map(r => ({
                ...r,
                main_department: { name_ar: departments.find(d => d.id === r.department_id)?.name_ar || '-' },
                sub_department: { name_ar: departments.find(d => d.id === r.sub_department_id)?.name_ar || '-' }
            }));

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

            const container = document.getElementById('revenueReportResults');
            if (!container) return;

            if (data.length === 0) {
                return;
            }

            const tableHtml = generateRevenueTableWithEdit(data, viewAll, userId);
            container.innerHTML = tableHtml;

        } catch(e) {
            console.error('Error loading revenue entries:', e);
        }
    }

    function generateRevenueTableWithEdit(data, viewAll = false, userId = null) {
        if (data.length === 0) {
            return '<div class="text-center text-gray-400 py-8">لا توجد إيرادات مسجلة</div>';
        }

        const totalRevenue = data.reduce((sum, r) => sum + r.total_value, 0);

        return `
            <div class="mb-4 p-3 bg-blue-50 rounded-lg flex justify-between items-center">
                <span><strong>${viewAll ? 'إجمالي إيرادات جميع المستخدمين:' : 'إجمالي إيراداتك:'}</strong> ${totalRevenue.toLocaleString()} ج.م</span>
                <span><strong>عدد العمليات:</strong> ${data.length}</span>
            </div>
            <table class="w-full text-sm border">
                <thead class="bg-gray-100 sticky top-0">
                    <tr>
                        <th class="p-2 border">التاريخ</th>
                        <th class="p-2 border">رقم القرار</th>
                        <th class="p-2 border">المريض</th>
                        <th class="p-2 border">القسم الرئيسي</th>
                        <th class="p-2 border">القسم الفرعي</th>
                        <th class="p-2 border">الفئة المالية</th>
                        <th class="p-2 border">القيمة</th>
                        ${viewAll ? '<th class="p-2 border">تم بواسطة</th>' : ''}
                        <th class="p-2 border">إجراءات</th>
                    </tr>
                </thead>
                <tbody>
                    ${data.map(r => {
                        const canDelete = viewAll || (userId && r.created_by === userId);
                        const canEdit = viewAll || (userId && r.created_by === userId);
                        return `
                        <tr class="border-b hover:bg-gray-50">
                            <td class="p-2 border">${r.revenue_date}</td>
                            <td class="p-2 border font-mono">${r.decree_number || '-'}</td>
                            <td class="p-2 border">${r.patients?.name || '-'}</td>
                            <td class="p-2 border">${r.main_department?.name_ar || '-'}</td>
                            <td class="p-2 border">${r.sub_department?.name_ar || '-'}</td>
                            <td class="p-2 border">${r.financial_categories?.category_name || '-'}</td>
                            <td class="p-2 border">${r.total_value.toLocaleString()} ج.م<\/td>
                            ${viewAll ? `<td class="p-2 border">${r.created_by_name || 'غير معروف'}<\/td>` : ''}
                            <td class="p-2 border whitespace-nowrap">
                                ${canEdit ? `<button onclick="editRevenueEntry(${r.id})" class="text-blue-500 hover:text-blue-700 text-sm ml-1"><i class="ri-edit-line"></i> تعديل<\/button>` : ''}
                                ${canDelete ? `<button onclick="deleteRevenueEntry(${r.id})" class="text-red-500 hover:text-red-700 text-sm ml-1"><i class="ri-delete-bin-line"></i> حذف<\/button>` : ''}
                            <\/td>
                        <\/tr>`;
                    }).join('')}
                </tbody>
                <tfoot class="bg-gray-100 font-bold">
                    <tr><td colspan="6" class="p-2 border text-left">الإجمالي</td><td class="p-2 border">${totalRevenue.toLocaleString()} ج.م<\/td>${viewAll ? '<td class="p-2 border"></td>' : ''}<td class="p-2 border"></td></tr>
                </tfoot>
            </table>
        `;
    }

    // Search patients with debounce for large database
    async function searchPatientsForRevenue() {
        const searchTerm = document.getElementById('revenuePatientSearch').value.trim();
        const dropdown = document.getElementById('revenuePatientDropdown');

        if (searchTerm.length < 2) {
            dropdown.classList.add('hidden');
            return;
        }

        const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';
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

    function selectPatientForRevenue(id, name, nationalId) {
        document.getElementById('revenuePatientSearch').value = `${name} (${nationalId})`;
        document.getElementById('revenuePatientId').value = id;
        document.getElementById('revenuePatientDropdown').classList.add('hidden');
    }

    // Edit revenue entry
    async function editRevenueEntry(id) {
        const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};

        try {
            const response = await axios.get(
                `${SUPABASE_URL}/rest/v1/revenue_entries?select=*,patients(id,name,national_id)&id=eq.${id}`,
                { headers: headers }
            );

            if (response.data && response.data.length > 0) {
                const entry = response.data[0];

                editingRevenueId = entry.id;

                document.getElementById('revenuePatientId').value = entry.patient_id;
                document.getElementById('revenuePatientSearch').value = `${entry.patients?.name} (${entry.patients?.national_id})`;
                document.getElementById('revenueDecreeNumber').value = entry.decree_number || '';
                document.getElementById('revenueDate').value = entry.revenue_date;
                document.getElementById('revenueDepartment').value = entry.department_id;
                document.getElementById('revenueSubDepartment').value = entry.sub_department_id || '';
                document.getElementById('revenueFinancialCategory').value = entry.financial_category_id;
                document.getElementById('revenueValue').value = entry.total_value;
                document.getElementById('revenueNotes').value = entry.notes || '';

                document.getElementById('editModeIndicator').classList.remove('hidden');
                document.getElementById('saveRevenueBtn').innerHTML = '<i class="ri-save-line"></i> تحديث الإيراد';
                document.getElementById('cancelEditBtn').classList.remove('hidden');

                document.getElementById('revenueSection').scrollIntoView({ behavior: 'smooth' });

                window.showToast('يمكنك الآن تعديل البيانات', 'info');
            }
        } catch(e) {
            console.error('Error loading entry for edit:', e);
            window.showToast('خطأ في تحميل البيانات للتعديل', 'error');
        }
    }

    // Delete revenue entry (own entries for staff; any entry for admin/manager)
    async function deleteRevenueEntry(id) {
        if (!confirm('هل أنت متأكد من حذف هذا الإيراد؟ لا يمكن التراجع عن هذه العملية.')) return;

        const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        const userId = getCurrentUserId();
        const viewAll = await canViewAllData();

        try {
            let url = `${SUPABASE_URL}/rest/v1/revenue_entries?id=eq.${id}`;
            // Non-admin users can only delete their own entries — add created_by filter as safety
            if (!viewAll && userId) {
                url += `&created_by=eq.${userId}`;
            }

            await axios.delete(url, { headers });
            window.showToast('تم حذف الإيراد بنجاح', 'success');
            loadRevenueEntriesList();
            loadTodayStats();
        } catch(e) {
            console.error('Error deleting entry:', e);
            window.showToast('خطأ في حذف الإيراد', 'error');
        }
    }

    // Cancel edit
    function cancelEditRevenue() {
        editingRevenueId = null;
        clearRevenueForm();
        document.getElementById('editModeIndicator').classList.add('hidden');
        document.getElementById('saveRevenueBtn').innerHTML = '<i class="ri-save-line"></i> تسجيل الإيراد';
        document.getElementById('cancelEditBtn').classList.add('hidden');
        loadRevenueEntriesList();
    }

    // Save or update revenue entry
    async function saveRevenueEntry() {
        const patientId = document.getElementById('revenuePatientId').value;
        const decreeNumber = document.getElementById('revenueDecreeNumber').value.trim();
        const revenueDate = document.getElementById('revenueDate').value;
        const departmentId = document.getElementById('revenueDepartment').value;
        const subDepartmentId = document.getElementById('revenueSubDepartment').value;
        const financialCategoryId = document.getElementById('revenueFinancialCategory').value;
        const totalValue = document.getElementById('revenueValue').value;
        const notes = document.getElementById('revenueNotes').value;

        if (!patientId) {
            window.showToast('الرجاء اختيار مريض', 'error');
            return;
        }
        if (!revenueDate) {
            window.showToast('الرجاء اختيار تاريخ الخدمة', 'error');
            return;
        }
        if (!departmentId) {
            window.showToast('الرجاء اختيار القسم الرئيسي', 'error');
            return;
        }
        if (!subDepartmentId) {
            window.showToast('الرجاء اختيار القسم الفرعي', 'error');
            return;
        }
        if (!financialCategoryId) {
            window.showToast('الرجاء اختيار الفئة المالية', 'error');
            return;
        }
        if (!totalValue || parseFloat(totalValue) <= 0) {
            window.showToast('الرجاء إدخال قيمة صحيحة للإيراد', 'error');
            return;
        }

        const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        const userId = getCurrentUserId();

        const revenueData = {
            patient_id: parseInt(patientId),
            revenue_date: revenueDate,
            department_id: parseInt(departmentId),
            financial_category_id: parseInt(financialCategoryId),
            total_value: parseFloat(totalValue),
            notes: notes || null,
            created_by: userId
        };

        if (decreeNumber) {
            revenueData.decree_number = decreeNumber;
        }

        revenueData.sub_department_id = parseInt(subDepartmentId);

        try {
            if (editingRevenueId) {
                await axios.patch(`${SUPABASE_URL}/rest/v1/revenue_entries?id=eq.${editingRevenueId}`, revenueData, { headers: headers });
                window.showToast('تم تحديث الإيراد بنجاح', 'success');
                cancelEditRevenue();
            } else {
                await axios.post(`${SUPABASE_URL}/rest/v1/revenue_entries`, revenueData, { headers: headers });
                window.showToast('تم تسجيل الإيراد بنجاح', 'success');
                clearRevenueForm();
            }

            loadTodayStats();

            if (document.getElementById('revenueReportStartDate').value && document.getElementById('revenueReportEndDate').value) {
                generateRevenueReport();
            }

            loadRevenueEntriesList();

        } catch(e) {
            console.error('Save error:', e);
            window.showToast('خطأ في التسجيل: ' + (e.response?.data?.message || e.message), 'error');
        }
    }

    function clearRevenueForm() {
        document.getElementById('revenuePatientSearch').value = '';
        document.getElementById('revenuePatientId').value = '';
        document.getElementById('revenueDecreeNumber').value = '';
        document.getElementById('revenueDate').value = new Date().toISOString().split('T')[0];
        document.getElementById('revenueDepartment').value = '';
        document.getElementById('revenueSubDepartment').value = '';
        document.getElementById('revenueFinancialCategory').value = '';
        document.getElementById('revenueValue').value = '';
        document.getElementById('revenueNotes').value = '';
    }

    // Load today's statistics
    async function loadTodayStats() {
        const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';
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

    // Generate revenue report - OPTIMIZED with batch user name fetching
    async function generateRevenueReport() {
        const startDate = document.getElementById('revenueReportStartDate').value;
        const endDate = document.getElementById('revenueReportEndDate').value;
        const departmentId = document.getElementById('revenueReportDepartment').value;
        const subDepartmentId = document.getElementById('revenueReportSubDepartment').value;
        const financialCategoryId = document.getElementById('revenueReportFinancialCategory').value;

        if (!startDate || !endDate) {
            window.showToast('الرجاء اختيار الفترة الزمنية', 'error');
            return;
        }

        const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        const userId = getCurrentUserId();
        const viewAll = await canViewAllData();

        if (!viewAll && !userId) {
            window.showToast('الرجاء تسجيل الدخول لعرض التقرير', 'error');
            return;
        }

        try {
            let query = `${SUPABASE_URL}/rest/v1/revenue_entries?select=*,patients(name,national_id),financial_categories(category_name)&revenue_date=gte.${startDate}&revenue_date=lte.${endDate}&order=revenue_date.desc`;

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
            }

            // Use paginated fetch to get ALL rows beyond the default 1000-row Supabase cap
            let data = await fetchAllPages(query, headers);

            // Resolve department names client-side from already-loaded departments array
            data = data.map(r => ({
                ...r,
                main_department: { name_ar: departments.find(d => d.id === r.department_id)?.name_ar || '-' },
                sub_department: { name_ar: departments.find(d => d.id === r.sub_department_id)?.name_ar || '-' }
            }));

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

            const totalRevenue = currentRevenueData.reduce((sum, r) => sum + r.total_value, 0);
            const totalPatients = new Set(currentRevenueData.map(r => r.patient_id)).size;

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

            function buildRevenueTable(rows, color) {
                if (rows.length === 0) return '<div class="text-center text-gray-400 py-4">لا توجد إدخالات</div>';
                const subTotal = rows.reduce((s, r) => s + r.total_value, 0);
                const colSpanBase = viewAll ? 9 : 8;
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
                            <th class="p-2 border">القيمة (ج.م)</th>
                            ${viewAll ? '<th class="p-2 border">تم بواسطة</th>' : ''}
                            <th class="p-2 border">ملاحظات</th>
                            <th class="p-2 border">إجراءات</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${rows.map(r => `
                            <tr class="border-b hover:bg-gray-50">
                                <td class="p-2 border">${r.revenue_date}<\/td>
                                <td class="p-2 border font-mono">${r.decree_number || '-'}<\/td>
                                <td class="p-2 border">${r.patients?.name || '-'}<\/td>
                                <td class="p-2 border">${r.patients?.national_id || '-'}<\/td>
                                <td class="p-2 border">${r.main_department?.name_ar || '-'}<\/td>
                                <td class="p-2 border">${r.sub_department?.name_ar || '-'}<\/td>
                                <td class="p-2 border">${r.financial_categories?.category_name || '-'}<\/td>
                                <td class="p-2 border font-bold">${r.total_value.toLocaleString()} ج.م<\/td>
                                ${viewAll ? `<td class="p-2 border">${r.created_by_name}<\/td>` : ''}
                                <td class="p-2 border">${r.notes || '-'}<\/td>
                                <td class="p-2 border">
                                    <button onclick="editRevenueEntry(${r.id})" class="text-blue-500 hover:text-blue-700 text-sm"><i class="ri-edit-line"><\/i> تعديل<\/button>
                                <\/td>
                            <\/tr>
                        `).join('')}
                    </tbody>
                    <tfoot class="bg-gray-100 font-bold">
                        <tr><td colspan="${colSpanBase}" class="p-2 border text-left">الإجمالي (${rows.length} عملية)<\/td><td class="p-2 border">${subTotal.toLocaleString()} ج.م<\/td><td colspan="2" class="p-2 border"><\/td><\/tr>
                    </tfoot>
                </table>
                </div>`;
            }

            document.getElementById('revenueReportResults').innerHTML = `
                <div class="mb-6">
                    <div class="flex items-center gap-2 mb-3">
                        <span class="inline-block w-3 h-3 rounded-full bg-emerald-500"></span>
                        <h3 class="font-bold text-emerald-700">الإيرادات المباشرة <span class="text-gray-500 font-normal text-sm">(القسم المقدم = القسم المحصل)</span></h3>
                        <span class="ml-auto text-sm font-bold text-emerald-700">${directData.reduce((s,r)=>s+r.total_value,0).toLocaleString()} ج.م</span>
                    </div>
                    ${buildRevenueTable(directData, 'emerald')}
                </div>
                <div>
                    <div class="flex items-center gap-2 mb-3">
                        <span class="inline-block w-3 h-3 rounded-full bg-orange-500"></span>
                        <h3 class="font-bold text-orange-700">الخدمات المتقاطعة <span class="text-gray-500 font-normal text-sm">(قسم مقدم الخدمة يختلف عن قسم التحصيل)</span></h3>
                        <span class="ml-auto text-sm font-bold text-orange-700">${crossData.reduce((s,r)=>s+r.total_value,0).toLocaleString()} ج.م</span>
                    </div>
                    ${buildRevenueTable(crossData, 'orange')}
                </div>
            `;

        } catch(e) {
            console.error('Report error:', e);
            window.showToast('خطأ في إنشاء التقرير: ' + (e.response?.data?.message || e.message), 'error');
        }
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
        const content = document.getElementById('revenueReportResults').innerHTML;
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
        });
    }

    function attachEventListeners() {
        const searchInput = document.getElementById('revenuePatientSearch');
        if (searchInput) {
            searchInput.removeEventListener('input', searchPatientsForRevenue);
            searchInput.addEventListener('input', searchPatientsForRevenue);
        }

        const today = new Date().toISOString().split('T')[0];
        const dateInput = document.getElementById('revenueDate');
        if (dateInput) dateInput.value = today;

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
            await loadRevenueData();
            attachEventListeners();
            await loadTodayStats();
            await generateRevenueReport();
            await loadRevenueEntriesList();

            window.searchPatientsForRevenue = searchPatientsForRevenue;
            window.selectPatientForRevenue = selectPatientForRevenue;
            window.saveRevenueEntry = saveRevenueEntry;
            window.editRevenueEntry = editRevenueEntry;
            window.cancelEditRevenue = cancelEditRevenue;
            window.deleteRevenueEntry = deleteRevenueEntry;
            window.generateRevenueReport = generateRevenueReport;
            window.exportDirectToExcel = exportDirectToExcel;
            window.exportCrossToExcel = exportCrossToExcel;
            window.printRevenueReport = printRevenueReport;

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