/**
 * BMT Billing Workflow Module - متابعة فوترة زرع النخاع (نفقة الدولة)
 *
 * Display-only front end for the data written by bmt_billing_tracker.py (GitHub workflow
 * icu-billing-tracker.yml, job "bmt"). Nothing is computed against SMC here.
 *
 * A BMT bundle = two issued decrees on the patient's SMC page: 125,000 (first) + 100,000 (second) = 225,000.
 * The user has 7 working days (Fridays skipped) after discharge to bill BOTH decrees fully.
 *
 * Tabs
 *   A - الملخص الشهري  : per discharge month - patient-count roll-forward AND the money ledger (225,000 per patient accrued
 *                        at discharge, reduced by the receipts registered each month, split by the month of origin),
 *                        plus the total of the whole period since TRACK_FROM
 *   B - الحالات        : one row per BMT admission (state fund): both decrees (consumed / remaining / receipt dates /
 *                        days from discharge), decrees count + total, exceptions, delay
 *   C - التحليل الإحصائي: time from discharge to billing (mean / median / p90), decree wait vs billing work, per month,
 *                        open cases by stage, late cases by cause and the identified bottleneck
 *   D - سجل التأخيرات  : every admission that was / is late, with excuses
 *
 * SYNC WITH THE ADMISSIONS MODULE: on every load the tracked rows are checked against the live patient_admissions rows.
 * A row whose financial category is no longer the state fund (4) - or whose admission was deleted / re-opened - is dropped
 * from every view (a notice lists what was dropped and why); corrected dates / names / departure type are applied at once,
 * without waiting for the next workflow run.
 *
 * DECREES: one decree of every bundle is 100,000, the other usually 125,000 but possibly any value (found by the script
 * through its description "زرع نخاع"). One decree only = the second is still to be issued. Both issued with a total below
 * 225,000 = EXCEPTION: documented here, excluded from the accrual.
 *
 * Writes (the only things the app may change, enforced by DB grants):
 *   bmt_stay_tracking : manual_status / manual_reason / manual_by / manual_at
 *                       delay_excused / excuse_reason / excused_by / excused_at
 *
 * Entry points for loader.js: window.bmtRevenueCycleReady, window.loadBmtRevenueCycle,
 * window.bmtSwitchTab.
 */

