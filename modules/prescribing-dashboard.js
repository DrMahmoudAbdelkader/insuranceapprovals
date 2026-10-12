/**
 * Prescribing Dashboard Module — v1
 *
 * Reads the `investigations` table (with light-touch context counts from
 * `medical_reports` and `mdt_forms`) and turns it into an interactive
 * analytics view: KPIs, daily trend, status/order-type breakdowns, a
 * sortable/searchable per-physician table with drill-down, a top-tests
 * table, and a turnaround-time panel — plus an Excel export.
 *
 * ── IMPORTANT: de-duplication across daily loader runs ──────────────────
 * `investigations` is an append-only archive: every time the loader script
 * re-runs, it re-inserts every row it sees that day with a *new* row_hash
 * (row_hash includes run_date), even if the underlying investigation never
 * changed. So the raw table can contain the SAME investigation multiple
 * times — once per extraction run that happened to include it.
 *
 * A single investigation line is identified by (mr_code, order_number,
 * test_name) — one row per test within an order. Before computing any
 * stat, this module collapses the raw rows down to one row per identity,
 * keeping only the row with the highest run_date (its most recently seen
 * state — e.g. status may have changed from "Ordered" to "Registered").
 * Skipping this step would inflate every count by however many times the
 * loader has run. See dedupeRows().
 *
 * ── Data volume note ─────────────────────────────────────────────────────
 * order_date is a free-text "YYYY-MM-DD" string and schedule_date is a
 * free-text "DD/MM/YYYY hh:mm:ss AM/PM" string — neither is a queryable
 * date column, so PostgREST can't filter by date range at the DB level.
 * This module fetches the FULL table once per session (paginated, ~45k
 * rows today), caches it in memory, and does all period filtering
 * client-side. If this table grows very large, consider adding a real
 * `order_date_parsed date` column server-side and filtering on that instead.
 */
