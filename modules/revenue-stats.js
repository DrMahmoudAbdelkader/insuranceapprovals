/**
 * Revenue Statistics Module - Advanced Revenue Analysis
 * CORRECT LOGIC:
 * - Actual Collected Revenue: main_dept = sub_dept
 * - Total Services Provided: main_dept = department (all records)
 * - Cross-Department Services: main_dept ≠ sub_dept
 * - Gap Analysis: Services Provided - Collected Revenue
 * OPTIMIZED: Batch API calls, proper error handling
 */

(function() {
    console.log('📊 Revenue Statistics Module loading...');

    window.revenueStatsReady = false;

    let departments = [];
    let financialCategories = [];
    let currentStatsData = [];
    let currentReportType = 'full';

    // Paginated fetch — bypasses Supabase default 1000-row cap
    async function fetchAllPages(baseQuery, headers) {
        const PAGE_SIZE = 1000;
        let offset = 0;
        let allRows = [];
        while (true) {
            const url = `${baseQuery}&limit=${PAGE_SIZE}&offset=${offset}`;
            const response = await axios.get(url, { headers });
            const rows = response.data || [];
            allRows = allRows.concat(rows);
            if (rows.length < PAGE_SIZE) break;
            offset += PAGE_SIZE;
        }
        return allRows;
    }

    // Cache for user names
    const userNameCache = new Map();

    // Create the statistics section
    function createRevenueStatsSection() {
        const mainContainer = document.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen');
        if (!mainContainer) return false;

        if (document.getElementById('revenueStatsSection')) return true;

        const statsSection = document.createElement('div');
        statsSection.id = 'revenueStatsSection';
        statsSection.className = 'section hidden';
        statsSection.innerHTML = `
            <div class="bg-white rounded-xl shadow p-6 mb-6">
                <h2 class="text-2xl font-bold mb-6">📈 التحليلات الإحصائية للإيرادات</h2>

                <!-- Date Range Selection -->
                <div class="grid md:grid-cols-5 gap-4 mb-6">
                    <div>
                        <label class="block text-sm font-medium mb-2">من تاريخ</label>
                        <input type="date" id="statsStartDate" class="w-full p-2 border rounded-lg">
                    </div>
                    <div>
                        <label class="block text-sm font-medium mb-2">إلى تاريخ</label>
                        <input type="date" id="statsEndDate" class="w-full p-2 border rounded-lg">
                    </div>
                    <div>
                        <label class="block text-sm font-medium mb-2">نوع التقرير</label>
                        <select id="reportType" class="w-full p-2 border rounded-lg bg-gray-50 text-gray-500 cursor-default" disabled>
                            <option value="full">تقرير موحد كامل</option>
                        </select>
                    </div>
                    <div>
                        <label class="block text-sm font-medium mb-2">عرض حسب</label>
                        <select id="viewBy" class="w-full p-2 border rounded-lg">
                            <option value="summary">ملخص</option>
                            <option value="daily">تفصيل يومي</option>
                            <option value="both">ملخص وتفصيل يومي</option>
                        </select>
                    </div>
                    <div class="flex items-end">
                        <button onclick="generateRevenueStats()" class="bg-indigo-600 text-white w-full py-2 rounded-lg">
                            <i class="ri-bar-chart-line"></i> إنشاء التحليل
                        </button>
                    </div>
                </div>

                <!-- Export Buttons -->
                <div class="flex gap-3 mb-6">
                    <button onclick="exportStatsToExcel()" class="bg-emerald-600 text-white px-4 py-2 rounded-lg text-sm">
                        <i class="ri-file-excel-line"></i> تصدير Excel (كامل)
                    </button>
                    <button onclick="exportCurrentReportToExcel()" class="bg-blue-600 text-white px-4 py-2 rounded-lg text-sm">
                        <i class="ri-file-excel-line"></i> تصدير التقرير الحالي
                    </button>
                    <button onclick="printRevenueStats()" class="bg-gray-600 text-white px-4 py-2 rounded-lg text-sm">
                        <i class="ri-printer-line"></i> طباعة
                    </button>
                </div>

                <!-- Summary Cards -->
                <div id="statsSummaryCards" class="grid grid-cols-2 md:grid-cols-5 gap-4 mb-6"></div>

                <!-- Results Container -->
                <div id="statsResults" class="space-y-8">
                    <div class="text-center text-gray-400 py-8">اختر الفترة الزمنية ثم اضغط إنشاء التحليل</div>
                </div>
            </div>
        `;

        mainContainer.appendChild(statsSection);
        console.log('✅ Revenue Statistics section created');

        addSidebarButton();

        return true;
    }

    function addSidebarButton() {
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

        if (document.querySelector('button[data-module="revenueStatsSection"]')) return true;

        const button = document.createElement('button');
        button.setAttribute('data-module', 'revenueStatsSection');
        button.className = 'sidebar-btn w-full text-right p-3 rounded-lg hover:bg-gray-100 flex items-center justify-between';
        button.innerHTML = `<span>📈 تحليلات الإيرادات</span><i class="ri-bar-chart-2-line"></i>`;
        button.onclick = () => {
            document.querySelectorAll('.section').forEach(sec => sec.classList.add('hidden'));
            const section = document.getElementById('revenueStatsSection');
            if (section) section.classList.remove('hidden');
            // Set default dates to current month
            const now = new Date();
            const firstDay = new Date(now.getFullYear(), now.getMonth(), 1).toISOString().split('T')[0];
            const lastDay = new Date(now.getFullYear(), now.getMonth() + 1, 0).toISOString().split('T')[0];
            document.getElementById('statsStartDate').value = firstDay;
            document.getElementById('statsEndDate').value = lastDay;
            generateRevenueStats();
        };
        sidebar.appendChild(button);
        console.log('✅ Revenue Statistics sidebar button added');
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
                if (payload.sub) return payload.sub;
            } catch(e) {}
        }
        return null;
    }

    // OPTIMIZED: Fetch multiple user names in a single API call
    async function fetchUserNamesBatch(userIds) {
        if (!userIds || userIds.length === 0) return {};
        const uniqueIds = [...new Set(userIds.filter(id => id))];
        if (uniqueIds.length === 0) return {};

        const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};

        try {
            const response = await axios.get(
                `${SUPABASE_URL}/rest/v1/profiles?select=id,full_name&id=in.(${uniqueIds.join(',')})`,
                { headers: headers }
            );
            const nameMap = {};
            response.data.forEach(profile => {
                nameMap[profile.id] = profile.full_name || 'غير معروف';
                userNameCache.set(profile.id, profile.full_name || 'غير معروف');
            });
            uniqueIds.forEach(id => { if (!nameMap[id]) nameMap[id] = 'غير معروف'; });
            return nameMap;
        } catch(e) {
            console.error('Error fetching user names batch:', e);
            const fallback = {};
            uniqueIds.forEach(id => fallback[id] = 'غير معروف');
            return fallback;
        }
    }

    // Get user name with caching
    async function getUserName(userId) {
        if (!userId) return 'غير معروف';
        if (userNameCache.has(userId)) return userNameCache.get(userId);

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
            userNameCache.set(userId, name);
            return name;
        } catch(e) {
            return 'غير معروف';
        }
    }

    // Check if user can view all data
    async function canViewAllData() {
        const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        const userId = getCurrentUserId();
        if (!userId) return false;

        try {
            if (window.currentUserProfile && window.currentUserProfile.role) {
                return window.currentUserProfile.role === 'admin' || window.currentUserProfile.role === 'manager';
            }
            const response = await axios.get(
                `${SUPABASE_URL}/rest/v1/profiles?select=role&id=eq.${userId}`,
                { headers: headers }
            );
            if (response.data && response.data.length > 0) {
                const role = response.data[0].role;
                return role === 'admin' || role === 'manager';
            }
        } catch(e) {}
        return false;
    }

    function toggleReportType() {
        currentReportType = document.getElementById('reportType').value;
    }

    // Load departments and financial categories
    async function loadStatsData() {
        const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};

        try {
            const deptRes = await axios.get(`${SUPABASE_URL}/rest/v1/departments?select=id,name_ar&is_active=eq.true&order=name_ar.asc`, { headers });
            departments = deptRes.data;

            const catRes = await axios.get(`${SUPABASE_URL}/rest/v1/financial_categories?select=id,category_name&order=category_name.asc`, { headers });
            financialCategories = catRes.data;

            console.log(`Loaded ${departments.length} departments and ${financialCategories.length} categories`);
        } catch(e) {
            console.error('Error loading stats data:', e);
        }
    }

    // Generate revenue statistics
    async function generateRevenueStats() {
        const startDate = document.getElementById('statsStartDate').value;
        const endDate = document.getElementById('statsEndDate').value;
        const viewBy = document.getElementById('viewBy').value;

        if (!startDate || !endDate) {
            window.showToast('الرجاء اختيار الفترة الزمنية', 'error');
            return;
        }

        const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        const viewAll = await canViewAllData();
        const userId = getCurrentUserId();

        try {
            if (!viewAll && !userId) {
                document.getElementById('statsResults').innerHTML = '<div class="text-center text-gray-400 py-8">الرجاء تسجيل الدخول لعرض الإحصائيات</div>';
                return;
            }

            let query = `${SUPABASE_URL}/rest/v1/revenue_entries?select=*,patients(name,national_id),financial_categories(category_name)&revenue_date=gte.${startDate}&revenue_date=lte.${endDate}&order=revenue_date.asc`;

            if (!viewAll) {
                query += `&created_by=eq.${userId}`;
            }

            let data = await fetchAllPages(query, headers);

            // Resolve department names client-side from already-loaded departments array
            data = data.map(r => ({
                ...r,
                main_department: { name_ar: departments.find(d => d.id === r.department_id)?.name_ar || '-' },
                sub_department: { name_ar: departments.find(d => d.id === r.sub_department_id)?.name_ar || '-' }
            }));

            currentStatsData = data;

            if (data.length === 0) {
                document.getElementById('statsResults').innerHTML = '<div class="text-center text-gray-400 py-8">لا توجد بيانات في هذه الفترة</div>';
                document.getElementById('statsSummaryCards').innerHTML = '';
                return;
            }

            // Calculate summary cards
            const totalCollected = calculateCollectedRevenue(data);
            const totalProvided = calculateTotalServicesProvided(data);
            const totalCross = calculateCrossServices(data);
            const totalPatients = new Set(data.map(r => r.patient_id)).size;
            const uniqueDays = new Set(data.map(r => r.revenue_date)).size;

            document.getElementById('statsSummaryCards').innerHTML = `
                <div class="bg-blue-50 p-3 rounded-lg text-center">
                    <div class="text-xl font-bold text-blue-600">${totalCollected.toLocaleString()} ج.م</div>
                    <div class="text-xs text-gray-600">الإيرادات المحصلة</div>
                </div>
                <div class="bg-green-50 p-3 rounded-lg text-center">
                    <div class="text-xl font-bold text-green-600">${totalProvided.toLocaleString()} ج.م</div>
                    <div class="text-xs text-gray-600">الخدمات المقدمة</div>
                </div>
                <div class="bg-orange-50 p-3 rounded-lg text-center">
                    <div class="text-xl font-bold text-orange-600">${totalCross.toLocaleString()} ج.م</div>
                    <div class="text-xs text-gray-600">خدمات متقاطعة</div>
                </div>
                <div class="bg-purple-50 p-3 rounded-lg text-center">
                    <div class="text-xl font-bold text-purple-600">${totalPatients}</div>
                    <div class="text-xs text-gray-600">عدد المرضى</div>
                </div>
                <div class="bg-cyan-50 p-3 rounded-lg text-center">
                    <div class="text-xl font-bold text-cyan-600">${uniqueDays}</div>
                    <div class="text-xs text-gray-600">عدد الأيام</div>
                </div>
            `;

            // Generate consolidated reports
            let resultsHtml = '';
            const viewBy = document.getElementById('viewBy').value;

            resultsHtml += generateMasterPivotTable(data, startDate, endDate);
            resultsHtml += generateCrossFlowMatrix(data, startDate, endDate);
            resultsHtml += generateFinancialBreakdown(data, startDate, endDate);
            if (viewBy === 'daily' || viewBy === 'both') {
                resultsHtml += generateDailyBreakdown(data, startDate, endDate);
            }

            document.getElementById('statsResults').innerHTML = resultsHtml;

        } catch(e) {
            console.error('Stats generation error:', e);
            window.showToast('خطأ في إنشاء التحليل: ' + (e.response?.data?.message || e.message), 'error');
        }
    }

    // Calculate Collected Revenue (main_dept = sub_dept)
    function calculateCollectedRevenue(data) {
        return data.filter(r => r.department_id === r.sub_department_id || !r.sub_department_id)
                   .reduce((sum, r) => sum + r.total_value, 0);
    }

    // Calculate Total Services Provided (all records where main_dept = department)
    function calculateTotalServicesProvided(data) {
        return data.reduce((sum, r) => sum + r.total_value, 0);
    }

    // Calculate Cross Services (main_dept ≠ sub_dept)
    function calculateCrossServices(data) {
        return data.filter(r => r.department_id !== r.sub_department_id && r.sub_department_id)
                   .reduce((sum, r) => sum + r.total_value, 0);
    }

    
    // ============================================================
    // MASTER PIVOT REPORT — builds all dept stats in one pass
    // ============================================================
    function buildDeptStats(data) {
        // Per-dept accumulators
        const totalProvided   = {};   // all records (main_dept)
        const ownCollected    = {};   // main == sub
        const crossGiven      = {};   // main != sub  → from main's perspective
        const crossReceived   = {};   // main != sub  → from sub's perspective

        data.forEach(r => {
            const main = r.main_department?.name_ar || 'غير معروف';
            const sub  = r.sub_department?.name_ar  || null;
            const val  = r.total_value || 0;
            const isCross = sub && r.department_id !== r.sub_department_id;

            // Every record contributes to the providing dept's total
            totalProvided[main] = (totalProvided[main] || 0) + val;

            if (!isCross) {
                // Same dept provides AND collects
                ownCollected[main] = (ownCollected[main] || 0) + val;
            } else {
                // Cross: main provided, sub collects
                crossGiven[main]        = (crossGiven[main]      || 0) + val;
                crossReceived[sub]      = (crossReceived[sub]    || 0) + val;
                // Ensure sub also appears in totalProvided keys if not already
                if (totalProvided[sub] === undefined) totalProvided[sub] = 0;
                if (ownCollected[sub]  === undefined) ownCollected[sub]  = 0;
                if (crossGiven[sub]    === undefined) crossGiven[sub]    = 0;
            }
        });

        const allDepts = [...new Set([
            ...Object.keys(totalProvided),
            ...Object.keys(crossReceived)
        ])].sort();

        return allDepts.map(dept => {
            const provided  = totalProvided[dept]  || 0;
            const own       = ownCollected[dept]   || 0;
            const given     = crossGiven[dept]     || 0;
            const received  = crossReceived[dept]  || 0;
            const net       = own + received;
            const gap       = given - received;   // +ve = net donor; -ve = net receiver
            return { dept, provided, own, given, received, net, gap };
        });
    }

    function buildCrossMatrix(data) {
        const crossData = data.filter(r => r.department_id !== r.sub_department_id && r.sub_department_id);
        const matrix    = {};   // matrix[main][sub] = value
        const mains     = new Set();
        const subs      = new Set();

        crossData.forEach(r => {
            const main = r.main_department?.name_ar || 'غير معروف';
            const sub  = r.sub_department?.name_ar  || 'غير معروف';
            if (!matrix[main]) matrix[main] = {};
            matrix[main][sub] = (matrix[main][sub] || 0) + r.total_value;
            mains.add(main);
            subs.add(sub);
        });

        return {
            matrix,
            mains: [...mains].sort(),
            subs:  [...subs].sort(),
            total: crossData.reduce((s, r) => s + r.total_value, 0)
        };
    }

    // ============================================================
    // UI: Master Pivot Table
    // ============================================================
    function generateMasterPivotTable(data, startDate, endDate) {
        const stats = buildDeptStats(data);
        const grandTotal = stats.reduce((s, r) => s + r.provided, 0);
        const grandNet   = stats.reduce((s, r) => s + r.net,      0);

        const rows = stats.map(r => {
            const pct     = grandTotal > 0 ? ((r.provided / grandTotal) * 100).toFixed(1) : '0.0';
            const gapAbs  = Math.abs(r.gap);
            const gapSign = r.gap > 0 ? '+' : r.gap < 0 ? '-' : '';
            const gapColor = r.gap > 0 ? 'text-amber-600' : r.gap < 0 ? 'text-blue-600' : 'text-green-600';
            const gapLabel = r.gap > 0 ? 'منح أكثر مما حصّل' : r.gap < 0 ? 'حصّل أكثر مما قدّم' : 'متوازن';
            const gapBadge = r.gap > 0 ? 'bg-amber-50 border-amber-300' : r.gap < 0 ? 'bg-blue-50 border-blue-300' : 'bg-green-50 border-green-300';

            return `
                <tr class="border-b hover:bg-gray-50">
                    <td class="p-2 border font-semibold">${r.dept}</td>
                    <td class="p-2 border text-left font-bold text-gray-800">${r.provided.toLocaleString()}</td>
                    <td class="p-2 border text-left text-blue-700">${r.own.toLocaleString()}</td>
                    <td class="p-2 border text-left text-amber-700">${r.given.toLocaleString()}</td>
                    <td class="p-2 border text-left text-indigo-700">${r.received.toLocaleString()}</td>
                    <td class="p-2 border text-left font-bold text-green-700">${r.net.toLocaleString()}</td>
                    <td class="p-2 border text-left">
                        <span class="px-2 py-0.5 rounded border text-xs font-semibold ${gapBadge} ${gapColor}">
                            ${gapSign}${gapAbs.toLocaleString()}
                        </span>
                        <div class="text-xs text-gray-400 mt-0.5">${gapLabel}</div>
                    </td>
                    <td class="p-2 border text-left text-gray-500">${pct}%</td>
                </tr>`;
        }).join('');

        return `
            <div class="bg-white rounded-xl shadow overflow-hidden mb-6">
                <div class="p-4 bg-gradient-to-l from-indigo-50 to-blue-50 border-b flex justify-between items-center">
                    <div>
                        <h3 class="text-xl font-bold text-gray-800">📊 جدول الإيرادات الموحد — كل الأقسام</h3>
                        <p class="text-sm text-gray-500 mt-1">الفترة: ${startDate} → ${endDate}</p>
                    </div>
                    <div class="text-right text-xs text-gray-500 leading-6">
                        <div><span class="inline-block w-3 h-3 rounded-sm bg-blue-100 border border-blue-300 ml-1"></span>الإيرادات المحصلة الخاصة</div>
                        <div><span class="inline-block w-3 h-3 rounded-sm bg-amber-100 border border-amber-300 ml-1"></span>منحها للأقسام الأخرى</div>
                        <div><span class="inline-block w-3 h-3 rounded-sm bg-indigo-100 border border-indigo-300 ml-1"></span>حصل عليها من أقسام أخرى</div>
                    </div>
                </div>
                <div class="overflow-x-auto">
                    <table class="w-full text-sm border-collapse">
                        <thead>
                            <tr class="bg-gray-100 text-gray-700">
                                <th class="p-2 border text-right font-bold">القسم</th>
                                <th class="p-2 border text-right">إجمالي الخدمات المقدمة (ج.م)</th>
                                <th class="p-2 border text-right bg-blue-50">الإيرادات المحصلة الخاصة (ج.م)</th>
                                <th class="p-2 border text-right bg-amber-50">منحها للأقسام الأخرى (ج.م)</th>
                                <th class="p-2 border text-right bg-indigo-50">حصل عليها من الأقسام الأخرى (ج.م)</th>
                                <th class="p-2 border text-right bg-green-50">صافي الإيراد الفعلي (ج.م)</th>
                                <th class="p-2 border text-right">الفجوة (منح − حصّل)</th>
                                <th class="p-2 border text-right">% من الإجمالي</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${rows}
                            <tr class="bg-gray-100 font-bold text-sm">
                                <td class="p-2 border">الإجمالي</td>
                                <td class="p-2 border text-left">${grandTotal.toLocaleString()} ج.م</td>
                                <td class="p-2 border text-left bg-blue-50">${stats.reduce((s,r)=>s+r.own,0).toLocaleString()} ج.م</td>
                                <td class="p-2 border text-left bg-amber-50">${stats.reduce((s,r)=>s+r.given,0).toLocaleString()} ج.م</td>
                                <td class="p-2 border text-left bg-indigo-50">${stats.reduce((s,r)=>s+r.received,0).toLocaleString()} ج.م</td>
                                <td class="p-2 border text-left bg-green-50">${grandNet.toLocaleString()} ج.م</td>
                                <td class="p-2 border">—</td>
                                <td class="p-2 border text-left">100%</td>
                            </tr>
                        </tbody>
                    </table>
                </div>
                <div class="p-3 bg-gray-50 border-t text-xs text-gray-600 grid grid-cols-2 md:grid-cols-4 gap-3">
                    <div class="flex items-start gap-1"><span class="text-gray-800 font-semibold">إجمالي الخدمات المقدمة:</span> جميع السجلات التي قدّمها القسم، بصرف النظر عن من يحصّل الإيراد</div>
                    <div class="flex items-start gap-1"><span class="text-blue-700 font-semibold">الإيرادات المحصلة الخاصة:</span> القسم قدّم الخدمة وحصّل إيرادها بنفسه (القسم الرئيسي = الفرعي)</div>
                    <div class="flex items-start gap-1"><span class="text-amber-700 font-semibold">منحها للأقسام الأخرى:</span> قدّم الخدمة لكن قسم آخر يحصّل إيرادها</div>
                    <div class="flex items-start gap-1"><span class="text-indigo-700 font-semibold">صافي الإيراد الفعلي:</span> ما يحصّله القسم فعلياً = محصّل خاص + حصّله من خدمات أقسام أخرى</div>
                </div>
            </div>`;
    }

    // ============================================================
    // UI: Cross-Flow Matrix
    // ============================================================
    function generateCrossFlowMatrix(data, startDate, endDate) {
        const { matrix, mains, subs, total } = buildCrossMatrix(data);

        if (!mains.length) {
            return `
                <div class="bg-white rounded-xl shadow overflow-hidden mb-6">
                    <div class="p-4 bg-orange-50 border-b">
                        <h3 class="text-xl font-bold">🔄 مصفوفة تدفق الخدمات المتقاطعة</h3>
                    </div>
                    <div class="p-8 text-center text-gray-400">لا توجد خدمات متقاطعة في هذه الفترة</div>
                </div>`;
        }

        // All depts that appear in either row or column
        const allDepts = [...new Set([...mains, ...subs])].sort();

        // Header row
        const headerCols = allDepts.map(d => `<th class="p-2 border text-right bg-indigo-50 text-xs">${d}<br><span class="text-gray-400 font-normal">(محصّل)</span></th>`).join('');

        // Data rows
        const dataRows = mains.map(main => {
            const rowTotal = Object.values(matrix[main] || {}).reduce((a, b) => a + b, 0);
            const cells = allDepts.map(sub => {
                const val = (matrix[main]?.[sub]) || 0;
                if (val === 0) return `<td class="p-2 border text-center text-gray-200">—</td>`;
                return `<td class="p-2 border text-left text-amber-700 font-semibold">${val.toLocaleString()}</td>`;
            }).join('');
            return `<tr class="border-b hover:bg-gray-50">
                <td class="p-2 border font-semibold bg-amber-50">${main}<br><span class="text-xs text-gray-400 font-normal">(مقدّم)</span></td>
                ${cells}
                <td class="p-2 border text-left font-bold text-amber-800 bg-amber-50">${rowTotal.toLocaleString()}</td>
            </tr>`;
        }).join('');

        // Column totals
        const colTotals = allDepts.map(sub => {
            const t = mains.reduce((s, main) => s + (matrix[main]?.[sub] || 0), 0);
            return `<td class="p-2 border text-left font-bold text-indigo-700 bg-indigo-50">${t > 0 ? t.toLocaleString() : '—'}</td>`;
        }).join('');

        return `
            <div class="bg-white rounded-xl shadow overflow-hidden mb-6">
                <div class="p-4 bg-orange-50 border-b">
                    <h3 class="text-xl font-bold text-gray-800">🔄 مصفوفة تدفق الخدمات المتقاطعة</h3>
                    <p class="text-sm text-gray-600 mt-1">الصفوف = القسم مقدّم الخدمة &nbsp;|&nbsp; الأعمدة = القسم محصّل الإيراد &nbsp;|&nbsp; إجمالي ${total.toLocaleString()} ج.م</p>
                    <p class="text-sm text-gray-500">الفترة: ${startDate} → ${endDate}</p>
                </div>
                <div class="overflow-x-auto p-4">
                    <table class="text-sm border-collapse">
                        <thead>
                            <tr class="bg-gray-100">
                                <th class="p-2 border text-right">مقدّم \\ محصّل</th>
                                ${headerCols}
                                <th class="p-2 border text-right bg-amber-100">إجمالي منح (ج.م)</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${dataRows}
                            <tr class="bg-gray-100 font-bold">
                                <td class="p-2 border">إجمالي حصّل (ج.م)</td>
                                ${colTotals}
                                <td class="p-2 border text-left">${total.toLocaleString()}</td>
                            </tr>
                        </tbody>
                    </table>
                </div>
            </div>`;
    }

    // ============================================================
    // UI: Financial Category Breakdown
    // ============================================================
    function generateFinancialBreakdown(data, startDate, endDate) {
        // By financial category — show total provided and collected for each
        const catStats = {};
        data.forEach(r => {
            const cat  = r.financial_categories?.category_name || 'غير معروف';
            const main = r.main_department?.name_ar || 'غير معروف';
            const val  = r.total_value || 0;
            const isCross = r.sub_department_id && r.department_id !== r.sub_department_id;

            if (!catStats[cat]) catStats[cat] = { total: 0, own: 0, cross: 0, depts: {} };
            catStats[cat].total += val;
            if (!isCross) catStats[cat].own += val; else catStats[cat].cross += val;
            catStats[cat].depts[main] = (catStats[cat].depts[main] || 0) + val;
        });

        const grandTotal = Object.values(catStats).reduce((s, c) => s + c.total, 0);
        const cats = Object.keys(catStats).sort();

        const rows = cats.map(cat => {
            const c   = catStats[cat];
            const pct = grandTotal > 0 ? ((c.total / grandTotal) * 100).toFixed(1) : '0.0';
            const topDepts = Object.entries(c.depts)
                .sort((a, b) => b[1] - a[1])
                .slice(0, 3)
                .map(([d, v]) => `${d}: ${v.toLocaleString()}`)
                .join(' | ');
            return `<tr class="border-b hover:bg-gray-50">
                <td class="p-2 border font-semibold">${cat}</td>
                <td class="p-2 border text-left font-bold">${c.total.toLocaleString()}</td>
                <td class="p-2 border text-left text-blue-700">${c.own.toLocaleString()}</td>
                <td class="p-2 border text-left text-amber-700">${c.cross.toLocaleString()}</td>
                <td class="p-2 border text-left">${pct}%</td>
                <td class="p-2 border text-xs text-gray-500">${topDepts}</td>
            </tr>`;
        }).join('');

        return `
            <div class="bg-white rounded-xl shadow overflow-hidden mb-6">
                <div class="p-4 bg-purple-50 border-b">
                    <h3 class="text-xl font-bold text-gray-800">🏦 توزيع الإيرادات حسب الفئة المالية</h3>
                    <p class="text-sm text-gray-500">الفترة: ${startDate} → ${endDate}</p>
                </div>
                <div class="overflow-x-auto p-4">
                    <table class="w-full text-sm border-collapse">
                        <thead>
                            <tr class="bg-gray-100">
                                <th class="p-2 border text-right">الفئة المالية</th>
                                <th class="p-2 border text-right">إجمالي الخدمات (ج.م)</th>
                                <th class="p-2 border text-right bg-blue-50">محصّل خاص (ج.م)</th>
                                <th class="p-2 border text-right bg-amber-50">متقاطع (ج.م)</th>
                                <th class="p-2 border text-right">%</th>
                                <th class="p-2 border text-right">أعلى الأقسام</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${rows}
                            <tr class="bg-gray-100 font-bold">
                                <td class="p-2 border">الإجمالي</td>
                                <td class="p-2 border text-left">${grandTotal.toLocaleString()} ج.م</td>
                                <td class="p-2 border text-left bg-blue-50">${cats.reduce((s,c)=>s+catStats[c].own,0).toLocaleString()} ج.م</td>
                                <td class="p-2 border text-left bg-amber-50">${cats.reduce((s,c)=>s+catStats[c].cross,0).toLocaleString()} ج.م</td>
                                <td class="p-2 border text-left">100%</td>
                                <td class="p-2 border">—</td>
                            </tr>
                        </tbody>
                    </table>
                </div>
            </div>`;
    }

    // ============================================================
    // UI: Daily Breakdown (compact pivot per dept)
    // ============================================================
    function generateDailyBreakdown(data, startDate, endDate) {
        const daily = {};
        data.forEach(r => {
            const date = r.revenue_date;
            const dept = r.main_department?.name_ar || 'غير معروف';
            const val  = r.total_value || 0;
            if (!daily[date]) daily[date] = {};
            daily[date][dept] = (daily[date][dept] || 0) + val;
        });

        const allDepts = [...new Set(data.map(r => r.main_department?.name_ar || 'غير معروف'))].sort();
        const allDates = Object.keys(daily).sort();
        const deptTotals = {};
        allDepts.forEach(d => deptTotals[d] = 0);

        const rows = allDates.map(date => {
            const dayTotal = allDepts.reduce((s, d) => s + (daily[date][d] || 0), 0);
            const cells = allDepts.map(d => {
                const val = daily[date][d] || 0;
                deptTotals[d] += val;
                return `<td class="p-1.5 border text-left text-xs ${val>0?'text-gray-800':'text-gray-200'}">${val>0?val.toLocaleString():'—'}</td>`;
            }).join('');
            return `<tr class="border-b hover:bg-gray-50">
                <td class="p-1.5 border font-mono text-xs">${date}</td>
                ${cells}
                <td class="p-1.5 border text-left text-xs font-bold">${dayTotal.toLocaleString()}</td>
            </tr>`;
        }).join('');

        const totalRow = allDepts.map(d => `<td class="p-1.5 border text-left text-xs font-bold">${deptTotals[d].toLocaleString()}</td>`).join('');
        const grandTotal = allDepts.reduce((s, d) => s + deptTotals[d], 0);

        return `
            <div class="bg-white rounded-xl shadow overflow-hidden mb-6">
                <div class="p-4 bg-cyan-50 border-b">
                    <h3 class="text-xl font-bold text-gray-800">📅 التفصيل اليومي — الخدمات المقدمة</h3>
                    <p class="text-sm text-gray-500">الفترة: ${startDate} → ${endDate}</p>
                </div>
                <div class="overflow-x-auto p-4">
                    <table class="text-xs border-collapse">
                        <thead>
                            <tr class="bg-gray-100">
                                <th class="p-1.5 border text-right">التاريخ</th>
                                ${allDepts.map(d=>`<th class="p-1.5 border text-right">${d}</th>`).join('')}
                                <th class="p-1.5 border text-right bg-gray-200">الإجمالي اليومي</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${rows}
                            <tr class="bg-gray-100 font-bold">
                                <td class="p-1.5 border">الإجمالي</td>
                                ${totalRow}
                                <td class="p-1.5 border text-left">${grandTotal.toLocaleString()}</td>
                            </tr>
                        </tbody>
                    </table>
                </div>
            </div>`;
    }

    // ============================================================
    // EXCEL EXPORT — consolidated well-structured workbook
    // ============================================================
    async function exportStatsToExcel() {
        if (!currentStatsData.length) {
            window.showToast('لا توجد بيانات للتصدير', 'error');
            return;
        }

        const startDate  = document.getElementById('statsStartDate').value;
        const endDate    = document.getElementById('statsEndDate').value;
        const data       = currentStatsData;

        window.showToast('جاري تجهيز التقرير...', 'info');

        const wb = XLSX.utils.book_new();

        // ── helper: set col widths ──────────────────────────────
        function setCols(ws, widths) {
            ws['!cols'] = widths.map(w => ({ wch: w }));
        }

        // ── helper: push blank row ──────────────────────────────
        function blank(arr) { arr.push([]); }

        // ── dept stats ─────────────────────────────────────────
        const stats = buildDeptStats(data);
        const grandProvided = stats.reduce((s, r) => s + r.provided, 0);
        const grandNet      = stats.reduce((s, r) => s + r.net,      0);

        // ════════════════════════════════════════════════════════
        // SHEET 1: الملخص التنفيذي
        // ════════════════════════════════════════════════════════
        const sh1 = [];
        sh1.push([`تقرير الإيرادات الموحد — الفترة من ${startDate} إلى ${endDate}`]);
        sh1.push([`تاريخ الإنشاء: ${new Date().toLocaleDateString('ar-EG')}`]);
        blank(sh1);
        sh1.push(['القسم', 'إجمالي الخدمات المقدمة', 'الإيرادات المحصلة الخاصة', 'منحها للأقسام الأخرى', 'حصل عليها من الأقسام الأخرى', 'صافي الإيراد الفعلي', 'الفجوة (منح − حصّل)', '% من الإجمالي', 'تصنيف الفجوة']);
        stats.forEach(r => {
            const pct   = grandProvided > 0 ? ((r.provided / grandProvided) * 100).toFixed(1) + '%' : '0.0%';
            const label = r.gap > 0 ? 'مانح صافي — قدّم أكثر مما حصّل'
                        : r.gap < 0 ? 'مستقبل صافي — حصّل أكثر مما قدّم'
                        : 'متوازن';
            sh1.push([r.dept, r.provided, r.own, r.given, r.received, r.net, r.gap, pct, label]);
        });
        sh1.push(['الإجمالي', grandProvided, stats.reduce((s,r)=>s+r.own,0), stats.reduce((s,r)=>s+r.given,0), stats.reduce((s,r)=>s+r.received,0), grandNet, 0, '100%', '']);

        blank(sh1);
        sh1.push(['ملاحظات:']);
        sh1.push(['  • إجمالي الخدمات المقدمة: كل الخدمات التي قدمها القسم (بغض النظر عن من يحصّل الإيراد)']);
        sh1.push(['  • الإيرادات المحصلة الخاصة: قدّم الخدمة وحصّل إيرادها بنفسه (القسم الرئيسي = الفرعي)']);
        sh1.push(['  • منحها للأقسام الأخرى: قدّم الخدمة لكن قسم آخر يحصّل إيرادها']);
        sh1.push(['  • حصل عليها من الأقسام الأخرى: الإيرادات المحصّلة من خدمات قدّمتها أقسام أخرى']);
        sh1.push(['  • صافي الإيراد الفعلي = محصّل خاص + حصّل من الآخرين']);
        sh1.push(['  • الفجوة = منح للآخرين − حصّل من الآخرين  (موجبة = مانح صافي، سالبة = مستقبل صافي)']);

        const ws1 = XLSX.utils.aoa_to_sheet(sh1);
        setCols(ws1, [30, 25, 25, 25, 28, 22, 20, 14, 36]);
        XLSX.utils.book_append_sheet(wb, ws1, 'الملخص التنفيذي');

        // ════════════════════════════════════════════════════════
        // SHEET 2: مصفوفة التقاطع
        // ════════════════════════════════════════════════════════
        const { matrix, mains, subs, total: crossTotal } = buildCrossMatrix(data);

        if (mains.length > 0) {
            const allDpts = [...new Set([...mains, ...subs])].sort();
            const sh2 = [];
            sh2.push([`مصفوفة تدفق الخدمات المتقاطعة — من ${startDate} إلى ${endDate}`]);
            sh2.push(['الصفوف = القسم مقدّم الخدمة   |   الأعمدة = القسم محصّل الإيراد   |   القيم بالجنيه المصري']);
            blank(sh2);
            sh2.push(['مقدّم \\ محصّل', ...allDpts, 'إجمالي منح']);
            mains.forEach(main => {
                const rowVals = allDpts.map(sub => matrix[main]?.[sub] || '');
                const rowTotal = Object.values(matrix[main] || {}).reduce((a, b) => a + b, 0);
                sh2.push([main, ...rowVals, rowTotal]);
            });
            const colTotals = allDpts.map(sub => mains.reduce((s, m) => s + (matrix[m]?.[sub] || 0), 0));
            sh2.push(['إجمالي حصّل', ...colTotals, crossTotal]);
            blank(sh2);
            sh2.push([`إجمالي الخدمات المتقاطعة: ${crossTotal.toLocaleString()} ج.م`]);

            const ws2 = XLSX.utils.aoa_to_sheet(sh2);
            setCols(ws2, [28, ...allDpts.map(() => 22), 18]);
            XLSX.utils.book_append_sheet(wb, ws2, 'مصفوفة التقاطع');
        }

        // ════════════════════════════════════════════════════════
        // SHEET 3: الفئات المالية × الأقسام
        // ════════════════════════════════════════════════════════
        const catDeptMap  = {};   // catDeptMap[cat][dept] = value
        const catTotals   = {};
        const allDepts2   = [...new Set(data.map(r => r.main_department?.name_ar || 'غير معروف'))].sort();
        data.forEach(r => {
            const cat  = r.financial_categories?.category_name || 'غير معروف';
            const dept = r.main_department?.name_ar || 'غير معروف';
            if (!catDeptMap[cat]) catDeptMap[cat] = {};
            catDeptMap[cat][dept] = (catDeptMap[cat][dept] || 0) + r.total_value;
            catTotals[cat] = (catTotals[cat] || 0) + r.total_value;
        });
        const allCats = Object.keys(catTotals).sort();
        const grandFinancial = Object.values(catTotals).reduce((a, b) => a + b, 0);

        const sh3 = [];
        sh3.push([`توزيع الإيرادات حسب الفئة المالية — من ${startDate} إلى ${endDate}`]);
        blank(sh3);
        sh3.push(['الفئة المالية', ...allDepts2, 'الإجمالي', '% من الكل']);
        allCats.forEach(cat => {
            const row = allDepts2.map(d => catDeptMap[cat]?.[d] || '');
            const pct = grandFinancial > 0 ? ((catTotals[cat] / grandFinancial) * 100).toFixed(1) + '%' : '0%';
            sh3.push([cat, ...row, catTotals[cat], pct]);
        });
        // Dept totals row
        const deptSums = allDepts2.map(d => allCats.reduce((s, c) => s + (catDeptMap[c]?.[d] || 0), 0));
        sh3.push(['الإجمالي', ...deptSums, grandFinancial, '100%']);

        const ws3 = XLSX.utils.aoa_to_sheet(sh3);
        setCols(ws3, [25, ...allDepts2.map(() => 18), 16, 12]);
        XLSX.utils.book_append_sheet(wb, ws3, 'الفئات المالية');

        // ════════════════════════════════════════════════════════
        // SHEET 4: التفصيل اليومي
        // ════════════════════════════════════════════════════════
        const dailyMap = {};
        data.forEach(r => {
            const date = r.revenue_date;
            const dept = r.main_department?.name_ar || 'غير معروف';
            if (!dailyMap[date]) dailyMap[date] = {};
            dailyMap[date][dept] = (dailyMap[date][dept] || 0) + r.total_value;
        });
        const allDepts3 = [...new Set(data.map(r => r.main_department?.name_ar || 'غير معروف'))].sort();
        const allDates  = Object.keys(dailyMap).sort();
        const deptDayTotals = {};
        allDepts3.forEach(d => deptDayTotals[d] = 0);

        const sh4 = [];
        sh4.push([`التفصيل اليومي — الخدمات المقدمة — من ${startDate} إلى ${endDate}`]);
        blank(sh4);
        sh4.push(['التاريخ', ...allDepts3, 'الإجمالي اليومي']);
        allDates.forEach(date => {
            const dayTotal = allDepts3.reduce((s, d) => s + (dailyMap[date]?.[d] || 0), 0);
            const row = allDepts3.map(d => { const v = dailyMap[date]?.[d] || 0; deptDayTotals[d] += v; return v || ''; });
            sh4.push([date, ...row, dayTotal]);
        });
        sh4.push(['الإجمالي', ...allDepts3.map(d => deptDayTotals[d]), allDepts3.reduce((s,d)=>s+deptDayTotals[d],0)]);

        const ws4 = XLSX.utils.aoa_to_sheet(sh4);
        setCols(ws4, [14, ...allDepts3.map(() => 18), 18]);
        XLSX.utils.book_append_sheet(wb, ws4, 'التفصيل اليومي');

        // ════════════════════════════════════════════════════════
        // SHEET 5: البيانات التفصيلية
        // ════════════════════════════════════════════════════════
        const sh5 = [];
        sh5.push([`البيانات التفصيلية — من ${startDate} إلى ${endDate}`]);
        blank(sh5);
        sh5.push(['التاريخ', 'رقم القرار', 'المريض', 'الرقم القومي', 'القسم المقدّم (Main)', 'القسم المحصّل (Sub)', 'نوع السجل', 'الفئة المالية', 'القيمة (ج.م)', 'ملاحظات']);
        data.forEach(r => {
            const isCross = r.sub_department_id && r.department_id !== r.sub_department_id;
            sh5.push([
                r.revenue_date,
                r.decree_number || '—',
                r.patients?.name || '—',
                r.patients?.national_id || '—',
                r.main_department?.name_ar || '—',
                r.sub_department?.name_ar  || '—',
                isCross ? 'متقاطع (Main ≠ Sub)' : 'مباشر (Main = Sub)',
                r.financial_categories?.category_name || '—',
                r.total_value,
                r.notes || '—'
            ]);
        });

        const ws5 = XLSX.utils.aoa_to_sheet(sh5);
        setCols(ws5, [12, 16, 22, 16, 22, 22, 20, 18, 14, 20]);
        XLSX.utils.book_append_sheet(wb, ws5, 'البيانات التفصيلية');

        XLSX.writeFile(wb, `تحليل_الإيرادات_${startDate}_${endDate}.xlsx`);
        window.showToast('تم التصدير بنجاح (5 أوراق)', 'success');
    }

    // Export current visible HTML tables (kept as fallback)
    function exportCurrentReportToExcel() {
        exportStatsToExcel();
    }

    function printRevenueStats() {
        const content  = document.getElementById('statsResults').innerHTML;
        const summary  = document.getElementById('statsSummaryCards').innerHTML;
        const startDate = document.getElementById('statsStartDate').value;
        const endDate   = document.getElementById('statsEndDate').value;

        const printWindow = window.open('', '_blank');
        printWindow.document.write(`
            <html dir="rtl">
            <head>
                <title>تحليل الإيرادات - ${startDate} إلى ${endDate}</title>
                <style>
                    body { font-family: 'Segoe UI', Tahoma, sans-serif; margin: 20px; font-size: 11px; }
                    table { width: 100%; border-collapse: collapse; margin-bottom: 20px; }
                    th, td { border: 1px solid #ccc; padding: 5px 8px; text-align: right; }
                    th { background: #f0f0f0; font-weight: bold; }
                    h3 { margin: 20px 0 8px; font-size: 14px; }
                    .summary { display: flex; gap: 12px; flex-wrap: wrap; margin-bottom: 20px; }
                    .summary > div { border: 1px solid #ddd; border-radius: 6px; padding: 8px 12px; text-align: center; }
                    @media print { body { margin: 0; padding: 8px; } }
                </style>
            </head>
            <body>
                <h2>📊 تحليل الإيرادات — ${startDate} إلى ${endDate}</h2>
                <div class="summary">${summary}</div>
                ${content}
            </body>
            </html>`);
        printWindow.document.close();
        printWindow.print();
    }

    async function init() {
        console.log('📊 Initializing Revenue Statistics Module...');

        try {
            createRevenueStatsSection();
            await loadStatsData();

            // Set default dates to current month
            const now = new Date();
            const firstDay = new Date(now.getFullYear(), now.getMonth(), 1).toISOString().split('T')[0];
            const lastDay = new Date(now.getFullYear(), now.getMonth() + 1, 0).toISOString().split('T')[0];
            document.getElementById('statsStartDate').value = firstDay;
            document.getElementById('statsEndDate').value = lastDay;

            // Expose global functions
            window.generateRevenueStats = generateRevenueStats;
            window.toggleReportType = toggleReportType;
            window.exportStatsToExcel = exportStatsToExcel;
            window.exportCurrentReportToExcel = exportCurrentReportToExcel;
            window.printRevenueStats = printRevenueStats;

            console.log('✅ Revenue Statistics Module ready');
            window.revenueStatsReady = true;
        } catch(e) {
            console.error('❌ Revenue Statistics Module failed:', e);
            window.revenueStatsReady = false;
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();