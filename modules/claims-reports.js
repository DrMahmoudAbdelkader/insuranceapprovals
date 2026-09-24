/**
 * Claims Reports Module - Performance Optimized Version
 * Fixed: Batch fetching instead of N+1 queries
 */

(function() {
    console.log('📊 Claims Reports Module loading...');
    
    window.claimsReportsReady = false;
    const SUPABASE_URL = 'https://qayhkvtgkflxvlhstiuz.supabase.co';
    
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
        const container = document.getElementById('claimsReportResults');
        
        container.innerHTML = '<div class="text-center text-gray-400 py-8"><i class="ri-loader-4-line animate-spin text-xl"></i><p class="mt-2">جاري تحميل البيانات...</p></div>';
        
        try {
            if (status === 'not_claimed') {
                await _reportNotClaimed(dateFrom, dateTo, patientName, container);
            } else {
                await _reportClaims(dateFrom, dateTo, status, patientName, container);
            }
        } catch(e) {
            console.error('Report error:', e);
            container.innerHTML = '<div class="text-center text-red-500 py-10">حدث خطأ في تحميل البيانات</div>';
            window.showToast('خطأ في إنشاء التقرير', 'error');
        }
    }
    
    // ── Not-claimed report (FIXED: batch fetch patients) ──────────────────
    async function _reportNotClaimed(dateFrom, dateTo, patientNameFilter, container) {
        let url = `${SUPABASE_URL}/rest/v1/purchases` +
            `?select=id,quantity,unit_price,service_date,approval_id,` +
            `approvals!inner(approval_number,issue_date,expiry_date,patient_id),` +
            `service_items(item_name)` +
            `&claim_status=eq.not_claimed&is_refunded=eq.false` +
            `&order=service_date.desc&limit=1000`;
        
        if (dateFrom) url += `&service_date=gte.${dateFrom}`;
        if (dateTo) url += `&service_date=lte.${dateTo}`;
        
        const headers = window.getHeaders ? window.getHeaders() : {};
        const response = await axios.get(url, { headers: headers });
        const purchases = response.data || [];
        
        if (purchases.length === 0) {
            container.innerHTML = '<div class="text-center text-gray-400 py-8">لا توجد بيانات</div>';
            return;
        }
        
        // FIX: batch-fetch all patients in ONE call instead of N individual calls
        const patientIds = [...new Set(purchases.map(p => p.approvals?.patient_id).filter(Boolean))];
        let patientMap = {};
        
        if (patientIds.length > 0) {
            const patientRes = await axios.get(
                `${SUPABASE_URL}/rest/v1/patients?select=id,name,national_id&id=in.(${patientIds.join(',')})`,
                { headers: headers }
            );
            patientRes.data.forEach(p => { patientMap[p.id] = p; });
        }
        
        let enriched = purchases.map(p => ({
            ...p,
            patient: patientMap[p.approvals?.patient_id] || null
        }));
        
        // Client-side name filter (low cardinality)
        if (patientNameFilter) {
            const lc = patientNameFilter.toLowerCase();
            enriched = enriched.filter(p => (p.patient?.name || '').toLowerCase().includes(lc));
        }
        
        displayNotClaimedReport(enriched, container);
    }
    
    function displayNotClaimedReport(purchases, container) {
        if (!purchases.length) {
            container.innerHTML = '<div class="text-center text-gray-400 py-8">لا توجد بيانات</div>';
            return;
        }
        
        const totalValue = purchases.reduce((sum, p) => sum + (p.quantity * p.unit_price), 0);
        
        container.innerHTML = `
            <div class="mb-4 p-3 bg-blue-50 rounded-lg">
                <strong>إجمالي المشتريات غير المطالب بها:</strong> ${purchases.length} عملية | 
                <strong>القيمة الإجمالية:</strong> ${totalValue.toLocaleString()} ج.م
            </div>
            <div class="overflow-x-auto">
            <table class="w-full text-sm border">
                <thead class="bg-gray-100">
                    <tr>
                        <th class="p-3 border text-right">المريض</th>
                        <th class="p-3 border text-right">الرقم القومي</th>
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
                            <td class="p-3">${p.patient?.name || 'غير معروف'}</td>
                            <td class="p-3 font-mono">${p.patient?.national_id || '-'}</td>
                            <td class="p-3 font-mono">${p.approvals?.approval_number || '-'}</td>
                            <td class="p-3">${p.service_items?.item_name || '-'}</td>
                            <td class="p-3 text-center">${p.quantity}</td>
                            <td class="p-3 text-center">${p.unit_price.toLocaleString()}</td>
                            <td class="p-3 text-center">${(p.quantity * p.unit_price).toLocaleString()} ج.م</td>
                            <td class="p-3">${p.service_date}</td>
                        </tr>
                    `).join('')}
                </tbody>
            </table>
            </div>
        `;
    }
    
    // ── Claims report (FIXED: batch fetch approvals & users) ──────────────
    async function _reportClaims(dateFrom, dateTo, status, patientNameFilter, container) {
        let url = `${SUPABASE_URL}/rest/v1/financial_claims?order=generated_at.desc&limit=500`;
        if (dateFrom) url += `&generated_at=gte.${dateFrom}`;
        if (dateTo) url += `&generated_at=lte.${dateTo}`;
        if (status !== 'all') url += `&status=eq.${status}`;
        
        const headers = window.getHeaders ? window.getHeaders() : {};
        const response = await axios.get(url, { headers: headers });
        const claims = response.data || [];
        
        if (claims.length === 0) {
            container.innerHTML = '<div class="text-center text-gray-400 py-8">لا توجد بيانات</div>';
            return;
        }
        
        const claimIds = claims.map(c => c.id);
        
        // FIX: batch-fetch claim_approvals in ONE call instead of N loops
        let caByClaimId = {};
        if (claimIds.length > 0) {
            const claimApprovalsRes = await axios.get(
                `${SUPABASE_URL}/rest/v1/claim_approvals` +
                `?select=claim_id,approvals(approval_number,patients(name,national_id))` +
                `&claim_id=in.(${claimIds.join(',')})`,
                { headers: headers }
            );
            
            (claimApprovalsRes.data || []).forEach(ca => {
                if (!caByClaimId[ca.claim_id]) caByClaimId[ca.claim_id] = [];
                caByClaimId[ca.claim_id].push(ca);
            });
        }
        
        // FIX: batch-fetch user names in ONE call instead of N loops
        const userIds = [...new Set(claims.map(c => c.generated_by).filter(Boolean))];
        let userNameMap = {};
        
        if (userIds.length > 0) {
            const userRes = await axios.get(
                `${SUPABASE_URL}/rest/v1/profiles?select=id,full_name&id=in.(${userIds.join(',')})`,
                { headers: headers }
            );
            userRes.data.forEach(u => { userNameMap[u.id] = u.full_name; });
        }
        
        const enriched = claims.map(claim => ({
            ...claim,
            claim_approvals: caByClaimId[claim.id] || [],
            generated_by_name: userNameMap[claim.generated_by] || 'غير معروف'
        }));
        
        displayClaimsReport(enriched, patientNameFilter, container);
    }
    
    function displayClaimsReport(claims, patientNameFilter, container) {
        // Client-side patient name filter
        let filtered = claims;
        if (patientNameFilter) {
            const lc = patientNameFilter.toLowerCase();
            filtered = claims.filter(claim =>
                (claim.claim_approvals || []).some(ca =>
                    (ca.approvals?.patients?.name || '').toLowerCase().includes(lc)
                )
            );
        }
        
        if (!filtered.length) {
            container.innerHTML = '<div class="text-center text-gray-400 py-8">لا توجد بيانات</div>';
            return;
        }
        
        const statusLabel = { claimed: 'قيد الانتظار', closed: 'مغلقة - معتمدة', rejected: 'مرفوضة' };
        const statusColor = { claimed: 'text-amber-700 bg-amber-50', closed: 'text-green-700 bg-green-50', rejected: 'text-red-700 bg-red-50' };
        
        const totalClaimsValue = filtered.reduce((sum, c) => sum + (c.total_value || 0), 0);
        
        container.innerHTML = `
            <div class="mb-4 p-3 bg-blue-50 rounded-lg">
                <strong>إجمالي المطالبات:</strong> ${filtered.length} | 
                <strong>القيمة الإجمالية:</strong> ${totalClaimsValue.toLocaleString()} ج.م
            </div>
            <div class="overflow-x-auto">
            <table class="w-full text-sm border">
                <thead class="bg-gray-100">
                    <tr>
                        <th class="p-3 border text-right">رقم المطالبة</th>
                        <th class="p-3 border text-right">تاريخ الإنشاء</th>
                        <th class="p-3 border text-right">عدد الموافقات</th>
                        <th class="p-3 border text-right">القيمة الإجمالية</th>
                        <th class="p-3 border text-right">الحالة</th>
                        <th class="p-3 border text-right">تم بواسطة</th>
                        <th class="p-3 border text-right">إجراءات</th>
                    </tr>
                </thead>
                <tbody>
                    ${filtered.map(claim => `
                        <tr class="border-b">
                            <td class="p-3 font-mono">${claim.claim_number || claim.id}</td>
                            <td class="p-3">${new Date(claim.generated_at).toLocaleDateString('ar-EG')}</td>
                            <td class="p-3 text-center">${(claim.claim_approvals || []).length}</td>
                            <td class="p-3 text-center">${(claim.total_value || 0).toLocaleString()} ج.م</td>
                            <td class="p-3 text-center">
                                <span class="px-2 py-0.5 rounded text-xs ${statusColor[claim.status] || ''}">
                                    ${statusLabel[claim.status] || claim.status}
                                </span>
                            </td>
                            <td class="p-3">${claim.generated_by_name}</td>
                            <td class="p-3">
                                ${claim.status === 'claimed' ? 
                                    `<button onclick="closeClaim('${claim.id}', '${claim.claim_number || claim.id}')" class="bg-emerald-600 text-white px-2 py-1 rounded text-xs">إغلاق</button>` : '-'}
                            </td>
                        </tr>
                    `).join('')}
                </tbody>
            </table>
            </div>
        `;
    }
    
    async function closeClaim(claimId, claimNumber) {
        if (!confirm(`تأكيد إغلاق المطالبة ${claimNumber} بعد اعتمادها من التأمين؟`)) return;
        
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
            
            console.log('✅ Claims Reports Module ready (performance optimized)');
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