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
 *   'died'    → حالة وفاة (died case departure)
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
 * DEPARTMENT STATISTICS PANEL
 * -----------------------------
 * Every department tab renders a month-scoped stats strip above the
 * check-in form (monthlyDeptStats() + renderStats()), with prev/next
 * month navigation:
 *   - المقيمون حالياً        : live count of open admissions (not month-scoped)
 *   - مقيم في بداية/نهاية الشهر
 *   - دخول هذا الشهر         : check_in_date inside the month
 *   - خروج هذا الشهر         : check_out_date inside the month, split into
 *                              خروج طبيعي + حالات وفاة, with mortality %
 *   - صافي التغير            : admissions − departures
 *   - متوسط مدة الإقامة      : mean bed-nights of stays that ENDED this month
 *   - ليالي الإشغال          : in-month bed-nights (cross-month stays clipped)
 *   - نسبة الإشغال           : ICU only (13 beds), reuses monthlyOccupancy()
 *   - أطول إقامة حالية       : longest still-open stay right now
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
 */
(function (global) {
    'use strict';

    const SUPABASE_URL = 'https://qayhkvtgkflxvlhstiuz.supabase.co';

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
    const DEPT_TABS = [
        { key: 'ICU',     label: 'العناية المركزة (ICU)', icon: 'ri-heart-pulse-line' },
        { key: 'BMT',     label: 'زرع النخاع (BMT)',       icon: 'ri-drop-line' },
        { key: 'ECONOMY', label: 'الاقتصادي (ECO)',        icon: 'ri-wallet-3-line' },
    ];

    // ── Departure types ("DIED CASE DEPARTURE") ─────────────────────
    // Stored in patient_admissions.departure_type. NULL on a row that is
    // still admitted, and also NULL on rows discharged before this feature
    // existed — those legacy rows are read as 'regular' (see
    // normalizeDeparture below) so no backfill is required.
    const DEPARTURE_REGULAR = 'regular';
    const DEPARTURE_DIED    = 'died';
    const DEPARTURE_LABELS = {
        regular: 'خروج طبيعي',
        died:    'حالة وفاة',
        active:  'مقيم حالياً',
    };

    // 'active' | 'regular' | 'died' for any admission row.
    function departureStatusOf(row) {
        if (!row || !row.check_out_date) return 'active';
        return row.departure_type === DEPARTURE_DIED ? DEPARTURE_DIED : DEPARTURE_REGULAR;
    }
    function isDiedRow(row) { return departureStatusOf(row) === DEPARTURE_DIED; }

    function departurePill(row) {
        const st = departureStatusOf(row);
        if (st === 'active') return activeStatusPill();
        if (st === DEPARTURE_DIED) {
            return `<span class="inline-flex items-center gap-1 text-[11px] font-semibold text-rose-700 bg-rose-50 px-2 py-0.5 rounded-full whitespace-nowrap border border-rose-100">
                        <i class="ri-heart-2-line"></i> ${DEPARTURE_LABELS.died}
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
        // Overlap test: check_in_date <= to AND (check_out_date is null OR check_out_date >= from)
        const url = `${SUPABASE_URL}/rest/v1/patient_admissions` +
            `?select=id,patient_id,check_in_date,check_out_date${dep},patients(name,national_id,patient_file_number)` +
            `&department_id=eq.${deptId}&check_in_date=lte.${to}` +
            `&or=(check_out_date.is.null,check_out_date.gte.${from})` +
            `&order=check_in_date.asc`;
        const fetcher = global.fetchAllPages || (async (q, h) => (await axios.get(q, { headers: h })).data || []);
        return fetcher(url, headers);
    }

    // Still-admitted patients, right now (used by the active list AND by
    // the "المقيمون حالياً" / "أطول إقامة حالية" stats, which are live
    // numbers and deliberately NOT scoped to the selected month).
    async function fetchActiveAdmissions(deptId) {
        const headers = global.getHeaders ? global.getHeaders() : {};
        const url = `${SUPABASE_URL}/rest/v1/patient_admissions` +
            `?select=id,patient_id,check_in_date,patients(name,national_id,patient_file_number)` +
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
        let url = `${SUPABASE_URL}/rest/v1/patient_admissions` +
            `?select=id,patient_id,check_in_date,check_out_date${departureCols(supported)},created_by,created_at,` +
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

    async function checkIn(deptId, patientId, checkInDate) {
        const headers = global.getHeaders ? global.getHeaders() : {};
        const uid = global.currentUser?.user?.id || null;
        const r = await axios.post(`${SUPABASE_URL}/rest/v1/patient_admissions`, {
            department_id: deptId,
            patient_id: patientId,
            check_in_date: checkInDate || localISODate(),
            created_by: uid,
        }, { headers: { ...headers, Prefer: 'return=representation' } });
        return assertRowAffected(r, 'تسجيل الدخول');
    }

    // Check-in date is locked/read-only in the UI right after registration
    // (see panelHTML's pencil-icon edit toggle below) — this is the only
    // path that can change it afterwards, and it's a deliberate, explicit
    // user action (edit icon → confirm), not something that happens by
    // accident while scrolling/clicking the active-patients list.
    async function updateCheckInDate(admissionId, newCheckInDate) {
        const headers = global.getHeaders ? global.getHeaders() : {};
        const r = await axios.patch(`${SUPABASE_URL}/rest/v1/patient_admissions?id=eq.${admissionId}`, {
            check_in_date: newCheckInDate,
        }, { headers: { ...headers, Prefer: 'return=representation' } });
        return assertRowAffected(r, 'تعديل تاريخ الدخول');
    }

    // departureType: 'regular' (normal discharge) | 'died' (DIED CASE
    // DEPARTURE). note is optional free text and is only ever stored when
    // the schema actually has the column (see probeDepartureSupport).
    // A 'died' check-out against a schema without the column is refused
    // outright rather than silently saved as an ordinary discharge — that
    // silent downgrade would corrupt the mortality stats.
    async function checkOut(admissionId, checkOutDate, departureType, note) {
        const headers = global.getHeaders ? global.getHeaders() : {};
        const uid = global.currentUser?.user?.id || null;
        const supported = await probeDepartureSupport();
        const type = departureType === DEPARTURE_DIED ? DEPARTURE_DIED : DEPARTURE_REGULAR;
        if (type === DEPARTURE_DIED && !supported) {
            throw new Error(
                'لا يمكن تسجيل حالة وفاة: العمودان departure_type / departure_note غير موجودين في جدول patient_admissions. ' +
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
    async function updateAdmissionDates(admissionId, checkInDate, checkOutDate, departureType, note) {
        const headers = global.getHeaders ? global.getHeaders() : {};
        const uid = global.currentUser?.user?.id || null;
        const supported = await probeDepartureSupport();
        const type = departureType === DEPARTURE_DIED ? DEPARTURE_DIED : DEPARTURE_REGULAR;
        if (checkOutDate && type === DEPARTURE_DIED && !supported) {
            throw new Error(
                'لا يمكن تسجيل حالة وفاة: العمودان departure_type / departure_note غير موجودين في جدول patient_admissions. ' +
                'نفّذ أمر SQL الموضح أعلى الصفحة ثم أعد المحاولة.'
            );
        }
        const payload = {
            check_in_date: checkInDate,
            check_out_date: checkOutDate || null,
        };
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
        const capacityBedDays = ICU_TOTAL_BEDS * daysInMonth;
        const guaranteedBedDays = ICU_GUARANTEED_BEDS * daysInMonth;

        let occupiedBedDays = 0;
        rows.forEach(r => { occupiedBedDays += clipStayToMonth(r.check_in_date, r.check_out_date, first, last); });

        const pct = capacityBedDays ? (occupiedBedDays / capacityBedDays) * 100 : 0;
        // Per your rule: the 9 non-economy beds are guaranteed fully
        // occupied every day. If total occupied bed-days falls below
        // that guaranteed floor, something's off — most likely a missed
        // check-in/check-out booking rather than a genuine capacity gap.
        const alert = occupiedBedDays < guaranteedBedDays
            ? `Occupied bed-days (${occupiedBedDays}) fell below the guaranteed floor (${guaranteedBedDays} = ${ICU_GUARANTEED_BEDS} beds x ${daysInMonth} days) - likely a missed check-in/check-out booking, not an actual capacity drop.`
            : null;

        return { pct, occupiedBedDays, capacityBedDays, guaranteedBedDays, daysInMonth, alert };
    }

    // BMT: average length of stay (days) for admissions overlapping the
    // given month, using the SAME per-month clipping as ICU (a stay
    // spanning two months contributes only its in-month days to each).
    // Returns { avgStayDays, patientCount, totalStayDays } or null if
    // the month predates ROLLOUT_DATE.
    async function monthlyAvgStay(deptId, year, month) {
        const { first, last } = monthBounds(year, month);

        const rows = await fetchAdmissionsOverlappingRange(deptId, first, last);

        // Same rule as monthlyOccupancy() above — ROLLOUT_DATE never hides
        // real rows, it only labels genuinely-empty pre-tracking months.
        if (!rows.length) {
            if (last < ROLLOUT_DATE) return null;
        }

        let totalStayDays = 0, patientCount = 0;
        rows.forEach(r => {
            const d = clipStayToMonth(r.check_in_date, r.check_out_date, first, last);
            if (d > 0) { totalStayDays += d; patientCount++; }
        });
        return {
            avgStayDays: patientCount ? totalStayDays / patientCount : 0,
            patientCount, totalStayDays,
        };
    }

    // ── Full department statistics for one calendar month ─────────────
    // Everything the submitted data can actually answer, in ONE pass over
    // the rows that overlap the month (plus a live read of the currently
    // open admissions, which by definition is not a month-scoped figure).
    //
    // Returns:
    //   currentlyAdmitted   live count of open admissions right now
    //   longestActive       { name, nights } of the longest open stay, or null
    //   admittedThisMonth   rows whose check_in_date falls inside the month
    //   departuresThisMonth rows whose check_out_date falls inside the month
    //   regularDepartures / diedDepartures   split of the above
    //   mortalityPct        diedDepartures / departuresThisMonth * 100
    //   netChange           admittedThisMonth − departuresThisMonth
    //   presentAtStart / presentAtEnd        census on the 1st / last day
    //   bedNights           in-month bed-nights (cross-month stays clipped)
    //   avgStayCompleted    mean total nights of stays that ENDED this month
    //   avgStayInMonth      mean in-month nights across every overlapping stay
    //   patientsTouched     distinct admissions that occupied a bed this month
    //   occupancy           ICU-style { pct, ... } or null for non-ICU depts
    //   isFutureMonth / preTracking          rendering hints
    async function monthlyDeptStats(deptId, year, month, opts) {
        const { first, last } = monthBounds(year, month);
        const today = localISODate();
        const isIcu = !!(opts && opts.isIcu);

        const [rows, active] = await Promise.all([
            fetchAdmissionsOverlappingRange(deptId, first, last),
            fetchActiveAdmissions(deptId),
        ]);

        let admittedThisMonth = 0, departuresThisMonth = 0, diedDepartures = 0;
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
                completedNights += totalStayNights(cin, cout);
                completedCount++;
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

        // Longest still-open stay (live, not month-scoped).
        let longestActive = null;
        active.forEach(a => {
            const n = totalStayNights(a.check_in_date, null);
            if (!longestActive || n > longestActive.nights) {
                longestActive = { name: a.patients?.name || 'غير معروف', nights: n, checkIn: a.check_in_date };
            }
        });

        const occupancy = isIcu ? await monthlyOccupancy(deptId, year, month) : null;

        return {
            year, month, first, last,
            currentlyAdmitted: active.length,
            longestActive,
            admittedThisMonth,
            departuresThisMonth,
            regularDepartures: departuresThisMonth - diedDepartures,
            diedDepartures,
            mortalityPct: departuresThisMonth ? (diedDepartures / departuresThisMonth) * 100 : 0,
            netChange: admittedThisMonth - departuresThisMonth,
            presentAtStart, presentAtEnd,
            bedNights,
            patientsTouched,
            avgStayCompleted: completedCount ? completedNights / completedCount : 0,
            completedCount,
            avgStayInMonth: inMonthStayCount ? inMonthStayTotal / inMonthStayCount : 0,
            occupancy,
            isFutureMonth: first > today,
            preTracking: !rows.length && last < ROLLOUT_DATE,
        };
    }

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
     * history table below them. */
    const AR_MONTHS = ['يناير','فبراير','مارس','أبريل','مايو','يونيو','يوليو','أغسطس','سبتمبر','أكتوبر','نوفمبر','ديسمبر'];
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
        const { label, value, sub, icon, tone } = opts;
        const tones = {
            indigo:  'from-indigo-50 to-white border-indigo-100 text-indigo-600',
            emerald: 'from-emerald-50 to-white border-emerald-100 text-emerald-600',
            rose:    'from-rose-50 to-white border-rose-100 text-rose-600',
            amber:   'from-amber-50 to-white border-amber-100 text-amber-600',
            sky:     'from-sky-50 to-white border-sky-100 text-sky-600',
            gray:    'from-gray-50 to-white border-gray-200 text-gray-500',
        };
        const t = tones[tone || 'indigo'];
        return `
            <div class="bg-gradient-to-br ${t.split(' ').slice(0, 3).join(' ')} border rounded-2xl p-3.5 flex items-start gap-3">
                <div class="w-9 h-9 rounded-xl bg-white/80 flex items-center justify-center text-lg shrink-0 ${t.split(' ').slice(3).join(' ')}">
                    <i class="${icon}"></i>
                </div>
                <div class="min-w-0">
                    <p class="text-[11px] font-semibold text-gray-500 leading-tight">${label}</p>
                    <p class="text-xl font-extrabold text-gray-800 leading-tight mt-0.5">${value}</p>
                    ${sub ? `<p class="text-[11px] text-gray-400 mt-0.5 leading-snug">${sub}</p>` : ''}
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
        const cards = [];

        cards.push(statCard({
            label: 'المقيمون حالياً', value: s.currentlyAdmitted, icon: 'ri-hotel-bed-line', tone: 'indigo',
            sub: s.longestActive ? `أطول إقامة: ${s.longestActive.name} (${s.longestActive.nights} يوم)` : 'لا يوجد مرضى مقيمون',
        }));
        cards.push(statCard({
            label: 'دخول هذا الشهر', value: s.admittedThisMonth, icon: 'ri-login-box-line', tone: 'emerald',
            sub: `صافي التغير: ${s.netChange > 0 ? '+' : ''}${s.netChange}`,
        }));
        cards.push(statCard({
            label: 'خروج هذا الشهر', value: s.departuresThisMonth, icon: 'ri-logout-box-line', tone: 'sky',
            sub: `طبيعي: ${s.regularDepartures} • وفاة: ${s.diedDepartures}`,
        }));
        cards.push(statCard({
            label: 'حالات الوفاة هذا الشهر', value: s.diedDepartures, icon: 'ri-heart-2-line', tone: 'rose',
            sub: s.departuresThisMonth ? `نسبة الوفيات من حالات الخروج: ${fmtNum(s.mortalityPct, 1)}%` : 'لا توجد حالات خروج هذا الشهر',
        }));
        cards.push(statCard({
            label: 'متوسط مدة الإقامة', value: `${fmtNum(s.avgStayCompleted, 1)} يوم`, icon: 'ri-time-line', tone: 'amber',
            sub: `للحالات المنتهية هذا الشهر (${s.completedCount})`,
        }));
        cards.push(statCard({
            label: 'ليالي الإشغال', value: s.bedNights, icon: 'ri-calendar-check-line', tone: 'gray',
            sub: `${s.patientsTouched} حالة شغلت سريراً • متوسط ${fmtNum(s.avgStayInMonth, 1)} يوم داخل الشهر`,
        }));
        cards.push(statCard({
            label: 'المقيمون في بداية/نهاية الشهر', value: `${s.presentAtStart} ← ${s.presentAtEnd}`, icon: 'ri-arrow-left-right-line', tone: 'indigo',
            sub: 'عدد المرضى داخل القسم أول وآخر يوم',
        }));
        if (deptKey === 'ICU') {
            const occ = s.occupancy;
            cards.push(statCard({
                label: 'نسبة الإشغال (ICU)', value: occ ? `${fmtNum(occ.pct, 1)}%` : '—', icon: 'ri-pie-chart-2-line',
                tone: occ && occ.alert ? 'rose' : 'emerald',
                sub: occ ? `${occ.occupiedBedDays} من ${occ.capacityBedDays} ليلة سرير (${ICU_TOTAL_BEDS} سرير)` : 'لا توجد بيانات قبل بدء التسجيل',
            }));
        }

        const alertBox = (deptKey === 'ICU' && s.occupancy && s.occupancy.alert) ? `
            <div class="mt-3 text-xs bg-rose-50 border border-rose-100 text-rose-700 rounded-xl p-2.5 flex items-start gap-1.5">
                <i class="ri-error-warning-line mt-0.5"></i>
                <span>الإشغال أقل من الحد المضمون (${ICU_GUARANTEED_BEDS} أسرّة × ${s.occupancy.daysInMonth} يوم) — على الأغلب هناك حالات دخول/خروج لم تُسجَّل.</span>
            </div>` : '';

        const emptyNote = s.preTracking ? `
            <div class="mt-3 text-xs bg-gray-50 border border-gray-200 text-gray-500 rounded-xl p-2.5">
                لا توجد بيانات مسجّلة لهذا الشهر (سابق لبدء تسجيل الدخول والخروج في ${ROLLOUT_DATE}).
            </div>` : '';

        return `
            <div class="bg-white border border-gray-200 rounded-2xl p-4 sm:p-5">
                <div class="flex flex-wrap items-center justify-between gap-2 mb-4">
                    <p class="text-sm font-bold text-gray-700 flex items-center gap-2">
                        <i class="ri-bar-chart-box-line text-indigo-500"></i> إحصائيات القسم
                    </p>
                    <div class="flex items-center gap-1">
                        <button onclick="window._admPanel.shiftStatsMonth('${ctx}', -1)"
                                class="w-8 h-8 rounded-lg border border-gray-200 text-gray-500 hover:bg-gray-50 transition-colors" title="الشهر السابق">
                            <i class="ri-arrow-right-s-line"></i>
                        </button>
                        <span class="text-sm font-semibold text-gray-700 px-2 min-w-[7.5rem] text-center">${monthLabel}</span>
                        <button onclick="window._admPanel.shiftStatsMonth('${ctx}', 1)"
                                class="w-8 h-8 rounded-lg border border-gray-200 text-gray-500 hover:bg-gray-50 transition-colors" title="الشهر التالي">
                            <i class="ri-arrow-left-s-line"></i>
                        </button>
                        <button onclick="window._admPanel.resetStatsMonth('${ctx}')"
                                class="text-xs font-medium text-indigo-600 hover:text-indigo-800 px-2 py-1 rounded-lg hover:bg-indigo-50 transition-colors">هذا الشهر</button>
                    </div>
                </div>
                <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                    ${cards.join('')}
                </div>
                ${alertBox}${emptyNote}
            </div>`;
    }

    async function renderStats(ctx) {
        const root = document.getElementById(`adm_${ctx}_statsRoot`);
        if (!root) return;
        const st = panelState[ctx];
        if (!statsState[ctx]) statsState[ctx] = currentMonthState();
        const { year, month } = statsState[ctx];
        root.innerHTML = '<div class="bg-white border border-gray-200 rounded-2xl p-6 text-center text-gray-400"><i class="ri-loader-4-line animate-spin text-xl"></i></div>';
        try {
            const s = await monthlyDeptStats(st.deptId, year, month, { isIcu: st.deptKey === 'ICU' });
            root.innerHTML = statsHTML(ctx, s, st.deptKey);
        } catch (e) {
            console.error('Admissions stats failed:', e);
            root.innerHTML = '<div class="bg-rose-50 border border-rose-100 text-rose-600 text-sm rounded-2xl p-4">تعذّر تحميل إحصائيات القسم.</div>';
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

    function panelHTML(ctx, active, departureSupported) {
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
                    <div class="flex flex-col sm:flex-row sm:items-end gap-3">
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
                </div>

                <!-- Active patients -->
                <div>
                    <div class="flex items-center gap-2 mb-3">
                        <i class="ri-pulse-line text-emerald-500"></i>
                        <p class="text-sm font-bold text-gray-700">المرضى المقيمون حالياً</p>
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
                                            <span>${a.patients?.national_id || '-'}</span>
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
                                            class="text-gray-400 hover:text-indigo-600 p-1.5 rounded-lg hover:bg-indigo-50 transition-colors" title="تعديل تاريخ الدخول">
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
        const [active, departureSupported] = await Promise.all([
            fetchActiveAdmissions(st.deptId),
            probeDepartureSupport(),
        ]);
        container.innerHTML = panelHTML(ctx, active, departureSupported);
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
                                <th class="text-right py-2.5 px-3 font-semibold text-gray-500 text-xs uppercase tracking-wide">مدة الإقامة</th>
                                <th class="text-right py-2.5 px-3 font-semibold text-gray-500 text-xs uppercase tracking-wide">سجّله</th>
                                <th class="text-right py-2.5 px-3 font-semibold text-gray-500 text-xs uppercase tracking-wide">إجراءات</th>
                            </tr>
                        </thead>
                        <tbody class="divide-y divide-gray-100">
                            ${rows.length ? rows.map(r => `
                                <tr class="hover:bg-indigo-50/40 transition-colors">
                                    <td class="py-2.5 px-3 font-medium text-gray-700 whitespace-nowrap">${r.patients?.name || 'غير معروف'}</td>
                                    <td class="py-2.5 px-3 text-gray-500 whitespace-nowrap">${r.patients?.national_id || '-'}</td>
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
                                                <option value="${DEPARTURE_REGULAR}" ${!isDiedRow(r) ? 'selected' : ''}>${DEPARTURE_LABELS.regular}</option>
                                                <option value="${DEPARTURE_DIED}" ${isDiedRow(r) ? 'selected' : ''}>${DEPARTURE_LABELS.died}</option>
                                            </select>
                                            <input type="text" id="adm_${ctx}_hdnote_edit_${r.id}" value="${String(r.departure_note || '').replace(/"/g, '&quot;')}"
                                                   placeholder="ملاحظة (اختياري)" class="p-1 border border-gray-200 rounded-lg text-xs w-32">
                                        </span>
                                    </td>
                                    <td class="py-2.5 px-3 whitespace-nowrap">${occupationCell(r.check_in_date, r.check_out_date)}</td>
                                    <td class="py-2.5 px-3 text-gray-500 whitespace-nowrap">${r._creatorLabel || '-'}</td>
                                    <td class="py-2.5 px-3">
                                        <div class="flex items-center gap-1">
                                            <!-- The two per-record actions: edit both dates, or remove the
                                                 record entirely. -->
                                            <button id="adm_${ctx}_hedit_${r.id}" onclick="window._admPanel.editHistoryDates('${ctx}', ${r.id})"
                                                    class="text-gray-400 hover:text-indigo-600 p-1.5 rounded-lg hover:bg-indigo-50 transition-colors" title="تعديل تواريخ الدخول والخروج">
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
                            `).join('') : `<tr><td colspan="8" class="py-10 text-center text-gray-400"><i class="ri-inbox-line text-2xl block mb-1.5 text-gray-300"></i>لا توجد نتائج مطابقة</td></tr>`}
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
            try {
                await checkIn(st.deptId, patientId, checkInDate);
                await renderPanel(ctx);
                admToast('تم تسجيل الدخول بنجاح.', 'success');
            } catch (e) {
                console.error('Check-in failed:', e);
                admToast('فشل تسجيل الدخول: ' + (e.message || e), 'error');
            }
        },
        // ── Check-in date edit-lock (active-patients list) ────────────
        // The date is read-only text by default (see panelHTML) — this
        // just toggles it into an editable <input> for the one row the
        // user explicitly clicked the pencil icon on. Nothing is saved
        // until saveCheckInEdit() runs, and cancelCheckInEdit() reverts
        // to the read-only view without touching the database.
        editCheckIn(ctx, admissionId) {
            document.getElementById(`adm_${ctx}_cid_view_${admissionId}`)?.classList.add('hidden');
            document.getElementById(`adm_${ctx}_cid_edit_${admissionId}`)?.classList.remove('hidden');
            document.getElementById(`adm_${ctx}_cid_editbtn_${admissionId}`)?.classList.add('hidden');
            document.getElementById(`adm_${ctx}_cid_savebtn_${admissionId}`)?.classList.remove('hidden');
            document.getElementById(`adm_${ctx}_cid_cancelbtn_${admissionId}`)?.classList.remove('hidden');
        },
        cancelCheckInEdit(ctx, admissionId) {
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
                await updateCheckInDate(admissionId, newDate);
                await renderPanel(ctx);
                admToast('تم حفظ التعديل بنجاح.', 'success');
            } catch (e) {
                console.error('Check-in date edit failed:', e);
                admToast('فشل تعديل تاريخ الدخول: ' + (e.message || e), 'error');
            }
        },
        // Permanently deletes an admission straight from the active-patients
        // list (e.g. it was registered by mistake and should never have
        // existed at all, as opposed to just needing a checkout).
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
        // ── Full edit (check-in AND check-out) from the history table ──
        editHistoryDates(ctx, admissionId) {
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
            // The only date rule enforced anywhere in this module: checkout
            // can't be earlier than its own check-in. Past dates relative to
            // today are always fine — see the BACKFILLING note up top.
            if (newCheckOut && newCheckOut < newCheckIn) { admToast('تاريخ الخروج لا يمكن أن يسبق تاريخ الدخول.', 'error'); return; }
            const dtype = document.getElementById(`adm_${ctx}_hdtype_edit_${admissionId}`)?.value || DEPARTURE_REGULAR;
            const dnote = document.getElementById(`adm_${ctx}_hdnote_edit_${admissionId}`)?.value || '';
            const confirmMsg = newCheckOut && dtype === DEPARTURE_DIED
                ? `تأكيد حفظ التعديلات؟\nسيتم تسجيل هذا السجل كـ "حالة وفاة" بتاريخ ${newCheckOut}.`
                : 'تأكيد حفظ التعديلات على هذا السجل؟';
            if (!confirm(confirmMsg)) return;
            try {
                await updateAdmissionDates(admissionId, newCheckIn, newCheckOut || null, dtype, dnote);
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
        // Reveals the optional note field and turns the button dark
        // when the user switches the dropdown to "حالة وفاة", so a death
        // departure never gets recorded by accident on a mis-click.
        onDepartureTypeChange(ctx, admissionId) {
            const type = document.getElementById(`adm_${ctx}_outtype_${admissionId}`)?.value;
            const note = document.getElementById(`adm_${ctx}_outnote_${admissionId}`);
            const btn  = document.getElementById(`adm_${ctx}_outbtn_${admissionId}`);
            const died = type === DEPARTURE_DIED;
            if (note) note.classList.toggle('hidden', !died);
            if (btn) {
                btn.classList.toggle('bg-rose-600', !died);
                btn.classList.toggle('hover:bg-rose-700', !died);
                btn.classList.toggle('bg-gray-800', died);
                btn.classList.toggle('hover:bg-black', died);
                btn.innerHTML = died
                    ? '<i class="ri-heart-2-line"></i> تسجيل وفاة'
                    : '<i class="ri-logout-box-line"></i> خروج';
            }
        },
        async doCheckOut(ctx, admissionId) {
            const dateInput = document.getElementById(`adm_${ctx}_out_${admissionId}`);
            const checkOutDate = dateInput ? dateInput.value : localISODate();
            const type = document.getElementById(`adm_${ctx}_outtype_${admissionId}`)?.value || DEPARTURE_REGULAR;
            const note = document.getElementById(`adm_${ctx}_outnote_${admissionId}`)?.value || '';
            const died = type === DEPARTURE_DIED;
            // A death is irreversible data — its confirmation says so
            // explicitly instead of reusing the generic check-out prompt.
            const msg = died
                ? `تأكيد تسجيل حالة وفاة بتاريخ ${checkOutDate}؟\nسيُسجَّل خروج هذا المريض كـ "حالة وفاة" وسيظهر ضمن إحصائيات الوفيات.`
                : `تأكيد تسجيل الخروج بتاريخ ${checkOutDate}؟`;
            if (!confirm(msg)) return;
            try {
                await checkOut(admissionId, checkOutDate, type, note);
                await renderPanel(ctx);
                admToast(died ? 'تم تسجيل حالة الوفاة بنجاح.' : 'تم تسجيل الخروج بنجاح.', 'success');
            } catch (e) {
                console.error('Check-out failed:', e);
                admToast('فشل تسجيل الخروج: ' + (e.message || e), 'error');
            }
        },
        // ── Stats month navigation ───────────────────────────────────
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
            const deptId = deptIdByName(deptName);
            if (!deptId) {
                if (container) container.innerHTML = `<div class="p-4 text-sm text-rose-600 bg-rose-50 rounded-xl border border-rose-100">
                    القسم "${deptName}" غير موجود في جدول departments — تحقق من اسم القسم في SUPPORTED_DEPTS.
                </div>`;
                return;
            }
            panelState.page.deptId = deptId;
            panelState.page.deptKey = deptKey;
            // A fresh tab always opens on the CURRENT month, so switching
            // departments never inherits a month the user scrolled to in
            // the previous tab.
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
        // Exposed for dashboard.js / icu bills module to pull stats from
        monthlyOccupancy,
        monthlyAvgStay,
        // Full month stats (census, admissions, departures, deaths,
        // mortality %, bed-nights, avg stay, ICU occupancy) — same object
        // the in-page stats strip renders, so dashboard.js can show any of
        // these numbers without recomputing them.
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