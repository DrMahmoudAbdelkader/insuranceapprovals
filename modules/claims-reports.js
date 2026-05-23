/**
 * Claims Reports Module - Simplified version without complex joins
 */

(function() {
    console.log('📊 Claims Reports Module loading...');
    
    window.claimsReportsReady = false;
    
    function createReportsSection() {
        const mainContainer = document.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen');
        if (!mainContainer) return false;
        
        if (document.getElementById('claimsreportsSection')) return true;
        
        const reportsSection = document.createElement('div');
        reportsSection.id = 'claimsreportsSection';
        reportsSection.className = 'section hidden';
        reportsSection.innerHTML = `
            <div class="bg-white rounded-xl shadow p-6">
                <h2 class="text-2xl font-bold mb-6">تقارير المطالبات المالية</h2>
                
                <div class="grid md:grid-cols-5 gap-4 mb-6">
                    <div>
                        <label class="block text-sm font-medium mb-2">من تاريخ</label>
                        <input type="date" id="reportClaimDateFrom" class="w-full p-2 border rounded">
                    </div>
                    <div>
                        <label class="block text-sm font-medium mb-2">إلى تاريخ</label>
                        <input type="date" id="reportClaimDateTo" class="w-full p-2 border rounded">
                    </div>
                    <div>
                        <label class="block text-sm font-medium mb-2">حالة المطالبة</label>
                        <select id="reportClaimStatus" class="w-full p-2 border rounded">
                            <option value="all">الجميع</option>
                            <option value="not_claimed">غير مطالب بها</option>
                            <option value="claimed">مطالب بها - قيد الانتظار</option>
                            <option value="closed">مغلقة - معتمدة</option>
                            <option value="rejected">مرفوضة</option>
                        </select>
                    </div>
                    <div>
                        <label class="block text-sm font-medium mb-2">المريض</label>
                        <input type="text" id="reportClaimPatient" placeholder="اسم المريض" class="w-full p-2 border rounded">
                    </div>
                    <div class="flex items-end">
                        <button onclick="generateClaimsReport()" class="bg-indigo-600 text-white px-4 py-2 rounded w-full">إنشاء التقرير</button>
                    </div>
                </div>
                
                <div id="claimsReportResults" class="overflow-x-auto">
                    <div class="text-center text-gray-400 py-8">اختر الفترة لعرض التقرير</div>
                </div>
            </div>
        `;
        
        mainContainer.appendChild(reportsSection);
        
        // Add to sidebar
        const sidebar = document.querySelector('.w-64 .space-y-2, .p-4.space-y-2');
        if (sidebar && !document.querySelector('button[data-module="claimsreportsSection"]')) {
            const button = document.createElement('button');
            button.setAttribute('data-module', 'claimsreportsSection');
            button.className = 'sidebar-btn w-full text-right p-3 rounded-lg hover:bg-gray-100 flex items-center justify-between';
            button.innerHTML = `<span>تقارير المطالبات</span><i class="ri-bar-chart-2-line"></i>`;
            button.onclick = () => {
                document.querySelectorAll('.section').forEach(s => s.classList.add('hidden'));
                document.getElementById('claimsreportsSection').classList.remove('hidden');
            };
            sidebar.appendChild(button);
        }
        
        return true;
    }
    
    // Generate claims report
    async function generateClaimsReport() {
        const dateFrom = document.getElementById('reportClaimDateFrom').value;
        const dateTo = document.getElementById('reportClaimDateTo').value;
        const status = document.getElementById('reportClaimStatus').value;
        const patientName = document.getElementById('reportClaimPatient').value.trim();
        
        const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        
        try {
            let results = [];
            
            if (status === 'not_claimed') {
                // Get purchases not claimed
                let query = `${SUPABASE_URL}/rest/v1/purchases?select=*,approvals!inner(approval_number,issue_date,expiry_date,patient_id),service_items(item_name)&claim_status=eq.not_claimed&is_refunded=eq.false&order=service_date.desc`;
                
                if (dateFrom) query += `&service_date=gte.${dateFrom}`;
                if (dateTo) query += `&service_date=lte.${dateTo}`;
                
                const response = await axios.get(query, { headers: headers });
                
                // Get patient names for each purchase
                const purchasesWithPatients = [];
                for (const p of response.data) {
                    let patientNameText = 'غير معروف';
                    try {
                        const patientRes = await axios.get(
                            `${SUPABASE_URL}/rest/v1/patients?select=name&id=eq.${p.approvals.patient_id}`,
                            { headers: headers }
                        );
                        if (patientRes.data && patientRes.data.length > 0) {
                            patientNameText = patientRes.data[0].name;
                        }
                    } catch(e) {
                        console.warn('Could not fetch patient:', e);
                    }
                    
                    purchasesWithPatients.push({
                        ...p,
                        patient_name: patientNameText
                    });
                }
                
                displayNotClaimedReport(purchasesWithPatients);
                
            } else {
                // Get claims
                let query = `${SUPABASE_URL}/rest/v1/financial_claims?order=generated_at.desc`;
                
                if (dateFrom) query += `&generated_at=gte.${dateFrom}`;
                if (dateTo) query += `&generated_at=lte.${dateTo}`;
                if (status !== 'all') query += `&status=eq.${status}`;
                
                const response = await axios.get(query, { headers: headers });
                let claims = response.data;
                
                // Get claim approvals for each claim
                const claimsWithDetails = [];
                for (const claim of claims) {
                    // Get claim approvals
                    const approvalsRes = await axios.get(
                        `${SUPABASE_URL}/rest/v1/claim_approvals?select=*,approvals(*)&claim_id=eq.${claim.id}`,
                        { headers: headers }
                    );
                    
                    // Get user who generated the claim
                    let generatedByName = 'غير معروف';
                    if (claim.generated_by) {
                        try {
                            const userRes = await axios.get(
                                `${SUPABASE_URL}/rest/v1/profiles?select=full_name&id=eq.${claim.generated_by}`,
                                { headers: headers }
                            );
                            if (userRes.data && userRes.data.length > 0) {
                                generatedByName = userRes.data[0].full_name;
                            }
                        } catch(e) {
                            console.warn('Could not fetch user:', e);
                        }
                    }
                    
                    claimsWithDetails.push({
                        ...claim,
                        claim_approvals: approvalsRes.data,
                        generated_by_name: generatedByName
                    });
                }
                
                displayClaimsReport(claimsWithDetails);
            }
            
        } catch(e) {
            console.error('Report error:', e);
            window.showToast('خطأ في إنشاء التقرير: ' + (e.response?.data?.message || e.message), 'error');
            document.getElementById('claimsReportResults').innerHTML = '<div class="text-center text-red-500 py-8">حدث خطأ في تحميل البيانات</div>';
        }
    }
    
    function displayNotClaimedReport(purchases) {
        const container = document.getElementById('claimsReportResults');
        
        if (purchases.length === 0) {
            container.innerHTML = '<div class="text-center text-gray-400 py-8">لا توجد مشتريات غير مطالب بها</div>';
            return;
        }
        
        const totalValue = purchases.reduce((sum, p) => sum + (p.quantity * p.unit_price), 0);
        
        container.innerHTML = `
            <div class="mb-4 p-3 bg-blue-50 rounded-lg">
                <strong>إجمالي المشتريات غير المطالب بها:</strong> ${purchases.length} عملية | 
                <strong>القيمة الإجمالية:</strong> ${totalValue.toLocaleString()} ج.م
            </div>
            <table class="w-full text-sm border">
                <thead class="bg-gray-100">
                    <tr>
                        <th class="p-3 border text-right">المريض</th>
                        <th class="p-3 border text-right">رقم الموافقة</th>
                        <th class="p-3 border text-right">الصنف</th>
                        <th class="p-3 border text-right">الكمية</th>
                        <th class="p-3 border text-right">سعر الوحدة</th>
                        <th class="p-3 border text-right">الإجمالي</th>
                        <th class="p-3 border text-right">تاريخ الخدمة</th>
                    </tr>
                </thead>
                <tbody>
                    ${purchases.map(p => `
                        <tr class="border-b">
                            <td class="p-3">${p.patient_name || '-'}</td>
                            <td class="p-3 font-mono">${p.approvals?.approval_number || '-'}</td>
                            <td class="p-3">${p.service_items?.item_name || '-'}</td>
                            <td class="p-3">${p.quantity}</td>
                            <td class="p-3">${p.unit_price.toLocaleString()}</td>
                            <td class="p-3">${(p.quantity * p.unit_price).toLocaleString()} ج.م</td>
                            <td class="p-3">${p.service_date}</td>
                        </tr>
                    `).join('')}
                </tbody>
            </table>
        `;
    }
    
    function displayClaimsReport(claims) {
        const container = document.getElementById('claimsReportResults');
        
        if (claims.length === 0) {
            container.innerHTML = '<div class="text-center text-gray-400 py-8">لا توجد مطالبات في هذه الفترة</div>';
            return;
        }
        
        const totalClaimsValue = claims.reduce((sum, c) => sum + (c.total_value || 0), 0);
        
        container.innerHTML = `
            <div class="mb-4 p-3 bg-blue-50 rounded-lg">
                <strong>إجمالي المطالبات:</strong> ${claims.length} | 
                <strong>القيمة الإجمالية:</strong> ${totalClaimsValue.toLocaleString()} ج.م
            </div>
            <table class="w-full text-sm border">
                <thead class="bg-gray-100">
                    <tr>
                        <th class="p-3 border text-right">رقم المطالبة</th>
                        <th class="p-3 border text-right">تاريخ الإنشاء</th>
                        <th class="p-3 border text-right">الفترة</th>
                        <th class="p-3 border text-right">عدد الموافقات</th>
                        <th class="p-3 border text-right">القيمة الإجمالية</th>
                        <th class="p-3 border text-right">الحالة</th>
                        <th class="p-3 border text-right">تم بواسطة</th>
                        <th class="p-3 border text-right">إجراءات</th>
                    </tr>
                </thead>
                <tbody>
                    ${claims.map(claim => `
                        <tr class="border-b">
                            <td class="p-3 font-mono">${claim.claim_number}</td>
                            <td class="p-3">${new Date(claim.generated_at).toLocaleDateString('ar-EG')}</td>
                            <td class="p-3">${claim.date_from} إلى ${claim.date_to}</td>
                            <td class="p-3">${claim.total_approvals || 0}</td>
                            <td class="p-3">${(claim.total_value || 0).toLocaleString()} ج.م</td>
                            <td class="p-3">
                                ${claim.status === 'claimed' ? '<span class="status-pending">قيد الانتظار</span>' : 
                                  claim.status === 'closed' ? '<span class="status-open">مغلقة - معتمدة</span>' :
                                  '<span class="status-closed">مرفوضة</span>'}
                            </td>
                            <td class="p-3">${claim.generated_by_name || '-'}</td>
                            <td class="p-3">
                                ${claim.status === 'claimed' ? 
                                    `<button onclick="closeClaim(${claim.id}, '${claim.claim_number}')" class="bg-emerald-600 text-white px-2 py-1 rounded text-xs">إغلاق</button>` : '-'}
                            </td>
                        </tr>
                    `).join('')}
                </tbody>
            </table>
        `;
    }
    
    async function closeClaim(claimId, claimNumber) {
        if (!confirm(`تأكيد إغلاق المطالبة ${claimNumber} بعد اعتمادها من التأمين؟`)) return;
        
        const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        const currentUser = window.currentUser;
        
        try {
            await axios.patch(
                `${SUPABASE_URL}/rest/v1/financial_claims?id=eq.${claimId}`,
                { status: 'closed', closed_at: new Date().toISOString(), closed_by: currentUser?.user?.id },
                { headers: headers }
            );
            
            // Update all purchases under this claim
            await axios.patch(
                `${SUPABASE_URL}/rest/v1/purchases?claim_id=eq.${claimId}`,
                { claim_status: 'closed' },
                { headers: headers }
            );
            
            window.showToast(`تم إغلاق المطالبة ${claimNumber} بنجاح`, 'success');
            generateClaimsReport(); // Refresh report
            
        } catch(e) {
            console.error('Close claim error:', e);
            window.showToast('خطأ في إغلاق المطالبة', 'error');
        }
    }
    
    function init() {
        console.log('📊 Initializing Claims Reports Module...');
        
        try {
            createReportsSection();
            
            // Set default dates to current month
            const now = new Date();
            const firstDay = new Date(now.getFullYear(), now.getMonth(), 1).toISOString().split('T')[0];
            const lastDay = new Date(now.getFullYear(), now.getMonth() + 1, 0).toISOString().split('T')[0];
            
            const startDateInput = document.getElementById('reportClaimDateFrom');
            const endDateInput = document.getElementById('reportClaimDateTo');
            if (startDateInput) startDateInput.value = firstDay;
            if (endDateInput) endDateInput.value = lastDay;
            
            window.generateClaimsReport = generateClaimsReport;
            window.closeClaim = closeClaim;
            
            console.log('✅ Claims Reports Module ready');
            window.claimsReportsReady = true;
            
        } catch(e) {
            console.error('❌ Claims Reports Module failed:', e);
            window.claimsReportsReady = false;
        }
    }
    
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();