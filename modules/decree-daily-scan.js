/**
 * Decree Daily Scan Module
 *
 * Two independent actions on one page:
 *   1. "تشغيل الفحص الآن" -- triggers the trigger-daily-scan Edge
 *      Function, which inserts a row into decree_daily_scan_runs and
 *      fires workflow_dispatch on decree-value-left-daily-scan.yml.
 *      Polls decree_daily_scan_runs until 'done'/'error', then fetches
 *      decree_value_left_daily_scan for the run's resolved scan_date.
 *   2. "عرض نتائج محفوظة" -- skips triggering entirely and just reads
 *      decree_value_left_daily_scan directly for whatever date is
 *      typed in (defaults to tomorrow) -- useful for checking the
 *      nightly cron's own results without waiting through another
 *      multi-minute scrape.
 *
 * Once a result set is loaded, sorting and category filtering are
 * applied CLIENT-SIDE against the last-fetched rows (see `lastRows`)
 * -- no re-fetch needed to change how the same data is viewed.
 *
 * REVISION -- structure & correctness pass:
 *   - Rows are now ALWAYS grouped by patient first (a patient's
 *     decrees never get split apart by a sort) -- the "الترتيب حسب"
 *     dropdown only decides which patient-group shows first and how
 *     that patient's own rows order within their group. See
 *     groupByPatient() / SORT_DEFS / applySortAndFilterAndRender().
 *   - CATEGORY_BADGES now covers every service_type_Catalog value
 *     actually in the catalog sheet (medication / scan / surgery /
 *     intervention / pathology / laboratory / icu), matching the
 *     backend fix in decree_category.py that reads that column
 *     per-row instead of assuming every catalog row is 'medication'.
 *   - A patient can have up to 2 currently-open decree requests at
 *     once (the site's own limit) -- these now render as a small
 *     block once per patient (see pendingRequestsBlockHtml()), reading
 *     the new `pending_requests` array the backend now sends, and
 *     falling back to the old single pending_request_* scalar fields
 *     if an older backend hasn't been redeployed yet.
 *   - Added an Excel export of whatever is currently sorted/filtered
 *     on screen (see ddsExportExcel()).
 *
 * REVISION 3 (2026-09-21) -- synced with the backend flag-logic fix
 * (patient_decree_value.evaluate_attention + the 3 new columns on
 * decree_value_left_daily_scan):
 *   - The final-assessment cell now shows WHY a row needs follow-up,
 *     from `attention_reason` / `attention_detail`: value below one
 *     dose, expired (value still covers a dose), both, or a data gap.
 *     Rows scanned BEFORE the backend update have no attention_reason
 *     and keep rendering exactly as before (see attentionBadgeHtml()).
 *   - Expiry cell shows a red "منتهي منذ N يوم" chip from
 *     `days_since_expiry` (new rows only).
 *   - Summary bar splits the flagged count by reason.
 *   - New sort option "سبب المتابعة".
 *   - The English-name column is now labelled "Medicinal Name" (screen
 *     and Excel) instead of "الاسم التجاري"; "الاسم المختصر" unchanged.
 *   - Excel export appends "سبب المتابعة", "تفاصيل سبب المتابعة" and
 *     "أيام منذ الانتهاء" at the END so existing column positions
 *     don't shift.
 */

