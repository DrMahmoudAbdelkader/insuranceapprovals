/* economy-admissions.js — v2 (full rebuild)
 * Daily economy-department admissions + HIS patient registry sync.
 * Requires: axios, window.getHeaders(), authenticated Supabase session.
 *
 * ============================================================
 * READ ME — ASSUMPTIONS YOU SHOULD VERIFY / SCHEMA YOU MAY NEED
 * ============================================================
 * 1) Role checks:
 *    isAdmin() -> window.currentUserRole is 'admin' or 'manager'  (same as before)
 *    isOwner() -> window.currentUserRole === 'owner'  OR  window.isAppOwner === true
 *    If your app identifies the "owner" differently (a specific user id/email,
 *    a separate flag, etc.), edit isOwner() below — it's the ONLY place that
 *    gates the pending-financial-category approval panel.
 *
 * 2) financial_categories table (as you supplied it) already has `is_active`.
 *    This module uses is_active = false as the "pending / not yet approved" state
 *    and is_active = true as "approved & visible in the dropdown". No column
 *    additions are required for this to work. If you'd rather have an explicit
 *    status column, you can add one later:
 *        ALTER TABLE public.financial_categories
 *          ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'approved';
 *    ...but it isn't required by this code.
 *
 * 3) economy_referral_physicians is no longer queried. Per your request, the
 *    "referring physician" field now pulls from the SAME economy_physicians
 *    table as the treating physician, and admin-added physicians appear in
 *    both dropdowns immediately (no approval step, per your instructions).
 *
 * 4) economy_patient_registry is checked FIRST on every search. If the patient
 *    isn't there, the HIS sync edge function is called, and the result is
 *    upserted into economy_patient_registry (on his_mr), storing only the
 *    non-null fields returned plus the full raw response in raw_his. Field
 *    names coming back from your edge function weren't fully known to me, so
 *    upsertRegistry() defensively checks several common key spellings
 *    (arabic_name / arabicName / name_ar / ARABIC_NAME, etc). If your edge
 *    function uses different keys, extend the pick(...) calls in
 *    upsertRegistry().
 *
 * 5) economy_daily_admissions columns are unchanged from the original module.
 *    english_name is captured from the registry into the form for reference,
 *    but is NOT sent to economy_daily_admissions unless you add that column:
 *        ALTER TABLE public.economy_daily_admissions ADD COLUMN english_name text;
 *    (then also add it to the `body` object in saveAdmission()).
 * ============================================================
 */
