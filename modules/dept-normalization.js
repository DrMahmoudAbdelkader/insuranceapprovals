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
 * MANUAL CONTROLS
 * ----------------
 * Every department can be configured with a custom monthly working-day
 * figure, which is prorated for partial months. This is useful when the
 * department's schedule is known but cannot safely be inferred from dates.
 * For a one-off period, an exact working-day divisor can also be saved for a
 * specific date range. Both controls are persistent in localStorage and are
 * automatically used by comparison and totals code that calls
 * computeWorkingDays().
 *
 *   DeptNormalization.setDepartmentWorkingDays('داي كير', 22)
 *   DeptNormalization.setRangeWorkingDays('داي كير', '2026-08-01', '2026-08-31', 20)
 *
 * The existing holiday-day override remains available for backward
 * compatibility and takes effect after an exact range working-day setting.
 *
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

    /* Reads the host page's holiday list when dashboard.js is present. The
     * local fallback keeps the shared module accurate for pages that load only
     * prescribing-dashboard.js and dept-normalization.js. */
    const FALLBACK_NATIONAL_HOLIDAYS = new Set([
        '2026-01-07', '2026-01-29', '2026-03-19', '2026-03-20', '2026-03-21', '2026-03-22', '2026-03-23',
        '2026-04-13', '2026-04-25', '2026-05-07', '2026-05-26', '2026-05-27', '2026-05-28', '2026-05-29',
        '2026-05-30', '2026-05-31', '2026-06-18', '2026-07-02', '2026-07-23', '2026-08-26', '2026-10-06',
        '2027-01-07', '2027-01-25', '2027-03-20', '2027-03-21', '2027-03-22', '2027-04-25', '2027-05-03',
        '2027-05-06', '2027-05-15', '2027-05-16', '2027-05-17', '2027-05-18', '2027-05-19', '2027-06-10',
        '2027-07-01', '2027-07-23', '2027-08-19', '2027-10-06',
    ]);
    function holidaySet() {
        return (global.NATIONAL_HOLIDAYS instanceof Set) ? global.NATIONAL_HOLIDAYS : FALLBACK_NATIONAL_HOLIDAYS;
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
        'Satellite Daycare':            { type: 'fridaysOnly' },                            // Satellite Daycare — same rule as Daycare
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

    /* The Economy department ("الاقتصادي") is being renamed in the DB to
     * "Private Patients Department" (a typo'd "Departement" is tolerated too). Every rule /
     * override / saved working-day setting that was stored under the old name keeps working
     * because all lookups below go through canonDept(). */
    const PRIVATE_DEPT_NAME_RE = /private\s*patient|[eé]lite\s*care/i;   // old "Private Patients Department" spellings + new "Élite Care"
    function canonDept(name) {
        const n = String(name == null ? '' : name).trim();
        return PRIVATE_DEPT_NAME_RE.test(n) ? 'الاقتصادي' : n;
    }
    function ruleFor(deptName) { return DEPT_RULES[canonDept(deptName)] || DEFAULT_RULE; }

    /* ── Manual per-department, per-range overrides ──────────────────
     * Stored in localStorage. Structure:
     *   { "داي كير::2026-08-01::2026-08-31": { holidayDays: 6 }, ... }
     */
    const OVERRIDE_KEY = 'deptNormOverrides_v1';
    const SETTINGS_KEY = 'deptNormSettings_v1';
    const RANGE_SETTINGS_KEY = 'deptNormRangeSettings_v1';
    function loadOverrides() {
        try { return JSON.parse(localStorage.getItem(OVERRIDE_KEY) || '{}'); }
        catch (e) { return {}; }
    }
    function saveOverrides(obj) {
        try { localStorage.setItem(OVERRIDE_KEY, JSON.stringify(obj)); } catch (e) { /* storage unavailable — ignore */ }
    }
    function overrideKey(deptName, from, to) { return `${canonDept(deptName)}::${from}::${to}`; }
    function normalizeDeptKey(deptName) { return canonDept(deptName); }
    function positiveDays(value, fallback) {
        const n = Number(value);
        return Number.isFinite(n) && n > 0 ? Math.round(n * 10) / 10 : fallback;
    }
    function loadJsonObject(key) {
        try {
            const value = JSON.parse(localStorage.getItem(key) || '{}');
            return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
        } catch (e) { return {}; }
    }
    function saveJsonObject(key, value) {
        try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* storage unavailable — ignore */ }
    }
    function setDepartmentWorkingDays(deptName, workingDaysPerMonth) {
        const key = normalizeDeptKey(deptName);
        const days = positiveDays(workingDaysPerMonth, null);
        if (!key || days == null) throw new Error('Department and a positive working-day value are required.');
        const all = loadJsonObject(SETTINGS_KEY);
        all[key] = days;
        saveJsonObject(SETTINGS_KEY, all);
    }
    function clearDepartmentWorkingDays(deptName) {
        const all = loadJsonObject(SETTINGS_KEY);
        delete all[normalizeDeptKey(deptName)];
        saveJsonObject(SETTINGS_KEY, all);
    }
    function getDepartmentWorkingDays(deptName) {
        const value = loadJsonObject(SETTINGS_KEY)[normalizeDeptKey(deptName)];
        return positiveDays(value, null);
    }
    function listDepartmentWorkingDays() { return loadJsonObject(SETTINGS_KEY); }
    function setRangeWorkingDays(deptName, from, to, workingDays) {
        const key = normalizeDeptKey(deptName);
        const days = positiveDays(workingDays, null);
        if (!key || !from || !to || days == null) throw new Error('Department, date range, and a positive working-day value are required.');
        const all = loadJsonObject(RANGE_SETTINGS_KEY);
        all[overrideKey(key, from, to)] = { deptName: key, from, to, workingDays: days };
        saveJsonObject(RANGE_SETTINGS_KEY, all);
    }
    function clearRangeWorkingDays(deptName, from, to) {
        const all = loadJsonObject(RANGE_SETTINGS_KEY);
        delete all[overrideKey(normalizeDeptKey(deptName), from, to)];
        saveJsonObject(RANGE_SETTINGS_KEY, all);
    }
    function getRangeWorkingDays(deptName, from, to) {
        const value = loadJsonObject(RANGE_SETTINGS_KEY)[overrideKey(normalizeDeptKey(deptName), from, to)];
        return value ? positiveDays(value.workingDays, null) : null;
    }
    function listRangeWorkingDays() { return loadJsonObject(RANGE_SETTINGS_KEY); }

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

    /* ── Prescription-dashboard normalization ─────────────────────────
     * Investigation records are extracted from daily outpatient prescriptions.
     * The prescribing dashboard deliberately has only two source rules:
     * Outpatient excludes Fridays and national holidays; Daycare excludes only
     * Fridays. It never inherits the revenue module's inpatient/ICU/theatre
     * department rules.
     */
    const PRESCRIBING_SOURCE_RULES = {
        outpatient:                    { type: 'standard',    label: 'Outpatient' },
        'outpatient-and daycare':      { type: 'standard',    label: 'Outpatient' },
        'outpatient-and-daycare':      { type: 'standard',    label: 'Outpatient' },
        'outpatient & daycare':        { type: 'standard',    label: 'Outpatient' },
        'outpatient and daycare':      { type: 'standard',    label: 'Outpatient' },
        'العيادات الخارجية':           { type: 'standard',    label: 'Outpatient' },
        'رسوم كشف بالعيادات الخارجيه': { type: 'standard',    label: 'Outpatient' },
        'رسوم كشف بالعيادات الخارجية': { type: 'standard',    label: 'Outpatient' },
        daycare:                       { type: 'fridaysOnly', label: 'Daycare' },
        'day care':                    { type: 'fridaysOnly', label: 'Daycare' },
        'داي كير':                     { type: 'fridaysOnly', label: 'Daycare' },
    };

    function prescribingRuleFor(source) {
        const key = String(source || 'outpatient').trim().toLowerCase();
        return PRESCRIBING_SOURCE_RULES[key] || PRESCRIBING_SOURCE_RULES.outpatient;
    }

    function computePrescribingWorkingDays(source, from, to) {
        const rule = prescribingRuleFor(source);
        return rule.type === 'fridaysOnly'
            ? Math.max(1, countByPredicate(from, to, d => !isFriday(d)))
            : Math.max(1, countByPredicate(from, to, d => !isFriday(d) && !isHoliday(d)));
    }

    /* ── Revenue-dashboard core entry point ─────────────────────────── */
    function computeWorkingDays(deptName, from, to) {
        const calDays = calendarDays(from, to);

        // Exact range settings are the highest-priority user control.
        const exactDays = getRangeWorkingDays(deptName, from, to);
        if (exactDays != null) return Math.max(1, exactDays);

        const ov = getOverride(deptName, from, to);
        if (ov) return Math.max(1, calDays - ov.holidayDays);

        const configuredMonthlyDays = getDepartmentWorkingDays(deptName);
        if (configuredMonthlyDays != null) {
            const { first } = monthBoundsOf(from);
            const monthDays = daysInMonthOf(first);
            return Math.max(1, Math.round((configuredMonthlyDays / monthDays) * calDays * 10) / 10);
        }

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
        // revenue-dashboard core
        computeWorkingDays, monthWorkingDays, ruleFor,
        // prescribing-dashboard core: restricted to outpatient/daycare rules
        computePrescribingWorkingDays, prescribingRuleFor,
        listPrescribingSourceRules: () => JSON.parse(JSON.stringify(PRESCRIBING_SOURCE_RULES)),
        // persistent working-day controls
        setDepartmentWorkingDays, clearDepartmentWorkingDays, getDepartmentWorkingDays,
        listDepartmentWorkingDays, setRangeWorkingDays, clearRangeWorkingDays,
        getRangeWorkingDays, listRangeWorkingDays,
        // legacy holiday-day overrides
        setOverride, clearOverride, getOverride, listOverrides,
        // introspection
        listDeptRules: () => JSON.parse(JSON.stringify(DEPT_RULES)),
    };
})(window);
