/**
 * Physician Prescription Module
 * FIX: Patient search now uses a single OR query (was 3 parallel calls).
 */

(function() {
    console.log('💊 Physician Prescription Module loading...');

    window.physicianPrescriptionReady = false;

    let selectedPatient = null;
    let selectedPatientAdmission = null; // snapshot pulled from economy_daily_admissions — see fetchAdmissionSnapshot()
    let prescriptionRows = [];
    let rowCounter = 0;
    let serviceItemsCache = {};
    let categoriesCache = [];
    let rowItemsMap = {};

    const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
    const T_ADMISSIONS = 'economy_daily_admissions';
    const T_PHYSICIANS = 'economy_physicians';
    const T_FINCATS = 'financial_categories';
    const T_NATIONALITIES = 'economy_nationalities';

    // economy_daily_admissions.nationality can be EITHER a real
    // economy_nationalities.id (picked from the list) OR free-typed text
    // (that combobox allows custom entries) — only resolve it through the
    // lookup table when it actually looks like a bigint id. financial_status
    // is always a financial_categories.id (no custom entry there).
    function looksLikeId(value) {
        return value != null && /^\d+$/.test(String(value).trim());
    }

    // ─────────────────────────────────────────────
    // ADMISSION SNAPSHOT
    //
    // The prescription header used to just paste the logged-in physician's
    // own name/details onto the prescription, as if they were the patient's
    // full record. What the header actually needs is the ADMISSION data
    // saved for this patient in the Prescription Admission module (the
    // economy_daily_admissions table) — name, national ID, MR code, DOB,
    // treating physician, referring physician, age, phone, nationality,
    // financial status, etc. This fetches the most recent admission row for
    // the selected patient (matched by national_id) and resolves the two
    // physician IDs, the financial-status id, and (when it is one) the
    // nationality id to their actual display names. Used by both the
    // pending-bill print here and the final authorized-bill print in
    // rcm-authorization.js.
    // ─────────────────────────────────────────────
    function calcAge(birthDateIso) {
        if (!birthDateIso) return null;
        const dob = new Date(birthDateIso);
        if (isNaN(dob.getTime())) return null;
        const now = new Date();
        let age = now.getFullYear() - dob.getFullYear();
        const monthDiff = now.getMonth() - dob.getMonth();
        if (monthDiff < 0 || (monthDiff === 0 && now.getDate() < dob.getDate())) age--;
        return age >= 0 ? age : null;
    }

    async function fetchAdmissionSnapshot(patient) {
        if (!patient || !patient.national_id) return null;
        const headers = window.getHeaders ? window.getHeaders() : {};
        try {
            const admRes = await axios.get(
                `${SUPABASE_URL}/rest/v1/${T_ADMISSIONS}`
                + `?select=arabic_name,national_id,his_mr,local_patient_id,birth_date,phone,nationality,`
                + `physician_id,referring_physician_id,financial_status,admission_date`
                + `&national_id=eq.${encodeURIComponent(patient.national_id)}`
                + `&order=admission_date.desc&limit=1`,
                { headers }
            );
            const admission = admRes.data?.[0];
            if (!admission) return null;

            const physicianIds = [admission.physician_id, admission.referring_physician_id].filter(Boolean);
            let physicianNameById = {};
            if (physicianIds.length) {
                try {
                    const physRes = await axios.get(
                        `${SUPABASE_URL}/rest/v1/${T_PHYSICIANS}?select=id,full_name&id=in.(${physicianIds.join(',')})`,
                        { headers }
                    );
                    (physRes.data || []).forEach(p => { physicianNameById[p.id] = p.full_name; });
                } catch (e) { console.warn('fetchAdmissionSnapshot: physician lookup failed', e); }
            }

            let financialStatusName = admission.financial_status;
            if (looksLikeId(admission.financial_status)) {
                try {
                    const finRes = await axios.get(
                        `${SUPABASE_URL}/rest/v1/${T_FINCATS}?select=category_name&id=eq.${encodeURIComponent(admission.financial_status)}`,
                        { headers }
                    );
                    financialStatusName = finRes.data?.[0]?.category_name || admission.financial_status;
                } catch (e) { console.warn('fetchAdmissionSnapshot: financial_categories lookup failed', e); }
            }
            let nationalityName = admission.nationality;
            if (looksLikeId(admission.nationality)) {
                try {
                    const natRes = await axios.get(
                        `${SUPABASE_URL}/rest/v1/${T_NATIONALITIES}?select=name&id=eq.${encodeURIComponent(admission.nationality)}`,
                        { headers }
                    );
                    nationalityName = natRes.data?.[0]?.name || admission.nationality;
                } catch (e) { console.warn('fetchAdmissionSnapshot: economy_nationalities lookup failed', e); }
            }

            return {
                name: admission.arabic_name || patient.name,
                national_id: admission.national_id || patient.national_id,
                mr_code: admission.his_mr || admission.local_patient_id || patient.patient_file_number || '-',
                birth_date: admission.birth_date || null,
                age: calcAge(admission.birth_date),
                treating_physician_name: physicianNameById[admission.physician_id] || '-',
                referral_physician_name: physicianNameById[admission.referring_physician_id] || '-',
                phone: admission.phone || '-',
                nationality: nationalityName || '-',
                financial_status: financialStatusName || patient.financial_state || '-',
            };
        } catch (e) {
            console.error('fetchAdmissionSnapshot failed:', e);
            return null;
        }
    }

    // ─────────────────────────────────────────────
    // BUILD UI
    // ─────────────────────────────────────────────
    function createPrescriptionSection() {
        const mainContainer = document.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen')
            || document.querySelector('.flex-1.overflow-auto')
            || document.querySelector('main')
            || document.querySelector('#mainContent')
            || document.querySelector('.main-content')
            || (document.querySelectorAll('.section')[0]?.parentElement);
        if (!mainContainer) { console.error('Prescription: main container not found'); return false; }
        if (document.getElementById('prescriptionSection')) return true;

        console.log('Creating Physician Prescription section...');

        const section = document.createElement('div');
        section.id = 'prescriptionSection';
        section.className = 'section hidden';
        section.innerHTML = `
        <div class="bg-white rounded-xl shadow p-6 mb-6">
            <h2 class="text-2xl font-bold mb-2">وصفة طبية - Physician Prescription</h2>
            <p class="text-gray-500 text-sm mb-6">أكمل الخطوات الثلاث بالترتيب: تعديل الوصفة، ثم الإيرادات، ثم التفويض المالي</p>

            <!-- ── Wizard Step Indicator ── -->
            <div id="rxWizardSteps" class="flex items-center gap-2 mb-6 text-sm"></div>

            <!-- ═══════════ STEP 1: EDIT PRESCRIPTION ═══════════ -->
            <div id="rxStepEdit">

                <!-- ── Patient Search ── -->
                <div class="bg-gray-50 rounded-xl p-4 mb-6 border">
                    <h3 class="font-semibold mb-3 text-indigo-700"><i class="ri-user-search-line"></i> بحث عن المريض</h3>
                    <div class="flex gap-3">
                        <input type="text" id="rxPatientSearch"
                            placeholder="ابحث بالاسم أو الرقم القومي أو رقم الملف..."
                            class="flex-1 p-3 border rounded-xl"
                            oninput="rxSearchPatient()">
                        <button onclick="rxSearchPatient()" class="bg-indigo-600 text-white px-5 py-2 rounded-xl hover:bg-indigo-700">
                            <i class="ri-search-line"></i> بحث
                        </button>
                    </div>
                    <div id="rxPatientResults" class="mt-3"></div>
                    <div id="rxSelectedPatient" class="hidden mt-3 p-3 bg-indigo-50 border border-indigo-200 rounded-xl text-sm"></div>
                </div>

                <!-- ── Order Date ── -->
                <div class="grid md:grid-cols-2 gap-4 mb-6">
                    <div>
                        <label class="block text-sm font-medium mb-1">تاريخ الوصفة</label>
                        <input type="date" id="rxOrderDate" class="w-full p-3 border rounded-xl">
                    </div>
                    <div>
                        <label class="block text-sm font-medium mb-1">ملاحظات الطبيب (اختياري)</label>
                        <input type="text" id="rxNotes" placeholder="أي ملاحظات..." class="w-full p-3 border rounded-xl">
                    </div>
                </div>

                <!-- ── Items Table ── -->
                <div class="mb-4">
                    <h3 class="font-semibold mb-3 text-indigo-700"><i class="ri-list-check-2"></i> الأصناف المطلوبة</h3>
                    <p class="text-xs text-gray-500 mb-2">يمكنك تعديل السعر أو الكمية أو حذف أي صنف قبل المتابعة إلى الإيرادات.</p>
                    <div class="overflow-x-auto">
                        <table class="w-full text-sm border" id="rxItemsTable">
                            <thead class="bg-gray-100">
                                <tr>
                                    <th class="p-3 border">#</th>
                                    <th class="p-3 border">الفئة / Category</th>
                                    <th class="p-3 border">الصنف / Item</th>
                                    <th class="p-3 border w-24">الكمية</th>
                                    <th class="p-3 border w-32">السعر العلني (ج.م)</th>
                                    <th class="p-3 border w-28">النسبة %</th>
                                    <th class="p-3 border w-32">الإجمالي (ج.م)</th>
                                    <th class="p-3 border w-16">حذف</th>
                                </tr>
                            </thead>
                            <tbody id="rxItemsBody">
                            </tbody>
                            <tfoot>
                                <tr class="bg-indigo-50 font-bold">
                                    <td colspan="6" class="p-3 border text-left">الإجمالي الكلي</td>
                                    <td class="p-3 border text-center" id="rxGrandTotal">0.00 ج.م</td>
                                    <td class="p-3 border"></td>
                                </tr>
                            </tfoot>
                        </table>
                    </div>
                    <button onclick="rxAddRow()" class="mt-3 bg-gray-700 text-white px-4 py-2 rounded-lg hover:bg-gray-800 text-sm">
                        <i class="ri-add-line"></i> إضافة صنف
                    </button>
                </div>

                <!-- ── Step 1 Actions ── -->
                <div id="rxActionsPanel" class="flex gap-3 mt-6">
                    <button onclick="rxSubmitPrescription()" class="bg-emerald-600 text-white px-8 py-3 rounded-xl hover:bg-emerald-700 font-semibold">
                        <i class="ri-printer-line"></i> حفظ الوصفة والمتابعة إلى الإيرادات
                    </button>
                    <button onclick="rxReset()" class="bg-gray-400 text-white px-6 py-3 rounded-xl hover:bg-gray-500">
                        <i class="ri-refresh-line"></i> تفريغ النموذج
                    </button>
                </div>
            </div>

            <!-- ═══════════ STEP 2: REVENUE (populated by prescription-import-revenue.js) ═══════════ -->
            <div id="rxStepRevenue" class="hidden">
                <div class="bg-gray-50 rounded-xl p-4 mb-4 border flex items-center justify-between">
                    <div>
                        <h3 class="font-semibold text-indigo-700"><i class="ri-money-dollar-circle-line"></i> تسجيل إيرادات الوصفة</h3>
                        <p class="text-xs text-gray-500 mt-1">تم حفظ الوصفة برقم <strong id="rxRevenueOrderNumberLabel">-</strong>. سجّل قيمة كل نوع خدمة قبل المتابعة إلى التفويض المالي.</p>
                    </div>
                    <button onclick="rxGoToStep('edit')" class="text-xs text-gray-500 hover:text-gray-700 underline">
                        <i class="ri-arrow-right-line"></i> رجوع لتعديل الوصفة
                    </button>
                </div>
                <div id="rxEmbeddedRevenueSlot"></div>
                <div id="rxRevenueMatchStatus" class="mt-4 text-sm"></div>
                <div class="flex gap-3 mt-4">
                    <button onclick="rxCheckRevenueMatch()" class="bg-teal-600 text-white px-5 py-2 rounded-xl hover:bg-teal-700 text-sm">
                        <i class="ri-refresh-line"></i> تحقق من مطابقة الإيرادات
                    </button>
                    <button id="rxToAuthorizationBtn" onclick="rxGoToStep('authorization')" class="bg-indigo-600 text-white px-6 py-2 rounded-xl hover:bg-indigo-700 text-sm disabled:opacity-40 disabled:cursor-not-allowed" disabled>
                        <i class="ri-arrow-left-line"></i> التالي: التفويض المالي
                    </button>
                </div>
            </div>

            <!-- ═══════════ STEP 3: AUTHORIZATION ═══════════ -->
            <div id="rxStepAuthorization" class="hidden">
                <div class="bg-emerald-50 border border-emerald-200 rounded-xl p-4">
                    <h3 class="font-semibold text-emerald-800 mb-2"><i class="ri-shield-check-line"></i> التفويض المالي - Authorization</h3>
                    <p class="text-sm text-gray-700">الوصفة رقم <strong id="rxAuthOrderNumberLabel">-</strong> جاهزة للتفويض المالي بعد مطابقة قيمة الإيرادات المسجلة مع إجمالي الوصفة.</p>
                    <div id="rxAuthorizationSlot" class="mt-3 text-sm text-gray-600">
                        إذا كان هناك قسم تفويض مالي (RCM Authorization) في الصفحة، فسيظهر هنا تلقائياً.
                    </div>
                    <button onclick="rxGoToStep('revenue')" class="mt-4 text-xs text-gray-500 hover:text-gray-700 underline">
                        <i class="ri-arrow-right-line"></i> رجوع للإيرادات
                    </button>
                </div>
            </div>
        </div>
        `;

        mainContainer.appendChild(section);
        return true;
    }

    // ─────────────────────────────────────────────
    // WIZARD STEPS: edit → revenue → authorization
    // ─────────────────────────────────────────────
    const WIZARD_STEPS = [
        { id: 'edit', label: '1. تعديل الوصفة' },
        { id: 'revenue', label: '2. الإيرادات' },
        { id: 'authorization', label: '3. التفويض المالي' },
    ];
    let rxCurrentStep = 'edit';
    // How far the user has actually progressed, so they can freely click
    // "back" without losing the ability to click forward again.
    let rxFurthestStep = 0;

    function renderWizardSteps() {
        const el = document.getElementById('rxWizardSteps');
        if (!el) return;
        const currentIndex = WIZARD_STEPS.findIndex(s => s.id === rxCurrentStep);
        el.innerHTML = WIZARD_STEPS.map((s, i) => {
            const isCurrent = i === currentIndex;
            const reachable = i <= rxFurthestStep;
            const base = 'px-3 py-1.5 rounded-full border text-xs font-medium';
            const cls = isCurrent
                ? `${base} bg-indigo-600 text-white border-indigo-600`
                : reachable
                    ? `${base} bg-emerald-50 text-emerald-700 border-emerald-300 cursor-pointer hover:bg-emerald-100`
                    : `${base} bg-gray-100 text-gray-400 border-gray-200`;
            const clickable = reachable ? `onclick="rxGoToStep('${s.id}')"` : '';
            const connector = i < WIZARD_STEPS.length - 1
                ? '<span class="text-gray-300">──</span>' : '';
            return `<span class="${cls}" ${clickable}>${s.label}</span>${connector}`;
        }).join('');
    }

    function rxGoToStep(stepId) {
        const index = WIZARD_STEPS.findIndex(s => s.id === stepId);
        if (index === -1) return;
        if (index > rxFurthestStep + 1) return; // can't skip ahead
        rxCurrentStep = stepId;
        if (index > rxFurthestStep) rxFurthestStep = index;

        document.getElementById('rxStepEdit')?.classList.toggle('hidden', stepId !== 'edit');
        document.getElementById('rxStepRevenue')?.classList.toggle('hidden', stepId !== 'revenue');
        document.getElementById('rxStepAuthorization')?.classList.toggle('hidden', stepId !== 'authorization');

        renderWizardSteps();
        document.getElementById('prescriptionSection')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        window.dispatchEvent(new CustomEvent('rx:wizard-step-changed', { detail: { step: stepId } }));
    }

    // ─────────────────────────────────────────────
    // PATIENT SEARCH - FIXED: uses single OR query via window.searchPatients
    // ─────────────────────────────────────────────
    async function rxSearchPatient() {
        const query = document.getElementById('rxPatientSearch').value.trim();
        const resultsEl = document.getElementById('rxPatientResults');
        if (query.length < 2) { resultsEl.innerHTML = ''; return; }

        try {
            // FIX: Replaced 3 parallel axios.get calls with window.searchPatients (single OR query)
            const patients = await window.searchPatients(query, 10);

            if (patients.length === 0) {
                resultsEl.innerHTML = '<div class="text-gray-400 text-sm py-2">لا توجد نتائج</div>';
                return;
            }

            resultsEl.innerHTML = patients.map((p, i) => `
                <div class="flex justify-between items-center p-2 hover:bg-indigo-50 rounded-lg cursor-pointer border-b text-sm"
                     onclick="rxSelectPatient(${i})">
                    <span class="font-medium">${p.name}</span>
                    <span class="text-gray-500 text-xs">رقم قومي: ${p.national_id || '-'} | ملف: ${p.patient_file_number || '-'}</span>
                </div>
            `).join('');

            // Store results indexed by position to avoid JSON-in-onclick issues
            window._rxPatientResults = patients;
        } catch(e) {
            resultsEl.innerHTML = '<div class="text-red-400 text-sm">خطأ في البحث</div>';
        }
    }

    async function rxSelectPatient(index) {
        const patient = (window._rxPatientResults || [])[index];
        if (!patient) return;
        selectedPatient = patient;
        selectedPatientAdmission = null;
        document.getElementById('rxPatientResults').innerHTML = '';
        document.getElementById('rxPatientSearch').value = patient.name;

        const el = document.getElementById('rxSelectedPatient');
        el.classList.remove('hidden');
        el.innerHTML = `
            <div class="flex flex-wrap gap-4">
                <span><strong>المريض:</strong> ${patient.name}</span>
                <span><strong>الرقم القومي:</strong> ${patient.national_id || '-'}</span>
                <span><strong>رقم الملف:</strong> ${patient.patient_file_number || '-'}</span>
                <span><strong>الحالة المالية:</strong> ${patient.financial_state || '-'}</span>
            </div>
            <div class="text-xs text-gray-400 mt-1">جارٍ تحميل بيانات الدخول...</div>
        `;

        // Pull the admission snapshot in the background — the prescription
        // header (both this pending print and the final RCM authorized
        // print) uses THIS data, not the patient row alone.
        selectedPatientAdmission = await fetchAdmissionSnapshot(patient);
        const noteEl = el.querySelector('div.text-xs.text-gray-400');
        if (noteEl) {
            noteEl.textContent = selectedPatientAdmission
                ? `تم تحميل بيانات الدخول (طبيب معالج: ${selectedPatientAdmission.treating_physician_name})`
                : 'تعذر العثور على بيانات دخول محفوظة لهذا المريض — سيتم استخدام بيانات المريض الأساسية فقط';
        }
    }

    // ─────────────────────────────────────────────
    // CATEGORIES & ITEMS
    // ─────────────────────────────────────────────
    async function rxLoadCategories() {
        if (categoriesCache.length > 0) return categoriesCache;
        const headers = window.getHeaders ? window.getHeaders() : {};
        try {
            const res = await axios.get(`${SUPABASE_URL}/rest/v1/service_types?select=id,type_name&is_active=eq.true&order=display_order,type_name`, { headers });
            categoriesCache = res.data || [];
        } catch(e) {
            console.error('Error loading categories:', e);
            categoriesCache = [];
        }
        return categoriesCache;
    }

    // Lets other modules (prescription-import-revenue.js) force a re-fetch of
    // a category's items after adding a brand-new service_items row — e.g.
    // right after an unmapped HIS item gets onboarded — so it's immediately
    // searchable here without waiting for a full page reload.
    function rxInvalidateItemsCache(categoryId) {
        if (categoryId == null) { serviceItemsCache = {}; return; }
        delete serviceItemsCache[categoryId];
    }

    async function rxLoadItems(categoryId) {
        if (serviceItemsCache[categoryId]) return serviceItemsCache[categoryId];
        const headers = window.getHeaders ? window.getHeaders() : {};
        try {
            // Try full columns first; fall back gracefully if price columns don't exist yet
            try {
                const res = await axios.get(
                    `${SUPABASE_URL}/rest/v1/service_items?select=id,item_name,public_price,cost_percentage,type_name&type_id=eq.${categoryId}&order=item_name&limit=5000`,
                    { headers }
                );
                serviceItemsCache[categoryId] = res.data || [];
            } catch(e) {
                console.warn('Price/type_name columns not found, falling back to id+item_name only:', e.response?.status);
                const res = await axios.get(
                    `${SUPABASE_URL}/rest/v1/service_items?select=id,item_name&type_id=eq.${categoryId}&order=item_name&limit=5000`,
                    { headers }
                );
                serviceItemsCache[categoryId] = (res.data || []).map(i => ({
                    ...i, public_price: null, cost_percentage: null, type_name: null
                }));
            }
        } catch(e) {
            console.error('Error loading items:', e);
            serviceItemsCache[categoryId] = [];
        }
        return serviceItemsCache[categoryId];
    }

    // ─────────────────────────────────────────────
    // ROWS MANAGEMENT
    // ─────────────────────────────────────────────
    async function rxAddRow() {
        const categories = await rxLoadCategories();
        rowCounter++;
        const rid = rowCounter;

        const categoryOptions = categories.map(c =>
            `<option value="${c.id}">${c.type_name}</option>`
        ).join('');

        const tbody = document.getElementById('rxItemsBody');
        const tr = document.createElement('tr');
        tr.id = `rxRow_${rid}`;
        tr.className = 'border-b';
        tr.innerHTML = `
            <td class="p-3 border text-center text-gray-500 font-semibold">${rid}</td>
            <td class="p-2 border" style="min-width:160px;">
                <select class="w-full p-2 border rounded-lg text-sm" onchange="rxOnCategoryChange(this, ${rid})">
                    <option value="">-- اختر الفئة --</option>
                    ${categoryOptions}
                </select>
            </td>
            <td class="p-2 border" style="min-width:320px;position:relative;">
                <div class="flex items-center gap-1">
                    <input type="text" id="rxItemSearch_${rid}"
                        placeholder="اكتب اسم الصنف للبحث..."
                        class="w-full p-2 border rounded-lg text-sm"
                        oninput="rxFilterItems(${rid})"
                        onfocus="rxShowItemDropdown(${rid})"
                        onblur="rxHideDropdown(${rid})"
                        autocomplete="off"
                        disabled>
                    <span id="rxItemLoading_${rid}" class="hidden text-xs text-gray-400 whitespace-nowrap">⏳</span>
                </div>
                <input type="hidden" id="rxItemId_${rid}">
                <div id="rxItemDropdown_${rid}"
                     class="hidden bg-white border rounded-lg shadow-xl overflow-y-auto"
                     style="max-height:260px;z-index:9999;min-width:320px;">
                </div>
                <div id="rxItemSelected_${rid}" class="text-xs text-indigo-600 mt-1 hidden"></div>
            </td>
            <td class="p-2 border" style="min-width:80px;">
                <input type="number" id="rxQty_${rid}" value="1" min="0.01" step="0.01"
                    class="w-full p-2 border rounded-lg text-sm text-center"
                    oninput="rxCalcRow(${rid})">
            </td>
            <td class="p-2 border" style="min-width:110px;">
                <input type="number" id="rxPrice_${rid}" value="0" min="0" step="0.01"
                    class="w-full p-2 border rounded-lg text-sm text-center"
                    oninput="rxCalcRow(${rid})"
                    title="يمكن تعديل السعر يدوياً عند الحاجة">
            </td>
            <td class="p-2 border text-center" style="min-width:70px;">
                <span id="rxCostPct_${rid}" class="text-xs text-gray-500 font-mono">-</span>
            </td>
            <td class="p-2 border text-center font-semibold" id="rxRowTotal_${rid}" style="min-width:90px;">0.00</td>
            <td class="p-2 border text-center">
                <button onclick="rxRemoveRow(${rid})" class="text-red-500 hover:text-red-700 text-lg">
                    <i class="ri-delete-bin-line"></i>
                </button>
            </td>
        `;
        tbody.appendChild(tr);
        prescriptionRows.push(rid);
    }

    async function rxOnCategoryChange(select, rid) {
        const categoryId = select.value;
        const searchInput = document.getElementById(`rxItemSearch_${rid}`);
        const itemIdInput = document.getElementById(`rxItemId_${rid}`);
        const dropdown = document.getElementById(`rxItemDropdown_${rid}`);
        const loadingSpan = document.getElementById(`rxItemLoading_${rid}`);
        const selectedLabel = document.getElementById(`rxItemSelected_${rid}`);

        // Reset row item fields
        if (searchInput) { searchInput.value = ''; searchInput.disabled = true; }
        if (itemIdInput) { itemIdInput.value = ''; delete itemIdInput.dataset.itemName; }
        if (dropdown) dropdown.classList.add('hidden');
        if (selectedLabel) selectedLabel.classList.add('hidden');
        rowItemsMap[rid] = [];

        document.getElementById(`rxPrice_${rid}`).value = '0';
        document.getElementById(`rxCostPct_${rid}`).textContent = '-';
        rxCalcRow(rid);

        if (!categoryId) return;

        if (loadingSpan) loadingSpan.classList.remove('hidden');

        const items = await rxLoadItems(categoryId);
        rowItemsMap[rid] = items;

        if (loadingSpan) loadingSpan.classList.add('hidden');
        if (searchInput) {
            searchInput.disabled = false;
            searchInput.placeholder = `ابحث من ${items.length} صنف...`;
            searchInput.focus();
        }
    }

    // ── Typeahead filter — uses position:fixed to escape overflow:auto clipping ──
    function rxFilterItems(rid) {
        const searchInput = document.getElementById(`rxItemSearch_${rid}`);
        const dropdown = document.getElementById(`rxItemDropdown_${rid}`);
        if (!searchInput || !dropdown) return;

        // Clear previous confirmed selection when user retypes
        const itemIdInput = document.getElementById(`rxItemId_${rid}`);
        if (itemIdInput) { itemIdInput.value = ''; delete itemIdInput.dataset.itemName; }

        const query = searchInput.value.trim().toLowerCase();
        const items = rowItemsMap[rid] || [];

        if (!query) {
            dropdown.classList.add('hidden');
            return;
        }

        const filtered = items.filter(i => i.item_name.toLowerCase().includes(query)).slice(0, 80);

        if (filtered.length === 0) {
            dropdown.innerHTML = '<div class="p-3 text-gray-400 text-sm text-center">لا توجد نتائج مطابقة</div>';
        } else {
            dropdown.innerHTML = filtered.map(i => {
                const priceLabel = i.public_price ? `<span class="text-xs text-gray-400 mr-2">${parseFloat(i.public_price).toLocaleString()} ج.م</span>` : '';
                return `<div class="px-3 py-2 border-b hover:bg-indigo-50 cursor-pointer text-sm flex justify-between items-center"
                    onmousedown="event.preventDefault(); rxSelectItem(${rid}, '${i.id}', ${JSON.stringify(i.item_name).replace(/"/g, '&quot;')}, ${i.public_price || 0}, '${i.cost_percentage || ''}', ${JSON.stringify(i.type_name || '').replace(/"/g, '&quot;')})">
                    <span>${i.item_name}</span>
                    ${priceLabel}
                </div>`;
            }).join('');
        }

        // Move to <body> so no table overflow/clip can ever contain it
        if (dropdown.parentElement !== document.body) {
            document.body.appendChild(dropdown);
        }

        const rect = searchInput.getBoundingClientRect();
        dropdown.style.cssText = `
            position: fixed;
            top: ${rect.bottom + 2}px;
            left: ${rect.left}px;
            width: ${Math.max(rect.width, 320)}px;
            max-height: 260px;
            overflow-y: auto;
            z-index: 99999;
            background: white;
            border: 1px solid #c7d2fe;
            border-radius: 8px;
            box-shadow: 0 8px 24px rgba(0,0,0,0.15);
            display: block;
        `;
        dropdown.classList.remove('hidden');
    }

    function rxSelectItem(rid, itemId, itemName, price, costPct, serviceType) {
        const searchInput = document.getElementById(`rxItemSearch_${rid}`);
        const itemIdInput = document.getElementById(`rxItemId_${rid}`);
        const dropdown = document.getElementById(`rxItemDropdown_${rid}`);
        const selectedLabel = document.getElementById(`rxItemSelected_${rid}`);

        if (searchInput) searchInput.value = itemName;
        if (itemIdInput) {
            itemIdInput.value = itemId;
            itemIdInput.dataset.itemName = itemName;
            // FIX: service_type/type_name was previously never recorded on the
            // row, so every submitted line item had service_type = null. RCM's
            // per-category revenue-coverage check (rcmRevenueGroup) then bucketed
            // every item under "غير محدد" and could never match real revenue_entries
            // grouped as دواء/أشعة/تحاليل — silently blocking every authorization.
            if (serviceType) itemIdInput.dataset.serviceType = serviceType;
            else delete itemIdInput.dataset.serviceType;
        }
        // Close dropdown: both class AND inline style to override the fixed positioning
        if (dropdown) {
            dropdown.classList.add('hidden');
            dropdown.style.display = 'none';
        }
        if (selectedLabel) {
            selectedLabel.textContent = '✓ تم اختيار: ' + itemName;
            selectedLabel.classList.remove('hidden');
        }

        const priceVal = parseFloat(price) || 0;
        document.getElementById(`rxPrice_${rid}`).value = priceVal.toFixed(2);
        document.getElementById(`rxCostPct_${rid}`).textContent = costPct ? costPct : '-';
        rxCalcRow(rid);
    }

    function rxShowItemDropdown(rid) {
        const searchInput = document.getElementById(`rxItemSearch_${rid}`);
        if (searchInput && searchInput.value.trim()) {
            rxFilterItems(rid);
        }
    }

    function rxHideDropdown(rid) {
        setTimeout(() => {
            const dropdown = document.getElementById(`rxItemDropdown_${rid}`);
            if (dropdown) {
                dropdown.classList.add('hidden');
                dropdown.style.display = 'none';
            }
        }, 200);
    }

    function rxCalcRow(rid) {
        const qty = parseFloat(document.getElementById(`rxQty_${rid}`)?.value) || 0;
        const price = parseFloat(document.getElementById(`rxPrice_${rid}`)?.value) || 0;
        const total = qty * price;
        const totalEl = document.getElementById(`rxRowTotal_${rid}`);
        if (totalEl) totalEl.textContent = total.toLocaleString('en-EG', {minimumFractionDigits:2});

        rxUpdateGrandTotal();
    }

    function rxUpdateGrandTotal() {
        let grand = 0;
        prescriptionRows.forEach(rid => {
            const qty = parseFloat(document.getElementById(`rxQty_${rid}`)?.value) || 0;
            const price = parseFloat(document.getElementById(`rxPrice_${rid}`)?.value) || 0;
            grand += qty * price;
        });
        const el = document.getElementById('rxGrandTotal');
        if (el) el.textContent = grand.toLocaleString('en-EG', {minimumFractionDigits:2}) + ' ج.م';
        return grand;
    }

    function rxRemoveRow(rid) {
        const tr = document.getElementById(`rxRow_${rid}`);
        if (tr) tr.remove();
        prescriptionRows = prescriptionRows.filter(r => r !== rid);
        rxUpdateGrandTotal();
    }

    // ─────────────────────────────────────────────
    // ORDER NUMBER GENERATION
    // ─────────────────────────────────────────────
    async function rxGenerateOrderNumber() {
        const headers = window.getHeaders ? window.getHeaders() : {};
        const now = new Date();
        const year = now.getFullYear();
        const month = String(now.getMonth() + 1).padStart(2, '0');

        // PREFERRED PATH: atomic RPC. Two physicians submitting in the same
        // minute could otherwise both read last_sequence=N (read-then-patch
        // below is NOT atomic) and both write N+1, producing two prescriptions
        // with the identical order_number — which is also the revenue linkage
        // key (decree_number / economy_prescription_number), so a collision
        // would corrupt revenue matching for both orders.
        // Requires a Postgres function such as:
        //   create or replace function next_prescription_sequence(p_year int, p_month text)
        //   returns int language sql as $$
        //     insert into prescription_sequences (year, month, last_sequence)
        //     values (p_year, p_month, 1)
        //     on conflict (year, month)
        //     do update set last_sequence = prescription_sequences.last_sequence + 1
        //     returning last_sequence;
        //   $$;
        try {
            const rpcRes = await axios.post(
                `${SUPABASE_URL}/rest/v1/rpc/next_prescription_sequence`,
                { p_year: year, p_month: month },
                { headers }
            );
            const sequence = Number(rpcRes.data);
            if (Number.isFinite(sequence) && sequence > 0) {
                return `PO-${year}-${month}-${String(sequence).padStart(3, '0')}`;
            }
        } catch (rpcError) {
            console.warn('next_prescription_sequence RPC unavailable, falling back to non-atomic sequence read (create the RPC to close this race condition):', rpcError?.response?.status);
        }

        // FALLBACK: non-atomic read-then-write. Kept only so the form still
        // works before the RPC above is deployed; a race here is possible.
        try {
            const seqRes = await axios.get(
                `${SUPABASE_URL}/rest/v1/prescription_sequences?select=id,last_sequence&year=eq.${year}&month=eq.${month}`,
                { headers }
            );
            let sequence = 1;
            if (seqRes.data && seqRes.data.length > 0) {
                sequence = seqRes.data[0].last_sequence + 1;
                await axios.patch(
                    `${SUPABASE_URL}/rest/v1/prescription_sequences?id=eq.${seqRes.data[0].id}`,
                    { last_sequence: sequence },
                    { headers }
                );
            } else {
                await axios.post(
                    `${SUPABASE_URL}/rest/v1/prescription_sequences`,
                    { year, month, last_sequence: sequence },
                    { headers }
                );
            }
            return `PO-${year}-${month}-${String(sequence).padStart(3, '0')}`;
        } catch(e) {
            return `PO-${year}-${month}-${Date.now()}`;
        }
    }

    // ─────────────────────────────────────────────
    // SUBMIT
    // ─────────────────────────────────────────────
    async function rxSubmitPrescription() {
        if (!selectedPatient) {
            window.showToast('الرجاء اختيار مريض أولاً', 'error');
            return;
        }

        const orderDate = document.getElementById('rxOrderDate').value;
        if (!orderDate) {
            window.showToast('الرجاء تحديد تاريخ الوصفة', 'error');
            return;
        }

        if (prescriptionRows.length === 0) {
            window.showToast('الرجاء إضافة صنف واحد على الأقل', 'error');
            return;
        }

        // Prevent submitting the same imported HIS visit more than once.
        const importedSignature = window.rxImportedHisSignature;
        if (importedSignature?.patientId && String(importedSignature.patientId) === String(selectedPatient.id) && importedSignature.orderDate === orderDate) {
            try {
                const duplicateRes = await axios.get(
                    `${SUPABASE_URL}/rest/v1/prescription_orders?select=id,order_number,status&patient_id=eq.${selectedPatient.id}&order_date=eq.${encodeURIComponent(orderDate)}&status=in.(pending,authorized)&limit=1`,
                    { headers: window.getHeaders ? window.getHeaders() : {} }
                );
                if (duplicateRes.data?.length) {
                    window.showToast(`توجد وصفة مسجلة بالفعل لهذا المريض في هذا التاريخ (${duplicateRes.data[0].order_number})`, 'error');
                    return;
                }
            } catch (duplicateError) {
                console.error('Prescription duplicate check failed:', duplicateError);
                window.showToast('تعذر التحقق من الوصفات السابقة. لم يتم الحفظ.', 'error');
                return;
            }
        }

        const items = [];
        for (const rid of prescriptionRows) {
            const itemIdInput = document.getElementById(`rxItemId_${rid}`);
            const qty = parseFloat(document.getElementById(`rxQty_${rid}`)?.value) || 0;
            const price = parseFloat(document.getElementById(`rxPrice_${rid}`)?.value) || 0;
            const pctText = document.getElementById(`rxCostPct_${rid}`)?.textContent || '';
            const costPct = parseFloat(pctText) || null;
            const itemId = itemIdInput?.value;
            const itemName = itemIdInput?.dataset.itemName || document.getElementById(`rxItemSearch_${rid}`)?.value.trim() || '';

            if (!itemId) {
                window.showToast(`الرجاء اختيار الصنف في السطر رقم ${rid}`, 'error');
                return;
            }
            if (qty <= 0) {
                window.showToast(`الرجاء إدخال كمية صحيحة في السطر رقم ${rid}`, 'error');
                return;
            }

            items.push({
                service_item_id: parseInt(itemId),
                item_name: itemName,
                quantity: qty,
                public_price: price,
                cost_percentage: costPct,
                service_type: itemIdInput?.dataset.serviceType || itemIdInput?.dataset.typeName || null,
                total: qty * price
            });
        }

        const grandTotal = items.reduce((s, i) => s + i.total, 0);
        const notes = document.getElementById('rxNotes').value.trim();
        const currentUser = window.currentUser;
        const headers = window.getHeaders ? window.getHeaders() : {};

        window.showToast('جاري حفظ الوصفة...', 'info');

        try {
            const orderNumber = await rxGenerateOrderNumber();

            const importedSource = window.rxImportedHisSignature || null;
            const orderData = {
                order_number: orderNumber,
                patient_id: selectedPatient.id,
                order_date: orderDate,
                total_value: grandTotal,
                total_items: items.length,
                notes: notes || null,
                status: 'pending',
                created_by: currentUser?.user?.id || null,
                source_system: importedSource ? 'HIS' : null,
                source_mr: importedSource?.mr || null,
                source_national_id: importedSource?.nationalId || null,
                source_visit_id: importedSource?.visitId == null ? null : String(importedSource.visitId),
                source_imported_at: importedSource ? new Date().toISOString() : null,
                import_batch_key: importedSource ? `${importedSource.mr}:${orderDate}` : null
            };

            const orderRes = await axios.post(
                `${SUPABASE_URL}/rest/v1/prescription_orders`,
                orderData,
                { headers: { ...headers, 'Prefer': 'return=representation' } }
            );

            let orderId = null;
            if (orderRes.data) {
                if (Array.isArray(orderRes.data) && orderRes.data.length > 0) orderId = orderRes.data[0].id;
                else if (orderRes.data.id) orderId = orderRes.data.id;
            }

            if (orderId) {
                const lineItems = items.map(item => ({
                    order_id: orderId,
                    service_item_id: item.service_item_id,
                    quantity: item.quantity,
                    public_price: item.public_price,
                    cost_percentage: item.cost_percentage,
                    service_type: item.service_type,
                    total: item.total
                }));
                await axios.post(
                    `${SUPABASE_URL}/rest/v1/prescription_order_items`,
                    lineItems,
                    { headers }
                );
            }

            // Notify the HIS import/revenue module after the order and all line items
            // have been persisted. Consumers can now safely use the exact order
            // number as the revenue decree/reference number.
            window.dispatchEvent(new CustomEvent('rx:prescription-saved', {
                detail: { orderId, orderNumber, patientId: selectedPatient.id, orderDate, items, totalValue: grandTotal }
            }));

            await rxPrintForm(selectedPatient, items, orderNumber, orderDate, grandTotal, notes);
            window.showToast(`تم حفظ الوصفة ${orderNumber} بنجاح`, 'success');

            // Step 1 (edit) is complete — move the wizard to Step 2 (revenue).
            // prescription-import-revenue.js listens for 'rx:prescription-saved'
            // (dispatched above) to render the revenue panel; we just reveal
            // the step here and label it with the order number.
            const orderLabel1 = document.getElementById('rxRevenueOrderNumberLabel');
            if (orderLabel1) orderLabel1.textContent = orderNumber;
            const orderLabel2 = document.getElementById('rxAuthOrderNumberLabel');
            if (orderLabel2) orderLabel2.textContent = orderNumber;
            if (window.rxGoToStep) window.rxGoToStep('revenue');

        } catch(e) {
            console.error('Prescription submit error:', e);
            window.showToast('خطأ في حفظ الوصفة: ' + (e.response?.data?.message || e.message), 'error');
        }
    }

    // ─────────────────────────────────────────────
    // PRINT
    // ─────────────────────────────────────────────
    async function rxPrintForm(patient, items, orderNumber, orderDate, grandTotal, notes) {
        const logoUrl = 'https://mafonoitqwwztotgigjg.supabase.co/storage/v1/object/public/logos/logo.png';
        const printDate = new Date().toLocaleDateString('ar-EG');

        // Header data now comes from the ADMISSION snapshot (economy_daily_admissions),
        // not from the logged-in physician's own account — the physician using this
        // wizard is just the one entering the order, not necessarily the treating
        // physician of record. Falls back to the patient row / logged-in user only
        // when no admission was found for this patient.
        const admission = selectedPatientAdmission;
        const currentUser = window.currentUser;
        const fallbackPhysicianName = currentUser?.user?.email?.split('@')[0] || 'الطبيب المعالج';
        const headerData = {
            name:              admission?.name || patient.name,
            national_id:       admission?.national_id || patient.national_id || '-',
            mr_code:           admission?.mr_code || patient.patient_file_number || '-',
            birth_date:        admission?.birth_date || null,
            age:               admission?.age != null ? admission.age : '-',
            treating_physician: admission?.treating_physician_name || fallbackPhysicianName,
            referral_physician: admission?.referral_physician_name || '-',
            phone:             admission?.phone || '-',
            nationality:       admission?.nationality || '-',
            financial_status:  admission?.financial_status || patient.financial_state || '-',
        };
        const physicianName = headerData.treating_physician;

        let itemRows = items.map((item, idx) => `
            <tr>
                <td class="col-num">${idx + 1}</td>
                <td class="col-name">${item.item_name}</td>
                <td class="col-qty">${item.quantity}</td>
                <td class="col-price">${(item.public_price || 0).toLocaleString()} ج.م</td>
                <td class="col-pct">${item.cost_percentage != null ? item.cost_percentage : '-'}</td>
                <td class="col-total" style="font-weight:bold;">${item.total.toLocaleString()} ج.م</td>
            </tr>
        `).join('');

        const html = `<!DOCTYPE html>
<html dir="rtl">
<head>
<meta charset="UTF-8">
<title>وصفة طبية - ${orderNumber}</title>
<style>
    @media print {
        body { margin: 0; padding: 5px; }
        .no-print { display: none; }
        table { table-layout: fixed; width: 100%; }
        th, td { font-size: 8px !important; padding: 4px !important; word-break: break-word; }
        .col-num   { width: 5%; }
        .col-name  { width: 38%; text-align: right !important; }
        .col-qty   { width: 10%; }
        .col-price { width: 17%; }
        .col-pct   { width: 10%; }
        .col-total { width: 20%; }
    }
    body {
        font-family: 'Segoe UI', 'Tajawal', Arial, sans-serif;
        direction: rtl;
        margin: 0;
        padding: 10px;
        background: white;
        font-size: 10px;
    }
    table { width: 100%; border-collapse: collapse; table-layout: fixed; }
    th, td { border: 1px solid #ddd; padding: 5px; text-align: center; font-size: 9px; }
    th { background-color: #f2f2f2; font-size: 10px; }
    .col-num   { width: 5%; }
    .col-name  { width: 38%; text-align: right; }
    .col-qty   { width: 10%; }
    .col-price { width: 17%; }
    .col-pct   { width: 10%; }
    .col-total { width: 20%; }
    .header-bar { background: #1a3a5c; color: white; text-align: center; padding: 6px; border-radius: 5px 5px 0 0; }
    .info-box { background: #f5f5f5; padding: 8px; margin: 8px 0; border-radius: 4px; font-size: 10px; }
    .signature-line { width: 150px; text-align: center; border-top: 1px solid #000; padding-top: 3px; font-size: 8px; display: inline-block; margin: 0 20px; }
    .total-row { background: #e8f4f8; font-weight: bold; }
    .stamp-box { border: 2px dashed #aaa; width: 100px; height: 60px; display: inline-block; margin: 0 20px; text-align: center; font-size: 8px; color: #aaa; padding-top: 20px; vertical-align: top; }
</style>
</head>
<body>

<div style="border: 1px solid #ddd; padding: 10px; border-radius: 5px;">
    <!-- Header -->
    <div class="header-bar">
        <div style="font-size:11px;">Goustave Roussy International Egypt</div>
        <div style="font-size:14px;font-weight:bold;">أمر صرف طبي - Medical Prescription Order</div>
    </div>

    <!-- Logo -->
    <div style="width:100%;background:#f8f9fa;text-align:center;padding:5px 0;margin-bottom:10px;">
        <img src="${logoUrl}" style="height:50px;width:auto;object-fit:contain;">
    </div>

    <!-- Order Info -->
    <div class="info-box">
        <div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:4px;">
            <span><strong>رقم الأمر:</strong> ${orderNumber}</span>
            <span><strong>تاريخ الوصفة:</strong> ${orderDate}</span>
            <span><strong>تاريخ الطباعة:</strong> ${printDate}</span>
        </div>
        <div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:4px;margin-top:4px;">
            <span><strong>اسم المريض:</strong> ${headerData.name}</span>
            <span><strong>الرقم القومي:</strong> ${headerData.national_id}</span>
            <span><strong>رقم الملف:</strong> ${headerData.mr_code}</span>
            <span><strong>الحالة المالية:</strong> ${headerData.financial_status}</span>
        </div>
        <div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:4px;margin-top:4px;">
            <span><strong>تاريخ الميلاد:</strong> ${headerData.birth_date || '-'}</span>
            <span><strong>السن:</strong> ${headerData.age}</span>
            <span><strong>الجنسية:</strong> ${headerData.nationality}</span>
            <span><strong>الهاتف:</strong> ${headerData.phone}</span>
        </div>
        <div style="margin-top:4px;">
            <span><strong>الطبيب المعالج:</strong> ${headerData.treating_physician}</span>
            <span style="margin-right:20px;"><strong>الطبيب المحوِّل:</strong> ${headerData.referral_physician}</span>
            ${notes ? `<span style="margin-right:20px;"><strong>ملاحظات:</strong> ${notes}</span>` : ''}
        </div>
    </div>

    <!-- Items Table -->
    <table style="margin:10px 0;font-size:9px;">
        <thead>
            <tr>
                <th class="col-num">#</th>
                <th class="col-name">اسم الصنف / Item Name</th>
                <th class="col-qty">الكمية / Qty</th>
                <th class="col-price">السعر العلني / Unit Price</th>
                <th class="col-pct">النسبة</th>
                <th class="col-total">الإجمالي / Total</th>
            </tr>
        </thead>
        <tbody>
            ${itemRows}
        </tbody>
        <tfoot>
            <tr class="total-row">
                <td colspan="5" style="border:1px solid #ddd;padding:6px;text-align:right;font-size:10px;"><strong>إجمالي قيمة الأمر</strong></td>

                <td style="border:1px solid #ddd;padding:6px;font-size:11px;background:#d4edda;"><strong>${grandTotal.toLocaleString()} ج.م</strong></td>
            </tr>
        </tfoot>
    </table>

    <!-- Signatures -->
    <div style="display:flex;justify-content:space-between;align-items:flex-end;margin-top:25px;padding-top:10px;">
        <div class="signature-line">توقيع الطبيب<br>${physicianName}</div>
        <div class="stamp-box">ختم المؤسسة</div>
        <div class="signature-line">توقيع المسؤول المالي</div>
        <div class="signature-line">امضاء الصيدلي</div>
    </div>
</div>

</body>
</html>`;

        rxOpenPrintPopup(html, `وصفة طبية - ${orderNumber}`);
    }

    // ─────────────────────────────────────────────
    // IN-PAGE PRINT POPUP
    //
    // Previously this opened the prescription in a brand-new browser tab
    // (window.open(..., '_blank')), which many browsers/pop-up blockers
    // interrupt and which takes the physician away from the wizard. This
    // instead renders the same print HTML inside an iframe in a modal
    // overlay on the current page, and prints from that iframe — no new
    // tab, no pop-up blocker prompt. Shared by both the pending-bill print
    // here; rcm-authorization.js has its own copy for the final authorized
    // bill since it's a separate module.
    // ─────────────────────────────────────────────
    function rxOpenPrintPopup(html, title) {
        document.getElementById('rxPrintPopupOverlay')?.remove();

        const overlay = document.createElement('div');
        overlay.id = 'rxPrintPopupOverlay';
        overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.55);z-index:9999;display:flex;align-items:center;justify-content:center;padding:20px;';
        overlay.innerHTML = `
            <div style="background:white;border-radius:8px;width:100%;max-width:820px;max-height:92vh;display:flex;flex-direction:column;overflow:hidden;box-shadow:0 10px 40px rgba(0,0,0,0.3);">
                <div style="display:flex;justify-content:space-between;align-items:center;padding:10px 16px;border-bottom:1px solid #eee;background:#1a3a5c;color:white;">
                    <span style="font-size:14px;font-weight:bold;">${title || 'طباعة'}</span>
                    <div>
                        <button id="rxPrintPopupPrintBtn" style="background:#1a6b3c;color:white;border:none;border-radius:5px;padding:6px 14px;font-size:12px;cursor:pointer;margin-inline-end:8px;">🖨️ طباعة</button>
                        <button id="rxPrintPopupCloseBtn" style="background:transparent;color:white;border:1px solid rgba(255,255,255,0.5);border-radius:5px;padding:6px 12px;font-size:12px;cursor:pointer;">إغلاق ✕</button>
                    </div>
                </div>
                <iframe id="rxPrintPopupFrame" style="flex:1;border:none;width:100%;background:white;"></iframe>
            </div>
        `;
        document.body.appendChild(overlay);

        const iframe = document.getElementById('rxPrintPopupFrame');
        iframe.srcdoc = html;

        const doPrint = () => { try { iframe.contentWindow.focus(); iframe.contentWindow.print(); } catch (e) { console.error('print failed', e); } };
        document.getElementById('rxPrintPopupPrintBtn').addEventListener('click', doPrint);
        document.getElementById('rxPrintPopupCloseBtn').addEventListener('click', () => overlay.remove());
        overlay.addEventListener('click', (ev) => { if (ev.target === overlay) overlay.remove(); });

        iframe.addEventListener('load', () => setTimeout(doPrint, 400));
    }

    // ─────────────────────────────────────────────
    // RESET
    // ─────────────────────────────────────────────
    function rxReset() {
        selectedPatient = null;
        prescriptionRows = [];
        rowCounter = 0;
        rowItemsMap = {};
        window._rxPatientResults = [];
        document.getElementById('rxPatientSearch').value = '';
        document.getElementById('rxPatientResults').innerHTML = '';
        document.getElementById('rxSelectedPatient').classList.add('hidden');
        document.getElementById('rxOrderDate').value = '';
        document.getElementById('rxNotes').value = '';
        document.getElementById('rxItemsBody').innerHTML = '';
        document.getElementById('rxGrandTotal').textContent = '0.00 ج.م';

        rxFurthestStep = 0;
        if (window.rxGoToStep) window.rxGoToStep('edit');
    }

    // ─────────────────────────────────────────────
    // SET DEFAULT DATE
    // ─────────────────────────────────────────────
    function rxSetDefaultDate() {
        const dateInput = document.getElementById('rxOrderDate');
        if (dateInput && !dateInput.value) {
            dateInput.value = new Date().toISOString().split('T')[0];
        }
    }

    // ─────────────────────────────────────────────
    // INIT
    // ─────────────────────────────────────────────
    function init() {
        console.log('💊 Initializing Physician Prescription Module...');
        try {
            createPrescriptionSection();

            // Expose globals
            window.rxSearchPatient = rxSearchPatient;
            window.rxSelectPatient = rxSelectPatient;
            window.rxAddRow = rxAddRow;
            window.rxRemoveRow = rxRemoveRow;
            window.rxOnCategoryChange = rxOnCategoryChange;
            window.rxFilterItems = rxFilterItems;
            window.rxSelectItem = rxSelectItem;
            window.rxShowItemDropdown = rxShowItemDropdown;
            window.rxHideDropdown = rxHideDropdown;
            window.rxCalcRow = rxCalcRow;
            window.rxSubmitPrescription = rxSubmitPrescription;
            window.rxReset = rxReset;
            window.rxGoToStep = rxGoToStep;
            window.rxInvalidateItemsCache = rxInvalidateItemsCache;
            // Shared in-page print popup — rcm-authorization.js's final
            // authorized-bill print reuses this instead of its own new-tab
            // window.open, so both prescription prints behave identically.
            window.rxOpenPrintPopup = rxOpenPrintPopup;

            renderWizardSteps();

            // Hook into section visibility to set default date
            const observer = new MutationObserver(() => {
                const section = document.getElementById('prescriptionSection');
                if (section && !section.classList.contains('hidden')) {
                    rxSetDefaultDate();
                }
            });
            setTimeout(() => {
                const section = document.getElementById('prescriptionSection');
                if (section) observer.observe(section, { attributes: true, attributeFilter: ['class'] });
            }, 3000);

            console.log('✅ Physician Prescription Module ready (FIX: single OR patient search)');
            window.physicianPrescriptionReady = true;
        } catch(e) {
            console.error('❌ Physician Prescription Module failed:', e);
            window.physicianPrescriptionReady = false;
        }
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();