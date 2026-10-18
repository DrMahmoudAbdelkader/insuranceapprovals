/**
 * Monitor Module — Pending Decree Monitoring
 *
 * FIXES in this version
 *  - Stored XSS / broken handlers: patient names, decree numbers, free-text
 *    "action needed" and notes were concatenated into innerHTML and into inline
 *    onclick="...('name')" strings. A name containing ' or " broke the click,
 *    and a crafted value ran script with access to the session tokens in
 *    localStorage. All values are escaped; row actions use data-attributes.
 *  - Duplicate protection: the same decree number could be registered for the
 *    same patient any number of times (double click / re-entry). Blocked while
 *    an open entry for that patient + decree already exists; save is locked
 *    against double clicks.
 *  - "Executed by": archive-decrees.js shows a "نفذ بواسطة" column but it was
 *    filled from created_by (who REGISTERED the decree). Completion now records
 *    completed_by (needs the column — see sql/rcm_integration_fixes.sql; if it
 *    does not exist yet the update transparently retries without it).
 *  - Completing / deleting use conditional updates (status=neq.completed) so a
 *    record already archived by someone else cannot be changed or deleted from a
 *    stale screen.
 *  - Patient search: debounced, out-of-order responses ignored.
 *  - Load: explicit limit + stable order.
 *
 * NOTE: the sidebar entry "متابعة القرارات المغلقة" (id: enhancedmonitor) belongs
 * to enhanced-monitor.js. This module serves the older #monitorSection screen and
 * overrides the same-named inline functions from index.html.
 */

