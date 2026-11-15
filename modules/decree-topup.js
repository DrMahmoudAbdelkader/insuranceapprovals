/**
 * decree-topup.js  —  تجديد نهاية المدة (top-up) module
 *
 * Standalone, same pattern as decree-status-tracking.js. Reads the view
 * decree_topup_overview + table decree_topup_invoices (migrations 01–04) and calls
 * only the topup_* RPCs. Never writes tables directly.
 *
 * What a user does here, per declined request whose admin letter says
 * "التجديد في نهاية المده":
 *   1. enter cycles received / remaining              -> topup_set_counts
 *   2. (if needed) pick the protocol, or type previous decree numbers / receipt ids by hand
 *   3. wait for the nightly evidence job, or press «طلب الفواتير الآن»
 *   4. open each signed invoice; approve the ones flagged REVIEW  -> topup_approve_invoice
 *   5. press «إنشاء طلب التجديد»  -> creates the retry request through the SAME RPC the
 *      entry module uses (create_decree_request_case_v2) and links it (topup_link_case).
 *      Sending it then goes through the normal إرسال flow; the pipeline attaches the
 *      invoices and refuses to send until the evidence is READY (topup_gate.py + edge gate).
 *
 * Needs: axios, shared getHeaders(), SUPABASE_URL below, edge functions
 *        topup-invoice-url and submit-decree-requests (action: "topup_evidence").
 *
 * v2: lists ONLY requests whose plan has a top-up rule (view filter, migration 05); shows the
 *     request date + admin-letter date; and lists the patient's LATER requests with their live status
 *     and, for admin letters, the response text — same rule/colors as decree-request-entry.js and
 *     smc-submissions.js ("طلبات سابقة لهذا المريض"), but looking FORWARD from this request.
 *
 * v5: automatic DOSE COUNT (migration 11/12, topup_dose_calc.py): the received/remaining boxes are filled by the nightly job and
 *     the dispensing dates behind every dose (plus unbilled orders and review flags) are shown under them; typing a number always wins.
 *
 * v4: THREE kinds of administrative letter, each with its own group of tabs (migration 07, topup_report_fetch.py, topup_gate.py):
 *     TOPUP «التجديد في نهاية المده» (as before; also reads the previous decree number/date out of the letter),
 *     PREV_REPORT «يفاد بقرار اللجنه السابقه» (the previous decree's printed report is fetched and attached automatically),
 *     ID_CARD «نوافي بصورة بطاقة الرقم القومي…» (administrative: replace the card in the patient's documents, then press «تم تصحيح البطاقة»).
 *     A letter classified wrongly can be moved to the right group (topup_set_kind). Needs migration 07.
 *
 * v3: multi-select + bulk actions (lookup / retry invoices / save counts / approve / create renewals / close / wait / dismiss / reopen / set protocol)
 *     on everything ticked in the current view; sorting (protocol / request date / admin-letter date / patient / detected) + filters (date ranges, protocol,
 *     search); candidates already resolved by a later FINAL request are flagged ⚑ with a close button (topup_resolve /
 *     topup_resolve_many); tabs «تم التجديد — متابعة» and «تم الحل» track the linked request's live status
 *     (accepted / rejected / pending) as stamped by the status checker; «فحص قرارات المريض» button runs the SMC lookup
 *     (migration 06 + topup_decree_lookup.py) and shows the patient's decrees: dates, expiry, open/closed, real value left.
 *     Needs migration 06.
 *
 * v10: ONE LETTER PER PATIENT + TREATMENT PLAN («عائلة الخطة»), consistent with the nightly job (topup_family.py, migration 17):
 *       - letters of the same patient whose plan text differs only by the dose count / «(شامل ...)» are ONE family (planFamily());
 *       - only the NEWEST letter is worked; older open ones are «خطاب مكرر» (tab «سبق التعامل معها»), never in a work queue,
 *         never counted in the kind counters, and no new request can be created for them;
 *       - a family already served (a later request of the plan got «قرار نهائي», or another letter of the plan was closed by a decree
 *         issued after this request) shows as served in ALL its letters; a request of the plan still pending blocks a second one;
 *       - decrees read by «فحص قرارات المريض» match the plan by FAMILY too (a 6-dose decree serves a 4-dose letter), so a decree filed
 *         directly on the SMC website closes the entry with the same «قيمة كافية للصرف» rule;
 *       - closed duplicates / family-resolved entries re-open through topup_dedupe_unlock (the nightly job never re-closes them);
 *       - LIGHT LOADING: heavy per-entry data (invoices, dose calc, decrees, history) is loaded only for open / tracked entries,
 *         and for closed / parked ones only when their tab is opened, 100 cards at a time.
 * Wiring: see loader.js notes delivered with this file (module id: decreetopup,
 *         section id: decreeTopupSection, loader fn: loadDecreeTopup).
 */
