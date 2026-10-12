/**
 * Financial Claims Module - Complete claim generation system
 * FIX: Eliminated N+1 query loops with batch fetching
 * Modified: Summary final invoice, full-width logo banner, smaller fonts
 */

(function() {
    console.log('💰 Financial Claims Module loading...');
    
    window.financialClaimsReady = false;
    
    const SUPABASE_URL = 'https://rwvxhoubyztyeeyhamrn.supabase.co';
    
    // Store current claim data
    let currentApprovals = [];
    let selectedApprovalIds = new Set();
    let currentClaimId = null;
    
    // Service types that get 10% discount
    const DISCOUNT_SERVICE_TYPES = ['labs', 'scans', 'radiology', 'ultrasound', 'xray', 'ct', 'mri', 'lab', 'scan', 'تحاليل', 'أشعة'];
    
    function isDiscountedService(serviceTypeName) {
        const typeNameLower = (serviceTypeName || '').toLowerCase();
        return DISCOUNT_SERVICE_TYPES.some(discountType => typeNameLower.includes(discountType));
    }
    
    // Create the Financial Claims section
    function createClaimsSection() {
        const mainContainer = document.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen');
        if (!mainContainer) {
            console.error('Main container not found');
            return false;
        }
        
        if (document.getElementById('claimsSection')) {
            console.log('Claims section already exists');
            return true;
        }
        
        console.log('Creating Financial Claims section...');
        
        const claimsSection = document.createElement('div');
        claimsSection.id = 'claimsSection';
        claimsSection.className = 'section hidden';
        claimsSection.innerHTML = `
            <div class="bg-white rounded-xl shadow p-6 mb-6">
                <h2 class="text-2xl font-bold mb-6">المطالبات المالية - Financial Claims</h2>
                
                <div class="grid md:grid-cols-4 gap-4 mb-6">
                    <div>
                        <label class="block text-sm font-medium mb-2">من تاريخ (تاريخ الخدمة)</label>
                        <input type="date" id="claimDateFrom" class="w-full p-3 border rounded-xl">
                    </div>
                    <div>
                        <label class="block text-sm font-medium mb-2">إلى تاريخ</label>
                        <input type="date" id="claimDateTo" class="w-full p-3 border rounded-xl">
                    </div>
                    <div>
                        <label class="block text-sm font-medium mb-2">نوع المطالبة</label>
                        <select id="claimType" class="w-full p-3 border rounded-xl">
                            <option value="both">كلا الفاتورتين (Detailed + Final)</option>
                            <option value="detailed">تفصيلية فقط (Detailed Invoice)</option>
                            <option value="final">نهائية فقط (Final Invoice)</option>
                        </select>
                    </div>
                    <div class="flex items-end">
                        <button onclick="searchApprovalsForClaim()" class="bg-indigo-600 text-white px-6 py-3 rounded-xl w-full hover:bg-indigo-700">
                            <i class="ri-search-line"></i> بحث
                        </button>
                    </div>
                </div>
                
                <div id="claimActionsPanel" class="hidden mb-6 flex gap-3">
                    <button onclick="selectAllApprovals()" class="bg-gray-500 text-white px-4 py-2 rounded-lg hover:bg-gray-600">
                        <i class="ri-checkbox-line"></i> تحديد الكل
                    </button>
                    <button onclick="deselectAllApprovals()" class="bg-gray-500 text-white px-4 py-2 rounded-lg hover:bg-gray-600">
                        <i class="ri-checkbox-blank-line"></i> إلغاء التحديد
                    </button>
                    <button onclick="generateClaim()" class="bg-emerald-600 text-white px-6 py-2 rounded-lg hover:bg-emerald-700">
                        <i class="ri-printer-line"></i> إنشاء المطالبة وطباعتها
                    </button>
                </div>
                
                <div id="approvalsForClaimResults" class="overflow-x-auto">
                    <div class="text-center text-gray-400 py-8">اختر الفترة الزمنية ثم اضغط بحث</div>
                </div>
            </div>
        `;
        
        mainContainer.appendChild(claimsSection);
        return true;
    }
    
    async function searchApprovalsForClaim() {
        const dateFrom = document.getElementById('claimDateFrom').value;
        const dateTo = document.getElementById('claimDateTo').value;
        const resultsEl = document.getElementById('approvalsForClaimResults');
        
        if (!dateFrom || !dateTo) {
            window.showToast('الرجاء اختيار الفترة الزمنية', 'error');
            return;
        }
        
        resultsEl.innerHTML = '<div class="text-center text-gray-400 py-8"><i class="ri-loader-4-line animate-spin text-xl"></i><p class="mt-2">جاري البحث...</p></div>';
        
        try {
            const headers = window.getHeaders ? window.getHeaders() : {};
            
            // Step 1: Find all non-refunded purchases in the service_date range
            const purchasesResponse = await axios.get(
                `${SUPABASE_URL}/rest/v1/purchases` +
                `?select=id,quantity,unit_price,service_date,approval_id,is_refunded,` +
                `service_items(item_name,type_id,service_types(type_name))` +
                `&service_date=gte.${dateFrom}&service_date=lte.${dateTo}` +
                `&is_refunded=neq.true&order=approval_id.asc`,
                { headers: headers }
            );
            
            const allPurchases = purchasesResponse.data || [];
            
            if (allPurchases.length === 0) {
                window.showToast('لا توجد عمليات صرف في هذه الفترة', 'info');
                currentApprovals = [];
                displayApprovalsForClaim();
                return;
            }
            
            // Step 2: Group purchases by approval_id
            const purchasesByApproval = {};
            for (const p of allPurchases) {
                const aid = p.approval_id;
                if (!purchasesByApproval[aid]) purchasesByApproval[aid] = [];
                purchasesByApproval[aid].push(p);
            }
            
            const uniqueApprovalIds = Object.keys(purchasesByApproval);
            
            // FIX: Step 3: Fetch ALL approvals in ONE batch IN() call (was: loop)
            let approvalMap = {};
            if (uniqueApprovalIds.length > 0) {
                const approvalsRes = await axios.get(
                    `${SUPABASE_URL}/rest/v1/approvals` +
                    `?select=id,approval_number,issue_date,expiry_date,patient_id` +
                    `&id=in.(${uniqueApprovalIds.join(',')})`,
                    { headers: headers }
                );
                (approvalsRes.data || []).forEach(a => { approvalMap[a.id] = a; });
            }
            
            // FIX: Step 4: Fetch ALL patients in ONE batch IN() call (was: loop)
            const patientIds = [...new Set(Object.values(approvalMap).map(a => a.patient_id).filter(Boolean))];
            let patientMap = {};
            
            if (patientIds.length > 0) {
                // Use window.batchFetch if available, otherwise fallback to direct query
                if (window.batchFetch) {
                    const patients = await window.batchFetch(patientIds, 'patients', 'id', 'id,name,national_id');
                    patients.forEach(p => { patientMap[p.id] = p; });
                } else {
                    const patientsRes = await axios.get(
                        `${SUPABASE_URL}/rest/v1/patients` +
                        `?select=id,name,national_id&id=in.(${patientIds.join(',')})`,
                        { headers: headers }
                    );
                    (patientsRes.data || []).forEach(p => { patientMap[p.id] = p; });
                }
            }
            
            const today = new Date().toISOString().split('T')[0];
            const results = [];
            
            // Step 5: Build results with batched data (no more individual queries!)
            for (const approvalId of uniqueApprovalIds) {
                const approval = approvalMap[approvalId];
                const patient = approval ? patientMap[approval.patient_id] : null;
                const purchases = purchasesByApproval[approvalId];
                
                let totalValue = 0;
                const purchasesByType = {};
                
                for (const p of purchases) {
                    const typeName = p.service_items?.service_types?.type_name || 'أخرى';
                    const typeId = p.service_items?.type_id || 'unknown';
                    const itemTotal = p.quantity * p.unit_price;
                    totalValue += itemTotal;
                    
                    if (!purchasesByType[typeId]) {
                        purchasesByType[typeId] = { 
                            type_name: typeName, 
                            items: [], 
                            subtotal: 0,
                            isDiscounted: isDiscountedService(typeName)
                        };
                    }
                    purchasesByType[typeId].items.push({
                        item_name: p.service_items?.item_name || 'غير معروف',
                        quantity: p.quantity,
                        unit_price: p.unit_price,
                        total: itemTotal,
                        service_date: p.service_date || '-'
                    });
                    purchasesByType[typeId].subtotal += itemTotal;
                }
                
                const isExpired = approval?.expiry_date && approval.expiry_date < today;
                
                results.push({
                    id: parseInt(approvalId),
                    approval_number: approval?.approval_number || `#${approvalId}`,
                    issue_date: approval?.issue_date || '-',
                    expiry_date: approval?.expiry_date || '-',
                    status: isExpired ? 'منتهي' : 'نشط',
                    status_class: isExpired ? 'text-red-600' : 'text-green-600',
                    patient_name: patient?.name || 'غير معروف',
                    patient_national_id: patient?.national_id || '-',
                    total_value: totalValue,
                    purchases_by_type: purchasesByType,
                    purchases_count: purchases.length,
                    isExpired: isExpired
                });
            }
            
            currentApprovals = results;
            selectedApprovalIds = new Set();
            displayApprovalsForClaim();
            
            if (results.length > 0) {
                document.getElementById('claimActionsPanel').classList.remove('hidden');
                window.showToast(`تم العثور على ${currentApprovals.length} موافقة مع مشتريات`, 'success');
            } else {
                document.getElementById('claimActionsPanel').classList.add('hidden');
                window.showToast('لا توجد موافقات مع مشتريات في هذه الفترة', 'info');
            }
            
        } catch(e) {
            console.error('Search error:', e);
            window.showToast('خطأ في البحث: ' + (e.response?.data?.message || e.message), 'error');
            resultsEl.innerHTML = '<div class="text-center text-red-500 py-8">حدث خطأ في تحميل البيانات</div>';
        }
    }
    
    function displayApprovalsForClaim() {
        const container = document.getElementById('approvalsForClaimResults');
        const actionsPanel = document.getElementById('claimActionsPanel');
        
        if (currentApprovals.length === 0) {
            container.innerHTML = '<div class="text-center text-gray-400 py-8">لا توجد موافقات مع مشتريات في هذه الفترة</div>';
            actionsPanel.classList.add('hidden');
            return;
        }
        
        actionsPanel.classList.remove('hidden');
        
        const totalApprovals = currentApprovals.length;
        const totalValue = currentApprovals.reduce((sum, a) => sum + a.total_value, 0);
        
        container.innerHTML = `
            <div class="mb-4 p-3 bg-blue-50 rounded-lg flex justify-between items-center">
                <div><strong>إجمالي الموافقات:</strong> ${totalApprovals}</div>
                <div><strong>إجمالي القيمة:</strong> ${totalValue.toLocaleString()} ج.م</div>
                <div><strong>المحدد:</strong> <span id="selectedCount">0</span> / ${totalApprovals}</div>
            </div>
            <table class="w-full text-sm border">
                <thead class="bg-gray-100">
                    <tr>
                        <th class="p-3 border w-10"><input type="checkbox" id="selectAllCheckbox" onchange="toggleSelectAll()"></th>
                        <th class="p-3 border text-right">المريض</th>
                        <th class="p-3 border text-right">رقم الموافقة</th>
                        <th class="p-3 border text-right">تاريخ الإصدار</th>
                        <th class="p-3 border text-right">تاريخ الانتهاء</th>
                        <th class="p-3 border text-right">الحالة</th>
                        <th class="p-3 border text-right">عدد المشتريات</th>
                        <th class="p-3 border text-right">القيمة الإجمالية</th>
                    </tr>
                </thead>
                <tbody>
                    ${currentApprovals.map(approval => `
                        <tr class="border-b ${approval.isExpired ? 'bg-red-50' : ''}">
                            <td class="p-3 border text-center">
                                <input type="checkbox" class="approval-checkbox" data-id="${approval.id}" onchange="updateSelectedCount()">
                            </td>
                            <td class="p-3 border">${approval.patient_name}</td>
                            <td class="p-3 border font-mono">${approval.approval_number}</td>
                            <td class="p-3 border">${approval.issue_date}</td>
                            <td class="p-3 border ${approval.isExpired ? 'text-red-600 font-bold' : ''}">${approval.expiry_date}</td>
                            <td class="p-3 border"><span class="${approval.status_class}">${approval.status}</span></td>
                            <td class="p-3 border text-center">${approval.purchases_count}</td>
                            <td class="p-3 border text-center">${approval.total_value.toLocaleString()} ج.م</td>
                        </tr>
                    `).join('')}
                </tbody>
            </table>
        `;
        
        selectedApprovalIds.clear();
        updateSelectedCount();
    }
    
    function toggleSelectAll() {
        const checkboxes = document.querySelectorAll('.approval-checkbox');
        const selectAll = document.getElementById('selectAllCheckbox');
        const isChecked = selectAll.checked;
        checkboxes.forEach(cb => {
            cb.checked = isChecked;
            const id = parseInt(cb.dataset.id);
            if (isChecked) selectedApprovalIds.add(id);
            else selectedApprovalIds.delete(id);
        });
        updateSelectedCount();
    }
    
    function selectAllApprovals() {
        document.querySelectorAll('.approval-checkbox').forEach(cb => {
            cb.checked = true;
            selectedApprovalIds.add(parseInt(cb.dataset.id));
        });
        const selectAll = document.getElementById('selectAllCheckbox');
        if (selectAll) selectAll.checked = true;
        updateSelectedCount();
    }
    
    function deselectAllApprovals() {
        document.querySelectorAll('.approval-checkbox').forEach(cb => {
            cb.checked = false;
            selectedApprovalIds.delete(parseInt(cb.dataset.id));
        });
        const selectAll = document.getElementById('selectAllCheckbox');
        if (selectAll) selectAll.checked = false;
        updateSelectedCount();
    }
    
    function updateSelectedCount() {
        const checkboxes = document.querySelectorAll('.approval-checkbox');
        selectedApprovalIds.clear();
        checkboxes.forEach(cb => {
            if (cb.checked) selectedApprovalIds.add(parseInt(cb.dataset.id));
        });
        const countSpan = document.getElementById('selectedCount');
        if (countSpan) countSpan.innerText = selectedApprovalIds.size;
    }
    
    async function generateClaimNumber() {
        const headers = window.getHeaders ? window.getHeaders() : {};
        const now = new Date();
        const year = now.getFullYear();
        const month = String(now.getMonth() + 1).padStart(2, '0');
        
        try {
            const seqResponse = await axios.get(
                `${SUPABASE_URL}/rest/v1/claim_sequences?select=id,last_sequence&year=eq.${year}&month=eq.${month}`,
                { headers: headers }
            );
            
            let sequence = 1;
            if (seqResponse.data && seqResponse.data.length > 0) {
                sequence = seqResponse.data[0].last_sequence + 1;
                await axios.patch(
                    `${SUPABASE_URL}/rest/v1/claim_sequences?id=eq.${seqResponse.data[0].id}`,
                    { last_sequence: sequence },
                    { headers: headers }
                );
            } else {
                await axios.post(
                    `${SUPABASE_URL}/rest/v1/claim_sequences`,
                    { year, month, last_sequence: sequence },
                    { headers: headers }
                );
            }
            
            const seqNum = String(sequence).padStart(3, '0');
            return `CL-${year}-${month}-${seqNum}`;
        } catch(e) {
            console.warn('Could not generate sequence number, using fallback:', e);
            return `CL-${year}-${month}-${Date.now()}`;
        }
    }
    
    async function generateClaim() {
        if (selectedApprovalIds.size === 0) {
            window.showToast('الرجاء اختيار موافقة واحدة على الأقل', 'error');
            return;
        }
        
        const selectedApprovals = currentApprovals.filter(a => selectedApprovalIds.has(a.id));
        const dateFrom = document.getElementById('claimDateFrom').value;
        const dateTo = document.getElementById('claimDateTo').value;
        const claimType = document.getElementById('claimType').value;
        
        window.showToast('جاري إنشاء المطالبة...', 'info');
        
        try {
            const headers = window.getHeaders ? window.getHeaders() : {};
            const currentUser = window.currentUser;
            
            const claimNumber = await generateClaimNumber();
            const totalValue = selectedApprovals.reduce((sum, a) => sum + a.total_value, 0);
            
            const claimData = {
                claim_number: claimNumber,
                claim_year: new Date().getFullYear(),
                claim_month: new Date().getMonth() + 1,
                claim_sequence: parseInt(claimNumber.split('-')[2]),
                generated_by: currentUser?.user?.id || null,
                date_from: dateFrom,
                date_to: dateTo,
                total_value: totalValue,
                total_approvals: selectedApprovals.length,
                status: 'claimed'
            };
            
            const claimResponse = await axios.post(
                `${SUPABASE_URL}/rest/v1/financial_claims`,
                claimData,
                { headers: { ...headers, 'Prefer': 'return=representation' } }
            );
            
            let claimId = null;
            if (claimResponse.data) {
                if (Array.isArray(claimResponse.data) && claimResponse.data.length > 0) {
                    claimId = claimResponse.data[0].id;
                } else if (claimResponse.data.id) {
                    claimId = claimResponse.data.id;
                }
            }
            
            if (!claimId) {
                const fetchResponse = await axios.get(
                    `${SUPABASE_URL}/rest/v1/financial_claims?select=id&claim_number=eq.${claimNumber}`,
                    { headers: headers }
                );
                if (fetchResponse.data && fetchResponse.data.length > 0) {
                    claimId = fetchResponse.data[0].id;
                }
            }
            
            if (!claimId) throw new Error('Could not get claim ID');
            
            currentClaimId = claimId;
            
            // Save claim_approvals links in batch
            const claimApprovals = selectedApprovals.map(a => ({
                claim_id: currentClaimId,
                approval_id: a.id,
                approval_status_at_claim: a.isExpired ? 'expired' : 'active',
                total_value: a.total_value
            }));
            
            await axios.post(
                `${SUPABASE_URL}/rest/v1/claim_approvals`,
                claimApprovals,
                { headers: { ...headers, 'Prefer': 'return=minimal' } }
            );
            
            // Update purchases in batch
            const allPurchaseIds = [];
            for (const approval of selectedApprovals) {
                // We need to get purchase IDs for this approval
                const purchasesRes = await axios.get(
                    `${SUPABASE_URL}/rest/v1/purchases?select=id&approval_id=eq.${approval.id}&is_refunded=eq.false`,
                    { headers: headers }
                );
                const purchaseIds = (purchasesRes.data || []).map(p => p.id);
                allPurchaseIds.push(...purchaseIds);
            }
            
            if (allPurchaseIds.length > 0) {
                await axios.patch(
                    `${SUPABASE_URL}/rest/v1/purchases?id=in.(${allPurchaseIds.join(',')})`,
                    { claim_id: currentClaimId, claim_status: 'claimed' },
                    { headers: { ...headers, 'Prefer': 'return=minimal' } }
                );
            }
            
            await printClaim(selectedApprovals, claimNumber, dateFrom, dateTo, totalValue, claimType);
            window.showToast(`تم إنشاء المطالبة ${claimNumber} بنجاح`, 'success');
            await searchApprovalsForClaim();
            
        } catch(e) {
            console.error('Claim generation error:', e);
            window.showToast('خطأ في إنشاء المطالبة: ' + (e.response?.data?.message || e.message), 'error');
        }
    }
    
    function generateDetailedInvoice(approval, logoUrl, supervisorName, now, claimNumber) {
        let html = `<div class="page-break" style="border: 1px solid #ddd; margin-bottom: 15px; padding: 10px; border-radius: 5px;">
            <div style="background: #2c3e50; color: white; text-align: center; padding: 5px; margin: -10px -10px 10px -10px; border-radius: 5px 5px 0 0;">
                <div style="font-size: 11px;">Goustave Roussy International Egypt</div>
                <div style="font-size: 14px; font-weight: bold;">فاتورة تفصيلية - Detailed Invoice</div>
            </div>
            
            <!-- Full Width Logo Banner -->
            <div style="width: 100%; background: #f8f9fa; text-align: center; padding: 5px 0; margin-bottom: 10px;">
                <img src="${logoUrl}" style="height: 50px; width: auto; object-fit: contain;">
            </div>
            
            <div style="background: #f5f5f5; padding: 6px; margin: 8px 0; border-radius: 4px; font-size: 10px;">
                <div style="display: flex; justify-content: space-between; flex-wrap: wrap;">
                    <span><strong>المريض:</strong> ${approval.patient_name}</span>
                    <span><strong>الرقم القومي:</strong> ${approval.patient_national_id}</span>
                    <span><strong>رقم الموافقة:</strong> ${approval.approval_number}</span>
                    <span><strong>تاريخ الإصدار:</strong> ${approval.issue_date}</span>
                </div>
                <div style="display: flex; justify-content: space-between; margin-top: 4px;">
                    <span><strong>رقم المطالبة:</strong> ${claimNumber}</span>
                    <span><strong>التاريخ:</strong> ${now}</span>
                    <span><strong>المشرف:</strong> ${supervisorName}</span>
                </div>
            </div>`;
        
        const serviceTypes = Object.keys(approval.purchases_by_type);
        let isFirst = true;
        
        for (const typeId of serviceTypes) {
            const typeData = approval.purchases_by_type[typeId];
            if (!isFirst) html += `<hr style="margin: 12px 0; border-top: 1px solid #ccc;">`;
            isFirst = false;
            
            html += `<div style="font-size: 11px; font-weight: bold; background: #e8f4f8; padding: 4px; margin: 6px 0; border-radius: 3px;">نوع الخدمة: ${typeData.type_name}</div>
            <table style="width: 100%; border-collapse: collapse; font-size: 8px;">
                <thead><tr style="background: #f2f2f2;">
                    <th style="border: 1px solid #ddd; padding: 4px;">الصنف</th>
                    <th style="border: 1px solid #ddd; padding: 4px;">الكمية</th>
                    <th style="border: 1px solid #ddd; padding: 4px;">سعر الوحدة</th>
                    <th style="border: 1px solid #ddd; padding: 4px;">تاريخ الصرف</th>
                    <th style="border: 1px solid #ddd; padding: 4px;">الإجمالي</th>
                </tr></thead>
                <tbody>`;
            
            for (const item of typeData.items) {
                html += `<tr><td style="border: 1px solid #ddd; padding: 4px;">${item.item_name}</td>
                <td style="border: 1px solid #ddd; padding: 4px;">${item.quantity}</td>
                <td style="border: 1px solid #ddd; padding: 4px;">${item.unit_price.toLocaleString()}</td>
                <td style="border: 1px solid #ddd; padding: 4px;">${item.service_date || '-'}</td>
                <td style="border: 1px solid #ddd; padding: 4px;">${item.total.toLocaleString()}</td></tr>`;
            }
            
            html += `<tr style="background: #f9f9f9; font-weight: bold;">
                <td colspan="4" style="border: 1px solid #ddd; padding: 4px; text-align: left;">الإجمالي</td>
                <td style="border: 1px solid #ddd; padding: 4px;">${typeData.subtotal.toLocaleString()} ج.م</td>
            </tr></tbody></table>`;
        }
        
        html += `<div style="margin-top: 12px; display: flex; justify-content: space-between; padding-top: 8px; font-size: 9px;">
            <div style="width: 150px; text-align: center; border-top: 1px solid #000; padding-top: 3px;">التوقيع</div>
            <div style="width: 150px; text-align: center; border-top: 1px solid #000; padding-top: 3px;">ختم المؤسسة</div>
        </div></div>`;
        
        return html;
    }
    
    function generateFinalInvoice(approval, logoUrl, supervisorName, now, claimNumber) {
        // Calculate summary per service type
        const serviceTypes = Object.keys(approval.purchases_by_type);
        const summaryRows = [];
        let grandTotalBeforeDiscount = 0;
        let grandTotalAfterDiscount = 0;
        
        for (const typeId of serviceTypes) {
            const typeData = approval.purchases_by_type[typeId];
            const hasDiscount = isDiscountedService(typeData.type_name);
            const discountPercent = hasDiscount ? 10 : 0;
            const typeSubtotal = typeData.subtotal;
            const discountValue = hasDiscount ? (typeSubtotal * 0.10) : 0;
            const typeTotalAfterDiscount = typeSubtotal - discountValue;
            
            grandTotalBeforeDiscount += typeSubtotal;
            grandTotalAfterDiscount += typeTotalAfterDiscount;
            
            summaryRows.push({
                type_name: typeData.type_name,
                subtotal: typeSubtotal,
                discount_percent: discountPercent,
                discount_value: discountValue,
                total_after_discount: typeTotalAfterDiscount
            });
        }
        
        let html = `<div class="page-break" style="border: 1px solid #ddd; margin-bottom: 15px; padding: 10px; border-radius: 5px;">
            <div style="background: #2c3e50; color: white; text-align: center; padding: 5px; margin: -10px -10px 10px -10px; border-radius: 5px 5px 0 0;">
                <div style="font-size: 11px;">Goustave Roussy International Egypt</div>
                <div style="font-size: 14px; font-weight: bold;">فاتورة نهائية - Final Invoice</div>
            </div>
            
            <!-- Full Width Logo Banner -->
            <div style="width: 100%; background: #f8f9fa; text-align: center; padding: 5px 0; margin-bottom: 10px;">
                <img src="${logoUrl}" style="height: 50px; width: auto; object-fit: contain;">
            </div>
            
            <div style="background: #f5f5f5; padding: 6px; margin: 8px 0; border-radius: 4px; font-size: 10px;">
                <div style="display: flex; justify-content: space-between; flex-wrap: wrap;">
                    <span><strong>المريض:</strong> ${approval.patient_name}</span>
                    <span><strong>الرقم القومي:</strong> ${approval.patient_national_id}</span>
                    <span><strong>رقم الموافقة:</strong> ${approval.approval_number}</span>
                    <span><strong>تاريخ الإصدار:</strong> ${approval.issue_date}</span>
                </div>
                <div style="display: flex; justify-content: space-between; margin-top: 4px;">
                    <span><strong>رقم المطالبة:</strong> ${claimNumber}</span>
                    <span><strong>التاريخ:</strong> ${now}</span>
                    <span><strong>المشرف:</strong> ${supervisorName}</span>
                </div>
            </div>
            
            <!-- Summary Table (One row per service type) -->
            <table style="width: 100%; border-collapse: collapse; font-size: 10px; margin: 10px 0;">
                <thead>
                    <tr style="background: #f2f2f2;">
                        <th style="border: 1px solid #ddd; padding: 6px;">نوع الخدمة</th>
                        <th style="border: 1px solid #ddd; padding: 6px;">القيمة قبل الخصم (ج.م)</th>
                        <th style="border: 1px solid #ddd; padding: 6px;">نسبة الخصم</th>
                        <th style="border: 1px solid #ddd; padding: 6px;">قيمة الخصم (ج.م)</th>
                        <th style="border: 1px solid #ddd; padding: 6px;">القيمة بعد الخصم (ج.م)</th>
                    </tr>
                </thead>
                <tbody>
                    ${summaryRows.map(row => `
                        <tr>
                            <td style="border: 1px solid #ddd; padding: 6px;">${row.type_name}</td>
                            <td style="border: 1px solid #ddd; padding: 6px; text-align: center;">${row.subtotal.toLocaleString()}</td>
                            <td style="border: 1px solid #ddd; padding: 6px; text-align: center;">${row.discount_percent > 0 ? row.discount_percent + '%' : '-'}</td>
                            <td style="border: 1px solid #ddd; padding: 6px; text-align: center;">${row.discount_value > 0 ? row.discount_value.toLocaleString() : '-'}</td>
                            <td style="border: 1px solid #ddd; padding: 6px; text-align: center;">${row.total_after_discount.toLocaleString()}</td>
                        </tr>
                    `).join('')}
                </tbody>
                <tfoot>
                    <tr style="background: #e8f4f8; font-weight: bold;">
                        <td style="border: 1px solid #ddd; padding: 6px; text-align: left;"><strong>الإجمالي</strong></td>
                        <td style="border: 1px solid #ddd; padding: 6px; text-align: center;">${grandTotalBeforeDiscount.toLocaleString()}</td>
                        <td style="border: 1px solid #ddd; padding: 6px;"></td>
                        <td style="border: 1px solid #ddd; padding: 6px; text-align: center;">${(grandTotalBeforeDiscount - grandTotalAfterDiscount).toLocaleString()}</td>
                        <td style="border: 1px solid #ddd; padding: 6px; text-align: center; background: #d4edda; font-size: 11px;">${grandTotalAfterDiscount.toLocaleString()} ج.م</td>
                    </tr>
                </tfoot>
            </table>
            
            <div style="margin-top: 15px; display: flex; justify-content: space-between; padding-top: 10px; font-size: 9px;">
                <div style="width: 150px; text-align: center; border-top: 1px solid #000; padding-top: 3px;">التوقيع</div>
                <div style="width: 150px; text-align: center; border-top: 1px solid #000; padding-top: 3px;">ختم المؤسسة</div>
            </div>
        </div>`;
        
        return html;
    }
    
    async function printClaim(approvals, claimNumber, dateFrom, dateTo, totalValue, claimType) {
        const printWindow = window.open('', '_blank');
        if (!printWindow) {
            window.showToast('الرجاء السماح بالنوافذ المنبثقة للطباعة', 'error');
            return;
        }
        
        const logoUrl = 'https://rwvxhoubyztyeeyhamrn.supabase.co/storage/v1/object/public/logos/logo.png';
        const currentUser = window.currentUser;
        const supervisorName = currentUser?.user?.email?.split('@')[0] || currentUser?.user?.id || 'المشرف';
        const now = new Date().toLocaleDateString('ar-EG');
        
        let printContent = `<!DOCTYPE html><html dir="rtl"><head><meta charset="UTF-8"><title>المطالبة المالية - ${claimNumber}</title>
        <style>
            @media print {
                body { margin: 0; padding: 5px; }
                .page-break { page-break-before: always; }
                table { page-break-inside: avoid; }
            }
            body {
                font-family: 'Segoe UI', 'Tajawal', Arial, sans-serif;
                direction: rtl;
                margin: 0;
                padding: 8px;
                background: white;
                font-size: 9px;
            }
            table {
                width: 100%;
                border-collapse: collapse;
            }
            th, td {
                border: 1px solid #ddd;
                padding: 4px;
                text-align: center;
                font-size: 8px;
            }
            th {
                background-color: #f2f2f2;
                font-size: 9px;
            }
            .signature-line {
                width: 150px;
                text-align: center;
                border-top: 1px solid #000;
                padding-top: 3px;
                font-size: 8px;
            }
            .logo-container {
                width: 100%;
                background: #f8f9fa;
                text-align: center;
                padding: 5px 0;
                margin-bottom: 10px;
            }
            .logo-container img {
                height: 50px;
                width: auto;
                object-fit: contain;
            }
        </style></head><body>`;
        
        if (claimType === 'detailed' || claimType === 'both') {
            for (const approval of approvals) {
                printContent += generateDetailedInvoice(approval, logoUrl, supervisorName, now, claimNumber);
            }
        }
        
        if (claimType === 'final' || claimType === 'both') {
            for (const approval of approvals) {
                printContent += generateFinalInvoice(approval, logoUrl, supervisorName, now, claimNumber);
            }
        }
        
        // Cover Letter
        printContent += `<div class="page-break" style="border: 2px solid #2c3e50; padding: 15px; margin-top: 15px; text-align: center;">
            <div class="logo-container">
                <img src="${logoUrl}" alt="Logo">
            </div>
            <h3 style="font-size: 14px; margin: 10px 0;">غطاء مطالبة مالية - Claim Cover Letter</h3>
            <p style="font-size: 10px;"><strong>رقم المطالبة:</strong> ${claimNumber}</p>
            <p style="font-size: 10px;"><strong>الفترة:</strong> من ${dateFrom} إلى ${dateTo}</p>
            <table style="width: 100%; margin: 10px 0; font-size: 8px;">
                <thead><tr><th>#</th><th>اسم المريض</th><th>رقم الموافقة</th><th>تاريخ الإصدار</th><th>الحالة</th><th>القيمة الإجمالية</th></tr></thead>
                <tbody>${approvals.map((a, i) => `<tr><td>${i+1}</td><td>${a.patient_name}</td><td>${a.approval_number}</td><td>${a.issue_date}</td><td>${a.status}</td><td>${a.total_value.toLocaleString()} ج.م</td></tr>`).join('')}</tbody>
            </table>
            <div style="background: #e8f4f8; padding: 8px; margin: 10px 0; font-size: 10px;">إجمالي عدد الموافقات: ${approvals.length} | إجمالي قيمة المطالبة: ${totalValue.toLocaleString()} ج.م</div>
            <div style="display: flex; justify-content: space-between; margin-top: 30px;"><div class="signature-line">التوقيع: ${supervisorName}</div><div class="signature-line">ختم المؤسسة</div></div>
        </div>`;
        
        printContent += `</body></html>`;
        printWindow.document.write(printContent);
        printWindow.document.close();
        setTimeout(() => printWindow.print(), 500);
    }
    
    async function init() {
        console.log('💰 Initializing Financial Claims Module...');
        try {
            createClaimsSection();
            window.searchApprovalsForClaim = searchApprovalsForClaim;
            window.selectAllApprovals = selectAllApprovals;
            window.deselectAllApprovals = deselectAllApprovals;
            window.toggleSelectAll = toggleSelectAll;
            window.updateSelectedCount = updateSelectedCount;
            window.generateClaim = generateClaim;
            console.log('✅ Financial Claims Module ready (performance optimized)');
            window.financialClaimsReady = true;
        } catch(e) {
            console.error('❌ Financial Claims Module failed:', e);
            window.financialClaimsReady = false;
        }
    }
    
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();