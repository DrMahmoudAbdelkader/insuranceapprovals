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
                        <select id="reportType" class="w-full p-2 border rounded-lg" onchange="toggleReportType()">
                            <option value="full">تقرير كامل (جميع الجداول)</option>
                            <option value="collected">الإيرادات المحصلة فقط</option>
                            <option value="provided">الخدمات المقدمة فقط</option>
                            <option value="cross">الخدمات المتقاطعة فقط</option>
                            <option value="gap">تحليل الفجوة فقط</option>
                            <option value="financial">حسب الفئة المالية فقط</option>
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
            let query = `${SUPABASE_URL}/rest/v1/revenue_entries?select=*,patients(name,national_id),main_department:departments!revenue_entries_department_id_fkey(name_ar),sub_department:departments!revenue_entries_sub_department_id_fkey(name_ar),financial_categories(category_name)&revenue_date=gte.${startDate}&revenue_date=lte.${endDate}&is_refunded=eq.false&order=revenue_date.asc`;
            
            if (!viewAll) {
                query += `&created_by=eq.${userId}`;
            }
            
            const response = await axios.get(query, { headers: headers });
            const data = response.data;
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
            
            // Generate reports based on type
            let resultsHtml = '';
            const reportType = document.getElementById('reportType').value;
            
            if (reportType === 'full' || reportType === 'collected') {
                resultsHtml += generateCollectedRevenueReport(data, startDate, endDate, viewBy);
            }
            
            if (reportType === 'full' || reportType === 'provided') {
                resultsHtml += generateServicesProvidedReport(data, startDate, endDate, viewBy);
            }
            
            if (reportType === 'full' || reportType === 'cross') {
                resultsHtml += generateCrossServicesReport(data, startDate, endDate);
            }
            
            if (reportType === 'full' || reportType === 'gap') {
                resultsHtml += generateGapAnalysisReport(data, startDate, endDate);
            }
            
            if (reportType === 'full' || reportType === 'financial') {
                resultsHtml += generateFinancialStatusReport(data, startDate, endDate, viewBy);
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
    
    // Report 1: الإيرادات المحصلة (Collected Revenue)
    function generateCollectedRevenueReport(data, startDate, endDate, viewBy) {
        const collectedData = data.filter(r => r.department_id === r.sub_department_id || !r.sub_department_id);
        
        const deptRevenue = {};
        const dailyDeptRevenue = {};
        
        collectedData.forEach(r => {
            const deptName = r.main_department?.name_ar || 'غير معروف';
            const date = r.revenue_date;
            
            deptRevenue[deptName] = (deptRevenue[deptName] || 0) + r.total_value;
            
            if (!dailyDeptRevenue[date]) dailyDeptRevenue[date] = {};
            dailyDeptRevenue[date][deptName] = (dailyDeptRevenue[date][deptName] || 0) + r.total_value;
        });
        
        const allDepts = Object.keys(deptRevenue).sort();
        const totalCollected = collectedData.reduce((sum, r) => sum + r.total_value, 0);
        
        let summaryHtml = '';
        if (viewBy === 'summary' || viewBy === 'both') {
            let summaryRows = '';
            for (const dept of allDepts) {
                const total = deptRevenue[dept] || 0;
                const percentage = totalCollected > 0 ? ((total / totalCollected) * 100).toFixed(1) : 0;
                summaryRows += `<tr class="border-b hover:bg-gray-50">
                    <td class="p-2 border">${dept}</td>
                    <td class="p-2 border text-left">${total.toLocaleString()} ج.م</td>
                    <td class="p-2 border text-left">${percentage}%</td>
                  </tr>`;
            }
            
            summaryHtml = `
                <div class="mb-6">
                    <h4 class="font-bold mb-3">📊 ملخص الإيرادات المحصلة حسب القسم</h4>
                    <div class="overflow-x-auto">
                        <table class="w-full text-sm border">
                            <thead class="bg-gray-100">
                                <tr>
                                    <th class="p-2 border text-right">القسم</th>
                                    <th class="p-2 border text-right">الإيرادات المحصلة (ج.م)</th>
                                    <th class="p-2 border text-right">النسبة المئوية</th>
                                </tr>
                            </thead>
                            <tbody>
                                ${summaryRows}
                                <tr class="bg-gray-50 font-bold">
                                    <td class="p-2 border">الإجمالي</td>
                                    <td class="p-2 border">${totalCollected.toLocaleString()} ج.م</td>
                                    <td class="p-2 border">100%</td>
                                  </tr>
                            </tbody>
                        </table>
                    </div>
                </div>
            `;
        }
        
        let dailyHtml = '';
        if (viewBy === 'daily' || viewBy === 'both') {
            const allDates = Object.keys(dailyDeptRevenue).sort();
            let dailyRows = '';
            for (const date of allDates) {
                const dayTotal = Object.values(dailyDeptRevenue[date]).reduce((a, b) => a + b, 0);
                dailyRows += `<tr class="border-b">
                    <td class="p-2 border font-mono">${date}</td>
                    ${allDepts.map(dept => `<td class="p-2 border text-left">${(dailyDeptRevenue[date][dept] || 0).toLocaleString()} ج.م</td>`).join('')}
                    <td class="p-2 border font-bold">${dayTotal.toLocaleString()} ج.م</td>
                  </tr>`;
            }
            
            dailyHtml = `
                <div class="mb-6">
                    <h4 class="font-bold mb-3">📅 تفصيل الإيرادات المحصلة اليومي</h4>
                    <div class="overflow-x-auto">
                        <table class="w-full text-sm border">
                            <thead class="bg-gray-100">
                                <tr>
                                    <th class="p-2 border text-right">التاريخ</th>
                                    ${allDepts.map(dept => `<th class="p-2 border text-right">${dept}</th>`).join('')}
                                    <th class="p-2 border text-right">الإجمالي اليومي</th>
                                </tr>
                            </thead>
                            <tbody>
                                ${dailyRows}
                                <tr class="bg-gray-50 font-bold">
                                    <td class="p-2 border">الإجمالي</td>
                                    ${allDepts.map(dept => `<td class="p-2 border">${(deptRevenue[dept] || 0).toLocaleString()} ج.م</td>`).join('')}
                                    <td class="p-2 border">${totalCollected.toLocaleString()} ج.م</td>
                                  </tr>
                            </tbody>
                        </table>
                    </div>
                </div>
            `;
        }
        
        return `
            <div class="bg-white rounded-xl shadow overflow-hidden mb-8">
                <div class="p-4 bg-blue-50 border-b">
                    <h3 class="text-xl font-bold">💰 الإيرادات المحصلة للأقسام</h3>
                    <p class="text-sm text-gray-600">الإيرادات التي حصلت عليها الأقسام فعلياً (القسم الرئيسي = القسم الفرعي)</p>
                    <p class="text-sm text-gray-500">الفترة: من ${startDate} إلى ${endDate}</p>
                </div>
                <div class="p-4">
                    ${summaryHtml}
                    ${dailyHtml}
                </div>
            </div>
        `;
    }
    
    // Report 2: الخدمات المقدمة (Services Provided)
    function generateServicesProvidedReport(data, startDate, endDate, viewBy) {
        const deptProvided = {};
        const dailyDeptProvided = {};
        
        data.forEach(r => {
            const deptName = r.main_department?.name_ar || 'غير معروف';
            const date = r.revenue_date;
            
            deptProvided[deptName] = (deptProvided[deptName] || 0) + r.total_value;
            
            if (!dailyDeptProvided[date]) dailyDeptProvided[date] = {};
            dailyDeptProvided[date][deptName] = (dailyDeptProvided[date][deptName] || 0) + r.total_value;
        });
        
        const allDepts = Object.keys(deptProvided).sort();
        const totalProvided = data.reduce((sum, r) => sum + r.total_value, 0);
        
        let summaryHtml = '';
        if (viewBy === 'summary' || viewBy === 'both') {
            let summaryRows = '';
            for (const dept of allDepts) {
                const total = deptProvided[dept] || 0;
                const percentage = totalProvided > 0 ? ((total / totalProvided) * 100).toFixed(1) : 0;
                summaryRows += `<tr class="border-b hover:bg-gray-50">
                    <td class="p-2 border">${dept}</td>
                    <td class="p-2 border text-left">${total.toLocaleString()} ج.م</td>
                    <td class="p-2 border text-left">${percentage}%</td>
                  </tr>`;
            }
            
            summaryHtml = `
                <div class="mb-6">
                    <h4 class="font-bold mb-3">📊 ملخص الخدمات المقدمة حسب القسم</h4>
                    <div class="overflow-x-auto">
                        <table class="w-full text-sm border">
                            <thead class="bg-gray-100">
                                <tr>
                                    <th class="p-2 border text-right">القسم</th>
                                    <th class="p-2 border text-right">قيمة الخدمات المقدمة (ج.م)</th>
                                    <th class="p-2 border text-right">النسبة المئوية</th>
                                </tr>
                            </thead>
                            <tbody>
                                ${summaryRows}
                                <tr class="bg-gray-50 font-bold">
                                    <td class="p-2 border">الإجمالي</td>
                                    <td class="p-2 border">${totalProvided.toLocaleString()} ج.م</td>
                                    <td class="p-2 border">100%</td>
                                  </tr>
                            </tbody>
                        </table>
                    </div>
                </div>
            `;
        }
        
        let dailyHtml = '';
        if (viewBy === 'daily' || viewBy === 'both') {
            const allDates = Object.keys(dailyDeptProvided).sort();
            let dailyRows = '';
            for (const date of allDates) {
                const dayTotal = Object.values(dailyDeptProvided[date]).reduce((a, b) => a + b, 0);
                dailyRows += `<tr class="border-b">
                    <td class="p-2 border font-mono">${date}</td>
                    ${allDepts.map(dept => `<td class="p-2 border text-left">${(dailyDeptProvided[date][dept] || 0).toLocaleString()} ج.م</td>`).join('')}
                    <td class="p-2 border font-bold">${dayTotal.toLocaleString()} ج.م</td>
                  </tr>`;
            }
            
            dailyHtml = `
                <div class="mb-6">
                    <h4 class="font-bold mb-3">📅 تفصيل الخدمات المقدمة اليومي</h4>
                    <div class="overflow-x-auto">
                        <table class="w-full text-sm border">
                            <thead class="bg-gray-100">
                                <tr>
                                    <th class="p-2 border text-right">التاريخ</th>
                                    ${allDepts.map(dept => `<th class="p-2 border text-right">${dept}</th>`).join('')}
                                    <th class="p-2 border text-right">الإجمالي اليومي</th>
                                </tr>
                            </thead>
                            <tbody>
                                ${dailyRows}
                                <tr class="bg-gray-50 font-bold">
                                    <td class="p-2 border">الإجمالي</td>
                                    ${allDepts.map(dept => `<td class="p-2 border">${(deptProvided[dept] || 0).toLocaleString()} ج.م</td>`).join('')}
                                    <td class="p-2 border">${totalProvided.toLocaleString()} ج.م</td>
                                  </tr>
                            </tbody>
                        </table>
                    </div>
                </div>
            `;
        }
        
        return `
            <div class="bg-white rounded-xl shadow overflow-hidden mb-8">
                <div class="p-4 bg-green-50 border-b">
                    <h3 class="text-xl font-bold">🩺 إجمالي الخدمات المقدمة</h3>
                    <p class="text-sm text-gray-600">إجمالي قيمة الخدمات التي قدمها كل قسم (بغض النظر عن من قام بتحصيل الإيراد)</p>
                    <p class="text-sm text-gray-500">الفترة: من ${startDate} إلى ${endDate}</p>
                </div>
                <div class="p-4">
                    ${summaryHtml}
                    ${dailyHtml}
                </div>
            </div>
        `;
    }
    
    // Report 3: الخدمات المتقاطعة (Cross Services)
    function generateCrossServicesReport(data, startDate, endDate) {
        const crossData = data.filter(r => r.department_id !== r.sub_department_id && r.sub_department_id);
        
        if (crossData.length === 0) {
            return `
                <div class="bg-white rounded-xl shadow overflow-hidden mb-8">
                    <div class="p-4 bg-orange-50 border-b">
                        <h3 class="text-xl font-bold">🔄 الخدمات المتقاطعة</h3>
                        <p class="text-sm text-gray-600">الخدمات التي تم تقديمها في قسم وتحصيلها في قسم آخر</p>
                    </div>
                    <div class="p-4 text-center text-gray-400 py-8">
                        لا توجد خدمات متقاطعة في هذه الفترة
                    </div>
                </div>
            `;
        }
        
        const crossMatrix = {};
        let totalCross = 0;
        
        crossData.forEach(r => {
            const mainDept = r.main_department?.name_ar || 'غير معروف';
            const subDept = r.sub_department?.name_ar || 'غير معروف';
            
            if (!crossMatrix[mainDept]) crossMatrix[mainDept] = {};
            crossMatrix[mainDept][subDept] = (crossMatrix[mainDept][subDept] || 0) + r.total_value;
            totalCross += r.total_value;
        });
        
        const allMainDepts = Object.keys(crossMatrix).sort();
        
        let detailedRows = '';
        for (const mainDept of allMainDepts) {
            const subDepts = Object.keys(crossMatrix[mainDept]).sort();
            for (const subDept of subDepts) {
                detailedRows += `<tr class="border-b">
                    <td class="p-2 border">${mainDept}</td>
                    <td class="p-2 border">${subDept}</td>
                    <td class="p-2 border text-left">${crossMatrix[mainDept][subDept].toLocaleString()} ج.م</td>
                  </tr>`;
            }
        }
        
        let summaryRows = '';
        for (const mainDept of allMainDepts) {
            const mainTotal = Object.values(crossMatrix[mainDept]).reduce((a, b) => a + b, 0);
            const subDepts = Object.keys(crossMatrix[mainDept]).sort();
            summaryRows += `<tr class="border-b">
                <td class="p-2 border">${mainDept}</td>
                <td class="p-2 border">${subDepts.join(', ')}</td>
                <td class="p-2 border text-left">${mainTotal.toLocaleString()} ج.م</td>
              </tr>`;
        }
        
        return `
            <div class="bg-white rounded-xl shadow overflow-hidden mb-8">
                <div class="p-4 bg-orange-50 border-b">
                    <h3 class="text-xl font-bold">🔄 الخدمات المتقاطعة</h3>
                    <p class="text-sm text-gray-600">الخدمات التي تم تقديمها في قسم وتحصيلها في قسم آخر</p>
                    <p class="text-sm text-gray-500">الفترة: من ${startDate} إلى ${endDate}</p>
                </div>
                <div class="p-4">
                    <h4 class="font-bold mb-3">📊 ملخص حسب القسم المقدم للخدمة</h4>
                    <div class="overflow-x-auto mb-6">
                        <table class="w-full text-sm border">
                            <thead class="bg-gray-100">
                                <tr>
                                    <th class="p-2 border text-right">القسم المقدم للخدمة</th>
                                    <th class="p-2 border text-right">الأقسام التي جمعت الإيراد</th>
                                    <th class="p-2 border text-right">الإجمالي</th>
                                </table>
                            </thead>
                            <tbody>
                                ${summaryRows}
                                <tr class="bg-gray-50 font-bold">
                                    <td class="p-2 border">الإجمالي</td>
                                    <td class="p-2 border">-</td>
                                    <td class="p-2 border">${totalCross.toLocaleString()} ج.م</td>
                                  </tr>
                            </tbody>
                        </table>
                    </div>
                    
                    <h4 class="font-bold mb-3">📋 تفصيل الخدمات المتقاطعة</h4>
                    <div class="overflow-x-auto">
                        <table class="w-full text-sm border">
                            <thead class="bg-gray-100">
                                <tr>
                                    <th class="p-2 border text-right">الخدمة قدمت بواسطة (Main)</th>
                                    <th class="p-2 border text-right">تم تحصيلها بواسطة (Sub)</th>
                                    <th class="p-2 border text-right">القيمة</th>
                                </tr>
                            </thead>
                            <tbody>
                                ${detailedRows}
                                <tr class="bg-gray-50 font-bold">
                                    <td class="p-2 border">الإجمالي</td>
                                    <td class="p-2 border">-</td>
                                    <td class="p-2 border">${totalCross.toLocaleString()} ج.م</td>
                                  </tr>
                            </tbody>
                        <tr>
                    </div>
                </div>
            </div>
        `;
    }
    
    // Report 4: تحليل الفجوة (Gap Analysis)
    function generateGapAnalysisReport(data, startDate, endDate) {
        const collected = {};
        data.filter(r => r.department_id === r.sub_department_id || !r.sub_department_id).forEach(r => {
            const deptName = r.main_department?.name_ar || 'غير معروف';
            collected[deptName] = (collected[deptName] || 0) + r.total_value;
        });
        
        const provided = {};
        data.forEach(r => {
            const deptName = r.main_department?.name_ar || 'غير معروف';
            provided[deptName] = (provided[deptName] || 0) + r.total_value;
        });
        
        const allDepts = [...new Set([...Object.keys(provided), ...Object.keys(collected)])].sort();
        
        let gapRows = '';
        let totalProvided = 0;
        let totalCollected = 0;
        
        for (const dept of allDepts) {
            const providedVal = provided[dept] || 0;
            const collectedVal = collected[dept] || 0;
            const gap = providedVal - collectedVal;
            
            totalProvided += providedVal;
            totalCollected += collectedVal;
            
            let gapClass = '';
            let gapIcon = '';
            if (gap > 0) {
                gapClass = 'text-orange-600';
                gapIcon = '📤';
            } else if (gap < 0) {
                gapClass = 'text-green-600';
                gapIcon = '📥';
            } else {
                gapClass = 'text-gray-600';
                gapIcon = '✅';
            }
            
            gapRows += `<tr class="border-b hover:bg-gray-50">
                <td class="p-2 border">${dept}</td>
                <td class="p-2 border text-left">${providedVal.toLocaleString()} ج.م</td>
                <td class="p-2 border text-left">${collectedVal.toLocaleString()} ج.م</td>
                <td class="p-2 border text-left ${gapClass}">${gapIcon} ${gap > 0 ? '+' : ''}${gap.toLocaleString()} ج.م</td>
                <td class="p-2 border text-left">${gap > 0 ? 'خدمات قدمها القسم وحصلت عليها أقسام أخرى' : gap < 0 ? 'القسم حصل على إيرادات من خدمات قدمتها أقسام أخرى' : 'متوازن'}</td>
              </tr>`;
        }
        
        const totalGap = totalProvided - totalCollected;
        
        return `
            <div class="bg-white rounded-xl shadow overflow-hidden mb-8">
                <div class="p-4 bg-amber-50 border-b">
                    <h3 class="text-xl font-bold">⚖️ تحليل الفجوة (الخدمات المقدمة vs الإيرادات المحصلة)</h3>
                    <p class="text-sm text-gray-600">يوضح هذا التقرير الفرق بين قيمة الخدمات التي قدمها القسم والإيرادات التي حصل عليها</p>
                    <p class="text-sm text-gray-500">الفترة: من ${startDate} إلى ${endDate}</p>
                </div>
                <div class="p-4">
                    <div class="overflow-x-auto">
                        <table class="w-full text-sm border">
                            <thead class="bg-gray-100">
                                <tr>
                                    <th class="p-2 border text-right">القسم</th>
                                    <th class="p-2 border text-right">الخدمات المقدمة (ج.م)</th>
                                    <th class="p-2 border text-right">الإيرادات المحصلة (ج.م)</th>
                                    <th class="p-2 border text-right">الفجوة</th>
                                    <th class="p-2 border text-right">التفسير</th>
                                </tr>
                            </thead>
                            <tbody>
                                ${gapRows}
                                <tr class="bg-gray-100 font-bold">
                                    <td class="p-2 border">الإجمالي</td>
                                    <td class="p-2 border">${totalProvided.toLocaleString()} ج.م</td>
                                    <td class="p-2 border">${totalCollected.toLocaleString()} ج.م</td>
                                    <td class="p-2 border ${totalGap > 0 ? 'text-orange-600' : totalGap < 0 ? 'text-green-600' : 'text-gray-600'}">
                                        ${totalGap > 0 ? '📤 +' : totalGap < 0 ? '📥 ' : '✅ '}${Math.abs(totalGap).toLocaleString()} ج.م
                                    </td>
                                    <td class="p-2 border">${totalGap > 0 ? 'إجمالي الخدمات المقدمة أكبر من الإيرادات المحصلة' : totalGap < 0 ? 'الإيرادات المحصلة أكبر من الخدمات المقدمة' : 'متوازن'}</td>
                                </tr>
                            </tbody>
                        </table>
                    </div>
                    
                    <div class="mt-4 p-3 bg-gray-50 rounded-lg text-sm">
                        <p class="font-semibold mb-2">📖 توضيح:</p>
                        <ul class="list-disc pr-5 space-y-1">
                            <li><span class="text-orange-600">📤 فجوة موجبة (+)</span>: هذا القسم قدم خدمات بقيمة أكبر مما حصل عليه من إيرادات - تم تحصيل بعض إيراداته بواسطة أقسام أخرى</li>
                            <li><span class="text-green-600">📥 فجوة سالبة (-)</span>: هذا القسم حصل على إيرادات أكبر مما قدم من خدمات - حصل على إيرادات من خدمات قدمتها أقسام أخرى</li>
                            <li><span class="text-gray-600">✅ صفر</span>: الخدمات المقدمة = الإيرادات المحصلة - متوازن</li>
                        </ul>
                    </div>
                </div>
            </div>
        `;
    }
    
    // Report 5: الإيرادات حسب الفئة المالية
    function generateFinancialStatusReport(data, startDate, endDate, viewBy) {
        const statusRevenue = {};
        const dailyStatusRevenue = {};
        
        data.forEach(r => {
            const status = r.financial_categories?.category_name || 'غير معروف';
            const date = r.revenue_date;
            
            statusRevenue[status] = (statusRevenue[status] || 0) + r.total_value;
            
            if (!dailyStatusRevenue[date]) dailyStatusRevenue[date] = {};
            dailyStatusRevenue[date][status] = (dailyStatusRevenue[date][status] || 0) + r.total_value;
        });
        
        const allStatuses = Object.keys(statusRevenue).sort();
        const totalRevenue = data.reduce((sum, r) => sum + r.total_value, 0);
        
        let summaryHtml = '';
        if (viewBy === 'summary' || viewBy === 'both') {
            let summaryRows = '';
            for (const status of allStatuses) {
                const total = statusRevenue[status] || 0;
                const percentage = totalRevenue > 0 ? ((total / totalRevenue) * 100).toFixed(1) : 0;
                summaryRows += `<tr class="border-b hover:bg-gray-50">
                    <td class="p-2 border">${status}</td>
                    <td class="p-2 border text-left">${total.toLocaleString()} ج.م</td>
                    <td class="p-2 border text-left">${percentage}%</td>
                </tr>`;
            }
            
            summaryHtml = `
                <div class="mb-6">
                    <h4 class="font-bold mb-3">📊 ملخص الإيرادات حسب الفئة المالية</h4>
                    <div class="overflow-x-auto">
                        <table class="w-full text-sm border">
                            <thead class="bg-gray-100">
                                <tr>
                                    <th class="p-2 border text-right">الفئة المالية</th>
                                    <th class="p-2 border text-right">الإيرادات (ج.م)</th>
                                    <th class="p-2 border text-right">النسبة المئوية</th>
                                </tr>
                            </thead>
                            <tbody>
                                ${summaryRows}
                                <tr class="bg-gray-50 font-bold">
                                    <td class="p-2 border">الإجمالي</td>
                                    <td class="p-2 border">${totalRevenue.toLocaleString()} ج.م</td>
                                    <td class="p-2 border">100%</td>
                                </tr>
                            </tbody>
                        </table>
                    </div>
                </div>
            `;
        }
        
        let dailyHtml = '';
        if (viewBy === 'daily' || viewBy === 'both') {
            const allDates = Object.keys(dailyStatusRevenue).sort();
            let dailyRows = '';
            for (const date of allDates) {
                const dayTotal = Object.values(dailyStatusRevenue[date]).reduce((a, b) => a + b, 0);
                dailyRows += `<tr class="border-b">
                    <td class="p-2 border font-mono">${date}</td>
                    ${allStatuses.map(status => `<td class="p-2 border text-left">${(dailyStatusRevenue[date][status] || 0).toLocaleString()} ج.م</td>`).join('')}
                    <td class="p-2 border font-bold">${dayTotal.toLocaleString()} ج.م</td>
                  </tr>`;
            }
            
            dailyHtml = `
                <div class="mb-6">
                    <h4 class="font-bold mb-3">📅 تفصيل الإيرادات اليومي حسب الفئة المالية</h4>
                    <div class="overflow-x-auto">
                        <table class="w-full text-sm border">
                            <thead class="bg-gray-100">
                                <tr>
                                    <th class="p-2 border text-right">التاريخ</th>
                                    ${allStatuses.map(status => `<th class="p-2 border text-right">${status}</th>`).join('')}
                                    <th class="p-2 border text-right">الإجمالي اليومي</th>
                                </tr>
                            </thead>
                            <tbody>
                                ${dailyRows}
                                <tr class="bg-gray-50 font-bold">
                                    <td class="p-2 border">الإجمالي</td>
                                    ${allStatuses.map(status => `<td class="p-2 border">${(statusRevenue[status] || 0).toLocaleString()} ج.م</td>`).join('')}
                                    <td class="p-2 border">${totalRevenue.toLocaleString()} ج.م</td>
                                </tr>
                            </tbody>
                        </table>
                    </div>
                </div>
            `;
        }
        
        return `
            <div class="bg-white rounded-xl shadow overflow-hidden mb-8">
                <div class="p-4 bg-purple-50 border-b">
                    <h3 class="text-xl font-bold">🏦 الإيرادات حسب الفئة المالية</h3>
                    <p class="text-sm text-gray-600">توزيع الإيرادات حسب الفئة المالية للمريض</p>
                    <p class="text-sm text-gray-500">الفترة: من ${startDate} إلى ${endDate}</p>
                </div>
                <div class="p-4">
                    ${summaryHtml}
                    ${dailyHtml}
                </div>
            </div>
        `;
    }
    
    // Export to Excel (Multiple Sheets)
    async function exportStatsToExcel() {
        if (!currentStatsData.length) {
            window.showToast('لا توجد بيانات للتصدير', 'error');
            return;
        }
        
        const startDate = document.getElementById('statsStartDate').value;
        const endDate = document.getElementById('statsEndDate').value;
        const viewAll = await canViewAllData();
        
        window.showToast('جاري تجهيز التقرير...', 'info');
        
        // Prepare all data for export
        const collectedData = currentStatsData.filter(r => r.department_id === r.sub_department_id || !r.sub_department_id);
        const providedData = currentStatsData;
        const crossData = currentStatsData.filter(r => r.department_id !== r.sub_department_id && r.sub_department_id);
        
        // 1. Collected Revenue Summary
        const collectedSummary = {};
        collectedData.forEach(r => {
            const deptName = r.main_department?.name_ar || 'غير معروف';
            collectedSummary[deptName] = (collectedSummary[deptName] || 0) + r.total_value;
        });
        
        // 2. Provided Revenue Summary
        const providedSummary = {};
        providedData.forEach(r => {
            const deptName = r.main_department?.name_ar || 'غير معروف';
            providedSummary[deptName] = (providedSummary[deptName] || 0) + r.total_value;
        });
        
        // 3. Cross Services
        const crossDetails = [];
        crossData.forEach(r => {
            crossDetails.push({
                'الخدمة قدمت بواسطة': r.main_department?.name_ar || 'غير معروف',
                'تم تحصيلها بواسطة': r.sub_department?.name_ar || 'غير معروف',
                'القيمة (ج.م)': r.total_value,
                'التاريخ': r.revenue_date,
                'المريض': r.patients?.name || '-'
            });
        });
        
        // 4. Gap Analysis
        const allDeptsSet = new Set([...Object.keys(providedSummary), ...Object.keys(collectedSummary)]);
        const gapAnalysis = [];
        for (const dept of allDeptsSet) {
            const providedAmt = providedSummary[dept] || 0;
            const collectedAmt = collectedSummary[dept] || 0;
            const gap = providedAmt - collectedAmt;
            gapAnalysis.push({
                'القسم': dept,
                'الخدمات المقدمة (ج.م)': providedAmt,
                'الإيرادات المحصلة (ج.م)': collectedAmt,
                'الفجوة (ج.م)': gap,
                'التفسير': gap > 0 ? 'خدمات قدمها القسم وحصلت عليها أقسام أخرى' : gap < 0 ? 'القسم حصل على إيرادات من خدمات قدمتها أقسام أخرى' : 'متوازن'
            });
        }
        
        // 5. Financial Status
        const financialSummary = {};
        currentStatsData.forEach(r => {
            const status = r.financial_categories?.category_name || 'غير معروف';
            financialSummary[status] = (financialSummary[status] || 0) + r.total_value;
        });
        
        // 6. Daily Collected Revenue
        const dailyCollected = {};
        collectedData.forEach(r => {
            const date = r.revenue_date;
            const dept = r.main_department?.name_ar || 'غير معروف';
            if (!dailyCollected[date]) dailyCollected[date] = {};
            dailyCollected[date][dept] = (dailyCollected[date][dept] || 0) + r.total_value;
        });
        
        // 7. Daily Provided Revenue
        const dailyProvided = {};
        providedData.forEach(r => {
            const date = r.revenue_date;
            const dept = r.main_department?.name_ar || 'غير معروف';
            if (!dailyProvided[date]) dailyProvided[date] = {};
            dailyProvided[date][dept] = (dailyProvided[date][dept] || 0) + r.total_value;
        });
        
        // 8. Raw Data
        const rawData = currentStatsData.map(r => ({
            'التاريخ': r.revenue_date,
            'رقم القرار': r.decree_number || '-',
            'المريض': r.patients?.name || '-',
            'الرقم القومي': r.patients?.national_id || '-',
            'القسم الرئيسي (الخدمة قدمت بواسطة)': r.main_department?.name_ar || '-',
            'القسم الفرعي (تم تحصيلها بواسطة)': r.sub_department?.name_ar || '-',
            'الفئة المالية': r.financial_categories?.category_name || '-',
            'القيمة (ج.م)': r.total_value,
            'ملاحظات': r.notes || '-'
        }));
        
        // Create workbook
        const wb = XLSX.utils.book_new();
        
        // Helper function to add sheet
        function addSheet(data, sheetName, headers) {
            const wsData = [headers, ...data];
            const ws = XLSX.utils.aoa_to_sheet(wsData);
            ws['!cols'] = headers.map(() => ({ wch: 20 }));
            XLSX.utils.book_append_sheet(wb, ws, sheetName);
        }
        
        // Sheet 1: Collected Revenue
        const collectedSheetData = [
            [`تقرير الإيرادات المحصلة - الفترة من ${startDate} إلى ${endDate}`],
            [],
            ['القسم', 'الإيرادات المحصلة (ج.م)', 'النسبة المئوية']
        ];
        const totalCollectedVal = Object.values(collectedSummary).reduce((a, b) => a + b, 0);
        for (const [dept, amount] of Object.entries(collectedSummary).sort()) {
            const percent = totalCollectedVal > 0 ? ((amount / totalCollectedVal) * 100).toFixed(1) : 0;
            collectedSheetData.push([dept, amount, `${percent}%`]);
        }
        collectedSheetData.push(['الإجمالي', totalCollectedVal, '100%']);
        const collectedWs = XLSX.utils.aoa_to_sheet(collectedSheetData);
        XLSX.utils.book_append_sheet(wb, collectedWs, 'الإيرادات المحصلة');
        
        // Sheet 2: Services Provided
        const providedSheetData = [
            [`تقرير الخدمات المقدمة - الفترة من ${startDate} إلى ${endDate}`],
            [],
            ['القسم', 'قيمة الخدمات المقدمة (ج.م)', 'النسبة المئوية']
        ];
        const totalProvidedVal = Object.values(providedSummary).reduce((a, b) => a + b, 0);
        for (const [dept, amount] of Object.entries(providedSummary).sort()) {
            const percent = totalProvidedVal > 0 ? ((amount / totalProvidedVal) * 100).toFixed(1) : 0;
            providedSheetData.push([dept, amount, `${percent}%`]);
        }
        providedSheetData.push(['الإجمالي', totalProvidedVal, '100%']);
        const providedWs = XLSX.utils.aoa_to_sheet(providedSheetData);
        XLSX.utils.book_append_sheet(wb, providedWs, 'الخدمات المقدمة');
        
        // Sheet 3: Cross Services
        const crossSheetData = [
            [`تقرير الخدمات المتقاطعة - الفترة من ${startDate} إلى ${endDate}`],
            [],
            ['الخدمة قدمت بواسطة', 'تم تحصيلها بواسطة', 'القيمة (ج.م)', 'التاريخ', 'المريض']
        ];
        let totalCrossVal = 0;
        for (const item of crossDetails) {
            crossSheetData.push([item['الخدمة قدمت بواسطة'], item['تم تحصيلها بواسطة'], item['القيمة (ج.م)'], item['التاريخ'], item['المريض']]);
            totalCrossVal += item['القيمة (ج.م)'];
        }
        crossSheetData.push(['الإجمالي', '', totalCrossVal, '', '']);
        const crossWs = XLSX.utils.aoa_to_sheet(crossSheetData);
        XLSX.utils.book_append_sheet(wb, crossWs, 'الخدمات المتقاطعة');
        
        // Sheet 4: Gap Analysis
        const gapSheetData = [
            [`تحليل الفجوة - الفترة من ${startDate} إلى ${endDate}`],
            [],
            ['القسم', 'الخدمات المقدمة (ج.م)', 'الإيرادات المحصلة (ج.م)', 'الفجوة (ج.م)', 'التفسير']
        ];
        for (const item of gapAnalysis.sort((a, b) => b['الفجوة (ج.م)'] - a['الفجوة (ج.م)'])) {
            gapSheetData.push([item['القسم'], item['الخدمات المقدمة (ج.م)'], item['الإيرادات المحصلة (ج.م)'], item['الفجوة (ج.م)'], item['التفسير']]);
        }
        const gapWs = XLSX.utils.aoa_to_sheet(gapSheetData);
        XLSX.utils.book_append_sheet(wb, gapWs, 'تحليل الفجوة');
        
        // Sheet 5: Financial Status
        const financialSheetData = [
            [`تقرير الإيرادات حسب الفئة المالية - الفترة من ${startDate} إلى ${endDate}`],
            [],
            ['الفئة المالية', 'الإيرادات (ج.م)', 'النسبة المئوية']
        ];
        const totalFinancialVal = Object.values(financialSummary).reduce((a, b) => a + b, 0);
        for (const [status, amount] of Object.entries(financialSummary).sort()) {
            const percent = totalFinancialVal > 0 ? ((amount / totalFinancialVal) * 100).toFixed(1) : 0;
            financialSheetData.push([status, amount, `${percent}%`]);
        }
        financialSheetData.push(['الإجمالي', totalFinancialVal, '100%']);
        const financialWs = XLSX.utils.aoa_to_sheet(financialSheetData);
        XLSX.utils.book_append_sheet(wb, financialWs, 'الفئة المالية');
        
        // Sheet 6: Daily Collected Revenue
        const allDeptsCollected = [...new Set(Object.values(dailyCollected).flatMap(d => Object.keys(d)))].sort();
        const dailyCollectedData = [['التاريخ', ...allDeptsCollected, 'الإجمالي اليومي']];
        for (const [date, depts] of Object.entries(dailyCollected).sort()) {
            const row = [date];
            let dayTotal = 0;
            for (const dept of allDeptsCollected) {
                const val = depts[dept] || 0;
                row.push(val);
                dayTotal += val;
            }
            row.push(dayTotal);
            dailyCollectedData.push(row);
        }
        const dailyCollectedWs = XLSX.utils.aoa_to_sheet(dailyCollectedData);
        XLSX.utils.book_append_sheet(wb, dailyCollectedWs, 'تفصيل يومي - محصل');
        
        // Sheet 7: Daily Provided Revenue
        const allDeptsProvided = [...new Set(Object.values(dailyProvided).flatMap(d => Object.keys(d)))].sort();
        const dailyProvidedData = [['التاريخ', ...allDeptsProvided, 'الإجمالي اليومي']];
        for (const [date, depts] of Object.entries(dailyProvided).sort()) {
            const row = [date];
            let dayTotal = 0;
            for (const dept of allDeptsProvided) {
                const val = depts[dept] || 0;
                row.push(val);
                dayTotal += val;
            }
            row.push(dayTotal);
            dailyProvidedData.push(row);
        }
        const dailyProvidedWs = XLSX.utils.aoa_to_sheet(dailyProvidedData);
        XLSX.utils.book_append_sheet(wb, dailyProvidedWs, 'تفصيل يومي - مقدم');
        
        // Sheet 8: Raw Data
        const rawSheetData = [
            ['التاريخ', 'رقم القرار', 'المريض', 'الرقم القومي', 'القسم الرئيسي (الخدمة قدمت بواسطة)', 'القسم الفرعي (تم تحصيلها بواسطة)', 'الفئة المالية', 'القيمة (ج.م)', 'ملاحظات']
        ];
        for (const item of rawData) {
            rawSheetData.push([
                item['التاريخ'],
                item['رقم القرار'],
                item['المريض'],
                item['الرقم القومي'],
                item['القسم الرئيسي (الخدمة قدمت بواسطة)'],
                item['القسم الفرعي (تم تحصيلها بواسطة)'],
                item['الفئة المالية'],
                item['القيمة (ج.م)'],
                item['ملاحظات']
            ]);
        }
        const rawWs = XLSX.utils.aoa_to_sheet(rawSheetData);
        XLSX.utils.book_append_sheet(wb, rawWs, 'البيانات الخام');
        
        // Save file
        XLSX.writeFile(wb, `تحليل_الإيرادات_${startDate}_إلى_${endDate}.xlsx`);
        window.showToast('تم التصدير بنجاح', 'success');
    }
    
    // Export current visible report only
    function exportCurrentReportToExcel() {
        const content = document.getElementById('statsResults').innerHTML;
        const startDate = document.getElementById('statsStartDate').value;
        const endDate = document.getElementById('statsEndDate').value;
        
        if (!content || content.includes('اختر الفترة')) {
            window.showToast('لا توجد بيانات للتصدير', 'error');
            return;
        }
        
        const tempDiv = document.createElement('div');
        tempDiv.innerHTML = content;
        const tables = tempDiv.querySelectorAll('table');
        
        if (tables.length === 0) {
            window.showToast('لا توجد جداول للتصدير', 'error');
            return;
        }
        
        const wb = XLSX.utils.book_new();
        
        tables.forEach((table, index) => {
            let title = `تقرير ${index + 1}`;
            const prevH3 = table.closest('.bg-white')?.querySelector('h3');
            if (prevH3) {
                title = prevH3.innerText;
            }
            const ws = XLSX.utils.table_to_sheet(table, { raw: true });
            XLSX.utils.book_append_sheet(wb, ws, title.substring(0, 31));
        });
        
        XLSX.writeFile(wb, `تقرير_الإيرادات_${startDate}_إلى_${endDate}.xlsx`);
        window.showToast('تم تصدير التقرير الحالي بنجاح', 'success');
    }
    
    function printRevenueStats() {
        const content = document.getElementById('statsResults').innerHTML;
        const summary = document.getElementById('statsSummaryCards').innerHTML;
        const startDate = document.getElementById('statsStartDate').value;
        const endDate = document.getElementById('statsEndDate').value;
        
        const printWindow = window.open('', '_blank');
        printWindow.document.write(`
            <html dir="rtl">
            <head>
                <title>تحليل الإيرادات - ${startDate} إلى ${endDate}</title>
                <style>
                    body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; margin: 20px; font-size: 12px; }
                    table { width: 100%; border-collapse: collapse; margin-top: 20px; }
                    th, td { border: 1px solid #ddd; padding: 6px; text-align: right; }
                    th { background-color: #f2f2f2; }
                    .summary { display: flex; gap: 20px; margin-bottom: 20px; flex-wrap: wrap; }
                    .summary-card { padding: 10px; border: 1px solid #ddd; border-radius: 5px; text-align: center; min-width: 120px; }
                    @media print {
                        body { margin: 0; padding: 10px; }
                        .no-print { display: none; }
                    }
                </style>
            </head>
            <body>
                <h2>📊 تحليل الإيرادات</h2>
                <p>الفترة: من ${startDate} إلى ${endDate}</p>
                <div class="summary">${summary}</div>
                ${content}
                <p class="no-print" style="margin-top: 30px; text-align: center; color: gray;">
                    تم الطباعة بواسطة نظام RCM - ${new Date().toLocaleString('ar-EG')}
                </p>
            </body>
            </html>
        `);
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
