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
 *     created_by      uuid,
 *     created_at      timestamptz default now(),
 *     checked_out_by  uuid,
 *     checked_out_at  timestamptz
 *   );
 *   create index on patient_admissions (department_id, check_in_date);
 *   create index on patient_admissions (department_id) where check_out_date is null;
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
 */
(function (global) {
    'use strict';

    const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';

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

    // Tab order + labels for the standalone Admissions page (window.loadAdmissions).
    const DEPT_TABS = [
        { key: 'ICU',     label: 'العناية المركزة (ICU)' },
        { key: 'BMT',     label: 'زرع النخاع (BMT)' },
        { key: 'ECONOMY', label: 'الاقتصادي (ECO)' },
    ];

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
        // Overlap test: check_in_date <= to AND (check_out_date is null OR check_out_date >= from)
        const url = `${SUPABASE_URL}/rest/v1/patient_admissions` +
            `?select=id,patient_id,check_in_date,check_out_date,patients(name,national_id,patient_file_number)` +
            `&department_id=eq.${deptId}&check_in_date=lte.${to}` +
            `&or=(check_out_date.is.null,check_out_date.gte.${from})` +
            `&order=check_in_date.asc`;
        const fetcher = global.fetchAllPages || (async (q, h) => (await axios.get(q, { headers: h })).data || []);
        return fetcher(url, headers);
    }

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
        const { nationalId, createdBy, from, to, limit, offset } = opts || {};
        const headers = global.getHeaders ? global.getHeaders() : {};
        let url = `${SUPABASE_URL}/rest/v1/patient_admissions` +
            `?select=id,patient_id,check_in_date,check_out_date,created_by,created_at,` +
            `patients${nationalId ? '!inner' : ''}(name,national_id,patient_file_number)` +
            `&department_id=eq.${deptId}` +
            `&order=check_in_date.desc` +
            `&limit=${limit || 50}&offset=${offset || 0}`;
        if (nationalId) url += `&patients.national_id=ilike.*${encodeURIComponent(nationalId)}*`;
        if (createdBy)  url += `&created_by=eq.${encodeURIComponent(createdBy)}`;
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

    async function checkIn(deptId, patientId, checkInDate) {
        const headers = global.getHeaders ? global.getHeaders() : {};
        const uid = global.currentUser?.user?.id || null;
        return axios.post(`${SUPABASE_URL}/rest/v1/patient_admissions`, {
            department_id: deptId,
            patient_id: patientId,
            check_in_date: checkInDate || localISODate(),
            created_by: uid,
        }, { headers: { ...headers, Prefer: 'return=representation' } });
    }

    // Check-in date is locked/read-only in the UI right after registration
    // (see panelHTML's pencil-icon edit toggle below) — this is the only
    // path that can change it afterwards, and it's a deliberate, explicit
    // user action (edit icon → confirm), not something that happens by
    // accident while scrolling/clicking the active-patients list.
    async function updateCheckInDate(admissionId, newCheckInDate) {
        const headers = global.getHeaders ? global.getHeaders() : {};
        return axios.patch(`${SUPABASE_URL}/rest/v1/patient_admissions?id=eq.${admissionId}`, {
            check_in_date: newCheckInDate,
        }, { headers });
    }

    async function checkOut(admissionId, checkOutDate) {
        const headers = global.getHeaders ? global.getHeaders() : {};
        const uid = global.currentUser?.user?.id || null;
        return axios.patch(`${SUPABASE_URL}/rest/v1/patient_admissions?id=eq.${admissionId}`, {
            check_out_date: checkOutDate || localISODate(),
            checked_out_by: uid,
            checked_out_at: new Date().toISOString(),
        }, { headers });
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

    /* ── UI: shared check-in/check-out panel ──────────────────────────
     * Used by BOTH the standalone Admissions page (one tab per dept)
     * and the legacy _adm.open() modal (still here for any other module
     * that calls it directly, e.g. an ICU-bills "Manage Admissions"
     * button). Only one instance of each context ('modal' | 'page') is
     * ever visible at once, so state is kept per-context rather than
     * per-department — switching the page's active tab just swaps
     * `panelState.page.deptId` and re-renders into the same container. */
    const panelState = {
        modal: { deptId: null, containerId: 'admModalBody', searchTimeout: null },
        page:  { deptId: null, containerId: 'admissionsPageBody', searchTimeout: null },
    };

    function panelHTML(ctx, active) {
        return `
            <div class="mb-4 relative">
                <label class="block text-sm font-medium mb-2">بحث عن مريض لتسجيل الدخول</label>
                <input type="text" id="adm_${ctx}_search" placeholder="ابحث بالاسم / الرقم القومي / رقم الملف"
                       class="w-full p-2 border rounded-lg" autocomplete="off" oninput="window._admPanel.search('${ctx}')">
                <input type="hidden" id="adm_${ctx}_patientId">
                <div id="adm_${ctx}_dropdown" class="absolute z-50 w-full bg-white border rounded-lg shadow-lg max-h-60 overflow-y-auto hidden"></div>
            </div>
            <div class="mb-4 flex items-end gap-3">
                <div>
                    <label class="block text-sm font-medium mb-1">تاريخ الدخول</label>
                    <input type="date" id="adm_${ctx}_checkInDate" value="${localISODate()}" class="p-2 border rounded-lg">
                </div>
                <button onclick="window._admPanel.doCheckIn('${ctx}')" class="bg-indigo-600 hover:bg-indigo-700 text-white px-4 py-2 rounded-lg font-medium">
                    <i class="ri-login-box-line"></i> تسجيل دخول
                </button>
            </div>

            <hr class="my-4">

            <p class="text-sm font-semibold text-gray-600 mb-2">المرضى المقيمون حالياً (${active.length})</p>
            <div class="divide-y border rounded-lg">
                ${active.length ? active.map(a => `
                    <div class="p-3 flex items-center justify-between">
                        <div>
                            <div class="font-medium">${a.patients?.name || 'غير معروف'}</div>
                            <div class="text-xs text-gray-500 flex items-center gap-1.5">
                                <span>${a.patients?.national_id || '-'} - دخول</span>
                                <span id="adm_${ctx}_cid_view_${a.id}" class="font-medium text-gray-700">${a.check_in_date}</span>
                                <input type="date" id="adm_${ctx}_cid_edit_${a.id}" value="${a.check_in_date}"
                                       class="hidden p-0.5 border rounded text-xs">
                                <button id="adm_${ctx}_cid_editbtn_${a.id}" onclick="window._admPanel.editCheckIn('${ctx}', ${a.id})"
                                        class="text-gray-400 hover:text-indigo-600" title="تعديل تاريخ الدخول (لتصحيح خطأ فقط)">
                                    <i class="ri-pencil-line"></i>
                                </button>
                                <button id="adm_${ctx}_cid_savebtn_${a.id}" onclick="window._admPanel.saveCheckInEdit('${ctx}', ${a.id})"
                                        class="hidden text-emerald-600 hover:text-emerald-800 font-semibold">حفظ</button>
                                <button id="adm_${ctx}_cid_cancelbtn_${a.id}" onclick="window._admPanel.cancelCheckInEdit('${ctx}', ${a.id})"
                                        class="hidden text-gray-400 hover:text-gray-600">إلغاء</button>
                            </div>
                        </div>
                        <div class="flex items-center gap-2">
                            <input type="date" id="adm_${ctx}_out_${a.id}" value="${localISODate()}" class="p-1.5 border rounded text-sm">
                            <button onclick="window._admPanel.doCheckOut('${ctx}', ${a.id})" class="bg-rose-600 hover:bg-rose-700 text-white px-3 py-1.5 rounded-lg text-sm">
                                <i class="ri-logout-box-line"></i> تسجيل خروج
                            </button>
                        </div>
                    </div>
                `).join('') : '<div class="p-4 text-sm text-gray-400 text-center">لا يوجد مرضى مقيمون حالياً</div>'}
            </div>

            <hr class="my-4">

            <!-- Admissions history / records log — filters + table, see
                 renderHistoryTable() below. Filled async right after this
                 panel is inserted into the DOM. -->
            <div id="adm_${ctx}_historyRoot"></div>`;
    }

    async function renderPanel(ctx) {
        const st = panelState[ctx];
        const container = document.getElementById(st.containerId);
        if (!container) return;
        container.innerHTML = '<div class="text-center text-gray-400 py-6"><i class="ri-loader-4-line animate-spin text-2xl"></i></div>';
        const active = await fetchActiveAdmissions(st.deptId);
        container.innerHTML = panelHTML(ctx, active);
        // Fire-and-forget — fills #adm_<ctx>_historyRoot once resolved,
        // never blocks the (already-rendered) active-patients list above.
        initHistoryTable(ctx);
    }

    /* ── UI: admissions history / records table ────────────────────────
     * Per-context filter state (national ID / creator / date range) +
     * the current page of rows. Reset every time a department tab is
     * (re)opened via initHistoryTable(). */
    const HISTORY_PAGE_SIZE = 50;
    const historyState = {}; // ctx -> { deptId, nationalId, createdBy, from, to, offset, rows, totalCount }

    function historyFiltersHTML(ctx, creatorOptions) {
        const hs = historyState[ctx];
        return `
            <div class="flex flex-wrap items-end gap-3 mb-3">
                <div>
                    <label class="block text-xs font-medium mb-1 text-gray-600">الرقم القومي</label>
                    <input type="text" id="adm_${ctx}_f_nid" value="${hs.nationalId || ''}"
                           placeholder="ابحث بالرقم القومي" class="p-1.5 border rounded-lg text-sm w-44">
                </div>
                <div>
                    <label class="block text-xs font-medium mb-1 text-gray-600">سجّله</label>
                    <select id="adm_${ctx}_f_creator" class="p-1.5 border rounded-lg text-sm w-44">
                        <option value="">الكل</option>
                        ${creatorOptions.map(o => `<option value="${o.id}" ${hs.createdBy === o.id ? 'selected' : ''}>${o.label}</option>`).join('')}
                    </select>
                </div>
                <div>
                    <label class="block text-xs font-medium mb-1 text-gray-600">من تاريخ الدخول</label>
                    <input type="date" id="adm_${ctx}_f_from" value="${hs.from || ''}" class="p-1.5 border rounded-lg text-sm">
                </div>
                <div>
                    <label class="block text-xs font-medium mb-1 text-gray-600">إلى تاريخ الدخول</label>
                    <input type="date" id="adm_${ctx}_f_to" value="${hs.to || ''}" class="p-1.5 border rounded-lg text-sm">
                </div>
                <button onclick="window._admPanel.applyHistoryFilters('${ctx}')"
                        class="bg-indigo-600 hover:bg-indigo-700 text-white px-3 py-1.5 rounded-lg text-sm">
                    <i class="ri-search-line"></i> بحث
                </button>
                <button onclick="window._admPanel.clearHistoryFilters('${ctx}')"
                        class="bg-gray-100 hover:bg-gray-200 text-gray-600 px-3 py-1.5 rounded-lg text-sm">
                    مسح الفلاتر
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
            <div class="border rounded-lg overflow-x-auto">
                <table class="w-full text-sm">
                    <thead class="bg-gray-50">
                        <tr class="border-b">
                            <th class="text-right py-2 px-3 font-semibold text-gray-600">المريض</th>
                            <th class="text-right py-2 px-3 font-semibold text-gray-600">الرقم القومي</th>
                            <th class="text-right py-2 px-3 font-semibold text-gray-600">تاريخ الدخول</th>
                            <th class="text-right py-2 px-3 font-semibold text-gray-600">تاريخ الخروج</th>
                            <th class="text-right py-2 px-3 font-semibold text-gray-600">مدة الإقامة</th>
                            <th class="text-right py-2 px-3 font-semibold text-gray-600">سجّله</th>
                        </tr>
                    </thead>
                    <tbody class="divide-y">
                        ${rows.length ? rows.map(r => `
                            <tr>
                                <td class="py-2 px-3">${r.patients?.name || 'غير معروف'}</td>
                                <td class="py-2 px-3 text-gray-500">${r.patients?.national_id || '-'}</td>
                                <td class="py-2 px-3">${r.check_in_date}</td>
                                <td class="py-2 px-3">${r.check_out_date || '<span class="text-gray-300">—</span>'}</td>
                                <td class="py-2 px-3">${occupationCell(r.check_in_date, r.check_out_date)}</td>
                                <td class="py-2 px-3 text-gray-500">${r._creatorLabel || '-'}</td>
                            </tr>
                        `).join('') : `<tr><td colspan="6" class="py-6 text-center text-gray-400">لا توجد نتائج مطابقة</td></tr>`}
                    </tbody>
                </table>
            </div>
            <div class="flex items-center justify-between mt-2">
                <p class="text-xs text-gray-400">
                    ${hs.totalCount != null ? `عرض ${rows.length} من ${hs.totalCount}` : `عرض ${rows.length} سجل`}
                </p>
                ${(hs.totalCount == null || rows.length < hs.totalCount) ? `
                    <button onclick="window._admPanel.loadMoreHistory('${ctx}')" class="text-indigo-600 hover:text-indigo-800 text-sm font-medium">
                        تحميل المزيد <i class="ri-arrow-down-line"></i>
                    </button>` : ''}
            </div>`;
    }

    async function initHistoryTable(ctx) {
        const st = panelState[ctx];
        historyState[ctx] = { deptId: st.deptId, nationalId: '', createdBy: '', from: '', to: '', offset: 0, rows: [], totalCount: null };
        await loadHistoryPage(ctx, /* reset */ true);
    }

    async function loadHistoryPage(ctx, reset) {
        const root = document.getElementById(`adm_${ctx}_historyRoot`);
        if (!root) return;
        const hs = historyState[ctx];
        if (reset) {
            root.innerHTML = '<p class="text-sm font-semibold text-gray-600 mb-2">سجل الدخول والخروج</p><div class="text-center text-gray-400 py-4"><i class="ri-loader-4-line animate-spin"></i></div>';
        }
        const creatorOptions = await fetchCreatorOptions(hs.deptId);
        try {
            const { rows, totalCount } = await fetchAdmissionsFiltered(hs.deptId, {
                nationalId: hs.nationalId, createdBy: hs.createdBy, from: hs.from, to: hs.to,
                limit: HISTORY_PAGE_SIZE, offset: hs.offset,
            });
            const byId = {};
            creatorOptions.forEach(o => { byId[o.id] = o.label; });
            rows.forEach(r => { r._creatorLabel = r.created_by ? (byId[r.created_by] || `مستخدم ${String(r.created_by).slice(0, 8)}`) : '-'; });

            hs.rows = reset ? rows : hs.rows.concat(rows);
            hs.totalCount = totalCount;

            root.innerHTML = `
                <p class="text-sm font-semibold text-gray-600 mb-2">سجل الدخول والخروج</p>
                ${historyFiltersHTML(ctx, creatorOptions)}
                <div id="adm_${ctx}_historyTable">${historyTableHTML(ctx)}</div>`;
        } catch (e) {
            console.error('Admissions history load failed:', e);
            root.innerHTML = '<p class="text-sm font-semibold text-gray-600 mb-2">سجل الدخول والخروج</p><p class="text-sm text-rose-500">فشل تحميل السجل.</p>';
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
                        <div class="p-3 border-b cursor-pointer hover:bg-gray-100"
                             onclick="window._admPanel.selectPatient('${ctx}', ${p.id}, '${(p.name || '').replace(/'/g, "\\'")}', '${p.national_id || ''}')">
                            <div class="font-semibold">${p.name}</div>
                            <div class="text-sm text-gray-600">${p.national_id || '-'} ${p.patient_file_number ? '| ملف: ' + p.patient_file_number : ''}</div>
                        </div>`).join('')
                        : '<div class="p-3 text-gray-500">لا توجد نتائج</div>';
                    dropdown.classList.remove('hidden');
                } catch (e) {
                    console.error('Admissions patient search error:', e);
                    dropdown.innerHTML = '<div class="p-3 text-red-500">خطأ في البحث</div>';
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
            if (!patientId) { alert('ابحث واختر مريضاً أولاً.'); return; }
            if (!checkInDate) { alert('اختر تاريخ الدخول.'); return; }
            try {
                await checkIn(st.deptId, patientId, checkInDate);
                await renderPanel(ctx);
            } catch (e) {
                console.error('Check-in failed:', e);
                alert('فشل تسجيل الدخول: ' + (e.message || e));
            }
        },
        // ── Check-in date edit-lock ──────────────────────────────────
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
            if (!newDate) { alert('اختر تاريخاً صحيحاً.'); return; }
            if (!confirm(`تأكيد تعديل تاريخ الدخول إلى ${newDate}؟\nهذا التصحيح يُستخدم فقط لتصحيح خطأ حقيقي عند التسجيل.`)) return;
            try {
                await updateCheckInDate(admissionId, newDate);
                await renderPanel(ctx);
            } catch (e) {
                console.error('Check-in date edit failed:', e);
                alert('فشل تعديل تاريخ الدخول: ' + (e.message || e));
            }
        },
        async applyHistoryFilters(ctx) {
            const hs = historyState[ctx];
            if (!hs) return;
            hs.nationalId = (document.getElementById(`adm_${ctx}_f_nid`)?.value || '').trim();
            hs.createdBy  = document.getElementById(`adm_${ctx}_f_creator`)?.value || '';
            hs.from       = document.getElementById(`adm_${ctx}_f_from`)?.value || '';
            hs.to         = document.getElementById(`adm_${ctx}_f_to`)?.value || '';
            hs.offset = 0;
            await loadHistoryPage(ctx, true);
        },
        async clearHistoryFilters(ctx) {
            const hs = historyState[ctx];
            if (!hs) return;
            hs.nationalId = ''; hs.createdBy = ''; hs.from = ''; hs.to = ''; hs.offset = 0;
            await loadHistoryPage(ctx, true);
        },
        async loadMoreHistory(ctx) {
            const hs = historyState[ctx];
            if (!hs) return;
            hs.offset += HISTORY_PAGE_SIZE;
            await loadHistoryPage(ctx, false);
        },
        async doCheckOut(ctx, admissionId) {
            const dateInput = document.getElementById(`adm_${ctx}_out_${admissionId}`);
            const checkOutDate = dateInput ? dateInput.value : localISODate();
            if (!confirm('تأكيد تسجيل الخروج بتاريخ ' + checkOutDate + '؟')) return;
            try {
                await checkOut(admissionId, checkOutDate);
                await renderPanel(ctx);
            } catch (e) {
                console.error('Check-out failed:', e);
                alert('فشل تسجيل الخروج: ' + (e.message || e));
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
        div.className = 'fixed inset-0 bg-black/40 z-[999] hidden flex items-center justify-center p-4';
        div.innerHTML = `
        <div class="bg-white rounded-xl shadow-xl w-full max-w-2xl max-h-[85vh] overflow-y-auto">
            <div class="p-5 border-b flex items-center justify-between">
                <h3 class="text-lg font-bold" id="admModalTitle">Admissions</h3>
                <button onclick="window._adm.close()" class="text-gray-400 hover:text-gray-700"><i class="ri-close-line text-xl"></i></button>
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
            <div class="bg-white rounded-xl shadow p-6">
                <h2 class="text-lg font-bold text-gray-800 mb-4">
                    <i class="ri-hotel-bed-line text-indigo-500"></i>
                    تسجيل حالات الدخول والخروج
                </h2>
                <div class="flex gap-2 border-b mb-4" id="admissionsTabs">
                    ${DEPT_TABS.map((t, i) => `
                        <button class="adm-tab px-4 py-2 text-sm font-medium border-b-2 ${i === 0 ? 'border-indigo-600 text-indigo-700' : 'border-transparent text-gray-500 hover:text-gray-700'}"
                                data-dept="${t.key}" onclick="window._admPage.switchTab('${t.key}', this)">
                            ${t.label}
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
                b.classList.remove('border-indigo-600', 'text-indigo-700');
                b.classList.add('border-transparent', 'text-gray-500');
            });
            if (btnEl) {
                btnEl.classList.add('border-indigo-600', 'text-indigo-700');
                btnEl.classList.remove('border-transparent', 'text-gray-500');
            }
            const container = document.getElementById('admissionsPageBody');
            const deptId = deptIdByName(deptName);
            if (!deptId) {
                if (container) container.innerHTML = `<div class="p-4 text-sm text-rose-600">
                    القسم "${deptName}" غير موجود في جدول departments — تحقق من اسم القسم في SUPPORTED_DEPTS.
                </div>`;
                return;
            }
            panelState.page.deptId = deptId;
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
        getDeptId,
        SUPPORTED_DEPTS,
    };

    /* ── Page entry point (called by loader.js navigateTo) ──────────── */
    global.loadAdmissions = renderAdmissionsPage;
    global.admissionsReady = true;
})(window);