/**
 * admissions.js — Patient Admissions module (check-in / check-out)
 * ─────────────────────────────────────────────────────────────────────
 * Standalone module (not embedded inside the ICU bills module) because
 * more than one department needs the exact same check-in/check-out
 * pattern with different downstream math:
 *
 *   - العناية المركزة (ICU)  → bed-occupancy % (13 beds: 9 always-on +
 *     4 "economy" beds that come and go)
 *   - زرع النخاع (BMT)        → average length-of-stay in days only,
 *     no occupancy %
 *   - Economy-class inpatients (future) → will need its own billing
 *     logic on top of length-of-stay; NOT built yet, this module's data
 *     model already supports adding it as a third department later.
 *
 * The patient search box below is the SAME search UX already used in
 * revenue.js (search by name / national ID / file number against the
 * `patients` table) — same endpoint, same debounce, same dropdown
 * markup — just namespaced under `adm*` instead of `revenue*` so the
 * two modules can load side by side without colliding.
 *
 * REQUIRED DB TABLE (create this once — adjust RLS policies to match
 * whatever pattern the rest of your Supabase schema already uses):
 *
 *   create table patient_admissions (
 *     id              bigint generated always as identity primary key,
 *     patient_id      bigint not null references patients(id),
 *     department_id   bigint not null references departments(id),
 *     check_in_date   date not null,
 *     check_out_date  date,              -- null while still admitted
 *     departure_type  text,              -- 'regular' | 'died'  (null while admitted)
 *     departure_note  text,              -- optional free text (cause / notes)
 *     created_by      uuid,
 *     created_at      timestamptz default now(),
 *     checked_out_by  uuid,
 *     checked_out_at  timestamptz
 *   );
 *   create index on patient_admissions (department_id, check_in_date);
 *   create index on patient_admissions (department_id) where check_out_date is null;
 *
 * MIGRATION FOR AN EXISTING patient_admissions TABLE (run once):
 *
 *   alter table patient_admissions
 *     add column if not exists departure_type text,
 *     add column if not exists departure_note text;
 *   alter table patient_admissions
 *     add constraint patient_admissions_departure_type_chk
 *     check (departure_type is null or departure_type in ('regular','died'));
 *   create index on patient_admissions (department_id, check_out_date)
 *     where check_out_date is not null;
 *
 * DEPARTURE TYPE ("DIED CASE DEPARTURE")
 * ----------------------------------------
 * A check-out is now always tagged with HOW the patient left:
 *   'regular' → خروج طبيعي (normal discharge)
 *   'died'    → Patient وفاة (died case departure)
 * Rows discharged BEFORE this feature existed have departure_type = null
 * and are treated as 'regular' everywhere (see normalizeDeparture()), so
 * no historical data has to be touched. A death can be recorded either at
 * check-out time (the "نوع الخروج" dropdown next to the check-out date) or
 * afterwards by editing the record in the history table.
 *
 * The module degrades gracefully if the two columns have not been added
 * yet: probeDepartureSupport() detects their absence once per page load,
 * the UI then shows the exact SQL above in a warning banner, death
 * check-outs are refused with a clear message, and every other feature
 * (including all stats) keeps working.
 *
 * ADMISSION CASES TAB ("حالات الدخول", key 'CASES')
 * ----------------------------------------------------
 * Replaces the old standalone "الاقتصادي" tab. Registry of every admission
 * reason, grouped by department then by service, with NO check-out (volume
 * statistics only), stored in its own table `admission_cases`
 * (see 01_admission_cases_migration.sql). Saving an entry can print the
 * FRM-MED-014 consent form. Private patients are a category inside it.
 * Old ECONOMY rows in patient_admissions are untouched.
 *
 * DEPARTMENT STATISTICS PANEL
 * -----------------------------
 * Every department tab renders a month-scoped stats strip above the
 * check-in form (monthlyDeptStats() + renderStats()), with prev/next
 * month navigation. The strip itself (statsHTML/statCard/renderStats)
 * is entirely ENGLISH — only the check-in/check-out form below it and
 * the active-patient rows stay Arabic. Primary, always-visible cards:
 *   - Currently Active Cases    : live count of open admissions (not month-scoped)
 *   - Residents: Start -> End   : present on the 1st vs. the last day of the month
 *   - Admissions This Month     : check_in_date inside the month
 *   - Discharges This Month     : check_out_date inside the month, split into
 *                                 regular / died / transferred, with mortality %
 *   - Avg. Length of Stay       : mean bed-nights of stays that ENDED this month
 *   - Occupied Bed-Nights       : in-month bed-nights (cross-month stays clipped)
 *   - Total Occupancy %         : ICU only (13 beds), reuses monthlyOccupancy()
 * Secondary/drill-down cards (bed-pool split, room snapshot, category
 * breakdown, unclassified-case alert) live inside a collapsible
 * "Show Detailed Breakdown" section (detailsSection()) below the main
 * grid, collapsed by default — any new detailed stat should be added
 * there rather than the primary grid, per the panel's own convention.
 *
 * DEPARTMENT → OUTPUT MAPPING
 * -----------------------------
 *   ICU  (العناية المركزة) : monthlyOccupancy(deptId, year, month)
 *   BMT  (زرع النخاع)      : monthlyAvgStay(deptId, year, month)
 *
 * CROSS-MONTH STAY SPLITTING
 * ----------------------------
 * Length of stay uses bed-nights: the checkout day itself is NOT counted
 * (12-07-2026 → 15-07-2026 = 3 days, not 4). A patient admitted 2026-07-29
 * and discharged 2026-08-02 (3 nights: Jul 29, 30, 31, Aug 1) contributes:
 *   - July:   29, 30, 31            → 3 bed-nights to July
 *   - August: 1                     → 1 bed-night to August
 * i.e. each month only gets the nights that actually fall inside it —
 * see clipStayToMonth() below.
 *
 * HISTORICAL DATA
 * -----------------
 * ROLLOUT_DATE only labels months with ZERO overlapping rows: before it,
 * an empty month renders "—" (tracking didn't exist yet); on/after it, an
 * empty month renders "0%"/"0 days" (genuinely idle). It never hides real
 * rows — backfilled historical admissions (e.g. old ICU records entered
 * after the fact) are counted normally no matter how far back they're
 * dated, as long as the rows actually exist in patient_admissions.
 *
 * BACKFILLING / PAST DATES
 * ----------------------------
 * Every date <input> in this module (check-in on the check-in form,
 * check-out next to each active patient, and both dates in the edit
 * forms below) is deliberately left WITHOUT a `min`/`max` attribute and
 * without any "not before today" JS validation. That's intentional: this
 * module exists specifically to support backfilling historical
 * admissions, so recording a check-in or check-out dated in the past
 * must always work. The only date validation in place is a sanity check
 * that a check-out date can't be earlier than its own check-in date.
 *
 * EDIT / DELETE
 * ----------------
 * Every saved admission — whether it's still active or already appears
 * only in the history table — has its own "Edit" (pencil) and "Delete"
 * (trash) controls, shown as a clearly separated pair of icon buttons:
 *   - Edit toggles the row into inline <input type="date"> fields for
 *     check-in / check-out, with Save + Cancel; saving nothing (empty
 *     check-out) simply keeps/returns the row to "still admitted".
 *   - Delete permanently removes the row after a confirmation prompt.
 * Both actions re-render the whole panel afterwards so the active list
 * and the history table always stay in sync with each other, and both
 * show a small toast confirming what actually happened (admToast()).
 *
 * WRITE-SAFETY / "DELETE SAID SUCCESS BUT DIDN'T DELETE" FIX
 * --------------------------------------------------------------
 * Every write (check-in, check-out, edit, delete) now asks PostgREST
 * for `Prefer: return=representation` and passes the response through
 * assertRowAffected(), which throws if PostgREST hands back an EMPTY
 * array. That empty-array-with-2xx-status response is exactly what you
 * get when a Row-Level Security policy silently blocks the operation
 * (no matching row the current role is allowed to touch) — Postgres/
 * PostgREST does not raise an HTTP error for that, it just matches zero
 * rows. Before this fix, that meant delete/edit could report success
 * (or simply not error) while genuinely changing nothing in the
 * database, and the row would reappear on the very next reload. If you
 * still see this after pulling this version, check the DELETE/UPDATE
 * RLS policies on patient_admissions for the role your app authenticates
 * as — the toast/console error will now say so explicitly.
 *
 * ICU BED-CATEGORY OCCUPANCY (STATE FUND vs PRIVATE & UHIA + NEURO)
 * --------------------------------------------------------------------
 * The ICU's 13 beds are split into two funding pools that each need
 * their own occupancy %, not just one combined 13-bed number:
 *
 *   - "State fund" pool  — 9 beds. A stay counts here when the
 *     admission's financial category is id 4 (نفقة الدولة), id 1
 *     (التأمين الصحي الحكومي) OR id 6 (UHIA — التأمين الصحي الشامل).
 *     UHIA patients are calculated from the state-fund share, NOT the
 *     private one.
 *   - "Private" pool — 4 beds TOTAL, neurosurgery cases included (there
 *     is no separate neuro bed any more; 9 + 4 = 13). Every admission that is NOT in the state-fund pool
 *     (i.e. not category 1 / 4 / 6) falls here, AND any admission flagged "عملية جراحة أعصاب"
 *     (is_neuro_surgery) ALSO falls here regardless of its financial
 *     category (per your rule: a neuro-surgery patient's stay counts
 *     against this pool no matter what financial category they're
 *     actually billed under).
 *
 * Capacity for a month = pool beds × days in month (same bed-day
 * convention as the existing combined ICU_TOTAL_BEDS math), e.g. for
 * August 2026 (31 days): state fund = 9×31 = 279 bed-days, private
 * (incl. neuro) = 4×31 = 124 bed-days; a 30-day month = 9×30 = 270. A stay that spans month
 * boundaries is clipped exactly like every other stat in this file
 * (clipStayToMonth) — a patient admitted in July and still present in
 * August only contributes their August nights to August's total.
 * See monthlyIcuCategoryOccupancy() below; the OLD combined
 * monthlyOccupancy() (13-bed, single %) is left untouched so any
 * existing caller (dashboard.js) keeps working exactly as before.
 *
 * REQUIRED SCHEMA ADDITIONS FOR THIS FEATURE (run once):
 *
 *   alter table patient_admissions
 *     add column if not exists financial_category_id bigint references financial_categories(id),
 *     add column if not exists is_neuro_surgery boolean not null default false;
 *
 * The module degrades gracefully if these two columns don't exist yet
 * (see probeIcuCategorySupport()): the financial-category picker and
 * neuro-surgery checkbox are hidden from the check-in form, every
 * admission is treated as unclassified, and the category-occupancy
 * cards show "—" instead of a wrong 0%/100% split.
 *
 * DEPARTURE TYPE — THIRD OPTION: "خروج لقسم داخلي" (internal transfer)
 * --------------------------------------------------------------------
 * A third departure_type value, 'internal_transfer', sits alongside
 * 'regular' and 'died': a patient discharged from the ICU/BMT into
 * another internal department (not sent home, not deceased). It is
 * stored in the SAME departure_type column as the other two, so no
 * further schema change is needed beyond widening the check constraint:
 *
 *   alter table patient_admissions drop constraint if exists patient_admissions_departure_type_chk;
 *   alter table patient_admissions
 *     add constraint patient_admissions_departure_type_chk
 *     check (departure_type is null or departure_type in ('regular','died','internal_transfer'));
 *
 * BONE MARROW TRANSPLANT (BMT) — ROOM CAPACITY
 * -----------------------------------------------
 * The BMT department has 17 physical rooms, but that number can
 * temporarily drop (e.g. one room closed for maintenance/installments)
 * — so the module tracks TWO numbers: BMT_TOTAL_ROOMS (fixed at 17,
 * the eventual full capacity) and an "active rooms" count you can lower
 * from the UI (a gear icon next to the BMT stats strip) whenever some
 * rooms are temporarily out of service. The stats strip then shows how
 * many of the ACTIVE rooms are free right now (active − currently
 * admitted) as well as a room-occupancy % against both the active and
 * the full 17-room capacity, so the moment the closed room reopens you
 * just bump the active count back up to 17 and everything (including
 * the historical export) recalculates against the new number going
 * forward. The active-room count is read from an optional
 * `department_capacity_settings` table when present (so it persists
 * across browsers/devices for everyone), and falls back to this
 * browser's localStorage when that table doesn't exist yet:
 *
 *   create table if not exists department_capacity_settings (
 *     department_id bigint primary key references departments(id),
 *     active_rooms  int not null,
 *     updated_at    timestamptz default now(),
 *     updated_by    uuid
 *   );
 *
 * EXCEL EXPORTS (ICU + BMT)
 * ----------------------------
 * Two export buttons per department tab, both producing a styled
 * .xlsx via the ExcelJS library (this module does NOT bundle it — add
 * once, anywhere before this script tag, on any page that loads
 * admissions.js:
 *   <script src="https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js"></script>
 * ):
 *
 *   1. "تصدير المرضى الحاليين" (exportActivePatientsExcel) — everyone
 *      currently admitted in the department right now, with their
 *      admission date and days-so-far (through today).
 *   2. "تصدير تقرير تاريخي" (exportHistoricalExcel) — prompts for a
 *      from/to period, then lists every admission ROW (not every
 *      patient — a patient re-admitted twice inside the same period
 *      appears as two separate rows, since each stay is tracked as its
 *      own row in patient_admissions and is a genuinely separate period
 *      of stay) that overlaps that period: check-in date, and either
 *      the real check-out date + full length of stay (if discharged),
 *      or "نشط" + the length of stay counted through the moment the
 *      report is generated (if still admitted). ICU rows also carry the
 *      financial category, the neuro-surgery flag, and which bed pool
 *      (State fund / Private) the stay counted against.
 *
 * Both exports open with the hospital logo (fetched from
 * https://mafonoitqwwztotgigjg.supabase.co/storage/v1/object/public/logos/logo.png),
 * a bold title naming the department in full ("Intensive Care Unit
 * (I.C.U) Department" or "Bone Marrow Transplantation (B.M.T)
 * Department"), and are signed at the bottom with the exact date + time
 * the report was generated. Implementation: buildReportWorkbook()
 * (shared styling), generateActivePatientsExport() / generateHistoricalExport()
 * (the two report bodies), wired to the "Currently Active Cases" / "تقرير فترة"
 * buttons via window._admPanel.exportActivePatients() /
 * .promptHistoricalExport() -> .runHistoricalExport(). The BMT active-rooms
 * gear icon opens the same lightweight utility-modal pattern
 * (window._admPanel.editBmtActiveRooms() -> .saveBmtActiveRooms()).
 *
 * REPORT LANGUAGE
 * ------------------
 * The on-screen UI (everything the user interacts with) stays in
 * Arabic for simplicity — panels, buttons, toasts, filters, the stats
 * strip, etc. ONLY the exported Excel reports are rendered in English:
 * column headers, department titles, bed-pool labels ("State fund" /
 * "Private"), departure-status labels, subtitles, and the signature
 * footer. That split is intentional and lives entirely in the report
 * builders below (buildReportWorkbook / generateActivePatientsExport /
 * generateHistoricalExport / deptExtraColumns / deptExtraFields /
 * ICU_BED_POOL_LABELS / BMT_CATEGORY_LABELS / DEPT_REPORT_TITLES /
 * DEPARTURE_LABELS_EN).
 */
