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
 *      per department: the 3 ordinary pharmacy departments (outpatient,
 *      inpatient, daycare) at full revenue, plus each of the 8 mixed-service
 *      departments' entries explicitly tagged service_type = 'دواء'.
 */
(function () {
    'use strict';

    const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';
    const MED_KEYWORDS = ['داي كير', 'صيدلية الخارجي', 'صيدلية الداخلي'];
    // Any entry tagged with this service_type (from the 8 mixed-service depts —
    // ICU, BMT, ER, Economic, Surgery, Pediatrics, Inpatient Oncology, Outpatient
    // Clinics — see revenue.js) is ALSO medication spend, on top of the pharmacy
    // departments above. Both are summed into medRevenue so "total medication
    // dispensed" reflects reality, not just what pharmacy departments recorded.
    const MED_SERVICE_TYPE = 'دواء';

    // The 8 departments where a single bill can carry different service types
    // (ICU, BMT, ER, Economic, Surgery, Pediatrics, Inpatient Oncology,
    // Outpatient Clinics — see revenue.js "نوع الخدمة" field).
    const SERVICE_TYPE_DEPTS = [
        'العناية المركزة', 'زرع النخاع', 'الطوارئ', 'الاقتصادي',
        'الجراحة', 'الأطفال', 'قسم الداخلي أورام', 'العيادات الخارجية',
    ];
    // Ordinary pharmacy departments, labeled individually (not lumped together)
    // so the new breakdown table can show each one on its own row.
    const PHARMACY_DEPTS = [
        { key: 'صيدلية الخارجي', label: 'Outpatient Pharmacy' },
        { key: 'صيدلية الداخلي', label: 'Inpatient Pharmacy'  },
        { key: 'داي كير',        label: 'Daycare Pharmacy'    },
    ];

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
    function normalizedCatName(catId) {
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
    };
    let shellReady = false;

    /* ── Kept for full-data Excel export (window._db.exportExcel / exportCompareExcel) ── */
    let lastMetrics     = null;
    let lastPeriodLabel = '';
    let lastCompare     = null;   // { mA, mB, daysA, daysB, labelA, labelB }

    /* ── Utilities ── */
    function isMedDept(name) { return MED_KEYWORDS.some(k => (name || '').includes(k)); }
    function isEconomyDept(name) { return (name || '').includes('الاقتصادي'); }
    function deptColor(idx)  { return PALETTE[idx % PALETTE.length]; }
    function deptName(id)    { const d = depts.find(d => d.id === id); return d ? d.name_ar : 'Unknown'; }
    function catName(id)     { const c = cats.find(c => c.id === id); return c ? c.category_name : 'Uncategorized'; }
    function fmt(n)          { return Math.round(n || 0).toLocaleString('en-US'); }
    function fmtDate(s)      { return new Date(s + 'T00:00:00').toLocaleDateString('en-GB', { month: 'short', day: 'numeric' }); }
    function fmtDateFull(s)  { return new Date(s + 'T00:00:00').toLocaleDateString('en-GB', { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' }); }
    function today()         { return new Date().toISOString().slice(0, 10); }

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
                return { from: f.toISOString().slice(0, 10), to: t };
            }
            case 'month': {
                const f = new Date(now.getFullYear(), now.getMonth(), 1);
                return { from: f.toISOString().slice(0, 10), to: t };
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

    /* ── Compute all metrics from raw entries ── */
    function computeMetrics(rawEntries) {
        const deptMap = {};
        const dayMap  = {};
        const catMap  = {};   // financial_category_id → { revenue, patients:Set }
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

        rawEntries.forEach(e => {
            const deptId   = e.sub_department_id || e.department_id;
            const isDirect = !e.sub_department_id || (e.department_id === e.sub_department_id);
            const date     = e.revenue_date;
            const val      = e.total_value || 0;
            const pid      = e.patient_id;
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
                    if (!catMap[cKey]) catMap[cKey] = { revenue: 0, patients: new Set() };
                    catMap[cKey].revenue += val;
                    if (pid) catMap[cKey].patients.add(pid);
                }

                // Economy → real-department attribution (informational only).
                // This entry's `val` was already counted above into
                // deptMap[deptId].revenue / totalRevenue (deptId = Economy here).
                // We do NOT add it again anywhere — we only mirror it into a
                // separate bucket keyed by the department that actually
                // delivered the service, so that department's card can show
                // "X EGP via Economy" alongside its own real total.
                if (isEconomyDept(deptName(deptId)) && e.economy_actual_department_id) {
                    const realId = e.economy_actual_department_id;
                    economyContribByDept[realId] = (economyContribByDept[realId] || 0) + val;
                    if (pid) {
                        if (!economyContribPatsByDept[realId]) economyContribPatsByDept[realId] = new Set();
                        economyContribPatsByDept[realId].add(pid);
                    }
                }

                dayMap[date].revenue += val;
            }
        });

        const deptList = Object.entries(deptMap)
            .map(([id]) => {
                const d = deptMap[id];
                const nid = parseInt(id);
                return {
                    id: nid, name: deptName(nid),
                    revenue: d.revenue, patients: d.patients.size,
                    dailyRev: d.dailyRev,
                    dailyPats: Object.fromEntries(Object.entries(d.dailyPats).map(([dt, s]) => [dt, s.size])),
                    isMed: isMedDept(deptName(nid)),
                    // Informational — services this dept delivered for economy
                    // patients, whose revenue is already counted under Economy.
                    // NOT part of `revenue` above and NOT part of totalRevenue.
                    economyContribution: economyContribByDept[nid] || 0,
                    economyContribPatients: economyContribPatsByDept[nid] ? economyContribPatsByDept[nid].size : 0,
                };
            });

        // A department can have economy-attributed services with ZERO direct
        // revenue of its own in this period (e.g. it only ever treats economy
        // patients). Such a department wouldn't otherwise appear at all — add
        // it here with revenue: 0 so its economy contribution is still visible.
        Object.keys(economyContribByDept).forEach(realIdStr => {
            const realId = parseInt(realIdStr);
            if (!deptList.some(d => d.id === realId)) {
                deptList.push({
                    id: realId, name: deptName(realId),
                    revenue: 0, patients: 0, dailyRev: {}, dailyPats: {},
                    isMed: isMedDept(deptName(realId)),
                    economyContribution: economyContribByDept[realId] || 0,
                    economyContribPatients: economyContribPatsByDept[realId] ? economyContribPatsByDept[realId].size : 0,
                });
            }
        });

        deptList.sort((a, b) => b.revenue - a.revenue);

        const catList = Object.entries(catMap)
            .map(([name, c]) => ({
                id: name, name: name,
                revenue: c.revenue, patients: c.patients.size,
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

        /* ── Medication breakdown by department ──────────────────────────────
         * One row per source of medication revenue:
         *   · The 3 ordinary pharmacy departments (outpatient / inpatient /
         *     daycare) — their ENTIRE revenue counts as medication.
         *   · Each of the 8 mixed-service departments (ICU, BMT, ER, Economic,
         *     Surgery, Pediatrics, Inpatient Oncology, Outpatient Clinics) —
         *     ONLY the portion of their entries explicitly tagged
         *     service_type = 'دواء'.
         * This lets the dashboard show exactly which department each medication
         * pound came from, instead of one lumped medication total.
         * ───────────────────────────────────────────────────────────────── */
        const medByDept = [];

        PHARMACY_DEPTS.forEach(pd => {
            const deptObj = depts.find(d => d.name_ar === pd.key);
            const id   = deptObj ? deptObj.id : null;
            const rec  = id !== null ? deptMap[id] : null;
            medByDept.push({
                id, name: pd.label, source: 'pharmacy',
                revenue: rec ? rec.revenue : 0,
                patients: rec ? rec.patients.size : 0,
            });
        });

        SERVICE_TYPE_DEPTS.forEach(deptNameAr => {
            const deptObj = depts.find(d => d.name_ar === deptNameAr);
            const id   = deptObj ? deptObj.id : null;
            const rev  = (id !== null && svcTypeByDept[id]) ? (svcTypeByDept[id][MED_SERVICE_TYPE] || 0) : 0;
            const pats = (id !== null && svcTypeByDeptPats[id] && svcTypeByDeptPats[id][MED_SERVICE_TYPE])
                ? svcTypeByDeptPats[id][MED_SERVICE_TYPE].size : 0;
            medByDept.push({
                id, name: deptNameAr, source: 'tagged',
                revenue: rev, patients: pats,
            });
        });

        medByDept.sort((a, b) => b.revenue - a.revenue);
        const medByDeptTotal = medByDept.reduce((s, d) => s + d.revenue, 0);

        return {
            totalRevenue, totalPatients: totalPatients.size, activeDepts,
            refundedCount, refundedValue,
            catList,
            medRevenue, medFromPharmacy, medFromServiceType, medPct, avgDaily, stdDaily, bestDay, worstDay,
            trendPct, dayList, deptList,
            todayRevenue: todayRev, todayPatients: todayPats, revPerPat,
            medByDept, medByDeptTotal,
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
</style>

<!-- ══ HEADER ══ -->
<div class="flex flex-wrap gap-3 items-start justify-between mb-5">
    <div>
        <h2 class="text-2xl font-bold text-gray-800 flex items-center gap-2">
            <span class="inline-block w-1 h-7 rounded-full bg-indigo-500"></span>
            Revenue Dashboard
        </h2>
        <p class="text-xs text-gray-400 mt-1 ml-3">Period: <strong>${from}</strong> → <strong>${to}</strong></p>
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
        <button onclick="window._db.toggleCompare()"
            class="px-4 py-1.5 rounded-full text-sm font-medium flex items-center gap-1 shadow-sm border
                   ${state.compareMode
                       ? 'bg-rose-600 text-white border-rose-700 hover:bg-rose-700'
                       : 'bg-white text-rose-600 border-rose-300 hover:bg-rose-50'}">
            <i class="ri-scales-3-line"></i> Compare Periods</button>
        <button id="dbExportBtn" onclick="window._db.exportExcel()"
            class="px-4 py-1.5 rounded-full text-sm font-medium bg-emerald-600 text-white hover:bg-emerald-700 flex items-center gap-1 shadow-sm">
            <i class="ri-file-excel-2-line"></i> Export Excel</button>
    </div>
</div>

<!-- ══ COMPARE INPUTS (shown when compare mode active) ══ -->
${state.compareMode ? `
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
    }

    /* ── KPI tiles ── */
    function renderKPIs(m) {
        const el = document.getElementById('dbKPIs');
        if (!el) return;
        const ti = m.trendPct, ta = Math.abs(ti).toFixed(1);
        const tClass = ti > 0 ? 't-up' : ti < 0 ? 't-dn' : 't-nt';
        const tIcon  = ti > 0 ? '↑' : ti < 0 ? '↓' : '→';

        const tiles = [
            { icon: 'ri-money-dollar-circle-fill', bg: 'from-indigo-500 to-indigo-700',
              val: fmt(m.totalRevenue), unit: 'EGP', label: 'Total Direct Revenue' },
            { icon: 'ri-user-heart-fill', bg: 'from-emerald-500 to-emerald-700',
              val: m.totalPatients.toLocaleString('en-US'), unit: 'patients', label: 'Unique Patients (all types)' },
            { icon: 'ri-building-4-fill', bg: 'from-violet-500 to-violet-700',
              val: m.activeDepts.toLocaleString('en-US'), unit: 'active', label: 'Active Departments' },
            { icon: 'ri-capsule-fill', bg: 'from-teal-500 to-teal-700',
              val: m.medPct.toFixed(1) + '%', unit: fmt(m.medRevenue) + ' EGP', label: 'Pharmacy Revenue Share' },
            { icon: 'ri-calendar-2-fill', bg: 'from-amber-500 to-amber-700',
              val: fmt(m.todayRevenue), unit: m.todayPatients.toLocaleString('en-US') + ' patients today', label: "Today's Revenue (EGP)" },
            { icon: 'ri-line-chart-fill', bg: 'from-slate-600 to-slate-800',
              val: `<span class="${tClass}">${tIcon} ${ta}%</span>`, unit: 'first vs second half', label: 'Period Trend' },
            { icon: 'ri-refund-2-line', bg: m.refundedCount > 0 ? 'from-rose-500 to-rose-700' : 'from-gray-400 to-gray-600',
              val: m.refundedCount.toLocaleString('en-US'), unit: fmt(m.refundedValue) + ' EGP excluded', label: 'Refunded Entries' },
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
    function renderCatSection(m) {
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
        const rows = m.catList.map((c, i) => {
            const share = m.totalRevenue > 0 ? (c.revenue / m.totalRevenue * 100) : 0;
            const color = PALETTE[i % PALETTE.length];
            return `
            <tr class="db-sparkrow border-b border-gray-50">
                <td class="py-2 px-2 text-sm text-gray-700 flex items-center gap-2">
                    <span class="w-2.5 h-2.5 rounded-full flex-shrink-0" style="background:${color}"></span>
                    ${c.name}
                </td>
                <td class="py-2 px-2 text-sm font-bold text-indigo-700 text-right">${fmt(c.revenue)}</td>
                <td class="py-2 px-2 text-sm text-gray-500 text-right">${c.patients.toLocaleString('en-US')}</td>
                <td class="py-2 px-2 text-right">
                    <div class="flex items-center justify-end gap-1">
                        <div class="w-16 bg-gray-100 rounded-full h-1.5">
                            <div class="h-1.5 rounded-full" style="width:${share.toFixed(0)}%;background:${color}"></div>
                        </div>
                        <span class="text-xs text-gray-500">${share.toFixed(1)}%</span>
                    </div>
                </td>
            </tr>`;
        }).join('');
        tbl.querySelector('tbody').innerHTML = rows;
    }

    /* ── Medication-by-department table ── */
    function renderMedByDeptTable(m) {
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
                <td class="py-2 px-2 text-sm font-bold text-emerald-700 text-right">${fmt(d.revenue)}</td>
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
    function renderDeptCards(m) {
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
            return `
            <div class="db-dept-card bg-gray-50 rounded-xl p-3 ${active ? 'dd-active' : ''}"
                 onclick="window._db.openDeep(${dept.id})">
                ${dept.isMed ? '<span class="absolute top-2 left-2 text-xs bg-emerald-100 text-emerald-700 px-1.5 rounded-full">Pharmacy</span>' : ''}
                <div class="font-semibold text-gray-800 text-sm leading-tight mb-1 pr-1" style="min-height:2.5rem">
                    ${dept.name}
                </div>
                <div class="flex justify-between items-center mb-2">
                    <div class="text-lg font-bold text-gray-900">${fmt(dept.revenue)}</div>
                    <span class="${tCls} font-bold text-sm">${tIcon}${chg !== null ? Math.abs(chg).toFixed(0) + '%' : ''}</span>
                </div>
                <div class="text-xs text-gray-400 mb-2">EGP direct · ${dept.patients.toLocaleString('en-US')} unique patients</div>
                ${dept.economyContribution > 0 ? `
                <div class="text-xs text-sky-700 bg-sky-50 border border-sky-200 rounded px-1.5 py-0.5 mb-2 inline-block">
                    📍 +${fmt(dept.economyContribution)} EGP via Economy (${dept.economyContribPatients} patients) — not in total
                </div>` : ''}
                <div class="w-full bg-gray-200 rounded-full h-1.5">
                    <div class="h-1.5 rounded-full" style="width:${bar}%;background:${color}"></div>
                </div>
                <div class="text-xs text-gray-400 mt-1">${bar}% of total · <span class="text-indigo-400">click to expand ↓</span></div>
            </div>`;
        }).join('');
    }

    /* ── Deep dive (expanded dept panel) ── */
    function renderDeepDive(deptId, m) {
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

        body.innerHTML = `
        <!-- Deep dive KPI row -->
        <div class="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-3 mb-5">
            <div class="db-deep-stat bg-indigo-50 border border-indigo-100">
                <div class="text-lg font-bold text-indigo-700">${fmt(dept.revenue)}</div>
                <div class="text-xs text-gray-500 mt-0.5">Total Direct Revenue (EGP)</div>
            </div>
            <div class="db-deep-stat bg-emerald-50 border border-emerald-100">
                <div class="text-lg font-bold text-emerald-700">${dept.patients.toLocaleString('en-US')}</div>
                <div class="text-xs text-gray-500 mt-0.5">Unique Patients</div>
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
                <div class="text-lg font-bold text-sky-700">+${fmt(dept.economyContribution)}</div>
                <div class="text-xs text-gray-500 mt-0.5">Via Economy — ${dept.economyContribPatients} patients (recorded under Economy, not counted here)</div>
            </div>
            <div class="db-deep-stat bg-gray-100 border border-gray-200">
                <div class="text-lg font-bold text-gray-700">${fmt(dept.revenue + dept.economyContribution)}</div>
                <div class="text-xs text-gray-500 mt-0.5">True Workload (Direct + Economy, informational)</div>
            </div>` : ''}
        </div>
        ${dept.economyContribution > 0 ? `
        <div class="text-xs text-sky-700 bg-sky-50 border border-sky-200 rounded-lg px-3 py-2 mb-4">
            📍 This department delivered <strong>${fmt(dept.economyContribution)} EGP</strong> worth of services to
            <strong>${dept.economyContribPatients}</strong> economy-status patient(s) in this period. That money is
            already counted once under the "الاقتصادي" department's total — it is shown here only so you can see
            this department's real workload, and is <strong>not</strong> added into any revenue total.
        </div>` : ''}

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
    function renderComparePanel(mA, mB, daysA, daysB, labelA, labelB) {
        const panel = document.getElementById('dbCompare');
        if (!panel) return;

        const fmt  = n => (n || 0).toLocaleString('en-US', { maximumFractionDigits: 0 });
        const fmtF = n => (n || 0).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

        /* Normalized (per-day) summary metrics */
        const avgRevA   = mA.totalRevenue  / daysA;
        const avgRevB   = mB.totalRevenue  / daysB;
        const avgPatsA  = mA.totalPatients / daysA;
        const avgPatsB  = mB.totalPatients / daysB;
        const rppA      = mA.totalPatients ? mA.totalRevenue / mA.totalPatients : 0;
        const rppB      = mB.totalPatients ? mB.totalRevenue / mB.totalPatients : 0;

        /* Per-dept normalized comparison */
        const deptMapB  = Object.fromEntries((mB.deptList || []).map(d => [d.id, d]));
        const deptCmp   = (mA.deptList || []).map(dA => {
            const dB = deptMapB[dA.id] || { revenue: 0, patients: 0, dailyPats: {} };
            const aRev  = dA.revenue / daysA;
            const bRev  = dB.revenue / daysB;
            const aPats = Object.values(dA.dailyPats || {}).reduce((s, v) => s + v, 0) / daysA;
            const bPats = Object.values(dB.dailyPats || {}).reduce((s, v) => s + v, 0) / daysB;
            return { id: dA.id, name: deptName(dA.id), aRev, bRev, aPats, bPats, diff: aRev - bRev };
        });
        /* Add depts only in B */
        const deptIdsA = new Set((mA.deptList || []).map(d => d.id));
        (mB.deptList || []).filter(d => !deptIdsA.has(d.id)).forEach(dB => {
            const bRev  = dB.revenue / daysB;
            const bPats = Object.values(dB.dailyPats || {}).reduce((s, v) => s + v, 0) / daysB;
            deptCmp.push({ id: dB.id, name: deptName(dB.id), aRev: 0, bRev, aPats: 0, bPats, diff: -bRev });
        });
        deptCmp.sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff));

        /* Auto-insights */
        const ovChg = avgRevB > 0 ? ((avgRevA - avgRevB) / avgRevB * 100) : 0;
        const improved = deptCmp.filter(d => d.diff > 0).length;
        const declined = deptCmp.filter(d => d.diff < 0).length;
        const topGain  = [...deptCmp].filter(d => d.diff > 0)[0];
        const topDrop  = [...deptCmp].filter(d => d.diff < 0).sort((a, b) => a.diff - b.diff)[0];
        const patsChg  = avgPatsB > 0 ? ((avgPatsA - avgPatsB) / avgPatsB * 100) : 0;
        const rppChg   = rppB > 0 ? ((rppA - rppB) / rppB * 100) : 0;

        const insights = [];
        if (Math.abs(ovChg) >= 0.1)
            insights.push(`Overall revenue per day <strong>${ovChg >= 0 ? 'increased' : 'decreased'} by ${Math.abs(ovChg).toFixed(1)}%</strong> — Period A averaged ${fmtF(avgRevA)} vs ${fmtF(avgRevB)} EGP/day in Period B.`);
        else
            insights.push('Overall revenue per day was <strong>essentially unchanged</strong> between the two periods.');
        if (topGain) insights.push(`Top improving department: <strong>${topGain.name}</strong> — ${fmtF(topGain.aRev)} vs ${fmtF(topGain.bRev)} EGP/day (${topGain.bRev > 0 ? '+' + ((topGain.diff / topGain.bRev) * 100).toFixed(1) + '%' : 'new activity'}).`);
        if (topDrop) insights.push(`Top declining department: <strong>${topDrop.name}</strong> — ${fmtF(topDrop.aRev)} vs ${fmtF(topDrop.bRev)} EGP/day (${topDrop.bRev > 0 ? ((topDrop.diff / topDrop.bRev) * 100).toFixed(1) + '%' : 'no activity in A'}).`);
        if (improved || declined) insights.push(`Across all departments: ${improved} improved, ${declined} declined, ${deptCmp.length - improved - declined} unchanged.`);
        if (Math.abs(patsChg) >= 0.5)
            insights.push(`Patient volume per day ${patsChg >= 0 ? 'increased' : 'decreased'} by ${Math.abs(patsChg).toFixed(1)}% — ${fmtF(avgPatsA)} vs ${fmtF(avgPatsB)} avg/day.`);
        if (rppA && rppB)
            insights.push(`Revenue per patient ${rppChg >= 0 ? 'rose' : 'fell'} from ${fmt(rppB)} → ${fmt(rppA)} EGP (${rppChg >= 0 ? '+' : ''}${rppChg.toFixed(1)}%).`);
        if (mA.bestDay?.date && mB.bestDay?.date)
            insights.push(`Best single day — A: ${mA.bestDay.date} (${fmt(mA.bestDay.revenue)} EGP) · B: ${mB.bestDay.date} (${fmt(mB.bestDay.revenue)} EGP).`);
        if (mA.refundedCount || mB.refundedCount)
            insights.push(`Refunded entries excluded — A: ${mA.refundedCount} entries (${fmt(mA.refundedValue)} EGP) · B: ${mB.refundedCount} entries (${fmt(mB.refundedValue)} EGP).`);

        /* Summary KPI rows */
        const rows = [
            { label: 'Total Revenue (EGP)',      vA: fmt(mA.totalRevenue),    vB: fmt(mB.totalRevenue),    nA: mA.totalRevenue,    nB: mB.totalRevenue,    inv: false, note: 'raw totals (not normalized)' },
            { label: 'Avg Daily Revenue (EGP)',   vA: fmtF(avgRevA),           vB: fmtF(avgRevB),           nA: avgRevA,            nB: avgRevB,            inv: false, note: '★ best metric for fair comparison' },
            { label: 'Total Unique Patients',     vA: fmt(mA.totalPatients),   vB: fmt(mB.totalPatients),   nA: mA.totalPatients,   nB: mB.totalPatients,   inv: false, note: '' },
            { label: 'Avg Patients / Day',        vA: fmtF(avgPatsA),          vB: fmtF(avgPatsB),          nA: avgPatsA,           nB: avgPatsB,           inv: false, note: 'normalized' },
            { label: 'Revenue / Patient (EGP)',   vA: fmt(rppA),               vB: fmt(rppB),               nA: rppA,               nB: rppB,               inv: false, note: '' },
            { label: 'Active Departments',        vA: mA.activeDepts,          vB: mB.activeDepts,          nA: mA.activeDepts,     nB: mB.activeDepts,     inv: false, note: '' },
            { label: 'Best Day Revenue (EGP)',    vA: fmt(mA.bestDay?.revenue||0), vB: fmt(mB.bestDay?.revenue||0), nA: mA.bestDay?.revenue||0, nB: mB.bestDay?.revenue||0, inv: false, note: '' },
            { label: 'Refunded Entries',          vA: mA.refundedCount,        vB: mB.refundedCount,        nA: mA.refundedCount,   nB: mB.refundedCount,   inv: true,  note: 'lower is better' },
        ];

        /* Chart data — top 10 depts by max of aRev/bRev (larger = clearer, fewer = no overflow) */
        const chartDepts = deptCmp.slice(0, 10);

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
            <button onclick="window._db.closeCompare()"
                class="text-white/70 hover:text-white text-sm px-3 py-1 border border-white/30 rounded-full">✕ Close</button>
        </div>
    </div>

    <!-- Summary table -->
    <div class="p-4 overflow-x-auto">
        <p class="text-xs text-gray-400 font-semibold uppercase tracking-wide mb-3">
            ★ Normalized metrics (avg / day) give the most accurate comparison when periods differ in length.
        </p>
        <table class="w-full text-sm">
            <thead>
                <tr class="border-b-2 border-gray-200">
                    <th class="text-left py-2.5 px-2 font-semibold text-gray-600 w-56">Metric</th>
                    <th class="text-right py-2.5 px-3 font-bold bg-indigo-100 text-indigo-800 rounded-tl-lg">
                        Period A&nbsp;<span class="font-normal opacity-70">(${daysA}d)</span>
                    </th>
                    <th class="text-right py-2.5 px-3 font-bold bg-rose-100 text-rose-800 rounded-tr-lg">
                        Period B&nbsp;<span class="font-normal opacity-70">(${daysB}d)</span>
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
                        <td class="py-2.5 px-3 text-right font-bold text-indigo-800 bg-indigo-50">${r.vA}</td>
                        <td class="py-2.5 px-3 text-right font-bold text-rose-700 bg-rose-50">${r.vB}</td>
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
            Avg Daily Revenue by Department (EGP/day) — top 10 &nbsp;
            <span class="normal-case font-normal">
                <span class="inline-block w-3 h-3 rounded-sm bg-indigo-500 align-middle mr-1"></span>Period A&nbsp;&nbsp;
                <span class="inline-block w-3 h-3 rounded-sm bg-rose-500 align-middle mr-1"></span>Period B
            </span>
        </p>
        <div style="position:relative; height:380px;">
            <canvas id="dbCmpChart"></canvas>
        </div>
    </div>

    <!-- Dept detail table — full width, larger text -->
    <div class="p-4 border-t border-gray-100">
        <p class="text-xs text-gray-500 font-semibold uppercase tracking-wide mb-3">All Departments — sorted by biggest revenue impact</p>
        <div class="overflow-y-auto rounded-lg border border-gray-100" style="max-height:400px">
            <table class="w-full text-sm">
                <thead class="sticky top-0 bg-white shadow-sm">
                    <tr class="border-b border-gray-200">
                        <th class="text-left py-2.5 px-3 font-semibold text-gray-600">Department</th>
                        <th class="text-right py-2.5 px-3 font-semibold bg-indigo-50 text-indigo-700">A Rev/day (EGP)</th>
                        <th class="text-right py-2.5 px-3 font-semibold bg-rose-50 text-rose-700">B Rev/day (EGP)</th>
                        <th class="text-right py-2.5 px-3 font-semibold text-gray-500">Δ %</th>
                        <th class="text-right py-2.5 px-3 font-semibold bg-indigo-50 text-indigo-700">A Pts/day</th>
                        <th class="text-right py-2.5 px-3 font-semibold bg-rose-50 text-rose-700">B Pts/day</th>
                    </tr>
                </thead>
                <tbody class="divide-y divide-gray-50">
                    ${deptCmp.map((d, idx) => {
                        const revChg = d.bRev > 0
                            ? ((d.aRev - d.bRev) / d.bRev * 100).toFixed(1)
                            : (d.aRev > 0 ? 'New' : '—');
                        const revCl  = d.aRev >= d.bRev ? 't-up' : 't-dn';
                        const revStr = typeof revChg === 'string' ? revChg : `${+revChg >= 0 ? '+' : ''}${revChg}%`;
                        const rowBg  = idx % 2 === 0 ? '' : 'bg-gray-50/50';
                        return `<tr class="hover:bg-indigo-50/30 ${rowBg}">
                            <td class="py-2.5 px-3 font-medium text-gray-800" title="${d.name}">${d.name}</td>
                            <td class="py-2.5 px-3 text-right font-bold bg-indigo-50/50 text-indigo-800">${fmtF(d.aRev)}</td>
                            <td class="py-2.5 px-3 text-right font-bold bg-rose-50/50 text-rose-700">${fmtF(d.bRev)}</td>
                            <td class="py-2.5 px-3 text-right font-bold text-base ${d.aRev===d.bRev?'t-nt':revCl}">${revStr}</td>
                            <td class="py-2.5 px-3 text-right bg-indigo-50/50 text-indigo-700">${fmtF(d.aPats)}</td>
                            <td class="py-2.5 px-3 text-right bg-rose-50/50 text-rose-700">${fmtF(d.bPats)}</td>
                        </tr>`;
                    }).join('')}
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
        const headerRow = ws.addRow(['Department', 'Revenue (EGP)', 'Patients', 'Is Medication Dept']);
        styleHeaderRow(headerRow);
        m.deptList.forEach(d => ws.addRow([d.name, Math.round(d.revenue), d.patients, d.isMed ? 'Yes' : 'No']));
        autoWidth(ws, [34, 18, 12, 16]);
        return ws;
    }

    function addCategorySheet(wb, m) {
        const ws = wb.addWorksheet('Financial Categories');
        const headerRow = ws.addRow(['Category', 'Revenue (EGP)', 'Patients']);
        styleHeaderRow(headerRow);
        m.catList.forEach(c => ws.addRow([c.name, Math.round(c.revenue), c.patients]));
        autoWidth(ws, [34, 18, 12]);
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
        addCategorySheet(wb, m);
        addMedByDeptSheet(wb, m);
        addDailySheet(wb, m);
        await addChartsSheet(
            wb,
            ['revByDept', 'patDist', 'trend', 'med', 'top5', 'cat'],
            ['Revenue by Department', 'Patient Distribution', 'Revenue Trend', 'Medication vs Other Revenue', 'Top 5 Departments', 'Revenue by Category']
        );

        const buffer = await wb.xlsx.writeBuffer();
        downloadWorkbookBuffer(buffer, `${filenamePrefix}_${new Date().toISOString().slice(0, 10)}.xlsx`);
    }

    async function exportCompareWorkbook() {
        if (!lastCompare) { window.showToast ? window.showToast('Run a comparison first', 'error') : alert('Run a comparison first'); return; }
        const ExcelJS = await ensureExcelJS();
        if (!ExcelJS) { window.showToast ? window.showToast('Excel export library failed to load', 'error') : alert('Excel export library failed to load'); return; }
        const { mA, mB, daysA, daysB, labelA, labelB } = lastCompare;
        const wb = new ExcelJS.Workbook();
        wb.creator = 'Revenue Dashboard';
        wb.created = new Date();

        const ws = wb.addWorksheet('Comparison Summary');
        ws.mergeCells('A1:D1');
        ws.getCell('A1').value = `Period Comparison — A: ${labelA}  vs  B: ${labelB}`;
        ws.getCell('A1').font = { bold: true, size: 14 };
        ws.addRow([]);
        const hdr = ws.addRow(['Metric', `Period A (${daysA}d)`, `Period B (${daysB}d)`, 'Diff (A-B)']);
        styleHeaderRow(hdr);
        const avgRevA = mA.totalRevenue / daysA, avgRevB = mB.totalRevenue / daysB;
        const avgPatsA = mA.totalPatients / daysA, avgPatsB = mB.totalPatients / daysB;
        const rows = [
            ['Total Revenue (EGP)', Math.round(mA.totalRevenue), Math.round(mB.totalRevenue), Math.round(mA.totalRevenue - mB.totalRevenue)],
            ['Avg Daily Revenue (EGP)', Math.round(avgRevA), Math.round(avgRevB), Math.round(avgRevA - avgRevB)],
            ['Total Patients', mA.totalPatients, mB.totalPatients, mA.totalPatients - mB.totalPatients],
            ['Avg Daily Patients', avgPatsA.toFixed(1), avgPatsB.toFixed(1), (avgPatsA - avgPatsB).toFixed(1)],
            ['Medication Revenue (EGP)', Math.round(mA.medRevenue), Math.round(mB.medRevenue), Math.round(mA.medRevenue - mB.medRevenue)],
            ['Revenue per Patient (EGP)', Math.round(mA.revPerPat), Math.round(mB.revPerPat), Math.round(mA.revPerPat - mB.revPerPat)],
        ];
        rows.forEach(r => ws.addRow(r));
        autoWidth(ws, [30, 20, 20, 20]);

        /* Per-department comparison */
        const ws2 = wb.addWorksheet('Departments A vs B');
        const hdr2 = ws2.addRow(['Department', 'Revenue A (EGP)', 'Revenue B (EGP)', 'Diff (EGP)']);
        styleHeaderRow(hdr2);
        const deptMapB = Object.fromEntries((mB.deptList || []).map(d => [d.id, d]));
        const seen = new Set();
        (mA.deptList || []).forEach(dA => {
            const dB = deptMapB[dA.id] || { revenue: 0 };
            seen.add(dA.id);
            ws2.addRow([dA.name, Math.round(dA.revenue), Math.round(dB.revenue), Math.round(dA.revenue - dB.revenue)]);
        });
        (mB.deptList || []).filter(d => !seen.has(d.id)).forEach(dB => {
            ws2.addRow([dB.name, 0, Math.round(dB.revenue), Math.round(-dB.revenue)]);
        });
        autoWidth(ws2, [34, 20, 20, 20]);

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
        downloadWorkbookBuffer(buffer, `dashboard_comparison_${new Date().toISOString().slice(0, 10)}.xlsx`);
    }

    window._db = {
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
                const m = computeMetrics(entries);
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
            if (entries.length) renderDeepDive(deptId, computeMetrics(entries));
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
            try {
                await exportCompareWorkbook();
            } catch (e) {
                console.error('Comparison export failed', e);
                window.showToast ? window.showToast('Export failed', 'error') : alert('Export failed: ' + (e.message || e));
            }
        },

        /* ── Compare mode ── */
        toggleCompare() {
            state.compareMode = !state.compareMode;
            if (!state.compareMode) {
                state.cmpA = { from: null, to: null };
                state.cmpB = { from: null, to: null };
            }
            shellReady = false;   // force full re-render to show/hide input bar
            window.loadDashboard();
        },

        async runCompare() {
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
                        <p class="text-xs mt-1">${fromA} → ${toA} &nbsp;vs&nbsp; ${fromB} → ${toB}</p>
                    </div>`;
                panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }

            try {
                const headers = window.getHeaders ? window.getHeaders() : {};
                const base    = `${SUPABASE_URL}/rest/v1/revenue_entries` +
                    `?select=id,department_id,sub_department_id,total_value,patient_id,revenue_date,is_refunded,financial_category_id,service_type,economy_actual_department_id`;

                const [entA, entB] = await Promise.all([
                    fetchAllPages(`${base}&revenue_date=gte.${fromA}&revenue_date=lte.${toA}&order=revenue_date.asc`, headers),
                    fetchAllPages(`${base}&revenue_date=gte.${fromB}&revenue_date=lte.${toB}&order=revenue_date.asc`, headers),
                ]);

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
                const mA = computeMetrics(entA);
                const mB = computeMetrics(entB);
                lastCompare = {
                    mA, mB, daysA, daysB,
                    labelA: `${fromA} → ${toA}`, labelB: `${fromB} → ${toB}`,
                };
                renderComparePanel(mA, mB, daysA, daysB, lastCompare.labelA, lastCompare.labelB);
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
        }
    };

    /* ── Main loader ── */
    window.loadDashboard = async function () {
        const section = document.getElementById('dashboardSection');
        if (!section || section.classList.contains('hidden')) return;

        /* Role guard — admin / manager / supervisor only.
           window.currentUserRole is set by loader.js after sidebar renders,
           but loadDashboard() may be called first (from index.html loadAllData).
           Fall back to window.currentUserProfile?.role which is set during login. */
        const role = window.currentUserRole
            || window.currentUserProfile?.role
            || localStorage.getItem('_cachedUserRole')
            || '';
        if (!['admin', 'manager', 'supervisor'].includes(role)) {
            section.innerHTML = `
                <div class="flex flex-col items-center justify-center py-20 text-gray-400">
                    <i class="ri-lock-line text-6xl mb-4 opacity-30"></i>
                    <p class="text-xl font-semibold text-gray-600">Access Restricted</p>
                    <p class="text-sm mt-2">The dashboard is available to admin and managerial accounts only.</p>
                </div>`;
            return;
        }

        /* ── Ensure allowed_department_ids is loaded before fetching entries ──
           permissions.js sets window.currentUserAllowedDeptIds asynchronously.
           loadDashboard() can be triggered before that completes (race condition).
           For supervisor, fetch directly from DB if the value is not yet available. */
        if (role === 'supervisor' && window.currentUserAllowedDeptIds === undefined) {
            const _uid = window.currentUser?.user?.id;
            if (_uid) {
                try {
                    const _h = window.getHeaders ? window.getHeaders() : {};
                    const _pr = await axios.get(
                        `${SUPABASE_URL}/rest/v1/profiles?select=allowed_department_ids&id=eq.${_uid}`,
                        { headers: _h }
                    );
                    window.currentUserAllowedDeptIds = _pr.data?.[0]?.allowed_department_ids || [];
                } catch(_e) { window.currentUserAllowedDeptIds = []; }
            } else {
                window.currentUserAllowedDeptIds = [];
            }
        }

        renderShell();

        try {
            const { from, to } = getDateRange();
            const headers = window.getHeaders ? window.getHeaders() : {};

            /* Load departments + financial categories once and cache */
            const fetches = [];
            if (!depts.length) fetches.push(
                axios.get(`${SUPABASE_URL}/rest/v1/departments?select=id,name_ar&order=name_ar.asc`, { headers })
                    .then(r => { depts = r.data || []; window._dashboardDepts = depts; })
            );
            if (!cats.length) fetches.push(
                axios.get(`${SUPABASE_URL}/rest/v1/financial_categories?select=id,category_name&order=category_name.asc`, { headers })
                    .then(r => { cats = r.data || []; })
            );
            if (fetches.length) await Promise.all(fetches);

            /* Load revenue entries — apply dept restriction for supervisor/viewer roles */
            const allowedDepts = window.currentUserAllowedDeptIds || [];
            let entryUrl =
                `${SUPABASE_URL}/rest/v1/revenue_entries` +
                `?select=id,department_id,sub_department_id,total_value,patient_id,revenue_date,is_refunded,financial_category_id,service_type,economy_actual_department_id` +
                `&revenue_date=gte.${from}&revenue_date=lte.${to}&order=revenue_date.asc`;
            if (allowedDepts.length > 0) {
                // Filter: entry must belong to one of the allowed depts (either direct dept or sub-dept)
                entryUrl += `&or=(department_id.in.(${allowedDepts.join(',')}),sub_department_id.in.(${allowedDepts.join(',')}))`;
            }
            entries = await fetchAllPages(entryUrl, headers);

            if (!entries.length) {
                document.getElementById('dbKPIs').innerHTML = `
                    <div class="col-span-full flex flex-col items-center py-10 text-gray-400">
                        <i class="ri-database-2-line text-5xl mb-3 opacity-30"></i>
                        <p class="text-lg font-medium">No data found for this period</p>
                        <p class="text-sm mt-1">${from} → ${to}</p>
                    </div>`;
                return;
            }

            const m = computeMetrics(entries);
            lastMetrics     = m;
            lastPeriodLabel = `${from} → ${to}`;
            renderKPIs(m);
            renderStatBar(m);
            initCharts(m);
            renderCatSection(m);
            renderMedByDeptTable(m);
            renderDeptCards(m);
            renderDayTable(m);

            if (state.deepDeptId) renderDeepDive(state.deepDeptId, m);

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