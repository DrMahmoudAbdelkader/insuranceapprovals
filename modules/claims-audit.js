/**
 * claims-audit.js — Claims ⇄ Revenue audit («مطابقة المطالبات بالإيرادات»)
 * ─────────────────────────────────────────────────────────────────────────────
 * Proves (or exposes the gap in) the identity
 *
 *      Revenue  =  Claimed  +  Not-claimed-yet  +  Other payers settled on the spot
 *
 * for the whole past window (one cumulative check, then "accept the close") and then month by month.
 *
 * Evidence per payer (nothing here is typed twice — every source is the module that already owns it):
 *   Revenue        revenue_entries (direct rows only) + legacy month totals from monthly_revenue_periods
 *   State fund     SMC dashboard snapshot (review + accounts + unsent + returned + paid)      → claimed
 *                  pending_decree_orders/items (Enhanced Monitor, not completed)               → not claimed yet
 *   HIO            cover letters (audit_claim_batches) BEFORE the app produced claims          → claimed
 *                  financial_claims + purchases (hi-claims module) FROM the app cut-over       → claimed
 *                  purchases with no claim yet (from the cut-over)                             → not claimed yet
 *   UHIA           monthly cover letters (Excel import)                                        → claimed
 *   Months without letters   the closing ledger's per-payer claimed breakdown (monthly_revenue_claimed_breakdown)
 *
 *   Waiting-list register   audit_waiting_claims (migration v4): per-patient claims of the waiting-list pathway, uploaded from the detail workbook,
 *                           matched patient-by-patient with department-9 revenue entries (tab «قوائم الانتظار»)
 * Tables: run claims-audit-migration.sql once.   Loader id: 'claimsaudit' → window.loadClaimsAudit().
 */
