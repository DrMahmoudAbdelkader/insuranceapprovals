/* ══ HEALTH-INSURANCE WORKFLOW (hi-*) ══ page: «إضافة موافقة جديدة» ══ v2 ══ */
/**
 * hi-approvals-entry.js — «إضافة موافقة جديدة» of the health-insurance workflow.
 *
 * v2 — what changed
 *  FREEZE FIX  The old description search used a MutationObserver that watched the <select> it was itself rebuilding.
 *              Observer callbacks run AFTER the `applying` flag had already been reset, so every rebuild re-triggered
 *              snapshot() + apply() -> endless loop -> the whole page froze (and the master list was also being
 *              overwritten with the filtered list). There is no observer any more: the description picker is a
 *              self-contained combobox over an in-memory array with a debounced, capped render.
 *  DESCRIPTIONS  One merged list = predefined_descriptions  ∪  every distinct description already used on a submitted approval
 *              (usage count + last use). Used-but-not-predefined ones are flagged and can be promoted with one click or in bulk.
 *              Adding a NEW description happens inside this page (no separate module). Before inserting, the text is compared
 *              (Arabic-normalised) with everything that exists: an identical one is blocked ("use the existing"), similar ones are
 *              listed with a "use this" button and need an explicit extra confirmation to add anyway.
 *  ENTRY       The modal is built here (patient search, live approval-number validation, date helpers, insurance-data status,
 *              description picker). index.html's old #addApprovalModal is no longer used.
 *  LIST        Search modes (all / patient / national id / approval no. / insurance no. / law / description / patient id),
 *              word-order-independent Arabic-tolerant matching (أ/إ/آ/ا ى/ي ة/ه), status + date + insurance-data + law filters,
 *              sorting by patient id / name / approval no. / insurance no. / law / issue / expiry / status (click a header or use the
 *              sort box), paging, summary chips, Excel export.
 *
 * v3 — what changed
 *  DUPLICATE BUTTON  mountToolbar() awaited the law list BEFORE inserting the toolbar, so two near-simultaneous loadApprovals() calls both
 *              passed the «already mounted?» check and inserted two toolbars (two «موافقة جديدة» buttons). Mounting is now single-flight and any
 *              stale toolbar is removed before the new one is inserted. Legacy add-approval buttons from index.html (inline onclick) are hidden.
 *  DIALOG VANISHING  The overlay itself was the scroll container, so grabbing its scroll bar fired mousedown/mouseup on the overlay = «click on
 *              the backdrop» = the dialog closed and all typed data was lost. Now: the backdrop never closes the dialog, the scroll bar belongs
 *              to the dialog body (header + footer with the save button stay visible), and ✕ / Cancel / Esc ask before discarding typed data.
 *  APPROVAL NUMBER  Fixed part (default «<current year>-3147B000») is pre-filled and editable (🔒/✏️ toggle, remembered on this browser);
 *              the user types only the 8 digits after it. A full number can be pasted — the fixed part is split off automatically.
 *
 * v4 — what changed
 *  EDIT APPROVAL  Every row in the list now has «✏️ تعديل الموافقة». It opens a dialog (same look as the add dialog) to change the approval number,
 *              issue / expiry dates and the description, and PATCHes only the fields that actually changed on `approvals` (by id).
 *              Duplicate number check excludes the row itself, overlap warning excludes it too (p_exclude), status is recomputed only when the
 *              expiry changes («أُرسلت للتأمين» is never touched), last_edited_by / last_edited_at are stamped, and an update that RLS silently
 *              blocks (0 rows returned) is reported instead of pretending it saved. The patient of an approval is not changed from here.
 * v5 — what changed
 *  BRANCH  Every approval carries its real branch (approvals.branch). The add dialog has a REQUIRED branch list (the insurer's 15 branches + «＋ فرع آخر…»);
 *              the old silent default «فرع القاهره» is gone, and saving is refused (never saved without a branch) when the column is missing.
 *              The edit dialog uses the same list and forces a legacy approval without a branch to get one. The list shows the branch (red «بدون فرع» badge when empty),
 *              has a branch filter / sort / search mode and a «بدون فرع» chip. «فرع القاهره» / «فرع القاهرة» (ه/ة, ى/ي) are one branch.
 *              The Excel import accepts the insurer's export («رقم الخطاب» + «Branch Name»). Bulk matching of the existing approvals is done by sql/02-04.
 *
 *
 * v11 — what changed
 *  EXTENSIONS  An approval can be extended by «sub approvals»: same number + _R1, _R2 … (e.g. 2026-3147B0001 01/01→30/01, …_R1 31/01→10/02, …_R2 11/02→25/02).
 *              Every approval row in the list has «➕ اضافة استكمال»: it opens the add dialog with the patient locked, the next number (_R<n>) generated,
 *              the start date = the day after the family's latest expiry, and the branch + description inherited (all editable). Nothing is added to the
 *              database schema: an extension is a normal `approvals` row, so dispensing / refunds / claims already treat it as its OWN approval with its own
 *              dispensings. The list tags extensions («↪ استكمال R1») and mains that have some («🔗 n استكمال»); validateApprovalNumber accepts the _R<n> tail;
 *              renaming a main number that has extensions asks first (their numbers are NOT renamed automatically). The Excel import still takes mains only.
 *
 * Globals overridden (index.html stays untouched; modules load after it):  loadApprovals · showAddApprovalModal · addApproval
 * Public API: window.HIApprovals { descriptions: {...}, validateApprovalNumber, openAddModal, reload }
 *             window.InsuranceApprovals.validateApprovalNumber  (kept for backward compatibility)
 *
 * ASSUMPTION to confirm: table `predefined_descriptions` has ONE text column. The module reads a sample row and picks the first of
 * description / description_text / text / name / title / label that exists (falls back to `description` when the table is empty).
 */
