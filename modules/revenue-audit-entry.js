/**
 * revenue-audit-entry.js — Revenue Submission AUDITING module (data entry). GENERATED FILE.
 * Edit tools/revenue-audit-entry.template.js, then run: node tools/build-revenue-audit-entry.js
 *
 * An independent twin of modules/revenue.js writing to revenue_audit_entries (sql/revenue_audit_module.sql).
 * It never reads or writes revenue_entries.
 * Differences: no decree logic · no economy_prescription_number · departments limited to the auditor's
 * assignments (enforced again by RLS) · identity/timestamps stamped by the database · soft delete only ·
 * the Satellite Daycare placeholder patient is looked up, never created.
 * The RULES and LOGIC blocks are copied from revenue.js by the build script (tests/rules-drift.test.js).
 */
(function () {
    'use strict';
    window.revenueAuditEntryReady = false;

    const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
    const MODULE_ID = 'revenueauditentry';
    const SECTION_ID = 'revenueauditentrySection';
    const T_ENTRIES = 'revenue_audit_entries';
    const T_ASSIGN = 'revenue_audit_assignments';
    // false = auditors may back-fill closed months (the database has no month lock).
    const AUDIT_ENFORCE_MONTH_LOCK = true;

    // <RULES-BEGIN>
    const PHARMACY_DEPT_IDS = [2, 13, 15];
    const ICU_DEPT_ID = 4;
    const SERVICE_TYPE_DEPT_ID_MAP = {
        'تحليل دم':      10, // المعمل / LAB
        'أشعة':          11, // الأشعه / SCAN
        'أشعه تداخليه':  12, // الأشعه التداخليه / INTRV
        'باثولوجي':      17, // باثولوجي / PA
        'بنك الدم':      16, // بنك الدم / BB
        'عمليات':        9,  // العمليات / OR
        'رعايه':         ICU_DEPT_ID, // الرعايه / I.C.U — critical-care service
                                      // physically delivered by the I.C.U, whoever
                                      // collected the money (Economy, Surgery, ER…).
        // 'دواء' handled separately in onServiceTypeChange — user picks
        // among PHARMACY_DEPT_IDS rather than a single fixed value.
    };
    const SERVICE_TYPE_DEPT_IDS = [ICU_DEPT_ID];
    const SERVICE_TYPE_DEPT_KEYWORDS = [
        'العناية المركزة', 'العنايه المركزه',
        'الرعاية المركزة', 'الرعايه المركزه',
        'الرعاية', 'الرعايه',   // I.C.U recorded under its short name (dept 4)
        'زرع النخاع', 'زراعة النخاع', 'زراعة نخاع',
        'العمليات',
        'الطوارئ',
        'الاقتصادي',
        'الجراحات', 'الجراحه',
        'طب الأطفال', 'الاطفال',
        'قسم الداخلي اورام', 'الداخلي أورام', 'داخلي اورام',
        'العيادات الخارجية', 'العيادات الخارجيه',
    ];
    const SERVICE_TYPES = [
        'دواء', 'تحليل دم', 'أشعة', 'أشعه تداخليه', 'باثولوجي',
        'بنك الدم', 'عمليات', 'رعايه', 'مستلزمات', 'إقامة', 'رسوم مرافق', 'أتعاب طبيب',
        'رسوم خدمة تمريضية', 'رسوم إشراف طبي', 'أخرى',
    ];
    const CROSS_REVENUE_DEPT_KEYWORDS = [
        'العمليات',
        'زرع النخاع', 'زراعة النخاع', 'زراعة نخاع',
        'العناية المركزة', 'العنايه المركزه',
        'الرعاية المركزة', 'الرعايه المركزه',
        'الرعاية', 'الرعايه',   // I.C.U recorded under its short name (dept 4)
    ];
    const ECONOMY_DEPT_KEYWORDS = ['الاقتصادي'];
    const SURGERY_DEPT_KEYWORDS = ['العمليات'];
    const SURGERY_KINDS = { surgery: 'جراحه', endoscopy: 'مناظير' };
    const CONTRACTOR_OPTIONS = ['Avicenna', 'Sphinex', 'New Giza Hospital'];
    const CONTRACTOR_OTHER_VALUE = 'Other';
    const SATELLITE_DAYCARE_DEPT_NAME = 'Satellite Daycare';
    const SATELLITE_PATIENT_NAME = 'Satellite Daycare Patient';
    const SATELLITE_FIXED_CATEGORY_ID = 2;
    const LARGE_REVENUE_CONFIRM_THRESHOLD = 100000;
    const REVENUE_ENTRY_GRACE_DAYS = 3;
    const PINNED_CATEGORY_ORDER = [4, 1, 6, 2];
    // <RULES-END>

    let departments = [];
    let financialCategories = [];
    let assignedDeptIds = null;            // null = every department (owner); [] = none assigned
    let editingId = null;
    let editingLinkedCrossId = null;
    let editingOriginalRevenueDate = null;
    let _isSaving = false;
    let _satellitePatient = null;
    let patientSearchTimeout = null;
    let _lastList = [];

    const $ = id => document.getElementById(id);
    const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const hdr = () => (window.getHeaders ? window.getHeaders() : {});
    const toast = (m, t) => (window.showToast ? window.showToast(m, t) : console.log(`[${t}] ${m}`));
    const isOwner = () => !!(window.AccessControl && window.AccessControl.isOwner && window.AccessControl.isOwner());
    const currentUserId = () => (window.currentUser && window.currentUser.user && window.currentUser.user.id) || null;

    // <LOGIC-BEGIN>
    function todayISO() {
        const d = new Date();
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }

    function minAllowedRevenueDateISO() {
        const d = new Date();
        // While we're still inside the grace window (day <= 3), the floor is
        // the 1st of LAST month; otherwise it's the 1st of THIS month.
        // new Date(y, m-1, 1) rolls back across a year boundary correctly
        // (e.g. month -1 in January becomes December of the prior year).
        const monthStart = d.getDate() <= REVENUE_ENTRY_GRACE_DAYS
            ? new Date(d.getFullYear(), d.getMonth() - 1, 1)
            : new Date(d.getFullYear(), d.getMonth(), 1);
        return `${monthStart.getFullYear()}-${String(monthStart.getMonth() + 1).padStart(2, '0')}-01`;
    }

    function isRealCalendarDate(dateStr) {
        if (typeof dateStr !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
        const [y, m, d] = dateStr.split('-').map(Number);
        if (y < 2000 || y > 2100) return false; // guards against typos like 0026
        if (m < 1 || m > 12) return false;
        const dt = new Date(y, m - 1, d);
        return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
    }

    function validateRevenueDate(dateStr, { isEdit = false, unchanged = false } = {}) {
        if (!isRealCalendarDate(dateStr)) {
            return 'تاريخ الإيراد غير صالح — الرجاء التأكد من اليوم والشهر والسنة كاملين وبشكل صحيح';
        }
        if (dateStr > todayISO()) {
            return 'لا يمكن تسجيل إيراد بتاريخ في المستقبل — التاريخ المدخل بعد تاريخ اليوم';
        }
        if (AUDIT_ENFORCE_MONTH_LOCK && !(isEdit && unchanged) && dateStr < minAllowedRevenueDateISO()) {
            return 'لا يمكن تسجيل إيراد بتاريخ يقع في شهر سابق — الشهور السابقة مقفلة، الرجاء اختيار تاريخ ضمن الشهر الحالي';
        }
        return null;
    }

    function isServiceTypeDept(deptName, deptId) {
        if (deptId !== null && deptId !== undefined && deptId !== ''
            && SERVICE_TYPE_DEPT_IDS.includes(Number(deptId))) return true;
        if (!deptName) return false;
        // The Economy department is being renamed to "Private Patients Department".
        if (/private\s*patient/i.test(deptName)) return true;
        return SERVICE_TYPE_DEPT_KEYWORDS.some(kw => deptName.includes(kw));
    }

    function isEconomyDept(deptName) {
        if (!deptName) return false;
        // Old name "الاقتصادي" and the new name "Private Patients Department" (a typo'd
        // "Departement" is tolerated too) both identify the same department.
        if (/private\s*patient/i.test(deptName)) return true;
        return ECONOMY_DEPT_KEYWORDS.some(kw => deptName.includes(kw));
    }

    function isSurgeryDept(dept) {
        return !!dept && !!dept.name_ar && SURGERY_DEPT_KEYWORDS.some(kw => dept.name_ar.includes(kw));
    }

    function isSatelliteDaycareDept(dept) {
        return !!dept && dept.name_ar === SATELLITE_DAYCARE_DEPT_NAME;
    }

    function isCrossRevenueDept(deptName) {
        if (!deptName) return false;
        return CROSS_REVENUE_DEPT_KEYWORDS.some(kw => deptName.includes(kw));
    }

    function audOnServiceTypeChange(preserveDeptId) {
        const val   = document.getElementById('audServiceType')?.value;
        const other = document.getElementById('audServiceTypeOther');
        if (val === 'أخرى') {
            other?.classList.remove('hidden');
        } else if (other) {
            other.classList.add('hidden');
            other.value = '';
        }

        const providingSection = document.getElementById('audProvidingSection');
        const psel = document.getElementById('audProvidingDept');
        const hint = document.getElementById('audProvidingHint');
        if (!providingSection || !psel) return;

        const mainId = parseInt(document.getElementById('audDepartment').value) || null;
        const mainDept = departments.find(d => d.id === mainId);

        // ── Economy department: unified handling ────────────────────────────
        // Economy never uses audProvidingSection / the generic
        // cross-revenue mechanism (that's what caused the earlier attribution
        // bug — it force-nulled economy_actual_department_id). Instead, the
        // SAME service-type → department mapping that would normally drive
        // audProvidingSection is applied directly to
        // audEconomySection, so staff set service type ONCE and the
        // "actual department" is derived automatically — no second manual
        // step, and no separate providing-department row is ever created.
        //   - Mapped service types (تحليل دم/أشعة/أشعه تداخليه/باثولوجي/بنك
        //     الدم): auto-filled and locked, same as the old providing-dept
        //     auto-fill used to do.
        //   - 'دواء': the one genuinely ambiguous case (3 pharmacies) — shown
        //     as an editable dropdown restricted to just the pharmacies.
        //   - Everything else (إقامة / مستلزمات / رسوم مرافق / أتعاب طبيب /
        //     رسوم خدمة تمريضية / رسوم إشراف طبي / أخرى — fees intrinsic to
        //     Economy admission itself, not delivered by another physical
        //     department): section stays hidden; economy_actual_department_id
        //     defaults to Economy's own id at save time (see
        //     _doSaveRevenueEntry) — correct and expected, no user input
        //     needed.
        if (mainDept && isEconomyDept(mainDept.name_ar)) {
            providingSection.classList.add('hidden');
            psel.value = '';
            psel.disabled = false;
            psel.classList.remove('bg-gray-100', 'text-gray-500');

            const econSection = document.getElementById('audEconomySection');
            const econSel     = document.getElementById('audEconomyActualDept');
            const econHint    = document.getElementById('audEconomyHint');
            if (!econSection || !econSel) return;

            const lockEcon = (deptId) => {
                const d = departments.find(dep => dep.id === deptId);
                econSection.classList.remove('hidden');
                econSel.innerHTML = `<option value="${deptId}">${d ? d.name_ar : deptId}</option>`;
                econSel.value = String(deptId);
                econSel.disabled = true;
                econSel.classList.add('bg-gray-100', 'text-gray-500');
                if (econHint) econHint.textContent = 'تم تحديد القسم الفعلي تلقائياً حسب نوع الخدمة — لا يمكن تغييره يدوياً.';
            };
            const hideEcon = () => {
                econSection.classList.add('hidden');
                econSel.value = '';
                econSel.disabled = false;
                econSel.classList.remove('bg-gray-100', 'text-gray-500');
            };

            if (val === 'دواء') {
                let ids = PHARMACY_DEPT_IDS;
                if (preserveDeptId && !ids.includes(preserveDeptId)) ids = [preserveDeptId, ...ids];
                econSection.classList.remove('hidden');
                econSel.disabled = false;
                econSel.classList.remove('bg-gray-100', 'text-gray-500');
                econSel.innerHTML = '<option value="">اختر الصيدلية</option>' + ids.map(id => {
                    const d = departments.find(dep => dep.id === id);
                    return `<option value="${id}">${d ? d.name_ar : id}</option>`;
                }).join('');
                if (preserveDeptId) econSel.value = String(preserveDeptId);
                if (econHint) econHint.textContent = 'اختر الصيدلية التي صرفت الدواء فعلياً.';
            } else if (val && SERVICE_TYPE_DEPT_ID_MAP[val] != null) {
                lockEcon(preserveDeptId || SERVICE_TYPE_DEPT_ID_MAP[val]);
            } else if (preserveDeptId) {
                // Editing a legacy entry whose economy_actual_department_id
                // doesn't match any current mapping — still show it.
                lockEcon(preserveDeptId);
            } else {
                hideEcon();
            }
            return;
        }

        const showAuto = (deptId) => {
            const d = departments.find(dep => dep.id === deptId);
            providingSection.classList.remove('hidden');
            psel.innerHTML = `<option value="${deptId}">${d ? d.name_ar : deptId}</option>`;
            psel.value = String(deptId);
            psel.disabled = true;
            psel.classList.add('bg-gray-100', 'text-gray-500');
            if (hint) hint.textContent = 'تم تحديد القسم المقدِّم تلقائياً حسب نوع الخدمة — لا يمكن تغييره يدوياً.';
        };
        const hideSection = () => {
            providingSection.classList.add('hidden');
            psel.value = '';
            psel.disabled = false;
            psel.classList.remove('bg-gray-100', 'text-gray-500');
        };

        if (val === 'دواء') {
            let ids = PHARMACY_DEPT_IDS.filter(id => id !== mainId);
            // Preserve a legacy providing-dept value that's no longer in the
            // pharmacy list, so an old entry doesn't get silently blanked.
            if (preserveDeptId && !ids.includes(preserveDeptId)) ids = [preserveDeptId, ...ids];

            if (!preserveDeptId && PHARMACY_DEPT_IDS.includes(mainId)) {
                // Main dept IS a pharmacy dispensing to itself — no cross needed.
                hideSection();
                return;
            }

            providingSection.classList.remove('hidden');
            psel.disabled = false;
            psel.classList.remove('bg-gray-100', 'text-gray-500');
            psel.innerHTML = '<option value="">اختر الصيدلية</option>' + ids.map(id => {
                const d = departments.find(dep => dep.id === id);
                return `<option value="${id}">${d ? d.name_ar : id}</option>`;
            }).join('');
            if (preserveDeptId) psel.value = String(preserveDeptId);
            if (hint) hint.textContent = 'اختر الصيدلية التي صرفت الدواء فعلياً.';
        } else if (val && SERVICE_TYPE_DEPT_ID_MAP[val] != null) {
            const mappedId = SERVICE_TYPE_DEPT_ID_MAP[val];
            const finalId  = preserveDeptId || mappedId;
            if (finalId === mainId) {
                // The mapped providing dept IS the main dept — direct entry, no cross row.
                hideSection();
            } else {
                showAuto(finalId);
            }
        } else {
            // No service type selected, or a fee-type with no dedicated
            // providing department (مستلزمات / إقامة / رسوم مرافق / أتعاب
            // طبيب / رسوم خدمة تمريضية / رسوم إشراف طبي / أخرى).
            hideSection();
        }
    }

    function arabicNumberToWords(n) {
        n = Math.floor(Number(n));
        if (!isFinite(n) || n <= 0) return 'صفر';
        const ones = ['', 'واحد', 'اثنان', 'ثلاثة', 'أربعة', 'خمسة', 'ستة', 'سبعة', 'ثمانية', 'تسعة',
            'عشرة', 'أحد عشر', 'اثنا عشر', 'ثلاثة عشر', 'أربعة عشر', 'خمسة عشر', 'ستة عشر',
            'سبعة عشر', 'ثمانية عشر', 'تسعة عشر'];
        const tens = ['', '', 'عشرون', 'ثلاثون', 'أربعون', 'خمسون', 'ستون', 'سبعون', 'ثمانون', 'تسعون'];
        const hundreds = ['', 'مائة', 'مائتان', 'ثلاثمائة', 'أربعمائة', 'خمسمائة', 'ستمائة', 'سبعمائة', 'ثمانمائة', 'تسعمائة'];
        // [singular, dual, plural]
        const scales = [null, ['ألف', 'ألفان', 'آلاف'], ['مليون', 'مليونان', 'ملايين'], ['مليار', 'ملياران', 'مليارات']];

        function below1000(x) {
            const parts = [];
            const h = Math.floor(x / 100), r = x % 100;
            if (h) parts.push(hundreds[h]);
            if (r) {
                if (r < 20) parts.push(ones[r]);
                else {
                    const u = r % 10, t = Math.floor(r / 10);
                    parts.push(u ? ones[u] + ' و' + tens[t] : tens[t]);
                }
            }
            return parts.join(' و');
        }

        const groups = [];
        let rest = n, i = 0;
        while (rest > 0 && i < scales.length) {
            const g = i === scales.length - 1 ? rest : rest % 1000; // anything above billions stays in the top group
            rest = i === scales.length - 1 ? 0 : Math.floor(rest / 1000);
            if (g) {
                let txt;
                if (i === 0) txt = below1000(g);
                else if (g === 1) txt = scales[i][0];
                else if (g === 2) txt = scales[i][1];
                else if (g <= 10) txt = below1000(g) + ' ' + scales[i][2];
                else txt = below1000(g) + ' ' + scales[i][0];
                groups.unshift(txt);
            }
            i++;
        }
        return groups.join(' و');
    }

    function revenueAmountInArabicWords(value) {
        const [intStr, decStr] = Number(value).toFixed(2).split('.');
        const pounds = parseInt(intStr, 10);
        const piasters = parseInt(decStr, 10);
        let txt = arabicNumberToWords(pounds) + ' جنيه';
        if (piasters > 0) txt += ' و' + arabicNumberToWords(piasters) + ' قرش';
        return txt;
    }

    function applySatellitePatientMode(on) {
        const searchEl = document.getElementById('audPatientSearch');
        const idEl     = document.getElementById('audPatientId');
        const noteEl   = document.getElementById('audSatellitePatientNote');
        if (!searchEl || !idEl) return;
        if (on) {
            searchEl.readOnly = true;
            searchEl.classList.add('bg-gray-100', 'text-gray-500');
            noteEl?.classList.remove('hidden');
            document.getElementById('audPatientDropdown')?.classList.add('hidden');
            // Show the label immediately; the id is filled in as soon as it resolves
            // (and is re-checked again at save time, so a slow lookup can never lose it).
            searchEl.value = SATELLITE_PATIENT_NAME;
            ensureSatellitePatient().then(p => {
                // Still on Satellite Daycare? (user may have switched department meanwhile)
                if (searchEl.readOnly) {
                    idEl.value = p.id;
                    searchEl.value = `${p.name} (${p.national_id || ''})`;
                }
            }).catch(err => {
                console.error(err);
                window.showToast(err.message, 'error');
            });
        } else {
            const wasSatellite = searchEl.readOnly;
            searchEl.readOnly = false;
            searchEl.classList.remove('bg-gray-100', 'text-gray-500');
            noteEl?.classList.add('hidden');
            if (wasSatellite) { searchEl.value = ''; idEl.value = ''; }
        }
    }

    function applySatelliteCategoryMode(on) {
        const sel    = document.getElementById('audFinancialCategory');
        const noteEl = document.getElementById('audSatelliteCategoryNote');
        if (!sel) return;
        if (on) {
            sel.value = String(SATELLITE_FIXED_CATEGORY_ID);
            sel.disabled = true;
            sel.dataset.satLocked = '1';
            sel.classList.add('bg-gray-100', 'text-gray-500');
            noteEl?.classList.remove('hidden');
        } else {
            const wasLocked = sel.dataset.satLocked === '1';
            sel.disabled = false;
            delete sel.dataset.satLocked;
            sel.classList.remove('bg-gray-100', 'text-gray-500');
            noteEl?.classList.add('hidden');
            if (wasLocked) sel.value = '';
        }
    }

    function audOnContractorChange() {
        const sel = document.getElementById('audContractorName');
        if (!sel) return;
        if (sel.value === CONTRACTOR_OTHER_VALUE) {
            audOpenOtherCenterDialog();
        } else {
            document.getElementById('audContractorOtherName').value = '';
            document.getElementById('audContractorOtherChip')?.classList.add('hidden');
        }
    }

    function _showOtherCenterChip(name) {
        const chip = document.getElementById('audContractorOtherChip');
        const txt  = document.getElementById('audContractorOtherText');
        if (txt) txt.textContent = name || '';
        if (chip) chip.classList.toggle('hidden', !name);
    }

    function setContractorFromValue(value) {
        const sel = document.getElementById('audContractorName');
        const hid = document.getElementById('audContractorOtherName');
        if (!sel || !hid) return;
        if (CONTRACTOR_OPTIONS.includes(value)) {
            sel.value = value; hid.value = ''; _showOtherCenterChip('');
        } else {
            sel.value = CONTRACTOR_OTHER_VALUE; hid.value = value || ''; _showOtherCenterChip(value || '');
        }
    }

    function audOpenOtherCenterDialog() {
        document.getElementById('audOtherCenterDialogOverlay')?.remove();
        const current = document.getElementById('audContractorOtherName')?.value || '';
        const overlay = document.createElement('div');
        overlay.id = 'audOtherCenterDialogOverlay';
        overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:10000;display:flex;align-items:center;justify-content:center;padding:16px;';
        overlay.innerHTML = `
            <div dir="rtl" style="background:#fff;border-radius:12px;max-width:420px;width:100%;padding:20px;box-shadow:0 10px 30px rgba(0,0,0,.25);">
                <h3 style="font-weight:700;font-size:16px;margin-bottom:6px;">اسم المركز المحوِّل</h3>
                <p style="font-size:12px;color:#6b7280;margin-bottom:10px;">الصق أو اكتب اسم المركز الذي تم تحويل المريض منه.</p>
                <input type="text" id="audOtherCenterNameInput" autocomplete="off"
                       style="width:100%;padding:8px;border:1px solid #d1d5db;border-radius:8px;" placeholder="اسم المركز">
                <div style="display:flex;gap:8px;margin-top:14px;">
                    <button type="button" id="audOtherCenterOkBtn" style="flex:1;background:#059669;color:#fff;padding:8px;border-radius:8px;">تأكيد</button>
                    <button type="button" id="audOtherCenterCancelBtn" style="flex:1;background:#d1d5db;color:#374151;padding:8px;border-radius:8px;">إلغاء</button>
                </div>
            </div>`;
        document.body.appendChild(overlay);
        const input = document.getElementById('audOtherCenterNameInput');
        input.value = current;
        input.focus();
        const close = () => overlay.remove();
        const confirmName = () => {
            const name = input.value.trim();
            if (!name) { input.style.borderColor = '#dc2626'; return; }
            document.getElementById('audContractorOtherName').value = name;
            _showOtherCenterChip(name);
            close();
        };
        document.getElementById('audOtherCenterOkBtn').onclick = confirmName;
        document.getElementById('audOtherCenterCancelBtn').onclick = () => {
            // Cancelled with no name ever given → drop the "Other" selection again.
            if (!document.getElementById('audContractorOtherName').value) {
                document.getElementById('audContractorName').value = '';
                _showOtherCenterChip('');
            }
            close();
        };
        input.addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); confirmName(); } });
    }

    async function audSearchPatients() {
        const searchTerm = document.getElementById('audPatientSearch').value.trim();
        const dropdown = document.getElementById('audPatientDropdown');

        if (searchTerm.length < 2) {
            dropdown.classList.add('hidden');
            return;
        }

        const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};

        if (patientSearchTimeout) clearTimeout(patientSearchTimeout);

        patientSearchTimeout = setTimeout(async () => {
            try {
                const response = await axios.get(
                    `${SUPABASE_URL}/rest/v1/patients?select=id,name,national_id,patient_file_number&or=(name.ilike.%25${encodeURIComponent(searchTerm)}%25,national_id.ilike.%25${encodeURIComponent(searchTerm)}%25,patient_file_number.ilike.%25${encodeURIComponent(searchTerm)}%25)&limit=50&order=name.asc`,
                    { headers: headers }
                );

                const results = response.data;

                if (results.length > 0) {
                    dropdown.innerHTML = results.map(p => `
                        <div class="dropdown-item p-3 border-b cursor-pointer hover:bg-gray-100" 
                             onclick="audSelectPatient(${p.id}, '${p.name.replace(/'/g, "\\'")}', '${p.national_id}')">
                            <div class="font-semibold">${p.name}</div>
                            <div class="text-sm text-gray-600">📄 ${p.national_id} ${p.patient_file_number ? '| ملف: ' + p.patient_file_number : ''}</div>
                        </div>
                    `).join('');
                    dropdown.classList.remove('hidden');
                } else {
                    dropdown.innerHTML = '<div class="dropdown-item p-3 text-gray-500">❌ لا توجد نتائج تطابق البحث</div>';
                    dropdown.classList.remove('hidden');
                }
            } catch(e) {
                console.error('Search error:', e);
                dropdown.innerHTML = '<div class="dropdown-item p-3 text-red-500">خطأ في البحث</div>';
                dropdown.classList.remove('hidden');
            }
        }, 300);
    }
    // <LOGIC-END>

    async function ensureSatellitePatient() {
        if (_satellitePatient && _satellitePatient.id) return _satellitePatient;
        const found = await axios.get(
            `${SUPABASE_URL}/rest/v1/patients?select=id,name,national_id&name=eq.${encodeURIComponent(SATELLITE_PATIENT_NAME)}&order=id.asc&limit=1`,
            { headers: hdr() });
        if (found.data && found.data[0]) { _satellitePatient = found.data[0]; return _satellitePatient; }
        throw new Error(`لم يتم العثور على المريض الثابت «${SATELLITE_PATIENT_NAME}» في جدول المرضى — يجب أن يضيفه مسؤول النظام.`);
    }

    async function audUpdatePatientCrossBalance() {
        const box = $('audPatientCrossBalanceBox'), valEl = $('audPatientCrossBalanceValue');
        if (!box || !valEl) return;
        const patientId = $('audPatientId')?.value, mainId = $('audDepartment')?.value;
        const dept = departments.find(d => d.id === parseInt(mainId));
        if (!patientId || !mainId || !(dept && isCrossRevenueDept(dept.name_ar))) { box.classList.add('hidden'); return; }
        try {
            const res = await axios.get(`${SUPABASE_URL}/rest/v1/${T_ENTRIES}?select=total_value&patient_id=eq.${patientId}`
                + `&department_id=eq.${mainId}&sub_department_id=eq.${mainId}&deleted_at=is.null`, { headers: hdr() });
            valEl.textContent = (res.data || []).reduce((s, r) => s + (Number(r.total_value) || 0), 0).toLocaleString() + ' ج.م';
            box.classList.remove('hidden');
        } catch (e) { console.error('audit cross balance', e); box.classList.add('hidden'); }
    }

    function audOnMainDeptChange() {
        const mainId = $('audDepartment').value;
        const dept = departments.find(d => d.id === parseInt(mainId));
        const sub = $('audSubDepartment');
        if (mainId) { sub.innerHTML = `<option value="${mainId}">${esc(dept ? dept.name_ar : '')}</option>`; sub.value = mainId; }
        else sub.innerHTML = '<option value="">اختر القسم الرئيسي أولاً</option>';

        $('audProvidingSection').classList.add('hidden');
        $('audProvidingDept').value = ''; $('audProvidingDept').disabled = false;

        const needsServiceType = dept && isServiceTypeDept(dept.name_ar, dept.id);
        $('audServiceTypeSection').classList.toggle('hidden', !needsServiceType);
        if (!needsServiceType) { $('audServiceType').value = ''; $('audServiceTypeOther').value = ''; $('audServiceTypeOther').classList.add('hidden'); }

        $('audEconomySection').classList.add('hidden');
        const econ = $('audEconomyActualDept');
        econ.value = ''; econ.disabled = false; econ.classList.remove('bg-gray-100', 'text-gray-500');

        const needsContractor = isSatelliteDaycareDept(dept);
        $('audContractorSection').classList.toggle('hidden', !needsContractor);
        if (!needsContractor) $('audContractorName').value = '';

        $('audSurgerySection').classList.toggle('hidden', !isSurgeryDept(dept));
        if (!isSurgeryDept(dept)) $('audSurgeryKind').value = '';

        applySatellitePatientMode(needsContractor);
        applySatelliteCategoryMode(needsContractor);
        audUpdatePatientCrossBalance();
        audOnServiceTypeChange();
    }

    function audSelectPatient(id, name, nationalId) {
        $('audPatientSearch').value = `${name} (${nationalId})`;
        $('audPatientId').value = id;
        $('audPatientDropdown').classList.add('hidden');
        audUpdatePatientCrossBalance();
    }

    function audClearForm() {
        ['audPatientSearch', 'audPatientId', 'audValue', 'audNotes', 'audServiceTypeOther', 'audContractorOtherName',
         'audDepartment', 'audFinancialCategory', 'audServiceType', 'audProvidingDept', 'audEconomyActualDept', 'audSurgeryKind', 'audContractorName']
            .forEach(i => { const e = $(i); if (e) e.value = ''; });
        $('audContractorOtherChip')?.classList.add('hidden');
        $('audDate').value = todayISO();
        $('audDate').min = AUDIT_ENFORCE_MONTH_LOCK ? minAllowedRevenueDateISO() : '';
        $('audDate').max = todayISO();
        audOnMainDeptChange();
        $('audPatientCrossBalanceBox')?.classList.add('hidden');
        audCancelEdit(true);
    }
    function audCancelEdit(silent) {
        editingId = null; editingLinkedCrossId = null; editingOriginalRevenueDate = null;
        $('audEditIndicator')?.classList.add('hidden');
        $('audCancelEditBtn')?.classList.add('hidden');
        const b = $('audSaveBtn'); if (b) b.innerHTML = '<i class="ri-save-line"></i> تسجيل إيراد التدقيق';
        if (!silent) audClearForm();
    }

    async function audSave() {
        if (_isSaving) return;
        _isSaving = true;
        const btn = $('audSaveBtn');
        btn.disabled = true; btn.classList.add('opacity-60');
        btn.innerHTML = '<i class="ri-loader-4-line animate-spin"></i> جارٍ الحفظ...';
        try { await _doSave(); }
        finally {
            _isSaving = false;
            btn.disabled = false; btn.classList.remove('opacity-60');
            btn.innerHTML = `<i class="ri-save-line"></i> ${editingId ? 'تحديث' : 'تسجيل'} إيراد التدقيق`;
        }
    }

    async function _doSave() {
        let patientId = $('audPatientId').value;
        const revenueDate = $('audDate').value;
        const departmentId = $('audDepartment').value;
        let financialCategoryId = $('audFinancialCategory').value;
        const totalValue = $('audValue').value;
        const notes = $('audNotes').value;
        const serviceTypeVisible = !$('audServiceTypeSection').classList.contains('hidden');
        const serviceType = $('audServiceType').value || '';
        const serviceTypeOther = $('audServiceTypeOther').value.trim();
        const economyVisible = !$('audEconomySection').classList.contains('hidden');
        const economyDeptId = $('audEconomyActualDept').value || '';
        const providingVisible = !$('audProvidingSection').classList.contains('hidden');
        const providingDeptId = $('audProvidingDept').value || '';
        const contractorVisible = !$('audContractorSection').classList.contains('hidden');
        const contractorSel = $('audContractorName').value || '';
        const contractorOther = $('audContractorOtherName').value.trim();
        const contractorName = contractorSel === CONTRACTOR_OTHER_VALUE ? contractorOther : contractorSel;
        const surgeryVisible = !$('audSurgerySection').classList.contains('hidden');
        const surgeryKind = $('audSurgeryKind').value || '';

        if (departmentId && assignedDeptIds !== null && !assignedDeptIds.includes(parseInt(departmentId))) { toast('هذا القسم غير مُسند إليك للتدقيق', 'error'); return; }

        const isSatellite = isSatelliteDaycareDept(departments.find(d => d.id === parseInt(departmentId)));
        if (isSatellite) {
            financialCategoryId = String(SATELLITE_FIXED_CATEGORY_ID);
            try { const sp = await ensureSatellitePatient(); patientId = String(sp.id); $('audPatientId').value = sp.id; }
            catch (e) { toast(e.message, 'error'); return; }
        }

        if (!patientId) { toast('الرجاء اختيار مريض', 'error'); return; }
        if (!revenueDate) { toast('الرجاء اختيار تاريخ الخدمة', 'error'); return; }
        const isEdit = !!editingId;
        const dateError = validateRevenueDate(revenueDate, { isEdit, unchanged: isEdit && revenueDate === editingOriginalRevenueDate });
        if (dateError) { toast(dateError, 'error'); return; }
        if (!departmentId) { toast('الرجاء اختيار القسم الرئيسي', 'error'); return; }
        if (!financialCategoryId) { toast('الرجاء اختيار الفئة المالية', 'error'); return; }
        const cat = financialCategories.find(c => String(c.id) === String(financialCategoryId));
        if (cat && cat.is_active === false && !document.querySelector('#audFinancialCategory option[data-inactive]:checked')) { toast('هذه الفئة المالية لم تعد مفعّلة، الرجاء اختيار فئة أخرى', 'error'); return; }
        if (serviceTypeVisible) {
            if (!serviceType) { toast('الرجاء اختيار نوع الخدمة المقدمة', 'error'); return; }
            if (serviceType === 'أخرى' && !serviceTypeOther) { toast('الرجاء تحديد نوع الخدمة في حقل "أخرى"', 'error'); return; }
        }
        if (economyVisible && !economyDeptId) { toast('الرجاء اختيار القسم الذي تلقى فيه المريض الخدمة فعلياً', 'error'); return; }
        if (providingVisible && !providingDeptId) { toast('الرجاء اختيار القسم الذي قدّم الخدمة فعلياً', 'error'); return; }
        if (contractorVisible && !contractorSel) { toast('الرجاء اختيار اسم المتعاقد', 'error'); return; }
        if (contractorVisible && contractorSel === CONTRACTOR_OTHER_VALUE && !contractorOther) { toast('الرجاء كتابة اسم المركز المحوِّل (Other)', 'error'); audOpenOtherCenterDialog(); return; }
        if (surgeryVisible && !surgeryKind) { toast('الرجاء اختيار تصنيف الخدمة: جراحه أو مناظير', 'error'); return; }
        const value = parseFloat(totalValue);
        if (!totalValue || !(value > 0)) { toast('الرجاء إدخال قيمة صحيحة للإيراد', 'error'); return; }
        if (value > LARGE_REVENUE_CONFIRM_THRESHOLD
            && !confirm('⚠️ تنبيه: قيمة الإيراد كبيرة\n\n' + value.toLocaleString('en-US') + ' ج.م\n(' + revenueAmountInArabicWords(value) + ' فقط لا غير)\n\nهل أنت متأكد من صحة هذا المبلغ؟')) { $('audValue').focus(); return; }

        const mainId = parseInt(departmentId);
        const nameOf = id => departments.find(d => d.id === id)?.name_ar || '-';
        const headers = hdr();

        if (!editingId && !isSatellite) {
            try {
                const r = await axios.get(`${SUPABASE_URL}/rest/v1/${T_ENTRIES}?select=department_id,sub_department_id,service_type,service_type_other,providing_department_id`
                    + `&patient_id=eq.${parseInt(patientId)}&revenue_date=eq.${revenueDate}&deleted_at=is.null`, { headers });
                const prior = (r.data || []).filter(x => x.department_id === x.sub_department_id);
                if (prior.length) {
                    const lines = prior.map(x => `• من قسم: ${nameOf(x.department_id)}`
                        + (x.service_type && x.providing_department_id ? ` — بخدمة: ${x.service_type === 'أخرى' && x.service_type_other ? x.service_type_other : x.service_type} — القسم المقدّم: ${nameOf(x.providing_department_id)}` : ''));
                    if (!confirm(`⚠️ تنبيه: سجّلتَ من قبل إيراد تدقيق لنفس المريض في نفس التاريخ (${revenueDate}):\n\n${lines.join('\n')}\n\nتأكد أنه ليس تكراراً. OK للمتابعة، Cancel للتراجع.`)) return;
                }
            } catch (e) { console.error('audit duplicate check failed (non-blocking)', e); }
        }

        // created_by / created_at are stamped by the database trigger, never sent.
        const base = { patient_id: parseInt(patientId), revenue_date: revenueDate, financial_category_id: parseInt(financialCategoryId),
            notes: notes || null, contractor_name: contractorVisible ? contractorName : null };
        const post = row => axios.post(`${SUPABASE_URL}/rest/v1/${T_ENTRIES}?select=id`, row, { headers: { ...headers, Prefer: 'return=representation' } });
        const patch = (id, row) => axios.patch(`${SUPABASE_URL}/rest/v1/${T_ENTRIES}?id=eq.${id}`, row, { headers });
        const svcOther = serviceType === 'أخرى' ? serviceTypeOther : null;

        try {
            if (providingVisible) {
                // Cross-revenue: one submission = two linked rows, as in revenue.js.
                const providingId = parseInt(providingDeptId);
                const direct = { ...base, department_id: mainId, sub_department_id: mainId, total_value: value,
                    service_type: serviceType || null, service_type_other: svcOther, economy_actual_department_id: null, providing_department_id: providingId };
                if (surgeryVisible) direct.surgery_service_kind = surgeryKind; else if (editingId) direct.surgery_service_kind = null;
                const cross = { ...base, department_id: providingId, sub_department_id: mainId, total_value: value,
                    service_type: serviceType || null, service_type_other: svcOther, economy_actual_department_id: null, providing_department_id: null,
                    notes: (notes ? notes + ' | ' : '') + `تتبع متقاطع — قدّمها: ${nameOf(providingId)} ← حصّلها: ${nameOf(mainId)}` };
                if (editingId) {
                    await patch(editingId, direct);
                    if (editingLinkedCrossId) await patch(editingLinkedCrossId, cross);
                    else {
                        const cid = (await post(cross)).data?.[0]?.id;
                        if (cid) { await patch(editingId, { linked_entry_id: cid }); await patch(cid, { linked_entry_id: editingId }); }
                    }
                    toast('✅ تم تحديث إيراد التدقيق وقيد التتبع المتقاطع', 'success');
                } else {
                    const directId = (await post(direct)).data?.[0]?.id;
                    const crossId = (await post({ ...cross, linked_entry_id: directId })).data?.[0]?.id;
                    if (directId && crossId) await patch(directId, { linked_entry_id: crossId });
                    toast('✅ تم تسجيل إيراد التدقيق وقيد التتبع المتقاطع', 'success');
                }
            } else {
                const row = { ...base, department_id: mainId, sub_department_id: mainId, total_value: value, providing_department_id: null,
                    service_type: serviceTypeVisible ? serviceType : null, service_type_other: serviceTypeVisible ? svcOther : null };
                if (surgeryVisible) row.surgery_service_kind = surgeryKind; else if (editingId) row.surgery_service_kind = null;
                if (economyVisible && economyDeptId) row.economy_actual_department_id = parseInt(economyDeptId);
                else row.economy_actual_department_id = isEconomyDept(nameOf(mainId)) ? mainId : null;
                if (editingId) {
                    // The entry is no longer cross-revenue: retire its old tracking row.
                    if (editingLinkedCrossId) {
                        await patch(editingLinkedCrossId, { deleted_at: new Date().toISOString() });
                        row.linked_entry_id = null;
                    }
                    await patch(editingId, row); toast('تم تحديث إيراد التدقيق بنجاح', 'success');
                } else { await post(row); toast('تم تسجيل إيراد التدقيق بنجاح', 'success'); }
            }
            audClearForm(); audLoadToday(); audLoadList();
        } catch (e) {
            console.error('Audit save error:', e);
            const msg = e.response?.data?.message || e.message || '';
            toast(/row-level security/i.test(msg) ? 'غير مصرح: هذا القسم غير مُسند إليك أو ليس لديك صلاحية التسجيل' : 'خطأ في التسجيل: ' + msg, 'error');
        }
    }

    async function audEdit(id) {
        try {
            const get = async q => (await axios.get(`${SUPABASE_URL}/rest/v1/${T_ENTRIES}?${q}&deleted_at=is.null`, { headers: hdr() })).data?.[0] || null;
            let entry = await get(`select=*,patients(id,name,national_id)&id=eq.${id}`);
            if (!entry) { toast('لم يتم العثور على القيد', 'error'); return; }
            let linked = entry.linked_entry_id ? await get(`select=*&id=eq.${entry.linked_entry_id}`) : null;
            if (linked && entry.department_id !== entry.sub_department_id) [entry, linked] = [linked, entry];
            $('audPatientId').value = entry.patient_id;
            $('audPatientSearch').value = `${entry.patients?.name} (${entry.patients?.national_id})`;
            $('audDate').value = entry.revenue_date;
            $('audDate').min = !AUDIT_ENFORCE_MONTH_LOCK ? '' : entry.revenue_date < minAllowedRevenueDateISO() ? entry.revenue_date : minAllowedRevenueDateISO();
            $('audDate').max = todayISO();
            $('audDepartment').value = entry.department_id;
            audOnMainDeptChange();
            const catSel = $('audFinancialCategory');
            catSel.querySelectorAll('option[data-inactive]').forEach(o => o.remove());
            if (entry.financial_category_id != null && !catSel.querySelector(`option[value="${entry.financial_category_id}"]`)) {
                const c = financialCategories.find(x => String(x.id) === String(entry.financial_category_id));
                const opt = document.createElement('option');
                opt.value = entry.financial_category_id; opt.dataset.inactive = '1';
                opt.textContent = (c?.category_name || entry.financial_category_id) + ' (غير مفعّلة)';
                catSel.appendChild(opt);
            }
            catSel.value = entry.financial_category_id;
            if (isSatelliteDaycareDept(departments.find(d => d.id === parseInt(entry.department_id)))) {
                applySatelliteCategoryMode(true);
                $('audPatientSearch').value = `${entry.patients?.name} (${entry.patients?.national_id || ''})`;
            }
            $('audValue').value = entry.total_value;
            $('audNotes').value = entry.notes || '';
            if (entry.service_type && !$('audServiceTypeSection').classList.contains('hidden')) {
                $('audServiceType').value = entry.service_type;
                audOnServiceTypeChange(entry.economy_actual_department_id || (linked ? linked.department_id : undefined));
                if (entry.service_type === 'أخرى') $('audServiceTypeOther').value = entry.service_type_other || '';
            }
            if (!entry.service_type && entry.economy_actual_department_id && entry.economy_actual_department_id !== entry.department_id) audOnServiceTypeChange(entry.economy_actual_department_id);
            if (!$('audContractorSection').classList.contains('hidden') && entry.contractor_name) setContractorFromValue(entry.contractor_name);
            if (!$('audSurgerySection').classList.contains('hidden')) $('audSurgeryKind').value = entry.surgery_service_kind || '';
            editingId = entry.id; editingLinkedCrossId = linked ? linked.id : null; editingOriginalRevenueDate = entry.revenue_date;
            $('audEditIndicator').classList.remove('hidden');
            $('audSaveBtn').innerHTML = '<i class="ri-save-line"></i> تحديث إيراد التدقيق';
            $('audCancelEditBtn').classList.remove('hidden');
            $(SECTION_ID).scrollIntoView({ behavior: 'smooth' });
        } catch (e) { console.error(e); toast('خطأ في تحميل البيانات للتعديل', 'error'); }
    }

    async function audDelete(id) {
        if (!confirm('سيتم حذف قيد التدقيق هذا (حذف منطقي مع الاحتفاظ بالسجل). هل أنت متأكد؟')) return;
        try {
            const e = (await axios.get(`${SUPABASE_URL}/rest/v1/${T_ENTRIES}?select=id,linked_entry_id&id=eq.${id}&deleted_at=is.null`, { headers: hdr() })).data?.[0];
            if (!e) { toast('القيد غير موجود', 'error'); return; }
            const ids = [e.id, e.linked_entry_id].filter(Boolean);
            await axios.patch(`${SUPABASE_URL}/rest/v1/${T_ENTRIES}?id=in.(${ids.join(',')})&deleted_at=is.null`, { deleted_at: new Date().toISOString() }, { headers: hdr() });
            toast('تم حذف قيد التدقيق', 'success');
            if (editingId === e.id) audCancelEdit();
            audLoadToday(); audLoadList();
        } catch (err) { console.error(err); toast('تعذر الحذف: ' + (err.response?.data?.message || err.message), 'error'); }
    }

    async function audLoadToday() {
        const box = $('audTodayStats'); if (!box) return;
        try {
            const r = await axios.get(`${SUPABASE_URL}/rest/v1/${T_ENTRIES}?select=total_value,department_id,sub_department_id&revenue_date=eq.${todayISO()}&deleted_at=is.null`, { headers: hdr() });
            const direct = (r.data || []).filter(x => x.department_id === x.sub_department_id);
            const sum = direct.reduce((s, x) => s + (Number(x.total_value) || 0), 0);
            box.innerHTML = `<div class="flex justify-between p-3 bg-emerald-50 rounded-lg"><span>عدد قيود التدقيق المباشرة اليوم</span><b>${direct.length}</b></div>
                <div class="flex justify-between p-3 bg-indigo-50 rounded-lg"><span>إجمالي قيم التدقيق اليوم</span><b>${sum.toLocaleString('en-US', { maximumFractionDigits: 2 })} ج.م</b></div>`;
        } catch (e) { box.innerHTML = '<div class="text-center text-red-500 py-4">تعذر تحميل إحصائيات اليوم</div>'; }
    }

    async function audLoadList() {
        const body = $('audListBody'); if (!body) return;
        const from = $('audListFrom').value, to = $('audListTo').value, dept = $('audListDept').value;
        let q = `${SUPABASE_URL}/rest/v1/${T_ENTRIES}?select=id,revenue_date,department_id,sub_department_id,service_type,service_type_other,financial_category_id,total_value,created_at,patients(name,national_id)`
            + `&deleted_at=is.null&order=created_at.desc&limit=300`;
        if (from) q += `&revenue_date=gte.${from}`;
        if (to) q += `&revenue_date=lte.${to}`;
        if (dept && dept !== 'all') q += `&sub_department_id=eq.${dept}`;
        // "My entries": reconcilers can read everyone's rows, so filter by creator here.
        if (!isOwner() && currentUserId()) q += `&created_by=eq.${currentUserId()}`;
        try { _lastList = (await axios.get(q, { headers: hdr() })).data || []; audRenderList(); }
        catch (e) { body.innerHTML = `<tr><td colspan="9" class="p-6 text-center text-red-500">تعذر التحميل: ${esc(e.response?.data?.message || e.message)}</td></tr>`; }
    }
    function audRenderList() {
        const term = ($('audListSearch').value || '').trim().toLowerCase();
        const nm = id => departments.find(d => d.id === id)?.name_ar || '-';
        const cat = id => financialCategories.find(c => c.id === id)?.category_name || '-';
        const rows = _lastList.filter(r => !term || `${r.patients?.name || ''} ${r.patients?.national_id || ''}`.toLowerCase().includes(term));
        $('audListBody').innerHTML = rows.map(r => {
            const isCross = r.department_id !== r.sub_department_id;
            const svc = r.service_type === 'أخرى' && r.service_type_other ? r.service_type_other : (r.service_type || '-');
            return `<tr class="border-b ${isCross ? 'bg-orange-50 text-gray-500' : ''}">
                <td class="p-2">${esc(r.revenue_date)}</td><td class="p-2">${esc(r.patients?.name || '-')}<div class="text-xs text-gray-400">${esc(r.patients?.national_id || '')}</div></td>
                <td class="p-2">${esc(nm(r.department_id))}</td><td class="p-2">${esc(nm(r.sub_department_id))}</td><td class="p-2">${esc(svc)}</td>
                <td class="p-2">${esc(cat(r.financial_category_id))}</td><td class="p-2 font-semibold">${Number(r.total_value).toLocaleString('en-US')}</td>
                <td class="p-2 text-xs">${isCross ? 'تتبع متقاطع' : 'مباشر'}</td>
                <td class="p-2 whitespace-nowrap">${isCross ? '<span class="text-xs text-gray-400">عدّل من القيد المباشر</span>'
                    : `<button class="text-blue-600 ml-2" onclick="audEdit(${r.id})" aria-label="تعديل"><i class="ri-edit-line"></i></button><button class="text-red-600" onclick="audDelete(${r.id})" aria-label="حذف"><i class="ri-delete-bin-line"></i></button>`}</td></tr>`;
        }).join('') || '<tr><td colspan="9" class="p-6 text-center text-gray-400">لا توجد قيود</td></tr>';
        const direct = rows.filter(r => r.department_id === r.sub_department_id);
        $('audListSummary').textContent = `${direct.length} قيد مباشر — الإجمالي ${direct.reduce((s, r) => s + Number(r.total_value || 0), 0).toLocaleString('en-US', { maximumFractionDigits: 2 })} ج.م (قيود التتبع لا تدخل في الإجمالي)`;
    }
    function audExport() {
        if (!window.XLSX) { toast('مكتبة Excel غير محمّلة', 'error'); return; }
        const nm = id => departments.find(d => d.id === id)?.name_ar || '';
        const cat = id => financialCategories.find(c => c.id === id)?.category_name || '';
        const data = _lastList.map(r => ({ 'تاريخ الخدمة': r.revenue_date, 'المريض': r.patients?.name, 'الرقم القومي': r.patients?.national_id,
            'القسم الرئيسي': nm(r.department_id), 'القسم الفرعي': nm(r.sub_department_id), 'نوع الخدمة': r.service_type === 'أخرى' ? r.service_type_other : r.service_type,
            'الفئة المالية': cat(r.financial_category_id), 'القيمة': Number(r.total_value), 'النوع': r.department_id === r.sub_department_id ? 'مباشر' : 'تتبع متقاطع', 'وقت التسجيل': r.created_at }));
        const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(data), 'audit');
        XLSX.writeFile(wb, `revenue_audit_entries_${todayISO()}.xlsx`);
    }

    function buildSection() {
        let el = $(SECTION_ID);
        if (!el) {
            el = document.createElement('div'); el.id = SECTION_ID; el.className = 'section hidden';
            (document.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen') || document.querySelector('main') || document.body).appendChild(el);
        }
        if (el.dataset.audBuilt === '1') return el;
        el.dataset.audBuilt = '1';
        const field = (label, html) => `<div class="mb-4"><label class="block text-sm font-medium mb-2">${label}</label>${html}</div>`;
        const box = (id, color, label, html) => `<div id="${id}" class="hidden mb-4 p-3 bg-${color}-50 border border-${color}-300 rounded-xl"><label class="block text-sm font-bold mb-2 text-${color}-700">${label}</label>${html}</div>`;
        const sel = (id, first, extra = '', attrs = '') => `<select id="${id}" class="w-full p-2 border rounded-lg" ${attrs}><option value="">${first}</option>${extra}</select>`;
        el.innerHTML = `
        <div class="mb-4 p-3 rounded-lg border border-indigo-200 bg-indigo-50 text-indigo-800 text-sm">
            <b>وحدة تدقيق الإيرادات</b> — قيود مستقلة تماماً عن إيرادات RCM، تُستخدم في المطابقة.
            <div id="audAssignedInfo" class="mt-1 text-xs"></div>
        </div>
        <div class="grid md:grid-cols-2 gap-6">
            <div class="bg-white rounded-xl shadow p-6">
                <div class="flex justify-between items-center mb-4"><h2 class="text-xl font-bold">تسجيل إيراد تدقيق</h2>
                    <div id="audEditIndicator" class="hidden text-amber-600 bg-amber-50 px-3 py-1 rounded-lg text-sm">وضع التعديل</div></div>
                <div class="mb-4 relative">
                    <label class="block text-sm font-medium mb-2">البحث عن مريض *</label>
                    <input type="text" id="audPatientSearch" placeholder="ابحث بالاسم أو الرقم القومي أو رقم الملف" class="w-full p-2 border rounded-lg" autocomplete="off">
                    <input type="hidden" id="audPatientId">
                    <p id="audSatellitePatientNote" class="hidden text-xs text-amber-700 mt-2">قسم Satellite Daycare: يتم الربط تلقائياً بالمريض الثابت «${SATELLITE_PATIENT_NAME}».</p>
                    <div id="audPatientDropdown" class="absolute z-50 w-full bg-white border rounded-lg shadow-lg max-h-60 overflow-y-auto hidden" style="top:100%;left:0;right:0;"></div>
                </div>
                ${field('تاريخ تقديم الخدمة *', '<input type="date" id="audDate" class="w-full p-2 border rounded-lg">')}
                ${field('القسم الرئيسي *', sel('audDepartment', 'اختر القسم الرئيسي', '', 'onchange="audOnMainDeptChange()"'))}
                ${field('القسم الفرعي *', '<select id="audSubDepartment" class="w-full p-2 border rounded-lg bg-gray-100 text-gray-500" disabled><option value="">اختر القسم الرئيسي أولاً</option></select>')}
                <div id="audPatientCrossBalanceBox" class="hidden mb-4 p-3 bg-cyan-50 border border-cyan-300 rounded-xl text-sm flex justify-between"><span>مجموع قيود التدقيق السابقة لهذا المريض في هذا القسم</span><b id="audPatientCrossBalanceValue">0 ج.م</b></div>
                ${box('audProvidingSection', 'orange', 'القسم الذي قدّم الخدمة فعلياً *', sel('audProvidingDept', 'اختر القسم المقدِّم للخدمة') + '<p id="audProvidingHint" class="text-xs text-orange-600 mt-1"></p>')}
                ${box('audSurgerySection', 'violet', 'تصنيف الخدمة بقسم العمليات *', sel('audSurgeryKind', 'اختر: جراحه / مناظير', '<option value="surgery">جراحه</option><option value="endoscopy">مناظير</option>'))}
                ${box('audServiceTypeSection', 'teal', 'نوع الخدمة المقدمة *', sel('audServiceType', 'اختر نوع الخدمة', SERVICE_TYPES.map(t => `<option value="${t}">${t}</option>`).join(''), 'onchange="audOnServiceTypeChange()"') + '<textarea id="audServiceTypeOther" rows="2" placeholder="حدد نوع الخدمة (أخرى)..." class="hidden w-full p-2 border rounded-lg mt-2"></textarea>')}
                ${box('audEconomySection', 'sky', 'القسم الذي تلقى فيه المريض الخدمة فعلياً *', sel('audEconomyActualDept', 'اختر القسم الفعلي') + '<p id="audEconomyHint" class="text-xs text-sky-600 mt-1"></p>')}
                ${box('audContractorSection', 'amber', 'المتعاقد *', sel('audContractorName', 'اختر المتعاقد', CONTRACTOR_OPTIONS.map(c => `<option value="${c}">${c}</option>`).join('') + `<option value="${CONTRACTOR_OTHER_VALUE}">Other</option>`, 'onchange="audOnContractorChange()"')
                    + '<input type="hidden" id="audContractorOtherName"><div id="audContractorOtherChip" class="hidden mt-2 flex justify-between p-2 bg-white border rounded-lg text-sm"><span>المركز: <strong id="audContractorOtherText"></strong></span><button type="button" onclick="audOpenOtherCenterDialog()" class="text-blue-600 text-xs underline">تعديل</button></div>')}
                ${field('الفئة المالية *', sel('audFinancialCategory', 'اختر الفئة المالية') + '<p id="audSatelliteCategoryNote" class="hidden text-xs text-amber-700 mt-2">قسم Satellite Daycare: الفئة المالية ثابتة (اقتصادي).</p>')}
                ${field('قيمة الإيراد (ج.م) *', '<input type="number" id="audValue" placeholder="0.00" class="w-full p-2 border rounded-lg" step="0.01">')}
                ${field('ملاحظات', '<textarea id="audNotes" rows="2" class="w-full p-2 border rounded-lg"></textarea>')}
                <div class="flex gap-3">
                    <button onclick="audSave()" id="audSaveBtn" class="bg-emerald-600 text-white flex-1 py-2 rounded-lg hover:bg-emerald-700"><i class="ri-save-line"></i> تسجيل إيراد التدقيق</button>
                    <button onclick="audCancelEdit()" id="audCancelEditBtn" class="bg-gray-300 text-gray-700 flex-1 py-2 rounded-lg hidden">إلغاء التعديل</button>
                </div>
            </div>
            <div class="bg-white rounded-xl shadow p-6"><h2 class="text-xl font-bold mb-4">إحصائيات اليوم (تدقيقي)</h2><div id="audTodayStats" class="space-y-3"></div></div>
        </div>
        <div class="mt-6 bg-white rounded-xl shadow p-6">
            <h2 class="text-xl font-bold mb-4">قيود التدقيق التي سجّلتُها</h2>
            <div class="grid md:grid-cols-5 gap-3 mb-3">
                <input type="date" id="audListFrom" class="p-2 border rounded-lg" title="من تاريخ الخدمة"><input type="date" id="audListTo" class="p-2 border rounded-lg" title="إلى تاريخ الخدمة">
                <select id="audListDept" class="p-2 border rounded-lg"><option value="all">كل أقسامي</option></select>
                <input type="text" id="audListSearch" placeholder="بحث بالاسم / الرقم القومي" class="p-2 border rounded-lg">
                <div class="flex gap-2"><button onclick="audLoadList()" class="bg-indigo-600 text-white px-4 rounded-lg flex-1">عرض</button><button onclick="audExport()" class="bg-emerald-600 text-white px-3 rounded-lg">Excel</button></div>
            </div>
            <p id="audListSummary" class="text-sm text-gray-600 mb-2"></p>
            <div class="overflow-x-auto max-h-[480px] overflow-y-auto"><table class="w-full text-sm text-right"><thead class="bg-gray-100 sticky top-0"><tr>
                <th class="p-2">التاريخ</th><th class="p-2">المريض</th><th class="p-2">القسم الرئيسي</th><th class="p-2">القسم الفرعي</th><th class="p-2">الخدمة</th><th class="p-2">الفئة</th><th class="p-2">القيمة</th><th class="p-2">النوع</th><th class="p-2"></th></tr></thead>
                <tbody id="audListBody"></tbody></table></div>
        </div>`;
        $('audPatientSearch').addEventListener('input', () => { if (!$('audPatientSearch').readOnly) { $('audPatientId').value = ''; audSearchPatients(); } });
        document.addEventListener('click', ev => { const dd = $('audPatientDropdown'); if (dd && !dd.contains(ev.target) && ev.target !== $('audPatientSearch')) dd.classList.add('hidden'); });
        $('audListSearch').addEventListener('input', audRenderList);
        return el;
    }

    async function loadData() {
        const headers = hdr();
        const cached = window.getCachedReferenceData;
        const fetchDepts = () => axios.get(`${SUPABASE_URL}/rest/v1/departments?select=id,name_ar&is_active=eq.true&order=name_ar.asc`, { headers }).then(r => r.data);
        const fetchCats = () => axios.get(`${SUPABASE_URL}/rest/v1/financial_categories?select=*&order=category_name.asc`, { headers }).then(r => r.data);
        departments = cached ? await cached('departments_active_id_name', fetchDepts, 30 * 60 * 1000) : await fetchDepts();
        financialCategories = cached ? await cached('financial_categories', fetchCats, 30 * 60 * 1000) : await fetchCats();
        financialCategories = [...financialCategories].sort((a, b) => {
            const ai = PINNED_CATEGORY_ORDER.indexOf(a.id), bi = PINNED_CATEGORY_ORDER.indexOf(b.id);
            if (ai !== -1 && bi !== -1) return ai - bi; if (ai !== -1) return -1; if (bi !== -1) return 1;
            return (a.category_name || '').trim().localeCompare((b.category_name || '').trim(), 'ar');
        });
        if (isOwner()) assignedDeptIds = null;
        else {
            const r = await axios.get(`${SUPABASE_URL}/rest/v1/${T_ASSIGN}?select=department_id&user_id=eq.${currentUserId()}`, { headers });
            assignedDeptIds = (r.data || []).map(x => Number(x.department_id));
        }
        const visible = assignedDeptIds === null ? departments : departments.filter(d => assignedDeptIds.includes(d.id));
        const opts = list => list.map(d => `<option value="${d.id}">${esc(d.name_ar)}</option>`).join('');
        $('audDepartment').innerHTML = '<option value="">اختر القسم الرئيسي</option>' + opts(visible);
        $('audListDept').innerHTML = '<option value="all">كل أقسامي</option>' + opts(visible);
        $('audEconomyActualDept').innerHTML = '<option value="">اختر القسم الفعلي</option>' + opts(departments.filter(d => !isEconomyDept(d.name_ar)));
        $('audFinancialCategory').innerHTML = '<option value="">اختر الفئة المالية</option>' + financialCategories.filter(c => c.is_active !== false).map(c => `<option value="${c.id}">${esc(c.category_name)}</option>`).join('');
        const none = assignedDeptIds !== null && !assignedDeptIds.length;
        $('audSaveBtn').disabled = none;
        $('audAssignedInfo').textContent = none ? '⚠️ لم يتم إسناد أي قسم إليك للتدقيق بعد — تواصل مع المسؤول.'
            : assignedDeptIds === null ? 'الأقسام: جميع الأقسام (المالك)' : 'الأقسام المُسندة إليك: ' + visible.map(d => d.name_ar).join('، ');
    }

    async function audLoad() {
        if (window.AccessControl?.guard && !window.AccessControl.guard(SECTION_ID, MODULE_ID, 'تدقيق الإيرادات — إدخال')) return false;
        const el = buildSection();
        el.classList.remove('hidden');
        if (!el.dataset.audLoaded) {
            try { await loadData(); el.dataset.audLoaded = '1'; }
            catch (e) { console.error(e); el.innerHTML = `<div class="bg-white rounded-xl shadow p-6 text-red-600">تعذر تحميل وحدة التدقيق: ${esc(e.response?.data?.message || e.message)} — تأكد من تشغيل sql/revenue_audit_module.sql</div>`; el.dataset.audBuilt = '0'; return; }
            audClearForm();
        }
        audLoadToday(); audLoadList();
    }

    Object.assign(window, { audOnMainDeptChange, audOnServiceTypeChange, audOnContractorChange, audOpenOtherCenterDialog, audSave, audCancelEdit: () => audCancelEdit(),
        audEdit, audDelete, audLoadList, audExport, audSelectPatient, audSearchPatients });
    window.loadRevenueAuditEntry = audLoad;
    window.revenueAuditEntryReady = true;
})();