(function () {
    console.log('🔧 Decree Daily Scan Module loading...');

    window.decreeDailyScanReady = false;

    const SUPABASE_URL = 'https://rwvxhoubyztyeeyhamrn.supabase.co';
    const POLL_INTERVAL_MS = 3000;
    const POLL_TIMEOUT_MS = 20 * 60 * 1000; // a full-queue scan can take a while
    const XLSX_CDN_URL = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';

    let pollTimer = null;
    let pollDeadline = 0;

    // The full row set from the last successful load -- sort/filter
    // controls re-render FROM this, they never trigger a re-fetch.
    let lastRows = [];
    // Which categories are checked in the filter UI. null = "no filter
    // built yet" (show everything, same as an all-checked state) --
    // distinct from an empty Set, which would mean "hide everything".
    let categoryFilterSet = null;
    // Whether the "يحتاج متابعة فقط" quick toggle is on.
    let attentionOnly = false;
    // The exact patient-grouped, sorted, filtered view currently on
    // screen -- kept around so "تصدير إلى إكسل" exports precisely
    // what the user is looking at, not the raw unsorted fetch.
    let lastGroupEntries = [];

    function escapeHtml(text) {
        if (text === null || text === undefined) return '';
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }

    function fmtMoney(v) {
        if (v === null || v === undefined) return '—';
        return Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }

    function fmtDate(v) {
        return v || '—';
    }

    function fmtMultiline(v) {
        // Treatment-plan / request-description text can be multi-line
        // (see request_status_sync.py's get_treatment_plan()) -- keep
        // the line breaks visible instead of collapsing them.
        if (!v) return '—';
        return escapeHtml(v).replace(/\n/g, '<br>');
    }

    function tomorrowIso() {
        const d = new Date();
        d.setDate(d.getDate() + 1);
        return d.toISOString().slice(0, 10);
    }

    const REGIMEN_BADGES = {
        current:         { label: 'الحالي',      css: 'bg-green-100 text-green-800' },
        previous_cycle:  { label: 'دورة سابقة',   css: 'bg-amber-100 text-amber-800' },
        superseded:      { label: 'تم استبداله',  css: 'bg-gray-200 text-gray-700' },
        superseded_by_protocol_shift: { label: 'تم تغيير البروتوكول', css: 'bg-orange-100 text-orange-800' },
        unmapped:        { label: 'غير مصنف بعد', css: 'bg-red-100 text-red-800' },
    };

    function regimenBadgeHtml(status) {
        const b = REGIMEN_BADGES[status] || { label: status || '—', css: 'bg-gray-100 text-gray-600' };
        return `<span class="px-2 py-1 rounded-full text-xs font-medium ${b.css}">${escapeHtml(b.label)}</span>`;
    }

    // attention_reason values written by patient_decree_value.evaluate_attention().
    // `flag: true` reasons are the ones with needs_attention = true.
    const ATTENTION_REASONS = {
        insufficient_value:       { label: '⚠ الرصيد أقل من قيمة الجرعة',        css: 'bg-red-100 text-red-800',       flag: true },
        expired_and_insufficient: { label: '⚠ منتهي + الرصيد أقل من الجرعة',     css: 'bg-red-100 text-red-800',       flag: true },
        expired:                  { label: '⏰ قرار منتهي — الرصيد يكفي جرعة',    css: 'bg-orange-100 text-orange-800', flag: true },
        value_unknown:            { label: '؟ تعذر حساب الرصيد',                  css: 'bg-gray-200 text-gray-800',     flag: true },
        no_cutoff_value:          { label: '؟ لا توجد قيمة جرعة بالكتالوج',       css: 'bg-gray-200 text-gray-800',     flag: true },
        unmapped:                 { label: '؟ قرار غير مصنف بالكتالوج',           css: 'bg-red-100 text-red-800',       flag: true },
        no_decree:                { label: '⚠ لا يوجد قرار',                       css: 'bg-red-100 text-red-800',       flag: true },
        ok:                      { label: '✓ جاهز',                               css: 'bg-green-100 text-green-800' },
        non_current:              { label: 'قرار سابق / مستبدل',                   css: 'bg-gray-100 text-gray-600' },
        exempt_supportive:        { label: '✓ علاج تدعيمي — بلا فحص مالي',         css: 'bg-green-50 text-green-700' },
        exempt_out_of_scope:      { label: '✓ خارج نطاق المراجعة المالية',         css: 'bg-green-50 text-green-700' },
        exempt_non_medication:    { label: '✓ ليس بروتوكولًا دوائيًا — بلا فحص مالي', css: 'bg-green-50 text-green-700' },
        exempt_zero_cutoff:       { label: '✓ بلا حد أدنى للجرعة',                 css: 'bg-green-50 text-green-700' },
    };
    // Order used by the "سبب المتابعة" sort: real value gaps first, then
    // expiry-only, then data gaps; anything not flagged sorts last.
    const ATTENTION_REASON_ORDER = {
        insufficient_value: 0, expired_and_insufficient: 1, expired: 2,
        value_unknown: 3, no_cutoff_value: 4, unmapped: 5, no_decree: 6,
    };

    // decree_category.py's categorize_decree() now reads the catalog's
    // OWN service_type_Catalog column per row (falling back to
    // 'medication' only when that column is blank) instead of
    // assuming every catalog row is a medication -- so this list
    // covers every value actually seen in the sheet today. Add a line
    // here (and a matching alias in decree_category.py's
    // CATALOG_CATEGORY_ALIASES) any time you introduce a new
    // service_type_Catalog value; anything not listed here still
    // renders with a neutral grey badge showing its literal text
    // instead of being hidden.
    const CATEGORY_BADGES = {
        medication:    { label: 'بروتوكول علاجي دوائي',  css: 'bg-indigo-100 text-indigo-800' },
        scan:          { label: 'أشعة ',  css: 'bg-blue-100 text-blue-800' },
        surgery:       { label: 'جراحة',         css: 'bg-purple-100 text-purple-800' },
        intervention:  { label: 'Intervention',    css: 'bg-teal-100 text-teal-800' },
        pathology:     { label: 'باثولوجي',      css: 'bg-pink-100 text-pink-800' },
        laboratory:    { label: 'معمل / تحاليل', css: 'bg-cyan-100 text-cyan-800' },
        icu:           { label: 'رعاية مركزة',   css: 'bg-rose-100 text-rose-800' },
        radiotherapy:  { label: 'علاج إشعاعي',   css: 'bg-orange-100 text-orange-800' },
    };
    const UNCATEGORIZED_KEY = '__uncategorized__';

    function categoryBadgeHtml(category) {
        if (!category) {
            return '<span class="px-2 py-1 rounded-full text-xs font-medium bg-gray-100 text-gray-500">غير مصنف</span>';
        }
        const b = CATEGORY_BADGES[category] || { label: category, css: 'bg-gray-100 text-gray-600' };
        return `<span class="px-2 py-1 rounded-full text-xs font-medium ${b.css}">${escapeHtml(b.label)}</span>`;
    }

    function categoryLabel(category) {
        if (!category) return 'غير مصنف';
        return CATEGORY_BADGES[category]?.label || category;
    }

    function attentionBadgeHtml(row) {
        if (row.decree_number === '') {
            return '<span class="px-2 py-1 rounded-full text-xs font-medium bg-red-100 text-red-800">لا يوجد قرار</span>';
        }
        // REVISION 3: rows written by the updated backend carry the reason.
        if (row.attention_reason) {
            const known = ATTENTION_REASONS[row.attention_reason];
            const reason = known || {
                label: row.attention_reason,
                css: row.needs_attention ? 'bg-amber-100 text-amber-800' : 'bg-gray-100 text-gray-600',
            };
            const pendingChip = (row.needs_attention && row.has_pending_request)
                ? '<span class="px-2 py-0.5 rounded-full text-xs font-medium bg-amber-100 text-amber-800">يوجد طلب مسجل</span>'
                : '';
            const detail = (row.needs_attention && row.attention_detail)
                ? `<div class="text-xs text-gray-600">${escapeHtml(row.attention_detail)}</div>`
                : '';
            return `<div class="flex flex-col items-start gap-1">
                <span class="px-2 py-1 rounded-full text-xs font-medium ${reason.css}">${escapeHtml(reason.label)}</span>
                ${pendingChip}${detail}
            </div>`;
        }
        // Legacy rows (scanned before the backend update): unchanged.
        if (!row.needs_attention) {
            return '<span class="px-2 py-1 rounded-full text-xs font-medium bg-green-100 text-green-800">✓ جاهز</span>';
        }
        if (row.has_pending_request) {
            return '<span class="px-2 py-1 rounded-full text-xs font-medium bg-amber-100 text-amber-800">يحتاج متابعة — يوجد طلب مسجل</span>';
        }
        return '<span class="px-2 py-1 rounded-full text-xs font-medium bg-red-100 text-red-800">⚠ لا يوجد رصيد كافي بالقرار للصرف برجاء البحث يدويا للتأكد</span>';
    }

    // Every status decree_value_left_daily_scan.pending_requests can
    // carry is already an OPEN status (the backend only ever keeps the
    // non-final ones -- see REQUEST_FINAL_STATUSES in
    // queue_value_left_scan.py) -- these colors just distinguish where
    // in the review pipeline each one currently sits, they don't mean
    // "closed" vs "open".
    const REQUEST_STATUS_BADGES = {
        'تم التسجيل':               'bg-slate-100 text-slate-700',
        'توصية مبدئية':             'bg-blue-100 text-blue-700',
        'لجنة طبية':                'bg-purple-100 text-purple-700',
        'توصية مع عرض لجنة':        'bg-purple-100 text-purple-700',
        'محول إلى طبيب آخر':        'bg-cyan-100 text-cyan-700',
        'تم فحصه فى لجنة طبية':     'bg-teal-100 text-teal-700',
        'توصية نهائية':             'bg-amber-100 text-amber-800',
    };

    function requestStatusBadgeHtml(status) {
        const css = REQUEST_STATUS_BADGES[status] || 'bg-gray-100 text-gray-700';
        return `<span class="px-2 py-0.5 rounded-full text-xs font-medium ${css}">${escapeHtml(status || 'غير معروف')}</span>`;
    }

    /* ─── Pending requests (no confirmed cap) ───────────────────────
     * !! BUG FIX (2026-09-12, see decree_requests_inspction_mannually.har) !!
     * This used to assume the site caps a patient at 2 concurrently
     * open requests -- a manual HAR capture on a real patient proved
     * that wrong (4 simultaneously open requests, no submission
     * block). Reads the `pending_requests` array the backend sends
     * (one entry per currently-open request, patient-wide, now
     * uncapped -- see queue_value_left_scan.py REVISION 2). Falls
     * back to the old single pending_request_* scalar fields if the
     * row came from a backend that hasn't been redeployed with that
     * array yet, so this never regresses to blank while the two are
     * rolled out together. */
    function pendingRequestsForRow(row) {
        if (Array.isArray(row.pending_requests)) return row.pending_requests;
        if (row.has_pending_request) {
            return [{
                request_number: row.pending_request_number,
                request_status: row.pending_request_status,
                request_unique_name: row.pending_request_treatment_plan,
                request_original_description: row.pending_request_original_description,
                request_date: null,
            }];
        }
        return [];
    }

    function pendingRequestsBlockHtml(pendingRequests) {
        const list = pendingRequests || [];
        if (!list.length) {
            return '<span class="text-xs text-gray-400">لا يوجد طلب معلق حاليًا</span>';
        }
        // !! BUG FIX (2026-09-12) !! No longer claims a submission
        // block at 2 -- that cap was disproven (see
        // pendingRequestsForRow's comment above). This is now purely
        // informational: just flags that there's more than one open
        // request at once, with no claim about whether a new one can
        // still be filed.
        const capNote = list.length >= 2
            ? `<div class="text-xs text-indigo-700 font-medium mb-1.5 flex items-center gap-1">
                   <span>ℹ</span><span>${list.length} طلبات معلقة حاليًا لهذا المريض</span>
               </div>`
            : '';
        const cards = list.map((req) => `
            <div class="text-xs bg-white border border-gray-200 rounded-lg px-2.5 py-2 min-w-[230px] max-w-xs">
                <div class="flex items-center justify-between gap-2 mb-1">
                    <span class="font-mono font-bold text-gray-800">#${escapeHtml(req.request_number || '—')}</span>
                    ${requestStatusBadgeHtml(req.request_status)}
                </div>
                ${req.request_date ? `<div class="text-gray-400 mb-1">${fmtDate(req.request_date)}</div>` : ''}
                <div class="text-gray-700 leading-snug">${fmtMultiline(req.request_original_description || req.request_unique_name)}</div>
            </div>
        `).join('');
        return `${capNote}<div class="flex gap-2 flex-wrap justify-end">${cards}</div>`;
    }

    /* ─── Admin-letter notices (ADDITIVE — last piece, never a
     * replacement for pendingRequestsBlockHtml above) ────────────────
     * Reads row.admin_letter_notices, written by
     * queue_value_left_scan.fetch_patient_admin_letter_notices() from a
     * LIVE fetch made during that scan itself (SendRequestStatusJson +
     * a fresh _PrintLetters pull per candidate request) -- NOT from
     * decree_admin_letter_details. That table is now only a best-effort
     * write-through target the same function pushes to afterward for
     * any other page that still reads it directly; this scan's own
     * decision never depends on what's sitting in that table. A request
     * only ever lands here once its
     * status IS an admin letter (خطاب ادارى / خطاب إداري) -- which
     * means queue_value_left_scan.REQUEST_FINAL_STATUSES already treats
     * it as CLOSED and it will never appear in pendingRequestsBlockHtml
     * above. This block exists purely to answer "wait, why doesn't this
     * patient have a pending request for something that still needs
     * attention?" -- the likely answer, within the last ~10 days, is
     * "they just got declined/redirected, here's what the letter said". */
    function adminLetterNoticesForRow(row) {
        return Array.isArray(row.admin_letter_notices) ? row.admin_letter_notices : [];
    }

    function adminLetterNoticesBlockHtml(notices) {
        const list = notices || [];
        if (!list.length) return '';
        const cards = list.map((n) => `
            <div class="text-xs bg-white border border-red-200 rounded-lg px-2.5 py-2 min-w-[260px] max-w-sm">
                <div class="flex items-center justify-between gap-2 mb-1">
                    <span class="font-mono font-bold text-gray-800">#${escapeHtml(n.request_number || '—')}</span>
                    <span class="px-2 py-0.5 rounded-full text-xs font-medium bg-red-100 text-red-800">خطاب إداري</span>
                </div>
                ${n.request_date ? `<div class="text-gray-400 mb-1">تاريخ الطلب: ${fmtDate(n.request_date)}${n.committee_date ? ` — تاريخ اللجنة: ${fmtDate(n.committee_date)}` : ''}</div>` : ''}
                ${n.treatment_plan ? `<div class="text-gray-600 mb-1 leading-snug">${fmtMultiline(n.treatment_plan)}</div>` : ''}
                <div class="text-red-700 leading-snug font-medium">${fmtMultiline(n.response_text) || 'لا يوجد نص رد مسجل'}</div>
            </div>
        `).join('');
        return `
            <div class="text-xs text-red-700 font-medium mb-1.5 flex items-center gap-1">
                <span>⚠</span><span>صدر خطاب إداري مؤخرًا — قد يفسر عدم وجود طلب معلق لحالة تحتاج متابعة</span>
            </div>
            <div class="flex gap-2 flex-wrap justify-end">${cards}</div>
        `;
    }

    /* ─── Grouping + sorting ─────────────────────────────────────────
     * Rows are ALWAYS grouped by patient_id first -- a patient's
     * decrees are one contiguous visual block no matter which sort is
     * chosen. Each entry in SORT_DEFS supplies:
     *   groupRank(rowsInGroup)  -> a comparable value (number/string)
     *                              used to order the GROUPS themselves
     *   within(a, b)            -> comparator used to order rows
     *                              INSIDE one patient's group
     * Add an entry here any time you want another "put X group
     * first" view -- nothing else needs to change. */
    const REGIMEN_ORDER = { unmapped: 0, current: 1, previous_cycle: 2, superseded: 3, superseded_by_protocol_shift: 3 };

    function byDecreeNumber(a, b) {
        return (a.decree_number || '').localeCompare(b.decree_number || '');
    }

    function numOrInfinity(v) {
        return (v === null || v === undefined || v === '') ? Infinity : Number(v);
    }

    const SORT_DEFS = {
        default: {
            label: 'الافتراضي (يحتاج متابعة أولًا)',
            groupRank: (rows) => rows.some(r => r.needs_attention) ? 0 : 1,
            within: (a, b) => (a.needs_attention !== b.needs_attention)
                ? (a.needs_attention ? -1 : 1)
                : byDecreeNumber(a, b),
        },
        attention_reason: {
            label: 'سبب المتابعة (رصيد / انتهاء / بيانات ناقصة)',
            groupRank: (rows) => Math.min(...rows.map(r => ATTENTION_REASON_ORDER[r.attention_reason] ?? 9)),
            within: (a, b) => {
                const ao = ATTENTION_REASON_ORDER[a.attention_reason] ?? 9;
                const bo = ATTENTION_REASON_ORDER[b.attention_reason] ?? 9;
                return ao !== bo ? ao - bo : byDecreeNumber(a, b);
            },
        },
        unmapped_first: {
            label: 'غير مصنف بالكتالوج أولًا',
            groupRank: (rows) => rows.some(r => r.regimen_status === 'unmapped') ? 0 : 1,
            within: (a, b) => {
                const au = a.regimen_status === 'unmapped' ? 0 : 1;
                const bu = b.regimen_status === 'unmapped' ? 0 : 1;
                return au !== bu ? au - bu : byDecreeNumber(a, b);
            },
        },
        regimen_status: {
            label: 'حالة الدورة (حالي / سابق / مستبدل / غير مصنف)',
            groupRank: (rows) => Math.min(...rows.map(r => REGIMEN_ORDER[r.regimen_status] ?? 9)),
            within: (a, b) => {
                const ao = REGIMEN_ORDER[a.regimen_status] ?? 9;
                const bo = REGIMEN_ORDER[b.regimen_status] ?? 9;
                return ao !== bo ? ao - bo : byDecreeNumber(a, b);
            },
        },
        no_request_first: {
            label: 'فجوة حقيقية بلا طلب أولًا',
            groupRank: (rows) => rows.some(r => r.needs_attention && !r.has_pending_request) ? 0 : 1,
            within: (a, b) => {
                const ag = (a.needs_attention && !a.has_pending_request) ? 0 : 1;
                const bg = (b.needs_attention && !b.has_pending_request) ? 0 : 1;
                return ag !== bg ? ag - bg : byDecreeNumber(a, b);
            },
        },
        category: {
            label: 'نوع الخدمة (دواء / أشعة / جراحة / تدخل / باثولوجي ...)',
            groupRank: (rows) => rows.map(r => r.category || '\uffff').sort()[0],
            within: (a, b) => {
                const ac = a.category || '\uffff';
                const bc = b.category || '\uffff';
                return ac !== bc ? (ac < bc ? -1 : 1) : byDecreeNumber(a, b);
            },
        },
        real_value_left: {
            label: 'القيمة المتبقية (الأقل أولًا)',
            groupRank: (rows) => Math.min(...rows.map(r => numOrInfinity(r.real_value_left))),
            within: (a, b) => {
                const av = numOrInfinity(a.real_value_left);
                const bv = numOrInfinity(b.real_value_left);
                return av !== bv ? av - bv : byDecreeNumber(a, b);
            },
        },
        expiry_date: {
            label: 'تاريخ الانتهاء (الأقرب أولًا)',
            groupRank: (rows) => rows.map(r => r.decree_expiry_date || '9999-99-99').sort()[0],
            within: (a, b) => {
                const ad = a.decree_expiry_date || '9999-99-99';
                const bd = b.decree_expiry_date || '9999-99-99';
                return ad !== bd ? (ad < bd ? -1 : 1) : byDecreeNumber(a, b);
            },
        },
        pending_requests: {
            label: 'عدد الطلبات المعلقة (الأكثر أولًا)',
            groupRank: (rows) => -pendingRequestsForRow(rows[0]).length,
            within: byDecreeNumber,
        },
        patient_id: {
            label: 'الرقم القومي',
            groupRank: (rows) => rows[0].patient_id,
            within: byDecreeNumber,
        },
        clinic: {
            label: 'العيادة',
            groupRank: (rows) => rows[0].clinic || '',
            within: byDecreeNumber,
        },
    };

    function groupByPatient(rows) {
        const map = new Map();
        for (const r of rows) {
            if (!map.has(r.patient_id)) map.set(r.patient_id, []);
            map.get(r.patient_id).push(r);
        }
        return map;
    }

    /* ─── Section markup ─────────────────────────────────────────── */
    function createDecreeDailyScanSection() {
        const mainContainer = document.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen');
        if (!mainContainer) return false;
        if (document.getElementById('decreeDailyScanSection')) return true;

        const section = document.createElement('div');
        section.id = 'decreeDailyScanSection';
        section.className = 'section hidden';
        section.innerHTML = `
            <div class="bg-white rounded-xl shadow p-6 mb-6">
                <h2 class="text-2xl font-bold mb-6">متابعة حجز المرضي بالداي كير</h2>

                <div class="flex gap-3 items-end mb-4 flex-wrap">
                    <div>
                        <label class="block text-sm font-medium mb-1">التاريخ (اختياري — افتراضيًا الغد)</label>
                        <input type="date" id="ddsDate" class="p-3 border rounded-xl">
                    </div>
                    <button onclick="ddsRunScan()" id="ddsRunBtn"
                            class="bg-indigo-600 text-white px-6 py-3 rounded-xl">
                        <i class="ri-play-circle-line"></i> تشغيل الفحص الآن
                    </button>
                    <button onclick="ddsViewSaved()" id="ddsViewBtn"
                            class="bg-gray-100 text-gray-800 px-6 py-3 rounded-xl border">
                        <i class="ri-eye-line"></i> عرض نتائج محفوظة
                    </button>
                </div>

                <div id="ddsStatus" class="text-sm text-gray-500 mb-4"></div>
                <div id="ddsSummary" class="mb-4"></div>

                <div id="ddsControls" class="hidden flex gap-4 items-end mb-4 flex-wrap border-t pt-4">
                    <div>
                        <label class="block text-sm font-medium mb-1">الترتيب حسب</label>
                        <select id="ddsSortBy" class="p-2 border rounded-xl text-sm">
                            ${Object.entries(SORT_DEFS).map(([val, def]) => `<option value="${val}">${escapeHtml(def.label)}</option>`).join('')}
                        </select>
                    </div>
                    <div>
                        <label class="block text-sm font-medium mb-1">نوع الخدمة</label>
                        <details id="ddsCategoryFilterWrap" class="relative">
                            <summary class="list-none cursor-pointer select-none flex items-center gap-1 text-sm px-3 py-2 border rounded-xl bg-white min-w-[10rem]">
                                <span id="ddsCategoryFilterLabel">كل الأنواع</span>
                                <i class="ri-arrow-down-s-line ms-auto"></i>
                            </summary>
                            <div class="absolute z-20 mt-1 bg-white border rounded-xl shadow-lg p-2 w-64 max-h-72 overflow-y-auto">
                                <label class="flex items-center gap-2 text-sm px-2 py-1.5 rounded-lg hover:bg-gray-50 cursor-pointer border-b mb-1 pb-1.5 font-medium">
                                    <input type="checkbox" id="ddsCatSelectAll" checked onchange="ddsToggleAllCategories(this)">
                                    الكل
                                </label>
                                <div id="ddsCategoryFilter"></div>
                            </div>
                        </details>
                    </div>
                    <div class="flex items-center gap-2 pb-2">
                        <label for="ddsAttentionOnly" class="flex items-center gap-1 text-sm px-2 py-1 border rounded-lg cursor-pointer">
                            <input type="checkbox" id="ddsAttentionOnly" onchange="ddsToggleAttentionOnly(this)">
                            يحتاج متابعة فقط
                        </label>
                    </div>
                    <div class="pb-1 ms-auto">
                        <button onclick="ddsExportExcel()" id="ddsExportBtn"
                                class="bg-green-600 text-white px-4 py-2.5 rounded-xl text-sm">
                            <i class="ri-file-excel-2-line"></i> تصدير إلى إكسل
                        </button>
                    </div>
                </div>

                <div id="ddsResultsWrap" class="overflow-auto max-h-[75vh] border border-gray-200 rounded-xl"></div>
            </div>
        `;
        mainContainer.appendChild(section);
        return true;
    }

    /* ─── Completion alerting ────────────────────────────────────────
     * A scan can take several minutes, and the user is very likely
     * looking at something else in the meantime. The in-page status
     * text alone only helps if they happen to be looking at this tab
     * when it updates, so back it with three independent, best-effort
     * signals that work even when the tab is in the background: a
     * flashing tab title (reverts as soon as the tab regains focus),
     * a short beep (synthesized in-browser, no external asset), and a
     * native OS notification if the user has allowed it. Each is
     * wrapped in its own try/catch so a denial or a browser quirk in
     * one can never block the others or the normal status update. */
    const ORIGINAL_TITLE = document.title;
    let titleFlashTimer = null;

    function requestNotificationPermission() {
        try {
            if (window.Notification && Notification.permission === 'default') {
                Notification.requestPermission();
            }
        } catch (e) { /* notifications are a nice-to-have, never block on this */ }
    }

    function flashTabTitle(text) {
        try {
            if (titleFlashTimer) { clearInterval(titleFlashTimer); titleFlashTimer = null; }
            let on = true;
            document.title = text;
            titleFlashTimer = setInterval(() => {
                document.title = on ? ORIGINAL_TITLE : text;
                on = !on;
            }, 1200);
            const stopFlash = () => {
                if (titleFlashTimer) { clearInterval(titleFlashTimer); titleFlashTimer = null; }
                document.title = ORIGINAL_TITLE;
                document.removeEventListener('visibilitychange', stopFlash);
                window.removeEventListener('focus', stopFlash);
            };
            document.addEventListener('visibilitychange', stopFlash);
            window.addEventListener('focus', stopFlash);
        } catch (e) { /* ignore */ }
    }

    function playCompletionBeep() {
        try {
            const ctx = new (window.AudioContext || window.webkitAudioContext)();
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = 'sine';
            osc.frequency.value = 880;
            gain.gain.setValueAtTime(0.15, ctx.currentTime);
            gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.4);
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.start();
            osc.stop(ctx.currentTime + 0.4);
            osc.onended = () => ctx.close();
        } catch (e) { /* audio isn't critical, ignore failures */ }
    }

    function notifyScanFinished(message, isError) {
        flashTabTitle(isError ? '⚠️ فشل الفحص' : '✅ اكتمل الفحص');
        playCompletionBeep();
        try {
            if (window.Notification && Notification.permission === 'granted') {
                new Notification(isError ? 'فشل فحص القرارات اليومي' : 'اكتمل فحص القرارات اليومي', {
                    body: message,
                });
            }
        } catch (e) { /* ignore */ }
    }

    /* ─── Run a new scan (trigger + poll) ───────────────────────────── */
    async function ddsRunScan() {
        stopPolling();
        requestNotificationPermission(); // must be called from this user gesture to have any chance of being granted
        setStatus('جاري إرسال طلب التشغيل...');
        setSummaryHtml('');
        setControlsVisible(false);
        setResultsHtml('');
        setButtonsDisabled(true);

        const dateVal = (document.getElementById('ddsDate')?.value || '').trim();

        try {
            const headers = window.getHeaders ? window.getHeaders() : {};
            const body = dateVal ? { date: dateVal } : {};
            const resp = await axios.post(
                `${SUPABASE_URL}/functions/v1/trigger-daily-scan`,
                body,
                { headers }
            );
            const requestId = resp.data?.request_id;
            if (!requestId) {
                throw new Error('لم يتم استلام رقم الطلب من الخادم');
            }
            setStatus('جاري فحص حجز المرضى...  ثم استخراج قرارات كل مريض ... قد يستغرق هذا عدة دقائق.');
            pollDeadline = Date.now() + POLL_TIMEOUT_MS;
            startPolling(requestId, pollRun, 3000, 15000);
        } catch (e) {
            console.error('ddsRunScan error:', e);
            setStatus(`تعذر بدء الفحص: ${e.response?.data?.error || e.message}`, true);
            setButtonsDisabled(false);
        }
    }

    async function pollRun(requestId) {
        if (Date.now() > pollDeadline) {
            stopPolling();
            const timeoutMsg = 'انتهت مهلة الانتظار — حاول مرة أخرى أو راجع سجل GitHub Actions.';
            setStatus(timeoutMsg, true);
            notifyScanFinished(timeoutMsg, true);
            setButtonsDisabled(false);
            return;
        }

        const headers = window.getHeaders ? window.getHeaders() : {};
        try {
            const resp = await axios.get(
                `${SUPABASE_URL}/rest/v1/decree_daily_scan_runs?select=status,error_message,scan_date,row_count,flagged_count&id=eq.${requestId}`,
                { headers }
            );
            const run = resp.data?.[0];
            if (!run) return; // not written yet, keep polling
            if (run.status === 'pending') return; // keep polling

            stopPolling();
            setButtonsDisabled(false);

            if (run.status === 'error') {
                const errMsg = `فشل الفحص: ${run.error_message || 'خطأ غير معروف'}`;
                setStatus(errMsg, true);
                notifyScanFinished(errMsg, true);
                return;
            }

            const doneMsg = `اكتمل الفحص ليوم ${run.scan_date} — ${run.row_count ?? '—'} صف، ${run.flagged_count ?? '—'} يحتاج متابعة.`;
            setStatus(doneMsg);
            notifyScanFinished(doneMsg, false);
            await loadResultsForDate(run.scan_date);
        } catch (e) {
            console.error('pollRun error:', e);
            // transient network hiccup -- keep polling
        }
    }

    /* ─── View already-saved results, no triggering ─────────────────── */
    async function ddsViewSaved() {
        stopPolling();
        setButtonsDisabled(true);
        const dateVal = (document.getElementById('ddsDate')?.value || '').trim() || tomorrowIso();
        setStatus(`جاري تحميل النتائج المحفوظة ليوم ${dateVal}...`);
        setSummaryHtml('');
        setControlsVisible(false);
        setResultsHtml('');
        try {
            await loadResultsForDate(dateVal);
        } finally {
            setButtonsDisabled(false);
        }
    }

    async function loadResultsForDate(scanDateIso) {
        const headers = window.getHeaders ? window.getHeaders() : {};
        try {
            const resp = await axios.get(
                `${SUPABASE_URL}/rest/v1/decree_value_left_daily_scan?select=*&scan_date=eq.${scanDateIso}&order=needs_attention.desc,patient_id.asc`,
                { headers }
            );
            const rows = resp.data || [];
            lastRows = rows;
            if (!rows.length) {
                setStatus(`لا توجد نتائج محفوظة ليوم ${scanDateIso} بعد.`);
                setSummaryHtml('');
                setControlsVisible(false);
                setResultsHtml('');
                return;
            }
            const flagged = rows.filter(r => r.needs_attention);
            const trueGaps = flagged.filter(r => !r.has_pending_request);
            const distinctPatients = new Set(rows.map(r => r.patient_id)).size;
            // !! BUG FIX (2026-09-12) !! Was "atCapPatients" / "reached
            // the max of 2" -- that cap was disproven (see
            // pendingRequestsForRow's comment). Purely a count now, no
            // claim about a limit.
            const multiPendingPatients = new Set(
                rows.filter(r => pendingRequestsForRow(r).length >= 2).map(r => r.patient_id)
            ).size;
            // REVISION 3: split the flagged count by reason -- only when the
            // rows come from the updated backend (older rows have no reason).
            const hasReasons = rows.some(r => r.attention_reason);
            const countReasons = (...codes) => flagged.filter(r => codes.includes(r.attention_reason)).length;
            const reasonChipsHtml = hasReasons ? `
                    <div class="px-4 py-2 bg-red-50 rounded-lg border border-red-200">الرصيد أقل من الجرعة: <b>${countReasons('insufficient_value', 'expired_and_insufficient')}</b></div>
                    <div class="px-4 py-2 bg-orange-50 rounded-lg border border-orange-200">منتهي فقط (الرصيد يكفي): <b>${countReasons('expired')}</b></div>
                    <div class="px-4 py-2 bg-gray-50 rounded-lg border">بيانات ناقصة: <b>${countReasons('value_unknown', 'no_cutoff_value', 'unmapped')}</b></div>` : '';
            setStatus(`نتائج يوم ${scanDateIso} — ${rows.length} صف عبر ${distinctPatients} مريض.`);
            setSummaryHtml(`
                <div class="flex gap-4 flex-wrap text-sm">
                    <div class="px-4 py-2 bg-gray-50 rounded-lg border">إجمالي الصفوف: <b>${rows.length}</b></div>
                    <div class="px-4 py-2 bg-blue-50 rounded-lg border border-blue-200">عدد المرضى: <b>${distinctPatients}</b></div>
                    <div class="px-4 py-2 bg-amber-50 rounded-lg border border-amber-200">يحتاج متابعة: <b>${flagged.length}</b></div>
                    <div class="px-4 py-2 bg-red-50 rounded-lg border border-red-200">فجوة حقيقية (بلا طلب): <b>${trueGaps.length}</b></div>
                    <div class="px-4 py-2 bg-purple-50 rounded-lg border border-purple-200">لديهم أكثر من طلب معلق: <b>${multiPendingPatients}</b></div>
                    ${reasonChipsHtml}
                </div>
            `);
            attentionOnly = false;
            const attentionToggle = document.getElementById('ddsAttentionOnly');
            if (attentionToggle) attentionToggle.checked = false;
            buildCategoryFilterUi(rows);
            setControlsVisible(true);
            applySortAndFilterAndRender();
        } catch (e) {
            console.error('loadResultsForDate error:', e);
            setStatus(`تعذر تحميل النتائج: ${e.response?.data?.message || e.message}`, true);
        }
    }

    /* ─── Category filter UI ────────────────────────────────────────
     * Built fresh from whatever categories are actually present in
     * this result set (plus an explicit "غير مصنف" bucket for rows
     * with category = null) -- so it never shows a stale/empty
     * checkbox for a category that doesn't apply to this scan.
     * Rendered as a single dropdown (<details>/<summary>) holding an
     * "الكل" (select-all) row plus one checkbox per category, so the
     * user can pick all, one, or several without a wall of always-
     * visible toggle chips. */
    let allCategoryKeys = [];

    function buildCategoryFilterUi(rows) {
        const present = new Set(rows.map(r => r.category || UNCATEGORIZED_KEY));
        allCategoryKeys = [...present].sort();
        categoryFilterSet = new Set(present); // start with everything checked

        const container = document.getElementById('ddsCategoryFilter');
        if (!container) return;
        container.innerHTML = allCategoryKeys.map(cat => {
            const label = cat === UNCATEGORIZED_KEY ? 'غير مصنف' : categoryLabel(cat);
            const id = `ddsCat_${cat}`;
            return `
                <label for="${id}" class="flex items-center gap-2 text-sm px-2 py-1.5 rounded-lg hover:bg-gray-50 cursor-pointer">
                    <input type="checkbox" id="${id}" data-category="${escapeHtml(cat)}" checked
                           onchange="ddsToggleCategory(this)">
                    ${escapeHtml(label)}
                </label>
            `;
        }).join('');

        const selectAll = document.getElementById('ddsCatSelectAll');
        if (selectAll) {
            selectAll.checked = true;
            selectAll.indeterminate = false;
        }
        updateCategoryFilterSummary();
    }

    function ddsToggleCategory(checkbox) {
        const cat = checkbox.dataset.category;
        if (checkbox.checked) categoryFilterSet.add(cat);
        else categoryFilterSet.delete(cat);

        const selectAll = document.getElementById('ddsCatSelectAll');
        if (selectAll) {
            selectAll.checked = categoryFilterSet.size === allCategoryKeys.length;
            selectAll.indeterminate = categoryFilterSet.size > 0 && categoryFilterSet.size < allCategoryKeys.length;
        }
        updateCategoryFilterSummary();
        applySortAndFilterAndRender();
    }

    function ddsToggleAllCategories(checkbox) {
        categoryFilterSet = checkbox.checked ? new Set(allCategoryKeys) : new Set();
        document.querySelectorAll('#ddsCategoryFilter input[type="checkbox"]').forEach(cb => {
            cb.checked = checkbox.checked;
        });
        checkbox.indeterminate = false;
        updateCategoryFilterSummary();
        applySortAndFilterAndRender();
    }

    /* Keeps the closed-dropdown summary readable at a glance: "كل
     * الأنواع" when everything's selected, "لا يوجد" when nothing is,
     * the actual name(s) for 1-2 picks, or a plain count beyond that. */
    function updateCategoryFilterSummary() {
        const labelEl = document.getElementById('ddsCategoryFilterLabel');
        if (!labelEl) return;
        if (categoryFilterSet.size === 0) {
            labelEl.textContent = 'لا يوجد';
        } else if (categoryFilterSet.size === allCategoryKeys.length) {
            labelEl.textContent = 'كل الأنواع';
        } else if (categoryFilterSet.size <= 2) {
            labelEl.textContent = [...categoryFilterSet]
                .map(cat => cat === UNCATEGORIZED_KEY ? 'غير مصنف' : categoryLabel(cat))
                .join('، ');
        } else {
            labelEl.textContent = `${categoryFilterSet.size} أنواع محددة`;
        }
    }

    function ddsToggleAttentionOnly(checkbox) {
        attentionOnly = !!checkbox.checked;
        applySortAndFilterAndRender();
    }

    function ddsChangeSort() {
        applySortAndFilterAndRender();
    }

    function applySortAndFilterAndRender() {
        const sortKey = document.getElementById('ddsSortBy')?.value || 'default';
        const def = SORT_DEFS[sortKey] || SORT_DEFS.default;

        let rows = lastRows;
        if (categoryFilterSet) {
            rows = rows.filter(r => categoryFilterSet.has(r.category || UNCATEGORIZED_KEY));
        }
        if (attentionOnly) {
            rows = rows.filter(r => r.needs_attention);
        }

        const groups = groupByPatient(rows);
        const groupEntries = [...groups.entries()].map(([patientId, groupRows]) => {
            const sortedRows = groupRows.slice().sort(def.within);
            return { patient_id: patientId, rows: sortedRows, rank: def.groupRank(sortedRows) };
        });
        groupEntries.sort((a, b) => {
            if (a.rank < b.rank) return -1;
            if (a.rank > b.rank) return 1;
            return a.patient_id < b.patient_id ? -1 : (a.patient_id > b.patient_id ? 1 : 0);
        });

        lastGroupEntries = groupEntries;
        renderResultsTable(groupEntries);
    }

    /* ─── Rendering ──────────────────────────────────────────────── */
    function patientGroupHeaderHtml(group) {
        const rows = group.rows;
        const attentionCount = rows.filter(r => r.needs_attention).length;
        const clinic = rows.find(r => r.clinic)?.clinic || '—';
        const pendingRequests = pendingRequestsForRow(rows[0]);
        const adminLetterNotices = adminLetterNoticesForRow(rows[0]);
        const decreeCountLabel = rows[0].decree_number === '' ? 'لا يوجد قرار' : `${rows.length} قرار`;

        return `
            <tr class="bg-indigo-600 text-white">
                <td colspan="9" class="p-3">
                    <div class="flex flex-wrap items-center justify-between gap-3">
                        <div class="flex flex-wrap items-center gap-2">
                            <span class="font-mono text-base font-bold">${escapeHtml(group.patient_id)}</span>
                            <span class="text-indigo-100 text-sm">${escapeHtml(clinic)}</span>
                            <span class="text-xs bg-indigo-800/70 px-2 py-0.5 rounded-full">${decreeCountLabel}</span>
                            ${attentionCount
                                ? `<span class="text-xs bg-amber-500/90 px-2 py-0.5 rounded-full">${attentionCount} يحتاج متابعة</span>`
                                : `<span class="text-xs bg-green-600/80 px-2 py-0.5 rounded-full">✓ الكل جاهز</span>`}
                            ${adminLetterNotices.length
                                ? `<span class="text-xs bg-red-600/90 px-2 py-0.5 rounded-full">⚠ خطاب إداري حديث</span>`
                                : ''}
                        </div>
                        <div>${pendingRequestsBlockHtml(pendingRequests)}</div>
                    </div>
                </td>
            </tr>
            ${adminLetterNotices.length ? `
            <tr class="bg-red-50">
                <td colspan="9" class="p-3 border-b border-red-200">
                    ${adminLetterNoticesBlockHtml(adminLetterNotices)}
                </td>
            </tr>` : ''}
        `;
    }

    function expiryCellHtml(r) {
        const days = Number(r.days_since_expiry);
        const chip = days > 0
            ? `<div class="mt-1"><span class="px-2 py-0.5 rounded-full text-xs font-medium bg-red-100 text-red-800">منتهي منذ ${days} يوم</span></div>`
            : '';
        return `${escapeHtml(fmtDate(r.decree_expiry_date))}${chip}`;
    }

    function decreeRowHtml(r) {
        const dimClass = !r.needs_attention ? 'opacity-60' : '';
        return `
            <tr class="bg-white border-t border-t-gray-100 ${dimClass} hover:bg-yellow-50">
                <td class="p-3 font-mono">${r.decree_number ? escapeHtml(r.decree_number) : '—'}</td>
                <td class="p-3 max-w-xs">${fmtMultiline(r.decree_description)}</td>
                <td class="p-3">${escapeHtml(r.reception_display_name) || '—'}</td>
                <td class="p-3">${escapeHtml(r.treatment_plan_name) || '—'}</td>
                <td class="p-3">${categoryBadgeHtml(r.category)}</td>
                <td class="p-3">${r.regimen_status ? regimenBadgeHtml(r.regimen_status) : '—'}</td>
                <td class="p-3 font-bold ${Number(r.real_value_left) <= 0 ? 'text-red-600' : 'text-green-700'}">
                    ${fmtMoney(r.real_value_left)}
                </td>
                <td class="p-3">${expiryCellHtml(r)}</td>
                <td class="p-3">${attentionBadgeHtml(r)}</td>
            </tr>
        `;
    }

    function renderResultsTable(groupEntries) {
        if (!groupEntries.length) {
            setResultsHtml('<p class="text-sm text-gray-500 py-6 text-center">لا توجد صفوف مطابقة لعوامل التصفية الحالية.</p>');
            return;
        }

        const bodyHtml = groupEntries.map(group =>
            patientGroupHeaderHtml(group) + group.rows.map(decreeRowHtml).join('')
        ).join('');

        const html = `
            <table class="w-full text-sm border-collapse">
                <thead>
                    <tr>
                        <th class="sticky top-0 z-10 bg-gray-100 border-b-2 border-gray-300 p-4 text-right text-sm font-bold text-gray-800">رقم القرار</th>
                        <th class="sticky top-0 z-10 bg-gray-100 border-b-2 border-gray-300 p-4 text-right text-sm font-bold text-gray-800">الوصف الأصلي</th>
                        <th class="sticky top-0 z-10 bg-gray-100 border-b-2 border-gray-300 p-4 text-right text-sm font-bold text-gray-800">الاسم المختصر</th>
                        <th class="sticky top-0 z-10 bg-gray-100 border-b-2 border-gray-300 p-4 text-right text-sm font-bold text-gray-800">Medicinal Name</th>
                        <th class="sticky top-0 z-10 bg-gray-100 border-b-2 border-gray-300 p-4 text-right text-sm font-bold text-gray-800">نوع الخدمة</th>
                        <th class="sticky top-0 z-10 bg-gray-100 border-b-2 border-gray-300 p-4 text-right text-sm font-bold text-gray-800">حالة الدورة</th>
                        <th class="sticky top-0 z-10 bg-gray-100 border-b-2 border-gray-300 p-4 text-right text-sm font-bold text-gray-800">القيمة الحقيقية المتبقية</th>
                        <th class="sticky top-0 z-10 bg-gray-100 border-b-2 border-gray-300 p-4 text-right text-sm font-bold text-gray-800">تاريخ الانتهاء</th>
                        <th class="sticky top-0 z-10 bg-gray-100 border-b-2 border-gray-300 p-4 text-right text-sm font-bold text-gray-800">التقييم النهائي المبدأي (يخضع للمراجعه من قبل المسؤول للتأكد من النتائج)</th>
                    </tr>
                </thead>
                <tbody>${bodyHtml}</tbody>
            </table>
        `;
        setResultsHtml(html);
    }

    function setStatus(text, isError) {
        const el = document.getElementById('ddsStatus');
        if (el) {
            el.textContent = text;
            el.className = `text-sm mb-4 ${isError ? 'text-red-600' : 'text-gray-500'}`;
        }
    }

    function setSummaryHtml(html) {
        const el = document.getElementById('ddsSummary');
        if (el) el.innerHTML = html;
    }

    function setControlsVisible(visible) {
        const el = document.getElementById('ddsControls');
        if (el) el.classList.toggle('hidden', !visible);
    }

    function setResultsHtml(html) {
        const el = document.getElementById('ddsResultsWrap');
        if (el) el.innerHTML = html;
    }


    // Polling with gentle back-off: first check after 3s, then the wait grows
    // by 25% of the base each round up to 15s. A fixed-interval poll made
    // dozens-to-hundreds of REST calls per search (log ingestion).
    let pollGen = 0;
    function startPolling(requestId, tickFn, baseMs, capMs) {
        const gen = ++pollGen;
        let n = 0;
        const tick = async () => {
            if (gen !== pollGen) return;           // superseded or stopped
            await tickFn(requestId);
            if (gen !== pollGen || pollTimer === null) return;
            n++;
            pollTimer = setTimeout(tick, Math.min(baseMs * (1 + n * 0.25), capMs));
        };
        pollTimer = setTimeout(tick, baseMs);
    }

    function stopPolling() {
        pollGen++;
        if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
    }

    function setButtonsDisabled(disabled) {
        const runBtn = document.getElementById('ddsRunBtn');
        const viewBtn = document.getElementById('ddsViewBtn');
        if (runBtn) runBtn.disabled = disabled;
        if (viewBtn) viewBtn.disabled = disabled;
    }

    /* ─── Excel export ───────────────────────────────────────────────
     * Exports exactly what's currently on screen (post sort + filter),
     * one row per decree, patient-id repeated on every row (since a
     * flat spreadsheet has no visual grouping), plus both possible
     * pending requests as separate columns. Loads SheetJS from cdnjs
     * on first use rather than bundling it, since not every page using
     * this module needs it. */
    function loadSheetJs() {
        if (window.XLSX) return Promise.resolve();
        return new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.src = XLSX_CDN_URL;
            script.onload = () => resolve();
            script.onerror = () => reject(new Error('تعذر تحميل مكتبة تصدير إكسل — تحقق من الاتصال بالإنترنت.'));
            document.head.appendChild(script);
        });
    }

    async function ddsExportExcel() {
        if (!lastGroupEntries.length) return;
        const exportBtn = document.getElementById('ddsExportBtn');
        if (exportBtn) exportBtn.disabled = true;
        try {
            await loadSheetJs();
            const data = [];
            for (const group of lastGroupEntries) {
                const pendingList = pendingRequestsForRow(group.rows[0]);
                for (const r of group.rows) {
                    const adminLetters = adminLetterNoticesForRow(r);
                    const latestLetter = adminLetters[0]; // most recent first
                    data.push({
                        'الرقم القومي': r.patient_id,
                        'العيادة': r.clinic || '',
                        'رقم القرار': r.decree_number || '',
                        'الوصف الأصلي': r.decree_description || '',
                        'الاسم المختصر': r.reception_display_name || '',
                        'Medicinal Name': r.treatment_plan_name || '',
                        'نوع الخدمة': categoryLabel(r.category),
                        'حالة الدورة': REGIMEN_BADGES[r.regimen_status]?.label || r.regimen_status || '',
                        'القيمة الحقيقية المتبقية': r.real_value_left ?? '',
                        'تاريخ الانتهاء': r.decree_expiry_date || '',
                        'يحتاج متابعة': r.needs_attention ? 'نعم' : 'لا',
                        'رقم الطلب المعلق 1': pendingList[0]?.request_number || '',
                        'حالة الطلب المعلق 1': pendingList[0]?.request_status || '',
                        'تاريخ الطلب المعلق 1': pendingList[0]?.request_date || '',
                        'وصف الطلب المعلق 1': pendingList[0]?.request_original_description || '',
                        'رقم الطلب المعلق 2': pendingList[1]?.request_number || '',
                        'حالة الطلب المعلق 2': pendingList[1]?.request_status || '',
                        'تاريخ الطلب المعلق 2': pendingList[1]?.request_date || '',
                        'وصف الطلب المعلق 2': pendingList[1]?.request_original_description || '',
                        // NEW — additive columns, appended at the end so existing
                        // column positions for anything reading this file don't shift.
                        'يوجد خطاب إداري حديث': adminLetters.length ? 'نعم' : 'لا',
                        'رقم طلب الخطاب الإداري': latestLetter?.request_number || '',
                        'تاريخ طلب الخطاب الإداري': latestLetter?.request_date || '',
                        'تاريخ لجنة الخطاب الإداري': latestLetter?.committee_date || '',
                        'خطة علاج الخطاب الإداري': latestLetter?.treatment_plan || '',
                        'نص رد الخطاب الإداري': latestLetter?.response_text || '',
                        // REVISION 3 -- also appended at the end.
                        'سبب المتابعة': ATTENTION_REASONS[r.attention_reason]?.label || r.attention_reason || '',
                        'تفاصيل سبب المتابعة': r.attention_detail || '',
                        'أيام منذ الانتهاء': r.days_since_expiry ?? '',
                    });
                }
            }
            const ws = window.XLSX.utils.json_to_sheet(data);
            const wb = window.XLSX.utils.book_new();
            window.XLSX.utils.book_append_sheet(wb, ws, 'النتائج');
            const dateVal = (document.getElementById('ddsDate')?.value || '').trim() || tomorrowIso();
            window.XLSX.writeFile(wb, `فحص_القرارات_${dateVal}.xlsx`);
        } catch (e) {
            console.error('ddsExportExcel error:', e);
            alert(e.message || 'تعذر تصدير الملف.');
        } finally {
            if (exportBtn) exportBtn.disabled = false;
        }
    }

    /* ─── Init ───────────────────────────────────────────────────── */
    function init() {
        console.log('🔧 Initializing Decree Daily Scan Module...');
        try {
            createDecreeDailyScanSection();
            const dateInput = document.getElementById('ddsDate');
            if (dateInput) dateInput.value = tomorrowIso();
            const sortSelect = document.getElementById('ddsSortBy');
            if (sortSelect) sortSelect.addEventListener('change', ddsChangeSort);

            window.ddsRunScan = ddsRunScan;
            window.ddsViewSaved = ddsViewSaved;
            window.ddsToggleCategory = ddsToggleCategory;
            window.ddsToggleAllCategories = ddsToggleAllCategories;
            window.ddsToggleAttentionOnly = ddsToggleAttentionOnly;
            document.addEventListener('click', (e) => {
                const wrap = document.getElementById('ddsCategoryFilterWrap');
                if (wrap && wrap.open && !wrap.contains(e.target)) wrap.open = false;
            });
            window.ddsExportExcel = ddsExportExcel;
            window.decreeDailyScanReady = true;
            console.log('✅ Decree Daily Scan Module ready');
        } catch (e) {
            console.error('❌ Decree Daily Scan Module failed:', e);
            window.decreeDailyScanReady = false;
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();