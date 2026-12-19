/**
 * ICU Billing Workflow Module - متابعة فوترة العناية المركزة (نفقة الدولة)
 *
 * Replaces the old "bill vs revenue" logic. Display-only front end for the data
 * written every night by icu_billing_tracker.py (GitHub workflow
 * icu-billing-tracker.yml). Nothing is computed against SMC here.
 *
 * Tabs
 *   A - الحالات      : one row per ICU stay, stage, next due date, delay, outcome
 *   B - سجل التأخيرات : permanent delay record (adherence reference), with excuses
 *   C - المستحقات    : accruals = ICU bill total - value already billed on SMC, per patient / month / period
 *
 * Writes (the only two things the app may change, enforced by DB grants):
 *   icu_stay_tracking : manual_status / manual_reason / manual_by / manual_at
 *   icu_stay_breaches : excused / excuse_reason / excused_by / excused_at
 *
 * Entry points kept for loader.js: window.icuRevenueCycleReady,
 * window.loadIcuRevenueCycle (called by navigateTo), window.ircSwitchTab.
 */

(function () {
    'use strict';
    console.log('🔄 ICU Billing Workflow Module loading...');
    window.icuRevenueCycleReady = false;

    const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
    const PAGE_SIZE = 50;

    const STAGE_LABELS = {
        bill_creation:        'إنشاء فاتورة العناية',
        first_request:        'تقديم طلب القرار',
        awaiting_smc:         'بانتظار رد المجالس الطبية',
        admin_letter:         'خطاب إداري - طلب جديد',
        cancelled_request:    'طلب ملغي - طلب جديد',
        bill_under_decree:    'فوترة الخدمات تحت القرار',
        continuation_request: 'طلب استكمال',
        data_pending:         'بيانات المجالس الطبية غير مكتملة',
        closed:               'مغلق',
    };
    const SMC_LABELS = {
        no_request:   'لا يوجد طلب',
        pending:      'تحت الدراسة',
        issued:       'قرار نهائي',
        admin_letter: 'خطاب إداري',
        cancelled:    'ملغي',
    };

    let _rows = [];          // icu_stay_tracking
    let _pendingReqs = [];    // ICU requests still pending on SMC (icu_stay_requests)
    let _breaches = [];      // icu_stay_breaches
    let _lastRun = null;     // icu_tracker_runs latest
    let _filtered = [];
    let _breachFiltered = [];
    let _page = 1;
    let _bPage = 1;
    let _tab = 'stays';
    let _loading = false;
    let _allStays = [], _allBills = [];   // everything discharged from ICU (any category) - used for the coverage check
    let _accData = null, _accFiltered = [], _accPage = 1;   // accruals tab

    /* ─── helpers ───────────────────────────────────────────────────────────── */
    function esc(v) {
        return String(v == null ? '' : v)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }
    function headers(extra) {
        return Object.assign({}, window.getHeaders ? window.getHeaders() : {}, extra || {});
    }
    function toast(msg, type) { if (window.showToast) window.showToast(msg, type || 'info'); }
    // Click-to-copy national ID button (same behaviour as the SMC submissions module)
    function nidBtn(nid) {
        const v = String(nid == null ? '' : nid).trim();
        if (!v) return '—';
        return `<button type="button" onclick="icuCopyNid(this)" data-value="${esc(v)}" title="نسخ الرقم القومي" class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-mono font-semibold bg-slate-100 text-slate-700 hover:bg-slate-200 border border-slate-200"><i class="ri-file-copy-line"></i> ${esc(v)}</button>`;
    }
    window.icuCopyNid = function (btn) {
        const value = (btn && btn.dataset && btn.dataset.value) || '';
        if (!value) return;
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
    function money(v) {
        if (v == null || v === '') return '—';
        return Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }
    function fmtDate(d) {                       // yyyy-mm-dd -> dd-mm-yyyy
        if (!d) return '—';
        const p = String(d).slice(0, 10).split('-');
        return p.length === 3 ? `${p[2]}-${p[1]}-${p[0]}` : esc(d);
    }
    function fmtDateTime(ts) {                  // timestamptz -> dd-mm-yyyy hh:mm (Cairo)
        if (!ts) return '—';
        const dt = new Date(ts);
        if (isNaN(dt)) return '—';
        const parts = new Intl.DateTimeFormat('en-GB', {
            timeZone: 'Africa/Cairo', day: '2-digit', month: '2-digit', year: 'numeric',
            hour: '2-digit', minute: '2-digit', hour12: false,
        }).formatToParts(dt).reduce((o, p) => { o[p.type] = p.value; return o; }, {});
        return `${parts.day}-${parts.month}-${parts.year} ${parts.hour}:${parts.minute}`;
    }
    function todayCairo() {
        return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date());
    }
    // Days after `due` up to `today` (inclusive), Fridays excluded - same rule as the script.
    function workDaysAfter(due, today) {
        if (!due || !today || due >= today) return 0;
        let n = 0;
        const d = new Date(due + 'T00:00:00Z');
        const end = new Date(today + 'T00:00:00Z');
        for (d.setUTCDate(d.getUTCDate() + 1); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
            if (d.getUTCDay() !== 5) n++;
        }
        return n;
    }
    function currentUserName() {
        const shared = window.RCM && window.RCM.userDisplayName && window.RCM.userDisplayName();   // profile cache survives a session restore
        if (shared && shared !== 'المستخدم') return shared;
        const u = window.currentUser || window.user;
        return window.currentUserProfile?.full_name
            || window.currentUser?.user?.email?.split('@')[0]
            || (u && (u.name || u.email || u.username))
            || 'غير معروف';
    }
    function canAct() {
        let role = '';
        try { role = window.currentUserRole || localStorage.getItem('_cachedUserRole') || ''; } catch (e) { /* ignore */ }
        if (!role) return true;                       // sidebar is already role-gated
        return ['admin', 'manager', 'supervisor'].includes(role);
    }

    async function fetchAll(table, select, filters) {
        const out = [];
        const step = 1000;
        for (let off = 0; ; off += step) {
            const url = `${SUPABASE_URL}/rest/v1/${table}?select=${select}${filters ? '&' + filters : ''}`;
            const r = await fetch(url, { headers: headers({ Range: `${off}-${off + step - 1}`, 'Range-Unit': 'items' }) });
            if (!r.ok) throw new Error(`${table}: ${r.status} ${(await r.text()).slice(0, 200)}`);
            const b = await r.json();
            out.push(...b);
            if (b.length < step) break;
        }
        return out;
    }
    async function fetchWhere(table, filters, order) {
        const url = `${SUPABASE_URL}/rest/v1/${table}?select=*&${filters}${order ? '&order=' + order : ''}`;
        const r = await fetch(url, { headers: headers() });
        if (!r.ok) throw new Error(`${table}: ${r.status}`);
        return r.json();
    }
    async function patchRow(table, filters, body) {
        const r = await fetch(`${SUPABASE_URL}/rest/v1/${table}?${filters}`, {
            method: 'PATCH',
            headers: headers({ 'Content-Type': 'application/json', Prefer: 'return=minimal' }),
            body: JSON.stringify(body),
        });
        if (!r.ok) throw new Error(`${r.status} ${(await r.text()).slice(0, 200)}`);
    }

    /* ─── derived state ─────────────────────────────────────────────────────── */
    // effective: closed | waived | delayed | open
    // The tracker (and older rows) may still carry stage 'admin_letter' / 'awaiting_smc' for a stay whose
    // LAST request got an administrative letter: that stay needs a NEW request, so it belongs under
    // "طلب استكمال", never under "بانتظار رد المجالس الطبية".
    function normStage(r) {
        if (r.manual_status || r.status === 'closed') return r.stage;
        if (r.smc_summary === 'admin_letter' && (r.stage === 'awaiting_smc' || r.stage === 'admin_letter')) return 'continuation_request';
        return r.stage === 'admin_letter' ? 'continuation_request' : r.stage;
    }
    function normDueStage(r) { return r.next_due_stage === 'admin_letter' ? 'continuation_request' : r.next_due_stage; }
    // A balance of CLOSE_TOL EGP or less is ignored: the stay counts as closed. Both amounts must be known and small:
    // what is still uncovered by decrees AND what decrees cover but is not billed yet (a real billing task is never hidden).
    const CLOSE_TOL = window.ICU_CLOSE_TOLERANCE = 100;
    function closedByTolerance(r) {
        if (r.manual_status || r.status === 'closed' || r._unchecked) return false;
        if (r.bill_total == null || r.covered_value == null || r.remaining_to_cover == null) return false;
        const covered = Number(r.covered_value) || 0;
        const unbilled = r.billed_value == null ? (covered > 0 ? Infinity : 0) : Math.max(0, covered - Number(r.billed_value));
        return Number(r.remaining_to_cover) <= CLOSE_TOL && unbilled <= CLOSE_TOL;
    }
    window.icuMainTolerance = { closedByTolerance };
    function effective(r, today) {
        if (r.manual_status === 'waived') return 'waived';
        if (r.manual_status === 'closed' || r.status === 'closed') return 'closed';
        if (closedByTolerance(r) || (window.icuRecovery && window.icuRecovery.isClosed && window.icuRecovery.isClosed(r.admission_id))) return 'closed';
        if (r.next_due_date && r.next_due_date < today) return 'delayed';
        return 'open';
    }
    // ── lateness hints: only for ACTIVE stays (not closed, not waived, not outdated). An outdated stay gets no action any more.
    const isOutdatedStay = r => !!(window.icuRecovery && window.icuRecovery.isOutdated(r.admission_id));
    const ACTION_NOW = {
        bill_creation: 'أنشئ فاتورة العناية الآن', first_request: 'قدّم طلب القرار الأول الآن', continuation_request: 'قدّم طلب استكمال الآن',
        cancelled_request: 'قدّم طلباً جديداً الآن (الطلب السابق ملغي)', bill_under_decree: 'فوتر الخدمات تحت القرار الآن',
    };
    const actionText = r => ACTION_NOW[normDueStage(r)] || ('نفّذ المرحلة المتأخرة الآن: ' + (STAGE_LABELS[normDueStage(r)] || '—'));
    const needsActionNow = (r, today) => effective(r, today) === 'delayed' && !isOutdatedStay(r);
    function delayOf(r, today) {
        return effective(r, today) === 'delayed' ? workDaysAfter(r.next_due_date, today) : 0;
    }

    /* ─── app-side stays (works even before the nightly script has ever run) ───
     * Source of truth for WHO was discharged from ICU is the app itself:
     * patient_admissions (ICU department, financial category 4, discharged on/after TRACK_FROM)
     * + icu_bills. The script's icu_stay_tracking rows (SMC results, stage, delays) are layered
     * on top; a stay that has no tracking row yet is shown with the app-side deadline only and
     * flagged "awaiting first SMC check".                                                       */
    const TRACK_FROM = '2026-07-01';
    const ICU_DEPT_NAME = 'العناية المركزة';
    const FIN_CATEGORY_ID = 4;
    const BILL_DAYS_AFTER_DISCHARGE = 4;     // 3 days department + 1 day RCM (Fridays skipped)
    const MATCH_TOL_DAYS = 2;
    let _stayWarn = '';                      // shown above the table when something could not be read
    let _liveOk = { stays: false, bills: false };   // live app data was read successfully on the last load

    const digitsOnly = v => String(v == null ? '' : v).replace(/[٠-٩]/g, c => '٠١٢٣٤٥٦٧٨٩'.indexOf(c)).replace(/\D/g, '');
    function addWorkDays(iso, n) {
        const d = new Date(iso + 'T00:00:00Z');
        while (n > 0) { d.setUTCDate(d.getUTCDate() + 1); if (d.getUTCDay() !== 5) n--; }
        return d.toISOString().slice(0, 10);
    }
    function cairoDateOf(ts) {
        if (!ts) return null;
        const dt = new Date(ts);
        return isNaN(dt) ? null : new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(dt);
    }
    function dayDiff(a, b) { return Math.round((new Date(a + 'T00:00:00Z') - new Date(b + 'T00:00:00Z')) / 86400000); }

    async function fetchIcuStays() {
        const depts = await fetchAll('departments', 'id,name_ar', '');
        const icu = depts.find(d => String(d.name_ar || '').trim() === ICU_DEPT_NAME);
        if (!icu) throw new Error(`قسم "${ICU_DEPT_NAME}" غير موجود في جدول الأقسام`);
        const base = 'id,patient_id,check_in_date,check_out_date,departure_type,patients(name,national_id)';
        const flt = `department_id=eq.${icu.id}&check_out_date=gte.${TRACK_FROM}`;
        let rows, catOk = true;
        try {
            rows = await fetchAll('patient_admissions', base + ',financial_category_id', flt);
        } catch (e) {
            catOk = false;                   // column not created yet -> cannot filter by category
            rows = await fetchAll('patient_admissions', base, flt);
        }
        if (!catOk) _stayWarn = 'تعذر تحديد الفئة المالية للحالات - تُعرض جميع حالات العناية دون تصفية حسب الفئة المالية. يرجى مراجعة مسؤول النظام.';
        return rows.map(r => {
            const p = Array.isArray(r.patients) ? r.patients[0] : r.patients;
            return {
                admission_id: r.id, patient_id: r.patient_id,
                patient_name: (p && p.name || '').trim(), patient_nid: digitsOnly(p && p.national_id),
                check_in_date: String(r.check_in_date || '').slice(0, 10), check_out_date: String(r.check_out_date || '').slice(0, 10),
                departure_type: r.departure_type, financial_category_id: r.financial_category_id == null ? null : Number(r.financial_category_id),
            };
        }).filter(r => r.check_in_date && r.check_out_date);
    }

    async function fetchIcuBills() {
        // continuation (استكمال) bills are partial re-claims of an original bill: never extract / match / count them
        const rows = await fetchAll('icu_bills', 'id,bill_number,patient_nid,stay_from,stay_to,grand_total,financial_category_id,created_at,updated_at,bill_type',
            `created_at=gte.${TRACK_FROM}`);
        return rows.filter(b => b.bill_type !== 'continuation');
    }

    // Link every icu_bill to the stay it belongs to (same patient + overlapping dates). Shared by the
    // "not tracked yet" rows and the live overlay on tracked rows, so both always agree.
    function matchBills(stays, bills) {
        const byNid = {};
        stays.forEach(s => { (byNid[s.patient_nid] = byNid[s.patient_nid] || []).push(s); });
        const mine = new Map();
        bills.forEach(b => {
            const cands = byNid[digitsOnly(b.patient_nid)] || [];
            const bf = b.stay_from ? String(b.stay_from).slice(0, 10) : null, bt = b.stay_to ? String(b.stay_to).slice(0, 10) : null;
            const created = cairoDateOf(b.created_at);
            let best = null, bestScore = null;
            cands.forEach(s => {
                if (bf && dayDiff(bf, s.check_out_date) > MATCH_TOL_DAYS) return;
                if (bt && dayDiff(bt, s.check_in_date) < -MATCH_TOL_DAYS) return;
                if (!bf && !bt && created && created < s.check_out_date) return;
                const score = Math.abs(dayDiff(bt || created || s.check_out_date, s.check_out_date));
                if (bestScore === null || score < bestScore) { best = s; bestScore = score; }
            });
            if (best) { if (!mine.has(best.admission_id)) mine.set(best.admission_id, []); mine.get(best.admission_id).push(b); }
        });
        return mine;
    }
    function latestBillOf(list) {
        return list.slice().sort((a, b) => String(b.updated_at || b.created_at || '').localeCompare(String(a.updated_at || a.created_at || '')))[0] || null;
    }
    function workDaysBetween(startExcl, endIncl) {          // non-Friday days in (start, end]
        if (!startExcl || !endIncl || endIncl <= startExcl) return 0;
        let n = 0; const d = new Date(startExcl + 'T00:00:00Z'); const end = new Date(endIncl + 'T00:00:00Z');
        while (d < end) { d.setUTCDate(d.getUTCDate() + 1); if (d.getUTCDay() !== 5) n++; }
        return n;
    }

    /* Overlay the CURRENT admission-module + ICU-bill data on the rows the script wrote earlier.
     * The script only runs twice a day; without this a bill created after its last run kept showing
     * "no bill" (and its open bill_creation delay) until the next run.                           */
    function applyLiveData(rows, stays, bills, breaches) {
        const mine = matchBills(stays, bills);
        const stayById = new Map(stays.map(s => [s.admission_id, s]));
        rows.forEach(r => {
            if (r._unchecked) return;                       // not-yet-tracked rows are already built from live data
            const st = stayById.get(r.admission_id);
            if (st) {
                if (st.check_in_date && st.check_in_date !== r.check_in_date) { r.check_in_date = st.check_in_date; r._live = true; }
                if (st.check_out_date && st.check_out_date !== r.check_out_date) { r.check_out_date = st.check_out_date; r._live = true; }
            }
            if (!st || !_liveOk.bills) return;              // never wipe bills because a read failed
            const list = mine.get(r.admission_id) || [];
            if (list.length) {
                const latest = latestBillOf(list);
                const createdOn = list.map(b => cairoDateOf(b.created_at)).filter(Boolean).sort()[0] || null;
                const total = Number(latest.grand_total) || null;
                if (r.icu_bill_number !== latest.bill_number || Number(r.bill_total) !== Number(total) || r.bill_created_on !== createdOn) r._live = true;
                r.icu_bill_number = latest.bill_number; r.bill_total = total; r.bill_created_on = createdOn;
                if (r.covered_value != null && total != null) r.remaining_to_cover = Math.max(0, Math.round((total - Number(r.covered_value)) * 100) / 100);
                if (r.stage === 'bill_creation') {            // the bill now exists: move on to the next obligation
                    r.stage = Number(r.requests_count) > 0
                        ? (r.smc_summary === 'admin_letter' ? 'continuation_request' : (r.smc_summary === 'cancelled' ? 'cancelled_request' : 'awaiting_smc'))
                        : 'first_request'; r._live = true;
                }
                if (r.next_due_stage === 'bill_creation') {
                    if (Number(r.requests_count) > 0) {
                        if (r.smc_summary === 'admin_letter') r.next_due_stage = 'continuation_request';
                        else if (r.smc_summary === 'cancelled') r.next_due_stage = 'cancelled_request';
                        else { r.next_due_stage = null; r.next_due_date = null; }
                    }
                    else r.next_due_stage = 'first_request';  // same deadline (discharge + 4 working days)
                }
            } else if (r.icu_bill_number && !r.manual_status) {   // the bill was deleted in the app
                r.icu_bill_number = null; r.bill_total = null; r.bill_created_on = null; r._live = true;
                if (r.stage === 'first_request' || r.stage === 'awaiting_smc') {
                    r.stage = 'bill_creation'; r.next_due_stage = 'bill_creation';
                    r.next_due_date = addWorkDays(r.check_out_date, BILL_DAYS_AFTER_DISCHARGE);
                }
            }
        });
        // an open "bill not created" delay whose bill now exists is closed on screen right away
        const byAdm = new Map(rows.map(r => [r.admission_id, r]));
        breaches.forEach(b => {
            if (b.stage !== 'bill_creation' || b.status !== 'open') return;
            const r = byAdm.get(b.admission_id);
            if (!r || !r.icu_bill_number || !r.bill_created_on) return;
            const late = workDaysBetween(b.due_date, r.bill_created_on);
            b.status = 'resolved'; b.done_on = r.bill_created_on; b.delay_days = late; b._live = true;
            if (!late) b._hidden = true;                     // created on time: no delay at all
        });
        return breaches.filter(b => !b._hidden);
    }

    // Stays that qualify (category 4, or bill category 4 when the admission row has none) and are not tracked yet.
    function buildPendingRows(stays, bills, trackedIds) {
        const mine = matchBills(stays, bills);
        const out = [];
        stays.forEach(s => {
            const list = mine.get(s.admission_id) || [];
            const latest = latestBillOf(list);
            const cat = s.financial_category_id != null ? s.financial_category_id : (latest && latest.financial_category_id != null ? Number(latest.financial_category_id) : null);
            if (cat !== FIN_CATEGORY_ID && !(cat === null && _stayWarn)) return;
            if (trackedIds.has(s.admission_id)) return;
            const createdOn = list.map(b => cairoDateOf(b.created_at)).filter(Boolean).sort()[0] || null;
            const due = addWorkDays(s.check_out_date, BILL_DAYS_AFTER_DISCHARGE);
            out.push({
                admission_id: s.admission_id, patient_id: s.patient_id, patient_name: s.patient_name, patient_nid: s.patient_nid,
                check_in_date: s.check_in_date, check_out_date: s.check_out_date, departure_type: s.departure_type,
                icu_bill_number: latest ? latest.bill_number : null, bill_total: latest ? Number(latest.grand_total) || null : null,
                bill_created_on: createdOn,
                stage: createdOn ? 'first_request' : 'bill_creation', status: 'open',
                // without SMC data only the bill deadline is verifiable; a filed request is unknown until the first script check
                next_due_stage: createdOn ? null : 'bill_creation', next_due_date: createdOn ? null : due,
                smc_summary: null, requests_count: 0, last_checked_at: null, last_check_ok: null,
                covered_value: null, billed_value: null, remaining_to_cover: null,
                _unchecked: true,
            });
        });
        return out;
    }

    /* ─── section ───────────────────────────────────────────────────────────── */
    function createSection() {
        const main = document.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen');
        if (!main) return false;
        if (document.getElementById('icuRevenueCycleSection')) return true;
        const sec = document.createElement('div');
        sec.id = 'icuRevenueCycleSection';
        sec.className = 'section hidden';
        sec.innerHTML = buildSectionHTML();
        main.appendChild(sec);
        return true;
    }

    function buildSectionHTML() {
        const inp = 'w-full p-2 border rounded-lg text-sm focus:ring-2 focus:ring-teal-400 outline-none bg-white';
        return `
        <div class="mb-5 flex flex-wrap justify-between items-center gap-4">
            <div>
                <h2 class="text-2xl font-bold text-slate-800">
                    <i class="ri-exchange-funds-line text-teal-600"></i>
                    تدقيق فوترة العناية المركزة (نفقة الدولة)
                </h2>
                <p class="text-sm text-gray-500 mt-1">
                    الفاتورة في النظام ← طلب القرار على المجالس الطبية ← فوترة الخدمات تحت القرار ← الاستكمال حتى تغطية كامل الفاتورة
                </p>
                <p class="text-xs text-gray-500 mt-1" id="ircLastCheck">آخر مراجعة: —</p>
            </div>
            <div class="flex gap-2">
                <button onclick="ircReload()" class="bg-white border hover:bg-gray-50 text-gray-700 py-2 px-4 rounded-lg text-sm font-semibold flex items-center gap-2">
                    <i class="ri-refresh-line"></i> تحديث
                </button>
                <button onclick="ircExport()" class="bg-emerald-600 hover:bg-emerald-700 text-white py-2 px-4 rounded-lg text-sm font-semibold flex items-center gap-2">
                    <i class="ri-file-excel-2-line"></i> تصدير Excel
                </button>
            </div>
        </div>

        <div id="ircSummaryCards" class="grid grid-cols-2 md:grid-cols-6 gap-3 mb-5"></div>

        <div class="bg-white rounded-2xl shadow overflow-hidden">
            <div class="flex border-b">
                <button onclick="ircSwitchTab('stays')" id="ircTabStays"
                    class="flex-1 py-3 px-4 text-sm font-semibold border-b-2 border-teal-500 text-teal-700 bg-teal-50 transition">
                    <i class="ri-hospital-line"></i> حالات الإقامة
                </button>
                <button onclick="ircSwitchTab('breaches')" id="ircTabBreaches"
                    class="flex-1 py-3 px-4 text-sm font-semibold border-b-2 border-transparent text-gray-500 hover:bg-gray-50 transition">
                    <i class="ri-alarm-warning-line"></i> سجل التأخيرات (الالتزام بالمواعيد)
                </button>
                <button onclick="ircSwitchTab('accruals')" id="ircTabAccruals"
                    class="flex-1 py-3 px-4 text-sm font-semibold border-b-2 border-transparent text-gray-500 hover:bg-gray-50 transition">
                    <i class="ri-hand-coin-line"></i> المستحقات (لم تُفوتر بعد)
                </button>
                <button onclick="ircSwitchTab('recovery')" id="ircTabRecovery"
                    class="flex-1 py-3 px-4 text-sm font-semibold border-b-2 border-transparent text-gray-500 hover:bg-gray-50 transition">
                    <i class="ri-refund-2-line"></i> أرصدة متقادمة واسترداد
                </button>
            </div>

            <div id="ircPanelRecovery" class="p-5 hidden"></div>

            <div id="ircPanelStays" class="p-5">
                <div class="grid grid-cols-1 md:grid-cols-7 gap-3 mb-4">
                    <div class="md:col-span-2">
                        <label class="block text-xs font-semibold text-gray-600 mb-1">بحث (اسم / رقم قومي / رقم فاتورة)</label>
                        <input id="ircSearch" oninput="ircApplyFilters()" class="${inp}" placeholder="بحث...">
                    </div>
                    <div>
                        <label class="block text-xs font-semibold text-gray-600 mb-1">الترتيب</label>
                        <select id="ircSort" onchange="ircApplyFilters()" class="${inp}">
                            <option value="">الأكثر تأخراً أولاً</option>
                            <option value="unclosed">غير المغلق أولاً</option>
                            <option value="out_first">غير المغلق المتقادم أولاً</option>
                            <option value="active_first">غير المغلق غير المتقادم (النشط) أولاً</option>
                        </select>
                    </div>
                    <div>
                        <label class="block text-xs font-semibold text-gray-600 mb-1">الحالة</label>
                        <select id="ircStatus" onchange="ircApplyFilters()" class="${inp}">
                            <option value="">الكل</option>
                            <option value="delayed">متأخر</option>
                            <option value="open">مفتوح - ضمن المهلة</option>
                            <option value="closed">مغلق</option>
                            <option value="waived">متابعة موقوفة</option>
                            <option value="outdated">رصيد متقادم (تجاوز 3 أشهر)</option>
                            <option value="unclosed">غير مغلق (مفتوح + متأخر)</option>
                            <option value="active">نشط: غير مغلق وغير متقادم</option>
                            <option value="action">مطلوب تنفيذه الآن (متأخر ونشط)</option>
                        </select>
                    </div>
                    <div>
                        <label class="block text-xs font-semibold text-gray-600 mb-1">المرحلة</label>
                        <select id="ircStage" onchange="ircApplyFilters()" class="${inp}">
                            <option value="">الكل</option>
                            ${Object.keys(STAGE_LABELS).filter(k => k !== 'closed').map(k => `<option value="${k}">${STAGE_LABELS[k]}</option>`).join('')}
                        </select>
                    </div>
                    <div>
                        <label class="block text-xs font-semibold text-gray-600 mb-1">تاريخ الخروج من</label>
                        <input type="date" id="ircFrom" onchange="ircApplyFilters()" class="${inp}">
                    </div>
                    <div>
                        <label class="block text-xs font-semibold text-gray-600 mb-1">تاريخ الخروج إلى</label>
                        <input type="date" id="ircTo" onchange="ircApplyFilters()" class="${inp}">
                    </div>
                </div>
                <div id="ircCoverage" class="mb-3"></div>
                <div id="ircStaysTable"></div>
                <div id="ircStaysPager" class="flex justify-center items-center gap-3 mt-4 text-sm"></div>
            </div>

            <div id="ircPanelBreaches" class="p-5 hidden">
                <div class="grid grid-cols-1 md:grid-cols-5 gap-3 mb-4">
                    <div class="md:col-span-2">
                        <label class="block text-xs font-semibold text-gray-600 mb-1">بحث (اسم / رقم قومي / مرجع)</label>
                        <input id="ircBSearch" oninput="ircApplyBreachFilters()" class="${inp}" placeholder="بحث...">
                    </div>
                    <div>
                        <label class="block text-xs font-semibold text-gray-600 mb-1">المرحلة</label>
                        <select id="ircBStage" onchange="ircApplyBreachFilters()" class="${inp}">
                            <option value="">الكل</option>
                            ${Object.keys(STAGE_LABELS).filter(k => !['closed', 'awaiting_smc', 'data_pending'].includes(k)).map(k => `<option value="${k}">${STAGE_LABELS[k]}</option>`).join('')}
                        </select>
                    </div>
                    <div>
                        <label class="block text-xs font-semibold text-gray-600 mb-1">الحالة</label>
                        <select id="ircBStatus" onchange="ircApplyBreachFilters()" class="${inp}">
                            <option value="">الكل</option>
                            <option value="open">قائم (لم يُنفَّذ بعد)</option>
                            <option value="resolved">نُفّذ بعد الموعد</option>
                            <option value="excused">مبرَّر</option>
                            <option value="unexcused">غير مبرَّر</option>
                        </select>
                    </div>
                    <div class="flex items-end">
                        <span class="text-xs text-gray-500" id="ircBCount"></span>
                    </div>
                </div>
                <div id="ircBreachSummary" class="mb-4"></div>
                <div id="ircBreachTable"></div>
                <div id="ircBreachPager" class="flex justify-center items-center gap-3 mt-4 text-sm"></div>
            </div>

            <div id="ircPanelAccruals" class="p-5 hidden">
                <p class="text-xs text-gray-500 mb-3">
                    المستحق على كل مريض = قيمة فاتورة العناية في التطبيق − ما تم تفويتره فعلياً على المجالس الطبية (إيصالات القرارات التي رصدها الـ workflow).
                    كل إيصال جديد يرصده الـ workflow يُخصم تلقائياً من مستحق المريض ومن مستحق الشهر ومن إجمالي الفترة.
                </p>
                <div id="ircAccCards" class="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4"></div>
                <div class="grid grid-cols-1 md:grid-cols-5 gap-3 mb-4">
                    <div>
                        <label class="block text-xs font-semibold text-gray-600 mb-1">الشهر حسب</label>
                        <select id="ircAccBasis" onchange="ircAccRender()" class="${inp}">
                            <option value="discharge">شهر الخروج من العناية</option>
                            <option value="bill">شهر إنشاء الفاتورة</option>
                        </select>
                    </div>
                    <div>
                        <label class="block text-xs font-semibold text-gray-600 mb-1">الشهر</label>
                        <select id="ircAccMonth" onchange="ircAccFilter()" class="${inp}"><option value="">كل الفترة</option></select>
                    </div>
                    <div class="md:col-span-2">
                        <label class="block text-xs font-semibold text-gray-600 mb-1">بحث (اسم / رقم قومي / رقم فاتورة)</label>
                        <input id="ircAccSearch" oninput="ircAccFilter()" class="${inp}" placeholder="بحث...">
                    </div>
                    <div class="flex items-end pb-2">
                        <label class="text-xs text-gray-700 flex items-center gap-2 cursor-pointer">
                            <input type="checkbox" id="ircAccOnlyOpen" checked onchange="ircAccFilter()"> المرضى الذين عليهم مستحقات فقط
                        </label>
                    </div>
                </div>
                <div id="ircAccMonths" class="mb-5"></div>
                <div id="ircAccNotes" class="mb-3"></div>
                <div id="ircAccTable"></div>
                <div id="ircAccPager" class="flex justify-center items-center gap-3 mt-4 text-sm"></div>
            </div>
        </div>

        <div id="ircModalHost"></div>`;
    }

    /* ─── tabs ──────────────────────────────────────────────────────────────── */
    window.ircSwitchTab = function (tab) {
        _tab = tab;
        const map = { stays: ['ircPanelStays', 'ircTabStays'], breaches: ['ircPanelBreaches', 'ircTabBreaches'], accruals: ['ircPanelAccruals', 'ircTabAccruals'], recovery: ['ircPanelRecovery', 'ircTabRecovery'] };
        Object.keys(map).forEach(k => {
            const p = document.getElementById(map[k][0]);
            const t = document.getElementById(map[k][1]);
            if (p) p.classList.toggle('hidden', k !== tab);
            if (t) {
                const on = k === tab;
                t.classList.toggle('border-teal-500', on);
                t.classList.toggle('text-teal-700', on);
                t.classList.toggle('bg-teal-50', on);
                t.classList.toggle('border-transparent', !on);
                t.classList.toggle('text-gray-500', !on);
            }
        });
        if (tab === 'recovery' && window.icuRecovery) window.icuRecovery.load();
    };

    /* ─── load ──────────────────────────────────────────────────────────────── */
    async function load() {
        if (_loading) return;
        _loading = true;
        const tbl = document.getElementById('ircStaysTable');
        if (tbl && !_rows.length) {
            tbl.innerHTML = '<div class="text-center text-gray-400 py-12"><i class="ri-loader-4-line animate-spin text-2xl block mb-2"></i> جاري التحميل...</div>';
        }
        try {
            _stayWarn = '';
            _liveOk = { stays: false, bills: false };
            const [rows, breaches, runs, stays, bills, pendingReqs] = await Promise.all([
                fetchAll('icu_stay_tracking', '*', 'order=check_out_date.desc.nullsfirst').catch(e => { _stayWarn = 'جداول المتابعة غير جاهزة (' + e.message + ') - يرجى مراجعة مسؤول النظام لتهيئة الجداول.'; return []; }),
                fetchAll('icu_stay_breaches', '*', 'order=due_date.desc').catch(() => []),
                fetchWhere('icu_tracker_runs', 'order=started_at.desc&limit=1').catch(() => []),
                fetchIcuStays().then(x => { _liveOk.stays = true; return x; }).catch(e => { _liveOk.stays = false; _stayWarn = (_stayWarn ? _stayWarn + ' | ' : '') + 'تعذر قراءة حالات الخروج من العناية: ' + e.message; return []; }),
                fetchIcuBills().then(x => { _liveOk.bills = true; return x; }).catch(e => { _liveOk.bills = false; _stayWarn = (_stayWarn ? _stayWarn + ' | ' : '') + 'تعذر قراءة فواتير العناية: ' + e.message; return []; }),
                fetchAll('icu_stay_requests', 'request_number,admission_id,request_date,status_text', 'is_icu=eq.true&status_bucket=eq.pending&order=request_number.asc').catch(() => []),
            ]);
            _pendingReqs = pendingReqs;
            _allStays = _liveOk.stays ? stays : []; _allBills = _liveOk.bills ? bills : [];
            const tracked = new Set(rows.map(r => r.admission_id));
            const liveStays = _liveOk.stays ? stays : [];
            _breaches = applyLiveData(rows, liveStays, bills, breaches);   // tracked rows: refresh bills/dates from the app now
            _rows = rows.concat(buildPendingRows(stays, bills, tracked));
            _lastRun = (runs && runs[0]) || null;
            renderAll();
            if (window.icuRecovery) window.icuRecovery.load();      // outdated badges + recovery tab (re-renders the stays when ready)
        } catch (err) {
            console.error('ICU billing load error:', err);
            if (tbl) tbl.innerHTML = `<div class="text-center text-red-500 py-10 text-sm">تعذر التحميل: ${esc(err.message)}<br>يرجى مراجعة مسؤول النظام للتأكد من تهيئة جداول المتابعة.</div>`;
            toast('❌ تعذر تحميل بيانات متابعة العناية: ' + err.message, 'error');
        } finally {
            _loading = false;
        }
    }
    window.ircReload = function () { load(); };
    window.loadIcuRevenueCycle = function () { load(); };

    function renderAll() {
        renderLastCheck();
        ircApplyFilters();
        ircApplyBreachFilters();
        renderCards();
        renderAccruals();
    }

    function renderLastCheck() {
        const el = document.getElementById('ircLastCheck');
        if (!el) return;
        // newest per-stay check; fall back to the run log
        let latest = null;
        _rows.forEach(r => { if (r.last_checked_at && (!latest || r.last_checked_at > latest)) latest = r.last_checked_at; });
        const ts = latest || (_lastRun && (_lastRun.finished_at || _lastRun.started_at));
        const failed = _rows.filter(r => r.last_check_ok === false).length;
        let html = `آخر مراجعة: <b>${fmtDateTime(ts)}</b>`;
        if (_lastRun && _lastRun.ok === false) html += ' <span class="text-red-600 font-semibold">- لم تكتمل آخر مراجعة آلية</span>';
        if (failed) html += ` <span class="text-amber-600 font-semibold">- ${failed} حالة لم تكتمل مراجعتها</span>`;
        const live = _rows.filter(r => r._live).length;
        if (live) html += ` <span class="text-teal-700 font-semibold">- ${live} حالة حُدّثت الآن من بيانات التطبيق (الإدخال / الفواتير) وستُؤكَّد في المراجعة الآلية القادمة</span>`;
        const unchecked = _rows.filter(r => r._unchecked).length;
        if (unchecked) html += ` <span class="text-blue-700 font-semibold">- ${unchecked} حالة بانتظار أول مراجعة على المجالس الطبية (المعروض مواعيد التطبيق فقط)</span>`;
        if (_stayWarn) html += `<div class="text-xs text-red-600 mt-1">${esc(_stayWarn)}</div>`;
        el.innerHTML = html;
    }

    function renderCards() {
        const today = todayCairo();
        let open = 0, closed = 0, delayed = 0, waived = 0, delayDays = 0;
        _rows.forEach(r => {
            const e = effective(r, today);
            if (e === 'closed') closed++;
            else if (e === 'waived') waived++;
            else { open++; if (e === 'delayed') { delayed++; delayDays += delayOf(r, today); } }
        });
        const card = (n, label, c) => `
            <div class="bg-${c}-50 border border-${c}-200 rounded-xl p-3 text-center">
                <div class="text-2xl font-extrabold text-${c}-700">${n}</div>
                <div class="text-xs text-${c}-600 mt-1">${label}</div>
            </div>`;
        const openBreaches = _breaches.filter(b => b.status === 'open' && !b.excused).length;
        document.getElementById('ircSummaryCards').innerHTML =
            card(open, 'حالات مفتوحة', 'blue') +
            card(delayed, 'حالات متأخرة', 'red') +
            card(delayDays, 'إجمالي أيام التأخير الجارية', 'amber') +
            card(closed + waived, 'مغلقة / متابعة موقوفة', 'emerald') +
            card(openBreaches, 'تأخيرات قائمة غير مبرَّرة', 'purple') +
            `<button onclick="ircToggleActionReport()" class="bg-rose-50 border-2 border-rose-400 rounded-xl p-3 text-center hover:bg-rose-100"><div class="text-2xl font-extrabold text-rose-700">${_rows.filter(r => needsActionNow(r, today)).length}</div><div class="text-xs text-rose-700 mt-1 font-semibold">مطلوب تنفيذه الآن - اضغط للتقرير</div></button>`;
    }

    /* ─── stays tab ─────────────────────────────────────────────────────────── */
    window.ircApplyFilters = function () {
        const today = todayCairo();
        const q = (document.getElementById('ircSearch')?.value || '').trim().toLowerCase();
        const st = document.getElementById('ircStatus')?.value || '';
        const sg = document.getElementById('ircStage')?.value || '';
        const from = document.getElementById('ircFrom')?.value || '';
        const to = document.getElementById('ircTo')?.value || '';
        _filtered = _rows.filter(r => {
            if (q && !`${r.patient_name || ''} ${r.patient_nid || ''} ${r.icu_bill_number || ''}`.toLowerCase().includes(q)) return false;
            const ef = effective(r, today), unclosed = ef === 'open' || ef === 'delayed';
            if (st === 'outdated') { if (!isOutdatedStay(r)) return false; }
            else if (st === 'unclosed') { if (!unclosed) return false; }
            else if (st === 'active') { if (!unclosed || isOutdatedStay(r)) return false; }
            else if (st === 'action') { if (!needsActionNow(r, today)) return false; }
            else if (st && ef !== st) return false;
            if (sg && normStage(r) !== sg) return false;
            if (from && (!r.check_out_date || r.check_out_date < from)) return false;
            if (to && (!r.check_out_date || r.check_out_date > to)) return false;
            return true;
        });
        // most delayed first, then oldest due date
        const mode = document.getElementById('ircSort')?.value || '';
        const grp = r => { const e = effective(r, today); if (e !== 'open' && e !== 'delayed') return 2; const o = isOutdatedStay(r); return mode === 'out_first' ? (o ? 0 : 1) : mode === 'active_first' ? (o ? 1 : 0) : 0; };
        _filtered.sort((a, b) => (mode ? grp(a) - grp(b) : 0) || (delayOf(b, today) - delayOf(a, today)) || String(a.next_due_date || '9999').localeCompare(String(b.next_due_date || '9999')));
        _page = 1;
        renderStays();
        if (_rows.length && document.getElementById('ircSummaryCards')) renderCards();          // the outdated list arrives after the stays: keep the "do now" count in step
    };

    function badge(e) {
        const m = {
            delayed: ['bg-red-100 text-red-700', 'متأخر'],
            open:    ['bg-blue-100 text-blue-700', 'مفتوح'],
            closed:  ['bg-emerald-100 text-emerald-700', 'مغلق'],
            waived:  ['bg-gray-200 text-gray-700', 'متابعة موقوفة'],
        }[e];
        return `<span class="px-2 py-0.5 rounded-full text-xs font-semibold ${m[0]}">${m[1]}</span>`;
    }

    // Why is a discharged ICU stay NOT in the table? (the table only holds financial category 4)
    function renderCoverage() {
        const host = document.getElementById('ircCoverage');
        if (!host) return;
        if (!_allStays.length) { host.innerHTML = ''; return; }
        const from = document.getElementById('ircFrom')?.value || '', to = document.getElementById('ircTo')?.value || '';
        const inRange = _allStays.filter(s => (!from || s.check_out_date >= from) && (!to || s.check_out_date <= to));
        const shown = new Set(_rows.map(r => r.admission_id));
        const mine = matchBills(_allStays, _allBills);
        const groups = {};
        inRange.filter(s => !shown.has(s.admission_id)).forEach(s => {
            const lb = latestBillOf(mine.get(s.admission_id) || []);
            const cat = s.financial_category_id != null ? s.financial_category_id : (lb && lb.financial_category_id != null ? Number(lb.financial_category_id) : null);
            const key = cat == null ? 'الفئة المالية غير محددة (ولا توجد فاتورة عناية تحددها)' : 'فئة مالية أخرى (رقم ' + cat + ')';
            (groups[key] = groups[key] || []).push(s);
        });
        const noNid = inRange.filter(s => !s.patient_nid).length;
        const excluded = Object.values(groups).reduce((n, g) => n + g.length, 0);
        host.innerHTML = `<div class="bg-slate-50 border rounded-lg p-3 text-xs text-gray-700">
            <div>خرج من العناية في هذه الفترة <b>${inRange.length}</b> حالة - المعروض هنا <b>${inRange.length - excluded}</b> (نفقة الدولة فقط، فئة ${FIN_CATEGORY_ID})${excluded ? ` - المستبعد <b>${excluded}</b> لأنها ليست نفقة دولة:` : ''}</div>
            ${Object.keys(groups).map(k => `<details class="mt-1"><summary class="cursor-pointer">${esc(k)}: <b>${groups[k].length}</b></summary>
                <div class="pr-4 mt-1 text-gray-600">${groups[k].map(s => `${esc(s.patient_name || '—')} (${fmtDate(s.check_out_date)}${s.patient_nid ? '' : ' - بلا رقم قومي'})`).join(' ، ')}</div></details>`).join('')}
            ${noNid ? `<div class="mt-1 text-amber-700">⚠ ${noNid} حالة بلا رقم قومي في ملف المريض - لا يمكن متابعتها على المجالس الطبية آلياً.</div>` : ''}
        </div>`;
    }

    /* A patient discharged from ICU more than once has one row per stay. Each row must say what the OTHER stays
     * are doing, otherwise a pending request on one stay looks missing while reading another stay's flag.   */
    function pendingText(admId) {
        const list = _pendingReqs.filter(q => q.admission_id === admId);
        return list.map(q => `طلب ${esc(q.request_number)} بتاريخ ${fmtDate(q.request_date)} (${esc(q.status_text)})`).join(' ، ');
    }
    function otherStaysNote(r) {
        if (!r.patient_nid) return '';
        const nid = digitsOnly(r.patient_nid);
        const others = _rows.filter(x => x.admission_id !== r.admission_id && digitsOnly(x.patient_nid) === nid)
            .sort((a, b) => String(a.check_in_date).localeCompare(String(b.check_in_date)));
        if (!others.length) return '';
        const lines = others.map(x => {
            const state = x.manual_status === 'waived' ? 'متابعة موقوفة'
                : (x.manual_status === 'closed' || x.status === 'closed') ? 'مغلقة'
                : pendingText(x.admission_id) || esc(STAGE_LABELS[normStage(x)] || normStage(x) || '—');
            return `<div>${fmtDate(x.check_in_date)} ← ${fmtDate(x.check_out_date)}: ${state}</div>`;
        }).join('');
        return `<div class="mt-1 p-1 rounded bg-amber-50 border border-amber-200 text-[11px] text-amber-800 max-w-[18rem]">
            <b>للمريض ${others.length + 1} إقامات عناية - هذا الصف لإقامة واحدة فقط</b>${lines}
            <button onclick="ircShowPatient('${nid}')" class="text-teal-700 hover:underline">عرض كل إقامات المريض</button></div>`;
    }
    window.ircShowPatient = function (nid) {
        ['ircStatus', 'ircStage', 'ircFrom', 'ircTo'].forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
        const box = document.getElementById('ircSearch');
        if (box) box.value = nid;
        ircApplyFilters();
    };

    function renderStays() {
        renderCoverage();
        const today = todayCairo();
        const host = document.getElementById('ircStaysTable');
        if (!host) return;
        if (!_filtered.length) {
            host.innerHTML = '<div class="text-center text-gray-400 py-12 text-sm">لا توجد حالات مطابقة</div>';
            document.getElementById('ircStaysPager').innerHTML = '';
            return;
        }
        const pages = Math.ceil(_filtered.length / PAGE_SIZE);
        _page = Math.min(_page, pages);
        const slice = _filtered.slice((_page - 1) * PAGE_SIZE, _page * PAGE_SIZE);
        const act = canAct();
        host.innerHTML = `
        <div class="overflow-x-auto">
        <table class="w-full text-sm text-right">
            <thead class="bg-gray-100 text-gray-600 text-xs">
                <tr>
                    <th class="p-2">المريض</th><th class="p-2">الدخول / الخروج</th>
                    <th class="p-2">فاتورة العناية</th><th class="p-2">المجالس الطبية</th>
                    <th class="p-2">المرحلة</th><th class="p-2">الاستحقاق التالي</th>
                    <th class="p-2">التأخير (أيام)</th>
                    <th class="p-2">قيمة الفاتورة</th><th class="p-2">المغطى بقرارات</th>
                    <th class="p-2">المُفوتر</th><th class="p-2">المتبقي للتغطية</th>
                    <th class="p-2">الحالة</th><th class="p-2">آخر مراجعة</th><th class="p-2"></th>
                </tr>
            </thead>
            <tbody>
            ${slice.map(r => {
                const e = effective(r, today);
                const d = delayOf(r, today);
                const stageTxt = r.manual_status ? (r.manual_status === 'waived' ? 'متابعة موقوفة (إجراء يدوي)' : 'مغلق (إجراء يدوي) - تم التحصيل') : (STAGE_LABELS[normStage(r)] || normStage(r) || '—') + (r._unchecked ? ' (بانتظار مراجعة المجالس الطبية)' : '');
                const out = isOutdatedStay(r) && (e === 'open' || e === 'delayed'), now = needsActionNow(r, today), tol = e === 'closed' && closedByTolerance(r);
                const failNote = r.last_check_ok === false ? `<div class="text-xs text-amber-600" title="${esc(r.last_check_note)}">⚠ مراجعة غير مكتملة</div>` : '';
                return `
                <tr class="border-b hover:bg-gray-50 ${out ? 'bg-orange-100 border-r-4 border-r-orange-500' : now ? 'bg-red-50 border-r-4 border-r-red-500' : ''}">
                    <td class="p-2"><div class="font-semibold">${esc(r.patient_name || '—')}</div><div class="text-xs text-gray-500">${nidBtn(r.patient_nid)}</div>${otherStaysNote(r)}</td>
                    <td class="p-2 whitespace-nowrap">${fmtDate(r.check_in_date)}<br>${fmtDate(r.check_out_date)}</td>
                    <td class="p-2">${r.icu_bill_number ? `${esc(r.icu_bill_number)}<div class="text-xs text-gray-500">${fmtDate(r.bill_created_on)}</div>${r._live ? '<div class="text-[10px] text-teal-600" title="تم تحديثها من بيانات التطبيق الآن، وستُؤكَّد في المراجعة الآلية القادمة">● محدّثة الآن</div>' : ''}` : '<span class="text-red-600 text-xs">لا توجد</span>'}</td>
                    <td class="p-2 text-xs">${esc(SMC_LABELS[r.smc_summary] || '—')}<div class="text-gray-500">${r.requests_count || 0} طلب</div></td>
                    <td class="p-2 text-xs">${esc(stageTxt)}${pendingText(r.admission_id) ? `<div class="text-blue-700">${pendingText(r.admission_id)}</div>` : ''}${failNote}</td>
                    <td class="p-2 whitespace-nowrap text-xs">${r.next_due_date ? `${fmtDate(r.next_due_date)}<div class="text-gray-500">${esc(STAGE_LABELS[normDueStage(r)] || '')}</div>` : '—'}</td>
                    <td class="p-2 font-bold ${d && !out ? 'text-red-600' : 'text-gray-400'}" ${out && d ? 'title="رصيد متقادم - لا يُنفَّذ إجراء"' : ''}>${d || '—'}${now ? `<div class="mt-1 text-[11px] font-semibold text-white bg-red-600 rounded px-1.5 py-0.5">⚡ ${esc(actionText(r))}</div>` : ''}</td>
                    <td class="p-2 whitespace-nowrap">${money(r.bill_total)}</td>
                    <td class="p-2 whitespace-nowrap">${money(r.covered_value)}</td>
                    <td class="p-2 whitespace-nowrap">${money(r.billed_value)}</td>
                    <td class="p-2 whitespace-nowrap ${Number(r.remaining_to_cover) > 0 ? 'text-amber-700 font-semibold' : ''}">${money(r.remaining_to_cover)}</td>
                    <td class="p-2">${badge(e)}${tol ? `<div class="text-[10px] text-emerald-700" title="المتبقي ${money(r.remaining_to_cover)} - يُتجاوز عنه">فرق ≤ ${CLOSE_TOL} ج.م</div>` : ''}${out ? '<div class="mt-1"><span class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-orange-100 text-orange-700" title="تجاوز 3 أشهر من الخروج وما زال غير مغطى بقرار - راجع تبويب أرصدة متقادمة واسترداد">رصيد متقادم</span></div>' : ''}${r.manual_reason ? `<div class="text-xs text-gray-500 max-w-[10rem]" title="${esc(r.manual_reason)}">${esc(r.manual_by || '')}</div>` : ''}</td>
                    <td class="p-2 whitespace-nowrap text-xs text-gray-500">${fmtDateTime(r.last_checked_at)}</td>
                    <td class="p-2 whitespace-nowrap">
                        <button onclick="ircDetails(${Number(r.admission_id)})" class="text-teal-700 hover:underline text-xs">تفاصيل</button>
                        ${act ? `<button onclick="ircOverride(${Number(r.admission_id)})" class="text-gray-600 hover:underline text-xs mr-2">${r.manual_status ? 'تعديل / إلغاء الإغلاق' : 'إغلاق الحالة / تم التحصيل'}</button>` : ''}
                    </td>
                </tr>`;
            }).join('')}
            </tbody>
        </table>
        </div>`;
        document.getElementById('ircStaysPager').innerHTML = pagerHTML(_page, pages, 'ircPage', _filtered.length);
    }

    /* ─── report: late actions still TO BE DONE now (active stays only). Actions already done late live in the delay-record tab. ─── */
    function actionList() {
        const today = todayCairo();
        return _rows.filter(r => needsActionNow(r, today)).sort((a, b) => delayOf(b, today) - delayOf(a, today))
            .map(r => ({ r, days: delayOf(r, today), what: actionText(r) }));
    }
    window.ircToggleActionReport = function () {
        let box = document.getElementById('ircActionReport');
        if (box) { box.remove(); return; }
        const list = actionList(), groups = {};
        list.forEach(x => (groups[x.what] = groups[x.what] || []).push(x));
        box = document.createElement('div'); box.id = 'ircActionReport';
        box.className = 'mb-4 border-2 border-rose-400 rounded-xl overflow-hidden bg-white'; box.dir = 'rtl';
        box.innerHTML = `<div class="bg-rose-600 text-white p-3 flex flex-wrap items-center gap-3"><b>الإجراءات المتأخرة المطلوب تنفيذها الآن: ${list.length} حالة</b>
            <span class="text-xs">حالات نشطة فقط (غير مغلقة وغير متقادمة). ما نُفِّذ متأخراً فعلاً يظهر في «سجل التأخيرات».</span>
            <button onclick="ircExportActionReport()" class="mr-auto bg-white text-rose-700 rounded px-3 py-1 text-xs font-semibold">تصدير Excel</button>
            <button onclick="ircToggleActionReport()" class="bg-rose-800 rounded px-3 py-1 text-xs">إغلاق</button></div>
            ${list.length ? `<div class="p-3 grid grid-cols-2 md:grid-cols-4 gap-2 text-xs">${Object.entries(groups).map(([k, v]) => `<div class="border rounded-lg p-2 bg-rose-50"><div class="font-bold text-rose-800">${esc(k)}</div><div>${v.length} حالة · أقصى تأخير ${Math.max(...v.map(x => x.days))} يوم</div></div>`).join('')}</div>
            <div class="overflow-x-auto max-h-96 overflow-y-auto"><table class="w-full text-xs text-right"><thead class="bg-gray-100"><tr>${['المريض', 'الرقم القومي', 'الخروج', 'الموعد النهائي', 'التأخير (يوم عمل)', 'المطلوب الآن', 'المتبقي للتغطية'].map(h => `<th class="p-2">${h}</th>`).join('')}</tr></thead><tbody>
            ${list.map(({ r, days, what }) => `<tr class="border-b"><td class="p-2 font-semibold">${esc(r.patient_name || '—')}</td><td class="p-2">${esc(r.patient_nid || '')}</td><td class="p-2">${fmtDate(r.check_out_date)}</td><td class="p-2">${fmtDate(r.next_due_date)}</td><td class="p-2 font-bold text-red-600">${days}</td><td class="p-2 text-rose-700 font-semibold">${esc(what)}</td><td class="p-2">${money(r.remaining_to_cover)}</td></tr>`).join('')}</tbody></table></div>` : '<div class="p-6 text-center text-emerald-700 text-sm">لا توجد إجراءات متأخرة مطلوبة الآن ✔</div>'}`;
        document.getElementById('ircSummaryCards').after(box);
    };
    window.ircExportActionReport = function () {
        const rows = actionList().map(({ r, days, what }) => ({ 'المريض': r.patient_name, 'الرقم القومي': r.patient_nid, 'الدخول': r.check_in_date, 'الخروج': r.check_out_date,
            'الموعد النهائي': r.next_due_date, 'التأخير (يوم عمل)': days, 'المطلوب الآن': what, 'فاتورة العناية': r.icu_bill_number || '', 'المتبقي للتغطية': Number(r.remaining_to_cover) || 0 }));
        const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'مطلوب الآن');
        XLSX.writeFile(wb, `إجراءات_العناية_المتأخرة_${todayCairo()}.xlsx`);
    };

    function pagerHTML(page, pages, fn, total) {
        if (pages <= 1) return `<span class="text-gray-500">${total} حالة</span>`;
        return `
            <button ${page <= 1 ? 'disabled' : ''} onclick="${fn}(-1)" class="px-3 py-1 border rounded disabled:opacity-40">السابق</button>
            <span>${page} / ${pages} <span class="text-gray-500">(${total})</span></span>
            <button ${page >= pages ? 'disabled' : ''} onclick="${fn}(1)" class="px-3 py-1 border rounded disabled:opacity-40">التالي</button>`;
    }
    window.ircPage = function (d) { _page += d; renderStays(); };
    window.ircBPage = function (d) { _bPage += d; renderBreaches(); };

    /* ─── detail window ─────────────────────────────────────────────────────── */
    function modal(html, wide) {
        const host = document.getElementById('ircModalHost');
        host.innerHTML = `
        <div class="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4" onclick="if(event.target===this)ircCloseModal()">
            <div class="bg-white rounded-2xl shadow-xl w-full ${wide ? 'max-w-6xl' : 'max-w-4xl'} max-h-[92vh] overflow-y-auto p-6" dir="rtl">${html}</div>
        </div>`;
    }
    window.ircCloseModal = function () { const h = document.getElementById('ircModalHost'); if (h) h.innerHTML = ''; };

    // Same deadlines as the script (icu_billing_tracker.py)
    const BILL_UNDER_DECREE_DAYS = 2, CONTINUATION_DAYS = 2, ADMIN_LETTER_DAYS = 1, MONEY_EPS = 0.005;

    const REQ_BUCKET = {
        pending:      ['bg-amber-100 text-amber-800',    'تحت الدراسة'],
        final:        ['bg-emerald-100 text-emerald-700', 'قرار نهائي'],
        admin_letter: ['bg-orange-100 text-orange-700',  'خطاب إداري'],
        cancelled:    ['bg-red-100 text-red-700',        'ملغي'],
    };

    const d10 = v => (v ? String(v).slice(0, 10) : null);
    const pct = (a, b) => (b > 0 ? Math.max(0, Math.min(100, (a / b) * 100)) : 0);
    const bar = (p, cls) => `<div class="h-2 bg-gray-200 rounded-full overflow-hidden"><div class="h-2 rounded-full ${cls}" style="width:${p.toFixed(1)}%"></div></div>`;
    const pill = (cls, txt) => `<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold ${cls}">${txt}</span>`;
    const secTitle = (icon, text, extra) => `<h4 class="font-bold text-sm text-slate-800 mt-6 mb-2 flex items-center gap-2 border-b pb-1"><i class="${icon} text-teal-600"></i>${text}${extra ? `<span class="mr-auto text-xs font-normal text-gray-500">${extra}</span>` : ''}</h4>`;
    const fld = (label, value, extra) => `<div class="bg-slate-50 rounded-lg px-3 py-2"><div class="text-[11px] text-gray-500 mb-0.5">${label}</div><div class="text-sm font-medium text-gray-800 break-words ${extra || ''}">${value == null || value === '' ? '—' : value}</div></div>`;
    const statCard = (label, val, sub, tone) => `<div class="border rounded-xl p-3 ${tone}"><div class="text-[11px] text-gray-600 mb-1">${label}</div><div class="text-lg font-extrabold leading-tight">${val}</div>${sub ? `<div class="text-[11px] text-gray-500 mt-1">${sub}</div>` : ''}</div>`;
    const miniTable = (heads, rows) => rows.length
        ? `<div class="overflow-x-auto"><table class="w-full text-xs text-right"><thead><tr>${heads.map(h => `<th class="p-2 bg-gray-100 text-gray-600">${h}</th>`).join('')}</tr></thead><tbody>${rows.map(c => `<tr class="border-b">${c.map(x => `<td class="p-2">${x}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
        : '<div class="text-xs text-gray-400 py-2">لا يوجد</div>';

    // State of a deadline: done on time / done late / overdue / still within the limit
    function dueBadge(due, done, today) {
        if (!due) return '';
        if (done) {
            const late = workDaysBetween(due, done);
            return late ? pill('bg-red-100 text-red-700', `تمت بتأخير ${late} يوم`) : pill('bg-emerald-100 text-emerald-700', 'تمت في الموعد');
        }
        if (due < today) return pill('bg-red-100 text-red-700', `متأخرة ${workDaysBetween(due, today)} يوم`);
        return pill('bg-blue-100 text-blue-700', 'ضمن المهلة');
    }

    // The script writes its notes / errors in English: show them in Arabic.
    function translateNote(text) {
        return String(text || '').split(/;\s*/).filter(Boolean).map(s => {
            s = s.trim(); let m;
            if ((m = s.match(/^request (\d+) is final but no decree number found yet$/))) return `الطلب ${m[1]} صدر فيه قرار نهائي ولم يُقرأ رقم القرار بعد`;
            if ((m = s.match(/^decree (\d+) details not read yet$/))) return `بيانات القرار ${m[1]} لم تُقرأ بعد`;
            if ((m = s.match(/^decree (\d+) page not readable$/))) return `تعذرت قراءة صفحة القرار ${m[1]}`;
            if ((m = s.match(/^decree (\d+) is unreachable on SMC \(flagged expired\) - its remaining balance (\S+) is excluded from coverage$/)))
                return `القرار ${m[1]} غير متاح على المجالس الطبية (مظلل باللون البرتقالي لتخطي فترة الصلاحية) - تم استبعاد رصيده المتبقي ${m[2]} من التغطية`;
            if ((m = s.match(/^receipts of decree (\d+) not readable$/))) return `تعذرت قراءة فواتير القرار ${m[1]}`;
            if ((m = s.match(/^details of request (\d+) not readable$/))) return `تعذرت قراءة تفاصيل الطلب ${m[1]}`;
            if ((m = s.match(/^facility of request (\d+) not readable$/))) return `تعذرت قراءة الجهة المعالجة للطلب ${m[1]}`;
            if (s === 'request list could not be read') return 'تعذرت قراءة قائمة الطلبات من المجالس الطبية';
            if (s === 'decree portal login failed') return 'تعذر الدخول إلى بوابة القرارات';
            if ((m = s.match(/^(\d+) request\(s\) after discharge not read yet/))) return `${m[1]} طلب بعد الخروج لم تُقرأ تفاصيله بعد - البحث عن طلبات العناية غير مكتمل ولن تُعتبر الحالة «بدون طلب» قبل قراءتها`;
            if ((m = s.match(/^decree request (.+) was found carrying admission date (\S+) while the admission module carries (\S+) \((\d+) day\(s\) apart\)$/)))
                return `${m[1].indexOf(',') >= 0 ? 'الطلبات' : 'الطلب'} ${m[1].replace(/,\s*/g, '، ')} مسجل${m[1].indexOf(',') >= 0 ? 'ة' : ''} على المجالس الطبية بتاريخ دخول ${fmtDate(m[2])} بينما تاريخ الدخول في النظام ${fmtDate(m[3])} (فرق ${m[4]} يوم)`;
            if ((m = s.match(/^different registered stay at Care Egypt: decree request (.+) carries SMC stay (\S+) to (\S+) while the admission module carries (\S+) to (\S+) \((.+), (.+)\)$/))) {
                const gap = t => { let g; if ((g = t.match(/^(\d+) day\(s\) apart at (admission|discharge)$/))) return `فرق ${g[1]} يوم عند ${g[2] === 'admission' ? 'الدخول' : 'الخروج'}`;
                    return t === 'admission unknown' ? 'تاريخ الدخول غير معروف' : t === 'discharge unknown' ? 'تاريخ الخروج غير معروف' : t; };
                const dt = x => x === '?' ? '؟' : fmtDate(x), many = m[1].indexOf(',') >= 0;
                return `إقامة مسجلة بشكل مختلف في «رعاية مصر»: ${many ? 'الطلبات' : 'الطلب'} ${m[1].replace(/,\s*/g, '، ')} مسجل${many ? 'ة' : ''} على المجالس الطبية بإقامة من ${dt(m[2])} إلى ${dt(m[3])} بينما النظام يحمل إقامة من ${fmtDate(m[4])} إلى ${fmtDate(m[5])} (${gap(m[6])}، ${gap(m[7])})`;
            }
            if ((m = s.match(/^decree request (.+) was filed (\d+) day\(s\) before the recorded discharge but within the (\d+)-day margin and is tracked as part of this stay$/)))
                return `${m[1].indexOf(',') >= 0 ? 'الطلبات' : 'الطلب'} ${m[1].replace(/,\s*/g, '، ')} قُدّم${m[1].indexOf(',') >= 0 ? 'ت' : ''} قبل تاريخ الخروج المسجل بـ ${m[2]} يوم لكن ضمن هامش ${m[3]} يوم، ويُتابع كجزء من هذه الإقامة`;
            if ((m = s.match(/^decree request (\S+) was filed (\d+) day\(s\) before the recorded discharge and its SMC stay dates could not be read - not counted$/)))
                return `الطلب ${m[1]} قُدّم قبل تاريخ الخروج المسجل بـ ${m[2]} يوم وتعذرت قراءة تواريخ الإقامة المسجلة عليه في المجالس الطبية - لم يُحتسب`;
            if ((m = s.match(/^ONE ICU stay: SMC holds (\S+) to (\S+) \((\d+) day\(s\)\) for the decree requests, while the admission module lists (\d+) periods (.+) \((\d+) day\(s\) altogether, (same length|SMC length differs by (\d+) day\(s\))\) - the requests are tracked under stay #(\d+) and the other period\(s\) are not tracked$/)))
                return `إقامة عناية واحدة: المجالس الطبية تسجل ${fmtDate(m[1])} إلى ${fmtDate(m[2])} (${m[3]} يوم) لطلبات القرارات، بينما النظام يسرد ${m[4]} فترات ${m[5].replace(/ to /g, ' إلى ')} (${m[6]} يوم إجمالًا، ${m[7] === 'same length' ? 'نفس المدة' : 'فرق المدة ' + m[8] + ' يوم'}) - تُتابع الطلبات على الإقامة رقم ${m[9]} ولا تُتابع الفترات الأخرى`;
            if ((m = s.match(/^SMC holds (\d+) different admission dates for ICU requests but the admission module holds only (\d+) period\(s\)$/)))
                return `يوجد على المجالس الطبية ${m[1]} تواريخ دخول مختلفة لطلبات العناية بينما النظام يحمل ${m[2]} فترة فقط`;
            return s;
        });
    }

    function buildDetailsHTML(r, reqs, decs, recs, billsRaw, bs) {
        const today = todayCairo();
        const eff = effective(r, today);
        const outD = d10(r.check_out_date), inD = d10(r.check_in_date);
        const stayDays = (inD && outD) ? Math.max(1, dayDiff(outD, inD)) : null;
        const billTotal = Number(r.bill_total) > 0 ? Number(r.bill_total) : 0;

        /* ---- app ICU bill(s) linked to this stay (icu-bill module) ---- */
        const stayObj = { admission_id: r.admission_id, patient_nid: digitsOnly(r.patient_nid), check_in_date: inD, check_out_date: outD };
        const myBills = billsRaw ? (matchBills([stayObj], billsRaw).get(r.admission_id) || []) : [];
        const lb = latestBillOf(myBills);

        /* ---- request chain (same ordering as the script) ---- */
        const chain = reqs.slice().sort((a, b) => String(a.request_date || '').localeCompare(String(b.request_date || ''))
            || (Number(digitsOnly(a.request_number)) || 0) - (Number(digitsOnly(b.request_number)) || 0));
        const nextOf = {}; chain.forEach((q, i) => { nextOf[q.request_number] = chain[i + 1] || null; });
        const reqByNum = {}; chain.forEach(q => { reqByNum[q.request_number] = q; });
        const decByReq = {}; decs.forEach(d => { if (d.request_number) decByReq[d.request_number] = d; });

        /* ---- decrees, allocation to the bill, billing and continuation (same rules as the script) ---- */
        const recsBy = {};
        recs.forEach(c => { (recsBy[c.decree_number] = recsBy[c.decree_number] || []).push(c); });
        const readable = decs.filter(d => d.decree_date && d.decree_value != null)
            .sort((a, b) => String(a.decree_date).localeCompare(String(b.decree_date)) || String(a.decree_number).localeCompare(String(b.decree_number)));
        const unreadDecs = decs.filter(d => !(d.decree_date && d.decree_value != null));
        let covered = 0;
        const dc = readable.map((d, idx) => {
            const rawValue = Number(d.decree_value) || 0;
            const list = (recsBy[d.decree_number] || []).slice().sort((a, b) => String(a.registered_on || '9999').localeCompare(String(b.registered_on || '9999')) || String(a.receipt_id).localeCompare(String(b.receipt_id)));
            const counted = list.filter(c => c.counted !== false);
            /* UNREACHABLE decree (orange on SMC: validity exceeded, page cannot be opened, nothing can be billed under it):
               the balance SMC still shows is never available, so only what was already billed counts (same rule as the script) */
            const dead = d.unreachable === true;
            const portalLeft = d.value_left != null && d.value_left !== '' ? Number(d.value_left) : null;
            const deadUsed = portalLeft != null ? rawValue - portalLeft : (counted.reduce((s, c) => s + (Number(c.value) || 0), 0) || Number(d.receipts_total) || 0);
            const value = dead ? Math.max(0, Math.min(rawValue, deadUsed)) : rawValue;
            const deadExcluded = dead ? Math.max(0, rawValue - value) : 0;
            const alloc = billTotal ? Math.min(value, Math.max(0, billTotal - covered)) : 0;
            covered += alloc;
            // SMC's own balance is the truth: billed = decree value - value left (receipt statuses do not matter)
            const leftNow = dead ? 0 : portalLeft;
            const hasLeft = leftNow != null;
            const consumed = hasLeft ? Math.max(0, Math.min(value, value - leftNow)) : null;
            const billed = hasLeft ? (billTotal ? Math.min(consumed, alloc) : consumed)
                : (list.length ? counted.reduce((s, c) => s + (Number(c.value) || 0), 0) : (Number(d.receipts_total) || 0));
            let doneOn = null, cum = 0;
            if (hasLeft) {
                if (alloc > MONEY_EPS && billed >= alloc - MONEY_EPS) {
                    const dated = list.map(c => d10(c.registered_on)).filter(Boolean).sort();
                    doneOn = dated.length ? dated[dated.length - 1] : d10(d.decree_date);
                }
            } else if (alloc > MONEY_EPS) for (const c of counted) { cum += Number(c.value) || 0; if (cum >= alloc - MONEY_EPS) { doneOn = d10(c.registered_on); break; } }
            const dueBill = addWorkDays(d10(d.decree_date), BILL_UNDER_DECREE_DAYS);
            let cont = null;
            if (billTotal && covered < billTotal - MONEY_EPS) {
                const nx = nextOf[d.request_number] || null;
                cont = { needed: billTotal - covered, due: addWorkDays(d10(d.decree_date), CONTINUATION_DAYS), nextReq: nx, nextDec: nx ? (decByReq[nx.request_number] || null) : null };
            }
            return { d, idx, value, rawValue, dead, deadExcluded, portalLeft, alloc, list, billed, doneOn, dueBill, left: hasLeft ? Math.max(0, leftNow) : Math.max(0, value - billed),
                     unbilled: Math.max(0, alloc - billed), excess: Math.max(0, value - alloc), cont, coveredAfter: covered };
        });
        const sum = (arr, f) => arr.reduce((s, x) => s + f(x), 0);
        const totalDecree = sum(dc, x => x.value);
        const billedTotal = sum(dc, x => x.billed);
        const unusedBalance = sum(dc, x => x.left);
        const excessTotal = sum(dc, x => x.excess);
        const deadDecs = dc.filter(x => x.dead);
        const deadExcludedTotal = sum(deadDecs, x => x.deadExcluded);
        const unbilledUnder = sum(dc, x => x.unbilled);
        const remaining = billTotal ? Math.max(0, billTotal - covered) : null;

        /* ---- verdict ---- */
        let verdict, vTone;
        if (!billTotal) { verdict = 'لم تُنشأ فاتورة العناية في النظام بعد (أو قيمتها صفر)، لذلك لا يمكن مقارنة القرارات بقيمة الفاتورة.'; vTone = 'bg-red-50 border-red-300 text-red-800'; }
        else if (!dc.length) { verdict = 'لا يوجد قرار نهائي صادر بعد لهذه الحالة. قيمة الفاتورة كاملة (' + money(billTotal) + ') غير مغطاة بقرار.'; vTone = 'bg-amber-50 border-amber-300 text-amber-800'; }
        else if (remaining <= MONEY_EPS && unbilledUnder <= MONEY_EPS) { verdict = 'قيمة الفاتورة مغطاة بالكامل بالقرارات الصادرة، وتمت فوترة كامل المخصص لها على المجالس الطبية.'; vTone = 'bg-emerald-50 border-emerald-300 text-emerald-800'; }
        else if (remaining <= MONEY_EPS) { verdict = 'قيمة الفاتورة مغطاة بالكامل بالقرارات الصادرة، ويتبقى ' + money(unbilledUnder) + ' من المخصص لها لم يُفوتر بعد على المجالس الطبية.'; vTone = 'bg-blue-50 border-blue-300 text-blue-800'; }
        else { verdict = 'القرارات الصادرة تغطي ' + money(covered) + ' فقط من الفاتورة، ويتبقى ' + money(remaining) + ' غير مغطى بقرار — مطلوب طلب استكمال' + (unbilledUnder > MONEY_EPS ? '، كما يتبقى ' + money(unbilledUnder) + ' من المخصص للفوترة تحت القرارات الحالية' : '') + '.'; vTone = 'bg-amber-50 border-amber-300 text-amber-800'; }

        /* ---- header ---- */
        const stageTxt = r.manual_status ? (r.manual_status === 'waived' ? 'متابعة موقوفة (إجراء يدوي)' : 'مغلق (إجراء يدوي) - تم التحصيل') : (STAGE_LABELS[normStage(r)] || normStage(r) || '—');
        const header = `
            <div class="flex justify-between items-start mb-3">
                <div>
                    <h3 class="text-lg font-bold flex items-center gap-2 flex-wrap">${esc(r.patient_name || '')} ${badge(eff)}</h3>
                    <div class="text-xs text-gray-500 mt-1">الرقم القومي: ${nidBtn(r.patient_nid)}</div>
                </div>
                <button onclick="ircCloseModal()" class="text-gray-400 hover:text-gray-700 text-xl"><i class="ri-close-line"></i></button>
            </div>
            <div class="grid grid-cols-2 md:grid-cols-4 gap-2">
                ${fld('تاريخ الدخول', fmtDate(inD))}
                ${fld('تاريخ الخروج', fmtDate(outD))}
                ${fld('مدة الإقامة', stayDays != null ? stayDays + ' يوم' : '—')}
                ${fld('نوع الخروج', esc(r.departure_type || ''))}
                ${fld('المرحلة الحالية', esc(stageTxt))}
                ${fld('الاستحقاق التالي', r.next_due_date ? `${fmtDate(r.next_due_date)}${normDueStage(r) ? ' - ' + esc(STAGE_LABELS[normDueStage(r)] || normDueStage(r)) : ''}` : '—')}
                ${fld('أيام التأخير الجارية', delayOf(r, today) ? `<b class="text-red-600">${delayOf(r, today)}</b>` : '0')}
                ${fld('آخر مراجعة آلية', r.last_checked_at ? `${fmtDateTime(r.last_checked_at)} ${r.last_check_ok === false ? pill('bg-amber-100 text-amber-700', 'غير مكتملة') : ''}` : '—')}
            </div>`;

        /* ---- notices ---- */
        const notes = translateNote(r.last_check_note);
        const notices = [
            r._unchecked ? '<div class="bg-blue-50 border border-blue-200 rounded-lg p-2 text-xs">هذه الحالة بانتظار أول مراجعة آلية على المجالس الطبية؛ لذلك لا تتوفر بعد بيانات الطلبات والقرارات، والمعروض هنا بيانات النظام فقط.</div>' : '',
            r._live ? '<div class="bg-teal-50 border border-teal-200 rounded-lg p-2 text-xs">تم تحديث بيانات الإقامة/الفاتورة الآن من النظام بعد آخر مراجعة آلية، وستُؤكَّد في المراجعة الآلية القادمة.</div>' : '',
            notes.length ? `<div class="bg-amber-50 border border-amber-200 rounded-lg p-2 text-xs"><div class="font-semibold mb-1">ملاحظات المراجعة الآلية</div><ul class="list-disc pr-5 space-y-0.5">${notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul></div>` : '',
            deadDecs.length ? `<div class="bg-orange-50 border-2 border-orange-400 rounded-lg p-2 text-xs text-orange-900"><div class="font-semibold mb-1"><i class="ri-error-warning-line"></i> ${deadDecs.length === 1 ? 'قرار غير متاح' : deadDecs.length + ' قرارات غير متاحة'} على المجالس الطبية - مستبعد من الرصيد المتبقي والتغطية</div><div>${deadDecs.map(x => `القرار <b>${esc(x.d.decree_number)}</b>: ${x.portalLeft != null ? 'الرصيد الظاهر على البوابة ' + money(x.portalLeft) + ' ' : ''}لا يُحتسب`).join(' · ')}. إجمالي المستبعد <b>${money(deadExcludedTotal)}</b>. السبب: القرار مظلل باللون البرتقالي (تخطى فترة الصلاحية) فلا يمكن فتحه ولا الفوترة عليه، لذلك يُحتسب منه فقط ما سبقت فوترته وتعود قيمة الاستبعاد إلى المبلغ غير المغطى.</div></div>` : '',
            r.manual_status ? `<div class="bg-gray-50 border rounded-lg p-2 text-xs">إجراء يدوي: <b>${r.manual_status === 'waived' ? 'إيقاف المتابعة' : 'إغلاق - تم التحصيل'}</b> بواسطة ${esc(r.manual_by || '')} في ${fmtDateTime(r.manual_at)} - ${esc(r.manual_reason || '')}</div>` : '',
        ].filter(Boolean);

        /* ---- financial summary ---- */
        const diff = (v) => { const x = Math.round((v - billTotal) * 100) / 100; return x === 0 ? '<span class="text-emerald-700">مطابق</span>' : (x > 0 ? `<span class="text-blue-700">+${money(x)}</span>` : `<span class="text-red-600">${money(x)}</span>`); };
        const finance = `
            ${secTitle('ri-scales-3-line', 'الملخص المالي ومقارنة الفاتورة بالقرارات')}
            <div class="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-2">
                ${statCard('قيمة فاتورة العناية (بالنظام)', billTotal ? money(billTotal) : '—', lb ? 'فاتورة ' + esc(lb.bill_number || '') : 'لا توجد فاتورة', 'bg-indigo-50 border-indigo-200 text-indigo-800')}
                ${statCard('إجمالي قيم القرارات الصادرة', dc.length ? money(totalDecree) : '—', dc.length + ' قرار' + (deadDecs.length ? ' · ' + deadDecs.length + ' غير متاح (محتسب المُفوتر فقط)' : ''), 'bg-sky-50 border-sky-200 text-sky-800')}
                ${statCard('المغطى بالقرارات من الفاتورة', billTotal ? money(covered) : '—', billTotal ? pct(covered, billTotal).toFixed(0) + '% من الفاتورة' : '', 'bg-emerald-50 border-emerald-200 text-emerald-800')}
                ${statCard('المُفوتر على المجالس الطبية تحت القرارات', dc.length ? money(billedTotal) : '—', dc.length ? sum(dc, x => x.list.filter(c => c.counted !== false).length) + ' فاتورة محتسبة' : '', 'bg-teal-50 border-teal-200 text-teal-800')}
                ${statCard('رصيد القرارات المتبقي (لم يُفوتر)', dc.length ? money(unusedBalance) : '—', [excessTotal > MONEY_EPS ? 'منه ' + money(excessTotal) + ' زيادة عن قيمة الفاتورة' : '', deadExcludedTotal > MONEY_EPS ? 'مستبعد ' + money(deadExcludedTotal) + ' (قرار غير متاح)' : ''].filter(Boolean).join(' · '), 'bg-purple-50 border-purple-200 text-purple-800')}
                ${statCard('المتبقي للتغطية (استكمال)', remaining == null ? '—' : money(remaining), remaining > MONEY_EPS ? 'يلزم طلب استكمال' : (remaining === 0 ? 'لا يلزم استكمال' : ''), remaining > MONEY_EPS ? 'bg-amber-50 border-amber-300 text-amber-800' : 'bg-gray-50 border-gray-200 text-gray-700')}
            </div>
            <div class="grid md:grid-cols-2 gap-4 mt-3">
                <div><div class="flex justify-between text-[11px] text-gray-600 mb-1"><span>نسبة تغطية الفاتورة بالقرارات</span><span>${billTotal ? pct(covered, billTotal).toFixed(0) : 0}%</span></div>${bar(pct(covered, billTotal), 'bg-emerald-500')}</div>
                <div><div class="flex justify-between text-[11px] text-gray-600 mb-1"><span>نسبة الفوترة على المجالس الطبية من قيمة الفاتورة</span><span>${billTotal ? pct(billedTotal, billTotal).toFixed(0) : 0}%</span></div>${bar(pct(billedTotal, billTotal), 'bg-teal-500')}</div>
            </div>
            <div class="border rounded-xl p-3 mt-3 text-sm font-medium ${vTone}">${verdict}</div>
            ${billTotal ? `<div class="mt-3">${miniTable(['البند', 'القيمة', 'الفرق عن فاتورة النظام'], [
                ['فاتورة العناية في النظام', money(billTotal), '—'],
                ['إجمالي القرارات الصادرة', money(totalDecree), dc.length ? diff(totalDecree) : '—'],
                ['المغطى فعلياً بالقرارات', money(covered), diff(covered)],
                ['المُفوتر على المجالس الطبية', money(billedTotal), dc.length ? diff(billedTotal) : '—'],
            ])}</div>` : ''}`;

        /* ---- app ICU bill ---- */
        let billHtml;
        if (billsRaw === null) billHtml = '<div class="text-xs text-red-600">تعذرت قراءة فواتير العناية من النظام.</div>';
        else if (!lb) billHtml = '<div class="bg-red-50 border border-red-200 rounded-lg p-3 text-xs text-red-700">لا توجد فاتورة عناية محفوظة في النظام لهذه الإقامة.</div>';
        else {
            const lines = Array.isArray(lb.services) ? lb.services : [];
            const linesSum = lines.reduce((s, l) => s + (Number(l.value) || 0), 0);
            const sf = d10(lb.stay_from), st = d10(lb.stay_to);
            const flag = (a, b) => (a && b && a !== b) ? ` <span class="text-amber-600" title="يختلف عن تاريخ الإقامة المسجل">⚠ فرق ${Math.abs(dayDiff(a, b))} يوم</span>` : '';
            billHtml = `
                <div class="grid grid-cols-2 md:grid-cols-4 gap-2">
                    ${fld('رقم الفاتورة', esc(lb.bill_number || ''))}
                    ${fld('إجمالي الفاتورة', `<b class="text-emerald-700">${money(lb.grand_total)}</b>`)}
                    ${fld('تاريخ طباعة الفاتورة', fmtDate(lb.bill_date))}
                    ${fld('الحالة المالية للفاتورة', esc(lb.financial_state || ''))}
                    ${fld('بداية الإقامة بالفاتورة', fmtDate(sf) + flag(sf, inD))}
                    ${fld('نهاية الإقامة بالفاتورة', fmtDate(st) + flag(st, outD))}
                    ${fld('أيام الإقامة بالفاتورة', lb.stay_days != null ? esc(lb.stay_days) + ' يوم' : '—')}
                    ${fld('أول حفظ', `${fmtDateTime(lb.created_at)}<div class="text-[11px] text-gray-500">${esc(lb.created_by || '')}</div>`)}
                    ${fld('آخر تعديل', lb.updated_at && lb.updated_at !== lb.created_at ? `${fmtDateTime(lb.updated_at)}<div class="text-[11px] text-gray-500">${esc(lb.updated_by || '')}</div>` : '—')}
                </div>
                <div class="mt-3">${miniTable(['#', 'البند', 'القيمة'], lines.map((l, i) => [i + 1, esc(l.name || ''), money(l.value)]))}</div>
                ${lines.length ? `<div class="flex justify-between text-xs mt-1 px-2"><span class="text-gray-500">مجموع البنود</span><b>${money(linesSum)}</b></div>` : ''}
                ${lines.length && Math.abs(linesSum - (Number(lb.grand_total) || 0)) > MONEY_EPS ? '<div class="text-xs text-red-600 mt-1">⚠ مجموع البنود لا يساوي إجمالي الفاتورة المحفوظ.</div>' : ''}
                ${myBills.length > 1 ? `<div class="mt-3 text-xs text-amber-700 font-semibold">يوجد ${myBills.length} فواتير مطابقة لهذه الإقامة؛ المعتمدة في المقارنة هي الأحدث:</div>${miniTable(['رقم الفاتورة', 'الإجمالي', 'تاريخ الحفظ', 'آخر تعديل'], myBills.slice().reverse().map(b => [esc(b.bill_number || ''), money(b.grand_total), fmtDateTime(b.created_at), b.updated_at ? fmtDateTime(b.updated_at) : '—']))}` : ''}`;
        }

        /* ---- timeline ---- */
        const ev = [];
        const addEv = (date, title, sub, tone) => { if (date) ev.push({ date: d10(date), title, sub: sub || '', tone, i: ev.length }); };
        const dot = { blue: 'bg-blue-500', green: 'bg-emerald-500', red: 'bg-red-500', amber: 'bg-amber-500', gray: 'bg-gray-400' };
        addEv(inD, 'دخول العناية المركزة', '', 'blue');
        addEv(outD, 'الخروج من العناية المركزة', esc(r.departure_type || ''), 'blue');
        const dueFirst = outD ? addWorkDays(outD, BILL_DAYS_AFTER_DISCHARGE) : null;
        addEv(dueFirst, 'الموعد النهائي لإنشاء الفاتورة وتقديم طلب القرار', 'بعد ' + BILL_DAYS_AFTER_DISCHARGE + ' أيام عمل من الخروج', 'gray');
        if (r.bill_created_on) { const late = workDaysBetween(dueFirst, d10(r.bill_created_on)); addEv(r.bill_created_on, 'إنشاء فاتورة العناية ' + esc(r.icu_bill_number || ''), late ? 'بتأخير ' + late + ' يوم' : 'في الموعد', late ? 'red' : 'green'); }
        chain.forEach((q, i) => {
            const late = i === 0 ? workDaysBetween(dueFirst, d10(q.request_date)) : 0;
            addEv(q.request_date, (i === 0 ? 'تقديم طلب القرار الأول رقم ' : 'تقديم الطلب رقم ') + esc(q.request_number), late ? 'بتأخير ' + late + ' يوم' : '', late ? 'red' : 'blue');
            const b = REQ_BUCKET[q.status_bucket] || REQ_BUCKET.pending;
            if (q.status_bucket !== 'pending' && q.status_seen_on) addEv(q.status_seen_on, 'رد المجالس الطبية على الطلب ' + esc(q.request_number) + ': ' + b[1], esc(q.status_text || ''), q.status_bucket === 'final' ? 'green' : (q.status_bucket === 'cancelled' ? 'red' : 'amber'));
            if (q.status_bucket === 'admin_letter') {
                const ld = d10(q.letter_date || q.status_seen_on || q.request_date), dueL = ld ? addWorkDays(ld, ADMIN_LETTER_DAYS) : null, nx = nextOf[q.request_number];
                addEv(dueL, 'الموعد النهائي للرد على الخطاب الإداري (الطلب ' + esc(q.request_number) + ')', nx ? 'تم بطلب جديد بتاريخ ' + fmtDate(nx.request_date) : 'لم يُقدَّم طلب جديد', nx && d10(nx.request_date) <= dueL ? 'green' : (nx ? 'red' : (dueL < today ? 'red' : 'amber')));
            }
        });
        dc.forEach(x => {
            addEv(x.d.decree_date, 'صدور القرار رقم ' + esc(x.d.decree_number), 'قيمة القرار ' + money(x.value), 'green');
            addEv(x.dueBill, 'الموعد النهائي لفوترة الخدمات تحت القرار ' + esc(x.d.decree_number), x.alloc > MONEY_EPS ? (x.doneOn ? 'اكتملت الفوترة ' + fmtDate(x.doneOn) : 'المخصص ' + money(x.alloc) + ' - المُفوتر ' + money(x.billed)) : 'لا يوجد مبلغ مخصص من الفاتورة لهذا القرار', 'gray');
            x.list.forEach(c => addEv(c.registered_on, 'تسجيل فاتورة ' + esc(c.receipt_id) + ' على القرار ' + esc(x.d.decree_number), money(c.value) + (c.counted === false ? ' - مرفوضة (غير محتسبة)' : ''), c.counted === false ? 'red' : 'green'));
            if (x.cont) addEv(x.cont.due, 'الموعد النهائي لطلب الاستكمال بعد القرار ' + esc(x.d.decree_number), 'المطلوب استكماله ' + money(x.cont.needed) + (x.cont.nextReq ? ' - قُدِّم الطلب ' + fmtDate(x.cont.nextReq.request_date) : ' - لم يُقدَّم بعد'), x.cont.nextReq ? (d10(x.cont.nextReq.request_date) <= x.cont.due ? 'green' : 'red') : (x.cont.due < today ? 'red' : 'amber'));
        });
        ev.sort((a, b) => a.date.localeCompare(b.date) || a.i - b.i);
        const timeline = `<div class="border-r-2 border-gray-200 mr-2">${ev.map(e => `
            <div class="relative pr-5 pb-3">
                <span class="${dot[e.tone]}" style="position:absolute;right:-7px;top:5px;width:12px;height:12px;border-radius:9999px;border:2px solid #fff"></span>
                <div class="text-[11px] text-gray-500">${fmtDate(e.date)}</div>
                <div class="text-sm font-medium text-gray-800">${e.title}</div>
                ${e.sub ? `<div class="text-xs text-gray-500">${e.sub}</div>` : ''}
            </div>`).join('')}</div>`;

        /* ---- requests ---- */
        const reqHtml = chain.length ? chain.map((q, i) => {
            const b = REQ_BUCKET[q.status_bucket] || REQ_BUCKET.pending;
            const dec = decByReq[q.request_number] || null;
            const lateFirst = i === 0 ? workDaysBetween(dueFirst, d10(q.request_date)) : 0;
            const sFrom = d10(q.smc_stay_from), sTo = d10(q.smc_stay_to);
            const mism = (a, c) => (a && c && a !== c) ? ` <span class="text-amber-600">⚠ يختلف عن النظام (${fmtDate(c)})</span>` : '';
            const respDays = (q.status_seen_on && q.request_date) ? dayDiff(d10(q.status_seen_on), d10(q.request_date)) : null;
            return `
            <div class="border rounded-xl p-3 mb-3">
                <div class="flex flex-wrap items-center gap-2 mb-2">
                    <span class="font-bold text-sm">طلب رقم ${esc(q.request_number)}</span>
                    ${i === 0 ? pill('bg-slate-200 text-slate-700', 'الطلب الأول') : pill('bg-slate-200 text-slate-700', 'طلب لاحق / استكمال')}
                    ${pill(b[0], b[1])}
                    ${q.is_icu === false ? pill('bg-gray-200 text-gray-700', 'ليس عناية مركزة') : ''}
                    ${lateFirst ? pill('bg-red-100 text-red-700', 'قُدِّم بتأخير ' + lateFirst + ' يوم') : ''}
                </div>
                <div class="grid grid-cols-2 md:grid-cols-4 gap-2">
                    ${fld('تاريخ تقديم الطلب', fmtDate(q.request_date))}
                    ${fld('حالة الطلب على المجالس الطبية', esc(q.status_text || ''))}
                    ${fld('أول رصد لهذه الحالة', q.status_seen_on ? fmtDate(q.status_seen_on) + (respDays != null && respDays >= 0 ? `<div class="text-[11px] text-gray-500">بعد ${respDays} يوم من التقديم</div>` : '') : '—')}
                    ${fld('الجهة المعالجة', esc(q.facility || ''))}
                    ${fld('دخول العناية على المجالس الطبية', fmtDate(sFrom) + mism(sFrom, inD))}
                    ${fld('خروج العناية على المجالس الطبية', fmtDate(sTo) + mism(sTo, outD))}
                    ${fld('رقم القرار', q.decree_number ? esc(q.decree_number) : '—')}
                    ${fld('قيمة القرار', dec && dec.decree_value != null ? `<b class="text-sky-700">${money(dec.decree_value)}</b>${dec.decree_date ? `<div class="text-[11px] text-gray-500">صدر ${fmtDate(dec.decree_date)}</div>` : ''}` : (q.status_bucket === 'final' ? '<span class="text-amber-600">لم تُقرأ بعد</span>' : '—'))}
                    ${q.status_bucket === 'admin_letter' ? fld('تاريخ الخطاب الإداري', q.letter_date ? fmtDate(q.letter_date) : '<span class="text-amber-600">غير معروف</span>') : ''}
                    ${fld('آخر قراءة للطلب', q.last_checked_at ? fmtDateTime(q.last_checked_at) : '—')}
                </div>
                ${q.letter_text ? `<div class="mt-2 bg-orange-50 border border-orange-200 rounded-lg p-2 text-xs"><div class="font-semibold text-orange-800 mb-1">نص الخطاب الإداري</div><div class="whitespace-pre-line max-h-40 overflow-y-auto">${esc(q.letter_text)}</div></div>` : ''}
            </div>`;
        }).join('') : '<div class="text-xs text-gray-400 py-2">لا توجد طلبات قرار مسجلة لهذه الحالة بعد.</div>';

        /* ---- decrees + receipts + continuation ---- */
        const decHtml = (dc.length || unreadDecs.length) ? dc.map(x => {
            const d = x.d;
            const src = reqByNum[d.request_number];
            const isCont = x.idx > 0;
            const billSt = x.alloc > MONEY_EPS ? dueBadge(x.dueBill, x.doneOn, today) : pill('bg-gray-200 text-gray-600', 'لا مبلغ مخصص');
            return `
            <div class="${x.dead ? 'border-2 border-orange-400 bg-orange-50' : 'border'} rounded-xl p-3 mb-3">
                <div class="flex flex-wrap items-center gap-2 mb-2">
                    <span class="font-bold text-sm">قرار رقم ${esc(d.decree_number)}</span>
                    ${pill(isCont ? 'bg-purple-100 text-purple-700' : 'bg-slate-200 text-slate-700', isCont ? 'قرار استكمال' : 'القرار الأول')}
                    ${x.dead ? pill('bg-orange-500 text-white', 'قرار غير متاح - مستبعد') : billSt}
                </div>
                ${x.dead ? `<div class="mb-2 text-xs text-orange-900 bg-orange-100 border border-orange-300 rounded-lg p-2">
                    هذا القرار مظلل <b>باللون البرتقالي</b> على المجالس الطبية (تخطى فترة الصلاحية)${d.unreachable_since ? ' منذ ' + fmtDate(d.unreachable_since) : ''}؛ لا يمكن فتحه ولا الفوترة تحته.
                    ${x.portalLeft != null ? `الرصيد الظاهر على البوابة (<b>${money(x.portalLeft)}</b>) <b>مستبعد</b> من الرصيد المتبقي ومن التغطية،` : ''} والمحتسب فقط ما سبقت فوترته (<b>${money(x.value)}</b> من ${money(x.rawValue)}).
                </div>` : ''}
                <div class="grid grid-cols-2 md:grid-cols-4 gap-2">
                    ${fld('تاريخ صدور القرار', fmtDate(d.decree_date))}
                    ${fld('قيمة القرار', x.dead ? `<b class="text-sky-700">${money(x.value)}</b><div class="text-[11px] text-orange-700">الأصلية ${money(x.rawValue)} (المحتسب المُفوتر فقط)</div>` : `<b class="text-sky-700">${money(x.value)}</b>`)}
                    ${fld('صادر عن الطلب', d.request_number ? esc(d.request_number) + (src ? ` <span class="text-[11px] text-gray-500">(${fmtDate(src.request_date)})</span>` : '') : '—')}
                    ${fld('الإجراء', esc(d.procedure_text || ''))}
                    ${fld('المخصص من فاتورة العناية', billTotal ? money(x.alloc) : '—')}
                    ${fld('المُفوتر على المجالس الطبية', money(x.billed))}
                    ${fld('الرصيد المتبقي في القرار', x.dead ? `<span class="line-through text-gray-400">${x.portalLeft != null ? money(x.portalLeft) : '—'}</span> <span class="text-orange-700 font-semibold">مستبعد</span>` : `<b class="${x.left > MONEY_EPS ? 'text-purple-700' : 'text-gray-500'}">${money(x.left)}</b>`)}
                    ${fld('زيادة عن قيمة الفاتورة', x.excess > MONEY_EPS ? `<span class="text-blue-700">${money(x.excess)}</span>` : '0.00')}
                    ${fld('موعد فوترة الخدمات', fmtDate(x.dueBill))}
                    ${fld('تاريخ اكتمال الفوترة', x.doneOn ? fmtDate(x.doneOn) : (x.alloc > MONEY_EPS ? '<span class="text-amber-600">لم تكتمل</span>' : '—'))}
                    ${fld('آخر قراءة للفواتير', d.receipts_checked_at ? fmtDateTime(d.receipts_checked_at) : '—')}
                </div>
                ${x.alloc > MONEY_EPS ? `<div class="mt-2"><div class="flex justify-between text-[11px] text-gray-600 mb-1"><span>المُفوتر من المخصص</span><span>${money(Math.min(x.billed, x.alloc))} من ${money(x.alloc)}</span></div>${bar(pct(x.billed, x.alloc), 'bg-teal-500')}</div>` : ''}
                <div class="mt-3">${miniTable(['رقم الفاتورة على المجالس الطبية', 'تاريخ التسجيل', 'القيمة', 'الحالة', 'محتسبة'],
                    x.list.map(c => [esc(c.receipt_id), fmtDate(c.registered_on), money(c.value), esc(c.status_text || c.status_code || ''), c.counted === false ? '<span class="text-red-600">لا (مرفوضة)</span>' : 'نعم']))}</div>
                ${x.cont ? `
                <div class="mt-3 bg-amber-50 border border-amber-300 rounded-lg p-2 text-xs">
                    <div class="font-semibold text-amber-800 mb-1">الاستكمال المطلوب بعد هذا القرار</div>
                    <div>المتبقي من الفاتورة بعد هذا القرار: <b>${money(x.cont.needed)}</b> · الموعد النهائي لطلب الاستكمال: <b>${fmtDate(x.cont.due)}</b>
                    ${x.cont.nextReq ? `· <span class="text-emerald-700 font-semibold">قُدِّم طلب الاستكمال رقم ${esc(x.cont.nextReq.request_number)} بتاريخ ${fmtDate(x.cont.nextReq.request_date)}</span> ${dueBadge(x.cont.due, d10(x.cont.nextReq.request_date), today)}
                        ${x.cont.nextDec && x.cont.nextDec.decree_value != null ? `· القرار الصادر عنه رقم ${esc(x.cont.nextDec.decree_number)} بقيمة <b>${money(x.cont.nextDec.decree_value)}</b>` : `· حالته على المجالس الطبية: ${esc((REQ_BUCKET[x.cont.nextReq.status_bucket] || REQ_BUCKET.pending)[1])}`}`
                        : `· <span class="text-red-600 font-semibold">لم يُقدَّم طلب الاستكمال بعد</span> ${dueBadge(x.cont.due, null, today)}`}</div>
                </div>` : ''}
            </div>`;
        }).join('') + unreadDecs.map(d => `<div class="border border-amber-300 bg-amber-50 rounded-xl p-3 mb-3 text-xs">القرار رقم <b>${esc(d.decree_number)}</b> - لم تُقرأ تاريخه/قيمته بعد من المجالس الطبية.</div>`).join('')
            : '<div class="text-xs text-gray-400 py-2">لا توجد قرارات صادرة لهذه الحالة بعد.</div>';

        /* ---- delay record ---- */
        const delayHtml = miniTable(['المرحلة', 'المرجع', 'الاستحقاق', 'تاريخ التنفيذ', 'أيام التأخير', 'الحالة', 'التبرير'],
            bs.map(b => [esc(STAGE_LABELS[b.stage] || b.stage), esc(b.ref || '—'), fmtDate(b.due_date), fmtDate(b.done_on),
                `<b class="${b.excused ? 'text-gray-400 line-through' : 'text-red-600'}">${b.delay_days}</b>`, b.status === 'open' ? 'قائم' : 'نُفّذ بعد الموعد',
                b.excused ? esc(b.excuse_reason || 'مبرَّر') : '—']));

        return `
            ${header}
            ${notices.length ? `<div class="space-y-2 mt-3">${notices.join('')}</div>` : ''}
            ${finance}
            ${secTitle('ri-file-list-3-line', 'فاتورة العناية المركزة في النظام', 'من وحدة فاتورة العناية')}
            ${billHtml}
            ${secTitle('ri-route-line', 'المسار الزمني للحالة')}
            ${timeline}
            ${secTitle('ri-mail-send-line', 'طلبات القرار على المجالس الطبية', chain.length + ' طلب')}
            ${reqHtml}
            ${secTitle('ri-government-line', 'القرارات الصادرة والفوترة تحتها', dc.length + ' قرار')}
            ${decHtml}
            ${secTitle('ri-alarm-warning-line', 'التأخيرات المسجلة', bs.length + ' سجل')}
            ${delayHtml}
            <div class="flex justify-end mt-5"><button onclick="ircCloseModal()" class="px-4 py-2 border rounded-lg text-sm hover:bg-gray-50">إغلاق</button></div>`;
    }

    window.ircDetails = async function (admId) {
        const r = _rows.find(x => x.admission_id === admId);
        if (!r) return;
        modal('<div class="text-center text-gray-400 py-10"><i class="ri-loader-4-line animate-spin text-2xl"></i></div>');
        try {
            const nid = digitsOnly(r.patient_nid);
            const [reqs, decs, recs, bills] = await Promise.all([
                fetchWhere('icu_stay_requests', `admission_id=eq.${admId}`, 'request_date.asc'),
                fetchWhere('icu_stay_decrees', `admission_id=eq.${admId}`, 'decree_date.asc'),
                fetchWhere('icu_stay_receipts', `admission_id=eq.${admId}`, 'registered_on.asc'),
                nid ? fetchWhere('icu_bills', `patient_nid=eq.${encodeURIComponent(nid)}`, 'created_at.asc').then(x => x.filter(b => b.bill_type !== 'continuation')).catch(() => null) : Promise.resolve([]),
            ]);
            const bs = _breaches.filter(b => b.admission_id === admId);
            modal(buildDetailsHTML(r, reqs, decs, recs, bills, bs), true);
        } catch (err) {
            modal(`<div class="text-red-500 text-sm">${esc(err.message)}</div><button onclick="ircCloseModal()" class="mt-3 px-3 py-1 border rounded">إغلاق</button>`);
        }
    };

    /* ─── manual close / waive ──────────────────────────────────────────────── */
    window.ircOverride = function (admId) {
        const r = _rows.find(x => x.admission_id === admId);
        if (!r || !canAct()) return;
        if (r._unchecked) { toast('يتاح إغلاق الحالة بعد إتمام أول مراجعة آلية لها', 'info'); return; }
        modal(`
            <h3 class="text-lg font-bold mb-1">إغلاق الحالة / تم التحصيل</h3>
            <p class="text-xs text-gray-500 mb-4">${esc(r.patient_name || '')} - ${nidBtn(r.patient_nid)}. التأخيرات المسجلة سابقاً تبقى في السجل ولا تتغير.</p>
            <label class="block text-xs font-semibold mb-1">الإجراء</label>
            <select id="ircOvStatus" class="w-full p-2 border rounded-lg text-sm mb-3">
                <option value="closed">إغلاق الحالة - تم التحصيل</option>
                <option value="waived" ${r.manual_status === 'waived' ? 'selected' : ''}>إيقاف المتابعة (استبعاد هذه الحالة من المتابعة)</option>
                ${r.manual_status ? '<option value="">إلغاء الإجراء اليدوي</option>' : ''}
            </select>
            <label class="block text-xs font-semibold mb-1">السبب (إلزامي)</label>
            <textarea id="ircOvReason" rows="3" class="w-full p-2 border rounded-lg text-sm mb-4">${esc(r.manual_reason || '')}</textarea>
            <div class="flex gap-2 justify-end">
                <button onclick="ircCloseModal()" class="px-4 py-2 border rounded-lg text-sm">إلغاء</button>
                <button onclick="ircSaveOverride(${Number(admId)})" class="px-4 py-2 bg-teal-600 text-white rounded-lg text-sm font-semibold">حفظ</button>
            </div>`);
    };
    window.ircSaveOverride = async function (admId) {
        const status = document.getElementById('ircOvStatus').value;
        const reason = document.getElementById('ircOvReason').value.trim();
        if (status && !reason) { toast('يرجى كتابة السبب', 'error'); return; }
        const body = status
            ? { manual_status: status, manual_reason: reason, manual_by: currentUserName(), manual_at: new Date().toISOString() }
            : { manual_status: null, manual_reason: null, manual_by: null, manual_at: null };
        try {
            await patchRow('icu_stay_tracking', `admission_id=eq.${admId}`, body);
            const r = _rows.find(x => x.admission_id === admId);
            if (r) Object.assign(r, body);
            ircCloseModal();
            renderCards();
            ircApplyFilters();
            if (window.icuRecovery) window.icuRecovery.load();      // a close / undo changes the outdated list
            toast('✅ تم الحفظ', 'success');
        } catch (err) {
            toast('❌ تعذر الحفظ: ' + err.message, 'error');
        }
    };

    /* ─── breaches tab ──────────────────────────────────────────────────────── */
    function stayOf(id) { return _rows.find(r => r.admission_id === id) || {}; }

    window.ircApplyBreachFilters = function () {
        const q = (document.getElementById('ircBSearch')?.value || '').trim().toLowerCase();
        const sg = document.getElementById('ircBStage')?.value || '';
        const st = document.getElementById('ircBStatus')?.value || '';
        _breachFiltered = _breaches.filter(b => {
            const s = stayOf(b.admission_id);
            if (q && !`${s.patient_name || ''} ${s.patient_nid || ''} ${b.ref || ''}`.toLowerCase().includes(q)) return false;
            if (sg && b.stage !== sg) return false;
            if (st === 'open' && b.status !== 'open') return false;
            if (st === 'resolved' && b.status !== 'resolved') return false;
            if (st === 'excused' && !b.excused) return false;
            if (st === 'unexcused' && b.excused) return false;
            return true;
        });
        _bPage = 1;
        renderBreaches();
    };

    function renderBreaches() {
        const host = document.getElementById('ircBreachTable');
        if (!host) return;
        // adherence summary per stage (unexcused only count against the user)
        const per = {};
        _breaches.forEach(b => {
            const o = per[b.stage] || (per[b.stage] = { n: 0, ex: 0, days: 0 });
            o.n++; if (b.excused) o.ex++; else o.days += b.delay_days || 0;
        });
        document.getElementById('ircBreachSummary').innerHTML = Object.keys(per).length
            ? `<div class="grid grid-cols-2 md:grid-cols-4 gap-2">${Object.keys(per).map(k => `
                <div class="border rounded-lg p-2 text-xs">
                    <div class="font-semibold">${esc(STAGE_LABELS[k] || k)}</div>
                    <div class="text-gray-600">${per[k].n} تأخير · ${per[k].ex} مبرَّر</div>
                    <div class="text-red-600 font-bold">${per[k].days} يوم (غير مبرَّر)</div>
                </div>`).join('')}</div>` : '';
        document.getElementById('ircBCount').textContent = `${_breachFiltered.length} سجل`;
        if (!_breachFiltered.length) {
            host.innerHTML = '<div class="text-center text-gray-400 py-12 text-sm">لا توجد تأخيرات مسجلة</div>';
            document.getElementById('ircBreachPager').innerHTML = '';
            return;
        }
        const pages = Math.ceil(_breachFiltered.length / PAGE_SIZE);
        _bPage = Math.max(1, Math.min(_bPage, pages));
        const slice = _breachFiltered.slice((_bPage - 1) * PAGE_SIZE, _bPage * PAGE_SIZE);
        const act = canAct();
        host.innerHTML = `
        <div class="overflow-x-auto">
        <table class="w-full text-sm text-right">
            <thead class="bg-gray-100 text-gray-600 text-xs"><tr>
                <th class="p-2">المريض</th><th class="p-2">المرحلة</th><th class="p-2">المرجع</th>
                <th class="p-2">الاستحقاق</th><th class="p-2">تاريخ التنفيذ</th><th class="p-2">أيام التأخير</th>
                <th class="p-2">الحالة</th><th class="p-2">تاريخ الرصد</th><th class="p-2">التبرير</th><th class="p-2"></th>
            </tr></thead>
            <tbody>
            ${slice.map(b => {
                const s = stayOf(b.admission_id);
                return `<tr class="border-b hover:bg-gray-50">
                    <td class="p-2"><div class="font-semibold">${esc(s.patient_name || '—')}</div><div class="text-xs text-gray-500">${nidBtn(s.patient_nid)}</div></td>
                    <td class="p-2 text-xs">${esc(STAGE_LABELS[b.stage] || b.stage)}</td>
                    <td class="p-2 text-xs">${esc(b.ref || '—')}</td>
                    <td class="p-2 whitespace-nowrap">${fmtDate(b.due_date)}</td>
                    <td class="p-2 whitespace-nowrap">${fmtDate(b.done_on)}</td>
                    <td class="p-2 font-bold ${b.excused ? 'text-gray-400 line-through' : 'text-red-600'}">${b.delay_days}</td>
                    <td class="p-2 text-xs">${b.status === 'open' ? '<span class="text-red-600 font-semibold">قائم</span>' : 'نُفّذ بعد الموعد'}</td>
                    <td class="p-2 text-xs whitespace-nowrap">${fmtDateTime(b.first_detected_at)}</td>
                    <td class="p-2 text-xs max-w-[14rem]">${b.excused ? `<span class="text-emerald-700 font-semibold">مبرَّر</span> - ${esc(b.excuse_reason || '')}<div class="text-gray-500">${esc(b.excused_by || '')} ${fmtDateTime(b.excused_at)}</div>` : '—'}</td>
                    <td class="p-2 whitespace-nowrap">${act ? `<button onclick="ircExcuse(${Number(b.id)})" class="text-teal-700 hover:underline text-xs">${b.excused ? 'تعديل التبرير' : 'اعتماد تبرير'}</button>` : ''}</td>
                </tr>`;
            }).join('')}
            </tbody>
        </table></div>`;
        document.getElementById('ircBreachPager').innerHTML = pagerHTML(_bPage, pages, 'ircBPage', _breachFiltered.length);
    }

    window.ircExcuse = function (id) {
        const b = _breaches.find(x => x.id === id);
        if (!b || !canAct()) return;
        modal(`
            <h3 class="text-lg font-bold mb-1">اعتماد تبرير التأخير</h3>
            <p class="text-xs text-gray-500 mb-4">${esc(STAGE_LABELS[b.stage] || b.stage)} - ${b.delay_days} يوم. عدد أيام التأخير الأصلي يبقى مسجلاً كما هو.</p>
            <label class="block text-xs font-semibold mb-1">الإجراء</label>
            <select id="ircExStatus" class="w-full p-2 border rounded-lg text-sm mb-3">
                <option value="1">اعتماد التبرير</option>
                ${b.excused ? '<option value="0">إلغاء التبرير</option>' : ''}
            </select>
            <label class="block text-xs font-semibold mb-1">سبب التبرير (إلزامي عند الاعتماد)</label>
            <textarea id="ircExReason" rows="3" class="w-full p-2 border rounded-lg text-sm mb-4">${esc(b.excuse_reason || '')}</textarea>
            <div class="flex gap-2 justify-end">
                <button onclick="ircCloseModal()" class="px-4 py-2 border rounded-lg text-sm">إلغاء</button>
                <button onclick="ircSaveExcuse(${Number(id)})" class="px-4 py-2 bg-teal-600 text-white rounded-lg text-sm font-semibold">حفظ</button>
            </div>`);
    };
    window.ircSaveExcuse = async function (id) {
        const on = document.getElementById('ircExStatus').value === '1';
        const reason = document.getElementById('ircExReason').value.trim();
        if (on && !reason) { toast('يرجى كتابة سبب التبرير', 'error'); return; }
        const body = on
            ? { excused: true, excuse_reason: reason, excused_by: currentUserName(), excused_at: new Date().toISOString() }
            : { excused: false, excuse_reason: null, excused_by: null, excused_at: null };
        try {
            await patchRow('icu_stay_breaches', `id=eq.${id}`, body);
            const b = _breaches.find(x => x.id === id);
            if (b) Object.assign(b, body);
            ircCloseModal();
            renderCards();
            ircApplyBreachFilters();
            toast('✅ تم الحفظ', 'success');
        } catch (err) {
            toast('❌ تعذر الحفظ: ' + err.message, 'error');
        }
    };

    /* ─── accruals tab (المستحقات = فواتير لم تُفوتر بعد) ─────────────────────────
     * accrual of a stay = ICU bill total (icu_bills.grand_total, read live from the app)
     *                   - value already billed on SMC (icu_stay_tracking.billed_value = sum of the receipts
     *                     icu_billing_tracker.py found under the stay's decrees).
     * Nothing is stored: every tracker run rewrites billed_value, so a newly detected receipt lowers the
     * patient's accrual - and therefore the month's and the whole period's - on the next load.
     * Not counted: stays without an ICU bill yet (nothing to accrue), stays whose follow-up was waived.
     * A stay closed manually as "collected" counts as fully billed.                                     */
    const r2 = v => Math.round((Number(v) || 0) * 100) / 100;

    function accrualOf(r) {
        if (r.manual_status === 'waived') return { excluded: 'waived' };
        const bill = r2(r.bill_total);
        if (!bill) return { excluded: 'nobill' };
        const manual = r.manual_status === 'closed';
        const billed = manual ? bill : r2(r.billed_value);
        const accrued = Math.max(0, r2(bill - billed));
        // part of the accrual a decree already covers (value left on the decrees) vs part still needing a decree
        const underDecree = manual || r.covered_value == null ? 0 : Math.min(accrued, Math.max(0, r2(Number(r.covered_value) - billed)));
        return {
            bill, billed, underDecree, notCovered: r2(accrued - underDecree),
            accrued,
            over: billed > bill + 0.005 ? r2(billed - bill) : 0,
            manual, unchecked: !!r._unchecked, stale: r.last_check_ok === false,
        };
    }
    function accMonthKey(r, basis) {
        const d = basis === 'bill' ? r.bill_created_on : r.check_out_date;
        return d ? String(d).slice(0, 7) : '';
    }
    function accMonthLabel(key) {
        if (!key) return 'بدون تاريخ';
        const [y, m] = key.split('-').map(Number);
        return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString('ar-EG-u-nu-latn', { month: 'long', year: 'numeric', timeZone: 'UTC' }) + ' (' + key + ')';
    }

    function buildAccruals() {
        const basis = document.getElementById('ircAccBasis')?.value || 'discharge';
        const items = [], excluded = { waived: 0, nobill: 0 };
        _rows.forEach(r => {
            const a = accrualOf(r);
            if (a.excluded) { excluded[a.excluded]++; return; }
            items.push(Object.assign({ r, month: accMonthKey(r, basis) }, a));
        });
        const byMonth = new Map();
        items.forEach(it => {
            if (!byMonth.has(it.month)) byMonth.set(it.month, { key: it.month, patients: 0, withAcc: 0, bill: 0, billed: 0, accrued: 0 });
            const m = byMonth.get(it.month);
            m.patients++; if (it.accrued > 0) m.withAcc++;
            m.bill += it.bill; m.accrued += it.accrued; m.billed += it.bill - it.accrued;   // bill = billed + accrued, always
        });
        const months = [...byMonth.values()].sort((a, b) => String(b.key).localeCompare(String(a.key)));
        months.forEach(m => { m.bill = r2(m.bill); m.billed = r2(m.billed); m.accrued = r2(m.accrued); });
        return { items, months, excluded, basis };
    }
    function sumMonths(list) {
        const t = { patients: 0, withAcc: 0, bill: 0, billed: 0, accrued: 0 };
        list.forEach(m => { t.patients += m.patients; t.withAcc += m.withAcc; t.bill += m.bill; t.billed += m.billed; t.accrued += m.accrued; });
        t.bill = r2(t.bill); t.billed = r2(t.billed); t.accrued = r2(t.accrued);
        return t;
    }

    function renderAccruals() {
        if (!document.getElementById('ircAccTable')) return;
        _accData = buildAccruals();
        const sel = document.getElementById('ircAccMonth');
        const keep = sel.value;
        sel.innerHTML = '<option value="">كل الفترة</option>' + _accData.months.map(m => {
            const v = m.key || '_none';
            return `<option value="${esc(v)}">${esc(accMonthLabel(m.key))}</option>`;
        }).join('');
        if ([...sel.options].some(o => o.value === keep)) sel.value = keep;
        renderAccMonths();
        ircAccFilter();
    }
    window.ircAccRender = function () { document.getElementById('ircAccMonth').value = ''; renderAccruals(); };
    window.ircAccPickMonth = function (v) {
        const sel = document.getElementById('ircAccMonth');
        sel.value = sel.value === v ? '' : v;           // click again = back to the whole period
        renderAccMonths(); ircAccFilter();
    };
    window.ircAccPage = function (d) { _accPage += d; renderAccTable(); };

    function renderAccMonths() {
        const host = document.getElementById('ircAccMonths');
        if (!host || !_accData) return;
        const picked = document.getElementById('ircAccMonth')?.value || '';
        const tot = sumMonths(_accData.months);
        if (!_accData.months.length) { host.innerHTML = '<div class="text-center text-gray-400 py-6 text-sm">لا توجد فواتير عناية بعد</div>'; return; }
        const pct = m => m.bill ? Math.round((m.billed / m.bill) * 100) + '%' : '—';
        host.innerHTML = `
        <div class="text-xs font-semibold text-gray-600 mb-1">المستحقات حسب الشهر <span class="font-normal text-gray-400">(اضغط على شهر لعرض مرضاه)</span></div>
        <div class="overflow-x-auto border rounded-xl">
        <table class="w-full text-sm text-right">
            <thead class="bg-gray-100 text-gray-600 text-xs"><tr>
                <th class="p-2">الشهر</th><th class="p-2">عدد المرضى</th><th class="p-2">منهم عليهم مستحقات</th>
                <th class="p-2">قيمة الفواتير</th><th class="p-2">المُفوتر</th><th class="p-2">المستحق (لم يُفوتر)</th><th class="p-2">نسبة التفويتر</th>
            </tr></thead>
            <tbody>
            ${_accData.months.map(m => {
                const v = m.key || '_none';
                return `<tr onclick="ircAccPickMonth('${esc(v)}')" class="border-b cursor-pointer hover:bg-teal-50 ${picked === v ? 'bg-teal-50 font-semibold' : ''}">
                    <td class="p-2">${esc(accMonthLabel(m.key))}</td><td class="p-2">${m.patients}</td><td class="p-2">${m.withAcc}</td>
                    <td class="p-2 whitespace-nowrap">${money(m.bill)}</td><td class="p-2 whitespace-nowrap">${money(m.billed)}</td>
                    <td class="p-2 whitespace-nowrap font-bold ${m.accrued > 0 ? 'text-amber-700' : 'text-emerald-700'}">${money(m.accrued)}</td>
                    <td class="p-2">${pct(m)}</td></tr>`;
            }).join('')}
            </tbody>
            <tfoot><tr class="bg-slate-100 font-bold">
                <td class="p-2">إجمالي الفترة</td><td class="p-2">${tot.patients}</td><td class="p-2">${tot.withAcc}</td>
                <td class="p-2 whitespace-nowrap">${money(tot.bill)}</td><td class="p-2 whitespace-nowrap">${money(tot.billed)}</td>
                <td class="p-2 whitespace-nowrap text-amber-700">${money(tot.accrued)}</td><td class="p-2">${pct(tot)}</td>
            </tr></tfoot>
        </table></div>`;
    }

    window.ircAccFilter = function () {
        if (!_accData) return;
        const q = (document.getElementById('ircAccSearch')?.value || '').trim().toLowerCase();
        const month = document.getElementById('ircAccMonth')?.value || '';
        const only = !!document.getElementById('ircAccOnlyOpen')?.checked;
        const scope = _accData.items.filter(it => !month || (it.month || '_none') === month);
        _accFiltered = scope.filter(it => {
            if (only && !(it.accrued > 0)) return false;
            if (q && !`${it.r.patient_name || ''} ${it.r.patient_nid || ''} ${it.r.icu_bill_number || ''}`.toLowerCase().includes(q)) return false;
            return true;
        }).sort((a, b) => (b.accrued - a.accrued) || String(a.r.patient_name || '').localeCompare(String(b.r.patient_name || ''), 'ar'));
        _accPage = 1;
        renderAccMonths();
        renderAccCards(scope, month);
        renderAccTable();
    };

    function renderAccCards(scope, month) {
        const host = document.getElementById('ircAccCards');
        if (!host) return;
        let bill = 0, billed = 0, accrued = 0, withAcc = 0;
        scope.forEach(it => { bill += it.bill; accrued += it.accrued; billed += it.bill - it.accrued; if (it.accrued > 0) withAcc++; });
        const card = (n, label, c) => `
            <div class="bg-${c}-50 border border-${c}-200 rounded-xl p-3 text-center">
                <div class="text-xl font-extrabold text-${c}-700">${n}</div>
                <div class="text-xs text-${c}-600 mt-1">${label}</div>
            </div>`;
        const scopeTxt = month ? accMonthLabel(month === '_none' ? '' : month) : 'إجمالي الفترة';
        host.innerHTML =
            card(money(accrued), 'المستحق (لم يُفوتر) - ' + esc(scopeTxt), 'amber') +
            card(withAcc + ' من ' + scope.length, 'مرضى عليهم مستحقات', 'purple') +
            card(money(bill), 'قيمة الفواتير', 'blue') +
            card(money(billed), 'تم تفويتره', 'emerald');
    }

    function renderAccTable() {
        const host = document.getElementById('ircAccTable');
        const notes = document.getElementById('ircAccNotes');
        if (!host || !_accData) return;
        const ex = _accData.excluded;
        notes.innerHTML = (ex.nobill || ex.waived) ? `<div class="bg-slate-50 border rounded-lg p-2 text-xs text-gray-600">غير محتسب في المستحقات:
            ${ex.nobill ? `<b>${ex.nobill}</b> حالة بلا فاتورة عناية بعد (لا مستحق قبل إنشاء الفاتورة)` : ''}${ex.nobill && ex.waived ? ' ، ' : ''}
            ${ex.waived ? `<b>${ex.waived}</b> حالة متابعتها موقوفة يدوياً` : ''}</div>` : '';
        if (!_accFiltered.length) {
            host.innerHTML = '<div class="text-center text-gray-400 py-10 text-sm">لا توجد حالات مطابقة</div>';
            document.getElementById('ircAccPager').innerHTML = '';
            return;
        }
        const pages = Math.ceil(_accFiltered.length / PAGE_SIZE);
        _accPage = Math.min(Math.max(_accPage, 1), pages);
        const slice = _accFiltered.slice((_accPage - 1) * PAGE_SIZE, _accPage * PAGE_SIZE);
        host.innerHTML = `
        <div class="overflow-x-auto"><table class="w-full text-sm text-right">
            <thead class="bg-gray-100 text-gray-600 text-xs"><tr>
                <th class="p-2">المريض</th><th class="p-2">الدخول / الخروج</th><th class="p-2">فاتورة العناية</th>
                <th class="p-2">المجالس الطبية</th><th class="p-2">قيمة الفاتورة</th><th class="p-2">المُفوتر</th>
                <th class="p-2">المستحق المطلوب فوترته</th><th class="p-2">منه: تحت قرار (يُفوتر الآن)</th><th class="p-2">منه: بلا قرار بعد</th><th class="p-2">ملاحظات</th><th class="p-2"></th>
            </tr></thead>
            <tbody>
            ${slice.map(it => {
                const r = it.r;
                const flags = [];
                if (it.manual) flags.push('<span class="text-gray-600">أُغلقت يدوياً (تم التحصيل)</span>');
                if (it.unchecked) flags.push('<span class="text-blue-700">بانتظار أول مراجعة - المُفوتر غير معروف بعد</span>');
                if (it.stale) flags.push('<span class="text-amber-600">⚠ آخر مراجعة لم تكتمل - المُفوتر قد يكون غير محدّث</span>');
                if (it.over) flags.push(`<span class="text-red-600">المُفوتر يزيد عن الفاتورة بـ ${money(it.over)}</span>`);
                return `<tr class="border-b hover:bg-gray-50">
                    <td class="p-2"><div class="font-semibold">${esc(r.patient_name || '—')}</div><div class="text-xs text-gray-500">${nidBtn(r.patient_nid)}</div></td>
                    <td class="p-2 whitespace-nowrap">${fmtDate(r.check_in_date)}<br>${fmtDate(r.check_out_date)}</td>
                    <td class="p-2">${esc(r.icu_bill_number || '—')}<div class="text-xs text-gray-500">${fmtDate(r.bill_created_on)}</div></td>
                    <td class="p-2 text-xs">${esc(SMC_LABELS[r.smc_summary] || '—')}<div class="text-gray-500">${r.requests_count || 0} طلب</div></td>
                    <td class="p-2 whitespace-nowrap">${money(it.bill)}</td>
                    <td class="p-2 whitespace-nowrap">${money(it.billed)}</td>
                    <td class="p-2 whitespace-nowrap font-bold ${it.accrued > 0 ? 'text-amber-700' : 'text-emerald-700'}">${money(it.accrued)}</td>
                    <td class="p-2 whitespace-nowrap">${money(it.underDecree)}</td>
                    <td class="p-2 whitespace-nowrap">${money(it.notCovered)}</td>
                    <td class="p-2 text-xs">${flags.join('<br>') || '—'}</td>
                    <td class="p-2"><button onclick="ircDetails(${Number(r.admission_id)})" class="text-teal-700 hover:underline text-xs">تفاصيل</button></td>
                </tr>`;
            }).join('')}
            </tbody>
        </table></div>`;
        document.getElementById('ircAccPager').innerHTML = pagerHTML(_accPage, pages, 'ircAccPage', _accFiltered.length);
    }

    function exportAccruals(today) {
        if (!_accData) renderAccruals();
        const tot = sumMonths(_accData.months);
        const monthRows = _accData.months.map(m => ({
            'الشهر': accMonthLabel(m.key), 'عدد المرضى': m.patients, 'منهم عليهم مستحقات': m.withAcc,
            'قيمة الفواتير': m.bill, 'المُفوتر': m.billed, 'المستحق (لم يُفوتر)': m.accrued,
        }));
        if (monthRows.length) monthRows.push({
            'الشهر': 'إجمالي الفترة', 'عدد المرضى': tot.patients, 'منهم عليهم مستحقات': tot.withAcc,
            'قيمة الفواتير': tot.bill, 'المُفوتر': tot.billed, 'المستحق (لم يُفوتر)': tot.accrued,
        });
        const patientRows = _accFiltered.map(it => ({
            'الشهر': accMonthLabel(it.month), 'المريض': it.r.patient_name || '', 'الرقم القومي': it.r.patient_nid || '',
            'تاريخ الدخول': fmtDate(it.r.check_in_date), 'تاريخ الخروج': fmtDate(it.r.check_out_date),
            'رقم الفاتورة': it.r.icu_bill_number || '', 'تاريخ الفاتورة': fmtDate(it.r.bill_created_on),
            'حالة المجالس الطبية': SMC_LABELS[it.r.smc_summary] || '',
            'قيمة الفاتورة': it.bill, 'المُفوتر': it.billed, 'المستحق المطلوب فوترته': it.accrued,
            'منه: تحت قرار (يُفوتر الآن)': it.underDecree, 'منه: بلا قرار بعد': it.notCovered,
            'ملاحظات': [it.manual ? 'أُغلقت يدوياً' : '', it.unchecked ? 'بانتظار أول مراجعة' : '', it.stale ? 'مراجعة غير مكتملة' : '', it.over ? 'المُفوتر يزيد عن الفاتورة' : ''].filter(Boolean).join(' / '),
        }));
        if (!monthRows.length && !patientRows.length) { toast('لا توجد بيانات للتصدير', 'error'); return; }
        const wb = XLSX.utils.book_new();
        if (monthRows.length) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(monthRows), 'ملخص شهري');
        if (patientRows.length) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(patientRows), 'تفصيل المرضى');
        XLSX.writeFile(wb, `مستحقات_العناية_${today}.xlsx`);
    }

    /* ─── Excel export (exports exactly what the active tab shows) ──────────── */
    function ensureXLSX() {
        if (window.XLSX) return Promise.resolve();
        return new Promise((resolve, reject) => {
            const existing = document.getElementById('xlsxCdnScript');
            if (existing) { existing.addEventListener('load', resolve); existing.addEventListener('error', reject); return; }
            const s = document.createElement('script');
            s.id = 'xlsxCdnScript';
            s.src = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';
            s.onload = resolve;
            s.onerror = () => reject(new Error('فشل تحميل مكتبة Excel'));
            document.head.appendChild(s);
        });
    }
    window.ircExport = async function () {
        try {
            await ensureXLSX();
            const today = todayCairo();
            if (_tab === 'accruals') { exportAccruals(today); return; }
            if (_tab === 'recovery') { if (window.icuRecovery) window.icuRecovery.export(); return; }
            let rows, name;
            if (_tab === 'breaches') {
                name = 'سجل_تأخيرات_العناية';
                rows = _breachFiltered.map(b => {
                    const s = stayOf(b.admission_id);
                    return {
                        'المريض': s.patient_name || '', 'الرقم القومي': s.patient_nid || '',
                        'المرحلة': STAGE_LABELS[b.stage] || b.stage, 'المرجع': b.ref || '',
                        'تاريخ الاستحقاق': fmtDate(b.due_date), 'تاريخ التنفيذ': fmtDate(b.done_on),
                        'أيام التأخير': b.delay_days, 'الحالة': b.status === 'open' ? 'قائم' : 'نُفّذ بعد الموعد',
                        'تأخير مبرَّر': b.excused ? 'نعم' : 'لا', 'سبب التبرير': b.excuse_reason || '',
                        'تاريخ الرصد': fmtDateTime(b.first_detected_at),
                    };
                });
            } else {
                name = 'متابعة_فوترة_العناية';
                rows = _filtered.map(r => {
                    const e = effective(r, today);
                    return {
                        'المريض': r.patient_name || '', 'الرقم القومي': r.patient_nid || '',
                        'تاريخ الدخول': fmtDate(r.check_in_date), 'تاريخ الخروج': fmtDate(r.check_out_date),
                        'رقم الفاتورة': r.icu_bill_number || '', 'تاريخ الفاتورة': fmtDate(r.bill_created_on),
                        'حالة المجالس الطبية': SMC_LABELS[r.smc_summary] || '', 'عدد الطلبات': r.requests_count || 0,
                        'المرحلة': r.manual_status ? 'إجراء يدوي' : (STAGE_LABELS[normStage(r)] || normStage(r) || ''),
                        'الاستحقاق التالي': fmtDate(r.next_due_date), 'نوع الاستحقاق': STAGE_LABELS[normDueStage(r)] || '',
                        'أيام التأخير': delayOf(r, today),
                        'قيمة الفاتورة': r.bill_total == null ? '' : Number(r.bill_total),
                        'المغطى بقرارات': r.covered_value == null ? '' : Number(r.covered_value),
                        'المُفوتر على المجالس الطبية': r.billed_value == null ? '' : Number(r.billed_value),
                        'المتبقي للتغطية': r.remaining_to_cover == null ? '' : Number(r.remaining_to_cover),
                        'الحالة': { delayed: 'متأخر', open: 'مفتوح', closed: 'مغلق', waived: 'متابعة موقوفة' }[e],
                        'سبب الإجراء اليدوي': r.manual_reason || '', 'آخر مراجعة': fmtDateTime(r.last_checked_at),
                    };
                });
            }
            if (!rows.length) { toast('لا توجد بيانات للتصدير', 'error'); return; }
            const wb = XLSX.utils.book_new();
            XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Sheet1');
            XLSX.writeFile(wb, `${name}_${today}.xlsx`);
        } catch (err) {
            toast('❌ فشل التصدير: ' + err.message, 'error');
        }
    };

    /* ─── init ──────────────────────────────────────────────────────────────── */
    function init() {
        try {
            if (!createSection()) {
                console.warn('⚠️ ICU Billing Workflow: main container not found, retrying...');
                setTimeout(init, 1000);
                return;
            }
            window.icuRevenueCycleReady = true;
            console.log('✅ ICU Billing Workflow Module ready');
        } catch (err) {
            console.error('❌ ICU Billing Workflow Module failed:', err);
            window.icuRevenueCycleReady = false;
        }
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();
