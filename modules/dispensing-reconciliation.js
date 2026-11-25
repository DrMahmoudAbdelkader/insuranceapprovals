/**
 * dispensing-reconciliation.js
 *
 * Surfaces the 3-way audit: per patient/month, pharmacy dispensing value vs
 * state-fund value vs revenue value.
 *
 * ARCHITECTURE (2026-08 rewrite #2): pulls straight from the source tables
 * (pharmacy_dispensing_entries, pharmacy_patient_code_mapping, patients,
 * revenue_entries, state_fund_dispensing_raw, decree_dispensed_items,
 * departments) and does all aggregation/matching itself — no Postgres views
 * are used. All business logic below can be changed directly here without
 * touching SQL.
 *
 * ROW GRANULARITY (changed in this rewrite): ONE ROW PER (patient, period).
 * The starting point is always the pharmacy dispensing table — a row exists
 * here if and only if the patient has at least one pharmacy_dispensing_entries
 * row that period. Earlier versions of this module produced one row per
 * (patient, period, pharmacy), which meant a patient touching two pharmacies
 * in the same month produced two separate, confusing rows. Now every value
 * for that patient/period — dispensing at each of the 3 pharmacies, revenue
 * at each pharmacy (direct + دواء cross-attributed), both state-fund
 * sources — is a separate COLUMN on the same single row.
 *
 * PHARMACY IDENTITY:
 *   - Dispensing side: pharmacy_dispensing_entries.dispensing_pharmacy is a
 *     free-text column, mapped 1:1 to the three pharmacy departments via
 *     DISPENSING_NAME_TO_DEPT_ID. An unrecognized value falls into an
 *     "unmapped" bucket (still counted in the pharmacy total, flagged in
 *     the Flags column) rather than being silently dropped or guessed.
 *   - Revenue side: department_id is resolved to a display name via the
 *     `departments` table (id, name_ar), fetched once on load.
 *
 * REVENUE ATTRIBUTION RULE — DETERMINISTIC, department_id based (2026-08):
 * Earlier versions tried to attribute دواء (drug) revenue entries to a
 * pharmacy via revenue_entries.providing_department_id, which turned out to
 * be unreliable/frequently unpopulated. The rule below replaces that
 * entirely with a fixed, deterministic mapping of the FILING department
 * (department_id — the department the entry is actually saved under) to a
 * pharmacy, given directly by the business owner of this data:
 *
 *   For each non-refunded, non-cross-tracking revenue_entries row:
 *     (a) department_id is one of the three pharmacy departments
 *         (PHARMACY_DEPT_IDS: 2 = Daycare, 13 = Outpatient, 15 = Inpatient)
 *         -> counted as DIRECT revenue at that pharmacy, regardless of
 *         service_type.
 *     (b) service_type = DRUG_SERVICE_TYPE ('دواء') AND department_id is one
 *         of INPATIENT_CROSS_DEPT_IDS (3, 4, 6, 7, 9, 14 — inpatient clinical
 *         departments that receive medication from the Inpatient pharmacy but
 *         file their own revenue) -> counted as SPLICED revenue attributed to
 *         the Inpatient pharmacy (id 15).
 *     (c) service_type = DRUG_SERVICE_TYPE AND department_id = 8 (the daycare
 *         cross-department) -> counted as SPLICED revenue attributed to the
 *         Daycare pharmacy (id 2).
 *     (d) service_type = DRUG_SERVICE_TYPE AND department_id is anything else
 *         (not a pharmacy, not in the allowed cross-department list) -> this
 *         is a DATA-ENTRY ERROR (a دواء bill filed under a department that
 *         has no defined attribution). It is EXCLUDED from every total on the
 *         main sheet and listed instead, individually, on the Misfiled /
 *         Errors tab with reason "Disallowed department" so it can be
 *         reviewed and fixed at the source.
 *     (e) anything else (not a pharmacy dept, not دواء) -> irrelevant to
 *         dispensing reconciliation, ignored entirely.
 *   Outpatient pharmacy (13) intentionally never receives spliced/cross
 *   attribution — per the stated business rule, outpatient care is not
 *   involved in cross-department دواء dispensing.
 *
 *   A row whose patient/period has REVENUE (direct or spliced, correctly
 *   attributed) but NO pharmacy_dispensing_entries row at all that month —
 *   i.e. the patient never appears in the pharmacy table — cannot go on the
 *   main sheet (which starts from the pharmacy table). Those are listed
 *   individually on the Misfiled / Errors tab too, reason "Patient not in
 *   pharmacy dispensing", so nothing silently disappears.
 *
 * CROSS-TRACKING PSEUDO-REVENUE EXCLUSION (checked BEFORE the rule above,
 * on every row): revenue.js's cross-revenue-department flow (ICU / Surgery /
 * Bone Marrow Transplant — departments where the department that physically
 * provides a service can differ from the department that collects the
 * revenue) writes TWO linked rows per submission — a real "direct" row and a
 * tracking-only "cross" duplicate of the same value that must never be
 * counted as revenue. A row is excluded if ANY of three independent signals
 * fire (so a gap in one doesn't let a cross row through):
 *   1. department_id !== sub_department_id (the flag the revenue module
 *      itself uses internally).
 *   2. linked_entry_id is populated (points back at the real entry).
 *   3. notes contains the revenue module's own marker text
 *      ("تتبع متقاطع — قدّمها: ... ← حصّلها: ...").
 * The exclusion count (and how many were caught only via signal 2/3) is
 * logged to the console and shown in the UI info line on every load.
 *
 * STATE FUND — TWO INDEPENDENT SOURCES, shown side by side (neither
 * replaces the other, both are compared against pharmacy dispensing):
 *   - "Raw": state_fund_dispensing_raw, joined to patients by national_id,
 *     has a submitted/pending distinction.
 *   - "Decree Items": decree_dispensed_items, a separately-maintained table
 *     kept current daily from the state-fund queue data. Rows where
 *     unique_item_name IS NULL didn't match anything in the item-name
 *     mapping table (not a recognized medication) and are excluded. Like the
 *     raw source, id_number is raw national-ID text and is correlated to
 *     patient_id via patients.national_id here (that correlation is this
 *     table's one missing piece — everything else about it is already
 *     structured for this). Value per line = quantity * price.
 *
 * VALUE-MATCH TOLERANCE: a value is considered "matched" against its
 * counterpart if the absolute difference is within tolerance, where:
 *   - dispensing value > 1000  -> tolerance = 100 (flat)
 *   - dispensing value <= 1000 -> tolerance = 5% of the dispensing value
 * When a difference is inside tolerance but not exactly zero, the ignored
 * difference is still shown in its own column so nothing is hidden.
 *
 * THREE TABS:
 *   1. Main — one row per (patient, period) that has pharmacy dispensing
 *      that month. All values/statuses as columns (see above).
 *   2. Misfiled / Errors — every entry that could NOT go on the main sheet,
 *      each with its own "Reason": either a دواء entry filed under a
 *      disallowed department (excluded from all totals), or a revenue entry
 *      belonging to a patient absent from pharmacy dispensing entirely that
 *      month. Kept out of the main sheet so it stays unambiguous; kept here,
 *      individually, so nothing is lost and it can be reviewed/exported.
 *   3. State Fund Only — (patient, period) pairs with state-fund data (raw
 *      and/or decree) but no pharmacy dispensing row at all that month.
 *
 * SCHEMA NOTE (2026-08): patient_code on pharmacy_patient_code_mapping and
 * pharmacy_dispensing_entries is text, so lookups quote values when
 * building PostgREST `in.()` filters. pharmacy_dispensing_entries.period
 * has a separate write-time bug (values sometimes stored one day before the
 * true month start) which is corrected via normalizePeriod() below.
 */

