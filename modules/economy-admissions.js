/* economy-admissions.js — v2 (full rebuild) + v4 HIS-lookup rework
 *
 * v4 CHANGES (works with edge function import-sync-economy-patient v2):
 *  - Edge function now reads name / phone / birth date / financial category /
 *    nationality from the HMIS search-results table and the national ID from
 *    CMIS (latest visit). Extras live under raw_his.hmis / raw_his.cmis.
 *  - Phone, nationality and financial category ("نفقة" -> financial dropdown)
 *    are now filled into the form; an unmatched financial category shows a
 *    visible hint instead of silently staying empty.
 *  - FIXED cross-patient contamination: searching patient B after A used to
 *    leave A's phone/ID/nationality in any field B had no value for.
 *  - Cached registry rows written by the old function (raw_his.schema_v < 2),
 *    rows without a national ID, and rows older than 14 days are re-synced
 *    automatically; "🔄 تحديث من HIS" forces it. If HIS is down the cached
 *    copy is shown with a warning.
 *  - Returned MR must equal the requested MR or the result is rejected.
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
 *
 * ============================================================
 * v3 ADDITIONS — NEW COLUMNS YOU MUST ADD BEFORE THIS WILL WORK
 * ============================================================
 * This revision adds: (1) a physician-visit-fee ("سعر الكشف") field,
 * (2) a free-text notes box, (3) an edit/correct-entry flow, (4) an
 * Excel export with multi-field/two-condition filtering, and (5) a
 * cross-link to the revenue module (revenue_entries) so the exported
 * sheet shows, per patient per day, both the consultation fee entered
 * here AND the total revenue collected from that same patient that
 * same day (kept in two separate columns, as requested).
 *
 * Run this migration first:
 *   ALTER TABLE public.economy_daily_admissions
 *     ADD COLUMN IF NOT EXISTS consultation_fee numeric,
 *     ADD COLUMN IF NOT EXISTS notes text,
 *     ADD COLUMN IF NOT EXISTS created_by uuid,
 *     ADD COLUMN IF NOT EXISTS updated_by uuid,
 *     ADD COLUMN IF NOT EXISTS updated_at timestamptz;
 *
 * 6) EDIT PERMISSIONS: canEditRow() below allows editing when the current
 *    user is admin/manager (isAdmin()) OR is the row's own created_by.
 *    Rows saved before this migration have created_by = null, so only
 *    admins can correct those legacy rows. Adjust canEditRow() if you
 *    want different rules.
 *
 * 7) USER-NAME FILTER / "entered by" column: this reuses the same
 *    `profiles` table (id, full_name) and the same window.fetchUserNamesBatch
 *    / window.getHeaders conventions already used by revenue.js, so no new
 *    table is required — it delegates to shared-utils.js when present and
 *    otherwise falls back to a local implementation, exactly like revenue.js.
 *
 * 8) CROSS-LINK LOGIC (economy admissions -> revenue module): matching is
 *    done the same way the rest of this file already links to the app's
 *    `patients` table — via national_id. For every admission row being
 *    exported, this looks up patients.id by national_id, then sums
 *    revenue_entries.total_value for that patient_id where
 *    revenue_entries.revenue_date = admissions.admission_date. That sum is
 *    the "total revenue collected from this patient this day" column. The
 *    consultation_fee entered on this form stays in its own column and is
 *    NEVER added into that sum, so the two figures the user asked to keep
 *    separate stay separate. If a patient has no matching `patients` row or
 *    no revenue_entries that day, the column simply shows 0.
 *
 * 9) EXCEL EXPORT — v4: rebuilt on the ExcelJS library instead of SheetJS,
 *    because real cell styling (fills, borders, banded rows) and *live*
 *    conditional-formatting rules (color scales that keep working if the
 *    user edits the sheet afterwards in Excel) are not available in the
 *    SheetJS community build. You MUST swap the script tag your page
 *    loads — remove the old xlsx.full.min.js tag and add this instead,
 *    BEFORE this file:
 *        <script src="https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js"></script>
 *    The export now checks for `window.ExcelJS` instead of `window.XLSX`.
 *
 * ============================================================
 * v4 ADDITIONS
 * ============================================================
 * 10) REMOVED the "fees + revenue combined total" column/figure from every
 *     sheet (main sheet and all four breakdown sheets), per instruction —
 *     the consultation fee and the revenue-module total are shown as two
 *     separate, independent columns and are never summed anywhere, since
 *     a fee can sometimes already be included in a revenue entry and
 *     summing them could double count.
 *
 * 11) EXCEL now ships with: a styled title banner, a colored/bold frozen
 *     header row per sheet, banded (zebra) rows, borders, right-aligned
 *     RTL-friendly text, autofilter, and REAL Excel conditional-formatting
 *     color scales on every fee/revenue/count column (so the coloring is
 *     native to Excel and stays "live" — e.g. re-sorting or filtering the
 *     sheet in Excel keeps the colors tied to each cell's value).
 *
 * 12) MULTIPLE PROCEDURES PER ENTRY — the free-text "type procedures
 *     separated by commas" box is replaced with a real multi-select
 *     control: a dropdown list of checkboxes plus removable chips for
 *     what's been picked. Selecting N procedures and saving produces N
 *     rows in economy_daily_admissions, one per procedure, with every
 *     other field identical — exactly as before, just with a proper UI
 *     instead of relying on comma-splitting typed text.
 *
 * 13) FILTER PANEL — the dropdown filters + advanced two-condition
 *     filter are now tucked behind a collapsible "الفلاتر" panel that is
 *     collapsed by default and expands when clicked, to keep the results
 *     card visually clean until filtering is actually needed.
 *
 * 14) REQUIRED MIGRATION FOR MULTI-PROCEDURE ENTRIES — if your
 *     economy_daily_admissions table has a UNIQUE constraint on
 *     (admission_date, national_id) — e.g. one named something like
 *     economy_daily_admissions_admission_date_national_id_key — it was
 *     presumably added back when every patient/day combination was
 *     exactly one row. It now directly blocks the multi-procedure
 *     feature (note #12 above): saving a second procedure for the same
 *     patient on the same day is, by definition, a second row with that
 *     same (admission_date, national_id) pair, so the database rejects
 *     it with a 23505 duplicate-key error no matter how the client
 *     sends it (batched or one-by-one — this is not a race condition).
 *     Run this migration once to widen the constraint so it still
 *     blocks true accidental duplicates (same patient, same day, same
 *     procedure typed in twice) while allowing different procedures for
 *     that same patient/day (replace the constraint name below with
 *     whatever yours is actually called — check with:
 *       SELECT conname FROM pg_constraint WHERE conrelid = 'public.economy_daily_admissions'::regclass AND contype = 'u';):
 *       ALTER TABLE public.economy_daily_admissions
 *         DROP CONSTRAINT economy_daily_admissions_admission_date_national_id_key;
 *       ALTER TABLE public.economy_daily_admissions
 *         ADD CONSTRAINT economy_daily_admissions_admission_date_national_id_procedure_key
 *         UNIQUE (admission_date, national_id, procedure_name);
 *
 *     If you want MULTIPLE FULLY INDEPENDENT lines for the same patient on
 *     the same day even when the procedure is identical too (e.g. two
 *     separate consultation-fee lines, or the same procedure done twice),
 *     the (admission_date, national_id[, procedure_name]) constraint can't
 *     express that — drop it entirely instead, since `id` (the primary
 *     key) already guarantees every row is unique on its own:
 *       ALTER TABLE public.economy_daily_admissions
 *         DROP CONSTRAINT economy_daily_admissions_admission_date_national_id_key;
 *     (or drop whatever the equivalent constraint is named on your table —
 *     check with the same pg_constraint query above). Either way, nothing
 *     in this file relies on that constraint to prevent duplicates; it was
 *     only ever enforced by the database.
 *
 * ============================================================
 * v5 ADDITIONS
 * ============================================================
 * 15) DELETE AN ENTRY — every row in the results table now shows a 🗑️
 *     delete button next to its ✎ edit button, gated by the SAME
 *     permission rule as editing (canEditRow(), see note #6): admins/
 *     managers can delete any row, a regular user can only delete a row
 *     they created. Deleting asks for confirmation first and cannot be
 *     undone. If a DB-level RLS policy restricts DELETE on
 *     economy_daily_admissions, make sure it allows the same admin-or-
 *     owner rule (mirroring whatever UPDATE policy already exists for
 *     canEditRow to work), or deletes will silently fail with a
 *     permission error even though this file lets the user click the
 *     button.
 *
 * 16) ADD ANOTHER LINE FOR THE SAME PATIENT, SAME DAY — a new checkbox
 *     ("➕ الاحتفاظ ببيانات المريض لإضافة سطر آخر لنفس المريض اليوم") sits
 *     next to the save button. It only applies when saving a brand-new
 *     entry (not while editing an existing row). When checked, saving
 *     keeps every patient-identifying field (MR, name, national ID,
 *     phone, birth date, nationality, admission date, physician,
 *     referral, financial status, visit type, room) filled in the form
 *     afterward and clears only the per-line fields (procedure selection,
 *     consultation fee, notes) so the user can immediately add a second,
 *     independent line for that same patient/day without re-searching.
 *     Leave it unchecked and saving behaves exactly as before (full form
 *     reset). This is separate from, and works alongside, the existing
 *     multi-procedure feature (note #12) — that still produces one row
 *     per selected procedure in a single save; this checkbox is for
 *     coming back and adding further lines afterward, including lines
 *     with the same procedure or completely different details.
 * ============================================================
 */