(function () {
    'use strict';
    console.log('🔄 BMT Billing Workflow Module loading...');
    window.bmtRevenueCycleReady = false;

    const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
    const PAGE_SIZE = 50;

    // must match bmt_billing_tracker.py
    const TRACK_FROM = '2026-07-01';
    const BMT_DEPT_NAME = 'زرع النخاع';
    const FIN_CATEGORY_ID = 4;
    const BILL_DAYS_AFTER_DISCHARGE = 7;
    const FIRST_VALUE = 125000, SECOND_VALUE = 100000, BUNDLE = FIRST_VALUE + SECOND_VALUE;
    const MONEY_EPS = 0.005;
    const ACCRUE_EXCEPTIONS = true;   // must match BMT_ACCRUE_EXCEPTIONS in bmt_billing_tracker.py: every patient accrues his REAL decree total
    const SOURCE_LABELS = { description: 'بحسب الوصف (زرع نخاع)', value: 'بحسب القيمة' };

    const STAGE_LABELS = {
        awaiting_decrees: 'بانتظار صدور القرارين',
        decree_missing:   'صدر قرار واحد فقط - الثاني لم يصدر بعد (الحالة مفتوحة)',
        awaiting_billing: 'بانتظار الفوترة على القرارين',
        partially_billed: 'فوترة جزئية (قرار واحد مستنفد)',
        data_pending:     'بانتظار أول مراجعة على المجالس الطبية',
        closed:           'مغلق - تمت فوترة القرارين',
    };

    let _rows = [], _runs = null, _filtered = [], _lateFiltered = [], _months = [];
    let _recs = new Map(), _removed = [], _ledger = { months: [], events: [], recognized: new Map(), total: null }, _stats = null, _liveOk = true;
    let _page = 1, _lPage = 1, _tab = 'months', _loading = false, _warn = '';

    /* ─── helpers ───────────────────────────────────────────────────────────── */
    function esc(v) {
        return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }
    function headers(extra) { return Object.assign({}, window.getHeaders ? window.getHeaders() : {}, extra || {}); }
    function toast(msg, type) { if (window.showToast) window.showToast(msg, type || 'info'); }
    // Click-to-copy national ID button (same behaviour as the SMC submissions module)
    function nidBtn(nid) {
        const v = String(nid == null ? '' : nid).trim();
        if (!v) return '—';
        return `<button type="button" onclick="bmtCopyNid(this)" data-value="${esc(v)}" title="نسخ الرقم القومي" class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-mono font-semibold bg-slate-100 text-slate-700 hover:bg-slate-200 border border-slate-200"><i class="ri-file-copy-line"></i> ${esc(v)}</button>`;
    }
    window.bmtCopyNid = function (btn) {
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
        return Number(v).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
    }
    function fmtDate(d) {
        if (!d) return '—';
        const p = String(d).slice(0, 10).split('-');
        return p.length === 3 ? `${p[2]}-${p[1]}-${p[0]}` : esc(d);
    }
    function fmtDateTime(ts) {
        if (!ts) return '—';
        const dt = new Date(ts);
        if (isNaN(dt)) return '—';
        const p = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })
            .formatToParts(dt).reduce((o, x) => { o[x.type] = x.value; return o; }, {});
        return `${p.day}-${p.month}-${p.year} ${p.hour}:${p.minute}`;
    }
    function todayCairo() { return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date()); }
    function cairoDateOf(ts) {
        if (!ts) return null;
        const dt = new Date(ts);
        return isNaN(dt) ? null : new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(dt);
    }
    const d10 = v => (v ? String(v).slice(0, 10) : null);
    const mOf = d => (d ? String(d).slice(0, 7) : null);                 // 'YYYY-MM'
    const mLabel = m => (m ? `${m.slice(5, 7)}-${m.slice(0, 4)}` : '—');
    const digitsOnly = v => String(v == null ? '' : v).replace(/[٠-٩]/g, c => '٠١٢٣٤٥٦٧٨٩'.indexOf(c)).replace(/\D/g, '');
    function addWorkDays(iso, n) {
        const d = new Date(iso + 'T00:00:00Z');
        while (n > 0) { d.setUTCDate(d.getUTCDate() + 1); if (d.getUTCDay() !== 5) n--; }
        return d.toISOString().slice(0, 10);
    }
    // non-Friday days in (start, end]  - same rule as the script
    function workDaysBetween(startExcl, endIncl) {
        if (!startExcl || !endIncl || endIncl <= startExcl) return 0;
        let n = 0; const d = new Date(startExcl + 'T00:00:00Z'); const end = new Date(endIncl + 'T00:00:00Z');
        while (d < end) { d.setUTCDate(d.getUTCDate() + 1); if (d.getUTCDay() !== 5) n++; }
        return n;
    }
    function currentUserName() {
        const shared = window.RCM && window.RCM.userDisplayName && window.RCM.userDisplayName();   // profile cache survives a session restore
        if (shared && shared !== 'المستخدم') return shared;
        const u = window.currentUser || window.user;
        return window.currentUserProfile?.full_name || window.currentUser?.user?.email?.split('@')[0]
            || (u && (u.name || u.email || u.username)) || 'غير معروف';
    }
    function canAct() {
        let role = '';
        try { role = window.currentUserRole || localStorage.getItem('_cachedUserRole') || ''; } catch (e) { /* ignore */ }
        if (!role) return true;
        return ['admin', 'manager', 'supervisor'].includes(role);
    }
    async function fetchAll(table, select, filters) {
        const out = [], step = 1000;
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
    async function patchRow(table, filters, body) {
        const r = await fetch(`${SUPABASE_URL}/rest/v1/${table}?${filters}`, {
            method: 'PATCH', headers: headers({ 'Content-Type': 'application/json', Prefer: 'return=minimal' }), body: JSON.stringify(body),
        });
        if (!r.ok) throw new Error(`${r.status} ${(await r.text()).slice(0, 200)}`);
    }

    /* ─── derived state ─────────────────────────────────────────────────────── */
    // closed | waived | delayed | open
    function effective(r, today) {
        if (r.manual_status === 'waived') return 'waived';
        if (r.manual_status === 'closed' || r.status === 'closed') return 'closed';
        if (r.due_date && r.due_date < today) return 'delayed';
        return 'open';
    }
    // delay in working days: closed -> as recorded by the script; open -> running count to today
    function delayOf(r, today) {
        if (r.manual_status === 'waived') return 0;
        if (r.status === 'closed') return Number(r.delay_days) || 0;
        if (r.manual_status === 'closed') return Number(r.delay_days) || 0;
        return r.due_date && r.due_date < today ? workDaysBetween(r.due_date, today) : 0;
    }
    // day on which the bundle counts as billed (manual close = the day it was marked)
    function billedDay(r) {
        if (r.manual_status === 'waived') return null;
        const b = d10(r.billed_on) || (r.manual_status === 'closed' ? cairoDateOf(r.manual_at) : null);
        return b ? (b < r.check_out_date ? r.check_out_date : b) : null;   // a bill dated before discharge counts in the discharge month
    }

    /* ─── monthly accrual roll-forward (same algorithm as the script) ───────── */
    function buildMonths(rows, today) {
        const live = rows.filter(r => r.manual_status !== 'waived' && r.check_out_date && accrualOf(r) > MONEY_EPS);
        if (!live.length) return [];
        const first = mOf(live.map(r => r.check_out_date).sort()[0]);
        const cur = mOf(today);
        const months = [];
        for (let m = first; m <= cur;) {
            months.push(m);
            let y = +m.slice(0, 4), mo = +m.slice(5, 7);
            mo++; if (mo > 12) { mo = 1; y++; }
            m = `${y}-${String(mo).padStart(2, '0')}`;
        }
        const sum = xs => xs.reduce((s, r) => s + accrualOf(r), 0);
        return months.map(m => {
            const start = m + '-01';
            const opening = live.filter(r => r.check_out_date < start && (!billedDay(r) || billedDay(r) >= start));
            const discharged = live.filter(r => mOf(r.check_out_date) === m);
            const billed = live.filter(r => billedDay(r) && mOf(billedDay(r)) === m);
            const origin = {};
            billed.forEach(r => { (origin[mOf(r.check_out_date)] = origin[mOf(r.check_out_date)] || []).push(r); });
            const fromThis = billed.filter(r => mOf(r.check_out_date) === m);
            const fromOld = billed.filter(r => mOf(r.check_out_date) !== m);
            const dischargedUnbilledNow = discharged.filter(r => !billedDay(r) || mOf(billedDay(r)) > m);
            return {
                month: m,
                opening, openingV: sum(opening),
                discharged, dischargedV: sum(discharged),
                billed, billedV: sum(billed),
                fromThis, fromThisV: sum(fromThis), fromOld, fromOldV: sum(fromOld),
                origin,
                // accrued at the end of the month = carried in + discharged - billed
                closingN: opening.length + discharged.length - billed.length,
                closingV: sum(opening) + sum(discharged) - sum(billed),
                unbilledFromThis: dischargedUnbilledNow,
            };
        });
    }

    /* ─── decrees: count / total / exception ────────────────────────────────── */
    // A BMT patient has TWO decrees: one of 100,000 and one that is usually 125,000 but may be any value (found by the
    // script through its description "زرع نخاع"). One decree only = the second one is still to be issued.
    function decreesOf(r) {
        const vals = [];
        ['dec1', 'dec2'].forEach(p => { if (r[p + '_number']) vals.push(Number(r[p + '_value']) || 0); });
        return { count: vals.length, total: vals.reduce((s, v) => s + v, 0) };
    }
    // both decrees issued but their total is below 225,000 -> flagged as an exception (still accrued at its REAL total)
    function isException(r) {
        const d = decreesOf(r);
        return d.count === 2 && d.total < BUNDLE - MONEY_EPS;
    }
    // The decrees a patient accrues: every ISSUED decree at its real value + a nominal slot for each decree not issued yet
    // (125,000 for a missing first, 100,000 for a missing second). Example: 80,000 issued -> 80,000 + 100,000 = 180,000.
    function slotsOf(r) {
        return [['dec1', FIRST_VALUE], ['dec2', SECOND_VALUE]].map(([p, nominal]) => (r[p + '_number'] && r[p + '_value'] != null)
            ? { key: String(r[p + '_number']), value: Number(r[p + '_value']) || 0, issuedOn: d10(r[p + '_date']), issued: true }
            : { key: null, value: nominal, issuedOn: null, issued: false });
    }
    const bundleOf = r => slotsOf(r).reduce((s, x) => s + x.value, 0);
    const accrualOf = r => (isException(r) && !ACCRUE_EXCEPTIONS ? 0 : bundleOf(r));
    const monthEndISO = m => new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).toISOString().slice(0, 10);
    const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
    const maxD = (a, b) => (a > b ? a : b);

    /* ─── money ledger (same algorithm as value_ledger() in the script) ─────── */
    // Each patient accrues the REAL total of his decrees in his discharge month (issued decrees + the nominal value of a
    // decree not issued yet). Every counted receipt reduces the balance of ITS decree (capped at that decree's value) in the
    // month it was registered (a receipt dated before the discharge counts in the discharge month). A manually closed /
    // script-closed patient bills what is left on that day. Closing balance = issued decrees' balance + not-yet-issued balance.
    function buildLedger(rows, recsByAdm, today) {
        const live = rows.filter(r => r.manual_status !== 'waived' && r.check_out_date && accrualOf(r) > MONEY_EPS);
        if (!live.length) return { months: [], events: [], recognized: new Map(), total: null };
        const events = [], recognized = new Map(), plan = new Map();
        live.forEach(r => {
            const sl = slotsOf(r), left = sl.map(x => x.value), origin = mOf(r.check_out_date);
            const list = (recsByAdm.get(r.admission_id) || []).slice().sort((a, b) => String(a.registered_on || '9999').localeCompare(String(b.registered_on || '9999')) || String(a.receipt_id).localeCompare(String(b.receipt_id)));
            list.forEach(rc => {
                let i = sl.findIndex(x => x.key && x.key === String(rc.decree_number || ''));
                if (i < 0) i = sl.findIndex((x, k) => x.issued && left[k] > MONEY_EPS);
                if (i < 0) return;
                const amt = Math.min(Number(rc.value) || 0, left[i]);
                if (amt <= MONEY_EPS) return;
                left[i] -= amt;
                const day = maxD(d10(rc.registered_on) || today, r.check_out_date);
                events.push({ r, month: mOf(day), origin, amt, day, slot: i, receipt: rc.receipt_id, decree: rc.decree_number });
            });
            const settle = r.manual_status === 'closed' ? cairoDateOf(r.manual_at) : (r.status === 'closed' ? d10(r.billed_on) : null);
            if (settle) left.forEach((x, i) => {
                if (x <= MONEY_EPS) return;
                const day = maxD(settle, r.check_out_date);
                events.push({ r, month: mOf(day), origin, amt: x, day, slot: i, receipt: null, decree: null, settled: true });
                left[i] = 0;
            });
            recognized.set(r.admission_id, bundleOf(r) - left.reduce((s, x) => s + x, 0));
            plan.set(r.admission_id, sl);
        });
        const first = mOf(live.map(r => r.check_out_date).sort()[0]);
        const cur = mOf(today);
        const months = [];
        for (let m = first; m <= cur;) {
            months.push(m);
            let y = +m.slice(0, 4), mo = +m.slice(5, 7); mo++; if (mo > 12) { mo = 1; y++; }
            m = `${y}-${String(mo).padStart(2, '0')}`;
        }
        // balance of one patient at the end of month m, split into issued decrees / decrees not issued yet
        const balanceAt = (r, m) => {
            const end = monthEndISO(m);
            let iss = 0, pen = 0; const parts = [];
            plan.get(r.admission_id).forEach((x, i) => {
                const paid = events.filter(e => e.r === r && e.slot === i && e.month <= m).reduce((s, e) => s + e.amt, 0);
                const bal = x.value - paid;
                if (bal <= MONEY_EPS) return;
                const issued = x.issued && (!x.issuedOn || x.issuedOn <= end);
                if (issued) iss += bal; else pen += bal;
                parts.push({ slot: x, balance: bal, issued });
            });
            return { iss, pen, parts };
        };
        let prevOpen = new Set();
        const out = months.map(m => {
            const newRows = live.filter(r => mOf(r.check_out_date) === m);
            const newV = newRows.reduce((s, r) => s + accrualOf(r), 0);
            const prevAccr = live.filter(r => mOf(r.check_out_date) < m).reduce((s, r) => s + accrualOf(r), 0);
            const prevBilled = events.filter(e => e.month < m).reduce((s, e) => s + e.amt, 0);
            const ev = events.filter(e => e.month === m);
            const byOrigin = {};
            ev.forEach(e => { byOrigin[e.origin] = (byOrigin[e.origin] || 0) + e.amt; });
            const billed = ev.reduce((s, e) => s + e.amt, 0);
            const openList = []; let issT = 0, penT = 0; const openByOrigin = {};
            live.forEach(r => {
                if (mOf(r.check_out_date) > m) return;
                const b = balanceAt(r, m);
                issT += b.iss; penT += b.pen;
                if (b.iss + b.pen > MONEY_EPS) {
                    openList.push({ r, iss: b.iss, pen: b.pen, parts: b.parts, accrual: accrualOf(r), paid: accrualOf(r) - b.iss - b.pen });
                    const o = mOf(r.check_out_date); (openByOrigin[o] = openByOrigin[o] || { n: 0, v: 0 }); openByOrigin[o].n++; openByOrigin[o].v += b.iss + b.pen;
                }
            });
            const openIds = new Set(openList.map(x => x.r.admission_id));
            const closedIds = [...new Set([...prevOpen, ...newRows.map(r => r.admission_id)])].filter(id => !openIds.has(id));
            prevOpen = openIds;
            return { month: m, openingV: prevAccr - prevBilled, newN: newRows.length, newV, newRows, billedV: billed,
                     fromThisV: byOrigin[m] || 0, fromOldV: billed - (byOrigin[m] || 0), byOrigin, events: ev,
                     closingV: prevAccr - prevBilled + newV - billed,
                     closingN: openList.length, closedN: closedIds.length, closedIds, openList, openByOrigin, issuedV: issT, pendingV: penT };
        });
        const sum = f => out.reduce((s, m) => s + f(m), 0);
        const total = { dischargedN: sum(m => m.newN), dischargedV: sum(m => m.newV), billedV: sum(m => m.billedV), unbilledV: out.length ? out[out.length - 1].closingV : 0 };
        return { months: out, events, recognized, total };
    }

    /* ─── timing statistics / bottleneck analysis ───────────────────────────── */
    function summ(xs) {
        xs = xs.filter(x => x != null && !isNaN(x)).sort((a, b) => a - b);
        if (!xs.length) return null;
        const q = p => xs[Math.max(0, Math.min(xs.length - 1, Math.ceil(p * xs.length) - 1))];
        return { n: xs.length, mean: xs.reduce((s, x) => s + x, 0) / xs.length, median: q(0.5), p75: q(0.75), p90: q(0.9), min: xs[0], max: xs[xs.length - 1] };
    }
    // one patient: discharge -> decrees exist (wait) -> first receipt (prep) -> last decree consumed (spread)
    function timingOf(r, recs, today) {
        const co = r.check_out_date;
        const both = !!(r.dec1_number && r.dec2_number);
        const dDates = [d10(r.dec1_date), d10(r.dec2_date)].filter(Boolean);
        const lastDecree = both && dDates.length === 2 ? dDates.sort()[1] : null;
        const ready = lastDecree ? maxD(co, lastDecree) : null;
        const billedOn = billedDay(r);
        const rd = recs.map(x => d10(x.registered_on)).filter(Boolean).sort();
        const firstReceipt = rd.length ? maxD(rd[0], co) : null;
        const t = { co, ready, billedOn, firstReceipt, lastDecree };
        t.total = billedOn ? daysBetween(co, billedOn) : null;
        t.totalWork = billedOn ? workDaysBetween(co, billedOn) : null;
        t.wait = ready ? daysBetween(co, ready) : null;
        t.work = billedOn && ready ? Math.max(0, daysBetween(ready, billedOn)) : null;
        t.prep = firstReceipt && ready && billedOn ? Math.max(0, daysBetween(ready, firstReceipt)) : null;
        t.spread = firstReceipt && billedOn ? Math.max(0, daysBetween(firstReceipt, billedOn)) : null;
        t.dec1 = r.dec1_billed_on ? Math.max(0, daysBetween(co, d10(r.dec1_billed_on))) : null;
        t.dec2 = r.dec2_billed_on ? Math.max(0, daysBetween(co, d10(r.dec2_billed_on))) : null;
        const delay = delayOf(r, today);
        t.delay = delay;
        t.lateCause = delay > 0 ? ((!ready || (billedOn || today) <= addWorkDays(ready, BILL_DAYS_AFTER_DISCHARGE)) ? 'decree_wait' : 'billing') : null;
        return t;
    }
    const HIST_BUCKETS = [[0, 3, '0-3'], [4, 7, '4-7'], [8, 14, '8-14'], [15, 30, '15-30'], [31, 9999, '31+']];
    function buildStats(rows, recsByAdm, ledger, today) {
        const base = rows.filter(r => r.manual_status !== 'waived' && !r._unchecked && r.check_out_date && !isException(r));
        const items = base.map(r => ({ r, t: timingOf(r, recsByAdm.get(r.admission_id) || [], today) }));
        const done = items.filter(x => x.t.billedOn && (x.r.status === 'closed' || x.r.manual_status === 'closed'));
        const col = k => done.map(x => x.t[k]);
        const overall = { total: summ(col('total')), totalWork: summ(col('totalWork')), wait: summ(col('wait')), work: summ(col('work')),
                          prep: summ(col('prep')), spread: summ(col('spread')), dec1: summ(items.map(x => x.t.dec1)), dec2: summ(items.map(x => x.t.dec2)) };
        const onTime = done.filter(x => x.t.delay === 0).length;
        const hist = HIST_BUCKETS.map(([lo, hi, label]) => ({ label, n: done.filter(x => x.t.total >= lo && x.t.total <= hi).length }));
        const months = [...new Set(items.map(x => mOf(x.r.check_out_date)))].sort().map(m => {
            const all = items.filter(x => mOf(x.r.check_out_date) === m), d = all.filter(x => done.includes(x));
            const tot = summ(d.map(x => x.t.total));
            return { month: m, n: all.length, billedN: d.length, open: all.length - d.length, total: tot, wait: summ(d.map(x => x.t.wait)), work: summ(d.map(x => x.t.work)),
                     onTimePct: d.length ? 100 * d.filter(x => x.t.delay === 0).length / d.length : null, late: all.filter(x => x.t.delay > 0).length };
        });
        const openItems = items.filter(x => !done.includes(x));
        const stages = {};
        openItems.forEach(x => {
            const s = x.r.manual_status ? 'manual' : (x.r.stage || 'unknown');
            const o = stages[s] = stages[s] || { n: 0, value: 0, age: [], late: 0 };
            o.n++; o.value += accrualOf(x.r) - (ledger.recognized.get(x.r.admission_id) || 0);
            o.age.push(daysBetween(x.r.check_out_date, today)); if (x.t.delay > 0) o.late++;
        });
        const lateItems = items.filter(x => x.t.delay > 0);
        const late = { n: lateItems.length, decree_wait: lateItems.filter(x => x.t.lateCause === 'decree_wait').length, billing: lateItems.filter(x => x.t.lateCause === 'billing').length,
                       openN: lateItems.filter(x => !done.includes(x)).length };
        const comps = [['wait', 'انتظار صدور القرارين بعد الخروج (خارج سيطرة فريق الفوترة)'],
                       ['prep', 'من توفر القرارين حتى أول فاتورة (تجهيز المستندات وبدء الفوترة)'],
                       ['spread', 'من أول فاتورة حتى استنفاد القرارين (استكمال الفوترة)']]
            .map(([k, label]) => ({ k, label, mean: overall[k] ? overall[k].mean : 0, n: overall[k] ? overall[k].n : 0 }));
        const sumMeans = comps.reduce((s, c) => s + c.mean, 0);
        comps.forEach(c => { c.share = sumMeans ? 100 * c.mean / sumMeans : 0; });
        const main = comps.slice().sort((a, b) => b.mean - a.mean)[0];
        const d1m = overall.dec1 ? overall.dec1.mean : null, d2m = overall.dec2 ? overall.dec2.mean : null;
        return { items, done, overall, onTimePct: done.length ? 100 * onTime / done.length : null, hist, months, stages, late, comps,
                 bottleneck: done.length && main && main.mean > 0 ? main : null,
                 slowerDecree: d1m != null && d2m != null ? (d2m >= d1m ? 'dec2' : 'dec1') : null, d1m, d2m };
    }
    window.BmtCalc = { buildLedger, buildStats, timingOf, isException, decreesOf, summ };   // exposed for tests / console checks

    /* ─── live app-side admissions (works before the script has ever run) ───── */
    // ALL BMT admissions discharged since TRACK_FROM, whatever their financial category: this is what lets the audit notice
    // that an admission was moved OUT of the state fund (category corrected in the admissions module).
    async function fetchLiveBmt() {
        const depts = await fetchAll('departments', 'id,name_ar', '');
        const d = depts.find(x => String(x.name_ar || '').trim() === BMT_DEPT_NAME);
        if (!d) throw new Error(`قسم "${BMT_DEPT_NAME}" غير موجود في جدول الأقسام`);
        const rows = await fetchAll('patient_admissions',
            'id,patient_id,check_in_date,check_out_date,departure_type,financial_category_id,patients(name,national_id)',
            `department_id=eq.${d.id}&check_out_date=gte.${TRACK_FROM}`);
        return rows.map(r => {
            const p = Array.isArray(r.patients) ? r.patients[0] : r.patients;
            return { admission_id: r.id, patient_name: (p && p.name || '').trim(), patient_nid: digitsOnly(p && p.national_id),
                     check_in_date: d10(r.check_in_date), check_out_date: d10(r.check_out_date), departure_type: r.departure_type,
                     financial_category_id: r.financial_category_id == null ? null : Number(r.financial_category_id) };
        }).filter(r => r.check_in_date && r.check_out_date);
    }
    function removalReason(s) {
        if (!s) return 'السجل لم يعد موجوداً ضمن خروج زرع النخاع (حُذف أو أُعيد فتحه أو عُدّل تاريخ خروجه)';
        if (s.financial_category_id !== FIN_CATEGORY_ID) return `تغيّرت الفئة المالية في موديول الدخول والخروج (${s.financial_category_id == null ? 'بدون فئة' : 'فئة رقم ' + s.financial_category_id}) ولم تعد نفقة دولة`;
        return null;
    }
    function buildPendingRows(stays, trackedIds) {
        return stays.filter(s => !trackedIds.has(s.admission_id)).map(s => ({
            admission_id: s.admission_id, patient_name: s.patient_name, patient_nid: s.patient_nid,
            check_in_date: s.check_in_date, check_out_date: s.check_out_date, departure_type: s.departure_type,
            discharge_month: mOf(s.check_out_date) + '-01', due_date: addWorkDays(s.check_out_date, BILL_DAYS_AFTER_DISCHARGE),
            bundle_value: BUNDLE, billed_value: 0, remaining_value: BUNDLE, status: 'open', stage: 'data_pending',
            delay_days: 0, is_late: false, _unchecked: true,
        }));
    }

    /* ─── section ───────────────────────────────────────────────────────────── */
    function createSection() {
        const main = document.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen');
        if (!main) return false;
        if (document.getElementById('bmtRevenueCycleSection')) return true;
        const sec = document.createElement('div');
        sec.id = 'bmtRevenueCycleSection';
        sec.className = 'section hidden';
        sec.innerHTML = buildSectionHTML();
        main.appendChild(sec);
        return true;
    }

    function buildSectionHTML() {
        const inp = 'w-full p-2 border rounded-lg text-sm focus:ring-2 focus:ring-teal-400 outline-none bg-white';
        const tabCls = 'flex-1 py-3 px-4 text-sm font-semibold border-b-2 transition';
        return `
        <div class="mb-5 flex flex-wrap justify-between items-center gap-4">
            <div>
                <h2 class="text-2xl font-bold text-slate-800"><i class="ri-drop-line text-teal-600"></i> تدقيق فوترة زرع النخاع (نفقة الدولة)</h2>
                <p class="text-sm text-gray-500 mt-1">الخروج من القسم ← مهلة 7 أيام عمل ← فوترة القرارين (${money(FIRST_VALUE)} + ${money(SECOND_VALUE)} = ${money(BUNDLE)}) على المجالس الطبية حتى الاستنفاد الكامل</p>
                <p class="text-xs text-gray-500 mt-1" id="bmtLastCheck">آخر مراجعة: —</p>
            </div>
            <div class="flex gap-2">
                <button onclick="bmtReload()" class="bg-white border hover:bg-gray-50 text-gray-700 py-2 px-4 rounded-lg text-sm font-semibold flex items-center gap-2"><i class="ri-refresh-line"></i> تحديث</button>
                <button onclick="bmtExport()" class="bg-emerald-600 hover:bg-emerald-700 text-white py-2 px-4 rounded-lg text-sm font-semibold flex items-center gap-2"><i class="ri-file-excel-2-line"></i> تصدير Excel</button>
            </div>
        </div>

        <div id="bmtSummaryCards" class="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-8 gap-3 mb-5"></div>
        <div id="bmtRemovedNotice"></div>

        <div class="bg-white rounded-2xl shadow overflow-hidden">
            <div class="flex border-b">
                <button onclick="bmtSwitchTab('months')" id="bmtTabMonths" class="${tabCls} border-teal-500 text-teal-700 bg-teal-50"><i class="ri-calendar-2-line"></i> الملخص الشهري والمستحقات</button>
                <button onclick="bmtSwitchTab('stays')" id="bmtTabStays" class="${tabCls} border-transparent text-gray-500 hover:bg-gray-50"><i class="ri-hospital-line"></i> حالات الزراعة</button>
                <button onclick="bmtSwitchTab('analysis')" id="bmtTabAnalysis" class="${tabCls} border-transparent text-gray-500 hover:bg-gray-50"><i class="ri-bar-chart-box-line"></i> التحليل الإحصائي</button>
                <button onclick="bmtSwitchTab('late')" id="bmtTabLate" class="${tabCls} border-transparent text-gray-500 hover:bg-gray-50"><i class="ri-alarm-warning-line"></i> سجل التأخيرات</button>
            </div>

            <div id="bmtPanelMonths" class="p-5"><div id="bmtMonthsHost"></div></div>

            <div id="bmtPanelStays" class="p-5 hidden">
                <div class="grid grid-cols-1 md:grid-cols-7 gap-3 mb-4">
                    <div class="md:col-span-2"><label class="block text-xs font-semibold text-gray-600 mb-1">بحث (اسم / رقم قومي / رقم قرار)</label>
                        <input id="bmtSearch" oninput="bmtApplyFilters()" class="${inp}" placeholder="بحث..."></div>
                    <div><label class="block text-xs font-semibold text-gray-600 mb-1">الحالة</label>
                        <select id="bmtStatus" onchange="bmtApplyFilters()" class="${inp}">
                            <option value="">الكل</option><option value="delayed">متأخر</option><option value="open">مفتوح - ضمن المهلة</option>
                            <option value="closed">مغلق - تمت الفوترة</option><option value="waived">متابعة موقوفة</option></select></div>
                    <div><label class="block text-xs font-semibold text-gray-600 mb-1">شهر الخروج</label>
                        <select id="bmtMonth" onchange="bmtApplyFilters()" class="${inp}"><option value="">الكل</option></select></div>
                    <div><label class="block text-xs font-semibold text-gray-600 mb-1">القرارات</label>
                        <select id="bmtKind" onchange="bmtApplyFilters()" class="${inp}"><option value="">الكل</option>
                            <option value="normal">عادي (225,000)</option><option value="one">قرار واحد فقط</option><option value="exception">استثناء (إجمالي أقل من 225,000)</option></select></div>
                    <div><label class="block text-xs font-semibold text-gray-600 mb-1">المرحلة</label>
                        <select id="bmtStage" onchange="bmtApplyFilters()" class="${inp}"><option value="">الكل</option>
                            ${Object.keys(STAGE_LABELS).filter(k => k !== 'closed').map(k => `<option value="${k}">${STAGE_LABELS[k]}</option>`).join('')}</select></div>
                </div>
                <div id="bmtStaysTable"></div>
                <div id="bmtStaysPager" class="flex justify-center items-center gap-3 mt-4 text-sm"></div>
            </div>

            <div id="bmtPanelAnalysis" class="p-5 hidden"><div id="bmtAnalysisHost"></div></div>

            <div id="bmtPanelLate" class="p-5 hidden">
                <div class="grid grid-cols-1 md:grid-cols-4 gap-3 mb-4">
                    <div class="md:col-span-2"><label class="block text-xs font-semibold text-gray-600 mb-1">بحث (اسم / رقم قومي)</label>
                        <input id="bmtLSearch" oninput="bmtApplyLateFilters()" class="${inp}" placeholder="بحث..."></div>
                    <div><label class="block text-xs font-semibold text-gray-600 mb-1">الحالة</label>
                        <select id="bmtLStatus" onchange="bmtApplyLateFilters()" class="${inp}"><option value="">الكل</option>
                            <option value="open">قائم (لم تتم الفوترة بعد)</option><option value="resolved">فُوتر بعد الموعد</option>
                            <option value="excused">مبرَّر</option><option value="unexcused">غير مبرَّر</option></select></div>
                    <div class="flex items-end"><span class="text-xs text-gray-500" id="bmtLCount"></span></div>
                </div>
                <div id="bmtLateSummary" class="mb-4"></div>
                <div id="bmtLateTable"></div>
                <div id="bmtLatePager" class="flex justify-center items-center gap-3 mt-4 text-sm"></div>
            </div>
        </div>
        <div id="bmtModalHost"></div>`;
    }

    window.bmtSwitchTab = function (tab) {
        _tab = tab;
        const map = { months: ['bmtPanelMonths', 'bmtTabMonths'], stays: ['bmtPanelStays', 'bmtTabStays'], analysis: ['bmtPanelAnalysis', 'bmtTabAnalysis'], late: ['bmtPanelLate', 'bmtTabLate'] };
        Object.keys(map).forEach(k => {
            const p = document.getElementById(map[k][0]), t = document.getElementById(map[k][1]);
            if (p) p.classList.toggle('hidden', k !== tab);
            if (t) {
                const on = k === tab;
                t.classList.toggle('border-teal-500', on); t.classList.toggle('text-teal-700', on); t.classList.toggle('bg-teal-50', on);
                t.classList.toggle('border-transparent', !on); t.classList.toggle('text-gray-500', !on);
            }
        });
    };

    /* ─── load ──────────────────────────────────────────────────────────────── */
    async function load() {
        if (_loading) return;
        _loading = true;
        const host = document.getElementById('bmtMonthsHost');
        if (host && !_rows.length) host.innerHTML = '<div class="text-center text-gray-400 py-12"><i class="ri-loader-4-line animate-spin text-2xl block mb-2"></i> جاري التحميل...</div>';
        try {
            _warn = '';
            const [rows, runs, live, recs] = await Promise.all([
                fetchAll('bmt_stay_tracking', '*', 'order=check_out_date.desc').catch(e => { _warn = 'جداول المتابعة غير جاهزة (' + e.message + ') - يرجى تشغيل ملف SQL الخاص بزرع النخاع.'; return []; }),
                fetchAll('bmt_tracker_runs', '*', 'order=started_at.desc&limit=1').catch(() => []),
                fetchLiveBmt().catch(e => { _warn = (_warn ? _warn + ' | ' : '') + 'تعذر قراءة حالات الخروج من زرع النخاع: ' + e.message; return null; }),
                fetchAll('bmt_stay_receipts', 'receipt_id,admission_id,decree_number,role,registered_on,value,counted,status_text,status_code', 'order=registered_on.asc')
                    .catch(e => { _warn = (_warn ? _warn + ' | ' : '') + 'تعذر قراءة فواتير القرارات: ' + e.message; return []; }),
            ]);
            // ── sync with the admissions module (the live admission is the source of truth) ──
            _liveOk = Array.isArray(live);
            _removed = [];
            let kept = rows;
            let qualifying = [];
            if (_liveOk) {
                const byId = new Map(live.map(x => [x.admission_id, x]));
                qualifying = live.filter(x => x.financial_category_id === FIN_CATEGORY_ID);
                kept = [];
                rows.forEach(r => {
                    const lv = byId.get(r.admission_id);
                    const why = removalReason(lv);
                    if (why) { _removed.push({ id: r.admission_id, name: r.patient_name || (lv && lv.patient_name) || '', nid: r.patient_nid || '', why }); return; }
                    r.check_out_date = d10(r.check_out_date); r.check_in_date = d10(r.check_in_date);
                    r.due_date = d10(r.due_date); r.billed_on = d10(r.billed_on);
                    if (lv.check_out_date !== r.check_out_date) { r.check_out_date = lv.check_out_date; r.due_date = addWorkDays(lv.check_out_date, BILL_DAYS_AFTER_DISCHARGE); r._live = true; }
                    r.check_in_date = lv.check_in_date;
                    if (lv.patient_name) r.patient_name = lv.patient_name;
                    if (lv.patient_nid) r.patient_nid = lv.patient_nid;
                    r.departure_type = lv.departure_type;
                    kept.push(r);
                });
            } else {
                // cannot verify against the admissions module: only honour what the script already excluded
                kept = rows.filter(r => !r.excluded_reason);
                kept.forEach(r => { r.check_out_date = d10(r.check_out_date); r.check_in_date = d10(r.check_in_date); r.due_date = d10(r.due_date); r.billed_on = d10(r.billed_on); });
            }
            _recs = new Map();
            recs.forEach(c => { if (c.counted === false) return; (_recs.get(c.admission_id) || _recs.set(c.admission_id, []).get(c.admission_id)).push(c); });
            _rows = kept.concat(buildPendingRows(qualifying, new Set(rows.map(r => r.admission_id))));
            _runs = (runs && runs[0]) || null;
            renderAll();
        } catch (err) {
            console.error('BMT billing load error:', err);
            if (host) host.innerHTML = `<div class="text-center text-red-500 py-10 text-sm">تعذر التحميل: ${esc(err.message)}</div>`;
            toast('❌ تعذر تحميل بيانات متابعة زرع النخاع: ' + err.message, 'error');
        } finally { _loading = false; }
    }
    window.bmtReload = function () { load(); };
    window.loadBmtRevenueCycle = function () { load(); };

    function renderAll() {
        const today = todayCairo();
        _months = buildMonths(_rows, today);
        _ledger = buildLedger(_rows, _recs, today);
        _stats = buildStats(_rows, _recs, _ledger, today);
        renderLastCheck();
        renderRemoved();
        renderCards(today);
        renderMonths();
        renderAnalysis();
        const sel = document.getElementById('bmtMonth');
        if (sel) {
            const keep = sel.value;
            sel.innerHTML = '<option value="">الكل</option>' + _months.slice().reverse().map(m => `<option value="${m.month}">${mLabel(m.month)}</option>`).join('');
            sel.value = keep;
        }
        bmtApplyFilters();
        bmtApplyLateFilters();
    }

    function renderLastCheck() {
        const el = document.getElementById('bmtLastCheck');
        if (!el) return;
        let latest = null;
        _rows.forEach(r => { if (r.last_checked_at && (!latest || r.last_checked_at > latest)) latest = r.last_checked_at; });
        const ts = latest || (_runs && (_runs.finished_at || _runs.started_at));
        let html = `آخر مراجعة: <b>${fmtDateTime(ts)}</b>`;
        if (_runs && _runs.ok === false) html += ' <span class="text-red-600 font-semibold">- لم تكتمل آخر مراجعة آلية</span>';
        const failed = _rows.filter(r => r.last_check_ok === false).length;
        if (failed) html += ` <span class="text-amber-600 font-semibold">- ${failed} حالة لم تكتمل مراجعتها</span>`;
        const unchecked = _rows.filter(r => r._unchecked).length;
        if (unchecked) html += ` <span class="text-blue-700 font-semibold">- ${unchecked} حالة بانتظار أول مراجعة على المجالس الطبية</span>`;
        if (_warn) html += `<div class="text-xs text-red-600 mt-1">${esc(_warn)}</div>`;
        el.innerHTML = html;
    }

    function renderRemoved() {
        const el = document.getElementById('bmtRemovedNotice');
        if (!el) return;
        if (!_removed.length) { el.innerHTML = ''; return; }
        el.innerHTML = `<details class="mb-5 bg-slate-50 border border-slate-200 rounded-xl p-3 text-xs text-slate-700">
            <summary class="cursor-pointer font-semibold">تم استبعاد ${_removed.length} حالة من المتابعة تلقائياً بعد تعديلها في موديول الدخول والخروج</summary>
            <ul class="list-disc pr-5 mt-2 space-y-1">${_removed.map(x => `<li><b>${esc(x.name || '—')}</b> ${nidBtn(x.nid)} - ${esc(x.why)}</li>`).join('')}</ul>
            <div class="mt-2 text-gray-500">تعود الحالة تلقائياً إذا أُعيدت فئتها إلى نفقة الدولة.</div></details>`;
    }

    function renderCards(today) {
        const live = _rows.filter(r => r.manual_status !== 'waived' && accrualOf(r) > MONEY_EPS);
        let billedN = 0, unbilledN = 0;
        live.forEach(r => { if (effective(r, today) === 'closed') billedN++; else unbilledN++; });
        const exc = _rows.filter(r => r.manual_status !== 'waived' && isException(r)).length;
        const t = _ledger.total;
        const oneDec = live.filter(r => decreesOf(r).count === 1).length;
        const card = (n, label, c) => `<div class="bg-${c}-50 border border-${c}-200 rounded-xl p-3 text-center"><div class="text-xl font-extrabold text-${c}-700">${n}</div><div class="text-xs text-${c}-600 mt-1">${label}</div></div>`;
        const openUnexcused = live.filter(r => effective(r, today) === 'delayed' && !r.delay_excused).length;
        const curM = _ledger.months.length ? _ledger.months[_ledger.months.length - 1] : null;
        document.getElementById('bmtSummaryCards').innerHTML =
            card(live.length, `إجمالي الخارجين (بقيمة قراراتهم الفعلية ${money(t ? t.dischargedV : 0)})`, 'blue') +
            card(billedN, 'أُغلقت فوترتهم (القراران مستنفدان)', 'emerald') +
            card(unbilledN, 'لديهم رصيد لم يُفوتر بعد', 'amber') +
            card(money(t ? t.unbilledV : 0), `المستحق القائم منذ ${mLabel(mOf(TRACK_FROM))} (قيمة)`, 'purple') +
            card(money(curM ? curM.billedV : 0), 'مُفوتر في الشهر الحالي (قيمة)', 'teal') +
            card(openUnexcused, 'متأخرون غير مبرَّرين', 'red') +
            card(oneDec, 'صدر لهم قرار واحد فقط', 'sky') +
            card(exc, 'استثناءات (إجمالي القرارين أقل من 225,000 - تُحتسب بقيمتها الفعلية)', 'gray');
    }

    /* ─── monthly tab ───────────────────────────────────────────────────────── */
    function renderMonths() {
        const host = document.getElementById('bmtMonthsHost');
        if (!host) return;
        if (!_ledger.months.length) { host.innerHTML = '<div class="text-center text-gray-400 py-12 text-sm">لا توجد حالات خروج مسجلة منذ ' + fmtDate(TRACK_FROM) + '</div>'; return; }
        host.innerHTML = ledgerHTML();
    }

    function ledgerHTML() {
        const L = _ledger;
        if (!L.months.length) return '';
        const t = L.total;
        const exceptions = _rows.filter(r => r.manual_status !== 'waived' && isException(r));
        const rowsHtml = L.months.slice().reverse().map(m => `<tr class="border-b hover:bg-gray-50">
            <td class="p-2 font-bold">${mLabel(m.month)}</td>
            <td class="p-2">${money(m.openingV)}</td>
            <td class="p-2 text-blue-700">${m.newN} حالة<div class="text-[11px] text-gray-500">${money(m.newV)}</div></td>
            <td class="p-2 text-emerald-700 font-bold">${money(m.billedV)}<div class="text-[11px] font-normal text-gray-500">خارجو الشهر ${money(m.fromThisV)}${m.fromOldV ? ` · شهور سابقة ${money(m.fromOldV)}` : ''}</div>${m.fromOldV ? `<div class="text-[11px] text-gray-500">${Object.keys(m.byOrigin).filter(o => o !== m.month).sort().map(o => `من ${mLabel(o)}: ${money(m.byOrigin[o])}`).join(' ، ')}</div>` : ''}</td>
            <td class="p-2">${m.closedN} حالة</td>
            <td class="p-2 font-bold ${m.closingV > MONEY_EPS ? 'text-amber-700' : 'text-gray-400'}">${money(m.closingV)}<div class="text-[11px] font-normal text-gray-500">${m.closingN} حالة لها رصيد</div></td>
            <td class="p-2 text-[11px] text-gray-600">قرارات صادرة: <b>${money(m.issuedV)}</b><br>قرارات لم تصدر بعد: <b>${money(m.pendingV)}</b></td>
            <td class="p-2"><button onclick="bmtMonthDetails('${m.month}')" class="text-teal-700 hover:underline text-xs">التفاصيل</button></td></tr>`).join('');
        return `
        <div class="text-xs text-gray-500 mb-3">كل حالة تُنسب إلى شهر خروجها وتُحتسب بالقيمة الفعلية لقراراتها (القرارات الصادرة بقيمتها + القرار الذي لم يصدر بعد بقيمته الاسمية: 125,000 للأول أو 100,000 للثاني). كل فاتورة مسجلة تُخصم من رصيد قرارها في شهر تسجيلها. المستحق القائم في نهاية الشهر = المرحَّل + الخارجون هذا الشهر - المُفوتر هذا الشهر.</div>
        <div class="grid grid-cols-2 md:grid-cols-4 gap-2 mb-3">
            ${statCard(`إجمالي ما خرج منذ ${fmtDate(TRACK_FROM)}`, `${t.dischargedN} حالة`, money(t.dischargedV), 'bg-blue-50 border-blue-200 text-blue-800')}
            ${statCard('إجمالي ما فُوتر فعلياً', money(t.billedV), '', 'bg-emerald-50 border-emerald-200 text-emerald-800')}
            ${statCard('إجمالي المستحق القائم حتى اليوم', money(t.unbilledV), `${L.months[L.months.length - 1].closingN} حالة لها رصيد`, 'bg-purple-50 border-purple-200 text-purple-800')}
            ${statCard('استثناءات (تُحتسب بقيمتها الفعلية)', `${exceptions.length} حالة`, 'إجمالي قراريها أقل من 225,000', 'bg-gray-50 border-gray-300 text-gray-700')}
        </div>
        <div class="overflow-x-auto"><table class="w-full text-sm text-right">
            <thead class="bg-gray-100 text-gray-600 text-xs"><tr><th class="p-2">الشهر</th><th class="p-2">مرحَّل من الشهور السابقة</th><th class="p-2">خرج هذا الشهر (استحقاق)</th>
                <th class="p-2">مُفوتر هذا الشهر (قيمة الفواتير المسجلة)</th><th class="p-2">حالات أُغلقت</th><th class="p-2">مستحق قائم في نهاية الشهر</th><th class="p-2">تفصيل المستحق</th><th class="p-2"></th></tr></thead>
            <tbody>${rowsHtml}</tbody></table></div>
        <div class="text-[11px] text-gray-500 mt-2">«حالات أُغلقت» = حالات استُنفد رصيدها بالكامل (القراران صادران ومفوتران) حتى نهاية الشهر. الفاتورة المؤرخة قبل الخروج تُحتسب في شهر الخروج، ولا تتجاوز فوترة القرار قيمته.</div>
        ${exceptions.length ? `${secTitle('ri-error-warning-line', 'الاستثناءات (إجمالي القرارين أقل من 225,000 - محتسبة بقيمتها الفعلية)')}${miniTable(['المريض', 'الخروج', 'عدد القرارات', 'إجمالي القرارين', 'المُفوتر', 'المتبقي'],
            exceptions.map(r => [`<b>${esc(r.patient_name || '—')}</b><div class="text-[11px] text-gray-500">${nidBtn(r.patient_nid)}</div>`, fmtDate(r.check_out_date), decreesOf(r).count, money(decreesOf(r).total), money(r.billed_value || 0), money(r.remaining_value)]))}` : ''}`;
    }

    // month drill-down: money first (what was discharged, what receipts were registered, what is still owed and why)
    window.bmtMonthDetails = function (month) {
        const m = _ledger.months.find(x => x.month === month);
        if (!m) return;
        const patient = r => `<b>${esc(r.patient_name || '—')}</b><div class="text-[11px] text-gray-500">${nidBtn(r.patient_nid)}</div>`;
        const evOf = (r, upto, only) => _ledger.events.filter(e => e.r === r && (only ? e.month === upto : e.month <= upto)).reduce((s, e) => s + e.amt, 0);
        const openOf = r => m.openList.find(x => x.r === r);
        // 1) patients discharged this month
        const disRows = m.newRows.slice().sort((a, b) => a.check_out_date.localeCompare(b.check_out_date)).map(r => {
            const o = openOf(r), acc = accrualOf(r);
            const state = o ? (o.parts.some(p => !p.issued) ? '<span class="text-sky-700">قرار لم يصدر بعد</span>' : '<span class="text-amber-700">رصيد على قرارات صادرة</span>') : '<span class="text-emerald-700">أُغلقت</span>';
            return [patient(r), fmtDate(r.check_out_date), money(acc), money(evOf(r, month, true)), money(evOf(r, month, false)),
                    money(o ? o.iss : 0), money(o ? o.pen : 0), state];
        });
        // 2) closing balance, patient by patient
        const open = m.openList.slice().sort((a, b) => a.r.check_out_date.localeCompare(b.r.check_out_date));
        const decDesc = o => o.parts.map(p => p.slot.key
            ? `${p.issued ? 'قرار ' + esc(p.slot.key) : 'قرار ' + esc(p.slot.key) + ' (صدر لاحقاً)'}: ${money(p.balance)}`
            : `قرار ${p.slot.value === FIRST_VALUE ? 'أول' : 'ثانٍ'} لم يصدر (اسمي): ${money(p.balance)}`).join('<br>');
        const openRows = open.map(o => [patient(o.r), mLabel(mOf(o.r.check_out_date)), money(o.accrual), money(o.paid), money(o.iss), money(o.pen), `<b>${money(o.iss + o.pen)}</b>`, `<span class="text-[11px]">${decDesc(o)}</span>`]);
        const issuedDecs = open.reduce((s, o) => s + o.parts.filter(p => p.issued).length, 0);
        const pendingDecs = open.reduce((s, o) => s + o.parts.filter(p => !p.issued).length, 0);
        const byOrigin = Object.keys(m.openByOrigin).sort().map(o => `من ${mLabel(o)}: ${m.openByOrigin[o].n} حالة · ${money(m.openByOrigin[o].v)}`).join(' ، ');
        modal(`
            <div class="flex justify-between items-start mb-3"><h3 class="text-lg font-bold">شهر ${mLabel(month)}</h3>
                <button onclick="bmtCloseModal()" class="text-gray-400 hover:text-gray-700 text-xl"><i class="ri-close-line"></i></button></div>
            <div class="grid grid-cols-2 md:grid-cols-4 gap-2">
                ${statCard('خرج هذا الشهر (استحقاق)', `${m.newN} حالة`, money(m.newV), 'bg-blue-50 border-blue-200 text-blue-800')}
                ${statCard('فواتير مسجلة هذا الشهر', money(m.billedV), `خارجو الشهر ${money(m.fromThisV)} · شهور سابقة ${money(m.fromOldV)}`, 'bg-emerald-50 border-emerald-200 text-emerald-800')}
                ${statCard('حالات استُنفد رصيدها هذا الشهر', `${m.closedN} حالة`, 'القراران صادران ومفوتران بالكامل', 'bg-teal-50 border-teal-200 text-teal-800')}
                ${statCard('مستحق قائم في نهاية الشهر', money(m.closingV), `${m.closingN} حالة · صادر ${money(m.issuedV)} + لم يصدر ${money(m.pendingV)}`, 'bg-purple-50 border-purple-200 text-purple-800')}
            </div>
            <div class="text-[11px] text-gray-500 mt-2">المستحق القائم = المرحَّل ${money(m.openingV)} + الخارجون ${money(m.newV)} - الفواتير المسجلة ${money(m.billedV)} = ${money(m.closingV)}</div>
            ${secTitle('ri-user-line', `خارجو ${mLabel(month)}: ما فُوتر من قيمة قراراتهم وما تبقى`, `${m.newN} حالة · ${money(m.newV)}`)}
            ${miniTable(['المريض', 'الخروج', 'قيمة القرارات', 'فُوتر في الشهر', 'فُوتر حتى نهاية الشهر', 'متبقي على قرارات صادرة', 'متبقي على قرارات لم تصدر', 'الحالة'], disRows)}
            ${secTitle('ri-money-dollar-circle-line', `الفواتير المسجلة في ${mLabel(month)}`, `${money(m.billedV)}`)}
            ${miniTable(['المريض', 'شهر الخروج', 'تاريخ الفاتورة', 'القرار', 'المبلغ المحتسب', 'بعد الخروج (يوم)'],
                m.events.slice().sort((a, b) => a.day.localeCompare(b.day)).map(e => [patient(e.r), mLabel(e.origin), fmtDate(e.day), esc(e.decree || (e.settled ? 'إغلاق' : '—')), money(e.amt), daysBetween(e.r.check_out_date, e.day)]))}
            ${secTitle('ri-pie-chart-line', `من أين جاء المستحق القائم في نهاية ${mLabel(month)}`, `${money(m.closingV)} · ${m.closingN} حالة`)}
            <div class="text-xs text-gray-600 mb-2">${byOrigin || '—'}<br>أرصدة على ${issuedDecs} قرار صادر: <b>${money(m.issuedV)}</b> · أرصدة على ${pendingDecs} قرار لم يصدر بعد (بالقيمة الاسمية): <b>${money(m.pendingV)}</b></div>
            ${miniTable(['المريض', 'شهر الخروج', 'قيمة القرارات', 'فُوتر حتى نهاية الشهر', 'متبقي - قرارات صادرة', 'متبقي - لم تصدر', 'إجمالي المتبقي', 'التفصيل'], openRows.concat(openRows.length ? [[ '<b>الإجمالي</b>', '', '', '', `<b>${money(m.issuedV)}</b>`, `<b>${money(m.pendingV)}</b>`, `<b>${money(m.closingV)}</b>`, '' ]] : []))}`, true);
    };

    /* ─── statistical analysis tab ──────────────────────────────────────────── */
    const f1 = v => (v == null ? '—' : (Math.round(v * 10) / 10).toLocaleString('en-US'));
    const sumCells = x => (x ? `${f1(x.mean)}<div class="text-[11px] text-gray-500">وسيط ${f1(x.median)} · 90% ≤ ${f1(x.p90)} · أقصى ${f1(x.max)} (ن=${x.n})</div>` : '—');
    const STAGE_ORDER = ['awaiting_decrees', 'decree_missing', 'awaiting_billing', 'partially_billed', 'data_pending', 'manual', 'unknown'];

    function renderAnalysis() {
        const host = document.getElementById('bmtAnalysisHost');
        if (!host) return;
        const st = _stats;
        if (!st || !st.items.length) { host.innerHTML = '<div class="text-center text-gray-400 py-12 text-sm">لا توجد حالات كافية للتحليل بعد</div>'; return; }
        const o = st.overall, today = todayCairo();
        const compRows = st.comps.map(c => `<tr class="border-b"><td class="p-2">${c.label}</td><td class="p-2 font-bold">${f1(c.mean)} يوم</td>
            <td class="p-2 w-48"><div class="h-2 bg-gray-200 rounded-full overflow-hidden"><div class="h-2 rounded-full ${st.bottleneck && st.bottleneck.k === c.k ? 'bg-red-500' : 'bg-teal-500'}" style="width:${c.share.toFixed(0)}%"></div></div></td>
            <td class="p-2 text-xs text-gray-600">${f1(c.share)}%</td></tr>`).join('');
        const maxH = Math.max(1, ...st.hist.map(h => h.n));
        const hist = st.hist.map(h => `<div class="flex items-center gap-2 text-xs mb-1"><span class="w-14 text-gray-600">${h.label} يوم</span>
            <div class="flex-1 h-3 bg-gray-100 rounded"><div class="h-3 rounded bg-indigo-400" style="width:${(100 * h.n / maxH).toFixed(0)}%"></div></div><b class="w-8 text-left">${h.n}</b></div>`).join('');
        const monthRows = st.months.slice().reverse().map(m => [`<b>${mLabel(m.month)}</b>`, m.n, `${m.billedN} / ${m.open} مفتوح`, sumCells(m.total), f1(m.wait && m.wait.mean), f1(m.work && m.work.mean),
            m.onTimePct == null ? '—' : f1(m.onTimePct) + '%', m.late]);
        const stageRows = Object.keys(st.stages).sort((a, b) => STAGE_ORDER.indexOf(a) - STAGE_ORDER.indexOf(b)).map(k => {
            const g = st.stages[k], ag = summ(g.age);
            return [esc(k === 'manual' ? 'إجراء يدوي' : (STAGE_LABELS[k] || k)), g.n, money(g.value), ag ? f1(ag.mean) + ' يوم' : '—', ag ? ag.max + ' يوم' : '—', g.late];
        });
        const b = st.bottleneck;
        const verdict = b ? `<div class="bg-red-50 border border-red-200 rounded-xl p-3 text-sm text-red-800 mb-4"><b>الاختناق الرئيسي:</b> ${b.label} — متوسط ${f1(b.mean)} يوم (${f1(b.share)}% من الزمن بين الخروج والفوترة الكاملة).
            ${st.late.n ? `<div class="mt-1 text-xs">من ${st.late.n} حالة متأخرة: ${st.late.decree_wait} بسبب انتظار صدور القرارات (الفاتورة وقعت خلال ${BILL_DAYS_AFTER_DISCHARGE} أيام عمل من توفر القرارين) و${st.late.billing} بسبب بطء الفوترة بعد توفر القرارين.</div>` : ''}
            ${st.slowerDecree ? `<div class="mt-1 text-xs">القرار الأبطأ في الاستنفاد: ${st.slowerDecree === 'dec2' ? 'الثاني (100,000)' : 'الأول'} (متوسط ${f1(st.slowerDecree === 'dec2' ? st.d2m : st.d1m)} يوم من الخروج مقابل ${f1(st.slowerDecree === 'dec2' ? st.d1m : st.d2m)}).</div>` : ''}</div>`
            : '<div class="bg-gray-50 border rounded-xl p-3 text-xs text-gray-600 mb-4">لا توجد حالات مفوترة بالكامل بعد لتحديد الاختناق.</div>';
        host.innerHTML = `
        <div class="text-xs text-gray-500 mb-3">التحليل على الحالات العادية فقط (225,000) — الاستثناءات موثَّقة في تبويب الملخص الشهري ولا تدخل في الأرقام. الأيام تقويمية ما لم يُذكر "يوم عمل".</div>
        ${verdict}
        <div class="grid grid-cols-2 md:grid-cols-4 gap-2 mb-2">
            ${statCard('حالات فُوترت بالكامل', `${st.done.length}`, st.onTimePct == null ? '' : `${f1(st.onTimePct)}% في الموعد (${BILL_DAYS_AFTER_DISCHARGE} أيام عمل)`, 'bg-emerald-50 border-emerald-200 text-emerald-800')}
            ${statCard('متوسط الخروج ← الفوترة الكاملة', o.total ? f1(o.total.mean) + ' يوم' : '—', o.total ? `وسيط ${f1(o.total.median)} · 90% ≤ ${f1(o.total.p90)} · أقصى ${f1(o.total.max)}` : '', 'bg-blue-50 border-blue-200 text-blue-800')}
            ${statCard('بأيام العمل', o.totalWork ? f1(o.totalWork.mean) + ' يوم عمل' : '—', o.totalWork ? `وسيط ${f1(o.totalWork.median)} · أقصى ${f1(o.totalWork.max)}` : '', 'bg-indigo-50 border-indigo-200 text-indigo-800')}
            ${statCard('حالات مفتوحة / متأخرة', `${st.items.length - st.done.length} / ${st.late.n}`, `مستحق قائم ${money(_ledger.total ? _ledger.total.unbilledV : 0)}`, 'bg-amber-50 border-amber-200 text-amber-800')}
        </div>
        ${secTitle('ri-git-branch-line', 'تفكيك الزمن بين الخروج والفوترة الكاملة (الحالات المغلقة)')}
        <div class="overflow-x-auto"><table class="w-full text-sm text-right"><thead class="bg-gray-100 text-gray-600 text-xs"><tr><th class="p-2">المرحلة</th><th class="p-2">المتوسط</th><th class="p-2">النسبة</th><th class="p-2"></th></tr></thead><tbody>${compRows}</tbody></table></div>
        <div class="grid grid-cols-1 md:grid-cols-2 gap-4 mt-3">
            <div><div class="text-xs font-semibold text-gray-600 mb-1">توزيع الزمن من الخروج حتى الفوترة الكاملة</div>${hist}</div>
            <div class="text-xs"><div class="font-semibold text-gray-600 mb-1">استنفاد كل قرار (أيام من الخروج)</div>
                <div class="mb-1">القرار الأول: ${sumCells(o.dec1)}</div><div>القرار الثاني (100,000): ${sumCells(o.dec2)}</div>
                <div class="mt-2 font-semibold text-gray-600">من توفر القرارين حتى أول فاتورة: <span class="font-normal">${sumCells(o.prep)}</span></div>
                <div class="mt-1 font-semibold text-gray-600">من أول فاتورة حتى الاستنفاد: <span class="font-normal">${sumCells(o.spread)}</span></div></div>
        </div>
        ${secTitle('ri-calendar-2-line', 'الإحصاء الشهري (حسب شهر الخروج)')}
        ${miniTable(['الشهر', 'الحالات', 'فُوتر / مفتوح', 'الخروج ← الفوترة (يوم)', 'متوسط انتظار القرارات', 'متوسط عمل الفوترة', 'في الموعد', 'متأخر'], monthRows)}
        ${secTitle('ri-hourglass-line', 'الحالات المفتوحة حسب المرحلة (أين تتراكم المستحقات)')}
        ${miniTable(['المرحلة', 'عدد الحالات', 'المستحق المتبقي', 'متوسط العمر منذ الخروج', 'أقدم حالة', 'متأخر'], stageRows)}
        ${secTitle('ri-alarm-warning-line', 'أسباب التأخير')}
        <div class="grid grid-cols-3 gap-2">${statCard('إجمالي الحالات المتأخرة', st.late.n, `${st.late.openN} منها قائمة`, 'bg-red-50 border-red-200 text-red-800')}
            ${statCard('بسبب انتظار صدور القرارات', st.late.decree_wait, 'خارج سيطرة فريق الفوترة', 'bg-sky-50 border-sky-200 text-sky-800')}
            ${statCard('بسبب بطء الفوترة بعد توفر القرارين', st.late.billing, 'يحتاج متابعة', 'bg-amber-50 border-amber-200 text-amber-800')}</div>`;
    }

    /* ─── stays tab ─────────────────────────────────────────────────────────── */
    function badge(e) {
        const m = { delayed: ['bg-red-100 text-red-700', 'متأخر'], open: ['bg-blue-100 text-blue-700', 'مفتوح'],
                    closed: ['bg-emerald-100 text-emerald-700', 'مغلق'], waived: ['bg-gray-200 text-gray-700', 'متابعة موقوفة'] }[e];
        return `<span class="px-2 py-0.5 rounded-full text-xs font-semibold ${m[0]}">${m[1]}</span>`;
    }

    window.bmtApplyFilters = function () {
        const today = todayCairo();
        const q = (document.getElementById('bmtSearch')?.value || '').trim().toLowerCase();
        const st = document.getElementById('bmtStatus')?.value || '';
        const mo = document.getElementById('bmtMonth')?.value || '';
        const sg = document.getElementById('bmtStage')?.value || '';
        const kind = document.getElementById('bmtKind')?.value || '';
        _filtered = _rows.filter(r => {
            if (q && !`${r.patient_name || ''} ${r.patient_nid || ''} ${r.dec1_number || ''} ${r.dec2_number || ''}`.toLowerCase().includes(q)) return false;
            if (st && effective(r, today) !== st) return false;
            if (mo && mOf(r.check_out_date) !== mo) return false;
            if (sg && r.stage !== sg) return false;
            if (kind) { const dc = decreesOf(r).count; if (kind === 'exception' ? !isException(r) : kind === 'one' ? dc !== 1 : (isException(r) || dc === 0)) return false; }
            return true;
        });
        _filtered.sort((a, b) => (delayOf(b, today) - delayOf(a, today)) || String(a.due_date || '9999').localeCompare(String(b.due_date || '9999')));
        _page = 1;
        renderStays();
    };

    // one decree: number, date, value, how it was matched, consumed / remaining, receipts and their dates
    function decCell(r, p) {
        const num = r[p + '_number'];
        if (!num) return '<span class="text-amber-700 text-xs font-semibold">لم يصدر بعد</span>';
        const val = Number(r[p + '_value']) || 0, billed = Number(r[p + '_billed']) || 0, done = r[p + '_billed_on'] != null;
        const remaining = r[p + '_remaining'] != null ? Number(r[p + '_remaining']) : Math.max(0, val - Math.min(billed, val));
        const fr = d10(r[p + '_first_receipt_on']), lr = d10(r[p + '_last_receipt_on']);
        const lag = d10(r[p + '_billed_on']) ? daysBetween(r.check_out_date, d10(r[p + '_billed_on'])) : null;
        return `<div class="text-xs"><b>${esc(num)}</b>${r[p + '_source'] === 'description' ? ` <span title="${SOURCE_LABELS.description}" class="text-[10px] bg-sky-100 text-sky-700 rounded px-1">وصف</span>` : ''}</div>
            <div class="text-[11px] text-gray-500">${fmtDate(r[p + '_date'])} · ${money(val)}</div>
            <div class="text-[11px] text-emerald-700">مستهلك ${money(Math.min(billed, val))}</div>
            <div class="text-[11px] ${remaining > MONEY_EPS ? 'text-amber-700' : 'text-gray-400'}">متبقي ${money(remaining)}</div>
            ${fr ? `<div class="text-[11px] text-gray-500">فواتير: ${fmtDate(fr)}${lr && lr !== fr ? ' ← ' + fmtDate(lr) : ''}${r[p + '_receipts_n'] ? ` (${r[p + '_receipts_n']})` : ''}</div>` : ''}
            ${done ? `<div class="text-[11px] text-emerald-700">استُنفد ${fmtDate(r[p + '_billed_on'])}${lag != null ? ` · بعد ${lag} يوم` : ''}</div>` : ''}`;
    }

    function renderStays() {
        const today = todayCairo();
        const host = document.getElementById('bmtStaysTable');
        if (!host) return;
        if (!_filtered.length) { host.innerHTML = '<div class="text-center text-gray-400 py-12 text-sm">لا توجد حالات مطابقة</div>'; document.getElementById('bmtStaysPager').innerHTML = ''; return; }
        const pages = Math.ceil(_filtered.length / PAGE_SIZE);
        _page = Math.min(_page, pages);
        const slice = _filtered.slice((_page - 1) * PAGE_SIZE, _page * PAGE_SIZE);
        const act = canAct();
        host.innerHTML = `<div class="overflow-x-auto"><table class="w-full text-sm text-right">
            <thead class="bg-gray-100 text-gray-600 text-xs"><tr>
                <th class="p-2">المريض</th><th class="p-2">الدخول / الخروج</th><th class="p-2">الاستحقاق (7 أيام عمل)</th>
                <th class="p-2">القرار الأول (${money(FIRST_VALUE)} عادةً)</th><th class="p-2">القرار الثاني (${money(SECOND_VALUE)})</th><th class="p-2">القرارات</th>
                <th class="p-2">المُفوتر / الإجمالي</th><th class="p-2">تاريخ الفوترة الكاملة</th><th class="p-2">التأخير (أيام)</th>
                <th class="p-2">المرحلة</th><th class="p-2">الحالة</th><th class="p-2"></th></tr></thead>
            <tbody>${slice.map(r => {
                const e = effective(r, today), d = delayOf(r, today);
                const stageTxt = r.manual_status ? (r.manual_status === 'waived' ? 'متابعة موقوفة (إجراء يدوي)' : 'مغلق (إجراء يدوي) - تم التحصيل') : (STAGE_LABELS[r.stage] || r.stage || '—');
                return `<tr class="border-b hover:bg-gray-50 ${e === 'delayed' ? 'bg-red-50/40' : ''}">
                    <td class="p-2"><div class="font-semibold">${esc(r.patient_name || '—')}</div><div class="text-xs text-gray-500">${nidBtn(r.patient_nid)}</div></td>
                    <td class="p-2 whitespace-nowrap">${fmtDate(r.check_in_date)}<br>${fmtDate(r.check_out_date)}</td>
                    <td class="p-2 whitespace-nowrap">${fmtDate(r.due_date)}</td>
                    <td class="p-2">${decCell(r, 'dec1')}</td>
                    <td class="p-2">${decCell(r, 'dec2')}</td>
                    <td class="p-2 whitespace-nowrap text-xs">${(() => { const dd = decreesOf(r); return `<b>${dd.count} / 2</b><div class="text-[11px] text-gray-500">${money(dd.total)}</div>${isException(r) ? '<div class="text-[10px] font-semibold text-gray-700 bg-gray-200 rounded px-1 mt-0.5">استثناء</div>' : (dd.count === 1 ? '<div class="text-[10px] text-sky-700">القرار الثاني قيد الإصدار</div>' : '')}`; })()}</td>
                    <td class="p-2 whitespace-nowrap"><b>${money(r.billed_value || 0)}</b><div class="text-[11px] text-gray-500">من ${money(bundleOf(r))}</div><div class="text-[11px] text-amber-700">متبقي ${money(r.remaining_value != null ? r.remaining_value : bundleOf(r))}</div></td>
                    <td class="p-2 whitespace-nowrap">${fmtDate(r.billed_on)}${r.days_to_bill != null ? `<div class="text-[11px] text-gray-500">بعد ${r.days_to_bill} يوم من الخروج</div>` : ''}</td>
                    <td class="p-2 font-bold ${d ? 'text-red-600' : 'text-gray-400'}">${d || '—'}${r.delay_excused ? '<div class="text-[10px] text-emerald-700 font-semibold">مبرَّر</div>' : ''}</td>
                    <td class="p-2 text-xs">${esc(stageTxt)}${r.last_check_ok === false ? `<div class="text-amber-600" title="${esc(r.error_note)}">⚠ مراجعة غير مكتملة</div>` : ''}</td>
                    <td class="p-2">${badge(e)}${r.manual_reason ? `<div class="text-xs text-gray-500 max-w-[10rem]" title="${esc(r.manual_reason)}">${esc(r.manual_by || '')}</div>` : ''}</td>
                    <td class="p-2 whitespace-nowrap">
                        <button onclick="bmtDetails(${Number(r.admission_id)})" class="text-teal-700 hover:underline text-xs">تفاصيل</button>
                        ${act ? `<button onclick="bmtOverride(${Number(r.admission_id)})" class="text-gray-600 hover:underline text-xs mr-2">إغلاق / إيقاف</button>` : ''}
                    </td></tr>`;
            }).join('')}</tbody></table></div>`;
        document.getElementById('bmtStaysPager').innerHTML = pagerHTML(_page, pages, 'bmtPage', _filtered.length);
    }

    function pagerHTML(page, pages, fn, total) {
        if (pages <= 1) return `<span class="text-gray-500">${total} حالة</span>`;
        return `<button ${page <= 1 ? 'disabled' : ''} onclick="${fn}(-1)" class="px-3 py-1 border rounded disabled:opacity-40">السابق</button>
            <span>${page} / ${pages} <span class="text-gray-500">(${total})</span></span>
            <button ${page >= pages ? 'disabled' : ''} onclick="${fn}(1)" class="px-3 py-1 border rounded disabled:opacity-40">التالي</button>`;
    }
    window.bmtPage = function (d) { _page += d; renderStays(); };
    window.bmtLPage = function (d) { _lPage += d; renderLate(); };

    /* ─── detail window ─────────────────────────────────────────────────────── */
    function modal(html, wide) {
        const host = document.getElementById('bmtModalHost');
        host.innerHTML = `<div class="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4" onclick="if(event.target===this)bmtCloseModal()">
            <div class="bg-white rounded-2xl shadow-xl w-full ${wide ? 'max-w-6xl' : 'max-w-3xl'} max-h-[92vh] overflow-y-auto p-6" dir="rtl">${html}</div></div>`;
    }
    window.bmtCloseModal = function () { const h = document.getElementById('bmtModalHost'); if (h) h.innerHTML = ''; };
    const secTitle = (icon, text, extra) => `<h4 class="font-bold text-sm text-slate-800 mt-6 mb-2 flex items-center gap-2 border-b pb-1"><i class="${icon} text-teal-600"></i>${text}${extra ? `<span class="mr-auto text-xs font-normal text-gray-500">${extra}</span>` : ''}</h4>`;
    const fld = (label, value) => `<div class="bg-slate-50 rounded-lg px-3 py-2"><div class="text-[11px] text-gray-500 mb-0.5">${label}</div><div class="text-sm font-medium text-gray-800 break-words">${value == null || value === '' ? '—' : value}</div></div>`;
    const statCard = (label, val, sub, tone) => `<div class="border rounded-xl p-3 ${tone}"><div class="text-[11px] text-gray-600 mb-1">${label}</div><div class="text-lg font-extrabold leading-tight">${val}</div>${sub ? `<div class="text-[11px] text-gray-500 mt-1">${sub}</div>` : ''}</div>`;
    const miniTable = (heads, rows) => rows.length
        ? `<div class="overflow-x-auto"><table class="w-full text-xs text-right"><thead><tr>${heads.map(h => `<th class="p-2 bg-gray-100 text-gray-600">${h}</th>`).join('')}</tr></thead><tbody>${rows.map(c => `<tr class="border-b">${c.map(x => `<td class="p-2">${x}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
        : '<div class="text-xs text-gray-400 py-2">لا يوجد</div>';
    const pill = (cls, txt) => `<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold ${cls}">${txt}</span>`;

    // the script writes notes / errors in English: show them in Arabic
    function translateNote(text) {
        return String(text || '').split(/;\s*/).filter(Boolean).map(s => {
            s = s.trim(); let m;
            if ((m = s.match(/^decree (\d+) page not readable$/))) return `تعذرت قراءة صفحة القرار ${m[1]}`;
            if ((m = s.match(/^receipts of decree (\d+) not readable$/))) return `تعذرت قراءة فواتير القرار ${m[1]}`;
            if (s === 'decree search could not be read') return 'تعذرت قراءة قرارات المريض من المجالس الطبية';
            if (s === 'decree portal login failed') return 'تعذر الدخول إلى بوابة القرارات';
            if ((m = s.match(/^decree (\d+) \(value ([\d.,]+)\) is worded as '(.+)' - check the pairing$/))) return `القرار ${m[1]} (قيمة ${m[2]}) مكتوب على أنه «${m[3]}» - يرجى مراجعة الترتيب`;
            if ((m = s.match(/^decree (\d+): procedure text does not mention bone marrow$/))) return `القرار ${m[1]}: نص الإجراء لا يذكر زراعة النخاع`;
            if ((m = s.match(/^decree (\d+): receipts \(([\d.,]+)\) exceed the decree value \(([\d.,]+)\)$/))) return `القرار ${m[1]}: الفواتير (${m[2]}) تتجاوز قيمة القرار (${m[3]})`;
            if ((m = s.match(/^decree (\d+): consumed but the receipt date is unreadable - today is used$/))) return `القرار ${m[1]}: مستنفد لكن تاريخ الفاتورة غير مقروء - استُخدم تاريخ اليوم`;
            if ((m = s.match(/^(\d+) decrees of value ([\d.,]+) in the accepted window - the earliest \((\d+)\) is used$/))) return `يوجد ${m[1]} قرارات بقيمة ${m[2]} ضمن النافذة المقبولة - اعتُمد الأقدم (${m[3]})`;
            if ((m = s.match(/^(first|second) decree (\d+) \(value ([\d.,]+)\) matched by its description \(bone marrow\), not by a regular value$/))) return `القرار ${m[1] === 'first' ? 'الأول' : 'الثاني'} (${m[2]}) بقيمة ${m[3]} اعتُمد بحسب وصفه (زرع نخاع) وليس بقيمة عادية`;
            if ((m = s.match(/^decrees total ([\d.,]+) is above the standard ([\d.,]+) - accrual stays at the standard value$/))) return `إجمالي القرارين (${m[1]}) أعلى من القيمة المعتادة (${m[2]}) - يبقى المستحق على القيمة المعتادة`;
            if (s === 'the 100,000 decree is dated before the 125,000 decree') return 'قرار الـ 100,000 مؤرخ قبل قرار الـ 125,000';
            return s;
        });
    }

    window.bmtDetails = async function (admId) {
        const r = _rows.find(x => x.admission_id === admId);
        if (!r) return;
        modal('<div class="text-center text-gray-400 py-10"><i class="ri-loader-4-line animate-spin text-2xl"></i></div>');
        let recs = [];
        try { recs = r._unchecked ? [] : await fetchAll('bmt_stay_receipts', '*', `admission_id=eq.${admId}&order=registered_on.asc`); }
        catch (e) { /* shown below as empty */ }
        const today = todayCairo(), eff = effective(r, today), d = delayOf(r, today);
        const stageTxt = r.manual_status ? (r.manual_status === 'waived' ? 'متابعة موقوفة (إجراء يدوي)' : 'مغلق (إجراء يدوي) - تم التحصيل') : (STAGE_LABELS[r.stage] || r.stage || '—');
        const decBlock = (title, p, nominal) => {
            const num = r[p + '_number'];
            const list = recs.filter(c => c.decree_number === num);
            const val = Number(r[p + '_value']) || nominal;
            const counted = list.filter(c => c.counted !== false).reduce((s2, c) => s2 + (Number(c.value) || 0), 0);
            const billed = Math.min(val, Number(r[p + '_billed']) || counted);
            const remaining = Math.max(0, val - billed);
            const pctV = val > 0 ? Math.max(0, Math.min(100, billed / val * 100)) : 0;
            if (!num) return `${secTitle('ri-file-list-3-line', title)}<div class="bg-amber-50 border border-amber-200 rounded-lg p-3 text-xs text-amber-800">لم يصدر هذا القرار بعد على المجالس الطبية (القيمة الاسمية ${money(nominal)}) - يُنتظر صدوره بعد الخروج.</div>`;
            const lag = d => (d && r.check_out_date ? daysBetween(r.check_out_date, d10(d)) : null);
            return `${secTitle('ri-file-list-3-line', `${title} - ${esc(num)}`, r[p + '_billed_on'] ? pill('bg-emerald-100 text-emerald-700', 'مستنفد بتاريخ ' + fmtDate(r[p + '_billed_on']) + ` (بعد ${lag(r[p + '_billed_on'])} يوم من الخروج)`) : pill('bg-amber-100 text-amber-700', 'غير مستنفد'))}
                <div class="grid grid-cols-2 md:grid-cols-4 gap-2">
                    ${fld('تاريخ القرار', fmtDate(r[p + '_date']))}${fld('قيمة القرار', money(val))}
                    ${fld('المستهلك فعلياً', `<b class="text-emerald-700">${money(billed)}</b>`)}${fld('المتبقي للفوترة', `<b class="${remaining > MONEY_EPS ? 'text-amber-700' : 'text-gray-400'}">${money(remaining)}</b>`)}
                    ${fld('أول فاتورة', r[p + '_first_receipt_on'] ? `${fmtDate(r[p + '_first_receipt_on'])} (بعد ${lag(r[p + '_first_receipt_on'])} يوم)` : '—')}
                    ${fld('آخر فاتورة', r[p + '_last_receipt_on'] ? `${fmtDate(r[p + '_last_receipt_on'])} (بعد ${lag(r[p + '_last_receipt_on'])} يوم)` : '—')}
                    ${fld('طريقة المطابقة', esc(SOURCE_LABELS[r[p + '_source']] || '—'))}${fld('نص الإجراء', esc(r[p + '_procedure'] || ''))}
                </div>
                <div class="mt-2"><div class="h-2 bg-gray-200 rounded-full overflow-hidden"><div class="h-2 rounded-full bg-teal-500" style="width:${pctV.toFixed(1)}%"></div></div></div>
                <div class="mt-2">${miniTable(['رقم الفاتورة', 'تاريخ التسجيل', 'بعد الخروج (يوم)', 'القيمة', 'الحالة', 'محتسبة'],
                    list.map(c => [esc(c.receipt_id), fmtDate(c.registered_on), lag(c.registered_on) == null ? '—' : lag(c.registered_on), money(c.value), esc(c.status_text || c.status_code || ''), c.counted === false ? '<span class="text-red-600">مرفوضة</span>' : 'نعم']))}</div>`;
        };
        const dcs = decreesOf(r), tm = timingOf(r, recs.filter(c => c.counted !== false), today);
        const timingBlock = r._unchecked ? '' : `${secTitle('ri-timer-line', 'التوقيت والاختناقات لهذه الحالة')}
            <div class="grid grid-cols-2 md:grid-cols-4 gap-2">
                ${fld('عدد القرارات الصادرة', `<b>${dcs.count} / 2</b>${dcs.count === 1 ? ' - القرار الثاني لم يصدر بعد' : ''}`)}${fld('إجمالي قيمة القرارات', money(dcs.total) + (isException(r) ? ' <b class="text-gray-600">(استثناء - يُحتسب بقيمته الفعلية)</b>' : ''))}
                ${fld('تاريخ توفر القرارين', tm.ready ? fmtDate(tm.ready) : 'لم يكتمل بعد')}${fld('انتظار صدور القرارين بعد الخروج', tm.wait != null ? tm.wait + ' يوم' : '—')}
                ${fld('من توفر القرارين حتى أول فاتورة', tm.prep != null ? tm.prep + ' يوم' : '—')}${fld('من أول فاتورة حتى الاستنفاد', tm.spread != null ? tm.spread + ' يوم' : '—')}
                ${fld('من الخروج حتى الفوترة الكاملة', tm.total != null ? `${tm.total} يوم (${tm.totalWork} يوم عمل)` : 'لم تكتمل')}${fld('سبب التأخير', tm.lateCause ? (tm.lateCause === 'decree_wait' ? 'انتظار صدور القرارات' : 'بطء الفوترة بعد توفر القرارين') : '—')}
            </div>`;
        const notes = translateNote(r.notes), errs = translateNote(r.error_note);
        modal(`
            <div class="flex justify-between items-start mb-3"><div>
                <h3 class="text-lg font-bold flex items-center gap-2 flex-wrap">${esc(r.patient_name || '')} ${badge(eff)}</h3>
                <div class="text-xs text-gray-500 mt-1">الرقم القومي: ${nidBtn(r.patient_nid)}</div></div>
                <button onclick="bmtCloseModal()" class="text-gray-400 hover:text-gray-700 text-xl"><i class="ri-close-line"></i></button></div>
            <div class="grid grid-cols-2 md:grid-cols-4 gap-2">
                ${fld('تاريخ الدخول', fmtDate(r.check_in_date))}${fld('تاريخ الخروج', fmtDate(r.check_out_date))}
                ${fld('الاستحقاق (7 أيام عمل)', fmtDate(r.due_date))}${fld('نوع الخروج', esc(r.departure_type || ''))}
                ${fld('المرحلة الحالية', esc(stageTxt))}${fld('تاريخ الفوترة الكاملة', fmtDate(r.billed_on))}
                ${fld('أيام التأخير', d ? `<b class="text-red-600">${d}</b>${r.delay_excused ? ' (مبرَّر)' : ''}` : '0')}${fld('آخر مراجعة آلية', r.last_checked_at ? fmtDateTime(r.last_checked_at) : '—')}
            </div>
            <div class="grid grid-cols-3 gap-2 mt-3">
                ${statCard('قيمة القرارين', money(bundleOf(r)), isException(r) ? 'استثناء (أقل من 225,000)' : `${money(FIRST_VALUE)} + ${money(SECOND_VALUE)}`, 'bg-indigo-50 border-indigo-200 text-indigo-800')}
                ${statCard('المُفوتر', money(r.billed_value || 0), '', 'bg-emerald-50 border-emerald-200 text-emerald-800')}
                ${statCard('المتبقي للفوترة', money(r.remaining_value != null ? r.remaining_value : bundleOf(r)), '', 'bg-amber-50 border-amber-200 text-amber-800')}
            </div>
            ${r._unchecked ? '<div class="mt-3 bg-blue-50 border border-blue-200 rounded-lg p-2 text-xs">هذه الحالة بانتظار أول مراجعة آلية على المجالس الطبية؛ المعروض بيانات النظام فقط.</div>' : ''}
            ${notes.length ? `<div class="mt-3 bg-amber-50 border border-amber-200 rounded-lg p-2 text-xs"><div class="font-semibold mb-1">ملاحظات المراجعة الآلية</div><ul class="list-disc pr-5 space-y-0.5">${notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul></div>` : ''}
            ${errs.length && r.last_check_ok === false ? `<div class="mt-3 bg-red-50 border border-red-200 rounded-lg p-2 text-xs"><div class="font-semibold mb-1">أخطاء آخر مراجعة</div><ul class="list-disc pr-5">${errs.map(n => `<li>${esc(n)}</li>`).join('')}</ul></div>` : ''}
            ${r.manual_status ? `<div class="mt-3 bg-gray-50 border rounded-lg p-2 text-xs">إجراء يدوي: <b>${r.manual_status === 'waived' ? 'إيقاف المتابعة' : 'إغلاق - تم التحصيل'}</b> بواسطة ${esc(r.manual_by || '')} في ${fmtDateTime(r.manual_at)} - ${esc(r.manual_reason || '')}</div>` : ''}
            ${timingBlock}
            ${decBlock('القرار الأول', 'dec1', FIRST_VALUE)}
            ${decBlock('القرار الثاني', 'dec2', SECOND_VALUE)}`, true);
    };

    /* ─── manual close / waive ──────────────────────────────────────────────── */
    window.bmtOverride = function (admId) {
        const r = _rows.find(x => x.admission_id === admId);
        if (!r || !canAct()) return;
        if (r._unchecked) { toast('يتاح الإغلاق بعد إتمام أول مراجعة آلية لهذه الحالة', 'info'); return; }
        modal(`
            <h3 class="text-lg font-bold mb-1">إغلاق الحالة / إيقاف المتابعة</h3>
            <p class="text-xs text-gray-500 mb-4">${esc(r.patient_name || '')} - ${nidBtn(r.patient_nid)}</p>
            <label class="block text-xs font-semibold mb-1">الإجراء</label>
            <select id="bmtOvStatus" class="w-full p-2 border rounded-lg text-sm mb-3">
                <option value="closed">إغلاق الحالة - تم التحصيل</option>
                <option value="waived">إيقاف المتابعة (استبعاد الحالة من المتابعة والمستحقات)</option>
                ${r.manual_status ? '<option value="">إلغاء الإجراء اليدوي</option>' : ''}
            </select>
            <label class="block text-xs font-semibold mb-1">السبب (إلزامي)</label>
            <textarea id="bmtOvReason" rows="3" class="w-full p-2 border rounded-lg text-sm mb-4">${esc(r.manual_reason || '')}</textarea>
            <div class="flex gap-2 justify-end"><button onclick="bmtCloseModal()" class="px-4 py-2 border rounded-lg text-sm">إلغاء</button>
                <button onclick="bmtSaveOverride(${Number(admId)})" class="px-4 py-2 bg-teal-600 text-white rounded-lg text-sm font-semibold">حفظ</button></div>`);
    };
    window.bmtSaveOverride = async function (admId) {
        const status = document.getElementById('bmtOvStatus').value;
        const reason = document.getElementById('bmtOvReason').value.trim();
        if (status && !reason) { toast('يرجى كتابة السبب', 'error'); return; }
        const body = status ? { manual_status: status, manual_reason: reason, manual_by: currentUserName(), manual_at: new Date().toISOString() }
                            : { manual_status: null, manual_reason: null, manual_by: null, manual_at: null };
        try {
            await patchRow('bmt_stay_tracking', `admission_id=eq.${admId}`, body);
            const r = _rows.find(x => x.admission_id === admId);
            if (r) Object.assign(r, body);
            bmtCloseModal(); renderAll(); toast('✅ تم الحفظ', 'success');
        } catch (err) { toast('❌ تعذر الحفظ: ' + err.message, 'error'); }
    };

    /* ─── delay log tab (derived from the tracking rows) ────────────────────── */
    function lateRows() {
        const today = todayCairo();
        return _rows.filter(r => r.manual_status !== 'waived' && !r._unchecked)
            .map(r => ({ r, days: delayOf(r, today), open: r.status !== 'closed' && r.manual_status !== 'closed' }))
            .filter(x => x.days > 0);
    }
    window.bmtApplyLateFilters = function () {
        const q = (document.getElementById('bmtLSearch')?.value || '').trim().toLowerCase();
        const st = document.getElementById('bmtLStatus')?.value || '';
        _lateFiltered = lateRows().filter(x => {
            if (q && !`${x.r.patient_name || ''} ${x.r.patient_nid || ''}`.toLowerCase().includes(q)) return false;
            if (st === 'open' && !x.open) return false;
            if (st === 'resolved' && x.open) return false;
            if (st === 'excused' && !x.r.delay_excused) return false;
            if (st === 'unexcused' && x.r.delay_excused) return false;
            return true;
        }).sort((a, b) => String(b.r.due_date || '').localeCompare(String(a.r.due_date || '')));
        _lPage = 1;
        renderLate();
    };

    function renderLate() {
        const host = document.getElementById('bmtLateTable');
        if (!host) return;
        const all = lateRows();
        const unex = all.filter(x => !x.r.delay_excused);
        document.getElementById('bmtLateSummary').innerHTML = `<div class="grid grid-cols-2 md:grid-cols-4 gap-2">
            <div class="border rounded-lg p-2 text-xs"><div class="font-semibold">إجمالي حالات التأخير</div><div class="text-gray-600">${all.length} حالة</div></div>
            <div class="border rounded-lg p-2 text-xs"><div class="font-semibold">قائمة (لم تُفوتر)</div><div class="text-red-600 font-bold">${all.filter(x => x.open).length} حالة</div></div>
            <div class="border rounded-lg p-2 text-xs"><div class="font-semibold">مبرَّرة</div><div class="text-emerald-700 font-bold">${all.length - unex.length} حالة</div></div>
            <div class="border rounded-lg p-2 text-xs"><div class="font-semibold">أيام التأخير غير المبرَّرة</div><div class="text-red-600 font-bold">${unex.reduce((s, x) => s + x.days, 0)} يوم</div></div></div>`;
        document.getElementById('bmtLCount').textContent = `${_lateFiltered.length} سجل`;
        if (!_lateFiltered.length) { host.innerHTML = '<div class="text-center text-gray-400 py-12 text-sm">لا توجد تأخيرات مسجلة</div>'; document.getElementById('bmtLatePager').innerHTML = ''; return; }
        const pages = Math.ceil(_lateFiltered.length / PAGE_SIZE);
        _lPage = Math.max(1, Math.min(_lPage, pages));
        const slice = _lateFiltered.slice((_lPage - 1) * PAGE_SIZE, _lPage * PAGE_SIZE);
        const act = canAct();
        host.innerHTML = `<div class="overflow-x-auto"><table class="w-full text-sm text-right">
            <thead class="bg-gray-100 text-gray-600 text-xs"><tr><th class="p-2">المريض</th><th class="p-2">الخروج</th><th class="p-2">الاستحقاق</th>
                <th class="p-2">تاريخ الفوترة الكاملة</th><th class="p-2">أيام التأخير</th><th class="p-2">الحالة</th><th class="p-2">التبرير</th><th class="p-2"></th></tr></thead>
            <tbody>${slice.map(({ r, days, open }) => `<tr class="border-b hover:bg-gray-50">
                <td class="p-2"><div class="font-semibold">${esc(r.patient_name || '—')}</div><div class="text-xs text-gray-500">${nidBtn(r.patient_nid)}</div></td>
                <td class="p-2 whitespace-nowrap">${fmtDate(r.check_out_date)}</td><td class="p-2 whitespace-nowrap">${fmtDate(r.due_date)}</td>
                <td class="p-2 whitespace-nowrap">${fmtDate(r.billed_on)}</td>
                <td class="p-2 font-bold ${r.delay_excused ? 'text-gray-400 line-through' : 'text-red-600'}">${days}</td>
                <td class="p-2 text-xs">${open ? '<span class="text-red-600 font-semibold">قائم</span>' : 'فُوتر بعد الموعد'}</td>
                <td class="p-2 text-xs max-w-[14rem]">${r.delay_excused ? `<span class="text-emerald-700 font-semibold">مبرَّر</span> - ${esc(r.excuse_reason || '')}<div class="text-gray-500">${esc(r.excused_by || '')} ${fmtDateTime(r.excused_at)}</div>` : '—'}</td>
                <td class="p-2 whitespace-nowrap">${act ? `<button onclick="bmtExcuse(${Number(r.admission_id)})" class="text-teal-700 hover:underline text-xs">${r.delay_excused ? 'تعديل التبرير' : 'اعتماد تبرير'}</button>` : ''}</td></tr>`).join('')}
            </tbody></table></div>`;
        document.getElementById('bmtLatePager').innerHTML = pagerHTML(_lPage, pages, 'bmtLPage', _lateFiltered.length);
    }

    window.bmtExcuse = function (admId) {
        const r = _rows.find(x => x.admission_id === admId);
        if (!r || !canAct()) return;
        modal(`
            <h3 class="text-lg font-bold mb-1">اعتماد تبرير التأخير</h3>
            <p class="text-xs text-gray-500 mb-4">${esc(r.patient_name || '')} - عدد أيام التأخير الأصلي يبقى مسجلاً كما هو.</p>
            <label class="block text-xs font-semibold mb-1">الإجراء</label>
            <select id="bmtExStatus" class="w-full p-2 border rounded-lg text-sm mb-3"><option value="1">اعتماد التبرير</option>${r.delay_excused ? '<option value="0">إلغاء التبرير</option>' : ''}</select>
            <label class="block text-xs font-semibold mb-1">سبب التبرير (إلزامي عند الاعتماد)</label>
            <textarea id="bmtExReason" rows="3" class="w-full p-2 border rounded-lg text-sm mb-4">${esc(r.excuse_reason || '')}</textarea>
            <div class="flex gap-2 justify-end"><button onclick="bmtCloseModal()" class="px-4 py-2 border rounded-lg text-sm">إلغاء</button>
                <button onclick="bmtSaveExcuse(${Number(admId)})" class="px-4 py-2 bg-teal-600 text-white rounded-lg text-sm font-semibold">حفظ</button></div>`);
    };
    window.bmtSaveExcuse = async function (admId) {
        const on = document.getElementById('bmtExStatus').value === '1';
        const reason = document.getElementById('bmtExReason').value.trim();
        if (on && !reason) { toast('يرجى كتابة سبب التبرير', 'error'); return; }
        const body = on ? { delay_excused: true, excuse_reason: reason, excused_by: currentUserName(), excused_at: new Date().toISOString() }
                        : { delay_excused: false, excuse_reason: null, excused_by: null, excused_at: null };
        try {
            await patchRow('bmt_stay_tracking', `admission_id=eq.${admId}`, body);
            const r = _rows.find(x => x.admission_id === admId);
            if (r) Object.assign(r, body);
            bmtCloseModal(); renderAll(); toast('✅ تم الحفظ', 'success');
        } catch (err) { toast('❌ تعذر الحفظ: ' + err.message, 'error'); }
    };

    /* ─── Excel export (exports what the active tab shows) ──────────────────── */
    function ensureXLSX() {
        if (window.XLSX) return Promise.resolve();
        return new Promise((resolve, reject) => {
            const existing = document.getElementById('xlsxCdnScript');
            if (existing) { existing.addEventListener('load', resolve); existing.addEventListener('error', reject); return; }
            const s = document.createElement('script');
            s.id = 'xlsxCdnScript'; s.src = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';
            s.onload = resolve; s.onerror = () => reject(new Error('فشل تحميل مكتبة Excel'));
            document.head.appendChild(s);
        });
    }
    window.bmtExport = async function () {
        try {
            await ensureXLSX();
            const today = todayCairo();
            const sheets = [];   // [[sheetName, rows]]
            let name;
            if (_tab === 'months') {
                name = 'ملخص_شهري_زرع_النخاع';
                sheets.push(['عدد الحالات', _months.map(m => ({
                    'الشهر': mLabel(m.month),
                    'مرحَّل - عدد': m.opening.length, 'مرحَّل - قيمة': m.openingV,
                    'خرج هذا الشهر - عدد': m.discharged.length, 'خرج هذا الشهر - قيمة': m.dischargedV,
                    'مُفوتر هذا الشهر - عدد': m.billed.length, 'مُفوتر هذا الشهر - قيمة': m.billedV,
                    'منه من خارجي الشهر - عدد': m.fromThis.length, 'منه من خارجي الشهر - قيمة': m.fromThisV,
                    'منه من مستحقات سابقة - عدد': m.fromOld.length, 'منه من مستحقات سابقة - قيمة': m.fromOldV,
                    'مستحق قائم - عدد': m.closingN, 'مستحق قائم - قيمة': m.closingV,
                }))]);
                sheets.push(['دفتر القيمة', _ledger.months.map(m => ({
                    'الشهر': mLabel(m.month), 'مرحَّل': m.openingV, 'خرج هذا الشهر - عدد': m.newN, 'استحقاق الخارجين': m.newV,
                    'مُفوتر هذا الشهر': m.billedV, 'منه من خارجي الشهر': m.fromThisV, 'منه من شهور سابقة': m.fromOldV,
                    'تفصيل الشهور السابقة': Object.keys(m.byOrigin).filter(x => x !== m.month).sort().map(x => `${mLabel(x)}: ${m.byOrigin[x]}`).join(' ، '),
                    'مستحق قائم نهاية الشهر': m.closingV,
                }))]);
                sheets.push(['فواتير حسب الشهر', _ledger.events.slice().sort((a, b) => a.day.localeCompare(b.day)).map(e => ({
                    'شهر الفاتورة': mLabel(e.month), 'تاريخ الفاتورة': fmtDate(e.day), 'المريض': e.r.patient_name || '', 'الرقم القومي': e.r.patient_nid || '',
                    'شهر الخروج': mLabel(e.origin), 'تاريخ الخروج': fmtDate(e.r.check_out_date), 'بعد الخروج (يوم)': daysBetween(e.r.check_out_date, e.day),
                    'القرار': e.decree || (e.settled ? 'إغلاق' : ''), 'رقم الفاتورة': e.receipt || '', 'المبلغ المحتسب': e.amt,
                }))]);
                sheets.push(['الاستثناءات', _rows.filter(r => r.manual_status !== 'waived' && isException(r)).map(r => ({
                    'المريض': r.patient_name || '', 'الرقم القومي': r.patient_nid || '', 'تاريخ الخروج': fmtDate(r.check_out_date), 'عدد القرارات': decreesOf(r).count,
                    'إجمالي القرارين': decreesOf(r).total, 'المُفوتر': Number(r.billed_value || 0), 'المتبقي': r.remaining_value == null ? '' : Number(r.remaining_value),
                }))]);
            } else if (_tab === 'analysis') {
                name = 'تحليل_زمن_الفوترة_زرع_النخاع';
                const st = _stats;
                const sm = (label, x) => ({ 'المقياس': label, 'العدد': x ? x.n : 0, 'المتوسط': x ? Math.round(x.mean * 10) / 10 : '', 'الوسيط': x ? x.median : '', '90%': x ? x.p90 : '', 'الأقصى': x ? x.max : '', 'الأدنى': x ? x.min : '' });
                sheets.push(['ملخص', st ? [sm('الخروج ← الفوترة الكاملة (يوم)', st.overall.total), sm('الخروج ← الفوترة الكاملة (يوم عمل)', st.overall.totalWork),
                    sm('انتظار صدور القرارين بعد الخروج', st.overall.wait), sm('من توفر القرارين حتى الاستنفاد', st.overall.work),
                    sm('من توفر القرارين حتى أول فاتورة', st.overall.prep), sm('من أول فاتورة حتى الاستنفاد', st.overall.spread),
                    sm('استنفاد القرار الأول (يوم من الخروج)', st.overall.dec1), sm('استنفاد القرار الثاني (يوم من الخروج)', st.overall.dec2)] : []]);
                sheets.push(['شهري', st ? st.months.map(m => ({ 'شهر الخروج': mLabel(m.month), 'الحالات': m.n, 'فُوتر': m.billedN, 'مفتوح': m.open,
                    'متوسط الخروج←الفوترة': m.total ? Math.round(m.total.mean * 10) / 10 : '', 'وسيط': m.total ? m.total.median : '', '90%': m.total ? m.total.p90 : '',
                    'متوسط انتظار القرارات': m.wait ? Math.round(m.wait.mean * 10) / 10 : '', 'متوسط عمل الفوترة': m.work ? Math.round(m.work.mean * 10) / 10 : '',
                    'في الموعد %': m.onTimePct == null ? '' : Math.round(m.onTimePct), 'متأخر': m.late })) : []]);
                sheets.push(['مراحل مفتوحة', st ? Object.keys(st.stages).map(k => ({ 'المرحلة': k === 'manual' ? 'إجراء يدوي' : (STAGE_LABELS[k] || k), 'العدد': st.stages[k].n,
                    'المستحق المتبقي': st.stages[k].value, 'متوسط العمر': Math.round(summ(st.stages[k].age).mean * 10) / 10, 'متأخر': st.stages[k].late })) : []]);
                sheets.push(['كل الحالات', st ? st.items.map(({ r, t }) => ({ 'المريض': r.patient_name || '', 'الرقم القومي': r.patient_nid || '', 'شهر الخروج': mLabel(mOf(t.co)),
                    'الخروج': fmtDate(t.co), 'توفر القرارين': fmtDate(t.ready), 'أول فاتورة': fmtDate(t.firstReceipt), 'الفوترة الكاملة': fmtDate(t.billedOn),
                    'انتظار القرارات (يوم)': t.wait ?? '', 'حتى أول فاتورة (يوم)': t.prep ?? '', 'حتى الاستنفاد (يوم)': t.spread ?? '', 'الإجمالي (يوم)': t.total ?? '', 'الإجمالي (يوم عمل)': t.totalWork ?? '',
                    'استنفاد القرار الأول (يوم)': t.dec1 ?? '', 'استنفاد القرار الثاني (يوم)': t.dec2 ?? '', 'أيام التأخير': t.delay,
                    'سبب التأخير': t.lateCause === 'decree_wait' ? 'انتظار القرارات' : t.lateCause === 'billing' ? 'بطء الفوترة' : '' })) : []]);
            } else if (_tab === 'late') {
                name = 'سجل_تأخيرات_زرع_النخاع';
                sheets.push(['Sheet1', _lateFiltered.map(({ r, days, open }) => ({
                    'المريض': r.patient_name || '', 'الرقم القومي': r.patient_nid || '', 'تاريخ الخروج': fmtDate(r.check_out_date),
                    'تاريخ الاستحقاق': fmtDate(r.due_date), 'تاريخ الفوترة الكاملة': fmtDate(r.billed_on), 'أيام التأخير': days,
                    'الحالة': open ? 'قائم' : 'فُوتر بعد الموعد', 'تأخير مبرَّر': r.delay_excused ? 'نعم' : 'لا', 'سبب التبرير': r.excuse_reason || '',
                }))]);
            } else {
                name = 'متابعة_فوترة_زرع_النخاع';
                const num = v => (v == null ? '' : Number(v));
                sheets.push(['Sheet1', _filtered.map(r => {
                    const dd = decreesOf(r), tm = timingOf(r, _recs.get(r.admission_id) || [], today);
                    return {
                        'المريض': r.patient_name || '', 'الرقم القومي': r.patient_nid || '',
                        'تاريخ الدخول': fmtDate(r.check_in_date), 'تاريخ الخروج': fmtDate(r.check_out_date), 'تاريخ الاستحقاق': fmtDate(r.due_date),
                        'عدد القرارات': dd.count, 'إجمالي قيمة القرارين': dd.total, 'استثناء': isException(r) ? 'نعم' : 'لا',
                        'القرار الأول': r.dec1_number || '', 'تاريخ القرار الأول': fmtDate(r.dec1_date), 'قيمته': num(r.dec1_value), 'مطابقة القرار الأول': SOURCE_LABELS[r.dec1_source] || '',
                        'مستهلك القرار الأول': num(r.dec1_billed), 'متبقي القرار الأول': num(r.dec1_remaining), 'أول فاتورة - القرار الأول': fmtDate(r.dec1_first_receipt_on),
                        'آخر فاتورة - القرار الأول': fmtDate(r.dec1_last_receipt_on), 'استنفاد القرار الأول': fmtDate(r.dec1_billed_on),
                        'القرار الثاني': r.dec2_number || '', 'تاريخ القرار الثاني': fmtDate(r.dec2_date), 'قيمته ': num(r.dec2_value), 'مطابقة القرار الثاني': SOURCE_LABELS[r.dec2_source] || '',
                        'مستهلك القرار الثاني': num(r.dec2_billed), 'متبقي القرار الثاني': num(r.dec2_remaining), 'أول فاتورة - القرار الثاني': fmtDate(r.dec2_first_receipt_on),
                        'آخر فاتورة - القرار الثاني': fmtDate(r.dec2_last_receipt_on), 'استنفاد القرار الثاني': fmtDate(r.dec2_billed_on),
                        'قيمة القرارين/الحزمة': bundleOf(r), 'المُفوتر': Number(r.billed_value || 0), 'المتبقي': r.remaining_value == null ? '' : Number(r.remaining_value),
                        'تاريخ الفوترة الكاملة': fmtDate(r.billed_on), 'الخروج ← الفوترة (يوم)': tm.total ?? '', 'انتظار القرارات (يوم)': tm.wait ?? '', 'أيام التأخير': delayOf(r, today),
                        'المرحلة': r.manual_status ? 'إجراء يدوي' : (STAGE_LABELS[r.stage] || r.stage || ''),
                        'الحالة': { delayed: 'متأخر', open: 'مفتوح', closed: 'مغلق', waived: 'متابعة موقوفة' }[effective(r, today)],
                        'آخر مراجعة': fmtDateTime(r.last_checked_at),
                    };
                })]);
            }
            const usable = sheets.filter(([, rows]) => rows.length);
            if (!usable.length) { toast('لا توجد بيانات للتصدير', 'error'); return; }
            const wb = XLSX.utils.book_new();
            usable.forEach(([n, rows]) => XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), n.slice(0, 31)));
            XLSX.writeFile(wb, `${name}_${today}.xlsx`);
        } catch (err) { toast('❌ فشل التصدير: ' + err.message, 'error'); }
    };

    /* ─── init ──────────────────────────────────────────────────────────────── */
    function init() {
        try {
            if (!createSection()) { console.warn('⚠️ BMT Billing Workflow: main container not found, retrying...'); setTimeout(init, 1000); return; }
            window.bmtRevenueCycleReady = true;
            console.log('✅ BMT Billing Workflow Module ready');
        } catch (err) {
            console.error('❌ BMT Billing Workflow Module failed:', err);
            window.bmtRevenueCycleReady = false;
        }
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();