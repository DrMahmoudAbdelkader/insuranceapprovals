/**
 * revenue-cycle-closing.js — Full revenue-cycle ledger (billed + accrued + manual)
 * ─────────────────────────────────────────────────────────────────────────────
 * One place for the full month-to-month revenue picture: billed revenue,
 * accrued revenue by category/origin-month, and the two manual-only
 * categories (Satellite Daycare, Cash On Hand) that never pass through
 * the daily revenue module.
 *
 * Two kinds of period, same tables, same workflow:
 *   'legacy_manual' (Jun 2025 - Feb 2026) — everything was typed once from
 *      the old tracker (see 02_seed_legacy_data.sql). Nothing here writes
 *      to those periods; they're historical record.
 *   'live_auto' (Mar 2026 onward) — billed_total (and, once you fill in
 *      CATEGORY_TO_BUCKET below, the per-category billed split) is pulled
 *      live from revenue_entries. Accrued categories and the two manual
 *      extras are STILL entered by hand at month-end, every month — that
 *      part never becomes automatic, because nothing in revenue_entries
 *      tells you what's still unclaimed.
 *
 * Include after revenue.js / dept-normalization.js:
 *   <script src="dept-normalization.js"></script>
 *   <script src="revenue.js"></script>
 *   <script src="revenue-cycle-closing.js"></script>
 *
 * REQUIRES the 01_migration.sql tables (monthly_revenue_periods,
 * monthly_revenue_line_items) to already exist.
 */