(function () {
    'use strict';
    console.log('🏥 HI Approvals Entry module loading...');
    window.insuranceApprovalsReady = false;
    window.hiApprovalsEntryReady = false;

    const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
    // Approval-number format: <fixed prefix><SUFFIX_MIN..SUFFIX_MAX digits>. The custom branch uses 8 digits after the fixed part,
    // approvals issued from other branches carry only 7 — both are accepted. Change the range / default tail here if the insurer's
    // format changes; the prefix itself can also be edited from the dialog (✏️) and is remembered per browser.
    const SUFFIX_MIN = 7;
    const SUFFIX_MAX = 8;
    const SUFFIX_LEN = SUFFIX_MAX;                       // kept for the placeholder / maxlength
    const SUFFIX_LABEL = SUFFIX_MIN === SUFFIX_MAX ? String(SUFFIX_MAX) : `${SUFFIX_MIN} أو ${SUFFIX_MAX}`;
    const PREFIX_TAIL = '3147B000';
    const PREFIX_KEY = 'hiApprovalPrefix';
    const defaultPrefix = () => `${new Date().getFullYear()}-${PREFIX_TAIL}`;
    function loadPrefix() {
        try {
            const v = String(localStorage.getItem(PREFIX_KEY) || '').trim().toUpperCase();
            if (/^\d{4}-[0-9A-Z]+$/.test(v)) return v;
        } catch (_) { /* storage may be blocked */ }
        return defaultPrefix();
    }
    function savePrefix(v) { try { if (v === defaultPrefix()) localStorage.removeItem(PREFIX_KEY); else localStorage.setItem(PREFIX_KEY, v); } catch (_) { /* ignore */ } }
    const U = window.RCM;
    const esc = v => (U && U.escapeHtml ? U.escapeHtml(v) : String(v ?? '').replace(/[&<>"'`]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' }[c])));
    const $ = id => document.getElementById(id);
    const toast = (m, t) => (window.showToast ? window.showToast(m, t) : (typeof alert === 'function' ? alert(m) : console.log(m)));
    const hdrs = () => (window.getHeaders ? window.getHeaders() : {});
    const errMsg = e => (U && U.errMsg ? U.errMsg(e) : (e?.response?.data?.message || e?.message || ''));
    const userId = () => (U && U.userId && U.userId()) || window.currentUser?.user?.id || null;

    // ── Audit helpers (shared by the three hi-* modules — whichever loads first defines them) ──
    //  cairoTime(v): any timestamp → «YYYY-MM-DD HH:mm» in Cairo local time (Africa/Cairo handles the summer-time switch by itself).
    //                A value with no UTC offset («2026-10-28 11:05:00») is treated as UTC, which is how the database stores it.
    //  userNames(ids): auth uid → display name (profiles table), cached; unknown ids fall back to «مستخدم xxxxxxxx».
    const AUD = window.hiAudit || (window.hiAudit = (function () {
        const fmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
        function cairoTime(v) {
            if (!v) return '—';
            let s = String(v).trim();
            if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;                                              // a plain date has no time to convert
            if (/^\d{4}-\d{2}-\d{2}[T ]\d/.test(s) && !/(Z|[+-]\d{2}(:?\d{2})?)$/.test(s)) s = s.replace(' ', 'T') + 'Z';
            const d = new Date(s); if (isNaN(d.getTime())) return String(v);
            const p = {}; fmt.formatToParts(d).forEach(x => { p[x.type] = x.value; });
            return `${p.year}-${p.month}-${p.day} ${p.hour === '24' ? '00' : p.hour}:${p.minute}`;
        }
        const cache = {};
        async function userNames(ids) {
            const want = [...new Set((ids || []).filter(Boolean).map(String))];
            const miss = want.filter(i => !(i in cache));
            for (let i = 0; i < miss.length; i += 100) {
                const part = miss.slice(i, i + 100);
                try {
                    const r = await axios.get(`${SUPABASE_URL}/rest/v1/profiles?select=*&id=in.(${part.map(encodeURIComponent).join(',')})&limit=1000`, { headers: window.getHeaders ? window.getHeaders() : {} });
                    (r.data || []).forEach(u => { cache[String(u.id)] = ['full_name', 'username', 'email'].map(c => u[c]).find(Boolean) || ''; });
                    part.forEach(id => { if (!(id in cache)) cache[id] = ''; });
                } catch (e) { console.warn('audit: user names lookup failed', e); }
            }
            const out = {}; want.forEach(id => { out[id] = cache[id] || ('مستخدم ' + id.slice(0, 8)); });
            return out;
        }
        return { cairoTime, userNames };
    })());
    const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
    const localISO = (d = new Date()) => { const p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };
    const addDays = (iso, n) => { const [y, m, d] = iso.split('-').map(Number); return localISO(new Date(y, m - 1, d + n)); };
    const daysBetween = (a, b) => { const pa = a.split('-').map(Number), pb = b.split('-').map(Number); return Math.round((new Date(pb[0], pb[1] - 1, pb[2]) - new Date(pa[0], pa[1] - 1, pa[2])) / 86400000); };

    /* ══════════════════ Arabic-aware text helpers (pure — unit-tested in smoke-test.js) ══════════════════ */
    const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩', FA_DIGITS = '۰۱۲۳۴۵۶۷۸۹';
    function norm(s) {
        return String(s ?? '').toLowerCase()
            .replace(/[٠-٩]/g, d => AR_DIGITS.indexOf(d)).replace(/[۰-۹]/g, d => FA_DIGITS.indexOf(d))
            .replace(/[\u064B-\u065F\u0670\u0640]/g, '')           // diacritics + tatweel
            .replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
            .replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
    }
    const tokens = s => norm(s).split(' ').filter(Boolean);
    function bigrams(s) { const t = norm(s).replace(/\s/g, ''); const out = new Map(); for (let i = 0; i < t.length - 1; i++) { const g = t.slice(i, i + 2); out.set(g, (out.get(g) || 0) + 1); } return out; }
    function dice(a, b) {
        const A = bigrams(a), B = bigrams(b); let inter = 0, na = 0, nb = 0;
        A.forEach(v => { na += v; }); B.forEach(v => { nb += v; });
        if (!na || !nb) return 0;
        A.forEach((v, k) => { if (B.has(k)) inter += Math.min(v, B.get(k)); });
        return (2 * inter) / (na + nb);
    }
    // 0..1 — identical after normalisation = 1; containment of the shorter text counts as high similarity
    function similarity(a, b) {
        const na = norm(a), nb = norm(b);
        if (!na || !nb) return 0;
        if (na === nb) return 1;
        const ta = new Set(na.split(' ')), tb = new Set(nb.split(' '));
        let inter = 0; ta.forEach(t => { if (tb.has(t)) inter++; });
        const jac = inter / (ta.size + tb.size - inter);
        const shorter = na.length <= nb.length ? na : nb, longer = shorter === na ? nb : na;
        const contain = (shorter.length >= 6 && longer.includes(shorter)) ? 0.55 + 0.4 * (shorter.length / longer.length) : 0;
        return Math.max(dice(na, nb), jac, contain);
    }
    // PostgREST ilike pattern for one word: Arabic letter variants become single-char wildcards, %/_/\ and diacritics are dropped
    function likeWord(w) {
        let out = '';
        for (const ch of String(w ?? '').replace(/[\u064B-\u065F\u0670\u0640]/g, '')) {
            if ('أإآاٱىيةه'.includes(ch)) out += '_';
            else if ('%_\\*,()"\''.includes(ch)) continue;
            else out += ch;
        }
        return out;
    }
    const likeParams = (col, text) => String(text ?? '').trim().split(/\s+/).map(likeWord).filter(w => w.replace(/_/g, '')).map(w => `&${col}=ilike.*${encodeURIComponent(w)}*`).join('');

    /* ══════════════════ approval number ══════════════════ */
    // approval EXTENSIONS: <main number>_R<n>.  extOf('X_R2') → { isExt:true, base:'X', n:2 }
    const EXT_RE = /^(.+?)_R(\d+)$/i;
    const extOf = no => { const t = String(no ?? '').trim().toUpperCase(), m = EXT_RE.exec(t); return m ? { isExt: true, base: m[1], n: Number(m[2]) } : { isExt: false, base: t, n: 0 }; };
    function validateApprovalNumber(raw) {
        const value = String(raw ?? '').trim().toUpperCase();
        const m = /^(\d{4}-[0-9A-Z]+?)(?:_R(\d+))?$/.exec(value);     // main: <year>-<letters/digits>   extension: the same + _R1, _R2 …
        if (!m) return { ok: false, value, message: 'صيغة رقم الموافقة غير صحيحة — مثال: 2025-3147B0006706391 (السنة - ثم الرقم)، وللاستكمال يُضاف _R1 أو _R2 … في النهاية' };
        if (m[2] !== undefined && Number(m[2]) < 1) return { ok: false, value, message: 'ترقيم الاستكمالات يبدأ من _R1' };
        return { ok: true, value, year: Number(value.slice(0, 4)), base: m[1], isExt: m[2] !== undefined, extN: m[2] !== undefined ? Number(m[2]) : 0 };
    }

    /* ══════════════════ capped / paged GET ══════════════════ */
    async function getCapped(url, cap = 1000) {
        const PAGE = 1000, rows = [];
        for (let from = 0; from < cap; from += PAGE) {
            const to = Math.min(from + PAGE, cap) - 1;
            const r = await axios.get(url, { headers: { ...hdrs(), Range: `${from}-${to}`, 'Range-Unit': 'items' } });
            const part = r.data || [];
            rows.push(...part);
            if (part.length < to - from + 1) return { rows, truncated: false };
        }
        return { rows, truncated: true };
    }

    /* ══════════════════ DESCRIPTIONS SERVICE ══════════════════
     * items: { text, key (normalised), predefinedId|null, used (count on approvals), lastUsed (issue_date|null) }          */
    const D = (function () {
        const TEXT_COLS = ['description', 'description_text', 'text', 'name', 'title', 'label'];
        let textCol = null, hasCreatedBy = false;
        let items = [], loadedAt = 0, inflight = null;
        const TTL = 5 * 60 * 1000;

        async function detectColumn() {
            if (textCol) return textCol;
            try {
                const r = await axios.get(`${SUPABASE_URL}/rest/v1/predefined_descriptions?select=*&limit=1`, { headers: hdrs() });
                const row = (r.data || [])[0];
                if (row) { textCol = TEXT_COLS.find(c => c in row) || Object.keys(row).find(k => typeof row[k] === 'string' && k !== 'id') || 'description'; hasCreatedBy = 'created_by' in row; }
            } catch (e) { console.warn('predefined_descriptions probe failed', e?.message); }
            return textCol || 'description';
        }

        async function fetchPredefined() {
            const col = await detectColumn();
            const rows = await window.fetchAllPages(`${SUPABASE_URL}/rest/v1/predefined_descriptions?select=*&order=id.asc`, hdrs());
            return (rows || []).map(r => ({ id: r.id, text: String(r[col] ?? '').replace(/\s+/g, ' ').trim() })).filter(r => r.text);
        }
        async function fetchUsed() {
            // one narrow column, newest first, hard-capped — enough to cover every distinct wording in practice
            const out = [];
            for (let from = 0; from < 20000; from += 1000) {
                const r = await axios.get(`${SUPABASE_URL}/rest/v1/approvals?select=description,issue_date&description=not.is.null&order=id.desc`,
                    { headers: { ...hdrs(), Range: `${from}-${from + 999}`, 'Range-Unit': 'items' } });
                const part = r.data || [];
                out.push(...part);
                if (part.length < 1000) break;
            }
            return out;
        }

        function merge(predefined, used) {
            const map = new Map();
            predefined.forEach(p => {
                const key = norm(p.text); if (!key) return;
                const cur = map.get(key);
                if (!cur) map.set(key, { text: p.text, key, predefinedId: p.id, used: 0, lastUsed: null });
                else if (cur.predefinedId == null) cur.predefinedId = p.id;
            });
            used.forEach(u => {
                const text = String(u.description ?? '').replace(/\s+/g, ' ').trim(); const key = norm(text); if (!key) return;
                let cur = map.get(key);
                if (!cur) { cur = { text, key, predefinedId: null, used: 0, lastUsed: null }; map.set(key, cur); }
                cur.used++;
                if (u.issue_date && (!cur.lastUsed || u.issue_date > cur.lastUsed)) cur.lastUsed = u.issue_date;
            });
            return [...map.values()].sort((a, b) => (b.used - a.used) || a.text.localeCompare(b.text, 'ar'));
        }

        async function load(force) {
            if (!force && items.length && Date.now() - loadedAt < TTL) return items;
            if (inflight) return inflight;
            inflight = (async () => {
                const [pre, used] = await Promise.all([fetchPredefined().catch(e => { console.warn('predefined load failed', e); return []; }), fetchUsed().catch(e => { console.warn('used load failed', e); return []; })]);
                items = merge(pre, used); loadedAt = Date.now();
                return items;
            })().finally(() => { inflight = null; });
            return inflight;
        }

        // ranked search over the merged list (all words must appear; ranked by usage)
        function search(list, q, limit = 60) {
            const words = tokens(q);
            if (!words.length) return list.slice(0, limit);
            const hit = list.filter(i => words.every(w => i.key.includes(w)));
            return hit.slice(0, limit);
        }
        // everything that already exists and resembles `text`, best first
        function findSimilar(list, text, threshold = 0.62, limit = 6) {
            const key = norm(text); if (!key) return { exact: null, similar: [] };
            let exact = null; const sim = [];
            for (const i of list) {
                if (i.key === key) { exact = i; continue; }
                const s = similarity(text, i.text);
                if (s >= threshold) sim.push({ item: i, score: s });
            }
            sim.sort((a, b) => b.score - a.score);
            return { exact, similar: sim.slice(0, limit) };
        }

        async function insertPredefined(text) {
            const col = await detectColumn();
            const body = { [col]: text };
            if (hasCreatedBy) body.created_by = userId();
            const r = await axios.post(`${SUPABASE_URL}/rest/v1/predefined_descriptions`, body, { headers: { ...hdrs(), Prefer: 'return=representation' } });
            return Array.isArray(r.data) ? r.data[0] : r.data;
        }
        // add (after the duplicate guard) -> returns the merged item
        async function add(text, { allowSimilar = false } = {}) {
            const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
            if (clean.length < 3) throw new Error('الوصف قصير جدًا');
            const list = await load(true);                                   // always compare against fresh data
            const { exact, similar } = findSimilar(list, clean);
            if (exact && exact.predefinedId != null) { const e = new Error('DUPLICATE'); e.exact = exact; throw e; }
            if (!exact && similar.length && !allowSimilar) { const e = new Error('SIMILAR'); e.similar = similar; throw e; }
            const row = await insertPredefined(clean);
            loadedAt = 0; const fresh = await load(true);
            return fresh.find(i => i.key === norm(clean)) || { text: clean, key: norm(clean), predefinedId: row?.id ?? null, used: 0, lastUsed: null };
        }
        async function promoteAll() {
            const list = await load(true);
            const todo = list.filter(i => i.predefinedId == null);
            let done = 0;
            for (const i of todo) { try { await insertPredefined(i.text); done++; } catch (e) { console.warn('promote failed', i.text, e?.message); } }
            loadedAt = 0; await load(true);
            return { total: todo.length, done };
        }
        return { load, search, findSimilar, add, promoteAll, insertPredefined, invalidate: () => { loadedAt = 0; }, get items() { return items; } };
    })();

    /* ══════════════════ shared look ══════════════════ */
    function injectStyles() {
        if ($('hiApprovalsStyles')) return;
        const st = document.createElement('style'); st.id = 'hiApprovalsStyles';
        st.textContent = `
        .hia-card{background:#fff;border:1px solid #e2e8f0;border-radius:14px;box-shadow:0 1px 2px rgba(15,23,42,.04)}
        .hia-chip{display:inline-flex;align-items:center;gap:6px;padding:6px 12px;border-radius:999px;font-size:12px;font-weight:600;border:1px solid transparent;cursor:pointer;transition:.15s}
        .hia-chip:hover{filter:brightness(.97)}
        .hia-badge{display:inline-block;padding:2px 9px;border-radius:999px;font-size:11px;font-weight:700}
        .hia-in{width:100%;padding:8px 10px;border:1px solid #cbd5e1;border-radius:10px;background:#fff;font-size:13px;outline:none;transition:.15s}
        .hia-in:focus{border-color:#6366f1;box-shadow:0 0 0 3px rgba(99,102,241,.15)}
        .hia-lbl{display:block;font-size:12px;font-weight:700;color:#475569;margin-bottom:4px}
        .hia-btn{padding:8px 16px;border-radius:10px;font-weight:700;font-size:13px;border:1px solid transparent;cursor:pointer;transition:.15s}
        .hia-btn:disabled{opacity:.55;cursor:not-allowed}
        .hia-btn-primary{background:#4f46e5;color:#fff}.hia-btn-primary:hover:not(:disabled){background:#4338ca}
        .hia-btn-ghost{background:#f1f5f9;color:#334155;border-color:#e2e8f0}.hia-btn-ghost:hover:not(:disabled){background:#e2e8f0}
        .hia-table{width:100%;border-collapse:separate;border-spacing:0;font-size:13px}
        .hia-table th{position:sticky;top:0;background:#f8fafc;color:#475569;font-weight:700;text-align:right;padding:10px 12px;border-bottom:1px solid #e2e8f0;white-space:nowrap;cursor:pointer;user-select:none}
        .hia-table th.nosort{cursor:default}
        .hia-table td{padding:10px 12px;border-bottom:1px solid #f1f5f9;vertical-align:top}
        .hia-table tbody tr:hover{background:#f8fafc}
        .hia-pick{max-height:260px;overflow:auto;border:1px solid #cbd5e1;border-radius:10px;background:#fff}
        .hia-pick-row{padding:8px 10px;border-bottom:1px solid #f1f5f9;cursor:pointer;font-size:13px;display:flex;gap:8px;align-items:flex-start;justify-content:space-between}
        .hia-pick-row:hover,.hia-pick-row.sel{background:#eef2ff}
        .hia-ov{position:fixed;inset:0;z-index:10040;background:rgba(15,23,42,.55);display:flex;align-items:center;justify-content:center;padding:12px;overflow:hidden}
        .hia-modal{background:#fff;border-radius:18px;box-shadow:0 25px 60px rgba(0,0,0,.35);width:100%;max-width:880px;max-height:calc(100vh - 24px);max-height:calc(100dvh - 24px);display:flex;flex-direction:column;overflow:hidden}
        .hia-mhead{flex:0 0 auto;background:linear-gradient(135deg,#4f46e5,#7c3aed);color:#fff;padding:16px 22px;display:flex;justify-content:space-between;align-items:center}
        .hia-body{flex:1 1 auto;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:18px 22px;display:grid;gap:16px;align-content:start}
        .hia-foot{flex:0 0 auto;border-top:1px solid #e2e8f0;background:#f8fafc;padding:12px 22px;display:flex;gap:10px;align-items:center;flex-wrap:wrap}
        .hia-num{display:flex;gap:6px;direction:ltr;align-items:stretch}
        .hia-num .hia-in{font-family:ui-monospace,Consolas,monospace;font-size:14px}
        .hia-in[readonly]{background:#f1f5f9;color:#475569}
        [data-dur]{background:#eef2ff;color:#4338ca;border-color:#c7d2fe}
        [data-dur].on{background:#4f46e5;color:#fff;border-color:#4f46e5}
        @media (max-width:640px){.hia-ov{padding:0}.hia-modal{max-height:100vh;max-height:100dvh;height:100%;border-radius:0}.hia-body,.hia-foot,.hia-mhead{padding-left:14px;padding-right:14px}}
        `;
        document.head.appendChild(st);
    }

    /* ══════════════════ ADD-APPROVAL MODAL ══════════════════ */
    const M = { patient: null, desc: '', pick: null, saving: false, descItems: [], searchSeq: 0, numSeq: 0, prevOverflow: '', dur: 'month', editId: null, orig: null, ext: null };

    // anything the user typed/picked beyond the defaults? (then closing asks first)
    function isDirty() {
        if (M.editId) return editChanged();
        if (M.ext) return ($('hiaIssue')?.value || '') !== M.ext.startISO || !!($('hiaNewDesc')?.value || '').trim();   // extension dialog starts pre-filled
        return !!(M.patient || M.desc || ($('hiaNumSuffix')?.value || '').trim() || M.dur !== 'month' || ($('hiaNewDesc')?.value || '').trim() || ($('hiaDescQ')?.value || '').trim());
    }
    function closeModal(force) {
        const o = $('hiaOverlay');
        if (o && force !== true && !M.saving && isDirty() && !confirm('ستفقد البيانات التي أدخلتها. هل تريد إغلاق النافذة؟')) return false;
        if (o) { o.remove(); document.body.style.overflow = M.prevOverflow || ''; }
        document.removeEventListener('keydown', onEsc);
        return true;
    }
    function onEsc(e) { if (e.key === 'Escape' && !M.saving) closeModal(); }

    // approval number = fixed prefix + typed digits
    const fullNumber = () => (($('hiaNumPrefix')?.value || '').trim().toUpperCase() + ($('hiaNumSuffix')?.value || '').trim());

    async function openAddModal(opts) {
        const extFrom = opts && opts.extendFrom ? opts.extendFrom : null;          // v11: «➕ اضافة استكمال» passes the approval row to extend
        injectStyles(); closeModal(true);
        Object.assign(M, { patient: null, desc: '', pick: null, saving: false, numSeq: 0, dur: 'month', editId: null, orig: null, ext: null });
        const today = localISO();
        const ov = document.createElement('div'); ov.id = 'hiaOverlay'; ov.className = 'hia-ov'; ov.dir = 'rtl';
        ov.innerHTML = `
        <div class="hia-modal" role="dialog" aria-modal="true" aria-label="إضافة موافقة تأمين صحي جديدة">
          <div class="hia-mhead">
            <div><div style="font-size:18px;font-weight:800">إضافة موافقة تأمين صحي جديدة</div><div style="font-size:12px;opacity:.85">اختر المريض ثم أدخل بيانات الموافقة والوصف</div></div>
            <button type="button" id="hiaClose" title="إغلاق" aria-label="إغلاق" style="background:rgba(255,255,255,.18);color:#fff;border:0;border-radius:10px;width:34px;height:34px;font-size:18px;cursor:pointer">✕</button>
          </div>
          <div class="hia-body" id="hiaBody">
            <section class="hia-card" style="padding:14px">
              <div style="font-weight:800;margin-bottom:8px">1) المريض</div>
              <input id="hiaPatientQ" class="hia-in" placeholder="ابحث بالاسم أو الرقم القومي أو رقم الملف (حرفان على الأقل)" autocomplete="off">
              <div id="hiaPatientRes" class="hia-pick" style="display:none;margin-top:6px"></div>
              <div id="hiaPatientChosen" style="margin-top:8px"></div>
              <div id="hiaInsBar"></div>
            </section>
            <section class="hia-card" style="padding:14px">
              <div style="font-weight:800;margin-bottom:8px">2) بيانات الموافقة</div>
              <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px">
                <div>
                  <label class="hia-lbl" for="hiaNumSuffix">رقم الموافقة <span style="font-weight:400;color:#64748b">— اكتب الأرقام الأخيرة فقط (${SUFFIX_LABEL} أرقام)</span></label>
                  <div class="hia-num">
                    <input id="hiaNumPrefix" class="hia-in" style="flex:1 1 50%;min-width:0" value="${esc(loadPrefix())}" readonly title="الجزء الثابت من الرقم" autocomplete="off" spellcheck="false">
                    <button type="button" id="hiaPrefixEdit" class="hia-chip" title="تعديل الجزء الثابت" style="background:#fff;color:#334155;border-color:#cbd5e1">✏️</button>
                    <input id="hiaNumSuffix" class="hia-in" style="flex:1 1 40%;min-width:0;letter-spacing:1px" inputmode="numeric" maxlength="${SUFFIX_LEN}" placeholder="${'0'.repeat(SUFFIX_LEN)}" autocomplete="off">
                  </div>
                  <div id="hiaNumPreview" dir="ltr" style="font:12px ui-monospace,Consolas,monospace;color:#475569;margin-top:4px;min-height:16px;text-align:left"></div>
                  <div id="hiaNumHint" style="font-size:11px;margin-top:2px;min-height:16px"></div>
                </div>
                <div><label class="hia-lbl" for="hiaIssue">تاريخ الإصدار</label><input id="hiaIssue" type="date" class="hia-in" value="${today}"></div>
                ${branchField('hiaBranch', lastBranch())}
                <div><label class="hia-lbl">مدة الصلاحية</label>
                  <div style="display:flex;gap:6px;flex-wrap:wrap" id="hiaDurChips">${[['month', 'شهر'], ['60', '60 يوم'], ['90', '90 يوم'], ['custom', 'مدة محددة']].map(([k, t]) => `<button type="button" class="hia-chip" data-dur="${k}">${t}</button>`).join('')}</div>
                  <div id="hiaCustomWrap" style="display:none;margin-top:6px;align-items:center;gap:6px"><input id="hiaCustomDays" type="number" min="1" max="365" inputmode="numeric" class="hia-in" style="max-width:110px" placeholder="7"><span style="font-size:12px;color:#475569">يوم من تاريخ الإصدار</span></div></div>
                <div><label class="hia-lbl" for="hiaExpiry">تاريخ الانتهاء <span style="font-weight:400;color:#64748b">— يُحسب تلقائيًا</span></label><input id="hiaExpiry" type="date" class="hia-in" readonly>
                  <div id="hiaDur" style="font-size:11px;color:#64748b;margin-top:3px;min-height:16px"></div></div>
              </div>
            </section>
            <section class="hia-card" style="padding:14px">
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;flex-wrap:wrap;gap:6px">
                <div style="font-weight:800">3) وصف الموافقة</div>
                <div id="hiaDescStat" style="font-size:11px;color:#64748b"></div>
              </div>
              <input id="hiaDescQ" class="hia-in" placeholder="ابحث في الأوصاف (الجاهزة + المستخدمة سابقًا) — اكتب كلمات من الوصف" autocomplete="off">
              <div id="hiaDescList" class="hia-pick" style="margin-top:6px"><div style="padding:14px;text-align:center;color:#94a3b8">جاري تحميل الأوصاف…</div></div>
              <div id="hiaDescChosen" style="margin-top:8px"></div>
              <div style="margin-top:10px;border-top:1px dashed #cbd5e1;padding-top:10px">
                <label class="hia-lbl" for="hiaNewDesc">لا يوجد وصف مناسب؟ اكتب وصفًا جديدًا (يُقارَن تلقائيًا بالأوصاف الموجودة قبل الإضافة)</label>
                <div style="display:flex;gap:8px;flex-wrap:wrap"><textarea id="hiaNewDesc" rows="2" class="hia-in" style="flex:1;min-width:220px" placeholder="نص الوصف الجديد"></textarea>
                <button type="button" id="hiaAddDesc" class="hia-btn hia-btn-ghost" style="align-self:flex-start">➕ إضافة كوصف جاهز</button></div>
                <div id="hiaNewDescMsg" style="margin-top:8px"></div>
              </div>
            </section>
          </div>
          <div class="hia-foot">
            <button type="button" id="hiaSave" class="hia-btn hia-btn-primary" style="min-width:140px">حفظ الموافقة</button>
            <button type="button" id="hiaCancel" class="hia-btn hia-btn-ghost">إلغاء</button>
            <div id="hiaErr" role="alert" style="color:#dc2626;font-weight:700;font-size:13px;flex:1;min-width:180px"></div>
          </div>
        </div>`;
        document.body.appendChild(ov);
        M.prevOverflow = document.body.style.overflow; document.body.style.overflow = 'hidden';   // the page behind never scrolls
        document.addEventListener('keydown', onEsc);
        wireModal();
        // descriptions load in the background; the rest of the form is usable immediately
        try { M.descItems = await D.load(); } catch (e) { M.descItems = []; console.warn(e); }
        renderDescList(); updateDescStat();
        if (extFrom) await setupExtension(extFrom); else $('hiaPatientQ')?.focus();
    }

    /* ── extension («استكمال») setup: turns the add dialog into «add extension to approval X» ── */
    // family = the main approval + every «<main>_R<n>» of the SAME patient
    async function loadFamily(patientId, base) {
        const r = await axios.get(`${SUPABASE_URL}/rest/v1/approvals?select=id,approval_number,issue_date,expiry_date,status,description${BR.on ? ',branch' : ''}&patient_id=eq.${parseInt(patientId, 10)}&approval_number=like.${encodeURIComponent(base)}*&order=issue_date.asc,id.asc&limit=200`, { headers: hdrs() });
        const re = new RegExp('^' + base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?:_R\\d+)?$', 'i');
        return (r.data || []).filter(x => re.test(String(x.approval_number || '').trim()));
    }
    async function setupExtension(row) {
        const err = m => { const el = $('hiaErr'); if (el) el.textContent = m || ''; };
        const p = row.patients || {}, info = extOf(row.approval_number);
        let fam;
        try { fam = await loadFamily(row.patient_id, info.base); } catch (e) { err('تعذر تحميل استكمالات هذه الموافقة: ' + errMsg(e)); fam = [row]; }
        if (!fam.some(x => String(x.id) === String(row.id))) fam.push(row);
        const maxN = Math.max(0, ...fam.map(x => extOf(x.approval_number).n));
        const last = fam.reduce((acc, x) => (!acc || String(x.expiry_date || '') > String(acc.expiry_date || '')) ? x : acc, null);
        const main = fam.find(x => !extOf(x.approval_number).isExt) || null;
        const number = `${info.base}_R${maxN + 1}`;
        const startISO = last && last.expiry_date ? addDays(last.expiry_date, 1) : localISO();
        M.ext = { base: info.base, number, n: maxN + 1, lastExpiry: last?.expiry_date || '', startISO, famNumbers: new Set(fam.map(x => String(x.approval_number).trim().toUpperCase())) };

        await choosePatient({ id: row.patient_id, name: p.name, national_id: p.national_id });   // the patient of an extension is always the patient of the approval
        $('hiaChange')?.remove();
        const head = document.querySelector('#hiaOverlay .hia-mhead > div');
        if (head) head.innerHTML = `<div style="font-size:18px;font-weight:800">إضافة استكمال للموافقة ${esc(info.base)}</div><div style="font-size:12px;opacity:.85">${esc(p.name || '')} — استكمال رقم ${maxN + 1}: يبدأ بعد آخر انتهاء مسجل</div>`;
        const sv = $('hiaSave'); if (sv) sv.textContent = 'حفظ الاستكمال';

        const sfx = $('hiaNumSuffix'), wrap = sfx && sfx.closest('.hia-num') ? sfx.closest('.hia-num').parentElement : null;
        if (wrap) wrap.innerHTML = `<label class="hia-lbl" for="hiaExtNum">رقم الاستكمال <span style="font-weight:400;color:#64748b">— يُولَّد تلقائيًا</span></label>
            <input id="hiaExtNum" class="hia-in" dir="ltr" readonly value="${esc(number)}" style="font-family:ui-monospace,Consolas,monospace;font-weight:700">
            <div style="font-size:11px;color:#64748b;margin-top:3px">استكمال رقم ${maxN + 1} للموافقة ${esc(info.base)}${last?.expiry_date ? ' — آخر انتهاء مسجل ' + esc(last.expiry_date) : ''}</div>
            ${main ? '' : '<div style="font-size:11px;color:#b45309;margin-top:2px">⚠ الموافقة الأصلية ' + esc(info.base) + ' غير مسجلة لهذا المريض</div>'}`;

        const issue = $('hiaIssue'); issue.value = startISO; issue.dispatchEvent(new Event('change'));          // expiry follows the chosen duration…
        const ex = $('hiaExpiry'); ex.readOnly = false;                                                           // …or can simply be typed (extensions end on arbitrary dates)
        const lbl = ex.previousElementSibling; if (lbl) lbl.innerHTML = 'تاريخ الانتهاء <span style="font-weight:400;color:#64748b">— اختر مدة أو اكتب التاريخ مباشرة</span>';
        ex.addEventListener('change', () => { const i = issue.value, x = ex.value, el = $('hiaDur'); if (!el) return; const n = i && x ? daysBetween(i, x) : null; el.style.color = n !== null && n < 0 ? '#dc2626' : '#64748b'; el.textContent = n === null ? '' : (n < 0 ? 'تاريخ الانتهاء قبل الإصدار' : `مدة الصلاحية: ${n} يوم`); });

        const bn = canonBranch(last?.branch || row.branch), bsel = $('hiaBranch');                                // branch + description are inherited, both editable
        if (bsel && bn) { if (![...bsel.options].some(o => o.value === bn)) bsel.insertBefore(new Option(bn, bn), bsel.options[bsel.options.length - 1]); bsel.value = bn; }
        const dtext = String((main || last || row).description || '').replace(/\s+/g, ' ').trim();
        if (dtext) { const k = norm(dtext); chooseDesc(M.descItems.find(i => i.key === k) || { text: dtext, key: k, predefinedId: null, used: 0, lastUsed: null }); }
        issue.focus();
    }

    function wireModal() {
        $('hiaClose').onclick = $('hiaCancel').onclick = () => { closeModal(); };
        // NOTE: clicking the dark backdrop deliberately does nothing — it used to close the dialog (and lose the data) when the scroll bar was touched

        // patient search (debounced, stale responses ignored)
        $('hiaPatientQ').addEventListener('input', debounce(async () => {
            const q = $('hiaPatientQ').value.trim(); const box = $('hiaPatientRes');
            if (q.length < 2) { box.style.display = 'none'; return; }
            const seq = ++M.searchSeq;
            box.style.display = 'block'; box.innerHTML = '<div style="padding:10px;color:#94a3b8">جاري البحث…</div>';
            try {
                const rows = await window.searchPatients(q, 30);
                if (seq !== M.searchSeq) return;
                box.innerHTML = rows.length ? rows.map(p => `<div class="hia-pick-row" data-pid="${esc(p.id)}"><div><b>${esc(p.name)}</b><div style="font-size:11px;color:#64748b" dir="ltr">${esc(p.national_id || '')}${p.patient_file_number ? ' · ملف ' + esc(p.patient_file_number) : ''}</div></div><span style="font-size:11px;color:#94a3b8">#${esc(p.id)}</span></div>`).join('') : '<div style="padding:10px;color:#94a3b8;text-align:center">لا توجد نتائج</div>';
                box._rows = rows;
            } catch (e) { if (seq === M.searchSeq) box.innerHTML = '<div style="padding:10px;color:#dc2626">خطأ في البحث</div>'; }
        }, 300));
        $('hiaPatientRes').addEventListener('click', e => {
            const row = e.target.closest('[data-pid]'); if (!row) return;
            const p = ($('hiaPatientRes')._rows || []).find(x => String(x.id) === row.dataset.pid); if (p) choosePatient(p);
        });

        // approval number = fixed prefix (editable) + SUFFIX_LEN digits
        const pre = $('hiaNumPrefix'), suf = $('hiaNumSuffix');
        const toLatinDigits = t => String(t ?? '').replace(/[٠-٩]/g, d => AR_DIGITS.indexOf(d)).replace(/[۰-۹]/g, d => FA_DIGITS.indexOf(d));
        const setHint = (msg, ok) => { const h = $('hiaNumHint'); h.style.color = ok === true ? '#16a34a' : ok === false ? '#dc2626' : '#64748b'; h.textContent = msg || ''; };
        const refreshNum = () => {
            const sfx = suf.value, full = fullNumber();
            $('hiaNumPreview').textContent = sfx ? full : '';
            if (!sfx) { setHint(''); return; }
            if (sfx.length < SUFFIX_MIN) { setHint(`${sfx.length} من ${SUFFIX_LABEL} أرقام`, null); return; }
            const v = validateApprovalNumber(full);
            if (!v.ok) { setHint('الجزء الثابت غير صحيح — يجب أن يبدأ بالسنة (4 أرقام) ثم - ثم أحرف/أرقام', false); return; }
            setHint(v.year === new Date().getFullYear() ? '✓ الصيغة صحيحة' : `✓ الصيغة صحيحة — سنة ${v.year} تختلف عن السنة الحالية`, true);
            checkDup(v.value);
        };
        const checkDup = debounce(async value => {
            const seq = ++M.numSeq;
            try {
                const r = await axios.get(`${SUPABASE_URL}/rest/v1/approvals?select=id,patients(name)&approval_number=eq.${encodeURIComponent(value)}&limit=1`, { headers: hdrs() });
                if (seq !== M.numSeq || fullNumber() !== value) return;
                if (r.data && r.data.length) setHint(`⚠ رقم الموافقة مسجل بالفعل${r.data[0].patients?.name ? ' للمريض ' + r.data[0].patients.name : ''}`, false);
            } catch (_) { /* the save-time check is authoritative */ }
        }, 300);
        suf.addEventListener('input', () => {
            let t = toLatinDigits(suf.value).toUpperCase().replace(/\s+/g, '');
            // a whole approval number pasted/typed here: split the fixed part off
            const P = pre.value.trim().toUpperCase();
            if (P && t.startsWith(P)) t = t.slice(P.length);
            else {
                // known fixed part first (handles 7- and 8-digit tails unambiguously), then a generic split assuming the longest tail
                const m = t.match(new RegExp(`^(\\d{4}-${PREFIX_TAIL})(\\d{${SUFFIX_MIN},${SUFFIX_MAX}})$`)) || t.match(new RegExp(`^(\\d{4}-[0-9A-Z]*?)(\\d{${SUFFIX_MAX}})$`));
                if (m) { pre.value = m[1]; savePrefix(m[1]); t = m[2]; }
            }
            suf.value = t.replace(/\D/g, '').slice(0, SUFFIX_LEN);
            refreshNum();
        });
        suf.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); $('hiaIssue').focus(); } });
        $('hiaPrefixEdit').onclick = () => {
            if (pre.readOnly) { pre.readOnly = false; pre.focus(); pre.select(); $('hiaPrefixEdit').textContent = '🔒'; $('hiaPrefixEdit').title = 'تثبيت الجزء الثابت'; }
            else { lockPrefix(); }
        };
        function lockPrefix() {
            const v = pre.value.trim().toUpperCase().replace(/\s+/g, '');
            if (!/^\d{4}-[0-9A-Z]+$/.test(v)) { setHint('الجزء الثابت غير صحيح — مثال: ' + defaultPrefix(), false); pre.focus(); return false; }
            pre.value = v; savePrefix(v); pre.readOnly = true; $('hiaPrefixEdit').textContent = '✏️'; $('hiaPrefixEdit').title = 'تعديل الجزء الثابت';
            refreshNum(); suf.focus(); return true;
        }
        pre.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); lockPrefix(); } });
        pre.addEventListener('input', () => { pre.value = pre.value.toUpperCase().replace(/\s+/g, ''); refreshNum(); });
        refreshNum();

        // dates
        const refreshDur = () => {
            const i = $('hiaIssue').value, x = $('hiaExpiry').value, el = $('hiaDur'); if (!el) return;
            if (!i || !x) { el.textContent = ''; return; }
            const n = daysBetween(i, x); el.style.color = n < 0 ? '#dc2626' : '#64748b';
            el.textContent = n < 0 ? 'تاريخ الانتهاء قبل الإصدار' : `مدة الصلاحية: ${n} يوم`;
        };
        // validity: one month by default (≈90% of approvals); 60 / 90 days; or a custom number of days (< 1 month, e.g. 7)
        const addMonth = iso => { const [y, m, d] = iso.split('-').map(Number); const last = new Date(y, m + 1, 0).getDate(); return localISO(new Date(y, m, Math.min(d, last))); };
        const applyDur = () => {
            const issue = $('hiaIssue').value, ex = $('hiaExpiry'), wrap = $('hiaCustomWrap');
            document.querySelectorAll('#hiaDurChips [data-dur]').forEach(b => b.classList.toggle('on', b.dataset.dur === M.dur));
            wrap.style.display = M.dur === 'custom' ? 'flex' : 'none';
            let x = '';
            if (issue) {
                if (M.dur === 'month') x = addMonth(issue);
                else if (M.dur === '60') x = addDays(issue, 60);
                else if (M.dur === '90') x = addDays(issue, 90);
                else { const n = parseInt($('hiaCustomDays').value, 10); if (n >= 1 && n <= 365) x = addDays(issue, n); }
            }
            ex.value = x; refreshDur();
        };
        $('hiaIssue').addEventListener('change', applyDur);
        $('hiaCustomDays').addEventListener('input', applyDur);
        $('hiaDurChips').addEventListener('click', e => {
            const b = e.target.closest('[data-dur]'); if (!b) return;
            M.dur = b.dataset.dur; applyDur();
            if (M.dur === 'custom') $('hiaCustomDays').focus();
        });
        applyDur();

        wireDescPicker();
        $('hiaSave').onclick = saveApproval;
    }

    // description picker wiring — shared by the add dialog and the edit dialog (same element ids)
    function wireDescPicker() {
        $('hiaDescQ').addEventListener('input', debounce(renderDescList, 150));
        $('hiaDescList').addEventListener('click', e => {
            const promote = e.target.closest('[data-promote]');
            if (promote) { e.stopPropagation(); promoteOne(Number(promote.dataset.promote)); return; }
            const row = e.target.closest('[data-di]'); if (!row) return;
            const it = M.view?.[Number(row.dataset.di)]; if (it) chooseDesc(it);
        });
        $('hiaAddDesc').onclick = () => submitNewDescription(false);
        $('hiaNewDescMsg').addEventListener('click', e => {
            const use = e.target.closest('[data-use]'); if (use) { const it = M.descItems.find(i => i.key === use.dataset.use); if (it) { chooseDesc(it); $('hiaNewDesc').value = ''; $('hiaNewDescMsg').innerHTML = ''; } return; }
            if (e.target.closest('[data-force]')) submitNewDescription(true);
        });
    }

    async function choosePatient(p) {
        M.patient = p; $('hiaPatientRes').style.display = 'none'; $('hiaPatientQ').value = '';
        $('hiaPatientChosen').innerHTML = `<div style="display:flex;justify-content:space-between;align-items:center;background:#eef2ff;border:1px solid #c7d2fe;border-radius:10px;padding:8px 12px"><div><b>${esc(p.name)}</b> <span dir="ltr" style="color:#64748b;font-size:12px">${esc(p.national_id || '')}</span></div><button type="button" id="hiaChange" class="hia-chip" style="background:#fff;color:#4338ca;border-color:#c7d2fe">تغيير</button></div>`;
        $('hiaChange').onclick = () => { M.patient = null; $('hiaPatientChosen').innerHTML = ''; $('hiaInsBar').innerHTML = ''; $('hiaPatientQ').focus(); };
        setTimeout(() => { const n = $('hiaNumSuffix'); if (n && !n.value) n.focus(); }, 0);   // next thing to type is the approval number
        const bar = $('hiaInsBar');
        if (window.HIPatientInsurance) window.HIPatientInsurance.mountBar(bar, p.id).then(() => { if (bar && bar.firstElementChild) { const s = bar.querySelector('span[style*="92400e"]'); if (s) s.textContent = 'سيُطلب إدخاله إلزاميًا عند حفظ الموافقة'; } });
    }

    /* ── description picker ── */
    function renderDescList() {
        const list = $('hiaDescList'); if (!list) return;
        const q = $('hiaDescQ')?.value || '';
        M.view = D.search(M.descItems, q, 60);
        if (!M.descItems.length) { list.innerHTML = '<div style="padding:14px;text-align:center;color:#94a3b8">لا توجد أوصاف بعد — أضف أول وصف من الأسفل</div>'; return; }
        if (!M.view.length) { list.innerHTML = '<div style="padding:14px;text-align:center;color:#94a3b8">لا توجد أوصاف مطابقة — يمكنك إضافة هذا الوصف من الأسفل</div>'; return; }
        list.innerHTML = M.view.map((it, i) => `<div class="hia-pick-row ${M.pick && M.pick.key === it.key ? 'sel' : ''}" data-di="${i}">
            <div style="flex:1">${esc(it.text)}</div>
            <div style="display:flex;gap:6px;align-items:center;flex-shrink:0">
              ${it.used ? `<span class="hia-badge" style="background:#dcfce7;color:#166534" title="آخر استخدام ${esc(it.lastUsed || '')}">استُخدم ${it.used}×</span>` : '<span class="hia-badge" style="background:#f1f5f9;color:#64748b">جاهز</span>'}
              ${it.predefinedId == null ? `<button type="button" class="hia-badge" data-promote="${M.descItems.indexOf(it)}" style="background:#fef3c7;color:#92400e;border:0;cursor:pointer" title="مستخدم في موافقات سابقة وغير موجود في الأوصاف الجاهزة">＋ اعتماد كوصف جاهز</button>` : ''}
            </div></div>`).join('') + (M.view.length === 60 ? '<div style="padding:8px;text-align:center;font-size:11px;color:#94a3b8">يظهر أول 60 نتيجة — دقّق البحث</div>' : '');
    }
    function updateDescStat() {
        const el = $('hiaDescStat'); if (!el) return;
        const total = M.descItems.length, un = M.descItems.filter(i => i.predefinedId == null).length;
        el.innerHTML = `${total} وصف${un ? ` · <button type="button" id="hiaPromoteAll" class="hia-chip" style="background:#fef3c7;color:#92400e;padding:2px 10px">${un} مستخدم سابقًا وغير معتمد — مزامنة الكل</button>` : ' · الأوصاف متزامنة مع الموافقات المسجلة ✓'}`;
        const b = $('hiaPromoteAll'); if (b) b.onclick = async () => {
            if (!confirm(`سيتم اعتماد ${un} وصف مستخدم في موافقات سابقة كأوصاف جاهزة. متابعة؟`)) return;
            b.disabled = true;
            try { const r = await D.promoteAll(); M.descItems = D.items; renderDescList(); updateDescStat(); toast(`تمت مزامنة ${r.done} من ${r.total} وصف`, r.done === r.total ? 'success' : 'info'); }
            catch (e) { toast('فشلت المزامنة: ' + errMsg(e), 'error'); b.disabled = false; }
        };
    }
    async function promoteOne(idx) {
        const it = M.descItems[idx]; if (!it || it.predefinedId != null) return;
        try { await D.insertPredefined(it.text); D.invalidate(); M.descItems = await D.load(true); renderDescList(); updateDescStat(); toast('تم اعتماد الوصف', 'success'); }
        catch (e) { toast('تعذر الاعتماد: ' + errMsg(e), 'error'); }
    }
    function chooseDesc(it) {
        M.pick = it; M.desc = it.text;
        $('hiaDescChosen').innerHTML = `<div style="background:#ecfdf5;border:1px solid #a7f3d0;border-radius:10px;padding:8px 12px;display:flex;justify-content:space-between;gap:10px;align-items:flex-start"><div><div style="font-size:11px;color:#047857;font-weight:700">الوصف المختار</div>${esc(it.text)}</div><button type="button" id="hiaClearDesc" class="hia-chip" style="background:#fff;color:#047857;border-color:#a7f3d0">إزالة</button></div>`;
        $('hiaClearDesc').onclick = () => { M.pick = null; M.desc = ''; $('hiaDescChosen').innerHTML = ''; renderDescList(); };
        renderDescList();
    }

    async function submitNewDescription(force, auto) {      // returns the description item that is now chosen, or null when the user must review something first
        const msg = $('hiaNewDescMsg'), ta = $('hiaNewDesc'), btn = $('hiaAddDesc');
        const text = ta.value.replace(/\s+/g, ' ').trim();
        if (text.length < 3) { msg.innerHTML = '<div style="color:#dc2626;font-weight:700">اكتب الوصف أولًا (3 أحرف على الأقل)</div>'; return null; }
        btn.disabled = true; msg.innerHTML = '<div style="color:#64748b">جاري المقارنة بالأوصاف الموجودة…</div>';
        try {
            const it = await D.add(text, { allowSimilar: force });
            M.descItems = D.items; ta.value = ''; msg.innerHTML = '<div style="color:#16a34a;font-weight:700">✓ تمت إضافة الوصف واختياره</div>';
            chooseDesc(it); updateDescStat(); toast('تمت إضافة الوصف الجاهز', 'success');
            return it;
        } catch (e) {
            if (e.message === 'DUPLICATE') {
                M.descItems = D.items;
                if (auto) { ta.value = ''; msg.innerHTML = '<div style="color:#16a34a;font-weight:700">✓ الوصف موجود بالفعل — تم استخدام الوصف الموجود</div>'; chooseDesc(e.exact); return e.exact; }   // save flow: an identical saved description is simply used
                msg.innerHTML = `<div style="background:#fef2f2;border:1px solid #fecaca;border-radius:10px;padding:10px"><div style="color:#b91c1c;font-weight:800;margin-bottom:6px">هذا الوصف موجود بالفعل — لا حاجة لتكراره</div><div style="margin-bottom:8px">${esc(e.exact.text)}</div><button type="button" class="hia-btn hia-btn-primary" data-use="${esc(e.exact.key)}">استخدم الوصف الموجود</button></div>`;
            } else if (e.message === 'SIMILAR') {
                M.descItems = D.items;
                msg.innerHTML = `<div style="background:#fffbeb;border:1px solid #fcd34d;border-radius:10px;padding:10px"><div style="color:#92400e;font-weight:800;margin-bottom:6px">وُجدت أوصاف مشابهة — راجعها قبل إضافة وصف جديد</div>
                    ${e.similar.map(s => `<div style="display:flex;justify-content:space-between;gap:8px;align-items:flex-start;padding:6px 0;border-bottom:1px solid #fde68a"><div style="flex:1">${esc(s.item.text)}<div style="font-size:11px;color:#a16207">تشابه ${Math.round(s.score * 100)}%${s.item.used ? ` · استُخدم ${s.item.used}×` : ''}</div></div><button type="button" class="hia-btn hia-btn-primary" style="padding:4px 12px" data-use="${esc(s.item.key)}">استخدمه</button></div>`).join('')}
                    <div style="margin-top:8px"><button type="button" class="hia-btn hia-btn-ghost" data-force="1">ليس مطابقًا — أضف وصفًا جديدًا رغم التشابه</button></div></div>`;
            } else msg.innerHTML = `<div style="color:#dc2626;font-weight:700">تعذرت الإضافة: ${esc(errMsg(e))}</div>`;
            return null;
        } finally { btn.disabled = false; }
    }

    /* ── description is MANDATORY on every approval (add / extension / edit) ──
     * descPrecheck(): synchronous — a description must be picked, or typed in the «new description» box (it is then saved as a ready description on save).
     * resolveDescription(): async, runs right before the database write —
     *     typed text  → compared with the saved descriptions: identical = the saved one is used, similar = the save stops and the review panel is shown,
     *                   nothing matching = inserted as a NEW saved description and used;
     *     picked one  → if it was only «used before» (not in predefined_descriptions) it is saved there too.
     * Returns the final description text, or '' when saving must stop (the reason is already on screen).                                           */
    const pendingDesc = () => ($('hiaNewDesc')?.value || '').replace(/\s+/g, ' ').trim();
    function descPrecheck(err) {
        const pending = pendingDesc();
        if (pending && M.desc) { err('كتبت وصفًا جديدًا في خانة «وصف جديد» بينما اخترت وصفًا آخر — امسح أحدهما أو اضغط «إزالة» على الوصف المختار'); $('hiaNewDesc')?.focus(); return false; }
        if (!pending && !M.desc) { err('وصف الموافقة إلزامي — اختر وصفًا من القائمة أو اكتب وصفًا جديدًا'); ($('hiaDescQ') || $('hiaNewDesc'))?.scrollIntoView({ block: 'center' }); $('hiaDescQ')?.focus(); return false; }
        return true;
    }
    async function resolveDescription(err, { skipPromote = false } = {}) {
        if (pendingDesc()) {
            const it = await submitNewDescription(false, true);
            if (!it) { err('راجع رسالة «الوصف الجديد» (وصف مشابه أو خطأ) ثم اضغط حفظ مرة أخرى'); $('hiaNewDescMsg')?.scrollIntoView({ block: 'center' }); return ''; }
            return it.text;
        }
        if (M.pick && M.pick.predefinedId == null && !skipPromote) {
            try { await D.add(M.pick.text, { allowSimilar: true }); M.descItems = D.items; }
            catch (e) { if (e.message !== 'DUPLICATE') console.warn('description promote failed', e?.message); }         // already saved by someone else / best effort
        }
        return M.desc || '';
    }

    /* ── save ── */
    async function saveApproval() {
        if (M.saving) return;
        const err = m => { const el = $('hiaErr'); if (el) el.textContent = m || ''; };
        err('');
        const pid = M.patient?.id, E = M.ext, sfx = M.ext ? '' : ($('hiaNumSuffix').value || '').trim(), rawNum = M.ext ? M.ext.number : fullNumber(), issue = $('hiaIssue').value, expiry = $('hiaExpiry').value;
        let desc = M.desc;
        if (!pid) return err('اختر المريض أولًا');
        if (!E && !$('hiaNumPrefix').readOnly) return err('ثبّت الجزء الثابت من رقم الموافقة أولًا (زر 🔒) أو اضغط Enter');
        if (!E && !sfx) { $('hiaNumSuffix').focus(); return err('أدخل رقم الموافقة'); }
        if (!E && !new RegExp(`^\\d{${SUFFIX_MIN},${SUFFIX_MAX}}$`).test(sfx)) { $('hiaNumSuffix').focus(); return err(`رقم الموافقة يجب أن يتكون من ${SUFFIX_LABEL} أرقام بعد الجزء الثابت`); }
        if (!issue) return err('أدخل تاريخ الإصدار');
        if (!expiry) { if (M.dur === 'custom') $('hiaCustomDays').focus(); return err(M.dur === 'custom' ? 'أدخل عدد أيام الصلاحية (من 1 إلى 365)' : 'تعذر حساب تاريخ الانتهاء'); }
        const v = E ? { ok: true, value: E.number, year: new Date().getFullYear() } : validateApprovalNumber(rawNum);   // an extension inherits the main number as-is (legacy formats included)
        if (!v.ok) return err(v.message);
        if (E && E.lastExpiry && issue <= E.lastExpiry && !confirm(`⚠ تاريخ بداية الاستكمال (${issue}) ليس بعد آخر انتهاء مسجل لهذه الموافقة (${E.lastExpiry}).\nهل تريد المتابعة؟`)) return;
        if (expiry < issue) return err('تاريخ الانتهاء قبل تاريخ الإصدار');
        const brVal = readBranch('hiaBranch');                                   // v5: the approval's branch is REQUIRED
        if (!BR.on) return err('عمود «الفرع» غير موجود في جدول approvals — نفّذ sql/01_approvals_branch_schema.sql ثم أعد تحميل الصفحة');
        if (!brVal) { $('hiaBranch')?.focus(); return err('اختر فرع الموافقة — حقل إلزامي'); }
        if (!E && v.year !== new Date().getFullYear() && !confirm(`سنة رقم الموافقة (${v.year}) تختلف عن السنة الحالية. متابعة؟`)) return;
        // text typed in the "new description" box but never added: do not lose it silently
        if (!descPrecheck(err)) return;                                         // description is mandatory (picked or typed)

        M.saving = true; const btn = $('hiaSave'); btn.disabled = true;
        try {
            const dup = await axios.get(`${SUPABASE_URL}/rest/v1/approvals?select=id&approval_number=eq.${encodeURIComponent(v.value)}&limit=1`, { headers: hdrs() });
            if (dup.data && dup.data.length) { err(E ? `رقم الاستكمال ${E.number} سُجّل بالفعل (ربما من مستخدم آخر) — أغلق النافذة وافتحها من جديد` : 'رقم الموافقة مسجل بالفعل'); return; }
            // v5: warn (never block) when this patient already has an approval covering the same dates
            try {
                const ov = await axios.post(`${SUPABASE_URL}/rest/v1/rpc/hi_overlapping_approvals`,
                    { p_patient_id: parseInt(pid, 10), p_issue: issue, p_expiry: expiry, p_exclude: null }, { headers: hdrs() });
                const list = (ov.data || []).filter(a => !(E && E.famNumbers.has(String(a.approval_number || '').trim().toUpperCase())));   // the family itself was checked above
                if (list.length) {
                    const txt = list.slice(0, 5).map(a => `• ${a.approval_number} (${a.issue_date} ← ${a.expiry_date})${a.description ? ' — ' + a.description : ''}`).join('\n');
                    if (!confirm(`⚠ لهذا المريض موافقة أخرى تتداخل مع نفس الفترة:\n${txt}\n\nهل تريد الحفظ رغم التداخل؟`)) return;
                }
            } catch (_) { /* optional safeguard — never blocks saving */ }
            const HI = window.HIPatientInsurance;
            if (!HI) { err('وحدة بيانات التأمين غير محمّلة — أعد تحميل الصفحة'); return; }
            if (!(await HI.ensureForPatient(pid))) { err('لم يتم حفظ الموافقة: بيانات التأمين الإلزامية لم تُستكمل'); return; }

            desc = await resolveDescription(err);                                  // typed text is matched / saved as a new description NOW, right before the insert
            if (!desc) return;
            const status = expiry < localISO() ? 'expired' : 'active';
            const newBody = {
                patient_id: parseInt(pid, 10), approval_number: v.value, issue_date: issue, expiry_date: expiry,
                description: desc, status, created_by: userId()
            };
            let created;
            try { created = await axios.post(`${SUPABASE_URL}/rest/v1/approvals`, { ...newBody, branch: brVal }, { headers: { ...hdrs(), Prefer: 'return=representation' } }); }
            catch (e) {
                if (e?.response?.status === 400 && /branch/i.test(String(errMsg(e))) && /does not exist|schema cache/i.test(String(errMsg(e)))) { BR.on = false; setSel(); err('لم تُحفظ الموافقة: عمود «الفرع» غير موجود في جدول approvals — نفّذ sql/01_approvals_branch_schema.sql ثم أعد تحميل الصفحة'); return; }
                throw e;
            }
            rememberBranch(brVal);
            let newApprovalId = Array.isArray(created.data) ? created.data[0]?.id : created.data?.id;
            if (newApprovalId == null) {          // representation not returned → look the new approval up
                try { const q = await axios.get(`${SUPABASE_URL}/rest/v1/approvals?select=id&patient_id=eq.${parseInt(pid, 10)}&approval_number=eq.${encodeURIComponent(v.value)}&order=id.desc&limit=1`, { headers: hdrs() }); newApprovalId = q.data?.[0]?.id; } catch (_) { /* best effort */ }
            }

            if (window.HIDiagnosis) { try { await window.HIDiagnosis.inheritForPatient(pid, M.patient?.national_id); } catch (_) { /* best effort */ } }   // v8: the new approval gets the patient's known diagnosis
            D.invalidate();                                              // the new approval changes the usage counts
            closeModal(true);
            if (typeof window.loadDashboard === 'function') { try { await window.loadDashboard(); } catch (_) {} }
            await loadApprovals();
            toast(E ? 'تمت إضافة الاستكمال ' + E.number : 'تمت الإضافة', 'success');
            // v10: the patient's FIRST action in this workflow is the moment to settle the diagnosis: silent when it is known / decided by the clinic rules,
            // otherwise the «please confirm the diagnosis» dialog — answered once, then stored for the patient and never asked again
            if (window.HIDiagnosis && newApprovalId != null) {
                try { const dx = await window.HIDiagnosis.ensureForApproval(newApprovalId); if (dx && dx.status === 'confirmed') await loadApprovals(); } catch (_) { /* never blocks saving */ }
            }
        } catch (e) { err('خطأ في الإضافة: ' + errMsg(e)); }
        finally { M.saving = false; if ($('hiaSave')) $('hiaSave').disabled = false; }
    }

    /* ══════════════════ EDIT-APPROVAL MODAL (v4) ══════════════════ */
    const editNum = () => String($('hiaEdNum')?.value || '').trim().toUpperCase().replace(/\s+/g, '');
    const addMonthISO = iso => { const [y, m, d] = iso.split('-').map(Number); const last = new Date(y, m + 1, 0).getDate(); return localISO(new Date(y, m, Math.min(d, last))); };
    // anything different from what was loaded? (then closing asks first)
    function editChanged() {
        const o = M.orig; if (!M.editId || !o) return false;
        return editNum() !== o.number || ($('hiaEdIssue')?.value || '') !== o.issue || ($('hiaEdExpiry')?.value || '') !== o.expiry
            || (M.desc || '') !== o.desc || !!($('hiaNewDesc')?.value || '').trim();
    }

    // the patient dialog edits the PATIENT's law; copy it only onto that patient's approvals that have no law yet (an approval already carrying a law is never touched)
    async function fillLawFromPatient(patientId) {
        if (!LAW.on) return;
        try {
            const pr = await axios.get(`${SUPABASE_URL}/rest/v1/patients?select=usufruct_law&id=eq.${encodeURIComponent(patientId)}&limit=1`, { headers: hdrs() });
            const law = String(pr.data?.[0]?.usufruct_law || '').trim(); if (!law) return;
            await axios.patch(`${SUPABASE_URL}/rest/v1/approvals?patient_id=eq.${encodeURIComponent(patientId)}&or=(usufruct_law.is.null,usufruct_law.eq.)`, { usufruct_law: law }, { headers: { ...hdrs(), Prefer: 'return=minimal' } });
        } catch (e) { console.warn('law fill skipped', e?.message); }
    }
    async function openEditModal(id) {
        injectStyles(); closeModal(true);
        Object.assign(M, { patient: null, desc: '', pick: null, saving: false, numSeq: 0, dur: 'month', editId: null, orig: null, ext: null });
        let a = (L.rows || []).find(r => String(r.id) === String(id));
        try {                                                      // always edit the CURRENT database row, not a stale list copy
            const r = await axios.get(`${SUPABASE_URL}/rest/v1/approvals?select=${SEL}&id=eq.${encodeURIComponent(id)}&limit=1`, { headers: hdrs() });
            if (r.data && r.data[0]) a = r.data[0];
        } catch (e) { console.warn('edit: fresh load failed, using the list row', e?.message); }
        if (!a) { toast('تعذر العثور على الموافقة', 'error'); return; }
        const p = a.patients || {}, st = effStatus(a);
        M.editId = a.id;
        M.orig = { patientId: a.patient_id, number: String(a.approval_number || '').trim().toUpperCase(), issue: a.issue_date || '', expiry: a.expiry_date || '', desc: String(a.description || '').replace(/\s+/g, ' ').trim(), status: a.status, branch: branchOf(a), hadBranch: !!String(a.branch || '').trim(), law: String(a.usufruct_law || '').trim(), lawNow: lawOf(a) };
        M.desc = M.orig.desc;

        const ov = document.createElement('div'); ov.id = 'hiaOverlay'; ov.className = 'hia-ov'; ov.dir = 'rtl';
        ov.innerHTML = `
        <div class="hia-modal" role="dialog" aria-modal="true" aria-label="تعديل موافقة تأمين صحي">
          <div class="hia-mhead">
            <div><div style="font-size:18px;font-weight:800">تعديل موافقة تأمين صحي</div><div style="font-size:12px;opacity:.85">عدّل البيانات ثم اضغط «حفظ التعديلات» ليتم التحديث في قاعدة البيانات</div></div>
            <button type="button" id="hiaClose" title="إغلاق" aria-label="إغلاق" style="background:rgba(255,255,255,.18);color:#fff;border:0;border-radius:10px;width:34px;height:34px;font-size:18px;cursor:pointer">✕</button>
          </div>
          <div class="hia-body" id="hiaBody">
            <section class="hia-card" style="padding:14px">
              <div style="font-weight:800;margin-bottom:8px">1) المريض</div>
              <div style="background:#eef2ff;border:1px solid #c7d2fe;border-radius:10px;padding:8px 12px"><b>${esc(p.name || 'غير محدد')}</b> <span dir="ltr" style="color:#64748b;font-size:12px">${esc(p.national_id || '')} · #${esc(a.patient_id ?? '')}</span></div>
              <div style="font-size:11px;color:#64748b;margin-top:6px">لا يمكن تغيير مريض الموافقة من هنا — لو الموافقة مسجلة على مريض خطأ، أضف موافقة جديدة للمريض الصحيح.</div>
            </section>
            <section class="hia-card" style="padding:14px">
              <div style="font-weight:800;margin-bottom:8px">2) بيانات الموافقة <span class="hia-badge" style="background:#f1f5f9;color:#475569;margin-right:6px">${esc(STATUS_AR[st] || st)}</span></div>
              ${a.status === 'sent_to_insurance' ? '<div style="font-size:12px;color:#92400e;background:#fffbeb;border:1px solid #fcd34d;border-radius:10px;padding:6px 10px;margin-bottom:10px">هذه الموافقة «أُرسلت للتأمين» — حالتها ستبقى كما هي بعد التعديل.</div>' : ''}
              <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px">
                <div>
                  <label class="hia-lbl" for="hiaEdNum">رقم الموافقة</label>
                  <input id="hiaEdNum" class="hia-in" dir="ltr" style="font-family:ui-monospace,Consolas,monospace;font-size:14px" value="${esc(M.orig.number)}" autocomplete="off" spellcheck="false">
                  <div id="hiaEdNumHint" style="font-size:11px;margin-top:3px;min-height:16px"></div>
                </div>
                <div><label class="hia-lbl" for="hiaEdIssue">تاريخ الإصدار</label><input id="hiaEdIssue" type="date" class="hia-in" value="${esc(M.orig.issue)}"></div>
                ${BR.on ? branchField('hiaEdBranch', M.orig.branch) : ''}
                ${LAW.on ? `<div><label class="hia-lbl" for="hiaEdLaw">قانون الانتفاع (لهذه الموافقة فقط)</label><input id="hiaEdLaw" class="hia-in" list="hiaLawList" value="${esc(M.orig.lawNow)}" autocomplete="off"><datalist id="hiaLawList">${[...new Set((L.rows || []).map(lawOf).filter(Boolean))].sort((x, y) => x.localeCompare(y, 'ar')).map(l => `<option value="${esc(l)}">`).join('')}</datalist></div>` : ''}
                <div><label class="hia-lbl" for="hiaEdExpiry">تاريخ الانتهاء</label><input id="hiaEdExpiry" type="date" class="hia-in" value="${esc(M.orig.expiry)}">
                  <div id="hiaEdDur" style="font-size:11px;color:#64748b;margin-top:3px;min-height:16px"></div></div>
                <div><label class="hia-lbl">احسب الانتهاء من الإصدار</label>
                  <div style="display:flex;gap:6px;flex-wrap:wrap" id="hiaEdDurChips">${[['month', 'شهر'], ['60', '60 يوم'], ['90', '90 يوم']].map(([k, t]) => `<button type="button" class="hia-chip" data-edur="${k}" style="background:#eef2ff;color:#4338ca;border-color:#c7d2fe">${t}</button>`).join('')}</div></div>
              </div>
            </section>
            <section class="hia-card" style="padding:14px">
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;flex-wrap:wrap;gap:6px">
                <div style="font-weight:800">3) وصف الموافقة</div>
                <div id="hiaDescStat" style="font-size:11px;color:#64748b"></div>
              </div>
              <input id="hiaDescQ" class="hia-in" placeholder="ابحث في الأوصاف (الجاهزة + المستخدمة سابقًا) لتغيير الوصف" autocomplete="off">
              <div id="hiaDescList" class="hia-pick" style="margin-top:6px"><div style="padding:14px;text-align:center;color:#94a3b8">جاري تحميل الأوصاف…</div></div>
              <div id="hiaDescChosen" style="margin-top:8px"></div>
              <div style="margin-top:10px;border-top:1px dashed #cbd5e1;padding-top:10px">
                <label class="hia-lbl" for="hiaNewDesc">لا يوجد وصف مناسب؟ اكتب وصفًا جديدًا (يُقارَن تلقائيًا بالأوصاف الموجودة قبل الإضافة)</label>
                <div style="display:flex;gap:8px;flex-wrap:wrap"><textarea id="hiaNewDesc" rows="2" class="hia-in" style="flex:1;min-width:220px" placeholder="نص الوصف الجديد"></textarea>
                <button type="button" id="hiaAddDesc" class="hia-btn hia-btn-ghost" style="align-self:flex-start">➕ إضافة كوصف جاهز</button></div>
                <div id="hiaNewDescMsg" style="margin-top:8px"></div>
              </div>
            </section>
          </div>
          <div class="hia-foot">
            <button type="button" id="hiaSave" class="hia-btn hia-btn-primary" style="min-width:140px">حفظ التعديلات</button>
            <button type="button" id="hiaCancel" class="hia-btn hia-btn-ghost">إلغاء</button>
            <div id="hiaErr" role="alert" style="color:#dc2626;font-weight:700;font-size:13px;flex:1;min-width:180px"></div>
          </div>
        </div>`;
        document.body.appendChild(ov);
        M.prevOverflow = document.body.style.overflow; document.body.style.overflow = 'hidden';
        document.addEventListener('keydown', onEsc);
        wireEditModal();
        try { M.descItems = await D.load(); } catch (e) { M.descItems = []; console.warn(e); }
        if (!$('hiaOverlay') || M.editId !== a.id) return;           // closed / replaced while the descriptions were loading
        if (M.orig.desc) chooseDesc({ text: M.orig.desc, key: norm(M.orig.desc), predefinedId: null, used: 0, lastUsed: null });   // show the current description as chosen (text kept exactly as stored)
        else renderDescList();
        updateDescStat();
    }

    function wireEditModal() {
        $('hiaClose').onclick = $('hiaCancel').onclick = () => { closeModal(); };
        const num = $('hiaEdNum');
        const latin = t => String(t ?? '').replace(/[٠-٩]/g, d => AR_DIGITS.indexOf(d)).replace(/[۰-۹]/g, d => FA_DIGITS.indexOf(d));
        const setHint = (msg, ok) => { const h = $('hiaEdNumHint'); if (!h) return; h.style.color = ok === true ? '#16a34a' : ok === false ? '#dc2626' : '#64748b'; h.textContent = msg || ''; };
        const checkDup = debounce(async value => {
            const seq = ++M.numSeq;
            try {
                const r = await axios.get(`${SUPABASE_URL}/rest/v1/approvals?select=id,patients(name)&approval_number=eq.${encodeURIComponent(value)}&id=neq.${encodeURIComponent(M.editId)}&limit=1`, { headers: hdrs() });
                if (seq !== M.numSeq || editNum() !== value) return;
                if (r.data && r.data.length) setHint(`⚠ رقم الموافقة مسجل بالفعل${r.data[0].patients?.name ? ' للمريض ' + r.data[0].patients.name : ''}`, false);
            } catch (_) { /* the save-time check is authoritative */ }
        }, 300);
        num.addEventListener('input', () => {
            num.value = latin(num.value).toUpperCase().replace(/\s+/g, '');
            if (num.value === M.orig.number) { setHint(''); return; }
            const v = validateApprovalNumber(num.value);
            if (!v.ok) { setHint('الصيغة غير صحيحة — مثال: 2025-3147B0006706391', false); return; }
            setHint('✓ الصيغة صحيحة', true); checkDup(v.value);
        });
        const refreshDur = () => {
            const i = $('hiaEdIssue').value, x = $('hiaEdExpiry').value, el = $('hiaEdDur'); if (!el) return;
            if (!i || !x) { el.textContent = ''; return; }
            const n = daysBetween(i, x); el.style.color = n < 0 ? '#dc2626' : '#64748b';
            el.textContent = n < 0 ? 'تاريخ الانتهاء قبل الإصدار' : `مدة الصلاحية: ${n} يوم`;
        };
        ['hiaEdIssue', 'hiaEdExpiry'].forEach(id => $(id).addEventListener('change', refreshDur));
        $('hiaEdDurChips').addEventListener('click', e => {
            const b = e.target.closest('[data-edur]'); if (!b) return;
            const issue = $('hiaEdIssue').value; if (!issue) { $('hiaEdIssue').focus(); return; }
            $('hiaEdExpiry').value = b.dataset.edur === 'month' ? addMonthISO(issue) : addDays(issue, Number(b.dataset.edur));
            refreshDur();
        });
        refreshDur();
        wireDescPicker();
        $('hiaSave').onclick = saveEdit;
    }

    async function saveEdit() {
        if (M.saving || !M.editId || !M.orig) return;
        const err = m => { const el = $('hiaErr'); if (el) el.textContent = m || ''; };
        err('');
        const o = M.orig, number = editNum(), issue = $('hiaEdIssue').value, expiry = $('hiaEdExpiry').value; let desc = M.desc || '';
        if (!number) { $('hiaEdNum').focus(); return err('أدخل رقم الموافقة'); }
        const numChanged = number !== o.number;
        if (numChanged) { const v = validateApprovalNumber(number); if (!v.ok) { $('hiaEdNum').focus(); return err(v.message); } }   // an untouched legacy number is never re-validated
        if (!issue) return err('أدخل تاريخ الإصدار');
        if (!expiry) return err('أدخل تاريخ الانتهاء');
        if (expiry < issue) return err('تاريخ الانتهاء قبل تاريخ الإصدار');
        if (!descPrecheck(err)) return;                                         // description is mandatory — it can no longer be cleared
        const hasPending = !!pendingDesc();
        const issueChanged = issue !== o.issue, expiryChanged = expiry !== o.expiry; let descChanged = hasPending || desc !== o.desc;
        const brNew = BR.on && $('hiaEdBranch') ? readBranch('hiaEdBranch') : o.branch;
        if (BR.on && $('hiaEdBranch') && !brNew) { $('hiaEdBranch').focus(); return err('اختر فرع الموافقة — حقل إلزامي'); }
        const lawNew = LAW.on && $('hiaEdLaw') ? String($('hiaEdLaw').value || '').replace(/\s+/g, ' ').trim() : o.lawNow;
        const lawChanged = LAW.on && lawNew !== o.lawNow;
        const branchChanged = brNew !== o.branch;                                   // v5: a legacy approval without a branch must get one before anything else is saved
        if (!numChanged && !issueChanged && !expiryChanged && !descChanged && !branchChanged && !lawChanged) return err('لا توجد تعديلات للحفظ');

        M.saving = true; const btn = $('hiaSave'); btn.disabled = true;
        try {
            if (numChanged) {
                const dup = await axios.get(`${SUPABASE_URL}/rest/v1/approvals?select=id&approval_number=eq.${encodeURIComponent(number)}&id=neq.${encodeURIComponent(M.editId)}&limit=1`, { headers: hdrs() });
                if (dup.data && dup.data.length) { err('رقم الموافقة مسجل بالفعل لموافقة أخرى'); return; }
                if (!extOf(o.number).isExt) {                          // v11: extensions are linked to their main by NUMBER — warn before the link is cut
                    try {
                        const fr = await axios.get(`${SUPABASE_URL}/rest/v1/approvals?select=approval_number&patient_id=eq.${parseInt(o.patientId, 10)}&approval_number=like.${encodeURIComponent(o.number)}*&limit=50`, { headers: hdrs() });
                        const re = new RegExp('^' + o.number.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '_R\\d+$', 'i');
                        const exts = (fr.data || []).map(x => String(x.approval_number)).filter(x => re.test(x));
                        if (exts.length && !confirm(`⚠ لهذه الموافقة ${exts.length} استكمال مسجل (${exts.join('، ')}).\nأرقام الاستكمالات لا تتغير تلقائيًا، فإذا غيّرت رقم الموافقة الأصلية ستنفصل الاستكمالات عنها.\nهل تريد المتابعة؟`)) return;
                    } catch (_) { /* optional safeguard — never blocks saving */ }
                }
            }
            if (issueChanged || expiryChanged) {                       // warn (never block) when another approval of this patient covers the same dates
                try {
                    const ov = await axios.post(`${SUPABASE_URL}/rest/v1/rpc/hi_overlapping_approvals`,
                        { p_patient_id: parseInt(o.patientId, 10), p_issue: issue, p_expiry: expiry, p_exclude: Number(M.editId) }, { headers: hdrs() });
                    const list = ov.data || [];
                    if (list.length) {
                        const txt = list.slice(0, 5).map(a => `• ${a.approval_number} (${a.issue_date} ← ${a.expiry_date})${a.description ? ' — ' + a.description : ''}`).join('\n');
                        if (!confirm(`⚠ لهذا المريض موافقة أخرى تتداخل مع نفس الفترة:\n${txt}\n\nهل تريد الحفظ رغم التداخل؟`)) return;
                    }
                } catch (_) { /* optional safeguard — never blocks saving */ }
            }
            desc = await resolveDescription(err, { skipPromote: desc === o.desc });   // unchanged legacy text is left alone; a typed one is matched / saved first
            if (!desc) return;
            descChanged = desc !== o.desc;
            if (!numChanged && !issueChanged && !expiryChanged && !descChanged && !branchChanged && !lawChanged) { err('لا توجد تعديلات للحفظ'); return; }
            const body = {};                                           // only what really changed
            if (numChanged) body.approval_number = number;
            if (issueChanged) body.issue_date = issue;
            if (expiryChanged) body.expiry_date = expiry;
            if (descChanged) body.description = desc;
            if (branchChanged && BR.on) body.branch = brNew;
            if (lawChanged) body.usufruct_law = lawNew || null;
            if (expiryChanged && o.status !== 'sent_to_insurance') body.status = expiry < localISO() ? 'expired' : 'active';
            if (auditLevel === 0) { body.last_edited_by = userId(); body.last_edited_at = new Date().toISOString(); }   // audit columns exist only when the list could read them

            const r = await axios.patch(`${SUPABASE_URL}/rest/v1/approvals?id=eq.${encodeURIComponent(M.editId)}`, body, { headers: { ...hdrs(), Prefer: 'return=representation' } });
            if (!Array.isArray(r.data) || !r.data.length) { err('لم يتم حفظ التعديل — لا توجد صلاحية لتعديل هذه الموافقة أو أنها لم تعد موجودة'); return; }   // RLS blocks silently with 0 rows

            D.invalidate();                                            // usage counts of descriptions may have changed
            closeModal(true);
            if (typeof window.loadDashboard === 'function') { try { await window.loadDashboard(); } catch (_) {} }
            await loadApprovals();
            toast('تم حفظ التعديلات', 'success');
        } catch (e) { err('خطأ في حفظ التعديل: ' + errMsg(e)); }
        finally { M.saving = false; if ($('hiaSave')) $('hiaSave').disabled = false; }
    }

    /* ══════════════════ APPROVALS LIST ══════════════════ */
    const STATUS_AR = { active: 'سارية', expired: 'منتهية', sent_to_insurance: 'أُرسلت للتأمين' };
    const SEL_BASE = 'id,approval_number,issue_date,expiry_date,status,description,patient_id,patients(id,name,national_id,financial_state,insurance_number,usufruct_law)';
    // who registered / last edited each approval (hi_audit_trail.sql). Optional on the read side: a missing column answers 400 and fetchRows steps down one level.
    const AUDIT_LEVELS = [',created_by,created_at,last_edited_by,last_edited_at', ',created_by,created_at', ''];
    let auditLevel = 0, SEL = '', SEL_INNER = '';
    // v5 — the approval's own branch (approvals.branch, sql/01_approvals_branch_schema.sql). REQUIRED for every new approval: there is no silent default any more.
    // Chosen from the insurer's official list (below) — «＋ فرع آخر…» adds a new name. An approval with no branch shows a red «بدون فرع» badge and can be filtered.
    const KNOWN_BRANCHES = ['فرع القاهرة', 'فرع الجيزة', 'فرع القليوبية', 'رئاسة الهيئة', 'فرع الشرقية', 'فرع الفيوم', 'فرع بنى سويف', 'فرع المنيا', 'فرع المنوفية', 'فرع كفر الشيخ', 'فرع سوهاج', 'فرع البحيرة', 'فرع دمياط', 'فرع قنا', 'فرع الغربية'];
    const LAW = { on: true };                     // approvals.usufruct_law exists (sql/09_approval_level_law.sql): the law is the APPROVAL's own; falls back to the patient's law when the column is missing or empty
    const lawOf = a => String(a?.usufruct_law || a?.patients?.usufruct_law || '').trim();
    const BR = { on: true };                      // flips to false when the column does not exist yet → saving is refused with a clear message (never saved without a branch)
    function setSel() { SEL = SEL_BASE + (BR.on ? ',branch' : '') + (LAW.on ? ',usufruct_law' : '') + AUDIT_LEVELS[auditLevel]; SEL_INNER = SEL.replace('patients(', 'patients!inner('); }
    const brKey = s => String(s || '').replace(/\s+/g, ' ').trim().replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه');
    const KNOWN_MAP = new Map(KNOWN_BRANCHES.map(b => [brKey(b), b]));
    const canonBranch = v => { const t = String(v || '').replace(/\s+/g, ' ').trim(); return t ? (KNOWN_MAP.get(brKey(t)) || t) : ''; };   // «فرع القاهره» and «فرع القاهرة» are the same branch
    const branchOf = a => canonBranch(a?.branch);                                  // '' = no branch recorded
    const LAST_BR_KEY = 'hiApprovalLastBranch';                                    // convenience only: the add dialog opens with the last branch used on this browser (still visible, still changeable)
    const lastBranch = () => { try { return canonBranch(localStorage.getItem(LAST_BR_KEY)); } catch (_) { return ''; } };
    const rememberBranch = b => { try { localStorage.setItem(LAST_BR_KEY, b); } catch (_) { /* optional */ } };
    let _branchNames = [...KNOWN_BRANCHES];
    const branchFilterOptions = () => `<option value="">الكل</option><option value="__none__">بدون فرع</option>${_branchNames.map(b => `<option value="${esc(b)}">${esc(b)}</option>`).join('')}`;
    function refreshBranchUi() { const f = $('hiaBranchFilter'); if (f) { const cur = f.value; f.innerHTML = branchFilterOptions(); f.value = cur; } }
    async function loadBranchNames() {            // official list ∪ any other branch already stored (a name added with «فرع آخر»)
        try {
            const r = await axios.get(`${SUPABASE_URL}/rest/v1/approvals?select=branch&branch=not.is.null&order=id.desc&limit=1000`, { headers: hdrs() });
            _branchNames = [...new Set([...KNOWN_BRANCHES, ...(r.data || []).map(x => canonBranch(x.branch)).filter(Boolean)])];
        } catch (e) { if (/branch/i.test(String(errMsg(e)))) BR.on = false; }
        refreshBranchUi();
    }
    const branchField = (id, val) => {
        const cur = canonBranch(val), names = [...new Set([..._branchNames, ...(cur ? [cur] : [])])];
        return `<div><label class="hia-lbl" for="${id}">فرع الموافقة <span style="color:#dc2626">*</span></label>
          <select id="${id}" class="hia-in"><option value="">— اختر الفرع —</option>${names.map(b => `<option value="${esc(b)}"${b === cur ? ' selected' : ''}>${esc(b)}</option>`).join('')}<option value="__other__">＋ فرع آخر…</option></select>
          <input id="${id}Other" class="hia-in" style="display:none;margin-top:6px" placeholder="اكتب اسم الفرع" autocomplete="off">
          <div style="font-size:11px;color:#64748b;margin-top:3px">إلزامي — يُطبع في غطاء المطالبة وبه تُجمَّع الأغطية</div></div>`;
    };
    function readBranch(id) {                      // the chosen branch (official spelling) or '' when nothing is chosen
        const s = $(id); if (!s) return '';
        return s.value === '__other__' ? canonBranch($(id + 'Other')?.value) : canonBranch(s.value);
    }
    setSel();
    const SORTS = {
        id: { label: 'ترتيب الإدخال', get: a => a.id, num: true },
        patient_id: { label: 'رقم المريض (ID)', get: a => Number(a.patient_id) || 0, num: true },
        name: { label: 'اسم المريض', get: a => a.patients?.name || '' },
        approval_number: { label: 'رقم الموافقة', get: a => a.approval_number || '' },
        insurance_number: { label: 'الرقم التأميني', get: a => a.patients?.insurance_number || '' },
        law: { label: 'قانون الانتفاع', get: a => lawOf(a) },
        branch: { label: 'الفرع', get: a => branchOf(a) },
        issue_date: { label: 'تاريخ الإصدار', get: a => a.issue_date || '' },
        expiry_date: { label: 'تاريخ الانتهاء', get: a => a.expiry_date || '' },
        status: { label: 'الحالة', get: a => effStatus(a) },
    };
    const MODES = { all: 'الكل', name: 'اسم المريض', national_id: 'الرقم القومي', approval_number: 'رقم الموافقة', insurance_number: 'الرقم التأميني', law: 'قانون الانتفاع', description: 'الوصف', patient_id: 'رقم المريض (ID)', branch: 'الفرع' };
    const L = { q: '', mode: 'all', status: 'all', ins: 'all', law: '', branch: '', dateField: 'issue_date', from: '', to: '', sort: 'id', dir: 'desc', page: 1, size: 25, rows: [], truncated: false, names: null, users: {}, seq: 0, mounted: false };

    function effStatus(a) {
        if (a.status === 'sent_to_insurance') return 'sent_to_insurance';
        if (a.status === 'expired' || (a.expiry_date && a.expiry_date < localISO())) return 'expired';
        return 'active';
    }
    const isIns = p => !!(L.names && L.names.has(String(p?.financial_state ?? '').trim().toLowerCase()));
    const insMissing = a => isIns(a.patients) && (!a.patients?.insurance_number || !lawOf(a));

    function serverFilters() {
        let f = '';
        const today = localISO();
        if (L.status === 'active') f += `&status=eq.active&expiry_date=gte.${today}`;
        else if (L.status === 'expired') f += `&or=(status.eq.expired,expiry_date.lt.${today})`;
        else if (L.status === 'sent_to_insurance') f += '&status=eq.sent_to_insurance';
        if (L.from) f += `&${L.dateField}=gte.${encodeURIComponent(L.from)}`;
        if (L.to) f += `&${L.dateField}=lte.${encodeURIComponent(L.to)}`;
        return f;
    }
    function searchQueries() {
        const q = L.q.trim(), f = serverFilters();
        const one = (select, extra) => `select=${select}${extra}${f}`;
        const m = L.mode, qs = [];
        const add = (inner, extra) => qs.push(one(inner ? SEL_INNER : SEL, extra));
        if ((m === 'all' || m === 'approval_number') && likeParams('approval_number', q)) add(false, likeParams('approval_number', q));
        if ((m === 'all' || m === 'name') && likeParams('patients.name', q)) add(true, likeParams('patients.name', q));
        if ((m === 'all' || m === 'national_id') && likeParams('patients.national_id', q)) add(true, likeParams('patients.national_id', q));
        if ((m === 'all' || m === 'insurance_number') && likeParams('patients.insurance_number', q)) add(true, likeParams('patients.insurance_number', q));
        if ((m === 'all' || m === 'law') && LAW.on && likeParams('usufruct_law', q)) add(false, likeParams('usufruct_law', q));
        else if ((m === 'all' || m === 'law') && likeParams('patients.usufruct_law', q)) add(true, likeParams('patients.usufruct_law', q));
        if ((m === 'all' || m === 'description') && likeParams('description', q)) add(false, likeParams('description', q));
        if ((m === 'all' || m === 'patient_id') && /^\d+$/.test(q)) add(false, `&patient_id=eq.${q}`);
        if (BR.on && (m === 'all' || m === 'branch') && likeParams('branch', q)) add(false, likeParams('branch', q));
        return qs;
    }
    function serverOrder() {
        const dir = L.dir === 'asc' ? 'asc' : 'desc';
        const m = { id: 'id', patient_id: 'patient_id', approval_number: 'approval_number', issue_date: 'issue_date', expiry_date: 'expiry_date', status: 'status', branch: 'branch', name: 'patients(name)', insurance_number: 'patients(insurance_number)', law: LAW.on ? 'usufruct_law' : 'patients(usufruct_law)' }[L.sort] || 'id';
        return `&order=${m}.${dir}.nullslast,id.desc`;
    }

    async function fetchRows() {
        for (;;) {
            try { return await fetchRowsOnce(); }
            catch (e) {
                if (e?.response?.status === 400 && LAW.on && /approvals\.usufruct_law|usufruct_law.*does not exist/i.test(String(errMsg(e)))) { LAW.on = false; setSel(); continue; }
                if (e?.response?.status === 400 && BR.on && /branch/i.test(String(errMsg(e)))) { BR.on = false; setSel(); continue; }
                if (e?.response?.status === 400 && auditLevel < AUDIT_LEVELS.length - 1 && /created_|last_edited|column|schema/i.test(String(errMsg(e)))) { auditLevel++; setSel(); continue; }
                throw e;
            }
        }
    }
    async function fetchRowsOnce() {
        const q = L.q.trim();
        const run = async (qstr, cap) => {
            try { return await getCapped(`${SUPABASE_URL}/rest/v1/approvals?${qstr}${serverOrder()}`, cap); }
            catch (e) {
                if (e?.response?.status === 400 && /patients\(/.test(serverOrder())) {          // PostgREST without embedded ordering -> newest first, client sorts
                    return getCapped(`${SUPABASE_URL}/rest/v1/approvals?${qstr}&order=id.desc`, cap);
                }
                throw e;
            }
        };
        if (!q) return run(`select=${SEL}${serverFilters()}`, 3000);
        const qs = searchQueries();
        if (!qs.length) return { rows: [], truncated: false };
        const parts = await Promise.all(qs.map(s => run(s, 1000)));
        const byId = new Map(); parts.forEach(p => p.rows.forEach(r => byId.set(r.id, r)));
        return { rows: [...byId.values()], truncated: parts.some(p => p.truncated) };
    }

    function clientView() {
        let rows = L.rows;
        if (L.ins === 'missing') rows = rows.filter(insMissing);
        else if (L.ins === 'complete') rows = rows.filter(a => isIns(a.patients) && !insMissing(a));
        else if (L.ins === 'non') rows = rows.filter(a => !isIns(a.patients));
        if (L.law) rows = rows.filter(a => lawOf(a) === L.law);
        if (L.branch === '__none__') rows = rows.filter(a => !branchOf(a));
        else if (L.branch) rows = rows.filter(a => branchOf(a) === L.branch);
        const s = SORTS[L.sort] || SORTS.id, mul = L.dir === 'asc' ? 1 : -1;
        return [...rows].sort((a, b) => {
            const x = s.get(a), y = s.get(b);
            const ex = x === '' || x === null || x === undefined, ey = y === '' || y === null || y === undefined;
            if (ex !== ey) return ex ? 1 : -1;                                   // empty values always last
            const c = s.num ? (x - y) : String(x).localeCompare(String(y), 'ar', { numeric: true });
            return c ? c * mul : (b.id - a.id);
        });
    }

    // hide add-approval buttons that index.html declares with an inline onclick (they would duplicate #hiaNew)
    function hideLegacyAddButtons() {
        document.querySelectorAll('[onclick]').forEach(el => {
            if (el.id === 'hiaNew' || el.closest('#hiaOverlay') || el.closest('#hiaToolbar')) return;
            if (/^\s*(?:window\.)?(?:showAddApprovalModal|addApproval)\s*\(/.test(el.getAttribute('onclick') || '')) { el.style.display = 'none'; el.dataset.hiaHidden = '1'; }
        });
    }
    let mounting = null;
    function mountToolbar(box) {
        const cur = $('hiaToolbar');
        if (cur && cur.nextElementSibling === box) return Promise.resolve();   // already mounted right above this list
        if (mounting) return mounting;                                         // single-flight: concurrent loads share one mount
        mounting = mountToolbarOnce(box).finally(() => { mounting = null; });
        return mounting;
    }
    async function mountToolbarOnce(box) {
        injectStyles();
        const bar = document.createElement('div'); bar.id = 'hiaToolbar'; bar.dir = 'rtl'; bar.className = 'hia-card'; bar.style.cssText = 'padding:14px;margin-bottom:14px';
        let laws = []; try { laws = window.HIPatientInsurance ? await window.HIPatientInsurance.getLawOptions() : []; } catch (_) {}
        bar.innerHTML = `
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px">
            <div style="font-size:17px;font-weight:800">سجل موافقات التأمين الصحي</div>
            <div style="display:flex;gap:8px;flex-wrap:wrap">
              <button type="button" id="hiaExport" class="hia-btn hia-btn-ghost">⬇ تصدير Excel</button>
              <button type="button" id="hiaImportBranch" class="hia-btn hia-btn-ghost" title="يقرأ عمودي «رقم الموافقة/رقم الخطاب» و«الفرع/Branch Name» من ملف Excel ويسجّل فرع كل موافقة">⬆ استيراد الفروع من Excel</button>
              <button type="button" id="hiaNew" class="hia-btn hia-btn-primary">➕ موافقة جديدة</button>
            </div>
          </div>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px">
            <div style="grid-column:span 2;min-width:240px"><label class="hia-lbl">بحث</label>
              <div style="display:flex;gap:6px"><select id="hiaMode" class="hia-in" style="max-width:150px">${Object.entries(MODES).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select>
              <input id="hiaQ" class="hia-in" placeholder="اكتب كلمات البحث — الترتيب غير مهم، والهمزات/الياء/التاء المربوطة متسامح فيها" autocomplete="off"></div></div>
            <div><label class="hia-lbl">الحالة</label><select id="hiaStatus" class="hia-in"><option value="all">الكل</option><option value="active">سارية</option><option value="expired">منتهية</option><option value="sent_to_insurance">أُرسلت للتأمين</option></select></div>
            <div><label class="hia-lbl">بيانات التأمين</label><select id="hiaIns" class="hia-in"><option value="all">الكل</option><option value="missing">ناقصة</option><option value="complete">مكتملة</option><option value="non">مرضى غير تأمين</option></select></div>
            <div><label class="hia-lbl">قانون الانتفاع</label><select id="hiaLaw" class="hia-in"><option value="">الكل</option>${laws.map(l => `<option value="${esc(l)}">${esc(l)}</option>`).join('')}</select></div>
            <div><label class="hia-lbl">الفرع</label><select id="hiaBranchFilter" class="hia-in">${branchFilterOptions()}</select></div>
            <div><label class="hia-lbl">فلتر التاريخ</label><select id="hiaDateField" class="hia-in"><option value="issue_date">تاريخ الإصدار</option><option value="expiry_date">تاريخ الانتهاء</option></select></div>
            <div><label class="hia-lbl">من</label><input id="hiaFrom" type="date" class="hia-in"></div>
            <div><label class="hia-lbl">إلى</label><input id="hiaTo" type="date" class="hia-in"></div>
            <div><label class="hia-lbl">ترتيب حسب</label><div style="display:flex;gap:6px"><select id="hiaSort" class="hia-in">${Object.entries(SORTS).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join('')}</select><button type="button" id="hiaDir" class="hia-btn hia-btn-ghost" title="عكس الاتجاه" style="padding:6px 12px">↓</button></div></div>
            <div><label class="hia-lbl">عدد الصفوف</label><select id="hiaSize" class="hia-in"><option>25</option><option>50</option><option>100</option><option>250</option></select></div>
            <div style="display:flex;align-items:flex-end"><button type="button" id="hiaReset" class="hia-btn hia-btn-ghost" style="width:100%">إعادة ضبط</button></div>
          </div>
          <div id="hiaChips" style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px"></div>`;
        document.querySelectorAll('#hiaToolbar').forEach(n => n.remove());     // never two toolbars (= never two «موافقة جديدة» buttons)
        box.parentNode.insertBefore(bar, box);
        const reload = () => { L.page = 1; loadApprovals(); };
        const rerender = () => { L.page = 1; render(); };
        $('hiaQ').addEventListener('input', debounce(() => { L.q = $('hiaQ').value; reload(); }, 400));
        $('hiaMode').onchange = () => { L.mode = $('hiaMode').value; if (L.q.trim()) reload(); };
        ['hiaStatus', 'hiaDateField', 'hiaFrom', 'hiaTo'].forEach(id => $(id).addEventListener('change', () => { L.status = $('hiaStatus').value; L.dateField = $('hiaDateField').value; L.from = $('hiaFrom').value; L.to = $('hiaTo').value; reload(); }));
        $('hiaIns').onchange = () => { L.ins = $('hiaIns').value; rerender(); };
        $('hiaLaw').onchange = () => { L.law = $('hiaLaw').value; rerender(); };
        $('hiaBranchFilter').onchange = () => { L.branch = $('hiaBranchFilter').value; rerender(); };
        $('hiaSort').onchange = () => { L.sort = $('hiaSort').value; sortChanged(); };
        $('hiaDir').onclick = () => { L.dir = L.dir === 'asc' ? 'desc' : 'asc'; sortChanged(); };
        $('hiaSize').onchange = () => { L.size = Number($('hiaSize').value); rerender(); };
        $('hiaNew').onclick = openAddModal;
        $('hiaExport').onclick = exportExcel;
        $('hiaImportBranch').onclick = importBranchesFromExcel;
        $('hiaReset').onclick = () => {
            Object.assign(L, { q: '', mode: 'all', status: 'all', ins: 'all', law: '', branch: '', dateField: 'issue_date', from: '', to: '', sort: 'id', dir: 'desc', page: 1 });
            $('hiaQ').value = ''; $('hiaMode').value = 'all'; $('hiaStatus').value = 'all'; $('hiaIns').value = 'all'; $('hiaLaw').value = ''; $('hiaBranchFilter').value = ''; $('hiaDateField').value = 'issue_date'; $('hiaFrom').value = ''; $('hiaTo').value = ''; $('hiaSort').value = 'id';
            loadApprovals();
        };
        bar.addEventListener('click', e => {                                    // summary chips act as quick filters
            const c = e.target.closest('[data-chip]'); if (!c) return;
            const [k, v] = c.dataset.chip.split(':');
            if (k === 'status') { L.status = v; $('hiaStatus').value = v; reload(); } else if (k === 'ins') { L.ins = v; $('hiaIns').value = v; rerender(); } else if (k === 'branch') { L.branch = v; $('hiaBranchFilter').value = v; rerender(); }
        });
        const wiredBefore = box._hiaWired; box._hiaWired = true;
        if (!wiredBefore) box.addEventListener('click', e => {
            const th = e.target.closest('th[data-sort]');
            if (th) { const k = th.dataset.sort; if (L.sort === k) L.dir = L.dir === 'asc' ? 'desc' : 'asc'; else { L.sort = k; L.dir = (k === 'id' || k.endsWith('_date')) ? 'desc' : 'asc'; } $('hiaSort').value = L.sort; sortChanged(); return; }
            const ea = e.target.closest('[data-hi-edit-approval]'); if (ea) { openEditModal(ea.dataset.hiEditApproval); return; }
            const ex = e.target.closest('[data-hi-extend]'); if (ex) { const row = (L.rows || []).find(r => String(r.id) === ex.dataset.hiExtend); if (row) openAddModal({ extendFrom: row }); else toast('تعذر العثور على الموافقة في القائمة', 'error'); return; }
            const ed = e.target.closest('[data-hi-edit-patient]');
            if (ed && window.HIPatientInsurance) { window.HIPatientInsurance.editForPatient(ed.dataset.hiEditPatient, { onSaved: async () => { await fillLawFromPatient(ed.dataset.hiEditPatient); loadApprovals(); } }); return; }
            const pg = e.target.closest('[data-page]'); if (pg) { L.page = Number(pg.dataset.page); render(); box.scrollIntoView({ block: 'start', behavior: 'smooth' }); return; }
            const cp = e.target.closest('[data-copy]'); if (cp) {
                const val = cp.dataset.copy;
                const fb = () => { try { const ta = document.createElement('textarea'); ta.value = val; ta.style.position = 'fixed'; ta.style.opacity = '0'; document.body.appendChild(ta); ta.select(); const ok = document.execCommand('copy'); document.body.removeChild(ta); toast(ok ? 'تم النسخ' : 'تعذر النسخ', ok ? 'success' : 'error'); } catch (_) { toast('تعذر النسخ', 'error'); } };
                if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(val).then(() => toast('تم النسخ', 'success')).catch(fb); else fb();
            }
        });
        // a re-mounted toolbar starts from the current filter state, not from defaults
        $('hiaQ').value = L.q; $('hiaMode').value = L.mode; $('hiaStatus').value = L.status; $('hiaIns').value = L.ins; $('hiaLaw').value = L.law; $('hiaBranchFilter').value = L.branch;
        $('hiaDateField').value = L.dateField; $('hiaFrom').value = L.from; $('hiaTo').value = L.to; $('hiaSort').value = L.sort; $('hiaSize').value = String(L.size);
        L.mounted = true;
    }
    // server-side sort needs a re-fetch only when the capped set could differ (big sets); small sets sort locally
    function sortChanged() { $('hiaDir').textContent = L.dir === 'asc' ? '↑' : '↓'; if (L.truncated) { L.page = 1; loadApprovals(); } else { L.page = 1; render(); } }

    function renderChips(all, view) {
        const el = $('hiaChips'); if (!el) return;
        const act = all.filter(a => effStatus(a) === 'active').length, exp = all.filter(a => effStatus(a) === 'expired').length, miss = all.filter(insMissing).length;
        const chip = (key, label, n, bg, fg) => `<span class="hia-chip" data-chip="${key}" style="background:${bg};color:${fg}">${label} <b>${n.toLocaleString()}</b></span>`;
        el.innerHTML = chip('status:all', 'المعروض', view.length, '#eef2ff', '#4338ca') + chip('status:active', 'سارية', act, '#dcfce7', '#166534') + chip('status:expired', 'منتهية', exp, '#fee2e2', '#991b1b') + chip('ins:missing', 'بيانات تأمين ناقصة', miss, '#fef3c7', '#92400e')
            + (BR.on && all.some(a => !branchOf(a)) ? chip('branch:__none__', 'بدون فرع', all.filter(a => !branchOf(a)).length, '#fee2e2', '#991b1b') : '')
            + (L.truncated ? '<span class="hia-chip" style="background:#fff7ed;color:#c2410c;cursor:default">تم عرض أول مجموعة فقط — ضيّق البحث أو الفلاتر</span>' : '');
    }

    // «سُجّلت بواسطة» cell: the creator + Cairo time, and (only if the approval was edited later) the last editor + Cairo time on a second line
    function auditCell(a) {
        const nm = id => id ? esc((L.users && L.users[String(id)]) || ('مستخدم ' + String(id).slice(0, 8))) : '—';
        let h = `<div style="font-weight:600">${nm(a.created_by)}</div><div style="font-size:11px;color:#64748b" dir="ltr">${esc(a.created_at ? AUD.cairoTime(a.created_at) : '—')}</div>`;
        if (a.last_edited_by || a.last_edited_at) h += `<div style="margin-top:5px;font-size:11px;color:#b45309">✏️ آخر تعديل: <b>${nm(a.last_edited_by)}</b><div dir="ltr">${esc(AUD.cairoTime(a.last_edited_at))}</div></div>`;
        return h;
    }

    function render() {
        const box = $('approvalsList'); if (!box) return;
        const rows = clientView();
        renderChips(L.rows, rows);
        const pages = Math.max(1, Math.ceil(rows.length / L.size)); if (L.page > pages) L.page = pages;
        const slice = rows.slice((L.page - 1) * L.size, L.page * L.size);
        const arrow = k => L.sort === k ? (L.dir === 'asc' ? ' ▲' : ' ▼') : '';
        const th = (k, label) => `<th data-sort="${k}">${label}${arrow(k)}</th>`;
        const miss = '<span class="hia-badge" style="background:#fee2e2;color:#991b1b">ناقص</span>';
        const today = localISO();
        const extCount = {}; (L.rows || []).forEach(r => { const i = extOf(r.approval_number); if (i.isExt) extCount[i.base] = (extCount[i.base] || 0) + 1; });
        const extTag = a => { const i = extOf(a.approval_number); return i.isExt ? `<div><span class="hia-badge" style="background:#fef3c7;color:#92400e" title="استكمال للموافقة ${esc(i.base)}">↪ استكمال R${i.n}</span></div>` : (extCount[i.base] ? `<div><span class="hia-badge" style="background:#ede9fe;color:#5b21b6" title="لهذه الموافقة استكمالات مسجلة">🔗 ${extCount[i.base]} استكمال</span></div>` : ''); };
        const body = slice.map(a => {
            const p = a.patients || {}, st = effStatus(a), ins = isIns(p);
            const left = a.expiry_date ? daysBetween(today, a.expiry_date) : null;
            const stBadge = st === 'active' ? 'background:#dcfce7;color:#166534' : st === 'expired' ? 'background:#fee2e2;color:#991b1b' : 'background:#dbeafe;color:#1e40af';
            const leftTxt = st === 'active' && left !== null ? `<div style="font-size:11px;color:${left <= 14 ? '#c2410c' : '#64748b'}">متبقي ${left} يوم</div>` : (st === 'expired' && left !== null ? `<div style="font-size:11px;color:#94a3b8">منذ ${-left} يوم</div>` : '');
            return `<tr>
              <td><div style="font-weight:700">${esc(p.name || 'غير محدد')}</div><div style="font-size:11px;color:#64748b" dir="ltr">${p.national_id ? `<button type="button" data-copy="${esc(p.national_id)}" title="نسخ الرقم القومي" style="display:inline-flex;align-items:center;gap:4px;padding:1px 8px;border-radius:6px;border:1px solid #e2e8f0;background:#f1f5f9;color:#334155;font-family:monospace;font-size:11px;font-weight:600;cursor:pointer">⧉ ${esc(p.national_id)}</button>` : ''} · #${esc(a.patient_id ?? '')}</div></td>
              <td><span dir="ltr" style="font-family:monospace">${esc(a.approval_number)}</span> <button type="button" data-copy="${esc(a.approval_number)}" title="نسخ" style="border:0;background:none;cursor:pointer;color:#94a3b8">⧉</button>${extTag(a)}</td>
              <td><span class="hia-badge" style="${stBadge}">${esc(STATUS_AR[st] || st)}</span>${leftTxt}</td>
              <td style="white-space:nowrap"><div>${esc(a.issue_date || '')}</div><div style="color:#64748b">${esc(a.expiry_date || '')}</div></td>
              <td>${ins ? (p.insurance_number ? `<b dir="ltr">${esc(p.insurance_number)}</b>` : miss) : '<span style="color:#cbd5e1">—</span>'}</td>
              <td>${ins ? (lawOf(a) ? esc(lawOf(a)) : miss) : '<span style="color:#cbd5e1">—</span>'}</td>
              <td style="font-size:12px;white-space:nowrap">${branchOf(a) ? esc(branchOf(a)) : '<span class="hia-badge" style="background:#fee2e2;color:#991b1b" title="لم يُسجَّل فرع لهذه الموافقة — افتح «تعديل الموافقة» واختر الفرع">بدون فرع</span>'}</td>
              <td style="white-space:nowrap;font-size:12px">${auditCell(a)}</td>
              <td style="max-width:260px;font-size:12px;color:#475569" title="${esc(a.description || '')}">${esc((a.description || '').length > 90 ? a.description.slice(0, 90) + '…' : (a.description || ''))}</td>
              <td style="white-space:nowrap"><div style="display:flex;flex-direction:column;gap:6px;align-items:flex-start">
                <button type="button" data-hi-edit-approval="${esc(a.id)}" class="hia-chip" style="background:#eef2ff;color:#4338ca;border-color:#c7d2fe">✏️ تعديل الموافقة</button>
                <button type="button" data-hi-extend="${esc(a.id)}" class="hia-chip" style="background:#fffbeb;color:#92400e;border-color:#fde68a" title="إضافة موافقة استكمال (_R) لهذه الموافقة">➕ اضافة استكمال</button>
                ${ins ? `<button type="button" data-hi-edit-patient="${esc(p.id)}" class="hia-chip" style="background:#fff;color:#334155;border-color:#cbd5e1">✏️ ${(p.insurance_number && lawOf(a)) ? 'تعديل' : 'إدخال'} بيانات التأمين</button>` : ''}</div></td>
            </tr>`;
        }).join('');
        const pager = pages > 1 ? `<div style="display:flex;gap:6px;justify-content:center;align-items:center;margin-top:12px;flex-wrap:wrap">
            <button type="button" class="hia-chip" data-page="${Math.max(1, L.page - 1)}" style="background:#f1f5f9">السابق</button>
            <span style="font-size:12px;color:#475569">صفحة ${L.page} من ${pages} — ${rows.length.toLocaleString()} سجل</span>
            <button type="button" class="hia-chip" data-page="${Math.min(pages, L.page + 1)}" style="background:#f1f5f9">التالي</button></div>` : `<div style="text-align:center;font-size:12px;color:#64748b;margin-top:10px">${rows.length.toLocaleString()} سجل</div>`;
        box.innerHTML = `<div class="hia-card" dir="rtl" style="overflow:hidden"><div style="overflow:auto;max-height:70vh"><table class="hia-table"><thead><tr>
            ${th('name', 'المريض')}${th('approval_number', 'رقم الموافقة')}${th('status', 'الحالة')}${th('issue_date', 'الإصدار / الانتهاء')}${th('insurance_number', 'الرقم التأميني')}${th('law', 'قانون الانتفاع')}${th('branch', 'الفرع')}<th class="nosort">سُجّلت بواسطة</th><th class="nosort">الوصف</th><th class="nosort"></th></tr></thead>
            <tbody>${body || '<tr><td colspan="10" style="text-align:center;color:#94a3b8;padding:30px">لا توجد نتائج</td></tr>'}</tbody></table></div></div>${pager}`;
    }

    async function loadApprovals() {
        const box = $('approvalsList'); if (!box) return;
        await mountToolbar(box);
        hideLegacyAddButtons();
        const seq = ++L.seq;
        box.innerHTML = '<div class="hia-card" style="padding:30px;text-align:center;color:#94a3b8">جاري التحميل…</div>';
        try {
            const [res, names] = await Promise.all([fetchRows(), window.HIPatientInsurance ? window.HIPatientInsurance.getInsuranceStateNames().catch(() => null) : null]);
            if (seq !== L.seq) return;                                          // a newer request owns the screen
            L.names = names; L.rows = res.rows; L.truncated = res.truncated;
            try { L.users = await AUD.userNames(res.rows.flatMap(r => [r.created_by, r.last_edited_by])); } catch (_) { L.users = {}; }
            if (seq !== L.seq) return;
            $('hiaDir').textContent = L.dir === 'asc' ? '↑' : '↓';
            render();
        } catch (e) {
            if (seq !== L.seq) return;
            box.innerHTML = '<div class="hia-card" style="padding:20px;color:#dc2626">تعذر تحميل الموافقات: ' + esc(errMsg(e)) + '</div>';
        }
    }

    // v3 — one-off / repeatable import: an Excel with a column «رقم الموافقة» and a column «الفرع» (or «اسم الفرع» / branch) → approvals.branch.
    // Matching is by approval number; rows with an empty branch are skipped (they keep falling back to the default branch).
    function importBranchesFromExcel() {
        if (typeof XLSX === 'undefined') { toast('مكتبة Excel غير محمّلة', 'error'); return; }
        if (!BR.on) { toast('نفّذ ملف sql/01_approvals_branch_schema.sql أولاً (عمود الفرع غير موجود)', 'error'); return; }
        const inp = document.createElement('input'); inp.type = 'file'; inp.accept = '.xlsx,.xls,.csv';
        inp.onchange = async () => {
            const f = inp.files && inp.files[0]; if (!f) return;
            try {
                const wb = XLSX.read(await f.arrayBuffer(), { type: 'array' });
                const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: '' });
                if (!rows.length) { toast('الملف فارغ', 'error'); return; }
                const keys = Object.keys(rows[0]);
                const kNum = keys.find(k => /رقم الموافق|رقم الخطاب|approval/i.test(k)), kBr = keys.find(k => /فرع|branch/i.test(k));
                if (!kNum || !kBr) { toast('لم أجد عمودي «رقم الموافقة / رقم الخطاب» و«الفرع / Branch Name» في الصف الأول من الملف', 'error'); return; }
                const map = new Map();
                rows.forEach(r => { const n = String(r[kNum] ?? '').replace(/\s+/g, '').toUpperCase(), b = canonBranch(r[kBr]); if (n && b) map.set(n, b); });
                if (!map.size) { toast('لا توجد صفوف بها رقم موافقة وفرع', 'error'); return; }
                const dist = {}; map.forEach(b => { dist[b] = (dist[b] || 0) + 1; });
                const txt = Object.entries(dist).sort((a, b) => b[1] - a[1]).map(([b, n]) => `• ${b}: ${n}`).join('\n');
                if (!confirm(`سيتم تسجيل الفرع لـ ${map.size} موافقة:\n${txt}\n\nمتابعة؟`)) return;
                toast('جاري تسجيل الفروع...', 'info');
                const byBranch = new Map(); map.forEach((b, n) => { if (!byBranch.has(b)) byBranch.set(b, []); byBranch.get(b).push(n); });
                let done = 0; const failed = [];
                for (const [b, nums] of byBranch) {
                    for (let i = 0; i < nums.length; i += 100) {              // one PATCH per branch per 100 approval numbers
                        const chunk = nums.slice(i, i + 100);
                        try {
                            const inList = chunk.map(n => `"${n.replace(/"/g, '')}"`).join(',');
                            const r = await axios.patch(`${SUPABASE_URL}/rest/v1/approvals?approval_number=in.(${encodeURIComponent(inList)})`, { branch: b }, { headers: { ...hdrs(), Prefer: 'return=representation' } });
                            done += Array.isArray(r.data) ? r.data.length : 0;
                        } catch (e) { failed.push(...chunk); console.error('branch import chunk', e); }
                    }
                }
                toast(`تم تسجيل الفرع لـ ${done} موافقة من ${map.size} رقم في الملف${failed.length ? ` — فشل ${failed.length}` : ''}`, failed.length ? 'info' : 'success');
                D.invalidate(); _branchNames = [...new Set([...KNOWN_BRANCHES, ...Object.keys(dist)])]; refreshBranchUi();
                await loadApprovals();
            } catch (e) { console.error('branch import', e); toast('تعذر استيراد الفروع: ' + errMsg(e), 'error'); }
        };
        inp.click();
    }
    setTimeout(() => { try { loadBranchNames(); } catch (_) {} }, 2000);

    function exportExcel() {
        const rows = clientView();
        if (!rows.length) { toast('لا توجد بيانات للتصدير', 'error'); return; }
        if (typeof XLSX === 'undefined') { toast('مكتبة Excel غير محمّلة', 'error'); return; }
        const safe = v => (U && U.xlsxSafe) ? U.xlsxSafe(v) : ((typeof v === 'string' && /^[=+\-@\t\r]/.test(v)) ? "'" + v : v);
        const data = rows.map(a => ({
            'المريض': safe(a.patients?.name || ''), 'رقم المريض': a.patient_id, 'الرقم القومي': safe(a.patients?.national_id || ''), 'رقم الموافقة': safe(a.approval_number), 'نوع الموافقة': extOf(a.approval_number).isExt ? 'استكمال R' + extOf(a.approval_number).n : 'أصلية', 'الموافقة الأصلية': safe(extOf(a.approval_number).base),
            'الحالة': STATUS_AR[effStatus(a)], 'تاريخ الإصدار': a.issue_date, 'تاريخ الانتهاء': a.expiry_date,
            'الرقم التأميني': safe(isIns(a.patients) ? (a.patients?.insurance_number || '') : ''), 'قانون الانتفاع': safe(isIns(a.patients) ? lawOf(a) : ''), 'الوصف': safe(a.description || ''), 'الفرع': safe(branchOf(a) || 'بدون فرع'),
            'سُجّلت بواسطة': safe((a.created_by && L.users[String(a.created_by)]) || ''), 'وقت التسجيل (القاهرة)': a.created_at ? AUD.cairoTime(a.created_at) : '',
            'آخر تعديل بواسطة': safe((a.last_edited_by && L.users[String(a.last_edited_by)]) || ''), 'وقت آخر تعديل (القاهرة)': a.last_edited_at ? AUD.cairoTime(a.last_edited_at) : ''
        }));
        const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(data), 'Approvals');
        XLSX.writeFile(wb, `approvals_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.xlsx`);
    }

    /* ══════════════════ overrides + public API ══════════════════ */
    // index.html's addApproval() read the old modal; callers now just open the new one
    async function addApproval() { return openAddModal(); }
    async function showAddApprovalModal() { return openAddModal(); }

    window.loadApprovals = loadApprovals;
    window.showAddApprovalModal = showAddApprovalModal;
    window.addApproval = addApproval;
    window.InsuranceApprovals = { validateApprovalNumber };
    window.HIApprovals = {
        descriptions: { norm, similarity, findSimilar: D.findSimilar, search: D.search, likeWord, load: D.load, add: D.add, promoteAll: D.promoteAll },
        validateApprovalNumber, extInfo: extOf, openAddModal, openEditModal, reload: loadApprovals
    };

    function init() {
        try { injectStyles(); } catch (_) {}
        document.addEventListener('change', e => {            // «＋ فرع آخر…» reveals the free-text box
            const t = e.target; if (!t || (t.id !== 'hiaBranch' && t.id !== 'hiaEdBranch')) return;
            const o = $(t.id + 'Other'); if (o) { o.style.display = t.value === '__other__' ? '' : 'none'; if (t.value === '__other__') o.focus(); }
        });
        window.insuranceApprovalsReady = true; window.hiApprovalsEntryReady = true;
        console.log('✅ HI Approvals Entry module ready');
    }
    if (typeof document !== 'undefined' && document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();