(function (global) {
    'use strict';

    const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';

    // Only used as a label for months that have ZERO overlapping admission
    // rows: before this date a zero-row month renders "—" (no tracking yet),
    // on/after this date a zero-row month renders "0%" / "0 days" (genuinely
    // idle month). It NO LONGER hides real rows — a month with actual
    // admissions (including backfilled historical entries dated before this)
    // always shows its real numbers regardless of this date. Set it to
    // whenever check-in/check-out tracking first went live for you.
    const ROLLOUT_DATE = '2026-08-01';

    // ── ICU bed capacity (see header) ───────────────────────────────
    const ICU_TOTAL_BEDS       = 13;
    const ICU_GUARANTEED_BEDS  = 9;   // always-occupied (non-economy, ER, transfers, etc.)
    const ICU_ECONOMY_BEDS     = 4;   // fluctuate with economy-category patients

    // ── ICU bed-category split (State fund vs Private & UHIA + Neuro) ──
    // See header comment "ICU BED-CATEGORY OCCUPANCY" for the full rule.
    const ICU_STATE_FUND_BEDS      = 9;   // "State fund" (incl. Gov. Health Insurance + UHIA)
    const ICU_PRIVATE_POOL_BEDS    = 4;   // "Private" — 4 beds TOTAL, neurosurgery cases included (no separate neuro bed)
    // Financial category ids (from the `financial_categories` table) that
    // fall inside the state-fund pool. Everything else falls in the
    // private pool UNLESS it's flagged is_neuro_surgery, in which case it
    // ALWAYS counts against the private pool regardless of id.
    const ICU_STATE_FUND_FINANCIAL_CATEGORY_IDS = [1, 4, 6]; // 1=Government Health Insurance, 4=State fund, 6=UHIA (Comprehensive Health Insurance — counted against the STATE FUND share, not the private one)
    // Report-facing labels — English, used ONLY in the Excel exports.
    const ICU_BED_POOL_LABELS = {
        state:   'State fund',
        private: 'Private',
    };

    // ── BMT room capacity (see header) ──────────────────────────────
    const BMT_TOTAL_ROOMS         = 17; // full, eventual capacity
    const BMT_DEFAULT_ACTIVE_ROOMS = 16; // one room currently closed for installments
    const BMT_ACTIVE_ROOMS_STORAGE_KEY = 'adm_bmt_active_rooms'; // localStorage fallback

    // ── BMT financial-category breakdown (live, not month-scoped) ────
    // Per your rule: three named financial categories get their own
    // bucket, everything else (any other financial_categories row, or
    // no category at all) is grouped as "Private (Cash) + Private
    // Insurance".
    const BMT_CATEGORY_HEALTHORG_ID = 1; // Government Health Insurance
    const BMT_CATEGORY_STATEFUND_ID = 4; // State fund
    const BMT_CATEGORY_UHIA_ID      = 6; // Comprehensive Health Insurance (UHIA)
    // Report-facing labels — English, used ONLY in the Excel exports.
    const BMT_CATEGORY_LABELS = {
        healthOrg: 'Government Health Insurance',
        stateFund: 'State fund',
        uhia:      'Comprehensive Health Insurance (UHIA)',
        private:   'Private (Cash) + Private Insurance',
    };
    // 'healthOrg' | 'stateFund' | 'uhia' | 'private' bucket for one
    // financial_category_id (null/undefined also falls into 'private',
    // matching "any other financial categories" — an unclassified BMT
    // admission is not a bed-pool question the way ICU's is, so there is
    // no separate "unclassified" bucket here).
    function bmtCategoryBucketOf(financialCategoryId) {
        const id = financialCategoryId == null ? null : Number(financialCategoryId);
        if (id === BMT_CATEGORY_HEALTHORG_ID) return 'healthOrg';
        if (id === BMT_CATEGORY_STATEFUND_ID) return 'stateFund';
        if (id === BMT_CATEGORY_UHIA_ID) return 'uhia';
        return 'private';
    }

    // ── Excel export report constants (see header "EXCEL EXPORTS") ────
    const REPORT_LOGO_URL = 'https://mafonoitqwwztotgigjg.supabase.co/storage/v1/object/public/logos/Logo_EN.png';
    // Full department name (English) used as the bold title at the top
    // of every exported report.
    const DEPT_REPORT_TITLES = {
        ICU: 'Intensive Care Unit (I.C.U) Department',
        BMT: 'Bone Marrow Transplantation (B.M.T) Department',
    };

    // SQL shown in the in-page warning banner when the schema is missing
    // pieces this module needs. Kept as one string so the banner always
    // matches whatever this version of the module actually requires.
    const DEPARTURE_MIGRATION_SQL =
`alter table patient_admissions
  add column if not exists departure_type text,
  add column if not exists departure_note text,
  add column if not exists financial_category_id bigint references financial_categories(id),
  add column if not exists is_neuro_surgery boolean not null default false;
alter table patient_admissions drop constraint if exists patient_admissions_departure_type_chk;
alter table patient_admissions
  add constraint patient_admissions_departure_type_chk
  check (departure_type is null or departure_type in ('regular','died','internal_transfer'));`;

    // Department names this module currently supports (match dashboard.js /
    // dept-normalization.js naming). Confirmed against the departments
    // table (id 8, code ECO): name_ar = 'الاقتصادي'.
    const SUPPORTED_DEPTS = {
        ICU: 'العناية المركزة',
        BMT: 'زرع النخاع',
        ECONOMY: 'الاقتصادي',
    };

    // Tab order + labels + icons for the standalone Admissions page
    // (window.loadAdmissions). Icons are Remix Icon classes, matching the
    // icon set already used across the rest of the dashboard.
    // NOTE: labels here are user-facing UI — kept in Arabic on purpose.
    const DEPT_TABS = [
        { key: 'ICU',     label: 'العناية المركزة (ICU)', icon: 'ri-heart-pulse-line' },
        { key: 'BMT',     label: 'زرع النخاع (BMT)',       icon: 'ri-drop-line' },
        { key: 'CASES',   label: 'حالات الدخول',           icon: 'ri-file-list-3-line' },
    ];

    // ── Departure types ("DIED CASE DEPARTURE") ─────────────────────
    // Stored in patient_admissions.departure_type. NULL on a row that is
    // still admitted, and also NULL on rows discharged before this feature
    // existed — those legacy rows are read as 'regular' (see
    // normalizeDeparture below) so no backfill is required.
    const DEPARTURE_REGULAR  = 'regular';
    const DEPARTURE_DIED     = 'died';
    const DEPARTURE_INTERNAL = 'internal_transfer'; // "خروج لقسم داخلي"

    // UI-facing labels — Arabic, used by the on-screen pills/dropdowns.
    const DEPARTURE_LABELS = {
        regular:  'خروج طبيعي',
        died:     'خروج وفاة',
        internal_transfer: 'خروج لقسم داخلي',
        active:   'مقيم حالياً',
    };
    // Report-facing labels — English, used ONLY in the Excel exports.
    const DEPARTURE_LABELS_EN = {
        regular:  'Regular discharge',
        died:     'Died case',
        internal_transfer: 'Internal transfer',
        active:   'Currently admitted',
    };

    // 'active' | 'regular' | 'died' | 'internal_transfer' for any admission row.
    function departureStatusOf(row) {
        if (!row || !row.check_out_date) return 'active';
        if (row.departure_type === DEPARTURE_DIED) return DEPARTURE_DIED;
        if (row.departure_type === DEPARTURE_INTERNAL) return DEPARTURE_INTERNAL;
        return DEPARTURE_REGULAR;
    }
    function isDiedRow(row) { return departureStatusOf(row) === DEPARTURE_DIED; }
    function isInternalTransferRow(row) { return departureStatusOf(row) === DEPARTURE_INTERNAL; }

    function departurePill(row) {
        const st = departureStatusOf(row);
        if (st === 'active') return activeStatusPill();
        if (st === DEPARTURE_DIED) {
            return `<span class="inline-flex items-center gap-1 text-[11px] font-semibold text-rose-700 bg-rose-50 px-2 py-0.5 rounded-full whitespace-nowrap border border-rose-100">
                        <i class="ri-heart-2-line"></i> ${DEPARTURE_LABELS.died}
                    </span>`;
        }
        if (st === DEPARTURE_INTERNAL) {
            return `<span class="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-700 bg-amber-50 px-2 py-0.5 rounded-full whitespace-nowrap border border-amber-100">
                        <i class="ri-shuffle-line"></i> ${DEPARTURE_LABELS.internal_transfer}
                    </span>`;
        }
        return `<span class="inline-flex items-center gap-1 text-[11px] font-semibold text-gray-600 bg-gray-100 px-2 py-0.5 rounded-full whitespace-nowrap">
                    <i class="ri-logout-box-line"></i> ${DEPARTURE_LABELS.regular}
                </span>`;
    }


    let deptCache = [];   // [{id, name_ar}]

    /* ── date helpers (same fix as dashboard.js / dept-normalization.js —
     * never use toISOString() on a local Date) ── */
    function localISODate(d) {
        if (global.DeptNormalization) return global.DeptNormalization.localISODate(d);
        d = d || new Date();
        const y = d.getFullYear(), m = String(d.getMonth() + 1).padStart(2, '0'), day = String(d.getDate()).padStart(2, '0');
        return `${y}-${m}-${day}`;
    }
    function parseLocal(dateStr) { return new Date(dateStr + 'T00:00:00'); }
    function daysBetweenInclusive(from, to) {
        return Math.round((parseLocal(to) - parseLocal(from)) / 86400000) + 1;
    }
    function subtractOneDay(dateStr) {
        const d = parseLocal(dateStr);
        d.setDate(d.getDate() - 1);
        return localISODate(d);
    }
    function monthBounds(year, month /* 1-12 */) {
        const first = localISODate(new Date(year, month - 1, 1));
        const last  = localISODate(new Date(year, month, 0));
        return { first, last };
    }

    // ── Patient age, computed from the Egyptian national ID number ────
    // Valid national ID: starts with '2' or '3' and is 13-15 digits long.
    // Digits 2-3 (right after the leading 2/3) are the 2-digit birth
    // year: a leading '2' means 1900+YY, a leading '3' means 2000+YY.
    // Age = current calendar year − birth year (year-level only, no
    // month/day adjustment — matches how you described it). Returns null
    // (rendered as a blank "—") for anything that doesn't match the
    // pattern, so a non-national-ID file number never produces a bogus age.
    function computeAgeFromNationalId(nationalId) {
        if (!nationalId) return null;
        const s = String(nationalId).trim();
        if (!/^[23]\d{12,14}$/.test(s)) return null;
        const century = s.charAt(0) === '2' ? 1900 : 2000;
        const birthYear = century + parseInt(s.substr(1, 2), 10);
        const age = new Date().getFullYear() - birthYear;
        return age >= 0 ? age : null;
    }
    // Click-to-copy national ID button (same behaviour as the SMC submissions module)
    function admNidBtn(nid) {
        const v = String(nid == null ? '' : nid).trim();
        if (!v || v === '-') return '-';
        const safe = v.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
        return `<button type="button" onclick="event.stopPropagation(); window.admCopyNid(this)" data-value="${safe}" title="نسخ الرقم القومي" class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-mono font-semibold bg-slate-100 text-slate-700 hover:bg-slate-200 border border-slate-200"><i class="ri-file-copy-line"></i> ${safe}</button>`;
    }
    global.admCopyNid = function (btn) {
        const value = (btn && btn.dataset && btn.dataset.value) || '';
        if (!value) return;
        const fallback = () => {
            try {
                const ta = document.createElement('textarea');
                ta.value = value; ta.style.position = 'fixed'; ta.style.opacity = '0';
                document.body.appendChild(ta); ta.select();
                const ok = document.execCommand('copy');
                document.body.removeChild(ta);
                admToast(ok ? 'تم نسخ الرقم القومي' : 'تعذر نسخ الرقم القومي', ok ? 'success' : 'error');
            } catch (e) { admToast('تعذر نسخ الرقم القومي', 'error'); }
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(value).then(() => admToast('تم نسخ الرقم القومي', 'success')).catch(fallback);
        } else fallback();
    };

    function ageCell(nationalId) {
        const age = computeAgeFromNationalId(nationalId);
        return age == null ? '—' : `${age} سنة`;
    }

    /* Length of stay uses the standard bed-nights convention: the checkout
     * day itself is NOT counted (the bed is freed that day), so 12-07-2026
     * → 15-07-2026 is 3 days, not 4. A still-admitted patient (no checkout
     * yet) occupies the bed today too, so an open stay counts through
     * today inclusive. Returns 0 for a same-day check-in/check-out. */
    function lastOccupiedDay(checkIn, checkOut) {
        if (!checkOut) return localISODate();
        const prev = subtractOneDay(checkOut);
        return prev < checkIn ? null : prev; // null = zero-night stay
    }
    function totalStayNights(checkIn, checkOut) {
        const stayEnd = lastOccupiedDay(checkIn, checkOut);
        return stayEnd === null ? 0 : daysBetweenInclusive(checkIn, stayEnd);
    }

    /* Clip an admission's [checkIn, lastOccupiedDay] range to the given
     * month's [first, last] — returns 0 if there's no overlap. */
    function clipStayToMonth(checkIn, checkOut, monthFirst, monthLast) {
        const stayEnd = lastOccupiedDay(checkIn, checkOut);
        if (stayEnd === null) return 0;
        const start = checkIn   > monthFirst ? checkIn   : monthFirst;
        const end   = stayEnd   < monthLast  ? stayEnd   : monthLast;
        if (start > end) return 0;
        return daysBetweenInclusive(start, end);
    }

    /* Month-to-date capacity. For the CURRENT month only the days that
     * have actually elapsed can have been occupied, so bed-day capacity
     * (and the guaranteed floor) must be beds × elapsed days, NOT
     * beds × the full month — on the 10th, a 13-bed ICU has 130 bed-days
     * of capacity so far, not 403. Past months = full month; future
     * months = 0 elapsed days. */
    function elapsedMonthEnd(monthFirst, monthLast) {
        const today = localISODate();
        return today < monthLast ? today : monthLast;
    }
    function elapsedMonthDays(monthFirst, monthLast) {
        const end = elapsedMonthEnd(monthFirst, monthLast);
        return end < monthFirst ? 0 : daysBetweenInclusive(monthFirst, end);
    }

    /* ── Data access ──────────────────────────────────────────────── */

    // Detects ONCE per page load whether patient_admissions actually has
    // the departure_type / departure_note columns. PostgREST answers a
    // select on a non-existent column with a 400 ("column ... does not
    // exist"), which would otherwise break every read in this module the
    // moment it starts asking for the new fields. Instead we probe, cache
    // the answer, and let every query below shape its `select` around it.
    let departureSupport = null;      // null = not probed yet, true/false after
    let departureProbePromise = null; // de-dupes concurrent probes
    function probeDepartureSupport() {
        if (departureSupport !== null) return Promise.resolve(departureSupport);
        if (departureProbePromise) return departureProbePromise;
        const headers = global.getHeaders ? global.getHeaders() : {};
        departureProbePromise = axios
            .get(`${SUPABASE_URL}/rest/v1/patient_admissions?select=id,departure_type,departure_note&limit=1`, { headers })
            .then(() => { departureSupport = true; return true; })
            .catch((e) => {
                departureSupport = false;
                console.warn(
                    'admissions.js: patient_admissions.departure_type/departure_note not found — ' +
                    'death-departure tagging is disabled until you run:\n' + DEPARTURE_MIGRATION_SQL, e
                );
                return false;
            })
            .finally(() => { departureProbePromise = null; });
        return departureProbePromise;
    }
    // Extra select columns, only when the schema really has them.
    function departureCols(supported) { return supported ? ',departure_type,departure_note' : ''; }

    // Same probe pattern as probeDepartureSupport(), for the two ICU
    // bed-category columns (financial_category_id, is_neuro_surgery).
    // Kept as a SEPARATE probe (rather than folding into the one above)
    // because a deployment could add one pair of columns without the
    // other, and each pair degrades independently.
    let icuCategorySupport = null;
    let icuCategoryProbePromise = null;
    function probeIcuCategorySupport() {
        if (icuCategorySupport !== null) return Promise.resolve(icuCategorySupport);
        if (icuCategoryProbePromise) return icuCategoryProbePromise;
        const headers = global.getHeaders ? global.getHeaders() : {};
        icuCategoryProbePromise = axios
            .get(`${SUPABASE_URL}/rest/v1/patient_admissions?select=id,financial_category_id,is_neuro_surgery&limit=1`, { headers })
            .then(() => { icuCategorySupport = true; return true; })
            .catch((e) => {
                icuCategorySupport = false;
                console.warn(
                    'admissions.js: patient_admissions.financial_category_id/is_neuro_surgery not found — ' +
                    'ICU bed-category occupancy is disabled until you run:\n' + DEPARTURE_MIGRATION_SQL, e
                );
                return false;
            })
            .finally(() => { icuCategoryProbePromise = null; });
        return icuCategoryProbePromise;
    }
    function icuCategoryCols(supported) { return supported ? ',financial_category_id,is_neuro_surgery' : ''; }

    // 'state' | 'private' bed pool for one admission row, per the rule in
    // the header comment: neuro-surgery flag always wins; otherwise it's
    // decided by financial_category_id membership. Returns null when the
    // row carries no classification at all (unclassified — pre-feature
    // data, or the columns aren't supported yet).
    function icuBedPoolOf(row) {
        if (!row) return null;
        if (row.is_neuro_surgery) return 'private';
        if (row.financial_category_id == null) return null;
        return ICU_STATE_FUND_FINANCIAL_CATEGORY_IDS.includes(Number(row.financial_category_id)) ? 'state' : 'private';
    }

    let financialCategoryCache = null; // [{id, category_name}] | null = not fetched yet
    async function fetchFinancialCategories() {
        // Only a NON-EMPTY successful result is cached: a failed/empty fetch (RLS, network blip, is_active
        // flags) must not leave the check-in select with only the blank option for the rest of the session.
        if (financialCategoryCache && financialCategoryCache.length) return financialCategoryCache;
        const headers = global.getHeaders ? global.getHeaders() : {};
        try {
            const r = await axios.get(
                `${SUPABASE_URL}/rest/v1/financial_categories?select=id,category_name&is_active=eq.true&order=display_order.asc`,
                { headers }
            );
            const rows = r.data || [];
            if (rows.length) financialCategoryCache = rows;
            else console.warn('fetchFinancialCategories: 0 active categories returned');
            return rows;
        } catch (e) {
            console.error('fetchFinancialCategories failed:', e);
            return financialCategoryCache || [];
        }
    }
    // id -> category_name lookup, built lazily from the cache above (call
    // fetchFinancialCategories() at least once first — every render path
    // that needs a name already does this before painting the panel).
    function financialCategoryName(id) {
        if (id == null || !financialCategoryCache) return null;
        const c = financialCategoryCache.find(x => Number(x.id) === Number(id));
        return c ? c.category_name : null;
    }

    async function fetchDepts() {
        if (deptCache.length) return deptCache;
        const headers = global.getHeaders ? global.getHeaders() : {};
        const r = await axios.get(`${SUPABASE_URL}/rest/v1/departments?select=id,name_ar&is_active=eq.true&order=name_ar.asc`, { headers });
        deptCache = r.data || [];
        return deptCache;
    }
    function deptIdByName(name) {
        const d = deptCache.find(x => x.name_ar === name);
        return d ? d.id : null;
    }

    // Public lookup: 'ICU' | 'BMT' -> numeric department id (resolves +
    // caches deptCache on first call). Returns null if the department row
    // isn't found. Used by dashboard.js to pull occupancy / avg-stay stats
    // for the comparison panel without dashboard.js needing to know the
    // Arabic department name or talk to the departments table itself.
    async function getDeptId(deptKey) {
        const deptName = SUPPORTED_DEPTS[deptKey];
        if (!deptName) return null;
        await fetchDepts();
        return deptIdByName(deptName);
    }

    async function fetchAdmissionsOverlappingRange(deptId, from, to) {
        const headers = global.getHeaders ? global.getHeaders() : {};
        const dep = departureCols(await probeDepartureSupport());
        const icuCat = icuCategoryCols(await probeIcuCategorySupport());
        // Overlap test: check_in_date <= to AND (check_out_date is null OR check_out_date >= from)
        const url = `${SUPABASE_URL}/rest/v1/patient_admissions` +
            `?select=id,patient_id,check_in_date,check_out_date${dep}${icuCat},patients(name,national_id,patient_file_number)` +
            `&department_id=eq.${deptId}&check_in_date=lte.${to}` +
            `&or=(check_out_date.is.null,check_out_date.gte.${from})` +
            `&order=check_in_date.asc`;
        const fetcher = global.fetchAllPages || (async (q, h) => (await axios.get(q, { headers: h })).data || []);
        return fetcher(url, headers);
    }

    // Still-admitted patients, right now (used by the active list AND by
    // the "Currently Active Cases" / "أطول إقامة حالية" stats, which are live
    // numbers and deliberately NOT scoped to the selected month).
    async function fetchActiveAdmissions(deptId) {
        const headers = global.getHeaders ? global.getHeaders() : {};
        const icuCat = icuCategoryCols(await probeIcuCategorySupport());
        const url = `${SUPABASE_URL}/rest/v1/patient_admissions` +
            `?select=id,patient_id,check_in_date${icuCat},patients(name,national_id,patient_file_number)` +
            `&department_id=eq.${deptId}&check_out_date=is.null&order=check_in_date.asc`;
        const r = await axios.get(url, { headers });
        return r.data || [];
    }

    // ── Admissions history / records table ──────────────────────────
    // Full log of admissions for a department (checked-out AND still-
    // active), filterable by national ID, creator (registering user),
    // and a check-in date range — powers the "سجل الدخول والخروج" table
    // rendered under the active-patients list in every department tab.
    //
    // NOTE ON THE CREATOR FILTER/COLUMN: `created_by` on patient_admissions
    // is a bare uuid (see the table DDL in this file's header) with no
    // guaranteed FK to a readable profiles/users table across every
    // deployment, so this embeds a best-effort `profiles(id,full_name)`
    // join. If your schema names that table/column differently, adjust
    // PROFILES_TABLE / PROFILES_NAME_COL below — everything else keeps
    // working even if the join comes back empty (falls back to a short
    // uid).
    const PROFILES_TABLE = 'profiles';
    const PROFILES_NAME_COL = 'full_name';

    async function fetchAdmissionsFiltered(deptId, opts) {
        const { nationalId, createdBy, from, to, limit, offset, departureType } = opts || {};
        const headers = global.getHeaders ? global.getHeaders() : {};
        const supported = await probeDepartureSupport();
        const icuCat = icuCategoryCols(await probeIcuCategorySupport());
        let url = `${SUPABASE_URL}/rest/v1/patient_admissions` +
            `?select=id,patient_id,check_in_date,check_out_date${departureCols(supported)}${icuCat},created_by,created_at,` +
            `patients${nationalId ? '!inner' : ''}(name,national_id,patient_file_number)` +
            `&department_id=eq.${deptId}` +
            `&order=check_in_date.desc` +
            `&limit=${limit || 50}&offset=${offset || 0}`;
        if (nationalId) url += `&patients.national_id=ilike.*${encodeURIComponent(nationalId)}*`;
        if (createdBy)  url += `&created_by=eq.${encodeURIComponent(createdBy)}`;
        // نوع الخروج filter. 'regular' must also match legacy rows whose
        // departure_type is still null (discharged before this feature),
        // hence the or(...) rather than a plain equality.
        if (departureType === 'active') {
            url += `&check_out_date=is.null`;
        } else if (departureType === DEPARTURE_DIED && supported) {
            url += `&departure_type=eq.${DEPARTURE_DIED}`;
        } else if (departureType === DEPARTURE_INTERNAL && supported) {
            url += `&departure_type=eq.${DEPARTURE_INTERNAL}`;
        } else if (departureType === DEPARTURE_REGULAR) {
            url += `&check_out_date=not.is.null`;
            if (supported) url += `&or=(departure_type.is.null,departure_type.eq.${DEPARTURE_REGULAR})`;
        }
        if (from)        url += `&check_in_date=gte.${from}`;
        if (to)          url += `&check_in_date=lte.${to}`;
        const r = await axios.get(url, { headers: { ...headers, Prefer: 'count=exact' } });
        const totalCount = (() => {
            const cr = r.headers && (r.headers['content-range'] || r.headers['Content-Range']);
            if (!cr) return null;
            const m = /\/(\d+)$/.exec(cr);
            return m ? Number(m[1]) : null;
        })();
        return { rows: r.data || [], totalCount };
    }

    // Distinct creators who have registered admissions for this department
    // (drives the "سجّله" filter dropdown) + their display names, resolved
    // via PROFILES_TABLE where possible. Cached per department for the
    // lifetime of the page — call again after a fresh reload if a new user
    // starts registering admissions mid-session.
    const creatorCache = {}; // deptId -> [{id, label}]
    async function fetchCreatorOptions(deptId) {
        if (creatorCache[deptId]) return creatorCache[deptId];
        const headers = global.getHeaders ? global.getHeaders() : {};
        try {
            const r = await axios.get(
                `${SUPABASE_URL}/rest/v1/patient_admissions?select=created_by&department_id=eq.${deptId}&created_by=not.is.null`,
                { headers }
            );
            const ids = [...new Set((r.data || []).map(x => x.created_by).filter(Boolean))];
            if (!ids.length) { creatorCache[deptId] = []; return []; }
            let names = {};
            try {
                const pr = await axios.get(
                    `${SUPABASE_URL}/rest/v1/${PROFILES_TABLE}?select=id,${PROFILES_NAME_COL}&id=in.(${ids.join(',')})`,
                    { headers }
                );
                (pr.data || []).forEach(p => { names[p.id] = p[PROFILES_NAME_COL]; });
            } catch (e) {
                // Profiles table/column not found under this name in your
                // schema — falls back to short uids below, still filterable.
            }
            const options = ids.map(id => ({ id, label: names[id] || `مستخدم ${String(id).slice(0, 8)}` }));
            options.sort((a, b) => a.label.localeCompare(b.label, 'ar'));
            creatorCache[deptId] = options;
            return options;
        } catch (e) {
            console.error('fetchCreatorOptions failed:', e);
            creatorCache[deptId] = [];
            return [];
        }
    }

    // ── Write-safety helper ──────────────────────────────────────────
    // Every write below asks PostgREST for `Prefer: return=representation`
    // and then checks that a row actually came back in the response.
    //
    // WHY THIS MATTERS (this is the fix for "delete says success but the
    // row is still there"): if a Row-Level Security policy silently
    // disallows the operation for the current role/row (e.g. no DELETE
    // policy, or an UPDATE policy whose USING/CHECK clause doesn't match),
    // Postgres/PostgREST does NOT raise an HTTP error — it just matches
    // zero rows and responds 200/204 with an EMPTY array. axios sees a
    // normal 2xx response and resolves happily, so without this check the
    // UI has no way to know the write did nothing: it just re-renders,
    // and the "deleted" row quietly reappears because it was never
    // touched. Checking response.data.length turns that silent no-op
    // into a real, visible error the user (and you, in the console) can
    // actually act on.
    function assertRowAffected(response, actionLabel) {
        if (!Array.isArray(response.data) || response.data.length === 0) {
            throw new Error(
                `${actionLabel}: لم يتم تنفيذ أي تغيير فعلي — على الأغلب سياسة RLS على جدول patient_admissions تمنع هذه العملية لحسابك الحالي (أو أن السجل لم يعد موجوداً).`
            );
        }
        return response;
    }

    // icuCategory (optional): { financialCategoryId, isNeuroSurgery } — only
    // ever sent to the DB when probeIcuCategorySupport() confirms the
    // columns exist, so calling this from a non-ICU tab (or against an
    // un-migrated schema) is always safe and simply omits them.
    async function checkIn(deptId, patientId, checkInDate, icuCategory) {
        const headers = global.getHeaders ? global.getHeaders() : {};
        const uid = global.currentUser?.user?.id || null;
        const payload = {
            department_id: deptId,
            patient_id: patientId,
            check_in_date: checkInDate || localISODate(),
            created_by: uid,
        };
        if (icuCategory && (await probeIcuCategorySupport())) {
            payload.financial_category_id = icuCategory.financialCategoryId || null;
            payload.is_neuro_surgery = !!icuCategory.isNeuroSurgery;
        }
        const r = await axios.post(`${SUPABASE_URL}/rest/v1/patient_admissions`, payload,
            { headers: { ...headers, Prefer: 'return=representation' } });
        return assertRowAffected(r, 'تسجيل الدخول');
    }

    // Check-in date is locked/read-only in the UI right after registration
    // (see panelHTML's pencil-icon edit toggle below) — this is the only
    // path that can change it afterwards, and it's a deliberate, explicit
    // user action (edit icon → confirm), not something that happens by
    // accident while scrolling/clicking the active-patients list.
    async function updateCheckInDate(admissionId, newCheckInDate, financialCategoryId) {
        const headers = global.getHeaders ? global.getHeaders() : {};
        const payload = { check_in_date: newCheckInDate };
        // undefined = leave the stored financial category untouched
        if (financialCategoryId !== undefined) payload.financial_category_id = financialCategoryId;
        const r = await axios.patch(`${SUPABASE_URL}/rest/v1/patient_admissions?id=eq.${admissionId}`, payload,
            { headers: { ...headers, Prefer: 'return=representation' } });
        return assertRowAffected(r, 'تعديل تاريخ الدخول');
    }

    // Normalizes any incoming departure-type value to one of the three
    // supported constants, defaulting to 'regular' for anything else
    // (including undefined/legacy null) — the single source of truth for
    // this normalization, used by checkOut() and updateAdmissionDates().
    function normalizeDepartureType(type) {
        if (type === DEPARTURE_DIED) return DEPARTURE_DIED;
        if (type === DEPARTURE_INTERNAL) return DEPARTURE_INTERNAL;
        return DEPARTURE_REGULAR;
    }

    // departureType: 'regular' (normal discharge) | 'died' (DIED CASE
    // DEPARTURE) | 'internal_transfer' (خروج لقسم داخلي). note is optional
    // free text and is only ever stored when the schema actually has the
    // column (see probeDepartureSupport). A 'died' check-out against a
    // schema without the column is refused outright rather than silently
    // saved as an ordinary discharge — that silent downgrade would
    // corrupt the mortality stats.
    async function checkOut(admissionId, checkOutDate, departureType, note) {
        const headers = global.getHeaders ? global.getHeaders() : {};
        const uid = global.currentUser?.user?.id || null;
        const supported = await probeDepartureSupport();
        const type = normalizeDepartureType(departureType);
        if (type === DEPARTURE_DIED && !supported) {
            throw new Error(
                'لا يمكن تسجيل Patient وفاة: العمودان departure_type / departure_note غير موجودين في جدول patient_admissions. ' +
                'نفّذ أمر SQL الموضح أعلى الصفحة ثم أعد المحاولة.'
            );
        }
        const payload = {
            check_out_date: checkOutDate || localISODate(),
            checked_out_by: uid,
            checked_out_at: new Date().toISOString(),
        };
        if (supported) {
            payload.departure_type = type;
            payload.departure_note = (note || '').trim() || null;
        }
        const r = await axios.patch(`${SUPABASE_URL}/rest/v1/patient_admissions?id=eq.${admissionId}`, payload,
            { headers: { ...headers, Prefer: 'return=representation' } });
        return assertRowAffected(r, 'تسجيل الخروج');
    }

    // Full edit of a saved admission (used by the history-table "pencil"
    // control below) — updates BOTH check-in and check-out together.
    // Passing checkOutDate === null/'' clears the checkout (moves the
    // admission back to "still admitted") and also clears the
    // checked_out_by/checked_out_at audit fields to match; passing a real
    // date stamps them as if checked out just now. Neither date has a
    // "not before today" restriction — see the BACKFILLING note at the
    // top of this file.
    // Also carries the departure type: clearing the check-out clears the
    // type/note as well (the row goes back to "still admitted", where a
    // departure type would be meaningless), and re-adding a check-out
    // stamps whichever type the user picked in the edit row — which is how
    // a discharge recorded earlier as normal gets corrected to a died case.
    async function updateAdmissionDates(admissionId, checkInDate, checkOutDate, departureType, note, financialCategoryId) {
        const headers = global.getHeaders ? global.getHeaders() : {};
        const uid = global.currentUser?.user?.id || null;
        const supported = await probeDepartureSupport();
        const type = normalizeDepartureType(departureType);
        if (checkOutDate && type === DEPARTURE_DIED && !supported) {
            throw new Error(
                'لا يمكن تسجيل Patient وفاة: العمودان departure_type / departure_note غير موجودين في جدول patient_admissions. ' +
                'نفّذ أمر SQL الموضح أعلى الصفحة ثم أعد المحاولة.'
            );
        }
        const payload = {
            check_in_date: checkInDate,
            check_out_date: checkOutDate || null,
        };
        // undefined = leave the stored financial category untouched
        if (financialCategoryId !== undefined) payload.financial_category_id = financialCategoryId;
        if (checkOutDate) {
            payload.checked_out_by = uid;
            payload.checked_out_at = new Date().toISOString();
            if (supported) {
                payload.departure_type = type;
                payload.departure_note = (note || '').trim() || null;
            }
        } else {
            payload.checked_out_by = null;
            payload.checked_out_at = null;
            if (supported) {
                payload.departure_type = null;
                payload.departure_note = null;
            }
        }
        const r = await axios.patch(`${SUPABASE_URL}/rest/v1/patient_admissions?id=eq.${admissionId}`, payload, { headers: { ...headers, Prefer: 'return=representation' } });
        return assertRowAffected(r, 'تعديل السجل');
    }

    // Permanently removes a saved admission row (used by every "trash"
    // icon in this module, both on the active-patients list and the
    // history table). Callers always confirm() first.
    //
    // This is the actual fix for "shows a success message but the row is
    // still in the table": the DELETE now requests
    // `Prefer: return=representation` and assertRowAffected() throws if
    // PostgREST hands back zero rows, which is exactly what an RLS
    // policy quietly blocking the delete looks like. Previously this
    // resolved "successfully" with an empty body no matter what, so the
    // UI always re-rendered as if it worked even when nothing was
    // actually removed from the database.
    async function deleteAdmission(admissionId) {
        const headers = global.getHeaders ? global.getHeaders() : {};
        const r = await axios.delete(`${SUPABASE_URL}/rest/v1/patient_admissions?id=eq.${admissionId}`, { headers: { ...headers, Prefer: 'return=representation' } });
        return assertRowAffected(r, 'حذف السجل');
    }

    // ── BMT active-rooms setting (see header "BMT — ROOM CAPACITY") ────
    // Tries the shared `department_capacity_settings` table first (so the
    // number is the same for every user/device); if that table doesn't
    // exist yet, falls back to this browser's localStorage so the feature
    // still works stand-alone before the migration is run.
    let capacitySettingsSupport = null;
    async function probeCapacitySettingsSupport() {
        if (capacitySettingsSupport !== null) return capacitySettingsSupport;
        const headers = global.getHeaders ? global.getHeaders() : {};
        try {
            await axios.get(`${SUPABASE_URL}/rest/v1/department_capacity_settings?select=department_id&limit=1`, { headers });
            capacitySettingsSupport = true;
        } catch (e) {
            capacitySettingsSupport = false;
        }
        return capacitySettingsSupport;
    }
    function readActiveRoomsFromStorage() {
        const raw = localStorage.getItem(BMT_ACTIVE_ROOMS_STORAGE_KEY);
        const n = raw != null ? parseInt(raw, 10) : NaN;
        return Number.isFinite(n) && n > 0 ? n : BMT_DEFAULT_ACTIVE_ROOMS;
    }
    async function fetchBmtActiveRooms(deptId) {
        if (await probeCapacitySettingsSupport()) {
            const headers = global.getHeaders ? global.getHeaders() : {};
            try {
                const r = await axios.get(
                    `${SUPABASE_URL}/rest/v1/department_capacity_settings?select=active_rooms&department_id=eq.${deptId}&limit=1`,
                    { headers }
                );
                if (r.data && r.data.length) return Math.min(BMT_TOTAL_ROOMS, Math.max(1, r.data[0].active_rooms));
            } catch (e) {
                console.warn('fetchBmtActiveRooms: DB read failed, falling back to localStorage', e);
            }
        }
        return readActiveRoomsFromStorage();
    }
    async function setBmtActiveRooms(deptId, activeRooms) {
        const n = Math.min(BMT_TOTAL_ROOMS, Math.max(1, parseInt(activeRooms, 10) || BMT_DEFAULT_ACTIVE_ROOMS));
        if (await probeCapacitySettingsSupport()) {
            const headers = global.getHeaders ? global.getHeaders() : {};
            const uid = global.currentUser?.user?.id || null;
            try {
                await axios.post(`${SUPABASE_URL}/rest/v1/department_capacity_settings`,
                    { department_id: deptId, active_rooms: n, updated_by: uid, updated_at: new Date().toISOString() },
                    { headers: { ...headers, Prefer: 'resolution=merge-duplicates,return=representation' } });
            } catch (e) {
                console.warn('setBmtActiveRooms: DB write failed, falling back to localStorage', e);
                localStorage.setItem(BMT_ACTIVE_ROOMS_STORAGE_KEY, String(n));
            }
        } else {
            localStorage.setItem(BMT_ACTIVE_ROOMS_STORAGE_KEY, String(n));
        }
        return n;
    }

    /* ── Monthly stats ────────────────────────────────────────────── */

    // ICU: bed-occupancy % for a given calendar month.
    // Returns { pct, occupiedBedDays, capacityBedDays, alert } or null
    // if the month predates ROLLOUT_DATE (no admissions data exists).
    async function monthlyOccupancy(deptId, year, month) {
        const { first, last } = monthBounds(year, month);

        const rows = await fetchAdmissionsOverlappingRange(deptId, first, last);

        // ROLLOUT_DATE only decides what "no rows found" MEANS — is this a
        // genuine gap before check-in/check-out tracking existed (→ null,
        // rendered as "—"), or a real month with zero admissions (→ 0%)?
        // It must NEVER hide rows that actually exist: backfilled/historical
        // admissions (like the ~200 old ICU entries) are real data and are
        // always used, no matter how far in the past their dates are.
        if (!rows.length) {
            if (last < ROLLOUT_DATE) return null;
        }

        const daysInMonth = daysBetweenInclusive(first, last);
        const elapsedDays = elapsedMonthDays(first, last);   // == daysInMonth for past months
        const effLast = elapsedMonthEnd(first, last);
        const capacityBedDays = ICU_TOTAL_BEDS * elapsedDays;
        const guaranteedBedDays = ICU_GUARANTEED_BEDS * elapsedDays;

        let occupiedBedDays = 0;
        rows.forEach(r => { occupiedBedDays += clipStayToMonth(r.check_in_date, r.check_out_date, first, effLast); });

        const pct = capacityBedDays ? (occupiedBedDays / capacityBedDays) * 100 : 0;
        // Per your rule: the 9 non-economy beds are guaranteed fully
        // occupied every day. If total occupied bed-days falls below
        // that guaranteed floor, something's off — most likely a missed
        // check-in/check-out booking rather than a genuine capacity gap.
        const alert = occupiedBedDays < guaranteedBedDays
            ? `Occupied bed-days (${occupiedBedDays}) fell below the guaranteed floor (${guaranteedBedDays} = ${ICU_GUARANTEED_BEDS} beds x ${elapsedDays} days) - likely a missed check-in/check-out booking, not an actual capacity drop.`
            : null;

        return { pct, occupiedBedDays, capacityBedDays, guaranteedBedDays, daysInMonth, elapsedDays, alert };
    }

    // Average length of stay — THE single definition used everywhere
    // (the admissions stats card AND dashboard.js / the PowerPoint export).
    // It is the mean FULL stay (bed-nights, check-out day not counted) of
    // the patients who were DISCHARGED inside the month. It used to be
    // computed a second, different way here (mean of in-month-clipped days
    // across every overlapping patient, including still-admitted ones),
    // which is why BMT showed e.g. 6 days on the dashboard but a different
    // number in the admissions module.
    function completedStayStats(rows, first, last) {
        let totalStayDays = 0, patientCount = 0;
        rows.forEach(r => {
            const cout = r.check_out_date;
            if (cout && cout >= first && cout <= last) {
                totalStayDays += totalStayNights(r.check_in_date, cout);
                patientCount++;
            }
        });
        return {
            avgStayDays: patientCount ? totalStayDays / patientCount : 0,
            patientCount, totalStayDays,
        };
    }

    // BMT: average length of stay (days) for the given month — same
    // numbers as the "Avg. Length of Stay" card in the admissions module
    // (see completedStayStats). Returns { avgStayDays, patientCount,
    // totalStayDays } or null if the month predates ROLLOUT_DATE.
    async function monthlyAvgStay(deptId, year, month) {
        const { first, last } = monthBounds(year, month);

        const rows = await fetchAdmissionsOverlappingRange(deptId, first, last);

        // Same rule as monthlyOccupancy() above — ROLLOUT_DATE never hides
        // real rows, it only labels genuinely-empty pre-tracking months.
        if (!rows.length) {
            if (last < ROLLOUT_DATE) return null;
        }
        return completedStayStats(rows, first, last);
    }

    // ICU: bed-category occupancy — splits the same overlapping rows into
    // the "State fund" pool (9 beds) and "Private" pool (4 beds, neuro incl.), per the
    // rule in the header comment. Rows with no classification at all
    // (financial_category_id is null AND not flagged neuro) are counted
    // separately as "unclassified" rather than silently folded into
    // either pool, so a missed selection at check-in is visible instead of
    // quietly skewing one pool's %. Returns null if the month predates
    // ROLLOUT_DATE with zero rows, or if the schema doesn't have the two
    // columns yet.
    async function monthlyIcuCategoryOccupancy(deptId, year, month) {
        if (!(await probeIcuCategorySupport())) return null;
        const { first, last } = monthBounds(year, month);
        const rows = await fetchAdmissionsOverlappingRange(deptId, first, last);
        if (!rows.length && last < ROLLOUT_DATE) return null;

        const daysInMonth = daysBetweenInclusive(first, last);
        const elapsedDays = elapsedMonthDays(first, last);   // month-to-date for the current month
        const effLast = elapsedMonthEnd(first, last);
        const pools = {
            state:   { occupiedBedDays: 0, capacityBedDays: ICU_STATE_FUND_BEDS   * elapsedDays, patientCount: 0, beds: ICU_STATE_FUND_BEDS },
            private: { occupiedBedDays: 0, capacityBedDays: ICU_PRIVATE_POOL_BEDS * elapsedDays, patientCount: 0, beds: ICU_PRIVATE_POOL_BEDS },
        };
        let unclassifiedBedDays = 0, unclassifiedCount = 0;

        rows.forEach(r => {
            const nights = clipStayToMonth(r.check_in_date, r.check_out_date, first, effLast);
            if (nights <= 0) return;
            const pool = icuBedPoolOf(r);
            if (pool) {
                pools[pool].occupiedBedDays += nights;
                pools[pool].patientCount++;
            } else {
                unclassifiedBedDays += nights;
                unclassifiedCount++;
            }
        });

        ['state', 'private'].forEach(k => {
            pools[k].pct = pools[k].capacityBedDays ? (pools[k].occupiedBedDays / pools[k].capacityBedDays) * 100 : 0;
            // Average stay per patient IN THIS POOL, in bed-days this month
            pools[k].avgBedDaysPerPatient = pools[k].patientCount ? pools[k].occupiedBedDays / pools[k].patientCount : 0;
        });

        return { daysInMonth, elapsedDays, state: pools.state, private: pools.private, unclassifiedBedDays, unclassifiedCount };
    }

    // BMT: room-capacity snapshot — LIVE (not month-scoped), since "how
    // many rooms are free right now" is a real-time question regardless
    // of which month the stats strip happens to be showing.
    // Returns { totalRooms, activeRooms, currentlyAdmitted, freeRooms,
    //           occupancyPctActive, occupancyPctTotal }.
    async function bmtRoomSnapshot(deptId) {
        const [activeRooms, active] = await Promise.all([
            fetchBmtActiveRooms(deptId),
            fetchActiveAdmissions(deptId),
        ]);
        const currentlyAdmitted = active.length;
        const freeRooms = Math.max(0, activeRooms - currentlyAdmitted);
        return {
            totalRooms: BMT_TOTAL_ROOMS,
            activeRooms,
            currentlyAdmitted,
            freeRooms,
            occupancyPctActive: activeRooms ? (currentlyAdmitted / activeRooms) * 100 : 0,
            occupancyPctTotal: BMT_TOTAL_ROOMS ? (currentlyAdmitted / BMT_TOTAL_ROOMS) * 100 : 0,
        };
    }

    // BMT: financial-category breakdown of the patients admitted RIGHT
    // NOW (live, not month-scoped, same reasoning as bmtRoomSnapshot).
    // Returns null if the schema doesn't have financial_category_id yet.
    async function bmtFinancialCategoryBreakdown(deptId) {
        if (!(await probeIcuCategorySupport())) return null;
        const active = await fetchActiveAdmissions(deptId);
        const counts = { healthOrg: 0, stateFund: 0, uhia: 0, private: 0 };
        active.forEach(a => { counts[bmtCategoryBucketOf(a.financial_category_id)]++; });
        return { total: active.length, ...counts };
    }

    // ── Full department statistics for one calendar month ─────────────
    // Everything the submitted data can actually answer, in ONE pass over
    // the rows that overlap the month (plus a live read of the currently
    // open admissions, which by definition is not a month-scoped figure).
    async function monthlyDeptStats(deptId, year, month, opts) {
        const { first, last } = monthBounds(year, month);
        const today = localISODate();
        const isIcu = !!(opts && opts.isIcu);
        const isBmt = !!(opts && opts.isBmt);

        const [rows, active] = await Promise.all([
            fetchAdmissionsOverlappingRange(deptId, first, last),
            fetchActiveAdmissions(deptId),
        ]);

        let admittedThisMonth = 0, departuresThisMonth = 0, diedDepartures = 0, internalTransferDepartures = 0;
        let bedNights = 0, patientsTouched = 0;
        let completedNights = 0, completedCount = 0;
        let inMonthStayTotal = 0, inMonthStayCount = 0;
        let presentAtStart = 0, presentAtEnd = 0;

        rows.forEach(r => {
            const cin = r.check_in_date, cout = r.check_out_date;
            if (cin >= first && cin <= last) admittedThisMonth++;
            if (cout && cout >= first && cout <= last) {
                departuresThisMonth++;
                if (isDiedRow(r)) diedDepartures++;
                if (isInternalTransferRow(r)) internalTransferDepartures++;
            }
            const nights = clipStayToMonth(cin, cout, first, last);
            if (nights > 0) {
                bedNights += nights;
                patientsTouched++;
                inMonthStayTotal += nights;
                inMonthStayCount++;
            }
            // Census: in a bed ON that specific day (check-out day itself
            // does not count — same bed-nights convention as everywhere else).
            const stayEnd = lastOccupiedDay(cin, cout);
            if (stayEnd !== null) {
                if (cin <= first && stayEnd >= first) presentAtStart++;
                if (cin <= last  && stayEnd >= last)  presentAtEnd++;
            }
        });

        const completed = completedStayStats(rows, first, last);
        completedNights = completed.totalStayDays;
        completedCount = completed.patientCount;

        // Longest still-open stay (live, not month-scoped).
        let longestActive = null;
        active.forEach(a => {
            const n = totalStayNights(a.check_in_date, null);
            if (!longestActive || n > longestActive.nights) {
                longestActive = { name: a.patients?.name || 'غير معروف', nights: n, checkIn: a.check_in_date };
            }
        });

        const [occupancy, categoryOccupancy, roomSnapshot, categoryBreakdown] = await Promise.all([
            isIcu ? monthlyOccupancy(deptId, year, month) : null,
            isIcu ? monthlyIcuCategoryOccupancy(deptId, year, month) : null,
            isBmt ? bmtRoomSnapshot(deptId) : null,
            isBmt ? bmtFinancialCategoryBreakdown(deptId) : null,
        ]);

        return {
            year, month, first, last,
            currentlyAdmitted: active.length,
            longestActive,
            admittedThisMonth,
            departuresThisMonth,
            regularDepartures: departuresThisMonth - diedDepartures - internalTransferDepartures,
            diedDepartures,
            internalTransferDepartures,
            mortalityPct: departuresThisMonth ? (diedDepartures / departuresThisMonth) * 100 : 0,
            netChange: admittedThisMonth - departuresThisMonth,
            presentAtStart, presentAtEnd,
            bedNights,
            patientsTouched,
            avgStayCompleted: completedCount ? completedNights / completedCount : 0,
            completedCount,
            avgStayInMonth: inMonthStayCount ? inMonthStayTotal / inMonthStayCount : 0,
            occupancy,
            categoryOccupancy,
            roomSnapshot,
            categoryBreakdown,
            isFutureMonth: first > today,
            preTracking: !rows.length && last < ROLLOUT_DATE,
        };
    }

    /* ── EXCEL EXPORTS (ICU + BMT) ─────────────────────────────────────
     * See header comment "EXCEL EXPORTS (ICU + BMT)" for the full spec.
     * Requires ExcelJS to be loaded on the host page BEFORE this script:
     *   <script src="https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js"></script>
     * Both reports share one styled-workbook builder (buildReportWorkbook)
     * so the logo, title, header styling and extraction-time signature
     * always look identical between the two report types and the two
     * departments.
     *
     * LANGUAGE: everything below is intentionally in ENGLISH — the Excel
     * reports are the only English-facing output of this module. The
     * on-screen UI (above) stays Arabic.
     */
    function ensureExcelJsLoaded() {
        if (!global.ExcelJS) {
            admToast('The Excel export library (ExcelJS) is not loaded on this page — add its <script> tag before admissions.js.', 'error');
            return false;
        }
        return true;
    }

    // Fetched once per page load and cached — every export reuses the same
    // base64 logo instead of re-downloading it. A failed fetch (network
    // issue, bucket renamed, etc.) degrades to "no logo" rather than
    // blocking the export entirely.
    let reportLogoBase64Cache = null;
    async function fetchReportLogoBase64() {
        if (reportLogoBase64Cache !== null) return reportLogoBase64Cache;
        try {
            const resp = await axios.get(REPORT_LOGO_URL, { responseType: 'arraybuffer' });
            const bytes = new Uint8Array(resp.data);
            let binary = '';
            for (let i = 0; i < bytes.byteLength; i++) binary += String.fromCharCode(bytes[i]);
            reportLogoBase64Cache = btoa(binary);
        } catch (e) {
            console.warn('admissions.js: could not load report logo, exporting without it', e);
            reportLogoBase64Cache = '';
        }
        return reportLogoBase64Cache;
    }

    // "date + time exactly" signature for the report footer, e.g.
    // "2026-09-27 - 04:12:35 PM".
    function reportSignatureLabel() {
        const d = new Date();
        const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true });
        return `${localISODate(d)} - ${time}`;
    }

    function triggerXlsxDownload(buffer, filename) {
        const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
    }

    const REPORT_HEADER_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4F46E5' } };   // indigo-600
    const REPORT_STRIPE_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEEF2FF' } };   // indigo-50
    const REPORT_THIN_BORDER = { style: 'thin', color: { argb: 'FFE5E7EB' } };
    const REPORT_CELL_BORDER = { top: REPORT_THIN_BORDER, bottom: REPORT_THIN_BORDER, left: REPORT_THIN_BORDER, right: REPORT_THIN_BORDER };

    // Shared builder: logo + bold department title + subtitle + styled
    // header row + striped data rows + extraction-time signature footer.
    // columns: [{ header, key, width }]; rows: [{ key: value, ... }].
    async function buildReportWorkbook({ deptKey, subtitle, columns, rows, sheetName }) {
        const workbook = new global.ExcelJS.Workbook();
        workbook.creator = 'Admissions Module';
        workbook.created = new Date();

        const worksheet = workbook.addWorksheet(sheetName || 'Report', {
            views: [{ rightToLeft: false, showGridLines: false }],
        });
        const colCount = columns.length;
        worksheet.columns = columns.map(c => ({ width: c.width || 16 }));

        // Row 1 — department title (bold, large, centered across every column).
        worksheet.mergeCells(1, 1, 1, colCount);
        const titleCell = worksheet.getCell(1, 1);
        titleCell.value = DEPT_REPORT_TITLES[deptKey] || deptKey;
        titleCell.font = { bold: true, size: 15, color: { argb: 'FF1E1B4B' } };
        titleCell.alignment = { horizontal: 'center', vertical: 'middle' };
        worksheet.getRow(1).height = 34;

        // Row 2 — subtitle (report type / period / record count).
        worksheet.mergeCells(2, 1, 2, colCount);
        const subCell = worksheet.getCell(2, 1);
        subCell.value = subtitle;
        subCell.font = { size: 11, italic: true, color: { argb: 'FF6B7280' } };
        subCell.alignment = { horizontal: 'center', vertical: 'middle' };
        worksheet.getRow(2).height = 20;

        worksheet.getRow(3).height = 8; // spacer row

        // Logo, floated over the top-left corner of rows 1-3.
        const logoBase64 = await fetchReportLogoBase64();
        if (logoBase64) {
            const imageId = workbook.addImage({ base64: logoBase64, extension: 'png' });
            worksheet.addImage(imageId, { tl: { col: 0.1, row: 0.1 }, ext: { width: 66, height: 66 } });
        }

        // Header row.
        const headerRowIdx = 4;
        const headerRow = worksheet.getRow(headerRowIdx);
        columns.forEach((c, i) => {
            const cell = headerRow.getCell(i + 1);
            cell.value = c.header;
            cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
            cell.fill = REPORT_HEADER_FILL;
            cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
            cell.border = REPORT_CELL_BORDER;
        });
        headerRow.height = 26;
        worksheet.views = [{ rightToLeft: false, showGridLines: false, state: 'frozen', ySplit: headerRowIdx }];

        // Data rows, lightly striped for readability.
        rows.forEach((r, idx) => {
            const row = worksheet.getRow(headerRowIdx + 1 + idx);
            columns.forEach((c, i) => {
                const cell = row.getCell(i + 1);
                cell.value = (r[c.key] === undefined || r[c.key] === null) ? '' : r[c.key];
                cell.alignment = { horizontal: 'center', vertical: 'middle' };
                cell.border = REPORT_CELL_BORDER;
                if (idx % 2 === 1) cell.fill = REPORT_STRIPE_FILL;
            });
        });

        // Footer signature row — exact extraction date + time.
        const sigRowIdx = headerRowIdx + rows.length + 2;
        worksheet.mergeCells(sigRowIdx, 1, sigRowIdx, colCount);
        const sigCell = worksheet.getCell(sigRowIdx, 1);
        sigCell.value = `Report generated on: ${reportSignatureLabel()}`;
        sigCell.font = { italic: true, size: 10, color: { argb: 'FF9CA3AF' } };
        sigCell.alignment = { horizontal: 'center' };

        return workbook;
    }

    // Extra per-department columns + per-row field builders, shared between
    // BOTH export types so the two reports never drift apart on what an ICU
    // or BMT row shows. English only.
    function deptExtraColumns(deptKey) {
        if (deptKey === 'ICU') {
            return [
                { header: 'Financial Category', key: 'finCat', width: 22 },
                { header: 'Neuro Surgery', key: 'neuro', width: 14 },
                { header: 'Bed Pool', key: 'bedPool', width: 16 },
            ];
        }
        if (deptKey === 'BMT') {
            return [
                { header: 'Financial Category', key: 'finCat', width: 22 },
                { header: 'Category Bucket', key: 'catBucket', width: 26 },
            ];
        }
        return [];
    }
    function deptExtraFields(deptKey, row, icuCatSupported) {
        if (deptKey === 'ICU') {
            const pool = icuCatSupported ? icuBedPoolOf(row) : null;
            return {
                finCat: icuCatSupported ? (financialCategoryName(row.financial_category_id) || 'Unspecified') : '-',
                neuro: icuCatSupported ? (row.is_neuro_surgery ? 'Yes' : 'No') : '-',
                bedPool: pool ? ICU_BED_POOL_LABELS[pool] : (icuCatSupported ? 'Unclassified' : '-'),
            };
        }
        if (deptKey === 'BMT') {
            return {
                finCat: financialCategoryName(row.financial_category_id) || 'Unspecified',
                catBucket: BMT_CATEGORY_LABELS[bmtCategoryBucketOf(row.financial_category_id)],
            };
        }
        return {};
    }

    // Report 1 — everyone currently admitted right now, with their
    // admission (starting) date and their days-so-far counted through
    // today (the moment the report is generated). English report.
    async function generateActivePatientsExport(deptId, deptKey) {
        const [rows, icuCatSupported] = await Promise.all([
            fetchActiveAdmissions(deptId),
            probeIcuCategorySupport(),
        ]);
        if ((deptKey === 'ICU' || deptKey === 'BMT') && !financialCategoryCache) await fetchFinancialCategories();

        const columns = [
            { header: '#', key: 'idx', width: 6 },
            { header: 'Patient Name', key: 'name', width: 26 },
            { header: 'National ID', key: 'nationalId', width: 18 },
            { header: 'File Number', key: 'fileNumber', width: 14 },
            { header: 'Age', key: 'age', width: 8 },
            { header: 'Check-in Date', key: 'checkIn', width: 14 },
            { header: 'Days So Far', key: 'daysSoFar', width: 14 },
            ...deptExtraColumns(deptKey),
        ];
        const dataRows = rows.map((a, i) => ({
            idx: i + 1,
            name: a.patients?.name || 'Unknown',
            nationalId: a.patients?.national_id || '-',
            fileNumber: a.patients?.patient_file_number || '-',
            age: computeAgeFromNationalId(a.patients?.national_id) ?? '-',
            checkIn: a.check_in_date,
            daysSoFar: totalStayNights(a.check_in_date, null),
            ...deptExtraFields(deptKey, a, icuCatSupported),
        }));

        const workbook = await buildReportWorkbook({
            deptKey,
            subtitle: `Currently admitted patients — Count: ${dataRows.length} — as of ${localISODate()}`,
            columns,
            rows: dataRows,
            sheetName: 'Active Patients',
        });
        const buffer = await workbook.xlsx.writeBuffer();
        triggerXlsxDownload(buffer, `${deptKey}_active_patients_${localISODate()}.xlsx`);
    }

    // Report 2 — every admission ROW overlapping [from, to] (a patient
    // re-admitted twice inside the period appears as two separate rows,
    // since each stay is its own row in patient_admissions and a genuinely
    // separate period of stay). Discharged rows show the real check-out
    // date + FULL length of stay; still-open rows show "Active" + the
    // length of stay counted through the moment the report is generated.
    // English report.
    async function generateHistoricalExport(deptId, deptKey, from, to) {
        const [rows, icuCatSupported] = await Promise.all([
            fetchAdmissionsOverlappingRange(deptId, from, to),
            probeIcuCategorySupport(),
        ]);
        if ((deptKey === 'ICU' || deptKey === 'BMT') && !financialCategoryCache) await fetchFinancialCategories();

        const columns = [
            { header: '#', key: 'idx', width: 6 },
            { header: 'Patient Name', key: 'name', width: 26 },
            { header: 'National ID', key: 'nationalId', width: 18 },
            { header: 'File Number', key: 'fileNumber', width: 14 },
            { header: 'Age', key: 'age', width: 8 },
            { header: 'Check-in Date', key: 'checkIn', width: 14 },
            { header: 'Check-out Date', key: 'checkOut', width: 16 },
            { header: 'Departure Status', key: 'status', width: 18 },
            { header: 'Length of Stay (days)', key: 'stayDays', width: 18 },
            ...deptExtraColumns(deptKey),
        ];
        const dataRows = rows.map((r, i) => {
            const active = !r.check_out_date;
            return {
                idx: i + 1,
                name: r.patients?.name || 'Unknown',
                nationalId: r.patients?.national_id || '-',
                fileNumber: r.patients?.patient_file_number || '-',
                age: computeAgeFromNationalId(r.patients?.national_id) ?? '-',
                checkIn: r.check_in_date,
                checkOut: active ? 'Active (not yet discharged)' : r.check_out_date,
                status: DEPARTURE_LABELS_EN[departureStatusOf(r)],
                stayDays: totalStayNights(r.check_in_date, r.check_out_date),
                ...deptExtraFields(deptKey, r, icuCatSupported),
            };
        });

        const workbook = await buildReportWorkbook({
            deptKey,
            subtitle: `Period report from ${from} to ${to} — Records: ${dataRows.length}`,
            columns,
            rows: dataRows,
            sheetName: 'Period Report',
        });
        const buffer = await workbook.xlsx.writeBuffer();
        triggerXlsxDownload(buffer, `${deptKey}_historical_report_${from}_to_${to}.xlsx`);
    }

    /* ── UI: small, generic utility modal (settings / export-period pickers)
     * Separate from ensureModalShell()'s #admModal (which hosts the whole
     * check-in/check-out panel) so opening a settings/export dialog while
     * the standalone Admissions PAGE (not the modal) is on screen doesn't
     * need that modal shell at all. Only one utility modal is ever open at
     * a time — opening a new one silently replaces any previous one. */
    function closeUtilModal() {
        const el = document.getElementById('admUtilModal');
        if (el) el.remove();
    }
    function openUtilModal(title, bodyHtml) {
        closeUtilModal();
        const div = document.createElement('div');
        div.id = 'admUtilModal';
        div.className = 'fixed inset-0 bg-black/40 backdrop-blur-sm z-[1000] flex items-center justify-center p-4';
        div.innerHTML = `
            <div dir="ltr" class="bg-white rounded-3xl shadow-2xl w-full max-w-sm text-left">
                <div class="p-5 border-b border-gray-100 flex items-center justify-between">
                    <h3 class="text-base font-bold text-gray-800">${title}</h3>
                    <button onclick="window._admUtil.close()" class="text-gray-400 hover:text-gray-700 hover:bg-gray-100 rounded-lg p-1.5 transition-colors">
                        <i class="ri-close-line text-xl"></i>
                    </button>
                </div>
                <div class="p-5">${bodyHtml}</div>
            </div>`;
        document.body.appendChild(div);
        return div;
    }
    global._admUtil = { close: closeUtilModal };

    /* ── UI: small shared presentational helpers ─────────────────────── */
    function initials(name) {
        const n = (name || '؟').trim();
        return n.charAt(0) || '؟';
    }
    function activeStatusPill() {
        return `<span class="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full whitespace-nowrap">
                    <span class="w-1.5 h-1.5 rounded-full bg-emerald-500"></span> نشط
                </span>`;
    }

    // Deterministic (id-based) avatar color so the active-patients list
    // doesn't render as a wall of identical indigo circles.
    const AVATAR_PALETTE = [
        'bg-indigo-100 text-indigo-700',
        'bg-emerald-100 text-emerald-700',
        'bg-amber-100 text-amber-700',
        'bg-rose-100 text-rose-700',
        'bg-sky-100 text-sky-700',
        'bg-violet-100 text-violet-700',
    ];
    function avatarClass(seed) {
        const n = Number(seed) || 0;
        return AVATAR_PALETTE[n % AVATAR_PALETTE.length];
    }

    /* ── UI: lightweight toast notifications ───────────────────────────
     * Self-contained (no external library) success/error feedback for
     * check-in / check-out / edit / delete. Replaces the old pattern of
     * "no alert = assume it worked", which is exactly what made the
     * delete bug invisible — now a toast only ever fires on a call that
     * actually resolved (and, thanks to assertRowAffected() above, a
     * write that was silently blocked by RLS now REJECTS instead of
     * resolving, so it correctly shows an error toast instead of a
     * false "deleted" one). */
    function ensureToastHost() {
        let host = document.getElementById('admToastHost');
        if (!host) {
            host = document.createElement('div');
            host.id = 'admToastHost';
            host.className = 'fixed top-4 left-1/2 -translate-x-1/2 z-[1200] flex flex-col items-center gap-2 pointer-events-none w-full px-4';
            document.body.appendChild(host);
        }
        return host;
    }
    function admToast(message, type) {
        const host = ensureToastHost();
        const tone = type === 'error'
            ? { bg: 'bg-rose-600', icon: 'ri-error-warning-line' }
            : { bg: 'bg-emerald-600', icon: 'ri-checkbox-circle-line' };
        const el = document.createElement('div');
        el.className = `pointer-events-auto ${tone.bg} text-white text-sm font-semibold px-4 py-2.5 rounded-xl shadow-lg flex items-center gap-2 opacity-0 -translate-y-2 transition-all duration-200 max-w-sm`;
        el.innerHTML = `<i class="${tone.icon} text-base shrink-0"></i><span>${message}</span>`;
        host.appendChild(el);
        requestAnimationFrame(() => { el.classList.remove('opacity-0', '-translate-y-2'); });
        const life = type === 'error' ? 4200 : 2400;
        setTimeout(() => {
            el.classList.add('opacity-0', '-translate-y-2');
            setTimeout(() => el.remove(), 200);
        }, life);
    }

    /* ── UI: department statistics strip ───────────────────────────────
     * Rendered at the top of every department tab into
     * #adm_<ctx>_statsRoot, scoped to ONE calendar month (defaults to the
     * current month, with ‹ › navigation). Reloaded by renderPanel()
     * after every write, so the numbers can never drift from the list and
     * history table below them.
     *
     * NOTE: everything here is on-screen UI → kept Arabic. */
    const AR_MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];
    const statsState = {}; // ctx -> { year, month }

    function currentMonthState() {
        const now = new Date();
        return { year: now.getFullYear(), month: now.getMonth() + 1 };
    }
    function fmtNum(n, digits) {
        if (n == null || isNaN(n)) return '—';
        return Number(n).toFixed(digits == null ? 0 : digits);
    }

    function statCard(opts) {
        const { label, value, sub, icon, tone, trend } = opts;
        const tones = {
            indigo:  'from-indigo-50 to-white border-indigo-100 text-indigo-600',
            emerald: 'from-emerald-50 to-white border-emerald-100 text-emerald-600',
            rose:    'from-rose-50 to-white border-rose-100 text-rose-600',
            amber:   'from-amber-50 to-white border-amber-100 text-amber-600',
            sky:     'from-sky-50 to-white border-sky-100 text-sky-600',
            gray:    'from-gray-50 to-white border-gray-200 text-gray-600',
        };
        const t = tones[tone || 'indigo'];
        const trendHTML = trend ? `
            <span class="inline-flex items-center gap-0.5 text-[10px] font-bold px-1.5 py-0.5 rounded-full ${trend.dir === 'up' ? 'text-emerald-700 bg-emerald-50' : trend.dir === 'down' ? 'text-rose-700 bg-rose-50' : 'text-gray-500 bg-gray-100'}">
                <i class="${trend.dir === 'up' ? 'ri-arrow-up-line' : trend.dir === 'down' ? 'ri-arrow-down-line' : 'ri-subtract-line'}"></i>${trend.label}
            </span>` : '';
        return `
            <div class="group bg-gradient-to-br ${t.split(' ').slice(0, 3).join(' ')} border rounded-2xl p-3.5 flex items-start gap-3 transition-all duration-200 hover:shadow-md hover:-translate-y-0.5">
                <div class="w-9 h-9 rounded-xl bg-white flex items-center justify-center text-lg shrink-0 shadow-sm ${t.split(' ').slice(3).join(' ')}">
                    <i class="${icon}"></i>
                </div>
                <div class="min-w-0 flex-1">
                    <div class="flex items-center justify-between gap-1.5">
                        <p class="text-[11px] font-bold text-gray-600 leading-tight uppercase tracking-wide">${label}</p>
                        ${trendHTML}
                    </div>
                    <p class="text-xl font-extrabold text-gray-900 leading-tight mt-0.5">${value}</p>
                    ${sub ? `<p class="text-[11px] text-gray-600 mt-0.5 leading-snug">${sub}</p>` : ''}
                </div>
            </div>`;
    }

    /* Collapsible "detailed breakdown" section, used to hold secondary /
     * drill-down statistics (bed-pool splits, room snapshots, category
     * breakdowns) so the primary strip stays scannable. Collapsed by
     * default; expands in place with no re-fetch. Any future detailed
     * view should be added as another card inside detailsHTML() rather
     * than the primary grid. */
    function detailsSection(ctx, detailsHTML) {
        if (!detailsHTML) return '';
        return `
            <div class="mt-4 pt-1">
                <button type="button" onclick="window._admPanel.toggleStatsDetails('${ctx}')"
                        id="adm_${ctx}_detailsToggle"
                        class="w-full flex items-center justify-center gap-1.5 text-xs font-bold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 rounded-xl py-2 transition-colors">
                    <span>Show Detailed Breakdown</span>
                    <i class="ri-arrow-down-s-line text-base transition-transform duration-200"></i>
                </button>
                <div id="adm_${ctx}_detailsBody" class="hidden mt-3 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                    ${detailsHTML}
                </div>
            </div>`;
    }

    // Banner shown only when the departure_type/departure_note columns are
    // still missing — tells the user exactly what to run, and why death
    // check-outs are refused until then.
    function departureMigrationBanner() {
        return `
            <div class="mb-4 bg-amber-50 border border-amber-200 rounded-2xl p-3.5 text-amber-900">
                <p class="text-sm font-bold flex items-center gap-1.5 mb-1"><i class="ri-alert-line"></i> تسجيل حالات الوفاة غير مفعّل</p>
                <p class="text-xs leading-relaxed mb-2">جدول <code>patient_admissions</code> لا يحتوي على عمودي <code>departure_type</code> و <code>departure_note</code>، لذلك لا يمكن تمييز خروج الوفاة عن الخروج الطبيعي. نفّذ هذا الأمر مرة واحدة في Supabase ثم أعد تحميل الصفحة:</p>
                <pre class="text-[11px] bg-white/70 border border-amber-200 rounded-lg p-2 overflow-x-auto text-left" dir="ltr">${DEPARTURE_MIGRATION_SQL}</pre>
            </div>`;
    }

    function statsHTML(ctx, s, deptKey) {
        const monthLabel = `${AR_MONTHS[s.month - 1]} ${s.year}`;
        const cards = [];   // primary, always-visible strip
        const details = []; // secondary, inside the collapsible section

        cards.push(statCard({
            label: 'Currently Active Cases', value: s.currentlyAdmitted, icon: 'ri-hotel-bed-line', tone: 'indigo',
            sub: s.longestActive ? `Longest current stay: ${s.longestActive.name} (${s.longestActive.nights}d)` : 'No patients currently admitted',
        }));
        cards.push(statCard({
            label: 'Admissions This Month', value: s.admittedThisMonth, icon: 'ri-login-box-line', tone: 'emerald',
            sub: `Net change: ${s.netChange > 0 ? '+' : ''}${s.netChange}`,
            trend: s.netChange !== 0 ? { dir: s.netChange > 0 ? 'up' : 'down', label: `${s.netChange > 0 ? '+' : ''}${s.netChange}` } : { dir: 'flat', label: '0' },
        }));
        cards.push(statCard({
            label: 'Discharges This Month', value: s.departuresThisMonth, icon: 'ri-logout-box-line', tone: 'sky',
            sub: `Regular: ${s.regularDepartures} • Died: ${s.diedDepartures} • Transferred: ${s.internalTransferDepartures}`,
        }));
        cards.push(statCard({
            label: 'Deaths This Month', value: s.diedDepartures, icon: 'ri-heart-2-line', tone: 'rose',
            sub: s.departuresThisMonth ? `Mortality rate: ${fmtNum(s.mortalityPct, 1)}%` : 'No discharges this month',
        }));
        cards.push(statCard({
            label: 'Avg. Length of Stay', value: `${fmtNum(s.avgStayCompleted, 1)}d`, icon: 'ri-time-line', tone: 'amber',
            sub: `Cases completed this month (${s.completedCount})`,
        }));
        cards.push(statCard({
            label: 'Occupied Bed-Nights', value: s.bedNights, icon: 'ri-calendar-check-line', tone: 'gray',
            sub: `${s.patientsTouched} patient(s) touched this month • avg ${fmtNum(s.avgStayInMonth, 1)}d in-month`,
        }));
        cards.push(statCard({
            label: 'Residents: Start → End', value: `${s.presentAtStart} → ${s.presentAtEnd}`, icon: 'ri-arrow-left-right-line', tone: 'indigo',
            sub: 'Patients in a bed on the 1st vs. the last day of the month',
        }));
        if (deptKey === 'ICU') {
            const occ = s.occupancy;
            cards.push(statCard({
                label: `Total Occupancy (${ICU_TOTAL_BEDS} Beds)`, value: occ ? `${fmtNum(occ.pct, 1)}%` : '—', icon: 'ri-pie-chart-2-line',
                tone: occ && occ.alert ? 'rose' : 'emerald',
                sub: occ ? `${occ.occupiedBedDays} of ${occ.capacityBedDays} bed-days${occ.elapsedDays < occ.daysInMonth ? ` (month-to-date: ${occ.elapsedDays} of ${occ.daysInMonth} days)` : ''}` : 'No data before tracking started',
            }));
            const co = s.categoryOccupancy;
            details.push(statCard({
                label: `State Fund Beds (${ICU_STATE_FUND_BEDS})`,
                value: co ? `${fmtNum(co.state.pct, 1)}%` : '—', icon: 'ri-government-line', tone: 'indigo',
                sub: co ? `${co.state.occupiedBedDays} of ${co.state.capacityBedDays} bed-days • ${co.state.patientCount} patient(s)` : 'Requires financial_category_id / is_neuro_surgery columns',
            }));
            details.push(statCard({
                label: `Private Beds (${ICU_PRIVATE_POOL_BEDS})`,
                value: co ? `${fmtNum(co.private.pct, 1)}%` : '—', icon: 'ri-vip-crown-2-line', tone: 'amber',
                sub: co ? `${co.private.occupiedBedDays} of ${co.private.capacityBedDays} bed-days • ${co.private.patientCount} patient(s)` : 'Requires financial_category_id / is_neuro_surgery columns',
            }));
            if (co && co.unclassifiedCount) {
                details.push(statCard({
                    label: 'Unclassified Cases', value: co.unclassifiedCount, icon: 'ri-question-line', tone: 'rose',
                    sub: `${co.unclassifiedBedDays} bed-day(s) not counted in either pool — check the financial category on these cases`,
                }));
            }
        }
        if (deptKey === 'BMT') {
            const rm = s.roomSnapshot;
            details.push(statCard({
                label: 'Free Active Rooms', value: rm ? `${rm.freeRooms} / ${rm.activeRooms}` : '—', icon: 'ri-door-open-line',
                tone: rm && rm.freeRooms === 0 ? 'rose' : 'emerald',
                sub: rm ? `Out of ${rm.totalRooms} total rooms — ${rm.currentlyAdmitted} currently admitted` : 'Could not load room data',
            }));
            details.push(statCard({
                label: 'Room Occupancy', value: rm ? `${fmtNum(rm.occupancyPctActive, 1)}%` : '—', icon: 'ri-pie-chart-2-line', tone: 'sky',
                sub: rm ? `Of active rooms (${rm.activeRooms}) • ${fmtNum(rm.occupancyPctTotal, 1)}% of full capacity (${rm.totalRooms})` : '',
            }));
            const cb = s.categoryBreakdown;
            details.push(statCard({
                label: BMT_CATEGORY_LABELS.healthOrg, value: cb ? cb.healthOrg : '—', icon: 'ri-government-line', tone: 'indigo',
                sub: cb ? `Out of ${cb.total} currently admitted` : 'Requires financial_category_id column',
            }));
            details.push(statCard({
                label: BMT_CATEGORY_LABELS.stateFund, value: cb ? cb.stateFund : '—', icon: 'ri-hand-coin-line', tone: 'amber',
                sub: cb ? `Out of ${cb.total} currently admitted` : '',
            }));
            details.push(statCard({
                label: BMT_CATEGORY_LABELS.uhia, value: cb ? cb.uhia : '—', icon: 'ri-shield-check-line', tone: 'sky',
                sub: cb ? `Out of ${cb.total} currently admitted` : '',
            }));
            details.push(statCard({
                label: BMT_CATEGORY_LABELS.private, value: cb ? cb.private : '—', icon: 'ri-vip-crown-2-line', tone: 'gray',
                sub: cb ? `Any other financial category, out of ${cb.total}` : '',
            }));
        }

        const alertBox = (deptKey === 'ICU' && s.occupancy && s.occupancy.alert) ? `
            <div class="mt-3 text-xs bg-rose-50 border border-rose-100 text-rose-700 rounded-xl p-2.5 flex items-start gap-1.5">
                <i class="ri-error-warning-line mt-0.5"></i>
                <span>Occupancy fell below the guaranteed floor (${ICU_GUARANTEED_BEDS} beds × ${s.occupancy.elapsedDays} days) — likely a missed check-in/check-out booking.</span>
            </div>` : '';

        const emptyNote = s.preTracking ? `
            <div class="mt-3 text-xs bg-gray-50 border border-gray-200 text-gray-600 rounded-xl p-2.5">
                No data recorded for this month (before check-in/check-out tracking started on ${ROLLOUT_DATE}).
            </div>` : '';

        return `
            <div dir="ltr" class="bg-white border border-gray-200 rounded-2xl p-4 sm:p-5 shadow-sm text-left">
                <div class="flex flex-wrap items-center justify-between gap-2 mb-4">
                    <p class="text-sm font-bold text-gray-800 flex items-center gap-2">
                        <i class="ri-bar-chart-box-line text-indigo-500"></i> Department Statistics
                    </p>
                    <div class="flex items-center gap-1">
                        <button onclick="window._admPanel.shiftStatsMonth('${ctx}', -1)"
                                class="w-8 h-8 rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-50 transition-colors" title="Previous month">
                            <i class="ri-arrow-left-s-line"></i>
                        </button>
                        <span class="text-sm font-bold text-gray-800 px-2 min-w-[7.5rem] text-center">${monthLabel}</span>
                        <button onclick="window._admPanel.shiftStatsMonth('${ctx}', 1)"
                                class="w-8 h-8 rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-50 transition-colors" title="Next month">
                            <i class="ri-arrow-right-s-line"></i>
                        </button>
                        <button onclick="window._admPanel.resetStatsMonth('${ctx}')"
                                class="text-xs font-bold text-indigo-600 hover:text-indigo-800 px-2 py-1 rounded-lg hover:bg-indigo-50 transition-colors">This Month</button>
                        ${deptKey === 'BMT' ? `
                        <button onclick="window._admPanel.editBmtActiveRooms('${ctx}')"
                                class="w-8 h-8 rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-50 transition-colors mr-1" title="Edit active rooms">
                            <i class="ri-settings-3-line"></i>
                        </button>` : ''}
                        <div class="w-px h-6 bg-gray-200 mx-1"></div>
                        <button onclick="window._admPanel.exportActivePatients('${ctx}')"
                                class="inline-flex items-center gap-1 text-xs font-bold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 px-2.5 py-1.5 rounded-lg transition-colors" title="Export currently active patients">
                            <i class="ri-file-excel-2-line"></i> Active Patients
                        </button>
                        <button onclick="window._admPanel.promptHistoricalExport('${ctx}')"
                                class="inline-flex items-center gap-1 text-xs font-bold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 px-2.5 py-1.5 rounded-lg transition-colors" title="Export a historical period report">
                            <i class="ri-file-excel-2-line"></i> Period Report
                        </button>
                    </div>
                </div>
                <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                    ${cards.join('')}
                </div>
                ${detailsSection(ctx, details.join(''))}
                ${alertBox}${emptyNote}
            </div>`;
    }

    async function renderStats(ctx) {
        if (panelState[ctx] && panelState[ctx].deptKey === 'CASES') return renderCasesStats(ctx);
        const root = document.getElementById(`adm_${ctx}_statsRoot`);
        if (!root) return;
        const st = panelState[ctx];
        if (!statsState[ctx]) statsState[ctx] = currentMonthState();
        const { year, month } = statsState[ctx];
        root.innerHTML = '<div dir="ltr" class="bg-white border border-gray-200 rounded-2xl p-6 text-center text-gray-500"><i class="ri-loader-4-line animate-spin text-xl"></i></div>';
        try {
            const s = await monthlyDeptStats(st.deptId, year, month, { isIcu: st.deptKey === 'ICU', isBmt: st.deptKey === 'BMT' });
            root.innerHTML = statsHTML(ctx, s, st.deptKey);
        } catch (e) {
            console.error('Admissions stats failed:', e);
            root.innerHTML = '<div dir="ltr" class="bg-rose-50 border border-rose-100 text-rose-700 text-sm rounded-2xl p-4 text-left">Failed to load department statistics.</div>';
        }
    }

    /* ── UI: shared check-in/check-out panel ──────────────────────────
     * Used by BOTH the standalone Admissions page (one tab per dept)
     * and the legacy _adm.open() modal (still here for any other module
     * that calls it directly, e.g. an ICU-bills "Manage Admissions"
     * button). Only one instance of each context ('modal' | 'page') is
     * ever visible at once, so state is kept per-context rather than
     * per-department — switching the page's active tab just swaps
     * `panelState.page.deptId` and re-renders into the same container. */
    const panelState = {
        modal: { deptId: null, deptKey: null, containerId: 'admModalBody', searchTimeout: null },
        page:  { deptId: null, deptKey: null, containerId: 'admissionsPageBody', searchTimeout: null },
    };

    // Financial-category select, used by BOTH the ICU and BMT check-in
    // forms — showNeuro adds the "is neuro surgery" checkbox (ICU only;
    // that flag has no meaning for BMT). Hidden entirely (and never sent
    // to checkIn()) when the schema doesn't have the columns yet
    // (icuCategorySupported === false).
    function financialCheckInFieldsHTML(ctx, financialCategories, showNeuro) {
        return `
            <div class="w-full flex flex-col sm:flex-row sm:items-end gap-3 mt-3 pt-3 border-t border-indigo-100/70">
                <div class="flex-1 min-w-[10rem]">
                    <label class="block text-xs font-semibold text-gray-500 mb-1.5">فئة التحصيل المالية</label>
                    <select id="adm_${ctx}_finCat"
                            class="w-full p-2.5 border border-gray-200 rounded-xl bg-white text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/40 focus:border-indigo-400 transition shadow-sm">
                        <option value="">— اختر الفئة —</option>
                        ${financialCategories.map(c => `<option value="${c.id}">${c.category_name}</option>`).join('')}
                    </select>
                </div>
                ${showNeuro ? `
                <label class="inline-flex items-center gap-2 bg-white border border-gray-200 rounded-xl px-3.5 py-2.5 shadow-sm cursor-pointer select-none">
                    <input type="checkbox" id="adm_${ctx}_neuro" class="w-4 h-4 accent-indigo-600">
                    <span class="text-sm font-medium text-gray-700">عملية جراحة أعصاب (يُحسب ضمن Bed الأعصاب/الخاص بغض النظر عن الفئة)</span>
                </label>` : ''}
            </div>`;
    }

    function panelHTML(ctx, active, departureSupported, deptKey, financialCategories, icuCategorySupported) {
        const showFinCat = (deptKey === 'ICU' || deptKey === 'BMT') && icuCategorySupported !== false;
        return `
            <div class="space-y-7">
                ${departureSupported === false ? departureMigrationBanner() : ''}

                <!-- Department statistics strip — filled async by renderStats()
                     right after this panel is inserted into the DOM. -->
                <div id="adm_${ctx}_statsRoot"></div>

                <!-- Search + check-in -->
                <div class="bg-gradient-to-br from-indigo-50 via-white to-white border border-indigo-100/70 rounded-2xl p-4 sm:p-5">
                    <div class="flex items-center gap-2 mb-3.5">
                        <i class="ri-user-add-line text-indigo-500"></i>
                        <p class="text-sm font-bold text-gray-700">تسجيل دخول جديد</p>
                    </div>
                    <div class="flex flex-wrap">
                        <div class="w-full flex flex-col sm:flex-row sm:items-end gap-3">
                            <div class="flex-1 relative">
                                <label class="block text-xs font-semibold text-gray-500 mb-1.5">بحث عن مريض</label>
                                <div class="relative">
                                    <i class="ri-search-line absolute top-1/2 -translate-y-1/2 right-3 text-gray-400 pointer-events-none"></i>
                                    <input type="text" id="adm_${ctx}_search" placeholder="ابحث بالاسم / الرقم القومي / رقم الملف"
                                           class="w-full pr-9 pl-3 py-2.5 border border-gray-200 rounded-xl bg-white text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/40 focus:border-indigo-400 transition shadow-sm"
                                           autocomplete="off" oninput="window._admPanel.search('${ctx}')">
                                </div>
                                <input type="hidden" id="adm_${ctx}_patientId">
                                <div id="adm_${ctx}_dropdown" class="absolute z-50 w-full mt-1 bg-white border border-gray-200 rounded-xl shadow-lg max-h-60 overflow-y-auto hidden"></div>
                            </div>
                            <div>
                                <label class="block text-xs font-semibold text-gray-500 mb-1.5">تاريخ الدخول</label>
                                <!-- Intentionally no min/max: past-dated (backfilled) check-ins must be allowed. -->
                                <input type="date" id="adm_${ctx}_checkInDate" value="${localISODate()}"
                                       class="p-2.5 border border-gray-200 rounded-xl bg-white text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/40 focus:border-indigo-400 transition shadow-sm">
                            </div>
                            <button onclick="window._admPanel.doCheckIn('${ctx}')"
                                    class="inline-flex items-center justify-center gap-1.5 bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white px-4 py-2.5 rounded-xl text-sm font-semibold shadow-sm shadow-indigo-200/70 transition-colors whitespace-nowrap">
                                <i class="ri-login-box-line"></i> تسجيل دخول
                            </button>
                        </div>
                        ${showFinCat ? financialCheckInFieldsHTML(ctx, financialCategories || [], deptKey === 'ICU') : ''}
                    </div>
                </div>

                <!-- Active patients -->
                <div>
                    <div class="flex items-center gap-2 mb-3">
                        <i class="ri-pulse-line text-emerald-500"></i>
                        <p class="text-sm font-bold text-gray-700">المرضى Currently Active Cases</p>
                        <span class="text-[11px] font-semibold text-indigo-700 bg-indigo-50 px-2 py-0.5 rounded-full">${active.length}</span>
                    </div>
                    <div class="space-y-2">
                        ${active.length ? active.map(a => `
                            <div class="bg-white border border-gray-200 rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-3 hover:border-indigo-200 hover:shadow-md transition-all">
                                <div class="flex items-center gap-3 min-w-0">
                                    <div class="w-9 h-9 rounded-full ${avatarClass(a.id)} font-bold flex items-center justify-center shrink-0">
                                        ${initials(a.patients?.name)}
                                    </div>
                                    <div class="min-w-0">
                                        <div class="flex items-center gap-2 flex-wrap">
                                            <div class="font-semibold text-gray-800 truncate">${a.patients?.name || 'غير معروف'}</div>
                                            ${activeStatusPill()}
                                        </div>
                                        <div class="text-xs text-gray-500 flex flex-wrap items-center gap-1.5 mt-0.5">
                                            <span>${admNidBtn(a.patients?.national_id)}</span>
                                            <span class="text-gray-300">|</span>
                                            <span>العمر: ${ageCell(a.patients?.national_id)}</span>
                                            ${showFinCat ? `
                                            <span class="text-gray-300">|</span>
                                            <span id="adm_${ctx}_cfin_view_${a.id}" class="text-indigo-600 font-medium">${a.financial_category_id != null ? (financialCategoryName(a.financial_category_id) || 'فئة غير معروفة') : 'بدون فئة'}</span>
                                            ${finCatEditSelectHTML(`adm_${ctx}_cfin_edit_${a.id}`, a.financial_category_id, 'hidden')}` : ''}
                                            ${deptKey === 'ICU' && a.is_neuro_surgery ? `
                                            <span class="inline-flex items-center gap-0.5 text-[10px] font-semibold text-violet-700 bg-violet-50 px-1.5 py-0.5 rounded-full border border-violet-100">
                                                <i class="ri-brain-line"></i> جراحة أعصاب
                                            </span>` : ''}
                                            <span class="text-gray-300">|</span>
                                            <span>دخول:</span>
                                            <span id="adm_${ctx}_cid_view_${a.id}" class="font-medium text-gray-700">${a.check_in_date}</span>
                                            <!-- Intentionally no min/max on this edit field either. -->
                                            <input type="date" id="adm_${ctx}_cid_edit_${a.id}" value="${a.check_in_date}"
                                                   class="hidden p-1 border border-gray-200 rounded-lg text-xs">
                                            <button id="adm_${ctx}_cid_savebtn_${a.id}" onclick="window._admPanel.saveCheckInEdit('${ctx}', ${a.id})"
                                                    class="hidden text-emerald-600 hover:text-emerald-800 font-semibold">حفظ</button>
                                            <button id="adm_${ctx}_cid_cancelbtn_${a.id}" onclick="window._admPanel.cancelCheckInEdit('${ctx}', ${a.id})"
                                                    class="hidden text-gray-400 hover:text-gray-600">إلغاء</button>
                                        </div>
                                    </div>
                                </div>
                                <div class="flex flex-wrap items-center gap-1.5 shrink-0 justify-end">
                                    <!-- Intentionally no min/max: allows recording a checkout dated before today. -->
                                    <input type="date" id="adm_${ctx}_out_${a.id}" value="${localISODate()}"
                                           class="p-1.5 border border-gray-200 rounded-lg text-sm bg-white shadow-sm">
                                    <!-- نوع الخروج: normal discharge vs DIED CASE DEPARTURE.
                                         Picking "وفاة" reveals an optional note field and
                                         changes the confirmation prompt (see doCheckOut). -->
                                    <select id="adm_${ctx}_outtype_${a.id}" onchange="window._admPanel.onDepartureTypeChange('${ctx}', ${a.id})"
                                            class="p-1.5 border border-gray-200 rounded-lg text-sm bg-white shadow-sm" title="نوع الخروج">
                                        <option value="${DEPARTURE_REGULAR}">${DEPARTURE_LABELS.regular}</option>
                                        <option value="${DEPARTURE_DIED}">${DEPARTURE_LABELS.died}</option>
                                        <option value="${DEPARTURE_INTERNAL}">${DEPARTURE_LABELS.internal_transfer}</option>
                                    </select>
                                    <input type="text" id="adm_${ctx}_outnote_${a.id}" placeholder="ملاحظة الوفاة (اختياري)"
                                           class="hidden p-1.5 border border-rose-200 rounded-lg text-sm bg-rose-50/50 w-48 shadow-sm">
                                    <button id="adm_${ctx}_outbtn_${a.id}" onclick="window._admPanel.doCheckOut('${ctx}', ${a.id})"
                                            class="inline-flex items-center gap-1 bg-rose-600 hover:bg-rose-700 text-white px-3 py-1.5 rounded-lg text-sm font-medium transition-colors shadow-sm">
                                        <i class="ri-logout-box-line"></i> خروج
                                    </button>
                                    <div class="w-px h-6 bg-gray-200 mx-1"></div>
                                    <!-- The two per-entry actions: edit the check-in date, or remove the
                                         record entirely. -->
                                    <button id="adm_${ctx}_cid_editbtn_${a.id}" onclick="window._admPanel.editCheckIn('${ctx}', ${a.id})"
                                            class="text-gray-400 hover:text-indigo-600 p-1.5 rounded-lg hover:bg-indigo-50 transition-colors" title="تعديل تاريخ الدخول والفئة المالية">
                                        <i class="ri-pencil-line"></i>
                                    </button>
                                    <button onclick="window._admPanel.deleteAdmissionRow('${ctx}', ${a.id})"
                                            class="text-gray-400 hover:text-rose-600 p-1.5 rounded-lg hover:bg-rose-50 transition-colors" title="حذف هذا السجل نهائياً">
                                        <i class="ri-delete-bin-line"></i>
                                    </button>
                                </div>
                            </div>
                        `).join('') : `<div class="p-8 text-sm text-gray-400 text-center bg-gray-50 rounded-xl border border-dashed border-gray-200">
                                <i class="ri-hotel-bed-line text-3xl block mb-2 text-gray-300"></i>
                                لا يوجد مرضى مقيمون حالياً
                            </div>`}
                    </div>
                </div>

                <!-- Admissions history / records log — filters + table, see
                     renderHistoryTable() below. Filled async right after this
                     panel is inserted into the DOM. -->
                <div id="adm_${ctx}_historyRoot"></div>
            </div>`;
    }

    async function renderPanel(ctx) {
        const st = panelState[ctx];
        const container = document.getElementById(st.containerId);
        if (!container) return;
        container.innerHTML = '<div class="text-center text-gray-400 py-10"><i class="ri-loader-4-line animate-spin text-3xl"></i></div>';
        const [active, departureSupported, icuCategorySupported, financialCategories] = await Promise.all([
            fetchActiveAdmissions(st.deptId),
            probeDepartureSupport(),
            probeIcuCategorySupport(),
            st.deptKey === 'ICU' || st.deptKey === 'BMT' ? fetchFinancialCategories() : Promise.resolve([]),
        ]);
        container.innerHTML = panelHTML(ctx, active, departureSupported, st.deptKey, financialCategories, icuCategorySupported);
        // Fire-and-forget — fill #adm_<ctx>_statsRoot and
        // #adm_<ctx>_historyRoot once resolved, neither blocks the
        // (already-rendered) active-patients list above. Because both run
        // on every renderPanel(), the stats strip is recalculated after
        // every check-in / check-out / edit / delete.
        renderStats(ctx);
        initHistoryTable(ctx);
    }

    /* ── UI: admissions history / records table ────────────────────────
     * Per-context filter state (national ID / creator / date range) +
     * the current page of rows. Reset every time a department tab is
     * (re)opened via initHistoryTable(). */
    const HISTORY_PAGE_SIZE = 50;
    const historyState = {}; // ctx -> { deptId, nationalId, createdBy, departureType, from, to, offset, rows, totalCount }

    function historyFiltersHTML(ctx, creatorOptions) {
        const hs = historyState[ctx];
        return `
            <div class="flex flex-wrap items-end gap-3 mb-4 bg-gray-50/80 border border-gray-100 rounded-2xl p-3.5">
                <div>
                    <label class="block text-xs font-semibold mb-1 text-gray-500">الرقم القومي</label>
                    <input type="text" id="adm_${ctx}_f_nid" value="${hs.nationalId || ''}"
                           placeholder="ابحث بالرقم القومي" class="p-2 border border-gray-200 rounded-lg text-sm w-44 bg-white shadow-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/40">
                </div>
                <div>
                    <label class="block text-xs font-semibold mb-1 text-gray-500">سجّله</label>
                    <select id="adm_${ctx}_f_creator" class="p-2 border border-gray-200 rounded-lg text-sm w-44 bg-white shadow-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/40">
                        <option value="">الكل</option>
                        ${creatorOptions.map(o => `<option value="${o.id}" ${hs.createdBy === o.id ? 'selected' : ''}>${o.label}</option>`).join('')}
                    </select>
                </div>
                <div>
                    <label class="block text-xs font-semibold mb-1 text-gray-500">نوع الخروج</label>
                    <select id="adm_${ctx}_f_dtype" class="p-2 border border-gray-200 rounded-lg text-sm w-36 bg-white shadow-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/40">
                        <option value="" ${!hs.departureType ? 'selected' : ''}>الكل</option>
                        <option value="active" ${hs.departureType === 'active' ? 'selected' : ''}>مقيم حالياً</option>
                        <option value="${DEPARTURE_REGULAR}" ${hs.departureType === DEPARTURE_REGULAR ? 'selected' : ''}>${DEPARTURE_LABELS.regular}</option>
                        <option value="${DEPARTURE_DIED}" ${hs.departureType === DEPARTURE_DIED ? 'selected' : ''}>${DEPARTURE_LABELS.died}</option>
                        <option value="${DEPARTURE_INTERNAL}" ${hs.departureType === DEPARTURE_INTERNAL ? 'selected' : ''}>${DEPARTURE_LABELS.internal_transfer}</option>
                    </select>
                </div>
                <div>
                    <label class="block text-xs font-semibold mb-1 text-gray-500">من تاريخ الدخول</label>
                    <input type="date" id="adm_${ctx}_f_from" value="${hs.from || ''}" class="p-2 border border-gray-200 rounded-lg text-sm bg-white shadow-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/40">
                </div>
                <div>
                    <label class="block text-xs font-semibold mb-1 text-gray-500">إلى تاريخ الدخول</label>
                    <input type="date" id="adm_${ctx}_f_to" value="${hs.to || ''}" class="p-2 border border-gray-200 rounded-lg text-sm bg-white shadow-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/40">
                </div>
                <button onclick="window._admPanel.applyHistoryFilters('${ctx}')"
                        class="inline-flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-700 text-white px-3.5 py-2 rounded-lg text-sm font-semibold transition-colors shadow-sm">
                    <i class="ri-search-line"></i> بحث
                </button>
                <button onclick="window._admPanel.clearHistoryFilters('${ctx}')"
                        class="inline-flex items-center gap-1.5 text-gray-500 hover:text-gray-700 hover:bg-gray-100 px-3.5 py-2 rounded-lg text-sm font-medium transition-colors">
                    <i class="ri-filter-off-line"></i> مسح الفلاتر
                </button>
            </div>`;
    }

    function occupationCell(checkIn, checkOut) {
        const nights = totalStayNights(checkIn, checkOut);
        if (checkOut) return `${nights} يوم`;
        return `<span class="text-emerald-700 font-medium">${nights} يوم (مستمر)</span>`;
    }

    // Financial-category column/edit is only meaningful for ICU / BMT, and only
    // when patient_admissions.financial_category_id exists.
    function histFinCatShown(ctx) {
        const k = panelState[ctx] && panelState[ctx].deptKey;
        return (k === 'ICU' || k === 'BMT') && icuCategorySupport !== false;
    }
    function finCatEditSelectHTML(id, currentId, cls) {
        const cats = financialCategoryCache || [];
        const hasCurrent = currentId == null || cats.some(c => Number(c.id) === Number(currentId));
        return `<select id="${id}" class="${cls || ''} p-1 border border-gray-200 rounded-lg text-xs w-40 bg-white">
            <option value="">— بدون تغيير / غير محدد —</option>
            ${cats.map(c => `<option value="${c.id}" ${Number(c.id) === Number(currentId) ? 'selected' : ''}>${c.category_name}</option>`).join('')}
            ${hasCurrent ? '' : `<option value="${currentId}" selected>${financialCategoryName(currentId) || 'فئة غير معروفة / غير فعّالة'}</option>`}
        </select>`;
    }
    function readFinCatEdit(id) {
        const v = document.getElementById(id)?.value;
        return v ? Number(v) : undefined;
    }

    function historyTableHTML(ctx) {
        const hs = historyState[ctx];
        const rows = hs.rows || [];
        return `
            <div class="border border-gray-200 rounded-2xl overflow-hidden shadow-sm">
                <div class="overflow-x-auto">
                    <table class="w-full text-sm">
                        <thead class="bg-gray-50 sticky top-0 z-10">
                            <tr class="border-b border-gray-200">
                                <th class="text-right py-2.5 px-3 font-semibold text-gray-500 text-xs uppercase tracking-wide">المريض</th>
                                <th class="text-right py-2.5 px-3 font-semibold text-gray-500 text-xs uppercase tracking-wide">الرقم القومي</th>
                                <th class="text-right py-2.5 px-3 font-semibold text-gray-500 text-xs uppercase tracking-wide">تاريخ الدخول</th>
                                <th class="text-right py-2.5 px-3 font-semibold text-gray-500 text-xs uppercase tracking-wide">تاريخ الخروج</th>
                                <th class="text-right py-2.5 px-3 font-semibold text-gray-500 text-xs uppercase tracking-wide">نوع الخروج</th>
                                ${histFinCatShown(ctx) ? '<th class="text-right py-2.5 px-3 font-semibold text-gray-500 text-xs uppercase tracking-wide">الفئة المالية</th>' : ''}
                                <th class="text-right py-2.5 px-3 font-semibold text-gray-500 text-xs uppercase tracking-wide">مدة الإقامة</th>
                                <th class="text-right py-2.5 px-3 font-semibold text-gray-500 text-xs uppercase tracking-wide">سجّله</th>
                                <th class="text-right py-2.5 px-3 font-semibold text-gray-500 text-xs uppercase tracking-wide">إجراءات</th>
                            </tr>
                        </thead>
                        <tbody class="divide-y divide-gray-100">
                            ${rows.length ? rows.map(r => `
                                <tr class="hover:bg-indigo-50/40 transition-colors">
                                    <td class="py-2.5 px-3 font-medium text-gray-700 whitespace-nowrap">${r.patients?.name || 'غير معروف'}</td>
                                    <td class="py-2.5 px-3 text-gray-500 whitespace-nowrap">${admNidBtn(r.patients?.national_id)}</td>
                                    <td class="py-2.5 px-3 whitespace-nowrap">
                                        <span id="adm_${ctx}_hcid_view_${r.id}">${r.check_in_date}</span>
                                        <!-- Intentionally no min/max: correcting to a past date must work. -->
                                        <input type="date" id="adm_${ctx}_hcid_edit_${r.id}" value="${r.check_in_date}"
                                               class="hidden p-1 border border-gray-200 rounded-lg text-xs w-36">
                                    </td>
                                    <td class="py-2.5 px-3 whitespace-nowrap">
                                        <span id="adm_${ctx}_hcod_view_${r.id}">${r.check_out_date ? r.check_out_date : activeStatusPill()}</span>
                                        <!-- Intentionally no min/max here either. -->
                                        <input type="date" id="adm_${ctx}_hcod_edit_${r.id}" value="${r.check_out_date || ''}"
                                               class="hidden p-1 border border-gray-200 rounded-lg text-xs w-36">
                                    </td>
                                    <!-- نوع الخروج — view is a pill, edit turns it into a
                                         select so a discharge wrongly saved as normal can be
                                         corrected to a died case (and vice versa). -->
                                    <td class="py-2.5 px-3 whitespace-nowrap">
                                        <span id="adm_${ctx}_hdtype_view_${r.id}">
                                            ${departurePill(r)}
                                            ${r.departure_note ? `<span class="block text-[11px] text-gray-400 mt-0.5 max-w-[12rem] truncate" title="${String(r.departure_note).replace(/"/g, '&quot;')}">${r.departure_note}</span>` : ''}
                                        </span>
                                        <span id="adm_${ctx}_hdtype_editwrap_${r.id}" class="hidden flex flex-col gap-1">
                                            <select id="adm_${ctx}_hdtype_edit_${r.id}" class="p-1 border border-gray-200 rounded-lg text-xs w-32">
                                                <option value="${DEPARTURE_REGULAR}" ${departureStatusOf(r) === DEPARTURE_REGULAR ? 'selected' : ''}>${DEPARTURE_LABELS.regular}</option>
                                                <option value="${DEPARTURE_DIED}" ${isDiedRow(r) ? 'selected' : ''}>${DEPARTURE_LABELS.died}</option>
                                                <option value="${DEPARTURE_INTERNAL}" ${isInternalTransferRow(r) ? 'selected' : ''}>${DEPARTURE_LABELS.internal_transfer}</option>
                                            </select>
                                            <input type="text" id="adm_${ctx}_hdnote_edit_${r.id}" value="${String(r.departure_note || '').replace(/"/g, '&quot;')}"
                                                   placeholder="ملاحظة (اختياري)" class="p-1 border border-gray-200 rounded-lg text-xs w-32">
                                        </span>
                                    </td>
                                    ${histFinCatShown(ctx) ? `<td class="py-2.5 px-3 whitespace-nowrap">
                                        <span id="adm_${ctx}_hfin_view_${r.id}" class="text-indigo-700 text-xs font-medium">${r.financial_category_id != null ? (financialCategoryName(r.financial_category_id) || 'فئة غير معروفة') : '-'}</span>
                                        ${finCatEditSelectHTML(`adm_${ctx}_hfin_edit_${r.id}`, r.financial_category_id, 'hidden')}
                                    </td>` : ''}
                                    <td class="py-2.5 px-3 whitespace-nowrap">${occupationCell(r.check_in_date, r.check_out_date)}</td>
                                    <td class="py-2.5 px-3 text-gray-500 whitespace-nowrap">${r._creatorLabel || '-'}</td>
                                    <td class="py-2.5 px-3">
                                        <div class="flex items-center gap-1">
                                            <!-- The two per-record actions: edit both dates, or remove the
                                                 record entirely. -->
                                            <button id="adm_${ctx}_hedit_${r.id}" onclick="window._admPanel.editHistoryDates('${ctx}', ${r.id})"
                                                    class="text-gray-400 hover:text-indigo-600 p-1.5 rounded-lg hover:bg-indigo-50 transition-colors" title="تعديل التواريخ ونوع الخروج والفئة المالية">
                                                <i class="ri-pencil-line"></i>
                                            </button>
                                            <button id="adm_${ctx}_hdel_${r.id}" onclick="window._admPanel.deleteHistoryRow('${ctx}', ${r.id})"
                                                    class="text-gray-400 hover:text-rose-600 p-1.5 rounded-lg hover:bg-rose-50 transition-colors" title="حذف هذا السجل نهائياً">
                                                <i class="ri-delete-bin-line"></i>
                                            </button>
                                            <button id="adm_${ctx}_hsave_${r.id}" onclick="window._admPanel.saveHistoryDatesEdit('${ctx}', ${r.id})"
                                                    class="hidden text-emerald-600 hover:text-emerald-800 font-semibold text-xs px-1.5 py-1">حفظ</button>
                                            <button id="adm_${ctx}_hcancel_${r.id}" onclick="window._admPanel.cancelHistoryDatesEdit('${ctx}', ${r.id})"
                                                    class="hidden text-gray-400 hover:text-gray-600 text-xs px-1.5 py-1">إلغاء</button>
                                        </div>
                                    </td>
                                </tr>
                            `).join('') : `<tr><td colspan="${histFinCatShown(ctx) ? 9 : 8}" class="py-10 text-center text-gray-400"><i class="ri-inbox-line text-2xl block mb-1.5 text-gray-300"></i>لا توجد نتائج مطابقة</td></tr>`}
                        </tbody>
                    </table>
                </div>
            </div>
            <div class="flex items-center justify-between mt-2.5">
                <p class="text-xs text-gray-400">
                    ${hs.totalCount != null ? `عرض ${rows.length} من ${hs.totalCount}` : `عرض ${rows.length} سجل`}
                </p>
                ${(hs.totalCount == null || rows.length < hs.totalCount) ? `
                    <button onclick="window._admPanel.loadMoreHistory('${ctx}')" class="inline-flex items-center gap-1 text-indigo-600 hover:text-indigo-800 text-sm font-medium">
                        تحميل المزيد <i class="ri-arrow-down-line"></i>
                    </button>` : ''}
            </div>`;
    }

    async function initHistoryTable(ctx) {
        const st = panelState[ctx];
        historyState[ctx] = { deptId: st.deptId, nationalId: '', createdBy: '', departureType: '', from: '', to: '', offset: 0, rows: [], totalCount: null };
        await loadHistoryPage(ctx, /* reset */ true);
    }

    async function loadHistoryPage(ctx, reset) {
        const root = document.getElementById(`adm_${ctx}_historyRoot`);
        if (!root) return;
        const hs = historyState[ctx];
        if (reset) {
            root.innerHTML = '<p class="text-sm font-bold text-gray-700 mb-3 flex items-center gap-2"><i class="ri-history-line text-indigo-500"></i>سجل الدخول والخروج</p><div class="text-center text-gray-400 py-6"><i class="ri-loader-4-line animate-spin text-xl"></i></div>';
        }
        const creatorOptions = await fetchCreatorOptions(hs.deptId);
        try {
            const { rows, totalCount } = await fetchAdmissionsFiltered(hs.deptId, {
                nationalId: hs.nationalId, createdBy: hs.createdBy, departureType: hs.departureType, from: hs.from, to: hs.to,
                limit: HISTORY_PAGE_SIZE, offset: hs.offset,
            });
            const byId = {};
            creatorOptions.forEach(o => { byId[o.id] = o.label; });
            rows.forEach(r => { r._creatorLabel = r.created_by ? (byId[r.created_by] || `مستخدم ${String(r.created_by).slice(0, 8)}`) : '-'; });

            hs.rows = reset ? rows : hs.rows.concat(rows);
            hs.totalCount = totalCount;

            root.innerHTML = `
                <p class="text-sm font-bold text-gray-700 mb-3 flex items-center gap-2"><i class="ri-history-line text-indigo-500"></i>سجل الدخول والخروج</p>
                ${historyFiltersHTML(ctx, creatorOptions)}
                <div id="adm_${ctx}_historyTable">${historyTableHTML(ctx)}</div>`;
        } catch (e) {
            console.error('Admissions history load failed:', e);
            root.innerHTML = '<p class="text-sm font-bold text-gray-700 mb-3 flex items-center gap-2"><i class="ri-history-line text-indigo-500"></i>سجل الدخول والخروج</p><p class="text-sm text-rose-500">فشل تحميل السجل.</p>';
        }
    }

    window._admPanel = {
        search(ctx) {
            const st = panelState[ctx];
            const input = document.getElementById(`adm_${ctx}_search`);
            const dropdown = document.getElementById(`adm_${ctx}_dropdown`);
            const searchTerm = input.value.trim();
            if (searchTerm.length < 2) { dropdown.classList.add('hidden'); return; }
            const headers = global.getHeaders ? global.getHeaders() : {};
            if (st.searchTimeout) clearTimeout(st.searchTimeout);
            st.searchTimeout = setTimeout(async () => {
                try {
                    const r = await axios.get(
                        `${SUPABASE_URL}/rest/v1/patients?select=id,name,national_id,patient_file_number&or=(name.ilike.%25${encodeURIComponent(searchTerm)}%25,national_id.ilike.%25${encodeURIComponent(searchTerm)}%25,patient_file_number.ilike.%25${encodeURIComponent(searchTerm)}%25)&limit=50&order=name.asc`,
                        { headers }
                    );
                    const results = r.data || [];
                    dropdown.innerHTML = results.length ? results.map(p => `
                        <div class="p-3 border-b border-gray-100 last:border-b-0 cursor-pointer hover:bg-gray-50 transition-colors"
                             onclick="window._admPanel.selectPatient('${ctx}', ${p.id}, '${(p.name || '').replace(/'/g, "\\'")}', '${p.national_id || ''}')">
                            <div class="font-semibold text-gray-800">${p.name}</div>
                            <div class="text-sm text-gray-500">${p.national_id || '-'} ${p.patient_file_number ? '| ملف: ' + p.patient_file_number : ''}</div>
                        </div>`).join('')
                        : '<div class="p-3 text-gray-500 text-sm">لا توجد نتائج</div>';
                    dropdown.classList.remove('hidden');
                } catch (e) {
                    console.error('Admissions patient search error:', e);
                    dropdown.innerHTML = '<div class="p-3 text-rose-500 text-sm">خطأ في البحث</div>';
                    dropdown.classList.remove('hidden');
                }
            }, 300);
        },
        selectPatient(ctx, id, name, nationalId) {
            document.getElementById(`adm_${ctx}_search`).value = `${name} (${nationalId})`;
            document.getElementById(`adm_${ctx}_patientId`).value = id;
            document.getElementById(`adm_${ctx}_dropdown`).classList.add('hidden');
        },
        async doCheckIn(ctx) {
            const st = panelState[ctx];
            const patientId = document.getElementById(`adm_${ctx}_patientId`).value;
            const checkInDate = document.getElementById(`adm_${ctx}_checkInDate`).value;
            if (!patientId) { admToast('ابحث واختر مريضاً أولاً.', 'error'); return; }
            if (!checkInDate) { admToast('اختر تاريخ الدخول.', 'error'); return; }
            const finCatEl = document.getElementById(`adm_${ctx}_finCat`);
            const neuroEl = document.getElementById(`adm_${ctx}_neuro`);
            // ICU / BMT: the financial category is mandatory - a blank one silently drops the admission out of
            // the state-fund billing trackers (bmt_billing_tracker.py / icu_billing_tracker.py read category 4 only).
            if (finCatEl && !finCatEl.value) {
                admToast('اختر فئة التحصيل المالية قبل تسجيل الدخول.', 'error');
                finCatEl.focus();
                return;
            }
            const icuCategory = finCatEl ? {
                financialCategoryId: finCatEl.value || null,
                isNeuroSurgery: neuroEl ? neuroEl.checked : false,
            } : null;
            try {
                await checkIn(st.deptId, patientId, checkInDate, icuCategory);
                await renderPanel(ctx);
                admToast('تم تسجيل الدخول بنجاح.', 'success');
            } catch (e) {
                console.error('Check-in failed:', e);
                admToast('فشل تسجيل الدخول: ' + (e.message || e), 'error');
            }
        },
        editCheckIn(ctx, admissionId) {
            document.getElementById(`adm_${ctx}_cfin_view_${admissionId}`)?.classList.add('hidden');
            document.getElementById(`adm_${ctx}_cfin_edit_${admissionId}`)?.classList.remove('hidden');
            document.getElementById(`adm_${ctx}_cid_view_${admissionId}`)?.classList.add('hidden');
            document.getElementById(`adm_${ctx}_cid_edit_${admissionId}`)?.classList.remove('hidden');
            document.getElementById(`adm_${ctx}_cid_editbtn_${admissionId}`)?.classList.add('hidden');
            document.getElementById(`adm_${ctx}_cid_savebtn_${admissionId}`)?.classList.remove('hidden');
            document.getElementById(`adm_${ctx}_cid_cancelbtn_${admissionId}`)?.classList.remove('hidden');
        },
        cancelCheckInEdit(ctx, admissionId) {
            document.getElementById(`adm_${ctx}_cfin_view_${admissionId}`)?.classList.remove('hidden');
            document.getElementById(`adm_${ctx}_cfin_edit_${admissionId}`)?.classList.add('hidden');
            document.getElementById(`adm_${ctx}_cid_view_${admissionId}`)?.classList.remove('hidden');
            document.getElementById(`adm_${ctx}_cid_edit_${admissionId}`)?.classList.add('hidden');
            document.getElementById(`adm_${ctx}_cid_editbtn_${admissionId}`)?.classList.remove('hidden');
            document.getElementById(`adm_${ctx}_cid_savebtn_${admissionId}`)?.classList.add('hidden');
            document.getElementById(`adm_${ctx}_cid_cancelbtn_${admissionId}`)?.classList.add('hidden');
        },
        async saveCheckInEdit(ctx, admissionId) {
            const input = document.getElementById(`adm_${ctx}_cid_edit_${admissionId}`);
            const newDate = input ? input.value : '';
            if (!newDate) { admToast('اختر تاريخاً صحيحاً.', 'error'); return; }
            if (!confirm(`تأكيد تعديل تاريخ الدخول إلى ${newDate}؟\nهذا التصحيح يُستخدم فقط لتصحيح خطأ حقيقي عند التسجيل.`)) return;
            try {
                await updateCheckInDate(admissionId, newDate, readFinCatEdit(`adm_${ctx}_cfin_edit_${admissionId}`));
                await renderPanel(ctx);
                admToast('تم حفظ التعديل بنجاح.', 'success');
            } catch (e) {
                console.error('Check-in date edit failed:', e);
                admToast('فشل تعديل تاريخ الدخول: ' + (e.message || e), 'error');
            }
        },
        async deleteAdmissionRow(ctx, admissionId) {
            if (!confirm('هل أنت متأكد من حذف سجل هذا الدخول نهائياً؟ لا يمكن التراجع عن هذا الإجراء.')) return;
            try {
                await deleteAdmission(admissionId);
                await renderPanel(ctx);
                admToast('تم حذف السجل بنجاح.', 'success');
            } catch (e) {
                console.error('Delete admission failed:', e);
                admToast('فشل حذف السجل: ' + (e.message || e), 'error');
            }
        },
        editHistoryDates(ctx, admissionId) {
            document.getElementById(`adm_${ctx}_hfin_view_${admissionId}`)?.classList.add('hidden');
            document.getElementById(`adm_${ctx}_hfin_edit_${admissionId}`)?.classList.remove('hidden');
            document.getElementById(`adm_${ctx}_hdtype_view_${admissionId}`)?.classList.add('hidden');
            document.getElementById(`adm_${ctx}_hdtype_editwrap_${admissionId}`)?.classList.remove('hidden');
            document.getElementById(`adm_${ctx}_hcid_view_${admissionId}`)?.classList.add('hidden');
            document.getElementById(`adm_${ctx}_hcid_edit_${admissionId}`)?.classList.remove('hidden');
            document.getElementById(`adm_${ctx}_hcod_view_${admissionId}`)?.classList.add('hidden');
            document.getElementById(`adm_${ctx}_hcod_edit_${admissionId}`)?.classList.remove('hidden');
            document.getElementById(`adm_${ctx}_hedit_${admissionId}`)?.classList.add('hidden');
            document.getElementById(`adm_${ctx}_hdel_${admissionId}`)?.classList.add('hidden');
            document.getElementById(`adm_${ctx}_hsave_${admissionId}`)?.classList.remove('hidden');
            document.getElementById(`adm_${ctx}_hcancel_${admissionId}`)?.classList.remove('hidden');
        },
        cancelHistoryDatesEdit(ctx, admissionId) {
            document.getElementById(`adm_${ctx}_hfin_view_${admissionId}`)?.classList.remove('hidden');
            document.getElementById(`adm_${ctx}_hfin_edit_${admissionId}`)?.classList.add('hidden');
            document.getElementById(`adm_${ctx}_hdtype_view_${admissionId}`)?.classList.remove('hidden');
            document.getElementById(`adm_${ctx}_hdtype_editwrap_${admissionId}`)?.classList.add('hidden');
            document.getElementById(`adm_${ctx}_hcid_view_${admissionId}`)?.classList.remove('hidden');
            document.getElementById(`adm_${ctx}_hcid_edit_${admissionId}`)?.classList.add('hidden');
            document.getElementById(`adm_${ctx}_hcod_view_${admissionId}`)?.classList.remove('hidden');
            document.getElementById(`adm_${ctx}_hcod_edit_${admissionId}`)?.classList.add('hidden');
            document.getElementById(`adm_${ctx}_hedit_${admissionId}`)?.classList.remove('hidden');
            document.getElementById(`adm_${ctx}_hdel_${admissionId}`)?.classList.remove('hidden');
            document.getElementById(`adm_${ctx}_hsave_${admissionId}`)?.classList.add('hidden');
            document.getElementById(`adm_${ctx}_hcancel_${admissionId}`)?.classList.add('hidden');
        },
        async saveHistoryDatesEdit(ctx, admissionId) {
            const cinInput = document.getElementById(`adm_${ctx}_hcid_edit_${admissionId}`);
            const coutInput = document.getElementById(`adm_${ctx}_hcod_edit_${admissionId}`);
            const newCheckIn = cinInput ? cinInput.value : '';
            const newCheckOut = coutInput ? coutInput.value : '';
            if (!newCheckIn) { admToast('اختر تاريخ دخول صحيحاً.', 'error'); return; }
            if (newCheckOut && newCheckOut < newCheckIn) { admToast('تاريخ الخروج لا يمكن أن يسبق تاريخ الدخول.', 'error'); return; }
            const dtype = document.getElementById(`adm_${ctx}_hdtype_edit_${admissionId}`)?.value || DEPARTURE_REGULAR;
            const dnote = document.getElementById(`adm_${ctx}_hdnote_edit_${admissionId}`)?.value || '';
            const confirmMsg = newCheckOut && dtype === DEPARTURE_DIED
                ? `تأكيد حفظ التعديلات؟\nسيتم تسجيل هذا السجل كـ "Patient وفاة" بتاريخ ${newCheckOut}.`
                : 'تأكيد حفظ التعديلات على هذا السجل؟';
            if (!confirm(confirmMsg)) return;
            try {
                await updateAdmissionDates(admissionId, newCheckIn, newCheckOut || null, dtype, dnote,
                    readFinCatEdit(`adm_${ctx}_hfin_edit_${admissionId}`));
                await renderPanel(ctx);
                admToast('تم حفظ التعديلات بنجاح.', 'success');
            } catch (e) {
                console.error('Admission dates edit failed:', e);
                admToast('فشل حفظ التعديلات: ' + (e.message || e), 'error');
            }
        },
        async deleteHistoryRow(ctx, admissionId) {
            if (!confirm('هل أنت متأكد من حذف هذا السجل نهائياً؟ لا يمكن التراجع عن هذا الإجراء.')) return;
            try {
                await deleteAdmission(admissionId);
                await renderPanel(ctx);
                admToast('تم حذف السجل بنجاح.', 'success');
            } catch (e) {
                console.error('Delete admission failed:', e);
                admToast('فشل حذف السجل: ' + (e.message || e), 'error');
            }
        },
        async applyHistoryFilters(ctx) {
            const hs = historyState[ctx];
            if (!hs) return;
            hs.nationalId = (document.getElementById(`adm_${ctx}_f_nid`)?.value || '').trim();
            hs.createdBy  = document.getElementById(`adm_${ctx}_f_creator`)?.value || '';
            hs.departureType = document.getElementById(`adm_${ctx}_f_dtype`)?.value || '';
            hs.from       = document.getElementById(`adm_${ctx}_f_from`)?.value || '';
            hs.to         = document.getElementById(`adm_${ctx}_f_to`)?.value || '';
            hs.offset = 0;
            await loadHistoryPage(ctx, true);
        },
        async clearHistoryFilters(ctx) {
            const hs = historyState[ctx];
            if (!hs) return;
            hs.nationalId = ''; hs.createdBy = ''; hs.departureType = ''; hs.from = ''; hs.to = ''; hs.offset = 0;
            await loadHistoryPage(ctx, true);
        },
        async loadMoreHistory(ctx) {
            const hs = historyState[ctx];
            if (!hs) return;
            hs.offset += HISTORY_PAGE_SIZE;
            await loadHistoryPage(ctx, false);
        },
        onDepartureTypeChange(ctx, admissionId) {
            const type = document.getElementById(`adm_${ctx}_outtype_${admissionId}`)?.value;
            const note = document.getElementById(`adm_${ctx}_outnote_${admissionId}`);
            const btn  = document.getElementById(`adm_${ctx}_outbtn_${admissionId}`);
            const died = type === DEPARTURE_DIED;
            const internal = type === DEPARTURE_INTERNAL;
            if (note) note.classList.toggle('hidden', !died);
            if (btn) {
                btn.classList.toggle('bg-rose-600', !died && !internal);
                btn.classList.toggle('hover:bg-rose-700', !died && !internal);
                btn.classList.toggle('bg-gray-800', died);
                btn.classList.toggle('hover:bg-black', died);
                btn.classList.toggle('bg-amber-600', internal);
                btn.classList.toggle('hover:bg-amber-700', internal);
                btn.innerHTML = died
                    ? '<i class="ri-heart-2-line"></i> تسجيل وفاة'
                    : internal
                        ? '<i class="ri-shuffle-line"></i> تحويل داخلي'
                        : '<i class="ri-logout-box-line"></i> خروج';
            }
        },
        async doCheckOut(ctx, admissionId) {
            const dateInput = document.getElementById(`adm_${ctx}_out_${admissionId}`);
            const checkOutDate = dateInput ? dateInput.value : localISODate();
            const type = document.getElementById(`adm_${ctx}_outtype_${admissionId}`)?.value || DEPARTURE_REGULAR;
            const note = document.getElementById(`adm_${ctx}_outnote_${admissionId}`)?.value || '';
            const died = type === DEPARTURE_DIED;
            const msg = died
                ? `تأكيد تسجيل Patient وفاة بتاريخ ${checkOutDate}؟\nسيُسجَّل خروج هذا المريض كـ "Patient وفاة" وسيظهر ضمن إحصائيات الوفيات.`
                : `تأكيد تسجيل الخروج بتاريخ ${checkOutDate}؟`;
            if (!confirm(msg)) return;
            try {
                await checkOut(admissionId, checkOutDate, type, note);
                await renderPanel(ctx);
                admToast(died ? 'تم تسجيل Patient الوفاة بنجاح.' : 'تم تسجيل الخروج بنجاح.', 'success');
            } catch (e) {
                console.error('Check-out failed:', e);
                admToast('فشل تسجيل الخروج: ' + (e.message || e), 'error');
            }
        },
        async shiftStatsMonth(ctx, delta) {
            if (!statsState[ctx]) statsState[ctx] = currentMonthState();
            const st = statsState[ctx];
            const d = new Date(st.year, st.month - 1 + delta, 1);
            statsState[ctx] = { year: d.getFullYear(), month: d.getMonth() + 1 };
            await renderStats(ctx);
        },
        async resetStatsMonth(ctx) {
            statsState[ctx] = currentMonthState();
            await renderStats(ctx);
        },
        // Expands/collapses the "detailed breakdown" cards under the main
        // stats strip. Pure DOM toggle — no re-fetch, no re-render, so any
        // future detailed stat cards added to detailsSection() just work.
        toggleStatsDetails(ctx) {
            const body = document.getElementById(`adm_${ctx}_detailsBody`);
            const btn = document.getElementById(`adm_${ctx}_detailsToggle`);
            if (!body || !btn) return;
            const nowHidden = body.classList.toggle('hidden');
            const icon = btn.querySelector('i');
            const label = btn.querySelector('span');
            if (icon) icon.classList.toggle('rotate-180', !nowHidden);
            if (label) label.textContent = nowHidden ? 'Show Detailed Breakdown' : 'Hide Detailed Breakdown';
        },
        async editBmtActiveRooms(ctx) {
            const st = panelState[ctx];
            if (!st || !st.deptId) return;
            const current = await fetchBmtActiveRooms(st.deptId);
            openUtilModal('Active Rooms - BMT', `
                <p class="text-xs text-gray-600 mb-3">
                    BMT's full capacity is ${BMT_TOTAL_ROOMS} rooms. Lower the active count now if a room is temporarily closed (e.g. maintenance), then restore it to ${BMT_TOTAL_ROOMS} once it's ready.
                </p>
                <label class="block text-xs font-bold mb-1 text-gray-600">Active rooms right now</label>
                <input type="number" id="admUtil_bmtRooms" min="1" max="${BMT_TOTAL_ROOMS}" value="${current}"
                       class="w-full p-2 border border-gray-200 rounded-lg text-sm mb-4 bg-white shadow-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/40">
                <div class="flex justify-end gap-2">
                    <button onclick="window._admUtil.close()" class="px-3.5 py-2 rounded-lg text-sm font-medium text-gray-600 hover:bg-gray-100 transition-colors">Cancel</button>
                    <button onclick="window._admPanel.saveBmtActiveRooms('${ctx}', ${st.deptId})"
                            class="px-3.5 py-2 rounded-lg text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-700 shadow-sm transition-colors">Save</button>
                </div>
            `);
        },
        async saveBmtActiveRooms(ctx, deptId) {
            const input = document.getElementById('admUtil_bmtRooms');
            const n = parseInt(input ? input.value : '', 10);
            if (!Number.isFinite(n) || n < 1 || n > BMT_TOTAL_ROOMS) {
                admToast(`Enter a whole number between 1 and ${BMT_TOTAL_ROOMS}.`, 'error');
                return;
            }
            try {
                await setBmtActiveRooms(deptId, n);
                closeUtilModal();
                await renderStats(ctx);
                admToast('Active room count updated successfully.', 'success');
            } catch (e) {
                console.error('saveBmtActiveRooms failed:', e);
                admToast('Failed to update room count: ' + (e.message || e), 'error');
            }
        },
        async exportActivePatients(ctx) {
            if (!ensureExcelJsLoaded()) return;
            const st = panelState[ctx];
            if (!st || !st.deptId) return;
            admToast('Preparing Excel file...', 'success');
            try {
                await generateActivePatientsExport(st.deptId, st.deptKey);
            } catch (e) {
                console.error('exportActivePatients failed:', e);
                admToast('Failed to export report: ' + (e.message || e), 'error');
            }
        },
        promptHistoricalExport(ctx) {
            const st = panelState[ctx];
            if (!st || !st.deptId) return;
            const today = localISODate();
            const monthStart = today.slice(0, 8) + '01';
            openUtilModal('Export Historical Period Report', `
                <p class="text-xs text-gray-600 mb-3">
                    The report includes every stay that overlaps the selected period (including patients still admitted); if the same patient was admitted more than once during the period, each stay appears as a separate row.
                </p>
                <div class="grid grid-cols-2 gap-3 mb-4">
                    <div>
                        <label class="block text-xs font-bold mb-1 text-gray-600">From date</label>
                        <input type="date" id="admUtil_expFrom" value="${monthStart}"
                               class="w-full p-2 border border-gray-200 rounded-lg text-sm bg-white shadow-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/40">
                    </div>
                    <div>
                        <label class="block text-xs font-bold mb-1 text-gray-600">To date</label>
                        <input type="date" id="admUtil_expTo" value="${today}"
                               class="w-full p-2 border border-gray-200 rounded-lg text-sm bg-white shadow-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/40">
                    </div>
                </div>
                <div class="flex justify-end gap-2">
                    <button onclick="window._admUtil.close()" class="px-3.5 py-2 rounded-lg text-sm font-medium text-gray-600 hover:bg-gray-100 transition-colors">Cancel</button>
                    <button onclick="window._admPanel.runHistoricalExport('${ctx}')"
                            class="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-700 shadow-sm transition-colors">
                        <i class="ri-file-excel-2-line"></i> Export
                    </button>
                </div>
            `);
        },
        async runHistoricalExport(ctx) {
            if (!ensureExcelJsLoaded()) return;
            const st = panelState[ctx];
            if (!st || !st.deptId) return;
            const from = document.getElementById('admUtil_expFrom')?.value;
            const to = document.getElementById('admUtil_expTo')?.value;
            if (!from || !to) { admToast('Choose a start and end date.', 'error'); return; }
            if (from > to) { admToast('The start date must be before the end date.', 'error'); return; }
            closeUtilModal();
            admToast('Preparing report...', 'success');
            try {
                await generateHistoricalExport(st.deptId, st.deptKey, from, to);
            } catch (e) {
                console.error('runHistoricalExport failed:', e);
                admToast('Failed to export report: ' + (e.message || e), 'error');
            }
        },
    };


    /* ═══════════════════════════════════════════════════════════════════
     * ADMISSION CASES TAB  (تبويب حالات الدخول — كل الأقسام والإجراءات)
     * ═══════════════════════════════════════════════════════════════════
     * A registry-style tab (key 'CASES') for every admission REASON the
     * hospital handles, pre-sorted FIRST by department/category and THEN
     * by the specific service performed. Unlike the ICU / BMT tabs there
     * is NO check-out: each saved entry is one counted case, so the
     * dashboard shows registered VOLUME per department / service only
     * (month-scoped, ‹ › navigation, same strip look as the other tabs).
     *
     * This tab REPLACES the old standalone "الاقتصادي" tab: private
     * patients are now a category ('PRIVATE') inside this tab.
     *
     * DATA: its own table `admission_cases` (01_admission_cases_migration.sql).
     * Deliberately NOT stored in patient_admissions, so it can never
     * disturb ICU/BMT bed-occupancy, length-of-stay or discharge maths.
     *
     * CONSENT FORM: saving can also print FRM-MED-014 (2 × A4). See
     * consentFormHTML() — wording/layout untouched, only name + MRN +
     * registering user + time stamp are filled. Reprint per row always
     * uses the entry's ORIGINAL saved timestamp + user.
     *
     * ICU SECOND-STEP VERIFICATION: entries under "قسم الرعاية" are
     * cross-checked against the standalone ICU tab (patient_admissions);
     * each such row carries a badge: matched / not registered in ICU tab.
     * ═══════════════════════════════════════════════════════════════════ */

    const CASES_TABLE = 'admission_cases';

    // Department/category → services. Arabic UI labels exactly as requested.
    // `key`s are what is stored in the DB (never rename them).
    const CASE_GROUPS = [
        { key: 'SURGERY', label: 'قسم الجراحة', icon: 'ri-scissors-cut-line', tone: 'indigo', services: [
            { key: 'SURGERY_DAILY', label: 'جراحة - حالات يومية' },
            { key: 'ENDOSCOPY',     label: 'مناظير' },
        ]},
        { key: 'IR', label: 'قسم الأشعة التداخلية', icon: 'ri-focus-3-line', tone: 'sky', services: [
            { key: 'IR_PLEURAL_TAP',      label: 'بزل بللوري' },
            { key: 'IR_PERITONEAL_TAP',   label: 'بزل بريتوني' },
            { key: 'IR_SPINAL_INJECTION', label: 'حقنة ظهر' },
            { key: 'IR_PORTCATH',         label: 'بورتكاث' },
            { key: 'IR_PIGTAIL',          label: 'بيج تيل' },
            { key: 'IR_NEPHROSTOMY',      label: 'انبوبه كلويه' },
            { key: 'IR_BIOPSY',           label: 'اخذ عينه' },
            { key: 'IR_MAHURKAR',         label: 'تركيب ماهوكر' },
            { key: 'IR_PORTCATH_REMOVAL', label: 'ازاله بورتكاث' },
            { key: 'IR_CLIP_INSERTION',   label: 'تركيب كلبس Clip - Insertion' },
            { key: 'IR_RADIOFREQUENCY',   label: 'تردد حراري' },
        ]},
        { key: 'BMT', label: 'قسم زرع النخاع', icon: 'ri-drop-line', tone: 'rose', services: [
            { key: 'BMT_TRANSPLANT',      label: 'زرع نخاع' },
            { key: 'BMT_CELL_SEPARATION', label: 'فصل خلايا' },
        ]},
        { key: 'PRIVATE', label: 'المرضى الخاصون', icon: 'ri-vip-crown-2-line', tone: 'amber', services: [
            { key: 'PRV_CHEMO_ONE_DAY',   label: 'دخول - جرعة كيماوي يوم واحد' },
            { key: 'PRV_CHEMO_MULTI_DAY', label: 'دخول جرعه كيماوي اكثر من يوم' },
            { key: 'PRV_CARE',            label: 'دخول رعايه' },
            { key: 'PRV_BMT',             label: 'دخول زرع نخاع' },
            { key: 'PRV_CELL_SEPARATION', label: 'دخول فصل خلايا' },
            { key: 'PRV_INPATIENT_BOOK',  label: 'حجز بالقسم الداخلي' },
            { key: 'PRV_INTERVENTIONAL_RADIOLOGY', label: 'اشعه تداخليه', subServices: [
                { key: 'IR_PLEURAL_TAP', label: 'بزل بللوري' },
                { key: 'IR_PERITONEAL_TAP', label: 'بزل بريتوني' },
                { key: 'IR_SPINAL_INJECTION', label: 'حقنة ظهر' },
                { key: 'IR_PORTCATH', label: 'بورتكاث' },
                { key: 'IR_PIGTAIL', label: 'بيج تيل' },
                { key: 'IR_NEPHROSTOMY', label: 'انبوبه كلويه' },
                { key: 'IR_BIOPSY', label: 'اخذ عينه' },
                { key: 'IR_MAHURKAR', label: 'تركيب ماهوكر' },
                { key: 'IR_PORTCATH_REMOVAL', label: 'ازاله بورتكاث' },
                { key: 'IR_CLIP_INSERTION', label: 'تركيب كلبس Clip - Insertion' },
                { key: 'IR_RADIOFREQUENCY', label: 'تردد حراري' },
            ]},
        ]},
        { key: 'ICU', label: 'قسم الرعاية', icon: 'ri-heart-pulse-line', tone: 'emerald', services: [
            { key: 'ICU_ADMISSION', label: 'دخول رعاية مركزة (ICU)' },
        ]},
        { key: 'PEDIATRIC', label: 'قسم الأطفال', icon: 'ri-bear-smile-line', tone: 'sky', services: [
            { key: 'PED_INPATIENT', label: 'قسم الاطفال داخلي' },
        ]},
        { key: 'INPATIENT_BOOKING', label: 'حجز بقسم داخلي', icon: 'ri-hotel-bed-line', tone: 'gray', services: [
            { key: 'INPATIENT_BOOKING', label: 'حجز بقسم من اقسام الداخلي' },
        ]},
    ];
    const CASE_GROUP_BY_KEY = {};
    const CASE_SERVICE_BY_KEY = {};
    const CASE_SUBSERVICE_BY_KEY = {};
    CASE_GROUPS.forEach(g => {
        CASE_GROUP_BY_KEY[g.key] = g;
        g.services.forEach(s => {
            CASE_SERVICE_BY_KEY[s.key] = Object.assign({ groupKey: g.key }, s);
            (s.subServices || []).forEach(ss => { CASE_SUBSERVICE_BY_KEY[ss.key] = Object.assign({ parentKey: s.key }, ss); });
        });
    });
    // English names — used ONLY in the stats strip / Excel export.
    const CASE_GROUP_LABELS_EN = {
        SURGERY: 'Surgery', IR: 'Interventional Radiology', BMT: 'Bone Marrow Transplant',
        PRIVATE: 'Private Patients', ICU: 'Intensive Care (ICU)', PEDIATRIC: 'Pediatrics',
        INPATIENT_BOOKING: 'Inpatient Booking',
    };
    DEPT_REPORT_TITLES.CASES = 'Admission Cases — All Departments';

    const CASES_MIGRATION_SQL =
