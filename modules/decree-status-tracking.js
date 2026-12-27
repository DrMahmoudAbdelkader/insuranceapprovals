/**
 * decree-status-tracking.js
 *
 * Standalone module — daily-updated LIVE tracking of every decree request
 * this app has already submitted to SMC, until each one reaches a final
 * status (قرار نهائى / خطاب ادارى / ملغى) — and afterwards it stays listed
 * under its final tab, with the admin-letter response text.
 *
 * Does NOT re-implement any scraping. The daily GitHub Action
 * (decree-status-sync.yml -> decree_status_and_letters_sync.py) re-checks
 * every open attempt's real SMC status, writes it to
 * decree_request_attempts (smc_status_raw / smc_status_normalized /
 * response_text) and advances decree_request_cases.case_status when a
 * final status is reached. This module only READS the view
 * decree_smc_status_tracking. That view must be the version from
 * decree_smc_status_tracking_FIX.sql — the original only returned cases
 * still at case_status='SUBMITTED', which is why the final tabs were
 * empty (see the fallback note below, which covers the gap until the fix
 * is applied).
 *
 * Requires: axios, XLSX, shared-utils.js (getHeaders/showToast/fetchAllPages
 * if present), and decree_smc_status_tracking.sql run once in Supabase.
 *
 * LIVE COUNTING DASHBOARD: this file also renders a small stats panel above
 * the tabs (لوحة الإحصائيات المباشرة) with a from/to date filter (on
 * submitted_at) and one live count per bucket — قيد المراجعة (with a
 * further breakdown by every sub-status decree_status_and_letters_sync.py
 * itself recognizes, see PENDING_SUB_STATUSES), معتمد, خطاب إدارى, ملغى,
 * and بانتظار أول مزامنة — plus a total for the chosen period. It's a pure
 * client-side re-count over the same allRows the tabs already hold (see
 * renderDashboard()), so it stays in sync automatically on every load or
 * "تحديث" with no extra query, and clicking a card jumps the tab list below
 * to that bucket. No SQL/schema changes needed for this part.
 *
 * FULL-MONTH SEED (decree_request_month_seed): most of the month's real
 * decree requests never got an in-app case/attempt row at all — not just
 * the first few days before this app's own tracking started (earliest case
 * is 2026-09-04), but throughout the month, whenever a request was
 * submitted directly on the SMC website instead of through this app's
 * decree-request-entry workflow. Relying on decree_request_cases /
 * decree_smc_status_tracking alone therefore undercounted the month by a
 * lot (~2,400 shown vs. ~9,148 actually submitted, per the full SMC export).
 * decree_request_month_seed (see decree_request_month_seed_schema.sql) is a
 * separate, read-only table holding the FULL month's request list as
 * exported directly from the SMC website — not just an early-month sliver.
 * This file merges it in at read time only (fetchSeedRows() /
 * buildSeedRows() in loadData()) and — importantly — drops any seed row the
 * instant its request_number shows up for real in the view or the FINAL_*
 * fallback, so a request already tracked by an in-app case is never
 * double-counted; it just keeps showing its richer, in-app-tracked version
 * instead of the seed one. decree_request_cases itself is never written to
 * by any of this. Rows sourced from the seed show a small "قبل التتبع
 * الآلي" tag in the list (kept as-is: it still means "this app's own
 * pipeline isn't the source for this row", whether that's because it
 * predates tracking or was simply never entered through the app). See
 * decree_request_seed_status_refresh.py for the optional daily add-on that
 * keeps still-open seed rows' statuses current — now across the whole
 * seed table, not just the original small slice.
 *
 * DECREE NUMBER + VALUE: the approved tab also shows each request's issued
 * decree number (filled by decree_status_and_letters_sync.py) and the
 * decree's total value (filled by decree_value_sync.py), and the dashboard
 * has a card summing the values of the approved decrees in the chosen
 * period. Both columns are read straight from decree_request_attempts /
 * decree_request_month_seed and merged in here by request number, so the
 * decree_smc_status_tracking view does NOT need to change. Requires
 * decree_number_value_migration.sql; without it the columns just stay empty.
 *
 * Wiring (add once to index.html / loader.js, same pattern as every other
 * module in this app):
 *   1. A container: <div id="decreeStatusTrackingSection" class="hidden module-section"></div>
 *   2. A sidebar link: <a href="#" onclick="loadDecreeStatusTracking(); return false;">
 *        متابعة حالة الطلبات (SMC)
 *      </a>
 *   3. Load this script after decree-request-entry.js.
 */

/**
 * ── v3 CHANGES (dashboard-style period control, count fix, comparison, access) ──
 *
 * 1. PERIOD CONTROL (same pill pattern as the revenue dashboard): اليوم /
 *    آخر 7 أيام / هذا الشهر (DEFAULT) / الشهر الماضي / كل الفترات / فترة مخصصة.
 *    Opening the module now reads the CURRENT MONTH by default. The period
 *    filters on submitted_at, day-level, inclusive, using LOCAL dates (no
 *    toISOString → no month-boundary rollback in Cairo's timezone).
 *
 * 2. COUNT BUG FIXED: the tab badges (the small status pills with the number
 *    behind each) were counted from the FULL data set, so they ignored the
 *    selected period while the dashboard cards honoured it. Everything now
 *    derives from ONE function, getPeriodRows(), and renderAll() redraws
 *    tabs + cards + list together on every period/search/sub-status change.
 *    The sub-status rows under "قيد المراجعة" are now clickable too (they
 *    jump to the pending tab filtered to that sub-status).
 *
 * 3. TWO-PERIOD COMPARISON: same logic as the revenue dashboard — pick
 *    Period A (baseline) and Period B, run, and every metric is shown raw AND
 *    normalized per day (working days = no Fridays / national holidays via
 *    DeptNormalization when loaded, or calendar days — switchable) so periods
 *    of different length are comparable. Public API on window._dst:
 *    setPeriod, setCustom, toggleCompare, closeCompare, runCompare,
 *    setCompareNormalization, exportCompareExcel.
 *
 * 4. ACCESS: gated through window.AccessControl (access-control.js) with the
 *    module id 'decreestatustracking' — owner always, everyone else only if
 *    granted in إدارة المستخدمين. Sub-parts the owner can grant separately:
 *    compare (مقارنة فترتين), export (تصدير Excel), values (قيم القرارات).
 *    If access-control.js isn't loaded it falls back to the same owner-only
 *    check the prescribing dashboard uses (window.isAppOwner()).
 *
 * The data layer (view + FINAL_* fallback + month seed + decree map) below is
 * unchanged from the previous version.
 */