(function () {
    'use strict';

    const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
    const PAGE_SIZE_OPTIONS = [50, 100, 200, 500, 1000];

    function headers(extra) {
        return { ...(window.getHeaders ? window.getHeaders() : {}), ...(extra || {}) };
    }
    function esc(s) {
        return String(s ?? '').replace(/[&<>"']/g, c => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
        }[c]));
    }
    function statCard(icon, colorClasses, value, label) {
        return `
            <div class="stats-card rounded-xl p-4 text-center border border-gray-100 shadow-sm ${colorClasses}">
                <div class="flex items-center justify-center gap-1.5 mb-1">
                    <i class="${icon} text-lg"></i>
                    <div class="stat-number text-lg font-bold">${value}</div>
                </div>
                <div class="text-xs text-gray-500">${label}</div>
            </div>`;
    }
    function money(v) {
        return v == null ? '-' : Number(v).toLocaleString('en-US', { minimumFractionDigits: 2 });
    }
    function pct(v) {
        return v == null ? '-' : `${(v * 100).toFixed(1)}%`;
    }

    // Warns when a comparator source's coverage for the loaded period is low enough
    // that "Missing" verdicts on that column are more likely a sync gap than a real
    // finding. Purely a UI hint — never changes _mainRows/_coverage/status values,
    // so exports and every downstream computation stay exactly as the raw data says.
    function renderCoverageBanner() {
        if (!_coverage.total) return '';
        const flagged = [
            { key: 'sfRaw', label: 'State Fund (Raw)', value: _coverage.sfRaw },
            { key: 'sfDecree', label: 'State Fund (Decree)', value: _coverage.sfDecree },
            { key: 'revenue', label: 'Revenue', value: _coverage.revenue },
        ].filter(s => s.value != null && s.value < LOW_COVERAGE_THRESHOLD);
        if (!flagged.length) return '';
        return `
            <div class="mt-2 p-2.5 rounded-lg bg-red-50 border border-red-100 text-xs text-red-700 flex items-start gap-1.5">
                <i class="ri-error-warning-line mt-0.5"></i>
                <div>
                    <strong>Low source coverage for ${esc(_period || 'the loaded periods')}:</strong>
                    ${flagged.map(s => `${esc(s.label)} ${pct(s.value)} (${Math.round(s.value * _coverage.total).toLocaleString('en-US')}/${_coverage.total.toLocaleString('en-US')})`).join(', ')}.
                    "Missing" verdicts on ${flagged.length > 1 ? 'these columns' : 'this column'} may reflect an unsynced source rather than a real reconciliation gap —
                    check the source table's load status for this period before acting on them. See the Data Quality tab in exports for detail.
                </div>
            </div>`;
    }

    // ---- Status/reason labels & colors ----
    const STATUS_LABELS = {
        matched: 'Matched',
        missing_in_state_fund: 'Missing in State Fund',
        missing_in_pharmacy: 'Missing in Pharmacy Dispensing',
        missing_in_revenue: 'Missing in Revenue',
        value_mismatch: 'Value Mismatch',
    };
    const STATUS_BADGE = {
        matched: 'bg-emerald-100 text-emerald-700',
        missing_in_state_fund: 'bg-red-100 text-red-700',
        missing_in_pharmacy: 'bg-red-100 text-red-700',
        missing_in_revenue: 'bg-amber-100 text-amber-700',
        value_mismatch: 'bg-amber-100 text-amber-700',
    };
    const STATUS_OPTIONS = ['matched', 'missing_in_state_fund', 'missing_in_pharmacy', 'missing_in_revenue', 'value_mismatch'];
    const REASON_LABELS = {
        disallowed_department: 'دواء under disallowed department',
        patient_not_in_pharmacy: 'Patient not in pharmacy dispensing',
    };
    const REASON_BADGE = {
        disallowed_department: 'bg-red-100 text-red-700',
        patient_not_in_pharmacy: 'bg-orange-100 text-orange-700',
    };

    let _period = '';                 // '' = all periods currently loaded ('normalized' YYYY-MM-01 value)
    let _availablePeriods = [];       // normalized YYYY-MM-01 values, for display/selection
    let _periodRawMap = new Map();    // normalized period -> Set of raw period value(s) actually stored in pharmacy_dispensing_entries
    let _deptNameById = {};           // departments.id -> departments.name_ar, fetched once on load
    let _mainRows = [];
    let _misfiledRows = [];
    let _sfOnlyRows = [];
    let _activeTab = 'main';          // 'main' | 'misfiled' | 'sfonly'
    let _onlyGaps = true;             // Main tab only: hide fully-matched rows by default
    let _filters = {
        nationalId: '', name: '',
        statefundStatus: '', statefundDecreeStatus: '', revenueTotalStatus: '', minGap: '',
        misfiledReason: '',
    }; // applied, not live
    let _page = 1;
    let _pageSize = 50;
    let _loading = false;
    let _crossExcludedCount = 0;
    let _crossExcludedByLinkOrNoteOnly = 0;
    // Source coverage for the currently-loaded period(s): what fraction of main-tab
    // rows actually have a value from each comparator. A source sitting at or near
    // 0% almost always means the source table hasn't been synced for this period yet
    // (see banner in render()) rather than every patient genuinely having no data —
    // added after the 2026-07 export showed State Fund (Raw) at 0/4,461 and State
    // Fund (Decree) at 1,487/4,461, which would otherwise silently read as ~4,400
    // "Missing" findings with no signal that the source itself might be the problem.
    let _coverage = { revenue: null, sfRaw: null, sfDecree: null, total: 0 };
    const LOW_COVERAGE_THRESHOLD = 0.10; // below 10% coverage, flag the source as likely not synced yet

    // ---- Reconciliation business logic (edit these to change matching rules) ----
    const PHARMACY_DEPT_IDS = [2, 13, 15];   // Daycare, Outpatient, Inpatient pharmacies
    const DAYCARE_PHARMACY_DEPT_ID = 2;
    const OUTPATIENT_PHARMACY_DEPT_ID = 13;
    const INPATIENT_PHARMACY_DEPT_ID = 15;
    const DRUG_SERVICE_TYPE = 'دواء';
    // دواء filed under any of these departments is attributed to the Inpatient pharmacy.
    const INPATIENT_CROSS_DEPT_IDS = [3, 4, 6, 7, 9, 14];
    // دواء filed under any of these departments is attributed to the Daycare pharmacy.
    const DAYCARE_CROSS_DEPT_IDS = [8];
    const DISPENSING_NAME_TO_DEPT_ID = {
        'Daycare-Pharmacy': DAYCARE_PHARMACY_DEPT_ID,
        'Outpatient_Pharmacy': OUTPATIENT_PHARMACY_DEPT_ID,
        'Inpatient-Pharmacy': INPATIENT_PHARMACY_DEPT_ID,
    };
    const TOLERANCE_THRESHOLD = 1000;  // above this dispensing value, use the flat tolerance below
    const TOLERANCE_FLAT = 100;        // flat EGP tolerance for dispensing values > TOLERANCE_THRESHOLD
    const TOLERANCE_PERCENT = 0.05;    // 5% tolerance for dispensing values <= TOLERANCE_THRESHOLD

    function round2(x) {
        return Math.round((Number(x) + Number.EPSILON) * 100) / 100;
    }
    function toleranceFor(dispensingValue) {
        const v = Math.abs(Number(dispensingValue) || 0);
        return round2(v > TOLERANCE_THRESHOLD ? TOLERANCE_FLAT : v * TOLERANCE_PERCENT);
    }
    function pad2(n) { return String(n).padStart(2, '0'); }
    function monthRange(period) {
        // period is 'YYYY-MM-DD' (first of month, already normalized)
        const [y, m] = period.split('-').map(Number);
        const start = `${y}-${pad2(m)}-01`;
        let ny = y, nm = m + 1;
        if (nm > 12) { nm = 1; ny += 1; }
        const end = `${ny}-${pad2(nm)}-01`;
        return { start, end };
    }
    function periodOf(dateStr) {
        // Truncate any date/timestamp string to first-of-month 'YYYY-MM-01'
        const s = String(dateStr).slice(0, 10);
        const [y, m] = s.split('-');
        return `${y}-${m}-01`;
    }
    function normalizePeriod(raw) {
        // pharmacy_dispensing_entries.period has a write-time bug: some batches
        // are stored one day before the true month start (e.g. '2026-06-30' for
        // a July upload) — almost certainly a UTC/local timezone shift when the
        // period value was originally computed and written. Adding a day then
        // truncating to month-start is a no-op for already-correct 'YYYY-MM-01'
        // values and fixes the shifted ones (last day of month -> 1st of next).
        const s = String(raw).slice(0, 10);
        const d = new Date(`${s}T12:00:00Z`); // noon UTC avoids DST/rounding edge cases
        d.setUTCDate(d.getUTCDate() + 1);
        return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-01`;
    }
    function deptName(deptId) {
        if (deptId == null) return 'Unknown department';
        return _deptNameById[deptId] || `Department #${deptId}`;
    }

    // ---- Short-lived in-memory cache (egress saver) ----
    // Re-opening the module or flipping back to a period within the TTL reuses
    // what was already downloaded instead of re-pulling thousands of rows.
    // The "تحديث" button (window._reconRefreshFresh) bypasses it.
    const CACHE_TTL_MS = 10 * 60 * 1000;
    const _memo = new Map();
    function memoGet(key) {
        const e = _memo.get(key);
        return e && (Date.now() - e.t) < CACHE_TTL_MS ? e.v : undefined;
    }
    function memoSet(key, v) { _memo.set(key, { t: Date.now(), v }); return v; }

    // ---- Generic paged PostgREST fetch ----
    // IMPORTANT: pages with limit/offset in the URL, NOT a Range header.
    // Requests carrying a Range header come back uncompressed (no gzip),
    // which made every payload ~10x bigger on the wire (egress).
    async function pgFetchAll(table, { select, filters = [], order } = {}) {
        const params = new URLSearchParams();
        if (select) params.set('select', select);
        if (order) params.set('order', order);
        const base = params.toString();
        const extra = filters.length ? filters.join('&') : '';
        const qs = [base, extra].filter(Boolean).join('&');
        const PAGE = 1000;
        let offset = 0, all = [];
        while (true) {
            const url = `${SUPABASE_URL}/rest/v1/${table}?${qs}&limit=${PAGE}&offset=${offset}`;
            const r = await axios.get(url, { headers: headers() });
            const batch = r.data || [];
            all = all.concat(batch);
            if (batch.length < PAGE) break;
            offset += PAGE;
        }
        return all;
    }

    // Patients are looked up again and again (same people every month, and by
    // both id and national_id). Remember every row we've seen, and every
    // national_id/id we asked for that had no match, so we only ask for
    // what is genuinely new.
    const _patientCache = { id: new Map(), national_id: new Map() };
    const _patientMiss  = { id: new Set(), national_id: new Set() };

    // Fetch rows matching column IN (values), batched to keep URLs short.
    // quote=true for text columns (patient_code, national_id), false for numeric ids.
    async function fetchInBatches(table, column, values, select, { quote = false } = {}) {
        const clean = Array.from(new Set(values.filter(v => v !== null && v !== undefined && v !== '')));
        if (!clean.length) return [];

        const isPatients = table === 'patients' && (column === 'id' || column === 'national_id');
        let hits = [], todo = clean;
        if (isPatients) {
            const cache = _patientCache[column], miss = _patientMiss[column];
            todo = [];
            for (const v of clean) {
                const k = String(v);
                if (cache.has(k)) hits.push(cache.get(k));
                else if (!miss.has(k)) todo.push(v);
            }
            if (!todo.length) return hits;
        }

        const BATCH = quote ? 150 : 300;
        let all = [];
        for (let i = 0; i < todo.length; i += BATCH) {
            const chunk = todo.slice(i, i + BATCH);
            const list = chunk.map(v => quote ? `"${String(v).replace(/"/g, '\\"')}"` : String(v)).join(',');
            const rows = await pgFetchAll(table, { select, filters: [`${column}=in.(${list})`] });
            all = all.concat(rows);
        }

        if (isPatients) {
            const cache = _patientCache[column], miss = _patientMiss[column];
            for (const r of all) cache.set(String(r[column]), r);
            for (const v of todo) if (!cache.has(String(v))) miss.add(String(v));
            return hits.concat(all);
        }
        return all;
    }

    async function fetchDepartmentNames() {
        const cached = memoGet('departments');
        if (cached) { _deptNameById = cached; return; }
        const rows = await pgFetchAll('departments', { select: 'id,name_ar' });
        const map = {};
        for (const d of rows) map[d.id] = d.name_ar;
        _deptNameById = memoSet('departments', map);
    }

    // Distinct raw period values from pharmacy_dispensing_entries, newest first.
    // PREFERRED: the tiny view `pharmacy_dispensing_periods` (see
    // supabase_egress_views.sql) -> a few hundred bytes.
    // FALLBACK (view not created yet): "probe" one row at a time, each time
    // asking for the next period below the last one found. A handful of
    // ~300-byte requests instead of downloading the whole table.
    async function fetchDistinctRawPeriods() {
        try {
            const r = await axios.get(
                `${SUPABASE_URL}/rest/v1/pharmacy_dispensing_periods?select=period&order=period.desc&limit=1000`,
                { headers: headers() }
            );
            return (r.data || []).map(x => x.period).filter(p => p != null);
        } catch (e) {
            if (!(e.response && (e.response.status === 404 || e.response.status === 400))) throw e;
        }
        const out = [];
        let upper = null;
        for (let i = 0; i < 120; i++) {
            const url = `${SUPABASE_URL}/rest/v1/pharmacy_dispensing_entries?select=period&period=not.is.null&order=period.desc&limit=1`
                + (upper ? `&period=lt.${encodeURIComponent(upper)}` : '');
            const r = await axios.get(url, { headers: headers() });
            const row = (r.data || [])[0];
            if (!row) break;
            out.push(row.period);
            upper = row.period;
        }
        return out;
    }

    async function fetchAvailablePeriods() {
        // Distinct periods, newest first, pulled from the pharmacy side
        // (the most reliably-populated source at any given time, and the
        // starting point every main-tab row is anchored to).
        let rawPeriods = memoGet('periods');
        if (!rawPeriods) rawPeriods = memoSet('periods', await fetchDistinctRawPeriods());
        _periodRawMap = new Map();
        for (const raw of rawPeriods) {
            if (raw == null) continue;
            const norm = normalizePeriod(raw);
            if (!_periodRawMap.has(norm)) _periodRawMap.set(norm, new Set());
            _periodRawMap.get(norm).add(raw);
        }
        const periods = Array.from(_periodRawMap.keys()).sort((a, b) => b.localeCompare(a)); // 'YYYY-MM-01' sorts correctly as a string
        _availablePeriods = periods;
        if (!_period && periods.length) _period = periods[0];
    }

    // ---- pharmacy side: pharmacy_dispensing_entries -> patient_code mapping -> patients ----
    // Returns a Map keyed `${patient_id}|${period}|${deptIdOrUnmapped}` — still
    // split per pharmacy here; buildMainRows() aggregates it into one row per
    // (patient, period) below.
    async function fetchPharmacyMonthly(period) {
        const filters = [];
        if (period) {
            const rawSet = _periodRawMap.get(period);
            const rawValues = rawSet && rawSet.size ? Array.from(rawSet) : [period];
            filters.push(`period=in.(${rawValues.map(v => encodeURIComponent(v)).join(',')})`);
        }
        const entries = await pgFetchAll('pharmacy_dispensing_entries', {
            select: 'patient_code,period,total_value,dispensing_pharmacy,is_dispensed_from_2_pharmacies',
            filters,
        });
        const map = new Map();
        if (!entries.length) return map;

        const codes = entries.map(e => String(e.patient_code));
        const mappingRows = await fetchInBatches('pharmacy_patient_code_mapping', 'patient_code', codes, 'patient_code,patient_id', { quote: true });
        const codeToPatientId = new Map(mappingRows.map(m => [String(m.patient_code), m.patient_id]));

        const patientIds = mappingRows.map(m => m.patient_id);
        const patients = await fetchInBatches('patients', 'id', patientIds, 'id,national_id,name', { quote: false });
        const patientById = new Map(patients.map(p => [p.id, p]));

        for (const e of entries) {
            const patientId = codeToPatientId.get(String(e.patient_code));
            if (patientId == null) continue; // unmapped patient_code — can't attribute to a patient
            const normPeriod = normalizePeriod(e.period);
            const rawName = String(e.dispensing_pharmacy || '').trim();
            const deptId = DISPENSING_NAME_TO_DEPT_ID[rawName] ?? `unmapped:${rawName || 'blank'}`;
            const key = `${patientId}|${normPeriod}|${deptId}`;
            let row = map.get(key);
            if (!row) {
                const p = patientById.get(patientId) || {};
                row = {
                    patient_id: patientId, national_id: p.national_id ?? null, name: p.name ?? null,
                    period: normPeriod, pharmacy_dept_id: deptId, dispensing_pharmacy_name: rawName || null,
                    pharmacy_value: 0, flagged_2_pharmacies: false,
                };
                map.set(key, row);
            }
            row.pharmacy_value += Number(e.total_value) || 0;
            if (e.is_dispensed_from_2_pharmacies) row.flagged_2_pharmacies = true;
        }
        return map;
    }

    // ---- state fund side, SOURCE 1: state_fund_dispensing_raw joined to patients by national_id ----
    async function fetchStateFundMonthly(period) {
        const filters = ['is_current=eq.true'];
        if (period) {
            const { start, end } = monthRange(period);
            filters.push(`dispensing_date=gte.${start}`, `dispensing_date=lt.${end}`);
        }
        const rows = await pgFetchAll('state_fund_dispensing_raw', {
            select: 'id_number,sheet_type,dispensing_date,quantity,unit_price',
            filters,
        });
        const map = new Map();
        if (!rows.length) return map;

        const idNumbers = rows.map(r => String(r.id_number));
        const patients = await fetchInBatches('patients', 'national_id', idNumbers, 'id,national_id,name', { quote: true });
        const patientByNationalId = new Map(patients.map(p => [String(p.national_id), p]));

        for (const r of rows) {
            const p = patientByNationalId.get(String(r.id_number));
            if (!p) continue; // id_number with no matching patient record
            const period_ = periodOf(r.dispensing_date);
            const key = `${p.id}|${period_}`;
            let row = map.get(key);
            if (!row) {
                row = {
                    patient_id: p.id, national_id: p.national_id, name: p.name, period: period_,
                    state_fund_value: 0, state_fund_value_submitted: 0, state_fund_value_pending: 0,
                };
                map.set(key, row);
            }
            const lineValue = (Number(r.quantity) || 0) * (Number(r.unit_price) || 0);
            row.state_fund_value += lineValue;
            if (r.sheet_type === 'submitted') row.state_fund_value_submitted += lineValue;
            if (r.sheet_type === 'pending_billing') row.state_fund_value_pending += lineValue;
        }
        return map;
    }

    // ---- state fund side, SOURCE 2: decree_dispensed_items ----
    // A second, independently-maintained state-fund dispensing source (kept
    // current from the state-fund queue data daily by a separate module).
    // unique_item_name IS NULL means the row didn't match anything in the
    // item-name mapping table, i.e. it's not a recognized medication line —
    // excluded. id_number is raw national-ID text (like source 1), so it's
    // correlated to patient_id via patients.national_id here. Value per
    // line = quantity * price.
    async function fetchStateFundDecreeMonthly(period) {
        const filters = ['unique_item_name=not.is.null'];
        if (period) {
            const { start, end } = monthRange(period);
            filters.push(`dispensing_date=gte.${start}`, `dispensing_date=lt.${end}`);
        }
        const rows = await pgFetchAll('decree_dispensed_items', {
            select: 'id_number,unique_item_name,dispensing_date,quantity,price',
            filters,
        });
        const map = new Map();
        if (!rows.length) return map;

        const idNumbers = rows.map(r => String(r.id_number));
        const patients = await fetchInBatches('patients', 'national_id', idNumbers, 'id,national_id,name', { quote: true });
        const patientByNationalId = new Map(patients.map(p => [String(p.national_id), p]));

        let unmatchedIdCount = 0;
        for (const r of rows) {
            const p = patientByNationalId.get(String(r.id_number));
            if (!p) { unmatchedIdCount++; continue; } // id_number with no matching patient record
            const period_ = periodOf(r.dispensing_date);
            const key = `${p.id}|${period_}`;
            let row = map.get(key);
            if (!row) {
                row = { patient_id: p.id, national_id: p.national_id, name: p.name, period: period_, state_fund_value_decree: 0 };
                map.set(key, row);
            }
            row.state_fund_value_decree += (Number(r.quantity) || 0) * (Number(r.price) || 0);
        }
        if (unmatchedIdCount) {
            console.log(`[dispensing-reconciliation] ${unmatchedIdCount} decree_dispensed_items row(s) had an id_number with no matching patients.national_id — excluded from the decree-based state fund total.`);
        }
        return map;
    }

    // ---- revenue side: revenue_entries, attributed via the DETERMINISTIC department-based rule (see file header) ----
    // Returns { byPatientPeriod, errorEntries, crossExcludedCount, crossExcludedByLinkOrNoteOnly }.
    async function fetchRevenueMonthly(period) {
        const filters = [];
        if (period) {
            const { start, end } = monthRange(period);
            filters.push(`revenue_date=gte.${start}`, `revenue_date=lt.${end}`);
        }
        const entries = await pgFetchAll('revenue_entries', {
            select: 'patient_id,revenue_date,total_value,is_refunded,department_id,sub_department_id,service_type,notes,linked_entry_id',
            filters,
        });

        const patientIds = Array.from(new Set(entries.map(e => e.patient_id).filter(id => id != null)));
        const patients = await fetchInBatches('patients', 'id', patientIds, 'id,national_id,name', { quote: false });
        const patientById = new Map(patients.map(p => [p.id, p]));

        const byPatientPeriod = new Map();
        const errorEntries = [];
        let crossExcludedCount = 0, crossExcludedByLinkOrNoteOnly = 0;

        function getRow(patientId, period_) {
            const key = `${patientId}|${period_}`;
            let row = byPatientPeriod.get(key);
            if (!row) {
                const p = patientById.get(patientId) || {};
                row = {
                    patient_id: patientId, national_id: p.national_id ?? null, name: p.name ?? null, period: period_,
                    direct: { [INPATIENT_PHARMACY_DEPT_ID]: 0, [OUTPATIENT_PHARMACY_DEPT_ID]: 0, [DAYCARE_PHARMACY_DEPT_ID]: 0 },
                    spliced: { [INPATIENT_PHARMACY_DEPT_ID]: 0, [DAYCARE_PHARMACY_DEPT_ID]: 0 },
                    total: 0,
                };
                byPatientPeriod.set(key, row);
            }
            return row;
        }

        for (const e of entries) {
            if (e.is_refunded === true) continue; // COALESCE(is_refunded,false)=false -> keep false/null, drop true

            // Cross-tracking pseudo-revenue exclusion — three independent signals, any one excludes.
            const isCrossByDept = e.department_id !== e.sub_department_id;
            const isCrossByLink = e.linked_entry_id != null;
            const isCrossByNote = typeof e.notes === 'string' && e.notes.includes('تتبع متقاطع');
            if (isCrossByDept || isCrossByLink || isCrossByNote) {
                crossExcludedCount++;
                if (!isCrossByDept && (isCrossByLink || isCrossByNote)) crossExcludedByLinkOrNoteOnly++;
                continue;
            }
            if (e.patient_id == null) continue;

            const period_ = periodOf(e.revenue_date);
            const value = Number(e.total_value) || 0;

            if (PHARMACY_DEPT_IDS.includes(e.department_id)) {
                // (a) direct entry at one of the three pharmacies
                const row = getRow(e.patient_id, period_);
                row.direct[e.department_id] += value;
                row.total = round2(row.total + value);
                continue;
            }

            if (e.service_type === DRUG_SERVICE_TYPE) {
                if (INPATIENT_CROSS_DEPT_IDS.includes(e.department_id)) {
                    // (b) دواء filed under an inpatient cross-department -> Inpatient pharmacy
                    const row = getRow(e.patient_id, period_);
                    row.spliced[INPATIENT_PHARMACY_DEPT_ID] += value;
                    row.total = round2(row.total + value);
                } else if (DAYCARE_CROSS_DEPT_IDS.includes(e.department_id)) {
                    // (c) دواء filed under the daycare cross-department -> Daycare pharmacy
                    const row = getRow(e.patient_id, period_);
                    row.spliced[DAYCARE_PHARMACY_DEPT_ID] += value;
                    row.total = round2(row.total + value);
                } else {
                    // (d) دواء filed under a disallowed department -> error, excluded from all totals
                    const p = patientById.get(e.patient_id) || {};
                    errorEntries.push({
                        patient_id: e.patient_id, national_id: p.national_id ?? null, name: p.name ?? null,
                        period: period_, reason: 'disallowed_department',
                        detail: `Filed under "${deptName(e.department_id)}"`,
                        value: round2(value), revenue_date: e.revenue_date,
                    });
                }
            }
            // (e) else: not a pharmacy dept and not دواء -> irrelevant to dispensing reconciliation, ignore
        }

        if (crossExcludedCount) {
            console.log(`[dispensing-reconciliation] excluded ${crossExcludedCount} cross-department tracking row(s) from revenue totals` +
                (crossExcludedByLinkOrNoteOnly ? ` (${crossExcludedByLinkOrNoteOnly} of those caught only via linked_entry_id/notes, not department_id — worth a look at the source data)` : ''));
        }
        return { byPatientPeriod, errorEntries, crossExcludedCount, crossExcludedByLinkOrNoteOnly };
    }

    // A row is "present" at a pharmacy if it has at least one dispensing entry there (even value 0);
    // null means no entry at all. Revenue equivalent: null only when the patient has zero revenue rows
    // that period; 0 means revenue rows exist but none landed on this specific pharmacy.
    function pharmacyRevenueStatus(phVal, revVal) {
        const hasPh = phVal != null;
        const hasRev = revVal != null && revVal !== 0;
        if (!hasPh && !hasRev) return null;
        if (hasPh && !hasRev) return 'missing_in_revenue';
        if (!hasPh && hasRev) return 'missing_in_pharmacy';
        const tol = toleranceFor(phVal);
        return Math.abs(round2(phVal - revVal)) <= tol ? 'matched' : 'value_mismatch';
    }

    // ---- MAIN TAB: one row per (patient, period), starting point = pharmacy dispensing ----
    function buildMainRows(phMap, revResult, sfMap, sfDecreeMap) {
        const byPP = new Map();
        for (const row of phMap.values()) {
            const ppKey = `${row.patient_id}|${row.period}`;
            let agg = byPP.get(ppKey);
            if (!agg) {
                agg = {
                    patient_id: row.patient_id, national_id: row.national_id, name: row.name, period: row.period,
                    pharmacy: { [INPATIENT_PHARMACY_DEPT_ID]: null, [OUTPATIENT_PHARMACY_DEPT_ID]: null, [DAYCARE_PHARMACY_DEPT_ID]: null },
                    unmapped: [], flagged_2_pharmacies: false,
                };
                byPP.set(ppKey, agg);
            }
            if (typeof row.pharmacy_dept_id === 'number' && PHARMACY_DEPT_IDS.includes(row.pharmacy_dept_id)) {
                agg.pharmacy[row.pharmacy_dept_id] = (agg.pharmacy[row.pharmacy_dept_id] || 0) + row.pharmacy_value;
            } else {
                agg.unmapped.push({ label: row.dispensing_pharmacy_name || String(row.pharmacy_dept_id), value: row.pharmacy_value });
            }
            if (row.flagged_2_pharmacies) agg.flagged_2_pharmacies = true;
        }

        const rows = [];
        for (const agg of byPP.values()) {
            const ppKey = `${agg.patient_id}|${agg.period}`;
            const rv = revResult.byPatientPeriod.get(ppKey);
            const sf = sfMap.get(ppKey);
            const sfd = sfDecreeMap.get(ppKey);

            const phInpatient = agg.pharmacy[INPATIENT_PHARMACY_DEPT_ID];
            const phOutpatient = agg.pharmacy[OUTPATIENT_PHARMACY_DEPT_ID];
            const phDaycare = agg.pharmacy[DAYCARE_PHARMACY_DEPT_ID];
            const phUnmapped = agg.unmapped.reduce((s, u) => s + (Number(u.value) || 0), 0);
            const pharmacyTotal = round2((phInpatient || 0) + (phOutpatient || 0) + (phDaycare || 0) + phUnmapped);

            const revInpatient = rv ? round2(rv.direct[INPATIENT_PHARMACY_DEPT_ID] + rv.spliced[INPATIENT_PHARMACY_DEPT_ID]) : null;
            const revOutpatient = rv ? round2(rv.direct[OUTPATIENT_PHARMACY_DEPT_ID]) : null;
            const revDaycare = rv ? round2(rv.direct[DAYCARE_PHARMACY_DEPT_ID] + rv.spliced[DAYCARE_PHARMACY_DEPT_ID]) : null;
            const revSplicedTotal = rv ? round2(rv.spliced[INPATIENT_PHARMACY_DEPT_ID] + rv.spliced[DAYCARE_PHARMACY_DEPT_ID]) : null;
            const revTotal = rv ? round2(rv.total) : null;

            const status_inpatient = pharmacyRevenueStatus(phInpatient, revInpatient);
            const status_outpatient = pharmacyRevenueStatus(phOutpatient, revOutpatient);
            const status_daycare = pharmacyRevenueStatus(phDaycare, revDaycare);

            const gap_revenue_total = round2(pharmacyTotal - (revTotal ?? 0));
            let status_revenue_total, ignored_revenue_total = null;
            if (revTotal == null) status_revenue_total = 'missing_in_revenue';
            else {
                const tol = toleranceFor(pharmacyTotal);
                if (Math.abs(gap_revenue_total) <= tol) { status_revenue_total = 'matched'; if (gap_revenue_total !== 0) ignored_revenue_total = gap_revenue_total; }
                else status_revenue_total = 'value_mismatch';
            }

            const sfVal = sf ? sf.state_fund_value : null;
            const gap_statefund = round2(pharmacyTotal - (sfVal ?? 0));
            let status_statefund, ignored_statefund = null;
            if (sfVal == null) status_statefund = 'missing_in_state_fund';
            else {
                const tol = toleranceFor(pharmacyTotal);
                if (Math.abs(gap_statefund) <= tol) { status_statefund = 'matched'; if (gap_statefund !== 0) ignored_statefund = gap_statefund; }
                else status_statefund = 'value_mismatch';
            }

            const sfdVal = sfd ? sfd.state_fund_value_decree : null;
            const gap_statefund_decree = round2(pharmacyTotal - (sfdVal ?? 0));
            let status_statefund_decree, ignored_statefund_decree = null;
            if (sfdVal == null) status_statefund_decree = 'missing_in_state_fund';
            else {
                const tol = toleranceFor(pharmacyTotal);
                if (Math.abs(gap_statefund_decree) <= tol) { status_statefund_decree = 'matched'; if (gap_statefund_decree !== 0) ignored_statefund_decree = gap_statefund_decree; }
                else status_statefund_decree = 'value_mismatch';
            }

            rows.push({
                patient_id: agg.patient_id, national_id: agg.national_id, name: agg.name, period: agg.period,
                pharmacy_inpatient: phInpatient, pharmacy_outpatient: phOutpatient, pharmacy_daycare: phDaycare,
                pharmacy_unmapped: agg.unmapped.length ? agg.unmapped : null, pharmacy_total: pharmacyTotal,
                flagged_2_pharmacies: agg.flagged_2_pharmacies,
                revenue_inpatient: revInpatient, revenue_outpatient: revOutpatient, revenue_daycare: revDaycare,
                revenue_spliced_total: revSplicedTotal, revenue_total: revTotal,
                status_inpatient, status_outpatient, status_daycare,
                gap_revenue_total, status_revenue_total, ignored_revenue_total,
                state_fund_value: sfVal, gap_statefund, status_statefund, ignored_statefund,
                state_fund_value_decree: sfdVal, gap_statefund_decree, status_statefund_decree, ignored_statefund_decree,
                // Priority score for triage — deliberately based on the revenue-total gap
                // ONLY, not blended with the state-fund gaps. The two state-fund sources
                // are frequently partial/unsynced for the current period (see _coverage),
                // so mixing them into one score would just reward whichever source happens
                // to have the worst coverage that day. Revenue-total is the one comparator
                // that's internal to the hospital's own records and consistently complete.
                priority_score: Math.abs(gap_revenue_total),
            });
        }
        // Sort by priority (largest pharmacy-vs-revenue gap first) so the rows most
        // worth a human's attention lead the sheet; ties fall back to pharmacy value.
        rows.sort((a, b) => (b.priority_score - a.priority_score) || ((b.pharmacy_total || 0) - (a.pharmacy_total || 0)));
        return rows;
    }

    // ---- Source coverage diagnostic: what fraction of main rows have a value from
    // each comparator. Called after buildMainRows() so _mainRows.length is the
    // denominator every tab and export should reason about. ----
    function computeCoverage(mainRows) {
        const total = mainRows.length;
        if (!total) return { revenue: null, sfRaw: null, sfDecree: null, total: 0 };
        const withRevenue = mainRows.filter(r => r.revenue_total != null).length;
        const withSfRaw = mainRows.filter(r => r.state_fund_value != null).length;
        const withSfDecree = mainRows.filter(r => r.state_fund_value_decree != null).length;
        return {
            revenue: withRevenue / total,
            sfRaw: withSfRaw / total,
            sfDecree: withSfDecree / total,
            total,
        };
    }

    // ---- MISFILED / ERRORS TAB: everything that can't go on the main sheet ----
    function buildMisfiledRows(phMap, revResult) {
        const phPPSet = new Set();
        for (const row of phMap.values()) phPPSet.add(`${row.patient_id}|${row.period}`);

        const rows = [];
        for (const err of revResult.errorEntries) rows.push({ ...err });

        for (const rv of revResult.byPatientPeriod.values()) {
            const ppKey = `${rv.patient_id}|${rv.period}`;
            if (phPPSet.has(ppKey)) continue; // patient IS in pharmacy dispensing — belongs on the main sheet instead
            const buckets = [
                { detail: `Direct — ${deptName(INPATIENT_PHARMACY_DEPT_ID)}`, value: rv.direct[INPATIENT_PHARMACY_DEPT_ID] },
                { detail: `Direct — ${deptName(OUTPATIENT_PHARMACY_DEPT_ID)}`, value: rv.direct[OUTPATIENT_PHARMACY_DEPT_ID] },
                { detail: `Direct — ${deptName(DAYCARE_PHARMACY_DEPT_ID)}`, value: rv.direct[DAYCARE_PHARMACY_DEPT_ID] },
                { detail: `Spliced (دواء) — ${deptName(INPATIENT_PHARMACY_DEPT_ID)}`, value: rv.spliced[INPATIENT_PHARMACY_DEPT_ID] },
                { detail: `Spliced (دواء) — ${deptName(DAYCARE_PHARMACY_DEPT_ID)}`, value: rv.spliced[DAYCARE_PHARMACY_DEPT_ID] },
            ];
            for (const b of buckets) {
                if (!b.value) continue;
                rows.push({
                    patient_id: rv.patient_id, national_id: rv.national_id, name: rv.name, period: rv.period,
                    reason: 'patient_not_in_pharmacy', detail: b.detail, value: round2(b.value), revenue_date: null,
                });
            }
        }
        rows.sort((a, b) => (b.value || 0) - (a.value || 0));
        return rows;
    }

    // ---- STATE FUND ONLY TAB: state-fund data with no pharmacy dispensing that month ----
    function buildStateFundOnlyRows(phMap, sfMap, sfDecreeMap) {
        const phPPSet = new Set();
        for (const row of phMap.values()) phPPSet.add(`${row.patient_id}|${row.period}`);

        const rows = [];
        const seen = new Set();
        for (const sf of sfMap.values()) {
            const ppKey = `${sf.patient_id}|${sf.period}`;
            if (phPPSet.has(ppKey)) continue;
            seen.add(ppKey);
            const sfd = sfDecreeMap.get(ppKey);
            rows.push({
                patient_id: sf.patient_id, national_id: sf.national_id, name: sf.name, period: sf.period,
                state_fund_value: sf.state_fund_value, state_fund_value_decree: sfd ? sfd.state_fund_value_decree : null,
            });
        }
        for (const sfd of sfDecreeMap.values()) {
            const ppKey = `${sfd.patient_id}|${sfd.period}`;
            if (phPPSet.has(ppKey) || seen.has(ppKey)) continue;
            rows.push({
                patient_id: sfd.patient_id, national_id: sfd.national_id, name: sfd.name, period: sfd.period,
                state_fund_value: null, state_fund_value_decree: sfd.state_fund_value_decree,
            });
        }
        rows.sort((a, b) => ((b.state_fund_value || 0) + (b.state_fund_value_decree || 0)) - ((a.state_fund_value || 0) + (a.state_fund_value_decree || 0)));
        return rows;
    }

    async function fetchReconciliation() {
        const period = _period || null;
        const cacheKey = `recon:${period}`;
        const snap = memoGet(cacheKey);
        if (snap) {
            ({ _mainRows, _misfiledRows, _sfOnlyRows, _crossExcludedCount, _crossExcludedByLinkOrNoteOnly, _coverage } = snap);
            return;
        }
        const [phMap, sfMap, revResult, sfDecreeMap] = await Promise.all([
            fetchPharmacyMonthly(period),
            fetchStateFundMonthly(period),
            fetchRevenueMonthly(period),
            fetchStateFundDecreeMonthly(period),
        ]);
        _mainRows = buildMainRows(phMap, revResult, sfMap, sfDecreeMap);
        _misfiledRows = buildMisfiledRows(phMap, revResult);
        _sfOnlyRows = buildStateFundOnlyRows(phMap, sfMap, sfDecreeMap);
        _crossExcludedCount = revResult.crossExcludedCount || 0;
        _crossExcludedByLinkOrNoteOnly = revResult.crossExcludedByLinkOrNoteOnly || 0;
        _coverage = computeCoverage(_mainRows);
        memoSet(cacheKey, { _mainRows, _misfiledRows, _sfOnlyRows, _crossExcludedCount, _crossExcludedByLinkOrNoteOnly, _coverage });
    }

    // Manual "reload from the database" — drops every cached snapshot first.
    window._reconRefreshFresh = async function () {
        _memo.clear();
        _patientCache.id.clear(); _patientCache.national_id.clear();
        _patientMiss.id.clear(); _patientMiss.national_id.clear();
        _loading = true; render();
        try {
            await Promise.all([fetchDepartmentNames(), fetchAvailablePeriods()]);
            await fetchReconciliation();
        } finally { _loading = false; render(); }
    };

    // ---- Main tab: filtering + summary ----
    function getFilteredMainRows() {
        let rows = _mainRows;
        const { nationalId, name, statefundStatus, statefundDecreeStatus, revenueTotalStatus, minGap } = _filters;
        if (nationalId) { const q = nationalId.trim().toLowerCase(); rows = rows.filter(r => String(r.national_id || '').toLowerCase().includes(q)); }
        if (name) { const q = name.trim().toLowerCase(); rows = rows.filter(r => String(r.name || '').toLowerCase().includes(q)); }
        if (statefundStatus) rows = rows.filter(r => r.status_statefund === statefundStatus);
        if (statefundDecreeStatus) rows = rows.filter(r => r.status_statefund_decree === statefundDecreeStatus);
        if (revenueTotalStatus) rows = rows.filter(r => r.status_revenue_total === revenueTotalStatus);
        if (minGap !== '' && !isNaN(Number(minGap))) {
            const threshold = Number(minGap);
            rows = rows.filter(r =>
                Math.abs(Number(r.gap_revenue_total) || 0) >= threshold ||
                Math.abs(Number(r.gap_statefund) || 0) >= threshold ||
                Math.abs(Number(r.gap_statefund_decree) || 0) >= threshold
            );
        }
        if (_onlyGaps) {
            rows = rows.filter(r =>
                r.status_revenue_total !== 'matched' ||
                r.status_statefund !== 'matched' ||
                r.status_statefund_decree !== 'matched' ||
                [r.status_inpatient, r.status_outpatient, r.status_daycare].some(s => s && s !== 'matched')
            );
        }
        return rows;
    }

    function computeMainSummary(rows) {
        const s = {
            totalRows: rows.length, matched: 0,
            missingInStateFund: 0, missingInStateFundDecree: 0,
            missingInRevenueTotal: 0, valueMismatchTotal: 0,
            valueMismatchStatefund: 0, valueMismatchStatefundDecree: 0,
            totalGapRevenueTotal: 0, totalGapStateFund: 0, totalGapStateFundDecree: 0,
        };
        rows.forEach(r => {
            if (r.status_statefund === 'missing_in_state_fund') s.missingInStateFund++;
            if (r.status_statefund_decree === 'missing_in_state_fund') s.missingInStateFundDecree++;
            if (r.status_revenue_total === 'missing_in_revenue') s.missingInRevenueTotal++;
            if (r.status_revenue_total === 'value_mismatch') s.valueMismatchTotal++;
            if (r.status_statefund === 'value_mismatch') s.valueMismatchStatefund++;
            if (r.status_statefund_decree === 'value_mismatch') s.valueMismatchStatefundDecree++;
            if (r.status_revenue_total === 'matched' && r.status_statefund === 'matched' && r.status_statefund_decree === 'matched') s.matched++;
            s.totalGapRevenueTotal += Math.abs(Number(r.gap_revenue_total) || 0);
            s.totalGapStateFund += Math.abs(Number(r.gap_statefund) || 0);
            s.totalGapStateFundDecree += Math.abs(Number(r.gap_statefund_decree) || 0);
        });
        return s;
    }

    // ---- Misfiled tab: filtering + summary ----
    function getFilteredMisfiledRows() {
        let rows = _misfiledRows;
        const { nationalId, name, misfiledReason } = _filters;
        if (nationalId) { const q = nationalId.trim().toLowerCase(); rows = rows.filter(r => String(r.national_id || '').toLowerCase().includes(q)); }
        if (name) { const q = name.trim().toLowerCase(); rows = rows.filter(r => String(r.name || '').toLowerCase().includes(q)); }
        if (misfiledReason) rows = rows.filter(r => r.reason === misfiledReason);
        return rows;
    }
    function computeMisfiledSummary(rows) {
        const s = { totalRows: rows.length, disallowedDept: 0, notInPharmacy: 0, totalValue: 0 };
        rows.forEach(r => {
            if (r.reason === 'disallowed_department') s.disallowedDept++;
            if (r.reason === 'patient_not_in_pharmacy') s.notInPharmacy++;
            s.totalValue += Number(r.value) || 0;
        });
        return s;
    }

    // ---- State-fund-only tab: filtering + summary ----
    function getFilteredSfOnlyRows() {
        let rows = _sfOnlyRows;
        const { nationalId, name } = _filters;
        if (nationalId) { const q = nationalId.trim().toLowerCase(); rows = rows.filter(r => String(r.national_id || '').toLowerCase().includes(q)); }
        if (name) { const q = name.trim().toLowerCase(); rows = rows.filter(r => String(r.name || '').toLowerCase().includes(q)); }
        return rows;
    }
    function computeSfOnlySummary(rows) {
        const s = { totalRows: rows.length, totalRaw: 0, totalDecree: 0 };
        rows.forEach(r => { s.totalRaw += Number(r.state_fund_value) || 0; s.totalDecree += Number(r.state_fund_value_decree) || 0; });
        return s;
    }

    function paginate(rows, page, pageSize) {
        const total = rows.length;
        const totalPages = Math.max(1, Math.ceil(total / pageSize));
        const safePage = Math.min(Math.max(1, page), totalPages);
        const start = (safePage - 1) * pageSize;
        return { pageRows: rows.slice(start, start + pageSize), total, totalPages, safePage, start };
    }

    function renderPager(safePage, totalPages, gotoFnName) {
        if (totalPages <= 1) return '';
        const pages = new Set([1, totalPages, safePage, safePage - 1, safePage + 1]);
        const nums = Array.from(pages).filter(p => p >= 1 && p <= totalPages).sort((a, b) => a - b);
        let html = '';
        let prev = 0;
        nums.forEach(p => {
            if (prev && p - prev > 1) html += `<span class="px-1.5 text-gray-300">…</span>`;
            html += `<button onclick="window.${gotoFnName}(${p})"
                        class="min-w-[28px] h-7 px-1.5 rounded-md text-xs transition-colors ${p === safePage ? 'bg-purple-600 text-white font-semibold' : 'bg-white border border-gray-200 text-gray-600 hover:bg-gray-50'}">${p}</button>`;
            prev = p;
        });
        return `
            <div class="flex items-center gap-1">
                <button onclick="window.${gotoFnName}(${Math.max(1, safePage - 1)})" ${safePage === 1 ? 'disabled' : ''}
                        class="h-7 w-7 rounded-md border border-gray-200 text-gray-500 hover:bg-gray-50 disabled:opacity-30 disabled:cursor-not-allowed flex items-center justify-center">
                    <i class="ri-arrow-right-s-line"></i>
                </button>
                ${html}
                <button onclick="window.${gotoFnName}(${Math.min(totalPages, safePage + 1)})" ${safePage === totalPages ? 'disabled' : ''}
                        class="h-7 w-7 rounded-md border border-gray-200 text-gray-500 hover:bg-gray-50 disabled:opacity-30 disabled:cursor-not-allowed flex items-center justify-center">
                    <i class="ri-arrow-left-s-line"></i>
                </button>
            </div>`;
    }

    window._reconSetPeriod = async function (p) { _period = p; _page = 1; await refresh(); };
    window._reconToggleOnlyGaps = function () { _onlyGaps = !_onlyGaps; _page = 1; render(); };
    window._reconSetTab = function (tab) { _activeTab = tab; _page = 1; render(); };

    window._reconApplyFilters = function () {
        const nid = document.getElementById('reconNationalIdSearch');
        const name = document.getElementById('reconNameSearch');
        const sfStatus = document.getElementById('reconStateFundStatusSelect');
        const sfDecreeStatus = document.getElementById('reconStateFundDecreeStatusSelect');
        const revTotalStatus = document.getElementById('reconRevenueTotalStatusSelect');
        const minGap = document.getElementById('reconMinGapInput');
        const misfiledReason = document.getElementById('reconMisfiledReasonSelect');
        _filters = {
            nationalId: nid ? nid.value.trim() : '',
            name: name ? name.value.trim() : '',
            statefundStatus: sfStatus ? sfStatus.value : '',
            statefundDecreeStatus: sfDecreeStatus ? sfDecreeStatus.value : '',
            revenueTotalStatus: revTotalStatus ? revTotalStatus.value : '',
            minGap: minGap ? minGap.value.trim() : '',
            misfiledReason: misfiledReason ? misfiledReason.value : '',
        };
        _page = 1;
        render();
    };
    window._reconSearchKeydown = function (ev) {
        if (ev.key === 'Enter') window._reconApplyFilters();
    };
    window._reconClearFilters = function () {
        _filters = { nationalId: '', name: '', statefundStatus: '', statefundDecreeStatus: '', revenueTotalStatus: '', minGap: '', misfiledReason: '' };
        _page = 1;
        render();
    };

    window._reconSetPageSize = function (v) { _pageSize = Number(v) || 50; _page = 1; render(); };
    window._reconGoToPage = function (p) { _page = p; render(); };

    // ---- Export ----
    function numOrNull(v) { return v == null ? null : Number(v); }

    function styleNumericColumns(ws, numericHeaders, allHeaders) {
        if (!ws['!ref']) return;
        const range = XLSX.utils.decode_range(ws['!ref']);
        const colIndexes = numericHeaders.map(h => allHeaders.indexOf(h)).filter(i => i >= 0);
        for (let R = range.s.r + 1; R <= range.e.r; R++) { // skip header row
            for (const C of colIndexes) {
                const addr = XLSX.utils.encode_cell({ r: R, c: C });
                const cell = ws[addr];
                if (cell && typeof cell.v === 'number') cell.z = '#,##0.00';
            }
        }
    }

    // Fill/font colors matching the on-screen STATUS_BADGE palette, applied per-cell
    // so a reviewer scanning the sheet by eye sees the same red/amber/emerald signal
    // they'd see in the app, without opening a status column and reading text.
    // NOTE: cell-level style writing (`cell.s`) requires a SheetJS build with
    // `cellStyles: true` support (the full 'xlsx' package does; some slimmed CDN
    // builds don't). If colors don't show up in the downloaded file, swap in a
    // style-capable build or ExcelJS — the column layout/values are unaffected either way.
    const STATUS_FILL = {
        matched: { fgColor: { rgb: 'D1FAE5' }, font: '065F46' },
        value_mismatch: { fgColor: { rgb: 'FEF3C7' }, font: '92400E' },
        missing_in_revenue: { fgColor: { rgb: 'FEE2E2' }, font: '991B1B' },
        missing_in_state_fund: { fgColor: { rgb: 'FEE2E2' }, font: '991B1B' },
        missing_in_pharmacy: { fgColor: { rgb: 'FEE2E2' }, font: '991B1B' },
    };
    function styleStatusColumns(ws, statusColumnMap, allHeaders) {
        if (!ws['!ref']) return;
        const range = XLSX.utils.decode_range(ws['!ref']);
        for (const [header, statusKeyOf] of Object.entries(statusColumnMap)) {
            const C = allHeaders.indexOf(header);
            if (C < 0) continue;
            for (let R = range.s.r + 1; R <= range.e.r; R++) {
                const addr = XLSX.utils.encode_cell({ r: R, c: C });
                const cell = ws[addr];
                if (!cell) continue;
                const key = statusKeyOf(R - range.s.r - 1);
                const style = STATUS_FILL[key];
                if (style) {
                    cell.s = { fill: { patternType: 'solid', fgColor: style.fgColor }, font: { color: { rgb: style.font } } };
                }
            }
        }
    }
    function headerStyle(ws, headers) {
        if (!ws['!ref']) return;
        for (let c = 0; c < headers.length; c++) {
            const addr = XLSX.utils.encode_cell({ r: 0, c });
            const cell = ws[addr];
            if (cell) cell.s = { fill: { patternType: 'solid', fgColor: { rgb: '4C1D95' } }, font: { bold: true, color: { rgb: 'FFFFFF' } } };
        }
    }

    // Small "Summary" sheet prepended to the main-tab export: the same coverage/status
    // counters the UI banner shows, so a reviewer opening the .xlsx cold (no app
    // context) still sees the data-completeness caveat before reading 4,000+ rows.
    function buildSummarySheetData(rows) {
        const cov = computeCoverage(rows);
        const countBy = (key) => {
            const c = {};
            for (const r of rows) { const v = r[key] || 'null'; c[v] = (c[v] || 0) + 1; }
            return c;
        };
        const revCounts = countBy('status_revenue_total');
        const sfCounts = countBy('status_statefund');
        const sfdCounts = countBy('status_statefund_decree');
        const aoa = [
            ['Dispensing Reconciliation — Export Summary'],
            [`Period: ${_period || 'all loaded periods'}`, `Generated: ${new Date().toISOString().slice(0, 19).replace('T', ' ')}`],
            [],
            ['Rows in this export', rows.length],
            [],
            ['Source coverage (rows with a value from this source ÷ total rows)'],
            ['Revenue', pct(cov.revenue)],
            ['State Fund (Raw)', pct(cov.sfRaw)],
            ['State Fund (Decree)', pct(cov.sfDecree)],
        ];
        if ((cov.sfRaw != null && cov.sfRaw < LOW_COVERAGE_THRESHOLD) || (cov.sfDecree != null && cov.sfDecree < LOW_COVERAGE_THRESHOLD)) {
            aoa.push([], ['⚠ Low coverage on one or more state-fund sources — "Missing" verdicts there may reflect an unsynced source table for this period, not a real gap. Verify the source load before acting on those rows.']);
        }
        aoa.push(
            [],
            ['Status (Revenue Total) breakdown'],
            ...Object.entries(revCounts).map(([k, v]) => [STATUS_LABELS[k] || k, v]),
            [],
            ['Status (SF Raw) breakdown'],
            ...Object.entries(sfCounts).map(([k, v]) => [STATUS_LABELS[k] || k, v]),
            [],
            ['Status (SF Decree) breakdown'],
            ...Object.entries(sfdCounts).map(([k, v]) => [STATUS_LABELS[k] || k, v]),
        );
        return aoa;
    }

    function exportGeneric(rows, mapFn, headers, numericHeaders, filename, sheetName, opts = {}) {
        if (!rows.length) { if (window.showToast) window.showToast('No matching rows to export', 'error'); return; }
        const data = rows.map(mapFn);
        const ws = XLSX.utils.json_to_sheet(data, { header: headers });
        styleNumericColumns(ws, numericHeaders, headers);
        try {
            headerStyle(ws, headers);
            if (opts.statusColumnMap) styleStatusColumns(ws, opts.statusColumnMap, headers);
            ws['!autofilter'] = { ref: ws['!ref'] };
            ws['!cols'] = headers.map(h => ({ wch: h === 'Name' ? 26 : (h.length > 20 ? 20 : 15) }));
        } catch (e) {
            console.warn('[dispensing-reconciliation] cosmetic styling failed (values/columns are unaffected):', e);
        }
        const wb = XLSX.utils.book_new();
        if (opts.summaryRows) {
            const summaryWs = XLSX.utils.aoa_to_sheet(opts.summaryRows);
            summaryWs['!cols'] = [{ wch: 55 }, { wch: 24 }];
            XLSX.utils.book_append_sheet(wb, summaryWs, 'Summary');
        }
        XLSX.utils.book_append_sheet(wb, ws, sheetName.slice(0, 31));
        XLSX.writeFile(wb, filename);
    }

    const MAIN_EXPORT_HEADERS = [
        'National ID', 'Name', 'Period',
        'Inpatient Pharmacy Value', 'Inpatient Revenue Value', 'Status (Inpatient)',
        'Outpatient Pharmacy Value', 'Outpatient Revenue Value', 'Status (Outpatient)',
        'Daycare Pharmacy Value', 'Daycare Revenue Value', 'Status (Daycare)',
        'Total Pharmacy Value', 'Spliced (دواء) Revenue Total', 'Total Revenue Value',
        'Gap (Pharmacy vs Revenue Total)', 'Ignored Diff (Revenue Total)', 'Status (Revenue Total)',
        'State Fund Value (Raw)', 'Gap (Pharmacy vs SF Raw)', 'Ignored Diff (SF Raw)', 'Status (SF Raw)',
        'State Fund Value (Decree)', 'Gap (Pharmacy vs SF Decree)', 'Ignored Diff (SF Decree)', 'Status (SF Decree)',
        'Flagged: Dispensed from 2 Pharmacies', 'Priority Score (|Gap vs Revenue|)',
    ];
    const MAIN_EXPORT_NUMERIC_HEADERS = [
        'Inpatient Pharmacy Value', 'Inpatient Revenue Value', 'Outpatient Pharmacy Value', 'Outpatient Revenue Value',
        'Daycare Pharmacy Value', 'Daycare Revenue Value', 'Total Pharmacy Value', 'Spliced (دواء) Revenue Total', 'Total Revenue Value',
        'Gap (Pharmacy vs Revenue Total)', 'Ignored Diff (Revenue Total)',
        'State Fund Value (Raw)', 'Gap (Pharmacy vs SF Raw)', 'Ignored Diff (SF Raw)',
        'State Fund Value (Decree)', 'Gap (Pharmacy vs SF Decree)', 'Ignored Diff (SF Decree)',
        'Priority Score (|Gap vs Revenue|)',
    ];
    // Maps export header -> function(rowIndex) -> status key, so exportGeneric can
    // color each status cell to match the on-screen badge (see STATUS_FILL above).
    function mainStatusColumnMap(rows) {
        return {
            'Status (Inpatient)': (i) => rows[i].status_inpatient,
            'Status (Outpatient)': (i) => rows[i].status_outpatient,
            'Status (Daycare)': (i) => rows[i].status_daycare,
            'Status (Revenue Total)': (i) => rows[i].status_revenue_total,
            'Status (SF Raw)': (i) => rows[i].status_statefund,
            'Status (SF Decree)': (i) => rows[i].status_statefund_decree,
        };
    }
    function mainRowToExport(r) {
        return {
            'National ID': r.national_id || '-', 'Name': r.name || '-', 'Period': r.period,
            'Inpatient Pharmacy Value': numOrNull(r.pharmacy_inpatient), 'Inpatient Revenue Value': numOrNull(r.revenue_inpatient),
            'Status (Inpatient)': r.status_inpatient ? (STATUS_LABELS[r.status_inpatient] || r.status_inpatient) : '-',
            'Outpatient Pharmacy Value': numOrNull(r.pharmacy_outpatient), 'Outpatient Revenue Value': numOrNull(r.revenue_outpatient),
            'Status (Outpatient)': r.status_outpatient ? (STATUS_LABELS[r.status_outpatient] || r.status_outpatient) : '-',
            'Daycare Pharmacy Value': numOrNull(r.pharmacy_daycare), 'Daycare Revenue Value': numOrNull(r.revenue_daycare),
            'Status (Daycare)': r.status_daycare ? (STATUS_LABELS[r.status_daycare] || r.status_daycare) : '-',
            'Total Pharmacy Value': numOrNull(r.pharmacy_total), 'Spliced (دواء) Revenue Total': numOrNull(r.revenue_spliced_total), 'Total Revenue Value': numOrNull(r.revenue_total),
            'Gap (Pharmacy vs Revenue Total)': numOrNull(r.gap_revenue_total), 'Ignored Diff (Revenue Total)': numOrNull(r.ignored_revenue_total),
            'Status (Revenue Total)': STATUS_LABELS[r.status_revenue_total] || r.status_revenue_total || '-',
            'State Fund Value (Raw)': numOrNull(r.state_fund_value), 'Gap (Pharmacy vs SF Raw)': numOrNull(r.gap_statefund), 'Ignored Diff (SF Raw)': numOrNull(r.ignored_statefund),
            'Status (SF Raw)': STATUS_LABELS[r.status_statefund] || r.status_statefund || '-',
            'State Fund Value (Decree)': numOrNull(r.state_fund_value_decree), 'Gap (Pharmacy vs SF Decree)': numOrNull(r.gap_statefund_decree), 'Ignored Diff (SF Decree)': numOrNull(r.ignored_statefund_decree),
            'Status (SF Decree)': STATUS_LABELS[r.status_statefund_decree] || r.status_statefund_decree || '-',
            'Flagged: Dispensed from 2 Pharmacies': r.flagged_2_pharmacies ? 'Yes' : '',
            'Priority Score (|Gap vs Revenue|)': numOrNull(r.priority_score),
        };
    }

    const MISFILED_EXPORT_HEADERS = ['National ID', 'Name', 'Period', 'Reason', 'Detail', 'Value', 'Revenue Date'];
    const MISFILED_EXPORT_NUMERIC_HEADERS = ['Value'];
    function misfiledRowToExport(r) {
        return {
            'National ID': r.national_id || '-', 'Name': r.name || '-', 'Period': r.period,
            'Reason': REASON_LABELS[r.reason] || r.reason, 'Detail': r.detail || '-',
            'Value': numOrNull(r.value), 'Revenue Date': r.revenue_date || '-',
        };
    }

    const SFONLY_EXPORT_HEADERS = ['National ID', 'Name', 'Period', 'State Fund Value (Raw)', 'State Fund Value (Decree)'];
    const SFONLY_EXPORT_NUMERIC_HEADERS = ['State Fund Value (Raw)', 'State Fund Value (Decree)'];
    function sfOnlyRowToExport(r) {
        return {
            'National ID': r.national_id || '-', 'Name': r.name || '-', 'Period': r.period,
            'State Fund Value (Raw)': numOrNull(r.state_fund_value), 'State Fund Value (Decree)': numOrNull(r.state_fund_value_decree),
        };
    }

    window._reconExport = function () {
        if (_activeTab === 'main') {
            const rows = getFilteredMainRows();
            exportGeneric(rows, mainRowToExport, MAIN_EXPORT_HEADERS, MAIN_EXPORT_NUMERIC_HEADERS, `dispensing_reconciliation_main_${_period || 'all'}.xlsx`, 'Main',
                { statusColumnMap: mainStatusColumnMap(rows), summaryRows: buildSummarySheetData(rows) });
        } else if (_activeTab === 'misfiled') {
            exportGeneric(getFilteredMisfiledRows(), misfiledRowToExport, MISFILED_EXPORT_HEADERS, MISFILED_EXPORT_NUMERIC_HEADERS, `dispensing_reconciliation_misfiled_${_period || 'all'}.xlsx`, 'Misfiled-Errors');
        } else {
            exportGeneric(getFilteredSfOnlyRows(), sfOnlyRowToExport, SFONLY_EXPORT_HEADERS, SFONLY_EXPORT_NUMERIC_HEADERS, `dispensing_reconciliation_statefund_only_${_period || 'all'}.xlsx`, 'State-Fund-Only');
        }
    };

    window._reconQuickExport = function (kind) {
        if (!kind) return;
        let rows, label;
        switch (kind) {
            case 'priority': rows = [..._mainRows].sort((a, b) => b.priority_score - a.priority_score).slice(0, 50); label = 'top_50_priority'; break;
            case 'matched': rows = _mainRows.filter(r => r.status_revenue_total === 'matched' && r.status_statefund === 'matched' && r.status_statefund_decree === 'matched'); label = 'matched'; break;
            case 'revenue_total_mismatch': rows = _mainRows.filter(r => r.status_revenue_total === 'value_mismatch'); label = 'revenue_total_mismatch'; break;
            case 'revenue_total_missing': rows = _mainRows.filter(r => r.status_revenue_total === 'missing_in_revenue'); label = 'revenue_total_missing'; break;
            case 'statefund_raw_mismatch': rows = _mainRows.filter(r => r.status_statefund === 'value_mismatch'); label = 'statefund_raw_mismatch'; break;
            case 'statefund_raw_missing': rows = _mainRows.filter(r => r.status_statefund === 'missing_in_state_fund'); label = 'statefund_raw_missing'; break;
            case 'statefund_decree_mismatch': rows = _mainRows.filter(r => r.status_statefund_decree === 'value_mismatch'); label = 'statefund_decree_mismatch'; break;
            case 'statefund_decree_missing': rows = _mainRows.filter(r => r.status_statefund_decree === 'missing_in_state_fund'); label = 'statefund_decree_missing'; break;
            default: rows = _mainRows; label = 'all';
        }
        exportGeneric(rows, mainRowToExport, MAIN_EXPORT_HEADERS, MAIN_EXPORT_NUMERIC_HEADERS, `dispensing_reconciliation_${label}_${_period || 'all'}.xlsx`, label,
            { statusColumnMap: mainStatusColumnMap(rows), summaryRows: buildSummarySheetData(rows) });
        const sel = document.getElementById('reconQuickExportSelect');
        if (sel) sel.value = '';
    };

    function pharmacyCell(phVal, revVal, status) {
        return `
            <td class="p-2.5 border-b">
                <div>Ph: ${money(phVal)}</div>
                <div class="text-xs text-gray-400 flex items-center gap-1">
                    Rev: ${money(revVal)}
                    ${status ? `<span class="px-1.5 py-0.5 rounded-full text-[10px] leading-none ${STATUS_BADGE[status] || ''}">${STATUS_LABELS[status] || status}</span>` : ''}
                </div>
            </td>`;
    }

    function renderTabButtons() {
        const tabs = [
            { id: 'main', label: 'Main', count: _mainRows.length, icon: 'ri-file-list-3-line' },
            { id: 'misfiled', label: 'Misfiled / Errors', count: _misfiledRows.length, icon: 'ri-error-warning-line' },
            { id: 'sfonly', label: 'State Fund Only', count: _sfOnlyRows.length, icon: 'ri-bank-line' },
        ];
        return `
            <div class="flex items-center gap-1 border-b border-gray-100 mb-4">
                ${tabs.map(t => `
                    <button onclick="window._reconSetTab('${t.id}')"
                            class="px-3.5 py-2 text-sm font-medium border-b-2 -mb-px transition-colors inline-flex items-center gap-1.5
                                   ${_activeTab === t.id ? 'border-purple-600 text-purple-700' : 'border-transparent text-gray-500 hover:text-gray-700'}">
                        <i class="${t.icon}"></i> ${t.label}
                        <span class="text-xs px-1.5 py-0.5 rounded-full ${_activeTab === t.id ? 'bg-purple-100 text-purple-700' : 'bg-gray-100 text-gray-500'}">${t.count.toLocaleString('en-US')}</span>
                    </button>`).join('')}
            </div>`;
    }

    function renderMainTab() {
        const filtered = getFilteredMainRows();
        const summary = computeMainSummary(_mainRows);
        const { pageRows, total, totalPages, safePage, start } = paginate(filtered, _page, _pageSize);
        const activeFilterCount = ['nationalId', 'name', 'statefundStatus', 'statefundDecreeStatus', 'revenueTotalStatus', 'minGap'].filter(k => _filters[k]).length;

        return `
            <div class="grid grid-cols-3 md:grid-cols-8 gap-3 mb-5">
                ${statCard('ri-team-line', 'bg-gray-50', summary.totalRows, 'Total Patients')}
                ${statCard('ri-checkbox-circle-line', 'bg-emerald-50', summary.matched, 'Fully Matched')}
                ${statCard('ri-close-circle-line', 'bg-red-50', summary.missingInRevenueTotal, 'Missing in Revenue')}
                ${statCard('ri-error-warning-line', 'bg-amber-50', summary.valueMismatchTotal, 'Revenue Mismatches')}
                ${statCard('ri-close-circle-line', 'bg-red-50', summary.missingInStateFund + summary.missingInStateFundDecree, 'Missing in State Fund (either source)')}
                ${statCard('ri-error-warning-line', 'bg-amber-50', summary.valueMismatchStatefund + summary.valueMismatchStatefundDecree, 'State Fund Mismatches (either source)')}
                ${statCard('ri-money-dollar-circle-line', 'bg-purple-50', money(summary.totalGapRevenueTotal), 'Total Gap (Revenue)')}
                ${statCard('ri-money-dollar-circle-line', 'bg-purple-50', money(summary.totalGapStateFund), 'Total Gap (SF Raw)')}
            </div>

            <div class="bg-gray-50 border border-gray-100 rounded-xl p-3 mb-4">
                <div class="grid grid-cols-1 md:grid-cols-3 lg:grid-cols-6 gap-2 mb-2">
                    <div class="relative">
                        <i class="ri-id-card-line absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm"></i>
                        <input type="text" id="reconNationalIdSearch" value="${esc(_filters.nationalId)}"
                               onkeydown="window._reconSearchKeydown(event)"
                               placeholder="Search by national ID..."
                               class="w-full border border-gray-200 rounded-lg pr-9 pl-3 py-2 text-sm bg-white focus:ring-2 focus:ring-purple-200 focus:border-purple-400 outline-none">
                    </div>
                    <div class="relative">
                        <i class="ri-user-line absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm"></i>
                        <input type="text" id="reconNameSearch" value="${esc(_filters.name)}"
                               onkeydown="window._reconSearchKeydown(event)"
                               placeholder="Search by name..."
                               class="w-full border border-gray-200 rounded-lg pr-9 pl-3 py-2 text-sm bg-white focus:ring-2 focus:ring-purple-200 focus:border-purple-400 outline-none">
                    </div>
                    <select id="reconRevenueTotalStatusSelect" onchange="window._reconApplyFilters()"
                            class="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm bg-white">
                        <option value="">All Revenue statuses (total)</option>
                        ${STATUS_OPTIONS.filter(f => f !== 'missing_in_state_fund' && f !== 'missing_in_pharmacy').map(f => `<option value="${f}" ${_filters.revenueTotalStatus === f ? 'selected' : ''}>${STATUS_LABELS[f]}</option>`).join('')}
                    </select>
                    <select id="reconStateFundStatusSelect" onchange="window._reconApplyFilters()"
                            class="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm bg-white">
                        <option value="">All State Fund statuses (raw)</option>
                        ${STATUS_OPTIONS.filter(f => f !== 'missing_in_revenue' && f !== 'missing_in_pharmacy').map(f => `<option value="${f}" ${_filters.statefundStatus === f ? 'selected' : ''}>${STATUS_LABELS[f]}</option>`).join('')}
                    </select>
                    <select id="reconStateFundDecreeStatusSelect" onchange="window._reconApplyFilters()"
                            class="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm bg-white">
                        <option value="">All State Fund statuses (decree)</option>
                        ${STATUS_OPTIONS.filter(f => f !== 'missing_in_revenue' && f !== 'missing_in_pharmacy').map(f => `<option value="${f}" ${_filters.statefundDecreeStatus === f ? 'selected' : ''}>${STATUS_LABELS[f]}</option>`).join('')}
                    </select>
                    <div class="relative">
                        <i class="ri-scales-line absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm"></i>
                        <input type="number" id="reconMinGapInput" value="${esc(_filters.minGap)}"
                               onkeydown="window._reconSearchKeydown(event)"
                               placeholder="Minimum gap amount..."
                               class="w-full border border-gray-200 rounded-lg pr-9 pl-3 py-2 text-sm bg-white focus:ring-2 focus:ring-purple-200 focus:border-purple-400 outline-none">
                    </div>
                </div>
                <div class="flex items-center justify-between flex-wrap gap-2">
                    <label class="flex items-center gap-1.5 text-sm text-gray-600 cursor-pointer">
                        <input type="checkbox" ${_onlyGaps ? 'checked' : ''} onchange="window._reconToggleOnlyGaps()" class="rounded">
                        Gaps only
                    </label>
                    <div class="flex items-center gap-2">
                        ${activeFilterCount ? `<button onclick="window._reconClearFilters()" class="text-xs text-gray-500 hover:text-gray-700 inline-flex items-center gap-1"><i class="ri-close-circle-line"></i> Clear filters (${activeFilterCount})</button>` : ''}
                        <button onclick="window._reconApplyFilters()"
                                class="px-4 py-1.5 rounded-lg bg-purple-600 text-white hover:bg-purple-700 text-sm inline-flex items-center gap-1.5 transition-colors">
                            <i class="ri-search-line"></i> Search
                        </button>
                    </div>
                </div>
            </div>

            <div class="flex items-center justify-between flex-wrap gap-2 mb-2">
                <div class="text-xs text-gray-500">
                    ${total ? `Showing ${(start + 1).toLocaleString('en-US')}–${Math.min(start + pageRows.length, total).toLocaleString('en-US')} of ${total.toLocaleString('en-US')}` : 'No matching rows'}
                </div>
                <select id="reconPageSizeSelect" onchange="window._reconSetPageSize(this.value)"
                        class="border border-gray-200 rounded-lg px-2 py-1.5 text-xs bg-white">
                    ${PAGE_SIZE_OPTIONS.map(n => `<option value="${n}" ${n === _pageSize ? 'selected' : ''}>${n} rows</option>`).join('')}
                </select>
            </div>

            <div class="overflow-x-auto rounded-xl border border-gray-100">
                <table class="w-full text-sm border-collapse">
                    <thead>
                        <tr class="bg-gray-50 text-gray-600 text-xs">
                            <th class="p-2.5 border-b text-right font-semibold">Name / National ID</th>
                            <th class="p-2.5 border-b text-right font-semibold">Period</th>
                            <th class="p-2.5 border-b text-right font-semibold">Inpatient</th>
                            <th class="p-2.5 border-b text-right font-semibold">Outpatient</th>
                            <th class="p-2.5 border-b text-right font-semibold">Daycare</th>
                            <th class="p-2.5 border-b text-right font-semibold">Total Pharmacy</th>
                            <th class="p-2.5 border-b text-right font-semibold">Spliced (دواء) Total</th>
                            <th class="p-2.5 border-b text-right font-semibold">Total Revenue</th>
                            <th class="p-2.5 border-b text-right font-semibold">Ignored Diff (Rev)</th>
                            <th class="p-2.5 border-b text-right font-semibold">Status (Revenue Total)</th>
                            <th class="p-2.5 border-b text-right font-semibold">State Fund (Raw)</th>
                            <th class="p-2.5 border-b text-right font-semibold">Ignored Diff (SF Raw)</th>
                            <th class="p-2.5 border-b text-right font-semibold">Status (SF Raw)</th>
                            <th class="p-2.5 border-b text-right font-semibold">State Fund (Decree)</th>
                            <th class="p-2.5 border-b text-right font-semibold">Ignored Diff (SF Decree)</th>
                            <th class="p-2.5 border-b text-right font-semibold">Status (SF Decree)</th>
                            <th class="p-2.5 border-b text-right font-semibold">Flags</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${pageRows.map((r, i) => `
                            <tr class="hover:bg-purple-50/40 transition-colors ${i % 2 ? 'bg-gray-50/40' : ''}">
                                <td class="p-2.5 border-b">
                                    <div>${esc(r.name || '-')}</div>
                                    <div class="text-xs text-gray-400 font-mono">${esc(r.national_id)}</div>
                                </td>
                                <td class="p-2.5 border-b">${esc(r.period)}</td>
                                ${pharmacyCell(r.pharmacy_inpatient, r.revenue_inpatient, r.status_inpatient)}
                                ${pharmacyCell(r.pharmacy_outpatient, r.revenue_outpatient, r.status_outpatient)}
                                ${pharmacyCell(r.pharmacy_daycare, r.revenue_daycare, r.status_daycare)}
                                <td class="p-2.5 border-b font-medium">${money(r.pharmacy_total)}</td>
                                <td class="p-2.5 border-b text-gray-500">${money(r.revenue_spliced_total)}</td>
                                <td class="p-2.5 border-b font-medium">${money(r.revenue_total)}</td>
                                <td class="p-2.5 border-b text-gray-500">${r.ignored_revenue_total != null ? money(r.ignored_revenue_total) : '-'}</td>
                                <td class="p-2.5 border-b"><span class="px-2 py-0.5 rounded-full text-xs ${STATUS_BADGE[r.status_revenue_total] || ''}">${STATUS_LABELS[r.status_revenue_total] || r.status_revenue_total}</span></td>
                                <td class="p-2.5 border-b">${money(r.state_fund_value)}</td>
                                <td class="p-2.5 border-b text-gray-500">${r.ignored_statefund != null ? money(r.ignored_statefund) : '-'}</td>
                                <td class="p-2.5 border-b"><span class="px-2 py-0.5 rounded-full text-xs ${STATUS_BADGE[r.status_statefund] || ''}">${STATUS_LABELS[r.status_statefund] || r.status_statefund}</span></td>
                                <td class="p-2.5 border-b">${money(r.state_fund_value_decree)}</td>
                                <td class="p-2.5 border-b text-gray-500">${r.ignored_statefund_decree != null ? money(r.ignored_statefund_decree) : '-'}</td>
                                <td class="p-2.5 border-b"><span class="px-2 py-0.5 rounded-full text-xs ${STATUS_BADGE[r.status_statefund_decree] || ''}">${STATUS_LABELS[r.status_statefund_decree] || r.status_statefund_decree}</span></td>
                                <td class="p-2.5 border-b text-xs text-gray-500">
                                    ${r.flagged_2_pharmacies ? '<div class="text-amber-600">⚠ Dispensed from 2 pharmacies</div>' : ''}
                                    ${r.pharmacy_unmapped ? `<div class="text-red-500">⚠ Unmapped: ${r.pharmacy_unmapped.map(u => `${esc(u.label)} (${money(u.value)})`).join(', ')}</div>` : ''}
                                </td>
                            </tr>
                        `).join('') || `<tr><td colspan="17" class="p-8 text-center text-gray-400"><i class="ri-search-line text-2xl block mb-1"></i>No rows match the current filter</td></tr>`}
                    </tbody>
                </table>
            </div>
            ${totalPages > 1 ? `
                <div class="flex items-center justify-between flex-wrap gap-2 mt-3">
                    <div class="text-xs text-gray-400">Page ${safePage} of ${totalPages}</div>
                    ${renderPager(safePage, totalPages, '_reconGoToPage')}
                </div>` : ''}
        `;
    }

    function renderMisfiledTab() {
        const filtered = getFilteredMisfiledRows();
        const summary = computeMisfiledSummary(_misfiledRows);
        const { pageRows, total, totalPages, safePage, start } = paginate(filtered, _page, _pageSize);
        const activeFilterCount = ['nationalId', 'name', 'misfiledReason'].filter(k => _filters[k]).length;

        return `
            <div class="text-xs text-gray-500 mb-4 bg-orange-50 border border-orange-100 rounded-xl p-3">
                Entries here could NOT go on the Main sheet, so they're excluded from every total there. Two reasons:
                <b>"${REASON_LABELS.disallowed_department}"</b> — a دواء entry filed under a department with no defined pharmacy attribution (always excluded from totals, wherever it is);
                <b>"${REASON_LABELS.patient_not_in_pharmacy}"</b> — a revenue entry (correctly attributed) for a patient who has zero pharmacy dispensing records at all this period.
                Review and fix at the source, then re-load.
            </div>

            <div class="grid grid-cols-3 gap-3 mb-5">
                ${statCard('ri-file-list-3-line', 'bg-gray-50', summary.totalRows, 'Total Flagged Entries')}
                ${statCard('ri-error-warning-line', 'bg-red-50', summary.disallowedDept, REASON_LABELS.disallowed_department)}
                ${statCard('ri-alert-line', 'bg-orange-50', summary.notInPharmacy, REASON_LABELS.patient_not_in_pharmacy)}
            </div>

            <div class="bg-gray-50 border border-gray-100 rounded-xl p-3 mb-4">
                <div class="grid grid-cols-1 md:grid-cols-3 gap-2 mb-2">
                    <div class="relative">
                        <i class="ri-id-card-line absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm"></i>
                        <input type="text" id="reconNationalIdSearch" value="${esc(_filters.nationalId)}"
                               onkeydown="window._reconSearchKeydown(event)"
                               placeholder="Search by national ID..."
                               class="w-full border border-gray-200 rounded-lg pr-9 pl-3 py-2 text-sm bg-white focus:ring-2 focus:ring-purple-200 focus:border-purple-400 outline-none">
                    </div>
                    <div class="relative">
                        <i class="ri-user-line absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm"></i>
                        <input type="text" id="reconNameSearch" value="${esc(_filters.name)}"
                               onkeydown="window._reconSearchKeydown(event)"
                               placeholder="Search by name..."
                               class="w-full border border-gray-200 rounded-lg pr-9 pl-3 py-2 text-sm bg-white focus:ring-2 focus:ring-purple-200 focus:border-purple-400 outline-none">
                    </div>
                    <select id="reconMisfiledReasonSelect" onchange="window._reconApplyFilters()"
                            class="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm bg-white">
                        <option value="">All reasons</option>
                        ${Object.keys(REASON_LABELS).map(k => `<option value="${k}" ${_filters.misfiledReason === k ? 'selected' : ''}>${REASON_LABELS[k]}</option>`).join('')}
                    </select>
                </div>
                <div class="flex items-center justify-end gap-2">
                    ${activeFilterCount ? `<button onclick="window._reconClearFilters()" class="text-xs text-gray-500 hover:text-gray-700 inline-flex items-center gap-1"><i class="ri-close-circle-line"></i> Clear filters (${activeFilterCount})</button>` : ''}
                    <button onclick="window._reconApplyFilters()"
                            class="px-4 py-1.5 rounded-lg bg-purple-600 text-white hover:bg-purple-700 text-sm inline-flex items-center gap-1.5 transition-colors">
                        <i class="ri-search-line"></i> Search
                    </button>
                </div>
            </div>

            <div class="flex items-center justify-between flex-wrap gap-2 mb-2">
                <div class="text-xs text-gray-500">
                    ${total ? `Showing ${(start + 1).toLocaleString('en-US')}–${Math.min(start + pageRows.length, total).toLocaleString('en-US')} of ${total.toLocaleString('en-US')}` : 'No matching rows'}
                </div>
                <select id="reconPageSizeSelect" onchange="window._reconSetPageSize(this.value)"
                        class="border border-gray-200 rounded-lg px-2 py-1.5 text-xs bg-white">
                    ${PAGE_SIZE_OPTIONS.map(n => `<option value="${n}" ${n === _pageSize ? 'selected' : ''}>${n} rows</option>`).join('')}
                </select>
            </div>

            <div class="overflow-x-auto rounded-xl border border-gray-100">
                <table class="w-full text-sm border-collapse">
                    <thead>
                        <tr class="bg-gray-50 text-gray-600 text-xs">
                            <th class="p-2.5 border-b text-right font-semibold">Name / National ID</th>
                            <th class="p-2.5 border-b text-right font-semibold">Period</th>
                            <th class="p-2.5 border-b text-right font-semibold">Reason</th>
                            <th class="p-2.5 border-b text-right font-semibold">Detail</th>
                            <th class="p-2.5 border-b text-right font-semibold">Value</th>
                            <th class="p-2.5 border-b text-right font-semibold">Revenue Date</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${pageRows.map((r, i) => `
                            <tr class="hover:bg-orange-50/40 transition-colors ${i % 2 ? 'bg-gray-50/40' : ''}">
                                <td class="p-2.5 border-b">
                                    <div>${esc(r.name || '-')}</div>
                                    <div class="text-xs text-gray-400 font-mono">${esc(r.national_id)}</div>
                                </td>
                                <td class="p-2.5 border-b">${esc(r.period)}</td>
                                <td class="p-2.5 border-b"><span class="px-2 py-0.5 rounded-full text-xs ${REASON_BADGE[r.reason] || ''}">${REASON_LABELS[r.reason] || r.reason}</span></td>
                                <td class="p-2.5 border-b text-xs text-gray-600">${esc(r.detail)}</td>
                                <td class="p-2.5 border-b font-medium">${money(r.value)}</td>
                                <td class="p-2.5 border-b text-xs text-gray-500">${r.revenue_date ? esc(String(r.revenue_date).slice(0, 10)) : '-'}</td>
                            </tr>
                        `).join('') || `<tr><td colspan="6" class="p-8 text-center text-gray-400"><i class="ri-search-line text-2xl block mb-1"></i>No rows match the current filter</td></tr>`}
                    </tbody>
                </table>
            </div>
            ${totalPages > 1 ? `
                <div class="flex items-center justify-between flex-wrap gap-2 mt-3">
                    <div class="text-xs text-gray-400">Page ${safePage} of ${totalPages}</div>
                    ${renderPager(safePage, totalPages, '_reconGoToPage')}
                </div>` : ''}
        `;
    }

    function renderSfOnlyTab() {
        const filtered = getFilteredSfOnlyRows();
        const summary = computeSfOnlySummary(_sfOnlyRows);
        const { pageRows, total, totalPages, safePage, start } = paginate(filtered, _page, _pageSize);
        const activeFilterCount = ['nationalId', 'name'].filter(k => _filters[k]).length;

        return `
            <div class="text-xs text-gray-500 mb-4 bg-blue-50 border border-blue-100 rounded-xl p-3">
                Patients with state-fund dispensing data (raw and/or decree source) this period, but zero pharmacy dispensing records — so they never appear on the Main sheet, which starts from the pharmacy table.
            </div>

            <div class="grid grid-cols-3 gap-3 mb-5">
                ${statCard('ri-team-line', 'bg-gray-50', summary.totalRows, 'Total Patients')}
                ${statCard('ri-money-dollar-circle-line', 'bg-purple-50', money(summary.totalRaw), 'Total Value (Raw)')}
                ${statCard('ri-money-dollar-circle-line', 'bg-purple-50', money(summary.totalDecree), 'Total Value (Decree)')}
            </div>

            <div class="bg-gray-50 border border-gray-100 rounded-xl p-3 mb-4">
                <div class="grid grid-cols-1 md:grid-cols-2 gap-2 mb-2">
                    <div class="relative">
                        <i class="ri-id-card-line absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm"></i>
                        <input type="text" id="reconNationalIdSearch" value="${esc(_filters.nationalId)}"
                               onkeydown="window._reconSearchKeydown(event)"
                               placeholder="Search by national ID..."
                               class="w-full border border-gray-200 rounded-lg pr-9 pl-3 py-2 text-sm bg-white focus:ring-2 focus:ring-purple-200 focus:border-purple-400 outline-none">
                    </div>
                    <div class="relative">
                        <i class="ri-user-line absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm"></i>
                        <input type="text" id="reconNameSearch" value="${esc(_filters.name)}"
                               onkeydown="window._reconSearchKeydown(event)"
                               placeholder="Search by name..."
                               class="w-full border border-gray-200 rounded-lg pr-9 pl-3 py-2 text-sm bg-white focus:ring-2 focus:ring-purple-200 focus:border-purple-400 outline-none">
                    </div>
                </div>
                <div class="flex items-center justify-end gap-2">
                    ${activeFilterCount ? `<button onclick="window._reconClearFilters()" class="text-xs text-gray-500 hover:text-gray-700 inline-flex items-center gap-1"><i class="ri-close-circle-line"></i> Clear filters (${activeFilterCount})</button>` : ''}
                    <button onclick="window._reconApplyFilters()"
                            class="px-4 py-1.5 rounded-lg bg-purple-600 text-white hover:bg-purple-700 text-sm inline-flex items-center gap-1.5 transition-colors">
                        <i class="ri-search-line"></i> Search
                    </button>
                </div>
            </div>

            <div class="flex items-center justify-between flex-wrap gap-2 mb-2">
                <div class="text-xs text-gray-500">
                    ${total ? `Showing ${(start + 1).toLocaleString('en-US')}–${Math.min(start + pageRows.length, total).toLocaleString('en-US')} of ${total.toLocaleString('en-US')}` : 'No matching rows'}
                </div>
                <select id="reconPageSizeSelect" onchange="window._reconSetPageSize(this.value)"
                        class="border border-gray-200 rounded-lg px-2 py-1.5 text-xs bg-white">
                    ${PAGE_SIZE_OPTIONS.map(n => `<option value="${n}" ${n === _pageSize ? 'selected' : ''}>${n} rows</option>`).join('')}
                </select>
            </div>

            <div class="overflow-x-auto rounded-xl border border-gray-100">
                <table class="w-full text-sm border-collapse">
                    <thead>
                        <tr class="bg-gray-50 text-gray-600 text-xs">
                            <th class="p-2.5 border-b text-right font-semibold">Name / National ID</th>
                            <th class="p-2.5 border-b text-right font-semibold">Period</th>
                            <th class="p-2.5 border-b text-right font-semibold">State Fund Value (Raw)</th>
                            <th class="p-2.5 border-b text-right font-semibold">State Fund Value (Decree)</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${pageRows.map((r, i) => `
                            <tr class="hover:bg-blue-50/40 transition-colors ${i % 2 ? 'bg-gray-50/40' : ''}">
                                <td class="p-2.5 border-b">
                                    <div>${esc(r.name || '-')}</div>
                                    <div class="text-xs text-gray-400 font-mono">${esc(r.national_id)}</div>
                                </td>
                                <td class="p-2.5 border-b">${esc(r.period)}</td>
                                <td class="p-2.5 border-b">${money(r.state_fund_value)}</td>
                                <td class="p-2.5 border-b">${money(r.state_fund_value_decree)}</td>
                            </tr>
                        `).join('') || `<tr><td colspan="4" class="p-8 text-center text-gray-400"><i class="ri-search-line text-2xl block mb-1"></i>No rows match the current filter</td></tr>`}
                    </tbody>
                </table>
            </div>
            ${totalPages > 1 ? `
                <div class="flex items-center justify-between flex-wrap gap-2 mt-3">
                    <div class="text-xs text-gray-400">Page ${safePage} of ${totalPages}</div>
                    ${renderPager(safePage, totalPages, '_reconGoToPage')}
                </div>` : ''}
        `;
    }

    function render() {
        const el = document.getElementById('dispensingReconciliationSection');
        if (!el) return;

        el.innerHTML = `
            <div class="bg-white rounded-2xl shadow-sm border border-gray-100 p-6">
                <div class="flex items-center justify-between flex-wrap gap-3 mb-4">
                    <h2 class="text-xl font-bold flex items-center gap-2 text-gray-800">
                        <i class="ri-scales-3-line text-purple-500"></i>
                        Pharmacy Dispensing Reconciliation vs State Fund and Revenue
                    </h2>
                    <div class="flex items-center gap-2 flex-wrap">
                        <select id="reconPeriodSelect" class="border border-gray-200 rounded-lg px-2 py-1.5 text-sm bg-white">
                            ${_availablePeriods.map(p => `<option value="${p}" ${p === _period ? 'selected' : ''}>${p}</option>`).join('')}
                        </select>
                        ${_activeTab === 'main' ? `
                        <select id="reconQuickExportSelect" onchange="window._reconQuickExport(this.value)"
                                class="border border-purple-200 rounded-lg px-2 py-1.5 text-sm bg-white text-purple-700">
                            <option value="">Quick export by case…</option>
                            <option value="priority">Top 50 by priority (largest gaps)</option>
                            <option value="matched">Matched</option>
                            <option value="revenue_total_mismatch">Value mismatch — Revenue Total</option>
                            <option value="revenue_total_missing">Missing in Revenue Total</option>
                            <option value="statefund_raw_mismatch">Value mismatch — State Fund (Raw)</option>
                            <option value="statefund_raw_missing">Missing in State Fund (Raw)</option>
                            <option value="statefund_decree_mismatch">Value mismatch — State Fund (Decree)</option>
                            <option value="statefund_decree_missing">Missing in State Fund (Decree)</option>
                            <option value="all">All loaded rows</option>
                        </select>` : ''}
                        <button onclick="window._reconRefreshFresh()" title="Reload from database (data is cached for 10 minutes)" class="px-3 py-1.5 rounded-lg border border-gray-300 text-gray-600 hover:bg-gray-50 text-sm inline-flex items-center gap-1.5 transition-colors">
                            <i class="ri-refresh-line"></i> تحديث
                        </button>
                        <button onclick="window._reconExport()" class="px-3 py-1.5 rounded-lg border border-purple-300 text-purple-700 hover:bg-purple-50 text-sm inline-flex items-center gap-1.5 transition-colors">
                            <i class="ri-file-excel-2-line"></i> Export current view
                        </button>
                    </div>
                </div>

                <div class="text-xs text-gray-400 mb-4">
                    Match tolerance: dispensing value &gt; ${TOLERANCE_THRESHOLD.toLocaleString('en-US')} → within ${TOLERANCE_FLAT} is matched;
                    dispensing value ≤ ${TOLERANCE_THRESHOLD.toLocaleString('en-US')} → within ${(TOLERANCE_PERCENT * 100)}% of that value is matched.
                    Differences inside tolerance still show under "Ignored Diff".
                    ${_crossExcludedCount ? `<br>Excluded ${_crossExcludedCount.toLocaleString('en-US')} cross-department tracking (pseudo-revenue) entr${_crossExcludedCount === 1 ? 'y' : 'ies'} for ${_period || 'the loaded periods'}, verified by department_id/sub_department_id, linked_entry_id, and the "تتبع متقاطع" note marker.${_crossExcludedByLinkOrNoteOnly ? ` <span class="text-amber-500">${_crossExcludedByLinkOrNoteOnly} of those were only caught via linked_entry_id/notes, not department_id — worth checking that data.</span>` : ''}` : ''}
                </div>
                ${renderCoverageBanner()}

                ${_loading ? `<div class="text-center py-10 text-gray-400"><i class="ri-loader-4-line animate-spin text-2xl"></i></div>` : `
                ${renderTabButtons()}
                ${_activeTab === 'main' ? renderMainTab() : _activeTab === 'misfiled' ? renderMisfiledTab() : renderSfOnlyTab()}
                `}
            </div>`;

        const sel = document.getElementById('reconPeriodSelect');
        if (sel) sel.addEventListener('change', (e) => window._reconSetPeriod(e.target.value));
    }

    async function refresh() {
        _loading = true;
        render();
        await fetchReconciliation();
        _loading = false;
        render();
    }

    window.loadDispensingReconciliation = async function () {
        // Owner-only system asset — same lock as the prescribing dashboard,
        // decree renewal, needs-review, and mr-code importer modules.
        // Sidebar entry stays visible to everyone with role access; only the
        // content is gated, via the shared helpers in shared-utils.js.
        if (!window.isAppOwner || !window.isAppOwner()) {
            if (window.renderOwnerLockedNotice) {
                window.renderOwnerLockedNotice('dispensingReconciliationSection', 'تسوية الصرف الثلاثية');
            }
            return;
        }

        try {
            _loading = true;
            render();
            await Promise.all([fetchDepartmentNames(), fetchAvailablePeriods()]);
            await fetchReconciliation();
            _loading = false;
            render();
        } catch (e) {
            const el = document.getElementById('dispensingReconciliationSection');
            if (el) el.innerHTML = `<div class="bg-white rounded-xl shadow p-6 text-red-500">Failed to load reconciliation: ${esc(e.message || e)}</div>`;
        }
    };

    window.dispensingReconciliationReady = true;
    console.log('✅ dispensing-reconciliation.js loaded');
})();