`create table if not exists admission_cases (
  id                    bigint generated always as identity primary key,
  patient_id            bigint not null references patients(id),
  case_group            text   not null,
  service_key           text,
  service_label         text,
  sub_category_key      text,
  sub_category_label    text,
  admission_date        date   not null,
  financial_category_id bigint references financial_categories(id),
  notes                 text,
  created_by            uuid,
  created_by_name       text,
  created_at            timestamptz not null default now()
);
-- (full script with indexes + RLS policies: 01_admission_cases_migration.sql)`;

    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }

    let casesSupportCache = null;
    async function probeCasesSupport() {
        if (casesSupportCache !== null) return casesSupportCache;
        const headers = global.getHeaders ? global.getHeaders() : {};
        try {
            await axios.get(`${SUPABASE_URL}/rest/v1/${CASES_TABLE}?select=id&limit=1`, { headers });
            casesSupportCache = true;
        } catch (e) { casesSupportCache = false; }
        return casesSupportCache;
    }

    // Registering user's display name (stored on the row, so the printed
    // form never depends on a later profile lookup).
    let casesUserNameCache = null;
    async function currentUserDisplayName() {
        if (casesUserNameCache) return casesUserNameCache;
        const u = global.currentUser?.user || {};
        const direct = global.currentUser?.profile?.full_name || u.user_metadata?.full_name || u.user_metadata?.name;
        if (direct) return (casesUserNameCache = direct);
        if (u.id) {
            try {
                const headers = global.getHeaders ? global.getHeaders() : {};
                const r = await axios.get(`${SUPABASE_URL}/rest/v1/${PROFILES_TABLE}?select=${PROFILES_NAME_COL}&id=eq.${u.id}`, { headers });
                if (r.data && r.data[0] && r.data[0][PROFILES_NAME_COL]) return (casesUserNameCache = r.data[0][PROFILES_NAME_COL]);
            } catch (e) { /* fall through to email */ }
        }
        return (casesUserNameCache = u.email || '');
    }

    function fmtStamp(iso) {
        const d = iso ? new Date(iso) : new Date();
        const p = n => String(n).padStart(2, '0');
        return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
    }

    // ── data access ──────────────────────────────────────────────────
    const CASES_SELECT = 'id,patient_id,case_group,service_key,service_label,sub_category_key,sub_category_label,admission_date,financial_category_id,notes,created_by,created_by_name,created_at,patients!inner(name,national_id,patient_file_number)';

    const CASE_SORT_FIELDS = {
        date: 'admission_date', department: 'case_group', reason: 'service_label',
        subreason: 'sub_category_label', creator: 'created_by_name',
    };

    function casesFilterQuery(f) {
        let q = '';
        if (f.group)       q += `&case_group=eq.${encodeURIComponent(f.group)}`;
        if (f.service)     q += `&service_key=eq.${encodeURIComponent(f.service)}`;
        if (f.subcategory) q += `&sub_category_key=eq.${encodeURIComponent(f.subcategory)}`;
        if (f.creator) {
            const creator = encodeURIComponent(f.creator.replace(/[,()*]/g, ' ').trim());
            if (creator) q += `&created_by_name=ilike.*${creator}*`;
        }
        if (f.from) q += `&admission_date=gte.${f.from}`;
        if (f.to)   q += `&admission_date=lte.${f.to}`;
        if (f.nationalId) {
            const nid = encodeURIComponent(f.nationalId.replace(/[,()*]/g, ' ').trim());
            if (nid) q += `&patients.national_id=ilike.*${nid}*`;
        }
        if (f.text) {
            const t = encodeURIComponent(f.text.replace(/[,()*]/g, ' ').trim());
            if (t) q += `&patients.or=(name.ilike.*${t}*,national_id.ilike.*${t}*,patient_file_number.ilike.*${t}*)`;
        }
        return q;
    }

    function casesOrderQuery(f) {
        const field = CASE_SORT_FIELDS[f.sort] || CASE_SORT_FIELDS.date;
        const direction = f.direction === 'asc' ? 'asc' : 'desc';
        return `&order=${field}.${direction},id.desc`;
    }

    async function fetchCasesPage(f, limit, offset) {
        const headers = global.getHeaders ? global.getHeaders() : {};
        const url = `${SUPABASE_URL}/rest/v1/${CASES_TABLE}?select=${CASES_SELECT}${casesFilterQuery(f)}` +
            `${casesOrderQuery(f)}&limit=${limit}&offset=${offset}`;
        const r = await axios.get(url, { headers: { ...headers, Prefer: 'count=exact' } });
        const range = r.headers && (r.headers['content-range'] || r.headers['Content-Range']);
        const total = range && range.includes('/') ? parseInt(range.split('/')[1], 10) : null;
        return { rows: r.data || [], total: isNaN(total) ? null : total };
    }

    async function insertCase(payload) {
        const headers = global.getHeaders ? global.getHeaders() : {};
        const r = await axios.post(`${SUPABASE_URL}/rest/v1/${CASES_TABLE}`, payload,
            { headers: { ...headers, Prefer: 'return=representation' } });
        if (!Array.isArray(r.data) || !r.data.length) {
            throw new Error('لم يتم حفظ السجل — على الأغلب سياسة RLS على جدول admission_cases تمنع الإضافة لحسابك الحالي.');
        }
        return r.data[0];
    }

    async function deleteCase(id) {
        const headers = global.getHeaders ? global.getHeaders() : {};
        const r = await axios.delete(`${SUPABASE_URL}/rest/v1/${CASES_TABLE}?id=eq.${id}`,
            { headers: { ...headers, Prefer: 'return=representation' } });
        if (!Array.isArray(r.data) || !r.data.length) {
            throw new Error('لم يتم حذف السجل — على الأغلب سياسة RLS على جدول admission_cases تمنع الحذف لحسابك الحالي.');
        }
    }

    // Edit an existing admission case (department/service, date, financial category, notes).
    // The patient itself is never changed here.
    async function updateCase(id, patch) {
        const headers = global.getHeaders ? global.getHeaders() : {};
        const r = await axios.patch(`${SUPABASE_URL}/rest/v1/${CASES_TABLE}?id=eq.${id}`, patch,
            { headers: { ...headers, Prefer: 'return=representation' } });
        if (!Array.isArray(r.data) || !r.data.length) {
            throw new Error('لم يتم تعديل السجل — على الأغلب سياسة RLS على جدول admission_cases تمنع التعديل لحسابك الحالي (أضف سياسة UPDATE).');
        }
        return r.data[0];
    }

    async function fetchPatientFull(patientId) {
        const headers = global.getHeaders ? global.getHeaders() : {};
        const r = await axios.get(`${SUPABASE_URL}/rest/v1/patients?select=*&id=eq.${patientId}`, { headers });
        return (r.data && r.data[0]) || null;
    }
    // National ID, or the passport number for foreign patients.
    function patientIdNumber(p) {
        if (!p) return '';
        return p.national_id || p.passport_number || p.passport_no || p.passport || '';
    }

    // ICU second-step verification: does the standalone ICU tab hold an
    // admission for this patient covering the case's date?
    async function icuVerificationMap(rows) {
        const icuRows = rows.filter(r => r.case_group === 'ICU');
        const out = {};
        if (!icuRows.length) return out;
        try {
            const icuDeptId = await getDeptId('ICU');
            if (!icuDeptId) return out;
            const headers = global.getHeaders ? global.getHeaders() : {};
            const ids = [...new Set(icuRows.map(r => r.patient_id))];
            const r = await axios.get(
                `${SUPABASE_URL}/rest/v1/patient_admissions?select=patient_id,check_in_date,check_out_date&department_id=eq.${icuDeptId}&patient_id=in.(${ids.join(',')})&limit=5000`,
                { headers });
            const adms = r.data || [];
            icuRows.forEach(c => {
                out[c.id] = adms.some(a => String(a.patient_id) === String(c.patient_id) &&
                    a.check_in_date <= c.admission_date && (!a.check_out_date || a.check_out_date >= c.admission_date));
            });
        } catch (e) { console.warn('ICU verification lookup failed:', e); }
        return out;
    }

    // ── statistics (volume only — no discharges) ─────────────────────
    async function monthlyCasesStats(year, month) {
        const headers = global.getHeaders ? global.getHeaders() : {};
        const cur = monthBounds(year, month);
        const pd = new Date(year, month - 2, 1);
        const prev = monthBounds(pd.getFullYear(), pd.getMonth() + 1);
        const r = await axios.get(
            `${SUPABASE_URL}/rest/v1/${CASES_TABLE}?select=case_group,service_key,admission_date,financial_category_id,created_by_name` +
            `&admission_date=gte.${prev.first}&admission_date=lte.${cur.last}&limit=20000`, { headers });
        const all = r.data || [];
        const rows = all.filter(x => x.admission_date >= cur.first);
        const prevCount = all.length - rows.length;
        const byGroup = {}, byService = {}, byCat = {}, byUser = {}, byDay = {};
        rows.forEach(x => {
            byGroup[x.case_group] = (byGroup[x.case_group] || 0) + 1;
            byService[x.service_key] = (byService[x.service_key] || 0) + 1;
            const c = x.financial_category_id == null ? 'none' : String(x.financial_category_id);
            byCat[c] = (byCat[c] || 0) + 1;
            const u = x.created_by_name || '—';
            byUser[u] = (byUser[u] || 0) + 1;
            byDay[x.admission_date] = (byDay[x.admission_date] || 0) + 1;
        });
        const today = localISODate();
        return {
            year, month, first: cur.first, last: cur.last, total: rows.length, prevCount,
            todayCount: byDay[today] || 0, isCurrentMonth: today >= cur.first && today <= cur.last,
            elapsedDays: elapsedMonthDays(cur.first, cur.last),
            byGroup, byService, byCat, byUser, byDay,
        };
    }

    function casesStatsHTML(ctx, s) {
        const monthLabel = `${AR_MONTHS[s.month - 1]} ${s.year}`;
        const delta = s.total - s.prevCount;
        const trend = { dir: delta > 0 ? 'up' : delta < 0 ? 'down' : 'flat', label: `${delta > 0 ? '+' : ''}${delta} vs last month` };
        const days = Object.entries(s.byDay).sort((a, b) => b[1] - a[1]);
        const busiest = days[0];
        const topGroup = Object.entries(s.byGroup).sort((a, b) => b[1] - a[1])[0];
        const avg = s.elapsedDays ? s.total / s.elapsedDays : null;

        const primary = [
            statCard({ label: 'Total Cases This Month', value: s.total, icon: 'ri-stack-line', tone: 'indigo', trend,
                sub: s.isCurrentMonth ? `Registered today: ${s.todayCount}` : 'Registered admission cases' }),
            statCard({ label: 'Avg. Cases / Day', value: fmtNum(avg, 1), icon: 'ri-line-chart-line', tone: 'sky',
                sub: `Over ${s.elapsedDays} day${s.elapsedDays === 1 ? '' : 's'}` }),
            statCard({ label: 'Busiest Day', value: busiest ? busiest[1] : '—', icon: 'ri-fire-line', tone: 'amber',
                sub: busiest ? busiest[0] : 'No cases yet' }),
            statCard({ label: 'Top Department', value: topGroup ? topGroup[1] : '—', icon: 'ri-trophy-line', tone: 'emerald',
                sub: topGroup ? (CASE_GROUP_LABELS_EN[topGroup[0]] || topGroup[0]) : 'No cases yet' }),
        ];
        const groupCards = CASE_GROUPS.map(g => {
            const n = s.byGroup[g.key] || 0;
            return statCard({ label: CASE_GROUP_LABELS_EN[g.key], value: n, icon: g.icon, tone: g.tone,
                sub: `${g.label} — ${s.total ? Math.round(n * 100 / s.total) : 0}% of total` });
        });

        const box = (title, inner) => `
            <div class="bg-white border border-gray-200 rounded-2xl p-3.5 sm:col-span-2">
                <p class="text-[11px] font-bold text-gray-600 uppercase tracking-wide mb-2">${title}</p>${inner}
            </div>`;
        const listRows = (pairs) => pairs.length ? pairs.map(([k, v]) => `
            <div class="flex items-center justify-between text-xs py-1 border-b border-gray-50 last:border-0">
                <span class="text-gray-700 truncate ml-2">${k}</span><span class="font-bold text-gray-900">${v}</span>
            </div>`).join('') : '<p class="text-xs text-gray-400">—</p>';

        const svcPairs = [];
        CASE_GROUPS.forEach(g => g.services.forEach(sv => {
            const n = s.byService[sv.key] || 0;
            if (n) svcPairs.push([`<span class="text-gray-400">${g.label} ›</span> ${sv.label}`, n]);
        }));
        const catPairs = Object.entries(s.byCat).sort((a, b) => b[1] - a[1])
            .map(([id, n]) => [id === 'none' ? 'بدون فئة' : esc(financialCategoryName(id) || `فئة ${id}`), n]);
        const userPairs = Object.entries(s.byUser).sort((a, b) => b[1] - a[1]).map(([k, v]) => [esc(k), v]);

        const maxDay = days.length ? days[0][1] : 0;
        const dayKeys = Object.keys(s.byDay).sort();
        const bars = dayKeys.length ? `
            <div class="flex items-end gap-[3px] h-24" dir="ltr">
                ${dayKeys.map(d => `<div class="flex-1 min-w-[6px] bg-indigo-400 hover:bg-indigo-600 rounded-t transition-colors"
                    style="height:${Math.max(6, Math.round(s.byDay[d] * 100 / maxDay))}%" title="${d}: ${s.byDay[d]}"></div>`).join('')}
            </div>` : '<p class="text-xs text-gray-400">—</p>';

        const details = [
            box('Cases by Service', listRows(svcPairs)),
            box('Cases by Financial Category', listRows(catPairs)),
            box('Cases by Registering User', listRows(userPairs)),
            box('Daily Volume', bars),
        ].join('');

        return `
            <div dir="ltr" class="bg-white border border-gray-200 rounded-2xl p-4 sm:p-5 shadow-sm text-left">
                <div class="flex flex-wrap items-center justify-between gap-2 mb-4">
                    <p class="text-sm font-bold text-gray-800 flex items-center gap-2">
                        <i class="ri-bar-chart-box-line text-indigo-500"></i> Admission Cases Statistics
                    </p>
                    <div class="flex items-center gap-1">
                        <button onclick="window._admPanel.shiftStatsMonth('${ctx}', -1)" class="w-8 h-8 rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-50 transition-colors" title="Previous month"><i class="ri-arrow-left-s-line"></i></button>
                        <span class="text-sm font-bold text-gray-800 px-2 min-w-[7.5rem] text-center">${monthLabel}</span>
                        <button onclick="window._admPanel.shiftStatsMonth('${ctx}', 1)" class="w-8 h-8 rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-50 transition-colors" title="Next month"><i class="ri-arrow-right-s-line"></i></button>
                        <button onclick="window._admPanel.resetStatsMonth('${ctx}')" class="text-xs font-bold text-indigo-600 hover:text-indigo-800 px-2 py-1 rounded-lg hover:bg-indigo-50 transition-colors">This Month</button>
                        <div class="w-px h-6 bg-gray-200 mx-1"></div>
                        <button onclick="window._admCases.exportExcel()" class="inline-flex items-center gap-1 text-xs font-bold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 px-2.5 py-1.5 rounded-lg transition-colors" title="Export exactly the rows currently visible in the filtered table">
                            <i class="ri-file-excel-2-line"></i> Export Visible Cases
                        </button>
                    </div>
                </div>
                <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">${primary.join('')}</div>
                <p class="text-[11px] font-bold text-gray-500 uppercase tracking-wide mt-5 mb-2">Cases by Department</p>
                <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">${groupCards.join('')}</div>
                ${detailsSection(ctx, details)}
            </div>`;
    }

    async function renderCasesStats(ctx) {
        const root = document.getElementById(`adm_${ctx}_statsRoot`);
        if (!root) return;
        if (!statsState[ctx]) statsState[ctx] = currentMonthState();
        const { year, month } = statsState[ctx];
        root.innerHTML = '<div dir="ltr" class="bg-white border border-gray-200 rounded-2xl p-6 text-center text-gray-500"><i class="ri-loader-4-line animate-spin text-xl"></i></div>';
        try {
            await fetchFinancialCategories();
            root.innerHTML = casesStatsHTML(ctx, await monthlyCasesStats(year, month));
        } catch (e) {
            console.error('Admission cases stats failed:', e);
            root.innerHTML = '<div dir="ltr" class="bg-rose-50 border border-rose-100 text-rose-700 text-sm rounded-2xl p-4 text-left">Failed to load admission cases statistics.</div>';
        }
    }

    // ── entry form ───────────────────────────────────────────────────
    const casesForm = { groupKey: null, serviceKey: null, subCategoryKey: null };
    const casesHist = {
        group: '', service: '', subcategory: '', text: '', nationalId: '', creator: '', from: '', to: '',
        pageSize: '50', sort: 'date', direction: 'desc', offset: 0, rows: [], total: null, icu: {}
    };
    const CASE_TONES = {
        indigo: 'border-indigo-200 bg-indigo-50 text-indigo-700', sky: 'border-sky-200 bg-sky-50 text-sky-700',
        rose: 'border-rose-200 bg-rose-50 text-rose-700', amber: 'border-amber-200 bg-amber-50 text-amber-700',
        emerald: 'border-emerald-200 bg-emerald-50 text-emerald-700', gray: 'border-gray-300 bg-gray-100 text-gray-700',
    };

    function groupPickerHTML() {
        return CASE_GROUPS.map(g => {
            const sel = casesForm.groupKey === g.key;
            return `<button type="button" onclick="window._admCases.pickGroup('${g.key}')"
                class="flex items-center gap-2 px-3.5 py-2.5 rounded-xl border text-sm font-bold transition-all
                ${sel ? CASE_TONES[g.tone] + ' ring-2 ring-offset-1 ring-indigo-300 shadow-sm' : 'border-gray-200 bg-white text-gray-600 hover:bg-gray-50'}">
                <i class="${g.icon} text-base"></i>${g.label}</button>`;
        }).join('');
    }
    function servicePickerHTML() {
        const g = CASE_GROUP_BY_KEY[casesForm.groupKey];
        if (!g) return '<p class="text-xs text-gray-400">اختر القسم أولاً لعرض الإجراءات.</p>';
        if (!g.services.length) return '<p class="text-xs text-gray-400">لا يوجد سبب دخول محدد لهذا القسم — ستُحفظ التفاصيل في الملاحظات.</p>';
        const buttons = g.services.map(s => {
            const sel = casesForm.serviceKey === s.key;
            return `<button type="button" onclick="window._admCases.pickService('${s.key}')"
                class="px-3.5 py-2 rounded-xl border text-sm font-semibold transition-all
                ${sel ? 'bg-indigo-600 border-indigo-600 text-white shadow-sm' : 'border-gray-200 bg-white text-gray-700 hover:border-indigo-300 hover:bg-indigo-50/50'}">${s.label}</button>`;
        }).join('');
        const selected = CASE_SERVICE_BY_KEY[casesForm.serviceKey];
        const sub = selected?.subServices?.length ? `<div class="w-full pt-2"><p class="text-xs font-semibold text-gray-500 mb-2">السبب الفرعي</p><div class="flex flex-wrap gap-2">${selected.subServices.map(ss => {
            const subSel = casesForm.subCategoryKey === ss.key;
            return `<button type="button" onclick="window._admCases.pickSubCategory('${ss.key}')" class="px-3 py-2 rounded-xl border text-sm font-semibold transition-all ${subSel ? 'bg-sky-600 border-sky-600 text-white shadow-sm' : 'border-gray-200 bg-white text-gray-700 hover:border-sky-300 hover:bg-sky-50/50'}">${ss.label}</button>`;
        }).join('')}</div></div>` : '';
        return buttons + sub;
    }

    function casesMigrationBanner() {
        return `
            <div class="bg-amber-50 border border-amber-200 rounded-2xl p-4 text-amber-900">
                <p class="text-sm font-bold flex items-center gap-1.5 mb-1"><i class="ri-alert-line"></i> جدول حالات الدخول غير موجود بعد</p>
                <p class="text-xs leading-relaxed mb-2">نفّذ ملف <code>01_admission_cases_migration.sql</code> مرة واحدة في Supabase (SQL Editor) ثم أعد تحميل الصفحة. ملخص الجدول:</p>
                <pre class="text-[11px] bg-white/70 border border-amber-200 rounded-lg p-2 overflow-x-auto text-left" dir="ltr">${esc(CASES_MIGRATION_SQL)}</pre>
            </div>`;
    }

    function casesPanelHTML(ctx, finCats) {
        const sv = 'w-full p-2.5 border border-gray-200 rounded-xl bg-white text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/40 focus:border-indigo-400 transition shadow-sm';
        return `
            <div class="space-y-7">
                <div id="adm_${ctx}_statsRoot"></div>

                <div class="bg-gradient-to-br from-indigo-50 via-white to-white border border-indigo-100/70 rounded-2xl p-4 sm:p-5">
                    <div class="flex items-center gap-2 mb-4">
                        <i class="ri-file-add-line text-indigo-500"></i>
                        <p class="text-sm font-bold text-gray-700">تسجيل حالة دخول جديدة</p>
                    </div>

                    <div class="space-y-4">
                        <div class="relative">
                            <label class="block text-xs font-semibold text-gray-500 mb-1.5">١ — بحث عن مريض</label>
                            <div class="relative">
                                <i class="ri-search-line absolute top-1/2 -translate-y-1/2 right-3 text-gray-400 pointer-events-none"></i>
                                <input type="text" id="adm_${ctx}_search" placeholder="ابحث بالاسم / الرقم القومي / رقم الملف"
                                       class="${sv} pr-9 pl-3" autocomplete="off" oninput="window._admPanel.search('${ctx}')">
                            </div>
                            <input type="hidden" id="adm_${ctx}_patientId">
                            <div id="adm_${ctx}_dropdown" class="absolute z-50 w-full mt-1 bg-white border border-gray-200 rounded-xl shadow-lg max-h-60 overflow-y-auto hidden"></div>
                        </div>

                        <div>
                            <label class="block text-xs font-semibold text-gray-500 mb-1.5">٢ — القسم / التصنيف</label>
                            <div id="adm_cases_groups" class="flex flex-wrap gap-2">${groupPickerHTML()}</div>
                        </div>

                        <div>
                            <label class="block text-xs font-semibold text-gray-500 mb-1.5">٣ — الإجراء / سبب الدخول</label>
                            <div id="adm_cases_services" class="flex flex-wrap gap-2">${servicePickerHTML()}</div>
                        </div>

                        <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
                            <div>
                                <label class="block text-xs font-semibold text-gray-500 mb-1.5">تاريخ الدخول</label>
                                <input type="date" id="adm_cases_date" value="${localISODate()}" class="${sv}">
                            </div>
                            <div>
                                <label class="block text-xs font-semibold text-gray-500 mb-1.5">فئة التحصيل المالية</label>
                                <select id="adm_cases_finCat" class="${sv}">
                                    <option value="">— اختر الفئة —</option>
                                    ${finCats.map(c => `<option value="${c.id}">${esc(c.category_name)}</option>`).join('')}
                                </select>
                            </div>
                            <div>
                                <label class="block text-xs font-semibold text-gray-500 mb-1.5">ملاحظات (اختياري)</label>
                                <input type="text" id="adm_cases_notes" class="${sv}" placeholder="ملاحظات">
                            </div>
                        </div>

                        <div class="flex flex-wrap items-center gap-2 pt-1">
                            <button onclick="window._admCases.save(true)"
                                    class="inline-flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-700 text-white px-4 py-2.5 rounded-xl text-sm font-semibold shadow-sm shadow-indigo-200/70 transition-colors">
                                <i class="ri-printer-line"></i> حفظ وطباعة الإقرار
                            </button>
                            <button onclick="window._admCases.save(false)"
                                    class="inline-flex items-center gap-1.5 bg-white border border-indigo-200 text-indigo-700 hover:bg-indigo-50 px-4 py-2.5 rounded-xl text-sm font-semibold transition-colors">
                                <i class="ri-save-3-line"></i> حفظ فقط
                            </button>
                        </div>
                    </div>
                </div>

                <div id="adm_cases_historyRoot"></div>
            </div>`;
    }

    // ── history log ──────────────────────────────────────────────────
    function casesFiltersHTML() {
        const h = casesHist;
        const inp = 'p-2 border border-gray-200 rounded-lg text-sm bg-white shadow-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/40';
        const svcs = h.group && CASE_GROUP_BY_KEY[h.group] ? CASE_GROUP_BY_KEY[h.group].services : [];
        const selectedSvc = h.service ? CASE_SERVICE_BY_KEY[h.service] : null;
        const subSvcs = selectedSvc?.subServices || [];
        return `
            <div class="flex flex-wrap items-end gap-3 mb-4 bg-gray-50/80 border border-gray-100 rounded-2xl p-3.5">
                <div><label class="block text-xs font-semibold mb-1 text-gray-500">القسم</label>
                    <select id="adm_cases_f_group" class="${inp}" onchange="window._admCases.filterGroupChange()">
                        <option value="">الكل</option>
                        ${CASE_GROUPS.map(g => `<option value="${g.key}" ${h.group === g.key ? 'selected' : ''}>${g.label}</option>`).join('')}
                    </select></div>
                <div><label class="block text-xs font-semibold mb-1 text-gray-500">الإجراء / سبب الدخول</label>
                    <select id="adm_cases_f_service" class="${inp}" onchange="window._admCases.filterServiceChange()">
                        <option value="">الكل</option>
                        ${svcs.map(s => `<option value="${s.key}" ${h.service === s.key ? 'selected' : ''}>${s.label}</option>`).join('')}
                    </select></div>
                <div><label class="block text-xs font-semibold mb-1 text-gray-500">السبب الفرعي</label>
                    <select id="adm_cases_f_subcategory" class="${inp}">
                        <option value="">الكل</option>
                        ${subSvcs.map(s => `<option value="${s.key}" ${h.subcategory === s.key ? 'selected' : ''}>${s.label}</option>`).join('')}
                    </select></div>
                <div><label class="block text-xs font-semibold mb-1 text-gray-500">اسم منشئ السجل</label>
                    <input type="text" id="adm_cases_f_creator" value="${esc(h.creator)}" class="${inp} w-44" placeholder="بحث بالاسم"></div>
                <div><label class="block text-xs font-semibold mb-1 text-gray-500">اسم المريض / الملف</label>
                    <input type="text" id="adm_cases_f_text" value="${esc(h.text)}" class="${inp} w-44" placeholder="بحث"></div>
                <div><label class="block text-xs font-semibold mb-1 text-gray-500">الرقم القومي</label>
                    <input type="text" id="adm_cases_f_nationalId" value="${esc(h.nationalId)}" class="${inp} w-40" placeholder="الرقم القومي"></div>
                <div><label class="block text-xs font-semibold mb-1 text-gray-500">من تاريخ</label>
                    <input type="date" id="adm_cases_f_from" value="${h.from}" class="${inp}"></div>
                <div><label class="block text-xs font-semibold mb-1 text-gray-500">إلى تاريخ</label>
                    <input type="date" id="adm_cases_f_to" value="${h.to}" class="${inp}"></div>
                <div><label class="block text-xs font-semibold mb-1 text-gray-500">ترتيب حسب</label>
                    <select id="adm_cases_f_sort" class="${inp}">
                        <option value="date" ${h.sort === 'date' ? 'selected' : ''}>تاريخ الدخول</option>
                        <option value="department" ${h.sort === 'department' ? 'selected' : ''}>القسم</option>
                        <option value="reason" ${h.sort === 'reason' ? 'selected' : ''}>سبب الدخول</option>
                        <option value="subreason" ${h.sort === 'subreason' ? 'selected' : ''}>السبب الفرعي</option>
                        <option value="creator" ${h.sort === 'creator' ? 'selected' : ''}>منشئ السجل</option>
                    </select></div>
                <div><label class="block text-xs font-semibold mb-1 text-gray-500">الاتجاه</label>
                    <select id="adm_cases_f_direction" class="${inp}">
                        <option value="desc" ${h.direction === 'desc' ? 'selected' : ''}>تنازلي</option>
                        <option value="asc" ${h.direction === 'asc' ? 'selected' : ''}>تصاعدي</option>
                    </select></div>
                <div><label class="block text-xs font-semibold mb-1 text-gray-500">عدد الصفوف</label>
                    <select id="adm_cases_f_pageSize" class="${inp}">
                        <option value="50" ${h.pageSize === '50' ? 'selected' : ''}>50</option>
                        <option value="100" ${h.pageSize === '100' ? 'selected' : ''}>100</option>
                        <option value="all" ${h.pageSize === 'all' ? 'selected' : ''}>الكل</option>
                    </select></div>
                <button onclick="window._admCases.applyFilters()" class="inline-flex items-center gap-1 bg-indigo-600 hover:bg-indigo-700 text-white px-3.5 py-2 rounded-lg text-sm font-semibold shadow-sm"><i class="ri-search-line"></i> بحث وعرض</button>
                <button onclick="window._admCases.clearFilters()" class="text-sm text-gray-500 hover:text-gray-800 px-2 py-2">مسح</button>
            </div>`;
    }

    function casesTableHTML() {
        const h = casesHist;
        if (!h.rows.length) return `<div class="p-8 text-sm text-gray-400 text-center bg-gray-50 rounded-xl border border-dashed border-gray-200">
            <i class="ri-folder-open-line text-3xl block mb-2 text-gray-300"></i>لا توجد حالات مسجلة</div>`;
        const body = h.rows.map(r => {
            const g = CASE_GROUP_BY_KEY[r.case_group];
            const icu = r.case_group === 'ICU' ? (h.icu[r.id]
                ? '<span class="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-100 px-1.5 py-0.5 rounded-full mr-1" title="يوجد دخول ICU مسجل لهذا المريض في تاب العناية المركزة"><i class="ri-shield-check-line"></i> مطابق لتاب ICU</span>'
                : '<span class="inline-flex items-center gap-1 text-[10px] font-bold text-amber-700 bg-amber-50 border border-amber-100 px-1.5 py-0.5 rounded-full mr-1" title="لا يوجد دخول ICU مسجل لهذا المريض في تاب العناية المركزة بهذا التاريخ"><i class="ri-error-warning-line"></i> غير مسجل في تاب ICU</span>') : '';
            return `<tr class="border-b border-gray-50 hover:bg-gray-50/60">
                <td class="px-3 py-2.5 whitespace-nowrap text-gray-700">${r.admission_date}</td>
                <td class="px-3 py-2.5"><div class="font-semibold text-gray-800">${esc(r.patients?.name || 'غير معروف')}</div>
                    <div class="text-xs text-gray-500">${admNidBtn(r.patients?.national_id)}</div></td>
                <td class="px-3 py-2.5 whitespace-nowrap"><span class="text-[11px] font-bold px-2 py-0.5 rounded-full border ${CASE_TONES[g?.tone || 'gray']}">${g ? g.label : esc(r.case_group)}</span></td>
                <td class="px-3 py-2.5 text-gray-800">${esc([r.service_label, r.sub_category_label].filter(Boolean).join(' — ')) || '-'} ${icu}</td>
                <td class="px-3 py-2.5 text-xs text-indigo-700">${esc(financialCategoryName(r.financial_category_id) || '-')}</td>
                <td class="px-3 py-2.5 text-xs text-gray-600"><div>${esc(r.created_by_name || '-')}</div><div class="text-gray-400">${fmtStamp(r.created_at)}</div></td>
                <td class="px-3 py-2.5 text-xs text-gray-500 max-w-[12rem] truncate" title="${esc(r.notes || '')}">${esc(r.notes || '')}</td>
                <td class="px-3 py-2.5 whitespace-nowrap">
                    <button onclick="window._admCases.openEdit(${r.id})" class="text-gray-400 hover:text-amber-600 p-1.5 rounded-lg hover:bg-amber-50" title="تعديل السجل"><i class="ri-edit-2-line"></i></button>
                    <button onclick="window._admCases.reprint(${r.id})" class="text-gray-400 hover:text-indigo-600 p-1.5 rounded-lg hover:bg-indigo-50" title="طباعة الإقرار"><i class="ri-printer-line"></i></button>
                    <button onclick="window._admCases.remove(${r.id})" class="text-gray-400 hover:text-rose-600 p-1.5 rounded-lg hover:bg-rose-50" title="حذف السجل"><i class="ri-delete-bin-line"></i></button>
                </td></tr>`;
        }).join('');
        const summary = `<div class="flex flex-wrap items-center justify-between gap-2 mt-3 text-xs text-gray-500"><span>المعروض: <b class="text-gray-700">${h.rows.length}</b> من <b class="text-gray-700">${h.total == null ? h.rows.length : h.total}</b></span><span>التصدير يطابق الصفوف المعروضة بعد تطبيق البحث والترتيب.</span></div>`;
        return `<div class="overflow-x-auto border border-gray-100 rounded-2xl">
            <table class="w-full text-sm text-right"><thead class="bg-gray-50 text-xs text-gray-500">
                <tr><th class="px-3 py-2.5 font-semibold">التاريخ</th><th class="px-3 py-2.5 font-semibold">المريض</th><th class="px-3 py-2.5 font-semibold">القسم</th>
                <th class="px-3 py-2.5 font-semibold">الإجراء</th><th class="px-3 py-2.5 font-semibold">الفئة المالية</th><th class="px-3 py-2.5 font-semibold">سُجّل بواسطة</th>
                <th class="px-3 py-2.5 font-semibold">ملاحظات</th><th class="px-3 py-2.5"></th></tr></thead>
            <tbody>${body}</tbody></table></div>${summary}`;
    }

    async function loadCasesHistory(reset) {
        const root = document.getElementById('adm_cases_historyRoot');
        if (!root) return;
        const h = casesHist;
        if (reset) { h.offset = 0; h.rows = []; }
        const title = '<p class="text-sm font-bold text-gray-700 mb-3 flex items-center gap-2"><i class="ri-history-line text-indigo-500"></i>سجل حالات الدخول</p>';
        try {
            const limit = h.pageSize === 'all' ? 20000 : Math.max(1, Math.min(100, Number(h.pageSize) || 50));
            const { rows, total } = await fetchCasesPage(h, limit, 0);
            h.rows = rows;
            h.total = total;
            h.icu = Object.assign({}, await icuVerificationMap(rows));
            root.innerHTML = `${title}${casesFiltersHTML()}<div id="adm_cases_table">${casesTableHTML()}</div>`;
        } catch (e) {
            console.error('Admission cases history failed:', e);
            root.innerHTML = `${title}<p class="text-sm text-rose-500">فشل تحميل السجل.</p>`;
        }
    }

    async function renderCasesPanel(ctx) {
        const st = panelState[ctx];
        const container = document.getElementById(st.containerId);
        if (!container) return;
        container.innerHTML = '<div class="text-center text-gray-400 py-10"><i class="ri-loader-4-line animate-spin text-3xl"></i></div>';
        const [ok, finCats] = await Promise.all([probeCasesSupport(), fetchFinancialCategories()]);
        if (!ok) { container.innerHTML = casesMigrationBanner(); return; }
        container.innerHTML = casesPanelHTML(ctx, finCats);
        renderCasesStats(ctx);
        loadCasesHistory(true);
    }

    // ═══ THE CONSENT FORM (FRM-MED-014) ═══════════════════════════════
    // Text, order, numbering, headings and footer are reproduced from the
    // supplied template WITHOUT any change. Only the values passed in `v`
    // are ever filled:
    //   page 1 + page 2 header box : Patient Name + MRN (national ID / passport)
    //   page 2 Admission Office    : Name (registering user) + Date/time,
    //                                same values on the English and Arabic sides
    // Guardian block, Staff ID and Witness block stay blank (manual).
    function consentFormHTML(v) {
        const name = esc(v.patientName), mrn = esc(v.idNumber), staff = esc(v.staffName), stamp = '<bdi dir="ltr">' + esc(v.stamp) + '</bdi>';
        const box = `<div class="pbox"><div>Patient Name: <bdi class="v">${name}</bdi></div><div class="mrn">MRN: <bdi class="v">${mrn}</bdi></div></div>`;
        const head = `<img class="logo" src="${REPORT_LOGO_URL}" alt="">${box}
            <div class="title">Hospital admission and patient and family rights acknowledgment<br>consent - Gustave Roussey International -Egypt</div>`;
        const foot = n => `<div class="foot"><span>FRM-MED-014-Original Date:01/03/2026 Ver.1 Expiry Date:01/03/2029</span><span>Page ${n} of 2</span></div>`;
        const cl = (n, t) => `<div class="cl"><span class="n">${n}</span><span class="t">${t}</span></div>`;
        const fe = (label, val) => `<div class="f"><b>${label}</b><span class="d">${val || ''}</span></div>`;
        const fa = (label, val) => `<div class="f"><span>${label}</span><span class="d">${val || ''}</span></div>`;

        const page1 = `<section class="page">${head}
            <table class="tbl"><tr>
              <td class="col en">
                ${cl('1.', 'I, ................................................ acknowledge that I accept admission to the hospital and those services provided by the hospital which aim to diagnose my medical condition, procedures to treat my condition.')}
                ${cl('2.', 'I understand that my agreement to accept these services will remain in effect unless I say that I no longer want them or until my treatment is completed, my discharge shall be authorized by my physician and in case I would like to leave the hospital against medical advice or refuse any treatment I will consent to that with no liability on the physician or the hospital.')}
                ${cl('3.', 'I understand that my agreement to accept these services includes any routine procedure(s) or treatment(s) recommended by doctors such as blood drawing, physical examination, administration of medication(s), and taking X-rays when necessary.')}
                ${cl('4.', 'To understand that the hospital’s scope of services is limited to providing healthcare for oncology patients and related complications. It does not cover accidents of any kind or other diseases unrelated to cancer. In case of conditions outside the hospital’s scope, I agree to seek care at a general hospital.')}
                <div class="h">Financial consent:</div>
                ${cl('5.', 'I pledge that I will pay all these expenses in a timely manner, and the hospital reserves it’s right to apply any necessary measures for that purpose.')}
                ${cl('6.', 'I acknowledge that I have been informed about the visiting hours subject to change by the hospital policy and infection control regulations, in case the companion exceeds the visiting hours.')}
              </td>
              <td class="col ar">
                ${cl('١.', 'أقر أنا ..................................... الموقع ادناه بأنني أوافق على الدخول الى المستشفى و إجراء الفحوصات اللازمة و تلقي العلاجات التي يوصي بها الأطباء.')}
                ${cl('٢.', 'أقر أنا الموقع أدناه بعلمي بأن هذا الإقرار ساري حتى انتهاء فترة علاجي أو إذا رغبت بالغائه. كما أقر بأن خروجي من المستشفى سيتم فقط بناءً على تعليمات الطبيب. وفي حالة رغبتي بالخروج ضد تعليمات الطبيب أو رفض أي علاج فإنني أوافق على التوقيع على إقرار بذلك ولا أحمل الطبيب المعالج أو المستشفى أي مسؤولية عن النتائج التي قد تترتب على ذلك.')}
                ${cl('٣.', 'كما أوافق على إجراء الفحوصات و جميع التحاليل الموصى بها من قبل الأطباء كسحب الدم والكشف وإعطاء الأدوية  وإجراء أشعات إن تطلب الأمر.')}
                ${cl('٤.', 'تفهم أن نطاق خدمات المستشفى هو تقديم الرعاية الصحية لمرضى الأورام وما يترتب عليه من مضاعفات ولا يشتمل علي :الحوادث بجميع أنواعها ، او أي أمراض اخري ليس لها علاقة بأورام ، وأنه عند حدوث أى حالات مرضية خارج نطاق خدمات المستشفى يجب التوجه الى أحد المستشفيات التى تقدم خدمه طبية لجميع التخصصات.')}
                <div class="h">الشؤون المالية:</div>
                ${cl('٥.', 'أتعهد وألتزم بسداد كافة المستحقات المالية السابق اطلاعي عليها والتي تمثل قيمة الرعاية الطبية والخدمات بها فور المطالبة بها أو عند مغادرتي للمستشفى لأي سبب من الأسباب ويحق للمستشفى في حالة عدم السداد اتخاذ كافة الإجراءات القانونية اللازمة لاستيفاء تلك المستحقات بكافة الطرق التي تراءى للإدارة.')}
                ${cl('٦.', 'كما أقر بأنه تم إعلامي بمواعيد الزيارة والتي قد تخضع للتغيير وفقاً لسياسة المستشفى وإجراءات مكافحة العدوى.')}
              </td>
            </tr></table>${foot(1)}</section>`;

        const page2 = `<section class="page">${head}
            <table class="tbl"><tr>
              <td class="col en">
                <div class="h">Valuable belongings:</div>
                ${cl('7.', 'I acknowledge the hospital is not liable for the loss or damage of any valuable items like money or jewelry that are not deposited in the hospital safe for safekeeping.')}
                <div class="h">Hospital rules and regulations:</div>
                ${cl('8.', 'I acknowledge being informed about the hospital rules concerning their no smoking policy, no possession of illegal substances or any weapons or fire arms and I hereby will abide to these rules.')}
                ${cl('9.', 'I acknowledge being educated about my rights and responsibilities.')}
                ${fe('Patient/ legal guardian name:')}
                ${fe('Relative relationship :')}
                ${fe('ID number:')}
                ${fe('Signature:')}
                ${fe('Date/ time:')}
                <div class="h sp">Admission Office</div>
                ${fe('Name:', staff)}
                ${fe('Staff ID:')}
                ${fe('Date/ time:', stamp)}
                <div class="h sp">Witness:</div>
                ${fe('Name:')}
                ${fe('ID Number:')}
                ${fe('Date/ time:')}
              </td>
              <td class="col ar">
                <div class="h">المتعلقات الشخصية:</div>
                ${cl('٧.', 'كما أقر أن المستشفى غير مسؤول عن أي ضياع أو تلف يلحق بالمال أو المجوهرات أو المنقولات أو أي أغراض أخرى  ذات قيمة ما لم تحفظ بالخزينة التابعة للمستشفى.')}
                <div class="h">القواعد و القوانين التنظيمية:</div>
                ${cl('٨.', 'أقر بعلمي بقوانين المستشفى فيما يخص سياسة عدم التدخين أو سياسة عدم حيازة أي مواد مخدرة أو أسلحة غير مشروعة وأنني سوف ألتزم بالقواعد المشار إليها.')}
                ${cl('٩.', 'كما أقر أنني على علم بكافة حقوقي ومسؤولياتي.')}
                <div class="h">المريض – الوصي الشرعي</div>
                ${fa('اسم المريض/ الموصي:')}
                ${fa('صلة القرابة:')}
                ${fa('رقم البطاقة:')}
                ${fa('التوقيع:')}
                ${fa('الوقت والتاريخ:')}
                <div class="h sp">مكتب الدخول</div>
                ${fa('اسم الموظف:', staff)}
                ${fa('كود الموظف:')}
                ${fa('الوقت والتاريخ:', stamp)}
                <div class="h sp">الشاهد:</div>
                ${fa('الاسم:')}
                ${fa('رقم البطاقةاو كود الموظف:')}
                ${fa('الوقت والتاريخ:')}
              </td>
            </tr></table>${foot(2)}</section>`;

        return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>FRM-MED-014 — ${name}</title>
<style>
@page{size:A4;margin:0}
*{box-sizing:border-box}
html,body{margin:0;padding:0;background:#fff;color:#000;font-family:Arial,Tahoma,"Segoe UI",sans-serif;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.page{width:210mm;height:296.5mm;position:relative;overflow:hidden;page-break-after:always;break-after:page}
.page:last-child{page-break-after:auto;break-after:auto}
.logo{position:absolute;left:26mm;top:8mm;height:26mm;width:auto}
.pbox{position:absolute;left:141mm;top:10mm;width:56mm;min-height:27mm;border:.3mm solid #333;padding:3.2mm 3.5mm;font-size:9pt;font-weight:700}
.pbox .mrn{margin-top:5mm}
.pbox .v{font-weight:400}
.title{position:absolute;top:38mm;left:0;right:0;text-align:center;font-weight:700;font-size:12pt;line-height:1.4}
.tbl{position:absolute;left:16mm;right:16mm;top:56mm;width:178mm;height:190mm;border-collapse:collapse;border:.3mm solid #333;table-layout:fixed}
.col{width:50%;vertical-align:top;padding:3.5mm 4mm}
.col.en{direction:ltr;text-align:left;font-size:calc(9.2pt*var(--s,1));line-height:1.5;border-right:.3mm solid #333}
.col.ar{direction:rtl;text-align:right;font-size:calc(9.6pt*var(--s,1));line-height:1.7;font-family:Tahoma,"Segoe UI","Noto Naskh Arabic",Arial,sans-serif}
.cl{display:flex;gap:2.2mm;margin-bottom:3.2mm}
.cl .n{flex:0 0 5mm}
.col.en .n{font-weight:700;text-align:right}
.cl .t{flex:1}
.h{font-weight:700;text-decoration:underline;margin:1mm 0 2mm}
.h.sp{margin-top:4mm}
.f{display:flex;align-items:flex-end;margin-top:3.2mm;font-size:9pt}
.col.ar .f{font-size:calc(9.6pt*var(--s,1))}
.f .d{flex:1;border-bottom:.3mm dotted #333;min-height:4.6mm;margin:0 1.2mm;padding:0 1mm;font-weight:400;font-size:9pt;line-height:1.2}
.foot{position:absolute;left:24mm;right:30mm;bottom:24mm;display:flex;justify-content:space-between;font-weight:700;font-size:9pt}
@media screen{body{background:#e5e7eb}.page{margin:8mm auto;box-shadow:0 2px 12px rgba(0,0,0,.25);background:#fff}}
</style></head><body>${page1}${page2}
<script>window.onload=function(){setTimeout(function(){
  /* auto-fit: if a page's text block would overflow (font differences between PCs), shrink text slightly until it fits */
  document.querySelectorAll('.page').forEach(function(p){var t=p.querySelector('.tbl'),lim=190*3.7795+2,s=1;while(t.offsetHeight>lim&&s>0.7){s-=0.02;p.style.setProperty('--s',s.toFixed(2));}});
  window.focus();window.print();},450);};<\/script>
</body></html>`;
    }

    async function openConsentWindow(caseRow, win) {
        const p = await fetchPatientFull(caseRow.patient_id);
        const html = consentFormHTML({
            patientName: p?.name || caseRow.patients?.name || '',
            idNumber: patientIdNumber(p) || caseRow.patients?.national_id || '',
            staffName: caseRow.created_by_name || '',
            stamp: fmtStamp(caseRow.created_at),
        });
        win.document.open();
        win.document.write(html);
        win.document.close();
    }
    function openPendingWindow() {
        const w = window.open('', '_blank');
        if (w) w.document.write('<p style="font-family:Arial;padding:24px;direction:rtl">جاري تجهيز نموذج الإقرار…</p>');
        else admToast('المتصفح منع النافذة المنبثقة — اسمح بالنوافذ المنبثقة لهذا الموقع.', 'error');
        return w;
    }

    // ── public handlers ──────────────────────────────────────────────
    /* ── Edit an entered case (department / service / date / financial category / notes) ── */
    const casesEdit = { id: null, groupKey: null, serviceKey: null, subKey: null };
    const CASES_EDIT_INPUT = 'w-full p-2.5 border border-gray-200 rounded-xl bg-white text-sm focus:outline-none focus:ring-2 focus:ring-amber-500/40 focus:border-amber-400 transition shadow-sm';

    function casesEditDynamicHTML() {
        const g = CASE_GROUP_BY_KEY[casesEdit.groupKey];
        const svcs = g ? g.services : [];
        const svc = CASE_SERVICE_BY_KEY[casesEdit.serviceKey];
        const subs = svc?.subServices || [];
        let html = '';
        if (svcs.length) {
            html += `<div><label class="block text-xs font-semibold text-gray-500 mb-1.5">الإجراء / سبب الدخول</label>
                <select id="adm_cases_e_service" class="${CASES_EDIT_INPUT}" onchange="window._admCases.editServiceChange()">
                    <option value="">— اختر الإجراء —</option>
                    ${svcs.map(x => `<option value="${x.key}" ${x.key === casesEdit.serviceKey ? 'selected' : ''}>${esc(x.label)}</option>`).join('')}
                </select></div>`;
        }
        if (subs.length) {
            html += `<div><label class="block text-xs font-semibold text-gray-500 mb-1.5">السبب الفرعي</label>
                <select id="adm_cases_e_sub" class="${CASES_EDIT_INPUT}">
                    <option value="">— اختر السبب الفرعي —</option>
                    ${subs.map(x => `<option value="${x.key}" ${x.key === casesEdit.subKey ? 'selected' : ''}>${esc(x.label)}</option>`).join('')}
                </select></div>`;
        }
        return html;
    }

    function casesEditModalHTML(row, finCats) {
        const hasCurrent = row.financial_category_id == null || finCats.some(c => Number(c.id) === Number(row.financial_category_id));
        const finOptions = finCats.map(c => `<option value="${c.id}" ${Number(c.id) === Number(row.financial_category_id) ? 'selected' : ''}>${esc(c.category_name)}</option>`).join('')
            + (hasCurrent ? '' : `<option value="${row.financial_category_id}" selected>${esc(financialCategoryName(row.financial_category_id) || 'فئة غير معروفة / غير فعّالة')}</option>`);
        return `
        <div class="bg-white rounded-3xl shadow-2xl w-full max-w-lg max-h-[90vh] overflow-y-auto" dir="rtl">
            <div class="p-5 border-b border-gray-100 flex items-center justify-between sticky top-0 bg-white/95 backdrop-blur rounded-t-3xl">
                <h3 class="text-base font-bold text-gray-800 flex items-center gap-2"><i class="ri-edit-2-line text-amber-500"></i> تعديل حالة الدخول</h3>
                <button onclick="window._admCases.closeEdit()" class="text-gray-400 hover:text-gray-700 hover:bg-gray-100 rounded-lg p-1.5"><i class="ri-close-line text-xl"></i></button>
            </div>
            <div class="p-5 space-y-4">
                <div class="bg-gray-50 border border-gray-100 rounded-xl p-3">
                    <div class="font-semibold text-gray-800 text-sm">${esc(row.patients?.name || 'غير معروف')}</div>
                    <div class="text-xs text-gray-500 mt-0.5">${admNidBtn(row.patients?.national_id)}</div>
                </div>
                <div>
                    <label class="block text-xs font-semibold text-gray-500 mb-1.5">القسم / التصنيف</label>
                    <select id="adm_cases_e_group" class="${CASES_EDIT_INPUT}" onchange="window._admCases.editGroupChange()">
                        ${CASE_GROUPS.map(g => `<option value="${g.key}" ${g.key === casesEdit.groupKey ? 'selected' : ''}>${esc(g.label)}</option>`).join('')}
                    </select>
                </div>
                <div id="adm_cases_e_dynamic" class="space-y-4">${casesEditDynamicHTML()}</div>
                <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                        <label class="block text-xs font-semibold text-gray-500 mb-1.5">تاريخ الدخول</label>
                        <input type="date" id="adm_cases_e_date" value="${esc(row.admission_date || '')}" class="${CASES_EDIT_INPUT}">
                    </div>
                    <div>
                        <label class="block text-xs font-semibold text-gray-500 mb-1.5">فئة التحصيل المالية</label>
                        <select id="adm_cases_e_finCat" class="${CASES_EDIT_INPUT}">
                            <option value="">— اختر الفئة —</option>${finOptions}
                        </select>
                    </div>
                </div>
                <div>
                    <label class="block text-xs font-semibold text-gray-500 mb-1.5">ملاحظات</label>
                    <input type="text" id="adm_cases_e_notes" value="${esc(row.notes || '')}" class="${CASES_EDIT_INPUT}" placeholder="ملاحظات">
                </div>
                <div class="flex items-center gap-2 pt-1">
                    <button id="adm_cases_e_saveBtn" onclick="window._admCases.saveEdit()" class="inline-flex items-center gap-1.5 bg-amber-500 hover:bg-amber-600 text-white px-4 py-2.5 rounded-xl text-sm font-bold shadow-sm disabled:opacity-50"><i class="ri-save-line"></i> حفظ التعديل</button>
                    <button onclick="window._admCases.closeEdit()" class="text-sm text-gray-500 hover:text-gray-800 px-3 py-2.5">إلغاء</button>
                </div>
            </div>
        </div>`;
    }

    window._admCases = {
        pickGroup(key) {
            casesForm.groupKey = key; casesForm.serviceKey = null; casesForm.subCategoryKey = null;
            // a department with exactly one service is selected automatically
            const g = CASE_GROUP_BY_KEY[key];
            if (g && g.services.length === 1) casesForm.serviceKey = g.services[0].key;
            document.getElementById('adm_cases_groups').innerHTML = groupPickerHTML();
            document.getElementById('adm_cases_services').innerHTML = servicePickerHTML();
        },
        pickService(key) {
            casesForm.serviceKey = key; casesForm.subCategoryKey = null;
            document.getElementById('adm_cases_services').innerHTML = servicePickerHTML();
        },
        pickSubCategory(key) {
            casesForm.subCategoryKey = key;
            document.getElementById('adm_cases_services').innerHTML = servicePickerHTML();
        },
        async save(andPrint) {
            const patientId = document.getElementById('adm_page_patientId')?.value;
            const date = document.getElementById('adm_cases_date')?.value;
            const finCat = document.getElementById('adm_cases_finCat')?.value;
            const notes = (document.getElementById('adm_cases_notes')?.value || '').trim();
            const group = CASE_GROUP_BY_KEY[casesForm.groupKey];
            const svc = CASE_SERVICE_BY_KEY[casesForm.serviceKey];
            const sub = svc?.subServices?.length ? CASE_SUBSERVICE_BY_KEY[casesForm.subCategoryKey] : null;
            if (!patientId) { admToast('ابحث واختر مريضاً أولاً.', 'error'); return; }
            if (!group) { admToast('اختر القسم / التصنيف.', 'error'); return; }
            if (group.services.length && !svc) { admToast('اختر الإجراء / سبب الدخول.', 'error'); return; }
            if (svc?.subServices?.length && !sub) { admToast('اختر السبب الفرعي.', 'error'); return; }
            if (!date) { admToast('اختر تاريخ الدخول.', 'error'); return; }
            if (!finCat) { admToast('اختر فئة التحصيل المالية.', 'error'); return; }
            // open the print window NOW (inside the click) so popup blockers allow it
            const win = andPrint ? openPendingWindow() : null;
            try {
                const uid = global.currentUser?.user?.id || null;
                const row = await insertCase({
                    patient_id: patientId, case_group: group.key,
                    service_key: svc?.key || null, service_label: svc?.label || null,
                    sub_category_key: sub?.key || null, sub_category_label: sub?.label || null,
                    admission_date: date, financial_category_id: finCat, notes: notes || null,
                    created_by: uid, created_by_name: await currentUserDisplayName(),
                });
                if (win) await openConsentWindow(row, win);
                // clear patient + notes, keep department/service/date for fast repeat entry
                ['adm_page_search', 'adm_page_patientId', 'adm_cases_notes'].forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
                admToast('تم حفظ حالة الدخول بنجاح.', 'success');
                renderCasesStats('page');
                loadCasesHistory(true);
                if (group.key === 'ICU') {
                    const m = await icuVerificationMap([{ id: row.id, patient_id: row.patient_id, case_group: 'ICU', admission_date: row.admission_date }]);
                    if (!m[row.id]) setTimeout(() => admToast('تنبيه: لا يوجد دخول ICU مسجل لهذا المريض في تاب العناية المركزة.', 'error'), 2600);
                }
            } catch (e) {
                console.error('Save admission case failed:', e);
                if (win) win.close();
                admToast('فشل الحفظ: ' + (e.message || e), 'error');
            }
        },
        async reprint(id) {
            const row = casesHist.rows.find(r => r.id === id);
            if (!row) return;
            const win = openPendingWindow();
            if (!win) return;
            try { await openConsentWindow(row, win); }
            catch (e) { win.close(); admToast('فشل تجهيز الإقرار: ' + (e.message || e), 'error'); }
        },
        async remove(id) {
            if (!confirm('هل أنت متأكد من حذف هذا السجل نهائياً؟ لا يمكن التراجع عن هذا الإجراء.')) return;
            try {
                await deleteCase(id);
                admToast('تم حذف السجل بنجاح.', 'success');
                renderCasesStats('page');
                loadCasesHistory(true);
            } catch (e) { admToast('فشل الحذف: ' + (e.message || e), 'error'); }
        },
        async openEdit(id) {
            const row = casesHist.rows.find(r => r.id === id);
            if (!row) return;
            const finCats = await fetchFinancialCategories();
            Object.assign(casesEdit, { id, groupKey: row.case_group, serviceKey: row.service_key || null, subKey: row.sub_category_key || null });
            let overlay = document.getElementById('adm_cases_editOverlay');
            if (!overlay) {
                overlay = document.createElement('div');
                overlay.id = 'adm_cases_editOverlay';
                overlay.className = 'fixed inset-0 bg-black/40 backdrop-blur-sm z-[999] flex items-center justify-center p-4';
                document.body.appendChild(overlay);
            }
            overlay.innerHTML = casesEditModalHTML(row, finCats);
        },
        closeEdit() {
            const overlay = document.getElementById('adm_cases_editOverlay');
            if (overlay) overlay.remove();
            casesEdit.id = null;
        },
        editGroupChange() {
            casesEdit.groupKey = document.getElementById('adm_cases_e_group').value;
            const g = CASE_GROUP_BY_KEY[casesEdit.groupKey];
            casesEdit.serviceKey = g && g.services.length === 1 ? g.services[0].key : null;
            casesEdit.subKey = null;
            document.getElementById('adm_cases_e_dynamic').innerHTML = casesEditDynamicHTML();
        },
        editServiceChange() {
            casesEdit.serviceKey = document.getElementById('adm_cases_e_service').value || null;
            casesEdit.subKey = null;
            document.getElementById('adm_cases_e_dynamic').innerHTML = casesEditDynamicHTML();
        },
        async saveEdit() {
            const id = casesEdit.id;
            if (id == null) return;
            const group = CASE_GROUP_BY_KEY[document.getElementById('adm_cases_e_group')?.value];
            const svcKey = document.getElementById('adm_cases_e_service')?.value || null;
            const svc = svcKey ? CASE_SERVICE_BY_KEY[svcKey] : null;
            const subKey = document.getElementById('adm_cases_e_sub')?.value || null;
            const sub = svc?.subServices?.length && subKey ? CASE_SUBSERVICE_BY_KEY[subKey] : null;
            const date = document.getElementById('adm_cases_e_date')?.value;
            const finCat = document.getElementById('adm_cases_e_finCat')?.value;
            const notes = (document.getElementById('adm_cases_e_notes')?.value || '').trim();
            if (!group) { admToast('اختر القسم / التصنيف.', 'error'); return; }
            if (group.services.length && !svc) { admToast('اختر الإجراء / سبب الدخول.', 'error'); return; }
            if (svc?.subServices?.length && !sub) { admToast('اختر السبب الفرعي.', 'error'); return; }
            if (!date) { admToast('اختر تاريخ الدخول.', 'error'); return; }
            if (!finCat) { admToast('اختر فئة التحصيل المالية.', 'error'); return; }
            const btn = document.getElementById('adm_cases_e_saveBtn');
            if (btn) btn.disabled = true;
            try {
                await updateCase(id, {
                    case_group: group.key,
                    service_key: svc?.key || null, service_label: svc?.label || null,
                    sub_category_key: sub?.key || null, sub_category_label: sub?.label || null,
                    admission_date: date, financial_category_id: finCat, notes: notes || null,
                });
                window._admCases.closeEdit();
                admToast('تم تعديل حالة الدخول بنجاح.', 'success');
                renderCasesStats('page');
                loadCasesHistory(true);
            } catch (e) {
                console.error('Edit admission case failed:', e);
                if (btn) btn.disabled = false;
                admToast('فشل التعديل: ' + (e.message || e), 'error');
            }
        },
        filterGroupChange() {
            casesHist.group = document.getElementById('adm_cases_f_group').value;
            casesHist.service = ''; casesHist.subcategory = '';
            const svcs = CASE_GROUP_BY_KEY[casesHist.group]?.services || [];
            const serviceEl = document.getElementById('adm_cases_f_service');
            const subEl = document.getElementById('adm_cases_f_subcategory');
            serviceEl.innerHTML = '<option value="">الكل</option>' + svcs.map(s => `<option value="${s.key}">${s.label}</option>`).join('');
            subEl.innerHTML = '<option value="">الكل</option>';
        },
        filterServiceChange() {
            casesHist.service = document.getElementById('adm_cases_f_service').value;
            casesHist.subcategory = '';
            const subEl = document.getElementById('adm_cases_f_subcategory');
            const subSvcs = CASE_SERVICE_BY_KEY[casesHist.service]?.subServices || [];
            subEl.innerHTML = '<option value="">الكل</option>' + subSvcs.map(s => `<option value="${s.key}">${s.label}</option>`).join('');
        },
        async applyFilters() {
            casesHist.group = document.getElementById('adm_cases_f_group').value;
            casesHist.service = document.getElementById('adm_cases_f_service').value;
            casesHist.subcategory = document.getElementById('adm_cases_f_subcategory').value;
            casesHist.creator = document.getElementById('adm_cases_f_creator').value.trim();
            casesHist.text = document.getElementById('adm_cases_f_text').value.trim();
            casesHist.nationalId = document.getElementById('adm_cases_f_nationalId').value.trim();
            casesHist.from = document.getElementById('adm_cases_f_from').value;
            casesHist.to = document.getElementById('adm_cases_f_to').value;
            casesHist.sort = document.getElementById('adm_cases_f_sort').value;
            casesHist.direction = document.getElementById('adm_cases_f_direction').value;
            casesHist.pageSize = document.getElementById('adm_cases_f_pageSize').value;
            await loadCasesHistory(true);
        },
        async clearFilters() {
            Object.assign(casesHist, { group: '', service: '', subcategory: '', text: '', nationalId: '', creator: '', from: '', to: '', sort: 'date', direction: 'desc', pageSize: '50' });
            await loadCasesHistory(true);
        },
        // Export exactly the rows currently visible after the chosen filters and sorting.
        async exportExcel() {
            if (!ensureExcelJsLoaded()) return;
            try {
                await fetchFinancialCategories();
                const rows = casesHist.rows.slice();
                const columns = [
                    { header: '#', key: 'idx', width: 6 }, { header: 'Patient Name', key: 'name', width: 28 },
                    { header: 'National ID', key: 'nid', width: 18 }, { header: 'Department', key: 'dept', width: 24 },
                    { header: 'Service', key: 'svc', width: 30 }, { header: 'Admission Date', key: 'date', width: 15 },
                    { header: 'Financial Category', key: 'cat', width: 24 }, { header: 'Registered By', key: 'by', width: 22 },
                    { header: 'Registered At', key: 'at', width: 18 }, { header: 'Notes', key: 'notes', width: 30 },
                ];
                const data = rows.map((r, i) => ({
                    idx: i + 1, name: r.patients?.name || 'Unknown', nid: r.patients?.national_id || '-',
                    dept: `${CASE_GROUP_LABELS_EN[r.case_group] || r.case_group} — ${CASE_GROUP_BY_KEY[r.case_group]?.label || ''}`,
                    svc: [r.service_label, r.sub_category_label].filter(Boolean).join(' — ') || '-', date: r.admission_date, cat: financialCategoryName(r.financial_category_id) || '-',
                    by: r.created_by_name || '-', at: fmtStamp(r.created_at), notes: r.notes || '',
                }));
                const wb = await buildReportWorkbook({
                    deptKey: 'CASES', columns, rows: data, sheetName: 'Admission Cases',
                    subtitle: `Admission cases — visible filtered rows: ${data.length}`,
                });
                triggerXlsxDownload(await wb.xlsx.writeBuffer(), `Admission_Cases_Filtered_${localISODate()}.xlsx`);
            } catch (e) {
                console.error('Cases export failed:', e);
                admToast('Failed to export report: ' + (e.message || e), 'error');
            }
        },
    };

    /* ── UI: modal wrapper around the shared panel (legacy entry point,
     * for any module that calls _adm.open() directly instead of using
     * the standalone page) ── */
    function ensureModalShell() {
        if (document.getElementById('admModal')) return;
        const div = document.createElement('div');
        div.id = 'admModal';
        div.className = 'fixed inset-0 bg-black/40 backdrop-blur-sm z-[999] hidden flex items-center justify-center p-4';
        div.innerHTML = `
        <div class="bg-white rounded-3xl shadow-2xl w-full max-w-2xl max-h-[85vh] overflow-y-auto">
            <div class="p-5 border-b border-gray-100 flex items-center justify-between sticky top-0 bg-white/95 backdrop-blur rounded-t-3xl">
                <h3 class="text-lg font-bold text-gray-800" id="admModalTitle">Admissions</h3>
                <button onclick="window._adm.close()" class="text-gray-400 hover:text-gray-700 hover:bg-gray-100 rounded-lg p-1.5 transition-colors"><i class="ri-close-line text-xl"></i></button>
            </div>
            <div class="p-5" id="admModalBody"></div>
        </div>`;
        document.body.appendChild(div);
    }

    /* ── UI: standalone Admissions PAGE (sidebar → "تسجيل الدخول والخروج")
     * One tab per supported department, sharing the same panel renderer
     * as the modal above. This is the piece that was actually missing —
     * the module loaded but nothing in loader.js ever pointed at it. ── */
    async function renderAdmissionsPage() {
        const el = document.getElementById('admissionsSection');
        if (!el) return;
        await fetchDepts();

        const firstKey = DEPT_TABS[0].key;
        el.innerHTML = `
            <div class="bg-white rounded-3xl shadow-sm border border-gray-100 p-5 sm:p-7">
                <div class="flex items-center gap-3.5 mb-6">
                    <div class="w-11 h-11 rounded-2xl bg-gradient-to-br from-indigo-500 to-indigo-600 text-white flex items-center justify-center text-xl shrink-0 shadow-sm shadow-indigo-200">
                        <i class="ri-hotel-bed-line"></i>
                    </div>
                    <div>
                        <h2 class="text-lg font-bold text-gray-800">تسجيل حالات الدخول والخروج</h2>
                        <p class="text-xs text-gray-400 mt-0.5">اختر القسم لعرض المرضى المقيمين وتسجيل الدخول والخروج</p>
                    </div>
                </div>
                <div class="inline-flex flex-wrap gap-1 p-1 mb-6 bg-gray-100/80 rounded-2xl" id="admissionsTabs">
                    ${DEPT_TABS.map((t, i) => `
                        <button class="adm-tab inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-sm font-semibold transition-all duration-150 ${i === 0 ? 'bg-white text-indigo-600 shadow-sm' : 'text-gray-500 hover:text-gray-700 hover:bg-white/60'}"
                                data-dept="${t.key}" onclick="window._admPage.switchTab('${t.key}', this)">
                            <i class="${t.icon}"></i> ${t.label}
                        </button>`).join('')}
                </div>
                <div id="admissionsPageBody"></div>
            </div>`;

        await window._admPage.switchTab(firstKey, document.querySelector(`.adm-tab[data-dept="${firstKey}"]`));
    }

    window._admPage = {
        async switchTab(deptKey, btnEl) {
            const deptName = SUPPORTED_DEPTS[deptKey];
            document.querySelectorAll('.adm-tab').forEach(b => {
                b.classList.remove('bg-white', 'text-indigo-600', 'shadow-sm');
                b.classList.add('text-gray-500');
            });
            if (btnEl) {
                btnEl.classList.add('bg-white', 'text-indigo-600', 'shadow-sm');
                btnEl.classList.remove('text-gray-500');
            }
            const container = document.getElementById('admissionsPageBody');
            if (deptKey === 'CASES') {
                panelState.page.deptId = null;
                panelState.page.deptKey = 'CASES';
                statsState.page = currentMonthState();
                Object.assign(casesForm, { groupKey: null, serviceKey: null });
                Object.assign(casesHist, { group: '', service: '', text: '', from: '', to: '', offset: 0, rows: [], total: null, icu: {} });
                await renderCasesPanel('page');
                return;
            }
            const deptId = deptIdByName(deptName);
            if (!deptId) {
                if (container) container.innerHTML = `<div class="p-4 text-sm text-rose-600 bg-rose-50 rounded-xl border border-rose-100">
                    القسم "${deptName}" غير موجود في جدول departments — تحقق من اسم القسم في SUPPORTED_DEPTS.
                </div>`;
                return;
            }
            panelState.page.deptId = deptId;
            panelState.page.deptKey = deptKey;
            statsState.page = currentMonthState();
            await renderPanel('page');
        },
    };

    /* ── Public API ───────────────────────────────────────────────── */
    global._adm = {
        async open(deptKey /* 'ICU' | 'BMT' | 'ECONOMY' */) {
            const deptName = SUPPORTED_DEPTS[deptKey];
            if (!deptName) { alert('Unsupported department for admissions: ' + deptKey); return; }
            await fetchDepts();
            const deptId = deptIdByName(deptName);
            if (!deptId) { alert(`Department "${deptName}" not found.`); return; }
            panelState.modal.deptId = deptId;
            panelState.modal.deptKey = deptKey;
            statsState.modal = currentMonthState();
            ensureModalShell();
            document.getElementById('admModalTitle').textContent = `${deptName} - Admissions`;
            document.getElementById('admModal').classList.remove('hidden');
            document.getElementById('admModal').classList.add('flex');
            renderPanel('modal');
        },
        close() {
            const m = document.getElementById('admModal');
            if (m) { m.classList.add('hidden'); m.classList.remove('flex'); }
        },
        monthlyOccupancy,
        monthlyIcuCategoryOccupancy,
        monthlyAvgStay,
        monthlyDeptStats,
        getDeptId,
        DEPARTURE_TYPES: { REGULAR: DEPARTURE_REGULAR, DIED: DEPARTURE_DIED },
        DEPARTURE_LABELS,
        departureStatusOf,
        SUPPORTED_DEPTS,
    };

    /* ── Page entry point (called by loader.js navigateTo) ──────────── */
    global.loadAdmissions = renderAdmissionsPage;
    global.admissionsReady = true;
})(window);