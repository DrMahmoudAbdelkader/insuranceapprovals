/**
 * HIS Prescription Import + Embedded Revenue Support
 *
 * Depends on:
 *   physician-prescription.js (window.rxAddRow, window.rxSelectItem, ...)
 *   axios, window.getHeaders(), window.showToast()
 *
 * The HIS endpoint is intentionally configurable because the browser must call
 * a same-origin proxy or a deployed prescription API, not the CMIS server
 * directly when CORS/authentication prevents direct browser requests.
 */
(function () {
    'use strict';

    const SUPABASE_URL = 'https://rwvxhoubyztyeeyhamrn.supabase.co';
    const ITEM_TABLE = window.PRESCRIPTION_ITEM_TABLE || 'service_items';
    const HIS_API_BASE = window.PRESCRIPTION_HIS_API_BASE || `${SUPABASE_URL}/functions/v1/import-his-prescription`;
    // The live service_items schema contains only his_code for HIS mapping.
    const MAPPING_COLUMNS = ['his_code'];
    const SERVICE_TYPE_LABELS = {
        LAB: 'تحليل دم',
        RAD: 'أشعة',
        MEDICATION: 'دواء',
    };

    let importedItems = [];
    let lastImport = null;

    function headers() {
        return window.getHeaders ? window.getHeaders() : {};
    }

    function toast(message, type = 'info') {
        if (window.showToast) window.showToast(message, type);
        else console.log(`[${type}] ${message}`);
    }

    function escapeHtml(value) {
        return String(value ?? '').replace(/[&<>"']/g, ch => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        }[ch]));
    }

    function createImportPanel() {
        const section = document.getElementById('prescriptionSection');
        if (!section || document.getElementById('rxHisImportPanel')) return;

        const panel = document.createElement('div');
        panel.id = 'rxHisImportPanel';
        panel.className = 'bg-blue-50 border border-blue-200 rounded-xl p-4 mb-6';
        panel.innerHTML = `
            <div class="flex items-center justify-between gap-3 mb-3">
                <div>
                    <h3 class="font-semibold text-blue-800">استيراد وصفة زيارة اليوم من HIS</h3>
                    <p class="text-xs text-blue-700 mt-1">أدخل رقم تعريف المريض ثم استخرج التحاليل والأشعة والأدوية الخاصة بتاريخ الزيارة المحدد.</p>
                </div>
                <span id="rxHisImportStatus" class="text-xs text-gray-500"></span>
            </div>
            <div class="grid md:grid-cols-3 gap-3">
                <input id="rxHisMr" type="text" class="p-2 border rounded-lg" placeholder="رقم تعريف المريض / MR">
                <input id="rxHisDate" type="date" class="p-2 border rounded-lg">
                <button id="rxHisImportBtn" class="bg-blue-600 text-white px-4 py-2 rounded-lg hover:bg-blue-700">
                    <i class="ri-download-cloud-line"></i> استخراج الوصفة
                </button>
            </div>
            <div id="rxHisImportSummary" class="mt-3"></div>
            <div id="rxHisUnmapped" class="mt-3"></div>
        `;
        const heading = section.querySelector('h2')?.parentElement;
        if (heading) heading.after(panel); else section.prepend(panel);

        const date = document.getElementById('rxHisDate');
        if (date && !date.value) date.value = document.getElementById('rxOrderDate')?.value || new Date().toISOString().slice(0, 10);
        document.getElementById('rxHisImportBtn').addEventListener('click', importPrescription);
    }

    async function fetchHIS(mr, date) {
        const url = HIS_API_BASE.replace(/\/$/, '');
        // Explicitly request the ApprovalTracking path — it's the one that
        // recomputes quantity as (Total amount / Price) / UOMConversionFactor
        // instead of trusting the HIS's own (unreliable) "Total Quantity"
        // cell. Sending this here means the correct source no longer depends
        // on a HIS_SOURCE env var being set correctly on the edge function.
        const response = await axios.post(url, { mr, date, source: 'approval_tracking' }, {
            headers: { ...headers(), 'Content-Type': 'application/json' },
            timeout: 120000,
        });
        return response.data;
    }

    async function findMappedServiceItem(hisCode) {
        const encoded = encodeURIComponent(hisCode);
        for (const column of MAPPING_COLUMNS) {
            try {
                const url = `${SUPABASE_URL}/rest/v1/${ITEM_TABLE}?select=id,item_name,public_price,cost_percentage,type_id,type_name,${column}&${column}=eq.${encoded}&is_active=eq.true&limit=2`;
                const response = await axios.get(url, { headers: headers() });
                const row = response.data?.[0];
                if (row) return { ...row, his_code: row[column] || hisCode };
            } catch (error) {
                console.error('service_items lookup failed', {
                    hisCode,
                    table: ITEM_TABLE,
                    status: error?.response?.status,
                    response: error?.response?.data,
                    url: error?.config?.url,
                    headers: headers(),
                });
            }
        }
        return null;
    }

    async function mapItems(items) {
        const mapped = [];
        const unmapped = [];
        for (const source of items || []) {
            const item = await findMappedServiceItem(source.his_item_code);
            if (!item) {
                unmapped.push(source);
                continue;
            }
            const localPrice = Number(item.public_price);
            if (!Number.isFinite(localPrice) || localPrice <= 0) {
                unmapped.push({
                    ...source,
                    _price_missing: true,
                    service_item_id: Number(item.id),
                    local_item_name: item.item_name,
                    local_type_id: item.type_id,
                });
                continue;
            }
            mapped.push({
                ...source,
                service_item_id: Number(item.id),
                local_item_name: item.item_name,
                local_price: localPrice,
                local_cost_percentage: item.cost_percentage == null ? null : Number(item.cost_percentage),
                local_type_id: item.type_id,
                local_type_name: item.type_name || SERVICE_TYPE_LABELS[source.service_type] || source.service_type,
            });
        }
        return { mapped, unmapped };
    }

    function renderSummary(result, mapped, unmapped) {
        const counts = result.counts || {};
        const summary = document.getElementById('rxHisImportSummary');
        summary.innerHTML = `
            <div class="grid grid-cols-2 md:grid-cols-5 gap-2 text-xs">
                <span class="bg-white border rounded p-2">LAB: <strong>${counts.LAB || 0}</strong></span>
                <span class="bg-white border rounded p-2">RAD: <strong>${counts.RAD || 0}</strong></span>
                <span class="bg-white border rounded p-2">Medication: <strong>${counts.MEDICATION || 0}</strong></span>
                <span class="bg-emerald-50 border border-emerald-200 rounded p-2">Mapped: <strong>${mapped.length}</strong></span>
                <span class="bg-red-50 border border-red-200 rounded p-2">Unmapped: <strong>${unmapped.length}</strong></span>
            </div>`;
        const unmappedEl = document.getElementById('rxHisUnmapped');
        if (unmapped.length) {
            unmappedEl.innerHTML = `<div class="bg-red-50 border border-red-200 rounded-lg p-3 text-sm text-red-800">
                <strong>لم يتم العثور على هذه الأكواد في جدول الأصناف المحلي:</strong>
                <div class="mt-2">${unmapped.map(x => `<span class="inline-block bg-white border rounded px-2 py-1 m-1"><b>${escapeHtml(x.his_item_code)}</b> — ${escapeHtml(x.his_item_name)}</span>`).join('')}</div>
                <div class="text-xs mt-2">لن يتم إدراج الأصناف غير المربوطة تلقائياً.</div>
            </div>`;
        } else unmappedEl.innerHTML = '';
    }

    async function resolveLocalPatient(mr, sourcePatient) {
        const h = headers();
        const fields = 'id,name,national_id,patient_file_number,mr_code,financial_state';
        const byMr = String(mr || sourcePatient?.mr_code || sourcePatient?.MR || '').trim();
        // See the casing note in importPrescription(): the HIS edge function
        // returns raw PascalCase fields for `patient`, so national_id alone
        // silently matched nothing before this fix.
        const byNationalId = String(
            sourcePatient?.national_id ?? sourcePatient?.NationalID ?? sourcePatient?.NationalId
            ?? sourcePatient?.nationalId ?? sourcePatient?.NationalSecurityNumber ?? ''
        ).trim();
        let mrRows = [];
        let nationalRows = [];
        try {
            if (byMr) {
                const r = await axios.get(`${SUPABASE_URL}/rest/v1/patients?select=${fields}&mr_code=eq.${encodeURIComponent(byMr)}&limit=2`, { headers: h });
                mrRows = r.data || [];
            }
            if (byNationalId) {
                const r = await axios.get(`${SUPABASE_URL}/rest/v1/patients?select=${fields}&national_id=eq.${encodeURIComponent(byNationalId)}&limit=2`, { headers: h });
                nationalRows = r.data || [];
            }
        } catch (error) {
            throw new Error('تعذر البحث عن المريض في جدول المرضى المحلي');
        }
        if (mrRows.length > 1 || nationalRows.length > 1) {
            throw new Error('تعارض: يوجد أكثر من سجل محلي لنفس MR أو الرقم القومي');
        }
        const mrPatient = mrRows[0] || null;
        const nationalPatient = nationalRows[0] || null;
        if (mrPatient && nationalPatient && String(mrPatient.id) !== String(nationalPatient.id)) {
            throw new Error('تعارض هوية: MR والرقم القومي يشيران إلى مريضين مختلفين');
        }
        const patient = mrPatient || nationalPatient || (sourcePatient?.id ? sourcePatient : null);
        if (!patient) {
            throw new Error('لم يتم العثور على المريض في جدول patients باستخدام MR أو الرقم القومي');
        }
        return patient;
    }

    async function findLocalTypeId(serviceType) {
        const aliases = {
            LAB: ['LAB', 'Lab Investigation', 'تحليل دم', 'تحاليل'],
            RAD: ['RAD', 'Radiology', 'أشعة'],
            MEDICATION: ['MEDICATION', 'Medication', 'دواء', 'صيدلية'],
        };
        const wanted = aliases[String(serviceType || '').toUpperCase()] || [String(serviceType || '')];
        const response = await axios.get(`${SUPABASE_URL}/rest/v1/service_types?select=id,type_name&is_active=eq.true&limit=100`, { headers: headers() });
        const rows = response.data || [];
        const match = rows.find(row => wanted.some(alias => String(row.type_name || '').toLowerCase().includes(String(alias).toLowerCase())));
        if (!match) throw new Error(`لم يتم العثور على فئة خدمة محلية لنوع ${serviceType}`);
        return Number(match.id);
    }

    async function approveUnmappedItem(button) {
        const box = button.closest('[data-unmapped-code]');
        const code = box?.dataset.unmappedCode;
        const source = (lastImport?.unmapped || []).find(x => String(x.his_item_code) === String(code));
        if (!source) return;
        const price = Number(box.querySelector('[data-unmapped-price]')?.value || 0);
        const costText = box.querySelector('[data-unmapped-cost]')?.value?.trim() || '';
        const cost = costText === '' ? null : Number(costText);
        if (!Number.isFinite(price) || price <= 0) return toast('يجب إدخال سعر بيع عام أكبر من صفر قبل اعتماد الصنف', 'error');
        if (cost !== null && (!Number.isFinite(cost) || cost < 0)) return toast('قيمة التكلفة يجب أن تكون رقماً غير سالب', 'error');
        button.disabled = true;
        try {
            let itemId;
            if (source._price_missing && source.service_item_id) {
                const res = await axios.patch(`${SUPABASE_URL}/rest/v1/service_items?id=eq.${encodeURIComponent(source.service_item_id)}`, { public_price: price, cost_percentage: cost }, { headers: headers() });
                itemId = source.service_item_id;
            } else {
                const typeId = await findLocalTypeId(source.service_type);
                const payload = { type_id: typeId, item_name: source.his_item_name, is_active: true, public_price: price, cost_percentage: cost, his_code: source.his_item_code };
                const res = await axios.post(`${SUPABASE_URL}/rest/v1/service_items`, payload, { headers: { ...headers(), Prefer: 'return=representation' } });
                const created = res.data?.[0] || res.data;
                if (!created?.id) throw new Error('لم تتم إعادة الصنف الجديد من Supabase');
                itemId = created.id;
                source.local_type_id = typeId;
            }
            source.local_item_id = itemId;
            // The item is now a real row in service_items (inserted/updated
            // above) — it will match by his_code on every future import.
            // Also drop it from the in-memory dropdown cache in
            // physician-prescription.js so it's searchable immediately
            // without a full page reload.
            if (window.rxInvalidateItemsCache) {
                window.rxInvalidateItemsCache(source.local_type_id);
            }
            try {
                await axios.patch(`${SUPABASE_URL}/rest/v1/prescription_import_unmapped_items?his_code=eq.${encodeURIComponent(source.his_item_code)}&source_mr=eq.${encodeURIComponent(lastImport?.source_mr || '')}&source_date=eq.${encodeURIComponent(lastImport?.source_date || '')}`, {
                    status: 'approved', local_service_item_id: itemId, approved_at: new Date().toISOString(), approved_by: window.currentUser?.user?.id || null
                }, { headers: headers() });
            } catch (auditError) {
                console.warn('Unmapped audit approval update failed', auditError?.response?.data || auditError);
            }
            box.classList.add('opacity-60');
            box.querySelector('[data-unmapped-approve]')?.remove();
            box.insertAdjacentHTML('beforeend', '<span class="text-emerald-700 text-xs">تم اعتماد الصنف. أعد الاستخراج لتحميل الوصفة كاملة.</span>');
            toast('تمت إضافة الصنف إلى جدول الأصناف المحلي. أعد استخراج الوصفة.', 'success');
        } catch (error) {
            button.disabled = false;
            console.error('Unmapped item onboarding failed', error?.response?.data || error);
            toast(error.response?.data?.message || 'تعذر إضافة الصنف. تحقق من صلاحية INSERT وقيود his_code.', 'error');
        }
    }

    function renderUnmappedApproval(unmapped, mr, date) {
        const el = document.getElementById('rxHisUnmapped');
        if (!el || !unmapped.length) return;
        lastImport = { ...(lastImport || {}), unmapped, source_mr: mr, source_date: date };
        el.innerHTML += `<div class="mt-3 bg-amber-50 border border-amber-300 rounded-lg p-3 text-sm">
                <strong>اعتماد الأصناف غير المربوطة أو ناقصة السعر</strong>
            <p class="text-xs mt-1">لن يتم إنشاء الوصفة حتى يعتمد المستخدم كل صنف غير مربوط أو كل صنف سعره صفر/مفقود. أدخل السعر العام إلزامياً؛ ونسبة التكلفة اختيارية.</p>
            ${unmapped.map(item => `<div class="grid md:grid-cols-5 gap-2 items-center bg-white border rounded p-2 mt-2" data-unmapped-code="${escapeHtml(item.his_item_code)}">
                <span class="md:col-span-2"><b>${escapeHtml(item.his_item_code)}</b> — ${escapeHtml(item.his_item_name)}</span>
                <input data-unmapped-price type="number" min="0.01" step="0.01" class="p-2 border rounded" placeholder="السعر العام *">
                <input data-unmapped-cost type="number" min="0" step="0.001" class="p-2 border rounded" placeholder="نسبة التكلفة اختياري">
                <button data-unmapped-approve class="bg-amber-600 text-white rounded px-3 py-2">اعتماد وإضافة</button>
            </div>`).join('')}</div>`;
        el.querySelectorAll('[data-unmapped-approve]').forEach(btn => btn.addEventListener('click', () => approveUnmappedItem(btn)));
    }

    async function populateExistingDraft(mapped, patient, date) {
        // Reuse the existing prescription UI and its validation path.
        const localPatient = await resolveLocalPatient(document.getElementById('rxHisMr')?.value.trim(), patient);
        if (!localPatient) throw new Error('لم يتم العثور على المريض في جدول patients المحلي');
        lastImport = { ...(lastImport || {}), patient: localPatient, patientId: localPatient.id };
        window._rxPatientResults = [localPatient];
        if (window.rxSelectPatient) window.rxSelectPatient(0);
        const dateEl = document.getElementById('rxOrderDate');
        if (dateEl) dateEl.value = date;
        const body = document.getElementById('rxItemsBody');
        if (body && body.children.length && window.rxReset) {
            // Preserve patient/date after reset, because reset clears the draft.
            const mr = document.getElementById('rxHisMr')?.value || '';
            window.rxReset();
            document.getElementById('rxHisMr').value = mr;
            window._rxPatientResults = [localPatient];
            if (window.rxSelectPatient) window.rxSelectPatient(0);
            if (dateEl) dateEl.value = date;
        }
        for (const item of mapped) {
            if (!window.rxAddRow || !window.rxSelectItem) throw new Error('Prescription UI is not ready');
            await window.rxAddRow();
            const rows = [...document.querySelectorAll('#rxItemsBody > tr')];
            const row = rows[rows.length - 1];
            const rid = row?.id?.replace('rxRow_', '');
            if (!rid) throw new Error('Could not identify imported prescription row');
            const category = row.querySelector('select');
            if (category && item.local_type_id) category.value = String(item.local_type_id);
            // Pass the resolved category/service label through so the saved
            // order item carries a real service_type. Without this, RCM's
            // per-category revenue-coverage check has nothing to group on.
            window.rxSelectItem(rid, String(item.service_item_id), item.local_item_name,
                item.local_price, item.local_cost_percentage == null ? '' : item.local_cost_percentage,
                item.local_type_name || SERVICE_TYPE_LABELS[item.service_type] || item.service_type || '');
            const qty = document.getElementById(`rxQty_${rid}`);
            if (qty) qty.value = String(item.quantity || 1);
            if (window.rxCalcRow) window.rxCalcRow(rid);
        }
    }

    // Which service-type groups already have a saved revenue_entries row,
    // per prescription order number. Populated from checkRevenueMatch()'s
    // own query results (source of truth = the database) and updated live
    // by the 'revenue:entry-saved' listener below. This is what makes each
    // group a graceful step: once a group is saved it locks, so the same
    // service type can't accidentally be double-submitted, and the operator
    // can see at a glance which groups are still outstanding.
    const submittedGroupsByOrder = {};

    function lockGroupRow(label) {
        const row = document.querySelector(`#rxEmbeddedRevenue [data-rx-group="${CSS.escape(label)}"]`);
        if (!row || row.dataset.locked === '1') return;
        row.dataset.locked = '1';
        row.classList.add('bg-emerald-50', 'border-emerald-300');
        row.querySelectorAll('input').forEach(el => { el.disabled = true; });
        const btn = row.querySelector('[data-rx-revenue-save]');
        if (btn) {
            btn.disabled = true;
            btn.classList.remove('bg-teal-600', 'hover:bg-teal-700');
            btn.classList.add('bg-emerald-600', 'cursor-not-allowed');
            btn.innerHTML = '<i class="ri-check-line"></i> تم تسجيل الإيراد';
        }
    }

    // Reconciles the UI lock-state for every group against what
    // checkRevenueMatch() just fetched from revenue_entries, so re-opening
    // Step 2 (e.g. after navigating back) correctly shows which groups are
    // already done, not just groups saved in this browser session.
    function markSubmittedGroupsFromRows(rows) {
        const orderNumber = lastImport?.orderNumber;
        if (!orderNumber) return;
        const set = submittedGroupsByOrder[orderNumber] || (submittedGroupsByOrder[orderNumber] = new Set());
        (rows || []).forEach(r => {
            const label = String(r.service_type || '').trim();
            if (!label) return;
            set.add(label);
            lockGroupRow(label);
        });
    }

    function renderEmbeddedRevenue(mapped, orderDate) {
        const groups = {};
        mapped.forEach(item => {
            const label = revenueGroupFor(item);
            // HIS-imported rows use local_price; manually-saved order items
            // (event.detail.items from rx:prescription-saved) use public_price.
            const unitPrice = item.local_price != null ? Number(item.local_price) : Number(item.public_price || 0);
            groups[label] = (groups[label] || 0) + Number(item.quantity || 0) * unitPrice;
        });
        // Step 2's slot lives in physician-prescription.js's wizard markup.
        const slot = document.getElementById('rxEmbeddedRevenueSlot');
        if (!slot || !Object.keys(groups).length) return;

        const orderNumber = lastImport?.orderNumber || '';
        const patientId = lastImport?.patientId;
        const patient = lastImport?.patient || {};
        const alreadyDone = submittedGroupsByOrder[orderNumber] || new Set();

        slot.innerHTML = `
            <div id="rxEmbeddedRevenue" class="bg-white border border-teal-200 rounded-lg p-3">
                <div class="flex justify-between items-center">
                    <h4 class="font-semibold text-teal-800">إيرادات الخدمات المستوردة</h4>
                    <span class="text-xs text-gray-500">يتم حفظها في revenue_entries</span>
                </div>
                <p class="text-xs text-gray-600 mt-1">راجع قيمة كل نوع خدمة وسجّل الإيراد قبل طلب التفويض المالي. رقم الوصفة <strong>${escapeHtml(orderNumber)}</strong> تم تعبئته تلقائياً في حقل رقم الوصفة بنموذج الإيرادات (وليس في رقم القرار). كل نوع خدمة يُسجَّل كقيد إيراد منفصل — بعد تسجيله يُقفل الصف تلقائياً لمنع التكرار.</p>
                <div class="mt-3 space-y-2">${Object.entries(groups).map(([label, total]) => `
                    <div class="grid grid-cols-1 md:grid-cols-4 gap-2 items-center border rounded p-2" data-rx-group="${escapeHtml(label)}">
                        <strong>${escapeHtml(label)}</strong>
                        <input type="date" class="p-2 border rounded" data-rx-revenue-date value="${escapeHtml(orderDate)}">
                        <input type="number" min="0" step="0.01" class="p-2 border rounded" data-rx-revenue-value="${escapeHtml(label)}" value="${total.toFixed(2)}">
                        <button class="bg-teal-600 text-white rounded px-3 py-2" data-rx-revenue-save="${escapeHtml(label)}">تسجيل الإيراد</button>
                    </div>`).join('')}</div>
            </div>`;
        slot.querySelectorAll('[data-rx-revenue-save]').forEach(btn => btn.addEventListener('click', () => {
            const label = btn.dataset.rxRevenueSave;
            const row = btn.closest('[data-rx-group]');
            const value = Number(row.querySelector(`[data-rx-revenue-value="${CSS.escape(label)}"]`)?.value || 0);
            const date = row.querySelector('[data-rx-revenue-date]')?.value || orderDate;
            if (window.rxCreateRevenueEntry) window.rxCreateRevenueEntry({ serviceTypeLabel: label, value, revenueDate: date, items: mapped });
            else toast('تم تجهيز قيمة الإيراد. سيتم ربط الحفظ بجدول revenue_entries في خطوة التكامل.', 'info');
            // The authoritative lock comes from the 'revenue:entry-saved'
            // event dispatched by revenue.js once the row is actually
            // persisted (see the window listener below). This re-check is
            // just a safety net in case that event is ever missed.
            setTimeout(() => { if (window.rxCheckRevenueMatch) window.rxCheckRevenueMatch(); }, 1200);
        }));
        // Re-apply any groups already known to be saved (e.g. the operator
        // navigated back to Step 1 and re-generated this panel).
        alreadyDone.forEach(label => lockGroupRow(label));

        // Auto-populate the prescription/order number (and patient) into the
        // shared revenue form fields as soon as the revenue step appears,
        // rather than waiting for the first per-group "تسجيل الإيراد" click.
        // This is what lets the authorization step later match revenue_entries
        // back to this prescription by its dedicated prescription-number
        // field (economy_prescription_number) — decree_number is left alone.
        if (orderNumber && patientId) {
            const patientIdField = document.getElementById('revenuePatientId');
            if (patientIdField) patientIdField.value = patientId;
            let prescriptionRef = document.getElementById('revenueEconomyPrescriptionNumber');
            if (!prescriptionRef) {
                prescriptionRef = document.createElement('input');
                prescriptionRef.type = 'hidden';
                prescriptionRef.id = 'revenueEconomyPrescriptionNumber';
                document.getElementById('revenueSection')?.appendChild(prescriptionRef);
            }
            prescriptionRef.value = String(orderNumber);
            document.getElementById('revenueEconomyPrescriptionNumberBox')?.classList.remove('hidden');
            const search = document.getElementById('revenuePatientSearch');
            if (search) search.value = `${patient.name || patientId} (${patient.national_id || ''})`;
        }

        if (window.rxCheckRevenueMatch) window.rxCheckRevenueMatch();
    }

    // Fired by revenue.js immediately after a revenue_entries row is
    // actually persisted (see the matching dispatch added in
    // _doSaveRevenueEntry). This is the authoritative signal that locks a
    // group's row here — much more reliable than the setTimeout fallback
    // above, since it fires exactly once and only on real success.
    window.addEventListener('revenue:entry-saved', event => {
        const detail = event.detail || {};
        const orderNumber = lastImport?.orderNumber;
        if (!orderNumber || String(detail.economyPrescriptionNumber || '') !== String(orderNumber)) return;
        const label = String(detail.serviceType || '').trim();
        if (!label) return;
        const set = submittedGroupsByOrder[orderNumber] || (submittedGroupsByOrder[orderNumber] = new Set());
        set.add(label);
        lockGroupRow(label);
        if (window.rxCheckRevenueMatch) window.rxCheckRevenueMatch();
    });

    // ─────────────────────────────────────────────
    // REVENUE ↔ PRESCRIPTION MATCHING
    //
    // "Matching by prescription number": revenue_entries rows created for
    // this order all carry economy_prescription_number = the prescription's
    // order_number (set in renderEmbeddedRevenue / rxCreateRevenueEntry —
    // decree_number is left untouched, see the FIX notes above). This
    // queries those rows back and checks their total against the
    // prescription's own total_value — this is the gate for unlocking
    // Step 3 (Authorization).
    //
    // FIX: previously filtered on decree_number (which we no longer ever
    // populate for prescription-originated entries) and selected a
    // non-existent "value" column instead of the real "total_value" column
    // — so this check could never succeed even when every entry was saved
    // correctly. Both are corrected below, and now stay consistent with
    // rcmCheckRevenueCoverage() in rcm-authorization.js, which uses the
    // same economy_prescription_number linkage.
    // ─────────────────────────────────────────────
    async function checkRevenueMatch() {
        const orderNumber = lastImport?.orderNumber;
        const expectedTotal = Number(lastImport?.totalValue ?? lastImport?.total_value ?? 0);
        const statusEl = document.getElementById('rxRevenueMatchStatus');
        const nextBtn = document.getElementById('rxToAuthorizationBtn');
        if (!orderNumber) return;

        if (statusEl) statusEl.innerHTML = '<span class="text-gray-500">جارٍ التحقق من الإيرادات المسجلة...</span>';

        try {
            const res = await axios.get(
                `${SUPABASE_URL}/rest/v1/revenue_entries?select=id,service_type,total_value,department_id,sub_department_id&economy_prescription_number=eq.${encodeURIComponent(orderNumber)}`,
                { headers: headers() }
            );
            // FIX: a cross-revenue submission (main dept ≠ providing dept)
            // writes TWO rows per group under the same economy_prescription_number
            // — a real "direct" row and a tracking-only "cross" row carrying the
            // same total_value again (see the CROSS-REVENUE FLOW block in
            // revenue.js's _doSaveRevenueEntry). Summing both here double-counts
            // every cross-revenue group. Only rows where department_id equals
            // sub_department_id are real, collected revenue — this mirrors
            // rcmCheckRevenueCoverage() in rcm-authorization.js exactly, which
            // must stay in sync with this filter or the two checks could
            // disagree about whether a prescription is actually fully paid.
            const allRows = res.data || [];
            const rows = allRows.filter(r =>
                r.department_id == null || r.sub_department_id == null ||
                String(r.department_id) === String(r.sub_department_id)
            );
            markSubmittedGroupsFromRows(rows);
            const submittedTotal = rows.reduce((s, r) => s + Number(r.total_value || 0), 0);
            const diff = Math.round((expectedTotal - submittedTotal) * 100) / 100;
            const matches = Math.abs(diff) < 0.01 && rows.length > 0;

            if (statusEl) {
                statusEl.innerHTML = matches
                    ? `<span class="text-emerald-700">✓ الإيرادات المسجلة (${submittedTotal.toFixed(2)} ج.م) مطابقة لقيمة الوصفة (${expectedTotal.toFixed(2)} ج.م).</span>`
                    : `<span class="text-amber-700">⚠ الإيرادات المسجلة حتى الآن: ${submittedTotal.toFixed(2)} ج.م من إجمالي ${expectedTotal.toFixed(2)} ج.م (الفرق ${diff.toFixed(2)} ج.م). سجّل كل الأنواع قبل المتابعة.</span>`;
            }
            if (nextBtn) nextBtn.disabled = !matches;
        } catch (error) {
            console.error('Revenue match check failed:', error);
            if (statusEl) statusEl.innerHTML = '<span class="text-red-600">تعذر التحقق من الإيرادات المسجلة.</span>';
            if (nextBtn) nextBtn.disabled = true;
        }
    }
    window.rxCheckRevenueMatch = checkRevenueMatch;

    window.addEventListener('rx:wizard-step-changed', event => {
        if (event.detail?.step === 'revenue') checkRevenueMatch();
        if (event.detail?.step === 'authorization' && lastImport?.orderNumber) {
            // Hand off to whatever authorization/RCM module is on the page
            // (not part of this file) — it can listen for this event the
            // same way this file listens for 'rx:prescription-saved'.
            window.dispatchEvent(new CustomEvent('rx:ready-for-authorization', {
                detail: {
                    orderId: lastImport.orderId,
                    orderNumber: lastImport.orderNumber,
                    patientId: lastImport.patientId,
                    totalValue: Number(lastImport.totalValue ?? lastImport.total_value ?? 0),
                }
            }));
        }
    });

    // FIX: this previously mapped LAB → 'تحاليل', a label that does not
    // exist as an option in the Revenue module's #revenueServiceType select
    // (the real option value is 'تحليل دم'). That meant the dropdown lookup
    // in rxCreateRevenueEntry could never find a matching <option>, so LAB
    // revenue rows were saved with no service_type at all. Target strings
    // here must be the EXACT <option value> text from revenue.js's
    // SERVICE_TYPES list: 'دواء', 'أشعة', 'تحليل دم'.
    function serviceLabelToRevenueType(label) {
        if (label === 'دواء' || label === 'Medication' || label === 'MEDICATION') return 'دواء';
        if (label === 'أشعة' || label === 'RAD') return 'أشعة';
        if (label === 'تحليل دم' || label === 'LAB') return 'تحليل دم';
        return label;
    }

    // Mirrors rcm-authorization.js's rcmRevenueGroup() EXACTLY. The revenue
    // entries created here (at import/save time) must land in the same
    // buckets RCM re-derives from prescription_order_items at authorization
    // time (rcmCheckRevenueCoverage), or the coverage check can never match
    // even when the money is genuinely all there. Keep these two in sync if
    // either changes.
    //
    // FIX: bucket label changed from 'تحاليل' to 'تحليل دم' — the LAB bucket
    // must equal the real #revenueServiceType option value so the group
    // label can be used directly both to select that option AND (via
    // checkRevenueMatch) to reconcile against what was actually saved.
    function revenueGroupFor(item) {
        const raw = String(item.service_type || item.type_name || item.local_type_name || '').toLowerCase();
        if (raw.includes('دواء') || raw.includes('med')) return 'دواء';
        if (raw.includes('أشع') || raw.includes('rad')) return 'أشعة';
        if (raw.includes('تحليل') || raw.includes('lab')) return 'تحليل دم';
        return raw || 'غير محدد';
    }

    // Reuse the existing revenue module's complete validation/save path. The
    // user selects the department and financial category exactly as in Revenue;
    // this module only pre-fills the patient, reference number, date, type, and
    // amount, preventing a second business-rule implementation.
    window.rxCreateRevenueEntry = function ({ serviceTypeLabel, value, revenueDate }) {
        const orderNumber = lastImport?.orderNumber || lastImport?.mr_code || '';
        const patient = lastImport?.patient || {};
        const patientId = lastImport?.patientId || patient.id;
        if (!orderNumber || !patientId) {
            toast('احفظ الوصفة أولاً حتى يتم ربط قيد الإيراد برقمها', 'error');
            return;
        }
        const required = ['revenuePatientId', 'revenueDecreeNumber', 'revenueDate', 'revenueValue'];
        if (required.some(id => !document.getElementById(id))) {
            toast('لم يتم تحميل نموذج الإيرادات بعد', 'error');
            return;
        }
        document.getElementById('revenuePatientId').value = patientId;
        // FIX: this used to also write orderNumber into #revenueDecreeNumber.
        // "رقم القرار" (decree number) is a distinct, optional field (e.g. a
        // real government decree reference) and must never be populated with
        // the prescription's order number — that belongs ONLY in the
        // dedicated prescription-number field below, which is what
        // rxCheckRevenueMatch / rcmCheckRevenueCoverage actually key off of
        // (economy_prescription_number). We deliberately do NOT touch
        // #revenueDecreeNumber here anymore.
        let prescriptionRef = document.getElementById('revenueEconomyPrescriptionNumber');
        if (!prescriptionRef) {
            // Defensive fallback only — revenue.js now renders this as a
            // real, visible, readonly field in its form. This branch only
            // fires if that markup somehow isn't present yet.
            prescriptionRef = document.createElement('input');
            prescriptionRef.type = 'hidden';
            prescriptionRef.id = 'revenueEconomyPrescriptionNumber';
            document.getElementById('revenueSection')?.appendChild(prescriptionRef);
        }
        prescriptionRef.value = String(orderNumber);
        document.getElementById('revenueEconomyPrescriptionNumberBox')?.classList.remove('hidden');
        const search = document.getElementById('revenuePatientSearch');
        if (search) search.value = `${patient.name || patientId} (${patient.national_id || ''})`;
        document.getElementById('revenueDate').value = revenueDate;
        document.getElementById('revenueValue').value = Number(value || 0).toFixed(2);
        const serviceType = document.getElementById('revenueServiceType');
        if (serviceType) {
            const target = serviceLabelToRevenueType(serviceTypeLabel);
            const option = [...serviceType.options].find(o => o.value === target || o.textContent.trim() === target);
            if (option) {
                serviceType.value = option.value;
                if (window.onServiceTypeChange) window.onServiceTypeChange();
            }
        }
        document.getElementById('revenueSection')?.scrollIntoView({ behavior: 'smooth' });
        toast('تم تجهيز نموذج الإيراد. اختر القسم والفئة المالية ثم اضغط حفظ الإيراد.', 'info');
    };

    window.addEventListener('rx:prescription-saved', event => {
        // FIX: previously this bailed out entirely when lastImport was null,
        // which is the case for every prescription NOT built via the HIS
        // import panel (i.e. a physician typing items in manually). Those
        // orders then had no UI path at all to create the matching
        // revenue_entries rows, so rcmCheckRevenueCoverage() in
        // rcm-authorization.js would always fail for them and authorization
        // could never proceed except by someone separately guessing the
        // order_number in the standalone Revenue module. Manually-entered
        // prescriptions now get the same embedded "تسجيل الإيراد" panel,
        // grouped straight from the saved line items (event.detail.items),
        // which already carry service_type after the physician-prescription.js
        // fix that records it on selection.
        lastImport = {
            ...(lastImport || {}),
            ...event.detail,
            patientId: event.detail.patientId,
            orderNumber: event.detail.orderNumber,
        };
        const groupSource = (lastImport.mapped && lastImport.mapped.length)
            ? lastImport.mapped
            : (event.detail.items || []).map(i => ({
                service_type: i.service_type,
                quantity: i.quantity,
                local_price: i.public_price,
            }));
        renderEmbeddedRevenue(groupSource, event.detail.orderDate);
        toast('تم ربط الوصفة برقم أمرها. يمكنك الآن تسجيل إيرادات الخدمات.', 'success');
    });

    async function importPrescription() {
        const mr = document.getElementById('rxHisMr')?.value.trim();
        const date = document.getElementById('rxHisDate')?.value || document.getElementById('rxOrderDate')?.value;
        const status = document.getElementById('rxHisImportStatus');
        if (!mr) return toast('الرجاء إدخال رقم تعريف المريض / MR', 'error');
        if (!date) return toast('الرجاء تحديد تاريخ الزيارة', 'error');
        try {
            status.textContent = 'جارٍ الاتصال بـ HIS...';
            const result = await fetchHIS(mr, date);
            const mapping = await mapItems(result.items || []);
            if (mapping.unmapped.length) {
                try {
                    await Promise.all(mapping.unmapped.map(item => axios.post(`${SUPABASE_URL}/rest/v1/prescription_import_unmapped_items?on_conflict=his_code%2Csource_mr%2Csource_date`, {
                        his_code: item.his_item_code,
                        his_item_name: item.his_item_name,
                        service_type: item.service_type,
                        quantity: Number(item.quantity || 1),
                        source_mr: mr,
                        source_date: date,
                        status: 'pending',
                        created_by: window.currentUser?.user?.id || null
                    }, { headers: { ...headers(), Prefer: 'resolution=merge-duplicates' } })));
                } catch (auditError) {
                    console.warn('Unmapped audit write failed; import remains fail-closed', auditError?.response?.data || auditError);
                }
            }
            renderSummary(result, mapping.mapped, mapping.unmapped);
            if (mapping.unmapped.length) {
                renderUnmappedApproval(mapping.unmapped, mr, date);
                throw new Error('لا يمكن إنشاء الوصفة قبل اعتماد جميع أصناف HIS غير المربوطة');
            }
            const localPatient = await resolveLocalPatient(mr, result.patient || {});
            await populateExistingDraft(mapping.mapped, localPatient, date);
            importedItems = mapping.mapped;
            // NOTE: the HIS edge function (index.ts) returns `patient` as the
            // RAW PatientGetByMR JSON — i.e. .NET/HIS PascalCase field names
            // (NationalID, VisitNumber, ...), not the lowercase snake_case the
            // rest of this file assumes. Reading sourcePatient.national_id /
            // .visit_number previously always returned undefined, so imported
            // prescriptions silently lost nationalId/visitId in the duplicate-
            // submission signature. Also prefer the top-level result.visit_number
            // (set from the authoritative visit lookup) over anything nested in
            // `patient`, which may be 0/absent when PatientGetByMR itself has no
            // visit context.
            const sourcePatient = result.patient || {};
            const resolvedNationalId = sourcePatient.national_id ?? sourcePatient.NationalID ?? sourcePatient.NationalId
                ?? sourcePatient.nationalId ?? sourcePatient.NationalSecurityNumber ?? null;
            const resolvedVisitId = result.visit_number ?? sourcePatient.visit_number ?? sourcePatient.VisitNumber ?? null;
            window.rxImportedHisSignature = { patientId: localPatient.id, orderDate: date, mr, nationalId: resolvedNationalId, visitId: resolvedVisitId };
            lastImport = {
                ...(lastImport || {}),
                ...result,
                patient: lastImport?.patient || result.patient,
                patientId: localPatient.id,
                source_mr: mr,
                source_national_id: resolvedNationalId,
                source_visit_id: resolvedVisitId,
                mapped: mapping.mapped,
                unmapped: mapping.unmapped,
            };
            renderSummary(result, mapping.mapped, mapping.unmapped);
            renderEmbeddedRevenue(mapping.mapped, date);
            status.textContent = `تم الاستخراج: ${mapping.mapped.length} صنف`;
            toast(`تم تحميل ${mapping.mapped.length} صنف إلى مسودة الوصفة`, mapping.unmapped.length ? 'warning' : 'success');
        } catch (error) {
            console.error('HIS prescription import failed:', error);
            status.textContent = 'فشل الاستخراج';
            toast(error.response?.data?.error || error.message || 'تعذر استخراج الوصفة من HIS', 'error');
        }
    }

    window.rxHisImport = importPrescription;
    window.rxGetImportedItems = () => importedItems.slice();
    window.rxGetLastImport = () => lastImport;

    function init() {
        const section = document.getElementById('prescriptionSection');
        if (section) createImportPanel();
        else setTimeout(init, 500);
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();