(function (global) {
    'use strict';

    const MODULE_ID = 'decreetopup';
    const SECTION_ID = 'decreeTopupSection';
    const READY_FLAG = 'decreeTopupReady';
    const TITLE = 'متابعة الخطابات الإداريه';
    const SUPABASE_URL = 'https://rwvxhoubyztyeeyhamrn.supabase.co';
    const FN_URL = `${SUPABASE_URL}/functions/v1`;

    const isFlagged = r => !!r.resolved_by_case_id && !['SUBMITTED', 'DISMISSED', 'RESOLVED'].includes(r.status);
    // ── v10: one letter per patient + treatment plan ─────────────────────────────────────────────────────────────────
    //  MIRROR of topup_family.py. Closed by the nightly job: DISMISSED + DUP_PREFIX (older duplicate) or RESOLVED + FAMILY_OK_PREFIX
    //  (plan already served). Until that job runs the same rules are applied here (computeFamilies) so the page is right immediately.
    const DUP_PREFIX = 'مكرر — خطاب أحدث لنفس المريض والخطة';
    const FAMILY_OK_PREFIX = 'مُغلق تلقائياً — حُلّ بقرار/طلب آخر لنفس الخطة';
    const FAMILY_IGNORE_DOSE_COUNT = true;       // false: 4 and 6 doses are different plans (same switch as TOPUP_FAMILY_IGNORE_DOSE_COUNT)
    // v11: AUTO-CLOSE. The page itself now closes (through the existing topup_dismiss / topup_resolve_many RPCs) every older letter of the
    // same patient + plan family, every plan already served, and every entry whose decree has enough value left — no manual step.
    // The marker text is searched in evidence_message AND notes (whichever column the RPC writes the reason into), and the kind is also
    // remembered in localStorage so the classification survives even if the RPC stores the reason somewhere this page does not read.
    const AUTO_STORE_KEY = 'decreeTopupAutoMarks';
    const AUTO_ON_KEY = 'decreeTopupAutoClose';
    const autoMarks = new Map();
    try { Object.entries(JSON.parse(localStorage.getItem(AUTO_STORE_KEY) || '{}')).forEach(([k, v]) => autoMarks.set(Number(k), v)); } catch (e) { /* ignore */ }
    const saveAutoMarks = () => { try { localStorage.setItem(AUTO_STORE_KEY, JSON.stringify(Object.fromEntries(autoMarks))); } catch (e) { /* ignore */ } };
    let autoOn = true;
    try { autoOn = localStorage.getItem(AUTO_ON_KEY) !== '0'; } catch (e) { /* ignore */ }
    const markText = r => `${String(r.evidence_message || '')} | ${String(r.notes || '')}`;
    const dupClosed = r => ['DISMISSED', 'RESOLVED'].includes(r.status) && (markText(r).includes(DUP_PREFIX) || autoMarks.get(Number(r.id)) === 'DUP');
    const familyClosed = r => r.status === 'RESOLVED' && (markText(r).includes(FAMILY_OK_PREFIX) || autoMarks.get(Number(r.id)) === 'FAMILY');
    function planFamily(text) {
        let t = String(text || '').replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/[۰-۹]/g, d => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d));
        t = t.replace(/\([^)]*شامل[^)]*\)/g, ' ');                                     // «(شامل المتابعه والتحاليل)»
        t = normAr(t);
        if (FAMILY_IGNORE_DOSE_COUNT) {
            t = t.replace(/(?:^|\s)\d+\s*(?:جرع|دور|كورس)[\u0621-\u064A]*/g, ' ');       // «4 جرعات» / «6 دورات»
            t = t.replace(/(?:^|\s)\d+(?=\s|$)/g, ' ');
        }
        t = t.replace(/(?:^|\s)شامل(?:\s.*)?$/, ' ');
        return t.replace(/\s+/g, ' ').trim();
    }
    const famSame = (a, b) => { const x = planFamily(a); return !!x && x === planFamily(b); };
    let famInfo = new Map();           // candidate id -> { role: LEAD | SUPERSEDED | SERVED | INFLIGHT | OLDER, leadId, text, caseId }
    let lockedIds = new Set();         // entries re-opened by hand (decree_topup_dedupe_lock): never grouped
    const famOf = r => famInfo.get(r.id) || null;
    const heavyDone = new Set();       // candidate ids whose invoices / dose calc / decrees / history are in memory
    const isActiveRow = r => ['DETECTED', 'NEEDS_COUNTS', 'READY', 'SUBMITTED'].includes(r.status);
    const PAGE = 100;
    let listLimit = PAGE, heavyBusy = false;
    // ── triage (migration 14, view decree_topup_triage): which letters still NEED a new request ──────────────────────
    //  covered  = no new request needed:  a NEWER letter exists for the same plan (only the newest letter is worked) /
    //             a later request of the same plan got «قرار نهائي» / a later request was already requested and is under review
    //  enough   = a decree of the same plan (open OR closed) whose real value left covers one or more doses (TOPUP / سابق شامل only)
    //  waiting  = a READY_TO_SUBMIT request is linked to the letter: it goes through the top-up logic when it is submitted
    //  Every work-queue tab below shows ONLY what really needs re-requesting.
    let triageByCand = new Map();      // candidate id -> row of decree_topup_triage
    const tri = r => triageByCand.get(r.id) || {};
    const isOpenStatus = r => !['SUBMITTED', 'RESOLVED', 'WAIT_FOR_EXPIRY', 'DISMISSED'].includes(r.status);
    const COVER_AR = { MANUAL_PENDING: 'طلب يدوي معلّق على موقع SMC', SUPERSEDED: 'خطاب أحدث لنفس الخطة', RESOLVED_FINAL: 'قرار لاحق نهائي', UNDER_REVIEW: 'طلب لاحق قيد المراجعة',
        DUPLICATE: 'خطاب مكرر (يوجد أحدث لنفس الخطة)', FAMILY_SERVED: 'الخطة حُلّت بقرار / طلب آخر', FAMILY_INFLIGHT: 'طلب آخر لنفس الخطة قيد المراجعة' };
    const coveredReason = r => {
        if (dupClosed(r)) return 'DUPLICATE';                                    // closed by the nightly job (DISMISSED + marker text)
        if (familyClosed(r)) return 'FAMILY_SERVED';                             // closed by the nightly job (RESOLVED + marker text)
        if (!isOpenStatus(r) || r.topup_case_id) return null;
        const fm = famOf(r);                                                     // v10: one letter per patient + plan family
        if (fm && fm.role === 'SUPERSEDED') return 'DUPLICATE';
        if (fm && fm.role === 'SERVED') return 'FAMILY_SERVED';
        if (fm && fm.role === 'INFLIGHT') return 'FAMILY_INFLIGHT';
        if ((manualByCand.get(r.id) || []).length) return 'MANUAL_PENDING';      // somebody already filed a request by hand: no new request (all kinds)
        const t = tri(r).triage;
        if (t === 'SUPERSEDED' || t === 'RESOLVED_FINAL' || t === 'UNDER_REVIEW') return t;
        return r.resolved_by_case_id ? 'RESOLVED_FINAL' : null;           // the old ⚑ flag keeps working when migration 14 is missing
    };
    // ── v9: «قيمة كافية للصرف» as a GENERAL rule ─────────────────────────────────────────────────────────────────────
    //  Applies to EVERY status (open, linked / waiting to be sent, SUBMITTED = tracking) of BOTH «التجديد في نهاية المدة» and
    //  «القرار السابق شامل». A letter lands in the «قيمة كافية للصرف» tab when the patient has — on the SMC patient page
    //  (read by topup_decree_lookup.py, so decrees filed outside the app count too) — a decree of the SAME plan, issued AFTER the
    //  request that got the letter, still usable (not expired / stopped), whose real value left covers at least ONE dose:
    //      supportive decrees → 500 EGP (SUPPORTIVE_DOSE_VALUE, same constant as topup_resolution.py)
    //      protocol with a fixed limit → decree_topup_protocols.value_cutoff
    //      everything else → the average price of one dose dispensed so far (dose calc / stored invoice average)
    //  Same 1 % tolerance as topup_resolution.py. The DB triage view (migration 14) is kept as an additional source.
    const SUPPORTIVE_DOSE_VALUE = 500;
    const SUFFICIENT_TOL = 0.01;
    // A decree's «الحالة» (مفتوح / مغلق) is deliberately NOT a condition: «المتبقي الحقيقي» already = value left on the site − bills closed while it
    // was closed and not yet registered, so open or closed it is the real value left. Only an EXPIRED («تجاوز المدة») or STOPPED decree is
    // skipped, because nothing can be dispensed on it any more. Set true to count an expired decree's remaining value too.
    const SUFFICIENT_IGNORE_EXPIRY = false;
    const SUPPORTIVE_PLAN_RE = /تدعيم|وقايه العظام|معالجه العظام|زيلودرونيك|زوليدرونيك|zoledron|دينوزوماب|دينوسوماب|denosumab|العلاج المساعد/;
    const AUTO_RESOLVED_PREFIX = 'تم الحل تلقائياً';
    const BASIS_AR = { supportive: 'حد الجرعة للقرارات التدعيمية', fixed: 'حد الصرف الواحد للبروتوكول', avg: 'متوسط سعر الجرعة من الصرف السابق' };
    let priceByCand = new Map();       // candidate id -> row of decree_topup_dose_price (migration 16)
    let protoCutoff = new Map();       // protocol_key -> fixed one-dose limit (decree_topup_protocols.value_cutoff)
    let retriesByCand = new Map();     // candidate id -> rows of decree_topup_retry_cases (migration 16): every request filed for the letter
    const sufCache = new Map();        // cleared after every data load
    const autoResolved = r => r.status === 'RESOLVED' && !dupClosed(r) && !familyClosed(r) && (markText(r).includes(AUTO_RESOLVED_PREFIX) || autoMarks.get(Number(r.id)) === 'ENOUGH');
    const isSupportive = r => SUPPORTIVE_PLAN_RE.test(normAr(r.plan_text)) || /support/i.test(String(r.protocol_key || '')) || /تدعيمي|مساعد/.test(normAr(r.protocol_label_ar));
    function doseCutoff(r) {
        if (isSupportive(r)) return { value: SUPPORTIVE_DOSE_VALUE, basis: 'supportive' };
        const pc = Number(protoCutoff.get(r.protocol_key));
        if (pc > 0) return { value: pc, basis: 'fixed' };
        const t = tri(r);
        const cand = [[(doseByCand.get(r.id) || {}).avg_dose_value, 'avg'], [(priceByCand.get(r.id) || {}).avg_dose_value, 'avg'],
            [t.dose_cutoff, t.cutoff_is_fixed ? 'fixed' : 'avg'], [t.avg_dose_value, 'avg']];
        for (const [v, basis] of cand) if (Number(v) > 0) return { value: Number(v), basis };
        return { value: 0, basis: 'unknown' };
    }
    // a decree counts as «same plan» when the view says so, OR its description is the same plan FAMILY (4 vs 6 doses ...), OR (TOPUP only) it overlaps
    const planMatch = (r, d, incl) => !!(d.match_kind || famSame(r.plan_text, d.description) || (!incl && overlapKind(r, d)));
    function computeSufficiency(r) {
        if (!isTopupLike(kindOf(r))) return null;
        const cut = doseCutoff(r);
        const ds = lookupByCand.get(r.id) || [];
        if (cut.value > 0 && ds.length) {
            const day0 = reqDate(r) ? String(reqDate(r)).slice(0, 10) : '';
            const today = new Date().toISOString().slice(0, 10);
            const incl = kindOf(r) === 'PREV_INCLUSIVE';
            const need = cut.value * (1 - SUFFICIENT_TOL);
            const hits = [];
            for (const d of ds) {
                if (!planMatch(r, d, incl)) continue;      // same plan / plan FAMILY (+ hormonal/Zoladex overlap for TOPUP)
                if (d.flag === 'stopped') continue;
                if (!SUFFICIENT_IGNORE_EXPIRY) {
                    if (d.flag === 'expired') continue;
                    if (d.expiry_date && String(d.expiry_date).slice(0, 10) < today) continue;
                }
                const dd = d.decree_date ? String(d.decree_date).slice(0, 10) : '';
                // TOPUP (renewal at the end of the period): the usable decree is the one issued AFTER the request that got the letter.
                // «القرار السابق شامل»: the decree the letter points at is OLDER than the declined request BY DEFINITION, so there is no
                // date condition - only «same plan», «not expired / stopped» and «enough value left» (open or closed status never matters).
                if (!incl && day0 && (!dd || dd <= day0)) continue;
                const raw = d.real_value_left ?? d.value_left_website;
                if (raw === null || raw === undefined || raw === '') continue;
                const left = Number(raw);
                if (isFinite(left) && left >= need) hits.push({ decree_number: d.decree_number, left, doses: Math.max(1, Math.floor(left / need)), expiry_date: d.expiry_date, decree_date: d.decree_date });
            }
            if (hits.length) return { source: 'LOOKUP', basis: cut.basis, cutoff: cut.value, decrees: hits, doses: hits.reduce((a, h) => a + h.doses, 0) };
        }
        const t = tri(r);
        if (t.triage === 'SUFFICIENT_VALUE') {
            const dec = (Array.isArray(t.sufficient_decrees) ? t.sufficient_decrees : []).map(d => ({ decree_number: d.decree_number, left: d.real_value_left, doses: d.doses, expiry_date: d.expiry_date }));
            return { source: 'VIEW', basis: t.cutoff_is_fixed ? 'fixed' : 'avg', cutoff: t.dose_cutoff ?? t.avg_dose_value, decrees: dec, doses: t.sufficient_doses };
        }
        return null;
    }
    function sufficiency(r) {
        if (sufCache.has(r.id)) return sufCache.get(r.id);
        let out = null;
        try { out = computeSufficiency(r); } catch (e) { console.warn('[decree-topup] sufficiency', e); }
        sufCache.set(r.id, out);
        return out;
    }
    // everything except parked / dismissed / manually closed; an AUTO-closed entry (topup_resolution.py) belongs here too
    const enoughValue = r => {
        if (!isTopupLike(kindOf(r))) return false;
        if (autoResolved(r)) return true;
        if (['DISMISSED', 'WAIT_FOR_EXPIRY', 'RESOLVED'].includes(r.status)) return false;
        if (coveredReason(r)) return false;
        return !!sufficiency(r);
    };
    const waitingReady = r => isOpenStatus(r) && !!r.topup_case_id && r.topup_case_status === 'READY_TO_SUBMIT';
    // the retry request linked to the letter was CANCELLED / CLOSED (a fault was found after sending it): no active request is tracked
    const cancelledRetry = r => !!r.topup_case_id && ['CANCELLED', 'CLOSED'].includes(r.topup_case_status) && !['RESOLVED', 'DISMISSED'].includes(r.status);
    const needsWork = r => isOpenStatus(r) && !cancelledRetry(r) && !coveredReason(r) && !enoughValue(r) && !waitingReady(r);
    const retryAction = r => cancelledRetry(r) && !enoughValue(r);
    const COMMON_TABS = [
        { key: 'recancel', label: '↻ الطلب المرتبط أُلغي — أعد الطلب', test: r => retryAction(r) },
        { key: 'waiting', label: 'طلب جاهز للإرسال (لم يتم ارساله بعد)', test: r => waitingReady(r) && !enoughValue(r) },
        { key: 'submitted', label: 'تم إرسال الطلب — متابعة', test: r => r.status === 'SUBMITTED' && !cancelledRetry(r) && !enoughValue(r) },
        { key: 'resolved', label: 'تم الحل (مغلقة)', test: r => r.status === 'RESOLVED' && !autoResolved(r) && !familyClosed(r) && !dupClosed(r) },
        { key: 'covered', label: 'سبق التعامل معها (لا تحتاج طلباً)', test: r => !!coveredReason(r) },
        { key: 'parked', label: 'مؤجل / مستبعد', test: r => (r.status === 'WAIT_FOR_EXPIRY' || r.status === 'DISMISSED') && !dupClosed(r) },
        { key: 'all', label: 'الكل', test: () => true }
    ];
    const ENOUGH_TAB = { key: 'enough', label: 'قيمة كافية للصرف بعد القرار', test: enoughValue };
    // Invoice-run outcome tabs: after an invoice run an entry moves to "extracted OK" or "problem" (with a one-line hint on the card)
    const EV_OPEN = r => !['SUBMITTED', 'RESOLVED', 'WAIT_FOR_EXPIRY', 'DISMISSED'].includes(r.status);
    const EV_QUEUED = ['PENDING', 'FETCHING', 'REPORT_PENDING'];
    const EV_PROBLEM = ['FAILED', 'NEEDS_REVIEW', 'NO_PREVIOUS_DECREE', 'NEEDS_PROTOCOL'];
    const TOPUP_TABS = [
                { key: 'needs_counts', label: 'بحاجة لعدد الدورات', test: r => r.status === 'NEEDS_COUNTS' && needsWork(r) && kindOf(r) !== 'PREV_INCLUSIVE' },
                { key: 'evidence', label: '⏳ بانتظار / جارٍ طلب الفواتير', test: r => EV_OPEN(r) && needsWork(r) && EV_QUEUED.includes(r.evidence_status) },
                { key: 'ev_err', label: '⚠ تعذّر الاستخراج / يحتاج مراجعة', test: r => EV_OPEN(r) && needsWork(r) && EV_PROBLEM.includes(r.evidence_status) },
                { key: 'ev_ok', label: '✓ تم استخراج الفواتير', test: r => EV_OPEN(r) && needsWork(r) && r.evidence_status === 'READY' },
                { key: 'ready', label: 'جاهز للتجديد', test: r => isReady(r) && needsWork(r) }, ENOUGH_TAB, ...COMMON_TABS];
    // kinds that run the SAME workflow (cycle counts + protocol + signed invoices + report sentence)
    const TOPUP_LIKE = ['TOPUP', 'PREV_INCLUSIVE'];
    const isTopupLike = k => TOPUP_LIKE.includes(k);
    const KINDS = {
        TOPUP: { label: 'التجديد في نهاية المدة', short: 'تجديد', intro: 'طلبات رُفضت بخطاب إداري يتضمن «التجديد في نهاية المده» (للخطط التي لها قاعدة تجديد فقط). أدخل عدد الدورات، راجع الفواتير الموقّعة للقرارات السابقة، ثم أنشئ طلب التجديد.',
            tabs: TOPUP_TABS },
        PREV_INCLUSIVE: { label: 'القرار السابق شامل', short: 'سابق شامل', intro: 'طلبات رُفضت بخطاب إداري يفيد بأن «القرار السابق شامل». يبحث النظام عن أحدث قرار سابق لنفس الخطة ويستخرج فواتيره الموقّعة، ثم تنشئ الطلب من جديد. لا يلزم بروتوكول ولا عدد جرعات ولا تعديل في التقرير الطبي. إن كان على القرار السابق صرف لم تتم فوترته بعد (من وحدة المتابعة المحسّنة) تُضاف تلقائياً صفحة «كشف حساب» بعد الفواتير. يشمل هذا القسم أيضاً الخطابات التي تطلب «قرار اللجنة السابقة».',
            tabs: [
                { key: 'incl_nodec', label: '🔎 بلا قرار سابق لنفس الخطة — قرارك', test: r => EV_OPEN(r) && needsWork(r) && isInclNoPrev(r) },
                ...TOPUP_TABS.filter(t => t.key !== 'needs_counts')
                    .map(t => t.key === 'ev_err' ? { ...t, test: r => t.test(r) && !isInclNoPrev(r) } : t)] },
        ID_CARD: { label: 'بطاقة الرقم القومي', short: 'بطاقة', intro: 'خطابات تطلب صورة بطاقة الرقم القومي واضحة وسارية على الوجهين. امسح البطاقة الجديدة وأضفها من شاشة «ملف المريض» (زر 🗂 في كل بطاقة): عند حفظ صفحة مصنّفة «National ID» بعد تاريخ الخطاب ينتقل الطلب تلقائياً إلى «تم التصحيح — جاهز للطلب» (يُفحص كل 24 ساعة أو فوراً بزر «فحص الآن»)، وإلا يبقى في «بانتظار بطاقة سارية جديدة». عند إنشاء الطلب تُستخدم البطاقة الجديدة تلقائياً لأنها في ملف المريض نفسه.',
            tabs: [
                { key: 'id_open', label: 'بانتظار بطاقة سارية جديدة', test: r => r.status === 'DETECTED' && needsWork(r) },
                { key: 'id_ready', label: 'تم التصحيح — جاهز للطلب', test: r => isReady(r) && needsWork(r) }, ...COMMON_TABS] }
    };
    // «طلب ارفاق القرار السابق» (PREV_REPORT) was merged into «القرار السابق شامل»: any old row shows there.
    const kindOf = r => { const k = (r && r.kind) || 'TOPUP'; return k === 'PREV_REPORT' ? 'PREV_INCLUSIVE' : k; };

    // ─── continuous regimens + "no previous decree" + overlapping hormonal/Zoladex protocols ───────────────
    // Same rules as topup_gate._adjust() / topup_overlap.py / the edge function. Keep the three lists in step.
    const CONTINUOUS_PROTOCOLS = ['hormonal', 'zoladex', 'hormonal_zoladex', 'tamoxifen', 'aromasin', 'tamoxifen_zoladex'];
    const PROTO_COMPONENTS = { hormonal: ['h'], zoladex: ['z'], hormonal_zoladex: ['h', 'z'], tamoxifen: ['h'], aromasin: ['h'], tamoxifen_zoladex: ['h', 'z'] };
    // «القرار السابق شامل» and NO earlier decree of the same plan: the letter points at a DIFFERENT plan's decree -> the operator decides
    const isInclNoPrev = r => kindOf(r) === 'PREV_INCLUSIVE' && isNoPrevious(r);
    // «سابق شامل» whose evidence run FAILED / needs review / is pending although the patient has NO decree of the same plan on SMC (the lookup is done,
    // nobody typed decrees by hand): there is nothing to attach, so a plain request must be possible exactly like the «NO_PREVIOUS_DECREE» case.
    const noSamePlanDecree = r => { const ds = lookupByCand.get(r.id) || []; return r.lookup_status === 'DONE' && (ds.length > 0 || heavyDone.has(r.id)) && !ds.some(d => planMatch(r, d, true)); };
    const canPlain = r => kindOf(r) === 'PREV_INCLUSIVE' && isOpenStatus(r) && !r.topup_case_id && !hasManualInput(r)
        && (isInclNoPrev(r) || (!['READY', 'FETCHING'].includes(r.evidence_status) && noSamePlanDecree(r)));
    const isContinuous = r => CONTINUOUS_PROTOCOLS.includes(String((r && r.protocol_key) || '').toLowerCase());
    const NO_PREVIOUS_PREFIX = 'لا يوجد قرار سابق';
    // ID-card letters: the new card should be added through «ملف المريض», but that is a WARNING, never a wall. Same wording as
    // ID_CARD_WARNING in topup_gate.py / smc-submissions.js. «إنشاء الطلب رغم التنبيه» below creates the request after an OK.
    const ID_CARD_WARNING = 'بطاقة الرقم القومي الجديدة يجب أن تُضاف عبر «ملف المريض». فحص بطاقة الخطابات الإدارية يقرأ سجل الإضافات، '
        + 'والبطاقة التي تُعتمد عبر «إرسال طلبات SMC» فقط لا تُسجَّل فيه فيبقى الخطاب بانتظار البطاقة. '
        + 'إن أنشأت الطلب الآن فسيُرسل بملف المريض كما هو دون ضمان وجود البطاقة الجديدة فيه.';
    const idCardWaiting = r => kindOf(r) === 'ID_CARD' && isOpenStatus(r) && !r.topup_case_id && !r.id_fixed_at && !!r.plan_id;
    const hasManualInput = r => ((r.manual_decree_numbers || []).length > 0) || ((r.manual_receipt_ids || []).length > 0);
    // no earlier decree of the same plan, the patient lookup finished, nobody typed decrees by hand -> the request goes out NORMALLY
    const isNoPrevious = r => r.evidence_status === 'NO_PREVIOUS_DECREE' && r.lookup_status === 'DONE' && !hasManualInput(r)
        && String(r.evidence_message || '').trim().startsWith(NO_PREVIOUS_PREFIX);
    // READY as the DB says, or ready by the two rules above (never for ID_CARD / PREV_REPORT)
    const isReady = r => {
        if (r.status === 'READY') return true;
        if (!isTopupLike(kindOf(r)) || !isOpenStatus(r) || r.topup_case_id) return false;
        if (isNoPrevious(r)) return kindOf(r) !== 'PREV_INCLUSIVE';     // سابق شامل بلا قرار لنفس الخطة: ينتظر قرارك (إغلاق أو إعادة طلب عادي)
        return (isContinuous(r) || kindOf(r) === 'PREV_INCLUSIVE') && r.evidence_status === 'READY';   // سابق شامل: الفواتير وحدها تكفي
    };
    // keyword reading of an SMC decree description (mirror of topup_overlap._keyword_protocol)
    const normAr = t => String(t || '').toLowerCase().replace(/\u0640/g, '').replace(/[\u064B-\u065F]/g, '')
        .replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/[^a-z0-9\u0621-\u064A]+/g, ' ').trim();
    function descProtocol(desc) {
        const k = normAr(desc);
        // supportive plans (bone protection / zoledronic acid ...) only MENTION hormonal therapy to describe the patients: never overlap
        if (!k || /فلفسترانت|فولفسترانت|cdk|كيماوي|كيميائي|كيميايي|تاكسان|انثراسيكلين|عظام|زيلودرونيك|زوليدرونيك|zoledron|دينوسوماب|denosumab|بايفوسفونيت|مساعد|تدعيمي|حمض/.test(k)) return null;
        const z = /زولاديكس|zoladex|جوسيرلين/.test(k), tam = /تاموكس/.test(k), exe = /اكسيميستان|اروماسين/.test(k), h = /^(علاج )?هرموني/.test(k);
        if (z && (h || tam)) return tam ? 'tamoxifen_zoladex' : 'hormonal_zoladex';
        return z ? 'zoladex' : tam ? 'tamoxifen' : exe ? 'aromasin' : h ? 'hormonal' : null;
    }
    // a decree of an OVERLAPPING protocol (not the view's PLAN/PROTOCOL match): hormonal <-> combined <-> Zoladex
    function overlapKind(r, d) {
        if (!d || d.match_kind) return null;
        const mine = PROTO_COMPONENTS[String((r && r.protocol_key) || '').toLowerCase()];
        const p = descProtocol(d.description), theirs = p && PROTO_COMPONENTS[p];
        return (mine && theirs && mine.some(c => theirs.includes(c))) ? 'OVERLAP' : null;
    }
    let activeKind = 'TOPUP';
    const curTabs = () => KINDS[activeKind].tabs;
    const rowsOfKind = () => rows.filter(r => kindOf(r) === activeKind);
    const TRACK_TABS = ['submitted', 'resolved'];
    const TRACK_CHIPS = [['all', 'الكل'], ['pending', 'قيد المتابعة'], ['accepted', 'تم القبول'], ['rejected', 'رُفض']];
    const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
    const toMs = v => { if (!v) return 0; const t = new Date(v).getTime(); return isNaN(t) ? 0 : t; };
    const SORTS = {
        letter_desc: ['تاريخ الخطاب — الأحدث أولاً', (a, b) => toMs(letterDate(b)) - toMs(letterDate(a))],
        letter_asc: ['تاريخ الخطاب — الأقدم أولاً', (a, b) => toMs(letterDate(a)) - toMs(letterDate(b))],
        req_desc: ['تاريخ الطلب — الأحدث أولاً', (a, b) => toMs(reqDate(b)) - toMs(reqDate(a))],
        req_asc: ['تاريخ الطلب — الأقدم أولاً', (a, b) => toMs(reqDate(a)) - toMs(reqDate(b))],
        protocol: ['البروتوكول', (a, b) => String(a.protocol_label_ar || 'ي').localeCompare(String(b.protocol_label_ar || 'ي'), 'ar') || toMs(letterDate(b)) - toMs(letterDate(a))],
        patient: ['اسم المريض', (a, b) => String(a.patient_name || '').localeCompare(String(b.patient_name || ''), 'ar')],
        detected_desc: ['تاريخ الرصد — الأحدث أولاً', (a, b) => toMs(b.detected_at) - toMs(a.detected_at)],
        // v11: every part of an entry can now be sorted on, so a whole group can be ticked and acted on together
        plan: ['الخطة (مجمّعة بحسب عائلة الخطة)', (a, b) => planFamily(a.plan_text).localeCompare(planFamily(b.plan_text), 'ar') || toMs(letterDate(b)) - toMs(letterDate(a))],
        nid: ['الرقم القومي', (a, b) => String(a.national_id || '').localeCompare(String(b.national_id || ''))],
        patient_plan: ['المريض ثم الخطة (لإظهار المكرر متجاوراً)', (a, b) => String(a.patient_name || '').localeCompare(String(b.patient_name || ''), 'ar') || planFamily(a.plan_text).localeCompare(planFamily(b.plan_text), 'ar') || toMs(letterDate(b)) - toMs(letterDate(a))],
        evidence: ['حالة الفواتير / التقرير', (a, b) => String(EVIDENCE_AR[a.evidence_status] || a.evidence_status || 'ي').localeCompare(String(EVIDENCE_AR[b.evidence_status] || b.evidence_status || 'ي'), 'ar')],
        status: ['حالة الإدخال', (a, b) => String(STATUS_AR[a.status] || a.status || '').localeCompare(String(STATUS_AR[b.status] || b.status || ''), 'ar')],
        remaining_asc: ['الجرعات المتبقية — الأقل أولاً', (a, b) => (Number(a.cycles_remaining ?? 1e9)) - (Number(b.cycles_remaining ?? 1e9))],
        remaining_desc: ['الجرعات المتبقية — الأكثر أولاً', (a, b) => (Number(b.cycles_remaining ?? -1)) - (Number(a.cycles_remaining ?? -1))],
        left_desc: ['المتبقي الحقيقي في قرار نفس الخطة — الأكبر أولاً', (a, b) => bestLeft(b) - bestLeft(a)],
        left_asc: ['المتبقي الحقيقي في قرار نفس الخطة — الأصغر أولاً', (a, b) => bestLeft(a) - bestLeft(b)],
        req_no: ['رقم الطلب المرفوض', (a, b) => Number(b.request_number || 0) - Number(a.request_number || 0)],
        file_no: ['رقم ملف المريض', (a, b) => String(a.patient_file_number || '').localeCompare(String(b.patient_file_number || ''), undefined, { numeric: true })],
        linked_status: ['حالة الطلب المرتبط', (a, b) => String(a.topup_case_status || 'ي').localeCompare(String(b.topup_case_status || 'ي'))]
    };
    // highest «المتبقي الحقيقي» among the patient's decrees of the SAME plan (family) — used by the sort and by the «قيمة» filters
    function bestLeft(r) {
        let best = -1e12;
        for (const d of (lookupByCand.get(r.id) || [])) {
            if (!(d.match_kind || famSame(r.plan_text, d.description))) continue;
            const v = Number(d.real_value_left ?? d.value_left_website);
            if (isFinite(v) && v > best) best = v;
        }
        return best;
    }
    const daysSince = v => { const t = toMs(v); return t ? Math.floor((Date.now() - t) / 86400000) : null; };
    const EVIDENCE_AR = {
        PENDING: 'بانتظار الطلب', FETCHING: 'جارٍ الطلب', READY: 'جاهزة', NEEDS_REVIEW: 'تحتاج مراجعة',
        NO_PREVIOUS_DECREE: 'لا يوجد قرار سابق', NEEDS_PROTOCOL: 'يلزم تحديد البروتوكول', FAILED: 'فشل الطلب', REPORT_PENDING: 'بانتظار طلب التقرير'
    };
    const INV_AR = { OK: 'معتمدة', REVIEW: 'تحتاج مراجعة', FAILED: 'فشلت' };

    let rows = [];
    let invoicesByCand = new Map();
    let doseByCand = new Map();        // candidate id -> row of decree_topup_dose_calc (migration 12, computed by topup_dose_calc.py)
    let protocols = [];
    let activeTab = 'needs_counts';   // key inside KINDS[activeKind].tabs
    let followupsByCand = new Map();   // candidate id -> later requests of the same patient
    let letterDateByCase = new Map();  // source case id -> committee date of the admin letter
    let busy = false;
    let sortKey = 'letter_desc';
    let sortKey2 = '';                 // optional secondary sort (v11)
    const selected = new Set();        // candidate ids ticked for a bulk action
    let visibleIds = [];               // ids shown in the current tab/filter view
    let trackFilter = 'all';
    let coverFilter = 'all';          // reason chip inside the «سبق التعامل معها» tab
    const F = { q: '', protocol: '', reqFrom: '', reqTo: '', letFrom: '', letTo: '', plan: '', evidence: '', ageMin: '', ageMax: '', leftMin: '', leftMax: '', linked: '' };
    const FILTER_DEFAULTS = { q: '', protocol: '', reqFrom: '', reqTo: '', letFrom: '', letTo: '', plan: '', evidence: '', ageMin: '', ageMax: '', leftMin: '', leftMax: '', linked: '' };
    let lookupByCand = new Map();      // candidate id -> decrees read from SMC (decree_topup_lookup_view)
    let manualByCand = new Map();      // candidate id -> requests filed BY HAND on the SMC website, still pending (migration 15, topup_live_checks.py)
    let liveByCand = new Map();        // candidate id -> decree_topup_live_state row (last manual-request / ID-card check)
    const manualOf = r => manualByCand.get(r.id) || [];
    const liveOf = r => liveByCand.get(r.id) || {};
    let pollTimer = null, pollUntil = 0, filterTimer = null;
    let lastFullAt = 0, loadChain = null, touched = null;   // LOAD FIX: when the last FULL load happened, serialise loads, ids touched by the last click
    const reqDate = r => r.request_submitted_at || r.request_created_at;
    const letterDate = r => letterDateByCase.get(Number(r.source_case_id)) || r.detected_at;
    const inRange = (v, from, to) => {
        if (!from && !to) return true;
        const t = toMs(v);
        if (!t) return false;
        if (from && t < toMs(from + 'T00:00:00')) return false;
        if (to && t > toMs(to + 'T23:59:59')) return false;
        return true;
    };
    function applyFilters(list) {
        const q = F.q.trim().toLowerCase();
        return list.filter(r =>
            (!q || [r.patient_name, r.national_id, r.request_number, r.plan_text, r.patient_file_number]
                .some(x => String(x ?? '').toLowerCase().includes(q)))
            && (activeKind !== 'TOPUP' || !F.protocol || (F.protocol === '__none' ? !r.protocol_key : r.protocol_key === F.protocol))
            && inRange(reqDate(r), F.reqFrom, F.reqTo)
            && inRange(letterDate(r), F.letFrom, F.letTo)
            && (!F.plan || planFamily(r.plan_text) === F.plan)
            && (!F.evidence || r.evidence_status === F.evidence)
            && (!F.linked || (F.linked === 'yes' ? !!r.topup_case_id : !r.topup_case_id))
            && ageOk(r) && leftOk(r));
    }
    // letter age in days (since the admin-letter date) and the real value left in a same-plan decree
    function ageOk(r) {
        if (F.ageMin === '' && F.ageMax === '') return true;
        const d = daysSince(letterDate(r));
        if (d === null) return false;
        if (F.ageMin !== '' && d < Number(F.ageMin)) return false;
        if (F.ageMax !== '' && d > Number(F.ageMax)) return false;
        return true;
    }
    function leftOk(r) {
        if (F.leftMin === '' && F.leftMax === '') return true;
        const v = bestLeft(r);
        if (v < -1e11) return false;                       // no same-plan decree read yet
        if (F.leftMin !== '' && v < Number(F.leftMin)) return false;
        if (F.leftMax !== '' && v > Number(F.leftMax)) return false;
        return true;
    }
    const sortRows = list => {
        const f1 = SORTS[sortKey][1], f2 = sortKey2 && SORTS[sortKey2] ? SORTS[sortKey2][1] : null;
        return [...list].sort((a, b) => f1(a, b) || (f2 ? f2(a, b) : 0));
    };

    global[READY_FLAG] = true;

    // ─── helpers ─────────────────────────────────────────────────────────
    const getHeaders = () => (global.getHeaders ? global.getHeaders() : {});
    const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    function toast(msg, type = 'info') {
        if (typeof global.showToast === 'function') global.showToast(msg, type);
        else console[type === 'error' ? 'error' : 'log'](msg);
    }
    function errText(e) {
        return e?.response?.data?.message || e?.response?.data?.error || e?.response?.data?.hint || e?.message || 'خطأ غير معروف';
    }
    async function rpc(name, body) {
        const res = await axios.post(`${SUPABASE_URL}/rest/v1/rpc/${name}`, body,
            { headers: { ...getHeaders(), Prefer: 'return=representation' } });
        return Array.isArray(res.data) ? res.data[0] : res.data;
    }
    const section = () => document.getElementById(SECTION_ID);
    const byId = id => rows.find(r => String(r.id) === String(id));
    function hasAccess() {
        if (global.AccessControl) return global.AccessControl.canAccess(MODULE_ID);
        return typeof global.isAppOwner === 'function' && global.isAppOwner();
    }
    function parseList(text) {
        return String(text || '').split(/[\s,،;\n]+/).map(s => s.trim()).filter(Boolean);
    }
    function fmtDate(v) {
        if (!v) return '';
        const d = new Date(v);
        return isNaN(d) ? '' : d.toLocaleDateString('en-GB');
    }

    // Same rules as decree-request-entry.js (dreCaseIsAdminLetter / dreCaseStatusLabel / dreRecentRequestColor)
    function isLetter(o) {
        return o.attempt_status === 'ADMIN_LETTER' || o.case_status === 'ADMIN_LETTER'
            || o.case_status === 'FINAL_DECLINED' || o.smc_status_normalized === 'Admin_Letter';
    }
    function statusLabel(o) {
        const raw = String(o.smc_status_raw || '').trim();
        return raw || String(o.attempt_status || o.case_status || '-');
    }
    function statusColor(o) {
        if (isLetter(o)) return '#be123c';                                              // rose — admin letter
        if (o.case_status === 'FINAL_APPROVED') return '#15803d';                       // green — approved
        if (o.case_status === 'CANCELLED' || o.case_status === 'CLOSED') return '#94a3b8'; // grey — inactive
        return '#0369a1';                                                               // blue — in progress
    }
    function fmtAnyDate(v) {
        if (!v) return '';
        const d = new Date(v);
        return isNaN(d) ? String(v) : d.toLocaleDateString('en-GB');
    }
    const chunks = (arr, n) => { const out = []; for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n)); return out; };

    // ─── data ────────────────────────────────────────────────────────────
    // LOAD FIX (v8): this used to re-download EVERYTHING (~120 requests, ~7 MB) after every single click.
    //   loadData()          -> full load, only when the page opens cold / the user presses «تحديث» / every 3+ min
    //   loadData([ids])     -> reloads ONLY those candidates (~12 tiny requests) and merges them into memory
    // loads are serialised: two loads never run at the same time.
    async function loadData(onlyIds) {
        if (loadChain) { try { await loadChain; } catch (e) { /* previous load failed; ours still runs */ } }
        const p = loadDataInner(onlyIds);
        loadChain = p;
        try { return await p; } finally { sufCache.clear(); try { computeFamilies(); } catch (e) { console.warn('[decree-topup] families', e); } if (loadChain === p) loadChain = null; }
    }
    function dropCand(ids) {
        for (const raw of ids) {
            for (const id of [raw, Number(raw), String(raw)]) {
                invoicesByCand.delete(id); doseByCand.delete(id); triageByCand.delete(id); priceByCand.delete(id); retriesByCand.delete(id);
                lookupByCand.delete(id); manualByCand.delete(id); liveByCand.delete(id); followupsByCand.delete(id); heavyDone.delete(id);
            }
        }
    }
    async function pullIn(table, select, col, ids, order, size) {
        const out = [];
        for (const ch of chunks(ids, size || 150)) {
            const res = await axios.get(
                `${SUPABASE_URL}/rest/v1/${table}?select=${select}&${col}=in.(${ch.join(',')})${order ? '&order=' + order : ''}`, { headers: getHeaders() });
            out.push(...(res.data || []));
        }
        return out;
    }
    // LIGHT LOADING (v10): the two overview views are read in full (one request each), but the HEAVY per-entry data is read only for
    // open / tracked entries. Closed, dismissed and parked entries get it when their tab is opened (ensureHeavy).
    async function loadDataInner(onlyIds) {
        const headers = getHeaders();
        const partial = Array.isArray(onlyIds) && onlyIds.length > 0 && rows.length > 0;
        let scope;
        if (partial) {
            const want = [...new Set(onlyIds.map(Number))];
            const list = want.join(',');
            const [ov, inc] = await Promise.all([
                axios.get(`${SUPABASE_URL}/rest/v1/decree_topup_overview?select=*&id=in.(${list})`, { headers }),
                axios.get(`${SUPABASE_URL}/rest/v1/decree_topup_overview_inclusive?select=*&id=in.(${list})`, { headers }).catch(() => ({ data: [] }))
            ]);
            const fresh = (ov.data || []).filter(r => kindOf(r) !== 'PREV_INCLUSIVE').concat(inc.data || []);
            const gone = new Set(want);
            rows = rows.filter(r => !gone.has(Number(r.id))).concat(fresh).sort((x, y) => Number(y.id) - Number(x.id));
            dropCand(want);
            scope = fresh;
        } else {
            const [ov, pr, inc, lk] = await Promise.all([
                axios.get(`${SUPABASE_URL}/rest/v1/decree_topup_overview?select=*&order=id.desc&limit=1000`, { headers }),
                axios.get(`${SUPABASE_URL}/rest/v1/decree_topup_protocols?select=protocol_key,label_ar,value_cutoff&is_active=eq.true&order=priority.asc`, { headers })
                    .catch(() => axios.get(`${SUPABASE_URL}/rest/v1/decree_topup_protocols?select=protocol_key,label_ar&is_active=eq.true&order=priority.asc`, { headers })),
                axios.get(`${SUPABASE_URL}/rest/v1/decree_topup_overview_inclusive?select=*&order=id.desc&limit=1000`, { headers }).catch(() => ({ data: [] })),
                // entries re-opened by hand are never grouped as duplicates (migration 17); a missing table just means no locks
                axios.get(`${SUPABASE_URL}/rest/v1/decree_topup_dedupe_lock?select=candidate_id&limit=2000`, { headers }).catch(() => ({ data: [] }))
            ]);
            rows = (ov.data || []).filter(r => kindOf(r) !== 'PREV_INCLUSIVE').concat(inc.data || []);
            protocols = pr.data || [];
            protoCutoff = new Map(protocols.filter(p => Number(p.value_cutoff) > 0).map(p => [p.protocol_key, Number(p.value_cutoff)]));
            lockedIds = new Set((lk.data || []).map(x => Number(x.candidate_id)));
            invoicesByCand = new Map(); doseByCand = new Map(); triageByCand = new Map(); priceByCand = new Map(); retriesByCand = new Map();
            lookupByCand = new Map(); manualByCand = new Map(); liveByCand = new Map(); followupsByCand = new Map(); letterDateByCase = new Map();
            heavyDone.clear();
            scope = rows.filter(isActiveRow);
        }
        await loadHeavy(scope);
        if (!partial) lastFullAt = Date.now();
    }
    async function loadHeavy(scope) {
        const ids = scope.map(r => r.id);
        if (!ids.length) return;
        const pull = pullIn;
        for (const inv of await pull('decree_topup_invoices',
            'id,candidate_id,decree_number,receipt_id,status,signed_source,message,page_count,r2_key,doc_kind',
            'candidate_id', ids, 'decree_number.asc,receipt_id.asc')) {
            if (!invoicesByCand.has(inv.candidate_id)) invoicesByCand.set(inv.candidate_id, []);
            invoicesByCand.get(inv.candidate_id).push(inv);
        }
        try { for (const d of await pull('decree_topup_dose_calc', '*', 'candidate_id', ids)) doseByCand.set(d.candidate_id, d); }
        catch (e) { console.warn('[decree-topup] dose calc not loaded (migration 12?)', e); }
        try { for (const d of await pull('decree_topup_dose_price', '*', 'candidate_id', ids)) priceByCand.set(d.candidate_id, d); }
        catch (e) { console.warn('[decree-topup] dose price not loaded (migration 16?)', e); }
        try {
            for (const d of await pull('decree_topup_retry_cases', '*', 'candidate_id', ids, 'attempt_no.asc')) {
                if (!retriesByCand.has(d.candidate_id)) retriesByCand.set(d.candidate_id, []);
                retriesByCand.get(d.candidate_id).push(d);
            }
        } catch (e) { console.warn('[decree-topup] retry history not loaded (migration 16?)', e); }
        try { for (const d of await pull('decree_topup_triage', '*', 'candidate_id', ids)) triageByCand.set(d.candidate_id, d); }
        catch (e) { console.warn('[decree-topup] triage view not loaded (migration 14?)', e); }
        try {
            const lids = scope.filter(r => r.lookup_finished_at || r.lookup_status).map(r => r.id);
            for (const d of await pull('decree_topup_lookup_view', '*', 'candidate_id', lids, 'decree_date.desc.nullslast')) {
                if (!lookupByCand.has(d.candidate_id)) lookupByCand.set(d.candidate_id, []);
                lookupByCand.get(d.candidate_id).push(d);
            }
        } catch (e) { console.warn('[decree-topup] lookup view not loaded (migration 06?)', e); }
        try {
            for (const d of await pull('decree_topup_manual_requests', '*', 'candidate_id', ids, 'request_date.desc.nullslast')) {
                if (!manualByCand.has(d.candidate_id)) manualByCand.set(d.candidate_id, []);
                manualByCand.get(d.candidate_id).push(d);
            }
            for (const d of await pull('decree_topup_live_state', '*', 'candidate_id', ids)) liveByCand.set(d.candidate_id, d);
        } catch (e) { console.warn('[decree-topup] live-check data not loaded (migration 15?)', e); }
        try { await loadHistory(scope); }
        catch (e) { console.warn('[decree-topup] request history not loaded', e); }
        ids.forEach(i => heavyDone.add(i));
    }
    // heavy data of the entries about to be drawn (closed / parked tabs, long lists); true when something was loaded
    async function ensureHeavy(list) {
        const missing = list.filter(r => !heavyDone.has(r.id)).slice(0, PAGE);
        if (!missing.length) return false;
        if (loadChain) { try { await loadChain; } catch (e) { /* ignore */ } }
        const p = (async () => {
            try { await loadHeavy(missing); }
            catch (e) { console.warn('[decree-topup] heavy load failed', e); missing.forEach(r => heavyDone.add(r.id)); }   // never loop on a failing read
        })();
        loadChain = p;
        try { await p; } finally { sufCache.clear(); try { computeFamilies(); } catch (e) { console.warn('[decree-topup] families', e); } if (loadChain === p) loadChain = null; }
        return true;
    }

    // ── v10: families, computed from what is in memory (no request) ─────────────────────────────────────────────────
    const autoDecreeDate = msg => { const m = String(msg || '').match(/بتاريخ\s+(\d{2})\/(\d{2})\/(\d{4})/); return m ? `${m[3]}-${m[2]}-${m[1]}` : ''; };
    const isApprovedCase = o => !!o && (o.case_status === 'FINAL_APPROVED' || o.smc_status_normalized === 'Approved');
    function computeFamilies() {
        const next = new Map();
        const groups = new Map();
        for (const r of rows) {
            if (!isTopupLike(kindOf(r)) || lockedIds.has(Number(r.id)) || r.patient_id == null) continue;
            const f = planFamily(r.plan_text);
            if (!f) continue;
            const k = r.patient_id + '|' + f;
            if (!groups.has(k)) groups.set(k, []);
            groups.get(k).push(r);
        }
        for (const g of groups.values()) {
            if (g.length < 2) continue;                                            // a lone letter has no family to resolve (v11: older SUBMITTED ones are closed too)
            const sorted = [...g].sort((a, b) => toMs(letterDate(b)) - toMs(letterDate(a)) || Number(b.id) - Number(a.id));
            const lead = sorted[0], sibs = sorted.slice(1);
            const fam = planFamily(lead.plan_text);
            const own = new Set(g.map(m => Number(m.source_case_id)));
            let success = null, inflight = null;
            if (heavyDone.has(lead.id)) {                                          // later requests of the lead are in memory
                for (const o of followupsByCand.get(lead.id) || []) {
                    if (own.has(o.case_id) || o.case_id <= Number(lead.source_case_id)) continue;
                    if (planFamily(o.plan_name) !== fam) continue;
                    if (isApprovedCase(o)) { success = success || { text: `الطلب #${o.case_id} لنفس الخطة وصل إلى «قرار نهائي» بعد هذا الطلب` }; continue; }
                    if (isLetter(o) || o.case_status === 'CANCELLED' || o.case_status === 'CLOSED') continue;
                    inflight = inflight || { text: `طلب #${o.case_id} لنفس الخطة ما زال قيد الإرسال/المراجعة`, caseId: o.case_id };
                }
            }
            const leadReq = String(reqDate(lead) || '').slice(0, 10);
            for (const m of sibs) {                                                // what the other letters of the family already went through
                if (familyClosed(m)) { success = success || { text: `الإدخال #${m.id} لنفس الخطة حُلّ بالفعل` }; continue; }
                if (autoResolved(m)) {
                    const dd = autoDecreeDate(m.evidence_message);
                    if (dd && leadReq && dd > leadReq) success = success || { text: `الإدخال #${m.id} لنفس الخطة حُلّ بقرار صدر بتاريخ ${fmtAnyDate(dd)} بعد تاريخ هذا الطلب` };
                    continue;
                }
                if (m.status === 'SUBMITTED' && trackedCaseId(m) && heavyDone.has(m.id)) {
                    const kk = trackOutcome(trackedCase(m), m).k;
                    if (kk === 'accepted') success = success || { text: `الطلب المرتبط بالإدخال #${m.id} قُبل (قرار نهائي)` };
                    else if (kk === 'pending') inflight = inflight || { text: `الطلب #${trackedCaseId(m)} المرتبط بالإدخال #${m.id} قيد المتابعة`, caseId: trackedCaseId(m) };
                } else if (waitingReady(m)) {
                    inflight = inflight || { text: `الطلب #${m.topup_case_id} المرتبط بالإدخال #${m.id} جاهز للإرسال`, caseId: m.topup_case_id };
                }
            }
            for (const m of g) {
                if (!isOpenStatus(m)) {
                    if (m.id !== lead.id && !dupClosed(m) && (isOpenStatus(lead) || m.status === 'SUBMITTED')) next.set(m.id, { role: 'OLDER', leadId: lead.id });    // history / tracked: blocks a duplicate resubmission; a rejected SUBMITTED one is auto-closed (autoSweep)
                    continue;
                }
                if (success) next.set(m.id, { role: 'SERVED', leadId: lead.id, text: success.text });
                else if (m.id !== lead.id) next.set(m.id, { role: 'SUPERSEDED', leadId: lead.id, text: '' });
                else next.set(m.id, inflight ? { role: 'INFLIGHT', leadId: lead.id, text: inflight.text, caseId: inflight.caseId } : { role: 'LEAD', leadId: lead.id, text: '' });
            }
        }
        famInfo = next;
        sufCache.clear();
    }
    // why a NEW request must not be created for this entry (null = free to go)
    function familyBlock(r) {
        const f = famOf(r);
        if (!f) return null;
        if (f.role === 'SUPERSEDED') return `هذا الخطاب مكرر: يوجد خطاب أحدث لنفس الخطة (إدخال #${f.leadId}) هو الذي يُعمل عليه.`;
        if (f.role === 'SERVED') return `الخطة تمت خدمتها بالفعل: ${f.text}.`;
        if (f.role === 'INFLIGHT' && Number(f.caseId) !== Number(r.topup_case_id)) return `${f.text} — لا يُنشأ طلب مكرر.`;
        return null;
    }
    const olderTracked = r => { const f = famOf(r); return !!f && f.role === 'OLDER'; };

    // ── v11: AUTO-SWEEP ───────────────────────────────────────────────────────────────────────────────────────────────
    //  Runs after every load (when «إغلاق تلقائي» is on). It closes, with no click:
    //   1. DUP     older letters of the same patient + plan family when a newer letter exists (open ones, and SUBMITTED ones whose
    //              tracked request came back rejected with an admin letter — i.e. the newer letter IS the answer to it);
    //   2. FAMILY  letters whose plan was already served by a later «قرار نهائي» / a decree issued after the request;
    //   3. ENOUGH  open letters of the patient whose same-plan decree has enough value left for at least one dose.
    //  Re-open is always available; a re-opened entry is remembered (noAuto) and never auto-closed again.
    const NOAUTO_KEY = 'decreeTopupNoAuto';
    const noAuto = new Set();
    try { JSON.parse(localStorage.getItem(NOAUTO_KEY) || '[]').forEach(x => noAuto.add(Number(x))); } catch (e) { /* ignore */ }
    const saveNoAuto = () => { try { localStorage.setItem(NOAUTO_KEY, JSON.stringify([...noAuto])); } catch (e) { /* ignore */ } };
    const releaseAuto = ids => { ids.forEach(i => { noAuto.add(Number(i)); autoMarks.delete(Number(i)); }); saveNoAuto(); saveAutoMarks(); };
    let sweeping = false;
    const sweepTried = new Set();
    function sweepPlan() {
        const dup = [], served = [], enough = [];
        for (const r of rows) {
            const id = Number(r.id);
            if (!isTopupLike(kindOf(r)) || sweepTried.has(id) || noAuto.has(id) || lockedIds.has(id) || !heavyDone.has(r.id)) continue;
            const f = famOf(r);
            const open = isOpenStatus(r) && !r.topup_case_id;
            if (open && f && f.role === 'SUPERSEDED') dup.push(r);
            else if (open && f && f.role === 'SERVED') served.push(r);
            else if (r.status === 'SUBMITTED' && f && f.role === 'OLDER' && trackOutcome(trackedCase(r), r).k === 'rejected') dup.push(r);
            else if (open && !autoResolved(r) && enoughValue(r)) enough.push(r);
        }
        return { dup, served, enough };
    }
    async function poolRun(items, fn, n) {
        let i = 0, ok = 0;
        const errs = [];
        await Promise.all(Array.from({ length: Math.min(n || 5, items.length) }, async () => {
            while (i < items.length) {
                const it = items[i++];
                try { await fn(it); ok++; } catch (e) { errs.push(errText(e)); }
            }
        }));
        return { ok, errs };
    }
    async function autoSweep() {
        if (!autoOn || sweeping || busy) return;
        const { dup, served, enough } = sweepPlan();
        if (!dup.length && !served.length && !enough.length) return;
        sweeping = true;
        const changed = [];
        let nDup = 0, nFam = 0, nEnough = 0;
        const errs = [];
        try {
            [...dup, ...served, ...enough].forEach(r => sweepTried.add(Number(r.id)));
            const a = await poolRun(dup, async r => {
                const why = `${DUP_PREFIX} (إدخال #${(famOf(r) || {}).leadId}) — أُغلق تلقائياً`;
                try { await rpc('topup_dismiss', { p_id: Number(r.id), p_reason: why }); }
                catch (e) { await rpc('topup_resolve', { p_id: Number(r.id), p_note: why }); }      // e.g. a SUBMITTED entry cannot be dismissed
                autoMarks.set(Number(r.id), 'DUP'); changed.push(Number(r.id));
            });
            const b = await poolRun(served, async r => {
                await rpc('topup_resolve', { p_id: Number(r.id), p_note: `${FAMILY_OK_PREFIX}: ${(famOf(r) || {}).text || ''}` });
                autoMarks.set(Number(r.id), 'FAMILY'); changed.push(Number(r.id));
            });
            const c = await poolRun(enough, async r => {
                await rpc('topup_resolve', { p_id: Number(r.id), p_note: `${AUTO_RESOLVED_PREFIX} — ${sufficiencyText(sufficiency(r))}`.slice(0, 900) });
                autoMarks.set(Number(r.id), 'ENOUGH'); changed.push(Number(r.id));
            });
            nDup = a.ok; nFam = b.ok; nEnough = c.ok;
            errs.push(...a.errs, ...b.errs, ...c.errs);
            saveAutoMarks();
        } finally { sweeping = false; }
        if (nDup + nFam + nEnough) toast(`إغلاق تلقائي: ${nDup} خطاب مكرر/أقدم · ${nFam} خطة سبق حلّها · ${nEnough} قيمة كافية للصرف`, 'success');
        if (errs.length) { console.warn('[decree-topup] auto-sweep errors', errs); toast(`تعذّر إغلاق ${errs.length} حالة تلقائياً: ${errs[0]}`, 'error'); }
        if (changed.length) { await refresh(false, changed); }
    }

    // Later requests for the same patient (everything created AFTER the declined request), each with its live
    // SMC status and, for admin letters, the letter text. Built like the entry module: the cases table is the
    // complete list, decree_request_case_export adds status/letter detail, and decree_smc_status_tracking is a
    // best-effort source for plan wording and the letter's committee date. Never blocks the page if one fails.
    const HIST_TTL_MS = 120000;
    let histMemo = null;               // { sig, ts, cases } - the last BIG history load, reused for 2 minutes
    async function loadHistory(scope) {
        scope = scope || rows;
        if (scope === rows) { followupsByCand = new Map(); letterDateByCase = new Map(); }
        const headers = getHeaders();
        const pids = [...new Set(scope.map(r => r.patient_id).filter(v => v != null))];
        if (!pids.length) return;
        const dates = scope.map(r => r.request_created_at || r.request_submitted_at || r.detected_at).filter(Boolean).sort();
        const since = dates.length ? `&created_at=gte.${encodeURIComponent(dates[0])}` : '';

        const cases = new Map();     // case_id -> merged row
        // ── DB-LOAD GUARD (HAR 14 Nov 2026: 30 calls to decree_request_case_export filtered by patient_id took up to 7 s EACH for ~80 rows,
        //    i.e. the view was recomputed in full on every call, and the page froze the database for every user) ─────────────────────────
        //  1) the export view is now read by case_id (the key the view is built on) for ONLY the cases the cheap cases-table query returned,
        //     never by patient_id;
        //  2) each patient chunk uses ITS OWN earliest date instead of the oldest date of the whole page;
        //  3) a big full load is remembered for 2 minutes, so «تحديث» / «مزامنة» do not repeat all of it;
        //  4) circuit breaker: when one export call is slow (> 4 s) or fails, the remaining ones are skipped (status detail is partial) - the
        //     page never keeps hammering a database that is already struggling.
        const big = scope.length > 60;
        const sig = pids.join(',') + '|' + (dates[0] || '');
        if (big && histMemo && histMemo.sig === sig && Date.now() - histMemo.ts < HIST_TTL_MS) {
            histMemo.cases.forEach((v, k) => cases.set(k, v));
        } else {
            const earliest = new Map();                                // patient id -> earliest request date of its entries
            for (const r of scope) {
                const d = r.request_created_at || r.request_submitted_at || r.detected_at; if (r.patient_id == null || !d) continue;
                if (!earliest.has(r.patient_id) || d < earliest.get(r.patient_id)) earliest.set(r.patient_id, d);
            }
            const ordered = [...pids].sort((a, b) => String(earliest.get(a) || '').localeCompare(String(earliest.get(b) || '')));
            for (const ch of chunks(ordered, 40)) {
                const first = ch.map(p => earliest.get(p)).filter(Boolean).sort()[0];
                const sinceCh = first ? `&created_at=gte.${encodeURIComponent(first)}` : '';
                const res = await axios.get(`${SUPABASE_URL}/rest/v1/decree_request_cases?select=id,patient_id,created_at,case_status&patient_id=in.(${ch.join(',')})${sinceCh}&order=created_at.asc&limit=1000`, { headers });
                for (const c of res.data || []) cases.set(Number(c.id), { case_id: Number(c.id), patient_id: c.patient_id, created_at: c.created_at, case_status: c.case_status });
            }
            let slowStop = false;
            try {
                for (const ch of chunks([...cases.keys()], 100)) {
                    if (slowStop) break;
                    const t0 = Date.now();
                    const res = await axios.get(`${SUPABASE_URL}/rest/v1/decree_request_case_export?select=case_id,patient_id,created_at,case_status,attempt_status,smc_status_raw,smc_status_normalized,response_text,reception_display_name,website_request_id&case_id=in.(${ch.join(',')})&order=created_at.desc&limit=1000`, { headers, timeout: 20000 });
                    const seen = new Set();
                    for (const e of res.data || []) {
                        const id = Number(e.case_id);
                        if (seen.has(id)) continue;                       // one row per case (latest first)
                        seen.add(id);
                        cases.set(id, { ...(cases.get(id) || {}), ...e, case_id: id });
                    }
                    if (Date.now() - t0 > 4000) { slowStop = true; console.warn('[decree-topup] export view is slow (' + (Date.now() - t0) + ' ms) - remaining status detail skipped to protect the database'); }
                }
            } catch (e) { console.warn('[decree-topup] decree_request_case_export not available - status detail limited', e); }
            if (big && !slowStop) histMemo = { sig, ts: Date.now(), cases: new Map(cases) };
        }

        // best effort: plan wording for requests without a saved plan + the admin letter's committee date
        const wantTracking = new Set(scope.map(r => Number(r.source_case_id)));
        for (const c of cases.values()) if (!(c.reception_display_name || '').trim()) wantTracking.add(c.case_id);
        const rawPlan = new Map();
        try {
            for (const ch of chunks([...wantTracking], 100)) {
                const res = await axios.get(`${SUPABASE_URL}/rest/v1/decree_smc_status_tracking?select=case_id,treatment_plan_text,admin_letter_committee_date&case_id=in.(${ch.join(',')})`, { headers });
                for (const t of res.data || []) {
                    if (t.treatment_plan_text) rawPlan.set(Number(t.case_id), t.treatment_plan_text);
                    if (t.admin_letter_committee_date) letterDateByCase.set(Number(t.case_id), t.admin_letter_committee_date);
                }
            }
        } catch (e) { console.warn('[decree-topup] decree_smc_status_tracking not available - plan/letter dates limited', e); }

        const all = [...cases.values()];
        for (const r of scope) {
            const from = new Date(r.request_created_at || r.request_submitted_at || r.detected_at || 0).getTime();
            const later = all
                .filter(o => Number(o.patient_id) === Number(r.patient_id)
                    && o.case_id !== Number(r.source_case_id)
                    && o.created_at && new Date(o.created_at).getTime() > from)
                .map(o => ({ ...o, plan_name: (o.reception_display_name || '').trim() || rawPlan.get(o.case_id) || 'بلا خطة' }))
                .sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
            followupsByCand.set(r.id, later);
        }
    }

    async function refresh(manual, onlyIds) {
        try {
            await loadData(manual ? undefined : onlyIds);
            render();
            if (anyLookupActive() && Date.now() > pollUntil) pollUntil = Date.now() + 12 * 60 * 1000;
            schedulePoll();
            setTimeout(() => { autoSweep().catch(e => console.warn('[decree-topup] auto-sweep', e)); }, 400);   // v11: close duplicates / served / enough-value entries with no click
            if (manual) toast('تم تحديث البيانات', 'success');
        } catch (e) {
            const s = section();
            if (s) s.innerHTML = `<div style="padding:16px;border-radius:8px;background:#fef3c7;color:#92400e">
                لم يتم تحميل بيانات التجديد. تأكد من تشغيل ملفات SQL (01–07). ${esc(errText(e))}</div>`;
            console.error('[decree-topup] load failed', e);
        }
    }

    // ─── render ──────────────────────────────────────────────────────────
    function render() {
        const s = section();
        if (!s) return;
        const protoOpts = protocols.map(p => `<option value="${esc(p.protocol_key)}" ${F.protocol === p.protocol_key ? 'selected' : ''}>${esc(p.label_ar)}</option>`).join('');
        const inp = 'border rounded px-2 py-1 text-sm bg-white';
        // plan families present in this group (with how many entries each) -> one click filters every letter of a plan
        const famCount = new Map();
        for (const r of rowsOfKind()) { const f = planFamily(r.plan_text); if (!f) continue; const e = famCount.get(f) || { n: 0, label: r.plan_text }; e.n++; famCount.set(f, e); }
        const planOpts = [...famCount.entries()].sort((a, b) => b[1].n - a[1].n)
            .map(([f, e]) => `<option value="${esc(f)}" ${F.plan === f ? 'selected' : ''}>${esc(String(e.label || f).slice(0, 70))} (${e.n})</option>`).join('');
        const evOpts = Object.entries(EVIDENCE_AR).map(([k, v]) => `<option value="${k}" ${F.evidence === k ? 'selected' : ''}>${esc(v)}</option>`).join('');
        const sortOpts = sel => Object.entries(SORTS).map(([k, v]) => `<option value="${k}" ${k === sel ? 'selected' : ''}>${v[0]}</option>`).join('');
        s.innerHTML = `
        <div dir="rtl" class="p-4 space-y-4">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <h2 class="text-xl font-bold">${TITLE}</h2>
            <div class="flex gap-2 items-center">
              <label class="inline-flex items-center gap-2 px-3 py-2 rounded-lg border bg-white cursor-pointer text-sm" title="يُغلق النظام تلقائياً: الخطابات الأقدم لنفس المريض والخطة، والخطط التي سبق حلّها، والحالات التي تكفي قيمة قرارها. يمكنك إعادة فتح أي حالة وعندها لا تُغلق تلقائياً مرة أخرى.">
                <input type="checkbox" data-act="auto-toggle" ${autoOn ? 'checked' : ''}> إغلاق تلقائي</label>
              <button data-act="refresh" class="px-3 py-2 rounded-lg bg-gray-100 hover:bg-gray-200">تحديث</button>
              <button data-act="sync-id" class="px-3 py-2 rounded-lg bg-amber-100 text-amber-900 hover:bg-amber-200" title="يقرأ سجل «ملف المريض» لأصحاب خطابات البطاقة المفتوحة فقط، ويصحّح تلقائياً من أُضيفت لهم بطاقة بعد تاريخ الخطاب">🔄 مزامنة البطاقات</button>
              <button data-act="fetch-now" class="px-3 py-2 rounded-lg bg-indigo-600 text-white hover:bg-indigo-700" title="يشغّل: فحص قرارات المريض ← طلب تقارير القرارات السابقة ← طلب الفواتير الموقّعة">تشغيل الطلب الآن</button>
            </div>
          </div>
          <div id="tpKinds" class="flex flex-wrap gap-2"></div>
          <p id="tpIntro" class="text-sm text-gray-600"></p>

          <div class="border rounded-xl p-3 bg-slate-50 space-y-2">
            <div class="flex flex-wrap items-end gap-3">
              <label class="text-xs">ترتيب حسب
                <select data-flt="sort" class="block ${inp}">${sortOpts(sortKey)}</select></label>
              <label class="text-xs">ثم حسب
                <select data-flt="sort2" class="block ${inp}"><option value="">—</option>${sortOpts(sortKey2)}</select></label>
              <label class="text-xs">الخطة
                <select data-flt="plan" class="block ${inp}" style="max-width:260px"><option value="">كل الخطط</option>${planOpts}</select></label>
              <label class="text-xs">حالة الفواتير
                <select data-flt="evidence" class="block ${inp}"><option value="">الكل</option>${evOpts}</select></label>
              <label class="text-xs">الطلب المرتبط
                <select data-flt="linked" class="block ${inp}"><option value="">الكل</option><option value="yes" ${F.linked === 'yes' ? 'selected' : ''}>له طلب مرتبط</option><option value="no" ${F.linked === 'no' ? 'selected' : ''}>بلا طلب مرتبط</option></select></label>
              <label class="text-xs" style="${isTopupLike(activeKind) ? '' : 'display:none'}">البروتوكول
                <select data-flt="protocol" class="block ${inp}"><option value="">الكل</option>${protoOpts}<option value="__none" ${F.protocol === '__none' ? 'selected' : ''}>بدون بروتوكول</option></select></label>
              <label class="text-xs">بحث (اسم / رقم قومي / رقم الطلب)
                <input data-flt="q" type="search" value="${esc(F.q)}" class="block w-56 ${inp}"></label>
            </div>
            <div class="flex flex-wrap items-end gap-3">
              <label class="text-xs">تاريخ الطلب من<input data-flt="reqFrom" type="date" value="${esc(F.reqFrom)}" class="block ${inp}"></label>
              <label class="text-xs">إلى<input data-flt="reqTo" type="date" value="${esc(F.reqTo)}" class="block ${inp}"></label>
              <label class="text-xs">تاريخ الخطاب من<input data-flt="letFrom" type="date" value="${esc(F.letFrom)}" class="block ${inp}"></label>
              <label class="text-xs">إلى<input data-flt="letTo" type="date" value="${esc(F.letTo)}" class="block ${inp}"></label>
              <label class="text-xs">عمر الخطاب (يوم) من<input data-flt="ageMin" type="number" min="0" value="${esc(F.ageMin)}" class="block w-24 ${inp}"></label>
              <label class="text-xs">إلى<input data-flt="ageMax" type="number" min="0" value="${esc(F.ageMax)}" class="block w-24 ${inp}"></label>
              <label class="text-xs">المتبقي الحقيقي من<input data-flt="leftMin" type="number" value="${esc(F.leftMin)}" class="block w-28 ${inp}"></label>
              <label class="text-xs">إلى<input data-flt="leftMax" type="number" value="${esc(F.leftMax)}" class="block w-28 ${inp}"></label>
              <button data-act="reset-filters" class="px-3 py-1.5 rounded bg-gray-200 hover:bg-gray-300 text-sm">مسح الفلاتر</button>
            </div>
          </div>

          <div id="tpBulk"></div>
          <div id="tpTabs" class="flex flex-wrap gap-2"></div>
          <div id="tpTrack"></div>
          <div id="tpSel"></div>
          <div id="tpList" class="space-y-3"></div>
        </div>`;
        renderList();
    }

    // re-draws only the bulk bar, tabs and list (so typing in a filter box never loses focus)
    function renderList() {
        const s = section();
        if (!s || !s.querySelector('#tpList')) return render();
        if (!curTabs().some(t => t.key === activeTab)) activeTab = curTabs()[0].key;
        const tab = curTabs().find(t => t.key === activeTab);
        const kRows = rowsOfKind();
        const inTab = applyFilters(kRows.filter(tab.test));

        s.querySelector('#tpKinds').innerHTML = Object.entries(KINDS).map(([k, m]) => {
            const open = rows.filter(r => kindOf(r) === k && (needsWork(r) || retryAction(r))).length;
            return `<button data-act="kind" data-kind="${k}" class="px-4 py-2 rounded-xl border-2 font-semibold ${k === activeKind ? 'bg-slate-800 text-white border-slate-800' : 'bg-white hover:bg-gray-50 border-gray-200'}">${m.label} <span class="px-2 py-0.5 rounded-full text-xs ${k === activeKind ? 'bg-white text-slate-800' : 'bg-gray-100 text-gray-700'}">${open}</span></button>`;
        }).join('');
        s.querySelector('#tpIntro').textContent = KINDS[activeKind].intro;

        s.querySelector('#tpTabs').innerHTML = curTabs().map(t => `
            <button data-act="tab" data-tab="${t.key}" class="px-3 py-1.5 rounded-lg ${t.key === activeTab ? 'bg-indigo-600 text-white' : 'bg-gray-100 hover:bg-gray-200'}">
              ${t.label} (${applyFilters(kRows.filter(t.test)).length})</button>`).join('');

        const flagged = kRows.filter(isFlagged);
        s.querySelector('#tpBulk').innerHTML = flagged.length ? `
            <div class="p-3 rounded-xl border border-emerald-300 bg-emerald-50 text-sm flex flex-wrap items-center justify-between gap-2">
              <span>⚑ <b>${flagged.length}</b> حالة يبدو أنها حُلّت بالفعل (طلب لاحق لنفس المريض والبروتوكول وصل إلى «قرار نهائي»).</span>
              <span class="flex gap-2">
                ${activeTab !== 'covered' ? '<button data-act="tab" data-tab="covered" class="px-3 py-1 rounded bg-white border">عرضها</button>' : ''}
                <button data-act="resolve-flagged" class="px-3 py-1 rounded bg-emerald-600 text-white">إغلاقها كلها</button>
              </span></div>` : '';

        let list = inTab, trackHtml = '';
        if (TRACK_TABS.includes(activeTab)) {
            const outcomeOf = r => trackOutcome(trackedCase(r), r).k;
            const cnt = Object.fromEntries(TRACK_CHIPS.map(([k]) => [k, k === 'all' ? inTab.length : inTab.filter(r => outcomeOf(r) === k).length]));
            trackHtml = `<div class="flex flex-wrap items-center gap-2 text-sm"><span class="text-gray-600">حالة الطلب المتابَع:</span>${TRACK_CHIPS.map(([k, l]) => `
                <button data-act="track-filter" data-k="${k}" class="px-2.5 py-1 rounded-full border ${k === trackFilter ? 'bg-slate-800 text-white' : 'bg-white hover:bg-gray-100'}">${l} (${cnt[k]})</button>`).join('')}
                <span class="text-xs text-gray-500">تُحدَّث الحالة تلقائياً من الفحص الليلي لحالة الطلبات.</span></div>`;
            if (trackFilter !== 'all') list = inTab.filter(r => outcomeOf(r) === trackFilter);
        }
        if (activeTab === 'covered') {
            const reasonOf = r => coveredReason(r) || '';
            const chips = [['all', 'الكل'], ...Object.entries(COVER_AR)];
            const cnt = Object.fromEntries(chips.map(([k]) => [k, k === 'all' ? inTab.length : inTab.filter(r => reasonOf(r) === k).length]));
            trackHtml = `<div class="flex flex-wrap items-center gap-2 text-sm"><span class="text-gray-600">سبب الاستبعاد من إعادة الطلب:</span>${chips.map(([k, l]) => `
                <button data-act="cover-filter" data-k="${k}" class="px-2.5 py-1 rounded-full border ${k === coverFilter ? 'bg-slate-800 text-white' : 'bg-white hover:bg-gray-100'}">${l} (${cnt[k]})</button>`).join('')}
                <span class="text-xs text-gray-500">حدّد ما تريد ثم «إغلاق (تم الحل)» ليخرج من القائمة نهائياً، أو اتركه هنا للرجوع إليه.</span></div>`;
            if (coverFilter !== 'all') list = inTab.filter(r => reasonOf(r) === coverFilter);
        }
        s.querySelector('#tpTrack').innerHTML = trackHtml;
        list = sortRows(list);
        visibleIds = list.map(r => r.id);
        for (const id of [...selected]) if (!visibleIds.includes(id)) selected.delete(id);   // only what is on screen stays selected
        const shown = list.slice(0, listLimit);
        // heavy data of the cards about to be drawn (closed / parked tabs): ONE small read, then the list is drawn again
        const missing = shown.filter(r => !heavyDone.has(r.id));
        if (missing.length && !heavyBusy) {
            heavyBusy = true;
            ensureHeavy(missing).then(ch => { heavyBusy = false; if (ch) renderList(); }).catch(() => { heavyBusy = false; });
        }
        s.querySelector('#tpList').innerHTML = list.length
            ? shown.map(card).join('') + (list.length > shown.length
                ? `<div class="text-center p-3"><button data-act="show-more" class="px-4 py-2 rounded-lg bg-gray-100 hover:bg-gray-200">عرض المزيد (${list.length - shown.length} متبقية من ${list.length})</button></div>` : '')
            : '<div class="text-gray-500 p-6 text-center">لا توجد حالات في هذا التبويب بهذه الفلاتر</div>';
        renderSelBar();
    }

    // request date + admin-letter date
    function datesLine(r) {
        const reqDate = r.request_submitted_at || r.request_created_at;
        const committee = letterDateByCase.get(Number(r.source_case_id));
        const letter = committee
            ? `<b>${esc(fmtAnyDate(committee))}</b> <span class="text-gray-500">(تاريخ لجنة الخطاب)</span>`
            : `<b>${esc(fmtDate(r.detected_at))}</b> <span class="text-gray-500">(تاريخ رصد النظام للخطاب)</span>`;
        const seen = committee && r.detected_at ? `<span>رصدها النظام: <b>${esc(fmtDate(r.detected_at))}</b></span>` : '';
        return `<div class="text-xs text-gray-700 flex flex-wrap gap-x-4 gap-y-0.5 mt-1">
            <span>تاريخ الطلب: <b>${esc(fmtDate(reqDate) || '—')}</b></span>
            <span>تاريخ استلام الخطاب: ${letter}</span>${seen}</div>`;
    }

    // Requests filed BY HAND on the SMC website (outside this app) that are still pending, found by topup_live_checks.py.
    // While one exists no new request is made for this letter (topup_gate.py refuses it).
    function manualRequestsBox(r) {
        if (!isOpenStatus(r)) return '';
        const list = manualOf(r), lv = liveOf(r);
        if (!list.length) {
            if (lv.manual_check_message) return `<div class="text-xs p-2 rounded bg-rose-50 text-rose-900 border border-rose-200">تعذّر فحص الطلبات اليدوية على موقع SMC: ${esc(lv.manual_check_message)}</div>`;
            return lv.manual_check_at ? `<div class="text-xs text-gray-500">✓ لا توجد طلبات يدوية معلّقة لهذا المريض على موقع SMC (آخر فحص ${esc(fmtDate(lv.manual_check_at))})</div>` : '';
        }
        return `<div class="p-3 rounded-lg border border-rose-300 bg-rose-50 text-sm space-y-2">
            <div class="font-semibold text-rose-900">⛔ يوجد للمريض ${list.length === 1 ? 'طلب' : list.length + ' طلبات'} مُقدَّم يدوياً على موقع SMC خارج النظام ولم يصل بعد إلى «قرار نهائي» أو «خطاب إداري» — لا يُنشأ طلب جديد قبل ذلك:</div>
            <div class="border rounded divide-y bg-white">${list.map(m => `
              <div class="flex flex-wrap items-start justify-between gap-2 px-3 py-2">
                <div class="space-y-0.5">
                  <div>طلب <b class="font-mono">${esc(m.request_number)}</b> · بتاريخ <b>${esc(fmtAnyDate(m.request_date) || '—')}</b> · الحالة الحالية: <span class="px-2 py-0.5 rounded text-xs bg-amber-100 text-amber-900">${esc(m.status_raw || '—')}</span></div>
                  <div class="text-xs text-gray-700">الخطة المكتوبة في الطلب: ${m.plan_text ? esc(m.plan_text) : '<span class="text-gray-400">لم تُقرأ</span>'}</div>
                </div>
                <button data-act="manual-ignore" data-id="${r.id}" data-num="${esc(m.request_number)}" class="px-2 py-1 rounded bg-white border text-xs" title="هذا الطلب لا يخص هذه الخطة / ليس طلباً معلّقاً: لا يُحتسب مرة أخرى لهذا الخطاب">تجاهل</button>
              </div>`).join('')}</div>
            <div class="flex flex-wrap items-center gap-2 text-xs text-gray-700">يُعاد الفحص تلقائياً كل 24 ساعة${lv.manual_check_at ? ` (آخر فحص ${esc(fmtDate(lv.manual_check_at))})` : ''}.
              <button data-act="live-check" data-id="${r.id}" class="px-2 py-1 rounded bg-sky-100 text-sky-900 hover:bg-sky-200">🔍 إعادة الفحص الآن</button></div></div>`;
    }
    // ID-card letters whose card was ALREADY added in «ملف المريض»: read the additions log of just these patients (one small query per 50)
    // and mark the letters fixed through the same RPC as «تم تصحيح البطاقة». Nothing runs in the background and nothing scans a table.
    async function syncIdCardsNow() {
        if (busy) return;
        if (!global.PatientFiles || !global.PatientFiles.syncIdCards) return toast('وحدة ملف المريض غير محمّلة.', 'error');
        const open = rows.filter(r => kindOf(r) === 'ID_CARD' && isOpenStatus(r) && !r.id_fixed_at && !r.topup_case_id);
        if (!open.length) return toast('لا توجد خطابات بطاقة مفتوحة تحتاج مزامنة.', 'success');
        busy = true;
        try {
            toast(`جارٍ فحص ${open.length} خطاب بطاقة…`, 'success');
            const res = await global.PatientFiles.syncIdCards(open.map(r => ({ id: r.id, national_id: r.national_id, letterDate: letterDate(r) })));
            toast(res.fixed.length ? `تم تصحيح ${res.fixed.length} خطاب — بقي ${res.notFound.length} بانتظار بطاقة جديدة` : `لم تُوجد بطاقات جديدة محفوظة بعد تاريخ الخطاب (${res.checked} فُحصت)`, res.fixed.length ? 'success' : 'error');
        } catch (e) { toast(`المزامنة: ${errText(e)}`, 'error'); }
        finally { busy = false; }
        await refresh(true);
    }
    // a card saved in «ملف المريض» already marks its letters fixed there; this just reminds the user to reload (no automatic DB work here)
    if (!global.__topupPfListener) {
        global.__topupPfListener = true;
        global.addEventListener('patientfile:saved', (ev) => {
            if (ev.detail && ev.detail.idCard && section() && section().offsetParent) toast('حُفظت بطاقة لمريض — اضغط «تحديث» ليظهر تصحيح خطابه هنا.', 'success');
        });
    }
    async function liveCheck(ids) {
        try {
            await startWorkflow(ids.map(Number));
            toast('بدأ فحص الطلبات اليدوية على SMC وأرشيف البطاقة — حدّث الصفحة بعد دقائق', 'success');
        } catch (e) { toast(`تعذر بدء الفحص الآن (${errText(e)}) — سيُنفَّذ في الفحص الليلي`, 'error'); }
        pollUntil = Date.now() + 12 * 60 * 1000;
    }

    // later requests of the same patient: date · plan · live status · admin-letter text (toggle)
    function followupsBox(r) {
        const items = followupsByCand.get(r.id) || [];
        if (!items.length) return `<div class="text-xs text-gray-500">لا توجد طلبات أخرى لهذا المريض بعد هذا الطلب.</div>`;
        const lines = items.map(o => {
            const tid = `tp-fu-${r.id}-${o.case_id}`;
            const text = (o.response_text || '').trim();
            const toggle = isLetter(o)
                ? (text
                    ? ` <span data-act="toggle-letter" data-target="${tid}" style="cursor:pointer;text-decoration:underline;color:#be123c;">عرض نص الخطاب</span>
                       <div id="${tid}" style="display:none;white-space:pre-wrap;background:#fff7ed;border:1px solid #fed7aa;border-radius:4px;padding:4px 6px;margin-top:2px;color:#7c2d12;">${esc(text)}</div>`
                    : ' <span style="opacity:.65;">— لا يوجد نص خطاب محفوظ بعد</span>')
                : '';
            const isRetry = Number(r.topup_case_id) === o.case_id;
            return `<div style="line-height:1.7;">
                <span class="text-gray-500">${esc(fmtAnyDate(o.created_at))}</span> ·
                <span style="color:${statusColor(o)};"><strong>${esc(o.plan_name)}</strong>: ${esc(statusLabel(o))}</span>
                ${isRetry ? '<span class="px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-800">طلب التجديد</span>' : ''}${toggle}</div>`;
        }).join('');
        return `<div class="border rounded-lg p-2 bg-slate-50 text-xs">
            <div class="font-semibold text-slate-700 mb-1">طلبات لاحقة لهذا المريض بعد هذا الطلب (${items.length})</div>${lines}</div>`;
    }

    // one-line "what went wrong" for entries whose invoice run did not end READY (text comes from topup_evidence_fetch.py)
    function evidenceHint(r, invs) {
        if (kindOf(r) === 'ID_CARD') return r.evidence_message ? `<div class="text-xs p-2 rounded bg-amber-50 text-amber-900">${esc(r.evidence_message)}</div>` : '';
        const problem = EV_PROBLEM.includes(r.evidence_status);
        const bad = (invs || []).filter(i => i.status && i.status !== 'OK');
        const lines = bad.slice(0, 4).map(i => `<li>${esc(i.doc_kind === 'PREV_REPORT' ? 'تقرير' : 'إيصال')} <b>${esc(i.receipt_id || '')}</b>: ${esc((i.message || INV_AR[i.status] || i.status).split(' | ')[0])}</li>`).join('');
        const more = bad.length > 4 ? `<li>… و${bad.length - 4} أخرى</li>` : '';
        const msg = r.evidence_message ? `<div>${problem ? '⚠ ' : ''}${esc(r.evidence_message)}</div>` : '';
        if (!msg && !lines) return '';
        return `<div class="text-xs p-2 rounded ${problem ? 'bg-rose-50 text-rose-900 border border-rose-200' : 'bg-amber-50 text-amber-900'}">${msg}${problem && lines ? `<ul class="list-disc pr-5 mt-1">${lines}${more}</ul>` : ''}</div>`;
    }

    // Automatic dose count: authorised / received / remaining, the dispensing DATES behind every dose, and the review flags.
    // The numbers themselves are written into the editable boxes above (typing there always wins over the automatic value).
    function doseBox(r, done) {
        if (kindOf(r) === 'PREV_INCLUSIVE') return '';            // no dose count for «القرار السابق شامل»
        const dc = doseByCand.get(r.id);
        if (!dc) return '';
        const fd = v => v ? esc(fmtAnyDate(v)) : '<i>بلا تاريخ</i>';
        const chain = Array.isArray(dc.chain) ? dc.chain : [];
        const blocking = Array.isArray(dc.blocking) ? dc.blocking : [];
        const info = Array.isArray(dc.info) ? dc.info : [];
        const edited = r.cycles_received != null && (Number(r.cycles_received) !== Number(dc.auto_received) || Number(r.cycles_remaining) !== Number(dc.auto_remaining));
        const rowsHtml = chain.map(d => {
            const dates = (d.invoice_dates || []).map(x => `<span class="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-900 border border-emerald-200">${fd(x)}</span>`);
            const unb = (d.unbilled || []).map(x => `<span class="px-1.5 py-0.5 rounded bg-amber-50 text-amber-900 border border-amber-200" title="صرف لم تتم فوترته بعد${x.value != null ? ' — ' + esc(x.value) : ''}">${fd(x.date)} · غير مفوتر</span>`);
            const all = dates.concat(unb).join(' ');
            return `<div class="flex flex-wrap items-center gap-1"><span>قرار <b class="font-mono">${esc(d.decree_number)}</b>${d.authorised != null ? ` (معتمد ${esc(d.authorised)})` : ''}:</span>${all || '<span class="text-gray-500">—</span>'}</div>`;
        }).join('');
        const hold = blocking.length ? `
            <div class="p-2 rounded border ${dc.reviewed_at ? 'border-emerald-300 bg-emerald-50 text-emerald-900' : 'border-rose-300 bg-rose-50 text-rose-900'}">
              <ul class="list-disc pr-5">${blocking.map(b => `<li>${esc(b)}</li>`).join('')}</ul>
              ${dc.reviewed_at ? `<div class="mt-1">✔ تمت المراجعة ${esc(fmtAnyDate(dc.reviewed_at))}</div>`
                : done ? '' : `<div class="mt-1">الطلب محجوز حتى تعدّل الأرقام أعلاه وتحفظ، أو تضغط: <button data-act="dose-review" data-id="${r.id}" class="px-2 py-1 rounded bg-white border">راجعت العدد</button></div>`}
            </div>` : '';
        const infoHtml = info.length ? `<details><summary class="cursor-pointer text-gray-600">ملاحظات الحساب (${info.length})</summary><ul class="list-disc pr-5">${info.map(b => `<li>${esc(b)}</li>`).join('')}</ul></details>` : '';
        return `<div class="text-xs p-2 rounded bg-slate-50 border space-y-1">
            <div class="font-semibold text-slate-700">حساب الجرعات تلقائياً: مستلمة <b>${esc(dc.received)}</b> من <b>${dc.supposed_known ? esc(dc.supposed) : '؟'}</b> معتمدة — متبقية <b>${esc(dc.remaining)}</b>
              ${edited ? '<span class="px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-800 font-normal">الأرقام المحفوظة عُدّلت يدوياً</span>' : ''}
              ${dc.pattern ? `<span class="px-1.5 py-0.5 rounded bg-slate-200 text-slate-800 font-normal">نمط الصرف: ${dc.pattern === 'weekly' ? 'أسبوعي' : dc.pattern === '3-weekly' ? 'كل 3 أسابيع' : esc(dc.pattern)}</span>` : ''}
              ${dc.invoices_only ? '<span class="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 font-normal">فواتير فقط — لا جرعات متبقية (بلا جملة جرعات في التقرير)</span>' : ''}
              ${dc.avg_dose_value ? `<span class="text-gray-500 font-normal">متوسط الجرعة ${money(dc.avg_dose_value)}</span>` : ''}</div>
            ${rowsHtml}${hold}${infoHtml}
            ${dc.calc_at ? `<div class="text-gray-400">آخر حساب: ${esc(fmtAnyDate(dc.calc_at))}</div>` : ''}</div>`;
    }

    function card(r) {
        const invs = invoicesByCand.get(r.id) || [];
        const parked = r.status === 'WAIT_FOR_EXPIRY' || r.status === 'DISMISSED';
        const done = r.status === 'SUBMITTED' || r.status === 'RESOLVED';
        const unit = r.unit_word_ar || 'دورة';
        const kind = kindOf(r);
        const evWord = kind === 'PREV_REPORT' ? 'التقرير' : 'الفواتير';
        const evBadge = kind === 'ID_CARD' ? `<span class="px-2 py-0.5 rounded text-xs ${r.id_fixed_at ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'}">${r.id_fixed_at ? (liveOf(r).idcard_state === 'FOUND' ? 'وُجدت ورقة جديدة — راجعها' : 'تم تصحيح البطاقة') : 'بانتظار بطاقة سارية جديدة'}</span>`
          : `<span class="px-2 py-0.5 rounded text-xs ${r.evidence_status === 'READY' ? 'bg-emerald-100 text-emerald-800' : ['FAILED', 'NO_PREVIOUS_DECREE', 'NEEDS_PROTOCOL', 'NEEDS_REVIEW'].includes(r.evidence_status) ? 'bg-rose-100 text-rose-800' : 'bg-amber-100 text-amber-800'}">
            ${evWord}: ${esc(EVIDENCE_AR[r.evidence_status] || r.evidence_status)}</span>`;
        const linked = r.topup_case_id
            ? `<span class="text-xs text-indigo-700">طلب التجديد: #${esc(r.topup_case_id)} (${esc(r.topup_case_status || '')})</span>` : '';

        const countsBox = !isTopupLike(kind) ? '' : kind === 'PREV_INCLUSIVE' ? (done ? '' : `<div class="text-xs text-indigo-800 bg-indigo-50 border border-indigo-200 rounded px-2 py-1">القرار السابق شامل — لا يُطلب بروتوكول ولا عدد جرعات ولا يُعدَّل التقرير الطبي؛ تُرفق فواتير أحدث قرار سابق لنفس الخطة فقط.</div>`) : isContinuous(r) ? (done ? '' : `<div class="text-xs text-indigo-800 bg-indigo-50 border border-indigo-200 rounded px-2 py-1">علاج مستمر (${esc(r.protocol_label_ar || r.protocol_key)}) — لا تُطلب أعداد الجرعات ولا يُكتب في التقرير الطبي عدد الجرعات المستلمة/المتبقية؛ تُرفق فواتير القرار السابق فقط.</div>`) : done ? `<div class="text-sm">مستلم: <b>${esc(r.cycles_received ?? '-')}</b> — متبقي: <b>${esc(r.cycles_remaining ?? '-')}</b> ${esc(unit)}</div>` : `
          <div class="flex flex-wrap items-end gap-2">
            <label class="text-sm">${esc(unit)} مستلمة<input type="number" min="0" data-f="recv" data-id="${r.id}" value="${r.cycles_received ?? ''}" class="block w-24 border rounded px-2 py-1"></label>
            <label class="text-sm">${esc(unit)} متبقية<input type="number" min="0" data-f="rem" data-id="${r.id}" value="${r.cycles_remaining ?? ''}" class="block w-24 border rounded px-2 py-1"></label>
            <button data-act="save-counts" data-id="${r.id}" class="px-3 py-1.5 rounded bg-gray-800 text-white">حفظ</button>
          </div>`;

        const protocolBox = (kind !== 'PREV_INCLUSIVE' && isTopupLike(kind) && !done && (r.evidence_status === 'NEEDS_PROTOCOL' || !r.protocol_key)) ? `
          <div class="flex items-end gap-2">
            <label class="text-sm">البروتوكول
              <select data-f="proto" data-id="${r.id}" class="block border rounded px-2 py-1">
                <option value="">اختر…</option>${protocols.map(p => `<option value="${esc(p.protocol_key)}" ${p.protocol_key === r.protocol_key ? 'selected' : ''}>${esc(p.label_ar)}</option>`).join('')}
              </select></label>
            <button data-act="save-proto" data-id="${r.id}" class="px-3 py-1.5 rounded bg-gray-800 text-white">حفظ</button>
          </div>` : '';

        const reportManualBox = (kind === 'PREV_REPORT' && !done && !parked) ? `
          <details class="text-sm"><summary class="cursor-pointer text-indigo-700">تحديد رقم القرار السابق يدوياً (بدل أحدث قرار لنفس الخطة)</summary>
            <div class="mt-2"><label>رقم القرار (سطر لكل رقم — يُستخدم أحدثها)
              <textarea data-f="mdec" data-id="${r.id}" rows="2" class="block w-full border rounded px-2 py-1">${esc((r.manual_decree_numbers || []).join('\n'))}</textarea>
              <button data-act="save-mdec" data-id="${r.id}" class="mt-1 px-3 py-1 rounded bg-gray-800 text-white">حفظ وإعادة طلب التقرير</button></label></div></details>` : '';
        const lvv = liveOf(r);
        const idDocs = invs.filter(i => i.doc_kind === 'ID_CARD_NEW' && i.r2_key && i.status !== 'REJECTED');
        const idCheckLine = lvv.idcard_check_at ? `<div class="text-xs text-gray-600">آخر فحص: ${esc(fmtDate(lvv.idcard_check_at))}${lvv.idcard_message ? ' — ' + esc(lvv.idcard_message) : ''}</div>` : '';
        const idBox = kind !== 'ID_CARD' ? '' : r.id_fixed_at ? `
          <div class="p-3 rounded-lg border border-emerald-300 bg-emerald-50 text-sm space-y-2">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <span>${lvv.idcard_state === 'FOUND' ? '🔎 وُجدت في ملف المريض بطاقة محفوظة بعد تاريخ الخطاب' : '✔ تم تصحيح البطاقة'} بتاريخ <b>${esc(fmtDate(r.id_fixed_at))}</b>${r.id_fixed_note ? ` — ${esc(r.id_fixed_note)}` : ''}</span>
              ${done ? '' : `<span class="flex gap-2">
                ${lvv.idcard_state === 'FOUND' ? `<button data-act="id-reject" data-id="${r.id}" class="px-3 py-1 rounded bg-rose-600 text-white" title="الورقة المستخرجة ليست بطاقة سارية: يعود الطلب إلى «بانتظار بطاقة سارية جديدة» ولا تُقترح هذه الورقة مرة أخرى">✖ البطاقة غير سارية</button>` : ''}
                <button data-act="id-unfix" data-id="${r.id}" class="px-3 py-1 rounded bg-white border">تراجع عن التصحيح</button></span>`}</div>
            ${idDocs.length ? `<div class="flex flex-wrap items-center gap-2">${idDocs.map(i => `<button data-act="open-inv" data-inv="${i.id}" class="px-3 py-1 rounded bg-white border hover:bg-gray-50">عرض الورقة المستخرجة من الأرشيف${i.page_count ? ` (${esc(i.page_count)} ص)` : ''}</button>`).join('')}<span class="text-xs text-gray-600">تأكد أنها تحمل البطاقة السارية على الوجهين قبل إنشاء الطلب.</span></div>` : ''}
          </div>` : `
          <div class="p-3 rounded-lg border border-amber-300 bg-amber-50 text-sm space-y-2">
            <div>⏳ لم تُحفظ بعد بطاقة جديدة في ملف المريض بعد تاريخ الخطاب. اضغط «🗂 ملف المريض» وأضف صورة <b>واضحة وسارية على الوجهين</b> — ينتقل الطلب تلقائياً عند الحفظ (أو اضغط «تم تصحيح البطاقة» إن عالجتها بطريقة أخرى).</div>
            ${idCheckLine}
            <div class="flex flex-wrap items-end gap-2">
              <input data-f="idnote" data-id="${r.id}" placeholder="ملاحظة (اختياري)" class="border rounded px-2 py-1 bg-white w-64">
              <button data-act="id-fix" data-id="${r.id}" class="px-3 py-1.5 rounded bg-emerald-600 text-white">✔ تم تصحيح البطاقة</button>
              <button data-act="live-check" data-id="${r.id}" class="px-3 py-1.5 rounded bg-sky-100 text-sky-900 hover:bg-sky-200">🔍 فحص الآن</button>
              <button data-act="open-pf" data-nid="${esc(r.national_id || '')}" class="px-3 py-1.5 rounded bg-indigo-600 text-white hover:bg-indigo-700">🗂 ملف المريض</button></div></div>`;
        const manualReqBox = manualRequestsBox(r);
        const letterPrev = (r.letter_prev_decree && kind !== 'ID_CARD') ? `<div class="text-xs p-2 rounded bg-sky-50 text-sky-900">القرار السابق المذكور في الخطاب: <b class="font-mono">${esc(r.letter_prev_decree)}</b>${r.letter_prev_decree_date ? ` · تاريخ إصداره ${esc(fmtAnyDate(r.letter_prev_decree_date))}` : ''}</div>` : '';
        const manualBox = (isTopupLike(kind) && !done && ['NO_PREVIOUS_DECREE', 'FAILED', 'NEEDS_REVIEW'].includes(r.evidence_status)) ? `
          <details class="text-sm"><summary class="cursor-pointer text-indigo-700">إدخال قرارات / إيصالات سابقة يدوياً</summary>
            <div class="grid md:grid-cols-2 gap-2 mt-2">
              <label>أرقام القرارات السابقة (سطر لكل رقم)
                <textarea data-f="mdec" data-id="${r.id}" rows="2" class="block w-full border rounded px-2 py-1">${esc((r.manual_decree_numbers || []).join('\n'))}</textarea>
                <button data-act="save-mdec" data-id="${r.id}" class="mt-1 px-3 py-1 rounded bg-gray-800 text-white">حفظ وإعادة الطلب</button></label>
              <label>أرقام الإيصالات (ReceiptId)
                <textarea data-f="mrec" data-id="${r.id}" rows="2" class="block w-full border rounded px-2 py-1">${esc((r.manual_receipt_ids || []).join('\n'))}</textarea>
                <button data-act="save-mrec" data-id="${r.id}" class="mt-1 px-3 py-1 rounded bg-gray-800 text-white">حفظ وإعادة الطلب</button></label>
            </div></details>` : '';

        const invBox = (kind !== 'ID_CARD' && invs.length) ? `
          <div class="border rounded divide-y text-sm">${invs.map(i => `
            <div class="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
              <div>${i.doc_kind === 'PREV_REPORT' ? 'ارفاق قرار' : 'قرار'} <b>${esc(i.decree_number)}</b>${i.doc_kind === 'PREV_REPORT' ? '' : ` · إيصال ${esc(i.receipt_id)}`} · ${esc(INV_AR[i.status] || i.status)}
                ${i.signed_source === 'rendered_fallback' ? '<span class="text-amber-700">(موقّعة آلياً)</span>' : ''}
                ${i.message ? `<div class="text-xs text-gray-500">${esc(i.message)}</div>` : ''}</div>
              <div class="flex gap-2">
                ${i.r2_key ? `<button data-act="open-inv" data-inv="${i.id}" class="px-2 py-1 rounded bg-gray-100 hover:bg-gray-200">عرض</button>` : ''}
                ${i.status === 'REVIEW' && i.r2_key && !done ? `<button data-act="approve-inv" data-inv="${i.id}" class="px-2 py-1 rounded bg-emerald-600 text-white">اعتماد</button>` : ''}
              </div></div>`).join('')}</div>` : '';

        const actions = [];
        if (!done && !parked) {
            if (kind !== 'ID_CARD' && r.evidence_status !== 'FETCHING') actions.push(`<button data-act="retry-ev" data-id="${r.id}" class="px-3 py-1.5 rounded bg-gray-100 hover:bg-gray-200">${kind === 'PREV_REPORT' ? 'إعادة طلب التقرير' : 'إعادة طلب الفواتير (استبدال القديمة)'}</button>`);
            if (canPlain(r)) actions.push(`<button data-act="create-plain" data-id="${r.id}" class="px-3 py-1.5 rounded bg-emerald-600 text-white" title="لا يوجد قرار سابق لنفس الخطة: يُنشأ طلب عادي بلا فواتير مرفقة">إعادة الطلب كطلب عادي</button>`);
            if (idCardWaiting(r) && !isReady(r)) actions.push(`<button data-act="create-anyway" data-id="${r.id}" class="px-3 py-1.5 rounded bg-amber-500 text-white hover:bg-amber-600" title="تنبيه فقط: سيُرسل الطلب بملف المريض الحالي">إنشاء الطلب رغم التنبيه</button>`);
            if (isReady(r) && !r.topup_case_id) actions.push(`<button data-act="create-retry" data-id="${r.id}" class="px-3 py-1.5 rounded bg-emerald-600 text-white">${isTopupLike(kind) ? (kind === 'TOPUP' ? 'إنشاء طلب التجديد' : 'إنشاء الطلب من جديد (سابق شامل)') : 'إنشاء الطلب من جديد'}</button>`);
            if (replacesInvoices(r) && invs.some(i => i.doc_kind !== 'PREV_REPORT')) actions.push(`<button data-act="clear-inv" data-id="${r.id}" class="px-3 py-1.5 rounded bg-rose-50 text-rose-800 hover:bg-rose-100" title="يحذف الفواتير المخزنة (ملفات + سجلات) لهذه الحالة">حذف الفواتير</button>`);
            if (r.topup_case_id) actions.push(`<button data-act="unlink" data-id="${r.id}" class="px-3 py-1.5 rounded bg-gray-100 hover:bg-gray-200">فك الربط</button>`);
            actions.push(`<button data-act="resolve" data-id="${r.id}" class="px-3 py-1.5 rounded bg-emerald-100 text-emerald-900">إغلاق (تم الحل)</button>`);
            actions.push(`<span class="inline-flex items-center gap-1"><select data-f="kind" data-id="${r.id}" class="border rounded px-2 py-1 text-sm bg-white">${Object.entries(KINDS).filter(([k]) => k !== 'PREV_INCLUSIVE' || k === kind).map(([k, m]) => `<option value="${k}" ${k === kind ? 'selected' : ''}>${m.short}</option>`).join('')}</select><button data-act="set-kind" data-id="${r.id}" class="px-2 py-1.5 rounded bg-gray-100 hover:bg-gray-200 text-sm" title="الخطاب صُنّف خطأً؟ انقله إلى المجموعة الصحيحة">نقل</button></span>`);
            if (kind === 'TOPUP') actions.push(`<button data-act="wait" data-id="${r.id}" class="px-3 py-1.5 rounded bg-amber-100 text-amber-900">انتظار انتهاء المدة</button>`);   // meaningful only for «التجديد في نهاية المدة»
            actions.push(`<button data-act="dismiss" data-id="${r.id}" class="px-3 py-1.5 rounded bg-rose-100 text-rose-800">استبعاد</button>`);
        }
        const lkBusy = r.lookup_status === 'RUNNING';
        if (kind !== 'ID_CARD') actions.unshift(`<button data-act="lookup" data-id="${r.id}" ${lkBusy ? 'disabled' : ''} class="px-3 py-1.5 rounded bg-sky-100 text-sky-900 ${lkBusy ? 'opacity-50' : 'hover:bg-sky-200'}">${lkBusy ? 'جارٍ فحص القرارات…' : 'فحص قرارات المريض'}</button>`);
        // tracking: the request that was sent got an admin letter again (or was accepted) -> the user decides what happens next
        if (r.status === 'SUBMITTED') {
            const tk = trackOutcome(trackedCase(r), r).k;
            if (tk === 'rejected' && r.plan_id && !olderTracked(r)) actions.push(`<button data-act="resubmit" data-id="${r.id}" class="px-3 py-1.5 rounded bg-emerald-600 text-white" title="يُنشأ طلب جديد بنفس الخطة ويُربط بهذا الخطاب ثم يُتابَع من جديد">↻ إعادة تقديم الطلب (المحاولة ${attemptsOf(r).length + 1})</button>`);
            if (tk === 'rejected' || tk === 'accepted') {
                actions.push(`<button data-act="decide" data-d="RESOLVED" data-id="${r.id}" class="px-3 py-1.5 rounded bg-emerald-100 text-emerald-900">إغلاق (تم الحل)</button>`);
                actions.push(`<button data-act="decide" data-d="DISMISSED" data-id="${r.id}" class="px-3 py-1.5 rounded bg-rose-100 text-rose-800">تجاهل (لا إعادة طلب)</button>`);
            }
        }
        if (parked || r.status === 'RESOLVED') actions.push(`<button data-act="reopen" data-id="${r.id}" class="px-3 py-1.5 rounded bg-indigo-600 text-white">إعادة فتح</button>`);

        return `
        <div class="border rounded-xl p-4 space-y-3 bg-white ${selected.has(r.id) ? 'ring-2 ring-indigo-400' : ''}">
          <div class="flex flex-wrap items-start justify-between gap-2">
            <div>
              <label class="inline-flex items-center gap-1 text-xs text-indigo-700 mb-1 cursor-pointer"><input type="checkbox" data-act="sel" data-id="${r.id}" ${selected.has(r.id) ? 'checked' : ''}> تحديد</label>
              <div class="font-bold">${esc(r.patient_name || '—')} ${r.national_id ? `<button type="button" data-act="copy-nid" data-value="${esc(r.national_id)}" title="نسخ الرقم القومي" class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-mono font-semibold bg-slate-100 text-slate-700 hover:bg-slate-200 border border-slate-200"><i class="ri-file-copy-line"></i> ${esc(r.national_id)}</button>` : ''}</div>
              <div class="text-xs text-gray-600">طلب مرفوض #${esc(r.request_number || '')} · ${isTopupLike(kind) ? esc((kind === 'PREV_INCLUSIVE' ? 'سابق شامل · ' : '') + (r.protocol_label_ar || 'بدون بروتوكول')) : esc(KINDS[kind].label)}</div>
              <div class="text-xs text-gray-500">${esc(r.plan_text || '')}</div>
              ${datesLine(r)}
            </div>
            <div class="flex flex-col items-end gap-1">${evBadge}${enoughBadge(r)}${linked}
              ${r.wait_until ? `<span class="text-xs text-amber-700">انتظار حتى ${fmtDate(r.wait_until)}</span>` : ''}</div>
          </div>
          ${evidenceHint(r, invs)}
          ${famBanner(r)}${cancelledBanner(r)}${triageBanner(r)}${resolvedBanner(r)}${r.status === 'RESOLVED' ? '<span class="px-2 py-0.5 rounded text-xs bg-emerald-100 text-emerald-800">مغلقة — تم الحل</span>' : ''}
          ${manualReqBox}${letterPrev}${idBox}${countsBox}${isTopupLike(kind) ? doseBox(r, done) : ''}${protocolBox}${manualBox}${reportManualBox}${invBox}
          <details class="text-xs text-gray-600"><summary class="cursor-pointer">نص الخطاب الإداري</summary><div class="mt-1 whitespace-pre-wrap">${esc(r.letter_text || '')}</div></details>
          ${followupsBox(r)}
          ${trackingBox(r)}${attemptsBox(r)}
          ${kind === 'ID_CARD' ? '' : lookupBox(r)}
          ${r.notes ? `<div class="text-xs text-gray-500">ملاحظات: ${esc(r.notes)}</div>` : ''}
          <div class="flex flex-wrap gap-2">${actions.join('')}</div>
        </div>`;
    }

    // ─── tracking of the request that renewed / resolved a case ───────────
    const trackedCaseId = r => Number(r.topup_case_id || r.resolved_by_case_id) || 0;
    function trackedCase(r) {
        const cid = trackedCaseId(r);
        return (followupsByCand.get(r.id) || []).find(x => x.case_id === cid) || null;
    }
    function trackOutcome(o, r) {
        const x = o || { case_status: r?.topup_case_status };
        if (x.case_status === 'FINAL_APPROVED' || x.smc_status_normalized === 'Approved')
            return { k: 'accepted', label: '✓ تم القبول — قرار نهائي', color: '#15803d', bg: '#f0fdf4' };
        if (isLetter(x)) return { k: 'rejected', label: '✗ رُفض (خطاب إداري)', color: '#be123c', bg: '#fff1f2' };
        if (x.case_status === 'CANCELLED' || x.case_status === 'CLOSED') return { k: 'cancelled', label: 'أُلغي / أُغلق', color: '#64748b', bg: '#f8fafc' };
        return { k: 'pending', label: '⏳ قيد المتابعة', color: '#0369a1', bg: '#eff6ff' };
    }
    function trackingBox(r) {
        if (!['SUBMITTED', 'RESOLVED'].includes(r.status)) return '';
        const cid = trackedCaseId(r);
        if (!cid) return '<div class="text-xs text-gray-500">لا يوجد طلب مرتبط للمتابعة.</div>';
        const o = trackedCase(r);
        const t = trackOutcome(o, r);
        const text = (o?.response_text || '').trim();
        return `<div class="border rounded-lg p-2 text-sm" style="background:${t.bg};border-color:${t.color}55">
            <div><b style="color:${t.color}">${t.label}</b>
              <span class="text-xs text-gray-600"> · الطلب #${cid}${o?.website_request_id ? ` (موقع: ${esc(o.website_request_id)})` : ''}
              ${o ? ` · ${esc(statusLabel(o))}` : ''}${o?.created_at ? ` · ${esc(fmtAnyDate(o.created_at))}` : ''}</span></div>
            ${t.k === 'rejected' && text ? `<div class="mt-1 text-xs whitespace-pre-wrap" style="color:#7c2d12">${esc(text)}</div>` : ''}
            ${t.k === 'rejected' ? '<div class="mt-1 text-xs text-gray-600">رُفض الطلب المتابَع — راجع نص الخطاب ثم قرّر الخطوة التالية.</div>' : ''}</div>`;
    }
    // retry request cancelled / closed by the hospital: release the dead link so it can be requested again
    function cancelledBanner(r) {
        if (!cancelledRetry(r)) return '';
        const can = kindOf(r) !== 'ID_CARD' && !!r.plan_id;
        return `<div class="p-3 rounded-lg border border-amber-300 bg-amber-50 text-sm space-y-2">
            <div>↻ الطلب المرتبط <b>#${esc(r.topup_case_id)}</b> أصبح <b>${esc(r.topup_case_status === 'CLOSED' ? 'مغلقاً' : 'ملغياً')}</b> — لا يوجد طلب فعّال يُتابَع لهذا الخطاب. الأعداد والفواتير محفوظة، ويمكنك إعادة الطلب بعد تصحيح الخطأ.</div>
            <div class="flex flex-wrap gap-2">
              ${can ? `<button data-act="redo-retry" data-id="${r.id}" class="px-3 py-1.5 rounded bg-emerald-600 text-white">إلغاء الربط وإنشاء طلب جديد</button>` : ''}
              <button data-act="release-retry" data-id="${r.id}" class="px-3 py-1.5 rounded bg-white border">إلغاء الربط وإعادته لقوائم العمل</button></div></div>`;
    }
    // v10: the family rules, in words (live from memory, or the text the nightly job stored)
    function famBanner(r) {
        const box = (cls, html) => `<div class="p-2 rounded-lg border text-sm ${cls}">${html}</div>`;
        const lock = `<button data-act="fam-release" data-id="${r.id}" class="px-2 py-1 rounded bg-white border text-xs" title="يُعامَل كخطاب مستقل ولا يُغلق تلقائياً مرة أخرى">معاملته كخطاب مستقل</button>`;
        if (dupClosed(r)) return box('border-slate-300 bg-slate-50 text-slate-800', `📌 ${esc(String(r.evidence_message || '').startsWith(DUP_PREFIX) ? r.evidence_message : DUP_PREFIX + ' — أُغلق تلقائياً')} <span class="ms-2">${lock}</span>`);
        if (familyClosed(r)) return box('border-emerald-300 bg-emerald-50 text-emerald-900', `✅ ${esc(r.evidence_message)}`);
        const f = famOf(r);
        if (!f) return '';
        if (f.role === 'SUPERSEDED')
            return box('border-slate-300 bg-slate-50 text-slate-800', `📌 خطاب مكرر: وصل المريض خطاب أحدث لنفس الخطة (إدخال <b>#${esc(f.leadId)}</b>) — هو الذي يُعمل عليه، وهذا الأقدم لا يحتاج طلباً مستقلاً. <span class="ms-2">${lock}</span>`);
        if (f.role === 'SERVED')
            return box('border-emerald-300 bg-emerald-50 text-emerald-900', `✅ خطة المريض هذه تمت خدمتها بالفعل: ${esc(f.text)} — لا حاجة لطلب جديد، وسيُغلق هذا الخطاب مع الفحص الليلي. <span class="ms-2">${lock}</span>`);
        if (f.role === 'INFLIGHT')
            return box('border-sky-300 bg-sky-50 text-sky-900', `⏳ ${esc(f.text)} — لا يُنشأ طلب جديد لنفس الخطة قبل أن يصل ذلك الطلب إلى نتيجة. <span class="ms-2">${lock}</span>`);
        if (f.role === 'OLDER')
            return box('border-amber-300 bg-amber-50 text-amber-900', `ℹ️ يوجد خطاب أحدث لنفس الخطة (إدخال #${esc(f.leadId)}) — أعد التقديم من الأحدث لا من هذا الخطاب كي لا يتكرر الطلب.`);
        return '';
    }
    // WHY this letter is not in a work queue (or what will happen to the request that is already linked)
    function triageBanner(r) {
        const t = tri(r), why = coveredReason(r);
        const box = (cls, html) => `<div class="p-2 rounded-lg border text-sm ${cls}">${html}</div>`;
        if (waitingReady(r) && !enoughValue(r)) {
            return box('border-indigo-300 bg-indigo-50 text-indigo-900',
                `⏳ الطلب <b>#${esc(r.topup_case_id)}</b> لنفس المريض والخطة ما زال «جاهز للإرسال» في وحدة الإرسال ولم يُطلب بعد — سيمر بمنطق التجديد قبل إرساله (عدد الجرعات + فواتير القرار السابق + جملة التقرير) ولن يُرسل قبل اكتمالها.`);
        }
        if (why === 'SUPERSEDED') {
            return box('border-slate-300 bg-slate-50 text-slate-800',
                `📌 وصل المريض خطاب إداري <b>أحدث</b> لنفس الخطة (إدخال #${esc(t.newer_candidate_id)}) — هو الذي يُعمل عليه، وهذا الخطاب الأقدم لا يحتاج طلباً.`);
        }
        if (why === 'UNDER_REVIEW') {
            const fu = (followupsByCand.get(r.id) || []).find(x => x.case_id === Number(t.later_pending_case_id));
            return box('border-sky-300 bg-sky-50 text-sky-900',
                `🔎 طُلب بالفعل قرار لاحق لنفس الخطة (طلب #${esc(t.later_pending_case_id)}${t.later_pending_at ? ` بتاريخ ${esc(fmtDate(t.later_pending_at))}` : ''}) وما زال قيد المراجعة${fu ? ` — الحالة: <b>${esc(statusLabel(fu))}</b>` : ` (${esc(t.later_pending_status || '')})`}. لا حاجة لطلب جديد الآن.`);
        }
        if (enoughValue(r)) {
            const sb = sufficiencyBanner(r, box);
            if (sb) return sb;
            const ds = Array.isArray(t.sufficient_decrees) ? t.sufficient_decrees : [];
            return box('border-emerald-300 bg-emerald-50 text-emerald-900',
                `✅ للمريض قرار مفتوح من نفس الخطة قيمته المتبقية تكفي <b>${esc(t.sufficient_doses)}</b> جرعة (${t.cutoff_is_fixed ? 'حد الصرف الواحد للبروتوكول' : 'متوسط الجرعة من الفواتير'} <b>${money(t.dose_cutoff ?? t.avg_dose_value)}</b>): `
                + ds.map(d => `قرار <b class="font-mono">${esc(d.decree_number)}</b> — متبقٍ ${money(d.real_value_left)}${d.expiry_date ? ` حتى ${esc(fmtAnyDate(d.expiry_date))}` : ''} (${esc(d.doses)} جرعة)`).join(' · ')
                + ' — لا يحتاج طلباً جديداً الآن.');
        }
        return '';
    }
    // ── sufficient value: texts ─────────────────────────────────────────────
    const enoughBadge = r => enoughValue(r) ? '<span class="px-2 py-0.5 rounded text-xs bg-emerald-100 text-emerald-800">قيمة كافية للصرف</span>' : '';
    function sufficiencyText(s) {
        if (!s) return '';
        const ds = (s.decrees || []).map(d => `قرار ${d.decree_number} — متبقٍ ${money(d.left)}${d.expiry_date ? ' حتى ' + fmtAnyDate(d.expiry_date) : ''} (${d.doses} جرعة)`).join(' ؛ ');
        return `تكفي ${s.doses} جرعة (${BASIS_AR[s.basis] || s.basis}: ${money(s.cutoff)}) — ${ds}`;
    }
    function sufficiencyBanner(r, box) {
        const cls = 'border-emerald-300 bg-emerald-50 text-emerald-900';
        if (autoResolved(r)) return box(cls, `✅ ${esc(r.evidence_message)}`);
        const s = sufficiency(r);
        if (!s) return '';
        const ds = (s.decrees || []).map(d => `قرار <b class="font-mono">${esc(d.decree_number)}</b> — متبقٍ ${money(d.left)}${d.expiry_date ? ` حتى ${esc(fmtAnyDate(d.expiry_date))}` : ''} (${esc(d.doses)} جرعة)`).join(' · ');
        return box(cls, `✅ للمريض بعد هذا الطلب قرار من نفس الخطة قيمته المتبقية تكفي <b>${esc(s.doses)}</b> جرعة (${esc(BASIS_AR[s.basis] || s.basis)} <b>${money(s.cutoff)}</b>): ${ds} — لا يحتاج طلباً جديداً.`
            + (r.status === 'SUBMITTED' ? ' (الطلب المُرسَل ما زال مرتبطاً ويمكن متابعته)' : ''));
    }

    // ── resubmission chain: every request filed for this letter, its status and its response ──────────────
    function attemptsOf(r) {
        const hist = [...(retriesByCand.get(r.id) || [])].sort((a, b) => a.attempt_no - b.attempt_no);
        const list = hist.map(h => ({ attempt: h.attempt_no, case_id: Number(h.case_id), linked_at: h.linked_at, by: h.linked_by }));
        const cur = Number(r.topup_case_id) || 0;
        if (cur && !list.some(x => x.case_id === cur)) list.push({ attempt: (list.length ? Math.max(...list.map(x => x.attempt)) : 0) + 1, case_id: cur });
        const fu = followupsByCand.get(r.id) || [];
        return list.map(a => {
            const o = fu.find(x => x.case_id === a.case_id) || null;
            return { ...a, o, t: trackOutcome(o, a.case_id === cur ? r : null) };
        });
    }
    function chainSummary(r) {
        return attemptsOf(r).map(a => `${a.attempt}) ${a.o ? fmtAnyDate(a.o.created_at) + ' ' : ''}${a.t.label}${a.o ? ' — ' + statusLabel(a.o) : ''}`).join(' | ');
    }
    function decisionNote(r, note) {
        const at = attemptsOf(r);
        return `سجل التقديمات (${at.length}): ${chainSummary(r)}${note ? ' — ' + note : ''}`.slice(0, 900);
    }
    function attemptsBox(r) {
        const at = attemptsOf(r);
        if (at.length < 2) return '';
        const lines = at.map(a => {
            const text = (a.o?.response_text || '').trim();
            return `<div class="px-3 py-2" style="background:${a.t.bg}">
              <div><b>المحاولة ${a.attempt}</b> · طلب #${a.case_id}${a.o?.website_request_id ? ` (موقع: ${esc(a.o.website_request_id)})` : ''}
                ${a.o?.created_at ? ` · ${esc(fmtAnyDate(a.o.created_at))}` : ''} · <b style="color:${a.t.color}">${a.t.label}</b>${a.o ? ` · ${esc(statusLabel(a.o))}` : ''}</div>
              ${a.t.k === 'rejected' && text ? `<details class="text-xs mt-1"><summary class="cursor-pointer" style="color:#be123c">نص رد الخطاب الإداري</summary><div class="whitespace-pre-wrap" style="color:#7c2d12">${esc(text)}</div></details>` : ''}</div>`;
        }).join('');
        return `<div class="border rounded-lg text-sm divide-y bg-white">
            <div class="px-3 py-2 font-semibold bg-slate-50">سجل التقديمات — قُدِّم هذا الطلب ${at.length} مرات</div>${lines}</div>`;
    }

    function resolvedBanner(r) {
        if (!isFlagged(r)) return '';
        return `<div class="p-2 rounded-lg border border-emerald-300 bg-emerald-50 text-sm flex flex-wrap items-center justify-between gap-2">
            <span>⚑ يبدو أن هذه الحالة حُلّت: طلب لاحق (#${esc(r.resolved_by_case_id)}${r.resolved_by_created_at ? ` بتاريخ ${esc(fmtDate(r.resolved_by_created_at))}` : ''}) لنفس البروتوكول وصل إلى «قرار نهائي».</span>
            <button data-act="resolve" data-id="${r.id}" class="px-3 py-1 rounded bg-emerald-600 text-white">إغلاق (تم الحل)</button></div>`;
    }

    // ─── the patient's decrees as read from SMC ───────────────────────────
    const money = v => (v === null || v === undefined || v === '') ? '—' : Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    function lookupRow(d, r) {
        const today = new Date().toISOString().slice(0, 10);
        const expired = d.expiry_date && d.expiry_date < today;
        const badge = d.match_kind === 'PLAN' ? '<span class="px-1.5 rounded bg-emerald-100 text-emerald-800">نفس الخطة</span>'
            : d.match_kind === 'PROTOCOL' ? '<span class="px-1.5 rounded bg-indigo-100 text-indigo-800">نفس البروتوكول</span>'
            : famSame(r.plan_text, d.description) ? '<span class="px-1.5 rounded bg-emerald-100 text-emerald-800" title="نفس الخطة مع اختلاف عدد الجرعات / عبارة «شامل»">نفس عائلة الخطة</span>'
            : overlapKind(r, d) ? '<span class="px-1.5 rounded bg-violet-100 text-violet-800" title="قرار هرموني / زولاديكس / مشترك يُحتسب كقرار سابق لهذه الخطة">قرار متداخل</span>' : '';
        const flag = d.flag === 'expired' ? '<span class="px-1.5 rounded bg-orange-100 text-orange-800">تجاوز المدة</span>'
            : d.flag === 'stopped' ? '<span class="px-1.5 rounded bg-sky-100 text-sky-800">موقوف</span>' : '';
        const real = Number(d.real_value_left);
        return `<tr class="border-t ${(d.match_kind || famSame(r.plan_text, d.description) || overlapKind(r, d)) ? 'bg-emerald-50/40' : ''}">
            <td class="p-1.5 font-mono">${esc(d.decree_number)}</td>
            <td class="p-1.5">${esc(d.description || '—')} ${badge}</td>
            <td class="p-1.5">${esc(fmtAnyDate(d.decree_date) || '—')}</td>
            <td class="p-1.5 ${expired ? 'text-rose-700 font-semibold' : ''}">${esc(fmtAnyDate(d.expiry_date) || '—')}${d.due_days ? ` <span class="text-gray-500">(${d.due_days} يوم)</span>` : ''}</td>
            <td class="p-1.5"><b style="color:${d.is_open ? '#15803d' : '#64748b'}">${esc(d.open_text || (d.is_open ? 'مفتوح' : 'مغلق'))}</b> ${flag}</td>
            <td class="p-1.5">${money(d.decree_value)}</td>
            <td class="p-1.5">${money(d.value_left_website)}</td>
            <td class="p-1.5 text-amber-700">${money(d.pending_unsubmitted_value)}</td>
            <td class="p-1.5 font-bold ${isNaN(real) ? '' : real <= 0 ? 'text-rose-600' : 'text-emerald-700'}">${money(d.real_value_left)}</td></tr>`;
    }
    function lookupBox(r) {
        const st = r.lookup_status;
        if (!st) return '';
        const ds = lookupByCand.get(r.id) || [];
        let head;
        if (st === 'PENDING' || st === 'RUNNING') head = '<span class="text-amber-700">⏳ جارٍ فحص قرارات المريض على SMC… (تتحدث الصفحة تلقائياً)</span>';
        else if (st === 'ERROR') head = `<span class="text-rose-700">فشل الفحص: ${esc(r.lookup_message || '')}</span>`;
        else head = `<span class="text-gray-600">آخر فحص: ${esc(fmtAnyDate(r.lookup_finished_at))} · ${esc(r.lookup_message || '')}</span>`;
        if (st !== 'DONE' || !ds.length) return `<div class="border rounded-lg p-2 text-xs bg-white">${head}${st === 'DONE' ? ' — لا توجد قرارات.' : ''}</div>`;
        const incl = kindOf(r) === 'PREV_INCLUSIVE';          // same PLAN only: no hormonal/Zoladex overlap for this kind
        const isMine = d => planMatch(r, d, incl);
        const mine = ds.filter(isMine), others = ds.filter(d => !isMine(d));
        const th = '<thead class="bg-gray-50 text-gray-600"><tr><th class="p-1.5 text-right">القرار</th><th class="p-1.5 text-right">الإجراء</th><th class="p-1.5 text-right">الإصدار</th><th class="p-1.5 text-right">الانتهاء</th><th class="p-1.5 text-right">الحالة</th><th class="p-1.5 text-right">القيمة</th><th class="p-1.5 text-right">المتبقي بالموقع</th><th class="p-1.5 text-right">معلّق للتسجيل</th><th class="p-1.5 text-right">المتبقي الحقيقي</th></tr></thead>';
        return `<div class="border rounded-lg p-2 text-xs bg-white space-y-1">
            <div class="flex flex-wrap justify-between gap-2"><b>قرارات المريض على SMC</b>${head}</div>
            ${mine.length ? `<div class="font-semibold text-emerald-800">قرارات سابقة لنفس الخطة / البروتوكول (${mine.length})</div>
              <div class="overflow-x-auto"><table class="w-full">${th}<tbody>${mine.map(d => lookupRow(d, r)).join('')}</tbody></table></div>`
                : (incl ? `<div class="p-2 rounded bg-amber-50 border border-amber-300 text-amber-900">لم يصدر للمريض قرار سابق لنفس الخطة${r.plan_text ? ` («${esc(r.plan_text)}»)` : ''}. الخطاب يشير إلى قرار لخطة أخرى — راجع قرارات المريض أدناه لتتأكد هل أحدها يغطي الخدمة المطلوبة، ثم قرّر: «إغلاق (تم الحل)» إن كان الادعاء صحيحاً، أو «إعادة الطلب كطلب عادي».</div>`
                    : '<div class="text-amber-800">لا يوجد بين قرارات المريض قرار بنفس الخطة أو البروتوكول.</div>')}
            ${others.length ? `<details ${incl && !mine.length ? 'open' : ''}><summary class="cursor-pointer text-gray-600">قرارات أخرى (${others.length})</summary>
              <div class="overflow-x-auto"><table class="w-full">${th}<tbody>${others.map(d => lookupRow(d, r)).join('')}</tbody></table></div></details>` : ''}
            <div class="text-gray-500">«المتبقي الحقيقي» = المتبقي بالموقع − الفواتير المغلقه التي لم تُسجَّل بعد.</div></div>`;
    }

    // refresh the page while a lookup is running (every 15 s, for at most 12 min)
    const anyLookupActive = () => rows.some(r => r.lookup_status === 'PENDING' || r.lookup_status === 'RUNNING');
    // EGRESS FIX: while a lookup runs this used to call loadData() every 15 s - that re-downloads the
    // whole overview (1000 rows, select=*), the inclusive view, every invoice / dose-calc (with its
    // JSON chain) / triage / lookup row and the patients' case history, i.e. up to 48 full page loads
    // per lookup. Now each tick asks ONE tiny question (the lookup_status of just the running
    // entries) and the full reload happens once, when something actually finished.
    async function lookupsChanged() {
        const active = rows.filter(r => r.lookup_status === 'PENDING' || r.lookup_status === 'RUNNING').map(r => r.id);
        if (!active.length) return false;
        const res = await axios.get(
            `${SUPABASE_URL}/rest/v1/decree_topup_overview?select=id,lookup_status&id=in.(${active.join(',')})`,
            { headers: getHeaders() });
        const now = new Map((res.data || []).map(x => [Number(x.id), x.lookup_status]));
        // an entry the view does not return (e.g. it lives only in the inclusive view) -> be safe, reload fully
        if (active.some(id => !now.has(Number(id)))) return true;
        const changed = active.filter(id => { const st = now.get(Number(id)); return st !== 'PENDING' && st !== 'RUNNING'; });
        return changed.length ? changed.map(Number) : false;      // only the finished entries are reloaded
    }
    function schedulePoll() {
        clearTimeout(pollTimer);
        if (!anyLookupActive() || Date.now() > pollUntil) return;
        pollTimer = setTimeout(async () => {
            const s = section();
            if (!s || s.classList.contains('hidden')) return;
            if (document.hidden) { schedulePoll(); return; }          // background tab: no requests at all
            const a = document.activeElement;
            const typing = a && s.contains(a) && /INPUT|TEXTAREA|SELECT/.test(a.tagName);
            try {
                const ch = await lookupsChanged();
                if (ch) { await loadData(ch === true ? undefined : ch); if (!typing) renderList(); }
            } catch (e) { console.warn('[decree-topup] poll', e); }
            schedulePoll();
        }, 30000);
    }
    // starts the workflow for exactly these entries (no ids = the whole queue)
    async function startWorkflow(ids, mode) {
        const body = { action: 'topup_evidence' };
        if (ids && ids.length) { body.candidate_ids = ids.map(Number); if (mode) body.mode = mode; }
        return axios.post(`${FN_URL}/submit-decree-requests`, body, { headers: getHeaders() });
    }
    // invoice kinds: the job first DELETES the entry's stored invoices, then rebuilds them (so wrong old files are replaced)
    const replacesInvoices = r => !!r && kindOf(r) !== 'PREV_REPORT' && kindOf(r) !== 'ID_CARD';
    async function retryEvidenceNow(id) {
        await rpc('topup_retry_evidence', { p_id: Number(id) });
        try {
            await startWorkflow([id], replacesInvoices(byId(id)) ? 'refetch' : '');
            toast('بدأ الطلب لهذه الحالة — حدّث الصفحة بعد دقائق', 'success');
        } catch (e) {
            toast(`أُعيدت للانتظار لكن تعذر بدء التشغيل الآن (${errText(e)}) — سيُنفَّذ في التشغيل الليلي`, 'error');
        }
        pollUntil = Date.now() + 12 * 60 * 1000;
    }
    async function clearInvoices(id) {
        const r = byId(id);
        if (!global.confirm('حذف كل الفواتير المخزنة لهذه الحالة نهائياً؟ (لا يمسّ تقرير القرار السابق). يمكنك بعدها تصحيح أرقام القرارات/الإيصالات وإعادة الطلب.')) return;
        await startWorkflow([id], 'clear');
        toast('بدأ حذف الفواتير — حدّث الصفحة بعد دقيقة', 'success');
        pollUntil = Date.now() + 5 * 60 * 1000;
    }
    async function lookupPatient(id) {
        await rpc('topup_request_lookup', { p_id: Number(id) });
        try {
            await startWorkflow([id]);
            toast('بدأ فحص قرارات المريض — ستظهر النتيجة هنا خلال دقائق', 'success');
        } catch (e) {
            toast(`سُجّل الطلب لكن تعذر بدء التشغيل الآن (${errText(e)}) — سيُنفَّذ في التشغيل الليلي`, 'error');
        }
        pollUntil = Date.now() + 12 * 60 * 1000;
    }
    async function resolveFlagged() {
        const ids = rowsOfKind().filter(isFlagged).map(r => Number(r.id));
        if (!ids.length) return;
        if (!global.confirm(`إغلاق ${ids.length} حالة محلولة؟ ستنتقل إلى تبويب «تم الحل» ويمكن إعادة فتحها.`)) return;
        const n = await rpc('topup_resolve_many', { p_ids: ids, p_note: 'تم الحل تلقائياً — طلب لاحق بقرار نهائي' });
        toast(`تم إغلاق ${typeof n === 'number' ? n : ids.length} حالة`, 'success');
    }

// ─── multi-select + bulk actions ──────────────────────────────────────
    const isOpen = r => !['SUBMITTED', 'RESOLVED', 'WAIT_FOR_EXPIRY', 'DISMISSED'].includes(r.status);
    const isClosedish = r => ['WAIT_FOR_EXPIRY', 'DISMISSED', 'RESOLVED'].includes(r.status);
    const BULKS = [
        { k: 'id-fixed', label: '✔ تم تصحيح البطاقة', ok: r => kindOf(r) === 'ID_CARD' && isOpen(r) && !r.id_fixed_at },
        { k: 'live-check', label: '🔍 فحص الطلبات اليدوية / بطاقة الملف', ok: r => isOpen(r) },
        { k: 'lookup', label: '🔎 فحص قرارات المريض', ok: r => kindOf(r) !== 'ID_CARD' && r.lookup_status !== 'RUNNING' },   // PENDING ones are already queued: pressing just starts the run
        { k: 'retry-ev', label: 'إعادة طلب الفواتير / التقرير', ok: r => kindOf(r) !== 'ID_CARD' && isOpen(r) && r.evidence_status !== 'FETCHING' },
        { k: 'save-counts', label: 'حفظ الدورات المُدخلة', ok: r => isTopupLike(kindOf(r)) && isOpen(r) },
        { k: 'approve-inv', label: 'اعتماد فواتير المراجعة', ok: r => kindOf(r) !== 'ID_CARD' && isOpen(r) && (invoicesByCand.get(r.id) || []).some(i => i.status === 'REVIEW' && i.r2_key) },
        { k: 'create-retry', label: 'إنشاء الطلبات', ok: r => isReady(r) && !r.topup_case_id && !!r.plan_id && !familyBlock(r) },
        { k: 'resolve', label: 'إغلاق (تم الحل)', ok: r => !['SUBMITTED', 'RESOLVED'].includes(r.status) },
        { k: 'release-retry', label: '↻ إلغاء ربط الطلب الملغي', ok: cancelledRetry },
        { k: 'wait', label: 'انتظار انتهاء المدة', ok: r => kindOf(r) === 'TOPUP' && isOpen(r) },           // only «التجديد في نهاية المدة»
        { k: 'dismiss', label: 'استبعاد', ok: isOpen },
        { k: 'reopen', label: 'إعادة فتح', ok: isClosedish }
    ];

    function renderSelBar() {
        const el = section()?.querySelector('#tpSel');
        if (!el) return;
        const keep = el.querySelector('[data-bp]')?.value || '';
        const items = [...selected].map(byId).filter(Boolean);
        const flaggedVisible = visibleIds.map(byId).filter(r => r && isFlagged(r)).length;
        const btn = 'px-3 py-1 rounded border bg-white hover:bg-gray-100';
        let html = `<div class="flex flex-wrap items-center gap-2 text-sm">
            <label class="inline-flex items-center gap-2 px-2 py-1 rounded border bg-white cursor-pointer font-semibold" title="يحدد كل الحالات المعروضة حالياً في الجدول (بحسب الفلاتر والتبويب)">
              <input type="checkbox" id="tpMaster" data-act="sel-master" style="width:18px;height:18px;" ${visibleIds.length ? '' : 'disabled'}>
              تحديد الكل (${visibleIds.length})</label>
            ${flaggedVisible ? `<button data-act="sel-flagged" class="${btn}">تحديد المحلولة تلقائياً (${flaggedVisible})</button>` : ''}
            <button data-act="export-xlsx" ${visibleIds.length ? '' : 'disabled'} class="px-3 py-1 rounded bg-emerald-600 text-white hover:bg-emerald-700 ${visibleIds.length ? '' : 'opacity-50'}" title="يصدّر ما يظهر أمامك الآن (التبويب + الفلاتر + الترتيب) مع التفاصيل المرتبطة، أو المحدد فقط إن وُجد تحديد">📥 تصدير Excel (${items.length || visibleIds.length})</button>
            ${items.length ? `<button data-act="sel-none" class="${btn}">إلغاء التحديد</button><b class="text-indigo-700">المحدد: ${items.length}</b>` : '<span class="text-xs text-gray-500">علّم الحالات (☑) لتنفيذ إجراء واحد عليها كلها</span>'}</div>`;
        if (items.length) {
            const acts = BULKS.map(b => [b, items.filter(b.ok).length]).filter(([, n]) => n > 0)
                .map(([b, n]) => `<button data-act="bulk" data-b="${b.k}" class="px-3 py-1 rounded bg-indigo-600 text-white hover:bg-indigo-700">${b.label} (${n})</button>`).join('');
            const nProto = items.filter(r => isOpen(r) && isTopupLike(kindOf(r))).length;
            const proto = nProto ? `<span class="inline-flex items-center gap-1"><select data-bp class="border rounded px-2 py-1 bg-white"><option value="">البروتوكول…</option>${protocols.map(p => `<option value="${esc(p.protocol_key)}" ${p.protocol_key === keep ? 'selected' : ''}>${esc(p.label_ar)}</option>`).join('')}</select>
                <button data-act="bulk" data-b="proto" class="px-3 py-1 rounded bg-indigo-600 text-white hover:bg-indigo-700">تعيين (${nProto})</button></span>` : '';
            html += `<div class="flex flex-wrap items-center gap-2 mt-2">${acts}${proto}</div>`;
        }
        el.innerHTML = `<div class="p-2 rounded-xl border bg-white ${items.length ? 'border-indigo-300 shadow' : ''}" style="position:sticky;top:0;z-index:20;">${html}</div>`;
        const m = el.querySelector('#tpMaster');
        if (m) {
            const nSel = visibleIds.filter(i => selected.has(i)).length;
            m.checked = visibleIds.length > 0 && nSel === visibleIds.length;
            m.indeterminate = nSel > 0 && nSel < visibleIds.length;
        }
    }

    async function bulkEach(items, fn) {
        let ok = 0, skip = 0;
        const errs = [];
        for (const r of items) {
            try { (await fn(r)) === 'skip' ? skip++ : ok++; }
            catch (e) { errs.push(`${r.patient_name || r.id}: ${errText(e)}`); }
        }
        if (errs.length) console.warn('[decree-topup] bulk errors', errs);
        return { ok, skip, errs };
    }

    // BULK FIX: one server call for the whole selection. Falls back to the old one-by-one calls only if the
    // SQL function topup_request_lookup_many has not been created yet.
    async function lookupMany(items) {
        const todo = items.filter(r => r.lookup_status !== 'PENDING').map(r => Number(r.id));
        const already = items.length - todo.length;                 // already queued -> no new request needed
        if (!todo.length) return { ok: already, skip: 0, errs: [] };
        try {
            await rpc('topup_request_lookup_many', { p_ids: todo });
            return { ok: items.length, skip: 0, errs: [] };
        } catch (e) {
            if (e && e.response && e.response.status === 404) {
                const r = await bulkEach(items, x => (x.lookup_status === 'PENDING' ? 'ok' : rpc('topup_request_lookup', { p_id: Number(x.id) })));
                return r;
            }
            return { ok: 0, skip: 0, errs: [errText(e)] };
        }
    }

    async function doBulk(k) {
        if (busy) return;
        const def = BULKS.find(b => b.k === k) || { label: 'تعيين البروتوكول', ok: r => isOpen(r) && isTopupLike(kindOf(r)) };
        const items = [...selected].map(byId).filter(r => r && def.ok(r));
        if (!items.length) return toast('لا توجد حالات مناسبة لهذا الإجراء ضمن المحدد', 'error');
        const notFit = selected.size - items.length;
        let arg = null;
        if (k === 'proto') {
            arg = section().querySelector('[data-bp]')?.value;
            if (!arg) return toast('اختر البروتوكول أولاً', 'error');
        } else if (k === 'wait') {
            arg = global.prompt('انتظار حتى تاريخ (YYYY-MM-DD) — اتركه فارغاً بلا تاريخ:', '');
            if (arg === null) return;
            if (arg && !/^\d{4}-\d{2}-\d{2}$/.test(arg.trim())) return toast('صيغة التاريخ غير صحيحة', 'error');
            arg = arg.trim() || null;
        } else if (k === 'id-fixed') {
            arg = global.prompt('ملاحظة (اختياري) — مثال: تم استبدال البطاقة بصورة واضحة:', '');
            if (arg === null) return;
        } else if (k === 'dismiss' || k === 'resolve') {
            arg = global.prompt(k === 'dismiss' ? 'سبب الاستبعاد (اختياري):' : 'ملاحظة الإغلاق (اختياري):', '');
            if (arg === null) return;
        }
        const queuedN = k === 'lookup' ? items.filter(r => r.lookup_status === 'PENDING').length : 0;
        const warn = k === 'lookup' && queuedN ? `\n\n${queuedN} منها مسجّلة بالانتظار بالفعل — سيبدأ التشغيل لمعالجة الجميع (سيُشغَّل للحالات المحددة فقط).`
            : k === 'approve-inv' ? '\n\nتنبيه: الاعتماد يعني أنك راجعت الفواتير / التقارير فعلاً.'
            : k === 'id-fixed' ? '\n\nتنبيه: اضغط فقط بعد استبدال صورة البطاقة فعلاً في مستندات المريض.'
            : k === 'create-retry' ? '\n\nسيتم إنشاء طلب جديد لكل حالة، وتُتخطى الحالات التي لها طلب مكرر.' : '';
        if (!global.confirm(`${def.label}: ${items.length} حالة${notFit ? ` (تخطّي ${notFit} غير مناسبة لهذا الإجراء)` : ''}. متابعة؟${warn}`)) return;

        busy = true;
        try {
            let res;
            if (k === 'resolve') {
                const n = await rpc('topup_resolve_many', { p_ids: items.map(r => Number(r.id)), p_note: arg || null });
                res = { ok: typeof n === 'number' ? n : items.length, skip: 0, errs: [] };
            } else if (k === 'lookup') {
                res = await lookupMany(items);   // ONE request for the whole selection (was one request per patient)
                if (res.ok) {
                    try { await startWorkflow(items.map(r => Number(r.id))); pollUntil = Date.now() + 12 * 60 * 1000; }
                    catch (e) { toast(`سُجّلت الطلبات لكن تعذر بدء التشغيل الآن (${errText(e)}) — سيُنفَّذ في التشغيل الليلي`, 'error'); }
                }
            } else if (k === 'live-check') {
                await liveCheck(items.map(r => r.id));
                res = { ok: items.length, skip: 0, errs: [] };
            } else if (k === 'id-fixed') {
                res = await bulkEach(items, r => rpc('topup_mark_id_fixed', { p_id: Number(r.id), p_note: arg || null }));
            } else if (k === 'retry-ev') {
                res = await bulkEach(items, r => rpc('topup_retry_evidence', { p_id: Number(r.id) }));
                if (res.ok) {
                    try {
                        const inv = items.filter(replacesInvoices).map(r => Number(r.id));
                        const rest = items.filter(r => !replacesInvoices(r)).map(r => Number(r.id));
                        if (inv.length) await startWorkflow(inv, 'refetch');
                        if (rest.length) await startWorkflow(rest);
                    } catch (e) { toast('أُعيدت للانتظار — اضغط «تشغيل الطلب الآن»', 'info'); }
                }
            } else if (k === 'approve-inv') {
                res = await bulkEach(items, async r => {
                    for (const i of (invoicesByCand.get(r.id) || []).filter(x => x.status === 'REVIEW' && x.r2_key))
                        await rpc('topup_approve_invoice', { p_invoice_id: Number(i.id) });
                });
            } else if (k === 'create-retry') {
                res = await bulkEach(items, async r => ((await createRetry(r.id, true)) === 'created' ? 'ok' : 'skip'));
            } else if (k === 'release-retry') {
                const n = await rpc('topup_release_cancelled_many', { p_ids: items.map(r => Number(r.id)), p_note: null });
                res = { ok: typeof n === 'number' ? n : items.length, skip: 0, errs: [] };
            } else if (k === 'wait') {
                res = await bulkEach(items, r => rpc('topup_wait_for_expiry', { p_id: Number(r.id), p_until: arg }));
            } else if (k === 'dismiss') {
                res = await bulkEach(items, r => rpc('topup_dismiss', { p_id: Number(r.id), p_reason: arg || null }));
            } else if (k === 'reopen') {
                releaseAuto(items.map(r => Number(r.id)));
                res = await bulkEach(items, r => (dupClosed(r) || familyClosed(r))
                    ? rpc('topup_dedupe_unlock', { p_id: Number(r.id) }).then(x => { lockedIds.add(Number(r.id)); return x; })
                    : rpc('topup_reopen', { p_id: Number(r.id) }));
            } else if (k === 'proto') {
                res = await bulkEach(items, r => rpc('topup_set_protocol', { p_id: Number(r.id), p_protocol: arg }));
            } else if (k === 'save-counts') {
                res = await bulkEach(items, async r => {
                    const recv = field(r.id, 'recv')?.value, rem = field(r.id, 'rem')?.value;
                    if (recv === undefined || recv === '' || rem === '' || Number(recv) < 0 || Number(rem) < 0) return 'skip';
                    await rpc('topup_set_counts', { p_id: Number(r.id), p_received: Number(recv), p_remaining: Number(rem) });
                });
            }
            toast(`${def.label}: تم ${res.ok}${res.skip ? ` · تخطّي ${res.skip}` : ''}${res.errs.length ? ` · فشل ${res.errs.length}` : ''}`, res.errs.length ? 'error' : 'success');
            if (res.errs.length) toast(res.errs[0], 'error');
            selected.clear();
        } catch (e) {
            toast(`${def.label}: ${errText(e)}`, 'error');
        } finally {
            busy = false;
        }
        await refresh(false, items.map(r => Number(r.id)));
    }

    // ─── actions ─────────────────────────────────────────────────────────
    const field = (id, f) => section()?.querySelector(`[data-f="${f}"][data-id="${id}"]`);

    async function run(label, fn, okMsg) {
        if (busy) return;
        busy = true;
        const ids = touched;                                   // only the clicked entry is reloaded, not the whole page
        try {
            await fn();
            if (okMsg) toast(okMsg, 'success');
            await refresh(false, ids);
        } catch (e) {
            toast(`${label}: ${errText(e)}`, 'error');
        } finally {
            busy = false;
        }
    }

    async function openInvoice(invId) {
        try {
            const res = await axios.post(`${FN_URL}/topup-invoice-url`, { invoice_id: Number(invId) }, { headers: getHeaders() });
            if (res.data?.url) global.open(res.data.url, '_blank', 'noopener');
            else toast('تعذر الحصول على رابط الفاتورة', 'error');
        } catch (e) { toast(`تعذر فتح الفاتورة: ${errText(e)}`, 'error'); }
    }

    // again = RESUBMISSION: the request already sent for this letter got an admin letter again -> file a NEW request (same plan),
    // keep the old one in the history (topup_relink_case, migration 16) and track the new one from scratch.
    async function createRetry(id, bulk, plain, force, again) {
        const r = byId(id);
        const forced = !!force && idCardWaiting(r || {});
        if (!r || !(isReady(r) || (plain && canPlain(r)) || forced || again)) return bulk ? 'skip' : toast('الحالة غير جاهزة بعد', 'error');
        // v10: never a second request for a duplicate letter, an already-served plan, or a plan that has a request still pending
        if (!again) {
            const why = familyBlock(r);
            if (why) return bulk ? 'skip' : toast(why, 'error');
        }
        const attemptNo = attemptsOf(r).length + 1;
        if (forced && !global.confirm(`⚠ تنبيه (لن يمنع إنشاء الطلب):\n${ID_CARD_WARNING}\n\nإنشاء طلب جديد للمريض ${r.patient_name} رغم ذلك؟`)) return;
        if (!r.plan_id) return bulk ? 'skip' : toast('الطلب الأصلي بخطة مخصصة — أنشئ طلب التجديد يدوياً من وحدة تسجيل الطلبات ثم اربطه', 'error');
        if (!bulk && !forced && !again && !global.confirm(plain ? `لا يوجد قرار سابق لنفس الخطة. سيتم إنشاء طلب عادي للمريض ${r.patient_name} بدون فواتير مرفقة. متابعة؟`
            : `سيتم إنشاء طلب قرار جديد للمريض ${r.patient_name} بنفس الخطة. متابعة؟`)) return;

        const src = (await axios.get(`${SUPABASE_URL}/rest/v1/decree_request_cases?select=*&id=eq.${r.source_case_id}&limit=1`,
            { headers: getHeaders() })).data?.[0];
        if (!src) throw new Error('تعذر قراءة بيانات الطلب الأصلي');
        const unit = r.unit_word_ar || 'دورة';
        const kind = kindOf(r);
        const plainTopup = isContinuous(r) || isNoPrevious(r) || kind === 'PREV_INCLUSIVE';      // no "received / remaining" wording for continuous regimens or when there is no previous decree
        let notes = plainTopup && kind === 'PREV_INCLUSIVE' ? `القرار السابق شامل (الطلب المرفوض #${r.request_number})`
            : plainTopup && kind === 'TOPUP' ? `تجديد في نهاية المدة (الطلب المرفوض #${r.request_number})`
            : kind === 'PREV_REPORT' ? `استيفاء خطاب إداري: إرفاق القرار السابق (الطلب المرفوض #${r.request_number})`
            : kind === 'ID_CARD' ? `استيفاء خطاب إداري: تم تصحيح صورة بطاقة الرقم القومي (الطلب المرفوض #${r.request_number})`
            : kind === 'PREV_INCLUSIVE' ? `القرار السابق شامل — ${unit} مستلمة: ${r.cycles_received}، متبقية: ${r.cycles_remaining} (الطلب المرفوض #${r.request_number})`
            : `تجديد في نهاية المدة — ${unit} مستلمة: ${r.cycles_received}، متبقية: ${r.cycles_remaining} (الطلب المرفوض #${r.request_number})`;
        if (again) notes = `إعادة تقديم رقم ${attemptNo} بعد خطاب إداري على الطلب المرتبط #${r.topup_case_id} — ${notes}`;
        let body = {
            p_patient_id: Number(r.patient_id),
            p_treatment_plan_id: Number(r.plan_id),
            p_tumor_type: src.tumor_type ?? null,
            p_tumor_type_custom: src.tumor_type_custom ?? null,
            p_diagnosis_code: src.diagnosis_code ?? null,
            p_notes: notes,
            p_website_request_id: null,
            p_custom_plan_name: null, p_custom_website_plan_name: null, p_custom_website_protocol_code: null,
            p_custom_full_value: null, p_custom_cycle_category: null,
            p_needs_document_update: false,
            p_submitted_by: global.currentUsername || null
        };
        let res = await rpc('create_decree_request_case_v2', body);
        if (res?.duplicate) {
            if (bulk) return 'duplicate';
            if (!global.confirm(`يوجد طلب سابق لنفس المريض والخطة (حالة #${res.case_id}). إنشاء طلب جديد رغم ذلك؟`)) return;
            res = await rpc('create_decree_request_case_v2', { ...body, p_force_duplicate: true });
        }
        if (!res?.case_id || res?.duplicate) throw new Error('لم يتم إنشاء طلب التجديد (مكرر)');
        if (plain && !isInclNoPrev(r)) {
            // evidence did not come back as «no previous decree» (e.g. FAILED): linking would leave the letter «incomplete» for the send gate, so the letter is closed instead
            await rpc('topup_resolve', { p_id: Number(id), p_note: `أُعيد الطلب كطلب عادي — طلب #${res.case_id} (لا يوجد قرار سابق لنفس الخطة)` });
        } else {
            await rpc('topup_link_case', { p_id: Number(id), p_case_id: Number(res.case_id) });
        }
        if (bulk) return 'created';
        toast(`تم إنشاء الطلب #${res.case_id}${plain && !isInclNoPrev(r) ? ' وأُغلق الخطاب' : ' وربطه'}. أرسله من وحدة إرسال طلبات SMC${forced ? ' — سيظهر لك التنبيه هناك ويكفي أن توافق عليه' : ''}.`, 'success');
    }

    async function fetchNow() {
        try {
            const res = await axios.post(`${FN_URL}/submit-decree-requests`, { action: 'topup_evidence' }, { headers: getHeaders() });
            toast(res.data?.message || 'تم بدء الطلب', 'success');
        } catch (e) { toast(`تعذر بدء الطلب: ${errText(e)}`, 'error'); }
    }

    // ─── Excel export ─────────────────────────────────────────────────────
    // Exports EXACTLY what is on screen in the current kind / tab / chip / filters / sort (same order),
    // or only the ticked entries when some are selected. One workbook, several sheets, all linked by «رقم الإدخال».
    const STATUS_AR = {
        DETECTED: 'تم الرصد', NEEDS_COUNTS: 'بحاجة لعدد الدورات', READY: 'جاهز', SUBMITTED: 'تم إرسال الطلب',
        RESOLVED: 'تم الحل', WAIT_FOR_EXPIRY: 'مؤجل — انتظار انتهاء المدة', DISMISSED: 'مستبعد'
    };
    const DOC_KIND_AR = { PREV_REPORT: 'تقرير القرار السابق', ID_CARD_NEW: 'ورقة بطاقة من الأرشيف' };
    let xlsxPromise = null;
    function loadXlsx() {
        if (global.XLSX) return Promise.resolve(global.XLSX);
        if (xlsxPromise) return xlsxPromise;
        xlsxPromise = new Promise((resolve, reject) => {
            const sc = document.createElement('script');
            sc.src = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';
            sc.onload = () => (global.XLSX ? resolve(global.XLSX) : reject(new Error('مكتبة Excel غير متاحة')));
            sc.onerror = () => { xlsxPromise = null; reject(new Error('تعذر تحميل مكتبة Excel (تحقق من الاتصال)')); };
            document.head.appendChild(sc);
        });
        return xlsxPromise;
    }
    const xc = v => (v === null || v === undefined) ? '' : (typeof v === 'string' && v.length > 32000 ? v.slice(0, 32000) : v);
    const xd = v => fmtAnyDate(v) || '';
    const xlist = a => (Array.isArray(a) ? a.filter(x => x !== null && x !== undefined && x !== '').join(' ، ') : '');
    function workState(r) {
        if (cancelledRetry(r)) return 'الطلب المرتبط أُلغي — أعد الطلب';
        if (waitingReady(r)) return 'طلب جاهز للإرسال (لم يتم إرساله بعد)';
        const why = coveredReason(r);
        if (why) return 'سبق التعامل معها: ' + (COVER_AR[why] || why);
        if (enoughValue(r)) return 'قيمة كافية للصرف';
        if (isFlagged(r)) return 'يبدو أنها حُلّت (طلب لاحق بقرار نهائي)';
        return '';
    }
    function matchLabel(d, r) {
        return d.match_kind === 'PLAN' ? 'نفس الخطة' : d.match_kind === 'PROTOCOL' ? 'نفس البروتوكول' : famSame(r.plan_text, d.description) ? 'نفس عائلة الخطة' : overlapKind(r, d) ? 'قرار متداخل' : '';
    }
    function makeSheet(X, headers, data) {
        const ws = X.utils.aoa_to_sheet([headers, ...data]);
        ws['!cols'] = headers.map((h, i) => {
            let w = String(h).length;
            for (const row of data) w = Math.max(w, Math.min(String(row[i] ?? '').split('\n')[0].length, 60));
            return { wch: Math.min(Math.max(w + 2, 8), 60) };
        });
        if (data.length) ws['!autofilter'] = { ref: X.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: data.length, c: headers.length - 1 } }) };
        return ws;
    }
    async function exportExcel() {
        const ids = selected.size ? visibleIds.filter(i => selected.has(i)) : visibleIds;
        const list = ids.map(byId).filter(Boolean);
        if (!list.length) return toast('لا توجد حالات لتصديرها في هذا العرض', 'error');
        // the export links invoices / decrees / history: load them for the entries not in memory yet (100 per read)
        try { while (await ensureHeavy(list)) { /* loops until every entry is loaded */ } } catch (e) { console.warn('[decree-topup] export load', e); }
        let X;
        try { X = await loadXlsx(); } catch (e) { return toast(errText(e), 'error'); }
        try {
            const tab = curTabs().find(t => t.key === activeTab);
            const tabLabel = tab ? tab.label : activeTab;
            const kindLabel = KINDS[activeKind].label;

            // 1) main sheet — one row per entry
            const H1 = ['رقم الإدخال', 'المجموعة', 'التبويب', 'اسم المريض', 'الرقم القومي', 'رقم ملف المريض', 'رقم الطلب المرفوض', 'الخطة',
                'البروتوكول', 'الحالة', 'موقف العمل', 'حالة الفواتير / التقرير', 'ملاحظة الاستخراج', 'وحدة العد', 'مستلمة (محفوظة)', 'متبقية (محفوظة)',
                'مستلمة (تلقائي)', 'معتمدة (تلقائي)', 'متبقية (تلقائي)', 'نمط الصرف', 'متوسط قيمة الجرعة', 'تاريخ الطلب', 'تاريخ استلام الخطاب', 'تاريخ رصد النظام',
                'القرار السابق في الخطاب', 'تاريخ القرار السابق', 'طلب التجديد المرتبط', 'حالة الطلب المرتبط', 'نتيجة الطلب المتابَع',
                'آخر فحص للقرارات', 'نتيجة فحص القرارات', 'عدد الطلبات اليدوية المعلّقة', 'عدد الفواتير', 'انتظار حتى', 'ملاحظات', 'نص الخطاب الإداري',
                'عائلة الخطة (مجمّعة)', 'الإدخال الأحدث لنفس الخطة'];
            const D1 = list.map(r => {
                const dc = doseByCand.get(r.id) || {};
                const tracked = ['SUBMITTED', 'RESOLVED'].includes(r.status) && trackedCaseId(r) ? trackOutcome(trackedCase(r), r).label : '';
                return [r.id, KINDS[kindOf(r)].label, tabLabel, r.patient_name, r.national_id, r.patient_file_number, r.request_number, r.plan_text,
                    r.protocol_label_ar || (isTopupLike(kindOf(r)) ? 'بدون بروتوكول' : ''), STATUS_AR[r.status] || r.status, workState(r),
                    EVIDENCE_AR[r.evidence_status] || r.evidence_status, r.evidence_message, r.unit_word_ar || 'دورة', r.cycles_received, r.cycles_remaining,
                    dc.received, dc.supposed_known ? dc.supposed : '', dc.remaining, dc.pattern === 'weekly' ? 'أسبوعي' : dc.pattern === '3-weekly' ? 'كل 3 أسابيع' : dc.pattern,
                    dc.avg_dose_value != null ? Number(dc.avg_dose_value) : '', xd(reqDate(r)), xd(letterDate(r)), xd(r.detected_at),
                    r.letter_prev_decree, xd(r.letter_prev_decree_date), r.topup_case_id, r.topup_case_status, tracked,
                    xd(r.lookup_finished_at), r.lookup_status === 'ERROR' ? 'فشل: ' + (r.lookup_message || '') : r.lookup_message, manualOf(r).length,
                    (invoicesByCand.get(r.id) || []).length, xd(r.wait_until), r.notes, r.letter_text,
                    planFamily(r.plan_text), (famOf(r) || {}).leadId || ''].map(xc);
            });

            // 2) invoices / documents
            const H2 = ['رقم الإدخال', 'اسم المريض', 'نوع الملف', 'رقم القرار', 'رقم الإيصال', 'الحالة', 'مصدر التوقيع', 'عدد الصفحات', 'ملاحظة'];
            const D2 = [];
            for (const r of list) for (const i of (invoicesByCand.get(r.id) || []))
                D2.push([r.id, r.patient_name, DOC_KIND_AR[i.doc_kind] || 'فاتورة موقّعة', i.decree_number, i.receipt_id, INV_AR[i.status] || i.status,
                    i.signed_source === 'rendered_fallback' ? 'موقّعة آلياً' : i.signed_source, i.page_count, i.message].map(xc));

            // 3) the patient's decrees read from SMC
            const H3 = ['رقم الإدخال', 'اسم المريض', 'رقم القرار', 'الإجراء', 'نوع التطابق', 'تاريخ الإصدار', 'تاريخ الانتهاء', 'عدد الأيام', 'الحالة', 'ملاحظة',
                'القيمة', 'المتبقي بالموقع', 'معلّق للتسجيل', 'المتبقي الحقيقي'];
            const D3 = [];
            for (const r of list) for (const d of (lookupByCand.get(r.id) || []))
                D3.push([r.id, r.patient_name, d.decree_number, d.description, matchLabel(d, r), xd(d.decree_date), xd(d.expiry_date), d.due_days,
                    d.open_text || (d.is_open ? 'مفتوح' : 'مغلق'), d.flag === 'expired' ? 'تجاوز المدة' : d.flag === 'stopped' ? 'موقوف' : '',
                    d.decree_value, d.value_left_website, d.pending_unsubmitted_value, d.real_value_left].map(v => xc(v === '' ? '' : (/^-?\d+(\.\d+)?$/.test(String(v)) && typeof v === 'string' ? Number(v) : v))));

            // 4) dose chain: dispensing dates behind every dose
            const H4 = ['رقم الإدخال', 'اسم المريض', 'رقم القرار', 'الجرعات المعتمدة', 'تواريخ الصرف المفوترة', 'صرف غير مفوتر (تاريخ — قيمة)'];
            const D4 = [];
            for (const r of list) {
                const dc = doseByCand.get(r.id);
                for (const d of (dc && Array.isArray(dc.chain) ? dc.chain : []))
                    D4.push([r.id, r.patient_name, d.decree_number, d.authorised, (d.invoice_dates || []).map(xd).join(' ، '),
                        (d.unbilled || []).map(x => `${xd(x.date) || 'بلا تاريخ'}${x.value != null ? ' — ' + x.value : ''}`).join(' ، ')].map(xc));
            }

            // 5) later requests of the same patient (live SMC status)
            const H5 = ['رقم الإدخال', 'اسم المريض', 'رقم الطلب (حالة)', 'تاريخ الطلب', 'الخطة', 'الحالة على SMC', 'طلب التجديد؟', 'نص الخطاب الإداري'];
            const D5 = [];
            for (const r of list) for (const o of (followupsByCand.get(r.id) || []))
                D5.push([r.id, r.patient_name, o.case_id, xd(o.created_at), o.plan_name, statusLabel(o),
                    Number(r.topup_case_id) === o.case_id ? 'نعم' : '', isLetter(o) ? (o.response_text || '') : ''].map(xc));

            // 6) manual requests filed on the SMC website
            const H6 = ['رقم الإدخال', 'اسم المريض', 'رقم الطلب اليدوي', 'تاريخ الطلب', 'الحالة الحالية', 'الخطة المكتوبة'];
            const D6 = [];
            for (const r of list) for (const m of manualOf(r))
                D6.push([r.id, r.patient_name, m.request_number, xd(m.request_date), m.status_raw, m.plan_text].map(xc));

            const wb = X.utils.book_new();
            wb.Workbook = { Views: [{ RTL: true }] };
            X.utils.book_append_sheet(wb, makeSheet(X, H1, D1), 'الحالات');
            if (D2.length) X.utils.book_append_sheet(wb, makeSheet(X, H2, D2), 'الفواتير والملفات');
            if (D3.length) X.utils.book_append_sheet(wb, makeSheet(X, H3, D3), 'قرارات المريض');
            if (D4.length) X.utils.book_append_sheet(wb, makeSheet(X, H4, D4), 'تواريخ الصرف');
            if (D5.length) X.utils.book_append_sheet(wb, makeSheet(X, H5, D5), 'طلبات لاحقة');
            if (D6.length) X.utils.book_append_sheet(wb, makeSheet(X, H6, D6), 'طلبات يدوية');
            const info = [['المجموعة', kindLabel], ['التبويب', tabLabel], ['عدد الحالات', list.length],
                ['نطاق التصدير', selected.size ? 'الحالات المحددة فقط' : 'كل المعروض (بحسب الفلاتر والترتيب)'],
                ['بحث', F.q], ['تاريخ الطلب', [F.reqFrom, F.reqTo].filter(Boolean).join(' → ')], ['تاريخ الخطاب', [F.letFrom, F.letTo].filter(Boolean).join(' → ')],
                ['الترتيب', SORTS[sortKey][0]], ['تاريخ التصدير', new Date().toLocaleString('en-GB')]];
            X.utils.book_append_sheet(wb, X.utils.aoa_to_sheet(info), 'معلومات التصدير');
            X.writeFile(wb, `decree_topup_${activeKind}_${activeTab}_${new Date().toISOString().slice(0, 10)}.xlsx`);
            toast(`تم تصدير ${list.length} حالة إلى Excel`, 'success');
        } catch (e) {
            console.error('[decree-topup] export failed', e);
            toast(`تعذر التصدير: ${errText(e)}`, 'error');
        }
    }

    function onClick(ev) {
        const el = ev.target.closest('[data-act]');
        if (!el) return;
        const act = el.dataset.act, id = el.dataset.id;
        touched = id ? [Number(id)] : null;
        switch (act) {
            case 'kind': activeKind = el.dataset.kind; selected.clear(); activeTab = curTabs()[0].key; trackFilter = 'all'; coverFilter = 'all'; listLimit = PAGE; return render();
            case 'tab': activeTab = el.dataset.tab; listLimit = PAGE; return renderList();
            case 'id-fix': return run('تصحيح البطاقة', () => rpc('topup_mark_id_fixed', { p_id: Number(id), p_note: (field(id, 'idnote')?.value || '').trim() || null }), 'تم — الطلب جاهز للإرسال من جديد');
            case 'live-check': return liveCheck([id]);
            case 'manual-ignore':
                if (!global.confirm(`تجاهل الطلب ${el.dataset.num} لهذا الخطاب؟ استخدمه فقط إذا كان لا يخص هذه الخطة أو لم يعد معلّقاً.`)) return;
                return run('التجاهل', () => rpc('topup_manual_ignore', { p_id: Number(id), p_request_number: String(el.dataset.num) }), 'تم تجاهل الطلب لهذا الخطاب');
            case 'id-reject':
                if (!global.confirm('الورقة المستخرجة ليست بطاقة رقم قومي سارية؟ سيعود الطلب إلى «بانتظار بطاقة سارية جديدة» ولن تُقترح هذه الورقة مرة أخرى.')) return;
                return run('الرفض', () => rpc('topup_idcard_reject', { p_id: Number(id), p_note: null }), 'عاد الطلب إلى انتظار بطاقة سارية جديدة');
            case 'id-unfix': return run('التراجع', () => rpc('topup_unmark_id_fixed', { p_id: Number(id) }), 'تم التراجع عن التصحيح');
            case 'set-kind': {
                const k = field(id, 'kind')?.value;
                if (!k || k === kindOf(byId(id))) return toast('اختر مجموعة مختلفة', 'error');
                if (!global.confirm(`نقل هذا الخطاب إلى «${KINDS[k].label}»؟ سيُعاد حساب حالته.`)) return;
                return run('النقل', () => rpc('topup_set_kind', { p_id: Number(id), p_kind: k }), 'تم النقل');
            }
            case 'refresh': return refresh(true);
            case 'sync-id': return syncIdCardsNow();
            case 'fetch-now': return fetchNow();
            case 'export-xlsx': return exportExcel();
            case 'toggle-letter': {
                const t = document.getElementById(el.dataset.target);
                if (t) t.style.display = t.style.display === 'none' ? 'block' : 'none';
                return;
            }
            case 'open-inv': return openInvoice(el.dataset.inv);
            case 'open-pf': return window.PatientFiles ? window.PatientFiles.go(el.dataset.nid, 'ID_CARD') : toast('وحدة ملف المريض غير محمّلة.', 'error');
            case 'approve-inv':
                if (!global.confirm('اعتماد هذه الفاتورة بعد مراجعتها؟')) return;
                return run('الاعتماد', () => rpc('topup_approve_invoice', { p_invoice_id: Number(el.dataset.inv) }), 'تم اعتماد الفاتورة');
            case 'dose-review':
                return run('مراجعة العدد', () => rpc('topup_dose_mark_reviewed', { p_id: Number(id) }), 'تمت المراجعة — يمكن إرسال الطلب');
            case 'save-counts': {
                const recv = field(id, 'recv')?.value, rem = field(id, 'rem')?.value;
                if (recv === '' || rem === '' || Number(recv) < 0 || Number(rem) < 0) return toast('أدخل رقمين صحيحين (٠ أو أكثر)', 'error');
                return run('حفظ الدورات', () => rpc('topup_set_counts', { p_id: Number(id), p_received: Number(recv), p_remaining: Number(rem) }), 'تم حفظ عدد الدورات');
            }
            case 'save-proto': {
                const p = field(id, 'proto')?.value;
                if (!p) return toast('اختر البروتوكول', 'error');
                return run('حفظ البروتوكول', () => rpc('topup_set_protocol', { p_id: Number(id), p_protocol: p }), 'تم حفظ البروتوكول');
            }
            case 'save-mdec':
                return run('حفظ القرارات', () => rpc('topup_set_manual_decrees', { p_id: Number(id), p_numbers: parseList(field(id, 'mdec')?.value) }), 'تم الحفظ — سيُعاد الطلب');
            case 'save-mrec':
                return run('حفظ الإيصالات', () => rpc('topup_set_manual_receipts', { p_id: Number(id), p_receipts: parseList(field(id, 'mrec')?.value) }), 'تم الحفظ — سيُعاد الطلب');
            case 'clear-inv':
                return run('حذف الفواتير', () => clearInvoices(id));
            case 'retry-ev':
                return run('إعادة الطلب', () => retryEvidenceNow(id));
            case 'create-retry': return run('إنشاء الطلب', () => createRetry(id));
            case 'create-plain': return run('إنشاء الطلب', () => createRetry(id, false, true));
            case 'create-anyway': return run('إنشاء الطلب', () => createRetry(id, false, false, true));
            case 'unlink':
                if (!global.confirm('فك ربط طلب التجديد بهذه الحالة؟')) return;
                return run('فك الربط', () => rpc('topup_unlink_case', { p_id: Number(id) }), 'تم فك الربط');
            case 'wait': {
                const d = global.prompt('انتظار حتى تاريخ (YYYY-MM-DD) — اتركه فارغاً بلا تاريخ:', '');
                if (d === null) return;
                if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d.trim())) return toast('صيغة التاريخ غير صحيحة', 'error');
                return run('الانتظار', () => rpc('topup_wait_for_expiry', { p_id: Number(id), p_until: d.trim() || null }), 'تم النقل إلى المؤجل');
            }
            case 'dismiss': {
                const reason = global.prompt('سبب الاستبعاد (اختياري):', '');
                if (reason === null) return;
                return run('الاستبعاد', () => rpc('topup_dismiss', { p_id: Number(id), p_reason: reason || null }), 'تم الاستبعاد');
            }
            case 'auto-toggle':
                autoOn = !!el.checked;
                try { localStorage.setItem(AUTO_ON_KEY, autoOn ? '1' : '0'); } catch (e) { /* ignore */ }
                toast(autoOn ? 'الإغلاق التلقائي مفعّل' : 'الإغلاق التلقائي متوقف', 'success');
                if (autoOn) autoSweep().catch(e => console.warn('[decree-topup] auto-sweep', e));
                return;
            case 'copy-nid': {
                const v = el.dataset.value || '';
                if (!v) return;
                if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(v).then(() => toast('تم نسخ الرقم القومي', 'success')).catch(() => toast('تعذر نسخ الرقم القومي', 'error'));
                else toast('النسخ التلقائي غير متاح في هذا المتصفح', 'error');
                return;
            }
            case 'sel': {
                const n = Number(id);
                el.checked ? selected.add(n) : selected.delete(n);
                el.closest('.border.rounded-xl')?.classList.toggle('ring-2', el.checked);
                el.closest('.border.rounded-xl')?.classList.toggle('ring-indigo-400', el.checked);
                return renderSelBar();
            }
            case 'sel-master':
                el.checked ? visibleIds.forEach(i => selected.add(i)) : visibleIds.forEach(i => selected.delete(i));
                return renderList();
            case 'sel-all': visibleIds.forEach(i => selected.add(i)); return renderList();
            case 'sel-flagged': visibleIds.map(byId).filter(r => r && isFlagged(r)).forEach(r => selected.add(r.id)); return renderList();
            case 'sel-none': selected.clear(); return renderList();
            case 'bulk': return doBulk(el.dataset.b);
            case 'reset-filters':
                Object.assign(F, FILTER_DEFAULTS);
                sortKey2 = '';
                return render();
            case 'track-filter': trackFilter = el.dataset.k; listLimit = PAGE; return renderList();
            case 'release-retry':
                return run('إلغاء الربط', () => rpc('topup_release_cancelled', { p_id: Number(id) }), 'أُلغي الربط — عادت الحالة إلى قوائم العمل');
            case 'redo-retry':
                if (!global.confirm('سيُفك الربط بالطلب الملغي ويُنشأ طلب جديد بنفس الخطة. متابعة؟')) return;
                return run('إعادة الطلب', async () => {
                    await rpc('topup_release_cancelled', { p_id: Number(id) });
                    await loadData([Number(id)]);
                    const out = await createRetry(id, true);     // bulk mode = no second confirmation
                    if (out === 'created') toast('أُنشئ طلب جديد وربط بالخطاب — أرسله من وحدة إرسال طلبات SMC', 'success');
                    else if (out === 'duplicate') toast('أُلغي الربط، لكن يوجد طلب مكرر لنفس الخطة — أنشئ الطلب يدوياً بعد مراجعته', 'info');
                    else toast('أُلغي الربط وعادت الحالة للقائمة — لم تصبح «جاهزة» بعد، أكمل الأعداد/الفواتير ثم أنشئ الطلب', 'info');
                });
            case 'cover-filter': coverFilter = el.dataset.k; listLimit = PAGE; return renderList();
            case 'lookup': return run('فحص القرارات', () => lookupPatient(id));
            case 'resolve': {
                const note = global.prompt('ملاحظة الإغلاق (اختياري):', '');
                if (note === null) return;
                return run('الإغلاق', () => rpc('topup_resolve', { p_id: Number(id), p_note: note || null }), 'تم الإغلاق — انتقلت إلى تبويب «تم الحل»');
            }
            case 'resolve-flagged': return run('الإغلاق', resolveFlagged);
            case 'reopen': {
                const rr = byId(id);
                releaseAuto([Number(id)]);       // v11: a hand-reopened entry is never auto-closed again
                // closed by the nightly family rules: the unlock RPC re-opens it AND keeps the job from closing it again
                if (rr && (dupClosed(rr) || familyClosed(rr))) return run('إعادة الفتح', async () => { await rpc('topup_dedupe_unlock', { p_id: Number(id) }); lockedIds.add(Number(id)); }, 'تمت إعادة الفتح — لن يُغلق تلقائياً مرة أخرى');
                return run('إعادة الفتح', () => rpc('topup_reopen', { p_id: Number(id) }), 'تمت إعادة الفتح');
            }
            case 'fam-release':
                if (!global.confirm('معاملة هذا الخطاب كخطاب مستقل؟ لن يُجمَّع مع الخطابات الأخرى لنفس الخطة ولن يُغلق تلقائياً.')) return;
                releaseAuto([Number(id)]);
                return run('الفصل', async () => { await rpc('topup_dedupe_unlock', { p_id: Number(id) }); lockedIds.add(Number(id)); }, 'تم — يُعامَل كخطاب مستقل');
            case 'show-more': listLimit += PAGE; return renderList();
        }
    }

    // ─── entry point ─────────────────────────────────────────────────────
    global.loadDecreeTopup = async function () {
        if (global.AccessControl) {
            if (!global.AccessControl.guard(SECTION_ID, MODULE_ID, TITLE)) return;
        } else if (!hasAccess()) {
            if (typeof global.renderOwnerLockedNotice === 'function') global.renderOwnerLockedNotice(SECTION_ID, TITLE);
            return;
        }
        const s = section();
        if (!s) return;
        s.classList.remove('hidden');
        if (!s.dataset.topupBound) {
            s.addEventListener('click', onClick);
            const onFilter = ev => {
                const k = ev.target?.dataset?.flt;
                if (!k) return;
                if (k === 'sort') sortKey = ev.target.value; else if (k === 'sort2') sortKey2 = ev.target.value; else F[k] = ev.target.value;
                listLimit = PAGE;
                clearTimeout(filterTimer);
                filterTimer = setTimeout(renderList, k === 'q' ? 250 : 0);
            };
            s.addEventListener('input', onFilter);
            s.addEventListener('change', onFilter);
            s.dataset.topupBound = '1';
        }
        s.innerHTML = '<div class="p-6 text-gray-500" dir="rtl">جارٍ التحميل…</div>';
        activeKind = 'TOPUP';
        activeTab = KINDS.TOPUP.tabs[0].key;
        // re-opening the page within 3 minutes reuses what is already in memory (no requests at all)
        if (rows.length && Date.now() - lastFullAt < 180000) render(); else await refresh(false);
        // open on the first kind / tab that actually has work (tabs 1-3 of each kind are the work queues)
        const hasWork = k => KINDS[k].tabs.slice(0, isTopupLike(k) ? 3 : 2).some(t => rows.some(r => kindOf(r) === k && t.test(r)));
        const kind0 = ['TOPUP', 'PREV_INCLUSIVE', 'ID_CARD'].find(hasWork);
        if (kind0) {
            activeKind = kind0;
            const t0 = KINDS[kind0].tabs.find(t => rows.some(r => kindOf(r) === kind0 && t.test(r)));
            activeTab = (t0 || KINDS[kind0].tabs[0]).key;
            render();
        }
    };

    console.log('✅ Decree administrative-letters module loaded (v10 — one letter per patient + plan family, duplicates / already-served plans closed, plan-family decree matching, light loading; v8 — light loading: partial reloads, single-call bulk lookup; v7 — live checks: manual SMC requests block new requests, new ID card saved in the patient file)');
})(window);
