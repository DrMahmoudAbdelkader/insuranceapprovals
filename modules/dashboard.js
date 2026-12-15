/**
 * Revenue Dashboard Module — v2
 *
 * Fixes in this version:
 *   1. PAGINATION — entries now fetched with fetchAllPages (1 000-row pages + retry)
 *      so 7-day / month views load all data, not just the first 1 000 rows.
 *   2. UNIQUE PATIENTS — totalPatients Set now covers all pages; orange KPI tile
 *      shows the correct count for every time frame.
 *   3. ENGLISH UI — all section headers, labels, KPI tiles, tooltips, and buttons
 *      translated to English.  Department names stay in Arabic (from DB).
 *   4. ENGLISH NUMBERS — toLocaleString('en-US') everywhere, comma-separated.
 *   5. DEEP DIVE EXPANDED — clicking a department card shows a full per-day
 *      breakdown table + dual-axis chart + best/worst day differential analysis
 *      + revenue-per-patient stat, all inside a collapsible panel.
 *   6. SECTION ORGANISATION — clear gradient headers on every section so users
 *      know where to look.
 *   7. MEDICATION BY DEPARTMENT — new section breaking out medication revenue
 *      per department: the 4 ordinary pharmacy departments (outpatient,
 *      inpatient, daycare, Satellite Daycare) at full revenue, plus each of
 *      the 8 mixed-service departments' entries explicitly tagged
 *      service_type = 'دواء'.
 */
