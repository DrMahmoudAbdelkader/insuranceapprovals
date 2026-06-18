/**
 * Reports Module — Approvals, Purchases & Items Reports
 * Extracted from index.html inline script.
 */

(function () {
    'use strict';

    const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';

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

        let results = [];
        try {
            if (currentReportType === 'approvals') {
                const res = await axios.get(
                    `${SUPABASE_URL}/rest/v1/approvals?select=*,patients(name,national_id),profiles(full_name)`,
                    { headers: window.getHeaders() }
                );
                let data = res.data;
                if (status !== 'all') data = data.filter(a => a.status === status);
                if (startDate) data = data.filter(a => a.issue_date >= startDate);
                if (endDate)   data = data.filter(a => a.issue_date <= endDate);
                results = data.map(a => ({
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
                const res = await axios.get(
                    `${SUPABASE_URL}/rest/v1/purchases?select=*,approvals(approval_number,patients(name,national_id)),service_items(item_name),profiles(full_name)`,
                    { headers: window.getHeaders() }
                );
                let data = res.data;
                if (startDate) data = data.filter(p => p.service_date >= startDate);
                if (endDate)   data = data.filter(p => p.service_date <= endDate);
                results = data.map(p => ({
                    'تاريخ الصرف':    p.service_date,
                    'المريض':         p.approvals?.patients?.name,
                    'الرقم القومي':   p.approvals?.patients?.national_id,
                    'رقم الموافقة':   p.approvals?.approval_number,
                    'الصنف':          p.service_items?.item_name,
                    'الكمية':         p.quantity,
                    'سعر الوحدة':     p.unit_price,
                    'الإجمالي':       (p.quantity * p.unit_price).toFixed(2),
                    'تم الصرف بواسطة': p.profiles?.full_name || ''
                }));
                document.getElementById('reportTitle').innerHTML = 'تقرير المشتريات والصرف';

            } else if (currentReportType === 'items') {
                const res = await axios.get(
                    `${SUPABASE_URL}/rest/v1/purchases?select=*,approvals(patients(name,national_id)),service_items(item_name),profiles(full_name)`,
                    { headers: window.getHeaders() }
                );
                let data = res.data;
                if (itemId)    data = data.filter(p => p.service_item_id == itemId);
                if (startDate) data = data.filter(p => p.service_date >= startDate);
                if (endDate)   data = data.filter(p => p.service_date <= endDate);
                results = data.map(p => ({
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
            const container = document.getElementById('reportResults');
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
            document.getElementById('reportResults').innerHTML = '<div class="text-center text-red-500 py-10">حدث خطأ في تحميل البيانات</div>';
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

    console.log('✅ Reports module loaded');
})();
