/* ══ HEALTH-INSURANCE WORKFLOW (hi-*) ══ page: «سجل الفواتير المُسجَّلة» ══ */
/**
 * Submitted-bills log (hi-submitted-bills.js)
 *
 * One ROW per submitted bill (= everything saved by ONE press of «حفظ» on the dispensing screen: same approval + same
 * dispensing date + same submission time). Click a row to see the items saved under it.
 *
 *   • Date filter is by SUBMISSION date in CAIRO time (the moment the bill was saved) — default = today.
 *     A switch lets you filter by the dispensing date (service_date) instead.
 *   • Columns: bill no. · submission time (Cairo) · dispensing date · service category · items · total · submitted by ·
 *     patient · national id · insurance no. · diagnosis · قانون الانتفاع · approval no. · status (open / claimed / refunded).
 *   • Filters (instant, no reload): search (patient, ids, approval, bill no., user, diagnosis, item names) · user · category ·
 *     law · status · value range.   Sorting: click any header.   Group by: none / day / user / patient.
 *   • Excel export of what is shown (filters + sorting applied): sheet «الفواتير» (one row per bill, ALL columns) and
 *     sheet «البنود» (every item line of those bills).
 *   • Bill no. = the id of the bill's first saved line (there is no separate bill-number column).
 *
 * Read-only: nothing here writes to the database.
 * Wiring: loader.js → SIDEBAR_BUTTONS id 'submittedbills' · section 'submittedBillsSection' · window.loadSubmittedBills() on open.
 */
