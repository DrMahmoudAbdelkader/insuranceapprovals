/**
 * dept-normalization.js  —  Department working-day normalization module
 * ─────────────────────────────────────────────────────────────────────
 * Extracted out of dashboard.js so the comparison/normalization logic has
 * one home instead of living inline in a 3000-line file. Include this
 * script BEFORE dashboard.js / revenue-stats.js / revenue.js:
 *
 *   <script src="dept-normalization.js"></script>
 *   <script src="dashboard.js"></script>
 *
 * WHAT THIS MODULE DOES
 * ----------------------
 * Given a department name and a date range, it answers ONE question:
 * "how many working days should this department's revenue be divided by
 * to get a fair per-working-day average?"
 *
 * It NEVER touches revenue totals themselves — every revenue entry
 * counts in full no matter what day it landed on (Friday, holiday,
 * whatever). Only the DIVISOR used for normalization changes per
 * department. This mirrors — and replaces — the single global
 * computeWorkingDays()/isWorkingDay() pair that used to live in
 * dashboard.js and was applied uniformly to every department.
 *
 * DEPARTMENT RULES (as specified)
 * --------------------------------
 *   'none'          → every calendar day is a working day (24/7 units,
 *                      or units confirmed to have no days off at all)
 *   'fridaysOnly'   → only Fridays are excluded (holidays still count
 *                      as worked)
 *   'standard'      → Fridays + national holidays excluded (the
 *                      original/default dashboard behavior)
 *   'ratioPerMonth' → the department has a fixed *approximate* number
 *                      of working days per month (e.g. "~17 days/month"
 *                      for a 4-day work week, or "15 days/month" for a
 *                      strict alternating on/off schedule) that is NOT
 *                      safe to infer from actual submission dates
 *                      (users can submit on the wrong day and silently
 *                      corrupt the count). Partial periods are prorated
 *                      by calendar-day ratio against the department's
 *                      nominal monthly figure — see computeWorkingDays()
 *                      below for the exact math.
 *
 * Any department NOT listed below falls back to 'standard' (this is the
 * same behavior the dashboard already had for every department, so
 * nothing changes for a department until it's explicitly added here).
 *
 * MANUAL OVERRIDES
 * -----------------
 * Every department can be pinned, for one specific date range, to "N
 * days off" — bypassing whatever its normal rule says. This is for the
 * genuine one-off exceptions (an unplanned closure, a data correction,
 * etc.), NOT a replacement for the rules above. Set with:
 *
 *   DeptNormalization.setOverride('داي كير', '2026-08-01', '2026-08-31', 6)
 *
 * which pins داي كير's August working days to (31 - 6) = 25 for that
 * exact range, until cleared with clearOverride(...) with the same
 * three arguments. Overrides are stored in localStorage (per browser/
 * device) under key 'deptNormOverrides_v1' — swap loadOverrides/
 * saveOverrides for a Supabase-backed read/write if you want them to
 * follow the user across devices instead.
 */