(function (global) {
    'use strict';

    const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';
    function headers() { return window.getHeaders ? window.getHeaders() : {}; }

    // loader.js checks this flag (after all module scripts load) to decide
    // whether it needs to scaffold a placeholder section itself. This module
    // builds its own full section (see ensureCycleClosingSection below), same
    // pattern as revenue.js, so by the time loader.js checks, the real
    // section already exists and loader's own placeholder call is a no-op.
    window.revenueCycleClosingReady = false;

    let _currentPeriod = null;      // period object currently loaded in the UI
    let _financialCategories = [];  // cached financial_categories.category_name list

    /* ── Config you need to fill in ──────────────────────────────────────
     * financial_categories.category_name -> which legacy bucket it rolls
     * up into. Unmapped categories fall into 'Unmapped' so nothing silently
     * disappears; fix the map instead of ignoring the warning.
     * Fill this from your real financial_categories table before relying
     * on the live billed-category split (the single billed_total figure
     * works today without this).
     */
    const CATEGORY_TO_BUCKET = {
        // 'category_name from financial_categories': 'State Fund' | 'HIO' | 'Waiting List' | 'Private' | 'Others',
    };

    const MANUAL_EXTRA_CATEGORIES = ['Satellite Daycare', 'Cash On Hand'];
    const LIVE_CUTOFF = '2026-03-01'; // first month billed_total comes from revenue_entries instead of manual entry

    /* ── Local-date helpers (same convention as dept-normalization.js —
     * never build ISO strings via toISOString() on a local Date). ────── */
    function firstOfMonth(d) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`; }
    function addMonths(periodMonth, n) {
        const d = new Date(periodMonth + 'T00:00:00');
        d.setMonth(d.getMonth() + n);
        return firstOfMonth(d);
    }
    function monthEnd(periodMonth) {
        const d = new Date(periodMonth + 'T00:00:00');
        return new Date(d.getFullYear(), d.getMonth() + 1, 0).toISOString().slice(0, 10);
    }

    /* ── Periods ──────────────────────────────────────────────────────── */

    async function getPeriod(periodMonth) {
        const res = await axios.get(
            `${SUPABASE_URL}/rest/v1/monthly_revenue_periods?period_month=eq.${periodMonth}&select=*`,
            { headers: headers() }
        );
        return res.data?.[0] || null;
    }

    async function openPeriod(periodMonth) {
        const existing = await getPeriod(periodMonth);
        if (existing) return existing;

        const dataSource = periodMonth >= LIVE_CUTOFF ? 'live_auto' : 'legacy_manual';
        const res = await axios.post(
            `${SUPABASE_URL}/rest/v1/monthly_revenue_periods`,
            { period_month: periodMonth, data_source: dataSource, status: 'open' },
            { headers: { ...headers(), Prefer: 'return=representation' } }
        );
        const period = res.data[0];

        // Seed this period's accrued starting point from the prior CLOSED
        // period's ending balances, so the person closing the month only
        // has to edit what actually moved instead of retyping every bucket.
        const priorMonth = addMonths(periodMonth, -1);
        const prior = await getPeriod(priorMonth);
        if (prior && prior.status === 'closed') {
            await carryForwardAccruals(prior.id, period.id);
        }
        return period;
    }

    async function carryForwardAccruals(fromPeriodId, toPeriodId) {
        const res = await axios.get(
            `${SUPABASE_URL}/rest/v1/monthly_revenue_line_items?period_id=eq.${fromPeriodId}&line_type=eq.accrued_category&select=category_name,origin_month,amount`,
            { headers: headers() }
        );
        const rows = (res.data || [])
            .filter(r => r.amount > 0) // no point carrying forward a bucket that's already fully claimed
            .map(r => ({
                period_id: toPeriodId,
                line_type: 'accrued_category',
                category_name: r.category_name,
                origin_month: r.origin_month,
                amount: r.amount,
                entry_source: 'auto', // carried forward — distinguishes from what the person actually typed this month
            }));
        if (rows.length) {
            await axios.post(`${SUPABASE_URL}/rest/v1/monthly_revenue_line_items`, rows, { headers: headers() });
        }
    }

    /* ── Live actual-revenue total (live_auto periods only) ─────────────
     * Feeds actual_revenue_total (Revenue), NOT billed_total (Claimed).
     * Claimed can never be derived from revenue_entries — there's no way
     * to know from the raw submissions how much of the month's activity
     * has actually been billed/collected vs. is still pending; that's
     * exactly the number the person has to type in by hand every month.
     * revenue_entries only tells you the total value of activity that
     * happened, which is Revenue.
     */
    async function computeLiveActualRevenue(periodMonth) {
        const from = periodMonth, to = monthEnd(periodMonth);
        const res = await axios.get(
            `${SUPABASE_URL}/rest/v1/revenue_entries?select=total_value,department_id,sub_department_id,financial_categories(category_name)` +
            `&revenue_date=gte.${from}&revenue_date=lte.${to}`,
            { headers: headers() }
        );
        // Cross-department rows (department_id !== sub_department_id) are the
        // tracking-only duplicate of a direct row with the SAME total_value
        // (see revenue.js _doSaveRevenueEntry, direct+cross linked pair).
        // Counting them here double-counts every cross-tracked transaction,
        // so only direct rows go into the monthly total.
        const rows = (res.data || []).filter(r => r.department_id === r.sub_department_id);
        const byBucket = { 'State Fund': 0, HIO: 0, 'Waiting List': 0, Private: 0, Others: 0, Unmapped: 0 };
        let total = 0;
        for (const r of rows) {
            const val = Number(r.total_value) || 0;
            total += val;
            const catName = r.financial_categories?.category_name;
            const bucket = CATEGORY_TO_BUCKET[catName] || 'Unmapped';
            byBucket[bucket] += val;
        }
        if (byBucket.Unmapped > 0) {
            console.warn(
                `[revenue-cycle-closing] ${byBucket.Unmapped.toLocaleString()} EGP fell into` +
                ` "Unmapped" for ${periodMonth} — add the missing category name(s) to CATEGORY_TO_BUCKET.`
            );
        }
        return { total, byBucket };
    }

    /* ── Line items (accrued + manual extras) ────────────────────────── */

    async function setLineItem(periodId, lineType, categoryName, amount, originMonth) {
        // Find-then-patch/post on the natural key (period_id, line_type,
        // category_name, origin_month). NOT a Prefer: resolution=merge-
        // duplicates upsert — the unique index in 01_migration.sql is built
        // on coalesce(origin_month, '0001-01-01'), an expression index, and
        // PostgREST's on_conflict param can only target a plain column list,
        // so that upsert would 409 on every call. This works regardless of
        // how the underlying constraint is expressed.
        const originFilter = originMonth ? `&origin_month=eq.${originMonth}` : `&origin_month=is.null`;
        const findUrl = `${SUPABASE_URL}/rest/v1/monthly_revenue_line_items` +
            `?period_id=eq.${periodId}&line_type=eq.${lineType}` +
            `&category_name=eq.${encodeURIComponent(categoryName)}${originFilter}&select=id`;
        const existing = await axios.get(findUrl, { headers: headers() });

        if (existing.data && existing.data.length) {
            await axios.patch(
                `${SUPABASE_URL}/rest/v1/monthly_revenue_line_items?id=eq.${existing.data[0].id}`,
                { amount },
                { headers: headers() }
            );
        } else {
            await axios.post(
                `${SUPABASE_URL}/rest/v1/monthly_revenue_line_items`,
                {
                    period_id: periodId, line_type: lineType, category_name: categoryName,
                    amount, origin_month: originMonth || null, entry_source: 'manual',
                },
                { headers: { ...headers(), Prefer: 'return=representation' } }
            );
        }
    }

    async function setBilledTotal(periodId, amount) {
        await axios.patch(
            `${SUPABASE_URL}/rest/v1/monthly_revenue_periods?id=eq.${periodId}`,
            { billed_total: amount },
            { headers: headers() }
        );
    }

    async function setActualRevenueTotal(periodId, amount) {
        await axios.patch(
            `${SUPABASE_URL}/rest/v1/monthly_revenue_periods?id=eq.${periodId}`,
            { actual_revenue_total: amount },
            { headers: headers() }
        );
    }

    async function getPeriodById(id) {
        const res = await axios.get(
            `${SUPABASE_URL}/rest/v1/monthly_revenue_periods?id=eq.${id}&select=*`,
            { headers: headers() }
        );
        return res.data?.[0] || null;
    }

    async function setAccruedCategory(periodId, categoryName, originMonth, amount) {
        return setLineItem(periodId, 'accrued_category', categoryName, amount, originMonth);
    }

    async function setManualExtra(periodId, categoryName, amount) {
        if (!MANUAL_EXTRA_CATEGORIES.includes(categoryName)) {
            throw new Error(`"${categoryName}" is not a recognized manual-extra category`);
        }
        return setLineItem(periodId, 'manual_extra', categoryName, amount, null);
    }

    async function getLineItems(periodId) {
        const res = await axios.get(
            `${SUPABASE_URL}/rest/v1/monthly_revenue_line_items?period_id=eq.${periodId}&select=*`,
            { headers: headers() }
        );
        return res.data || [];
    }

    /* ── Shared accrual-flow computation ─────────────────────────────────
     * Used by both validateReconciliation (month-to-month accrual balance
     * continuity, per category) and validateMonthConsistency (revenue vs.
     * claimed vs. accrued, in aggregate). Computing this once avoids the
     * two checks silently drifting out of sync with each other.
     */
    async function computeAccrualFlow(priorPeriodId, currentPeriodId) {
        const [priorItems, currentItems] = await Promise.all([
            getLineItems(priorPeriodId),
            getLineItems(currentPeriodId),
        ]);
        const priorAccrued = priorItems.filter(r => r.line_type === 'accrued_category');
        const currentAccrued = currentItems.filter(r => r.line_type === 'accrued_category');

        const currentPeriodMonth = await axios.get(
            `${SUPABASE_URL}/rest/v1/monthly_revenue_periods?id=eq.${currentPeriodId}&select=period_month`,
            { headers: headers() }
        ).then(r => r.data[0].period_month);

        const cats = new Set([...priorAccrued, ...currentAccrued].map(r => r.category_name));
        const perCategory = [];
        const mismatches = [];
        let totalNewAccrual = 0;
        let totalClaimedFromOld = 0;

        for (const cat of cats) {
            const priorTotal = priorAccrued.filter(r => r.category_name === cat).reduce((s, r) => s + Number(r.amount), 0);
            const currentTotal = currentAccrued.filter(r => r.category_name === cat).reduce((s, r) => s + Number(r.amount), 0);
            const newAccrual = currentAccrued
                .filter(r => r.category_name === cat && r.origin_month === currentPeriodMonth)
                .reduce((s, r) => s + Number(r.amount), 0);

            let claimed = 0;
            for (const p of priorAccrued.filter(r => r.category_name === cat)) {
                const stillHere = currentAccrued.find(r => r.category_name === cat && r.origin_month === p.origin_month);
                const nowAmount = stillHere ? Number(stillHere.amount) : 0;
                const delta = Number(p.amount) - nowAmount;
                claimed += delta;
                if (delta < -0.5) {
                    mismatches.push(`${cat} / origin ${p.origin_month}: balance INCREASED (${p.amount} -> ${nowAmount}) — should only ever go down`);
                }
            }

            totalNewAccrual += newAccrual;
            totalClaimedFromOld += claimed;
            perCategory.push({ category: cat, priorTotal, currentTotal, newAccrual, claimed });

            const predicted = priorTotal + newAccrual - claimed;
            if (Math.abs(predicted - currentTotal) > 1) {
                mismatches.push(
                    `${cat}: prior ${priorTotal.toLocaleString()} + new ${newAccrual.toLocaleString()} - claimed ${claimed.toLocaleString()}` +
                    ` = ${predicted.toLocaleString()}, but entered total is ${currentTotal.toLocaleString()} (diff ${(predicted - currentTotal).toFixed(2)})`
                );
            }
        }
        return { perCategory, mismatches, totalNewAccrual, totalClaimedFromOld };
    }

    /* ── Reconciliation check ────────────────────────────────────────────
     * For every category, over consecutive closed periods:
     *   accrued_end(t) == accrued_end(t-1) + new_accrual(t) - claimed(t)
     * where new_accrual(t) is the bucket whose origin_month == t itself,
     * and claimed(t) is the sum of decreases in every older origin_month
     * bucket versus period t-1. This is the same identity validated
     * against the legacy Excel data (June 2025 - February 2026), where it
     * held to the pound for every category across every month.
     * Returns { ok: bool, mismatches: [...] } — call this before closing
     * a period, not just after.
     */
    async function validateReconciliation(priorPeriodId, currentPeriodId) {
        const { mismatches } = await computeAccrualFlow(priorPeriodId, currentPeriodId);
        return { ok: mismatches.length === 0, mismatches };
    }

    /* ── Month consistency check ─────────────────────────────────────────
     * Revenue(t) = Claimed(t) - ClaimedFromOld(t) + NewAccrual(t)
     * i.e. the true value of everything billable this month equals what
     * got billed this month MINUS whatever part of that billing was
     * actually old accrued money finally getting resolved, PLUS whatever
     * part of this month's own activity is still sitting unbilled.
     * ClaimedFromOld/NewAccrual come from computeAccrualFlow against the
     * prior CLOSED period — if there isn't one, those default to 0 and the
     * check degrades to Revenue(t) == Claimed(t) + NewAccrual(t), which is
     * only meaningful once every category's accrued rows for this month
     * are actually entered.
     * Deliberately excludes manual_extra (Satellite Daycare / Cash On
     * Hand) — those are same-day cash with no accrual concept, so they
     * aren't part of the claimed/accrued flow this identity is checking.
     * Returns null (nothing to check yet) if actual_revenue_total hasn't
     * been entered for this period.
     */
    async function validateMonthConsistency(periodId) {
        const period = await getPeriodById(periodId);
        if (period.actual_revenue_total == null) return null;

        const priorMonth = addMonths(period.period_month, -1);
        const prior = await getPeriod(priorMonth);
        let totalNewAccrual, totalClaimedFromOld, hadPrior;
        if (prior && prior.status === 'closed') {
            const flow = await computeAccrualFlow(prior.id, periodId);
            totalNewAccrual = flow.totalNewAccrual;
            totalClaimedFromOld = flow.totalClaimedFromOld;
            hadPrior = true;
        } else {
            const items = await getLineItems(periodId);
            totalNewAccrual = items
                .filter(r => r.line_type === 'accrued_category' && r.origin_month === period.period_month)
                .reduce((s, r) => s + Number(r.amount), 0);
            totalClaimedFromOld = 0;
            hadPrior = false;
        }

        const claimed = Number(period.billed_total) || 0;
        const actualRevenue = Number(period.actual_revenue_total) || 0;
        const predicted = claimed - totalClaimedFromOld + totalNewAccrual;
        const diff = predicted - actualRevenue;
        const ok = Math.abs(diff) <= 1;

        return {
            ok, claimed, totalClaimedFromOld, totalNewAccrual, actualRevenue, predicted, diff, hadPrior,
            message: ok
                ? 'Claimed - claimed-from-old-accruals + new-accrual matches the entered actual revenue.'
                : `Claimed ${claimed.toLocaleString()} - claimed-from-old ${totalClaimedFromOld.toLocaleString()} + new accrual ${totalNewAccrual.toLocaleString()}` +
                  ` = ${predicted.toLocaleString()}, but actual revenue entered is ${actualRevenue.toLocaleString()} (diff ${diff.toFixed(2)})` +
                  (hadPrior ? '' : ' — NOTE: no closed prior period found, so claimed-from-old-accruals is assumed 0; this result may be understated.'),
        };
    }

    /* ── Close a period ───────────────────────────────────────────────── */

    async function closePeriod(periodId, { skipValidation = false } = {}) {
        const period = await axios.get(
            `${SUPABASE_URL}/rest/v1/monthly_revenue_periods?id=eq.${periodId}&select=*`,
            { headers: headers() }
        ).then(r => r.data[0]);

        if (period.data_source === 'live_auto' && period.actual_revenue_total == null) {
            const { total } = await computeLiveActualRevenue(period.period_month);
            await axios.patch(
                `${SUPABASE_URL}/rest/v1/monthly_revenue_periods?id=eq.${periodId}`,
                { actual_revenue_total: total },
                { headers: headers() }
            );
            period.actual_revenue_total = total; // keep the in-memory copy consistent for the checks below
        }

        if (!skipValidation) {
            const priorMonth = addMonths(period.period_month, -1);
            const prior = await getPeriod(priorMonth);
            if (prior && prior.status === 'closed') {
                const { ok, mismatches } = await validateReconciliation(prior.id, periodId);
                if (!ok) {
                    return { closed: false, mismatches };
                }
            }
            const consistency = await validateMonthConsistency(periodId);
            if (consistency && !consistency.ok) {
                return { closed: false, mismatches: [consistency.message] };
            }
        }

        await axios.patch(
            `${SUPABASE_URL}/rest/v1/monthly_revenue_periods?id=eq.${periodId}`,
            { status: 'closed', closed_at: new Date().toISOString(), closed_by: window.getCurrentUserId ? window.getCurrentUserId() : null },
            { headers: headers() }
        );
        return { closed: true, mismatches: [] };
    }

    /* ── Reopen a closed period for editing ──────────────────────────────
     * Sets status back to 'open' and clears the close stamp. Deliberately
     * does NOT touch line items or billed_total. IMPORTANT: if a later
     * month already exists, its carried-forward accrued rows (entry_source
     * = 'auto') were copied from this period's numbers at the moment that
     * later month was opened — they will NOT update automatically when you
     * edit this period. After editing and re-closing this period, check
     * (and if needed, re-edit) the accrued rows in every later period that
     * already exists, then re-run "Check Reconciliation" forward from here.
     */
    async function reopenPeriod(periodId) {
        await axios.patch(
            `${SUPABASE_URL}/rest/v1/monthly_revenue_periods?id=eq.${periodId}`,
            { status: 'open', closed_at: null, closed_by: null },
            { headers: headers() }
        );
    }

    /* ── Combined monthly total (for the summary chart / export) ─────── */

    async function getMonthTotal(periodId) {
        const items = await getLineItems(periodId);
        const newAccrualOnly = (period_month) => items
            .filter(r => r.line_type === 'accrued_category' && r.origin_month === period_month)
            .reduce((s, r) => s + Number(r.amount), 0);
        const manualExtra = items
            .filter(r => r.line_type === 'manual_extra')
            .reduce((s, r) => s + Number(r.amount), 0);
        const period = await axios.get(
            `${SUPABASE_URL}/rest/v1/monthly_revenue_periods?id=eq.${periodId}&select=billed_total,actual_revenue_total,period_month`,
            { headers: headers() }
        ).then(r => r.data[0]);
        const newAccrual = newAccrualOnly(period.period_month);
        // "Grand Total" is Revenue + manual extras, NOT Claimed + manual
        // extras — Claimed already double-counts whatever portion of it
        // came from old accrued buckets (see validateMonthConsistency),
        // so it isn't a safe thing to add manual extras onto. Revenue is
        // the one number that's actually meant to represent "everything
        // billable that happened this month."
        return {
            claimed: Number(period.billed_total) || 0,
            actualRevenue: Number(period.actual_revenue_total) || 0,
            newAccrual,
            manualExtra,
            combinedTotal: (Number(period.actual_revenue_total) || 0) + manualExtra,
        };
    }

    global.RevenueCycleClosing = {
        openPeriod, getPeriod, carryForwardAccruals,
        computeLiveActualRevenue,
        setAccruedCategory, setManualExtra, setBilledTotal, getLineItems,
        validateReconciliation, closePeriod, getMonthTotal, reopenPeriod,
        MANUAL_EXTRA_CATEGORIES, LIVE_CUTOFF,
    };

    /* ═══════════════════════════════════════════════════════════════════
     * UI — the piece that was missing. Everything above this point is
     * pure data/API logic; loader.js's sidebar item ("Full Monthly Revenue
     * Cycle" / id 'revenuecycleledger') needs an actual section to show
     * and a window.loadRevenueCycleLedger() function to call on navigate.
     * Follows the same self-contained pattern as revenue.js: builds its
     * own section into the main container instead of relying on loader's
     * placeholder, and sets its own ready flag once that's done.
     * ═══════════════════════════════════════════════════════════════════ */

    function formatMoney(n) {
        return (Number(n) || 0).toLocaleString('en-US') + ' EGP';
    }

    async function loadFinancialCategories() {
        try {
            const res = await axios.get(
                `${SUPABASE_URL}/rest/v1/financial_categories?select=category_name&order=category_name.asc`,
                { headers: headers() }
            );
            _financialCategories = (res.data || []).map(r => r.category_name).filter(Boolean);
        } catch (e) {
            console.warn('[revenue-cycle-closing] failed to load financial_categories', e);
            _financialCategories = [];
        }
    }

    function currentPeriodMonthValue() {
        const d = new Date();
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    }

    function ensureCycleClosingSection() {
        const mainContainer = document.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen');
        if (!mainContainer) return false;
        if (document.getElementById('revenueCycleLedgerSection')) return true;

        const section = document.createElement('div');
        section.id = 'revenueCycleLedgerSection';
        section.className = 'section hidden';
        section.innerHTML = `
            <div class="bg-white rounded-xl shadow p-6 mb-6">
                <h2 class="text-xl font-bold mb-4">Full Revenue Cycle Ledger</h2>
                <div class="flex flex-wrap items-end gap-3">
                    <div>
                        <label class="block text-sm font-medium mb-1">Month</label>
                        <input type="month" id="rccPeriodMonth" class="p-2 border rounded-lg" value="${currentPeriodMonthValue()}">
                    </div>
                    <button onclick="window.rccLoadPeriod()" class="bg-indigo-600 text-white px-4 py-2 rounded-lg">
                        <i class="ri-folder-open-line"></i> Open / Load Period
                    </button>
                    <span id="rccPeriodStatusBadge"></span>
                </div>
                <p class="text-xs text-gray-500 mt-2">
                    Periods up to February 2026 are fully manual (migrated from the old file). From March 2026 onward,
                    billed revenue is calculated automatically from daily revenue entries, while accrued revenue and
                    manual extras (Satellite Daycare / Cash On Hand) must still be entered manually each month.
                </p>
            </div>
            <div id="rccPeriodBody">
                <div class="bg-white rounded-xl shadow p-6 text-center text-gray-400 py-8">Select a month and click "Open / Load Period"</div>
            </div>
        `;
        mainContainer.appendChild(section);
        console.log('✅ Revenue cycle closing section created');
        return true;
    }

    async function renderPeriodBody() {
        const body = document.getElementById('rccPeriodBody');
        const badge = document.getElementById('rccPeriodStatusBadge');
        if (!body || !_currentPeriod) return;

        const period = _currentPeriod;
        const isClosed = period.status === 'closed';
        const isLive = period.data_source === 'live_auto';

        if (badge) {
            badge.innerHTML = isClosed
                ? `<span class="text-emerald-600 bg-emerald-50 px-3 py-1 rounded-lg text-sm"><i class="ri-lock-line"></i> Closed</span>`
                : `<span class="text-amber-600 bg-amber-50 px-3 py-1 rounded-lg text-sm"><i class="ri-lock-unlock-line"></i> Open (${isLive ? 'Auto' : 'Manual'})</span>`;
        }

        const [items, monthTotal] = await Promise.all([getLineItems(period.id), getMonthTotal(period.id)]);
        const accrued = items.filter(r => r.line_type === 'accrued_category');
        const manualExtras = items.filter(r => r.line_type === 'manual_extra');
        const disabledAttr = isClosed ? 'disabled' : '';

        const claimedBox = `
            <div class="flex items-end gap-3">
                <div class="flex-1">
                    <label class="block text-sm font-medium mb-1">Claimed This Month (what was actually submitted/collected — always typed in)</label>
                    <input type="number" id="rccBilledTotalInput" ${disabledAttr}
                           value="${period.billed_total != null ? period.billed_total : ''}"
                           class="w-full p-2 border rounded-lg" placeholder="0">
                </div>
                ${!isClosed ? `<button onclick="window.rccSaveBilledTotal()" class="bg-indigo-600 text-white px-4 py-2 rounded-lg">Save</button>` : ''}
            </div>
        `;

        const revenueBox = isLive ? `
            <div class="flex items-center justify-between">
                <div>
                    <div class="text-sm text-gray-500">Actual Revenue (auto-calculated from direct daily entries)</div>
                    <div class="text-2xl font-bold text-emerald-700">${period.actual_revenue_total != null ? formatMoney(period.actual_revenue_total) : 'Not calculated yet'}</div>
                </div>
                ${!isClosed ? `<button onclick="window.rccPreviewLiveActualRevenue()" class="bg-gray-100 px-3 py-2 rounded-lg text-sm"><i class="ri-refresh-line"></i> Preview current value</button>` : ''}
            </div>
            <p class="text-xs text-gray-500 mt-2">Calculated and saved automatically when closing the period if not already calculated. Cross-department tracking rows are excluded.</p>
        ` : `
            <div class="flex items-end gap-3">
                <div class="flex-1">
                    <label class="block text-sm font-medium mb-1">Actual Revenue (Manual — Legacy Period)</label>
                    <input type="number" id="rccActualRevenueInput" ${disabledAttr}
                           value="${period.actual_revenue_total != null ? period.actual_revenue_total : ''}"
                           class="w-full p-2 border rounded-lg" placeholder="0">
                </div>
                ${!isClosed ? `<button onclick="window.rccSaveActualRevenueTotal()" class="bg-indigo-600 text-white px-4 py-2 rounded-lg">Save</button>` : ''}
            </div>
        `;

        const accruedRows = accrued.map(r => `
            <tr>
                <td class="p-2 border text-sm">${r.category_name}</td>
                <td class="p-2 border text-sm">${r.origin_month || '-'}</td>
                <td class="p-2 border text-sm">${formatMoney(r.amount)}</td>
                <td class="p-2 border text-xs text-gray-400">${r.entry_source === 'auto' ? 'Auto-carried' : 'Manual'}</td>
                <td class="p-2 border text-xs">${!isClosed ? `<button onclick='window.rccEditAccrued(${JSON.stringify({ category: r.category_name, originMonth: r.origin_month }).replace(/'/g, "&#39;")})' class="text-indigo-600 underline">Edit</button>` : ''}</td>
            </tr>
        `).join('') || `<tr><td colspan="5" class="p-4 text-center text-gray-400">No accrued items yet</td></tr>`;

        const categoryOptions = _financialCategories.map(c => `<option value="${c}">${c}</option>`).join('');

        const manualExtraRows = MANUAL_EXTRA_CATEGORIES.map(cat => {
            const row = manualExtras.find(m => m.category_name === cat);
            const inputId = `rccManualExtra_${cat.replace(/\s+/g, '_')}`;
            return `
                <div class="flex items-end gap-3 mb-2">
                    <div class="flex-1">
                        <label class="block text-sm font-medium mb-1">${cat}</label>
                        <input type="number" id="${inputId}" ${disabledAttr}
                               value="${row ? row.amount : ''}" class="w-full p-2 border rounded-lg" placeholder="0">
                    </div>
                    ${!isClosed ? `<button onclick="window.rccSaveManualExtra('${cat}')" class="bg-indigo-600 text-white px-4 py-2 rounded-lg">Save</button>` : ''}
                </div>
            `;
        }).join('');

        body.innerHTML = `
            <div class="bg-white rounded-xl shadow p-6 mb-6">
                <h3 class="font-bold mb-3">Claimed (Billed) This Month</h3>
                ${claimedBox}
            </div>

            <div class="bg-white rounded-xl shadow p-6 mb-6">
                <h3 class="font-bold mb-3">Actual Revenue This Month</h3>
                ${revenueBox}
            </div>

            <div class="bg-white rounded-xl shadow p-6 mb-6">
                <h3 class="font-bold mb-3">Accrued Breakdown</h3>

                <div class="overflow-x-auto mb-4">
                    <table class="w-full border-collapse">
                        <thead><tr class="bg-gray-50">
                            <th class="p-2 border text-sm">Category</th>
                            <th class="p-2 border text-sm">Origin Month</th>
                            <th class="p-2 border text-sm">Amount</th>
                            <th class="p-2 border text-sm">Source</th>
                            <th class="p-2 border text-sm"></th>
                        </tr></thead>
                        <tbody>${accruedRows}</tbody>
                    </table>
                </div>
                ${!isClosed ? `
                <div class="grid md:grid-cols-4 gap-3 items-end p-3 bg-gray-50 rounded-lg">
                    <div>
                        <label class="block text-xs font-medium mb-1">Category</label>
                        <select id="rccAccruedCategory" class="w-full p-2 border rounded-lg">
                            <option value="">Select Category</option>
                            ${categoryOptions}
                        </select>
                    </div>
                    <div>
                        <label class="block text-xs font-medium mb-1">Created In</label>
                        <input type="month" id="rccAccruedOriginMonth" class="w-full p-2 border rounded-lg">
                    </div>
                    <div>
                        <label class="block text-xs font-medium mb-1">Amount (Remaining Balance)</label>
                        <input type="number" id="rccAccruedAmount" class="w-full p-2 border rounded-lg" placeholder="0">
                    </div>
                    <button onclick="window.rccSaveAccrued()" class="bg-indigo-600 text-white px-4 py-2 rounded-lg">Save / Update Item</button>
                </div>
                <p class="text-xs text-gray-500 mt-2">Enter the total remaining balance for this category/month — not just the change. Updating an existing item replaces its value entirely.</p>
                ` : ''}
            </div>

            <div class="bg-white rounded-xl shadow p-6 mb-6">
                <h3 class="font-bold mb-3">Additional Manual Items</h3>
                ${manualExtraRows}
            </div>

            <div class="bg-white rounded-xl shadow p-6 mb-6">
                <h3 class="font-bold mb-3">Month Total</h3>
                <div class="grid grid-cols-2 md:grid-cols-5 gap-3">
                    <div class="p-3 border rounded-lg text-center"><div class="text-xs text-gray-500">Claimed</div><div class="font-bold">${formatMoney(monthTotal.claimed)}</div></div>
                    <div class="p-3 border rounded-lg text-center"><div class="text-xs text-gray-500">Actual Revenue</div><div class="font-bold">${formatMoney(monthTotal.actualRevenue)}</div></div>
                    <div class="p-3 border rounded-lg text-center"><div class="text-xs text-gray-500">New Accrual This Month</div><div class="font-bold">${formatMoney(monthTotal.newAccrual)}</div></div>
                    <div class="p-3 border rounded-lg text-center"><div class="text-xs text-gray-500">Manual Items</div><div class="font-bold">${formatMoney(monthTotal.manualExtra)}</div></div>
                    <div class="p-3 border rounded-lg text-center bg-indigo-50"><div class="text-xs text-indigo-600">Grand Total (Revenue + Manual)</div><div class="font-bold text-indigo-700">${formatMoney(monthTotal.combinedTotal)}</div></div>
                </div>
            </div>

            <div class="bg-white rounded-xl shadow p-6">
                <h3 class="font-bold mb-3">Reconciliation Check & Period Closing</h3>
                <div id="rccReconciliationResult" class="mb-3 text-sm"></div>
                <div class="flex flex-wrap gap-3 items-center">
                    <button onclick="window.rccCheckReconciliation()" class="bg-gray-100 px-4 py-2 rounded-lg text-sm">
                        <i class="ri-checkbox-circle-line"></i> Check Reconciliation & Consistency
                    </button>
                    ${!isClosed ? `
                    <label class="flex items-center gap-1 text-sm text-gray-500">
                        <input type="checkbox" id="rccSkipValidation"> Skip reconciliation check on close
                    </label>
                    <button onclick="window.rccClosePeriod()" class="bg-red-600 text-white px-4 py-2 rounded-lg">
                        <i class="ri-lock-line"></i> Close Period
                    </button>
                    ` : `<span class="text-emerald-600 text-sm"><i class="ri-checkbox-circle-fill"></i> This period is closed${period.closed_at ? ' on ' + String(period.closed_at).slice(0, 10) : ''}</span>
                       <button onclick="window.rccReopenPeriod()" class="bg-amber-100 text-amber-800 px-4 py-2 rounded-lg text-sm ml-2">
                           <i class="ri-lock-unlock-line"></i> Reopen for Editing
                       </button>`}
                </div>
                ${isClosed ? `<p class="text-xs text-amber-600 mt-2"><i class="ri-alert-line"></i> If a later month already exists, reopening and editing this one will NOT update that later month's carried-forward accrued balances automatically — re-check them after you re-close this period.</p>` : ''}
            </div>
        `;
    }

    /* ── Button handlers (exposed on window so inline onclick= can reach them) ── */

    window.rccLoadPeriod = async function () {
        const val = document.getElementById('rccPeriodMonth')?.value; // "YYYY-MM"
        if (!val) return;
        const periodMonth = `${val}-01`;
        const badge = document.getElementById('rccPeriodStatusBadge');
        if (badge) badge.innerHTML = '<span class="text-gray-400 text-sm">Loading...</span>';
        try {
            _currentPeriod = await openPeriod(periodMonth);
            await renderPeriodBody();
        } catch (e) {
            console.error('[revenue-cycle-closing] failed to open period', e);
            if (badge) badge.innerHTML = '<span class="text-red-500 text-sm">Failed to load period</span>';
            window.showToast && window.showToast('Failed to load period: ' + (e.response?.data?.message || e.message), 'error');
        }
    };

    window.rccSaveBilledTotal = async function () {
        const input = document.getElementById('rccBilledTotalInput');
        if (!input || !_currentPeriod) return;
        await setBilledTotal(_currentPeriod.id, Number(input.value) || 0);
        _currentPeriod = await getPeriodById(_currentPeriod.id);
        await renderPeriodBody();
        window.showToast && window.showToast('Claimed amount saved successfully', 'success');
    };

    window.rccSaveActualRevenueTotal = async function () {
        const input = document.getElementById('rccActualRevenueInput');
        if (!input || !_currentPeriod) return;
        await setActualRevenueTotal(_currentPeriod.id, Number(input.value) || 0);
        _currentPeriod = await getPeriodById(_currentPeriod.id);
        await renderPeriodBody();
        window.showToast && window.showToast('Actual revenue saved successfully', 'success');
    };

    window.rccPreviewLiveActualRevenue = async function () {
        if (!_currentPeriod) return;
        const { total } = await computeLiveActualRevenue(_currentPeriod.period_month);
        const msg = `Current actual revenue: ${formatMoney(total)} (not saved yet — will be saved automatically on close)`;
        window.showToast ? window.showToast(msg, 'success') : alert(msg);
    };

    window.rccEditAccrued = function ({ category, originMonth }) {
        const section = document.getElementById('revenueCycleLedgerSection');
        if (!section || !_currentPeriod) return;
        const catSelect = document.getElementById('rccAccruedCategory');
        const originInput = document.getElementById('rccAccruedOriginMonth');
        const amountInput = document.getElementById('rccAccruedAmount');
        if (!catSelect || !originInput || !amountInput) return;
        catSelect.value = category;
        originInput.value = originMonth ? originMonth.slice(0, 7) : '';
        getLineItems(_currentPeriod.id).then(items => {
            const row = items.find(r => r.line_type === 'accrued_category' && r.category_name === category && (r.origin_month || null) === (originMonth || null));
            amountInput.value = row ? row.amount : '';
            amountInput.focus();
            amountInput.select();
        });
    };

    window.rccSaveAccrued = async function () {
        if (!_currentPeriod) return;
        const category = document.getElementById('rccAccruedCategory')?.value;
        const originMonthVal = document.getElementById('rccAccruedOriginMonth')?.value; // "YYYY-MM"
        const amount = Number(document.getElementById('rccAccruedAmount')?.value) || 0;
        if (!category) {
            window.showToast ? window.showToast('Please select a category', 'error') : alert('Please select a category');
            return;
        }
        const originMonth = originMonthVal ? `${originMonthVal}-01` : null;
        await setAccruedCategory(_currentPeriod.id, category, originMonth, amount);
        await renderPeriodBody();
        window.showToast && window.showToast('Accrued item saved successfully', 'success');
    };

    window.rccSaveManualExtra = async function (cat) {
        if (!_currentPeriod) return;
        const input = document.getElementById(`rccManualExtra_${cat.replace(/\s+/g, '_')}`);
        if (!input) return;
        await setManualExtra(_currentPeriod.id, cat, Number(input.value) || 0);
        await renderPeriodBody();
        window.showToast && window.showToast('Manual item saved successfully', 'success');
    };

    window.rccCheckReconciliation = async function () {
        const resultBox = document.getElementById('rccReconciliationResult');
        if (!_currentPeriod || !resultBox) return;

        const priorMonth = addMonths(_currentPeriod.period_month, -1);
        const prior = await getPeriod(priorMonth);
        const hasPrior = prior && prior.status === 'closed';

        const mismatches = [];
        if (hasPrior) {
            const { ok, mismatches: m } = await validateReconciliation(prior.id, _currentPeriod.id);
            if (!ok) mismatches.push(...m);
        }
        const consistency = await validateMonthConsistency(_currentPeriod.id);
        if (consistency && !consistency.ok) mismatches.push(consistency.message);

        const notes = [];
        if (!hasPrior) notes.push('No closed prior period available — accrual-continuity check skipped.');
        if (!consistency) notes.push('Actual Revenue not entered yet — month-consistency check skipped.');

        if (mismatches.length === 0) {
            resultBox.innerHTML = `<span class="text-emerald-600"><i class="ri-checkbox-circle-fill"></i> ${notes.length ? notes.join(' ') : 'Fully reconciled — accrual continuity and month consistency both check out.'}</span>`;
        } else {
            resultBox.innerHTML = `<div class="text-red-600"><i class="ri-error-warning-fill"></i> ${mismatches.length} mismatch(es):</div>
               <ul class="list-disc pr-5 text-red-500 mt-1">${mismatches.map(m => `<li>${m}</li>`).join('')}</ul>
               ${notes.length ? `<div class="text-gray-400 text-xs mt-1">${notes.join(' ')}</div>` : ''}`;
        }
    };

    window.rccClosePeriod = async function () {
        if (!_currentPeriod) return;
        const skipValidation = document.getElementById('rccSkipValidation')?.checked || false;
        if (!confirm('Are you sure you want to close this period? This action cannot be easily undone.')) return;
        const result = await closePeriod(_currentPeriod.id, { skipValidation });
        if (!result.closed) {
            const resultBox = document.getElementById('rccReconciliationResult');
            if (resultBox) {
                resultBox.innerHTML = `<div class="text-red-600"><i class="ri-error-warning-fill"></i> Cannot close — mismatch(es):</div>
                   <ul class="list-disc pr-5 text-red-500 mt-1">${result.mismatches.map(m => `<li>${m}</li>`).join('')}</ul>`;
            }
            window.showToast && window.showToast('Cannot close period due to mismatch(es)', 'error');
            return;
        }
        _currentPeriod = await getPeriodById(_currentPeriod.id);
        await renderPeriodBody();
        window.showToast && window.showToast('Period closed successfully', 'success');
    };

    window.rccReopenPeriod = async function () {
        if (!_currentPeriod) return;
        const priorClosedLaterPeriod = await getPeriod(addMonths(_currentPeriod.period_month, 1));
        const warn = priorClosedLaterPeriod
            ? `\n\nHeads up: ${addMonths(_currentPeriod.period_month, 1)} already exists and may have carried forward this period's accrued balances — you will need to re-check/re-edit that month's accrued rows after you fix this one.`
            : '';
        if (!confirm(`Reopen this period for editing?${warn}`)) return;
        await reopenPeriod(_currentPeriod.id);
        _currentPeriod = await getPeriodById(_currentPeriod.id);
        await renderPeriodBody();
        window.showToast && window.showToast('Period reopened — you can edit it now', 'success');
    };

    /* ─── Public hook loader.js calls on every navigate to this section ─── */
    window.loadRevenueCycleLedger = async function () {
        ensureCycleClosingSection();
        if (!_financialCategories.length) await loadFinancialCategories();
        if (!_currentPeriod) {
            await window.rccLoadPeriod();
        } else {
            await renderPeriodBody();
        }
    };

    /* ─── Module init — mirrors revenue.js's own init() pattern ─────────── */
    function init() {
        try {
            ensureCycleClosingSection();
            loadFinancialCategories();
            window.revenueCycleClosingReady = true;
            console.log('✅ Revenue Cycle Closing Module ready');
        } catch (e) {
            console.error('❌ Revenue Cycle Closing Module failed:', e);
            window.revenueCycleClosingReady = false;
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})(window);