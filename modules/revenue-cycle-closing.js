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
 *   'live_auto' (Mar 2026 onward) — billed_total (and, via classifyBucket
 *      below, the per-category billed split) is pulled live from
 *      revenue_entries. Accrued categories and the two manual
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
 *
 * REQUIRES (new) two extra columns on monthly_revenue_periods for the
 * audit-recovery feature below — run this once in the Supabase SQL editor
 * before using rccSaveAuditRecovery() / the "Audit-Recovered" field:
 *
 *   ALTER TABLE monthly_revenue_periods
 *     ADD COLUMN IF NOT EXISTS audit_recovered_amount numeric DEFAULT 0,
 *     ADD COLUMN IF NOT EXISTS audit_recovered_note text;
 *
 * REQUIRES (new) one more column — fixes the card/table desync and the
 * "zeroed value comes back" bug described below. Run this once too:
 *
 *   ALTER TABLE monthly_revenue_periods
 *     ADD COLUMN IF NOT EXISTS accruals_carried_forward boolean DEFAULT false;
 *
 * REQUIRES monthly_revenue_audit_findings (see
 * audit_findings_migration_and_load.sql) plus its bucket_name column (see
 * audit_findings_bucket_migration.sql) for the per-bucket audit-recovered
 * subtraction in computeClaimedVsLiveByBucket / the bucket-assignment
 * dropdown in the Audit Findings Breakdown panel.
 *
 * ── Bug fixes in this revision ──────────────────────────────────────────
 * 1. Card showed stale/missing values vs. the raw table for the same
 *    category+month, and a value you deliberately zeroed out (to mean
 *    "nothing owed anymore") would reappear later showing its old amount.
 *    Root causes, both fixed:
 *      a. Carry-forward only ran when the period had ZERO accrued rows at
 *         all. The moment you saved ONE new accrual this month, that guard
 *         tripped for the whole period — every OTHER category's prior
 *         balance silently never got copied in, so the card (which fell
 *         back to showing the prior period's number when it found nothing
 *         in the current period) displayed a number that didn't actually
 *         exist as a row yet. Saving "the same" value from the card then
 *         created a second, genuinely duplicate row alongside whatever was
 *         already there. Fixed by tracking carry-forward completion with
 *         its own flag (accruals_carried_forward) instead of inferring it
 *         from "does this period have any accrued rows" — it now runs
 *         exactly once per period, covers every category in one pass, and
 *         never re-runs (so it can never resurrect something you cleared).
 *      b. The card's per-field value used "show the prior period's number
 *         whenever the current period has no row for this month" as its
 *         display rule. That rule can't tell "never touched yet" apart
 *         from "deleted on purpose" — after (a) is fixed, every category's
 *         prior balance already exists as a real row the moment the period
 *         opens, so the card no longer needs to guess; it now reads only
 *         from the current period's actual rows, so a deleted/zeroed value
 *         shows as gone, permanently, exactly like the table.
 * 2. origin_month values were compared with exact string equality in a few
 *    places (new-accrual-this-month totals, reconciliation). A row whose
 *    origin_month wasn't stored as a clean first-of-month value (a stray
 *    time component, a legacy import quirk) would silently fall outside
 *    those totals while still counting in category grand totals — a real
 *    calculation mismatch between "Category Total" and "New Accrual This
 *    Month". All origin_month values are now normalized to first-of-month
 *    the moment they're read from the database, so every comparison in the
 *    module works off the same canonical value.
 *
 * ── What's new in this revision ─────────────────────────────────────────
 * 1. Category totals + cross-month history: the Accrued Breakdown table
 *    now shows a live per-category total (sum across every origin month
 *    held in the CURRENT period) that recalculates automatically every
 *    time an accrued row is saved/edited — no separate refresh needed,
 *    because renderPeriodBody() already re-fetches line items on every
 *    save and this total is derived from that same fetch. A new
 *    "Category History" panel lets you pick one category and see its
 *    balance month-by-month back through every existing period, with the
 *    month-over-month movement (new accrual / claimed-from-old / delta)
 *    and any reconciliation discrepancy flagged inline.
 * 2. Audit-recovered claims: some months include claims for services that
 *    were originally dropped from billing and only surfaced later via an
 *    audit, then submitted in a specific month. That value is NOT part of
 *    that month's normal billing activity, so it is entered separately
 *    (audit_recovered_amount + a free-text note) and SUBTRACTED from
 *    Claimed before every downstream calculation (month-consistency check,
 *    Month Total, closure report) — "Adjusted Claimed" = Claimed - Audit
 *    Recovered is the number that flows through the rest of the ledger.
 * 3. The closure report and the reconciliation panel are both more
 *    detailed now — see rccShowClosureReport() and the new
 *    buildMonthAnalysis()/renderMonthAnalysis() for a full written
 *    breakdown per month (claimed vs. adjusted vs. revenue vs. accrual
 *    movement, per-category deltas, audit note, and flags).
 * 4. "Preview current value" no longer builds a multi-line string for
 *    alert()/showToast() — renderLiveRevenuePreviewHTML() renders it as a
 *    real per-bucket table (same toggle/cache pattern as the reconciliation
 *    button), with a share-of-total bar per row.
 * 5. Audit-recovered findings can now be assigned a bucket (see the dropdown
 *    in the Audit Findings Breakdown panel, backed by the new bucket_name
 *    column). computeClaimedVsLiveByBucket subtracts each bucketed finding
 *    from that bucket's Predicted Revenue specifically, instead of only
 *    netting audit-recovered amounts out in aggregate — an unassigned
 *    finding still reduces the reconciliation table's Total row so the
 *    numbers keep adding up, it just isn't attributed to a bucket yet.
 */
