/**
 * Decree Open Tracker Module
 * --------------------------------------------------------------------------
 * Inherits the still-pending (unsubmitted) decrees from Enhanced Monitor and
 * shows, per decree number, what the daily GitHub check found on SMC:
 *   - open  (جاهز للتسجيل)  /  closed (مازال مغلقاً)  /  not checked / error
 *   - decree value left on SMC vs. pending value registered in Enhanced Monitor
 *     (HIGH ALERT when pending value > value left)
 *   - first time spotted open -> time until a user submitted & cleared it
 * Data sources (read-only here):
 *   decree_open_tracker_live  - live cycles + current pending value
 *   decree_open_tracker       - cleared cycles (history / statistics)
 *   decree_check_runs         - last script runs
 * Clearing a decree = marking its pending_decree_orders as 'completed' (same
 * thing the "تم التسجيل" button does in Enhanced Monitor); a DB trigger closes
 * the cycle and stamps cleared_at automatically.
 */
(function () {
    console.log('🔧 Decree Open Tracker loading...');
    window.decreeOpenTrackerReady = false;

    const SUPABASE_URL = 'https://rwvxhoubyztyeeyhamrn.supabase.co';
    const SECTION_ID = 'decreeOpenTrackerSection';

    // ---------------- state ----------------
    let live = [];          // un-cleared cycles (with pending_value, over_value_left ...)
    let history = [];       // cleared cycles
    let lastRun = null;
    let tab = 'ready';      // ready | closed | alerts | unchecked | history
    let search = '';
    let sortKey = null;
    let sortDir = 'desc';
    let selected = new Set(); // decree numbers
    let loading = false;

    // ---------------- helpers ----------------
    const hdrs = () => (window.getHeaders ? window.getHeaders() : {});
    const esc = (t) => {
        if (t === null || t === undefined) return '';
        const d = document.createElement('div');
        d.textContent = String(t);
        return d.innerHTML;
    };
    // Click-to-copy national ID button (same behaviour as the SMC submissions module)
    const nidBtn = (nid) => {
        const v = String(nid == null ? '' : nid).trim();
        if (!v) return '—';
        const safe = v.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
        return `<button type="button" onclick="dotCopyNid(this)" data-value="${safe}" title="نسخ الرقم القومي" class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-mono font-semibold bg-slate-100 text-slate-700 hover:bg-slate-200 border border-slate-200"><i class="ri-file-copy-line"></i> ${safe}</button>`;
    };
    window.dotCopyNid = function (btn) {
        const value = (btn && btn.dataset && btn.dataset.value) || '';
        if (!value) return;
        const toast = (m, t) => { if (window.showToast) window.showToast(m, t); };
        const fallback = () => {
            try {
                const ta = document.createElement('textarea');
                ta.value = value; ta.style.position = 'fixed'; ta.style.opacity = '0';
                document.body.appendChild(ta); ta.select();
                const ok = document.execCommand('copy');
                document.body.removeChild(ta);
                toast(ok ? 'تم نسخ الرقم القومي' : 'تعذر نسخ الرقم القومي', ok ? 'success' : 'error');
            } catch (e) { toast('تعذر نسخ الرقم القومي', 'error'); }
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(value).then(() => toast('تم نسخ الرقم القومي', 'success')).catch(fallback);
        } else fallback();
    };
    const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
    const money = (v) => (v === null || v === undefined ? '—' :
        Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
    const fmtDate = (v) => v ? new Date(v).toLocaleString('ar-EG', { dateStyle: 'short', timeStyle: 'short' }) : '—';

    function fmtDur(ms) {
        if (ms === null || ms === undefined || isNaN(ms)) return '—';
        const mins = Math.max(0, Math.round(ms / 60000));
        if (mins < 60) return `${mins} د`;
        const hrs = mins / 60;
        if (hrs < 48) return `${hrs.toFixed(1)} ساعة`;
        return `${(hrs / 24).toFixed(1)} يوم`;
    }
    const ago = (v) => v ? fmtDur(Date.now() - new Date(v).getTime()) : '—';
    const sum = (arr, f) => arr.reduce((s, x) => s + (Number(f(x)) || 0), 0);
    function median(a) {
        if (!a.length) return null;
        const s = [...a].sort((x, y) => x - y), m = Math.floor(s.length / 2);
        return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
    }

    async function fetchAll(path) {
        const PAGE = 1000;
        let out = [], offset = 0;
        while (true) {
            const sep = path.includes('?') ? '&' : '?';
            const res = await axios.get(`${SUPABASE_URL}/rest/v1/${path}${sep}limit=${PAGE}&offset=${offset}`, { headers: hdrs() });
            const rows = res.data || [];
            out = out.concat(rows);
            if (rows.length < PAGE) break;
            offset += PAGE;
        }
        return out;
    }

    function canManage() {
        const role = window.currentUserRole || (window.currentUserProfile && window.currentUserProfile.role) ||
            localStorage.getItem('_cachedUserRole');
        return role === 'admin' || role === 'manager';
    }

    // ---------------- data ----------------
    async function loadData() {
        if (loading) return;
        loading = true;
        setBody('<div class="text-center text-gray-400 py-12">جاري التحميل...</div>');
        try {
            const [l, h, r] = await Promise.all([
                fetchAll('decree_open_tracker_live?select=*&order=first_opened_at.asc.nullslast'),
                fetchAll('decree_open_tracker?select=*&cleared_at=not.is.null&order=cleared_at.desc'),
                axios.get(`${SUPABASE_URL}/rest/v1/decree_check_runs?select=*&order=started_at.desc&limit=1`, { headers: hdrs() })
            ]);
            live = l.map(x => ({ ...x, pending_value: num(x.pending_value) || 0, value_left: num(x.value_left), decree_value: num(x.decree_value) }));
            history = h;
            lastRun = (r.data || [])[0] || null;
            selected = new Set([...selected].filter(d => live.some(x => x.decree_number === d)));
            render();
        } catch (e) {
            console.error('Decree Open Tracker load error:', e);
            setBody('<div class="text-center text-red-500 py-12">خطأ في تحميل البيانات — تأكد من تشغيل ملف SQL أولاً</div>');
        } finally {
            loading = false;
        }
    }

    // ---------------- stats ----------------
    const isReady = x => x.smc_status === 'open';
    const isClosed = x => x.smc_status === 'closed';
    const isUnchecked = x => !['open', 'closed'].includes(x.smc_status);

    function computeStats() {
        const ready = live.filter(isReady);
        const closed = live.filter(isClosed);
        const unchecked = live.filter(isUnchecked);
        const alerts = live.filter(x => x.over_value_left);

        // finished cycles that were submitted after being spotted open
        const done = history.filter(h => h.cleared_reason === 'submitted' && h.first_opened_at);
        const durs = done.map(h => new Date(h.cleared_at) - new Date(h.first_opened_at)).filter(d => d >= 0);
        const closedBeforeOpen = history.concat(live)
            .filter(h => h.first_opened_at && h.pending_since)
            .map(h => new Date(h.first_opened_at) - new Date(h.pending_since)).filter(d => d >= 0);
        const waitingNow = ready.filter(x => x.first_opened_at).map(x => Date.now() - new Date(x.first_opened_at));

        const DAY = 864e5;
        const bucket = (lo, hi) => durs.filter(d => d >= lo && d < hi).length;
        const since = (days) => history.filter(h => h.cleared_reason === 'submitted' &&
            Date.now() - new Date(h.cleared_at) <= days * DAY);

        return {
            total: { n: live.length, v: sum(live, x => x.pending_value), entries: sum(live, x => x.pending_orders) },
            ready: { n: ready.length, v: sum(ready, x => x.pending_value), left: sum(ready, x => x.value_left) },
            closed: { n: closed.length, v: sum(closed, x => x.pending_value), left: sum(closed, x => x.value_left) },
            unchecked: { n: unchecked.length, v: sum(unchecked, x => x.pending_value) },
            alerts: { n: alerts.length, over: sum(alerts, x => x.overage_amount), v: sum(alerts, x => x.pending_value) },
            time: {
                n: durs.length,
                avg: durs.length ? sum(durs, d => d) / durs.length : null,
                med: median(durs),
                min: durs.length ? Math.min(...durs) : null,
                max: durs.length ? Math.max(...durs) : null,
                b1: bucket(0, DAY), b2: bucket(DAY, 3 * DAY), b3: bucket(3 * DAY, 7 * DAY), b4: bucket(7 * DAY, Infinity),
                avgClosedBeforeOpen: closedBeforeOpen.length ? sum(closedBeforeOpen, d => d) / closedBeforeOpen.length : null,
                waitAvg: waitingNow.length ? sum(waitingNow, d => d) / waitingNow.length : null,
                waitMax: waitingNow.length ? Math.max(...waitingNow) : null
            },
            done7: { n: since(7).length, v: sum(since(7), h => h.cleared_value) },
            done30: { n: since(30).length, v: sum(since(30), h => h.cleared_value) },
            doneAll: { n: history.filter(h => h.cleared_reason === 'submitted').length,
                       v: sum(history.filter(h => h.cleared_reason === 'submitted'), h => h.cleared_value) }
        };
    }

    // ---------------- rendering ----------------
    function setBody(html) {
        const el = document.getElementById('dotBody');
        if (el) el.innerHTML = html;
    }

    // full literal class names so Tailwind picks them up even without the CDN
    const CARD = {
        indigo: 'bg-indigo-50 border-indigo-200 text-indigo-700 text-indigo-800',
        emerald: 'bg-emerald-50 border-emerald-200 text-emerald-700 text-emerald-800',
        red: 'bg-red-50 border-red-200 text-red-700 text-red-800',
        gray: 'bg-gray-50 border-gray-200 text-gray-700 text-gray-800',
        rose: 'bg-rose-50 border-rose-200 text-rose-700 text-rose-800'
    };
    const TAB = {
        emerald: ['border-emerald-600 text-emerald-700', 'bg-emerald-100 text-emerald-800'],
        red: ['border-red-600 text-red-700', 'bg-red-100 text-red-800'],
        rose: ['border-rose-600 text-rose-700', 'bg-rose-100 text-rose-800'],
        gray: ['border-gray-600 text-gray-700', 'bg-gray-100 text-gray-800'],
        indigo: ['border-indigo-600 text-indigo-700', 'bg-indigo-100 text-indigo-800']
    };

    function card(title, big, sub, color, extra) {
        const [bg, bd, t1, t2] = CARD[color].split(' ');
        return `<div class="rounded-xl border ${bg} ${bd} p-4">
            <div class="text-xs ${t1} font-semibold mb-1">${title}</div>
            <div class="text-2xl font-bold ${t2}">${big}</div>
            <div class="text-xs ${t1} mt-1">${sub || ''}</div>
            ${extra ? `<div class="text-xs text-gray-600 mt-1">${extra}</div>` : ''}
        </div>`;
    }

    function renderStats(s) {
        const runLine = lastRun
            ? `آخر فحص: ${fmtDate(lastRun.finished_at || lastRun.started_at)} — ${lastRun.decrees_total || 0} قرار | مفتوح ${lastRun.decrees_open || 0} | فُتح حديثاً ${lastRun.newly_opened || 0} | أخطاء ${lastRun.errors || 0}`
            : 'لم يتم تشغيل الفحص بعد';
        return `
        <div class="text-xs text-gray-500 mb-3"><i class="ri-robot-line"></i> ${runLine}</div>

        <div class="grid grid-cols-2 md:grid-cols-5 gap-3 mb-4">
            ${card('إجمالي القرارات المعلقة', s.total.n, `${money(s.total.v)} ج.م — ${s.total.entries} تسجيل`, 'indigo')}
            ${card('🟢 جاهزة للتسجيل (مفتوحة)', s.ready.n, `${money(s.ready.v)} ج.م معلقة`, 'emerald', `المتبقي لدى SMC: ${money(s.ready.left)}`)}
            ${card('🔴 مازالت مغلقة', s.closed.n, `${money(s.closed.v)} ج.م معلقة`, 'red', `المتبقي لدى SMC: ${money(s.closed.left)}`)}
            ${card('⚪ لم تُفحص / خطأ', s.unchecked.n, `${money(s.unchecked.v)} ج.م`, 'gray')}
            ${card('⛔ تنبيه: المعلق > المتبقي', s.alerts.n, `تجاوز إجمالي ${money(s.alerts.over)} ج.م`, 'rose', `قيمة المعلق: ${money(s.alerts.v)}`)}
        </div>

        <div class="grid md:grid-cols-3 gap-3 mb-4">
            <div class="rounded-xl border p-4 bg-white">
                <div class="text-sm font-bold mb-2">⏱ زمن التسجيل بعد الفتح <span class="text-xs font-normal text-gray-500">(${s.time.n} قرار مكتمل)</span></div>
                <div class="grid grid-cols-2 gap-1 text-xs">
                    <div>المتوسط: <b>${fmtDur(s.time.avg)}</b></div><div>الوسيط: <b>${fmtDur(s.time.med)}</b></div>
                    <div>الأسرع: <b>${fmtDur(s.time.min)}</b></div><div>الأبطأ: <b>${fmtDur(s.time.max)}</b></div>
                </div>
                <div class="mt-2 text-xs text-gray-600">أقل من يوم: <b>${s.time.b1}</b> | 1–3 أيام: <b>${s.time.b2}</b> | 3–7: <b>${s.time.b3}</b> | +7: <b>${s.time.b4}</b></div>
            </div>
            <div class="rounded-xl border p-4 bg-white">
                <div class="text-sm font-bold mb-2">⌛ المنتظرة الآن (مفتوحة ولم تُسجل)</div>
                <div class="grid grid-cols-2 gap-1 text-xs">
                    <div>متوسط الانتظار: <b>${fmtDur(s.time.waitAvg)}</b></div>
                    <div>أقدم انتظار: <b>${fmtDur(s.time.waitMax)}</b></div>
                </div>
                <div class="mt-2 text-xs text-gray-600">متوسط مدة بقاء القرار مغلقاً قبل فتحه: <b>${fmtDur(s.time.avgClosedBeforeOpen)}</b></div>
            </div>
            <div class="rounded-xl border p-4 bg-white">
                <div class="text-sm font-bold mb-2">✅ تم تسجيله بعد الفتح</div>
                <div class="text-xs space-y-1">
                    <div>آخر 7 أيام: <b>${s.done7.n}</b> قرار — ${money(s.done7.v)} ج.م</div>
                    <div>آخر 30 يوم: <b>${s.done30.n}</b> قرار — ${money(s.done30.v)} ج.م</div>
                    <div>الإجمالي: <b>${s.doneAll.n}</b> قرار — ${money(s.doneAll.v)} ج.م</div>
                </div>
            </div>
        </div>`;
    }

    function rowsForTab() {
        let rows;
        if (tab === 'history') rows = history.slice();
        else if (tab === 'ready') rows = live.filter(isReady);
        else if (tab === 'closed') rows = live.filter(isClosed);
        else if (tab === 'alerts') rows = live.filter(x => x.over_value_left);
        else rows = live.filter(isUnchecked);

        const q = search.trim().toLowerCase();
        if (q) rows = rows.filter(x => `${x.decree_number} ${x.patient_name || ''} ${x.national_id || ''}`.toLowerCase().includes(q));

        const key = sortKey || (tab === 'history' ? 'cleared_at' : tab === 'ready' ? 'first_opened_at' : 'pending_value');
        const dir = sortKey ? sortDir : (tab === 'ready' ? 'asc' : 'desc');
        const val = (x) => {
            const v = x[key];
            if (v === null || v === undefined) return -Infinity;
            if (typeof v === 'string' && /^\d{4}-\d\d-\d\d/.test(v)) return new Date(v).getTime();
            if (key === 'time_to_submit') return v;
            return typeof v === 'number' ? v : (isNaN(Number(v)) ? String(v) : Number(v));
        };
        if (tab === 'history') rows.forEach(x => x.time_to_submit = (x.first_opened_at && x.cleared_at) ? new Date(x.cleared_at) - new Date(x.first_opened_at) : null);
        rows.sort((a, b) => { const A = val(a), B = val(b); return (A > B ? 1 : A < B ? -1 : 0) * (dir === 'asc' ? 1 : -1); });
        return rows;
    }

    function th(label, key) {
        const arrow = sortKey === key ? (sortDir === 'asc' ? ' ▲' : ' ▼') : '';
        return `<th class="p-2 text-right cursor-pointer select-none whitespace-nowrap" onclick="dotSortBy('${key}')">${label}${arrow}</th>`;
    }

    function statusBadge(x) {
        if (x.smc_status === 'open') return '<span class="px-2 py-0.5 rounded-full text-xs bg-emerald-100 text-emerald-800">🟢 مفتوح</span>';
        if (x.smc_status === 'closed') return '<span class="px-2 py-0.5 rounded-full text-xs bg-red-100 text-red-800">🔴 مغلق</span>';
        if (x.smc_status === 'not_found') return '<span class="px-2 py-0.5 rounded-full text-xs bg-amber-100 text-amber-800">⚠ غير موجود</span>';
        if (x.smc_status === 'unknown') return '<span class="px-2 py-0.5 rounded-full text-xs bg-amber-100 text-amber-800">⚠ غير معروف</span>';
        return '<span class="px-2 py-0.5 rounded-full text-xs bg-gray-100 text-gray-700">⚪ لم يُفحص</span>';
    }

    function coverageCell(x) {
        if (x.value_left === null) return '<span class="text-gray-400">—</span>';
        if (x.over_value_left) return `<span class="text-rose-700 font-bold">⛔ تجاوز ${money(x.overage_amount)}</span>`;
        return `<span class="text-emerald-700">✓ يتبقى ${money(x.value_left - x.pending_value)}</span>`;
    }

    function renderTable() {
        const rows = rowsForTab();
        const tabTotal = sum(rows, x => tab === 'history' ? x.cleared_value : x.pending_value);
        const isHist = tab === 'history';
        const allChecked = !isHist && rows.length > 0 && rows.every(x => selected.has(x.decree_number));

        const head = isHist ? `
            ${th('رقم القرار', 'decree_number')}${th('المريض', 'patient_name')}
            ${th('بدء الانتظار', 'pending_since')}${th('أول فتح', 'first_opened_at')}${th('تاريخ التسجيل', 'cleared_at')}
            ${th('زمن التسجيل بعد الفتح', 'time_to_submit')}${th('القيمة المسجلة', 'cleared_value')}
            <th class="p-2 text-right">النتيجة</th>${th('مرات الإغلاق بعد الفتح', 'flap_count')}`
            : `
            <th class="p-2 w-8"><input type="checkbox" ${allChecked ? 'checked' : ''} onchange="dotToggleAll(this)"></th>
            ${th('رقم القرار', 'decree_number')}${th('المريض', 'patient_name')}<th class="p-2 text-right">حالة SMC</th>
            ${th('قيمة القرار', 'decree_value')}${th('المتبقي لدى SMC', 'value_left')}${th('المعلق (المتابعة)', 'pending_value')}
            <th class="p-2 text-right">التغطية</th>${th('عدد التسجيلات', 'pending_orders')}
            ${th('بدأ الانتظار', 'pending_since')}
            ${tab === 'ready' ? th('أول فتح / الانتظار', 'first_opened_at') : th('آخر مرة مغلق', 'last_closed_seen_at')}
            ${th('آخر فحص', 'last_checked_at')}`;

        const body = rows.length === 0
            ? `<tr><td colspan="12" class="text-center text-gray-400 py-8">لا توجد بيانات في هذا التبويب</td></tr>`
            : rows.map(x => isHist ? `
                <tr class="border-b hover:bg-gray-50">
                    <td class="p-2 font-mono">${esc(x.decree_number)}</td>
                    <td class="p-2">${esc(x.patient_name || '—')}</td>
                    <td class="p-2">${fmtDate(x.pending_since)}</td>
                    <td class="p-2">${fmtDate(x.first_opened_at)}</td>
                    <td class="p-2">${fmtDate(x.cleared_at)}</td>
                    <td class="p-2 font-semibold">${x.time_to_submit !== null ? fmtDur(x.time_to_submit) : '—'}</td>
                    <td class="p-2">${money(x.cleared_value)}</td>
                    <td class="p-2 text-xs">${x.cleared_reason === 'submitted' ? (x.cleared_open ? '✅ سُجل بعد الفتح' : '✅ سُجل (القرار لم يُرصد مفتوحاً)') : x.cleared_reason === 'deleted' ? '🗑 حُذف' : 'بدون معلق'}</td>
                    <td class="p-2">${x.flap_count || 0}</td>
                </tr>` : `
                <tr class="border-b hover:bg-gray-50 ${x.over_value_left ? 'bg-rose-50' : ''} ${selected.has(x.decree_number) ? 'bg-amber-50' : ''}">
                    <td class="p-2 text-center"><input type="checkbox" ${selected.has(x.decree_number) ? 'checked' : ''} onchange="dotToggleRow('${esc(x.decree_number)}', this)"></td>
                    <td class="p-2 font-mono">${esc(x.decree_number)}</td>
                    <td class="p-2">${esc(x.patient_name || '—')}${x.national_id ? `<div class="text-xs text-gray-400">${nidBtn(x.national_id)}</div>` : ''}</td>
                    <td class="p-2">${statusBadge(x)}${x.last_error ? `<div class="text-xs text-amber-700">${esc(x.last_error)}</div>` : ''}</td>
                    <td class="p-2">${money(x.decree_value)}</td>
                    <td class="p-2">${money(x.value_left)}</td>
                    <td class="p-2 font-semibold">${money(x.pending_value)}</td>
                    <td class="p-2">${coverageCell(x)}</td>
                    <td class="p-2">${x.pending_orders || 0}</td>
                    <td class="p-2 text-xs">${fmtDate(x.pending_since)}<div class="text-gray-400">منذ ${ago(x.pending_since)}</div></td>
                    <td class="p-2 text-xs">${tab === 'ready'
                        ? `${fmtDate(x.first_opened_at)}<div class="text-emerald-700 font-semibold">ينتظر ${ago(x.first_opened_at)}</div>`
                        : fmtDate(x.last_closed_seen_at)}</td>
                    <td class="p-2 text-xs">${fmtDate(x.last_checked_at)}</td>
                </tr>`).join('');

        const bulk = (!isHist && selected.size > 0) ? `
            <div class="flex items-center justify-between bg-amber-50 border border-amber-200 rounded-lg p-2 mb-2 text-sm">
                <span>${selected.size} قرار محدد</span>
                <div class="flex gap-2">
                    <button onclick="dotExportReady(true)" class="bg-emerald-600 text-white px-3 py-1.5 rounded-lg text-xs"><i class="ri-file-excel-line"></i> تصدير المحدد</button>
                    ${canManage() ? `<button onclick="dotMarkSubmitted()" class="bg-indigo-600 text-white px-3 py-1.5 rounded-lg text-xs"><i class="ri-check-double-line"></i> تم التسجيل على SMC (مسح من المعلق)</button>` : ''}
                    <button onclick="dotClearSel()" class="text-gray-500 text-xs px-2">إلغاء التحديد</button>
                </div>
            </div>` : '';

        return `
            <div class="text-xs text-gray-500 mb-2">${rows.length} قرار — إجمالي ${isHist ? 'القيم المسجلة' : 'القيم المعلقة'}: <b>${money(tabTotal)} ج.م</b></div>
            ${bulk}
            <div class="overflow-x-auto"><table class="w-full text-sm">
                <thead class="bg-gray-100"><tr>${head}</tr></thead><tbody>${body}</tbody>
            </table></div>`;
    }

    function tabBtn(id, label, count, color) {
        const [on, badge] = TAB[color];
        return `<button onclick="dotSwitchTab('${id}')" class="px-4 py-2.5 text-sm font-semibold border-b-2 -mb-px ${tab === id ? on : 'border-transparent text-gray-500 hover:text-gray-700'}">
            ${label} <span class="ml-1 ${badge} rounded-full px-2 py-0.5 text-xs">${count}</span></button>`;
    }

    function render() {
        const s = computeStats();
        const tabs = `
            <div class="flex flex-wrap border-b bg-gray-50 px-2 mb-3">
                ${tabBtn('ready', '🟢 جاهزة للتسجيل', s.ready.n, 'emerald')}
                ${tabBtn('closed', '🔴 مازالت مغلقة', s.closed.n, 'red')}
                ${tabBtn('alerts', '⛔ تنبيهات التجاوز', s.alerts.n, 'rose')}
                ${tabBtn('unchecked', '⚪ لم تُفحص / أخطاء', s.unchecked.n, 'gray')}
                ${tabBtn('history', '📜 سجل المُسجَّلة', history.length, 'indigo')}
            </div>`;
        setBody(renderStats(s) + tabs + renderTable());
    }

    // ---------------- actions ----------------
    function switchTab(t) { tab = t; sortKey = null; selected.clear(); render(); }
    function sortBy(k) { if (sortKey === k) sortDir = sortDir === 'asc' ? 'desc' : 'asc'; else { sortKey = k; sortDir = 'desc'; } render(); }
    function toggleRow(d, el) { el.checked ? selected.add(d) : selected.delete(d); render(); }
    function toggleAll(el) { const rows = rowsForTab(); rows.forEach(x => el.checked ? selected.add(x.decree_number) : selected.delete(x.decree_number)); render(); }
    function clearSel() { selected.clear(); render(); }
    function onSearch(v) { search = v; render(); const i = document.getElementById('dotSearch'); if (i) { i.focus(); i.setSelectionRange(v.length, v.length); } }

    async function fetchPendingLines(decrees) {
        // pending orders + item lines for the given decree numbers
        const orders = [];
        for (let b = 0; b < decrees.length; b += 100) {
            const list = decrees.slice(b, b + 100).map(encodeURIComponent).join(',');
            orders.push(...await fetchAll(`pending_decree_orders?select=id,decree_number,created_at,notes,created_by&status=neq.completed&decree_number=in.(${list})`));
        }
        const lines = [];
        for (let b = 0; b < orders.length; b += 150) {
            const ids = orders.slice(b, b + 150).map(o => o.id).join(',');
            lines.push(...await fetchAll(`pending_decree_items?select=order_id,service_item_name,service_type_name,quantity,unit_price,total_value&order_id=in.(${ids})`));
        }
        return { orders, lines };
    }

    // ---------------- department routing (for exports) ----------------
    // labs -> المعمل | scans -> قسم الاشعه | medications -> pharmacy decided by the user who entered it
    const DEPT_LAB = 'المعمل';
    const DEPT_SCAN = 'الاشعه';
    const DEPT_OUTPATIENT = 'صيدلية الخارجي';
    const DEPT_DAYCARE = 'صيدليه الداي كير';
    const DEPT_UNKNOWN_PHARMACY = 'صيدلية (مستخدم غير محدد)';
    const DEPT_OTHER = 'غير محدد';
    // username -> pharmacy. Add / change users here only.
    const PHARMACY_BY_USER = {
        'samira_khaled': DEPT_OUTPATIENT,
        'ibrahim_kamel': DEPT_OUTPATIENT,
        'nourhan_ramadan': DEPT_DAYCARE
    };
    // "Samira.Khaled", "samira khaled", "samira_khaled@x.com" -> "samira_khaled"
    const normUser = (v) => String(v || '').trim().toLowerCase().split('@')[0].replace(/[\s.\-]+/g, '_');

    async function fetchUserProfiles(ids) {
        const uniq = [...new Set(ids.filter(Boolean))];
        const out = {};
        for (let b = 0; b < uniq.length; b += 100) {
            const list = uniq.slice(b, b + 100).join(',');
            try {
                const rows = await fetchAll(`profiles?select=*&id=in.(${list})`);
                rows.forEach(p => {
                    const keys = [p.username, p.user_name, p.email, p.full_name].filter(Boolean).map(normUser);
                    out[p.id] = { display: p.full_name || p.username || p.user_name || p.email || '', keys };
                });
            } catch (e) { console.warn('profiles lookup failed', e); }
        }
        return out;
    }

    // lowercase + unify Arabic spellings (أ/إ/آ->ا, ة->ه, ى->ي) so "أشعة" / "اشعه" / "Scans" all compare equal
    const normTxt = (v) => String(v || '').trim().toLowerCase()
        .replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي');
    const hasAny = (t, words) => words.some(w => t.includes(w));
    const LAB_WORDS = ['lab', 'تحاليل', 'تحليل', 'معمل', 'مختبر'];
    const SCAN_WORDS = ['scan', 'radiol', 'x-ray', 'xray', 'imaging', 'اشعه', 'اشعات', 'سونار', 'رنين', 'مقطعي'];
    const MED_WORDS = ['medic', 'drug', 'pharm', 'ادويه', 'دواء', 'ادوية', 'علاج'];

    // Type decides first. Labs / scans NEVER depend on the user; only medications use the user-name rule.
    function deptFor(typeNames, profile) {
        const ts = (Array.isArray(typeNames) ? typeNames : [typeNames]).map(normTxt).filter(Boolean);
        const is = (words) => ts.some(t => hasAny(t, words));
        if (is(LAB_WORDS)) return DEPT_LAB;
        if (is(SCAN_WORDS)) return DEPT_SCAN;
        if (is(MED_WORDS)) {
            const hit = profile && profile.keys.find(k => PHARMACY_BY_USER[k]);
            if (hit) return PHARMACY_BY_USER[hit];
            console.warn('Medication entry by user not mapped to a pharmacy:', profile && profile.display);
            return DEPT_UNKNOWN_PHARMACY;
        }
        console.warn('Unrecognised service type:', ts);
        return DEPT_OTHER;
    }

    // pending orders + lines for the decrees, each line tagged with its department + entering user
    async function loadDeptBreakdown(decrees) {
        const { orders, lines } = await fetchPendingLines(decrees);
        const profiles = await fetchUserProfiles(orders.map(o => o.created_by));
        let typeById = {};
        try { (await fetchAll('service_types?select=id,type_name')).forEach(t => { typeById[t.id] = t.type_name; }); } catch (e) { console.warn('service_types lookup failed', e); }
        const orderById = Object.fromEntries(orders.map(o => [o.id, o]));
        const byDecree = {}; // decree -> { dept -> { users:Set, count, value } }
        const tagged = lines.map(l => {
            const o = orderById[l.order_id] || {};
            const prof = profiles[o.created_by];
            const dept = deptFor([typeById[l.service_type_id], l.service_type_name], prof);
            const user = prof ? prof.display : '';
            const d = (byDecree[String(o.decree_number)] = byDecree[String(o.decree_number)] || {});
            const e = (d[dept] = d[dept] || { users: new Set(), count: 0, value: 0 });
            if (user) e.users.add(user);
            e.count += 1; e.value += Number(l.total_value) || 0;
            return { ...l, _order: o, _dept: dept, _user: user };
        });
        return { orders, lines: tagged, byDecree };
    }

    // one row per decree x department, so filtering/sorting by department shows the decree under each of its departments
    function expandByDept(rows, byDecree, build) {
        const out = [];
        rows.forEach(x => {
            const depts = byDecree[String(x.decree_number)] || {};
            const names = Object.keys(depts).sort((a, b) => a.localeCompare(b, 'ar'));
            const all = names.join(' + ');
            if (!names.length) { out.push(build(x, '', all, null)); return; }
            names.forEach(n => out.push(build(x, n, all, depts[n])));
        });
        return out.sort((a, b) => String(a['القسم']).localeCompare(String(b['القسم']), 'ar') ||
            String(a['رقم القرار']).localeCompare(String(b['رقم القرار'])));
    }

    async function exportReady(onlySelected) {
        let rows = onlySelected && selected.size ? live.filter(x => selected.has(x.decree_number)) : live.filter(isReady);
        if (!rows.length) { window.showToast && window.showToast('لا توجد قرارات للتصدير', 'error'); return; }
        try {
            const { lines, byDecree } = await loadDeptBreakdown(rows.map(r => r.decree_number));
            const summary = expandByDept(rows, byDecree, (x, dept, allDepts, dd) => ({
                'رقم القرار': x.decree_number, 'القسم': dept, 'كل أقسام القرار': allDepts,
                'تم بواسطة (القسم)': dd ? [...dd.users].join('، ') : '',
                'عدد بنود القسم': dd ? dd.count : 0, 'قيمة بنود القسم': dd ? dd.value : 0,
                'المريض': x.patient_name || '', 'الرقم القومي': x.national_id || '',
                'حالة SMC': x.smc_status === 'open' ? 'مفتوح' : x.smc_status === 'closed' ? 'مغلق' : 'غير معروف',
                'قيمة القرار': x.decree_value, 'المتبقي لدى SMC': x.value_left,
                'القيمة المعلقة': x.pending_value, 'عدد التسجيلات': x.pending_orders,
                'تنبيه تجاوز': x.over_value_left ? `نعم - ${x.overage_amount}` : 'لا',
                'أول فتح': x.first_opened_at ? new Date(x.first_opened_at).toLocaleString('en-GB') : '',
                'مدة الانتظار': ago(x.first_opened_at),
                'آخر فحص': x.last_checked_at ? new Date(x.last_checked_at).toLocaleString('en-GB') : ''
            }));
            const wanted = new Set(rows.map(r => String(r.decree_number)));
            const details = lines.map(l => {
                const o = l._order;
                return { 'رقم القرار': o.decree_number, 'القسم': l._dept, 'تم بواسطة': l._user,
                         'الخدمة': l.service_item_name, 'النوع': l.service_type_name,
                         'الكمية': l.quantity, 'سعر الوحدة': l.unit_price, 'الإجمالي': l.total_value,
                         'تاريخ التسجيل': o.created_at ? new Date(o.created_at).toLocaleDateString('en-GB') : '', 'ملاحظات': o.notes || '' };
            }).filter(d => wanted.has(String(d['رقم القرار'])))
              .sort((a, b) => String(a['القسم']).localeCompare(String(b['القسم']), 'ar') ||
                              String(a['رقم القرار']).localeCompare(String(b['رقم القرار'])));

            const wb = XLSX.utils.book_new();
            XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(summary), 'القرارات');
            XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(details), 'تفاصيل الخدمات');
            XLSX.writeFile(wb, `decrees_ready_to_submit_${new Date().toISOString().slice(0, 10)}.xlsx`);
            window.showToast && window.showToast(`تم تصدير ${rows.length} قرار و ${details.length} خدمة`, 'success');
        } catch (e) {
            console.error(e);
            window.showToast && window.showToast('خطأ أثناء التصدير: ' + e.message, 'error');
        }
    }

    async function exportTab() {
        const rows = rowsForTab();
        if (!rows.length) return;
        let data;
        if (tab === 'history') {
            data = rows.map(x => ({ 'رقم القرار': x.decree_number, 'المريض': x.patient_name, 'بدء الانتظار': x.pending_since, 'أول فتح': x.first_opened_at,
                'تاريخ التسجيل': x.cleared_at, 'زمن التسجيل بعد الفتح (ساعة)': x.time_to_submit !== null ? +(x.time_to_submit / 36e5).toFixed(2) : '',
                'القيمة المسجلة': x.cleared_value, 'النتيجة': x.cleared_reason, 'مرات الإغلاق بعد الفتح': x.flap_count }));
        } else {
            let byDecree = {};
            try { byDecree = (await loadDeptBreakdown(rows.map(r => r.decree_number))).byDecree; }
            catch (e) { console.error(e); window.showToast && window.showToast('تعذر تحديد الأقسام: ' + e.message, 'error'); }
            data = expandByDept(rows, byDecree, (x, dept, allDepts, dd) => ({
                'رقم القرار': x.decree_number, 'القسم': dept, 'كل أقسام القرار': allDepts,
                'تم بواسطة (القسم)': dd ? [...dd.users].join('، ') : '',
                'المريض': x.patient_name, 'الرقم القومي': x.national_id, 'حالة SMC': x.smc_status,
                'قيمة القرار': x.decree_value, 'المتبقي لدى SMC': x.value_left, 'القيمة المعلقة': x.pending_value, 'التجاوز': x.overage_amount,
                'عدد التسجيلات': x.pending_orders, 'بدأ الانتظار': x.pending_since, 'أول فتح': x.first_opened_at,
                'آخر مرة مغلق': x.last_closed_seen_at, 'آخر فحص': x.last_checked_at, 'خطأ': x.last_error }));
        }
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(data), tab);
        XLSX.writeFile(wb, `decree_tracker_${tab}_${new Date().toISOString().slice(0, 10)}.xlsx`);
    }

    async function markSubmitted() {
        const decrees = [...selected];
        if (!decrees.length) return;
        const val = sum(live.filter(x => selected.has(x.decree_number)), x => x.pending_value);
        if (!confirm(`تأكيد: تم تسجيل ${decrees.length} قرار (إجمالي ${money(val)} ج.م) فعلياً على موقع SMC؟\nسيتم مسحها من قائمة "قيد الانتظار" في متابعة القرارات المغلقة وحساب زمن التسجيل.`)) return;
        try {
            const { orders } = await fetchPendingLines(decrees);
            const ids = orders.map(o => o.id);
            const completedAt = new Date().toISOString();
            for (let b = 0; b < ids.length; b += 100) {
                await axios.patch(`${SUPABASE_URL}/rest/v1/pending_decree_orders?id=in.(${ids.slice(b, b + 100).join(',')})`,
                    { status: 'completed', completed_at: completedAt }, { headers: hdrs() });
            }
            window.showToast && window.showToast(`تم مسح ${decrees.length} قرار (${ids.length} تسجيل) من المعلق`, 'success');
            selected.clear();
            await loadData();
            if (window.loadPendingDecreesEnhanced) window.loadPendingDecreesEnhanced();
        } catch (e) {
            console.error(e);
            window.showToast && window.showToast('خطأ: ' + e.message, 'error');
        }
    }

    // ---------------- section (sidebar entry is owned by loader.js) ----------------
    const SHELL_HTML = `
        <div class="bg-white rounded-xl shadow p-6">
            <div class="flex flex-wrap justify-between items-center gap-3 mb-4">
                <div>
                    <h2 class="text-2xl font-bold">متابعة فتح القرارات المعلقة</h2>
                    <div class="text-xs text-gray-500 mt-1">القرارات التي لها خدمات لم تُسجل بعد على SMC — الفحص اليومي يرصد متى يصبح القرار مفتوحاً</div>
                </div>
                <div class="flex flex-wrap gap-2 items-center">
                    <input id="dotSearch" type="text" placeholder="بحث: رقم القرار / المريض / الرقم القومي"
                           class="p-2 border rounded-lg text-sm w-64" oninput="dotOnSearch(this.value)">
                    <button onclick="dotExportReady(false)" class="bg-emerald-600 text-white px-3 py-2 rounded-lg text-sm hover:bg-emerald-700">
                        <i class="ri-file-excel-line"></i> تصدير الجاهزة للتسجيل
                    </button>
                    <button onclick="dotExportTab()" class="bg-gray-100 border px-3 py-2 rounded-lg text-sm hover:bg-gray-200">
                        <i class="ri-download-line"></i> تصدير التبويب الحالي
                    </button>
                    <button onclick="dotReload()" class="bg-indigo-600 text-white px-3 py-2 rounded-lg text-sm hover:bg-indigo-700">
                        <i class="ri-refresh-line"></i> تحديث
                    </button>
                </div>
            </div>
            <div id="dotBody"></div>
        </div>`;

    // Creates the section, or fills the loader's "جاري تحميل..." placeholder
    // (loader.js ensureSection() may have created an empty one first).
    function ensureMounted() {
        let sec = document.getElementById(SECTION_ID);
        if (!sec) {
            const main = document.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen')
                || document.querySelector('main .flex-1') || document.querySelector('main') || document.body;
            sec = document.createElement('div');
            sec.id = SECTION_ID;
            sec.className = 'section hidden';
            main.appendChild(sec);
        }
        if (!sec.querySelector('#dotBody')) sec.innerHTML = SHELL_HTML;
        return sec;
    }

    // Called by loader.js navigateTo('decreeopentracker')
    function open() {
        ensureMounted();
        return loadData();
    }

    function init() {
        try {
            ensureMounted();
            window.dotSwitchTab = switchTab;
            window.dotSortBy = sortBy;
            window.dotToggleRow = toggleRow;
            window.dotToggleAll = toggleAll;
            window.dotClearSel = clearSel;
            window.dotOnSearch = onSearch;
            window.dotExportReady = exportReady;
            window.dotExportTab = exportTab;
            window.dotMarkSubmitted = markSubmitted;
            window.dotReload = loadData;
            window.loadDecreeOpenTracker = open;   // hook used by loader.js
            window.decreeOpenTrackerReady = true;  // flag used by loader.js
            console.log('✅ Decree Open Tracker ready');
        } catch (e) {
            console.error('❌ Decree Open Tracker failed:', e);
        }
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();