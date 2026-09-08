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
 * Wired into loader.js the same way every other module is: an entry
 * in the `mods` array, a SIDEBAR_BUTTONS entry, a getSectionId()
 * mapping, a NAV_GROUPS placement, and an ensureSection() call once
 * window.decreeDailyScanReady is true.
 */

(function () {
    console.log('🔧 Decree Daily Scan Module loading...');

    window.decreeDailyScanReady = false;

    const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';
    const POLL_INTERVAL_MS = 3000;
    const POLL_TIMEOUT_MS = 20 * 60 * 1000; // a full-queue scan can take a while

    let pollTimer = null;
    let pollDeadline = 0;

    // The full row set from the last successful load -- sort/filter
    // controls re-render FROM this, they never trigger a re-fetch.
    let lastRows = [];
    // Which categories are checked in the filter UI. null = "no filter
    // built yet" (show everything, same as an all-checked state) --
    // distinct from an empty Set, which would mean "hide everything".
    let categoryFilterSet = null;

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
        unmapped:        { label: 'غير مصنف بعد', css: 'bg-red-100 text-red-800' },
    };

    function regimenBadgeHtml(status) {
        const b = REGIMEN_BADGES[status] || { label: status || '—', css: 'bg-gray-100 text-gray-600' };
        return `<span class="px-2 py-1 rounded-full text-xs font-medium ${b.css}">${escapeHtml(b.label)}</span>`;
    }

    // decree_category.py's AUTO_MEDICATION_CATEGORY is 'medication';
    // every other value is whatever you assign in decree_category_map
    // when reviewing pending rows. Unknown/未-yet-seen values still
    // render (with a neutral badge) rather than being hidden.
    const CATEGORY_BADGES = {
        medication:    { label: 'مستحضر دوائي', css: 'bg-indigo-100 text-indigo-800' },
        scan:          { label: 'أشعة تشخيصية', css: 'bg-blue-100 text-blue-800' },
        surgery:       { label: 'جراحة',        css: 'bg-purple-100 text-purple-800' },
        intervention:  { label: 'تدخل علاجي',   css: 'bg-teal-100 text-teal-800' },
        pathology:     { label: 'باثولوجي',     css: 'bg-pink-100 text-pink-800' },
        radiotherapy:  { label: 'علاج إشعاعي',  css: 'bg-orange-100 text-orange-800' },
    };
    const UNCATEGORIZED_KEY = '__uncategorized__';

    function categoryBadgeHtml(category) {
        if (!category) {
            return '<span class="px-2 py-1 rounded-full text-xs font-medium bg-gray-100 text-gray-500">غير مصنف</span>';
        }
        const b = CATEGORY_BADGES[category] || { label: category, css: 'bg-gray-100 text-gray-600' };
        return `<span class="px-2 py-1 rounded-full text-xs font-medium ${b.css}">${escapeHtml(b.label)}</span>`;
    }

    function attentionBadgeHtml(row) {
        if (row.decree_number === '') {
            return '<span class="px-2 py-1 rounded-full text-xs font-medium bg-red-100 text-red-800">لا يوجد قرار</span>';
        }
        if (!row.needs_attention) {
            return '<span class="px-2 py-1 rounded-full text-xs font-medium bg-green-100 text-green-800">✓ جاهز</span>';
        }
        if (row.has_pending_request) {
            return '<span class="px-2 py-1 rounded-full text-xs font-medium bg-amber-100 text-amber-800">يحتاج متابعة — يوجد طلب مسجل</span>';
        }
        return '<span class="px-2 py-1 rounded-full text-xs font-medium bg-red-100 text-red-800">⚠ لا يوجد رصيد كافي بالقرار للصرف برجاء البحث يدويا للتأكد</span>';
    }

    /* ─── Sorting ────────────────────────────────────────────────────
     * Every comparator is a full ordering over the row list (client-
     * side), so switching the dropdown just re-sorts `lastRows` and
     * re-renders -- add more entries here any time you want another
     * "spot X first" view; nothing else needs to change. */
    const REGIMEN_ORDER = { unmapped: 0, current: 1, previous_cycle: 2, superseded: 3 };

    function cmpPatientThenDecree(a, b) {
        if (a.patient_id !== b.patient_id) return a.patient_id < b.patient_id ? -1 : 1;
        return (a.decree_number || '').localeCompare(b.decree_number || '');
    }

    const SORTERS = {
        default: (rows) => rows.slice().sort((a, b) => {
            if (a.needs_attention !== b.needs_attention) return a.needs_attention ? -1 : 1;
            return cmpPatientThenDecree(a, b);
        }),
        needs_attention: (rows) => rows.slice().sort((a, b) => {
            if (a.needs_attention !== b.needs_attention) return a.needs_attention ? -1 : 1;
            return cmpPatientThenDecree(a, b);
        }),
        unmapped_first: (rows) => rows.slice().sort((a, b) => {
            const au = a.regimen_status === 'unmapped' ? 0 : 1;
            const bu = b.regimen_status === 'unmapped' ? 0 : 1;
            if (au !== bu) return au - bu;
            return cmpPatientThenDecree(a, b);
        }),
        regimen_status: (rows) => rows.slice().sort((a, b) => {
            const ao = REGIMEN_ORDER[a.regimen_status] ?? 9;
            const bo = REGIMEN_ORDER[b.regimen_status] ?? 9;
            if (ao !== bo) return ao - bo;
            return cmpPatientThenDecree(a, b);
        }),
        no_request_first: (rows) => rows.slice().sort((a, b) => {
            const ag = (a.needs_attention && !a.has_pending_request) ? 0 : 1;
            const bg = (b.needs_attention && !b.has_pending_request) ? 0 : 1;
            if (ag !== bg) return ag - bg;
            return cmpPatientThenDecree(a, b);
        }),
        category: (rows) => rows.slice().sort((a, b) => {
            const ac = a.category || '\uffff'; // uncategorized sorts last
            const bc = b.category || '\uffff';
            if (ac !== bc) return ac < bc ? -1 : 1;
            return cmpPatientThenDecree(a, b);
        }),
        real_value_left: (rows) => rows.slice().sort((a, b) => {
            const av = a.real_value_left === null || a.real_value_left === undefined ? Infinity : Number(a.real_value_left);
            const bv = b.real_value_left === null || b.real_value_left === undefined ? Infinity : Number(b.real_value_left);
            if (av !== bv) return av - bv; // lowest (most urgent) first
            return cmpPatientThenDecree(a, b);
        }),
        expiry_date: (rows) => rows.slice().sort((a, b) => {
            const ad = a.decree_expiry_date || '9999-99-99';
            const bd = b.decree_expiry_date || '9999-99-99';
            if (ad !== bd) return ad < bd ? -1 : 1;
            return cmpPatientThenDecree(a, b);
        }),
        patient_id: (rows) => rows.slice().sort(cmpPatientThenDecree),
        clinic: (rows) => rows.slice().sort((a, b) => {
            const ac = a.clinic || '';
            const bc = b.clinic || '';
            if (ac !== bc) return ac < bc ? -1 : 1;
            return cmpPatientThenDecree(a, b);
        }),
    };

    const SORT_OPTIONS = [
        ['default', 'الافتراضي (يحتاج متابعة أولًا)'],
        ['unmapped_first', 'غير مصنف بالكتالوج أولًا'],
        ['regimen_status', 'حالة الدورة (حالي / سابق / مستبدل / غير مصنف)'],
        ['no_request_first', 'فجوة حقيقية بلا طلب أولًا'],
        ['category', 'نوع القرار (تصنيف)'],
        ['real_value_left', 'القيمة المتبقية (الأقل أولًا)'],
        ['expiry_date', 'تاريخ الانتهاء (الأقرب أولًا)'],
        ['patient_id', 'الرقم القومي'],
        ['clinic', 'العيادة'],
    ];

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
                <h2 class="text-2xl font-bold mb-6">فحص تغطية قرارات الغد</h2>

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

                <div id="ddsControls" class="hidden flex gap-4 items-start mb-4 flex-wrap border-t pt-4">
                    <div>
                        <label class="block text-sm font-medium mb-1">الترتيب حسب</label>
                        <select id="ddsSortBy" class="p-2 border rounded-xl text-sm">
                            ${SORT_OPTIONS.map(([val, label]) => `<option value="${val}">${escapeHtml(label)}</option>`).join('')}
                        </select>
                    </div>
                    <div>
                        <label class="block text-sm font-medium mb-1">التصنيف (اختر لإخفاء الباقي)</label>
                        <div id="ddsCategoryFilter" class="flex gap-2 flex-wrap max-w-2xl"></div>
                    </div>
                </div>

                <div id="ddsResultsWrap" class="overflow-x-auto"></div>
            </div>
        `;
        mainContainer.appendChild(section);
        return true;
    }

    /* ─── Run a new scan (trigger + poll) ───────────────────────────── */
    async function ddsRunScan() {
        stopPolling();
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
            setStatus('جاري فحص طابور الغد على HMIS ثم قرارات كل مريض على موقع الهيئة... قد يستغرق هذا عدة دقائق.');
            pollDeadline = Date.now() + POLL_TIMEOUT_MS;
            pollTimer = setInterval(() => pollRun(requestId), POLL_INTERVAL_MS);
        } catch (e) {
            console.error('ddsRunScan error:', e);
            setStatus(`تعذر بدء الفحص: ${e.response?.data?.error || e.message}`, true);
            setButtonsDisabled(false);
        }
    }

    async function pollRun(requestId) {
        if (Date.now() > pollDeadline) {
            stopPolling();
            setStatus('انتهت مهلة الانتظار — حاول مرة أخرى أو راجع سجل GitHub Actions.', true);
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
                setStatus(`فشل الفحص: ${run.error_message || 'خطأ غير معروف'}`, true);
                return;
            }

            setStatus(`اكتمل الفحص ليوم ${run.scan_date} — ${run.row_count ?? '—'} صف، ${run.flagged_count ?? '—'} يحتاج متابعة.`);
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
            setStatus(`نتائج يوم ${scanDateIso} — ${rows.length} صف.`);
            setSummaryHtml(`
                <div class="flex gap-4 flex-wrap text-sm">
                    <div class="px-4 py-2 bg-gray-50 rounded-lg border">إجمالي الصفوف: <b>${rows.length}</b></div>
                    <div class="px-4 py-2 bg-amber-50 rounded-lg border border-amber-200">يحتاج متابعة: <b>${flagged.length}</b></div>
                    <div class="px-4 py-2 bg-red-50 rounded-lg border border-red-200">فجوة حقيقية (بلا طلب): <b>${trueGaps.length}</b></div>
                </div>
            `);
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
     * checkbox for a category that doesn't apply to this scan. */
    function buildCategoryFilterUi(rows) {
        const present = new Set(rows.map(r => r.category || UNCATEGORIZED_KEY));
        categoryFilterSet = new Set(present); // start with everything checked

        const container = document.getElementById('ddsCategoryFilter');
        if (!container) return;
        container.innerHTML = [...present].sort().map(cat => {
            const label = cat === UNCATEGORIZED_KEY
                ? 'غير مصنف'
                : (CATEGORY_BADGES[cat]?.label || cat);
            const id = `ddsCat_${cat}`;
            return `
                <label for="${id}" class="flex items-center gap-1 text-sm px-2 py-1 border rounded-lg cursor-pointer">
                    <input type="checkbox" id="${id}" data-category="${escapeHtml(cat)}" checked
                           onchange="ddsToggleCategory(this)">
                    ${escapeHtml(label)}
                </label>
            `;
        }).join('');
    }

    function ddsToggleCategory(checkbox) {
        const cat = checkbox.dataset.category;
        if (checkbox.checked) categoryFilterSet.add(cat);
        else categoryFilterSet.delete(cat);
        applySortAndFilterAndRender();
    }

    function ddsChangeSort() {
        applySortAndFilterAndRender();
    }

    function applySortAndFilterAndRender() {
        const sortKey = document.getElementById('ddsSortBy')?.value || 'default';
        const sorter = SORTERS[sortKey] || SORTERS.default;

        let rows = lastRows;
        if (categoryFilterSet) {
            rows = rows.filter(r => categoryFilterSet.has(r.category || UNCATEGORIZED_KEY));
        }
        rows = sorter(rows);
        renderResultsTable(rows);
    }

    /* ─── Rendering ──────────────────────────────────────────────── */
    function renderResultsTable(rows) {
        if (!rows.length) {
            setResultsHtml('<p class="text-sm text-gray-500 py-6 text-center">لا توجد صفوف مطابقة لعوامل التصفية الحالية.</p>');
            return;
        }

        // Visual separation between patients: whenever patient_id
        // changes from the previous row (in whatever order the current
        // sort produced), start a new visual "band" -- alternating
        // background + a top border. Rows for the same patient that
        // stay adjacent (e.g. under the default/patient_id sorts)
        // visually merge into one block; under other sorts a patient's
        // decrees may land apart, and each still gets its own clear
        // boundary rather than being silently indistinguishable from
        // its neighbours.
        let prevPatientId = null;
        let bandToggle = false;

        const bodyHtml = rows.map(r => {
            const isNewPatient = r.patient_id !== prevPatientId;
            if (isNewPatient) bandToggle = !bandToggle;
            prevPatientId = r.patient_id;

            const bandClass = bandToggle ? 'bg-white' : 'bg-slate-50';
            const borderClass = isNewPatient ? 'border-t-2 border-t-gray-400' : 'border-t border-t-gray-100';
            const dimClass = !r.needs_attention ? 'opacity-60' : '';

            return `
                <tr class="${bandClass} ${borderClass} ${dimClass} hover:bg-yellow-50">
                    <td class="p-3 font-mono">${escapeHtml(r.patient_id)}</td>
                    <td class="p-3">${escapeHtml(r.clinic) || '—'}</td>
                    <td class="p-3 font-mono">${r.decree_number ? escapeHtml(r.decree_number) : '—'}</td>
                    <td class="p-3 max-w-xs">${fmtMultiline(r.decree_description)}</td>
                    <td class="p-3">${escapeHtml(r.treatment_plan_name) || '—'}</td>
                    <td class="p-3">${categoryBadgeHtml(r.category)}</td>
                    <td class="p-3">${r.regimen_status ? regimenBadgeHtml(r.regimen_status) : '—'}</td>
                    <td class="p-3 font-bold ${Number(r.real_value_left) <= 0 ? 'text-red-600' : 'text-green-700'}">
                        ${fmtMoney(r.real_value_left)}
                    </td>
                    <td class="p-3">${fmtDate(r.decree_expiry_date)}</td>
                    <td class="p-3 font-mono">${r.has_pending_request ? (escapeHtml(r.pending_request_number) || 'نعم') : '<span class="text-gray-400">لا يوجد</span>'}</td>
                    <td class="p-3">${r.has_pending_request ? (escapeHtml(r.pending_request_status) || '—') : '—'}</td>
                    <td class="p-3 max-w-xs">${r.has_pending_request ? fmtMultiline(r.pending_request_original_description) : '—'}</td>
                    <td class="p-3">${attentionBadgeHtml(r)}</td>
                </tr>
            `;
        }).join('');

        const html = `
            <table class="w-full text-sm border-collapse">
                <thead>
                    <tr class="bg-gray-50 border-b">
                        <th class="p-3 text-right">الرقم القومي</th>
                        <th class="p-3 text-right">العيادة</th>
                        <th class="p-3 text-right">رقم القرار</th>
                        <th class="p-3 text-right">الوصف الأصلي</th>
                        <th class="p-3 text-right">الاسم المعتمد</th>
                        <th class="p-3 text-right">التصنيف</th>
                        <th class="p-3 text-right">حالة الدورة</th>
                        <th class="p-3 text-right">القيمة الحقيقية المتبقية</th>
                        <th class="p-3 text-right">تاريخ الانتهاء</th>
                        <th class="p-3 text-right">رقم الطلب</th>
                        <th class="p-3 text-right">حالة الطلب</th>
                        <th class="p-3 text-right">وصف الطلب الأصلي</th>
                        <th class="p-3 text-right font-bold">التقييم</th>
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

    function stopPolling() {
        if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    }

    function setButtonsDisabled(disabled) {
        const runBtn = document.getElementById('ddsRunBtn');
        const viewBtn = document.getElementById('ddsViewBtn');
        if (runBtn) runBtn.disabled = disabled;
        if (viewBtn) viewBtn.disabled = disabled;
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