(function (global) {
    'use strict';

    const MODULE_ID = 'decreestatustracking';
    const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
    const VIEW_NAME = 'decree_smc_status_tracking';
    // Full-month backfill table: every decree request the SMC website shows
    // as submitted this month, used to cover requests that never got an
    // in-app case/attempt row (whether that's because they predate this
    // app's tracking or were submitted outside the app entirely — see
    // decree_request_month_seed_schema.sql). Purely additive and read-only
    // from here — see fetchSeedRows()/buildSeedRows() below.
    const SEED_TABLE = 'decree_request_month_seed';
    const SECTION_ID = 'decreeStatusTrackingSection';
    const READY_FLAG = 'decreeStatusTrackingReady';
    const ROW_LIMIT = 5000;

    // Every status string SMC uses for a request that is still moving
    // through committee review — kept identical to
    // queue_value_left_scan.PENDING_REQUEST_STATUSES so the sub-status
    // filter dropdown always matches exactly what the daily sync recognizes.
    const PENDING_SUB_STATUSES = [
        'تم التسجيل',
        'لجنة طبية',
        'تم فحصه فى لجنة طبية',
        'توصية مبدئية',
        'توصية نهائية',
        'توصية مع عرض لجنة',
        'محول إلى طبيب آخر',
        'تأجيل الطلب لإرفاق ملف الأشعة',
    ];

    const BUCKETS = [
        { key: 'pending', label: 'قيد المراجعة', labelEn: 'Under Review', badgeClass: 'dst-badge-pending', icon: '⏳', accent: '#f59e0b' },
        { key: 'approved', label: 'معتمد (قرار نهائى)', labelEn: 'Approved (Final)', badgeClass: 'dst-badge-approved', icon: '✅', accent: '#16a34a' },
        { key: 'admin_letter', label: 'خطاب إدارى', labelEn: 'Admin Letter', badgeClass: 'dst-badge-admin', icon: '📄', accent: '#dc2626' },
        { key: 'cancelled', label: 'ملغى', labelEn: 'Cancelled', badgeClass: 'dst-badge-cancelled', icon: '⛔', accent: '#64748b' },
        { key: 'awaiting_first_sync', label: 'بانتظار أول مزامنة', labelEn: 'Awaiting First Sync', badgeClass: 'dst-badge-waiting', icon: '🔄', accent: '#4338ca' },
    ];

    // ─── fallback for the confirmed decree_smc_status_tracking gap ──────────
    // Root cause (confirmed against the actual view SQL and the actual sync
    // script — decree_status_and_letters_sync.py / decree-status-sync.yml):
    // decree_smc_status_tracking's WHERE clause required
    // decree_request_cases.case_status = 'SUBMITTED'. But the daily sweep is
    // exactly what ADVANCES case_status the moment a request reaches a final
    // SMC outcome, via that script's own BUCKET_TO_CASE_STATUS map:
    //     Approved                              -> FINAL_APPROVED
    //     Admin_Letter (خطاب ادارى, a refusal)   -> FINAL_DECLINED  (see
    //         note below — NOT the literal case_status value 'ADMIN_LETTER')
    //     Cancelled / Cancelled_For_Edit /
    //     Cancelled_By_Request                  -> CANCELLED
    // So the instant a row would need to move into "معتمد (قرار نهائى)" /
    // "خطاب إدارى" / "ملغى", the view's own WHERE clause had already
    // excluded it — that's why those tabs showed (0) while
    // decree-request-entry.js, which reads case_status straight off the
    // table instead of through this view, correctly showed the same rows.
    //
    // IMPORTANT: decree_request_cases.case_status ALSO independently allows
    // a literal 'ADMIN_LETTER' value (it's still in the column's own CHECK
    // constraint, and decree-request-entry.js's manual "تحديث الحالة" panel
    // can set it directly) — that is a DIFFERENT path from the automated
    // sync's Admin_Letter outcome, which lands on FINAL_DECLINED instead
    // specifically so it doesn't keep reading as "in progress" (see the
    // sync script's comment on BUCKET_TO_CASE_STATUS). Both are genuinely
    // "خطاب إدارى" from a user's point of view, so both need to land in the
    // 'admin_letter' bucket here — see resolveFallbackBucket() below,
    // which is why this can't be a flat case_status -> bucket map.
    //
    // The real fix is the view itself: decree_smc_status_tracking_FIX.sql
    // (delivered alongside this file) drops the case_status='SUBMITTED'
    // restriction entirely — the tracking_bucket CASE expression inside the
    // view was ALREADY correct (it keys off the attempt's own
    // smc_status_normalized, not case_status), it just never got the chance
    // to run for a finished request. Once that SQL is applied, the view
    // covers these cases itself and this fallback becomes a no-op for them
    // (see the seenCaseIds de-dupe in loadData()) — it's kept here as
    // defense-in-depth for whenever the SQL hasn't been (re-)applied yet.
    const FALLBACK_CASE_STATUSES = ['ADMIN_LETTER', 'FINAL_APPROVED', 'FINAL_DECLINED', 'CANCELLED'];
    const FALLBACK_LIVE_STATUS_LABEL = {
        ADMIN_LETTER: 'خطاب ادارى',
        FINAL_APPROVED: 'قرار نهائى',
        CANCELLED: 'ملغى',
        // FINAL_DECLINED has no single label here — resolveFallbackBucket()
        // only ever routes it to 'admin_letter' (the one outcome this app's
        // pipeline currently stamps FINAL_DECLINED for), so it always shows
        // "خطاب ادارى" too. See resolveFallbackBucket()'s own comment for
        // the (currently theoretical) case of a FINAL_DECLINED that isn't.
    };

    // A case_status alone doesn't always say which bucket a case belongs in
    // (see the FINAL_DECLINED note above) — this also needs the latest
    // attempt's smc_status_normalized to disambiguate.
    function resolveFallbackBucket(caseStatus, smcStatusNormalized) {
        if (caseStatus === 'ADMIN_LETTER') return 'admin_letter';
        if (caseStatus === 'FINAL_APPROVED') return 'approved';
        if (caseStatus === 'CANCELLED') return 'cancelled';
        if (caseStatus === 'FINAL_DECLINED') {
            // Today BUCKET_TO_CASE_STATUS only ever produces FINAL_DECLINED
            // for the Admin_Letter bucket, so this is effectively always
            // true — but check smc_status_normalized rather than assuming,
            // in case a future case_status_check addition or a manual edit
            // ever routes something else there.
            return smcStatusNormalized === 'Admin_Letter' ? 'admin_letter' : null;
        }
        return null;
    }


    // ─── access ──────────────────────────────────────────────────────────
    function hasModuleAccess() {
        if (global.AccessControl) return global.AccessControl.canAccess(MODULE_ID);
        return typeof global.isAppOwner === 'function' && global.isAppOwner();
    }
    function can(feature) {
        if (global.AccessControl) return global.AccessControl.canUse(MODULE_ID, feature);
        return typeof global.isAppOwner === 'function' && global.isAppOwner();
    }

    // ─── treatment plan groups (keys written by smc_decree_tracker.py, see decree_plan_rules.py) ──
    const PLAN_GROUPS = { icu: 'العناية المركزة', bmt: 'زرع النخاع', scan: 'الأشعة والمسح الذرى', pathology_lab: 'الباثولوجى والتحاليل',
        targeted_oral: 'علاج موجه (أقراص)', targeted_iv: 'علاج موجه (حقن)', immunotherapy: 'علاج مناعى', hormonal: 'علاج هرمونى',
        chemotherapy: 'علاج كيماوى', radiotherapy: 'علاج إشعاعى', surgery: 'جراحات', procedure: 'تدخلات وتركيبات وعينات',
        supportive: 'علاج تدعيمى وتلطيفى', oncology_drug_other: 'علاج دوائى غير محدد', workup: 'أبحاث ومتابعة', unclassified: 'غير مصنف' };
    const groupOf = r => (r.plan_group && PLAN_GROUPS[r.plan_group]) ? r.plan_group : 'unclassified';
    let groupFilter = 'all';
    let sortBy = 'newest';
    let lastTrackerRun = null;
    const canEditGroup = () => typeof global.isAppOwner === 'function' && global.isAppOwner();

    // ─── state ───────────────────────────────────────────────────────────
    let allRows = [];
    let dataLoaded = false;
    let activeBucket = 'pending';
    let subStatusFilter = 'all';

    // Period control (default: current month). 'all' = no date filter.
    let period = 'month';          // today | week | month | lastmonth | all | custom
    let customFrom = null;
    let customTo = null;

    // Comparison
    let compareMode = false;
    let cmpA = { from: null, to: null };
    let cmpB = { from: null, to: null };
    let cmpNorm = 'working';       // working | calendar
    let lastCompare = null;        // { mA, mB, rowsA, rowsB, fromA, toA, fromB, toB, wdA, wdB, cdA, cdB }
    let cmpChart = null;

    // Set as soon as the script parses (not after data loads) — loader.js
    // checks this ~2s after all module scripts finish loading to decide
    // whether to create #decreeStatusTrackingSection via ensureSection().
    global[READY_FLAG] = true;

    // ─── helpers ─────────────────────────────────────────────────────────
    function getHeaders() { return global.getHeaders ? global.getHeaders() : {}; }

    function toast(message, type = 'info') {
        if (typeof global.showToast === 'function') global.showToast(message, type);
        else console[type === 'error' ? 'error' : 'log'](message);
    }

    function escapeHtml(value) {
        return String(value ?? '')
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#039;');
    }

    function formatDate(value) {
        if (!value) return '-';
        const d = new Date(value);
        if (Number.isNaN(d.getTime())) return escapeHtml(String(value));
        return d.toLocaleString('en-GB', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
    }

    function bucketMeta(key) { return BUCKETS.find(b => b.key === key) || BUCKETS[0]; }

    function decreeValueOf(row) {
        if (row.decree_value === null || row.decree_value === undefined || row.decree_value === '') return null;
        const n = Number(row.decree_value);
        return Number.isFinite(n) ? n : null;
    }
    function formatMoney(n) { return Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 }); }
    function fmtNum(n, digits = 0) { return Number(n).toLocaleString('en-US', { maximumFractionDigits: digits }); }

    // LOCAL yyyy-mm-dd (never toISOString — that rolls the 1st back a day in Cairo).
    function localISODate(d) {
        if (global.DeptNormalization && global.DeptNormalization.localISODate) return global.DeptNormalization.localISODate(d);
        const p = n => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    }

    // Day (local) a row was submitted — cached on the row; date-only strings are used as-is.
    function dayOf(row) {
        if (row._day !== undefined) return row._day;
        const raw = row.submitted_at;
        let day = null;
        if (raw) {
            if (/^\d{4}-\d{2}-\d{2}$/.test(String(raw))) day = String(raw);
            else {
                const d = new Date(raw);
                if (!Number.isNaN(d.getTime())) day = localISODate(d);
            }
        }
        row._day = day;
        return day;
    }

    // Range for the main period control, or null for "all".
    function getPeriodRange() {
        const now = new Date();
        const today = localISODate(now);
        switch (period) {
            case 'today': return { from: today, to: today };
            case 'week': { const f = new Date(now); f.setDate(now.getDate() - 6); return { from: localISODate(f), to: today }; }
            case 'month': return { from: localISODate(new Date(now.getFullYear(), now.getMonth(), 1)), to: today };
            case 'lastmonth': return {
                from: localISODate(new Date(now.getFullYear(), now.getMonth() - 1, 1)),
                to: localISODate(new Date(now.getFullYear(), now.getMonth(), 0)),
            };
            case 'custom': return (customFrom || customTo) ? { from: customFrom || null, to: customTo || null } : null;
            default: return null; // 'all'
        }
    }

    function inRange(row, range) {
        if (!range) return true;
        const day = dayOf(row);
        if (!day) return false;       // no submitted_at can't be placed in any period
        if (range.from && day < range.from) return false;
        if (range.to && day > range.to) return false;
        return true;
    }

    // THE single source of truth for "rows in the chosen period". Tabs,
    // cards, sub-status breakdown, list and export ALL start from this —
    // that is the fix for the stale tab counts.
    function getPeriodRows(ignoreGroup) {
        const range = getPeriodRange();
        return allRows.filter(r => inRange(r, range) && (ignoreGroup || groupFilter === 'all' || groupOf(r) === groupFilter));
    }

    function periodLabel() {
        const r = getPeriodRange();
        if (!r) return 'كل الفترات';
        return `${r.from || 'أول تاريخ'} ← ${r.to || 'الآن'}`;
    }

    function calendarDaysBetween(from, to) {
        const a = new Date(from + 'T00:00:00'), b = new Date(to + 'T00:00:00');
        return Math.max(1, Math.round((b - a) / 86400000) + 1);
    }
    // Working days = no Fridays, no national holidays. Uses the same helper as
    // the prescribing dashboard when loaded (outpatient rule), else Fridays only.
    function workingDaysBetween(from, to) {
        const N = global.DeptNormalization;
        if (N && typeof N.computePrescribingWorkingDays === 'function') {
            try { return Math.max(1, N.computePrescribingWorkingDays('outpatient', from, to)); } catch (_) {}
        }
        let c = 0;
        const cur = new Date(from + 'T00:00:00'), end = new Date(to + 'T00:00:00');
        while (cur <= end) { if (cur.getDay() !== 5) c++; cur.setDate(cur.getDate() + 1); }
        return Math.max(1, c);
    }

    function pct(count, total) { return total ? `${Math.round((count / total) * 100)}%` : '—'; }

    // ─── styles ──────────────────────────────────────────────────────────
    function ensureStyles() {
        if (document.getElementById('dst-styles')) document.getElementById('dst-styles').remove();
        const style = document.createElement('style');
        style.id = 'dst-styles';
        style.textContent = `
            #${SECTION_ID} .dst-tabs { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 16px; }
            #${SECTION_ID} .dst-tab { padding: 8px 16px; border-radius: 999px; border: 1px solid #e2e8f0; background: #fff; cursor: pointer; font-size: 14px; font-weight: 600; color: #475569; transition: all .15s; }
            #${SECTION_ID} .dst-tab:hover { border-color: #0f172a; }
            #${SECTION_ID} .dst-tab.active { background: #0f172a; color: #fff; border-color: #0f172a; }
            #${SECTION_ID} .dst-tab .dst-count { opacity: .75; margin-inline-start: 4px; font-variant-numeric: tabular-nums; }
            #${SECTION_ID} table.dst-table { width: 100%; border-collapse: collapse; font-size: 13px; }
            #${SECTION_ID} table.dst-table th, #${SECTION_ID} table.dst-table td { padding: 8px 10px; border-bottom: 1px solid #eef2f7; text-align: right; vertical-align: top; }
            #${SECTION_ID} table.dst-table th { background: #f8fafc; font-weight: 700; color: #334155; }
            #${SECTION_ID} .dst-badge { display: inline-block; padding: 2px 10px; border-radius: 999px; font-size: 12px; font-weight: 700; }
            #${SECTION_ID} .dst-badge-pending { background: #fef3c7; color: #92400e; }
            #${SECTION_ID} .dst-badge-approved { background: #dcfce7; color: #166534; }
            #${SECTION_ID} .dst-badge-admin { background: #fee2e2; color: #991b1b; }
            #${SECTION_ID} .dst-badge-cancelled { background: #e2e8f0; color: #475569; }
            #${SECTION_ID} .dst-badge-waiting { background: #e0e7ff; color: #3730a3; }
            #${SECTION_ID} .dst-toolbar { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; margin-bottom: 12px; }
            #${SECTION_ID} .dst-toolbar input, #${SECTION_ID} .dst-toolbar select { padding: 6px 10px; border: 1px solid #e2e8f0; border-radius: 8px; font-size: 13px; }
            #${SECTION_ID} .dst-export-btn { padding: 6px 14px; border-radius: 8px; background: #16a34a; color: #fff; border: none; cursor: pointer; font-weight: 600; font-size: 13px; }
            #${SECTION_ID} .dst-response-toggle { color: #2563eb; cursor: pointer; font-size: 12px; }
            #${SECTION_ID} .dst-response-text { white-space: pre-wrap; max-width: 420px; }
            #${SECTION_ID} .dst-muted { color: #94a3b8; }
            #${SECTION_ID} .dst-seed-tag { display: inline-block; padding: 1px 8px; border-radius: 999px; font-size: 10px; font-weight: 700; background: #f1f5f9; color: #64748b; border: 1px dashed #cbd5e1; margin-inline-start: 4px; }

            /* period bar — same pill look as the revenue dashboard */
            #${SECTION_ID} .dst-periodbar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-bottom: 16px; }
            #${SECTION_ID} .dst-pill { padding: 6px 16px; border-radius: 999px; font-size: 13px; font-weight: 600; background: #fff; border: 1px solid #e2e8f0; color: #475569; cursor: pointer; box-shadow: 0 1px 2px rgba(15,23,42,.05); transition: all .15s; }
            #${SECTION_ID} .dst-pill:hover { border-color: #4f46e5; color: #4f46e5; }
            #${SECTION_ID} .dst-pill.active { background: #4f46e5; border-color: #4f46e5; color: #fff; }
            #${SECTION_ID} .dst-custom { display: none; gap: 6px; align-items: center; background: #fff; border: 1px solid #e2e8f0; padding: 4px 10px; border-radius: 999px; font-size: 12px; color: #64748b; }
            #${SECTION_ID} .dst-custom.show { display: flex; }
            #${SECTION_ID} .dst-custom input[type="date"], #${SECTION_ID} .dst-cmp-inputs input[type="date"] { padding: 4px 8px; border: 1px solid #e2e8f0; border-radius: 6px; font-size: 12px; background: #f8fafc; }
            #${SECTION_ID} .dst-pill-compare { border-color: #fda4af; color: #e11d48; }
            #${SECTION_ID} .dst-pill-compare.active { background: #e11d48; border-color: #e11d48; color: #fff; }
            #${SECTION_ID} .dst-periodlabel { font-size: 12px; color: #64748b; margin-inline-start: 4px; }

            #${SECTION_ID} .dst-dashboard { margin-bottom: 22px; padding: 20px; border-radius: 16px; background: linear-gradient(180deg, #ffffff 0%, #f8fafc 100%); border: 1px solid #e2e8f0; box-shadow: 0 1px 3px rgba(15,23,42,.04); }
            #${SECTION_ID} .dst-dashboard-title { margin: 0 0 14px; font-size: 17px; font-weight: 800; color: #0f172a; display: flex; align-items: center; gap: 8px; }
            #${SECTION_ID} .dst-dashboard-title::before { content: '📊'; font-size: 18px; }
            #${SECTION_ID} .dst-stat-cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; margin-bottom: 4px; }
            #${SECTION_ID} .dst-stat-card { position: relative; overflow: hidden; padding: 14px 16px 16px; border-radius: 14px; background: #fff; border: 1px solid #e2e8f0; cursor: pointer; transition: transform .16s ease, box-shadow .16s ease, border-color .16s ease; }
            #${SECTION_ID} .dst-stat-card::before { content: ''; position: absolute; inset-inline-start: 0; top: 0; bottom: 0; width: 4px; background: var(--dst-accent, #0f172a); }
            #${SECTION_ID} .dst-stat-card:hover { transform: translateY(-3px); box-shadow: 0 10px 22px rgba(15,23,42,.10); border-color: var(--dst-accent, #0f172a); }
            #${SECTION_ID} .dst-stat-card.active { box-shadow: 0 0 0 2px var(--dst-accent, #0f172a) inset; }
            #${SECTION_ID} .dst-stat-icon { font-size: 18px; line-height: 1; margin-bottom: 6px; }
            #${SECTION_ID} .dst-stat-top-row { display: flex; align-items: baseline; gap: 8px; }
            #${SECTION_ID} .dst-stat-count { font-size: 28px; font-weight: 800; color: #0f172a; line-height: 1.1; font-variant-numeric: tabular-nums; }
            #${SECTION_ID} .dst-stat-pct { font-size: 13px; font-weight: 700; color: var(--dst-accent, #0f172a); }
            #${SECTION_ID} .dst-stat-label { font-size: 12px; font-weight: 600; color: #64748b; margin-top: 3px; }
            #${SECTION_ID} .dst-stat-bar-track { margin-top: 10px; height: 5px; border-radius: 999px; background: #eef2f7; overflow: hidden; }
            #${SECTION_ID} .dst-stat-bar-fill { height: 100%; border-radius: 999px; background: var(--dst-accent, #0f172a); width: 0%; transition: width .6s cubic-bezier(.16,1,.3,1); }
            #${SECTION_ID} .dst-stat-total { background: linear-gradient(135deg, #0f172a 0%, #1e293b 100%); border-color: #0f172a; cursor: default; }
            #${SECTION_ID} .dst-stat-total::before { display: none; }
            #${SECTION_ID} .dst-stat-total:hover { transform: none; box-shadow: 0 1px 3px rgba(15,23,42,.04); }
            #${SECTION_ID} .dst-stat-total .dst-stat-count, #${SECTION_ID} .dst-stat-total .dst-stat-label, #${SECTION_ID} .dst-stat-total .dst-stat-pct { color: #fff; }
            #${SECTION_ID} .dst-stat-total .dst-stat-pct { opacity: .75; }
            #${SECTION_ID} .dst-stat-sub { font-size: 11px; color: #94a3b8; margin-top: 6px; }
            #${SECTION_ID} .dst-stat-value .dst-stat-count { font-size: 22px; }
            #${SECTION_ID} .dst-substat-title { font-size: 13px; font-weight: 700; color: #334155; margin: 16px 0 10px; }
            #${SECTION_ID} .dst-substat-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 8px; }
            #${SECTION_ID} .dst-substat-row { padding: 8px 12px; background: #fff; border: 1px solid #eef2f7; border-radius: 10px; font-size: 12px; color: #475569; cursor: pointer; transition: border-color .15s ease, box-shadow .15s ease; }
            #${SECTION_ID} .dst-substat-row:hover { border-color: #f59e0b; }
            #${SECTION_ID} .dst-substat-row.active { border-color: #f59e0b; box-shadow: 0 0 0 2px #f59e0b inset; }
            #${SECTION_ID} .dst-substat-row-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 6px; }
            #${SECTION_ID} .dst-substat-count { font-weight: 800; color: #0f172a; }
            #${SECTION_ID} .dst-substat-pct { font-size: 11px; font-weight: 700; color: #94a3b8; }
            #${SECTION_ID} .dst-substat-bar-track { height: 4px; border-radius: 999px; background: #eef2f7; overflow: hidden; }
            #${SECTION_ID} .dst-substat-bar-fill { height: 100%; border-radius: 999px; background: #f59e0b; width: 0%; transition: width .6s cubic-bezier(.16,1,.3,1); }

            /* comparison */
            #${SECTION_ID} .dst-cmp-box { background: #fff1f2; border: 1px solid #fecdd3; border-radius: 14px; padding: 14px; margin-bottom: 16px; }
            #${SECTION_ID} .dst-cmp-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 12px; }
            #${SECTION_ID} .dst-cmp-card { background: #fff; border-radius: 10px; padding: 10px 12px; border: 1px solid #e2e8f0; }
            #${SECTION_ID} .dst-cmp-card.a { border-color: #c7d2fe; } #${SECTION_ID} .dst-cmp-card.b { border-color: #fecdd3; }
            #${SECTION_ID} .dst-cmp-card h5 { margin: 0 0 8px; font-size: 12px; font-weight: 800; letter-spacing: .02em; }
            #${SECTION_ID} .dst-cmp-card.a h5 { color: #4338ca; } #${SECTION_ID} .dst-cmp-card.b h5 { color: #be123c; }
            #${SECTION_ID} .dst-cmp-inputs { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
            #${SECTION_ID} .dst-cmp-btn { padding: 8px 18px; border-radius: 10px; background: #e11d48; color: #fff; border: none; cursor: pointer; font-weight: 700; font-size: 13px; }
            #${SECTION_ID} .dst-cmp-panel { background: #fff; border: 1px solid #e2e8f0; border-radius: 16px; padding: 16px; margin-bottom: 20px; box-shadow: 0 1px 3px rgba(15,23,42,.05); }
            #${SECTION_ID} .dst-cmp-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 12px; }
            #${SECTION_ID} .dst-cmp-table th.a { color: #4338ca; } #${SECTION_ID} .dst-cmp-table th.b { color: #be123c; }
            #${SECTION_ID} .dst-up { color: #16a34a; font-weight: 700; } #${SECTION_ID} .dst-down { color: #dc2626; font-weight: 700; } #${SECTION_ID} .dst-flat { color: #64748b; }
            #${SECTION_ID} .dst-insights { margin: 12px 0 0; padding: 10px 14px; background: #f8fafc; border-radius: 10px; font-size: 13px; color: #334155; line-height: 1.8; }
            #${SECTION_ID} .dst-seg { display: inline-flex; border: 1px solid #e2e8f0; border-radius: 999px; overflow: hidden; }
            #${SECTION_ID} .dst-seg button { padding: 4px 12px; font-size: 12px; background: #fff; border: none; cursor: pointer; color: #475569; }
            #${SECTION_ID} .dst-seg button.active { background: #0f172a; color: #fff; }
        `;
        document.head.appendChild(style);
    }

    // ─── shell ───────────────────────────────────────────────────────────
    const PERIOD_LABELS = [
        ['today', 'اليوم'], ['week', 'آخر 7 أيام'], ['month', 'هذا الشهر'],
        ['lastmonth', 'الشهر الماضي'], ['all', 'كل الفترات'], ['custom', 'فترة مخصصة'],
    ];

    function renderShell() {
        const section = document.getElementById(SECTION_ID);
        if (!section) {
            console.warn(`#${SECTION_ID} container not found — add it to index.html (see the header comment in decree-status-tracking.js).`);
            return null;
        }
        ensureStyles();
        const showCompareBtn = can('compare');
        const showExport = can('export');
        section.innerHTML = `
            <div class="dst-header" style="margin-bottom: 14px;">
                <h2 style="font-size: 22px; font-weight: 800; margin: 0; display:flex; align-items:center; gap:8px;">
                    <span style="display:inline-block;width:4px;height:26px;border-radius:99px;background:#4f46e5;"></span>
                    متابعة حالة طلبات القرارات (SMC)
                </h2>
                <p class="dst-muted" style="margin: 4px 0 0;">يتم تحديث الحالة يومياً تلقائياً حتى الوصول لحالة نهائية (قرار نهائى / خطاب إدارى / إلغاء). الفترة الافتراضية: الشهر الحالى.</p>
            </div>

            <div class="dst-periodbar" id="dstPeriodBar">
                ${PERIOD_LABELS.map(([k, l]) => `<button type="button" class="dst-pill" data-period="${k}">${l}</button>`).join('')}
                <div class="dst-custom" id="dstCustomRange">
                    <input type="date" id="dstDateFrom"> <span>—</span> <input type="date" id="dstDateTo">
                </div>
                <button type="button" class="dst-pill" id="dstRefreshBtn" style="background:#4f46e5;border-color:#4f46e5;color:#fff;">↻ تحديث</button>
                ${showCompareBtn ? `<button type="button" class="dst-pill dst-pill-compare" id="dstCompareBtn">⚖ مقارنة فترتين</button>` : ''}
                <span class="dst-periodlabel" id="dstPeriodLabel"></span>
            </div>

            <div id="dstCompareInputs"></div>
            <div id="dstComparePanel"></div>

            <div class="dst-dashboard" id="dstDashboard">
                <h3 class="dst-dashboard-title">لوحة الإحصائيات المباشرة
                    ${showExport ? `<button type="button" class="dst-export-btn" id="dstPptxBtn" style="margin-inline-start:auto;background:#0b4650;" title="تصدير لوحة الإحصائيات كشريحة PowerPoint واحدة">📊 PowerPoint</button>` : ''}
                </h3>
                <div class="dst-stat-cards" id="dstStatCards"></div>
                <div id="dstSubBreakdown"></div>
            </div>
            <div id="dstGroupSummary" style="margin-bottom:16px; overflow-x:auto;"></div>
            <div class="dst-muted" id="dstTrackerRun" style="font-size:12px; margin-bottom:8px;"></div>
            <div class="dst-tabs" id="dstTabs"></div>
            <div class="dst-toolbar">
                <input type="text" id="dstSearch" placeholder="بحث بالاسم / الرقم القومي / رقم الطلب" style="min-width: 260px;" />
                <select id="dstSubStatus" style="display:none;">
                    <option value="all">كل الحالات الفرعية</option>
                    ${PENDING_SUB_STATUSES.map(s => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join('')}
                </select>
                <select id="dstGroup"><option value="all">كل مجموعات خطط العلاج</option>${Object.entries(PLAN_GROUPS).map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select>
                <select id="dstSort"><option value="newest">الأحدث أولاً</option><option value="oldest">الأقدم أولاً</option><option value="value">الأعلى قيمة</option><option value="group">حسب المجموعة</option><option value="status">حسب الحالة</option></select>
                <span id="dstResultCount" class="dst-muted"></span>
                ${showExport ? `<button class="dst-export-btn" id="dstExportBtn" type="button"><i class="ri-file-excel-2-line"></i> تصدير Excel</button><button class="dst-export-btn" id="dstLetterBtn" type="button">تقرير الخطابات الإدارية</button><button class="dst-export-btn" id="dstMailBtn" type="button">تقرير المراسلة (ورقة واحدة)</button>` : ''}
            </div>
            <div id="dstResults"></div>
        `;
        section.querySelectorAll('[data-period]').forEach(btn => btn.addEventListener('click', () => api.setPeriod(btn.dataset.period)));
        section.querySelector('#dstDateFrom').addEventListener('change', () => api.setCustom());
        section.querySelector('#dstDateTo').addEventListener('change', () => api.setCustom());
        section.querySelector('#dstRefreshBtn').addEventListener('click', () => loadData(true));
        const cmpBtn = section.querySelector('#dstCompareBtn');
        if (cmpBtn) cmpBtn.addEventListener('click', () => api.toggleCompare());
        const pptBtn = section.querySelector('#dstPptxBtn');
        if (pptBtn) pptBtn.addEventListener('click', () => api.exportSummaryPptx());
        const expBtn = section.querySelector('#dstExportBtn');
        if (expBtn) expBtn.addEventListener('click', exportActiveTab);
        const letterBtn = section.querySelector('#dstLetterBtn');
        const letterReport = mail => {
            if (!can('export')) return toast('غير مصرح لك بتصدير البيانات', 'error');
            if (!dataLoaded || !global.DecreeLetterReport) return toast('البيانات لم تحمل بعد', 'error');
            const range = getPeriodRange();
            global.DecreeLetterReport.download({ rows: allRows, inPeriod: d => inRange({ submitted_at: d }, range),
                label: section.querySelector('#dstPeriodLabel').textContent, toast, mail });
        };
        const mailBtn = section.querySelector('#dstMailBtn');
        if (letterBtn) letterBtn.addEventListener('click', () => letterReport(false));
        if (mailBtn) mailBtn.addEventListener('click', () => letterReport(true));
        section.querySelector('#dstSearch').addEventListener('input', renderActiveTab);
        section.querySelector('#dstSubStatus').addEventListener('change', (e) => {
            subStatusFilter = e.target.value;
            renderDashboard();
            renderActiveTab();
        });
        section.querySelector('#dstGroup').addEventListener('change', e => { groupFilter = e.target.value; renderAll(); });
        section.querySelector('#dstSort').addEventListener('change', e => { sortBy = e.target.value; renderActiveTab(); });
        section.querySelector('#dstGroup').value = groupFilter;
        section.querySelector('#dstSort').value = sortBy;
        syncPeriodControls();
        return section;
    }

    function syncPeriodControls() {
        const section = document.getElementById(SECTION_ID);
        if (!section) return;
        section.querySelectorAll('[data-period]').forEach(b => b.classList.toggle('active', b.dataset.period === period));
        section.querySelector('#dstCustomRange')?.classList.toggle('show', period === 'custom');
        const lbl = section.querySelector('#dstPeriodLabel');
        if (lbl) lbl.textContent = `الفترة: ${periodLabel()}`;
        const cb = section.querySelector('#dstCompareBtn');
        if (cb) cb.classList.toggle('active', compareMode);
    }

    // One redraw for everything that depends on the period / filters. Tabs,
    // cards and the list ALWAYS come from getPeriodRows(), so they can never
    // disagree again.
    function renderAll() {
        syncPeriodControls();
        renderTabs();
        renderDashboard();
        renderGroupSummary();
        renderActiveTab();
    }

    function renderGroupSummary() {
        const el = document.getElementById('dstGroupSummary');
        if (!el) return;
        const sel = document.getElementById('dstGroup'); if (sel) sel.value = groupFilter;
        const run = document.getElementById('dstTrackerRun');
        if (run) run.textContent = lastTrackerRun ? `آخر تشغيل للمتتبع: ${formatDate(lastTrackerRun.started_at)} — ${({ done: 'مكتمل', partial: 'جزئى (يستكمل فى التشغيل التالى)', running: 'يعمل الآن', error: 'فشل' })[lastTrackerRun.status] || lastTrackerRun.status}` : 'المتتبع المستقل لم يعمل بعد';
        const m = {};
        getPeriodRows(true).forEach(r => {
            const g = m[groupOf(r)] || (m[groupOf(r)] = { n: 0, approved: 0, admin_letter: 0, pending: 0, value: 0 });
            g.n++; if (g[r.tracking_bucket] !== undefined) g[r.tracking_bucket]++;
            if (r.tracking_bucket === 'approved') g.value += decreeValueOf(r) || 0;
        });
        const values = can('values');
        el.innerHTML = `<table class="dst-table"><thead><tr><th>مجموعة خطة العلاج</th><th>الطلبات</th><th>معتمد</th><th>خطاب إدارى</th><th>قيد المراجعة</th>${values ? '<th>إجمالى القيمة المعتمدة</th>' : ''}</tr></thead><tbody>${Object.entries(m).sort((a, b) => b[1].n - a[1].n).map(([k, g]) =>
            `<tr data-group="${k}" style="cursor:pointer;${k === groupFilter ? 'background:#eef2ff;' : ''}"><td>${PLAN_GROUPS[k]}</td><td>${fmtNum(g.n)}</td><td>${fmtNum(g.approved)}</td><td>${fmtNum(g.admin_letter)}</td><td>${fmtNum(g.pending)}</td>${values ? `<td>${formatMoney(g.value)}</td>` : ''}</tr>`).join('')}</tbody></table>`;
        el.querySelectorAll('[data-group]').forEach(tr => tr.addEventListener('click', () => { groupFilter = groupFilter === tr.dataset.group ? 'all' : tr.dataset.group; renderAll(); }));
    }

    async function setPlanGroup(planKey, group) {
        try {
            await global.axios.post(`${SUPABASE_URL}/rest/v1/rpc/decree_set_plan_group`, { p_plan_key: planKey, p_group: group }, { headers: getHeaders() });
            allRows.forEach(r => { if (r.plan_key === planKey) r.plan_group = group; });
            renderAll();
            toast('تم حفظ المجموعة لكل الطلبات بنفس خطة العلاج', 'success');
        } catch (e) { toast('تعذر حفظ المجموعة: ' + (e.response?.data?.message || e.message), 'error'); }
    }

    function setActiveBucket(key) {
        activeBucket = key;
        if (key !== 'pending') subStatusFilter = 'all';
        const subEl = document.getElementById('dstSubStatus');
        if (subEl) { subEl.style.display = key === 'pending' ? '' : 'none'; subEl.value = subStatusFilter; }
        renderAll();
    }

    function renderTabs() {
        const el = document.getElementById('dstTabs');
        if (!el) return;
        const rows = getPeriodRows();                                   // ← the fix: period-aware counts
        el.innerHTML = BUCKETS.map(b => {
            const count = rows.filter(r => r.tracking_bucket === b.key).length;
            return `<button type="button" class="dst-tab ${b.key === activeBucket ? 'active' : ''}" data-bucket="${b.key}">
                ${escapeHtml(b.label)} <span class="dst-count">(${fmtNum(count)})</span>
            </button>`;
        }).join('');
        el.querySelectorAll('[data-bucket]').forEach(btn => btn.addEventListener('click', () => setActiveBucket(btn.dataset.bucket)));
    }

    function animateCount(el, target) {
        if (!el) return;
        const prefersReduced = global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (prefersReduced || target === 0) { el.textContent = fmtNum(target); el.dataset.prevValue = target; return; }
        const start = Number(el.dataset.prevValue || 0);
        const duration = 450, t0 = performance.now();
        function tick(now) {
            const p = Math.min(1, (now - t0) / duration);
            const eased = 1 - Math.pow(1 - p, 3);
            el.textContent = fmtNum(Math.round(start + (target - start) * eased));
            if (p < 1) requestAnimationFrame(tick); else el.dataset.prevValue = target;
        }
        requestAnimationFrame(tick);
    }

    function renderDashboard() {
        const cardsEl = document.getElementById('dstStatCards');
        const subEl = document.getElementById('dstSubBreakdown');
        if (!cardsEl) return;

        const rows = getPeriodRows();
        const total = rows.length;
        const counts = {};
        BUCKETS.forEach(b => { counts[b.key] = rows.filter(r => r.tracking_bucket === b.key).length; });

        const totalCardHtml = `
            <div class="dst-stat-card dst-stat-total">
                <div class="dst-stat-icon">📥</div>
                <div class="dst-stat-top-row"><span class="dst-stat-count" data-count="total">0</span><span class="dst-stat-pct">100%</span></div>
                <div class="dst-stat-label">إجمالي الطلبات المرسلة فى الفترة</div>
            </div>`;

        const bucketCardsHtml = BUCKETS.map(b => `
            <div class="dst-stat-card ${b.key === activeBucket ? 'active' : ''}" style="--dst-accent:${b.accent}" data-bucket-jump="${b.key}" title="عرض هذه الحالة فى القائمة أدناه">
                <div class="dst-stat-icon">${b.icon}</div>
                <div class="dst-stat-top-row"><span class="dst-stat-count" data-count="${b.key}">0</span><span class="dst-stat-pct">${pct(counts[b.key], total)}</span></div>
                <div class="dst-stat-label">${escapeHtml(b.label)}</div>
                <div class="dst-stat-bar-track"><div class="dst-stat-bar-fill" data-bar="${b.key}" style="width:0%"></div></div>
            </div>`).join('');

        let valueCardHtml = '';
        if (can('values')) {
            const approvedRows = rows.filter(r => r.tracking_bucket === 'approved');
            const valuedRows = approvedRows.filter(r => decreeValueOf(r) !== null);
            const totalValue = valuedRows.reduce((s, r) => s + decreeValueOf(r), 0);
            valueCardHtml = `
            <div class="dst-stat-card dst-stat-value" style="--dst-accent:#0d9488" data-bucket-jump="approved" title="عرض القرارات المعتمدة فى القائمة أدناه">
                <div class="dst-stat-icon">💰</div>
                <div class="dst-stat-top-row"><span class="dst-stat-count">${escapeHtml(formatMoney(totalValue))}</span></div>
                <div class="dst-stat-label">إجمالي قيمة القرارات الصادرة</div>
                <div class="dst-stat-sub">تم احتساب ${fmtNum(valuedRows.length)} من ${fmtNum(approvedRows.length)} قرار معتمد</div>
            </div>`;
        }

        cardsEl.innerHTML = totalCardHtml + bucketCardsHtml + valueCardHtml;
        animateCount(cardsEl.querySelector('[data-count="total"]'), total);
        BUCKETS.forEach(b => {
            animateCount(cardsEl.querySelector(`[data-count="${b.key}"]`), counts[b.key]);
            const share = total ? Math.round((counts[b.key] / total) * 100) : 0;
            requestAnimationFrame(() => { const bar = cardsEl.querySelector(`[data-bar="${b.key}"]`); if (bar) bar.style.width = `${share}%`; });
        });
        cardsEl.querySelectorAll('[data-bucket-jump]').forEach(card => card.addEventListener('click', () => setActiveBucket(card.dataset.bucketJump)));

        // Sub-status breakdown of "قيد المراجعة" — each row is now clickable.
        const pendingRows = rows.filter(r => r.tracking_bucket === 'pending');
        const pendingTotal = pendingRows.length;
        const known = PENDING_SUB_STATUSES.map(label => ({ label, count: pendingRows.filter(r => r.live_status === label).length }));
        const otherCount = pendingTotal - known.reduce((s, x) => s + x.count, 0);
        const list = known.concat(otherCount > 0 ? [{ label: 'حالة أخرى غير معروفة', count: otherCount, other: true }] : []);
        subEl.innerHTML = pendingTotal
            ? `<div class="dst-substat-title">تفصيل "${escapeHtml(bucketMeta('pending').label)}" حسب الحالة الفرعية — اضغط على أى حالة لعرضها (النسب من إجمالي "قيد المراجعة")</div>
               <div class="dst-substat-grid">${list.map(s => {
                    const share = pendingTotal ? Math.round((s.count / pendingTotal) * 100) : 0;
                    const active = !s.other && activeBucket === 'pending' && subStatusFilter === s.label ? 'active' : '';
                    return `<div class="dst-substat-row ${active}" ${s.other ? '' : `data-substatus="${escapeHtml(s.label)}"`} ${s.other ? 'style="cursor:default"' : ''}>
                        <div class="dst-substat-row-top"><span>${escapeHtml(s.label)}</span>
                        <span><span class="dst-substat-count">${fmtNum(s.count)}</span> <span class="dst-substat-pct">(${pct(s.count, pendingTotal)})</span></span></div>
                        <div class="dst-substat-bar-track"><div class="dst-substat-bar-fill" style="width:${share}%"></div></div></div>`;
               }).join('')}</div>`
            : '<div class="dst-muted" style="margin-top:8px;">لا توجد طلبات قيد المراجعة فى هذه الفترة</div>';
        subEl.querySelectorAll('[data-substatus]').forEach(el => el.addEventListener('click', () => {
            const label = el.dataset.substatus;
            subStatusFilter = (activeBucket === 'pending' && subStatusFilter === label) ? 'all' : label;   // click again = clear
            activeBucket = 'pending';
            const sel = document.getElementById('dstSubStatus');
            if (sel) { sel.style.display = ''; sel.value = subStatusFilter; }
            renderAll();
        }));
    }

    function sortRows(rows) {
        const t = r => new Date(r.submitted_at || 0).getTime();
        const by = { newest: (a, b) => t(b) - t(a), oldest: (a, b) => t(a) - t(b), value: (a, b) => (decreeValueOf(b) || 0) - (decreeValueOf(a) || 0),
            group: (a, b) => PLAN_GROUPS[groupOf(a)].localeCompare(PLAN_GROUPS[groupOf(b)], 'ar') || t(b) - t(a), status: (a, b) => String(a.live_status).localeCompare(String(b.live_status), 'ar') || t(b) - t(a) };
        return rows.sort(by[sortBy] || by.newest);
    }

    function getFilteredRows() {
        const query = (document.getElementById('dstSearch')?.value || '').trim().toLowerCase();
        return sortRows(getPeriodRows().filter(r => {
            if (r.tracking_bucket !== activeBucket) return false;
            if (activeBucket === 'pending' && subStatusFilter !== 'all' && r.live_status !== subStatusFilter) return false;
            if (!query) return true;
            const haystack = [r.patient_name, r.national_id, r.patient_file_number, r.request_number, r.live_status, r.decree_number, r.treatment_plan_text, r.plan_code]
                .filter(Boolean).join(' ').toLowerCase();
            return haystack.includes(query);
        }));
    }

    function planCell(r) {
        const group = canEditGroup() && r.plan_key
            ? `<select data-plan="${escapeHtml(r.plan_key)}" style="font-size:11px;">${Object.entries(PLAN_GROUPS).map(([k, l]) => `<option value="${k}"${k === groupOf(r) ? ' selected' : ''}>${l}</option>`).join('')}</select>`
            : `<span class="dst-seed-tag">${PLAN_GROUPS[groupOf(r)]}</span>`;
        return `<td style="max-width:280px;">${escapeHtml(r.treatment_plan_text || '-')}<div>${group}</div></td>`;
    }

    function rowHtml(r) {
        const meta = bucketMeta(r.tracking_bucket);
        const badge = `<span class="dst-badge ${meta.badgeClass}">${escapeHtml(r.live_status || meta.label)}</span>`;
        let extraCol = '<td class="dst-muted">-</td>';
        if (r.tracking_bucket === 'admin_letter') {
            const respId = `dst-resp-${String(r.case_id).replace(/[^\w-]/g, '_')}`;
            const full = escapeHtml(r.admin_letter_response_text || 'لا يوجد نص محفوظ لهذا الخطاب بعد.');
            extraCol = `<td>
                <div>${escapeHtml(formatDate(r.admin_letter_committee_date))}</div>
                <span class="dst-response-toggle" data-toggle="${respId}">عرض نص الخطاب</span>
                <div id="${respId}" class="dst-response-text" style="display:none; margin-top:6px;">${full}</div>
            </td>`;
        } else if (r.tracking_bucket === 'approved') {
            extraCol = `<td class="dst-muted">${escapeHtml(formatDate(r.smc_request_date))}</td>`;
        }
        let decreeCols = '';
        if (r.tracking_bucket === 'approved') {
            const v = decreeValueOf(r);
            decreeCols = `<td class="font-mono">${r.decree_number ? escapeHtml(r.decree_number) : '<span class="dst-muted">بانتظار الاستخراج</span>'}</td>`
                + (can('values') ? `<td class="font-mono">${v !== null ? escapeHtml(formatMoney(v)) : '<span class="dst-muted">-</span>'}</td>` : '');
        }
        const seedTag = r.source === 'pre_tracking_seed' && !r.tracked
            ? ' <span class="dst-seed-tag" title="مستورد من قائمة SMC الكاملة للشهر — يُستبعد تلقائياً بمجرد ظهوره فى التتبع الحقيقى">قبل التتبع الآلي</span>' : '';
        return `<tr>
            <td><strong>${escapeHtml(r.patient_name || '-')}</strong>${seedTag}<div class="dst-muted">ملف ${escapeHtml(r.patient_file_number || '-')}</div></td>
            <td class="font-mono">${escapeHtml(r.national_id || '-')}</td>
            <td class="font-mono">${escapeHtml(r.request_number || '-')}</td>
            <td>${escapeHtml(formatDate(r.submitted_at))}</td>
            <td>${badge}</td>
            ${planCell(r)}
            ${extraCol}
            ${decreeCols}
        </tr>`;
    }

    const PAGE_SIZE = 50;
    let listPage = 0, listKey = '';
    function pageOf(rows) {          // back to page 1 whenever the tab, filters or sort change
        const key = [activeBucket, subStatusFilter, groupFilter, sortBy, period, rows.length, document.getElementById('dstSearch')?.value].join('|');
        if (key !== listKey) { listKey = key; listPage = 0; }
        return rows.slice(listPage * PAGE_SIZE, (listPage + 1) * PAGE_SIZE);
    }
    function renderActiveTab() {
        const root = document.getElementById('dstResults');
        const countEl = document.getElementById('dstResultCount');
        if (!root) return;
        if (!dataLoaded) {
            root.innerHTML = '<div class="dst-muted" style="text-align:center; padding: 40px 0;">جارٍ التحميل...</div>';
            return;
        }
        const rows = getFilteredRows();
        if (countEl) countEl.textContent = `${fmtNum(rows.length)} طلب`;
        if (!rows.length) {
            root.innerHTML = '<div class="dst-muted" style="text-align:center; padding: 40px 0;">لا توجد طلبات فى هذا القسم خلال الفترة المختارة</div>';
            return;
        }
        const meta = bucketMeta(activeBucket);
        const extraHeader = activeBucket === 'admin_letter' ? 'تاريخ اللجنة / نص الخطاب' : (activeBucket === 'approved' ? 'تاريخ آخر تحديث من الموقع' : '-');
        root.innerHTML = `<table class="dst-table"><thead><tr>
            <th>المريض</th><th>الرقم القومي</th><th>رقم الطلب</th><th>تاريخ الإرسال</th><th>الحالة (${escapeHtml(meta.label)})</th><th>خطة العلاج / المجموعة</th><th>${escapeHtml(extraHeader)}</th>${activeBucket === 'approved' ? '<th>رقم القرار</th>' + (can('values') ? '<th>قيمة القرار</th>' : '') : ''}
        </tr></thead><tbody>${pageOf(rows).map(rowHtml).join('')}</tbody></table>
            <div style="display:flex;gap:10px;justify-content:center;align-items:center;margin:10px 0;">
                <button type="button" data-page="-1" ${listPage ? '' : 'disabled'}>السابق</button><span>صفحة ${listPage + 1} من ${Math.ceil(rows.length / PAGE_SIZE)}</span>
                <button type="button" data-page="1" ${(listPage + 1) * PAGE_SIZE < rows.length ? '' : 'disabled'}>التالي</button></div>`;
        root.querySelectorAll('[data-page]').forEach(el => el.addEventListener('click', () => { listPage += Number(el.dataset.page); renderActiveTab(); }));
        root.querySelectorAll('select[data-plan]').forEach(el => el.addEventListener('change', () => setPlanGroup(el.dataset.plan, el.value)));
        root.querySelectorAll('[data-toggle]').forEach(el => {
            el.addEventListener('click', () => {
                const target = document.getElementById(el.dataset.toggle);
                if (!target) return;
                const showing = target.style.display !== 'none';
                target.style.display = showing ? 'none' : 'block';
                el.textContent = showing ? 'عرض نص الخطاب' : 'إخفاء نص الخطاب';
            });
        });
    }

    function exportRowShape(r, metaLabel) {
        const o = {
            'اسم المريض': r.patient_name || '',
            'رقم الملف': r.patient_file_number || '',
            'الرقم القومي': r.national_id || '',
            'رقم الطلب': r.request_number || '',
            'تاريخ الإرسال': r.submitted_at || '',
            'الحالة': r.live_status || metaLabel,
            'تاريخ لجنة القرار (خطاب إدارى)': r.admin_letter_committee_date || '',
            'نص الخطاب الإدارى': r.admin_letter_response_text || '',
            'تاريخ آخر تحديث من الموقع': r.smc_request_date || '',
            'خطة العلاج': r.treatment_plan_text || '',
            'مجموعة خطة العلاج': PLAN_GROUPS[groupOf(r)],
            'كود البروتوكول': r.plan_code || '',
            'رقم الخطة فى قاعدة البيانات': r.catalog_plan_id ?? '',
            'التشخيص': r.diagnosis || '',
            'تاريخ القرار / الخطاب': r.decision_date || '',
            'رقم القرار': r.decree_number || '',
        };
        if (can('values')) o['قيمة القرار'] = decreeValueOf(r) ?? '';
        return o;
    }

    function exportActiveTab() {
        if (!can('export')) return toast('غير مصرح لك بتصدير البيانات', 'error');
        const rows = getFilteredRows();
        if (!rows.length) return toast('لا توجد بيانات لتصديرها', 'error');
        if (!global.XLSX) return toast('مكتبة Excel غير متاحة', 'error');
        const meta = bucketMeta(activeBucket);
        const ws = global.XLSX.utils.json_to_sheet(rows.map(r => exportRowShape(r, meta.label)));
        const wb = global.XLSX.utils.book_new();
        global.XLSX.utils.book_append_sheet(wb, ws, meta.label.slice(0, 30));
        global.XLSX.writeFile(wb, `decree_smc_status_${meta.key}_${new Date().toISOString().slice(0, 10)}.xlsx`);
    }

    // ─── two-period comparison (same logic as the revenue dashboard) ──────
    function computeMetrics(rows) {
        const m = { total: rows.length, buckets: {}, approvedValue: 0, valued: 0 };
        BUCKETS.forEach(b => { m.buckets[b.key] = 0; });
        rows.forEach(r => {
            m.buckets[r.tracking_bucket] = (m.buckets[r.tracking_bucket] || 0) + 1;
            if (r.tracking_bucket === 'approved') {
                const v = decreeValueOf(r);
                if (v !== null) { m.approvedValue += v; m.valued++; }
            }
        });
        const decided = m.buckets.approved + m.buckets.admin_letter;
        m.approvalRate = decided ? (m.buckets.approved / decided) * 100 : null;   // approved ÷ (approved + admin letters)
        return m;
    }

    function pctChange(a, b) {
        if (!a) return b ? null : 0;       // null => "new" (no baseline)
        return ((b - a) / a) * 100;
    }
    function changeCell(a, b, inv) {
        const ch = pctChange(a, b);
        if (ch === null) return '<span class="dst-flat">جديد</span>';
        if (Math.abs(ch) < 0.05) return '<span class="dst-flat">0%</span>';
        const good = inv ? ch < 0 : ch > 0;
        return `<span class="${good ? 'dst-up' : 'dst-down'}">${ch > 0 ? '▲' : '▼'} ${fmtNum(Math.abs(ch), 1)}%</span>`;
    }

    function renderCompareInputs() {
        const el = document.getElementById('dstCompareInputs');
        if (!el) return;
        if (!compareMode) { el.innerHTML = ''; return; }
        el.innerHTML = `
        <div class="dst-cmp-box">
            <div style="font-size:12px;font-weight:800;color:#be123c;margin-bottom:10px;">⚖ اختر الفترتين للمقارنة</div>
            <div class="dst-cmp-grid">
                <div class="dst-cmp-card a"><h5>الفترة A (الأساس)</h5>
                    <div class="dst-cmp-inputs"><input type="date" id="dstCmpFromA" value="${cmpA.from || ''}"> <span>—</span> <input type="date" id="dstCmpToA" value="${cmpA.to || ''}"></div></div>
                <div class="dst-cmp-card b"><h5>الفترة B (المقارنة)</h5>
                    <div class="dst-cmp-inputs"><input type="date" id="dstCmpFromB" value="${cmpB.from || ''}"> <span>—</span> <input type="date" id="dstCmpToB" value="${cmpB.to || ''}"></div></div>
            </div>
            <div style="margin-top:12px;display:flex;gap:10px;align-items:center;flex-wrap:wrap;">
                <button type="button" class="dst-cmp-btn" id="dstRunCompare">تشغيل المقارنة</button>
                <span class="dst-muted" style="font-size:12px;">تُحوَّل كل الأرقام لمتوسط يومى حتى تكون الفترتان المختلفتان فى الطول قابلتين للمقارنة.</span>
            </div>
        </div>`;
        el.querySelector('#dstRunCompare').addEventListener('click', () => api.runCompare());
    }

    function defaultCompareRanges() {
        const now = new Date();
        const today = localISODate(now);
        cmpA = { from: localISODate(new Date(now.getFullYear(), now.getMonth() - 1, 1)), to: localISODate(new Date(now.getFullYear(), now.getMonth(), 0)) };
        cmpB = { from: localISODate(new Date(now.getFullYear(), now.getMonth(), 1)), to: today };
    }

    function renderComparePanel() {
        const panel = document.getElementById('dstComparePanel');
        if (!panel || !lastCompare) return;
        const { mA, mB, wdA, wdB, cdA, cdB, fromA, toA, fromB, toB } = lastCompare;
        const dA = cmpNorm === 'working' ? wdA : cdA;
        const dB = cmpNorm === 'working' ? wdB : cdB;
        const unit = cmpNorm === 'working' ? 'يوم عمل' : 'يوم';
        const showValues = can('values');

        // Each metric: raw A/B, per-day A/B (counts & value), change on the per-day figure.
        const countRows = [
            { label: 'إجمالي الطلبات المرسلة', a: mA.total, b: mB.total, inv: false },
            ...BUCKETS.map(b => ({ label: b.label, a: mA.buckets[b.key], b: mB.buckets[b.key], inv: b.key === 'admin_letter' || b.key === 'cancelled' })),
        ];
        const bodyRows = countRows.map(r => {
            const pa = r.a / dA, pb = r.b / dB;
            return `<tr><td><strong>${escapeHtml(r.label)}</strong></td>
                <td>${fmtNum(r.a)}</td><td>${fmtNum(r.b)}</td>
                <td>${fmtNum(pa, 1)}</td><td>${fmtNum(pb, 1)}</td>
                <td>${changeCell(pa, pb, r.inv)}</td></tr>`;
        }).join('');
        const rateRow = `<tr><td><strong>نسبة الاعتماد (معتمد ÷ معتمد + خطاب إدارى)</strong></td>
            <td>${mA.approvalRate === null ? '—' : fmtNum(mA.approvalRate, 1) + '%'}</td><td>${mB.approvalRate === null ? '—' : fmtNum(mB.approvalRate, 1) + '%'}</td>
            <td colspan="2" class="dst-muted">نسبة — لا تُقسم على الأيام</td>
            <td>${(mA.approvalRate === null || mB.approvalRate === null) ? '—' : `<span class="${mB.approvalRate >= mA.approvalRate ? 'dst-up' : 'dst-down'}">${mB.approvalRate >= mA.approvalRate ? '▲' : '▼'} ${fmtNum(Math.abs(mB.approvalRate - mA.approvalRate), 1)} نقطة</span>`}</td></tr>`;
        const valueRow = showValues ? `<tr><td><strong>إجمالي قيمة القرارات الصادرة</strong><div class="dst-muted" style="font-size:11px;">محتسب ${fmtNum(mA.valued)}/${fmtNum(mA.buckets.approved)} مقابل ${fmtNum(mB.valued)}/${fmtNum(mB.buckets.approved)}</div></td>
            <td>${formatMoney(mA.approvedValue)}</td><td>${formatMoney(mB.approvedValue)}</td>
            <td>${formatMoney(mA.approvedValue / dA)}</td><td>${formatMoney(mB.approvedValue / dB)}</td>
            <td>${changeCell(mA.approvedValue / dA, mB.approvedValue / dB, false)}</td></tr>` : '';

        const totA = mA.total / dA, totB = mB.total / dB, chTot = pctChange(totA, totB);
        const insights = [];
        if (chTot === null) insights.push('لا توجد طلبات فى الفترة A للمقارنة بها.');
        else if (Math.abs(chTot) < 0.05) insights.push('متوسط الطلبات اليومى <strong>لم يتغير تقريباً</strong> بين الفترتين.');
        else insights.push(`متوسط الطلبات اليومى <strong>${chTot > 0 ? 'ارتفع' : 'انخفض'} بنسبة ${fmtNum(Math.abs(chTot), 1)}%</strong> — ${fmtNum(totA, 1)} (A) مقابل ${fmtNum(totB, 1)} (B) طلب/${unit}.`);
        if (mA.approvalRate !== null && mB.approvalRate !== null) {
            const dr = mB.approvalRate - mA.approvalRate;
            if (Math.abs(dr) >= 0.05) insights.push(`نسبة الاعتماد ${dr > 0 ? 'تحسنت' : 'تراجعت'} بمقدار ${fmtNum(Math.abs(dr), 1)} نقطة مئوية.`);
        }
        const pendA = mA.buckets.pending / (mA.total || 1), pendB = mB.buckets.pending / (mB.total || 1);
        if (mA.total && mB.total && Math.abs(pendB - pendA) >= 0.05) insights.push(`حصة "قيد المراجعة" ${pendB > pendA ? 'زادت' : 'قلت'} من ${fmtNum(pendA * 100, 0)}% إلى ${fmtNum(pendB * 100, 0)}% (الفترة B ما زالت أحدث فقد تحتوى طلبات لم تُحسم بعد).`);

        panel.innerHTML = `
        <div class="dst-cmp-panel">
            <div class="dst-cmp-head">
                <div style="font-weight:800;font-size:16px;">⚖ مقارنة الفترتين</div>
                <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
                    <div class="dst-seg" id="dstNormSeg">
                        <button type="button" data-norm="working" class="${cmpNorm === 'working' ? 'active' : ''}">لكل يوم عمل</button>
                        <button type="button" data-norm="calendar" class="${cmpNorm === 'calendar' ? 'active' : ''}">لكل يوم تقويمى</button>
                    </div>
                    ${can('export') ? `<button type="button" class="dst-export-btn" id="dstCmpExport"><i class="ri-file-excel-2-line"></i> تصدير المقارنة</button>` : ''}
                    <button type="button" class="dst-export-btn" id="dstCmpClose" style="background:#64748b;">✕ إغلاق</button>
                </div>
            </div>
            <div style="overflow-x:auto;">
            <table class="dst-table dst-cmp-table">
                <thead><tr>
                    <th>المؤشر</th>
                    <th class="a">A: ${escapeHtml(fromA)} ← ${escapeHtml(toA)}<div class="dst-muted" style="font-weight:400">${cdA} يوم · ${wdA} يوم عمل</div></th>
                    <th class="b">B: ${escapeHtml(fromB)} ← ${escapeHtml(toB)}<div class="dst-muted" style="font-weight:400">${cdB} يوم · ${wdB} يوم عمل</div></th>
                    <th class="a">A / ${unit}</th><th class="b">B / ${unit}</th>
                    <th>التغيير (لكل ${unit})</th>
                </tr></thead>
                <tbody>${bodyRows}${rateRow}${valueRow}</tbody>
            </table>
            </div>
            <div class="dst-insights">${insights.map(i => `<div>• ${i}</div>`).join('')}</div>
            <div style="height:280px;margin-top:14px;"><canvas id="dstCmpChart"></canvas></div>
        </div>`;

        panel.querySelectorAll('[data-norm]').forEach(b => b.addEventListener('click', () => api.setCompareNormalization(b.dataset.norm)));
        panel.querySelector('#dstCmpClose').addEventListener('click', () => api.closeCompare());
        panel.querySelector('#dstCmpExport')?.addEventListener('click', () => api.exportCompareExcel());

        if (cmpChart) { try { cmpChart.destroy(); } catch (_) {} cmpChart = null; }
        const cvs = panel.querySelector('#dstCmpChart');
        if (global.Chart && cvs) {
            cmpChart = new global.Chart(cvs, {
                type: 'bar',
                data: {
                    labels: BUCKETS.map(b => b.label),
                    datasets: [
                        { label: `A (متوسط/${unit})`, data: BUCKETS.map(b => +(mA.buckets[b.key] / dA).toFixed(2)), backgroundColor: 'rgba(99,102,241,.8)' },
                        { label: `B (متوسط/${unit})`, data: BUCKETS.map(b => +(mB.buckets[b.key] / dB).toFixed(2)), backgroundColor: 'rgba(244,63,94,.8)' },
                    ],
                },
                options: { locale: 'en-US', responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'bottom' } }, scales: { y: { beginAtZero: true } } },
            });
        } else if (cvs) { cvs.parentElement.style.display = 'none'; }
    }


    // ─── one-slide PowerPoint of the live dashboard ──────────────────────
    // Same look as pptx-export.js (dark-teal palette, white rounded cards).
    // Slide text is English (like the rest of that deck); every number is
    // taken from the SAME getPeriodRows()/computeMetrics() the on-screen
    // cards use, so the slide can never disagree with the dashboard.
    const PPT = { teal: '0B4650', tealSubtle: '5C7B7E', slideBg: 'F4F7F7', navy: '0E2A3A', gray: '667085' };
    const PERIOD_EN = { today: 'Today', week: 'Last 7 days', month: 'This month', lastmonth: 'Last month', all: 'All periods', custom: 'Custom range' };

    function periodLabelEn() {
        const r = getPeriodRange();
        if (!r) return PERIOD_EN.all;
        return `${PERIOD_EN[period] || 'Period'}  |  ${r.from || 'Start'} → ${r.to || 'Now'}`;
    }

    function ensurePptxGenJS() {
        if (global.PptxExport && typeof global.PptxExport.ensurePptxGenJS === 'function') return global.PptxExport.ensurePptxGenJS();
        if (global.PptxGenJS) return Promise.resolve(global.PptxGenJS);
        return new Promise(resolve => {
            const sc = document.createElement('script');
            sc.src = 'https://cdn.jsdelivr.net/npm/pptxgenjs@3.12.0/dist/pptxgen.bundle.js';
            sc.onload = () => resolve(global.PptxGenJS);
            sc.onerror = () => resolve(null);
            document.head.appendChild(sc);
        });
    }

    // d = { metrics (computeMetrics output), periodText, generatedOn, showValues }
    function buildSummaryPptx(PptxGenJSCtor, d) {
        const pptx = new PptxGenJSCtor();
        pptx.layout = 'LAYOUT_WIDE';                 // 13.333 x 7.5 in
        const W = 13.333, L = 0.55, innerW = W - 1.1;
        const m = d.metrics, total = m.total;
        const slide = pptx.addSlide();
        slide.background = { color: PPT.slideBg };

        slide.addText('SMC Decree Requests — Status Overview', {
            x: L, y: 0.35, w: innerW, h: 0.65, fontFace: 'Arial', fontSize: 30, bold: true, color: PPT.teal, isTextBox: true,
        });
        slide.addText(`Period: ${d.periodText}`, {
            x: L, y: 0.98, w: innerW, h: 0.4, fontFace: 'Arial', fontSize: 14, color: PPT.tealSubtle, isTextBox: true,
        });

        // Row 1 — total + one card per bucket
        const gap = 0.2, cardW = (innerW - gap * 5) / 6, cardY = 1.65, cardH = 2.3;
        const cards = [{ label: 'Total Submitted', count: total, sub: '100%', accent: PPT.tealSubtle, dark: true }]
            .concat(BUCKETS.map(b => ({
                label: b.labelEn, count: m.buckets[b.key], sub: `${pct(m.buckets[b.key], total)} of total`, accent: b.accent.replace('#', ''),
            })));
        cards.forEach((c, i) => {
            const x = L + i * (cardW + gap);
            slide.addShape('roundRect', {
                x, y: cardY, w: cardW, h: cardH, rectRadius: 0.06,
                fill: { color: c.dark ? PPT.navy : 'FFFFFF' },
                line: { color: c.dark ? PPT.navy : 'E7ECEC', width: 0.75 },
                shadow: { type: 'outer', color: '000000', opacity: 0.18, blur: 8, offset: 3, angle: 90 },
            });
            slide.addShape('roundRect', { x: x + 0.22, y: cardY + 0.25, w: 0.55, h: 0.09, rectRadius: 0.045, fill: { color: c.accent }, line: { type: 'none' } });
            slide.addText(c.label, {
                x: x + 0.22, y: cardY + 0.45, w: cardW - 0.35, h: 0.55, valign: 'top', margin: 0,
                fontFace: 'Arial', fontSize: 12, color: c.dark ? 'CBD9DC' : PPT.teal, isTextBox: true,
            });
            slide.addText(fmtNum(c.count), {
                x: x + 0.22, y: cardY + 1.05, w: cardW - 0.35, h: 0.65, margin: 0,
                fontFace: 'Arial', fontSize: 32, bold: true, color: c.dark ? 'FFFFFF' : PPT.teal, isTextBox: true,
            });
            slide.addText(c.sub, {
                x: x + 0.22, y: cardY + 1.75, w: cardW - 0.35, h: 0.3, margin: 0,
                fontFace: 'Arial', fontSize: 12, bold: true, color: c.dark ? 'A9C4CC' : c.accent, isTextBox: true,
            });
        });

        // Row 2 — share-of-total stacked bar + legend
        slide.addText('Share of total', {
            x: L, y: 4.25, w: 4, h: 0.35, fontFace: 'Arial', fontSize: 16, bold: true, color: PPT.teal, isTextBox: true,
        });
        const barY = 4.7, barH = 0.5;
        if (total > 0) {
            let bx = L;
            BUCKETS.forEach(b => {
                const n = m.buckets[b.key];
                if (!n) return;
                const w = innerW * n / total;
                slide.addShape('rect', { x: bx, y: barY, w, h: barH, fill: { color: b.accent.replace('#', '') }, line: { color: 'FFFFFF', width: 1 } });
                if (w >= 0.75) {
                    slide.addText(pct(n, total), {
                        x: bx, y: barY, w, h: barH, align: 'center', valign: 'middle', margin: 0,
                        fontFace: 'Arial', fontSize: 11, bold: true, color: 'FFFFFF', isTextBox: true,
                    });
                }
                bx += w;
            });
        } else {
            slide.addShape('rect', { x: L, y: barY, w: innerW, h: barH, fill: { color: 'E4E7EB' }, line: { type: 'none' } });
        }
        const legW = innerW / BUCKETS.length;
        BUCKETS.forEach((b, i) => {
            const lx = L + i * legW;
            slide.addShape('rect', { x: lx, y: 5.37, w: 0.16, h: 0.16, fill: { color: b.accent.replace('#', '') }, line: { type: 'none' } });
            slide.addText(`${b.labelEn}  ${fmtNum(m.buckets[b.key])}`, {
                x: lx + 0.24, y: 5.32, w: legW - 0.3, h: 0.26, margin: 0, fontFace: 'Arial', fontSize: 10.5, color: PPT.gray, isTextBox: true,
            });
        });

        // Row 3 — approval rate (+ decree value when the user may see values)
        const miniKpi = (x, w, label, value, sub, accent) => {
            slide.addShape('roundRect', {
                x, y: 5.85, w, h: 0.95, rectRadius: 0.06, fill: { color: 'FFFFFF' }, line: { color: 'E3EBEB', width: 0.7 },
                shadow: { type: 'outer', color: '000000', opacity: 0.12, blur: 5, offset: 2, angle: 90 },
            });
            slide.addShape('rect', { x, y: 5.85, w: 0.08, h: 0.95, fill: { color: accent }, line: { type: 'none' } });
            slide.addText(label, { x: x + 0.25, y: 5.93, w: w - 0.4, h: 0.22, margin: 0, fontFace: 'Arial', fontSize: 10, bold: true, color: PPT.tealSubtle, isTextBox: true });
            slide.addText(value, { x: x + 0.25, y: 6.17, w: w - 0.4, h: 0.38, margin: 0, fontFace: 'Arial', fontSize: 22, bold: true, color: PPT.teal, isTextBox: true });
            slide.addText(sub, { x: x + 0.25, y: 6.55, w: w - 0.4, h: 0.2, margin: 0, fontFace: 'Arial', fontSize: 9, color: PPT.gray, isTextBox: true });
        };
        const miniW = d.showValues ? (innerW - 0.3) / 2 : innerW / 2;
        miniKpi(L, miniW, 'APPROVAL RATE', m.approvalRate === null ? '—' : `${fmtNum(m.approvalRate, 1)}%`,
            'Approved ÷ (Approved + Admin Letter)', '3E9B85');
        if (d.showValues) {
            miniKpi(L + miniW + 0.3, miniW, 'TOTAL VALUE OF ISSUED DECREES (EGP)', fmtNum(m.approvedValue),
                `${fmtNum(m.valued)} of ${fmtNum(m.buckets.approved)} approved decrees valued`, 'D19A3A');
        }

        slide.addText(`Generated ${d.generatedOn}`, { x: L, y: 6.98, w: 4, h: 0.3, margin: 0, fontFace: 'Arial', fontSize: 10, color: PPT.tealSubtle, isTextBox: true });
        slide.addText('GUSTAVE ROUSSY', { x: W - 2.55, y: 6.98, w: 2, h: 0.3, margin: 0, align: 'right', fontFace: 'Arial', fontSize: 10, bold: true, color: PPT.tealSubtle, isTextBox: true });
        return pptx;
    }

    async function exportSummaryPptx() {
        if (!can('export')) return toast('غير مصرح لك بتصدير البيانات', 'error');
        if (!dataLoaded) return toast('البيانات لم تُحمَّل بعد', 'error');
        const rows = getPeriodRows();
        if (!rows.length) return toast('لا توجد بيانات لتصديرها فى هذه الفترة', 'error');
        const Ctor = await ensurePptxGenJS();
        if (!Ctor) return toast('تعذر تحميل مكتبة PowerPoint', 'error');
        const today = localISODate(new Date());
        const pptx = buildSummaryPptx(Ctor, {
            metrics: computeMetrics(rows), periodText: periodLabelEn(), generatedOn: today, showValues: can('values'),
        });
        await pptx.writeFile({ fileName: `SMC_Decree_Status_${today}.pptx` });
    }

    // ─── public API (window._dst) ────────────────────────────────────────
    const api = {
        setPeriod(p) {
            period = p;
            if (p !== 'custom') renderAll();
            else {
                const f = document.getElementById('dstDateFrom'), t = document.getElementById('dstDateTo');
                if (f && !f.value) f.value = customFrom || '';
                if (t && !t.value) t.value = customTo || '';
                syncPeriodControls();
                if (customFrom || customTo) renderAll();
            }
        },
        setCustom() {
            customFrom = document.getElementById('dstDateFrom')?.value || null;
            customTo = document.getElementById('dstDateTo')?.value || null;
            period = 'custom';
            renderAll();
        },
        toggleCompare() {
            if (!can('compare')) return toast('غير مصرح لك بمقارنة الفترات', 'error');
            compareMode = !compareMode;
            if (compareMode && !cmpA.from) defaultCompareRanges();
            if (!compareMode) api.closeCompare();
            renderCompareInputs();
            syncPeriodControls();
        },
        closeCompare() {
            const panel = document.getElementById('dstComparePanel');
            if (panel) panel.innerHTML = '';
            if (cmpChart) { try { cmpChart.destroy(); } catch (_) {} cmpChart = null; }
            lastCompare = null;
        },
        runCompare() {
            if (!can('compare')) return toast('غير مصرح لك بمقارنة الفترات', 'error');
            const fromA = document.getElementById('dstCmpFromA')?.value, toA = document.getElementById('dstCmpToA')?.value;
            const fromB = document.getElementById('dstCmpFromB')?.value, toB = document.getElementById('dstCmpToB')?.value;
            if (!fromA || !toA || !fromB || !toB) return toast('من فضلك أدخل التواريخ الأربعة قبل تشغيل المقارنة', 'error');
            if (fromA > toA || fromB > toB) return toast('تاريخ البداية يجب ألا يكون بعد تاريخ النهاية', 'error');
            if (!dataLoaded) return toast('البيانات لم تُحمَّل بعد', 'error');
            cmpA = { from: fromA, to: toA };
            cmpB = { from: fromB, to: toB };
            const rowsA = allRows.filter(r => inRange(r, cmpA));
            const rowsB = allRows.filter(r => inRange(r, cmpB));
            if (!rowsA.length && !rowsB.length) {
                document.getElementById('dstComparePanel').innerHTML = '<div class="dst-cmp-panel dst-muted" style="text-align:center;padding:30px;">لا توجد طلبات فى أى من الفترتين</div>';
                lastCompare = null;
                return;
            }
            lastCompare = {
                rowsA, rowsB, mA: computeMetrics(rowsA), mB: computeMetrics(rowsB),
                fromA, toA, fromB, toB,
                cdA: calendarDaysBetween(fromA, toA), cdB: calendarDaysBetween(fromB, toB),
                wdA: workingDaysBetween(fromA, toA), wdB: workingDaysBetween(fromB, toB),
            };
            renderComparePanel();
            document.getElementById('dstComparePanel')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        },
        setCompareNormalization(mode) {
            cmpNorm = mode === 'calendar' ? 'calendar' : 'working';
            renderComparePanel();
        },
        exportSummaryPptx,
        buildSummaryPptx,
        exportCompareExcel() {
            if (!can('export')) return toast('غير مصرح لك بتصدير البيانات', 'error');
            if (!lastCompare) return toast('شغّل المقارنة أولاً', 'error');
            if (!global.XLSX) return toast('مكتبة Excel غير متاحة', 'error');
            const { mA, mB, rowsA, rowsB, fromA, toA, fromB, toB, wdA, wdB, cdA, cdB } = lastCompare;
            const showValues = can('values');
            const metric = (label, a, b, da, db) => ({
                'المؤشر': label, [`A (${fromA} → ${toA})`]: a, [`B (${fromB} → ${toB})`]: b,
                'A / يوم عمل': +(a / wdA).toFixed(2), 'B / يوم عمل': +(b / wdB).toFixed(2),
                'A / يوم تقويمى': +(a / cdA).toFixed(2), 'B / يوم تقويمى': +(b / cdB).toFixed(2),
            });
            const summary = [metric('إجمالي الطلبات', mA.total, mB.total)]
                .concat(BUCKETS.map(b => metric(b.label, mA.buckets[b.key], mB.buckets[b.key])));
            if (showValues) summary.push(metric('إجمالي قيمة القرارات الصادرة', mA.approvedValue, mB.approvedValue));
            const wb = global.XLSX.utils.book_new();
            global.XLSX.utils.book_append_sheet(wb, global.XLSX.utils.json_to_sheet(summary), 'Comparison');
            global.XLSX.utils.book_append_sheet(wb, global.XLSX.utils.json_to_sheet(rowsA.map(r => exportRowShape(r, bucketMeta(r.tracking_bucket).label))), 'Period A');
            global.XLSX.utils.book_append_sheet(wb, global.XLSX.utils.json_to_sheet(rowsB.map(r => exportRowShape(r, bucketMeta(r.tracking_bucket).label))), 'Period B');
            global.XLSX.writeFile(wb, `decree_smc_status_compare_${new Date().toISOString().slice(0, 10)}.xlsx`);
        },
    };
    global._dst = api;

    // Explicit Range-header pagination — the mechanism PostgREST/Supabase
    // actually guarantees, unlike limit+offset combined with "a short page
    // means we're done": a project's own configured max-rows setting can
    // silently cap what a single request returns regardless of the
    // requested limit, with no clean signal that rows remain — that's
    // exactly what made a plain limit/offset loop stop at a suspiciously
    // round 2,000 out of 9,148 real rows. Content-Range in the response
    // (e.g. "0-999/9148") reports the REAL total directly, so this keeps
    // requesting chunks until it's actually reached that total rather than
    // inferring completion from a page's length. Used for both the view
    // and the seed table below — replaces the previous global.fetchAllPages
    // dependency entirely, since that helper's own chunking/stop logic was
    // never actually verified against this project's max-rows setting.
    async function fetchAllRowsByRange(url) {
        // EGRESS FIX: the name is kept for compatibility, but this no longer
        // sends a Range header. A Range header makes the browser send
        // "Accept-Encoding: identity" (gzip OFF), so the 15k-row seed table and
        // the status view came down at full size (~10 MB per open). It now pages
        // with ?limit=&offset= (gzip stays on). The real total still comes from
        // Content-Range (count=exact, first page only) and the offset advances by
        // rows actually received, so a server max-rows cap can't truncate it.
        const chunk = 1000;
        const clean = String(url)
            .replace(/([?&])(limit|offset)=\d+/g, '$1')
            .replace(/&&+/g, '&').replace('?&', '?').replace(/[?&]+$/, '');
        const sep = clean.includes('?') ? '&' : '?';
        let offset = 0;
        let all = [];
        let total = null;
        for (;;) {
            const res = await global.axios.get(`${clean}${sep}limit=${chunk}&offset=${offset}`, {
                headers: offset === 0 ? { ...getHeaders(), Prefer: 'count=exact' } : getHeaders(),
            });
            const page = res.data || [];
            all = all.concat(page);
            if (offset === 0) {
                const contentRange = res.headers && (res.headers['content-range'] || res.headers['Content-Range']);
                const totalStr = contentRange && contentRange.includes('/') ? contentRange.split('/')[1] : null;
                total = totalStr && totalStr !== '*' ? parseInt(totalStr, 10) : null;
                if (Number.isNaN(total)) total = null;
            }
            if (!page.length) break;
            offset += page.length;
            if (total != null && all.length >= total) break;
            if (all.length > 200000) {
                console.warn(`[decree-status-tracking] fetchAllRowsByRange: stopped at ${all.length} rows as a safety backstop for`, url);
                break;
            }
        }
        return all;
    }

    async function fetchRows() {
        const url = `${SUPABASE_URL}/rest/v1/${VIEW_NAME}?select=case_id,patient_name,national_id,patient_file_number,case_status,request_number,submitted_at,live_status,smc_request_date,treatment_plan_text,admin_letter_committee_date,admin_letter_response_text,tracking_bucket&order=submitted_at.desc`;
        return fetchAllRowsByRange(url);
    }

    // Raw fetch for the fallback: every case sitting at one of the
    // case_statuses the view drops (see FALLBACK_CASE_STATUSES above), with
    // the patient fields the table needs and every attempt so the latest one
    // (by created_at) can supply the SMC request number / response text /
    // submitted date / smc_status_normalized — mirrors what
    // decree_smc_status_tracking itself would have joined.
    async function fetchFallbackFinalRows() {
        const statuses = FALLBACK_CASE_STATUSES.join(',');
        const url = `${SUPABASE_URL}/rest/v1/decree_request_cases`
            + `?select=id,case_status,created_at,patients(name,national_id,patient_file_number),`
            + `decree_request_attempts(website_request_id,response_text,submitted_at,created_at,smc_status_normalized)`
            + `&case_status=in.(${statuses})&order=created_at.desc&limit=${ROW_LIMIT}`;
        const res = await global.axios.get(url, { headers: getHeaders() });
        return res.data || [];
    }

    // Turns the raw fallback cases into rows shaped exactly like
    // decree_smc_status_tracking's own output, so rowHtml()/getFilteredRows()/
    // exportActiveTab() don't need to know a fallback exists at all.
    async function buildFallbackRows(rawCases, seenCaseIds) {
        const filtered = (rawCases || []).filter(c => !seenCaseIds.has(Number(c.id)));
        if (!filtered.length) return [];

        const withLatestAttempt = filtered.map(c => {
            const attempts = Array.isArray(c.decree_request_attempts) ? c.decree_request_attempts.slice() : [];
            attempts.sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));
            return { c, latest: attempts[0] || {}, bucket: resolveFallbackBucket(c.case_status, (attempts[0] || {}).smc_status_normalized) };
        }).filter(x => x.bucket); // drops the theoretical FINAL_DECLINED-but-not-Admin_Letter case — see resolveFallbackBucket()

        // Committee date has no source anywhere in THIS app's own pipeline
        // (decree_status_and_letters_sync.py never extracts one — see
        // decree_smc_status_tracking_FIX.sql's comment). decree_admin_letter_details
        // belongs to a different repo's pipeline (request_status_sync.py) that
        // may or may not be running against this same Supabase project, so
        // it's used here only as an OPTIONAL bonus for committee_date when it
        // happens to have a matching row — never for response_text, since
        // decree_request_attempts.response_text (the same field this view
        // itself already exposes, and the same field decree-request-entry.js's
        // "تحديث الحالة" panel fills in) is this app's own authoritative
        // source and always takes priority below.
        const adminLetterReqIds = [...new Set(
            withLatestAttempt
                .filter(x => x.bucket === 'admin_letter' && x.latest.website_request_id)
                .map(x => String(x.latest.website_request_id))
        )];
        const letterDetailsByReq = new Map();
        if (adminLetterReqIds.length) {
            try {
                const res = await global.axios.get(
                    `${SUPABASE_URL}/rest/v1/decree_admin_letter_details`
                    + `?select=request_number,committee_date,response_text`
                    + `&request_number=in.(${adminLetterReqIds.join(',')})`,
                    { headers: getHeaders() }
                );
                (res.data || []).forEach(d => letterDetailsByReq.set(String(d.request_number), d));
            } catch (error) {
                // Best-effort and expected to fail if that other pipeline isn't
                // set up here — committee_date just stays blank, exactly like
                // the view's own hardcoded null.
                console.warn('[decree-status-tracking] decree_admin_letter_details not available for the committee-date bonus (fine if that pipeline isn\'t set up here)',
                    error.response?.data?.message || error.message);
            }
        }

        return withLatestAttempt.map(({ c, latest, bucket }) => {
            const patient = c.patients || {};
            const letterDetails = letterDetailsByReq.get(String(latest.website_request_id)) || null;
            return {
                case_id: c.id,
                tracking_bucket: bucket,
                live_status: FALLBACK_LIVE_STATUS_LABEL[c.case_status] || c.case_status,
                patient_name: patient.name || '',
                national_id: patient.national_id || '',
                patient_file_number: patient.patient_file_number || '',
                request_number: latest.website_request_id || '',
                submitted_at: latest.submitted_at || latest.created_at || c.created_at,
                admin_letter_response_text: latest.response_text || (letterDetails && letterDetails.response_text) || '',
                admin_letter_committee_date: (letterDetails && letterDetails.committee_date) || '',
                smc_request_date: latest.submitted_at || c.created_at,
                treatment_plan_text: '', // not available without a further plan lookup; left blank rather than guessed
            };
        });
    }

    // Buckets a raw SMC status string exactly the way the rest of this
    // module already buckets known statuses — reusing PENDING_SUB_STATUSES
    // instead of duplicating that list. Used only for decree_request_month_seed
    // rows, whose last_known_status is free text (see the schema file), not
    // a value this app's own enums constrain. A status this function has
    // never seen still lands in 'pending' rather than being dropped, so it
    // stays visible (and countable) even before anyone teaches this mapper
    // about it.
    function bucketFromArabicStatus(status) {
        const s = (status || '').trim();
        if (s === 'قرار نهائى') return 'approved';
        if (s === 'خطاب ادارى') return 'admin_letter';
        if (s === 'قرار ملغي' || s === 'قرار ملغى للتعديل' || s.startsWith('إلغاء')) return 'cancelled';
        return 'pending';
    }

    async function fetchSeedRows() {
        // BUG FIX (round 2): this previously called global.fetchAllPages /
        // a manual limit+offset loop that stopped as soon as a page came
        // back shorter than the *requested* limit (ROW_LIMIT = 5000). But
        // this Supabase project's PostgREST max-rows setting silently caps
        // every response at 2000 regardless of the requested limit — so
        // requesting limit=5000 always returned exactly 2000 rows, and
        // "2000 < 5000" looked exactly like "that was the last page",
        // stopping the loop after a single request. That's why the seed
        // count stayed pinned at exactly 2000 even after the full 9,148-row
        // CSV import was confirmed in the table itself.
        // fetchAllRowsByRange() (used by fetchRows() above for the view)
        // doesn't have this failure mode: it reads the REAL total from the
        // Content-Range response header instead of guessing from page
        // length against an arbitrary requested limit, so it keeps paging
        // until it has actually reached that total. Switching the seed
        // table to the same helper.
        const url = `${SUPABASE_URL}/rest/v1/${SEED_TABLE}?select=*&order=request_date.desc,id.desc`;
        try {
            return await fetchAllRowsByRange(url);
        } catch (error) {
            const status = error.response?.status;
            const message = error.response?.data?.message || error.message;
            if (status === 401 || status === 403) {
                // The table exists but this role can't read it — almost
                // always a missing GRANT SELECT (see the IMPORTANT note in
                // decree_request_month_seed_schema.sql), not RLS itself,
                // since RLS only filters rows once table-level access is
                // already granted. This used to be swallowed as a silent
                // console.warn indistinguishable from "table not set up
                // yet", which is exactly why a real permission problem
                // could sit invisible for a while — surfaced visibly now.
                console.error('[decree-status-tracking] decree_request_month_seed access denied — likely missing GRANT SELECT (see schema file)', message);
                toast('تعذر قراءة جدول decree_request_month_seed (صلاحيات الوصول) — راجع GRANT SELECT فى ملف SQL', 'error');
            } else {
                // Best-effort: the table only exists once
                // decree_request_month_seed_schema.sql has been run. Until
                // then (or if it's ever dropped) the dashboard just shows
                // the same totals it always did — this never blocks the
                // rest of loadData().
                console.warn('[decree-status-tracking] decree_request_month_seed not available (fine if it hasn\'t been set up yet)', message);
            }
            return [];
        }
    }

    // Shapes seed rows exactly like the view/fallback rows, and — this is
    // the important part — drops any seed row whose request_number has
    // ALREADY shown up for real (in the view or the FINAL_* fallback). That
    // makes the seed table self-cleaning regardless of how big it is: now
    // that it holds the full month rather than just the early-month
    // orphans, this is what keeps the ~2,400 already-tracked requests from
    // being double-counted once merged with the other ~6,700 seed-only
    // ones — the moment any request is picked up by the normal in-app
    // pipeline (a case/attempt gets created for it), its seed row silently
    // stops being counted here — no manual deletion required.
    function buildSeedRows(rawSeedRows, seenRequestNumbers) {
        return (rawSeedRows || [])
            .filter(s => s.request_number != null && !seenRequestNumbers.has(String(s.request_number)))
            .map(s => ({
                case_id: `seed-${s.request_number}`,
                tracking_bucket: bucketFromArabicStatus(s.last_known_status),
                live_status: s.last_known_status || '',
                patient_name: s.patient_name || '',
                national_id: s.national_id || '',
                patient_file_number: '',
                request_number: s.request_number,
                submitted_at: s.request_date,
                admin_letter_response_text: '',
                admin_letter_committee_date: '',
                smc_request_date: s.request_date,
                treatment_plan_text: '',
                decree_number: s.decree_number || '',
                decree_value: s.decree_value ?? null,
                source: 'pre_tracking_seed',
                ...trackedFields(s),
            }));
    }

    function trackedFields(s) {
        if (!s.detail_fetched_at) return {};
        const o = { tracked: true, live_status: s.last_known_status || '', tracking_bucket: s.status_bucket || bucketFromArabicStatus(s.last_known_status),
            treatment_plan_text: s.treatment_plan_text || '', plan_group: s.plan_group, plan_key: s.plan_key, plan_code: s.plan_code, catalog_plan_id: s.catalog_plan_id,
            diagnosis: s.diagnosis, decision_date: s.decision_date, smc_request_date: s.tracker_checked_at };
        if (s.letter_text) { o.admin_letter_response_text = s.letter_text; o.admin_letter_committee_date = s.decision_date || ''; }
        if (s.decree_number) o.decree_number = s.decree_number;
        const value = s.decree_value ?? s.approved_value;        // official decree value first, else the value in SMC's approval text
        if (value !== null && value !== undefined) o.decree_value = value;
        return o;
    }


    // decree_number / decree_value for in-app requests, keyed by SMC request
    // number. Best-effort: if the migration hasn't been applied (columns
    // missing) the module simply shows empty decree columns.
    async function fetchDecreeMap() {
        const url = `${SUPABASE_URL}/rest/v1/decree_request_attempts`
            + `?select=website_request_id,decree_number,decree_value&decree_number=not.is.null&order=id.asc`;
        try {
            const rows = await fetchAllRowsByRange(url);
            const map = new Map();
            rows.forEach(r => { if (r.website_request_id != null) map.set(String(r.website_request_id), r); });
            return map;
        } catch (error) {
            console.warn('[decree-status-tracking] decree numbers/values not available (run decree_number_value_migration.sql)',
                error.response?.data?.message || error.message);
            return new Map();
        }
    }


    // EGRESS FIX: re-opening this tab used to re-download the whole status view,
    // the 15k-row seed table and the decree map every single time. Keep the
    // fetched inputs in memory for 5 minutes; the refresh button (isManualRefresh)
    // always bypasses the cache.
    const DST_CACHE_TTL_MS = 5 * 60 * 1000;
    let _dstInputs = null;

    async function fetchDstInputs() {
        const viewRows = await fetchRows();
        let fallbackRows = [];
        try {
            const seenCaseIds = new Set(viewRows.map(r => Number(r.case_id)));
            const rawFallback = await fetchFallbackFinalRows();
            fallbackRows = await buildFallbackRows(rawFallback, seenCaseIds);
        } catch (fallbackError) {
            console.warn('[decree-status-tracking] fallback fetch for admin_letter/approved/cancelled failed',
                fallbackError.response?.data?.message || fallbackError.message);
        }
        const rawSeedRows = await fetchSeedRows();
        const decreeMap = await fetchDecreeMap();
        try {
            const run = await global.axios.get(`${SUPABASE_URL}/rest/v1/decree_tracker_runs?select=started_at,status&order=id.desc&limit=1`, { headers: getHeaders() });
            lastTrackerRun = run.data[0] || null;
        } catch (e) { lastTrackerRun = null; }
        return { t: Date.now(), viewRows, fallbackRows, rawSeedRows, decreeMap };
    }

    async function loadData(isManualRefresh) {
        const root = document.getElementById('dstResults');
        try {
            if (isManualRefresh || !_dstInputs || (Date.now() - _dstInputs.t) > DST_CACHE_TTL_MS) {
                _dstInputs = await fetchDstInputs();
            }
            const { viewRows, fallbackRows, rawSeedRows, decreeMap } = _dstInputs;
            const seenRequestNumbers = new Set(
                viewRows.concat(fallbackRows).map(r => r.request_number).filter(n => n != null).map(String)
            );
            const seedRows = buildSeedRows(rawSeedRows, seenRequestNumbers);
            const withDecree = (r) => {
                if (r.decree_number) return r;
                const d = decreeMap.get(String(r.request_number));
                if (d) { r.decree_number = d.decree_number; r.decree_value = d.decree_value; }
                return r;
            };
            const registry = new Map(rawSeedRows.map(x => [String(x.request_number), x]));
            const overlay = r => { const x = registry.get(String(r.request_number)); return x && !String(r.case_id).startsWith('seed-') ? Object.assign({}, r, trackedFields(x)) : r; };
            allRows = viewRows.concat(fallbackRows, seedRows)
                .map(overlay)
                .map(withDecree)
                .sort((a, b) => new Date(b.submitted_at || 0) - new Date(a.submitted_at || 0));
            console.log(
                `[decree-status-tracking] in-app rows: ${viewRows.length + fallbackRows.length} `
                + `(view ${viewRows.length} + fallback ${fallbackRows.length}), `
                + `seed rows fetched: ${rawSeedRows.length}, kept after dedup: ${seedRows.length}, total: ${allRows.length}`
            );
            dataLoaded = true;
            renderAll();
            // a comparison already on screen should reflect the refreshed data
            if (lastCompare) api.runCompare();
            if (isManualRefresh) toast('تم تحديث البيانات', 'success');
        } catch (error) {
            const message = error.response?.data?.message || error.message || 'خطأ غير معروف';
            if (root) {
                root.innerHTML = `<div style="padding:16px; border-radius:8px; background:#fef3c7; color:#92400e;">
                    لم يتم تحميل بيانات المتابعة. تأكد من تشغيل SQL الخاص بالعرض decree_smc_status_tracking. ${escapeHtml(message)}
                </div>`;
            }
            console.error('[decree-status-tracking] load failed:', error);
        }
    }

    global.loadDecreeStatusTracking = async function () {
        // Access gate — same idea as the prescribing dashboard's owner lock,
        // but driven by per-user grants (owner always passes).
        if (global.AccessControl) {
            if (!global.AccessControl.guard(SECTION_ID, MODULE_ID, 'متابعة حالة الطلبات (SMC)')) return;
        } else if (!hasModuleAccess()) {
            if (typeof global.renderOwnerLockedNotice === 'function') global.renderOwnerLockedNotice(SECTION_ID, 'متابعة حالة الطلبات (SMC)');
            return;
        }
        const section = renderShell();
        if (!section) return;
        section.classList.remove('hidden');
        activeBucket = 'pending';
        subStatusFilter = 'all';
        period = 'month';              // default: current month
        customFrom = null;
        customTo = null;
        compareMode = false;
        lastCompare = null;
        const subSel = document.getElementById('dstSubStatus');
        if (subSel) { subSel.style.display = ''; subSel.value = 'all'; }   // pending is the default tab
        syncPeriodControls();
        renderTabs();
        renderDashboard();
        renderActiveTab();             // shows "loading" until data arrives
        await loadData(false);
    };

    console.log('✅ Decree status tracking module loaded (v4 — independent tracker + plan groups)');
})(window);