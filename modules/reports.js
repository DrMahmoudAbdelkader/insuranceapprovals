/**
 * Reports Module — Approvals, Purchases & Items Reports
 * FIX: All filtering now done SERVER-SIDE via Supabase query params.
 *      The original code fetched ALL rows then filtered in JS — with 60K+
 *      rows this caused full-table scans and Warp thread timeouts.
 * Extracted from index.html inline script.
 */

(function () {
    'use strict';

    const SUPABASE_URL = 'https://rwvxhoubyztyeeyhamrn.supabase.co';

    let currentReportType = 'approvals';
    let currentReportData = [];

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

        // Require at least one date bound to avoid full-table scans
        if (!startDate && !endDate) {
            container.innerHTML = '<div class="text-center text-amber-600 py-10">الرجاء تحديد نطاق تاريخ للبحث</div>';
            return;
        }

        container.innerHTML = '<div class="text-center text-gray-400 py-10"><i class="ri-loader-4-line animate-spin text-xl"></i><p class="mt-2">جاري تحميل البيانات...</p></div>';

        let results = [];
        try {
            if (currentReportType === 'approvals') {
                // FIX: apply status + date filters in the query, not client-side
                let url = `${SUPABASE_URL}/rest/v1/approvals?select=approval_number,issue_date,expiry_date,status,description,patients(name,national_id),profiles(full_name)`;
                if (status !== 'all') url += `&status=eq.${status}`;
                if (startDate) url += `&issue_date=gte.${startDate}`;
                if (endDate)   url += `&issue_date=lte.${endDate}`;
                url += '&order=issue_date.desc&limit=2000';

                const res = await axios.get(url, { headers: window.getHeaders() });
                results = (res.data || []).map(a => ({
                    'رقم الموافقة':      a.approval_number,
                    'المريض':            a.patients?.name,
                    'الرقم القومي':      a.patients?.national_id,
                    'تاريخ الإصدار':     a.issue_date,
                    'تاريخ الانتهاء':    a.expiry_date,
                    'الحالة':            a.status === 'active' ? 'سارية' : 'منتهية',
                    'الوصف':             a.description || '',
                    'تم الإدخال بواسطة': a.profiles?.full_name || ''
                }));
                document.getElementById('reportTitle').innerHTML = 'تقرير الموافقات';

            } else if (currentReportType === 'purchases') {
                // FIX: server-side date filter, push join to Supabase
                let url = `${SUPABASE_URL}/rest/v1/purchases?select=service_date,quantity,unit_price,approvals(approval_number,patients(name,national_id)),service_items(item_name),profiles(full_name)`;
                if (startDate) url += `&service_date=gte.${startDate}`;
                if (endDate)   url += `&service_date=lte.${endDate}`;
                url += '&order=service_date.desc&limit=2000';

                const res = await axios.get(url, { headers: window.getHeaders() });
                results = (res.data || []).map(p => ({
                    'تاريخ الصرف':       p.service_date,
                    'المريض':            p.approvals?.patients?.name,
                    'الرقم القومي':      p.approvals?.patients?.national_id,
                    'رقم الموافقة':      p.approvals?.approval_number,
                    'الصنف':             p.service_items?.item_name,
                    'الكمية':            p.quantity,
                    'سعر الوحدة':        p.unit_price,
                    'الإجمالي':          (p.quantity * p.unit_price).toFixed(2),
                    'تم الصرف بواسطة':  p.profiles?.full_name || ''
                }));
                document.getElementById('reportTitle').innerHTML = 'تقرير المشتريات والصرف';

            } else if (currentReportType === 'items') {
                // FIX: server-side item + date filter
                let url = `${SUPABASE_URL}/rest/v1/purchases?select=service_date,quantity,unit_price,service_item_id,approvals(patients(name,national_id)),service_items(item_name),profiles(full_name)`;
                if (itemId)    url += `&service_item_id=eq.${itemId}`;
                if (startDate) url += `&service_date=gte.${startDate}`;
                if (endDate)   url += `&service_date=lte.${endDate}`;
                url += '&order=service_date.desc&limit=2000';

                const res = await axios.get(url, { headers: window.getHeaders() });
                results = (res.data || []).map(p => ({
                    'الصنف':        p.service_items?.item_name,
                    'تاريخ الصرف': p.service_date,
                    'المريض':       p.approvals?.patients?.name,
                    'الكمية':       p.quantity,
                    'الإجمالي':     (p.quantity * p.unit_price).toFixed(2),
                    'بواسطة':       p.profiles?.full_name || ''
                }));
                document.getElementById('reportTitle').innerHTML = 'تقرير حركة الأصناف';
            }

            currentReportData = results;

            if (!results.length) {
                container.innerHTML = '<div class="text-center text-gray-400 py-10">لا توجد بيانات</div>';
                return;
            }

            const columns = Object.keys(results[0]);
            container.innerHTML = `
                <div class="overflow-x-auto">
                    <table class="min-w-full text-sm border">
                        <thead class="bg-gray-100">
                            <tr>${columns.map(c => `<th class="p-2 border text-right">${c}</th>`).join('')}</tr>
                        </thead>
                        <tbody>
                            ${results.map(row =>
                                `<tr class="border-b hover:bg-gray-50">${columns.map(c => `<td class="p-2 border">${row[c] || '-'}</td>`).join('')}</tr>`
                            ).join('')}
                        </tbody>
                    </table>
                </div>`;
        } catch (e) {
            console.error('Report generation error:', e);
            window.showToast('خطأ في إنشاء التقرير', 'error');
            container.innerHTML = '<div class="text-center text-red-500 py-10">حدث خطأ في تحميل البيانات</div>';
        }
    }

    function exportReportToExcel() {
        if (!currentReportData.length) { window.showToast('لا توجد بيانات للتصدير', 'error'); return; }
        const ws = XLSX.utils.json_to_sheet(currentReportData);
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, 'Report');
        XLSX.writeFile(wb, `report_${currentReportType}_${new Date().toISOString().slice(0, 19)}.xlsx`);
        window.showToast('تم التصدير بنجاح', 'success');
    }

    window.setReportTab        = setReportTab;
    window.generateReport      = generateReport;
    window.exportReportToExcel = exportReportToExcel;

    console.log('✅ Reports module loaded (performance optimized)');
})();