/**
 * leakage-monitor.js — "مراقب التسرب المالي"
 *
 * The screen on top of the universal matching engine (leakage_engine_v2.sql).
 * The engine decides what is a leak; this file only READS its results and
 * sends the user's decisions back (run now, dismiss, undo, settings).
 * No leakage logic lives here, so the screen can never disagree with the engine.
 *
 * DATABASE OBJECTS USED
 *   v_leakage_findings      findings + patient name / national id / department
 *   leakage_findings        evidence JSON, loaded lazily when a row is opened
 *   leakage_runs            run history
 *   v_ingest_coverage       what period each upload covers (stale-data warning)
 *   leakage_settings        editable rules   (writes via leakage_set_setting)
 *   rpc leakage_run, leakage_dismiss, leakage_patient_duplicates   (leakage_monitor.sql / engine_v2)
 *   rpc leakage_request_run, leakage_undismiss, leakage_dismiss_bulk (leakage_ui_addons.sql)
 *   04_checkpoints_and_mapping.sql: v_lk_checkpoints, v_lk_cp_period, v_lk_cp_dept, v_lk_cp_patient, v_lk_cp_pairs,
 *     v_lk_code_link(+_summary), v_lk_mapping_log; rpc lk_relink_code, lk_apply_reference_fixes, lk_relink_undo  (tabs: نقاط التحقق, ربط الأكواد)
 *   02_emr_scan_mapping.sql (Dec 2026, scan data = HIS worklist matched by EMR number, no RIS): v_emr_map_health, v_emr_scan_status,
 *     v_emr_scan_unmapped  → the "EMR / الأشعة" panel at the bottom of the نقاط التحقق tab. Read-only; panel hides itself if the views are missing.
 *
 * EMERGENCY LAB (Dec 2026): check ELAB "معمل الطوارئ", produced by leakage_run_emergency_lab (emergency_lab/sql/01..02). Lab visits whose
 *   Department(VisitDoctor) = Emergency are judged against revenue saved under the Emergency department (leakage_settings.emerg_dept_id = 7)
 *   with service type "lab investigation" (emerg_lab_service_type_id = 2), direct entries only. It is a department of its own here:
 *   pick it in the department cards, then use the same الفروقات / المطابَق / غير مطابَق tabs as every other check. No logic lives in this file.
 *
 * MONEY RULES (so the headline number is never inflated)
 *   - The EGP headline counts only HARD findings that are OPEN.
 *   - "Soft" findings (orders never performed) are counted, never summed.
 *   - A finding with no price on file counts as 1 item with no amount, and the
 *     headline is then labelled a lower bound. Findings priced from a partial
 *     price list are flagged too.
 *
 * Loaded by loader.js as modules/leakage-monitor.js.
 */
