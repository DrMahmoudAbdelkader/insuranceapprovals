/**
 * Archive Claims Module - View all closed claims history
 * FIXED: Removed profiles join - uses generated_by directly
 */

(function() {
    console.log('📦 Archive Claims Module loading...');
    
    window.archiveClaimsReady = false;
    
    let currentArchiveData = [];
    
    function createArchiveSection() {
        const mainContainer = document.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen');
        if (!mainContainer) return false;
        
        if (document.getElementById('archiveClaimsSection')) return true;
        
        const archiveSection = document.createElement('div');
        archiveSection.id = 'archiveClaimsSection';
        archiveSection.className = 'section hidden';
        archiveSection.innerHTML = `
            <div class="bg-white rounded-xl shadow p-6">
                <h2 class="text-2xl font-bold mb-6">📦 أرشيف المطالبات المغلقة - Closed Claims Archive</h2>
                
                <div class="grid md:grid-cols-4 gap-4 mb-6">
                    <div>
                        <label class="block text-sm font-medium mb-2">من تاريخ</label>
                        <input type="date" id="archiveClaimDateFrom" class="w-full p-2 border rounded">
                    </div>
                    <div>
                        <label class="block text-sm font-medium mb-2">إلى تاريخ</label>
                        <input type="date" id="archiveClaimDateTo" class="w-full p-2 border rounded">
                    </div>
                    <div>
                        <label class="block text-sm font-medium mb-2">رقم المطالبة</label>
                        <input type="text" id="archiveClaimNumber" placeholder="رقم المطالبة" class="w-full p-2 border rounded">
                    </div>
                    <div class="flex items-end">
                        <button onclick="loadArchiveClaims()" class="bg-indigo-600 text-white px-4 py-2 rounded w-full">🔍 بحث</button>
                    </div>
                </div>
                
                <div class="mb-4 flex gap-3">
                    <button onclick="exportArchiveClaimsToExcel()" class="bg-emerald-600 text-white px-4 py-2 rounded text-sm">
                        📊 تصدير Excel
                    </button>
                    <button onclick="printArchiveClaims()" class="bg-gray-600 text-white px-4 py-2 rounded text-sm">
                        🖨️ طباعة
                    </button>
                </div>
                
                <div id="archiveClaimsResults" class="overflow-x-auto max-h-[500px] overflow-y-auto">
                    <div class="text-center text-gray-400 py-8">اختر الفترة لعرض الأرشيف</div>
                </div>
            </div>
        `;
        
        mainContainer.appendChild(archiveSection);
        
        const sidebar = document.querySelector('.w-64 .space-y-2, .p-4.space-y-2');
        if (sidebar && !document.querySelector('button[data-module="archiveClaimsSection"]')) {
            const button = document.createElement('button');
            button.setAttribute('data-module', 'archiveClaimsSection');
            button.className = 'sidebar-btn w-full text-right p-3 rounded-lg hover:bg-gray-100 flex items-center justify-between';
            button.innerHTML = `<span>📦 أرشيف المطالبات المغلقة</span><i class="ri-archive-line"></i>`;
            button.onclick = () => {
                document.querySelectorAll('.section').forEach(s => s.classList.add('hidden'));
                document.getElementById('archiveClaimsSection').classList.remove('hidden');
                loadArchiveClaims();
            };
            sidebar.appendChild(button);
        }
        
        return true;
    }
    
    async function loadArchiveClaims() {
        const dateFrom = document.getElementById('archiveClaimDateFrom').value;
        const dateTo = document.getElementById('archiveClaimDateTo').value;
        const claimNumber = document.getElementById('archiveClaimNumber').value.trim();
        
        const SUPABASE_URL = 'https://qayhkvtgkflxvlhstiuz.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        
        try {
            // Query without profiles join
            let query = `${SUPABASE_URL}/rest/v1/financial_claims?select=*&status=eq.closed&order=closed_at.desc`;
            
            if (dateFrom) query += `&closed_at=gte.${dateFrom}`;
            if (dateTo) query += `&closed_at=lte.${dateTo}`;
            
            const response = await axios.get(query, { headers: headers });
            let data = response.data;
            
            if (claimNumber) {
                data = data.filter(c => c.claim_number.toLowerCase().includes(claimNumber.toLowerCase()));
            }
            
            // Get user names for generated_by field
            const userIds = [...new Set(data.map(c => c.generated_by).filter(id => id))];
            let userMap = {};
            
            if (userIds.length > 0) {
                try {
                    const usersResponse = await axios.get(
                        `${SUPABASE_URL}/rest/v1/profiles?select=id,full_name&id=in.(${userIds.join(',')})`,
                        { headers: headers }
                    );
                    usersResponse.data.forEach(u => {
                        userMap[u.id] = u.full_name;
                    });
                } catch(e) {
                    console.warn('Could not fetch user names:', e);
                }
            }
            
            // Get ALL claim approvals in ONE batch query (replaces N+1 loop)
            const claimsWithDetails = [];
            if (data.length > 0) {
                const claimIds = data.map(c => c.id).join(',');
                let allClaimApprovals = [];
                try {
                    const approvalsRes = await axios.get(
                        `${SUPABASE_URL}/rest/v1/claim_approvals?select=*,approvals(approval_number,patients(name,national_id))&claim_id=in.(${claimIds})`,
                        { headers: headers }
                    );
                    allClaimApprovals = approvalsRes.data || [];
                } catch(e) {
                    console.warn('Could not fetch claim approvals:', e);
                }

                // Group approvals by claim_id
                const approvalsByClaimId = {};
                allClaimApprovals.forEach(ca => {
                    if (!approvalsByClaimId[ca.claim_id]) approvalsByClaimId[ca.claim_id] = [];
                    approvalsByClaimId[ca.claim_id].push(ca);
                });

                data.forEach(claim => {
                    claimsWithDetails.push({
                        ...claim,
                        claim_approvals: approvalsByClaimId[claim.id] || [],
                        generated_by_name: userMap[claim.generated_by] || claim.generated_by || 'غير معروف'
                    });
                });
            }
            
            currentArchiveData = claimsWithDetails;
            displayArchiveClaims(claimsWithDetails);
            
        } catch(e) {
            console.error('Error loading archive:', e);
            if (window.showToast) window.showToast('خطأ في تحميل الأرشيف: ' + (e.response?.data?.message || e.message), 'error');
        }
    }
    
    function displayArchiveClaims(data) {
        const container = document.getElementById('archiveClaimsResults');
        
        if (data.length === 0) {
            container.innerHTML = '<div class="text-center text-gray-400 py-8">لا توجد مطالبات مغلقة في هذه الفترة</div>';
            return;
        }
        
        const totalValue = data.reduce((sum, c) => sum + (c.total_value || 0), 0);
        
        container.innerHTML = `
            <div class="mb-4 p-3 bg-blue-50 rounded-lg">
                <strong>📊 إجمالي المطالبات المغلقة:</strong> ${data.length} | 
                <strong>💰 إجمالي القيمة:</strong> ${totalValue.toLocaleString()} ج.م
            </div>
            <div class="overflow-x-auto">
                <table class="w-full text-sm border">
                    <thead class="bg-gray-100 sticky top-0">
                        <tr>
                            <th class="p-2 border">رقم المطالبة</th>
                            <th class="p-2 border">الفترة</th>
                            <th class="p-2 border">عدد الموافقات</th>
                            <th class="p-2 border">القيمة الإجمالية</th>
                            <th class="p-2 border">تاريخ الإنشاء</th>
                            <th class="p-2 border">تاريخ الإغلاق</th>
                            <th class="p-2 border">تم بواسطة</th>
                            <th class="p-2 border">تفاصيل</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${data.map(claim => `
                            <tr class="border-b">
                                <td class="p-2 border font-mono">${claim.claim_number}</td>
                                <td class="p-2 border">${claim.date_from} → ${claim.date_to}</td>
                                <td class="p-2 border">${claim.total_approvals || 0}</td>
                                <td class="p-2 border">${(claim.total_value || 0).toLocaleString()} ج.م</td>
                                <td class="p-2 border">${new Date(claim.generated_at).toLocaleDateString('ar-EG')}</td>
                                <td class="p-2 border">${claim.closed_at ? new Date(claim.closed_at).toLocaleDateString('ar-EG') : '-'}</td>
                                <td class="p-2 border">${claim.generated_by_name || '-'}</td>
                                <td class="p-2 border">
                                    <button onclick="showClaimDetails(${claim.id})" class="text-indigo-600 hover:text-indigo-800">
                                        📋 تفاصيل
                                    </button>
                                </td>
                            </tr>
                        `).join('')}
                    </tbody>
                    <tfoot class="bg-gray-100 font-bold">
                        <tr><td colspan="3" class="p-2 border text-left">الإجمالي</td><td class="p-2 border">${totalValue.toLocaleString()} ج.م</td><td colspan="4" class="p-2 border"></td></tr>
                    </tfoot>
                </table>
            </div>
        `;
    }
    
    async function showClaimDetails(claimId) {
        const claim = currentArchiveData.find(c => c.id === claimId);
        if (!claim) return;
        
        const modalContent = document.getElementById('modalContent');
        if (!modalContent) return;
        
        modalContent.innerHTML = `
            <div class="space-y-3">
                <div class="grid grid-cols-2 gap-3">
                    <div><strong>🔢 رقم المطالبة:</strong> ${claim.claim_number}</div>
                    <div><strong>📅 تاريخ الإنشاء:</strong> ${new Date(claim.generated_at).toLocaleString('ar-EG')}</div>
                    <div><strong>📅 تاريخ الإغلاق:</strong> ${claim.closed_at ? new Date(claim.closed_at).toLocaleString('ar-EG') : '-'}</div>
                    <div><strong>👤 تم بواسطة:</strong> ${claim.generated_by_name || '-'}</div>
                    <div><strong>📅 الفترة:</strong> ${claim.date_from} إلى ${claim.date_to}</div>
                    <div><strong>✅ الحالة:</strong> <span class="status-open">مغلقة - معتمدة</span></div>
                </div>
                <div><strong>📋 الموافقات المشمولة:</strong></div>
                <div class="overflow-x-auto">
                    <table class="w-full text-sm border">
                        <thead class="bg-gray-100">
                            <tr><th class="p-2">رقم الموافقة</th><th class="p-2">المريض</th><th class="p-2">القيمة</th></tr>
                        </thead>
                        <tbody>
                            ${claim.claim_approvals?.map(ca => `
                                <tr><td class="p-2">${ca.approvals?.approval_number}</td><td class="p-2">${ca.approvals?.patients?.name}</td><td class="p-2">${ca.total_value?.toLocaleString()} ج.م</td></tr>
                            `).join('') || '<tr><td colspan="3">لا توجد بيانات</td></tr>'}
                        </tbody>
                    </table>
                </div>
            </div>
        `;
        
        const modalTitle = document.getElementById('modalTitle');
        if (modalTitle) modalTitle.innerHTML = '📄 تفاصيل المطالبة';
        
        const detailModal = document.getElementById('detailModal');
        if (detailModal) {
            detailModal.classList.remove('hidden');
            detailModal.classList.add('flex');
        }
    }
    
    function exportArchiveClaimsToExcel() {
        if (!currentArchiveData.length) {
            if (window.showToast) window.showToast('لا توجد بيانات للتصدير', 'error');
            return;
        }
        
        const exportData = currentArchiveData.map(c => ({
            'رقم المطالبة': c.claim_number,
            'من تاريخ': c.date_from,
            'إلى تاريخ': c.date_to,
            'عدد الموافقات': c.total_approvals || 0,
            'القيمة الإجمالية': c.total_value || 0,
            'تاريخ الإنشاء': new Date(c.generated_at).toLocaleDateString('ar-EG'),
            'تاريخ الإغلاق': c.closed_at ? new Date(c.closed_at).toLocaleDateString('ar-EG') : '-',
            'تم بواسطة': c.generated_by_name || '-'
        }));
        
        const ws = XLSX.utils.json_to_sheet(exportData);
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, 'Closed Claims');
        XLSX.writeFile(wb, `closed_claims_${new Date().toISOString().slice(0,10)}.xlsx`);
        if (window.showToast) window.showToast('تم التصدير بنجاح', 'success');
    }
    
    function printArchiveClaims() {
        const content = document.getElementById('archiveClaimsResults').innerHTML;
        const printWindow = window.open('', '_blank');
        printWindow.document.write(`
            <html dir="rtl">
            <head><title>أرشيف المطالبات المغلقة</title>
            <style>
                body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; margin: 20px; }
                table { width: 100%; border-collapse: collapse; margin-top: 20px; }
                th, td { border: 1px solid #ddd; padding: 8px; text-align: right; }
                th { background-color: #f2f2f2; }
            </style>
            </head>
            <body>
            <h2>📦 أرشيف المطالبات المغلقة</h2>
            <p>📅 تاريخ التقرير: ${new Date().toLocaleDateString('ar-EG')}</p>
            ${content}
            </body>
            </html>
        `);
        printWindow.document.close();
        printWindow.print();
    }
    
    function init() {
        console.log('📦 Initializing Archive Claims Module...');
        try {
            createArchiveSection();
            
            const today = new Date();
            const thirtyDaysAgo = new Date();
            thirtyDaysAgo.setDate(today.getDate() - 30);
            
            const fromInput = document.getElementById('archiveClaimDateFrom');
            const toInput = document.getElementById('archiveClaimDateTo');
            if (fromInput) fromInput.value = thirtyDaysAgo.toISOString().split('T')[0];
            if (toInput) toInput.value = today.toISOString().split('T')[0];
            
            window.loadArchiveClaims = loadArchiveClaims;
            window.exportArchiveClaimsToExcel = exportArchiveClaimsToExcel;
            window.printArchiveClaims = printArchiveClaims;
            window.showClaimDetails = showClaimDetails;
            
            console.log('✅ Archive Claims Module ready');
            window.archiveClaimsReady = true;
        } catch(e) {
            console.error('❌ Archive Claims Module failed:', e);
            window.archiveClaimsReady = false;
        }
    }
    
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();