(function (global) {
    'use strict';

    const SUPABASE_URL = 'https://qayhkvtgkflxvlhstiuz.supabase.co';
    function headers() { return window.getHeaders ? window.getHeaders() : {}; }

    // loader.js checks this flag (after all module scripts load) to decide
    // whether it needs to scaffold a placeholder section itself. This module
    // builds its own full section (see ensureCycleClosingSection below), same
    // pattern as revenue.js, so by the time loader.js checks, the real
    // section already exists and loader's own placeholder call is a no-op.
    window.revenueCycleClosingReady = false;

    let _currentPeriod = null;      // period object currently loaded in the UI
    let _accruedCategories = [];    // cached list of known accrued-revenue category names
    let _bucketReconciliationCache = null; // { periodMonth, result } — avoids re-fetching revenue_entries on every toggle

    /* Seed list — the accrued-revenue categories, NOT financial_categories
     * (that table is payer-type billing categories: State Fund/HIO/etc,
     * used only for classifyBucket below). Casing matches what's
     * already stored in monthly_revenue_line_items from the legacy import.
     * This is only a fallback for an empty/fresh table — loadAccruedCategories()
     * below always prefers whatever category_name values already exist in
     * the database, so a category typed once shows up in the dropdown for
     * every month after that. */
    const DEFAULT_ACCRUED_CATEGORIES = [
        'BMT', 'icu SF', 'Private Cash', 'Mersal',
        'HIO Out/InPatient', 'inpatient SF', 'Invoices on dashboard',
    ];


    // One canonical key for accrued categories.  Historical labels may differ
    // only by case/spacing; all new writes and calculations use this key.
    function normalizeAccruedCategory(value) {
        return String(value || '').trim().replace(/\s+/g, ' ').toUpperCase();
    }

    // Canonicalize any origin_month value to a plain 'YYYY-MM-01' string,
    // regardless of whether it came in with a time component, a non-first
    // day (legacy import quirk), or as null/empty. Comparing origin_month
    // by exact string equality only works if every row that means "the
    // same month" is ACTUALLY the same string — this is what guarantees
    // that everywhere in this module.
    function normalizeOriginMonth(value) {
        if (!value) return null;
        const s = String(value).trim();
        const m = s.match(/^(\d{4})-(\d{2})/);
        return m ? `${m[1]}-${m[2]}-01` : null;
    }

    // Central chokepoint: every read of accrued/manual line items goes
    // through getLineItems(), which calls this. Normalizing here means
    // every downstream comparison (card rendering, totals, reconciliation,
    // history) automatically works off the same canonical category_name +
    // origin_month, without having to remember to normalize at every call
    // site individually.
    function normalizeAccruedRows(rows) {
        return (rows || []).map(r => ({
            ...r,
            category_name: r.line_type === 'accrued_category' ? normalizeAccruedCategory(r.category_name) : r.category_name,
            origin_month: r.line_type === 'accrued_category' ? normalizeOriginMonth(r.origin_month) : r.origin_month,
        }));
    }

    /* ── Bucket classification (replaces the old flat CATEGORY_TO_BUCKET) ──
     * A flat category_name -> bucket map can't express these rules: State
     * Fund and HIO both split further by WHICH DEPARTMENT the entry was
     * submitted under (O.R = waiting list, BMT = its own bucket), so the
     * bucket a row belongs to depends on (financial_category_id, department_id)
     * together, not the category alone. Classified by id, not category_name,
     * because category_name has real trailing-space/casing quirks in the
     * table (e.g. 'UHIA ') that make string keys fragile.
     *
     * IDs below are from the live financial_categories / departments tables
     * (checked 2026-09-15, both tables confirmed against real exports —
     * departments 3/BMT and 9/O.R match what was assumed earlier):
     *   financial_categories: 1=التأمين الصحي الحكومي (HIO), 2=اقتصادي (Private/Economy),
     *     4=نفقة الدوله (State Fund), 6=تأمين صحي شامل (UHIA)
     *   departments: 3=زرع النخاع (BMT), 9=العمليات (O.R)
     *
     * Rules (as given):
     *   - State Fund      = fc=SF minus fc=SF submitted under O.R
     *   - SF Waiting List = fc=SF submitted under O.R
     *   - HIO Waiting List= fc=HIO submitted under O.R
     *   - HIO BMT         = fc=HIO submitted under BMT dept
     *   - HIO Out/InPatient = fc=HIO, excluding O.R and BMT depts
     *   - UHIA            = all fc=UHIA
     *   - Private Cash    = all fc=Private/Economy
     *   - Named contractors = their own specific financial_category id
     *   - Any other financial_category (not one of the above, and not a
     *     named contractor) is collectively bucketed as 'Other Contractors' —
     *     for months where the claimed sheet lists a contractor name that
     *     doesn't correspond 1:1 to a known category.
     */
    const FC = { HIO: 1, PRIVATE: 2, STATE_FUND: 4, UHIA: 6 };
    const DEPT = { BMT: 3, OR: 9 };

    // Named-contractor financial_category_id -> claimed-sheet label.
    // The 8 ids Shaya gave explicitly, plus 3 more (14, 18, 19) that follow
    // the same direct name<->category mapping and already appear as their
    // own line items in the claimed sheet (MERSAL, Medical Syndicate, Next
    // Care) — flagged here in case that assumption needs correcting.
    const CONTRACTOR_CATEGORY_IDS = {
        12: 'Ezz Steel',
        10: 'Beni Suef University',
        7: 'Seha One',
        11: 'Globemed',
        22: 'TV',
        15: 'El Gamarek',
        5: 'Enayt Misr',
        16: 'Medright',
        14: 'MERSAL',       // not in Shaya's explicit id list — same direct-mapping assumption
        18: 'Medical Syndicate', // not in Shaya's explicit id list — same direct-mapping assumption
        19: 'Next Care',    // not in Shaya's explicit id list — same direct-mapping assumption
    };

    // Classify one revenue_entries row into its claimed-sheet bucket name.
    function classifyBucket(financialCategoryId, departmentId) {
        const fc = Number(financialCategoryId);
        const dept = Number(departmentId);
        if (fc === FC.STATE_FUND) return dept === DEPT.OR ? 'SF Waiting List' : 'State Fund';
        if (fc === FC.HIO) {
            if (dept === DEPT.OR) return 'HIO Waiting List';
            if (dept === DEPT.BMT) return 'HIO BMT';
            return 'HIO Out/InPatient';
        }
        if (fc === FC.UHIA) return 'UHIA';
        if (fc === FC.PRIVATE) return 'Private Cash';
        if (CONTRACTOR_CATEGORY_IDS[fc]) return CONTRACTOR_CATEGORY_IDS[fc];
        if (!fc) return 'Unmapped'; // missing/null financial_category_id — data issue, not a real bucket
        return 'Other Contractors'; // any category not covered above
    }

    // Every real claimed-sheet bucket name, in the same order the claimed
    // sheet lists them — used for the audit-finding bucket-assignment
    // dropdown (see auditFindingsBlock) and anywhere else a fixed bucket
    // picklist is needed. Deliberately excludes 'Unmapped' (a data-quality
    // bucket, not something an audit finding should ever be assigned to).
    const ALL_BUCKET_NAMES = [
        'State Fund', 'SF Waiting List',
        'HIO Out/InPatient', 'HIO BMT', 'HIO Waiting List', 'UHIA',
        'Private Cash', ...Object.values(CONTRACTOR_CATEGORY_IDS),
        'Other Contractors',
    ];

    /* ── Accrued-category -> bucket mapping ──────────────────────────────
     * Same bucket names classifyBucket() produces, so the accrual side of
     * the identity (below) can be grouped by bucket and combined with
     * live revenue_entries and Claimed for a true end-to-end check —
     * not just Claimed-vs-Revenue in aggregate, which hides which bucket
     * an accrual movement actually belongs to.
     *
     * Mapping reasoning (matches the Excel accrued table's own grouping):
     *   BMT                    -> HIO BMT (زرع النخاع is billed under HIO)
     *   icu SF                 -> State Fund (ICU dept, not O.R -> not waiting list)
     *   inpatient SF            -> State Fund (نفقة الدوله داخلى — non-O.R state fund)
     *   Invoices on dashboard   -> State Fund (نفقة الدولة داش بورد — same payer)
     *   Private Cash            -> Private Cash
     *   Mersal                  -> MERSAL (contractor bucket)
     *   HIO Out/InPatient       -> HIO Out/InPatient
     * Any category typed in that isn't one of these (a new accrued
     * category someone starts using) falls into 'Unclassified Accrual' —
     * flagged the same way Unmapped/Other Contractors are, rather than
     * silently dropped from the bucket-level identity.
     */
    const ACCRUED_CATEGORY_TO_BUCKET = {
        'BMT': 'HIO BMT',
        'ICU SF': 'State Fund',
        'INPATIENT SF': 'State Fund',
        'INVOICES ON DASHBOARD': 'State Fund',
        'PRIVATE CASH': 'Private Cash',
        'MERSAL': 'MERSAL',
        'HIO OUT/INPATIENT': 'HIO Out/InPatient',
    };

    function classifyAccruedBucket(categoryName) {
        const key = normalizeAccruedCategory(categoryName);
        return ACCRUED_CATEGORY_TO_BUCKET[key] || 'Unclassified Accrual';
    }

    // Same per-category accrual flow as computeAccrualFlow, grouped into
    // buckets instead of read out category-by-category. Used only by the
    // end-to-end per-bucket check (computeClaimedVsLiveByBucket) — the
    // existing per-category reconciliation (validateReconciliation) is
    // untouched and still runs against the raw category list.
    async function computeBucketAccrualFlow(priorPeriodId, currentPeriodId) {
        const { perCategory } = await computeAccrualFlow(priorPeriodId, currentPeriodId);
        const byBucket = {};
        for (const c of perCategory) {
            const bucket = classifyAccruedBucket(c.category);
            if (!byBucket[bucket]) byBucket[bucket] = { newAccrual: 0, claimedFromOld: 0 };
            byBucket[bucket].newAccrual += c.newAccrual;
            byBucket[bucket].claimedFromOld += c.claimed;
        }
        return byBucket;
    }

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
        return res.data[0];
    }

    async function getLatestClosedPriorPeriod(periodMonth) {
        // Most recent CLOSED period strictly before this one — not just
        // periodMonth - 1, so a gap (a month that was never created, or
        // was skipped) doesn't silently break the carry-forward chain.
        const res = await axios.get(
            `${SUPABASE_URL}/rest/v1/monthly_revenue_periods?period_month=lt.${periodMonth}&status=eq.closed` +
            `&order=period_month.desc&limit=1&select=*`,
            { headers: headers() }
        );
        return res.data?.[0] || null;
    }

    async function ensureAccrualsCarriedForward(period) {
        // Gated on its OWN flag (accruals_carried_forward), not on "does
        // this period have any accrued rows" — that old guard tripped the
        // moment ANY single category got a row this month, permanently
        // skipping carry-forward for every OTHER category's prior balance.
        // The flag means this runs exactly once per period, covers every
        // category in that one pass, and — crucially — never runs again,
        // so deleting/zeroing a value later this period can't get silently
        // reintroduced by a later page load.
        if (period.status !== 'open') return; // don't touch closed history
        if (period.accruals_carried_forward) return;

        const prior = await getLatestClosedPriorPeriod(period.period_month);
        if (prior) await carryForwardAccruals(prior.id, period.id);

        await axios.patch(
            `${SUPABASE_URL}/rest/v1/monthly_revenue_periods?id=eq.${period.id}`,
            { accruals_carried_forward: true },
            { headers: headers() }
        );
        period.accruals_carried_forward = true; // keep the in-memory copy in sync so this call is a true no-op on the next check
    }

    async function carryForwardAccruals(fromPeriodId, toPeriodId) {
        const priorItems = normalizeAccruedRows((await axios.get(
            `${SUPABASE_URL}/rest/v1/monthly_revenue_line_items?period_id=eq.${fromPeriodId}&line_type=eq.accrued_category&select=category_name,origin_month,amount`,
            { headers: headers() }
        )).data || []);

        // Rows that already exist in the TARGET period on the natural key
        // (period_id, line_type, category_name, origin_month). Needed
        // because accruals_carried_forward defaults to false for every
        // period retroactively when that column is first added — including
        // periods that already have accrued rows in them (typed manually,
        // or carried forward under old logic before this flag existed).
        // Without this check, the very first load of one of those periods
        // tries to insert a row that's already there and 409s on
        // uq_line_items_natural. Skipping existing combos makes this safe
        // to call no matter how the flag got reset.
        const existingInTarget = normalizeAccruedRows((await axios.get(
            `${SUPABASE_URL}/rest/v1/monthly_revenue_line_items?period_id=eq.${toPeriodId}&line_type=eq.accrued_category&select=category_name,origin_month`,
            { headers: headers() }
        )).data || []);
        const existingKeys = new Set(existingInTarget.map(r => `${r.category_name}::${r.origin_month || ''}`));

        const rows = priorItems
            .filter(r => Number(r.amount) > 0) // no point carrying forward a bucket that's already fully claimed
            .filter(r => !existingKeys.has(`${r.category_name}::${r.origin_month || ''}`)) // don't re-insert what's already there
            .map(r => ({
                period_id: toPeriodId,
                line_type: 'accrued_category',
                category_name: r.category_name, // already normalized by normalizeAccruedRows
                origin_month: r.origin_month,    // already normalized by normalizeAccruedRows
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
    async function fetchAllRevenueEntries(from, to) {
        // PostgREST/Supabase caps a single response at its configured
        // max-rows (1000 by default). A full month of daily entries blows
        // past that easily, so a single unpaginated request here silently
        // truncates to whatever the server returns first — in practice
        // the earliest rows by insertion order, i.e. roughly the first
        // day or two of the month. That's why the total came back as ~2M
        // instead of ~49M. Loop with limit/offset (and an explicit order,
        // since offset pagination is only reliably stable with one) until
        // a page comes back shorter than the page size.
        const pageSize = 1000;
        const maxPages = 500; // safety cap — 500k rows/month would indicate something else is wrong
        let offset = 0;
        let all = [];
        for (let page = 0; page < maxPages; page++) {
            const res = await axios.get(
                `${SUPABASE_URL}/rest/v1/revenue_entries?select=total_value,department_id,sub_department_id,financial_category_id,financial_categories(category_name)` +
                `&revenue_date=gte.${from}&revenue_date=lte.${to}` +
                `&order=id.asc&limit=${pageSize}&offset=${offset}`,
                { headers: headers() }
            );
            const rows = res.data || [];
            all = all.concat(rows);
            if (rows.length < pageSize) break; // last page reached
            offset += pageSize;
        }
        return all;
    }

    async function computeLiveActualRevenue(periodMonth) {
        const from = periodMonth, to = monthEnd(periodMonth);
        const entries = await fetchAllRevenueEntries(from, to);
        // Cross-department rows (department_id !== sub_department_id) are the
        // tracking-only duplicate of a direct row with the SAME total_value
        // (see revenue.js _doSaveRevenueEntry, direct+cross linked pair).
        // Counting them here double-counts every cross-tracked transaction,
        // so only direct rows go into the monthly total.
        const rows = entries.filter(r => r.department_id === r.sub_department_id);
        const byBucket = {}; // built up dynamically — see classifyBucket for the fixed bucket names
        let total = 0;
        for (const r of rows) {
            const val = Number(r.total_value) || 0;
            total += val;
            const bucket = classifyBucket(r.financial_category_id, r.department_id);
            byBucket[bucket] = (byBucket[bucket] || 0) + val;
        }
        if (byBucket.Unmapped > 0) {
            console.warn(
                `[revenue-cycle-closing] ${byBucket.Unmapped.toLocaleString()} EGP fell into` +
                ` "Unmapped" for ${periodMonth} — these rows have a null/missing financial_category_id.`
            );
        }
        if (byBucket['Other Contractors'] > 0) {
            console.warn(
                `[revenue-cycle-closing] ${byBucket['Other Contractors'].toLocaleString()} EGP fell into` +
                ` "Other Contractors" for ${periodMonth} — compare this collectively against any claimed` +
                ` contractor line that doesn't match a known category (see CONTRACTOR_CATEGORY_IDS).`
            );
        }
        return { total, byBucket };
    }

    /* ── Claimed-vs-Live per-bucket comparison (end-to-end) ──────────────
     * This is the real drill-down tool: for each bucket, checks the SAME
     * identity validateMonthConsistency checks in aggregate —
     *   Revenue(bucket) = Claimed(bucket) - ClaimedFromOld(bucket) + NewAccrual(bucket)
     * — instead of naively comparing Claimed to Revenue bucket-by-bucket,
     * which would flag a bucket as "wrong" even when it's just legitimate
     * accrual movement (old accrued money getting billed this month, or
     * this month's activity not billed yet). ClaimedFromOld/NewAccrual
     * come from computeBucketAccrualFlow against the prior CLOSED period,
     * same source as the aggregate check, just grouped by bucket instead
     * of summed across all of them — so this is the actual per-bucket gap,
     * not a false positive from accrual timing.
     *
     * Both `diff` (end-to-end, accrual-adjusted — what to actually chase)
     * and `rawDiff` (naive Claimed - Revenue, for reference/debugging) are
     * returned on every row.
     */
    async function fetchClaimedBreakdown(periodMonth) {
        const res = await axios.get(
            `${SUPABASE_URL}/rest/v1/monthly_revenue_claimed_breakdown?period_month=eq.${periodMonth}` +
            `&select=bucket_name,claimed_amount`,
            { headers: headers() }
        );
        const byBucket = {};
        for (const r of (res.data || [])) {
            byBucket[r.bucket_name] = Number(r.claimed_amount) || 0;
        }
        return byBucket;
    }

    // Itemized audit findings for one month — documentation only (what
    // specifically made up that month's Audit-Recovered Amount). Never
    // fed into any calculation directly; monthly_revenue_periods.audit_recovered_amount
    // is what the reconciliation math actually reads, this is just the
    // human-readable "why" behind that number, kept in sync at load time.
    async function fetchAuditFindings(periodMonth) {
        const res = await axios.get(
            `${SUPABASE_URL}/rest/v1/monthly_revenue_audit_findings?period_month=eq.${periodMonth}` +
            `&select=*&order=id.asc`,
            { headers: headers() }
        );
        return res.data || [];
    }

    // Audit-recovered findings grouped by bucket (see monthly_revenue_audit_findings
    // .bucket_name, added by 03_audit_findings_bucket_migration.sql). A finding
    // with no bucket_name assigned yet (or one that doesn't match a known
    // bucket) falls into `unclassifiedTotal` instead of guessing — it still
    // needs to reduce the OVERALL total (so the per-bucket table's Total row
    // keeps matching the aggregate Adjusted Claimed check upstream), it's
    // just not attributed to any single bucket until someone assigns it one
    // from the UI (see rccSetAuditFindingBucket).
    function summarizeAuditFindingsByBucket(findings) {
        const byBucket = {};
        let unclassifiedTotal = 0;
        for (const f of findings) {
            const amt = Number(f.amount) || 0;
            if (f.bucket_name && ALL_BUCKET_NAMES.includes(f.bucket_name)) {
                byBucket[f.bucket_name] = (byBucket[f.bucket_name] || 0) + amt;
            } else {
                unclassifiedTotal += amt;
            }
        }
        return { byBucket, unclassifiedTotal };
    }

    async function computeClaimedVsLiveByBucket(periodMonth) {
        const period = await getPeriod(periodMonth);
        if (!period) throw new Error(`No period found for ${periodMonth} — open it first.`);

        const prior = await getLatestClosedPriorPeriod(periodMonth);
        const [claimedByBucket, live, bucketAccrual, auditFindings] = await Promise.all([
            fetchClaimedBreakdown(periodMonth),
            computeLiveActualRevenue(periodMonth),
            prior ? computeBucketAccrualFlow(prior.id, period.id) : Promise.resolve({}),
            fetchAuditFindings(periodMonth),
        ]);
        const liveByBucket = live.byBucket;
        const { byBucket: auditByBucket, unclassifiedTotal: unclassifiedAuditRecovered } =
            summarizeAuditFindingsByBucket(auditFindings);

        // Union of every bucket name seen anywhere (Claimed, live Revenue,
        // accrual movement, or a bucketed audit finding), so a bucket that's
        // silent on one side but present on another still shows up rather
        // than disappearing.
        const allBuckets = new Set([
            ...Object.keys(claimedByBucket),
            ...Object.keys(liveByBucket),
            ...Object.keys(bucketAccrual),
            ...Object.keys(auditByBucket),
        ]);
        allBuckets.delete('Unmapped'); // live-only data-quality bucket, not a claimed-sheet concept

        const rows = [...allBuckets].map(bucket => {
            const claimed = claimedByBucket[bucket] || 0;
            const revenue = liveByBucket[bucket] || 0;
            const newAccrual = bucketAccrual[bucket]?.newAccrual || 0;
            const claimedFromOld = bucketAccrual[bucket]?.claimedFromOld || 0;
            const auditRecovered = auditByBucket[bucket] || 0;
            // Same identity as before, now also netting out audit-recovered
            // claims attributed to this bucket — audit-recovered money is old
            // activity surfacing late, not this month's real billing, exactly
            // like the aggregate Adjusted Claimed calc already treats it.
            const predictedRevenue = claimed - claimedFromOld + newAccrual - auditRecovered;
            return {
                bucket, claimed, revenue, newAccrual, claimedFromOld, auditRecovered, predictedRevenue,
                diff: predictedRevenue - revenue,   // end-to-end, accrual- and audit-adjusted — the real gap
                rawDiff: claimed - revenue,          // naive, for reference only
            };
        }).sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff));

        const totalClaimed = rows.reduce((s, r) => s + r.claimed, 0);
        const totalRevenue = rows.reduce((s, r) => s + r.revenue, 0);
        // Unclassified audit-recovered amounts aren't attached to any row
        // above, but still have to come off the total or the Total row
        // would silently overstate predicted revenue by exactly that amount.
        const totalPredicted = rows.reduce((s, r) => s + r.predictedRevenue, 0) - unclassifiedAuditRecovered;
        return {
            rows, totalClaimed, totalRevenue,
            totalDiff: totalPredicted - totalRevenue,   // end-to-end total gap
            totalRawDiff: totalClaimed - totalRevenue,
            hadPrior: !!prior,
            unclassifiedAuditRecovered,
        };
    }

    /* ── Line items (accrued + manual extras) ────────────────────────── */

    async function setLineItem(periodId, lineType, categoryName, amount, originMonth) {
        categoryName = lineType === 'accrued_category' ? normalizeAccruedCategory(categoryName) : categoryName;
        if (lineType === 'accrued_category') originMonth = normalizeOriginMonth(originMonth);
        // Find-then-patch/post on the natural key (period_id, line_type,
        // category_name, origin_month). NOT a Prefer: resolution=merge-
        // duplicates upsert — the unique index in 01_migration.sql is built
        // on coalesce(origin_month, '0001-01-01'), an expression index, and
        // PostgREST's on_conflict param can only target a plain column list,
        // so that upsert would 409 on every call. This works regardless of
        // how the underlying constraint is expressed.
        const existing = await axios.get(
            `${SUPABASE_URL}/rest/v1/monthly_revenue_line_items?period_id=eq.${periodId}&line_type=eq.${lineType}` +
            `&select=id,category_name,origin_month`,
            { headers: headers() }
        );
        const matches = (existing.data || []).filter(r =>
            (lineType === 'accrued_category' ? normalizeAccruedCategory(r.category_name) === categoryName : r.category_name === categoryName) &&
            (lineType === 'accrued_category' ? normalizeOriginMonth(r.origin_month) : r.origin_month || null) === (originMonth || null)
        );

        // A zero balance means the origin-month bucket no longer exists.
        // Delete it rather than leaving a visible zero row behind.
        if (Number(amount) === 0) {
            for (const row of matches) {
                await axios.delete(
                    `${SUPABASE_URL}/rest/v1/monthly_revenue_line_items?id=eq.${row.id}`,
                    { headers: headers() }
                );
            }
        } else if (matches.length) {
            const keeper = matches[0];
            for (const duplicate of matches.slice(1)) {
                await axios.delete(
                    `${SUPABASE_URL}/rest/v1/monthly_revenue_line_items?id=eq.${duplicate.id}`,
                    { headers: headers() }
                );
            }
            await axios.patch(
                `${SUPABASE_URL}/rest/v1/monthly_revenue_line_items?id=eq.${keeper.id}`,
                { category_name: categoryName, amount },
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


    // One-time data repair. For each (period, type, canonical category,
    // origin month), keep one row, sum duplicate balances, and delete extras.
    // It is intentionally explicit/user-triggered rather than silently running
    // during page load.
    async function normalizeAccruedCategoryData() {
        const res = await axios.get(
            `${SUPABASE_URL}/rest/v1/monthly_revenue_line_items?line_type=eq.accrued_category&select=*`,
            { headers: headers() }
        );
        const groups = new Map();
        for (const row of (res.data || [])) {
            const key = [row.period_id, normalizeAccruedCategory(row.category_name), row.origin_month || '0001-01-01'].join('|');
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push(row);
        }
        let changed = 0, removed = 0;
        for (const rows of groups.values()) {
            const canonical = normalizeAccruedCategory(rows[0].category_name);
            const keeper = rows[0];
            const total = rows.reduce((sum, r) => sum + (Number(r.amount) || 0), 0);
            for (const duplicate of rows.slice(1)) {
                await axios.delete(`${SUPABASE_URL}/rest/v1/monthly_revenue_line_items?id=eq.${duplicate.id}`, { headers: headers() });
                removed++;
            }
            await axios.patch(`${SUPABASE_URL}/rest/v1/monthly_revenue_line_items?id=eq.${keeper.id}`,
                { category_name: canonical, amount: total }, { headers: headers() });
            changed += (keeper.category_name !== canonical || rows.length > 1) ? 1 : 0;
        }
        await loadAccruedCategories();
        return { changed, removed };
    }

    async function getPeriodById(id) {
        const res = await axios.get(
            `${SUPABASE_URL}/rest/v1/monthly_revenue_periods?id=eq.${id}&select=*`,
            { headers: headers() }
        );
        return res.data?.[0] || null;
    }

    /* ── Audit-recovered claims ───────────────────────────────────────────
     * A month's Claimed figure can include money for services that were
     * originally dropped from billing (missed at the time) and only got
     * submitted once an audit caught them, in some later month. That part
     * isn't this month's real billing activity — it's old work surfacing
     * late — so it's tracked separately and subtracted out before anything
     * downstream (month-consistency check, Month Total, closure report)
     * treats Claimed as "what this month actually billed."
     * adjustedClaimed(period) = billed_total - audit_recovered_amount,
     * floored at the raw claimed value never going negative from a bad
     * entry (an audit amount larger than Claimed is a data-entry error,
     * not something to silently clip — callers should surface that as a
     * warning rather than hide it).
     */
    async function setAuditRecovery(periodId, amount, note) {
        await axios.patch(
            `${SUPABASE_URL}/rest/v1/monthly_revenue_periods?id=eq.${periodId}`,
            { audit_recovered_amount: amount, audit_recovered_note: note || null },
            { headers: headers() }
        );
    }

    // Assigns (or clears, if bucketName is '') which claimed-sheet bucket one
    // audit finding belongs to, so computeClaimedVsLiveByBucket can subtract
    // it from that bucket's Predicted Revenue instead of leaving it
    // unclassified. See ALL_BUCKET_NAMES for the valid values.
    async function setAuditFindingBucket(findingId, bucketName) {
        await axios.patch(
            `${SUPABASE_URL}/rest/v1/monthly_revenue_audit_findings?id=eq.${findingId}`,
            { bucket_name: bucketName || null },
            { headers: headers() }
        );
    }

    // Full CRUD on individual findings — the breakdown was originally
    // load-once/documentation-only (values could only be changed in bulk via
    // the single Audit-Recovered Amount field), which meant there was no way
    // to fix a wrong item, remove one that shouldn't count, or add a new one
    // discovered later without going around the app entirely. These make
    // each row (label, amount, note) editable in place and deletable, and
    // let a new blank row be added for the current period.
    async function updateAuditFinding(findingId, fields) {
        await axios.patch(
            `${SUPABASE_URL}/rest/v1/monthly_revenue_audit_findings?id=eq.${findingId}`,
            fields,
            { headers: headers() }
        );
    }

    async function deleteAuditFinding(findingId) {
        await axios.delete(
            `${SUPABASE_URL}/rest/v1/monthly_revenue_audit_findings?id=eq.${findingId}`,
            { headers: headers() }
        );
    }

    async function createAuditFinding(periodMonth, fields) {
        const res = await axios.post(
            `${SUPABASE_URL}/rest/v1/monthly_revenue_audit_findings`,
            { period_month: periodMonth, label: 'New finding', amount: 0, note: null, bucket_name: null, ...fields },
            { headers: { ...headers(), Prefer: 'return=representation' } }
        );
        return (res.data && res.data[0]) || null;
    }

    function getAdjustedClaimed(period) {
        const claimed = Number(period.billed_total) || 0;
        const audit = Number(period.audit_recovered_amount) || 0;
        return claimed - audit;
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
        return normalizeAccruedRows(res.data || []);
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

    /* ── Per-category totals (current period, live) ─────────────────────
     * Sum of every origin-month bucket a category holds WITHIN one period
     * — i.e. that category's total outstanding accrued balance as of this
     * period, regardless of which month each slice of it originated in.
     * Called fresh off whatever getLineItems() just returned, so it's
     * automatically correct the moment renderPeriodBody() re-renders after
     * any save/edit — there's no separate cache to keep in sync.
     */
    function computeCategoryTotals(items) {
        const accrued = items.filter(r => r.line_type === 'accrued_category');
        const totals = {};
        for (const r of accrued) {
            totals[r.category_name] = (totals[r.category_name] || 0) + (Number(r.amount) || 0);
        }
        return totals; // { categoryName: totalAmount }
    }

    /* ── Cross-month category history ────────────────────────────────────
     * Walks every existing period up to (and including) `uptoPeriodId`, in
     * chronological order, and for one category builds a month-by-month
     * timeline: that category's total balance in each period, how much of
     * it was newly accrued that month, how much got claimed out of older
     * months, the net change vs. the prior month, and whether the
     * prior->current step reconciles (reuses the same identity as
     * validateReconciliation, just scoped to one category and surfaced
     * per-month instead of only as a pass/fail).
     * Only periods that actually exist are included — a month that was
     * never opened simply doesn't appear, same as everywhere else in this
     * module (see getLatestClosedPriorPeriod's comment on gaps).
     */
    async function computeCategoryHistory(categoryName, uptoPeriodId) {
        const target = await getPeriodById(uptoPeriodId);
        if (!target) return [];

        const periodsRes = await axios.get(
            `${SUPABASE_URL}/rest/v1/monthly_revenue_periods?period_month=lte.${target.period_month}` +
            `&select=id,period_month,status&order=period_month.asc`,
            { headers: headers() }
        );
        const periods = periodsRes.data || [];
        if (!periods.length) return [];

        const itemsByPeriod = {};
        await Promise.all(periods.map(async p => {
            itemsByPeriod[p.id] = await getLineItems(p.id);
        }));

        const timeline = [];
        let prevTotal = null;
        for (let i = 0; i < periods.length; i++) {
            const p = periods[i];
            const totals = computeCategoryTotals(itemsByPeriod[p.id]);
            const currentTotal = totals[categoryName] || 0;
            const newAccrual = (itemsByPeriod[p.id] || [])
                .filter(r => r.line_type === 'accrued_category' && r.category_name === categoryName && r.origin_month === p.period_month)
                .reduce((s, r) => s + (Number(r.amount) || 0), 0);

            let claimedFromOld = null, discrepancy = null, flagged = false;
            if (i > 0) {
                const prior = periods[i - 1];
                const { perCategory, mismatches } = await computeAccrualFlow(prior.id, p.id);
                const catFlow = perCategory.find(c => c.category === categoryName);
                claimedFromOld = catFlow ? catFlow.claimed : 0;
                const predicted = (catFlow ? catFlow.priorTotal : prevTotal || 0) + newAccrual - (claimedFromOld || 0);
                discrepancy = currentTotal - predicted;
                flagged = mismatches.some(m => m.startsWith(categoryName + ' ') || m.startsWith(categoryName + ':'));
            }

            timeline.push({
                periodMonth: p.period_month,
                status: p.status,
                total: currentTotal,
                newAccrual,
                claimedFromOld,
                delta: prevTotal == null ? null : currentTotal - prevTotal,
                discrepancy,
                flagged,
            });
            prevTotal = currentTotal;
        }
        return timeline;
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

        // Audit-recovered claims (old dropped services, billed this month)
        // are pulled out of Claimed before this identity runs — they are
        // not this month's real billing activity, they're old activity
        // surfacing late. See setAuditRecovery()/getAdjustedClaimed().
        const claimed = Number(period.billed_total) || 0;
        const auditRecovered = Number(period.audit_recovered_amount) || 0;
        const adjustedClaimed = getAdjustedClaimed(period);
        const actualRevenue = Number(period.actual_revenue_total) || 0;
        const predicted = adjustedClaimed - totalClaimedFromOld + totalNewAccrual;
        const diff = predicted - actualRevenue;
        const ok = Math.abs(diff) <= 1;
        const auditWarning = auditRecovered > claimed
            ? ` — WARNING: audit-recovered amount (${auditRecovered.toLocaleString()}) exceeds Claimed (${claimed.toLocaleString()}); check that entry.`
            : '';

        return {
            ok, claimed, auditRecovered, adjustedClaimed, totalClaimedFromOld, totalNewAccrual, actualRevenue, predicted, diff, hadPrior,
            message: (ok
                ? 'Adjusted Claimed - claimed-from-old-accruals + new-accrual matches the entered actual revenue.'
                : `Adjusted Claimed ${adjustedClaimed.toLocaleString()} (Claimed ${claimed.toLocaleString()} - Audit Recovered ${auditRecovered.toLocaleString()})` +
                  ` - claimed-from-old ${totalClaimedFromOld.toLocaleString()} + new accrual ${totalNewAccrual.toLocaleString()}` +
                  ` = ${predicted.toLocaleString()}, but actual revenue entered is ${actualRevenue.toLocaleString()} (diff ${diff.toFixed(2)})` +
                  (hadPrior ? '' : ' — NOTE: no closed prior period found, so claimed-from-old-accruals is assumed 0; this result may be understated.')
              ) + auditWarning,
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

        // Validation no longer blocks the close — it closes either way, and
        // whatever it found gets frozen onto the period row as a warning
        // for the closed-periods report, instead of forcing a fix before
        // month-end can happen.
        const mismatches = [];
        const auditAmt = Number(period.audit_recovered_amount) || 0;
        const claimedAmt = Number(period.billed_total) || 0;
        if (auditAmt > claimedAmt) {
            mismatches.push(`Audit-recovered amount (${auditAmt.toLocaleString()}) exceeds Claimed (${claimedAmt.toLocaleString()}) — check that entry.`);
        }
        if (!skipValidation) {
            const priorMonth = addMonths(period.period_month, -1);
            const prior = await getPeriod(priorMonth);
            if (prior && prior.status === 'closed') {
                const { ok, mismatches: m } = await validateReconciliation(prior.id, periodId);
                if (!ok) mismatches.push(...m);
            }
            const consistency = await validateMonthConsistency(periodId);
            if (consistency && !consistency.ok) {
                mismatches.push(consistency.message);
            }
        }

        await axios.patch(
            `${SUPABASE_URL}/rest/v1/monthly_revenue_periods?id=eq.${periodId}`,
            {
                status: 'closed',
                closed_at: new Date().toISOString(),
                closed_by: window.getCurrentUserId ? window.getCurrentUserId() : null,
                closed_with_warnings: mismatches.length > 0,
                close_warnings: mismatches.length > 0 ? mismatches : null,
            },
            { headers: headers() }
        );
        return { closed: true, mismatches };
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
            `${SUPABASE_URL}/rest/v1/monthly_revenue_periods?id=eq.${periodId}&select=billed_total,actual_revenue_total,period_month,audit_recovered_amount,audit_recovered_note`,
            { headers: headers() }
        ).then(r => r.data[0]);
        const newAccrual = newAccrualOnly(period.period_month);
        const categoryTotals = computeCategoryTotals(items);
        // "Grand Total" is Revenue + manual extras, NOT Claimed + manual
        // extras — Claimed already double-counts whatever portion of it
        // came from old accrued buckets (see validateMonthConsistency),
        // so it isn't a safe thing to add manual extras onto. Revenue is
        // the one number that's actually meant to represent "everything
        // billable that happened this month."
        return {
            claimed: Number(period.billed_total) || 0,
            auditRecovered: Number(period.audit_recovered_amount) || 0,
            auditNote: period.audit_recovered_note || '',
            adjustedClaimed: getAdjustedClaimed(period),
            actualRevenue: Number(period.actual_revenue_total) || 0,
            newAccrual,
            manualExtra,
            categoryTotals,
            combinedTotal: (Number(period.actual_revenue_total) || 0) + manualExtra,
        };
    }

    global.RevenueCycleClosing = {
        openPeriod, getPeriod, carryForwardAccruals, ensureAccrualsCarriedForward, getLatestClosedPriorPeriod,
        computeLiveActualRevenue, computeClaimedVsLiveByBucket,
        setAccruedCategory, setManualExtra, setBilledTotal, getLineItems,
        setAuditRecovery, setAuditFindingBucket, updateAuditFinding, deleteAuditFinding, createAuditFinding, getAdjustedClaimed, computeCategoryTotals, computeCategoryHistory, normalizeAccruedCategoryData,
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

    // Severity styling for one reconciliation row, scaled to the bucket's
    // own Claimed size (a 20k diff means something very different on a
    // 30M State Fund bucket vs. a 3k Medright bucket) rather than a flat
    // EGP threshold that would flag every small contractor as "critical".
    function diffSeverity(diff, claimed) {
        const scale = Math.abs(claimed) > 1000 ? Math.abs(claimed) : Math.max(Math.abs(diff), 1);
        const pct = Math.abs(diff) / scale;
        if (pct < 0.02) return { pill: 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200', bar: 'bg-emerald-400', row: '' };
        if (pct < 0.10) return { pill: 'bg-amber-50 text-amber-700 ring-1 ring-amber-200', bar: 'bg-amber-400', row: '' };
        return { pill: 'bg-red-50 text-red-700 ring-1 ring-red-200', bar: 'bg-red-500', row: 'bg-red-50/40' };
    }

    /* ── Bucket reconciliation table (renders computeClaimedVsLiveByBucket's
     * output as an actual comparison table, not a toast/alert) ─────────
     * Pure render function — takes the already-computed result, no fetch,
     * so it's safe to call from a cache when re-opening the same period. */
    function renderBucketReconciliationHTML(result) {
        const { rows, totalClaimed, totalRevenue, totalDiff, hadPrior, unclassifiedAuditRecovered } = result;
        if (!rows.length) {
            return `<div class="bg-gray-50 border border-gray-200 rounded-lg p-4 text-sm text-gray-500">
                No Claimed breakdown loaded for this month yet — load <code>monthly_revenue_claimed_breakdown</code> for this period first.
            </div>`;
        }
        const maxAbsDiff = Math.max(...rows.map(r => Math.abs(r.diff)), 1);
        const priorWarning = !hadPrior ? `
            <div class="flex items-start gap-2 bg-amber-50 border border-amber-200 rounded-lg p-3 mb-3 text-xs text-amber-800">
                <i class="ri-error-warning-line mt-0.5"></i>
                <div>No closed prior period found — accrual movement (old accrual claimed / new accrual) is assumed 0 for every bucket below, so these diffs may be understated.</div>
            </div>` : '';
        const unclassifiedAuditWarning = unclassifiedAuditRecovered > 0 ? `
            <div class="flex items-start gap-2 bg-amber-50 border border-amber-200 rounded-lg p-3 mb-3 text-xs text-amber-800">
                <i class="ri-error-warning-line mt-0.5"></i>
                <div>${formatMoney(unclassifiedAuditRecovered)} of this month's audit-recovered findings ${!hadPrior ? 'also ' : ''}${unclassifiedAuditRecovered ? "aren't" : "isn't"} assigned to a bucket yet — it's subtracted from the Total row below so the numbers still add up, but doesn't reduce any single bucket's Predicted Revenue. Assign a bucket to each finding in the Audit Findings Breakdown above to localize it.</div>
            </div>` : '';

        const bodyRows = rows.map(r => {
            const sev = diffSeverity(r.diff, r.claimed);
            const accrualParts = [];
            if (r.newAccrual || r.claimedFromOld) accrualParts.push(`&minus;${formatMoney(r.claimedFromOld)} old &nbsp;+${formatMoney(r.newAccrual)} new`);
            if (r.auditRecovered) accrualParts.push(`&minus;${formatMoney(r.auditRecovered)} audit`);
            const accrualNote = accrualParts.length
                ? `<div class="text-[11px] text-gray-400 mt-0.5 whitespace-nowrap">${accrualParts.join(' &nbsp;')}</div>`
                : '';
            const flag = r.bucket === 'Unclassified Accrual'
                ? ` <span class="text-amber-500" title="Accrued category with no bucket mapping">⚠</span>`
                : (r.bucket === 'Other Contractors' ? ` <span class="text-gray-400 text-xs" title="Collective catch-all bucket">(catch-all)</span>` : '');
            const barPct = Math.min(100, (Math.abs(r.diff) / maxAbsDiff) * 100);
            return `
                <tr class="${sev.row} hover:bg-gray-50 transition-colors">
                    <td class="py-2.5 px-3 text-sm font-medium text-gray-800 whitespace-nowrap">${r.bucket}${flag}</td>
                    <td class="py-2.5 px-3 text-sm text-right tabular-nums text-gray-700">${formatMoney(r.claimed)}${accrualNote}</td>
                    <td class="py-2.5 px-3 text-sm text-right tabular-nums text-gray-700">${formatMoney(r.predictedRevenue)}</td>
                    <td class="py-2.5 px-3 text-sm text-right tabular-nums text-gray-700">${formatMoney(r.revenue)}</td>
                    <td class="py-2.5 px-3 text-right">
                        <div class="inline-flex flex-col items-end gap-1">
                            <span class="px-2 py-0.5 rounded-full text-xs font-semibold tabular-nums whitespace-nowrap ${sev.pill}">${r.diff >= 0 ? '+' : ''}${formatMoney(r.diff)}</span>
                            <span class="h-1 w-20 bg-gray-100 rounded-full overflow-hidden"><span class="block h-full ${sev.bar}" style="width:${barPct}%"></span></span>
                        </div>
                    </td>
                </tr>`;
        }).join('');

        const totalSev = diffSeverity(totalDiff, totalClaimed);
        return `
            ${priorWarning}
            ${unclassifiedAuditWarning}
            <div class="border border-gray-200 rounded-xl overflow-hidden">
                <div class="overflow-x-auto">
                    <table class="w-full border-collapse">
                        <thead>
                            <tr class="bg-gray-50 border-b border-gray-200">
                                <th class="py-2.5 px-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wide">Bucket</th>
                                <th class="py-2.5 px-3 text-right text-xs font-semibold text-gray-500 uppercase tracking-wide">Claimed</th>
                                <th class="py-2.5 px-3 text-right text-xs font-semibold text-gray-500 uppercase tracking-wide">Predicted Revenue</th>
                                <th class="py-2.5 px-3 text-right text-xs font-semibold text-gray-500 uppercase tracking-wide">Actual Revenue</th>
                                <th class="py-2.5 px-3 text-right text-xs font-semibold text-gray-500 uppercase tracking-wide">Diff</th>
                            </tr>
                        </thead>
                        <tbody class="divide-y divide-gray-100">
                            ${bodyRows}
                        </tbody>
                        <tfoot>
                            <tr class="bg-indigo-50/70 border-t-2 border-indigo-100 font-semibold">
                                <td class="py-3 px-3 text-sm text-indigo-900">Total</td>
                                <td class="py-3 px-3 text-sm text-right tabular-nums text-indigo-900">${formatMoney(totalClaimed)}</td>
                                <td class="py-3 px-3 text-sm text-right tabular-nums text-indigo-900">${formatMoney(rows.reduce((s, r) => s + r.predictedRevenue, 0))}</td>
                                <td class="py-3 px-3 text-sm text-right tabular-nums text-indigo-900">${formatMoney(totalRevenue)}</td>
                                <td class="py-3 px-3 text-right">
                                    <span class="px-2 py-0.5 rounded-full text-xs font-bold tabular-nums whitespace-nowrap ${totalSev.pill}">${totalDiff >= 0 ? '+' : ''}${formatMoney(totalDiff)}</span>
                                </td>
                            </tr>
                        </tfoot>
                    </table>
                </div>
            </div>
            <div class="flex flex-wrap items-center gap-4 mt-2 text-[11px] text-gray-400">
                <span><span class="inline-block w-2 h-2 rounded-full bg-emerald-400 mr-1"></span>&lt;2% of bucket</span>
                <span><span class="inline-block w-2 h-2 rounded-full bg-amber-400 mr-1"></span>2&ndash;10%</span>
                <span><span class="inline-block w-2 h-2 rounded-full bg-red-500 mr-1"></span>&gt;10% &mdash; investigate first</span>
                <span class="ml-auto">Sorted by largest discrepancy first &middot; "Predicted Revenue" = Claimed &minus; old accrual claimed + new accrual &minus; bucketed audit recovered</span>
            </div>`;
    }

    /* ── Live-revenue preview table (replaces the old alert()/showToast()
     * message-string version) ────────────────────────────────────────────
     * Same "real table, not a toast" treatment as renderBucketReconciliationHTML,
     * scaled down for a simpler view: just this month's live actual revenue,
     * ordered and split by bucket the same way the claimed sheet lists them,
     * with a share-of-total bar per row so the biggest buckets are visually
     * obvious at a glance. Pure render function — takes the already-computed
     * { total, byBucket }, no fetch, so it's cheap to re-render on toggle. */
    function renderLiveRevenuePreviewHTML(total, byBucket) {
        // Ordered the same way the claimed sheet lists them, so this reads
        // side-by-side against that sheet. 'Unmapped' goes last — it's a
        // live-only data-quality bucket, not a claimed-sheet concept, but
        // still worth surfacing here if it's non-zero.
        const order = [...ALL_BUCKET_NAMES, 'Unmapped'];
        const rows = order
            .map(name => ({ name, amount: byBucket[name] || 0 }))
            .filter(r => r.amount);
        if (!rows.length) {
            return `<div class="bg-gray-50 border border-gray-200 rounded-lg p-4 text-sm text-gray-500">No live revenue entries found for this month yet.</div>`;
        }
        const maxAmount = Math.max(...rows.map(r => r.amount), 1);
        const bodyRows = rows.map(r => {
            const pct = Math.min(100, (r.amount / maxAmount) * 100);
            const isDataQuality = r.name === 'Unmapped' || r.name === 'Other Contractors';
            return `
                <tr class="hover:bg-gray-50 transition-colors">
                    <td class="py-2 px-3 text-sm font-medium text-gray-800 whitespace-nowrap">
                        ${r.name}
                        ${r.name === 'Unmapped' ? ` <span class="text-amber-500" title="Missing financial_category_id — a data-entry issue, not a real bucket">⚠</span>` : ''}
                    </td>
                    <td class="py-2 px-3 w-1/2">
                        <span class="block h-1.5 rounded-full overflow-hidden bg-gray-100"><span class="block h-full ${isDataQuality ? 'bg-amber-300' : 'bg-emerald-400'} rounded-full" style="width:${pct}%"></span></span>
                    </td>
                    <td class="py-2 px-3 text-sm text-right tabular-nums text-gray-700 whitespace-nowrap">${formatMoney(r.amount)}</td>
                </tr>`;
        }).join('');

        return `
            <div class="border border-gray-200 rounded-xl overflow-hidden">
                <div class="overflow-x-auto">
                    <table class="w-full border-collapse">
                        <thead>
                            <tr class="bg-gray-50 border-b border-gray-200">
                                <th class="py-2 px-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wide">Bucket</th>
                                <th class="py-2 px-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wide">Share</th>
                                <th class="py-2 px-3 text-right text-xs font-semibold text-gray-500 uppercase tracking-wide">Live Revenue</th>
                            </tr>
                        </thead>
                        <tbody class="divide-y divide-gray-100">${bodyRows}</tbody>
                        <tfoot>
                            <tr class="bg-emerald-50/70 border-t-2 border-emerald-100 font-semibold">
                                <td class="py-2.5 px-3 text-sm text-emerald-900">Total</td>
                                <td></td>
                                <td class="py-2.5 px-3 text-sm text-right tabular-nums text-emerald-900">${formatMoney(total)}</td>
                            </tr>
                        </tfoot>
                    </table>
                </div>
            </div>
            <p class="text-[11px] text-gray-400 mt-2">Not saved yet — this is a live preview; it's saved automatically when the period is closed.</p>`;
    }

    async function loadAccruedCategories() {
        try {
            // Pull whatever category names are already in use across every
            // period, not just this one — so a category typed once (via the
            // "+ Add new category" flow below) is available for every month
            // from then on, not just the month it was first entered in.
            const res = await axios.get(
                `${SUPABASE_URL}/rest/v1/monthly_revenue_line_items?line_type=eq.accrued_category&select=category_name`,
                { headers: headers() }
            );
            const seen = new Set((res.data || []).map(r => normalizeAccruedCategory(r.category_name)).filter(Boolean));
            DEFAULT_ACCRUED_CATEGORIES.forEach(c => seen.add(normalizeAccruedCategory(c)));
            _accruedCategories = [...seen].sort((a, b) => a.localeCompare(b));
        } catch (e) {
            console.warn('[revenue-cycle-closing] failed to load accrued categories', e);
            _accruedCategories = [...DEFAULT_ACCRUED_CATEGORIES];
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
                    <button onclick="window.rccShowClosureReport()" class="bg-gray-100 text-gray-700 px-4 py-2 rounded-lg">
                        <i class="ri-file-list-3-line"></i> Closure Report (All Months)
                    </button>
                    <button onclick="window.rccNormalizeCategories()" class="bg-amber-100 text-amber-800 px-4 py-2 rounded-lg"><i class="ri-magic-line"></i> Merge Case-Duplicate Categories</button>
                    <span id="rccPeriodStatusBadge"></span>
                </div>
                <p class="text-xs text-gray-500 mt-2">
                    Periods up to February 2026 are fully manual (migrated from the old file). From March 2026 onward,
                    billed revenue is calculated automatically from daily revenue entries, while accrued revenue and
                    manual extras (Satellite Daycare / Cash On Hand) must still be entered manually each month.
                </p>
            </div>
            <div id="rccClosureReport"></div>
            <div id="rccPeriodBody">
                <div class="bg-white rounded-xl shadow p-6 text-center text-gray-400 py-8">Select a month and click "Open / Load Period"</div>
            </div>
        `;
        mainContainer.appendChild(section);
        console.log('✅ Revenue cycle closing section created');
        return true;
    }


    function monthLabel(originMonth) {
        // "2026-06-01" -> "Jun 2026", for a friendlier field label than the raw ISO month.
        const d = new Date(originMonth + 'T00:00:00');
        return isNaN(d) ? originMonth : d.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
    }

    function buildAccrualCategoryCards(items, priorItems, period, isClosed) {
        const current = normalizeAccruedRows(items).filter(r => r.line_type === 'accrued_category');
        const prior = normalizeAccruedRows(priorItems || []).filter(r => r.line_type === 'accrued_category');
        const categories = [...new Set([...prior, ...current].map(r => normalizeAccruedCategory(r.category_name)))].sort();
        const value = (rows, cat, origin) => rows.filter(r => normalizeAccruedCategory(r.category_name) === cat && (r.origin_month || null) === (origin || null)).reduce((n, r) => n + (Number(r.amount) || 0), 0);
        if (!categories.length) return '<div class="p-6 text-center text-gray-400 border border-dashed rounded-xl">No accrued categories yet. Add the first one below.</div>';
        return `<div class="grid md:grid-cols-2 xl:grid-cols-3 gap-4">${categories.map(cat => {
            // Source of truth is `current` only. Every nonzero prior balance
            // was already copied into `current` once, the first time this
            // period was opened (see ensureAccrualsCarriedForward) — so a
            // month missing here means it was genuinely never accrued or
            // was deliberately cleared this period, not "ask `prior` instead".
            const origins = [...new Set(current
                .filter(r => normalizeAccruedCategory(r.category_name) === cat)
                .map(r => r.origin_month)
                .filter(Boolean))].sort();
            const currentOrigin = period.period_month;
            if (!origins.includes(currentOrigin)) origins.push(currentOrigin);
            const priorTotal = origins.reduce((n, o) => n + value(prior, cat, o), 0);
            const currentTotal = origins.reduce((n, o) => n + value(current, cat, o), 0);
            const delta = currentTotal - priorTotal;
            const fields = origins.map(origin => {
                const row = current.find(r => normalizeAccruedCategory(r.category_name) === cat && (r.origin_month || null) === origin);
                const inputValue = row ? row.amount : '';
                const badge = origin === currentOrigin
                    ? '<span class="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-600">This month</span>'
                    : row?.entry_source === 'auto'
                        ? '<span class="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-gray-100 text-gray-500">Carried</span>'
                        : row
                            ? '<span class="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-50 text-amber-600">Edited</span>'
                            : '<span class="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-gray-100 text-gray-400">Cleared</span>';
                return `
                    <div class="flex items-center gap-2 mb-2">
                        <label class="text-xs text-gray-600 w-16 shrink-0">${monthLabel(origin)}</label>
                        ${badge}
                        <input ${isClosed ? 'disabled' : ''} type="number" step="0.01" data-rcc-accrual="1" data-category="${cat}" data-origin="${origin}"
                               value="${inputValue}" placeholder="0"
                               class="flex-1 min-w-0 p-2 border rounded-lg text-sm focus:ring-2 focus:ring-indigo-200 focus:border-indigo-400 outline-none transition">
                        ${!isClosed ? `<button type="button" title="Clear — zero this month out, then Save to remove it" onclick="this.previousElementSibling.value=0" class="text-gray-300 hover:text-red-500 transition px-1"><i class="ri-close-circle-line"></i></button>` : ''}
                    </div>`;
            }).join('');
            return `
                <article class="border rounded-xl p-4 bg-white shadow-sm hover:shadow-md transition">
                    <div class="flex justify-between items-start mb-3">
                        <div>
                            <h4 class="font-bold text-indigo-900">${cat}</h4>
                            <p class="text-xs text-gray-500">Prior balance: <b>${formatMoney(priorTotal)}</b></p>
                        </div>
                        <span class="text-xs px-2 py-1 rounded-full font-medium ${currentTotal > priorTotal ? 'bg-red-50 text-red-700' : currentTotal < priorTotal ? 'bg-emerald-50 text-emerald-700' : 'bg-gray-50 text-gray-500'}">
                            ${formatMoney(currentTotal)}
                        </span>
                    </div>
                    ${fields}
                    <div class="text-xs text-gray-500 mt-2 pt-2 border-t">Change vs. prior: <b class="${delta > 0 ? 'text-red-600' : delta < 0 ? 'text-emerald-600' : 'text-gray-500'}">${delta > 0 ? '+' : ''}${formatMoney(delta)}</b></div>
                </article>`;
        }).join('')}</div>`;
    }

    async function getPriorItems(period) {
        const prior = await getLatestClosedPriorPeriod(period.period_month);
        return prior ? getLineItems(prior.id) : [];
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
                ? (period.closed_with_warnings
                    ? `<span class="text-amber-700 bg-amber-50 px-3 py-1 rounded-lg text-sm"><i class="ri-error-warning-line"></i> Closed with warnings</span>`
                    : `<span class="text-emerald-600 bg-emerald-50 px-3 py-1 rounded-lg text-sm"><i class="ri-lock-line"></i> Closed</span>`)
                : `<span class="text-amber-600 bg-amber-50 px-3 py-1 rounded-lg text-sm"><i class="ri-lock-unlock-line"></i> Open (${isLive ? 'Auto' : 'Manual'})</span>`;
        }

        const closeWarningsBanner = (isClosed && period.closed_with_warnings && Array.isArray(period.close_warnings) && period.close_warnings.length)
            ? `<div class="bg-amber-50 border border-amber-200 rounded-lg p-3 mb-4 text-sm text-amber-800">
                 <div class="font-semibold mb-1"><i class="ri-error-warning-fill"></i> This month was closed with ${period.close_warnings.length} unresolved warning(s) (frozen at close time):</div>
                 <ul class="list-disc pr-5 space-y-0.5">${period.close_warnings.map(m => `<li>${m}</li>`).join('')}</ul>
               </div>`
            : '';

        const [items, monthTotal, priorItems, auditFindings] = await Promise.all([
            getLineItems(period.id), getMonthTotal(period.id), getPriorItems(period), fetchAuditFindings(period.period_month),
        ]);
        const accrued = items.filter(r => r.line_type === 'accrued_category');
        const manualExtras = items.filter(r => r.line_type === 'manual_extra');
        const disabledAttr = isClosed ? 'disabled' : '';

        const adjustedClaimedNow = getAdjustedClaimed(period);
        const auditAmount = Number(period.audit_recovered_amount) || 0;

        // Itemized audit findings — documentation only, doesn't feed any
        // calculation directly (audit_recovered_amount above is what the
        // math reads), but flags loudly if the two have drifted apart
        // (e.g. someone edited the amount by hand after the breakdown
        // was loaded), so numbers don't quietly go out of sync between months.
        const auditFindingsTotal = auditFindings.reduce((s, f) => s + (Number(f.amount) || 0), 0);
        const auditFindingsMismatch = auditFindings.length > 0 && Math.abs(auditFindingsTotal - auditAmount) > 1;
        const auditFindingsRowsHTML = auditFindings.map(f => `
            <tr>
                <td class="p-2 align-top">
                    <input type="text" ${disabledAttr} value="${(f.label || '').replace(/"/g, '&quot;')}"
                           onblur="window.rccUpdateAuditFinding(${f.id}, 'label', this.value)"
                           class="w-full text-xs border-b border-transparent hover:border-gray-300 focus:border-amber-400 focus:outline-none bg-transparent text-gray-700 py-0.5">
                    <input type="text" ${disabledAttr} value="${(f.note || '').replace(/"/g, '&quot;')}" placeholder="note (optional)"
                           onblur="window.rccUpdateAuditFinding(${f.id}, 'note', this.value)"
                           class="w-full text-[11px] border-b border-transparent hover:border-gray-300 focus:border-amber-400 focus:outline-none bg-transparent text-gray-400 py-0.5 mt-0.5">
                </td>
                <td class="p-2 text-right align-top">
                    <input type="number" ${disabledAttr} value="${f.amount}"
                           onblur="window.rccUpdateAuditFinding(${f.id}, 'amount', this.value)"
                           class="w-28 text-right text-xs font-medium text-gray-800 tabular-nums border-b border-transparent hover:border-gray-300 focus:border-amber-400 focus:outline-none bg-transparent py-0.5">
                </td>
                <td class="p-2 text-right align-top">
                    <select ${disabledAttr} onchange="window.rccSetAuditFindingBucket(${f.id}, this.value)"
                            class="text-xs border rounded px-1.5 py-1 ${f.bucket_name ? 'text-gray-700' : 'text-amber-600 border-amber-300'}">
                        <option value="" ${!f.bucket_name ? 'selected' : ''}>— unassigned —</option>
                        ${ALL_BUCKET_NAMES.map(b => `<option value="${b}" ${f.bucket_name === b ? 'selected' : ''}>${b}</option>`).join('')}
                    </select>
                </td>
                <td class="p-2 align-top text-center">
                    ${!isClosed ? `<button onclick="window.rccDeleteAuditFinding(${f.id})" title="Remove this finding" class="text-gray-300 hover:text-red-500 transition"><i class="ri-delete-bin-line"></i></button>` : ''}
                </td>
            </tr>`).join('');

        const auditFindingsBlock = `
            <details class="mt-3 text-xs group" ${auditFindings.length ? 'open' : ''}>
                <summary class="cursor-pointer text-amber-800 font-medium select-none list-none flex items-center gap-1">
                    <i class="ri-arrow-right-s-line group-open:rotate-90 transition-transform"></i>
                    <i class="ri-file-list-3-line"></i> Audit Findings Breakdown (${auditFindings.length} item${auditFindings.length === 1 ? '' : 's'} — editable, feeds the per-bucket reconciliation once bucketed)
                </summary>
                <div class="mt-2 border border-amber-200 rounded-lg overflow-hidden bg-white">
                    <table class="w-full text-xs">
                        <thead>
                            <tr class="bg-amber-50/60 text-[10px] uppercase tracking-wide text-amber-700">
                                <th class="p-2 text-left font-medium">Finding</th>
                                <th class="p-2 text-right font-medium">Amount</th>
                                <th class="p-2 text-right font-medium">Bucket (for the reconciliation table)</th>
                                <th class="p-2"></th>
                            </tr>
                        </thead>
                        <tbody class="divide-y divide-amber-100">
                            ${auditFindingsRowsHTML || `<tr><td colspan="4" class="p-3 text-center text-gray-400">No itemized findings for this month yet.</td></tr>`}
                        </tbody>
                        <tfoot>
                            <tr class="bg-amber-50 border-t border-amber-200">
                                <td class="p-2 font-semibold text-amber-800">Total</td>
                                <td class="p-2 text-right font-semibold text-amber-800 tabular-nums">${formatMoney(auditFindingsTotal)}</td>
                                <td class="p-2" colspan="2"></td>
                            </tr>
                        </tfoot>
                    </table>
                </div>
                <div class="flex items-center justify-between mt-1.5">
                    <p class="text-[11px] text-amber-700/80">Assigning a bucket is what lets the Reconciliation table below subtract this finding from the right bucket instead of only the overall total. Edit any field in place; the trash icon removes a finding entirely.</p>
                    ${!isClosed ? `<button onclick="window.rccAddAuditFinding()" class="shrink-0 ml-3 text-amber-700 hover:text-amber-900 font-medium whitespace-nowrap"><i class="ri-add-line"></i> Add finding</button>` : ''}
                </div>
                ${auditFindingsMismatch ? `
                    <div class="flex items-center justify-between gap-2 text-red-600 mt-1.5 bg-red-50 border border-red-200 rounded-lg p-2">
                        <div class="flex items-start gap-1">
                            <i class="ri-error-warning-line mt-0.5"></i>
                            <span>Breakdown total (${formatMoney(auditFindingsTotal)}) doesn't match the Audit-Recovered Amount above (${formatMoney(auditAmount)}) — one was edited after the other.</span>
                        </div>
                        ${!isClosed ? `<button onclick="window.rccSyncAuditRecoveredToBreakdown()" class="shrink-0 bg-red-600 text-white px-2 py-1 rounded whitespace-nowrap">Sync to ${formatMoney(auditFindingsTotal)}</button>` : ''}
                    </div>` : ''}
            </details>
        `;

        const claimedBox = `
            <div class="flex items-end gap-3 mb-3">
                <div class="flex-1">
                    <label class="block text-sm font-medium mb-1">Claimed This Month (what was actually submitted/collected — always typed in)</label>
                    <input type="number" id="rccBilledTotalInput" ${disabledAttr}
                           value="${period.billed_total != null ? period.billed_total : ''}"
                           class="w-full p-2 border rounded-lg" placeholder="0">
                </div>
                ${!isClosed ? `<button onclick="window.rccSaveBilledTotal()" class="bg-indigo-600 text-white px-4 py-2 rounded-lg">Save</button>` : ''}
            </div>
            <div class="p-3 bg-amber-50 rounded-lg border border-amber-100">
                <label class="block text-xs font-medium mb-1 text-amber-800">
                    Audit-Recovered Amount — services an audit revealed were dropped from billing earlier, then submitted THIS month
                </label>
                <p class="text-xs text-amber-700 mb-2">This amount is subtracted from Claimed before any reconciliation/consistency math runs, since it's old activity surfacing late, not this month's real billing.</p>
                <div class="flex flex-wrap items-end gap-3">
                    <div class="w-40">
                        <label class="block text-xs font-medium mb-1">Amount</label>
                        <input type="number" id="rccAuditRecoveredAmount" ${disabledAttr}
                               value="${period.audit_recovered_amount != null ? period.audit_recovered_amount : ''}"
                               class="w-full p-2 border rounded-lg" placeholder="0">
                    </div>
                    <div class="flex-1 min-w-[200px]">
                        <label class="block text-xs font-medium mb-1">Note (which services / which month they belong to)</label>
                        <input type="text" id="rccAuditRecoveredNote" ${disabledAttr}
                               value="${period.audit_recovered_note ? String(period.audit_recovered_note).replace(/"/g, '&quot;') : ''}"
                               class="w-full p-2 border rounded-lg" placeholder="e.g. Radiology claims from Nov 2025, found in Q1 audit">
                    </div>
                    ${!isClosed ? `<button onclick="window.rccSaveAuditRecovery()" class="bg-amber-600 text-white px-4 py-2 rounded-lg">Save</button>` : ''}
                </div>
                <div class="text-xs text-gray-600 mt-2">
                    Adjusted Claimed (used in all calculations below) =
                    <span class="font-semibold">${formatMoney(period.billed_total)} - ${formatMoney(auditAmount)} = ${formatMoney(adjustedClaimedNow)}</span>
                    ${auditAmount > (Number(period.billed_total) || 0) ? '<span class="text-red-600 font-semibold"> — Audit amount exceeds Claimed, check entry</span>' : ''}
                </div>
                ${auditFindingsBlock}
            </div>
        `;

        const revenueBox = isLive ? `
            <div class="flex items-center justify-between flex-wrap gap-3">
                <div>
                    <div class="text-sm text-gray-500">Actual Revenue (auto-calculated from direct daily entries)</div>
                    <div class="text-2xl font-bold text-emerald-700">${period.actual_revenue_total != null ? formatMoney(period.actual_revenue_total) : 'Not calculated yet'}</div>
                </div>
                <div class="flex flex-wrap gap-2">
                    ${!isClosed ? `<button id="rccLiveRevenuePreviewBtn" onclick="window.rccPreviewLiveActualRevenue()" class="bg-gray-100 px-3 py-2 rounded-lg text-sm hover:bg-gray-200 transition"><i class="ri-refresh-line"></i> Preview current value</button>` : ''}
                    <button id="rccBucketReconciliationBtn" onclick="window.rccPreviewClaimedVsLiveByBucket()" class="bg-indigo-50 text-indigo-700 px-3 py-2 rounded-lg text-sm font-medium hover:bg-indigo-100 transition"><i class="ri-bar-chart-grouped-line"></i> Show Claimed vs Revenue Reconciliation</button>
                </div>
            </div>
            <p class="text-xs text-gray-500 mt-2">Calculated and saved automatically when closing the period if not already calculated. Cross-department tracking rows are excluded.</p>
            <div id="rccLiveRevenuePreviewContainer" class="hidden mt-4"></div>
            <div id="rccBucketReconciliationContainer" class="hidden mt-4"></div>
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

        const categoryOptions = _accruedCategories.map(c => `<option value="${c}">${c}</option>`).join('');

        // Live per-category totals — derived fresh from `items` (just
        // re-fetched above), so this is automatically correct on every
        // render: save/edit an accrued row -> renderPeriodBody() re-runs ->
        // items is re-fetched -> this total is recomputed. No caching, no
        // separate refresh step, no way for it to go stale.
        const categoryTotals = computeCategoryTotals(items);
        const categoryTotalRows = Object.keys(categoryTotals).sort((a, b) => a.localeCompare(b)).map(cat => `
            <tr class="bg-indigo-50/50">
                <td class="p-2 border text-sm font-semibold text-indigo-800">${cat}</td>
                <td class="p-2 border text-xs text-indigo-400">all origin months</td>
                <td class="p-2 border text-sm font-bold text-indigo-800">${formatMoney(categoryTotals[cat])}</td>
                <td class="p-2 border text-xs text-indigo-400">Category Total</td>
                <td class="p-2 border text-xs">
                    <button onclick="window.rccShowCategoryHistory('${cat.replace(/'/g, "\\'")}')" class="text-indigo-600 underline">History</button>
                </td>
            </tr>
        `).join('');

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
            ${closeWarningsBanner}
            <div class="bg-white rounded-xl shadow p-6 mb-6">
                <h3 class="font-bold mb-3">Claimed (Billed) This Month</h3>
                ${claimedBox}
            </div>

            <div class="bg-white rounded-xl shadow p-6 mb-6">
                <h3 class="font-bold mb-3">Actual Revenue This Month</h3>
                ${revenueBox}
            </div>

            <div class="bg-white rounded-xl shadow p-6 mb-6">
                <div class="flex items-center justify-between mb-2"><div><h3 class="font-bold">Accrued Breakdown by Category</h3><p class="text-xs text-gray-500">Every nonzero prior balance is copied in automatically once, the first time you open this month — you only need to touch what actually moved. <span class="text-indigo-600 font-medium">This month</span> is new activity, <span class="text-gray-500 font-medium">Carried</span> is untouched from last month, <span class="text-amber-600 font-medium">Edited</span> is something you've changed. Use ⓧ (or type 0) and Save to remove a month that's now fully claimed — it disappears for good, it won't come back on its own.</p></div>${!isClosed ? '<button onclick="window.rccSaveAccrualCards(this)" class="bg-indigo-600 text-white px-4 py-2 rounded-lg hover:bg-indigo-700 transition">Save Accrual Changes</button>' : ''}</div>
                <div class="mb-5">${buildAccrualCategoryCards(items, priorItems, period, isClosed)}</div>
                <details class="mb-4"><summary class="cursor-pointer text-sm text-gray-600">Show raw accrual rows</summary><div class="overflow-x-auto mt-3">
                    <table class="w-full border-collapse">
                        <thead><tr class="bg-gray-50">
                            <th class="p-2 border text-sm">Category</th>
                            <th class="p-2 border text-sm">Origin Month</th>
                            <th class="p-2 border text-sm">Amount</th>
                            <th class="p-2 border text-sm">Source</th>
                            <th class="p-2 border text-sm"></th>
                        </tr></thead>
                        <tbody>${accruedRows}${categoryTotalRows}</tbody>
                    </table>
                </div></details>
                <div id="rccCategoryHistoryPanel" class="mb-4"></div>
                ${!isClosed ? `
                <div class="grid md:grid-cols-4 gap-3 items-end p-3 bg-gray-50 rounded-lg">
                    <div>
                        <label class="block text-xs font-medium mb-1">Category</label>
                        <select id="rccAccruedCategory" class="w-full p-2 border rounded-lg" onchange="window.rccToggleCustomCategory()">
                            <option value="">Select Category</option>
                            ${categoryOptions}
                            <option value="__custom__">+ Add new category…</option>
                        </select>
                        <input type="text" id="rccAccruedCategoryCustom"
                               class="w-full p-2 border rounded-lg mt-2 hidden"
                               placeholder="New category name">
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
                <div class="grid grid-cols-2 md:grid-cols-4 gap-3 mb-3">
                    <div class="p-3 border rounded-lg text-center"><div class="text-xs text-gray-500">Claimed</div><div class="font-bold">${formatMoney(monthTotal.claimed)}</div></div>
                    <div class="p-3 border rounded-lg text-center"><div class="text-xs text-gray-500">Audit Recovered</div><div class="font-bold">${formatMoney(monthTotal.auditRecovered)}</div></div>
                    <div class="p-3 border rounded-lg text-center bg-amber-50"><div class="text-xs text-amber-700">Adjusted Claimed</div><div class="font-bold text-amber-800">${formatMoney(monthTotal.adjustedClaimed)}</div></div>
                    <div class="p-3 border rounded-lg text-center"><div class="text-xs text-gray-500">Actual Revenue</div><div class="font-bold">${formatMoney(monthTotal.actualRevenue)}</div></div>
                </div>
                <div class="grid grid-cols-2 md:grid-cols-3 gap-3">
                    <div class="p-3 border rounded-lg text-center"><div class="text-xs text-gray-500">New Accrual This Month</div><div class="font-bold">${formatMoney(monthTotal.newAccrual)}</div></div>
                    <div class="p-3 border rounded-lg text-center"><div class="text-xs text-gray-500">Manual Items</div><div class="font-bold">${formatMoney(monthTotal.manualExtra)}</div></div>
                    <div class="p-3 border rounded-lg text-center bg-indigo-50"><div class="text-xs text-indigo-600">Grand Total (Revenue + Manual)</div><div class="font-bold text-indigo-700">${formatMoney(monthTotal.combinedTotal)}</div></div>
                </div>
            </div>

            <div id="rccMonthAnalysis" class="mb-6"></div>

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

        // Fired after the DOM above is in place; fills #rccMonthAnalysis
        // asynchronously so the rest of the page doesn't wait on it.
        renderMonthAnalysis(period.id);
    }

    /* ── Detailed month analysis — a written, sophisticated breakdown of
     * this month against the prior one, not just a pass/fail check. Built
     * from the same primitives as the reconciliation check and the
     * closure report so all three always agree with each other. ────── */
    async function buildMonthAnalysis(periodId) {
        const period = await getPeriodById(periodId);
        if (!period) return null;
        const monthTotal = await getMonthTotal(periodId);
        const priorMonth = addMonths(period.period_month, -1);
        const prior = await getPeriod(priorMonth);
        const categoryFlow = prior ? await computeAccrualFlow(prior.id, periodId) : null;
        const consistency = await validateMonthConsistency(periodId);
        return { period, monthTotal, prior, categoryFlow, consistency };
    }

    function renderMonthAnalysisHtml(analysis) {
        if (!analysis) return '';
        const { period, monthTotal, prior, categoryFlow, consistency } = analysis;

        const categoryRows = (categoryFlow ? categoryFlow.perCategory : [])
            .slice()
            .sort((a, b) => Math.abs(b.newAccrual - b.claimed) - Math.abs(a.newAccrual - a.claimed))
            .map(c => {
                const net = c.newAccrual - c.claimed;
                const movement = net > 0
                    ? `<span class="text-red-600">+${formatMoney(net)} growing</span>`
                    : net < 0
                        ? `<span class="text-emerald-600">${formatMoney(net)} shrinking</span>`
                        : `<span class="text-gray-500">Flat</span>`;
                return `
                    <tr>
                        <td class="p-2 border text-sm">${c.category}</td>
                        <td class="p-2 border text-sm">${formatMoney(c.priorTotal)}</td>
                        <td class="p-2 border text-sm">${formatMoney(c.newAccrual)}</td>
                        <td class="p-2 border text-sm">${formatMoney(c.claimed)}</td>
                        <td class="p-2 border text-sm font-medium">${formatMoney(c.currentTotal)}</td>
                        <td class="p-2 border text-sm">${movement}</td>
                    </tr>
                `;
            }).join('') || `<tr><td colspan="6" class="p-3 text-center text-gray-400 text-sm">No prior-month data to compare category movement against yet.</td></tr>`;

        const narrative = [];
        narrative.push(`<strong>${period.period_month}</strong> claimed ${formatMoney(monthTotal.claimed)}` +
            (monthTotal.auditRecovered > 0
                ? `, of which ${formatMoney(monthTotal.auditRecovered)} was audit-recovered from previously dropped billing` +
                  (monthTotal.auditNote ? ` (${monthTotal.auditNote})` : '') +
                  `, leaving ${formatMoney(monthTotal.adjustedClaimed)} as this month's real billing activity.`
                : `, with no audit-recovered amount entered this month — the full claimed figure is treated as this month's own billing activity.`));

        if (categoryFlow) {
            narrative.push(`Against ${prior.period_month}, ${categoryFlow.totalNewAccrual > 0 ? formatMoney(categoryFlow.totalNewAccrual) + ' newly accrued' : 'no new accrual'} was added across all categories while ${formatMoney(categoryFlow.totalClaimedFromOld)} of older accrued balances was claimed out — a net accrual-balance change of ${formatMoney(categoryFlow.totalNewAccrual - categoryFlow.totalClaimedFromOld)}.`);
            if (categoryFlow.mismatches.length) {
                narrative.push(`<span class="text-red-600 font-semibold">${categoryFlow.mismatches.length} category-level reconciliation mismatch(es) were found this step</span> — see the list below.`);
            } else {
                narrative.push(`Every category reconciled cleanly against ${prior.period_month} — prior balance + new accrual − claimed matches the entered total in every case.`);
            }
        } else {
            narrative.push(`No prior period exists yet for ${addMonths(period.period_month, -1)}, so month-over-month category movement can't be computed for this month.`);
        }

        if (consistency) {
            narrative.push(consistency.ok
                ? `Revenue consistency holds: Adjusted Claimed minus what was claimed from old accruals plus this month's new accrual matches the entered Actual Revenue.`
                : `<span class="text-red-600 font-semibold">Revenue consistency check failed</span> — ${consistency.message}`);
        } else {
            narrative.push(`Actual Revenue hasn't been entered for this month yet, so the revenue-consistency identity can't be evaluated.`);
        }

        const mismatchList = (categoryFlow && categoryFlow.mismatches.length)
            ? `<ul class="list-disc pr-5 text-red-600 text-sm mt-2 space-y-0.5">${categoryFlow.mismatches.map(m => `<li>${m}</li>`).join('')}</ul>`
            : '';

        return `
            <div class="bg-white rounded-xl shadow p-6">
                <h3 class="font-bold mb-1">Month Analysis — ${period.period_month}</h3>
                <p class="text-xs text-gray-400 mb-3">Auto-generated from Claimed, Audit Recovery, Accrued Breakdown, and Actual Revenue entered for this month and the prior month.</p>
                <div class="text-sm text-gray-700 space-y-2 mb-4">
                    ${narrative.map(n => `<p>${n}</p>`).join('')}
                </div>
                ${mismatchList}
                <h4 class="font-semibold text-sm mt-4 mb-2">Per-category movement vs. ${prior ? prior.period_month : 'prior month'}</h4>
                <div class="overflow-x-auto">
                    <table class="w-full border-collapse text-sm">
                        <thead><tr class="bg-gray-50">
                            <th class="p-2 border text-xs">Category</th>
                            <th class="p-2 border text-xs">Prior Balance</th>
                            <th class="p-2 border text-xs">New Accrual</th>
                            <th class="p-2 border text-xs">Claimed From Old</th>
                            <th class="p-2 border text-xs">Current Balance</th>
                            <th class="p-2 border text-xs">Net Movement</th>
                        </tr></thead>
                        <tbody>${categoryRows}</tbody>
                    </table>
                </div>
            </div>
        `;
    }

    async function renderMonthAnalysis(periodId) {
        const container = document.getElementById('rccMonthAnalysis');
        if (!container) return;
        container.innerHTML = `<div class="bg-white rounded-xl shadow p-6 text-center text-gray-400 text-sm">Building month analysis...</div>`;
        try {
            const analysis = await buildMonthAnalysis(periodId);
            container.innerHTML = renderMonthAnalysisHtml(analysis);
        } catch (e) {
            console.error('[revenue-cycle-closing] failed to build month analysis', e);
            container.innerHTML = `<div class="bg-white rounded-xl shadow p-6 text-center text-red-500 text-sm">Failed to build month analysis.</div>`;
        }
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
            await ensureAccrualsCarriedForward(_currentPeriod);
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

    window.rccSaveAuditRecovery = async function () {
        const amountInput = document.getElementById('rccAuditRecoveredAmount');
        const noteInput = document.getElementById('rccAuditRecoveredNote');
        if (!amountInput || !_currentPeriod) return;
        await setAuditRecovery(_currentPeriod.id, Number(amountInput.value) || 0, noteInput ? noteInput.value.trim() : '');
        _currentPeriod = await getPeriodById(_currentPeriod.id);
        await renderPeriodBody();
        window.showToast && window.showToast('Audit-recovered amount saved — Adjusted Claimed updated', 'success');
    };

    window.rccSetAuditFindingBucket = async function (findingId, bucketName) {
        try {
            await setAuditFindingBucket(findingId, bucketName);
            // Findings feed the per-bucket reconciliation, so a stale cached
            // result would keep showing the old (unclassified) split.
            _bucketReconciliationCache = null;
            await renderPeriodBody();
            window.showToast && window.showToast(
                bucketName ? `Finding assigned to "${bucketName}"` : 'Finding unassigned',
                'success'
            );
        } catch (e) {
            window.showToast && window.showToast(`Failed to save bucket assignment: ${(e && e.message) || e}`, 'error');
        }
    };

    // field is 'label' | 'amount' | 'note'. Fires on blur from the inline
    // inputs in the Audit Findings Breakdown table — lets any single value
    // be corrected, lowered, or raised without touching the others or going
    // around the app to edit the database directly.
    window.rccUpdateAuditFinding = async function (findingId, field, rawValue) {
        try {
            let value = rawValue;
            if (field === 'amount') {
                value = Number(rawValue);
                if (!Number.isFinite(value) || value < 0) {
                    window.showToast && window.showToast('Amount must be a non-negative number', 'error');
                    await renderPeriodBody(); // revert the input to the last saved value
                    return;
                }
            } else if (field === 'note') {
                value = rawValue.trim() || null;
            } else if (field === 'label') {
                value = rawValue.trim();
                if (!value) {
                    window.showToast && window.showToast('Finding label cannot be empty', 'error');
                    await renderPeriodBody();
                    return;
                }
            }
            await updateAuditFinding(findingId, { [field]: value });
            _bucketReconciliationCache = null; // amount/label changes affect the reconciliation totals too
            await renderPeriodBody();
        } catch (e) {
            window.showToast && window.showToast(`Failed to save: ${(e && e.message) || e}`, 'error');
        }
    };

    window.rccDeleteAuditFinding = async function (findingId) {
        if (!confirm('Remove this audit finding? This only removes the itemized line — remember to update the Audit-Recovered Amount total afterward if needed.')) return;
        try {
            await deleteAuditFinding(findingId);
            _bucketReconciliationCache = null;
            await renderPeriodBody();
            window.showToast && window.showToast('Finding removed', 'success');
        } catch (e) {
            window.showToast && window.showToast(`Failed to remove finding: ${(e && e.message) || e}`, 'error');
        }
    };

    window.rccAddAuditFinding = async function () {
        if (!_currentPeriod) return;
        try {
            await createAuditFinding(_currentPeriod.period_month, { label: 'New finding', amount: 0 });
            await renderPeriodBody();
            window.showToast && window.showToast('New finding added — edit its label and amount below', 'success');
        } catch (e) {
            window.showToast && window.showToast(`Failed to add finding: ${(e && e.message) || e}`, 'error');
        }
    };

    // One-click fix for the "breakdown total doesn't match Audit-Recovered
    // Amount" warning — sets the period's aggregate figure to exactly match
    // the sum of the itemized findings, since the itemized breakdown is the
    // more granular, more recently-edited source of truth in that situation.
    window.rccSyncAuditRecoveredToBreakdown = async function () {
        if (!_currentPeriod) return;
        try {
            const findings = await fetchAuditFindings(_currentPeriod.period_month);
            const total = findings.reduce((s, f) => s + (Number(f.amount) || 0), 0);
            await setAuditRecovery(_currentPeriod.id, total, 'Audit findings breakdown — see monthly_revenue_audit_findings');
            _bucketReconciliationCache = null;
            await renderPeriodBody();
            window.showToast && window.showToast(`Audit-Recovered Amount synced to ${formatMoney(total)}`, 'success');
        } catch (e) {
            window.showToast && window.showToast(`Failed to sync: ${(e && e.message) || e}`, 'error');
        }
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
        const container = document.getElementById('rccLiveRevenuePreviewContainer');
        const btn = document.getElementById('rccLiveRevenuePreviewBtn');
        if (!container) return;

        const currentlyShown = !container.classList.contains('hidden') && container.innerHTML.trim();
        if (currentlyShown) {
            container.classList.add('hidden');
            if (btn) btn.innerHTML = '<i class="ri-refresh-line"></i> Preview current value';
            return;
        }

        if (btn) { btn.disabled = true; btn.innerHTML = '<i class="ri-loader-4-line animate-spin"></i> Calculating…'; }
        container.classList.remove('hidden');
        container.innerHTML = `<div class="text-sm text-gray-400 p-4 text-center">Pulling this month's revenue entries…</div>`;
        try {
            const { total, byBucket } = await computeLiveActualRevenue(_currentPeriod.period_month);
            container.innerHTML = renderLiveRevenuePreviewHTML(total, byBucket);
            if (btn) btn.innerHTML = '<i class="ri-refresh-line"></i> Hide preview';
        } catch (e) {
            container.innerHTML = `<div class="text-sm text-red-600 p-4">Failed to compute live revenue: ${(e && e.message) || e}</div>`;
            if (btn) btn.innerHTML = '<i class="ri-refresh-line"></i> Retry';
        } finally {
            if (btn) btn.disabled = false;
        }
    };

    // Drill-down: Claimed (from monthly_revenue_claimed_breakdown) vs. live
    // Revenue (classifyBucket), accrual-adjusted, bucket by bucket — rendered
    // as an actual table in the page (renderBucketReconciliationHTML),
    // not a toast/alert. Toggles show/hide on repeat clicks; caches the
    // computed result per period_month so re-showing doesn't re-fetch/
    // re-page through revenue_entries unnecessarily.
    window.rccPreviewClaimedVsLiveByBucket = async function () {
        if (!_currentPeriod) return;
        const container = document.getElementById('rccBucketReconciliationContainer');
        const btn = document.getElementById('rccBucketReconciliationBtn');
        if (!container) return;

        const currentlyShown = !container.classList.contains('hidden') && container.innerHTML.trim();
        if (currentlyShown) {
            container.classList.add('hidden');
            if (btn) btn.innerHTML = '<i class="ri-bar-chart-grouped-line"></i> Show Claimed vs Revenue Reconciliation';
            return;
        }

        if (_bucketReconciliationCache && _bucketReconciliationCache.periodMonth === _currentPeriod.period_month) {
            container.innerHTML = renderBucketReconciliationHTML(_bucketReconciliationCache.result);
            container.classList.remove('hidden');
            if (btn) btn.innerHTML = '<i class="ri-bar-chart-grouped-line"></i> Hide Reconciliation';
            return;
        }

        if (btn) { btn.disabled = true; btn.innerHTML = '<i class="ri-loader-4-line animate-spin"></i> Calculating…'; }
        container.classList.remove('hidden');
        container.innerHTML = `<div class="text-sm text-gray-400 p-4 text-center">Pulling revenue entries and accrual history — this can take a few seconds…</div>`;
        try {
            const result = await computeClaimedVsLiveByBucket(_currentPeriod.period_month);
            _bucketReconciliationCache = { periodMonth: _currentPeriod.period_month, result };
            container.innerHTML = renderBucketReconciliationHTML(result);
            if (btn) btn.innerHTML = '<i class="ri-bar-chart-grouped-line"></i> Hide Reconciliation';
        } catch (e) {
            container.innerHTML = `<div class="text-sm text-red-600 p-4">Failed to compute reconciliation: ${(e && e.message) || e}</div>`;
            if (btn) btn.innerHTML = '<i class="ri-refresh-line"></i> Retry';
        } finally {
            if (btn) btn.disabled = false;
        }
    };

    window.rccToggleCustomCategory = function () {
        const select = document.getElementById('rccAccruedCategory');
        const custom = document.getElementById('rccAccruedCategoryCustom');
        if (!select || !custom) return;
        const isCustom = select.value === '__custom__';
        custom.classList.toggle('hidden', !isCustom);
        if (isCustom) { custom.value = ''; custom.focus(); }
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


    window.rccNormalizeCategories = async function () {
        if (!confirm('Merge category rows that differ only by case or spacing? Duplicate balances will be summed into one uppercase category name.')) return;
        try {
            const result = await normalizeAccruedCategoryData();
            if (_currentPeriod) await renderPeriodBody();
            window.showToast && window.showToast(`Category cleanup complete: ${result.removed} duplicate row(s) merged`, 'success');
        } catch (e) {
            window.showToast && window.showToast('Category cleanup failed: ' + (e.response?.data?.message || e.message), 'error');
        }
    };

    window.rccSaveAccrualCards = async function (btn) {
        if (!_currentPeriod || _currentPeriod.status === 'closed') return;
        const fields = [...document.querySelectorAll('[data-rcc-accrual="1"]')];
        const originalLabel = btn ? btn.innerHTML : null;
        if (btn) { btn.disabled = true; btn.innerHTML = '<i class="ri-loader-4-line animate-spin"></i> Saving...'; }
        try {
            // Every field targets a distinct (category, origin) key by
            // construction, so these writes never collide — safe to fire
            // together instead of waiting on each one in turn.
            await Promise.all(fields.map(field =>
                setAccruedCategory(_currentPeriod.id, field.dataset.category, field.dataset.origin, Number(field.value) || 0)
            ));
            // Re-fetch after all writes so the visible raw table and the cards are
            // always rendered from the same canonical current-period state.
            await renderPeriodBody();
            window.showToast && window.showToast('All category accrual changes saved', 'success');
        } catch (e) {
            window.showToast && window.showToast('Failed to save accrual changes: ' + (e.response?.data?.message || e.message), 'error');
            if (btn) { btn.disabled = false; btn.innerHTML = originalLabel; }
        }
    };

    window.rccSaveAccrued = async function () {
        if (!_currentPeriod) return;
        const selectVal = document.getElementById('rccAccruedCategory')?.value;
        const customVal = document.getElementById('rccAccruedCategoryCustom')?.value?.trim();
        const category = normalizeAccruedCategory(selectVal === '__custom__' ? customVal : selectVal);
        const originMonthVal = document.getElementById('rccAccruedOriginMonth')?.value; // "YYYY-MM"
        const amount = Number(document.getElementById('rccAccruedAmount')?.value) || 0;
        if (!category) {
            window.showToast ? window.showToast('Please select or type a category', 'error') : alert('Please select or type a category');
            return;
        }
        const originMonth = originMonthVal ? `${originMonthVal}-01` : null;
        await setAccruedCategory(_currentPeriod.id, category, originMonth, amount);
        if (!_accruedCategories.includes(category)) await loadAccruedCategories(); // new custom category becomes selectable right away
        await renderPeriodBody();
        window.showToast && window.showToast('Accrued item saved successfully', 'success');
    };

    /* ── Category History panel — month-by-month balance + discrepancies ── */
    window.rccShowCategoryHistory = async function (categoryName) {
        const panel = document.getElementById('rccCategoryHistoryPanel');
        if (!panel || !_currentPeriod) return;
        panel.innerHTML = `<div class="text-center text-gray-400 py-4 text-sm">Loading history for ${categoryName}...</div>`;

        const timeline = await computeCategoryHistory(categoryName, _currentPeriod.id);
        if (!timeline.length) {
            panel.innerHTML = `<div class="text-center text-gray-400 py-4 text-sm">No history found for ${categoryName}.</div>`;
            return;
        }

        const rows = timeline.map(t => {
            const deltaCell = t.delta == null
                ? '<span class="text-gray-400">—</span>'
                : (t.delta > 0
                    ? `<span class="text-red-600">+${formatMoney(t.delta)} (grew)</span>`
                    : t.delta < 0
                        ? `<span class="text-emerald-600">${formatMoney(t.delta)} (shrank)</span>`
                        : `<span class="text-gray-500">No change</span>`);
            const discrepancyCell = t.discrepancy == null
                ? '<span class="text-gray-400">—</span>'
                : Math.abs(t.discrepancy) > 1
                    ? `<span class="text-red-600 font-semibold">${formatMoney(t.discrepancy)} mismatch</span>`
                    : `<span class="text-emerald-600">Balanced</span>`;
            return `
                <tr class="${t.flagged ? 'bg-red-50' : ''}">
                    <td class="p-2 border text-sm font-medium">${t.periodMonth}</td>
                    <td class="p-2 border text-xs">${t.status === 'closed' ? 'Closed' : 'Open'}</td>
                    <td class="p-2 border text-sm">${formatMoney(t.total)}</td>
                    <td class="p-2 border text-sm">${formatMoney(t.newAccrual)}</td>
                    <td class="p-2 border text-sm">${t.claimedFromOld == null ? '—' : formatMoney(t.claimedFromOld)}</td>
                    <td class="p-2 border text-sm">${deltaCell}</td>
                    <td class="p-2 border text-sm">${discrepancyCell}</td>
                </tr>
            `;
        }).join('');

        panel.innerHTML = `
            <div class="border rounded-lg p-4 bg-gray-50">
                <div class="flex items-center justify-between mb-2">
                    <h4 class="font-semibold text-sm">Category History — ${categoryName}</h4>
                    <button onclick="window.rccCloseCategoryHistory()" class="text-gray-400 hover:text-gray-600 text-sm"><i class="ri-close-line"></i></button>
                </div>
                <p class="text-xs text-gray-500 mb-3">
                    Balance carried by this category at the close of each existing month, what portion was newly
                    accrued that month, how much of the older balance got claimed, the month-over-month change, and
                    whether prior + new − claimed actually equals the entered total for that step.
                </p>
                <div class="overflow-x-auto">
                    <table class="w-full border-collapse text-sm">
                        <thead><tr class="bg-white">
                            <th class="p-2 border text-xs">Month</th>
                            <th class="p-2 border text-xs">Status</th>
                            <th class="p-2 border text-xs">Total Balance</th>
                            <th class="p-2 border text-xs">New Accrual</th>
                            <th class="p-2 border text-xs">Claimed From Old</th>
                            <th class="p-2 border text-xs">Change vs Prior Month</th>
                            <th class="p-2 border text-xs">Reconciliation</th>
                        </tr></thead>
                        <tbody>${rows}</tbody>
                    </table>
                </div>
            </div>
        `;
    };

    window.rccCloseCategoryHistory = function () {
        const panel = document.getElementById('rccCategoryHistoryPanel');
        if (panel) panel.innerHTML = '';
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
        _currentPeriod = await getPeriodById(_currentPeriod.id);
        await renderPeriodBody();
        if (result.mismatches.length) {
            const resultBox = document.getElementById('rccReconciliationResult');
            if (resultBox) {
                resultBox.innerHTML = `<div class="text-amber-600"><i class="ri-error-warning-fill"></i> Closed with ${result.mismatches.length} warning(s) — saved for the closure report:</div>
                   <ul class="list-disc pr-5 text-amber-600 mt-1">${result.mismatches.map(m => `<li>${m}</li>`).join('')}</ul>`;
            }
            window.showToast && window.showToast(`Period closed with ${result.mismatches.length} warning(s) — see closure report`, 'warning');
        } else {
            window.showToast && window.showToast('Period closed successfully — fully reconciled', 'success');
        }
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
        await ensureAccrualsCarriedForward(_currentPeriod);
        await renderPeriodBody();
        window.showToast && window.showToast('Period reopened — you can edit it now', 'success');
    };

    /* ─── Closure report: every closed period, warnings surfaced up front ─── */
    window.rccShowClosureReport = async function () {
        const reportBox = document.getElementById('rccClosureReport');
        const body = document.getElementById('rccPeriodBody');
        if (!reportBox) return;
        reportBox.innerHTML = `<div class="bg-white rounded-xl shadow p-6 text-center text-gray-400 py-6">Loading closure report...</div>`;
        if (body) body.innerHTML = '';

        const res = await axios.get(
            `${SUPABASE_URL}/rest/v1/monthly_revenue_periods?status=eq.closed&select=*&order=period_month.asc`,
            { headers: headers() }
        );
        const periods = res.data || [];
        const warnedCount = periods.filter(p => p.closed_with_warnings).length;

        // Running totals give the report a sophistication a flat table
        // doesn't: total claimed, total audit-recovered, and net accrued
        // balance movement across the whole closed history, not just per
        // row.
        let sumClaimed = 0, sumAudit = 0, sumAdjusted = 0, sumRevenue = 0;
        const monthlyItems = await Promise.all(periods.map(p => getLineItems(p.id)));

        const rows = periods.map((p, idx) => {
            const warned = !!p.closed_with_warnings;
            const warnCount = Array.isArray(p.close_warnings) ? p.close_warnings.length : 0;
            const claimed = Number(p.billed_total) || 0;
            const audit = Number(p.audit_recovered_amount) || 0;
            const adjusted = getAdjustedClaimed(p);
            const revenue = Number(p.actual_revenue_total) || 0;
            sumClaimed += claimed; sumAudit += audit; sumAdjusted += adjusted; sumRevenue += revenue;
            const catTotals = computeCategoryTotals(monthlyItems[idx]);
            const accruedBalance = Object.values(catTotals).reduce((s, v) => s + v, 0);

            return `
                <tr class="border-b">
                    <td class="p-2 border text-sm font-medium">${p.period_month}</td>
                    <td class="p-2 border text-sm">${p.data_source === 'live_auto' ? 'Auto' : 'Manual'}</td>
                    <td class="p-2 border text-sm">${formatMoney(claimed)}</td>
                    <td class="p-2 border text-sm">${audit > 0 ? formatMoney(audit) : '—'}</td>
                    <td class="p-2 border text-sm font-medium">${formatMoney(adjusted)}</td>
                    <td class="p-2 border text-sm">${p.actual_revenue_total != null ? formatMoney(revenue) : '—'}</td>
                    <td class="p-2 border text-sm">${formatMoney(accruedBalance)}</td>
                    <td class="p-2 border text-sm">
                        ${warned
                            ? `<span class="text-amber-700 bg-amber-50 px-2 py-0.5 rounded-full text-xs"><i class="ri-error-warning-line"></i> ${warnCount} warning(s)</span>`
                            : `<span class="text-emerald-600 bg-emerald-50 px-2 py-0.5 rounded-full text-xs"><i class="ri-checkbox-circle-line"></i> Clean</span>`}
                    </td>
                    <td class="p-2 border text-xs">
                        <button onclick="window.rccOpenFromReport('${p.period_month}')" class="text-indigo-600 underline">Open</button>
                        ${warned ? `<button onclick="window.rccToggleReportDetail(${p.id})" class="text-amber-700 underline mr-2">Details</button>` : ''}
                    </td>
                </tr>
                ${warned ? `
                <tr id="rccReportDetail_${p.id}" class="hidden">
                    <td colspan="8" class="p-3 bg-amber-50 border-b border-amber-100">
                        <ul class="list-disc pr-5 text-sm text-amber-800 space-y-0.5">
                            ${(p.close_warnings || []).map(m => `<li>${m}</li>`).join('')}
                        </ul>
                    </td>
                </tr>` : ''}
                ${p.audit_recovered_note ? `
                <tr class="border-b">
                    <td colspan="8" class="p-2 border-b text-xs text-gray-500 italic">Audit note (${p.period_month}): ${p.audit_recovered_note}</td>
                </tr>` : ''}
            `;
        }).join('') || `<tr><td colspan="8" class="p-4 text-center text-gray-400">No closed periods yet</td></tr>`;

        reportBox.innerHTML = `
            <div class="bg-white rounded-xl shadow p-6 mb-6">
                <div class="flex items-center justify-between mb-3">
                    <h3 class="font-bold">Closure Report — All Closed Months</h3>
                    <button onclick="window.rccCloseClosureReport()" class="text-gray-400 hover:text-gray-600"><i class="ri-close-line"></i></button>
                </div>
                <p class="text-xs text-gray-500 mb-3">
                    ${periods.length} closed month(s), ${warnedCount} with unresolved warnings at close time.
                    Warnings are frozen at the moment a period was closed — fixing an earlier month doesn't retroactively clear a later month's warning; reopen and re-close that month after fixing the source to clear it.
                </p>
                ${periods.length ? `
                <div class="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
                    <div class="p-3 border rounded-lg text-center"><div class="text-xs text-gray-500">Total Claimed</div><div class="font-bold">${formatMoney(sumClaimed)}</div></div>
                    <div class="p-3 border rounded-lg text-center"><div class="text-xs text-gray-500">Total Audit Recovered</div><div class="font-bold">${formatMoney(sumAudit)}</div></div>
                    <div class="p-3 border rounded-lg text-center bg-amber-50"><div class="text-xs text-amber-700">Total Adjusted Claimed</div><div class="font-bold text-amber-800">${formatMoney(sumAdjusted)}</div></div>
                    <div class="p-3 border rounded-lg text-center"><div class="text-xs text-gray-500">Total Actual Revenue</div><div class="font-bold">${formatMoney(sumRevenue)}</div></div>
                </div>
                ` : ''}
                <div class="overflow-x-auto">
                    <table class="w-full border-collapse">
                        <thead><tr class="bg-gray-50">
                            <th class="p-2 border text-sm">Month</th>
                            <th class="p-2 border text-sm">Source</th>
                            <th class="p-2 border text-sm">Claimed</th>
                            <th class="p-2 border text-sm">Audit Recovered</th>
                            <th class="p-2 border text-sm">Adjusted Claimed</th>
                            <th class="p-2 border text-sm">Actual Revenue</th>
                            <th class="p-2 border text-sm">Accrued Balance (end of month)</th>
                            <th class="p-2 border text-sm">Status</th>
                            <th class="p-2 border text-sm"></th>
                        </tr></thead>
                        <tbody>${rows}</tbody>
                    </table>
                </div>
            </div>
        `;
    };

    window.rccToggleReportDetail = function (periodId) {
        const row = document.getElementById(`rccReportDetail_${periodId}`);
        if (row) row.classList.toggle('hidden');
    };

    window.rccCloseClosureReport = function () {
        const reportBox = document.getElementById('rccClosureReport');
        if (reportBox) reportBox.innerHTML = '';
    };

    window.rccOpenFromReport = async function (periodMonth) {
        window.rccCloseClosureReport();
        const input = document.getElementById('rccPeriodMonth');
        if (input) input.value = periodMonth.slice(0, 7);
        await window.rccLoadPeriod();
    };

    /* ─── Public hook loader.js calls on every navigate to this section ─── */
    window.loadRevenueCycleLedger = async function () {
        ensureCycleClosingSection();
        if (!_accruedCategories.length) await loadAccruedCategories();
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
            loadAccruedCategories();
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