(function () {
    'use strict';

    const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
    const SECTION_ID = 'leakageMonitorSection';
    const RUN_FN_TIMEOUT_MS = 150000;
    const POLL_EVERY_MS = 10000;   // was 5000: every poll is a DB call, and the DB is the thing that freezes
    const POLL_MAX_MS = 45 * 60 * 1000;
    const STALE_UPLOAD_DAYS = 3;       // upload coverage older than this → amber
    const STALE_RUN_HOURS = 36;        // no successful run for this long → red
    const PAGE_SIZES = [25, 50, 100, 200];

    // ── Vocabulary ───────────────────────────────────────────────────────
    const CHECKS = {
        LAB:   { ar: 'معمل',            icon: 'ri-test-tube-line',      chip: 'bg-sky-50 text-sky-700 border-sky-200' },
        PA:    { ar: 'باثولوجي',        icon: 'ri-microscope-line',     chip: 'bg-fuchsia-50 text-fuchsia-700 border-fuchsia-200' },
        ELAB:  { ar: 'معمل الطوارئ',    icon: 'ri-first-aid-kit-line',  chip: 'bg-red-50 text-red-700 border-red-200' },
        SCAN:  { ar: 'أشعة',            icon: 'ri-scan-2-line',         chip: 'bg-indigo-50 text-indigo-700 border-indigo-200' },
        PHARM: { ar: 'صيدلية',          icon: 'ri-capsule-line',        chip: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
        BMT:   { ar: 'زراعة نخاع',      icon: 'ri-heart-pulse-line',    chip: 'bg-rose-50 text-rose-700 border-rose-200' },
        ICU:   { ar: 'رعاية مركزة',     icon: 'ri-hospital-line',       chip: 'bg-orange-50 text-orange-700 border-orange-200' },
        SURG:  { ar: 'عمليات',          icon: 'ri-surgical-mask-line',  chip: 'bg-teal-50 text-teal-700 border-teal-200' },
        IR:    { ar: 'أشعة تداخلية',    icon: 'ri-syringe-line',        chip: 'bg-cyan-50 text-cyan-700 border-cyan-200' },
        ECON:  { ar: 'اقتصادي',         icon: 'ri-bank-card-line',      chip: 'bg-amber-50 text-amber-700 border-amber-200' },
        ORD:   { ar: 'طلبات لم تُنفَّذ', icon: 'ri-file-list-3-line',    chip: 'bg-gray-100 text-gray-600 border-gray-200' },
    };
    const CHECK_ORDER = ['LAB', 'PA', 'ELAB', 'SCAN', 'PHARM', 'BMT', 'ICU', 'SURG', 'IR', 'ECON', 'ORD'];
    const CHART_COLORS = { LAB: '#0ea5e9', PA: '#d946ef', ELAB: '#ef4444', SCAN: '#6366f1', PHARM: '#10b981', BMT: '#f43f5e', ICU: '#f97316', SURG: '#14b8a6', IR: '#06b6d4', ECON: '#f59e0b', ORD: '#9ca3af' };

    const KINDS = {
        missing:             { ar: 'غير مسجَّل',              cls: 'bg-red-50 text-red-700 border-red-200' },
        short:               { ar: 'قيمة ناقصة',              cls: 'bg-amber-50 text-amber-700 border-amber-200' },
        wrong_value:         { ar: 'قيمة غير مطابقة',          cls: 'bg-amber-50 text-amber-700 border-amber-200' },
        identity_mismatch:   { ar: 'إيراد تحت ملف آخر',        cls: 'bg-violet-50 text-violet-700 border-violet-200' },
        unresolved_patient:  { ar: 'مريض غير مطابق لملف',      cls: 'bg-pink-50 text-pink-700 border-pink-200' },
        order_not_performed: { ar: 'طلب لم يُنفَّذ',           cls: 'bg-gray-100 text-gray-600 border-gray-200' },
        revenue_without_service: { ar: 'إيراد بلا خدمة مقابلة', cls: 'bg-rose-50 text-rose-700 border-rose-200' },
        bill_missing:        { ar: 'لا توجد فاتورة رعاية',    cls: 'bg-orange-50 text-orange-700 border-orange-200' },
        over:                { ar: 'إيراد أعلى من الفاتورة',   cls: 'bg-sky-50 text-sky-700 border-sky-200' },
        meds_mismatch:       { ar: 'أدوية لا تطابق الفاتورة',  cls: 'bg-teal-50 text-teal-700 border-teal-200' },
        count_mismatch:      { ar: 'اختلاف في العدد',           cls: 'bg-amber-50 text-amber-700 border-amber-200' },
    };

    const STATUS_AR = { open: 'مفتوح', resolved: 'تم الحل', dismissed: 'مستبعد' };

    const DISMISS_REASONS = [
        'خدمة غير قابلة للفوترة (مجانية / تحمّلها المستشفى)',
        'تمت الفوترة في قسم أو بطريقة أخرى',
        'الخدمة لم تُنفَّذ فعليًا',
        'ملف مريض مكرر — تم التصحيح',
        'أخرى',
    ];

    // Plain-language meaning of each engine setting (shown in the settings tab)
    const SETTING_HELP = {
        go_live_date:              'تُتجاهل أي أحداث قبل هذا التاريخ',
        grace_days:                'مهلة بالأيام قبل اعتبار الحدث تسرّبًا',
        match_days_before:         'عدد الأيام قبل الحدث التي يُقبل فيها الإيراد',
        match_days_after:          'عدد الأيام بعد الحدث التي يُقبل فيها الإيراد',
        economy_match_window_days: 'نافذة مطابقة الدخول الاقتصادي (أيام)',
        short_tolerance_pct:       'نسبة السماح قبل اعتبار الإيراد ناقصًا (%)',
        pharm_abs_tolerance:       'سماح الصيدلية بالجنيه (قيمة مطلقة)',
        pharm_pct_tolerance:       'سماح الصيدلية كنسبة (%)',
        pharm_grace_days:          'مهلة إضافية لإيراد الصيدلية بعد نهاية الشهر (أيام)',
        order_stale_days:          'بعد كم يوم يُعتبر الطلب غير المنفَّذ متروكًا',
        order_service_window_days: 'المدة التي يُبحث فيها عن تنفيذ للطلب (أيام)',
        lab_done_statuses:         'حالات المعمل التي تعني أن التحليل تم',
        ris_done_statuses:         'أكواد حالة الأشعة التي تعني أن الفحص تم',
        lab_dept_id: 'رقم قسم المعمل', scan_dept_id: 'رقم قسم الأشعة', ir_dept_id: 'رقم قسم الأشعة التداخلية',
        pa_dept_id: 'رقم قسم الباثولوجي', icu_dept_id: 'رقم قسم الرعاية المركزة',
        pharm_outpatient_dept_id: 'رقم صيدلية الخارجي', pharm_daycare_dept_id: 'رقم صيدلية الداي كير',
        pharm_inpatient_dept_id: 'رقم صيدلية الداخلي',
        adm_match_days_after: 'مهلة الإيراد بعد تاريخ الدخول (أيام) — زرع نخاع / عمليات / أشعة تداخلية',
        adm_match_days_before: 'أيام قبل تاريخ الدخول يُقبل فيها الإيراد',
        adm_surg_dept_id: 'رقم قسم العمليات', adm_bmt_dept_id: 'رقم قسم زرع النخاع (فارغ = بحث بالاسم)',
        bmt_price_state_fund: 'سعر باقة زرع النخاع — نفقة الدولة (فئة 4)',
        bmt_price_health_ins: 'سعر باقة زرع النخاع — التأمين الصحي (فئة 1)',
        bmt_price_uhia: 'سعر باقة زرع النخاع — التأمين الشامل (فئة 6)',
        bmt_price_other: 'سعر باقة زرع النخاع — باقي الفئات',
        icu_bill_grace_days: 'الرعاية: مهلة إصدار الفاتورة بعد الخروج (أيام) — قبلها يُعامل كمقيم',
        icu_missing_grace_days: 'الرعاية: مهلة تسجيل أول إيراد بعد الدخول (أيام)',
        icu_bill_categories: 'الرعاية: الفئات المالية التي لها فاتورة (مثال 1,4,6)',
        icu_revenue_after_days: 'الرعاية: أيام إضافية بعد الخروج يُقبل فيها الإيراد',
        icu_match_days_before: 'الرعاية: أيام قبل الدخول يُقبل فيها الإيراد',
        icu_tolerance_abs: 'الرعاية: سماح الفرق بين الفاتورة والإيراد (ج.م)',
        icu_tolerance_pct: 'الرعاية: سماح الفرق كنسبة (%)',
        lab_strict_direct: 'المعمل: true = زيارات الأقسام المحددة في lab_direct_visit_depts تُطابَق فقط مع إيراد أدخله المعمل/الباثولوجي مباشرة',
        lab_direct_visit_depts: 'المعمل: أسماء أقسام الزيارة التي تُعتبر تحصيلًا مباشرًا من المعمل (قائمة JSON)',
        pharm_exclude_dept_ids: 'الصيدلية: أرقام أقسام تُستبعد من إيراد الدواء (مفصولة بفاصلة)',
        emerg_lab_enabled: 'معمل الطوارئ: true = تشغيل فحص معمل الطوارئ مع كل فحص',
        emerg_dept_id: 'معمل الطوارئ: رقم قسم الطوارئ الذي يُسجَّل تحته الإيراد (7)',
        emerg_lab_service_type_id: 'معمل الطوارئ: رقم نوع الخدمة «تحاليل» في جدول أنواع الخدمات (2)',
        emerg_visit_dept_names: 'معمل الطوارئ: أسماء قسم الزيارة (Department VisitDoctor) التي تُعتبر طوارئ — قائمة JSON بحروف صغيرة',
        emerg_lab_service_types: 'معمل الطوارئ (اختياري): نصوص إضافية لنوع الخدمة كما تُحفظ في الإيراد — قائمة JSON',
    };

    const SOURCE_LABELS = { LAB: 'المعمل والباثولوجي', RIS: 'الأشعة (RIS)', PHARM: 'الصيدلية' };
    const PHARMACY_LABELS = { OUTPATIENT: 'الخارجي', DAYCARE: 'الداي كير', INPATIENT: 'الداخلي' };
    // Pharmacies the engine compares against revenue. One that has no upload is shown in red, the same way a
    // missing source is. Remove a key here if that pharmacy is not part of the check.
    const EXPECTED_PHARMACIES = ['OUTPATIENT', 'DAYCARE', 'INPATIENT'];

    // ── State ────────────────────────────────────────────────────────────
    const S = {
        tab: 'list',
        loading: false,
        loadErrors: [],
        findings: [],
        runs: [],
        coverage: [],
        settings: [],
        cats: new Map(),
        f: { status: 'open', severity: 'hard', check: '', kind: '', q: '', from: '', to: '', minGap: '', catMode: 'include', cats: [], revDept: '' },
        catOpen: false,
        sort: { key: 'gap', dir: 'desc' },
        page: 1,
        pageSize: 50,
        selected: new Set(),
        expanded: new Set(),
        evCache: new Map(),
        running: false,
        runMsg: '',
        runUi: null,          // live run report: phases, steps, log, error, per-department diff
        dups: null,
        dupsLoading: false,
        dupsError: '',
        dupThreshold: 0.85,
        dismissQ: '',
        charts: [],
        sub: 'disc',          // inside a department: 'disc' | 'matched' | 'unmatched'
        side: 'data',         // inside 'unmatched': 'data' (uploaded, no revenue) | 'rev' (revenue, no uploaded data)
        matched: {},          // check_code -> { rows, loading, err }
        audit: { summary: null, rows: null, loading: false, err: '', src: '', side: 'service', verdict: '', proof: {}, open: new Set() },
    };
    // A finding of these kinds is an entry that has NO counterpart on the other side.
    const DATA_ONLY_KINDS = new Set(['missing', 'unresolved_patient']);      // uploaded department data, no revenue entry
    const REV_ONLY_KINDS = new Set(['revenue_without_service']);            // revenue entry, no uploaded department data
    const subActive = () => !!S.f.check && S.f.check !== 'ORD';
    const effSub = () => S.sub === 'unmatched' ? S.side : S.sub;
    function inSub(f, sub) {
        if (!subActive()) return true;
        if (sub === 'data') return DATA_ONLY_KINDS.has(f.kind);
        if (sub === 'rev') return REV_ONLY_KINDS.has(f.kind);
        return !DATA_ONLY_KINDS.has(f.kind) && !REV_ONLY_KINDS.has(f.kind);   // 'disc'
    }

    // ── Small helpers ────────────────────────────────────────────────────
    const $ = (id) => document.getElementById(id);
    const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const num = (v) => (v === null || v === undefined || v === '' || isNaN(Number(v))) ? null : Number(v);
    const egp = (v) => v == null ? '—' : Math.round(v).toLocaleString('en-US');
    const headers = () => ({ ...(window.getHeaders ? window.getHeaders() : {}) });
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));

    function todayStr() {
        const d = new Date();
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }
    function dayNum(s) { // 'YYYY-MM-DD' → whole days since epoch, timezone-proof
        if (!s) return null;
        const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s));
        return m ? Math.floor(Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000) : null;
    }
    // Financial category helpers. A row's category comes from its matched revenue entry, else from the patient's
    // registered category (decided in SQL: v_leakage_cat / v_leakage_matched_cat / v_leakage_audit_cat, file 05).
    const catName = (id) => id == null ? '—' : (S.cats.get(Number(id)) || String(id));
    function catOk(x) {
        const L = S.f.cats; if (!L || !L.length) return true;
        const id = x.fin_cat_id == null ? 'none' : String(x.fin_cat_id), has = L.includes(id);
        return S.f.catMode === 'exclude' ? !has : has;
    }
    function catCell(x) {
        if (x.fin_cat_id == null) return '<span class="text-gray-300">—</span>';
        const fromPatient = x.fin_cat_src === 'patient';
        return `<span class="text-xs ${fromPatient ? 'text-gray-500' : 'text-gray-800'}" title="${fromPatient ? 'من ملف المريض (لا يوجد إيراد مطابق)' : 'من قيد الإيراد المطابق'}">${esc(catName(x.fin_cat_id))}${fromPatient ? ' <span class="text-[10px] text-gray-400">(ملف)</span>' : ''}</span>`;
    }
    // Department that SUBMITTED the revenue: for revenue-only findings the entry itself, otherwise the first matched entry.
    const revDeptOf = (f) => f.rdn || f.rd0 || '';
    const deptOptions = () => [...new Set(S.findings.map(revDeptOf).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ar'));
    // Revenue with no uploaded service: was it recorded under the service's own department, or another one?
    function revDeptCell(f) {
        if (!REV_ONLY_KINDS.has(f.kind)) return '';
        const own = f.ownd === 'true', dn = (CHECKS[f.check_code] || {}).ar || f.check_code;
        if (own) return badge(`داخل قسم ${dn} نفسه`, 'bg-emerald-50 text-emerald-700 border-emerald-200');
        const via = f.adn && f.adn !== f.rdn ? ` ← ${f.adn}` : '';
        return badge(`قسم آخر: ${f.rdn || '—'}${via}`, 'bg-amber-50 text-amber-800 border-amber-200');
    }
    const inRange = (f) => { const d = String(f.event_date || '').slice(0, 10); return !(S.f.from && d < S.f.from) && !(S.f.to && d > S.f.to) && catOk(f); };
    function ageDays(s) { const a = dayNum(s), b = dayNum(todayStr()); return a == null ? null : b - a; }
    function fmtDateTime(ts) {
        if (!ts) return '—';
        try { return new Date(ts).toLocaleString('en-GB', { timeZone: 'Africa/Cairo', dateStyle: 'short', timeStyle: 'short' }); }
        catch (e) { return String(ts); }
    }
    function normAr(t) { // same folding as leakage_norm_ar() in SQL
        return String(t || '').toLowerCase().replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/ؤ/g, 'و').replace(/ئ/g, 'ي').replace(/\s+/g, ' ').trim();
    }
    function errMsg(e) {
        const d = e && e.response && e.response.data;
        return (d && (d.message || d.hint || d.details)) || (e && e.message) || String(e);
    }
    function isMissingFn(e) {
        const d = e && e.response && e.response.data;
        return (d && d.code === 'PGRST202') || (e && e.response && e.response.status === 404);
    }
    function isTimeout(e) {
        const d = e && e.response && e.response.data;
        const st = e && e.response && e.response.status;
        return (e && e.code === 'ECONNABORTED') || st === 504 || st === 502 || st === 408
            || (d && (d.code === '57014' || /timeout/i.test(String(d.message || ''))))
            || /timeout/i.test(String((e && e.message) || ''));
    }

    // Every call goes through SessionManager.safeQuery when present, so an expired token is refreshed once.
    function guarded(fn) {
        return (window.SessionManager && window.SessionManager.safeQuery) ? window.SessionManager.safeQuery(fn) : fn();
    }
    function apiGet(path) {
        return guarded(() => axios.get(`${SUPABASE_URL}/rest/v1/${path}`, { headers: headers() })).then(r => r.data);
    }
    function rpc(name, body, timeout) {
        return guarded(() => axios.post(`${SUPABASE_URL}/rest/v1/rpc/${name}`, body || {}, {
            headers: { ...headers(), 'Content-Type': 'application/json' },
            timeout: timeout || 60000,
        })).then(r => r.data);
    }
    async function pagedGet(baseQuery) {
        if (window.fetchAllPages) return window.fetchAllPages(`${SUPABASE_URL}/rest/v1/${baseQuery}`, headers());
        let all = [], off = 0;
        for (;;) {
            const rows = await apiGet(`${baseQuery}&limit=1000&offset=${off}`);
            all = all.concat(rows);
            if (rows.length < 1000) break;
            off += 1000;
        }
        return all;
    }

    // Keyset paging: every page reads only its own 1000 rows through the primary key.
    // (offset paging re-sorted and re-read the whole table for every page)
    async function keysetGet(baseQuery, idCol) {
        let all = [], last = 0;
        for (;;) {
            const rows = await apiGet(`${baseQuery}&${idCol}=gt.${last}&order=${idCol}.asc&limit=1000`);
            all = all.concat(rows);
            if (rows.length < 1000) break;
            last = rows[rows.length - 1][idCol];
        }
        return all;
    }

    // ── Derived values ───────────────────────────────────────────────────
    // Money at stake for one finding. null = no price on file (never silently 0).
    function gapOf(f) {
        if (f.severity === 'soft') return null;
        if (f.gap_egp != null) return Number(f.gap_egp);
        if (f.expected_egp != null) return Number(f.expected_egp);
        return null;
    }
    const isPartial = (f) => f.pc === 'false';

    function computeKpis() {
        const k = { gap: 0, unknown: 0, partial: 0, expected: 0, recorded: 0, open: 0, byCheck: {}, softOpen: 0,
                    identityN: 0, identityGap: 0, resolved7: 0, resolvedAuto7: 0, dismissed: 0, oldest: 0 };
        CHECK_ORDER.forEach(c => { k.byCheck[c] = { n: 0, gap: 0, unknown: 0 }; });
        const t = dayNum(todayStr());
        for (const f of S.findings) {
            if (f.status === 'open') {
                if (!inRange(f)) continue;
                if (REV_ONLY_KINDS.has(f.kind)) continue;     // revenue without a service: listed in its tab, not counted as lost money
                if (f.severity === 'soft') { k.softOpen++; (k.byCheck[f.check_code] || (k.byCheck[f.check_code] = { n: 0, gap: 0, unknown: 0 })).n++; continue; }
                k.open++;
                const g = gapOf(f);
                const b = k.byCheck[f.check_code] || (k.byCheck[f.check_code] = { n: 0, gap: 0, unknown: 0 });
                b.n++;
                if (g == null) { k.unknown++; b.unknown++; } else { k.gap += g; b.gap += g; }
                if (isPartial(f)) k.partial++;
                if (f.expected_egp != null) { k.expected += Number(f.expected_egp); k.recorded += Number(f.recorded_egp || 0); }
                if (f.kind === 'identity_mismatch') { k.identityN++; if (g != null) k.identityGap += g; }
                const a = ageDays(f.event_date); if (a != null && a > k.oldest) k.oldest = a;
            } else if (f.status === 'resolved' && f.resolved_at) {
                const rd = dayNum(String(f.resolved_at).slice(0, 10));
                if (rd != null && t - rd <= 7) { k.resolved7++; if (f.resolution === 'auto') k.resolvedAuto7++; }
            } else if (f.status === 'dismissed') k.dismissed++;
        }
        return k;
    }

    function filtered(subOverride) {
        const F = S.f, q = normAr(F.q), minGap = num(F.minGap), sub = subOverride || effSub();
        let rows = S.findings.filter(f => {
            if (!inSub(f, sub)) return false;
            if (F.status && f.status !== F.status) return false;
            if (F.severity && (f.severity || 'hard') !== F.severity) return false;
            if (F.check && f.check_code !== F.check) return false;
            if (F.kind && f.kind !== F.kind) return false;
            if (F.revDept) { const d = revDeptOf(f); if (F.revDept === '__none' ? d : d !== F.revDept) return false; }
            if (!inRange(f)) return false;
            if (minGap != null) { const g = gapOf(f); if (g == null || g < minGap) return false; }
            if (q) {
                const hay = normAr(`${f.patient_name || ''} ${f.national_id || ''} ${f.nid_ev || ''} ${f.summary || ''} ${f.dept_name || ''}`);
                if (!hay.includes(q)) return false;
            }
            return true;
        });
        const { key, dir } = S.sort, m = dir === 'asc' ? 1 : -1;
        const val = {
            gap:   (f) => gapOf(f) ?? -1,
            date:  (f) => dayNum(f.event_date) ?? 0,
            age:   (f) => -(dayNum(f.event_date) ?? 0),
            patient: (f) => normAr(f.patient_name),
            check: (f) => CHECK_ORDER.indexOf(f.check_code),
            cat:   (f) => normAr(catName(f.fin_cat_id)),
        }[key] || (() => 0);
        rows.sort((a, b) => { const x = val(a), y = val(b); return (x < y ? -1 : x > y ? 1 : 0) * m || (a.id - b.id); });
        return rows;
    }

    // ── Data loading ─────────────────────────────────────────────────────
    async function loadAll() {
        S.loadErrors = [];
        const guard = (label, p) => p.catch(e => { S.loadErrors.push(`${label}: ${errMsg(e)}`); return null; });
        const [findings, runs, cov, settings, cats, catRows] = await Promise.all([
            guard('النتائج', keysetGet('v_leakage_findings?select=id,finding_key,check_code,kind,patient_id,department_id,event_date,expected_egp,recorded_egp,gap_egp,severity,summary,status,first_seen,last_seen,resolved_at,resolution,patient_name,national_id,dept_name,pc:evidence->>price_complete,al:evidence->alias,nid_ev:evidence->>national_id,ownd:evidence->>in_own_dept,rdn:evidence->>rev_dept_name,adn:evidence->>actual_dept_name,rd0:evidence->recorded_rows->0->>dept_name', 'id')),
            guard('سجل التشغيل', apiGet('leakage_runs?select=id,trigger,started_at,finished_at,status,counts,error&order=id.desc&limit=30')),
            guard('تغطية الرفع', apiGet('v_ingest_coverage?select=*')),
            guard('الإعدادات', apiGet('leakage_settings?select=key,value,updated_at&order=key.asc')),
            guard('الفئات المالية', (window.getCachedReferenceData
                ? window.getCachedReferenceData('financial_categories_lk', () => apiGet('financial_categories?select=id,category_name'), 30 * 60 * 1000)
                : apiGet('financial_categories?select=id,category_name'))),
            guard('الفئة المالية للحالات (شغّل ملف 05)', keysetGet('v_leakage_cat?select=finding_id,fin_cat_id,fin_cat_src', 'finding_id')),
        ]);
        if (findings) {
            const cm = new Map((catRows || []).map(c => [c.finding_id, c]));
            findings.forEach(f => { const c = cm.get(f.id); f.fin_cat_id = c ? c.fin_cat_id : null; f.fin_cat_src = c ? c.fin_cat_src : null; });
            S.findings = findings; S.selected.clear(); S.evCache.clear();
        }
        if (runs) S.runs = runs;
        if (cov) S.coverage = cov;
        if (settings) S.settings = settings;
        if (cats) S.cats = new Map(cats.map(c => [Number(c.id), c.category_name]));
    }

    async function refresh() {
        S.loading = true; render();
        S.matched = {};
        try { await loadAll(); } finally { S.loading = false; render(); }
        if (subActive() && S.sub === 'matched') loadMatched(S.f.check);
    }

    async function loadEvidence(id) {
        if (S.evCache.has(id)) return S.evCache.get(id);
        const rows = await apiGet(`leakage_findings?id=eq.${Number(id)}&select=evidence`);
        const ev = (rows && rows[0] && rows[0].evidence) || {};
        S.evCache.set(id, ev);
        return ev;
    }

    // ── Run now: fail-fast phases, live progress, per-department diff ────
    // Phases run strictly in order. The first error stops the whole run, is written to the log and stays on screen
    // (no alert, no silent continue). Weights only drive the percentage bar.
    const RUN_PHASES = [
        { key: 'snap',    ar: 'تسجيل الوضع الحالي للأقسام', w: 2 },
        { key: 'request', ar: 'إرسال طلب الفحص',            w: 3 },
        { key: 'engine',  ar: 'تشغيل محرك الفحص',           w: 80 },
        { key: 'adm',     ar: 'فحص حالات الدخول (زراعة/عمليات/تداخلية)', w: 8 },
        { key: 'reload',  ar: 'تحميل النتائج الجديدة',       w: 5 },
        { key: 'diff',    ar: 'مقارنة الأقسام قبل/بعد',      w: 2 },
    ];
    let _tick = null, _stepsMissing = false;

    class RunError extends Error { constructor(phase, msg) { super(msg); this.phase = phase; } }

    function newRunUi() {
        return {
            t0: Date.now(), status: 'running', phase: null, error: null, cancel: false,
            ph: Object.fromEntries(RUN_PHASES.map(p => [p.key, { st: 'pending', t0: null, t1: null, note: '' }])),
            steps: [], log: [], before: null, diff: null, expected: null,
        };
    }
    function runLog(level, msg) {
        const u = S.runUi; if (!u) return;
        u.log.push({ t: Date.now(), level, msg }); if (u.log.length > 300) u.log.shift();
        paintRunPanel();
    }
    function phaseStart(key, note) {
        const u = S.runUi, p = u.ph[key]; u.phase = key; p.st = 'running'; p.t0 = Date.now(); p.note = note || '';
        S.runMsg = (RUN_PHASES.find(x => x.key === key) || {}).ar || ''; runLog('info', `بدأ: ${S.runMsg}`);
    }
    function phaseDone(key, note) {
        const p = S.runUi.ph[key]; p.st = 'ok'; p.t1 = Date.now(); if (note) p.note = note;
        runLog('ok', `اكتمل: ${(RUN_PHASES.find(x => x.key === key) || {}).ar}${note ? ' — ' + note : ''} (${fmtDur(p.t1 - p.t0)})`);
    }
    function phaseFail(key, msg) {
        const u = S.runUi, p = u.ph[key]; p.st = 'failed'; p.t1 = Date.now(); p.note = msg;
        u.error = { phase: key, msg }; u.status = 'failed';
        runLog('error', `فشل: ${(RUN_PHASES.find(x => x.key === key) || {}).ar} — ${msg}`);
    }
    function fmtDur(ms) {
        const s = Math.max(0, Math.round(ms / 1000)), m = Math.floor(s / 60);
        return m >= 60 ? `${Math.floor(m / 60)}س ${m % 60}د` : m ? `${m}د ${String(s % 60).padStart(2, '0')}ث` : `${s}ث`;
    }
    function expectedRunMs() {   // median of the last successful runs; the engine is one transaction so its own progress is invisible
        const d = S.runs.filter(r => r.status === 'ok' && r.started_at && r.finished_at)
            .map(r => new Date(r.finished_at) - new Date(r.started_at)).filter(x => x > 0).slice(0, 5).sort((a, b) => a - b);
        return d.length ? d[Math.floor(d.length / 2)] : 15 * 60000;
    }
    function runProgress() {   // → { pct, etaMs, over }
        const u = S.runUi; let done = 0, tot = 0, over = false, etaMs = null;
        RUN_PHASES.forEach(p => {
            tot += p.w; const st = u.ph[p.key];
            if (st.st === 'ok') done += p.w;
            else if (st.st === 'running') {
                let frac = 0;
                if (p.key === 'engine') {
                    const steps = u.steps.filter(s => s.status !== 'skipped');
                    if (steps.length) {
                        const fin = steps.filter(s => s.status === 'ok').length;
                        frac = fin / steps.length;
                        const el = Date.now() - st.t0;
                        etaMs = fin > 0 ? el / fin * (steps.length - fin) : null;
                    } else {
                        const exp = u.expected || 15 * 60000, el = Date.now() - st.t0;
                        frac = Math.min(0.95, el / exp); over = el > exp; etaMs = over ? null : exp - el;
                    }
                }
                done += p.w * frac;
            }
        });
        return { pct: Math.min(100, Math.round(done / tot * 100)), etaMs, over };
    }

    // Per-department snapshot / diff (client side, from v_leakage_findings: nothing is re-computed here)
    function snapshotFindings() {
        const m = new Map();
        S.findings.forEach(f => m.set(f.finding_key || ('id' + f.id), { check: f.check_code, status: f.status, sev: f.severity || 'hard', gap: num(f.gap_egp) || 0 }));
        return m;
    }
    function buildDiff(before, after) {
        const rows = new Map(), row = (c) => { if (!rows.has(c)) rows.set(c, { check: c, openB: 0, openA: 0, gapB: 0, gapA: 0, added: 0, closed: 0 }); return rows.get(c); };
        before.forEach(b => { const r = row(b.check); if (b.status === 'open') { r.openB++; if (b.sev === 'hard') r.gapB += b.gap; } });
        after.forEach((a, k) => {
            const r = row(a.check), b = before.get(k);
            if (a.status === 'open') { r.openA++; if (a.sev === 'hard') r.gapA += a.gap; }
            if (!b) r.added++;
        });
        before.forEach((b, k) => { const a = after.get(k); if (b.status === 'open' && (!a || a.status !== 'open')) row(b.check).closed++; });
        const order = (c) => { const i = CHECK_ORDER.indexOf(c); return i < 0 ? 99 : i; };
        return [...rows.values()].sort((x, y) => order(x.check) - order(y.check));
    }

    async function runNow() {
        if (S.running) return;
        if (!confirm('تشغيل فحص التسرب الآن؟\nستظهر لوحة تقدّم مباشرة. أول خطأ في أي خطوة يوقف التشغيل بالكامل ويُسجَّل في السجل.')) return;
        const u = S.runUi = newRunUi();
        S.running = true; S.runMsg = 'بدء…'; u.expected = expectedRunMs();
        render(); _tick = setInterval(paintRunPanel, 1000);
        const lastId = S.runs.length ? S.runs[0].id : 0;
        let cur = 'snap';
        try {
            cur = 'snap'; phaseStart('snap');
            u.before = snapshotFindings();
            phaseDone('snap', `${u.before.size} حالة مسجّلة قبل الفحص`);

            cur = 'request'; phaseStart('request');
            let reqId = null;
            try { reqId = await rpc('leakage_request_run', {}); }
            catch (e) { if (!isMissingFn(e)) throw e; runLog('warn', 'دالة leakage_request_run غير مثبتة — سيتم التشغيل المباشر'); }
            phaseDone('request', reqId != null ? `رقم الطلب ${reqId}` : 'تشغيل مباشر');

            cur = 'engine'; phaseStart('engine');
            if (reqId != null) await pollForRun(lastId, reqId);
            else {
                try { await rpc('leakage_run', { p_trigger: 'manual' }, RUN_FN_TIMEOUT_MS); }
                catch (e) {
                    if (isTimeout(e)) throw new Error('انتهت مهلة قاعدة البيانات (57014) أثناء الفحص. فعّل مهمة cron الخاصة بـ leakage_process_requests ثم أعد المحاولة.');
                    throw e;
                }
            }
            phaseDone('engine');

            cur = 'adm'; phaseStart('adm');
            try { await rpc('leakage_run_admissions', { p_trigger: 'manual' }, RUN_FN_TIMEOUT_MS); phaseDone('adm'); }
            catch (e) { if (!isMissingFn(e)) throw e; S.runUi.ph.adm.st = 'ok'; S.runUi.ph.adm.t1 = Date.now(); runLog('warn', 'فحص حالات الدخول غير مثبّت — تم التخطي'); }

            cur = 'reload'; phaseStart('reload');
            await loadAll();
            if (S.loadErrors.length) throw new Error('تعذّر تحميل: ' + S.loadErrors.join(' · '));
            const r = S.runs[0];
            if (!r || r.id <= lastId) throw new Error('انتهت الخطوات لكن لا يوجد سجل فحص جديد في leakage_runs — النتائج المعروضة قديمة.');
            if (r.status !== 'ok') throw new Error(r.status === 'failed' ? ('فشل الفحص في السيرفر: ' + (r.error || 'سبب غير معروف')) : `حالة الفحص ${r.status}`);
            phaseDone('reload', `فحص رقم ${r.id} — ${S.findings.length} حالة`);

            cur = 'diff'; phaseStart('diff');
            u.diff = buildDiff(u.before, snapshotFindings());
            const ch = u.diff.filter(d => d.added || d.closed || d.openA !== d.openB).length;
            phaseDone('diff', `${ch} قسم تغيّر`);
            u.status = 'ok';
            runLog('ok', `اكتمل الفحص بنجاح خلال ${fmtDur(Date.now() - u.t0)}`);
        } catch (e) {
            if (S.runUi && S.runUi.status !== 'failed') phaseFail(cur, errMsg(e));
            try { const runs = await apiGet('leakage_runs?select=id,trigger,started_at,finished_at,status,counts,error&order=id.desc&limit=30'); if (runs) S.runs = runs; } catch (e2) { /* ignore */ }
        } finally {
            clearInterval(_tick); _tick = null;
            S.running = false; S.runMsg = ''; render();
        }
    }

    // Real step progress (optional table leakage_run_steps, see leakage_run_progress.sql). Without it the engine phase
    // falls back to an elapsed-vs-typical-duration estimate.
    async function fetchSteps(sinceMs) {
        if (_stepsMissing) return [];
        try {
            const iso = new Date(sinceMs - 120000).toISOString();
            return (await apiGet(`leakage_run_steps?select=seq,step_code,step_label,status,started_at,finished_at,rows_affected,error&created_at=gte.${encodeURIComponent(iso)}&order=seq.asc&limit=100`)) || [];
        } catch (e) { if (isMissingFn(e) || (e.response && [404, 400].includes(e.response.status))) _stepsMissing = true; return []; }
    }

    async function pollForRun(afterId, reqId) {
        // The engine is ONE database transaction: its run row only becomes visible when it COMMITS, so "nothing visible
        // yet" does not mean "not started". leakage_run_status says whether the job is executing right now.
        const u = S.runUi, t0 = Date.now();
        let hasStatusFn = true, idleSince = null, lastSig = '';
        while (Date.now() - t0 < POLL_MAX_MS) {
            await sleep(POLL_EVERY_MS);
            if (u.cancel) throw new Error('أوقفتَ المتابعة يدويًا. الفحص قد يكون ما زال يعمل في السيرفر — تحقق من leakage_run_status.');
            const mins = Math.floor((Date.now() - t0) / 60000);

            const steps = await fetchSteps(u.t0);
            if (steps.length) {
                u.steps = steps;
                const bad = steps.find(s => s.status === 'failed');
                if (bad) throw new Error(`فشلت الخطوة «${bad.step_label || bad.step_code}»: ${bad.error || 'سبب غير معروف'}`);
                const sig = steps.map(s => s.step_code + s.status).join('|');
                if (sig !== lastSig) {
                    lastSig = sig;
                    const run = steps.find(s => s.status === 'running');
                    if (run) runLog('info', `الخطوة الجارية: ${run.step_label || run.step_code}`);
                }
            }

            const runs = await apiGet(`leakage_runs?select=id,status,error&id=gt.${Number(afterId)}&order=id.desc&limit=1`);
            if (runs && runs[0]) {
                if (runs[0].status === 'failed') throw new Error('فشل الفحص في السيرفر: ' + (runs[0].error || 'سبب غير معروف'));
                if (runs[0].status !== 'running') return;
                runLog('info', 'الفحص قيد التنفيذ في السيرفر…'); continue;
            }
            let st = null;
            if (hasStatusFn) {
                try { st = await rpc('leakage_run_status', {}); }
                catch (e) { if (isMissingFn(e)) hasStatusFn = false; else st = null; }
            }
            if (st && st.executing) {
                if (idleSince !== null) runLog('info', 'بدأ التنفيذ في السيرفر'); idleSince = null;
                S.runMsg = `محرك الفحص يعمل منذ ${mins} دقيقة`; paintRunPanel(); continue;
            }
            S.runMsg = 'الطلب في الانتظار — بانتظار مهمة cron'; paintRunPanel();
            if (idleSince === null) { idleSince = Date.now(); runLog('info', 'الطلب في قائمة الانتظار — بانتظار أن تلتقطه مهمة cron'); }
            const limit = hasStatusFn ? 3 * 60000 : 20 * 60000;
            if (Date.now() - idleSince > limit) {
                const rq = await apiGet(`leakage_run_requests?select=id,picked_at&id=eq.${Number(reqId)}`);
                if (rq && rq[0] && !rq[0].picked_at)
                    throw new Error('لم يبدأ الفحص: مهمة الجدولة لا تلتقط الطلبات (غالبًا cron.job رقم leakage_process_requests غير مفعّل أو متوقف). راجع cron.job و cron.job_run_details.');
            }
        }
        throw new Error('لم يكتمل الفحص خلال 45 دقيقة. راجع سجل التشغيل أو خطأ المهمة في cron.job_run_details.');
    }

    // ── Run panel (progress %, time left, steps, log, errors, per-department diff) ──
    function renderRunPanel() {
        const u = S.runUi; if (!u) return '';
        const pr = u.status === 'running' ? runProgress() : { pct: u.status === 'ok' ? 100 : runProgress().pct, etaMs: null, over: false };
        const el = Date.now() - u.t0;
        const barCls = u.status === 'failed' ? 'bg-red-500' : u.status === 'ok' ? 'bg-emerald-500' : 'bg-blue-500';
        const head = u.status === 'running' ? '<span class="text-blue-700"><i class="ri-loader-4-line animate-spin"></i> الفحص جارٍ</span>'
            : u.status === 'ok' ? '<span class="text-emerald-700"><i class="ri-checkbox-circle-line"></i> اكتمل بنجاح</span>'
            : '<span class="text-red-700"><i class="ri-close-circle-line"></i> توقّف الفحص بسبب خطأ</span>';
        const eta = u.status !== 'running' ? `المدة ${fmtDur((u.ph.diff.t1 || (u.ph[u.phase] && u.ph[u.phase].t1) || Date.now()) - u.t0)}`
            : pr.over ? `مرّ ${fmtDur(el)} — تجاوز المعتاد (${fmtDur(u.expected)}) لكنه ما زال يعمل`
            : pr.etaMs != null ? `منقضي ${fmtDur(el)} · متبقي تقريبًا ${fmtDur(pr.etaMs)}${u.steps.length ? '' : ' (تقدير من المدة المعتادة)'}`
            : `منقضي ${fmtDur(el)}`;
        const ico = { pending: '<span class="text-gray-300">○</span>', running: '<i class="ri-loader-4-line animate-spin text-blue-600"></i>', ok: '<span class="text-emerald-600">✔</span>', failed: '<span class="text-red-600">✖</span>' };
        const phases = RUN_PHASES.map(p => { const s = u.ph[p.key];
            return `<div class="flex items-start gap-2 text-xs ${s.st === 'pending' ? 'text-gray-400' : s.st === 'failed' ? 'text-red-700' : 'text-gray-700'}"><span class="w-4 text-center">${ico[s.st]}</span><span>${esc(p.ar)}${s.t1 ? ` <span class="text-gray-400">(${fmtDur(s.t1 - s.t0)})</span>` : ''}${s.note && s.st !== 'pending' ? `<span class="block text-[11px] ${s.st === 'failed' ? 'text-red-600' : 'text-gray-500'}">${esc(s.note)}</span>` : ''}</span></div>`; }).join('');
        const steps = u.steps.length ? `<div class="mt-2 border-t border-gray-100 pt-2"><div class="text-[11px] font-semibold text-gray-600 mb-1">خطوات المحرك (${u.steps.filter(s => s.status === 'ok').length}/${u.steps.length})</div>${u.steps.map(s =>
            `<div class="flex items-center gap-2 text-[11px] ${s.status === 'failed' ? 'text-red-700' : 'text-gray-600'}"><span class="w-4 text-center">${ico[s.status === 'skipped' ? 'pending' : s.status] || ico.pending}</span><span>${esc(s.step_label || s.step_code)}</span>${s.finished_at && s.started_at ? `<span class="text-gray-400">${fmtDur(new Date(s.finished_at) - new Date(s.started_at))}</span>` : ''}${s.rows_affected != null ? `<span class="text-gray-400">${esc(s.rows_affected)} صف</span>` : ''}</div>`).join('')}</div>` : '';
        const err = u.error ? `<div class="mt-2 p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800"><b>الخطأ في خطوة «${esc((RUN_PHASES.find(p => p.key === u.error.phase) || {}).ar || u.error.phase)}»:</b><br>${esc(u.error.msg)}<br><span class="text-red-600">لم تُكمل بقية الخطوات. الأرقام المعروضة في الصفحة هي آخر نتائج سليمة محمّلة وليست نتيجة هذا الفحص.</span></div>` : '';
        const lc = { info: 'text-gray-600', ok: 'text-emerald-700', warn: 'text-amber-700', error: 'text-red-700 font-semibold' };
        const log = u.log.slice(-40).map(l => `<div class="${lc[l.level] || ''}"><span class="text-gray-400">${new Date(l.t).toLocaleTimeString('en-GB', { timeZone: 'Africa/Cairo' })}</span> ${esc(l.msg)}</div>`).join('');
        return `<div class="mb-4 border ${u.status === 'failed' ? 'border-red-200' : 'border-gray-200'} rounded-xl p-3 bg-white">
            <div class="flex items-center justify-between gap-2 flex-wrap"><div class="text-sm font-semibold">${head}</div>
                <div class="text-xs text-gray-500">${eta}</div>
                <div class="flex gap-2">${u.status === 'running' ? '<button onclick="window._lk.stopWaiting()" class="text-[11px] px-2 py-1 rounded border border-gray-300 text-gray-600" title="لا يلغي الفحص في السيرفر">إيقاف المتابعة</button>' : '<button onclick="window._lk.closeRun()" class="text-[11px] px-2 py-1 rounded border border-gray-300 text-gray-600">إغلاق</button>'}</div></div>
            <div class="mt-2 h-3 rounded-full bg-gray-100 overflow-hidden"><div class="h-3 ${barCls} transition-all" style="width:${pr.pct}%"></div></div>
            <div class="text-[11px] text-gray-500 mt-1">${pr.pct}%</div>
            <div class="grid md:grid-cols-2 gap-3 mt-2"><div class="space-y-1">${phases}${steps}</div>
                <div class="text-[11px] leading-5 bg-gray-50 rounded-lg p-2 max-h-48 overflow-y-auto" dir="rtl">${log || '—'}</div></div>
            ${err}${renderRunDiff()}</div>`;
    }
    function renderRunDiff() {
        const u = S.runUi; if (!u || !u.diff) return '';
        const d = (n) => n === 0 ? '<span class="text-gray-300">0</span>' : `<span class="${n > 0 ? 'text-red-600' : 'text-emerald-600'}">${n > 0 ? '+' : ''}${n}</span>`;
        const dg = (n) => Math.round(n) === 0 ? '<span class="text-gray-300">0</span>' : `<span class="${n > 0 ? 'text-red-600' : 'text-emerald-600'}">${n > 0 ? '+' : ''}${egp(n)}</span>`;
        const T = u.diff.reduce((a, r) => ({ openB: a.openB + r.openB, openA: a.openA + r.openA, gapB: a.gapB + r.gapB, gapA: a.gapA + r.gapA, added: a.added + r.added, closed: a.closed + r.closed }), { openB: 0, openA: 0, gapB: 0, gapA: 0, added: 0, closed: 0 });
        const line = (r, label, bold) => `<tr class="border-t border-gray-100 ${bold ? 'bg-gray-50 font-semibold' : ''}"><td class="px-2 py-1.5">${label}</td><td class="px-2 py-1.5">${r.openB}</td><td class="px-2 py-1.5">${r.openA}</td><td class="px-2 py-1.5">${d(r.openA - r.openB)}</td><td class="px-2 py-1.5">${r.added ? '+' + r.added : '<span class="text-gray-300">0</span>'}</td><td class="px-2 py-1.5">${r.closed ? r.closed : '<span class="text-gray-300">0</span>'}</td><td class="px-2 py-1.5">${egp(r.gapB)}</td><td class="px-2 py-1.5">${egp(r.gapA)}</td><td class="px-2 py-1.5">${dg(r.gapA - r.gapB)}</td></tr>`;
        return `<div class="mt-3"><div class="text-xs font-semibold text-gray-700 mb-1">ما الذي تغيّر في كل قسم (قبل ← بعد هذا الفحص)</div>
            <div class="overflow-x-auto"><table class="w-full text-xs"><thead><tr class="text-gray-500 text-right"><th class="px-2 py-1.5">القسم</th><th class="px-2 py-1.5">مفتوح قبل</th><th class="px-2 py-1.5">مفتوح بعد</th><th class="px-2 py-1.5">الفرق</th><th class="px-2 py-1.5">حالات جديدة</th><th class="px-2 py-1.5">أُغلقت/اختفت</th><th class="px-2 py-1.5">تسرب قبل (ج.م)</th><th class="px-2 py-1.5">تسرب بعد (ج.م)</th><th class="px-2 py-1.5">الفرق (ج.م)</th></tr></thead><tbody>
            ${u.diff.map(r => line(r, checkBadge(r.check))).join('')}${line(T, 'الإجمالي', true)}</tbody></table></div>
            <div class="text-[11px] text-gray-400 mt-1">التسرب = مجموع الفجوة للحالات المفتوحة من النوع الصلب فقط، نفس قاعدة الرقم الرئيسي.</div></div>`;
    }
    function paintRunPanel() {
        const host = $('lkRunPanel');
        if (host) host.innerHTML = renderRunPanel(); else if (S.runUi) render();
    }

    // ── Dismiss / undo ───────────────────────────────────────────────────
    function openDismiss(ids) {
        if (!ids.length) return;
        const old = $('lkModal'); if (old) old.remove();
        const wrap = document.createElement('div');
        wrap.id = 'lkModal';
        wrap.className = 'fixed inset-0 z-[9999] bg-black/40 flex items-center justify-center p-4';
        wrap.setAttribute('dir', 'rtl');
        wrap.innerHTML = `
            <div class="bg-white rounded-2xl shadow-xl w-full max-w-md p-5">
                <div class="font-bold text-gray-800 mb-1">استبعاد ${ids.length > 1 ? ids.length + ' نتائج' : 'نتيجة'}</div>
                <div class="text-xs text-gray-500 mb-3">"تمت المراجعة وليست تسرّبًا". لن تظهر هذه الحالات في الفحوص القادمة، ويمكن التراجع من تبويب المستبعَد.</div>
                <select id="lkReason" class="w-full border border-gray-200 rounded-lg px-2 py-2 text-sm mb-2">
                    ${DISMISS_REASONS.map(r => `<option>${esc(r)}</option>`).join('')}
                </select>
                <textarea id="lkReasonNote" rows="2" placeholder="ملاحظة (إلزامية عند اختيار: أخرى)" class="w-full border border-gray-200 rounded-lg px-2 py-2 text-sm mb-3"></textarea>
                <div class="flex justify-end gap-2">
                    <button id="lkCancel" class="px-3 py-1.5 rounded-lg border border-gray-300 text-gray-600 text-sm">إلغاء</button>
                    <button id="lkOk" class="px-3 py-1.5 rounded-lg bg-gray-800 text-white text-sm">تأكيد الاستبعاد</button>
                </div>
            </div>`;
        document.body.appendChild(wrap);
        $('lkCancel').onclick = () => wrap.remove();
        $('lkOk').onclick = async () => {
            const sel = $('lkReason').value, note = $('lkReasonNote').value.trim();
            if (sel === 'أخرى' && !note) { $('lkReasonNote').focus(); return; }
            const reason = note ? `${sel}: ${note}` : sel;
            $('lkOk').disabled = true; $('lkOk').textContent = '…';
            try { await doDismiss(ids, reason); wrap.remove(); }
            catch (e) { alert('تعذّر الاستبعاد:\n' + errMsg(e)); $('lkOk').disabled = false; $('lkOk').textContent = 'تأكيد الاستبعاد'; }
        };
    }
    async function doDismiss(ids, reason) {
        if (ids.length === 1) await rpc('leakage_dismiss', { p_id: ids[0], p_reason: reason });
        else {
            try { await rpc('leakage_dismiss_bulk', { p_ids: ids, p_reason: reason }); }
            catch (e) {
                if (!isMissingFn(e)) throw e;
                for (const id of ids) await rpc('leakage_dismiss', { p_id: id, p_reason: reason }); // add-on SQL not installed yet
            }
        }
        const set = new Set(ids), now = new Date().toISOString();
        S.findings.forEach(f => { if (set.has(f.id)) { f.status = 'dismissed'; f.resolution = reason; f.resolved_at = now; } });
        ids.forEach(id => S.selected.delete(id));
        render();
    }
    async function undismiss(id) {
        if (!confirm('إرجاع هذه الحالة إلى القائمة المفتوحة؟')) return;
        try {
            await rpc('leakage_undismiss', { p_id: id });
            const f = S.findings.find(x => x.id === id);
            if (f) { f.status = 'open'; f.resolution = null; f.resolved_at = null; }
            render();
        } catch (e) {
            alert(isMissingFn(e) ? 'شغّل ملف leakage_ui_addons.sql في Supabase أولًا.' : 'تعذّر التراجع:\n' + errMsg(e));
        }
    }

    // ── Settings ─────────────────────────────────────────────────────────
    async function saveSetting(key) {
        const inp = $('lkSet_' + key); if (!inp) return;
        let val;
        const raw = inp.value.trim();
        try { val = JSON.parse(raw); }
        catch (e) {
            // Forgiving input: a date or a word typed without quotes (2026-09-01, completed) is saved as text.
            // Lists and objects must still be valid JSON, so a typo there is reported instead of saved wrong.
            if (/^[\[{"]/.test(raw) || !raw) { alert('القيمة ليست JSON صحيحًا.\nالأرقام تُكتب كما هي، والنصوص بين علامتي تنصيص، والقوائم بين أقواس مربعة.'); return; }
            val = raw;
        }
        const btn = inp.closest('tr') && inp.closest('tr').querySelector('button');
        if (btn) { btn.disabled = true; btn.textContent = '…'; }
        try {
            await rpc('leakage_set_setting', { p_key: key, p_value: val });
            const s = S.settings.find(x => x.key === key); if (s) s.value = val;
            inp.value = JSON.stringify(val);
            alert('تم الحفظ. التغيير يسري عند التشغيل القادم للفحص.');
        } catch (e) {
            const st = e && e.response && e.response.status;
            alert('تعذّر الحفظ (' + key + '):\n' + errMsg(e) +
                (st === 401 || st === 403 ? '\n\nانتهت الجلسة أو لا تملك الصلاحية. سجّل الخروج ثم الدخول وأعد المحاولة.' : ''));
        } finally { if (btn) { btn.disabled = false; btn.textContent = 'حفظ'; } }
    }

    // ── Duplicates ───────────────────────────────────────────────────────
    async function loadDups() {
        S.dupsLoading = true; S.dupsError = ''; render();
        try { S.dups = await rpc('leakage_patient_duplicates', { p_threshold: S.dupThreshold, p_limit: 500 }, 120000); }
        catch (e) { S.dupsError = isTimeout(e) ? 'انتهت المهلة. ارفع حد التشابه (مثلاً 0.9) لتقليل المقارنات ثم أعد المحاولة.' : errMsg(e); S.dups = null; }
        S.dupsLoading = false; render();
    }

    // ── Export ───────────────────────────────────────────────────────────
    // "Services received" column: what the UPLOADED department data says the patient received (lab tests, scan
    // services, pharmacy bills, other services found near the date). It is read from the engine's evidence JSON
    // (leakage_findings.evidence) in bulk, so the Excel has it without opening each row.
    const SVC_COL = 'Services received (uploaded dept data)';
    const _svcCache = new Map();   // finding id -> text
    const _asList = (v) => Array.isArray(v) ? v : (v == null || v === '' ? [] : [v]);
    function servicesText(ev) {
        if (!ev) return '';
        const out = [];
        const tests = _asList(ev.tests).map(t => typeof t === 'object' ? (t.name || t.test || t.service || JSON.stringify(t)) : String(t)).filter(Boolean);
        if (tests.length) out.push(tests.join('، '));
        const bills = _asList(ev.bill_list).map(b => `${String(b.bill || '').replace('PH:', '')} (${PHARMACY_LABELS[b.pharmacy] || b.pharmacy || ''}${b.value != null ? ' · ' + egp(num(b.value)) : ''})`);
        if (bills.length) out.push('فواتير الصرف: ' + bills.join('، '));
        if (!bills.length && ev.by_pharmacy && typeof ev.by_pharmacy === 'object') out.push('المنصرف: ' + Object.entries(ev.by_pharmacy).map(([k, v]) => `${PHARMACY_LABELS[k] || k}: ${egp(num(v))}`).join(' · '));
        const nb = _asList(ev.nearby).map(x => `${String(x.date || '').slice(0, 10)} ${String(x.key || '').replace(/^(LAB|PH):/, '')}`.trim());
        if (nb.length) out.push('خدمات قريبة: ' + nb.join('، '));
        return out.join(' | ');
    }
    async function loadServicesFor(ids) {
        const need = [...new Set(ids)].filter(id => !_svcCache.has(id));
        const chunks = [];
        for (let i = 0; i < need.length; i += 150) chunks.push(need.slice(i, i + 150));
        let next = 0;
        const worker = async () => {
            while (next < chunks.length) {
                const c = chunks[next++];
                const rows = await apiGet(`leakage_findings?id=in.(${c.join(',')})&select=id,tests:evidence->tests,bill_list:evidence->bill_list,by_pharmacy:evidence->by_pharmacy,nearby:evidence->nearby_services`);
                const seen = new Set();
                (rows || []).forEach(r => { _svcCache.set(r.id, servicesText(r)); seen.add(r.id); });
                c.forEach(id => { if (!seen.has(id)) _svcCache.set(id, ''); });
            }
        };
        await Promise.all([worker(), worker(), worker(), worker()]);
    }
    let _exporting = false;
    async function exportRows(rows, name) {
        if (typeof XLSX === 'undefined') { alert('مكتبة Excel غير محمّلة.'); return; }
        if (_exporting) return; _exporting = true;
        try {
            try { await loadServicesFor(rows.map(f => f.id)); }
            catch (e) { console.warn('services column: evidence load failed', e); alert('تعذّر تحميل الخدمات المسجَّلة — سيُصدَّر الملف وعمود الخدمات فارغ.\n' + errMsg(e)); }
            const data = rows.map(f => ({
                'Check': f.check_code, 'Check (AR)': (CHECKS[f.check_code] || {}).ar || '', 'Kind': (KINDS[f.kind] || {}).ar || f.kind,
                'Severity': f.severity, 'Status': STATUS_AR[f.status] || f.status,
                'Patient': f.patient_name || '', 'National ID': f.national_id || f.nid_ev || '', 'Patient ID': f.patient_id ?? '',
                'Department': f.dept_name || '', 'Event date': f.event_date, [SVC_COL]: _svcCache.get(f.id) || '', 'Age (days)': ageDays(f.event_date) ?? '',
                'Expected EGP': f.expected_egp ?? '', 'Recorded EGP': f.recorded_egp ?? '', 'Gap EGP': gapOf(f) ?? '',
                'Price complete': f.pc === 'false' ? 'no' : (f.pc === 'true' ? 'yes' : ''),
                'Financial category': catName(f.fin_cat_id), 'Revenue dept (revenue-only)': REV_ONLY_KINDS.has(f.kind) ? (f.ownd === 'true' ? 'own department' : `other: ${f.rdn || ''}`) : '',
                'Summary': f.summary || '', 'Resolution': f.resolution || '', 'First seen': f.first_seen, 'Last seen': f.last_seen,
            }));
            const ws = XLSX.utils.json_to_sheet(data), wb = XLSX.utils.book_new();
            const hdr = Object.keys(data[0] || {}), si = hdr.indexOf(SVC_COL);
            if (si >= 0) { ws['!cols'] = hdr.map((h, i) => ({ wch: i === si ? 60 : 16 })); }
            XLSX.utils.book_append_sheet(wb, ws, 'Leakage');
            XLSX.writeFile(wb, `${name}_${todayStr()}.xlsx`);
        } finally { _exporting = false; }
    }

    // ── Rendering ────────────────────────────────────────────────────────
    function badge(text, cls) { return `<span class="inline-block px-2 py-0.5 rounded-full border text-[11px] whitespace-nowrap ${cls}">${esc(text)}</span>`; }
    function checkBadge(c) { const x = CHECKS[c] || { ar: c, chip: 'bg-gray-100 text-gray-600 border-gray-200' }; return badge(x.ar, x.chip); }
    function kindBadge(k) { const x = KINDS[k] || { ar: k, cls: 'bg-gray-100 text-gray-600 border-gray-200' }; return badge(x.ar, x.cls); }

    function renderRunBar() {
        const last = S.runs[0], lastOk = S.runs.find(r => r.status === 'ok');
        const hrs = lastOk && lastOk.finished_at ? (Date.now() - new Date(lastOk.finished_at).getTime()) / 3600000 : null;
        let state;
        if (S.running) state = `<span class="text-blue-600"><i class="ri-loader-4-line animate-spin"></i> ${esc(S.runMsg)}</span>`;
        else if (!last) state = `<span class="text-red-600">لم يُشغَّل أي فحص بعد</span>`;
        else {
            const st = last.status === 'ok' ? '<span class="text-emerald-600">ناجح</span>' : last.status === 'failed' ? '<span class="text-red-600">فشل</span>' : '<span class="text-blue-600">جارٍ</span>';
            state = `آخر فحص: <b>${esc(fmtDateTime(last.finished_at || last.started_at))}</b> · ${st} · ${last.trigger === 'cron' ? 'ليلي' : 'يدوي'}`;
        }
        const stale = (!S.running && (hrs == null || hrs > STALE_RUN_HOURS))
            ? `<div class="mt-2 p-2.5 rounded-lg bg-red-50 border border-red-100 text-xs text-red-700"><i class="ri-error-warning-line"></i> لا يوجد فحص ناجح خلال آخر ${STALE_RUN_HOURS} ساعة${hrs == null ? '' : ` (آخر نجاح منذ ${Math.round(hrs)} ساعة)`}. تحقق من مهمة الفحص الليلي في pg_cron. الأرقام أدناه قد تكون قديمة.</div>` : '';
        const failed = (last && last.status === 'failed' && last.error)
            ? `<div class="mt-2 p-2.5 rounded-lg bg-red-50 border border-red-100 text-xs text-red-700">سبب فشل آخر فحص: ${esc(last.error)}</div>` : '';
        return `<div class="text-xs text-gray-500">${state}</div>${stale}${failed}`;
    }

    function renderCoverage() {
        // One card per source, and per pharmacy for PHARM. v_ingest_coverage may return one row per upload batch,
        // so rows are merged here (latest period end / latest upload) instead of being shown twice.
        const merged = new Map();
        S.coverage.forEach(c => {
            const k = c.source + '|' + (c.pharmacy || '');
            const cur = merged.get(k);
            if (!cur) { merged.set(k, { ...c }); return; }
            if (String(c.period_to || '') > String(cur.period_to || '')) cur.period_to = c.period_to;
            if (String(c.last_upload || '') > String(cur.last_upload || '')) cur.last_upload = c.last_upload;
        });
        const missing = (label) => `<div class="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700"><b>${esc(label)}</b><br>لم تُرفع بيانات — لن يُفحص هذا المصدر</div>`;
        const card = (r, label) => {
            const a = ageDays(r.period_to), old = a != null && a > STALE_UPLOAD_DAYS;
            return `<div class="rounded-lg border px-3 py-2 text-xs ${old ? 'border-amber-200 bg-amber-50 text-amber-800' : 'border-gray-200 bg-gray-50 text-gray-600'}">
                <b>${esc(label)}</b><br>حتى ${esc(String(r.period_to || '—').slice(0, 10))}${a != null ? ` (منذ ${a} يوم)` : ''}
                <br><span class="opacity-70">آخر رفع ${esc(fmtDateTime(r.last_upload))}</span>${old ? '<br>⚠ بيانات قديمة: قد تظهر حالات خاطئة' : ''}</div>`;
        };
        const cells = [];
        ['LAB', 'RIS'].forEach(src => { const r = merged.get(src + '|'); cells.push(r ? card(r, SOURCE_LABELS[src]) : missing(SOURCE_LABELS[src])); });
        const ph = SOURCE_LABELS.PHARM;
        EXPECTED_PHARMACIES.forEach(p => { const r = merged.get('PHARM|' + p); cells.push(r ? card(r, `${ph} · ${PHARMACY_LABELS[p]}`) : missing(`${ph} · ${PHARMACY_LABELS[p]}`)); });
        // anything else the view returns (a pharmacy outside the expected list, a pharmacy-less PHARM row, a new source)
        merged.forEach((r, k) => {
            if (['LAB|', 'RIS|'].includes(k) || (r.source === 'PHARM' && EXPECTED_PHARMACIES.includes(r.pharmacy))) return;
            cells.push(card(r, (SOURCE_LABELS[r.source] || r.source) + (r.pharmacy ? ` · ${PHARMACY_LABELS[r.pharmacy] || r.pharmacy}` : '')));
        });
        return `<div class="mb-4"><div class="text-xs font-semibold text-gray-500 mb-1.5">تغطية البيانات المرفوعة <span class="font-normal text-gray-400">— الفحص يغطي فقط الفترات المرفوعة</span></div>
            <div class="grid grid-cols-2 md:grid-cols-5 gap-2">${cells.join('')}</div></div>`;
    }

    function renderKpis() {
        const k = computeKpis();
        const lb = (k.unknown || k.partial) ? '<span class="text-[11px] text-amber-600 block">حدٌّ أدنى</span>' : '';
        const notes = [];
        if (k.unknown) notes.push(`${k.unknown} حالة بلا سعر في قائمة الأسعار (بدون مبلغ)`);
        if (k.partial) notes.push(`${k.partial} حالة مسعّرة جزئيًا`);
        const checkCards = CHECK_ORDER.map(c => {
            const b = k.byCheck[c] || { n: 0, gap: 0, unknown: 0 }, x = CHECKS[c];
            const active = S.f.check === c;
            return `<button onclick="window._lk.pickCheck('${c}')" class="text-right rounded-xl border p-3 bg-white hover:shadow-sm transition ${active ? 'ring-2 ring-gray-800' : 'border-gray-100'}">
                <div class="flex items-center gap-1.5 text-xs text-gray-500"><i class="${x.icon}"></i>${esc(x.ar)}</div>
                <div class="text-lg font-bold ${b.n ? 'text-gray-800' : 'text-gray-300'}">${b.n}</div>
                <div class="text-[11px] text-gray-500">${!b.n ? 'لا حالات مفتوحة' : c === 'ORD' ? 'غير محسوب مالياً' : egp(b.gap) + ' ج.م' + (b.unknown ? ` · ${b.unknown} بلا سعر` : '')}</div></button>`;
        }).join('');
        return `
        <div class="grid grid-cols-2 md:grid-cols-4 gap-3 mb-3">
            <div class="rounded-xl border border-red-100 bg-red-50 p-4">
                <div class="text-xs text-red-600 font-semibold">إجمالي التسرب المفتوح${(S.f.from || S.f.to) ? ' (ضمن الفترة)' : ''}</div>
                <div class="text-2xl font-bold text-red-700">${egp(k.gap)} <span class="text-sm font-medium">ج.م</span></div>${lb}
                <div class="text-[11px] text-red-500">${k.open} حالة مؤكَّدة</div>
            </div>
            <div class="rounded-xl border border-gray-100 bg-white p-4">
                <div class="text-xs text-gray-500">المتوقع مقابل المسجَّل</div>
                <div class="text-base font-bold text-gray-800">${egp(k.expected)} / ${egp(k.recorded)}</div>
                <div class="text-[11px] text-gray-400">للحالات المسعّرة فقط</div>
            </div>
            <div class="rounded-xl border border-violet-100 bg-violet-50 p-4">
                <div class="text-xs text-violet-600 font-semibold">إيراد تحت ملف مريض آخر</div>
                <div class="text-xl font-bold text-violet-700">${k.identityN} <span class="text-sm font-medium">· ${egp(k.identityGap)} ج.م</span></div>
                <div class="text-[11px] text-violet-500">أغلبها يُحل بدمج الملفات المكررة</div>
            </div>
            <div class="rounded-xl border border-emerald-100 bg-emerald-50 p-4">
                <div class="text-xs text-emerald-600 font-semibold">تم حلّه آخر 7 أيام</div>
                <div class="text-xl font-bold text-emerald-700">${k.resolved7}</div>
                <div class="text-[11px] text-emerald-600">${k.resolvedAuto7} تلقائيًا (ظهر الإيراد) · أقدم مفتوح ${k.oldest} يوم</div>
            </div>
        </div>
        ${notes.length ? `<div class="mb-3 text-[11px] text-amber-700 bg-amber-50 border border-amber-100 rounded-lg px-3 py-2">الرقم الإجمالي أقل من الواقع: ${notes.join(' · ')}. أضف الأسعار الناقصة في قائمة الأسعار لتكتمل التقديرات.</div>` : ''}
        <div class="grid grid-cols-2 md:grid-cols-5 lg:grid-cols-10 gap-2 mb-4">${checkCards}</div>`;
    }

    // Financial-category filter, applied to every table, the KPI cards, the stats tab and the exports.
    function catControl() {
        const sel = S.f.cats, inc = S.f.catMode !== 'exclude';
        const opts = [...S.cats.entries()].sort((a, b) => Number(a[0]) - Number(b[0])).concat([['none', 'غير معروفة (بلا فئة)']]);
        const label = sel.length ? `${inc ? 'فقط' : 'ما عدا'}: ${sel.map(id => id === 'none' ? 'غير معروفة' : catName(id)).join('، ')}` : 'كل الفئات';
        return `<span class="inline-flex items-center gap-2">
            <details class="relative" ${S.catOpen ? 'open' : ''} ontoggle="window._lk.catOpen(this.open)">
                <summary class="cursor-pointer border ${sel.length ? 'border-gray-800 bg-gray-50' : 'border-gray-200 bg-white'} rounded-lg px-3 py-1.5 select-none"><i class="ri-price-tag-3-line"></i> الفئة المالية: <b>${esc(label)}</b></summary>
                <div class="absolute z-20 mt-1 bg-white border border-gray-200 rounded-lg shadow-lg p-3 w-72 max-h-80 overflow-auto">
                    <div class="flex gap-4 text-xs mb-2 pb-2 border-b border-gray-100">
                        <label class="flex items-center gap-1"><input type="radio" name="lkCatMode" ${inc ? 'checked' : ''} onchange="window._lk.catMode('include')"> إظهار المحدد فقط</label>
                        <label class="flex items-center gap-1"><input type="radio" name="lkCatMode" ${inc ? '' : 'checked'} onchange="window._lk.catMode('exclude')"> إخفاء المحدد</label>
                    </div>
                    ${opts.map(([id, name]) => `<label class="flex items-center gap-2 text-xs py-0.5 cursor-pointer"><input type="checkbox" ${sel.includes(String(id)) ? 'checked' : ''} onchange="window._lk.catToggle('${esc(String(id))}', this.checked)"> ${esc(name)}</label>`).join('')}
                </div>
            </details>
            ${sel.length ? '<button onclick="window._lk.catClear()" class="text-xs text-gray-500 hover:text-gray-800">إلغاء فلتر الفئة</button>' : ''}
        </span>`;
    }
    // standalone bar, used only on tabs that have no filter row of their own (stats / audit / dismissed ...)
    function renderCatBar() {
        return `<div class="mb-3 flex items-center gap-2 flex-wrap text-sm">${catControl()}
            <span class="text-[11px] text-gray-400">الفئة تُؤخذ من قيد الإيراد المطابق، وإن لم يوجد فمن ملف المريض (علامة "(ملف)")</span></div>`;
    }

    function renderTabs() {
        const k = S.findings.filter(f => f.status === 'dismissed').length;
        const tabs = [['list', 'قائمة الإجراءات', 'ri-list-check-2'], ['stats', 'إحصائيات الأقسام', 'ri-bar-chart-grouped-line'], ['trends', 'الاتجاهات', 'ri-line-chart-line'], ['dismissed', `المستبعَد (${k})`, 'ri-eye-off-line'],
                      ['audit', 'التدقيق والإثبات', 'ri-shield-check-line'], ['check', 'نقاط التحقق', 'ri-checkbox-multiple-line'], ['codes', 'ربط الأكواد', 'ri-links-line'], ['dups', 'ملفات مكررة', 'ri-user-search-line'], ['settings', 'الإعدادات', 'ri-settings-3-line']];
        return `<div class="flex gap-1 border-b border-gray-200 mb-4 overflow-x-auto">${tabs.map(([id, t, ic]) => `
            <button onclick="window._lk.tab('${id}')" class="px-3 py-2 text-sm whitespace-nowrap border-b-2 -mb-px ${S.tab === id ? 'border-gray-800 text-gray-900 font-semibold' : 'border-transparent text-gray-500 hover:text-gray-700'}"><i class="${ic}"></i> ${t}</button>`).join('')}</div>`;
    }

    function sortHead(key, label) {
        const on = S.sort.key === key, arrow = on ? (S.sort.dir === 'asc' ? '▲' : '▼') : '';
        return `<th class="px-2 py-2 text-right font-semibold cursor-pointer select-none whitespace-nowrap" onclick="window._lk.sort('${key}')">${label} <span class="text-[9px]">${arrow}</span></th>`;
    }

    function renderFilters() {
        const F = S.f, opt = (v, l, cur) => `<option value="${esc(v)}" ${cur === v ? 'selected' : ''}>${esc(l)}</option>`;
        return `<div class="flex flex-wrap items-end gap-2 mb-3 text-sm">
            <input id="lkQ" value="${esc(F.q)}" placeholder="بحث: اسم / رقم قومي / ملخص" class="border border-gray-200 rounded-lg px-2 py-1.5 w-52" oninput="window._lk.filterText(this.value)">
            <select class="border border-gray-200 rounded-lg px-2 py-1.5" onchange="window._lk.setF('status',this.value)">
                ${opt('open', 'مفتوح', F.status)}${opt('resolved', 'تم الحل', F.status)}${opt('', 'كل الحالات', F.status)}</select>
            <select class="border border-gray-200 rounded-lg px-2 py-1.5" onchange="window._lk.setF('severity',this.value)">
                ${opt('hard', 'مؤكَّد (مالي)', F.severity)}${opt('soft', 'طلبات لم تُنفَّذ (غير مالي)', F.severity)}${opt('', 'الكل', F.severity)}</select>
            <select class="border border-gray-200 rounded-lg px-2 py-1.5" onchange="window._lk.setF('check',this.value)">
                ${opt('', 'كل الفحوص', F.check)}${CHECK_ORDER.map(c => opt(c, CHECKS[c].ar, F.check)).join('')}</select>
            <select class="border border-gray-200 rounded-lg px-2 py-1.5" onchange="window._lk.setF('kind',this.value)">
                ${opt('', 'كل الأنواع', F.kind)}${Object.keys(KINDS).map(k => opt(k, KINDS[k].ar, F.kind)).join('')}</select>
            ${catControl()}
            <select class="border border-gray-200 rounded-lg px-2 py-1.5" title="القسم الذي سُجِّل فيه الإيراد" onchange="window._lk.setF('revDept',this.value)">
                ${opt('', 'كل أقسام قيد الإيراد', F.revDept)}${opt('__none', 'بلا قيد إيراد', F.revDept)}${deptOptions().map(n => opt(n, 'قسم القيد: ' + n, F.revDept)).join('')}</select>
            <label class="text-xs text-gray-500">من <input type="date" value="${esc(F.from)}" class="border border-gray-200 rounded-lg px-1.5 py-1" onchange="window._lk.setF('from',this.value)"></label>
            <label class="text-xs text-gray-500">إلى <input type="date" value="${esc(F.to)}" class="border border-gray-200 rounded-lg px-1.5 py-1" onchange="window._lk.setF('to',this.value)"></label>
            <input type="number" min="0" value="${esc(F.minGap)}" placeholder="أقل مبلغ" class="border border-gray-200 rounded-lg px-2 py-1.5 w-24" onchange="window._lk.setF('minGap',this.value)">
            <button onclick="window._lk.resetF()" class="px-2 py-1.5 text-xs text-gray-500 hover:text-gray-800">مسح الفلاتر</button>
        </div>`;
    }

    function renderRow(f) {
        const g = gapOf(f), age = ageDays(f.event_date), open = S.expanded.has(f.id);
        const nid = f.national_id || f.nid_ev || '';
        const who = f.patient_name ? esc(f.patient_name) : `<span class="text-pink-600">${nid ? 'غير مطابق' : '—'}</span>`;
        const amount = REV_ONLY_KINDS.has(f.kind) ? `<b class="text-sky-700" title="قيمة الإيراد الذي لا توجد خدمة مقابلة له">${egp(f.recorded_egp)}</b>`
            : f.severity === 'soft' ? '<span class="text-gray-400">—</span>'
            : g == null ? '<span class="text-amber-600 text-xs">بلا سعر</span>'
            : `<b class="text-red-700">${egp(g)}</b>${isPartial(f) ? ' <span title="تسعير جزئي — المبلغ حدٌّ أدنى" class="text-amber-500">*</span>' : ''}`;
        const ageCls = age != null && age > 14 ? 'text-red-600 font-semibold' : 'text-gray-500';
        return `<tr class="border-t border-gray-100 hover:bg-gray-50 ${open ? 'bg-gray-50' : ''}">
            <td class="px-2 py-2">${f.status === 'open' ? `<input type="checkbox" ${S.selected.has(f.id) ? 'checked' : ''} onchange="window._lk.toggleSel(${f.id},this.checked)">` : ''}</td>
            <td class="px-2 py-2">${checkBadge(f.check_code)}</td>
            <td class="px-2 py-2"><div class="font-medium text-gray-800">${who}</div><div class="text-[11px] text-gray-400 font-mono">${esc(nid)}</div></td>
            <td class="px-2 py-2 whitespace-nowrap">${catCell(f)}</td>
            <td class="px-2 py-2 whitespace-nowrap text-gray-600">${esc(String(f.event_date || '').slice(0, 10))}</td>
            <td class="px-2 py-2 whitespace-nowrap ${ageCls}">${age == null ? '—' : age + ' يوم'}</td>
            <td class="px-2 py-2">${kindBadge(f.kind)}${f.status !== 'open' ? ' ' + badge(STATUS_AR[f.status] || f.status, 'bg-gray-100 text-gray-500 border-gray-200') : ''}</td>
            <td class="px-2 py-2">${revDeptCell(f)}</td>
            <td class="px-2 py-2 text-xs text-gray-600 max-w-[220px]">${esc(f.summary)}</td>
            <td class="px-2 py-2 whitespace-nowrap text-gray-500">${f.severity === 'soft' ? '—' : egp(f.expected_egp)}</td>
            <td class="px-2 py-2 whitespace-nowrap text-gray-500">${f.severity === 'soft' ? '—' : egp(f.recorded_egp)}</td>
            <td class="px-2 py-2 whitespace-nowrap">${amount}</td>
            <td class="px-2 py-2 whitespace-nowrap text-left">
                <button onclick="window._lk.toggleRow(${f.id})" class="text-xs px-2 py-1 rounded border border-gray-200 text-gray-600 hover:bg-white">${open ? 'إخفاء' : 'تفاصيل'}</button>
                ${f.status === 'open' ? `<button onclick="window._lk.dismiss([${f.id}])" class="text-xs px-2 py-1 rounded border border-gray-200 text-gray-600 hover:bg-white" title="تمت المراجعة — ليست تسرّبًا">استبعاد</button>` : ''}
            </td></tr>
            ${open ? `<tr class="bg-gray-50"><td></td><td colspan="12" class="px-3 pb-3" id="lkEv_${f.id}"><span class="text-xs text-gray-400"><i class="ri-loader-4-line animate-spin"></i> تحميل التفاصيل…</span></td></tr>` : ''}`;
    }

    // ── Matched entries (service data that found its revenue entry with the right value) ──
    // Read from the view v_leakage_matched (one row per matched pair). Needed columns:
    //   check_code, event_date, patient_id, patient_name, national_id, summary, expected_egp, recorded_egp, dept_name
    async function loadMatched(check) {
        const m = S.matched[check] || (S.matched[check] = { rows: null, loading: false, err: '' });
        if (m.loading || m.rows) return;
        m.loading = true; render();
        try { m.rows = await pagedGet(`v_leakage_matched_cat?select=*&check_code=eq.${encodeURIComponent(check)}&order=event_date.desc`); }
        catch (e) { m.err = errMsg(e); m.rows = null; m.failed = true; }
        m.loading = false; render();
    }
    function matchedRows() {
        const m = S.matched[S.f.check]; if (!m || !m.rows) return [];
        const q = normAr(S.f.q);
        return m.rows.filter(r => inRange(r) && (!q || normAr(`${r.patient_name || ''} ${r.national_id || ''} ${r.summary || ''} ${r.dept_name || ''}`).includes(q)));
    }
    // Matched pairs come from v_leakage_matched_cat. Use a services column if the view exposes one,
    // else the row's summary, which describes the uploaded service entry.
    function matchedServices(r) {
        const v = r.services ?? r.service_names ?? r.tests ?? null;
        if (v != null && v !== '') return Array.isArray(v) ? v.join('، ') : String(v);
        return r.summary || '';
    }
    function renderSubBar() {
        if (!subActive()) return '';
        const c = S.f.check, m = S.matched[c];
        const nDisc = filtered('disc').length, nData = filtered('data').length, nRev = filtered('rev').length;
        const nMatched = m && m.rows ? matchedRows().length : null;
        const tab = (id, label, n, cls) => `<button onclick="window._lk.sub('${id}')" class="px-3 py-2 text-sm rounded-t-lg border border-b-0 ${S.sub === id ? 'bg-white font-semibold text-gray-900 ' + cls : 'bg-gray-50 text-gray-500 border-transparent hover:text-gray-700'}">${label} <span class="text-xs ${S.sub === id ? '' : 'text-gray-400'}">(${n == null ? '…' : n.toLocaleString('en-US')})</span></button>`;
        const total = nMatched == null ? null : nMatched + nDisc + nData + nRev;
        const strip = total ? `<div class="text-[11px] text-gray-500 mb-2">نسبة المطابقة في ${esc(CHECKS[c].ar)}: <b class="text-gray-800">${Math.round(nMatched * 1000 / total) / 10}%</b> من ${total.toLocaleString('en-US')} سجل (مطابق ${nMatched.toLocaleString('en-US')} · فروقات ${nDisc.toLocaleString('en-US')} · بيانات بلا إيراد ${nData.toLocaleString('en-US')} · إيراد بلا بيانات ${nRev.toLocaleString('en-US')})</div>` : '';
        const side = S.sub === 'unmatched' ? `<div class="flex gap-2 mb-3 text-sm">
            <button onclick="window._lk.side('data')" class="px-3 py-1.5 rounded-lg border ${S.side === 'data' ? 'bg-gray-800 text-white border-gray-800' : 'border-gray-200 text-gray-600'}">بيانات مرفوعة بلا إيراد (${nData.toLocaleString('en-US')})</button>
            <button onclick="window._lk.side('rev')" class="px-3 py-1.5 rounded-lg border ${S.side === 'rev' ? 'bg-gray-800 text-white border-gray-800' : 'border-gray-200 text-gray-600'}">إيراد بلا بيانات مرفوعة (${nRev.toLocaleString('en-US')})</button></div>` : '';
        return `${strip}<div class="flex gap-1 border-b border-gray-200 mb-3">
            ${tab('disc', 'الفروقات', nDisc, 'border-red-200')}${tab('matched', 'المطابَق', nMatched, 'border-emerald-200')}${tab('unmatched', 'غير مطابَق', nData + nRev, 'border-amber-200')}</div>${side}`;
    }
    function renderMatched() {
        const c = S.f.check, m = S.matched[c];
        if (!m || m.loading || (!m.rows && !m.failed)) return '<div class="text-center py-12 text-gray-400"><i class="ri-loader-4-line animate-spin text-2xl"></i></div>';
        if (m.failed) return `<div class="p-4 rounded-lg bg-amber-50 border border-amber-100 text-sm text-amber-800">قائمة المطابَق تحتاج عرضًا في قاعدة البيانات اسمه <b dir="ltr">v_leakage_matched_cat</b> (ملف 05) (الأعمدة: check_code, event_date, patient_id, patient_name, national_id, summary, expected_egp, recorded_egp, dept_name) ولم يتم إنشاؤه بعد.<div class="text-xs mt-1 text-amber-700" dir="ltr">${esc(m.err)}</div></div>`;
        const rows = matchedRows(), total = rows.length, pages = Math.max(1, Math.ceil(total / S.pageSize));
        if (S.page > pages) S.page = pages;
        const slice = rows.slice((S.page - 1) * S.pageSize, S.page * S.pageSize);
        const sumExp = rows.reduce((a, r) => a + (num(r.expected_egp) || 0), 0), sumRec = rows.reduce((a, r) => a + (num(r.recorded_egp) || 0), 0);
        return `<div class="flex flex-wrap items-end gap-2 mb-3 text-sm">
            <input id="lkQ" value="${esc(S.f.q)}" placeholder="بحث: اسم / رقم قومي / ملخص" class="border border-gray-200 rounded-lg px-2 py-1.5 w-52" oninput="window._lk.filterText(this.value)">${catControl()}
            <label class="text-xs text-gray-500">من <input type="date" value="${esc(S.f.from)}" class="border border-gray-200 rounded-lg px-1.5 py-1" onchange="window._lk.setF('from',this.value)"></label>
            <label class="text-xs text-gray-500">إلى <input type="date" value="${esc(S.f.to)}" class="border border-gray-200 rounded-lg px-1.5 py-1" onchange="window._lk.setF('to',this.value)"></label>
            <button onclick="window._lk.exportMatched()" class="px-3 py-1.5 rounded-lg border border-emerald-300 text-emerald-700 hover:bg-emerald-50 text-xs"><i class="ri-file-excel-2-line"></i> تصدير المطابَق</button>
            <select class="border border-gray-200 rounded-lg px-1.5 py-1" onchange="window._lk.pageSize(this.value)">${PAGE_SIZES.map(n => `<option ${n === S.pageSize ? 'selected' : ''}>${n}</option>`).join('')}</select></div>
            <div class="text-xs text-gray-500 mb-2">${total.toLocaleString('en-US')} سجل مطابَق · المتوقع ${egp(sumExp)} / المسجَّل ${egp(sumRec)} ج.م</div>
            <div class="overflow-x-auto border border-gray-100 rounded-xl"><table class="w-full text-sm"><thead class="bg-gray-50 text-gray-500 text-xs"><tr>
                <th class="px-2 py-2 text-right">التاريخ</th><th class="px-2 py-2 text-right">المريض</th><th class="px-2 py-2 text-right">الفئة المالية</th><th class="px-2 py-2 text-right">الملخص</th><th class="px-2 py-2 text-right">المتوقع</th><th class="px-2 py-2 text-right">المسجَّل</th></tr></thead>
            <tbody>${slice.map(r => `<tr class="border-t border-gray-100"><td class="px-2 py-2 whitespace-nowrap text-gray-600">${esc(String(r.event_date || '').slice(0, 10))}</td>
                <td class="px-2 py-2"><div class="font-medium text-gray-800">${esc(r.patient_name || '—')}</div><div class="text-[11px] text-gray-400 font-mono">${esc(r.national_id || '')}</div></td>
                <td class="px-2 py-2 whitespace-nowrap">${catCell(r)}</td>
                <td class="px-2 py-2 text-xs text-gray-600 max-w-[320px]">${esc(r.summary || '')}</td>
                <td class="px-2 py-2 whitespace-nowrap text-gray-500">${egp(num(r.expected_egp))}</td><td class="px-2 py-2 whitespace-nowrap text-gray-500">${egp(num(r.recorded_egp))}</td></tr>`).join('') || '<tr><td colspan="6" class="text-center text-gray-400 py-10">لا توجد سجلات مطابَقة بهذه الفلاتر</td></tr>'}</tbody></table></div>
            ${pages > 1 ? `<div class="flex items-center justify-between mt-3 text-xs text-gray-500"><div>صفحة ${S.page} من ${pages}</div>
                <div class="flex gap-1"><button ${S.page <= 1 ? 'disabled' : ''} onclick="window._lk.goPage(${S.page - 1})" class="px-3 py-1 rounded border border-gray-200 disabled:opacity-40">السابق</button>
                <button ${S.page >= pages ? 'disabled' : ''} onclick="window._lk.goPage(${S.page + 1})" class="px-3 py-1 rounded border border-gray-200 disabled:opacity-40">التالي</button></div></div>` : ''}`;
    }

    function renderList() {
        if (subActive() && S.sub === 'matched') return renderSubBar() + renderMatched();
        const rows = filtered(), total = rows.length;
        const pages = Math.max(1, Math.ceil(total / S.pageSize));
        if (S.page > pages) S.page = pages;
        const slice = rows.slice((S.page - 1) * S.pageSize, S.page * S.pageSize);
        const sumGap = rows.reduce((a, f) => a + (gapOf(f) || 0), 0);
        const pageIds = slice.filter(f => f.status === 'open').map(f => f.id);
        const allSel = pageIds.length && pageIds.every(id => S.selected.has(id));
        return `${renderSubBar()}${renderFilters()}
            <div class="flex items-center justify-between flex-wrap gap-2 mb-2 text-xs text-gray-500">
                <div>${total.toLocaleString('en-US')} نتيجة · مجموع المبلغ في العرض <b class="text-gray-700">${egp(sumGap)} ج.م</b></div>
                <div class="flex items-center gap-2">
                    ${S.selected.size ? `<button onclick="window._lk.dismiss([...window._lk.selected()])" class="px-3 py-1.5 rounded-lg bg-gray-800 text-white text-xs">استبعاد المحدد (${S.selected.size})</button>` : ''}
                    <button onclick="window._lk.exportView()" class="px-3 py-1.5 rounded-lg border border-emerald-300 text-emerald-700 hover:bg-emerald-50 text-xs"><i class="ri-file-excel-2-line"></i> تصدير العرض</button>
                    <select class="border border-gray-200 rounded-lg px-1.5 py-1" onchange="window._lk.pageSize(this.value)">${PAGE_SIZES.map(n => `<option ${n === S.pageSize ? 'selected' : ''}>${n}</option>`).join('')}</select>
                </div>
            </div>
            <div class="overflow-x-auto border border-gray-100 rounded-xl">
            <table class="w-full text-sm"><thead class="bg-gray-50 text-gray-500 text-xs"><tr>
                <th class="px-2 py-2 w-8"><input type="checkbox" ${allSel ? 'checked' : ''} onchange="window._lk.selPage(this.checked)"></th>
                ${sortHead('check', 'الفحص')}${sortHead('patient', 'المريض')}${sortHead('cat', 'الفئة المالية')}${sortHead('date', 'تاريخ الحدث')}${sortHead('age', 'العمر')}
                <th class="px-2 py-2 text-right font-semibold">النوع</th><th class="px-2 py-2 text-right font-semibold">قسم قيد الإيراد</th><th class="px-2 py-2 text-right font-semibold">الملخص</th>
                <th class="px-2 py-2 text-right font-semibold">المتوقع</th><th class="px-2 py-2 text-right font-semibold">المسجَّل</th>
                ${sortHead('gap', 'الفجوة (ج.م)')}<th class="px-2 py-2"></th></tr></thead>
            <tbody>${slice.map(renderRow).join('') || '<tr><td colspan="13" class="text-center text-gray-400 py-10">لا توجد نتائج بهذه الفلاتر</td></tr>'}</tbody></table></div>
            ${pages > 1 ? `<div class="flex items-center justify-between mt-3 text-xs text-gray-500">
                <div>صفحة ${S.page} من ${pages}</div>
                <div class="flex gap-1"><button ${S.page <= 1 ? 'disabled' : ''} onclick="window._lk.goPage(${S.page - 1})" class="px-3 py-1 rounded border border-gray-200 disabled:opacity-40">السابق</button>
                <button ${S.page >= pages ? 'disabled' : ''} onclick="window._lk.goPage(${S.page + 1})" class="px-3 py-1 rounded border border-gray-200 disabled:opacity-40">التالي</button></div></div>` : ''}
            <div class="mt-2 text-[11px] text-gray-400">* مبلغ مسعّر جزئيًا (بعض البنود بلا سعر) فالفجوة الحقيقية أكبر. "بلا سعر": الخدمة غير موجودة في قائمة الأسعار.</div>`;
    }

    // ICU: bill vs revenue comparison by bucket + revenue by service type
    function renderIcuEvidence(ev) {
        if (!ev || ev.source !== 'icu') return '';
        const n = (v) => v == null ? null : Number(v);
        const hasBill = ev.bill_total != null;
        const rows = [['الأدوية', ev.bill_meds, ev.rev_meds], ['المعمل والتحاليل', ev.bill_lab, ev.rev_lab], ['الأشعة', ev.bill_scan, ev.rev_scan],
                      ['بنك الدم', ev.bill_blood, ev.rev_blood], ['المستلزمات', ev.bill_cons, ev.rev_cons],
                      ['باقي البنود (إقامة / إشراف / تمريض / مونيتور / أكسجين / تنفس / C.V.P / غسيل)', ev.bill_other, ev.rev_other]];
        const diffCls = (d) => Math.abs(d) < 1 ? 'text-gray-400' : (d < 0 ? 'text-red-600' : 'text-sky-600');
        const cmp = hasBill ? `<table class="text-[11px] border border-gray-200 rounded bg-white mt-1"><thead class="text-gray-400"><tr>
            <th class="px-2 py-0.5 text-right">البند</th><th class="px-2 py-0.5 text-right">الفاتورة</th><th class="px-2 py-0.5 text-right">الإيراد</th><th class="px-2 py-0.5 text-right">الفرق</th></tr></thead><tbody>
            ${rows.map(r => { const d = n(r[2]) - n(r[1]); return `<tr><td class="px-2 py-0.5">${r[0]}</td><td class="px-2 py-0.5">${egp(r[1])}</td><td class="px-2 py-0.5">${egp(r[2])}</td><td class="px-2 py-0.5 ${diffCls(d)}" dir="ltr">${egp(d)}</td></tr>`; }).join('')}
            <tr class="border-t font-semibold"><td class="px-2 py-0.5">الإجمالي</td><td class="px-2 py-0.5">${egp(ev.bill_total)}</td><td class="px-2 py-0.5">${egp(ev.recorded)}</td><td class="px-2 py-0.5 ${diffCls(n(ev.diff))}" dir="ltr">${egp(ev.diff)}</td></tr></tbody></table>` : '';
        const bs = ev.by_service && typeof ev.by_service === 'object' ? Object.entries(ev.by_service) : [];
        const bySvc = bs.length ? `<div class="mt-2"><div class="text-gray-500 mb-1">الإيراد حسب نوع الخدمة:</div>
            <div class="flex flex-wrap gap-1">${bs.map(([k, v]) => `<span class="px-2 py-0.5 rounded bg-gray-100 text-gray-700">${esc(k)}: <b>${egp(v)}</b></span>`).join('')}</div></div>` : '';
        const bills = Array.isArray(ev.bills) && ev.bills.length ? `<div class="mt-2 text-gray-500">الفاتورة: ${ev.bills.map(b => `${esc(b.bill_number)} (${egp(b.total)} ج.م · ${esc(String(b.stay_from).slice(0, 10))} ← ${esc(String(b.stay_to).slice(0, 10))})`).join('، ')}</div>` : '';
        return `<div class="mt-2 p-2 rounded-lg bg-orange-50 border border-orange-100"><div class="font-semibold text-orange-700">${esc(ev.state_ar || '')}${ev.bill_category ? '' : ' · فئة بلا فاتورة (وجود الإيراد فقط)'}</div>${bills}${cmp}${bySvc}</div>`;
    }

    // Evidence panel: turns the engine's JSON into readable facts
    function renderEvidence(f, ev) {
        const part = [];
        const kv = (k, v) => v == null || v === '' ? '' : `<div><span class="text-gray-400">${k}:</span> ${v}</div>`;
        const list = (a) => Array.isArray(a) ? a.map(esc).join('، ') : esc(a);
        part.push(kv('الخدمات', ev.tests ? list(ev.tests) : ''));
        part.push(kv('عدد البنود', ev.lines != null ? `${ev.lines}${ev.unpriced_lines ? ` (منها ${ev.unpriced_lines} بلا سعر)` : ''}` : ''));
        part.push(kv('الجهة (RIS)', ev.payers ? list(ev.payers) : ''));
        if (ev.category_id != null) part.push(kv('الفئة المالية المستخدمة في التسعير', esc(S.cats.get(Number(ev.category_id)) || ev.category_id)));
        if (ev.financial_category_id != null) part.push(kv('فئة الإقامة', esc(S.cats.get(Number(ev.financial_category_id)) || ev.financial_category_id)));
        part.push(kv('قاعدة الباقة', ev.rule ? esc(ev.rule) : ''));
        part.push(kv('القيم المقبولة', ev.allowed ? ev.allowed.map(egp).join(' / ') : ''));
        part.push(kv('الصيدلية', ev.pharmacy ? esc(PHARMACY_LABELS[ev.pharmacy] || ev.pharmacy) : ''));
        if (ev.by_pharmacy && typeof ev.by_pharmacy === 'object') part.push(kv('المنصرف حسب الصيدلية', Object.entries(ev.by_pharmacy).map(([k, v]) => `${esc(PHARMACY_LABELS[k] || k)}: <b>${egp(v)}</b>`).join(' · ')));
        if (Array.isArray(ev.bill_list) && ev.bill_list.length) part.push(kv('فواتير الصرف', ev.bill_list.map(b => `${esc(String(b.bill || '').replace('PH:', ''))} (${esc(PHARMACY_LABELS[b.pharmacy] || b.pharmacy || '')} · ${egp(b.value)})`).join('، ')));
        if (ev.visit_depts) part.push(kv('قسم الزيارة (Department VisitDoctor)', list(ev.visit_depts) + (ev.direct_visit ? ' — من الأقسام التي يُطابَق إيرادها مع المعمل' : '')));
        if (ev.strict_direct) part.push(kv('وضع المطابقة', 'صارم: يُقبل فقط إيراد أدخله المعمل مباشرة'));
        if (ev.rule && ev.rule.revenue_dept_id != null) part.push(kv('قاعدة معمل الطوارئ', `إيراد مسجَّل تحت قسم الطوارئ (رقم ${esc(ev.rule.revenue_dept_id)}) بنوع الخدمة رقم ${esc(ev.rule.service_type_id)}${Array.isArray(ev.rule.service_type_strings) && ev.rule.service_type_strings.length ? ' (' + list(ev.rule.service_type_strings) + ')' : ''} — الإدخالات المباشرة فقط`));
        part.push(kv('الشهر', ev.month ? esc(String(ev.month).slice(0, 7)) : ''));
        part.push(kv('عدد الفواتير', Array.isArray(ev.bills) ? '' : ev.bills));
        part.push(kv('إجمالي المنصرف', ev.dispensed != null ? egp(ev.dispensed) + ' ج.م' : ''));
        part.push(kv('بيانات الرفع حتى', ev.covered_until ? esc(String(ev.covered_until).slice(0, 10)) : ''));
        part.push(kv('دخول', ev.check_in ? esc(String(ev.check_in).slice(0, 10)) : ''));
        part.push(kv('خروج', ev.check_out ? esc(String(ev.check_out).slice(0, 10)) : (ev.check_in ? 'لم يخرج بعد' : '')));
        part.push(kv('رسوم الكشف', ev.consultation_fees != null ? egp(ev.consultation_fees) + ' ج.م' : ''));
        part.push(kv('الرقم القومي', ev.national_id ? `<span class="font-mono">${esc(ev.national_id)}</span>` : ''));
        { const wf = ev.window_from ? String(ev.window_from).slice(0, 10) : '', wt = ev.window_to ? String(ev.window_to).slice(0, 10) : '';
          part.push(kv('مطابقة الإيراد', wf && wf === wt ? `بنفس تاريخ الخدمة فقط (${esc(wf)}) — بلا نافذة بحث` : (wf ? `نافذة: ${esc(wf)} ← ${esc(wt)}` : ''))); }
        part.push(kv('الطلب', ev.order_type ? esc(ev.order_type) : ''));
        if (f.kind === 'order_not_performed') part.push(`<div class="text-gray-500">لا يوجد تنفيذ مطابق للطلب منذ أكثر من ${esc(ev.stale_days)} يومًا. قد يكون متروكًا أو أُجري في مكان آخر. غير محسوب مالياً.</div>`);
        const rr = Array.isArray(ev.recorded_rows) ? ev.recorded_rows : [];
        const isRevOnly = ev.source === 'revenue_only';
        const th = (t) => `<th class="px-2 py-0.5 text-right">${t}</th>`;
        const recorded = rr.length ? `<div class="mt-2"><div class="text-gray-500 mb-1">${isRevOnly ? 'قيد الإيراد (لا توجد خدمة مقابلة له):' : `الإيرادات المطابَقة (${rr.length}):`}</div>
            <table class="text-[11px] border border-gray-200 rounded bg-white"><thead class="text-gray-400"><tr>${th('رقم القيد')}${th('التاريخ')}${th('القيمة')}${th('القسم المسجِّل')}${th('نوع الخدمة')}${th('الصيدلية المسجَّلة')}</tr></thead>
            <tbody>${rr.map(r => `<tr><td class="px-2 py-0.5">${esc(r.id)}</td><td class="px-2 py-0.5">${esc(String(r.date).slice(0, 10))}</td><td class="px-2 py-0.5">${egp(r.value)}</td><td class="px-2 py-0.5">${esc(r.dept_name || r.dept || '')}</td><td class="px-2 py-0.5">${esc(r.service_type || '')}</td><td class="px-2 py-0.5">${esc(r.pharmacy_tag_name || '')}</td></tr>`).join('')}</tbody></table></div>`
            : (f.severity === 'soft' ? '' : '<div class="mt-2 text-red-600">لا يوجد أي إيراد مطابق داخل النافذة.</div>');
        const who = (c) => `${esc(c.patient || '—')} <span class="font-mono text-gray-500">${esc(c.national_id || '')}</span> · ${esc(String(c.date || '').slice(0, 10))} · ${egp(c.expected ?? c.value)} ج.م`;
        const nb = Array.isArray(ev.nearby_services) ? ev.nearby_services : [];
        const REASON_AR = { visit_dept_not_direct: 'الزيارة تتبع قسمًا آخر غير الأقسام المباشرة للمعمل', status_not_done: 'الخدمة لم تُنفَّذ بعد (حالتها غير منتهية)', cancelled: 'الفحص ملغي', no_test_lines: 'بلا بنود', no_revenue_in_window: 'لا يوجد إيراد طوارئ مطابق', judged_and_already_covered: 'لها إيراد آخر مطابق', too_recent: 'حديثة', no_patient_link: 'بلا ملف مريض', zero_value: 'قيمة صفر', before_go_live: 'قبل تاريخ التشغيل' };
        const nearby = isRevOnly ? (nb.length ? `<div class="mt-2 p-2 rounded-lg bg-gray-50 border border-gray-200"><div class="text-gray-600 font-semibold mb-1">خدمات لنفس المريض قرب هذا التاريخ ولم تُطابَق مع هذا الإيراد:</div>${nb.map(x => `<div>${esc(String(x.date).slice(0, 10))} — ${esc(String(x.key).replace(/^(LAB|PH):/, ''))} — ${esc(REASON_AR[x.reason] || x.reason)}</div>`).join('')}</div>`
            : '<div class="mt-2 text-gray-500">لا توجد أي خدمة مرفوعة لهذا المريض قرب هذا التاريخ.</div>') : '';
        const cs = Array.isArray(ev.candidate_services) ? ev.candidate_services : [];
        const candS = cs.length ? `<div class="mt-2 p-2 rounded-lg bg-amber-50 border border-amber-100"><div class="text-amber-800 font-semibold mb-1">محتمل أن الإيراد سُجِّل على مريض خاطئ — خدمات بلا إيراد بنفس القيمة تقريبًا لمرضى آخرين:</div>${cs.map(c => `<div>${who(c)}</div>`).join('')}</div>` : '';
        const cr = Array.isArray(ev.candidate_revenue) ? ev.candidate_revenue : [];
        const candR = cr.length ? `<div class="mt-2 p-2 rounded-lg bg-amber-50 border border-amber-100"><div class="text-amber-800 font-semibold mb-1">إيرادات بلا خدمة بنفس القيمة تقريبًا على مرضى آخرين (قد تكون هذه الخدمة):</div>${cr.map(c => `<div>${who(c)} · قيد ${esc(c.revenue_id)}</div>`).join('')}</div>` : '';
        const wrongPatient = nearby + candS + candR;
        const al = Array.isArray(ev.alias) ? ev.alias : [];
        const alias = al.length ? `<div class="mt-2 p-2 rounded-lg bg-violet-50 border border-violet-100">
            <div class="text-violet-700 font-semibold mb-1">وُجد إيراد لنفس الشخص تحت ملف آخر:</div>
            ${al.map(a => `<div>ملف رقم ${esc(a.patient_id)} — ${esc(a.name)} <span class="font-mono text-gray-500">${esc(a.national_id || '')}</span> · ${esc(a.entries)} قيد · ${egp(a.total)} ج.م</div>`).join('')}
            <div class="text-violet-600 mt-1">الحل: ادمج الملفين أو صحّح ملف الإيراد، وسيُغلق هذا البند تلقائيًا في الفحص القادم.</div></div>` : '';
        return `<div class="text-xs text-gray-700 space-y-0.5 py-2">${part.join('')}${renderIcuEvidence(ev)}${recorded}${alias}${wrongPatient}
            ${f.resolution ? `<div class="mt-2 text-gray-500">سبب الإغلاق: ${esc(f.resolution)}</div>` : ''}
            <div class="mt-2 text-[11px] text-gray-400">أول ظهور ${esc(fmtDateTime(f.first_seen))} · آخر ظهور ${esc(fmtDateTime(f.last_seen))}</div></div>`;
    }

    async function fillEvidence(id) {
        const cell = $('lkEv_' + id); if (!cell) return;
        const f = S.findings.find(x => x.id === id); if (!f) return;
        try { const ev = await loadEvidence(id); const c2 = $('lkEv_' + id); if (c2) c2.innerHTML = renderEvidence(f, ev); }
        catch (e) { const c2 = $('lkEv_' + id); if (c2) c2.innerHTML = `<span class="text-xs text-red-500">تعذّر تحميل التفاصيل: ${esc(errMsg(e))}</span>`; }
    }

    // Trends
    function weekStart(s) { const d = dayNum(s); if (d == null) return null; const dow = (new Date(d * 86400000).getUTCDay() + 6) % 7; return d - dow; }
    function dayLabel(n) { return new Date(n * 86400000).toISOString().slice(5, 10); }

    // Per-department statistics for the chosen date range, built only from the engine's findings.
    function statsRows() {
        const rows = {};
        CHECK_ORDER.forEach(c => { rows[c] = { check: c, open: 0, soft: 0, byKind: {}, expected: 0, recorded: 0, gap: 0, unknown: 0, resolved: 0, dismissed: 0 }; });
        for (const f of S.findings) {
            if (!inRange(f)) continue;
            if (REV_ONLY_KINDS.has(f.kind)) continue;
            const r = rows[f.check_code] || (rows[f.check_code] = { check: f.check_code, open: 0, soft: 0, byKind: {}, expected: 0, recorded: 0, gap: 0, unknown: 0, resolved: 0, dismissed: 0 });
            if (f.status === 'resolved') { r.resolved++; continue; }
            if (f.status === 'dismissed') { r.dismissed++; continue; }
            if (f.severity === 'soft') { r.soft++; continue; }
            r.open++; r.byKind[f.kind] = (r.byKind[f.kind] || 0) + 1;
            const g = gapOf(f);
            if (g == null) r.unknown++; else r.gap += g;
            if (f.expected_egp != null) { r.expected += Number(f.expected_egp); r.recorded += Number(f.recorded_egp || 0); }
        }
        return CHECK_ORDER.map(c => rows[c]).concat(Object.keys(rows).filter(c => !CHECK_ORDER.includes(c)).map(c => rows[c]));
    }
    function renderStats() {
        const rows = statsRows();
        const tot = rows.reduce((a, r) => ({ open: a.open + r.open, expected: a.expected + r.expected, recorded: a.recorded + r.recorded, gap: a.gap + r.gap, unknown: a.unknown + r.unknown }), { open: 0, expected: 0, recorded: 0, gap: 0, unknown: 0 });
        const kindCell = (r) => Object.entries(r.byKind).map(([k, n]) => `${esc((KINDS[k] || {}).ar || k)}: <b>${n}</b>`).join(' · ') || '<span class="text-gray-300">—</span>';
        return `<div class="flex flex-wrap items-end gap-2 mb-3 text-sm">
                <label class="text-xs text-gray-500">من <input type="date" value="${esc(S.f.from)}" class="border border-gray-200 rounded-lg px-1.5 py-1" onchange="window._lk.setF('from',this.value)"></label>
                <label class="text-xs text-gray-500">إلى <input type="date" value="${esc(S.f.to)}" class="border border-gray-200 rounded-lg px-1.5 py-1" onchange="window._lk.setF('to',this.value)"></label>
                <button onclick="window._lk.resetF()" class="px-2 py-1.5 text-xs text-gray-500 hover:text-gray-800">مسح الفلاتر</button>
                <button onclick="window._lk.exportStats()" class="px-3 py-1.5 rounded-lg border border-emerald-300 text-emerald-700 hover:bg-emerald-50 text-xs"><i class="ri-file-excel-2-line"></i> تصدير</button>
            </div>
            <div class="text-xs text-gray-500 mb-2">كل قسم يظهر حتى لو لم تكن له أي حالة، فالصفر يعني أن الفحص لم يجد فجوات (أو أنه لم يُشغَّل لهذا القسم). الأرقام للحالات المؤكَّدة المفتوحة في الفترة المحددة.</div>
            <div class="overflow-x-auto border border-gray-100 rounded-xl"><table class="w-full text-sm"><thead class="bg-gray-50 text-gray-500 text-xs"><tr>
                <th class="px-2 py-2 text-right">القسم</th><th class="px-2 py-2 text-right">حالات مفتوحة</th><th class="px-2 py-2 text-right">حسب النوع</th>
                <th class="px-2 py-2 text-right">المتوقع</th><th class="px-2 py-2 text-right">المسجَّل</th><th class="px-2 py-2 text-right">قيمة الفجوة (ج.م)</th>
                <th class="px-2 py-2 text-right">بلا سعر</th><th class="px-2 py-2 text-right">طلبات لم تُنفَّذ</th><th class="px-2 py-2 text-right">تم حلها</th><th class="px-2 py-2 text-right">مستبعدة</th></tr></thead><tbody>
                ${rows.map(r => `<tr class="border-t border-gray-100"><td class="px-2 py-2">${checkBadge(r.check)}</td><td class="px-2 py-2 font-bold ${r.open ? 'text-gray-800' : 'text-gray-300'}">${r.open}</td>
                    <td class="px-2 py-2 text-xs text-gray-600">${kindCell(r)}</td><td class="px-2 py-2 text-gray-500">${r.expected ? egp(r.expected) : '—'}</td><td class="px-2 py-2 text-gray-500">${r.expected ? egp(r.recorded) : '—'}</td>
                    <td class="px-2 py-2 font-bold ${r.gap ? 'text-red-700' : 'text-gray-300'}">${egp(r.gap)}</td><td class="px-2 py-2 text-amber-600">${r.unknown || ''}</td>
                    <td class="px-2 py-2 text-gray-500">${r.soft || ''}</td><td class="px-2 py-2 text-emerald-600">${r.resolved || ''}</td><td class="px-2 py-2 text-gray-400">${r.dismissed || ''}</td></tr>`).join('')}
                <tr class="border-t-2 border-gray-200 bg-gray-50 font-semibold"><td class="px-2 py-2">الإجمالي</td><td class="px-2 py-2">${tot.open}</td><td></td><td class="px-2 py-2">${egp(tot.expected)}</td><td class="px-2 py-2">${egp(tot.recorded)}</td><td class="px-2 py-2 text-red-700">${egp(tot.gap)}</td><td class="px-2 py-2 text-amber-600">${tot.unknown || ''}</td><td colspan="3"></td></tr>
                </tbody></table></div>`;
    }

    function renderTrends() {
        const runs = S.runs.map(r => `<tr class="border-t border-gray-100"><td class="px-2 py-1.5">${r.id}</td><td class="px-2 py-1.5">${esc(fmtDateTime(r.started_at))}</td>
            <td class="px-2 py-1.5">${r.trigger === 'cron' ? 'ليلي' : 'يدوي'}</td>
            <td class="px-2 py-1.5">${r.status === 'ok' ? '<span class="text-emerald-600">ناجح</span>' : r.status === 'failed' ? `<span class="text-red-600" title="${esc(r.error || '')}">فشل</span>` : esc(r.status)}</td>
            <td class="px-2 py-1.5 text-[11px] text-gray-500">${r.counts && r.counts.open ? Object.entries(r.counts.open).map(([k, v]) => `${esc(k)}: ${esc(v)}`).join(' · ') : ''}</td></tr>`).join('');
        const hard = S.findings.filter(f => (f.severity || 'hard') === 'hard' && !REV_ONLY_KINDS.has(f.kind));
        const done = hard.filter(f => f.status !== 'open').length;
        const rate = hard.length ? Math.round(done / hard.length * 100) : 0;
        return `<div class="grid md:grid-cols-2 gap-4 mb-4">
            <div class="border border-gray-100 rounded-xl p-3"><div class="text-sm font-semibold text-gray-700 mb-2">التسرب المفتوح حسب يوم الحدث (آخر 30 يومًا، ج.م)</div><div class="h-64"><canvas id="lkChartDay"></canvas></div></div>
            <div class="border border-gray-100 rounded-xl p-3"><div class="text-sm font-semibold text-gray-700 mb-2">التسرب المفتوح حسب القسم (ج.م)</div><div class="h-64"><canvas id="lkChartDept"></canvas></div></div>
            <div class="border border-gray-100 rounded-xl p-3 md:col-span-2"><div class="text-sm font-semibold text-gray-700 mb-1">حالات جديدة مقابل حالات أُغلقت (أسبوعيًا)</div>
                <div class="text-[11px] text-gray-500 mb-2">نسبة الإغلاق الإجمالية: <b>${rate}%</b> (${done} من ${hard.length}) — الإغلاق يشمل التلقائي بظهور الإيراد والاستبعاد اليدوي</div><div class="h-64"><canvas id="lkChartWeek"></canvas></div></div></div>
            ${typeof Chart === 'undefined' ? '<div class="text-xs text-amber-600 mb-3">مكتبة Chart.js غير محمّلة، لن تظهر الرسوم.</div>' : ''}
            <div class="text-sm font-semibold text-gray-700 mb-2">سجل التشغيل</div>
            <div class="overflow-x-auto border border-gray-100 rounded-xl"><table class="w-full text-xs"><thead class="bg-gray-50 text-gray-500"><tr><th class="px-2 py-1.5 text-right">#</th><th class="px-2 py-1.5 text-right">البداية</th><th class="px-2 py-1.5 text-right">النوع</th><th class="px-2 py-1.5 text-right">الحالة</th><th class="px-2 py-1.5 text-right">المفتوح بعد التشغيل</th></tr></thead><tbody>${runs || '<tr><td colspan="5" class="text-center text-gray-400 py-4">لا يوجد</td></tr>'}</tbody></table></div>`;
    }

    function drawCharts() {
        S.charts.forEach(c => { try { c.destroy(); } catch (e) { /* ignore */ } }); S.charts = [];
        if (typeof Chart === 'undefined' || S.tab !== 'trends') return;
        const hardOpen = S.findings.filter(f => f.status === 'open' && (f.severity || 'hard') === 'hard' && !REV_ONLY_KINDS.has(f.kind));
        const t = dayNum(todayStr());
        const days = Array.from({ length: 30 }, (_, i) => t - 29 + i);
        const checks = CHECK_ORDER.filter(c => c !== 'ORD' && hardOpen.some(f => f.check_code === c));
        const c1 = $('lkChartDay');
        if (c1) S.charts.push(new Chart(c1, { type: 'bar',
            data: { labels: days.map(dayLabel), datasets: checks.map(c => ({ label: CHECKS[c].ar, backgroundColor: CHART_COLORS[c],
                data: days.map(d => hardOpen.filter(f => f.check_code === c && dayNum(f.event_date) === d).reduce((a, f) => a + (gapOf(f) || 0), 0)) })) },
            options: { responsive: true, maintainAspectRatio: false, scales: { x: { stacked: true }, y: { stacked: true, beginAtZero: true } }, plugins: { legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 10 } } } } } }));
        const byDept = {};
        hardOpen.forEach(f => { const k = f.dept_name || (CHECKS[f.check_code] || {}).ar || f.check_code; byDept[k] = (byDept[k] || 0) + (gapOf(f) || 0); });
        const top = Object.entries(byDept).sort((a, b) => b[1] - a[1]).slice(0, 10);
        const c2 = $('lkChartDept');
        if (c2) S.charts.push(new Chart(c2, { type: 'bar', data: { labels: top.map(x => x[0]), datasets: [{ data: top.map(x => x[1]), backgroundColor: '#ef4444' }] },
            options: { indexAxis: 'y', responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } } } }));
        const hard = S.findings.filter(f => (f.severity || 'hard') === 'hard' && !REV_ONLY_KINDS.has(f.kind));
        const opened = {}, closed = {};
        hard.forEach(f => {
            const w1 = weekStart(String(f.first_seen || '').slice(0, 10)); if (w1 != null) opened[w1] = (opened[w1] || 0) + 1;
            if (f.status !== 'open' && f.resolved_at) { const w2 = weekStart(String(f.resolved_at).slice(0, 10)); if (w2 != null) closed[w2] = (closed[w2] || 0) + 1; }
        });
        const weeks = [...new Set([...Object.keys(opened), ...Object.keys(closed)].map(Number))].sort((a, b) => a - b).slice(-12);
        const c3 = $('lkChartWeek');
        if (c3) S.charts.push(new Chart(c3, { type: 'bar',
            data: { labels: weeks.map(dayLabel), datasets: [{ label: 'جديدة', backgroundColor: '#f87171', data: weeks.map(w => opened[w] || 0) }, { label: 'أُغلقت', backgroundColor: '#34d399', data: weeks.map(w => closed[w] || 0) }] },
            options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 10 } } } } } }));
    }

    function renderDismissed() {
        const q = normAr(S.dismissQ);
        const rows = S.findings.filter(f => f.status === 'dismissed' && catOk(f) && (!q || normAr(`${f.patient_name} ${f.national_id} ${f.resolution}`).includes(q)))
            .sort((a, b) => String(b.resolved_at || '').localeCompare(String(a.resolved_at || '')));
        return `<div class="flex items-center justify-between mb-3 gap-2 flex-wrap">
                <div class="text-xs text-gray-500">حالات "تمت مراجعتها وليست تسرّبًا". لا تعود للظهور إلا إذا ضغطت "تراجع".</div>
                <input value="${esc(S.dismissQ)}" placeholder="بحث" class="border border-gray-200 rounded-lg px-2 py-1.5 text-sm w-48" oninput="window._lk.dismissSearch(this.value)">
            </div>
            <div class="overflow-x-auto border border-gray-100 rounded-xl"><table class="w-full text-sm"><thead class="bg-gray-50 text-gray-500 text-xs"><tr>
                <th class="px-2 py-2 text-right">الفحص</th><th class="px-2 py-2 text-right">المريض</th><th class="px-2 py-2 text-right">تاريخ الحدث</th><th class="px-2 py-2 text-right">المبلغ</th><th class="px-2 py-2 text-right">الفئة المالية</th><th class="px-2 py-2 text-right">السبب</th><th class="px-2 py-2 text-right">تاريخ الاستبعاد</th><th></th></tr></thead>
                <tbody>${rows.map(f => `<tr class="border-t border-gray-100"><td class="px-2 py-2">${checkBadge(f.check_code)}</td>
                    <td class="px-2 py-2">${esc(f.patient_name || '—')}<div class="text-[11px] text-gray-400 font-mono">${esc(f.national_id || f.nid_ev || '')}</div></td>
                    <td class="px-2 py-2">${esc(String(f.event_date || '').slice(0, 10))}</td><td class="px-2 py-2">${egp(gapOf(f))}</td><td class="px-2 py-2">${catCell(f)}</td>
                    <td class="px-2 py-2 text-xs text-gray-600">${esc(f.resolution)}</td><td class="px-2 py-2 text-xs text-gray-500">${esc(fmtDateTime(f.resolved_at))}</td>
                    <td class="px-2 py-2"><button onclick="window._lk.undo(${f.id})" class="text-xs px-2 py-1 rounded border border-gray-200 text-gray-600 hover:bg-gray-50">تراجع</button></td></tr>`).join('')
                    || '<tr><td colspan="8" class="text-center text-gray-400 py-8">لا توجد حالات مستبعدة</td></tr>'}</tbody></table></div>`;
    }

    function renderDups() {
        const d = S.dups;
        return `<div class="mb-3 p-3 rounded-lg bg-violet-50 border border-violet-100 text-xs text-violet-800">
                تنظيف الملفات المكررة هو أهم خطوة لدقة هذه الشاشة: الدخول يُسجَّل على ملف والإيراد على ملف آخر لنفس الشخص فيظهر تسرّب وهمي. هذا التقرير يقارن الرقم القومي والأسماء المتقاربة.
            </div>
            <div class="flex items-center gap-2 mb-3 text-sm flex-wrap">
                <label class="text-xs text-gray-500">حد تشابه الاسم
                    <select class="border border-gray-200 rounded-lg px-2 py-1.5" onchange="window._lk.dupThr(this.value)">${[0.95, 0.9, 0.85, 0.8, 0.75].map(v => `<option ${v === S.dupThreshold ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
                <button onclick="window._lk.loadDups()" ${S.dupsLoading ? 'disabled' : ''} class="px-3 py-1.5 rounded-lg bg-gray-800 text-white text-sm">${S.dupsLoading ? 'جاري البحث…' : 'بحث عن الملفات المكررة'}</button>
                ${d && d.length ? `<button onclick="window._lk.exportDups()" class="px-3 py-1.5 rounded-lg border border-emerald-300 text-emerald-700 text-sm"><i class="ri-file-excel-2-line"></i> تصدير</button>` : ''}
                ${d ? `<span class="text-xs text-gray-500">${d.length} زوج${d.length >= 500 ? ' (الحد الأقصى 500 — ارفع حد التشابه لتضييق النتائج)' : ''}</span>` : ''}
            </div>
            ${S.dupsError ? `<div class="p-3 rounded-lg bg-red-50 border border-red-100 text-sm text-red-700 mb-3">${esc(S.dupsError)}</div>` : ''}
            ${d ? `<div class="overflow-x-auto border border-gray-100 rounded-xl"><table class="w-full text-sm"><thead class="bg-gray-50 text-gray-500 text-xs"><tr>
                <th class="px-2 py-2 text-right">ملف أ</th><th class="px-2 py-2 text-right">الرقم القومي أ</th><th class="px-2 py-2 text-right">ملف ب</th><th class="px-2 py-2 text-right">الرقم القومي ب</th><th class="px-2 py-2 text-right">السبب</th></tr></thead>
                <tbody>${d.map(r => `<tr class="border-t border-gray-100"><td class="px-2 py-1.5">${esc(r.name_a)} <span class="text-[11px] text-gray-400">#${esc(r.patient_a)}</span></td><td class="px-2 py-1.5 font-mono text-xs">${esc(r.national_id_a || '—')}</td>
                    <td class="px-2 py-1.5">${esc(r.name_b)} <span class="text-[11px] text-gray-400">#${esc(r.patient_b)}</span></td><td class="px-2 py-1.5 font-mono text-xs">${esc(r.national_id_b || '—')}</td>
                    <td class="px-2 py-1.5">${badge(r.reason === 'same national ID' ? 'نفس الرقم القومي' : 'اسم متقارب', r.reason === 'same national ID' ? 'bg-red-50 text-red-700 border-red-200' : 'bg-amber-50 text-amber-700 border-amber-200')}</td></tr>`).join('')
                    || '<tr><td colspan="5" class="text-center text-gray-400 py-8">لا توجد ملفات مكررة</td></tr>'}</tbody></table></div>` : ''}`;
    }

    function renderSettings() {
        return `<div class="text-xs text-gray-500 mb-3">هذه هي قواعد المحرك. أي تغيير يسري عند الفحص القادم. القيم بصيغة JSON: الأرقام كما هي، والنصوص بين علامتي تنصيص، والقوائم بين أقواس مربعة.</div>
            <div class="overflow-x-auto border border-gray-100 rounded-xl"><table class="w-full text-sm"><thead class="bg-gray-50 text-gray-500 text-xs"><tr>
                <th class="px-2 py-2 text-right">الإعداد</th><th class="px-2 py-2 text-right">المعنى</th><th class="px-2 py-2 text-right">القيمة</th><th></th></tr></thead>
                <tbody>${S.settings.map(s => `<tr class="border-t border-gray-100"><td class="px-2 py-1.5 font-mono text-xs text-gray-600">${esc(s.key)}</td>
                    <td class="px-2 py-1.5 text-xs text-gray-600">${esc(SETTING_HELP[s.key] || '')}</td>
                    <td class="px-2 py-1.5"><input id="lkSet_${esc(s.key)}" value="${esc(JSON.stringify(s.value))}" class="border border-gray-200 rounded px-2 py-1 w-56 text-xs font-mono" dir="ltr"></td>
                    <td class="px-2 py-1.5"><button onclick="window._lk.saveSetting('${esc(s.key)}')" class="text-xs px-2 py-1 rounded border border-gray-200 hover:bg-gray-50">حفظ</button></td></tr>`).join('')
                    || '<tr><td colspan="4" class="text-center text-gray-400 py-6">لا توجد إعدادات</td></tr>'}</tbody></table></div>`;
    }

    function render() {
        const el = $(SECTION_ID); if (!el) return;
        const body = S.loading ? '<div class="text-center py-16 text-gray-400"><i class="ri-loader-4-line animate-spin text-2xl"></i></div>'
            : `${S.loadErrors.length ? `<div class="mb-3 p-2.5 rounded-lg bg-red-50 border border-red-100 text-xs text-red-700">تعذّر تحميل: ${S.loadErrors.map(esc).join(' · ')}<br>تأكد من تشغيل ملفات SQL (leakage_monitor, ingest_schema, leakage_engine_v2, leakage_ui_addons) وأن حسابك مدير أو مالك.</div>` : ''}
               ${renderCoverage()}${renderKpis()}${S.tab === 'list' ? '' : renderCatBar()}${renderTabs()}
               ${{ list: renderList, stats: renderStats, trends: renderTrends, dismissed: renderDismissed, audit: renderAudit, check: renderCheck, codes: renderCodes, dups: renderDups, settings: renderSettings }[S.tab]()}`;
        // keep focus/caret in the search box across re-renders
        const hadFocus = document.activeElement && document.activeElement.id === 'lkQ';
        const caret = hadFocus ? document.activeElement.selectionStart : null;
        el.innerHTML = `<div dir="rtl" class="bg-white rounded-2xl shadow-sm border border-gray-100 p-6">
            <div class="flex items-start justify-between flex-wrap gap-3 mb-4">
                <div><h2 class="text-xl font-bold flex items-center gap-2 text-gray-800"><i class="ri-shield-flash-line text-red-500"></i> مراقب التسرب المالي</h2>
                    <div class="mt-1">${renderRunBar()}</div></div>
                <div class="flex items-center gap-2">
                    <button onclick="window._lk.reload()" ${S.running ? 'disabled' : ''} class="px-3 py-1.5 rounded-lg border border-gray-300 text-gray-600 hover:bg-gray-50 text-sm inline-flex items-center gap-1.5 disabled:opacity-50"><i class="ri-refresh-line"></i> تحديث</button>
                    <button onclick="window._lk.run()" ${S.running ? 'disabled' : ''} class="px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-sm inline-flex items-center gap-1.5 disabled:opacity-50"><i class="ri-play-circle-line"></i> تشغيل الفحص الآن</button>
                </div></div><div id="lkRunPanel">${renderRunPanel()}</div>${body}</div>`;
        if (hadFocus) { const q = $('lkQ'); if (q) { q.focus(); try { q.setSelectionRange(caret, caret); } catch (e) { /* ignore */ } } }
        S.expanded.forEach(id => fillEvidence(id));
        drawCharts();
    }


    // ── Audit / proof: every uploaded row and every revenue row has exactly one verdict ───────────────────
    const AUDIT_SRC = { LAB: 'المعمل', PA: 'الباثولوجي', ELAB: 'معمل الطوارئ', SCAN: 'الأشعة', PHARM: 'الصيدلية (كل الصيدليات)' };
    const VERDICT_AR = { matched: 'مطابق', short: 'قيمة ناقصة', unsubmitted: 'لم يُسجَّل إيراد', excluded: 'مستبعد', allocated: 'له خدمة', unmatched: 'بلا خدمة', not_judged: 'لم يُحكم عليه' };
    const REASON_AUDIT_AR = {
        before_go_live: 'قبل تاريخ التشغيل', status_not_done: 'الحالة غير منتهية', cancelled: 'ملغي', no_patient_link: 'بلا ملف مريض',
        too_recent: 'حديث (لم تنتهِ مهلة التسجيل)', no_test_lines: 'بلا بنود تحاليل', unknown_service_dept: 'قسم خدمة غير معروف', no_date: 'بلا تاريخ',
        zero_value: 'قيمة صفر', net_not_positive: 'صافي اليوم صفر أو سالب', revenue_below_expected: 'الإيراد أقل من المتوقع',
        no_revenue_in_window: 'لا إيراد بنفس تاريخ الخدمة',
        visit_dept_not_direct: 'قسم الزيارة ليس من أقسام المعمل المباشرة (يُحصَّل في قسمه)', revenue_under_another_patient_file: 'الإيراد تحت ملف آخر لنفس الشخص',
        upload_not_covering_date: 'الرفع لا يغطي هذا التاريخ', ir_revenue_not_in_scan_check: 'إيراد أشعة تداخلية (له فحصه الخاص)',
        near_go_live_boundary: 'قرب تاريخ التشغيل',
    };
    async function loadAudit() {
        const a = S.audit; if (a.loading) return;
        a.loading = true; a.err = ''; render();
        try { a.summary = await apiGet('v_leakage_audit_summary?select=*&order=source.asc'); if (a.src) await loadAuditRows(true); }
        catch (e) { a.err = errMsg(e); }
        a.loading = false; render();
    }
    async function loadAuditRows(silent) {
        const a = S.audit; if (!a.src) return;
        if (!silent) { a.loading = true; render(); }
        try {
            a.rows = await pagedGet(`v_leakage_audit?select=id,side,source,src_key,ev_key,patient_id,patient_name,national_id,svc_date,value,verdict,reason,expected_egp,recorded_egp,revenue_ids&side=eq.${a.side}&source=eq.${encodeURIComponent(a.src)}${a.verdict ? `&verdict=eq.${a.verdict}` : ''}&order=svc_date.desc`);
        } catch (e) { a.err = errMsg(e); a.rows = []; }
        try {   // financial category per audit row (file 05); the table still works without it
            const cm = new Map((await pagedGet(`v_leakage_audit_cat?select=audit_id,fin_cat_id,fin_cat_src&side=eq.${a.side}&source=eq.${encodeURIComponent(a.src)}`)).map(c => [c.audit_id, c]));
            (a.rows || []).forEach(r => { const c = cm.get(r.id); r.fin_cat_id = c ? c.fin_cat_id : null; r.fin_cat_src = c ? c.fin_cat_src : null; });
        } catch (e2) { /* category view not installed yet */ }
        if (!silent) { a.loading = false; render(); }
    }
    // Side-by-side proof: the audited row next to the revenue entries it was matched to (v_leakage_proof, file 04)
    const pk = (r) => `${S.audit.side}|${S.audit.src}|${r.src_key}`;
    async function loadProof(r) {
        const a = S.audit, k = pk(r);
        if (a.proof[k]) return;
        a.proof[k] = { loading: true };
        try {
            const enc = encodeURIComponent;
            const rev = await apiGet(`v_leakage_proof?select=*&side=eq.${a.side}&source=eq.${enc(a.src)}&src_key=eq.${enc(r.src_key)}`);
            let svc = [];
            if (a.side === 'revenue' && r.ev_key)
                svc = await apiGet(`v_leakage_audit?select=src_key,svc_date,value,patient_name,verdict&side=eq.service&ev_key=eq.${enc(r.ev_key)}&order=svc_date.asc`);
            a.proof[k] = { rev, svc };
        } catch (e) { a.proof[k] = { err: errMsg(e) }; }
        render();
    }
    function renderProof(r) {
        const p = S.audit.proof[pk(r)];
        if (!p || p.loading) return '<span class="text-xs text-gray-400"><i class="ri-loader-4-line animate-spin"></i> تحميل المقارنة…</span>';
        if (p.err) return `<span class="text-xs text-red-500">تعذّر التحميل (شغّل ملف 04_proof_views.sql): ${esc(p.err)}</span>`;
        const th = (t) => `<th class="px-2 py-0.5 text-right">${t}</th>`;
        const rows = (p.rev || []).filter(x => x.revenue_id != null);
        const left = S.audit.side === 'service'
            ? `<div class="text-gray-600 mb-1">الصف المرفوع: <b>${esc(r.src_key)}</b> · ${esc(String(r.svc_date || '').slice(0, 10))} · ${esc(r.patient_name || '—')} · القيمة ${egp(num(r.value))} · المتوقع ${egp(num(r.expected_egp))}</div>`
            : `<div class="text-gray-600 mb-1">قيد الإيراد: <b>${esc(r.src_key)}</b> · ${esc(String(r.svc_date || '').slice(0, 10))} · ${esc(r.patient_name || '—')} · ${egp(num(r.value))} ج.م</div>`;
        const revTbl = rows.length
            ? `<table class="text-[11px] border border-gray-200 rounded bg-white"><thead class="text-gray-400"><tr>${th('رقم القيد')}${th('التاريخ')}${th('القيمة')}${th('القسم')}${th('نوع الخدمة')}${th('المريض')}${th('الفرق بالأيام')}</tr></thead><tbody>
                ${rows.map(x => `<tr><td class="px-2 py-0.5">${esc(x.revenue_id)}</td><td class="px-2 py-0.5">${esc(String(x.revenue_date || '').slice(0, 10))}</td><td class="px-2 py-0.5">${egp(num(x.revenue_value))}</td>
                    <td class="px-2 py-0.5">${esc(x.revenue_dept || '')}</td><td class="px-2 py-0.5">${esc(x.revenue_service_type || '')}</td>
                    <td class="px-2 py-0.5">${x.same_patient === false ? `<span class="text-red-600">${esc(x.revenue_patient_name || 'مريض آخر')}</span>` : esc(x.revenue_patient_name || '')}</td>
                    <td class="px-2 py-0.5" dir="ltr">${x.days_from_service ?? ''}</td></tr>`).join('')}</tbody></table>`
            : (S.audit.side === 'service' ? '<div class="text-red-600">لا يوجد قيد إيراد مرتبط بهذا الصف.</div>' : '');
        const svcTbl = (p.svc && p.svc.length)
            ? `<div class="mt-2 text-gray-500 mb-1">الخدمات المرفوعة التي خُصِّص لها هذا القيد:</div><table class="text-[11px] border border-gray-200 rounded bg-white"><tbody>
                ${p.svc.map(x => `<tr><td class="px-2 py-0.5 font-mono">${esc(x.src_key)}</td><td class="px-2 py-0.5">${esc(String(x.svc_date || '').slice(0, 10))}</td><td class="px-2 py-0.5">${egp(num(x.value))}</td><td class="px-2 py-0.5">${esc(VERDICT_AR[x.verdict] || x.verdict)}</td></tr>`).join('')}</tbody></table>`
            : (S.audit.side === 'revenue' && r.verdict === 'unmatched' ? '<div class="mt-2 text-rose-600">لا توجد خدمة مرفوعة مقابلة لهذا القيد (راجع تبويب القسم لرؤية المرشَّحات المحتملة لمريض خاطئ).</div>' : '');
        return `<div class="text-xs">${left}${revTbl}${svcTbl}</div>`;
    }

    function exportAudit() {
        const a = S.audit; if (typeof XLSX === 'undefined' || !a.rows) return;
        const data = a.rows.filter(catOk).map(r => ({ 'Financial category': catName(r.fin_cat_id), Source: r.source, Side: r.side, Key: r.src_key, Date: r.svc_date, Patient: r.patient_name || '', 'National ID': r.national_id || '', 'Patient ID': r.patient_id ?? '',
            Value: r.value ?? '', Verdict: VERDICT_AR[r.verdict] || r.verdict, Reason: REASON_AUDIT_AR[r.reason] || r.reason || '', 'Expected EGP': r.expected_egp ?? '', 'Recorded EGP': r.recorded_egp ?? '', 'Revenue ids': Array.isArray(r.revenue_ids) ? r.revenue_ids.join(',') : '' }));
        const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(data), 'Audit');
        XLSX.writeFile(wb, `leakage_audit_${a.src}_${a.side}_${a.verdict || 'all'}_${todayStr()}.xlsx`);
    }
    function renderAudit() {
        const a = S.audit;
        if (a.loading && !a.summary) return '<div class="text-center py-12 text-gray-400"><i class="ri-loader-4-line animate-spin text-2xl"></i></div>';
        if (a.err && !a.summary) return `<div class="p-4 rounded-lg bg-amber-50 border border-amber-100 text-sm text-amber-800">التدقيق يحتاج تشغيل ملف SQL الخاص بالتدقيق (عرض v_leakage_audit_summary) ثم تشغيل فحص جديد.<div class="text-xs mt-1" dir="ltr">${esc(a.err)}</div></div>`;
        const sum = a.summary || [];
        if (!sum.length) return '<div class="text-sm text-gray-500 py-8 text-center">لا توجد بيانات تدقيق بعد — شغّل الفحص الآن.</div>';
        const lnk = (src, side, verdict, n, cls) => n ? `<button class="underline decoration-dotted ${cls || ''}" onclick="window._lk.auditPick('${src}','${side}','${verdict}')">${Number(n).toLocaleString('en-US')}</button>` : '<span class="text-gray-300">0</span>';
        const okAll = sum.every(r => Number(r.not_audited) === 0);
        const head = `<div class="mb-3 p-3 rounded-xl border ${okAll ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-red-50 border-red-200 text-red-800'} text-sm">
            ${okAll ? '✔ كل صف مرفوع في الجداول الأربعة له حكم واحد بالضبط (لا توجد صفوف بلا حكم).' : '✖ توجد صفوف مرفوعة بلا حكم — شغّل فحصًا جديدًا (غالبًا رُفعت بيانات بعد آخر فحص).'}
            <span class="text-xs opacity-80"> · آخر تدقيق: ${esc(fmtDateTime(sum[0].audit_at))} (تشغيل ${esc(sum[0].audit_run_id)})</span>
            <button onclick="window._lk.auditReload()" class="mr-2 text-xs underline">تحديث</button></div>`;
        const svc = `<div class="text-sm font-semibold text-gray-700 mb-1">جهة الخدمات المرفوعة (كل صف مرفوع له حكم واحد)</div>
            <div class="overflow-x-auto border border-gray-100 rounded-xl mb-4"><table class="w-full text-sm"><thead class="bg-gray-50 text-gray-500 text-xs"><tr>
            <th class="px-2 py-2 text-right">المصدر</th><th class="px-2 py-2 text-right">صفوف في الجدول</th><th class="px-2 py-2 text-right">صفوف لها حكم</th><th class="px-2 py-2 text-right">بلا حكم</th>
            <th class="px-2 py-2 text-right">مطابق</th><th class="px-2 py-2 text-right">قيمة ناقصة</th><th class="px-2 py-2 text-right">لم يُسجَّل إيراد</th><th class="px-2 py-2 text-right">مستبعد</th><th class="px-2 py-2 text-right">أسباب الاستبعاد</th></tr></thead><tbody>
            ${sum.map(r => `<tr class="border-t border-gray-100"><td class="px-2 py-2 font-medium">${esc(AUDIT_SRC[r.source] || r.source)}</td><td class="px-2 py-2">${Number(r.source_rows).toLocaleString('en-US')}</td>
                <td class="px-2 py-2">${Number(r.audited_rows).toLocaleString('en-US')}</td><td class="px-2 py-2 font-bold ${Number(r.not_audited) ? 'text-red-600' : 'text-emerald-600'}">${Number(r.not_audited).toLocaleString('en-US')}</td>
                <td class="px-2 py-2">${lnk(r.source, 'service', 'matched', r.matched, 'text-emerald-700')}</td><td class="px-2 py-2">${lnk(r.source, 'service', 'short', r.short, 'text-amber-700')}</td>
                <td class="px-2 py-2">${lnk(r.source, 'service', 'unsubmitted', r.unsubmitted, 'text-red-700')}</td><td class="px-2 py-2">${lnk(r.source, 'service', 'excluded', r.excluded, 'text-gray-600')}</td>
                <td class="px-2 py-2 text-[11px] text-gray-500">${Object.entries(r.excluded_reasons || {}).map(([k, n]) => `${esc(REASON_AUDIT_AR[k] || k)}: <b>${n}</b>`).join(' · ')}</td></tr>`).join('')}</tbody></table></div>`;
        const rev = `<div class="text-sm font-semibold text-gray-700 mb-1">جهة قيود الإيراد (قيود المعمل/الباثولوجي/الأشعة/الدواء منذ تاريخ التشغيل)</div>
            <div class="overflow-x-auto border border-gray-100 rounded-xl mb-4"><table class="w-full text-sm"><thead class="bg-gray-50 text-gray-500 text-xs"><tr>
            <th class="px-2 py-2 text-right">المصدر</th><th class="px-2 py-2 text-right">قيود الإيراد</th><th class="px-2 py-2 text-right">لها خدمة</th><th class="px-2 py-2 text-right">بلا خدمة مقابلة</th><th class="px-2 py-2 text-right">قيمتها (ج.م)</th><th class="px-2 py-2 text-right">لم يُحكم عليها</th></tr></thead><tbody>
            ${sum.filter(r => r.source !== 'PA' || Number(r.rev_rows)).map(r => `<tr class="border-t border-gray-100"><td class="px-2 py-2 font-medium">${esc(AUDIT_SRC[r.source] || r.source)}</td><td class="px-2 py-2">${Number(r.rev_rows).toLocaleString('en-US')}</td>
                <td class="px-2 py-2">${lnk(r.source, 'revenue', 'allocated', r.rev_allocated, 'text-emerald-700')}</td><td class="px-2 py-2">${lnk(r.source, 'revenue', 'unmatched', r.rev_unmatched, 'text-red-700')}</td>
                <td class="px-2 py-2 text-gray-600">${egp(r.rev_unmatched_value)}</td><td class="px-2 py-2">${lnk(r.source, 'revenue', 'not_judged', r.rev_not_judged, 'text-gray-600')}</td></tr>`).join('')}</tbody></table></div>`;
        let detail = '';
        if (a.src) {
            const rows = a.rows ? a.rows.filter(catOk) : a.rows, pageSize = 50, page = a.page || 1;
            const pages = rows ? Math.max(1, Math.ceil(rows.length / pageSize)) : 1;
            const slice = rows ? rows.slice((page - 1) * pageSize, page * pageSize) : [];
            detail = `<div class="flex items-center justify-between flex-wrap gap-2 mb-2"><div class="text-sm font-semibold text-gray-700">${esc(AUDIT_SRC[a.src] || a.src)} · ${a.side === 'service' ? 'خدمات مرفوعة' : 'قيود إيراد'} · ${esc(VERDICT_AR[a.verdict] || a.verdict)} ${rows ? `(${rows.length.toLocaleString('en-US')})` : ''}</div>
                <button onclick="window._lk.auditExport()" class="px-3 py-1.5 rounded-lg border border-emerald-300 text-emerald-700 hover:bg-emerald-50 text-xs"><i class="ri-file-excel-2-line"></i> تصدير</button></div>
                ${!rows ? '<div class="text-center py-8 text-gray-400"><i class="ri-loader-4-line animate-spin text-2xl"></i></div>' : `<div class="overflow-x-auto border border-gray-100 rounded-xl"><table class="w-full text-xs"><thead class="bg-gray-50 text-gray-500"><tr>
                <th class="px-2 py-1.5 text-right">التاريخ</th><th class="px-2 py-1.5 text-right">المريض</th><th class="px-2 py-1.5 text-right">الفئة المالية</th><th class="px-2 py-1.5 text-right">المفتاح</th><th class="px-2 py-1.5 text-right">القيمة</th><th class="px-2 py-1.5 text-right">المتوقع</th><th class="px-2 py-1.5 text-right">المسجَّل</th><th class="px-2 py-1.5 text-right">السبب</th><th class="px-2 py-1.5 text-right">قيود الإيراد المرتبطة</th><th class="px-2 py-1.5"></th></tr></thead><tbody>
                ${slice.map(r => `<tr class="border-t border-gray-100"><td class="px-2 py-1.5 whitespace-nowrap">${esc(String(r.svc_date || '').slice(0, 10))}</td><td class="px-2 py-1.5">${esc(r.patient_name || '—')}<div class="text-[10px] text-gray-400 font-mono">${esc(r.national_id || '')}</div></td>
                    <td class="px-2 py-1.5 whitespace-nowrap">${catCell(r)}</td>
                    <td class="px-2 py-1.5 font-mono text-gray-500">${esc(r.src_key)}</td><td class="px-2 py-1.5">${egp(num(r.value))}</td><td class="px-2 py-1.5">${egp(num(r.expected_egp))}</td><td class="px-2 py-1.5">${egp(num(r.recorded_egp))}</td>
                    <td class="px-2 py-1.5">${esc(REASON_AUDIT_AR[r.reason] || r.reason || '')}</td><td class="px-2 py-1.5 font-mono text-gray-500">${Array.isArray(r.revenue_ids) ? esc(r.revenue_ids.join('، ')) : ''}</td>
                    <td class="px-2 py-1.5"><button onclick="window._lk.auditOpen('${esc(r.src_key)}')" class="text-[11px] px-2 py-0.5 rounded border border-gray-200 text-gray-600 hover:bg-gray-50">${a.open.has(r.src_key) ? 'إخفاء' : 'مقارنة'}</button></td></tr>
                    ${a.open.has(r.src_key) ? `<tr class="bg-gray-50"><td colspan="10" class="px-3 py-2">${renderProof(r)}</td></tr>` : ''}`).join('') || '<tr><td colspan="10" class="text-center text-gray-400 py-6">لا توجد صفوف</td></tr>'}</tbody></table></div>
                ${pages > 1 ? `<div class="flex items-center justify-between mt-2 text-xs text-gray-500"><div>صفحة ${page} من ${pages}</div><div class="flex gap-1"><button ${page <= 1 ? 'disabled' : ''} onclick="window._lk.auditPage(${page - 1})" class="px-3 py-1 rounded border border-gray-200 disabled:opacity-40">السابق</button><button ${page >= pages ? 'disabled' : ''} onclick="window._lk.auditPage(${page + 1})" class="px-3 py-1 rounded border border-gray-200 disabled:opacity-40">التالي</button></div></div>` : ''}`}`;
        }
        return `${head}${svc}${rev}${detail}
            <div class="text-[11px] text-gray-400 mt-2">اضغط أي رقم لرؤية الصفوف نفسها. \"بلا حكم\" يجب أن يكون صفرًا دائمًا؛ وإلا فقد رُفعت بيانات بعد آخر فحص.</div>`;
    }

    // ══════════════════════════════════════════════════════════════════════════════════════════════════
    // CHECKPOINTS + CODE MAPPING  (needs 04_checkpoints_and_mapping.sql)
    //   "نقاط التحقق"  : checklist, period view (department x month), patient view, candidate pairs
    //   "ربط الأكواد"  : every saved code -> patient link (pharmacy, G-Lab, RIS, HIS) with a verdict and a one-click fix
    // The mapping lives in the database (patient_external_ids); nothing here is read from the browser.
    // ══════════════════════════════════════════════════════════════════════════════════════════════════
    S.cp = { loading: false, err: '', checks: null, period: null, dept: null, view: 'checks', pat: null, patLoading: false, pairs: null, pairsLoading: false,
             f: { source: '', month: '', diag: 'TOTALS_CLOSE_ROWS_UNRESOLVED', q: '', rel: 'OTHER_PATIENT' }, openHint: new Set() };
    S.codes = { rows: null, loading: false, err: '', summary: null, log: null, plan: null, planLoading: false, msg: null, busy: false,
                f: { system: 'BCONNECT', verdict: 'WRONG_LINK', q: '', onlyBills: true } };

    const SQL04_HINT = 'شغّل الملف 04_checkpoints_and_mapping.sql في Supabase أولاً.';
    const CP_AR = {
        CP01: ['كل صف مرفوع له حكم واحد', 'صفوف رُفعت بعد آخر فحص لا حكم لها.', 'شغّل الفحص مرة أخرى.'],
        CP02: ['فواتير صيدلية غير مرتبطة بأي مريض', 'فاتورة بلا مريض لا يمكن مطابقتها مع أي إيراد.', 'تبويب المراجعة في رفع البيانات: اربط الأكواد.'],
        CP03: ['أكواد صيدلية مرتبطة بمريض يناقضه ملف الصيدلية', 'الرقم القومي والاسم في ملف الصيدلية مختلفان عن المريض المسجَّل: كل فواتير الكود تُحاسَب على شخص خطأ، فتظهر "بلا إيراد" عنده ويبدو إيراد الشخص الصحيح بلا خدمة.', 'تبويب "ربط الأكواد": راجع ثم طبّق الإصلاح.'],
        CP04: ['اشتباه ملف مريض مكرر', 'ملف الصيدلية يذكر نفس الاسم لكن الرقم القومي في سجل المريض مختلف: ملفان لشخص واحد أو خطأ في الرقم.', 'تبويب "ملفات مكررة" أو صحّح الرقم القومي.'],
        CP05: ['رقم الصيدلية القومي غير موجود في المرضى', 'الشخص موجود في الصيدلية بلا سجل مريض بهذا الرقم.', 'أنشئ المريض (رفع البيانات ← مرضى جدد) ثم أعد الربط.'],
        CP06: ['أسماء الرفع لا تطابق المريض (بلا مرجع صيدلية)', 'دليل بالاسم فقط.', 'ارفع ملف الصرف التفصيلي (مرجع الأكواد) ليحسم الأمر.'],
        CP07: ['نتائج صيدلية مفتوحة على مريض مربوط خطأً', 'هذه النتائج ستختفي أو تنتقل للمريض الصحيح بعد إصلاح CP03 وإعادة الفحص.', 'أصلح CP03 ثم شغّل الفحص.'],
        CP08: ['صرف بلا إيراد بينما يوجد إيراد مماثل لم يُنسب لأحد تحت ملف آخر لنفس الشخص', 'الإيراد أُدخل تحت ملف مريض غير الملف المرتبط بالصرف.', 'افتح قائمة الأزواج وصحّح ربط الكود أو ادمج الملفين.'],
        CP09: ['صرف بلا إيراد بينما يوجد إيراد مماثل لنفس المريض في يوم آخر (خلال 30 يومًا)', 'الإيراد موجود لكن خارج نافذة المطابقة: دفعة مقدمة أو إدخال متأخر أو دورة مفوترة دفعة واحدة.', 'قرّر هل تُوسَّع نافذة match_days_before/after للصيدلية أم يُدخل الإيراد بتاريخ الصرف.'],
        CP10: ['أشهر/مصادر الإجماليات فيها متقاربة (±10%) لكن صفوف غير محلولة', 'الإجماليات متفقة والصفوف لا: مشكلة ربط أو توقيت أو تقسيم وليست تسربًا حقيقيًا.', 'افتح عرض الفترة ثم المريض.'],
        CP11: ['مرضى إجمالي شهرهم متقارب (±5%) لكن صفوف غير محلولة', 'نفس الفكرة على مستوى المريض.', 'افتح عرض المريض.'],
        CP12: ['نتائج مفتوحة لمريض بلا رقم قومي صالح (14 رقمًا)', 'جواز السفر أو الأرقام الناقصة لا يمكن ربطها بالرقم القومي.', 'أكمل الرقم في جدول المرضى.'],
        CP13: ['أكواد صيدلية لها مرجع من ملف الصيدلية (قوة التحقق)', 'الرقم الأول = أكواد لها مرجع، والثاني = أكواد لها فواتير. أقل من 80% يعني أن أغلب الروابط لا يمكن إثباتها.', 'ارفع ملفات الصرف التفصيلية (رفع البيانات ← مرجع الأكواد).'],
        CP14: ['مرضى لديهم أكثر من كود صيدلية', 'طبيعي (تسجيل قديم وجديد) لكنه مصدر أخطاء عند الربط اليدوي.', 'راجعهم في تبويب ربط الأكواد.'],
    };
    const CP_STATUS = { ok: ['سليم', 'bg-emerald-50 border-emerald-200 text-emerald-800', 'ri-checkbox-circle-line'], warn: ['يحتاج مراجعة', 'bg-amber-50 border-amber-200 text-amber-800', 'ri-error-warning-line'],
                        fail: ['خلل', 'bg-red-50 border-red-200 text-red-800', 'ri-close-circle-line'], info: ['معلومة', 'bg-gray-50 border-gray-200 text-gray-700', 'ri-information-line'] };
    const HINT_AR = {
        TOTALS_CLOSE_ROWS_UNRESOLVED: ['الإجماليات متقاربة والصفوف غير محلولة', 'bg-amber-50 text-amber-800 border-amber-200', [
            'ربط كود خاطئ: الصرف على مريض والإيراد على آخر (تبويب ربط الأكواد)',
            'فرق توقيت: الإيراد قبل أو بعد يوم الصرف خارج نافذة المطابقة (CP09)',
            'قيد إيراد واحد يغطي عدة أيام أو عدة فواتير بينما المحرك يخصّص القيد لحدث واحد فقط',
            'إيراد أُدخل تحت قسم مستبعَد من إيراد الدواء (pharm_exclude_dept_ids) أو بنوع خدمة غير دواء',
            'فارق يتجاوز السماح (pharm_abs_tolerance / pharm_pct_tolerance) بسبب خصم أو تقريب']],
        REVENUE_EXCEEDS_UPLOADS: ['الإيراد أعلى من المرفوع', 'bg-sky-50 text-sky-800 border-sky-200', [
            'ملف الصرف ناقص: صيدلية أو أيام لم تُرفع بعد (راجع تغطية الرفع)',
            'إيراد دواء لخدمات خارج الصيدليات الثلاث (مثل أدوية العمليات أو الرعاية) داخل نفس الأقسام',
            'قيود مكررة أو قيود دفعات مقدمة',
            'فواتير بقيمة صفر أو مرتجعات لم تُرفع']],
        UPLOADS_EXCEED_REVENUE: ['المرفوع أعلى من الإيراد', 'bg-red-50 text-red-800 border-red-200', [
            'تسرب حقيقي محتمل — بعد استبعاد أخطاء الربط (CP03) وفروق التوقيت (CP09)',
            'إيراد لم يُدخل بعد (مهلة التسجيل)',
            'قيمة فاتورة الصيدلية تشمل بنودًا لا تُحصَّل (أدوية مجانية أو متبرَّع بها)']],
        REVENUE_ONLY: ['إيراد بلا مرفوع إطلاقًا', 'bg-violet-50 text-violet-800 border-violet-200', ['لا يوجد رفع لهذه الفترة في هذا المصدر — راجع تغطية الرفع']],
        BALANCED: ['متوازن', 'bg-emerald-50 text-emerald-800 border-emerald-200', []],
    };
    const DIAG_AR = { OK: 'سليم', UPLOAD_NO_REVENUE: 'صرف بلا إيراد', REVENUE_NO_UPLOAD: 'إيراد بلا صرف', TOTALS_CLOSE_ROWS_UNRESOLVED: 'الإجماليات متقاربة', REVENUE_HIGHER: 'الإيراد أعلى', REVENUE_LOWER: 'الإيراد أقل' };
    const VERDICT_CODE_AR = {
        OK: ['سليم', 'bg-emerald-50 text-emerald-700 border-emerald-200'], WRONG_LINK: ['ربط خاطئ', 'bg-red-50 text-red-700 border-red-200'],
        DUPLICATE_PATIENT_SUSPECT: ['اشتباه ملف مكرر', 'bg-violet-50 text-violet-700 border-violet-200'], REF_NID_NOT_IN_PATIENTS: ['رقم الصيدلية غير موجود في المرضى', 'bg-pink-50 text-pink-700 border-pink-200'],
        NAME_MISMATCH: ['اسم لا يطابق', 'bg-amber-50 text-amber-700 border-amber-200'], LINKED_TO_INACTIVE: ['ملف غير نشط', 'bg-orange-50 text-orange-700 border-orange-200'],
        LINK_TO_MISSING_PATIENT: ['مريض غير موجود', 'bg-red-50 text-red-700 border-red-200'], NO_EVIDENCE: ['بلا دليل', 'bg-gray-100 text-gray-600 border-gray-200'] };
    const SYS_AR = { BCONNECT: 'الصيدلية (B-Connect)', GLAB: 'المعمل (G-Lab)', RIS: 'الأشعة (RIS — قديم)', HIS: 'الأشعة (HIS الجديد)' };
    const pct = (v) => v == null ? '—' : `${Number(v).toLocaleString('en-US', { maximumFractionDigits: 1 })}%`;
    const enc = encodeURIComponent;

    function sql04Missing(e) {
        const d = e && e.response && e.response.data;
        return (d && (d.code === 'PGRST205' || d.code === '42P01' || d.code === 'PGRST202')) || (e && e.response && e.response.status === 404);
    }
    function xlsxOut(rows, sheet, file) {
        if (typeof XLSX === 'undefined' || !rows || !rows.length) return;
        const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), sheet.slice(0, 31));
        XLSX.writeFile(wb, `${file}_${todayStr()}.xlsx`);
    }

    // ── Checkpoints: loading ─────────────────────────────────────────────────────────────────────────
    async function loadCheck() {
        const c = S.cp; if (c.loading) return;
        c.loading = true; c.err = ''; render();
        try {
            const [checks, period, dept] = await Promise.all([
                apiGet('v_lk_checkpoints?select=*&order=seq.asc'),
                apiGet('v_lk_cp_period?select=*&order=source.asc,month.desc'),
                apiGet('v_lk_cp_dept?select=*&order=source.asc,dept_key.asc,month.desc&limit=500'),
            ]);
            c.checks = checks; c.period = period; c.dept = dept;
        } catch (e) { c.err = sql04Missing(e) ? SQL04_HINT : errMsg(e); }
        // EMR scan health (02_emr_scan_mapping.sql). Optional: a missing view only hides the panel.
        try {
            const [h, st, um] = await Promise.all([
                apiGet('v_emr_map_health?select=*'),
                apiGet('v_emr_scan_status?select=*&order=month.desc&limit=24'),
                apiGet('v_emr_scan_unmapped?select=*&order=n_rows.desc&limit=200'),
            ]);
            c.emr = { health: (h && h[0]) || null, status: st || [], unmapped: um || [] };
        } catch (e) { c.emr = null; }
        c.loading = false; render();
    }
    async function loadPat() {
        const c = S.cp, f = c.f; c.patLoading = true; render();
        try {
            let q = 'v_lk_cp_patient?select=*&order=svc_open_value.desc&limit=300';
            if (f.diag) q += `&diagnosis=eq.${enc(f.diag)}`;
            if (f.source) q += `&source=eq.${enc(f.source)}`;
            if (f.month) q += `&month=eq.${enc(f.month)}`;
            const t = String(f.q || '').trim();
            if (/^\d{14}$/.test(t)) q += `&national_id=eq.${t}`;
            else if (/^\d{1,9}$/.test(t)) q += `&patient_id=eq.${t}`;
            else if (t) q += `&patient_name=ilike.${enc('*' + t + '*')}`;
            c.pat = await apiGet(q);
        } catch (e) { c.err = errMsg(e); c.pat = []; }
        c.patLoading = false; render();
    }
    async function loadPairs() {
        const c = S.cp; c.pairsLoading = true; render();
        try {
            let q = 'v_lk_cp_pairs?select=*&order=svc_value.desc&limit=500';
            if (c.f.rel) q += `&relation=eq.${enc(c.f.rel)}`;
            if (c.f.source) q += `&source=eq.${enc(c.f.source)}`;
            c.pairs = await apiGet(q);
        } catch (e) { c.err = errMsg(e); c.pairs = []; }
        c.pairsLoading = false; render();
    }

    // ── Checkpoints: rendering ───────────────────────────────────────────────────────────────────────
    function cpTotals() {
        const rows = (S.cp.period || []).filter(r => (!S.cp.f.source || r.source === S.cp.f.source) && (!S.cp.f.month || String(r.month).slice(0, 10) === S.cp.f.month));
        const t = rows.reduce((a, r) => { Object.keys(r).forEach(k => { if (/_(rows|value)$/.test(k) && r[k] != null && !isNaN(Number(r[k]))) a[k] = (a[k] || 0) + Number(r[k]); }); return a; }, {});
        t.pct_rows = t.judged_rows ? 100 * t.matched_rows / t.judged_rows : null;
        t.pct_value = t.judged_value ? 100 * t.matched_value / t.judged_value : null;
        t.pct_rev_rows = t.rev_rows ? 100 * t.rev_unm_rows / t.rev_rows : null;
        t.pct_rev_value = t.rev_value ? 100 * t.rev_unm_value / t.rev_value : null;
        return t;
    }
    function cpFilters() {
        const months = [...new Set((S.cp.period || []).map(r => String(r.month).slice(0, 10)))].sort().reverse();
        const sources = [...new Set((S.cp.period || []).map(r => r.source))];
        const opt = (v, l, cur) => `<option value="${esc(v)}" ${cur === v ? 'selected' : ''}>${esc(l)}</option>`;
        return `<select class="border border-gray-200 rounded-lg px-2 py-1.5 text-sm" onchange="window._lk.cpSet('source',this.value)">${opt('', 'كل المصادر', S.cp.f.source)}${sources.map(s => opt(s, AUDIT_SRC[s] || s, S.cp.f.source)).join('')}</select>
            <select class="border border-gray-200 rounded-lg px-2 py-1.5 text-sm" onchange="window._lk.cpSet('month',this.value)">${opt('', 'كل الأشهر', S.cp.f.month)}${months.map(m => opt(m, m.slice(0, 7), S.cp.f.month)).join('')}</select>`;
    }
    /** EMR mapping + scan-worklist health: the three views of 02_emr_scan_mapping.sql. */
    function emrPanel() {
        const e = S.cp.emr; if (!e || !e.health) return '';
        const h = e.health, n = (v) => Number(v || 0).toLocaleString('en-US');
        const tot = e.status.reduce((a, r) => { ['rows_total', 'completed', 'not_performed', 'cancelled', 'emr_unmapped', 'unlinked', 'completed_unlinked'].forEach(k => { a[k] = (a[k] || 0) + Number(r[k] || 0); }); return a; }, {});
        const kpi = (l, v, sub, bad) => `<div class="p-3 rounded-xl border ${bad ? 'border-amber-200 bg-amber-50' : 'border-gray-100 bg-gray-50'}"><div class="text-[11px] text-gray-500">${l}</div><div class="text-xl font-bold text-gray-800">${v}</div><div class="text-[11px] text-gray-400">${sub || ''}</div></div>`;
        const kpis = `<div class="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-3">
            ${kpi('أرقام EMR المسجلة', n(h.emr_codes), `${n(h.patients_with_emr)} مريض · ${n(h.patients_with_several_emr)} لديهم أكثر من رقم`)}
            ${kpi('مرضى نشطون بلا رقم EMR', n(h.active_patients_without_emr), 'لن يصل لهم أي فحص أشعة', Number(h.active_patients_without_emr) > 0)}
            ${kpi('أرقام قومية مكررة', n(h.shared_national_ids), 'تسجيلات مكررة لنفس المريض', Number(h.shared_national_ids) > 0)}
            ${kpi('آخر تحديث للربط', h.last_mapping_update ? String(h.last_mapping_update).slice(0, 10) : '—', 'من ملف المرضى (EMR)')}</div>`;
        const alert = (tot.emr_unmapped || tot.completed_unlinked) ? `<div class="mb-3 p-3 rounded-xl border bg-amber-50 border-amber-200 text-amber-800 text-sm">⚠ ${n(tot.emr_unmapped)} صف أشعة برقم EMR غير مسجل، و${n(tot.completed_unlinked)} فحص <b>تم</b> بلا ربط بمريض — لن تظهر هذه الفحوص كتسرب صحيح. ارفع ملف المرضى (Data ingest ← Patients · EMR numbers) ثم أعد الفحص.</div>` : `<div class="mb-3 p-3 rounded-xl border bg-emerald-50 border-emerald-200 text-emerald-800 text-sm">✔ كل صفوف الأشعة (قائمة العمل) مرتبطة برقم EMR.</div>`;
        const th = (t) => `<th class="px-2 py-2 text-right whitespace-nowrap">${t}</th>`;
        const rows = e.status.map(r => `<tr class="border-t border-gray-100"><td class="px-2 py-1.5">${String(r.month).slice(0, 7)}</td><td class="px-2 py-1.5">${n(r.rows_total)}</td><td class="px-2 py-1.5">${n(r.completed)}</td><td class="px-2 py-1.5">${n(r.not_performed)}</td><td class="px-2 py-1.5">${n(r.cancelled)}</td><td class="px-2 py-1.5 ${Number(r.emr_unmapped) ? 'text-amber-700 font-semibold' : ''}">${n(r.emr_unmapped)}</td><td class="px-2 py-1.5 ${Number(r.completed_unlinked) ? 'text-red-700 font-semibold' : ''}">${n(r.completed_unlinked)}</td></tr>`).join('');
        const um = e.unmapped.slice(0, 15).map(r => `<tr class="border-t border-gray-100"><td class="px-2 py-1.5 font-mono text-xs">${esc(r.emr_code)}</td><td class="px-2 py-1.5">${esc(r.patient_name || '')}</td><td class="px-2 py-1.5">${n(r.n_rows)}</td><td class="px-2 py-1.5">${n(r.n_completed)}</td><td class="px-2 py-1.5">${String(r.last_order || '').slice(0, 10)}</td></tr>`).join('');
        return `<div class="mt-6"><div class="font-semibold text-sm mb-2"><i class="ri-scan-2-line"></i> الأشعة بالـ EMR (قائمة عمل HIS) — سلامة الربط</div>${kpis}${alert}
            <div class="overflow-x-auto"><table class="w-full text-xs"><thead class="bg-gray-50 text-gray-600"><tr>${th('الشهر')}${th('الصفوف')}${th('تم')}${th('لم يُنفَّذ')}${th('ملغي')}${th('EMR غير مسجل')}${th('تم بلا ربط')}</tr></thead><tbody>${rows}</tbody>
                <tfoot><tr class="border-t-2 border-gray-200 font-semibold"><td class="px-2 py-1.5">الإجمالي</td><td class="px-2 py-1.5">${n(tot.rows_total)}</td><td class="px-2 py-1.5">${n(tot.completed)}</td><td class="px-2 py-1.5">${n(tot.not_performed)}</td><td class="px-2 py-1.5">${n(tot.cancelled)}</td><td class="px-2 py-1.5">${n(tot.emr_unmapped)}</td><td class="px-2 py-1.5">${n(tot.completed_unlinked)}</td></tr></tfoot></table></div>
            ${e.unmapped.length ? `<div class="flex items-center justify-between mt-4 mb-1"><div class="text-sm font-semibold">أرقام EMR في الأشعة غير موجودة في الربط (${n(e.unmapped.length)})</div><button onclick="window._lk.emrExport()" class="px-2.5 py-1 rounded-lg bg-white border border-gray-300 text-xs hover:bg-gray-50">تصدير Excel</button></div>
            <div class="overflow-x-auto"><table class="w-full text-xs"><thead class="bg-gray-50 text-gray-600"><tr>${th('EMR')}${th('الاسم')}${th('الصفوف')}${th('تم')}${th('آخر طلب')}</tr></thead><tbody>${um}</tbody></table></div>` : ''}
            <div class="text-[11px] text-gray-400 mt-2">من v_emr_map_health و v_emr_scan_status و v_emr_scan_unmapped (02_emr_scan_mapping.sql).</div></div>`;
    }
    function renderChecklist() {
        const rows = S.cp.checks || [];
        const bad = rows.filter(r => r.status === 'fail').length, warn = rows.filter(r => r.status === 'warn').length;
        const head = `<div class="mb-3 p-3 rounded-xl border ${bad ? 'bg-red-50 border-red-200 text-red-800' : warn ? 'bg-amber-50 border-amber-200 text-amber-800' : 'bg-emerald-50 border-emerald-200 text-emerald-800'} text-sm">
            ${bad ? `✖ ${bad} فحصًا فاشلًا و${warn} يحتاج مراجعة — نتائج المراقب قد لا تعكس التسرب الحقيقي حتى تُعالَج.` : warn ? `⚠ ${warn} فحصًا يحتاج مراجعة.` : '✔ كل نقاط التحقق سليمة.'}</div>`;
        const card = (r) => {
            const t = CP_AR[r.code] || [r.title_en, r.detail, r.fix_hint], st = CP_STATUS[r.status] || CP_STATUS.info;
            const nums = r.code === 'CP13' ? `${Number(r.n).toLocaleString('en-US')} من ${Number(r.egp).toLocaleString('en-US')} كود (${r.egp > 0 ? pct(100 * r.n / r.egp) : '—'})`
                : `${Number(r.n).toLocaleString('en-US')}${Number(r.egp) ? ` · ${egp(Number(r.egp))} ج.م` : ''}`;
            return `<div class="p-3 rounded-xl border ${st[1]} flex flex-col gap-1.5">
                <div class="flex items-start justify-between gap-2"><div class="font-semibold text-sm"><i class="${st[2]}"></i> <span class="font-mono text-xs opacity-70">${esc(r.code)}</span> ${esc(t[0])}</div>
                    <span class="text-[11px] whitespace-nowrap px-2 py-0.5 rounded-full bg-white/70 border border-current">${st[0]}</span></div>
                <div class="text-lg font-bold">${nums}</div>
                <div class="text-xs opacity-90">${esc(t[1])}</div>
                <div class="text-xs"><b>الإجراء:</b> ${esc(t[2])}</div>
                ${r.drill && r.drill !== 'unlinked' ? `<div><button onclick="window._lk.cpDrill('${esc(r.drill)}')" class="mt-1 px-2.5 py-1 rounded-lg bg-white border border-current text-xs hover:bg-white/60">فتح التفاصيل</button></div>` : ''}</div>`;
        };
        return `${head}<div class="grid grid-cols-1 lg:grid-cols-2 gap-3">${rows.map(card).join('')}</div>
            <div class="text-[11px] text-gray-400 mt-2">الحسابات من قاعدة البيانات مباشرة (v_lk_checkpoints) وتتحدث بعد كل تشغيل للفحص أو تعديل ربط.</div>${emrPanel()}`;
    }
    function renderPeriod() {
        const T = cpTotals(), rows = (S.cp.period || []).filter(r => (!S.cp.f.source || r.source === S.cp.f.source) && (!S.cp.f.month || String(r.month).slice(0, 10) === S.cp.f.month));
        const kpi = (l, v, sub) => `<div class="p-3 rounded-xl border border-gray-100 bg-gray-50"><div class="text-[11px] text-gray-500">${l}</div><div class="text-xl font-bold text-gray-800">${v}</div><div class="text-[11px] text-gray-400">${sub || ''}</div></div>`;
        const kpis = `<div class="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-4">
            ${kpi('نسبة المرفوع المطابَق (بالصفوف)', pct(T.pct_rows), `${Number(T.matched_rows || 0).toLocaleString('en-US')} من ${Number(T.judged_rows || 0).toLocaleString('en-US')}`)}
            ${kpi('نسبة المرفوع المطابَق (بالقيمة)', pct(T.pct_value), `${egp(T.matched_value)} من ${egp(T.judged_value)} ج.م`)}
            ${kpi('قيود إيراد بلا صرف مقابل (بالصفوف)', pct(T.pct_rev_rows), `${Number(T.rev_unm_rows || 0).toLocaleString('en-US')} من ${Number(T.rev_rows || 0).toLocaleString('en-US')}`)}
            ${kpi('قيود إيراد بلا صرف مقابل (بالقيمة)', pct(T.pct_rev_value), `${egp(T.rev_unm_value)} من ${egp(T.rev_value)} ج.م`)}</div>`;
        const th = (t) => `<th class="px-2 py-2 text-right whitespace-nowrap">${t}</th>`;
        const body = rows.map(r => {
            const h = HINT_AR[r.hint], key = `${r.source}|${r.month}`, open = S.cp.openHint.has(key);
            return `<tr class="border-t border-gray-100"><td class="px-2 py-2 font-medium">${esc(AUDIT_SRC[r.source] || r.source)}</td><td class="px-2 py-2 whitespace-nowrap">${esc(String(r.month).slice(0, 7))}</td>
                <td class="px-2 py-2">${egp(Number(r.judged_value))}<div class="text-[10px] text-gray-400">${Number(r.judged_rows).toLocaleString('en-US')} صف</div></td>
                <td class="px-2 py-2">${pct(r.pct_rows_matched)} <span class="text-[10px] text-gray-400">/ ${pct(r.pct_value_matched)} قيمة</span></td>
                <td class="px-2 py-2 text-amber-700">${egp(Number(r.short_value))}</td><td class="px-2 py-2 text-red-700">${egp(Number(r.unsub_value))}<div class="text-[10px] text-gray-400">${Number(r.unsub_rows).toLocaleString('en-US')} صف</div></td>
                <td class="px-2 py-2">${egp(Number(r.rev_value))}<div class="text-[10px] text-gray-400">${Number(r.rev_rows).toLocaleString('en-US')} قيد</div></td>
                <td class="px-2 py-2">${pct(r.pct_rev_rows_unmatched)} <span class="text-[10px] text-gray-400">/ ${pct(r.pct_rev_value_unmatched)} قيمة</span></td>
                <td class="px-2 py-2" dir="ltr">${r.rev_to_upload_ratio == null ? '—' : Number(r.rev_to_upload_ratio).toFixed(2)}</td>
                <td class="px-2 py-2">${h ? `<button onclick="window._lk.cpHint('${esc(key)}')" class="${'inline-block px-2 py-0.5 rounded-full border text-[11px] ' + h[1]}">${esc(h[0])}</button>` : ''}</td></tr>
                ${open && h && h[2].length ? `<tr class="bg-gray-50"><td colspan="10" class="px-3 py-2 text-xs text-gray-700"><b>أسباب محتملة:</b><ul class="list-disc mr-5 mt-1">${h[2].map(x => `<li>${esc(x)}</li>`).join('')}</ul>
                    <div class="mt-1 text-gray-500">اضغط على "الإجماليات المتقاربة" في عرض المريض لرؤية من هم، أو افتح قائمة الأزواج.</div></td></tr>` : ''}`;
        }).join('') || '<tr><td colspan="10" class="text-center text-gray-400 py-8">لا توجد بيانات تدقيق — شغّل الفحص أولًا</td></tr>';
        const dept = (S.cp.dept || []).filter(r => (!S.cp.f.source || r.source === S.cp.f.source) && (!S.cp.f.month || String(r.month).slice(0, 10) === S.cp.f.month) && r.dept_key !== 'ALL');
        const deptTbl = dept.length ? `<div class="text-sm font-semibold text-gray-700 mt-5 mb-1">الصيدليات (المرفوع فقط) — كل صيدلية على حدة</div>
            <div class="overflow-x-auto border border-gray-100 rounded-xl"><table class="w-full text-sm"><thead class="bg-gray-50 text-gray-500 text-xs"><tr>${th('الصيدلية')}${th('الشهر')}${th('صفوف')}${th('قيمة المرفوع')}${th('مطابَق %')}${th('غير محلول (قيمة)')}</tr></thead><tbody>
            ${dept.map(r => `<tr class="border-t border-gray-100"><td class="px-2 py-2">${esc(PHARMACY_LABELS[r.dept_key] || r.dept_key)}</td><td class="px-2 py-2">${esc(String(r.month).slice(0, 7))}</td><td class="px-2 py-2">${Number(r.rows_n).toLocaleString('en-US')}</td>
                <td class="px-2 py-2">${egp(Number(r.value))}</td><td class="px-2 py-2">${pct(r.rows_n ? 100 * r.matched_rows / r.rows_n : null)}</td><td class="px-2 py-2 text-red-700">${egp(Number(r.open_value))}</td></tr>`).join('')}</tbody></table></div>` : '';
        return `<div class="flex flex-wrap items-center gap-2 mb-3">${cpFilters()}
                <button onclick="window._lk.cpExportPeriod()" class="px-3 py-1.5 rounded-lg border border-emerald-300 text-emerald-700 hover:bg-emerald-50 text-xs"><i class="ri-file-excel-2-line"></i> تصدير</button></div>
            ${kpis}<div class="overflow-x-auto border border-gray-100 rounded-xl"><table class="w-full text-sm"><thead class="bg-gray-50 text-gray-500 text-xs"><tr>${th('المصدر')}${th('الشهر')}${th('المرفوع (محكوم عليه)')}${th('مطابَق')}${th('قيمة ناقصة')}${th('بلا إيراد')}${th('إيراد الأقسام')}${th('إيراد بلا صرف')}${th('إيراد ÷ مرفوع')}${th('التشخيص')}</tr></thead><tbody>${body}</tbody></table></div>
            <div class="text-[11px] text-gray-400 mt-2">"إيراد ÷ مرفوع" قريب من 1 مع صفوف غير محلولة = مشكلة ربط/توقيت وليست تسربًا. المرفوع المستبعَد (قبل التشغيل، ملغي…) لا يدخل في النسب.</div>${deptTbl}`;
    }
    function renderPatCheck() {
        const c = S.cp, f = c.f, opt = (v, l) => `<option value="${esc(v)}" ${f.diag === v ? 'selected' : ''}>${esc(l)}</option>`;
        const rows = c.pat;
        const th = (t) => `<th class="px-2 py-2 text-right whitespace-nowrap">${t}</th>`;
        return `<div class="flex flex-wrap items-center gap-2 mb-3">${cpFilters()}
            <select class="border border-gray-200 rounded-lg px-2 py-1.5 text-sm" onchange="window._lk.cpSet('diag',this.value)">${opt('', 'كل التشخيصات')}${Object.keys(DIAG_AR).map(k => opt(k, DIAG_AR[k])).join('')}</select>
            <input value="${esc(f.q)}" placeholder="اسم / رقم قومي / رقم مريض" class="border border-gray-200 rounded-lg px-2 py-1.5 text-sm w-52" onchange="window._lk.cpSet('q',this.value)">
            <button onclick="window._lk.cpExportPat()" class="px-3 py-1.5 rounded-lg border border-emerald-300 text-emerald-700 hover:bg-emerald-50 text-xs"><i class="ri-file-excel-2-line"></i> تصدير</button></div>
            ${c.patLoading || !rows ? '<div class="text-center py-10 text-gray-400"><i class="ri-loader-4-line animate-spin text-2xl"></i></div>' : `
            <div class="text-xs text-gray-500 mb-2">${rows.length.toLocaleString('en-US')} صف (أعلى 300 حسب قيمة الصرف غير المحلول)</div>
            <div class="overflow-x-auto border border-gray-100 rounded-xl"><table class="w-full text-sm"><thead class="bg-gray-50 text-gray-500 text-xs"><tr>${th('المريض')}${th('المصدر')}${th('الشهر')}${th('المرفوع')}${th('الإيراد')}${th('الفرق')}${th('صفوف غير محلولة')}${th('إيراد بلا صرف')}${th('التشخيص')}${th('')}</tr></thead><tbody>
            ${rows.map(r => `<tr class="border-t border-gray-100"><td class="px-2 py-2"><div class="font-medium">${esc(r.patient_name || '—')}</div><div class="text-[11px] text-gray-400 font-mono">${esc(r.national_id || '')} · #${esc(r.patient_id ?? '—')}</div></td>
                <td class="px-2 py-2">${esc(AUDIT_SRC[r.source] || r.source)}</td><td class="px-2 py-2">${esc(String(r.month).slice(0, 7))}</td>
                <td class="px-2 py-2">${egp(Number(r.svc_value))}</td><td class="px-2 py-2">${egp(Number(r.rev_value))}</td><td class="px-2 py-2 ${Number(r.diff) < 0 ? 'text-red-700' : 'text-sky-700'}" dir="ltr">${Number(r.diff) > 0 ? '+' : ''}${egp(Number(r.diff))}</td>
                <td class="px-2 py-2">${Number(r.svc_open_rows)} <span class="text-[10px] text-gray-400">(${egp(Number(r.svc_open_value))})</span></td><td class="px-2 py-2">${Number(r.rev_unm_rows)} <span class="text-[10px] text-gray-400">(${egp(Number(r.rev_unm_value))})</span></td>
                <td class="px-2 py-2 text-xs">${esc(DIAG_AR[r.diagnosis] || r.diagnosis)}</td>
                <td class="px-2 py-2"><button onclick="window._lk.codesFor('${esc(r.national_id || r.patient_id || '')}')" class="text-[11px] px-2 py-0.5 rounded border border-gray-200 text-gray-600 hover:bg-gray-50">أكواده</button></td></tr>`).join('') || '<tr><td colspan="10" class="text-center text-gray-400 py-8">لا توجد صفوف</td></tr>'}</tbody></table></div>`}`;
    }
    function renderPairs() {
        const c = S.cp, f = c.f, rows = c.pairs, th = (t) => `<th class="px-2 py-2 text-right whitespace-nowrap">${t}</th>`;
        const opt = (v, l) => `<option value="${esc(v)}" ${f.rel === v ? 'selected' : ''}>${esc(l)}</option>`;
        return `<div class="flex flex-wrap items-center gap-2 mb-3">${cpFilters()}
            <select class="border border-gray-200 rounded-lg px-2 py-1.5 text-sm" onchange="window._lk.cpSet('rel',this.value)">${opt('OTHER_PATIENT', 'إيراد تحت ملف آخر (نفس الرقم القومي أو الاسم)')}${opt('SAME_PATIENT_OTHER_DAY', 'نفس المريض في يوم آخر')}</select>
            <button onclick="window._lk.cpExportPairs()" class="px-3 py-1.5 rounded-lg border border-emerald-300 text-emerald-700 hover:bg-emerald-50 text-xs"><i class="ri-file-excel-2-line"></i> تصدير</button></div>
            <div class="text-xs text-gray-500 mb-2">صرف غير محلول مقابل قيد إيراد غير منسوب لأحد بنفس القيمة (±2% أو 100 ج.م) خلال 30 يومًا. تصادف القيمة وحدها مع شخص غريب لا يُعرض.</div>
            ${c.pairsLoading || !rows ? '<div class="text-center py-10 text-gray-400"><i class="ri-loader-4-line animate-spin text-2xl"></i></div>' : `
            <div class="overflow-x-auto border border-gray-100 rounded-xl"><table class="w-full text-sm"><thead class="bg-gray-50 text-gray-500 text-xs"><tr>${th('الصرف')}${th('تاريخه')}${th('قيمته')}${th('قيد الإيراد')}${th('تاريخه')}${th('قيمته')}${th('الفرق بالأيام')}${th('العلاقة')}</tr></thead><tbody>
            ${rows.map(r => `<tr class="border-t border-gray-100"><td class="px-2 py-2"><div>${esc(r.svc_patient || '—')}</div><div class="text-[10px] text-gray-400 font-mono">${esc(r.svc_nid || '')} · #${esc(r.svc_patient_id ?? '—')}</div></td>
                <td class="px-2 py-2 whitespace-nowrap">${esc(String(r.svc_date).slice(0, 10))}</td><td class="px-2 py-2">${egp(Number(r.svc_value))}</td>
                <td class="px-2 py-2"><div class="${r.relation === 'OTHER_PATIENT' ? 'text-red-700' : ''}">${esc(r.rev_patient || '—')}</div><div class="text-[10px] text-gray-400 font-mono">${esc(r.rev_nid || '')} · #${esc(r.rev_patient_id ?? '—')}</div></td>
                <td class="px-2 py-2 whitespace-nowrap">${esc(String(r.rev_date).slice(0, 10))}</td><td class="px-2 py-2">${egp(Number(r.rev_value))}</td><td class="px-2 py-2" dir="ltr">${Number(r.days_apart) > 0 ? '+' : ''}${r.days_apart}</td>
                <td class="px-2 py-2 text-xs">${r.relation === 'OTHER_PATIENT' ? (r.same_nid_other_file ? 'نفس الرقم القومي، ملف آخر' : `اسم متشابه (${r.name_hits} كلمات)`) : 'نفس المريض، يوم آخر'}</td></tr>`).join('') || '<tr><td colspan="8" class="text-center text-gray-400 py-8">لا توجد أزواج</td></tr>'}</tbody></table></div>`}`;
    }
    function renderCheck() {
        const c = S.cp;
        if (c.loading && !c.checks) return '<div class="text-center py-12 text-gray-400"><i class="ri-loader-4-line animate-spin text-2xl"></i></div>';
        if (c.err && !c.checks) return `<div class="p-4 rounded-lg bg-amber-50 border border-amber-100 text-sm text-amber-800">${esc(c.err)}</div>`;
        const tabs = [['checks', 'قائمة الفحوص'], ['period', 'الفترة (قسم × شهر)'], ['patient', 'على مستوى المريض'], ['pairs', 'أزواج مرشَّحة']];
        const nav = `<div class="flex gap-1 mb-3">${tabs.map(([id, t]) => `<button onclick="window._lk.cpView('${id}')" class="px-3 py-1.5 text-sm rounded-lg border ${c.view === id ? 'bg-gray-800 text-white border-gray-800' : 'border-gray-200 text-gray-600 hover:bg-gray-50'}">${t}</button>`).join('')}</div>`;
        const err = c.err ? `<div class="mb-2 text-xs text-red-600">${esc(c.err)}</div>` : '';
        return `${nav}${err}${{ checks: renderChecklist, period: renderPeriod, patient: renderPatCheck, pairs: renderPairs }[c.view]()}`;
    }

    // ── Code mapping tab ─────────────────────────────────────────────────────────────────────────────
    async function loadCodes(keepMsg) {
        const k = S.codes, f = k.f; k.loading = true; k.err = ''; if (!keepMsg) k.msg = null; render();
        try {
            let q = `v_lk_code_link?select=*&system=eq.${enc(f.system)}&limit=300`;
            if (f.verdict) q += `&verdict=eq.${enc(f.verdict)}`;
            if (f.onlyBills && f.system !== 'HIS') q += '&n_rows=gt.0';
            const t = String(f.q || '').trim();
            if (/^\d{14}$/.test(t)) q += `&or=(patient_nid.eq.${t},ref_nid.eq.${t})`;
            else if (/^\d{1,13}$/.test(t)) q += `&or=(code.eq.${t},patient_id.eq.${t})`;
            else if (t) q += `&or=(patient_name.ilike.${enc('*' + t + '*')},ref_name.ilike.${enc('*' + t + '*')},file_names.ilike.${enc('*' + t + '*')})`;
            q += '&order=value.desc.nullslast,n_rows.desc';
            const [rows, summary, log] = await Promise.all([apiGet(q), apiGet('v_lk_code_link_summary?select=*'), apiGet('v_lk_mapping_log?select=*&order=id.desc&limit=15')]);
            k.rows = rows; k.summary = summary; k.log = log;
        } catch (e) { k.err = sql04Missing(e) ? SQL04_HINT : errMsg(e); k.rows = k.rows || []; }
        k.loading = false; render();
    }
    async function relinkCode(system, code, pid, label) {
        const k = S.codes; if (k.busy) return;
        if (!confirm(`ربط الكود ${code} (${SYS_AR[system] || system}) بالمريض:\n${label}\n\nسيُنقل كل ما تحت هذا الكود. يمكن التراجع من سجل التغييرات.`)) return;
        k.busy = true; render();
        try {
            const r = await rpc('lk_relink_code', { p_system: system, p_code: String(code), p_patient_id: Number(pid), p_reason: 'leakage screen' });
            k.msg = { ok: true, text: r && r.changed === false ? 'الكود مربوط بهذا المريض بالفعل.' : `تم الربط — نُقل ${r.rows_moved} صف. شغّل الفحص لتحديث النتائج.` };
        } catch (e) { k.msg = { ok: false, text: sql04Missing(e) ? SQL04_HINT : errMsg(e) }; }
        k.busy = false; await loadCodes(true);
    }
    async function relinkManual(system, code) {
        const v = (prompt(`الكود ${code}: اكتب الرقم القومي (14 رقمًا) أو رقم المريض (patients.id) للمريض الصحيح:`) || '').trim();
        if (!v) return;
        try {
            const q = /^\d{14}$/.test(v) ? `patients?national_id=eq.${v}&select=id,name,national_id,is_active&order=is_active.desc.nullslast,id.asc&limit=5` : `patients?id=eq.${encodeURIComponent(v)}&select=id,name,national_id,is_active&limit=1`;
            const ps = await apiGet(q);
            if (!ps.length) { S.codes.msg = { ok: false, text: 'لا يوجد مريض بهذا الرقم.' }; return render(); }
            const p = ps[0];
            await relinkCode(system, code, p.id, `${p.name} · ${p.national_id || ''} · #${p.id}${ps.length > 1 ? `\n(يوجد ${ps.length} ملفات بنفس الرقم، اخترنا الأول النشط)` : ''}`);
        } catch (e) { S.codes.msg = { ok: false, text: errMsg(e) }; render(); }
    }
    async function planAll() {
        const k = S.codes; k.planLoading = true; k.msg = null; render();
        try { k.plan = await rpc('lk_apply_reference_fixes', { p_codes: null, p_dry_run: true }, 120000); }
        catch (e) { k.msg = { ok: false, text: sql04Missing(e) ? SQL04_HINT : errMsg(e) }; }
        k.planLoading = false; render();
    }
    async function applyAll() {
        const k = S.codes; if (!k.plan || !k.plan.length || k.busy) return;
        const egpSum = k.plan.reduce((a, r) => a + Number(r.egp || 0), 0);
        if (!confirm(`سيتم تغيير ربط ${k.plan.length.toLocaleString('en-US')} كودًا (قيمة فواتير ${egp(egpSum)} ج.م) إلى المريض المطابق للرقم القومي في ملف الصيدلية.\n\nكل تغيير مسجَّل ويمكن التراجع عنه. متابعة؟`)) return;
        k.busy = true; render();
        try {
            const r = await rpc('lk_apply_reference_fixes', { p_codes: null, p_dry_run: false }, 280000);
            const ok = r.filter(x => x.applied).length, bad = r.filter(x => !x.applied);
            k.msg = { ok: !bad.length, text: `تم تطبيق ${ok.toLocaleString('en-US')} من ${r.length.toLocaleString('en-US')}.${bad.length ? ` فشل ${bad.length}: ${bad.slice(0, 3).map(b => b.code + ' — ' + b.message).join(' | ')}` : ''} شغّل الفحص الآن لتحديث النتائج.` };
            k.plan = null;
        } catch (e) { k.msg = { ok: false, text: errMsg(e) }; }
        k.busy = false; await loadCodes(true);
    }
    async function undoLog(id) {
        if (!confirm(`التراجع عن التغيير رقم ${id}؟`)) return;
        try { await rpc('lk_relink_undo', { p_log_id: Number(id) }); S.codes.msg = { ok: true, text: 'تم التراجع.' }; }
        catch (e) { S.codes.msg = { ok: false, text: errMsg(e) }; }
        await loadCodes(true);
    }
    function renderCodes() {
        const k = S.codes, f = k.f, opt = (v, l, cur) => `<option value="${esc(v)}" ${cur === v ? 'selected' : ''}>${esc(l)}</option>`;
        const sum = (k.summary || []).filter(r => r.system === f.system);
        const chips = sum.length ? `<div class="flex flex-wrap gap-2 mb-3">${sum.map(r => { const v = VERDICT_CODE_AR[r.verdict] || [r.verdict, 'bg-gray-100 text-gray-600 border-gray-200'];
            return `<button onclick="window._lk.codesVerdict('${esc(r.verdict)}')" class="px-2.5 py-1 rounded-lg border text-xs ${v[1]} ${f.verdict === r.verdict ? 'ring-2 ring-gray-400' : ''}">${esc(v[0])}: <b>${Number(r.codes).toLocaleString('en-US')}</b> كود${Number(r.egp) ? ` · ${egp(Number(r.egp))} ج.م` : ''}</button>`; }).join('')}
            <button onclick="window._lk.codesVerdict('')" class="px-2.5 py-1 rounded-lg border border-gray-200 text-xs text-gray-600 ${f.verdict === '' ? 'ring-2 ring-gray-400' : ''}">الكل</button></div>` : '';
        const wrongN = (k.summary || []).filter(r => r.system === 'BCONNECT' && r.verdict === 'WRONG_LINK').reduce((a, r) => a + Number(r.codes), 0);
        const bulk = f.system === 'BCONNECT' && wrongN ? `<div class="mb-3 p-3 rounded-xl border border-red-200 bg-red-50 text-sm text-red-800">
            <div><b>${wrongN.toLocaleString('en-US')}</b> كود صيدلية مرتبط بمريض يناقضه ملف الصيدلية نفسه (رقم قومي واسم مختلفان). الإصلاح الجماعي يربط كل كود بالمريض صاحب الرقم القومي الذي ذكره ملف الصيدلية.</div>
            <div class="mt-2 flex gap-2 flex-wrap"><button onclick="window._lk.codesPlan()" ${k.planLoading || k.busy ? 'disabled' : ''} class="px-3 py-1.5 rounded-lg bg-white border border-red-300 text-red-700 text-xs">معاينة الإصلاح الجماعي (بدون تغيير)</button>
                ${k.plan ? `<button onclick="window._lk.codesApplyAll()" ${k.busy ? 'disabled' : ''} class="px-3 py-1.5 rounded-lg bg-red-600 text-white text-xs">تطبيق على ${k.plan.length.toLocaleString('en-US')} كود</button>
                <button onclick="window._lk.codesPlanExport()" class="px-3 py-1.5 rounded-lg bg-white border border-emerald-300 text-emerald-700 text-xs">تصدير المعاينة</button>` : ''}
                ${k.planLoading ? '<span class="text-xs"><i class="ri-loader-4-line animate-spin"></i> جارٍ الحساب…</span>' : ''}</div></div>` : '';
        const th = (t) => `<th class="px-2 py-2 text-right whitespace-nowrap">${t}</th>`;
        const rows = k.rows;
        const tbl = !rows ? '<div class="text-center py-10 text-gray-400"><i class="ri-loader-4-line animate-spin text-2xl"></i></div>' : `
            <div class="text-xs text-gray-500 mb-2">${rows.length.toLocaleString('en-US')}${rows.length >= 300 ? '+ (أول 300 — ضيّق البحث)' : ''} كود</div>
            <div class="overflow-x-auto border border-gray-100 rounded-xl"><table class="w-full text-sm"><thead class="bg-gray-50 text-gray-500 text-xs"><tr>${th('الكود')}${th('المريض المرتبط به')}${th('صفوف مرفوعة')}${th('الأسماء في الملفات المرفوعة')}${th('ملف الصيدلية (المرجع)')}${th('الحكم')}${th('المقترح')}${th('')}</tr></thead><tbody>
            ${rows.map((r, i) => { const v = VERDICT_CODE_AR[r.verdict] || [r.verdict, 'bg-gray-100 text-gray-600 border-gray-200'];
                const canFix = r.suggested_patient_id && r.suggested_patient_id !== r.patient_id && ['WRONG_LINK', 'DUPLICATE_PATIENT_SUSPECT'].includes(r.verdict);
                return `<tr class="border-t border-gray-100 align-top"><td class="px-2 py-2 font-mono text-xs">${esc(r.code)}</td>
                <td class="px-2 py-2"><div class="font-medium">${esc(r.patient_name || '—')}</div><div class="text-[11px] text-gray-400 font-mono">${esc(r.patient_nid || '')} · #${esc(r.patient_id ?? '—')}${r.is_active === false ? ' · غير نشط' : ''}</div><div class="text-[10px] text-gray-400">${esc(r.method || '')}</div></td>
                <td class="px-2 py-2">${Number(r.n_rows).toLocaleString('en-US')}${r.value != null ? `<div class="text-[10px] text-gray-400">${egp(Number(r.value))} ج.م</div>` : ''}<div class="text-[10px] text-gray-400">${esc(String(r.first_date || '').slice(0, 10))} → ${esc(String(r.last_date || '').slice(0, 10))}</div></td>
                <td class="px-2 py-2 text-xs max-w-[180px]">${esc(r.file_names || '—')}</td>
                <td class="px-2 py-2 text-xs"><div>${esc(r.ref_name || '—')}</div><div class="text-[10px] text-gray-400 font-mono">${esc(r.ref_nid || '')}</div></td>
                <td class="px-2 py-2">${badge(v[0], v[1])}</td>
                <td class="px-2 py-2 text-xs">${r.suggested_patient_id ? `<div>${esc(r.suggested_name || '')}</div><div class="text-[10px] text-gray-400 font-mono">#${esc(r.suggested_patient_id)}</div>` : '<span class="text-gray-300">—</span>'}</td>
                <td class="px-2 py-2 whitespace-nowrap">${canFix ? `<button onclick="window._lk.codesFix(${i})" class="text-[11px] px-2 py-0.5 rounded bg-red-600 text-white">تطبيق المقترح</button>` : ''}
                    ${f.system !== 'HIS' ? `<button onclick="window._lk.codesManual(${i})" class="text-[11px] px-2 py-0.5 rounded border border-gray-200 text-gray-600 hover:bg-gray-50">تغيير…</button>` : ''}</td></tr>`; }).join('') || '<tr><td colspan="8" class="text-center text-gray-400 py-8">لا توجد أكواد بهذه الفلاتر</td></tr>'}</tbody></table></div>`;
        const log = k.log && k.log.length ? `<div class="mt-5 text-sm font-semibold text-gray-700 mb-1">آخر التغييرات</div><div class="overflow-x-auto border border-gray-100 rounded-xl"><table class="w-full text-xs"><thead class="bg-gray-50 text-gray-500"><tr>${th('#')}${th('الوقت')}${th('بواسطة')}${th('النظام')}${th('الكود')}${th('من مريض')}${th('إلى مريض')}${th('صفوف')}${th('')}</tr></thead><tbody>
            ${k.log.map(l => `<tr class="border-t border-gray-100"><td class="px-2 py-1">${l.id}</td><td class="px-2 py-1 whitespace-nowrap">${esc(fmtDateTime(l.at))}</td><td class="px-2 py-1">${esc(l.by_user || '')}</td><td class="px-2 py-1">${esc(l.system)}</td><td class="px-2 py-1 font-mono">${esc(l.code)}</td><td class="px-2 py-1">#${esc(l.old_patient_id ?? '')}</td><td class="px-2 py-1">#${esc(l.new_patient_id ?? '')}</td><td class="px-2 py-1">${l.rows_moved ?? ''}</td>
                <td class="px-2 py-1">${l.undone_at ? '<span class="text-gray-400">تم التراجع</span>' : `<button onclick="window._lk.codesUndo(${l.id})" class="px-2 py-0.5 rounded border border-gray-200 hover:bg-gray-50">تراجع</button>`}</td></tr>`).join('')}</tbody></table></div>` : '';
        return `${k.msg ? `<div class="mb-3 p-2.5 rounded-lg text-sm ${k.msg.ok ? 'bg-emerald-50 border border-emerald-200 text-emerald-800' : 'bg-red-50 border border-red-200 text-red-700'}">${esc(k.msg.text)}</div>` : ''}
            ${k.err ? `<div class="mb-3 p-3 rounded-lg bg-amber-50 border border-amber-100 text-sm text-amber-800">${esc(k.err)}</div>` : ''}
            <div class="text-xs text-gray-500 mb-2">الربط محفوظ في قاعدة البيانات (patient_external_ids) — كل رفع جديد يتبعه. الحكم يقارن الربط بما ذكره ملف الصيدلية نفسه (رقم قومي + اسم) أو بأسماء الملفات المرفوعة.</div>
            <div class="flex flex-wrap items-center gap-2 mb-3">
                <select class="border border-gray-200 rounded-lg px-2 py-1.5 text-sm" onchange="window._lk.codesSet('system',this.value)">${Object.keys(SYS_AR).map(s => opt(s, SYS_AR[s], f.system)).join('')}</select>
                <input value="${esc(f.q)}" placeholder="اسم / رقم قومي / كود / رقم مريض" class="border border-gray-200 rounded-lg px-2 py-1.5 text-sm w-60" onchange="window._lk.codesSet('q',this.value)">
                <label class="text-xs text-gray-600 flex items-center gap-1"><input type="checkbox" ${f.onlyBills ? 'checked' : ''} onchange="window._lk.codesSet('onlyBills',this.checked)"> أكواد عليها صفوف مرفوعة فقط</label>
                <button onclick="window._lk.codesReload()" class="px-3 py-1.5 rounded-lg border border-gray-300 text-gray-600 text-sm"><i class="ri-refresh-line"></i></button>
                <button onclick="window._lk.codesExport()" class="px-3 py-1.5 rounded-lg border border-emerald-300 text-emerald-700 hover:bg-emerald-50 text-xs"><i class="ri-file-excel-2-line"></i> تصدير</button></div>
            ${chips}${bulk}${tbl}${log}`;
    }

    const LK_NEW = {
        cpView: (v) => { S.cp.view = v; render(); if (v === 'patient' && !S.cp.pat) loadPat(); if (v === 'pairs' && !S.cp.pairs) loadPairs(); },
        emrExport: () => xlsxOut(((S.cp.emr && S.cp.emr.unmapped) || []).map(r => ({ 'EMR': r.emr_code, 'الاسم': r.patient_name, 'عدد الصفوف': r.n_rows, 'تم': r.n_completed, 'أول طلب': String(r.first_order || '').slice(0, 10), 'آخر طلب': String(r.last_order || '').slice(0, 10) })), 'EMR unmapped', 'emr_scan_unmapped'),
        cpSet: (k, v) => { S.cp.f[k] = v; if (S.cp.view === 'patient') loadPat(); else if (S.cp.view === 'pairs') loadPairs(); else render(); },
        cpHint: (key) => { S.cp.openHint.has(key) ? S.cp.openHint.delete(key) : S.cp.openHint.add(key); render(); },
        cpDrill: (d) => {
            const [kind, arg] = String(d).split(':');
            if (kind === 'codes' || kind === 'findings') {
                if (kind === 'findings' && arg === 'no_nid') { S.tab = 'list'; S.f.check = 'PHARM'; render(); return; }
                S.tab = 'codes'; S.codes.f.system = 'BCONNECT'; S.codes.f.verdict = kind === 'findings' ? 'WRONG_LINK' : (arg === 'multi' ? '' : arg); S.codes.f.q = ''; render(); loadCodes();
            } else if (kind === 'pairs') { S.cp.view = 'pairs'; S.cp.f.rel = arg; S.cp.pairs = null; render(); loadPairs(); }
            else if (kind === 'period') { S.cp.view = 'period'; render(); }
            else if (kind === 'patient') { S.cp.view = 'patient'; S.cp.f.diag = arg; S.cp.pat = null; render(); loadPat(); }
            else if (kind === 'audit') { S.tab = 'audit'; render(); if (!S.audit.summary) loadAudit(); }
            else if (kind === 'refcoverage') { S.tab = 'codes'; S.codes.f.system = 'BCONNECT'; S.codes.f.verdict = 'NO_EVIDENCE'; render(); loadCodes(); }
        },
        cpExportPeriod: () => xlsxOut((S.cp.period || []).map(r => ({ Source: r.source, Month: String(r.month).slice(0, 7), 'Uploaded rows judged': r.judged_rows, 'Uploaded value judged': r.judged_value, 'Matched rows': r.matched_rows, 'Matched value': r.matched_value, '% rows matched': r.pct_rows_matched, '% value matched': r.pct_value_matched,
            'Short value': r.short_value, 'No-revenue rows': r.unsub_rows, 'No-revenue value': r.unsub_value, 'Excluded rows': r.excl_rows, 'Revenue rows': r.rev_rows, 'Revenue value': r.rev_value, 'Revenue rows with no upload': r.rev_unm_rows, 'Revenue value with no upload': r.rev_unm_value, '% revenue rows unmatched': r.pct_rev_rows_unmatched, '% revenue value unmatched': r.pct_rev_value_unmatched, 'Revenue / upload': r.rev_to_upload_ratio, Hint: r.hint })), 'Period', 'leakage_period_balance'),
        cpExportPat: () => xlsxOut((S.cp.pat || []).map(r => ({ Patient: r.patient_name, 'National ID': r.national_id, 'Patient ID': r.patient_id, Source: r.source, Month: String(r.month).slice(0, 7), Uploaded: r.svc_value, Revenue: r.rev_value, Diff: r.diff, 'Unresolved upload rows': r.svc_open_rows, 'Unresolved upload value': r.svc_open_value, 'Revenue rows with no upload': r.rev_unm_rows, 'Revenue value with no upload': r.rev_unm_value, Diagnosis: DIAG_AR[r.diagnosis] || r.diagnosis })), 'Patients', 'leakage_patient_balance'),
        cpExportPairs: () => xlsxOut((S.cp.pairs || []).map(r => ({ Source: r.source, 'Upload key': r.src_key, 'Upload patient': r.svc_patient, 'Upload NID': r.svc_nid, 'Upload patient id': r.svc_patient_id, 'Upload date': String(r.svc_date).slice(0, 10), 'Upload value': r.svc_value, 'Revenue patient': r.rev_patient, 'Revenue NID': r.rev_nid, 'Revenue patient id': r.rev_patient_id, 'Revenue date': String(r.rev_date).slice(0, 10), 'Revenue value': r.rev_value, 'Days apart': r.days_apart, Relation: r.relation, 'Same NID other file': r.same_nid_other_file ? 'yes' : '' })), 'Pairs', 'leakage_candidate_pairs'),
        codesSet: (k, v) => { S.codes.f[k] = v; if (k === 'system') S.codes.f.verdict = v === 'BCONNECT' ? 'WRONG_LINK' : ''; loadCodes(); },
        codesVerdict: (v) => { S.codes.f.verdict = v; loadCodes(); },
        codesReload: () => loadCodes(),
        codesFor: (q) => { S.tab = 'codes'; S.codes.f = { system: 'BCONNECT', verdict: '', q: String(q), onlyBills: false }; render(); loadCodes(); },
        codesFix: (i) => { const r = (S.codes.rows || [])[i]; if (r) relinkCode(r.system, r.code, r.suggested_patient_id, `${r.suggested_name} · ${r.ref_nid || ''} · #${r.suggested_patient_id}\n(بدلًا من: ${r.patient_name} · #${r.patient_id})`); },
        codesManual: (i) => { const r = (S.codes.rows || [])[i]; if (r) relinkManual(r.system, r.code); },
        codesPlan: () => planAll(), codesApplyAll: () => applyAll(), codesUndo: (id) => undoLog(id),
        codesPlanExport: () => xlsxOut((S.codes.plan || []).map(r => ({ Code: r.code, 'Old patient id': r.old_patient_id, 'Old patient': r.old_name, 'New patient id': r.new_patient_id, 'New patient': r.new_name, 'Pharmacy file name': r.ref_name, Bills: r.bills, EGP: r.egp })), 'Plan', 'code_relink_plan'),
        codesExport: () => xlsxOut((S.codes.rows || []).map(r => ({ System: r.system, Code: r.code, 'Patient id': r.patient_id, Patient: r.patient_name, 'Patient NID': r.patient_nid, 'Active': r.is_active, Rows: r.n_rows, Value: r.value, 'First': r.first_date, 'Last': r.last_date, 'Names in uploaded files': r.file_names, 'Pharmacy file name': r.ref_name, 'Pharmacy file NID': r.ref_nid, Verdict: r.verdict, 'Suggested patient id': r.suggested_patient_id, 'Suggested patient': r.suggested_name, Method: r.method, Note: r.note })), 'Codes', 'code_links'),
    };


    // ── Event handlers (inline onclick uses window._lk) ──────────────────
    let _qTimer = null;
    window._lk = {
        tab: (t) => { S.tab = t; render(); if (t === 'audit' && !S.audit.summary) loadAudit(); if (t === 'check' && !S.cp.checks) loadCheck(); if (t === 'codes' && !S.codes.rows) loadCodes(); },
        auditReload: () => loadAudit(),
        auditPick: (src, side, verdict) => { const a = S.audit; a.src = src; a.side = side; a.verdict = verdict; a.rows = null; a.page = 1; a.open = new Set(); loadAuditRows(); },
        auditPage: (p) => { S.audit.page = p; render(); },
        auditExport: () => exportAudit(),
        auditOpen: (key) => {
            const a = S.audit, r = (a.rows || []).find(x => x.src_key === key);
            if (a.open.has(key)) a.open.delete(key); else { a.open.add(key); if (r) loadProof(r); }
            render();
        },
        reload: () => refresh(),
        catOpen: (o) => { S.catOpen = !!o; },
        catMode: (m) => { S.f.catMode = m; S.page = 1; render(); },
        catToggle: (id, on) => { const s = new Set(S.f.cats); on ? s.add(String(id)) : s.delete(String(id)); S.f.cats = [...s]; S.page = 1; render(); },
        catClear: () => { S.f.cats = []; S.page = 1; render(); },
        run: () => runNow(),
        stopWaiting: () => { if (S.runUi) { S.runUi.cancel = true; runLog('warn', 'طلب إيقاف المتابعة…'); } },
        closeRun: () => { S.runUi = null; render(); },
        setF: (k, v) => { S.f[k] = v; S.page = 1; if (k === 'check') { S.sub = 'disc'; S.side = 'data'; } render(); if (k === 'check' && subActive()) loadMatched(S.f.check); },
        resetF: () => { S.f = { status: 'open', severity: 'hard', check: '', kind: '', q: '', from: '', to: '', minGap: '', catMode: 'include', cats: [], revDept: '' }; S.sub = 'disc'; S.side = 'data'; S.page = 1; render(); },
        filterText: (v) => { S.f.q = v; S.page = 1; clearTimeout(_qTimer); _qTimer = setTimeout(render, 250); },
        pickCheck: (c) => { S.tab = 'list'; S.f.check = S.f.check === c ? '' : c; S.f.status = 'open'; S.f.severity = c === 'ORD' ? 'soft' : 'hard'; S.sub = 'disc'; S.side = 'data'; S.page = 1; render(); if (subActive()) loadMatched(S.f.check); },
        sub: (t) => { S.sub = t; S.page = 1; render(); if (t === 'matched' && subActive()) loadMatched(S.f.check); },
        side: (x) => { S.side = x; S.page = 1; render(); },
        exportMatched: () => {
            if (typeof XLSX === 'undefined') return;
            const data = matchedRows().map(r => ({ Check: r.check_code, Department: r.dept_name || '', 'Event date': r.event_date, Patient: r.patient_name || '', 'National ID': r.national_id || '', 'Patient ID': r.patient_id ?? '', [SVC_COL]: matchedServices(r), 'Financial category': catName(r.fin_cat_id), Summary: r.summary || '', 'Expected EGP': r.expected_egp ?? '', 'Recorded EGP': r.recorded_egp ?? '' }));
            const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(data), 'Matched'); XLSX.writeFile(wb, `leakage_matched_${S.f.check}_${todayStr()}.xlsx`);
        },
        sort: (k) => { S.sort = { key: k, dir: S.sort.key === k && S.sort.dir === 'desc' ? 'asc' : 'desc' }; render(); },
        goPage: (p) => { S.page = p; render(); },
        pageSize: (n) => { S.pageSize = Number(n); S.page = 1; render(); },
        toggleRow: (id) => { S.expanded.has(id) ? S.expanded.delete(id) : S.expanded.add(id); render(); },
        toggleSel: (id, on) => { on ? S.selected.add(id) : S.selected.delete(id); render(); },
        selPage: (on) => {
            const rows = filtered().slice((S.page - 1) * S.pageSize, S.page * S.pageSize).filter(f => f.status === 'open');
            rows.forEach(f => on ? S.selected.add(f.id) : S.selected.delete(f.id)); render();
        },
        selected: () => S.selected,
        dismiss: (ids) => openDismiss(Array.from(ids)),
        undo: (id) => undismiss(id),
        dismissSearch: (v) => { S.dismissQ = v; clearTimeout(_qTimer); _qTimer = setTimeout(render, 250); },
        saveSetting: (k) => saveSetting(k),
        dupThr: (v) => { S.dupThreshold = Number(v); },
        loadDups: () => loadDups(),
        exportView: () => exportRows(filtered(), 'leakage'),
        exportStats: () => {
            if (typeof XLSX === 'undefined') return;
            const data = statsRows().map(r => ({ Department: (CHECKS[r.check] || {}).ar || r.check, Open: r.open, 'By kind': Object.entries(r.byKind).map(([k, n]) => `${(KINDS[k] || {}).ar || k}: ${n}`).join(' | '),
                'Expected EGP': r.expected, 'Recorded EGP': r.recorded, 'Gap EGP': r.gap, 'No price': r.unknown, 'Orders not performed': r.soft, Resolved: r.resolved, Dismissed: r.dismissed }));
            const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(data), 'Stats'); XLSX.writeFile(wb, `leakage_stats_${todayStr()}.xlsx`);
        },
        exportDups: () => {
            if (typeof XLSX === 'undefined' || !S.dups) return;
            const ws = XLSX.utils.json_to_sheet(S.dups.map(r => ({ 'Patient A': r.name_a, 'ID A': r.patient_a, 'National ID A': r.national_id_a, 'Patient B': r.name_b, 'ID B': r.patient_b, 'National ID B': r.national_id_b, 'Reason': r.reason })));
            const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Duplicates'); XLSX.writeFile(wb, `duplicate_patients_${todayStr()}.xlsx`);
        },
    };

    Object.assign(window._lk, LK_NEW);

    // ── Entry point ──────────────────────────────────────────────────────
    window.loadLeakageMonitor = async function () {
        const el = $(SECTION_ID); if (!el) return;
        try { await refresh(); }
        catch (e) { el.innerHTML = `<div class="bg-white rounded-xl shadow p-6 text-red-500" dir="rtl">تعذّر تحميل مراقب التسرب: ${esc(errMsg(e))}</div>`; }
    };

    window.leakageMonitorReady = true;
    console.log('✅ leakage-monitor.js loaded');
})();