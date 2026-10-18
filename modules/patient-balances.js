/**
 * Patient Cross-Revenue Balances Module
 *
 * Shows every patient recorded in the 3 cross-revenue departments —
 * العمليات (O.R.) / زرع النخاع (BMT) / الرعاية المركزة (ICU) — together with
 * their cumulative DIRECT revenue in each of those departments to date.
 *
 * "Direct revenue" = rows where department_id = sub_department_id for one of these 3 departments
 * (same definition as the single-patient balance lookup in revenue.js). Cross-tracking rows
 * (main≠sub) are excluded so nothing is double-counted.
 *
 * Patched: stable paging (order had no unique tiebreaker -> rows could be duplicated/skipped between pages),
 * department scope from AccessControl (a dept-scoped user no longer sees other departments' patients),
 * escaped output (XSS), cent-safe totals, stale-refresh guard + visible error state, permission guard,
 * safe Excel export, Arabic-digit tolerant search, duplicate sidebar injection removed
 * (loader.js builds the button and calls refreshPatientBalances() on open).
 */
(function () {
    console.log('🩺 Patient Cross-Revenue Balances Module loading...');

    window.patientBalancesModuleReady = false;

    const SUPABASE_URL = 'https://rwvxhoubyztyeeyhamrn.supabase.co';
    const U = window.RCM;
    const esc = v => (U && U.escapeHtml ? U.escapeHtml(v) : String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])));
    const num = v => (U && U.num ? U.num(v) : (Number(v) || 0));
    const round2 = v => (U && U.round2 ? U.round2(v) : Math.round((Number(v) + Number.EPSILON) * 100) / 100);
    const errMsg = e => (U && U.errMsg ? U.errMsg(e) : (e?.response?.data?.message || e?.message || ''));
    const toast = (m, t) => { if (window.showToast) window.showToast(m, t); };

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
    let allRows = [];          // [{patientId, patientName, nationalId, deptId, deptName, total, count, lastDate}]
    let activeDeptFilter = 'all';
    let _seq = 0;

    function getHeaders() { return window.getHeaders ? window.getHeaders() : {}; }

    function canView() {
        if (window.AccessControl && window.AccessControl.canAccess) return window.AccessControl.canAccess('patientBalances');
        return true;   // legacy: loader.js already gates the sidebar button by role
    }
    function canExport() { return canView(); }

    // null = all departments, array = only these ids (same rule revenue.js uses)
    function allowedDeptIds() {
        if (window.AccessControl && window.AccessControl.allowedDepartmentIds) return window.AccessControl.allowedDepartmentIds();
        const ids = window.currentUserAllowedDeptIds;
        return Array.isArray(ids) && ids.length ? ids.map(Number) : null;
    }

    // Arabic-Indic digits -> Latin so searching a national ID works with either keyboard
    const normDigits = s => String(s || '')
        .replace(/[\u0660-\u0669]/g, d => String(d.charCodeAt(0) - 0x0660))
        .replace(/[\u06F0-\u06F9]/g, d => String(d.charCodeAt(0) - 0x06F0));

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
            if (offset > 200000) throw new Error('عدد السجلات أكبر من الحد المسموح للعرض');   // was a silent break -> wrong totals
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

    async function loadCrossDepts() {
        const res = await axios.get(`${SUPABASE_URL}/rest/v1/departments?select=id,name_ar&is_active=eq.true&order=id.asc`, { headers: getHeaders() });
        const allowed = allowedDeptIds();
        crossDepts = (res.data || []).filter(d => isCrossRevenueDept(d.name_ar))
            .filter(d => !allowed || allowed.includes(Number(d.id)));          // dept-scoped users only see their departments

        if (activeDeptFilter !== 'all' && !crossDepts.some(d => String(d.id) === String(activeDeptFilter))) activeDeptFilter = 'all';

        const sel = document.getElementById('pbDeptFilter');
        if (sel) {
            sel.innerHTML = '<option value="all">كل الأقسام الثلاثة</option>' +
                crossDepts.map(d => `<option value="${esc(d.id)}">${esc(d.name_ar)}</option>`).join('');
            sel.value = activeDeptFilter;
        }
    }

    async function loadPatientBalances(seq) {
        if (crossDepts.length === 0) {
            allRows = [];
            renderPatientBalancesTable();
            return;
        }

        const deptIds = crossDepts.map(d => encodeURIComponent(d.id)).join(',');

        // Direct entries only: department_id = sub_department_id, both inside the allowed cross-revenue departments.
        // Unique tiebreaker (id) keeps offset paging stable.
        const query = `${SUPABASE_URL}/rest/v1/revenue_entries` +
            `?select=id,patient_id,department_id,sub_department_id,total_value,revenue_date,patients(name,national_id)` +
            `&department_id=in.(${deptIds})&sub_department_id=in.(${deptIds})&order=revenue_date.desc,id.desc`;

        const data = await fetchAllPages(query, getHeaders());
        if (seq !== _seq) return;
        const directRows = data.filter(r => String(r.department_id) === String(r.sub_department_id));

        const deptName = {};
        crossDepts.forEach(d => { deptName[String(d.id)] = d.name_ar; });

        // Aggregate by patient + department
        const map = {};
        for (const r of directRows) {
            const key = `${r.patient_id}__${r.department_id}`;
            if (!map[key]) {
                map[key] = {
                    patientId: r.patient_id,
                    patientName: r.patients?.name || 'غير معروف',
                    nationalId: r.patients?.national_id || '-',
                    deptId: r.department_id,
                    deptName: deptName[String(r.department_id)] || '-',
                    total: 0,
                    count: 0,
                    lastDate: r.revenue_date,
                };
            }
            map[key].total = round2(map[key].total + num(r.total_value));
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

    function filteredRows() {
        const search = normDigits((document.getElementById('pbSearchInput')?.value || '').trim()).toLowerCase();
        let rows = allRows;
        if (activeDeptFilter !== 'all') rows = rows.filter(r => String(r.deptId) === String(activeDeptFilter));
        if (search) rows = rows.filter(r =>
            r.patientName.toLowerCase().includes(search) || normDigits(r.nationalId).includes(search)
        );
        return rows;
    }

    function renderPatientBalancesTable() {
        const tbody = document.getElementById('pbTableBody');
        const summary = document.getElementById('pbSummaryCards');
        if (!tbody) return;

        const rows = filteredRows();

        if (rows.length === 0) {
            tbody.innerHTML = '<tr><td colspan="6" class="text-center text-gray-400 py-8">لا توجد بيانات</td></tr>';
        } else {
            tbody.innerHTML = rows.map(r => `
                <tr class="hover:bg-gray-50 border-b">
                    <td class="p-2">${esc(r.patientName)}</td>
                    <td class="p-2">${esc(r.nationalId)}</td>
                    <td class="p-2">${esc(r.deptName)}</td>
                    <td class="p-2">${r.count}</td>
                    <td class="p-2">${esc(r.lastDate || '-')}</td>
                    <td class="p-2 font-bold text-emerald-700">${r.total.toLocaleString()}</td>
                </tr>
            `).join('');
        }

        if (summary) {
            const totalPatients = new Set(rows.map(r => r.patientId)).size;
            const totalValue = round2(rows.reduce((s, r) => s + r.total, 0));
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
        const tbody = document.getElementById('pbTableBody');
        if (!canView()) {
            if (tbody) tbody.innerHTML = '<tr><td colspan="6" class="text-center text-amber-600 py-8">غير مصرح لك بعرض هذه الوحدة</td></tr>';
            return;
        }
        const seq = ++_seq;
        if (tbody) tbody.innerHTML = '<tr><td colspan="6" class="text-center text-gray-400 py-8">جاري التحميل...</td></tr>';
        try {
            await loadCrossDepts();
            if (seq !== _seq) return;
            await loadPatientBalances(seq);
        } catch (e) {
            if (seq !== _seq) return;
            console.error('Error loading patient balances:', e);
            allRows = [];
            if (tbody) tbody.innerHTML = '<tr><td colspan="6" class="text-center text-red-500 py-8">حدث خطأ في تحميل أرصدة المرضى</td></tr>';
            toast('خطأ في تحميل أرصدة المرضى: ' + esc(errMsg(e)), 'error');
        }
    }

    // A cell starting with = + - @ is executed as a formula by Excel
    const safeCell = v => (typeof v === 'string' && /^[=+\-@\t\r]/.test(v)) ? "'" + v : v;

    function exportPatientBalancesToExcel() {
        if (!canExport()) { toast('غير مصرح لك بالتصدير', 'error'); return; }
        const rows = filteredRows();
        if (!rows.length) { toast('لا توجد بيانات للتصدير', 'error'); return; }

        const exportRows = rows.map(r => ({
            'المريض': safeCell(r.patientName),
            'الرقم القومي': safeCell(r.nationalId),
            'القسم': safeCell(r.deptName),
            'عدد الإدخالات': r.count,
            'آخر تاريخ خدمة': r.lastDate || '-',
            'الرصيد الحالي (ج.م)': r.total,
        }));
        const ws = XLSX.utils.json_to_sheet(exportRows);
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, 'أرصدة المرضى');
        const d = (U && U.localISODate) ? U.localISODate(new Date()) : (() => { const n = new Date(), p = x => String(x).padStart(2, '0'); return `${n.getFullYear()}-${p(n.getMonth() + 1)}-${p(n.getDate())}`; })();
        XLSX.writeFile(wb, `patient_cross_revenue_balances_${d}.xlsx`);
        toast('تم تصدير الملف بنجاح', 'success');
    }

    async function init() {
        console.log('🩺 Initializing Patient Cross-Revenue Balances Module...');
        try {
            createSection();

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