(function (global) {
    'use strict';

    /* ── Local-date helpers ──────────────────────────────────────────
     * IMPORTANT: never use `date.toISOString().slice(0,10)` on a Date
     * built from local (y, m, d) components — toISOString() converts to
     * UTC first, which silently rolls the date back by one day for any
     * timezone ahead of UTC (e.g. Cairo, UTC+2/+3). That was the root
     * cause of "current month" starting on the 31st/30th instead of the
     * 1st. localISODate() reads the local y/m/d fields directly instead.
     */
    function localISODate(d) {
        d = d || new Date();
        const y   = d.getFullYear();
        const m   = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return `${y}-${m}-${day}`;
    }
    function parseLocal(dateStr) { return new Date(dateStr + 'T00:00:00'); }
    function isFriday(dateStr)   { return parseLocal(dateStr).getDay() === 5; }

    /* Reads the host page's holiday list if present (dashboard.js exposes
     * its NATIONAL_HOLIDAYS as window.NATIONAL_HOLIDAYS — see the small
     * one-line patch in dashboard.js). Falls back to an empty set so this
     * module still works standalone. */
    function holidaySet() {
        return (global.NATIONAL_HOLIDAYS instanceof Set) ? global.NATIONAL_HOLIDAYS : new Set();
    }
    function isHoliday(dateStr) { return holidaySet().has(dateStr); }

    function calendarDays(from, to) {
        const a = parseLocal(from), b = parseLocal(to);
        return Math.max(1, Math.round((b - a) / 86400000) + 1);
    }
    function daysInMonthOf(dateStr) {
        const d = parseLocal(dateStr);
        return new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    }
    function monthBoundsOf(dateStr) {
        const d = parseLocal(dateStr);
        const y = d.getFullYear(), m = d.getMonth();
        return {
            first: localISODate(new Date(y, m, 1)),
            last:  localISODate(new Date(y, m + 1, 0)),
        };
    }
    function countByPredicate(from, to, predicate) {
        let count = 0;
        const cur = parseLocal(from);
        const end = parseLocal(to);
        while (cur <= end) {
            if (predicate(localISODate(cur))) count++;
            cur.setDate(cur.getDate() + 1);
        }
        return count;
    }

    /* ── Per-department rules ──────────────────────────────────────── */
    const DEPT_RULES = {
        'العناية المركزة':              { type: 'none' },                                  // ICU — 24/7
        'الأشعه التداخليه':             { type: 'ratioPerMonth', workingDaysPerMonth: 17 }, // Interventional Radiology — ~4 days/week
        'الأشعة التداخلية':             { type: 'ratioPerMonth', workingDaysPerMonth: 17 }, // spelling variant
        'داي كير':                      { type: 'fridaysOnly' },                            // Day Care (dept code 2)
        'العمليات':                     { type: 'ratioPerMonth', workingDaysPerMonth: 15 }, // Operations — alternating on/off
        'المعمل':                       { type: 'fridaysOnly' },                            // Lab
        'الأشعة':                       { type: 'fridaysOnly' },                            // Radiology
        'بنك الدم':                      { type: 'none' },                                   // Blood Bank
        'الطوارئ':                       { type: 'none' },                                   // ER
        'رسوم كشف بالعيادات الخارجيه':  { type: 'standard' },                              // Outpatient clinic exam fees
        'رسوم كشف بالعيادات الخارجية':  { type: 'standard' },                              // spelling variant
        'صيدلية الخارجي':                { type: 'standard' },                              // Outpatient Pharmacy
        'صيدلية الداخلي':                { type: 'none' },                                   // Inpatient Pharmacy
        'الاقتصادي':                     { type: 'standard' },                              // Economy
        'زرع النخاع':                    { type: 'none' },                                   // BMT
        'قسم الداخلي أورام':            { type: 'none' },                                   // Inpatient Oncology
        'قسم الداخلي اورام':            { type: 'none' },                                   // spelling variant
        'الأطفال':                       { type: 'none' },                                   // Pediatrics
        'الجراحة':                       { type: 'none' },                                   // Surgery
        'الجراحات':                      { type: 'none' },                                   // spelling variant
    };
    const DEFAULT_RULE = { type: 'standard' };

    function ruleFor(deptName) { return DEPT_RULES[deptName] || DEFAULT_RULE; }

    /* ── Manual per-department, per-range overrides ──────────────────
     * Stored in localStorage. Structure:
     *   { "داي كير::2026-08-01::2026-08-31": { holidayDays: 6 }, ... }
     */
    const OVERRIDE_KEY = 'deptNormOverrides_v1';
    function loadOverrides() {
        try { return JSON.parse(localStorage.getItem(OVERRIDE_KEY) || '{}'); }
        catch (e) { return {}; }
    }
    function saveOverrides(obj) {
        try { localStorage.setItem(OVERRIDE_KEY, JSON.stringify(obj)); } catch (e) { /* storage unavailable — ignore */ }
    }
    function overrideKey(deptName, from, to) { return `${deptName}::${from}::${to}`; }

    function setOverride(deptName, from, to, holidayDays) {
        const all = loadOverrides();
        all[overrideKey(deptName, from, to)] = { holidayDays: Math.max(0, Number(holidayDays) || 0) };
        saveOverrides(all);
    }
    function clearOverride(deptName, from, to) {
        const all = loadOverrides();
        delete all[overrideKey(deptName, from, to)];
        saveOverrides(all);
    }
    function getOverride(deptName, from, to) {
        return loadOverrides()[overrideKey(deptName, from, to)] || null;
    }
    function listOverrides() { return loadOverrides(); }

    /* ── Core entry point ──────────────────────────────────────────── */
    function computeWorkingDays(deptName, from, to) {
        const calDays = calendarDays(from, to);

        const ov = getOverride(deptName, from, to);
        if (ov) return Math.max(1, calDays - ov.holidayDays);

        const rule = ruleFor(deptName);
        switch (rule.type) {
            case 'none':
                return Math.max(1, calDays);

            case 'fridaysOnly':
                return Math.max(1, countByPredicate(from, to, d => !isFriday(d)));

            case 'ratioPerMonth': {
                const { first, last } = monthBoundsOf(from);
                const monthDays = calendarDays(first, last);
                const ratio = rule.workingDaysPerMonth / monthDays;
                // Round to 1 decimal — this is a statistical average, not a
                // literal day count, so a fractional working-day divisor is
                // expected and intentional.
                return Math.max(1, Math.round(ratio * calDays * 10) / 10);
            }

            case 'standard':
            default:
                return Math.max(1, countByPredicate(from, to, d => !isFriday(d) && !isHoliday(d)));
        }
    }

    /* Same-shape helper for "whole calendar month this date falls in" —
     * used for the month-projection tooltips in the comparison panel. */
    function monthWorkingDays(deptName, dateStr) {
        const { first, last } = monthBoundsOf(dateStr);
        return computeWorkingDays(deptName, first, last);
    }

    global.DeptNormalization = {
        // date helpers (exported so callers don't reintroduce the toISOString bug)
        localISODate, calendarDays, daysInMonthOf, monthBoundsOf,
        // core
        computeWorkingDays, monthWorkingDays, ruleFor,
        // overrides
        setOverride, clearOverride, getOverride, listOverrides,
        // introspection
        listDeptRules: () => JSON.parse(JSON.stringify(DEPT_RULES)),
    };
})(window);