(function () {
    'use strict';

    if (!window.RCM) { console.error('monitor: shared-utils.js (window.RCM) is required'); return; }
    const U = window.RCM;
    const SUPABASE_URL = 'https://rwvxhoubyztyeeyhamrn.supabase.co';
    const $ = id => document.getElementById(id);
    const _seq = U.sequence();
    let _saving = false;

    // ── Patient search ───────────────────────────────────────────────────────
    async function _searchNow() {
        const input = $('monitorPatientSearch');
        const resultsDiv = $('monitorPatientDropdown');
        if (!input || !resultsDiv) return;
        const term = input.value.trim();
        if (term.length < 2) { resultsDiv.classList.add('hidden'); return; }

        const tok = _seq.next();
        try {
            const safe = encodeURIComponent(U.searchTerm(term));
            const patients = typeof window.searchPatients === 'function'
                ? await window.searchPatients(term, 50)
                : (await axios.get(
                    `${SUPABASE_URL}/rest/v1/patients?select=id,name,national_id,patient_file_number` +
                    `&or=(name.ilike.*${safe}*,national_id.ilike.*${safe}*,patient_file_number.ilike.*${safe}*)&order=name.asc&limit=50`,
                    { headers: window.getHeaders() })).data || [];
            if (!_seq.isCurrent(tok)) return;

            resultsDiv.innerHTML = patients.length
                ? patients.map(p => `
                    <div class="p-3 border-b cursor-pointer hover:bg-gray-100 mon-patient-row"
                         data-id="${U.escapeHtml(p.id)}" data-name="${U.escapeHtml(p.name)}" data-nid="${U.escapeHtml(p.national_id || '')}">
                        <div class="font-semibold">${U.escapeHtml(p.name)}</div>
                        <div class="text-sm text-gray-600">
                            الرقم القومي: ${U.escapeHtml(p.national_id || '-')}
                            ${p.patient_file_number ? '| رقم الملف: ' + U.escapeHtml(p.patient_file_number) : ''}
                        </div>
                    </div>`).join('')
                : '<div class="p-3 text-center text-gray-500">لا توجد نتائج</div>';
            resultsDiv.classList.remove('hidden');
        } catch (e) {
            console.error('Search error for monitor:', e);
            resultsDiv.innerHTML = '<div class="p-3 text-center text-red-500">خطأ في البحث</div>';
            resultsDiv.classList.remove('hidden');
        }
    }
    const searchPatientsForMonitoring = U.debounce(_searchNow, 300);

    function selectPatientForMonitoring(id, name, nationalId) {
        $('monitorPatientSearch').value = `${name}${nationalId ? ` (${nationalId})` : ''}`;
        $('monitorPatientId').value = id;
        $('monitorPatientDropdown').classList.add('hidden');
    }

    function toggleActionDetails() {
        const actionType = $('monitorActionType').value;
        $('monitorServiceDiv').classList.add('hidden');
        $('monitorValueDiv').classList.add('hidden');
        $('monitorOtherDiv').classList.add('hidden');
        if (actionType === 'dispense') {
            $('monitorServiceDiv').classList.remove('hidden');
            $('monitorValueDiv').classList.remove('hidden');
        } else if (actionType === 'other') {
            $('monitorOtherDiv').classList.remove('hidden');
        }
    }

    // ── Save ─────────────────────────────────────────────────────────────────
    async function savePendingDecree() {
        if (_saving) return;
        const patientId    = U.intId($('monitorPatientId').value);
        const decreeNumber = $('monitorDecreeNumber').value.trim();
        const actionType   = $('monitorActionType').value;
        const notes        = $('monitorNotes').value.trim();

        if (patientId === null) { U.toast('الرجاء اختيار مريض من القائمة', 'error'); return; }
        if (!decreeNumber)      { U.toast('الرجاء إدخال رقم القرار', 'error'); return; }
        if (!actionType)        { U.toast('الرجاء اختيار الإجراء المطلوب', 'error'); return; }

        let actionNeeded = '';
        let serviceItemId = null;
        let serviceValue  = null;

        if (actionType === 'dispense') {
            serviceItemId = U.intId($('monitorServiceItem').value);
            if (serviceItemId === null) { U.toast('الرجاء اختيار الخدمة', 'error'); return; }
            const v = $('monitorValue').value;
            serviceValue = v !== '' ? U.round2(v) : null;
            if (serviceValue !== null && serviceValue < 0) { U.toast('القيمة لا يمكن أن تكون سالبة', 'error'); return; }
            const serviceName = $('monitorServiceItem').selectedOptions[0]?.text || '';
            actionNeeded = `صرف: ${serviceName}`;
            if (serviceValue) actionNeeded += ` (${serviceValue} ج.م)`;
        } else if (actionType === 'review') {
            actionNeeded = 'مراجعة القرار';
        } else if (actionType === 'other') {
            actionNeeded = $('monitorOtherAction').value.trim();
            if (!actionNeeded) { U.toast('الرجاء كتابة وصف الإجراء', 'error'); return; }
        }

        _saving = true;
        try {
            // same patient + same decree already waiting? (completed ones may legitimately repeat)
            const dup = await axios.get(
                `${SUPABASE_URL}/rest/v1/pending_decree_actions?select=id&patient_id=eq.${patientId}` +
                `&decree_number=eq.${encodeURIComponent(decreeNumber)}&status=neq.completed&limit=1`,
                { headers: window.getHeaders() });
            if (dup.data && dup.data.length) {
                U.toast('هذا القرار مسجل بالفعل للمتابعة لنفس المريض', 'warning');
                return;
            }

            await axios.post(`${SUPABASE_URL}/rest/v1/pending_decree_actions`, {
                patient_id:      patientId,
                decree_number:   decreeNumber,
                action_needed:   actionNeeded,
                service_item_id: serviceItemId,
                service_value:   serviceValue,
                current_status:  'closed',
                status:          'pending',
                notes:           notes || null,
                created_by:      window.currentUser?.user?.id || null
            }, { headers: { ...window.getHeaders(), Prefer: 'return=minimal' } });

            U.toast('تم تسجيل القرار للمتابعة', 'success');
            clearMonitorForm();
            loadPendingDecrees();
        } catch (e) {
            U.toast('خطأ: ' + U.errMsg(e), 'error');
        } finally {
            _saving = false;
        }
    }

    // ── List ─────────────────────────────────────────────────────────────────
    async function loadPendingDecrees() {
        const container = $('pendingDecreesList');
        if (!container) return;
        try {
            const response = await axios.get(
                `${SUPABASE_URL}/rest/v1/pending_decree_actions?select=*,patients(name,national_id)` +
                `&status=neq.completed&order=created_at.desc,id.desc&limit=1000`,
                { headers: window.getHeaders() }
            );
            const rows = response.data || [];
            if (!rows.length) {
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
                            ${rows.map(record => `
                                <tr class="border-b hover:bg-gray-50">
                                    <td class="p-3">${U.escapeHtml(record.patients?.name || record.patient_id)}</td>
                                    <td class="p-3 font-mono">${U.escapeHtml(record.decree_number)}</td>
                                    <td class="p-3">
                                        ${record.current_status === 'open'
                                            ? '<span class="status-open">🟢 مفتوح - يحتاج تنفيذ</span>'
                                            : record.current_status === 'closed'
                                                ? '<span class="status-closed">🔴 مغلق - قيد الانتظار</span>'
                                                : '<span class="status-pending">⏳ لم يتم الفحص</span>'}
                                    </td>
                                    <td class="p-3">${U.escapeHtml(record.action_needed)}</td>
                                    <td class="p-3">${record.created_at ? new Date(record.created_at).toLocaleDateString('ar-EG') : '-'}</td>
                                    <td class="p-3">
                                        ${record.current_status === 'open'
                                            ? `<button data-act="complete" data-id="${U.escapeHtml(record.id)}" class="mon-act bg-green-500 text-white px-3 py-1 rounded text-xs hover:bg-green-600">✅ تم التنفيذ</button>`
                                            : `<button data-act="delete" data-id="${U.escapeHtml(record.id)}" class="mon-act text-red-500 hover:text-red-700 text-xs"><i class="ri-delete-bin-line"></i> حذف</button>`}
                                    </td>
                                </tr>`).join('')}
                        </tbody>
                    </table>
                </div>`;
        } catch (e) {
            console.error('Error loading pending decrees:', e);
            container.innerHTML = '<div class="text-center text-red-500 py-8">خطأ في تحميل البيانات</div>';
        }
    }

    // ── Complete / delete ────────────────────────────────────────────────────
    async function markDecreeCompleted(id) {
        id = U.intId(id);
        if (id === null) return;
        if (!confirm('تأكيد تنفيذ الإجراء على هذا القرار؟')) return;

        const base = `${SUPABASE_URL}/rest/v1/pending_decree_actions?id=eq.${id}&status=neq.completed`;
        const hdr = { headers: { ...window.getHeaders(), Prefer: 'return=representation' } };
        const body = { status: 'completed', completed_at: new Date().toISOString(), completed_by: window.currentUser?.user?.id || null };
        try {
            let res;
            try {
                res = await axios.patch(base, body, hdr);
            } catch (e) {
                // completed_by column not created yet -> retry without it (archive falls back to created_by)
                if (e.response?.status === 400 && /completed_by/i.test(JSON.stringify(e.response.data || ''))) {
                    delete body.completed_by;
                    res = await axios.patch(base, body, hdr);
                } else { throw e; }
            }
            if (!res.data || !res.data.length) { U.toast('تم تنفيذ هذا القرار بالفعل من مستخدم آخر', 'warning'); }
            else U.toast('تم تسجيل الإجراء بنجاح', 'success');
            loadPendingDecrees();
            if (typeof window.refreshDashboard === 'function') window.refreshDashboard();
        } catch (e) {
            U.toast('خطأ: ' + U.errMsg(e), 'error');
        }
    }

    async function deletePendingDecree(id) {
        id = U.intId(id);
        if (id === null) return;
        if (!confirm('هل أنت متأكد من حذف هذا القرار من المتابعة؟')) return;
        try {
            await axios.delete(`${SUPABASE_URL}/rest/v1/pending_decree_actions?id=eq.${id}&status=neq.completed`,
                { headers: window.getHeaders() });
            U.toast('تم الحذف', 'success');
            loadPendingDecrees();
        } catch (e) {
            U.toast('خطأ في الحذف: ' + U.errMsg(e), 'error');
        }
    }

    function clearMonitorForm() {
        ['monitorPatientSearch', 'monitorPatientId', 'monitorDecreeNumber', 'monitorActionType', 'monitorNotes',
         'monitorOtherAction', 'monitorValue', 'monitorServiceItem'].forEach(id => { if ($(id)) $(id).value = ''; });
        ['monitorServiceDiv', 'monitorValueDiv', 'monitorOtherDiv'].forEach(id => { if ($(id)) $(id).classList.add('hidden'); });
    }

    // delegated clicks: patient rows + row action buttons (no inline JS built from data)
    if (!window.__monDelegated) {
        window.__monDelegated = true;
        document.addEventListener('click', ev => {
            const row = ev.target.closest && ev.target.closest('.mon-patient-row');
            if (row) { selectPatientForMonitoring(row.dataset.id, row.dataset.name, row.dataset.nid); return; }
            const btn = ev.target.closest && ev.target.closest('.mon-act');
            if (!btn) return;
            if (btn.dataset.act === 'complete') markDecreeCompleted(btn.dataset.id);
            else if (btn.dataset.act === 'delete') deletePendingDecree(btn.dataset.id);
        });
    }

    // Expose functions globally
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