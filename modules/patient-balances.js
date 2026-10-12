/**
 * Patient Cross-Revenue Balances Module
 *
 * Shows every patient recorded in the 3 cross-revenue departments —
 * العمليات (O.R.) / زرع النخاع (BMT) / الرعاية المركزة (ICU) — together with
 * their cumulative DIRECT revenue in each of those departments to date.
 *
 * "Direct revenue" here always means rows where department_id = sub_department_id
 * for one of these 3 departments — i.e. real collected revenue, matching the
 * exact same definition used by the patient-balance lookup in revenue.js.
 * Cross-tracking rows (main≠sub) are intentionally excluded so nothing is
 * double-counted.
 */
(function () {
    console.log('🩺 Patient Cross-Revenue Balances Module loading...');

    window.patientBalancesModuleReady = false;

    const SUPABASE_URL = 'https://rwvxhoubyztyeeyhamrn.supabase.co';

    // Keep this list in sync with CROSS_REVENUE_DEPT_KEYWORDS in revenue.js
    const CROSS_REVENUE_DEPT_KEYWORDS = [
        'العمليات',
        'زرع النخاع', 'زراعة النخاع', 'زراعة نخاع',
        'العناية المركزة', 'العنايه المركزه',
        'الرعاية المركزة', 'الرعايه المركزه',
    ];
    function isCrossRevenueDept(name) {
        if (!name) return false;
        return CROSS_REVENUE_DEPT_KEYWORDS.some(kw => name.includes(kw));
    }

    let crossDepts = [];       // [{id, name_ar}]
    let allRows = [];          // raw aggregated rows: [{patientId, patientName, nationalId, deptId, deptName, total, count, lastDate}]
    let activeDeptFilter = 'all';

    function getHeaders() { return window.getHeaders ? window.getHeaders() : {}; }

    async function fetchAllPages(baseQuery, headers, pageSize = 1000) {
        if (typeof window.fetchAllPages === 'function') {
            return window.fetchAllPages(baseQuery, headers, pageSize);
        }
        let allData = [], offset = 0;
        while (true) {
            const pageUrl = `${baseQuery}&limit=${pageSize}&offset=${offset}`;
            const response = await axios.get(pageUrl, { headers });
            const pageData = response.data || [];
            allData = allData.concat(pageData);
            if (pageData.length < pageSize) break;
            offset += pageSize;
            if (offset > 200000) break;
        }
        return allData;
    }

    function createSection() {
        const mainContainer = document.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen');
        if (!mainContainer) return false;
        if (document.getElementById('patientBalancesSection')) return true;

        const section = document.createElement('div');
        section.id = 'patientBalancesSection';
        section.className = 'section hidden';
        section.innerHTML = `
            <div class="bg-white rounded-xl shadow p-6">
                <div class="flex flex-wrap items-center justify-between gap-3 mb-4">
                    <h2 class="text-xl font-bold">🩺 أرصدة المرضى — الأقسام ذات الإيراد المتقاطع</h2>
                    <button onclick="refreshPatientBalances()" class="bg-indigo-600 text-white px-4 py-2 rounded-lg text-sm">
                        <i class="ri-refresh-line"></i> تحديث
                    </button>
                </div>
                <p class="text-sm text-gray-500 mb-4">
                    يعرض هذا القسم كل مريض تم تسجيل إيراد مباشر له في العمليات أو زرع النخاع أو الرعاية المركزة، مع إجمالي
                    الرصيد الحالي (الإيراد المباشر فقط) لكل مريض في كل قسم من هذه الأقسام الثلاثة.
                </p>

                <div class="grid md:grid-cols-4 gap-3 mb-4">
                    <div class="md:col-span-2">
                        <label class="block text-sm font-medium mb-1">بحث بالاسم أو الرقم القومي</label>
                        <input type="text" id="pbSearchInput" placeholder="ابحث..." class="w-full p-2 border rounded-lg" oninput="renderPatientBalancesTable()">
                    </div>
                    <div>
                        <label class="block text-sm font-medium mb-1">القسم</label>
                        <select id="pbDeptFilter" class="w-full p-2 border rounded-lg" onchange="onPatientBalancesDeptFilterChange()">
                            <option value="all">كل الأقسام الثلاثة</option>
                        </select>
                    </div>
                    <div class="flex items-end">
                        <button onclick="exportPatientBalancesToExcel()" class="bg-emerald-600 text-white w-full py-2 rounded-lg text-sm">
                            <i class="ri-file-excel-line"></i> تصدير Excel
                        </button>
                    </div>
                </div>

                <div id="pbSummaryCards" class="grid grid-cols-2 md:grid-cols-3 gap-3 mb-4"></div>

                <div class="overflow-x-auto max-h-[520px] overflow-y-auto">
                    <table class="w-full text-sm border-collapse">
                        <thead class="sticky top-0 bg-gray-100">
                            <tr>
                                <th class="p-2 text-right border-b">المريض</th>
                                <th class="p-2 text-right border-b">الرقم القومي</th>
                                <th class="p-2 text-right border-b">القسم</th>
                                <th class="p-2 text-right border-b">عدد الإدخالات</th>
                                <th class="p-2 text-right border-b">آخر تاريخ خدمة</th>
                                <th class="p-2 text-right border-b">الرصيد الحالي (ج.م)</th>
                            </tr>
                        </thead>
                        <tbody id="pbTableBody">
                            <tr><td colspan="6" class="text-center text-gray-400 py-8">جاري التحميل...</td></tr>
                        </tbody>
                    </table>
                </div>
            </div>
        `;

        mainContainer.appendChild(section);
        return true;
    }

    function addSidebarButton() {
        let sidebar = document.querySelector('.w-64 .space-y-2');
        if (!sidebar) sidebar = document.querySelector('.p-4.space-y-2');
        if (!sidebar) sidebar = document.querySelector('.w-64.bg-white.shadow-md .p-4.space-y-2');
        if (!sidebar) {
            const buttons = document.querySelectorAll('.sidebar-btn');
            if (buttons.length > 0 && buttons[0].parentElement) sidebar = buttons[0].parentElement;
        }
        if (!sidebar) return false;
        if (document.querySelector('button[data-module="patientBalancesSection"]')) return true;

        const button = document.createElement('button');
        button.setAttribute('data-module', 'patientBalancesSection');
        button.className = 'sidebar-btn w-full text-right p-3 rounded-lg hover:bg-gray-100 flex items-center justify-between';
        button.innerHTML = `<span>🩺 أرصدة المرضى المتقاطعة</span><i class="ri-user-heart-line"></i>`;
        button.onclick = () => {
            document.querySelectorAll('.section').forEach(sec => sec.classList.add('hidden'));
            const sec = document.getElementById('patientBalancesSection');
            if (sec) sec.classList.remove('hidden');
            document.querySelectorAll('.sidebar-btn').forEach(btn => btn.classList.remove('bg-gray-100'));
            button.classList.add('bg-gray-100');
            refreshPatientBalances();
        };
        sidebar.appendChild(button);
        return true;
    }

    async function loadCrossDepts() {
        const headers = getHeaders();
        const res = await axios.get(`${SUPABASE_URL}/rest/v1/departments?select=id,name_ar&is_active=eq.true`, { headers });
        crossDepts = (res.data || []).filter(d => isCrossRevenueDept(d.name_ar));

        const sel = document.getElementById('pbDeptFilter');
        if (sel) {
            sel.innerHTML = '<option value="all">كل الأقسام الثلاثة</option>' +
                crossDepts.map(d => `<option value="${d.id}">${d.name_ar}</option>`).join('');
        }
    }

    async function loadPatientBalances() {
        const tbody = document.getElementById('pbTableBody');
        if (tbody) tbody.innerHTML = '<tr><td colspan="6" class="text-center text-gray-400 py-8">جاري التحميل...</td></tr>';

        if (crossDepts.length === 0) {
            allRows = [];
            renderPatientBalancesTable();
            return;
        }

        const headers = getHeaders();
        const deptIds = crossDepts.map(d => d.id).join(',');

        // Direct entries only: department_id = sub_department_id, both within
        // the 3 cross-revenue departments. This is the exact same definition
        // used for the single-patient balance lookup in revenue.js.
        const query = `${SUPABASE_URL}/rest/v1/revenue_entries` +
            `?select=patient_id,department_id,sub_department_id,total_value,revenue_date,patients(name,national_id)` +
            `&department_id=in.(${deptIds})&sub_department_id=in.(${deptIds})&order=revenue_date.desc`;

        const data = await fetchAllPages(query, headers);
        const directRows = data.filter(r => r.department_id === r.sub_department_id);

        // Aggregate by patient + department
        const map = {};
        for (const r of directRows) {
            const key = `${r.patient_id}__${r.department_id}`;
            if (!map[key]) {
                const dept = crossDepts.find(d => d.id === r.department_id);
                map[key] = {
                    patientId: r.patient_id,
                    patientName: r.patients?.name || 'غير معروف',
                    nationalId: r.patients?.national_id || '-',
                    deptId: r.department_id,
                    deptName: dept ? dept.name_ar : '-',
                    total: 0,
                    count: 0,
                    lastDate: r.revenue_date,
                };
            }
            map[key].total += (r.total_value || 0);
            map[key].count += 1;
            if (r.revenue_date > map[key].lastDate) map[key].lastDate = r.revenue_date;
        }

        allRows = Object.values(map).sort((a, b) => b.total - a.total);
        renderPatientBalancesTable();
    }

    function onPatientBalancesDeptFilterChange() {
        activeDeptFilter = document.getElementById('pbDeptFilter').value;
        renderPatientBalancesTable();
    }

    function renderPatientBalancesTable() {
        const tbody = document.getElementById('pbTableBody');
        const summary = document.getElementById('pbSummaryCards');
        if (!tbody) return;

        const search = (document.getElementById('pbSearchInput')?.value || '').trim().toLowerCase();

        let rows = allRows;
        if (activeDeptFilter !== 'all') rows = rows.filter(r => r.deptId === parseInt(activeDeptFilter));
        if (search) rows = rows.filter(r =>
            r.patientName.toLowerCase().includes(search) || (r.nationalId || '').includes(search)
        );

        if (rows.length === 0) {
            tbody.innerHTML = '<tr><td colspan="6" class="text-center text-gray-400 py-8">لا توجد بيانات</td></tr>';
        } else {
            tbody.innerHTML = rows.map(r => `
                <tr class="hover:bg-gray-50 border-b">
                    <td class="p-2">${r.patientName}</td>
                    <td class="p-2">${r.nationalId}</td>
                    <td class="p-2">${r.deptName}</td>
                    <td class="p-2">${r.count}</td>
                    <td class="p-2">${r.lastDate || '-'}</td>
                    <td class="p-2 font-bold text-emerald-700">${r.total.toLocaleString()}</td>
                </tr>
            `).join('');
        }

        if (summary) {
            const totalPatients = new Set(rows.map(r => r.patientId)).size;
            const totalValue = rows.reduce((s, r) => s + r.total, 0);
            const totalEntries = rows.reduce((s, r) => s + r.count, 0);
            summary.innerHTML = `
                <div class="bg-cyan-50 rounded-lg p-3 text-center">
                    <div class="text-xs text-gray-500">عدد المرضى</div>
                    <div class="font-bold text-cyan-700 text-lg">${totalPatients.toLocaleString()}</div>
                </div>
                <div class="bg-emerald-50 rounded-lg p-3 text-center">
                    <div class="text-xs text-gray-500">إجمالي الرصيد (ج.م)</div>
                    <div class="font-bold text-emerald-700 text-lg">${totalValue.toLocaleString()}</div>
                </div>
                <div class="bg-indigo-50 rounded-lg p-3 text-center">
                    <div class="text-xs text-gray-500">عدد الإدخالات</div>
                    <div class="font-bold text-indigo-700 text-lg">${totalEntries.toLocaleString()}</div>
                </div>
            `;
        }
    }

    async function refreshPatientBalances() {
        try {
            await loadCrossDepts();
            await loadPatientBalances();
        } catch (e) {
            console.error('Error loading patient balances:', e);
            window.showToast && window.showToast('خطأ في تحميل أرصدة المرضى', 'error');
        }
    }

    function exportPatientBalancesToExcel() {
        const search = (document.getElementById('pbSearchInput')?.value || '').trim().toLowerCase();
        let rows = allRows;
        if (activeDeptFilter !== 'all') rows = rows.filter(r => r.deptId === parseInt(activeDeptFilter));
        if (search) rows = rows.filter(r =>
            r.patientName.toLowerCase().includes(search) || (r.nationalId || '').includes(search)
        );
        if (!rows.length) { window.showToast && window.showToast('لا توجد بيانات للتصدير', 'error'); return; }

        const exportRows = rows.map(r => ({
            'المريض': r.patientName,
            'الرقم القومي': r.nationalId,
            'القسم': r.deptName,
            'عدد الإدخالات': r.count,
            'آخر تاريخ خدمة': r.lastDate || '-',
            'الرصيد الحالي (ج.م)': r.total,
        }));
        const ws = XLSX.utils.json_to_sheet(exportRows);
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, 'أرصدة المرضى');
        XLSX.writeFile(wb, `patient_cross_revenue_balances_${new Date().toISOString().slice(0,10)}.xlsx`);
        window.showToast && window.showToast('تم تصدير الملف بنجاح', 'success');
    }

    async function init() {
        console.log('🩺 Initializing Patient Cross-Revenue Balances Module...');
        try {
            createSection();
            addSidebarButton();

            window.refreshPatientBalances = refreshPatientBalances;
            window.onPatientBalancesDeptFilterChange = onPatientBalancesDeptFilterChange;
            window.renderPatientBalancesTable = renderPatientBalancesTable;
            window.exportPatientBalancesToExcel = exportPatientBalancesToExcel;

            console.log('✅ Patient Cross-Revenue Balances Module ready');
            window.patientBalancesModuleReady = true;
        } catch (e) {
            console.error('❌ Patient Cross-Revenue Balances Module failed:', e);
            window.patientBalancesModuleReady = false;
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
