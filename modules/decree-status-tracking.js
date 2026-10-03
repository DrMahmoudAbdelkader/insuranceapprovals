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
(function (global) {
    'use strict';

    const SUPABASE_URL = 'https://qayhkvtgkflxvlhstiuz.supabase.co';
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
        { key: 'pending', label: 'قيد المراجعة', badgeClass: 'dst-badge-pending', icon: '⏳', accent: '#f59e0b' },
        { key: 'approved', label: 'معتمد (قرار نهائى)', badgeClass: 'dst-badge-approved', icon: '✅', accent: '#16a34a' },
        { key: 'admin_letter', label: 'خطاب إدارى', badgeClass: 'dst-badge-admin', icon: '📄', accent: '#dc2626' },
        { key: 'cancelled', label: 'ملغى', badgeClass: 'dst-badge-cancelled', icon: '⛔', accent: '#64748b' },
        { key: 'awaiting_first_sync', label: 'بانتظار أول مزامنة', badgeClass: 'dst-badge-waiting', icon: '🔄', accent: '#4338ca' },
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

    let allRows = [];
    let dataLoaded = false;
    let activeBucket = 'pending';

    // ─── Live counting dashboard: chosen from/to range ──────────────────
    // 'YYYY-MM-DD' strings straight from the <input type="date"> elements,
    // or null when that bound isn't set. Filters against submitted_at
    // (day-level, inclusive on both ends) — see inDateRange() below. This
    // is deliberately separate from activeBucket/search/sub-status: the
    // date range narrows the universe of rows BOTH the dashboard counts
    // and the tab list below draw from, while the tab/search/sub-status
    // controls only decide which slice of that universe is currently shown.
    let dateFrom = null;
    let dateTo = null;

    // Set as soon as the script parses (not after data loads) — loader.js
    // checks this ~2s after all module scripts finish loading to decide
    // whether to create #decreeStatusTrackingSection via ensureSection(),
    // same convention decree-request-entry.js uses for its own READY_FLAG.
    global[READY_FLAG] = true;

    function getHeaders() {
        return global.getHeaders ? global.getHeaders() : {};
    }

    function toast(message, type = 'info') {
        if (typeof global.showToast === 'function') global.showToast(message, type);
        else console[type === 'error' ? 'error' : 'log'](message);
    }

    function escapeHtml(value) {
        return String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;');
    }

    function formatDate(value) {
        if (!value) return '-';
        const d = new Date(value);
        if (Number.isNaN(d.getTime())) return escapeHtml(String(value));
        return d.toLocaleString('ar-EG', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
    }

    function bucketMeta(key) {
        return BUCKETS.find(b => b.key === key) || BUCKETS[0];
    }

    function decreeValueOf(row) {
        if (row.decree_value === null || row.decree_value === undefined || row.decree_value === '') return null;
        const n = Number(row.decree_value);
        return Number.isFinite(n) ? n : null;
    }

    function formatMoney(n) {
        return Number(n).toLocaleString('ar-EG', { maximumFractionDigits: 2 });
    }

    // Day-level, inclusive-both-ends filter against submitted_at. A row with
    // no submitted_at (shouldn't normally happen once it's in this view/
    // fallback, but the fallback's own comments flag edge cases) is dropped
    // by any active range rather than silently included, since "was this
    // submitted between X and Y" can't be answered for it either way.
    function inDateRange(row) {
        if (!dateFrom && !dateTo) return true;
        const raw = row.submitted_at;
        if (!raw) return false;
        const d = new Date(raw);
        if (Number.isNaN(d.getTime())) return false;
        if (dateFrom && d < new Date(`${dateFrom}T00:00:00`)) return false;
        if (dateTo && d > new Date(`${dateTo}T23:59:59.999`)) return false;
        return true;
    }

    // The universe the dashboard counts across ALL buckets at once —
    // independent of which tab is currently active.
    function getDateFilteredRows() {
        return allRows.filter(inDateRange);
    }

    function ensureStyles() {
        if (document.getElementById('dst-styles')) return;
        const style = document.createElement('style');
        style.id = 'dst-styles';
        style.textContent = `
            #${SECTION_ID} .dst-tabs { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 16px; }
            #${SECTION_ID} .dst-tab { padding: 8px 16px; border-radius: 999px; border: 1px solid #e2e8f0; background: #fff; cursor: pointer; font-size: 14px; font-weight: 600; color: #475569; }
            #${SECTION_ID} .dst-tab.active { background: #0f172a; color: #fff; border-color: #0f172a; }
            #${SECTION_ID} .dst-tab .dst-count { opacity: .7; margin-inline-start: 4px; }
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
            #${SECTION_ID} .dst-dashboard { margin-bottom: 22px; padding: 20px; border-radius: 16px; background: linear-gradient(180deg, #ffffff 0%, #f8fafc 100%); border: 1px solid #e2e8f0; box-shadow: 0 1px 3px rgba(15,23,42,.04); }
            #${SECTION_ID} .dst-dashboard-header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 16px; }
            #${SECTION_ID} .dst-dashboard-title { margin: 0; font-size: 17px; font-weight: 800; color: #0f172a; display: flex; align-items: center; gap: 8px; }
            #${SECTION_ID} .dst-dashboard-title::before { content: '📊'; font-size: 18px; }
            #${SECTION_ID} .dst-date-range { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; font-size: 13px; color: #475569; background: #fff; padding: 6px 10px; border-radius: 999px; border: 1px solid #e2e8f0; }
            #${SECTION_ID} .dst-date-range label { display: flex; align-items: center; gap: 4px; }
            #${SECTION_ID} .dst-date-range input[type="date"] { padding: 5px 8px; border: 1px solid #e2e8f0; border-radius: 6px; font-size: 13px; background: #f8fafc; }
            #${SECTION_ID} .dst-date-range input[type="date"]:focus { outline: 2px solid #0f172a22; border-color: #0f172a; }
            #${SECTION_ID} .dst-date-clear-btn { padding: 5px 14px; border-radius: 999px; border: none; background: #0f172a; color: #fff; cursor: pointer; font-size: 12px; font-weight: 700; transition: opacity .15s ease; }
            #${SECTION_ID} .dst-date-clear-btn:hover { opacity: .8; }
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
            #${SECTION_ID} .dst-substat-row { padding: 8px 12px; background: #fff; border: 1px solid #eef2f7; border-radius: 10px; font-size: 12px; color: #475569; transition: border-color .15s ease; }
            #${SECTION_ID} .dst-substat-row:hover { border-color: #cbd5e1; }
            #${SECTION_ID} .dst-substat-row-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 6px; }
            #${SECTION_ID} .dst-substat-count { font-weight: 800; color: #0f172a; }
            #${SECTION_ID} .dst-substat-pct { font-size: 11px; font-weight: 700; color: #94a3b8; }
            #${SECTION_ID} .dst-substat-bar-track { height: 4px; border-radius: 999px; background: #eef2f7; overflow: hidden; }
            #${SECTION_ID} .dst-substat-bar-fill { height: 100%; border-radius: 999px; background: #f59e0b; width: 0%; transition: width .6s cubic-bezier(.16,1,.3,1); }
        `;
        document.head.appendChild(style);
    }

    function renderShell() {
        let section = document.getElementById(SECTION_ID);
        if (!section) {
            console.warn(`#${SECTION_ID} container not found — add it to index.html (see the header comment in decree-status-tracking.js).`);
            return null;
        }
        ensureStyles();
        section.innerHTML = `
            <div class="dst-header" style="margin-bottom: 12px;">
                <h2 style="font-size: 20px; font-weight: 800; margin: 0;">متابعة حالة طلبات القرارات (SMC)</h2>
                <p class="dst-muted" style="margin: 4px 0 0;">يتم تحديث الحالة يومياً تلقائياً حتى الوصول لحالة نهائية (قرار نهائى / خطاب إدارى / إلغاء).</p>
            </div>
            <div class="dst-dashboard" id="dstDashboard">
                <div class="dst-dashboard-header">
                    <h3 class="dst-dashboard-title">لوحة الإحصائيات المباشرة</h3>
                    <div class="dst-date-range">
                        <label>من <input type="date" id="dstDateFrom"></label>
                        <label>إلى <input type="date" id="dstDateTo"></label>
                        <button type="button" class="dst-date-clear-btn" id="dstDateClear">كل الفترات</button>
                        <span id="dstRangeLabel" class="dst-muted"></span>
                    </div>
                </div>
                <div class="dst-stat-cards" id="dstStatCards"></div>
                <div id="dstSubBreakdown"></div>
            </div>
            <div class="dst-tabs" id="dstTabs"></div>
            <div class="dst-toolbar">
                <input type="text" id="dstSearch" placeholder="بحث بالاسم / الرقم القومي / رقم الطلب" style="min-width: 260px;" />
                <select id="dstSubStatus" style="display:none;">
                    <option value="all">كل الحالات الفرعية</option>
                    ${PENDING_SUB_STATUSES.map(s => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join('')}
                </select>
                <span id="dstResultCount" class="dst-muted"></span>
                <button class="dst-export-btn" id="dstExportBtn" type="button">
                    <i class="ri-file-excel-2-line"></i> تصدير Excel
                </button>
                <button class="dst-export-btn" id="dstRefreshBtn" type="button" style="background:#334155;">
                    <i class="ri-refresh-line"></i> تحديث
                </button>
            </div>
            <div id="dstResults"></div>
        `;
        section.querySelector('#dstSearch').addEventListener('input', renderActiveTab);
        section.querySelector('#dstSubStatus').addEventListener('change', renderActiveTab);
        section.querySelector('#dstExportBtn').addEventListener('click', exportActiveTab);
        section.querySelector('#dstRefreshBtn').addEventListener('click', () => loadData(true));
        section.querySelector('#dstDateFrom').addEventListener('change', (e) => {
            dateFrom = e.target.value || null;
            renderDashboard();
            renderActiveTab();
        });
        section.querySelector('#dstDateTo').addEventListener('change', (e) => {
            dateTo = e.target.value || null;
            renderDashboard();
            renderActiveTab();
        });
        section.querySelector('#dstDateClear').addEventListener('click', () => {
            dateFrom = null;
            dateTo = null;
            section.querySelector('#dstDateFrom').value = '';
            section.querySelector('#dstDateTo').value = '';
            renderDashboard();
            renderActiveTab();
        });
        return section;
    }

    function renderTabs() {
        const el = document.getElementById('dstTabs');
        if (!el) return;
        el.innerHTML = BUCKETS.map(b => {
            const count = allRows.filter(r => r.tracking_bucket === b.key).length;
            const active = b.key === activeBucket ? 'active' : '';
            return `<button type="button" class="dst-tab ${active}" data-bucket="${b.key}">
                ${escapeHtml(b.label)} <span class="dst-count">(${count})</span>
            </button>`;
        }).join('');
        el.querySelectorAll('[data-bucket]').forEach(btn => {
            btn.addEventListener('click', () => {
                activeBucket = btn.dataset.bucket;
                renderTabs();
                const subStatusEl = document.getElementById('dstSubStatus');
                if (subStatusEl) subStatusEl.style.display = activeBucket === 'pending' ? '' : 'none';
                renderActiveTab();
            });
        });
    }

    // Percentage of `total`, formatted for display — "—" instead of "0%"
    // when there's nothing to divide by, so an empty period reads as "no
    // data" rather than a misleading 0%.
    function pct(count, total) {
        if (!total) return '—';
        return `${Math.round((count / total) * 100)}%`;
    }

    // Animates a card's number counting up from its previous value to the
    // new one (skips the animation entirely if the user prefers reduced
    // motion). Purely cosmetic — the final DOM state is identical either way.
    function animateCount(el, target) {
        const prefersReduced = global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (prefersReduced || target === 0) { el.textContent = target; return; }
        const start = Number(el.dataset.prevValue || 0);
        const duration = 500;
        const startTime = performance.now();
        function tick(now) {
            const progress = Math.min(1, (now - startTime) / duration);
            const eased = 1 - Math.pow(1 - progress, 3); // ease-out cubic
            el.textContent = Math.round(start + (target - start) * eased);
            if (progress < 1) requestAnimationFrame(tick);
            else el.dataset.prevValue = target;
        }
        requestAnimationFrame(tick);
    }

    // ─── Live counting dashboard ──────────────────────────────────────────
    // Pure re-count over allRows restricted to [dateFrom, dateTo] — no
    // separate query, so it's always exactly consistent with the tabs below
    // it and updates the instant loadData() (auto or manual "تحديث") brings
    // in new rows or the date range changes. Every bucket count is shown
    // alongside its share (%) of the period's total, with an animated
    // progress bar reinforcing the same percentage visually.
    function renderDashboard() {
        const cardsEl = document.getElementById('dstStatCards');
        const subEl = document.getElementById('dstSubBreakdown');
        const rangeLabelEl = document.getElementById('dstRangeLabel');
        if (!cardsEl) return;

        const rows = getDateFilteredRows();
        const total = rows.length;

        if (rangeLabelEl) {
            rangeLabelEl.textContent = (dateFrom || dateTo)
                ? `الفترة: ${dateFrom || 'أول تاريخ'} → ${dateTo || 'الآن'}`
                : 'كل الفترات (لم يتم اختيار مدى تاريخ)';
        }

        const totalCardHtml = `
            <div class="dst-stat-card dst-stat-total">
                <div class="dst-stat-icon">📥</div>
                <div class="dst-stat-top-row"><span class="dst-stat-count" data-count="total">0</span><span class="dst-stat-pct">100%</span></div>
                <div class="dst-stat-label">إجمالي الطلبات المرسلة فى الفترة</div>
            </div>`;

        // One card per bucket this module already tracks (قيد المراجعة /
        // معتمد / خطاب إدارى / ملغى / بانتظار أول مزامنة) — same BUCKETS
        // list the tabs use, so a new bucket added there shows up here too
        // without any change needed in this function. Each card's % share
        // and progress-bar width are both count/total for the chosen period.
        const bucketCardsHtml = BUCKETS.map(b => {
            const count = rows.filter(r => r.tracking_bucket === b.key).length;
            const share = total ? Math.round((count / total) * 100) : 0;
            const active = b.key === activeBucket ? 'active' : '';
            return `
            <div class="dst-stat-card ${active}" style="--dst-accent:${b.accent}" data-bucket-jump="${b.key}" title="عرض هذه الحالة فى القائمة أدناه">
                <div class="dst-stat-icon">${b.icon}</div>
                <div class="dst-stat-top-row"><span class="dst-stat-count" data-count="${b.key}">0</span><span class="dst-stat-pct">${pct(count, total)}</span></div>
                <div class="dst-stat-label">${escapeHtml(b.label)}</div>
                <div class="dst-stat-bar-track"><div class="dst-stat-bar-fill" data-bar="${b.key}" style="width:0%"></div></div>
            </div>`;
        }).join('');

        // Total value of the issued decrees listed for the period: the sum of
        // decree_value over the approved rows in range. Rows whose value
        // hasn't been fetched yet are excluded from the sum and counted in
        // the sub-line so a partial total is never mistaken for a full one.
        const approvedRows = rows.filter(r => r.tracking_bucket === 'approved');
        const valuedRows = approvedRows.filter(r => decreeValueOf(r) !== null);
        const totalValue = valuedRows.reduce((sum, r) => sum + decreeValueOf(r), 0);
        const valueCardHtml = `
            <div class="dst-stat-card dst-stat-value" style="--dst-accent:#0d9488" data-bucket-jump="approved" title="عرض القرارات المعتمدة فى القائمة أدناه">
                <div class="dst-stat-icon">💰</div>
                <div class="dst-stat-top-row"><span class="dst-stat-count">${escapeHtml(formatMoney(totalValue))}</span></div>
                <div class="dst-stat-label">إجمالي قيمة القرارات الصادرة</div>
                <div class="dst-stat-sub">تم احتساب ${valuedRows.length} من ${approvedRows.length} قرار معتمد</div>
            </div>`;

        cardsEl.innerHTML = totalCardHtml + bucketCardsHtml + valueCardHtml;

        // Animate the counts in, then snap the bar widths to their real
        // percentage right after (CSS transition handles the fill motion).
        animateCount(cardsEl.querySelector('[data-count="total"]'), total);
        BUCKETS.forEach(b => {
            const count = rows.filter(r => r.tracking_bucket === b.key).length;
            const share = total ? Math.round((count / total) * 100) : 0;
            animateCount(cardsEl.querySelector(`[data-count="${b.key}"]`), count);
            requestAnimationFrame(() => {
                const bar = cardsEl.querySelector(`[data-bar="${b.key}"]`);
                if (bar) bar.style.width = `${share}%`;
            });
        });

        cardsEl.querySelectorAll('[data-bucket-jump]').forEach(card => {
            card.addEventListener('click', () => {
                activeBucket = card.dataset.bucketJump;
                renderTabs();
                renderDashboard();
                const subStatusEl = document.getElementById('dstSubStatus');
                if (subStatusEl) subStatusEl.style.display = activeBucket === 'pending' ? '' : 'none';
                renderActiveTab();
            });
        });

        // Sub-status breakdown for "قيد المراجعة" — the exact set of SMC
        // statuses the daily GitHub Action (decree_status_and_letters_sync.py)
        // recognizes as still-open (see PENDING_SUB_STATUSES up top, kept
        // identical to that script's own list on purpose). Anything the sync
        // script reports that ISN'T in that list yet still gets counted here
        // under "حالة أخرى غير معروفة" instead of silently disappearing —
        // that's your signal the script started throwing a new status this
        // dashboard (and the sub-status filter dropdown) hasn't been taught
        // about yet. Percentages here are each sub-status's share of the
        // PENDING bucket (not the grand total), since that's the meaningful
        // comparison — "of everything still under review, how much is at
        // each stage".
        const pendingRows = rows.filter(r => r.tracking_bucket === 'pending');
        const pendingTotal = pendingRows.length;
        const knownCounts = PENDING_SUB_STATUSES.map(label => ({
            label,
            count: pendingRows.filter(r => r.live_status === label).length,
        }));
        const knownTotal = knownCounts.reduce((sum, s) => sum + s.count, 0);
        const otherCount = pendingTotal - knownTotal;
        const rowsHtml = knownCounts
            .concat(otherCount > 0 ? [{ label: 'حالة أخرى غير معروفة', count: otherCount }] : [])
            .map(s => {
                const share = pendingTotal ? Math.round((s.count / pendingTotal) * 100) : 0;
                return `
                <div class="dst-substat-row">
                    <div class="dst-substat-row-top">
                        <span>${escapeHtml(s.label)}</span>
                        <span><span class="dst-substat-count">${s.count}</span> <span class="dst-substat-pct">(${pct(s.count, pendingTotal)})</span></span>
                    </div>
                    <div class="dst-substat-bar-track"><div class="dst-substat-bar-fill" style="width:${share}%"></div></div>
                </div>`;
            })
            .join('');

        subEl.innerHTML = pendingRows.length
            ? `<div class="dst-substat-title">تفصيل "${escapeHtml(bucketMeta('pending').label)}" حسب الحالة الفرعية (كما يحددها سكربت المزامنة اليومى) — النسب من إجمالي "قيد المراجعة"</div>
               <div class="dst-substat-grid">${rowsHtml}</div>`
            : '<div class="dst-muted" style="margin-top:8px;">لا توجد طلبات قيد المراجعة فى هذه الفترة</div>';
    }

    function getFilteredRows() {
        const section = document.getElementById(SECTION_ID);
        const query = (section?.querySelector('#dstSearch')?.value || '').trim().toLowerCase();
        const subStatus = section?.querySelector('#dstSubStatus')?.value || 'all';
        return allRows.filter(r => {
            if (!inDateRange(r)) return false;
            if (r.tracking_bucket !== activeBucket) return false;
            if (activeBucket === 'pending' && subStatus !== 'all' && r.live_status !== subStatus) return false;
            if (!query) return true;
            const haystack = [r.patient_name, r.national_id, r.patient_file_number, r.request_number, r.live_status, r.decree_number]
                .filter(Boolean).join(' ').toLowerCase();
            return haystack.includes(query);
        });
    }

    function rowHtml(r) {
        const meta = bucketMeta(r.tracking_bucket);
        const badge = `<span class="dst-badge ${meta.badgeClass}">${escapeHtml(r.live_status || meta.label)}</span>`;
        let extraCol = '<td class="dst-muted">-</td>';
        if (r.tracking_bucket === 'admin_letter') {
            const respId = `dst-resp-${r.case_id}`;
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
            decreeCols = `<td class="font-mono">${r.decree_number ? escapeHtml(r.decree_number) : '<span class="dst-muted">بانتظار الاستخراج</span>'}</td>
                <td class="font-mono">${v !== null ? escapeHtml(formatMoney(v)) : '<span class="dst-muted">-</span>'}</td>`;
        }
        const seedTag = r.source === 'pre_tracking_seed'
            ? ' <span class="dst-seed-tag" title="مستورد من قائمة بداية الشهر، قبل بدء التتبع الآلي — يُستبعد تلقائياً بمجرد ظهوره فى التتبع الحقيقى">قبل التتبع الآلي</span>'
            : '';
        return `<tr>
            <td><strong>${escapeHtml(r.patient_name || '-')}</strong>${seedTag}<div class="dst-muted">ملف ${escapeHtml(r.patient_file_number || '-')}</div></td>
            <td class="font-mono">${escapeHtml(r.national_id || '-')}</td>
            <td class="font-mono">${escapeHtml(r.request_number || '-')}</td>
            <td>${escapeHtml(formatDate(r.submitted_at))}</td>
            <td>${badge}</td>
            ${extraCol}
            ${decreeCols}
        </tr>`;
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
        if (countEl) countEl.textContent = `${rows.length} طلب`;
        if (!rows.length) {
            root.innerHTML = '<div class="dst-muted" style="text-align:center; padding: 40px 0;">لا توجد طلبات في هذا القسم حالياً</div>';
            return;
        }
        const meta = bucketMeta(activeBucket);
        const extraHeader = activeBucket === 'admin_letter'
            ? 'تاريخ اللجنة / نص الخطاب'
            : (activeBucket === 'approved' ? 'تاريخ آخر تحديث من الموقع' : '-');
        root.innerHTML = `<table class="dst-table"><thead><tr>
            <th>المريض</th><th>الرقم القومي</th><th>رقم الطلب</th><th>تاريخ الإرسال</th><th>الحالة (${escapeHtml(meta.label)})</th><th>${escapeHtml(extraHeader)}</th>${activeBucket === 'approved' ? '<th>رقم القرار</th><th>قيمة القرار</th>' : ''}
        </tr></thead><tbody>${rows.map(rowHtml).join('')}</tbody></table>`;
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

    function exportActiveTab() {
        const rows = getFilteredRows();
        if (!rows.length) return toast('لا توجد بيانات لتصديرها', 'error');
        if (!global.XLSX) return toast('مكتبة Excel غير متاحة', 'error');
        const meta = bucketMeta(activeBucket);
        const exportRows = rows.map(r => ({
            'اسم المريض': r.patient_name || '',
            'رقم الملف': r.patient_file_number || '',
            'الرقم القومي': r.national_id || '',
            'رقم الطلب': r.request_number || '',
            'تاريخ الإرسال': r.submitted_at || '',
            'الحالة': r.live_status || meta.label,
            'تاريخ لجنة القرار (خطاب إدارى)': r.admin_letter_committee_date || '',
            'نص الخطاب الإدارى': r.admin_letter_response_text || '',
            'تاريخ آخر تحديث من الموقع': r.smc_request_date || '',
            'خطة العلاج': r.treatment_plan_text || '',
            'رقم القرار': r.decree_number || '',
            'قيمة القرار': decreeValueOf(r) ?? '',
        }));
        const ws = global.XLSX.utils.json_to_sheet(exportRows);
        const wb = global.XLSX.utils.book_new();
        global.XLSX.utils.book_append_sheet(wb, ws, meta.label.slice(0, 30));
        global.XLSX.writeFile(wb, `decree_smc_status_${meta.key}_${new Date().toISOString().slice(0, 10)}.xlsx`);
    }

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
        const chunk = 1000; // comfortably under any typical Supabase max-rows setting
        let offset = 0;
        let all = [];
        let total = null;
        for (;;) {
            const res = await global.axios.get(url, {
                headers: {
                    ...getHeaders(),
                    Range: `${offset}-${offset + chunk - 1}`,
                    Prefer: 'count=exact',
                },
            });
            const page = res.data || [];
            all = all.concat(page);
            const contentRange = res.headers && (res.headers['content-range'] || res.headers['Content-Range']);
            if (contentRange) {
                const totalStr = contentRange.split('/')[1];
                total = totalStr && totalStr !== '*' ? parseInt(totalStr, 10) : total;
            }
            offset += chunk;
            if (page.length < chunk) break; // a genuinely short page: no more rows
            if (total != null && offset >= total) break; // reached the REAL total per Content-Range
            if (all.length > 200000) {
                // Sanity backstop only — real data here is in the thousands,
                // never hundreds of thousands. Prevents a runaway loop if
                // Content-Range is ever malformed AND every page happens to
                // come back full.
                console.warn(`[decree-status-tracking] fetchAllRowsByRange: stopped at ${all.length} rows as a safety backstop for`, url);
                break;
            }
        }
        return all;
    }

    async function fetchRows() {
        const url = `${SUPABASE_URL}/rest/v1/${VIEW_NAME}?select=*&order=submitted_at.desc`;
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
        const url = `${SUPABASE_URL}/rest/v1/${SEED_TABLE}?select=*&order=request_date.desc`;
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
            }));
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

    async function loadData(isManualRefresh) {
        const root = document.getElementById('dstResults');
        try {
            const viewRows = await fetchRows();
            let fallbackRows = [];
            try {
                const seenCaseIds = new Set(viewRows.map(r => Number(r.case_id)));
                const rawFallback = await fetchFallbackFinalRows();
                fallbackRows = await buildFallbackRows(rawFallback, seenCaseIds);
            } catch (fallbackError) {
                // Best-effort: if the fallback query itself fails (e.g. RLS,
                // or the patients/decree_request_attempts embed rejected for
                // some reason) the view's own rows still render as before —
                // this only ever adds coverage, never removes it.
                console.warn('[decree-status-tracking] fallback fetch for admin_letter/approved/cancelled failed',
                    fallbackError.response?.data?.message || fallbackError.message);
            }
            // Real, already-tracked request_numbers from BOTH sources above —
            // this is what buildSeedRows() checks each pre-tracking seed row
            // against so nothing ever gets counted twice (see its comment).
            const seenRequestNumbers = new Set(
                viewRows.concat(fallbackRows)
                    .map(r => r.request_number)
                    .filter(n => n != null)
                    .map(String)
            );
            const rawSeedRows = await fetchSeedRows();
            const seedRows = buildSeedRows(rawSeedRows, seenRequestNumbers);
            const decreeMap = await fetchDecreeMap();
            const withDecree = (r) => {
                if (r.decree_number) return r;
                const d = decreeMap.get(String(r.request_number));
                if (d) { r.decree_number = d.decree_number; r.decree_value = d.decree_value; }
                return r;
            };
            allRows = viewRows.concat(fallbackRows, seedRows)
                .map(withDecree)
                .sort((a, b) => new Date(b.submitted_at || 0) - new Date(a.submitted_at || 0));
            console.log(
                `[decree-status-tracking] in-app rows: ${viewRows.length + fallbackRows.length} `
                + `(view ${viewRows.length} + fallback ${fallbackRows.length}), `
                + `seed rows fetched: ${rawSeedRows.length}, seed rows kept after dedup: ${seedRows.length} `
                + `(${rawSeedRows.length - seedRows.length} dropped as already-tracked duplicates), `
                + `total: ${allRows.length}`
            );
            dataLoaded = true;
            renderTabs();
            renderActiveTab();
            renderDashboard();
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
        const section = renderShell();
        if (!section) return;
        section.classList.remove('hidden');
        activeBucket = 'pending';
        dateFrom = null;
        dateTo = null;
        await loadData(false);
    };

    console.log('✅ Decree status tracking module loaded');
})(window);