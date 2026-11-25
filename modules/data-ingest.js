/**
 * data-ingest.js — Departments data upload (Lab + Pathology, Scan/RIS, Pharmacy bills)
 * ─────────────────────────────────────────────────────────────────────────────
 * Stop-gap until the repo extraction scripts exist, and permanent for pharmacy
 * dispensing (no automatic extraction yet). Requires ingest_schema.sql and 03_patient_identifiers.sql.
 *
 * Needs on the page: axios, XLSX (SheetJS), window.getHeaders(), an element
 * with id="dataIngestSection". Entry point: window.loadDataIngest().
 *
 * WHAT EACH FILE BECOMES
 *   glab_*.xlsx        → lab_visits (one row per request) + lab_visit_tests (one
 *   (or Lab_Visits_*)    row per test). Two columns of the G-Lab analysis file drive
 *                        how the leakage engine matches revenue:
 *                          "Lab Department (Lab/Pathology)" → LAB or PA section.
 *                          "Department(VisitDoctor)"        → the patient's hospital
 *                                                             department (visit_dept).
 *                        MATCH ROUTE (stored in lab_visits.match_route):
 *                          PA_DEPT       pathology → revenue saved under the PATHOLOGY dept
 *                          LAB_DEPT      lab + visit dept Out Patient / Oncology / Day Care
 *                                        → revenue saved under the LAB department
 *                          ANY_DEPT_LAB  lab + any other visit dept (inpatient) → revenue in
 *                                        ANY department whose service type is LAB
 *                        The older Lab_Visits layout (no visit dept) is still read; its
 *                        match_route stays empty so the engine keeps its old behaviour.
 *   RIS_Orders_*.xlsx  → ris_order_lines (one row per ordered service). Scan revenue is
 *                        matched in the engine against the SCAN department plus any other
 *                        department whose service type is SCAN (no per-row route needed).
 *   Sales Bills *.xlsx → pharmacy_bills (one row per bill). Two layouts are read:
 *   (or out_/chemo_)     • the new store export: title row, then Arabic headers
 *                          (الكود = patient code, التاريخ, ق.الصافى = net value, ع.أصناف);
 *                        • the older B-Connect layout (id, date, total_Bll_Value ...).
 *                        The pharmacy is CHOSEN BY YOU in the dropdown (pre-selected from
 *                        the file name / store name in the title, never trusted blindly).
 *
 * DUPLICATES ARE REJECTED, NOT UPDATED. For every source a row is a duplicate when it is
 * already in the file OR already in the database:
 *   pharmacy   patient code + bill date/time + net value (+ the pharmacy)
 *   lab        request id            (one visit per request)
 *   scan       order id + service
 * Rows repeated inside the file are removed, rows already saved are rejected, and only the
 * rest is appended. The preview shows all three numbers before anything is written, and the
 * rejected rows can be downloaded. Existing rows are never touched, so patient links made
 * earlier survive. (Because they are not updated, a status that changes later, e.g. a scan
 * order cancelled after it was first uploaded, is NOT refreshed by a re-upload.)
 *
 * DATES are kept as wall-clock text (YYYY-MM-DDTHH:mm:ss), exactly as Excel shows
 * them, and stored in `timestamp` columns (no time zone). Workbooks are read with
 * cellDates:false and the Excel serial number is converted by arithmetic, so the
 * result does not depend on the time zone of the PC doing the upload (tested in
 * Cairo, UTC and Los Angeles).
 */