(function () {
  'use strict';

  /* ============================================================
   * CONFIG
   * ============================================================ */
  const SUPABASE_URL = window.SUPABASE_URL || 'https://gssqbqefjyxkegsfdnfd.supabase.co';
  const EDGE_URL = window.ECONOMY_HIS_SYNC_URL || `${SUPABASE_URL}/functions/v1/import-sync-economy-patient`;

  const T_ADMISSIONS    = 'economy_daily_admissions';
  const T_REGISTRY      = 'economy_patient_registry';
  const T_PHYSICIANS    = 'economy_physicians';
  const T_FINCATS       = 'financial_categories';
  const T_PROCEDURES    = 'economy_procedures';
  const T_NATIONALITIES = 'economy_nationalities';
  // The app's own patients table, matched/synced by national_id below so
  // the prescription module (which looks patients up by mr_code) can find
  // whatever patient is registered/looked-up here.
  const T_PATIENTS = 'patients';
  // patients.financial_state is NOT NULL with no HIS equivalent, so a new
  // patients row created purely from a registry sync needs a placeholder
  // value until someone reviews it in the app.
  const DEFAULT_FINANCIAL_STATE = 'State Fund';

  const VISIT_TYPE_PRESETS = [
    'CLINIC VISIT - كشف عيادة',
    'INPATIENT ADMISSION - دخول داخلي',
    'DAY CASE - حالة يوم واحد',
    'EMERGENCY VISIT - زيارة طوارئ',
    'FOLLOW UP - متابعة',
    'CHEMOTHERAPY SESSION - جلسة كيماوي',
    'RADIOTHERAPY SESSION - جلسة أشعة علاجية',
    'PROCEDURE - إجراء طبي',
    'SAMPLE COLLECTION - إستلام عينة',
    'OTHER - أخرى (اكتب يدويًا في نفس المربع)'
  ];

  const fallbackNationalities = ['EGYPT - مصر','SAUDI ARABIA - السعودية','UAE - الإمارات','KUWAIT - الكويت','QATAR - قطر','BAHRAIN - البحرين','JORDAN - الأردن','LEBANON - لبنان','SYRIA - سوريا','YEMEN - اليمن','SUDAN - السودان','NIGERIA - نيجيريا','PALESTINE - فلسطين','USA - أمريكا','LIBYA - ليبيا','OTHER ARAB - دول عربية أخرى','OTHER - أخرى'];
  const fallbackProcedures = ['UNDER OBSERVATION - تحت الملاحظة','AML','DILATION & CURETTAGE - كحت','CONSULTATION - كشف','BIOPSY - سحب عينة','CONSULTAION NEUROLOGY - كشف مخ و أعصاب','PORTACATH INSERTION - تركيب بورتاكاث','CHEMOTHERAPY DOSE - جرعة كيماوي','ANASTHESIA REVIEW','PAN HYSTERECTOMY - استئصال الرحم مع المبيضين والأنبوبين','GASTRIC CANCER - ورم بالمعده','FOLLOW UP CLINIC - إستشارة عيادة','INPATIENT ADDMISSION - حجز قسم الداخلي','SAMPLE RECIEVAL - إستلام عينة','POST OPERATIVE DRESSING CHANGE - غيار مابعد العملية','SURGERY - عملية','LABORATORY SERVICES - تحاليل','BLOOD TRANSFUSION - نقل دم','CHEMOTHERAPY DOSE CARBO- جرعة كيماوي كاربو','CHEMOTHERAPY DOSE TAXOL - جرعة كيماوي تاكسول','CHEMOTHERAPY DOSE GEMZAR - جرعة كيماوي جيمزار','IMMUNOTHERAPY DOSE KEYTRUDA - جرعة علاج مناعي كيترودا','PHESGO INJECTION - حقنة فيزجو','NILE SCAN PETCT - مركز النيل للأشعة','RADIOFREQUENCY ABLATION - علاج بالتردد الحراري','MULTIDISCIPLINARY TREATMENT COUNCIL (MDT) - عرض لجنة طبية','US BILATERAL BREAST - موجات صوتية على الثديين','CT ABDOMINAL WITH CONTRAST - أشعة مقطعية على البطن بالصبغة','US ABDOMINAL - موجات صوتية على البطن','US ABDOMINAL & PELVIC - موجات صوتية على البطن والحوض','Abdominal Paracentesis - بذل بالبطن'];

  /* ============================================================
   * UTIL
   * ============================================================ */
  const today = () => new Date().toISOString().slice(0, 10);
  const headers = () => ({ ...(window.getHeaders ? window.getHeaders() : {}), 'Content-Type': 'application/json' });
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;', "'":'&#39;' }[c]));
  const notify = (msg, type = 'info') => {
    if (window.showToast) return window.showToast(msg, type);
    if (type === 'error') console.error(msg); else console.log(msg);
    alert(msg);
  };
  const isAdmin = () => ['admin', 'manager'].includes(window.currentUserRole || '');
  // See "READ ME" note #1 above — adjust to match your real owner check.
  const isOwner = () => window.currentUserRole === 'owner' || window.isAppOwner === true;
  const fmtDate = v => (v ? String(v).slice(0, 10) : '');
  const fmtDateTime = v => (v ? String(v).slice(0, 16).replace('T', ' ') : '');

  function pick(obj, ...keys) {
    if (!obj) return null;
    for (const k of keys) {
      if (obj[k] !== undefined && obj[k] !== null && obj[k] !== '') return obj[k];
    }
    return null;
  }

  // The HMIS edge function returns date fields (birth_date, and potentially
  // last_visit_date) as DD/MM/YYYY strings straight off the HMIS form field
  // (see ddmmyyyyToIso() in index.ts, which converts this before the edge
  // function's OWN direct write to economy_patient_registry). This client
  // also upserts to the same table itself (see upsertRegistry() below), so
  // it needs the identical conversion — otherwise a Postgres `date` column
  // either rejects "10/05/1986" outright or silently misreads day/month
  // depending on the DB's datestyle setting. Already-ISO values (yyyy-mm-dd)
  // pass through unchanged.
  function ddmmyyyyToIso(value) {
    if (!value) return null;
    const s = String(value).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s; // already ISO
    const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (!m) return null; // unrecognized format — don't guess, drop it
    const [, day, month, year] = m;
    return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  }

  // HMIS returns a demonym ("Egyptian"), but the nationality dropdown is
  // seeded with country names ("EGYPT - مصر"), so a plain substring check
  // (`label.includes("egyptian")`) never matches. Normalize common HMIS
  // demonyms to the country-name token used in fallbackNationalities/
  // economy_nationalities before attempting the match.
  const DEMONYM_TO_COUNTRY = {
    egyptian: 'egypt', saudi: 'saudi arabia', emirati: 'uae', kuwaiti: 'kuwait',
    qatari: 'qatar', bahraini: 'bahrain', jordanian: 'jordan', lebanese: 'lebanon',
    syrian: 'syria', yemeni: 'yemen', sudanese: 'sudan', nigerian: 'nigeria',
    palestinian: 'palestine', american: 'usa', libyan: 'libya'
  };
  function normalizeNationality(value) {
    const s = String(value || '').trim().toLowerCase();
    return DEMONYM_TO_COUNTRY[s] || s;
  }

  /* ============================================================
   * DATA FETCHERS
   * ============================================================ */
  async function getOptions(table, displayColumn, fallbackValues) {
    try {
      const r = await axios.get(`${SUPABASE_URL}/rest/v1/${table}?select=id,${displayColumn},is_active&is_active=eq.true&order=${displayColumn}`, { headers: headers() });
      const rows = r.data || [];
      if (rows.length) return rows.map(x => ({ id: x.id, label: x[displayColumn] }));
    } catch (e) { console.warn(`Could not load ${table}; using fallback options`, e?.response?.data || e.message); }
    return fallbackValues.map(label => ({ id: null, label }));
  }

  async function fetchPhysicians() {
    try {
      const r = await axios.get(`${SUPABASE_URL}/rest/v1/${T_PHYSICIANS}?select=id,full_name,is_active&is_active=eq.true&order=full_name`, { headers: headers() });
      return (r.data || []).map(x => ({ id: x.id, label: x.full_name }));
    } catch (e) { console.warn('physicians fetch failed', e?.response?.data || e.message); return []; }
  }

  async function fetchFinancialCategories() {
    try {
      const r = await axios.get(`${SUPABASE_URL}/rest/v1/${T_FINCATS}?select=id,category_name,is_active,display_order&is_active=eq.true&order=display_order,category_name`, { headers: headers() });
      return (r.data || []).map(x => ({ id: x.id, label: x.category_name }));
    } catch (e) { console.warn('financial categories fetch failed', e?.response?.data || e.message); return []; }
  }

  async function fetchPendingCategories() {
    try {
      const r = await axios.get(`${SUPABASE_URL}/rest/v1/${T_FINCATS}?select=*&is_active=eq.false&order=created_at.desc`, { headers: headers() });
      return r.data || [];
    } catch (e) { console.warn('pending categories fetch failed', e?.response?.data || e.message); return []; }
  }

  /* ============================================================
   * MUTATIONS
   * ============================================================ */
  async function addPhysician(name) {
    if (!isAdmin()) { notify('صلاحيات المدير مطلوبة لإضافة طبيب', 'error'); return null; }
    try {
      const r = await axios.post(`${SUPABASE_URL}/rest/v1/${T_PHYSICIANS}`, { full_name: name, is_active: true }, { headers: { ...headers(), Prefer: 'return=representation' } });
      notify('تمت إضافة الطبيب بنجاح وأصبح متاحًا فورًا', 'success');
      return (r.data && r.data[0]) || { id: null, full_name: name };
    } catch (e) {
      console.error('addPhysician failed', e?.response?.data || e);
      notify(e?.response?.data?.message?.includes('duplicate') ? 'هذا الطبيب مسجل بالفعل' : 'فشلت إضافة الطبيب', 'error');
      return null;
    }
  }
  window.addEconomyPhysician = async function (name) { return addPhysician(name); };

  async function addFinancialCategoryRequest(name) {
    if (!isAdmin()) { notify('صلاحيات المدير مطلوبة لإضافة حالة مالية', 'error'); return; }
    try {
      await axios.post(`${SUPABASE_URL}/rest/v1/${T_FINCATS}`, { category_name: name, is_active: false }, { headers: { ...headers(), Prefer: 'return=representation' } });
      notify('تم إرسال الحالة المالية الجديدة لمراجعة مالك النظام. ستظهر في القائمة بعد الاعتماد.', 'success');
      if (isOwner()) await refreshPendingPanel();
    } catch (e) {
      console.error('addFinancialCategoryRequest failed', e?.response?.data || e);
      notify(e?.response?.data?.message?.includes('duplicate') ? 'هذه الحالة المالية موجودة بالفعل' : 'فشل إرسال الطلب', 'error');
    }
  }

  async function approveCategory(id) {
    try {
      await axios.patch(`${SUPABASE_URL}/rest/v1/${T_FINCATS}?id=eq.${id}`, { is_active: true }, { headers: headers() });
      notify('تم اعتماد الحالة المالية وأصبحت متاحة في القائمة', 'success');
      await refreshPendingPanel();
      const fresh = await fetchFinancialCategories();
      if (combos.financial) combos.financial.setOptions(fresh);
    } catch (e) { console.error(e); notify('فشل الاعتماد', 'error'); }
  }

  async function rejectCategory(id) {
    if (!confirm('هل تريد حذف هذه الحالة المالية المعلقة نهائيًا؟ لا يمكن التراجع.')) return;
    try {
      await axios.delete(`${SUPABASE_URL}/rest/v1/${T_FINCATS}?id=eq.${id}`, { headers: headers() });
      notify('تم حذف الحالة المالية المعلقة', 'success');
      await refreshPendingPanel();
    } catch (e) { console.error(e); notify('فشل الحذف', 'error'); }
  }

  async function upsertRegistry(raw, searchType, searchValue) {
    const his_mr = pick(raw, 'his_mr', 'mr', 'MR', 'HIS_MR', 'hisMr') || (searchType === 'mr' ? searchValue : null);
    if (!his_mr) { console.warn('No HIS MR found in HIS response; skipping registry save'); return null; }

    const payload = { his_mr };
    const fieldMap = {
      arabic_name:     pick(raw, 'arabic_name', 'arabicName', 'name_ar', 'ARABIC_NAME'),
      english_name:    pick(raw, 'english_name', 'englishName', 'name_en', 'ENGLISH_NAME'),
      national_id:     pick(raw, 'national_id', 'nationalId', 'NATIONAL_ID') || (searchType === 'national_id' ? searchValue : null),
      phone:           pick(raw, 'phone', 'mobile', 'PHONE', 'MOBILE'),
      // HMIS gives DD/MM/YYYY; the registry table's `date` columns need ISO.
      birth_date:      ddmmyyyyToIso(pick(raw, 'birth_date', 'birthDate', 'BIRTH_DATE', 'dob')),
      last_visit_date: ddmmyyyyToIso(pick(raw, 'last_visit_date', 'lastVisitDate', 'LAST_VISIT_DATE')),
      hospital_code:   pick(raw, 'hospital_code', 'hospitalCode', 'HOSPITAL_CODE'),
      visit_number:    pick(raw, 'visit_number', 'visitNumber', 'VISIT_NUMBER')
    };
    // Only include non-null fields, per requirement.
    Object.entries(fieldMap).forEach(([k, v]) => { if (v !== null && v !== undefined && v !== '') payload[k] = v; });
    payload.raw_his = raw;
    payload.last_synced_at = new Date().toISOString();

    try {
      const r = await axios.post(`${SUPABASE_URL}/rest/v1/${T_REGISTRY}?on_conflict=his_mr`, payload, {
        headers: { ...headers(), Prefer: 'resolution=merge-duplicates,return=representation' }
      });
      return (r.data && r.data[0]) || payload;
    } catch (e) {
      console.error('registry upsert failed', e?.response?.data || e);
      notify('تم جلب بيانات المريض من HIS لكن تعذر حفظها في سجل المرضى المحلي', 'error');
      return payload;
    }
  }

  // Keeps the app's own `patients` table in sync with whatever the registry
  // just learned, matched by national_id (unique there), so the
  // prescription module — which looks patients up by mr_code — can find
  // this patient right after a lookup here:
  //   1. Look up an existing patients row by national_id.
  //   2. If found, patch its mr_code to this HIS mr (only if it differs).
  //   3. If not found, insert a brand-new patients row using the extracted
  //      name / national_id / mr_code, with financial_state defaulted to
  //      DEFAULT_FINANCIAL_STATE ("State Fund") since that column is NOT
  //      NULL and the HIS registry has no equivalent field.
  // national_id is required to match/insert on; if the registry row has
  // none, there's nothing safe to do, so this just warns and returns.
  // Never throws — a sync failure here must not block the patient lookup
  // the caller is waiting on, it's a best-effort convenience sync.
  async function syncPatientsTable(registryRow) {
    if (!registryRow) return;

    const nationalId = String(pick(registryRow, 'national_id') || '').trim();
    const mrCode = pick(registryRow, 'his_mr', 'mr', 'MR');

    if (!nationalId) {
      console.warn('syncPatientsTable: no national_id on registry row; skipping patients-table sync', registryRow);
      return;
    }
    if (!mrCode) {
      console.warn('syncPatientsTable: no his_mr/mr on registry row; skipping patients-table sync', registryRow);
      return;
    }

    try {
      const searchResp = await axios.get(
        `${SUPABASE_URL}/rest/v1/${T_PATIENTS}?select=id,mr_code&national_id=eq.${encodeURIComponent(nationalId)}&limit=1`,
        { headers: headers() }
      );
      const existing = (searchResp.data && searchResp.data[0]) || null;

      if (existing) {
        if (existing.mr_code === mrCode) return; // already in sync
        await axios.patch(
          `${SUPABASE_URL}/rest/v1/${T_PATIENTS}?id=eq.${existing.id}`,
          { mr_code: mrCode },
          { headers: headers() }
        );
        return;
      }

      const name = pick(registryRow, 'arabic_name', 'english_name') || nationalId;
      await axios.post(
        `${SUPABASE_URL}/rest/v1/${T_PATIENTS}`,
        { national_id: nationalId, name, financial_state: DEFAULT_FINANCIAL_STATE, mr_code: mrCode },
        { headers: { ...headers(), Prefer: 'return=representation' } }
      );
    } catch (e) {
      console.warn('syncPatientsTable failed', e?.response?.data || e.message);
      // Non-fatal by design — see comment above.
    }
  }

  async function saveAdmission(ev) {
    ev.preventDefault();
    const val = id => { const el = document.getElementById(id); return el && el.value.trim() ? el.value.trim() : null; };

    const physicianId  = combos.physician.getValue();
    const referralId   = combos.referral.getValue();
    const procedureVal = combos.procedure.getValue() || combos.procedure.getLabel();
    const financialVal = combos.financial.getValue();
    const nationalityVal = combos.nationality.getValue() || combos.nationality.getLabel();
    const visitTypeVal = combos.visitType.getLabel();

    const body = {
      his_mr: val('econHisMr') || (document.getElementById('econSearchType').value === 'mr' ? val('econSearchValue') : null),
      local_patient_id: val('econLocalPatientId'),
      arabic_name: val('econArabicName'),
      national_id: val('econNationalId'),
      phone: val('econPhone'),
      birth_date: val('econBirthDate'),
      last_visit_date: val('econLastVisit'),
      nationality: nationalityVal,
      physician_id: physicianId,
      referring_physician_id: referralId,
      procedure_name: procedureVal,
      financial_status: financialVal,
      room_number: val('econRoom'),
      visit_type: visitTypeVal,
      diagnosis: val('econDiagnosis'),
      admission_date: val('econAdmissionDate') || today()
    };

    const missing = [];
    if (!body.arabic_name) missing.push('الاسم بالعربي');
    if (!body.national_id) missing.push('الرقم القومي');
    if (!body.physician_id) missing.push('الطبيب المعالج');
    if (!body.procedure_name) missing.push('الإجراء / العلاج');
    if (!body.financial_status) missing.push('الحالة المالية');
    if (missing.length) return notify(`يرجى إكمال الحقول التالية: ${missing.join('، ')}`, 'error');

    const btn = document.getElementById('econSaveBtn');
    if (btn) { btn.disabled = true; btn.textContent = 'جارٍ الحفظ...'; }
    try {
      await axios.post(`${SUPABASE_URL}/rest/v1/${T_ADMISSIONS}`, body, { headers: { ...headers(), Prefer: 'return=representation' } });
      notify('تم حفظ المريض ضمن دخول اليوم بنجاح ✓', 'success');
      resetForm();
      await loadAdmissions(currentFilters);
    } catch (e) {
      console.error(e?.response?.data || e);
      notify(e?.response?.data?.message || 'فشل حفظ بيانات الدخول', 'error');
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '💾 حفظ دخول اليوم'; }
    }
  }

  async function loadAdmissions(filters = {}) {
    const box = document.getElementById('econTableBox');
    if (!box) return;
    box.innerHTML = '<div class="ea-loading">جارٍ تحميل البيانات...</div>';
    const from = filters.from || today();
    const to = filters.to || filters.from || today();
    let query = `select=*&order=created_at.desc&limit=500&admission_date=gte.${from}&admission_date=lte.${to}`;
    if (filters.physician)  query += `&physician_id=eq.${encodeURIComponent(filters.physician)}`;
    if (filters.referral)   query += `&referring_physician_id=eq.${encodeURIComponent(filters.referral)}`;
    if (filters.financial)  query += `&financial_status=eq.${encodeURIComponent(filters.financial)}`;
    if (filters.procedure)  query += `&procedure_name=eq.${encodeURIComponent(filters.procedure)}`;

    try {
      const r = await axios.get(`${SUPABASE_URL}/rest/v1/${T_ADMISSIONS}?${query}`, { headers: headers() });
      lastRows = r.data || [];
      applyTextSearchAndRender();
    } catch (e) {
      box.innerHTML = '<div class="ea-error">تعذر تحميل البيانات. حاول تحديث الصفحة.</div>';
      console.error(e?.response?.data || e);
    }
  }

  /* ============================================================
   * STATE
   * ============================================================ */
  let combos = {};
  let physicianOptionsCache = [];
  let lastRows = [];
  let currentFilters = { from: today(), to: today() };
  let currentSort = { key: 'created_at', dir: 'desc' };

  function labelFor(list, id, fallback) {
    if (!id) return fallback || '';
    const m = (list || []).find(o => String(o.id) === String(id));
    return m ? m.label : (fallback || id);
  }

  /* ============================================================
   * SEARCHABLE COMBOBOX COMPONENT
   * ============================================================ */
  function createCombobox(cfg) {
    const {
      key, label, required = true, placeholder = 'اكتب للبحث...',
      allowCustom = false, onAdd = null, addLabel = '+ إضافة جديد'
    } = cfg;
    let options = cfg.options || [];
    const inputId = `${key}Input`, hiddenId = `${key}Value`, listId = `${key}List`, wrapId = `${key}Wrap`;

    const html = `
      <div class="ea-field" id="${wrapId}">
        <label class="ea-label" for="${inputId}">${esc(label)}${required ? ' <span class="ea-req">*</span>' : ''}</label>
        <div class="ea-combo-row">
          <div class="ea-combo">
            <input type="text" id="${inputId}" class="ea-input" autocomplete="off" placeholder="${esc(placeholder)}" />
            <input type="hidden" id="${hiddenId}">
            <div class="ea-combo-list hidden" id="${listId}"></div>
          </div>
          ${onAdd ? `<button type="button" class="ea-add-btn" id="${key}AddBtn" title="${esc(addLabel)}">＋</button>` : ''}
        </div>
      </div>`;

    function renderList(filter = '') {
      const list = document.getElementById(listId);
      if (!list) return;
      const f = filter.trim().toLowerCase();
      const filtered = f ? options.filter(o => o.label.toLowerCase().includes(f)) : options;
      if (!filtered.length) {
        list.innerHTML = `<div class="ea-combo-empty">${allowCustom ? 'لا نتائج مطابقة — سيتم استخدام النص المكتوب كما هو' : 'لا نتائج مطابقة'}</div>`;
      } else {
        list.innerHTML = filtered.slice(0, 60).map(o =>
          `<div class="ea-combo-opt" data-id="${esc(o.id ?? o.label)}" data-label="${esc(o.label)}">${esc(o.label)}</div>`
        ).join('');
      }
      list.classList.remove('hidden');
    }

    function select(id, lbl) {
      const inp = document.getElementById(inputId), hid = document.getElementById(hiddenId), list = document.getElementById(listId), wrap = document.getElementById(wrapId);
      if (inp) inp.value = lbl;
      if (hid) hid.value = id;
      if (list) list.classList.add('hidden');
      if (wrap) wrap.classList.remove('ea-field-error');
    }

    function wire() {
      const input = document.getElementById(inputId);
      const list = document.getElementById(listId);
      if (!input || !list) return;
      input.addEventListener('focus', () => renderList(input.value));
      input.addEventListener('input', () => {
        renderList(input.value);
        const hid = document.getElementById(hiddenId);
        if (hid) hid.value = allowCustom ? input.value.trim() : '';
      });
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') list.classList.add('hidden');
      });
      input.addEventListener('blur', () => setTimeout(() => list.classList.add('hidden'), 150));
      list.addEventListener('mousedown', (e) => {
        const opt = e.target.closest('.ea-combo-opt');
        if (!opt) return;
        select(opt.dataset.id, opt.dataset.label);
      });
      if (onAdd) {
        const btn = document.getElementById(`${key}AddBtn`);
        if (btn) btn.addEventListener('click', async () => {
          const name = prompt(`أدخل اسم ${label} الجديد:`);
          if (!name || !name.trim()) return;
          await onAdd(name.trim());
        });
      }
    }

    return {
      html, wire,
      setOptions(newOpts) { options = newOpts || []; },
      getOptionsList() { return options; },
      getValue() { const el = document.getElementById(hiddenId); return el && el.value ? el.value : null; },
      getLabel() { const el = document.getElementById(inputId); return el && el.value ? el.value : null; },
      setSelected(id, lbl) { if (id != null || lbl) select(id ?? lbl, lbl ?? String(id ?? '')); },
      clear() {
        const inp = document.getElementById(inputId), hid = document.getElementById(hiddenId);
        if (inp) inp.value = ''; if (hid) hid.value = '';
      }
    };
  }

  /* ============================================================
   * STYLES
   * ============================================================ */
  function injectStyles() {
    if (document.getElementById('ea-styles')) return;
    const style = document.createElement('style');
    style.id = 'ea-styles';
    style.textContent = `
      #economyAdmissionsSection { --ea-primary:#2563eb; --ea-primary-dark:#1d4ed8; --ea-green:#16a34a; --ea-amber:#d97706; --ea-red:#dc2626; --ea-border:#e2e8f0; --ea-bg-soft:#f8fafc; --ea-text:#0f172a; --ea-muted:#64748b; font-family: inherit; color: var(--ea-text); }
      #economyAdmissionsSection .ea-wrap { max-width: 1280px; margin: 0 auto; }
      #economyAdmissionsSection .ea-hero { background: linear-gradient(135deg, var(--ea-primary) 0%, #4f46e5 100%); border-radius: 18px; padding: 22px 26px; color: #fff; margin-bottom: 18px; box-shadow: 0 8px 24px -8px rgba(37,99,235,.45); }
      #economyAdmissionsSection .ea-hero h1 { font-size: 22px; font-weight: 800; margin: 0 0 4px; }
      #economyAdmissionsSection .ea-hero p { font-size: 13.5px; opacity: .92; margin: 0; }
      #economyAdmissionsSection .ea-steps { display:flex; gap:10px; margin-top:14px; flex-wrap:wrap; }
      #economyAdmissionsSection .ea-step { background: rgba(255,255,255,.14); border:1px solid rgba(255,255,255,.35); border-radius: 999px; padding: 5px 12px; font-size: 12.5px; font-weight:600; display:flex; align-items:center; gap:6px; }
      #economyAdmissionsSection .ea-card { background:#fff; border:1px solid var(--ea-border); border-radius:16px; padding:20px 22px; margin-bottom:18px; box-shadow: 0 1px 3px rgba(15,23,42,.05); }
      #economyAdmissionsSection .ea-card h2 { font-size:16.5px; font-weight:800; margin:0 0 3px; display:flex; align-items:center; gap:8px; }
      #economyAdmissionsSection .ea-card .ea-sub { font-size:12.5px; color:var(--ea-muted); margin:0 0 16px; }
      #economyAdmissionsSection .ea-badge-num { display:inline-flex; align-items:center; justify-content:center; width:22px; height:22px; border-radius:50%; background:var(--ea-primary); color:#fff; font-size:12px; font-weight:800; }
      #economyAdmissionsSection .ea-grid { display:grid; grid-template-columns: repeat(4, 1fr); gap: 14px; }
      #economyAdmissionsSection .ea-grid-3 { display:grid; grid-template-columns: repeat(3, 1fr); gap: 14px; }
      @media (max-width: 900px) { #economyAdmissionsSection .ea-grid, #economyAdmissionsSection .ea-grid-3 { grid-template-columns: repeat(2,1fr); } }
      @media (max-width: 620px) { #economyAdmissionsSection .ea-grid, #economyAdmissionsSection .ea-grid-3 { grid-template-columns: 1fr; } }
      #economyAdmissionsSection .ea-field { display:flex; flex-direction:column; gap:6px; }
      #economyAdmissionsSection .ea-label { font-size:12.5px; font-weight:700; color:#334155; }
      #economyAdmissionsSection .ea-req { color:var(--ea-red); }
      #economyAdmissionsSection input.ea-input, #economyAdmissionsSection select.ea-input, #economyAdmissionsSection input.ea-plain { width:100%; border:1.5px solid var(--ea-border); border-radius:10px; padding:9px 12px; font-size:13.5px; background:#fff; transition:border-color .15s, box-shadow .15s; box-sizing:border-box; }
      #economyAdmissionsSection input.ea-input:focus, #economyAdmissionsSection select.ea-input:focus, #economyAdmissionsSection input.ea-plain:focus { outline:none; border-color:var(--ea-primary); box-shadow:0 0 0 3px rgba(37,99,235,.15); }
      #economyAdmissionsSection .ea-combo-row { display:flex; gap:6px; align-items:stretch; }
      #economyAdmissionsSection .ea-combo { position:relative; flex:1; min-width:0; }
      #economyAdmissionsSection .ea-add-btn { flex-shrink:0; width:38px; border-radius:10px; border:1.5px solid var(--ea-green); color:var(--ea-green); background:#f0fdf4; font-size:18px; font-weight:800; cursor:pointer; transition:.15s; }
      #economyAdmissionsSection .ea-add-btn:hover { background:var(--ea-green); color:#fff; }
      #economyAdmissionsSection .ea-combo-list { position:absolute; z-index:40; top:calc(100% + 4px); right:0; left:0; max-height:230px; overflow-y:auto; background:#fff; border:1px solid var(--ea-border); border-radius:10px; box-shadow:0 12px 28px -8px rgba(15,23,42,.25); }
      #economyAdmissionsSection .ea-combo-list.hidden { display:none; }
      #economyAdmissionsSection .ea-combo-opt { padding:8px 12px; font-size:13px; cursor:pointer; }
      #economyAdmissionsSection .ea-combo-opt:hover { background:var(--ea-bg-soft); }
      #economyAdmissionsSection .ea-combo-empty { padding:10px 12px; font-size:12.5px; color:var(--ea-muted); }
      #economyAdmissionsSection .ea-field-error input { border-color: var(--ea-red) !important; }
      #economyAdmissionsSection .ea-search-btn { background:var(--ea-primary); color:#fff; border:none; border-radius:10px; padding:10px 16px; font-weight:700; font-size:13.5px; cursor:pointer; transition:.15s; white-space:nowrap; }
      #economyAdmissionsSection .ea-search-btn:hover { background:var(--ea-primary-dark); }
      #economyAdmissionsSection .ea-save-btn { background:var(--ea-green); color:#fff; border:none; border-radius:10px; padding:11px 22px; font-weight:800; font-size:14px; cursor:pointer; transition:.15s; }
      #economyAdmissionsSection .ea-save-btn:hover { background:#15803d; }
      #economyAdmissionsSection .ea-save-btn:disabled { opacity:.6; cursor:not-allowed; }
      #economyAdmissionsSection .ea-reset-btn { background:#fff; color:#475569; border:1.5px solid var(--ea-border); border-radius:10px; padding:11px 18px; font-weight:700; font-size:13.5px; cursor:pointer; }
      #economyAdmissionsSection .ea-reset-btn:hover { background:var(--ea-bg-soft); }
      #economyAdmissionsSection .ea-status { margin-top:10px; font-size:13px; padding:9px 13px; border-radius:10px; display:none; }
      #economyAdmissionsSection .ea-status.show { display:block; }
      #economyAdmissionsSection .ea-status.loading { background:#eff6ff; color:#1d4ed8; }
      #economyAdmissionsSection .ea-status.success { background:#f0fdf4; color:#15803d; }
      #economyAdmissionsSection .ea-status.error { background:#fef2f2; color:#b91c1c; }
      #economyAdmissionsSection .ea-badge { display:inline-block; background:var(--ea-bg-soft); border:1px solid var(--ea-border); color:#475569; font-size:11.5px; padding:3px 9px; border-radius:999px; margin:2px 4px 0 0; }
      #economyAdmissionsSection .ea-hint { background:#fffbeb; border:1px solid #fde68a; color:#92400e; border-radius:10px; padding:11px 14px; font-size:12.5px; margin-top:12px; }
      #economyAdmissionsSection .ea-divider { border:none; border-top:1px solid var(--ea-border); margin:18px 0; }
      #economyAdmissionsSection .ea-filter-bar { display:flex; flex-wrap:wrap; gap:10px; align-items:flex-end; margin-bottom:14px; }
      #economyAdmissionsSection .ea-filter-bar .ea-field { min-width:150px; flex:1; }
      #economyAdmissionsSection table.ea-table { width:100%; border-collapse:collapse; font-size:12.8px; }
      #economyAdmissionsSection table.ea-table thead th { position:sticky; top:0; background:var(--ea-bg-soft); border-bottom:2px solid var(--ea-border); text-align:right; padding:9px 10px; font-weight:800; color:#334155; cursor:pointer; user-select:none; white-space:nowrap; }
      #economyAdmissionsSection table.ea-table thead th:hover { color:var(--ea-primary); }
      #economyAdmissionsSection table.ea-table tbody td { padding:8px 10px; border-bottom:1px solid #f1f5f9; }
      #economyAdmissionsSection table.ea-table tbody tr:hover { background:#f8fafc; }
      #economyAdmissionsSection table.ea-table tbody tr:nth-child(even) { background:#fcfdff; }
      #economyAdmissionsSection .ea-table-wrap { max-height:520px; overflow:auto; border:1px solid var(--ea-border); border-radius:12px; }
      #economyAdmissionsSection .ea-fin-chip { background:#eef2ff; color:#4338ca; border-radius:999px; padding:2px 9px; font-size:11.5px; font-weight:700; }
      #economyAdmissionsSection .ea-loading, #economyAdmissionsSection .ea-error, #economyAdmissionsSection .ea-empty { padding:26px; text-align:center; color:var(--ea-muted); font-size:13.5px; }
      #economyAdmissionsSection .ea-error { color:var(--ea-red); }
      #economyAdmissionsSection .ea-pending-item { display:flex; align-items:center; justify-content:space-between; gap:10px; border:1px solid #fde68a; background:#fffbeb; border-radius:10px; padding:9px 12px; margin-bottom:8px; font-size:13px; }
      #economyAdmissionsSection .ea-pending-actions button { border:none; border-radius:8px; padding:5px 11px; font-size:12px; font-weight:700; cursor:pointer; margin-inline-start:6px; }
      #economyAdmissionsSection .ea-approve-btn { background:var(--ea-green); color:#fff; }
      #economyAdmissionsSection .ea-reject-btn { background:var(--ea-red); color:#fff; }
      #economyAdmissionsSection .ea-owner-panel { border:1.5px dashed var(--ea-amber); background:#fffbeb; }
      #economyAdmissionsSection .ea-sort-arrow { font-size:10px; opacity:.6; }
    `;
    document.head.appendChild(style);
  }

  /* ============================================================
   * SKELETON / RENDER
   * ============================================================ */
  function plainSelect(id, labelTxt, options, extraAttrs = '') {
    return `<div class="ea-field">
      <label class="ea-label" for="${id}">${esc(labelTxt)}</label>
      <select id="${id}" class="ea-input" ${extraAttrs}>
        <option value="">الكل</option>
        ${options.map(o => `<option value="${esc(o.id ?? o.label)}">${esc(o.label)}</option>`).join('')}
      </select>
    </div>`;
  }

  function skeletonHTML() {
    return `
      <div class="ea-wrap" dir="rtl">
        <div class="ea-hero">
          <h1>🏥 تسجيل مرضى القسم الاقتصادي اليومي</h1>
          <p>ابحث عن المريض في السجل المحلي أو نظام HIS، أكمل بيانات الدخول، ثم راجع وفلتر تسجيلات اليوم.</p>
          <div class="ea-steps">
            <span class="ea-step"><span class="ea-badge-num">1</span> ابحث عن المريض</span>
            <span class="ea-step"><span class="ea-badge-num">2</span> أكمل بيانات الدخول</span>
            <span class="ea-step"><span class="ea-badge-num">3</span> احفظ وراجع القائمة</span>
          </div>
        </div>

        <div class="ea-card">
          <h2><span class="ea-badge-num">1</span> البحث عن المريض</h2>
          <p class="ea-sub">يبحث النظام أولاً في سجل المرضى المحلي، وإن لم يجده يقوم تلقائيًا بجلبه من نظام HIS وحفظه محليًا لتسريع عمليات البحث القادمة.</p>
          <div class="ea-grid">
            <div class="ea-field">
              <label class="ea-label" for="econSearchType">طريقة البحث</label>
              <select id="econSearchType" class="ea-input">
                <option value="mr">رقم HIS / MR</option>
                <option value="national_id">الرقم القومي</option>
              </select>
            </div>
            <div class="ea-field">
              <label class="ea-label" for="econSearchValue">رقم البحث</label>
              <input id="econSearchValue" class="ea-input" autocomplete="off" placeholder="أدخل رقم HIS أو الرقم القومي">
            </div>
            <div class="ea-field">
              <label class="ea-label" for="econAdmissionDate">تاريخ الدخول</label>
              <input id="econAdmissionDate" type="date" class="ea-input" value="${today()}">
            </div>
            <div class="ea-field" style="justify-content:flex-end;">
              <button id="econSearchBtn" class="ea-search-btn">🔍 بحث ومزامنة</button>
            </div>
          </div>
          <div id="econStatus" class="ea-status"></div>
          <div id="econPatientBadges" style="margin-top:8px;"></div>
          <div id="econSyncHint" class="ea-hint" style="display:none;">المريض غير موجود محليًا ولا في HIS. يمكنك إدخال بياناته يدويًا في النموذج أدناه وحفظه مباشرة.</div>
        </div>

        <form id="econAdmissionForm" class="ea-card">
          <h2><span class="ea-badge-num">2</span> بيانات الدخول</h2>
          <p class="ea-sub">الحقول المميزة بـ <span class="ea-req">*</span> إلزامية.</p>
          <input type="hidden" id="econHisMr"><input type="hidden" id="econLocalPatientId">
          <div class="ea-grid">
            <div class="ea-field"><label class="ea-label">الاسم بالعربي <span class="ea-req">*</span></label><input id="econArabicName" class="ea-input" required></div>
            <div class="ea-field"><label class="ea-label">الاسم بالإنجليزي</label><input id="econEnglishName" class="ea-input"></div>
            <div class="ea-field"><label class="ea-label">الرقم القومي <span class="ea-req">*</span></label><input id="econNationalId" class="ea-input" required></div>
            <div class="ea-field"><label class="ea-label">رقم الهاتف</label><input id="econPhone" class="ea-input"></div>
            <div class="ea-field"><label class="ea-label">تاريخ الميلاد</label><input id="econBirthDate" type="date" class="ea-input"></div>
            <div class="ea-field"><label class="ea-label">آخر زيارة</label><input id="econLastVisit" type="date" class="ea-input"></div>
            <div id="econNationalitySlot"></div>
            <div id="econPhysicianSlot"></div>
            <div id="econReferralSlot"></div>
            <div id="econProcedureSlot"></div>
            <div id="econFinancialSlot"></div>
            <div id="econVisitTypeSlot"></div>
            <div class="ea-field"><label class="ea-label">رقم الغرفة</label><input id="econRoom" class="ea-input"></div>
            <div class="ea-field" style="grid-column: span 2;"><label class="ea-label">التشخيص</label><input id="econDiagnosis" class="ea-input"></div>
          </div>
          <hr class="ea-divider">
          <div style="display:flex; gap:10px;">
            <button type="submit" id="econSaveBtn" class="ea-save-btn">💾 حفظ دخول اليوم</button>
            <button type="button" id="econResetBtn" class="ea-reset-btn">↺ إعادة تعيين النموذج</button>
          </div>
        </form>

        <div id="econOwnerPanelSlot"></div>

        <div class="ea-card">
          <h2><span class="ea-badge-num">3</span> مرضى اليوم المسجلون</h2>
          <p class="ea-sub">فلتر النتائج حسب الفترة الزمنية أو الطبيب أو الطبيب المحول أو الحالة المالية أو الإجراء، وانقر على عناوين الأعمدة للفرز.</p>
          <div class="ea-filter-bar">
            <div class="ea-field"><label class="ea-label">من تاريخ</label><input id="econFilterFrom" type="date" class="ea-input" value="${today()}"></div>
            <div class="ea-field"><label class="ea-label">إلى تاريخ</label><input id="econFilterTo" type="date" class="ea-input" value="${today()}"></div>
            <div id="econFilterPhysicianSlot"></div>
            <div id="econFilterReferralSlot"></div>
            <div id="econFilterFinancialSlot"></div>
            <div id="econFilterProcedureSlot"></div>
            <div class="ea-field"><label class="ea-label">بحث بالاسم / الرقم القومي</label><input id="econFilterText" class="ea-input" placeholder="اكتب للبحث السريع..."></div>
            <div class="ea-field" style="justify-content:flex-end; flex-direction:row; gap:8px; min-width:auto;">
              <button id="econApplyFilters" class="ea-search-btn">تطبيق الفلاتر</button>
              <button id="econResetFilters" class="ea-reset-btn">إعادة تعيين</button>
            </div>
          </div>
          <div id="econTableBox" class="ea-table-wrap"></div>
        </div>
      </div>`;
  }

  function setLookupStatus(msg, type) {
    const el = document.getElementById('econStatus');
    if (!el) return;
    el.textContent = msg;
    el.className = `ea-status show ${type}`;
  }

  /* ============================================================
   * PATIENT LOOKUP
   * ============================================================ */
  function applyRegistryToForm(row) {
    const set = (id, v) => { const el = document.getElementById(id); if (el && v != null && v !== '') el.value = v; };
    set('econHisMr', row.his_mr);
    set('econLocalPatientId', row.id);
    set('econArabicName', row.arabic_name);
    set('econEnglishName', row.english_name);
    set('econNationalId', row.national_id);
    set('econPhone', row.phone);
    set('econBirthDate', fmtDate(row.birth_date));
    set('econLastVisit', fmtDate(row.last_visit_date));

    const badgeBox = document.getElementById('econPatientBadges');
    if (badgeBox) {
      const parts = [];
      if (row.hospital_code) parts.push(`كود المستشفى: ${esc(row.hospital_code)}`);
      if (row.visit_number != null) parts.push(`رقم الزيارة: ${esc(row.visit_number)}`);
      if (row.last_synced_at) parts.push(`آخر مزامنة: ${esc(fmtDateTime(row.last_synced_at))}`);
      badgeBox.innerHTML = parts.map(p => `<span class="ea-badge">${p}</span>`).join('');
    }

    const raw = row.raw_his || {};
    const nationality = pick(raw, 'nationality', 'Nationality', 'NATIONALITY', 'nationality_ar');
    if (nationality && combos.nationality) {
      const opts = combos.nationality.getOptionsList();
      const needle = normalizeNationality(nationality);
      const match = opts.find(o => o.label.toLowerCase().includes(needle));
      if (match) combos.nationality.setSelected(match.id, match.label);
      else combos.nationality.setSelected(null, String(nationality));
    }
    document.getElementById('econSyncHint').style.display = 'none';
  }

  async function lookupPatient() {
    const type = document.getElementById('econSearchType').value;
    const value = document.getElementById('econSearchValue').value.trim();
    if (!value) return notify('أدخل رقم HIS أو الرقم القومي أولاً', 'error');
    document.getElementById('econSyncHint').style.display = 'none';
    setLookupStatus('جارٍ البحث في سجل المرضى المحلي...', 'loading');

    const column = type === 'mr' ? 'his_mr' : 'national_id';
    try {
      const r = await axios.get(`${SUPABASE_URL}/rest/v1/${T_REGISTRY}?select=*&${column}=eq.${encodeURIComponent(value)}&limit=1`, { headers: headers() });
      if (r.data && r.data.length) {
        applyRegistryToForm(r.data[0]);
        setLookupStatus('✓ تم العثور على المريض في السجل المحلي', 'success');
        // Fire-and-forget: repairs the patients-table link for registry
        // rows saved before this sync existed, or where a prior sync
        // attempt failed. Never blocks the UI on this.
        syncPatientsTable(r.data[0]).catch(() => {});
        return;
      }
    } catch (e) { console.warn('registry lookup failed', e?.response?.data || e.message); }

    await syncFromHIS(type, value);
  }

  async function syncFromHIS(type, value) {
    setLookupStatus('غير موجود محليًا — جارٍ الجلب من نظام HIS ومزامنته...', 'loading');
    try {
      // system: 'hmis' is required here — without it the edge function
      // silently falls back to the old CMIS flow, which never touches
      // economy_patient_registry/patients the way the HMIS path does.
      const r = await axios.post(EDGE_URL, { search_type: type, search_value: value, system: 'hmis' }, { headers: headers() });
      const raw = r.data.patient || r.data;
      const registryRow = await upsertRegistry(raw, type, value);
      await syncPatientsTable(registryRow || raw);
      applyRegistryToForm(registryRow || raw);
      setLookupStatus('✓ تم جلب بيانات المريض من HIS وحفظها في السجل المحلي', 'success');
    } catch (e) {
      console.error('HIS sync failed', e?.response?.data || e);
      setLookupStatus(e?.response?.data?.error || 'تعذر العثور على المريض في HIS.', 'error');
      document.getElementById('econSyncHint').style.display = 'block';
    }
  }

  function resetForm() {
    const form = document.getElementById('econAdmissionForm');
    if (form) form.reset();
    ['econHisMr','econLocalPatientId','econEnglishName'].forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
    document.getElementById('econSearchValue').value = '';
    document.getElementById('econAdmissionDate').value = today();
    document.getElementById('econPatientBadges').innerHTML = '';
    document.getElementById('econSyncHint').style.display = 'none';
    setLookupStatus('', '');
    document.getElementById('econStatus').className = 'ea-status';
    ['nationality','physician','referral','procedure','financial','visitType'].forEach(k => combos[k] && combos[k].clear());
  }

  /* ============================================================
   * TABLE RENDER / FILTER / SORT
   * ============================================================ */
  const COLS = [
    { key: 'arabic_name', label: 'الاسم' },
    { key: 'his_mr', label: 'MR' },
    { key: 'national_id', label: 'الرقم القومي' },
    { key: 'physician_id', label: 'الطبيب المعالج', display: r => labelFor(physicianOptionsCache, r.physician_id, r.physician_name) },
    { key: 'referring_physician_id', label: 'الطبيب المحول', display: r => labelFor(physicianOptionsCache, r.referring_physician_id, r.referring_physician_name) },
    { key: 'procedure_name', label: 'الإجراء' },
    { key: 'financial_status', label: 'الحالة المالية', display: r => `<span class="ea-fin-chip">${esc(labelFor(combos.financial ? combos.financial.getOptionsList() : [], r.financial_status, r.financial_status))}</span>` },
    { key: 'visit_type', label: 'نوع الزيارة' },
    { key: 'admission_date', label: 'تاريخ الدخول', display: r => fmtDate(r.admission_date) }
  ];

  function applyTextSearchAndRender() {
    const q = (document.getElementById('econFilterText')?.value || '').trim().toLowerCase();
    let rows = lastRows;
    if (q) rows = rows.filter(r => (r.arabic_name || '').toLowerCase().includes(q) || (r.national_id || '').toLowerCase().includes(q) || (r.his_mr || '').toLowerCase().includes(q));
    rows = sortRows(rows, currentSort.key, currentSort.dir);
    renderTable(rows);
  }

  function sortRows(rows, key, dir) {
    const copy = [...rows];
    copy.sort((a, b) => {
      let va = a[key], vb = b[key];
      if (va == null) va = '';
      if (vb == null) vb = '';
      if (va < vb) return dir === 'asc' ? -1 : 1;
      if (va > vb) return dir === 'asc' ? 1 : -1;
      return 0;
    });
    return copy;
  }

  function renderTable(rows) {
    const box = document.getElementById('econTableBox');
    if (!box) return;
    if (!rows.length) { box.innerHTML = '<div class="ea-empty">لا توجد تسجيلات مطابقة لهذه الفلاتر.</div>'; return; }
    const arrow = key => currentSort.key === key ? `<span class="ea-sort-arrow">${currentSort.dir === 'asc' ? '▲' : '▼'}</span>` : '';
    box.innerHTML = `<table class="ea-table">
      <thead><tr>${COLS.map(c => `<th data-key="${c.key}">${esc(c.label)} ${arrow(c.key)}</th>`).join('')}</tr></thead>
      <tbody>${rows.map(r => `<tr>${COLS.map(c => `<td>${c.display ? c.display(r) : esc(r[c.key])}</td>`).join('')}</tr>`).join('')}</tbody>
    </table>`;
    box.querySelectorAll('thead th').forEach(th => {
      th.addEventListener('click', () => {
        const key = th.dataset.key;
        currentSort = { key, dir: currentSort.key === key && currentSort.dir === 'asc' ? 'desc' : 'asc' };
        applyTextSearchAndRender();
      });
    });
  }

  /* ============================================================
   * OWNER PENDING-CATEGORY PANEL
   * ============================================================ */
  async function refreshPendingPanel() {
    const slot = document.getElementById('econOwnerPanelSlot');
    if (!slot || !isOwner()) return;
    const pending = await fetchPendingCategories();
    if (!pending.length) { slot.innerHTML = ''; return; }
    slot.innerHTML = `<div class="ea-card ea-owner-panel">
      <h2>🛎️ حالات مالية بانتظار الاعتماد <span style="font-size:12px; color:var(--ea-amber); font-weight:700;">(مالك النظام فقط)</span></h2>
      <p class="ea-sub">راجع الحالات المالية الجديدة التي أضافها المديرون. الاعتماد يجعلها تظهر فورًا في قوائم النموذج، والحذف يزيلها نهائيًا.</p>
      ${pending.map(p => `<div class="ea-pending-item">
        <span>${esc(p.category_name)}</span>
        <span class="ea-pending-actions">
          <button class="ea-approve-btn" data-id="${p.id}" data-act="approve">اعتماد</button>
          <button class="ea-reject-btn" data-id="${p.id}" data-act="reject">حذف</button>
        </span>
      </div>`).join('')}
    </div>`;
    slot.querySelectorAll('button[data-act]').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.id;
        if (btn.dataset.act === 'approve') approveCategory(id); else rejectCategory(id);
      });
    });
  }

  /* ============================================================
   * MAIN RENDER
   * ============================================================ */
  async function render() {
    const sec = document.getElementById('economyAdmissionsSection');
    if (!sec || sec.dataset.economyReady) return;
    sec.dataset.economyReady = '1';
    injectStyles();
    sec.innerHTML = skeletonHTML();

    // Fetch all dropdown data in parallel.
    const [physicians, procedures, nationalities, financial] = await Promise.all([
      fetchPhysicians(),
      getOptions(T_PROCEDURES, 'name', fallbackProcedures),
      getOptions(T_NATIONALITIES, 'name', fallbackNationalities),
      fetchFinancialCategories()
    ]);
    physicianOptionsCache = physicians;

    combos = {
      nationality: createCombobox({ key: 'econNationality', label: 'الجنسية', options: nationalities, allowCustom: true, placeholder: 'اكتب أو اختر الجنسية...' }),
      physician: createCombobox({
        key: 'econPhysician', label: 'الطبيب المعالج', options: physicians, placeholder: 'اكتب اسم الطبيب...',
        onAdd: isAdmin() ? async (name) => {
          const added = await addPhysician(name);
          if (added) {
            physicianOptionsCache = await fetchPhysicians();
            combos.physician.setOptions(physicianOptionsCache);
            combos.referral.setOptions(physicianOptionsCache);
            combos.physician.setSelected(added.id, added.full_name || name);
          }
        } : null,
        addLabel: 'إضافة طبيب جديد'
      }),
      referral: createCombobox({
        key: 'econReferral', label: 'الطبيب المحول', options: physicians, required: false, placeholder: 'اكتب اسم الطبيب المحول (اختياري)...',
        onAdd: isAdmin() ? async (name) => {
          const added = await addPhysician(name);
          if (added) {
            physicianOptionsCache = await fetchPhysicians();
            combos.physician.setOptions(physicianOptionsCache);
            combos.referral.setOptions(physicianOptionsCache);
            combos.referral.setSelected(added.id, added.full_name || name);
          }
        } : null,
        addLabel: 'إضافة طبيب جديد'
      }),
      procedure: createCombobox({ key: 'econProcedure', label: 'الإجراء / العلاج', options: procedures, placeholder: 'اكتب اسم الإجراء أو العلاج...' }),
      financial: createCombobox({
        key: 'econFinancial', label: 'الحالة المالية', options: financial, placeholder: 'اكتب أو اختر الحالة المالية...',
        onAdd: isAdmin() ? async (name) => { await addFinancialCategoryRequest(name); } : null,
        addLabel: 'اقتراح حالة مالية جديدة'
      }),
      visitType: createCombobox({ key: 'econVisitType', label: 'نوع الزيارة', options: VISIT_TYPE_PRESETS.map(v => ({ id: null, label: v })), required: false, allowCustom: true, placeholder: 'اختر من القائمة أو اكتب نوعًا آخر...' })
    };

    document.getElementById('econNationalitySlot').outerHTML = `<div id="econNationalitySlot">${combos.nationality.html}</div>`;
    document.getElementById('econPhysicianSlot').outerHTML = `<div id="econPhysicianSlot">${combos.physician.html}</div>`;
    document.getElementById('econReferralSlot').outerHTML = `<div id="econReferralSlot">${combos.referral.html}</div>`;
    document.getElementById('econProcedureSlot').outerHTML = `<div id="econProcedureSlot">${combos.procedure.html}</div>`;
    document.getElementById('econFinancialSlot').outerHTML = `<div id="econFinancialSlot">${combos.financial.html}</div>`;
    document.getElementById('econVisitTypeSlot').outerHTML = `<div id="econVisitTypeSlot">${combos.visitType.html}</div>`;
    ['nationality','physician','referral','procedure','financial','visitType'].forEach(k => combos[k].wire());

    // Filter-bar dropdowns (plain selects, "All" default).
    document.getElementById('econFilterPhysicianSlot').outerHTML = `<div id="econFilterPhysicianSlot">${plainSelect('econFilterPhysician', 'الطبيب المعالج', physicians)}</div>`;
    document.getElementById('econFilterReferralSlot').outerHTML = `<div id="econFilterReferralSlot">${plainSelect('econFilterReferral', 'الطبيب المحول', physicians)}</div>`;
    document.getElementById('econFilterFinancialSlot').outerHTML = `<div id="econFilterFinancialSlot">${plainSelect('econFilterFinancial', 'الحالة المالية', financial)}</div>`;
    document.getElementById('econFilterProcedureSlot').outerHTML = `<div id="econFilterProcedureSlot">${plainSelect('econFilterProcedure', 'الإجراء', procedures)}</div>`;

    // Wire static buttons.
    document.getElementById('econSearchBtn').onclick = lookupPatient;
    document.getElementById('econAdmissionForm').onsubmit = saveAdmission;
    document.getElementById('econResetBtn').onclick = resetForm;
    document.getElementById('econSearchValue').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); lookupPatient(); } });
    document.getElementById('econApplyFilters').onclick = () => {
      currentFilters = {
        from: document.getElementById('econFilterFrom').value || today(),
        to: document.getElementById('econFilterTo').value || today(),
        physician: document.getElementById('econFilterPhysician').value || null,
        referral: document.getElementById('econFilterReferral').value || null,
        financial: document.getElementById('econFilterFinancial').value || null,
        procedure: document.getElementById('econFilterProcedure').value || null
      };
      loadAdmissions(currentFilters);
    };
    document.getElementById('econResetFilters').onclick = () => {
      document.getElementById('econFilterFrom').value = today();
      document.getElementById('econFilterTo').value = today();
      document.getElementById('econFilterPhysician').value = '';
      document.getElementById('econFilterReferral').value = '';
      document.getElementById('econFilterFinancial').value = '';
      document.getElementById('econFilterProcedure').value = '';
      document.getElementById('econFilterText').value = '';
      currentFilters = { from: today(), to: today() };
      loadAdmissions(currentFilters);
    };
    document.getElementById('econFilterText').addEventListener('input', applyTextSearchAndRender);

    if (isOwner()) await refreshPendingPanel();
    await loadAdmissions(currentFilters);
  }

  window.economyAdmissionsReady = true;
  window.loadEconomyAdmissions = render;
  window.refreshEconomyAdmissions = () => loadAdmissions(currentFilters);
})();

if (window.economyAdmissionsReady) console.log('✅ Economy admissions module (v2) loaded');