(function () {
    'use strict';

    const SUPABASE_URL = 'https://rwvxhoubyztyeeyhamrn.supabase.co'; // same project as other modules — update if investigations lives elsewhere

    const PALETTE = [
        '#6366f1', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6',
        '#06b6d4', '#ec4899', '#f97316', '#14b8a6', '#84cc16',
        '#a855f7', '#0ea5e9', '#d946ef', '#64748b', '#f43f5e'
    ];

    /* ── Prescription working-day normalization ─────────────────────────
     * All investigation data originates in outpatient daily prescriptions.
     * Normalized values therefore use only the outpatient and daycare rules
     * exposed by dept-normalization.js.  Raw investigation totals are never
     * filtered out by the divisor.
     */
    const FALLBACK_NATIONAL_HOLIDAYS = new Set([
        '2026-01-07', '2026-01-29', '2026-03-19', '2026-03-20', '2026-03-21', '2026-03-22', '2026-03-23',
        '2026-04-13', '2026-04-25', '2026-05-07', '2026-05-26', '2026-05-27', '2026-05-28', '2026-05-29',
        '2026-05-30', '2026-05-31', '2026-06-18', '2026-07-02', '2026-07-23', '2026-08-26', '2026-10-06',
        '2027-01-07', '2027-01-25', '2027-03-20', '2027-03-21', '2027-03-22', '2027-04-25', '2027-05-03',
        '2027-05-06', '2027-05-15', '2027-05-16', '2027-05-17', '2027-05-18', '2027-05-19', '2027-06-10',
        '2027-07-01', '2027-07-23', '2027-08-19', '2027-10-06',
    ]);
    function localISODate(d) {
        const y = d.getFullYear(), m = String(d.getMonth() + 1).padStart(2, '0'), day = String(d.getDate()).padStart(2, '0');
        return `${y}-${m}-${day}`;
    }
    function fallbackPrescribingWorkingDays(source, from, to) {
        if (!from || !to) return 1;
        const daycare = String(source || '').trim().toLowerCase() === 'daycare';
        let count = 0;
        const cur = new Date(from + 'T00:00:00'), end = new Date(to + 'T00:00:00');
        while (cur <= end) {
            const iso = localISODate(cur);
            if (cur.getDay() !== 5 && (daycare || !FALLBACK_NATIONAL_HOLIDAYS.has(iso))) count++;
            cur.setDate(cur.getDate() + 1);
        }
        return Math.max(1, count);
    }
    function computeWorkingDays(from, to, source) {
        if (!from || !to) return 1;
        if (window.DeptNormalization && typeof window.DeptNormalization.computePrescribingWorkingDays === 'function') {
            return window.DeptNormalization.computePrescribingWorkingDays(source || 'outpatient', from, to);
        }
        return fallbackPrescribingWorkingDays(source || 'outpatient', from, to);
    }

    /* ── Service-type taxonomy ────────────────────────────────────────────
     * The source system only tags order_type as RAD / LAB / PA — but
     * "Intervention Radiology" services are folded into RAD alongside plain
     * "Scan" services with no distinguishing field. The interventional
     * services are a short, known list, so we split RAD by test_name:
     * anything in IR_TEST_NAMES becomes its own "IR" service type; every
     * other RAD row stays "SCAN". These 4 service types — Lab, Pathology,
     * Scan, Intervention Radiology — are the actual investigation-providing
     * departments conversion tracking targets (see computeMetrics). */
    const IR_TEST_NAMES = new Set([
        'Porta-Cath Insertion',
        'Porta-Cath Removal',
        'Central Venous Catheter Insertion',
        'Clip Marker Insertion in Breast Tumor',
        'Bilateral Nephrostomy Tube Insertion',
        'انتقال جهاز السونار في حالات اخذ عينة او شفط سائل بالأدوار او الرعاية',
        'المذعينة بالموجات الصوتية من اي مكان (غير شامله قيمة الابرة)',
    ]);
    const SERVICE_TYPE_LABELS = { LAB: 'Lab', PA: 'Pathology', SCAN: 'Scan', IR: 'Intervention Radiology' };
    const SERVICE_TYPE_LABELS_AR = { LAB: 'المعمل', PA: 'الباثولوجي', SCAN: 'الأشعة', IR: 'الأشعة التداخلية' };
    const SERVICE_TYPE_COLORS = { LAB: '#10b981', PA: '#f59e0b', SCAN: '#6366f1', IR: '#ec4899' };
    function serviceType(orderTypeRaw, testName) {
        const t = (orderTypeRaw || '').trim();
        if (t === 'RAD') return IR_TEST_NAMES.has(String(testName || '').trim()) ? 'IR' : 'SCAN';
        if (t === 'LAB') return 'LAB';
        if (t === 'PA') return 'PA';
        return 'OTHER';
    }
    function svcLabel(t) { return SERVICE_TYPE_LABELS[t] || t || 'Other'; }
    function svcLabelBi(t) { return SERVICE_TYPE_LABELS[t] ? `${SERVICE_TYPE_LABELS[t]} · ${SERVICE_TYPE_LABELS_AR[t]}` : (t || 'Other'); }
    function svcColor(t, idx) { return SERVICE_TYPE_COLORS[t] || PALETTE[idx % PALETTE.length]; }

    /* ── Conversion rules ────────────────────────────────────────────────
     * 1) SOURCE SPLIT — prescriptions written by the "Day care" and
     *    "Daycare Pharmacy" clinics are pooled into ONE daycare group; every
     *    other clinic is outpatient. Conversion is calculated separately for
     *    each group (a patient prescribed in both groups counts once in each).
     * 2) REVENUE TARGETING — a prescription only "converts" if the patient
     *    has a DIRECT revenue entry (main dept = sub dept, or no sub dept)
     *    in one of the 4 investigation-providing departments below. Revenue
     *    booked in any other department (or cross-department entries) is
     *    ignored, since it can be for a completely different service.
     * 3) STRICT_PER_TYPE_MATCH — for the per-department table, a Lab
     *    prescription only converts on Lab revenue, Scan on Scan, etc.
     *    Set to false to let any of the 4 departments count for any type. */
    const STRICT_PER_TYPE_MATCH = true;
    // Revenue must occur on/after the prescription date and within this inclusive
    // calendar-day window. Lab uses same day through 7 days after; Pathology,
    // Scan, and Intervention Radiology use same day through 20 days after.
    const REVENUE_WINDOW_DAYS = { LAB: 7, PA: 20, SCAN: 20, IR: 20 };
    const REVENUE_WINDOW_LABELS = { LAB: '0–7 days', PA: '0–20 days', SCAN: '0–20 days', IR: '0–20 days' };
    const DAYCARE_CLINICS = new Set(['daycare', 'daycarepharmacy']);
    function prescribingSource(clinic) {
        const k = String(clinic || '').toLowerCase().replace(/[\s_\-.]+/g, '');
        return DAYCARE_CLINICS.has(k) ? 'daycare' : 'outpatient';
    }
    const SOURCE_LABELS = { daycare: 'Daycare', outpatient: 'Outpatient' };
    function normAr(str) {
        return String(str || '').toLowerCase()
            .replace(/[\u064B-\u065F\u0640]/g, '')
            .replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
            .replace(/\s+/g, ' ').trim();
    }
    // departments.name_ar (normalised: hamza/ta-marbuta/alef-maqsura folded) -> service type
    const CONVERSION_DEPT_NAMES = {
        'المعمل': 'LAB', 'معمل': 'LAB',
        'الاشعه': 'SCAN',
        'الاشعه التداخليه': 'IR',
        'باثولوجي': 'PA', 'الباثولوجي': 'PA',
    };
    let convDeptType = new Map(); // department_id -> 'LAB' | 'PA' | 'SCAN' | 'IR'

    function isCancelled(status) { return /cancel/i.test(status || ''); }
    function isRegistered(status) { return /regist/i.test(status || ''); }
    function isOrdered(status) { return /order/i.test(status || ''); }
    // Status codes carry trailing digits (e.g. "Ordered8", "Canceled7") — strip
    // them for display so the UI shows a clean label while raw values are kept
    // for filtering/grouping (two differently-suffixed codes are NOT merged,
    // since the suffix may be meaningful upstream — only the *label* is cleaned).
    function statusLabel(s) { return (s || 'Unknown').replace(/\d+$/, ''); }
    function statusColor(s) {
        if (isCancelled(s)) return '#ef4444';
        if (isRegistered(s)) return '#10b981';
        if (isOrdered(s)) return '#f59e0b';
        return '#64748b';
    }

    /* ── Closure state ── */
    let rawRows   = [];      // deduped investigation rows, full history
    let loaded    = false;
    let loading   = false;
    let charts    = {};
    let overview  = { medicalReports: null, mdt: null };
    /* ── Conversion-tracking join data: investigations.mr_code → patients.mr_code
     * → patients.id → revenue_entries.patient_id. Patient-level match (see
     * module header note) — a prescribed test counts as "converted" if that
     * patient has ANY non-refunded revenue entry on record, not a guaranteed
     * 1:1 match to that specific order. */
    let patientMrToId   = new Map();   // mr_code -> patients.id
    let revenueByPatient = new Map();  // patients.id -> [{department_id, total_value}, ...] (non-refunded)
    let deptById         = new Map();  // department_id -> name_ar
    function deptName(id) { return deptById.get(id) || 'Unallocated'; }
    let reportDatesByMr  = new Map();  // mr_code -> Set(ISO report_date) — for scan/IR & MDT-intervention documentation crosslink
    let mdtRows = []; // deduped raw mdt_forms rows
    let lastMetrics = null;
    let lastMdtMetrics = null;
    let lastPeriodLabel = '';
    let lastCompare = null; // { mA, mB, mmA, mmB, wdA, wdB, fromA, toA, fromB, toB, labelA, labelB }
    let state = {
        period: 'month', customFrom: null, customTo: null,
        physicianSearch: '', testSearch: '',
        physicianSort: { col: 'total', dir: 'desc' },
        deepPhysician: null,
        mdtClinicSearch: '', mdtClinicSort: { col: 'total', dir: 'desc' },
        compareMode: false,
        cmpA: { from: null, to: null },
        cmpB: { from: null, to: null },
        // The only permitted normalization sources for prescribing analytics.
        compareNormalization: 'outpatient',
    };

    /* ── Formatting helpers ── */
    function fmt(n) { return Math.round(n || 0).toLocaleString('en-US'); }
    function fmtF(n) { return (n || 0).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 }); }
    function pct(n, d) { return d > 0 ? (100 * n / d) : 0; }
    // Small inline "(X.X/wd)" tag — same convention as the revenue dashboard.
    function wdTag(value, wd) {
        if (!wd) return '';
        return `<span class="text-[10px] opacity-60 font-normal align-middle">(${fmtF((value || 0) / wd)}/wd)</span>`;
    }
    function fmtDate(s) { return new Date(s + 'T00:00:00').toLocaleDateString('en-GB', { month: 'short', day: 'numeric' }); }
    function fmtDateFull(s) { return new Date(s + 'T00:00:00').toLocaleDateString('en-GB', { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' }); }
    function today() { return new Date().toISOString().slice(0, 10); }
    function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

    /* ── DD/MM/YYYY hh:mm:ss AM/PM → Date  (schedule_date shape ONLY) ── */
    function parseOrderDateTime(str) {
        if (!str) return null;
        const m = String(str).trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2}):(\d{2})\s*(AM|PM)$/i);
        if (!m) return null;
        const [, dd, mo, yyyy, hh, min, ss, ap] = m;
        let hour = parseInt(hh, 10) % 12;
        if (/PM/i.test(ap)) hour += 12;
        const d = new Date(parseInt(yyyy, 10), parseInt(mo, 10) - 1, parseInt(dd, 10), hour, parseInt(min, 10), parseInt(ss, 10));
        return isNaN(d.getTime()) ? null : d;
    }

    /* ── order_date is a PLAIN "YYYY-MM-DD" string in this table — NOT the
     * "DD/MM/YYYY hh:mm:ss AM/PM" shape that schedule_date uses. Using
     * parseOrderDateTime() on it (as v1 did) always failed to match, so
     * every row fell into dayKey='Unknown Date' and period filters (which
     * require a parsed date) silently dropped every row → the "Invalid
     * Date" / empty-dashboard symptom. This parser handles the real shape,
     * with a fallback to parseOrderDateTime() in case a future extraction
     * run ever emits the timestamped format for this field too. */
    function parseOrderDate(str) {
        if (!str) return null;
        const s = String(str).trim();
        const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/); // "YYYY-MM-DD" or "YYYY-MM-DDTHH:mm:ss"
        if (m) {
            const d = new Date(parseInt(m[1], 10), parseInt(m[2], 10) - 1, parseInt(m[3], 10));
            return isNaN(d.getTime()) ? null : d;
        }
        return parseOrderDateTime(s); // fallback for the other shape, just in case
    }
    function toISODate(d) {
        if (!d) return null;
        const p = n => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    }

    /* ── medical_reports.report_date is free text with no guaranteed shape —
     * try the two known investigation date shapes first, then a bare
     * DD/MM/YYYY with no time component (seen in some report exports). */
    function parseReportDate(str) {
        if (!str) return null;
        const s = String(str).trim();
        let d = parseOrderDate(s);
        if (d) return d;
        const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
        if (m) {
            const dt = new Date(parseInt(m[3], 10), parseInt(m[2], 10) - 1, parseInt(m[1], 10));
            return isNaN(dt.getTime()) ? null : dt;
        }
        return null;
    }

    function getDateRange() {
        const now = new Date(), t = today();
        switch (state.period) {
            case 'today': return { from: t, to: t };
            case 'week': { const f = new Date(now); f.setDate(now.getDate() - 6); return { from: f.toISOString().slice(0, 10), to: t }; }
            case 'month': { const f = new Date(now.getFullYear(), now.getMonth(), 1); return { from: f.toISOString().slice(0, 10), to: t }; }
            case 'quarter': { const f = new Date(now); f.setDate(now.getDate() - 89); return { from: f.toISOString().slice(0, 10), to: t }; }
            case 'custom': return { from: state.customFrom || t, to: state.customTo || t };
            case 'all':
            default: return { from: null, to: null };
        }
    }

    /* ── mdt_forms re-extraction produces a new row_hash even for the same
     * logical MDT entry (whitespace/timestamp drift) — dedupe the same way
     * investigations does, keyed on the actual content, keeping the latest
     * run_date. */
    function dedupeMdtRows(rows) {
        const map = new Map();
        for (const r of rows) {
            const key = `${r.mr_code}|${r.mdt_date}|${r.outcome}`;
            const prev = map.get(key);
            if (!prev || String(r.run_date) > String(prev.run_date)) map.set(key, r);
        }
        return Array.from(map.values());
    }

    /* ── Intervention-service detection in free-text MDT outcomes ──────────
     * The wording for requesting these services varies a lot (typos,
     * spacing, "insertion" vs "removal" vs bare mention), so each category
     * is matched by a tolerant regex/substring rather than an exact phrase
     * list. PORTACATH is the flagship metric per the requirement — its
     * pattern requires "port" immediately followed (allowing only spaces/
     * hyphens/one optional "a") by something that reduces to "cath", so it
     * does NOT fire on the very common unrelated "PORT to <site>" radiotherapy-
     * portal phrasing (there's always another word — "to", "CW", etc. — in
     * between there, which this pattern refuses to skip over).
     * CLIP_MARKER matches the breast-tumor marker-clip insertion service —
     * in this MDT corpus essentially every "clip"/"clipping"/"bracketing
     * with clips" mention is that service, so a bare substring is safe here. */
    const PORTACATH_RE = /port[\s-]*a?[\s-]*c[a-z]{0,2}th?\b/i;
    const CLIP_MARKER_RE = /\bclip(s|ping)?\b/i;
    const CVC_RE = /central\s+venous\s+cath/i;
    const NEPHROSTOMY_RE = /nephrostomy/i;
    const SONO_GUIDED_PHRASES = [
        'انتقال جهاز السونار في حالات اخذ عينة او شفط سائل بالأدوار او الرعاية',
        'المذعينة بالموجات الصوتية من اي مكان (غير شامله قيمة الابرة)',
    ];
    const INTERVENTION_TYPES = {
        PORTACATH: 'Porta-Cath Insertion/Removal',
        CLIP_MARKER: 'Clip Marker Insertion',
        CVC: 'Central Venous Catheter Insertion',
        NEPHROSTOMY: 'Nephrostomy Tube Insertion',
        SONO_GUIDED: 'Sonar-Guided Procedure',
    };
    function classifyIntervention(outcomeText) {
        const s = String(outcomeText || '');
        const hits = [];
        if (PORTACATH_RE.test(s)) hits.push('PORTACATH');
        if (CLIP_MARKER_RE.test(s)) hits.push('CLIP_MARKER');
        if (CVC_RE.test(s)) hits.push('CVC');
        if (NEPHROSTOMY_RE.test(s)) hits.push('NEPHROSTOMY');
        if (SONO_GUIDED_PHRASES.some(p => s.includes(p))) hits.push('SONO_GUIDED');
        return hits;
    }

    /* ── Paginated fetch (delegates to shared-utils.js if present, same as other modules) ──
     * v1 fetched one page, awaited it, THEN requested the next — for a
     * ~45k row table at pageSize 1000 that's ~45 round-trips in series,
     * which is the "lag while importing" the person is seeing. This
     * version asks PostgREST for the total row count first (cheap: a
     * single HEAD-ish request via Prefer: count=exact, no rows returned),
     * then fires every page request CONCURRENTLY (capped by CONCURRENCY so
     * we don't flood the API/browser), which turns ~45 sequential
     * round-trips into a handful of parallel batches. Falls back to the
     * old sequential walk if the count can't be determined (e.g. RLS hides
     * the count header) so it still works, just slower. */
    async function fetchAllPages(baseQuery, headers, pageSize = 1000) {
        if (typeof window.fetchAllPages === 'function') return window.fetchAllPages(baseQuery, headers, pageSize);
        const MAX_RETRY = 3;
        const CONCURRENCY = 6;

        async function fetchPage(offset) {
            const url = `${baseQuery}&limit=${pageSize}&offset=${offset}`;
            for (let attempt = 0; attempt < MAX_RETRY; attempt++) {
                try { const r = await axios.get(url, { headers }); return r.data || []; }
                catch (e) { if (attempt === MAX_RETRY - 1) throw e; await new Promise(r => setTimeout(r, 800 * Math.pow(2, attempt))); }
            }
            return [];
        }

        // Try to get the exact total up front so every page can be requested in parallel.
        let total = null;
        try {
            const sep = baseQuery.includes('?') ? '&' : '?';
            const r = await axios.get(`${baseQuery}${sep}limit=1`, { headers: { ...headers, Prefer: 'count=exact' } });
            const range = r.headers && (r.headers['content-range'] || r.headers['Content-Range']);
            if (range && range.includes('/')) total = parseInt(range.split('/')[1], 10);
            if (Number.isNaN(total)) total = null;
        } catch (e) { /* fall through to sequential walk below */ }

        if (total != null) {
            const offsets = [];
            for (let o = 0; o < total; o += pageSize) offsets.push(o);
            const results = new Array(offsets.length);
            let cursor = 0;
            async function worker() {
                while (cursor < offsets.length) {
                    const i = cursor++;
                    results[i] = await fetchPage(offsets[i]);
                }
            }
            await Promise.all(Array.from({ length: Math.min(CONCURRENCY, offsets.length) }, worker));
            return results.flat();
        }

        // Fallback: sequential walk (original behavior) when total is unknown.
        let offset = 0, all = [];
        while (true) {
            const rows = await fetchPage(offset);
            all = all.concat(rows);
            if (rows.length < pageSize) break;
            offset += pageSize;
        }
        return all;
    }

    /* ── Cheap row-count via Content-Range header, no data transferred ── */
    async function fetchCount(table, headers) {
        try {
            const r = await axios.get(`${SUPABASE_URL}/rest/v1/${table}?select=id&limit=1`, {
                headers: { ...headers, Prefer: 'count=exact' }
            });
            const range = r.headers && (r.headers['content-range'] || r.headers['Content-Range']);
            if (range && range.includes('/')) return parseInt(range.split('/')[1], 10) || 0;
        } catch (e) { console.warn('[prescribing-dashboard] count fetch failed for', table, e); }
        return null;
    }

    /* ── De-duplicate across loader runs: keep the highest run_date per (mr_code, order_number, test_name) ── */
    function dedupeRows(rows) {
        const map = new Map();
        for (const r of rows) {
            const key = `${r.mr_code}|${r.order_number}|${r.test_name}`;
            const prev = map.get(key);
            if (!prev || String(r.run_date) > String(prev.run_date)) map.set(key, r);
        }
        return Array.from(map.values());
    }

    /* ── Fetch + cache (only refetches when forced) ── */
    async function ensureData(force) {
        if (loaded && !force) return;
        loading = true;
        const headers = window.getHeaders ? window.getHeaders() : {};

        // EGRESS FIX (1/2): departments are tiny, so fetch them FIRST. The revenue
        // query below then only asks for the 4 investigation departments
        // (lab / pathology / radiology / IR). This is behaviour-preserving:
        // revenueByPatient is only ever read through targetRevenue(), which
        // discards every entry whose department isn't one of those 4
        // (convType == null), so rows from the ~14 other departments were
        // downloaded (about 70% of the table) and thrown away.
        const deptResult = await axios.get(`${SUPABASE_URL}/rest/v1/departments?select=id,name_ar`, { headers })
            .then(r => r.data || []).catch(() => []);
        const targetDeptIds = deptResult
            .filter(d => CONVERSION_DEPT_NAMES[normAr(d.name_ar)])
            .map(d => d.id);

        // EGRESS FIX (3/3): everything below used to be re-downloaded in full on
        // every page load (~72k investigation rows alone = 1.6 MB, 25% of a whole
        // working session). Now:
        //  - `investigations` is an append-only archive keyed by run_date, so the
        //    full history is kept in IndexedDB and only rows from the newest
        //    cached run_date onward are fetched (gte, so a second run on the same
        //    day is never missed), then re-deduplicated exactly as before.
        //    A full reload still happens if the cache is missing or >24h old.
        //  - the other tables use a short snapshot cache (15 min).
        //  - the Refresh button (force) bypasses the snapshot caches.
        const PC = window.PersistentCache;
        const SNAP_TTL = 15 * 60 * 1000, INV_FULL_RELOAD_MS = 24 * 60 * 60 * 1000;
        async function snapshot(key, fetchFn) {
            if (PC && !force) {
                const c = await PC.get('pd_snap_' + key);
                if (c && (Date.now() - c.t) < SNAP_TTL && Array.isArray(c.rows)) return c.rows;
            }
            const rows = await fetchFn();
            if (PC) PC.set('pd_snap_' + key, { t: Date.now(), rows });
            return rows;
        }
        async function loadInvestigations() {
            const base = `${SUPABASE_URL}/rest/v1/investigations` +
                `?select=mr_code,clinic,status,order_type,test_name,order_date,requesting_physician,schedule_date,order_number,run_date` +
                `&order=mr_code.asc,order_number.asc`;
            const cached = PC ? await PC.get('pd_investigations_v1') : null;
            if (cached && Array.isArray(cached.rows) && cached.maxRun && (Date.now() - cached.fullAt) < INV_FULL_RELOAD_MS) {
                try {
                    const fresh = await fetchAllPages(`${base}&run_date=gte.${encodeURIComponent(cached.maxRun)}`, headers);
                    const merged = dedupeRows(cached.rows.concat(fresh));
                    let maxRun = cached.maxRun;
                    for (const r of fresh) if (r.run_date != null && String(r.run_date) > String(maxRun)) maxRun = String(r.run_date);
                    PC.set('pd_investigations_v1', { fullAt: cached.fullAt, maxRun, rows: merged });
                    return merged;
                } catch (e) { console.warn('[prescribing-dashboard] incremental load failed, doing full load', e); }
            }
            const all = await fetchAllPages(base, headers);
            const deduped = dedupeRows(all);
            let maxRun = null;
            for (const r of all) if (r.run_date != null && (maxRun == null || String(r.run_date) > maxRun)) maxRun = String(r.run_date);
            if (PC && maxRun) PC.set('pd_investigations_v1', { fullAt: Date.now(), maxRun, rows: deduped });
            return deduped;
        }

        const [countsResult, invResult, patientsResult, revenueResult, reportsResult, mdtResult] = await Promise.all([
            Promise.all([
                fetchCount('medical_reports', headers),
                fetchCount('mdt_forms', headers),
            ]),
            loadInvestigations(),
            // mr_code → patients.id bridge (populated by the mr-code importer)
            snapshot('patients', () => fetchAllPages(
                `${SUPABASE_URL}/rest/v1/patients?select=id,mr_code&mr_code=not.is.null`,
                headers
            )),
            // Only non-refunded entries in the 4 investigation departments can ever
            // count toward conversion. If no department matched (names changed), the
            // old code ended up with zero usable entries too, so skip the download.
            targetDeptIds.length
                ? snapshot('revenue_' + targetDeptIds.join('-'), () => fetchAllPages(
                    `${SUPABASE_URL}/rest/v1/revenue_entries` +
                    `?select=id,patient_id,department_id,sub_department_id,total_value,revenue_date` +
                    `&is_refunded=eq.false&patient_id=not.is.null` +
                    `&department_id=in.(${targetDeptIds.join(',')})`,
                    headers
                ))
                : Promise.resolve([]),
            // For the scan/IR → medical-report same-day documentation crosslink
            snapshot('medical_reports', () => fetchAllPages(
                `${SUPABASE_URL}/rest/v1/medical_reports?select=mr_code,report_date`,
                headers
            )),
            // MDT outcomes — parsed client-side for intervention-service requests (see classifyIntervention)
            snapshot('mdt_forms', () => fetchAllPages(
                `${SUPABASE_URL}/rest/v1/mdt_forms?select=mr_code,clinic,mdt_date,outcome,run_date`,
                headers
            )),
        ]);

        overview.medicalReports = countsResult[0];
        overview.mdt = countsResult[1];
        rawRows = dedupeRows(invResult);

        patientMrToId = new Map();
        for (const p of patientsResult) { if (p.mr_code != null) patientMrToId.set(p.mr_code, p.id); }

        deptById = new Map();
        convDeptType = new Map();
        for (const d of deptResult) {
            deptById.set(d.id, d.name_ar);
            const t = CONVERSION_DEPT_NAMES[normAr(d.name_ar)];
            if (t) convDeptType.set(d.id, t);
        }

        revenueByPatient = new Map();
        for (const e of revenueResult) {
            const deptId = e.sub_department_id || e.department_id; // same "which dept actually did it" rule as the revenue dashboard
            if (!revenueByPatient.has(e.patient_id)) revenueByPatient.set(e.patient_id, []);
            // convType is set only for DIRECT entries booked in one of the 4 investigation departments
            const isDirect = e.department_id != null && (e.sub_department_id == null || e.sub_department_id === e.department_id);
            const convType = isDirect ? (convDeptType.get(e.department_id) || null) : null;
            revenueByPatient.get(e.patient_id).push({ id: e.id, department_id: deptId, total_value: e.total_value || 0, revenueDate: parseRevenueDate(e.revenue_date), convType });
        }

        reportDatesByMr = new Map();
        for (const rep of reportsResult) {
            const d = parseReportDate(rep.report_date);
            if (!d || rep.mr_code == null) continue;
            const iso = toISODate(d);
            if (!reportDatesByMr.has(rep.mr_code)) reportDatesByMr.set(rep.mr_code, new Set());
            reportDatesByMr.get(rep.mr_code).add(iso);
        }

        mdtRows = dedupeMdtRows(mdtResult);

        loaded = true;
        loading = false;
    }

    function parseRevenueDate(value) {
        if (!value) return null;
        const s = String(value).slice(0, 10);
        return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
    }
    function daysAfter(from, to) {
        if (!from || !to) return null;
        const a = new Date(`${from}T00:00:00Z`), b = new Date(`${to}T00:00:00Z`);
        const n = Math.round((b - a) / 86400000);
        return Number.isFinite(n) ? n : null;
    }
    /* Direct revenue entries of a patient in the 4 target departments.
     * With a type and prescription dates given, revenue must be in the same
     * service type and inside that type's inclusive post-prescription window. */
    function targetRevenue(patientId, type, prescriptionDates) {
        const revs = revenueByPatient.get(patientId);
        if (!revs) return [];
        return revs.filter(e => {
            if (!e.convType || (type && STRICT_PER_TYPE_MATCH && e.convType !== type)) return false;
            if (!type || !prescriptionDates || !prescriptionDates.length) return true;
            const window = REVENUE_WINDOW_DAYS[type] ?? 0;
            return prescriptionDates.some(pd => {
                const delta = daysAfter(pd, e.revenueDate);
                return delta != null && delta >= 0 && delta <= window;
            });
        });
    }
    function matchedRevenueForPatient(patientId, mrCode, byType, datesByType) {
        const matched = new Map();
        for (const type of ['LAB', 'PA', 'SCAN', 'IR']) {
            const dates = datesByType[type]?.get(mrCode) || [];
            if (!dates.length) continue;
            for (const e of targetRevenue(patientId, type, dates)) {
                const key = e.id != null ? String(e.id) : `${e.department_id}|${e.revenueDate}|${e.total_value}`;
                matched.set(key, e);
            }
        }
        return Array.from(matched.values());
    }
    /* Conversion for ONE group of prescribed patients (all / daycare / outpatient).
     * A patient converts only when revenue is in the same service department and
     * in that service's date window after at least one prescription. */
    function computeConversion(prescribed, byType, datesByType) {
        let converted = 0, unmatched = 0;
        const deptConv = new Map();
        const matchedByMr = new Map();
        for (const mrCode of prescribed) {
            const patientId = patientMrToId.get(mrCode);
            if (patientId == null) { unmatched++; continue; }
            const revs = matchedRevenueForPatient(patientId, mrCode, byType, datesByType);
            if (!revs.length) continue;
            converted++;
            matchedByMr.set(mrCode, revs);
            const seenDept = new Set();
            for (const e of revs) {
                const deptId = e.department_id;
                if (deptId == null) continue;
                if (!deptConv.has(deptId)) deptConv.set(deptId, { patients: new Set(), revenue: 0 });
                const d = deptConv.get(deptId);
                d.revenue += e.total_value || 0;
                if (!seenDept.has(deptId)) { d.patients.add(mrCode); seenDept.add(deptId); }
            }
        }
        const deptConversionList = Array.from(deptConv.entries())
            .map(([deptId, d]) => ({ deptId, name: deptName(deptId), patients: d.patients.size, revenue: d.revenue, rate: pct(d.patients.size, prescribed.size) }))
            .sort((a, b) => b.patients - a.patients);
        const serviceTypeConversion = ['LAB', 'PA', 'SCAN', 'IR'].map(t => {
            const set = byType[t];
            let conv = 0;
            for (const mrCode of set) {
                const patientId = patientMrToId.get(mrCode);
                const dates = datesByType[t]?.get(mrCode) || [];
                if (patientId != null && targetRevenue(patientId, t, dates).length) conv++;
            }
            return { type: t, name: svcLabelBi(t), window: REVENUE_WINDOW_LABELS[t], prescribed: set.size, converted: conv, rate: pct(conv, set.size) };
        });
        return { prescribed: prescribed.size, converted, rate: pct(converted, prescribed.size), unmatched, deptConversionList, serviceTypeConversion, matchedByMr };
    }
    /* ── Core aggregation ── */
    function computeMetrics(rows, from, to) {
        let filtered = rows;
        if (from || to) {
            filtered = rows.filter(r => {
                const d = parseOrderDate(r.order_date);
                if (!d) return false;
                const iso = toISODate(d);
                if (from && iso < from) return false;
                if (to && iso > to) return false;
                return true;
            });
        }

        const orderSet = new Set();
        const patientSet = new Set();
        const byStatus = {};
        const byType = {};
        const byDay = new Map();    // date -> { total, byType:{} }
        const byPhysician = new Map(); // name -> {...}
        const byTest = new Map();  // test -> { count, byType:{}, physicians:Set }
        let cancelledCount = 0, registeredCount = 0, orderedCount = 0;
        const turnaroundDays = [];
        let scheduledCount = 0;
        let minDate = null, maxDate = null;
        const prescribedPatients = new Set(); // mr_codes with ≥1 non-cancelled line in period, in a real service type — the conversion denominator
        const prescribedByType = { LAB: new Set(), PA: new Set(), SCAN: new Set(), IR: new Set() };
        const prescribedDatesByType = { LAB: new Map(), PA: new Map(), SCAN: new Map(), IR: new Map() };
        const mkTypeSets = () => ({ LAB: new Set(), PA: new Set(), SCAN: new Set(), IR: new Set() });
        const mkTypeDates = () => ({ LAB: new Map(), PA: new Map(), SCAN: new Map(), IR: new Map() });
        const prescribedBySource = {
            daycare:    { all: new Set(), byType: mkTypeSets(), datesByType: mkTypeDates() },
            outpatient: { all: new Set(), byType: mkTypeSets(), datesByType: mkTypeDates() },
        };
        // Documentation compliance: for every non-cancelled Scan/IR order (NOT lab/pathology),
        // a medical_reports row for that patient dated the SAME DAY as order_date should exist.
        let docTotal = 0, docDocumented = 0;
        const docByType = { SCAN: { total: 0, documented: 0 }, IR: { total: 0, documented: 0 } };
        /* ── Raw per-service breakdown for the export ─────────────────────
         * One entry per investigations row — this table is already at
         * "one service per row" granularity (a patient prescribed 5 lab
         * tests at one appointment has 5 separate investigations rows), so
         * no fan-out is needed here; this just carries the same rows the
         * stats above are computed from, with the service-type label and
         * queue clinic attached, for the "Raw Data" export sheet. */
        const rawList = [];

        for (const r of filtered) {
            const dt = parseOrderDate(r.order_date);
            const dayKey = dt ? toISODate(dt) : 'Unknown Date';
            const physician = (r.requesting_physician || 'Unknown').trim() || 'Unknown';
            const type = serviceType(r.order_type, r.test_name);
            const status = r.status || 'Unknown';
            const test = (r.test_name || 'Unknown').trim() || 'Unknown';
            const clinic = (r.clinic || 'Unknown').trim() || 'Unknown';

            rawList.push({
                date: dayKey, mr: r.mr_code, clinic,
                serviceType: svcLabel(type), serviceTypeCode: type, source: SOURCE_LABELS[prescribingSource(r.clinic)],
                testName: test, status: statusLabel(status),
                physician, orderNumber: r.order_number,
            });

            if (r.order_number != null) orderSet.add(r.order_number);
            if (r.mr_code != null) patientSet.add(r.mr_code);

            byStatus[status] = (byStatus[status] || 0) + 1;
            byType[type] = (byType[type] || 0) + 1;
            if (isCancelled(status)) cancelledCount++;
            else if (isRegistered(status)) registeredCount++;
            else if (isOrdered(status)) orderedCount++;
            if (!isCancelled(status) && r.mr_code != null && type !== 'OTHER') {
                prescribedPatients.add(r.mr_code);
                prescribedByType[type].add(r.mr_code);
                if (dayKey !== 'Unknown Date') {
                    if (!prescribedDatesByType[type].has(r.mr_code)) prescribedDatesByType[type].set(r.mr_code, []);
                    prescribedDatesByType[type].get(r.mr_code).push(dayKey);
                }
                const srcSets = prescribedBySource[prescribingSource(r.clinic)];
                srcSets.all.add(r.mr_code);
                srcSets.byType[type].add(r.mr_code);
                if (dayKey !== 'Unknown Date') {
                    if (!srcSets.datesByType[type].has(r.mr_code)) srcSets.datesByType[type].set(r.mr_code, []);
                    srcSets.datesByType[type].get(r.mr_code).push(dayKey);
                }
            }

            // Documentation compliance — Scan/IR orders only, per the requirement that a
            // medical report must be filed the SAME DAY the service was prescribed.
            if (!isCancelled(status) && (type === 'SCAN' || type === 'IR') && dayKey !== 'Unknown Date') {
                const reportDates = reportDatesByMr.get(r.mr_code);
                const documented = !!(reportDates && reportDates.has(dayKey));
                docTotal++; docByType[type].total++;
                if (documented) { docDocumented++; docByType[type].documented++; }
            }

            if (!byDay.has(dayKey)) byDay.set(dayKey, { date: dayKey, total: 0, byType: {} });
            const dRec = byDay.get(dayKey);
            dRec.total++;
            dRec.byType[type] = (dRec.byType[type] || 0) + 1;

            if (!byPhysician.has(physician)) byPhysician.set(physician, {
                name: physician, total: 0, patients: new Set(), byType: {}, cancelled: 0,
                byDay: {}, tests: {}, firstDate: null, lastDate: null,
                scanIRTotal: 0, scanIRDocumented: 0,
            });
            const p = byPhysician.get(physician);
            p.total++;
            if (r.mr_code != null) p.patients.add(r.mr_code);
            p.byType[type] = (p.byType[type] || 0) + 1;
            if (isCancelled(status)) p.cancelled++;
            p.byDay[dayKey] = (p.byDay[dayKey] || 0) + 1;
            p.tests[test] = (p.tests[test] || 0) + 1;
            if (!isCancelled(status) && (type === 'SCAN' || type === 'IR') && dayKey !== 'Unknown Date') {
                p.scanIRTotal++;
                const reportDates = reportDatesByMr.get(r.mr_code);
                if (reportDates && reportDates.has(dayKey)) p.scanIRDocumented++;
            }
            if (dayKey !== 'Unknown Date') {
                if (!p.firstDate || dayKey < p.firstDate) p.firstDate = dayKey;
                if (!p.lastDate || dayKey > p.lastDate) p.lastDate = dayKey;
            }

            if (!byTest.has(test)) byTest.set(test, { name: test, count: 0, byType: {}, physicians: new Set() });
            const tRec = byTest.get(test);
            tRec.count++;
            tRec.byType[type] = (tRec.byType[type] || 0) + 1;
            tRec.physicians.add(physician);

            if (dayKey !== 'Unknown Date') {
                if (!minDate || dayKey < minDate) minDate = dayKey;
                if (!maxDate || dayKey > maxDate) maxDate = dayKey;
            }

            const schedDt = parseOrderDateTime(r.schedule_date);
            if (schedDt && dt) {
                scheduledCount++;
                turnaroundDays.push((schedDt - dt) / 86400000);
            }
        }

        const dayList = Array.from(byDay.values()).sort((a, b) => a.date < b.date ? -1 : 1);
        const physicianList = Array.from(byPhysician.values()).map(p => ({
            ...p, docRate: p.scanIRTotal > 0 ? pct(p.scanIRDocumented, p.scanIRTotal) : null,
        }));
        const testList = Array.from(byTest.values()).sort((a, b) => b.count - a.count);

        const calendarDays = (minDate && maxDate)
            ? Math.max(1, Math.round((new Date(maxDate) - new Date(minDate)) / 86400000) + 1)
            : 1;

        // Working days = calendar days minus Fridays minus NATIONAL_HOLIDAYS —
        // same rule as the revenue dashboard. Use the selected period's
        // [from,to] when one was given (explicit period filter); otherwise
        // fall back to the actual min/max dates seen in the data (period='all').
        const workingDays = (from && to) ? computeWorkingDays(from, to, state.compareNormalization)
            : (minDate && maxDate) ? computeWorkingDays(minDate, maxDate, state.compareNormalization)
            : 1;

        turnaroundDays.sort((a, b) => a - b);
        const taAvg = turnaroundDays.length ? turnaroundDays.reduce((a, b) => a + b, 0) / turnaroundDays.length : null;
        const taMedian = turnaroundDays.length ? turnaroundDays[Math.floor(turnaroundDays.length / 2)] : null;
        const taMin = turnaroundDays.length ? turnaroundDays[0] : null;
        const taMax = turnaroundDays.length ? turnaroundDays[turnaroundDays.length - 1] : null;

        /* ── Conversion tracking: prescription → order → department → revenue ──
         * For every patient with ≥1 non-cancelled prescribed line in this
         * period, check whether patients.mr_code → patients.id →
         * revenue_entries.patient_id resolves to ANY non-refunded revenue
         * entry on record. This is a PATIENT-level match (revenue_entries has
         * no order_number to tie a specific test to a specific bill), so
         * "converted" means "this prescribing patient went on to generate
         * revenue somewhere" rather than a guaranteed 1:1 order→bill link.
         * Department breakdown attributes each converted patient's revenue
         * to whichever department(s) it actually landed in. */
        const conversion = {
            all:        computeConversion(prescribedPatients, prescribedByType, prescribedDatesByType),
            daycare:    computeConversion(prescribedBySource.daycare.all, prescribedBySource.daycare.byType, prescribedBySource.daycare.datesByType),
            outpatient: computeConversion(prescribedBySource.outpatient.all, prescribedBySource.outpatient.byType, prescribedBySource.outpatient.datesByType),
        };
        // Billing-department rows merged across the two sources (only the 4 target departments can appear)
        const billMap = new Map();
        for (const src of ['daycare', 'outpatient']) {
            for (const d of conversion[src].deptConversionList) {
                if (!billMap.has(d.deptId)) billMap.set(d.deptId, { deptId: d.deptId, name: d.name, daycare: null, outpatient: null });
                billMap.get(d.deptId)[src] = d;
            }
        }
        const deptConversionList = Array.from(billMap.values()).sort((a, b) =>
            ((b.daycare?.patients || 0) + (b.outpatient?.patients || 0)) - ((a.daycare?.patients || 0) + (a.outpatient?.patients || 0)));
        const convertedPatientCount = conversion.all.converted;
        const conversionRate = conversion.all.rate;
        const unmatchedMrCount = { total: conversion.all.unmatched };
        const serviceTypeConversion = conversion.all.serviceTypeConversion; // legacy combined view

        const docByTypeList = ['SCAN', 'IR'].map(t => ({
            type: t, name: svcLabelBi(t), total: docByType[t].total, documented: docByType[t].documented,
            rate: pct(docByType[t].documented, docByType[t].total),
        }));

        return {
            total: filtered.length,
            totalOrders: orderSet.size,
            uniquePatients: patientSet.size,
            distinctPhysicians: byPhysician.size,
            distinctTests: byTest.size,
            byStatus, byType, dayList, physicianList, testList,
            cancelledCount, registeredCount, orderedCount,
            cancelRate: pct(cancelledCount, filtered.length),
            avgPerDay: filtered.length / calendarDays,
            avgPerWorkingDay: filtered.length / workingDays,
            calendarDays, workingDays, minDate, maxDate,
            scheduledCount, taAvg, taMedian, taMin, taMax,
            prescribedPatientCount: prescribedPatients.size,
            convertedPatientCount, conversionRate,
            unmatchedMrCount: unmatchedMrCount.total,
            deptConversionList, serviceTypeConversion, prescribedByType, prescribedDatesByType,
            conversion, prescribedBySource,
            docTotal, docDocumented, docRate: pct(docDocumented, docTotal), docByTypeList,
            rawList,
        };
    }

    /* ── MDT intervention-request aggregation — same shape/conventions as
     * computeMetrics() above (working-day normalization, same-day
     * documentation crosslink), scoped to mdt_forms.outcome text that
     * classifyIntervention() flags as requesting one of the tracked
     * intervention services. A single MDT row can request more than one
     * service (e.g. "Portacath insertion + Clipping"), in which case it
     * contributes to each matched category independently. */
    function computeMdtMetrics(rows, from, to) {
        let filtered = rows;
        if (from || to) {
            filtered = rows.filter(r => {
                const d = parseReportDate(r.mdt_date);
                if (!d) return false;
                const iso = toISODate(d);
                if (from && iso < from) return false;
                if (to && iso > to) return false;
                return true;
            });
        }

        const byCategory = {}; // code -> { total, documented }
        const byDay = new Map(); // date -> { total, byCategory:{} }
        const byClinic = new Map(); // clinic -> { name, total, documented, byCategory:{} }
        let totalMdtForms = filtered.length;
        let totalRequestRows = 0; // rows with ≥1 intervention match
        let totalRequestInstances = 0; // sum across categories (a row can count in >1)
        let totalDocumented = 0; // instance-level documented count
        let minDate = null, maxDate = null;
        const portacath = { total: 0, documented: 0 };

        for (const r of filtered) {
            const hits = classifyIntervention(r.outcome);
            if (!hits.length) continue;
            totalRequestRows++;

            const dt = parseReportDate(r.mdt_date);
            const dayKey = dt ? toISODate(dt) : 'Unknown Date';
            const clinic = (r.clinic || 'Unknown').trim() || 'Unknown';
            const reportDates = reportDatesByMr.get(r.mr_code);
            const documentedThisRow = !!(reportDates && dayKey !== 'Unknown Date' && reportDates.has(dayKey));

            if (dayKey !== 'Unknown Date') {
                if (!minDate || dayKey < minDate) minDate = dayKey;
                if (!maxDate || dayKey > maxDate) maxDate = dayKey;
            }
            if (!byDay.has(dayKey)) byDay.set(dayKey, { date: dayKey, total: 0, byCategory: {} });
            const dRec = byDay.get(dayKey);

            if (!byClinic.has(clinic)) byClinic.set(clinic, { name: clinic, total: 0, documented: 0, byCategory: {} });
            const cRec = byClinic.get(clinic);
            cRec.total++;
            if (documentedThisRow) cRec.documented++;

            for (const code of hits) {
                totalRequestInstances++;
                if (documentedThisRow) totalDocumented++;
                if (!byCategory[code]) byCategory[code] = { total: 0, documented: 0 };
                byCategory[code].total++;
                if (documentedThisRow) byCategory[code].documented++;
                dRec.byCategory[code] = (dRec.byCategory[code] || 0) + 1;
                cRec.byCategory[code] = (cRec.byCategory[code] || 0) + 1;
                if (code === 'PORTACATH') {
                    portacath.total++;
                    if (documentedThisRow) portacath.documented++;
                }
            }
            dRec.total++;
        }

        const dayList = Array.from(byDay.values()).sort((a, b) => a.date < b.date ? -1 : 1);
        const clinicList = Array.from(byClinic.values()).map(c => ({ ...c, docRate: pct(c.documented, c.total) }));

        const workingDays = (from && to) ? computeWorkingDays(from, to, state.compareNormalization)
            : (minDate && maxDate) ? computeWorkingDays(minDate, maxDate, state.compareNormalization)
            : 1;

        const categoryList = Object.entries(byCategory)
            .map(([code, v]) => ({ code, name: INTERVENTION_TYPES[code] || code, total: v.total, documented: v.documented, rate: pct(v.documented, v.total) }))
            .sort((a, b) => b.total - a.total);

        return {
            totalMdtForms, totalRequestRows, totalRequestInstances, totalDocumented,
            docRate: pct(totalDocumented, totalRequestInstances),
            portacathTotal: portacath.total, portacathDocumented: portacath.documented,
            portacathRate: pct(portacath.documented, portacath.total),
            categoryList, dayList, clinicList,
            workingDays, minDate, maxDate,
            requestsPerWorkingDay: totalRequestInstances / workingDays,
        };
    }

    function clinicComparator(col, dir) {
        const mul = dir === 'asc' ? 1 : -1;
        return (a, b) => {
            let va, vb;
            switch (col) {
                case 'name': return mul * a.name.localeCompare(b.name);
                case 'documented': va = a.documented; vb = b.documented; break;
                case 'docRate': va = a.docRate; vb = b.docRate; break;
                case 'total': default: va = a.total; vb = b.total; break;
            }
            return mul * (va - vb);
        };
    }

    function physicianComparator(col, dir) {
        const mul = dir === 'asc' ? 1 : -1;
        return (a, b) => {
            let va, vb;
            switch (col) {
                case 'name': va = a.name; vb = b.name; return mul * va.localeCompare(vb);
                case 'patients': va = a.patients.size; vb = b.patients.size; break;
                case 'cancelRate': va = pct(a.cancelled, a.total); vb = pct(b.cancelled, b.total); break;
                case 'LAB': case 'PA': case 'SCAN': case 'IR': va = a.byType[col] || 0; vb = b.byType[col] || 0; break;
                case 'docRate': va = a.docRate == null ? -1 : a.docRate; vb = b.docRate == null ? -1 : b.docRate; break;
                case 'total': default: va = a.total; vb = b.total; break;
            }
            return mul * (va - vb);
        };
    }

    /* ═══════════════════════════ RENDER: SHELL ═══════════════════════════ */
    function renderShell() {
        const section = document.getElementById('prescribingDashboardSection');
        if (!section) return;
        const { from, to } = getDateRange();
        const pLabels = { today: 'Today', week: 'Last 7 Days', month: 'This Month', quarter: 'Last 90 Days', all: 'All Time', custom: 'Custom' };
        const periodText = state.period === 'all' ? 'Full archive' : `${from} → ${to}`;

        section.innerHTML = `
<style>
.pd-kpi{transition:transform .15s,box-shadow .15s;cursor:default}
.pd-kpi:hover{transform:translateY(-3px);box-shadow:0 8px 25px rgba(0,0,0,.15)}
.pd-pill{transition:all .12s;cursor:pointer}
.pd-pill.p-active{background:#6366f1;color:#fff;border-color:#6366f1}
.pd-section-hdr{background:linear-gradient(135deg,#6366f1 0%,#8b5cf6 100%);color:#fff;border-radius:12px 12px 0 0;padding:12px 16px}
.pd-section-hdr-amber{background:linear-gradient(135deg,#f59e0b 0%,#d97706 100%);color:#fff;border-radius:12px 12px 0 0;padding:12px 16px}
.pd-section-hdr-emerald{background:linear-gradient(135deg,#10b981 0%,#059669 100%);color:#fff;border-radius:12px 12px 0 0;padding:12px 16px}
.pd-section-hdr-slate{background:linear-gradient(135deg,#475569 0%,#1e293b 100%);color:#fff;border-radius:12px 12px 0 0;padding:12px 16px}
.pd-row{cursor:pointer;transition:background .1s}
.pd-row:hover{background:#f8fafc}
.pd-sort{cursor:pointer;user-select:none}
.pd-sort:hover{color:#4f46e5}
.pd-rot{transform:rotate(180deg)}
.pd-svc-row{cursor:pointer;transition:background .1s}
.pd-svc-row:hover{background:#f0fdf4}
</style>

<!-- ══ HEADER ══ -->
<div class="flex flex-wrap gap-3 items-start justify-between mb-3">
    <div>
        <h2 class="text-2xl font-bold text-gray-800 flex items-center gap-2">
            <span class="inline-block w-1 h-7 rounded-full bg-indigo-500"></span>
            Prescribing Dashboard
        </h2>
        <p class="text-xs text-gray-400 mt-1 ml-3">Investigations · Period: <strong>${periodText}</strong></p>
    </div>
    <div class="flex flex-wrap gap-2 items-center">
        ${Object.entries(pLabels).map(([p, l]) => `
        <button onclick="window._pd.setPeriod('${p}')"
            class="pd-pill px-4 py-1.5 rounded-full text-sm font-medium bg-white shadow-sm border border-gray-200 text-gray-600 ${state.period === p ? 'p-active' : ''}">
            ${l}</button>`).join('')}
        <div id="pdCustomRange" class="${state.period === 'custom' ? 'flex' : 'hidden'} gap-1 items-center">
            <input type="date" id="pdFrom" value="${from || ''}" onchange="window._pd.setCustom()" class="text-xs border border-gray-300 rounded px-2 py-1.5 shadow-sm"/>
            <span class="text-gray-400 text-xs">—</span>
            <input type="date" id="pdTo" value="${to || ''}" onchange="window._pd.setCustom()" class="text-xs border border-gray-300 rounded px-2 py-1.5 shadow-sm"/>
        </div>
        <button onclick="window._pd.refresh()" class="px-4 py-1.5 rounded-full text-sm font-medium bg-indigo-600 text-white hover:bg-indigo-700 flex items-center gap-1 shadow-sm">
            <i class="ri-refresh-line"></i> Refresh</button>
        <button onclick="window._pd.toggleCompare()"
            class="px-4 py-1.5 rounded-full text-sm font-medium flex items-center gap-1 shadow-sm border ${state.compareMode ? 'bg-rose-600 text-white border-rose-700 hover:bg-rose-700' : 'bg-white text-rose-600 border-rose-300 hover:bg-rose-50'}">
            <i class="ri-scales-3-line"></i> Compare Periods</button>
        <button id="pdExportBtn" onclick="window._pd.exportExcel()" class="px-4 py-1.5 rounded-full text-sm font-medium bg-emerald-600 text-white hover:bg-emerald-700 flex items-center gap-1 shadow-sm">
            <i class="ri-file-excel-2-line"></i> Export Excel</button>
    </div>
</div>

<!-- ══ COMPARE INPUTS ══ -->
${state.compareMode ? `
<div class="bg-rose-50 border border-rose-200 rounded-xl p-4 mb-4">
    <p class="text-xs text-rose-700 font-bold uppercase tracking-wide mb-3 flex items-center gap-1">
        <i class="ri-scales-3-line"></i> Select Two Periods to Compare
    </p>
    <div class="grid grid-cols-1 lg:grid-cols-2 gap-3">
        <div class="bg-white rounded-lg p-3 border border-indigo-200">
            <p class="text-xs text-indigo-600 font-semibold mb-2 uppercase tracking-wide">Period A (${A_IS_CURRENT ? 'current' : 'baseline'})</p>
            <div class="flex gap-2 items-center flex-wrap">
                <input type="date" id="pdCmpFromA" value="${state.cmpA.from || ''}" class="text-xs border border-gray-300 rounded px-2 py-1.5 shadow-sm"/>
                <span class="text-gray-400 text-xs">—</span>
                <input type="date" id="pdCmpToA" value="${state.cmpA.to || ''}" class="text-xs border border-gray-300 rounded px-2 py-1.5 shadow-sm"/>
            </div>
        </div>
        <div class="bg-white rounded-lg p-3 border border-rose-200">
            <p class="text-xs text-rose-600 font-semibold mb-2 uppercase tracking-wide">Period B (${A_IS_CURRENT ? 'baseline' : 'current'})</p>
            <div class="flex gap-2 items-center flex-wrap">
                <input type="date" id="pdCmpFromB" value="${state.cmpB.from || ''}" class="text-xs border border-gray-300 rounded px-2 py-1.5 shadow-sm"/>
                <span class="text-gray-400 text-xs">—</span>
                <input type="date" id="pdCmpToB" value="${state.cmpB.to || ''}" class="text-xs border border-gray-300 rounded px-2 py-1.5 shadow-sm"/>
            </div>
        </div>
    </div>
    <div class="flex flex-wrap gap-3 items-center mt-3">
        <label class="text-xs text-gray-600 font-medium">Normalize as
            <select id="pdCompareNorm" onchange="window._pd.setCompareNormalization(this.value)" class="ml-1 text-xs border border-gray-300 rounded px-2 py-1.5 bg-white">
                <option value="outpatient" ${state.compareNormalization === 'outpatient' ? 'selected' : ''}>Outpatient — Fridays + national holidays excluded</option>
                <option value="daycare" ${state.compareNormalization === 'daycare' ? 'selected' : ''}>Daycare — Fridays excluded only</option>
            </select>
        </label>
        <button onclick="window._pd.runCompare()" class="px-4 py-2 rounded-lg bg-rose-600 text-white text-sm font-semibold hover:bg-rose-700 shadow-sm flex items-center gap-1">
            <i class="ri-bar-chart-grouped-line"></i> Run Comparison</button>
        <p class="text-xs text-gray-500">All comparison rates use the selected outpatient/daycare working-day divisor; totals remain unchanged.</p>
    </div>
</div>
<div id="pdCompare"></div>` : ''}

<!-- ══ CONTEXT STRIP ══ -->
<div class="flex flex-wrap gap-4 text-xs text-gray-500 mb-5 ml-3">
    <span><i class="ri-file-text-line"></i> ${overview.medicalReports != null ? fmt(overview.medicalReports) : '—'} medical reports on file</span>
    <span><i class="ri-team-line"></i> ${overview.mdt != null ? fmt(overview.mdt) : '—'} MDT sessions on file</span>
</div>

<!-- ══ KPIs ══ -->
<div class="bg-white rounded-xl shadow-sm overflow-hidden mb-5">
    <div class="pd-section-hdr flex items-center gap-2">
        <i class="ri-dashboard-3-line text-white/80"></i>
        <span class="font-bold">Key Performance Indicators</span>
        <span class="text-xs opacity-70 ml-2">Overall summary for the selected period</span>
    </div>
    <div id="pdKPIs" class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-9 gap-3 p-4">
        <div class="col-span-full text-center text-gray-400 py-6 animate-pulse">Loading data…</div>
    </div>
</div>

<!-- ══ DAILY TREND ══ -->
<div class="bg-white rounded-xl shadow-sm overflow-hidden mb-4">
    <div class="pd-section-hdr-emerald flex items-center gap-2">
        <i class="ri-line-chart-line text-white/80"></i>
        <span class="font-bold">Daily Trend</span>
        <span class="text-xs opacity-70">Investigations ordered per day, split by service type</span>
    </div>
    <div class="p-4"><canvas id="pdTrend" height="90"></canvas></div>
</div>

<!-- ══ STATUS / TYPE BREAKDOWN ══ -->
<div class="grid grid-cols-1 lg:grid-cols-2 gap-4 mb-4">
    <div class="bg-white rounded-xl shadow-sm overflow-hidden">
        <div class="pd-section-hdr flex items-center gap-2">
            <i class="ri-flag-2-line text-white/80"></i>
            <span class="font-bold">By Status</span>
        </div>
        <div class="p-4 flex gap-4 items-center">
            <div style="width:150px;height:150px;flex-shrink:0"><canvas id="pdStatusChart"></canvas></div>
            <div id="pdStatusLegend" class="flex-1 text-sm"></div>
        </div>
    </div>
    <div class="bg-white rounded-xl shadow-sm overflow-hidden">
        <div class="pd-section-hdr-amber flex items-center gap-2">
            <i class="ri-flask-line text-white/80"></i>
            <span class="font-bold">By Service Type</span>
        </div>
        <div class="p-4 flex gap-4 items-center">
            <div style="width:150px;height:150px;flex-shrink:0"><canvas id="pdTypeChart"></canvas></div>
            <div id="pdTypeLegend" class="flex-1 text-sm"></div>
        </div>
    </div>
</div>

<!-- ══ TURNAROUND ══ -->
<div class="bg-white rounded-xl shadow-sm overflow-hidden mb-4">
    <div class="pd-section-hdr-slate flex items-center gap-2">
        <i class="ri-timer-line text-white/80"></i>
        <span class="font-bold">Scheduling Turnaround</span>
        <span class="text-xs opacity-70">Order date → schedule date, only for orders that have a schedule date</span>
    </div>
    <div id="pdTurnaround" class="grid grid-cols-2 md:grid-cols-5 gap-3 p-4"></div>
</div>

<!-- ══ CONVERSION BY INVESTIGATION-PROVIDING DEPARTMENT ══ -->
<div class="bg-white rounded-xl shadow-sm overflow-hidden mb-4">
    <div class="pd-section-hdr-emerald flex items-center gap-2">
        <i class="ri-exchange-dollar-line text-white/80"></i>
        <span class="font-bold">Conversion by Department</span>
        <span class="text-xs opacity-70">Prescribed → billed, split Daycare (Day care + Daycare Pharmacy) vs Outpatient · only same-service direct revenue within the allowed window counts: Lab 0–7 days; Scan, Intervention Radiology, Pathology 0–20 days · click a row for detail</span>
    </div>
    <div id="pdConvNote" class="px-4 pt-3 text-xs text-amber-600 hidden"></div>
    <div class="overflow-x-auto p-4">
        <table class="w-full text-sm">
            <thead>
                <tr class="text-xs text-gray-500 font-semibold">
                    <th class="pb-1"></th>
                    <th colspan="3" class="pb-1 text-center text-fuchsia-600 border-b border-fuchsia-200">Daycare</th>
                    <th colspan="3" class="pb-1 text-center text-pink-600 border-b border-pink-200">Outpatient</th>
                </tr>
                <tr class="text-xs text-gray-400 font-semibold border-b">
                    <th class="pb-1.5 text-left">Department</th>
                    <th class="pb-1.5 text-right">Prescribed</th>
                    <th class="pb-1.5 text-right">Converted</th>
                    <th class="pb-1.5 text-right">Rate</th>
                    <th class="pb-1.5 text-right">Prescribed</th>
                    <th class="pb-1.5 text-right">Converted</th>
                    <th class="pb-1.5 text-right">Rate</th>
                </tr>
            </thead>
            <tbody id="pdSvcConvTable"><tr><td colspan="7" class="text-center text-gray-400 py-4">Loading…</td></tr></tbody>
        </table>
    </div>
    <div id="pdSvcConvDrill" class="hidden border-t border-gray-100 bg-gray-50 p-4"></div>

    <!-- ══ Billing-department detail (secondary view, collapsible) ══ -->
    <div class="border-t border-gray-100">
        <button onclick="window._pd.toggleCard('pdBillDept')" class="w-full flex items-center justify-between px-4 py-2.5 text-xs font-semibold text-gray-500 hover:bg-gray-50">
            <span><i class="ri-building-2-line"></i>&nbsp; Where did that revenue land? (direct entries in the 4 departments)</span>
            <i id="pdBillDeptChev" class="ri-arrow-down-s-line transition-transform"></i>
        </button>
        <div id="pdBillDeptBody" class="hidden grid grid-cols-1 lg:grid-cols-2 gap-4 p-4 pt-0">
            <div><canvas id="pdConvChart" height="220"></canvas></div>
            <div class="overflow-x-auto">
                <table class="w-full text-sm">
                    <thead><tr class="text-xs text-gray-400 font-semibold border-b">
                        <th class="pb-1.5 text-left">Billing Department</th>
                        <th class="pb-1.5 text-right">Daycare Patients</th>
                        <th class="pb-1.5 text-right">Daycare Rate</th>
                        <th class="pb-1.5 text-right">Outpatient Patients</th>
                        <th class="pb-1.5 text-right">Outpatient Rate</th>
                        <th class="pb-1.5 text-right">Revenue (EGP)</th>
                    </tr></thead>
                    <tbody id="pdConvTable"><tr><td colspan="6" class="text-center text-gray-400 py-4">Loading…</td></tr></tbody>
                </table>
            </div>
        </div>
    </div>
</div>

<!-- ══ DOCUMENTATION COMPLIANCE (Scan/IR ↔ medical_reports crosslink) ══ -->
<div class="bg-white rounded-xl shadow-sm overflow-hidden mb-4">
    <button onclick="window._pd.toggleCard('pdDoc')" class="w-full pd-section-hdr-slate flex items-center gap-2 text-left">
        <i class="ri-file-shield-2-line text-white/80"></i>
        <span class="font-bold">Documentation Compliance</span>
        <span class="text-xs opacity-70">Scan &amp; Intervention Radiology orders only — does a medical report exist for the same day it was prescribed?</span>
        <i id="pdDocChev" class="ri-arrow-down-s-line ml-auto transition-transform text-white/80"></i>
    </button>
    <div id="pdDocBody" class="p-4">
        <div id="pdDocSummary" class="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-4"></div>
        <p class="text-xs text-gray-500 font-semibold uppercase tracking-wide mb-2">Physician Documentation Rate — see the "Doc %" column in the table below, sortable</p>
    </div>
</div>

<!-- ══ PHYSICIAN TABLE ══ -->
<div class="bg-white rounded-xl shadow-sm overflow-hidden mb-4">
    <div class="pd-section-hdr flex flex-wrap gap-3 items-center justify-between">
        <div class="flex items-center gap-2">
            <i class="ri-user-star-line text-white/80"></i>
            <span class="font-bold">By Requesting Physician</span>
            <span class="text-xs opacity-70">Click a row to drill into that physician's activity · "Doc %" = same-day medical report rate for their Scan/IR orders</span>
        </div>
        <input id="pdPhysicianSearch" type="text" placeholder="Search physician…" oninput="window._pd.filterPhysicians(this.value)"
            class="text-xs border-0 rounded-full px-3 py-1.5 shadow-sm text-gray-700 w-48"/>
    </div>
    <div class="overflow-x-auto p-4">
        <table class="w-full text-sm">
            <thead><tr class="text-xs text-gray-400 font-semibold border-b">
                <th class="pb-1.5 text-left pd-sort" onclick="window._pd.sortPhysicians('name')">Physician</th>
                <th class="pb-1.5 text-right pd-sort" onclick="window._pd.sortPhysicians('total')">Total</th>
                <th class="pb-1.5 text-right pd-sort" onclick="window._pd.sortPhysicians('patients')">Patients</th>
                <th class="pb-1.5 text-right pd-sort" onclick="window._pd.sortPhysicians('LAB')">Lab</th>
                <th class="pb-1.5 text-right pd-sort" onclick="window._pd.sortPhysicians('PA')">Path</th>
                <th class="pb-1.5 text-right pd-sort" onclick="window._pd.sortPhysicians('SCAN')">Scan</th>
                <th class="pb-1.5 text-right pd-sort" onclick="window._pd.sortPhysicians('IR')">IR</th>
                <th class="pb-1.5 text-right pd-sort" onclick="window._pd.sortPhysicians('docRate')">Doc %</th>
                <th class="pb-1.5 text-right pd-sort" onclick="window._pd.sortPhysicians('cancelRate')">Cancel %</th>
            </tr></thead>
            <tbody id="pdPhysicianTable"><tr><td colspan="9" class="text-center text-gray-400 py-4">Loading…</td></tr></tbody>
        </table>
    </div>
</div>

<!-- ══ DEEP DIVE ══ -->
<div id="pdDeep" class="hidden bg-white rounded-xl shadow-sm overflow-hidden mb-4 border-2 border-indigo-400">
    <div class="pd-section-hdr flex justify-between items-center">
        <div class="flex items-center gap-2">
            <i class="ri-search-eye-line text-white/80"></i>
            <span id="pdDeepTitle" class="font-bold">Physician Detail</span>
        </div>
        <button onclick="window._pd.closeDeep()" class="text-white/70 hover:text-white text-xl leading-none px-2">&times; Close</button>
    </div>
    <div id="pdDeepBody" class="p-4"></div>
</div>

<!-- ══ TOP TESTS ══ -->
<div class="bg-white rounded-xl shadow-sm overflow-hidden">
    <div class="pd-section-hdr-amber flex flex-wrap gap-3 items-center justify-between">
        <div class="flex items-center gap-2">
            <i class="ri-test-tube-line text-white/80"></i>
            <span class="font-bold">Top Tests</span>
            <span class="text-xs opacity-70">Most frequently ordered tests in this period</span>
        </div>
        <input id="pdTestSearch" type="text" placeholder="Search test…" oninput="window._pd.filterTests(this.value)"
            class="text-xs border-0 rounded-full px-3 py-1.5 shadow-sm text-gray-700 w-48"/>
    </div>
    <div class="overflow-x-auto p-4">
        <table class="w-full text-sm">
            <thead><tr class="text-xs text-gray-400 font-semibold border-b">
                <th class="pb-1.5 text-left">Test</th>
                <th class="pb-1.5 text-left">Type</th>
                <th class="pb-1.5 text-right">Count</th>
                <th class="pb-1.5 text-right">Distinct Physicians</th>
                <th class="pb-1.5 text-right">Share</th>
            </tr></thead>
            <tbody id="pdTestTable"><tr><td colspan="5" class="text-center text-gray-400 py-4">Loading…</td></tr></tbody>
        </table>
    </div>
</div>

<!-- ══ MDT INTERVENTION REQUESTS ══ -->
<div class="bg-white rounded-xl shadow-sm overflow-hidden mt-4">
    <div class="pd-section-hdr flex items-center gap-2">
        <i class="ri-file-list-2-line text-white/80"></i>
        <span class="font-bold">MDT Intervention Requests</span>
        <span class="text-xs opacity-70">Intervention services (Porta-Cath, clip markers, etc.) requested in MDT outcomes, and whether a same-day medical report backs the request</span>
    </div>
    <p class="text-xs text-gray-400 px-4 pt-3">Detected by keyword pattern from free-text outcomes — a request that's phrased unusually could be missed. Porta-Cath detection specifically requires "port" immediately followed by "cath" (allowing typos/spacing), so it does not fire on the unrelated "PORT to &lt;site&gt;" radiotherapy-portal phrasing.</p>
    <div id="pdMdtKPIs" class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3 p-4">
        <div class="col-span-full text-center text-gray-400 py-6 animate-pulse">Loading data…</div>
    </div>
    <div class="grid grid-cols-1 lg:grid-cols-2 gap-4 px-4 pb-4">
        <div class="border border-gray-100 rounded-xl p-3">
            <p class="text-xs text-gray-500 font-semibold uppercase tracking-wide mb-2">Requests Over Time</p>
            <canvas id="pdMdtTrend" height="140"></canvas>
        </div>
        <div class="border border-gray-100 rounded-xl p-3">
            <p class="text-xs text-gray-500 font-semibold uppercase tracking-wide mb-2">By Intervention Type</p>
            <div class="flex gap-4 items-center">
                <div style="width:130px;height:130px;flex-shrink:0"><canvas id="pdMdtCatChart"></canvas></div>
                <div id="pdMdtCatLegend" class="flex-1 text-sm"></div>
            </div>
        </div>
    </div>
    <div class="border-t border-gray-100 flex flex-wrap gap-3 items-center justify-between px-4 py-2.5">
        <div class="flex items-center gap-2 text-xs font-semibold text-gray-500">
            <i class="ri-hospital-line"></i>&nbsp; By Requesting Clinic — click a column header to sort
        </div>
        <input id="pdMdtClinicSearch" type="text" placeholder="Search clinic…" oninput="window._pd.filterMdtClinics(this.value)"
            class="text-xs border-0 rounded-full px-3 py-1.5 shadow-sm bg-gray-50 text-gray-700 w-48"/>
    </div>
    <div class="overflow-x-auto p-4 pt-0">
        <table class="w-full text-sm">
            <thead><tr class="text-xs text-gray-400 font-semibold border-b">
                <th class="pb-1.5 text-left pd-sort" onclick="window._pd.sortMdtClinics('name')">Clinic</th>
                <th class="pb-1.5 text-right pd-sort" onclick="window._pd.sortMdtClinics('total')">Requests</th>
                <th class="pb-1.5 text-right pd-sort" onclick="window._pd.sortMdtClinics('documented')">Documented</th>
                <th class="pb-1.5 text-right pd-sort" onclick="window._pd.sortMdtClinics('docRate')">Doc %</th>
            </tr></thead>
            <tbody id="pdMdtClinicTable"><tr><td colspan="4" class="text-center text-gray-400 py-4">Loading…</td></tr></tbody>
        </table>
    </div>
</div>`;
    }

    /* ═══════════════════════════ RENDER: KPIs ═══════════════════════════ */
    function renderKPIs(m) {
        const el = document.getElementById('pdKPIs');
        if (!el) return;
        const tiles = [
            { icon: 'ri-flask-fill', bg: 'from-indigo-500 to-indigo-700', val: fmt(m.total), unit: `investigations · ${fmtF(m.avgPerWorkingDay)}/working day`, label: 'Total Investigations' },
            { icon: 'ri-file-list-3-fill', bg: 'from-violet-500 to-violet-700', val: fmt(m.totalOrders), unit: `distinct orders ${wdTag(m.totalOrders, m.workingDays)}`, label: 'Total Orders' },
            { icon: 'ri-user-heart-fill', bg: 'from-emerald-500 to-emerald-700', val: fmt(m.uniquePatients), unit: `unique MR codes ${wdTag(m.uniquePatients, m.workingDays)}`, label: 'Unique Patients' },
            { icon: 'ri-user-star-fill', bg: 'from-teal-500 to-teal-700', val: fmt(m.distinctPhysicians), unit: 'requesting', label: 'Distinct Physicians' },
            { icon: 'ri-test-tube-fill', bg: 'from-cyan-500 to-cyan-700', val: fmt(m.distinctTests), unit: 'distinct tests', label: 'Test Variety' },
            { icon: 'ri-check-double-line', bg: 'from-amber-500 to-amber-700', val: fmt(m.registeredCount), unit: `${pct(m.registeredCount, m.total).toFixed(1)}% of total`, label: 'Registered' },
            { icon: 'ri-close-circle-line', bg: m.cancelledCount > 0 ? 'from-rose-500 to-rose-700' : 'from-gray-400 to-gray-600', val: fmt(m.cancelledCount), unit: `${m.cancelRate.toFixed(1)}% cancel rate`, label: 'Cancelled' },
            { icon: 'ri-capsule-fill', bg: 'from-fuchsia-500 to-fuchsia-700', val: `${m.conversion.daycare.rate.toFixed(1)}%`, unit: `${fmt(m.conversion.daycare.converted)} of ${fmt(m.conversion.daycare.prescribed)} daycare patients billed`, label: 'Daycare Conversion' },
            { icon: 'ri-exchange-dollar-line', bg: 'from-pink-500 to-pink-700', val: `${m.conversion.outpatient.rate.toFixed(1)}%`, unit: `${fmt(m.conversion.outpatient.converted)} of ${fmt(m.conversion.outpatient.prescribed)} outpatient patients billed`, label: 'Outpatient Conversion' },
            { icon: 'ri-file-shield-2-line', bg: m.docRate >= 90 ? 'from-emerald-500 to-emerald-700' : m.docRate >= 60 ? 'from-amber-500 to-amber-700' : 'from-rose-500 to-rose-700', val: `${m.docRate.toFixed(1)}%`, unit: `${fmt(m.docDocumented)} of ${fmt(m.docTotal)} Scan/IR orders documented`, label: 'Same-Day Report Documentation' },
        ];
        el.innerHTML = tiles.map(t => `
            <div class="pd-kpi bg-gradient-to-br ${t.bg} text-white rounded-xl p-4 shadow-sm">
                <i class="${t.icon} text-2xl opacity-70 block mb-2"></i>
                <div class="text-xl font-bold leading-tight">${t.val}</div>
                <div class="text-xs opacity-60 mt-0.5">${t.unit}</div>
                <div class="text-xs opacity-80 mt-2 font-medium">${t.label}</div>
            </div>`).join('');
    }

    function renderTurnaround(m) {
        const el = document.getElementById('pdTurnaround');
        if (!el) return;
        if (!m.scheduledCount) {
            el.innerHTML = `<div class="col-span-full text-center text-gray-400 py-4">No orders in this period have a schedule date</div>`;
            return;
        }
        const items = [
            { label: 'Scheduled Orders', val: fmt(m.scheduledCount), sub: `${pct(m.scheduledCount, m.total).toFixed(1)}% of total` },
            { label: 'Avg. Turnaround', val: `${fmtF(m.taAvg)} days`, sub: 'order → schedule' },
            { label: 'Median Turnaround', val: `${fmtF(m.taMedian)} days`, sub: '' },
            { label: 'Fastest', val: `${fmtF(m.taMin)} days`, sub: '' },
            { label: 'Slowest', val: `${fmtF(m.taMax)} days`, sub: '' },
        ];
        el.innerHTML = items.map(i => `
            <div class="bg-gray-50 rounded-xl p-3 border border-gray-100 text-center">
                <div class="font-bold text-gray-800 text-lg">${i.val}</div>
                <div class="text-xs text-gray-500 mt-0.5">${i.label}</div>
                ${i.sub ? `<div class="text-[10px] text-gray-400 mt-0.5">${i.sub}</div>` : ''}
            </div>`).join('');
    }

    /* ═══════════════════════════ RENDER: CHARTS ═══════════════════════════ */
    function destroyCharts() { Object.values(charts).forEach(c => { try { c.destroy(); } catch (e) {} }); charts = {}; }
    function safeCanvas(id) { return document.getElementById(id); }

    function renderTrendChart(m) {
        const c = safeCanvas('pdTrend');
        if (!c || !m.dayList.length) return;
        const types = Object.keys(m.byType);
        charts.trend = new Chart(c, {
            type: 'bar',
            data: {
                labels: m.dayList.map(d => fmtDate(d.date)),
                datasets: types.map((t, i) => ({
                    label: svcLabel(t),
                    data: m.dayList.map(d => d.byType[t] || 0),
                    backgroundColor: svcColor(t, i),
                    stack: 'stack1',
                    borderRadius: 2,
                })),
            },
            options: {
                responsive: true,
                plugins: { legend: { position: 'top', labels: { font: { size: 11 }, boxWidth: 10, padding: 8 } } },
                scales: { x: { stacked: true, ticks: { maxRotation: 0, autoSkip: true, maxTicksLimit: 20 } }, y: { stacked: true } },
            },
        });
    }

    function renderStatusChart(m) {
        const c = safeCanvas('pdStatusChart');
        if (!c) return;
        const entries = Object.entries(m.byStatus);
        charts.status = new Chart(c, {
            type: 'doughnut',
            data: {
                labels: entries.map(([s]) => statusLabel(s)),
                datasets: [{ data: entries.map(([, v]) => v), backgroundColor: entries.map(([s]) => statusColor(s)), borderWidth: 2 }],
            },
            options: { responsive: true, cutout: '58%', plugins: { legend: { display: false } } },
        });
        const leg = document.getElementById('pdStatusLegend');
        if (leg) {
            leg.innerHTML = entries.sort((a, b) => b[1] - a[1]).map(([s, v]) => `
                <div class="flex items-center justify-between py-0.5">
                    <span class="flex items-center gap-2"><span class="w-2.5 h-2.5 rounded-sm flex-shrink-0" style="background:${statusColor(s)}"></span>${esc(statusLabel(s))}</span>
                    <span class="text-gray-500">${fmt(v)} · ${pct(v, m.total).toFixed(1)}%</span>
                </div>`).join('');
        }
    }

    function renderTypeChart(m) {
        const c = safeCanvas('pdTypeChart');
        if (!c) return;
        const entries = Object.entries(m.byType);
        charts.type = new Chart(c, {
            type: 'doughnut',
            data: {
                labels: entries.map(([t]) => svcLabel(t)),
                datasets: [{ data: entries.map(([, v]) => v), backgroundColor: entries.map(([t], i) => svcColor(t, i)), borderWidth: 2 }],
            },
            options: { responsive: true, cutout: '58%', plugins: { legend: { display: false } } },
        });
        const leg = document.getElementById('pdTypeLegend');
        if (leg) {
            leg.innerHTML = entries.sort((a, b) => b[1] - a[1]).map(([t, v], i) => `
                <div class="flex items-center justify-between py-0.5">
                    <span class="flex items-center gap-2"><span class="w-2.5 h-2.5 rounded-sm flex-shrink-0" style="background:${svcColor(t, i)}"></span>${esc(svcLabel(t))}</span>
                    <span class="text-gray-500">${fmt(v)} · ${pct(v, m.total).toFixed(1)}%</span>
                </div>`).join('');
        }
    }

    function renderConversionChart(m) {
        const note = document.getElementById('pdConvNote');
        if (note) {
            if (m.unmatchedMrCount > 0) {
                note.classList.remove('hidden');
                note.innerHTML = `<i class="ri-error-warning-line"></i> ${fmt(m.unmatchedMrCount)} prescribing patient(s) have no matching patients.mr_code — run/re-run the mr_code ↔ national_id importer to bridge them; they're excluded from these breakdowns but still counted as "prescribed".`;
            } else {
                note.classList.add('hidden');
            }
        }

        const c = safeCanvas('pdConvChart');
        const tbody = document.getElementById('pdConvTable');
        const list = m.deptConversionList.slice(0, 12);

        if (!list.length) {
            if (tbody) tbody.innerHTML = `<tr><td colspan="4" class="text-center text-gray-400 py-4">No direct revenue in the 4 investigation departments found for prescribing patients in this period yet</td></tr>`;
            return;
        }

        if (c) {
            charts.conv = new Chart(c, {
                type: 'bar',
                data: {
                    labels: list.map(d => d.name),
                    datasets: [
                        { label: 'Daycare (%)', data: list.map(d => d.daycare ? d.daycare.rate : 0), backgroundColor: '#d946ef', borderRadius: 3 },
                        { label: 'Outpatient (%)', data: list.map(d => d.outpatient ? d.outpatient.rate : 0), backgroundColor: '#ec4899', borderRadius: 3 },
                    ],
                },
                options: {
                    indexAxis: 'y',
                    responsive: true,
                    plugins: { legend: { display: true }, tooltip: { callbacks: { label: ctx => `${ctx.dataset.label}: ${ctx.parsed.x.toFixed(1)}%` } } },
                    scales: { x: { beginAtZero: true, ticks: { callback: v => v + '%' } } },
                },
            });
        }
        if (tbody) {
            tbody.innerHTML = list.map(d => `
                <tr class="border-b border-gray-50">
                    <td class="py-2 text-gray-700">${esc(d.name)}</td>
                    <td class="py-2 text-right">${fmt(d.daycare ? d.daycare.patients : 0)}</td>
                    <td class="py-2 text-right text-fuchsia-600 font-medium">${(d.daycare ? d.daycare.rate : 0).toFixed(1)}%</td>
                    <td class="py-2 text-right">${fmt(d.outpatient ? d.outpatient.patients : 0)}</td>
                    <td class="py-2 text-right text-pink-600 font-medium">${(d.outpatient ? d.outpatient.rate : 0).toFixed(1)}%</td>
                    <td class="py-2 text-right text-gray-500">${fmt((d.daycare ? d.daycare.revenue : 0) + (d.outpatient ? d.outpatient.revenue : 0))}</td>
                </tr>`).join('');
        }
    }

    /* Primary conversion view — the 4 real investigation-providing departments.
     * Each row is clickable to reveal (on demand, from lastMetrics) which
     * billing departments that type's converted patients' revenue landed in. */
    function renderServiceTypeConversion(m) {
        const tbody = document.getElementById('pdSvcConvTable');
        if (!tbody) return;
        const dc = m.conversion.daycare, op = m.conversion.outpatient;
        const cells = (x) => `
                <td class="py-2 text-right">${fmt(x.prescribed)}</td>
                <td class="py-2 text-right">${fmt(x.converted)}</td>
                <td class="py-2 text-right text-emerald-600 font-medium">${x.rate.toFixed(1)}%</td>`;
        tbody.innerHTML = m.serviceTypeConversion.map((s, i) => `
            <tr class="pd-svc-row border-b border-gray-50" onclick="window._pd.openSvcConvDrill('${s.type}')">
                <td class="py-2 text-gray-700 font-medium">${esc(s.name)}</td>
                ${cells(dc.serviceTypeConversion[i])}${cells(op.serviceTypeConversion[i])}
            </tr>`).join('') + `
            <tr class="border-t-2 border-gray-200 font-semibold bg-gray-50">
                <td class="py-2 text-gray-800">Overall (any of the 4 departments)</td>
                ${cells(dc)}${cells(op)}
            </tr>`;
    }

    /* Click-through drill-down: for the clicked service type, compute (on the
     * fly, from the sets kept on lastMetrics) which billing departments its
     * converted patients' revenue actually landed in — same logic as the
     * overall deptConversionList but scoped to just this one service type. */
    function renderSvcConvDrill(type) {
        const m = lastMetrics;
        const panel = document.getElementById('pdSvcConvDrill');
        if (!m || !panel) return;
        const set = m.prescribedByType[type];
        const deptMap = new Map(); // deptId -> Set(mr_code)
        for (const mrCode of set) {
            const patientId = patientMrToId.get(mrCode);
            const dates = m.prescribedDatesByType?.[type]?.get(mrCode) || [];
            const revs = patientId != null ? targetRevenue(patientId, type, dates) : null;
            if (!revs || !revs.length) continue;
            for (const e of revs) {
                if (e.department_id == null) continue;
                if (!deptMap.has(e.department_id)) deptMap.set(e.department_id, new Set());
                deptMap.get(e.department_id).add(mrCode);
            }
        }
        const rows = Array.from(deptMap.entries())
            .map(([deptId, s]) => ({ name: deptName(deptId), patients: s.size }))
            .sort((a, b) => b.patients - a.patients)
            .slice(0, 10);

        panel.classList.remove('hidden');
        panel.innerHTML = rows.length ? `
            <p class="text-xs text-gray-500 font-semibold uppercase tracking-wide mb-2">${esc(svcLabelBi(type))} — prescribed patients with same-service revenue within the allowed window</p>
            <div class="flex flex-wrap gap-2">
                ${rows.map(r => `<span class="text-xs bg-white border border-gray-200 rounded-full px-3 py-1.5 shadow-sm">${esc(r.name)} <strong class="text-emerald-600">${fmt(r.patients)}</strong></span>`).join('')}
            </div>` :
            `<p class="text-xs text-gray-400">No converted patients for ${esc(svcLabelBi(type))} in this period yet.</p>`;
    }

    function renderDocSummary(m) {
        const el = document.getElementById('pdDocSummary');
        if (!el) return;
        const cards = [
            { label: 'Overall', total: m.docTotal, documented: m.docDocumented, rate: m.docRate },
            ...m.docByTypeList.map(d => ({ label: d.name, total: d.total, documented: d.documented, rate: d.rate })),
        ];
        el.innerHTML = cards.map(c => `
            <div class="bg-gray-50 rounded-xl p-3 text-center border border-gray-100">
                <div class="font-bold text-lg ${c.total === 0 ? 'text-gray-300' : c.rate >= 90 ? 'text-emerald-600' : c.rate >= 60 ? 'text-amber-600' : 'text-rose-500'}">${c.total === 0 ? '—' : c.rate.toFixed(1) + '%'}</div>
                <div class="text-xs text-gray-500 mt-0.5">${esc(c.label)} · ${fmt(c.documented)}/${fmt(c.total)}</div>
            </div>`).join('');
    }

    /* ═══════════════════════════ RENDER: PHYSICIAN TABLE ═══════════════════════════ */
    function renderPhysicianTable(m) {
        const tbody = document.getElementById('pdPhysicianTable');
        if (!tbody) return;
        let list = m.physicianList.filter(p => !state.physicianSearch || p.name.toLowerCase().includes(state.physicianSearch.toLowerCase()));
        list = list.slice().sort(physicianComparator(state.physicianSort.col, state.physicianSort.dir));

        if (!list.length) { tbody.innerHTML = `<tr><td colspan="9" class="text-center text-gray-400 py-4">No matching physicians</td></tr>`; return; }

        tbody.innerHTML = list.map(p => `
            <tr class="pd-row border-b border-gray-50" onclick="window._pd.openDeep('${esc(p.name).replace(/'/g, "\\'")}')">
                <td class="py-2 text-gray-700 font-medium">${esc(p.name)}</td>
                <td class="py-2 text-right">${fmt(p.total)}</td>
                <td class="py-2 text-right">${fmt(p.patients.size)}</td>
                <td class="py-2 text-right text-gray-500">${fmt(p.byType.LAB || 0)}</td>
                <td class="py-2 text-right text-gray-500">${fmt(p.byType.PA || 0)}</td>
                <td class="py-2 text-right text-gray-500">${fmt(p.byType.SCAN || 0)}</td>
                <td class="py-2 text-right text-gray-500">${fmt(p.byType.IR || 0)}</td>
                <td class="py-2 text-right font-medium ${p.docRate == null ? 'text-gray-300' : p.docRate >= 90 ? 'text-emerald-600' : p.docRate >= 60 ? 'text-amber-600' : 'text-rose-500'}">${p.docRate == null ? '—' : p.docRate.toFixed(1) + '%'}</td>
                <td class="py-2 text-right ${p.cancelled > 0 ? 'text-rose-500' : 'text-gray-400'}">${pct(p.cancelled, p.total).toFixed(1)}%</td>
            </tr>`).join('');
    }

    function renderDeepDive(name, m) {
        const panel = document.getElementById('pdDeep');
        const title = document.getElementById('pdDeepTitle');
        const body = document.getElementById('pdDeepBody');
        if (!panel || !body) return;
        const p = m.physicianList.find(x => x.name === name);
        if (!p) { panel.classList.add('hidden'); return; }

        panel.classList.remove('hidden');
        if (title) title.textContent = name;

        const days = Object.keys(p.byDay).sort();
        const topTests = Object.entries(p.tests).sort((a, b) => b[1] - a[1]).slice(0, 10);

        body.innerHTML = `
            <div class="grid grid-cols-2 md:grid-cols-6 gap-3 mb-4">
                <div class="bg-gray-50 rounded-xl p-3 text-center border border-gray-100">
                    <div class="font-bold text-gray-800 text-lg">${fmt(p.total)}</div>
                    <div class="text-xs text-gray-500 mt-0.5">Total Investigations</div>
                </div>
                <div class="bg-gray-50 rounded-xl p-3 text-center border border-gray-100">
                    <div class="font-bold text-gray-800 text-lg">${fmt(p.patients.size)}</div>
                    <div class="text-xs text-gray-500 mt-0.5">Unique Patients</div>
                </div>
                <div class="bg-gray-50 rounded-xl p-3 text-center border border-gray-100">
                    <div class="font-bold text-lg ${p.docRate == null ? 'text-gray-300' : p.docRate >= 90 ? 'text-emerald-600' : p.docRate >= 60 ? 'text-amber-600' : 'text-rose-500'}">${p.docRate == null ? '—' : p.docRate.toFixed(1) + '%'}</div>
                    <div class="text-xs text-gray-500 mt-0.5">Doc Rate (${fmt(p.scanIRTotal)} Scan/IR)</div>
                </div>
                <div class="bg-gray-50 rounded-xl p-3 text-center border border-gray-100">
                    <div class="font-bold text-gray-800 text-lg">${pct(p.cancelled, p.total).toFixed(1)}%</div>
                    <div class="text-xs text-gray-500 mt-0.5">Cancel Rate</div>
                </div>
                <div class="bg-gray-50 rounded-xl p-3 text-center border border-gray-100">
                    <div class="font-bold text-gray-800 text-lg">${days.length}</div>
                    <div class="text-xs text-gray-500 mt-0.5">Active Days</div>
                </div>
                <div class="bg-gray-50 rounded-xl p-3 text-center border border-gray-100">
                    <div class="font-bold text-gray-800 text-sm">${p.firstDate ? fmtDate(p.firstDate) : '—'} → ${p.lastDate ? fmtDate(p.lastDate) : '—'}</div>
                    <div class="text-xs text-gray-500 mt-0.5">Date Range</div>
                </div>
            </div>
            <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div>
                    <p class="text-xs text-gray-500 font-semibold uppercase tracking-wide mb-2">Daily Activity</p>
                    <canvas id="pdDeepChart" height="180"></canvas>
                </div>
                <div>
                    <p class="text-xs text-gray-500 font-semibold uppercase tracking-wide mb-2">Top Tests Ordered</p>
                    <table class="w-full text-sm">
                        <tbody>
                            ${topTests.map(([t, v]) => `
                                <tr class="border-b border-gray-50">
                                    <td class="py-1.5 text-gray-700">${esc(t)}</td>
                                    <td class="py-1.5 text-right text-gray-500">${fmt(v)}</td>
                                </tr>`).join('')}
                        </tbody>
                    </table>
                </div>
            </div>`;

        const dc = document.getElementById('pdDeepChart');
        if (dc) {
            if (charts.deep) { try { charts.deep.destroy(); } catch (e) {} }
            charts.deep = new Chart(dc, {
                type: 'bar',
                data: { labels: days.map(fmtDate), datasets: [{ label: 'Investigations', data: days.map(d => p.byDay[d]), backgroundColor: '#6366f1', borderRadius: 3 }] },
                options: { responsive: true, plugins: { legend: { display: false } } },
            });
        }
    }

    /* ═══════════════════════════ RENDER: TEST TABLE ═══════════════════════════ */
    function renderTestTable(m) {
        const tbody = document.getElementById('pdTestTable');
        if (!tbody) return;
        let list = m.testList.filter(t => !state.testSearch || t.name.toLowerCase().includes(state.testSearch.toLowerCase()));
        list = list.slice(0, 30);
        if (!list.length) { tbody.innerHTML = `<tr><td colspan="5" class="text-center text-gray-400 py-4">No matching tests</td></tr>`; return; }
        tbody.innerHTML = list.map(t => {
            const topType = Object.entries(t.byType).sort((a, b) => b[1] - a[1])[0];
            return `
            <tr class="border-b border-gray-50">
                <td class="py-2 text-gray-700">${esc(t.name)}</td>
                <td class="py-2 text-gray-500">${topType ? esc(svcLabel(topType[0])) : '—'}</td>
                <td class="py-2 text-right">${fmt(t.count)}</td>
                <td class="py-2 text-right text-gray-500">${fmt(t.physicians.size)}</td>
                <td class="py-2 text-right text-gray-500">${pct(t.count, m.total).toFixed(1)}%</td>
            </tr>`;
        }).join('');
    }

    /* ═══════════════════════════ RENDER: MDT INTERVENTION REQUESTS ═══════════════════════════ */
    function renderMdtKPIs(m) {
        const el = document.getElementById('pdMdtKPIs');
        if (!el) return;
        const portaTile = {
            icon: 'ri-syringe-line', bg: m.portacathRate >= 90 ? 'from-emerald-500 to-emerald-700' : m.portacathRate >= 60 ? 'from-amber-500 to-amber-700' : 'from-rose-500 to-rose-700',
            val: `${m.portacathRate.toFixed(1)}%`, unit: `${fmt(m.portacathDocumented)} of ${fmt(m.portacathTotal)} Porta-Cath requests documented`, label: 'Porta-Cath Documentation Rate',
        };
        const tiles = [
            { icon: 'ri-file-list-2-line', bg: 'from-indigo-500 to-indigo-700', val: fmt(m.totalMdtForms), unit: 'MDT forms in period', label: 'Total MDT Forms' },
            { icon: 'ri-scissors-cut-line', bg: 'from-violet-500 to-violet-700', val: fmt(m.totalRequestRows), unit: `${fmt(m.totalRequestInstances)} service instances · ${fmtF(m.requestsPerWorkingDay)}/working day`, label: 'Forms Requesting an Intervention' },
            portaTile,
            { icon: 'ri-file-shield-2-line', bg: m.docRate >= 90 ? 'from-emerald-500 to-emerald-700' : m.docRate >= 60 ? 'from-amber-500 to-amber-700' : 'from-rose-500 to-rose-700', val: `${m.docRate.toFixed(1)}%`, unit: `${fmt(m.totalDocumented)} of ${fmt(m.totalRequestInstances)} instances (all types)`, label: 'Overall Documentation Rate' },
        ];
        el.innerHTML = tiles.map(t => `
            <div class="rounded-xl p-3.5 text-white bg-gradient-to-br ${t.bg} shadow-sm">
                <div class="flex items-center justify-between mb-1"><i class="${t.icon} text-lg opacity-80"></i></div>
                <div class="text-xl font-bold leading-tight">${t.val}</div>
                <div class="text-[11px] opacity-90 mt-0.5">${t.unit}</div>
                <div class="text-[10px] opacity-70 mt-1 uppercase tracking-wide">${t.label}</div>
            </div>`).join('');
    }

    function renderMdtTrend(m) {
        const c = safeCanvas('pdMdtTrend');
        if (!c) return;
        const codes = Object.keys(INTERVENTION_TYPES).filter(code => m.categoryList.some(cat => cat.code === code));
        charts.mdtTrend = new Chart(c, {
            type: 'bar',
            data: {
                labels: m.dayList.map(d => fmtDate(d.date === 'Unknown Date' ? today() : d.date)),
                datasets: codes.map((code, i) => ({
                    label: INTERVENTION_TYPES[code],
                    data: m.dayList.map(d => d.byCategory[code] || 0),
                    backgroundColor: PALETTE[i % PALETTE.length],
                })),
            },
            options: {
                responsive: true,
                scales: { x: { stacked: true, ticks: { maxTicksLimit: 12 } }, y: { stacked: true, beginAtZero: true } },
                plugins: { legend: { display: codes.length > 1, position: 'bottom', labels: { boxWidth: 10, font: { size: 10 } } } },
            },
        });
    }

    function renderMdtCategoryChart(m) {
        const c = safeCanvas('pdMdtCatChart');
        const legend = document.getElementById('pdMdtCatLegend');
        if (!m.categoryList.length) {
            if (legend) legend.innerHTML = `<p class="text-xs text-gray-400">No intervention requests detected in this period.</p>`;
            return;
        }
        if (c) {
            charts.mdtCat = new Chart(c, {
                type: 'doughnut',
                data: {
                    labels: m.categoryList.map(x => x.name),
                    datasets: [{ data: m.categoryList.map(x => x.total), backgroundColor: m.categoryList.map((_, i) => PALETTE[i % PALETTE.length]), borderWidth: 2 }],
                },
                options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } } },
            });
        }
        if (legend) {
            legend.innerHTML = m.categoryList.map((x, i) => `
                <div class="flex items-center justify-between py-0.5">
                    <span class="flex items-center gap-2"><span class="w-2.5 h-2.5 rounded-sm flex-shrink-0" style="background:${PALETTE[i % PALETTE.length]}"></span>${esc(x.name)}</span>
                    <span class="text-gray-500">${fmt(x.total)} <span class="${x.rate >= 90 ? 'text-emerald-600' : x.rate >= 60 ? 'text-amber-600' : 'text-rose-500'}">(${x.rate.toFixed(0)}% doc)</span></span>
                </div>`).join('');
        }
    }

    function renderMdtClinicTable(m) {
        const tbody = document.getElementById('pdMdtClinicTable');
        if (!tbody) return;
        let list = m.clinicList.filter(c => !state.mdtClinicSearch || c.name.toLowerCase().includes(state.mdtClinicSearch.toLowerCase()));
        list = list.slice().sort(clinicComparator(state.mdtClinicSort.col, state.mdtClinicSort.dir));

        if (!list.length) { tbody.innerHTML = `<tr><td colspan="4" class="text-center text-gray-400 py-4">No matching clinics</td></tr>`; return; }

        tbody.innerHTML = list.map(c => `
            <tr class="border-b border-gray-50">
                <td class="py-2 text-gray-700 font-medium">${esc(c.name)}</td>
                <td class="py-2 text-right">${fmt(c.total)}</td>
                <td class="py-2 text-right text-gray-500">${fmt(c.documented)}</td>
                <td class="py-2 text-right font-medium ${c.docRate >= 90 ? 'text-emerald-600' : c.docRate >= 60 ? 'text-amber-600' : 'text-rose-500'}">${c.docRate.toFixed(1)}%</td>
            </tr>`).join('');
    }

    function renderMdtAll() {
        const { from, to } = getDateRange();
        const m = computeMdtMetrics(mdtRows, from, to);
        lastMdtMetrics = m;
        renderMdtKPIs(m);
        renderMdtTrend(m);
        renderMdtCategoryChart(m);
        renderMdtClinicTable(m);
    }

    /* ═══════════════════════════ PERIOD COMPARISON ═══════════════════════ */
    function comparisonPercent(a, b) {
        if (a === 0 && b === 0) return { text: '—', cls: 'text-gray-400' };
        if (a === 0) return { text: 'New activity', cls: 'text-emerald-600' };
        const value = ((b - a) / a) * 100;
        return { text: `${value >= 0 ? '+' : ''}${value.toFixed(1)}%`, cls: value >= 0 ? 'text-emerald-600' : 'text-rose-600' };
    }

    /* ── PERIOD CONVENTION (matches the revenue dashboard) ─────────────────
     * Period A is the CURRENT period; Period B is the BASELINE it is compared
     * against.   Change %  = (A − B) ÷ B        (counts and per-working-day)
     *            Change pp = A − B              (rates such as conversion %)
     * Set A_IS_CURRENT = false to make B the current period instead — this
     * flips the on-screen panel, both Excel exports and the PowerPoint deck. */
    const A_IS_CURRENT = true;
    function periodChange(aVal, bVal) {
        return A_IS_CURRENT ? comparisonPercent(bVal, aVal) : comparisonPercent(aVal, bVal);
    }
    function periodChangeValue(aVal, bVal) { // Excel: number, 'New activity' or ''
        const base = A_IS_CURRENT ? bVal : aVal, cur = A_IS_CURRENT ? aVal : bVal;
        if (!base) return cur ? 'New activity' : '';
        return Number((((cur - base) / base) * 100).toFixed(1));
    }
    function periodChangePP(aRate, bRate) {
        const d = A_IS_CURRENT ? (aRate - bRate) : (bRate - aRate);
        if (Math.abs(d) < 0.05) return { text: '—', cls: 'text-gray-400', value: 0 };
        return { text: `${d >= 0 ? '+' : ''}${d.toFixed(1)} pp`, cls: d >= 0 ? 'text-emerald-600' : 'text-rose-600', value: d };
    }

    function mdtCategoryTotal(mm, code) {
        const category = (mm.categoryList || []).find(x => x.code === code);
        return category ? category.total : 0;
    }

    function comparisonMetricRows(mA, mB, mmA, mmB) {
        return {
            requestedRows: [
                { label: 'All requested investigations', a: mA.total, b: mB.total, note: 'all investigation lines' },
                { label: 'Requested pathology', a: mA.byType.PA || 0, b: mB.byType.PA || 0, note: 'PA order type' },
                { label: 'Requested scan / radiology', a: mA.byType.SCAN || 0, b: mB.byType.SCAN || 0, note: 'RAD excluding recognised intervention-radiology tests' },
                { label: 'Requested intervention radiology', a: mA.byType.IR || 0, b: mB.byType.IR || 0, note: 'recognised IR test list' },
                { label: 'Requested scan + intervention radiology', a: (mA.byType.SCAN || 0) + (mA.byType.IR || 0), b: (mB.byType.SCAN || 0) + (mB.byType.IR || 0), note: 'all radiology requests' },
                { label: 'Unique prescribed patients', a: mA.prescribedPatientCount, b: mB.prescribedPatientCount, note: 'non-cancelled, real service type' },
                { label: 'Scan/IR orders documented same-day', a: mA.docDocumented, b: mB.docDocumented, note: 'medical report cross-link' },
            ],
            mdtRowsForCompare: [
                { label: 'All MDT cases', a: mmA.totalMdtForms, b: mmB.totalMdtForms, note: 'MDT forms in the selected period' },
                { label: 'MDT cases requesting intervention', a: mmA.totalRequestRows, b: mmB.totalRequestRows, note: 'forms with one or more intervention matches' },
                { label: 'Requested intervention instances', a: mmA.totalRequestInstances, b: mmB.totalRequestInstances, note: 'a case can request multiple interventions' },
                { label: 'Porta-Cath requests', a: mmA.portacathTotal, b: mmB.portacathTotal, note: 'insertion or removal' },
                ...Object.keys(INTERVENTION_TYPES).map(code => ({ label: `Requested: ${INTERVENTION_TYPES[code]}`, a: mdtCategoryTotal(mmA, code), b: mdtCategoryTotal(mmB, code), note: 'MDT outcome keyword detection' })),
            ],
        };
    }

    function buildComparisonState(fromA, toA, fromB, toB) {
        const mA = computeMetrics(rawRows, fromA, toA);
        const mB = computeMetrics(rawRows, fromB, toB);
        const mmA = computeMdtMetrics(mdtRows, fromA, toA);
        const mmB = computeMdtMetrics(mdtRows, fromB, toB);
        return {
            mA, mB, mmA, mmB,
            wdA: mA.workingDays, wdB: mB.workingDays,
            fromA, toA, fromB, toB,
            labelA: `${fromA} → ${toA}`, labelB: `${fromB} → ${toB}`,
        };
    }

    function comparisonRowHtml(row, wdA, wdB) {
        const avgA = row.a / wdA, avgB = row.b / wdB;
        const change = periodChange(avgA, avgB);
        return `<tr class="border-b border-gray-50 hover:bg-gray-50">
            <td class="py-2.5 pr-3 text-gray-700 font-medium">${esc(row.label)}${row.note ? `<div class="text-[10px] text-gray-400 font-normal">${esc(row.note)}</div>` : ''}</td>
            <td class="py-2.5 text-right text-indigo-700">${fmt(row.a)}</td>
            <td class="py-2.5 text-right text-indigo-700 font-semibold">${fmtF(avgA)}</td>
            <td class="py-2.5 text-right text-rose-700">${fmt(row.b)}</td>
            <td class="py-2.5 text-right text-rose-700 font-semibold">${fmtF(avgB)}</td>
            <td class="py-2.5 text-right font-semibold ${change.cls}">${change.text}</td>
        </tr>`;
    }

    /* ── Conversion comparison: Daycare vs Outpatient, one row per department ──
     * Each department's rate counts ONLY prescribed patients of that service
     * type who have direct revenue in that SAME department (Lab→Laboratory,
     * Pathology→Pathology, Scan→Radiology, IR→Intervention Radiology) — this
     * is the STRICT_PER_TYPE_MATCH rule already applied inside computeConversion. */
    const CONV_REVENUE_DEPT = { LAB: 'Laboratory', PA: 'Pathology', SCAN: 'Radiology', IR: 'Intervention Radiology' };
    function convOf(m, src, code) {
        const g = m.conversion && m.conversion[src];
        if (!g) return { prescribed: 0, converted: 0, rate: 0 };
        if (!code) return g;
        return (g.serviceTypeConversion || []).find(x => x.type === code) || { prescribed: 0, converted: 0, rate: 0 };
    }
    function conversionRowHtml(label, sub, a, b, isTotal) {
        const pp = periodChangePP(a.rate, b.rate);
        const rel = periodChange(a.rate, b.rate);
        return `<tr class="border-b border-gray-50 ${isTotal ? 'bg-gray-50 font-semibold' : ''}">
            <td class="py-2 px-3 text-gray-700 font-medium">${esc(label)}<div class="text-[10px] text-gray-400 font-normal">${esc(sub)}</div></td>
            <td class="py-2 text-right text-indigo-700">${fmt(a.converted)} / ${fmt(a.prescribed)}</td>
            <td class="py-2 text-right text-indigo-700 font-semibold">${a.rate.toFixed(1)}%</td>
            <td class="py-2 text-right text-rose-700">${fmt(b.converted)} / ${fmt(b.prescribed)}</td>
            <td class="py-2 text-right text-rose-700 font-semibold">${b.rate.toFixed(1)}%</td>
            <td class="py-2 px-3 text-right font-semibold ${pp.cls}">${pp.text}<div class="text-[10px] text-gray-400 font-normal">${esc(rel.text)} relative</div></td>
        </tr>`;
    }
    function conversionCompareHtml(mA, mB) {
        const block = (src, title, headCls) => `
        <div class="border border-gray-100 rounded-xl overflow-hidden">
            <div class="px-3 py-2 ${headCls} border-b font-semibold text-sm">${title}</div>
            <div class="overflow-x-auto"><table class="w-full text-xs">
                <thead><tr class="border-b text-gray-400 uppercase tracking-wide"><th class="py-2 px-3 text-left">Department</th><th class="py-2 text-right">A conv / presc</th><th class="py-2 text-right">A rate</th><th class="py-2 text-right">B conv / presc</th><th class="py-2 text-right">B rate</th><th class="py-2 px-3 text-right">Change</th></tr></thead>
                <tbody>
                    ${['LAB', 'PA', 'SCAN', 'IR'].map(code => conversionRowHtml(svcLabel(code), `revenue: ${CONV_REVENUE_DEPT[code]} only, ${REVENUE_WINDOW_LABELS[code]}`, convOf(mA, src, code), convOf(mB, src, code), false)).join('')}
                    ${conversionRowHtml('Overall', 'any of the 4 departments', convOf(mA, src), convOf(mB, src), true)}
                </tbody>
            </table></div>
        </div>`;
        return `
    <div class="px-4 pb-4"><div class="border border-emerald-200 rounded-xl overflow-hidden">
        <div class="px-3 py-2 bg-emerald-600 text-white font-semibold text-sm flex items-center gap-2"><i class="ri-exchange-dollar-line"></i> Prescription → Revenue Conversion — by Department, Daycare vs Outpatient</div>
        <div class="px-3 py-2 text-[11px] text-gray-500 bg-gray-50 border-b">Each row requires direct revenue in <strong>its own department</strong> after the prescription: Lab 0–7 days; Pathology, Scan, and Intervention Radiology 0–20 days. Change is the percentage-point difference (${A_IS_CURRENT ? 'A − B' : 'B − A'}); the relative % is shown underneath.</div>
        <div class="grid grid-cols-1 xl:grid-cols-2 gap-4 p-3">
            ${block('daycare', 'Daycare (Day care + Daycare Pharmacy clinics)', 'bg-fuchsia-50 text-fuchsia-800')}
            ${block('outpatient', 'Outpatient (all other clinics)', 'bg-pink-50 text-pink-800')}
        </div>
    </div></div>`;
    }

    function renderComparePanel() {
        const panel = document.getElementById('pdCompare');
        if (!panel || !lastCompare) return;
        const { mA, mB, mmA, mmB, wdA, wdB, labelA, labelB } = lastCompare;
        const sourceLabel = state.compareNormalization === 'daycare' ? 'Daycare' : 'Outpatient';
        const { requestedRows, mdtRowsForCompare } = comparisonMetricRows(mA, mB, mmA, mmB);
        const scanIrRateA = pct(mA.docDocumented, mA.docTotal), scanIrRateB = pct(mB.docDocumented, mB.docTotal);
        const mdtDocRateA = mmA.docRate, mdtDocRateB = mmB.docRate;
        const summaryCards = [
            { label: 'All Investigations / Working Day', a: mA.total / wdA, b: mB.total / wdB, unit: '' },
            { label: 'Radiology Requests / Working Day', a: ((mA.byType.SCAN || 0) + (mA.byType.IR || 0)) / wdA, b: ((mB.byType.SCAN || 0) + (mB.byType.IR || 0)) / wdB, unit: '' },
            { label: 'Pathology Requests / Working Day', a: (mA.byType.PA || 0) / wdA, b: (mB.byType.PA || 0) / wdB, unit: '' },
            { label: 'MDT Intervention Requests / Working Day', a: mmA.totalRequestInstances / wdA, b: mmB.totalRequestInstances / wdB, unit: '' },
        ];

        panel.innerHTML = `
<div class="bg-white rounded-xl shadow-sm overflow-hidden mb-5 border border-rose-200">
    <div class="bg-gradient-to-r from-rose-600 to-pink-600 text-white px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div>
            <div class="font-bold flex items-center gap-2"><i class="ri-scales-3-line"></i> Prescription Two-Period Comparison</div>
            <div class="text-xs opacity-85 mt-0.5">${esc(labelA)} vs ${esc(labelB)} · normalized with the ${sourceLabel.toLowerCase()} working-day rule</div>
        </div>
        <div class="flex items-center gap-2">
            <button onclick="window._pd.exportCompareExcel()" class="text-white bg-white/15 hover:bg-white/25 text-sm px-3 py-1 border border-white/30 rounded-full flex items-center gap-1"><i class="ri-file-excel-2-line"></i> Export Excel</button>
            <button id="pdComparePptxBtn" onclick="window._pd.exportComparePptx()" class="text-white bg-white/15 hover:bg-white/25 text-sm px-3 py-1 border border-white/30 rounded-full flex items-center gap-1"><i class="ri-slideshow-line"></i> Export PowerPoint</button>
            <button onclick="window._pd.closeCompare()" class="text-white bg-white/15 hover:bg-white/25 text-sm px-3 py-1 border border-white/30 rounded-full flex items-center gap-1"><i class="ri-close-line"></i> Close</button>
        </div>
    </div>
    <div class="p-4 bg-rose-50/40 border-b border-rose-100 text-xs text-gray-600 flex flex-wrap gap-x-5 gap-y-1">
        <span><strong class="text-indigo-700">Period A:</strong> ${fmtF(wdA)} ${sourceLabel.toLowerCase()} working days</span>
        <span><strong class="text-rose-700">Period B:</strong> ${fmtF(wdB)} ${sourceLabel.toLowerCase()} working days</span>
        <span>${A_IS_CURRENT ? 'Change % = (A − B) ÷ B — Period A is the current period, B the baseline.' : 'Change % = (B − A) ÷ A — Period B is the current period, A the baseline.'} Totals include every requested item; working days affect rates only.</span>
    </div>
    <div class="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3 p-4">
        ${summaryCards.map(c => {
            const chg = periodChange(c.a, c.b);
            return `<div class="rounded-xl border border-gray-100 bg-gray-50 p-3">
                <div class="text-[11px] uppercase tracking-wide text-gray-500">${esc(c.label)}</div>
                <div class="mt-1 flex items-baseline justify-between gap-2"><span class="text-lg font-bold text-indigo-700">${fmtF(c.a)}</span><span class="text-xs text-gray-400">A</span></div>
                <div class="flex items-baseline justify-between gap-2"><span class="text-lg font-bold text-rose-700">${fmtF(c.b)}</span><span class="text-xs text-gray-400">B</span></div>
                <div class="text-xs font-semibold ${chg.cls} mt-1">${chg.text} per working day</div>
            </div>`;
        }).join('')}
    </div>
    <div class="grid grid-cols-1 xl:grid-cols-2 gap-4 p-4 pt-0">
        <div class="border border-gray-100 rounded-xl overflow-hidden">
            <div class="px-3 py-2 bg-indigo-50 border-b border-indigo-100 font-semibold text-sm text-indigo-800">Requested Investigations</div>
            <div class="overflow-x-auto"><table class="w-full text-xs">
                <thead><tr class="border-b text-gray-400 uppercase tracking-wide"><th class="py-2 px-3 text-left">Metric</th><th class="py-2 text-right">A Total</th><th class="py-2 text-right">A / WD</th><th class="py-2 text-right">B Total</th><th class="py-2 text-right">B / WD</th><th class="py-2 px-3 text-right">Change</th></tr></thead>
                <tbody>${requestedRows.map(r => comparisonRowHtml(r, wdA, wdB)).join('')}</tbody>
            </table></div>
            <div class="px-3 py-2 text-[11px] text-gray-500 border-t bg-gray-50">Same-day Scan/IR documentation rate: <strong>${scanIrRateA.toFixed(1)}%</strong> in A vs <strong>${scanIrRateB.toFixed(1)}%</strong> in B.</div>
        </div>
        <div class="border border-gray-100 rounded-xl overflow-hidden">
            <div class="px-3 py-2 bg-amber-50 border-b border-amber-100 font-semibold text-sm text-amber-800">MDT Cases and Intervention Requests</div>
            <div class="overflow-x-auto"><table class="w-full text-xs">
                <thead><tr class="border-b text-gray-400 uppercase tracking-wide"><th class="py-2 px-3 text-left">Metric</th><th class="py-2 text-right">A Total</th><th class="py-2 text-right">A / WD</th><th class="py-2 text-right">B Total</th><th class="py-2 text-right">B / WD</th><th class="py-2 px-3 text-right">Change</th></tr></thead>
                <tbody>${mdtRowsForCompare.map(r => comparisonRowHtml(r, wdA, wdB)).join('')}</tbody>
            </table></div>
            <div class="px-3 py-2 text-[11px] text-gray-500 border-t bg-gray-50">Same-day MDT intervention documentation rate: <strong>${mdtDocRateA.toFixed(1)}%</strong> in A vs <strong>${mdtDocRateB.toFixed(1)}%</strong> in B.</div>
        </div>
    </div>
    ${conversionCompareHtml(mA, mB)}
    <div class="px-4 pb-4"><div class="border border-gray-100 rounded-xl p-3"><p class="text-xs text-gray-500 font-semibold uppercase tracking-wide mb-2">Normalized Requested-Service Comparison</p><canvas id="pdCompareChart" height="100"></canvas></div></div>
</div>`;

        if (charts.compare) { try { charts.compare.destroy(); } catch (e) {} }
        const canvas = document.getElementById('pdCompareChart');
        if (canvas && window.Chart) {
            charts.compare = new Chart(canvas, {
                type: 'bar',
                data: {
                    labels: ['Pathology', 'Scan / Radiology', 'Intervention Radiology', 'MDT Intervention'],
                    datasets: [
                        { label: `Period A / working day`, data: [(mA.byType.PA || 0) / wdA, (mA.byType.SCAN || 0) / wdA, (mA.byType.IR || 0) / wdA, mmA.totalRequestInstances / wdA], backgroundColor: '#6366f1', borderRadius: 3 },
                        { label: `Period B / working day`, data: [(mB.byType.PA || 0) / wdB, (mB.byType.SCAN || 0) / wdB, (mB.byType.IR || 0) / wdB, mmB.totalRequestInstances / wdB], backgroundColor: '#ef4444', borderRadius: 3 },
                    ],
                },
                options: { responsive: true, plugins: { legend: { position: 'top' } }, scales: { y: { beginAtZero: true, title: { display: true, text: 'Requests per working day' } } } },
            });
        }
    }

    /* ═══════════════════════════ EXCEL EXPORT ═══════════════════════════ */
    async function ensureExcelJS() {
        if (window.ExcelJS) return window.ExcelJS;
        return new Promise(resolve => {
            const s = document.createElement('script');
            s.src = 'https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js';
            s.onload = () => resolve(window.ExcelJS);
            s.onerror = () => { console.warn('ExcelJS unavailable'); resolve(null); };
            document.head.appendChild(s);
        });
    }
    function downloadWorkbookBuffer(buffer, filename) {
        const blob = new Blob([buffer], { type: 'application/octet-stream' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = filename;
        document.body.appendChild(a); a.click(); a.remove();
        URL.revokeObjectURL(url);
    }
    function styleHeaderRow(row) {
        row.font = { bold: true, color: { argb: 'FFFFFFFF' } };
        row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF6366F1' } };
        row.alignment = { vertical: 'middle', horizontal: 'center' };
        row.height = 20;
    }
    function autoWidth(ws, widths) { ws.columns.forEach((c, i) => { c.width = widths[i] || 16; }); }

    async function exportExcel() {
        if (!lastMetrics) { window.showToast ? window.showToast('No data loaded yet', 'error') : alert('No data loaded yet'); return; }
        const btn = document.getElementById('pdExportBtn');
        if (btn) { btn.disabled = true; btn.innerHTML = '<i class="ri-loader-4-line animate-spin"></i> Exporting…'; }
        try {
            const ExcelJS = await ensureExcelJS();
            if (!ExcelJS) { window.showToast ? window.showToast('Excel export library failed to load', 'error') : alert('Excel export library failed to load'); return; }
            const m = lastMetrics;
            const wb = new ExcelJS.Workbook();
            wb.creator = 'Prescribing Dashboard'; wb.created = new Date();

            const ws1 = wb.addWorksheet('KPIs & Summary');
            ws1.mergeCells('A1:B1');
            ws1.getCell('A1').value = `Prescribing Dashboard — ${lastPeriodLabel}`;
            ws1.getCell('A1').font = { bold: true, size: 14 };
            ws1.addRow([]);
            styleHeaderRow(ws1.addRow(['Metric', 'Value']));
            [
                ['Total Investigations', m.total],
                ['Total Orders', m.totalOrders],
                ['Unique Patients', m.uniquePatients],
                ['Distinct Physicians', m.distinctPhysicians],
                ['Distinct Tests', m.distinctTests],
                ['Registered', m.registeredCount],
                ['Cancelled', m.cancelledCount],
                ['Cancel Rate (%)', m.cancelRate.toFixed(1)],
                ['Avg. per Working Day', m.avgPerWorkingDay.toFixed(1)],
                ['Working Days in Period', m.workingDays],
                ['Scheduled Orders', m.scheduledCount],
                ['Avg. Turnaround (days)', m.taAvg != null ? m.taAvg.toFixed(1) : '-'],
                ['Median Turnaround (days)', m.taMedian != null ? m.taMedian.toFixed(1) : '-'],
                ['Prescribed Patients', m.prescribedPatientCount],
                ['Daycare Prescribed Patients', m.conversion.daycare.prescribed],
                ['Daycare Converted Patients', m.conversion.daycare.converted],
                ['Daycare Conversion Rate (%)', m.conversion.daycare.rate.toFixed(1)],
                ['Outpatient Prescribed Patients', m.conversion.outpatient.prescribed],
                ['Outpatient Converted Patients', m.conversion.outpatient.converted],
                ['Outpatient Conversion Rate (%)', m.conversion.outpatient.rate.toFixed(1)],
                ['Unmatched MR Codes', m.unmatchedMrCount],
                ['Scan/IR Orders Needing a Report', m.docTotal],
                ['Scan/IR Orders Documented Same-Day', m.docDocumented],
                ['Documentation Rate (%)', m.docRate.toFixed(1)],
            ].forEach(r => ws1.addRow(r));
            autoWidth(ws1, [32, 20]);

            const wsSvc = wb.addWorksheet('Conversion by Dept');
            styleHeaderRow(wsSvc.addRow(['Investigation-Providing Dept', 'Daycare Prescribed', 'Daycare Converted', 'Daycare Rate (%)', 'Outpatient Prescribed', 'Outpatient Converted', 'Outpatient Rate (%)']));
            m.serviceTypeConversion.forEach((s, i) => {
                const a = m.conversion.daycare.serviceTypeConversion[i], b = m.conversion.outpatient.serviceTypeConversion[i];
                wsSvc.addRow([s.name, a.prescribed, a.converted, a.rate.toFixed(1), b.prescribed, b.converted, b.rate.toFixed(1)]);
            });
            wsSvc.addRow(['Overall (any of the 4 departments)', m.conversion.daycare.prescribed, m.conversion.daycare.converted, m.conversion.daycare.rate.toFixed(1), m.conversion.outpatient.prescribed, m.conversion.outpatient.converted, m.conversion.outpatient.rate.toFixed(1)]);
            autoWidth(wsSvc, [34, 18, 18, 16, 20, 20, 18]);

            const ws5 = wb.addWorksheet('Conversion by Billing Dept');
            styleHeaderRow(ws5.addRow(['Billing Department', 'Daycare Patients', 'Daycare Rate (%)', 'Daycare Revenue (EGP)', 'Outpatient Patients', 'Outpatient Rate (%)', 'Outpatient Revenue (EGP)']));
            m.deptConversionList.forEach(d => ws5.addRow([
                d.name,
                d.daycare ? d.daycare.patients : 0, (d.daycare ? d.daycare.rate : 0).toFixed(1), Math.round(d.daycare ? d.daycare.revenue : 0),
                d.outpatient ? d.outpatient.patients : 0, (d.outpatient ? d.outpatient.rate : 0).toFixed(1), Math.round(d.outpatient ? d.outpatient.revenue : 0),
            ]));
            autoWidth(ws5, [30, 16, 16, 20, 18, 18, 22]);

            const wsDoc = wb.addWorksheet('Documentation Compliance');
            styleHeaderRow(wsDoc.addRow(['Physician', 'Scan/IR Orders', 'Documented Same-Day', 'Doc Rate (%)']));
            m.physicianList.filter(p => p.scanIRTotal > 0).slice()
                .sort((a, b) => (a.docRate ?? 0) - (b.docRate ?? 0)) // worst compliance first, easiest to act on
                .forEach(p => wsDoc.addRow([p.name, p.scanIRTotal, p.scanIRDocumented, (p.docRate ?? 0).toFixed(1)]));
            autoWidth(wsDoc, [30, 16, 20, 14]);

            const ws2 = wb.addWorksheet('By Physician');
            styleHeaderRow(ws2.addRow(['Physician', 'Total', 'Patients', 'Lab', 'Path', 'Scan', 'IR', 'Doc %', 'Cancelled', 'Cancel %', 'First Date', 'Last Date']));
            m.physicianList.slice().sort((a, b) => b.total - a.total).forEach(p => ws2.addRow([
                p.name, p.total, p.patients.size, p.byType.LAB || 0, p.byType.PA || 0, p.byType.SCAN || 0, p.byType.IR || 0,
                p.docRate == null ? '' : p.docRate.toFixed(1), p.cancelled, pct(p.cancelled, p.total).toFixed(1), p.firstDate || '', p.lastDate || '',
            ]));
            autoWidth(ws2, [30, 10, 10, 8, 8, 8, 8, 10, 10, 10, 12, 12]);

            const ws3 = wb.addWorksheet('Daily Breakdown');
            styleHeaderRow(ws3.addRow(['Date', 'Total', 'Lab', 'Path', 'Scan', 'IR']));
            m.dayList.forEach(d => ws3.addRow([d.date, d.total, d.byType.LAB || 0, d.byType.PA || 0, d.byType.SCAN || 0, d.byType.IR || 0]));
            autoWidth(ws3, [14, 10, 8, 8, 8, 8]);

            /* Raw per-service breakdown: exactly what feeds every stat above,
             * one row per prescribed service (test/scan/IR procedure/pathology
             * request) — a patient with 5 lab tests at one appointment gets 5
             * rows here, each with that appointment's date and the clinic the
             * patient was queued under (from the HMIS queue data, carried
             * through the pipeline into investigations.clinic). Includes
             * cancelled rows and unclassified ("Other") service types too, so
             * this sheet is a full, unfiltered audit trail behind the KPIs —
             * filter/pivot on Status or Service Type in Excel as needed. */
            const wsRaw = wb.addWorksheet('Raw Data (Per Service)');
            styleHeaderRow(wsRaw.addRow(['Date', 'MR Code', 'Clinic', 'Source', 'Service Type', 'Test / Service Name', 'Status', 'Requesting Physician', 'Order Number']));
            m.rawList.slice()
                .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : String(a.mr).localeCompare(String(b.mr))))
                .forEach(r => wsRaw.addRow([r.date, r.mr, r.clinic, r.source, r.serviceType, r.testName, r.status, r.physician, r.orderNumber]));
            autoWidth(wsRaw, [14, 12, 22, 12, 20, 34, 14, 26, 14]);

            const ws4 = wb.addWorksheet('Top Tests');
            styleHeaderRow(ws4.addRow(['Test', 'Count', 'Distinct Physicians', 'Share (%)']));
            m.testList.forEach(t => ws4.addRow([t.name, t.count, t.physicians.size, pct(t.count, m.total).toFixed(1)]));
            autoWidth(ws4, [40, 10, 18, 12]);

            if (lastMdtMetrics) {
                const mm = lastMdtMetrics;
                const wsMdt1 = wb.addWorksheet('MDT Interventions Summary');
                styleHeaderRow(wsMdt1.addRow(['Metric', 'Value']));
                [
                    ['Total MDT Forms', mm.totalMdtForms],
                    ['Forms Requesting an Intervention', mm.totalRequestRows],
                    ['Total Intervention Instances', mm.totalRequestInstances],
                    ['Instances Documented Same-Day', mm.totalDocumented],
                    ['Overall Documentation Rate (%)', mm.docRate.toFixed(1)],
                    ['Porta-Cath Requests', mm.portacathTotal],
                    ['Porta-Cath Documented Same-Day', mm.portacathDocumented],
                    ['Porta-Cath Documentation Rate (%)', mm.portacathRate.toFixed(1)],
                    ['Requests per Working Day', mm.requestsPerWorkingDay.toFixed(1)],
                ].forEach(r => wsMdt1.addRow(r));
                autoWidth(wsMdt1, [36, 20]);

                const wsMdt2 = wb.addWorksheet('MDT By Type');
                styleHeaderRow(wsMdt2.addRow(['Intervention Type', 'Requests', 'Documented', 'Doc Rate (%)']));
                mm.categoryList.forEach(c => wsMdt2.addRow([c.name, c.total, c.documented, c.rate.toFixed(1)]));
                autoWidth(wsMdt2, [32, 12, 14, 14]);

                const wsMdt3 = wb.addWorksheet('MDT By Clinic');
                styleHeaderRow(wsMdt3.addRow(['Clinic', 'Requests', 'Documented', 'Doc Rate (%)']));
                mm.clinicList.slice().sort((a, b) => b.total - a.total).forEach(c => wsMdt3.addRow([c.name, c.total, c.documented, c.docRate.toFixed(1)]));
                autoWidth(wsMdt3, [30, 12, 14, 14]);
            }

            const buffer = await wb.xlsx.writeBuffer();
            downloadWorkbookBuffer(buffer, `prescribing_dashboard_${new Date().toISOString().slice(0, 10)}.xlsx`);
        } catch (e) {
            console.error('Export failed:', e);
            window.showToast ? window.showToast('Export failed', 'error') : alert('Export failed: ' + (e.message || e));
        } finally {
            if (btn) { btn.disabled = false; btn.innerHTML = '<i class="ri-file-excel-2-line"></i> Export Excel'; }
        }
    }

    async function exportCompareWorkbook() {
        if (!lastCompare) { window.showToast ? window.showToast('Run a comparison first', 'error') : alert('Run a comparison first'); return; }
        const ExcelJS = await ensureExcelJS();
        if (!ExcelJS) { window.showToast ? window.showToast('Excel export library failed to load', 'error') : alert('Excel export library failed to load'); return; }
        const { mA, mB, mmA, mmB, wdA, wdB, labelA, labelB } = lastCompare;
        const { requestedRows, mdtRowsForCompare } = comparisonMetricRows(mA, mB, mmA, mmB);
        const wb = new ExcelJS.Workbook();
        wb.creator = 'Prescribing Dashboard'; wb.created = new Date();

        const ws = wb.addWorksheet('Two-Period Summary');
        ws.mergeCells('A1:G1');
        ws.getCell('A1').value = 'Prescribing Dashboard — Two-Period Comparison';
        ws.getCell('A1').font = { bold: true, size: 14 };
        ws.addRow([`Period A (${A_IS_CURRENT ? 'current' : 'baseline'})`, labelA]);
        ws.addRow([`Period B (${A_IS_CURRENT ? 'baseline' : 'current'})`, labelB]);
        ws.addRow(['Change % formula', A_IS_CURRENT ? '(A − B) ÷ B  (rates: A − B in percentage points)' : '(B − A) ÷ A  (rates: B − A in percentage points)']);
        ws.addRow(['Normalization source', state.compareNormalization === 'daycare' ? 'Daycare — Fridays excluded only' : 'Outpatient — Fridays and national holidays excluded']);
        ws.addRow(['Working days — Period A', wdA]);
        ws.addRow(['Working days — Period B', wdB]);
        ws.addRow([]);
        styleHeaderRow(ws.addRow(['Category', 'Metric', 'Period A Total', 'Period A / WD', 'Period B Total', 'Period B / WD', 'Change %']));
        const addRows = (category, rows) => rows.forEach(r => {
            const aAvg = r.a / wdA, bAvg = r.b / wdB;
            const change = periodChangeValue(aAvg, bAvg);
            ws.addRow([category, r.label, r.a, Number(aAvg.toFixed(2)), r.b, Number(bAvg.toFixed(2)), change]);
        });
        addRows('Requested Investigations', requestedRows);
        addRows('MDT Cases & Interventions', mdtRowsForCompare);
        autoWidth(ws, [26, 44, 16, 16, 16, 16, 14]);

        const wsTypes = wb.addWorksheet('Investigation Types');
        styleHeaderRow(wsTypes.addRow(['Service Type', 'Period A Total', 'Period A / WD', 'Period B Total', 'Period B / WD', 'Change %']));
        ['LAB', 'PA', 'SCAN', 'IR', 'OTHER'].forEach(type => {
            const a = mA.byType[type] || 0, b = mB.byType[type] || 0, aAvg = a / wdA, bAvg = b / wdB;
            wsTypes.addRow([svcLabelBi(type), a, Number(aAvg.toFixed(2)), b, Number(bAvg.toFixed(2)), periodChangeValue(aAvg, bAvg)]);
        });
        autoWidth(wsTypes, [34, 16, 16, 16, 16, 14]);

        const wsMdt = wb.addWorksheet('MDT Intervention Types');
        styleHeaderRow(wsMdt.addRow(['Intervention Type', 'Period A Requests', 'Period A / WD', 'Period B Requests', 'Period B / WD', 'Change %']));
        Object.keys(INTERVENTION_TYPES).forEach(code => {
            const a = mdtCategoryTotal(mmA, code), b = mdtCategoryTotal(mmB, code), aAvg = a / wdA, bAvg = b / wdB;
            wsMdt.addRow([INTERVENTION_TYPES[code], a, Number(aAvg.toFixed(2)), b, Number(bAvg.toFixed(2)), periodChangeValue(aAvg, bAvg)]);
        });
        autoWidth(wsMdt, [36, 18, 16, 18, 16, 14]);

        const wsConv = wb.addWorksheet('Conversion (Dept x Source)');
        styleHeaderRow(wsConv.addRow(['Source', 'Department', 'Revenue counted from', 'Period A Prescribed', 'Period A Converted', 'Period A Rate (%)', 'Period B Prescribed', 'Period B Converted', 'Period B Rate (%)', 'Change (pp)', 'Change % (relative)']));
        ['daycare', 'outpatient'].forEach(src => {
            ['LAB', 'PA', 'SCAN', 'IR', null].forEach(code => {
                const a = convOf(mA, src, code), b = convOf(mB, src, code), pp = periodChangePP(a.rate, b.rate);
                wsConv.addRow([SOURCE_LABELS[src], code ? svcLabel(code) : 'Overall', code ? CONV_REVENUE_DEPT[code] + ' only' : 'Any of the 4 departments',
                    a.prescribed, a.converted, Number(a.rate.toFixed(1)), b.prescribed, b.converted, Number(b.rate.toFixed(1)),
                    Number(pp.value.toFixed(1)), periodChangeValue(a.rate, b.rate)]);
            });
        });
        autoWidth(wsConv, [14, 26, 30, 18, 18, 16, 18, 18, 16, 12, 18]);

        const buffer = await wb.xlsx.writeBuffer();
        downloadWorkbookBuffer(buffer, `prescribing_two_period_comparison_${localISODate(new Date())}.xlsx`);
    }

    async function exportCompareExcel() {
        try {
            await exportCompareWorkbook();
        } catch (e) {
            console.error('Comparison export failed:', e);
            window.showToast ? window.showToast('Comparison export failed', 'error') : alert('Comparison export failed: ' + (e.message || e));
        }
    }

    /* ═══════════════════════════ POWERPOINT EXPORT (comparison panel) ═══════════════════════════
     * Two things happen here:
     *   1) ensurePptxGenJS() lazily loads the PptxGenJS library from the CDN
     *      the first time the button is clicked, caching it on window — so
     *      we don't pay the ~500KB cost on dashboard load.
     *   2) exportComparePptx() builds the payload from the SAME lastCompare
     *      object the Excel export uses, hands it to the prescribing-pptx-
     *      export.js module (loaded by loader.js as window.PrescribingPptxExport),
     *      and triggers a browser download of the generated .pptx.
     *
     * The heavy lifting (slide layout, styling, charts) lives entirely in
     * modules/prescribing-pptx-export.js — this function is just the UI
     * glue: guard → load library → build payload → build deck → save. */
    async function ensurePptxGenJS() {
        if (window.PptxGenJS) return window.PptxGenJS;
        return new Promise(resolve => {
            const s = document.createElement('script');
            s.src = 'https://cdn.jsdelivr.net/npm/pptxgenjs@3.12.0/dist/pptxgen.bundle.js';
            s.onload = () => resolve(window.PptxGenJS);
            s.onerror = () => { console.warn('pptxgenjs unavailable'); resolve(null); };
            document.head.appendChild(s);
        });
    }

    async function exportComparePptx() {
        const toast = (msg) => window.showToast ? window.showToast(msg, 'error') : alert(msg);
        if (!lastCompare) return toast('Run a comparison first');
        if (!window.PrescribingPptxExport) return toast('PowerPoint module (prescribing-pptx-export.js) is not loaded');
        const btn = document.getElementById('pdComparePptxBtn');
        const original = btn ? btn.innerHTML : '';
        if (btn) { btn.disabled = true; btn.innerHTML = '<i class="ri-loader-4-line animate-spin"></i> Building…'; }
        try {
            const PptxGen = await ensurePptxGenJS();
            if (!PptxGen) return toast('PowerPoint library (pptxgenjs) failed to load');
            const payload = window.PrescribingPptxExport.buildPayloadFromCompare(lastCompare, {
                normalization: state.compareNormalization,
                interventionTypes: INTERVENTION_TYPES,
                currentPeriod: A_IS_CURRENT ? 'A' : 'B',
            });
            const pptx = window.PrescribingPptxExport.buildComparePptx(PptxGen, payload);
            await pptx.writeFile({ fileName: `prescribing_two_period_comparison_${localISODate(new Date())}.pptx` });
        } catch (e) {
            console.error('Comparison PowerPoint export failed:', e);
            toast('PowerPoint export failed: ' + (e.message || e));
        } finally {
            if (btn) { btn.disabled = false; btn.innerHTML = original; }
        }
    }

    /* ═══════════════════════════ MAIN RENDER PASS ═══════════════════════════ */
    function renderAll() {
        const { from, to } = getDateRange();
        const m = computeMetrics(rawRows, from, to);
        lastMetrics = m;
        lastPeriodLabel = state.period === 'all' ? 'Full archive' : `${from} → ${to}`;

        renderKPIs(m);
        destroyCharts();
        renderTrendChart(m);
        renderStatusChart(m);
        renderTypeChart(m);
        renderTurnaround(m);
        renderServiceTypeConversion(m);
        renderDocSummary(m);
        // Billing-department chart lives inside a collapsed-by-default card;
        // only (re)draw it if the card is currently expanded, otherwise skip
        // to avoid sizing a Chart.js canvas that has zero visible width.
        const billBody = document.getElementById('pdBillDeptBody');
        if (billBody && !billBody.classList.contains('hidden')) renderConversionChart(m);
        const drillPanel = document.getElementById('pdSvcConvDrill');
        if (drillPanel) drillPanel.classList.add('hidden'); // period changed — collapse any open drill-down
        renderPhysicianTable(m);
        renderTestTable(m);
        renderMdtAll();
        if (state.compareMode && lastCompare) renderComparePanel();

        if (state.deepPhysician) renderDeepDive(state.deepPhysician, m);
    }

    /* ═══════════════════════════ PUBLIC API ═══════════════════════════ */
    window._pd = {
        setPeriod(p) {
            state.period = p;
            state.deepPhysician = null;
            renderShell();
            if (p !== 'custom') renderAll();
            else renderPhysicianTable(lastMetrics || { physicianList: [] });
        },
        setCustom() {
            const f = document.getElementById('pdFrom')?.value;
            const t = document.getElementById('pdTo')?.value;
            if (f) state.customFrom = f;
            if (t) state.customTo = t;
            if (state.customFrom && state.customTo) renderAll();
        },
        async refresh() {
            const btn = event?.target?.closest('button');
            if (btn) { btn.disabled = true; }
            await ensureData(true);
            if (lastCompare) {
                const { fromA, toA, fromB, toB } = lastCompare;
                lastCompare = buildComparisonState(fromA, toA, fromB, toB);
            }
            renderShell();
            renderAll();
            if (btn) { btn.disabled = false; }
        },
        toggleCompare() {
            state.compareMode = !state.compareMode;
            if (!state.compareMode) {
                state.cmpA = { from: null, to: null };
                state.cmpB = { from: null, to: null };
                lastCompare = null;
                if (charts.compare) { try { charts.compare.destroy(); } catch (e) {} delete charts.compare; }
            }
            renderShell();
            renderAll();
        },
        closeCompare() {
            state.compareMode = false;
            state.cmpA = { from: null, to: null };
            state.cmpB = { from: null, to: null };
            lastCompare = null;
            if (charts.compare) { try { charts.compare.destroy(); } catch (e) {} delete charts.compare; }
            renderShell();
            renderAll();
        },
        setCompareNormalization(source) {
            state.compareNormalization = source === 'daycare' ? 'daycare' : 'outpatient';
            if (!lastCompare) return;
            const { fromA, toA, fromB, toB } = lastCompare;
            lastCompare = buildComparisonState(fromA, toA, fromB, toB);
            renderComparePanel();
        },
        async runCompare() {
            const fromA = document.getElementById('pdCmpFromA')?.value;
            const toA   = document.getElementById('pdCmpToA')?.value;
            const fromB = document.getElementById('pdCmpFromB')?.value;
            const toB   = document.getElementById('pdCmpToB')?.value;
            if (!fromA || !toA || !fromB || !toB) {
                window.showToast ? window.showToast('Select start and end dates for both periods', 'error') : alert('Select start and end dates for both periods');
                return;
            }
            if (fromA > toA || fromB > toB) {
                window.showToast ? window.showToast('A period start date cannot be after its end date', 'error') : alert('A period start date cannot be after its end date');
                return;
            }
            state.cmpA = { from: fromA, to: toA };
            state.cmpB = { from: fromB, to: toB };
            try {
                await ensureData(false);
                lastCompare = buildComparisonState(fromA, toA, fromB, toB);
                renderComparePanel();
            } catch (err) {
                console.error('Prescription comparison error:', err);
                const panel = document.getElementById('pdCompare');
                if (panel) panel.innerHTML = `<div class="bg-rose-50 border border-rose-200 text-rose-700 rounded-xl p-4 text-sm">Comparison failed: ${esc(err.message || String(err))}</div>`;
            }
        },
        sortPhysicians(col) {
            if (state.physicianSort.col === col) state.physicianSort.dir = state.physicianSort.dir === 'asc' ? 'desc' : 'asc';
            else state.physicianSort = { col, dir: 'desc' };
            if (lastMetrics) renderPhysicianTable(lastMetrics);
        },
        filterPhysicians(v) { state.physicianSearch = v; if (lastMetrics) renderPhysicianTable(lastMetrics); },
        filterTests(v) { state.testSearch = v; if (lastMetrics) renderTestTable(lastMetrics); },
        sortMdtClinics(col) {
            if (state.mdtClinicSort.col === col) state.mdtClinicSort.dir = state.mdtClinicSort.dir === 'asc' ? 'desc' : 'asc';
            else state.mdtClinicSort = { col, dir: 'desc' };
            if (lastMdtMetrics) renderMdtClinicTable(lastMdtMetrics);
        },
        filterMdtClinics(v) { state.mdtClinicSearch = v; if (lastMdtMetrics) renderMdtClinicTable(lastMdtMetrics); },
        openDeep(name) { state.deepPhysician = name; if (lastMetrics) renderDeepDive(name, lastMetrics); },
        toggleCard(id) {
            const body = document.getElementById(id + 'Body');
            const chev = document.getElementById(id + 'Chev');
            if (!body) return;
            const opening = body.classList.contains('hidden');
            body.classList.toggle('hidden');
            if (chev) chev.classList.toggle('pd-rot');
            if (opening && id === 'pdBillDept' && lastMetrics) {
                if (charts.conv) { try { charts.conv.destroy(); } catch (e) {} }
                renderConversionChart(lastMetrics);
            }
        },
        openSvcConvDrill(type) { renderSvcConvDrill(type); },
        closeDeep() {
            state.deepPhysician = null;
            const panel = document.getElementById('pdDeep');
            if (panel) panel.classList.add('hidden');
        },
        exportExcel,
        exportCompareExcel,
        exportComparePptx,
    };

    /* ═══════════════════════════ ENTRY POINT ═══════════════════════════ */
    window.loadPrescribingDashboard = async function () {
        const section = document.getElementById('prescribingDashboardSection');
        if (!section || section.classList.contains('hidden')) return;

        // Access is decided by the per-user grants set in إدارة المستخدمين
        // (access-control.js). The owner-only lock and the hardcoded role list
        // were removed; the role list below is only a fallback in case
        // access-control.js failed to load.
        if (window.AccessControl) {
            if (!window.AccessControl.guard('prescribingDashboardSection', 'prescribingdashboard', 'Prescriptions-Tracker-Dashboard')) return;
        } else {
            const role = window.currentUserRole || window.currentUserProfile?.role || localStorage.getItem('_cachedUserRole') || '';
            if (!['admin', 'manager', 'supervisor', 'staff', 'viewer', 'dept_viewer'].includes(role)) {
                section.innerHTML = `
                    <div class="flex flex-col items-center justify-center py-20 text-gray-400">
                        <i class="ri-lock-line text-6xl mb-4 opacity-30"></i>
                        <p class="text-xl font-semibold text-gray-600">Access Restricted</p>
                        <p class="text-sm mt-2">The prescribing dashboard is not available for your role.</p>
                    </div>`;
                return;
            }
        }

        renderShell();
        try {
            await ensureData(false);
            renderShell();
            renderAll();
        } catch (err) {
            console.error('Prescribing dashboard load error:', err);
            const kpiEl = document.getElementById('pdKPIs');
            if (kpiEl) kpiEl.innerHTML = `
                <div class="col-span-full text-center py-8">
                    <p class="text-red-500 font-semibold">Failed to load prescribing dashboard data</p>
                    <p class="text-xs text-gray-400 mt-1">${esc(err.message || String(err))}</p>
                    <button onclick="window.loadPrescribingDashboard()" class="mt-3 px-4 py-2 bg-indigo-600 text-white text-sm rounded-lg hover:bg-indigo-700">Retry</button>
                </div>`;
        }
    };

    window.prescribingDashboardReady = true;
    console.log('💊 Prescribing Dashboard module loaded');
})();