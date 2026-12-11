/* patients.js — patient registry: list, search, add, edit, ID validation.
 * Moved unchanged from index.html. Functions stay global, so existing callers keep working. */
    // ===== Financial categories (single source of truth = public.financial_categories) =====
    // The dropdown VALUE is the category id. We save financial_category_id AND the clean category
    // name in financial_state, so the id is never left NULL. (index.html no longer defines this function.)
    let financialCategories = [];            // all rows (incl. inactive, so old patients still display a name)
    let financialCategoriesLoaded = false;

    function cleanCategoryName(n) { return (n || '').replace(/[\r\n\t]+/g, ' ').trim(); }
    function escHtml(v) { return String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
    function financialCategoryById(id) { return financialCategories.find(c => c.id === Number(id)) || null; }

    function financialCategoryOptionsHtml(selectedId) {
        const sel = selectedId != null && selectedId !== '' ? Number(selectedId) : null;
        const rows = financialCategories
            .filter(c => c.is_active !== false || c.id === sel)      // inactive only if it is the patient's current one
            .sort((a, b) => (a.display_order ?? 0) - (b.display_order ?? 0) || a.id - b.id);
        return '<option value="">الحالة المالية</option>' + rows.map(c =>
            `<option value="${c.id}" ${c.id === sel ? 'selected' : ''}>${escHtml(cleanCategoryName(c.category_name))}${c.is_active === false ? ' (غير مفعّل)' : ''}</option>`
        ).join('');
    }

    async function loadFinancialCategories() {
        try {
            const res = await axios.get(
                `${SUPABASE_URL}/rest/v1/financial_categories?select=id,category_name,is_active,display_order&order=display_order.asc,id.asc`,
                { headers: getHeaders() }
            );
            financialCategories = res.data || [];
            financialCategoriesLoaded = true;
            const select = document.getElementById('patientFinancialState');
            if (select) select.innerHTML = financialCategoryOptionsHtml(null);
        } catch (e) {
            console.error('Error loading financial categories:', e);
            showToast('تعذر تحميل الحالات المالية', 'error');
        }
    }

    async function loadPatients(page = 1) {
        await loadFinancialCategories();   // always fresh: new / re-activated categories appear immediately
        try {
            const pageSize = 50;
            const from = (page - 1) * pageSize;
            
            const response = await axios.get(
                `${SUPABASE_URL}/rest/v1/patients?select=*&is_active=not.is.false&order=name.asc&limit=${pageSize}&offset=${from}`, 
                { headers: getHeaders() }
            );
            
            const countResponse = await axios.head(
                `${SUPABASE_URL}/rest/v1/patients?select=id&is_active=not.is.false`, 
                { headers: { ...getHeaders(), 'Prefer': 'count=exact' } }
            );
            const totalCount = parseInt(countResponse.headers['content-range']?.split('/')[1] || '0');
            totalPatientPages = Math.ceil(totalCount / pageSize);
            currentPatientPage = page;
            
            allPatients = response.data;
            displayPatientsWithPagination(allPatients, page, totalPatientPages);
        } catch(e) {
            console.error('Error loading patients:', e);
            showToast('خطأ في تحميل المرضى', 'error');
        }
    }
    
    function financialCellHtml(p) {
        const c = financialCategoryById(p.financial_category_id);
        if (c) return escHtml(cleanCategoryName(c.category_name));
        // no category id: show the old text and flag it so it gets fixed
        return p.financial_state
            ? `${escHtml(cleanCategoryName(p.financial_state))} <span class="text-red-600 text-xs">(غير مربوط)</span>`
            : '<span class="text-red-600 text-xs">غير محدد</span>';
    }

    function displayPatientsWithPagination(patients, currentPage, totalPages) {
        window._displayedPatients = {};
        (patients || []).forEach(p => { window._displayedPatients[p.id] = p; });
        const patientsHtml = `
            <table class="w-full">
                <thead class="bg-gray-50">
                    <tr><th class="p-3 text-right">ID</th><th class="p-3 text-right">الاسم</th><th class="p-3 text-right">الرقم القومي</th><th class="p-3 text-right">رقم الملف</th><th class="p-3 text-right">الحالة المالية</th>${isAdminUser() ? '<th class="p-3 text-right">إجراءات</th>' : ''}</tr>
                </thead>
                <tbody>
                    ${patients.map(p => `<tr class="border-b"><td class="p-3">${p.id ?? '-'}</td><td class="p-3">${p.name}</td><td class="p-3">${p.national_id}</td><td class="p-3">${p.patient_file_number || '-'}</td><td class="p-3">${financialCellHtml(p)}</td>${isAdminUser() ? `<td class="p-3"><button onclick="showEditPatientModal(${p.id})" class="bg-amber-500 hover:bg-amber-600 text-white px-3 py-1 rounded text-sm flex items-center gap-1"><i class="ri-edit-line"></i><span>تعديل</span></button></td>` : ''}</tr>`).join('')}
                </tbody>
              </table>
            <div class="flex justify-between items-center mt-4 p-3">
                <button onclick="changePatientPage(${currentPage - 1})" ${currentPage === 1 ? 'disabled' : ''} class="px-4 py-2 bg-gray-200 rounded ${currentPage === 1 ? 'opacity-50' : 'hover:bg-gray-300'}">السابق</button>
                <span>الصفحة ${currentPage} من ${totalPages}</span>
                <button onclick="changePatientPage(${currentPage + 1})" ${currentPage === totalPages ? 'disabled' : ''} class="px-4 py-2 bg-gray-200 rounded ${currentPage === totalPages ? 'opacity-50' : 'hover:bg-gray-300'}">التالي</button>
            </div>
        `;
        document.getElementById('patientsList').innerHTML = patientsHtml;
    }

    function changePatientPage(newPage) {
        if(newPage >= 1 && newPage <= totalPatientPages) {
            loadPatients(newPage);
        }
    }
    
    async function doPatientSearch() {
        const term = document.getElementById('patientSearch').value.trim();
        
        if (!term) {
            loadPatients(1);
            return;
        }
        
        try {
            const enc = encodeURIComponent(term);
            // Single OR query replaces the old 3-parallel-call pattern
            const res = await axios.get(
                `${SUPABASE_URL}/rest/v1/patients` +
                `?select=*&is_active=not.is.false&order=name.asc&limit=100` +
                `&or=(name.ilike.*${enc}*,national_id.ilike.*${enc}*,patient_file_number.ilike.*${enc}*)`,
                { headers: getHeaders() }
            );
            displayPatientsWithPagination(res.data || [], 1, 1);
        } catch(e) {
            console.error('Search error:', e);
            showToast('خطأ في البحث', 'error');
        }
    }
    
    // Patient identifier rules - MUST match public.patient_identifier_problem() in the database
    // (the database trigger is the final gatekeeper; this gives the user an instant message).
    //  * Egyptian national id: 14 digits (15 tolerated, first 14 checked), starts with 2 or 3,
    //    real birth date (not in the future), valid governorate code.
    //  * Passport: 6-9 letters/digits containing at least one letter.
    // No role (admin included) bypasses these rules.
    // 5 = Helwan, 6 = 6th of October: valid for people born 2008-2011 (e.g. 30912260601583).
    const EGYPT_GOV_CODES = new Set([1,2,3,4,5,6,11,12,13,14,15,16,17,18,19,21,22,23,24,25,26,27,28,29,31,32,33,34,35,88]);

    function validatePatientIdentifier(rawValue /*, isAdmin - intentionally ignored */) {
        const value = (rawValue || '').trim();
        if (!value) return { valid: false, reason: 'الرقم القومي / الباسبور مطلوب' };

        if (/^\d+$/.test(value)) {
            if (value.length !== 14 && value.length !== 15) {
                return { valid: false, reason: 'رقم قومي غير صحيح: يجب أن يتكون من 14 رقمًا (تم إدخال ' + value.length + ' رقمًا)' };
            }
            if (value[0] !== '2' && value[0] !== '3') {
                return { valid: false, reason: 'رقم قومي غير صحيح: يجب أن يبدأ بـ 2 أو 3' };
            }
            const year  = (value[0] === '2' ? 1900 : 2000) + parseInt(value.substr(1, 2), 10);
            const month = parseInt(value.substr(3, 2), 10);
            const day   = parseInt(value.substr(5, 2), 10);
            const dob   = new Date(year, month - 1, day);
            if (dob.getFullYear() !== year || dob.getMonth() !== month - 1 || dob.getDate() !== day) {
                return { valid: false, reason: 'رقم قومي غير صحيح: تاريخ الميلاد المضمّن في الرقم غير حقيقي' };
            }
            if (dob > new Date()) {
                return { valid: false, reason: 'رقم قومي غير صحيح: تاريخ الميلاد في المستقبل' };
            }
            if (!EGYPT_GOV_CODES.has(parseInt(value.substr(7, 2), 10))) {
                return { valid: false, reason: 'رقم قومي غير صحيح: كود المحافظة غير صحيح' };
            }
            return { valid: true, value };
        }

        const up = value.toUpperCase();
        if (/^[A-Z0-9]{6,9}$/.test(up) && /[A-Z]/.test(up)) {
            return { valid: true, value: up };
        }
        return { valid: false, reason: 'صيغة غير مقبولة: أدخل رقمًا قوميًا صحيحًا (14 رقمًا يبدأ بـ 2 أو 3) أو رقم جواز سفر (6-9 أحرف/أرقام تحتوي على حرف واحد على الأقل)' };
    }

    async function addPatient() { 
        const name = document.getElementById('patientName').value.trim();
        const nationalIdRaw = document.getElementById('patientNationalId').value.trim();
        const fileNumber = document.getElementById('patientFileNumber').value.trim();
        const categoryId = parseInt(document.getElementById('patientFinancialState').value, 10);
        const category = financialCategoryById(categoryId);

        if(!name || !nationalIdRaw) {
            showToast('الاسم والرقم القومي مطلوبان', 'error');
            return;
        }
        if (!category) {
            showToast('اختر الحالة المالية للمريض', 'error');
            return;
        }

        const isAdmin = window.currentUserRole === 'admin';
        const check = validatePatientIdentifier(nationalIdRaw, isAdmin);
        if (!check.valid) {
            showToast(check.reason, 'error');
            return;
        }
        const nationalId = check.value;

        try {
            // Duplicate check applies to every user, admins included.
            const dupRes = await axios.get(
                `${SUPABASE_URL}/rest/v1/patients?select=id,name,is_active&national_id=eq.${encodeURIComponent(nationalId)}&limit=1`,
                { headers: getHeaders() }
            );
            if (dupRes.data && dupRes.data.length > 0) {
                const d0 = dupRes.data[0];
                showToast(d0.is_active === false
                    ? `هذا الرقم مسجل لمريض معطّل: ${d0.name} (رقم ${d0.id}) — اطلب من المدير إعادة تفعيله بدلًا من تسجيله من جديد`
                    : `هذا الرقم مسجل بالفعل لمريض آخر: ${d0.name}`, 'error');
                return;
            }

            await axios.post(`${SUPABASE_URL}/rest/v1/patients`, { 
                name: name, 
                national_id: nationalId, 
                patient_file_number: fileNumber || null, 
                financial_category_id: category.id,
                financial_state: cleanCategoryName(category.category_name),
                is_active: true
            }, { headers: getHeaders() }); 
            closeModal('addPatientModal'); 
            await loadPatients(currentPatientPage); 
            showToast('تمت الإضافة', 'success');
            document.getElementById('patientName').value = '';
            document.getElementById('patientNationalId').value = '';
            document.getElementById('patientFileNumber').value = '';
            document.getElementById('patientFinancialState').value = '';
        } catch(e) {
            showToast('خطأ في الإضافة: ' + (e.response?.data?.message || e.message), 'error');
        }
    }
    
    // ===== Edit patient (ADMIN ONLY) =====
    // NOTE: this is a UI-level guard. Real enforcement must also exist in the database (RLS on public.patients).
    function isAdminUser() {
        return window.currentUserRole === 'admin' && currentUserProfile && currentUserProfile.role === 'admin';
    }

    async function showEditPatientModal(id) {
        await loadFinancialCategories();
        if (!isAdminUser()) { showToast('التعديل مسموح للمدير فقط', 'error'); return; }
        const p = (window._displayedPatients || {})[id];
        if (!p) { showToast('تعذر العثور على بيانات المريض', 'error'); return; }

        // Options come from financial_categories (value = id). A patient whose id is still NULL
        // starts on "الحالة المالية" so the admin must pick the right category before saving.
        const sel = document.getElementById('editPatientFinancialState');
        sel.innerHTML = financialCategoryOptionsHtml(p.financial_category_id);
        sel.value = p.financial_category_id != null ? String(p.financial_category_id) : '';

        document.getElementById('editPatientId').value = p.id;
        document.getElementById('editPatientName').value = p.name || '';
        document.getElementById('editPatientNationalId').value = p.national_id || '';
        document.getElementById('editPatientFileNumber').value = p.patient_file_number || '';

        const m = document.getElementById('editPatientModal');
        m.classList.remove('hidden');
        m.classList.add('flex');
    }

    async function saveEditedPatient() {
        if (!isAdminUser()) { showToast('التعديل مسموح للمدير فقط', 'error'); return; }

        const id = parseInt(document.getElementById('editPatientId').value, 10);
        const name = document.getElementById('editPatientName').value.trim();
        const nationalIdRaw = document.getElementById('editPatientNationalId').value.trim();
        const fileNumber = document.getElementById('editPatientFileNumber').value.trim();
        const category = financialCategoryById(parseInt(document.getElementById('editPatientFinancialState').value, 10));

        if (!id || !name || !nationalIdRaw) {
            showToast('الاسم والرقم القومي مطلوبان', 'error');
            return;
        }
        if (!category) { showToast('اختر الحالة المالية للمريض', 'error'); return; }

        const check = validatePatientIdentifier(nationalIdRaw);
        if (!check.valid) { showToast(check.reason, 'error'); return; }
        const nationalId = check.value;

        try {
            // Duplicate check: another patient (different id) must not already have this identifier
            const dupRes = await axios.get(
                `${SUPABASE_URL}/rest/v1/patients?select=id,name&national_id=eq.${encodeURIComponent(nationalId)}&id=neq.${id}&limit=1`,
                { headers: getHeaders() }
            );
            if (dupRes.data && dupRes.data.length > 0) {
                showToast(`هذا الرقم مسجل بالفعل لمريض آخر: ${dupRes.data[0].name}`, 'error');
                return;
            }

            await axios.patch(`${SUPABASE_URL}/rest/v1/patients?id=eq.${id}`, {
                name: name,
                national_id: nationalId,
                patient_file_number: fileNumber || null,
                financial_category_id: category.id,
                financial_state: cleanCategoryName(category.category_name)
            }, { headers: { ...getHeaders(), Prefer: 'return=representation' } });

            closeModal('editPatientModal');
            const term = document.getElementById('patientSearch').value.trim();
            if (term) { await doPatientSearch(); } else { await loadPatients(currentPatientPage); }
            showToast('تم تعديل بيانات المريض', 'success');
        } catch (e) {
            showToast('خطأ في التعديل: ' + (e.response?.data?.message || e.message), 'error');
        }
    }

    async function showAddPatientModal() { 
        await loadFinancialCategories();   // always fresh: new / re-activated categories appear immediately
        const hint = document.getElementById('patientIdHint');
        if (hint) {
            hint.textContent = 'الرقم القومي: 14 رقمًا يبدأ بـ 2 أو 3 بتاريخ ميلاد وكود محافظة صحيحين. للأجانب: رقم جواز السفر (6-9 أحرف/أرقام وبه حرف واحد على الأقل). لا يُقبل رقم مكرر.';
        }
        document.getElementById('addPatientModal').classList.remove('hidden'); 
    }