(function () {
    'use strict';

    const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
    const CHUNK = 500;
    const ALLOWED_ROLES = ['admin', 'manager', 'owner'];

    const PHARMACIES = [
        { key: 'OUTPATIENT', label: 'Outpatient pharmacy · صيدلية الخارجي', hint: /outpatient|خارجي|(^|[^a-z])out([^a-z]|$)/i },
        { key: 'DAYCARE',    label: 'Daycare pharmacy · صيدلية الداي كير',  hint: /daycare|day-care|داي|chemo|كيمو/i },
        { key: 'INPATIENT',  label: 'Inpatient pharmacy · صيدلية الداخلي',  hint: /inpatient|داخلي/i },
    ];
    const LAB_DEPT = { 'lab': 'LAB', 'pathology lab': 'PA', 'pathology': 'PA' };
    // Visit departments whose lab revenue is saved directly under the Lab department.
    // Every other visit department is inpatient: its lab revenue can sit under any
    // department with service type LAB. Compared case-insensitively, spaces collapsed.
    const LAB_DIRECT_VISIT_DEPTS = new Set(['out patient', 'outpatient', 'oncology', 'day care', 'daycare']);
    const normDept = (v) => clean(v).toLowerCase();
    function labRoute(section, visitDept) {
        if (section === 'PA') return 'PA_DEPT';
        return LAB_DIRECT_VISIT_DEPTS.has(normDept(visitDept)) ? 'LAB_DEPT' : 'ANY_DEPT_LAB';
    }
    // How the lab export obtained the national ID (its Match_Method column).
    // ID-based methods are trustworthy; name-based ones link the row but never
    // create a permanent code mapping.
    const NID_FROM_NAME = /exact name|name match/i;
    const NID_FROM_ID = /id key|typed in name/i;

    // ── Small helpers ───────────────────────────────────────────────────────
    const headers = (extra) => ({ ...(window.getHeaders ? window.getHeaders() : {}), ...(extra || {}) });
    const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const fmt = (n) => Math.round(Number(n) || 0).toLocaleString('en-US');
    const fmt2 = (n) => (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const clean = (v) => (v == null ? '' : String(v)).replace(/\s+/g, ' ').trim();
    const pad = (n) => String(n).padStart(2, '0');
    const canWrite = () => ALLOWED_ROLES.includes(window.currentUserRole) || window.isAppOwner === true;

    // Lower-case, Arabic letter variants folded, spaces / _ / - / . dropped: 'ق.الصافى' and 'ق.الصافي' match.
    function normHeader(h) {
        return String(h || '').trim().toLowerCase()
            .replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ـ/g, '')
            .replace(/[\s_\/\-.]+/g, '');
    }
    function pick(row, names) {
        const map = {};
        Object.keys(row).forEach(k => { map[normHeader(k)] = k; });
        for (const n of names) { const k = map[normHeader(n)]; if (k !== undefined) return row[k]; }
        return undefined;
    }

    /** Excel date cell or text → 'YYYY-MM-DDTHH:mm:ss' (wall clock), or null. */
    function toTs(v) {
        if (v == null || v === '') return null;
        if (typeof v === 'number') {
            // Excel serial day number → wall clock, by plain arithmetic. Never use
            // SheetJS cellDates / Date objects here: they apply the computer's time
            // zone (a Cairo PC turned 00:08 into 21:07 of the previous day).
            const t = new Date(Math.round((v - 25569) * 86400) * 1000);
            return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}T${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}:${pad(t.getUTCSeconds())}`;
        }
        const s = String(v).trim();
        let m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/);
        if (m) return `${m[1]}-${m[2]}-${m[3]}T${m[4] || '00'}:${m[5] || '00'}:${m[6] || '00'}`;
        // G-Lab RegistrationTime: month/day/year with AM/PM, e.g. "5/2/2026 9:49:44AM" = 2 May 2026
        m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AP]M)$/i);
        if (m) {
            let h = Number(m[4]) % 12; if (/^p/i.test(m[7])) h += 12;
            return `${m[3]}-${pad(m[1])}-${pad(m[2])}T${pad(h)}:${m[5]}:${m[6] || '00'}`;
        }
        m = s.match(/^(\d{1,2})-(\d{1,2})-(\d{4})$/);                                  // dd-mm-yyyy (Lab_Test_Date)
        if (m) return `${m[3]}-${pad(m[2])}-${pad(m[1])}T00:00:00`;
        m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2}))?/);   // dd/mm/yyyy
        if (m) return `${m[3]}-${pad(m[2])}-${pad(m[1])}T${pad(m[4] || 0)}:${m[5] || '00'}:00`;
        return null;
    }
    const dateOf = (ts) => (ts ? ts.slice(0, 10) : null);

    /** National ID / passport → clean text, or null when blank / placeholder. */
    function cleanNid(v) {
        if (v == null) return null;
        let s = typeof v === 'number' ? String(Math.round(v)) : String(v).trim();
        s = s.replace(/\.0+$/, '').replace(/\s+/g, '');
        if (!s || /^0+$/.test(s)) return null;
        return s.toUpperCase();
    }
    const toNum = (v) => { const n = Number(String(v ?? '').replace(/,/g, '')); return Number.isFinite(n) ? n : null; };
    const yes = (v) => /^(yes|true|1|نعم)$/i.test(String(v ?? '').trim());

    /** "A, B (x, y), C" → ['A', 'B (x, y)', 'C']. Commas inside brackets do not split. */
    function splitTests(s) {
        const out = []; let depth = 0, cur = '';
        for (const ch of String(s || '')) {
            if (ch === '(') depth++;
            if (ch === ')') depth = Math.max(0, depth - 1);
            if (ch === ',' && depth === 0) { if (cur.trim()) out.push(cur.trim()); cur = ''; } else cur += ch;
        }
        if (cur.trim()) out.push(cur.trim());
        return out;
    }

    // ── Parsers (pure: rows in, rows + summary out) ─────────────────────────
    function parseLab(rows) {
        const visits = [], tests = [], seen = new Map(), seenTest = new Set(), issues = [];
        let skipped = 0, noVisitDept = 0, hasVisitDeptCol = false;
        for (const r of rows) {
            const id = toNum(pick(r, ['Request ID', 'RequestID']));
            // New G-Lab analysis file: RegistrationTime (+ Lab_Test_Date as fallback). Old file: Request Date.
            const ts = toTs(pick(r, ['RegistrationTime', 'Request Date', 'RequestDate'])) || toTs(pick(r, ['Lab_Test_Date']));
            const deptRaw = clean(pick(r, ['Lab Department (Lab/Pathology)', 'Department']));
            const dept = LAB_DEPT[deptRaw.toLowerCase()];
            const code = clean(pick(r, ['Patient ID', 'PatientID']));
            if (id == null || !ts || !code) { skipped++; continue; }
            if (!dept) { issues.push(`Request ${id}: unknown lab department "${deptRaw}"`); skipped++; continue; }

            if (!seen.has(id)) {
                const vdRaw = pick(r, ['Department(VisitDoctor)', 'Visit Department']);
                const visitDept = vdRaw === undefined ? null : (clean(vdRaw) || null);
                if (vdRaw !== undefined) hasVisitDeptCol = true;
                if (vdRaw !== undefined && !visitDept && dept === 'LAB') noVisitDept++;
                const mm = clean(pick(r, ['Match_Method', 'MatchMethod']));
                const nid = cleanNid(pick(r, ['National_id', 'National ID', 'NationalID']));
                const v = {
                    request_id: id, glab_patient_id: code,
                    patient_name: clean(pick(r, ['Patient Name (clean)', 'Patient Name'])) || null,
                    national_id_raw: nid,
                    // New file has no Match_Method: its national_id is parsed from the LIS identity field → ID-based.
                    nid_source: !nid ? null : (NID_FROM_NAME.test(mm) && !NID_FROM_ID.test(mm) ? 'name' : 'id'),
                    match_method: mm || null,
                    referring_doctor: clean(pick(r, ['Referring Doctor Name'])) || null,
                    request_ts: ts, status: clean(pick(r, ['Status'])) || null,
                    service_dept: dept, branch: clean(pick(r, ['Branch'])) || null,
                    visit_dept: visitDept,
                    // Old layout (no visit dept column) → null route = engine keeps its previous behaviour.
                    match_route: vdRaw === undefined ? null : labRoute(dept, visitDept),
                };
                seen.set(id, v); visits.push(v);
            }
            // One row per analysis in the new file (several rows per request); old file lists them in one cell.
            const single = clean(pick(r, ['Analysis Name']));
            const names = single ? [single] : splitTests(pick(r, ['Analyses'])).map(clean);
            for (const n of names) {
                if (!n) continue;
                const k = id + '|' + n;
                if (seenTest.has(k)) continue;
                seenTest.add(k);
                tests.push({ request_id: id, test_name: n, service_dept: seen.get(id).service_dept });
            }
        }
        return { visits, tests, skipped, issues, noVisitDept, hasVisitDeptCol };
    }

    function parseRis(rows) {
        const lines = [], seen = new Set(), dupRows = []; let skipped = 0, dupInFile = 0;
        for (const r of rows) {
            const orderId = clean(pick(r, ['Order ID', 'OrderID']));
            const service = clean(pick(r, ['Service']));
            const ts = toTs(pick(r, ['Order Date', 'OrderDate']));
            const code = clean(pick(r, ['Patient Code', 'PatientCode']));
            if (!orderId || !service || !ts || !code) { skipped++; continue; }
            const key = orderId + '|' + service;
            if (seen.has(key)) { dupInFile++; dupRows.push({ order_id: orderId, service, ris_patient_code: code, patient_name: clean(pick(r, ['Patient Name'])) || null, order_ts: ts }); continue; }
            seen.add(key);
            const idType = clean(pick(r, ['Identity Type']));
            lines.push({
                order_id: orderId, service, order_code: clean(pick(r, ['Order Code'])) || null,
                order_ts: ts, ris_patient_code: code,
                patient_name: clean(pick(r, ['Patient Name'])) || null,
                national_id_raw: cleanNid(pick(r, ['National ID Number', 'National ID'])),
                identity_type: /باسبورد|passport/i.test(idType) ? 'PASSPORT' : 'NID',
                patient_class: toNum(pick(r, ['Patient Class'])),
                status_code: toNum(pick(r, ['Status'])),
                modality: clean(pick(r, ['Modality'])) || null,
                payer: clean(pick(r, ['Provider / Payer', 'Provider Payer'])) || null,
                performing_physician: clean(pick(r, ['Performing Physician'])) || null,
                referring_physician: clean(pick(r, ['Referring Physician'])) || null,
                fully_paid: yes(pick(r, ['Fully Paid'])),
                remaining_amount: toNum(pick(r, ['Remaining Amount'])),
                payment_status: toNum(pick(r, ['Payment Status'])),
                cancellation_reason: clean(pick(r, ['Cancellation Reason'])) || null,
            });
        }
        return { lines, skipped, dupInFile, dupRows };
    }

    /**
     * Pharmacy bills. A bill = pharmacy + patient code + date/time + net value. Repeats of that
     * combination inside the file are removed (dupRows); bills with no patient code cannot be
     * linked to anyone, so they are not saved but are LISTED (noCodeRows) with their value.
     */
    function parsePharmacy(rows, pharmacy, title) {
        const bills = [], seen = new Set(), dupRows = [], noCodeRows = [];
        let skipped = 0, noCode = 0, noCodeValue = 0, dupInFile = 0, dupInFileValue = 0;
        const labels = new Map();
        // "فواتير المبيعات من .. إلى .. لمخزن CENTRAL CHEMO" → "CENTRAL CHEMO"
        const titleLabel = clean(title).replace(/^.*?لمخزن\s*/, '');
        for (const r of rows) {
            const code = clean(pick(r, ['id', 'Patient_Code', 'PatientCode', 'الكود']));
            const ts = toTs(pick(r, ['date', 'التاريخ']));
            const rawV = pick(r, ['total_Bll_Value', 'total_Bill_Value', 'Total_Value', 'ق.الصافى', 'ق.بعد الخصم']);
            const value = (rawV === '' || rawV == null) ? null : toNum(rawV);
            if (!ts || value == null) { skipped++; continue; }
            const v2 = Math.round(value * 100) / 100;
            const items = toNum(pick(r, ['number_of_items_in_the_bill', 'ع.أصناف']));
            const label = clean(pick(r, ['Pharamacy_Name', 'Pharmacy_Name'])) || titleLabel;
            const shaped = {
                patient_code: code, patient_name: clean(pick(r, ['name', 'العميل'])) || null,
                bill_ts: ts, items: items ?? null, total_value: v2,
            };
            if (!code || /^0+$/.test(code)) { noCode++; noCodeValue += v2; noCodeRows.push({ ...shaped, patient_code: '' }); continue; }
            if (label) labels.set(label, (labels.get(label) || 0) + 1);
            const key = `${pharmacy}|${code}|${ts}|${v2.toFixed(2)}`;
            if (seen.has(key)) { dupInFile++; dupInFileValue += v2; dupRows.push(shaped); continue; }
            seen.add(key);
            const notes = pick(r, ['Notes', 'ملاحظات']);   // Excel turns notes like "13/9" into date serials: ignore those
            bills.push({
                bill_key: key, pharmacy, patient_code: code,
                patient_name: shaped.patient_name,
                national_id_raw: cleanNid(pick(r, ['National_ID_Number', 'National_ID'])),   // absent in the store export
                bill_ts: ts, items: shaped.items, total_value: v2,
                notes: typeof notes === 'number' ? null : (clean(notes) || null),
                file_pharmacy_label: label || null,
            });
        }
        return { bills, skipped: skipped + noCode, noCode, noCodeValue, noCodeRows, dupInFile, dupInFileValue, dupRows, labels: Object.fromEntries(labels) };
    }

    // ── Summaries shown before anything is written ──────────────────────────
    function summarize(source, parsed) {
        const dates = [], out = { source };
        if (source === 'LAB') {
            parsed.visits.forEach(v => dates.push(dateOf(v.request_ts)));
            out.rows = parsed.visits.length; out.detail = `${fmt(parsed.tests.length)} test lines`;
            out.noId = parsed.visits.filter(v => !v.national_id_raw).length;
            out.byDept = { LAB: parsed.visits.filter(v => v.service_dept === 'LAB').length, PA: parsed.visits.filter(v => v.service_dept === 'PA').length };
            out.byRoute = { LAB_DEPT: 0, ANY_DEPT_LAB: 0, PA_DEPT: 0, NONE: 0 };
            parsed.visits.forEach(v => { out.byRoute[v.match_route || 'NONE']++; });
            out.noVisitDept = parsed.noVisitDept || 0;
        } else if (source === 'RIS') {
            parsed.lines.forEach(v => dates.push(dateOf(v.order_ts)));
            out.rows = parsed.lines.length;
            out.detail = `${fmt(new Set(parsed.lines.map(l => l.order_id)).size)} orders, ${parsed.lines.filter(l => l.status_code === 20).length} cancelled`;
            out.noId = parsed.lines.filter(v => !v.national_id_raw).length;
        } else {
            parsed.bills.forEach(v => dates.push(dateOf(v.bill_ts)));
            out.rows = parsed.bills.length;
            out.total = parsed.bills.reduce((s, b) => s + b.total_value, 0);
            out.detail = `${fmt(new Set(parsed.bills.map(b => b.patient_code)).size)} patients`;
            out.noId = parsed.bills.filter(v => !v.national_id_raw).length;
            out.labels = parsed.labels;
            out.noCode = parsed.noCode || 0; out.noCodeValue = parsed.noCodeValue || 0;
            out.dupValue = parsed.dupInFileValue || 0;
        }
        dates.sort();
        out.from = dates[0] || null; out.to = dates[dates.length - 1] || null;
        out.skipped = parsed.skipped || 0; out.issues = parsed.issues || [];
        out.dupInFile = parsed.dupInFile || 0;
        return out;
    }

    // ── State ───────────────────────────────────────────────────────────────
    let _tab = 'upload', _busy = false, _msg = null;
    let _source = 'LAB', _pharmacy = null, _pharmacyPicked = false, _fileName = '', _title = '', _parsed = null, _summary = null;
    let _check = null, _chkTok = 0;     // result of the "already in the database?" check for the file in the preview
    let _unlinked = null, _batches = null, _cats = null, _priceMsg = null;
    let _missing = null, _missLoading = false, _missLimit = 100, _missFilter = { type: 'ALL', q: '', only: 'incomplete' }, _prices = null;

    // ── IO ──────────────────────────────────────────────────────────────────
    function readWorkbook(file) {
        return new Promise((resolve, reject) => {
            const fr = new FileReader();
            fr.onload = e => { try { resolve(XLSX.read(new Uint8Array(e.target.result), { type: 'array', cellDates: false })); } catch (x) { reject(x); } };
            fr.onerror = reject; fr.readAsArrayBuffer(file);
        });
    }

    // Headers any of the supported exports contain; used only to find the header row.
    const KNOWN_HEADERS = new Set(['Request ID', 'RequestID', 'Analysis Name', 'Analyses', 'RegistrationTime', 'Request Date',
        'Order ID', 'Service', 'Order Code', 'Patient Code', 'Patient ID', 'id', 'date', 'name', 'total_Bll_Value', 'total_Bill_Value',
        'الرقم', 'الكود', 'العميل', 'التاريخ', 'ق.الصافى', 'ق.الفاتورة', 'ع.أصناف'].map(normHeader));

    /**
     * First sheet → { rows: [{header: value}], title }. The header row is FOUND, not assumed to be
     * row 1: the store export has a title line ("فواتير المبيعات من … لمخزن …") above the headers.
     * Duplicate header names get _1, _2 (the export has two columns called "النوع").
     */
    function sheetRows(wb, name) {
        const grid = XLSX.utils.sheet_to_json(wb.Sheets[name || wb.SheetNames[0]], { header: 1, defval: '', raw: true });
        let hi = 0, best = 0;
        for (let i = 0; i < Math.min(grid.length, 15); i++) {
            const hits = grid[i].reduce((n, c) => n + (c !== '' && KNOWN_HEADERS.has(normHeader(c)) ? 1 : 0), 0);
            if (hits > best) { best = hits; hi = i; }
        }
        let title = '';
        for (let i = 0; i < hi && !title; i++) title = clean((grid[i] || []).find(c => clean(c)));
        const seen = new Map();
        const head = (grid[hi] || []).map((c, i) => {
            const h = clean(c) || `__col${i}`, n = seen.get(h) || 0; seen.set(h, n + 1);
            return n ? `${h}_${n}` : h;
        });
        const rows = [];
        for (let i = hi + 1; i < grid.length; i++) {
            const r = grid[i];
            if (!r || !r.some(c => c !== '')) continue;
            const o = {}; head.forEach((h, j) => { o[h] = r[j] === undefined ? '' : r[j]; });
            rows.push(o);
        }
        return { rows, title };
    }

    function guessSource(name) {
        if (/^ris|ris_orders/i.test(name)) return 'RIS';
        if (/lab_visits|lab visits|glab|lab_analyses/i.test(name)) return 'LAB';
        if (/sales bills|daycare|outpatient|inpatient|pharm|صيدل|chemo|(^|[^a-z])out([^a-z]|$)/i.test(name)) return 'PHARM';
        return null;
    }
    /** Decide the source from the column headers, so a file dropped on the wrong tab is still read correctly. */
    function sniffSource(rows) {
        const h = new Set(Object.keys(rows[0] || {}).map(normHeader));
        if (h.has('analysisname') || h.has('requestid')) return 'LAB';
        if (h.has('orderid') && h.has('service')) return 'RIS';
        if (h.has('totalbllvalue') || h.has('totalbillvalue') || (h.has('الكود') && h.has('قالصافي'))) return 'PHARM';
        return null;
    }
    function guessPharmacy(name) { const p = PHARMACIES.find(p => p.hint.test(name || '')); return p ? p.key : null; }

    async function onFile(file) {
        if (!file) return;
        _msg = null; _parsed = null; _summary = null; _check = null; _busy = true; _fileName = file.name; render();
        try {
            const wb = await readWorkbook(file);
            const { rows, title } = sheetRows(wb);
            _title = title;
            const g = sniffSource(rows) || guessSource(file.name);
            if (g) _source = g;
            // Re-guess for EVERY pharmacy file: a choice left over from the previous file must never
            // silently apply to the next one (out_ and chemo_ files are uploaded back to back).
            if (_source === 'PHARM' && !_pharmacyPicked) _pharmacy = guessPharmacy(file.name) || guessPharmacy(title) || null;
            _pharmacyPicked = false;
            if (_source === 'LAB') _parsed = parseLab(rows);
            else if (_source === 'RIS') _parsed = parseRis(rows);
            else { _parsed = _pharmacy ? parsePharmacy(rows, _pharmacy, title) : { pending: true }; _parsed._rows = rows; }
            if (!_parsed.pending) _summary = summarize(_source, _parsed);
        } catch (e) { _msg = { type: 'error', text: 'Could not read the file: ' + (e.message || e) }; }
        _busy = false; render();
        if (_summary) await dbCheck();
    }

    function reparsePharmacy() {
        if (_source !== 'PHARM' || !_parsed || !_parsed._rows || !_pharmacy) return;
        const rows = _parsed._rows;
        _parsed = parsePharmacy(rows, _pharmacy, _title); _parsed._rows = rows;
        _summary = summarize('PHARM', _parsed); _check = null;
        dbCheck();
    }

    // ── Duplicate check against the database ────────────────────────────────
    async function fetchAll(path) {
        let all = [];
        for (let off = 0; ;) {
            const r = await axios.get(`${SUPABASE_URL}/rest/v1/${path}&limit=1000&offset=${off}`, { headers: headers() });
            const rows = r.data || [];
            if (!rows.length) break;
            all = all.concat(rows); off += rows.length;
        }
        return all;
    }
    const pharmDbKey = (code, ts, value) => `${code}|${ts}|${(Math.round(Number(value) * 100) / 100).toFixed(2)}`;

    /**
     * Splits the parsed file into rows that are NEW and rows already in the database.
     * It reads what the database holds for the file's period and compares the business fields
     * (not an internal key), so rows saved by older versions of this page are recognised too.
     * The database itself ignores key conflicts when saving: this check is what tells the user first.
     */
    async function dbCheck() {
        const tok = ++_chkTok;
        if (!_parsed || _parsed.pending || !_summary) return;
        const from = _summary.from, to = _summary.to;
        const rng = (col) => `${col}=gte.${from}T00:00:00&${col}=lte.${to}T23:59:59`;
        const src = _source, parsed = _parsed, pharmacy = _pharmacy;
        let res;
        try {
            if (!from || !to) throw new Error('the file has no dates');
            if (src === 'LAB') {
                const have = new Set((await fetchAll(`lab_visits?select=request_id&${rng('request_ts')}&order=request_id.asc`)).map(x => String(x.request_id)));
                res = { fresh: parsed.visits.filter(v => !have.has(String(v.request_id))), dups: parsed.visits.filter(v => have.has(String(v.request_id))) };
            } else if (src === 'RIS') {
                const have = new Set((await fetchAll(`ris_order_lines?select=order_id,service&${rng('order_ts')}&order=order_id.asc,service.asc`)).map(x => x.order_id + '|' + x.service));
                res = { fresh: parsed.lines.filter(l => !have.has(l.order_id + '|' + l.service)), dups: parsed.lines.filter(l => have.has(l.order_id + '|' + l.service)) };
            } else {
                const ex = await fetchAll(`pharmacy_bills?select=patient_code,bill_ts,total_value&pharmacy=eq.${encodeURIComponent(pharmacy)}&${rng('bill_ts')}&order=bill_key.asc`);
                const have = new Set(ex.map(x => pharmDbKey(clean(x.patient_code), toTs(x.bill_ts), x.total_value)));
                const isDup = (b) => have.has(pharmDbKey(b.patient_code, b.bill_ts, b.total_value));
                res = { fresh: parsed.bills.filter(b => !isDup(b)), dups: parsed.bills.filter(isDup) };
            }
            res.ok = true;
        } catch (e) {
            const d = e.response && e.response.data;
            res = { ok: false, msg: (d && (d.message || d.hint)) || e.message || String(e) };
        }
        if (tok !== _chkTok || parsed !== _parsed) return;      // another file / pharmacy was chosen meanwhile
        _check = res; render();
    }

    // ── Writing ─────────────────────────────────────────────────────────────
    /** Insert-or-update (used for the small reference tables: catalog, prices). */
    async function upsert(table, onConflict, rows, ignore) {
        for (let i = 0; i < rows.length; i += CHUNK) {
            await axios.post(`${SUPABASE_URL}/rest/v1/${table}?on_conflict=${onConflict}`, rows.slice(i, i + CHUNK),
                { headers: headers({ 'Content-Type': 'application/json', Prefer: `resolution=${ignore ? 'ignore' : 'merge'}-duplicates,return=minimal` }) });
        }
    }
    /**
     * Append-only insert. Rows whose key already exists are IGNORED (never updated). The database
     * answers with the rows it really inserted, so the numbers shown afterwards are exact.
     */
    async function insertNew(table, onConflict, rows, select) {
        let out = [], exact = true;
        const url = `${SUPABASE_URL}/rest/v1/${table}?on_conflict=${onConflict}&select=${select}`;
        const h = (ret) => headers({ 'Content-Type': 'application/json', Prefer: `resolution=ignore-duplicates,${ret}` });
        for (let i = 0; i < rows.length; i += CHUNK) {
            const chunk = rows.slice(i, i + CHUNK);
            if (exact) {
                try { const r = await axios.post(url, chunk, { headers: h('return=representation') }); out = out.concat(r.data || []); continue; }
                catch (e) { const st = e.response && e.response.status; if (st !== 401 && st !== 403) throw e; exact = false; }   // no SELECT right on the table: save anyway
            }
            await axios.post(url, chunk, { headers: h('return=minimal') });
            out = out.concat(chunk);
        }
        out.exact = exact;
        return out;
    }

    async function commit() {
        if (!_parsed || !_summary || _busy) return;
        if (!canWrite()) { _msg = { type: 'error', text: 'Only admin, manager or owner can upload.' }; return render(); }
        if (_source === 'PHARM' && !_pharmacy) { _msg = { type: 'error', text: 'Choose which pharmacy this file belongs to.' }; return render(); }
        if (!_check) { _msg = { type: 'warn', text: 'Still checking the database for duplicates. Press Save again in a moment.' }; return render(); }
        if (!_check.ok && _source === 'PHARM') {
            _msg = { type: 'error', text: 'Could not check which pharmacy bills are already saved (' + _check.msg + '). Saving is blocked so nothing is duplicated. Reload the page and upload the file again.' };
            return render();
        }
        const all = _source === 'LAB' ? _parsed.visits : _source === 'RIS' ? _parsed.lines : _parsed.bills;
        const fresh = _check.ok ? _check.fresh : all;
        const dbDup = _check.ok ? _check.dups.length : 0, fileDup = _summary.dupInFile || 0;
        _busy = true; _msg = null; render();
        try {
            let batchId = null, inserted = [], exact = true;
            const freshTotal = _source === 'PHARM' ? fresh.reduce((s, b) => s + b.total_value, 0) : null;
            if (fresh.length) {
                const b = await axios.post(`${SUPABASE_URL}/rest/v1/ingest_batches`, {
                    source: _source, pharmacy: _source === 'PHARM' ? _pharmacy : null, file_name: _fileName,
                    period_from: _summary.from, period_to: _summary.to, rows_in_file: fresh.length, total_value: freshTotal,
                }, { headers: headers({ 'Content-Type': 'application/json', Prefer: 'return=representation' }) });
                batchId = b.data[0].id;
            }
            const tag = (rows) => rows.map(r => ({ ...r, batch_id: batchId }));

            if (_source === 'LAB') {
                if (fresh.length) inserted = await insertNew('lab_visits', 'request_id', tag(fresh), 'request_id');
                // Tests of every visit in the file are sent (duplicates ignored) so an interrupted earlier upload is completed.
                await upsert('lab_visit_tests', 'request_id,test_name', _parsed.tests, true);
                await upsert('service_catalog', 'service_type,service_name',
                    uniqueBy(_parsed.tests.map(t => ({ service_type: t.service_dept, service_name: t.test_name })), r => r.service_type + '|' + r.service_name), true);
            } else if (_source === 'RIS') {
                if (fresh.length) inserted = await insertNew('ris_order_lines', 'order_id,service', tag(fresh), 'order_id,service');
                await upsert('service_catalog', 'service_type,service_name',
                    uniqueBy(_parsed.lines.map(l => ({ service_type: 'SCAN', service_name: l.service })), r => r.service_name), true);
            } else if (fresh.length) {
                inserted = await insertNew('pharmacy_bills', 'bill_key', tag(fresh), 'bill_key,total_value');
            }
            exact = inserted.exact !== false;
            const savedValue = _source === 'PHARM' ? inserted.reduce((s, r) => s + (Number(r.total_value) || 0), 0) : null;

            let res = {};
            if (inserted.length) {
                const rl = await axios.post(`${SUPABASE_URL}/rest/v1/rpc/ext_autolink`, { p_source: _source }, { headers: headers({ 'Content-Type': 'application/json' }) });
                res = (rl.data && rl.data[_source]) || {};
            }
            if (batchId) await axios.patch(`${SUPABASE_URL}/rest/v1/ingest_batches?id=eq.${batchId}`,
                { rows_in_file: inserted.length, total_value: savedValue, rows_linked: res.linked ?? null, rows_unlinked: res.unlinked ?? null },
                { headers: headers({ 'Content-Type': 'application/json', Prefer: 'return=minimal' }) });

            const parts = [`Saved ${fmt(inserted.length)} new rows${savedValue != null ? ` (EGP ${fmt2(savedValue)})` : ''} from ${_fileName}.`];
            if (dbDup) parts.push(`${fmt(dbDup)} already in the database were rejected as duplicates.`);
            if (fileDup) parts.push(`${fmt(fileDup)} repeated inside the file were removed.`);
            if (!inserted.length) parts.push('Nothing new to add.');
            else parts.push(`Still unlinked in this table: ${fmt(res.unlinked)}. Open "Review" to resolve them.`);
            if (!exact) parts.push('(Counts are from the file: this account cannot read the table back.)');
            _msg = { type: 'ok', text: parts.join(' ') };
            _parsed = null; _summary = null; _fileName = ''; _check = null; _unlinked = null; _batches = null;
            _pharmacy = null; _pharmacyPicked = false;
        } catch (e) {
            const d = e.response && e.response.data;
            _msg = { type: 'error', text: 'Upload failed: ' + ((d && (d.message || d.hint)) || e.message || e) + '. Nothing is lost: re-uploading the same file is safe, rows already saved are rejected as duplicates.' };
        }
        _busy = false; render();
    }
    function uniqueBy(arr, keyFn) { const m = new Map(); arr.forEach(x => { const k = keyFn(x); if (!m.has(k)) m.set(k, x); }); return [...m.values()]; }

    /** Everything the file contained but did not add, with the reason, for the user to check. */
    function rejectedRows() {
        if (!_parsed || !_check || !_check.ok) return [];
        const out = [];
        const shape = (reason, r) => _source === 'PHARM'
            ? { Reason: reason, 'Patient code': r.patient_code, 'Patient name': r.patient_name || '', 'Bill date': (r.bill_ts || '').replace('T', ' '), Items: r.items ?? '', 'Value EGP': r.total_value }
            : _source === 'RIS'
                ? { Reason: reason, 'Order ID': r.order_id, Service: r.service, 'Patient code': r.ris_patient_code, 'Patient name': r.patient_name || '', 'Order date': (r.order_ts || '').replace('T', ' ') }
                : { Reason: reason, 'Request ID': r.request_id, 'Patient code': r.glab_patient_id, 'Patient name': r.patient_name || '', 'Request date': (r.request_ts || '').replace('T', ' ') };
        _check.dups.forEach(r => out.push(shape('Already in database', r)));
        (_parsed.dupRows || []).forEach(r => out.push(shape('Repeated inside the file', r)));
        (_parsed.noCodeRows || []).forEach(r => out.push(shape('No patient code (not saved)', r)));
        return out;
    }
    window._ingRejectedExport = function () {
        const rows = rejectedRows(); if (!rows.length) return;
        const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Rejected');
        XLSX.writeFile(wb, 'rejected_rows_' + (_fileName || 'upload').replace(/\.[^.]+$/, '') + '.xlsx');
    };

    async function loadUnlinked() {
        const r = await axios.get(`${SUPABASE_URL}/rest/v1/v_external_id_review?select=*&order=n_rows.desc&limit=1000`, { headers: headers() });
        _unlinked = r.data || [];
    }
    async function loadBatches() {
        const r = await axios.get(`${SUPABASE_URL}/rest/v1/ingest_batches?select=*&order=uploaded_at.desc&limit=40`, { headers: headers() });
        _batches = r.data || [];
    }

    window._ingLink = async function (idx) {
        const u = _unlinked[idx]; const inp = document.getElementById('ingNid' + idx);
        const nid = inp && inp.value.trim();
        if (!nid) { _msg = { type: 'error', text: 'Type the national ID or passport number first.' }; return render(); }
        try {
            const r = await axios.post(`${SUPABASE_URL}/rest/v1/rpc/ext_link_code_by_nid`, { p_source: u.source, p_code: u.code, p_national_id: nid }, { headers: headers({ 'Content-Type': 'application/json' }) });
            _msg = { type: 'ok', text: `Linked ${fmt(r.data.rows_linked)} rows of ${u.patient_name || u.code} to patient #${r.data.patient_id}.` };
            await loadUnlinked();
        } catch (e) {
            const d = e.response && e.response.data;
            _msg = { type: 'error', text: (d && d.message) || e.message };
        }
        render();
    };
    window._ingRelink = async function () {
        _busy = true; render();
        try {
            const r = await axios.post(`${SUPABASE_URL}/rest/v1/rpc/ext_autolink`, {}, { headers: headers({ 'Content-Type': 'application/json' }) });
            const d = r.data || {};
            _msg = { type: 'ok', text: 'Re-link finished. Still unlinked: ' + Object.keys(d).map(k => `${k} ${fmt(d[k].unlinked)}`).join(' · ') };
            await loadUnlinked();
        } catch (e) { _msg = { type: 'error', text: (e.response && e.response.data && e.response.data.message) || e.message }; }
        _busy = false; render();
    };

    // ── Import of the patient-id mapping workbook ───────────────────────────
    // One sheet per source (RIS, G-LAB, B-Connect); the patients-table id sits in the LAST column of each sheet.
    // Each pair (code, patient id) is linked through the existing ext_link_code_by_nid RPC using that patient's
    // own national ID, so the same rules/uniqueness checks as a manual link apply.
    const MAP_SRC = (n) => { const k = String(n || '').toUpperCase().replace(/[^A-Z]/g, ''); return k === 'GLAB' ? 'GLAB' : k === 'RIS' ? 'RIS' : (k === 'BCONNECT' || k === 'BCONN') ? 'BCONNECT' : null; };
    let _mapReport = null;
    window._ingMapFile = async function (file) {
        if (!file) return;
        if (!canWrite()) { _msg = { type: 'error', text: 'Only admin, manager or owner can link codes.' }; return render(); }
        _busy = true; _msg = null; _mapReport = null; render();
        try {
            const wb = await readWorkbook(file);
            const links = []; const seen = new Set(); let noId = 0, badSheet = [];
            for (const sn of wb.SheetNames) {
                const src = MAP_SRC(sn); if (!src) { badSheet.push(sn); continue; }
                const rows = XLSX.utils.sheet_to_json(wb.Sheets[sn], { header: 1, defval: '' });
                if (rows.length < 2) continue;
                const head = rows[0].map(h => clean(h).toLowerCase());
                const codeCol = Math.max(head.indexOf('code'), 0) || 1;
                const idCol = rows[0].length - 1;
                for (const r of rows.slice(1)) {
                    const code = clean(r[codeCol]); const pid = toNum(r[idCol]);
                    if (!code) continue;
                    if (pid == null || pid <= 0) { noId++; continue; }
                    const k = src + '|' + code; if (seen.has(k)) continue; seen.add(k);
                    links.push({ source: src, code, patient_id: Math.round(pid), name: clean(r[2]) });
                }
            }
            const ids = [...new Set(links.map(l => l.patient_id))];
            const nidById = new Map();
            for (let i = 0; i < ids.length; i += 200) {
                const part = ids.slice(i, i + 200);
                const r = await axios.get(`${SUPABASE_URL}/rest/v1/patients?select=id,national_id&id=in.(${part.join(',')})`, { headers: headers() });
                (r.data || []).forEach(x => nidById.set(x.id, x.national_id));
            }
            const rep = { ok: 0, rows: 0, noPatient: [], noNid: [], failed: [], noId, badSheet };
            const todo = links.filter(l => {
                if (!nidById.has(l.patient_id)) { rep.noPatient.push(l); return false; }
                if (!nidById.get(l.patient_id)) { rep.noNid.push(l); return false; }
                return true;
            });
            for (let i = 0; i < todo.length; i += 8) {
                await Promise.all(todo.slice(i, i + 8).map(async (l) => {
                    try {
                        const r = await axios.post(`${SUPABASE_URL}/rest/v1/rpc/ext_link_code_by_nid`,
                            { p_source: l.source, p_code: l.code, p_national_id: String(nidById.get(l.patient_id)) }, { headers: headers({ 'Content-Type': 'application/json' }) });
                        rep.ok++; rep.rows += Number(r.data && r.data.rows_linked) || 0;
                        if (r.data && r.data.patient_id && Number(r.data.patient_id) !== l.patient_id) l.warn = `linked to patient #${r.data.patient_id} instead of #${l.patient_id} (duplicate national ID)`;
                        if (l.warn) rep.failed.push(l);
                    } catch (e) { const d = e.response && e.response.data; l.err = (d && d.message) || e.message; rep.failed.push(l); }
                }));
            }
            _mapReport = rep;
            _msg = { type: rep.failed.length || rep.noPatient.length || rep.noNid.length ? 'warn' : 'ok',
                text: `Mapping file: ${fmt(rep.ok)} of ${fmt(links.length)} codes linked (${fmt(rep.rows)} data rows). Problems: ${fmt(rep.failed.length)} failed/redirected, ${fmt(rep.noPatient.length)} patient ids not found, ${fmt(rep.noNid.length)} patients without a national ID, ${fmt(noId)} rows with no id.` + (badSheet.length ? ` Sheets ignored: ${badSheet.join(', ')}.` : '') };
            await loadUnlinked();
        } catch (e) { _msg = { type: 'error', text: (e.response && e.response.data && e.response.data.message) || e.message }; }
        _busy = false; render();
    };
    window._ingMapReport = function () {
        if (!_mapReport) return;
        const out = [];
        _mapReport.failed.forEach(l => out.push({ Problem: l.err || l.warn, System: l.source, Code: l.code, 'Patient id': l.patient_id, Name: l.name }));
        _mapReport.noPatient.forEach(l => out.push({ Problem: 'patient id not in patients table', System: l.source, Code: l.code, 'Patient id': l.patient_id, Name: l.name }));
        _mapReport.noNid.forEach(l => out.push({ Problem: 'patient has no national ID, link by hand', System: l.source, Code: l.code, 'Patient id': l.patient_id, Name: l.name }));
        const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(out), 'Problems');
        XLSX.writeFile(wb, 'mapping_problems.xlsx');
    };

    // ── Price lists ─────────────────────────────────────────────────────────
    async function loadCats() {
        if (_cats) return;
        const r = await axios.get(`${SUPABASE_URL}/rest/v1/financial_categories?select=id,category_name&order=id.asc`, { headers: headers() });
        _cats = r.data || [];
    }
    // The four categories that carry their own price. Every other financial category (all the contracts)
    // is priced exactly like Economy, so saving an Economy price also fills them (only where they have no price yet).
    const HIO_ID = 1, ECO_ID = 2, SF_ID = 4, UHIA_ID = 6;
    const CORE_CATS = [
        { id: HIO_ID,  label: 'Health insurance', hint: '2017 price list' },
        { id: SF_ID,   label: 'State fund',       hint: '' },
        { id: UHIA_ID, label: 'UHIA',             hint: '' },
        { id: ECO_ID,  label: 'Economy',          hint: 'also fills all contracts' },
    ];
    const SERVICE_TYPE_LABEL = { LAB: 'Lab', PA: 'Pathology', SCAN: 'Scan', IR: 'Interventional radiology', MED: 'Medication' };
    // Sheet name in a price workbook -> service type. IR and MED services never arrive through an upload,
    // so importing their sheet creates them in the catalog first.
    const PRICE_SHEETS = { lab: 'LAB', pathology: 'PA', scan: 'SCAN', 'intervention radiology': 'IR', 'intervention_radiology': 'IR', ir: 'IR', medication: 'MED', medications: 'MED' };
    const CREATE_FROM_SHEET = new Set(['IR', 'MED']);
    // The nine services the admissions module offers under Interventional Radiology.
    const IR_SERVICES = ['Pleural / peritoneal tap - بزل سائل (جنب / بطن)', 'Spinal injection - حقن بالعمود الفقري', 'Portcath insertion - تركيب بورت كاث',
        'Pigtail catheter - تركيب قسطرة بيج تيل', 'Nephrostomy - فغر الكلية (نفروستومي)', 'Biopsy - أخذ عينة موجهة',
        'Mahurkar catheter - تركيب قسطرة ماهوكار', 'Portcath removal - رفع بورت كاث', 'Clip insertion - تركيب كليب'];
    const thisYearStart = () => new Date().getFullYear() + '-01-01';
    const CAT_FIELDS = 'service_catalog?select=id,service_type,service_name&active=eq.true&service_type=in.(LAB,PA,SCAN,IR,MED)&order=service_type.asc,service_name.asc,id.asc';

    async function downloadPriceTemplate() {
        await loadCats();
        const [cat, pr] = await Promise.all([
            fetchAll(CAT_FIELDS),
            fetchAll(`service_prices?select=catalog_id,financial_category_id,price,effective_from&order=effective_from.desc,id.desc`),
        ]);
        const latest = new Map();
        pr.forEach(p => { const k = p.catalog_id + '|' + p.financial_category_id; if (!latest.has(k)) latest.set(k, p.price); });
        const wb = XLSX.utils.book_new();
        const sheets = { LAB: 'Lab', PA: 'Pathology', SCAN: 'Scan', IR: 'Intervention Radiology', MED: 'Medication' };
        Object.keys(sheets).forEach(t => {
            const items = cat.filter(c => c.service_type === t);
            if (t === 'MED' && !items.length) return;
            const aoa = [['Service name', ..._cats.map(c => c.category_name)]];
            items.forEach(c => aoa.push([c.service_name, ..._cats.map(k => latest.get(c.id + '|' + k.id) ?? '')]));
            XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), sheets[t]);
        });
        XLSX.writeFile(wb, 'price_list_template.xlsx');
    }
    async function importPrices(file) {
        if (!file) return;
        _busy = true; _priceMsg = null; render();
        try {
            await loadCats();
            const wb = await readWorkbook(file);
            const catByName = new Map(_cats.map(c => [clean(c.category_name).toLowerCase(), c.id]));
            // 1. create the services of the IR / Medication sheets that are not in the catalog yet
            const toCreate = [];
            for (const sn of wb.SheetNames) {
                const type = PRICE_SHEETS[sn.trim().toLowerCase()];
                if (!type || !CREATE_FROM_SHEET.has(type)) continue;
                XLSX.utils.sheet_to_json(wb.Sheets[sn], { header: 1, defval: '' }).slice(1).forEach(r => { const n = clean(r[0]); if (n) toCreate.push({ service_type: type, service_name: n }); });
            }
            if (toCreate.length) {
                try { await upsert('service_catalog', 'service_type,service_name', uniqueBy(toCreate, r => r.service_type + '|' + r.service_name), true); }
                catch (e) { throw new Error('Could not add Intervention Radiology / Medication services to the catalog (' + ((e.response && e.response.data && e.response.data.message) || e.message) + '). The service_catalog.service_type column may only allow LAB, PA and SCAN: widen that check first.'); }
            }
            const cat = await fetchAll(`service_catalog?select=id,service_type,service_name&order=id.asc`);
            const idByKey = new Map(cat.map(c => [c.service_type + '|' + clean(c.service_name), c.id]));
            const existing = new Set((await fetchAll(`service_prices?select=catalog_id,financial_category_id&effective_from=eq.${thisYearStart()}`)).map(p => p.catalog_id + '|' + p.financial_category_id));
            const out = []; const unknownHdr = new Set(); let unknownSvc = 0, blank = 0;
            for (const sn of wb.SheetNames) {
                const type = PRICE_SHEETS[sn.trim().toLowerCase()]; if (!type) continue;
                const rows = XLSX.utils.sheet_to_json(wb.Sheets[sn], { header: 1, defval: '' });
                const head = rows[0] || [];
                for (const r of rows.slice(1)) {
                    const cid = idByKey.get(type + '|' + clean(r[0]));
                    if (!cid) { if (clean(r[0])) unknownSvc++; continue; }
                    for (let c = 1; c < head.length; c++) {
                        if (/^(times used|main modality)/i.test(clean(head[c]))) continue;   // info columns in the starter sheet
                        const catId = catByName.get(clean(head[c]).toLowerCase());
                        if (!catId) { unknownHdr.add(clean(head[c])); continue; }
                        const p = toNum(r[c]); if (p == null || r[c] === '') { blank++; continue; }
                        if (p < 0) continue;
                        out.push({ catalog_id: cid, financial_category_id: catId, price: p, effective_from: thisYearStart() });
                    }
                }
            }
            if (out.length) await upsert('service_prices', 'catalog_id,financial_category_id,effective_from', out);
            _missing = null; _prices = null;
            _priceMsg = { type: out.length ? 'ok' : 'error', text: `${fmt(out.length)} prices saved (effective ${thisYearStart()}; change effective_from in the table for mid-year changes). ` +
                `${fmt(blank)} blank cells skipped. ` + (toCreate.length ? `${fmt(uniqueBy(toCreate, r => r.service_type + '|' + r.service_name).length)} IR/medication services ensured in the catalog. ` : '') +
                (unknownHdr.size ? `Columns not matching any financial category: ${[...unknownHdr].join(', ')}. ` : '') +
                (unknownSvc ? `${unknownSvc} service names not in the catalog were ignored.` : '') };
        } catch (e) { _priceMsg = { type: 'error', text: (e.response && e.response.data && e.response.data.message) || e.message }; }
        _busy = false; render();
        if (_tab === 'prices' && !_missing) loadMissing();
    }

    // ── Services that still need a price (type the price in, it is saved where the leakage monitor reads it) ──
    async function loadMissing() {
        if (_missLoading) return; _missLoading = true; _missing = null; render();
        try {
            await loadCats();
            const [cat, pr] = await Promise.all([
                fetchAll(CAT_FIELDS),
                fetchAll(`service_prices?select=catalog_id,financial_category_id,price,effective_from&order=effective_from.desc,id.desc`),
            ]);
            _prices = new Map();
            pr.forEach(p => { const k = p.catalog_id + '|' + p.financial_category_id; if (!_prices.has(k)) _prices.set(k, p.price); });
            _missing = cat;
        } catch (e) { _priceMsg = { type: 'error', text: (e.response && e.response.data && e.response.data.message) || e.message }; _missing = []; }
        _missLoading = false; render();
    }
    const missingCats = (c) => CORE_CATS.filter(k => !(_prices.get(c.id + '|' + k.id) > 0)).map(k => k.id);
    function missingList() {
        const q = clean(_missFilter.q).toLowerCase();
        return (_missing || []).filter(c => (_missFilter.type === 'ALL' || c.service_type === _missFilter.type) &&
            (!q || c.service_name.toLowerCase().includes(q)) &&
            (_missFilter.only === 'all' || missingCats(c).length));
    }
    window._ingMissFilter = (k, v) => { _missFilter[k] = v; _missLimit = 100; render(); };
    window._ingMissMore = () => { _missLimit += 200; render(); };
    window._ingMissReload = () => { _missing = null; loadMissing(); };
    window._ingAddIr = async function () {
        if (!canWrite()) return;
        _busy = true; _priceMsg = null; render();
        try {
            await upsert('service_catalog', 'service_type,service_name', IR_SERVICES.map(n => ({ service_type: 'IR', service_name: n })), true);
            _priceMsg = { type: 'ok', text: 'Interventional radiology services are in the catalog. Type their prices in the list below.' };
            _missing = null; await loadMissing();
        } catch (e) { _priceMsg = { type: 'error', text: 'Could not add IR services: ' + ((e.response && e.response.data && e.response.data.message) || e.message) + ' (service_catalog.service_type may need to allow IR and MED).' }; }
        _busy = false; render();
    };
    async function savePriceRows(catalogIds) {
        if (!canWrite()) { _priceMsg = { type: 'error', text: 'Only admin, manager or owner can save prices.' }; return render(); }
        const eff = thisYearStart(), out = [], others = _cats.filter(c => ![HIO_ID, SF_ID, UHIA_ID, ECO_ID].includes(c.id));
        for (const cid of catalogIds) {
            let ecoNew = null;
            for (const k of CORE_CATS) {
                const el = document.getElementById(`ingP_${cid}_${k.id}`); if (!el || el.value === '') continue;
                const v = toNum(el.value); if (v == null || v < 0) continue;
                const old = _prices.get(cid + '|' + k.id);
                if (old != null && Number(old) === v) continue;
                out.push({ catalog_id: cid, financial_category_id: k.id, price: v, effective_from: eff });
                if (k.id === ECO_ID) ecoNew = v;
            }
            // every contract category follows Economy, but never overwrites a price it already has
            if (ecoNew != null) others.forEach(c => { if (_prices.get(cid + '|' + c.id) == null) out.push({ catalog_id: cid, financial_category_id: c.id, price: ecoNew, effective_from: eff }); });
        }
        if (!out.length) { _priceMsg = { type: 'warn', text: 'Nothing new to save.' }; return render(); }
        _busy = true; _priceMsg = null; render();
        try {
            await upsert('service_prices', 'catalog_id,financial_category_id,effective_from', out);
            out.forEach(r => _prices.set(r.catalog_id + '|' + r.financial_category_id, r.price));
            _priceMsg = { type: 'ok', text: `${fmt(out.length)} prices saved.` };
        } catch (e) { _priceMsg = { type: 'error', text: (e.response && e.response.data && e.response.data.message) || e.message }; }
        _busy = false; render();
    }
    window._ingSavePrice = (cid) => savePriceRows([cid]);
    window._ingSaveShown = () => savePriceRows(missingList().slice(0, _missLimit).map(c => c.id));
    window._ingMissExport = function () {
        const list = missingList();
        const aoa = [['Type', 'Service name', 'Missing', ...CORE_CATS.map(k => k.label)]];
        list.forEach(c => aoa.push([SERVICE_TYPE_LABEL[c.service_type] || c.service_type, c.service_name,
            missingCats(c).map(id => CORE_CATS.find(k => k.id === id).label).join(', '), ...CORE_CATS.map(k => _prices.get(c.id + '|' + k.id) ?? '')]));
        const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), 'Needs price');
        XLSX.writeFile(wb, 'services_needing_price.xlsx');
    };
    function missingView() {
        if (_missLoading || !_missing) return `<div class="text-sm text-gray-500 mt-5">Loading services…</div>`;
        const all = _missing, list = missingList(), shown = list.slice(0, _missLimit);
        const incomplete = all.filter(c => missingCats(c).length);
        const typeOpt = (v, l) => `<option value="${v}" ${_missFilter.type === v ? 'selected' : ''}>${l}</option>`;
        const by = {}; incomplete.forEach(c => { by[c.service_type] = (by[c.service_type] || 0) + 1; });
        const counts = Object.keys(by).map(t => `${SERVICE_TYPE_LABEL[t] || t}: <b>${fmt(by[t])}</b>`).join(' · ');
        const inp = (c, k) => { const cur = _prices.get(c.id + '|' + k.id); const miss = !(cur > 0);
            return `<input id="ingP_${c.id}_${k.id}" type="number" step="0.01" min="0" value="${cur != null ? esc(cur) : ''}" placeholder="${miss ? 'missing' : ''}" class="border rounded px-2 py-1 text-xs w-24 text-right ${miss ? 'bg-amber-50 border-amber-300' : ''}" ${canWrite() ? '' : 'disabled'}>`; };
        return `<div class="mt-6 border-t pt-4">
            <div class="font-semibold">Services that still need a price</div>
            <div class="text-xs text-gray-600 mt-1">${incomplete.length ? `${fmt(incomplete.length)} services miss at least one of the four prices. ${counts}` : '<span class="text-emerald-700">Every service in the catalog has all four prices.</span>'}
            Contract categories take the Economy price automatically when you save Economy. Leakage findings for these services stay "no price on file" until a price is saved.</div>
            <div class="flex gap-2 items-center flex-wrap mt-3">
                <select class="border rounded px-2 py-1.5 text-sm" onchange="_ingMissFilter('type', this.value)">${typeOpt('ALL', 'All types')}${Object.keys(SERVICE_TYPE_LABEL).map(t => typeOpt(t, SERVICE_TYPE_LABEL[t])).join('')}</select>
                <select class="border rounded px-2 py-1.5 text-sm" onchange="_ingMissFilter('only', this.value)"><option value="incomplete" ${_missFilter.only === 'incomplete' ? 'selected' : ''}>Only incomplete</option><option value="all" ${_missFilter.only === 'all' ? 'selected' : ''}>All services</option></select>
                <input class="border rounded px-2 py-1.5 text-sm w-56" placeholder="Search service name" value="${esc(_missFilter.q)}" onchange="_ingMissFilter('q', this.value)">
                <button class="px-3 py-1.5 rounded-lg bg-gray-100 text-sm" onclick="_ingMissExport()">Download list</button>
                <button class="px-3 py-1.5 rounded-lg bg-gray-100 text-sm" onclick="_ingMissReload()">Reload</button>
                <button class="px-3 py-1.5 rounded-lg bg-indigo-600 text-white text-sm disabled:opacity-50" onclick="_ingSaveShown()" ${_busy || !canWrite() ? 'disabled' : ''}>Save all typed prices on this page</button>
            </div>
            <div class="overflow-x-auto mt-3"><table class="w-full text-sm"><thead class="text-xs text-gray-500 text-left"><tr><th class="px-2 py-1">Service</th>${CORE_CATS.map(k => `<th class="px-2 py-1 text-right">${k.label}${k.hint ? `<div class="font-normal text-gray-400">${k.hint}</div>` : ''}</th>`).join('')}<th></th></tr></thead><tbody>
            ${shown.map(c => `<tr class="border-t"><td class="px-2 py-1.5">${esc(c.service_name)}<div class="text-xs text-gray-400">${esc(SERVICE_TYPE_LABEL[c.service_type] || c.service_type)}</div></td>${CORE_CATS.map(k => `<td class="px-2 py-1.5 text-right">${inp(c, k)}</td>`).join('')}<td class="px-2 py-1.5"><button class="px-2 py-1 rounded bg-emerald-600 text-white text-xs" onclick="_ingSavePrice(${c.id})" ${_busy || !canWrite() ? 'disabled' : ''}>Save</button></td></tr>`).join('') || '<tr><td class="px-2 py-3 text-gray-500" colspan="6">Nothing to show.</td></tr>'}
            </tbody></table></div>
            ${list.length > shown.length ? `<button class="mt-3 px-3 py-1.5 rounded-lg bg-gray-100 text-sm" onclick="_ingMissMore()">Show more (${fmt(list.length - shown.length)} left)</button>` : ''}</div>`;
    }
    window._ingPriceTemplate = () => downloadPriceTemplate().catch(e => { _priceMsg = { type: 'error', text: e.message }; render(); });
    window._ingPriceFile = (f) => importPrices(f);

    // ── UI ──────────────────────────────────────────────────────────────────
    window._ingTab = async function (t) {
        _tab = t; _msg = null; render();
        try {
            if (t === 'unlinked' && !_unlinked) await loadUnlinked();
            if (t === 'history' && !_batches) await loadBatches();
            if (t === 'prices' && !_missing) loadMissing();
        } catch (e) { _msg = { type: 'error', text: e.message }; }
        render();
    };
    window._ingSource = (s) => { _source = s; _parsed = null; _summary = null; _check = null; _chkTok++; _fileName = ''; _msg = null; _pharmacyPicked = false; render(); };
    window._ingPharmacy = (k) => { _pharmacy = k || null; _pharmacyPicked = true; reparsePharmacy(); render(); };
    window._ingFile = (f) => onFile(f);
    window._ingCommit = commit;
    window._ingCancel = () => { _parsed = null; _summary = null; _check = null; _chkTok++; _fileName = ''; _pharmacy = null; _pharmacyPicked = false; render(); };

    const card = (label, value, sub) => `<div class="rounded-xl border border-gray-100 shadow-sm p-4 bg-white"><div class="text-xs text-gray-500">${label}</div><div class="text-xl font-bold">${value}</div>${sub ? `<div class="text-xs text-gray-500 mt-0.5">${sub}</div>` : ''}</div>`;
    const banner = (m) => !m ? '' : `<div class="rounded-lg px-4 py-3 text-sm mb-4 ${m.type === 'ok' ? 'bg-emerald-50 text-emerald-800 border border-emerald-200' : m.type === 'warn' ? 'bg-amber-50 text-amber-800 border border-amber-200' : 'bg-red-50 text-red-700 border border-red-200'}">${esc(m.text)}</div>`;
    const SRC_LABEL = { LAB: 'Lab + Pathology', RIS: 'Scan (RIS)', PHARM: 'Pharmacy bills' };

    function uploadView() {
        const tabs = ['LAB', 'RIS', 'PHARM'].map(s => `<button class="px-3 py-1.5 rounded-lg text-sm ${_source === s ? 'bg-indigo-600 text-white' : 'bg-gray-100 text-gray-700'}" onclick="_ingSource('${s}')">${SRC_LABEL[s]}</button>`).join(' ');
        const phSel = _source !== 'PHARM' ? '' : `
            <div class="mt-3"><label class="text-sm text-gray-600">Which pharmacy is this file from?</label>
            <select class="border rounded-lg px-3 py-2 text-sm ml-2" onchange="_ingPharmacy(this.value)">
                <option value="">Choose…</option>${PHARMACIES.map(p => `<option value="${p.key}" ${_pharmacy === p.key ? 'selected' : ''}>${p.label}</option>`).join('')}
            </select></div>`;
        const drop = `<div class="mt-3"><input type="file" accept=".xlsx,.xls" class="text-sm" onchange="_ingFile(this.files[0]); this.value=''" ${_busy ? 'disabled' : ''}></div>`;
        let preview = '';
        if (_summary) {
            const s = _summary, ck = _check;
            let warn = '';
            if (s.source === 'PHARM' && s.labels) {
                const labelKeys = Object.keys(s.labels);
                const mismatch = labelKeys.some(l => { const p = PHARMACIES.find(p => p.hint.test(l)); return p && p.key !== _pharmacy; });
                if (mismatch) warn = `<div class="rounded-lg px-4 py-3 text-sm mb-3 bg-amber-50 text-amber-800 border border-amber-200">The file's own store name says <b>${esc(labelKeys.join(', '))}</b>, but you chose <b>${esc(PHARMACIES.find(p => p.key === _pharmacy).label)}</b>. Your choice is what gets saved. Check it before saving.</div>`;
            }
            if (ck && !ck.ok) warn += `<div class="rounded-lg px-4 py-3 text-sm mb-3 ${_source === 'PHARM' ? 'bg-red-50 text-red-700 border border-red-200' : 'bg-amber-50 text-amber-800 border border-amber-200'}">Could not check the database for duplicates (${esc(ck.msg)}). ${_source === 'PHARM' ? 'Saving is blocked: reload the page and upload the file again.' : 'The database will still reject rows it already has when you save.'}</div>`;
            const money = (v) => s.total != null ? ` · EGP ${fmt2(v)}` : '';
            const newN = ck && ck.ok ? ck.fresh.length : null, dbN = ck && ck.ok ? ck.dups.length : null;
            const newVal = ck && ck.ok && s.total != null ? ck.fresh.reduce((t, b) => t + b.total_value, 0) : null;
            const dbVal = ck && ck.ok && s.total != null ? ck.dups.reduce((t, b) => t + b.total_value, 0) : null;
            const checking = !ck ? 'checking database…' : '';
            const rejN = (ck && ck.ok ? ck.dups.length : 0) + s.dupInFile + (s.noCode || 0);
            preview = `${warn}
            <div class="grid grid-cols-2 md:grid-cols-4 gap-3 mt-4">
                ${card('New rows to save', newN == null ? '…' : fmt(newN), newN == null ? checking : esc(s.detail) + (newVal != null ? ` · EGP ${fmt2(newVal)}` : ''))}
                ${card('Already in database', dbN == null ? '…' : fmt(dbN), dbN == null ? checking : 'rejected as duplicates' + (dbVal != null ? ` · EGP ${fmt2(dbVal)}` : ''))}
                ${card('Repeated inside file', fmt(s.dupInFile), 'removed' + (s.total != null ? ` · EGP ${fmt2(s.dupValue)}` : ''))}
                ${card('Period', s.from ? s.from + ' → ' + s.to : '—', `${fmt(s.rows)} rows after removing repeats`)}
            </div>
            ${s.noCode ? `<div class="text-xs text-amber-700 mt-3">${fmt(s.noCode)} bills have no patient code (cash walk-ins) and cannot be linked to a patient, so they are not saved: EGP ${fmt2(s.noCodeValue)} in total. They are listed in the download below.</div>` : ''}
            ${s.source === 'PHARM' && s.noId === s.rows && s.rows ? `<div class="text-xs text-gray-600 mt-2">This export has no national ID column: bills link to patients only through codes already linked by earlier uploads. Unknown codes will wait in <b>Review</b>.</div>` : ''}
            ${s.byDept ? `<div class="text-xs text-gray-600 mt-3">Lab · Pathology visits: <b>${fmt(s.byDept.LAB)}</b> · <b>${fmt(s.byDept.PA)}</b>. Matching route · Lab → Lab dept (Out Patient / Oncology / Day Care): <b>${fmt(s.byRoute.LAB_DEPT)}</b> · Lab → any dept with service type Lab (inpatient): <b>${fmt(s.byRoute.ANY_DEPT_LAB)}</b> · Pathology → Pathology dept: <b>${fmt(s.byRoute.PA_DEPT)}</b>${s.byRoute.NONE ? ` · no route (old file layout): <b>${fmt(s.byRoute.NONE)}</b>` : ''}</div>` : ''}
            ${s.noVisitDept ? `<div class="text-xs text-amber-700 mt-1">${fmt(s.noVisitDept)} lab visits have a blank Department(VisitDoctor); they are treated as inpatient (matched against any department with service type Lab).</div>` : ''}
            ${s.skipped - (s.noCode || 0) > 0 ? `<div class="text-xs text-gray-500 mt-1">${fmt(s.skipped - (s.noCode || 0))} blank or unreadable rows skipped.</div>` : ''}
            ${s.issues.length ? `<div class="text-xs text-amber-700 mt-2">${s.issues.slice(0, 5).map(esc).join('<br>')}</div>` : ''}
            <div class="mt-4 flex gap-2 flex-wrap">
                <button class="px-4 py-2 rounded-lg bg-emerald-600 text-white text-sm font-semibold disabled:opacity-50" onclick="_ingCommit()" ${_busy || !ck ? 'disabled' : ''}>${_busy ? 'Saving…' : newN === 0 ? 'Nothing new to save' : 'Save new rows to database'}</button>
                <button class="px-4 py-2 rounded-lg bg-gray-100 text-sm" onclick="_ingCancel()">Cancel</button>
                ${rejN ? `<button class="px-4 py-2 rounded-lg bg-gray-100 text-sm" onclick="_ingRejectedExport()">Download rejected rows (${fmt(rejN)})</button>` : ''}
            </div>`;
        } else if (_parsed && _parsed.pending) {
            preview = `<div class="text-sm text-gray-600 mt-4">Choose the pharmacy above to see the preview.</div>`;
        }
        return `<div class="bg-white rounded-xl shadow p-5">
            <div class="flex gap-2 flex-wrap">${tabs}</div>
            <p class="text-xs text-gray-500 mt-2">Uploading the same period again is safe: rows already in the database (same id, date and value) are rejected as duplicates, only new rows are added, and patient links are kept.</p>
            ${phSel}${drop}${_busy && !_summary ? '<div class="text-sm text-gray-500 mt-3">Reading file…</div>' : ''}${preview}</div>`;
    }

    const REASONS = {
        no_national_id: ['No national ID in the file', 'text-red-700'],
        multiple_national_ids: ['Several national IDs under this code', 'text-red-700'],
        nid_not_in_patients: ['ID not in patients: add the patient or fix the ID', 'text-amber-700'],
        pending_relink: ['ID matches a patient: press Re-link all', 'text-emerald-700'],
    };
    let _revFilter = 'ALL';
    window._ingRevFilter = function (v) { _revFilter = v; render(); };
    window._ingRevExport = function () {
        const rows = (_unlinked || []).filter(u => _revFilter === 'ALL' || u.reason === _revFilter).map(u => ({
            System: u.source, Code: u.code, Name: u.patient_name || '', 'National ID in file': u.national_id || '',
            Rows: u.n_rows, 'Value EGP': u.total_value ?? '', 'First seen': (u.first_seen || '').slice(0, 10),
            'Last seen': (u.last_seen || '').slice(0, 10), Reason: (REASONS[u.reason] || [u.reason])[0],
            'Patient with that ID': u.cand_name || ''
        }));
        const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Review');
        XLSX.writeFile(wb, 'ids_to_review.xlsx');
    };
    function unlinkedView() {
        if (!_unlinked) return `<div class="bg-white rounded-xl shadow p-5 text-sm text-gray-500">Loading…</div>`;
        const SYS = { GLAB: 'Lab + Pathology (G-Lab)', RIS: 'Scan (RIS)', BCONNECT: 'Pharmacy (B-Connect)' };
        const list = _unlinked.filter(u => _revFilter === 'ALL' || u.reason === _revFilter);
        const rowHtml = (u) => { const i = _unlinked.indexOf(u); const rs = REASONS[u.reason] || [u.reason, ''];
            return `<tr class="border-t">
            <td class="px-2 py-1.5">${esc(u.patient_name || '—')}<div class="text-xs text-gray-400">code ${esc(u.code)}</div></td>
            <td class="px-2 py-1.5 text-xs">${esc(u.national_id || '—')}</td>
            <td class="px-2 py-1.5 text-xs ${rs[1]}">${esc(rs[0])}${u.cand_name ? `<div class="text-gray-500">Patient with this ID: ${esc(u.cand_name)}</div>` : ''}</td>
            <td class="px-2 py-1.5 text-center">${fmt(u.n_rows)}</td>
            <td class="px-2 py-1.5 text-right">${u.total_value != null ? fmt(u.total_value) : ''}</td>
            <td class="px-2 py-1.5"><input id="ingNid${i}" class="border rounded px-2 py-1 text-xs w-40" placeholder="Correct national ID"> <button class="px-2 py-1 rounded bg-indigo-600 text-white text-xs" onclick="_ingLink(${i})" ${canWrite() ? '' : 'disabled'}>Link</button></td></tr>`; };
        const block = (s) => { const rows = list.filter(u => u.source === s);
            return `<div class="mb-6"><div class="font-semibold mb-2">${SYS[s]} <span class="text-gray-400 font-normal">· ${fmt(rows.length)} codes</span></div>
            ${rows.length ? `<div class="overflow-x-auto"><table class="w-full text-sm"><thead class="text-xs text-gray-500 text-left"><tr><th class="px-2 py-1">Patient (as in file)</th><th class="px-2 py-1">National ID in file</th><th class="px-2 py-1">Why it waits</th><th class="px-2 py-1 text-center">Rows</th><th class="px-2 py-1 text-right">EGP</th><th class="px-2 py-1">Link by national ID</th></tr></thead><tbody>${rows.map(rowHtml).join('')}</tbody></table></div>` : '<div class="text-sm text-emerald-700">Nothing to review.</div>'}</div>`; };
        const opt = (v, l) => `<option value="${v}" ${_revFilter === v ? 'selected' : ''}>${l}</option>`;
        return `<div class="bg-white rounded-xl shadow p-5">
            <div class="flex items-start justify-between mb-3 gap-3 flex-wrap"><div class="text-sm text-gray-600 max-w-2xl">Codes are linked automatically only when the national ID in the file is identical to a patient's. Everything else waits here. Add the missing patient or correct the typo in the patients table, then press <b>Re-link all</b>; or type the correct national ID of an existing patient and press Link.</div>
            <div class="flex gap-2 items-center"><select class="border rounded px-2 py-1.5 text-sm" onchange="_ingRevFilter(this.value)">${opt('ALL', 'All reasons')}${Object.keys(REASONS).map(k => opt(k, REASONS[k][0])).join('')}</select>
            <button class="px-3 py-1.5 rounded-lg bg-gray-100 text-sm" onclick="_ingRevExport()">Download Excel</button>
            <button class="px-3 py-1.5 rounded-lg bg-gray-100 text-sm" onclick="_ingRelink()" ${_busy || !canWrite() ? 'disabled' : ''}>Re-link all</button></div></div>
            <div class="flex gap-3 items-center flex-wrap mb-4 text-sm bg-indigo-50 border border-indigo-100 rounded-lg px-3 py-2"><span class="text-gray-700">Upload the mapping workbook (patient id in the last column of each sheet):</span>
            <input type="file" accept=".xlsx" onchange="_ingMapFile(this.files[0]); this.value=''" ${_busy || !canWrite() ? 'disabled' : ''}>
            ${_mapReport && (_mapReport.failed.length + _mapReport.noPatient.length + _mapReport.noNid.length) ? '<button class="px-3 py-1.5 rounded-lg bg-gray-100 text-xs" onclick="_ingMapReport()">Download problems</button>' : ''}</div>
            ${block('BCONNECT')}${block('GLAB')}${block('RIS')}</div>`;
    }

    function historyView() {
        if (!_batches) return `<div class="bg-white rounded-xl shadow p-5 text-sm text-gray-500">Loading…</div>`;
        return `<div class="bg-white rounded-xl shadow p-5 overflow-x-auto"><table class="w-full text-sm"><thead class="text-xs text-gray-500 text-left"><tr><th class="px-2 py-1">Uploaded</th><th class="px-2 py-1">Source</th><th class="px-2 py-1">File</th><th class="px-2 py-1">Period</th><th class="px-2 py-1 text-right">Rows</th><th class="px-2 py-1 text-right">Unlinked</th><th class="px-2 py-1 text-right">EGP</th></tr></thead><tbody>
            ${_batches.map(b => `<tr class="border-t"><td class="px-2 py-1.5">${esc((b.uploaded_at || '').slice(0, 16).replace('T', ' '))}</td><td class="px-2 py-1.5">${esc(b.source)}${b.pharmacy ? ' · ' + esc(b.pharmacy) : ''}</td><td class="px-2 py-1.5">${esc(b.file_name)}</td><td class="px-2 py-1.5">${esc(b.period_from || '')} → ${esc(b.period_to || '')}</td><td class="px-2 py-1.5 text-right">${fmt(b.rows_in_file)}</td><td class="px-2 py-1.5 text-right">${b.rows_unlinked == null ? '' : fmt(b.rows_unlinked)}</td><td class="px-2 py-1.5 text-right">${b.total_value != null ? fmt(b.total_value) : ''}</td></tr>`).join('') || '<tr><td class="px-2 py-3 text-gray-500" colspan="7">No uploads yet.</td></tr>'}
            </tbody></table></div>`;
    }

    function pricesView() {
        return `<div class="bg-white rounded-xl shadow p-5">
            ${banner(_priceMsg)}
            <p class="text-sm text-gray-600">Every lab test, pathology test and scan service that appears in an upload is added to the catalog automatically. Download the sheet, fill in one price per financial category, and upload it back. Columns are matched by the exact category name in your financial categories table. Sheets named <b>Intervention Radiology</b> and <b>Medication</b> create those services in the catalog when uploaded.</p>
            <div class="mt-3 flex gap-3 items-center flex-wrap">
                <button class="px-3 py-2 rounded-lg bg-gray-100 text-sm" onclick="_ingPriceTemplate()">Download price sheet</button>
                <input type="file" accept=".xlsx" class="text-sm" onchange="_ingPriceFile(this.files[0]); this.value=''" ${_busy ? 'disabled' : ''}>
                <button class="px-3 py-2 rounded-lg bg-gray-100 text-sm" onclick="_ingAddIr()" ${_busy || !canWrite() ? 'disabled' : ''}>Add the 9 interventional radiology services</button>
            </div>
            ${missingView()}</div>`;
    }

    function render() {
        const el = document.getElementById('dataIngestSection'); if (!el) return;
        const tab = (k, l) => `<button class="px-3 py-2 text-sm border-b-2 ${_tab === k ? 'border-indigo-600 text-indigo-700 font-semibold' : 'border-transparent text-gray-500'}" onclick="_ingTab('${k}')">${l}</button>`;
        const body = _tab === 'upload' ? uploadView() : _tab === 'unlinked' ? unlinkedView() : _tab === 'history' ? historyView() : pricesView();
        el.innerHTML = `<div dir="ltr" class="max-w-6xl mx-auto">
            <div class="mb-3"><div class="text-lg font-bold">Department data uploads</div>
            <div class="text-sm text-gray-500">Lab and pathology, scan and pharmacy files go into the database here, linked to patients by ID.</div></div>
            ${canWrite() ? '' : '<div class="rounded-lg px-4 py-3 text-sm mb-4 bg-amber-50 text-amber-800 border border-amber-200">You can view this page, but only admin, manager or owner can upload.</div>'}
            <div class="flex gap-1 border-b mb-4">${tab('upload', 'Upload')}${tab('unlinked', 'Review')}${tab('history', 'History')}${tab('prices', 'Price lists')}</div>
            ${_tab !== 'prices' ? banner(_msg) : ''}${body}</div>`;
    }

    window.loadDataIngest = async function () { render(); };
    window.dataIngestReady = true;
    window.DataIngest = { _t: { toTs, cleanNid, splitTests, parseLab, parseRis, parsePharmacy, summarize, labRoute, sniffSource, sheetRows, normHeader, guessPharmacy, guessSource, pharmDbKey } };
    console.log('✅ data-ingest.js loaded');
})();
