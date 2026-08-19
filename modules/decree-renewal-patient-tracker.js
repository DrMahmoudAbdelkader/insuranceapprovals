/*
 * Patient Decree-Renewal Tracker
 *
 * This is intentionally separate from modules/decree-renewal.js. The existing
 * module handles decree-renewal operations; this module tracks the patients
 * submitted from Revenue as needing a renewal.
 */
(function () {
    'use strict';

    const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';
    const SECTION_ID = 'decreeRenewalPatientTrackerSection';
    const READY_FLAG = 'decreeRenewalPatientTrackerReady';
    const DATE_INPUT_OPTIONS = { year: 'numeric', month: '2-digit', day: '2-digit' };

    let rows = [];
    let departments = [];
    let chart = null;
    let initialized = false;

    window[READY_FLAG] = true;

    function headers() {
        return window.getHeaders ? window.getHeaders() : {};
    }

    async function currentRole() {
        if (typeof window.getSharedRole === 'function') {
            const role = await window.getSharedRole();
            return typeof role === 'string' ? role : role?.role;
        }
        return window.currentUserRole || localStorage.getItem('_cachedUserRole') || 'staff';
    }

    async function requireAdmin() {
        const role = await currentRole();
        if (role !== 'admin') {
            throw new Error('هذه الصفحة متاحة للمدير العام فقط');
        }
        return true;
    }

    function escapeHtml(value) {
        return String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;');
    }

    function todayIso() {
        return new Date().toISOString().slice(0, 10);
    }

    function monthStartIso() {
        const d = new Date();
        d.setDate(1);
        return d.toISOString().slice(0, 10);
    }

    function showToast(message, type) {
        if (typeof window.showToast === 'function') window.showToast(message, type);
        else console[type === 'error' ? 'error' : 'log'](message);
    }

    function ensureSection() {
        if (document.getElementById(SECTION_ID)) return document.getElementById(SECTION_ID);
        const container = document.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen')
            || document.querySelector('main .flex-1')
            || document.querySelector('main')
            || document.body;
        if (!container) return null;

        const section = document.createElement('section');
        section.id = SECTION_ID;
        section.className = 'section hidden';
        container.appendChild(section);
        return section;
    }

    function renderShell() {
        const section = ensureSection();
        if (!section) return null;
        if (initialized) return section;
        initialized = true;

        section.innerHTML = `
            <div class="space-y-6" dir="rtl">
                <div class="bg-white rounded-xl shadow p-6 border-r-4 border-indigo-600">
                    <div class="flex flex-wrap items-center justify-between gap-3">
                        <div>
                            <h2 class="text-2xl font-bold text-gray-800">متابعة مرضى تجديد القرارات</h2>
                            <p class="text-sm text-gray-500 mt-1">متابعة طلبات التجديد التي تم إدخالها من صفحة الإيرادات فقط. هذه الصفحة مستقلة عن وحدة تنفيذ تجديد القرارات.</p>
                        </div>
                        <div class="flex gap-2">
                            <button id="decreeRenewalTrackerRefresh" class="px-4 py-2 rounded-lg bg-indigo-600 text-white hover:bg-indigo-700">
                                <i class="ri-refresh-line"></i> تحديث
                            </button>
                            <button id="decreeRenewalTrackerExport" class="px-4 py-2 rounded-lg bg-emerald-600 text-white hover:bg-emerald-700">
                                <i class="ri-file-excel-2-line"></i> تصدير Excel
                            </button>
                        </div>
                    </div>
                    <div class="mt-3 px-3 py-2 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-sm">
                        <i class="ri-lock-line"></i> هذه الوحدة متاحة لحسابات <strong>admin</strong> فقط.
                    </div>
                </div>

                <div id="decreeRenewalTrackerSummary" class="grid grid-cols-1 md:grid-cols-4 gap-4"></div>

                <div class="bg-white rounded-xl shadow p-6">
                    <div class="grid grid-cols-1 md:grid-cols-5 gap-3 items-end">
                        <div>
                            <label class="block text-sm font-semibold mb-1">من تاريخ</label>
                            <input id="decreeRenewalTrackerStart" type="date" value="${monthStartIso()}" class="w-full p-2 border rounded-lg">
                        </div>
                        <div>
                            <label class="block text-sm font-semibold mb-1">إلى تاريخ</label>
                            <input id="decreeRenewalTrackerEnd" type="date" value="${todayIso()}" class="w-full p-2 border rounded-lg">
                        </div>
                        <div>
                            <label class="block text-sm font-semibold mb-1">الحالة</label>
                            <select id="decreeRenewalTrackerStatus" class="w-full p-2 border rounded-lg">
                                <option value="all">الكل</option>
                                <option value="pending" selected>لم تتم المعالجة</option>
                                <option value="processed">تمت المعالجة</option>
                            </select>
                        </div>
                        <div>
                            <label class="block text-sm font-semibold mb-1">القسم الرئيسي</label>
                            <select id="decreeRenewalTrackerDepartment" class="w-full p-2 border rounded-lg">
                                <option value="all">كل الأقسام</option>
                            </select>
                        </div>
                        <div>
                            <button id="decreeRenewalTrackerApply" class="w-full px-4 py-2 rounded-lg bg-slate-700 text-white hover:bg-slate-800">
                                <i class="ri-search-line"></i> بحث
                            </button>
                        </div>
                    </div>
                    <div class="mt-3">
                        <input id="decreeRenewalTrackerSearch" type="search" placeholder="بحث باسم المريض أو الرقم القومي أو رقم الملف أو اسم القرار..." class="w-full p-2 border rounded-lg">
                    </div>
                </div>

                <div class="grid grid-cols-1 lg:grid-cols-3 gap-6">
                    <div class="lg:col-span-1 bg-white rounded-xl shadow p-5">
                        <h3 class="font-bold text-gray-700 mb-3">ملخص حسب اسم القرار</h3>
                        <div id="decreeRenewalTrackerChart" class="space-y-2"></div>
                    </div>
                    <div class="lg:col-span-2 bg-white rounded-xl shadow p-5">
                        <div id="decreeRenewalTrackerResults"></div>
                    </div>
                </div>
            </div>`;

        document.getElementById('decreeRenewalTrackerRefresh').onclick = loadData;
        document.getElementById('decreeRenewalTrackerApply').onclick = loadData;
        document.getElementById('decreeRenewalTrackerExport').onclick = exportExcel;
        document.getElementById('decreeRenewalTrackerSearch').oninput = renderResults;
        return section;
    }

    async function loadDepartments() {
        try {
            const response = await axios.get(`${SUPABASE_URL}/rest/v1/departments?select=id,name_ar&is_active=eq.true&order=name_ar.asc`, { headers: headers() });
            departments = response.data || [];
        } catch (error) {
            console.warn('Could not load departments for decree-renewal tracker', error);
            departments = [];
        }

        const select = document.getElementById('decreeRenewalTrackerDepartment');
        if (!select) return;
        const previous = select.value;
        select.innerHTML = '<option value="all">كل الأقسام</option>' + departments.map(d =>
            `<option value="${escapeHtml(d.id)}">${escapeHtml(d.name_ar)}</option>`
        ).join('');
        if ([...select.options].some(o => o.value === previous)) select.value = previous;
    }

    function selectedFilters() {
        const start = document.getElementById('decreeRenewalTrackerStart')?.value;
        const end = document.getElementById('decreeRenewalTrackerEnd')?.value;
        if (!start || !end) throw new Error('الرجاء اختيار الفترة الزمنية');
        if (start > end) throw new Error('تاريخ البداية يجب أن يسبق تاريخ النهاية');
        return {
            start,
            end,
            status: document.getElementById('decreeRenewalTrackerStatus')?.value || 'pending',
            departmentId: document.getElementById('decreeRenewalTrackerDepartment')?.value || 'all',
        };
    }

    async function loadData() {
        try {
            await requireAdmin();
            renderShell();
            const filters = selectedFilters();
            const query = new URLSearchParams();
            query.set('select', '*,patients(id,name,national_id,patient_file_number)');
            query.set('needs_decree_renewal', 'eq.true');
            // PostgREST accepts repeated query keys for two operators on one column.
            query.append('revenue_date', `gte.${filters.start}`);
            query.append('revenue_date', `lte.${filters.end}`);
            query.set('order', 'revenue_date.desc,created_at.desc');
            if (filters.status === 'pending') query.set('decree_renewal_processed', 'eq.false');
            if (filters.status === 'processed') query.set('decree_renewal_processed', 'eq.true');
            if (filters.departmentId !== 'all') query.set('department_id', `eq.${filters.departmentId}`);

            const response = await axios.get(`${SUPABASE_URL}/rest/v1/revenue_entries?${query.toString()}`, { headers: headers() });
            rows = response.data || [];

            if (typeof window.fetchUserNamesBatch === 'function' && rows.length) {
                const ids = rows.map(r => r.created_by).filter(Boolean);
                const names = await window.fetchUserNamesBatch(ids);
                rows.forEach(r => { r.created_by_name = names[r.created_by] || 'غير معروف'; });
            }

            renderResults();
        } catch (error) {
            console.error('Decree-renewal tracker load error:', error);
            const results = document.getElementById('decreeRenewalTrackerResults');
            if (results) results.innerHTML = `<div class="p-4 rounded-lg bg-red-50 text-red-700">${escapeHtml(error.message)}</div>`;
            showToast(error.message, 'error');
        }
    }

    function visibleRows() {
        const query = (document.getElementById('decreeRenewalTrackerSearch')?.value || '').trim().toLowerCase();
        if (!query) return rows;
        return rows.filter(r => [
            r.patients?.name,
            r.patients?.national_id,
            r.patients?.patient_file_number,
            r.decree_number,
            r.decree_renewal_name,
            departments.find(d => Number(d.id) === Number(r.department_id))?.name_ar,
        ].filter(Boolean).join(' ').toLowerCase().includes(query));
    }

    function formatDate(value) {
        if (!value) return '-';
        try { return new Date(`${value}T00:00:00`).toLocaleDateString('ar-EG', DATE_INPUT_OPTIONS); }
        catch (_) { return value; }
    }

    function renderSummary(data) {
        const pending = data.filter(r => r.decree_renewal_processed !== true).length;
        const processed = data.filter(r => r.decree_renewal_processed === true).length;
        const patients = new Set(data.map(r => r.patient_id)).size;
        const names = new Set(data.map(r => r.decree_renewal_name).filter(Boolean)).size;
        const cards = [
            ['إجمالي الطلبات', data.length, 'indigo'],
            ['لم تتم المعالجة', pending, 'rose'],
            ['تمت المعالجة', processed, 'emerald'],
            ['مرضى / قرارات مختلفة', `${patients} / ${names}`, 'sky'],
        ];
        document.getElementById('decreeRenewalTrackerSummary').innerHTML = cards.map(([label, value, color]) => `
            <div class="bg-${color}-50 border border-${color}-200 rounded-xl p-4 text-center">
                <div class="text-2xl font-bold text-${color}-700">${escapeHtml(value)}</div>
                <div class="text-sm text-gray-600 mt-1">${escapeHtml(label)}</div>
            </div>`).join('');
    }

    function renderChart(data) {
        const chartRoot = document.getElementById('decreeRenewalTrackerChart');
        if (!chartRoot) return;
        const counts = {};
        data.forEach(r => { const name = r.decree_renewal_name || 'غير محدد'; counts[name] = (counts[name] || 0) + 1; });
        const entries = Object.entries(counts).sort((a, b) => b[1] - a[1]);
        const max = entries[0]?.[1] || 1;
        chartRoot.innerHTML = entries.length ? entries.map(([name, count]) => `
            <div class="text-sm">
                <div class="flex justify-between gap-2 mb-1"><span class="truncate" title="${escapeHtml(name)}">${escapeHtml(name)}</span><strong>${count}</strong></div>
                <div class="h-2 bg-gray-100 rounded-full overflow-hidden"><div class="h-full bg-indigo-500 rounded-full" style="width:${Math.max(4, Math.round(count / max * 100))}%"></div></div>
            </div>`).join('') : '<div class="text-gray-400 text-sm">لا توجد بيانات</div>';
    }

    function renderResults() {
        const data = visibleRows();
        const results = document.getElementById('decreeRenewalTrackerResults');
        if (!results) return;
        renderSummary(data);
        renderChart(data);
        if (!data.length) {
            results.innerHTML = '<div class="text-center text-gray-400 py-10">لا توجد طلبات تجديد في نطاق البحث المحدد</div>';
            return;
        }
        results.innerHTML = `
            <div class="flex items-center justify-between mb-3">
                <h3 class="font-bold text-gray-700">الطلبات (${data.length})</h3>
                <span class="text-xs text-gray-500">يمكن تغيير الحالة من زر الإجراء لكل طلب</span>
            </div>
            <div class="overflow-x-auto">
                <table class="w-full text-sm border">
                    <thead class="bg-gray-100"><tr>
                        <th class="p-2 border">التاريخ</th><th class="p-2 border">المريض</th><th class="p-2 border">الرقم القومي</th>
                        <th class="p-2 border">رقم الملف</th><th class="p-2 border">القسم</th><th class="p-2 border">اسم القرار</th>
                        <th class="p-2 border">رقم القرار</th><th class="p-2 border">الحالة</th><th class="p-2 border">الإجراء</th>
                    </tr></thead>
                    <tbody>${data.map(r => {
                        const processed = r.decree_renewal_processed === true;
                        const dept = departments.find(d => Number(d.id) === Number(r.department_id))?.name_ar || '-';
                        return `<tr class="border-b hover:bg-gray-50">
                            <td class="p-2 border whitespace-nowrap">${escapeHtml(formatDate(r.revenue_date))}</td>
                            <td class="p-2 border">${escapeHtml(r.patients?.name || '-')}</td>
                            <td class="p-2 border font-mono">${escapeHtml(r.patients?.national_id || '-')}</td>
                            <td class="p-2 border font-mono">${escapeHtml(r.patients?.patient_file_number || '-')}</td>
                            <td class="p-2 border">${escapeHtml(dept)}</td>
                            <td class="p-2 border font-semibold">${escapeHtml(r.decree_renewal_name || '-')}</td>
                            <td class="p-2 border font-mono">${escapeHtml(r.decree_number || '-')}</td>
                            <td class="p-2 border"><span class="px-2 py-1 rounded-full text-xs ${processed ? 'bg-emerald-100 text-emerald-700' : 'bg-rose-100 text-rose-700'}">${processed ? 'تمت المعالجة' : 'لم تتم المعالجة'}</span></td>
                            <td class="p-2 border whitespace-nowrap">
                                <button onclick="window.toggleDecreeRenewalPatientProcessed(${Number(r.id)}, ${processed ? 'false' : 'true'})" class="px-2 py-1 rounded ${processed ? 'bg-amber-100 text-amber-700' : 'bg-emerald-100 text-emerald-700'}">
                                    <i class="ri-${processed ? 'arrow-go-back' : 'check'}-line"></i> ${processed ? 'إرجاع للمعلّق' : 'تحديد كمعالج'}
                                </button>
                            </td>
                        </tr>`;
                    }).join('')}</tbody>
                </table>
            </div>`;
    }

    async function toggleProcessed(id, processed) {
        try {
            await requireAdmin();
            await axios.patch(`${SUPABASE_URL}/rest/v1/revenue_entries?id=eq.${encodeURIComponent(id)}`, {
                decree_renewal_processed: Boolean(processed),
            }, { headers: headers() });
            const row = rows.find(r => Number(r.id) === Number(id));
            if (row) row.decree_renewal_processed = Boolean(processed);
            renderResults();
            showToast(processed ? 'تم تحديد طلب التجديد كمعالج' : 'تم إرجاع طلب التجديد إلى قائمة المعلّق', 'success');
        } catch (error) {
            console.error('Decree-renewal tracker update error:', error);
            showToast(error.message, 'error');
        }
    }

    function exportExcel() {
        const data = visibleRows();
        if (!data.length) { showToast('لا توجد بيانات لتصديرها', 'error'); return; }
        if (!window.XLSX) { showToast('مكتبة Excel غير متاحة', 'error'); return; }
        const exportRows = data.map(r => ({
            'تاريخ تقديم الخدمة': r.revenue_date || '-',
            'اسم المريض': r.patients?.name || '-',
            'الرقم القومي': r.patients?.national_id || '-',
            'رقم الملف': r.patients?.patient_file_number || '-',
            'القسم الرئيسي': departments.find(d => Number(d.id) === Number(r.department_id))?.name_ar || '-',
            'اسم القرار المطلوب تجديده': r.decree_renewal_name || '-',
            'رقم القرار': r.decree_number || '-',
            'الحالة': r.decree_renewal_processed === true ? 'تمت المعالجة' : 'لم تتم المعالجة',
            'تم الإدخال بواسطة': r.created_by_name || '-',
            'ملاحظات': r.notes || '-',
        }));
        const ws = XLSX.utils.json_to_sheet(exportRows);
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, 'طلبات تجديد القرارات');
        const start = document.getElementById('decreeRenewalTrackerStart')?.value || todayIso();
        const end = document.getElementById('decreeRenewalTrackerEnd')?.value || todayIso();
        XLSX.writeFile(wb, `decree_renewal_patients_${start}_${end}.xlsx`);
        showToast('تم تصدير بيانات طلبات التجديد بنجاح', 'success');
    }

    window.loadDecreeRenewalPatientTracker = async function () {
        const section = renderShell();
        if (section) section.classList.remove('hidden');
        await requireAdmin();
        await loadDepartments();
        await loadData();
    };
    window.toggleDecreeRenewalPatientProcessed = toggleProcessed;

    console.log('✅ Patient decree-renewal tracker module loaded (admin only)');
})();