(function () {
    'use strict';

    const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';

    /* ═════════════════════════════════════════════════════════════════════════
     *  PURE CORE (no DOM, no network) — also exercised from Node tests
     * ═════════════════════════════════════════════════════════════════════════ */
    const num = v => { if (typeof v === 'number') return Number.isFinite(v) ? v : 0; const n = parseFloat(String(v == null ? '' : v).replace(/[,\s\u066C]/g, '')); return Number.isFinite(n) ? n : 0; };
    const r2 = v => Math.round((num(v) + Number.EPSILON) * 100) / 100;
    const pad = n => String(n).padStart(2, '0');
    const GROUPS = ['SF', 'HIO', 'UHIA'];
    const GROUP_AR = { SF: 'نفقة الدولة', HIO: 'التأمين الصحي', UHIA: 'التأمين الشامل', OTHER: 'جهات أخرى' };

    /* ── dates: everything is a plain 'YYYY-MM-DD' / 'YYYY-MM' string in Cairo local time ── */
    const CAIRO = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' });
    function dayOf(v) {
        if (!v) return '';
        if (v instanceof Date) return isNaN(v) ? '' : CAIRO.format(v);
        const s = String(v);
        if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
        if (/^\d{4}-\d{2}-\d{2}[T ]/.test(s)) { if (/[zZ]$|[+-]\d{2}(:?\d{2})?$/.test(s)) { const d = new Date(s); if (!isNaN(d)) return CAIRO.format(d); } return s.slice(0, 10); }
        return s.slice(0, 10);
    }
    const localToday = () => CAIRO.format(new Date());
    const ym = v => dayOf(v).slice(0, 7);
    function addM(k, n) { const [y, m] = String(k).slice(0, 7).split('-').map(Number); const t = y * 12 + (m - 1) + n; return `${Math.floor(t / 12)}-${pad(t % 12 + 1)}`; }
    const mStart = k => String(k).slice(0, 7) + '-01';
    function mEnd(k) { const [y, m] = String(k).slice(0, 7).split('-').map(Number); return `${y}-${pad(m)}-${pad(new Date(Date.UTC(y, m, 0)).getUTCDate())}`; }
    function monthsBetween(a, b) { const out = []; for (let k = String(a).slice(0, 7); k <= String(b).slice(0, 7); k = addM(k, 1)) out.push(k); return out; }
    /** Excel serial · Date · ISO · D/M/Y (or M/D/Y with {us:true}) → 'YYYY-MM-DD' ('' when it is not a date) */
    function toISODate(v, opt) {
        opt = opt || {};
        if (v == null || v === '') return '';
        if (v instanceof Date) return isNaN(v) ? '' : `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}`;
        if (typeof v === 'number') return (v > 20000 && v < 80000) ? new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 86400000).toISOString().slice(0, 10) : '';
        const s = String(v).trim();
        let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s); if (m) return `${m[1]}-${m[2]}-${m[3]}`;
        m = /^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})/.exec(s);
        if (m) { const a = +m[1], b = +m[2], d = opt.us ? b : a, mo = opt.us ? a : b; return (mo < 1 || mo > 12 || d < 1 || d > 31) ? '' : `${m[3]}-${pad(mo)}-${pad(d)}`; }
        if (/^\d{5}$/.test(s)) return toISODate(Number(s));
        return '';
    }
    const grossOf = p => r2(num(p.quantity) * num(p.unit_price));

    /* ── State-fund (SMC) dashboard ───────────────────────────────────────────
     * flag → stage. The dashboard cards: «المراجعة» (A01 doctor, A02 pharmacist, A0 finance/admin),
     * «إدارة الحسابات – تم الصرف» (PAID), «لم تُرسل» (P), «مرتجعة» (R01); plus the all-time paid total.        */
    const SMC_STAGES = {
        A01: { ar: 'مراجعة — طبيب', grp: 'review' }, A02: { ar: 'مراجعة — صيدلي', grp: 'review' }, A0: { ar: 'مراجعة — مالي وإداري', grp: 'review' },
        PAID: { ar: 'إدارة الحسابات (تم الصرف)', grp: 'accounts' }, P: { ar: 'لم تُرسل بعد', grp: 'unsent' }, R01: { ar: 'مرتجعة للمستشفى', grp: 'returned' },
    };
    const stripHtml = t => String(t || '').replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
    /** the dashboard page itself: card numbers, paid/unpaid totals, the search form values */
    function parseSmcDashboardHtml(html) {
        const t = stripHtml(html), g = re => { const m = re.exec(t); return m ? num(m[1]) : null; };
        const inp = id => { const m = new RegExp('<input[^>]*\\b(?:id|name)="' + id + '"[^>]*>', 'i').exec(html || ''); if (!m) return ''; const v = /\bvalue="([^"]*)"/i.exec(m[0]); return v ? v[1] : ''; };
        const cards = {}, re = /<a[^>]*href="[^"]*DashboardDrillDown[^"]*[?&;]flag=([A-Za-z0-9_]+)[^"]*"[^>]*>\s*([\d,]+)\s*<\/a>/gi; let m;
        while ((m = re.exec(html || ''))) cards[m[1]] = num(m[2]);
        return {
            total_invoices: g(/إجمالي عدد فواتير الجهة\s*([\d,]+)/),
            paid: { count: g(/عدد الفواتير المسددة\s*([\d,]+)/), value: g(/إجمالي قيمة الفواتير المسددة\s*([\d,]+)/) },
            unpaid: { count: g(/عدد الفواتير الغير مسددة\s*([\d,]+)/), value: g(/إجمالي قيمة الفواتير الغير مسددة\s*([\d,]+)/) },
            cards, date_from: toISODate(inp('dateFrom')), date_to: toISODate(inp('dateTo')), hospital_id: inp('HospitalID'),
        };
    }
    /** one DashboardDrillDown summary page → {count, value} (sums the hospital rows: td[1]=count, td[2]=cost) */
    function parseSmcSumPage(html) {
        let c = 0, v = 0, found = false; const trs = String(html || '').match(/<tr[\s\S]*?<\/tr>/gi) || [];
        for (const tr of trs) { const td = (tr.match(/<td[\s\S]*?<\/td>/gi) || []).map(stripHtml); if (td.length >= 3 && /^[\d,.\s]+$/.test(td[1]) && /^[\d,.\s]+$/.test(td[2])) { c += num(td[1]); v += num(td[2]); found = true; } }
        return found ? { count: c, value: r2(v) } : null;
    }
    function harText(e) {
        const c = (e.response && e.response.content) || {}; let t = c.text || '';
        if (c.encoding === 'base64' && t) { try { const bin = atob(t); t = new TextDecoder('utf-8').decode(Uint8Array.from(bin, ch => ch.charCodeAt(0))); } catch (_) { } }
        return t;
    }
    /** a browser HAR saved while looking at Decrees/Dashboard (+ the drill-down links) → snapshot */
    function parseSmcHar(har) {
        const es = (har && har.log && har.log.entries) || [], stages = {}; let dash = null, dashGet = null, from = '', to = '', hosp = '';
        for (const e of es) {
            const u = (e.request && e.request.url) || '', meth = e.request && e.request.method;
            if (/\/Decrees\/Dashboard(\?|$)/.test(u)) { const h = harText(e); if (h && /DashboardDrillDown/.test(h)) { if (meth === 'POST') dash = { e, html: h }; else dashGet = { e, html: h }; } }
            const m = /\/Decrees\/DashboardDrillDown\?(.*)$/.exec(u);
            if (m) {
                const q = new URLSearchParams(m[1].replace(/&amp;/g, '&')), flag = q.get('flag'); if (!flag) continue;
                const s = parseSmcSumPage(harText(e)); if (!s) continue;
                stages[flag] = s; from = toISODate(q.get('dateFrom'), { us: true }) || from; to = toISODate(q.get('dateTo'), { us: true }) || to; hosp = q.get('HospitalID') || hosp;
            }
        }
        const d = dash || dashGet, p = d ? parseSmcDashboardHtml(d.html) : { cards: {}, paid: {}, unpaid: {} };
        return buildSnapshot({ snapshot_date: d ? dayOf(new Date(d.e.startedDateTime)) : localToday(), date_from: from || p.date_from, date_to: to || p.date_to, hospital_id: hosp || p.hospital_id, total_invoices: p.total_invoices, stages, paid: p.paid, unpaid: p.unpaid, cards: p.cards, source: 'har' });
    }
    /** normalises any of: HAR result · bookmarklet JSON · hand-typed form → the stored snapshot shape */
    function buildSnapshot(j) {
        j = j || {};
        const val = v => (v == null || v === '') ? null : num(v), stages = {}, warnings = [], unvalued = [];
        Object.keys(j.stages || {}).forEach(k => { const s = j.stages[k] || {}; stages[k] = { count: num(s.count), value: val(s.value) }; });
        const cards = j.cards || {};
        Object.keys(cards).forEach(k => {
            if (!SMC_STAGES[k]) { if (num(cards[k]) > 0) warnings.push(`مرحلة غير معروفة (${k}) بها ${num(cards[k]).toLocaleString()} فاتورة — لم تُحتسب`); return; }
            if (!stages[k]) { if (num(cards[k]) > 0) { unvalued.push(k); stages[k] = { count: num(cards[k]), value: null }; } }
            else if (num(cards[k]) !== stages[k].count) warnings.push(`${SMC_STAGES[k].ar}: اللوحة تعرض ${num(cards[k]).toLocaleString()} فاتورة والتفصيل ${stages[k].count.toLocaleString()} (فرق ${(num(cards[k]) - stages[k].count).toLocaleString()} فاتورة بلا قيمة في التفصيل)`);
        });
        Object.keys(stages).forEach(k => { if (stages[k].value == null && !unvalued.includes(k)) unvalued.push(k); });
        const paid = j.paid || { count: j.paid_count, value: j.paid_value }, unpaid = j.unpaid || { count: j.unpaid_count, value: j.unpaid_value };
        return { snapshot_date: j.snapshot_date || localToday(), date_from: toISODate(j.date_from) || '', date_to: toISODate(j.date_to) || '', hospital_id: String(j.hospital_id || ''), total_invoices: val(j.total_invoices), stages, paid_count: val(paid.count), paid_value: val(paid.value), unpaid_count: val(unpaid.count), unpaid_value: val(unpaid.value), source: j.source || 'manual', note: j.note || '', unvalued, warnings };
    }
    /** snapshot → the five buckets of money the state fund still holds an invoice for */
    function smcTotals(s) {
        const st = s.stages || {}, v = k => (st[k] && st[k].value != null) ? num(st[k].value) : 0, sumKeys = re => Object.keys(st).filter(k => re.test(k)).reduce((a, k) => a + v(k), 0);
        /* any review stage the dashboard starts to show (A03, A04 …) and any returned stage (R01, R02 …) is counted, not only the ones known today */
        const t = { review: r2(sumKeys(/^A\d+$/)), accounts: r2(st.PAID && st.PAID.value != null ? st.PAID.value : num(s.unpaid_value)), unsent: r2(v('P')), returned: r2(sumKeys(/^R\d+$/)), paid: r2(num(s.paid_value)), warnings: [...(s.warnings || [])] };
        t.total = r2(t.review + t.accounts + t.unsent + t.returned + t.paid);
        const un = Object.keys(st).filter(k => st[k].value == null); if (un.length) t.warnings.push('مراحل بلا قيمة: ' + un.join(', '));
        const cnt = Object.values(st).reduce((a, x) => a + num(x.count), 0);
        if (s.total_invoices != null && cnt !== num(s.total_invoices)) t.warnings.push(`مجموع فواتير المراحل ${cnt.toLocaleString()} ≠ إجمالي اللوحة ${num(s.total_invoices).toLocaleString()} (فرق ${(num(s.total_invoices) - cnt).toLocaleString()} فاتورة — غالباً المرتجعة)`);
        return t;
    }
    /** runs INSIDE the SMC site (as a bookmarklet): reads the dashboard cards + every drill-down summary, copies JSON. Self-contained on purpose. */
    function smcCollectorSource() {
        var num = function (s) { var n = parseFloat(String(s == null ? '' : s).replace(/[^0-9.\-]/g, '')); return isFinite(n) ? n : 0; };
        var val = function (id) { var e = document.getElementById(id) || document.querySelector('[name="' + id + '"]'); return e ? e.value : ''; };
        var links = Array.prototype.slice.call(document.querySelectorAll('a[href*="DashboardDrillDown"]'));
        if (!links.length) { alert('افتح صفحة Decrees/Dashboard واضغط بحث أولاً ثم اضغط الإشارة'); return; }
        var txt = (document.body.innerText || document.body.textContent || '').replace(/\s+/g, ' ');
        var pick = function (re) { var m = re.exec(txt); return m ? num(m[1]) : null; };
        var out = {
            v: 1, source: 'bookmarklet', snapshot_date: new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' }),
            date_from: val('dateFrom'), date_to: val('dateTo'), hospital_id: val('HospitalID'),
            total_invoices: pick(/إجمالي عدد فواتير الجهة\s*([\d,]+)/),
            paid: { count: pick(/عدد الفواتير المسددة\s*([\d,]+)/), value: pick(/إجمالي قيمة الفواتير المسددة\s*([\d,]+)/) },
            unpaid: { count: pick(/عدد الفواتير الغير مسددة\s*([\d,]+)/), value: pick(/إجمالي قيمة الفواتير الغير مسددة\s*([\d,]+)/) },
            stages: {}, cards: {}
        };
        var jobs = links.map(function (a) {
            var m = /[?&]flag=([^&]+)/.exec(a.href); if (!m) return Promise.resolve();
            var flag = decodeURIComponent(m[1]); if (out.cards[flag] != null) return Promise.resolve();
            out.cards[flag] = num(a.textContent);
            return fetch(a.href, { credentials: 'include' }).then(function (r) { return r.text(); }).then(function (h) {
                var d = new DOMParser().parseFromString(h, 'text/html'), c = 0, v = 0, found = false;
                Array.prototype.forEach.call(d.querySelectorAll('tr'), function (tr) {
                    var td = tr.querySelectorAll('td');
                    if (td.length >= 3 && /^[\d,.\s]+$/.test(td[1].textContent.trim()) && /^[\d,.\s]+$/.test(td[2].textContent.trim())) { c += num(td[1].textContent); v += num(td[2].textContent); found = true; }
                });
                if (found) out.stages[flag] = { count: c, value: v };
            }).catch(function () { });
        });
        Promise.all(jobs).then(function () {
            var t = JSON.stringify(out);
            try { navigator.clipboard.writeText(t); } catch (e) { }
            window.prompt('تم نسخ النتيجة — الصقها في خانة (ج) داخل صفحة المطابقة (Ctrl+C إن لم تُنسخ تلقائياً)', t);
        });
    }

    /* ── pasted "national id ⇥ name ⇥ amount" lines ── */
    function parsePastedLines(text) {
        const out = [], bad = [];
        for (const raw of String(text || '').split(/\r?\n/)) {
            const line = raw.trim(); if (!line) continue;
            let nid = '', name = '', amt = '';
            if (/[\t;]/.test(line)) {
                const parts = line.split(/[\t;]/).map(s => s.trim()).filter(Boolean);
                amt = parts.pop() || ''; nid = parts.find(p => /^\d{10,16}$/.test(p)) || ''; name = parts.filter(p => p !== nid).join(' ');
            } else {
                const m = /^(\d{10,16})?\s*(.*?)\s+(-?[\d,]+(?:\.\d+)?)$/.exec(line);
                if (m) { nid = m[1] || ''; name = m[2]; amt = m[3]; }
            }
            if (!/^-?[\d,]+(\.\d+)?$/.test(amt) || (!nid && !name)) { bad.push(line); continue; }
            out.push({ national_id: nid, patient_name: name, amount: r2(num(amt)), invoice_no: '', note: '' });
        }
        return { rows: out, bad };
    }

    /* ── Excel importers ── */
    /** header row = first of the first 15 rows where every required column regex matches some cell → {at, col:{key:index}} */
    function findHeader(rows, cols, required) {
        for (let i = 0; i < Math.min(rows.length, 15); i++) {
            const row = rows[i] || [], col = {};
            Object.keys(cols).forEach(k => { const j = row.findIndex(c => c != null && cols[k].test(String(c).replace(/\s+/g, ' ').trim())); if (j >= 0) col[k] = j; });
            if (required.every(k => col[k] != null)) return { at: i, col };
        }
        return null;
    }
    const UHIA_COLS = { month: /شهر الصرف|claim month/i, nid: /الرقم القومي|national/i, inv: /رقم الفاتورة|invoice/i, name: /اسم المريض|patient/i, amount: /صافي المبلغ|net claimed/i, note: /ملاحظات|notes/i, branch: /الفرع|branch|^governorate$/i };
    /**
     * UHIA «Claimed values» workbook. The same patient/invoice appears in several sheets (monthly files re-exported), so rows are
     * de-duplicated ACROSS sheets only (same invoice + national id + month + amount) — duplicates inside one sheet are real and kept.
     */
    function parseUhiaSheets(sheets) {
        const rows = [], dropped = [], perSheet = [], seen = new Map();
        const main = sheets.filter(s => /^claims[_ ]data$/i.test(s.name)); if (main.length) sheets = main;   // dashboard workbook: the other tabs are summaries of this one
        for (const sh of sheets) {
            const H = findHeader(sh.rows || [], UHIA_COLS, ['month', 'amount']);
            if (!H) { perSheet.push({ name: sh.name, rows: 0, error: 'لم أجد عمودي «شهر الصرف» و«صافي المبلغ المطالب»' }); continue; }
            const cur = new Map(); let n = 0;
            for (const r of sh.rows.slice(H.at + 1)) {
                const iso = toISODate(r[H.col.month]); if (!iso) continue; n++;
                const g = k => (H.col[k] == null ? '' : r[H.col[k]]);
                const row = { claim_month: mStart(iso), national_id: String(g('nid') == null ? '' : g('nid')).replace(/\D/g, ''), patient_name: String(g('name') || '').trim(), invoice_no: String(g('inv') == null ? '' : g('inv')).trim(), amount: r2(num(g('amount'))), branch: String(g('branch') || '').trim(), note: String(g('note') || '').trim() };
                row.flag = (/مبلغ مقطوع/.test(row.note)) ? 'lump_sum' : '';
                const key = `${row.invoice_no}|${row.national_id}|${row.claim_month}|${row.amount.toFixed(2)}`;
                if ((seen.get(key) || 0) > 0) { seen.set(key, -1); dropped.push(row); continue; }
                rows.push(row); cur.set(key, (cur.get(key) || 0) + 1);
            }
            cur.forEach((c, k) => { if (!(seen.get(k) < 0)) seen.set(k, (seen.get(k) || 0) + c); });
            perSheet.push({ name: sh.name, rows: n });
        }
        const byMonth = {}; rows.forEach(r => { const o = byMonth[r.claim_month] || (byMonth[r.claim_month] = { rows: 0, total: 0, lump: 0 }); o.rows++; o.total = r2(o.total + r.amount); if (r.flag) o.lump++; });
        return { rows, dropped, perSheet, byMonth, total: r2(rows.reduce((s, r) => s + r.amount, 0)), droppedTotal: r2(dropped.reduce((s, r) => s + r.amount, 0)) };
    }

    const HIO_COLS = { month: /^month$|^الشهر$/i, name: /^patient|اسم المريض/i, nid: /national/i, ins: /insurance/i, inv: /invoice/i, appr: /approval/i, law: /benefit law/i, issue: /issue date/i, branch: /^branch|الفرع/i, amount: /claim value|قيمة المطالبة/i, source: /^source$|المصدر/i, note: /^note$|ملاحظة/i };
    /**
     * HIO claim-cover workbook printed by the hospital («كل الأغطية»): one block per cover, each with its own header row, and no
     * month column. The claim month is opt.month ('YYYY-MM') or the claim name («رقم المطالبة: DEC-2026»). Amount = value after discount.
     * Returns null when the workbook is not of this layout.
     */
    function parseHioCovers(sheets, opt) {
        opt = opt || {};
        const cols = { name: /اسم المريض/, nid: /الرقم القومي/, appr: /رقم الموافقة/, law: /قانون الانتفاع/, inv: /رقم الفاتورة/, amount: /القيمة بعد الخصم/, branch: /اسم الفرع/ };
        for (const sh of sheets) {
            let col = null, claim = '', printed = 0; const raw = [];
            for (const r of sh.rows || []) {
                const cells = (r || []).map(c => String(c == null ? '' : c).trim());
                const H = findHeader([r], cols, ['nid', 'inv', 'amount']); if (H) { col = H.col; continue; }
                const m = /رقم المطالبة\s*:\s*([A-Za-z]{3})[A-Za-z]*[-\s]*(20\d\d)/.exec(cells.join(' '));
                if (m && MONTHS_EN[m[1].toLowerCase()]) claim = `${m[2]}-${pad(MONTHS_EN[m[1].toLowerCase()])}`;
                if (/^إجمالي هذا الغطاء/.test(cells[0] || '')) printed += num(r.slice(1).find(c => c !== '' && c != null));
                if (col && /^\d+$/.test(cells[0] || '') && cells[col.nid]) raw.push(r);
            }
            if (!raw.length) continue;
            const month = opt.month || claim;
            if (!month) return { rows: [], groups: [], total: 0, error: 'لم أجد «رقم المطالبة» لتحديد شهر المطالبة' };
            const rows = raw.map(r => { const g = k => (col[k] == null || r[col[k]] == null ? '' : String(r[col[k]]).trim()); return { claim_month: `${month}-01`, combined: false, national_id: g('nid').replace(/\D/g, ''), patient_name: g('name'), invoice_no: g('inv'), approval_no: g('appr'), amount: r2(num(r[col.amount])), branch: g('branch'), note: g('law') }; });
            const total = r2(rows.reduce((t, r) => t + r.amount, 0));
            return { rows, total, covers: true, claim, month, printed: r2(printed), skipped: [], groups: [{ claim_month: `${month}-01`, combined: false, label: `HIO ${month}`, from_label: claim, rows: rows.length, total, files: [] }] };
        }
        return null;
    }

    const MONTHS_EN = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
    const MONTHS_AR = { 'يناير': 1, 'فبراير': 2, 'مارس': 3, 'ابريل': 4, 'أبريل': 4, 'مايو': 5, 'يونيو': 6, 'يوليو': 7, 'اغسطس': 8, 'أغسطس': 8, 'سبتمبر': 9, 'اكتوبر': 10, 'أكتوبر': 10, 'نوفمبر': 11, 'ديسمبر': 12 };
    function monthsInLabel(label) {
        const out = []; String(label).replace(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*/gi, (_, m) => { out.push(MONTHS_EN[m.toLowerCase()]); return _; });
        if (!out.length) Object.keys(MONTHS_AR).forEach(k => { if (String(label).includes(k)) out.push(MONTHS_AR[k]); });
        return out;
    }
    /**
     * HIO «Claims Combined» workbook ("All Claims" sheet). Month labels carry no year ("Dec", "Jan"…): the year is inferred
     * going forward from the audit window start (Dec → Dec 2025 when the window starts Jun 2025), +1 each time the month number drops.
     * A label with a year ("Sep 2026 (Excel)") is taken as written. A label that spans two months ("Sep-Oct 2026 (PDF)") is ONE claim
     * that cannot be split: it is booked on its LAST month and flagged `combined`.
     */
    function parseHioCombined(sheets, opt) {
        opt = opt || {}; const ws = opt.windowStart || '2025-06-01', sy = +ws.slice(0, 4), sm = +ws.slice(5, 7);
        let H = null, sheet = null;
        for (const sh of sheets) { H = findHeader(sh.rows || [], HIO_COLS, ['month', 'amount']); if (H) { sheet = sh; break; } }
        if (!H) return { rows: [], groups: [], perSheet: sheets.map(s => ({ name: s.name, rows: 0 })), total: 0, error: 'لم أجد عمودي «Month» و«Claim Value» في أي ورقة' };
        const labelMonth = new Map(); let lastY = null, lastM = null;
        const resolve = label => {
            if (labelMonth.has(label)) return labelMonth.get(label);
            if (/^\d{5}(\.\d+)?$/.test(label) || /^\d{4}-\d{2}-\d{2}/.test(label)) { const iso = toISODate(label.replace(/\.\d+$/, '')); const r0 = iso ? { claim_month: mStart(iso), combined: false, from: '' } : null; labelMonth.set(label, r0); return r0; }
            const ms = monthsInLabel(label), yr = /(20\d\d)/.exec(label); let res = null;
            if (ms.length) {
                const m = ms[ms.length - 1]; let y;
                if (yr) y = +yr[1]; else if (lastY == null) y = opt.firstYear ? +opt.firstYear : m >= sm ? sy : sy + 1; else y = m < lastM ? lastY + 1 : lastY;
                lastY = y; lastM = m; res = { claim_month: `${y}-${pad(m)}-01`, combined: ms.length > 1, from: ms.length > 1 ? `${yr ? +yr[1] : y}-${pad(ms[0])}` : '' };
            }
            labelMonth.set(label, res); return res;
        };
        const rows = [], skipped = [];
        for (const r of sheet.rows.slice(H.at + 1)) {
            const label = String(r[H.col.month] == null ? '' : r[H.col.month]).trim(); if (!label) continue;
            const g = k => (H.col[k] == null ? '' : r[H.col[k]]), mo = resolve(label);
            if (!mo) { skipped.push(label); continue; }
            rows.push({ claim_month: mo.claim_month, combined: mo.combined, label, national_id: String(g('nid') == null ? '' : g('nid')).replace(/\D/g, ''), patient_name: String(g('name') || '').trim(), invoice_no: String(g('inv') == null ? '' : g('inv')).trim(), approval_no: String(g('appr') || '').trim(), amount: r2(num(g('amount'))), branch: String(g('branch') || '').trim(), note: String(g('note') || '').trim(), file: String(g('source') || '').split(/ \(cover/)[0].trim() });
        }
        { const tot = {}, ap = {}; rows.forEach(r => { tot[r.claim_month] = (tot[r.claim_month] || 0) + 1; if (r.approval_no) ap[r.claim_month] = (ap[r.claim_month] || 0) + 1; });
          rows.forEach(r => { if (!r.combined && (ap[r.claim_month] || 0) / tot[r.claim_month] > 0.9) { r.combined = true; r.from = r.from || ''; } }); }
        const gm = new Map();
        rows.forEach(r => { const key = r.claim_month + (r.combined ? '|combined' : ''); let o = gm.get(key); if (!o) { o = { key, claim_month: r.claim_month, combined: r.combined, label: `HIO ${ym(r.claim_month)}${r.combined ? ' PDF' : ''}`, from_label: r.label, rows: 0, total: 0, files: new Set() }; gm.set(key, o); } o.rows++; o.total = r2(o.total + r.amount); if (r.file) o.files.add(r.file); });
        const groups = [...gm.values()].map(o => ({ ...o, files: [...o.files] })).sort((a, b) => a.claim_month.localeCompare(b.claim_month));
        return { rows, groups, skipped: [...new Set(skipped)], perSheet: [{ name: sheet.name, rows: rows.length }], total: r2(rows.reduce((s, r) => s + r.amount, 0)) };
    }

    /* ── letters / batches ── */
    /** cover letters count as evidence only BEFORE the app cut-over (after it the app's own claims are the evidence); manual claims always count */
    function batchCounts(b, cutoff) {
        if (b.status === 'draft') return false;
        if (b.payer === 'UHIA' || b.source === 'manual') return true;
        return !(cutoff && ym(b.claim_month) >= cutoff);
    }
    const batchTotal = b => (b.declared_total != null && b.declared_total !== '') ? num(b.declared_total) : num(b.lines_total);
    function batchChecks(bs) {
        const out = [], seen = {};
        (bs || []).forEach(b => {
            const k = `${b.payer}|${ym(b.claim_month)}`; seen[k] = (seen[k] || 0) + 1;
            const decl = (b.declared_total != null && b.declared_total !== '') ? num(b.declared_total) : null;
            if (decl == null && !b.lines_count) out.push({ batch: b, tone: 'bad', msg: 'لا إجمالي ولا مرضى — الدفعة لا تضيف قيمة' });
            if (decl != null && b.lines_count && Math.abs(decl - num(b.lines_total)) > 1) out.push({ batch: b, tone: 'warn', msg: `إجمالي الخطاب ${decl.toLocaleString()} ≠ مجموع المرضى ${num(b.lines_total).toLocaleString()} (فرق ${r2(num(b.lines_total) - decl).toLocaleString()}) — المحتسب هو إجمالي الخطاب` });
            if (b.lump_count) out.push({ batch: b, tone: 'info', msg: `${b.lump_count} مبلغ مقطوع محتمل (زرع/ثابت) يحتاج مراجعة فاتورة H.I.S.` });
            if (b.status === 'draft') out.push({ batch: b, tone: 'info', msg: 'مسودة — لا تُحتسب' });
        });
        (bs || []).forEach(b => { const k = `${b.payer}|${ym(b.claim_month)}`; if (seen[k] > 1) { out.push({ batch: b, tone: 'info', msg: `يوجد ${seen[k]} دفعات لنفس الشهر — تأكد أنها غير مكررة` }); seen[k] = 0; } });
        return out;
    }

    /* ── incremental merge of further HIO / UHIA claim files (line by line) ── */
    const mgWho = l => String(l.national_id || '').replace(/\D/g, '') || String(l.patient_name || '').replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/\s+/g, ' ').trim();
    const mgRef = l => String(l.invoice_no || '').trim() || String(l.approval_no || '').trim();
    const mgKey = l => `${mgWho(l)}|${mgRef(l)}|${Math.round(num(l.amount) * 100)}`;
    /** fileRows carry claim_month; batches carry lines_count; lines = stored lines {id,batch_id,...} of this payer. Identical lines are matched one-for-one, so real repeats survive. */
    function planMerge(fileRows, batches, lines) {
        const byId = {}; batches.forEach(b => { byId[b.id] = b; });
        const stored = lines.filter(l => byId[l.batch_id] && byId[l.batch_id].status !== 'draft').map(l => ({ ...l, m: ym(byId[l.batch_id].claim_month) }));
        const months = [...new Set(fileRows.map(r => ym(r.claim_month)))].sort();
        return months.map(m => {
            const pool = new Map(); stored.filter(l => l.m === m).forEach(l => { const k = mgKey(l); if (!pool.has(k)) pool.set(k, []); pool.get(k).push(l); });
            const rows = fileRows.filter(r => ym(r.claim_month) === m), rest = []; let same = 0;
            rows.forEach(r => { const a = pool.get(mgKey(r)); if (a && a.length) { a.shift(); same++; } else rest.push(r); });
            const left = [...pool.values()].flat(), added = [], changed = [];
            // pasted cover-letter lines have no invoice number: same patient + same amount is the same claim
            for (let k = rest.length - 1; k >= 0; k--) { const r = rest[k], j = left.findIndex(l => (!mgRef(l) || !mgRef(r)) && mgWho(l) === mgWho(r) && Math.round(num(l.amount) * 100) === Math.round(num(r.amount) * 100)); if (j >= 0) { left.splice(j, 1); rest.splice(k, 1); same++; } }
            rest.forEach(r => { const i = mgRef(r) ? left.findIndex(l => mgWho(l) === mgWho(r) && mgRef(l) === mgRef(r)) : -1; if (i >= 0) changed.push({ row: r, old: left.splice(i, 1)[0] }); else added.push(r); });
            const other = new Set(stored.filter(l => l.m !== m && mgRef(l)).map(mgKey));
            return { m, rows: rows.length, same, added, changed, elsewhere: added.filter(r => other.has(mgKey(r))).length, totalOnly: batches.find(b => ym(b.claim_month) === m && b.status !== 'draft' && !b.lines_count && b.declared_total != null) || null };
        });
    }
    /** what one month's merge will write. opt: {changed:'update'|'add'|'skip', totalOnly:'skip'|'replace'|'add', outside:boolean} */
    function mergeOps(payer, p, batches, opt, cutoff) {
        const ops = { m: p.m, patches: [], rows: [], target: null, newBatch: null, declared: {} };
        if (p.totalOnly && opt.totalOnly === 'skip') return ops;
        const manual = payer === 'HIO' && opt.outside && cutoff && p.m >= cutoff;
        const bump = (id, d) => { const b = batches.find(x => x.id === id); if (b && b.declared_total != null) ops.declared[id] = r2((id in ops.declared ? ops.declared[id] : num(b.declared_total)) + d); };
        ops.rows = p.added.slice();
        p.changed.forEach(c => {
            if (opt.changed === 'update') { ops.patches.push({ id: c.old.id, batch_id: c.old.batch_id, amount: c.row.amount, delta: r2(c.row.amount - num(c.old.amount)) }); bump(c.old.batch_id, c.row.amount - num(c.old.amount)); }
            else if (opt.changed === 'add') ops.rows.push(c.row);
        });
        if (!ops.rows.length) return ops;
        const list = batches.filter(b => ym(b.claim_month) === p.m && b.status !== 'draft' && (!manual || b.source === 'manual'));
        if (p.totalOnly && opt.totalOnly === 'replace') { ops.target = p.totalOnly; ops.declared[p.totalOnly.id] = null; return ops; }
        ops.target = p.totalOnly ? null : (list.find(b => b.source === 'excel_import') || list[0] || null);
        if (ops.target) bump(ops.target.id, ops.rows.reduce((t, r) => t + r.amount, 0));
        else {
            const taken = new Set(batches.map(b => b.label)), base = `${payer} ${p.m}${manual ? ' يدوي' : ''}`; let label = base, n = 2;
            while (taken.has(label)) label = `${base} #${n++}`;
            ops.newBatch = { payer, label, claim_month: `${p.m}-01`, status: 'delivered', source: manual ? 'manual' : 'excel_import' };
        }
        return ops;
    }
    /** counted claimed value of the month now and after the merge */
    function mergeEffect(D, payer, ops) {
        const sum = ops.rows.reduce((t, r) => t + r.amount, 0);
        const batches = D.batches.map(b => {
            const d = ops.patches.filter(x => x.batch_id === b.id).reduce((t, x) => t + x.delta, 0) + (ops.target && ops.target.id === b.id ? sum : 0);
            return { ...b, lines_total: r2(num(b.lines_total) + d), lines_count: num(b.lines_count) + (ops.target && ops.target.id === b.id ? ops.rows.length : 0), declared_total: b.id in ops.declared ? ops.declared[b.id] : b.declared_total };
        });
        if (ops.newBatch) batches.push({ ...ops.newBatch, lines_total: r2(sum), lines_count: ops.rows.length });
        return { now: letterClaimed(D, payer, ops.m).total, after: letterClaimed({ ...D, batches }, payer, ops.m).total };
    }

    /* ── revenue ── */
    /* ── monthly CHUNKS ───────────────────────────────────────────────────────────────────────────────────
     *  State fund and HIO revenue is split by the department the entry was submitted under (direct entries only):
     *      department 9  (العمليات)     → «waiting list»  (own claiming pathway / own website — NOT inside the uploaded claims)
     *      department 3  (زرع النخاع)   → «BMT»           (HIO only)
     *      everything else              → «regular purchases»
     *  UHIA is never split. The chunks always add up to the payer total (regular = total − waiting − bmt).      */
    const DEPT_WAITING = 9, DEPT_BMT = 3;
    const CHUNKS = { SF: ['regular', 'waiting'], HIO: ['regular', 'waiting', 'bmt'], UHIA: ['regular'] };
    const CHUNK_AR = { all: 'الإجمالي', regular: 'مشتريات عادية', waiting: 'قوائم الانتظار', bmt: 'زرع النخاع' };
    /** which (payer, sub-part) pairs may be typed by hand: legacy = the recorded old claimed figure · claimed = claims of the waiting-list / BMT pathway */
    const MV_ALLOWED = { legacy: { SF: ['regular', 'waiting'], HIO: ['regular', 'waiting', 'bmt'], UHIA: ['regular'] }, claimed: { SF: ['waiting'], HIO: ['waiting', 'bmt'] } };

    /** financial_category_id → audit group (same ids as revenue-cycle-closing.js: 4 = state fund, 1 = HIO, 6 = UHIA). Department does NOT change the group any more — it only picks the chunk. */
    function groupOf(fc) {
        fc = Number(fc);
        return fc === 4 ? 'SF' : fc === 1 ? 'HIO' : fc === 6 ? 'UHIA' : 'OTHER';
    }
    /** (financial_category_id, department_id) → 'regular' | 'waiting' | 'bmt' */
    function chunkOf(fc, dept) {
        const g = groupOf(fc); dept = Number(dept);
        if (g === 'SF') return dept === DEPT_WAITING ? 'waiting' : 'regular';
        if (g === 'HIO') return dept === DEPT_WAITING ? 'waiting' : dept === DEPT_BMT ? 'bmt' : 'regular';
        return 'regular';
    }
    /** revenue_entries rows → { 'YYYY-MM-DD': {SF,HIO,UHIA,OTHER, SF_waiting,HIO_waiting,HIO_bmt} }.
     *  SF / HIO are the FULL payer totals (waiting list + BMT inside); the *_waiting / *_bmt keys are the parts of them.
     *  Cross-department rows (department ≠ sub-department) are the tracking-only twin of a direct row and are skipped (same rule as the closing ledger). */
    function aggregateRevenue(entries) {
        const by = {};
        (entries || []).forEach(r => {
            if (r.department_id !== r.sub_department_id) return;
            const d = dayOf(r.revenue_date); if (!d) return;
            const g = groupOf(r.financial_category_id), c = chunkOf(r.financial_category_id, r.department_id), v = num(r.total_value);
            const o = by[d] || (by[d] = { SF: 0, HIO: 0, UHIA: 0, OTHER: 0, SF_waiting: 0, HIO_waiting: 0, HIO_bmt: 0 });
            o[g] = r2(o[g] + v);
            if (c === 'waiting' && (g === 'SF' || g === 'HIO')) o[g + '_waiting'] = r2(o[g + '_waiting'] + v);
            if (c === 'bmt' && g === 'HIO') o.HIO_bmt = r2(o.HIO_bmt + v);
        });
        return by;
    }
    /** the same direct rows grouped month → (financial category | department): what a revenue figure is made of (drill-down) */
    function revenueDetail(entries) {
        const out = {};
        (entries || []).forEach(r => {
            if (r.department_id !== r.sub_department_id) return;
            const m = ym(r.revenue_date); if (!m) return;
            const k = `${Number(r.financial_category_id)}|${Number(r.department_id)}`, mo = out[m] || (out[m] = {});
            const o = mo[k] || (mo[k] = { fc: Number(r.financial_category_id), dept: Number(r.department_id), value: 0, n: 0 });
            o.value = r2(o.value + num(r.total_value)); o.n += Number(r.n) || 1;
        });
        return out;
    }
    /** months of the closing ledger that have no daily entries (the typed legacy months) enter as ONE undivided LEGACY figure on the 1st of the month */
    /** distinct revenue days per month (LEGACY pseudo-days excluded) */
    function dayCounts(byDay) {
        const c = {}; Object.keys(byDay || {}).forEach(d => { if (Object.keys(byDay[d]).some(k => k !== 'LEGACY')) { const m = d.slice(0, 7); c[m] = (c[m] || 0) + 1; } }); return c;
    }
    /** a month counts as «has daily revenue» only with >= minDays distinct days (a stray entry must not make a month look complete); the current month is always accepted */
    function addLegacy(byDay, periods, minDays, curMonth) {
        const dc = dayCounts(byDay), need = Math.max(1, Number(minDays) || 1);
        const has = new Set(Object.keys(dc).filter(m => dc[m] >= need || m === curMonth)), legacy = [];
        (periods || []).forEach(p => {
            const m = ym(p.period_month); if (!m || has.has(m)) return;
            const v = p.actual_revenue_total != null ? num(p.actual_revenue_total) : num(p.billed_total); if (!v) return;
            (byDay[mStart(m)] = byDay[mStart(m)] || {}).LEGACY = r2(v); legacy.push(m);
        });
        return legacy.sort();
    }
    /** revenue of a date range. SF / HIO / UHIA / OTHER / LEGACY are the headline numbers (total = their sum); `chunks` splits each payer into regular / waiting / bmt and always adds back to the payer total. */
    function sumRevenue(D, from, to) {
        const o = { SF: 0, HIO: 0, UHIA: 0, OTHER: 0, LEGACY: 0 }, w = { SF: 0, HIO: 0, UHIA: 0 }, b = { SF: 0, HIO: 0, UHIA: 0 };
        Object.keys(D.revenueByDay || {}).forEach(d => {
            if (d < from || d > to) return; const x = D.revenueByDay[d];
            Object.keys(o).forEach(k => { o[k] += x[k] || 0; });
            w.SF += x.SF_waiting || 0; w.HIO += x.HIO_waiting || 0; b.HIO += x.HIO_bmt || 0;
        });
        Object.keys(o).forEach(k => { o[k] = r2(o[k]); });
        o.total = r2(o.SF + o.HIO + o.UHIA + o.OTHER + o.LEGACY);
        o.chunks = {};
        GROUPS.forEach(g => { const waiting = r2(w[g]), bmt = r2(b[g]); o.chunks[g] = { regular: r2(o[g] - waiting - bmt), waiting, bmt }; });
        return o;
    }

    /* ── evidence at a date ── */
    /* The two SMC dashboards (new hospital 102233, old hospital 101813) are separate populations: each has its own snapshots. The state it held at a date is the latest snapshot
     * OF EACH HOSPITAL up to that date, added together (before: the single latest row of whichever hospital was saved last, so the other one vanished). */
    const hospOf = s => String(s.hospital_id == null ? '' : s.hospital_id);
    function snapsAt(D, date) { const by = {}; (D.snaps || []).forEach(s => { if (s.snapshot_date <= date) { const h = hospOf(s); if (!by[h] || s.snapshot_date > by[h].snapshot_date) by[h] = s; } }); return by; }
    function snapAt(D, date) {
        const by = snapsAt(D, date), hs = Object.keys(by).sort(); if (!hs.length) return null;
        if (hs.length === 1) { const one = by[hs[0]]; return Object.assign({}, one, { _by: by }); }
        const arr = hs.map(h => by[h]), sumN = k => arr.reduce((a, x) => a + num(x[k]), 0), anyN = k => arr.some(x => x[k] != null);
        const stages = {}; arr.forEach(x => Object.keys(x.stages || {}).forEach(k => { const o = stages[k] || (stages[k] = { count: 0, value: null }), y = x.stages[k]; o.count += num(y.count); if (y.value != null) o.value = (o.value || 0) + num(y.value); }));
        const dates = arr.map(x => x.snapshot_date).sort(), froms = arr.map(x => x.date_from).filter(Boolean).sort(), tos = arr.map(x => x.date_to).filter(Boolean).sort();
        return { id: arr.map(x => x.id).join('+'), snapshot_date: dates[dates.length - 1], date_from: froms[0] || '', date_to: tos[tos.length - 1] || '', hospital_id: hs.join('+'), stages,
            paid_count: anyN('paid_count') ? sumN('paid_count') : null, paid_value: anyN('paid_value') ? sumN('paid_value') : null, unpaid_count: anyN('unpaid_count') ? sumN('unpaid_count') : null, unpaid_value: anyN('unpaid_value') ? sumN('unpaid_value') : null,
            total_invoices: arr.every(x => x.total_invoices != null) ? sumN('total_invoices') : null, source: 'merged', warnings: arr.reduce((w, x) => w.concat(x.warnings || []), []), _by: by };
    }
    /** change between two dated states: only hospitals that have a snapshot in BOTH count (a hospital that appears for the first time has no earlier figure — its first snapshot is a starting point, not a month of claims) */
    function smcDelta(a, b) {
        const A = (a && a._by) || {}, B = (b && b._by) || {}; let value = 0; const fresh = [];
        Object.keys(A).forEach(h => { if (B[h]) value += smcTotals(A[h]).total - smcTotals(B[h]).total; else fresh.push(h); });
        return { value: r2(value), fresh };
    }
    function manualAt(D, date) {
        const o = { SF: 0, HIO: 0, UHIA: 0 }, at = {};
        (D.balances || []).forEach(b => { if (b.as_of <= date && o[b.grp] != null && (at[b.grp] == null || b.as_of >= at[b.grp])) { o[b.grp] = num(b.amount); at[b.grp] = b.as_of; } });
        return o;
    }
    /** decree services entered in Enhanced Monitor and not yet registered/billed at `date` */
    function pendingSF(items, date) {
        let count = 0, value = 0;
        (items || []).forEach(i => {
            const d = dayOf(i.dispensing_date || i.order_dispensing_date || i.created_at); if (!d || d > date) return;
            if (i.order_status === 'completed' && (!i.completed_at || dayOf(i.completed_at) <= date)) return;
            count++; value += num(i.total_value);
        });
        return { count, value: r2(value) };
    }
    const cutoffOf = D => (D.settings && D.settings.hi_app_cutoff) ? ym(D.settings.hi_app_cutoff) : '';
    const appStart = D => cutoffOf(D) ? mStart(cutoffOf(D)) : ((D.settings && D.settings.window_start) || '0000-00-00');
    /** HIO services dispensed in the app and not in a claim yet at `date` (only from the cut-over: earlier ones were claimed by letters) */
    function appUnclaimedAt(D, date) {
        let v = 0; const from = appStart(D);
        (D.purchases || []).forEach(p => {
            if (p.is_refunded === true || !p.service_date || p.service_date > date || p.service_date < from) return;
            const cg = p.claim_id != null ? (D.claimGen || {})[p.claim_id] : null;
            if (p.claim_id == null || (cg && dayOf(cg) > date)) v += grossOf(p);
        });
        return r2(v);
    }
    /** gross of purchases inside claims the app generated in [fromDay, toDay] (and not before the cut-over) */
    function appClaimedBetween(D, fromDay, toDay) {
        let v = 0; const cut = cutoffOf(D);
        (D.purchases || []).forEach(p => {
            if (p.is_refunded === true || p.claim_id == null) return; const cg = (D.claimGen || {})[p.claim_id]; if (!cg) return;
            const d = dayOf(cg); if (d < fromDay || d > toDay || (cut && ym(cg) < cut)) return; v += grossOf(p);
        });
        return r2(v);
    }
    /** closing-ledger bucket name → payer attribute + sub-attribute (same bucket names classifyBucket() writes in revenue-cycle-closing.js).
     *  The attribute is decided by what the NAME mentions:
     *    UHIA                       → UHIA
     *    HIO                        → HIO  (HIO Out/InPatient = regular · HIO Waiting List · HIO BMT)
     *    State Fund / SF            → SF   (State Fund = regular · SF Waiting List)
     *    Private Cash               → PRIVATE_CASH (one attribute)
     *    anything else              → PRIVATE_COMPANIES (MERSAL, contractors, Other Contractors … whatever the name) */
    function bucketClass(name) {
        const l = String(name == null ? '' : name).trim().toLowerCase();
        const sub = /waiting|انتظار/.test(l) ? 'waiting' : /bmt|زرع/.test(l) ? 'bmt' : 'regular';
        if (/uhia|تأمين\s*صحي\s*شامل|التأمين\s*الشامل/.test(l)) return { grp: 'UHIA', sub };
        if (/(^|[^a-z])hio([^a-z]|$)|التأمين\s*الصحي|^bmt$/.test(l)) return { grp: 'HIO', sub };
        /* State Fund: «State Fund», «SF Waiting List», «ICU SF», «INPATIENT SF», «INVOICES ON DASHBOARD» (a bare «BMT» is HIO's bone-marrow bucket, caught above) */
        if (/state\s*fund|(^|[^a-z])sf([^a-z]|$)|نفقة|invoices\s*on\s*dashboard/.test(l)) return { grp: 'SF', sub };
        if (/private\s*cash|كاش|اقتصادي/.test(l)) return { grp: 'PRIVATE_CASH', sub: 'regular' };
        return { grp: 'PRIVATE_COMPANIES', sub: 'regular' };
    }
    const bucketGroup = n => { const g = bucketClass(n).grp; return (g === 'SF' || g === 'HIO' || g === 'UHIA') ? g : 'OTHER'; };
    const LEDGER_GROUPS = ['SF', 'HIO', 'UHIA', 'PRIVATE_CASH', 'PRIVATE_COMPANIES'];
    /* ── manual monthly values (table audit_monthly_values) ───────────────────────────────────────────────
     *  kind 'legacy'  = the recorded claimed figure of the OLD data, per payer + sub-part. For a payer that has typed values in a month they REPLACE
     *                   the closing-ledger rows of that payer completely (no dependency on the closing module).
     *  kind 'claimed' = claims of the waiting-list / BMT pathway that the uploaded claim files do not contain; they are ADDED to the month's claims. */
    function mvIndex(rows) {
        const o = { legacy: {}, claimed: {} };
        (rows || []).forEach(r => {
            const k = o[r.kind], m = ym(r.period_month); if (!k || !m || !r.grp || !r.sub) return;
            if (!k[m]) k[m] = {}; if (!k[m][r.grp]) k[m][r.grp] = {};
            k[m][r.grp][r.sub] = { amount: r2(r.amount), note: r.note || '', source: r.source || '', id: r.id };
        });
        return o;
    }
    /** a sub-part the payer cannot have is folded into «regular» (state fund has no BMT, UHIA / private have no sub-parts) */
    function subFold(g, s) { return g === 'HIO' ? s : g === 'SF' ? (s === 'bmt' ? 'regular' : s) : 'regular'; }
    function foldChunks(g, c) {
        const o = { regular: 0, waiting: 0, bmt: 0 }; c = c || {};
        ['regular', 'waiting', 'bmt'].forEach(s => { o[subFold(g, s)] += num(c[s]); });
        o.regular = r2(o.regular); o.waiting = r2(o.waiting); o.bmt = r2(o.bmt); return o;
    }
    /** typed claims of the waiting-list / BMT pathway for one payer + month */
    function manualClaimedExtra(D, g, m) {
        const src = (D.mv && D.mv.claimed && D.mv.claimed[m] && D.mv.claimed[m][g]) || {}, out = { waiting: 0, bmt: 0, hasWaiting: false, hasBmt: false, rows: [] };
        (MV_ALLOWED.claimed[g] || []).forEach(s => {
            const x = src[s]; if (!x) return;
            out.rows.push({ sub: s, amount: x.amount, note: x.note, source: x.source });
            if (s === 'waiting') { out.waiting = x.amount; out.hasWaiting = true; } else { out.bmt = x.amount; out.hasBmt = true; }
        });
        // the waiting-list REGISTER (per-patient claims) feeds the waiting part when nothing was typed by hand for that month
        if (!out.hasWaiting && (MV_ALLOWED.claimed[g] || []).includes('waiting')) {
            const x = D.wlIdx && D.wlIdx[m] && D.wlIdx[m][g];
            if (x && x.n) { out.rows.push({ sub: 'waiting', amount: x.value, note: `${x.n} مريض`, source: 'register', n: x.n }); out.waiting = x.value; out.hasWaiting = true; out.fromRegister = true; }
        }
        out.total = r2(out.waiting + out.bmt); return out;
    }
    /** claimed figure of one month split by attribute and sub-attribute (null = nothing typed and no closing-ledger rows for that month).
     *  Per attribute: typed legacy values (src 'manual') win over the closing-ledger rows (src 'closing').
     *  opt.closingOnly → what the closing ledger alone holds (ignores typed values AND the «ignore closing ledger» setting). */
    function ledgerBreakdown(D, m, opt) {
        opt = opt || {};
        const man = (!opt.closingOnly && D.mv && D.mv.legacy && D.mv.legacy[m]) || null;
        const ignore = !opt.closingOnly && !!(D.settings && D.settings.ignore_closing_ledger);
        const rows = ignore ? [] : (D.breakdown || []).filter(r => ym(r.period_month) === m);
        const mg = man ? Object.keys(man).filter(g => GROUPS.includes(g) && Object.keys(man[g]).length) : [];
        if (!rows.length && !mg.length) return null;
        const o = { total: 0, buckets: {} }; LEDGER_GROUPS.forEach(g => { o[g] = { total: 0, regular: 0, waiting: 0, bmt: 0, src: '' }; });
        rows.forEach(r => {
            const c = bucketClass(r.bucket_name); if (mg.includes(c.grp)) return;
            const v = num(r.claimed_amount), s = subFold(c.grp, c.sub);
            o[c.grp].total += v; o[c.grp][s] += v; o[c.grp].src = 'closing'; o.buckets[r.bucket_name] = (o.buckets[r.bucket_name] || 0) + v;
        });
        mg.forEach(g => { Object.keys(man[g]).forEach(s => { const v = num(man[g][s].amount); o[g][subFold(g, s)] += v; o[g].total += v; }); o[g].src = 'manual'; });
        LEDGER_GROUPS.forEach(g => { ['total', 'regular', 'waiting', 'bmt'].forEach(k => { o[g][k] = r2(o[g][k]); }); o.total += o[g].total; });
        o.total = r2(o.total); return o;
    }
    /** closing-ledger claimed of one attribute in one month, ALL its sub-attributes included (null = no per-payer rows that month) */
    function ledgerClaimed(D, grp, m) { const b = ledgerBreakdown(D, m); return b ? (b[grp] ? b[grp].total : 0) : null; }
    const batchesIn = (D, payer, m, counted) => (D.batches || []).filter(b => b.payer === payer && ym(b.claim_month) === m && (!counted || batchCounts(b, cutoffOf(D))));
    /** claims of one payer in one month from letters (+ the ledger when there is no letter for that month) */
    function letterClaimed(D, payer, m) {
        const list = batchesIn(D, payer, m, true);
        if (list.length) return { total: r2(list.reduce((s, b) => s + batchTotal(b), 0)), pending: r2(list.filter(b => b.status === 'pending_delivery').reduce((s, b) => s + batchTotal(b), 0)), ledger: 0, src: 'letter' };
        const cut = cutoffOf(D);
        if (payer === 'HIO' && cut && m >= cut) return { total: 0, pending: 0, ledger: 0, src: 'app' };
        const lc = ledgerClaimed(D, payer, m);
        return lc != null && lc > 0 ? { total: lc, pending: 0, ledger: lc, src: 'ledger' } : { total: 0, pending: 0, ledger: 0, src: 'none' };
    }
    function openAt(D, g, date) {
        const man = manualAt(D, date);
        if (g === 'SF') return r2(pendingSF(D.pendingItems, date).value + man.SF);
        if (g === 'HIO') return r2(appUnclaimedAt(D, date) + man.HIO);
        return r2(man.UHIA);
    }

    /** everything the cumulative reconciliation needs, as of `asOf` (YYYY-MM-DD) */
    function evalAt(D, asOf) {
        const S = D.settings || {}, from = S.window_start || '2025-06-01', cut = cutoffOf(D), incomplete = [];
        const revenue = sumRevenue(D, from, asOf), snap = snapAt(D, asOf), smc = snap ? smcTotals(snap) : null, man = manualAt(D, asOf);
        const P = { hioLetters: 0, hioPending: 0, hioApp: 0, hioLedger: 0, uhiaLetters: 0, uhiaPending: 0, uhiaLedger: 0, sfWaiting: 0, hioWaiting: 0, hioBmt: 0, pendingSF: pendingSF(D.pendingItems, asOf), manual: man };
        const missing = { HIO: [], UHIA: [] };
        monthsBetween(from, asOf).forEach(m => {
            ['HIO', 'UHIA'].forEach(payer => {
                const lc = letterClaimed(D, payer, m);
                if (payer === 'HIO') { P.hioLetters += lc.total - lc.pending - lc.ledger; P.hioPending += lc.pending; P.hioLedger += lc.ledger; } else { P.uhiaLetters += lc.total - lc.pending - lc.ledger; P.uhiaPending += lc.pending; P.uhiaLedger += lc.ledger; }
                if (lc.src === 'none') { const rv = sumRevenue(D, mStart(m), mEnd(m)); if (rv[payer] > 0 || rv.LEGACY > 0) missing[payer].push(m); }
            });
        });
        /* claims of the waiting-list / BMT pathway (typed by hand): never added in a month whose HIO claim IS the typed legacy figure (it already contains them) */
        monthsBetween(from, asOf).forEach(m => {
            P.sfWaiting += manualClaimedExtra(D, 'SF', m).waiting;
            if (letterClaimed(D, 'HIO', m).src !== 'ledger') { const xh = manualClaimedExtra(D, 'HIO', m); P.hioWaiting += xh.waiting; P.hioBmt += xh.bmt; }
        });
        P.hioApp = appClaimedBetween(D, from, asOf);
        ['hioLetters', 'hioPending', 'hioLedger', 'uhiaLetters', 'uhiaPending', 'uhiaLedger', 'sfWaiting', 'hioWaiting', 'hioBmt'].forEach(k => { P[k] = r2(P[k]); });
        const claimed = { SF: smc ? r2(smc.total + P.sfWaiting) : (P.sfWaiting > 0 ? P.sfWaiting : null), HIO: r2(P.hioLetters + P.hioPending + P.hioLedger + P.hioApp + P.hioWaiting + P.hioBmt), UHIA: r2(P.uhiaLetters + P.uhiaPending + P.uhiaLedger) };
        const open = { SF: r2(P.pendingSF.value + man.SF), HIO: r2(appUnclaimedAt(D, asOf) + man.HIO), UHIA: r2(man.UHIA) };
        const nonLegacy = revenue.SF + revenue.HIO + revenue.UHIA + revenue.OTHER;
        const manualShare = (S.other_share_pct !== '' && S.other_share_pct != null) ? num(S.other_share_pct) / 100 : null;
        const otherShare = manualShare != null ? manualShare : (nonLegacy > 0 ? revenue.OTHER / nonLegacy : 0);
        const expectedOther = r2(otherShare * revenue.total);
        const op = S.opening || {}, openingAdj = r2(num(op.SF) + num(op.HIO) + num(op.UHIA));
        const evidence = r2((claimed.SF || 0) + claimed.HIO + claimed.UHIA + open.SF + open.HIO + open.UHIA + expectedOther - openingAdj);
        const gap = r2(revenue.total - evidence), gapPct = revenue.total ? gap / revenue.total : 0, tol = num(S.tolerance_pct == null ? 2 : S.tolerance_pct) / 100;
        const status = Math.abs(gapPct) <= tol ? 'ok' : Math.abs(gapPct) <= 2 * tol ? 'warn' : 'bad';
        const rng = a => a.length > 3 ? `${a[0]} … ${a[a.length - 1]} (${a.length} شهر)` : a.join('، ');
        if (!snap) incomplete.push('لا توجد لقطة SMC حتى هذا التاريخ — نفقة الدولة بلا دليل مطالبات');
        else {
            if (snap.date_from && snap.date_from > from) incomplete.push(`لقطة SMC تبدأ من ${snap.date_from} بعد بداية الفترة ${from} — مطالبات ما قبلها غير مشمولة`);
            if (Math.round((new Date(asOf) - new Date(snap.snapshot_date)) / 86400000) > 35) incomplete.push(`أحدث لقطة SMC بتاريخ ${snap.snapshot_date} — قديمة بالنسبة لتاريخ المطابقة`);
        }
        { const L = n => Math.round(n).toLocaleString('en-US'), ck = revenue.chunks;
          if (ck.SF.waiting > 0 && !P.sfWaiting) incomplete.push(`نفقة الدولة — قوائم الانتظار: إيراد ${L(ck.SF.waiting)} ج.م بلا مطالبات مُدخلة (تبويب «التجزئة الشهرية») — يظهر ضمن الفجوة`);
          if (ck.HIO.waiting > 0 && !P.hioWaiting) incomplete.push(`HIO — قوائم الانتظار: إيراد ${L(ck.HIO.waiting)} ج.م بلا مطالبات مُدخلة (تبويب «التجزئة الشهرية») — يظهر ضمن الفجوة`);
          if (ck.HIO.bmt > 0 && !P.hioBmt) incomplete.push(`HIO — زرع النخاع: إيراد ${L(ck.HIO.bmt)} ج.م بلا مطالبات مُدخلة (تبويب «التجزئة الشهرية») — يظهر ضمن الفجوة`); }
        if (missing.HIO.length) incomplete.push('HIO: لا خطاب ولا قيمة في دفتر الإغلاق لـ ' + rng(missing.HIO));
        if (missing.UHIA.length) incomplete.push('UHIA: لا خطاب ولا قيمة في دفتر الإغلاق لـ ' + rng(missing.UHIA));
        if (D.lastRevenueDate && Math.round((new Date(asOf) - new Date(D.lastRevenueDate)) / 86400000) > 3) incomplete.push(`آخر قيد إيراد يومي ${D.lastRevenueDate} — قبل تاريخ المطابقة`);
        return { asOf, revenue, claimed, open, expectedOther, otherShare, openingAdj, evidence, gap, gapPct, status, incomplete, smc, snap, parts: P, cutoff: cut };
    }

    /** month-by-month: gap = revenue − claimed in the month − change in the open balance */
    function monthlyRows(D, startM, endM) {
        return monthsBetween(startM, endM).map(m => {
            const s = mStart(m), e = mEnd(m), pe = mEnd(addM(m, -1)), rv = sumRevenue(D, s, e), groups = {};
            GROUPS.forEach(g => {
                let claimed = null, note = '';
                if (g === 'SF') {
                    const a = snapAt(D, e), b = snapAt(D, pe);
                    if (!a) note = 'لا توجد لقطة SMC';
                    else if (!b) note = 'أول لقطة — لا يوجد أساس للمقارنة';
                    else if (a.snapshot_date === b.snapshot_date) note = 'لا توجد لقطة جديدة في هذا الشهر';
                    else { const dl = smcDelta(a, b); claimed = r2(dl.value + manualClaimedExtra(D, 'SF', m).waiting); if (D.today && a.snapshot_date < e && e < D.today) note = 'آخر لقطة بتاريخ ' + a.snapshot_date; if (dl.fresh.length) note = (note ? note + ' · ' : '') + 'أول لقطة للمستشفى ' + dl.fresh.join(', ') + ' — لم تُحتسب فروقاتها بعد'; }
                } else if (g === 'HIO') {
                    const lc = letterClaimed(D, 'HIO', m); claimed = r2(lc.total + appClaimedBetween(D, s, e) + (lc.src !== 'ledger' ? manualClaimedExtra(D, 'HIO', m).total : 0));
                    if (lc.src === 'none' && rv.HIO > 0 && !(cutoffOf(D) && m >= cutoffOf(D))) note = 'لا يوجد خطاب لهذا الشهر'; else if (lc.src === 'ledger') note = 'من دفتر الإغلاق';
                } else {
                    const lc = letterClaimed(D, 'UHIA', m); claimed = lc.total;
                    if (lc.src === 'none' && rv.UHIA > 0) note = 'لا يوجد خطاب لهذا الشهر'; else if (lc.src === 'ledger') note = 'من دفتر الإغلاق';
                }
                const dOpen = r2(openAt(D, g, e) - openAt(D, g, pe));
                groups[g] = { revenue: rv[g], revenueChunks: rv.chunks[g], claimed, dOpen, gap: claimed == null ? null : r2(rv[g] - claimed - dOpen), note };
            });
            return { month: m, groups, legacy: rv.LEGACY, other: rv.OTHER };
        });
    }

    const addDay = (d, n) => new Date(Date.parse(d) + n * 86400000).toISOString().slice(0, 10);
    /* ═════════════════════════════════════════════════════════════════════════
     *  SERVICE-MONTH ANALYSIS (pure) — revenue vs claims by the month the SERVICE was done
     *  State fund : audit_sf_service_daily (sf_service_ledger.py: every dispensed line on its real service date(s))
     *  HIO / UHIA : the per-patient breakdown files (claim month — no service date inside them yet)
     *  The closing-ledger «claimed» figure stays next to it as a LEGACY number.
     * ═════════════════════════════════════════════════════════════════════════ */
    const STAT = {
        mean: a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : null,
        sd(a) { if (a.length < 2) return null; const m = this.mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)); },
        median(a) { if (!a.length) return null; const b = [...a].sort((x, y) => x - y), n = b.length; return n % 2 ? b[(n - 1) / 2] : (b[n / 2 - 1] + b[n / 2]) / 2; },
        mad(a) { const m = this.median(a); return m == null ? null : this.median(a.map(x => Math.abs(x - m))); },
        pearson(x, y) { const n = x.length; if (n < 4) return null; const mx = this.mean(x), my = this.mean(y); let sxy = 0, sxx = 0, syy = 0; for (let i = 0; i < n; i++) { sxy += (x[i] - mx) * (y[i] - my); sxx += (x[i] - mx) ** 2; syy += (y[i] - my) ** 2; } return sxx && syy ? sxy / Math.sqrt(sxx * syy) : null; },
        slope(y) { const n = y.length; if (n < 4) return null; const mx = (n - 1) / 2, my = this.mean(y); let sxy = 0, sxx = 0; y.forEach((v, i) => { sxy += (i - mx) * (v - my); sxx += (i - mx) ** 2; }); return sxx ? sxy / sxx : null; },
    };
    /** rev[t] against clm[t+k] (claims arriving k periods after the revenue), k = 0..maxLag. null pairs skipped. */
    function lagScan(rev, clm, maxLag) {
        const out = [];
        for (let k = 0; k <= maxLag; k++) {
            const x = [], y = [];
            for (let t = 0; t + k < rev.length; t++) if (rev[t] != null && clm[t + k] != null) { x.push(rev[t]); y.push(clm[t + k]); }
            const sx = x.reduce((s, v) => s + v, 0), sy = y.reduce((s, v) => s + v, 0);
            out.push({ lag: k, n: x.length, r: STAT.pearson(x, y), cover: sx ? sy / sx : null });
        }
        return out;
    }
    const bestLag = scan => { const ok = scan.filter(s => s.r != null && s.n >= 4); return ok.length ? ok.reduce((b, s) => s.r > b.r ? s : b) : null; };

    /** one row per calendar month of the audit window.
     *  Per payer: revenue (+ revenueChunks) · ledgerRev / ledgerChunks (typed or closing-ledger figure, used as the revenue stand-in when the month has no daily revenue)
     *  · claimedReg (what the claim FILES / service ledger say) · claimed (= claimedReg + typed waiting-list/BMT claims) · claimedChunks (null = nothing typed, never a fake zero). */
    function serviceMonthly(D) {
        const S = D.settings || {}, from = ym(S.window_start), cur = ym(D.today || localToday()), newM = ym(S.new_site_start || '2026-01-15');
        const sfm = {}, dq = { before: 0, future: 0 };
        (D.sfDaily || []).forEach(r => {
            const m = ym(r.service_date), v = num(r.value);
            if (m < from) { dq.before += v; return; } if (m > cur) { dq.future += v; return; }
            const o = sfm[m] || (sfm[m] = { v: 0, main: 0, drug: 0, service: 0, receipts: 0, pd: 0 });
            o.v += v; o.main += num(r.value_main); o[r.cat === 'drug' ? 'drug' : 'service'] += v; o.receipts += num(r.receipts); o.pd += num(r.patients);
        });
        const need = Math.max(1, Number(S.min_revenue_days) || 1), dcs = dayCounts(D.revenueByDay), daily = new Set(Object.keys(dcs).filter(m => dcs[m] >= need || m === cur));
        const appDisp = {}; (D.purchases || []).forEach(p => { if (p.is_refunded === true) return; const m = ym(p.service_date); if (m) appDisp[m] = (appDisp[m] || 0) + grossOf(p); });
        const hasSF = !!(D.sfDaily && D.sfDaily.length);
        const rows = monthsBetween(from, cur).map(m => {
            const rev = sumRevenue(D, mStart(m), mEnd(m)), hasDaily = daily.has(m), x = sfm[m];
            const lb = ledgerBreakdown(D, m);
            const mk = (g, claimedReg, src, useEx, extra) => {
                const ex = useEx ? manualClaimedExtra(D, g, m) : null, cc = { regular: claimedReg, waiting: null, bmt: null };
                if (ex) { if (ex.hasWaiting) cc.waiting = ex.waiting; if (ex.hasBmt) cc.bmt = ex.bmt; }
                return {
                    revenue: hasDaily ? rev[g] : null, revenueChunks: hasDaily ? rev.chunks[g] : null,
                    ledgerRev: (!hasDaily && lb) ? lb[g].total : null, ledgerChunks: lb ? foldChunks(g, lb[g]) : null, ledgerSub: lb ? lb[g] : null,
                    claimedReg, claimed: claimedReg == null ? null : r2(claimedReg + (ex ? ex.total : 0)), claimedChunks: cc, src, legacy: ledgerClaimed(D, g, m), ...(extra || {}),
                };
            };
            const lcH = letterClaimed(D, 'HIO', m), lcU = letterClaimed(D, 'UHIA', m);
            const hioClaim = lcH.src === 'letter' ? lcH.total : (lcH.src === 'app' ? appClaimedBetween(D, mStart(m), mEnd(m)) : null);
            return {
                month: m, site: m < newM ? 'old' : m === newM ? 'mixed' : 'new', hasDaily, current: m === cur, legacyRevenue: rev.LEGACY || 0, other: hasDaily ? rev.OTHER : null, ledger: lb,
                SF: mk('SF', hasSF && x ? r2(x.v) : null, 'service-ledger', true, x ? { low: r2(Math.min(x.v, x.main)), high: r2(Math.max(x.v, x.main)), drug: r2(x.drug), service: r2(x.service), receipts: x.receipts } : {}),
                HIO: mk('HIO', hioClaim, lcH.src === 'letter' ? 'files' : lcH.src === 'app' ? 'app' : 'none', lcH.src !== 'ledger', { dispensed: r2(appDisp[m] || 0) }),
                UHIA: mk('UHIA', lcU.src === 'letter' ? lcU.total : null, lcU.src === 'letter' ? 'files' : 'none', false),
            };
        });
        rows.dq = dq; return rows;
    }
    /** payer = SF | HIO | UHIA | ALL. Per-month gap/ratio/robust-z + series statistics. Only complete months with daily revenue AND a claim figure enter the statistics. */
    function payerAnalysis(rows, g, tolPct) {
        const val = (r, k) => g === 'ALL' ? (['SF', 'HIO', 'UHIA'].every(p => r[p][k] != null) ? ['SF', 'HIO', 'UHIA'].reduce((s, p) => s + r[p][k], 0) : null) : r[g][k];
        const pts = rows.filter(r => !r.current && val(r, 'revenue') > 0 && val(r, 'claimed') != null);
        const ratios = pts.map(r => val(r, 'claimed') / val(r, 'revenue')), med = STAT.median(ratios), mad = STAT.mad(ratios), m = STAT.mean(ratios), s = STAT.sd(ratios);
        let cum = 0; const by = {};
        pts.forEach((r, i) => {
            const rev = val(r, 'revenue'), cl = val(r, 'claimed'), gap = r2(rev - cl); cum = r2(cum + gap);
            const rz = mad ? 0.6745 * (ratios[i] - med) / mad : null, rel = Math.abs(gap) / rev, tol = (tolPct || 2) / 100;
            by[r.month] = { gap, ratio: ratios[i], z: s ? (ratios[i] - m) / s : null, rz, cum, status: rel <= tol ? 'ok' : rel <= 3 * tol ? 'warn' : 'bad', outlier: rz != null && Math.abs(rz) > 2.5 };
        });
        /* months with no daily revenue: compare the claim with the closing-ledger figure of the same attribute; shown per row, never mixed into the statistics */
        const byL = {};
        rows.forEach(r => {
            if (r.current || r.hasDaily) return; const lr = val(r, 'ledgerRev'), cl = val(r, 'claimed'); if (!(lr > 0) || cl == null) return;
            const gap = r2(lr - cl), rel = Math.abs(gap) / lr, tol = (tolPct || 2) / 100;
            byL[r.month] = { gap, ratio: cl / lr, status: rel <= tol ? 'ok' : rel <= 3 * tol ? 'warn' : 'bad' };
        });
        const revS = rows.map(r => (r.current ? null : (val(r, 'revenue') > 0 ? val(r, 'revenue') : null))), clmS = rows.map(r => (r.current ? null : val(r, 'claimed')));
        const lags = lagScan(revS, clmS, 3), gaps = pts.map(r => by[r.month].gap), sumRev = pts.reduce((a, r) => a + val(r, 'revenue'), 0);
        return { pts, by, byL, val, lags, best: bestLag(lags), stats: { n: pts.length, mean: m, median: med, sd: s, cv: m ? s / m : null, mad, r: STAT.pearson(pts.map(r => val(r, 'revenue')), pts.map(r => val(r, 'claimed'))),
            bias: sumRev ? gaps.reduce((a, b) => a + b, 0) / sumRev : null, mape: pts.length ? STAT.mean(pts.map(r => Math.abs(by[r.month].gap) / val(r, 'revenue'))) : null, slope: STAT.slope(gaps), cum, outliers: pts.filter(r => by[r.month].outlier).length } };
    }
    /** state fund, day by day: daily SF revenue vs service-date ledger */
    function sfDailySeries(D, from, to) {
        const led = {}; (D.sfDaily || []).forEach(r => { const d = dayOf(r.service_date); led[d] = (led[d] || 0) + num(r.value); });
        const days = []; for (let d = from; d <= to; d = addDay(d, 1)) days.push(d);
        return days.map(d => ({ day: d, rev: (D.revenueByDay && D.revenueByDay[d] && D.revenueByDay[d].SF != null) ? r2(D.revenueByDay[d].SF - (D.revenueByDay[d].SF_waiting || 0)) : null, led: r2(led[d] || 0), dow: new Date(d + 'T12:00:00Z').getUTCDay() }));
    }
    /** revenue on day t against service on day t-k (revenue posted k days AFTER the service) */
    function dailyLag(series, maxLag) {
        const out = [];
        for (let k = 0; k <= maxLag; k++) { const x = [], y = []; for (let t = k; t < series.length; t++) if (series[t].rev != null && series[t].rev > 0) { x.push(series[t].rev); y.push(series[t - k].led); } out.push({ lag: k, n: x.length, r: STAT.pearson(x, y) }); }
        return out;
    }
    /** the dashboard (new site) against the service-date ledger of the same period */
    function sfDashboardCheck(D) {
        const last = (D.snaps || []).reduce((m, x) => (!m || x.snapshot_date > m ? x.snapshot_date : m), ''), snap = last ? snapAt(D, last) : null; if (!snap || !(D.sfDaily || []).length) return null;
        const t = smcTotals(snap), ns = (D.settings && D.settings.new_site_start) || '2026-01-15', to = snap.date_to || snap.snapshot_date; let a = 0, b = 0;
        D.sfDaily.forEach(r => { const d = dayOf(r.service_date); if (d >= ns) { b += num(r.value); if (d <= to) a += num(r.value); } });
        return { snap, dash: t.total, ledgerTo: r2(a), ledgerAll: r2(b), diff: r2(a - t.total), pct: t.total ? (a - t.total) / t.total : null, from: ns, to };
    }

    /* ── chunk views over the service-month rows ─────────────────────────────────────────────────────────── */
    /** tiny per-dataset cache (cleared whenever D._memo is reset: after a reload or a save) */
    function memo(D, key, fn) { const M = D._memo || (D._memo = {}); return Object.prototype.hasOwnProperty.call(M, key) ? M[key] : (M[key] = fn()); }
    /** rows of serviceMonthly() seen through one chunk ('regular' | 'waiting' | 'bmt'; 'all' = unchanged). A payer without that chunk shows 0 revenue / 0 claimed, so «ALL payers» still adds up. */
    function projectRows(rows, sub) {
        if (!sub || sub === 'all') return rows;
        const out = rows.map(r => {
            const o = { ...r };
            GROUPS.forEach(g => {
                const P = r[g], ok = CHUNKS[g].includes(sub);
                o[g] = { ...P,
                    revenue: P.revenue == null ? null : (ok ? num(P.revenueChunks && P.revenueChunks[sub]) : 0),
                    ledgerRev: P.ledgerRev == null ? null : (ok ? num(P.ledgerChunks && P.ledgerChunks[sub]) : 0),
                    legacy: P.ledgerChunks ? (ok ? P.ledgerChunks[sub] : 0) : P.legacy,
                    claimed: ok ? (P.claimedChunks ? P.claimedChunks[sub] : null) : 0 };
            });
            return o;
        });
        out.dq = rows.dq; return out;
    }
    /** month series of one payer + chunk: rev (daily revenue) · led (typed/closing stand-in when no daily revenue) · claimed · gap = (rev ?? led) − claimed */
    function chunkSeries(rows, g, sub) {
        return projectRows(rows, sub).map(r => {
            const P = r[g], base = P.revenue != null ? P.revenue : P.ledgerRev, claimed = P.claimed;
            return { month: r.month, current: r.current, hasDaily: r.hasDaily, rev: P.revenue, led: P.ledgerRev, claimed, gap: (base != null && claimed != null) ? r2(base - claimed) : null };
        });
    }

    /* ── pasting monthly figures from Excel ──────────────────────────────────────────────────────────────── */
    const latinDigits = s => String(s).replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/[۰-۹]/g, d => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d));
    /** 2025-07 · 2025-07-15 · 07/2025 · 15/07/2025 · Jul 2025 · يوليو 2025 · Excel serial · Date → 'YYYY-MM' ('' when it is not a month) */
    function parseMonthCell(v) {
        if (v == null || v === '') return '';
        if (v instanceof Date) { const s = toISODate(v); return s ? s.slice(0, 7) : ''; }
        if (typeof v === 'number') { const s = toISODate(v); return s ? s.slice(0, 7) : ''; }
        const s = latinDigits(String(v)).trim(), okM = x => x >= 1 && x <= 12;
        let m = /^(\d{4})[-\/.](\d{1,2})(?:[-\/.]\d{1,2})?$/.exec(s); if (m) return okM(+m[2]) ? `${m[1]}-${pad(+m[2])}` : '';
        m = /^(\d{1,2})[-\/.](\d{4})$/.exec(s); if (m) return okM(+m[1]) ? `${m[2]}-${pad(+m[1])}` : '';
        m = /^(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{4})$/.exec(s); if (m) return okM(+m[2]) ? `${m[3]}-${pad(+m[2])}` : '';
        if (/^\d{5}(\.\d+)?$/.test(s)) { const t = toISODate(Number(s.split('.')[0])); return t ? t.slice(0, 7) : ''; }
        const yr = /(20\d\d)/.exec(s), ms = monthsInLabel(s);
        return (yr && ms.length) ? `${yr[1]}-${pad(ms[0])}` : '';
    }
    /** pasted lines "month ⇥ v1 ⇥ v2 …" → { rows:[{month, vals:[number|null × ncols]}], bad:[lines or cells that were not understood] }. Empty / «-» cells = null (left as they are). */
    function parseMonthlyPaste(text, ncols) {
        const rows = [], bad = [], last = {};
        String(text == null ? '' : text).split(/\r?\n/).forEach(raw => {
            if (!raw.trim()) return;
            const cells = (/\t/.test(raw) ? raw.split('\t') : raw.split(';')).map(c => c.trim()), month = parseMonthCell(cells[0]);
            if (!month) { bad.push(raw.trim()); return; }
            const vals = [];
            for (let i = 1; i <= ncols; i++) {
                const c = cells[i]; if (c == null || c === '' || /^[-–—]+$/.test(c)) { vals.push(null); continue; }
                const t = latinDigits(c).replace(/[,\s\u066C\u00A0]/g, '').replace(/\u066B/g, '.');
                if (/^-?\d+(\.\d+)?$/.test(t)) vals.push(r2(Number(t))); else { vals.push(null); bad.push(`${month}: «${c}»`); }
            }
            if (last[month] != null) rows[last[month]] = { month, vals }; else { last[month] = rows.length; rows.push({ month, vals }); }
        });
        return { rows, bad };
    }

    /* ── waiting-list claims REGISTER (table audit_waiting_claims) ─────────────────────────────────────────
     *  One row per CASE (case_id) = one patient service of the waiting-list pathway, with the claim line it was put in (if any).
     *  Uploading the detail workbook again UPSERTS by case_id: new cases are added, changed ones (value / status / month) updated,
     *  unchanged ones left alone — nothing is ever deleted.  The register feeds «claimed · waiting list» per claim month, and is matched
     *  patient-by-patient against the direct revenue entries of department 9 (العمليات). */
    const WL_COLS = { case_id: /^case_id$/i, nid: /^national_id$/i, name: /^patient_name$/i, decree: /^decree_no$/i, account: /^account$/i, operation: /^operation$/i, sector: /^sector$/i, hospital: /^hospital$/i, sdate: /^service_date$/i, cmonth: /^claim_month$/i, cdate: /^claim_date$/i, cid: /^claim_id$/i, cdesc: /^claim_description$/i, cstatus: /^claim_status$/i, cvalue: /^claim_value$/i, casest: /^case_status$/i, final: /^final_status$/i, bucket: /^status_bucket$/i, ever: /^ever_refused_or_returned$/i, reason: /^refusal_reason$/i, lines: /^n_claim_lines$/i, flags: /^flags$/i };
    /** fields whose change makes an existing case «changed» (flags are recomputed daily by the source, so they are stored but never trigger an update alone) */
    const WL_TRACKED = ['claim_value', 'claim_month', 'claim_status', 'case_status', 'final_status', 'status_bucket', 'claim_id', 'patient_name', 'national_id', 'service_date', 'ever_refused', 'grp', 'refusal_reason'];
    const WL_DB_FIELDS = ['case_id', 'national_id', 'patient_name', 'decree_no', 'account', 'operation', 'sector', 'grp', 'hospital', 'service_date', 'claim_month', 'claim_date', 'claim_id', 'claim_description', 'claim_status', 'claim_value', 'case_status', 'final_status', 'status_bucket', 'ever_refused', 'refusal_reason', 'n_claim_lines', 'flags'];
    const arNorm = s => latinDigits(String(s == null ? '' : s)).replace(/[\u064B-\u065F\u0670\u0640]/g, '').replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/ؤ/g, 'و').replace(/ئ/g, 'ي').replace(/\s+/g, ' ').trim().toLowerCase();
    /** sector text of the detail file → audit group */
    function wlGroupOf(sector) { const s = arNorm(sector); return /نفقه/.test(s) ? 'SF' : /تامين\s*(ال)?صح|health|hio/.test(s) ? 'HIO' : ''; }
    const digitsOf = v => latinDigits(String(v == null ? '' : v)).replace(/\D/g, '');
    /** canonical text of a register field (comparison + display) */
    function wlNorm(f, v) {
        if (v == null || v === '') return '';
        if (f === 'claim_value') return String(r2(v));
        if (f === 'claim_month') return ym(v);
        if (f === 'service_date' || f === 'claim_date') return dayOf(v);
        if (f === 'ever_refused') return (v === true || v === 'true' || v === 'Yes' || v === 'yes') ? 'نعم' : 'لا';
        if (f === 'national_id' || f === 'decree_no') return digitsOf(v);
        return String(v).replace(/\s+/g, ' ').trim();
    }
    /** rows of the detail workbook (sheets = [{name, rows:[[cell…]]}]) → { rows (DB shape), bad:[messages], dupes, fileMonths } */
    function parseWaitingSheets(sheets) {
        const out = new Map(), bad = []; let dupes = 0, seenHeader = false;
        for (const sh of sheets || []) {
            const H = findHeader(sh.rows || [], WL_COLS, ['case_id', 'sector', 'sdate', 'name']);
            if (!H) continue; seenHeader = true;
            sh.rows.slice(H.at + 1).forEach((r, i) => {
                if (!r || !r.some(c => c != null && c !== '')) return;
                const at = `${sh.name} · صف ${H.at + i + 2}`, g = k => (H.col[k] == null ? null : r[H.col[k]]);
                const cid = digitsOf(g('case_id')); if (!cid) return bad.push(`${at}: بلا case_id`);
                const grp = wlGroupOf(g('sector')); if (!grp) return bad.push(`${at}: جهة غير معروفة «${String(g('sector') || '').trim()}» (case ${cid})`);
                const sd = toISODate(g('sdate')); if (!sd) return bad.push(`${at}: تاريخ خدمة غير مفهوم (case ${cid})`);
                const cvRaw = g('cvalue'), cv = (cvRaw == null || cvRaw === '' || !Number.isFinite(parseFloat(String(cvRaw).replace(/,/g, '')))) ? null : r2(cvRaw);
                let cm = toISODate(g('cmonth')); if (cv != null && !cm) cm = toISODate(g('cdate'));
                if (cv != null && !cm) return bad.push(`${at}: مطالبة بقيمة وبلا شهر مطالبة (case ${cid})`);
                const t = k => { const v = g(k); return v == null || v === '' ? null : String(v).replace(/\s+/g, ' ').trim(); };
                const ever = /^(yes|true|1|نعم)$/i.test(String(g('ever') == null ? '' : g('ever')).trim());
                const nl = g('lines');
                const row = { case_id: Number(cid), national_id: digitsOf(g('nid')) || null, patient_name: t('name'), decree_no: digitsOf(g('decree')) || null, account: t('account'), operation: t('operation'), sector: t('sector'), grp, hospital: t('hospital'), service_date: sd, claim_month: cv != null ? mStart(cm) : null, claim_date: toISODate(g('cdate')) || null, claim_id: digitsOf(g('cid')) || null, claim_description: t('cdesc'), claim_status: cv != null ? t('cstatus') : null, claim_value: cv, case_status: t('casest'), final_status: t('final'), status_bucket: t('bucket'), ever_refused: ever, refusal_reason: t('reason'), n_claim_lines: nl == null || nl === '' ? (cv != null ? 1 : 0) : Math.round(num(nl)), flags: t('flags') };
                if (out.has(row.case_id)) dupes++; out.set(row.case_id, row);
            });
        }
        const rows = [...out.values()];
        return { rows, bad, dupes, noHeader: !seenHeader, months: [...new Set(rows.filter(r => r.claim_month).map(r => ym(r.claim_month)))].sort() };
    }
    /** new file rows vs the saved register → { fresh, changed:[{row, before, fields}], same, regress:[…] } (matched by case_id) */
    function wlDiff(existing, rows) {
        const ex = new Map((existing || []).map(r => [Number(r.case_id), r])), fresh = [], changed = [], regress = []; let same = 0;
        (rows || []).forEach(row => {
            const b = ex.get(row.case_id); if (!b) { fresh.push(row); return; }
            const fields = WL_TRACKED.filter(f => wlNorm(f, b[f]) !== wlNorm(f, row[f]));
            if (!fields.length) { same++; return; }
            changed.push({ row, before: b, fields });
            if (b.claim_value != null && (row.claim_value == null || row.claim_value < b.claim_value - 0.5)) regress.push({ row, before: b });
        });
        return { fresh, changed, same, regress };
    }
    /** register → { 'YYYY-MM': { SF:{n,value}, HIO:{n,value} } } of CLAIMED cases by claim month */
    function wlIndex(rows) {
        const o = {};
        (rows || []).forEach(r => {
            if (r.claim_value == null || !r.claim_month || (r.grp !== 'SF' && r.grp !== 'HIO')) return;
            const m = ym(r.claim_month), x = (o[m] || (o[m] = {}))[r.grp] || (o[m][r.grp] = { n: 0, value: 0 });
            x.n++; x.value = r2(x.value + num(r.claim_value));
        });
        return o;
    }
    /** before/after of the register per (claim month, payer) for the months a new file touches */
    function wlPreviewMonths(existing, diff) {
        const touched = new Set(), after = new Map((existing || []).map(r => [Number(r.case_id), r]));
        diff.fresh.forEach(r => { if (r.claim_month) touched.add(ym(r.claim_month)); after.set(r.case_id, r); });
        diff.changed.forEach(c => { if (c.row.claim_month) touched.add(ym(c.row.claim_month)); if (c.before.claim_month) touched.add(ym(c.before.claim_month)); after.set(c.row.case_id, c.row); });
        const B = wlIndex(existing), A = wlIndex([...after.values()]), z = { n: 0, value: 0 }, out = [];
        [...touched].sort().reverse().forEach(m => ['SF', 'HIO'].forEach(g => { const b = (B[m] && B[m][g]) || z, a = (A[m] && A[m][g]) || z; if (b.n || a.n) out.push({ m, g, b, a }); }));
        return out;
    }

    /* ── revenue side of the match: direct entries of department 9 under state fund / HIO, with the patient ── */
    function wlRevRows(raw) {
        const out = [];
        (raw || []).forEach(e => {
            if (Number(e.department_id) !== DEPT_WAITING) return;
            if (e.sub_department_id != null && Number(e.sub_department_id) !== Number(e.department_id)) return;   // cross-revenue twin
            const grp = groupOf(e.financial_category_id); if (grp !== 'SF' && grp !== 'HIO') return;
            const p = e.patients || {}, date = dayOf(e.revenue_date); if (!date) return;
            out.push({ id: e.id, grp, date, value: r2(e.total_value), nid: digitsOf(p.national_id), name: String(p.name || '').trim(), nname: arNorm(p.name), decree: digitsOf(e.decree_number) });
        });
        return out.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : (a.id > b.id ? 1 : -1));
    }
    const WL_BASIS_AR = { nid: 'الرقم القومي', decree: 'رقم القرار', name: 'الاسم' };
    const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
    /**
     * Patient-by-patient match of revenue entries ⇄ register cases.
     *   same payer + same patient (national id, else decree number, else exact normalised name) + service date within ±days of the revenue date;
     *   each entry and each case is used once (nearest date first, then nearest value). Three passes: claimed cases → cases not yet claimed → leftovers.
     * Result lists: pairs (revenue ⇄ claim) · unclaimedPairs (revenue ⇄ known case with no claim yet) · revOnly · claimOnly · outside (claims of services before revenue coverage) · unclaimed (cases with neither).
     */
    function matchWaiting(rev, wl, opt) {
        opt = opt || {}; const days = opt.days >= 0 ? opt.days : 14;
        const first = (rev || []).reduce((m, r) => (!m || r.date < m) ? r.date : m, ''), from = opt.from || first;
        const R = (rev || []).filter(r => !from || r.date >= from), used = new Set(), claimedC = [], openC = [], outside = [];
        (wl || []).forEach(c => {
            if (c.grp !== 'SF' && c.grp !== 'HIO') return;
            const sd = dayOf(c.service_date), isClaim = c.claim_value != null && !!c.claim_month;
            if (isClaim) { (from && sd < from ? outside : claimedC).push(c); } else if (!from || sd >= from) openC.push(c);
        });
        const keyOf = (t, o, isRev) => { const grp = o.grp; if (t === 'nid') { const v = isRev ? o.nid : digitsOf(o.national_id); return v.length === 14 ? `${grp}|${v}` : ''; } if (t === 'decree') { const v = isRev ? o.decree : digitsOf(o.decree_no); return v.length >= 5 ? `${grp}|${v}` : ''; } const v = isRev ? o.nname : arNorm(o.patient_name); return v.length >= 6 ? `${grp}|${v}` : ''; };
        const pass = (cases, withValue) => {
            const usedC = new Set(), pairs = [];
            for (const t of ['nid', 'decree', 'name']) {
                const ix = new Map(); cases.forEach(c => { if (usedC.has(c.case_id)) return; const k = keyOf(t, c, false); if (k) (ix.get(k) || ix.set(k, []).get(k)).push(c); });
                const cand = [];
                R.forEach(r => { if (used.has(r.id)) return; const k = keyOf(t, r, true); if (!k) return; (ix.get(k) || []).forEach(c => { const dd = daysBetween(r.date, dayOf(c.service_date)); if (Math.abs(dd) <= days) cand.push({ r, c, dd, vd: withValue ? Math.abs(r.value - num(c.claim_value)) : 0, t }); }); });
                cand.sort((a, b) => Math.abs(a.dd) - Math.abs(b.dd) || a.vd - b.vd || (a.r.id > b.r.id ? 1 : -1));
                cand.forEach(x => { if (used.has(x.r.id) || usedC.has(x.c.case_id)) return; used.add(x.r.id); usedC.add(x.c.case_id); pairs.push({ r: x.r, c: x.c, dd: x.dd, basis: x.t, diff: withValue ? r2(x.r.value - num(x.c.claim_value)) : null }); });
            }
            return { pairs, usedC };
        };
        const a = pass(claimedC, true), b = pass(openC, false);
        const revOnly = R.filter(r => !used.has(r.id)), claimOnly = claimedC.filter(c => !a.usedC.has(c.case_id)), unclaimed = openC.filter(c => !b.usedC.has(c.case_id));
        const res = { from, days, rev: R, pairs: a.pairs, unclaimedPairs: b.pairs, revOnly, claimOnly, outside, unclaimed };
        res.byRev = new Map(); a.pairs.forEach(p => res.byRev.set(p.r.id, { p, kind: 'pair' })); b.pairs.forEach(p => res.byRev.set(p.r.id, { p, kind: 'uncl' }));
        return res;
    }
    /** one display row per match element — used by every drill-down and the Excel export */
    function wlRows(res, kind, g, m) {
        const gOk = x => g === 'ALL' || !g || x === g, mOk = k => !m || m === 'all' || k === m;
        const base = (r, c, basis, dd) => ({ name: (r && r.name) || (c && c.patient_name) || '', nid: (r && r.nid) || (c && c.national_id) || '', sdate: c ? dayOf(c.service_date) : '', rdate: r ? r.date : '', rev: r ? r.value : null, claim: c && c.claim_value != null ? num(c.claim_value) : null, diff: r && c && c.claim_value != null ? r2(r.value - num(c.claim_value)) : null, cmonth: c && c.claim_month ? ym(c.claim_month) : '', status: c ? (c.status_bucket || c.claim_status || '') : '', note: dd ? `فرق ${Math.abs(dd)} يوم بين الخدمة والإيراد` : '', basis: basis ? WL_BASIS_AR[basis] : '', grp: (r && r.grp) || (c && c.grp), rm: r ? ym(r.date) : '', sm: c ? ym(c.service_date) : '' });
        const fromPair = p => base(p.r, p.c, p.basis, p.dd), out = [], push = (x, mk) => { if (gOk(x.grp) && mOk(x[mk])) out.push(x); };
        if (kind === 'rev') res.rev.forEach(r => { const h = res.byRev.get(r.id); let x; if (h && h.kind === 'pair') x = fromPair(h.p); else if (h) { x = fromPair(h.p); x.note = 'حالة معروفة لم تُطالَب بعد'; x.claim = null; x.diff = null; } else { x = base(r, null); x.note = 'لا مطالبة'; } push(x, 'rm'); });
        else if (kind === 'pair') res.pairs.forEach(p => push(fromPair(p), 'rm'));
        else if (kind === 'diff') res.pairs.filter(p => Math.abs(p.diff) > 0.5).forEach(p => push(fromPair(p), 'rm'));
        else if (kind === 'revonly') res.revOnly.forEach(r => push(base(r, null), 'rm'));
        else if (kind === 'revuncl') res.unclaimedPairs.forEach(p => { const x = fromPair(p); x.status = p.c.final_status || p.c.case_status || ''; x.claim = null; x.diff = null; push(x, 'rm'); });
        else if (kind === 'claim') { res.pairs.forEach(p => push(Object.assign(fromPair(p), {}), 'cmonth')); res.claimOnly.forEach(c => push(base(null, c), 'cmonth')); }
        else if (kind === 'claimonly') res.claimOnly.forEach(c => push(base(null, c), 'cmonth'));
        else if (kind === 'outside') res.outside.forEach(c => push(base(null, c), 'cmonth'));
        else if (kind === 'unclaimed') res.unclaimed.forEach(c => { const x = base(null, c); x.status = c.final_status || c.case_status || ''; push(x, 'sm'); });
        const key = x => (kind === 'diff' || kind === 'pair') ? -Math.abs(x.diff || 0) : 0;
        return out.sort((a, b) => key(a) - key(b) || (a.rdate || a.sdate) .localeCompare(b.rdate || b.sdate) || a.name.localeCompare(b.name));
    }
    /** monthly roll-up of a match result: rev[month][payer] by REVENUE month · clm[month][payer] by CLAIM month */
    function wlMonthly(res) {
        const rev = {}, clm = {}, slot = (t, m, g, init) => ((t[m] || (t[m] = {}))[g] || (t[m][g] = init()));
        const R = () => ({ value: 0, n: 0, pairN: 0, pairClaim: 0, diffN: 0, diff: 0, onlyValue: 0, onlyN: 0, unclValue: 0, unclN: 0 }), C = () => ({ value: 0, n: 0, onlyValue: 0, onlyN: 0 });
        res.rev.forEach(r => { const o = slot(rev, ym(r.date), r.grp, R); o.value = r2(o.value + r.value); o.n++; });
        res.pairs.forEach(p => { const o = slot(rev, ym(p.r.date), p.r.grp, R); o.pairN++; o.pairClaim = r2(o.pairClaim + num(p.c.claim_value)); if (Math.abs(p.diff) > 0.5) { o.diffN++; o.diff = r2(o.diff + p.diff); } const k = slot(clm, ym(p.c.claim_month), p.c.grp, C); k.value = r2(k.value + num(p.c.claim_value)); k.n++; });
        res.revOnly.forEach(r => { const o = slot(rev, ym(r.date), r.grp, R); o.onlyValue = r2(o.onlyValue + r.value); o.onlyN++; });
        res.unclaimedPairs.forEach(p => { const o = slot(rev, ym(p.r.date), p.r.grp, R); o.unclValue = r2(o.unclValue + p.r.value); o.unclN++; });
        res.claimOnly.forEach(c => { const k = slot(clm, ym(c.claim_month), c.grp, C); k.value = r2(k.value + num(c.claim_value)); k.n++; k.onlyValue = r2(k.onlyValue + num(c.claim_value)); k.onlyN++; });
        return { rev, clm };
    }
    /** register cases of the drill-downs: claimed in a month (opt.month) and/or one status bucket (opt.bucket) */
    function wlCases(D, g, opt) {
        opt = opt || {};
        return (D.wl || []).filter(r => (g === 'ALL' || !g || r.grp === g) && (!opt.month || (r.claim_value != null && r.claim_month && ym(r.claim_month) === opt.month)) && (!opt.bucket || String(r.status_bucket || '') === opt.bucket))
            .slice().sort((a, b) => dayOf(a.service_date).localeCompare(dayOf(b.service_date)) || String(a.patient_name || '').localeCompare(String(b.patient_name || '')));
    }
    /** register total of one claim month + payer next to what was typed by hand (typed «claimed» first, else the typed legacy figure) */
    function wlVsTyped(D, m, g) {
        const x = D.wlIdx && D.wlIdx[m] && D.wlIdx[m][g], mv = D.mv || {};
        const tc = mv.claimed && mv.claimed[m] && mv.claimed[m][g] && mv.claimed[m][g].waiting, tl = mv.legacy && mv.legacy[m] && mv.legacy[m][g] && mv.legacy[m][g].waiting;
        const typed = tc ? tc.amount : tl ? tl.amount : null, reg = x ? x.value : null;
        return { reg, n: x ? x.n : 0, typed, typedKind: tc ? 'claimed' : tl ? 'legacy' : '', diff: reg != null && typed != null ? r2(reg - typed) : null };
    }

    const core = {
        num, r2, dayOf, localToday, ym, addM, mStart, mEnd, monthsBetween, toISODate, grossOf, GROUPS, GROUP_AR,
        SMC_STAGES, parseSmcDashboardHtml, parseSmcSumPage, parseSmcHar, buildSnapshot, smcTotals, smcCollectorSource,
        parsePastedLines, parseUhiaSheets, parseHioCombined, batchCounts, batchTotal, batchChecks,
        groupOf, bucketClass, bucketGroup, ledgerBreakdown, LEDGER_GROUPS, aggregateRevenue, addLegacy, dayCounts, sumRevenue, serviceMonthly, payerAnalysis, sfDailySeries, dailyLag, sfDashboardCheck, lagScan, STAT, snapAt, snapsAt, smcDelta, manualAt, pendingSF, appUnclaimedAt, appClaimedBetween, ledgerClaimed, letterClaimed, evalAt, monthlyRows,
        DEPT_WAITING, DEPT_BMT, CHUNKS, CHUNK_AR, MV_ALLOWED, chunkOf, subFold, foldChunks, revenueDetail, mvIndex, manualClaimedExtra, memo, projectRows, chunkSeries, parseMonthCell, parseMonthlyPaste,
        WL_TRACKED, WL_DB_FIELDS, arNorm, wlGroupOf, wlNorm, parseWaitingSheets, wlDiff, wlIndex, wlPreviewMonths, wlRevRows, matchWaiting, wlRows, wlMonthly, wlCases, wlVsTyped,
    };
    

    /* ═════════════════════════════════════════════════════════════════════════
     *  DATA LAYER
     * ═════════════════════════════════════════════════════════════════════════ */
    const hdrs = () => (window.getHeaders ? window.getHeaders() : {});
    const DEFAULTS = { window_start: '2025-06-01', hi_app_cutoff: '', closed_through: '', other_share_pct: '', tolerance_pct: 2, min_revenue_days: 15, new_site_start: '2026-01-15', opening: { SF: 0, HIO: 0, UHIA: 0 }, accepted: null, ignore_closing_ledger: false };
    const isMissingTable = e => { const t = JSON.stringify(e && e.response && e.response.data || '') + String(e && e.message || ''); return (e && e.response && e.response.status === 404) || /PGRST205|42P01|Could not find the table|does not exist/i.test(t); };

    async function getAll(path, { pageSize = 1000, conc = 4 } = {}) {
        const sep = path.includes('?') ? '&' : '?', url = o => `${SUPABASE_URL}/rest/v1/${path}${sep}limit=${pageSize}&offset=${o}`;
        const first = await axios.get(url(0), { headers: { ...hdrs(), Prefer: 'count=exact' } });
        let rows = first.data || [];
        if (rows.length < pageSize) return rows;
        const cr = first.headers && (first.headers['content-range'] || first.headers['Content-Range']), total = cr ? Number(String(cr).split('/')[1]) : NaN;
        if (Number.isFinite(total)) {
            const offs = []; for (let o = pageSize; o < total; o += pageSize) offs.push(o);
            for (let i = 0; i < offs.length; i += conc) (await Promise.all(offs.slice(i, i + conc).map(o => axios.get(url(o), { headers: hdrs() })))).forEach(r => { rows = rows.concat(r.data || []); });
            return rows;
        }
        for (let o = pageSize; o < 1000000; o += pageSize) { const r = await axios.get(url(o), { headers: hdrs() }); rows = rows.concat(r.data || []); if ((r.data || []).length < pageSize) break; }
        return rows;
    }
    const write = (method, path, body, prefer) => axios({ method, url: `${SUPABASE_URL}/rest/v1/${path}`, data: body, headers: { ...hdrs(), 'Content-Type': 'application/json', ...(prefer ? { Prefer: prefer } : {}) } });

    const mergeSettings = raw => ({ ...DEFAULTS, ...raw, opening: { ...DEFAULTS.opening, ...(raw.opening || {}) } });
    /** first month the app produced HIO claims = where cover letters stop being the evidence (unless the user set it) */
    const withCutoff = (settings, claims) => (!settings.hi_app_cutoff && claims.length) ? { ...settings, hi_app_cutoff: claims.map(c => ym(c.generated_at)).sort()[0] } : settings;
    function joinBatchLines(batches, lines) {
        const sums = {}; lines.forEach(l => { const o = sums[l.batch_id] || (sums[l.batch_id] = { t: 0, n: 0, lump: 0 }); o.t += num(l.amount); o.n++; if (l.flag) o.lump++; });
        return batches.map(b => ({ ...b, lines_total: r2((sums[b.id] || {}).t || 0), lines_count: (sums[b.id] || {}).n || 0, lump_count: (sums[b.id] || {}).lump || 0 }));
    }
    /** after a save: re-read only the audit_* tables (revenue/purchases are big and unchanged) */
    async function refreshAudit() {
        const D = state.D, errs = {};
        const g = (n, p) => getAll(p).catch(e => { errs[n] = e; return null; });
        const [st, sn, ba, li, bl, mvr, wlr] = await Promise.all([g('audit_settings', 'audit_settings?select=key,value&key=eq.main'), g('audit_smc_snapshots', 'audit_smc_snapshots?select=*&order=snapshot_date.asc'), g('audit_claim_batches', 'audit_claim_batches?select=*&order=claim_month.asc,id.asc'), g('audit_claim_lines', 'audit_claim_lines?select=batch_id,amount,flag&order=id.asc'), g('audit_manual_balances', 'audit_manual_balances?select=*&order=as_of.asc'), g('mv', 'audit_monthly_values?select=*&order=period_month.asc'), g('wl', 'audit_waiting_claims?select=*&order=service_date.asc,case_id.asc')]);
        if (st) { D.rawSettings = (st[0] && st[0].value) || {}; D.settings = withCutoff(mergeSettings(D.rawSettings), D.claims); }
        if (sn) D.snaps = sn; if (bl) D.balances = bl; if (ba && li) D.batches = joinBatchLines(ba, li);
        if (mvr) { D.mvRows = mvr; D.mv = mvIndex(mvr); delete D.errors.mv; }
        if (wlr) { D.wl = wlr; D.wlIdx = wlIndex(wlr); delete D.errors.wl; }
        Object.assign(D.errors, errs); D._memo = {}; cacheClear();
    }
    /* ── light-weight loading ──────────────────────────────────────────────────────────────────────────────
     *  1. revenue_entries and purchases are NOT downloaded row by row any more: the database sums them (RPCs of migration v5)
     *     and only a few thousand grouped rows travel. If the RPCs are not installed yet the old row-by-row path is used.
     *  2. the whole source bundle is cached in localStorage for 20 minutes (same day only): re-opening the module or reloading the page
     *     costs no request at all. «Refresh all sources» (or saving something) bypasses / clears the cache. */
    const CACHE_KEY = 'claimsAudit.cache.v4', CACHE_TTL = 20 * 60 * 1000;
    const cacheClear = () => { try { localStorage.removeItem(CACHE_KEY); } catch (_) { } };
    function cacheRead() { try { const c = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null'); if (c && c.today === localToday() && Date.now() - c.at < CACHE_TTL) return c; } catch (_) { } return null; }
    function cacheWrite(raw, R) { try { localStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), today: localToday(), raw, R })); } catch (_) { cacheClear(); } }
    const rpc = (fn, args) => axios.post(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, args, { headers: { ...hdrs(), 'Content-Type': 'application/json' } }).then(r => r.data);
    /** loads every source in parallel; a failing source is reported in D.errors and does not stop the others */
    async function loadAll(onProgress, { force = false } = {}) {
        const today = localToday(), D = { errors: {}, loadedAt: Date.now(), today, fallbacks: [] };
        const hit = force ? null : cacheRead();
        let raw = {}, R = {};
        if (hit) { raw = hit.raw || {}; R = hit.R || {}; D.loadedAt = hit.at; D.fromCache = true; }
        else {
            try { const r = await getAll('audit_settings?select=key,value&key=eq.main'); raw = (r[0] && r[0].value) || {}; } catch (e) { D.errors.audit_settings = e; }
            const from = mergeSettings(raw).window_start;
            const heavyEntries = () => getAll(`revenue_entries?select=total_value,revenue_date,department_id,sub_department_id,financial_category_id&revenue_date=gte.${from}&revenue_date=lte.${today}&order=id.asc`);
            const heavyPurchases = () => getAll(`purchases?select=id,quantity,unit_price,service_date,claim_id,is_refunded&service_date=gte.${from}&order=id.asc`);
            const jobs = {
                periods: () => getAll('monthly_revenue_periods?select=id,period_month,status,data_source,billed_total,actual_revenue_total,audit_recovered_amount&order=period_month.asc'),
                entries: () => rpc('audit_revenue_daily', { p_from: from, p_to: today }).then(rows => rows.map(r => ({ ...r, sub_department_id: r.department_id }))).catch(() => { D.fallbacks.push('revenue_entries'); return heavyEntries(); }),
                snaps: () => getAll('audit_smc_snapshots?select=*&order=snapshot_date.asc'),
                batches: () => getAll('audit_claim_batches?select=*&order=claim_month.asc,id.asc'),
                lines: () => getAll('audit_claim_lines?select=batch_id,amount,flag&order=id.asc'),
                balances: () => getAll('audit_manual_balances?select=*&order=as_of.asc'),
                purchases: () => rpc('audit_app_purchases_agg', { p_from: from }).then(rows => rows.map(r => ({ service_date: r.service_date, claim_id: r.claim_id, is_refunded: r.is_refunded, quantity: 1, unit_price: r.gross, n: r.n }))).catch(() => { D.fallbacks.push('purchases'); return heavyPurchases(); }),
                breakdown: () => getAll('monthly_revenue_claimed_breakdown?select=period_month,bucket_name,claimed_amount&order=period_month.asc'),
                sfdaily: () => getAll('audit_sf_service_daily?select=service_date,cat,value,value_main,pieces,receipts,patients&order=service_date.asc'),
                sfmeta: () => getAll('audit_settings?select=key,value&key=eq.sf_ledger'),
                claims: () => getAll('financial_claims?select=id,claim_number,generated_at,status,total_value,net_total&order=id.asc'),
                pending: () => getAll('pending_decree_orders?select=id,decree_number,status,created_at,completed_at,dispensing_date,items:pending_decree_items(total_value,dispensing_date)&order=id.asc'),
                mv: () => getAll('audit_monthly_values?select=*&order=period_month.asc'),
                wl: () => getAll('audit_waiting_claims?select=*&order=service_date.asc,case_id.asc'),
                wlrev: () => getAll(`revenue_entries?select=id,revenue_date,total_value,department_id,sub_department_id,financial_category_id,decree_number,patients(name,national_id)&department_id=eq.${DEPT_WAITING}&financial_category_id=in.(1,4)&revenue_date=gte.${from}&revenue_date=lte.${today}&order=id.asc`),
                depts: () => getAll('departments?select=id,name_ar').catch(() => []),
                fcats: () => getAll('financial_categories?select=id,category_name').catch(() => []),
            };
            const names = Object.keys(jobs); let done = 0;
            const res = await Promise.allSettled(names.map(n => jobs[n]().then(v => { onProgress && onProgress(++done, names.length, n); return v; })));
            res.forEach((r, i) => { if (r.status === 'fulfilled') R[names[i]] = r.value; else { R[names[i]] = []; D.errors[names[i]] = r.reason; } });
            if (!Object.keys(D.errors).length) cacheWrite(raw, R);       // only a clean load is cached
        }
        const settings = mergeSettings(raw);
        D.sfDaily = R.sfdaily || []; D.sfMeta = (R.sfmeta && R.sfmeta[0] && R.sfmeta[0].value) || null; D.periods = R.periods; D.breakdown = R.breakdown; D.snaps = R.snaps; D.balances = R.balances; D.purchases = R.purchases; D.claims = R.claims;
        D.claimGen = {}; (R.claims || []).forEach(c => { D.claimGen[c.id] = c.generated_at; });
        D.settings = withCutoff(settings, R.claims); D.rawSettings = raw;
        D.mvRows = R.mv || []; D.mv = mvIndex(D.mvRows);
        D.wl = R.wl || []; D.wlIdx = wlIndex(D.wl); D.wlRev = R.wlrev || [];
        D.depts = {}; (R.depts || []).forEach(x => { D.depts[x.id] = x.name_ar; }); D.fcats = {}; (R.fcats || []).forEach(x => { D.fcats[x.id] = String(x.category_name || '').trim(); });
        D.revenueByDay = aggregateRevenue(R.entries); D.revDetail = revenueDetail(R.entries); D.entryCount = (R.entries || []).reduce((s, r) => s + (Number(r.n) || 1), 0);
        D.legacyMonths = addLegacy(D.revenueByDay, R.periods, settings.min_revenue_days, ym(today));
        D.batches = joinBatchLines(R.batches, R.lines);
        D.pendingItems = []; R.pending.forEach(o => (o.items || []).forEach(it => D.pendingItems.push({ total_value: it.total_value, dispensing_date: it.dispensing_date, order_dispensing_date: o.dispensing_date, created_at: o.created_at, order_status: o.status, completed_at: o.completed_at, decree: o.decree_number })));
        D.lastRevenueDate = Object.keys(D.revenueByDay).filter(d => Object.keys(D.revenueByDay[d]).some(k => k !== 'LEGACY')).sort().pop() || '';
        return D;
    }
    async function saveSettings(patch) {
        const S0 = window.ClaimsAudit.state.D;
        const value = { ...(S0.rawSettings || {}), ...patch };
        await write('post', 'audit_settings?on_conflict=key', [{ key: 'main', value, updated_at: new Date().toISOString() }], 'resolution=merge-duplicates,return=minimal');
    }
    async function saveSnapshot(s) {
        const row = { snapshot_date: s.snapshot_date, date_from: s.date_from || null, date_to: s.date_to || null, hospital_id: s.hospital_id || '', stages: s.stages, paid_count: s.paid_count, paid_value: s.paid_value, unpaid_count: s.unpaid_count, unpaid_value: s.unpaid_value, total_invoices: s.total_invoices, source: s.source, note: s.note || null };
        await write('post', 'audit_smc_snapshots?on_conflict=snapshot_date,hospital_id', [row], 'resolution=merge-duplicates,return=minimal');
    }
    /** one batch + its patient lines; replace=true wipes the old lines of the same (payer,label) first */
    async function saveBatch(b, lines, { replace = false } = {}) {
        const row = { payer: b.payer, label: b.label, claim_month: b.claim_month, status: b.status || 'delivered', delivered_on: b.delivered_on || null, service_from: b.service_from || null, service_to: b.service_to || null, declared_total: b.declared_total === '' || b.declared_total == null ? null : num(b.declared_total), source: b.source || 'cover_letter', note: b.note || null };
        const exist = (await axios.get(`${SUPABASE_URL}/rest/v1/audit_claim_batches?select=id&payer=eq.${row.payer}&label=eq.${encodeURIComponent(row.label)}`, { headers: hdrs() })).data[0];
        if (exist && !replace) throw new Error(`الدفعة «${row.label}» موجودة بالفعل — فعّل «استبدال»`);
        let id;
        if (exist) { id = exist.id; await write('patch', `audit_claim_batches?id=eq.${id}`, row, 'return=minimal'); await write('delete', `audit_claim_lines?batch_id=eq.${id}`, null); }
        else id = (await write('post', 'audit_claim_batches', [row], 'return=representation')).data[0].id;
        for (let i = 0; i < (lines || []).length; i += 500) await write('post', 'audit_claim_lines', lines.slice(i, i + 500).map(l => ({ batch_id: id, national_id: l.national_id || null, patient_name: l.patient_name || null, invoice_no: l.invoice_no || null, approval_no: l.approval_no || null, amount: l.amount, flag: l.flag || null, note: l.note || null })), 'return=minimal');
        return id;
    }

    /** typed monthly values: upserts + deletes (an emptied cell deletes its row). ups: {m:'YYYY-MM', kind, g, s, amount} · dels: {m, kind, g, s} */
    /** upsert register rows by case_id (new + changed only — the caller passes just those) */
    async function saveWaitingRows(rows) {
        const now = new Date().toISOString();
        for (let i = 0; i < rows.length; i += 200) await write('post', 'audit_waiting_claims?on_conflict=case_id', rows.slice(i, i + 200).map(r => { const o = {}; WL_DB_FIELDS.forEach(f => { o[f] = r[f] === undefined ? null : r[f]; }); o.updated_at = now; return o; }), 'resolution=merge-duplicates,return=minimal');
    }
    async function saveMonthlyValues(ups, dels) {
        const now = new Date().toISOString();
        for (let i = 0; i < ups.length; i += 200) await write('post', 'audit_monthly_values?on_conflict=period_month,kind,grp,sub', ups.slice(i, i + 200).map(u => ({ period_month: mStart(u.m), kind: u.kind, grp: u.g, sub: u.s, amount: u.amount, source: 'manual', updated_at: now })), 'resolution=merge-duplicates,return=minimal');
        for (let i = 0; i < dels.length; i += 6) await Promise.all(dels.slice(i, i + 6).map(d => write('delete', `audit_monthly_values?period_month=eq.${mStart(d.m)}&kind=eq.${d.kind}&grp=eq.${d.g}&sub=eq.${d.s}`)));
    }

    async function storedLines(payer) {
        const batches = joinBatchLines(await getAll(`audit_claim_batches?select=*&payer=eq.${payer}&order=id.asc`), []);
        const lines = [];
        for (let i = 0; i < batches.length; i += 40) lines.push(...await getAll(`audit_claim_lines?select=id,batch_id,national_id,patient_name,invoice_no,approval_no,amount,flag&batch_id=in.(${batches.slice(i, i + 40).map(b => b.id).join(',')})&order=id.asc`));
        return { batches: joinBatchLines(batches, lines), lines };
    }
    const mergeLine = r => ({ national_id: r.national_id || null, patient_name: r.patient_name || null, invoice_no: r.invoice_no || null, approval_no: r.approval_no || null, amount: r.amount, flag: r.flag || null, note: [r.branch, r.note].filter(Boolean).join(' — ').slice(0, 300) || null });
    /** adds only the new lines; re-reads the database first so running the same file twice adds nothing */
    async function saveMerge(payer, pv, cutoff) {
        const { batches, lines } = await storedLines(payer), res = { added: 0, updated: 0 };
        for (const p of planMerge(pv.rows, batches, lines)) {
            const ops = mergeOps(payer, p, batches, pv.opt, cutoff);
            for (const x of ops.patches) {
                const r = await write('patch', `audit_claim_lines?id=eq.${x.id}`, { amount: x.amount }, 'return=representation');
                if (!r.data || !r.data.length) throw new Error('لم يُسمح بتعديل السطر (صلاحيات audit_claim_lines)');
                res.updated++;
            }
            let id = ops.target && ops.target.id;
            if (ops.newBatch) id = (await write('post', 'audit_claim_batches', [{ ...ops.newBatch, note: `إضافة من ملف ${localToday()}` }], 'return=representation')).data[0].id;
            for (let i = 0; i < ops.rows.length; i += 500) await write('post', 'audit_claim_lines', ops.rows.slice(i, i + 500).map(r => ({ batch_id: id, ...mergeLine(r) })), 'return=minimal');
            res.added += ops.rows.length;
            for (const [bid, v] of Object.entries(ops.declared)) await write('patch', `audit_claim_batches?id=eq.${bid}`, { declared_total: v }, 'return=minimal');
        }
        return res;
    }

    /* ═════════════════════════════════════════════════════════════════════════
     *  UI
     * ═════════════════════════════════════════════════════════════════════════ */
    const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const fmt = n => n == null || Number.isNaN(n) ? '—' : Number(n).toLocaleString('en-US', { maximumFractionDigits: 0 });
    const fmtS = n => n == null ? '—' : (n > 0 ? '+' : '') + fmt(n);
    const dmy = s => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || '')); return m ? `${m[3]}/${m[2]}/${m[1]}` : (s || ''); };
    const monthAr = k => { const [y, m] = String(k).split('-'); return `${['', 'يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'][Number(m)] || m} ${y}`; };
    const toast = (m, t) => (window.showToast ? window.showToast(m, t || 'info') : console.log(m));
    const tone = (gap, base) => { if (gap == null) return 'mute'; const a = Math.abs(gap), tol = Math.max(5000, 0.02 * Math.abs(base || 0)); return a <= tol ? 'ok' : a <= 3 * tol ? 'warn' : 'bad'; };
    const state = { tab: 'recon', D: null, asOf: '', busy: false, loadMsg: '', letters: { payer: 'HIO', uhiaPreview: null, form: false }, smc: { draft: null }, linesModal: null, svc: { payer: 'SF', month: '', chunk: 'all' }, open: new Set(), ch: { payer: 'SF', sub: 'cmp', allMonths: false }, wl: { sub: 'match', payer: 'ALL', days: 14, cov: '', preview: null } };

    const CSS = `
    .cau-tabs{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px}
    .cau-fresh{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:10px;margin-bottom:14px}
    .cau-fc{border:1px solid #e2e8f0;border-radius:12px;padding:10px 12px;background:#fff;font-size:12px}
    .cau-fc .t{font-weight:800;font-size:13px;margin-bottom:4px;display:flex;justify-content:space-between;gap:6px}
    .cau-fc .h{color:#64748b;margin-top:4px}
    .cau-gap{font-weight:800}.cau-gap.ok{color:#166534}.cau-gap.warn{color:#b45309}.cau-gap.bad{color:#b91c1c}.cau-gap.mute{color:#94a3b8}
    .cau-sub{font-size:11px;color:#94a3b8;font-weight:400;display:block;margin-top:2px}
    .cau-total td{font-weight:800;background:#f8fafc}.cau-sec td{background:#eef2ff;color:#3730a3;font-weight:800;font-size:12px}
    .cau-ind{padding-right:22px!important;color:#334155}
    .cau-grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:10px}
    .cau-pre{direction:ltr;text-align:left;font-family:ui-monospace,Menlo,Consolas,monospace;font-size:11px;background:#0f172a;color:#e2e8f0;border-radius:10px;padding:10px;max-height:120px;overflow:auto;word-break:break-all}
    textarea.hiu-in{min-height:90px;font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12px}
    .cau-n{cursor:pointer;border-bottom:1px dashed #94a3b8;border-radius:4px;padding:0 2px;transition:background .12s}
    .cau-n:hover{background:#eef2ff;border-bottom-color:#6366f1}
    .cau-n.on{background:#e0e7ff;color:#3730a3;border-bottom:1px solid #6366f1}
    .cau-bd{display:block;margin:6px 0 4px;padding:8px 10px;background:#f8fafc;border:1px solid #c7d2fe;border-right:3px solid #6366f1;border-radius:10px;font-size:12px;font-weight:400;color:#334155;text-align:right;white-space:normal;min-width:260px;max-width:560px;line-height:1.55;box-shadow:0 2px 8px rgba(15,23,42,.06);animation:cauIn .14s ease-out}
    @keyframes cauIn{from{opacity:0;transform:translateY(-3px)}to{opacity:1;transform:none}}
    .cau-bd-h{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;color:#3730a3;font-size:12px}
    .cau-x{border:0;background:#e2e8f0;border-radius:6px;cursor:pointer;width:22px;height:22px;line-height:22px;font-size:11px;color:#475569;flex:none}.cau-x:hover{background:#fecaca;color:#991b1b}
    .cau-bt{width:100%;border-collapse:collapse}
    .cau-bt td{padding:3px 4px;border-bottom:1px dashed #e2e8f0;vertical-align:top}
    .cau-bt tr.t td{font-weight:800;border-top:1px solid #94a3b8;background:#eef2ff}
    .cau-bt tr.c td{color:#475569;background:#f1f5f9}
    .cau-bn{margin-top:6px;color:#64748b;line-height:1.7;font-size:11.5px}
    .cau-bd .cau-sub{font-size:10.5px}
    .cau-mini{font-size:11px;color:#64748b;margin-top:2px;line-height:1.7}
    .cau-dot{display:inline-block;width:9px;height:9px;border-radius:50%;margin-inline-end:6px;vertical-align:middle;background:#94a3b8}
    .cau-dot.regular{background:#3b82f6}.cau-dot.waiting{background:#f59e0b}.cau-dot.bmt{background:#8b5cf6}.cau-dot.all{background:#0f172a}
    .cau-chunk td{font-size:12px;color:#475569}
    .cau-k-regular{border-top:3px solid #3b82f6}.cau-k-waiting{border-top:3px solid #f59e0b}.cau-k-bmt{border-top:3px solid #8b5cf6}.cau-k-all{border-top:3px solid #0f172a}
    .cau-th-regular{box-shadow:inset 0 -3px 0 #3b82f6}.cau-th-waiting{box-shadow:inset 0 -3px 0 #f59e0b}.cau-th-bmt{box-shadow:inset 0 -3px 0 #8b5cf6}.cau-th-all{box-shadow:inset 0 -3px 0 #0f172a}
    .cau-trio{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:4px 8px;font-size:12px;min-width:250px}
    .cau-trio>div{display:flex;flex-direction:column}.cau-trio i{font-style:normal;font-size:10px;color:#94a3b8}.cau-trio .cau-bd{grid-column:1/-1}
    .cau-grid-wrap{overflow-x:auto;max-height:70vh;border:1px solid #e2e8f0;border-radius:12px}
    .cau-grid-wrap thead th{position:sticky;top:0;z-index:2;background:#f8fafc}
    .cau-inp{width:118px;min-width:96px;text-align:left;direction:ltr;padding:5px 7px!important}
    .cau-inp.dirty{background:#fef9c3!important;border-color:#f59e0b!important}
    .cau-chips{display:flex;gap:6px;flex-wrap:wrap;align-items:center}
    .cau-chips .lbl{font-size:11px;color:#64748b;margin-inline-end:2px}
    .cau-legend{display:flex;gap:14px;flex-wrap:wrap;font-size:12px;color:#475569;margin:2px 0 10px}
    .cau-wide{overflow-x:auto;max-width:100%}
    .cau-bd:has(.cau-wide){max-width:min(1040px,92vw)}
    .cau-bt th{padding:3px 6px;font-size:10.5px;color:#64748b;text-align:right;border-bottom:1px solid #cbd5e1;white-space:nowrap;font-weight:700}
    .cau-bt td{padding:3px 6px}
    .cau-ident{margin:8px 0;padding:8px 12px;background:#f8fafc;border:1px dashed #cbd5e1;border-radius:10px;font-size:12.5px;line-height:2}`;
    function ensureCss() { try { if (window.HIUI && window.HIUI.ensureStyles) window.HIUI.ensureStyles(); } catch (_) { } if (document.getElementById('cauStyles')) return; const s = document.createElement('style'); s.id = 'cauStyles'; s.textContent = CSS; document.head.appendChild(s); }
    const root = () => document.getElementById('claimsAuditSection');
    const B = (text, t) => `<span class="hiu-badge ${t || 'mute'}">${esc(text)}</span>`;
    const notice = (msg, t) => `<div class="hiu-notice ${t || 'info'}">${msg}</div>`;

    function paint() {
        const el = root(); if (!el) return; const D = state.D;
        const tabs = [['recon', 'المطابقة'], ['svc', 'تحليل شهر الخدمة'], ['ch', 'التجزئة الشهرية'], ['wl', 'قوائم الانتظار (مريض بمريض)'], ['sf', 'نفقة الدولة (SMC)'], ['letters', 'خطابات المطالبات HIO / UHIA'], ['settings', 'الإعدادات والأرصدة']];
        el.innerHTML = `<div class="hiu-page">
            <div class="hiu-head"><div><div class="hiu-title">مطابقة المطالبات بالإيرادات</div><div class="hiu-sub">Claims ⇄ Revenue audit — الإيراد = المطالب به + غير المطالب به (+ جهات الكاش)</div></div>
              <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="hiu-btn hiu-btn-ghost" onclick="__ca.reload()" ${state.busy ? 'disabled' : ''}>↻ تحديث كل المصادر</button>${state.open.size ? `<button class="hiu-btn hiu-btn-ghost" onclick="__ca.drAll()">▴ إخفاء كل التفاصيل (${state.open.size})</button>` : ''}<button class="hiu-btn hiu-btn-ghost" onclick="__ca.exportXlsx()" ${D ? '' : 'disabled'}>⬇ Excel</button></div></div>
            ${state.busy ? `<div class="hiu-card"><div class="hiu-empty"><span class="hiu-spin"></span><div style="margin-top:8px">${esc(state.loadMsg || 'جاري التحميل...')}</div></div></div>` : D ? `
              ${migrationNotice(D)}${freshness(D)}
              <div class="cau-tabs">${tabs.map(([k, t]) => `<button class="hiu-chip ${state.tab === k ? 'active' : ''}" onclick="__ca.tab('${k}')">${t}</button>`).join('')}</div>
              ${state.tab === 'recon' ? viewRecon(D) : state.tab === 'svc' ? viewSvc(D) : state.tab === 'ch' ? viewChunks(D) : state.tab === 'wl' ? viewWl(D) : state.tab === 'sf' ? viewSF(D) : state.tab === 'letters' ? viewLetters(D) : viewSettings(D)}` : ''}
          </div>${state.linesModal ? linesModalHtml() : ''}`;
    }
    function migrationNotice(D) {
        const missing = ['audit_settings', 'audit_smc_snapshots', 'audit_claim_batches', 'audit_claim_lines', 'audit_manual_balances'].filter(t => D.errors[t] && isMissingTable(D.errors[t]));
        const other = Object.keys(D.errors).filter(k => !missing.includes(k) && !(k === 'mv' && isMissingTable(D.errors.mv)) && !(k === 'wl' && isMissingTable(D.errors.wl)));
        return (missing.length ? notice(`الجداول التالية غير موجودة: <b dir="ltr">${missing.join(', ')}</b> — شغّل ملف <b dir="ltr">claims-audit-migration.sql</b> مرة واحدة في Supabase.`, 'bad') : '')
            + (other.length ? notice('تعذّر تحميل: ' + other.map(k => `<b dir="ltr">${esc(k)}</b> (${esc((D.errors[k].response && D.errors[k].response.status) || D.errors[k].message || '')})`).join('، ') + ' — النتائج التي تعتمد عليها ناقصة.', 'warn') : '');
    }

    /* ───────── data freshness: what updates itself, what needs a human ───────── */
    function freshness(D) {
        const today = D.today, age = d => d ? Math.round((new Date(today) - new Date(d)) / 86400000) : null;
        const lastSnap = (D.snaps || []).map(s => s.snapshot_date).sort().pop(), lastClaim = (D.claims || []).map(c => dayOf(c.generated_at)).sort().pop();
        const lm = p => (D.batches || []).filter(b => b.payer === p).map(b => ym(b.claim_month)).sort().pop();
        const prevM = addM(ym(today), -1), pend = pendingSF(D.pendingItems, today);
        const card = (t, tn, big, hint, auto) => `<div class="cau-fc"><div class="t"><span>${t}</span>${B(tn[0], tn[1])}</div><div>${big}</div><div class="h">${auto ? '⚙ تلقائي — ' : '✋ يدوي — '}${hint}</div></div>`;
        const sAge = age(lastSnap), rAge = age(D.lastRevenueDate);
        return `<div class="cau-fresh">
          ${card('الإيرادات اليومية', rAge == null ? ['لا بيانات', 'bad'] : rAge <= 3 ? ['محدّث', 'ok'] : ['متأخر ' + rAge + ' يوم', 'warn'], `آخر قيد: ${dmy(D.lastRevenueDate) || '—'} · ${fmt(D.entryCount)} قيد`, 'من وحدة الإيرادات', true)}
          ${card('لقطة SMC (نفقة الدولة)', sAge == null ? ['لا توجد', 'bad'] : sAge <= 3 ? ['حديثة', 'ok'] : sAge <= 35 ? ['قديمة ' + sAge + ' يوم — تحقق من الـ Action', 'warn'] : ['قديمة ' + sAge + ' يوم', 'warn'], lastSnap ? `آخر لقطة: ${dmy(lastSnap)}` : '—', 'تُؤخذ تلقائياً كل يوم (GitHub Action: smc-dashboard-snapshot) — ويمكن رفع لقطة يدوياً من تبويب نفقة الدولة', sAge != null && sAge <= 3)}
          ${card('مطالبات HIO بالتطبيق', lastClaim ? ['نشطة', 'ok'] : ['لا توجد', 'warn'], lastClaim ? `آخر مطالبة: ${dmy(lastClaim)} · ${fmt((D.claims || []).length)} مطالبة` : '—', 'تتحدث من وحدة الصرف/المطالبات', true)}
          ${card('خطابات HIO (الأشهر السابقة)', !lm('HIO') ? ['لا توجد', 'warn'] : lm('HIO') >= prevM ? ['محدّثة', 'ok'] : ['ينقص ' + monthAr(addM(lm('HIO'), 1)), 'warn'], lm('HIO') ? `آخر شهر: ${monthAr(lm('HIO'))}` : '—', 'تُدخل يدوياً حتى بداية المطالبات بالتطبيق', false)}
          ${card('خطابات UHIA الشهرية', !lm('UHIA') ? ['لا توجد', 'bad'] : lm('UHIA') >= prevM ? ['محدّثة', 'ok'] : ['ينقص ' + monthAr(addM(lm('UHIA'), 1)), 'warn'], lm('UHIA') ? `آخر شهر: ${monthAr(lm('UHIA'))}` : '—', 'استورد ملف Excel شهرياً (تبويب الخطابات)', false)}
          ${card('قرارات معلقة (Enhanced)', ['مفتوحة', pend.count ? 'info' : 'mute'], `${fmt(pend.count)} بند · ${fmt(pend.value)} ج.م`, 'تُحسب من وحدة متابعة القرارات المغلقة', true)}</div>`;
    }

    /* ───────── TAB 1 — reconciliation ───────── */
    function viewRecon(D) {
        const S = D.settings, asOf = state.asOf || D.today, E = evalAt(D, asOf);
        const tr = (label, val, sub, cls, key) => `<tr class="${cls || ''}"><td class="${cls ? '' : 'cau-ind'}">${label}${sub ? `<span class="cau-sub">${sub}</span>` : ''}</td><td class="hiu-num" style="text-align:left">${val == null ? '<span class="cau-gap mute">لا يوجد مصدر</span>' : (key ? N(fmt(val), key) : fmt(val))}</td></tr>`;
        const sm = E.smc, P = E.parts;
        const trc = (g, c) => `<tr class="cau-chunk"><td class="cau-ind"><span class="cau-dot ${c}"></span>${CHUNK_AR[c]}</td><td class="hiu-num" style="text-align:left">${N(fmt(E.revenue.chunks[g][c]), 'cu|revc|' + g + '.' + c)}</td></tr>`;
        const explain = E.gap > 0 ? `إيراد مسجّل بقيمة <b>${fmt(E.gap)}</b> لا تقابله مطالبة ولا رصيد مفتوح: خدمات لم تُفوتر/تُسجَّل في مصدرها، أو مطالبات غير مدخلة في الوحدة.`
            : E.gap < 0 ? `المطالبات والأرصدة المفتوحة تزيد عن الإيراد بقيمة <b>${fmt(-E.gap)}</b>: مطالبات تخص خدمات قبل بداية الفترة، أو مكررة، أو إيراد غير مسجّل.` : 'لا فرق.';
        const closed = S.closed_through, acc = S.accepted;
        const startOpen = closed ? addM(closed, 1) : addM(ym(D.today), -5), endOpen = ym(D.today);
        const rows = monthlyRows(D, startOpen, endOpen);
        return `
        <div class="hiu-card"><div class="hiu-h">١) الماضي المغلق — مطابقة تراكمية (إجمالي)</div>
          <div class="hiu-toolbar" style="margin-bottom:12px"><div class="hiu-field"><label class="hiu-lbl">حتى تاريخ</label><input type="date" class="hiu-in" value="${esc(asOf)}" max="${D.today}" onchange="__ca.setAsOf(this.value)"></div>
            <div class="hiu-field" style="min-width:auto"><label class="hiu-lbl">&nbsp;</label><button class="hiu-btn hiu-btn-primary" onclick="__ca.acceptClose()">✔ اعتماد هذا الإغلاق</button></div></div>
          ${acc ? notice(`<b>الإغلاق معتمد حتى ${monthAr(S.closed_through)}</b> — فرق مقبول ${fmtS(acc.gap)} ج.م (${dmy(acc.at)}). ${esc(acc.note || '')}`, 'ok') : notice('لم يُعتمد إغلاق للماضي بعد. راجع الجدول، فسّر الفرق، ثم اعتمده — بعدها تُطابَق الأشهر الجديدة شهراً بشهر.', 'info')}
          ${E.incomplete.map(m => notice('⚠ ' + esc(m), 'warn')).join('')}
          <div class="hiu-kpis"><div class="hiu-kpi"><div class="l">إجمالي الإيراد</div><div class="v">${N(fmt(E.revenue.total), 'cu|rev|total')}</div><div class="s">${dmy(S.window_start)} ← ${dmy(asOf)}</div></div>
            <div class="hiu-kpi"><div class="l">إجمالي المفسَّر بالمصادر</div><div class="v">${N(fmt(E.evidence), 'cu|ev')}</div><div class="s">مطالب + مفتوح + جهات أخرى</div></div>
            <div class="hiu-kpi"><div class="l">الفجوة</div><div class="v cau-gap ${E.status}">${N(fmtS(E.gap), 'cu|gap')}</div><div class="s">${(E.gapPct * 100).toFixed(2)}% من الإيراد</div></div>
            <div class="hiu-kpi"><div class="l">تغطية الجهات المُطالَب بها</div><div class="v">${E.revenue.total ? ((E.revenue.SF + E.revenue.HIO + E.revenue.UHIA) / (E.revenue.total - E.revenue.LEGACY || 1) * 100).toFixed(1) : '—'}%</div><div class="s">نفقة + HIO + UHIA من الأشهر الموزّعة</div></div></div>
          <div class="hiu-twrap" style="max-height:none"><table class="hiu-table"><tbody>
            <tr class="cau-sec"><td colspan="2">الإيراد (النظام) — قيود مباشرة فقط · اضغط أي رقم لترى مصدره</td></tr>
            ${tr('نفقة الدولة', E.revenue.SF, 'مجزّأ حسب القسم: قوائم الانتظار = العمليات (9)', '', 'cu|rev|SF')}${trc('SF', 'waiting')}${trc('SF', 'regular')}
            ${tr('التأمين الصحي HIO', E.revenue.HIO, 'قوائم الانتظار = العمليات (9) · زرع النخاع = (3)', '', 'cu|rev|HIO')}${trc('HIO', 'waiting')}${trc('HIO', 'bmt')}${trc('HIO', 'regular')}
            ${tr('التأمين الشامل UHIA', E.revenue.UHIA, '', '', 'cu|rev|UHIA')}${tr('جهات أخرى (كاش/متعاقدين)', E.revenue.OTHER, '', '', 'cu|rev|OTHER')}
            ${E.revenue.LEGACY ? tr('إجماليات الأشهر القديمة (دفتر الإغلاق — بدون توزيع)', E.revenue.LEGACY, D.legacyMonths.length + ' شهر بلا قيود يومية', '', 'cu|rev|LEGACY') : ''}
            ${tr('إجمالي الإيراد', E.revenue.total, '', 'cau-total', 'cu|rev|total')}
            <tr class="cau-sec"><td colspan="2">المطالب به — دليل مستقل</td></tr>
            ${tr('نفقة الدولة — قيد المراجعة', sm && sm.review, sm ? 'لقطة SMC ' + dmy(E.snap.snapshot_date) : 'لا توجد لقطة', '', sm ? 'cu|smc|review' : '')}${tr('نفقة الدولة — بالحسابات (تم الصرف، غير مسدد)', sm && sm.accounts, '', '', sm ? 'cu|smc|accounts' : '')}${tr('نفقة الدولة — لم تُرسل بعد', sm && sm.unsent, '', '', sm ? 'cu|smc|unsent' : '')}${tr('نفقة الدولة — مرتجعة للمستشفى', sm && sm.returned, 'تحتاج تصحيح وإعادة إرسال', '', sm ? 'cu|smc|returned' : '')}${tr('نفقة الدولة — مسدّدة', sm && sm.paid, '', '', sm ? 'cu|smc|paid' : '')}
            ${tr('نفقة الدولة — قوائم الانتظار (مُدخلة)', P.sfWaiting, 'مسار مطالبة مستقل — غير موجود في لقطات SMC', '', 'cu|clw|SF.waiting')}
            ${tr('التأمين الصحي — خطابات (قبل التطبيق)', P.hioLetters, 'قبل ' + (S.hi_app_cutoff ? monthAr(S.hi_app_cutoff) : '—'), '', 'cu|hioL')}${tr('التأمين الصحي — مطالبات يدوية بانتظار التسليم', P.hioPending, '', '', 'cu|hioP')}${tr('التأمين الصحي — مطالبات التطبيق (إجمالي قبل الخصم)', P.hioApp, '', '', 'cu|hioApp')}
            ${tr('التأمين الصحي — قوائم الانتظار (مُدخلة)', P.hioWaiting, 'مسار مطالبة مستقل', '', 'cu|clw|HIO.waiting')}${tr('التأمين الصحي — زرع النخاع (مُدخلة)', P.hioBmt, 'مسار مطالبة مستقل', '', 'cu|clw|HIO.bmt')}
            ${tr('التأمين الشامل — خطابات', P.uhiaLetters, '', '', 'cu|uhiaL')}${P.hioLedger || P.uhiaLedger ? tr('HIO + UHIA — أشهر بلا خطابات (الرقم المسجّل)', P.hioLedger + P.uhiaLedger, 'HIO ' + fmt(P.hioLedger) + ' · UHIA ' + fmt(P.uhiaLedger) + ' — قيم مُدخلة يدوياً أو من دفتر الإغلاق', '', 'cu|led|both') : ''}${P.uhiaPending ? tr('التأمين الشامل — بانتظار التسليم', P.uhiaPending, '', '', 'cu|uhiaP') : ''}
            ${tr('إجمالي المطالب به', (E.claimed.SF || 0) + E.claimed.HIO + E.claimed.UHIA, '', 'cau-total')}
            <tr class="cau-sec"><td colspan="2">غير المطالب به بعد</td></tr>
            ${tr('نفقة الدولة — خدمات بقرارات معلقة', P.pendingSF.value, P.pendingSF.count + ' بند (وحدة المتابعة)', '', 'cu|pend')}${tr('التأمين الصحي — صرف بلا مطالبة (التطبيق)', E.open.HIO - P.manual.HIO)}${tr('أرصدة يدوية', P.manual.SF + P.manual.HIO + P.manual.UHIA, 'من تبويب الإعدادات', '', 'cu|man')}
            <tr class="cau-sec"><td colspan="2">تسويات</td></tr>
            ${tr('جهات أخرى متوقعة (نسبة ' + (E.otherShare * 100).toFixed(1) + '% من الإيراد)', E.expectedOther, 'تسوّى فوراً ولا تدخل دورة المطالبات', '', 'cu|oth')}${E.openingAdj ? tr('خصم: مطالبات عن خدمات قبل الفترة', -E.openingAdj, 'رصيد افتتاحي من الإعدادات') : ''}
            ${tr('إجمالي المفسَّر', E.evidence, '', 'cau-total', 'cu|ev')}
            <tr class="cau-total"><td>الفجوة (إيراد − مفسَّر) ${B(E.status === 'ok' ? 'متطابق' : E.status === 'warn' ? 'يحتاج مراجعة' : 'فجوة كبيرة', E.status)}<span class="cau-sub">${explain}</span></td><td class="hiu-num cau-gap ${E.status}" style="text-align:left">${N(fmtS(E.gap), 'cu|gap')}</td></tr>
          </tbody></table></div>${sm && sm.warnings.length ? sm.warnings.map(w => notice('SMC: ' + esc(w), 'warn')).join('') : ''}
        </div>
        <div class="hiu-card"><div class="hiu-h">٢) الأشهر المفتوحة — شهر بشهر ${closed ? '' : B('اعتمد الإغلاق أولاً — معروض آخر 6 أشهر', 'warn')}</div>
          <div class="hiu-sub" style="margin-bottom:10px">الفجوة = إيراد الشهر − المطالب خلال الشهر − (تغيّر الرصيد المفتوح). المطالبات تتأخر عن الخدمات، لذلك راقب «التراكمي» أكثر من الشهر منفرداً.</div>
          ${monthlyTable(D, rows)}</div>
        ${ledgerCheck(D, rows)}`;
    }
    function monthlyTable(D, rows) {
        if (!rows.length) return '<div class="hiu-empty">لا أشهر مفتوحة</div>';
        const cum = { SF: 0, HIO: 0, UHIA: 0 }, curM = ym(D.today);
        const body = rows.map(r => {
            let tot = 0, any = false;
            const cells = GROUPS.map(g => { const x = r.groups[g]; if (x.gap != null) { cum[g] += x.gap; tot += x.gap; any = true; }
                const chs = x.revenueChunks && CHUNKS[g].length > 1 ? `<div class="cau-mini">${CHUNKS[g].map(c => `<span class="cau-dot ${c}"></span>${CHUNK_AR[c]} ${fmt(x.revenueChunks[c])}`).join(' · ')}</div>` : '';
                return `<td class="hiu-num">${x.gap == null ? '<span class="cau-gap mute">—</span>' : N(`<span class="cau-gap ${tone(x.gap, x.revenue)}">${fmtS(x.gap)}</span>`, `gp|mo|${g}|all|${r.month}`)}<div class="cau-mini">إيراد ${N(fmt(x.revenue), `rv|${g}|all|${r.month}`)} · مطالب ${x.claimed == null ? '—' : N(fmt(x.claimed), `cl|mo|${g}|all|${r.month}`)} · Δمفتوح ${N(fmtS(x.dOpen), `op|${g}|${r.month}`)}</div>${chs}${x.note ? `<div class="cau-mini">${esc(x.note)}</div>` : ''}</td>`; }).join('');
            const cumTot = cum.SF + cum.HIO + cum.UHIA;
            return `<tr><td class="hiu-num"><b>${monthAr(r.month)}</b>${r.month === curM ? '<span class="cau-sub">جارٍ — غير مكتمل</span>' : ''}${r.legacy ? '<span class="cau-sub">إجمالي قديم بلا توزيع</span>' : ''}</td>${cells}<td class="hiu-num"><span class="cau-gap ${any ? tone(tot, 1e6) : 'mute'}">${any ? fmtS(tot) : '—'}</span></td><td class="hiu-num"><span class="cau-gap ${tone(cumTot, 1e6)}">${fmtS(cumTot)}</span><span class="cau-sub">SF ${fmtS(cum.SF)} · HIO ${fmtS(cum.HIO)} · UHIA ${fmtS(cum.UHIA)}</span></td></tr>`;
        }).join('');
        return `<div class="hiu-twrap"><table class="hiu-table"><thead><tr><th>الشهر</th><th>نفقة الدولة</th><th>التأمين الصحي</th><th>التأمين الشامل</th><th>فجوة الشهر</th><th>تراكمي</th></tr></thead><tbody>${body}</tbody></table></div>`;
    }
    /** closing-ledger claimed (billed_total − audit recovered) against what the independent sources say was claimed that month */
    function ledgerCheck(D, rows) {
        const per = new Map((D.periods || []).map(p => [ym(p.period_month), p]));
        const items = rows.filter(r => per.has(r.month) && GROUPS.every(g => r.groups[g].claimed != null)).map(r => {
            const p = per.get(r.month), ledger = num(p.billed_total) - num(p.audit_recovered_amount), ev = GROUPS.reduce((s, g) => s + r.groups[g].claimed, 0);
            return `<tr><td>${monthAr(r.month)}</td><td>${B(p.status === 'closed' ? 'مغلق' : 'مفتوح', p.status === 'closed' ? 'ok' : 'warn')}</td><td class="hiu-num">${fmt(ledger)}</td><td class="hiu-num">${fmt(ev)}</td><td class="hiu-num cau-gap ${tone(ledger - ev, ledger)}">${fmtS(ledger - ev)}</td></tr>`;
        }).join('');
        return items ? `<div class="hiu-card"><div class="hiu-h">٣) مطابقة «المطالب» في دفتر الإغلاق مع الدليل المستقل</div><div class="hiu-sub" style="margin-bottom:8px">يشمل المطالب في الدفتر الكاش/المتعاقدين أيضاً، لذلك الفرق الصغير الموجب طبيعي. فرق كبير = قيمة مدخلة في الدفتر لا يسندها خطاب أو لقطة.</div><div class="hiu-twrap"><table class="hiu-table"><thead><tr><th>الشهر</th><th>الفترة</th><th>مطالب الدفتر (بعد الاسترداد)</th><th>مطالب الدليل (3 جهات)</th><th>الفرق</th></tr></thead><tbody>${items}</tbody></table></div></div>` : '';
    }

    /* ───────── TAB — service-month analysis ───────── */
    const ATTR_AR = { SF: 'نفقة الدولة', HIO: 'التأمين الصحي', UHIA: 'التأمين الشامل', PRIVATE_CASH: 'كاش خاص', PRIVATE_COMPANIES: 'شركات خاصة' };
    const subLine = o => { const t = [o.regular ? 'عادي ' + fmt(o.regular) : '', o.waiting ? 'قائمة انتظار ' + fmt(o.waiting) : '', o.bmt ? 'زرع نخاع ' + fmt(o.bmt) : ''].filter(Boolean); return t.length > 1 ? `<span class="cau-sub">${t.join(' · ')}</span>` : ''; };
    /** closing-ledger claimed by attribute, month by month — the figure months without daily revenue are compared against */
    function ledgerAttrCard(rows) {
        const list = rows.filter(r => r.ledger).slice().reverse(); if (!list.length) return '';
        const cell = o => o.total ? fmt(o.total) + subLine(o) : '<span class="cau-gap mute">—</span>';
        const body = list.map(r => `<tr><td class="hiu-num"><b>${monthAr(r.month)}</b>${r.hasDaily ? '' : '<span class="cau-sub">بلا إيراد يومي</span>'}</td>${LEDGER_GROUPS.map(g => `<td class="hiu-num">${cell(r.ledger[g])}</td>`).join('')}<td class="hiu-num"><b>${fmt(r.ledger.total)}</b></td></tr>`).join('');
        return `<div class="hiu-card"><div class="hiu-h">مطالب دفتر الإغلاق حسب الجهة</div><div class="hiu-sub" style="margin-bottom:8px">كل بند في الدفتر يُنسب بحسب اسمه: ما يذكر نفقة الدولة ← نفقة الدولة، التأمين الصحي ← HIO، التأمين الشامل ← UHIA، الكاش الخاص ← كاش خاص، وأي بند آخر (مثل MERSAL) ← شركات خاصة. ملاحظة: الكاش الخاص والشركات الخاصة غير مغطّين بالمطالبات في هذه الوحدة حالياً (للعرض فقط). قائمة الانتظار وزرع النخاع تظهر كتفصيل تحت الجهة.</div><div class="hiu-twrap" style="max-height:none"><table class="hiu-table"><thead><tr><th>الشهر</th>${LEDGER_GROUPS.map(g => `<th>${ATTR_AR[g]}</th>`).join('')}<th>الإجمالي</th></tr></thead><tbody>${body}</tbody></table></div></div>`;
    }
    function viewSvc(D) {
        const V = state.svc, g = V.payer, ch = V.chunk || 'all', tolPct = num(D.settings.tolerance_pct) || 2, rows = projectRows(svcRows(D), ch), an = payerAnalysis(rows, g, tolPct), S = an.stats, meta = D.sfMeta;
        const pct = (x, d) => x == null ? '—' : (x * 100).toFixed(d == null ? 1 : d) + '%', f2 = x => x == null ? '—' : x.toFixed(2);
        const cls = a => a ? a.status : 'mute';
        const chips = [['SF', 'نفقة الدولة'], ['HIO', 'التأمين الصحي'], ['UHIA', 'التأمين الشامل'], ['ALL', 'الثلاثة معاً']].map(([k, t]) => `<button class="hiu-chip ${g === k ? 'active' : ''}" onclick="__ca.svcPayer('${k}')">${t}</button>`).join('');
        const chunkChips = [['all', 'الإجمالي'], ['regular', 'مشتريات عادية'], ['waiting', 'قوائم الانتظار'], ['bmt', 'زرع النخاع']].map(([k, t]) => `<button class="hiu-chip ${ch === k ? 'active' : ''}" onclick="__ca.svcChunk('${k}')"><span class="cau-dot ${k}"></span>${t}</button>`).join('');
        const chNote = ch === 'waiting' || ch === 'bmt' ? notice(`جزء «${CHUNK_AR[ch]}»: الإيراد من قيود القسم المقابل، والمطالب = القيم المُدخلة يدوياً لهذا المسار (تبويب «التجزئة الشهرية»). «لا مصدر» = لم تُدخل بعد. نفقة الدولة بلا زرع نخاع، والتأمين الشامل بلا أجزاء.`, 'info') : ch === 'regular' ? notice('جزء «مشتريات عادية»: الإيراد بعد استبعاد قوائم الانتظار وزرع النخاع، مقابل ملفات المطالبات / دفتر الخدمة.', 'info') : '';
        const missing = D.errors.sfdaily && isMissingTable(D.errors.sfdaily);
        const notes = (missing ? notice('جدول <b dir="ltr">audit_sf_service_daily</b> غير موجود — شغّل <b dir="ltr">claims-audit-migration-v2.sql</b> ثم <b dir="ltr">sf_service_ledger.py --push</b>.', 'bad')
            : !(D.sfDaily || []).length ? notice('لا توجد بيانات دفتر الخدمة بعد — شغّل <b dir="ltr">python sf_service_ledger.py part1.xlsb part2.xlsb Part3.xlsb --push</b> على جهازك (يحتاج SUPABASE_URL و SUPABASE_SERVICE_ROLE_KEY).', 'warn')
            : meta ? notice(`دفتر خدمة نفقة الدولة: ${fmt(meta.total)} ج.م · ${fmt(meta.lines)} سطر · بُني ${esc(String(meta.built_at || '').slice(0, 16).replace('T', ' '))} · أسطر ملاحظاتها فُكّت: ${fmt((meta.notes || {}).qty + (meta.notes || {}).dates)} · لم تُفهم: ${fmt((meta.notes || {}).rejected)} · بلا تاريخ: ${fmt((meta.notes || {}).no_date)}`, 'info') : '')
            + (rows.dq && (rows.dq.future > 0 || rows.dq.before > 0) ? notice(`جودة البيانات: ${fmt(rows.dq.future)} ج.م بتواريخ خدمة بعد اليوم و${fmt(rows.dq.before)} ج.م قبل بداية فترة المراجعة — مستبعدة من الجدول (راجع ورقة Data_quality في ملف المراجعة).`, 'warn') : '');
        const kpi = (l, v, s2) => `<div class="hiu-kpi"><div class="l">${l}</div><div class="v">${v}</div><div class="s">${s2 || ''}</div></div>`;
        const kpis = `<div class="hiu-kpis">
            ${kpi('أشهر المقارنة', N(fmt(S.n), 'kp|' + g + '|' + ch + '|n'), 'أشهر لها إيراد يومي ومطالبة (دون الشهر الجاري)')}
            ${kpi('نسبة المطالب ÷ الإيراد', N(pct(S.mean), 'kp|' + g + '|' + ch + '|mean'), `وسيط ${pct(S.median)} · انحراف ${pct(S.sd)} · تباين ${pct(S.cv)}`)}
            ${kpi('الارتباط (الشهر نفسه)', N(f2(S.r), 'kp|' + g + '|' + ch + '|r'), an.best ? `أفضل تأخير: ${an.best.lag} شهر (r=${f2(an.best.r)})` : 'بيانات قليلة')}
            ${kpi('الانحياز التراكمي', N(pct(S.bias), 'kp|' + g + '|' + ch + '|bias'), `خطأ مطلق متوسط ${pct(S.mape)} · الفرق التراكمي ${fmtS(S.cum)}`)}
            ${kpi('أشهر شاذة', N(fmt(S.outliers), 'kp|' + g + '|' + ch + '|out'), 'z المتين > 2.5 عن نمط النسبة')}
            ${kpi('ميل الفرق / شهر', N(fmtS(S.slope == null ? null : Math.round(S.slope)), 'kp|' + g + '|' + ch + '|slope'), 'اتجاه الفجوة عبر الأشهر')}</div>`;
        const isSF = g === 'SF', hdrClaim = (ch === 'waiting' || ch === 'bmt') ? 'مطالبات مُدخلة — ' + CHUNK_AR[ch] : isSF ? 'خدمات منفَّذة (دفتر تاريخ الخدمة)' : g === 'ALL' ? 'مطالب (الثلاثة)' : 'مطالب (ملفات التفصيل — شهر المطالبة)';
        const body = rows.slice().reverse().map(r => {
            const a = an.by[r.month], aL = an.byL[r.month], rev = an.val(r, 'revenue'), cl = an.val(r, 'claimed'), P = r[g], lrev = an.val(r, 'ledgerRev');
            const attrName = g === 'ALL' ? 'الثلاثة معاً' : ATTR_AR[g], subTxt = (g !== 'ALL' && P && P.ledgerSub) ? subLine(P.ledgerSub) : '';
            const leg = g === 'ALL' ? (['SF', 'HIO', 'UHIA'].every(p => r[p].legacy != null) ? ['SF', 'HIO', 'UHIA'].reduce((s, p) => s + r[p].legacy, 0) : null) : (P ? P.legacy : null);
            const band = isSF && (ch === 'all' || ch === 'regular') && P && P.low != null ? `<span class="cau-sub">نطاق ${fmt(P.low)} – ${fmt(P.high)} · أدوية ${fmt(P.drug)} · خدمات ${fmt(P.service)}</span>` : (g === 'HIO' && P ? `<span class="cau-sub">صرف التطبيق ${fmt(P.dispensed)}</span>` : '');
            const flags = [r.current ? B('جارٍ', 'mute') : '', r.site === 'old' ? B('موقع قديم', 'mute') : r.site === 'mixed' ? B('قديم+جديد', 'info') : '', a && a.outlier ? B('شاذ', 'bad') : '', !r.hasDaily && !r.current ? B(lrev != null ? 'مقابل دفتر الإغلاق' : 'إيراد قديم', lrev != null ? 'info' : 'mute') : ''].join(' ');
            const legTxt = leg == null ? '—' : N(fmt(leg), 'lg|' + g + '|' + ch + '|' + r.month), dl = (leg != null && cl != null) ? cl - leg : null;
            return `<tr><td class="hiu-num"><b>${monthAr(r.month)}</b></td><td>${flags}</td>
              <td class="hiu-num">${rev != null ? N(fmt(rev), 'rv|' + g + '|' + ch + '|' + r.month) : (lrev != null ? `${N(fmt(lrev), 'lg|' + g + '|' + ch + '|' + r.month)}<span class="cau-sub">الرقم المسجّل (قديم) — ${esc(attrName)}</span>${subTxt}` : '<span class="cau-gap mute">—</span>')}${!r.hasDaily && r.legacyRevenue && lrev == null ? `<span class="cau-sub">إجمالي الإغلاق ${fmt(r.legacyRevenue)} (بلا توزيع — لا تفصيل للجهات)</span>` : ''}</td>
              <td class="hiu-num">${cl == null ? '<span class="cau-gap mute">لا مصدر</span>' : N(fmt(cl), 'cl|svc|' + g + '|' + ch + '|' + r.month)}${band}</td>
              <td class="hiu-num">${(a || aL) ? N(`<span class="cau-gap ${a ? cls(a) : aL.status}">${a ? fmtS(a.gap) : fmtS(aL.gap)}</span>`, 'gp|svc|' + g + '|' + ch + '|' + r.month) : '<span class="cau-gap mute">—</span>'}${!a && aL ? '<span class="cau-sub">مقابل دفتر الإغلاق</span>' : ''}</td>
              <td class="hiu-num">${a ? pct(a.ratio) : (aL ? pct(aL.ratio) : '—')}</td><td class="hiu-num">${a ? f2(a.rz) : '—'}</td><td class="hiu-num">${a ? fmtS(a.cum) : '—'}</td>
              <td class="hiu-num">${legTxt}<span class="cau-sub">رقم دفتر الإغلاق (قديم)</span></td><td class="hiu-num">${dl == null ? '—' : `<span class="cau-gap ${Math.abs(dl) <= 0.02 * Math.max(1, cl) ? 'ok' : 'warn'}">${fmtS(dl)}</span>`}</td></tr>`;
        }).join('');
        const lagRows = an.lags.map(l => `<tr><td>${l.lag === 0 ? 'نفس الشهر' : 'بعد ' + l.lag + ' شهر'}</td><td class="hiu-num">${l.n}</td><td class="hiu-num">${f2(l.r)}</td><td class="hiu-num">${pct(l.cover)}</td></tr>`).join('');
        let sfExtra = '';
        if (isSF && (D.sfDaily || []).length) {
            const first = Object.keys(D.revenueByDay || {}).filter(d => Object.keys(D.revenueByDay[d]).some(k => k !== 'LEGACY')).sort()[0], today = D.today;
            if (first) {
                const ser = sfDailySeries(D, first, addDay(today, -1)), dl = dailyLag(ser, 10), bl = dl.filter(x => x.r != null).reduce((b, x) => (!b || x.r > b.r) ? x : b, null);
                const dow = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'].map((n, i) => { const s = ser.filter(x => x.dow === i && x.rev != null), rv = s.reduce((a, x) => a + x.rev, 0), ld = s.reduce((a, x) => a + x.led, 0); return `<tr><td>${n}</td><td class="hiu-num">${s.length}</td><td class="hiu-num">${fmt(s.length ? rv / s.length : null)}</td><td class="hiu-num">${fmt(s.length ? ld / s.length : null)}</td><td class="hiu-num">${rv ? pct(ld / rv, 0) : '—'}</td></tr>`; }).join('');
                const mSel = V.month || ym(addDay(today, -1)), days = ser.filter(x => ym(x.day) === mSel); let cu = 0;
                const dr = days.map(x => { const df = x.rev == null ? null : r2(x.rev - x.led); if (df != null) cu = r2(cu + df); return `<tr><td class="hiu-num">${dmy(x.day)}</td><td>${['أحد', 'اثنين', 'ثلاثاء', 'أربعاء', 'خميس', 'جمعة', 'سبت'][x.dow]}</td><td class="hiu-num">${x.rev == null ? '—' : fmt(x.rev)}</td><td class="hiu-num">${fmt(x.led)}</td><td class="hiu-num"><span class="cau-gap ${df == null ? 'mute' : Math.abs(df) <= 0.05 * Math.max(1, x.rev) ? 'ok' : 'warn'}">${df == null ? '—' : fmtS(df)}</span></td><td class="hiu-num">${df == null ? '—' : fmtS(cu)}</td></tr>`; }).join('');
                sfExtra = `<div class="hiu-card"><div class="hiu-h">نفقة الدولة — تأخير تسجيل الإيراد بالأيام وأنماط أيام الأسبوع</div>
                  <div class="hiu-sub" style="margin-bottom:8px">إيراد اليوم t (مشتريات عادية — بدون قوائم الانتظار) مقابل خدمات اليوم t−k (من ${dmy(first)}). ${bl ? `أعلى ارتباط عند k=${bl.lag} يوم (r=${f2(bl.r)})` : ''}</div>
                  <div class="cau-grid2"><div class="hiu-twrap" style="max-height:none"><table class="hiu-table"><thead><tr><th>تأخير (يوم)</th><th>عدد الأيام</th><th>الارتباط r</th></tr></thead><tbody>${dl.map(x => `<tr><td>${x.lag}</td><td class="hiu-num">${x.n}</td><td class="hiu-num">${f2(x.r)}</td></tr>`).join('')}</tbody></table></div>
                  <div class="hiu-twrap" style="max-height:none"><table class="hiu-table"><thead><tr><th>اليوم</th><th>أيام</th><th>متوسط الإيراد</th><th>متوسط الخدمات</th><th>خدمات ÷ إيراد</th></tr></thead><tbody>${dow}</tbody></table></div></div></div>
                <div class="hiu-card"><div class="hiu-h">تفصيل يومي لشهر</div><div class="hiu-toolbar" style="margin-bottom:8px"><div class="hiu-field"><label class="hiu-lbl">الشهر</label><input type="month" class="hiu-in" value="${esc(mSel)}" onchange="__ca.svcMonth(this.value)"></div></div>
                  ${days.length ? `<div class="hiu-twrap" style="max-height:420px"><table class="hiu-table"><thead><tr><th>اليوم</th><th></th><th>إيراد نفقة الدولة (بدون قوائم الانتظار)</th><th>خدمات منفَّذة (دفتر)</th><th>الفرق</th><th>تراكمي</th></tr></thead><tbody>${dr}</tbody></table></div>` : '<div class="hiu-empty">لا أيام في هذا الشهر</div>'}</div>`;
            }
            const ck = sfDashboardCheck(D);
            if (ck) sfExtra += `<div class="hiu-card"><div class="hiu-h">مطابقة الدفتر مع لوحة SMC (الموقع الجديد من ${dmy(ck.from)})</div>
              <div class="hiu-kpis">${kpi('إجمالي لوحة SMC', fmt(ck.dash), 'لقطة ' + dmy(ck.snap.snapshot_date))}${kpi('دفتر الخدمة حتى ' + dmy(ck.to), fmt(ck.ledgerTo), 'خدمات بتاريخ ≥ ' + dmy(ck.from))}${kpi('الفرق', fmtS(ck.diff), pct(ck.pct) + ' من اللوحة')}${kpi('الدفتر حتى اليوم', fmt(ck.ledgerAll), 'يشمل ما بعد تاريخ البحث')}</div>
              <div class="hiu-sub" style="margin-top:6px">فرق موجب = خدمات صُرفت ولم تظهر بعد في اللوحة (لم تُرسل/تُسجَّل أو خارج نطاق البحث)؛ فرق سالب = فواتير في اللوحة بلا أسطر صرف في الملفات. ملاحظة: لقطة اللوحة تضم أيضاً الفواتير المدفوعة (قد تكون كل الفترات) فقارنها بحذر.</div></div>`;
        }
        return `${notes}<div class="hiu-card"><div class="hiu-h">تحليل شهر الخدمة — الإيراد مقابل المطالبات${ch !== 'all' ? ' · ' + CHUNK_AR[ch] : ''}</div>
          <div class="hiu-sub" style="margin-bottom:8px">الأشهر تتداخل (الخدمة تُطالَب لاحقاً)، لذلك التراكمي والارتباط مع التأخير أهم من فرق الشهر منفرداً. الأعمدة «قديم» هي رقم دفتر الإغلاق المسجّل سابقاً.</div>
          <div class="cau-tabs" style="margin-bottom:6px">${chips}</div><div class="cau-chips" style="margin-bottom:10px"><span class="lbl">الجزء:</span>${chunkChips}</div>${chNote}${kpis}
          <div class="hiu-twrap" style="max-height:none"><table class="hiu-table"><thead><tr><th>الشهر</th><th></th><th>الإيراد (نظام الإيرادات)</th><th>${hdrClaim}</th><th>الفرق</th><th>مطالب ÷ إيراد</th><th>z متين</th><th>تراكمي</th><th>مطالب في دفتر الإغلاق (قديم)</th><th>جديد − قديم</th></tr></thead><tbody>${body}</tbody></table></div></div>
        ${ledgerAttrCard(rows)}<div class="hiu-card"><div class="hiu-h">أثر التأخير بين الإيراد والمطالبة (شهرياً)</div><div class="hiu-sub" style="margin-bottom:8px">إيراد الشهر t مقابل مطالبات الشهر t+k. أعلى ارتباط/تغطية يدل على متوسط تأخير المطالبة.</div>
          <div class="hiu-twrap" style="max-height:none"><table class="hiu-table"><thead><tr><th>التأخير</th><th>أزواج</th><th>الارتباط r</th><th>مطالب ÷ إيراد</th></tr></thead><tbody>${lagRows}</tbody></table></div></div>${sfExtra}`;
    }

    /* ───────── TAB 2 — State fund ───────── */
    function viewSF(D) {
        const snaps = [...(D.snaps || [])].sort((a, b) => a.snapshot_date.localeCompare(b.snapshot_date));
        const bookmarklet = 'javascript:(' + encodeURIComponent('' + smcCollectorSource) + ')()';
        const prevBy = {};
        const rows = snaps.map(s => { const t = smcTotals(s), h = hospOf(s), d = prevBy[h] ? t.total - prevBy[h].total : null; prevBy[h] = t;
            return `<tr><td class="hiu-num">${dmy(s.snapshot_date)}${h ? ` <span class="hiu-sub">${esc(h)}</span>` : ''}</td><td class="hiu-num">${fmt(t.review)}</td><td class="hiu-num">${fmt(t.accounts)}</td><td class="hiu-num">${fmt(t.unsent)}</td><td class="hiu-num">${fmt(t.returned)}</td><td class="hiu-num">${fmt(t.paid)}</td><td class="hiu-num"><b>${fmt(t.total)}</b></td><td class="hiu-num cau-gap ${d == null ? 'mute' : 'ok'}">${d == null ? '—' : fmtS(d)}</td><td>${B(s.source || '', 'mute')} ${t.warnings.length ? B('⚠ ' + t.warnings.length, 'warn') : ''}</td><td><button class="hiu-btn hiu-btn-danger hiu-btn-sm" onclick="__ca.delSnap('${esc(s.id)}')">حذف</button></td></tr>`; }).reverse().join('');
        const pend = (D.pendingItems || []).filter(i => i.order_status !== 'completed'), byM = {};
        pend.forEach(i => { const k = ym(i.dispensing_date || i.order_dispensing_date || i.created_at); const o = byM[k] || (byM[k] = { n: 0, v: 0 }); o.n++; o.v += num(i.total_value); });
        const dr = state.smc.draft;
        return `
        <div class="hiu-card"><div class="hiu-h">لقطة SMC جديدة</div>
          ${notice('موقع SMC بتسجيل دخول منفصل فلا يستطيع النظام قراءته مباشرة. اختر طريقة: <b>(أ)</b> زر الـ Bookmarklet يجمع كل المراحل بضغطة واحدة من صفحة Dashboard، أو <b>(ب)</b> ارفع ملف HAR/HTML محفوظ من الجلسة، أو <b>(ج)</b> الصق JSON.', 'info')}
          <div class="cau-grid2">
            <div><label class="hiu-lbl">(أ) Bookmarklet — اسحبه لشريط الإشارات</label><a class="hiu-btn hiu-btn-ghost" href="${bookmarklet}" onclick="event.preventDefault();__ca.bmHint()">⬇ SMC → المطابقة</a> <button class="hiu-btn hiu-btn-ghost hiu-btn-sm" onclick="__ca.copyBookmarklet()">نسخ الكود</button>
              <div class="hiu-sub">افتح Decrees/Dashboard، اضغط بحث (من 01/06/2025)، ثم اضغط الإشارة؛ ثم الصق النتيجة هنا.</div></div>
            <div><label class="hiu-lbl">(ب) ملف HAR / HTML / JSON</label><input type="file" class="hiu-in" accept=".har,.json,.html,.htm" onchange="__ca.smcFile(this.files[0])"></div></div>
          <label class="hiu-lbl" style="margin-top:10px">(ج) الصق JSON الناتج</label><textarea class="hiu-in" id="cauSmcPaste" placeholder='{"v":1,"source":"bookmarklet",...}'></textarea>
          <button class="hiu-btn hiu-btn-primary" style="margin-top:8px" onclick="__ca.smcPaste()">قراءة</button>
          ${dr ? smcDraftForm(dr) : ''}</div>
        <div class="hiu-card"><div class="hiu-h">لقطات SMC المحفوظة</div>${snaps.length ? `<div class="hiu-twrap"><table class="hiu-table"><thead><tr><th>التاريخ</th><th>قيد المراجعة</th><th>بالحسابات</th><th>لم تُرسل</th><th>مرتجعة</th><th>مسدّدة</th><th>الإجمالي</th><th>الزيادة عن السابقة</th><th></th><th></th></tr></thead><tbody>${rows}</tbody></table></div><div class="hiu-sub" style="margin-top:6px">الزيادة بين لقطتين = ما أُرسل إلى SMC في الفترة — وهو «المطالب خلال الشهر» في المطابقة الشهرية. خذ لقطة في آخر كل شهر.</div>` : '<div class="hiu-empty">لا توجد لقطات بعد</div>'}</div>
        <div class="hiu-card"><div class="hiu-h">خدمات بقرارات معلقة (من وحدة متابعة القرارات المغلقة)</div>${pend.length ? `<div class="hiu-twrap"><table class="hiu-table"><thead><tr><th>شهر الصرف</th><th>عدد البنود</th><th>القيمة</th></tr></thead><tbody>${Object.keys(byM).sort().map(k => `<tr><td>${esc(k)}</td><td class="hiu-num">${fmt(byM[k].n)}</td><td class="hiu-num">${fmt(byM[k].v)}</td></tr>`).join('')}</tbody><tfoot><tr><td>الإجمالي</td><td class="hiu-num">${fmt(pend.length)}</td><td class="hiu-num">${fmt(pend.reduce((s, i) => s + num(i.total_value), 0))}</td></tr></tfoot></table></div><div class="hiu-sub" style="margin-top:6px">تسجيل التواريخ في الوحدة بدأ من 22/10/2026؛ ما قبله لا يظهر هنا (استخدم الرصيد اليدوي/الافتتاحي).</div>` : '<div class="hiu-empty">لا توجد بنود معلقة</div>'}</div>`;
    }
    function smcDraftForm(s) {
        const t = smcTotals(s), f = (id, label, v, type) => `<div class="hiu-field"><label class="hiu-lbl">${label}</label><input class="hiu-in" id="cauD_${id}" type="${type || 'text'}" value="${esc(v ?? '')}"></div>`;
        const stages = Object.entries(SMC_STAGES).map(([k, c]) => f('st_' + k, `${c.ar} (${k}) — القيمة`, s.stages[k] ? s.stages[k].value : '', 'number')).join('');
        return `<div style="margin-top:14px;border-top:1px dashed #cbd5e1;padding-top:12px"><div class="hiu-h">مراجعة اللقطة قبل الحفظ</div>
          ${(t.warnings || []).map(w => notice('⚠ ' + esc(w), 'warn')).join('')}
          <div class="hiu-toolbar">${f('date', 'تاريخ اللقطة', s.snapshot_date, 'date')}${f('from', 'من (فاتورة)', s.date_from, 'date')}${f('to', 'إلى', s.date_to, 'date')}${f('hosp', 'كود المستشفى', s.hospital_id)}${f('paid', 'قيمة المسدّد', s.paid_value, 'number')}${f('total', 'إجمالي عدد الفواتير', s.total_invoices, 'number')}</div>
          <div class="hiu-toolbar" style="margin-top:8px">${stages}</div>
          <div class="hiu-kpis" style="margin-top:10px"><div class="hiu-kpi"><div class="l">إجمالي نفقة الدولة في اللقطة</div><div class="v">${fmt(t.total)}</div></div></div>
          <button class="hiu-btn hiu-btn-ok" onclick="__ca.smcSave()">حفظ اللقطة</button> <button class="hiu-btn hiu-btn-ghost" onclick="__ca.smcCancel()">إلغاء</button></div>`;
    }

    /* ───────── TAB 3 — cover letters ───────── */
    function viewLetters(D) {
        const L = state.letters, payer = L.payer, bs = (D.batches || []).filter(b => b.payer === payer), cutoff = D.settings.hi_app_cutoff;
        const issues = batchChecks(bs, []);
        const first = ym(D.settings.window_start), last = addM(ym(D.today), -1), months = monthsBetween(first, last);
        const byM = {}; bs.forEach(b => { (byM[ym(b.claim_month)] = byM[ym(b.claim_month)] || []).push(b); });
        const appByM = {}; (D.purchases || []).forEach(p => { if (p.is_refunded === true || p.claim_id == null) return; const cg = D.claimGen[p.claim_id]; if (cg) appByM[ym(cg)] = (appByM[ym(cg)] || 0) + grossOf(p); });
        const cov = months.map(m => { const list = byM[m] || [], lc = letterClaimed(D, payer, m), tot = list.reduce((s, b) => s + batchTotal(b), 0), app = payer === 'HIO' ? appByM[m] : null, appTerritory = payer === 'HIO' && cutoff && m >= cutoff;
            const c1 = list.length ? fmt(tot) : lc.src === 'ledger' ? `${fmt(lc.total)}<span class="cau-sub">من دفتر الإغلاق (لا خطاب)</span>` : appTerritory ? '<span class="cau-gap mute">مطالبات التطبيق</span>' : '<span class="cau-gap bad">⚠ لا يوجد خطاب</span>';
            return `<tr><td>${monthAr(m)}</td><td class="hiu-num">${c1}</td><td class="hiu-num">${list.reduce((s, b) => s + b.lines_count, 0) || '—'}</td>${payer === 'HIO' ? `<td class="hiu-num">${app ? fmt(app) : '—'}</td><td class="hiu-num">${app && list.length ? `<span class="cau-gap ${tone(tot - app, app)}">${fmtS(tot - app)}</span>` : ''}</td>` : ''}</tr>`; }).reverse().join('');
        return `
        <div class="hiu-card"><div class="cau-tabs" style="margin:0"><button class="hiu-chip ${payer === 'HIO' ? 'active' : ''}" onclick="__ca.payer('HIO')">التأمين الصحي HIO</button><button class="hiu-chip ${payer === 'UHIA' ? 'active' : ''}" onclick="__ca.payer('UHIA')">التأمين الشامل UHIA</button>
          <button class="hiu-btn hiu-btn-primary hiu-btn-sm" style="margin-right:auto" onclick="__ca.toggleForm()">＋ دفعة / خطاب جديد</button></div></div>
        ${L.form ? batchForm(payer) : ''}${payer === 'UHIA' ? uhiaImport(D) : hioImport(D)}
        ${issues.length ? `<div class="hiu-card"><div class="hiu-h">ملاحظات جودة البيانات</div>${issues.map(i => notice(`<b>${esc(i.batch.label)}</b> — ${esc(i.msg)}`, i.tone)).join('')}</div>` : ''}
        <div class="hiu-card"><div class="hiu-h">تغطية الأشهر — ${payer === 'HIO' ? 'HIO' : 'UHIA'}</div>${payer === 'HIO' ? `<div class="hiu-sub" style="margin-bottom:6px">الخطابات تُحتسب كدليل للأشهر قبل ${cutoff ? monthAr(cutoff) : 'أول مطالبة بالتطبيق'}؛ بعدها يُحتسب التطبيق ويُستخدم الخطاب للمقارنة فقط (عمود الفرق).</div>` : ''}
          ${months.length ? `<div class="hiu-twrap"><table class="hiu-table"><thead><tr><th>شهر المطالبة</th><th>إجمالي الخطابات</th><th>عدد المرضى</th>${payer === 'HIO' ? '<th>مطالبات التطبيق</th><th>خطاب − تطبيق</th>' : ''}</tr></thead><tbody>${cov}</tbody></table></div>` : '<div class="hiu-empty">لا توجد خطابات بعد</div>'}</div>
        <div class="hiu-card"><div class="hiu-h">الدفعات المسجّلة (${bs.length})</div>${bs.length ? `<div class="hiu-twrap"><table class="hiu-table"><thead><tr><th>الدفعة</th><th>الشهر</th><th>الحالة</th><th>المصدر</th><th>إجمالي الخطاب</th><th>مجموع المرضى</th><th>المحتسب</th><th></th></tr></thead><tbody>${[...bs].reverse().map(b => `<tr><td>${esc(b.label)}${b.note ? `<span class="cau-sub">${esc(b.note)}</span>` : ''}</td><td>${monthAr(ym(b.claim_month))}</td><td>${B(b.status === 'delivered' ? 'سُلّم' : b.status === 'pending_delivery' ? 'بانتظار التسليم' : 'مسودة', b.status === 'delivered' ? 'ok' : b.status === 'draft' ? 'mute' : 'warn')}</td><td>${B(b.source, 'mute')}</td><td class="hiu-num">${b.declared_total == null ? '—' : fmt(b.declared_total)}</td><td class="hiu-num">${b.lines_count ? fmt(b.lines_total) + `<span class="cau-sub">${b.lines_count} سطر</span>` : '—'}</td><td class="hiu-num"><b>${fmt(batchTotal(b))}</b>${payer === 'HIO' && !batchCounts(b, cutoff) ? '<span class="cau-sub">للمقارنة فقط (بعد بدء التطبيق)</span>' : ''}</td><td style="white-space:nowrap">${b.lines_count ? `<button class="hiu-btn hiu-btn-ghost hiu-btn-sm" onclick="__ca.viewLines('${esc(b.id)}')">المرضى</button> ` : ''}<button class="hiu-btn hiu-btn-danger hiu-btn-sm" onclick="__ca.delBatch('${esc(b.id)}')">حذف</button></td></tr>`).join('')}</tbody></table></div>` : '<div class="hiu-empty">لا توجد دفعات</div>'}</div>`;
    }
    function batchForm(payer) {
        const f = (id, label, type, extra) => `<div class="hiu-field"><label class="hiu-lbl">${label}</label><input class="hiu-in" id="cauB_${id}" type="${type || 'text'}" ${extra || ''}></div>`;
        return `<div class="hiu-card"><div class="hiu-h">دفعة / خطاب مطالبة جديد — ${payer}</div>
          <div class="hiu-toolbar">${f('month', 'شهر المطالبة', 'month', `value="${addM(ym(localToday()), 0)}"`)}${f('total', 'الإجمالي المطبوع على الخطاب', 'number', 'step="0.01"')}
            <div class="hiu-field"><label class="hiu-lbl">الحالة</label><select class="hiu-in" id="cauB_status"><option value="delivered">سُلّم</option><option value="pending_delivery">بانتظار التسليم</option><option value="draft">مسودة (لا يُحتسب)</option></select></div>
            <div class="hiu-field"><label class="hiu-lbl">المصدر</label><select class="hiu-in" id="cauB_source"><option value="cover_letter">خطاب مطالبة (تاريخي)</option><option value="manual">مطالبة يدوية خارج التطبيق</option></select></div>
            ${f('from', 'خدمات من', 'date')}${f('to', 'خدمات إلى', 'date')}${f('deliv', 'تاريخ التسليم', 'date')}${f('note', 'ملاحظة')}</div>
          <label class="hiu-lbl" style="margin-top:10px">أسماء المرضى (اختياري) — الصق من Excel: رقم قومي ⇥ اسم ⇥ قيمة، سطر لكل مريض</label><textarea class="hiu-in" id="cauB_lines"></textarea>
          <div class="hiu-sub">يمكن ترك المرضى فارغين وإدخال الإجمالي فقط. إن أدخلت الاثنين يقارن النظام مجموع المرضى بإجمالي الخطاب.</div>
          <button class="hiu-btn hiu-btn-ok" style="margin-top:8px" onclick="__ca.saveBatchForm('${payer}')">حفظ</button></div>`;
    }
    function uhiaImport(D) {
        const pv = state.letters.uhiaPreview, existing = new Map((D.batches || []).filter(b => b.payer === 'UHIA').map(b => [ym(b.claim_month), b]));
        let preview = '';
        if (pv && pv.error) preview = notice(esc(pv.error), 'bad');
        else if (pv) {
            preview = `${pv.perSheet.map(x => notice(`ورقة <b>${esc(x.name)}</b>: ${x.error ? esc(x.error) : x.rows + ' سطر'}`, x.error ? 'bad' : 'info')).join('')}
              ${pv.dropped.length ? notice(`تم حذف ${fmt(pv.dropped.length)} سطر مكرر بين الأوراق (${fmt(pv.droppedTotal)} ج.م)`, 'warn') : ''}${mergeView(D, 'UHIA', pv)}`;
        }
        return `<div class="hiu-card"><div class="hiu-h">استيراد ملف مطالبات UHIA (Excel)</div><div class="hiu-sub" style="margin-bottom:8px">يقرأ كل الأوراق، يحدد الأعمدة بعناوينها (شهر الصرف، الرقم القومي، رقم الفاتورة، صافي المبلغ المطالب)، يزيل السطور المكررة بين الأوراق، ثم ينشئ دفعة لكل شهر بمرضاها.</div>
          <input type="file" class="hiu-in" accept=".xlsx,.xls" onchange="__ca.uhiaFile(this.files[0])">${preview}</div>`;
    }
    function hioImport(D) {
        const pv = state.letters.hioPreview, cutoff = D.settings.hi_app_cutoff, existing = new Map((D.batches || []).filter(b => b.payer === 'HIO').map(b => [b.label, b]));
        let preview = '';
        if (pv && pv.error) preview = notice(esc(pv.error), 'bad');
        else if (pv) {
            preview = `${pv.skipped && pv.skipped.length ? notice('تعذّر تحديد الشهر للتسميات: ' + esc(pv.skipped.join('، ')) + ' — تم تجاهل أسطرها.', 'warn') : ''}
              ${pv.groups.some(g => g.combined) ? notice('<b>مطالبة مجمّعة</b> (مثل Sep-Oct PDF) لا يمكن فصلها على شهرين، لذلك تُسجَّل على <b>آخر شهر</b> فيها وتُعلَّم كمجمّعة.', 'info') : ''}
              ${pv.covers ? `<div class="hiu-toolbar"><div class="hiu-field"><label class="hiu-lbl">شهر المطالبة (الملف: ${esc(pv.claim || '—')})</label><input type="month" class="hiu-in" value="${pv.month}" onchange="__ca.hioMonth(this.value)"></div></div>
              ${notice(`${fmt(pv.rows.length)} فاتورة — ${fmt(pv.total)} ج.م بعد الخصم${pv.printed && Math.abs(pv.printed - pv.total) > 1 ? ` — ⚠ مجموع إجماليات الأغطية ${fmt(pv.printed)}` : ' — يطابق إجماليات الأغطية'}`, pv.printed && Math.abs(pv.printed - pv.total) > 1 ? 'warn' : 'info')}` : `<div class="hiu-toolbar"><div class="hiu-field"><label class="hiu-lbl">سنة أول شهر في الملف (للتسميات بدون سنة)</label><select class="hiu-in" onchange="__ca.hioYear(this.value)">${['', ...Array.from({ length: 4 }, (_, i) => String(+D.today.slice(0, 4) - i))].map(y => `<option value="${y}" ${String(pv.firstYear || '') === y ? 'selected' : ''}>${y || 'تلقائي'}</option>`).join('')}</select></div></div>`}
              ${mergeView(D, 'HIO', pv)}`;
        }
        return `<div class="hiu-card"><div class="hiu-h">استيراد ملف مطالبات HIO (Excel — أغطية المطالبة أو «HIO Claims Combined»)</div><div class="hiu-sub" style="margin-bottom:8px">يقرأ ورقة «All Claims» (الشهر، المريض، الرقم القومي، الفاتورة، القيمة)، يستنتج سنة كل شهر من بداية فترة المراجعة، وينشئ دفعة لكل شهر بمرضاها. الأشهر قبل أول خطاب (قبل ${monthAr(ym(D.settings.window_start))} ← أول خطاب) تُؤخذ من دفتر الإغلاق.</div>
          <input type="file" class="hiu-in" accept=".xlsx,.xls" onchange="__ca.hioFile(this.files[0])">${preview}</div>`;
    }
    function mergeView(D, payer, pv) {
        const cutoff = D.settings.hi_app_cutoff, plan = planMerge(pv.rows, pv.db.batches, pv.db.lines), view = { ...D, batches: pv.db.batches };
        const sel = (k, label, opts) => `<div class="hiu-field"><label class="hiu-lbl">${label}</label><select class="hiu-in" onchange="__ca.mergeOpt('${payer}','${k}',this.value)">${opts.map(([v, t]) => `<option value="${v}" ${String(pv.opt[k]) === v ? 'selected' : ''}>${t}</option>`).join('')}</select></div>`;
        let nAdd = 0, nUpd = 0;
        const body = plan.map(p => {
            const ops = mergeOps(payer, p, pv.db.batches, pv.opt, cutoff), e = mergeEffect(view, payer, ops); nAdd += ops.rows.length; nUpd += ops.patches.length;
            const warn = [p.totalOnly ? 'خطاب بإجمالي بلا مرضى: لا يمكن كشف المكرر' : '', p.elsewhere ? `${p.elsewhere} سطر جديد موجود بشهر آخر` : '', e.after < e.now - 1 ? '⚠ المحتسب سينخفض (الملف يحل محل قيمة دفتر الإغلاق)' : '', payer === 'HIO' && cutoff && p.m >= cutoff && !pv.opt.outside ? 'بعد بدء التطبيق: للمقارنة فقط' : ''].filter(Boolean).join(' · ');
            return `<tr><td>${monthAr(p.m)}${warn ? `<span class="cau-sub">${warn}</span>` : ''}</td><td class="hiu-num">${p.rows}</td><td class="hiu-num">${p.same}</td><td class="hiu-num"><b>${p.added.length}</b><span class="cau-sub">${fmt(p.added.reduce((t, r) => t + r.amount, 0))}</span></td><td class="hiu-num">${p.changed.length || '—'}</td><td class="hiu-num">${fmt(e.now)} ← <b>${fmt(e.after)}</b></td></tr>`;
        }).join('');
        const has = k => plan.some(k);
        return `${has(p => p.changed.length) || has(p => p.totalOnly) || payer === 'HIO' ? `<div class="hiu-toolbar">${has(p => p.changed.length) ? sel('changed', 'نفس المريض والفاتورة بقيمة مختلفة', [['update', 'تحديث القيمة'], ['add', 'إضافة كسطر جديد'], ['skip', 'تجاهل']]) : ''}${has(p => p.totalOnly) ? sel('totalOnly', 'أشهر بها إجمالي خطاب فقط', [['skip', 'تجاهل الشهر'], ['replace', 'أسطر الملف تحل محل الإجمالي'], ['add', 'إضافة فوق الإجمالي']]) : ''}${payer === 'HIO' ? sel('outside', 'أشهر بعد بدء التطبيق', [['false', 'للمقارنة فقط'], ['true', 'مطالبات خارج التطبيق (تُحتسب)']]) : ''}</div>` : ''}
          <div class="hiu-twrap"><table class="hiu-table"><thead><tr><th>شهر المطالبة</th><th>أسطر الملف</th><th>مسجّل سابقاً</th><th>جديد</th><th>قيمة مختلفة</th><th>المحتسب: الآن ← بعد</th></tr></thead><tbody>${body}</tbody></table></div>
          <div class="hiu-toolbar" style="margin-top:10px"><button class="hiu-btn hiu-btn-ok" ${nAdd + nUpd ? '' : 'disabled'} onclick="__ca.mergeSave('${payer}')">إضافة الجديد فقط (${nAdd} جديد، ${nUpd} تحديث)</button><button class="hiu-btn hiu-btn-danger" onclick="__ca.${payer === 'HIO' ? 'hio' : 'uhia'}Save()">استبدال الشهور بالكامل</button><button class="hiu-btn hiu-btn-ghost" onclick="__ca.${payer === 'HIO' ? 'hio' : 'uhia'}Cancel()">إلغاء</button></div>`;
    }
    function linesModalHtml() {
        const m = state.linesModal; if (!m) return '';
        const q = (m.q || '').trim().toLowerCase(), rows = (m.lines || []).filter(l => !q || String(l.patient_name || '').toLowerCase().includes(q) || String(l.national_id || '').includes(q) || String(l.invoice_no || '').includes(q));
        return `<div class="hiu-ov" onclick="if(event.target===this)__ca.closeLines()"><div class="hiu-modal" style="max-width:900px"><div class="hiu-modal-h">${esc(m.label)} — ${fmt(m.lines.length)} مريض · ${fmt(m.lines.reduce((s, l) => s + num(l.amount), 0))} ج.م</div><div class="hiu-modal-b">
          <input class="hiu-in" placeholder="بحث بالاسم أو الرقم القومي أو الفاتورة" value="${esc(m.q || '')}" oninput="__ca.linesQ(this.value)" style="margin-bottom:10px">
          <div class="hiu-twrap" style="max-height:55vh"><table class="hiu-table"><thead><tr><th>الرقم القومي</th><th>المريض</th><th>الفاتورة</th><th>القيمة</th><th>ملاحظة</th></tr></thead><tbody>${rows.slice(0, 600).map(l => `<tr><td class="hiu-num">${esc(l.national_id)}</td><td>${esc(l.patient_name)}</td><td class="hiu-num">${esc(l.invoice_no)}</td><td class="hiu-num">${fmt(l.amount)}</td><td>${l.flag ? B('مراجعة H.I.S.', 'warn') : ''}</td></tr>`).join('')}</tbody></table></div>${rows.length > 600 ? `<div class="hiu-sub">عرض أول 600 من ${rows.length}</div>` : ''}</div>
          <div class="hiu-modal-f"><button class="hiu-btn hiu-btn-ghost" onclick="__ca.closeLines()">إغلاق</button></div></div></div>`;
    }

    /* ───────── TAB 4 — settings & manual balances ───────── */
    function viewSettings(D) {
        const S = D.settings, f = (id, label, v, type, extra) => `<div class="hiu-field"><label class="hiu-lbl">${label}</label><input class="hiu-in" id="cauS_${id}" type="${type || 'text'}" value="${esc(v ?? '')}" ${extra || ''}></div>`;
        const bal = (D.balances || []).map(b => `<tr><td>${GROUP_AR[b.grp] || b.grp}</td><td class="hiu-num">${dmy(b.as_of)}</td><td class="hiu-num">${fmt(b.amount)}</td><td>${esc(b.label || '')}</td><td><button class="hiu-btn hiu-btn-danger hiu-btn-sm" onclick="__ca.delBal('${esc(b.id)}')">حذف</button></td></tr>`).join('');
        return `<div class="hiu-card"><div class="hiu-h">إعدادات المطابقة</div><div class="hiu-toolbar">
            ${f('window_start', 'بداية فترة المراجعة', S.window_start, 'date')}${f('hi_app_cutoff', 'أول شهر مطالبات HIO بالتطبيق (YYYY-MM)', S.hi_app_cutoff, 'month')}${f('tolerance_pct', 'نسبة التسامح %', S.tolerance_pct, 'number', 'step="0.1"')}${f('other_share_pct', 'نسبة الجهات الأخرى % (فارغ = تلقائي)', S.other_share_pct, 'number', 'step="0.1"')}</div>
          <div class="hiu-toolbar" style="margin-top:8px">${f('new_site_start', 'أول يوم خدمة على موقع SMC الجديد (قبله = الموقع القديم)', S.new_site_start, 'date')}</div>
          <div class="hiu-sub" style="margin:10px 0 4px">رصيد افتتاحي: مطالبات داخل لقطة SMC/الخطابات تخص خدمات <b>قبل</b> بداية الفترة (تُخصم من الدليل). اتركه صفراً إن لم يوجد.</div>
          <div class="hiu-toolbar">${f('op_SF', 'نفقة الدولة', S.opening.SF, 'number')}${f('op_HIO', 'التأمين الصحي', S.opening.HIO, 'number')}${f('op_UHIA', 'التأمين الشامل', S.opening.UHIA, 'number')}</div>
          <div class="hiu-toolbar" style="margin-top:12px"><button class="hiu-btn hiu-btn-primary" onclick="__ca.saveSettingsForm()">حفظ الإعدادات</button>${S.closed_through ? `<button class="hiu-btn hiu-btn-danger" onclick="__ca.reopenClose()">إلغاء اعتماد الإغلاق (${monthAr(S.closed_through)})</button>` : ''}</div></div>
        <div class="hiu-card"><div class="hiu-h">التجزئة الشهرية — قوائم الانتظار / زرع النخاع</div><div class="hiu-sub" style="margin-bottom:8px">يُجزَّأ إيراد نفقة الدولة و HIO تلقائياً من قيود الإيراد <b>المباشرة</b>: قسم <b>العمليات (${DEPT_WAITING})</b> = قوائم الانتظار، وفي HIO قسم <b>زرع النخاع (${DEPT_BMT})</b> = زرع النخاع، والباقي مشتريات عادية. القيم المسجّلة ومطالبات المسارين تُدخل من تبويب «التجزئة الشهرية».</div>
          <label style="font-size:13px"><input type="checkbox" ${S.ignore_closing_ledger ? 'checked' : ''} onchange="__ca.toggleIgnoreLedger(this.checked)"> تجاهل بيانات دفتر الإغلاق كلياً — اعتماد القيم المُدخلة يدوياً فقط</label></div>
        <div class="hiu-card"><div class="hiu-h">أرصدة يدوية «غير مطالب بها»</div><div class="hiu-sub" style="margin-bottom:8px">لأي جهة لا يوجد لها مصدر في النظام (مثلاً UHIA غير المطالب به، أو قوائم الانتظار). يُستخدم أحدث رصيد حتى تاريخ المطابقة.</div>
          <div class="hiu-toolbar"><div class="hiu-field"><label class="hiu-lbl">الجهة</label><select class="hiu-in" id="cauM_grp"><option value="SF">نفقة الدولة</option><option value="HIO">التأمين الصحي</option><option value="UHIA">التأمين الشامل</option></select></div>${f('M_as', 'بتاريخ', localToday(), 'date').replace('cauS_', 'cauM_')}${f('M_amt', 'القيمة', '', 'number').replace('cauS_', 'cauM_')}${f('M_lbl', 'البيان', '').replace('cauS_', 'cauM_')}<button class="hiu-btn hiu-btn-ok" onclick="__ca.addBal()">إضافة</button></div>
          ${bal ? `<div class="hiu-twrap" style="margin-top:10px"><table class="hiu-table"><thead><tr><th>الجهة</th><th>بتاريخ</th><th>القيمة</th><th>البيان</th><th></th></tr></thead><tbody>${bal}</tbody></table></div>` : ''}</div>`;
    }

    const dirtyN = () => document.querySelectorAll('.cau-inp.dirty').length;
    const okLeave = () => !dirtyN() || confirm('توجد قيم مُدخلة لم تُحفظ بعد — تجاهلها؟');
    let drillDepth = 0;
    /** nested breakdowns are allowed 5 levels deep (a guard against any accidental cycle) */
    const drillSafe = key => { if (drillDepth > 5) return ''; drillDepth++; try { return drill(key); } finally { drillDepth--; } };
    /* ───────── drill-down: every number is clickable and unfolds what it is made of ───────── */
    const pct = (x, d) => x == null ? '—' : (x * 100).toFixed(d == null ? 1 : d) + '%', f2 = x => x == null ? '—' : x.toFixed(2);
    const nameOfDept = id => (state.D && state.D.depts && state.D.depts[id]) || (Number(id) === DEPT_WAITING ? 'العمليات' : Number(id) === DEPT_BMT ? 'زرع النخاع' : 'قسم #' + id);
    const nameOfFc = id => (state.D && state.D.fcats && state.D.fcats[id]) || ({ 1: 'التأمين الصحي', 4: 'نفقة الدولة', 6: 'التأمين الشامل' })[Number(id)] || 'فئة #' + id;
    /** a clickable number: click → its breakdown opens right under it (in place, no repaint), click again → hidden. Open boxes survive tab switches. */
    const N = (txt, key, cls) => !key ? txt : `<span class="cau-n ${cls || ''} ${state.open.has(key) ? 'on' : ''}" data-k="${esc(key)}" onclick="__ca.dr(this)" title="اضغط لعرض مصدر الرقم">${txt}</span>${state.open.has(key) ? `<div class="cau-bd" data-bk="${esc(key)}">${drillSafe(key)}</div>` : ''}`;
    const bd = (title, rows, note) => `<div class="cau-bd-h"><b>${title}</b><button class="cau-x" onclick="__ca.drk(this.closest('.cau-bd').getAttribute('data-bk'))" title="إخفاء">✕</button></div>${rows.length ? `<table class="cau-bt"><tbody>${rows.map(r => `<tr class="${r.cls || ''}"><td>${r.l}${r.s ? `<span class="cau-sub">${r.s}</span>` : ''}</td><td class="hiu-num" style="text-align:left;white-space:nowrap">${r.v}</td></tr>`).join('')}</tbody></table>` : ''}${note ? `<div class="cau-bn">${note}</div>` : ''}`;
    const RULE = {
        SF: 'قيود إيراد <b>مباشرة</b> فقط (المتقاطعة مستبعدة) بفئة «نفقة الدولة». <b>قوائم الانتظار</b> = ما سُجّل تحت قسم <b>العمليات (9)</b> — والباقي مشتريات عادية.',
        HIO: 'قيود إيراد <b>مباشرة</b> فقط (المتقاطعة مستبعدة) بفئة «التأمين الصحي». <b>قوائم الانتظار</b> = قسم <b>العمليات (9)</b> · <b>زرع النخاع</b> = قسم <b>(3)</b> · الباقي مشتريات عادية.',
        UHIA: 'قيود إيراد <b>مباشرة</b> فقط بفئة «التأمين الشامل» كاملةً.',
    };
    const svcRows = D => memo(D, 'svc', () => serviceMonthly(D));
    const svcVals = (D, m, g, sub) => { const r = svcRows(D).find(x => x.month === m); return r ? { r, P: projectRows([r], sub)[0][g] } : null; };
    const sumN = rows => r2(rows.reduce((s, r) => s + (r.n || 0), 0));
    /** the three payers side by side for one month — what every «ALL» figure is made of */
    function allRows(D, m, sub, kind) {
        return GROUPS.map(p => {
            const v = svcVals(D, m, p, sub), P = v && v.P; let x = null, key = '';
            if (P) {
                if (kind === 'rv') { x = P.revenue; key = `rv|${p}|${sub}|${m}`; }
                else if (kind === 'lg') { x = P.ledgerRev != null ? P.ledgerRev : P.legacy; key = `lg|${p}|${sub}|${m}`; }
                else if (kind === 'cl') { x = P.claimed; key = `cl|svc|${p}|${sub}|${m}`; }
                else { const b = P.revenue != null ? P.revenue : P.ledgerRev; x = (b != null && P.claimed != null) ? r2(b - P.claimed) : null; key = `gp|svc|${p}|${sub}|${m}`; }
            }
            return { l: GROUP_AR[p], v: x == null ? '—' : N(kind === 'gp' ? fmtS(x) : fmt(x), key), n: x };
        });
    }

    function drill(key) {
        const D = state.D, p = key.split('|');
        try {
            switch (p[0]) {
                case 'rv': return drRev(D, p[1], p[2], p[3]);
                case 'lg': return drLegacy(D, p[1], p[2], p[3]);
                case 'cl': return drClaim(D, p[1], p[2], p[3], p[4]);
                case 'gp': return drGap(D, p[1], p[2], p[3], p[4]);
                case 'op': return drOpen(D, p[1], p[2]);
                case 'cu': return drCum(D, p[1], p[2]);
                case 'kp': return drKpi(D, p[1], p[2], p[3]);
                case 'ch': return drChunk(D, p[1], p[2], p[3]);
                case 'wm': return drWm(D, p[1], p[2], p[3]);
                case 'wr': return drWr(D, p[1], p[2]);
                case 'wb': return drWb(D, p[1], p[2]);
            }
        } catch (e) { console.error('[claims-audit] drill', key, e); return bd('تعذّر عرض التفاصيل', [], esc(e && e.message || e)); }
        return '';
    }
    /** revenue of one payer/chunk/month = the direct entries behind it, grouped by financial category ← department */
    function drRev(D, g, sub, m) {
        const ttl = `إيراد ${g === 'ALL' ? 'الثلاثة' : GROUP_AR[g]} · ${CHUNK_AR[sub]} — ${monthAr(m)}`;
        if (g === 'ALL') { const rows = allRows(D, m, sub, 'rv'); rows.push({ l: 'الإجمالي', v: fmt(sumN(rows)), cls: 't' }); return bd(ttl, rows, 'مجموع الجهات الثلاث (الإيراد اليومي المباشر).'); }
        const det = (D.revDetail && D.revDetail[m]) || {};
        const items = Object.values(det).filter(x => groupOf(x.fc) === g && (sub === 'all' || chunkOf(x.fc, x.dept) === sub)).sort((a, b) => b.value - a.value);
        if (!items.length) return bd(ttl, [], 'لا قيود إيراد يومية مباشرة لهذا الجزء في هذا الشهر (إمّا شهر بلا إيراد يومي — فيُقارَن بالقيمة المسجّلة — أو الجزء صفر).');
        const rows = items.map(x => ({ l: `${esc(nameOfFc(x.fc))} ← ${esc(nameOfDept(x.dept))}`, s: `${fmt(x.n)} قيد · ${CHUNK_AR[chunkOf(x.fc, x.dept)]}`, v: fmt(x.value) }));
        if (sub === 'all' && CHUNKS[g].length > 1) CHUNKS[g].forEach(c => rows.push({ l: `<span class="cau-dot ${c}"></span>${CHUNK_AR[c]}`, v: fmt(r2(items.filter(x => chunkOf(x.fc, x.dept) === c).reduce((s, x) => s + x.value, 0))), cls: 'c' }));
        rows.push({ l: 'الإجمالي', v: fmt(r2(items.reduce((s, x) => s + x.value, 0))), cls: 't' });
        return bd(ttl, rows, RULE[g]);
    }
    /** the legacy («recorded») figure: typed by hand, or taken from the closing ledger */
    function drLegacy(D, g, sub, m) {
        const ttl = `الرقم المسجّل (قديم) — ${g === 'ALL' ? 'الثلاثة' : GROUP_AR[g]} · ${CHUNK_AR[sub]} — ${monthAr(m)}`;
        if (g === 'ALL') { const rows = allRows(D, m, sub, 'lg'); rows.push({ l: 'الإجمالي', v: fmt(sumN(rows)), cls: 't' }); return bd(ttl, rows, ''); }
        const lb = ledgerBreakdown(D, m);
        if (!lb || !lb[g] || (!lb[g].total && !lb[g].src)) return bd(ttl, [], 'لا يوجد رقم مسجّل لهذا الشهر — أدخله من «التجزئة الشهرية ← إدخال القيم المسجّلة».');
        const man = D.mv && D.mv.legacy && D.mv.legacy[m] && D.mv.legacy[m][g], rows = [];
        if (man) Object.keys(man).forEach(s => { if (sub !== 'all' && subFold(g, s) !== sub) return; rows.push({ l: CHUNK_AR[s], s: 'مُدخل يدوياً' + (man[s].note ? ' — ' + esc(man[s].note) : ''), v: fmt(man[s].amount), n: man[s].amount }); });
        else (D.breakdown || []).filter(r => ym(r.period_month) === m && bucketClass(r.bucket_name).grp === g && (sub === 'all' || subFold(g, bucketClass(r.bucket_name).sub) === sub)).forEach(r => rows.push({ l: esc(r.bucket_name), s: 'دفتر الإغلاق', v: fmt(r.claimed_amount), n: num(r.claimed_amount) }));
        rows.push({ l: 'الإجمالي', v: fmt(sumN(rows)), cls: 't' });
        return bd(ttl, rows, man ? 'قيمة مُدخلة يدوياً — تحلّ محل بيانات دفتر الإغلاق لهذه الجهة.' : 'من دفتر الإغلاق (monthly_revenue_claimed_breakdown). يمكنك إدخال قيمة يدوية بدلاً منها.');
    }
    /** the file-based («regular») claim of one payer/month and the rows it is made of */
    function claimRegular(D, ctx, g, m) {
        if (g === 'SF') {
            if (ctx === 'mo') {
                const e = mEnd(m), pe = mEnd(addM(m, -1)), a = snapAt(D, e), b = snapAt(D, pe);
                if (!a || !b || a.snapshot_date === b.snapshot_date) return { rows: [], value: null, note: 'لا توجد لقطتا SMC مختلفتان لحساب ما أُرسل خلال الشهر.' };
                const dl = smcDelta(a, b), A = a._by || {}, B = b._by || {}, hs = Object.keys(A).filter(h => B[h]), rows = [];
                hs.forEach(h => { const ta = smcTotals(A[h]).total, tb = smcTotals(B[h]).total, tag = hs.length > 1 ? ` (مستشفى ${h})` : ''; rows.push({ l: `لقطة SMC ${dmy(A[h].snapshot_date)}${tag}`, s: 'أحدث لقطة حتى نهاية الشهر', v: fmt(ta), n: ta }, { l: `− لقطة SMC ${dmy(B[h].snapshot_date)}${tag}`, s: 'أحدث لقطة حتى نهاية الشهر السابق', v: fmt(tb), n: -tb }); });
                return { rows, value: dl.value, note: 'الزيادة بين لقطتين لكل مستشفى = ما أُرسل إلى SMC خلال الشهر.' + (dl.fresh.length ? ' (مستشفى ' + dl.fresh.join(', ') + ': أول لقطة — بلا أساس للمقارنة بعد)' : '') };
            }
            const rw = svcRows(D).find(x => x.month === m), P = rw && rw.SF;
            if (!P || P.claimedReg == null) return { rows: [], value: null, note: 'لا يوجد دفتر خدمة لهذا الشهر.' };
            return { rows: [{ l: 'أدوية', v: fmt(P.drug), n: P.drug }, { l: 'خدمات أخرى', v: fmt(P.service), n: P.service }], value: P.claimedReg, note: `دفتر خدمة نفقة الدولة (بتاريخ الصرف الفعلي) · ${fmt(P.receipts)} إيصال · نطاق ${fmt(P.low)} – ${fmt(P.high)}. يقابل «المشتريات العادية» — قوائم الانتظار لها مسار مطالبة آخر.` };
        }
        const lc = letterClaimed(D, g, m), list = batchesIn(D, g, m, true), app = g === 'HIO' ? appClaimedBetween(D, mStart(m), mEnd(m)) : 0;
        const rows = list.map(b => ({ l: esc(b.label), s: `${b.status === 'pending_delivery' ? 'بانتظار التسليم' : 'سُلّم'} · ${b.lines_count ? fmt(b.lines_count) + ' مريض' : 'إجمالي فقط'}`, v: fmt(batchTotal(b)), n: batchTotal(b) }));
        if (ctx === 'mo' && lc.src === 'ledger') rows.push({ l: 'الرقم المسجّل (لا خطاب لهذا الشهر)', s: 'مُدخل يدوياً أو من دفتر الإغلاق', v: fmt(lc.total), n: lc.total });
        if (g === 'HIO' && app && (ctx === 'mo' || lc.src === 'app')) rows.push({ l: 'مطالبات التطبيق (إجمالي قبل الخصم)', v: fmt(app), n: app });
        const value = ctx === 'svc' ? (lc.src === 'letter' ? lc.total : lc.src === 'app' ? app : null) : r2(lc.total + app);
        return { rows, value, note: value == null ? 'لا خطاب ولا مطالبات تطبيق لهذا الشهر.' : '' };
    }
    function drClaim(D, ctx, g, sub, m) {
        const who = g === 'ALL' ? 'الثلاثة' : GROUP_AR[g], ttl = `مطالب ${who} · ${CHUNK_AR[sub]} — ${monthAr(m)}`;
        if (g === 'ALL') { const rows = allRows(D, m, sub, 'cl'); rows.push({ l: 'الإجمالي', v: fmt(sumN(rows)), cls: 't' }); return bd(ttl, rows, '«—» = جهة بلا مصدر مطالبات لهذا الشهر.'); }
        const useEx = g !== 'UHIA' && !(g === 'HIO' && letterClaimed(D, 'HIO', m).src === 'ledger');
        if (sub === 'regular') { const r = claimRegular(D, ctx, g, m); return bd(ttl + ' (من الملفات)', r.rows.concat(r.value == null ? [] : [{ l: 'الإجمالي', v: fmt(r.value), cls: 't' }]), r.note); }
        if (sub === 'waiting' || sub === 'bmt') {
            if (!MV_ALLOWED.claimed[g] || !MV_ALLOWED.claimed[g].includes(sub)) return bd(ttl, [], `ليس لـ${who} مسار «${CHUNK_AR[sub]}».`);
            const row = manualClaimedExtra(D, g, m).rows.find(x => x.sub === sub);
            if (!row) return bd(ttl, [], 'لم تُدخل قيمة لهذا الشهر — أدخلها من «التجزئة الشهرية ← إدخال مطالبات قوائم الانتظار / زرع النخاع».');
            if (row.source === 'register') return bd(ttl, [{ l: 'من سجل مطالبات قوائم الانتظار', s: esc(row.note || ''), v: N(fmt(row.amount), `wr|${g}|${m}`) }], useEx ? 'مجموع مطالبات الشهر في السجل (جدول audit_waiting_claims) — تُضاف إلى مطالب الشهر. اضغط الرقم لترى المرضى. إدخال قيمة يدوية لهذا الشهر يتقدّم على السجل.' : 'لا تُضاف لمطالب هذا الشهر لأن مطالب HIO فيه هو الرقم المسجّل (يشمل هذه الأجزاء) — تجنّباً للعدّ المزدوج.');
            return bd(ttl, [{ l: 'قيمة مُدخلة يدوياً', s: esc(row.note || row.source || ''), v: fmt(row.amount) }], useEx ? 'تُضاف إلى مطالب الشهر.' : 'لا تُضاف لمطالب هذا الشهر لأن مطالب HIO فيه هو الرقم المسجّل (يشمل هذه الأجزاء) — تجنّباً للعدّ المزدوج.');
        }
        const reg = claimRegular(D, ctx, g, m), ex = useEx ? manualClaimedExtra(D, g, m) : null, rows = [];
        rows.push({ l: `<span class="cau-dot regular"></span>${CHUNK_AR.regular}`, s: 'من ملفات المطالبات', v: reg.value == null ? '—' : N(fmt(reg.value), `cl|${ctx}|${g}|regular|${m}`) });
        (MV_ALLOWED.claimed[g] || []).forEach(s => rows.push({ l: `<span class="cau-dot ${s}"></span>${CHUNK_AR[s]}`, s: s === 'waiting' && ex && ex.fromRegister ? 'من سجل المطالبات' : 'مُدخل يدوياً', v: ex && (s === 'waiting' ? ex.hasWaiting : ex.hasBmt) ? N(fmt(s === 'waiting' ? ex.waiting : ex.bmt), `cl|${ctx}|${g}|${s}|${m}`) : '—' }));
        rows.push({ l: 'الإجمالي', v: reg.value == null ? '—' : fmt(r2(reg.value + (ex ? ex.total : 0))), cls: 't' });
        return bd(ttl, rows, reg.value == null ? reg.note : (!useEx && g === 'HIO' ? 'مطالب هذا الشهر هو الرقم المسجّل: لا تُضاف إليه أجزاء مُدخلة (عدّ مزدوج).' : ''));
    }
    function drGap(D, ctx, g, sub, m) {
        const who = g === 'ALL' ? 'الثلاثة' : GROUP_AR[g], ttl = `الفرق ${who} · ${CHUNK_AR[sub]} — ${monthAr(m)}`;
        if (ctx === 'mo') {
            const x = monthlyRows(D, m, m)[0].groups[g];
            return bd(ttl, [{ l: 'الإيراد (نظام الإيرادات)', s: CHUNKS[g].length > 1 ? CHUNKS[g].map(c => `${CHUNK_AR[c]} ${fmt(x.revenueChunks[c])}`).join(' · ') : '', v: N(fmt(x.revenue), `rv|${g}|all|${m}`) },
                { l: '− المطالب خلال الشهر', v: x.claimed == null ? '—' : N(fmt(x.claimed), `cl|mo|${g}|all|${m}`) }, { l: '− تغيّر الرصيد المفتوح', v: N(fmtS(x.dOpen), `op|${g}|${m}`) }, { l: 'الفرق', v: x.gap == null ? '—' : fmtS(x.gap), cls: 't' }],
                x.note ? esc(x.note) : 'فرق موجب = إيراد لم تقابله مطالبة بعد. المطالبات تتأخر عن الخدمات فراقب التراكمي.');
        }
        if (g === 'ALL') { const rows = allRows(D, m, sub, 'gp'); rows.push({ l: 'الإجمالي', v: fmtS(sumN(rows)), cls: 't' }); return bd(ttl, rows, ''); }
        const v = svcVals(D, m, g, sub); if (!v) return bd(ttl, [], '');
        const P = v.P, daily = v.r.hasDaily, base = P.revenue != null ? P.revenue : P.ledgerRev;
        return bd(ttl, [{ l: daily ? 'الإيراد (نظام الإيرادات)' : 'الرقم المسجّل (قديم) — بديل الإيراد', v: base == null ? '—' : N(fmt(base), daily ? `rv|${g}|${sub}|${m}` : `lg|${g}|${sub}|${m}`) },
            { l: '− المطالب', v: P.claimed == null ? '—' : N(fmt(P.claimed), `cl|svc|${g}|${sub}|${m}`) }, { l: 'الفرق', v: (base != null && P.claimed != null) ? fmtS(r2(base - P.claimed)) : '—', cls: 't' }],
            'فرق موجب = إيراد بلا مطالبة مقابلة بعد · سالب = مطالبات أكبر من إيراد الشهر (طبيعي مع تأخر المطالبة).');
    }
    function drOpen(D, g, m) {
        const e = mEnd(m), pe = mEnd(addM(m, -1)), man1 = manualAt(D, e), man0 = manualAt(D, pe), rows = [];
        if (g === 'SF') { const a = pendingSF(D.pendingItems, e), b = pendingSF(D.pendingItems, pe); rows.push({ l: 'قرارات معلقة — نهاية الشهر', s: `${fmt(a.count)} بند`, v: fmt(a.value) }, { l: 'قرارات معلقة — نهاية الشهر السابق', s: `${fmt(b.count)} بند`, v: fmt(b.value) }); }
        else if (g === 'HIO') rows.push({ l: 'صرف التطبيق بلا مطالبة — نهاية الشهر', v: fmt(appUnclaimedAt(D, e)) }, { l: 'صرف التطبيق بلا مطالبة — نهاية الشهر السابق', v: fmt(appUnclaimedAt(D, pe)) });
        rows.push({ l: 'رصيد يدوي — نهاية الشهر', v: fmt(man1[g]) }, { l: 'رصيد يدوي — الشهر السابق', v: fmt(man0[g]) }, { l: 'التغيّر (آخر − أول)', v: fmtS(r2(openAt(D, g, e) - openAt(D, g, pe))), cls: 't' });
        return bd(`تغيّر الرصيد المفتوح — ${GROUP_AR[g]} — ${monthAr(m)}`, rows, 'الرصيد المفتوح = خدمات غير مطالَب بها بعد؛ زيادته تُخصم من فجوة الشهر.');
    }
    /** cumulative reconciliation lines */
    function drCum(D, name, arg) {
        const asOf = state.asOf || D.today, E = memo(D, 'ev|' + asOf, () => evalAt(D, asOf)), S = D.settings, from = S.window_start, ms = monthsBetween(from, asOf);
        const lo = m => mStart(m) < from ? from : mStart(m), hi = m => mEnd(m) > asOf ? asOf : mEnd(m);
        const per = (ttl, fn, note) => { const rows = []; let t = 0; ms.forEach(m => { const x = fn(m); if (x == null) return; const v = typeof x === 'number' ? x : x.v; if (!v) return; t += v; rows.push({ l: monthAr(m), s: (typeof x === 'object' && x.s) || '', v: typeof x === 'object' && x.k ? N(fmt(v), x.k) : fmt(v) }); }); rows.push({ l: 'الإجمالي', v: fmt(r2(t)), cls: 't' }); return bd(ttl, rows, note); };
        const letters = (payer, pend) => m => { const list = batchesIn(D, payer, m, true).filter(b => (b.status === 'pending_delivery') === pend), v = r2(list.reduce((s, b) => s + batchTotal(b), 0)); return v ? { v, s: list.map(b => esc(b.label)).join('، ') } : null; };
        switch (name) {
            case 'rev':
                if (arg === 'total') return bd('إجمالي الإيراد', ['SF', 'HIO', 'UHIA', 'OTHER', 'LEGACY'].filter(k => E.revenue[k]).map(k => ({ l: k === 'LEGACY' ? 'إجماليات الأشهر القديمة (بلا توزيع)' : k === 'OTHER' ? 'جهات أخرى' : GROUP_AR[k], v: N(fmt(E.revenue[k]), `cu|rev|${k}`) })).concat([{ l: 'الإجمالي', v: fmt(E.revenue.total), cls: 't' }]), 'مجموع قيود الإيراد <b>المباشرة</b> من بداية الفترة حتى تاريخ المطابقة + إجماليات الأشهر القديمة التي لا قيود يومية لها.');
                return per(`إيراد ${arg === 'LEGACY' ? 'الأشهر القديمة' : arg === 'OTHER' ? 'جهات أخرى' : GROUP_AR[arg]} — شهراً بشهر`, m => { const rv = sumRevenue(D, lo(m), hi(m)), v = rv[arg]; return v ? { v, k: CHUNKS[arg] ? `rv|${arg}|all|${m}` : '', s: CHUNKS[arg] && CHUNKS[arg].length > 1 ? CHUNKS[arg].map(c => `${CHUNK_AR[c]} ${fmt(rv.chunks[arg][c])}`).join(' · ') : '' } : null; }, RULE[arg] || '');
            case 'revc': { const [g, c] = arg.split('.'); return per(`إيراد ${GROUP_AR[g]} — ${CHUNK_AR[c]} — شهراً بشهر`, m => { const v = sumRevenue(D, lo(m), hi(m)).chunks[g][c]; return v ? { v, k: `rv|${g}|${c}|${m}` } : null; }, RULE[g]); }
            case 'smc': {
                const sn = E.snap; if (!sn) return bd('لقطة SMC', [], 'لا توجد لقطة حتى هذا التاريخ.');
                const st = sn.stages || {}, T = { review: 'قيد المراجعة', accounts: 'بالحسابات (تم الصرف، غير مسدد)', unsent: 'لم تُرسل بعد', returned: 'مرتجعة للمستشفى', paid: 'مسدّدة' }[arg];
                const stg = k => ({ l: SMC_STAGES[k].ar, s: `${fmt(st[k] ? st[k].count : 0)} فاتورة (${k})`, v: st[k] && st[k].value != null ? fmt(st[k].value) : '—' });
                const rows = arg === 'review' ? ['A01', 'A02', 'A0'].map(stg) : arg === 'unsent' ? [stg('P')] : arg === 'returned' ? [stg('R01')] : arg === 'paid' ? [{ l: 'إجمالي قيمة الفواتير المسددة (اللوحة)', s: `${fmt(sn.paid_count)} فاتورة`, v: fmt(sn.paid_value) }] : (st.PAID && st.PAID.value != null ? [stg('PAID')] : [{ l: 'الفواتير غير المسددة (اللوحة)', s: `${fmt(sn.unpaid_count)} فاتورة`, v: fmt(sn.unpaid_value) }]);
                return bd(`نفقة الدولة — ${T}`, rows, `لقطة ${dmy(sn.snapshot_date)} (المصدر: ${esc(sn.source || '—')}) — تراكمية منذ ${sn.date_from ? dmy(sn.date_from) : 'بداية الفترة'}.`);
            }
            case 'hioL': return per('التأمين الصحي — خطابات (قبل التطبيق)', letters('HIO', false), 'خطابات مسلّمة لأشهر ما قبل مطالبات التطبيق؛ بعدها يحلّ التطبيق محلها.');
            case 'hioP': return per('التأمين الصحي — مطالبات بانتظار التسليم', letters('HIO', true));
            case 'uhiaL': return per('التأمين الشامل — خطابات', letters('UHIA', false));
            case 'uhiaP': return per('التأمين الشامل — بانتظار التسليم', letters('UHIA', true));
            case 'hioApp': return per('التأمين الصحي — مطالبات التطبيق (حسب شهر توليد المطالبة)', m => { const v = appClaimedBetween(D, lo(m), hi(m)); return v ? { v } : null; }, 'إجمالي بنود المشتريات داخل مطالبات ولّدها التطبيق قبل أي خصم.');
            case 'led': { const gs = arg === 'both' ? ['HIO', 'UHIA'] : [arg]; return per('أشهر بلا خطابات — الرقم المسجّل', m => { let v = 0; const s = []; gs.forEach(p => { const lc = letterClaimed(D, p, m); if (lc.src === 'ledger') { const b = ledgerBreakdown(D, m); v += lc.ledger; s.push(`${GROUP_AR[p]} ${fmt(lc.ledger)} (${b && b[p].src === 'manual' ? 'مُدخل' : 'دفتر الإغلاق'})`); } }); return v ? { v, s: s.join(' · ') } : null; }, 'للأشهر التي لا خطاب لها: الرقم المُدخل في «التجزئة الشهرية» أولاً ثم دفتر الإغلاق.'); }
            case 'pend': {
                const byM = {}, rows = [];
                (D.pendingItems || []).forEach(i => { const d = dayOf(i.dispensing_date || i.order_dispensing_date || i.created_at); if (!d || d > asOf) return; if (i.order_status === 'completed' && (!i.completed_at || dayOf(i.completed_at) <= asOf)) return; const o = byM[ym(d)] || (byM[ym(d)] = { n: 0, v: 0 }); o.n++; o.v += num(i.total_value); });
                Object.keys(byM).sort().forEach(k => rows.push({ l: monthAr(k), s: `${fmt(byM[k].n)} بند`, v: fmt(r2(byM[k].v)) })); rows.push({ l: 'الإجمالي', v: fmt(E.parts.pendingSF.value), cls: 't' });
                return bd('قرارات معلقة — حسب شهر الصرف', rows, 'من وحدة متابعة القرارات المغلقة: بنود لم تكتمل بعد.');
            }
            case 'man': { const rows = GROUPS.map(g => { const b = (D.balances || []).filter(x => x.grp === g && x.as_of <= asOf).sort((a, c) => c.as_of.localeCompare(a.as_of))[0]; return b ? { l: GROUP_AR[g], s: `${dmy(b.as_of)} ${esc(b.label || '')}`, v: fmt(b.amount) } : null; }).filter(Boolean); rows.push({ l: 'الإجمالي', v: fmt(E.parts.manual.SF + E.parts.manual.HIO + E.parts.manual.UHIA), cls: 't' }); return bd('أرصدة يدوية «غير مطالب بها»', rows, 'أحدث رصيد لكل جهة حتى تاريخ المطابقة (تبويب الإعدادات).'); }
            case 'clw': { const [g, s] = arg.split('.'); return per(`${GROUP_AR[g]} — مطالبات ${CHUNK_AR[s]} (مُدخلة يدوياً)`, m => { if (g === 'HIO' && letterClaimed(D, 'HIO', m).src === 'ledger') return null; const ex = manualClaimedExtra(D, g, m), v = s === 'waiting' ? ex.waiting : ex.bmt; return v ? { v, k: `cl|svc|${g}|${s}|${m}` } : null; }, 'مسار مطالبة مستقل لا تحويه ملفات المطالبات المرفوعة؛ يُدخل شهرياً من «التجزئة الشهرية».'); }
            case 'oth': return bd('جهات أخرى متوقعة', [{ l: 'إيراد جهات أخرى (كاش/متعاقدين) مسجّل', v: fmt(E.revenue.OTHER) }, { l: `× النسبة ${(E.otherShare * 100).toFixed(2)}%`, s: S.other_share_pct !== '' && S.other_share_pct != null ? 'نسبة مُدخلة في الإعدادات' : 'محسوبة: إيراد الجهات الأخرى ÷ الأشهر الموزّعة', v: '' }, { l: 'على إجمالي الإيراد', v: N(fmt(E.revenue.total), 'cu|rev|total') }, { l: 'المتوقع', v: fmt(E.expectedOther), cls: 't' }], 'إيراد يُحصَّل فوراً ولا يدخل دورة المطالبات. قوائم الانتظار وزرع النخاع <b>ليست</b> منه — لها مسار مطالبة خاص.');
            case 'ev': return bd('إجمالي المفسَّر', [{ l: 'مطالب — نفقة الدولة', v: fmt(E.claimed.SF || 0) }, { l: 'مطالب — التأمين الصحي', v: fmt(E.claimed.HIO) }, { l: 'مطالب — التأمين الشامل', v: fmt(E.claimed.UHIA) }, { l: 'مفتوح — نفقة الدولة', v: fmt(E.open.SF) }, { l: 'مفتوح — التأمين الصحي', v: fmt(E.open.HIO) }, { l: 'مفتوح — التأمين الشامل', v: fmt(E.open.UHIA) }, { l: 'جهات أخرى متوقعة', v: N(fmt(E.expectedOther), 'cu|oth') }].concat(E.openingAdj ? [{ l: '− رصيد افتتاحي', v: fmt(-E.openingAdj) }] : [], [{ l: 'الإجمالي', v: fmt(E.evidence), cls: 't' }]));
            case 'gap': return bd('الفجوة', [{ l: 'إجمالي الإيراد', v: N(fmt(E.revenue.total), 'cu|rev|total') }, { l: '− إجمالي المفسَّر', v: N(fmt(E.evidence), 'cu|ev') }, { l: 'الفجوة', v: fmtS(E.gap), cls: 't' }], `${(E.gapPct * 100).toFixed(2)}% من الإيراد · التسامح ${num(S.tolerance_pct)}%`);
        }
        return '';
    }
    /** KPI cards of the service-month analysis */
    function drKpi(D, g, chunk, name) {
        const an = payerAnalysis(projectRows(svcRows(D), chunk), g, num(D.settings.tolerance_pct) || 2), pts = an.pts;
        const T = { n: 'أشهر المقارنة', mean: 'نسبة المطالب ÷ الإيراد', r: 'الارتباط (الشهر نفسه)', bias: 'الانحياز التراكمي', out: 'أشهر شاذة', slope: 'ميل الفرق / شهر' }[name];
        const F = { n: 'كل شهر مكتمل له إيراد يومي وقيمة مطالبة يدخل المقارنة.', mean: 'متوسط (مطالب ÷ إيراد) عبر الأشهر.', r: 'معامل بيرسون بين إيراد الشهر ومطالبه (4 أشهر على الأقل).', bias: 'مجموع الفروق ÷ مجموع الإيراد — موجب = إيراد أكبر من المطالب.', out: 'شهر تبعد نسبته عن وسيط النسب بأكثر من 2.5 انحراف متين (MAD).', slope: 'ميل خط الانحدار للفرق الشهري عبر الأشهر.' }[name];
        const ttl = `${T} — ${CHUNK_AR[chunk]} · ${g === 'ALL' ? 'الثلاثة' : GROUP_AR[g]}`;
        if (!pts.length) return bd(ttl, [], 'لا أشهر مقارنة بعد.');
        return bd(ttl, pts.map(r => { const a = an.by[r.month], rev = an.val(r, 'revenue'), cl = an.val(r, 'claimed'); return { l: monthAr(r.month), s: name === 'r' || name === 'n' ? `إيراد ${fmt(rev)} · مطالب ${fmt(cl)}` : '', v: name === 'n' ? '✓' : name === 'mean' ? pct(a.ratio) : name === 'r' ? '' : name === 'bias' ? `${fmtS(a.gap)}<span class="cau-sub">تراكمي ${fmtS(a.cum)}</span>` : name === 'out' ? (a.outlier ? '<b style="color:#b91c1c">شاذ</b> ' : '') + f2(a.rz) : fmtS(a.gap) }; }), F);
    }
    /** chunk KPI cards: the months a total is made of */
    function drChunk(D, g, sub, metric) {
        const ser = chunkSeries(svcRows(D), g, sub).filter(x => !x.current && x.rev != null && (metric === 'rev' || x.claimed != null));
        const T = { rev: 'إيراد', clm: 'مطالب', gap: 'فرق' }[metric], key = x => metric === 'rev' ? `rv|${g}|${sub}|${x.month}` : metric === 'clm' ? `cl|svc|${g}|${sub}|${x.month}` : `gp|svc|${g}|${sub}|${x.month}`;
        const val = x => metric === 'rev' ? x.rev : metric === 'clm' ? x.claimed : x.gap, txt = x => metric === 'gap' ? fmtS(val(x)) : fmt(val(x));
        const rows = ser.map(x => ({ l: monthAr(x.month), v: N(txt(x), key(x)), n: val(x) })); rows.push({ l: 'الإجمالي', v: metric === 'gap' ? fmtS(sumN(rows)) : fmt(sumN(rows)), cls: 't' });
        return bd(`${T} ${GROUP_AR[g]} — ${CHUNK_AR[sub]} (أشهر لها إيراد يومي)`, rows, metric === 'rev' ? RULE[g] : 'الأشهر التي لها إيراد يومي ومطالبة معاً فقط.');
    }

    /* ══ waiting-list tab: patient register · match with revenue · import ═══════════════════════════════════ */
    const WL_BUCKETS = [['1 Paid', 'مسدّدة'], ['2 Claimed - not yet paid', 'مطالَب بها — لم تُسدَّد'], ['3 Refused', 'مرفوضة'], ['4 Not yet claimed', 'لم تُطالَب بعد']];
    const WL_LIMIT = 120;
    const wlRevN = D => memo(D, 'wlrev', () => wlRevRows(D.wlRev || []));
    const wlRes = D => memo(D, `wlm|${state.wl.days}|${state.wl.cov}`, () => matchWaiting(wlRevN(D), D.wl || [], { days: state.wl.days, from: state.wl.cov ? state.wl.cov + '-01' : '' }));
    const patCell = (name, nid) => `${esc(name || '—')}${nid ? `<span class="cau-sub" dir="ltr">${esc(nid)}</span>` : ''}`;
    const bdW = (title, heads, rows, note) => `<div class="cau-bd-h"><b>${title}</b><button class="cau-x" onclick="__ca.drk(this.closest('.cau-bd').getAttribute('data-bk'))" title="إخفاء">✕</button></div>${rows.length ? `<div class="cau-wide"><table class="cau-bt"><thead><tr>${heads.map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr class="${r.cls || ''}">${r.c.map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : ''}${note ? `<div class="cau-bn">${note}</div>` : ''}`;
    const WM_TITLE = { rev: 'كل قيود إيراد قوائم الانتظار', pair: 'قيود مطابَقة بمطالبة', diff: 'مطابَقة لكن بفرق في القيمة', revonly: 'إيراد بلا مطالبة ولا أثر في السجل', revuncl: 'إيراد لحالة معروفة لم تُطالَب بعد', claim: 'مطالبات الشهر', claimonly: 'مطالبات بلا قيد إيراد مقابل', outside: 'مطالبات عن خدمات قبل بداية تغطية الإيراد', unclaimed: 'حالات في السجل لم تُطالَب بعد' };
    const WM_NOTE = {
        rev: 'كل قيد = مريض في قسم العمليات (9) تحت هذه الجهة. «لا مطالبة» = لم يُعثر على مطالبته في السجل ضمن النافذة.',
        pair: 'المطابقة: نفس الجهة + نفس المريض (رقم قومي أو رقم قرار؛ ثم الاسم) + تاريخ الخدمة ضمن النافذة من تاريخ الإيراد. كل قيد ومطالبة يُستعملان مرة واحدة.',
        diff: 'الفرق = قيمة قيد الإيراد − قيمة المطالبة. موجب = الإيراد أكبر من المطالَب به.',
        revonly: 'مريض سُجّل إيراده ولا مطالبة له ولا حالة في السجل: إمّا لم تُرفع مطالبته بعد في ملف التفصيل، أو أن بياناته (الرقم القومي/القرار/الاسم) تختلف بين النظامين.',
        revuncl: 'الحالة موجودة في السجل (أُجريت) لكن لم تُطالَب بعد — فرق توقيت متوقع وليس خطأ.',
        claim: 'مطالبات هذا الشهر كما في السجل، مع قيد الإيراد المطابِق لها إن وُجد.',
        claimonly: 'مطالبة بلا قيد إيراد: راجع تسجيل الإيراد لهذا المريض (أو وسّع النافذة إن كان تاريخ الإيراد بعيداً عن تاريخ الخدمة).',
        outside: 'تاريخ خدمتها قبل أول قيد إيراد تفصيلي — لا يمكن مقارنتها بعد (تُستبعد من المقارنة).',
        unclaimed: 'حالات في السجل بلا مطالبة (لم تُفوتر، أو مرفوضة ماليًا).' };
    /** drill: the patients behind a figure of the match view */
    function drWm(D, kind, g, m) {
        const res = wlRes(D), rows = wlRows(res, kind, g, m), sc = (a, k) => r2(a.reduce((s, x) => s + (x[k] || 0), 0));
        const ttl = `${WM_TITLE[kind]} — ${g === 'ALL' ? 'الجهتان' : GROUP_AR[g]}${m === 'all' ? '' : ' · ' + monthAr(m)}`;
        const show = rows.slice(0, WL_LIMIT), body = show.map(x => ({ c: [patCell(x.name, x.nid), dmy(x.sdate) || '—', dmy(x.rdate) || '—', x.rev == null ? '—' : fmt(x.rev), x.claim == null ? '—' : fmt(x.claim), x.diff == null ? '—' : `<span class="cau-gap ${Math.abs(x.diff) > 0.5 ? 'bad' : 'ok'}">${fmtS(x.diff)}</span>`, `${x.cmonth ? monthAr(x.cmonth) : '—'}${x.status ? `<span class="cau-sub">${esc(x.status)}</span>` : ''}${x.note ? `<span class="cau-sub">${esc(x.note)}</span>` : ''}`, esc(x.basis) || '—'] }));
        if (rows.length) body.push({ cls: 't', c: [`الإجمالي (${rows.length})`, '', '', fmt(sc(rows, 'rev')), fmt(sc(rows, 'claim')), kind === 'diff' || kind === 'pair' ? fmtS(sc(rows, 'diff')) : '', '', ''] });
        return bdW(ttl, ['المريض', 'تاريخ الخدمة', 'تاريخ الإيراد', 'الإيراد', 'المطالبة', 'الفرق', 'شهر المطالبة / الحالة', 'أساس المطابقة'], body, `${WM_NOTE[kind]}${rows.length > WL_LIMIT ? `<br>عُرض أكبر ${WL_LIMIT} من ${rows.length} — الكل في ملف Excel («تصدير المطابقة»).` : ''}${rows.length ? '' : '<br>لا بنود.'}`);
    }
    /** drill: register rows — claimed in a month (m) or by status bucket */
    function drWr(D, g, m) {
        const rows = wlCases(D, g, { month: m }), s = r2(rows.reduce((a, r) => a + num(r.claim_value), 0)), show = rows.slice(0, WL_LIMIT);
        const body = show.map(r => ({ c: [patCell(r.patient_name, r.national_id), dmy(r.service_date), fmt(r.claim_value), `${esc(r.status_bucket || r.claim_status || '—')}${r.ever_refused ? '<span class="cau-sub">رُفضت/أُعيدت سابقاً</span>' : ''}`, esc(r.operation || '—'), r.claim_id ? esc(r.claim_id) : '—'] }));
        if (rows.length) body.push({ cls: 't', c: [`الإجمالي (${rows.length})`, '', fmt(s), '', '', ''] });
        return bdW(`مطالبات ${g === 'ALL' ? 'الجهتين' : GROUP_AR[g]} — ${monthAr(m)}`, ['المريض', 'تاريخ الخدمة', 'المطالبة', 'الحالة', 'العملية', 'رقم المطالبة'], body, `من سجل المطالبات (جدول audit_waiting_claims) — مطالبات شهر ${monthAr(m)} بحسب «شهر المطالبة».${rows.length > WL_LIMIT ? `<br>عُرض أكبر ${WL_LIMIT} من ${rows.length}.` : ''}`);
    }
    function drWb(D, g, bucket) {
        const rows = wlCases(D, g, { bucket }), s = r2(rows.reduce((a, r) => a + num(r.claim_value), 0)), show = rows.slice(0, WL_LIMIT), lab = (WL_BUCKETS.find(b => b[0] === bucket) || [0, bucket])[1];
        const body = show.map(r => ({ c: [patCell(r.patient_name, r.national_id), dmy(r.service_date), r.claim_value == null ? '—' : fmt(r.claim_value), r.claim_month ? monthAr(ym(r.claim_month)) : '—', esc(r.final_status || r.case_status || '—'), esc(r.refusal_reason || r.flags || '')] }));
        if (rows.length) body.push({ cls: 't', c: [`الإجمالي (${rows.length})`, '', fmt(s), '', '', ''] });
        return bdW(`${lab} — ${g === 'ALL' ? 'الجهتان' : GROUP_AR[g]}`, ['المريض', 'تاريخ الخدمة', 'المطالبة', 'شهر المطالبة', 'الحالة النهائية', 'سبب / تنبيه'], body, rows.length > WL_LIMIT ? `عُرض أكبر ${WL_LIMIT} من ${rows.length}.` : '');
    }

    function viewWl(D) {
        const W = state.wl, nav = [['match', 'المطابقة مع الإيراد (مريض بمريض)'], ['reg', 'سجل المطالبات الشهري'], ['imp', 'استيراد / تحديث السجل']].map(([k, t]) => `<button class="hiu-chip ${W.sub === k ? 'active' : ''}" onclick="__ca.wlSub('${k}')">${t}</button>`).join('');
        const miss = D.errors && D.errors.wl && isMissingTable(D.errors.wl) ? notice('جدول <b dir="ltr">audit_waiting_claims</b> غير موجود — شغّل <b dir="ltr">claims-audit-migration-v4.sql</b> مرة واحدة في Supabase ثم حدّث الصفحة.', 'bad') : '';
        return `${miss}<div class="hiu-card"><div class="cau-tabs" style="margin:0">${nav}</div></div>${W.sub === 'imp' ? wlImportView(D) : W.sub === 'reg' ? wlRegisterView(D) : wlMatchView(D)}`;
    }
    function wlRegisterView(D) {
        const W = state.wl, rows = D.wl || [];
        if (!rows.length) return `<div class="hiu-card">${notice('السجل فارغ — ارفع ملف تفصيل قوائم الانتظار من تبويب «استيراد / تحديث السجل».', 'info')}</div>`;
        const claimed = rows.filter(r => r.claim_value != null), tot = r2(claimed.reduce((s, r) => s + num(r.claim_value), 0));
        const bk = b => { const x = rows.filter(r => String(r.status_bucket || '') === b[0]); return { n: x.length, v: r2(x.reduce((s, r) => s + num(r.claim_value), 0)) }; };
        const kp = (l, v, s2, c) => `<div class="hiu-kpi ${c || ''}"><div class="l">${l}</div><div class="v">${v}</div><div class="s">${s2 || ''}</div></div>`;
        const kpis = `<div class="hiu-kpis">${kp('حالات في السجل', N(fmt(rows.length), 'wb|ALL|'), `${fmt(claimed.length)} مطالَب بها · ${fmt(rows.length - claimed.length)} بلا مطالبة`)}${kp('إجمالي المطالَب به', fmt(tot), `${Object.keys(D.wlIdx || {}).length} شهر مطالبة`, 'cau-k-waiting')}${WL_BUCKETS.map(b => { const x = bk(b); return kp(b[1], N(fmt(x.v), `wb|ALL|${b[0]}`), `${fmt(x.n)} حالة`); }).join('')}</div>`;
        const months = new Set(Object.keys(D.wlIdx || {})); ['legacy', 'claimed'].forEach(k => Object.keys((D.mv && D.mv[k]) || {}).forEach(m => { const o = D.mv[k][m]; if ((o.SF && o.SF.waiting) || (o.HIO && o.HIO.waiting)) months.add(m); }));
        const chk = (m, g) => {
            const v = wlVsTyped(D, m, g), reg = v.reg == null ? '—' : N(fmt(v.reg), `wr|${g}|${m}`) + `<span class="cau-sub">${fmt(v.n)} مريض</span>`;
            let note = '';
            if (v.typed != null) note = v.diff == null ? `<span class="cau-sub">مُدخل (${v.typedKind === 'claimed' ? 'مطالبات' : 'مسجّل قديم'}): ${fmt(v.typed)} — لا سجل لهذا الشهر بعد</span>` : Math.abs(v.diff) < 1 ? `<span class="cau-sub" style="color:#15803d">✓ يطابق المُدخل (${fmt(v.typed)})</span>` : `<span class="cau-gap warn">Δ ${fmtS(v.diff)}</span><span class="cau-sub">السجل ${fmt(v.reg)} مقابل مُدخل ${v.typedKind === 'claimed' ? 'مطالبات' : 'قديم'} ${fmt(v.typed)}</span>`;
            else if (v.reg != null) note = '<span class="cau-sub">لا مُدخل — يُعتمد السجل</span>';
            return `<td class="hiu-num">${reg}${note}</td>`;
        };
        const body = [...months].sort().reverse().map(m => `<tr><td><b>${monthAr(m)}</b></td>${chk(m, 'SF')}${chk(m, 'HIO')}</tr>`).join('');
        return `<div class="hiu-card"><div class="hiu-h">سجل مطالبات قوائم الانتظار</div>${kpis}
          ${notice('أرقام السجل تغذّي «المطالب — قوائم الانتظار» تلقائياً لكل شهر. القيمة المُدخلة يدوياً (تبويب التجزئة الشهرية) تتقدّم عليها إن وُجدت، وتظهر هنا مقارنتها بالسجل لتكتشف أي اختلاف.', 'info')}
          <div class="cau-grid-wrap"><table class="hiu-table"><thead><tr><th>شهر المطالبة</th><th class="cau-th-waiting">${GROUP_AR.SF} — قوائم الانتظار</th><th class="cau-th-waiting">${GROUP_AR.HIO} — قوائم الانتظار</th></tr></thead><tbody>${body}</tbody></table></div></div>`;
    }
    function wlMatchView(D) {
        const W = state.wl, g = W.payer;
        if (!(D.wl || []).length) return `<div class="hiu-card">${notice('لا يوجد سجل مطالبات بعد — ارفع الملف من تبويب «استيراد / تحديث السجل».', 'info')}</div>`;
        const errs = D.errors && D.errors.wlrev ? notice('تعذّر تحميل قيود الإيراد التفصيلية (قسم العمليات): ' + esc(D.errors.wlrev.message || D.errors.wlrev), 'bad') : '';
        const revN = wlRevN(D); if (!revN.length) return `<div class="hiu-card">${errs}${notice('لا توجد قيود إيراد مباشرة لقسم العمليات (9) تحت نفقة الدولة / التأمين الصحي في الفترة المحمّلة — لا مقارنة ممكنة بعد. سجل المطالبات محفوظ ويظهر في تبويب «سجل المطالبات الشهري».', 'warn')}</div>`;
        const res = wlRes(D), mo = wlMonthly(res), G = x => g === 'ALL' || x === g, sel = (a, f) => a.filter(x => G(f(x))), sv = (a, f) => r2(a.reduce((s, x) => s + f(x), 0));
        const pairs = sel(res.pairs, p => p.r.grp), rev = sel(res.rev, r => r.grp), ro = sel(res.revOnly, r => r.grp), ru = sel(res.unclaimedPairs, p => p.r.grp), co = sel(res.claimOnly, c => c.grp), out = sel(res.outside, c => c.grp), df = pairs.filter(p => Math.abs(p.diff) > 0.5);
        const chipsG = [['ALL', 'الجهتان'], ['SF', 'نفقة الدولة'], ['HIO', 'التأمين الصحي']].map(([k, t]) => `<button class="hiu-chip ${g === k ? 'active' : ''}" onclick="__ca.wlPayer('${k}')">${t}</button>`).join('');
        const chipsD = [7, 14, 30, 60].map(d => `<button class="hiu-chip ${W.days === d ? 'active' : ''}" onclick="__ca.wlDays(${d})">±${d} يوم</button>`).join('');
        const K = (l, v, s2, c) => `<div class="hiu-kpi ${c || ''}"><div class="l">${l}</div><div class="v">${v}</div><div class="s">${s2 || ''}</div></div>`;
        const kpis = `<div class="hiu-kpis">${K('قيود إيراد قوائم الانتظار', N(fmt(sv(rev, r => r.value)), `wm|rev|${g}|all`), `${fmt(rev.length)} قيد · من ${dmy(res.from)}`, 'cau-k-all')}
          ${K('مطابَقة بمطالبة', N(fmt(pairs.length), `wm|pair|${g}|all`), `فرق القيمة الإجمالي ${fmtS(sv(pairs, p => p.diff))}`, 'cau-k-regular')}
          ${K('مطابَقة بفرق قيمة', N(fmt(df.length), `wm|diff|${g}|all`), `مجموع الفروق ${fmtS(sv(df, p => p.diff))}`, df.length ? 'cau-k-waiting' : '')}
          ${K('إيراد بلا مطالبة ولا حالة', N(fmt(sv(ro, r => r.value)), `wm|revonly|${g}|all`), `${fmt(ro.length)} قيد`, ro.length ? 'cau-k-bmt' : '')}
          ${K('إيراد بانتظار المطالبة (معروف)', N(fmt(sv(ru, p => p.r.value)), `wm|revuncl|${g}|all`), `${fmt(ru.length)} مريض`)}
          ${K('مطالبات بلا قيد إيراد', N(fmt(sv(co, c => num(c.claim_value))), `wm|claimonly|${g}|all`), `${fmt(co.length)} مطالبة`, co.length ? 'cau-k-bmt' : '')}</div>`;
        const gapV = r2(sv(pairs, p => p.diff) + sv(ro, r => r.value) + sv(ru, p => p.r.value) - sv(co, c => num(c.claim_value)));
        const ident = `<div class="cau-ident">الفجوة المقارَنة (إيراد − مطالَب) = <b>${fmtS(gapV)}</b> = فروق المطابَقات ${N(fmtS(sv(pairs, p => p.diff)), `wm|diff|${g}|all`)} + إيراد بلا مطالبة ${N(fmt(sv(ro, r => r.value)), `wm|revonly|${g}|all`)} + إيراد بانتظار المطالبة ${N(fmt(sv(ru, p => p.r.value)), `wm|revuncl|${g}|all`)} − مطالبات بلا إيراد ${N(fmt(sv(co, c => num(c.claim_value))), `wm|claimonly|${g}|all`)}</div>`;
        const agg = (tbl, m, k) => ['SF', 'HIO'].filter(G).reduce((a, x) => { const o = tbl[m] && tbl[m][x]; return o ? { n: a.n + (o[k + 'N'] != null ? o[k + 'N'] : o.n), v: r2(a.v + (o[k + 'Value'] != null ? o[k + 'Value'] : o.value)) } : a; }, { n: 0, v: 0 });
        const mset = [...new Set([...Object.keys(mo.rev), ...Object.keys(mo.clm)])].sort();
        const sum2 = (tbl, m, f) => ['SF', 'HIO'].filter(G).reduce((a, x) => a + ((tbl[m] && tbl[m][x]) ? f(tbl[m][x]) : 0), 0);
        const body = mset.map(m => {
            const rv = sum2(mo.rev, m, o => o.value), rn = sum2(mo.rev, m, o => o.n), pn = sum2(mo.rev, m, o => o.pairN), pc = sum2(mo.rev, m, o => o.pairClaim), dN = sum2(mo.rev, m, o => o.diffN), dS = sum2(mo.rev, m, o => o.diff), oV = sum2(mo.rev, m, o => o.onlyValue), oN = sum2(mo.rev, m, o => o.onlyN), uV = sum2(mo.rev, m, o => o.unclValue), uN = sum2(mo.rev, m, o => o.unclN);
            const cv = sum2(mo.clm, m, o => o.value), cn = sum2(mo.clm, m, o => o.n), kV = sum2(mo.clm, m, o => o.onlyValue), kN = sum2(mo.clm, m, o => o.onlyN);
            const cell = (v, n, key, unit, tn) => n ? `${N(fmt(v), key)}<span class="cau-sub">${fmt(n)} ${unit}</span>` : '<span class="cau-gap mute">—</span>';
            return `<tr><td><b>${monthAr(m)}</b></td>
              <td class="hiu-num">${cell(rv, rn, `wm|rev|${g}|${m}`, 'قيد')}</td><td class="hiu-num">${cell(pc, pn, `wm|pair|${g}|${m}`, 'مطابَق')}</td>
              <td class="hiu-num">${dN ? `${N(`<span class="cau-gap bad">${fmtS(r2(dS))}</span>`, `wm|diff|${g}|${m}`)}<span class="cau-sub">${fmt(dN)} مريض بفرق</span>` : (pn ? '<span class="cau-gap ok">0</span>' : '<span class="cau-gap mute">—</span>')}</td>
              <td class="hiu-num">${cell(oV, oN, `wm|revonly|${g}|${m}`, 'بلا مطالبة')}${uN ? `<span class="cau-sub">+ بانتظار المطالبة ${N(fmt(uV), `wm|revuncl|${g}|${m}`)} (${fmt(uN)})</span>` : ''}</td>
              <td class="hiu-num" style="border-right:2px solid #cbd5e1">${cell(cv, cn, `wm|claim|${g}|${m}`, 'مطالبة')}</td><td class="hiu-num">${cell(kV, kN, `wm|claimonly|${g}|${m}`, 'بلا قيد إيراد')}</td></tr>`;
        }).join('');
        const covIn = `<label style="font-size:12px;color:#475569">بداية التغطية <input type="month" class="hiu-in" style="width:auto;display:inline-block;padding:3px 6px" value="${esc(W.cov || ym(res.from))}" onchange="__ca.wlCov(this.value)"></label>${W.cov ? '<button class="hiu-btn hiu-btn-ghost" onclick="__ca.wlCov(\'\')">تلقائي</button>' : ''}`;
        return `<div class="hiu-card"><div class="hiu-h">مطابقة قيود الإيراد بالمطالبات — مريض بمريض</div>${errs}
          <div class="cau-chips" style="margin-bottom:8px"><span class="lbl">الجهة:</span>${chipsG}<span class="lbl" style="margin-inline-start:10px">نافذة التاريخ:</span>${chipsD}${covIn}<button class="hiu-btn hiu-btn-ghost" onclick="__ca.wlExport()">⬇ تصدير المطابقة (Excel)</button></div>
          ${notice('يُطابَق كل قيد إيراد في قسم العمليات (9) مع مطالبة نفس المريض (رقم قومي أو رقم قرار ثم الاسم) وتاريخ خدمتها ضمن النافذة. ما لا يطابق يُصنَّف: إيراد بلا مطالبة · إيراد لحالة معروفة لم تُطالَب بعد · مطالبة بلا إيراد. اضغط أي رقم لترى المرضى خلفه.', 'info')}
          ${kpis}${ident}${out.length ? `<div class="hiu-sub" style="margin:6px 0">${N(fmt(out.length) + ' مطالبة', `wm|outside|${g}|all`)} (${fmt(sv(out, c => num(c.claim_value)))} ج.م) عن خدمات قبل ${dmy(res.from)} استُبعدت من المقارنة لعدم وجود إيراد تفصيلي يقابلها.</div>` : ''}
          <div class="cau-grid-wrap"><table class="hiu-table"><thead><tr><th rowspan="2">الشهر</th><th colspan="4" style="text-align:center">حسب شهر الإيراد</th><th colspan="2" style="text-align:center;border-right:2px solid #cbd5e1">حسب شهر المطالبة</th></tr><tr><th>قيود الإيراد</th><th>مطابَق بمطالبة</th><th>فرق القيمة</th><th>إيراد بلا مطالبة</th><th style="border-right:2px solid #cbd5e1">المطالبات</th><th>مطالبات بلا إيراد</th></tr></thead><tbody>${body}</tbody></table></div></div>`;
    }
    function wlImportView(D) {
        const W = state.wl, pv = W.preview, rows = D.wl || [];
        const last = rows.reduce((m, r) => (r.updated_at && r.updated_at > m ? r.updated_at : m), '');
        const up = `<div class="hiu-card"><div class="hiu-h">رفع ملف تفصيل قوائم الانتظار</div>
          ${notice('ارفع ملف Excel بنفس أعمدة ملف التفصيل (case_id · sector · service_date · national_id · patient_name · claim_month · claim_value · …). السجل يُحدَّث بـ <b>case_id</b>: الجديد يُضاف، وما تغيّر (قيمة/حالة/شهر) يُحدَّث، وما لم يتغيّر يُترك. كرّر الرفع بعد كل دفعة مطالبات جديدة — لا يُحذف شيء أبداً.', 'info')}
          <div class="hiu-toolbar"><input type="file" accept=".xlsx,.xls,.csv" onchange="__ca.wlFile(this.files[0]); this.value=''"></div>
          <div class="hiu-sub" style="margin-top:8px">في السجل الآن: <b>${fmt(rows.length)}</b> حالة${rows.length ? ` · آخر تحديث ${esc(String(last).slice(0, 10)) || '—'}` : ''}.</div></div>`;
        if (!pv) return up;
        if (pv.error) return up + `<div class="hiu-card">${notice(esc(pv.error), 'bad')}<button class="hiu-btn hiu-btn-ghost" onclick="__ca.wlCancel()">إغلاق</button></div>`;
        const df = pv.diff, nSave = df.fresh.length + df.changed.length;
        const kp = (l, v, c) => `<div class="hiu-kpi ${c || ''}"><div class="l">${l}</div><div class="v">${v}</div></div>`;
        const mrows = pv.months.map(x => `<tr><td><b>${monthAr(x.m)}</b></td><td>${GROUP_AR[x.g]}</td><td class="hiu-num">${fmt(x.b.n)} · ${fmt(x.b.value)}</td><td class="hiu-num">${fmt(x.a.n)} · ${fmt(x.a.value)}</td><td class="hiu-num"><span class="cau-gap ${Math.abs(x.a.value - x.b.value) < 0.5 && x.a.n === x.b.n ? 'mute' : (x.a.value < x.b.value ? 'bad' : 'ok')}">${fmtS(r2(x.a.value - x.b.value))}</span></td></tr>`).join('');
        const lab = { claim_value: 'القيمة', claim_month: 'شهر المطالبة', claim_status: 'حالة المطالبة', case_status: 'حالة الحالة', final_status: 'الحالة النهائية', status_bucket: 'الفئة', claim_id: 'رقم المطالبة', patient_name: 'الاسم', national_id: 'الرقم القومي', service_date: 'تاريخ الخدمة', ever_refused: 'رُفضت سابقاً', grp: 'الجهة' };
        const chRows = df.changed.slice(0, 15).map(c => `<tr><td>${patCell(c.row.patient_name, c.row.national_id)}</td><td>${c.fields.map(f => `${lab[f] || f}: <span class="cau-sub" style="display:inline">${esc(wlNorm(f, c.before[f]) || '—')} ← ${esc(wlNorm(f, c.row[f]) || '—')}</span>`).join('<br>')}</td></tr>`).join('');
        return up + `<div class="hiu-card"><div class="hiu-h">معاينة قبل الحفظ — ${esc(pv.fileName)}</div>
          <div class="hiu-kpis">${kp('صفوف صالحة', fmt(pv.parsed.rows.length))}${kp('جديدة', fmt(df.fresh.length), 'cau-k-regular')}${kp('متغيّرة', fmt(df.changed.length), 'cau-k-waiting')}${kp('بلا تغيير', fmt(df.same))}${kp('مرفوضة', fmt(pv.parsed.bad.length), pv.parsed.bad.length ? 'cau-k-bmt' : '')}</div>
          ${df.regress.length ? notice(`⚠ ${fmt(df.regress.length)} حالة كانت مطالَباً بها وأصبحت بلا مطالبة أو بقيمة أقل في الملف الجديد — تأكد أن الملف أحدث من السجل وليس أقدم.`, 'warn') : ''}${pv.parsed.dupes ? notice(`${fmt(pv.parsed.dupes)} صف مكرر لنفس case_id داخل الملف — اعتُمد الأخير.`, 'info') : ''}
          ${mrows ? `<div class="cau-grid-wrap" style="max-height:38vh"><table class="hiu-table"><thead><tr><th>شهر المطالبة</th><th>الجهة</th><th>السجل الآن (عدد · قيمة)</th><th>بعد الحفظ</th><th>الفرق</th></tr></thead><tbody>${mrows}</tbody></table></div>` : ''}
          ${chRows ? `<details style="margin-top:10px"><summary style="cursor:pointer;font-weight:700;font-size:13px">أمثلة على الحالات المتغيّرة (${Math.min(15, df.changed.length)} من ${fmt(df.changed.length)})</summary><table class="hiu-table"><tbody>${chRows}</tbody></table></details>` : ''}
          ${pv.parsed.bad.length ? `<details style="margin-top:10px"><summary style="cursor:pointer;font-weight:700;font-size:13px;color:#b91c1c">صفوف مرفوضة (${fmt(pv.parsed.bad.length)})</summary><div class="cau-bn">${pv.parsed.bad.slice(0, 20).map(esc).join('<br>')}${pv.parsed.bad.length > 20 ? '<br>…' : ''}</div></details>` : ''}
          <div class="hiu-toolbar" style="margin-top:12px"><button class="hiu-btn hiu-btn-ok" ${nSave ? '' : 'disabled'} onclick="__ca.wlSave()">💾 حفظ ${fmt(nSave)} حالة (${fmt(df.fresh.length)} جديدة + ${fmt(df.changed.length)} محدّثة)</button><button class="hiu-btn hiu-btn-ghost" onclick="__ca.wlCancel()">إلغاء</button></div></div>`;
    }

    /* ───────── TAB — chunks («التجزئة الشهرية»): revenue & claims split into regular / waiting list / BMT, plus the entry grids ───────── */
    const ENTRY_COLS = { legacy: [['SF', 'regular'], ['SF', 'waiting'], ['HIO', 'regular'], ['HIO', 'waiting'], ['HIO', 'bmt'], ['UHIA', 'regular']], claimed: [['SF', 'waiting'], ['HIO', 'waiting'], ['HIO', 'bmt']] };
    function viewChunks(D) {
        const sub = state.ch.sub, nav = [['cmp', 'المقارنة بالتجزئة'], ['legacy', 'إدخال القيم المسجّلة (أشهر بلا إيراد)'], ['claimed', 'إدخال مطالبات قوائم الانتظار / زرع النخاع']].map(([k, t]) => `<button class="hiu-chip ${sub === k ? 'active' : ''}" onclick="__ca.chSub('${k}')">${t}</button>`).join('');
        const miss = D.errors && D.errors.mv && isMissingTable(D.errors.mv) ? notice('جدول <b dir="ltr">audit_monthly_values</b> غير موجود — شغّل <b dir="ltr">claims-audit-migration-v3.sql</b> مرة واحدة في Supabase ثم حدّث الصفحة.', 'bad') : '';
        return `${miss}<div class="hiu-card"><div class="cau-tabs" style="margin:0">${nav}</div></div>${sub === 'cmp' ? chunkCompare(D) : entryGrid(D, sub)}`;
    }
    function chunkCompare(D) {
        const g = state.ch.payer, all = svcRows(D), chunks = CHUNKS[g], keys = ['all'].concat(chunks), series = {}, ix = {};
        keys.forEach(c => { series[c] = chunkSeries(all, g, c); ix[c] = {}; series[c].forEach(x => { ix[c][x.month] = x; }); });
        const chips = [['SF', 'نفقة الدولة'], ['HIO', 'التأمين الصحي']].map(([k, t]) => `<button class="hiu-chip ${g === k ? 'active' : ''}" onclick="__ca.chPayer('${k}')">${t}</button>`).join('');
        const totRev = r2(series.all.filter(x => !x.current && x.rev != null).reduce((a, x) => a + x.rev, 0));
        const kcard = c => {
            const s = series[c].filter(x => !x.current && x.rev != null), rev = r2(s.reduce((a, x) => a + x.rev, 0)), pr = s.filter(x => x.claimed != null), cl = r2(pr.reduce((a, x) => a + x.claimed, 0)), gp = r2(pr.reduce((a, x) => a + x.gap, 0));
            return `<div class="hiu-kpi cau-k-${c}"><div class="l">${c === 'all' ? 'إجمالي ' + GROUP_AR[g] : CHUNK_AR[c]}</div><div class="v">${N(fmt(rev), `ch|${g}|${c}|rev`)}</div><div class="s">${c === 'all' ? `${s.length} شهر بإيراد يومي` : `${totRev ? (rev / totRev * 100).toFixed(1) : '—'}% من إيراد ${GROUP_AR[g]}`}<br>مطالب (${pr.length} شهر) ${N(fmt(cl), `ch|${g}|${c}|clm`)} · فرق ${N(fmtS(gp), `ch|${g}|${c}|gap`)}</div></div>`;
        };
        const noClaim = c => c === 'regular' ? 0 : all.filter(r => r.hasDaily && !r.current && r[g].revenueChunks && r[g].revenueChunks[c] > 0 && r[g].claimedReg != null && r[g].claimedChunks[c] == null).length;
        const warns = chunks.filter(c => c !== 'regular').map(c => ({ c, n: noClaim(c) })).filter(x => x.n).map(x => notice(`مطالبات «${CHUNK_AR[x.c]}» غير مُدخلة لـ <b>${x.n}</b> شهر له إيراد في هذا الجزء — فرق الإجمالي (وفرق هذا الجزء) يتضمّن إيراداً لم تُسجَّل مطالبته بعد. أدخلها من «إدخال مطالبات قوائم الانتظار / زرع النخاع».`, 'warn')).join('');
        const th = keys.map(c => `<th class="cau-th-${c}">${CHUNK_AR[c]}</th>`).join('');
        const cell = (c, m) => {
            const x = ix[c][m]; if (!x) return '<span class="cau-gap mute">—</span>'; const base = x.rev != null ? x.rev : x.led;
            if ((base == null || base === 0) && x.claimed == null) return '<span class="cau-gap mute">—</span>';
            return `<div class="cau-trio"><div><i>${x.rev != null ? 'إيراد' : 'مسجّل'}</i><span>${base == null ? '—' : N(fmt(base), x.rev != null ? `rv|${g}|${c}|${m}` : `lg|${g}|${c}|${m}`)}</span></div>
              <div><i>مطالب</i><span>${x.claimed == null ? '<span class="cau-gap mute">لا مصدر</span>' : N(fmt(x.claimed), `cl|svc|${g}|${c}|${m}`)}</span></div>
              <div><i>فرق</i><span>${x.gap == null ? '—' : N(`<span class="cau-gap ${tone(x.gap, base)}">${fmtS(x.gap)}</span>`, `gp|svc|${g}|${c}|${m}`)}</span></div></div>`;
        };
        const body = all.slice().reverse().map(r => `<tr><td class="hiu-num"><b>${monthAr(r.month)}</b>${r.current ? '<span class="cau-sub">جارٍ — غير مكتمل</span>' : ''}${!r.hasDaily && !r.current ? '<span class="cau-sub">بلا إيراد يومي — قيمة مسجّلة</span>' : ''}</td>${keys.map(c => `<td>${cell(c, r.month)}</td>`).join('')}</tr>`).join('');
        return `<div class="hiu-card"><div class="hiu-h">إيراد ومطالبات ${GROUP_AR[g]} بالتجزئة</div>
          <div class="hiu-sub" style="margin-bottom:8px">الإيراد يُجزَّأ تلقائياً من قيود الإيراد <b>المباشرة</b> حسب القسم: <b>العمليات (9)</b> = قوائم الانتظار${g === 'HIO' ? '، <b>زرع النخاع (3)</b> = زرع النخاع،' : '،'} والباقي مشتريات عادية. للأشهر بلا إيراد يومي يُستعمل الرقم المسجّل. <b>اضغط أي رقم</b> لترى من أين جاء، واضغطه ثانيةً لإخفائه.</div>
          <div class="cau-tabs" style="margin-bottom:10px">${chips}</div>${warns}
          <div class="hiu-kpis">${keys.map(kcard).join('')}</div>
          <div class="cau-grid-wrap"><table class="hiu-table"><thead><tr><th>الشهر</th>${th}</tr></thead><tbody>${body}</tbody></table></div></div>`;
    }
    function entryGrid(D, kind) {
        const cols = ENTRY_COLS[kind], V = state.ch, all = svcRows(D);
        const months = all.filter(r => kind === 'claimed' || V.allMonths || (!r.hasDaily && !r.current)).slice().reverse();
        const cur = (m, g, s) => { const x = D.mv && D.mv[kind] && D.mv[kind][m] && D.mv[kind][m][g] && D.mv[kind][m][g][s]; return x ? x.amount : null; };
        const closing = (m, g, s) => { if (kind !== 'legacy') return null; const lb = ledgerBreakdown(D, m, { closingOnly: true }); if (!lb || !lb[g]) return null; return foldChunks(g, lb[g])[s] || null; };
        const gh = []; cols.forEach(([g]) => { if (gh.length && gh[gh.length - 1].g === g) gh[gh.length - 1].n++; else gh.push({ g, n: 1 }); });
        const head = `<tr><th rowspan="2">الشهر</th>${gh.map(x => `<th colspan="${x.n}" style="text-align:center">${GROUP_AR[x.g]}</th>`).join('')}<th rowspan="2">إجمالي المحفوظ</th></tr><tr>${cols.map(([g, s]) => `<th class="cau-th-${s}">${CHUNK_AR[s]}</th>`).join('')}</tr>`;
        const body = months.map(r => {
            const m = r.month; let tot = 0;
            const tds = cols.map(([g, s]) => { const v = cur(m, g, s), c = closing(m, g, s); if (v != null) tot += v; return `<td><input class="hiu-in cau-inp" type="number" step="0.01" id="cauV_${kind}_${m}_${g}_${s}" data-mv="${kind}" data-m="${m}" data-g="${g}" data-s="${s}" data-o="${v == null ? '' : v}" data-c="${c == null ? '' : c}" value="${v == null ? '' : v}" placeholder="${c ? fmt(c) : ''}" oninput="__ca.mvInput(this)"></td>`; }).join('');
            return `<tr><td class="hiu-num"><b>${monthAr(m)}</b>${r.current ? '<span class="cau-sub">جارٍ</span>' : ''}${kind === 'legacy' && r.hasDaily ? '<span class="cau-sub">له إيراد يومي — القيمة للمقارنة فقط</span>' : ''}</td>${tds}<td class="hiu-num"><b>${tot ? fmt(r2(tot)) : '—'}</b></td></tr>`;
        }).join('');
        const intro = kind === 'legacy'
            ? 'القيم هنا هي <b>المطالب المسجّل في بياناتك القديمة</b> لكل جهة وجزء (عادي / قوائم انتظار / زرع نخاع). تُستعمل بديلاً للإيراد في الأشهر التي لا إيراد يومي لها، وتحلّ محل أرقام دفتر الإغلاق للجهة التي تُدخل لها قيماً — فلا اعتماد على وحدة الإغلاق. الأرقام الرمادية داخل الخانات هي ما في دفتر الإغلاق (للاسترشاد).'
            : 'مطالبات مسار قوائم الانتظار / زرع النخاع <b>غير الموجودة</b> في ملفات المطالبات المرفوعة (لقطات SMC وخطابات HIO). تُضاف إلى «المطالب» الشهري. لا تُضاف في شهر مطالب HIO فيه هو الرقم المسجّل (فهو يشملها) تجنّباً للعدّ المزدوج. لاحقاً سيكتب سكربت الموقع اليومي نفس هذه القيم تلقائياً.';
        const ignore = kind === 'legacy' ? `<label style="font-size:13px"><input type="checkbox" ${D.settings.ignore_closing_ledger ? 'checked' : ''} onchange="__ca.toggleIgnoreLedger(this.checked)"> تجاهل بيانات دفتر الإغلاق كلياً (اعتماد المُدخل هنا فقط)</label><label style="font-size:13px"><input type="checkbox" ${V.allMonths ? 'checked' : ''} onchange="__ca.chMonths(this.checked)"> عرض كل الأشهر</label>` : '';
        return `<div class="hiu-card"><div class="hiu-h">${kind === 'legacy' ? 'إدخال القيم المسجّلة — أشهر بلا إيراد يومي' : 'إدخال مطالبات قوائم الانتظار / زرع النخاع'}</div>${notice(intro, 'info')}
          <div class="hiu-toolbar" style="margin-bottom:10px"><button class="hiu-btn hiu-btn-ok" onclick="__ca.mvSave('${kind}')">💾 حفظ التغييرات <span id="cauDirty"></span></button>${kind === 'legacy' ? '<button class="hiu-btn hiu-btn-ghost" onclick="__ca.mvFillClosing()">نسخ أرقام دفتر الإغلاق للخانات الفارغة</button>' : ''}${ignore}</div>
          ${months.length ? `<div class="cau-grid-wrap"><table class="hiu-table"><thead>${head}</thead><tbody>${body}</tbody></table></div>` : '<div class="hiu-empty">لا أشهر بلا إيراد يومي — فعّل «عرض كل الأشهر» لإدخال قيم للمقارنة.</div>'}
          <details style="margin-top:12px"><summary style="cursor:pointer;font-weight:700;font-size:13px">لصق من Excel</summary><div class="hiu-sub" style="margin:6px 0">الصق أسطراً: <b>الشهر</b> ⇥ ${cols.map(([g, s]) => `${GROUP_AR[g]} ${CHUNK_AR[s]}`).join(' ⇥ ')} (الشهر مثل 2025-07 أو 07/2025 أو Jul 2025؛ الخانة الفارغة أو «-» تُترك كما هي). تُعبّأ الخانات للمراجعة ولا يُحفظ شيء قبل الضغط على «حفظ».</div>
            <textarea class="hiu-in" id="cauV_paste_${kind}" placeholder="2025-07&#9;800000&#9;120000&#9;..."></textarea><button class="hiu-btn hiu-btn-ghost" style="margin-top:6px" onclick="__ca.mvPaste('${kind}')">تعبئة الجدول من اللصق</button></details></div>`;
    }


    /* ═════════════════════════════════════════════════════════════════════════
     *  ACTIONS (wired to inline handlers as window.__ca.*)
     * ═════════════════════════════════════════════════════════════════════════ */
    /** Excel import/export needs SheetJS (global XLSX). If the host app did not load it, load it once from cdnjs instead of failing silently. */
let xlsxLoading = null;
const ensureXLSX = () => {
    if (typeof XLSX !== 'undefined') return Promise.resolve(true);
    if (!xlsxLoading) xlsxLoading = new Promise(res => { const sc = document.createElement('script'); sc.src = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js'; sc.onload = () => res(typeof XLSX !== 'undefined'); sc.onerror = () => { xlsxLoading = null; res(false); }; document.head.appendChild(sc); });
    return xlsxLoading;
};
const val = id => { const e = document.getElementById(id); return e ? e.value : ''; };
    const guard = fn => async (...a) => { try { return await fn(...a); } catch (e) { console.error('[claims-audit]', e); toast('خطأ: ' + (e && e.response && e.response.data && (e.response.data.message || e.response.data.hint) || e.message || e), 'error'); } };
    const afterWrite = async () => { await refreshAudit(); paint(); };
    const readFile = (f, as) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(r.error); as === 'buf' ? r.readAsArrayBuffer(f) : r.readAsText(f); });

    async function reload(force) {
        state.busy = true; state.loadMsg = 'جاري تحميل المصادر...'; paint();
        try { state.D = await loadAll((d, n, name) => { state.loadMsg = `تم تحميل ${d} من ${n} (${name})`; const el = root(); const m = el && el.querySelector('.hiu-empty div'); if (m) m.textContent = state.loadMsg; }, { force: !!force }); if (!state.asOf) state.asOf = state.D.today; }
        catch (e) { console.error(e); toast('تعذّر تحميل البيانات: ' + (e.message || e), 'error'); }
        state.busy = false; paint();
    }

    const A = {
        tab: k => { if (!okLeave()) return; state.tab = k; paint(); },
        reload: guard(() => reload(true)),
        setAsOf: v => { state.asOf = v; paint(); },
        payer: p => { state.letters.payer = p; state.letters.uhiaPreview = null; state.letters.hioPreview = null; paint(); },
        toggleForm: () => { state.letters.form = !state.letters.form; paint(); },

        acceptClose: guard(async () => {
            const D = state.D, asOf = state.asOf || D.today;
            if (asOf !== mEnd(ym(asOf))) return toast('اختر آخر يوم في الشهر لاعتماد الإغلاق (مثلاً ' + dmy(mEnd(addM(ym(D.today), -1))) + ')', 'warning');
            const E = evalAt(D, asOf);
            const note = prompt(`اعتماد إغلاق الماضي حتى ${monthAr(ym(asOf))}\nالفجوة الحالية: ${fmtS(E.gap)} ج.م (${(E.gapPct * 100).toFixed(2)}%)\n\nاكتب تفسير/ملاحظة الفرق المقبول:`, '');
            if (note === null) return;
            await saveSettings({ closed_through: ym(asOf), accepted: { asOf, gap: E.gap, revenue: E.revenue.total, evidence: E.evidence, note, at: localToday() } });
            await afterWrite(); toast('تم اعتماد الإغلاق — الأشهر التالية تُطابَق شهراً بشهر', 'success');
        }),
        reopenClose: guard(async () => { if (!confirm('إلغاء اعتماد الإغلاق؟')) return; await saveSettings({ closed_through: '', accepted: null }); await afterWrite(); }),
        saveSettingsForm: guard(async () => {
            const prevStart = state.D.settings.window_start;
            const patch = { window_start: val('cauS_window_start') || DEFAULTS.window_start, hi_app_cutoff: val('cauS_hi_app_cutoff'), new_site_start: val('cauS_new_site_start') || DEFAULTS.new_site_start, tolerance_pct: num(val('cauS_tolerance_pct') || 2), other_share_pct: val('cauS_other_share_pct'), opening: { SF: num(val('cauS_op_SF')), HIO: num(val('cauS_op_HIO')), UHIA: num(val('cauS_op_UHIA')) } };
            await saveSettings(patch); toast('تم الحفظ', 'success');
            if (patch.window_start !== prevStart) await reload(true); else await afterWrite();
        }),
        addBal: guard(async () => {
            const amount = val('cauM_M_amt'); if (amount === '') return toast('أدخل القيمة', 'warning');
            await write('post', 'audit_manual_balances', [{ grp: val('cauM_grp'), as_of: val('cauM_M_as') || localToday(), amount: num(amount), label: val('cauM_M_lbl') || null }], 'return=minimal'); await afterWrite();
        }),
        delBal: guard(async id => { if (!confirm('حذف الرصيد؟')) return; await write('delete', `audit_manual_balances?id=eq.${id}`); await afterWrite(); }),

        /* ── SMC ── */
        bmHint: () => toast('اسحب هذا الزر إلى شريط الإشارات (Bookmarks). إن لم يعمل السحب استخدم «نسخ الكود» وألصقه كعنوان لإشارة جديدة.', 'info'),
        copyBookmarklet: guard(async () => { await navigator.clipboard.writeText('javascript:(' + encodeURIComponent('' + smcCollectorSource) + ')()'); toast('تم نسخ الكود — الصقه في خانة العنوان (URL) لإشارة مرجعية جديدة', 'success'); }),
        smcFile: guard(async f => {
            if (!f) return; const text = await readFile(f), name = f.name.toLowerCase();
            let snap = null, json = null; try { json = JSON.parse(text); } catch (_) { }
            if (json && json.log) snap = parseSmcHar(json);
            else if (json && json.stages) snap = buildSnapshot(json);
            else if (!json && /<html|<table|<div/i.test(text)) { const p = parseSmcDashboardHtml(text); snap = buildSnapshot({ ...p, stages: {}, source: 'html' }); toast('ملف HTML يحتوي الأعداد فقط — أدخل قيم المراحل يدوياً أو استخدم الـ HAR/Bookmarklet', 'warning'); }
            if (!snap) return toast('لم أتعرف على محتوى الملف (' + name + ')', 'error');
            state.smc.draft = { ...snap, _counts: Object.fromEntries(Object.entries(snap.stages).map(([k, v]) => [k, v.count])) }; paint();
        }),
        smcPaste: guard(async () => {
            const t = val('cauSmcPaste').trim(); if (!t) return;
            const j = JSON.parse(t); const snap = buildSnapshot(j); state.smc.draft = snap; paint();
        }),
        smcSave: guard(async () => {
            const d = state.smc.draft; if (!d) return;
            const stages = {};
            for (const k of Object.keys(SMC_STAGES)) { const v = val('cauD_st_' + k); if (v !== '') stages[k] = { count: num(d.stages[k] && d.stages[k].count || (d._counts || {})[k] || 0), value: num(v) }; }
            const snap = buildSnapshot({ snapshot_date: val('cauD_date'), date_from: val('cauD_from'), date_to: val('cauD_to'), hospital_id: val('cauD_hosp'), total_invoices: val('cauD_total') === '' ? null : num(val('cauD_total')), stages, paid: { count: d.paid_count, value: val('cauD_paid') === '' ? null : num(val('cauD_paid')) }, unpaid: { count: d.unpaid_count, value: d.unpaid_value }, source: d.source });
            if (snap.paid_value == null) return toast('قيمة المسدّد مطلوبة', 'warning');
            if (!snap.snapshot_date) return toast('تاريخ اللقطة مطلوب', 'warning');
            await saveSnapshot(snap); state.smc.draft = null; await afterWrite(); toast('تم حفظ لقطة SMC', 'success');
        }),
        smcCancel: () => { state.smc.draft = null; paint(); },
        delSnap: guard(async id => { if (!confirm('حذف هذه اللقطة؟')) return; await write('delete', `audit_smc_snapshots?id=eq.${id}`); await afterWrite(); }),

        /* ── cover letters ── */
        saveBatchForm: guard(async payer => {
            const month = val('cauB_month'); if (!month) return toast('اختر شهر المطالبة', 'warning');
            const pasted = parsePastedLines(val('cauB_lines')), declared = val('cauB_total');
            if (declared === '' && !pasted.rows.length) return toast('أدخل إجمالي الخطاب أو أسماء المرضى', 'warning');
            if (pasted.bad.length && !confirm(`${pasted.bad.length} سطر لم يُفهم وسيتم تجاهله (مثال: ${pasted.bad[0].slice(0, 40)}). متابعة؟`)) return;
            const sameMonth = state.D.batches.filter(b => b.payer === payer && ym(b.claim_month) === month).length;
            const manual = val('cauB_source') === 'manual', label = `${payer} ${month}${manual ? ' يدوي' : ''}${sameMonth ? ' #' + (sameMonth + 1) : ''}`;
            if (declared !== '' && pasted.rows.length) { const sum = r2(pasted.rows.reduce((s, r) => s + r.amount, 0)); if (Math.abs(sum - num(declared)) > 1 && !confirm(`مجموع المرضى ${fmt(sum)} ≠ إجمالي الخطاب ${fmt(num(declared))} (فرق ${fmtS(sum - num(declared))}). حفظ رغم ذلك؟ سيظهر التحذير في ملاحظات الجودة.`)) return; }
            await saveBatch({ payer, label, claim_month: mStart(month), status: val('cauB_status'), source: val('cauB_source'), service_from: val('cauB_from'), service_to: val('cauB_to'), delivered_on: val('cauB_deliv'), declared_total: declared, note: val('cauB_note') }, pasted.rows);
            state.letters.form = false; await afterWrite(); toast('تم حفظ الدفعة', 'success');
        }),
        delBatch: guard(async id => { if (!confirm('حذف الدفعة وكل مرضاها؟')) return; await write('delete', `audit_claim_batches?id=eq.${id}`); await afterWrite(); }),
        viewLines: guard(async id => {
            const b = state.D.batches.find(x => String(x.id) === String(id)); state.linesModal = { label: b ? b.label : '', lines: [], q: '' }; paint();
            state.linesModal.lines = await getAll(`audit_claim_lines?select=national_id,patient_name,invoice_no,amount,flag&batch_id=eq.${id}&order=id.asc`); paint();
        }),
        closeLines: () => { state.linesModal = null; paint(); },
        linesQ: v => { if (state.linesModal) { state.linesModal.q = v; const pos = v.length; paint(); const i = document.querySelector('.hiu-modal input'); if (i) { i.focus(); i.setSelectionRange(pos, pos); } } },
        uhiaFile: guard(async f => {
            if (!f) return;
            if (!(await ensureXLSX())) { state.letters.uhiaPreview = { error: 'مكتبة XLSX غير محمّلة (تعذّر تحميلها من cdnjs — تحقق من الاتصال)' }; return paint(); }
            const wb = XLSX.read(await readFile(f, 'buf'), { type: 'array' });
            const sheets = wb.SheetNames.map(n => ({ name: n, rows: XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, raw: true, blankrows: false }) }));
            const pv = parseUhiaSheets(sheets);
            if (pv.rows.length) { pv.db = await storedLines('UHIA'); pv.opt = { changed: 'update', totalOnly: 'skip' }; }
            state.letters.uhiaPreview = pv.rows.length ? pv : { error: 'لم أجد أسطراً صالحة — تأكد من وجود عمودي «شهر الصرف» و«صافي المبلغ المطالب»' }; paint();
        }),
        mergeOpt: (payer, k, v) => { const pv = state.letters[payer === 'HIO' ? 'hioPreview' : 'uhiaPreview']; pv.opt[k] = k === 'outside' ? v === 'true' : v; paint(); },
        hioYear: y => { const old = state.letters.hioPreview, pv = parseHioCombined(old.sheets, { windowStart: state.D.settings.window_start, firstYear: y }); state.letters.hioPreview = { ...pv, db: old.db, opt: old.opt, sheets: old.sheets, firstYear: y }; paint(); },
        hioMonth: m => { const old = state.letters.hioPreview; if (!/^\d{4}-\d{2}$/.test(m)) return; state.letters.hioPreview = { ...parseHioCovers(old.sheets, { month: m }), db: old.db, opt: old.opt, sheets: old.sheets }; paint(); },
        mergeSave: guard(async payer => {
            const key = payer === 'HIO' ? 'hioPreview' : 'uhiaPreview', pv = state.letters[key]; if (!pv || !pv.rows) return;
            let res;
            try { res = await saveMerge(payer, pv, state.D.settings.hi_app_cutoff); }
            catch (e) { await afterWrite(); throw e; }
            state.letters[key] = null; await afterWrite(); toast(`تمت إضافة ${res.added} سطر وتحديث ${res.updated}`, 'success');
        }),
        uhiaCancel: () => { state.letters.uhiaPreview = null; paint(); },
        uhiaSave: guard(async () => {
            const pv = state.letters.uhiaPreview; if (!pv || !pv.rows) return;
            if (!confirm('سيتم مسح أسطر دفعات الشهور الموجودة واستبدالها بالملف. متابعة؟')) return;
            const replace = true, ks = Object.keys(pv.byMonth).sort();
            const existing = new Set(state.D.batches.filter(b => b.payer === 'UHIA').map(b => b.label));
            let done = 0, skipped = 0;
            for (const k of ks) {
                const label = `UHIA ${ym(k)}`; if (existing.has(label) && !replace) { skipped++; continue; }
                const lines = pv.rows.filter(r => r.claim_month === k).map(r => ({ national_id: r.national_id, patient_name: r.patient_name, invoice_no: r.invoice_no, amount: r.amount, flag: r.flag, note: [r.branch, r.note].filter(Boolean).join(' — ').slice(0, 300) }));
                await saveBatch({ payer: 'UHIA', label, claim_month: k, status: 'delivered', source: 'excel_import', note: 'استيراد Excel — مكرر بين الأوراق تمت إزالته' }, lines, { replace: true }); done++;
                state.loadMsg = `حفظ ${done}/${ks.length}`;
            }
            state.letters.uhiaPreview = null; await afterWrite(); toast(`تم حفظ ${done} دفعة${skipped ? ` وتخطي ${skipped} موجودة` : ''}`, 'success');
        }),

        hioFile: guard(async f => {
            if (!f) return;
            if (!(await ensureXLSX())) { state.letters.hioPreview = { error: 'مكتبة XLSX غير محمّلة (تعذّر تحميلها من cdnjs — تحقق من الاتصال)' }; return paint(); }
            const wb = XLSX.read(await readFile(f, 'buf'), { type: 'array' });
            const sheets = wb.SheetNames.map(n => ({ name: n, rows: XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, raw: true, blankrows: false }) }));
            const pv = parseHioCovers(sheets) || parseHioCombined(sheets, { windowStart: state.D.settings.window_start });
            if (pv.rows.length) { pv.db = await storedLines('HIO'); pv.opt = { changed: 'update', totalOnly: 'skip', outside: false }; pv.sheets = sheets; }
            state.letters.hioPreview = pv.rows.length ? pv : { error: pv.error || 'لم أجد أسطراً صالحة' }; paint();
        }),
        hioCancel: () => { state.letters.hioPreview = null; paint(); },
        hioSave: guard(async () => {
            const pv = state.letters.hioPreview; if (!pv || !pv.groups) return;
            if (!confirm('سيتم مسح أسطر الدفعات الموجودة بنفس الاسم واستبدالها بالملف. متابعة؟')) return;
            const replace = true, existing = new Set(state.D.batches.filter(b => b.payer === 'HIO').map(b => b.label));
            let done = 0, skipped = 0;
            for (const g of pv.groups) {
                if (existing.has(g.label) && !replace) { skipped++; continue; }
                const lines = pv.rows.filter(r => r.claim_month === g.claim_month && !!r.combined === !!g.combined).map(r => ({ national_id: r.national_id, patient_name: r.patient_name, invoice_no: r.invoice_no, approval_no: r.approval_no, amount: r.amount, note: [r.branch, r.note].filter(Boolean).join(' — ').slice(0, 300) }));
                await saveBatch({ payer: 'HIO', label: g.label, claim_month: g.claim_month, status: 'delivered', source: 'excel_import', note: (g.combined ? 'مطالبة مجمّعة (' + g.from_label + ') — لا تُفصل على شهرين. ' : '') + 'استيراد Excel: ' + g.files.join('، ').slice(0, 150) }, lines, { replace: true }); done++;
            }
            state.letters.hioPreview = null; await afterWrite(); toast(`تم حفظ ${done} دفعة HIO${skipped ? ` وتخطي ${skipped} موجودة` : ''}`, 'success');
        }),

        /* ── drill-down: click a number → its breakdown opens under it; click again (or ✕) → hidden ── */
        dr: el => {
            const k = el && el.getAttribute('data-k'); if (!k) return;
            if (state.open.has(k)) {
                state.open.delete(k); el.classList.remove('on');
                const nx = el.nextElementSibling; if (nx && nx.classList.contains('cau-bd') && nx.getAttribute('data-bk') === k) nx.remove();
            } else {
                state.open.add(k); el.classList.add('on');
                const box = document.createElement('div'); box.className = 'cau-bd'; box.setAttribute('data-bk', k); box.innerHTML = drillSafe(k);
                el.insertAdjacentElement('afterend', box);
            }
        },
        drk: k => {
            if (!k) return; state.open.delete(k);
            document.querySelectorAll('.cau-bd').forEach(e => { if (e.getAttribute('data-bk') === k) e.remove(); });
            document.querySelectorAll('.cau-n').forEach(e => { if (e.getAttribute('data-k') === k) e.classList.remove('on'); });
        },
        drAll: () => { state.open.clear(); paint(); },

        /* ── monthly chunks tab ── */
        chSub: k => { if (!okLeave()) return; state.ch.sub = k; paint(); },
        chPayer: p => { state.ch.payer = p; paint(); },
        chMonths: v => { if (!okLeave()) return; state.ch.allMonths = !!v; paint(); },
        svcChunk: c => { state.svc.chunk = c; paint(); },
        toggleIgnoreLedger: guard(async v => { await saveSettings({ ignore_closing_ledger: !!v }); await afterWrite(); toast(v ? 'سيُهمل دفتر الإغلاق — يُعتمد المُدخل يدوياً فقط' : 'عاد استخدام دفتر الإغلاق للأشهر التي لا قيم مُدخلة لها', 'success'); }),
        mvInput: el => {
            const o = el.getAttribute('data-o'), c = el.value.trim(), same = c === o || (c !== '' && o !== '' && Number(c) === Number(o));
            el.classList.toggle('dirty', !same); const n = dirtyN(), b = document.getElementById('cauDirty'); if (b) b.textContent = n ? `(${n})` : '';
        },
        mvFillClosing: () => {
            let n = 0; document.querySelectorAll('input[data-mv="legacy"]').forEach(i => { if (i.value.trim() === '' && i.getAttribute('data-c') !== '') { i.value = i.getAttribute('data-c'); A.mvInput(i); n++; } });
            toast(n ? `عُبّئت ${n} خانة من دفتر الإغلاق — راجعها ثم اضغط «حفظ»` : 'لا خانات فارغة لها رقم في دفتر الإغلاق', n ? 'success' : 'info');
        },
        mvPaste: kind => {
            const cols = ENTRY_COLS[kind], pr = parseMonthlyPaste(val('cauV_paste_' + kind), cols.length); let set = 0; const absent = [];
            pr.rows.forEach(r => r.vals.forEach((v, i) => {
                if (v == null) return; const el = document.getElementById(`cauV_${kind}_${r.month}_${cols[i][0]}_${cols[i][1]}`);
                if (!el) { if (!absent.includes(r.month)) absent.push(r.month); return; } el.value = v; A.mvInput(el); set++;
            }));
            toast(`عُبّئت ${set} خانة${absent.length ? ' — أشهر غير ظاهرة في الجدول: ' + absent.join('، ') + (kind === 'legacy' ? ' (فعّل «عرض كل الأشهر»)' : '') : ''}${pr.bad.length ? ' — لم يُفهم: ' + pr.bad.slice(0, 3).join(' | ') + (pr.bad.length > 3 ? ' …' : '') : ''}`, pr.bad.length || absent.length ? 'warning' : 'success');
        },
        mvSave: guard(async kind => {
            const ups = [], dels = [];
            document.querySelectorAll(`input[data-mv="${kind}"]`).forEach(i => {
                const c = i.value.trim(), o = i.getAttribute('data-o'); if (c === o || (c !== '' && o !== '' && Number(c) === Number(o))) return;
                const it = { m: i.getAttribute('data-m'), kind, g: i.getAttribute('data-g'), s: i.getAttribute('data-s') };
                if (c === '') dels.push(it); else if (Number.isFinite(Number(c))) ups.push({ ...it, amount: r2(Number(c)) });
            });
            if (!ups.length && !dels.length) return toast('لا توجد تغييرات للحفظ', 'info');
            await saveMonthlyValues(ups, dels); await afterWrite(); toast(`تم الحفظ: ${ups.length} قيمة${dels.length ? ' وحذف ' + dels.length : ''}`, 'success');
        }),

        /* ── waiting-list tab ── */
        wlSub: k => { state.wl.sub = k; paint(); },
        wlPayer: p => { state.wl.payer = p; paint(); },
        wlDays: d => { state.wl.days = Number(d) || 14; paint(); },
        wlCov: v => { state.wl.cov = /^\d{4}-\d{2}$/.test(v || '') ? v : ''; paint(); },
        wlFile: guard(async f => {
            if (!f) return; const W = state.wl, D = state.D;
            if (!(await ensureXLSX())) { W.preview = { error: 'مكتبة XLSX غير محمّلة (تعذّر تحميلها من cdnjs — تحقق من الاتصال)' }; return paint(); }
            const wb = XLSX.read(await readFile(f, 'buf'), { type: 'array' });
            const parsed = parseWaitingSheets(wb.SheetNames.map(n => ({ name: n, rows: XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, raw: true, blankrows: false }) })));
            if (parsed.noHeader) W.preview = { error: 'لم أجد أعمدة ملف التفصيل — المطلوب على الأقل: case_id · sector · service_date · patient_name (الصف الأول عناوين).' };
            else if (!parsed.rows.length) W.preview = { error: 'لا صفوف صالحة في الملف.' + (parsed.bad.length ? ' أول سبب: ' + parsed.bad[0] : '') };
            else { const diff = wlDiff(D.wl, parsed.rows); W.preview = { fileName: f.name, parsed, diff, months: wlPreviewMonths(D.wl, diff) }; }
            W.sub = 'imp'; paint();
        }),
        wlCancel: () => { state.wl.preview = null; paint(); },
        wlSave: guard(async () => {
            const pv = state.wl.preview; if (!pv || !pv.diff) return;
            const rows = pv.diff.fresh.concat(pv.diff.changed.map(c => c.row)); if (!rows.length) return toast('لا شيء جديد للحفظ', 'info');
            await saveWaitingRows(rows); state.wl.preview = null; await afterWrite();
            toast(`تم حفظ سجل قوائم الانتظار: ${pv.diff.fresh.length} جديدة + ${pv.diff.changed.length} محدّثة`, 'success');
        }),
        wlExport: guard(async () => {
            if (!(await ensureXLSX())) return toast('مكتبة XLSX غير محمّلة', 'error');
            const D = state.D, res = wlRes(D), wb = XLSX.utils.book_new(), H = ['الجهة', 'المريض', 'الرقم القومي', 'تاريخ الخدمة', 'تاريخ الإيراد', 'الإيراد', 'المطالبة', 'الفرق', 'شهر المطالبة', 'الحالة', 'أساس المطابقة', 'ملاحظة'];
            [['rev', 'AllRevenue'], ['pair', 'Matched'], ['diff', 'ValueDiff'], ['revonly', 'RevenueNoClaim'], ['revuncl', 'RevenueNotClaimedYet'], ['claimonly', 'ClaimNoRevenue'], ['outside', 'BeforeCoverage'], ['unclaimed', 'NotClaimedNoRevenue']].forEach(([k, name]) => {
                XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([H, ...wlRows(res, k, 'ALL', 'all').map(x => [GROUP_AR[x.grp], x.name, x.nid, x.sdate, x.rdate, x.rev, x.claim, x.diff, x.cmonth, x.status, x.basis, x.note])]), name);
            });
            XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['case_id', 'الجهة', 'الاسم', 'الرقم القومي', 'تاريخ الخدمة', 'شهر المطالبة', 'القيمة', 'الفئة', 'الحالة النهائية', 'رقم المطالبة'], ...(D.wl || []).map(r => [r.case_id, r.grp, r.patient_name, r.national_id, dayOf(r.service_date), r.claim_month ? ym(r.claim_month) : '', r.claim_value, r.status_bucket, r.final_status, r.claim_id])]), 'Register');
            XLSX.writeFile(wb, `waiting_list_match_${D.today}.xlsx`);
        }),

        svcPayer: p => { state.svc.payer = p; paint(); },
        svcMonth: v => { state.svc.month = v; paint(); },
        exportXlsx: guard(async () => {
            if (!(await ensureXLSX())) return toast('مكتبة XLSX غير محمّلة', 'error');
            const D = state.D, asOf = state.asOf || D.today, E = evalAt(D, asOf), S = D.settings, wb = XLSX.utils.book_new();
            const T = [['البند', 'القيمة'], ['حتى تاريخ', asOf], ['إيراد نفقة الدولة', E.revenue.SF], ['إيراد HIO', E.revenue.HIO], ['— نفقة الدولة: قوائم الانتظار', E.revenue.chunks.SF.waiting], ['— نفقة الدولة: مشتريات عادية', E.revenue.chunks.SF.regular], ['— HIO: قوائم الانتظار', E.revenue.chunks.HIO.waiting], ['— HIO: زرع النخاع', E.revenue.chunks.HIO.bmt], ['— HIO: مشتريات عادية', E.revenue.chunks.HIO.regular], ['إيراد UHIA', E.revenue.UHIA], ['إيراد جهات أخرى', E.revenue.OTHER], ['إيراد قديم (إجماليات)', E.revenue.LEGACY], ['إجمالي الإيراد', E.revenue.total],
                ['مطالب — نفقة الدولة (SMC)', E.claimed.SF], ['مطالب — HIO', E.claimed.HIO], ['مطالب — UHIA', E.claimed.UHIA], ['مفتوح — نفقة الدولة', E.open.SF], ['مفتوح — HIO', E.open.HIO], ['مفتوح — UHIA', E.open.UHIA], ['جهات أخرى متوقعة', E.expectedOther], ['رصيد افتتاحي مخصوم', E.openingAdj], ['إجمالي المفسَّر', E.evidence], ['الفجوة', E.gap], ['نسبة الفجوة', E.gapPct]];
            XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(T), 'Total');
            const start = S.closed_through ? addM(S.closed_through, 1) : addM(ym(D.today), -5), M = [['الشهر', ...GROUPS.flatMap(g => [g + ' إيراد', g + ' مطالب', g + ' Δمفتوح', g + ' فجوة'])]];
            monthlyRows(D, start, ym(D.today)).forEach(r => M.push([r.month, ...GROUPS.flatMap(g => [r.groups[g].revenue, r.groups[g].claimed, r.groups[g].dOpen, r.groups[g].gap])]));
            XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(M), 'Monthly');
            XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['تاريخ', 'مراجعة', 'حسابات', 'لم تُرسل', 'مرتجعة', 'مسدّدة', 'الإجمالي'], ...(D.snaps || []).map(s => { const t = smcTotals(s); return [s.snapshot_date, t.review, t.accounts, t.unsent, t.returned, t.paid, t.total]; })]), 'SMC');
            XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['الجهة', 'الدفعة', 'الشهر', 'الحالة', 'المصدر', 'إجمالي الخطاب', 'مجموع المرضى', 'المحتسب'], ...(D.batches || []).map(b => [b.payer, b.label, ym(b.claim_month), b.status, b.source, b.declared_total, b.lines_total, batchTotal(b)])]), 'Letters');
            { const svc = svcRows(D), C = [['الشهر', 'الجهة', 'الجزء', 'إيراد', 'رقم مسجّل (بديل الإيراد)', 'مطالب', 'فرق']];
              ['SF', 'HIO'].forEach(g => ['all', ...CHUNKS[g]].forEach(c => chunkSeries(svc, g, c).forEach(x => C.push([x.month, g, c, x.rev, x.led, x.claimed, x.gap]))));
              XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(C), 'Chunks');
              XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['الشهر', 'النوع', 'الجهة', 'الجزء', 'القيمة', 'المصدر', 'ملاحظة'], ...(D.mvRows || []).map(r => [ym(r.period_month), r.kind, r.grp, r.sub, r.amount, r.source, r.note])]), 'MonthlyValues'); }
            XLSX.writeFile(wb, `claims_audit_${asOf}.xlsx`);
        }),
    };
    window.__ca = A;

    /* ═════════════ registration (loader.js contract) ═════════════ */
    function ensureSection() {
        if (root()) return;
        const c = document.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen') || document.querySelector('main .flex-1') || document.querySelector('main') || document.body;
        const div = document.createElement('div'); div.id = 'claimsAuditSection'; div.className = 'section hidden'; c.appendChild(div);
    }
    window.loadClaimsAudit = async function () {
        ensureCss(); ensureSection();
        if (!state.D || Date.now() - state.D.loadedAt > 30 * 60 * 1000) await reload(); else paint();
    };
    window.ClaimsAudit = { core, state, _paint: paint, _ui: { drill, drillSafe, viewRecon, viewSvc, viewChunks, viewWl, viewSettings, N } };
    window.claimsAuditReady = true;
})();