(function () {
    'use strict';

    const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
    const MED_KEYWORDS = ['داي كير', 'صيدلية الخارجي', 'صيدلية الداخلي', 'Satellite Daycare'];
    // Any entry tagged with this service_type (from the 8 mixed-service depts —
    // ICU, BMT, ER, Economic, Surgery, Pediatrics, Inpatient Oncology, Outpatient
    // Clinics — see revenue.js) is ALSO medication spend, on top of the pharmacy
    // departments above. Both are summed into medRevenue so "total medication
    // dispensed" reflects reality, not just what pharmacy departments recorded.
    const MED_SERVICE_TYPE = 'دواء';

    // The 8 departments where a single bill can carry different service types
    // (ICU, BMT, ER, Economic, Surgery, Pediatrics, Inpatient Oncology,
    // Outpatient Clinics — see revenue.js "نوع الخدمة" field).
    // ── Departments table (verified against actual export, all 18 rows) ────
    // id 4 = العناية المركزة (I.C.U — this is the exact name_ar; "الرعايه" is
    // only how staff refer to it in speech, never how it's stored).
    // id 6 = الجراحات (Surgeries) — note the plural ت: earlier code below had
    // the singular 'الجراحة', which is NOT a substring/exact match of
    // 'الجراحات' and would have silently reported 0, same bug class as the
    // 'الأطفال' fix noted above. Fixed here + covered by resolveDept's alias
    // fallback either way.
    const ICU_DEPT_ID = 4;

    const SERVICE_TYPE_DEPTS = [
        'العناية المركزة', 'زرع النخاع', 'العمليات',
        'الطوارئ', 'الاقتصادي',   // = Élite Care (resolved through DEPT_NAME_ALIASES)
        // ⚠ 2026-08-29 FIX: 'الأطفال' was silently matching nothing — the
        // real departments.name_ar value is 'طب الأطفال' (confirmed against
        // exported entries). Any name in this array that doesn't exactly
        // match departments.name_ar resolves to id=null and its whole row
        // reports 0 revenue with NO error — see the console.warn added
        // below, which now catches this class of bug automatically.
        'الجراحات', 'طب الأطفال', 'قسم الداخلي أورام',
    ];
    // Ordinary pharmacy departments, labeled individually (not lumped together)
    // so the new breakdown table can show each one on its own row.
    const PHARMACY_DEPTS = [
        { key: 'صيدلية الخارجي', label: 'Outpatient Pharmacy' },
        { key: 'صيدلية الداخلي', label: 'Inpatient Pharmacy'  },
        { key: 'داي كير',        label: 'Daycare Pharmacy'    },
        { key: 'Satellite Daycare', label: 'Satellite Daycare Pharmacy' },
    ];

    // ── Economy department: pre-migration fallback ─────────────────────────
    // Before the "economy_actual_department_id" tagging feature existed,
    // economy entries were saved with no record of which department actually
    // delivered the service. Per instruction, ALL such untagged historical
    // economy entries are treated as belonging to "قسم الداخلي اورام"
    // (Inpatient Oncology), department id 14. This is applied at read-time
    // here (does not require/assume a DB migration has been run — if you DO
    // run the one-time SQL backfill, this fallback simply becomes a no-op for
    // those rows, so it's always safe to leave in place).
    const PRE_MIGRATION_ECONOMY_DEPT_ID = 14;

    // Arabic dept name -> admissions.js SUPPORTED_DEPTS key. Only ICU and
    // BMT have check-in/check-out tracking today (see admissions.js) — this
    // is what puts the small "Check in / out" button on their dashboard
    // cards. Add an entry here (matching a new key in admissions.js'
    // SUPPORTED_DEPTS) when economy-class inpatient tracking is built.
    const ADMISSIONS_DEPT_KEYS = {
        'العناية المركزة': 'ICU',
        'العنايه المركزه': 'ICU',
        'الرعاية المركزة': 'ICU',
        'الرعايه المركزه': 'ICU',
        'الرعاية':         'ICU',
        'الرعايه':         'ICU',
        'زرع النخاع':      'BMT',
    };

    // ── Working-day calendar: Fridays + hardcoded national holidays ────────
    // Used ONLY as the divisor when normalizing metrics for the period
    // comparison tool ("X per working day") — it never removes revenue,
    // visits, or patients from the totals themselves, even if that money/
    // activity happened on a Friday or holiday. Only days OUTSIDE this list
    // (and not Fridays) count toward the working-day divisor.
    //
    // ⚠ PLACEHOLDER — fill in with the real 2026/2027 Egyptian national
    // holiday dates. Fixed-date holidays are pre-filled below; movable ones
    // (Eid al-Fitr, Eid al-Adha, Islamic New Year, Prophet's Birthday, Sham
    // El Nessim, Coptic Christmas per official govt. announcement) are left
    // out because guessing their dates would silently produce wrong working-
    // day counts — send the exact dates and they'll be added here.
    const NATIONAL_HOLIDAYS = new Set([
        // 2026
        '2026-01-07',
        '2026-01-29',
		'2026-03-19',
		'2026-03-20',
		'2026-03-21',
		'2026-03-22',
		'2026-03-23',
		'2026-04-13',
        '2026-04-25',
        '2026-05-07',
		'2026-05-26',
		'2026-05-27',
		'2026-05-28',
		'2026-05-29',
		'2026-05-30',
		'2026-05-31',
		'2026-06-18',
        '2026-07-02',
        '2026-07-23',
		'2026-08-26',
        '2026-10-06',
		
        // 2027
        '2027-01-07',
        '2027-01-25',
		'2027-03-20',
		'2027-03-21',
		'2027-03-22',
        '2027-04-25',
		'2027-05-03',
        '2027-05-06',
		'2027-05-15',
		'2027-05-16',
		'2027-05-17',
		'2027-05-18',
		'2027-05-19',
		'2027-06-10',
        '2027-07-01',
        '2027-07-23',
		'2027-08-19',
        '2027-10-06',
        
    ]);
    // Exposed globally so dept-normalization.js (loaded before this file —
    // see that module's header comment) can read the same holiday list
    // instead of keeping its own copy that could drift out of sync.
    window.NATIONAL_HOLIDAYS = NATIONAL_HOLIDAYS;

    // ── Local-date helper ────────────────────────────────────────────
    // IMPORTANT: never format a Date built from local (y, m, d) components
    // with `.toISOString().slice(0,10)` — toISOString() converts to UTC
    // first, which silently rolls the date back by one day in any timezone
    // ahead of UTC (Cairo included). That was the root cause of "current
    // month" starting on the 31st/30th instead of the 1st. Use this helper
    // (or window.DeptNormalization.localISODate) everywhere a Date needs
    // to become a YYYY-MM-DD string.
    function localISODate(d) {
        if (window.DeptNormalization) return window.DeptNormalization.localISODate(d);
        d = d || new Date();
        const y = d.getFullYear(), m = String(d.getMonth() + 1).padStart(2, '0'), day = String(d.getDate()).padStart(2, '0');
        return `${y}-${m}-${day}`;
    }

    function isFriday(dateStr) {
        // getDay(): Sunday=0 ... Friday=5 ... Saturday=6
        return new Date(dateStr + 'T00:00:00').getDay() === 5;
    }

    function isWorkingDay(dateStr) {
        return !isFriday(dateStr) && !NATIONAL_HOLIDAYS.has(dateStr);
    }

    // ── Whole-period (page-wide) working-day override ──────────────────
    // Lets you pin the OVERALL working-day divisor for one exact [from,to]
    // range — the one used by the blended, all-departments overview KPIs
    // (Revenue/Working Day, Visits/Working Day, etc.) — independently of
    // any per-department override in dept-normalization.js. This does NOT
    // touch per-department normalization at all; it only overrides the
    // page-wide computeWorkingDays() fallback used when no per-department
    // rule applies (the blended totals). Stored in localStorage, keyed by
    // the exact date range, same pattern as DeptNormalization's range
    // settings, so it survives reloads and is scoped per browser/device.
    const PAGE_NORM_KEY = 'pageNormRangeSettings_v1';
    function pageNormOverrideKey(from, to) { return `${from}::${to}`; }
    function loadPageNormSettings() {
        try {
            const v = JSON.parse(localStorage.getItem(PAGE_NORM_KEY) || '{}');
            return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
        } catch (e) { return {}; }
    }
    function savePageNormSettings(obj) {
        try { localStorage.setItem(PAGE_NORM_KEY, JSON.stringify(obj)); } catch (e) { /* storage unavailable — ignore */ }
    }
    function setPageWorkingDays(from, to, workingDays) {
        const n = Number(workingDays);
        if (!from || !to || !Number.isFinite(n) || n <= 0) throw new Error('A date range and a positive working-day value are required.');
        const all = loadPageNormSettings();
        all[pageNormOverrideKey(from, to)] = Math.round(n * 10) / 10;
        savePageNormSettings(all);
    }
    function clearPageWorkingDays(from, to) {
        const all = loadPageNormSettings();
        delete all[pageNormOverrideKey(from, to)];
        savePageNormSettings(all);
    }
    function getPageWorkingDays(from, to) {
        const v = loadPageNormSettings()[pageNormOverrideKey(from, to)];
        return Number.isFinite(v) && v > 0 ? v : null;
    }

    // Counts working days (excludes Fridays + NATIONAL_HOLIDAYS) in [from, to]
    // inclusive. Falls back to at least 1 to avoid divide-by-zero if a period
    // happens to consist entirely of Fridays/holidays.
    //
    // NOTE: this is the DEPARTMENT-AGNOSTIC / legacy rule, still used only
    // for the page-wide overview KPIs (which blend every department
    // together, so no single per-department rule applies there). For any
    // PER-DEPARTMENT normalization use
    // window.DeptNormalization.computeWorkingDays(deptName, from, to)
    // instead — see dept-normalization.js — since departments like ICU,
    // Interventional Radiology, Operations, etc. each have their own rule.
    //
    // A manual whole-period override (see setPageWorkingDays above) takes
    // priority over the Friday/holiday calculation when one has been set
    // for this exact [from,to] range.
    function computeWorkingDays(from, to) {
        const override = getPageWorkingDays(from, to);
        if (override != null) return Math.max(1, override);

        let count = 0;
        const cur = new Date(from + 'T00:00:00');
        const end = new Date(to   + 'T00:00:00');
        while (cur <= end) {
            const iso = localISODate(cur);
            if (isWorkingDay(iso)) count++;
            cur.setDate(cur.getDate() + 1);
        }
        return Math.max(1, count);
    }

    // Counts working days in the WHOLE calendar month that `dateStr` falls
    // in (used to project a partial period's per-working-day average out to
    // a full-month expected total). Anchored on the period's START date —
    // if a compared period happens to straddle two calendar months, the
    // projection is for the month the period starts in.
    function monthWorkingDays(dateStr) {
        const d     = new Date(dateStr + 'T00:00:00');
        const y     = d.getFullYear(), m = d.getMonth();
        const first = localISODate(new Date(y, m, 1));
        const last  = localISODate(new Date(y, m + 1, 0));
        return computeWorkingDays(first, last);
    }

    // year/month (1-12) of the calendar month a date string falls in — used
    // to anchor ICU occupancy / BMT avg-stay lookups (admissions.js works in
    // whole calendar months, same convention already used by monthWorkingDays
    // above for the month-projection tooltips: anchored on the period's
    // START date).
    function monthOf(dateStr) {
        const d = new Date(dateStr + 'T00:00:00');
        return { year: d.getFullYear(), month: d.getMonth() + 1 };
    }

    const PALETTE = [
        '#6366f1','#10b981','#f59e0b','#ef4444','#8b5cf6',
        '#06b6d4','#ec4899','#f97316','#14b8a6','#84cc16',
        '#a855f7','#0ea5e9','#d946ef','#64748b','#f43f5e'
    ];

    /* ── Category name aliases: merge duplicate financial categories ──────────
     *
     *  Two consolidations (matching the DB migration):
     *
     *  MERGE 1 — ID 26 (علاج على نفقة الدولة) → ID 4 (نفقة الدوله)
     *    Any display-time reference to the old category-26 name collapses to
     *    the category-4 canonical label.  The quote-strip regex below handles
     *    the DB quirk where category 4 was stored as "نفقة الدوله".
     *
     *  MERGE 2 — ID 24 (التأمين الصحي) → ID 1 (التأمين الصحي الحكومي)
     *    Any display-time reference to the old category-24 name collapses to
     *    the category-1 canonical label.
     * ─────────────────────────────────────────────────────────────────────── */
    const CAT_ALIASES = {
        /* Merge 1: former category 26 variants → نفقة الدوله */
        'علاج على نفقة الدولة':   'نفقة الدوله',
        'علاج علي نفقة الدولة':   'نفقة الدوله',
        'علاج على نفقة الدوله':   'نفقة الدوله',
        'علاج علي نفقة الدوله':   'نفقة الدوله',
        /* Merge 2: former category 24 → التأمين الصحي الحكومي */
        'التأمين الصحي':           'التأمين الصحي الحكومي',
    };

    /* ── State-funded financial categories ────────────────────────────────
     * Per instruction: financial_category_id 1, 4, and 6 are the three
     * categories to be grouped together as "state-funded" for the new
     * per-department, per-working-day comparison tables in the Period
     * Comparison panel — every other financial_category_id (or none set)
     * falls into the "other" bucket. Additive only: never changes
     * totalRevenue, deptList, or any existing metric — built alongside
     * them (see deptCatSplit / deptCatSplitList in computeMetrics). ───── */
    const STATE_FUNDED_CAT_IDS = new Set([1, 4, 6]);
    const STATE_FUNDED_LABEL   = 'نفقة الدوله، التأمين الصحي الحكومي، التأمين الصحي الشامل';

    /* ══ 2026-12 UPDATE: "الاقتصادي" category vs. department disambiguation ══════════
     * "الاقتصادي" used to be BOTH a financial category (id 2) AND a department, which
     * made the dashboard ambiguous. Now:
     *   · the FINANCIAL CATEGORY id 2 is shown as  "Cash - Private"
     *   · the DEPARTMENT is being renamed in the DB to "Private Patients Department"
     *     (department detection below accepts BOTH the old and the new spelling, so the
     *     dashboard keeps working before, during and after the rename)
     *
     * "Cash - Private" is then broken down into three parts (see classifyCashEntry):
     *   1. private — recorded under the Private Patients Department (the real
     *                private/cash patients);
     *   2. govt    — category 2 recorded under ANY OTHER department: government-covered
     *                patients (financial categories 1 / 4 / 6 = HIO, state-funded, UHIA)
     *                who paid a service in cash → "Governmental patients co-payment";
     *   3. other   — category 2 recorded under another department, for a patient who
     *                belongs to some OTHER financial category (insurance company,
     *                contract …) → "Other financial categories (cash)".
     * Parts 2 and 3 can only be told apart through the patient's real category, which a
     * cash entry does not carry (it is stored as category 2). It is therefore inferred from
     * the patient's most recent NON-cash revenue entry or treasury pay-in slip (see
     * loadCashEvidence). A cash entry with no evidence at all falls into part 2 (the rule
     * as specified: "any other department → governmental co-payment") and is counted in
     * `defaultCount` so the dashboard can say how many were assumed rather than proven.
     * ───────────────────────────────────────────────────────────────────────────── */
    const CASH_CAT_ID        = 2;
    const CASH_PARENT_LABEL  = 'Private - Cash';
    /* ══ 2026-12 (rev 2) — "Private - Cash" now has FOUR sub-categories ═══════════════
     *   private   → "Private"                       category 2 saved under the Élite Care department
     *                                               (shares are shown by the department that actually
     *                                               delivered the service — economy_actual_department_id)
     *   economy   → "Economy"                       category 2 saved under any OTHER department for a
     *                                               patient whose real category is 4 / 1 / 6
     *                                               (State Fund / HIO / UHIA)
     *   satellite → "Private - Satellite Daycare"   category 2 saved under Satellite Daycare
     *   pmi       → "Private Medical Insurance (PMI)" every entry whose financial category is NOT
     *                                               1 / 2 / 4 / 6 (all corporate dispensings), plus
     *                                               cash entries of patients proven to belong to such
     *                                               a corporate category.
     * Each sub-category carries `depts` (share per department) so the UI can expand it. ═══ */
    const CASH_KINDS = ['private', 'economy', 'satellite', 'pmi'];
    const CASH_KIND_LABEL = {
        private:   'Private',
        economy:   'Economy',
        satellite: 'Private - Satellite Daycare',
        pmi:       'Private Medical Insurance (PMI)',
    };
    const CASH_KIND_HINT = {
        private:   'Cash (category الاقتصادي) saved under the Élite Care department. Click to see which department delivered the service.',
        economy:   'Cash-paid services (category الاقتصادي) saved under other departments for patients of State Fund / Health Insurance / Universal Health Insurance (categories 4 / 1 / 6).',
        satellite: 'All values collected in the Satellite Daycare department under category الاقتصادي.',
        pmi:       'Every service saved under a financial category other than 1 / 2 / 4 / 6 (all corporate / private-insurance dispensings).',
    };
    const ELITE_CARE_NAME = 'Élite Care';
    const PRIVATE_DEPT_NAME_RE = /private\s*patient|[eé]lite\s*care/i;   // old "Private Patients Department" spellings + new "Élite Care"
    // Latest non-cash category seen per patient: patientId(string) -> { catId, date, src }
    const patientCatEvidence = new Map();
    const patientCatChecked  = new Set();   // patient ids whose history has already been queried
    function normalizedCatName(catId) {
        /* Financial category 2 ("اقتصادي" in the DB) is displayed everywhere in the
           dashboard as "Cash - Private" — see CASH_CAT_ID below. */
        if (Number(catId) === CASH_CAT_ID) return CASH_PARENT_LABEL;
        /* Strip any leading/trailing straight or curly quote chars the DB may include */
        const raw = catName(catId)
            .replace(/^[\u0022\u0027\u201C\u201D\s]+|[\u0022\u0027\u201C\u201D\s]+$/g, '')
            .trim();
        return CAT_ALIASES[raw] || raw;
    }

    /* ── Closure state ── */
    let depts   = [];
    let cats    = [];   // financial_categories
    let entries = [];
    let charts  = {};
    let state   = {
        period: 'month', customFrom: null, customTo: null,
        deepDeptId: null, trendMetric: 'revenue',
        compareMode: false,
        cmpA: { from: null, to: null },
        cmpB: { from: null, to: null },
        // Top-of-compare-panel "adjust working-day divisor" control (see
        // renderComparePanel / _db.applyDeptNorm). Persists the selected
        // department + draft input values across re-renders so the picker
        // doesn't reset itself every time you hit Apply.
        deptNormUI: { dept: null },
        juneFix: {
            open: false,
            from: '2026-06-01', to: '2026-06-30',
            loading: false, saving: false, error: null,
            rows: [],           // untagged economy entries in range: { id, revenue_date, total_value, patient_id }
            assignments: {},    // entry id -> chosen real department id (only rows the user has touched)
            checked: {},        // entry id -> true, for bulk-assign selection
            bulkDeptId: '',
        },
    };
    let shellReady = false;

    /* ── Kept for full-data Excel export (window._db.exportExcel / exportCompareExcel) ── */
    let lastMetrics     = null;
    let lastPeriodLabel = '';
    let lastWorkingDays = 0;
    let lastCompare     = null;   // { mA, mB, daysA, daysB, labelA, labelB }

    /* ══ 2026-10 UPDATE: Satellite Daycare / Surgery-vs-Endoscopy / Outliers ═════════
     * (kept identical to revenue-stats.js so both modules always show the same numbers)
     *
     *  1) SATELLITE DAYCARE — every entry is saved against ONE placeholder patient, so
     *     counting unique patient ids would always give 1. computeMetrics() swaps that
     *     patient id for a synthetic per-ENTRY id ('SAT-<entry id>'), so every Set-based
     *     patient / visit count downstream (cards, categories, compare, PPTX) treats each
     *     Satellite Daycare entry as one patient — with no other code having to know.
     *  2) SURGERY / ENDOSCOPY — revenue_entries.surgery_service_kind ('surgery' |
     *     'endoscopy') on الجراحات entries; deptList[x].endo = {value, patients}.
     *  3) OUTLIERS — a single DIRECT, non-refunded entry above OUTLIER_THRESHOLD in any
     *     department EXCEPT bone-marrow transplant. computeMetricsFull() returns the normal
     *     metrics (m) plus m.outliers (what they are) and m.ex (the SAME computeMetrics run
     *     on the data with those entries — and their linked cross-tracking rows — removed),
     *     so every dependent number (Economy attribution, categories, medication, patients,
     *     visits, normalization) is recomputed by the one real code path, never patched.
     * ═══════════════════════════════════════════════════════════════════════════════ */
    const SATELLITE_DEPT_NAME = 'Satellite Daycare';
    // Surgery / endoscopy are recorded under department 9 (العمليات) ONLY. الجراحات (id 6) is a regular department:
    // leftover 'surgery' tags on its old rows are ignored here, never shown as a split.
    const SURGERY_DEPT_KEYS   = ['العمليات'];
    const BMT_DEPT_KEYS       = ['زرع النخاع', 'زراعة النخاع', 'زراعة نخاع'];
    const OUTLIER_THRESHOLD   = 500000;
    let hasSurgeryKind        = true;     // false once the SQL migration is found missing (400)
    let cmpExcludeOutliers    = false;    // compare panel: show stats excluding outliers
    function isSatelliteDeptName(n) { return (n || '').includes(SATELLITE_DEPT_NAME); }
    function isSurgeryDeptName(n)   { return SURGERY_DEPT_KEYS.some(k => (n || '').includes(k)); }
    function isBmtDeptName(n)       { return BMT_DEPT_KEYS.some(k => (n || '').includes(k)); }
    function entryCols() {
        return 'id,department_id,sub_department_id,total_value,patient_id,revenue_date,is_refunded,financial_category_id,service_type,economy_actual_department_id,linked_entry_id'
            + (hasSurgeryKind ? ',surgery_service_kind' : '');
    }
    function isOutlierEntry(e) {
        if (e.is_refunded === true) return false;
        const deptId = e.sub_department_id || e.department_id;
        const direct = !e.sub_department_id || (e.department_id === e.sub_department_id);
        if (!direct) return false;
        if (isBmtDeptName(deptName(deptId))) return false;
        return (e.total_value || 0) > OUTLIER_THRESHOLD;
    }
    function splitOutliers(entries) {
        const outliers = entries.filter(isOutlierEntry);
        if (!outliers.length) return { kept: entries, outliers };
        const drop = new Set();
        outliers.forEach(o => { drop.add(o.id); if (o.linked_entry_id) drop.add(o.linked_entry_id); });
        return { kept: entries.filter(e => !drop.has(e.id)), outliers };
    }
    function computeMetricsFull(entries) {
        const { kept, outliers } = splitOutliers(entries);
        const m = computeMetrics(entries);
        const byDept = {};
        outliers.forEach(e => {
            const id = e.sub_department_id || e.department_id;
            if (!byDept[id]) byDept[id] = { id, name: deptName(id), count: 0, value: 0, months: {}, entries: [] };
            const b = byDept[id], mo = String(e.revenue_date || '').slice(0, 7), v = e.total_value || 0;   // 'YYYY-MM' (monthOf() returns an object, not a key)
            b.count++; b.value += v;
            if (!b.months[mo]) b.months[mo] = { count: 0, value: 0 };
            b.months[mo].count++; b.months[mo].value += v;
            b.entries.push({ id: e.id, date: e.revenue_date, value: v });
        });
        const list = Object.values(byDept).sort((a, b) => b.value - a.value);
        m.outliers = {
            count: outliers.length,
            value: outliers.reduce((s, e) => s + (e.total_value || 0), 0),
            byDept: list,
            byDeptId: byDept,
        };
        m.ex = outliers.length ? computeMetrics(kept) : null;
        return m;
    }
    /* Fetch with a one-time fallback when the surgery_service_kind column isn't migrated yet. */
    async function fetchEntriesRetry(buildUrl, headers) {
        try { return await fetchAllPages(buildUrl(entryCols()), headers); }
        catch (e) {
            if (!hasSurgeryKind) throw e;
            console.warn('surgery_service_kind column missing — run migration_revenue_updates.sql. Retrying without it.', e);
            hasSurgeryKind = false;
            return await fetchAllPages(buildUrl(entryCols()), headers);
        }
    }

    /* ── Utilities ── */
    function isMedDept(name) { return MED_KEYWORDS.some(k => (name || '').includes(k)); }
    function isEconomyDept(name) {
        const n = (name || '');
        return n.includes('الاقتصادي') || PRIVATE_DEPT_NAME_RE.test(n);
    }
    function deptColor(idx)  { return PALETTE[idx % PALETTE.length]; }
    function deptName(id)    { const d = depts.find(d => d.id === id); return d ? d.name_ar : 'Unknown'; }

    /* ── Department lookup by name, spelling-tolerant ──────────────────────
     * The departments table writes ة/ه, أ/إ/آ/ا and ى/ي inconsistently, and a
     * department can be renamed (I.C.U is written both 'العناية المركزة' and
     * 'الرعايه'). Exact string matching is what made 'الأطفال' silently report
     * 0 revenue for months. resolveDept() tries, in order:
     *   1. an explicit id override  — authoritative, immune to any rename
     *   2. an exact name match
     *   3. a normalized name match  (ة→ه, أإآ→ا, ى→ي, collapsed spaces)
     *   4. a normalized match against known alias spellings
     * Returns the department object, or null (callers already console.warn).
     * ──────────────────────────────────────────────────────────────────── */
    function normAr(s) {
        return (s || '').toString().trim()
            .replace(/[أإآ]/g, 'ا')
            .replace(/ة/g, 'ه')
            .replace(/ى/g, 'ي')
            .replace(/\s+/g, ' ');
    }
    // Configured name -> known department id. Takes priority over any name
    // matching, so a rename in the DB can never silently zero a row.
    const DEPT_ID_OVERRIDES = {
        'العناية المركزة': ICU_DEPT_ID,   // I.C.U / الرعايه — id 4
    };
    // Configured name -> other spellings the same department may be stored as.
    const DEPT_NAME_ALIASES = {
        'العناية المركزة': ['الرعاية المركزة', 'الرعاية', 'العناية', 'I.C.U', 'ICU'],
        'الجراحة':         ['الجراحات'],
        'قسم الداخلي أورام': ['الداخلي أورام', 'داخلي اورام', 'قسم الداخلي اورام'],
        'الاقتصادي':       ['Élite Care', 'Elite Care', 'Private Patients Department', 'Private Patients Departement'],
    };
    function resolveDept(nameAr) {
        const overrideId = DEPT_ID_OVERRIDES[nameAr];
        if (overrideId != null) {
            const byId = depts.find(d => d.id === overrideId);
            if (byId) return byId;
        }
        let d = depts.find(x => x.name_ar === nameAr);
        if (d) return d;
        const target = normAr(nameAr);
        d = depts.find(x => normAr(x.name_ar) === target);
        if (d) return d;
        for (const alias of (DEPT_NAME_ALIASES[nameAr] || [])) {
            const a = normAr(alias);
            d = depts.find(x => normAr(x.name_ar) === a);
            if (d) return d;
        }
        return null;
    }
    function catName(id)     { const c = cats.find(c => c.id === id); return c ? c.category_name : 'Uncategorized'; }
    function fmt(n)          { return Math.round(n || 0).toLocaleString('en-US'); }
    function fmtF(n)         { return (n || 0).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 }); }
    // Small inline "(X.X/wd)" tag shown right after a summed value, everywhere
    // a summed value is displayed — per your instruction that every total in
    // the dashboard should show its working-day-normalized figure alongside it.
    function wdTag(value, wd) {
        if (!wd) return '';
        return `<span class="text-[10px] text-gray-400 font-normal align-middle">(${fmtF((value || 0) / wd)}/wd)</span>`;
    }
    // Weekday abbreviation, appended AFTER the date (not the locale-default
    // "Wed, 12 Aug" ordering) so every date in the dashboard reads
    // "12 Aug (Wed)" consistently — chart labels, spark rows, best/worst
    // day callouts, admissions breakdown, everywhere fmtDate/fmtDateFull
    // is used.
    const WEEKDAY_ABBR = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    function dow(s) { return WEEKDAY_ABBR[new Date(s + 'T00:00:00').getDay()]; }
    function fmtDate(s)      { return new Date(s + 'T00:00:00').toLocaleDateString('en-GB', { month: 'short', day: 'numeric' }) + ' (' + dow(s) + ')'; }
    function fmtDateFull(s)  { return new Date(s + 'T00:00:00').toLocaleDateString('en-GB', { year: 'numeric', month: 'short', day: 'numeric' }) + ' (' + dow(s) + ')'; }
    function today()         { return localISODate(new Date()); }

    /* window.currentUserRole is set by loader.js after sidebar renders, but
       code here can run before that, so fall back the same way everywhere
       role is needed (loadDashboard's guard, the June-fix admin gate). */
    function getUserRole() {
        return window.currentUserRole
            || window.currentUserProfile?.role
            || localStorage.getItem('_cachedUserRole')
            || '';
    }

    /* ── "Period comparison" privilege ─────────────────────────────────────
     * Separate from access to the dashboard itself. Covers everything under
     * Compare Periods: the toggle + date inputs, the comparison panel (all its
     * tables/charts/outlier toggle/normalisation), Export Excel (comparison)
     * and Export PowerPoint. Granted per user in User Management →
     * Dashboard → "مقارنة الفترات + PowerPoint" (module_permissions[dashboard].features.compare).
     * Decided by AccessControl.canUse('dashboard','compare'): owner always; un-migrated users
     * keep it (legacy); migrated users per their grant (missing key = grandfathered ON).
     * NOTE: this hides/blocks the feature in the UI. The data itself is still
     * governed by your Supabase RLS, as before. */
    const DASHBOARD_MODULE_ID = 'dashboard';   // must equal the dashboard's id in loader.js registerModules() / MODULE_META
    const COMPARE_FEATURE_KEY = 'compare';
    let compareAllowed = false;
    let treasuryAllowed = false;

    function canCompare() { return compareAllowed; }

    async function resolveCompareAccess() {
        const AC = window.AccessControl;
        if (!AC) { console.warn('AccessControl not loaded — compare hidden'); compareAllowed = false; return; }
        try {
            await AC.ready();
            if (!AC.isOwner() && !AC.getModule(DASHBOARD_MODULE_ID)) {
                console.warn(`[dashboard] module id "${DASHBOARD_MODULE_ID}" is not registered in AccessControl — compare hidden. Fix DASHBOARD_MODULE_ID.`);
            }
            compareAllowed = !!AC.canUse(DASHBOARD_MODULE_ID, COMPARE_FEATURE_KEY);
        } catch (err) {
            console.warn('Compare access check failed — compare hidden', err);
            compareAllowed = false;   // fail closed
        }
    }
    function denyCompare() {
        window.showToast ? window.showToast('ليس لديك صلاحية مقارنة الفترات', 'error') : alert('You do not have permission to use Period Comparison.');
    }

    function stdDev(arr) {
        if (!arr.length) return 0;
        const mean = arr.reduce((a, b) => a + b, 0) / arr.length;
        return Math.sqrt(arr.reduce((s, v) => s + (v - mean) ** 2, 0) / arr.length);
    }

    function getDateRange() {
        const now = new Date(), t = today();
        switch (state.period) {
            case 'today':  return { from: t, to: t };
            case 'week': {
                const f = new Date(now); f.setDate(now.getDate() - 6);
                return { from: localISODate(f), to: t };
            }
            case 'month': {
                // Bug fix: was `.toISOString().slice(0,10)`, which converts
                // to UTC and rolled the 1st of the month back to the last
                // day of the PREVIOUS month in any timezone ahead of UTC
                // (Cairo included) — e.g. Aug 1 local midnight became
                // "2026-07-31" once converted to UTC. localISODate() reads
                // the local date fields directly instead, so "this month"
                // now correctly starts on the 1st.
                const f = new Date(now.getFullYear(), now.getMonth(), 1);
                return { from: localISODate(f), to: t };
            }
            case 'custom': return { from: state.customFrom || t, to: state.customTo || t };
        }
    }

    /* ── PATCH C: Paginated fetcher — delegate to shared-utils.js (same retry logic, no duplication) ── */
    async function fetchAllPages(baseQuery, headers, pageSize = 1000) {
        if (typeof window.fetchAllPages === 'function') {
            return window.fetchAllPages(baseQuery, headers, pageSize);
        }
        // Fallback with retry if shared-utils.js isn't loaded
        const MAX_RETRY = 3;
        let offset = 0, all = [];
        while (true) {
            const url = `${baseQuery}&limit=${pageSize}&offset=${offset}`;
            let rows = null;
            for (let attempt = 0; attempt < MAX_RETRY; attempt++) {
                try {
                    const r = await axios.get(url, { headers });
                    rows = r.data || [];
                    break;
                } catch(e) {
                    if (attempt === MAX_RETRY - 1) throw e;
                    await new Promise(r => setTimeout(r, 800 * Math.pow(2, attempt)));
                }
            }
            all = all.concat(rows);
            if (rows.length < pageSize) break;
            offset += pageSize;
        }
        return all;
    }

    /* ── Days helper: calendar days inclusive between two YYYY-MM-DD strings ── */
    function computeDays(from, to) {
        const a = new Date(from + 'T00:00:00');
        const b = new Date(to   + 'T00:00:00');
        return Math.max(1, Math.round((b - a) / 86400000) + 1);
    }

    /* ── Cash ("Cash - Private") classification ───────────────────────────────── */
    // Most recent NON-cash category found among a list of revenue entries.
    function deriveCatEvidence(rows) {
        const out = new Map();
        (rows || []).forEach(e => {
            const c = Number(e.financial_category_id);
            if (!e.patient_id || !c || c === CASH_CAT_ID || e.is_refunded === true) return;
            const k = String(e.patient_id), d = e.revenue_date || '';
            const cur = out.get(k);
            if (!cur || d >= cur.date) out.set(k, { catId: c, date: d, src: 'revenue' });
        });
        return out;
    }
    function evidenceFor(pid, localEv) {
        const k = String(pid);
        const a = localEv && localEv.get(k), b = patientCatEvidence.get(k);
        if (a && b) return a.date >= b.date ? a : b;
        return a || b || null;
    }
    /* Returns { kind:'private'|'economy'|'satellite'|'pmi', basis } for ONE cash (category 2) direct entry. */
    function classifyCashEntry(e, deptId, localEv) {
        const dn = deptName(deptId);
        if (isEconomyDept(dn))        return { kind: 'private',   basis: 'dept' };
        if (isSatelliteDeptName(dn))  return { kind: 'satellite', basis: 'satellite' };
        const ev = evidenceFor(e.patient_id, localEv);
        if (ev) return { kind: STATE_FUNDED_CAT_IDS.has(ev.catId) ? 'economy' : 'pmi', basis: 'evidence' };
        return { kind: 'economy', basis: 'default' };
    }
    /* Looks up (once per patient) the real financial category of every patient that has a
       cash entry outside the private / satellite departments, from their whole history of
       non-cash revenue entries + treasury pay-in slips. Never throws — on any failure the
       classifier simply falls back to in-period evidence / the default. */
    async function loadCashEvidence(entryArrays, headers) {
        try {
            const ids = new Set();
            entryArrays.forEach(arr => (arr || []).forEach(e => {
                if (Number(e.financial_category_id) !== CASH_CAT_ID || e.is_refunded === true || !e.patient_id) return;
                const deptId = e.sub_department_id || e.department_id;
                if (e.sub_department_id && e.department_id !== e.sub_department_id) return;   // cross row
                const dn = deptName(deptId);
                if (isEconomyDept(dn) || isSatelliteDeptName(dn)) return;
                if (!patientCatChecked.has(String(e.patient_id))) ids.add(e.patient_id);
            }));
            const list = [...ids];
            for (let i = 0; i < list.length; i += 80) {
                const chunk = list.slice(i, i + 80);
                const inList = chunk.join(',');
                let revRows = [], trRows = [];
                try {
                    revRows = await fetchAllPages(
                        `${SUPABASE_URL}/rest/v1/revenue_entries?select=patient_id,financial_category_id,revenue_date,is_refunded` +
                        `&patient_id=in.(${inList})&financial_category_id=neq.${CASH_CAT_ID}&order=revenue_date.desc`, headers);
                } catch (e) { console.warn('[cash split] revenue history lookup failed', e); }
                try {
                    trRows = await fetchAllPages(
                        `${SUPABASE_URL}/rest/v1/treasury_payins?select=patient_id,financial_category_id,revenue_date,status` +
                        `&patient_id=in.(${inList})&financial_category_id=neq.${CASH_CAT_ID}&order=revenue_date.desc`, headers);
                } catch (e) { console.warn('[cash split] treasury history lookup failed', e); }
                const put = (pid, catId, date, src) => {
                    const c = Number(catId); if (!pid || !c || c === CASH_CAT_ID) return;
                    const k = String(pid), cur = patientCatEvidence.get(k);
                    if (!cur || (date || '') >= cur.date) patientCatEvidence.set(k, { catId: c, date: date || '', src });
                };
                revRows.forEach(r => { if (r.is_refunded !== true) put(r.patient_id, r.financial_category_id, r.revenue_date, 'revenue'); });
                trRows.forEach(r  => { if (r.status !== 'closed')  put(r.patient_id, r.financial_category_id, r.revenue_date, 'treasury'); });
                chunk.forEach(id => patientCatChecked.add(String(id)));
            }
        } catch (err) { console.warn('[cash split] evidence load failed — using in-period evidence only', err); }
    }

    /* ── Compute all metrics from raw entries ── */
    function computeMetrics(rawEntries) {
        const localEv = deriveCatEvidence(rawEntries);
        // "Cash - Private" breakdown accumulators (see the 2026-12 note near CASH_CAT_ID).
        const cashAcc = {};
        CASH_KINDS.forEach(k => {
            cashAcc[k] = { revenue: 0, cashRevenue: 0, count: 0, defaultCount: 0, defaultRevenue: 0, patients: new Set(), dayPats: {}, byDept: {} };
        });
        // adds one entry to a sub-category (isCash=false for the non-cash PMI entries)
        const addCashPart = (kind, val, pid, date, shareDeptId, isCash) => {
            const acc = cashAcc[kind];
            acc.revenue += val; acc.count++;
            if (isCash) acc.cashRevenue += val;
            if (pid) acc.patients.add(pid);
            if (!acc.dayPats[date]) acc.dayPats[date] = new Set();
            if (pid) acc.dayPats[date].add(pid);
            const b = acc.byDept[shareDeptId] || (acc.byDept[shareDeptId] = { revenue: 0, patients: new Set() });
            b.revenue += val; if (pid) b.patients.add(pid);
        };
        const deptMap = {};
        const dayMap  = {};
        const catMap  = {};   // financial_category_id → { revenue, patients:Set, dayPats:{date:Set} }
        let totalRevenue = 0, totalPatients = new Set(), medRevenue = 0;
        let medFromPharmacy = 0, medFromServiceType = 0;
        let refundedCount = 0, refundedValue = 0;
        const svcTypeByDept = {}; // deptId -> { service_type -> value }, direct rows only
        const svcTypeByDeptPats = {}; // deptId -> { service_type -> Set(patient_id) }, direct rows only
        // Informational only — NEVER added into deptMap[x].revenue or totalRevenue.
        // Money for an economy entry is already counted once, under the Economy
        // department. This just tells us, per REAL department, how much of that
        // Economy money was for services that department actually delivered —
        // so a viewer can see "true" workload per department without double
        // counting anything.
        const economyContribByDept = {};     // realDeptId -> revenue sum
        const economyContribPatsByDept = {}; // realDeptId -> Set(patient_id)
        const economyContribDayPatsByDept = {}; // realDeptId -> {date -> Set(patient_id)}, for visits
        // Same money as the three buckets above, additionally split by
        // financial category — realDeptId -> { catKey -> {revenue, patients:Set, dayPats} }.
        // Exists so buildCatBreakdown() below can merge economy-attributed
        // entries into a real department's category table the same way
        // revenue/patients are already merged — see the 2026-09-17 fix note
        // on buildCatBreakdown for why this was missing before.
        const economyContribCatByDept = {};
        // Per-department × financial-category breakdown of that department's
        // OWN entries (economy entries bucket under the Economy dept's own id
        // here, same as deptMap — this is what powers the Economy card's
        // "by financial category" table, and the generic "by category" table
        // on every other department's deep-dive).
        const catByDept = {}; // deptId -> { catKey -> { revenue, patients:Set, dayPats:{date:Set} } }
        // Per-department split of revenue into "state-funded" (financial_category_id
        // 1, 4, or 6 — see STATE_FUNDED_CAT_IDS) vs. "other" financial categories.
        // Same isDirect/deptId scoping as catByDept above (economy entries bucket
        // under the Economy department's own id, not re-attributed). Powers the
        // two new per-working-day comparison tables in the Period Comparison panel.
        const deptCatSplit = {}; // deptId -> { state:{revenue,patients:Set,dayPats}, other:{revenue,patients:Set,dayPats} }

        const surgeryEndoByDept = {};   // deptId -> { value, patients:Set } (endoscopy-tagged direct rows)
        const surgeryKindsByDept = {};  // deptId -> { surgery|endoscopy|untagged: { value, patients:Set } } (الجراحات only — NOT العمليات)
        const econSvc = {};             // service_type -> { value, byDept:{realDeptId:value} } (direct Economy rows)
        rawEntries.forEach((e, entryIdx) => {
            const deptId   = e.sub_department_id || e.department_id;
            const isDirect = !e.sub_department_id || (e.department_id === e.sub_department_id);
            const date     = e.revenue_date;
            const val      = e.total_value || 0;
            // Satellite Daycare: one placeholder patient for ALL entries -> count each ENTRY as a patient.
            const pid      = isSatelliteDeptName(deptName(deptId))
                ? ('SAT-' + (e.id != null ? e.id : 'i' + entryIdx))
                : e.patient_id;
            const catId    = e.financial_category_id;
            const refunded = e.is_refunded === true;

            /* ── Patient tracking (all entries, including refunds) ── */
            if (!deptMap[deptId]) deptMap[deptId] = { revenue: 0, patients: new Set(), dailyRev: {}, dailyPats: {} };
            if (pid) { deptMap[deptId].patients.add(pid); totalPatients.add(pid); }
            if (!deptMap[deptId].dailyPats[date]) deptMap[deptId].dailyPats[date] = new Set();
            if (pid) deptMap[deptId].dailyPats[date].add(pid);

            if (!dayMap[date]) dayMap[date] = { revenue: 0, patients: new Set() };
            if (pid) dayMap[date].patients.add(pid);

            /* ── Revenue tracking (skip refunded entries) ── */
            if (refunded) {
                refundedCount++;
                refundedValue += val;
                return;
            }

            if (isDirect) {
                deptMap[deptId].revenue += val;
                deptMap[deptId].dailyRev[date] = (deptMap[deptId].dailyRev[date] || 0) + val;
                totalRevenue += val;

                // Surgery department: how much of it is endoscopy (مناظير) and for how many patients.
                if (isSurgeryDeptName(deptName(deptId)) && e.surgery_service_kind === 'endoscopy') {
                    if (!surgeryEndoByDept[deptId]) surgeryEndoByDept[deptId] = { value: 0, patients: new Set() };
                    surgeryEndoByDept[deptId].value += val;
                    if (pid) surgeryEndoByDept[deptId].patients.add(pid);
                }
                // Split by the surgery/endoscopy choice (revenue_entries.surgery_service_kind). Any department whose rows carry
                // the tag is split; the العمليات / الجراحات departments also report rows without a tag as 'untagged'.
                if (isSurgeryDeptName(deptName(deptId))) {
                    const kk = e.surgery_service_kind === 'endoscopy' ? 'endoscopy' : (e.surgery_service_kind === 'surgery' ? 'surgery' : 'untagged');
                    const kb = surgeryKindsByDept[deptId] || (surgeryKindsByDept[deptId] = {});
                    if (!kb[kk]) kb[kk] = { value: 0, patients: new Set(), days: new Set() };
                    kb[kk].value += val;
                    if (pid) { kb[kk].patients.add(pid); kb[kk].days.add(date + '|' + pid); }
                }

                // Medication spend = pharmacy departments (whole bill) PLUS any
                // entry from the 8 mixed-service departments explicitly tagged
                // service_type = 'دواء'. A single entry can only match one of
                // these two sources (pharmacy depts never carry service_type).
                const isPharmacyDept = isMedDept(deptName(deptId));
                const isTaggedMed    = e.service_type === MED_SERVICE_TYPE;
                if (isPharmacyDept) {
                    medRevenue += val; medFromPharmacy += val;
                } else if (isTaggedMed) {
                    medRevenue += val; medFromServiceType += val;
                }

                // Per-department × service_type breakdown (only entries tagged
                // with a service_type — i.e. the 8 mixed-service departments).
                if (e.service_type) {
                    if (!svcTypeByDept[deptId]) svcTypeByDept[deptId] = {};
                    svcTypeByDept[deptId][e.service_type] = (svcTypeByDept[deptId][e.service_type] || 0) + val;

                    if (pid) {
                        if (!svcTypeByDeptPats[deptId]) svcTypeByDeptPats[deptId] = {};
                        if (!svcTypeByDeptPats[deptId][e.service_type]) svcTypeByDeptPats[deptId][e.service_type] = new Set();
                        svcTypeByDeptPats[deptId][e.service_type].add(pid);
                    }
                }

                /* Category revenue accumulation — key by normalized name to merge aliases */
                if (catId) {
                    const cKey = normalizedCatName(catId);
                    if (!catMap[cKey]) catMap[cKey] = { revenue: 0, patients: new Set(), dayPats: {} };
                    catMap[cKey].revenue += val;
                    if (pid) catMap[cKey].patients.add(pid);
                    if (!catMap[cKey].dayPats[date]) catMap[cKey].dayPats[date] = new Set();
                    if (pid) catMap[cKey].dayPats[date].add(pid);

                    // "Cash - Private" (category 2): split into private / governmental
                    // co-payment / other-category cash. The global catMap row above stays ONE
                    // aggregated row (so totals foot); the three parts are exposed through
                    // cashSplit, and the per-DEPARTMENT table uses the part label as its key.
                    let dKey = cKey;
                    if (Number(catId) === CASH_CAT_ID) {
                        const cc = classifyCashEntry(e, deptId, localEv);
                        // Élite Care money is shown by the department that really delivered the service.
                        const shareDept = cc.kind === 'private'
                            ? (e.economy_actual_department_id || PRE_MIGRATION_ECONOMY_DEPT_ID)
                            : deptId;
                        addCashPart(cc.kind, val, pid, date, shareDept, true);
                        if (cc.basis === 'default') { cashAcc[cc.kind].defaultCount++; cashAcc[cc.kind].defaultRevenue += val; }
                        dKey = (cc.kind === 'private') ? cKey : CASH_KIND_LABEL[cc.kind];
                    } else if (!STATE_FUNDED_CAT_IDS.has(Number(catId))) {
                        // any financial category other than 1 / 2 / 4 / 6 → PMI (corporate)
                        addCashPart('pmi', val, pid, date, deptId, false);
                    }

                    // Per-department × category breakdown — this department's OWN
                    // entries only (economy entries bucket under the Economy dept
                    // itself here, same id as deptMap; NOT re-attributed to the
                    // real department, since this is a breakdown of what Economy's
                    // own bucket contains, not a merge into other departments).
                    if (!catByDept[deptId]) catByDept[deptId] = {};
                    if (!catByDept[deptId][dKey]) catByDept[deptId][dKey] = { revenue: 0, patients: new Set(), dayPats: {} };
                    catByDept[deptId][dKey].revenue += val;
                    if (pid) catByDept[deptId][dKey].patients.add(pid);
                    if (!catByDept[deptId][dKey].dayPats[date]) catByDept[deptId][dKey].dayPats[date] = new Set();
                    if (pid) catByDept[deptId][dKey].dayPats[date].add(pid);

                    // State-funded (cat 1/4/6) vs. other — per department.
                    const grp = STATE_FUNDED_CAT_IDS.has(catId) ? 'state' : 'other';
                    if (!deptCatSplit[deptId]) deptCatSplit[deptId] = {
                        state: { revenue: 0, patients: new Set(), dayPats: {} },
                        other: { revenue: 0, patients: new Set(), dayPats: {} },
                    };
                    const splitBucket = deptCatSplit[deptId][grp];
                    splitBucket.revenue += val;
                    if (pid) splitBucket.patients.add(pid);
                    if (!splitBucket.dayPats[date]) splitBucket.dayPats[date] = new Set();
                    if (pid) splitBucket.dayPats[date].add(pid);
                }

                // Economy → real-department attribution.
                // This entry's `val` was already counted above into
                // deptMap[deptId].revenue / totalRevenue (deptId = Economy
                // here) — we do NOT add it again there. We mirror it into a
                // separate bucket keyed by the department that actually
                // delivered the service, so that department's *combined*
                // total (below, in deptList) can include it without ever
                // double-counting the money anywhere.
                //
                // Concrete example — an Economy patient billed for 'رعايه'
                // (service_type → economy_actual_department_id = 4 / I.C.U,
                // see revenue.js): the EGP amount is counted once in
                // totalRevenue (under Economy's bucket, deptId 8), and
                // mirrored (not re-added) into economyContribByDept[4] so
                // the I.C.U card can show its full delivered-work total
                // (direct I.C.U entries + this contribution). Sum every
                // department's `revenue` field in deptList and you will NOT
                // get more than totalRevenue, because economyContribByDept
                // is never itself summed into totalRevenue — see deptList's
                // construction below, and the `revenue: isEcon ? d.revenue
                // : d.revenue + contribution` line in particular.
                //
                // This function (computeMetrics) is the ONLY place this
                // logic lives — it is also what runCompare() calls once per
                // period (see mA = computeMetrics(entA), mB =
                // computeMetrics(entB) below), so I.C.U's merged total is
                // automatically correct in the two-period comparison too,
                // with no separate code path to keep in sync.
                //
                // Two cases, in priority order:
                //  1. economy_actual_department_id is set (tagged, either via
                //     the live tagging feature or a manual data-fix pass on
                //     older rows) → attribute the FULL amount + patient/visit
                //     identity to that real department.
                //  2. No real id → single-department fallback
                //     (PRE_MIGRATION_ECONOMY_DEPT_ID). No estimate, no split —
                //     just parked under that one department until it's
                //     actually tagged.
                if (isEconomyDept(deptName(deptId))) {
                    const realId = e.economy_actual_department_id || PRE_MIGRATION_ECONOMY_DEPT_ID;
                    // Economy: per SERVICE TYPE totals (+ which department each service type was added to).
                    {
                        const svcKey = e.service_type || 'Untagged';
                        if (!econSvc[svcKey]) econSvc[svcKey] = { value: 0, byDept: {} };
                        econSvc[svcKey].value += val;
                        econSvc[svcKey].byDept[realId] = (econSvc[svcKey].byDept[realId] || 0) + val;
                    }
                    economyContribByDept[realId] = (economyContribByDept[realId] || 0) + val;
                    if (pid) {
                        if (!economyContribPatsByDept[realId]) economyContribPatsByDept[realId] = new Set();
                        economyContribPatsByDept[realId].add(pid);
                    }
                    if (!economyContribDayPatsByDept[realId]) economyContribDayPatsByDept[realId] = {};
                    if (!economyContribDayPatsByDept[realId][date]) economyContribDayPatsByDept[realId][date] = new Set();
                    if (pid) economyContribDayPatsByDept[realId][date].add(pid);

                    // 2026-09-17 FIX: this entry's financial category was never
                    // being recorded anywhere reachable from the real delivering
                    // department, so that department's catBreakdown (the
                    // "Financial category detail" table — dashboard deep-dive
                    // AND the pptx-export "Patients & Revenue by Financial
                    // Category" slide) silently excluded every economy-attributed
                    // patient. Since economy-routed patients are almost always
                    // tagged 'اقتصادي', that specific row was the one gutted —
                    // exactly the "12 → 0, -100%" pattern reported against real
                    // September submissions. Mirror it here, keyed the same way
                    // catByDept already is, so buildCatBreakdown() can merge it.
                    if (catId) {
                        const cKey = normalizedCatName(catId);
                        if (!economyContribCatByDept[realId]) economyContribCatByDept[realId] = {};
                        if (!economyContribCatByDept[realId][cKey]) {
                            economyContribCatByDept[realId][cKey] = { revenue: 0, patients: new Set(), dayPats: {} };
                        }
                        const cb = economyContribCatByDept[realId][cKey];
                        cb.revenue += val;
                        if (pid) cb.patients.add(pid);
                        if (!cb.dayPats[date]) cb.dayPats[date] = new Set();
                        if (pid) cb.dayPats[date].add(pid);
                    }
                }

                dayMap[date].revenue += val;
            }
        });

        // Sum of ALL economy-bucket money, broken down by the department that
        // actually delivered it (pre-migration rows fall back to dept 14 — see
        // PRE_MIGRATION_ECONOMY_DEPT_ID above). Built once here so the Economy
        // department's own card can render this breakdown instead of a plain
        // number (its money now lives inside each real department's total).
        const economyBreakdown = Object.entries(economyContribByDept)
            .map(([realIdStr, value]) => {
                const realId = parseInt(realIdStr);
                const dayPats = economyContribDayPatsByDept[realId] || {};
                const visits = Object.values(dayPats).reduce((s, set) => s + set.size, 0);
                return {
                    id: realId, name: deptName(realId), value,
                    patients: economyContribPatsByDept[realId] ? economyContribPatsByDept[realId].size : 0,
                    visits,
                };
            })
            .sort((a, b) => b.value - a.value);
        const economyBreakdownTotal = economyBreakdown.reduce((s, r) => s + r.value, 0);

        // Builds the "by financial category" table for a given department —
        // used by every deep-dive, including the Economy dept's own, AND by
        // pptx-export.js's per-department "Financial Category" slide.
        //
        // For a normal (non-Economy) department this is `catByDept[deptId]`
        // (its own direct entries) MERGED with `economyContribCatByDept[deptId]`
        // (economy-attributed entries this department actually delivered) —
        // same shape, same dedup rule as the revenue/patients merge just above
        // (Set union for patients/visits, plain sum for revenue), so the
        // category table always foots to the same numbers as the headline
        // cards it sits under. For the Economy department itself, isEcon=true
        // skips the merge: those exact entries are already Economy's own
        // direct rows in catByDept[deptId], and economyContribCatByDept can
        // itself contain a self-attributed slice (e.g. 'إقامة' tagged
        // economy_actual_department_id = Economy's own id) — merging both
        // here would double both the revenue and the patient counts.
        function buildCatBreakdown(deptId, isEcon) {
            const own    = catByDept[deptId] || {};
            const contrib = (!isEcon && economyContribCatByDept[deptId]) || {};
            const cKeys  = new Set([...Object.keys(own), ...Object.keys(contrib)]);
            return Array.from(cKeys).map(cKey => {
                const o = own[cKey], c = contrib[cKey];
                const revenue = (o ? o.revenue : 0) + (c ? c.revenue : 0);
                const patSet  = new Set();
                if (o) o.patients.forEach(p => patSet.add(p));
                if (c) c.patients.forEach(p => patSet.add(p));
                const dayPatsMerged = {};
                [o, c].forEach(bucket => {
                    if (!bucket) return;
                    Object.entries(bucket.dayPats).forEach(([dt, set]) => {
                        if (!dayPatsMerged[dt]) dayPatsMerged[dt] = new Set();
                        set.forEach(p => dayPatsMerged[dt].add(p));
                    });
                });
                const visits = Object.values(dayPatsMerged).reduce((s, set) => s + set.size, 0);
                return { name: cKey, revenue, patients: patSet.size, visits };
            }).sort((a, b) => b.revenue - a.revenue);
        }

        const deptList = Object.entries(deptMap)
            .map(([id]) => {
                const d = deptMap[id];
                const nid = parseInt(id);
                const isEcon = isEconomyDept(deptName(nid));
                const contribution = economyContribByDept[nid] || 0;

                // Merge economy-attributed patients/visits into this REAL
                // department's own counts via SET UNION (not addition) — a
                // patient who both has their own direct entry here AND an
                // economy-attributed entry here in the same period is still
                // counted once, exactly like revenue already is.
                const econPatSet    = isEcon ? null : (economyContribPatsByDept[nid] || null);
                const mergedPatients = econPatSet ? new Set([...d.patients, ...econPatSet]) : d.patients;
                const econDayPats   = isEcon ? null : (economyContribDayPatsByDept[nid] || null);
                const mergedDailyPatsSets = {};
                Object.keys(d.dailyPats).forEach(dt => { mergedDailyPatsSets[dt] = new Set(d.dailyPats[dt]); });
                if (econDayPats) {
                    Object.entries(econDayPats).forEach(([dt, set]) => {
                        if (!mergedDailyPatsSets[dt]) mergedDailyPatsSets[dt] = new Set();
                        set.forEach(p => mergedDailyPatsSets[dt].add(p));
                    });
                }
                const dailyPatsCounts = Object.fromEntries(Object.entries(mergedDailyPatsSets).map(([dt, s]) => [dt, s.size]));
                const visits = Object.values(dailyPatsCounts).reduce((s, v) => s + v, 0);

                return {
                    id: nid, name: deptName(nid),
                    // directRevenue = this department's own direct entries only.
                    // revenue = the number to actually DISPLAY as this dept's
                    // total: for a normal department that's direct + whatever
                    // it delivered under Economy (merged, no double counting —
                    // that money is only ever added here, nowhere else). For
                    // the Economy department itself, `revenue` stays as its
                    // raw bucket total, but the UI should render its
                    // `economyBreakdown` instead of this number directly (see
                    // isEconomy flag) since that money is now attributed
                    // elsewhere. `patients`/`visits` follow the same merge
                    // rule as revenue — deduped via Set union, never summed.
                    directRevenue: d.revenue,
                    revenue: isEcon ? d.revenue : d.revenue + contribution,
                    directPatients: d.patients.size,
                    patients: isEcon ? d.patients.size : mergedPatients.size,
                    visits,
                    dailyRev: d.dailyRev,
                    dailyPats: dailyPatsCounts,
                    isMed: isMedDept(deptName(nid)),
                    isEconomy: isEcon,
                    economyContribution: contribution,
                    economyContribPatients: economyContribPatsByDept[nid] ? economyContribPatsByDept[nid].size : 0,
                    economyBreakdown: isEcon ? economyBreakdown : null,
                    economyBreakdownTotal: isEcon ? economyBreakdownTotal : null,
                    catBreakdown: buildCatBreakdown(nid, isEcon),
                    isSatellite: isSatelliteDeptName(deptName(nid)),
                    endo: surgeryEndoByDept[nid] ? { value: surgeryEndoByDept[nid].value, patients: surgeryEndoByDept[nid].patients.size } : null,
                    kinds: (() => {
                        const kb = surgeryKindsByDept[nid];
                        if (!kb || !((kb.surgery && kb.surgery.value > 0) || (kb.endoscopy && kb.endoscopy.value > 0) || (kb.surgery && kb.surgery.patients.size) || (kb.endoscopy && kb.endoscopy.patients.size))) return null;   // no tagged rows → no split to show
                        const o = {};
                        ['surgery', 'endoscopy', 'untagged'].forEach(k => { const b = kb[k]; o[k] = b ? { value: b.value, patients: b.patients.size, visits: b.days.size } : { value: 0, patients: 0, visits: 0 }; });
                        return o;
                    })(),
                };
            });

        // A department can have economy-attributed services with ZERO direct
        // revenue of its own in this period (e.g. it only ever treats economy
        // patients). Such a department wouldn't otherwise appear at all — add
        // it here with revenue: 0 (well, = its economy contribution) so it's
        // still visible.
        Object.keys(economyContribByDept).forEach(realIdStr => {
            const realId = parseInt(realIdStr);
            if (!deptList.some(d => d.id === realId)) {
                const contribution = economyContribByDept[realId] || 0;
                const dayPats = economyContribDayPatsByDept[realId] || {};
                const dailyPatsCounts = Object.fromEntries(Object.entries(dayPats).map(([dt, s]) => [dt, s.size]));
                deptList.push({
                    id: realId, name: deptName(realId),
                    directRevenue: 0, revenue: contribution,
                    directPatients: 0,
                    patients: economyContribPatsByDept[realId] ? economyContribPatsByDept[realId].size : 0,
                    visits: Object.values(dailyPatsCounts).reduce((s, v) => s + v, 0),
                    dailyRev: {}, dailyPats: dailyPatsCounts,
                    isMed: isMedDept(deptName(realId)),
                    isEconomy: false,
                    economyContribution: contribution,
                    economyContribPatients: economyContribPatsByDept[realId] ? economyContribPatsByDept[realId].size : 0,
                    economyBreakdown: null, economyBreakdownTotal: null,
                    catBreakdown: buildCatBreakdown(realId, false),
                });
            }
        });

        deptList.sort((a, b) => b.revenue - a.revenue);

        const catList = Object.entries(catMap)
            .map(([name, c]) => ({
                id: name, name: name,
                revenue: c.revenue, patients: c.patients.size,
                visits: Object.values(c.dayPats).reduce((s, set) => s + set.size, 0),
            }))
            .sort((a, b) => b.revenue - a.revenue);

        const dayList = Object.entries(dayMap)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([date, d]) => ({ date, revenue: d.revenue, patients: d.patients.size }));

        const revVals  = dayList.map(d => d.revenue);
        const avgDaily = revVals.length ? revVals.reduce((a, b) => a + b, 0) / revVals.length : 0;
        const stdDaily = stdDev(revVals);
        const bestDay  = dayList.reduce((b, d) => d.revenue > (b?.revenue || 0) ? d : b, null);
        const worstDay = dayList.filter(d => d.revenue > 0).reduce((w, d) => d.revenue < (w?.revenue || Infinity) ? d : w, null);
        const medPct   = totalRevenue > 0 ? (medRevenue / totalRevenue * 100) : 0;

        const half    = Math.floor(dayList.length / 2);
        const prevH   = dayList.slice(0, half).reduce((s, d) => s + d.revenue, 0);
        const currH   = dayList.slice(half).reduce((s, d) => s + d.revenue, 0);
        const trendPct = prevH > 0 ? ((currH - prevH) / prevH * 100) : 0;

        const revPerPat  = totalPatients.size > 0 ? (totalRevenue / totalPatients.size) : 0;
        const todayRev   = dayMap[today()]?.revenue || 0;
        const todayPats  = dayMap[today()]?.patients.size || 0;
        const activeDepts = deptList.filter(d => d.revenue > 0).length;

        // "Visit" = one unique patient on one day. If the same patient has 3
        // revenue entries on the same day, that's 1 visit; if they also show
        // up on a different day within the period, that's a 2nd visit. This
        // sums dayMap[date].patients.size across all days — NOT the same as
        // totalPatients.size, which dedupes across the whole period (a
        // repeat-visit patient counts once there, but once per distinct day
        // here).
        const totalVisits = Object.values(dayMap).reduce((s, d) => s + d.patients.size, 0);

        /* ── Medication breakdown by department ──────────────────────────────
         * One row per source of medication revenue:
         *   · The 4 ordinary pharmacy departments (outpatient / inpatient /
         *     daycare / Satellite Daycare) — their ENTIRE revenue counts as
         *     medication.
         *   · Each of the 8 mixed-service departments (ICU, BMT, ER, Economic,
         *     Surgery, Pediatrics, Inpatient Oncology, Outpatient Clinics) —
         *     ONLY the portion of their entries explicitly tagged
         *     service_type = 'دواء'.
         * This lets the dashboard show exactly which department each medication
         * pound came from, instead of one lumped medication total.
         * ───────────────────────────────────────────────────────────────── */
        const medByDept = [];

        PHARMACY_DEPTS.forEach(pd => {
            const deptObj = resolveDept(pd.key);
            const id   = deptObj ? deptObj.id : null;
            if (!deptObj) {
                console.warn(
                    `[Medication by Department] No department matches configured pharmacy key "${pd.key}" ` +
                    `(label "${pd.label}") — this row will show 0 revenue. Known department names: ` +
                    `${depts.map(d => d.name_ar).join(' | ')}`
                );
            }
            const rec  = id !== null ? deptMap[id] : null;
            medByDept.push({
                id, name: pd.label, source: 'pharmacy',
                revenue: rec ? rec.revenue : 0,
                patients: rec ? rec.patients.size : 0,
            });
        });

        SERVICE_TYPE_DEPTS.forEach(deptNameAr => {
            const deptObj = resolveDept(deptNameAr);
            const id   = deptObj ? deptObj.id : null;
            // Guard: a name in SERVICE_TYPE_DEPTS that doesn't exactly match
            // departments.name_ar used to fail silently and just report 0
            // revenue for that whole department (this is exactly what
            // happened with 'الأطفال' vs the real 'طب الأطفال'). Warn loudly
            // instead so a future rename/typo is caught immediately instead
            // of quietly under-reporting medication revenue.
            if (!deptObj) {
                console.warn(
                    `[Medication by Department] No department matches configured name "${deptNameAr}" — ` +
                    `this row will show 0 revenue. Check departments.name_ar for the correct spelling. ` +
                    `Known department names: ${depts.map(d => d.name_ar).join(' | ')}`
                );
            }
            const rev  = (id !== null && svcTypeByDept[id]) ? (svcTypeByDept[id][MED_SERVICE_TYPE] || 0) : 0;
            const pats = (id !== null && svcTypeByDeptPats[id] && svcTypeByDeptPats[id][MED_SERVICE_TYPE])
                ? svcTypeByDeptPats[id][MED_SERVICE_TYPE].size : 0;
            medByDept.push({
                id, name: deptObj ? deptObj.name_ar : deptNameAr, source: 'tagged',
                revenue: rev, patients: pats,
            });
        });

        medByDept.sort((a, b) => b.revenue - a.revenue);
        const medByDeptTotal = medByDept.reduce((s, d) => s + d.revenue, 0);

        /* ── Per-department state-funded vs. other breakdown (see
         * STATE_FUNDED_CAT_IDS / deptCatSplit above) — collapsed from Sets
         * into plain counts, one row per department that had at least one
         * categorized entry. `visits` = Σ(unique patients per day), same
         * definition used everywhere else in this file. */
        const deptCatSplitList = Object.entries(deptCatSplit).map(([idStr, g]) => {
            const id = parseInt(idStr, 10);
            const collapse = b => ({
                revenue: b.revenue,
                patients: b.patients.size,
                visits: Object.values(b.dayPats).reduce((s, set) => s + set.size, 0),
            });
            return { id, name: deptName(id), state: collapse(g.state), other: collapse(g.other) };
        });

        const cashParts = CASH_KINDS.map(k => {
            const a = cashAcc[k];
            const depts = Object.entries(a.byDept).map(([id, b]) => ({
                id: +id, name: deptName(+id), revenue: b.revenue, patients: b.patients.size,
                share: a.revenue > 0 ? b.revenue / a.revenue * 100 : 0,
            })).sort((x, y) => y.revenue - x.revenue);
            return {
                kind: k, label: CASH_KIND_LABEL[k], hint: CASH_KIND_HINT[k],
                revenue: a.revenue, cashRevenue: a.cashRevenue, count: a.count, patients: a.patients.size,
                visits: Object.values(a.dayPats).reduce((s, set) => s + set.size, 0),
                defaultCount: a.defaultCount, defaultRevenue: a.defaultRevenue,
                depts,
            };
        });
        const cashSplit = {
            label: CASH_PARENT_LABEL,
            // revenue = the real category-2 cash only (this is what the category table foots to).
            revenue: cashParts.reduce((s, p) => s + p.cashRevenue, 0),
            // groupRevenue = the four sub-categories added together (PMI also contains non-cash
            // corporate categories that are listed on their own rows too — informational overlap).
            groupRevenue: cashParts.reduce((s, p) => s + p.revenue, 0),
            count: cashParts.reduce((s, p) => s + p.count, 0),
            parts: cashParts,
        };

        return {
            totalRevenue, totalPatients: totalPatients.size, totalVisits, activeDepts,
            refundedCount, refundedValue,
            cashSplit,
            catList,
            medRevenue, medFromPharmacy, medFromServiceType, medPct, avgDaily, stdDaily, bestDay, worstDay,
            trendPct, dayList, deptList,
            todayRevenue: todayRev, todayPatients: todayPats, revPerPat,
            medByDept, medByDeptTotal,
            deptCatSplitList,
            // Economy per-service-type comparison source (value + the department(s) it was added to).
            econSvcList: Object.entries(econSvc).map(([service, o]) => {
                const depts = Object.entries(o.byDept).sort((a, b) => b[1] - a[1]).map(([id, v]) => ({ id: +id, name: deptName(+id), value: v }));
                return { service, value: o.value, depts };
            }).sort((a, b) => b.value - a.value),
        };
    }

    /* ── Dashboard HTML shell ── */
    function renderShell() {
        const section = document.getElementById('dashboardSection');
        if (!section) return;
        const { from, to } = getDateRange();
        const pLabels = { today: 'Today', week: 'Last 7 Days', month: 'Current Month', custom: 'Custom' };

        section.innerHTML = `
<style>
.db-kpi{transition:transform .15s,box-shadow .15s;cursor:default}
.db-kpi:hover{transform:translateY(-3px);box-shadow:0 8px 25px rgba(0,0,0,.15)}
.db-dept-card{cursor:pointer;transition:all .15s;border:2px solid transparent;position:relative}
.db-dept-card:hover{border-color:#6366f1;transform:translateY(-2px)}
.db-dept-card.dd-active{border-color:#6366f1;background:#eef2ff}
.db-pill{transition:all .12s;cursor:pointer}
.db-pill.p-active{background:#6366f1;color:#fff;border-color:#6366f1}
.db-tab{transition:all .12s;cursor:pointer;border-bottom:2px solid transparent;padding-bottom:2px}
.db-tab.t-active{border-color:#6366f1;color:#6366f1;font-weight:600}
.t-up{color:#10b981}.t-dn{color:#ef4444}.t-nt{color:#94a3b8}
.db-sparkrow{transition:background .1s}.db-sparkrow:hover{background:#f8fafc}
.db-section-hdr{background:linear-gradient(135deg,#6366f1 0%,#8b5cf6 100%);color:#fff;border-radius:12px 12px 0 0;padding:12px 16px}
.db-section-hdr-amber{background:linear-gradient(135deg,#f59e0b 0%,#d97706 100%);color:#fff;border-radius:12px 12px 0 0;padding:12px 16px}
.db-section-hdr-emerald{background:linear-gradient(135deg,#10b981 0%,#059669 100%);color:#fff;border-radius:12px 12px 0 0;padding:12px 16px}
.db-section-hdr-slate{background:linear-gradient(135deg,#475569 0%,#1e293b 100%);color:#fff;border-radius:12px 12px 0 0;padding:12px 16px}
.db-section-hdr-rose{background:linear-gradient(135deg,#f43f5e 0%,#be123c 100%);color:#fff;border-radius:12px 12px 0 0;padding:12px 16px}
.db-deep-stat{border-radius:12px;padding:12px 16px;text-align:center}
.db-day-badge{display:inline-block;padding:2px 8px;border-radius:9999px;font-size:.7rem;font-weight:600}
.db-tt{position:relative;cursor:help;border-bottom:1px dashed currentColor;display:inline-block}
.db-tt .db-tt-box{visibility:hidden;opacity:0;pointer-events:none;transition:opacity .12s;position:absolute;bottom:130%;left:50%;transform:translateX(-50%);background:#1e293b;color:#fff;font-size:22px;line-height:1.3;font-weight:600;padding:12px 20px;border-radius:12px;white-space:nowrap;z-index:60;box-shadow:0 6px 16px rgba(0,0,0,.3)}
.db-tt .db-tt-box::after{content:'';position:absolute;top:100%;left:50%;margin-left:-8px;border:8px solid transparent;border-top-color:#1e293b}
.db-tt:hover .db-tt-box{visibility:visible;opacity:1}
</style>

<!-- ══ HEADER ══ -->
<div class="flex flex-wrap gap-3 items-start justify-between mb-5">
    <div>
        <h2 class="text-2xl font-bold text-gray-800 flex items-center gap-2">
            <span class="inline-block w-1 h-7 rounded-full bg-indigo-500"></span>
            Revenue Dashboard
        </h2>
        <p class="text-xs text-gray-400 mt-1 ml-3">Period: <strong>${fmtDate(from)}</strong> → <strong>${fmtDate(to)}</strong></p>
    </div>
    <div class="flex flex-wrap gap-2 items-center">
        ${Object.entries(pLabels).map(([p, l]) => `
        <button onclick="window._db.setPeriod('${p}')"
            class="db-pill px-4 py-1.5 rounded-full text-sm font-medium bg-white shadow-sm border border-gray-200 text-gray-600 ${state.period === p ? 'p-active' : ''}">
            ${l}</button>`).join('')}
        <div id="dbCustomRange" class="${state.period === 'custom' ? 'flex' : 'hidden'} gap-1 items-center">
            <input type="date" id="dbFrom" value="${from}" onchange="window._db.setCustom()"
                class="text-xs border border-gray-300 rounded px-2 py-1.5 shadow-sm"/>
            <span class="text-gray-400 text-xs">—</span>
            <input type="date" id="dbTo" value="${to}" onchange="window._db.setCustom()"
                class="text-xs border border-gray-300 rounded px-2 py-1.5 shadow-sm"/>
        </div>
        <button onclick="window.loadDashboard()"
            class="px-4 py-1.5 rounded-full text-sm font-medium bg-indigo-600 text-white hover:bg-indigo-700 flex items-center gap-1 shadow-sm">
            <i class="ri-refresh-line"></i> Refresh</button>
        ${canCompare() ? `<button onclick="window._db.toggleCompare()"
            class="px-4 py-1.5 rounded-full text-sm font-medium flex items-center gap-1 shadow-sm border
                   ${state.compareMode
                       ? 'bg-rose-600 text-white border-rose-700 hover:bg-rose-700'
                       : 'bg-white text-rose-600 border-rose-300 hover:bg-rose-50'}">
            <i class="ri-scales-3-line"></i> Compare Periods</button>` : ''}
        ${treasuryAllowed ? `<button onclick="window.openTreasurySummary && window.openTreasurySummary()"
            class="px-4 py-1.5 rounded-full text-sm font-medium bg-white text-sky-700 border border-sky-300 hover:bg-sky-50 flex items-center gap-1 shadow-sm">
            <i class="ri-bank-line"></i> Treasury Totals</button>` : ''}
        <button id="dbExportBtn" onclick="window._db.exportExcel()"
            class="px-4 py-1.5 rounded-full text-sm font-medium bg-emerald-600 text-white hover:bg-emerald-700 flex items-center gap-1 shadow-sm">
            <i class="ri-file-excel-2-line"></i> Export Excel</button>
        <!-- ══ June Economy Attribution Fix — DISABLED per request. ══
             Original trigger button (kept here, commented out, so it can be
             restored later just by uncommenting):
        <button onclick="window._db.openJuneFix()"
            class="px-4 py-1.5 rounded-full text-sm font-medium bg-amber-500 text-white hover:bg-amber-600 flex items-center gap-1 shadow-sm">
            <i class="ri-tools-line"></i> Fix June Economy Entries</button>
        -->
    </div>
</div>

<!-- ══ COMPARE INPUTS (shown when compare mode active) ══ -->
${state.compareMode && canCompare() ? `
<div class="bg-rose-50 border border-rose-200 rounded-xl p-4 mb-4">
    <p class="text-xs text-rose-700 font-bold uppercase tracking-wide mb-3 flex items-center gap-1">
        <i class="ri-scales-3-line"></i> Select Two Periods to Compare
    </p>
    <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div class="bg-white rounded-lg p-3 border border-indigo-200">
            <p class="text-xs text-indigo-600 font-semibold mb-2 uppercase tracking-wide">Period A (baseline)</p>
            <div class="flex gap-2 items-center flex-wrap">
                <input type="date" id="dbCmpFromA" value="${state.cmpA.from || ''}"
                    class="text-xs border border-gray-300 rounded px-2 py-1.5 shadow-sm"/>
                <span class="text-gray-400 text-xs">—</span>
                <input type="date" id="dbCmpToA"   value="${state.cmpA.to   || ''}"
                    class="text-xs border border-gray-300 rounded px-2 py-1.5 shadow-sm"/>
            </div>
        </div>
        <div class="bg-white rounded-lg p-3 border border-rose-200">
            <p class="text-xs text-rose-600 font-semibold mb-2 uppercase tracking-wide">Period B (comparison)</p>
            <div class="flex gap-2 items-center flex-wrap">
                <input type="date" id="dbCmpFromB" value="${state.cmpB.from || ''}"
                    class="text-xs border border-gray-300 rounded px-2 py-1.5 shadow-sm"/>
                <span class="text-gray-400 text-xs">—</span>
                <input type="date" id="dbCmpToB"   value="${state.cmpB.to   || ''}"
                    class="text-xs border border-gray-300 rounded px-2 py-1.5 shadow-sm"/>
            </div>
        </div>
    </div>
    <div class="mt-3 flex gap-2">
        <button onclick="window._db.runCompare()"
            class="px-5 py-2 bg-rose-600 text-white text-sm rounded-lg hover:bg-rose-700 font-medium flex items-center gap-1 shadow-sm">
            <i class="ri-bar-chart-grouped-line"></i> Run Comparison
        </button>
        <p class="text-xs text-gray-500 self-center">
            All metrics are normalized to per-day averages so different-length periods are fairly comparable.
        </p>
    </div>
</div>` : ''}

<!-- ══ COMPARE RESULTS PANEL ══ -->
<div id="dbCompare" class="hidden mb-4"></div>

<!-- ══ JUNE ECONOMY ATTRIBUTION FIX PANEL (admin only) — DISABLED per
     request; container left commented out rather than deleted. ══
<div id="dbJuneFix" class="${state.juneFix.open ? '' : 'hidden'} mb-4"></div>
-->

<!-- ══ SECTION 1: KEY PERFORMANCE INDICATORS ══ -->
<div class="bg-white rounded-xl shadow-sm overflow-hidden mb-5">
    <div class="db-section-hdr flex items-center gap-2">
        <i class="ri-dashboard-3-line text-white/80"></i>
        <span class="font-bold">Key Performance Indicators</span>
        <span class="text-xs opacity-70 ml-2">Overall summary for the selected period</span>
    </div>
    <div id="dbKPIs" class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-7 gap-3 p-4">
        <div class="col-span-full text-center text-gray-400 py-6 animate-pulse">Loading data…</div>
    </div>
</div>

<!-- ══ SECTION 2: REVENUE ANALYSIS ══ -->
<div class="bg-white rounded-xl shadow-sm overflow-hidden mb-4">
    <div class="db-section-hdr flex items-center gap-2">
        <i class="ri-bar-chart-grouped-line text-white/80"></i>
        <span class="font-bold">Revenue Analysis</span>
        <span class="text-xs opacity-70 ml-2">Direct revenue by department · ranked highest to lowest</span>
    </div>
    <div class="grid grid-cols-1 lg:grid-cols-5 gap-0">
        <div class="lg:col-span-3 p-4 border-r border-gray-100">
            <p class="text-xs text-gray-500 font-semibold uppercase tracking-wide mb-2">Direct Revenue per Department</p>
            <canvas id="dbRevByDept" height="260"></canvas>
        </div>
        <div class="lg:col-span-2 p-4">
            <p class="text-xs text-gray-500 font-semibold uppercase tracking-wide mb-2">Unique Patient Distribution</p>
            <canvas id="dbPatDist" height="260"></canvas>
        </div>
    </div>
</div>

<!-- ══ SECTION 3: DAILY TREND ══ -->
<div class="bg-white rounded-xl shadow-sm overflow-hidden mb-4">
    <div class="db-section-hdr-emerald flex flex-wrap gap-3 items-center justify-between">
        <div class="flex items-center gap-2">
            <i class="ri-line-chart-line text-white/80"></i>
            <span class="font-bold">Daily Trend</span>
            <span class="text-xs opacity-70">Day-by-day movement across the selected period</span>
        </div>
        <div class="flex gap-3">
            <button onclick="window._db.setTrend('revenue')"
                class="db-tab text-xs text-white/80 ${state.trendMetric === 'revenue' ? 't-active !text-white !border-white' : ''}">Revenue</button>
            <button onclick="window._db.setTrend('patients')"
                class="db-tab text-xs text-white/80 ${state.trendMetric === 'patients' ? 't-active !text-white !border-white' : ''}">Patients</button>
        </div>
    </div>
    <div class="p-4"><canvas id="dbTrend" height="90"></canvas></div>
</div>

<!-- ══ SECTION 4: MEDICATION & TOP DEPARTMENTS ══ -->
<div class="grid grid-cols-1 lg:grid-cols-2 gap-4 mb-4">
    <div class="bg-white rounded-xl shadow-sm overflow-hidden">
        <div class="db-section-hdr-emerald flex items-center gap-2">
            <i class="ri-capsule-fill text-white/80"></i>
            <span class="font-bold">Pharmacy Revenue vs Other Services</span>
        </div>
        <div class="p-4 flex gap-4 items-center">
            <div style="width:160px;flex-shrink:0"><canvas id="dbMedPie" height="160"></canvas></div>
            <div id="dbMedLegend" class="flex-1 text-sm"></div>
        </div>
    </div>
    <div class="bg-white rounded-xl shadow-sm overflow-hidden">
        <div class="db-section-hdr flex items-center gap-2">
            <i class="ri-trophy-line text-white/80"></i>
            <span class="font-bold">Top 5 Departments Comparison</span>
            <span class="text-xs opacity-70">Last 7 days · direct revenue</span>
        </div>
        <div class="p-4"><canvas id="dbTop5" height="175"></canvas></div>
    </div>
</div>

<!-- ══ SECTION 4B: MEDICATION REVENUE BY DEPARTMENT ══ -->
<div class="bg-white rounded-xl shadow-sm overflow-hidden mb-4">
    <div class="db-section-hdr-emerald flex items-center gap-2">
        <i class="ri-capsule-fill text-white/80"></i>
        <span class="font-bold">Medication Revenue by Department</span>
        <span class="text-xs opacity-70 ml-2">Every source of medication revenue, listed separately · refunds excluded</span>
    </div>
    <div class="p-4">
        <p class="text-xs text-gray-400 mb-3">
            <span class="inline-block w-2.5 h-2.5 rounded-full bg-emerald-500 mr-1 align-middle"></span>
            <strong class="text-gray-600">Pharmacy</strong> = entire department revenue (Outpatient / Inpatient / Daycare Pharmacy submissions).
            &nbsp;&nbsp;
            <span class="inline-block w-2.5 h-2.5 rounded-full bg-indigo-500 mr-1 align-middle"></span>
            <strong class="text-gray-600">Tagged "دواء"</strong> = only the medication-tagged entries within ICU, BMT, ER, Economic, Surgery, Pediatrics, Inpatient Oncology and Outpatient Clinics submissions.
        </p>
        <div class="overflow-x-auto">
            <table id="dbMedByDeptTable" class="w-full text-sm">
                <thead><tr class="text-xs text-gray-400 font-semibold border-b">
                    <th class="pb-1.5 text-left">Department</th>
                    <th class="pb-1.5 text-left">Source</th>
                    <th class="pb-1.5 text-right">Medication Revenue (EGP)</th>
                    <th class="pb-1.5 text-right">Patients</th>
                    <th class="pb-1.5 text-right">Share of Total Medication</th>
                </tr></thead>
                <tbody><tr><td colspan="5" class="text-center text-gray-400 py-4">Loading…</td></tr></tbody>
            </table>
        </div>
    </div>
</div>

<!-- ══ SECTION 5: REVENUE BY SERVICE CATEGORY ══ -->
<div class="bg-white rounded-xl shadow-sm overflow-hidden mb-4">
    <div class="db-section-hdr-amber flex items-center gap-2">
        <i class="ri-price-tag-3-line text-white/80"></i>
        <span class="font-bold">Revenue by Service Category</span>
        <span class="text-xs opacity-70">Which service types drive the most revenue · direct entries only · refunds excluded</span>
    </div>
    <div class="grid grid-cols-1 lg:grid-cols-5 gap-0">
        <div class="lg:col-span-2 p-4 border-r border-gray-100 flex items-center justify-center">
            <div style="width:220px;height:220px;position:relative;flex-shrink:0">
                <canvas id="dbCatPie"></canvas>
            </div>
        </div>
        <div class="lg:col-span-3 p-4 overflow-y-auto" style="max-height:260px">
            <table id="dbCatTable" class="w-full text-sm">
                <thead><tr class="text-xs text-gray-400 font-semibold border-b">
                    <th class="pb-1.5 text-left">Service Category</th>
                    <th class="pb-1.5 text-right">Revenue (EGP)</th>
                    <th class="pb-1.5 text-right">Patients</th>
                    <th class="pb-1.5 text-right">Share</th>
                </tr></thead>
                <tbody><tr><td colspan="4" class="text-center text-gray-400 py-4">Loading…</td></tr></tbody>
            </table>
        </div>
    </div>
</div>

<!-- ══ SECTION 6: PERIOD STATISTICS ══ -->
<div class="bg-white rounded-xl shadow-sm overflow-hidden mb-4">
    <div class="db-section-hdr-amber flex items-center gap-2">
        <i class="ri-bar-chart-2-line text-white/80"></i>
        <span class="font-bold">Period Statistics</span>
        <span class="text-xs opacity-70">Averages, extremes, and efficiency metrics</span>
    </div>
    <div id="dbStatBar" class="grid grid-cols-2 md:grid-cols-4 gap-3 p-4"></div>
</div>

<!-- ══ SECTION 6: DEPARTMENT CARDS ══ -->
<div class="bg-white rounded-xl shadow-sm overflow-hidden mb-4">
    <div class="db-section-hdr-slate flex justify-between items-center">
        <div class="flex items-center gap-2">
            <i class="ri-building-4-line text-white/80"></i>
            <span class="font-bold">Department Overview</span>
            <span class="text-xs opacity-70">Click any card to expand its full daily breakdown</span>
        </div>
        <span class="text-xs opacity-60 bg-white/10 px-2 py-1 rounded-full">↓ Click to drill down</span>
    </div>
    <div class="p-4">
        <div id="dbDeptCards" class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3">
            <div class="col-span-full text-center text-gray-400 py-4">Loading…</div>
        </div>
    </div>
</div>

<!-- ══ DEEP DIVE PANEL (shown on dept card click) ══ -->
<div id="dbDeep" class="hidden bg-white rounded-xl shadow-sm overflow-hidden mb-4 border-2 border-indigo-400">
    <div class="db-section-hdr flex justify-between items-center">
        <div class="flex items-center gap-2">
            <i class="ri-search-eye-line text-white/80"></i>
            <span id="dbDeepTitle" class="font-bold">Department Detail</span>
        </div>
        <button onclick="window._db.closeDeep()" class="text-white/70 hover:text-white text-xl leading-none px-2">&times; Close</button>
    </div>
    <div id="dbDeepBody" class="p-4"></div>
</div>

<!-- ══ SECTION 7: DAILY BREAKDOWN TABLE ══ -->
<div class="bg-white rounded-xl shadow-sm overflow-hidden">
    <div class="db-section-hdr-slate flex justify-between items-center">
        <div class="flex items-center gap-2">
            <i class="ri-calendar-check-line text-white/80"></i>
            <span class="font-bold">Daily Breakdown</span>
            <span class="text-xs opacity-70">Every day in the period · newest first</span>
        </div>
    </div>
    <div class="overflow-x-auto">
        <table id="dbDayTable" class="w-full text-sm">
            <tbody><tr><td class="text-center text-gray-400 py-6">Loading…</td></tr></tbody>
        </table>
    </div>
</div>`;
        shellReady = true;
        // DISABLED per request: if (state.juneFix.open) renderJuneFixPanel();
    }

    /* ── Treasury summary (totals + final matching outcome ONLY) ──────────────────
     * All matching logic, per-receipt detail and manual settlement live in modules/treasury-matching.js.
     * This panel only displays its final numbers and refreshes whenever a decision is saved there
     * ('treasury-matching-updated'). */
    let treasuryRange = null;
    function renderTreasurySummary(S) {
        const el = document.getElementById('dbTreasury');
        if (!el || !S) return;
        const tile = (label, amount, sub, tone) => `
            <div class="rounded-xl border p-3 bg-${tone}-50 border-${tone}-200">
                <div class="text-xs text-gray-500">${label}</div>
                <div class="text-lg font-bold text-${tone}-700">${fmt(amount)} <span class="text-xs font-normal">EGP</span></div>
                <div class="text-xs text-gray-400">${sub}</div>
            </div>`;
        const pct = S.groups.E.amount > 0 ? (S.matchedTotal.amount / S.groups.E.amount * 100) : 0;
        const cats = (S.addOnByCategory || []).slice(0, 5).map(c =>
            `<div class="flex justify-between text-xs text-gray-600"><span>${c.name}</span><span class="font-medium">${fmt(c.amount)} <span class="text-gray-400">(${c.count})</span></span></div>`).join('');
        el.innerHTML = `
        <div class="grid grid-cols-2 md:grid-cols-4 gap-3 mb-3">
            ${tile('Treasury collected (excl. voided)', S.receipts.amount - S.voided.amount, `${fmt(S.receipts.count - S.voided.count)} receipts`, 'slate')}
            ${tile('Matched to revenue entries', S.matchedTotal.amount, `${fmt(S.matchedTotal.count)} receipts · ${pct.toFixed(1)}% of service receipts`, 'emerald')}
            ${tile('Deposits held in patient ledger', S.deposits.amount, `${fmt(S.deposits.count)} receipts — not revenue`, 'sky')}
            ${tile('To add to revenue', S.addOn.total, 'cash not present in revenue entries', 'rose')}
        </div>
        <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div class="rounded-xl border border-gray-200 p-3">
                <div class="text-xs font-semibold text-gray-600 mb-2">What makes up the amount to add</div>
                <div class="space-y-1 text-xs text-gray-600">
                    <div class="flex justify-between"><span>Direct add-ons (file opening, companion, dressing, films, lab puncture entry)</span><b>${fmt(S.addOn.directAddOn)}</b></div>
                    <div class="flex justify-between"><span>Service receipts with no matching revenue entry</span><b>${fmt(S.addOn.unmatchedServices)}</b></div>
                    <div class="flex justify-between"><span>Unlinked co-payments</span><b>${fmt(S.addOn.copayUnlinked)}</b></div>
                    <div class="flex justify-between"><span>Confirmed manually after review</span><b>${fmt(S.addOn.confirmedManual)}</b></div>
                </div>
            </div>
            <div class="rounded-xl border border-gray-200 p-3">
                <div class="text-xs font-semibold text-gray-600 mb-2">To add — by financial category (top 5)</div>
                <div class="space-y-1">${cats || '<div class="text-xs text-gray-400">Nothing to add</div>'}</div>
            </div>
        </div>
        <p class="text-[11px] text-gray-400 mt-3">${S.pendingReview > 0 ? `<span class="text-rose-600 font-semibold">${fmt(S.pendingReview)} receipt(s) still need review</span> · ` : ''}${fmt(S.reviewed.count)} reviewed manually · period ${S.from} → ${S.to}. Figures update automatically when a decision is saved in Treasury Matching.</p>`;
    }
    async function loadTreasurySummary(from, to) {
        const el = document.getElementById('dbTreasury');
        if (!el) return;
        if (!window.TreasuryMatching) { el.innerHTML = '<div class="text-center text-gray-400 py-4 text-sm">Treasury Matching module is not loaded.</div>'; return; }
        try {
            const S = await window.TreasuryMatching.load(from, to);
            renderTreasurySummary(S);
        } catch (e) {
            console.error('Treasury summary failed', e);
            el.innerHTML = `<div class="text-center text-rose-500 py-4 text-sm">Failed to load treasury totals: ${e.message || e}</div>`;
        }
    }
    // When a decision is saved (or a range reloaded) inside Treasury Matching, refresh the panel for the same period.
    window.addEventListener('treasury-matching-updated', ev => {
        const S = ev.detail;
        if (S && treasuryRange && S.from === treasuryRange.from && S.to === treasuryRange.to) renderTreasurySummary(S);
    });


    /* Separate, permission-gated Treasury Totals view (opens as an overlay; never part of the main dashboard). */
    window.openTreasurySummary = function () {
        if (!window.AccessControl?.canUse(DASHBOARD_MODULE_ID, 'treasury')) {
            window.showToast && window.showToast('You do not have access to Treasury totals.', 'error'); return;
        }
        const r = treasuryRange;
        if (!r) { window.showToast && window.showToast('Load the dashboard first.', 'error'); return; }
        document.getElementById('dbTreasuryOverlay')?.remove();
        const ov = document.createElement('div');
        ov.id = 'dbTreasuryOverlay';
        ov.className = 'fixed inset-0 z-[9999] bg-black/50 flex items-start justify-center overflow-auto p-4';
        ov.innerHTML = `<div class="bg-white rounded-xl shadow-xl w-full max-w-4xl mt-8 overflow-hidden">
            <div class="db-section-hdr-slate flex items-center gap-2 justify-between flex-wrap">
                <div class="flex items-center gap-2"><i class="ri-bank-line text-white/80"></i>
                    <span class="font-bold">Treasury — Totals &amp; Matching Outcome</span>
                    <span class="text-xs opacity-70 ml-2">${r.from} → ${r.to}</span></div>
                <div class="flex items-center gap-2">
                    <button id="dbTreasuryOpenMod" class="text-xs bg-white/15 hover:bg-white/25 border border-white/30 rounded-full px-3 py-1">Open matching details →</button>
                    <button id="dbTreasuryClose" class="text-white/80 hover:text-white text-lg leading-none px-2">✕</button>
                </div>
            </div>
            <div id="dbTreasury" class="p-4"><div class="text-center text-gray-400 py-4 animate-pulse">Loading treasury totals…</div></div>
        </div>`;
        document.body.appendChild(ov);
        const close = () => ov.remove();
        ov.addEventListener('click', e => { if (e.target === ov) close(); });
        document.getElementById('dbTreasuryClose').onclick = close;
        document.getElementById('dbTreasuryOpenMod').onclick = () => { close(); window._rcmNavigate && window._rcmNavigate('treasurymatching'); };
        loadTreasurySummary(r.from, r.to);
    };

    /* ── KPI tiles ── */
    function renderKPIs(m, wd) {
        const el = document.getElementById('dbKPIs');
        if (!el) return;
        const ti = m.trendPct, ta = Math.abs(ti).toFixed(1);
        const tClass = ti > 0 ? 't-up' : ti < 0 ? 't-dn' : 't-nt';
        const tIcon  = ti > 0 ? '↑' : ti < 0 ? '↓' : '→';

        const tiles = [
            { icon: 'ri-money-dollar-circle-fill', bg: 'from-indigo-500 to-indigo-700',
              val: fmt(m.totalRevenue), unit: `EGP ${wdTag(m.totalRevenue, wd)}`, label: 'Total Direct Revenue' },
            { icon: 'ri-user-heart-fill', bg: 'from-emerald-500 to-emerald-700',
              val: m.totalPatients.toLocaleString('en-US'), unit: `patients ${wdTag(m.totalPatients, wd)}`, label: 'Unique Patients (all types)' },
            { icon: 'ri-building-4-fill', bg: 'from-violet-500 to-violet-700',
              val: m.activeDepts.toLocaleString('en-US'), unit: 'active', label: 'Active Departments' },
            { icon: 'ri-capsule-fill', bg: 'from-teal-500 to-teal-700',
              val: m.medPct.toFixed(1) + '%', unit: `${fmt(m.medRevenue)} EGP ${wdTag(m.medRevenue, wd)}`, label: 'Pharmacy Revenue Share' },
            { icon: 'ri-calendar-2-fill', bg: 'from-amber-500 to-amber-700',
              val: fmt(m.todayRevenue), unit: m.todayPatients.toLocaleString('en-US') + ' patients today', label: "Today's Revenue (EGP)" },
            { icon: 'ri-line-chart-fill', bg: 'from-slate-600 to-slate-800',
              val: `<span class="${tClass}">${tIcon} ${ta}%</span>`, unit: 'first vs second half', label: 'Period Trend' },
            { icon: 'ri-refund-2-line', bg: m.refundedCount > 0 ? 'from-rose-500 to-rose-700' : 'from-gray-400 to-gray-600',
              val: m.refundedCount.toLocaleString('en-US'), unit: `${fmt(m.refundedValue)} EGP excluded ${wdTag(m.refundedValue, wd)}`, label: 'Refunded Entries' },
        ];

        el.innerHTML = tiles.map(t => `
            <div class="db-kpi bg-gradient-to-br ${t.bg} text-white rounded-xl p-4 shadow-sm">
                <i class="${t.icon} text-2xl opacity-70 block mb-2"></i>
                <div class="text-xl font-bold leading-tight">${t.val}</div>
                <div class="text-xs opacity-60 mt-0.5">${t.unit}</div>
                <div class="text-xs opacity-80 mt-2 font-medium">${t.label}</div>
            </div>`).join('');
    }

    /* ── Stats bar ── */
    function renderStatBar(m) {
        const el = document.getElementById('dbStatBar');
        if (!el) return;
        const items = [
            { icon: 'ri-bar-chart-2-line', color: 'indigo',
              label: 'Avg. Daily Revenue', val: fmt(m.avgDaily) + ' EGP' },
            { icon: 'ri-scales-3-line', color: 'violet',
              label: 'Daily Std. Deviation', val: fmt(m.stdDaily) + ' EGP' },
            { icon: 'ri-trophy-line', color: 'amber',
              label: 'Best Revenue Day',
              val: m.bestDay ? (fmtDateFull(m.bestDay.date) + ' · ' + fmt(m.bestDay.revenue) + ' EGP') : '—' },
            { icon: 'ri-user-star-line', color: 'emerald',
              label: 'Revenue per Patient', val: fmt(m.revPerPat) + ' EGP' },
        ];
        el.innerHTML = items.map(i => `
            <div class="bg-gray-50 rounded-xl p-3 flex items-center gap-3 border border-gray-100">
                <div class="w-9 h-9 rounded-lg bg-${i.color}-100 flex items-center justify-center flex-shrink-0">
                    <i class="${i.icon} text-${i.color}-600 text-lg"></i>
                </div>
                <div>
                    <div class="text-xs text-gray-500">${i.label}</div>
                    <div class="font-bold text-gray-800 text-sm mt-0.5">${i.val}</div>
                </div>
            </div>`).join('');
    }

    /* ── Chart helpers ── */
    function destroyCharts() {
        Object.values(charts).forEach(c => { try { c.destroy(); } catch (e) {} });
        charts = {};
    }

    function safeCanvas(id) { return document.getElementById(id); }

    function initCharts(m) {
        destroyCharts();

        /* ① Horizontal bar — Revenue by Dept */
        const c1 = safeCanvas('dbRevByDept');
        if (c1) {
            const top = m.deptList.slice(0, 14);
            charts.revByDept = new Chart(c1, {
                type: 'bar',
                data: {
                    labels: top.map(d => d.name),
                    datasets: [{ label: 'Direct Revenue (EGP)', data: top.map(d => d.revenue),
                        backgroundColor: top.map(d => d.isMed ? '#10b981' : '#6366f1'),
                        borderRadius: 5, borderSkipped: false }]
                },
                options: {
                    indexAxis: 'y', responsive: true,
                    plugins: {
                        legend: { display: false },
                        tooltip: { callbacks: { label: ctx => '  ' + ctx.parsed.x.toLocaleString('en-US') + ' EGP' } }
                    },
                    scales: {
                        x: { ticks: { callback: v => v >= 1000 ? (v / 1000).toFixed(0) + 'k' : v } },
                        y: { ticks: { font: { size: 11 } } }
                    }
                }
            });
        }

        /* ② Doughnut — Patient distribution */
        const c2 = safeCanvas('dbPatDist');
        if (c2) {
            const top = m.deptList.filter(d => d.patients > 0).slice(0, 12);
            charts.patDist = new Chart(c2, {
                type: 'doughnut',
                data: {
                    labels: top.map(d => d.name),
                    datasets: [{ data: top.map(d => d.patients),
                        backgroundColor: top.map((_, i) => deptColor(i)), borderWidth: 2 }]
                },
                options: {
                    responsive: true, cutout: '55%',
                    plugins: { legend: { position: 'right', labels: { font: { size: 10 }, boxWidth: 11, padding: 8 } } }
                }
            });
        }

        /* ③ Area — Daily trend */
        const c3 = safeCanvas('dbTrend');
        if (c3 && m.dayList.length) {
            const isRev = state.trendMetric === 'revenue';
            charts.trend = new Chart(c3, {
                type: 'line',
                data: {
                    labels: m.dayList.map(d => fmtDate(d.date)),
                    datasets: [{
                        label: isRev ? 'Revenue (EGP)' : 'Patient Count',
                        data: m.dayList.map(d => isRev ? d.revenue : d.patients),
                        borderColor: '#6366f1', backgroundColor: 'rgba(99,102,241,.08)',
                        fill: true, tension: 0.4, pointRadius: m.dayList.length > 20 ? 2 : 4,
                        borderWidth: 2, pointHoverRadius: 6
                    }]
                },
                options: {
                    responsive: true,
                    plugins: {
                        legend: { display: false },
                        tooltip: { callbacks: {
                            label: ctx => isRev
                                ? '  ' + ctx.parsed.y.toLocaleString('en-US') + ' EGP'
                                : '  ' + ctx.parsed.y.toLocaleString('en-US') + ' patients'
                        }}
                    },
                    scales: {
                        y: { ticks: { callback: v => isRev ? (v >= 1000 ? (v / 1000).toFixed(0) + 'k' : v) : v } }
                    }
                }
            });
        }

        /* ④ Doughnut — Medication vs others */
        const c4 = safeCanvas('dbMedPie');
        if (c4) {
            const otherRev = m.totalRevenue - m.medRevenue;
            charts.med = new Chart(c4, {
                type: 'doughnut',
                data: {
                    labels: ['Medication Revenue', 'Other Services'],
                    datasets: [{ data: [m.medRevenue, otherRev],
                        backgroundColor: ['#10b981', '#6366f1'], borderWidth: 3 }]
                },
                options: { responsive: true, cutout: '62%', plugins: { legend: { display: false } } }
            });
            const leg = document.getElementById('dbMedLegend');
            if (leg) {
                const medDeptNames = m.deptList.filter(d => d.isMed && d.revenue > 0)
                    .map(d => `<span class="text-xs text-gray-500 block">${d.name}: ${fmt(d.revenue)} EGP</span>`).join('');
                leg.innerHTML = `
                    <div class="space-y-4">
                        <div>
                            <div class="flex items-center gap-2 mb-1">
                                <span class="w-3 h-3 rounded-sm bg-emerald-500 flex-shrink-0"></span>
                                <span class="font-semibold text-gray-700 text-sm">Medication Revenue</span>
                            </div>
                            <div class="text-xl font-bold text-emerald-600">${fmt(m.medRevenue)} <span class="text-sm font-normal">EGP</span></div>
                            <div class="text-xs text-gray-400">${m.medPct.toFixed(1)}% of total revenue</div>
                            <div class="mt-2 text-xs text-gray-500">
                                <div>Pharmacy departments: <strong class="text-gray-700">${fmt(m.medFromPharmacy)} EGP</strong></div>
                                <div>Tagged "دواء" in ICU/ER/Surgery/etc: <strong class="text-gray-700">${fmt(m.medFromServiceType)} EGP</strong></div>
                            </div>
                            <div class="mt-1">${medDeptNames || '<span class="text-xs text-gray-400">No pharmacy-dept data</span>'}</div>
                        </div>
                        <div>
                            <div class="flex items-center gap-2 mb-1">
                                <span class="w-3 h-3 rounded-sm bg-indigo-500 flex-shrink-0"></span>
                                <span class="font-semibold text-gray-700 text-sm">Other Services</span>
                            </div>
                            <div class="text-xl font-bold text-indigo-600">${fmt(otherRev)} <span class="text-sm font-normal">EGP</span></div>
                            <div class="text-xs text-gray-400">${(100 - m.medPct).toFixed(1)}% of total revenue</div>
                        </div>
                    </div>`;
            }
        }

        /* ⑤ Grouped bar — Top 5 depts last 7 days */
        const c5 = safeCanvas('dbTop5');
        if (c5 && m.dayList.length) {
            const top5  = m.deptList.filter(d => d.revenue > 0).slice(0, 5);
            const last7 = m.dayList.slice(-7);
            charts.top5 = new Chart(c5, {
                type: 'bar',
                data: {
                    labels: last7.map(d => fmtDate(d.date)),
                    datasets: top5.map((dept, i) => ({
                        label: dept.name.length > 10 ? dept.name.slice(0, 10) + '…' : dept.name,
                        data: last7.map(d => dept.dailyRev[d.date] || 0),
                        backgroundColor: deptColor(i), borderRadius: 3,
                    }))
                },
                options: {
                    responsive: true,
                    plugins: { legend: { position: 'top', labels: { font: { size: 10 }, boxWidth: 10, padding: 6 } } },
                    scales: { y: { ticks: { callback: v => v >= 1000 ? (v / 1000).toFixed(0) + 'k' : v } } }
                }
            });
        }
    }

    /* ── Category chart + table ── */
    function renderCatSection(m, wd) {
        /* Pie chart — matches the style of the patient-distribution doughnut */
        const c6 = safeCanvas('dbCatPie');
        if (c6 && m.catList.length) {
            if (charts.cat) { try { charts.cat.destroy(); } catch (e) {} }
            const top = m.catList.slice(0, 12);
            const totalRev = top.reduce((s, c) => s + c.revenue, 0);
            charts.cat = new Chart(c6, {
                type: 'doughnut',
                data: {
                    labels: top.map(c => c.name),
                    datasets: [{ data: top.map(c => c.revenue),
                        backgroundColor: top.map((_, i) => PALETTE[i % PALETTE.length]),
                        borderWidth: 2 }]
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,   /* canvas fills its 220×220 wrapper exactly */
                    cutout: '60%',
                    plugins: {
                        legend: { display: false },   /* table beside it shows all names */
                        tooltip: {
                            displayColors: true,
                            padding: 10,
                            callbacks: {
                                title: ctx => ctx[0]?.label || '',
                                label: ctx => {
                                    const pct = totalRev > 0 ? ((ctx.parsed / totalRev) * 100).toFixed(1) : '0.0';
                                    return `  ${ctx.parsed.toLocaleString('en-US')} EGP  (${pct}%)`;
                                }
                            }
                        }
                    }
                }
            });
        }

        /* Table */
        const tbl = document.getElementById('dbCatTable');
        if (!tbl) return;
        if (!m.catList.length) {
            tbl.querySelector('tbody').innerHTML = '<tr><td colspan="4" class="text-center text-gray-400 py-4">No category data</td></tr>';
            return;
        }
        const cashChildrenHtml = (c) => {
            if (c.name !== CASH_PARENT_LABEL || !m.cashSplit || !m.cashSplit.parts.some(p => p.revenue)) return '';
            const cs = m.cashSplit;
            const grp = cs.groupRevenue || 0;
            const head = `
            <tr class="border-b border-gray-50 bg-amber-50/60">
                <td colspan="4" class="py-1 px-2 pl-8 text-[11px] text-amber-700">
                    Sub-categories total: <strong>${fmt(grp)} EGP</strong> — click a sub-category to see each department's share.
                </td>
            </tr>`;
            return head + cs.parts.map(p => {
                const ofParent = grp > 0 ? (p.revenue / grp * 100) : 0;
                const ofTotal  = m.totalRevenue > 0 ? (p.revenue / m.totalRevenue * 100) : 0;
                const warn = (p.kind === 'economy' && p.defaultCount > 0)
                    ? `<span class="text-[10px] text-amber-600 block" title="No other financial category was found for these patients, so they were counted here by the default rule.">⚠ ${p.defaultCount} entr${p.defaultCount === 1 ? 'y' : 'ies'} (${fmt(p.defaultRevenue)} EGP) counted by default — patient category not found</span>` : '';
                const pmiNote = (p.kind === 'pmi' && p.revenue - p.cashRevenue > 0)
                    ? `<span class="text-[10px] text-gray-400 block">incl. ${fmt(p.revenue - p.cashRevenue)} EGP from corporate categories that also appear on their own rows above</span>` : '';
                const deptRows = (p.depts || []).map(d => `
                        <tr><td class="py-0.5 pr-3 text-gray-600">${d.name}</td>
                            <td class="py-0.5 pr-3 text-right font-semibold text-indigo-600">${fmt(d.revenue)}</td>
                            <td class="py-0.5 pr-3 text-right text-gray-500">${d.patients.toLocaleString('en-US')} pts</td>
                            <td class="py-0.5 text-right text-gray-500">${d.share.toFixed(1)}%</td></tr>`).join('');
                return `
            <tr class="db-sparkrow border-b border-gray-50 bg-amber-50/40 cursor-pointer" title="${p.hint}"
                onclick="var n=this.nextElementSibling;if(n)n.classList.toggle('hidden');">
                <td class="py-1.5 px-2 pl-8 text-xs text-gray-600">
                    <span class="text-gray-400 mr-1">▸</span>${p.label}${warn}${pmiNote}
                </td>
                <td class="py-1.5 px-2 text-xs font-semibold text-indigo-600 text-right">${fmt(p.revenue)} ${wdTag(p.revenue, wd)}</td>
                <td class="py-1.5 px-2 text-xs text-gray-500 text-right">${p.patients.toLocaleString('en-US')} ${wdTag(p.patients, wd)}</td>
                <td class="py-1.5 px-2 text-right text-[11px] text-gray-500">${ofParent.toFixed(1)}% of group<br><span class="text-gray-400">${ofTotal.toFixed(1)}% of total</span></td>
            </tr>
            <tr class="hidden bg-white border-b border-gray-100">
                <td colspan="4" class="py-2 px-2 pl-12">
                    <div class="text-[10px] uppercase tracking-wide text-gray-400 mb-1">Share by department</div>
                    <table class="text-[11px]"><tbody>${deptRows || '<tr><td class="text-gray-400">No entries</td></tr>'}</tbody></table>
                </td>
            </tr>`;
            }).join('');
        };
        const rows = m.catList.map((c, i) => {
            const share = m.totalRevenue > 0 ? (c.revenue / m.totalRevenue * 100) : 0;
            const color = PALETTE[i % PALETTE.length];
            return `
            <tr class="db-sparkrow border-b border-gray-50">
                <td class="py-2 px-2 text-sm text-gray-700 flex items-center gap-2">
                    <span class="w-2.5 h-2.5 rounded-full flex-shrink-0" style="background:${color}"></span>
                    ${c.name}
                </td>
                <td class="py-2 px-2 text-sm font-bold text-indigo-700 text-right">${fmt(c.revenue)} ${wdTag(c.revenue, wd)}</td>
                <td class="py-2 px-2 text-sm text-gray-500 text-right">${c.patients.toLocaleString('en-US')} ${wdTag(c.patients, wd)}</td>
                <td class="py-2 px-2 text-right">
                    <div class="flex items-center justify-end gap-1">
                        <div class="w-16 bg-gray-100 rounded-full h-1.5">
                            <div class="h-1.5 rounded-full" style="width:${share.toFixed(0)}%;background:${color}"></div>
                        </div>
                        <span class="text-xs text-gray-500">${share.toFixed(1)}%</span>
                    </div>
                </td>
            </tr>${cashChildrenHtml(c)}`;
        }).join('');
        tbl.querySelector('tbody').innerHTML = rows;
    }

    /* ── Medication-by-department table ── */
    function renderMedByDeptTable(m, wd) {
        const tbl = document.getElementById('dbMedByDeptTable');
        if (!tbl) return;
        const list = m.medByDept || [];
        if (!list.length || m.medByDeptTotal <= 0) {
            tbl.querySelector('tbody').innerHTML = '<tr><td colspan="5" class="text-center text-gray-400 py-4">No medication data for this period</td></tr>';
            return;
        }
        const rows = list.map(d => {
            const share = m.medByDeptTotal > 0 ? (d.revenue / m.medByDeptTotal * 100) : 0;
            const badge = d.source === 'pharmacy'
                ? '<span class="text-xs font-medium bg-emerald-100 text-emerald-700 px-2 py-0.5 rounded-full">Pharmacy</span>'
                : '<span class="text-xs font-medium bg-indigo-100 text-indigo-700 px-2 py-0.5 rounded-full">Tagged "دواء"</span>';
            return `
            <tr class="db-sparkrow border-b border-gray-50">
                <td class="py-2 px-2 text-sm text-gray-700">${d.name}</td>
                <td class="py-2 px-2">${badge}</td>
                <td class="py-2 px-2 text-sm font-bold text-emerald-700 text-right">${fmt(d.revenue)} ${wdTag(d.revenue, wd)}</td>
                <td class="py-2 px-2 text-sm text-gray-500 text-right">${d.patients.toLocaleString('en-US')}</td>
                <td class="py-2 px-2 text-right">
                    <div class="flex items-center justify-end gap-1">
                        <div class="w-16 bg-gray-100 rounded-full h-1.5">
                            <div class="h-1.5 rounded-full bg-emerald-500" style="width:${share.toFixed(0)}%"></div>
                        </div>
                        <span class="text-xs text-gray-500">${share.toFixed(1)}%</span>
                    </div>
                </td>
            </tr>`;
        }).join('');

        const totalRow = `
            <tr class="border-t-2 border-gray-200">
                <td class="py-2 px-2 text-sm font-bold text-gray-800">Total Medication Revenue</td>
                <td class="py-2 px-2"></td>
                <td class="py-2 px-2 text-sm font-bold text-emerald-800 text-right">${fmt(m.medByDeptTotal)}</td>
                <td class="py-2 px-2"></td>
                <td class="py-2 px-2 text-sm font-bold text-gray-600 text-right">100%</td>
            </tr>`;

        tbl.querySelector('tbody').innerHTML = rows + totalRow;
    }

    /* ── Department cards ── */
    /* Per-department outlier note + "show excluding outliers" button (cards & deep dive). */
    function outlierMonthsText(o) {
        return Object.keys(o.months).sort().map(mo => `${mo}${o.months[mo].count > 1 ? ' ×' + o.months[mo].count : ''}`).join(', ');
    }
    function deptOutlierHtml(m, dept) {
        const o = m.outliers && m.outliers.byDeptId[dept.id];
        if (!o || !m.ex) return '';
        const exD = m.ex.deptList.find(d => d.id === dept.id);
        const exRev  = exD ? (dept.isEconomy ? exD.economyBreakdownTotal : exD.revenue) : 0;
        const baseRev = dept.isEconomy ? (dept.economyBreakdownTotal || 0) : dept.revenue;
        const exPats = exD ? exD.patients : 0;
        const uid = 'ol-' + dept.id;
        return `
        <div class="text-xs text-red-700 bg-red-50 border border-red-200 rounded px-1.5 py-1 mb-2" onclick="event.stopPropagation()">
            ⚠ ${o.count} outlier${o.count > 1 ? 's' : ''} in ${outlierMonthsText(o)} worth ${fmt(o.value)} EGP
            <button onclick="event.stopPropagation(); window._db.toggleEl('${uid}')"
                    class="ml-1 underline text-red-600 hover:text-red-800">excl. outliers</button>
            <div id="${uid}" class="hidden mt-1 text-gray-700">
                Excluding them: <strong>${fmt(exRev)}</strong> EGP (was ${fmt(baseRev)}) · ${exPats.toLocaleString('en-US')} patients (was ${dept.patients.toLocaleString('en-US')})
            </div>
        </div>`;
    }
    function renderOutlierBanner(m) {
        let el = document.getElementById('dbOutlierBanner');
        const cards = document.getElementById('dbDeptCards');
        if (!el && cards) {
            el = document.createElement('div');
            el.id = 'dbOutlierBanner';
            cards.insertAdjacentElement('beforebegin', el);
        }
        if (!el) return;
        if (!m.outliers || !m.outliers.count || !m.ex) { el.innerHTML = ''; return; }
        const exPats = m.ex.totalPatients;
        el.innerHTML = `
        <div class="mb-3 p-3 rounded-xl border border-red-200 bg-red-50 text-sm text-red-800">
            <div class="font-semibold">⚠ ${m.outliers.count} outlier entr${m.outliers.count > 1 ? 'ies' : 'y'} (single entry &gt; ${fmt(OUTLIER_THRESHOLD)} EGP, bone-marrow excluded) worth ${fmt(m.outliers.value)} EGP
                in ${m.outliers.byDept.length} department${m.outliers.byDept.length > 1 ? 's' : ''}:
                ${m.outliers.byDept.map(o => `${o.name} (${o.count} · ${fmt(o.value)})`).join(' — ')}
                <button onclick="window._db.toggleEl('dbOutlierExcl')" class="ml-2 px-2 py-0.5 rounded bg-red-600 text-white text-xs hover:bg-red-700">Show totals excluding outliers</button>
            </div>
            <div id="dbOutlierExcl" class="hidden mt-2 text-gray-800">
                Excluding outliers: total revenue <strong>${fmt(m.ex.totalRevenue)}</strong> EGP (was ${fmt(m.totalRevenue)}) ·
                patients <strong>${exPats.toLocaleString('en-US')}</strong> (was ${m.totalPatients.toLocaleString('en-US')}) ·
                visits <strong>${m.ex.totalVisits.toLocaleString('en-US')}</strong> (was ${m.totalVisits.toLocaleString('en-US')})
            </div>
        </div>`;
    }
    function deptEndoHtml(dept) {
        // الجراحات department: show surgery and endoscopy side by side (revenue + unique patients each).
        // The العمليات (id 9) department has no kinds and is never mixed with these numbers.
        const k = dept.kinds;
        if (!k) return '';
        const row = (label, o) => `<div><span class="font-semibold">${label}</span>: ${fmt(o.value)} EGP · ${o.patients.toLocaleString('en-US')} unique patient${o.patients === 1 ? '' : 's'} · ${(o.visits || 0).toLocaleString('en-US')} visit${o.visits === 1 ? '' : 's'}</div>`;
        return `<div class="text-xs text-violet-700 bg-violet-50 border border-violet-200 rounded px-1.5 py-1 mb-2">
            ${row('🔪 Surgery (جراحه)', k.surgery)}
            ${row('🔬 Endoscopy (مناظير)', k.endoscopy)}
            ${(k.untagged && (k.untagged.value > 0 || k.untagged.patients > 0)) ? row('Untagged (older entries)', k.untagged) : ''}
        </div>`;
    }
    function patientsLabel(dept) { return dept.isSatellite ? 'patients (1 per entry)' : 'unique patients'; }

    function renderDeptCards(m, wd) {
        const el = document.getElementById('dbDeptCards');
        if (!el) return;
        const list = m.deptList.filter(d => d.revenue > 0 || d.patients > 0 || d.economyContribution > 0);
        if (!list.length) {
            el.innerHTML = '<div class="col-span-full text-center text-gray-400 py-6">No data in this period</div>';
            return;
        }
        el.innerHTML = list.map((dept, idx) => {
            const days  = Object.keys(dept.dailyRev).sort();
            const last  = days.length >= 1 ? (dept.dailyRev[days[days.length - 1]] || 0) : 0;
            const prev  = days.length >= 2 ? (dept.dailyRev[days[days.length - 2]] || 0) : null;
            const chg   = (prev !== null && prev > 0) ? ((last - prev) / prev * 100) : null;
            const tIcon = chg === null ? '—' : chg > 0 ? '↑' : chg < 0 ? '↓' : '→';
            const tCls  = chg === null ? 't-nt' : chg > 0 ? 't-up' : chg < 0 ? 't-dn' : 't-nt';
            const bar   = dept.revenue > 0 && m.totalRevenue > 0
                ? Math.round((dept.revenue / m.totalRevenue) * 100) : 0;
            const color = deptColor(idx);
            const active = state.deepDeptId === dept.id;

            // ── The Economy department itself: it no longer shows a plain
            // total (that money now lives inside each real department's
            // card above) — instead it shows the SAME overall total,
            // broken down by which department actually delivered it.
            if (dept.isEconomy) {
                const rows = (dept.economyBreakdown || []).slice(0, 5);
                const more = (dept.economyBreakdown || []).length - rows.length;
                return `
                <div class="db-dept-card bg-sky-50 border border-sky-200 rounded-xl p-3 ${active ? 'dd-active' : ''}"
                     onclick="window._db.openDeep(${dept.id})">
                    <span class="absolute top-2 left-2 text-xs bg-sky-100 text-sky-700 px-1.5 rounded-full">Breakdown</span>
                    <div class="font-semibold text-gray-800 text-sm leading-tight mb-1 pr-1" style="min-height:2.5rem">
                        ${dept.name}
                    </div>
                    <div class="text-lg font-bold text-gray-900 mb-1">${fmt(dept.economyBreakdownTotal || 0)} ${wdTag(dept.economyBreakdownTotal, wd)}</div>
                    <div class="text-xs text-gray-400 mb-2">EGP total — already counted inside the departments below, shown here only as a breakdown</div>
                    <div class="space-y-0.5">
                        ${rows.map(r => `
                        <div class="flex justify-between text-xs text-gray-600">
                            <span>${r.name}</span><span class="font-medium">${fmt(r.value)}</span>
                        </div>`).join('')}
                        ${more > 0 ? `<div class="text-xs text-gray-400">+ ${more} more — see full breakdown below</div>` : ''}
                    </div>
                    ${deptOutlierHtml(m, dept)}
                    <div class="text-xs text-indigo-400 mt-2">click for full breakdown by department &amp; category ↓</div>
                </div>`;
            }

            return `
            <div class="db-dept-card bg-gray-50 rounded-xl p-3 ${active ? 'dd-active' : ''}"
                 onclick="window._db.openDeep(${dept.id})">
                ${dept.isMed ? '<span class="absolute top-2 left-2 text-xs bg-emerald-100 text-emerald-700 px-1.5 rounded-full">Pharmacy</span>' : ''}
                <div class="font-semibold text-gray-800 text-sm leading-tight mb-1 pr-1" style="min-height:2.5rem">
                    ${dept.name}
                </div>
                <div class="flex justify-between items-center mb-2">
                    <div class="text-lg font-bold text-gray-900">${fmt(dept.revenue)} ${wdTag(dept.revenue, wd)}</div>
                    <span class="${tCls} font-bold text-sm">${tIcon}${chg !== null ? Math.abs(chg).toFixed(0) + '%' : ''}</span>
                </div>
                <div class="text-xs text-gray-400 mb-2">EGP total · ${dept.patients.toLocaleString('en-US')} ${patientsLabel(dept)} ${wdTag(dept.patients, wd)} · ${(dept.visits || 0).toLocaleString('en-US')} visits</div>
                ${deptEndoHtml(dept)}
                ${deptOutlierHtml(m, dept)}
                ${dept.economyContribution > 0 ? `
                <div class="text-xs text-sky-700 bg-sky-50 border border-sky-200 rounded px-1.5 py-0.5 mb-2 inline-block">
                    📍 includes ${fmt(dept.economyContribution)} EGP via Economy (${dept.economyContribPatients} patients)
                </div>` : ''}
                ${ADMISSIONS_DEPT_KEYS[dept.name] ? `
                <button onclick="event.stopPropagation(); window._adm && window._adm.open('${ADMISSIONS_DEPT_KEYS[dept.name]}')"
                        class="text-xs text-indigo-600 bg-indigo-50 border border-indigo-200 rounded px-1.5 py-0.5 mb-2 inline-flex items-center gap-1 hover:bg-indigo-100">
                    <i class="ri-hotel-bed-line"></i> Check in / out
                </button>` : ''}
                <div class="w-full bg-gray-200 rounded-full h-1.5">
                    <div class="h-1.5 rounded-full" style="width:${bar}%;background:${color}"></div>
                </div>
                <div class="text-xs text-gray-400 mt-1">${bar}% of total · <span class="text-indigo-400">click to expand ↓</span></div>
            </div>`;
        }).join('');
    }

    /* ── Deep dive (expanded dept panel) ── */
    function renderDeepDive(deptId, m, wd) {
        _renderDeepDiveCore(deptId, m, wd);
        const body = document.getElementById('dbDeepBody');
        const dept = m.deptList.find(d => d.id === deptId);
        if (!body || !dept || document.getElementById('dbDeep')?.classList.contains('hidden')) return;
        const o = m.outliers && m.outliers.byDeptId[deptId];
        const extra = deptEndoHtml(dept) + (o ? `
            <div class="mb-3">${deptOutlierHtml(m, dept)}
                <div class="text-xs text-gray-500">${o.entries.map(x => `${fmtDate(x.date)}: ${fmt(x.value)} EGP`).join(' · ')}</div>
            </div>` : '');
        if (extra.trim()) body.insertAdjacentHTML('afterbegin', `<div class="mb-3">${extra}</div>`);
    }
    function _renderDeepDiveCore(deptId, m, wd) {
        const panel = document.getElementById('dbDeep');
        const title = document.getElementById('dbDeepTitle');
        const body  = document.getElementById('dbDeepBody');
        if (!panel || !body) return;
        const dept = m.deptList.find(d => d.id === deptId);
        if (!dept) { panel.classList.add('hidden'); return; }
        panel.classList.remove('hidden');
        title.textContent = '🔍 Department Detail: ' + dept.name;

        const days   = Object.keys(dept.dailyRev).sort();
        const revArr = days.map(d => dept.dailyRev[d] || 0);
        const patArr = days.map(d => dept.dailyPats[d] || 0);
        const avgR   = revArr.length ? revArr.reduce((a, b) => a + b, 0) / revArr.length : 0;
        const maxR   = revArr.length ? Math.max(...revArr) : 0;
        const minR   = revArr.filter(v => v > 0).length ? Math.min(...revArr.filter(v => v > 0)) : 0;
        const maxIdx = revArr.indexOf(maxR);
        const minIdx = revArr.indexOf(minR);
        const bestDayDate  = days[maxIdx] || null;
        const worstDayDate = days[minIdx] || null;
        const totalDays    = days.length;
        const activeDays   = revArr.filter(v => v > 0).length;
        const revPerPat    = dept.patients > 0 ? Math.round(dept.revenue / dept.patients) : 0;
        const stdD         = stdDev(revArr.filter(v => v > 0));

        /* Day-by-day rows, newest first */
        const rows = [...days].reverse().map((date, ri) => {
            const fwdIdx = days.length - 1 - ri;
            const rev  = dept.dailyRev[date] || 0;
            const pats = dept.dailyPats[date] || 0;
            const prev = fwdIdx > 0 ? (dept.dailyRev[days[fwdIdx - 1]] || 0) : null;
            let chgCell = '<td class="py-2 px-3 text-center text-gray-300">—</td>';
            if (prev !== null && prev > 0) {
                const pct = ((rev - prev) / prev * 100);
                const cls = pct > 0 ? 't-up' : pct < 0 ? 't-dn' : 't-nt';
                const ico = pct > 0 ? '↑' : pct < 0 ? '↓' : '→';
                chgCell = `<td class="py-2 px-3 text-center ${cls} font-semibold text-xs">${ico} ${Math.abs(pct).toFixed(1)}%</td>`;
            }
            const rpat = pats > 0 ? Math.round(rev / pats) : 0;
            const isBest  = date === bestDayDate;
            const isWorst = date === worstDayDate && rev > 0;
            const badge = isBest
                ? '<span class="db-day-badge bg-amber-100 text-amber-700 ml-1">Best</span>'
                : isWorst
                    ? '<span class="db-day-badge bg-red-100 text-red-600 ml-1">Lowest</span>'
                    : '';
            return `
            <tr class="db-sparkrow border-b border-gray-50 ${isBest ? 'bg-amber-50/50' : isWorst ? 'bg-red-50/30' : ''}">
                <td class="py-2 px-3 text-sm text-gray-600 whitespace-nowrap">${fmtDate(date)} ${badge}</td>
                <td class="py-2 px-3 text-sm font-bold text-indigo-700 whitespace-nowrap">${fmt(rev)} EGP</td>
                <td class="py-2 px-3 text-sm text-emerald-600 text-center">${pats.toLocaleString('en-US')}</td>
                <td class="py-2 px-3 text-xs text-gray-400 text-center">${fmt(rpat)} EGP</td>
                ${chgCell}
            </tr>`;
        }).join('');

        /* ── Economy dept only: FULL by-real-department breakdown table
           (revenue + visits + unique patients), uncapped — this is what was
           missing before (the card preview stops at 5 rows, but clicking it
           used to fall through to the generic day-by-day panel with no
           breakdown at all). ──────────────────────────────────────────── */
        const econDeptTableHtml = dept.isEconomy ? `
        <div class="mb-5">
            <h4 class="text-sm font-semibold text-gray-600 mb-2 flex items-center gap-1">
                <i class="ri-hospital-line text-sky-500"></i>
                Full Breakdown — by Real Department
                <span class="text-xs text-gray-400 font-normal ml-1">(${(dept.economyBreakdown || []).length} departments · all figures already counted inside each department's own card, shown here for reference only)</span>
            </h4>
            <div class="overflow-y-auto border border-gray-100 rounded-lg" style="max-height:320px">
                <table class="w-full text-sm">
                    <thead><tr class="bg-sky-50 text-sky-700 text-xs sticky top-0">
                        <th class="py-1.5 px-3 text-left">Department</th>
                        <th class="py-1.5 px-3 text-right">Revenue (EGP)</th>
                        <th class="py-1.5 px-3 text-center">Visits</th>
                        <th class="py-1.5 px-3 text-center">Unique Patients</th>
                    </tr></thead>
                    <tbody>
                        ${(dept.economyBreakdown || []).map(r => `
                        <tr class="db-sparkrow border-b border-gray-50">
                            <td class="py-2 px-3 text-gray-700">${r.name}</td>
                            <td class="py-2 px-3 text-right font-bold text-sky-700">${fmt(r.value)} ${wdTag(r.value, wd)}</td>
                            <td class="py-2 px-3 text-center text-gray-600">${r.visits.toLocaleString('en-US')} ${wdTag(r.visits, wd)}</td>
                            <td class="py-2 px-3 text-center text-gray-600">${r.patients.toLocaleString('en-US')} ${wdTag(r.patients, wd)}</td>
                        </tr>`).join('') || '<tr><td colspan="4" class="text-center text-gray-400 py-4">No data</td></tr>'}
                    </tbody>
                </table>
            </div>
        </div>` : '';

        /* ── Every department (including Economy itself): breakdown by
           financial category — revenue + visits + unique patients. For a
           normal department this now covers direct entries MERGED with
           economy-attributed money (same dedup rule as the headline
           revenue/patients figures — see buildCatBreakdown), so these rows
           sum to the combined total above the fold, not just direct
           revenue. Fixed 2026-09-17: it silently excluded economy-attributed
           patients/revenue before, which zeroed out categories (chiefly
           'اقتصادي') that are almost exclusively populated via Economy
           attribution — see [[smc-revenue-dashboard]]. ─────────────────── */
        const catBreakdown = dept.catBreakdown || [];
        const catTableHtml = `
        <div class="mb-5">
            <h4 class="text-sm font-semibold text-gray-600 mb-2 flex items-center gap-1">
                <i class="ri-price-tag-3-line text-violet-500"></i>
                Breakdown by Financial Category
                <span class="text-xs text-gray-400 font-normal ml-1">
                    (${dept.isEconomy ? "this department's own entries" : "includes any Economy-attributed amount shown above, merged in by category"})
                </span>
            </h4>
            <div class="overflow-y-auto border border-gray-100 rounded-lg" style="max-height:320px">
                <table class="w-full text-sm">
                    <thead><tr class="bg-violet-50 text-violet-700 text-xs sticky top-0">
                        <th class="py-1.5 px-3 text-left">Financial Category</th>
                        <th class="py-1.5 px-3 text-right">Revenue (EGP)</th>
                        <th class="py-1.5 px-3 text-center">Visits</th>
                        <th class="py-1.5 px-3 text-center">Unique Patients</th>
                    </tr></thead>
                    <tbody>
                        ${catBreakdown.map(c => `
                        <tr class="db-sparkrow border-b border-gray-50">
                            <td class="py-2 px-3 text-gray-700">${c.name}</td>
                            <td class="py-2 px-3 text-right font-bold text-violet-700">${fmt(c.revenue)} ${wdTag(c.revenue, wd)}</td>
                            <td class="py-2 px-3 text-center text-gray-600">${c.visits.toLocaleString('en-US')} ${wdTag(c.visits, wd)}</td>
                            <td class="py-2 px-3 text-center text-gray-600">${c.patients.toLocaleString('en-US')} ${wdTag(c.patients, wd)}</td>
                        </tr>`).join('') || '<tr><td colspan="4" class="text-center text-gray-400 py-4">No category data</td></tr>'}
                    </tbody>
                </table>
            </div>
        </div>`;

        body.innerHTML = `
        <!-- Deep dive KPI row -->
        <div class="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-3 mb-5">
            <div class="db-deep-stat bg-indigo-50 border border-indigo-100">
                <div class="text-lg font-bold text-indigo-700">${fmt(dept.revenue)} ${wdTag(dept.revenue, wd)}</div>
                <div class="text-xs text-gray-500 mt-0.5">Total Revenue (EGP)${dept.economyContribution > 0 ? ' — incl. Economy' : ''}</div>
            </div>
            <div class="db-deep-stat bg-emerald-50 border border-emerald-100">
                <div class="text-lg font-bold text-emerald-700">${dept.patients.toLocaleString('en-US')} ${wdTag(dept.patients, wd)}</div>
                <div class="text-xs text-gray-500 mt-0.5">Unique Patients</div>
            </div>
            <div class="db-deep-stat bg-cyan-50 border border-cyan-100">
                <div class="text-lg font-bold text-cyan-700">${dept.visits.toLocaleString('en-US')} ${wdTag(dept.visits, wd)}</div>
                <div class="text-xs text-gray-500 mt-0.5">Visits (patient × day)</div>
            </div>
            <div class="db-deep-stat bg-amber-50 border border-amber-100">
                <div class="text-lg font-bold text-amber-700">${fmt(avgR)}</div>
                <div class="text-xs text-gray-500 mt-0.5">Avg. Daily Revenue (EGP)</div>
            </div>
            <div class="db-deep-stat bg-violet-50 border border-violet-100">
                <div class="text-sm font-bold text-violet-700">
                    <span class="t-up">↑ ${fmt(maxR)}</span> / <span class="t-dn">↓ ${fmt(minR)}</span>
                </div>
                <div class="text-xs text-gray-500 mt-0.5">Best / Lowest Day (EGP)</div>
            </div>
            <div class="db-deep-stat bg-slate-50 border border-slate-100">
                <div class="text-lg font-bold text-slate-700">${fmt(revPerPat)}</div>
                <div class="text-xs text-gray-500 mt-0.5">Revenue per Patient (EGP)</div>
            </div>
            <div class="db-deep-stat bg-rose-50 border border-rose-100">
                <div class="text-lg font-bold text-rose-700">${activeDays} / ${totalDays}</div>
                <div class="text-xs text-gray-500 mt-0.5">Active Days / Total Days</div>
            </div>
            ${dept.economyContribution > 0 ? `
            <div class="db-deep-stat bg-sky-50 border border-sky-200">
                <div class="text-lg font-bold text-sky-700">${fmt(dept.economyContribution)} ${wdTag(dept.economyContribution, wd)}</div>
                <div class="text-xs text-gray-500 mt-0.5">Of which via Economy — ${dept.economyContribPatients} patients</div>
            </div>
            <div class="db-deep-stat bg-gray-100 border border-gray-200">
                <div class="text-lg font-bold text-gray-700">${fmt(dept.directRevenue)} ${wdTag(dept.directRevenue, wd)}</div>
                <div class="text-xs text-gray-500 mt-0.5">Own Direct Revenue (excl. Economy)</div>
            </div>` : ''}
        </div>
        ${dept.economyContribution > 0 ? `
        <div class="text-xs text-sky-700 bg-sky-50 border border-sky-200 rounded-lg px-3 py-2 mb-4">
            📍 This department's total above already includes <strong>${fmt(dept.economyContribution)} EGP</strong>
            worth of services delivered to <strong>${dept.economyContribPatients}</strong> economy-status patient(s)
            (visits and unique patients above are also merged the same way — by matching patient, never just added) in this period
            (recorded under the "Élite Care" department, but attributed here since this department
            actually provided the service). It is counted <strong>once</strong>, here — the "Élite Care" department's
            own card shows this same money only as an informational breakdown, not as its own total.
        </div>` : ''}

        ${econDeptTableHtml}
        ${catTableHtml}

        <!-- Differential analysis: best vs worst -->
        ${bestDayDate && worstDayDate && bestDayDate !== worstDayDate ? `
        <div class="bg-gradient-to-r from-amber-50 to-red-50 border border-amber-200 rounded-xl p-4 mb-5">
            <p class="text-xs font-bold text-gray-600 uppercase tracking-wide mb-3">
                <i class="ri-analyse-line mr-1"></i> Differential Analysis — Best vs. Lowest Revenue Day
            </p>
            <div class="grid grid-cols-2 gap-4">
                <div class="bg-white rounded-lg p-3 border border-amber-200">
                    <div class="flex items-center gap-2 mb-1">
                        <span class="w-3 h-3 rounded-full bg-amber-400"></span>
                        <span class="text-xs font-semibold text-amber-700">BEST DAY</span>
                    </div>
                    <div class="text-sm font-bold text-gray-800">${fmtDateFull(bestDayDate)}</div>
                    <div class="text-xl font-bold text-amber-600 mt-1">${fmt(maxR)} EGP</div>
                    <div class="text-xs text-gray-400 mt-1">${(dept.dailyPats[bestDayDate] || 0).toLocaleString('en-US')} patients · ${dept.dailyPats[bestDayDate] > 0 ? fmt(Math.round(maxR / dept.dailyPats[bestDayDate])) : '—'} EGP/patient</div>
                </div>
                <div class="bg-white rounded-lg p-3 border border-red-200">
                    <div class="flex items-center gap-2 mb-1">
                        <span class="w-3 h-3 rounded-full bg-red-400"></span>
                        <span class="text-xs font-semibold text-red-600">LOWEST DAY</span>
                    </div>
                    <div class="text-sm font-bold text-gray-800">${fmtDateFull(worstDayDate)}</div>
                    <div class="text-xl font-bold text-red-500 mt-1">${fmt(minR)} EGP</div>
                    <div class="text-xs text-gray-400 mt-1">${(dept.dailyPats[worstDayDate] || 0).toLocaleString('en-US')} patients · ${dept.dailyPats[worstDayDate] > 0 ? fmt(Math.round(minR / dept.dailyPats[worstDayDate])) : '—'} EGP/patient</div>
                </div>
            </div>
            <div class="mt-3 text-xs text-gray-500 bg-white rounded-lg p-2 border border-gray-100">
                📊 Gap: <strong class="text-gray-700">${fmt(maxR - minR)} EGP</strong>
                (${minR > 0 ? ((maxR / minR - 1) * 100).toFixed(0) + 'x higher on best day' : 'lowest day had no revenue'})
                · Std. deviation: <strong>${fmt(stdD)} EGP</strong>
            </div>
        </div>` : ''}

        <!-- Chart + Table side by side -->
        <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div>
                <h4 class="text-sm font-semibold text-gray-600 mb-2 flex items-center gap-1">
                    <i class="ri-line-chart-line text-indigo-500"></i>
                    Daily Revenue &amp; Patient Count Trend
                </h4>
                <canvas id="dbDeepChart" height="180"></canvas>
            </div>
            <div>
                <h4 class="text-sm font-semibold text-gray-600 mb-2 flex items-center gap-1">
                    <i class="ri-calendar-2-line text-indigo-500"></i>
                    Day-by-Day Breakdown
                    <span class="text-xs text-gray-400 font-normal ml-1">(${days.length} days · newest first)</span>
                </h4>
                <div class="overflow-y-auto border border-gray-100 rounded-lg" style="max-height:260px">
                    <table class="w-full text-sm">
                        <thead><tr class="bg-gray-50 text-gray-500 text-xs sticky top-0">
                            <th class="py-1.5 px-3 text-left">Date</th>
                            <th class="py-1.5 px-3 text-right">Revenue</th>
                            <th class="py-1.5 px-3 text-center">Patients</th>
                            <th class="py-1.5 px-3 text-center">EGP/Patient</th>
                            <th class="py-1.5 px-3 text-center">Change</th>
                        </tr></thead>
                        <tbody>${rows || '<tr><td colspan="5" class="text-center text-gray-400 py-4">No data</td></tr>'}</tbody>
                    </table>
                </div>
            </div>
        </div>`;


        /* Deep dive dual-axis chart */
        setTimeout(() => {
            const dc = document.getElementById('dbDeepChart');
            if (!dc) return;
            if (charts.deep) { try { charts.deep.destroy(); } catch (e) {} }
            charts.deep = new Chart(dc, {
                type: 'line',
                data: {
                    labels: days.map(d => fmtDate(d)),
                    datasets: [
                        { label: 'Revenue (EGP)', data: revArr,
                          borderColor: '#6366f1', backgroundColor: 'rgba(99,102,241,.09)',
                          fill: true, tension: 0.4, yAxisID: 'yR', borderWidth: 2, pointRadius: days.length > 20 ? 2 : 4 },
                        { label: 'Patients', data: patArr,
                          borderColor: '#10b981', backgroundColor: 'transparent',
                          borderDash: [5, 3], tension: 0.4, yAxisID: 'yP', borderWidth: 2, pointRadius: days.length > 20 ? 2 : 3 }
                    ]
                },
                options: {
                    responsive: true,
                    plugins: {
                        legend: { labels: { font: { size: 10 }, boxWidth: 10 } },
                        tooltip: { callbacks: {
                            label: ctx => ctx.datasetIndex === 0
                                ? '  ' + ctx.parsed.y.toLocaleString('en-US') + ' EGP'
                                : '  ' + ctx.parsed.y.toLocaleString('en-US') + ' patients'
                        }}
                    },
                    scales: {
                        yR: { type: 'linear', position: 'left',
                              ticks: { callback: v => v >= 1000 ? (v / 1000).toFixed(0) + 'k' : v } },
                        yP: { type: 'linear', position: 'right', grid: { drawOnChartArea: false } }
                    }
                }
            });
        }, 60);

        panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }

    /* ── Daily table ── */
    function renderDayTable(m) {
        const el = document.getElementById('dbDayTable');
        if (!el) return;
        if (!m.dayList.length) {
            el.innerHTML = '<tbody><tr><td class="text-center text-gray-400 py-6">No data for this period</td></tr></tbody>';
            return;
        }
        const reversed = [...m.dayList].reverse();
        const rows = reversed.map((day, i) => {
            const prevDay = reversed[i + 1];
            let chgHtml = '<span class="text-gray-300">—</span>';
            if (prevDay && prevDay.revenue > 0) {
                const pct = ((day.revenue - prevDay.revenue) / prevDay.revenue * 100);
                const cls = pct > 0 ? 't-up' : pct < 0 ? 't-dn' : 't-nt';
                const ico = pct > 0 ? '↑' : '↓';
                chgHtml = `<span class="${cls} font-semibold">${ico} ${Math.abs(pct).toFixed(1)}%</span>`;
            }
            const topDepts = m.deptList
                .filter(d => (d.dailyRev[day.date] || 0) > 0)
                .sort((a, b) => (b.dailyRev[day.date] || 0) - (a.dailyRev[day.date] || 0))
                .slice(0, 3)
                .map(d => `<span class="text-xs px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-600">
                    ${d.name.slice(0, 7)}: ${fmt(d.dailyRev[day.date])}
                </span>`).join('');
            return `
            <tr class="db-sparkrow border-b border-gray-50">
                <td class="py-2.5 px-4 text-sm font-medium text-gray-700 whitespace-nowrap">
                    ${fmtDateFull(day.date)}
                </td>
                <td class="py-2.5 px-4 text-sm font-bold text-indigo-700 whitespace-nowrap">
                    ${fmt(day.revenue)} EGP ${chgHtml}
                </td>
                <td class="py-2.5 px-4 text-sm text-gray-600">${day.patients.toLocaleString('en-US')} patients</td>
                <td class="py-2.5 px-4"><div class="flex flex-wrap gap-1">${topDepts}</div></td>
            </tr>`;
        }).join('');

        el.innerHTML = `
        <thead><tr class="bg-gray-50 text-gray-500 text-xs font-semibold">
            <th class="py-2 px-4 text-left">Date</th>
            <th class="py-2 px-4 text-left">Revenue</th>
            <th class="py-2 px-4 text-left">Patients</th>
            <th class="py-2 px-4 text-left">Top Departments</th>
        </tr></thead>
        <tbody>${rows}</tbody>`;
    }

    /* ── Period comparison panel renderer ── */
    function outlierCompareBanner(oA, oB, labelA, labelB, exOn, mAfull, mBfull) {
        const ids = new Set([...(oA ? oA.byDept : []), ...(oB ? oB.byDept : [])].map(o => o.id));
        if (!ids.size) return '';
        const cell = (o, lbl) => o
            ? `${o.count} outlier${o.count > 1 ? 's' : ''} in ${outlierMonthsText(o)} worth <strong>${fmt(o.value)}</strong> EGP`
            : '<span class="text-gray-400">none</span>';
        const rows = [...ids].map(id => {
            const a = oA && oA.byDeptId[id], b = oB && oB.byDeptId[id];
            return `<tr class="border-t border-red-100"><td class="py-1 px-2 font-medium">${(a || b).name}</td><td class="py-1 px-2">${cell(a)}</td><td class="py-1 px-2">${cell(b)}</td></tr>`;
        }).join('');
        const totA = mAfull.totalRevenue, totB = mBfull.totalRevenue;
        const exA = (mAfull.ex || mAfull).totalRevenue, exB = (mBfull.ex || mBfull).totalRevenue;
        const pct = (a, b) => b > 0 ? (((a - b) / b) * 100).toFixed(1) + '%' : '—';
        return `
        <div class="mb-3 p-4 rounded-xl border border-red-200 bg-red-50 text-sm text-red-900">
            <div class="font-semibold mb-1">⚠ Outliers detected (single entry &gt; ${fmt(OUTLIER_THRESHOLD)} EGP, bone-marrow excluded)</div>
            <div class="overflow-x-auto"><table class="w-full text-xs">
                <thead><tr class="text-left text-red-700"><th class="px-2">Department</th><th class="px-2">Period A (${labelA})</th><th class="px-2">Period B (${labelB})</th></tr></thead>
                <tbody>${rows}</tbody></table></div>
            <div class="mt-2 text-xs">
                Total revenue — with outliers: A ${fmt(totA)} vs B ${fmt(totB)} (${pct(totA, totB)}) ·
                excluding outliers: A ${fmt(exA)} vs B ${fmt(exB)} (${pct(exA, exB)})
            </div>
            <button onclick="window._db.toggleCompareOutliers()" class="mt-2 px-3 py-1 rounded-lg text-xs text-white ${exOn ? 'bg-gray-600 hover:bg-gray-700' : 'bg-red-600 hover:bg-red-700'}">
                ${exOn ? '↩ Back to the full comparison (with outliers)' : 'Compare excluding outliers'}
            </button>
            ${exOn ? '<div class="mt-1 text-xs font-semibold">Showing the comparison EXCLUDING these outliers from both periods — every figure below is recomputed.</div>' : ''}
        </div>`;
    }
    function renderComparePanel(mA, mB, daysA, daysB, labelA, labelB, wdA, wdB, fromA, fromB, toA, toB) {
        const full = !!(lastCompare && mA === lastCompare.mA && mB === lastCompare.mB);
        const hasOut = full && ((mA.outliers && mA.outliers.count) || (mB.outliers && mB.outliers.count));
        const mAfull = mA, mBfull = mB;
        if (full && cmpExcludeOutliers && hasOut) { mA = mAfull.ex || mAfull; mB = mBfull.ex || mBfull; }
        _renderComparePanelCore(mA, mB, daysA, daysB, labelA, labelB, wdA, wdB, fromA, fromB, toA, toB);
        if (hasOut) {
            const panel = document.getElementById('dbCompare');
            panel?.insertAdjacentHTML('afterbegin', outlierCompareBanner(mAfull.outliers, mBfull.outliers, labelA, labelB, cmpExcludeOutliers, mAfull, mBfull));
        }
    }
    function _renderComparePanelCore(mA, mB, daysA, daysB, labelA, labelB, wdA, wdB, fromA, fromB, toA, toB) {
        const panel = document.getElementById('dbCompare');
        if (!panel) return;

        // Back-compat: if working days weren't passed in, fall back to
        // calendar days (old behavior) rather than throwing.
        wdA = wdA || daysA;
        wdB = wdB || daysB;
        // Back-compat: if start dates weren't passed in (older call sites),
        // fall back to today so month-projection still renders something
        // sane instead of throwing.
        fromA = fromA || localISODate();
        fromB = fromB || localISODate();
        // toA/toB back-compat: older call sites only passed fromA/fromB, so
        // fall back to fromA/fromB themselves (single-day range) rather than
        // throwing — per-department working-day lookups below need a full
        // [from, to] range, not just a start date.
        toA = toA || fromA;
        toB = toB || fromB;

        /* Per-department working-day divisor — each department can have its
         * own rule (24/7 units, 4-day work weeks, alternating on/off
         * schedules, manual overrides, etc.) instead of the single
         * Fridays+holidays rule applied everywhere else on the page. See
         * dept-normalization.js. Falls back to the page-wide wdA/wdB if
         * that module isn't loaded, so nothing breaks if it's missing. */
        function deptWdA(name) {
            return window.DeptNormalization ? window.DeptNormalization.computeWorkingDays(name, fromA, toA) : wdA;
        }
        function deptWdB(name) {
            return window.DeptNormalization ? window.DeptNormalization.computeWorkingDays(name, fromB, toB) : wdB;
        }
        // Per-department whole-month working days, for the month-projection
        // hover tooltips (mirrors monthWdA/monthWdB below, but department-aware).
        function deptMonthWdA(name) {
            return window.DeptNormalization ? window.DeptNormalization.monthWorkingDays(name, fromA) : monthWorkingDays(fromA);
        }
        function deptMonthWdB(name) {
            return window.DeptNormalization ? window.DeptNormalization.monthWorkingDays(name, fromB) : monthWorkingDays(fromB);
        }

        const fmt  = n => (n || 0).toLocaleString('en-US', { maximumFractionDigits: 0 });
        const fmtF = n => (n || 0).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

        /* ── Whole-month expected revenue projection ─────────────────────
         * "Working day" average (already computed everywhere as total /
         * working-days-in-the-SELECTED-period) multiplied by the number of
         * working days in the ENTIRE calendar month the period starts in.
         * e.g. comparing the first 20 days of a month → projects what that
         * department/period would total across the whole month at the same
         * per-working-day pace. Purely informational (shown in hover boxes,
         * never added into any totals or charts). */
        const monthWdA = monthWorkingDays(fromA);
        const monthWdB = monthWorkingDays(fromB);
        const projectMonth = (perWorkingDayValue, monthWd) => perWorkingDayValue * monthWd;

        /* Floating hover-box tooltip: wraps `innerHtml` (the visible value)
         * with a `.db-tt-box` that appears above it on hover (CSS-only,
         * see .db-tt rules in the shell <style> block). */
        const ttWrap = (innerHtml, tooltipText) =>
            `<span class="db-tt">${innerHtml}<span class="db-tt-box">${tooltipText}</span></span>`;
        const monthProjTip = (perWdValue, monthWd, label) =>
            `Expected full month${label ? ' (' + label + ')' : ''}: ${fmt(projectMonth(perWdValue, monthWd))} EGP over ${monthWd} working days`;

        /* Percentage change helper for Δ% columns (visits/patients, same
         * shape as the existing revenue Δ% logic below). Returns a plain
         * object so callers can pick text vs. color class. */
        const pctChange = (a, b) => {
            if (b > 0) return { pct: (a - b) / b * 100, str: null };
            const str = a > 0 ? 'New' : '—';
            return { pct: a > 0 ? Infinity : 0, str };
        };
        const pctChangeHtml = (a, b) => {
            const { pct, str } = pctChange(a, b);
            if (str) return `<span class="t-nt">${str}</span>`;
            const cls = pct > 0 ? 't-up' : pct < 0 ? 't-dn' : 't-nt';
            const ico = pct > 0 ? '↑' : pct < 0 ? '↓' : '';
            return `<span class="${cls} font-semibold">${ico} ${Math.abs(pct).toFixed(1)}%</span>`;
        };

        /* Normalized (per WORKING day) summary metrics.
         * "Working day" = calendar day minus Fridays minus NATIONAL_HOLIDAYS
         * (see top of file). Only the divisor changes — totals (mA.total*)
         * still include everything that happened on a Friday/holiday. */
        const avgRevA    = mA.totalRevenue  / wdA;
        const avgRevB    = mB.totalRevenue  / wdB;
        const avgVisitsA = (mA.totalVisits || 0) / wdA;
        const avgVisitsB = (mB.totalVisits || 0) / wdB;
        const avgPatsA   = mA.totalPatients / wdA;
        const avgPatsB   = mB.totalPatients / wdB;
        const rppA       = mA.totalPatients ? mA.totalRevenue / mA.totalPatients : 0;
        const rppB       = mB.totalPatients ? mB.totalRevenue / mB.totalPatients : 0;

        /* Per-dept normalized comparison — three elements per department,
         * each divided by that period's WORKING days:
         *   1. revenue        — dept.revenue (already the merged direct +
         *      economy-contribution total, see computeMetrics; untagged
         *      economy entries fall back to a single department until
         *      they're tagged with economy_actual_department_id)
         *   2. visits          — Σ(unique patients per day) across the period;
         *      a patient with 5 entries in one day = 1 visit, the same
         *      patient showing up on a different day = another visit
         *   3. unique patients — distinct patient count across the WHOLE
         *      period (a repeat visitor only counts once here, unlike #2)
         */
        const deptMapB  = Object.fromEntries((mB.deptList || []).map(d => [d.id, d]));
        const deptCmp   = (mA.deptList || []).map(dA => {
            const dB = deptMapB[dA.id] || { revenue: 0, patients: 0, dailyPats: {} };
            const nm = deptName(dA.id);
            const wA = deptWdA(nm), wB = deptWdB(nm);
            const aRev    = dA.revenue / wA;
            const bRev    = dB.revenue / wB;
            const aVisitsRaw = Object.values(dA.dailyPats || {}).reduce((s, v) => s + v, 0);
            const bVisitsRaw = Object.values(dB.dailyPats || {}).reduce((s, v) => s + v, 0);
            const aPatsRaw   = dA.patients || 0;
            const bPatsRaw   = dB.patients || 0;
            const aVisits = aVisitsRaw / wA;
            const bVisits = bVisitsRaw / wB;
            const aPats   = aPatsRaw / wA;
            const bPats   = bPatsRaw / wB;
            return { id: dA.id, name: nm, aRev, bRev, aVisitsRaw, bVisitsRaw, aPatsRaw, bPatsRaw, aVisits, bVisits, aPats, bPats, diff: aRev - bRev, wA, wB };
        });
        /* Add depts only in B */
        const deptIdsA = new Set((mA.deptList || []).map(d => d.id));
        (mB.deptList || []).filter(d => !deptIdsA.has(d.id)).forEach(dB => {
            const nm = deptName(dB.id);
            const wB = deptWdB(nm);
            const bRev    = dB.revenue / wB;
            const bVisitsRaw = Object.values(dB.dailyPats || {}).reduce((s, v) => s + v, 0);
            const bPatsRaw   = dB.patients || 0;
            const bVisits = bVisitsRaw / wB;
            const bPats   = bPatsRaw / wB;
            deptCmp.push({ id: dB.id, name: nm, aRev: 0, bRev, aVisitsRaw: 0, bVisitsRaw, aPatsRaw: 0, bPatsRaw, aVisits: 0, bVisits, aPats: 0, bPats, diff: -bRev, wA: deptWdA(nm), wB });
        });
        deptCmp.sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff));

        /* Second per-dept comparison — identical shape to deptCmp, but using
         * directRevenue (this department's own entries only) instead of the
         * merged `revenue` figure, so the economy department's contribution
         * to each real department is EXCLUDED here. Visits/unique-patients
         * are left as-is (only the revenue value changes per the request —
         * those counts aren't a "revenue value added" the same way). For
         * the Economy department's own row, directRevenue === its raw
         * bucket total (it has no other department's contribution mixed
         * in), same as elsewhere in this file (see computeMetrics). */
        const deptCmpEx = (mA.deptList || []).map(dA => {
            const dB = deptMapB[dA.id] || { directRevenue: 0, patients: 0, dailyPats: {} };
            const nm = deptName(dA.id);
            const wA = deptWdA(nm), wB = deptWdB(nm);
            const aRev    = (dA.directRevenue || 0) / wA;
            const bRev    = (dB.directRevenue || 0) / wB;
            const aVisitsRaw = Object.values(dA.dailyPats || {}).reduce((s, v) => s + v, 0);
            const bVisitsRaw = Object.values(dB.dailyPats || {}).reduce((s, v) => s + v, 0);
            const aPatsRaw   = dA.patients || 0;
            const bPatsRaw   = dB.patients || 0;
            const aVisits = aVisitsRaw / wA;
            const bVisits = bVisitsRaw / wB;
            const aPats   = aPatsRaw / wA;
            const bPats   = bPatsRaw / wB;
            return { id: dA.id, name: nm, aRev, bRev, aVisitsRaw, bVisitsRaw, aPatsRaw, bPatsRaw, aVisits, bVisits, aPats, bPats, diff: aRev - bRev, wA, wB };
        });
        (mB.deptList || []).filter(d => !deptIdsA.has(d.id)).forEach(dB => {
            const nm = deptName(dB.id);
            const wB = deptWdB(nm);
            const bRev    = (dB.directRevenue || 0) / wB;
            const bVisitsRaw = Object.values(dB.dailyPats || {}).reduce((s, v) => s + v, 0);
            const bPatsRaw   = dB.patients || 0;
            const bVisits = bVisitsRaw / wB;
            const bPats   = bPatsRaw / wB;
            deptCmpEx.push({ id: dB.id, name: nm, aRev: 0, bRev, aVisitsRaw: 0, bVisitsRaw, aPatsRaw: 0, bPatsRaw, aVisits: 0, bVisits, aPats: 0, bPats, diff: -bRev, wA: deptWdA(nm), wB });
        });
        deptCmpEx.sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff));

        /* Financial-category normalized comparison — same shape as deptCmp,
           built from catList (revenue + visits + unique patients, already
           computed per period in computeMetrics). */
        const catMapB = Object.fromEntries((mB.catList || []).map(c => [c.id, c]));
        const catCmp  = (mA.catList || []).map(cA => {
            const cB = catMapB[cA.id] || { revenue: 0, patients: 0, visits: 0 };
            const aRev = cA.revenue / wdA, bRev = cB.revenue / wdB;
            const aVisits = (cA.visits || 0) / wdA, bVisits = (cB.visits || 0) / wdB;
            const aPats = cA.patients / wdA, bPats = cB.patients / wdB;
            return { name: cA.name, aRev, bRev, aVisits, bVisits, aPats, bPats, diff: aRev - bRev };
        });
        const catIdsA = new Set((mA.catList || []).map(c => c.id));
        (mB.catList || []).filter(c => !catIdsA.has(c.id)).forEach(cB => {
            const bRev = cB.revenue / wdB, bVisits = (cB.visits || 0) / wdB, bPats = cB.patients / wdB;
            catCmp.push({ name: cB.name, aRev: 0, bRev, aVisits: 0, bVisits, aPats: 0, bPats, diff: -bRev });
        });
        catCmp.sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff));

        /* Per-department, per-working-day comparison split by financial
         * category group — "state" = financial_category_id 1/4/6
         * (STATE_FUNDED_CAT_IDS), "other" = every other category. Built
         * from deptCatSplitList (computeMetrics). Same shape/sort as
         * deptCmp/deptCmpEx above so it can reuse deptTableHtml() as-is.
         * Departments with zero activity in BOTH periods for a given
         * group are dropped — with categories split two ways, most
         * departments only have meaningful numbers in one of the two
         * tables, and empty rows in both would just be noise. */
        const splitMapB = Object.fromEntries((mB.deptCatSplitList || []).map(d => [d.id, d]));
        const splitIdsA = new Set((mA.deptCatSplitList || []).map(d => d.id));
        function buildDeptCatSplitCmp(group) {
            const list = (mA.deptCatSplitList || []).map(dA => {
                const dB = splitMapB[dA.id] || { state: { revenue: 0, patients: 0, visits: 0 }, other: { revenue: 0, patients: 0, visits: 0 } };
                const nm = deptName(dA.id);
                const wA = deptWdA(nm), wB = deptWdB(nm);
                const a = dA[group], b = dB[group];
                const aRev    = a.revenue / wA, bRev    = b.revenue / wB;
                const aVisitsRaw = a.visits || 0, bVisitsRaw = b.visits || 0;
                const aPatsRaw   = a.patients || 0, bPatsRaw = b.patients || 0;
                const aVisits = aVisitsRaw / wA, bVisits = bVisitsRaw / wB;
                const aPats   = aPatsRaw / wA, bPats  = bPatsRaw / wB;
                return { id: dA.id, name: nm, aRev, bRev, aVisitsRaw, bVisitsRaw, aPatsRaw, bPatsRaw, aVisits, bVisits, aPats, bPats, diff: aRev - bRev, wA, wB };
            });
            (mB.deptCatSplitList || []).filter(d => !splitIdsA.has(d.id)).forEach(dB => {
                const nm = deptName(dB.id);
                const wB = deptWdB(nm);
                const b = dB[group];
                const bRev = b.revenue / wB;
                const bVisitsRaw = b.visits || 0, bPatsRaw = b.patients || 0;
                const bVisits = bVisitsRaw / wB, bPats = bPatsRaw / wB;
                list.push({ id: dB.id, name: nm, aRev: 0, bRev, aVisitsRaw: 0, bVisitsRaw, aPatsRaw: 0, bPatsRaw, aVisits: 0, bVisits, aPats: 0, bPats, diff: -bRev, wA: deptWdA(nm), wB });
            });
            const filtered = list.filter(d => d.aRev || d.bRev || d.aVisits || d.bVisits || d.aPats || d.bPats);
            filtered.sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff));
            return filtered;
        }
        const deptCmpState = buildDeptCatSplitCmp('state');
        const deptCmpOther = buildDeptCatSplitCmp('other');

        /* ── Top Deviations — pulls every normalized metric from the overall
           KPI summary, every department (revenue/visits/patients), and every
           financial category (revenue/visits/patients) into one pool, and
           ranks by absolute % change so the biggest swings anywhere in the
           dashboard surface in one place instead of being buried in three
           separate tables. Built AFTER the summary `rows` array below, since
           it reuses those same normalized KPI figures — see call site. ──── */
        function buildTopDeviations(kpiRows) {
            const pool = [];
            kpiRows.forEach(r => {
                if (r.nB > 0 && r.note && r.note.toLowerCase().includes('normalized')) {
                    pool.push({ scope: 'Overall', metric: r.label, aVal: r.nA, bVal: r.nB, pct: (r.nA - r.nB) / r.nB * 100 });
                }
            });
            deptCmp.forEach(d => {
                if (d.bRev > 0)    pool.push({ scope: d.name, metric: 'Revenue / Working Day (EGP)', aVal: d.aRev,    bVal: d.bRev,    pct: (d.aRev - d.bRev) / d.bRev * 100 });
                if (d.bVisits > 0) pool.push({ scope: d.name, metric: 'Visits / Working Day',         aVal: d.aVisits, bVal: d.bVisits, pct: (d.aVisits - d.bVisits) / d.bVisits * 100 });
                if (d.bPats > 0)   pool.push({ scope: d.name, metric: 'Unique Patients / Working Day', aVal: d.aPats,  bVal: d.bPats,   pct: (d.aPats - d.bPats) / d.bPats * 100 });
            });
            catCmp.forEach(c => {
                if (c.bRev > 0)    pool.push({ scope: c.name, metric: 'Revenue / Working Day (EGP)', aVal: c.aRev,    bVal: c.bRev,    pct: (c.aRev - c.bRev) / c.bRev * 100 });
                if (c.bVisits > 0) pool.push({ scope: c.name, metric: 'Visits / Working Day',         aVal: c.aVisits, bVal: c.bVisits, pct: (c.aVisits - c.bVisits) / c.bVisits * 100 });
                if (c.bPats > 0)   pool.push({ scope: c.name, metric: 'Unique Patients / Working Day', aVal: c.aPats,  bVal: c.bPats,   pct: (c.aPats - c.bPats) / c.bPats * 100 });
            });
            pool.sort((a, b) => Math.abs(b.pct) - Math.abs(a.pct));
            return pool.slice(0, 15);
        }

        /* Auto-insights */
        const ovChg = avgRevB > 0 ? ((avgRevA - avgRevB) / avgRevB * 100) : 0;
        const improved = deptCmp.filter(d => d.diff > 0).length;
        const declined = deptCmp.filter(d => d.diff < 0).length;
        const topGain  = [...deptCmp].filter(d => d.diff > 0)[0];
        const topDrop  = [...deptCmp].filter(d => d.diff < 0).sort((a, b) => a.diff - b.diff)[0];
        const patsChg  = avgPatsB > 0 ? ((avgPatsA - avgPatsB) / avgPatsB * 100) : 0;
        const visitsChg = avgVisitsB > 0 ? ((avgVisitsA - avgVisitsB) / avgVisitsB * 100) : 0;
        const rppChg   = rppB > 0 ? ((rppA - rppB) / rppB * 100) : 0;

        const insights = [];
        if (Math.abs(ovChg) >= 0.1)
            insights.push(`Overall revenue per working day <strong>${ovChg >= 0 ? 'increased' : 'decreased'} by ${Math.abs(ovChg).toFixed(1)}%</strong> — Period A averaged ${fmtF(avgRevA)} vs ${fmtF(avgRevB)} EGP/working day in Period B (${wdA} vs ${wdB} working days).`);
        else
            insights.push('Overall revenue per working day was <strong>essentially unchanged</strong> between the two periods.');
        if (topGain) insights.push(`Top improving department: <strong>${topGain.name}</strong> — ${fmtF(topGain.aRev)} vs ${fmtF(topGain.bRev)} EGP/working day (${topGain.bRev > 0 ? '+' + ((topGain.diff / topGain.bRev) * 100).toFixed(1) + '%' : 'new activity'}).`);
        if (topDrop) insights.push(`Top declining department: <strong>${topDrop.name}</strong> — ${fmtF(topDrop.aRev)} vs ${fmtF(topDrop.bRev)} EGP/working day (${topDrop.bRev > 0 ? ((topDrop.diff / topDrop.bRev) * 100).toFixed(1) + '%' : 'no activity in A'}).`);
        if (improved || declined) insights.push(`Across all departments: ${improved} improved, ${declined} declined, ${deptCmp.length - improved - declined} unchanged.`);
        if (Math.abs(visitsChg) >= 0.5)
            insights.push(`Visit volume per working day ${visitsChg >= 0 ? 'increased' : 'decreased'} by ${Math.abs(visitsChg).toFixed(1)}% — ${fmtF(avgVisitsA)} vs ${fmtF(avgVisitsB)} avg/working day.`);
        if (Math.abs(patsChg) >= 0.5)
            insights.push(`Unique patient volume per working day ${patsChg >= 0 ? 'increased' : 'decreased'} by ${Math.abs(patsChg).toFixed(1)}% — ${fmtF(avgPatsA)} vs ${fmtF(avgPatsB)} avg/working day.`);
        if (rppA && rppB)
            insights.push(`Revenue per patient ${rppChg >= 0 ? 'rose' : 'fell'} from ${fmt(rppB)} → ${fmt(rppA)} EGP (${rppChg >= 0 ? '+' : ''}${rppChg.toFixed(1)}%).`);
        if (mA.bestDay?.date && mB.bestDay?.date)
            insights.push(`Best single day — A: ${mA.bestDay.date} (${fmt(mA.bestDay.revenue)} EGP) · B: ${mB.bestDay.date} (${fmt(mB.bestDay.revenue)} EGP).`);
        if (mA.refundedCount || mB.refundedCount)
            insights.push(`Refunded entries excluded — A: ${mA.refundedCount} entries (${fmt(mA.refundedValue)} EGP) · B: ${mB.refundedCount} entries (${fmt(mB.refundedValue)} EGP).`);

        /* Summary KPI rows */
        const rows = [
            { label: 'Total Revenue (EGP)',            vA: fmt(mA.totalRevenue),    vB: fmt(mB.totalRevenue),    nA: mA.totalRevenue,    nB: mB.totalRevenue,    inv: false, note: 'raw totals (not normalized)',
              ttA: monthProjTip(avgRevA, monthWdA), ttB: monthProjTip(avgRevB, monthWdB) },
            { label: 'Revenue / Working Day (EGP)',     vA: fmtF(avgRevA),           vB: fmtF(avgRevB),           nA: avgRevA,            nB: avgRevB,            inv: false, note: `★ ${wdA} vs ${wdB} working days (excl. Fridays + holidays)`,
              ttA: monthProjTip(avgRevA, monthWdA), ttB: monthProjTip(avgRevB, monthWdB) },
            { label: 'Total Visits',                    vA: fmt(mA.totalVisits||0),  vB: fmt(mB.totalVisits||0),  nA: mA.totalVisits||0,  nB: mB.totalVisits||0,  inv: false, note: 'unique patient × day' },
            { label: 'Visits / Working Day',             vA: fmtF(avgVisitsA),        vB: fmtF(avgVisitsB),        nA: avgVisitsA,         nB: avgVisitsB,         inv: false, note: 'normalized' },
            { label: 'Total Unique Patients',            vA: fmt(mA.totalPatients),   vB: fmt(mB.totalPatients),   nA: mA.totalPatients,   nB: mB.totalPatients,   inv: false, note: 'deduped across whole period' },
            { label: 'Unique Patients / Working Day',    vA: fmtF(avgPatsA),          vB: fmtF(avgPatsB),          nA: avgPatsA,           nB: avgPatsB,           inv: false, note: 'normalized' },
            { label: 'Revenue / Patient (EGP)',          vA: fmt(rppA),               vB: fmt(rppB),               nA: rppA,               nB: rppB,               inv: false, note: '' },
            { label: 'Active Departments',               vA: mA.activeDepts,          vB: mB.activeDepts,          nA: mA.activeDepts,     nB: mB.activeDepts,     inv: false, note: '' },
            { label: 'Best Day Revenue (EGP)',           vA: fmt(mA.bestDay?.revenue||0), vB: fmt(mB.bestDay?.revenue||0), nA: mA.bestDay?.revenue||0, nB: mB.bestDay?.revenue||0, inv: false, note: '' },
            { label: 'Refunded Entries',                 vA: mA.refundedCount,        vB: mB.refundedCount,        nA: mA.refundedCount,   nB: mB.refundedCount,   inv: true,  note: 'lower is better' },
        ];

        /* Chart data — top 10 depts by max of aRev/bRev (larger = clearer, fewer = no overflow) */
        const chartDepts = deptCmp.slice(0, 10);
        const topDeviations = buildTopDeviations(rows);

        /* Builds one "All Departments" comparison table. Used twice below:
         * once for `deptCmp` (revenue incl. Economy attribution) and once
         * for `deptCmpEx` (revenue excl. Economy attribution) — identical
         * shape/columns, different revenue source. */
        function deptTableHtml(list, title, subtitle) {
            return `
    <div class="p-4 border-t border-gray-100">
        <p class="text-xs text-gray-500 font-semibold uppercase tracking-wide mb-1">${title}</p>
        ${subtitle ? `<p class="text-xs text-gray-400 mb-3">${subtitle}</p>` : '<div class="mb-3"></div>'}
        <div class="overflow-y-auto rounded-lg border border-gray-100" style="max-height:400px">
            <table class="w-full text-sm">
                <thead class="sticky top-0 bg-white shadow-sm">
                    <tr class="border-b border-gray-200">
                        <th class="text-left py-2.5 px-3 font-semibold text-gray-600">Department</th>
                        <th class="text-right py-2.5 px-3 font-semibold bg-indigo-50 text-indigo-700">A Rev/wd (EGP)</th>
                        <th class="text-right py-2.5 px-3 font-semibold bg-rose-50 text-rose-700">B Rev/wd (EGP)</th>
                        <th class="text-right py-2.5 px-3 font-semibold text-gray-500">Δ Rev %</th>
                        <th class="text-right py-2.5 px-3 font-semibold bg-indigo-50 text-indigo-700">A Visits<br><span class="font-normal text-[10px]">actual · /wd</span></th>
                        <th class="text-right py-2.5 px-3 font-semibold bg-rose-50 text-rose-700">B Visits<br><span class="font-normal text-[10px]">actual · /wd</span></th>
                        <th class="text-right py-2.5 px-3 font-semibold text-gray-500">Δ Visits %</th>
                        <th class="text-right py-2.5 px-3 font-semibold bg-indigo-50 text-indigo-700">A Unique Pats<br><span class="font-normal text-[10px]">actual · /wd</span></th>
                        <th class="text-right py-2.5 px-3 font-semibold bg-rose-50 text-rose-700">B Unique Pats<br><span class="font-normal text-[10px]">actual · /wd</span></th>
                        <th class="text-right py-2.5 px-3 font-semibold text-gray-500">Δ Pats %</th>
                    </tr>
                </thead>
                <tbody class="divide-y divide-gray-50">
                    ${list.map((d, idx) => {
                        const revChg = d.bRev > 0
                            ? ((d.aRev - d.bRev) / d.bRev * 100).toFixed(1)
                            : (d.aRev > 0 ? 'New' : '—');
                        const revCl  = d.aRev >= d.bRev ? 't-up' : 't-dn';
                        const revStr = typeof revChg === 'string' ? revChg : `${+revChg >= 0 ? '+' : ''}${revChg}%`;
                        const rowBg  = idx % 2 === 0 ? '' : 'bg-gray-50/50';
                        const aRevCell = ttWrap(fmtF(d.aRev), monthProjTip(d.aRev, deptMonthWdA(d.name), d.name));
                        const bRevCell = ttWrap(fmtF(d.bRev), monthProjTip(d.bRev, deptMonthWdB(d.name), d.name));
                        // Each department can have its own working-day rule
                        // (see dept-normalization.js) — surface the actual
                        // divisor used for this row so it's never a mystery.
                        const wdTitle = `${d.name} — normalized over ${d.wA ?? wdA} (A) vs ${d.wB ?? wdB} (B) working days`;
                        return `<tr class="hover:bg-indigo-50/30 ${rowBg}">
                            <td class="py-2.5 px-3 font-medium text-gray-800" title="${wdTitle}">
                                ${d.name}
                                <button onclick="window._db.promptDeptOverride('${d.name.replace(/'/g, "\\'")}')"
                                    class="text-gray-300 hover:text-indigo-500 ml-1" title="Set a special-case number of off/holiday days for this department, for this exact date range">
                                    <i class="ri-settings-3-line text-xs"></i>
                                </button>
                            </td>
                            <td class="py-2.5 px-3 text-right font-bold bg-indigo-50/50 text-indigo-800">${aRevCell}</td>
                            <td class="py-2.5 px-3 text-right font-bold bg-rose-50/50 text-rose-700">${bRevCell}</td>
                            <td class="py-2.5 px-3 text-right font-bold text-base ${d.aRev===d.bRev?'t-nt':revCl}">${revStr}</td>
                            <td class="py-2.5 px-3 text-right bg-indigo-50/50 text-indigo-700" title="Actual visits in Period A; normalized over ${d.wA ?? wdA} working days"><div class="font-semibold">${fmt(d.aVisitsRaw || 0)}</div><div class="text-[10px] text-indigo-500">${fmtF(d.aVisits)} /wd</div></td>
                            <td class="py-2.5 px-3 text-right bg-rose-50/50 text-rose-700" title="Actual visits in Period B; normalized over ${d.wB ?? wdB} working days"><div class="font-semibold">${fmt(d.bVisitsRaw || 0)}</div><div class="text-[10px] text-rose-500">${fmtF(d.bVisits)} /wd</div></td>
                            <td class="py-2.5 px-3 text-right">${pctChangeHtml(d.aVisits, d.bVisits)}</td>
                            <td class="py-2.5 px-3 text-right bg-indigo-50/50 text-indigo-700" title="Actual unique patients in Period A; normalized over ${d.wA ?? wdA} working days"><div class="font-semibold">${fmt(d.aPatsRaw || 0)}</div><div class="text-[10px] text-indigo-500">${fmtF(d.aPats)} /wd</div></td>
                            <td class="py-2.5 px-3 text-right bg-rose-50/50 text-rose-700" title="Actual unique patients in Period B; normalized over ${d.wB ?? wdB} working days"><div class="font-semibold">${fmt(d.bPatsRaw || 0)}</div><div class="text-[10px] text-rose-500">${fmtF(d.bPats)} /wd</div></td>
                            <td class="py-2.5 px-3 text-right">${pctChangeHtml(d.aPats, d.bPats)}</td>
                        </tr>`;
                    }).join('')}
                </tbody>
            </table>
        </div>
    </div>`;
        }

        /* ── Working-day divisor control — dept + period specific ─────────
         * Lets you pick one department, see the working-day count each
         * period is currently being normalized against (default rule or
         * an existing override), edit that count for EITHER period
         * independently, and Apply it. Reuses the same override storage
         * as promptDeptOverride() below — this is just a friendlier UI
         * over the same mechanism, so the row-level gear icon and this
         * top control always agree and can both edit the same override. */
        const normDeptNames = [...new Set(deptCmp.map(d => d.name))].sort((a, b) => a.localeCompare(b, 'ar'));
        if (!state.deptNormUI.dept || !normDeptNames.includes(state.deptNormUI.dept)) {
            state.deptNormUI.dept = normDeptNames[0] || null;
        }
        const normDept = state.deptNormUI.dept;
        let normBlock = '';
        if (window.DeptNormalization && normDept) {
            const curWdA = deptWdA(normDept);
            const curWdB = deptWdB(normDept);
            const ovA = window.DeptNormalization.getOverride(normDept, fromA, toA);
            const ovB = window.DeptNormalization.getOverride(normDept, fromB, toB);
            const rule = window.DeptNormalization.ruleFor(normDept);
            normBlock = `
    <div class="p-4 border-t border-gray-100 bg-gray-50/60">
        <p class="text-xs text-gray-500 font-semibold uppercase tracking-wide mb-3">
            <i class="ri-equalizer-line"></i> Working-day divisor — per department, per period
        </p>
        <div class="flex flex-wrap items-end gap-5">
            <div>
                <label class="block text-[11px] text-gray-400 mb-1">Department</label>
                <select id="dbDeptNormSelect" onchange="window._db.selectDeptNorm(this.value)"
                    class="border border-gray-200 rounded-lg px-3 py-1.5 text-sm min-w-[190px]">
                    ${normDeptNames.map(n => `<option value="${n}" ${n === normDept ? 'selected' : ''}>${n}</option>`).join('')}
                </select>
                <div class="text-[11px] text-gray-400 mt-1">Default rule: ${rule.type}${rule.workingDaysPerMonth ? ` (${rule.workingDaysPerMonth}/mo)` : ''}</div>
            </div>
            <div>
                <label class="block text-[11px] text-gray-400 mb-1">
                    Period A working days ${ovA ? '<span class="text-indigo-500 font-semibold">(overridden)</span>' : ''}
                </label>
                <div class="flex items-center gap-1.5">
                    <input id="dbDeptNormA" type="number" min="0" step="0.1" value="${curWdA}"
                        class="border border-gray-200 rounded-lg px-2 py-1.5 text-sm w-24">
                    <button onclick="window._db.applyDeptNorm('A')"
                        class="text-xs px-2.5 py-1.5 rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 font-medium">Apply</button>
                    ${ovA ? `<button onclick="window._db.clearDeptNorm('A')" class="text-xs px-2 py-1.5 rounded-lg border border-gray-200 text-gray-500 hover:bg-gray-100" title="Clear override, back to default rule">✕</button>` : ''}
                </div>
                <div class="text-[11px] text-gray-400 mt-1">${fromA} → ${toA}</div>
            </div>
            <div>
                <label class="block text-[11px] text-gray-400 mb-1">
                    Period B working days ${ovB ? '<span class="text-rose-500 font-semibold">(overridden)</span>' : ''}
                </label>
                <div class="flex items-center gap-1.5">
                    <input id="dbDeptNormB" type="number" min="0" step="0.1" value="${curWdB}"
                        class="border border-gray-200 rounded-lg px-2 py-1.5 text-sm w-24">
                    <button onclick="window._db.applyDeptNorm('B')"
                        class="text-xs px-2.5 py-1.5 rounded-lg bg-rose-600 text-white hover:bg-rose-700 font-medium">Apply</button>
                    ${ovB ? `<button onclick="window._db.clearDeptNorm('B')" class="text-xs px-2 py-1.5 rounded-lg border border-gray-200 text-gray-500 hover:bg-gray-100" title="Clear override, back to default rule">✕</button>` : ''}
                </div>
                <div class="text-[11px] text-gray-400 mt-1">${fromB} → ${toB}</div>
            </div>
        </div>
        <p class="text-[11px] text-gray-400 mt-2">
            Editing and applying one period's number recalculates every normalized value for
            <strong>${normDept}</strong> across every table below, for that period only — the other
            period keeps its own default (or override) unless you change it too.
        </p>
    </div>`;
        }

        /* ── Working-day divisor control — WHOLE PERIOD (all departments
         * blended together) ──────────────────────────────────────────
         * Separate from the per-department control above. This edits the
         * page-wide wdA/wdB divisor itself — the one behind the overview
         * KPIs (Revenue / Working Day, Visits / Working Day, Unique
         * Patients / Working Day, and the header "Xd cal · Yd work" tags)
         * — for the exact period currently on screen. Applying it
         * recalculates every blended/overview normalized value for BOTH
         * periods' totals immediately, without touching any single
         * department's own normalization rule or override. */
        const pageOvA = getPageWorkingDays(fromA, toA);
        const pageOvB = getPageWorkingDays(fromB, toB);
        const pageNormBlock = `
    <div class="p-4 border-t border-gray-100 bg-gray-50/60">
        <p class="text-xs text-gray-500 font-semibold uppercase tracking-wide mb-3">
            <i class="ri-equalizer-2-line"></i> Working-day divisor — whole period (all departments combined)
        </p>
        <div class="flex flex-wrap items-end gap-5">
            <div>
                <label class="block text-[11px] text-gray-400 mb-1">
                    Period A working days ${pageOvA ? '<span class="text-indigo-500 font-semibold">(overridden)</span>' : ''}
                </label>
                <div class="flex items-center gap-1.5">
                    <input id="dbPageNormA" type="number" min="0" step="0.1" value="${pageOvA ?? wdA}"
                        class="border border-gray-200 rounded-lg px-2 py-1.5 text-sm w-24">
                    <button onclick="window._db.applyPageNorm('A')"
                        class="text-xs px-2.5 py-1.5 rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 font-medium">Apply</button>
                    ${pageOvA ? `<button onclick="window._db.clearPageNorm('A')" class="text-xs px-2 py-1.5 rounded-lg border border-gray-200 text-gray-500 hover:bg-gray-100" title="Clear override, back to Fridays+holidays calculation">✕</button>` : ''}
                </div>
                <div class="text-[11px] text-gray-400 mt-1">${fromA} → ${toA}</div>
            </div>
            <div>
                <label class="block text-[11px] text-gray-400 mb-1">
                    Period B working days ${pageOvB ? '<span class="text-rose-500 font-semibold">(overridden)</span>' : ''}
                </label>
                <div class="flex items-center gap-1.5">
                    <input id="dbPageNormB" type="number" min="0" step="0.1" value="${pageOvB ?? wdB}"
                        class="border border-gray-200 rounded-lg px-2 py-1.5 text-sm w-24">
                    <button onclick="window._db.applyPageNorm('B')"
                        class="text-xs px-2.5 py-1.5 rounded-lg bg-rose-600 text-white hover:bg-rose-700 font-medium">Apply</button>
                    ${pageOvB ? `<button onclick="window._db.clearPageNorm('B')" class="text-xs px-2 py-1.5 rounded-lg border border-gray-200 text-gray-500 hover:bg-gray-100" title="Clear override, back to Fridays+holidays calculation">✕</button>` : ''}
                </div>
                <div class="text-[11px] text-gray-400 mt-1">${fromB} → ${toB}</div>
            </div>
        </div>
        <p class="text-[11px] text-gray-400 mt-2">
            This is the divisor behind the <strong>blended overview totals</strong> (Revenue / Visits / Unique
            Patients per Working Day) — separate from any single department's own normalization above.
            Applying it recalculates both periods' normalized totals immediately.
        </p>
    </div>`;

        panel.innerHTML = `
<div class="bg-white rounded-xl shadow-sm overflow-hidden mb-5">
    <div class="db-section-hdr-rose flex items-center justify-between flex-wrap gap-2">
        <div class="flex items-center gap-2">
            <i class="ri-scales-3-line text-white/80"></i>
            <span class="font-bold">Period Comparison</span>
            <span class="text-xs opacity-80">&nbsp;${labelA}&nbsp; vs &nbsp;${labelB}</span>
        </div>
        <div class="flex items-center gap-2">
            <button onclick="window._db.exportCompareExcel()"
                class="text-white bg-white/15 hover:bg-white/25 text-sm px-3 py-1 border border-white/30 rounded-full flex items-center gap-1">
                <i class="ri-file-excel-2-line"></i> Export Excel</button>
            <button id="dbExportPptxBtn" onclick="window._db.exportComparePowerpoint()"
                class="text-white bg-white/15 hover:bg-white/25 text-sm px-3 py-1 border border-white/30 rounded-full flex items-center gap-1">
                <i class="ri-file-ppt-2-line"></i> Export PowerPoint</button>
            <button onclick="window._db.closeCompare()"
                class="text-white/70 hover:text-white text-sm px-3 py-1 border border-white/30 rounded-full">✕ Close</button>
        </div>
    </div>
    ${pageNormBlock}
    ${normBlock}

    <!-- ICU / BMT admissions stats — filled async after render, see
         renderAdmissionsCompareStats(). Separate data source (check-in/
         check-out) from everything else in this panel (revenue entries). -->
    <div class="p-4 border-t border-gray-100" id="admStatsPanel">
        <div class="text-center text-gray-400 py-3 text-sm"><i class="ri-loader-4-line animate-spin"></i> Loading ICU/BMT admissions data...</div>
    </div>

    <!-- Summary table -->
    <div class="p-4 overflow-x-auto">
        <p class="text-xs text-gray-400 font-semibold uppercase tracking-wide mb-3">
            ★ Normalized metrics (per WORKING day — Fridays and national holidays excluded from the divisor)
            give the most accurate comparison when periods differ in length or holiday content.
        </p>
        <table class="w-full text-sm">
            <thead>
                <tr class="border-b-2 border-gray-200">
                    <th class="text-left py-2.5 px-2 font-semibold text-gray-600 w-56">Metric</th>
                    <th class="text-right py-2.5 px-3 font-bold bg-indigo-100 text-indigo-800 rounded-tl-lg">
                        Period A&nbsp;<span class="font-normal opacity-70">(${daysA}d cal · ${wdA}d work)</span>
                    </th>
                    <th class="text-right py-2.5 px-3 font-bold bg-rose-100 text-rose-800 rounded-tr-lg">
                        Period B&nbsp;<span class="font-normal opacity-70">(${daysB}d cal · ${wdB}d work)</span>
                    </th>
                    <th class="text-right py-2.5 px-3 font-semibold text-gray-400">A vs B</th>
                    <th class="text-left py-2.5 px-3 font-normal text-gray-300">Note</th>
                </tr>
            </thead>
            <tbody class="divide-y divide-gray-100">
                ${rows.map(r => {
                    const chgVal = r.nB > 0 ? ((r.nA - r.nB) / r.nB * 100) : 0;
                    const chgStr = r.nB === 0 ? '—' : `${chgVal >= 0 ? '+' : ''}${chgVal.toFixed(1)}%`;
                    const better = r.inv ? (r.nA <= r.nB) : (r.nA >= r.nB);
                    const chgCl  = r.nA === r.nB ? 't-nt' : (better ? 't-up' : 't-dn');
                    const isNormalized = r.note && r.note.includes('normalized') || r.note.includes('best metric');
                    return `<tr class="hover:bg-gray-50 ${isNormalized ? 'font-semibold' : ''}">
                        <td class="py-2.5 px-2 text-gray-700 font-medium">${r.label}</td>
                        <td class="py-2.5 px-3 text-right font-bold text-indigo-800 bg-indigo-50">${r.ttA ? ttWrap(r.vA, r.ttA) : r.vA}</td>
                        <td class="py-2.5 px-3 text-right font-bold text-rose-700 bg-rose-50">${r.ttB ? ttWrap(r.vB, r.ttB) : r.vB}</td>
                        <td class="py-2.5 px-3 text-right text-sm font-bold ${chgCl}">${chgStr}</td>
                        <td class="py-2.5 px-3 text-left text-xs text-gray-400">${r.note}</td>
                    </tr>`;
                }).join('')}
            </tbody>
        </table>
    </div>

    <!-- Dept comparison bar chart — full width with fixed height to prevent infinite expansion -->
    <div class="p-4 border-t border-gray-100">
        <p class="text-xs text-gray-500 font-semibold uppercase tracking-wide mb-3">
            Revenue by Department (EGP / working day) — top 10 &nbsp;
            <span class="normal-case font-normal">
                <span class="inline-block w-3 h-3 rounded-sm bg-indigo-500 align-middle mr-1"></span>Period A&nbsp;&nbsp;
                <span class="inline-block w-3 h-3 rounded-sm bg-rose-500 align-middle mr-1"></span>Period B
            </span>
        </p>
        <div style="position:relative; height:380px;">
            <canvas id="dbCmpChart"></canvas>
        </div>
    </div>

    <!-- Dept detail tables — full width, larger text. Two tables: one with
         each department's revenue merged with its Economy-attributed share
         (matches the dashboard cards), one with that Economy share excluded
         so you can see each department's own direct performance in isolation. -->
    ${deptTableHtml(
        deptCmp,
        'All Departments — including Economy revenue attribution — sorted by biggest revenue impact (figures normalized per working day)',
        'Revenue = department\'s own entries + its share of Economy-tagged entries attributed to it. Hover an A/B Rev/wd value for the projected full-month total.'
    )}
    ${deptTableHtml(
        deptCmpEx,
        'All Departments — excluding Economy revenue attribution — sorted by biggest revenue impact (figures normalized per working day)',
        'Revenue = department\'s own direct entries only — Economy-attributed amounts are excluded here. Hover an A/B Rev/wd value for the projected full-month total.'
    )}

    <!-- Department Differences — dedicated, sorted purely by size of swing,
         easy to read at a glance without hunting through the full A/B table -->
    <div class="p-4 border-t border-gray-100">
        <p class="text-xs text-gray-500 font-semibold uppercase tracking-wide mb-3">
            Department Differences — sorted by biggest swing (largest change first, all normalized per working day)
        </p>
        <div class="overflow-y-auto rounded-lg border border-gray-100" style="max-height:420px">
            <table class="w-full text-sm">
                <thead class="sticky top-0 bg-white shadow-sm">
                    <tr class="border-b border-gray-200">
                        <th class="text-left py-2.5 px-3 font-semibold text-gray-600">Department</th>
                        <th class="text-right py-2.5 px-3 font-semibold text-gray-500">Δ Revenue/wd (EGP)</th>
                        <th class="text-right py-2.5 px-3 font-semibold text-gray-500">Δ %</th>
                        <th class="text-right py-2.5 px-3 font-semibold text-gray-500">Δ Visits/wd</th>
                        <th class="text-right py-2.5 px-3 font-semibold text-gray-500">Δ Patients/wd</th>
                    </tr>
                </thead>
                <tbody class="divide-y divide-gray-50">
                    ${deptCmp.map((d, idx) => {
                        const pct = d.bRev > 0 ? ((d.aRev - d.bRev) / d.bRev * 100) : (d.aRev > 0 ? 100 : 0);
                        const up  = d.diff >= 0;
                        const cls = d.diff === 0 ? 't-nt' : (up ? 't-up' : 't-dn');
                        const barPct = Math.min(100, Math.abs(pct));
                        return `<tr class="${idx % 2 === 0 ? '' : 'bg-gray-50/50'}">
                            <td class="py-2.5 px-3 font-medium text-gray-800">${d.name}</td>
                            <td class="py-2.5 px-3 text-right font-bold ${cls}">${up ? '+' : ''}${fmtF(d.diff)}</td>
                            <td class="py-2.5 px-3 text-right">
                                <div class="flex items-center justify-end gap-1.5">
                                    <div class="w-16 bg-gray-100 rounded-full h-1.5 overflow-hidden">
                                        <div class="h-1.5 rounded-full ${up ? 'bg-emerald-500' : 'bg-rose-500'}" style="width:${barPct}%"></div>
                                    </div>
                                    <span class="text-xs font-bold ${cls}">${up ? '↑' : '↓'} ${Math.abs(pct).toFixed(1)}%</span>
                                </div>
                            </td>
                            <td class="py-2.5 px-3 text-right text-gray-600">${d.aVisits >= d.bVisits ? '↑' : '↓'} ${fmtF(Math.abs(d.aVisits - d.bVisits))}</td>
                            <td class="py-2.5 px-3 text-right text-gray-600">${d.aPats >= d.bPats ? '↑' : '↓'} ${fmtF(Math.abs(d.aPats - d.bPats))}</td>
                        </tr>`;
                    }).join('')}
                </tbody>
            </table>
        </div>
    </div>

    <!-- Financial Category comparison — same normalized shape as the department table -->
    <div class="p-4 border-t border-gray-100">
        <p class="text-xs text-gray-500 font-semibold uppercase tracking-wide mb-3">Financial Categories — Period A vs B (all figures normalized per working day)</p>
        <div class="overflow-y-auto rounded-lg border border-gray-100" style="max-height:400px">
            <table class="w-full text-sm">
                <thead class="sticky top-0 bg-white shadow-sm">
                    <tr class="border-b border-gray-200">
                        <th class="text-left py-2.5 px-3 font-semibold text-gray-600">Financial Category</th>
                        <th class="text-right py-2.5 px-3 font-semibold bg-indigo-50 text-indigo-700">A Rev/wd (EGP)</th>
                        <th class="text-right py-2.5 px-3 font-semibold bg-rose-50 text-rose-700">B Rev/wd (EGP)</th>
                        <th class="text-right py-2.5 px-3 font-semibold text-gray-500">Δ %</th>
                        <th class="text-right py-2.5 px-3 font-semibold bg-indigo-50 text-indigo-700">A Visits/wd</th>
                        <th class="text-right py-2.5 px-3 font-semibold bg-rose-50 text-rose-700">B Visits/wd</th>
                        <th class="text-right py-2.5 px-3 font-semibold bg-indigo-50 text-indigo-700">A Pats/wd</th>
                        <th class="text-right py-2.5 px-3 font-semibold bg-rose-50 text-rose-700">B Pats/wd</th>
                    </tr>
                </thead>
                <tbody class="divide-y divide-gray-50">
                    ${catCmp.map((c, idx) => {
                        const revChg = c.bRev > 0 ? ((c.aRev - c.bRev) / c.bRev * 100).toFixed(1) : (c.aRev > 0 ? 'New' : '—');
                        const revCl  = c.aRev >= c.bRev ? 't-up' : 't-dn';
                        const revStr = typeof revChg === 'string' && (revChg === 'New' || revChg === '—') ? revChg : `${+revChg >= 0 ? '+' : ''}${revChg}%`;
                        return `<tr class="hover:bg-indigo-50/30 ${idx % 2 === 0 ? '' : 'bg-gray-50/50'}">
                            <td class="py-2.5 px-3 font-medium text-gray-800">${c.name}</td>
                            <td class="py-2.5 px-3 text-right font-bold bg-indigo-50/50 text-indigo-800">${fmtF(c.aRev)}</td>
                            <td class="py-2.5 px-3 text-right font-bold bg-rose-50/50 text-rose-700">${fmtF(c.bRev)}</td>
                            <td class="py-2.5 px-3 text-right font-bold text-base ${c.aRev===c.bRev?'t-nt':revCl}">${revStr}</td>
                            <td class="py-2.5 px-3 text-right bg-indigo-50/50 text-indigo-700">${fmtF(c.aVisits)}</td>
                            <td class="py-2.5 px-3 text-right bg-rose-50/50 text-rose-700">${fmtF(c.bVisits)}</td>
                            <td class="py-2.5 px-3 text-right bg-indigo-50/50 text-indigo-700">${fmtF(c.aPats)}</td>
                            <td class="py-2.5 px-3 text-right bg-rose-50/50 text-rose-700">${fmtF(c.bPats)}</td>
                        </tr>`;
                    }).join('')}
                </tbody>
            </table>
        </div>
    </div>

    <!-- Per-department comparison, split by financial category group:
         entries saved under the three state-funded categories (id 1, 4, 6)
         vs. entries saved under every other financial category. Same
         normalized-per-working-day shape as the "All Departments" tables
         above, built from a department's OWN entries only (economy entries
         bucket under the Economy department's own row, not re-attributed —
         same scoping as the Financial Categories table above it). -->
    ${deptTableHtml(
        deptCmpState,
        `By Department — State-Funded Entries Only (${STATE_FUNDED_LABEL}) — sorted by biggest revenue impact (figures normalized per working day)`,
        'Revenue = only this department\'s entries whose financial category is one of the three state-funded categories above. Departments with no activity in either period, in this group, are omitted.'
    )}
    ${deptTableHtml(
        deptCmpOther,
        'By Department — All Other Financial Categories — sorted by biggest revenue impact (figures normalized per working day)',
        'Revenue = only this department\'s entries whose financial category is NOT one of the three state-funded categories above. Departments with no activity in either period, in this group, are omitted.'
    )}

    <!-- Top Deviations — the headline table: every normalized metric from the
         KPI summary, every department, and every financial category, ranked
         together by absolute % change so the biggest swings anywhere in the
         whole comparison surface in one place. -->
    <div class="p-4 border-t border-gray-100 bg-gradient-to-br from-amber-50/40 to-white">
        <p class="text-xs text-amber-700 font-bold uppercase tracking-wide mb-3 flex items-center gap-1">
            <i class="ri-flashlight-line"></i> Top Deviations — biggest swings across everything (normalized per working day)
        </p>
        <div class="overflow-y-auto rounded-lg border border-amber-100" style="max-height:460px">
            <table class="w-full text-sm">
                <thead class="sticky top-0 bg-amber-50">
                    <tr class="border-b border-amber-200">
                        <th class="text-left py-2.5 px-3 font-semibold text-amber-800">#</th>
                        <th class="text-left py-2.5 px-3 font-semibold text-amber-800">Where</th>
                        <th class="text-left py-2.5 px-3 font-semibold text-amber-800">Metric</th>
                        <th class="text-right py-2.5 px-3 font-semibold text-indigo-700">Period A</th>
                        <th class="text-right py-2.5 px-3 font-semibold text-rose-700">Period B</th>
                        <th class="text-right py-2.5 px-3 font-semibold text-gray-600">Δ %</th>
                    </tr>
                </thead>
                <tbody class="divide-y divide-amber-50">
                    ${topDeviations.map((d, idx) => {
                        const up  = d.pct >= 0;
                        const cls = up ? 't-up' : 't-dn';
                        return `<tr class="${idx < 3 ? 'bg-amber-100/50 font-semibold' : idx % 2 === 0 ? '' : 'bg-gray-50/40'}">
                            <td class="py-2.5 px-3 text-gray-400">${idx + 1}</td>
                            <td class="py-2.5 px-3 text-gray-800">${d.scope}</td>
                            <td class="py-2.5 px-3 text-gray-600">${d.metric}</td>
                            <td class="py-2.5 px-3 text-right text-indigo-800">${fmtF(d.aVal)}</td>
                            <td class="py-2.5 px-3 text-right text-rose-700">${fmtF(d.bVal)}</td>
                            <td class="py-2.5 px-3 text-right font-bold ${cls}">${up ? '↑ +' : '↓ '}${d.pct.toFixed(1)}%</td>
                        </tr>`;
                    }).join('') || '<tr><td colspan="6" class="text-center text-gray-400 py-4">Not enough data in both periods to compute deviations</td></tr>'}
                </tbody>
            </table>
        </div>
    </div>

    <!-- Key insights — forced LTR so mixed Arabic/English sentences read correctly -->
    <div class="bg-amber-50 border-t border-amber-100 p-4" dir="ltr">
        <p class="text-xs text-amber-700 font-bold uppercase tracking-wide mb-3 flex items-center gap-1">
            <i class="ri-lightbulb-flash-line"></i> Key Insights (auto-generated)
        </p>
        <ul class="space-y-2">
            ${insights.map(i => `<li class="text-sm text-gray-700 flex gap-2"><span class="text-amber-500 mt-0.5 flex-shrink-0">•</span><span>${i}</span></li>`).join('')}
        </ul>
    </div>
</div>`;

        /* Draw horizontal bar comparison chart — container has fixed height so no infinite expansion */
        setTimeout(() => {
            const cvs = document.getElementById('dbCmpChart');
            if (!cvs) return;
            const ex = Chart.getChart(cvs); if (ex) ex.destroy();
            charts.compare = new Chart(cvs, {
                type: 'bar',
                data: {
                    labels: chartDepts.map(d => d.name),
                    datasets: [
                        { label: `Period A (avg/day)`, data: chartDepts.map(d => +d.aRev.toFixed(1)),
                          backgroundColor: '#6366f1cc', borderColor: '#6366f1', borderWidth: 1, borderRadius: 4 },
                        { label: `Period B (avg/day)`, data: chartDepts.map(d => +d.bRev.toFixed(1)),
                          backgroundColor: '#f43f5ecc', borderColor: '#f43f5e', borderWidth: 1, borderRadius: 4 },
                    ]
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,  /* parent div is style="height:380px" — this is correct */
                    indexAxis: 'y',
                    plugins: {
                        legend: { position: 'top', labels: { font: { size: 12 }, boxWidth: 14, padding: 12 } },
                        tooltip: {
                            callbacks: {
                                label: ctx => ` ${ctx.dataset.label}: ${ctx.raw.toLocaleString('en-US')} EGP/day`
                            }
                        }
                    },
                    scales: {
                        x: {
                            grid: { color: '#f1f5f9' },
                            ticks: { font: { size: 11 }, callback: v => v >= 1000 ? (v/1000).toFixed(0)+'k' : v }
                        },
                        y: {
                            grid: { display: false },
                            ticks: { font: { size: 12 } }
                        }
                    }
                }
            });
        }, 80);

        panel.classList.remove('hidden');
        panel.scrollIntoView({ behavior: 'smooth', block: 'start' });

        // Fire-and-forget — fills #admStatsPanel above once the admissions
        // data resolves; never blocks the rest of the (synchronous) render.
        renderAdmissionsCompareStats(fromA, fromB, labelA, labelB);
    }

    // Pulls every ICU / BMT figure the comparison needs from admissions.js
    // (the single source of truth — same functions the admissions module's
    // own cards use, so the numbers can never drift apart). Anchored on the
    // calendar month each period STARTS in (see monthOf). Used by BOTH the
    // on-screen table below and the PowerPoint export.
    //   icu*    : total 13-bed occupancy   { pct, occupiedBedDays, capacityBedDays, elapsedDays, ... }
    //   icuCat* : { state:{pct,...}, private:{pct,...} }  (UHIA counted in state)
    //   bmt*    : { avgStayDays, patientCount }  (mean full stay of patients discharged in the month)
    async function fetchAdmissionsForCompare(fromA, fromB) {
        if (!window._adm) return null;
        const [icuId, bmtId] = await Promise.all([window._adm.getDeptId('ICU'), window._adm.getDeptId('BMT')]);
        const { year: yA, month: monA } = monthOf(fromA);
        const { year: yB, month: monB } = monthOf(fromB);
        const [icuA, icuB, icuCatA, icuCatB, bmtA, bmtB] = await Promise.all([
            icuId ? window._adm.monthlyOccupancy(icuId, yA, monA) : null,
            icuId ? window._adm.monthlyOccupancy(icuId, yB, monB) : null,
            icuId ? window._adm.monthlyIcuCategoryOccupancy(icuId, yA, monA) : null,
            icuId ? window._adm.monthlyIcuCategoryOccupancy(icuId, yB, monB) : null,
            bmtId ? window._adm.monthlyAvgStay(bmtId, yA, monA) : null,
            bmtId ? window._adm.monthlyAvgStay(bmtId, yB, monB) : null,
        ]);
        return { yA, monA, yB, monB, icuA, icuB, icuCatA, icuCatB, bmtA, bmtB };
    }

    async function renderAdmissionsCompareStats(fromA, fromB, labelA, labelB) {
        const host = document.getElementById('admStatsPanel');
        if (!host) return;
        if (!window._adm) {
            host.innerHTML = '<p class="text-xs text-gray-400">Admissions module not loaded — ICU occupancy / BMT avg-stay unavailable.</p>';
            return;
        }
        try {
            const adm = await fetchAdmissionsForCompare(fromA, fromB);
            // Cache for the PowerPoint export (same numbers as on screen).
            if (lastCompare && lastCompare.fromA === fromA && lastCompare.fromB === fromB) lastCompare.adm = adm;
            const { yA, monA, yB, monB, icuA, icuB, icuCatA, icuCatB, bmtA, bmtB } = adm;
            const monthLabel = (y, m) => new Date(y, m - 1, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });

            const pctVal = (v) => `${v.toFixed(1)}%`;
            const pctCell = (o) => o
                ? `${pctVal(o.pct)}${o.alert ? ` <i class="ri-alert-line text-amber-500" title="${o.alert.replace(/"/g, '&quot;')}"></i>` : ''}`
                : '<span class="text-gray-300">—</span>';
            const poolCell = (cat, key) => cat
                ? `${pctVal(cat[key].pct)} <span class="text-gray-400">(${cat[key].occupiedBedDays}/${cat[key].capacityBedDays} bed-days)</span>`
                : '<span class="text-gray-300">—</span>';
            const stayCell = (o) => o
                ? `${o.avgStayDays.toFixed(1)} days <span class="text-gray-400">(${o.patientCount} discharged)</span>`
                : '<span class="text-gray-300">—</span>';
            const row = (label, a, b) => `
                    <tr>
                        <td class="py-2 px-2 font-medium text-gray-800">${label}</td>
                        <td class="py-2 px-3 text-right font-bold bg-indigo-50/50 text-indigo-800">${a}</td>
                        <td class="py-2 px-3 text-right font-bold bg-rose-50/50 text-rose-700">${b}</td>
                    </tr>`;

            host.innerHTML = `
            <p class="text-xs text-gray-500 font-semibold uppercase tracking-wide mb-1">ICU Bed-Day Occupancy &amp; BMT Avg. Length of Stay — admissions data (separate from revenue normalization above)</p>
            <p class="text-xs text-gray-400 mb-3">Calendar month each period starts in — Period A: ${monthLabel(yA, monA)} · Period B: ${monthLabel(yB, monB)}. The current month is counted only over the days elapsed so far. State fund includes UHIA. "—" = before admissions tracking began, or department not found.</p>
            <table class="w-full text-sm max-w-2xl">
                <thead>
                    <tr class="border-b border-gray-200">
                        <th class="text-left py-2 px-2 font-semibold text-gray-600">Metric</th>
                        <th class="text-right py-2 px-3 font-semibold bg-indigo-50 text-indigo-700">${labelA}</th>
                        <th class="text-right py-2 px-3 font-semibold bg-rose-50 text-rose-700">${labelB}</th>
                    </tr>
                </thead>
                <tbody class="divide-y divide-gray-50">
                    ${row('ICU bed-days occupancy (13 beds)', pctCell(icuA), pctCell(icuB))}
                    ${row('ICU — State fund beds (9, incl. UHIA)', poolCell(icuCatA, 'state'), poolCell(icuCatB, 'state'))}
                    ${row('ICU — Private beds (4, incl. neuro)', poolCell(icuCatA, 'private'), poolCell(icuCatB, 'private'))}
                    ${row('BMT avg. length of stay per patient', stayCell(bmtA), stayCell(bmtB))}
                </tbody>
            </table>`;
        } catch (e) {
            console.error('Admissions compare stats failed:', e);
            host.innerHTML = '<p class="text-xs text-rose-500">Failed to load ICU/BMT admissions stats.</p>';
        }
    }

    /* ── Window-exposed interactive handlers ── */
    /* ══════════════════════════════════════════════════════════════════
       Full-data Excel export (.xlsx) — data tables + chart images.
       Uses ExcelJS (loaded on demand) so we can embed PNG snapshots of
       the live Chart.js canvases alongside the underlying data tables.
       ══════════════════════════════════════════════════════════════════ */
    async function ensureExcelJS() {
        if (window.ExcelJS) return window.ExcelJS;
        return new Promise(resolve => {
            const s = document.createElement('script');
            s.src = 'https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js';
            s.onload  = () => resolve(window.ExcelJS);
            s.onerror = () => { console.warn('ExcelJS unavailable'); resolve(null); };
            document.head.appendChild(s);
        });
    }

    function downloadWorkbookBuffer(buffer, filename) {
        const blob = new Blob([buffer], { type: 'application/octet-stream' });
        const url  = URL.createObjectURL(blob);
        const a    = document.createElement('a');
        a.href = url; a.download = filename;
        document.body.appendChild(a); a.click(); a.remove();
        URL.revokeObjectURL(url);
    }

    function styleHeaderRow(row) {
        row.font = { bold: true, color: { argb: 'FFFFFFFF' } };
        row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF6366F1' } };
        row.alignment = { vertical: 'middle', horizontal: 'center' };
        row.height = 20;
    }

    function autoWidth(ws, widths) { ws.columns.forEach((c, i) => { c.width = widths[i] || 16; }); }

    function addKPISheet(wb, m, label) {
        const ws = wb.addWorksheet('KPIs & Summary', { views: [{ rightToLeft: false }] });
        ws.mergeCells('A1:B1');
        ws.getCell('A1').value = `Revenue Dashboard — ${label}`;
        ws.getCell('A1').font = { bold: true, size: 14 };
        ws.addRow([]);
        const headerRow = ws.addRow(['Metric', 'Value']);
        styleHeaderRow(headerRow);
        const rows = [
            ['Total Revenue (EGP)', Math.round(m.totalRevenue)],
            ['Total Patients', m.totalPatients],
            ['Active Departments', m.activeDepts],
            ['Medication Revenue — Total (EGP)', Math.round(m.medRevenue)],
            ['  · From Pharmacy Depts (EGP)', Math.round(m.medFromPharmacy)],
            ['  · Tagged "دواء" in ICU/ER/Surgery/etc (EGP)', Math.round(m.medFromServiceType)],
            ['Medication % of Total Revenue', `${m.medPct.toFixed(1)}%`],
            ['Average Daily Revenue (EGP)', Math.round(m.avgDaily)],
            ['Daily Revenue Std Dev (EGP)', Math.round(m.stdDaily)],
            ['Best Day', m.bestDay ? `${m.bestDay.date} (${Math.round(m.bestDay.revenue)} EGP)` : '-'],
            ['Worst Day', m.worstDay ? `${m.worstDay.date} (${Math.round(m.worstDay.revenue)} EGP)` : '-'],
            ['Revenue per Patient (EGP)', Math.round(m.revPerPat)],
            ['Trend (2nd half vs 1st half)', `${m.trendPct.toFixed(1)}%`],
            ['Refunded Entries', m.refundedCount],
            ['Refunded Value (EGP)', Math.round(m.refundedValue)],
        ];
        rows.forEach(r => ws.addRow(r));
        autoWidth(ws, [42, 22]);
        return ws;
    }

    function addDeptSheet(wb, m) {
        const ws = wb.addWorksheet('Departments');
        const headerRow = ws.addRow(['Department', 'Revenue (EGP)', 'Direct Revenue (EGP)', 'Unique Patients', 'Visits (patient × day)', 'Is Medication Dept']);
        styleHeaderRow(headerRow);
        m.deptList.forEach(d => ws.addRow([d.name, Math.round(d.revenue), Math.round(d.directRevenue || 0), d.patients, d.visits || 0, d.isMed ? 'Yes' : 'No']));
        autoWidth(ws, [34, 18, 20, 16, 20, 16]);
        return ws;
    }
    /* Surgery vs Endoscopy split (department 9 العمليات; older tagged الجراحات rows too). Same numbers as the dashboard card. */
    function surgeryRows(m) {
        const out = [];
        (m.deptList || []).filter(d => d.kinds).forEach(d => {
            [['surgery', 'Surgery (جراحه)'], ['endoscopy', 'Endoscopy (مناظير)'], ['untagged', 'Untagged (no choice saved)']].forEach(([k, label]) => {
                const o = d.kinds[k];
                if (k === 'untagged' && !(o.value || o.patients)) return;
                out.push({ dept: d.name, kind: label, revenue: o.value, patients: o.patients, visits: o.visits || 0 });
            });
            out.push({ dept: d.name, kind: 'Department total', revenue: d.revenue, patients: d.patients, visits: d.visits || 0, total: true });
        });
        return out;
    }
    function addSurgerySheet(wb, m) {
        const ws = wb.addWorksheet('Surgeries');
        styleHeaderRow(ws.addRow(['Department', 'Service kind', 'Revenue (EGP)', 'Unique Patients', 'Visits (patient × day)']));
        const rows = surgeryRows(m);
        rows.forEach(r => { const row = ws.addRow([r.dept, r.kind, Math.round(r.revenue), r.patients, r.visits]); if (r.total) row.font = { bold: true }; });
        if (!rows.length) ws.addRow(['No surgery / endoscopy tagged entries in this period']);
        else {
            ws.addRow([]);
            const n = ws.addRow(['Note: a patient with both a surgery and an endoscopy is counted in each kind but once in the department total.']);
            n.font = { italic: true, color: { argb: 'FF64748B' } };
        }
        autoWidth(ws, [30, 30, 18, 18, 22]);
        return ws;
    }
    function addCategorySheet(wb, m) {
        const ws = wb.addWorksheet('Financial Categories');
        const headerRow = ws.addRow(['Category', 'Revenue (EGP)', 'Unique Patients', 'Visits (patient × day)']);
        styleHeaderRow(headerRow);
        m.catList.forEach(c => {
            ws.addRow([c.name, Math.round(c.revenue), c.patients, c.visits || 0]);
            if (c.name === CASH_PARENT_LABEL && m.cashSplit && m.cashSplit.parts.some(p => p.revenue)) {
                m.cashSplit.parts.forEach(p => {
                    const r = ws.addRow(['    └ ' + p.label + (p.kind === 'economy' && p.defaultCount ? ` (incl. ${p.defaultCount} by default rule)` : ''), Math.round(p.revenue), p.patients, p.visits || 0]);
                    r.font = { italic: true, color: { argb: 'FF475569' } };
                    (p.depts || []).forEach(d => {
                        const dr = ws.addRow(['          · ' + d.name + ` (${d.share.toFixed(1)}%)`, Math.round(d.revenue), d.patients, '']);
                        dr.font = { italic: true, color: { argb: 'FF94A3B8' } };
                    });
                });
            }
        });
        autoWidth(ws, [52, 18, 16, 20]);
        return ws;
    }

    function addMedByDeptSheet(wb, m) {
        const ws = wb.addWorksheet('Medication by Department');
        const headerRow = ws.addRow(['Department', 'Source', 'Medication Revenue (EGP)', 'Patients']);
        styleHeaderRow(headerRow);
        (m.medByDept || []).forEach(d => ws.addRow([
            d.name,
            d.source === 'pharmacy' ? 'Pharmacy (full revenue)' : 'Tagged "دواء"',
            Math.round(d.revenue),
            d.patients,
        ]));
        ws.addRow([]);
        const totalRow = ws.addRow(['Total Medication Revenue', '', Math.round(m.medByDeptTotal || 0), '']);
        totalRow.font = { bold: true };
        autoWidth(ws, [30, 24, 24, 12]);
        return ws;
    }

    function addDailySheet(wb, m) {
        const ws = wb.addWorksheet('Daily Breakdown');
        const headerRow = ws.addRow(['Date', 'Revenue (EGP)', 'Patients']);
        styleHeaderRow(headerRow);
        m.dayList.forEach(d => ws.addRow([d.date, Math.round(d.revenue), d.patients]));
        autoWidth(ws, [16, 18, 12]);
        return ws;
    }

    async function addChartsSheet(wb, chartKeys, titles) {
        const ws = wb.addWorksheet('Charts');
        let rowCursor = 1;
        chartKeys.forEach((key, i) => {
            const chart = charts[key];
            if (!chart) return;
            try {
                const b64 = chart.toBase64Image();
                const imgId = wb.addImage({ base64: b64, extension: 'png' });
                ws.getCell(`A${rowCursor}`).value = titles[i] || key;
                ws.getCell(`A${rowCursor}`).font = { bold: true, size: 12 };
                ws.addImage(imgId, {
                    tl: { col: 0, row: rowCursor },
                    ext: { width: 560, height: 300 },
                });
                rowCursor += 18; // leave room for the image before the next chart title
            } catch (e) { console.warn('Chart image export failed for', key, e); }
        });
        ws.getColumn(1).width = 90;
        return ws;
    }

    async function exportDashboardWorkbook(m, label, filenamePrefix) {
        const ExcelJS = await ensureExcelJS();
        if (!ExcelJS) { window.showToast ? window.showToast('Excel export library failed to load', 'error') : alert('Excel export library failed to load'); return; }
        const wb = new ExcelJS.Workbook();
        wb.creator = 'Revenue Dashboard';
        wb.created = new Date();

        addKPISheet(wb, m, label);
        addDeptSheet(wb, m);
        addSurgerySheet(wb, m);
        addCategorySheet(wb, m);
        addMedByDeptSheet(wb, m);
        addDailySheet(wb, m);
        await addChartsSheet(
            wb,
            ['revByDept', 'patDist', 'trend', 'med', 'top5', 'cat'],
            ['Revenue by Department', 'Patient Distribution', 'Revenue Trend', 'Medication vs Other Revenue', 'Top 5 Departments', 'Revenue by Category']
        );

        const buffer = await wb.xlsx.writeBuffer();
        downloadWorkbookBuffer(buffer, `${filenamePrefix}_${localISODate()}.xlsx`);
    }

    async function exportCompareWorkbook() {
        if (!lastCompare) { window.showToast ? window.showToast('Run a comparison first', 'error') : alert('Run a comparison first'); return; }
        const ExcelJS = await ensureExcelJS();
        if (!ExcelJS) { window.showToast ? window.showToast('Excel export library failed to load', 'error') : alert('Excel export library failed to load'); return; }
        const { mA, mB, daysA, daysB, wdA: wdA_, wdB: wdB_, labelA, labelB, fromA, fromB, toA: toA_, toB: toB_ } = lastCompare;
        const wdA = wdA_ || daysA, wdB = wdB_ || daysB;
        const toA = toA_ || fromA, toB = toB_ || fromB;
        // Per-department working-day divisor for the department sheets below
        // (see dept-normalization.js) — falls back to the page-wide wdA/wdB
        // if that module isn't loaded.
        function deptWdA(name) { return window.DeptNormalization ? window.DeptNormalization.computeWorkingDays(name, fromA, toA) : wdA; }
        function deptWdB(name) { return window.DeptNormalization ? window.DeptNormalization.computeWorkingDays(name, fromB, toB) : wdB; }
        const wb = new ExcelJS.Workbook();
        wb.creator = 'Revenue Dashboard';
        wb.created = new Date();

        const ws = wb.addWorksheet('Comparison Summary');
        ws.mergeCells('A1:D1');
        ws.getCell('A1').value = `Period Comparison — A: ${labelA}  vs  B: ${labelB}`;
        ws.getCell('A1').font = { bold: true, size: 14 };
        ws.addRow([]);
        const hdr = ws.addRow(['Metric', `Period A (${daysA}d cal / ${wdA}d work)`, `Period B (${daysB}d cal / ${wdB}d work)`, 'Diff (A-B)']);
        styleHeaderRow(hdr);
        const avgRevA    = mA.totalRevenue / wdA,    avgRevB    = mB.totalRevenue / wdB;
        const avgVisitsA = (mA.totalVisits||0) / wdA, avgVisitsB = (mB.totalVisits||0) / wdB;
        const avgPatsA   = mA.totalPatients / wdA,   avgPatsB   = mB.totalPatients / wdB;
        const rows = [
            ['Total Revenue (EGP)', Math.round(mA.totalRevenue), Math.round(mB.totalRevenue), Math.round(mA.totalRevenue - mB.totalRevenue)],
            ['Revenue / Working Day (EGP)', Math.round(avgRevA), Math.round(avgRevB), Math.round(avgRevA - avgRevB)],
            ['Total Visits (patient × day)', mA.totalVisits||0, mB.totalVisits||0, (mA.totalVisits||0) - (mB.totalVisits||0)],
            ['Visits / Working Day', avgVisitsA.toFixed(1), avgVisitsB.toFixed(1), (avgVisitsA - avgVisitsB).toFixed(1)],
            ['Total Unique Patients', mA.totalPatients, mB.totalPatients, mA.totalPatients - mB.totalPatients],
            ['Unique Patients / Working Day', avgPatsA.toFixed(1), avgPatsB.toFixed(1), (avgPatsA - avgPatsB).toFixed(1)],
            ['Medication Revenue (EGP)', Math.round(mA.medRevenue), Math.round(mB.medRevenue), Math.round(mA.medRevenue - mB.medRevenue)],
            ['Revenue per Patient (EGP)', Math.round(mA.revPerPat), Math.round(mB.revPerPat), Math.round(mA.revPerPat - mB.revPerPat)],
        ];
        rows.forEach(r => ws.addRow(r));
        autoWidth(ws, [30, 24, 24, 20]);

        /* Per-department comparison — revenue figures are the MERGED total
         * (direct entries + services delivered under Economy attributed to
         * this department), same figure shown on the dashboard cards. The
         * "الاقتصادي" department's own row here is its raw bucket total,
         * shown for reference — it is a breakdown source, not additional
         * money on top of the other rows. */
        const ws2 = wb.addWorksheet('Departments A vs B');
        const hdr2 = ws2.addRow(['Department', 'Revenue A (EGP)', 'Revenue B (EGP)', 'Diff (EGP)', 'Visits A (actual)', 'Visits A/wd', 'Visits B (actual)', 'Visits B/wd', 'Unique Patients A (actual)', 'Patients A/wd', 'Unique Patients B (actual)', 'Patients B/wd']);
        styleHeaderRow(hdr2);
        const deptMapB = Object.fromEntries((mB.deptList || []).map(d => [d.id, d]));
        const seen = new Set();
        (mA.deptList || []).forEach(dA => {
            const dB = deptMapB[dA.id] || { revenue: 0, patients: 0, dailyPats: {} };
            seen.add(dA.id);
            const wA = deptWdA(dA.name), wB = deptWdB(dA.name);
            const aVisitsRaw = Object.values(dA.dailyPats || {}).reduce((s, v) => s + v, 0);
            const bVisitsRaw = Object.values(dB.dailyPats || {}).reduce((s, v) => s + v, 0);
            const aVisits = aVisitsRaw / wA;
            const bVisits = bVisitsRaw / wB;
            const aPatsRaw = dA.patients || 0, bPatsRaw = dB.patients || 0;
            ws2.addRow([dA.name, Math.round(dA.revenue), Math.round(dB.revenue), Math.round(dA.revenue - dB.revenue),
                aVisitsRaw, aVisits.toFixed(1), bVisitsRaw, bVisits.toFixed(1), aPatsRaw, (aPatsRaw / wA).toFixed(1), bPatsRaw, (bPatsRaw / wB).toFixed(1)]);
        });
        (mB.deptList || []).filter(d => !seen.has(d.id)).forEach(dB => {
            const wB = deptWdB(dB.name);
            const bVisitsRaw = Object.values(dB.dailyPats || {}).reduce((s, v) => s + v, 0);
            const bVisits = bVisitsRaw / wB;
            const bPatsRaw = dB.patients || 0;
            ws2.addRow([dB.name, 0, Math.round(dB.revenue), Math.round(-dB.revenue),
                0, '0.0', bVisitsRaw, bVisits.toFixed(1), 0, '0.0', bPatsRaw, (bPatsRaw / wB).toFixed(1)]);
        });
        autoWidth(ws2, [34, 18, 18, 18, 16, 14, 16, 14, 22, 16, 22, 16]);

        /* Surgeries: surgery vs endoscopy, both periods (same figures as the dashboard card and the PowerPoint slide). */
        {
            const wsS = wb.addWorksheet('Surgeries A vs B');
            styleHeaderRow(wsS.addRow(['Department', 'Service kind', 'Revenue A (EGP)', 'Revenue B (EGP)', 'Diff (EGP)', 'Unique Patients A', 'Unique Patients B', 'Visits A', 'Visits B']));
            const ra = surgeryRows(mA), rb = surgeryRows(mB);
            const keys = [...new Set([...ra, ...rb].map(r => r.dept + '|' + r.kind))];
            keys.forEach(k => {
                const a = ra.find(r => r.dept + '|' + r.kind === k) || { revenue: 0, patients: 0, visits: 0 };
                const b = rb.find(r => r.dept + '|' + r.kind === k) || { revenue: 0, patients: 0, visits: 0 };
                const [dept, kind] = k.split('|');
                const row = wsS.addRow([dept, kind, Math.round(a.revenue), Math.round(b.revenue), Math.round(a.revenue - b.revenue), a.patients, b.patients, a.visits, b.visits]);
                if (kind === 'Department total') row.font = { bold: true };
            });
            if (!keys.length) wsS.addRow(['No surgery / endoscopy tagged entries in either period']);
            autoWidth(wsS, [30, 30, 18, 18, 16, 18, 18, 12, 12]);
        }

        /* Same per-department comparison, but revenue excludes each
         * department's Economy-attributed share (directRevenue only) —
         * mirrors the "excluding Economy revenue attribution" table on
         * the dashboard. Visits/patients are unchanged from ws2. */
        const ws2b = wb.addWorksheet('Departments A vs B (excl Economy)');
        const hdr2b = ws2b.addRow(['Department', 'Direct Revenue A (EGP)', 'Direct Revenue B (EGP)', 'Diff (EGP)', 'Visits A (actual)', 'Visits A/wd', 'Visits B (actual)', 'Visits B/wd', 'Unique Patients A (actual)', 'Patients A/wd', 'Unique Patients B (actual)', 'Patients B/wd']);
        styleHeaderRow(hdr2b);
        const seenEx = new Set();
        (mA.deptList || []).forEach(dA => {
            const dB = deptMapB[dA.id] || { directRevenue: 0, patients: 0, dailyPats: {} };
            seenEx.add(dA.id);
            const wA = deptWdA(dA.name), wB = deptWdB(dA.name);
            const aVisitsRaw = Object.values(dA.dailyPats || {}).reduce((s, v) => s + v, 0);
            const bVisitsRaw = Object.values(dB.dailyPats || {}).reduce((s, v) => s + v, 0);
            const aVisits = aVisitsRaw / wA;
            const bVisits = bVisitsRaw / wB;
            const aPatsRaw = dA.patients || 0, bPatsRaw = dB.patients || 0;
            ws2b.addRow([dA.name, Math.round(dA.directRevenue || 0), Math.round(dB.directRevenue || 0), Math.round((dA.directRevenue || 0) - (dB.directRevenue || 0)),
                aVisitsRaw, aVisits.toFixed(1), bVisitsRaw, bVisits.toFixed(1), aPatsRaw, (aPatsRaw / wA).toFixed(1), bPatsRaw, (bPatsRaw / wB).toFixed(1)]);
        });
        (mB.deptList || []).filter(d => !seenEx.has(d.id)).forEach(dB => {
            const wB = deptWdB(dB.name);
            const bVisitsRaw = Object.values(dB.dailyPats || {}).reduce((s, v) => s + v, 0);
            const bVisits = bVisitsRaw / wB;
            const bPatsRaw = dB.patients || 0;
            ws2b.addRow([dB.name, 0, Math.round(dB.directRevenue || 0), Math.round(-(dB.directRevenue || 0)),
                0, '0.0', bVisitsRaw, bVisits.toFixed(1), 0, '0.0', bPatsRaw, (bPatsRaw / wB).toFixed(1)]);
        });
        autoWidth(ws2b, [34, 20, 20, 18, 16, 14, 16, 14, 22, 16, 22, 16]);

        /* Per-department comparison split by financial category group —
         * "state" = financial_category_id 1/4/6 (STATE_FUNDED_CAT_IDS),
         * "other" = every other category. Mirrors the two new tables in
         * the on-screen Period Comparison panel. Rows with zero activity
         * in both periods for a given group are skipped, same as on-screen. */
        const splitMapBx = Object.fromEntries((mB.deptCatSplitList || []).map(d => [d.id, d]));
        const splitIdsAx = new Set((mA.deptCatSplitList || []).map(d => d.id));
        function writeSplitSheet(title, group) {
            const ws = wb.addWorksheet(title);
            ws.mergeCells('A1:D1');
            ws.getCell('A1').value = group === 'state'
                ? `State-Funded Entries Only (${STATE_FUNDED_LABEL})`
                : 'All Other Financial Categories';
            ws.getCell('A1').font = { bold: true, size: 12 };
            const hdr = ws.addRow(['Department', 'Revenue A/wd (EGP)', 'Revenue B/wd (EGP)', 'Diff (EGP)', 'Visits A/wd', 'Visits B/wd', 'Patients A/wd', 'Patients B/wd']);
            styleHeaderRow(hdr);
            const seenSplit = new Set();
            (mA.deptCatSplitList || []).forEach(dA => {
                const dB = splitMapBx[dA.id] || { state: { revenue: 0, patients: 0, visits: 0 }, other: { revenue: 0, patients: 0, visits: 0 } };
                seenSplit.add(dA.id);
                const nm = deptName(dA.id);
                const wA = deptWdA(nm), wB = deptWdB(nm);
                const a = dA[group], b = dB[group];
                const aRev = a.revenue / wA, bRev = b.revenue / wB;
                const aVisits = a.visits / wA, bVisits = b.visits / wB;
                const aPats = a.patients / wA, bPats = b.patients / wB;
                if (!aRev && !bRev && !aVisits && !bVisits && !aPats && !bPats) return;
                ws.addRow([nm, Math.round(aRev), Math.round(bRev), Math.round(aRev - bRev),
                    aVisits.toFixed(1), bVisits.toFixed(1), aPats.toFixed(1), bPats.toFixed(1)]);
            });
            (mB.deptCatSplitList || []).filter(d => !seenSplit.has(d.id)).forEach(dB => {
                const nm = deptName(dB.id);
                const wB = deptWdB(nm);
                const b = dB[group];
                const bRev = b.revenue / wB, bVisits = b.visits / wB, bPats = b.patients / wB;
                if (!bRev && !bVisits && !bPats) return;
                ws.addRow([nm, 0, Math.round(bRev), Math.round(-bRev),
                    '0.0', bVisits.toFixed(1), '0.0', bPats.toFixed(1)]);
            });
            autoWidth(ws, [34, 18, 18, 18, 14, 14, 14, 14]);
        }
        writeSplitSheet('Dept — State-Funded', 'state');
        writeSplitSheet('Dept — Other Categories', 'other');

        /* Chart image of the comparison bar chart, if rendered */
        if (charts.compare) {
            const ws3 = wb.addWorksheet('Comparison Chart');
            try {
                const b64 = charts.compare.toBase64Image();
                const imgId = wb.addImage({ base64: b64, extension: 'png' });
                ws3.addImage(imgId, { tl: { col: 0, row: 0 }, ext: { width: 640, height: 340 } });
            } catch (e) { console.warn('Compare chart export failed', e); }
        }

        const buffer = await wb.xlsx.writeBuffer();
        downloadWorkbookBuffer(buffer, `dashboard_comparison_${localISODate()}.xlsx`);
    }

    /* ── June economy-attribution fix panel ──────────────────────────────
       Lets an admin manually tag untagged Economy-department entries with
       the department that actually delivered the service, using the real
       breakdown data they've since obtained for June — instead of relying
       on any statistical estimate. Writes economy_actual_department_id
       directly on the revenue_entries rows, so those rows become genuinely
       "tagged" from then on (same as entries the tagging feature captures
       going forward) rather than falling into the single-department
       fallback bucket. */
    async function juneFixLoad() {
        const jf = state.juneFix;
        jf.loading = true; jf.error = null;
        renderJuneFixPanel();
        try {
            const econDept = depts.find(d => isEconomyDept(d.name_ar));
            if (!econDept) throw new Error('Economy department not found in the departments table.');
            const headers = window.getHeaders ? window.getHeaders() : {};
            const url = `${SUPABASE_URL}/rest/v1/revenue_entries` +
                `?select=id,revenue_date,total_value,patient_id,is_refunded` +
                `&economy_actual_department_id=is.null` +
                `&revenue_date=gte.${jf.from}&revenue_date=lte.${jf.to}` +
                `&or=(department_id.eq.${econDept.id},sub_department_id.eq.${econDept.id})` +
                `&order=revenue_date.asc`;
            const rows = await fetchAllPages(url, headers);
            jf.rows = rows.filter(r => r.is_refunded !== true);
            jf.assignments = {};
            jf.checked = {};
        } catch (err) {
            jf.error = err.message || String(err);
        } finally {
            jf.loading = false;
            renderJuneFixPanel();
        }
    }

    async function juneFixSave() {
        const jf = state.juneFix;
        const ids = Object.keys(jf.assignments);
        if (!ids.length) return;
        if (getUserRole() !== 'admin') {
            jf.error = 'Admin role required to save changes.';
            renderJuneFixPanel();
            return;
        }
        jf.saving = true; jf.error = null;
        renderJuneFixPanel();
        const headers = {
            ...(window.getHeaders ? window.getHeaders() : {}),
            'Content-Type': 'application/json',
            'Prefer': 'return=minimal',
        };
        let failed = 0;
        for (const id of ids) {
            const realId = jf.assignments[id];
            try {
                await axios.patch(
                    `${SUPABASE_URL}/rest/v1/revenue_entries?id=eq.${id}`,
                    { economy_actual_department_id: realId },
                    { headers }
                );
            } catch (err) {
                failed++;
            }
        }
        jf.saving = false;
        if (failed) {
            jf.error = `${failed} of ${ids.length} update(s) failed — check your connection/permissions and hit Save again (already-saved rows are harmless to resend).`;
        } else {
            jf.rows = jf.rows.filter(r => jf.assignments[r.id] === undefined);
            jf.assignments = {};
            jf.checked = {};
        }
        renderJuneFixPanel();
        if (!failed) window.loadDashboard(); // refresh main dashboard so newly-tagged entries show up
    }

    function renderJuneFixPanel() {
        const el = document.getElementById('dbJuneFix');
        if (!el) return;
        const jf = state.juneFix;
        if (!jf.open) { el.classList.add('hidden'); el.innerHTML = ''; return; }
        el.classList.remove('hidden');

        const deptOptions = depts.filter(d => !isEconomyDept(d.name_ar));
        const assignedCount = Object.keys(jf.assignments).length;

        el.innerHTML = `
        <div class="bg-white rounded-xl shadow-sm overflow-hidden">
            <div class="db-section-hdr-amber flex items-center justify-between flex-wrap gap-2">
                <div class="flex items-center gap-2">
                    <i class="ri-tools-line text-white/80"></i>
                    <span class="font-bold">Fix Economy Entries — Real Department Attribution</span>
                </div>
                <button onclick="window._db.closeJuneFix()"
                    class="text-white/70 hover:text-white text-sm px-3 py-1 border border-white/30 rounded-full">✕ Close</button>
            </div>

            <div class="p-4 border-b border-gray-100 flex flex-wrap items-end gap-3">
                <div>
                    <label class="text-xs text-gray-500 block mb-1">From</label>
                    <input type="date" value="${jf.from}" onchange="window._db.juneFixSetFrom(this.value)"
                        class="text-xs border border-gray-300 rounded px-2 py-1.5 shadow-sm"/>
                </div>
                <div>
                    <label class="text-xs text-gray-500 block mb-1">To</label>
                    <input type="date" value="${jf.to}" onchange="window._db.juneFixSetTo(this.value)"
                        class="text-xs border border-gray-300 rounded px-2 py-1.5 shadow-sm"/>
                </div>
                <button onclick="window._db.juneFixReload()"
                    class="px-4 py-1.5 rounded-lg text-sm font-medium bg-indigo-600 text-white hover:bg-indigo-700">
                    Load Entries
                </button>
                <p class="text-xs text-gray-400 flex-1 min-w-[200px]">
                    Shows Economy-department entries in this range with no real department tagged yet.
                    Assign each one (or select several and bulk-assign) to the department that actually
                    delivered the service, then Save — this writes directly to the entry, it's not an estimate.
                </p>
            </div>

            ${jf.error ? `
            <div class="bg-red-50 border-b border-red-200 px-4 py-2 text-xs text-red-700">${jf.error}</div>` : ''}

            ${jf.loading ? `
            <div class="text-center text-gray-400 py-10 animate-pulse">Loading entries…</div>` : `

            <div class="p-4 border-b border-gray-100 flex flex-wrap items-center gap-2 bg-amber-50/40">
                <label class="flex items-center gap-1 text-xs text-gray-600">
                    <input type="checkbox" onchange="window._db.juneFixToggleAll(this.checked)"/> Select all
                </label>
                <select onchange="window._db.juneFixSetBulkDept(this.value)"
                    class="text-xs border border-gray-300 rounded px-2 py-1.5">
                    <option value="">Bulk-assign selected to…</option>
                    ${deptOptions.map(d => `<option value="${d.id}">${d.name_ar}</option>`).join('')}
                </select>
                <button onclick="window._db.juneFixBulkApply()"
                    class="px-3 py-1.5 rounded-lg text-xs font-medium bg-gray-700 text-white hover:bg-gray-800">
                    Apply to Checked
                </button>
                <span class="text-xs text-gray-400 ml-auto">${jf.rows.length} untagged entr${jf.rows.length === 1 ? 'y' : 'ies'} · ${assignedCount} assigned so far</span>
            </div>

            <div class="overflow-y-auto" style="max-height:420px">
                <table class="w-full text-sm">
                    <thead class="sticky top-0 bg-white shadow-sm">
                        <tr class="border-b border-gray-200">
                            <th class="w-8 py-2 px-3"></th>
                            <th class="text-left py-2 px-3 font-semibold text-gray-600">Date</th>
                            <th class="text-right py-2 px-3 font-semibold text-gray-600">Value (EGP)</th>
                            <th class="text-left py-2 px-3 font-semibold text-gray-600">Patient ID</th>
                            <th class="text-left py-2 px-3 font-semibold text-gray-600">Actual Department</th>
                        </tr>
                    </thead>
                    <tbody class="divide-y divide-gray-50">
                        ${jf.rows.length ? jf.rows.map(r => `
                        <tr class="${jf.assignments[r.id] ? 'bg-emerald-50/40' : ''}">
                            <td class="py-1.5 px-3 text-center">
                                <input type="checkbox" ${jf.checked[r.id] ? 'checked' : ''}
                                    onchange="window._db.juneFixToggleRow('${r.id}', this.checked)"/>
                            </td>
                            <td class="py-1.5 px-3 text-gray-700">${r.revenue_date}</td>
                            <td class="py-1.5 px-3 text-right font-medium text-gray-800">${fmt(r.total_value)}</td>
                            <td class="py-1.5 px-3 text-gray-500">${r.patient_id || '—'}</td>
                            <td class="py-1.5 px-3">
                                <select onchange="window._db.juneFixSetDept('${r.id}', this.value)"
                                    class="text-xs border border-gray-300 rounded px-2 py-1 w-full max-w-[220px]">
                                    <option value="">— choose —</option>
                                    ${deptOptions.map(d => `<option value="${d.id}" ${jf.assignments[r.id] === d.id ? 'selected' : ''}>${d.name_ar}</option>`).join('')}
                                </select>
                            </td>
                        </tr>`).join('') : `
                        <tr><td colspan="5" class="text-center text-gray-400 py-6">No untagged Economy entries in this range.</td></tr>`}
                    </tbody>
                </table>
            </div>

            <div class="p-4 flex items-center gap-3">
                <button onclick="window._db.juneFixSave()" ${assignedCount === 0 || jf.saving ? 'disabled' : ''}
                    class="px-5 py-2 rounded-lg text-sm font-medium text-white flex items-center gap-1
                           ${assignedCount === 0 || jf.saving ? 'bg-gray-300 cursor-not-allowed' : 'bg-emerald-600 hover:bg-emerald-700'}">
                    <i class="ri-save-line"></i> ${jf.saving ? 'Saving…' : `Save ${assignedCount} Assignment${assignedCount === 1 ? '' : 's'}`}
                </button>
                <p class="text-xs text-gray-400">Only rows you've assigned a department to are written; everything else is left untouched.</p>
            </div>`}
        </div>`;
    }

    window._db = {
        toggleEl(id) { document.getElementById(id)?.classList.toggle('hidden'); },
        toggleCompareOutliers() {
            if (!canCompare() || !lastCompare) return;
            cmpExcludeOutliers = !cmpExcludeOutliers;
            const { fromA, toA, fromB, toB } = lastCompare;
            renderComparePanel(lastCompare.mA, lastCompare.mB, lastCompare.daysA, lastCompare.daysB,
                lastCompare.labelA, lastCompare.labelB, lastCompare.wdA, lastCompare.wdB, fromA, fromB, toA, toB);
        },
        setPeriod(p) {
            state.period = p;
            document.getElementById('dbCustomRange')?.classList.toggle('hidden', p !== 'custom');
            document.querySelectorAll('.db-pill').forEach(b => {
                b.classList.toggle('p-active', b.getAttribute('onclick').includes("'" + p + "'"));
            });
            if (p !== 'custom') window.loadDashboard();
        },
        setCustom() {
            state.customFrom = document.getElementById('dbFrom')?.value;
            state.customTo   = document.getElementById('dbTo')?.value;
            if (state.customFrom && state.customTo) window.loadDashboard();
        },
        setTrend(metric) {
            state.trendMetric = metric;
            document.querySelectorAll('.db-tab').forEach(b => {
                b.classList.toggle('t-active', b.getAttribute('onclick').includes("'" + metric + "'"));
            });
            if (charts.trend && entries.length) {
                const m = computeMetricsFull(entries);
                const isRev = metric === 'revenue';
                charts.trend.data.datasets[0].label = isRev ? 'Revenue (EGP)' : 'Patient Count';
                charts.trend.data.datasets[0].data  = m.dayList.map(d => isRev ? d.revenue : d.patients);
                charts.trend.update();
            }
        },
        openDeep(deptId) {
            state.deepDeptId = deptId;
            document.querySelectorAll('.db-dept-card').forEach(c => {
                const oc = c.getAttribute('onclick') || '';
                c.classList.toggle('dd-active', oc.includes('(' + deptId + ')'));
            });
            if (entries.length) renderDeepDive(deptId, computeMetricsFull(entries), lastWorkingDays);
        },
        closeDeep() {
            state.deepDeptId = null;
            document.getElementById('dbDeep')?.classList.add('hidden');
            document.querySelectorAll('.db-dept-card').forEach(c => c.classList.remove('dd-active'));
        },

        /* ── Full-data Excel export ── */
        async exportExcel() {
            if (!lastMetrics) { window.showToast ? window.showToast('No data loaded yet', 'error') : alert('No data loaded yet'); return; }
            const btn = document.getElementById('dbExportBtn');
            if (btn) { btn.disabled = true; btn.innerHTML = '<i class="ri-loader-4-line animate-spin"></i> Exporting…'; }
            try {
                await exportDashboardWorkbook(lastMetrics, lastPeriodLabel, 'dashboard');
            } catch (e) {
                console.error('Dashboard export failed', e);
                window.showToast ? window.showToast('Export failed', 'error') : alert('Export failed: ' + (e.message || e));
            } finally {
                if (btn) { btn.disabled = false; btn.innerHTML = '<i class="ri-file-excel-2-line"></i> Export Excel'; }
            }
        },
        async exportCompareExcel() {
            if (!canCompare()) { denyCompare(); return; }
            try {
                await exportCompareWorkbook();
            } catch (e) {
                console.error('Comparison export failed', e);
                window.showToast ? window.showToast('Export failed', 'error') : alert('Export failed: ' + (e.message || e));
            }
        },

        /* ── Performance Review PowerPoint export (period comparison) ──
         * Reuses the exact same lastCompare state as exportCompareExcel —
         * set Period A/B once on screen, this and the Excel export both
         * read the same numbers. See pptx-export.js for what's covered. */
        async exportComparePowerpoint() {
            if (!canCompare()) { denyCompare(); return; }
            if (!window.PptxExport) { alert('PowerPoint export module (pptx-export.js) not loaded.'); return; }
            if (!lastCompare) { window.showToast ? window.showToast('Run a comparison first', 'error') : alert('Run a comparison first'); return; }
            const btn = document.getElementById('dbExportPptxBtn');
            if (btn) { btn.disabled = true; btn.innerHTML = '<i class="ri-loader-4-line animate-spin"></i> Exporting…'; }
            try {
                // ICU bed-day % and BMT avg length of stay come from the
                // admissions module — make sure they're loaded (normally
                // already cached by the on-screen table) before building.
                if (!lastCompare.adm) {
                    try { lastCompare.adm = await fetchAdmissionsForCompare(lastCompare.fromA, lastCompare.fromB); }
                    catch (e) { console.warn('Admissions data unavailable for PowerPoint export', e); }
                }
                const payload = window.PptxExport.buildPayloadFromCompare(lastCompare, {
                    deptName,
                    computeWorkingDays: (name, from, to) =>
                        window.DeptNormalization ? window.DeptNormalization.computeWorkingDays(name, from, to) : lastCompare.wdA,
                });
                await window.PptxExport.exportComparePowerpoint(payload, `Performance_Review_${lastCompare.labelA}_vs_${lastCompare.labelB}.pptx`);
            } catch (e) {
                console.error('PowerPoint export failed', e);
                window.showToast ? window.showToast('PowerPoint export failed', 'error') : alert('PowerPoint export failed: ' + (e.message || e));
            } finally {
                if (btn) { btn.disabled = false; btn.innerHTML = '<i class="ri-file-ppt-2-line"></i> Export PowerPoint'; }
            }
        },

        /* ── Compare mode ── */
        toggleCompare() {
            if (!canCompare()) { denyCompare(); return; }
            state.compareMode = !state.compareMode;
            if (!state.compareMode) {
                state.cmpA = { from: null, to: null };
                state.cmpB = { from: null, to: null };
            }
            shellReady = false;   // force full re-render to show/hide input bar
            window.loadDashboard();
        },

        /* ── Special-case working-day overrides (per department, per exact
         * date range) — see dept-normalization.js. This does NOT replace
         * a department's normal rule; it only applies when you explicitly
         * set one, for the exact [from,to] range currently on screen, and
         * stays in effect until cleared. Lightweight prompt() UI on
         * purpose — swap for a proper modal later if desired. */
        promptDeptOverride(deptNameStr) {
            if (!window.DeptNormalization) { alert('Normalization module not loaded.'); return; }
            if (!lastCompare) { alert('Run a comparison first.'); return; }
            const { fromA, toA, fromB, toB } = lastCompare;
            const rule = window.DeptNormalization.ruleFor(deptNameStr);
            const existingA = window.DeptNormalization.getOverride(deptNameStr, fromA, toA);
            const existingB = window.DeptNormalization.getOverride(deptNameStr, fromB, toB);
            const msg =
                `${deptNameStr}\nDefault rule: ${rule.type}` +
                (rule.workingDaysPerMonth ? ` (${rule.workingDaysPerMonth} days/month)` : '') +
                `\n\nEnter the number of days off/holidays to exclude for Period A ` +
                `(${fromA} → ${toA}), or leave blank to clear the override and use the default rule.` +
                (existingA ? `\n[currently overridden: ${existingA.holidayDays} days off]` : '');
            const inA = prompt(msg, existingA ? String(existingA.holidayDays) : '');
            if (inA !== null) {
                if (inA.trim() === '') window.DeptNormalization.clearOverride(deptNameStr, fromA, toA);
                else window.DeptNormalization.setOverride(deptNameStr, fromA, toA, inA.trim());
            }
            const msgB =
                `${deptNameStr}\n\nEnter the number of days off/holidays to exclude for Period B ` +
                `(${fromB} → ${toB}), or leave blank to clear the override and use the default rule.` +
                (existingB ? `\n[currently overridden: ${existingB.holidayDays} days off]` : '');
            const inB = prompt(msgB, existingB ? String(existingB.holidayDays) : '');
            if (inB !== null) {
                if (inB.trim() === '') window.DeptNormalization.clearOverride(deptNameStr, fromB, toB);
                else window.DeptNormalization.setOverride(deptNameStr, fromB, toB, inB.trim());
            }
            // Re-render with the same already-fetched data (no re-fetch needed)
            renderComparePanel(lastCompare.mA, lastCompare.mB, lastCompare.daysA, lastCompare.daysB,
                lastCompare.labelA, lastCompare.labelB, lastCompare.wdA, lastCompare.wdB, fromA, fromB, toA, toB);
        },

        /* ── Top-of-panel working-day divisor control (department dropdown +
         * per-period Apply). Same override storage as promptDeptOverride
         * above, just entered as "target working days" instead of "days
         * off" — this converts one to the other and re-renders. ── */
        selectDeptNorm(deptNameStr) {
            state.deptNormUI.dept = deptNameStr;
            if (!lastCompare) return;
            const { fromA, fromB, toA, toB } = lastCompare;
            renderComparePanel(lastCompare.mA, lastCompare.mB, lastCompare.daysA, lastCompare.daysB,
                lastCompare.labelA, lastCompare.labelB, lastCompare.wdA, lastCompare.wdB, fromA, fromB, toA, toB);
        },
        applyDeptNorm(period) {
            if (!canCompare()) return;
            if (!window.DeptNormalization) { alert('Normalization module not loaded.'); return; }
            if (!lastCompare) { alert('Run a comparison first.'); return; }
            const dept = state.deptNormUI.dept;
            if (!dept) return;
            const { fromA, toA, fromB, toB } = lastCompare;
            const from  = period === 'A' ? fromA : fromB;
            const to    = period === 'A' ? toA   : toB;
            const input = document.getElementById(period === 'A' ? 'dbDeptNormA' : 'dbDeptNormB');
            const raw   = input ? input.value : '';
            const newWd = Number(raw);
            if (raw === '' || Number.isNaN(newWd) || newWd < 0) {
                const msg = 'Enter a valid number of working days.';
                window.showToast ? window.showToast(msg, 'error') : alert(msg);
                return;
            }
            const calDays = window.DeptNormalization.calendarDays(from, to);
            if (newWd > calDays) {
                const msg = `Can't exceed ${calDays} calendar days in this period (${from} → ${to}).`;
                window.showToast ? window.showToast(msg, 'error') : alert(msg);
                return;
            }
            // The override store keeps "days off", not "target working
            // days" — convert so the existing computeWorkingDays()/
            // getOverride() machinery in dept-normalization.js (and the
            // row-level gear-icon override) stays the single source of
            // truth, instead of adding a second parallel storage scheme.
            const holidayDays = Math.max(0, calDays - newWd);
            window.DeptNormalization.setOverride(dept, from, to, holidayDays);
            renderComparePanel(lastCompare.mA, lastCompare.mB, lastCompare.daysA, lastCompare.daysB,
                lastCompare.labelA, lastCompare.labelB, lastCompare.wdA, lastCompare.wdB, fromA, fromB, toA, toB);
            const okMsg = `${dept} — Period ${period} normalized to ${newWd} working days.`;
            window.showToast ? window.showToast(okMsg, 'success') : null;
        },
        clearDeptNorm(period) {
            if (!window.DeptNormalization || !lastCompare) return;
            const dept = state.deptNormUI.dept;
            if (!dept) return;
            const { fromA, toA, fromB, toB } = lastCompare;
            const from = period === 'A' ? fromA : fromB;
            const to   = period === 'A' ? toA   : toB;
            window.DeptNormalization.clearOverride(dept, from, to);
            renderComparePanel(lastCompare.mA, lastCompare.mB, lastCompare.daysA, lastCompare.daysB,
                lastCompare.labelA, lastCompare.labelB, lastCompare.wdA, lastCompare.wdB, fromA, fromB, toA, toB);
        },

        /* ── Top-of-panel working-day divisor control — WHOLE PERIOD ──────
         * Edits the blended, all-departments-combined wdA/wdB divisor for
         * Period A or B directly (see setPageWorkingDays() /
         * computeWorkingDays() above). Independent of per-department
         * normalization (applyDeptNorm above) — this only changes the
         * divisor behind the overview KPIs, and recalculates both
         * periods' normalized totals on Apply without re-fetching data. */
        applyPageNorm(period) {
            if (!lastCompare) { alert('Run a comparison first.'); return; }
            const { fromA, toA, fromB, toB } = lastCompare;
            const from = period === 'A' ? fromA : fromB;
            const to   = period === 'A' ? toA   : toB;
            const input = document.getElementById(period === 'A' ? 'dbPageNormA' : 'dbPageNormB');
            const raw   = input ? input.value : '';
            const newWd = Number(raw);
            if (raw === '' || Number.isNaN(newWd) || newWd < 0) {
                const msg = 'Enter a valid number of working days.';
                window.showToast ? window.showToast(msg, 'error') : alert(msg);
                return;
            }
            const calDays = computeDays(from, to);
            if (newWd > calDays) {
                const msg = `Can't exceed ${calDays} calendar days in this period (${from} → ${to}).`;
                window.showToast ? window.showToast(msg, 'error') : alert(msg);
                return;
            }
            setPageWorkingDays(from, to, newWd);
            // Recompute BOTH periods' divisors — the one just edited picks
            // up the new override, the other is unaffected but re-derived
            // for consistency — then re-render so every blended normalized
            // total (overview KPIs, insights, header tags) reflects it.
            const wdA = computeWorkingDays(fromA, toA);
            const wdB = computeWorkingDays(fromB, toB);
            lastCompare.wdA = wdA;
            lastCompare.wdB = wdB;
            renderComparePanel(lastCompare.mA, lastCompare.mB, lastCompare.daysA, lastCompare.daysB,
                lastCompare.labelA, lastCompare.labelB, wdA, wdB, fromA, fromB, toA, toB);
            const okMsg = `Whole-period normalization — Period ${period} set to ${newWd} working days.`;
            window.showToast ? window.showToast(okMsg, 'success') : null;
        },
        clearPageNorm(period) {
            if (!lastCompare) return;
            const { fromA, toA, fromB, toB } = lastCompare;
            const from = period === 'A' ? fromA : fromB;
            const to   = period === 'A' ? toA   : toB;
            clearPageWorkingDays(from, to);
            const wdA = computeWorkingDays(fromA, toA);
            const wdB = computeWorkingDays(fromB, toB);
            lastCompare.wdA = wdA;
            lastCompare.wdB = wdB;
            renderComparePanel(lastCompare.mA, lastCompare.mB, lastCompare.daysA, lastCompare.daysB,
                lastCompare.labelA, lastCompare.labelB, wdA, wdB, fromA, fromB, toA, toB);
        },

        async runCompare() {
            if (!canCompare()) { denyCompare(); return; }
            const fromA = document.getElementById('dbCmpFromA')?.value;
            const toA   = document.getElementById('dbCmpToA')?.value;
            const fromB = document.getElementById('dbCmpFromB')?.value;
            const toB   = document.getElementById('dbCmpToB')?.value;
            if (!fromA || !toA || !fromB || !toB) {
                alert('Please fill in all four dates before running the comparison.');
                return;
            }
            /* Persist selections so they survive the next re-render */
            state.cmpA = { from: fromA, to: toA };
            state.cmpB = { from: fromB, to: toB };

            const panel = document.getElementById('dbCompare');
            if (panel) {
                panel.classList.remove('hidden');
                panel.innerHTML = `
                    <div class="bg-white rounded-xl shadow-sm p-8 text-center text-gray-400 animate-pulse">
                        <i class="ri-loader-4-line text-3xl"></i>
                        <p class="mt-3 font-medium">Loading comparison data for both periods…</p>
                        <p class="text-xs mt-1">${fmtDate(fromA)} → ${fmtDate(toA)} &nbsp;vs&nbsp; ${fmtDate(fromB)} → ${fmtDate(toB)}</p>
                    </div>`;
                panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }

            try {
                const headers = window.getHeaders ? window.getHeaders() : {};
                const fetchBoth = () => {
                    const base = `${SUPABASE_URL}/rest/v1/revenue_entries?select=${entryCols()}`;
                    return Promise.all([
                        fetchAllPages(`${base}&revenue_date=gte.${fromA}&revenue_date=lte.${toA}&order=revenue_date.asc`, headers),
                        fetchAllPages(`${base}&revenue_date=gte.${fromB}&revenue_date=lte.${toB}&order=revenue_date.asc`, headers),
                    ]);
                };
                let entA, entB;
                try { [entA, entB] = await fetchBoth(); }
                catch (fe) {
                    if (!hasSurgeryKind) throw fe;
                    console.warn('surgery_service_kind column missing — run migration_revenue_updates.sql', fe);
                    hasSurgeryKind = false;
                    [entA, entB] = await fetchBoth();
                }

                if (!entA.length && !entB.length) {
                    if (panel) panel.innerHTML = `
                        <div class="bg-white rounded-xl shadow-sm p-8 text-center text-gray-400">
                            <i class="ri-database-2-line text-3xl"></i>
                            <p class="mt-3 font-medium">No data found for either period.</p>
                        </div>`;
                    return;
                }

                const daysA = computeDays(fromA, toA);
                const daysB = computeDays(fromB, toB);
                // Working days = calendar days minus Fridays minus hardcoded
                // national holidays (see NATIONAL_HOLIDAYS). Used only as the
                // divisor for normalized comparison metrics — raw totals
                // still include everything, including Friday/holiday activity.
                const wdA = computeWorkingDays(fromA, toA);
                const wdB = computeWorkingDays(fromB, toB);
                await loadCashEvidence([entA, entB], headers);
                const mA = computeMetricsFull(entA);
                const mB = computeMetricsFull(entB);
                lastCompare = {
                    mA, mB, daysA, daysB, wdA, wdB, fromA, fromB, toA, toB,
                    labelA: `${fromA} → ${toA}`, labelB: `${fromB} → ${toB}`,
                };
                renderComparePanel(mA, mB, daysA, daysB, lastCompare.labelA, lastCompare.labelB, wdA, wdB, fromA, fromB, toA, toB);
            } catch (err) {
                console.error('Comparison error:', err);
                if (panel) panel.innerHTML = `
                    <div class="bg-white rounded-xl shadow-sm p-8 text-center">
                        <p class="text-red-500 font-semibold">Failed to load comparison data</p>
                        <p class="text-xs text-gray-400 mt-1">${err.message || String(err)}</p>
                        <button onclick="window._db.runCompare()"
                            class="mt-3 px-4 py-2 bg-rose-600 text-white text-sm rounded-lg hover:bg-rose-700">Retry</button>
                    </div>`;
            }
        },

        closeCompare() {
            const panel = document.getElementById('dbCompare');
            if (panel) panel.classList.add('hidden');
        },

        openJuneFix() {
            if (getUserRole() !== 'admin') return;
            state.juneFix.open = true;
            juneFixLoad();
        },
        closeJuneFix() {
            state.juneFix.open = false;
            const panel = document.getElementById('dbJuneFix');
            if (panel) { panel.classList.add('hidden'); panel.innerHTML = ''; }
        },
        juneFixSetFrom(v) { state.juneFix.from = v; },
        juneFixSetTo(v)   { state.juneFix.to   = v; },
        juneFixReload()   { juneFixLoad(); },
        juneFixSetDept(id, deptId) {
            const jf = state.juneFix;
            if (deptId) jf.assignments[id] = parseInt(deptId);
            else delete jf.assignments[id];
        },
        juneFixToggleRow(id, checked) {
            if (checked) state.juneFix.checked[id] = true;
            else delete state.juneFix.checked[id];
        },
        juneFixToggleAll(checked) {
            const jf = state.juneFix;
            jf.checked = {};
            if (checked) jf.rows.forEach(r => { jf.checked[r.id] = true; });
            renderJuneFixPanel();
        },
        juneFixSetBulkDept(v) { state.juneFix.bulkDeptId = v; },
        juneFixBulkApply() {
            const jf = state.juneFix;
            if (!jf.bulkDeptId) return;
            const deptId = parseInt(jf.bulkDeptId);
            Object.keys(jf.checked).forEach(id => { jf.assignments[id] = deptId; });
            renderJuneFixPanel();
        },
        juneFixSave
    };

    /* ── Main loader ── */
    window.loadDashboard = async function () {
        const section = document.getElementById('dashboardSection');
        if (!section || section.classList.contains('hidden')) return;

        /* Access guard — User Management grants decide (role list only if AccessControl is unavailable). */
        const AC = window.AccessControl;
        if (AC) await AC.ready();
        const allowed = AC && AC.getModule(DASHBOARD_MODULE_ID)
            ? AC.canAccess(DASHBOARD_MODULE_ID)
            : ['admin', 'manager', 'supervisor'].includes(getUserRole());
        if (!allowed) {
            section.innerHTML = `
                <div class="flex flex-col items-center justify-center py-20 text-gray-400">
                    <i class="ri-lock-line text-6xl mb-4 opacity-30"></i>
                    <p class="text-xl font-semibold text-gray-600">Access Restricted</p>
                    <p class="text-sm mt-2">You do not have permission to view the dashboard.</p>
                </div>`;
            return;
        }

        /* Department scope comes from the same grants (null = all departments). */
        if (AC) window.currentUserAllowedDeptIds = AC.allowedDepartmentIds() || [];

        await resolveCompareAccess();
        const treasuryNow = !!window.AccessControl?.canUse(DASHBOARD_MODULE_ID, 'treasury');
        if (treasuryNow !== treasuryAllowed) { treasuryAllowed = treasuryNow; shellReady = false; }
        if (!compareAllowed && state.compareMode) {   // privilege revoked → make sure no compare UI lingers
            state.compareMode = false; state.cmpA = { from: null, to: null }; state.cmpB = { from: null, to: null };
            lastCompare = null; shellReady = false;
        }

        renderShell();

        try {
            const { from, to } = getDateRange();
            const wd = computeWorkingDays(from, to);
            lastWorkingDays = wd;
            const headers = window.getHeaders ? window.getHeaders() : {};

            /* Load departments + financial categories once and cache */
            const fetches = [];
            if (!depts.length) fetches.push(
                window.getCachedReferenceData(
                    'departments_all_id_name',
                    () => axios.get(`${SUPABASE_URL}/rest/v1/departments?select=id,name_ar&order=name_ar.asc`, { headers }).then(r => r.data || []),
                    30 * 60 * 1000
                ).then(data => {
                    // NORMALIZE FIX: PostgREST serializes bigint/int8 columns as
                    // JSON strings (to avoid precision loss), while department
                    // ids elsewhere in this file get parseInt()'d into real JS
                    // numbers before being compared in deptName() via `===`.
                    // If departments.id ever became a bigint (or was one all
                    // along under a differently-typed FK), that strict-equality
                    // check silently failed for every single department,
                    // which is why every card fell back to "Unknown" at once.
                    // Coercing to Number() here makes the id type consistent
                    // no matter what Postgres/PostgREST hands back.
                    window._dashboardDepts = (data || []).map(d => ({ ...d, id: Number(d.id) }));   // raw names, for other modules
                    // Dashboard display: the "الاقتصادي" department is shown as "Élite Care"
                    // (works before AND after the DB row itself is renamed).
                    depts = window._dashboardDepts.map(d => isEconomyDept(d.name_ar) ? { ...d, name_ar: ELITE_CARE_NAME } : d);
                })
            );
            if (!cats.length) fetches.push(
                window.getCachedReferenceData(
                    'financial_categories_id_name',
                    () => axios.get(`${SUPABASE_URL}/rest/v1/financial_categories?select=id,category_name&order=category_name.asc`, { headers }).then(r => r.data || []),
                    30 * 60 * 1000
                ).then(data => {
                    // Same fix as depts above — catName() also does a strict
                    // `c.id === id` comparison against this array.
                    cats = (data || []).map(c => ({ ...c, id: Number(c.id) }));
                })
            );
            if (fetches.length) await Promise.all(fetches);

            /* Load revenue entries — apply dept restriction for supervisor/viewer roles */
            const allowedDepts = window.currentUserAllowedDeptIds || [];
            const entryTail =
                `&revenue_date=gte.${from}&revenue_date=lte.${to}&order=revenue_date.asc` +
                (allowedDepts.length > 0
                    // Filter: entry must belong to one of the allowed depts (either direct dept or sub-dept)
                    ? `&or=(department_id.in.(${allowedDepts.join(',')}),sub_department_id.in.(${allowedDepts.join(',')}))`
                    : '');
            entries = await fetchEntriesRetry(cols => `${SUPABASE_URL}/rest/v1/revenue_entries?select=${cols}${entryTail}`, headers);

            if (!entries.length) {
                document.getElementById('dbKPIs').innerHTML = `
                    <div class="col-span-full flex flex-col items-center py-10 text-gray-400">
                        <i class="ri-database-2-line text-5xl mb-3 opacity-30"></i>
                        <p class="text-lg font-medium">No data found for this period</p>
                        <p class="text-sm mt-1">${from} → ${to}</p>
                    </div>`;
                return;
            }

            await loadCashEvidence([entries], headers);   // real category of cash patients (Cash - Private split)
            const m = computeMetricsFull(entries);
            lastMetrics     = m;
            lastPeriodLabel = `${from} → ${to}`;
            renderKPIs(m, wd);
            renderStatBar(m, wd);
            initCharts(m);
            renderCatSection(m, wd);
            renderMedByDeptTable(m, wd);
            renderDeptCards(m, wd);
            renderOutlierBanner(m);
            renderDayTable(m);
            treasuryRange = { from, to };   // remembered for the Treasury Totals view (loaded only when opened)

            if (state.deepDeptId) renderDeepDive(state.deepDeptId, m, wd);

        } catch (err) {
            console.error('Dashboard load error:', err);
            const kpiEl = document.getElementById('dbKPIs');
            if (kpiEl) kpiEl.innerHTML = `
                <div class="col-span-full text-center py-8">
                    <p class="text-red-500 font-semibold">Failed to load dashboard data</p>
                    <p class="text-xs text-gray-400 mt-1">${err.message || String(err)}</p>
                    <button onclick="window.loadDashboard()" class="mt-3 px-4 py-2 bg-indigo-600 text-white text-sm rounded-lg hover:bg-indigo-700">
                        Retry
                    </button>
                </div>`;
        }
    };

    console.log('📊 Dashboard module loaded');
})();