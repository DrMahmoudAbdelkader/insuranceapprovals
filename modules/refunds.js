/**
 * Refunds Module - Process refunds with obligatory reason
 * FIXED: Using actual database columns (id, national_id, name)
 */

(function() {
    console.log('🔄 Refunds Module loading...');
    
    window.refundsModuleReady = false;
    
    // Helper function to get headers with proper CORS support
    function getApiHeaders() {
        const headers = window.getHeaders ? window.getHeaders() : {};
        return {
            ...headers,
            'Content-Type': 'application/json',
            'Prefer': 'return=representation'
        };
    }
    
    // Create Refunds section
    function createRefundsSection() {
        const mainContainer = document.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen');
        if (!mainContainer) return false;
        
        if (document.getElementById('refundsSection')) return true;
        
        const refundsSection = document.createElement('div');
        refundsSection.id = 'refundsSection';
        refundsSection.className = 'section hidden';
        refundsSection.innerHTML = `
            <div class="bg-white rounded-xl shadow p-6">
                <h2 class="text-2xl font-bold mb-6">تسجيل مرتجع صرف - Refund Request</h2>
                
                <div class="grid md:grid-cols-4 gap-4 mb-6">
                    <div>
                        <label class="block text-sm font-medium mb-2">بحث عن مريض</label>
                        <div class="relative">
                            <input type="text" id="refundPatientSearch" 
                                   placeholder="أدخل الاسم أو الرقم القومي" 
                                   class="w-full p-3 border rounded-xl" 
                                   autocomplete="off"
                                   onkeyup="searchPatientsForRefund()"
                                   onfocus="searchPatientsForRefund()">
                            <div id="refundPatientResults" class="absolute z-50 w-full mt-1 border rounded-xl max-h-48 overflow-y-auto hidden bg-white shadow-lg"></div>
                        </div>
                    </div>
                    <div>
                        <label class="block text-sm font-medium mb-2">رقم الموافقة</label>
                        <input type="text" id="refundApprovalSearch" placeholder="رقم الموافقة" class="w-full p-3 border rounded-xl">
                    </div>
                    <div>
                        <label class="block text-sm font-medium mb-2">من تاريخ</label>
                        <input type="date" id="refundDateFrom" class="w-full p-3 border rounded-xl">
                    </div>
                    <div class="flex items-end">
                        <button onclick="searchPurchasesForRefund()" class="bg-indigo-600 text-white px-4 py-3 rounded-xl w-full hover:bg-indigo-700 transition">بحث</button>
                    </div>
                </div>
                
                <div id="refundResults" class="overflow-x-auto">
                    <div class="text-center text-gray-400 py-8">ابحث عن عملية صرف</div>
                </div>
            </div>
            
            <!-- Refund Modal -->
            <div id="refundModal" class="fixed inset-0 bg-black bg-opacity-50 hidden items-center justify-center z-50">
                <div class="bg-white rounded-xl p-6 w-[500px] max-h-[90vh] overflow-y-auto">
                    <h3 class="font-bold text-lg mb-4">تأكيد الارتجاع</h3>
                    <div id="refundPurchaseDetails" class="mb-4 p-3 bg-gray-50 rounded"></div>
                    
                    <label class="block text-sm font-medium mb-2">سبب الارتجاع *</label>
                    <select id="refundReason" class="w-full p-2 border rounded mb-3" onchange="toggleOtherReason()">
                        <option value="">اختر السبب</option>
                        <option value="wrong_entry">إدخال خاطئ (كمية/سعر/صنف)</option>
                        <option value="expired_approval">موافقة منتهية عند التسجيل</option>
                        <option value="accidental_submit">تم الإدخال عن طريق الخطأ</option>
                        <option value="duplicate">إدخال مكرر</option>
                        <option value="patient_cancelled">إلغاء من المريض</option>
                        <option value="insurance_rejection">رفض من التأمين</option>
                        <option value="other">سبب آخر</option>
                    </select>
                    
                    <div id="otherReasonDiv" class="hidden mb-3">
                        <label class="block text-sm font-medium mb-2">توضيح السبب *</label>
                        <textarea id="refundOtherReason" rows="2" class="w-full p-2 border rounded" placeholder="الرجاء توضيح سبب الارتجاع..."></textarea>
                    </div>
                    
                    <label class="block text-sm font-medium mb-2">ملاحظات إضافية</label>
                    <textarea id="refundNotes" rows="2" class="w-full p-2 border rounded mb-4" placeholder="أي تفاصيل إضافية..."></textarea>
                    
                    <div class="flex gap-2">
                        <button onclick="confirmRefund()" class="bg-red-600 text-white px-4 py-2 rounded flex-1 hover:bg-red-700 transition">تأكيد الارتجاع</button>
                        <button onclick="closeRefundModal()" class="bg-gray-300 px-4 py-2 rounded flex-1 hover:bg-gray-400 transition">إلغاء</button>
                    </div>
                </div>
            </div>
        `;
        
        mainContainer.appendChild(refundsSection);
        
        // Add to sidebar
        const sidebar = document.querySelector('.w-64.bg-white.shadow-md.h-screen.sticky-top-16 .p-4.space-y-2');
        if (sidebar && !document.querySelector('button[data-module="refunds"]')) {
            const button = document.createElement('button');
            button.setAttribute('data-module', 'refunds');
            button.className = 'sidebar-btn w-full text-right p-3 rounded-lg hover:bg-gray-100 flex items-center justify-between';
            button.innerHTML = `<span>تسجيل مرتجع صرف</span><i class="ri-refund-line"></i>`;
            button.onclick = () => {
                if (typeof window.showSection === 'function') {
                    window.showSection('refunds');
                }
            };
            sidebar.appendChild(button);
        }
        
        return true;
    }
    
    let currentRefundPurchase = null;
    let selectedRefundPatientId = null;
    let refundSearchDebounceTimer = null;
    
    // Patient search function - using actual columns
    async function searchPatientsForRefund() {
        const searchTerm = document.getElementById('refundPatientSearch').value.trim();
        const resultsDiv = document.getElementById('refundPatientResults');
        
        if (searchTerm.length < 2) {
            resultsDiv.classList.add('hidden');
            return;
        }
        
        // Clear previous timer
        if (refundSearchDebounceTimer) {
            clearTimeout(refundSearchDebounceTimer);
        }
        
        // Debounce search
        refundSearchDebounceTimer = setTimeout(async () => {
            const SUPABASE_URL = 'https://rwvxhoubyztyeeyhamrn.supabase.co';
            
            try {
                // Try to get headers safely
                let headers = {};
                if (window.getHeaders && typeof window.getHeaders === 'function') {
                    headers = window.getHeaders();
                }
                
                // Add headers
                headers['Content-Type'] = 'application/json';
                headers['Accept'] = 'application/json';
                
                console.log('Searching for patients with term:', searchTerm);
                
                // FIXED: Using only columns that exist: id, name, national_id
                // Using * for wildcard in PostgREST (not %)
                const query = `${SUPABASE_URL}/rest/v1/patients?select=id,name,national_id&or=(name.ilike.*${searchTerm}*,national_id.ilike.*${searchTerm}*)&limit=10`;
                
                console.log('Query URL:', query);
                
                const response = await axios.get(query, { 
                    headers: headers,
                    withCredentials: false
                });
                
                console.log('Search results:', response.data);
                
                if (response.data.length === 0) {
                    resultsDiv.innerHTML = '<div class="p-3 text-gray-500 text-center">لا توجد نتائج</div>';
                    resultsDiv.classList.remove('hidden');
                    return;
                }
                
                resultsDiv.innerHTML = response.data.map(patient => `
                    <div class="p-3 hover:bg-indigo-50 cursor-pointer border-b" onclick="selectRefundPatient('${patient.id}', '${escapeHtml(patient.name)}', '${patient.national_id || ''}')">
                        <div class="font-medium">${escapeHtml(patient.name)}</div>
                        <div class="text-sm text-gray-500">
                            ${patient.national_id ? `الرقم القومي: ${patient.national_id}` : 'لا يوجد رقم قومي'}
                        </div>
                    </div>
                `).join('');
                resultsDiv.classList.remove('hidden');
                
            } catch(e) {
                console.error('Patient search error:', e);
                let errorMsg = 'خطأ في البحث';
                if (e.response?.status === 400) {
                    errorMsg = 'خطأ في صيغة البحث';
                    console.error('Response data:', e.response?.data);
                } else if (e.response?.status === 0 || e.code === 'ERR_NETWORK') {
                    errorMsg = 'خطأ في الاتصال بالخادم. يرجى التحقق من الاتصال بالإنترنت';
                } else if (e.response?.status === 401) {
                    errorMsg = 'يرجى تسجيل الدخول مرة أخرى';
                }
                resultsDiv.innerHTML = `<div class="p-3 text-red-500 text-center">${errorMsg}</div>`;
                resultsDiv.classList.remove('hidden');
            }
        }, 500);
    }
    
    // Helper function to escape HTML
    function escapeHtml(text) {
        if (!text) return '';
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }
    
    // Select patient function
    function selectRefundPatient(patientId, patientName, nationalId) {
        selectedRefundPatientId = patientId;
        const searchInput = document.getElementById('refundPatientSearch');
        
        // Display patient info with identifier
        let displayText = patientName;
        if (nationalId) displayText += ` (${nationalId})`;
        
        searchInput.value = displayText;
        
        // Hide results dropdown
        const resultsDiv = document.getElementById('refundPatientResults');
        resultsDiv.classList.add('hidden');
        
        // Show a message that patient is selected
        if (window.showToast) {
            window.showToast(`تم اختيار المريض: ${patientName}`, 'success');
        }
        
        // Auto-search purchases for this patient
        searchPurchasesForRefund();
    }
    
    // Modified searchPurchasesForRefund to use selected patient ID
    async function searchPurchasesForRefund() {
        const patientName = document.getElementById('refundPatientSearch').value.trim();
        const approvalNumber = document.getElementById('refundApprovalSearch').value.trim();
        const dateFrom = document.getElementById('refundDateFrom').value;
        
        const SUPABASE_URL = 'https://rwvxhoubyztyeeyhamrn.supabase.co';
        
        // Show loading state
        const container = document.getElementById('refundResults');
        container.innerHTML = '<div class="text-center text-gray-400 py-8">جاري البحث...</div>';
        
        try {
            // Get headers safely
            let headers = {};
            if (window.getHeaders && typeof window.getHeaders === 'function') {
                headers = window.getHeaders();
            }
            headers['Content-Type'] = 'application/json';
            headers['Accept'] = 'application/json';
            
            let query = `${SUPABASE_URL}/rest/v1/purchases?select=*,approvals!inner(approval_number,patient_id,patients(id,name,national_id)),service_items(item_name)&is_refunded=eq.false&order=service_date.desc`;
            
            // Use selected patient ID if available, otherwise search by name
            if (selectedRefundPatientId) {
                query = `${SUPABASE_URL}/rest/v1/purchases?select=*,approvals!inner(approval_number,patient_id,patients(id,name,national_id)),service_items(item_name)&approvals.patient_id=eq.${selectedRefundPatientId}&is_refunded=eq.false&order=service_date.desc`;
            } else if (patientName && patientName.length > 2 && !selectedRefundPatientId) {
                // Search by patient name
                query = `${SUPABASE_URL}/rest/v1/purchases?select=*,approvals!inner(approval_number,patient_id,patients(id,name,national_id)),service_items(item_name)&approvals.patients.name=ilike.*${patientName}*&is_refunded=eq.false&order=service_date.desc`;
            } else if (!selectedRefundPatientId && (!patientName || patientName.length < 3)) {
                container.innerHTML = '<div class="text-center text-gray-400 py-8">يرجى البحث عن مريض أولاً</div>';
                return;
            }
            
            if (approvalNumber) {
                query += `&approvals.approval_number=ilike.*${approvalNumber}*`;
            }
            
            if (dateFrom) {
                query += `&service_date=gte.${dateFrom}`;
            }
            
            console.log('Searching purchases with query:', query);
            
            const response = await axios.get(query, { 
                headers: headers,
                withCredentials: false
            });
            
            displayRefundResults(response.data);
            
        } catch(e) {
            console.error('Search error:', e);
            let errorMsg = 'خطأ في البحث';
            if (e.response?.status === 400) {
                errorMsg = 'خطأ في صيغة البحث';
                console.error('Response data:', e.response?.data);
            } else if (e.response?.status === 0 || e.code === 'ERR_NETWORK') {
                errorMsg = 'خطأ في الاتصال بالخادم. تأكد من اتصالك بالإنترنت';
            } else if (e.response?.status === 401) {
                errorMsg = 'يرجى تسجيل الدخول مرة أخرى';
            } else if (e.response?.data?.message) {
                errorMsg = e.response.data.message;
            }
            
            if (window.showToast) {
                window.showToast(errorMsg, 'error');
            }
            container.innerHTML = `<div class="text-center text-red-500 py-8">${errorMsg}</div>`;
        }
    }
    
    function displayRefundResults(purchases) {
        const container = document.getElementById('refundResults');
        
        if (!purchases || purchases.length === 0) {
            container.innerHTML = '<div class="text-center text-gray-400 py-8">لا توجد فاتوره قابلة للارتجاع</div>';
            return;
        }
        
        container.innerHTML = `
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
                            <th class="p-3 border text-right">إجراءات</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${purchases.map(p => `
                            <tr class="border-b hover:bg-gray-50">
                                <td class="p-3">${escapeHtml(p.approvals?.patients?.name) || '-'}</td>
                                <td class="p-3">${escapeHtml(p.approvals?.patients?.national_id) || '-'}</td>
                                <td class="p-3 font-mono">${escapeHtml(p.approvals?.approval_number) || '-'}</td>
                                <td class="p-3">${escapeHtml(p.service_items?.item_name) || '-'}</td>
                                <td class="p-3">${p.quantity}</td>
                                <td class="p-3">${parseInt(p.unit_price).toLocaleString()}</td>
                                <td class="p-3">${(p.quantity * p.unit_price).toLocaleString()} ج.م</td>
                                <td class="p-3">${p.service_date}</td>
                                <td class="p-3">
                                    <button onclick='openRefundModal(${JSON.stringify(p).replace(/'/g, "\\'")})' class="bg-red-500 text-white px-3 py-1 rounded text-xs hover:bg-red-600 transition">
                                        استرجاع
                                    </button>
                                </td>
                            </tr>
                        `).join('')}
                    </tbody>
                </table>
            </div>
        `;
    }
    
    function openRefundModal(purchase) {
        currentRefundPurchase = purchase;
        
        const detailsDiv = document.getElementById('refundPurchaseDetails');
        detailsDiv.innerHTML = `
            <div class="space-y-2">
                <div><strong>المريض:</strong> ${escapeHtml(purchase.approvals?.patients?.name)}</div>
                <div><strong>الرقم القومي:</strong> ${escapeHtml(purchase.approvals?.patients?.national_id) || '-'}</div>
                <div><strong>رقم الموافقة:</strong> ${escapeHtml(purchase.approvals?.approval_number)}</div>
                <div><strong>الصنف:</strong> ${escapeHtml(purchase.service_items?.item_name)}</div>
                <div><strong>الكمية:</strong> ${purchase.quantity}</div>
                <div><strong>السعر:</strong> ${parseInt(purchase.unit_price).toLocaleString()} ج.م</div>
                <div><strong>الإجمالي:</strong> ${(purchase.quantity * purchase.unit_price).toLocaleString()} ج.م</div>
                <div><strong>تاريخ الخدمة:</strong> ${purchase.service_date}</div>
            </div>
        `;
        
        document.getElementById('refundReason').value = '';
        document.getElementById('refundOtherReason').value = '';
        document.getElementById('refundNotes').value = '';
        document.getElementById('otherReasonDiv').classList.add('hidden');
        
        document.getElementById('refundModal').classList.remove('hidden');
        document.getElementById('refundModal').classList.add('flex');
    }
    
    function toggleOtherReason() {
        const reason = document.getElementById('refundReason').value;
        const otherDiv = document.getElementById('otherReasonDiv');
        if (reason === 'other') {
            otherDiv.classList.remove('hidden');
        } else {
            otherDiv.classList.add('hidden');
        }
    }
    
    async function confirmRefund() {
        const reason = document.getElementById('refundReason').value;
        const otherReason = document.getElementById('refundOtherReason').value;
        const notes = document.getElementById('refundNotes').value;
        
        if (!reason) {
            if (window.showToast) window.showToast('الرجاء اختيار سبب الارتجاع', 'error');
            return;
        }
        
        if (reason === 'other' && !otherReason.trim()) {
            if (window.showToast) window.showToast('الرجاء توضيح سبب الارتجاع', 'error');
            return;
        }
        
        if (!currentRefundPurchase) {
            if (window.showToast) window.showToast('حدث خطأ، يرجى المحاولة مرة أخرى', 'error');
            return;
        }
        
        const SUPABASE_URL = 'https://rwvxhoubyztyeeyhamrn.supabase.co';
        let headers = {};
        if (window.getHeaders && typeof window.getHeaders === 'function') {
            headers = window.getHeaders();
        }
        headers['Content-Type'] = 'application/json';
        
        const currentUser = window.currentUser;
        
        try {
            // Create refund record
            const refundResponse = await axios.post(
                `${SUPABASE_URL}/rest/v1/purchase_refunds`,
                {
                    purchase_id: currentRefundPurchase.id,
                    refund_reason: reason === 'other' ? otherReason : reason,
                    refund_reason_other: reason === 'other' ? otherReason : null,
                    refunded_by: currentUser?.user?.id,
                    original_quantity: currentRefundPurchase.quantity,
                    original_unit_price: currentRefundPurchase.unit_price,
                    original_total: currentRefundPurchase.quantity * currentRefundPurchase.unit_price,
                    notes: notes,
                    refunded_at: new Date().toISOString()
                },
                { headers: headers, withCredentials: false }
            );
            
            // Update purchase as refunded
            await axios.patch(
                `${SUPABASE_URL}/rest/v1/purchases?id=eq.${currentRefundPurchase.id}`,
                {
                    is_refunded: true,
                    refund_id: refundResponse.data[0]?.id,
                    refunded_at: new Date().toISOString(),
                    claim_status: 'refunded'
                },
                { headers: headers, withCredentials: false }
            );
            
            // If this purchase was in a claim, update claim status
            if (currentRefundPurchase.claim_id) {
                await axios.patch(
                    `${SUPABASE_URL}/rest/v1/financial_claims?id=eq.${currentRefundPurchase.claim_id}`,
                    { status: 'modified' },
                    { headers: headers, withCredentials: false }
                );
            }
            
            if (window.showToast) window.showToast('تم تسجيل العملية بنجاح', 'success');
            closeRefundModal();
            
            // Reset patient selection and refresh list
            selectedRefundPatientId = null;
            document.getElementById('refundPatientSearch').value = '';
            document.getElementById('refundResults').innerHTML = '<div class="text-center text-gray-400 py-8">ابحث عن عملية صرف لاسترجاعها</div>';
            
        } catch(e) {
            console.error('Refund error:', e);
            let errorMsg = 'خطأ في معالجة الاسترجاع';
            if (e.response?.data?.message) {
                errorMsg = e.response.data.message;
            } else if (e.message) {
                errorMsg = e.message;
            }
            if (window.showToast) window.showToast(errorMsg, 'error');
        }
    }
    
    function closeRefundModal() {
        const modal = document.getElementById('refundModal');
        if (modal) {
            modal.classList.add('hidden');
            modal.classList.remove('flex');
        }
        currentRefundPurchase = null;
    }
    
    // Close patient dropdown when clicking outside
    function setupClickOutsideListener() {
        document.addEventListener('click', function(e) {
            const searchInput = document.getElementById('refundPatientSearch');
            const resultsDiv = document.getElementById('refundPatientResults');
            
            if (searchInput && resultsDiv && !searchInput.contains(e.target) && !resultsDiv.contains(e.target)) {
                resultsDiv.classList.add('hidden');
            }
        });
    }
    
    function init() {
        console.log('🔄 Initializing Refunds Module...');
        
        try {
            createRefundsSection();
            
            // Register global functions
            window.searchPatientsForRefund = searchPatientsForRefund;
            window.selectRefundPatient = selectRefundPatient;
            window.searchPurchasesForRefund = searchPurchasesForRefund;
            window.openRefundModal = openRefundModal;
            window.confirmRefund = confirmRefund;
            window.closeRefundModal = closeRefundModal;
            window.toggleOtherReason = toggleOtherReason;
            
            setupClickOutsideListener();
            
            console.log('✅ Refunds Module ready');
            window.refundsModuleReady = true;
            
        } catch(e) {
            console.error('❌ Refunds Module failed:', e);
            window.refundsModuleReady = false;
        }
    }
    
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();