(function () {
    'use strict';
    window.submittedBillsReady = false;

    const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';

    // If the diagnosis column is not found automatically (the screen then shows «—»), put its name here.
    // approvalsCol → a column of the approvals table · patientsCol → a column of the patients table.
    const DIAGNOSIS_CFG = { approvalsCol: null, patientsCol: null };

    const PAGE = 1000, MAX_LINES = 500000, ID_CHUNK = 120;   // MAX_LINES = safety ceiling only (a patient search is never close to it)

    // display labels of the service categories (key = service_types.type_name) — same labels the dispensing screen uses
    const CAT_LABEL = {
        'Medication': 'الأدوية', 'Lab Investigation': 'التحاليل الطبية', 'Scan/Radiology': 'الأشعة والتصوير', 'Pathology': 'الباثولوجي',
        'Intervention_Radiology': 'الأشعة التداخلية والقسطرة', 'O.R': 'العمليات والجراحة', 'Medical Care & Consultations': 'الرعاية الطبية والكشف',
        'Specialty & Therapy Services': 'الأقسام التخصصية والعلاج', 'رسوم اقامه': 'الإقامة والمرافق', 'Consumables': 'المستلزمات',
        'Blood Transfusion': 'نقل الدم', 'Other_Services': 'خدمات أخرى'
    };

    const $ = id => document.getElementById(id);
    const esc = v => String(v == null ? '' : v).replace(/[&<>"'`]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' }[c]));
    const hdr = () => (window.getHeaders ? window.getHeaders() : {});
    const toast = (m, t) => { if (window.showToast) window.showToast(m, t || 'info'); else console.log(m); };
    // Click-to-copy national ID button (same behaviour as the SMC submissions module)
    const nidBtn = nid => {
        const v = String(nid == null ? '' : nid).trim();
        if (!v) return '—';
        return `<button type="button" onclick="event.stopPropagation(); hiSbCopyNid(this)" data-value="${esc(v)}" title="نسخ الرقم القومي" dir="ltr" style="display:inline-flex;align-items:center;gap:4px;padding:1px 8px;border-radius:6px;border:1px solid #e2e8f0;background:#f1f5f9;color:#334155;font-family:monospace;font-size:11px;font-weight:600;cursor:pointer">⧉ ${esc(v)}</button>`;
    };
    window.hiSbCopyNid = function (btn) {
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
    const num = v => { const n = Number(v); return isFinite(n) ? n : 0; };
    const round2 = v => Math.round((num(v) + Number.EPSILON) * 100) / 100;
    const money = v => round2(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const errMsg = e => e?.response?.data?.message || e?.message || '';
    const chunk = (arr, n) => { const out = []; for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n)); return out; };
    const lsGet = k => { try { return window.localStorage.getItem(k); } catch (_) { return null; } };
    const lsSet = (k, v) => { try { window.localStorage.setItem(k, v); } catch (_) { /* private mode */ } };

    /* ══════════════ Cairo time ══════════════ */
    const DTF = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
    function cairoParts(d) { const p = {}; DTF.formatToParts(d).forEach(x => { p[x.type] = x.value; }); return p; }
    function toDate(v) {                       // a value with no UTC offset is UTC (how the database stores it)
        let s = String(v || '').trim(); if (!s) return null;
        if (/^\d{4}-\d{2}-\d{2}[T ]\d/.test(s) && !/(Z|[+-]\d{2}(:?\d{2})?)$/.test(s)) s = s.replace(' ', 'T') + 'Z';
        const d = new Date(s); return isNaN(d.getTime()) ? null : d;
    }
    function cairoTime(v) {                    // → «YYYY-MM-DD HH:mm» in Cairo
        if (!v) return '—'; if (/^\d{4}-\d{2}-\d{2}$/.test(String(v))) return String(v);
        const d = toDate(v); if (!d) return String(v);
        const p = cairoParts(d); return `${p.year}-${p.month}-${p.day} ${p.hour === '24' ? '00' : p.hour}:${p.minute}`;
    }
    const cairoDay = v => { const t = cairoTime(v); return t === '—' ? '' : t.slice(0, 10); };
    const todayCairo = () => { const p = cairoParts(new Date()); return `${p.year}-${p.month}-${p.day}`; };
    function cairoOffsetMs(utcMs) {            // Cairo wall clock − UTC at that instant (handles Egypt's summer time)
        const p = cairoParts(new Date(utcMs));
        return Date.UTC(+p.year, +p.month - 1, +p.day, (+p.hour) % 24, +p.minute, +p.second) - Math.floor(utcMs / 1000) * 1000;
    }
    function cairoDayStartUtc(iso) {           // the UTC instant at which this Cairo calendar day begins
        const [y, m, d] = iso.split('-').map(Number), guess = Date.UTC(y, m - 1, d);
        let t = guess - cairoOffsetMs(guess); t = guess - cairoOffsetMs(t);
        return new Date(t).toISOString();
    }
    function addDays(iso, n) { const [y, m, d] = iso.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10); }
    const firstOfMonth = iso => iso.slice(0, 8) + '01';
    function prevMonth(iso) { const [y, m] = iso.split('-').map(Number); const a = new Date(Date.UTC(y, m - 2, 1)), b = new Date(Date.UTC(y, m - 1, 0)); return [a.toISOString().slice(0, 10), b.toISOString().slice(0, 10)]; }

    /* ══════════════ text helpers ══════════════ */
    const AR_DIG = '٠١٢٣٤٥٦٧٨٩', FA_DIG = '۰۱۲۳۴۵۶۷۸۹';
    function norm(s) {
        return String(s == null ? '' : s).toLowerCase()
            .replace(/[٠-٩]/g, c => AR_DIG.indexOf(c)).replace(/[۰-۹]/g, c => FA_DIG.indexOf(c))
            .replace(/[\u064B-\u065F\u0670\u0640]/g, '').replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/\s+/g, ' ').trim();
    }
    const xlsxSafe = v => (typeof v === 'string' && /^[=+\-@\t\r]/.test(v)) ? "'" + v : v;

    /* ══════════════ state ══════════════ */
    const COLS = [
        { k: 'billNo',   label: 'رقم الصرف',               num: true,  get: b => b.billNo,       cell: b => `<b dir="ltr">#${esc(b.billNo)}</b>` },
        { k: 'at',       label: 'وقت التسجيل (القاهرة)',   num: true,  get: b => b.atMs,         cell: b => `<span dir="ltr" style="white-space:nowrap">${esc(cairoTime(b.at))}</span>` },
        { k: 'service',  label: 'تاريخ الصرف',              get: b => b.serviceDate,              cell: b => `<span dir="ltr">${esc(b.serviceDate || '—')}</span>` },
        { k: 'cat',      label: 'فئة الخدمة',               get: b => b.catLabel,                 cell: b => catCell(b) },
        { k: 'items',    label: 'البنود',                   num: true,  get: b => b.lines.length, cell: b => `<b>${b.lines.length}</b>` },
        { k: 'total',    label: 'القيمة (ج.م)',             num: true,  get: b => b.total,        cell: b => `<b>${money(b.total)}</b>${b.refundedValue > 0 ? `<div class="sb-sub" style="color:#be123c">مرتجع ${money(b.refundedValue)}</div>` : ''}` },
        { k: 'by',       label: 'سُجّل بواسطة',             get: b => b.byName,                   cell: b => `${esc(b.byName)}${b.edit ? `<div class="sb-sub" style="color:#b45309">✏️ ${esc(b.edit.by)} · ${esc(cairoTime(b.edit.at))}</div>` : ''}` },
        { k: 'patient',  label: 'المريض',                   get: b => b.patientName,              cell: b => `<b>${esc(b.patientName || '—')}</b>` },
        { k: 'nid',      label: 'الرقم القومي',             get: b => b.nid,                      cell: b => nidBtn(b.nid) },
        { k: 'ins',      label: 'الرقم التأميني',           get: b => b.insNo,                    cell: b => `<span dir="ltr">${esc(b.insNo || '—')}</span>` },
        { k: 'dx',       label: 'التشخيص',                  get: b => b.dx,                       cell: b => `<span title="${esc(b.dx)}">${esc(b.dx ? (b.dx.length > 40 ? b.dx.slice(0, 40) + '…' : b.dx) : '—')}</span>` },
        { k: 'law',      label: 'قانون الانتفاع',           get: b => b.law,                      cell: b => esc(b.law || '—') },
        { k: 'approval', label: 'رقم الموافقة',             get: b => b.approvalNo,               cell: b => `<span dir="ltr" style="font-family:monospace">${esc(b.approvalNo || '—')}</span>` },
        { k: 'status',   label: 'الحالة',                   get: b => b.statusLabel,              cell: b => statusBadge(b) },
    ];
    const STATUS_LABEL = { open: 'مفتوح', claimed: 'مُطالَب به', refunded: 'مرتجع كليًا', partial: 'مرتجع جزئيًا' };
    const STATUS_CSS = { open: 'background:#e0f2fe;color:#075985', claimed: 'background:#fef3c7;color:#92400e', refunded: 'background:#fee2e2;color:#991b1b', partial: 'background:#ffedd5;color:#9a3412' };

    const S = {
        preset: 'today', from: '', to: '', dateBy: 'submitted',
        q: '', user: '', cat: '', law: '', status: '', min: '', max: '',
        group: 'none', sort: 'at', dir: 'desc', page: 1, size: 50,
        pid: '', note: '', prog: 0,
        bills: [], lineCount: 0, truncated: false, loading: false, seq: 0, loadedAt: null, error: '',
        expanded: new Set(), hidden: new Set(), auto: false, timer: null, built: false,
        dxApprovals: DIAGNOSIS_CFG.approvalsCol, dxPatients: DIAGNOSIS_CFG.patientsCol, probed: false, lineTry: 0
    };
    try { const h = JSON.parse(lsGet('sbHiddenCols') || '[]'); if (Array.isArray(h)) h.forEach(k => S.hidden.add(k)); } catch (_) {}
    { const sz = parseInt(lsGet('sbPageSize'), 10); if ([25, 50, 100, 200].includes(sz)) S.size = sz; }

    let typeNames = {}, typeOrder = {}, view = [];     // service_types id → name / order ; the filtered+sorted bills currently on screen

    /* ══════════════ data ══════════════ */
    async function getAll(url, cap) {                  // pages of 1000 (the API never returns more per request)
        const rows = [], max = cap == null ? MAX_LINES : cap;
        for (let from = 0; from < max; from += PAGE) {
            const r = await axios.get(url, { headers: { ...hdr(), Range: `${from}-${from + PAGE - 1}`, 'Range-Unit': 'items' } });
            const part = r.data || []; rows.push(...part); S.prog += part.length; if (S.loading) renderStatus();
            if (part.length < PAGE) return { rows, truncated: false };
        }
        return { rows, truncated: true };
    }

    /* patient search done on the SERVER: patient → approvals → every purchase line in the period (no 30k ceiling) */
    async function patientApprovalIds() {
        const raw = String(S.pid || '').replace(/[٠-٩]/g, c => AR_DIG.indexOf(c)).replace(/[۰-۹]/g, c => FA_DIG.indexOf(c)).replace(/[,()*"\\%]/g, ' ').replace(/\s+/g, ' ').trim();
        if (!raw) return { ids: [], truncated: false, patients: 0 };
        const numeric = /^\d+$/.test(raw), ilike = encodeURIComponent('*' + raw.split(' ').join('*') + '*'), eq = encodeURIComponent(raw);
        const filters = numeric ? [`or=(national_id.eq.${eq},insurance_number.eq.${eq})`]
                                : [`or=(name.ilike.${ilike},insurance_number.eq.${eq})`, `name=ilike.${ilike}`];   // 2nd = fallback if insurance_number is numeric-typed
        let pats = null, lastErr = null;
        for (const f of filters) {
            try { pats = await getAll(`${SUPABASE_URL}/rest/v1/patients?select=id&${f}`, 2000); break; }
            catch (e) { if (e?.response?.status !== 400) throw e; lastErr = e; }
        }
        if (!pats) throw lastErr;
        const ids = [];
        for (const part of chunk([...new Set(pats.rows.map(p => p.id))], ID_CHUNK)) {
            const r = await getAll(`${SUPABASE_URL}/rest/v1/approvals?select=id&patient_id=in.(${part.map(encodeURIComponent).join(',')})`, 20000);
            r.rows.forEach(a => ids.push(a.id));
        }
        return { ids: [...new Set(ids)], truncated: pats.truncated, patients: pats.rows.length };
    }
    async function fetchPatientLines(cols, pat) {
        const rows = []; let truncated = pat.truncated;
        for (const part of chunk(pat.ids, 80)) {
            const budget = MAX_LINES - rows.length; if (budget <= 0) { truncated = true; break; }
            const res = await getAll(linesUrl(cols, `&approval_id=in.(${part.map(encodeURIComponent).join(',')})`), budget);
            rows.push(...res.rows); if (res.truncated) truncated = true;
        }
        return { rows, truncated };
    }

    async function probeDiagnosis() {                  // find the diagnosis column(s) once
        if (S.probed) return; S.probed = true;
        const pick = row => {
            if (!row) return null;
            const keys = Object.keys(row).filter(k => /diagnos/i.test(k) && !/(^|_)(status|source|confirmed?|by|at|date|id|score|suggested?|conf)($|_)/i.test(k));
            return keys.find(k => /^diagnosis$/i.test(k)) || keys[0] || null;
        };
        const one = async t => { try { return ((await axios.get(`${SUPABASE_URL}/rest/v1/${t}?select=*&limit=1`, { headers: hdr() })).data || [])[0]; } catch (_) { return null; } };
        const [a, p] = await Promise.all([S.dxApprovals ? null : one('approvals'), S.dxPatients ? null : one('patients')]);
        if (!S.dxApprovals) S.dxApprovals = pick(a);
        if (!S.dxPatients) S.dxPatients = pick(p);
        console.log('🧾 submitted-bills: diagnosis columns →', { approvals: S.dxApprovals, patients: S.dxPatients });
    }

    async function loadTypes() {
        if (Object.keys(typeNames).length) return;
        try {
            const r = await axios.get(`${SUPABASE_URL}/rest/v1/service_types?select=id,type_name,display_order&limit=1000`, { headers: hdr() });
            (r.data || []).forEach(t => { typeNames[String(t.id)] = t.type_name; typeOrder[String(t.id)] = t.display_order == null ? 999 : Number(t.display_order); });
        } catch (e) { console.warn('service types lookup failed', e); }
    }

    function linesUrl(cols, extra) {
        let u = `${SUPABASE_URL}/rest/v1/purchases?select=${cols}`;
        if (S.dateBy === 'submitted') u += `&created_at=gte.${cairoDayStartUtc(S.from)}&created_at=lt.${cairoDayStartUtc(addDays(S.to, 1))}`;
        else u += `&service_date=gte.${S.from}&service_date=lte.${S.to}`;
        return u + (extra || '') + '&order=created_at.desc,id.desc';
    }
    async function fetchLines() {
        const BASE = 'id,approval_id,service_item_id,quantity,unit_price,service_date,created_by,created_at';
        const STATE = ',claim_id,is_refunded,refund_id', EXT = ',custom_item_name,custom_type_id,stay_from,stay_to', AUDC = ',last_edited_by,last_edited_at';
        const tries = [BASE + STATE + EXT + AUDC, BASE + STATE + EXT, BASE + STATE, BASE];     // columns not migrated yet → next, narrower list
        let lastErr = null;
        const pat = S.pid ? await patientApprovalIds() : null;
        if (pat && !pat.ids.length) { S.note = pat.patients ? 'لا توجد موافقات لهذا المريض.' : 'لم يتم العثور على مريض بهذا البحث.'; return { rows: [], truncated: false }; }
        if (pat) S.note = `🔎 بحث كامل: ${pat.patients.toLocaleString()} مريض · ${pat.ids.length.toLocaleString()} موافقة — كل سجلاتهم في الفترة المختارة.`;
        for (let i = S.lineTry; i < tries.length; i++) {
            try { const res = pat ? await fetchPatientLines(tries[i], pat) : await getAll(linesUrl(tries[i])); S.lineTry = i; return res; }
            catch (e) { if (e?.response?.status !== 400) throw e; lastErr = e; }
        }
        throw lastErr;
    }

    async function lookup(table, select, ids, filterCol) {      // batched `id=in.(…)` lookups
        const out = [];
        const parts = chunk([...new Set(ids.filter(x => x != null && x !== ''))], ID_CHUNK);
        for (let i = 0; i < parts.length; i += 4) {      // 4 requests at a time (big periods have thousands of ids)
            const rs = await Promise.all(parts.slice(i, i + 4).map(part => axios.get(`${SUPABASE_URL}/rest/v1/${table}?select=${select}&${filterCol || 'id'}=in.(${part.map(encodeURIComponent).join(',')})&limit=1000`, { headers: hdr() })));
            rs.forEach(r => out.push(...(r.data || [])));
        }
        return out;
    }

    async function fetchApprovals(ids) {
        const mk = dx => `id,approval_number,patient_id,issue_date,expiry_date,description,usufruct_law${dx && S.dxApprovals ? ',' + S.dxApprovals : ''},patients(id,name,national_id,insurance_number,usufruct_law${dx && S.dxPatients ? ',' + S.dxPatients : ''})`;
        try { return await lookup('approvals', mk(true), ids); }
        catch (e) { if (e?.response?.status !== 400) throw e; S.dxApprovals = S.dxPatients = null; return lookup('approvals', mk(false), ids); }
    }

    async function names(ids) {                                    // auth uid → display name (profiles)
        const out = {}, want = [...new Set(ids.filter(Boolean).map(String))];
        try {
            for (const part of chunk(want, 100)) {
                const r = await axios.get(`${SUPABASE_URL}/rest/v1/profiles?select=*&id=in.(${part.map(encodeURIComponent).join(',')})&limit=1000`, { headers: hdr() });
                (r.data || []).forEach(u => { out[String(u.id)] = ['full_name', 'username', 'email'].map(c => u[c]).find(Boolean) || ''; });
            }
        } catch (e) { console.warn('user names lookup failed', e); }
        want.forEach(id => { if (!out[id]) out[id] = 'مستخدم ' + id.slice(0, 8); });
        return out;
    }

    function buildBills(lines, approvals, items, claims, users) {
        const apById = {}; approvals.forEach(a => { apById[a.id] = a; });
        const itemById = {}; items.forEach(i => { itemById[i.id] = i; });
        const groups = new Map();
        lines.forEach(r => {
            const k = `${r.approval_id}|${r.service_date || ''}|${r.created_at || ''}`;
            if (!groups.has(k)) groups.set(k, []);
            groups.get(k).push(r);
        });
        const bills = [];
        groups.forEach((rows, key) => {
            rows.sort((a, b) => num(a.id) - num(b.id));
            const first = rows[0], ap = apById[first.approval_id] || {}, pt = ap.patients || {};
            const ls = rows.map(r => {
                const it = itemById[r.service_item_id];
                const tid = r.custom_type_id != null ? String(r.custom_type_id) : (it && it.type_id != null ? String(it.type_id) : '');
                const tname = typeNames[tid] || '';
                const cat = tname ? (CAT_LABEL[tname] || tname) : '—';
                const name = r.custom_item_name ? String(r.custom_item_name).replace(/&amp;/gi, '&').trim() : (it ? String(it.item_name || '').replace(/&amp;/gi, '&').trim() : (r.service_item_id != null ? '#' + r.service_item_id : '—'));
                return { id: r.id, name, custom: !!r.custom_item_name, cat, catOrder: typeOrder[tid] == null ? 999 : typeOrder[tid], qty: num(r.quantity), price: num(r.unit_price),
                         total: round2(num(r.quantity) * num(r.unit_price)), stayFrom: r.stay_from || '', stayTo: r.stay_to || '', claimId: r.claim_id || null, refunded: r.is_refunded === true };
            });
            const cats = [...new Map(ls.map(l => [l.cat, l.catOrder])).entries()].sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0], 'ar')).map(x => x[0]);
            const total = round2(ls.reduce((s, l) => s + l.total, 0));
            const refundedValue = round2(ls.filter(l => l.refunded).reduce((s, l) => s + l.total, 0));
            const claimNos = [...new Set(ls.map(l => l.claimId).filter(Boolean).map(id => claims[id] || ('#' + id)))];
            const nRef = ls.filter(l => l.refunded).length;
            const status = nRef === ls.length ? 'refunded' : (claimNos.length ? 'claimed' : (nRef ? 'partial' : 'open'));
            const ed = rows.filter(r => r.last_edited_at).sort((a, b) => String(b.last_edited_at).localeCompare(String(a.last_edited_at)))[0];
            const d = toDate(first.created_at);
            const b = {
                key, billNo: first.id, approvalId: first.approval_id, at: first.created_at || '', atMs: d ? d.getTime() : 0, day: cairoDay(first.created_at),
                serviceDate: first.service_date || '', lines: ls, cats, catLabel: cats.join('، '), total, refundedValue,
                by: first.created_by || null, byName: first.created_by ? users[String(first.created_by)] : '—',
                edit: ed ? { by: ed.last_edited_by ? users[String(ed.last_edited_by)] : '—', at: ed.last_edited_at } : null,
                patientName: pt.name || '', nid: pt.national_id || '', insNo: pt.insurance_number || '', law: ap.usufruct_law || '',
                dx: String((S.dxApprovals && ap[S.dxApprovals]) || (S.dxPatients && pt[S.dxPatients]) || '').trim(),
                approvalNo: ap.approval_number || '', approvalIssue: ap.issue_date || '', approvalExpiry: ap.expiry_date || '', approvalDesc: ap.description || '',
                status, statusLabel: STATUS_LABEL[status], claimNos
            };
            b.hay = norm([b.billNo, b.patientName, b.nid, b.insNo, b.law, b.dx, b.approvalNo, b.byName, b.catLabel, b.approvalDesc, ...ls.map(l => l.name)].join(' | '));
            bills.push(b);
        });
        return bills;
    }

    async function load() {
        if (!S.from || !S.to) { toast('اختر الفترة أولًا', 'error'); return; }
        if (S.from > S.to) { toast('تاريخ البداية بعد تاريخ النهاية', 'error'); return; }
        const seq = ++S.seq, rng = { from: S.from, to: S.to, dateBy: S.dateBy }; S.loading = true; S.error = ''; S.note = ''; S.prog = 0; renderStatus();
        try {
            await Promise.all([probeDiagnosis(), loadTypes()]);
            const { rows: lines, truncated } = await fetchLines();
            if (seq !== S.seq) return;
            const approvals = await fetchApprovals(lines.map(r => r.approval_id));
            const items = await lookup('service_items_backup', 'id,item_name,type_id', lines.map(r => r.service_item_id));
            let claims = {};
            try { (await lookup('financial_claims', 'id,claim_number', lines.map(r => r.claim_id))).forEach(c => { claims[c.id] = c.claim_number; }); } catch (_) { claims = {}; }
            const users = await names(lines.flatMap(r => [r.created_by, r.last_edited_by]));
            if (seq !== S.seq) return;
            S.bills = buildBills(lines, approvals, items, claims, users);
            S.lineCount = lines.length; S.truncated = truncated; S.loaded = rng; S.loadedAt = new Date(); S.page = 1;
            S.expanded = new Set([...S.expanded].filter(k => S.bills.some(b => b.key === k)));
            fillFilterOptions();
        } catch (e) {
            if (seq !== S.seq) return;
            console.error('submitted-bills load', e); S.error = errMsg(e) || 'خطأ في التحميل'; S.bills = []; S.lineCount = 0;
        } finally { if (seq === S.seq) { S.loading = false; render(); } }
    }

    /* ══════════════ filtering / sorting ══════════════ */
    function compute() {
        const terms = norm(S.q).split(' ').filter(Boolean);
        const min = S.min === '' ? null : num(S.min), max = S.max === '' ? null : num(S.max);
        let list = S.bills.filter(b =>
            (!S.user || b.by === S.user) && (!S.cat || b.cats.includes(S.cat)) && (!S.law || b.law === S.law) && (!S.status || b.status === S.status) &&
            (min == null || b.total >= min) && (max == null || b.total <= max) && terms.every(t => b.hay.includes(t)));
        const col = COLS.find(c => c.k === S.sort) || COLS[1], mul = S.dir === 'asc' ? 1 : -1;
        list.sort((a, b) => {
            const x = col.get(a), y = col.get(b);
            const c = col.num ? (num(x) - num(y)) : String(x == null ? '' : x).localeCompare(String(y == null ? '' : y), 'ar', { numeric: true });
            return c ? c * mul : (b.billNo - a.billNo);
        });
        if (S.group !== 'none') {
            const order = [], buckets = new Map();
            list.forEach(b => { const k = groupKey(b); if (!buckets.has(k)) { buckets.set(k, []); order.push(k); } buckets.get(k).push(b); });
            list = order.flatMap(k => buckets.get(k));
        }
        return list;
    }
    const groupKey = b => S.group === 'day' ? (b.day || '—') : S.group === 'user' ? (b.byName || '—') : S.group === 'patient' ? (b.patientName || '—') + (b.nid ? ' · ' + b.nid : '') : '';
    const groupLabel = k => S.group === 'day' ? '📅 ' + k : S.group === 'user' ? '👤 ' + k : '🧑 ' + k;

    /* ══════════════ rendering ══════════════ */
    function injectStyles() {
        if ($('sbStyle')) return;
        const st = document.createElement('style'); st.id = 'sbStyle';
        st.textContent = `
        #submittedBillsSection .sb-wrap{max-width:100%;margin:0 auto}
        .sb-hero{background:linear-gradient(135deg,#0f766e,#0d9488);color:#fff;border-radius:18px;padding:16px 22px;margin-bottom:12px}
        .sb-hero h2{font-size:21px;font-weight:800;margin:0}.sb-hero p{opacity:.9;font-size:13px;margin:4px 0 0}
        .sb-panel{background:#fff;border:1px solid #e5e7eb;border-radius:16px;padding:12px 14px;margin-bottom:10px;box-shadow:0 1px 2px rgba(0,0,0,.04)}
        .sb-row{display:flex;flex-wrap:wrap;gap:8px;align-items:end}
        .sb-f{display:flex;flex-direction:column;gap:3px;min-width:120px}
        .sb-f label{font-size:11.5px;font-weight:700;color:#475569}
        .sb-in{border:1px solid #cbd5e1;border-radius:10px;padding:7px 10px;font-size:13px;background:#fff;min-width:0}
        .sb-in:focus{outline:2px solid #99f6e4;border-color:#0d9488}
        .sb-btn{border:0;border-radius:10px;padding:8px 14px;font-weight:800;font-size:13px;cursor:pointer;background:#0d9488;color:#fff}
        .sb-btn:hover{background:#0f766e}.sb-btn:disabled{opacity:.5;cursor:wait}
        .sb-btn.sec{background:#e2e8f0;color:#334155}.sb-btn.sec:hover{background:#cbd5e1}
        .sb-btn.x{background:#16a34a}.sb-btn.x:hover{background:#15803d}
        .sb-chip{border:1px solid #e2e8f0;background:#f8fafc;border-radius:999px;padding:5px 13px;font-size:12.5px;font-weight:700;cursor:pointer;color:#475569}
        .sb-chip.on{background:#ccfbf1;border-color:#0d9488;color:#0f766e}
        .sb-sum{display:flex;flex-wrap:wrap;gap:8px}
        .sb-sum div{background:#f0fdfa;border:1px solid #99f6e4;border-radius:12px;padding:7px 14px;font-size:12px;color:#115e59}
        .sb-sum b{display:block;font-size:17px;color:#0f172a}
        .sb-tw{overflow:auto;max-height:72vh;border:1px solid #e5e7eb;border-radius:14px;background:#fff}
        table.sb-t{width:100%;border-collapse:separate;border-spacing:0;font-size:12.5px}
        .sb-t th{position:sticky;top:0;z-index:2;background:#f8fafc;color:#475569;font-weight:800;text-align:right;padding:9px 10px;border-bottom:1px solid #e2e8f0;white-space:nowrap;cursor:pointer;user-select:none}
        .sb-t th.nos{cursor:default}
        .sb-t td{padding:8px 10px;border-bottom:1px solid #f1f5f9;vertical-align:top}
        .sb-t tr.sb-bill{cursor:pointer}.sb-t tr.sb-bill:hover{background:#f0fdfa}
        .sb-t tr.sb-bill.open{background:#ecfeff}
        .sb-arrow{display:inline-block;transition:transform .12s;color:#64748b}.sb-bill.open .sb-arrow{transform:rotate(-90deg)}
        .sb-sub{font-size:11px;color:#64748b;margin-top:2px}
        .sb-badge{display:inline-block;border-radius:999px;padding:2px 10px;font-size:11.5px;font-weight:800;white-space:nowrap}
        .sb-grp td{background:#f1f5f9;font-weight:800;color:#0f172a;border-bottom:1px solid #cbd5e1}
        .sb-det td{background:#f8fafc;padding:10px 14px 14px}
        .sb-det table{width:100%;border-collapse:collapse;font-size:12.5px;background:#fff;border:1px solid #e2e8f0;border-radius:10px}
        .sb-det th{position:static;background:#f1f5f9;cursor:default;padding:6px 8px}.sb-det td{background:#fff;padding:6px 8px;border-top:1px solid #eef2f6}
        .sb-meta{display:flex;flex-wrap:wrap;gap:6px 18px;font-size:12px;color:#475569;margin-bottom:8px}
        .sb-meta b{color:#0f172a}
        .sb-empty{text-align:center;color:#94a3b8;padding:40px 0;font-size:14px}
        .sb-cols{position:relative}.sb-cols summary{list-style:none;cursor:pointer}.sb-cols summary::-webkit-details-marker{display:none}
        .sb-cols .sb-pop{position:absolute;z-index:30;background:#fff;border:1px solid #e2e8f0;border-radius:12px;box-shadow:0 10px 30px rgba(0,0,0,.15);padding:8px 12px;min-width:200px;margin-top:4px;inset-inline-start:0}
        .sb-cols .sb-pop label{display:flex;gap:6px;align-items:center;font-size:12.5px;padding:3px 0;cursor:pointer}
        .sb-pager{display:flex;gap:8px;justify-content:center;align-items:center;margin-top:10px;font-size:12.5px;color:#475569;flex-wrap:wrap}`;
        document.head.appendChild(st);
    }

    function buildSection() {
        if (S.built && $('sbBody')) return true;
        let sec = $('submittedBillsSection');
        if (!sec) {
            const main = document.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen') || document.querySelector('main .flex-1') || document.querySelector('main');
            if (!main) return false;
            sec = document.createElement('div'); sec.id = 'submittedBillsSection'; sec.className = 'section hidden'; main.appendChild(sec);
        }
        injectStyles();
        sec.dir = 'rtl';
        const today = todayCairo();
        S.from = S.from || today; S.to = S.to || today;
        sec.innerHTML = `
        <div class="sb-wrap">
          <div class="sb-hero"><h2>📑 سجل الفواتير المُسجَّلة</h2><p>كل فاتورة صرف مُسجَّلة في صف واحد — اضغط على الصف لعرض البنود المحفوظة تحتها. الفلتر الأساسي بتاريخ <b>التسجيل</b> (وقت الحفظ بتوقيت القاهرة) وليس تاريخ الصرف.</p></div>
          <div class="sb-panel">
            <div class="sb-row">
              <div class="sb-f"><label>الفترة</label><div style="display:flex;gap:6px;flex-wrap:wrap" id="sbPresets">
                <button type="button" class="sb-chip" data-sb="preset" data-p="today">اليوم</button>
                <button type="button" class="sb-chip" data-sb="preset" data-p="yesterday">أمس</button>
                <button type="button" class="sb-chip" data-sb="preset" data-p="last7">آخر 7 أيام</button>
                <button type="button" class="sb-chip" data-sb="preset" data-p="month">هذا الشهر</button>
                <button type="button" class="sb-chip" data-sb="preset" data-p="lastmonth">الشهر الماضي</button></div></div>
              <div class="sb-f"><label>من</label><input type="date" id="sbFrom" class="sb-in"></div>
              <div class="sb-f"><label>إلى</label><input type="date" id="sbTo" class="sb-in"></div>
              <div class="sb-f"><label>الفلترة بتاريخ</label><select id="sbDateBy" class="sb-in"><option value="submitted">التسجيل (وقت الحفظ)</option><option value="service">الصرف الفعلي</option></select></div>
              <div class="sb-f" style="flex:1;min-width:240px"><label>مريض — بحث كامل في الفترة (رقم قومي / تأميني / اسم)</label><input id="sbPid" class="sb-in" placeholder="اكتب ثم Enter لجلب كل صرفيات المريض في الفترة"></div>
              <div class="sb-f"><label>&nbsp;</label><button type="button" class="sb-btn" id="sbLoad" data-sb="load">🔄 تحديث</button></div>
              <div class="sb-f"><label>&nbsp;</label><label style="display:flex;gap:5px;align-items:center;font-weight:600"><input type="checkbox" id="sbAuto"> تحديث تلقائي كل دقيقة</label></div>
            </div>
          </div>
          <div class="sb-panel">
            <div class="sb-row">
              <div class="sb-f" style="flex:2;min-width:220px"><label>بحث</label><input id="sbQ" class="sb-in" placeholder="مريض، رقم قومي، رقم تأميني، موافقة، رقم صرف، مستخدم، تشخيص، صنف…"></div>
              <div class="sb-f"><label>المستخدم</label><select id="sbUser" class="sb-in"><option value="">الكل</option></select></div>
              <div class="sb-f"><label>فئة الخدمة</label><select id="sbCat" class="sb-in"><option value="">الكل</option></select></div>
              <div class="sb-f"><label>قانون الانتفاع</label><select id="sbLaw" class="sb-in"><option value="">الكل</option></select></div>
              <div class="sb-f"><label>الحالة</label><select id="sbStatus" class="sb-in"><option value="">الكل</option><option value="open">مفتوح</option><option value="claimed">مُطالَب به</option><option value="partial">مرتجع جزئيًا</option><option value="refunded">مرتجع كليًا</option></select></div>
              <div class="sb-f" style="min-width:90px"><label>قيمة من</label><input id="sbMin" type="number" min="0" class="sb-in" style="width:100px"></div>
              <div class="sb-f" style="min-width:90px"><label>قيمة إلى</label><input id="sbMax" type="number" min="0" class="sb-in" style="width:100px"></div>
            </div>
            <div class="sb-row" style="margin-top:8px">
              <div class="sb-f"><label>تجميع حسب</label><select id="sbGroup" class="sb-in"><option value="none">بدون</option><option value="day">يوم التسجيل</option><option value="user">المستخدم</option><option value="patient">المريض</option></select></div>
              <div class="sb-f"><label>عدد الصفوف</label><select id="sbSize" class="sb-in">${[25, 50, 100, 200].map(n => `<option value="${n}"${n === S.size ? ' selected' : ''}>${n}</option>`).join('')}</select></div>
              <div class="sb-f"><label>&nbsp;</label><details class="sb-cols"><summary class="sb-btn sec">☰ الأعمدة</summary><div class="sb-pop" id="sbColPop">${COLS.map(c => `<label><input type="checkbox" data-sb="col" data-k="${c.k}"${S.hidden.has(c.k) ? '' : ' checked'}> ${c.label}</label>`).join('')}</div></details></div>
              <div class="sb-f"><label>&nbsp;</label><button type="button" class="sb-btn sec" data-sb="expandall">⊞ فتح الكل</button></div>
              <div class="sb-f"><label>&nbsp;</label><button type="button" class="sb-btn sec" data-sb="collapseall">⊟ طيّ الكل</button></div>
              <div class="sb-f"><label>&nbsp;</label><button type="button" class="sb-btn sec" data-sb="reset">✖ مسح الفلاتر</button></div>
              <div class="sb-f" style="margin-inline-start:auto"><label>&nbsp;</label><button type="button" class="sb-btn x" data-sb="export">⬇ تصدير Excel</button></div>
            </div>
          </div>
          <div id="sbStatus2"></div>
          <div class="sb-panel"><div class="sb-sum" id="sbSum"></div></div>
          <div id="sbBody"></div>
          <div id="sbPager" class="sb-pager"></div>
        </div>`;
        $('sbFrom').value = S.from; $('sbTo').value = S.to; $('sbDateBy').value = S.dateBy; $('sbPid').value = S.pid;
        S.built = true; markPreset(); wire();
        return true;
    }

    function markPreset() { document.querySelectorAll('#sbPresets .sb-chip').forEach(b => b.classList.toggle('on', b.dataset.p === S.preset)); }
    function applyPreset(p) {
        const t = todayCairo(); S.preset = p;
        if (p === 'today') { S.from = S.to = t; }
        else if (p === 'yesterday') { S.from = S.to = addDays(t, -1); }
        else if (p === 'last7') { S.from = addDays(t, -6); S.to = t; }
        else if (p === 'month') { S.from = firstOfMonth(t); S.to = t; }
        else if (p === 'lastmonth') { [S.from, S.to] = prevMonth(t); }
        $('sbFrom').value = S.from; $('sbTo').value = S.to; markPreset();
    }

    function fillFilterOptions() {
        const keep = (id, val) => { const el = $(id); if (el) el.value = val; };
        const opts = (id, items, first) => { const el = $(id); if (!el) return; el.innerHTML = `<option value="">${first}</option>` + items.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join(''); };
        const users = new Map(); S.bills.forEach(b => { if (b.by) users.set(b.by, b.byName); });
        opts('sbUser', [...users.entries()].sort((a, b) => a[1].localeCompare(b[1], 'ar')), 'الكل');
        const cats = new Map(); S.bills.forEach(b => b.lines.forEach(l => cats.set(l.cat, l.catOrder)));
        opts('sbCat', [...cats.entries()].sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0], 'ar')).map(x => [x[0], x[0]]), 'الكل');
        opts('sbLaw', [...new Set(S.bills.map(b => b.law).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ar')).map(x => [x, x]), 'الكل');
        if (!users.has(S.user)) S.user = ''; if (!cats.has(S.cat)) S.cat = ''; if (!S.bills.some(b => b.law === S.law)) S.law = '';
        keep('sbUser', S.user); keep('sbCat', S.cat); keep('sbLaw', S.law);
    }

    function catCell(b) {
        const first = b.cats[0] || '—', more = b.cats.length - 1;
        return `<span title="${esc(b.catLabel)}">${esc(first)}${more > 0 ? ` <span class="sb-badge" style="background:#e2e8f0;color:#334155">+${more}</span>` : ''}</span>`;
    }
    function statusBadge(b) {
        return `<span class="sb-badge" style="${STATUS_CSS[b.status]}">${esc(b.statusLabel)}</span>${b.claimNos.length ? `<div class="sb-sub" dir="ltr">${esc(b.claimNos.join(', '))}</div>` : ''}`;
    }
    function renderStatus() {
        const el = $('sbStatus2'); if (!el) return;
        const btn = $('sbLoad'); if (btn) btn.disabled = S.loading;
        if (S.loading) el.innerHTML = `<div class="sb-panel" style="color:#0f766e;text-align:center">⏳ جاري تحميل الفواتير… ${S.prog ? S.prog.toLocaleString() + ' سطر' : ''}</div>`;
        else if (S.error) el.innerHTML = `<div class="sb-panel" style="color:#dc2626">تعذر التحميل: ${esc(S.error)}</div>`;
        else el.innerHTML = (S.note ? `<div class="sb-panel" style="background:#ecfeff;color:#155e75">${esc(S.note)}</div>` : '') +
            (S.truncated ? `<div class="sb-panel" style="background:#fffbeb;color:#92400e">تم الوصول للحد الأقصى (${MAX_LINES.toLocaleString()} سطر) — ضيّق الفترة أو استخدم خانة «مريض» للحصول على كل البيانات.</div>` : '');
    }

    function detailHtml(b) {
        const stay = l => l.stayFrom ? `<div class="sb-sub">🛏️ ${esc(l.stayFrom)} ← ${esc(l.stayTo)}</div>` : '';
        const lst = l => l.refunded ? '<span class="sb-badge" style="background:#fee2e2;color:#991b1b">مرتجع</span>' : (l.claimId ? '<span class="sb-badge" style="background:#fef3c7;color:#92400e">مُطالَب به</span>' : '');
        return `<div class="sb-meta">
            <span>👤 سُجّلت بواسطة <b>${esc(b.byName)}</b> · ${esc(cairoTime(b.at))}</span>
            ${b.edit ? `<span style="color:#b45309">✏️ آخر تعديل <b>${esc(b.edit.by)}</b> · ${esc(cairoTime(b.edit.at))}</span>` : ''}
            <span>الموافقة <b dir="ltr">${esc(b.approvalNo || '—')}</b>${b.approvalIssue ? ` (${esc(b.approvalIssue)} ← ${esc(b.approvalExpiry || '')})` : ''}</span>
            ${b.approvalDesc ? `<span>الوصف: ${esc(b.approvalDesc)}</span>` : ''}
            ${b.claimNos.length ? `<span>المطالبة: <b dir="ltr">${esc(b.claimNos.join(', '))}</b></span>` : ''}</div>
          <table><thead><tr><th>#</th><th>الصنف</th><th>الفئة</th><th>الكمية</th><th>سعر الوحدة</th><th>الإجمالي</th><th></th></tr></thead><tbody>
          ${b.lines.map((l, i) => `<tr><td>${i + 1}</td><td><b>${esc(l.name)}</b>${l.custom ? ' <span class="sb-badge" style="background:#fef3c7;color:#92400e">صنف آخر</span>' : ''}${stay(l)}</td><td>${esc(l.cat)}</td>
              <td>${esc(l.qty)}${l.stayFrom ? ' يوم' : ''}</td><td>${money(l.price)}</td><td><b>${money(l.total)}</b></td><td>${lst(l)}</td></tr>`).join('')}
          <tr><td colspan="5" style="text-align:left;font-weight:800">إجمالي الفاتورة</td><td colspan="2"><b>${money(b.total)} ج.م</b></td></tr></tbody></table>`;
    }

    function render() {
        if (!buildSection()) return;
        renderStatus();
        view = compute();
        const cols = COLS.filter(c => !S.hidden.has(c.k)), span = cols.length + 1;
        const pages = Math.max(1, Math.ceil(view.length / S.size)); if (S.page > pages) S.page = pages;
        const slice = view.slice((S.page - 1) * S.size, S.page * S.size);
        // summary over everything that passes the filters (not just the page)
        const tot = view.reduce((s, b) => s + b.total, 0), refd = view.reduce((s, b) => s + b.refundedValue, 0);
        const asOf = todayCairo(); let bExp = 0, bAct = 0, bClm = 0, bRef = 0;
        view.forEach(b => b.lines.forEach(l => { if (l.refunded) bRef += l.total; else if (l.claimId) bClm += l.total; else if (b.approvalExpiry && b.approvalExpiry < asOf) bExp += l.total; else bAct += l.total; }));
        const rg = S.loaded ? `<span dir="ltr" style="font-size:12px">${esc(S.loaded.from)} → ${esc(S.loaded.to)}</span> ${S.loaded.dateBy === 'submitted' ? '(تسجيل)' : '(صرف)'}` : '—';
        const pats = new Set(view.map(b => b.patientName + '|' + b.nid)), usr = new Set(view.map(b => b.by));
        $('sbSum').innerHTML = [['الفواتير', view.length.toLocaleString()], ['البنود', view.reduce((s, b) => s + b.lines.length, 0).toLocaleString()], ['إجمالي القيمة', money(tot) + ' ج.م'],
            ...(refd > 0 ? [['منها مرتجع', money(refd) + ' ج.م']] : []), ['الفترة المحمّلة فعليًا', rg], ['مفتوح · موافقة منتهية (يظهر في المطالبات)', money(bExp) + ' ج.م'], ['مفتوح · موافقة سارية', money(bAct) + ' ج.م'], ['مُطالَب به', money(bClm) + ' ج.م'], ['مرتجع', money(bRef) + ' ج.م'], ['المرضى', pats.size.toLocaleString()], ['المستخدمون', usr.size.toLocaleString()]]
            .map(([l, v]) => `<div>${l}<b>${v}</b></div>`).join('') + (S.loadedAt ? `<div>آخر تحديث<b dir="ltr">${esc(cairoTime(S.loadedAt.toISOString()).slice(11))}</b></div>` : '');
        const arrow = k => S.sort === k ? (S.dir === 'asc' ? ' ▲' : ' ▼') : '';
        const gTot = {}; if (S.group !== 'none') view.forEach(b => { const k = groupKey(b); (gTot[k] = gTot[k] || { n: 0, t: 0 }); gTot[k].n++; gTot[k].t += b.total; });
        let prev = null, body = '';
        slice.forEach(b => {
            if (S.group !== 'none') { const k = groupKey(b); if (k !== prev) { prev = k; body += `<tr class="sb-grp"><td colspan="${span}">${esc(groupLabel(k))} <span style="font-weight:600;color:#475569">— ${gTot[k].n} فاتورة · ${money(gTot[k].t)} ج.م</span></td></tr>`; } }
            const open = S.expanded.has(b.key);
            body += `<tr class="sb-bill${open ? ' open' : ''}" data-sb="row" data-key="${esc(b.key)}"><td><span class="sb-arrow">◂</span></td>${cols.map(c => `<td>${c.cell(b)}</td>`).join('')}</tr>`;
            if (open) body += `<tr class="sb-det"><td colspan="${span}">${detailHtml(b)}</td></tr>`;
        });
        $('sbBody').innerHTML = `<div class="sb-tw"><table class="sb-t"><thead><tr><th class="nos"></th>${cols.map(c => `<th data-sb="sort" data-k="${c.k}">${c.label}${arrow(c.k)}</th>`).join('')}</tr></thead>
            <tbody>${body || `<tr><td colspan="${span}" class="sb-empty">${S.loading ? '' : (S.bills.length ? 'لا توجد فواتير تطابق الفلاتر' : 'لا توجد فواتير مُسجَّلة في هذه الفترة')}</td></tr>`}</tbody></table></div>`;
        $('sbPager').innerHTML = pages > 1 ? `<button type="button" class="sb-chip" data-sb="page" data-p="1">« الأولى</button><button type="button" class="sb-chip" data-sb="page" data-p="${Math.max(1, S.page - 1)}">السابق</button>
            <span>صفحة ${S.page} من ${pages} — ${view.length.toLocaleString()} فاتورة</span>
            <button type="button" class="sb-chip" data-sb="page" data-p="${Math.min(pages, S.page + 1)}">التالي</button><button type="button" class="sb-chip" data-sb="page" data-p="${pages}">الأخيرة »</button>` : '';
    }

    /* ══════════════ Excel ══════════════ */
    function exportExcel() {
        if (!view.length) { toast('لا توجد بيانات للتصدير', 'error'); return; }
        if (typeof XLSX === 'undefined') { toast('مكتبة Excel غير محمّلة', 'error'); return; }
        const t = v => xlsxSafe(v == null ? '' : v);
        const bills = view.map(b => ({
            'رقم الصرف': b.billNo, 'وقت التسجيل (القاهرة)': cairoTime(b.at), 'تاريخ التسجيل': b.day, 'تاريخ الصرف': b.serviceDate, 'فئة الخدمة': t(b.catLabel),
            'عدد البنود': b.lines.length, 'إجمالي القيمة': b.total, 'قيمة المرتجع': b.refundedValue, 'الصافي بعد المرتجع': round2(b.total - b.refundedValue),
            'الحالة': b.statusLabel, 'رقم المطالبة': t(b.claimNos.join(', ')), 'سُجّل بواسطة': t(b.byName), 'آخر تعديل بواسطة': t(b.edit ? b.edit.by : ''), 'وقت آخر تعديل (القاهرة)': b.edit ? cairoTime(b.edit.at) : '',
            'اسم المريض': t(b.patientName), 'الرقم القومي': t(b.nid), 'الرقم التأميني': t(b.insNo), 'التشخيص': t(b.dx), 'قانون الانتفاع': t(b.law), 'رقم الموافقة': t(b.approvalNo)
        }));
        const items = [];
        view.forEach(b => b.lines.forEach(l => items.push({
            'رقم الصرف': b.billNo, 'وقت التسجيل (القاهرة)': cairoTime(b.at), 'تاريخ الصرف': b.serviceDate, 'اسم المريض': t(b.patientName), 'الرقم القومي': t(b.nid), 'رقم الموافقة': t(b.approvalNo),
            'فئة الخدمة': t(l.cat), 'الصنف': t(l.name), 'صنف آخر': l.custom ? 'نعم' : '', 'الكمية': l.qty, 'سعر الوحدة': l.price, 'الإجمالي': l.total,
            'فترة الإقامة': l.stayFrom ? `${l.stayFrom} → ${l.stayTo}` : '', 'حالة البند': l.refunded ? 'مرتجع' : (l.claimId ? 'مُطالَب به' : 'مفتوح'), 'سُجّل بواسطة': t(b.byName)
        })));
        const wb = XLSX.utils.book_new();
        const ws1 = XLSX.utils.json_to_sheet(bills), ws2 = XLSX.utils.json_to_sheet(items);
        ws1['!cols'] = Object.keys(bills[0]).map(k => ({ wch: Math.max(12, Math.min(34, k.length + 6)) }));
        ws2['!cols'] = Object.keys(items[0] || {}).map(k => ({ wch: Math.max(12, Math.min(40, k.length + 6)) }));
        XLSX.utils.book_append_sheet(wb, ws1, 'الفواتير'); XLSX.utils.book_append_sheet(wb, ws2, 'البنود');
        XLSX.writeFile(wb, `submitted_bills_${S.from}_${S.to}_${S.dateBy === 'submitted' ? 'reg' : 'svc'}.xlsx`);
        toast(`تم تصدير ${bills.length} فاتورة و${items.length} بند`, 'success');
    }

    /* ══════════════ events ══════════════ */
    function resetFilters() {
        const hadPid = !!S.pid; S.pid = '';
        S.q = S.user = S.cat = S.law = S.status = ''; S.min = S.max = ''; S.page = 1;
        ['sbPid', 'sbQ', 'sbUser', 'sbCat', 'sbLaw', 'sbStatus', 'sbMin', 'sbMax'].forEach(id => { if ($(id)) $(id).value = ''; });
        if (hadPid) load(); else render();
    }
    function setAuto(on) {
        S.auto = on; clearInterval(S.timer); S.timer = null;
        if (on) S.timer = setInterval(() => { const sec = $('submittedBillsSection'); if (sec && !sec.classList.contains('hidden') && !S.loading) load(); }, 60000);
    }
    let qTimer = null;
    function wire() {
        const sec = $('submittedBillsSection');
        sec.addEventListener('click', e => {
            const t = e.target.closest ? e.target.closest('[data-sb]') : null; if (!t || t.tagName === 'INPUT' || t.tagName === 'SELECT') return;
            const a = t.dataset.sb;
            if (a === 'preset') { applyPreset(t.dataset.p); load(); }
            else if (a === 'load') load();
            else if (a === 'row') { const k = t.dataset.key; if (S.expanded.has(k)) S.expanded.delete(k); else S.expanded.add(k); render(); }
            else if (a === 'sort') { const k = t.dataset.k; if (S.sort === k) S.dir = S.dir === 'asc' ? 'desc' : 'asc'; else { S.sort = k; S.dir = (COLS.find(c => c.k === k) || {}).num ? 'desc' : 'asc'; } S.page = 1; render(); }
            else if (a === 'page') { S.page = parseInt(t.dataset.p, 10) || 1; render(); const w = $('sbBody'); if (w && w.scrollIntoView) w.scrollIntoView({ block: 'start' }); }
            else if (a === 'expandall') { view.slice((S.page - 1) * S.size, S.page * S.size).forEach(b => S.expanded.add(b.key)); render(); }
            else if (a === 'collapseall') { S.expanded.clear(); render(); }
            else if (a === 'reset') resetFilters();
            else if (a === 'export') exportExcel();
        });
        sec.addEventListener('change', e => {
            const t = e.target, id = t.id;
            if (t.dataset && t.dataset.sb === 'col') { if (t.checked) S.hidden.delete(t.dataset.k); else S.hidden.add(t.dataset.k); lsSet('sbHiddenCols', JSON.stringify([...S.hidden])); render(); return; }
            if (id === 'sbFrom' || id === 'sbTo') { S[id === 'sbFrom' ? 'from' : 'to'] = t.value; S.preset = ''; markPreset(); if (S.from && S.to) load(); }
            else if (id === 'sbDateBy') { S.dateBy = t.value; load(); }
            else if (id === 'sbPid') { const v = t.value.trim(); if (v !== S.pid) { S.pid = v; load(); } }
            else if (id === 'sbUser') { S.user = t.value; S.page = 1; render(); }
            else if (id === 'sbCat') { S.cat = t.value; S.page = 1; render(); }
            else if (id === 'sbLaw') { S.law = t.value; S.page = 1; render(); }
            else if (id === 'sbStatus') { S.status = t.value; S.page = 1; render(); }
            else if (id === 'sbGroup') { S.group = t.value; S.page = 1; render(); }
            else if (id === 'sbSize') { S.size = parseInt(t.value, 10) || 50; lsSet('sbPageSize', String(S.size)); S.page = 1; render(); }
            else if (id === 'sbAuto') setAuto(t.checked);
        });
        sec.addEventListener('input', e => {
            const id = e.target.id;
            if (id === 'sbQ') { clearTimeout(qTimer); qTimer = setTimeout(() => { S.q = e.target.value; S.page = 1; render(); }, 200); }
            else if (id === 'sbMin' || id === 'sbMax') { S[id === 'sbMin' ? 'min' : 'max'] = e.target.value; S.page = 1; render(); }
        });
    }

    /* ══════════════ public API ══════════════ */
    function loadSubmittedBills() {                    // called by loader.js every time the page is opened
        if (!buildSection()) return;
        const first = !S.loadedAt && !S.loading;
        if (first) { applyPreset('today'); }
        // opening the page again later shows fresh data for the same filters (today stays «today» across midnight)
        if (S.preset && S.preset !== 'custom' && !first) applyPreset(S.preset);
        load();
    }

    function init() {
        try {
            buildSection();
            window.loadSubmittedBills = loadSubmittedBills;
            window.SubmittedBills = { reload: load, export: exportExcel, _cairoDayStartUtc: cairoDayStartUtc, _cairoTime: cairoTime };
            window.submittedBillsReady = true;
            console.log('✅ Submitted-bills log ready');
        } catch (e) { console.error('❌ Submitted-bills module failed:', e); window.submittedBillsReady = false; }
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