(function () {
  'use strict';

  /* ============================================================
   * CONFIG
   * ============================================================ */
  const SUPABASE_URL = window.SUPABASE_URL || 'https://mafonoitqwwztotgigjg.supabase.co';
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
  // v3: revenue module + user-profile tables, used for the cross-link
  // export (see README note #8) and the "entered by" column/filter.
  const T_REVENUE  = 'revenue_entries';
  const T_PROFILES = 'profiles';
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

  // v3: same conventions revenue.js already uses — delegate to
  // shared-utils.js when it's loaded (single cache, zero extra calls),
  // otherwise fall back to a local implementation against `profiles`.
  function getCurrentUserId() {
    if (window.currentUser && window.currentUser.user && window.currentUser.user.id) return window.currentUser.user.id;
    return window.currentUserId || null;
  }
  function getCurrentUserName() {
    return window.currentUserProfile?.full_name || window.currentUser?.user?.email?.split('@')[0] || 'غير معروف';
  }
  async function fetchUserNamesBatch(userIds) {
    if (typeof window.fetchUserNamesBatch === 'function') return window.fetchUserNamesBatch(userIds);
    if (!userIds || !userIds.length) return {};
    const unique = [...new Set(userIds.filter(Boolean))];
    if (!unique.length) return {};
    try {
      const r = await axios.get(`${SUPABASE_URL}/rest/v1/${T_PROFILES}?select=id,full_name&id=in.(${unique.join(',')})`, { headers: headers() });
      const map = {};
      (r.data || []).forEach(p => { map[p.id] = p.full_name || 'غير معروف'; });
      unique.forEach(id => { if (!map[id]) map[id] = 'غير معروف'; });
      return map;
    } catch (e) {
      const map = {}; unique.forEach(id => { map[id] = 'غير معروف'; }); return map;
    }
  }
  async function fetchAllProfiles() {
    try {
      const r = await axios.get(`${SUPABASE_URL}/rest/v1/${T_PROFILES}?select=id,full_name&order=full_name.asc`, { headers: headers() });
      return (r.data || []).map(p => ({ id: p.id, label: p.full_name || 'غير معروف' }));
    } catch (e) { console.warn('profiles fetch failed', e?.response?.data || e.message); return []; }
  }
  // Edit permission (see README note #6): admins/managers can always
  // correct an entry; a regular user can only correct their own entry.
  // Legacy rows saved before created_by existed have created_by = null,
  // so only admins can fix those.
  function canEditRow(row) {
    if (isAdmin()) return true;
    const uid = getCurrentUserId();
    return !!(uid && row && row.created_by && String(row.created_by) === String(uid));
  }

  // Delete permission (see README note #15): same rule as canEditRow —
  // admins/managers can always delete an entry; a regular user can only
  // delete their own. Kept as a separate function so the rule can be
  // changed independently of editing later if needed.
  function canDeleteRow(row) {
    return canEditRow(row);
  }

  // v5: delete a single admission entry. Confirms first (irreversible),
  // then removes the row via its primary key. If the row being deleted is
  // the one currently loaded into the edit form, the edit is cancelled and
  // the form is reset so the user isn't left editing something that no
  // longer exists.
  async function deleteAdmission(row) {
    if (!row) return;
    if (!canDeleteRow(row)) { notify('لا تملك صلاحية حذف هذه التسجيلة', 'error'); return; }
    const label = row.arabic_name || row.national_id || '';
    if (!confirm(`هل تريد حذف تسجيلة${label ? ' "' + label + '"' : ''} نهائيًا؟ لا يمكن التراجع عن هذا الإجراء.`)) return;
    try {
      await axios.delete(`${SUPABASE_URL}/rest/v1/${T_ADMISSIONS}?id=eq.${row.id}`, { headers: headers() });
      notify('تم حذف التسجيلة بنجاح ✓', 'success');
      if (editingAdmissionId && String(editingAdmissionId) === String(row.id)) { cancelEdit(); resetForm(); }
      await loadAdmissions(currentFilters);
    } catch (e) {
      console.error(e?.response?.data || e);
      notify(e?.response?.data?.message || 'فشل حذف التسجيلة', 'error');
    }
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
   * v4: HIS (HMIS + CMIS) LOOKUP HELPERS
   * ============================================================ */
  // Must match SCHEMA_VERSION in the edge function. Registry rows written by
  // an older edge-function version (raw_his.schema_v missing/lower) may hold
  // wrong-patient data, so they are silently re-synced on first lookup.
  const HIS_SCHEMA_V = 2;
  const HIS_REFRESH_AFTER_DAYS = 14;

  // 'نفقة' must match 'نفقه' / 'النفقة' etc.
  function normalizeArabic(s) {
    return String(s || '').toLowerCase()
      .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
      .replace(/[إأآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
      .replace(/\s+/g, ' ').trim();
  }

  // Exact (normalized) match first; otherwise a single unambiguous
  // "contains" match. Returns null rather than guessing between several.
  function matchFinancialCategory(hisValue, options) {
    const needle = normalizeArabic(hisValue);
    if (!needle) return null;
    const list = (options || []).map(o => ({ o, n: normalizeArabic(o.label) })).filter(x => x.n);
    const exact = list.find(x => x.n === needle);
    if (exact) return exact.o;
    if (needle.length < 3) return null;
    const partial = list.filter(x => x.n.includes(needle) || (x.n.length >= 3 && needle.includes(x.n)));
    return partial.length === 1 ? partial[0].o : null;
  }

  function registryNeedsRefresh(row) {
    const raw = row.raw_his || {};
    if (!raw.schema_v || raw.schema_v < HIS_SCHEMA_V) return true;      // written by the old, unreliable function
    if (!row.national_id) return true;                                   // the required field is still missing
    const t = Date.parse(row.last_synced_at || '');
    return !t || (Date.now() - t) > HIS_REFRESH_AFTER_DAYS * 864e5;
  }

  const HIS_WARNING_AR = {
    CMIS_NO_VISITS:           'لا يوجد سجل أو زيارات لهذا المريض في CMIS فلا يتوفر الرقم القومي — أدخله يدويًا.',
    CMIS_FAILED:              'تعذر الاتصال بـ CMIS فلم يُجلب الرقم القومي — أدخله يدويًا أو اضغط «تحديث من HIS» لإعادة المحاولة.',
    NID_NOT_IN_CMIS:          'لا يوجد رقم قومي مسجّل للمريض في CMIS — أدخله يدويًا.',
    NID_UNVERIFIED:           'تعذر التحقق من الرقم القومي عبر CMIS.',
    NID_FORMAT:               'الرقم القومي ليس 14 رقمًا — راجعه.',
    BIRTHDATE_SOURCES_DIFFER: 'تاريخ الميلاد في HMIS يختلف عنه في CMIS — راجعه.',
    BIRTHDATE_NID_MISMATCH:   'تاريخ الميلاد لا يطابق التاريخ المُشفّر في الرقم القومي — راجعه.'
  };
  function hisWarningsText(warnings) {
    return (warnings || []).map(w => HIS_WARNING_AR[w.code] || w.message).filter(Boolean).join(' ');
  }
  function hisErrorText(e) {
    const d = e?.response?.data;
    if (!d) return 'تعذر الاتصال بخدمة المزامنة. تحقق من الاتصال وأعد المحاولة.';
    const ref = d.request_id ? ` (رمز الطلب: ${d.request_id})` : '';
    switch (d.code) {
      case 'NOT_FOUND':   return 'المريض غير موجود في HIS.';
      case 'AMBIGUOUS': {
        const list = (d.candidates || []).map(c => `${c.mr}${c.name ? ' - ' + c.name : ''}`).join(' | ');
        return `هذا الرقم القومي مسجّل على أكثر من ملف في HIS (${list}). ابحث برقم HIS (MR) بدلًا منه.`;
      }
      case 'MISMATCH':    return `تعارض بين HMIS وCMIS في الرقم القومي — لم يُحفظ أي شيء، راجع الملف يدويًا${ref}.`;
      case 'BAD_REQUEST': return d.error || 'رقم البحث غير صالح.';
      default:            return `تعذر جلب البيانات من HIS حاليًا، أعد المحاولة بعد لحظات${ref}.`;
    }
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
    const financialVal = combos.financial.getValue();
    const nationalityVal = combos.nationality.getValue() || combos.nationality.getLabel();
    const visitTypeVal = combos.visitType.getLabel();

    // v4: procedures come from the multi-select (checkboxes + chips) —
    // see README note #12. Each checked option is one chosen procedure;
    // duplicates/blanks are stripped while preserving pick order. Saving
    // this list produces one row per procedure (see below).
    const procedureList = [...new Set(
      (combos.procedure.getValues() || [])
        .map(value => String(value || '').trim())
        .filter(Boolean)
    )];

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
      financial_status: financialVal,
      room_number: val('econRoom'),
      visit_type: visitTypeVal,
      diagnosis: val('econDiagnosis'),
      admission_date: val('econAdmissionDate') || today(),
      // v3 additions:
      consultation_fee: (() => { const raw = val('econConsultationFee'); if (raw == null) return null; const n = parseFloat(raw); return Number.isFinite(n) ? n : null; })(),
      notes: val('econNotes')
      // procedure_name is intentionally NOT set here — see procedureList above.
    };

    const missing = [];
    if (!body.arabic_name) missing.push('الاسم بالعربي');
    if (!body.national_id) missing.push('الرقم القومي');
    if (!body.physician_id) missing.push('الطبيب المعالج');
    if (!procedureList.length) missing.push('الإجراء / العلاج (إجراء واحد على الأقل)');
    if (!body.financial_status) missing.push('الحالة المالية');
    if (missing.length) return notify(`يرجى إكمال الحقول التالية: ${missing.join('، ')}`, 'error');

    const btn = document.getElementById('econSaveBtn');
    const isEdit = !!editingAdmissionId;
    if (btn) { btn.disabled = true; btn.textContent = isEdit ? 'جارٍ التحديث...' : 'جارٍ الحفظ...'; }
    let savedCount = 0;
    try {
      if (isEdit) {
        // The row being edited is a single row — it keeps carrying exactly
        // one procedure. The first procedure in the list updates THIS row;
        // any additional procedures the user added while editing are new
        // rows appended alongside it (identical data, one procedure each),
        // exactly like a brand-new multi-procedure entry would be.
        const updateBody = { ...body, procedure_name: procedureList[0], updated_by: getCurrentUserId(), updated_at: new Date().toISOString() };
        await axios.patch(`${SUPABASE_URL}/rest/v1/${T_ADMISSIONS}?id=eq.${editingAdmissionId}`, updateBody, { headers: { ...headers(), Prefer: 'return=representation' } });
        savedCount = 1;

        const extra = procedureList.slice(1);
        if (extra.length) {
          // v4.1: insert one row at a time, waiting for each to finish,
          // instead of one bulk multi-row POST. Some deployments compute
          // a sequential "entry number" on the table via a trigger/default
          // that looks at existing rows — inside a single multi-row INSERT
          // statement, sibling rows in that same statement aren't visible
          // yet, so more than one row can be assigned the same number and
          // the table's unique constraint on it rejects the insert. Doing
          // them sequentially guarantees each row is fully committed (and
          // its number "taken") before the next one is computed.
          for (const proc of extra) {
            await axios.post(`${SUPABASE_URL}/rest/v1/${T_ADMISSIONS}`, { ...body, procedure_name: proc, created_by: getCurrentUserId() }, { headers: { ...headers(), Prefer: 'return=representation' } });
            savedCount++;
          }
        }
        notify(extra.length ? `تم تحديث التسجيلة وإضافة ${extra.length} إجراء/إجراءات إضافية كصفوف جديدة ✓` : 'تم تحديث بيانات الدخول بنجاح ✓', 'success');
      } else {
        // New entry: one row per procedure, with every other field identical
        // and only procedure_name varying. v4.1: inserted one at a time,
        // sequentially (see the comment above the edit-branch's loop for
        // why) — this avoids a same-statement race on any DB-side
        // sequential "entry number" column that has a unique constraint.
        for (const proc of procedureList) {
          await axios.post(`${SUPABASE_URL}/rest/v1/${T_ADMISSIONS}`, { ...body, procedure_name: proc, created_by: getCurrentUserId() }, { headers: { ...headers(), Prefer: 'return=representation' } });
          savedCount++;
        }
        notify(procedureList.length > 1 ? `تم حفظ المريض بـ ${procedureList.length} إجراءات (${procedureList.length} صفوف) بنجاح ✓` : 'تم حفظ المريض ضمن دخول اليوم بنجاح ✓', 'success');
      }
      cancelEdit();
      // v5 (README note #16): only offer to keep the patient's data for a
      // follow-up line when this was a brand-new save, not an edit — while
      // editing, the checkbox is ignored and the form behaves as before.
      const keepPatientEl = document.getElementById('econKeepPatientForAnotherLine');
      if (!isEdit && keepPatientEl && keepPatientEl.checked) {
        resetEntryFieldsKeepPatient();
      } else {
        resetForm();
      }
      await loadAdmissions(currentFilters);
    } catch (e) {
      console.error(e?.response?.data || e);
      // v4.1: with sequential inserts, a failure partway through a
      // multi-procedure save means some rows DID make it in before the
      // one that failed — say so plainly instead of implying nothing
      // was saved, so the user doesn't duplicate the ones that succeeded.
      const totalPlanned = procedureList.length;
      const baseMsg = (() => {
        const apiErr = e?.response?.data;
        // See README note #14: a UNIQUE constraint on (admission_date,
        // national_id) predates multi-procedure support and blocks it
        // outright — surface that plainly instead of the raw DB error.
        if (apiErr?.code === '23505' && /admission_date.*national_id|national_id.*admission_date/i.test(apiErr?.message || '')) {
          return 'قاعدة البيانات بها قيد فريد قديم يمنع أكثر من تسجيلة لنفس المريض في نفس اليوم، وهو ما يمنع حفظ أكثر من إجراء لنفس المريض في نفس التاريخ. يلزم تحديث بسيط في قاعدة البيانات (راجع الملاحظة رقم 14 أعلى هذا الملف) قبل أن تعمل ميزة الإجراءات المتعددة.';
        }
        return apiErr?.message || (isEdit ? 'فشل تحديث بيانات الدخول' : 'فشل حفظ بيانات الدخول');
      })();
      const partial = savedCount > 0 && savedCount < totalPlanned;
      notify(partial
        ? `${baseMsg} — تنبيه: تم حفظ ${savedCount} من ${totalPlanned} إجراء/إجراءات قبل حدوث الخطأ. راجع الجدول قبل إعادة المحاولة لتفادي التكرار.`
        : baseMsg, 'error');
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = editingAdmissionId ? '💾 حفظ التعديلات' : '💾 حفظ دخول اليوم'; }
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
    if (filters.user)       query += `&created_by=eq.${encodeURIComponent(filters.user)}`;

    try {
      const r = await axios.get(`${SUPABASE_URL}/rest/v1/${T_ADMISSIONS}?${query}`, { headers: headers() });
      lastRows = r.data || [];
      // v3: resolve "entered by" names for display/export/filtering.
      const uids = [...new Set(lastRows.map(row => row.created_by).filter(Boolean))];
      if (uids.length) {
        const nameMap = await fetchUserNamesBatch(uids);
        lastRows.forEach(row => { row.created_by_name = row.created_by ? (nameMap[row.created_by] || 'غير معروف') : '-'; });
      } else {
        lastRows.forEach(row => { row.created_by_name = '-'; });
      }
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
  let userOptionsCache = [];
  let lastRows = [];
  let lastVisibleRows = []; // v3: rows currently on screen (after filters/search/sort) — this is what "export what I'm looking at" exports
  let currentFilters = { from: today(), to: today() };
  let currentSort = { key: 'created_at', dir: 'desc' };
  let editingAdmissionId = null; // v3: non-null while the form is in "edit existing row" mode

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
   * MULTI-SELECT COMBOBOX (checkboxes + chips) — used for procedures,
   * so a single registration can carry more than one procedure/treatment.
   * Selecting N options and saving produces N rows on save (see
   * saveAdmission), one per procedure, everything else identical.
   * ============================================================ */
  function createMultiCombobox(cfg) {
    const {
      key, label, required = true, placeholder = 'اضغط لاختيار إجراء أو أكثر...',
      allowCustom = true
    } = cfg;
    let options = cfg.options || [];
    let selected = []; // array of { id, label }
    const inputId = `${key}Input`, listId = `${key}List`, wrapId = `${key}Wrap`, chipsId = `${key}Chips`;

    const html = `
      <div class="ea-field" id="${wrapId}" style="grid-column: span 2;">
        <label class="ea-label" for="${inputId}">${esc(label)}${required ? ' <span class="ea-req">*</span>' : ''}
          <span class="ea-multi-count" id="${key}Count" style="display:none;">0</span>
        </label>
        <div class="ea-combo-row">
          <div class="ea-combo">
            <input type="text" id="${inputId}" class="ea-input" autocomplete="off" placeholder="${esc(placeholder)}" />
            <div class="ea-combo-list hidden" id="${listId}"></div>
          </div>
        </div>
        <div class="ea-chips" id="${chipsId}"></div>
      </div>`;

    function isChecked(idOrLabel) {
      return selected.some(s => String(s.id ?? s.label) === String(idOrLabel));
    }

    function renderChips() {
      const box = document.getElementById(chipsId);
      const count = document.getElementById(`${key}Count`);
      if (count) {
        if (selected.length) { count.style.display = 'inline-flex'; count.textContent = String(selected.length); }
        else count.style.display = 'none';
      }
      if (!box) return;
      if (!selected.length) { box.innerHTML = `<span class="ea-chip-empty">لم يتم اختيار أي إجراء بعد</span>`; return; }
      box.innerHTML = selected.map((s, idx) =>
        `<span class="ea-chip" data-idx="${idx}">${esc(s.label)}<button type="button" data-remove="${idx}" title="إزالة">✕</button></span>`
      ).join('');
      box.querySelectorAll('button[data-remove]').forEach(btn => {
        btn.addEventListener('click', () => {
          selected.splice(Number(btn.dataset.remove), 1);
          renderChips();
          renderList(document.getElementById(inputId)?.value || '');
        });
      });
    }

    function toggle(id, lbl) {
      const idx = selected.findIndex(s => String(s.id ?? s.label) === String(id));
      if (idx >= 0) selected.splice(idx, 1);
      else selected.push({ id, label: lbl });
      renderChips();
    }

    function renderList(filter = '') {
      const list = document.getElementById(listId);
      if (!list) return;
      const f = filter.trim().toLowerCase();
      const filtered = f ? options.filter(o => o.label.toLowerCase().includes(f)) : options;
      const rows = filtered.slice(0, 80).map(o => {
        const idOrLabel = o.id ?? o.label;
        const checked = isChecked(idOrLabel);
        return `<div class="ea-multi-opt ${checked ? 'checked' : ''}" data-id="${esc(idOrLabel)}" data-label="${esc(o.label)}">
          <input type="checkbox" ${checked ? 'checked' : ''} tabindex="-1">
          <span>${esc(o.label)}</span>
        </div>`;
      });
      if (allowCustom && f && !options.some(o => o.label.toLowerCase() === f)) {
        rows.push(`<div class="ea-multi-opt" data-id="${esc(filter.trim())}" data-label="${esc(filter.trim())}" data-custom="1">
          <input type="checkbox" tabindex="-1">
          <span>＋ إضافة "${esc(filter.trim())}" كإجراء غير موجود بالقائمة</span>
        </div>`);
      }
      list.innerHTML = rows.length ? rows.join('') : `<div class="ea-combo-empty">لا نتائج مطابقة</div>`;
      list.classList.remove('hidden');
    }

    function wire() {
      const input = document.getElementById(inputId);
      const list = document.getElementById(listId);
      if (!input || !list) return;
      input.addEventListener('focus', () => renderList(input.value));
      input.addEventListener('input', () => renderList(input.value));
      input.addEventListener('keydown', (e) => { if (e.key === 'Escape') list.classList.add('hidden'); });
      input.addEventListener('blur', () => setTimeout(() => list.classList.add('hidden'), 180));
      list.addEventListener('mousedown', (e) => {
        e.preventDefault(); // keep focus so the list doesn't close before the click registers
        const opt = e.target.closest('.ea-multi-opt');
        if (!opt) return;
        toggle(opt.dataset.id, opt.dataset.label);
        if (opt.dataset.custom) input.value = '';
        renderList(input.value);
      });
      renderChips();
    }

    return {
      html, wire,
      setOptions(newOpts) { options = newOpts || []; },
      getOptionsList() { return options; },
      // Returns the array of chosen procedure labels (what saveAdmission uses).
      getValues() { return selected.map(s => s.label); },
      getValueIds() { return selected.map(s => s.id); },
      setSelectedMulti(list) {
        selected = (list || []).filter(Boolean).map(v => {
          const match = options.find(o => String(o.label).toLowerCase() === String(v).toLowerCase() || String(o.id) === String(v));
          return match ? { id: match.id, label: match.label } : { id: v, label: String(v) };
        });
        renderChips();
      },
      clear() { selected = []; const inp = document.getElementById(inputId); if (inp) inp.value = ''; renderChips(); }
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
      #economyAdmissionsSection input.ea-input, #economyAdmissionsSection input.ea-plain { width:100%; border:1.5px solid var(--ea-border); border-radius:10px; padding:9px 12px; font-size:13.5px; background:#fff; transition:border-color .15s, box-shadow .15s, background .15s; box-sizing:border-box; }
      #economyAdmissionsSection input.ea-input:hover, #economyAdmissionsSection input.ea-plain:hover { border-color:#c7d2e0; }
      #economyAdmissionsSection input.ea-input:focus, #economyAdmissionsSection input.ea-plain:focus { outline:none; border-color:var(--ea-primary); box-shadow:0 0 0 3px rgba(37,99,235,.15); }
      /* Native <select> — custom chevron, no browser default arrow, richer hover/focus states */
      #economyAdmissionsSection select.ea-input { width:100%; border:1.5px solid var(--ea-border); border-radius:10px; padding:9px 34px 9px 12px; font-size:13.5px; background-color:#fff;
        background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='20' height='20' viewBox='0 0 20 20' fill='none'><path d='M5.5 8L10 12.5L14.5 8' stroke='%2364748b' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'/></svg>");
        background-repeat:no-repeat; background-position: left 10px center; background-size:16px;
        appearance:none; -webkit-appearance:none; -moz-appearance:none;
        transition:border-color .15s, box-shadow .15s, background-color .15s; box-sizing:border-box; cursor:pointer; color:var(--ea-text); font-weight:600; }
      #economyAdmissionsSection select.ea-input:hover { border-color:var(--ea-primary); background-color:#f8faff; }
      #economyAdmissionsSection select.ea-input:focus { outline:none; border-color:var(--ea-primary); box-shadow:0 0 0 3px rgba(37,99,235,.15); }
      #economyAdmissionsSection select.ea-input:disabled { opacity:.6; cursor:not-allowed; }
      #economyAdmissionsSection .ea-combo-row { display:flex; gap:6px; align-items:stretch; }
      #economyAdmissionsSection .ea-combo { position:relative; flex:1; min-width:0; }
      #economyAdmissionsSection .ea-combo input.ea-input { background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 20 20' fill='none'><path d='M5.5 8L10 12.5L14.5 8' stroke='%2394a3b8' stroke-width='1.6' stroke-linecap='round' stroke-linejoin='round'/></svg>"); background-repeat:no-repeat; background-position:left 11px center; background-size:15px; padding-left:32px; }
      #economyAdmissionsSection .ea-add-btn { flex-shrink:0; width:38px; border-radius:10px; border:1.5px solid var(--ea-green); color:var(--ea-green); background:#f0fdf4; font-size:18px; font-weight:800; cursor:pointer; transition:.15s; }
      #economyAdmissionsSection .ea-add-btn:hover { background:var(--ea-green); color:#fff; transform:translateY(-1px); box-shadow:0 4px 10px -3px rgba(22,163,74,.5); }
      #economyAdmissionsSection .ea-combo-list { position:absolute; z-index:40; top:calc(100% + 6px); right:0; left:0; max-height:250px; overflow-y:auto; background:#fff; border:1px solid var(--ea-border); border-radius:12px; box-shadow:0 16px 32px -10px rgba(15,23,42,.3); padding:5px; animation: ea-pop-in .12s ease-out; }
      #economyAdmissionsSection .ea-combo-list.hidden { display:none; }
      #economyAdmissionsSection .ea-combo-opt { padding:8.5px 12px; font-size:13px; cursor:pointer; border-radius:8px; border-right:3px solid transparent; transition:background .1s, border-color .1s; }
      #economyAdmissionsSection .ea-combo-opt:hover { background:#eff6ff; border-right-color:var(--ea-primary); color:var(--ea-primary-dark); font-weight:600; }
      #economyAdmissionsSection .ea-combo-empty { padding:12px; font-size:12.5px; color:var(--ea-muted); text-align:center; }
      @keyframes ea-pop-in { from { opacity:0; transform:translateY(-4px); } to { opacity:1; transform:translateY(0); } }
      #economyAdmissionsSection .ea-combo-list::-webkit-scrollbar { width:7px; }
      #economyAdmissionsSection .ea-combo-list::-webkit-scrollbar-thumb { background:#cbd5e1; border-radius:10px; }
      /* Multi-select (checkbox) combobox — procedures field */
      #economyAdmissionsSection .ea-multi-opt { display:flex; align-items:center; gap:9px; padding:8.5px 12px; font-size:13px; cursor:pointer; border-radius:8px; border-right:3px solid transparent; transition:background .1s, border-color .1s; }
      #economyAdmissionsSection .ea-multi-opt:hover { background:#eff6ff; border-right-color:var(--ea-primary); }
      #economyAdmissionsSection .ea-multi-opt input[type=checkbox] { width:16px; height:16px; accent-color:var(--ea-primary); cursor:pointer; flex-shrink:0; }
      #economyAdmissionsSection .ea-multi-opt.checked { background:#eff6ff; font-weight:700; color:var(--ea-primary-dark); }
      #economyAdmissionsSection .ea-chips { display:flex; flex-wrap:wrap; gap:6px; margin-top:8px; min-height:0; }
      #economyAdmissionsSection .ea-chip { display:inline-flex; align-items:center; gap:6px; background:linear-gradient(135deg,#eef2ff,#e0e7ff); color:#3730a3; border:1px solid #c7d2fe; border-radius:999px; padding:4px 6px 4px 12px; font-size:12.3px; font-weight:700; }
      #economyAdmissionsSection .ea-chip button { border:none; background:#fff; color:#4338ca; width:18px; height:18px; border-radius:50%; cursor:pointer; font-size:12px; line-height:1; display:flex; align-items:center; justify-content:center; font-weight:800; transition:.12s; }
      #economyAdmissionsSection .ea-chip button:hover { background:#4338ca; color:#fff; }
      #economyAdmissionsSection .ea-chip-empty { font-size:12px; color:var(--ea-muted); margin-top:6px; }
      #economyAdmissionsSection .ea-multi-count { display:inline-flex; align-items:center; justify-content:center; min-width:18px; height:18px; padding:0 5px; background:var(--ea-primary); color:#fff; border-radius:999px; font-size:10.5px; font-weight:800; margin-inline-start:6px; }
      /* Collapsible filter panel */
      #economyAdmissionsSection .ea-collapsible-head { display:flex; align-items:center; justify-content:space-between; gap:10px; cursor:pointer; user-select:none; background:var(--ea-bg-soft); border:1px solid var(--ea-border); border-radius:12px; padding:12px 16px; transition:background .15s, border-color .15s; }
      #economyAdmissionsSection .ea-collapsible-head:hover { background:#eef2ff; border-color:#c7d2fe; }
      #economyAdmissionsSection .ea-collapsible-head-left { display:flex; align-items:center; gap:9px; font-size:13.5px; font-weight:800; color:#334155; }
      #economyAdmissionsSection .ea-collapsible-chevron { font-size:12px; color:var(--ea-primary); transition:transform .2s ease; display:inline-block; }
      #economyAdmissionsSection .ea-collapsible.open .ea-collapsible-chevron { transform:rotate(180deg); }
      #economyAdmissionsSection .ea-collapsible-body { max-height:0; overflow:hidden; transition:max-height .25s ease, opacity .2s ease, margin-top .2s ease; opacity:0; margin-top:0; }
      #economyAdmissionsSection .ea-collapsible.open .ea-collapsible-body { max-height:2000px; opacity:1; margin-top:14px; }
      #economyAdmissionsSection .ea-active-filter-pill { background:var(--ea-primary); color:#fff; border-radius:999px; padding:2px 9px; font-size:11px; font-weight:800; }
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
      /* v3 additions */
      #economyAdmissionsSection .ea-edit-banner { display:flex; align-items:center; justify-content:space-between; gap:12px; background:#eff6ff; border:1.5px dashed var(--ea-primary); color:#1d4ed8; border-radius:10px; padding:10px 14px; font-size:12.8px; font-weight:600; margin-top:14px; }
      #economyAdmissionsSection .ea-edit-btn { background:#eef2ff; color:#4338ca; border:1px solid #c7d2fe; border-radius:8px; padding:4px 10px; font-size:12px; font-weight:700; cursor:pointer; margin-inline-end:6px; }
      #economyAdmissionsSection .ea-edit-btn:hover { background:#4338ca; color:#fff; }
      #economyAdmissionsSection .ea-delete-btn { background:#fef2f2; color:#b91c1c; border:1px solid #fecaca; border-radius:8px; padding:4px 10px; font-size:12px; font-weight:700; cursor:pointer; }
      #economyAdmissionsSection .ea-delete-btn:hover { background:#b91c1c; color:#fff; }
      #economyAdmissionsSection th.ea-nosort { cursor:default; }
      #economyAdmissionsSection tfoot.ea-table-foot, #economyAdmissionsSection .ea-table-foot td { background:var(--ea-bg-soft); font-weight:700; padding:9px 10px; border-top:2px solid var(--ea-border); position:sticky; bottom:0; }
      #economyAdmissionsSection .ea-adv-box { background:var(--ea-bg-soft); border:1px solid var(--ea-border); border-radius:12px; padding:14px 16px; margin-bottom:14px; }
      #economyAdmissionsSection .ea-adv-title { font-size:12.5px; font-weight:800; color:#334155; margin-bottom:10px; }
      #economyAdmissionsSection .ea-adv-conditions { display:flex; flex-direction:column; gap:8px; }
      #economyAdmissionsSection .ea-adv-row { display:grid; grid-template-columns: 1.4fr 1fr 1.2fr; gap:8px; }
      @media (max-width: 700px) { #economyAdmissionsSection .ea-adv-row { grid-template-columns: 1fr; } }
      #economyAdmissionsSection .ea-adv-combinator-wrap { max-width:260px; }
      #economyAdmissionsSection .ea-adv-actions { display:flex; gap:8px; flex-wrap:wrap; margin-top:12px; }
      #economyAdmissionsSection .ea-export-btn { background:var(--ea-amber); color:#fff; border:none; border-radius:10px; padding:10px 16px; font-weight:700; font-size:13.5px; cursor:pointer; }
      #economyAdmissionsSection .ea-export-btn:hover { background:#b45309; }
      #economyAdmissionsSection .ea-export-btn:disabled { opacity:.6; cursor:not-allowed; }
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
              <div style="display:flex;gap:6px;flex-wrap:wrap;">
                <button id="econSearchBtn" type="button" class="ea-search-btn">🔍 بحث ومزامنة</button>
                <button id="econRefreshBtn" type="button" class="ea-search-btn" style="background:#64748b;" title="تجاهل النسخة المحلية وإعادة الجلب من HIS">🔄 تحديث من HIS</button>
              </div>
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
            <div class="ea-field"><label class="ea-label">سعر الكشف (أتعاب الطبيب) — ج.م</label><input id="econConsultationFee" type="number" step="0.01" min="0" class="ea-input" placeholder="مثال: 300"></div>
            <div class="ea-field" style="grid-column: span 2;"><label class="ea-label">التشخيص</label><input id="econDiagnosis" class="ea-input"></div>
            <div class="ea-field" style="grid-column: span 4;"><label class="ea-label">ملاحظات</label><textarea id="econNotes" class="ea-input" rows="3" placeholder="أي ملاحظات إضافية عن هذه التسجيلة..."></textarea></div>
          </div>
          <div id="econEditBanner" class="ea-edit-banner" style="display:none;">
            <span>✎أنت الآن تعدّل تسجيل موجود مسبقًا — احفظ التعديلات أو ألغِ التعديل للعودة لإدخال تسجيل جديدة.</span>
            <button type="button" id="econCancelEditBtn" class="ea-reset-btn">إلغاء التعديل</button>
          </div>
          <hr class="ea-divider">
          <label class="ea-checkbox-row" style="display:flex; align-items:center; gap:8px; margin-bottom:10px; font-size:13px;">
            <input type="checkbox" id="econKeepPatientForAnotherLine">
            <span>➕ الاحتفاظ ببيانات المريض بعد الحفظ لإضافة سطر آخر لنفس المريض اليوم (يُتجاهل أثناء تعديل تسجيلة موجودة)</span>
          </label>
          <div style="display:flex; gap:10px;">
            <button type="submit" id="econSaveBtn" class="ea-save-btn">💾 حفظ دخول اليوم</button>
            <button type="button" id="econResetBtn" class="ea-reset-btn">↺ إعادة تعيين النموذج</button>
          </div>
        </form>

        <div id="econOwnerPanelSlot"></div>

        <div class="ea-card">
          <h2><span class="ea-badge-num">3</span> مرضى اليوم المسجلون</h2>
          <p class="ea-sub">فلتر النتائج حسب الفترة الزمنية أو الطبيب أو الطبيب المحول أو الحالة المالية أو الإجراء، وانقر على عناوين الأعمدة للفرز.</p>

          <div class="ea-collapsible" id="econFiltersCollapsible">
            <div class="ea-collapsible-head" id="econFiltersToggle">
              <span class="ea-collapsible-head-left">🔍 خيارات الفلترة والتصدير <span id="econActiveFilterPill"></span></span>
              <span class="ea-collapsible-chevron">▾</span>
            </div>
            <div class="ea-collapsible-body">
              <div class="ea-filter-bar">
                <div class="ea-field"><label class="ea-label">من تاريخ</label><input id="econFilterFrom" type="date" class="ea-input" value="${today()}"></div>
                <div class="ea-field"><label class="ea-label">إلى تاريخ</label><input id="econFilterTo" type="date" class="ea-input" value="${today()}"></div>
                <div id="econFilterPhysicianSlot"></div>
                <div id="econFilterReferralSlot"></div>
                <div id="econFilterFinancialSlot"></div>
                <div id="econFilterProcedureSlot"></div>
                <div id="econFilterUserSlot"></div>
                <div class="ea-field"><label class="ea-label">بحث بالاسم / الرقم القومي</label><input id="econFilterText" class="ea-input" placeholder="اكتب للبحث السريع..."></div>
                <div class="ea-field" style="justify-content:flex-end; flex-direction:row; gap:8px; min-width:auto;">
                  <button id="econApplyFilters" class="ea-search-btn">تطبيق الفلاتر</button>
                  <button id="econResetFilters" class="ea-reset-btn">إعادة تعيين</button>
                </div>
              </div>

              <div class="ea-adv-box">
                <div class="ea-adv-title">فلترة متقدمة — اختر أي حقل وأي شرطين معًا ثم اضغط بحث</div>
                <div class="ea-adv-conditions">
                  ${conditionRowHTML(1)}
                  <div class="ea-adv-combinator-wrap">
                    <select id="econAdvCombinator" class="ea-input">
                      <option value="and">و (كلا الشرطين معًا)</option>
                      <option value="or">أو (أي من الشرطين)</option>
                    </select>
                  </div>
                  ${conditionRowHTML(2)}
                </div>
                <div class="ea-adv-actions">
                  <button id="econAdvSearchBtn" class="ea-search-btn">🔎 بحث بالشروط المتقدمة</button>
                  <button id="econAdvResetBtn" class="ea-reset-btn">مسح الشروط المتقدمة</button>
                  <button id="econExportBtn" class="ea-export-btn">⬇️ تصدير Excel (النتائج المعروضة حاليًا)</button>
                </div>
              </div>
            </div>
          </div>

          <div id="econTableBox" class="ea-table-wrap" style="margin-top:16px;"></div>
        </div>
      </div>`;
  }

  // v4: small visual cue on the collapsed filter header showing whether
  // non-default filters are currently applied, so the user doesn't have
  // to open the panel just to check.
  function updateActiveFilterPill() {
    const pill = document.getElementById('econActiveFilterPill');
    if (!pill) return;
    const f = currentFilters || {};
    const activeCount = ['physician', 'referral', 'financial', 'procedure', 'user']
      .filter(k => f[k]).length + (f.from !== today() || f.to !== today() ? 1 : 0);
    pill.innerHTML = activeCount ? `<span class="ea-active-filter-pill">${activeCount} فلتر مُفعّل</span>` : '';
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
  // Wipes everything a PREVIOUS patient left in the patient-derived fields.
  // (set() below only writes non-empty values, so without this a patient
  // whose phone/nationality is blank would silently inherit the last one's.)
  function clearPatientFields() {
    ['econHisMr','econLocalPatientId','econArabicName','econEnglishName','econNationalId','econPhone','econBirthDate','econLastVisit']
      .forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
    if (combos.nationality) combos.nationality.clear();
    if (combos.financial) combos.financial.clear();
  }

  function applyRegistryToForm(row) {
    const raw = row.raw_his || {};
    const hmis = raw.hmis || {};
    const cmis = raw.cmis || {};
    const mr = String(row.his_mr || raw.mr || '');
    const loadedMr = (document.getElementById('econHisMr') || {}).value || '';
    if (!loadedMr || loadedMr !== mr) clearPatientFields();   // different patient => start clean

    const set = (id, v) => { const el = document.getElementById(id); if (el && v != null && v !== '') el.value = v; };
    set('econHisMr', mr);
    set('econLocalPatientId', row.id);
    set('econArabicName', row.arabic_name || raw.arabic_name);
    set('econEnglishName', row.english_name || raw.english_name);
    set('econNationalId', row.national_id || raw.national_id);
    set('econPhone', row.phone || raw.phone);
    set('econBirthDate', fmtDate(row.birth_date) || ddmmyyyyToIso(raw.birth_date));
    set('econLastVisit', fmtDate(row.last_visit_date) || ddmmyyyyToIso(hmis.last_visit_date));

    const badges = [];
    const hospital = row.hospital_code || cmis.hospital_code || hmis.hospital_code;
    const visit = row.visit_number != null ? row.visit_number : cmis.visit_number;
    if (hospital) badges.push(`كود المستشفى: ${esc(hospital)}`);
    if (visit != null && visit !== '') badges.push(`رقم الزيارة: ${esc(visit)}`);
    if (row.last_synced_at) badges.push(`آخر مزامنة: ${esc(fmtDateTime(row.last_synced_at))}`);

    const nationality = pick(raw, 'nationality', 'Nationality', 'NATIONALITY', 'nationality_ar');
    if (nationality && combos.nationality) {
      const opts = combos.nationality.getOptionsList();
      const needle = normalizeNationality(nationality);
      const match = opts.find(o => o.label.toLowerCase().includes(needle));
      if (match) combos.nationality.setSelected(match.id, match.label);
      else combos.nationality.setSelected(null, String(nationality));
    }

    // Financial category ("نفقة", ...) -> the financial-status dropdown.
    const finCat = pick(raw, 'financial_category') || hmis.financial_category;
    let finHint = '';
    if (finCat && combos.financial) {
      const m = matchFinancialCategory(finCat, combos.financial.getOptionsList());
      if (m) combos.financial.setSelected(m.id, m.label);
      else finHint = `<span class="ea-badge" style="background:#fffbeb;border-color:#f59e0b;color:#92400e;">الحالة المالية في HIS: ${esc(finCat)} — غير موجودة في القائمة، اختر الحالة المناسبة يدويًا</span>`;
    }

    const badgeBox = document.getElementById('econPatientBadges');
    if (badgeBox) badgeBox.innerHTML = badges.map(p => `<span class="ea-badge">${p}</span>`).join('') + finHint;
    document.getElementById('econSyncHint').style.display = 'none';
  }

  // opts.force === true  ->  skip the local copy and re-read from HIS.
  async function lookupPatient(opts) {
    const force = !!(opts && opts.force === true);   // click handlers pass an Event here; only an explicit flag counts
    const type = document.getElementById('econSearchType').value;
    const value = document.getElementById('econSearchValue').value.trim();
    if (!value) return notify('أدخل رقم HIS أو الرقم القومي أولاً', 'error');
    document.getElementById('econSyncHint').style.display = 'none';
    setLookupStatus('جارٍ البحث في سجل المرضى المحلي...', 'loading');

    const column = type === 'mr' ? 'his_mr' : 'national_id';
    let localRow = null;
    try {
      const r = await axios.get(`${SUPABASE_URL}/rest/v1/${T_REGISTRY}?select=*&${column}=eq.${encodeURIComponent(value)}&limit=1`, { headers: headers() });
      if (r.data && r.data.length) {
        localRow = r.data[0];
        if (!force && !registryNeedsRefresh(localRow)) {
          applyRegistryToForm(localRow);
          setLookupStatus('✓ تم العثور على المريض في السجل المحلي', 'success');
          // Repairs the patients-table link for older rows; never blocks the UI.
          syncPatientsTable(localRow).catch(() => {});
          return;
        }
      }
    } catch (e) { console.warn('registry lookup failed', e?.response?.data || e.message); }

    await syncFromHIS(type, value, localRow);
  }

  // localRow (optional) = the cached copy we fall back to if HIS can't be reached.
  async function syncFromHIS(type, value, localRow) {
    setLookupStatus(localRow ? 'جارٍ تحديث بيانات المريض من نظام HIS...' : 'غير موجود محليًا — جارٍ الجلب من نظام HIS ومزامنته...', 'loading');
    try {
      const r = await axios.post(EDGE_URL, { search_type: type, search_value: value }, { headers: headers(), timeout: 70000 });
      const raw = r.data.patient || r.data;

      // Belt and braces: never accept data for a different MR than requested.
      if (type === 'mr' && String(raw.mr || '').replace(/^0+/, '') !== String(value).replace(/^0+/, '')) {
        throw { response: { data: { code: 'MISMATCH', request_id: r.data.meta && r.data.meta.request_id } } };
      }

      const registryRow = await upsertRegistry(raw, type, value);
      await syncPatientsTable(registryRow || raw);
      applyRegistryToForm(registryRow || raw);

      const warn = hisWarningsText(r.data.warnings);
      setLookupStatus('✓ تم جلب بيانات المريض من HIS وحفظها في السجل المحلي' + (warn ? ` ⚠ ${warn}` : ''), 'success');
    } catch (e) {
      console.error('HIS sync failed', e?.response?.data || e);
      const msg = hisErrorText(e);
      if (localRow) {
        // HIS unavailable/unsure: keep working with the cached copy, but say so.
        applyRegistryToForm(localRow);
        setLookupStatus(`⚠ ${msg} — تم عرض النسخة المحلية المحفوظة (قد تكون غير محدّثة).`, 'error');
      } else {
        setLookupStatus(msg, 'error');
        if (e?.response?.data?.code === 'NOT_FOUND') document.getElementById('econSyncHint').style.display = 'block';
      }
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

  // v5 (README note #16): partial reset used after saving a brand-new
  // (non-edit) entry when "keep patient for another line" is checked.
  // Clears only the per-line fields — the ones that plausibly differ
  // between two lines for the same patient/day — and leaves every
  // patient-identifying and shared field exactly as the user left it, so
  // they can immediately save a second, independent row for that same
  // patient without re-searching or retyping anything.
  function resetEntryFieldsKeepPatient() {
    const el = id => document.getElementById(id);
    if (el('econConsultationFee')) el('econConsultationFee').value = '';
    if (el('econNotes')) el('econNotes').value = '';
    if (combos.procedure) combos.procedure.clear();
    setLookupStatus('تم الاحتفاظ ببيانات المريض — أضف الإجراء/التفاصيل الخاصة بالسطر التالي واحفظ مرة أخرى.', 'success');
  }

  /* ============================================================
   * v3: EDIT-EXISTING-ENTRY FLOW
   * ============================================================ */
  function comboSetFromValue(combo, list, value, fallbackText) {
    if (!combo) return;
    if (value == null || value === '') return;
    const match = (list || []).find(o => String(o.id) === String(value) || String(o.label).toLowerCase() === String(value).toLowerCase());
    if (match) combo.setSelected(match.id, match.label);
    else combo.setSelected(null, fallbackText != null ? fallbackText : String(value));
  }

  function startEditAdmission(row) {
    if (!canEditRow(row)) { notify('لا تملك صلاحية تعديل هذه التسجيلة', 'error'); return; }
    editingAdmissionId = row.id;

    const set = (id, v) => { const el = document.getElementById(id); if (el) el.value = v != null ? v : ''; };
    set('econHisMr', row.his_mr);
    set('econLocalPatientId', row.local_patient_id);
    set('econArabicName', row.arabic_name);
    set('econEnglishName', row.english_name);
    set('econNationalId', row.national_id);
    set('econPhone', row.phone);
    set('econBirthDate', fmtDate(row.birth_date));
    set('econLastVisit', fmtDate(row.last_visit_date));
    set('econRoom', row.room_number);
    set('econDiagnosis', row.diagnosis);
    set('econAdmissionDate', fmtDate(row.admission_date) || today());
    set('econConsultationFee', row.consultation_fee != null ? row.consultation_fee : '');
    set('econNotes', row.notes);

    comboSetFromValue(combos.nationality, combos.nationality ? combos.nationality.getOptionsList() : [], row.nationality, row.nationality);
    comboSetFromValue(combos.physician, physicianOptionsCache, row.physician_id, row.physician_name);
    comboSetFromValue(combos.referral, physicianOptionsCache, row.referring_physician_id, row.referring_physician_name);
    // v4: the procedure field is a multi-select — an edited row still
    // carries exactly one procedure, so preselect it as a single chip;
    // the user can add more procedures on top of it (see saveAdmission's
    // edit branch, which turns any additional ones into new rows).
    if (combos.procedure) combos.procedure.setSelectedMulti([row.procedure_name]);
    comboSetFromValue(combos.financial, combos.financial ? combos.financial.getOptionsList() : [], row.financial_status, row.financial_status);
    comboSetFromValue(combos.visitType, combos.visitType ? combos.visitType.getOptionsList() : [], row.visit_type, row.visit_type);

    const banner = document.getElementById('econEditBanner');
    if (banner) banner.style.display = 'flex';
    const saveBtn = document.getElementById('econSaveBtn');
    if (saveBtn) saveBtn.textContent = '💾 حفظ التعديلات';

    const form = document.getElementById('econAdmissionForm');
    if (form) form.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function cancelEdit() {
    editingAdmissionId = null;
    const banner = document.getElementById('econEditBanner');
    if (banner) banner.style.display = 'none';
    const saveBtn = document.getElementById('econSaveBtn');
    if (saveBtn) saveBtn.textContent = '💾 حفظ دخول اليوم';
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
    { key: 'admission_date', label: 'تاريخ الدخول', display: r => fmtDate(r.admission_date) },
    { key: 'consultation_fee', label: 'سعر الكشف', display: r => r.consultation_fee != null ? `${Number(r.consultation_fee).toLocaleString()} ج.م` : '-' },
    { key: 'notes', label: 'ملاحظات', display: r => r.notes ? `<span title="${esc(r.notes)}">${esc(r.notes.length > 28 ? r.notes.slice(0, 28) + '…' : r.notes)}</span>` : '-' },
    { key: 'created_by_name', label: 'أُدخلت بواسطة' },
    { key: '__actions', label: 'إجراءات', sortable: false, display: r => `
      ${canEditRow(r) ? `<button type="button" class="ea-edit-btn" data-edit-id="${esc(r.id)}">✎ تعديل</button>` : ''}
      ${canDeleteRow(r) ? `<button type="button" class="ea-delete-btn" data-delete-id="${esc(r.id)}">🗑️ حذف</button>` : ''}
    ` }
  ];

  function applyTextSearchAndRender() {
    const q = (document.getElementById('econFilterText')?.value || '').trim().toLowerCase();
    let rows = lastRows;
    if (q) rows = rows.filter(r => (r.arabic_name || '').toLowerCase().includes(q) || (r.national_id || '').toLowerCase().includes(q) || (r.his_mr || '').toLowerCase().includes(q));
    rows = applyAdvancedConditions(rows);
    rows = sortRows(rows, currentSort.key, currentSort.dir);
    lastVisibleRows = rows; // v3: what's actually on screen right now = what gets exported
    renderTable(rows);
  }

  /* ============================================================
   * v3: ADVANCED / MULTI-FIELD FILTERING (up to 2 combinable conditions)
   * ============================================================ */
  const FILTERABLE_FIELDS = [
    { key: 'arabic_name', label: 'الاسم', type: 'text', get: r => r.arabic_name },
    { key: 'his_mr', label: 'MR', type: 'text', get: r => r.his_mr },
    { key: 'national_id', label: 'الرقم القومي', type: 'text', get: r => r.national_id },
    { key: 'physician', label: 'الطبيب المعالج', type: 'text', get: r => labelFor(physicianOptionsCache, r.physician_id, r.physician_name) },
    { key: 'referral', label: 'الطبيب المحول', type: 'text', get: r => labelFor(physicianOptionsCache, r.referring_physician_id, r.referring_physician_name) },
    { key: 'procedure_name', label: 'الإجراء / العلاج', type: 'text', get: r => r.procedure_name },
    { key: 'financial_status', label: 'الحالة المالية', type: 'text', get: r => labelFor(combos.financial ? combos.financial.getOptionsList() : [], r.financial_status, r.financial_status) },
    { key: 'visit_type', label: 'نوع الزيارة', type: 'text', get: r => r.visit_type },
    { key: 'nationality', label: 'الجنسية', type: 'text', get: r => r.nationality },
    { key: 'room_number', label: 'رقم الغرفة', type: 'text', get: r => r.room_number },
    { key: 'diagnosis', label: 'التشخيص', type: 'text', get: r => r.diagnosis },
    { key: 'notes', label: 'ملاحظات', type: 'text', get: r => r.notes },
    { key: 'created_by_name', label: 'أُدخلت بواسطة', type: 'text', get: r => r.created_by_name },
    { key: 'admission_date', label: 'تاريخ الدخول', type: 'date', get: r => r.admission_date },
    { key: 'consultation_fee', label: 'سعر الكشف', type: 'number', get: r => Number(r.consultation_fee || 0) }
  ];
  const TEXT_OPS = [ ['contains','يحتوي على'], ['equals','يساوي'], ['not_equals','لا يساوي'] ];
  const NUM_OPS  = [ ['eq','يساوي'], ['gt','أكبر من'], ['gte','أكبر أو يساوي'], ['lt','أصغر من'], ['lte','أصغر أو يساوي'] ];
  const DATE_OPS = [ ['eq','يساوي'], ['after','بعد'], ['before','قبل'] ];

  function opsFor(type) { return type === 'number' ? NUM_OPS : type === 'date' ? DATE_OPS : TEXT_OPS; }

  function readCondition(n) {
    const field = document.getElementById(`econAdvField${n}`)?.value;
    const op = document.getElementById(`econAdvOp${n}`)?.value;
    const value = (document.getElementById(`econAdvValue${n}`)?.value || '').trim();
    if (!field || !value) return null;
    const def = FILTERABLE_FIELDS.find(f => f.key === field);
    if (!def) return null;
    return { def, op, value };
  }

  function matchCondition(row, cond) {
    const raw = cond.def.get(row);
    if (cond.def.type === 'number') {
      const v = Number(raw || 0), target = parseFloat(cond.value);
      if (Number.isNaN(target)) return true;
      if (cond.op === 'eq') return v === target;
      if (cond.op === 'gt') return v > target;
      if (cond.op === 'gte') return v >= target;
      if (cond.op === 'lt') return v < target;
      if (cond.op === 'lte') return v <= target;
      return true;
    }
    if (cond.def.type === 'date') {
      const v = fmtDate(raw), target = cond.value;
      if (cond.op === 'eq') return v === target;
      if (cond.op === 'after') return v > target;
      if (cond.op === 'before') return v < target;
      return true;
    }
    const v = String(raw || '').toLowerCase(), target = cond.value.toLowerCase();
    if (cond.op === 'equals') return v === target;
    if (cond.op === 'not_equals') return v !== target;
    return v.includes(target); // contains (default)
  }

  function applyAdvancedConditions(rows) {
    const c1 = readCondition(1), c2 = readCondition(2);
    if (!c1 && !c2) return rows;
    const combinator = document.getElementById('econAdvCombinator')?.value || 'and';
    return rows.filter(r => {
      const m1 = c1 ? matchCondition(r, c1) : null;
      const m2 = c2 ? matchCondition(r, c2) : null;
      if (c1 && c2) return combinator === 'or' ? (m1 || m2) : (m1 && m2);
      return c1 ? m1 : m2;
    });
  }

  function conditionRowHTML(n) {
    return `<div class="ea-adv-row">
      <select id="econAdvField${n}" class="ea-input ea-adv-select">
        <option value="">${n === 1 ? '— اختر حقلاً (الشرط الأول) —' : '— اختر حقلاً (الشرط الثاني، اختياري) —'}</option>
        ${FILTERABLE_FIELDS.map(f => `<option value="${f.key}" data-type="${f.type}">${esc(f.label)}</option>`).join('')}
      </select>
      <select id="econAdvOp${n}" class="ea-input ea-adv-op">${TEXT_OPS.map(([v,l]) => `<option value="${v}">${l}</option>`).join('')}</select>
      <input id="econAdvValue${n}" class="ea-input ea-adv-value" placeholder="القيمة...">
    </div>`;
  }

  function wireConditionRow(n) {
    const fieldSel = document.getElementById(`econAdvField${n}`);
    const opSel = document.getElementById(`econAdvOp${n}`);
    if (!fieldSel || !opSel) return;
    fieldSel.addEventListener('change', () => {
      const type = fieldSel.selectedOptions[0]?.dataset.type || 'text';
      opSel.innerHTML = opsFor(type).map(([v,l]) => `<option value="${v}">${l}</option>`).join('');
      const valInput = document.getElementById(`econAdvValue${n}`);
      if (valInput) valInput.type = type === 'number' ? 'number' : type === 'date' ? 'date' : 'text';
    });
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
    const feesTotal = rows.reduce((s, r) => s + (Number(r.consultation_fee) || 0), 0);
    box.innerHTML = `<table class="ea-table">
      <thead><tr>${COLS.map(c => `<th data-key="${c.key}" ${c.sortable === false ? 'class="ea-nosort"' : ''}>${esc(c.label)} ${c.sortable === false ? '' : arrow(c.key)}</th>`).join('')}</tr></thead>
      <tbody>${rows.map(r => `<tr>${COLS.map(c => `<td>${c.display ? c.display(r) : esc(r[c.key])}</td>`).join('')}</tr>`).join('')}</tbody>
      <tfoot><tr class="ea-table-foot">
        <td colspan="9">الإجمالي — ${rows.length} تسجيلة</td>
        <td style="font-weight:800;">${feesTotal.toLocaleString()} ج.م</td>
        <td colspan="3"></td>
      </tr></tfoot>
    </table>`;
    box.querySelectorAll('thead th:not(.ea-nosort)').forEach(th => {
      th.addEventListener('click', () => {
        const key = th.dataset.key;
        currentSort = { key, dir: currentSort.key === key && currentSort.dir === 'asc' ? 'desc' : 'asc' };
        applyTextSearchAndRender();
      });
    });
    box.querySelectorAll('.ea-edit-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const row = lastRows.find(r => String(r.id) === String(btn.dataset.editId));
        if (row) startEditAdmission(row);
      });
    });
    box.querySelectorAll('.ea-delete-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const row = lastRows.find(r => String(r.id) === String(btn.dataset.deleteId));
        if (row) deleteAdmission(row);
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
   * v3: REVENUE MODULE CROSS-LINK + EXCEL EXPORT
   * (see README notes #8 and #9 at the top of this file)
   * ============================================================ */
  function chunk(arr, n) {
    const out = [];
    for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
    return out;
  }

  // national_id (economy_daily_admissions) -> patients.id, batched to keep
  // the PostgREST `in.()` filter short. Rows whose national_id has no match
  // in `patients` are simply left out of the map (treated as 0 revenue).
  async function mapNationalIdsToPatientIds(nationalIds) {
    const map = {};
    const unique = [...new Set(nationalIds.filter(Boolean))];
    for (const batch of chunk(unique, 100)) {
      try {
        const r = await axios.get(
          `${SUPABASE_URL}/rest/v1/${T_PATIENTS}?select=id,national_id&national_id=in.(${batch.map(v => encodeURIComponent(v)).join(',')})`,
          { headers: headers() }
        );
        (r.data || []).forEach(p => { map[p.national_id] = p.id; });
      } catch (e) { console.warn('mapNationalIdsToPatientIds batch failed', e?.response?.data || e.message); }
    }
    return map;
  }

  // Sums revenue_entries.total_value per (patient_id, revenue_date), for the
  // given patient ids, restricted to the [from, to] admission-date span being
  // exported. This is deliberately a per-patient-per-day SUM (not a single
  // row lookup) because a patient can have more than one revenue_entries row
  // on the same day (e.g. a direct fee + a cross-department service).
  async function fetchRevenueTotalsByPatientDay(patientIds, from, to) {
    const totals = {};
    const unique = [...new Set(patientIds.filter(Boolean))];
    if (!unique.length || !from || !to) return totals;
    for (const batch of chunk(unique, 80)) {
      try {
        const r = await axios.get(
          `${SUPABASE_URL}/rest/v1/${T_REVENUE}?select=patient_id,revenue_date,total_value&patient_id=in.(${batch.join(',')})&revenue_date=gte.${from}&revenue_date=lte.${to}`,
          { headers: headers() }
        );
        (r.data || []).forEach(row => {
          const key = `${row.patient_id}|${row.revenue_date}`;
          totals[key] = (totals[key] || 0) + (row.total_value || 0);
        });
      } catch (e) { console.warn('fetchRevenueTotalsByPatientDay batch failed', e?.response?.data || e.message); }
    }
    return totals;
  }

  // Attaches `_patient_id` and `_revenue_collected` (that patient's total
  // revenue.js revenue for that exact admission_date — NEVER mixed with
  // consultation_fee, per the requirement that the two stay in separate
  // columns) to every row about to be exported.
  async function buildCrossLinkedRows(rows) {
    if (!rows.length) return rows;
    const dates = rows.map(r => fmtDate(r.admission_date)).filter(Boolean).sort();
    const from = dates[0], to = dates[dates.length - 1];
    const idMap = await mapNationalIdsToPatientIds(rows.map(r => r.national_id));
    const patientIds = Object.values(idMap);
    const totals = await fetchRevenueTotalsByPatientDay(patientIds, from, to);
    return rows.map(r => {
      const pid = idMap[r.national_id] || null;
      const date = fmtDate(r.admission_date);
      const revenue = pid ? (totals[`${pid}|${date}`] || 0) : 0;
      return { ...r, _patient_id: pid, _revenue_collected: revenue };
    });
  }

  /* ============================================================
   * v4: EXCEL STYLING HELPERS (ExcelJS)
   * ============================================================
   * Shared look-and-feel for every sheet: a colored title banner, a
   * bold/colored frozen header row, banded (zebra) body rows, thin
   * borders everywhere, right-aligned RTL text, autofilter on the
   * header, and real Excel conditional-formatting color scales on
   * money/count columns (native to the .xlsx file — still "live" if the
   * user re-sorts or edits the sheet afterwards in Excel itself).
   * ============================================================ */
  const EA_COLORS = {
    bannerFill: 'FF1D4ED8',      // deep blue
    bannerFont: 'FFFFFFFF',
    headerFill: 'FF2563EB',      // primary blue
    headerFont: 'FFFFFFFF',
    zebraFill: 'FFF3F6FD',       // very light blue
    totalFill: 'FFE0E7FF',       // light indigo
    totalFont: 'FF1E293B',
    highlightFill: 'FFFFF7CC',   // soft amber, used for max/min callouts
    border: 'FFCBD5E1'
  };

  function eaThinBorder() {
    const side = { style: 'thin', color: { argb: EA_COLORS.border } };
    return { top: side, bottom: side, left: side, right: side };
  }

  // Writes a merged, colored title banner across the top of a sheet
  // (report title + the active date range + a generation timestamp),
  // then returns the row number the real header row should start on.
  function eaWriteBanner(ws, title, subtitle, colCount) {
    ws.mergeCells(1, 1, 1, colCount);
    const titleCell = ws.getCell(1, 1);
    titleCell.value = title;
    titleCell.font = { bold: true, size: 15, color: { argb: EA_COLORS.bannerFont } };
    titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: EA_COLORS.bannerFill } };
    titleCell.alignment = { vertical: 'middle', horizontal: 'center', readingOrder: 'rtl' };
    ws.getRow(1).height = 26;

    ws.mergeCells(2, 1, 2, colCount);
    const subCell = ws.getCell(2, 1);
    subCell.value = subtitle;
    subCell.font = { italic: true, size: 10.5, color: { argb: EA_COLORS.bannerFont } };
    subCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: EA_COLORS.bannerFill } };
    subCell.alignment = { vertical: 'middle', horizontal: 'center', readingOrder: 'rtl' };
    ws.getRow(2).height = 18;

    return 3; // header row starts here
  }

  // Styles the header row (bold white-on-blue, borders, freeze panes,
  // autofilter) and every data row below it (borders + zebra banding).
  function eaStyleTable(ws, headerRowNum, colCount, dataRowCount, options = {}) {
    const headerRow = ws.getRow(headerRowNum);
    for (let c = 1; c <= colCount; c++) {
      const cell = headerRow.getCell(c);
      cell.font = { bold: true, color: { argb: EA_COLORS.headerFont }, size: 11 };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: EA_COLORS.headerFill } };
      cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true, readingOrder: 'rtl' };
      cell.border = eaThinBorder();
    }
    headerRow.height = 26;

    for (let r = headerRowNum + 1; r <= headerRowNum + dataRowCount; r++) {
      const row = ws.getRow(r);
      const isZebra = (r - headerRowNum) % 2 === 0;
      const isTotalsRow = options.totalsRows && options.totalsRows.includes(r - headerRowNum);
      for (let c = 1; c <= colCount; c++) {
        const cell = row.getCell(c);
        cell.border = eaThinBorder();
        cell.alignment = { vertical: 'middle', horizontal: c === 1 ? 'right' : 'center', readingOrder: 'rtl' };
        if (isTotalsRow) {
          cell.font = { bold: true, color: { argb: EA_COLORS.totalFont } };
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: EA_COLORS.totalFill } };
        } else if (isZebra) {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: EA_COLORS.zebraFill } };
        }
      }
    }

    ws.views = [{ state: 'frozen', ySplit: headerRowNum, rtlView: true }];
    ws.autoFilter = { from: { row: headerRowNum, column: 1 }, to: { row: headerRowNum, column: colCount } };
  }

  // Adds a real, live Excel conditional-formatting 3-color scale to a
  // numeric column (red = low, amber = mid, green = high) spanning the
  // data rows only (header/banner/totals rows excluded).
  function eaAddColorScale(ws, colLetter, firstDataRow, lastDataRow) {
    if (lastDataRow < firstDataRow) return;
    ws.addConditionalFormatting({
      ref: `${colLetter}${firstDataRow}:${colLetter}${lastDataRow}`,
      rules: [{
        type: 'colorScale',
        cfvo: [{ type: 'min' }, { type: 'percentile', value: 50 }, { type: 'max' }],
        color: [{ argb: 'FFF8696B' }, { argb: 'FFFFEB84' }, { argb: 'FF63BE7B' }],
        priority: 1
      }]
    });
  }

  function eaMoneyFmt(cell) { cell.numFmt = '#,##0.00 "ج.م"'; }

  function eaSetColWidths(ws, widths) {
    widths.forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  }

  /* ============================================================
   * v4: SHEET BUILDERS
   * ------------------------------------------------------------
   * IMPORTANT (see README note #10): the consultation fee entered on
   * this form and the revenue collected that same patient/day (pulled
   * from the revenue module) are ALWAYS kept as two separate columns
   * on every sheet below. They are never added together into a
   * combined "total" figure, because a fee is sometimes already
   * included inside a revenue entry and sometimes isn't — summing them
   * could silently double-count money that was only ever collected
   * once.
   * ============================================================ */
  function buildMainSheet(wb, rows, from, to) {
    const ws = wb.addWorksheet('بيانات التسجيل', { views: [{ rtlView: true }] });
    const headers = [
      'تاريخ الدخول', 'الاسم بالعربي', 'الاسم بالإنجليزي', 'MR', 'الرقم القومي', 'الجنسية', 'الهاتف',
      'الطبيب المعالج', 'الطبيب المحول', 'الإجراء / العلاج', 'الحالة المالية', 'نوع الزيارة', 'رقم الغرفة',
      'التشخيص', 'سعر الكشف (أتعاب الطبيب) ج.م', 'إيراد نفس المريض هذا اليوم (من موديول الإيرادات) ج.م',
      'ملاحظات', 'أُدخلت بواسطة', 'تاريخ آخر تعديل'
    ];
    const headerRow = eaWriteBanner(ws, '🏥 تسجيلات القسم الاقتصادي اليومي', `الفترة من ${from} إلى ${to}  —  تم إنشاء التقرير في ${fmtDateTime(new Date().toISOString())}`, headers.length);
    ws.getRow(headerRow).values = headers;

    rows.forEach(r => {
      ws.addRow([
        fmtDate(r.admission_date) || '-',
        r.arabic_name || '-',
        r.english_name || '-',
        r.his_mr || '-',
        r.national_id || '-',
        r.nationality || '-',
        r.phone || '-',
        labelFor(physicianOptionsCache, r.physician_id, r.physician_name) || '-',
        labelFor(physicianOptionsCache, r.referring_physician_id, r.referring_physician_name) || '-',
        r.procedure_name || '-',
        labelFor(combos.financial ? combos.financial.getOptionsList() : [], r.financial_status, r.financial_status) || '-',
        r.visit_type || '-',
        r.room_number || '-',
        r.diagnosis || '-',
        Number(r.consultation_fee || 0),
        Number(r._revenue_collected || 0),
        r.notes || '-',
        r.created_by_name || '-',
        r.updated_at ? fmtDateTime(r.updated_at) : '-'
      ]);
    });

    eaSetColWidths(ws, [12, 22, 22, 12, 16, 14, 14, 20, 20, 26, 18, 20, 10, 24, 24, 32, 30, 18, 18]);
    eaStyleTable(ws, headerRow, headers.length, rows.length);
    for (let r = headerRow + 1; r <= headerRow + rows.length; r++) {
      eaMoneyFmt(ws.getCell(r, 15));
      eaMoneyFmt(ws.getCell(r, 16));
    }
    if (rows.length) {
      eaAddColorScale(ws, 'O', headerRow + 1, headerRow + rows.length); // consultation fee
      eaAddColorScale(ws, 'P', headerRow + 1, headerRow + rows.length); // revenue collected
    }
    return ws;
  }

  function groupByDate(rows) {
    const map = {};
    rows.forEach(r => {
      const d = fmtDate(r.admission_date) || 'غير محدد';
      if (!map[d]) map[d] = { date: d, patients: 0, fees: 0, revenue: 0 };
      map[d].patients += 1;
      map[d].fees += Number(r.consultation_fee || 0);
      map[d].revenue += Number(r._revenue_collected || 0);
    });
    return Object.values(map).sort((a, b) => (a.date < b.date ? -1 : 1));
  }

  function buildDailyStatsSheet(wb, rows, from, to) {
    const ws = wb.addWorksheet('الإحصائيات اليومية', { views: [{ rtlView: true }] });
    const headers = ['التاريخ', 'عدد المرضى المسجلين', 'إجمالي سعر الكشف (ج.م)', 'إجمالي الإيراد المحصل من هؤلاء المرضى (ج.م)'];
    const headerRow = eaWriteBanner(ws, '📊 الإحصائيات اليومية', `الفترة من ${from} إلى ${to}`, headers.length);
    ws.getRow(headerRow).values = headers;

    const byDate = groupByDate(rows);
    byDate.forEach(d => ws.addRow([d.date, d.patients, d.fees, d.revenue]));

    const totalPatients = byDate.reduce((s, d) => s + d.patients, 0);
    const totalFees = byDate.reduce((s, d) => s + d.fees, 0);
    const totalRevenue = byDate.reduce((s, d) => s + d.revenue, 0);
    const totalsRowIdx = byDate.length + 1;
    ws.addRow(['— الإجمالي العام —', totalPatients, totalFees, totalRevenue]);

    const totalsRowNumbers = [totalsRowIdx];
    if (byDate.length) {
      const maxFeeDay = byDate.reduce((a, b) => a.fees >= b.fees ? a : b);
      const maxRevenueDay = byDate.reduce((a, b) => a.revenue >= b.revenue ? a : b);
      const highlightStart = ws.rowCount + 1;
      ws.addRow([`📈 أعلى يوم — سعر كشف: ${maxFeeDay.date}`, maxFeeDay.patients, maxFeeDay.fees, maxFeeDay.revenue]);
      ws.addRow([`📈 أعلى يوم — إيراد: ${maxRevenueDay.date}`, maxRevenueDay.patients, maxRevenueDay.fees, maxRevenueDay.revenue]);
      totalsRowNumbers.push(highlightStart - headerRow, highlightStart - headerRow + 1);
    }

    eaSetColWidths(ws, [30, 20, 24, 34]);
    const dataRowCount = ws.rowCount - headerRow;
    eaStyleTable(ws, headerRow, headers.length, dataRowCount, { totalsRows: totalsRowNumbers });
    for (let r = headerRow + 1; r <= ws.rowCount; r++) { eaMoneyFmt(ws.getCell(r, 3)); eaMoneyFmt(ws.getCell(r, 4)); }
    if (byDate.length) {
      eaAddColorScale(ws, 'C', headerRow + 1, headerRow + byDate.length);
      eaAddColorScale(ws, 'D', headerRow + 1, headerRow + byDate.length);
    }
    return ws;
  }

  function groupByPhysicianAndDate(rows) {
    const map = {};
    rows.forEach(r => {
      const physician = labelFor(physicianOptionsCache, r.physician_id, r.physician_name) || 'غير محدد';
      const d = fmtDate(r.admission_date) || 'غير محدد';
      const key = `${physician}|${d}`;
      if (!map[key]) map[key] = { physician, date: d, cases: 0, fees: 0, revenue: 0 };
      map[key].cases += 1;
      map[key].fees += Number(r.consultation_fee || 0);
      map[key].revenue += Number(r._revenue_collected || 0);
    });
    return Object.values(map).sort((a, b) => a.physician === b.physician ? (a.date < b.date ? -1 : 1) : (a.physician < b.physician ? -1 : 1));
  }

  function buildPhysicianBreakdownSheet(wb, rows, from, to) {
    const ws = wb.addWorksheet('تحليل حسب الطبيب', { views: [{ rtlView: true }] });
    const headers = ['الطبيب المعالج', 'التاريخ', 'عدد الحالات', 'إجمالي أتعاب الكشف المحصلة (ج.م)', 'إجمالي الإيراد المحصل من مرضاه هذا اليوم (ج.م)'];
    const headerRow = eaWriteBanner(ws, '👨‍⚕️ تحليل حسب الطبيب', `الفترة من ${from} إلى ${to}`, headers.length);
    ws.getRow(headerRow).values = headers;

    const grouped = groupByPhysicianAndDate(rows);
    grouped.forEach(g => ws.addRow([g.physician, g.date, g.cases, g.fees, g.revenue]));

    const byPhysician = {};
    grouped.forEach(g => {
      if (!byPhysician[g.physician]) byPhysician[g.physician] = { physician: g.physician, cases: 0, fees: 0, revenue: 0 };
      byPhysician[g.physician].cases += g.cases;
      byPhysician[g.physician].fees += g.fees;
      byPhysician[g.physician].revenue += g.revenue;
    });
    const separatorRow = grouped.length + 1;
    ws.addRow(['— إجمالي كل طبيب عبر كل الأيام —', '', '', '', '']);
    const totalsRowNumbers = [separatorRow];
    Object.values(byPhysician)
      .sort((a, b) => (b.fees + b.revenue) - (a.fees + a.revenue))
      .forEach(p => { ws.addRow([p.physician, 'كل الأيام', p.cases, p.fees, p.revenue]); totalsRowNumbers.push(ws.rowCount - headerRow); });

    eaSetColWidths(ws, [24, 14, 14, 30, 34]);
    const dataRowCount = ws.rowCount - headerRow;
    eaStyleTable(ws, headerRow, headers.length, dataRowCount, { totalsRows: totalsRowNumbers });
    for (let r = headerRow + 1; r <= ws.rowCount; r++) { eaMoneyFmt(ws.getCell(r, 4)); eaMoneyFmt(ws.getCell(r, 5)); }
    if (grouped.length) {
      eaAddColorScale(ws, 'D', headerRow + 1, headerRow + grouped.length);
      eaAddColorScale(ws, 'E', headerRow + 1, headerRow + grouped.length);
    }
    return ws;
  }

  function groupByFinancial(rows) {
    const map = {};
    rows.forEach(r => {
      const cat = labelFor(combos.financial ? combos.financial.getOptionsList() : [], r.financial_status, r.financial_status) || 'غير محدد';
      if (!map[cat]) map[cat] = { cat, patients: 0, fees: 0, revenue: 0 };
      map[cat].patients += 1;
      map[cat].fees += Number(r.consultation_fee || 0);
      map[cat].revenue += Number(r._revenue_collected || 0);
    });
    return Object.values(map).sort((a, b) => b.patients - a.patients);
  }

  function buildFinancialBreakdownSheet(wb, rows, from, to) {
    const ws = wb.addWorksheet('تحليل حسب الحالة المالية', { views: [{ rtlView: true }] });
    const headers = ['الحالة المالية', 'عدد المرضى', 'نسبة من إجمالي المرضى', 'إجمالي سعر الكشف (ج.م)', 'إجمالي الإيراد المحصل (ج.م)'];
    const headerRow = eaWriteBanner(ws, '💳 تحليل حسب الحالة المالية', `الفترة من ${from} إلى ${to}`, headers.length);
    ws.getRow(headerRow).values = headers;

    const grouped = groupByFinancial(rows);
    const total = rows.length || 1;
    grouped.forEach(g => ws.addRow([g.cat, g.patients, `${((g.patients / total) * 100).toFixed(1)}%`, g.fees, g.revenue]));

    eaSetColWidths(ws, [24, 14, 20, 24, 24]);
    eaStyleTable(ws, headerRow, headers.length, grouped.length);
    for (let r = headerRow + 1; r <= headerRow + grouped.length; r++) { eaMoneyFmt(ws.getCell(r, 4)); eaMoneyFmt(ws.getCell(r, 5)); }
    if (grouped.length) {
      eaAddColorScale(ws, 'B', headerRow + 1, headerRow + grouped.length);
      eaAddColorScale(ws, 'D', headerRow + 1, headerRow + grouped.length);
      eaAddColorScale(ws, 'E', headerRow + 1, headerRow + grouped.length);
    }
    return ws;
  }

  function groupByService(rows) {
    const map = {};
    rows.forEach(r => {
      const svc = r.procedure_name || 'غير محدد';
      const visit = r.visit_type || 'غير محدد';
      const key = `${svc}|${visit}`;
      if (!map[key]) map[key] = { svc, visit, patients: 0, fees: 0, revenue: 0 };
      map[key].patients += 1;
      map[key].fees += Number(r.consultation_fee || 0);
      map[key].revenue += Number(r._revenue_collected || 0);
    });
    return Object.values(map).sort((a, b) => b.patients - a.patients);
  }

  function buildServiceBreakdownSheet(wb, rows, from, to) {
    const ws = wb.addWorksheet('تحليل حسب نوع الخدمة', { views: [{ rtlView: true }] });
    const headers = ['الإجراء / العلاج', 'نوع الزيارة', 'عدد المرضى', 'إجمالي سعر الكشف (ج.م)', 'إجمالي الإيراد المحصل (ج.م)'];
    const headerRow = eaWriteBanner(ws, '🩺 تحليل حسب نوع الخدمة', `الفترة من ${from} إلى ${to}`, headers.length);
    ws.getRow(headerRow).values = headers;

    const grouped = groupByService(rows);
    grouped.forEach(g => ws.addRow([g.svc, g.visit, g.patients, g.fees, g.revenue]));

    eaSetColWidths(ws, [28, 20, 14, 24, 24]);
    eaStyleTable(ws, headerRow, headers.length, grouped.length);
    for (let r = headerRow + 1; r <= headerRow + grouped.length; r++) { eaMoneyFmt(ws.getCell(r, 4)); eaMoneyFmt(ws.getCell(r, 5)); }
    if (grouped.length) {
      eaAddColorScale(ws, 'D', headerRow + 1, headerRow + grouped.length);
      eaAddColorScale(ws, 'E', headerRow + 1, headerRow + grouped.length);
    }
    return ws;
  }

  // Triggers a browser download of an in-memory ExcelJS workbook without
  // any extra dependency (no file-saver needed) — build the buffer, wrap
  // it in a Blob, click a throwaway <a download> link.
  async function eaDownloadWorkbook(wb, filename) {
    const buffer = await wb.xlsx.writeBuffer();
    const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  // Exports exactly what's currently visible on screen (lastVisibleRows —
  // i.e. after date range, dropdown filters, quick text search, advanced
  // two-condition filter, and sort have all already been applied), per the
  // requirement that export respects whatever the user filtered the table to.
  async function exportAdmissionsToExcel() {
    if (typeof ExcelJS === 'undefined') {
      notify('مكتبة تصدير Excel (ExcelJS) غير محمّلة في هذه الصفحة. أضف مكتبة ExcelJS ثم أعد المحاولة.', 'error');
      return;
    }
    const rows = lastVisibleRows;
    if (!rows || !rows.length) { notify('لا توجد بيانات معروضة حاليًا للتصدير', 'error'); return; }

    const btn = document.getElementById('econExportBtn');
    if (btn) { btn.disabled = true; btn.textContent = 'جارٍ تجهيز ملف Excel...'; }
    try {
      const enriched = await buildCrossLinkedRows(rows);
      const from = currentFilters.from || today(), to = currentFilters.to || today();

      const wb = new ExcelJS.Workbook();
      wb.creator = 'Economy Admissions Module';
      wb.created = new Date();
      wb.views = [{ rtlWindows: true }];

      buildMainSheet(wb, enriched, from, to);
      buildDailyStatsSheet(wb, enriched, from, to);
      buildPhysicianBreakdownSheet(wb, enriched, from, to);
      buildFinancialBreakdownSheet(wb, enriched, from, to);
      buildServiceBreakdownSheet(wb, enriched, from, to);
      // Give each tab a distinct color so it's easy to jump between them.
      const tabColors = ['FF2563EB', 'FF16A34A', 'FFD97706', 'FF9333EA', 'FFDC2626'];
      wb.worksheets.forEach((ws, i) => { ws.properties.tabColor = { argb: tabColors[i % tabColors.length] }; });

      await eaDownloadWorkbook(wb, `تسجيلات_القسم_الاقتصادي_${from}_الى_${to}.xlsx`);
      notify('تم تصدير ملف Excel بنجاح ✓', 'success');
    } catch (e) {
      console.error('export failed', e);
      notify('حدث خطأ أثناء تجهيز ملف Excel', 'error');
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '⬇️ تصدير Excel (النتائج المعروضة حاليًا)'; }
    }
  }
  window.exportEconomyAdmissionsToExcel = exportAdmissionsToExcel;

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
    const [physicians, procedures, nationalities, financial, userProfiles] = await Promise.all([
      fetchPhysicians(),
      getOptions(T_PROCEDURES, 'name', fallbackProcedures),
      getOptions(T_NATIONALITIES, 'name', fallbackNationalities),
      fetchFinancialCategories(),
      fetchAllProfiles()
    ]);
    physicianOptionsCache = physicians;
    userOptionsCache = userProfiles;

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
      // v4: real multi-select (checkboxes + chips) instead of typed
      // comma-separated text — see README note #12. Choosing N procedures
      // here and saving produces N rows, one per procedure.
      procedure: createMultiCombobox({ key: 'econProcedure', label: 'الإجراء / العلاج (يمكن اختيار أكثر من إجراء)', options: procedures, placeholder: 'اضغط لاختيار إجراء أو أكثر...' }),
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
    document.getElementById('econFilterUserSlot').outerHTML = `<div id="econFilterUserSlot">${plainSelect('econFilterUser', 'أُدخلت بواسطة', userProfiles)}</div>`;

    // Wire static buttons.
    document.getElementById('econSearchBtn').onclick = () => lookupPatient();
    document.getElementById('econRefreshBtn').onclick = () => lookupPatient({ force: true });
    document.getElementById('econAdmissionForm').onsubmit = saveAdmission;
    document.getElementById('econResetBtn').onclick = () => { cancelEdit(); resetForm(); };
    document.getElementById('econCancelEditBtn').onclick = () => { cancelEdit(); resetForm(); };
    document.getElementById('econSearchValue').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); lookupPatient(); } });
    document.getElementById('econApplyFilters').onclick = () => {
      currentFilters = {
        from: document.getElementById('econFilterFrom').value || today(),
        to: document.getElementById('econFilterTo').value || today(),
        physician: document.getElementById('econFilterPhysician').value || null,
        referral: document.getElementById('econFilterReferral').value || null,
        financial: document.getElementById('econFilterFinancial').value || null,
        procedure: document.getElementById('econFilterProcedure').value || null,
        user: document.getElementById('econFilterUser').value || null
      };
      updateActiveFilterPill();
      loadAdmissions(currentFilters);
    };
    document.getElementById('econResetFilters').onclick = () => {
      document.getElementById('econFilterFrom').value = today();
      document.getElementById('econFilterTo').value = today();
      document.getElementById('econFilterPhysician').value = '';
      document.getElementById('econFilterReferral').value = '';
      document.getElementById('econFilterFinancial').value = '';
      document.getElementById('econFilterProcedure').value = '';
      document.getElementById('econFilterUser').value = '';
      document.getElementById('econFilterText').value = '';
      currentFilters = { from: today(), to: today() };
      updateActiveFilterPill();
      loadAdmissions(currentFilters);
    };
    document.getElementById('econFilterText').addEventListener('input', applyTextSearchAndRender);

    // v4: collapsible filter panel — collapsed by default on every load,
    // per requirement, so the results card starts clean and only expands
    // when the user actually wants to filter/export.
    document.getElementById('econFiltersToggle').addEventListener('click', () => {
      document.getElementById('econFiltersCollapsible').classList.toggle('open');
    });

    // v3: advanced two-condition filter bar.
    wireConditionRow(1);
    wireConditionRow(2);
    document.getElementById('econAdvSearchBtn').onclick = applyTextSearchAndRender;
    document.getElementById('econAdvResetBtn').onclick = () => {
      [1, 2].forEach(n => {
        const f = document.getElementById(`econAdvField${n}`), v = document.getElementById(`econAdvValue${n}`);
        if (f) f.value = ''; if (v) v.value = '';
      });
      const combinator = document.getElementById('econAdvCombinator'); if (combinator) combinator.value = 'and';
      applyTextSearchAndRender();
    };
    document.getElementById('econExportBtn').onclick = exportAdmissionsToExcel;

    if (isOwner()) await refreshPendingPanel();
    await loadAdmissions(currentFilters);
  }

  window.economyAdmissionsReady = true;
  window.loadEconomyAdmissions = render;
  window.refreshEconomyAdmissions = () => loadAdmissions(currentFilters);
})();

if (window.economyAdmissionsReady) console.log('✅ Economy admissions module (v2) loaded');