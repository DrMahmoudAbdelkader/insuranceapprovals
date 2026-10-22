/* ══ HEALTH-INSURANCE WORKFLOW (hi-*) ══ page: «مرتجع صرف» · formerly refunds.js ══ */
/**
 * Refunds Module - Process refunds with obligatory reason
 * Patched: no inline-JS/HTML injection (names/ids never go into onclick strings),
 * PostgREST filter values sanitised + URL-encoded, patients!inner so name search really filters,
 * stale selected-patient bug fixed, race-safe refund (is_refunded=false guard + rollback of the
 * refund record), claim only flagged when still 'claimed', permission check, double-submit guard,
 * results capped/paged, local helpers instead of a private escapeHtml.
 */

(function() {
    console.log('🔄 Refunds Module loading...');

    window.refundsModuleReady = false;

    const SUPABASE_URL = 'https://rwvxhoubyztyeeyhamrn.supabase.co';
    const U = window.RCM;                                   // shared-utils.js (optional here: every helper has a fallback)
    const esc = v => (U && U.escapeHtml ? U.escapeHtml(v) : String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])));
    const num = v => (U && U.num ? U.num(v) : (Number(v) || 0));
    const round2 = v => (U && U.round2 ? U.round2(v) : Math.round((Number(v) + Number.EPSILON) * 100) / 100);
    const fmt = v => (U && U.money ? U.money(v) : num(v).toLocaleString());
    const errMsg = e => (U && U.errMsg ? U.errMsg(e) : (e?.response?.data?.message || e?.message || ''));
    const getHeaders = () => ({ ...(window.getHeaders ? window.getHeaders() : {}), 'Content-Type': 'application/json' });
    const userId = () => (U && U.userId ? U.userId() : window.currentUser?.user?.id) || null;

    const MAX_ROWS = 500;                                   // refund search is a lookup, not a report

    let currentRefundPurchase = null;
    let selectedRefundPatientId = null;
    let selectedRefundLabel = '';
    let refundSearchDebounceTimer = null;
    let patientSearchSeq = 0;
    let purchaseSearchSeq = 0;
    let purchaseRows = [];                                  // rows currently on screen (buttons carry an index only)
    let _refunding = false;

    function canRefund() {
        if (window.AccessControl && window.AccessControl.canAccess) return window.AccessControl.canAccess('refunds');
        return typeof window.hasPermission === 'function' ? window.hasPermission('refund_purchase') : false;
    }

    // Value that is placed inside a PostgREST filter: drop the characters that have meaning in the
    // filter grammar (, ( ) * % \ ") then URL-encode.
    function filterValue(s) {
        return encodeURIComponent(String(s || '').replace(/[,()*%\\"]/g, ' ').trim());
    }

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
                <div class="bg-white rounded-xl p-6 w-[500px] max-w-[95vw] max-h-[90vh] overflow-y-auto">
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
                        <button id="refundConfirmBtn" onclick="confirmRefund()" class="bg-red-600 text-white px-4 py-2 rounded flex-1 hover:bg-red-700 transition">تأكيد الارتجاع</button>
                        <button onclick="closeRefundModal()" class="bg-gray-300 px-4 py-2 rounded flex-1 hover:bg-gray-400 transition">إلغاء</button>
                    </div>
                </div>
            </div>
        `;

        // Sidebar button is owned by loader.js (access-control aware). The old injection used a selector
        // that never matched the real sidebar and bypassed permissions, so it was removed.
        mainContainer.appendChild(refundsSection);
        return true;
    }

    // ── Patient search ────────────────────────────────────────────────────
    function searchPatientsForRefund() {
        const input = document.getElementById('refundPatientSearch');
        const resultsDiv = document.getElementById('refundPatientResults');
        const searchTerm = input.value.trim();

        // typing after a patient was picked means the pick is no longer what the box says
        if (selectedRefundPatientId && input.value !== selectedRefundLabel) {
            selectedRefundPatientId = null;
            selectedRefundLabel = '';
        }

        if (searchTerm.length < 2) {
            resultsDiv.classList.add('hidden');
            return;
        }
        if (searchTerm === selectedRefundLabel) return;     // focus on an already-selected patient

        clearTimeout(refundSearchDebounceTimer);
        refundSearchDebounceTimer = setTimeout(async () => {
            const seq = ++patientSearchSeq;
            const v = filterValue(searchTerm);
            if (!v) return;

            try {
                const query = `${SUPABASE_URL}/rest/v1/patients?select=id,name,national_id` +
                    `&or=(name.ilike.*${v}*,national_id.ilike.*${v}*)&order=name.asc&limit=10`;
                const response = await axios.get(query, { headers: getHeaders() });
                if (seq !== patientSearchSeq) return;       // a newer search already answered

                const rows = response.data || [];
                if (!rows.length) {
                    resultsDiv.innerHTML = '<div class="p-3 text-gray-500 text-center">لا توجد نتائج</div>';
                    resultsDiv.classList.remove('hidden');
                    return;
                }

                resultsDiv.innerHTML = rows.map(patient => `
                    <div class="p-3 hover:bg-indigo-50 cursor-pointer border-b refund-patient-item"
                         data-id="${esc(patient.id)}" data-name="${esc(patient.name)}" data-nid="${esc(patient.national_id || '')}">
                        <div class="font-medium">${esc(patient.name)}</div>
                        <div class="text-sm text-gray-500">
                            ${patient.national_id ? `الرقم القومي: ${esc(patient.national_id)}` : 'لا يوجد رقم قومي'}
                        </div>
                    </div>
                `).join('');
                resultsDiv.classList.remove('hidden');
            } catch(e) {
                if (seq !== patientSearchSeq) return;
                console.error('Patient search error:', e);
                let m = 'خطأ في البحث';
                if (e.response?.status === 400) m = 'خطأ في صيغة البحث';
                else if (e.response?.status === 401) m = 'يرجى تسجيل الدخول مرة أخرى';
                else if (e.code === 'ERR_NETWORK') m = 'خطأ في الاتصال بالخادم. يرجى التحقق من الاتصال بالإنترنت';
                resultsDiv.innerHTML = `<div class="p-3 text-red-500 text-center">${esc(m)}</div>`;
                resultsDiv.classList.remove('hidden');
            }
        }, 400);
    }

    function selectRefundPatient(patientId, patientName, nationalId) {
        selectedRefundPatientId = patientId;
        selectedRefundLabel = nationalId ? `${patientName} (${nationalId})` : patientName;
        document.getElementById('refundPatientSearch').value = selectedRefundLabel;
        document.getElementById('refundPatientResults').classList.add('hidden');
        if (window.showToast) window.showToast(`تم اختيار المريض: ${esc(patientName)}`, 'success');
        searchPurchasesForRefund();
    }

    // ── Purchases search ──────────────────────────────────────────────────
    async function searchPurchasesForRefund() {
        const patientText = document.getElementById('refundPatientSearch').value.trim();
        const approvalNumber = document.getElementById('refundApprovalSearch').value.trim();
        const dateFrom = document.getElementById('refundDateFrom').value;
        const container = document.getElementById('refundResults');

        if (!selectedRefundPatientId && patientText.length < 3 && !approvalNumber) {
            container.innerHTML = '<div class="text-center text-gray-400 py-8">يرجى البحث عن مريض أو رقم موافقة أولاً</div>';
            return;
        }

        const seq = ++purchaseSearchSeq;
        container.innerHTML = '<div class="text-center text-gray-400 py-8">جاري البحث...</div>';

        try {
            // patients!inner is what makes the name filter drop non-matching purchases
            // (without it PostgREST keeps the purchase and just nulls the embedded patient)
            let query = `${SUPABASE_URL}/rest/v1/purchases?select=*,` +
                `approvals!inner(approval_number,patient_id,patients!inner(id,name,national_id)),service_items_backup(item_name)` +
                `&is_refunded=neq.true&order=service_date.desc,id.desc&limit=${MAX_ROWS}`;

            if (selectedRefundPatientId) {
                query += `&approvals.patient_id=eq.${encodeURIComponent(selectedRefundPatientId)}`;
            } else if (patientText.length >= 3) {
                const v = filterValue(patientText);
                if (v) query += `&approvals.patients.name=ilike.*${v}*`;
            }
            if (approvalNumber) {
                const a = filterValue(approvalNumber);
                if (a) query += `&approvals.approval_number=ilike.*${a}*`;
            }
            if (dateFrom) query += `&service_date=gte.${encodeURIComponent(dateFrom)}`;

            const response = await axios.get(query, { headers: getHeaders() });
            if (seq !== purchaseSearchSeq) return;

            displayRefundResults(response.data || []);
        } catch(e) {
            if (seq !== purchaseSearchSeq) return;
            console.error('Search error:', e);
            let m = 'خطأ في البحث';
            if (e.response?.status === 400) m = 'خطأ في صيغة البحث';
            else if (e.response?.status === 401) m = 'يرجى تسجيل الدخول مرة أخرى';
            else if (e.code === 'ERR_NETWORK') m = 'خطأ في الاتصال بالخادم. تأكد من اتصالك بالإنترنت';
            else if (errMsg(e)) m = errMsg(e);

            if (window.showToast) window.showToast(esc(m), 'error');
            container.innerHTML = `<div class="text-center text-red-500 py-8">${esc(m)}</div>`;
        }
    }

    function displayRefundResults(purchases) {
        const container = document.getElementById('refundResults');
        purchaseRows = purchases || [];

        if (!purchaseRows.length) {
            container.innerHTML = '<div class="text-center text-gray-400 py-8">لا توجد فاتورة قابلة للارتجاع</div>';
            return;
        }

        const canDo = canRefund();
        const capped = purchaseRows.length >= MAX_ROWS
            ? `<div class="mb-3 p-2 bg-amber-50 text-amber-700 rounded text-sm">تم عرض أول ${MAX_ROWS} نتيجة فقط — ضيّق البحث (رقم الموافقة أو التاريخ).</div>` : '';

        container.innerHTML = `
            ${capped}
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
                        ${purchaseRows.map((p, i) => `
                            <tr class="border-b hover:bg-gray-50">
                                <td class="p-3">${esc(p.approvals?.patients?.name || '-')}</td>
                                <td class="p-3">${esc(p.approvals?.patients?.national_id || '-')}</td>
                                <td class="p-3 font-mono">${esc(p.approvals?.approval_number || '-')}</td>
                                <td class="p-3">${esc(p.custom_item_name || p.service_items_backup?.item_name || '-')}${p.custom_item_name ? ' <span class="text-xs text-amber-700">(صنف آخر)</span>' : ''}${p.stay_from && p.stay_to ? `<div class="text-xs text-green-700">إقامة: ${esc(p.stay_from)} ← ${esc(p.stay_to)}</div>` : ''}</td>
                                <td class="p-3">${esc(p.quantity)}${p.stay_from ? ' يوم' : ''}</td>
                                <td class="p-3">${fmt(p.unit_price)}</td>
                                <td class="p-3">${fmt(round2(num(p.quantity) * num(p.unit_price)))} ج.م</td>
                                <td class="p-3">${esc(p.service_date || '-')}</td>
                                <td class="p-3">
                                    ${canDo
                                        ? `<button data-idx="${i}" onclick="openRefundModal(${i})" class="bg-red-500 text-white px-3 py-1 rounded text-xs hover:bg-red-600 transition">استرجاع</button>`
                                        : '-'}
                                </td>
                            </tr>
                        `).join('')}
                    </tbody>
                </table>
            </div>
        `;
    }

    // Accepts the row index (new) or a purchase object (kept for any external caller)
    function openRefundModal(ref) {
        if (!canRefund()) {
            if (window.showToast) window.showToast('غير مصرح لك بتسجيل المرتجعات', 'error');
            return;
        }
        const purchase = (typeof ref === 'number') ? purchaseRows[ref] : ref;
        if (!purchase) return;
        currentRefundPurchase = purchase;

        const claimNote = purchase.claim_id
            ? '<div class="mt-2 p-2 bg-amber-50 text-amber-700 rounded text-xs">تنبيه: هذه العملية ضمن مطالبة مالية، وسيتم تعليم المطالبة كمعدّلة.</div>' : '';

        document.getElementById('refundPurchaseDetails').innerHTML = `
            <div class="space-y-2">
                <div><strong>المريض:</strong> ${esc(purchase.approvals?.patients?.name)}</div>
                <div><strong>الرقم القومي:</strong> ${esc(purchase.approvals?.patients?.national_id || '-')}</div>
                <div><strong>رقم الموافقة:</strong> ${esc(purchase.approvals?.approval_number)}</div>
                <div><strong>الصنف:</strong> ${esc(purchase.custom_item_name || purchase.service_items_backup?.item_name)}${purchase.custom_item_name ? ' (صنف آخر)' : ''}</div>
                ${purchase.stay_from && purchase.stay_to ? `<div><strong>فترة الإقامة:</strong> ${esc(purchase.stay_from)} ← ${esc(purchase.stay_to)}</div>` : ''}
                <div><strong>الكمية:</strong> ${esc(purchase.quantity)}${purchase.stay_from ? ' يوم' : ''}</div>
                <div><strong>السعر:</strong> ${fmt(purchase.unit_price)} ج.م</div>
                <div><strong>الإجمالي:</strong> ${fmt(round2(num(purchase.quantity) * num(purchase.unit_price)))} ج.م</div>
                <div><strong>تاريخ الخدمة:</strong> ${esc(purchase.service_date)}</div>
            </div>${claimNote}
        `;

        document.getElementById('refundReason').value = '';
        document.getElementById('refundOtherReason').value = '';
        document.getElementById('refundNotes').value = '';
        document.getElementById('otherReasonDiv').classList.add('hidden');

        const modal = document.getElementById('refundModal');
        modal.classList.remove('hidden');
        modal.classList.add('flex');
    }

    function toggleOtherReason() {
        const reason = document.getElementById('refundReason').value;
        document.getElementById('otherReasonDiv').classList.toggle('hidden', reason !== 'other');
    }

    async function confirmRefund() {
        if (_refunding) return;
        const reason = document.getElementById('refundReason').value;
        const otherReason = document.getElementById('refundOtherReason').value.trim();
        const notes = document.getElementById('refundNotes').value.trim();
        const toast = (m, t) => { if (window.showToast) window.showToast(m, t); };

        if (!canRefund()) return toast('غير مصرح لك بتسجيل المرتجعات', 'error');
        if (!reason) return toast('الرجاء اختيار سبب الارتجاع', 'error');
        if (reason === 'other' && !otherReason) return toast('الرجاء توضيح سبب الارتجاع', 'error');

        const purchase = currentRefundPurchase;               // keep a local copy: the modal can close while awaiting
        if (!purchase) return toast('حدث خطأ، يرجى المحاولة مرة أخرى', 'error');

        _refunding = true;
        const btn = document.getElementById('refundConfirmBtn');
        if (btn) btn.disabled = true;

        const headers = { ...getHeaders(), Prefer: 'return=representation' };
        const nowIso = new Date().toISOString();
        let refundId = null;

        try {
            // 1) refund record
            const refundResponse = await axios.post(
                `${SUPABASE_URL}/rest/v1/purchase_refunds`,
                {
                    purchase_id: purchase.id,
                    refund_reason: reason === 'other' ? otherReason : reason,
                    refund_reason_other: reason === 'other' ? otherReason : null,
                    refunded_by: userId(),
                    original_quantity: purchase.quantity,
                    original_unit_price: purchase.unit_price,
                    original_total: round2(num(purchase.quantity) * num(purchase.unit_price)),
                    notes: notes || null,
                    refunded_at: nowIso
                },
                { headers }
            );
            const rd = refundResponse.data;
            refundId = Array.isArray(rd) ? rd[0]?.id : rd?.id;

            // 2) flag the purchase — only if it is STILL un-refunded (two users / double click)
            const upd = await axios.patch(
                `${SUPABASE_URL}/rest/v1/purchases?id=eq.${encodeURIComponent(purchase.id)}&is_refunded=neq.true`,
                { is_refunded: true, refund_id: refundId || null, refunded_at: nowIso, claim_status: 'refunded' },
                { headers }
            );
            if (!(upd.data || []).length) {
                throw Object.assign(new Error('تم استرجاع هذه العملية بالفعل بواسطة مستخدم آخر'), { _already: true });
            }

            // 3) claim bookkeeping: only an open ('claimed') claim becomes 'modified';
            //    a closed/approved claim is never silently re-opened from here
            if (purchase.claim_id) {
                try {
                    await axios.patch(
                        `${SUPABASE_URL}/rest/v1/financial_claims?id=eq.${encodeURIComponent(purchase.claim_id)}&status=eq.claimed`,
                        { status: 'modified' },
                        { headers: { ...headers, Prefer: 'return=minimal' } }
                    );
                } catch (ce) {
                    console.error('Refund saved but claim flag failed', ce);
                    toast('تم الارتجاع لكن تعذّر تعليم المطالبة كمعدّلة — راجعها يدوياً', 'warning');
                }
            }

            toast('تم تسجيل العملية بنجاح', 'success');
            closeRefundModal();

            selectedRefundPatientId = null;
            selectedRefundLabel = '';
            document.getElementById('refundPatientSearch').value = '';
            purchaseRows = [];
            document.getElementById('refundResults').innerHTML = '<div class="text-center text-gray-400 py-8">ابحث عن عملية صرف لاسترجاعها</div>';

        } catch(e) {
            console.error('Refund error:', e);
            // undo the refund record so there is never a refund row for a purchase that stayed active
            if (refundId) {
                try {
                    await axios.delete(`${SUPABASE_URL}/rest/v1/purchase_refunds?id=eq.${encodeURIComponent(refundId)}`,
                        { headers: { ...getHeaders(), Prefer: 'return=minimal' } });
                } catch (re) { console.error('refund rollback failed', re); }
            }
            toast(e._already ? e.message : ('خطأ في معالجة الاسترجاع: ' + esc(errMsg(e) || '')), 'error');
        } finally {
            _refunding = false;
            if (btn) btn.disabled = false;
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

    // Delegated click handler for the patient dropdown (no inline JS built from patient data)
    function setupClickListeners() {
        document.addEventListener('click', function(e) {
            const item = e.target.closest && e.target.closest('.refund-patient-item');
            if (item) {
                selectRefundPatient(item.dataset.id, item.dataset.name, item.dataset.nid);
                return;
            }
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

            window.searchPatientsForRefund = searchPatientsForRefund;
            window.selectRefundPatient = selectRefundPatient;
            window.searchPurchasesForRefund = searchPurchasesForRefund;
            window.openRefundModal = openRefundModal;
            window.confirmRefund = confirmRefund;
            window.closeRefundModal = closeRefundModal;
            window.toggleOtherReason = toggleOtherReason;

            setupClickListeners();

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
