/**
 * Revenue Statistics Module — Fixed Version
 *
 * Fixes applied:
 *   1. CORRUPTION — mkSheet row/merge construction rewritten; KPI tiles use
 *      a clean sequential row approach (no index arithmetic); !rows metadata
 *      removed (was conflicting with xlsx-js-style and triggering repair).
 *   2. DASHBOARD SHEET — added as sheet 1 with 5 real KPI tiles showing
 *      actual numeric totals, then the full dept summary table below.
 *   3. ENGLISH — all 6 sheet names, every column header, section title,
 *      classification label, and note are in English.
 *      Arabic is preserved for: dept names, patient names, national IDs,
 *      financial category names, and the notes/decree columns.
 *
 * Logic (unchanged — mirrors Python revenue_report_builder.py exactly):
 *   Direct rows  (department_id = sub_department_id)  → REAL revenue
 *   Cross rows   (department_id ≠ sub_department_id)  → tracking only
 */

(function () {
    console.log('📊 Revenue Statistics Module loading...');

    window.revenueStatsReady = false;

    let departments         = [];
    let financialCategories = [];
    let currentStatsData    = [];

    // ── PATCH A: Role loading — delegate to shared-utils.js (single cache, zero extra API calls) ──
    async function _loadRole() {
        if (typeof window.getSharedRole === 'function') {
            return window.getSharedRole();   // already cached after login
        }
        // Fallback for edge case where shared-utils.js isn't loaded yet
        const role = window.currentUserRole || localStorage.getItem('_cachedUserRole') || 'staff';
        return {
            role,
            viewAll:      ['admin', 'manager', 'supervisor', 'viewer'].includes(role),
            allowedDepts: window.currentUserAllowedDeptIds || [],
        };
    }

    // ── PATCH C: Paginated fetcher — delegate to shared-utils.js (same retry logic, no duplication) ──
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

    // ── Auth helpers ──────────────────────────────────────────────────────────
    function getCurrentUserId() {
        if (window.currentUser?.user?.id) return window.currentUser.user.id;
        const token = localStorage.getItem('access_token');
        if (token) {
            try { return JSON.parse(atob(token.split('.')[1])).sub; } catch (e) {}
        }
        return null;
    }

    async function canViewAllData() { return (await _loadRole()).viewAll; }

    // ── Core classification ───────────────────────────────────────────────────
    function isDirect(r) {
        return !r.sub_department_id || r.department_id === r.sub_department_id;
    }

    /* ── Category name aliases: merge duplicate financial categories ──────────
     *
     *  Two consolidations (matching the DB migration):
     *
     *  MERGE 1 — ID 26 (علاج على نفقة الدولة) → ID 4 (نفقة الدوله)
     *  MERGE 2 — ID 24 (التأمين الصحي)         → ID 1 (التأمين الصحي الحكومي)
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

    // ── Service-type tracking (medication / procedure tagging) ────────────────
    // Mirrors the revenue.js "نوع الخدمة" field, mandatory for these 8 depts.
    const SERVICE_TYPE_DEPTS = [
        'العناية المركزة', 'الرعاية المركزة', 'زرع النخاع', 'العمليات',
        'الطوارئ', 'الاقتصادي',
        'الجراحات', 'الجراحة', 'الأطفال', 'قسم الداخلي أورام', 'العيادات الخارجية',
    ];
    const MED_SERVICE_TYPE  = 'دواء';
    const PHARMACY_KEYWORDS = ['صيدلية الخارجي', 'صيدلية الداخلي', 'داي كير', 'Satellite Daycare'];
    function svcType(r)      { return (r.service_type || '').trim(); }
    function isPharmacyDept(name) { return PHARMACY_KEYWORDS.some(k => (name || '').includes(k)); }

    // Aggregates direct-revenue rows by department × service_type, and computes
    // the combined medication total (pharmacy depts + "دواء"-tagged entries
    // from the 8 designated departments) so it can be reused by both the UI
    // section and the Excel export sheet.
    function buildServiceTypeStats(data) {
        const directRows = data.filter(r => isDirect(r));
        const tagged      = directRows.filter(r => svcType(r));

        const byDept = {}, byType = {};
        let taggedTotal = 0;
        tagged.forEach(r => {
            const d = mainName(r), t = svcType(r), v = r.total_value || 0;
            if (!byDept[d]) byDept[d] = {};
            byDept[d][t] = (byDept[d][t] || 0) + v;
            byType[t]    = (byType[t]    || 0) + v;
            taggedTotal += v;
        });

        const pharmRows      = directRows.filter(r => isPharmacyDept(mainName(r)));
        const pharmTotal     = pharmRows.reduce((s, r) => s + (r.total_value || 0), 0);
        const medFromTagging = byType[MED_SERVICE_TYPE] || 0;
        const medGrandTotal  = pharmTotal + medFromTagging;

        return {
            byDept, byType, taggedTotal,
            pharmTotal, medFromTagging, medGrandTotal,
            depts: Object.keys(byDept).sort(),
            types: Object.keys(byType).sort(),
        };
    }

    // ── Economy ("الاقتصادي") providing-department attribution ────────────────
    // Mirrors revenue.js's ECONOMY_DEPT_KEYWORDS / economy_actual_department_id
    // and dashboard.js's PRE_MIGRATION_ECONOMY_DEPT_ID fallback: economy entries
    // are saved with main = sub = "الاقتصادي", but the department that actually
    // delivered the service is tagged separately in economy_actual_department_id.
    // Rows saved before that tagging feature existed carry no id at all, so
    // (same as the dashboard) they fall back to department 14 (قسم الداخلي أورام)
    // rather than being shown blank.
    const ECONOMY_DEPT_KEYWORDS         = ['الاقتصادي'];
    const PRE_MIGRATION_ECONOMY_DEPT_ID = 14;
    function isEconomyDept(name) { return ECONOMY_DEPT_KEYWORDS.some(k => (name || '').includes(k)); }

    // Returns { text, isFallback } describing the real providing department for
    // an economy-dept row, or null for any row that isn't an economy entry.
    function economyProvidingDept(r) {
        if (!isEconomyDept(mainName(r))) return null;
        const tagged   = !!r.economy_actual_department_id;
        const realId   = r.economy_actual_department_id || PRE_MIGRATION_ECONOMY_DEPT_ID;
        const deptName = departments.find(d => d.id === realId)?.name_ar || 'غير معروف';
        return { text: deptName, isFallback: !tagged };
    }

    function mainName(r) { return r.main_department?.name_ar || 'غير معروف'; }
    function subName(r)  { return r.sub_department?.name_ar  || 'غير معروف'; }
    function catName(r)  {
        /* Strip any surrounding straight/curly quote chars, then apply alias map */
        const raw = (r.financial_categories?.category_name || 'غير معروف')
            .replace(/^[\u0022\u0027\u201C\u201D\s]+|[\u0022\u0027\u201C\u201D\s]+$/g, '')
            .trim();
        return CAT_ALIASES[raw] || raw;
    }


    // ── Satellite Daycare / Surgery-kind / Outlier rules (kept identical to dashboard.js) ──
    // Satellite Daycare entries are all saved against ONE placeholder patient, so a
    // "unique patient" count would always be 1. For that department every ENTRY counts
    // as one patient; every other department still counts unique patient ids.
    const SATELLITE_DEPT_NAME = 'Satellite Daycare';
    // Surgery / endoscopy are recorded under العمليات (department 9) ONLY; الجراحات is a regular department.
    // Same rule as dashboard.js — the two modules must always agree.
    const SURGERY_DEPT_KEYS   = ['العمليات'];
    const BMT_DEPT_KEYS       = ['زرع النخاع', 'زراعة النخاع', 'زراعة نخاع'];
    const OUTLIER_THRESHOLD   = 500000;   // single entry strictly above this = outlier (BMT excluded)
    let _statsHasSurgeryKind  = true;
    function isSatelliteRow(r) { return mainName(r).includes(SATELLITE_DEPT_NAME); }
    function isSurgeryRow(r)   { return SURGERY_DEPT_KEYS.some(k => mainName(r).includes(k)); }
    function isBmtRow(r)       { return BMT_DEPT_KEYS.some(k => mainName(r).includes(k)); }
    function isOutlierRow(r)   { return isDirect(r) && !isBmtRow(r) && (r.total_value || 0) > OUTLIER_THRESHOLD; }
    function countPatients(rows) {
        const ids = new Set();
        let satelliteEntries = 0;
        rows.forEach(r => {
            if (isSatelliteRow(r)) { if (isDirect(r)) satelliteEntries++; }
            else ids.add(r.patient_id);
        });
        return ids.size + satelliteEntries;
    }
    // One entry per department (العمليات and الجراحات are NEVER merged). A department is reported only when at least one of
    // its rows carries a surgery/endoscopy tag — otherwise there is no split to show (same rule as dashboard.js).
    function buildSurgeryKindStats(data) {
        const byDept = {};
        data.filter(r => isDirect(r) && isSurgeryRow(r)).forEach(r => { (byDept[mainName(r)] = byDept[mainName(r)] || []).push(r); });
        return Object.keys(byDept).map(name => {
            const rows = byDept[name];
            const sum = a => a.reduce((s, r) => s + (r.total_value || 0), 0);
            const endo = rows.filter(r => r.surgery_service_kind === 'endoscopy');
            const surg = rows.filter(r => r.surgery_service_kind === 'surgery');
            const untagged = rows.filter(r => !r.surgery_service_kind);
            return { name, total: sum(rows), rows: rows.length, tagged: endo.length + surg.length,
                     endoValue: sum(endo), endoPatients: countPatients(endo),
                     surgValue: sum(surg), surgPatients: countPatients(surg),
                     untaggedValue: sum(untagged), untagged: untagged.length,
                     patients: countPatients(rows) };
        }).filter(k => k.tagged > 0);
    }
    function buildOutlierStats(data) {
        const out = data.filter(isOutlierRow);
        const byDept = {};
        out.forEach(r => {
            const d = mainName(r);
            if (!byDept[d]) byDept[d] = { count: 0, value: 0 };
            byDept[d].count++; byDept[d].value += (r.total_value || 0);
        });
        const value = out.reduce((s, r) => s + (r.total_value || 0), 0);
        const totalDirect = data.filter(isDirect).reduce((s, r) => s + (r.total_value || 0), 0);
        return { rows: out, byDept, count: out.length, value, totalDirect, totalExcl: totalDirect - value };
    }

    // Mirrors dashboard.js's economyContribByDept: for every direct economy-dept
    // entry, resolves the REAL department that delivered the service (tagged id,
    // or the pre-migration fallback) and sums how much of Economy's own revenue
    // that department is responsible for. Keyed by department NAME (not id) to
    // match buildDeptStats' existing name-keyed aggregation.
    function computeEconomyContribution(data) {
        const byRealDeptName = {};
        data.filter(r => isDirect(r) && isEconomyDept(mainName(r))).forEach(r => {
            const val    = r.total_value || 0;
            const realId = r.economy_actual_department_id || PRE_MIGRATION_ECONOMY_DEPT_ID;
            const name   = departments.find(d => d.id === realId)?.name_ar || 'غير معروف';
            byRealDeptName[name] = (byRealDeptName[name] || 0) + val;
        });
        return byRealDeptName;
    }

    // ── Aggregations ──────────────────────────────────────────────────────────
    function buildDeptStats(data) {
        const totalProvided = {}, ownCollected = {}, crossGiven = {}, crossReceived = {};

        data.forEach(r => {
            const main = mainName(r), sub = subName(r), val = r.total_value || 0;
            const cross = !isDirect(r);
            totalProvided[main] = (totalProvided[main] || 0) + val;
            if (!cross) {
                ownCollected[main] = (ownCollected[main] || 0) + val;
            } else {
                crossGiven[main]   = (crossGiven[main]   || 0) + val;
                crossReceived[sub] = (crossReceived[sub] || 0) + val;
                if (totalProvided[sub] === undefined) totalProvided[sub] = 0;
                if (ownCollected[sub]  === undefined) ownCollected[sub]  = 0;
                if (crossGiven[sub]    === undefined) crossGiven[sub]    = 0;
            }
        });

        // Economy-attributed revenue, per REAL delivering department — same
        // rule the dashboard uses to fold Economy's revenue into each real
        // department's displayed total. NEVER added into the Economy
        // department's own row (that money is already inside its `own`
        // figure once) — only into every OTHER department's `combined`.
        const econContrib = computeEconomyContribution(data);

        const allDepts = [...new Set([
            ...Object.keys(totalProvided), ...Object.keys(crossReceived), ...Object.keys(econContrib),
        ])].sort();

        return allDepts.map(dept => {
            const provided = totalProvided[dept]  || 0;
            const own      = ownCollected[dept]   || 0;
            const given    = crossGiven[dept]     || 0;
            const received = crossReceived[dept]  || 0;
            const econ     = isEconomyDept(dept) ? 0 : (econContrib[dept] || 0);
            // combined = the figure that should match the dashboard's per-
            // department card total: own direct revenue + whatever that
            // department delivered under the Economy bucket. For the Economy
            // department itself, combined === own (its raw bucket, unchanged
            // — see dashboard.js's `isEcon ? d.revenue : d.revenue + contribution`).
            const combined = own + econ;
            const net      = own;
            const gap      = given - received;
            return { dept, provided, own, given, received, net, gap, econ, combined };
        });
    }

    function buildCrossMatrix(data) {
        const crossData = data.filter(r => !isDirect(r));
        const matrix = {}, mains = new Set(), subs = new Set();
        crossData.forEach(r => {
            const m = mainName(r), s = subName(r);
            if (!matrix[m]) matrix[m] = {};
            matrix[m][s] = (matrix[m][s] || 0) + r.total_value;
            mains.add(m); subs.add(s);
        });
        return {
            matrix,
            mains:  [...mains].sort(),
            subs:   [...subs].sort(),
            total:  crossData.reduce((s, r) => s + r.total_value, 0),
        };
    }

    // ── Contributing dept stats (Pathology pattern) ───────────────────────────
    // Identifies departments whose cross-entries have value = 0 (pure tracking)
    // plus any dept with substantial cross-given but minimal own-collected.
    function buildContribStats(data) {
        // Zero-value cross entries = deliberate contribution tracking entries
        const zeroContrib = data.filter(r => !isDirect(r) && r.total_value === 0);
        const nonZeroCross = data.filter(r => !isDirect(r) && r.total_value > 0);

        // Count cases by contributing dept (zero-value tracking)
        const zeroCounts  = {};  // dept -> { count, linkedTo: {collectorDept: count} }
        zeroContrib.forEach(r => {
            const m = mainName(r), s = subName(r);
            if (!zeroCounts[m]) zeroCounts[m] = { count: 0, linkedTo: {} };
            zeroCounts[m].count++;
            zeroCounts[m].linkedTo[s] = (zeroCounts[m].linkedTo[s] || 0) + 1;
        });

        // Also build a picture of cross-given departments from non-zero entries
        const deptStats = buildDeptStats(data);
        const giverDepts = deptStats.filter(d => d.given > 0 && d.own < d.given * 0.2);

        return { zeroCounts, giverDepts, zeroContrib, nonZeroCross };
    }

    // ── Gap helpers (UI) ──────────────────────────────────────────────────────
    function gapLabel(gap) {
        if (gap > 1)  return 'منح أكثر مما حصّل';
        if (gap < -1) return 'حصّل أكثر مما قدّم';
        return 'متوازن';
    }
    function gapBadgeClass(gap) {
        if (gap > 1)  return 'bg-amber-50 border-amber-300 text-amber-700';
        if (gap < -1) return 'bg-blue-50 border-blue-300 text-blue-700';
        return 'bg-green-50 border-green-300 text-green-700';
    }

    // ════════════════════════════════════════════════════════════════════════
    //  UI — Section & sidebar
    // ════════════════════════════════════════════════════════════════════════
    function createRevenueStatsSection() {
        const main = document.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen');
        if (!main) return false;
        if (document.getElementById('revenueStatsSection')) return true;

        const sec = document.createElement('div');
        sec.id        = 'revenueStatsSection';
        sec.className = 'section hidden';
        sec.innerHTML = `
            <div class="bg-white rounded-xl shadow p-6 mb-6">
                <h2 class="text-2xl font-bold mb-6">📈 التحليلات الإحصائية للإيرادات</h2>
                <div class="grid md:grid-cols-5 gap-4 mb-6">
                    <div>
                        <label class="block text-sm font-medium mb-2">من تاريخ</label>
                        <input type="date" id="statsStartDate" class="w-full p-2 border rounded-lg">
                    </div>
                    <div>
                        <label class="block text-sm font-medium mb-2">إلى تاريخ</label>
                        <input type="date" id="statsEndDate" class="w-full p-2 border rounded-lg">
                    </div>
                    <div>
                        <label class="block text-sm font-medium mb-2">نوع التقرير</label>
                        <select id="reportType" class="w-full p-2 border rounded-lg bg-gray-50 text-gray-500 cursor-default" disabled>
                            <option value="full">تقرير موحد كامل</option>
                        </select>
                    </div>
                    <div>
                        <label class="block text-sm font-medium mb-2">عرض حسب</label>
                        <select id="viewBy" class="w-full p-2 border rounded-lg">
                            <option value="summary">ملخص</option>
                            <option value="daily">تفصيل يومي</option>
                            <option value="both">ملخص وتفصيل يومي</option>
                        </select>
                    </div>
                    <div class="flex items-end">
                        <button onclick="generateRevenueStats()"
                                class="bg-indigo-600 text-white w-full py-2 rounded-lg hover:bg-indigo-700">
                            <i class="ri-bar-chart-line"></i> إنشاء التحليل
                        </button>
                    </div>
                </div>
                <div class="flex gap-3 mb-6">
                    <button onclick="exportStatsToExcel()"
                            class="bg-emerald-600 text-white px-4 py-2 rounded-lg text-sm hover:bg-emerald-700">
                        <i class="ri-file-excel-line"></i> تصدير Excel (كامل — 8 أوراق)
                    </button>
                    <button onclick="printRevenueStats()"
                            class="bg-gray-600 text-white px-4 py-2 rounded-lg text-sm hover:bg-gray-700">
                        <i class="ri-printer-line"></i> طباعة
                    </button>
                </div>
                <div id="statsSummaryCards" class="grid grid-cols-2 md:grid-cols-5 gap-4 mb-6"></div>
                <div id="statsResults" class="space-y-8">
                    <div class="text-center text-gray-400 py-8">اختر الفترة الزمنية ثم اضغط إنشاء التحليل</div>
                </div>
            </div>`;

        main.appendChild(sec);
        addSidebarButton();
        return true;
    }

    function addSidebarButton() {
        let sidebar = document.querySelector('.w-64 .space-y-2')
                   || document.querySelector('.p-4.space-y-2')
                   || document.querySelector('.w-64.bg-white.shadow-md .p-4.space-y-2');
        if (!sidebar) {
            const b = document.querySelector('.sidebar-btn');
            if (b?.parentElement) sidebar = b.parentElement;
        }
        if (!sidebar) return false;
        if (document.querySelector('button[data-module="revenueStatsSection"]')) return true;

        const btn = document.createElement('button');
        btn.setAttribute('data-module', 'revenueStatsSection');
        btn.className = 'sidebar-btn w-full text-right p-3 rounded-lg hover:bg-gray-100 flex items-center justify-between';
        btn.innerHTML = `<span>📈 تحليلات الإيرادات</span><i class="ri-bar-chart-2-line"></i>`;
        btn.onclick = () => {
            document.querySelectorAll('.section').forEach(s => s.classList.add('hidden'));
            document.getElementById('revenueStatsSection')?.classList.remove('hidden');
            const now = new Date();
            document.getElementById('statsStartDate').value =
                new Date(now.getFullYear(), now.getMonth(), 1).toISOString().split('T')[0];
            document.getElementById('statsEndDate').value =
                new Date(now.getFullYear(), now.getMonth() + 1, 0).toISOString().split('T')[0];
            // Do NOT auto-generate here — heavy computation freezes the UI.
            // User presses "إنشاء التحليل" to trigger generateRevenueStats() manually.
        };
        sidebar.appendChild(btn);
        return true;
    }

    // ── Load reference data ───────────────────────────────────────────────────
    async function loadStatsData() {
        const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        try {
            const [dR, cR] = await Promise.all([
                axios.get(`${SUPABASE_URL}/rest/v1/departments?select=id,name_ar&is_active=eq.true&order=name_ar.asc`, { headers }),
                axios.get(`${SUPABASE_URL}/rest/v1/financial_categories?select=id,category_name&order=category_name.asc`, { headers }),
            ]);
            departments         = dR.data;
            financialCategories = cR.data;
        } catch (e) { console.error('loadStatsData error:', e); }
    }

    // ════════════════════════════════════════════════════════════════════════
    //  Main generate
    // ════════════════════════════════════════════════════════════════════════
    async function generateRevenueStats() {
        const startDate = document.getElementById('statsStartDate').value;
        const endDate   = document.getElementById('statsEndDate').value;
        const viewBy    = document.getElementById('viewBy').value;

        if (!startDate || !endDate) {
            window.showToast('الرجاء اختيار الفترة الزمنية', 'error');
            return;
        }

        const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
        const headers  = window.getHeaders ? window.getHeaders() : {};
        const viewAll  = await canViewAllData();
        const userId   = getCurrentUserId();

        if (!viewAll && !userId) {
            document.getElementById('statsResults').innerHTML =
                '<div class="text-center text-gray-400 py-8">الرجاء تسجيل الدخول لعرض الإحصائيات</div>';
            return;
        }

        document.getElementById('statsResults').innerHTML =
            '<div class="text-center text-gray-400 py-8"><i class="ri-loader-4-line animate-spin"></i> جاري التحميل...</div>';

        try {
            let query = `${SUPABASE_URL}/rest/v1/revenue_entries`
                      + `?select=department_id,sub_department_id,economy_actual_department_id,patient_id,revenue_date,total_value,decree_number,notes,service_type,contractor_name${_statsHasSurgeryKind ? ',surgery_service_kind' : ''},patients(name,national_id),financial_categories(category_name)`
                      + `&revenue_date=gte.${startDate}&revenue_date=lte.${endDate}`
                      + `&order=revenue_date.asc`;
            if (!viewAll) query += `&created_by=eq.${userId}`;

            /* dept restriction: viewer + supervisor with assigned depts
               use OR so entries are caught whether they appear as direct dept or sub-dept */
            const allowedDepts = window.currentUserAllowedDeptIds || [];
            if (allowedDepts.length > 0) {
                query += `&or=(department_id.in.(${allowedDepts.join(',')}),sub_department_id.in.(${allowedDepts.join(',')}))`;
            }

            let data;
            try {
                data = await fetchAllPages(query, headers);
            } catch (qe) {
                // surgery_service_kind column not migrated yet → retry without it
                if (_statsHasSurgeryKind && qe && qe.response && qe.response.status === 400) {
                    _statsHasSurgeryKind = false;
                    data = await fetchAllPages(query.replace(',surgery_service_kind', ''), headers);
                } else throw qe;
            }

            data = data.map(r => ({
                ...r,
                main_department: { name_ar: departments.find(d => d.id === r.department_id)?.name_ar || '-' },
                sub_department:  { name_ar: departments.find(d => d.id === r.sub_department_id)?.name_ar || '-' },
            }));

            currentStatsData = data;

            if (!data.length) {
                document.getElementById('statsResults').innerHTML =
                    '<div class="text-center text-gray-400 py-8">لا توجد بيانات في هذه الفترة</div>';
                document.getElementById('statsSummaryCards').innerHTML = '';
                return;
            }

            const directRows   = data.filter(r => isDirect(r));
            const crossRows    = data.filter(r => !isDirect(r));
            const totalRevenue = directRows.reduce((s, r) => s + r.total_value, 0);
            const totalAll     = data.reduce((s, r) => s + r.total_value, 0);
            const totalCross   = crossRows.reduce((s, r) => s + r.total_value, 0);
            const nPatients    = countPatients(data);
            const nDays        = new Set(data.map(r => r.revenue_date)).size;

            document.getElementById('statsSummaryCards').innerHTML = `
                <div class="bg-blue-50 p-3 rounded-lg text-center border border-blue-100">
                    <div class="text-xl font-bold text-blue-700">${totalRevenue.toLocaleString()} ج.م</div>
                    <div class="text-xs text-gray-600 mt-1">صافي الإيراد المحصّل<br><span class="text-blue-400">(مباشر فقط)</span></div>
                </div>
                <div class="bg-green-50 p-3 rounded-lg text-center border border-green-100">
                    <div class="text-xl font-bold text-green-700">${totalAll.toLocaleString()} ج.م</div>
                    <div class="text-xs text-gray-600 mt-1">إجمالي الخدمات المقدمة<br><span class="text-green-400">(شامل التتبع)</span></div>
                </div>
                <div class="bg-orange-50 p-3 rounded-lg text-center border border-orange-100">
                    <div class="text-xl font-bold text-orange-600">${totalCross.toLocaleString()} ج.م</div>
                    <div class="text-xs text-gray-600 mt-1">خدمات متقاطعة<br><span class="text-orange-400">(تتبع فقط)</span></div>
                </div>
                <div class="bg-purple-50 p-3 rounded-lg text-center border border-purple-100">
                    <div class="text-xl font-bold text-purple-600">${nPatients}</div>
                    <div class="text-xs text-gray-600 mt-1">عدد المرضى</div>
                </div>
                <div class="bg-cyan-50 p-3 rounded-lg text-center border border-cyan-100">
                    <div class="text-xl font-bold text-cyan-600">${nDays}</div>
                    <div class="text-xs text-gray-600 mt-1">عدد الأيام</div>
                </div>`;

            let html = '';
            html += generateMasterPivotTable(data, startDate, endDate);
            html += generateSurgeryKindSection(data);
            html += generateOutlierSection(data);
            html += generateCrossFlowMatrix(data, startDate, endDate);
            html += generateFinancialBreakdown(data, startDate, endDate);
            html += generateServiceTypeSection(data, startDate, endDate);
            html += generateContribDeptSection(data, startDate, endDate);
            if (viewBy === 'daily' || viewBy === 'both')
                html += generateDailyBreakdown(data, startDate, endDate);

            document.getElementById('statsResults').innerHTML = html;

        } catch (e) {
            console.error('Stats generation error:', e);
            window.showToast('خطأ في إنشاء التحليل: ' + (e.response?.data?.message || e.message), 'error');
        }
    }

    // ════════════════════════════════════════════════════════════════════════
    //  UI renderers (unchanged from original)
    // ════════════════════════════════════════════════════════════════════════
    function generateMasterPivotTable(data, startDate, endDate) {
        const stats      = buildDeptStats(data);
        const grandOwn   = stats.reduce((s, r) => s + r.own,      0);
        const grandProv  = stats.reduce((s, r) => s + r.provided, 0);
        const grandEcon  = stats.reduce((s, r) => s + r.econ,     0);
        const grandComb  = stats.reduce((s, r) => s + r.combined, 0);

        const rows = stats.map(r => {
            const pct      = grandOwn > 0 ? ((r.own / grandOwn) * 100).toFixed(1) : '0.0';
            const gapAbs   = Math.abs(r.gap);
            const gapSign  = r.gap > 0 ? '+' : r.gap < 0 ? '-' : '';
            const badgeCls = gapBadgeClass(r.gap);
            const label    = gapLabel(r.gap);
            const econCell = r.econ > 0
                ? `<td class="p-2 border text-left text-sky-700">${r.econ.toLocaleString()}</td>`
                : `<td class="p-2 border text-left text-gray-300">—</td>`;
            return `
                <tr class="border-b hover:bg-gray-50">
                    <td class="p-2 border font-semibold text-gray-800">${r.dept}</td>
                    <td class="p-2 border text-left text-gray-700">${r.provided.toLocaleString()}</td>
                    <td class="p-2 border text-left font-bold text-blue-700">${r.own.toLocaleString()}</td>
                    ${econCell}
                    <td class="p-2 border text-left font-bold text-sky-800 bg-sky-50/50">${r.combined.toLocaleString()}</td>
                    <td class="p-2 border text-left text-amber-700">${r.given.toLocaleString()}</td>
                    <td class="p-2 border text-left text-indigo-700">${r.received.toLocaleString()}</td>
                    <td class="p-2 border text-left font-bold text-green-700">${r.net.toLocaleString()}</td>
                    <td class="p-2 border text-left">
                        <span class="px-2 py-0.5 rounded border text-xs font-semibold ${badgeCls}">
                            ${gapSign}${gapAbs.toLocaleString()}
                        </span>
                        <div class="text-xs text-gray-400 mt-0.5">${label}</div>
                    </td>
                    <td class="p-2 border text-left text-gray-500">${pct}%</td>
                </tr>`;
        }).join('');

        return `
            <div class="bg-white rounded-xl shadow overflow-hidden mb-6">
                <div class="p-4 bg-gradient-to-l from-indigo-50 to-blue-50 border-b flex justify-between items-center flex-wrap gap-3">
                    <div>
                        <h3 class="text-xl font-bold text-gray-800">📊 جدول الإيرادات الموحد — كل الأقسام</h3>
                        <p class="text-sm text-gray-500 mt-1">الفترة: ${startDate} → ${endDate}</p>
                        <p class="text-xs text-sky-700 mt-1">
                            🏥 عمود "منسوب من الاقتصادي" و"الإجمالي الفعلي" يطابقان نفس منطق تحليل قسم "الاقتصادي" في لوحة المعلومات (Dashboard):
                            كل قيمة اقتصادي محسوبة مرة واحدة تحت قسم "الاقتصادي" نفسه، وتُعرض هنا أيضًا منسوبة للقسم الذي قدّم الخدمة فعليًا — للمرجعية فقط، وليست إضافة مزدوجة للصافي الكلي.
                        </p>
                    </div>
                </div>
                <div class="overflow-x-auto p-4">
                    <table class="w-full text-sm border-collapse">
                        <thead>
                            <tr class="bg-gray-100 text-gray-700">
                                <th class="p-2 border text-right font-bold">القسم</th>
                                <th class="p-2 border text-right bg-gray-50">إجمالي الخدمات (ج.م)</th>
                                <th class="p-2 border text-right bg-blue-50">الإيرادات المحصلة مباشرة (ج.م) ✓</th>
                                <th class="p-2 border text-right bg-sky-50">منسوب من الاقتصادي (مرجعي) (ج.م)</th>
                                <th class="p-2 border text-right bg-sky-100">الإجمالي الفعلي = مباشر + اقتصادي (ج.م)</th>
                                <th class="p-2 border text-right bg-amber-50">منحها للأقسام (ج.م)</th>
                                <th class="p-2 border text-right bg-indigo-50">حصل عليها (ج.م)</th>
                                <th class="p-2 border text-right bg-green-50">صافي الإيراد (ج.م)</th>
                                <th class="p-2 border text-right">الفجوة</th>
                                <th class="p-2 border text-right">% من الإجمالي</th>
                            </tr>
                        </thead>
                        <tbody>${rows}</tbody>
                        <tfoot>
                            <tr class="bg-gray-100 font-bold text-sm">
                                <td class="p-2 border">الإجمالي</td>
                                <td class="p-2 border text-left">${grandProv.toLocaleString()} ج.م</td>
                                <td class="p-2 border text-left bg-blue-50">${grandOwn.toLocaleString()} ج.م</td>
                                <td class="p-2 border text-left bg-sky-50">${grandEcon.toLocaleString()} ج.م</td>
                                <td class="p-2 border text-left bg-sky-100">${grandComb.toLocaleString()} ج.م</td>
                                <td class="p-2 border text-left bg-amber-50">${stats.reduce((s,r)=>s+r.given,0).toLocaleString()} ج.م</td>
                                <td class="p-2 border text-left bg-indigo-50">${stats.reduce((s,r)=>s+r.received,0).toLocaleString()} ج.م</td>
                                <td class="p-2 border text-left bg-green-50">${grandOwn.toLocaleString()} ج.م</td>
                                <td class="p-2 border">—</td>
                                <td class="p-2 border text-left">100%</td>
                            </tr>
                        </tfoot>
                    </table>
                    <p class="text-xs text-gray-400 mt-2">
                        ⚠️ ملاحظة: مجموع عمود "الإجمالي الفعلي" (${grandComb.toLocaleString()} ج.م) أعلى من صافي الإيراد الحقيقي (${grandOwn.toLocaleString()} ج.م)
                        لأن مبالغ الاقتصادي مُحتسبة مرتين بالعرض فقط: مرة داخل صف "الاقتصادي" نفسه، ومرة أخرى منسوبة لصف القسم الذي قدّم الخدمة —
                        صافي الإيراد الحقيقي للمنشأة يبقى العمود الأزرق "الإيرادات المحصلة مباشرة" فقط (نفس رقم لوحة المعلومات تمامًا).
                    </p>
                </div>
            </div>`;
    }


    function generateSurgeryKindSection(data) {
        const list = buildSurgeryKindStats(data);
        if (!list.length) return '';
        const f = n => Math.round(n).toLocaleString();
        return list.map(k => {
            const pct = k.total > 0 ? ((k.endoValue / k.total) * 100).toFixed(1) : '0.0';
            return `
            <div class="bg-white rounded-xl shadow overflow-hidden mb-6">
                <div class="p-4 bg-violet-50 border-b">
                    <h3 class="text-lg font-bold text-gray-800">🔬 قسم ${k.name} — جراحه / مناظير</h3>
                </div>
                <div class="p-4 text-sm text-gray-700">
                    إجمالي القسم: <strong>${f(k.total)}</strong> ج.م لعدد <strong>${k.patients}</strong> مريض (فريد).
                    <div class="mt-1">جراحه: <strong>${f(k.surgValue)}</strong> ج.م — <strong>${k.surgPatients}</strong> مريض</div>
                    <div>مناظير: <strong class="text-violet-700">${f(k.endoValue)}</strong> ج.م (${pct}%) — <strong>${k.endoPatients}</strong> مريض</div>
                    <div class="text-xs text-gray-500 mt-1">المريض الذي أجرى جراحة ومنظاراً يُحتسب في كل تصنيف، ومرة واحدة فقط في إجمالي القسم.</div>
                    ${k.untagged ? `<div class="text-xs text-amber-600 mt-1">⚠️ ${k.untagged} قيد (${f(k.untaggedValue)} ج.م) بدون تصنيف (مسجل قبل إضافة الحقل) — داخل إجمالي القسم فقط.</div>` : ''}
                </div>
            </div>`;
        }).join('');
    }

    function generateOutlierSection(data) {
        const o = buildOutlierStats(data);
        if (!o.count) return '';
        const lines = Object.keys(o.byDept).sort().map(d =>
            `<tr><td class="p-2 border">${d}</td><td class="p-2 border text-left">${o.byDept[d].count}</td><td class="p-2 border text-left">${o.byDept[d].value.toLocaleString()}</td></tr>`).join('');
        return `
            <div class="bg-white rounded-xl shadow overflow-hidden mb-6">
                <div class="p-4 bg-red-50 border-b">
                    <h3 class="text-lg font-bold text-gray-800">⚠️ قيود استثنائية (أكبر من ${OUTLIER_THRESHOLD.toLocaleString()} ج.م للقيد الواحد — عدا زرع النخاع)</h3>
                    <p class="text-sm text-gray-600 mt-1">${o.count} قيد بإجمالي ${o.value.toLocaleString()} ج.م — صافي الإيراد بعد استبعادها: <strong>${o.totalExcl.toLocaleString()}</strong> ج.م (من ${o.totalDirect.toLocaleString()}). للعرض فقط، الأرقام أعلاه لم تتغير.</p>
                </div>
                <div class="overflow-x-auto p-4"><table class="w-full text-sm border-collapse">
                    <thead><tr class="bg-gray-100"><th class="p-2 border text-right">القسم</th><th class="p-2 border text-right">عدد القيود</th><th class="p-2 border text-right">القيمة (ج.م)</th></tr></thead>
                    <tbody>${lines}</tbody></table></div>
            </div>`;
    }

    function generateCrossFlowMatrix(data, startDate, endDate) {
        const { matrix, mains, subs, total } = buildCrossMatrix(data);
        if (!mains.length) return `
            <div class="bg-white rounded-xl shadow overflow-hidden mb-6">
                <div class="p-4 bg-orange-50 border-b">
                    <h3 class="text-xl font-bold">🔄 مصفوفة تدفق الخدمات المتقاطعة</h3>
                </div>
                <div class="p-8 text-center text-gray-400">لا توجد خدمات متقاطعة في هذه الفترة</div>
            </div>`;

        const allDepts = [...new Set([...mains, ...subs])].sort();
        const headerCols = allDepts.map(d =>
            `<th class="p-2 border text-right bg-indigo-50 text-xs">${d}</th>`
        ).join('');
        const dataRows = mains.map(main => {
            const rowTotal = Object.values(matrix[main] || {}).reduce((a, b) => a + b, 0);
            const cells = allDepts.map(sub => {
                const val = matrix[main]?.[sub] || 0;
                return val === 0
                    ? `<td class="p-2 border text-center text-gray-200">—</td>`
                    : `<td class="p-2 border text-left text-amber-700 font-semibold">${val.toLocaleString()}</td>`;
            }).join('');
            return `<tr class="border-b hover:bg-gray-50">
                <td class="p-2 border font-semibold bg-amber-50">${main}</td>
                ${cells}
                <td class="p-2 border text-left font-bold text-amber-800 bg-amber-50">${rowTotal.toLocaleString()}</td>
            </tr>`;
        }).join('');
        const colTotals = allDepts.map(sub => {
            const t = mains.reduce((s, m) => s + (matrix[m]?.[sub] || 0), 0);
            return `<td class="p-2 border text-left font-bold text-indigo-700 bg-indigo-50">${t > 0 ? t.toLocaleString() : '—'}</td>`;
        }).join('');

        return `
            <div class="bg-white rounded-xl shadow overflow-hidden mb-6">
                <div class="p-4 bg-orange-50 border-b">
                    <h3 class="text-xl font-bold text-gray-800">🔄 مصفوفة تدفق الخدمات المتقاطعة</h3>
                    <p class="text-sm text-gray-600 mt-1">الفترة: ${startDate} → ${endDate} | إجمالي <strong>${total.toLocaleString()}</strong> ج.م (تتبع فقط)</p>
                </div>
                <div class="overflow-x-auto p-4">
                    <table class="text-sm border-collapse">
                        <thead>
                            <tr class="bg-gray-100">
                                <th class="p-2 border text-right">مقدّم \\ محصّل</th>
                                ${headerCols}
                                <th class="p-2 border text-right bg-amber-100">إجمالي منح (ج.م)</th>
                            </tr>
                        </thead>
                        <tbody>${dataRows}</tbody>
                        <tfoot>
                            <tr class="bg-gray-100 font-bold">
                                <td class="p-2 border">إجمالي حصّل (ج.م)</td>
                                ${colTotals}
                                <td class="p-2 border text-left">${total.toLocaleString()}</td>
                            </tr>
                        </tfoot>
                    </table>
                </div>
            </div>`;
    }

    function generateFinancialBreakdown(data, startDate, endDate) {
        const directRows = data.filter(r => isDirect(r));
        const crossRows  = data.filter(r => !isDirect(r));
        const catStats   = {};
        directRows.forEach(r => {
            const cat = catName(r), main = mainName(r), val = r.total_value || 0;
            if (!catStats[cat]) catStats[cat] = { revenue: 0, depts: {} };
            catStats[cat].revenue      += val;
            catStats[cat].depts[main]   = (catStats[cat].depts[main] || 0) + val;
        });
        crossRows.forEach(r => {
            const cat = catName(r);
            if (!catStats[cat]) catStats[cat] = { revenue: 0, depts: {} };
            catStats[cat].crossVol = (catStats[cat].crossVol || 0) + (r.total_value || 0);
        });
        const grandRevenue = directRows.reduce((s, r) => s + r.total_value, 0);
        const cats = Object.keys(catStats).sort();
        const rows = cats.map(cat => {
            const c   = catStats[cat];
            const pct = grandRevenue > 0 ? ((c.revenue / grandRevenue) * 100).toFixed(1) : '0.0';
            const topDepts = Object.entries(c.depts)
                .sort((a, b) => b[1] - a[1]).slice(0, 3)
                .map(([d, v]) => `${d}: ${v.toLocaleString()}`).join(' | ');
            const crossVol = c.crossVol ? `<span class="text-orange-500">${c.crossVol.toLocaleString()} ج.م</span>` : '—';
            return `<tr class="border-b hover:bg-gray-50">
                <td class="p-2 border font-semibold">${cat}</td>
                <td class="p-2 border text-left font-bold text-blue-700">${c.revenue.toLocaleString()}</td>
                <td class="p-2 border text-left text-xs text-orange-600">${crossVol}</td>
                <td class="p-2 border text-left">${pct}%</td>
                <td class="p-2 border text-xs text-gray-500">${topDepts}</td>
            </tr>`;
        }).join('');

        return `
            <div class="bg-white rounded-xl shadow overflow-hidden mb-6">
                <div class="p-4 bg-purple-50 border-b">
                    <h3 class="text-xl font-bold text-gray-800">🏦 توزيع الإيرادات حسب الفئة المالية</h3>
                    <p class="text-sm text-gray-500 mt-1">الفترة: ${startDate} → ${endDate}</p>
                </div>
                <div class="overflow-x-auto p-4">
                    <table class="w-full text-sm border-collapse">
                        <thead>
                            <tr class="bg-gray-100">
                                <th class="p-2 border text-right">الفئة المالية</th>
                                <th class="p-2 border text-right bg-blue-50">إيراد محصّل (ج.م) ✓</th>
                                <th class="p-2 border text-right bg-orange-50">حجم متقاطع (ج.م)</th>
                                <th class="p-2 border text-right">% من الإيراد</th>
                                <th class="p-2 border text-right">أعلى الأقسام</th>
                            </tr>
                        </thead>
                        <tbody>${rows}</tbody>
                        <tfoot>
                            <tr class="bg-gray-100 font-bold">
                                <td class="p-2 border">الإجمالي</td>
                                <td class="p-2 border text-left bg-blue-50">${grandRevenue.toLocaleString()} ج.م</td>
                                <td class="p-2 border text-left bg-orange-50">${crossRows.reduce((s,r)=>s+r.total_value,0).toLocaleString()} ج.م</td>
                                <td class="p-2 border text-left">100%</td>
                                <td class="p-2 border">—</td>
                            </tr>
                        </tfoot>
                    </table>
                </div>
            </div>`;
    }

    // ── Service-Type / Medication Breakdown Section ────────────────────────────
    function generateServiceTypeSection(data, startDate, endDate) {
        const st = buildServiceTypeStats(data);
        if (!st.types.length) return ''; // nothing tagged yet in this period

        const types = st.types;
        const depts = st.depts;

        const headerCells = types.map(t =>
            `<th class="p-2 border text-right ${t === MED_SERVICE_TYPE ? 'bg-blue-100' : 'bg-teal-50'}">${t}</th>`
        ).join('');

        const rows = depts.map(d => {
            const rowTotal = types.reduce((s, t) => s + ((st.byDept[d] && st.byDept[d][t]) || 0), 0);
            const cells = types.map(t => {
                const v = (st.byDept[d] && st.byDept[d][t]) || 0;
                const medCls = t === MED_SERVICE_TYPE ? 'font-bold text-blue-700' : 'text-gray-700';
                return `<td class="p-2 border text-left ${medCls}">${v ? v.toLocaleString() : '—'}</td>`;
            }).join('');
            return `<tr class="border-b hover:bg-gray-50">
                <td class="p-2 border font-semibold">${d}</td>
                ${cells}
                <td class="p-2 border text-left font-bold text-green-700">${rowTotal.toLocaleString()}</td>
            </tr>`;
        }).join('');

        const colTotals     = types.map(t => st.byType[t] || 0);
        const colTotalCells = types.map((t, i) =>
            `<td class="p-2 border text-left ${t === MED_SERVICE_TYPE ? 'text-blue-700' : ''}">${colTotals[i].toLocaleString()}</td>`
        ).join('');
        const grand = colTotals.reduce((a, b) => a + b, 0);

        return `
            <div class="bg-white rounded-xl shadow overflow-hidden mb-6">
                <div class="p-4 bg-teal-50 border-b">
                    <h3 class="text-xl font-bold text-gray-800">💊 توزيع الإيرادات حسب نوع الخدمة</h3>
                    <p class="text-sm text-gray-500 mt-1">
                        الفترة: ${startDate} → ${endDate} — مطبّق فقط على: ${SERVICE_TYPE_DEPTS.join('، ')}
                    </p>
                </div>
                <div class="grid md:grid-cols-3 gap-4 p-4 border-b bg-gray-50">
                    <div class="bg-blue-50 p-3 rounded-lg text-center border border-blue-100">
                        <div class="text-lg font-bold text-blue-700">${st.pharmTotal.toLocaleString()} ج.م</div>
                        <div class="text-xs text-gray-600 mt-1">إيراد أقسام الصيدلية<br><span class="text-blue-400">(مباشر)</span></div>
                    </div>
                    <div class="bg-indigo-50 p-3 rounded-lg text-center border border-indigo-100">
                        <div class="text-lg font-bold text-indigo-700">${st.medFromTagging.toLocaleString()} ج.م</div>
                        <div class="text-xs text-gray-600 mt-1">دواء موسوم<br><span class="text-indigo-400">(الأقسام الثمانية)</span></div>
                    </div>
                    <div class="bg-green-50 p-3 rounded-lg text-center border border-green-100">
                        <div class="text-lg font-bold text-green-700">${st.medGrandTotal.toLocaleString()} ج.م</div>
                        <div class="text-xs text-gray-600 mt-1">إجمالي قيمة الأدوية المصروفة<br><span class="text-green-400">(الكل)</span></div>
                    </div>
                </div>
                <div class="overflow-x-auto p-4">
                    <table class="w-full text-sm border-collapse">
                        <thead>
                            <tr class="bg-gray-100">
                                <th class="p-2 border text-right">القسم</th>
                                ${headerCells}
                                <th class="p-2 border text-right">الإجمالي</th>
                            </tr>
                        </thead>
                        <tbody>${rows}</tbody>
                        <tfoot>
                            <tr class="bg-gray-100 font-bold">
                                <td class="p-2 border">الإجمالي</td>
                                ${colTotalCells}
                                <td class="p-2 border text-left">${grand.toLocaleString()} ج.م</td>
                            </tr>
                        </tfoot>
                    </table>
                </div>
            </div>`;
    }

    // ── Contributing / Pathology Department Activity Section ──────────────────
    function generateContribDeptSection(data, startDate, endDate) {
        const { zeroCounts, giverDepts } = buildContribStats(data);

        const hasZeroEntries  = Object.keys(zeroCounts).length > 0;
        const hasGiverDepts   = giverDepts.length > 0;

        if (!hasZeroEntries && !hasGiverDepts) return ''; // nothing to show

        // Zero-value tracking section (Pathology pattern)
        const zeroRows = Object.entries(zeroCounts).map(([dept, info]) => {
            const linkedBreakdown = Object.entries(info.linkedTo)
                .map(([collector, cnt]) => `${collector}: ${cnt} حالة`).join(' | ');
            return `<tr class="border-b hover:bg-gray-50">
                <td class="p-2 border font-semibold text-purple-700">${dept}</td>
                <td class="p-2 border text-center font-bold text-purple-700">${info.count}</td>
                <td class="p-2 border text-xs text-gray-600">${linkedBreakdown}</td>
                <td class="p-2 border text-center text-xs text-gray-400">صفر (تتبع فقط)</td>
            </tr>`;
        }).join('');

        // Giver dept summary (depts that provide services but collect little)
        const giverRows = giverDepts.map(d => {
            const coverage = d.given > 0 ? ((d.own / (d.own + d.given)) * 100).toFixed(0) : '0';
            return `<tr class="border-b hover:bg-gray-50">
                <td class="p-2 border font-semibold text-amber-700">${d.dept}</td>
                <td class="p-2 border text-left">${d.provided.toLocaleString()}</td>
                <td class="p-2 border text-left text-green-700">${d.own.toLocaleString()}</td>
                <td class="p-2 border text-left text-amber-700">${d.given.toLocaleString()}</td>
                <td class="p-2 border text-center">
                    <span class="px-2 py-0.5 rounded-full text-xs font-bold ${parseInt(coverage) < 30 ? 'bg-red-100 text-red-700' : 'bg-amber-100 text-amber-700'}">
                        ${coverage}% محصّل
                    </span>
                </td>
            </tr>`;
        }).join('');

        return `
            <div class="bg-white rounded-xl shadow overflow-hidden mb-6">
                <div class="p-4 bg-purple-50 border-b">
                    <h3 class="text-xl font-bold text-gray-800">🔬 نشاط الأقسام المساهِمة</h3>
                    <p class="text-sm text-gray-500 mt-1">
                        الأقسام التي تقدّم خدمات لكنها لا تحصّل إيرادها مباشرةً — الفترة: ${startDate} → ${endDate}
                    </p>
                    <p class="text-xs text-purple-600 mt-1">
                        هذا القسم يُظهر قيمة عمل كل قسم بصرف النظر عن جهة التحصيل — لتقييم الطاقة الإنتاجية الفعلية
                    </p>
                </div>
                <div class="p-4 space-y-6">

                    ${hasZeroEntries ? `
                    <div>
                        <h4 class="font-bold text-purple-700 mb-2 text-sm">
                            📋 سجلات التتبع الصفرية (وضع مساهمة الأقسام)
                        </h4>
                        <p class="text-xs text-gray-500 mb-3">
                            هذه إدخالات قيمتها صفر تُسجَّل لتتبع عدد الحالات التي شارك فيها القسم دون تحصيل إيرادها.
                        </p>
                        <div class="overflow-x-auto">
                            <table class="w-full text-sm border-collapse">
                                <thead>
                                    <tr class="bg-purple-50">
                                        <th class="p-2 border text-right">القسم المساهِم</th>
                                        <th class="p-2 border text-right">عدد الحالات</th>
                                        <th class="p-2 border text-right">موزّعة على</th>
                                        <th class="p-2 border text-right">القيمة المسجّلة</th>
                                    </tr>
                                </thead>
                                <tbody>${zeroRows}</tbody>
                            </table>
                        </div>
                    </div>
                    ` : ''}

                    ${hasGiverDepts ? `
                    <div>
                        <h4 class="font-bold text-amber-700 mb-2 text-sm">
                            📤 الأقسام التي تمنح إيرادها لأقسام أخرى (خدمات متقاطعة)
                        </h4>
                        <p class="text-xs text-gray-500 mb-3">
                            هذه الأقسام قدّمت خدمات بقيمة عالية لكنها حصّلت أقل من 20% منها — تُحصّل إيرادها أقسام أخرى.
                        </p>
                        <div class="overflow-x-auto">
                            <table class="w-full text-sm border-collapse">
                                <thead>
                                    <tr class="bg-amber-50">
                                        <th class="p-2 border text-right">القسم</th>
                                        <th class="p-2 border text-right">إجمالي الخدمات (ج.م)</th>
                                        <th class="p-2 border text-right bg-green-50">ما حصّله بنفسه (ج.م)</th>
                                        <th class="p-2 border text-right bg-amber-50">منحه لأقسام أخرى (ج.م)</th>
                                        <th class="p-2 border text-right">نسبة التحصيل الذاتي</th>
                                    </tr>
                                </thead>
                                <tbody>${giverRows}</tbody>
                            </table>
                        </div>
                    </div>
                    ` : ''}

                </div>
            </div>`;
    }

    function generateDailyBreakdown(data, startDate, endDate) {
        const directRows = data.filter(r => isDirect(r));
        const daily = {};
        directRows.forEach(r => {
            const date = r.revenue_date, dept = mainName(r), val = r.total_value || 0;
            if (!daily[date]) daily[date] = {};
            daily[date][dept] = (daily[date][dept] || 0) + val;
        });
        const allDepts = [...new Set(directRows.map(r => mainName(r)))].sort();
        const allDates = Object.keys(daily).sort();
        const deptTotals = {};
        allDepts.forEach(d => deptTotals[d] = 0);
        const rows = allDates.map(date => {
            const dayTotal = allDepts.reduce((s, d) => s + (daily[date][d] || 0), 0);
            const cells = allDepts.map(d => {
                const val = daily[date][d] || 0;
                deptTotals[d] += val;
                return `<td class="p-1.5 border text-left text-xs ${val>0?'text-gray-800':'text-gray-200'}">${val>0?val.toLocaleString():'—'}</td>`;
            }).join('');
            return `<tr class="border-b hover:bg-gray-50">
                <td class="p-1.5 border font-mono text-xs">${date}</td>
                ${cells}
                <td class="p-1.5 border text-left text-xs font-bold text-indigo-700">${dayTotal.toLocaleString()}</td>
            </tr>`;
        }).join('');
        const totalRow = allDepts.map(d =>
            `<td class="p-1.5 border text-left text-xs font-bold">${deptTotals[d].toLocaleString()}</td>`
        ).join('');
        const grandTotal = allDepts.reduce((s, d) => s + deptTotals[d], 0);

        return `
            <div class="bg-white rounded-xl shadow overflow-hidden mb-6">
                <div class="p-4 bg-cyan-50 border-b">
                    <h3 class="text-xl font-bold text-gray-800">📅 التفصيل اليومي للإيراد المحصّل</h3>
                    <p class="text-sm text-gray-500 mt-1">الفترة: ${startDate} → ${endDate} | سجلات مباشرة فقط</p>
                </div>
                <div class="overflow-x-auto p-4">
                    <table class="text-xs border-collapse">
                        <thead>
                            <tr class="bg-gray-100">
                                <th class="p-1.5 border text-right">التاريخ</th>
                                ${allDepts.map(d=>`<th class="p-1.5 border text-right">${d}</th>`).join('')}
                                <th class="p-1.5 border text-right bg-gray-200">الإجمالي اليومي</th>
                            </tr>
                        </thead>
                        <tbody>${rows}</tbody>
                        <tfoot>
                            <tr class="bg-gray-100 font-bold">
                                <td class="p-1.5 border">الإجمالي</td>
                                ${totalRow}
                                <td class="p-1.5 border text-left">${grandTotal.toLocaleString()}</td>
                            </tr>
                        </tfoot>
                    </table>
                </div>
            </div>`;
    }

    // ════════════════════════════════════════════════════════════════════════
    //  EXCEL EXPORT — 6 sheets
    // ════════════════════════════════════════════════════════════════════════

    async function ensureXlsxStyle() {
        if (window.XLSXStyle) return window.XLSXStyle;
        return new Promise(resolve => {
            const s = document.createElement('script');
            s.src = 'https://cdn.jsdelivr.net/npm/xlsx-js-style@1.2.0/dist/xlsx.bundle.js';
            s.onload  = () => resolve(window.XLSXStyle);
            s.onerror = () => { console.warn('xlsx-js-style unavailable'); resolve(null); };
            document.head.appendChild(s);
        });
    }

    // ── Palette ───────────────────────────────────────────────────────────────
    const XC = {
        NAVY:'1B3A6B', TEAL:'0D7377', GOLD:'F4A300', WHITE:'FFFFFF',
        DARK:'1A1A2E', GREEN_POS:'1A6B3C', RED_NEG:'B30000',
        SOFT_BLUE:'D6E4F0', SOFT_GRN:'D4EDDA', SOFT_RED:'F8D7DA',
        SOFT_GOLD:'FFF3CD', LIGHT_BG:'F0F4F8', S1:'FFFFFF', S2:'F7FAFC',
        AMBER:'8B6914',
    };

    // ── Style helpers ─────────────────────────────────────────────────────────
    function mkFill(hex) {
        return { patternType:'solid', fgColor:{ rgb: hex } };
    }

    // FIX: build a clean border object — no computed property issues
    function mkBorder() {
        const side = { style:'thin', color:{ rgb:'BDBDBD' } };
        return { top: side, bottom: side, left: side, right: side };
    }

    function mkOuterBorder() {
        const side = { style:'medium', color:{ rgb:'888888' } };
        return { top: side, bottom: side, left: side, right: side };
    }

    function hSt(bg, sz) {
        sz = sz || 10;
        return {
            font: { name:'Arial', sz, bold:true, color:{ rgb: XC.WHITE } },
            fill: mkFill(bg),
            alignment: { horizontal:'center', vertical:'center', wrapText:true },
            border: mkBorder(),
        };
    }

    function bSt(bg, align, bold, colorHex) {
        align    = align    || 'right';
        bold     = bold     || false;
        colorHex = colorHex || XC.DARK;
        return {
            font: { name:'Arial', sz:9, bold, color:{ rgb: colorHex } },
            fill: mkFill(bg),
            alignment: { horizontal: align, vertical:'center', wrapText:true },
            border: mkBorder(),
        };
    }

    function totSt(bg) {
        bg = bg || XC.NAVY;
        return {
            font: { name:'Arial', sz:10, bold:true, color:{ rgb: XC.GOLD } },
            fill: mkFill(bg),
            alignment: { horizontal:'right', vertical:'center' },
            border: mkBorder(),
        };
    }

    function kpiSt(bg) {
        return {
            font: { name:'Arial', sz:11, bold:true, color:{ rgb: XC.WHITE } },
            fill: mkFill(bg),
            alignment: { horizontal:'center', vertical:'center', wrapText:true },
            border: mkOuterBorder(),
        };
    }

    function noteSt(bg) {
        return {
            font: { name:'Arial', sz:9, color:{ rgb: XC.DARK } },
            fill: mkFill(bg),
            alignment: { horizontal:'left', vertical:'center', wrapText:true },
            border: mkBorder(),
        };
    }

    function gapSt(gap, ri) {
        const bg = gap > 1
            ? (ri % 2 ? 'C8EDD5' : XC.SOFT_GRN)
            : gap < -1
                ? (ri % 2 ? 'F5C2C7' : XC.SOFT_RED)
                : (ri % 2 ? 'FFF0B3' : XC.SOFT_GOLD);
        const fc = gap > 1 ? XC.GREEN_POS : gap < -1 ? XC.RED_NEG : XC.AMBER;
        return {
            font: { name:'Arial', sz:9, bold:true, color:{ rgb: fc } },
            fill: mkFill(bg),
            alignment: { horizontal:'right', vertical:'center' },
            border: mkBorder(),
        };
    }

    function clsSt(gap, ri) {
        const bg = gap > 1
            ? (ri % 2 ? 'C8EDD5' : XC.SOFT_GRN)
            : gap < -1
                ? (ri % 2 ? 'F5C2C7' : XC.SOFT_RED)
                : (ri % 2 ? 'FFF0B3' : XC.SOFT_GOLD);
        const fc = gap > 1 ? XC.GREEN_POS : gap < -1 ? XC.RED_NEG : XC.AMBER;
        return {
            font: { name:'Arial', sz:8, bold:true, color:{ rgb: fc } },
            fill: mkFill(bg),
            alignment: { horizontal:'left', vertical:'center', wrapText:true },
            border: mkBorder(),
        };
    }

    // ── Cell factory ──────────────────────────────────────────────────────────
    // FIX: always sets t (type) explicitly; never leaves it undefined
    function xc(v, s, z) {
        const t = (typeof v === 'number') ? 'n' : 's';
        const cell = { v: (v === null || v === undefined) ? '' : v, t, s: s || {} };
        if (z) cell.z = z;
        return cell;
    }

    // ── Worksheet builder ─────────────────────────────────────────────────────
    // FIX: removed '!rows' metadata entirely — it conflicted with xlsx-js-style
    // and was the primary cause of the "repaired content" warning.
    // Column widths and merges are still set correctly.
    function mkSheet(rows2d, colWidths, merges) {
        const ws = {};
        let maxR = 0, maxC = 0;

        rows2d.forEach(function(row, R) {
            if (!row || !row.length) return;
            row.forEach(function(cell, C) {
                if (cell == null) return;
                const addr = encodeCell(R, C);
                ws[addr] = (typeof cell === 'object' && 'v' in cell) ? cell : xc(String(cell));
                if (R > maxR) maxR = R;
                if (C > maxC) maxC = C;
            });
        });

        ws['!ref']    = 'A1:' + encodeCell(maxR, maxC);
        ws['!cols']   = (colWidths || []).map(function(w) { return { wch: w }; });
        ws['!merges'] = merges || [];
        return ws;
    }

    // FIX: renamed from cellAddr to encodeCell — clean implementation
    function encodeCell(r, c) {
        let col = '', n = c + 1;
        while (n > 0) {
            col = String.fromCharCode(64 + ((n - 1) % 26 + 1)) + col;
            n   = Math.floor((n - 1) / 26);
        }
        return col + (r + 1);
    }

    // Shorthand for merge range object
    function mrg(r1, c1, r2, c2) {
        return { s:{ r: r1, c: c1 }, e:{ r: r2, c: c2 } };
    }

    // ════════════════════════════════════════════════════════════════════════
    //  SHEET 1 — DASHBOARD
    //  Top section: 5 KPI tiles with real numeric totals.
    //  Bottom section: full dept summary table (same as Executive Summary).
    // ════════════════════════════════════════════════════════════════════════
    function buildDashboardSheet(data, period, startDate, endDate) {
        const stats        = buildDeptStats(data);
        const directRows   = data.filter(function(r) { return isDirect(r); });
        const crossRows    = data.filter(function(r) { return !isDirect(r); });
        const totalRevenue = directRows.reduce(function(s, r) { return s + r.total_value; }, 0);
        const totalAll     = data.reduce(function(s, r) { return s + r.total_value; }, 0);
        const totalCross   = crossRows.reduce(function(s, r) { return s + r.total_value; }, 0);
        const nDepts       = stats.length;
        const nDays        = new Set(data.map(function(r) { return r.revenue_date; })).size;
        const grandOwn     = stats.reduce(function(s, r) { return s + r.own; },      0);
        const grandProv    = stats.reduce(function(s, r) { return s + r.provided; }, 0);
        const grandGiven   = stats.reduce(function(s, r) { return s + r.given; },    0);
        const grandRcv     = stats.reduce(function(s, r) { return s + r.received; }, 0);
        const grandEcon    = stats.reduce(function(s, r) { return s + r.econ; },     0);
        const grandComb    = stats.reduce(function(s, r) { return s + r.combined; }, 0);

        const NC = 11;
        const rows = [], merges = [];

        // ── Row 0: main title ─────────────────────────────────────────────
        merges.push(mrg(0, 0, 0, NC - 1));
        rows.push([xc('Revenue Dashboard — Unified Revenue Report', hSt(XC.NAVY, 16))]);

        // ── Row 1: subtitle ───────────────────────────────────────────────
        merges.push(mrg(1, 0, 1, NC - 1));
        rows.push([xc(
            'Period: ' + period + '   |   Real Revenue = Direct Records (Main = Sub) Only   |   Combined column folds in Economy-attributed revenue, same logic as the live Dashboard module',
            { font:{ name:'Arial', sz:10, color:{ rgb:'CCDDEE' } }, fill: mkFill(XC.TEAL), alignment:{ horizontal:'center', wrapText:true } }
        )]);

        // ── Row 2: thin divider ───────────────────────────────────────────
        merges.push(mrg(2, 0, 2, NC - 1));
        rows.push([xc('', { fill: mkFill('0D2545') })]);

        // ── Rows 3-7: KPI tiles (each tile spans 2 cols × 5 rows) ─────────
        // We write 5 rows of empty cells first, then set the anchor cell value.
        // This avoids any index-arithmetic bugs from the original module.
        const kpis = [
            { label:'Net Revenue Collected\n(Direct rows only)',        val: totalRevenue,  unit:'EGP',   bg: XC.TEAL   },
            { label:'Total Services Value\n(incl. cross-tracking)',     val: totalAll,      unit:'EGP',   bg:'166436'   },
            { label:'Cross-Dept Transfer Value\n(tracking only)',       val: totalCross,    unit:'EGP',   bg:'8B4513'   },
            { label:'Departments',                                       val: nDepts,        unit:'depts', bg: XC.NAVY   },
            { label:'Report Days',                                       val: nDays,         unit:'days',  bg:'555577'   },
        ];

        // Push 5 blank rows (indices 3-7)
        for (let i = 0; i < 5; i++) rows.push(new Array(NC).fill(null));

        kpis.forEach(function(kpi, ki) {
            // Tile columns: 0-1, 2-3, 4-5, 6-7, 8-8
            const c1 = ki < 4 ? ki * 2     : 8;
            const c2 = ki < 4 ? ki * 2 + 1 : 8;
            merges.push(mrg(3, c1, 7, c2));
            const disp = (kpi.unit === 'EGP')
                ? kpi.val.toLocaleString('en-US', { minimumFractionDigits:2, maximumFractionDigits:2 })
                : String(kpi.val);
            // rows[3] is at index 3 in the array
            rows[3][c1] = xc(kpi.label + '\n\n' + disp + '\n' + kpi.unit, kpiSt(kpi.bg));
        });

        // ── Row 8: small spacer ───────────────────────────────────────────
        rows.push(new Array(NC).fill(null));

        // ── Row 9: section heading ────────────────────────────────────────
        merges.push(mrg(9, 0, 9, NC - 1));
        rows.push([xc('Department Revenue Summary  (Direct Records + Economy-Attributed, same logic as the Dashboard module)', hSt(XC.TEAL, 12))]);

        // ── Row 10: table header ──────────────────────────────────────────
        rows.push([
            xc('Department',                      hSt(XC.NAVY, 9)),
            xc('Total Services\n(incl. tracking)', hSt(XC.NAVY, 9)),
            xc('Direct Revenue\nCollected',        hSt(XC.NAVY, 9)),
            xc('Economy-Attributed\n(reference only)', hSt(XC.NAVY, 9)),
            xc('Combined Revenue\n(Direct + Economy)',  hSt(XC.NAVY, 9)),
            xc('Granted to\nOthers (tracking)',    hSt(XC.NAVY, 9)),
            xc('Received from\nOthers (tracking)', hSt(XC.NAVY, 9)),
            xc('Net Actual\nRevenue',              hSt(XC.NAVY, 9)),
            xc('Gap',                              hSt(XC.NAVY, 9)),
            xc('% of Total',                       hSt(XC.NAVY, 9)),
            xc('Classification',                   hSt(XC.NAVY, 9)),
        ]);

        // ── Rows 11+: data rows ───────────────────────────────────────────
        stats.forEach(function(r, ri) {
            const bg  = ri % 2 === 0 ? XC.S1 : XC.S2;
            const pct = grandOwn > 0 ? ((r.own / grandOwn) * 100).toFixed(1) + '%' : '0.0%';
            const cls = r.gap > 1  ? 'Net Provider — gives more than it receives'
                      : r.gap < -1 ? 'Net Receiver — receives more than it gives'
                      : 'Balanced';
            rows.push([
                xc(r.dept,     bSt(bg, 'left', true)),
                xc(r.provided, bSt(bg, 'right'), '#,##0.00'),
                xc(r.own,      bSt(bg, 'right', false, '1A5276'), '#,##0.00'),
                xc(r.econ,     bSt(bg, 'right', false, '0D7377'), '#,##0.00'),
                xc(r.combined, bSt(bg, 'right', true, '0D3B5C'), '#,##0.00'),
                xc(r.given,    bSt(bg, 'right', false, '8B4513'), '#,##0.00'),
                xc(r.received, bSt(bg, 'right', false, '4A235A'), '#,##0.00'),
                xc(r.net,      bSt(bg, 'right', true, XC.GREEN_POS), '#,##0.00'),
                xc(r.gap,      gapSt(r.gap, ri), '+#,##0.00;-#,##0.00;0'),
                xc(pct,        bSt(bg, 'center')),
                xc(cls,        clsSt(r.gap, ri)),
            ]);
        });

        // ── Totals row ────────────────────────────────────────────────────
        rows.push([
            xc('TOTAL',      totSt()),
            xc(grandProv,    Object.assign({}, totSt(), { z:'#,##0.00' })),
            xc(grandOwn,     Object.assign({}, totSt(), { z:'#,##0.00' })),
            xc(grandEcon,    Object.assign({}, totSt(), { z:'#,##0.00' })),
            xc(grandComb,    Object.assign({}, totSt(), { z:'#,##0.00' })),
            xc(grandGiven,   Object.assign({}, totSt(), { z:'#,##0.00' })),
            xc(grandRcv,     Object.assign({}, totSt(), { z:'#,##0.00' })),
            xc(grandOwn,     Object.assign({}, totSt(), { z:'#,##0.00' })),
            xc('—',          Object.assign({}, totSt(), { s: Object.assign({}, totSt().s, { alignment:{ horizontal:'center' } }) })),
            xc('100%',       Object.assign({}, totSt(), { s: Object.assign({}, totSt().s, { alignment:{ horizontal:'center' } }) })),
            xc('',           totSt()),
        ]);

        // ── Reconciliation note ──────────────────────────────────────────
        rows.push([]);
        merges.push(mrg(rows.length, 0, rows.length, NC - 1));
        rows.push([xc(
            'Note: "Combined Revenue" total (' + grandComb.toLocaleString('en-US', {minimumFractionDigits:2}) + ' EGP) is higher than the true facility total (' +
            grandOwn.toLocaleString('en-US', {minimumFractionDigits:2}) + ' EGP) by design — Economy money is shown twice for reference: once under the Economy department\'s own row, and again attributed to the department that actually delivered it. The true, single-counted facility total is "Direct Revenue Collected" / "Net Actual Revenue" — same figure the live Dashboard module reports.',
            noteSt(XC.SOFT_BLUE)
        )]);

        return mkSheet(rows, [24, 16, 16, 16, 16, 16, 16, 14, 12, 10, 30], merges);
    }

    // ════════════════════════════════════════════════════════════════════════
    //  SHEET 2 — EXECUTIVE SUMMARY
    // ════════════════════════════════════════════════════════════════════════
    function buildExecutiveSummarySheet(data, period) {
        const stats      = buildDeptStats(data);
        const grandOwn   = stats.reduce(function(s, r) { return s + r.own; },      0);
        const grandProv  = stats.reduce(function(s, r) { return s + r.provided; }, 0);
        const grandGiven = stats.reduce(function(s, r) { return s + r.given; },    0);
        const grandRcv   = stats.reduce(function(s, r) { return s + r.received; }, 0);
        const grandEcon  = stats.reduce(function(s, r) { return s + r.econ; },     0);
        const grandComb  = stats.reduce(function(s, r) { return s + r.combined; }, 0);
        const NC = 11;
        const rows = [], merges = [];

        // Title
        merges.push(mrg(0, 0, 0, NC - 1));
        rows.push([xc('Executive Revenue Summary — ' + period, hSt(XC.NAVY, 15))]);

        merges.push(mrg(1, 0, 1, NC - 1));
        rows.push([xc(
            'Note: Net Actual Revenue = Direct Records Only (Main = Sub)  |  Cross records are tracking entries — NOT counted as revenue  |  Combined Revenue folds in Economy-attributed money, same logic as the live Dashboard module',
            { font:{ name:'Arial', sz:9, color:{ rgb:'CCDDEE' } }, fill: mkFill(XC.TEAL), alignment:{ horizontal:'center', wrapText:true } }
        )]);
        rows.push([]); // spacer row 2

        // Table header (row 3)
        rows.push([
            xc('Department',                           hSt(XC.NAVY, 9)),
            xc('Total Services\nRendered',             hSt(XC.NAVY, 9)),
            xc('Direct Revenue\nCollected (Real)',     hSt(XC.NAVY, 9)),
            xc('Economy-Attributed\n(reference only)', hSt(XC.NAVY, 9)),
            xc('Combined Revenue\n(Direct + Economy)',  hSt(XC.NAVY, 9)),
            xc('Granted to\nOther Depts',              hSt(XC.NAVY, 9)),
            xc('Received from\nOther Depts',           hSt(XC.NAVY, 9)),
            xc('Net Actual\nRevenue (Real)',            hSt(XC.NAVY, 9)),
            xc('Gap\n(Granted − Received)',             hSt(XC.NAVY, 9)),
            xc('% of Total',                           hSt(XC.NAVY, 9)),
            xc('Gap Classification',                   hSt(XC.NAVY, 9)),
        ]);

        stats.forEach(function(r, ri) {
            const bg  = ri % 2 === 0 ? XC.S1 : XC.S2;
            const pct = grandOwn > 0 ? ((r.own / grandOwn) * 100).toFixed(1) + '%' : '0.0%';
            const cls = r.gap > 1  ? 'Net Provider — gives more than it receives'
                      : r.gap < -1 ? 'Net Receiver — receives more than it gives'
                      : 'Balanced';
            rows.push([
                xc(r.dept,     bSt(bg, 'left', true)),
                xc(r.provided, bSt(bg, 'right'), '#,##0.00'),
                xc(r.own,      bSt(bg, 'right', false, '1A5276'), '#,##0.00'),
                xc(r.econ,     bSt(bg, 'right', false, '0D7377'), '#,##0.00'),
                xc(r.combined, bSt(bg, 'right', true, '0D3B5C'), '#,##0.00'),
                xc(r.given,    bSt(bg, 'right', false, '8B4513'), '#,##0.00'),
                xc(r.received, bSt(bg, 'right', false, '4A235A'), '#,##0.00'),
                xc(r.net,      bSt(bg, 'right', true, XC.GREEN_POS), '#,##0.00'),
                xc(r.gap,      gapSt(r.gap, ri), '+#,##0.00;-#,##0.00;0'),
                xc(pct,        bSt(bg, 'center')),
                xc(cls,        clsSt(r.gap, ri)),
            ]);
        });

        rows.push([
            xc('TOTAL',     totSt()),
            xc(grandProv,   Object.assign({}, totSt(), { z:'#,##0.00' })),
            xc(grandOwn,    Object.assign({}, totSt(), { z:'#,##0.00' })),
            xc(grandEcon,   Object.assign({}, totSt(), { z:'#,##0.00' })),
            xc(grandComb,   Object.assign({}, totSt(), { z:'#,##0.00' })),
            xc(grandGiven,  Object.assign({}, totSt(), { z:'#,##0.00' })),
            xc(grandRcv,    Object.assign({}, totSt(), { z:'#,##0.00' })),
            xc(grandOwn,    Object.assign({}, totSt(), { z:'#,##0.00' })),
            xc('—',         totSt()),
            xc('100%',      totSt()),
            xc('',          totSt()),
        ]);

        // Notes section
        rows.push([]); // spacer
        merges.push(mrg(rows.length, 0, rows.length, NC - 1));
        rows.push([xc('Definitions & Notes', hSt(XC.TEAL, 11))]);

        const notes = [
            'Net Actual Revenue = sum of Direct records (Main = Sub) only — this is the true revenue collected by each department.',
            'Cross records (Main ≠ Sub) are tracking-only entries: revenue is collected by the Sub dept and already counted there.',
            'Total Services Rendered = all records for the Main dept (Direct + Cross) — reflects actual workload, not revenue.',
            'Granted to Other Depts = services the dept performed whose revenue is collected by another dept (tracking only).',
            'Gap = Granted to Others − Received from Others   (positive = Net Provider,  negative = Net Receiver).',
            'Economy-Attributed = the portion of the Economy department\'s own revenue that this department actually delivered (tagged via the providing-department field, or the pre-migration fallback department for older untagged rows) — mirrors the Dashboard module\'s per-department card total exactly.',
            'Combined Revenue = Direct Revenue Collected + Economy-Attributed. This is the figure that matches each department\'s card total on the live Dashboard — it is NOT the same as this department\'s single-counted share of facility revenue, since Economy money is intentionally shown twice (once here, once under the Economy row) for workload visibility.',
            'Data integrity: sum of "Direct Revenue Collected" across all depts = total facility revenue (each EGP counted once). Sum of "Combined Revenue" will be higher than this by exactly the Economy-Attributed total — that duplication is expected, not an error.',
        ];
        notes.forEach(function(note, ni) {
            merges.push(mrg(rows.length, 0, rows.length, NC - 1));
            rows.push([xc('•  ' + note, noteSt(ni % 2 === 0 ? XC.SOFT_BLUE : XC.LIGHT_BG))]);
        });

        return mkSheet(rows, [26, 16, 18, 18, 18, 16, 18, 16, 18, 12, 36], merges);
    }

    // ════════════════════════════════════════════════════════════════════════
    //  SHEET 3 — CROSS-DEPT MATRIX
    // ════════════════════════════════════════════════════════════════════════
    function buildCrossMatrixSheet(data, period) {
        const cm     = buildCrossMatrix(data);
        const allD   = [...new Set([...cm.mains, ...cm.subs])].sort();
        const NC     = allD.length + 2;
        const rows = [], merges = [];

        merges.push(mrg(0, 0, 0, NC - 1));
        rows.push([xc('Cross-Department Service Flow Matrix', hSt(XC.TEAL, 14))]);

        merges.push(mrg(1, 0, 1, NC - 1));
        rows.push([xc(
            'Period: ' + period + '   |   Rows = Service Provider Dept   |   Columns = Revenue Collector Dept   |   Values in EGP   |   TRACKING ONLY — not double-counted in revenue',
            { font:{ name:'Arial', sz:9, color:{ rgb:'CCDDEE' } }, fill: mkFill(XC.TEAL), alignment:{ horizontal:'center', wrapText:true } }
        )]);
        rows.push([]); // spacer

        // Header
        const hdr = [xc('Provider \\ Collector', hSt(XC.NAVY, 9))];
        allD.forEach(function(d) { hdr.push(xc(d, hSt(XC.NAVY, 8))); });
        hdr.push(xc('Row Total\n(Granted)', hSt(XC.TEAL, 9)));
        rows.push(hdr);

        cm.mains.forEach(function(prov, ri) {
            const bg  = ri % 2 === 0 ? XC.S1 : XC.S2;
            const row = [xc(prov, bSt('FFF3E0', 'left', true))];
            let rowT  = 0;
            allD.forEach(function(coll) {
                const v = (cm.matrix[prov] && cm.matrix[prov][coll]) || 0;
                if (v > 0) {
                    row.push(xc(v, {
                        font: { name:'Arial', sz:9, bold:true, color:{ rgb: XC.GREEN_POS } },
                        fill: mkFill(XC.SOFT_GRN),
                        alignment: { horizontal:'right', vertical:'center' },
                        border: mkBorder(),
                        z: '#,##0.00',
                    }));
                    rowT += v;
                } else {
                    row.push(xc('—', bSt(bg, 'center', false, 'CCCCCC')));
                }
            });
            row.push(rowT > 0
                ? xc(rowT, { font:{ name:'Arial', sz:9, bold:true, color:{ rgb:'8B4513' } }, fill: mkFill(XC.SOFT_GOLD), alignment:{ horizontal:'right' }, border: mkBorder(), z:'#,##0.00' })
                : xc('—', bSt(bg, 'center'))
            );
            rows.push(row);
        });

        // Column totals
        const totR = [xc('Column Total (Received)', totSt())];
        let grand  = 0;
        allD.forEach(function(coll) {
            const t = cm.mains.reduce(function(s, m) { return s + ((cm.matrix[m] && cm.matrix[m][coll]) || 0); }, 0);
            totR.push(xc(t || null, Object.assign({}, totSt(), { z:'#,##0.00' })));
            grand += t;
        });
        totR.push(xc(grand, Object.assign({}, totSt(XC.TEAL), { z:'#,##0.00' })));
        rows.push(totR);

        rows.push([]); // spacer
        merges.push(mrg(rows.length, 0, rows.length, NC - 1));
        rows.push([xc(
            'Total cross-dept service value (tracking only — NOT included in revenue figures): ' + grand.toLocaleString('en-US', { minimumFractionDigits:2 }) + ' EGP',
            { font:{ name:'Arial', sz:11, bold:true, color:{ rgb: XC.WHITE } }, fill: mkFill(XC.TEAL), alignment:{ horizontal:'center' }, border: mkBorder() }
        )]);

        return mkSheet(rows, [22, ...allD.map(function() { return 14; }), 16], merges);
    }

    // ════════════════════════════════════════════════════════════════════════
    //  SHEET 4 — FINANCIAL CATEGORIES
    // ════════════════════════════════════════════════════════════════════════
    function buildFinancialCategoriesSheet(data, period) {
        const directRows = data.filter(function(r) { return isDirect(r); });
        const depts      = [...new Set(directRows.map(function(r) { return mainName(r); }))].sort();
        const catDept    = {};
        directRows.forEach(function(r) {
            const c = catName(r), d = mainName(r), v = r.total_value || 0;
            if (!catDept[c]) catDept[c] = {};
            catDept[c][d] = (catDept[c][d] || 0) + v;
        });
        const cats     = Object.keys(catDept).sort();
        const grandRev = directRows.reduce(function(s, r) { return s + r.total_value; }, 0);
        const NC       = depts.length + 3;
        const rows = [], merges = [];

        merges.push(mrg(0, 0, 0, NC - 1));
        rows.push([xc('Revenue Breakdown by Financial Category', hSt('166436', 14))]);

        merges.push(mrg(1, 0, 1, NC - 1));
        rows.push([xc(
            'Period: ' + period + '   |   Real Revenue Only (Direct Records — Main = Sub)',
            { font:{ name:'Arial', sz:9, color:{ rgb:'CCDDEE' } }, fill: mkFill(XC.TEAL), alignment:{ horizontal:'center' } }
        )]);
        rows.push([]); // spacer

        // Header
        const hdr = [xc('Financial Category', hSt('166436', 9))];
        depts.forEach(function(d) { hdr.push(xc(d, hSt('166436', 8))); });
        hdr.push(xc('Total',       hSt('166436', 9)));
        hdr.push(xc('% of All',    hSt('166436', 9)));
        rows.push(hdr);

        const CAT_BG = { 'نفقة':'E8F5E9', 'التأمين':'E3F2FD', 'تأمين صحي شامل':'F3E5F5', 'تعاقد':'FBE9E7', 'علاج على نفقة':'E0F7FA', 'اقتصادي':'FFF9E6' };

        cats.forEach(function(cat, ri) {
            const bg     = (Object.keys(CAT_BG).find(function(k) { return cat.includes(k); }) && CAT_BG[Object.keys(CAT_BG).find(function(k) { return cat.includes(k); })]) || (ri % 2 === 0 ? XC.S1 : XC.S2);
            const catClean = cat.replace(/"/g, '');
            const row    = [xc(catClean, bSt(bg, 'right', true))];
            let rowT     = 0;
            depts.forEach(function(d) {
                const v = (catDept[cat] && catDept[cat][d]) || 0;
                row.push(xc(v || null, Object.assign({}, bSt(bg, 'right'), { z:'#,##0.00' })));
                rowT += v;
            });
            const pct = grandRev > 0 ? ((rowT / grandRev) * 100).toFixed(1) + '%' : '0.0%';
            row.push(xc(rowT, { font:{ name:'Arial', sz:9, bold:true, color:{ rgb:'166436' } }, fill: mkFill(XC.SOFT_GRN), alignment:{ horizontal:'right' }, border: mkBorder(), z:'#,##0.00' }));
            row.push(xc(pct,  bSt(bg, 'center')));
            rows.push(row);
        });

        // Totals
        const totR = [xc('TOTAL', totSt())];
        depts.forEach(function(d) {
            const t = cats.reduce(function(s, c) { return s + ((catDept[c] && catDept[c][d]) || 0); }, 0);
            totR.push(xc(t || null, Object.assign({}, totSt(), { z:'#,##0.00' })));
        });
        totR.push(xc(grandRev, Object.assign({}, totSt(), { z:'#,##0.00' })));
        totR.push(xc('100%',   Object.assign({}, totSt(), { alignment:{ horizontal:'center' } })));
        rows.push(totR);

        return mkSheet(rows, [24, ...depts.map(function() { return 14; }), 16, 12], merges);
    }

    // ════════════════════════════════════════════════════════════════════════
    //  SHEET 5 — SERVICE TYPE / MEDICATION BREAKDOWN
    //  Dept × service_type matrix for the 8 designated depts, plus a combined
    //  medication total (pharmacy depts + "دواء"-tagged entries).
    // ════════════════════════════════════════════════════════════════════════
    function buildServiceTypeSheet(data, period) {
        const st    = buildServiceTypeStats(data);
        const types = st.types.length ? st.types : [MED_SERVICE_TYPE];
        const depts = st.depts;
        const NC    = types.length + 2;
        const rows = [], merges = [];

        merges.push(mrg(0, 0, 0, NC - 1));
        rows.push([xc('Revenue Breakdown by Service Type (Medication Tracking)', hSt('0D7377', 14))]);

        merges.push(mrg(1, 0, 1, NC - 1));
        rows.push([xc(
            'Period: ' + period + '   |   Applies to the 8 designated departments only   |   Direct records only',
            { font:{ name:'Arial', sz:9, color:{ rgb:'CCDDEE' } }, fill: mkFill(XC.TEAL), alignment:{ horizontal:'center' } }
        )]);
        rows.push([]); // spacer

        const hdr = [xc('Department', hSt('0D7377', 9))];
        types.forEach(function(t) { hdr.push(xc(t, hSt('0D7377', 8))); });
        hdr.push(xc('Total', hSt('0D7377', 9)));
        rows.push(hdr);

        if (!depts.length) {
            merges.push(mrg(rows.length, 0, rows.length, NC - 1));
            rows.push([xc('No service-type-tagged entries in this period.', bSt('FFFDE7', 'center'))]);
        }

        depts.forEach(function(d, ri) {
            const bg  = ri % 2 === 0 ? XC.S1 : XC.S2;
            const row = [xc(d, bSt(bg, 'right', true))];
            let rowT  = 0;
            types.forEach(function(t) {
                const v     = (st.byDept[d] && st.byDept[d][t]) || 0;
                const isMed = t === MED_SERVICE_TYPE;
                row.push(xc(v || null, Object.assign({}, bSt(isMed ? XC.SOFT_BLUE : bg, 'right', isMed), { z:'#,##0.00' })));
                rowT += v;
            });
            row.push(xc(rowT, Object.assign({}, bSt(XC.SOFT_GRN, 'right', true, XC.GREEN_POS), { z:'#,##0.00' })));
            rows.push(row);
        });

        if (depts.length) {
            const totR = [xc('TOTAL', totSt())];
            types.forEach(function(t) { totR.push(xc(st.byType[t] || null, Object.assign({}, totSt(), { z:'#,##0.00' }))); });
            totR.push(xc(st.taggedTotal, Object.assign({}, totSt(), { z:'#,##0.00' })));
            rows.push(totR);
        }

        // Combined medication total block
        rows.push([]);
        merges.push(mrg(rows.length, 0, rows.length, NC - 1));
        rows.push([xc('Combined Medication Value (All Sources)', hSt(XC.NAVY, 10))]);

        merges.push(mrg(rows.length, 1, rows.length, NC - 1));
        rows.push([
            xc('Pharmacy Departments (direct — outpatient/inpatient/daycare)', bSt(XC.LIGHT_BG, 'right', true)),
            xc(st.pharmTotal, Object.assign({}, bSt(XC.SOFT_BLUE, 'right', true), { z:'#,##0.00' })),
        ]);
        merges.push(mrg(rows.length, 1, rows.length, NC - 1));
        rows.push([
            xc('Tagged "دواء" — 8 designated departments', bSt(XC.LIGHT_BG, 'right', true)),
            xc(st.medFromTagging, Object.assign({}, bSt(XC.SOFT_BLUE, 'right', true), { z:'#,##0.00' })),
        ]);
        merges.push(mrg(rows.length, 1, rows.length, NC - 1));
        rows.push([
            xc('Grand Total — Medication Dispensed', totSt(XC.NAVY)),
            xc(st.medGrandTotal, Object.assign({}, totSt(XC.NAVY), { z:'#,##0.00' })),
        ]);

        // Methodology note
        rows.push([]);
        merges.push(mrg(rows.length, 0, rows.length, NC - 1));
        rows.push([xc('Methodology Notes', hSt(XC.TEAL, 10))]);
        const notes = [
            'Applies only to: ' + SERVICE_TYPE_DEPTS.join(', ') + '.',
            'Each bill from these departments represents a single service type — the field is mandatory when submitting.',
            'Pharmacy, Scan, Lab, Blood Bank, and Intervention departments are excluded — they already dispense a single, known service type.',
            'Grand Total = pharmacy-department direct revenue + "دواء"-tagged entries from the 8 designated departments.',
        ];
        notes.forEach(function(note, ni) {
            merges.push(mrg(rows.length, 0, rows.length, NC - 1));
            rows.push([xc('•  ' + note, noteSt(ni % 2 === 0 ? XC.SOFT_BLUE : XC.LIGHT_BG))]);
        });

        return mkSheet(rows, [30, ...types.map(function() { return 14; }), 16], merges);
    }

    // ════════════════════════════════════════════════════════════════════════
    //  SHEET 6 — DAILY BREAKDOWN
    // ════════════════════════════════════════════════════════════════════════
    function buildDailyBreakdownSheet(data, period) {
        const directRows = data.filter(function(r) { return isDirect(r); });
        const depts      = [...new Set(directRows.map(function(r) { return mainName(r); }))].sort();
        const daily      = {};
        const DAY_BG     = ['E8EAF6','FCE4EC','E0F2F1','FFF3E0','F3E5F5','E8F5E9','FFF9C4'];

        directRows.forEach(function(r) {
            const date = r.revenue_date, d = mainName(r), v = r.total_value || 0;
            if (!daily[date]) daily[date] = {};
            daily[date][d] = (daily[date][d] || 0) + v;
        });

        const dates    = Object.keys(daily).sort();
        const NC       = depts.length + 2;
        const rows = [], merges = [];
        const deptTot  = {};
        depts.forEach(function(d) { deptTot[d] = 0; });

        merges.push(mrg(0, 0, 0, NC - 1));
        rows.push([xc('Daily Revenue Breakdown by Department', hSt('8B4513', 14))]);

        merges.push(mrg(1, 0, 1, NC - 1));
        rows.push([xc(
            'Period: ' + period + '   |   Real Revenue Only (Direct Records)   |   Gold cell = highest earner for that day',
            { font:{ name:'Arial', sz:9, color:{ rgb:'CCDDEE' } }, fill: mkFill(XC.TEAL), alignment:{ horizontal:'center' } }
        )]);
        rows.push([]); // spacer

        const hdr = [xc('Date', hSt('8B4513', 9))];
        depts.forEach(function(d) { hdr.push(xc(d, hSt('8B4513', 8))); });
        hdr.push(xc('Daily Total', hSt('8B4513', 9)));
        rows.push(hdr);

        dates.forEach(function(date, ri) {
            const bg      = DAY_BG[ri % DAY_BG.length];
            const dayVals = depts.map(function(d) { return (daily[date] && daily[date][d]) || 0; });
            const dayMax  = Math.max.apply(null, dayVals);
            const row     = [xc(date, bSt(bg, 'center', true))];
            dayVals.forEach(function(v, i) {
                deptTot[depts[i]] += v;
                const isMax = (v === dayMax && dayMax > 0);
                row.push(xc(v || null, isMax
                    ? { font:{ name:'Arial', sz:9, bold:true, color:{ rgb: XC.DARK } }, fill: mkFill(XC.GOLD), alignment:{ horizontal:'right' }, border: mkBorder(), z:'#,##0.00' }
                    : Object.assign({}, bSt(bg, 'right'), { z:'#,##0.00' })
                ));
            });
            const dayT = dayVals.reduce(function(a, b) { return a + b; }, 0);
            row.push(xc(dayT, { font:{ name:'Arial', sz:9, bold:true, color:{ rgb:'8B4513' } }, fill: mkFill(ri % 2 === 0 ? XC.SOFT_GOLD : 'FFF0B3'), alignment:{ horizontal:'right' }, border: mkBorder(), z:'#,##0.00' }));
            rows.push(row);
        });

        const totR = [xc('TOTAL', Object.assign({}, totSt(), { alignment:{ horizontal:'center' } }))];
        let grand  = 0;
        depts.forEach(function(d) {
            totR.push(xc(deptTot[d] || null, Object.assign({}, totSt(), { z:'#,##0.00' })));
            grand += deptTot[d];
        });
        totR.push(xc(grand, Object.assign({}, totSt(XC.TEAL), { z:'#,##0.00' })));
        rows.push(totR);

        return mkSheet(rows, [14, ...depts.map(function() { return 14; }), 16], merges);
    }

    // ════════════════════════════════════════════════════════════════════════
    //  SHEET 7 — TRANSACTION DETAIL  (Arabic data preserved as-is)
    // ════════════════════════════════════════════════════════════════════════
    function buildTransactionDetailSheet(data, period) {
        const NC = 13;
        const rows = [], merges = [];

        merges.push(mrg(0, 0, 0, NC - 1));
        rows.push([xc('Transaction Detail — All Records', hSt('4A148C', 14))]);

        merges.push(mrg(1, 0, 1, NC - 1));
        rows.push([xc(
            'Period: ' + period + '   |   Green = Direct / Real Revenue (Main = Sub)   |   Yellow = Cross-Dept Tracking Only (Main ≠ Sub) — NOT counted in revenue   |   Actual Providing Dept (*) = pre-migration row, not yet tagged, shown under the fallback department',
            { font:{ name:'Arial', sz:9, color:{ rgb:'CCDDEE' } }, fill: mkFill(XC.TEAL), alignment:{ horizontal:'center', wrapText:true } }
        )]);
        rows.push([]); // spacer

        // English column headers; Arabic data stays Arabic below
        rows.push([
            xc('Date',               hSt('4A148C', 9)),
            xc('Decision No.',       hSt('4A148C', 9)),
            xc('Patient Name',       hSt('4A148C', 9)),
            xc('National ID',        hSt('4A148C', 9)),
            xc('Provider Dept',      hSt('4A148C', 9)),
            xc('Collector Dept',     hSt('4A148C', 9)),
            xc('Actual Providing Dept (Economy)', hSt('4A148C', 9)),  // Arabic value kept below
            xc('Record Type',        hSt('4A148C', 9)),
            xc('Financial Category', hSt('4A148C', 9)),  // Arabic value kept below
            xc('Service Type',       hSt('4A148C', 9)),  // Arabic value kept below (8 depts only)
            xc('Surgery / Endoscopy', hSt('4A148C', 9)),
            xc('Amount (EGP)',       hSt('4A148C', 9)),
            xc('Notes',              hSt('4A148C', 9)),
        ]);

        data.forEach(function(r, ri) {
            const direct    = isDirect(r);
            const bg        = direct ? (ri % 2 === 0 ? XC.SOFT_GRN : 'C8EDD5')
                                     : (ri % 2 === 0 ? XC.SOFT_GOLD : 'FFF0B3');
            const typeLabel = direct ? 'Direct (Main = Sub)' : 'Cross-Dept (Main ≠ Sub)';
            const typeFg    = direct ? XC.GREEN_POS : '8B4513';

            const econ      = economyProvidingDept(r);
            const econText  = econ ? (econ.text + (econ.isFallback ? ' *' : '')) : '—';
            const econStyle = econ
                ? Object.assign({}, bSt(bg, 'right'), econ.isFallback
                    ? { font:{ name:'Arial', sz:9, italic:true, color:{ rgb:'8B4513' } } }
                    : { font:{ name:'Arial', sz:9, bold:true, color:{ rgb:'1B3A6B' } } })
                : bSt(bg, 'center');

            rows.push([
                xc(r.revenue_date               || '—', bSt(bg, 'center')),
                xc(r.decree_number              || '—', bSt(bg, 'center')),
                xc((r.patients && r.patients.name)         || '—', bSt(bg, 'right')),   // Arabic name kept
                xc((r.patients && r.patients.national_id)  || '—', bSt(bg, 'center')),  // Arabic ID kept
                xc(mainName(r),                           bSt(bg, 'right')),             // Arabic dept kept
                xc(subName(r),                            bSt(bg, 'right')),             // Arabic dept kept
                xc(econText,                              econStyle),                    // Arabic dept kept — economy rows only
                xc(typeLabel, { font:{ name:'Arial', sz:8, bold:true, color:{ rgb: typeFg } }, fill: mkFill(bg), alignment:{ horizontal:'center', vertical:'center' }, border: mkBorder() }),
                xc(catName(r),                            bSt(bg, 'right')),             // Arabic category kept
                xc(svcType(r)                    || '—', Object.assign({}, bSt(bg, 'right'), svcType(r) === MED_SERVICE_TYPE ? { font:{ name:'Arial', sz:9, bold:true, color:{ rgb:'1B3A6B' } } } : {})), // Arabic service type kept
                xc(r.surgery_service_kind === 'endoscopy' ? 'Endoscopy (مناظير)' : (r.surgery_service_kind === 'surgery' ? 'Surgery (جراحه)' : '—'), bSt(bg, 'center')),
                xc(r.total_value || 0,                    Object.assign({}, bSt(bg, 'right', true), { z:'#,##0.00' })),
                xc(r.notes                      || '—', bSt(bg, 'right')),
            ]);
        });

        return mkSheet(rows, [13, 14, 24, 16, 22, 22, 24, 22, 18, 16, 18, 14, 22], merges);
    }

    // ════════════════════════════════════════════════════════════════════════
    //  SHEET 8 — CONTRIBUTING DEPARTMENT ACTIVITY (Pathology pattern)
    // ════════════════════════════════════════════════════════════════════════
    function buildContribDeptSheet(data, period) {
        const { zeroCounts, giverDepts, zeroContrib } = buildContribStats(data);
        const NC = 6;
        const rows = [], merges = [];

        merges.push(mrg(0, 0, 0, NC - 1));
        rows.push([xc('Contributing Department Activity Report', hSt('6A0DAD', 14))]);

        merges.push(mrg(1, 0, 1, NC - 1));
        rows.push([xc(
            'Period: ' + period + '   |   Departments that provide services without collecting their revenue directly',
            { font:{ name:'Arial', sz:9, color:{ rgb:'CCDDEE' } }, fill: mkFill(XC.TEAL), alignment:{ horizontal:'center', wrapText:true } }
        )]);
        rows.push([]);

        // Section A: Zero-value tracking entries
        merges.push(mrg(rows.length, 0, rows.length, NC - 1));
        rows.push([xc('SECTION A — Zero-Value Tracking Entries (Pathology Pattern)', hSt('6A0DAD', 10))]);

        rows.push([
            xc('Contributing Dept',  hSt('6A0DAD', 9)),
            xc('Case Count',         hSt('6A0DAD', 9)),
            xc('Linked To (Collector)', hSt('6A0DAD', 9)),
            xc('Cases to Collector', hSt('6A0DAD', 9)),
            xc('Recorded Value',     hSt('6A0DAD', 9)),
            xc('Note',               hSt('6A0DAD', 9)),
        ]);

        const PBGS = ['F3E5F5','EDE7F6'];
        let ri = 0;
        Object.entries(zeroCounts).forEach(function([dept, info]) {
            const bg = PBGS[ri % 2];
            // First row for dept: show total count
            const collectorList = Object.entries(info.linkedTo)
                .map(function([c, cnt]) { return c + ' (' + cnt + ')'; }).join(', ');
            rows.push([
                xc(dept,          bSt(bg, 'right', true, '6A0DAD')),
                xc(info.count,    bSt(bg, 'center', true)),
                xc(collectorList, bSt(bg, 'right')),
                xc('',            bSt(bg, 'center')),
                xc(0,             Object.assign({}, bSt(bg, 'right'), { z:'#,##0.00' })),
                xc('Tracking only — zero-value contribution entry', bSt(bg, 'right')),
            ]);
            ri++;
        });

        if (Object.keys(zeroCounts).length === 0) {
            merges.push(mrg(rows.length, 0, rows.length, NC - 1));
            rows.push([xc('No zero-value contribution entries in this period.', bSt('FFFDE7', 'center'))]);
        }

        // Section B: High-giver depts
        rows.push([]);
        merges.push(mrg(rows.length, 0, rows.length, NC - 1));
        rows.push([xc('SECTION B — Departments Granting Revenue to Other Depts (< 20% Self-Collected)', hSt('8B4513', 10))]);

        rows.push([
            xc('Department',           hSt('8B4513', 9)),
            xc('Total Services (EGP)', hSt('8B4513', 9)),
            xc('Own Collected (EGP)',  hSt('8B4513', 9)),
            xc('Granted Out (EGP)',    hSt('8B4513', 9)),
            xc('Self-Collect %',       hSt('8B4513', 9)),
            xc('Classification',       hSt('8B4513', 9)),
        ]);

        giverDepts.forEach(function(d, ri) {
            const bg = ri % 2 === 0 ? XC.SOFT_GOLD : 'FFF0B3';
            const pct = d.given > 0 ? ((d.own / (d.own + d.given)) * 100).toFixed(1) + '%' : '0.0%';
            const cls = parseFloat(pct) < 20 ? 'Low self-collection — primarily a service provider dept'
                                              : 'Moderate self-collection';
            rows.push([
                xc(d.dept,      bSt(bg, 'right', true, '8B4513')),
                xc(d.provided,  Object.assign({}, bSt(bg, 'right'), { z:'#,##0.00' })),
                xc(d.own,       Object.assign({}, bSt(XC.SOFT_GRN, 'right', true, XC.GREEN_POS), { z:'#,##0.00' })),
                xc(d.given,     Object.assign({}, bSt(XC.SOFT_GOLD, 'right', true, '8B4513'), { z:'#,##0.00' })),
                xc(pct,         bSt(bg, 'center', true)),
                xc(cls,         bSt(bg, 'right')),
            ]);
        });

        if (giverDepts.length === 0) {
            merges.push(mrg(rows.length, 0, rows.length, NC - 1));
            rows.push([xc('No high-giver departments identified in this period.', bSt('FFFDE7', 'center'))]);
        }

        // Methodology note
        rows.push([]);
        merges.push(mrg(rows.length, 0, rows.length, NC - 1));
        rows.push([xc('Methodology Notes', hSt(XC.TEAL, 10))]);
        const notes2 = [
            'Section A shows departments that submitted zero-value tracking entries — used for departments like Pathology that participate in services without directly collecting revenue.',
            'Section B shows departments where granted-out value exceeds own-collected by 5× or more — indicates service providers whose revenue flows to collecting depts.',
            'These figures do NOT affect the real revenue totals in the Dashboard sheet — they are informational only.',
            'Use Section A case counts to evaluate a contributing department\'s actual workload vs its direct revenue figure.',
        ];
        notes2.forEach(function(note, ni) {
            merges.push(mrg(rows.length, 0, rows.length, NC - 1));
            rows.push([xc('•  ' + note, noteSt(ni % 2 === 0 ? XC.SOFT_BLUE : XC.LIGHT_BG))]);
        });

        return mkSheet(rows, [26, 14, 32, 16, 16, 40], merges);
    }

    // ════════════════════════════════════════════════════════════════════════
    //  Main export — 8 sheets
    // ════════════════════════════════════════════════════════════════════════
    async function exportStatsToExcel() {
        if (!currentStatsData || !currentStatsData.length) {
            window.showToast('لا توجد بيانات للتصدير', 'error');
            return;
        }

        window.showToast('جاري تجهيز ملف Excel...', 'info');

        const XS   = await ensureXlsxStyle();
        const xlib = XS || window.XLSX;
        if (!xlib) { window.showToast('مكتبة Excel غير متاحة', 'error'); return; }

        const startDate = document.getElementById('statsStartDate').value;
        const endDate   = document.getElementById('statsEndDate').value;
        const period    = startDate + '  to  ' + endDate;
        const data      = currentStatsData;

        try {
            const wb = xlib.utils.book_new();

            const sheets = [
                { ws: buildDashboardSheet(data, period, startDate, endDate), name:'Dashboard',            color: XC.NAVY   },
                { ws: buildExecutiveSummarySheet(data, period),              name:'Executive Summary',    color: XC.TEAL   },
                { ws: buildCrossMatrixSheet(data, period),                   name:'Cross-Dept Matrix',    color:'8B4513'   },
                { ws: buildFinancialCategoriesSheet(data, period),           name:'Financial Categories', color:'166436'   },
                { ws: buildServiceTypeSheet(data, period),                   name:'Service Type',         color:'0D7377'   },
                { ws: buildDailyBreakdownSheet(data, period),                name:'Daily Breakdown',      color:'9C3600'   },
                { ws: buildTransactionDetailSheet(data, period),             name:'Transaction Detail',   color:'4A148C'   },
                { ws: buildContribDeptSheet(data, period),                   name:'Contributing Depts',   color:'6A0DAD'   },
            ];

            sheets.forEach(function(item) {
                xlib.utils.book_append_sheet(wb, item.ws, item.name);
                if (XS) {
                    const idx = wb.SheetNames.indexOf(item.name);
                    if (!wb.Workbook)        wb.Workbook        = {};
                    if (!wb.Workbook.Sheets) wb.Workbook.Sheets = [];
                    if (!wb.Workbook.Sheets[idx]) wb.Workbook.Sheets[idx] = {};
                    wb.Workbook.Sheets[idx].TabColor = { rgb: item.color };
                }
            });

            xlib.writeFile(wb, 'Revenue_Analysis_' + startDate + '_' + endDate + '.xlsx');
            window.showToast('Export successful — 8 sheets, fully formatted ✅', 'success');

        } catch (err) {
            console.error('Export error:', err);
            window.showToast('Export error: ' + err.message, 'error');
        }
    }

    // ════════════════════════════════════════════════════════════════════════
    //  Print
    // ════════════════════════════════════════════════════════════════════════
    function printRevenueStats() {
        const content   = document.getElementById('statsResults').innerHTML;
        const summary   = document.getElementById('statsSummaryCards').innerHTML;
        const startDate = document.getElementById('statsStartDate').value;
        const endDate   = document.getElementById('statsEndDate').value;
        const win = window.open('', '_blank');
        win.document.write(`
            <html dir="rtl">
            <head>
                <title>Revenue Analysis — ${startDate} to ${endDate}</title>
                <style>
                    body { font-family:'Segoe UI',Tahoma,sans-serif; margin:20px; font-size:11px; }
                    table { width:100%; border-collapse:collapse; margin-bottom:20px; }
                    th,td { border:1px solid #ccc; padding:5px 8px; text-align:right; }
                    th { background:#f0f0f0; font-weight:bold; }
                    h3 { margin:20px 0 8px; font-size:14px; }
                    .summary { display:flex; gap:12px; flex-wrap:wrap; margin-bottom:20px; }
                    .summary>div { border:1px solid #ddd; border-radius:6px; padding:8px 12px; text-align:center; }
                    @media print { body { margin:0; padding:8px; } }
                </style>
            </head>
            <body>
                <h2>Revenue Analysis — ${startDate} to ${endDate}</h2>
                <p style="color:#888;font-size:10px;">
                    Net Revenue = Direct records only (Main = Sub).
                    Cross records are tracking only and are NOT counted as revenue.
                </p>
                <div class="summary">${summary}</div>
                ${content}
            </body>
            </html>`);
        win.document.close();
        win.print();
    }

    // ════════════════════════════════════════════════════════════════════════
    //  Init
    // ════════════════════════════════════════════════════════════════════════
    async function init() {
        console.log('📊 Initializing Revenue Statistics Module...');
        try {
            createRevenueStatsSection();
            await loadStatsData();

            const now      = new Date();
            const firstDay = new Date(now.getFullYear(), now.getMonth(), 1).toISOString().split('T')[0];
            const lastDay  = new Date(now.getFullYear(), now.getMonth() + 1, 0).toISOString().split('T')[0];
            document.getElementById('statsStartDate').value = firstDay;
            document.getElementById('statsEndDate').value   = lastDay;

            window.generateRevenueStats      = generateRevenueStats;
            window.exportStatsToExcel        = exportStatsToExcel;
            window.exportCurrentReportToExcel= exportStatsToExcel;
            window.printRevenueStats         = printRevenueStats;

            console.log('✅ Revenue Statistics Module ready');
            window.revenueStatsReady = true;
        } catch (e) {
            console.error('❌ Revenue Statistics Module failed:', e);
            window.revenueStatsReady = false;
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();