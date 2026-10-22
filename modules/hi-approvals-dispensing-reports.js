/* ══ HEALTH-INSURANCE WORKFLOW (hi-*) ══ page: «تقارير الموافقات والصرف» · formerly reports.js ══ */
/**
 * Reports Module — Approvals, Purchases & Items Reports
 * Patched: all filtering server-side (kept) + escaped output (XSS), paged fetch up to a hard cap
 * with a visible "truncated" notice (was a silent limit=2000), 0 values no longer shown as '-',
 * numeric totals computed safely, date-range validation, stale-response guard,
 * Excel export: safe filename (no ':'), formula-injection neutralised.
 */

(function () {
    'use strict';

    const SUPABASE_URL = 'https://rwvxhoubyztyeeyhamrn.supabase.co';
    const U = window.RCM;
    const esc = v => (U && U.escapeHtml ? U.escapeHtml(v) : String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])));
    const num = v => (U && U.num ? U.num(v) : (Number(v) || 0));
    const round2 = v => (U && U.round2 ? U.round2(v) : Math.round((Number(v) + Number.EPSILON) * 100) / 100);
    const errMsg = e => (U && U.errMsg ? U.errMsg(e) : (e?.response?.data?.message || e?.message || ''));

    const PAGE = 1000;                 // PostgREST max rows per response
    const HARD_CAP = 10000;            // beyond this the report asks the user to narrow the range

    let currentReportType = 'approvals';
    let currentReportData = [];
    let _seq = 0;

    function canView() {
        if (window.AccessControl && window.AccessControl.canAccess) return window.AccessControl.canAccess('reports');
        return typeof window.hasPermission === 'function' ? window.hasPermission('view_reports') : true;
    }

    // Paged GET with a cap. Returns {rows, truncated}
    async function getCapped(url) {
        const rows = [];
        for (let from = 0; from < HARD_CAP; from += PAGE) {
            const r = await axios.get(url, {
                headers: { ...window.getHeaders(), Range: `${from}-${from + PAGE - 1}`, 'Range-Unit': 'items' }
            });
            const part = r.data || [];
            rows.push(...part);
            if (part.length < PAGE) return { rows, truncated: false };
        }
        return { rows, truncated: true };
    }

    function setReportTab(tab) {
        currentReportType = tab;
        document.getElementById('tabApprovalsBtn').classList.toggle('active', tab === 'approvals');
        document.getElementById('tabPurchasesBtn').classList.toggle('active', tab === 'purchases');
        document.getElementById('tabItemsBtn').classList.toggle('active', tab === 'items');
        document.getElementById('itemFilterDiv').classList.toggle('hidden', tab !== 'items');
        generateReport();
    }

    async function generateReport() {
        const startDate = document.getElementById('reportStartDate').value;
        const endDate   = document.getElementById('reportEndDate').value;
        const status    = document.getElementById('reportApprovalStatus')?.value || 'all';
        const itemId    = document.getElementById('reportItemFilter')?.value || '';
        const container = document.getElementById('reportResults');

        if (!canView()) {
            container.innerHTML = '<div class="text-center text-amber-600 py-10">غير مصرح لك بعرض التقارير</div>';
            return;
        }

        // Require at least one date bound to avoid full-table scans
        if (!startDate && !endDate) {
            container.innerHTML = '<div class="text-center text-amber-600 py-10">الرجاء تحديد نطاق تاريخ للبحث</div>';
            return;
        }
        if (startDate && endDate && startDate > endDate) {
            container.innerHTML = '<div class="text-center text-amber-600 py-10">تاريخ البداية بعد تاريخ النهاية</div>';
            return;
        }

        const seq = ++_seq;
        container.innerHTML = '<div class="text-center text-gray-400 py-10"><i class="ri-loader-4-line animate-spin text-xl"></i><p class="mt-2">جاري تحميل البيانات...</p></div>';

        let results = [];
        let truncated = false;
        try {
            if (currentReportType === 'approvals') {
                let url = `${SUPABASE_URL}/rest/v1/approvals?select=id,approval_number,issue_date,expiry_date,status,description,patients(name,national_id,insurance_number,usufruct_law),profiles(full_name)`;
                if (status === 'expired') url += `&or=(status.eq.expired,expiry_date.lt.${new Date().toLocaleDateString('en-CA')})`;       // date-based: the stored status can lag
                else if (status === 'active') url += `&status=eq.active&expiry_date=gte.${new Date().toLocaleDateString('en-CA')}`;
                else if (status !== 'all') url += `&status=eq.${encodeURIComponent(status)}`;
                if (startDate) url += `&issue_date=gte.${encodeURIComponent(startDate)}`;
                if (endDate)   url += `&issue_date=lte.${encodeURIComponent(endDate)}`;
                url += '&order=issue_date.desc,id.desc';

                const r = await getCapped(url);
                truncated = r.truncated;
                results = r.rows.map(a => ({
                    'رقم الموافقة':      a.approval_number,
                    'المريض':            a.patients?.name,
                    'الرقم القومي':      a.patients?.national_id,
                    'تاريخ الإصدار':     a.issue_date,
                    'تاريخ الانتهاء':    a.expiry_date,
                    'الرقم التأميني':    a.patients?.insurance_number || '',
                    'قانون الانتفاع':    a.patients?.usufruct_law || '',
                    'الحالة':            a.status === 'sent_to_insurance' ? 'أُرسلت للتأمين' : ((a.status === 'expired' || (a.expiry_date && a.expiry_date < new Date().toLocaleDateString('en-CA'))) ? 'منتهية' : 'سارية'),
                    'الوصف':             a.description || '',
                    'تم الإدخال بواسطة': a.profiles?.full_name || ''
                }));
                document.getElementById('reportTitle').textContent = 'تقرير الموافقات';

            } else if (currentReportType === 'purchases') {
                let url = `${SUPABASE_URL}/rest/v1/purchases?select=id,service_date,quantity,unit_price,custom_item_name,custom_type_id,custom_type:service_types!custom_type_id(type_name),stay_from,stay_to,approvals(approval_number,patients(name,national_id)),service_items_backup(item_name),profiles(full_name)`;
                url += '&is_refunded=neq.true';           // refunded rows are not real spend
                if (startDate) url += `&service_date=gte.${encodeURIComponent(startDate)}`;
                if (endDate)   url += `&service_date=lte.${encodeURIComponent(endDate)}`;
                url += '&order=service_date.desc,id.desc';

                const r = await getCapped(url);
                truncated = r.truncated;
                results = r.rows.map(p => ({
                    'تاريخ الصرف':       p.service_date,
                    'المريض':            p.approvals?.patients?.name,
                    'الرقم القومي':      p.approvals?.patients?.national_id,
                    'رقم الموافقة':      p.approvals?.approval_number,
                    'الصنف':             p.custom_item_name ? p.custom_item_name + ' (صنف آخر' + (p.custom_type?.type_name ? ' · ' + p.custom_type.type_name : '') + ')' : p.service_items_backup?.item_name,
                    'فترة الإقامة':      (p.stay_from && p.stay_to) ? `${p.stay_from} ← ${p.stay_to}` : '',
                    'الكمية':            p.quantity,
                    'سعر الوحدة':        p.unit_price,
                    'الإجمالي':          round2(num(p.quantity) * num(p.unit_price)).toFixed(2),
                    'تم الصرف بواسطة':  p.profiles?.full_name || ''
                }));
                document.getElementById('reportTitle').textContent = 'تقرير المشتريات والصرف';

            } else if (currentReportType === 'items') {
                let url = `${SUPABASE_URL}/rest/v1/purchases?select=id,service_date,quantity,unit_price,service_item_id,custom_item_name,custom_type_id,custom_type:service_types!custom_type_id(type_name),stay_from,stay_to,approvals(patients(name,national_id)),service_items_backup(item_name),profiles(full_name)`;
                url += '&is_refunded=neq.true';
                if (itemId)    url += `&service_item_id=eq.${encodeURIComponent(itemId)}`;
                if (startDate) url += `&service_date=gte.${encodeURIComponent(startDate)}`;
                if (endDate)   url += `&service_date=lte.${encodeURIComponent(endDate)}`;
                url += '&order=service_date.desc,id.desc';

                const r = await getCapped(url);
                truncated = r.truncated;
                results = r.rows.map(p => ({
                    'الصنف':        p.custom_item_name ? p.custom_item_name + ' (صنف آخر)' : p.service_items_backup?.item_name,
                    'تاريخ الصرف': p.service_date,
                    'المريض':       p.approvals?.patients?.name,
                    'فترة الإقامة': (p.stay_from && p.stay_to) ? `${p.stay_from} ← ${p.stay_to}` : '',
                    'الكمية':       p.quantity,
                    'الإجمالي':     round2(num(p.quantity) * num(p.unit_price)).toFixed(2),
                    'بواسطة':       p.profiles?.full_name || ''
                }));
                document.getElementById('reportTitle').textContent = 'تقرير حركة الأصناف';
            }

            if (seq !== _seq) return;                    // a newer request owns the screen
            currentReportData = results;

            if (!results.length) {
                container.innerHTML = '<div class="text-center text-gray-400 py-10">لا توجد بيانات</div>';
                return;
            }

            const columns = Object.keys(results[0]);
            const cell = v => (v === null || v === undefined || v === '') ? '-' : esc(v);   // keep 0
            const notice = truncated
                ? `<div class="mb-3 p-3 bg-amber-50 text-amber-700 rounded-lg text-sm">تم عرض أول ${HARD_CAP.toLocaleString()} سجل فقط. ضيّق النطاق الزمني للحصول على كل النتائج.</div>`
                : '';
            container.innerHTML = `
                ${notice}
                <div class="mb-2 text-sm text-gray-500">عدد السجلات: ${results.length.toLocaleString()}</div>
                <div class="overflow-x-auto">
                    <table class="min-w-full text-sm border">
                        <thead class="bg-gray-100">
                            <tr>${columns.map(c => `<th class="p-2 border text-right">${esc(c)}</th>`).join('')}</tr>
                        </thead>
                        <tbody>
                            ${results.map(row =>
                                `<tr class="border-b hover:bg-gray-50">${columns.map(c => `<td class="p-2 border">${cell(row[c])}</td>`).join('')}</tr>`
                            ).join('')}
                        </tbody>
                    </table>
                </div>`;
        } catch (e) {
            if (seq !== _seq) return;
            console.error('Report generation error:', e);
            window.showToast('خطأ في إنشاء التقرير: ' + esc(errMsg(e)), 'error');
            container.innerHTML = '<div class="text-center text-red-500 py-10">حدث خطأ في تحميل البيانات</div>';
        }
    }

    // A cell starting with = + - @ (or tab/CR) is executed as a formula by Excel
    function safeCell(v) {
        if (typeof v === 'string' && /^[=+\-@\t\r]/.test(v)) return "'" + v;
        return v;
    }

    function exportReportToExcel() {
        if (!currentReportData.length) { window.showToast('لا توجد بيانات للتصدير', 'error'); return; }
        if (!canView()) { window.showToast('غير مصرح لك بالتصدير', 'error'); return; }
        const rows = currentReportData.map(r => {
            const o = {};
            Object.keys(r).forEach(k => { o[k] = safeCell(r[k]); });
            return o;
        });
        const ws = XLSX.utils.json_to_sheet(rows);
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, 'Report');
        const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');   // ':' is illegal in Windows filenames
        XLSX.writeFile(wb, `report_${currentReportType}_${stamp}.xlsx`);
        window.showToast('تم التصدير بنجاح', 'success');
    }

    window.setReportTab        = setReportTab;
    window.generateReport      = generateReport;
    window.exportReportToExcel = exportReportToExcel;

    console.log('✅ Reports module loaded');
})();
