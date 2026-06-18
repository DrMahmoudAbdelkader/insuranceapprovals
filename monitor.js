/**
 * Monitor Module — Pending Decree Monitoring
 * Extracted from index.html inline script.
 */

(function () {
    'use strict';

    const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';

    async function searchPatientsForMonitoring() {
        const searchTerm = document.getElementById('monitorPatientSearch').value.trim();
        const resultsDiv = document.getElementById('monitorPatientDropdown');

        if (searchTerm.length < 2) {
            resultsDiv.classList.add('hidden');
            return;
        }

        try {
            let allResults = [];

            const nameRes = await axios.get(
                `${SUPABASE_URL}/rest/v1/patients?select=id,name,national_id,patient_file_number&order=name.asc&name=ilike.%25${encodeURIComponent(searchTerm)}%25&limit=50`,
                { headers: window.getHeaders() }
            );
            allResults.push(...nameRes.data);

            const nationalIdRes = await axios.get(
                `${SUPABASE_URL}/rest/v1/patients?select=id,name,national_id,patient_file_number&order=name.asc&national_id=ilike.%25${encodeURIComponent(searchTerm)}%25&limit=50`,
                { headers: window.getHeaders() }
            );
            allResults.push(...nationalIdRes.data);

            const fileNumberRes = await axios.get(
                `${SUPABASE_URL}/rest/v1/patients?select=id,name,national_id,patient_file_number&order=name.asc&patient_file_number=ilike.%25${encodeURIComponent(searchTerm)}%25&limit=50`,
                { headers: window.getHeaders() }
            );
            allResults.push(...fileNumberRes.data);

            const seenIds = new Set();
            const uniqueResults = [];
            for (const item of allResults) {
                if (!seenIds.has(item.id)) {
                    seenIds.add(item.id);
                    uniqueResults.push(item);
                }
            }

            const filtered = uniqueResults.slice(0, 50);

            if (filtered.length > 0) {
                resultsDiv.innerHTML = filtered.map(p => `
                    <div class="p-3 border-b cursor-pointer hover:bg-gray-100" onclick="selectPatientForMonitoring(${p.id}, '${p.name.replace(/'/g, "\\'")}', '${p.national_id}')">
                        <div class="font-semibold">${p.name}</div>
                        <div class="text-sm text-gray-600">الرقم القومي: ${p.national_id} ${p.patient_file_number ? '| رقم الملف: ' + p.patient_file_number : ''}</div>
                    </div>`).join('');
                resultsDiv.classList.remove('hidden');
            } else {
                resultsDiv.innerHTML = '<div class="p-3 text-center text-gray-500">لا توجد نتائج</div>';
                resultsDiv.classList.remove('hidden');
            }
        } catch (e) {
            console.error('Search error for monitor:', e);
            resultsDiv.innerHTML = '<div class="p-3 text-center text-red-500">خطأ في البحث</div>';
            resultsDiv.classList.remove('hidden');
        }
    }

    function selectPatientForMonitoring(id, name, nationalId) {
        document.getElementById('monitorPatientSearch').value = `${name} (${nationalId})`;
        document.getElementById('monitorPatientId').value = id;
        document.getElementById('monitorPatientDropdown').classList.add('hidden');
    }

    function toggleActionDetails() {
        const actionType = document.getElementById('monitorActionType').value;
        document.getElementById('monitorServiceDiv').classList.add('hidden');
        document.getElementById('monitorValueDiv').classList.add('hidden');
        document.getElementById('monitorOtherDiv').classList.add('hidden');

        if (actionType === 'dispense') {
            document.getElementById('monitorServiceDiv').classList.remove('hidden');
            document.getElementById('monitorValueDiv').classList.remove('hidden');
        } else if (actionType === 'other') {
            document.getElementById('monitorOtherDiv').classList.remove('hidden');
        }
    }

    async function savePendingDecree() {
        const patientId   = document.getElementById('monitorPatientId').value;
        const decreeNumber = document.getElementById('monitorDecreeNumber').value.trim();
        const actionType  = document.getElementById('monitorActionType').value;
        const notes       = document.getElementById('monitorNotes').value;

        if (!patientId)    { window.showToast('الرجاء اختيار مريض', 'error'); return; }
        if (!decreeNumber) { window.showToast('الرجاء إدخال رقم القرار', 'error'); return; }
        if (!actionType)   { window.showToast('الرجاء اختيار الإجراء المطلوب', 'error'); return; }

        let actionNeeded = '';
        let serviceItemId = null;
        let serviceValue  = null;

        if (actionType === 'dispense') {
            serviceItemId = document.getElementById('monitorServiceItem').value;
            serviceValue  = document.getElementById('monitorValue').value;
            if (!serviceItemId) { window.showToast('الرجاء اختيار الخدمة', 'error'); return; }
            const serviceName = document.getElementById('monitorServiceItem').selectedOptions[0]?.text;
            actionNeeded = `صرف: ${serviceName}`;
            if (serviceValue) actionNeeded += ` (${serviceValue} ج.م)`;
        } else if (actionType === 'review') {
            actionNeeded = 'مراجعة القرار';
        } else if (actionType === 'other') {
            actionNeeded = document.getElementById('monitorOtherAction').value;
            if (!actionNeeded) { window.showToast('الرجاء كتابة وصف الإجراء', 'error'); return; }
        }

        try {
            await axios.post(`${SUPABASE_URL}/rest/v1/pending_decree_actions`, {
                patient_id:      parseInt(patientId),
                decree_number:   decreeNumber,
                action_needed:   actionNeeded,
                service_item_id: serviceItemId ? parseInt(serviceItemId) : null,
                service_value:   serviceValue  ? parseFloat(serviceValue) : null,
                current_status:  'closed',
                status:          'pending',
                notes:           notes || null,
                created_by:      window.currentUser.user.id
            }, { headers: window.getHeaders() });

            window.showToast('تم تسجيل القرار للمتابعة', 'success');
            clearMonitorForm();
            loadPendingDecrees();
        } catch (e) {
            window.showToast('خطأ: ' + (e.response?.data?.message || e.message), 'error');
        }
    }

    async function loadPendingDecrees() {
        try {
            const response = await axios.get(
                `${SUPABASE_URL}/rest/v1/pending_decree_actions?select=*,patients(name,national_id)&status=neq.completed&order=created_at.desc`,
                { headers: window.getHeaders() }
            );

            const container = document.getElementById('pendingDecreesList');

            if (!response.data.length) {
                container.innerHTML = '<div class="text-center text-gray-400 py-8">لا توجد قرارات قيد المتابعة</div>';
                return;
            }

            container.innerHTML = `
                <div class="overflow-x-auto">
                    <table class="w-full text-sm">
                        <thead class="bg-gray-100">
                            <tr>
                                <th class="p-3 text-right">المريض</th>
                                <th class="p-3 text-right">رقم القرار</th>
                                <th class="p-3 text-right">الحالة الحالية</th>
                                <th class="p-3 text-right">الإجراء المطلوب</th>
                                <th class="p-3 text-right">تاريخ التسجيل</th>
                                <th class="p-3 text-right">إجراءات</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${response.data.map(record => `
                                <tr class="border-b hover:bg-gray-50">
                                    <td class="p-3">${record.patients?.name || record.patient_id}</td>
                                    <td class="p-3 font-mono">${record.decree_number}</td>
                                    <td class="p-3">
                                        ${record.current_status === 'open'
                                            ? '<span class="status-open">🟢 مفتوح - يحتاج تنفيذ</span>'
                                            : record.current_status === 'closed'
                                                ? '<span class="status-closed">🔴 مغلق - قيد الانتظار</span>'
                                                : '<span class="status-pending">⏳ لم يتم الفحص</span>'
                                        }
                                    </td>
                                    <td class="p-3">${record.action_needed}</td>
                                    <td class="p-3">${new Date(record.created_at).toLocaleDateString('ar-EG')}</td>
                                    <td class="p-3">
                                        ${record.current_status === 'open'
                                            ? `<button onclick="markDecreeCompleted(${record.id})" class="bg-green-500 text-white px-3 py-1 rounded text-xs hover:bg-green-600">✅ تم التنفيذ</button>`
                                            : `<button onclick="deletePendingDecree(${record.id})" class="text-red-500 hover:text-red-700 text-xs"><i class="ri-delete-bin-line"></i> حذف</button>`
                                        }
                                    </td>
                                </tr>
                            `).join('')}
                        </tbody>
                    </table>
                </div>
            `;
        } catch (e) {
            console.error('Error loading pending decrees:', e);
            document.getElementById('pendingDecreesList').innerHTML = '<div class="text-center text-red-500 py-8">خطأ في تحميل البيانات</div>';
        }
    }

    async function markDecreeCompleted(id) {
        if (!confirm('تأكيد تنفيذ الإجراء على هذا القرار؟')) return;

        try {
            await axios.patch(
                `${SUPABASE_URL}/rest/v1/pending_decree_actions?id=eq.${id}`,
                { status: 'completed', completed_at: new Date().toISOString() },
                { headers: window.getHeaders() }
            );
            window.showToast('تم تسجيل الإجراء بنجاح', 'success');
            loadPendingDecrees();
            if (typeof window.refreshDashboard === 'function') window.refreshDashboard();
        } catch (e) {
            window.showToast('خطأ: ' + e.message, 'error');
        }
    }

    async function deletePendingDecree(id) {
        if (!confirm('هل أنت متأكد من حذف هذا القرار من المتابعة؟')) return;

        try {
            await axios.delete(
                `${SUPABASE_URL}/rest/v1/pending_decree_actions?id=eq.${id}`,
                { headers: window.getHeaders() }
            );
            window.showToast('تم الحذف', 'success');
            loadPendingDecrees();
        } catch (e) {
            window.showToast('خطأ في الحذف', 'error');
        }
    }

    function clearMonitorForm() {
        document.getElementById('monitorPatientSearch').value  = '';
        document.getElementById('monitorPatientId').value      = '';
        document.getElementById('monitorDecreeNumber').value   = '';
        document.getElementById('monitorActionType').value     = '';
        document.getElementById('monitorNotes').value          = '';
        document.getElementById('monitorServiceDiv').classList.add('hidden');
        document.getElementById('monitorValueDiv').classList.add('hidden');
        document.getElementById('monitorOtherDiv').classList.add('hidden');
        document.getElementById('monitorOtherAction').value    = '';
        document.getElementById('monitorValue').value          = '';
        document.getElementById('monitorServiceItem').value    = '';
    }

    window.searchPatientsForMonitoring = searchPatientsForMonitoring;
    window.selectPatientForMonitoring  = selectPatientForMonitoring;
    window.toggleActionDetails         = toggleActionDetails;
    window.savePendingDecree           = savePendingDecree;
    window.loadPendingDecrees          = loadPendingDecrees;
    window.markDecreeCompleted         = markDecreeCompleted;
    window.deletePendingDecree         = deletePendingDecree;
    window.clearMonitorForm            = clearMonitorForm;

    console.log('✅ Monitor module loaded');
})();
