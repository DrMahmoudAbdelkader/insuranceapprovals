/** pharmacy-audit.js — pharmacy dispensings vs State Fund receipts. Import the dispensing data here; the engine (GitHub workflow ph-audit.yml) matches it
 *  to the saved receipts after every sync and whenever something is imported, mapped or mapped. Nothing is matched in the browser.
 *  Screens: status · coverage (State Fund patients = those with receipts) · findings · patients · medications · months/pharmacies · item mapping · raw import. Tables come from pa-table.js. */
(function (global) {
    'use strict';
    const BASE = 'https://mafonoitqwwztotgigjg.supabase.co/rest/v1/', SECTION_ID = 'pharmacyAuditSection', MODULE_ID = 'pharmacyaudit', TITLE = 'Pharmacy Audit';
    const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const money = v => v == null ? '—' : Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const when = ts => ts ? new Date(ts).toLocaleString('en-GB', { timeZone: 'Africa/Cairo' }) : '—';
    const H = () => (global.getHeaders ? global.getHeaders() : {});
    const rpc = async (fn, body) => (await global.axios.post(BASE + 'rpc/' + fn, body || {}, { headers: H() })).data;
    const get = async (path, extra) => (await global.axios.get(BASE + path, { headers: { ...H(), ...(extra || {}) } }));
    const STATUS = { open: 'Open', justified: 'Justified', false_finding: 'False finding', billed_later: 'Billed later', recovered: 'Recovered' };

    /* ───── import: the clean design (12 columns) -> rows. Pure, so it can be tested. ───── */
    const COLS = { patient_code: /^patient id$/i, national_id: /^national id$/i, patient_name: /^patient name$/i, item: /^item$/i, quantity: /^quantity$/i, disp_date: /^date$/i,
        pharmacy: /^pharmacy$/i, notes: /^notes$/i, unique_name: /^unique name/i, form: /^form$/i, price: /^price/i, total: /^total value/i };
    const num = v => { if (v == null || v === '') return null; const n = Number(String(v).replace(/,/g, '')); return isFinite(n) ? n : null; };
    const text = v => v == null ? '' : String(v).replace(/\.0$/, '').trim();
    function isoDate(v) {
        if (typeof v === 'number') { const d = new Date(Math.round((v - 25569) * 864e5)); return d.toISOString().slice(0, 10); }
        if (v instanceof Date) return v.toISOString().slice(0, 10);
        const m = String(v).trim().match(/^(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{4})/); if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
        return /^\d{4}-\d{2}-\d{2}/.test(String(v)) ? String(v).slice(0, 10) : null;
    }
    function parseRows(aoa) {
        const head = (aoa[0] || []).map(h => String(h == null ? '' : h).trim()), idx = {};
        for (const [k, re] of Object.entries(COLS)) idx[k] = head.findIndex(h => re.test(h));
        const need = ['patient_code', 'item', 'quantity', 'disp_date', 'pharmacy', 'total'], missing = need.filter(k => idx[k] < 0);
        if (missing.length) return { error: 'Missing columns in file: ' + missing.join('، ') };
        const seen = new Map(), rows = []; let bad = 0;
        for (const r of aoa.slice(1)) {
            if (!r || r.every(c => c == null || c === '')) continue;
            const o = {}; for (const k in idx) o[k] = idx[k] < 0 ? null : r[idx[k]];
            const date = isoDate(o.disp_date), qty = num(o.quantity); if (!date || qty == null || !text(o.item)) { bad++; continue; }
            let nid = text(o.national_id); if (!/^(\d{14}|\d{8})$/.test(nid)) nid = '';   // 8 digits = likely passport
            const row = { patient_code: text(o.patient_code), national_id: nid, patient_name: text(o.patient_name), item: text(o.item), quantity: qty, disp_date: date, pharmacy: text(o.pharmacy),
                notes: text(o.notes), unique_name: text(o.unique_name), form: text(o.form), price: num(o.price), total: num(o.total) };
            const base = [row.patient_code, row.item, qty, date, row.pharmacy, row.total].join('|'), n = (seen.get(base) || 0) + 1; seen.set(base, n);   // identical lines are legitimate: number them
            row.k = base + '#' + n; rows.push(row);
        }
        return { rows, bad };
    }


    /* ───── helpers shared by the screens ───── */
    const T = () => global.PaTable;
    const enc = encodeURIComponent, clean = t => String(t || '').trim().replace(/[(),*%\\]/g, ' ').replace(/\s+/g, ' ').trim();
    const range = (page, size) => ({ Range: `${page * size}-${page * size + size - 1}`, Prefer: 'count=exact' });
    const totalOf = r => +((r.headers && r.headers['content-range'] || '0/0').split('/')[1]) || 0;
    const order = (sort, dflt) => 'order=' + ((sort && sort.length ? sort : dflt).map(s => `${s.k}.${s.dir}.nullslast`).join(',') || 'id.asc');
    const catName = c => ({ 'غير معرّف الهوية': 'Unidentified ID', 'غير محدد': 'Not specified' })[c] || c;
    const SCOPE = { passport: ['Non-SF (likely passport)', 'bg-orange-100 text-orange-800'], audited: ['Audited against SF receipts', 'bg-emerald-100 text-emerald-800'], out_of_scope: ['Out of scope (no SF receipts)', 'bg-amber-100 text-amber-800'], unidentified: ['Unidentified ID', 'bg-gray-200 text-gray-700'],
        no_key: ['Item without unified name', 'bg-gray-200 text-gray-700'], unpriced: ['No price', 'bg-gray-200 text-gray-700'] };
    const badge = (map, k) => { const m = map[k]; return m ? `<span class="px-2 py-0.5 rounded ${m[1]}">${m[0]}</span>` : esc(k); };
    const SRC = { none: ['Unmapped', 'bg-rose-100 text-rose-800'], auto: ['Automatic', 'bg-sky-100 text-sky-800'], manual: ['Manual', 'bg-indigo-100 text-indigo-800'] };
    const card = (t, v, c, sub, go) => `<${go ? 'button' : 'div'} class="pa-card" ${go ? `data-go="${go}"` : ''}><div class="text-xs text-gray-500">${t}</div><div class="text-2xl font-bold ${c || ''}">${v}</div>${sub ? `<div class="text-xs text-gray-500">${sub}</div>` : ''}</${go ? 'button' : 'div'}>`;
    const sel = (id, opts, cur) => `<select id="${id}" class="border rounded p-1">${opts.map(([v, l]) => `<option value="${esc(v)}" ${String(cur) === String(v) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
    const dateIn = (id, v) => `<input id="${id}" type="date" value="${esc(v || '')}" class="border rounded p-1">`;

    /* ───── suggestion for an unmapped billed item (a hint only, never saved by itself) ───── */
    const STOP = new Set('MG ML MCG G GM IU L TABLET TABLETS TAB TABS CAPSULE CAPSULES CAP CAPS VIAL VIALS AMPOULE AMPOULES AMP AMPS INJ INJECTION SYRINGE SOLUTION INFUSION IV ORAL SYRUP SUSPENSION CREAM BAG BOTTLE OINTMENT DROPS PEN FILM COATED PACK OF X FOR USE POWDER'.split(' '));
    const toks = t => (String(t).toUpperCase().replace(/\+/g, ' ').match(/[A-Z]+/g) || []).filter(w => w.length > 1 && !STOP.has(w));
    function suggestKey(name, keys) {
        const w = toks(name); if (!w.length) return null; let best = null;
        for (const k of keys) {
            const kw = k.split(' '); if (!kw.length) continue;
            const sc = kw.reduce((s, x) => s + Math.max(0, ...w.map(t => t === x ? 1 : (t.length >= 5 && x.length >= 5 && t.slice(0, 5) === x.slice(0, 5)) ? 0.7 : 0)), 0) / kw.length;
            if (sc > 0.5 && (!best || sc > best.score || (sc === best.score && kw.length > best.key.split(' ').length))) best = { key: k, score: Math.round(sc * 100) / 100 };
        }
        return best;
    }

    /* ───── unified names: the same key the engine builds (med_key in ph_audit_core.py) ───── */
    const KEYSTOP = new Set('MG ML MCG G GM IU L TABLET TABLETS TAB TABS CAPSULE CAPSULES CAP CAPS VIAL VIALS AMPOULE AMPOULES AMP AMPS INJ INJECTION INJECTIONS SYRINGE SYRINGES SOLUTION INFUSION IV I V ORAL SYRUP SUSPENSION CREAM BAG BOTTLE OINTMENT DROPS PRE FILLED PEN S C SR XR FILM COATED SUPPOSITORY PRICE PACK OF X FOR USE POWDER SOLN DISPERSIBLE'.split(' '));
    const medKey = n => (String(n == null ? '' : n).toUpperCase().replace(/\+/g, ' ').match(/[A-Z]+/g) || []).filter(t => t.length > 1 && !KEYSTOP.has(t)).slice(0, 3).join(' ') || null;
    const norm = s => String(s == null ? '' : s).toLowerCase().replace(/\s+/g, ' ').trim();

    /** a mapping sheet -> {kind:'sf'} (SF item -> unified name) or {kind:'catalog'} (pharmacy item -> unified name) */
    function readMapping(aoa) {
        const head = (aoa[0] || []).map(norm), find = re => head.findIndex(h => re.test(h));
        const sf = find(/^original name$/), target = find(/^matched modified name$/), item = find(/^item$/), uniq = find(/^unique name/), form = find(/^form$/);
        const kind = sf >= 0 && target >= 0 ? 'sf' : item >= 0 && uniq >= 0 ? 'catalog' : null;
        if (!kind) return { error: 'Required columns: Original Name + Matched Modified Name, or Item + Unique Name' };
        const a = kind === 'sf' ? sf : item, b = kind === 'sf' ? target : uniq, out = new Map();
        for (const r of aoa.slice(1)) {
            const from = String((r && r[a]) == null ? '' : r[a]).trim(), to = String((r && r[b]) == null ? '' : r[b]).trim();
            if (from && to) out.set(norm(from), { item: from, unique_name: to, form: form < 0 ? '' : String(r[form] == null ? '' : r[form]).trim() });
        }
        return { kind, rows: [...out.values()] };
    }
    /** which SF rows to save. billed: rows of pha_map_list; known: Set of medication keys that exist in the dispensings / catalogue */
    function planSfMap(pairs, billed, known, replace) {
        const by = new Map(); for (const b of billed) { const k = norm(b.item_name); by.set(k, [...(by.get(k) || []), b]); }
        const rows = [], unknown = [], kept = [];
        for (const p of pairs) {
            const key = medKey(p.unique_name);
            if (!key || !known.has(key)) { unknown.push(p); continue; }          // saving it would hide the automatic match and flag everything as unbilled
            for (const b of by.get(norm(p.item)) || [{ item_name: p.item }]) {
                if (!replace && b.source === 'manual' && b.med_key !== key) { kept.push(p); continue; }
                rows.push({ item: b.item_name, med_key: key });
            }
        }
        return { rows, unknown, kept };
    }
    async function pageAll(path) {
        const out = []; for (;;) { const r = (await get(`${path}&limit=1000&offset=${out.length}`)).data; out.push(...r); if (r.length < 1000) return out; }
    }
    /** Reads a whole filtered set by walking the primary key: no OFFSET and no COUNT, so each request stays cheap however deep it goes.
     *  path must select id and carry no order / limit. */
    async function pageById(path, onProgress, size = 1000) {
        const out = [];
        for (let after = null; ;) {
            const r = (await get(`${path}${after == null ? '' : '&id=gt.' + after}&order=id.asc&limit=${size}`)).data;
            if (!r.length) return out;
            for (const x of r) out.push(x);
            after = r[r.length - 1].id;
            if (onProgress) onProgress(out.length);
        }
    }
    async function catalog() {
        let rows; try { rows = await pageAll('pha_item_catalog?select=*&order=item.asc'); } catch (e) { rows = await pageAll('pha_item_catalog?select=*'); }
        return new Map(rows.filter(r => r.unique_name).map(r => [norm(r.item || r.item_name), r]));
    }

    /* ───── duplicate check against the database (nothing is uploaded before the user confirms) ───── */
    const fpOf = r => [r.patient_code || r.national_id, norm(r.item), r.disp_date, r.quantity, r.total, norm(r.pharmacy)].join('|');
    function numberRows(rows) { const n = new Map(); return rows.map((r, i) => { const f = fpOf(r); n.set(f, (n.get(f) || 0) + 1); return { i, n: n.get(f), code: r.patient_code, nid: r.national_id, item: r.item, uniq: r.unique_name, date: r.disp_date, qty: r.quantity, total: r.total, pharmacy: r.pharmacy }; }); }
    async function checkRows(rows, progress) {
        const probe = numberRows(rows), st = new Array(rows.length).fill('new');
        for (let i = 0; i < probe.length; i += 1500) { for (const x of await rpc('pha_dup_check', { p_rows: probe.slice(i, i + 1500) })) st[x.i] = x.state; if (progress) progress(Math.min(i + 1500, probe.length), probe.length); }
        return { fresh: rows.filter((_, i) => st[i] === 'new'), similar: rows.filter((_, i) => st[i] === 'similar'), dup: rows.filter((_, i) => st[i] === 'dup') };
    }
    function downloadRows(rows, name) { const X = global.XLSX, wb = X.utils.book_new(); X.utils.book_append_sheet(wb, X.utils.json_to_sheet(rows.map(({ k, ...r }) => r)), 'rows'); X.writeFile(wb, name + '.xlsx'); }

    const CSS = `#S{--ink:#14213d;--brand:#0f766e;--line:#e2e8f0;color:var(--ink)}
#S .rounded-xl{border:1px solid var(--line);box-shadow:none;border-radius:14px}
#S input:not([type=checkbox]):not([type=file]),#S select{border-color:var(--line);border-radius:8px;padding:6px 9px;background:#fff}
#S :focus-visible{outline:2px solid var(--brand);outline-offset:1px}
#S button:not([disabled]):hover{filter:brightness(.94)}
#S .bg-indigo-600{background:var(--brand)}
#S thead th{background:#f1f5f9;border-bottom:2px solid var(--line);padding:10px 8px}
#S tbody tr:nth-child(even){background:#f8fafc}#S tbody tr[data-i]:hover{background:#ecfdf5}
#S td{padding:9px 8px;font-variant-numeric:tabular-nums}
#S .pa-tabs{display:flex;gap:4px;overflow-x:auto;border-bottom:1px solid var(--line)}
#S .pa-tabs button{white-space:nowrap;padding:10px 14px;border-bottom:3px solid transparent;color:#64748b}
#S .pa-tabs button[aria-selected=true]{border-color:var(--brand);color:var(--ink);font-weight:700}
#S .pa-card{text-align:start;background:#fff;border:1px solid var(--line);border-radius:14px;padding:14px}
#S .pa-card[data-go]{cursor:pointer}#S .pa-card[data-go]:hover{border-color:var(--brand)}
#S .pa-bar{display:flex;height:22px;border-radius:999px;overflow:hidden;background:#e2e8f0}#S .pa-bar button{min-width:3px}
#S #pfDrill:not(:empty),#S #ppDrill:not(:empty){position:fixed;top:0;bottom:0;right:0;width:min(920px,96vw);overflow:auto;z-index:60;background:#f8fafc;padding:12px;box-shadow:0 0 0 100vmax rgba(15,23,42,.45)}`.replace(/#S/g, '#' + SECTION_ID);

    /* ───── quantity-first outcomes (computed by ph_audit_core.py) ───── */
    const OUTCOME = { unclaimed: ['Unclaimed dispensing', 'bg-rose-100 text-rose-800'], wrong_item: ['Claimed under wrong item name', 'bg-purple-100 text-purple-800'],
        wrong_qty: ['Wrong quantity, value matches', 'bg-amber-100 text-amber-800'], value_diff: ['Quantity matches, value differs', 'bg-sky-100 text-sky-800'], overclaimed: ['Claimed more than dispensed', 'bg-gray-200 text-gray-700'], date_split: ['Totals agree, quantities per date differ', 'bg-yellow-100 text-yellow-800'] };
    const outName = k => (OUTCOME[k] || [k || '—'])[0];
    const LIST_COLS = 'id,national_id,med_key,patient_name,patient_code,fin_category,pharmacies,first_date,last_date,dispensed_lines,max_single_value,dispensed_qty,billed_qty,qty_gap,dispensed_value,billed_value,value_gap,billed_lines,last_billed_date,outcome,confirmed_qty,unbilled_value,review_value,unbilled_events,status,note';
    const UNCLAIMED_HEAD = ['Patient', 'National ID', 'Pharmacy code', 'Financial category', 'Medication', 'Item as dispensed', 'Dispensing date', 'Pharmacy', 'Dispensed qty', 'Claimed qty', 'Unclaimed qty', 'Unclaimed value (EGP)'];
    /** findings (with detail) -> one row per CONFIRMED unclaimed dispensing. A finding a reviewer has closed (justified, recovered ...) is left out. */
    function unclaimedRows(findings) {
        const out = [];
        for (const f of findings) {
            if (f.status !== 'open') continue;
            for (const e of (f.detail && f.detail.disp) || []) if (e.confirmed)
                out.push([f.patient_name, f.national_id, f.patient_code || '', catName(f.fin_category) || '', f.med_key, e.item || '', e.date, e.pharmacy || '', e.qty, e.claimed_qty, e.unclaimed_qty, e.unclaimed_value]);
        }
        return out.sort((a, b) => String(a[0]).localeCompare(String(b[0]), 'ar') || String(a[4]).localeCompare(String(b[4])) || String(a[6]).localeCompare(String(b[6])));
    }
    async function downloadUnclaimed(onProgress) {
        const rows = unclaimedRows(await pageById('pha_findings?select=id,national_id,med_key,patient_name,patient_code,fin_category,status,detail&active=eq.true&status=eq.open&confirmed_qty=gt.0', onProgress, 500));
        if (!rows.length) { global.alert && global.alert('No confirmed unclaimed items.'); return; }
        const X = global.XLSX, wb = X.utils.book_new(), ws = X.utils.aoa_to_sheet([UNCLAIMED_HEAD, ...rows]);
        ws['!cols'] = [30, 17, 13, 24, 28, 36, 14, 18, 12, 11, 13, 18].map(wch => ({ wch })); ws['!autofilter'] = { ref: ws['!ref'] };
        X.utils.book_append_sheet(wb, ws, 'Unclaimed items'); X.writeFile(wb, 'unclaimed_items_' + new Date().toISOString().slice(0, 10) + '.xlsx', { compression: true });
    }

    /* ───── screen ───── */
    let sec, tab = 'status', openId = null;
    const TABS = [['status', 'Status & import'], ['coverage', 'Coverage (SF patients)'], ['findings', 'Findings'], ['patients', 'Patients'], ['icu', 'ICU / BMT'], ['items', 'Medications'], ['months', 'Months & pharmacies'], ['map', 'Item mapping'], ['raw', 'Raw design import']];
    const shell = () => `<div dir="ltr" class="space-y-4"><h2 class="text-2xl font-bold">${TITLE}</h2>
      <nav class="pa-tabs" role="tablist">${TABS.map(([k, l]) => `<button role="tab" data-tab="${k}" aria-selected="${tab === k}">${l}</button>`).join('')}</nav>
      <div id="paBody" class="space-y-4"></div></div>`;
    const body = () => sec.querySelector('#paBody'), fail = e => { body().innerHTML = `<div class="bg-rose-50 border border-rose-300 rounded-xl p-4 text-sm">${esc((e.response && e.response.data && (e.response.data.message || e.response.data.hint)) || e.message)}</div>`; };
    function show(t) {
        tab = t; sec.innerHTML = shell(); sec.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => { openId = null; show(b.dataset.tab); });
        if (!global.PaTable) { body().innerHTML = '<div class="bg-amber-50 border border-amber-300 rounded-xl p-4 text-sm">Could not load the table component (pa-table.js). Refresh the page.</div>'; return; }
        ({ status: viewStatus, coverage: viewCoverage, findings: viewFindings, patients: viewPatients, icu: viewIcu, items: viewItems, months: viewMonths, map: viewMap, raw: viewRaw })[t]().catch(fail);
    }
    const guard = fn => async e => { try { await fn(e); } catch (x) { fail(x); } };

    async function viewRaw() {            // the three raw pharmacy exports -> pha_dispensings (parsers + screen live in pharmacy-raw-import.js)
        if (!global.PharmacyRawImport) { body().innerHTML = '<div class="bg-amber-50 border border-amber-300 rounded-xl p-4 text-sm">Could not load the raw import module (pharmacy-raw-import.js). Refresh the page.</div>'; return; }
        global.PharmacyRawImport.render(body(), { rpc, get, esc, money });
    }

    /* ── status ── */
    async function viewStatus() {
        const o = await rpc('pha_overview'), run = o.run, d = o.disp;
        const runTxt = !run ? 'No run yet' : run.status === 'done' ? 'Last match: ' + when(run.finished_at) : run.status === 'error' ? 'Last run failed: ' + esc(run.error) : run.status === 'running' ? 'Running…' : 'Queued (starts after the sync or within 3 hours)';
        const st = run && run.stats || {};
        body().innerHTML = `<div class="bg-sky-50 border border-sky-300 rounded-xl p-3 text-sm">⚠ Matching is done <b>only against saved State Fund receipts</b>. A State Fund patient is anyone whose national ID appears in them; dispensing for an ID
            with no receipt (private, health insurance…) is not compared and is totalled in the Coverage tab.</div>
        <div class="grid grid-cols-2 md:grid-cols-4 gap-3">${card('Imported dispensing lines', Number(d.lines).toLocaleString('en-US'))}${card('Period', d.min ? d.min + ' → ' + d.max : '—')}
          ${card('Open findings', o.findings.n)}${card('Unbilled value (open)', money(o.findings.unbilled), 'text-rose-700')}
          ${st.out_of_scope_patients != null ? card('Out of scope (no receipts)', money(st.dispensed_non_sf_value) + ' EGP', 'text-amber-700', `${st.out_of_scope_patients} patients · ${st.out_of_scope_lines} lines`) : ''}
          ${st.sf_patients_without_drug_billing != null ? card('SF patients with no drug billing', st.sf_patients_without_drug_billing + ' patients', st.sf_patients_without_drug_billing ? 'text-rose-700' : '', 'They have receipts but no billed drug, and are audited') : ''}
          ${st.unidentified_lines != null ? card('Lines without ID', Number(st.unidentified_lines).toLocaleString('en-US'), '', 'Not audited') : ''}${st.unpriced_lines != null ? card('Lines without price', Number(st.unpriced_lines).toLocaleString('en-US')) : ''}</div>
        <div class="bg-white rounded-xl shadow p-4 space-y-2"><div class="text-sm">${runTxt}</div>
          ${st.billed_unmapped_lines != null ? `<div class="text-xs text-gray-600">Unmapped billed drug lines: ${Number(st.billed_unmapped_lines).toLocaleString('en-US')} · lines without unified name: ${st.no_unique_name_lines || 0}</div>` : ''}
          <button id="paRun" class="px-3 py-1.5 bg-indigo-600 text-white rounded-lg text-sm">Match now</button></div>
        <div class="bg-white rounded-xl shadow p-4 space-y-3"><h3 class="font-bold">Import a dispensing file (clean 12-column design), or use the Raw design import tab for the three original files</h3>
          <p class="text-xs text-gray-600">Upload monthly (up to ~150k lines per file). Re-uploading a file or an overlapping period is safe: only new lines are added. Matching starts automatically.</p>
          <input id="paFile" type="file" accept=".xlsx,.xls,.csv" multiple class="text-sm"><div id="paProg" class="text-sm"></div></div>
        <div class="bg-white rounded-xl shadow p-4"><h3 class="font-bold mb-2">Recent imports</h3><div id="paBatches"></div></div>`;
        body().querySelector('#paRun').onclick = async e => { e.target.disabled = true; try { await rpc('pha_request_run', { p_trigger: 'button' }); show('status'); } catch (x) { fail(x); } };
        body().querySelector('#paFile').onchange = async e => { const files = [...e.target.files]; e.target.value = ''; if (files.length) await importFiles(files); };
        T().create(body().querySelector('#paBatches'), { id: 'batches', size: 25, sizes: [10, 25, 50], search: false, export: false, data: o.batches || [], cols: [
            { k: 'filename', label: 'File' }, { k: 'rows_in_file', label: 'Lines in file', type: 'num' }, { k: 'rows_new', label: 'New', type: 'num' }, { k: 'rows_dup', label: 'Duplicate', type: 'num' },
            { k: 'date_min', label: 'From', ltr: true }, { k: 'date_max', label: 'To', ltr: true }, { k: 'created_at', label: 'Time', render: r => when(r.created_at) }], sort: [{ k: 'created_at', dir: 'desc' }] });
    }
    async function importFiles(files) {
        const prog = body().querySelector('#paProg'), say = t => { prog.textContent = t; };
        try {
            const all = new Map(); let bad = 0, inFiles = 0;
            for (const f of files) {
                say('Reading ' + f.name + ' …');
                const wb = global.XLSX.read(await f.arrayBuffer(), { type: 'array', cellDates: false }), res = parseRows(global.XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: null }));
                if (res.error) return say('✘ ' + f.name + ': ' + res.error);
                bad += res.bad; for (const r of res.rows) { if (all.has(r.k)) inFiles++; else all.set(r.k, r); }
            }
            const rows = [...all.values()]; if (!rows.length) return say('No valid lines.' + (bad ? ` (${bad} invalid)` : ''));
            if (rows.length > 200000) return say('✘ More than 200k lines: split the files.');
            if (rows.some(r => !r.unique_name)) { const cat = await catalog(); for (const r of rows) if (!r.unique_name) { const c = cat.get(norm(r.item)); if (c) { r.unique_name = c.unique_name; r.form = r.form || c.form || ''; } } }
            const res = await checkRows(rows, (d, t) => say(`Checking the database ${d} / ${t}`));
            prog.innerHTML = `<div class=\"space-y-3 mt-2\"><div class=\"font-bold\">Check result: nothing uploaded yet</div>
              <div class=\"grid grid-cols-2 md:grid-cols-4 gap-3\">${card('Lines in files', rows.length.toLocaleString('en-US'), '', [inFiles && `${inFiles} repeated across files`, bad && `${bad} invalid`].filter(Boolean).join(' · '))}
              ${card('New', res.fresh.length.toLocaleString('en-US'), 'text-emerald-700')}${card('Already saved (excluded)', res.dup.length.toLocaleString('en-US'), 'text-rose-700')}${card('Similar (review)', res.similar.length.toLocaleString('en-US'), 'text-amber-700', 'Same patient, item, date and quantity, but value, pharmacy or item spelling differs')}</div>
              <label class=\"block\"><input type=\"checkbox\" data-inc> Upload similar lines too</label>
              <div class=\"flex flex-wrap gap-2\"><button data-up class=\"px-4 py-2 bg-indigo-600 text-white rounded-lg\"></button>
              ${res.dup.length ? '<button data-dl=\"dup\" class=\"px-3 py-2 bg-gray-100 rounded-lg\">Download excluded</button>' : ''}${res.similar.length ? '<button data-dl=\"similar\" class=\"px-3 py-2 bg-gray-100 rounded-lg\">Download similar</button>' : ''}
              <button data-no class=\"px-3 py-2 bg-gray-100 rounded-lg\">Cancel</button></div></div>`;
            const up = prog.querySelector('[data-up]'), inc = prog.querySelector('[data-inc]'), chosen = () => inc.checked ? res.fresh.concat(res.similar) : res.fresh;
            const label = () => { const n = chosen().length; up.textContent = n ? `Upload ${n.toLocaleString('en-US')} lines` : 'Nothing new to upload'; up.disabled = !n; }; inc.onchange = label; label();
            prog.querySelectorAll('[data-dl]').forEach(x => x.onclick = () => downloadRows(res[x.dataset.dl], 'pharmacy_' + x.dataset.dl));
            prog.querySelector('[data-no]').onclick = () => say('Upload cancelled.');
            up.onclick = async () => {
                const send = chosen(); up.disabled = true;
                try {
                    const id = await rpc('pha_import_begin', { p_file: [...files].map(f => f.name).join(' + '), p_rows: send.length }); let n = 0, dup = 0;
                    for (let i = 0; i < send.length; i += 1500) { const r = await rpc('pha_import_rows', { p_batch: id, p_rows: send.slice(i, i + 1500) }); n += r.new; dup += r.dup; up.textContent = `${Math.min(i + 1500, send.length)} / ${send.length}`; }
                    await rpc('pha_import_end', { p_batch: id });
                    say(`✔ Added ${n} · rejected by server as duplicate ${dup} · excluded before upload ${rows.length - send.length} · matching scheduled`);
                } catch (e) { say('✘ Upload stopped: ' + ((e.response && e.response.data && e.response.data.message) || e.message) + ' Select the file again; saved lines will be excluded.'); }
            };
        } catch (e) { say('✘ Nothing uploaded: ' + ((e.response && e.response.data && e.response.data.message) || e.message)); }
    }

    /* ── coverage: who is a State Fund patient (has receipts) and who is not; the financial category is shown for information only ── */
    const categories = async () => [...new Set((await get('pha_coverage?select=category&limit=5000')).data.map(x => x.category))].sort((a, b) => String(a).localeCompare(String(b), 'ar'));
    async function viewCoverage() {
        const cv = await get('pha_coverage?select=*&limit=5000'), by = {};
        for (const r of cv.data) { const c = by[r.category] = by[r.category] || { category: r.category, lines: 0, value: 0 }; c['p_' + r.status] = +r.patients; c['l_' + r.status] = +r.lines; c['v_' + r.status] = +r.value; c.lines += +r.lines; c.value += +r.value; }
        const pp = await pageAll('pha_patients?select=lines,dispensed_value&id_type=eq.passport&order=pat_key');
        const pv = pp.reduce((s, r) => s + +r.dispensed_value, 0), pl = pp.reduce((s, r) => s + +r.lines, 0);
        const un = Object.values(by).find(r => r.v_unidentified != null);
        if (pp.length && un) { un.v_unidentified -= pv; un.l_unidentified -= pl; un.value -= pv; un.lines -= pl; by.passport = { category: SCOPE.passport[0], scope: 'passport', lines: pl, value: pv, v_out_of_scope: pv, p_out_of_scope: pp.length }; }
        const rows = Object.values(by).filter(r => r.lines > 0), tot = k => rows.reduce((s, r) => s + (r[k] || 0), 0);
        body().innerHTML = `<div class="bg-sky-50 border border-sky-300 rounded-xl p-3 text-sm space-y-1"><div><b>Who is a State Fund patient?</b> Anyone whose national ID appears in the saved State Fund receipts. Their dispensing is matched to those receipts; an ID with no receipt is out of scope.</div>
            <div class="text-xs text-gray-600">The financial category in patient data is for information only. No manual activation is needed: once a receipt appears, the patient is audited in the next match.</div></div>
          <div class="pa-bar">${[['audited', '#0f766e'], ['out_of_scope', '#d97706'], ['unidentified', '#94a3b8']].map(([k, c]) => `<button data-go="${k}" title="${SCOPE[k][0]}: ${money(tot('v_' + k))}" style="background:${c};flex:${Math.max(0, tot('v_' + k))} 0 0"></button>`).join('')}</div>
          <div class="grid grid-cols-2 md:grid-cols-4 gap-3">${card('Audited (has receipts)', money(tot('v_audited')) + ' EGP', 'text-emerald-700', tot('p_audited') + ' patients, view', 'audited')}${card('Out of scope (no receipts)', money(tot('v_out_of_scope')) + ' EGP', 'text-amber-700', tot('p_out_of_scope') + ' patients, view', 'out_of_scope')}
            ${card('Unidentified ID', money(tot('v_unidentified')) + ' EGP', '', tot('l_unidentified') + ' lines, view', 'unidentified')}${card('No unified name / no price', (tot('l_no_key') + tot('l_unpriced')).toLocaleString('en-US') + ' lines')}</div>
          <div class="rounded-xl bg-white p-3 text-sm space-y-2"><button id="paChk" class="px-3 py-1.5 bg-indigo-600 text-white rounded-lg">Check classification</button> <span class="text-xs text-gray-500">Finds patients who should have been audited, and conflicting codes</span><div id="paChkTbl"></div></div>
          <p class="text-xs text-gray-500">Click a category in the table to see its patients.</p><div id="paCov"></div>`;
        const openPatients = pre => { viewPatients.preset = pre; show('patients'); };
        body().querySelectorAll('[data-go]').forEach(x => x.onclick = () => openPatients({ scope: x.dataset.go }));
        body().querySelector('#paChk').onclick = guard(async () => {
            const data = await rpc('pha_scope_check'), box = body().querySelector('#paChkTbl');
            if (!data.length) { box.textContent = '✔ No conflicts found.'; return; }
            T().create(box, { id: 'scope_chk', size: 25, exportName: 'classification_check', data, cols: [{ k: 'issue', label: 'Issue' }, { k: 'patient_name', label: 'Patient' }, { k: 'patient_code', label: 'Pharmacy code', ltr: true }, { k: 'national_id', label: 'National ID', ltr: true }, { k: 'detail', label: 'Details', ltr: true }, { k: 'value', label: 'Dispensed value', type: 'money', sum: true }] });
        });
        const money0 = r => ({ type: 'money', sum: true, ...r });
        T().create(body().querySelector('#paCov'), { id: 'coverage', size: 50, exportName: 'pharmacy_audit_coverage', data: rows, sort: [{ k: 'value', dir: 'desc' }], colFilters: true, onRow: r => openPatients(r.scope ? { scope: r.scope } : { cat: r.category }), cols: [
            { k: 'category', label: 'Financial category (information only)', get: r => catName(r.category) },
            money0({ k: 'lines', label: 'Lines', type: 'num' }), money0({ k: 'value', label: 'Value' }),
            money0({ k: 'v_audited', label: 'Audited value' }), { k: 'p_audited', label: 'Audited patients', type: 'num', sum: true },
            money0({ k: 'v_out_of_scope', label: 'Out-of-scope value' }), { k: 'p_out_of_scope', label: 'Out-of-scope patients', type: 'num', sum: true },
            { k: 'l_no_key', label: 'No unified name', type: 'num', sum: true, hidden: true }, { k: 'l_unpriced', label: 'No price', type: 'num', sum: true, hidden: true }, money0({ k: 'v_unidentified', label: 'Unidentified', hidden: true })] });
    }

    /* ── findings (server-side filter / sort / page) ── */
    const FSTATUS = Object.entries(STATUS);
    /* one tab per kind of mismatch; 'all' keeps the free Outcome filter */
    const KINDS = [['all', 'All', ''], ['never', 'Never claimed', '&outcome=eq.unclaimed&billed_lines=eq.0'], ['cash', 'Possibly paid in cash', ''], ['short', 'Partly claimed', '&outcome=eq.unclaimed&billed_lines=gt.0'],
        ['wrong_item', 'Wrong item name', '&outcome=eq.wrong_item'], ['wrong_qty', 'Wrong quantity', '&outcome=eq.wrong_qty'], ['value_diff', 'Value differs', '&outcome=eq.value_diff'],
        ['overclaimed', 'Claimed more', '&outcome=eq.overclaimed'], ['date_split', 'Differs per date', '&outcome=eq.date_split']];
    let findingKind = 'all';
    const kindNav = () => `<nav class="pa-tabs" role="tablist">${KINDS.map(([k, l]) => `<button role="tab" data-kind="${k}" aria-selected="${findingKind === k}">${l}</button>`).join('')}</nav>`;
    const bindKinds = () => body().querySelectorAll('[data-kind]').forEach(b => b.onclick = () => { findingKind = b.dataset.kind; viewFindings().catch(fail); });

    /* ── never-claimed dispensings against the revenue module (pha_cash_check, SQL) ── */
    let cash = { rows: null, days: 2, tol: 15, min: 200 };
    const cashLabel = r => r.cash_dates ? (r.cash_dates === r.checked_dates ? 'Cash on every checked date' : 'Cash on some dates') : r.state_fund_dates ? 'State Fund revenue found' : r.other_cash_dates ? 'Cash receipt, different amount' : 'No revenue record';
    const EVID = { cash: 'Cash receipt matches', state_fund: 'State Fund revenue matches', cash_other_amount: 'Cash that day, different amount', none: 'No revenue record', before_revenue_data: 'Before revenue data (2026)', too_small: 'Too small to match' };
    async function cashCheck(onProgress) {
        const out = []; let size = 100;
        for (let after = '', seen = 0; ;) {
            let r;
            try { r = await rpc('pha_cash_check', { p_after: after, p_limit: size, p_days: cash.days, p_tol: cash.tol / 100, p_min: cash.min }); }
            catch (e) {                                              // statement timeout: the same batch again, half as big
                if (size <= 10 || !(e.response && e.response.data && e.response.data.code === '57014')) throw e;
                size = Math.floor(size / 2); continue;
            }
            out.push(...r.rows); seen += r.patients;
            if (onProgress) onProgress(seen);
            if (r.patients < size) return out;
            after = r.last;
        }
    }
    async function viewCash() {
        body().innerHTML = `${kindNav()}<div class="bg-amber-50 border border-amber-200 rounded-xl p-3 text-xs">Open, never-claimed findings checked against revenue entries and payslips of the same national ID. A match means a cash receipt of a similar amount near the dispensing date. It is a lead to investigate, not proof. Revenue data starts in 2026.</div>
          <div class="bg-white rounded-xl shadow p-3 flex flex-wrap gap-3 items-end text-sm">
            <label>Days before/after <input id="pcD" type="number" min="0" max="14" value="${cash.days}" class="border rounded p-1 w-16"></label>
            <label>Amount tolerance % <input id="pcT" type="number" min="0" max="100" value="${cash.tol}" class="border rounded p-1 w-16"></label>
            <label>Smallest dispensing value <input id="pcM" type="number" min="0" value="${cash.min}" class="border rounded p-1 w-24"></label>
            <label><input id="pcR" type="checkbox" checked> Received on 2+ dates only</label><label><input id="pcC" type="checkbox" checked> Cash matches only</label>
            <button id="pcGo" class="px-3 py-1.5 bg-indigo-600 text-white rounded-lg">Check revenue records</button></div>
          <div id="pcTbl"></div><div id="pcEv"></div><div id="pfDrill"></div>`;
        bindKinds();
        const v = id => body().querySelector('#' + id);
        const open1 = async r => {
            v('pfDrill').innerHTML = '';
            T().create(v('pcEv'), { id: 'cash_ev', size: 25, search: false, exportName: 'cash_evidence', data: r.evidence.map(e => ({ ...e, finding: EVID[e.verdict] || e.verdict })), sort: [{ k: 'date', dir: 'asc' }], cols: [
                { k: 'date', label: 'Dispensing date', ltr: true }, { k: 'value', label: 'This medication', type: 'money' }, { k: 'day_value', label: 'All unclaimed that day', type: 'money' }, { k: 'finding', label: 'Result' },
                { k: 'receipt_date', label: 'Receipt date', ltr: true }, { k: 'amount', label: 'Receipt amount', type: 'money' }, { k: 'source', label: 'Source' }, { k: 'service', label: 'Service' }, { k: 'other_cash', label: 'Other cash nearby', type: 'money' }] });
            const x = (await get(`pha_findings?select=${LIST_COLS}&national_id=eq.${enc(r.national_id)}&med_key=eq.${enc(r.med_key)}&active=eq.true`)).data[0];
            if (x) await drill(x);
        };
        const draw = () => {
            if (!cash.rows) return;
            const data = cash.rows.filter(r => (!v('pcR').checked || r.dates >= 2) && (!v('pcC').checked || r.cash_dates > 0)).map(r => ({ ...r, result: cashLabel(r) }));
            v('pcEv').innerHTML = ''; v('pfDrill').innerHTML = '';
            T().create(v('pcTbl'), { id: 'cash', size: 50, exportName: 'possibly_paid_in_cash', data, sort: [{ k: 'cash_value', dir: 'desc' }], onRow: guard(open1), cols: [
                { k: 'patient_name', label: 'Patient' }, { k: 'national_id', label: 'National ID', ltr: true }, { k: 'fin_category', label: 'Financial category', get: x => catName(x.fin_category) }, { k: 'med_key', label: 'Medication', ltr: true }, { k: 'result', label: 'Result' },
                { k: 'dates', label: 'Dispensing dates', type: 'num' }, { k: 'checked_dates', label: 'Checked', type: 'num' }, { k: 'cash_dates', label: 'Cash', type: 'num' }, { k: 'state_fund_dates', label: 'State Fund', type: 'num' }, { k: 'other_cash_dates', label: 'Other amount', type: 'num' },
                { k: 'unclaimed_value', label: 'Unclaimed', type: 'money', sum: true }, { k: 'cash_value', label: 'Unclaimed on cash dates', type: 'money', sum: true, cls: 'font-bold text-emerald-700' }] });
        };
        v('pcR').onchange = draw; v('pcC').onchange = draw;
        v('pcGo').onclick = guard(async () => {
            const b = v('pcGo'), num = (id, d) => v(id).value === '' ? d : Math.max(0, Number(v(id).value) || 0);
            cash = { rows: null, days: Math.round(num('pcD', 2)), tol: num('pcT', 15), min: num('pcM', 200) }; b.disabled = true;
            try { cash.rows = await cashCheck(n => { b.textContent = `Checking… ${n.toLocaleString('en-US')} patients`; }); draw(); }
            finally { b.disabled = false; b.textContent = 'Check revenue records'; }
        });
        draw();
    }

    async function viewFindings() {
        const pre = viewFindings.preset || {}; viewFindings.preset = null;
        if (pre.outcome != null || pre.med != null || pre.q != null) findingKind = KINDS.some(k => k[0] === pre.outcome) && pre.outcome !== 'all' ? pre.outcome : 'all';
        if (findingKind === 'cash') return viewCash();
        const fixed = KINDS.find(k => k[0] === findingKind)[2];
        const cats = await categories();
        body().innerHTML = `${kindNav()}<div class="bg-white rounded-xl shadow p-3 flex flex-wrap gap-3 items-end text-sm" id="pfBar">
            <label>Status ${sel('pfS', [['', 'All'], ...FSTATUS], pre.status != null ? pre.status : 'open')}</label>
            <label${fixed ? ' hidden' : ''}>Outcome ${sel('pfO', [['', 'All'], ...Object.entries(OUTCOME).map(([k, m]) => [k, m[0]])], pre.outcome || '')}</label>
            <label>Financial category ${sel('pfC', [['', 'All'], ...cats.map(c => [c, catName(c)])], pre.cat || '')}</label>
            <label>Pharmacy <input id="pfP" class="border rounded p-1 w-28" value="${esc(pre.pharmacy || '')}"></label>
            <label>Medication <input id="pfD" class="border rounded p-1 w-36" value="${esc(pre.med || '')}" dir="ltr"></label>
            <label>Confirmed unclaimed ≥ <input id="pfM" type="number" value="${pre.min || ''}" class="border rounded p-1 w-24"></label>
            <label>Dispensed ≥ <input id="pfMD" type="number" value="" class="border rounded p-1 w-24"></label>
            <label>Last dispensed from ${dateIn('pfF')}</label><label>to ${dateIn('pfT')}</label>
            <label><input id="pfZ" type="checkbox"> No billing at all</label><label><input id="pfR" type="checkbox"> Has doubtful unclaimed amount</label>
            <button id="pfGo" class="px-3 py-1.5 bg-indigo-600 text-white rounded-lg">Apply</button>
            <button id="pfXl" class="px-3 py-1.5 bg-emerald-600 text-white rounded-lg" title="Every open, confirmed unclaimed dispensing. The filters above do not apply.">Download unclaimed items (Excel)</button></div>
          <div id="pfTbl"></div><div id="pfDrill"></div>`;
        const v = id => body().querySelector('#' + id), filt = () => {
            let p = `pha_findings?select=${LIST_COLS}&active=eq.true` + fixed;
            if (Number(v('pfM').value)) p += '&unbilled_value=gte.' + Number(v('pfM').value); if (!fixed && v('pfO').value) p += '&outcome=eq.' + v('pfO').value;
            if (v('pfS').value) p += '&status=eq.' + v('pfS').value; if (v('pfC').value) p += '&fin_category=eq.' + enc(v('pfC').value);
            if (clean(v('pfP').value)) p += '&pharmacies=ilike.*' + enc(clean(v('pfP').value)) + '*'; if (clean(v('pfD').value)) p += '&med_key=ilike.*' + enc(clean(v('pfD').value)) + '*';
            if (Number(v('pfMD').value)) p += '&dispensed_value=gte.' + Number(v('pfMD').value); if (v('pfF').value) p += '&last_date=gte.' + v('pfF').value; if (v('pfT').value) p += '&first_date=lte.' + v('pfT').value;
            if (v('pfZ').checked) p += '&billed_lines=eq.0'; if (v('pfR').checked) p += '&review_value=gt.0'; return p;
        };
        const query = q => { const t = clean(q); return filt() + (t ? `&or=(patient_name.ilike.*${enc(t)}*,national_id.ilike.*${enc(t)}*,patient_code.ilike.*${enc(t)}*,med_key.ilike.*${enc(t)}*)` : ''); };
        bindKinds();
        let counted = { key: null, total: 0 };     // the exact count scans every matching row: ask once per filter, not on every page or sort
        const ctl = T().create(body().querySelector('#pfTbl'), { id: 'findings', size: 50, exportName: 'pharmacy_audit_findings', sort: [{ k: 'unbilled_value', dir: 'desc' }],
            onRow: x => drill(x), rowClass: x => x.status === 'open' ? '' : 'opacity-70',
            fetch: async ({ sort, q, page, size }) => {
                const base = query(q), known = counted.key === base, headers = range(page, size);
                if (known) delete headers.Prefer; else headers.Prefer = 'count=estimated';      // an exact count reads every matching row and can exceed the statement timeout
                try {
                    const url = base + '&' + order(sort, [{ k: 'unbilled_value', dir: 'desc' }]) + ',id.asc';
                    let r;
                    try { r = await get(url, headers); }
                    catch (e) {                                              // the count itself timed out: show the page without it
                        if (known || !(e.response && e.response.data && e.response.data.code === '57014')) throw e;
                        delete headers.Prefer; r = await get(url, headers);
                    }
                    if (!known) counted = { key: base, total: totalOf(r) || page * size + r.data.length + (r.data.length === size ? size : 0) };
                    else if (r.data.length === size) counted.total = Math.max(counted.total, (page + 1) * size + 1);      // an estimate may be low: keep the next page reachable
                    return { rows: r.data, total: counted.total };
                } catch (e) { if (e.response && e.response.status === 416) return { rows: [], total: 0 }; throw e; } },
            exportAll: ({ q }, onProgress) => pageById(query(q), onProgress),
            cols: [
                { k: 'patient_name', label: 'Patient', render: x => `<b>${esc(x.patient_name)}</b>` }, { k: 'national_id', label: 'National ID', ltr: true }, { k: 'fin_category', label: 'Financial category', get: x => catName(x.fin_category) }, { k: 'med_key', label: 'Medication', ltr: true },
                { k: 'outcome', label: 'Outcome', render: x => badge(OUTCOME, x.outcome), get: x => outName(x.outcome) },
                { k: 'pharmacies', label: 'Pharmacy', hidden: true }, { k: 'first_date', label: 'First dispensed', ltr: true }, { k: 'last_date', label: 'Last dispensed', ltr: true },
                { k: 'dispensed_lines', label: 'Dispensing lines', type: 'num', hidden: true }, { k: 'dispensed_qty', label: 'Dispensed qty', type: 'num' }, { k: 'billed_qty', label: 'Claimed qty', type: 'num' }, { k: 'qty_gap', label: 'Qty gap', type: 'num' }, { k: 'max_single_value', label: 'Largest dispensing', type: 'money', hidden: true },
                { k: 'dispensed_value', label: 'Dispensed', type: 'money', sum: true }, { k: 'billed_value', label: 'Billed', type: 'money', sum: true }, { k: 'billed_lines', label: 'Billed lines', type: 'num', hidden: true },
                { k: 'last_billed_date', label: 'Last bill', ltr: true, hidden: true },
                { k: 'value_gap', label: 'Value gap', type: 'money', sum: true },
                { k: 'unbilled_value', label: 'Confirmed unclaimed', type: 'money', sum: true, cls: 'font-bold text-rose-700' }, { k: 'review_value', label: 'Doubtful unclaimed', type: 'money', sum: true },
                { k: 'unbilled_events', label: 'Unclaimed entries', type: 'num' }, { k: 'cover', label: 'Coverage %', sortable: false, get: x => +x.dispensed_value ? Math.round(100 * (+x.billed_value) / (+x.dispensed_value)) : null, type: 'num', hidden: true },
                { k: 'status', label: 'Status', render: x => esc(STATUS[x.status] || x.status), get: x => STATUS[x.status] || x.status }, { k: 'note', label: 'Note', hidden: true, sortable: false }] });
        const reload = () => { counted.key = null; ctl.reload(); };
        v('pfGo').onclick = reload; v('pfXl').onclick = guard(async () => { v('pfXl').disabled = true; const b = v('pfXl'), label = b.textContent; try { await downloadUnclaimed(n => { b.textContent = `Preparing… ${n.toLocaleString('en-US')} findings`; }); } finally { b.disabled = false; b.textContent = label; } }); body().querySelectorAll('#pfBar select,#pfBar input[type=checkbox]').forEach(e => e.onchange = reload);
        if (pre.q) { const qi = body().querySelector('[data-q]'); if (qi) { qi.value = pre.q; qi.dispatchEvent(new global.Event('input')); } }
    }
    async function drill(x) {
        const box = body().querySelector('#pfDrill'); box.innerHTML = '<div class="p-3 text-sm">Loading…</div>';
        const det = ((await get('pha_findings?select=detail&id=eq.' + x.id)).data[0] || {}).detail || { disp: [], bills: [], notes: [] };
        const flag = e => e.confirmed ? 'UNCLAIMED' : e.wrong_item ? `Claimed as "${e.wrong_item.item}" on ${e.wrong_item.date} (${money(e.wrong_item.value)})`
            : e.unclaimed_qty > 0 ? (x.outcome === 'unclaimed' ? 'Doubtful: ' + e.doubts.join('; ') : 'Quantity not claimed') : x.outcome === 'value_diff' && Math.abs(e.value_diff) > 100 ? 'Value differs'
            : e.max_date_gap > 2 ? `Claimed ${e.max_date_gap} days apart` : '';
        const data = det.disp.map(e => ({ ...e, claim_dates: e.claim_dates.join(', '), receipts: e.receipts.join(', '), finding: flag(e) }));
        const why = { value_diff: 'Quantities agree but the total value differs by more than 100 EGP. The entries with a value difference are highlighted.', wrong_qty: 'The quantity claimed is wrong, but the total value agrees (within 100 EGP).',
            unclaimed: 'Quantity claimed is less than dispensed. Highlighted rows are the dispensings that were not claimed.', wrong_item: 'The missing quantity was claimed under another item name with a matching value.', overclaimed: 'More was claimed than dispensed.', date_split: 'The totals agree, but the pharmacy quantities on the dates differ from the equal parts claimed. See the entries claimed days apart.' }[x.outcome] || '';
        box.innerHTML = `<div class="bg-white rounded-xl shadow p-4 space-y-3 border-2 border-indigo-300"><div class="flex flex-wrap gap-4 items-baseline"><div class="font-bold">${esc(x.patient_name)} — <span dir="ltr">${esc(x.med_key)}</span></div>
            <div class="text-xs text-gray-600">Category: ${esc(catName(x.fin_category) || '—')} · National ID <span dir="ltr">${esc(x.national_id)}</span> · Pharmacy code <span dir="ltr">${esc(x.patient_code || '—')}</span></div></div>
          <div class="text-sm">${badge(OUTCOME, x.outcome)} ${esc(why)}</div>
          <div class="text-xs">Quantity: dispensed <b>${esc(x.dispensed_qty)}</b>, claimed <b>${esc(x.billed_qty)}</b> · Value: dispensed <b>${money(x.dispensed_value)}</b>, claimed <b>${money(x.billed_value)}</b></div>
          ${det.notes.length ? `<div class="text-xs bg-purple-50 border border-purple-200 rounded p-2" dir="ltr">${det.notes.map(esc).join('<br>')}</div>` : ''}
          <div><div class="font-semibold text-sm mb-1">Dispensing entries</div><div id="dvEv"></div></div><div><div class="font-semibold text-sm mb-1">Claimed lines for this medication (SF)</div><div id="dvBl"></div></div>
          <div class="flex flex-wrap gap-2 items-center text-sm"><select id="pdS" class="border rounded p-1">${FSTATUS.map(([k, l]) => `<option value="${k}" ${x.status === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
            <input id="pdN" value="${esc(x.note || '')}" placeholder="Note" class="border rounded p-1 flex-1"><button id="pdSave" class="px-3 py-1.5 bg-indigo-600 text-white rounded-lg">Save decision</button>
            <button id="pdClose" class="px-3 py-1.5 bg-gray-100 rounded-lg">Close</button></div></div>`;
        T().create(box.querySelector('#dvEv'), { id: 'dv_qty_ev', size: 100, sizes: [25, 100, 500], search: false, exportName: 'dispensings_' + x.med_key, data, sort: [{ k: 'date', dir: 'asc' }],
            rowClass: r => r.finding && !r.finding.startsWith('Claimed ') ? 'bg-rose-100' : '', cols: [
            { k: 'date', label: 'Dispensing date', ltr: true }, { k: 'finding', label: 'Finding' }, { k: 'qty', label: 'Dispensed qty', type: 'num', sum: true }, { k: 'claimed_qty', label: 'Claimed qty', type: 'num', sum: true }, { k: 'unclaimed_qty', label: 'Unclaimed qty', type: 'num', sum: true },
            { k: 'value', label: 'Dispensed value', type: 'money', sum: true }, { k: 'claimed_value', label: 'Claimed value', type: 'money', sum: true }, { k: 'value_diff', label: 'Difference', type: 'money', sum: true }, { k: 'claim_dates', label: 'Claim date(s)', ltr: true },
            { k: 'receipts', label: 'Receipt(s)', ltr: true, hidden: true }, { k: 'pharmacy', label: 'Pharmacy' }, { k: 'item', label: 'Item', ltr: true, hidden: true }] });
        T().create(box.querySelector('#dvBl'), { id: 'dv_qty_bl', size: 25, sizes: [10, 25, 100], search: false, exportName: 'billed_' + x.med_key, data: det.bills, sort: [{ k: 'date', dir: 'asc' }], cols: [
            { k: 'date', label: 'Date', ltr: true }, { k: 'receipt', label: 'Receipt', ltr: true }, { k: 'item', label: 'Item', ltr: true }, { k: 'qty', label: 'Quantity', type: 'num', sum: true }, { k: 'value', label: 'Value', type: 'money', sum: true }, { k: 'unused_qty', label: 'Not used by a dispensing', type: 'num' }] });
        box.querySelector('#pdClose').onclick = () => { box.innerHTML = ''; };
        box.querySelector('#pdSave').onclick = guard(async () => { await rpc('pha_review', { p_id: x.id, p_status: box.querySelector('#pdS').value, p_note: box.querySelector('#pdN').value }); x.status = box.querySelector('#pdS').value; x.note = box.querySelector('#pdN').value; box.innerHTML = '<div class="p-2 text-sm text-emerald-700">✔ Decision saved</div>'; });
        box.scrollIntoView && box.scrollIntoView({ behavior: 'smooth' });
    }

    /* ── patients (every dispensed patient, tested or not) ── */
    async function viewPatients() {
        const pre = viewPatients.preset || {}; viewPatients.preset = null;
        const cats = await categories();
        body().innerHTML = `<div class="bg-white rounded-xl shadow p-3 flex flex-wrap gap-3 items-end text-sm" id="ppBar">
            <label>Scope ${sel('ppS', [['', 'All'], ['audited', 'Audited'], ['out_of_scope', 'Out of scope'], ['passport', SCOPE.passport[0]], ['unidentified', 'Unidentified']], pre.scope || '')}</label>
            <label>Financial category ${sel('ppC', [['', 'All'], ...cats.map(c => [c, catName(c)])], pre.cat || '')}</label>
            <label>Dispensed ≥ <input id="ppM" type="number" class="border rounded p-1 w-24"></label><label>Unbilled ≥ <input id="ppU" type="number" class="border rounded p-1 w-24"></label>
            <label><input id="ppF" type="checkbox"> With findings only</label><button id="ppGo" class="px-3 py-1.5 bg-indigo-600 text-white rounded-lg">Apply</button></div><div id="ppTbl"></div><div id="ppDrill"></div>`;
        const v = id => body().querySelector('#' + id);
        const ctl = T().create(body().querySelector('#ppTbl'), { id: 'patients', size: 50, exportName: 'pharmacy_audit_patients', sort: [{ k: 'dispensed_value', dir: 'desc' }], onRow: x => patientDrill(x),
            fetch: async ({ sort, q, page, size }) => {
                let p = 'pha_patients?select=*'; const sc = v('ppS').value; if (sc === 'passport') p += '&id_type=eq.passport'; else if (sc) p += '&scope=eq.' + sc + (sc === 'unidentified' ? '&id_type=is.null' : ''); if (v('ppC').value) p += '&fin_category=eq.' + enc(v('ppC').value);
                if (Number(v('ppM').value)) p += '&dispensed_value=gte.' + Number(v('ppM').value); if (Number(v('ppU').value)) p += '&unbilled_value=gte.' + Number(v('ppU').value); if (v('ppF').checked) p += '&findings=gt.0';
                const t = clean(q); if (t) p += `&or=(patient_name.ilike.*${enc(t)}*,national_id.ilike.*${enc(t)}*,patient_code.ilike.*${enc(t)}*)`;
                p += '&' + order(sort, [{ k: 'dispensed_value', dir: 'desc' }]) + ',pat_key.asc';
                try { const r = await get(p, range(page, size)); return { rows: r.data, total: totalOf(r) }; } catch (e) { if (e.response && e.response.status === 416) return { rows: [], total: 0 }; throw e; } },
            cols: [{ k: 'patient_name', label: 'Patient', render: x => `<b>${esc(x.patient_name)}</b><div class="text-gray-500" dir="ltr">${esc(x.national_id || '')}</div>` }, { k: 'patient_code', label: 'Pharmacy code', ltr: true },
                { k: 'fin_category', label: 'Financial category', get: x => catName(x.fin_category) }, { k: 'scope', label: 'Scope', render: x => badge(SCOPE, x.id_type || x.scope), get: x => (SCOPE[x.id_type || x.scope] || [x.scope])[0] }, { k: 'lines', label: 'Lines', type: 'num', sum: true }, { k: 'items', label: 'Medications', type: 'num' },
                { k: 'dispensed_value', label: 'Dispensed', type: 'money', sum: true }, { k: 'billed_value', label: 'Billed (same medications)', type: 'money', sum: true }, { k: 'unbilled_value', label: 'Confirmed unclaimed', type: 'money', sum: true, cls: 'text-rose-700 font-bold' },
                { k: 'review_value', label: 'Doubtful unclaimed', type: 'money', sum: true, hidden: true }, { k: 'findings', label: 'Findings', type: 'num', sum: true }, { k: 'first_date', label: 'First dispensed', ltr: true, hidden: true }, { k: 'last_date', label: 'Last dispensed', ltr: true }, { k: 'pharmacies', label: 'Pharmacies', hidden: true }] });
        v('ppGo').onclick = () => ctl.reload(); body().querySelectorAll('#ppBar select,#ppBar input[type=checkbox]').forEach(e => e.onchange = () => ctl.reload());
    }
    async function patientDrill(x) {
        const box = body().querySelector('#ppDrill'); box.innerHTML = '<div class="p-3 text-sm">Loading…</div>';
        const conds = [x.patient_code ? `patient_code.eq.${enc(clean(x.patient_code))}` : '', x.national_id ? `national_id.eq.${enc(x.national_id)}` : ''].filter(Boolean).join(',');
        const [dl, fi] = await Promise.all([conds ? get(`pha_dispensings?select=disp_date,pharmacy,item,unique_name,quantity,price,total,src&or=(${conds})&order=disp_date.desc&limit=5000`) : { data: [] }, x.national_id ? get(`pha_findings?select=*&national_id=eq.${enc(x.national_id)}&active=eq.true&order=unbilled_value.desc`) : { data: [] }]);
        box.innerHTML = `<div class="bg-white rounded-xl shadow p-4 space-y-3 border-2 border-indigo-300"><div class="font-bold">${esc(x.patient_name)} <span class="text-xs text-gray-500" dir="ltr">${esc(x.national_id || '')}</span> ${badge(SCOPE, x.id_type || x.scope)}</div>
          ${x.scope === 'out_of_scope' ? `<div class="text-xs bg-amber-50 border border-amber-300 rounded p-2">This national ID has no saved State Fund receipt, so the patient is not treated as State Fund and is not audited. If a receipt appears after a sync, the next match audits them.</div>` : ''}
          <div id="pdWhy" class="text-xs bg-white border rounded p-2">Checking why…</div>
          ${fi.data.length ? '<div class="font-semibold text-sm">Findings</div><div id="pdF"></div>' : ''}<div class="font-semibold text-sm">All dispensing lines (${dl.data.length})</div><div id="pdL"></div><button id="ppClose" class="px-3 py-1.5 bg-gray-100 rounded-lg text-sm">Close</button></div>`;
        if (fi.data.length) T().create(box.querySelector('#pdF'), { id: 'pd_f', size: 25, search: false, export: false, data: fi.data, sort: [{ k: 'unbilled_value', dir: 'desc' }], onRow: r => { viewFindings.preset = { med: r.med_key, status: '', min: 0, q: r.patient_name }; show('findings'); }, cols: [
            { k: 'med_key', label: 'Medication', ltr: true }, { k: 'outcome', label: 'Outcome', get: r => outName(r.outcome) }, { k: 'dispensed_value', label: 'Dispensed', type: 'money' }, { k: 'billed_value', label: 'Billed', type: 'money' }, { k: 'unbilled_value', label: 'Confirmed unclaimed', type: 'money' }, { k: 'status', label: 'Status', render: r => esc(STATUS[r.status] || r.status) }] });
        T().create(box.querySelector('#pdL'), { id: 'pd_l', size: 50, exportName: 'patient_dispensings', data: dl.data, sort: [{ k: 'disp_date', dir: 'desc' }], cols: [
            { k: 'disp_date', label: 'Date', ltr: true }, { k: 'pharmacy', label: 'Pharmacy' }, { k: 'item', label: 'Item (as dispensed)', ltr: true }, { k: 'unique_name', label: 'Unified name', ltr: true }, { k: 'quantity', label: 'Quantity', type: 'num' }, { k: 'price', label: 'Price', type: 'money' }, { k: 'total', label: 'Value', type: 'money', sum: true }, { k: 'src', label: 'Source' }] });
        rpc('pha_explain_patient', { p_nid: x.national_id || '', p_code: x.patient_code || '' }).then(w => { box.querySelector('#pdWhy').innerHTML = [['National ID on dispensing lines', w.row_nids], ['ID from code mapping', w.map_nids], ['ID from patient records (BConnect)', w.patient_nids], ['Active SF receipts for these IDs', w.receipts]].map(([l, v]) => `<div>${l}: <b dir="ltr">${esc(v || v === 0 ? v : '—')}</b></div>`).join(''); })
            .catch(() => { const el = box.querySelector('#pdWhy'); if (el) el.textContent = 'Could not check (was the SQL file run?)'; });
        box.querySelector('#ppClose').onclick = () => { box.innerHTML = ''; }; box.scrollIntoView && box.scrollIntoView({ behavior: 'smooth' });
    }

    /* ── medications ── */
    async function viewItems() {
        body().innerHTML = '<div class="bg-white rounded-xl shadow p-3 flex flex-wrap gap-3 items-end text-sm"><label>Unbilled ≥ <input id="piU" type="number" class="border rounded p-1 w-24"></label><label><input id="piF" type="checkbox"> With findings only</label><button id="piGo" class="px-3 py-1.5 bg-indigo-600 text-white rounded-lg">Apply</button><span class="text-xs text-gray-500">Click a row to see this medication’s findings</span></div><div id="piTbl"></div>';
        const v = id => body().querySelector('#' + id);
        const ctl = T().create(v('piTbl'), { id: 'items', size: 50, exportName: 'pharmacy_audit_items', sort: [{ k: 'unbilled_value', dir: 'desc' }], onRow: x => { viewFindings.preset = { med: x.med_key, status: '', min: 0 }; show('findings'); },
            fetch: async ({ sort, q, page, size }) => {
                let p = 'pha_item_summary?select=*'; if (Number(v('piU').value)) p += '&unbilled_value=gte.' + Number(v('piU').value); if (v('piF').checked) p += '&findings=gt.0';
                const t = clean(q); if (t) p += `&or=(med_key.ilike.*${enc(t)}*,example.ilike.*${enc(t)}*)`; p += '&' + order(sort, [{ k: 'unbilled_value', dir: 'desc' }]) + ',med_key.asc';
                try { const r = await get(p, range(page, size)); return { rows: r.data, total: totalOf(r) }; } catch (e) { if (e.response && e.response.status === 416) return { rows: [], total: 0 }; throw e; } },
            cols: [{ k: 'med_key', label: 'Medication (key)', ltr: true }, { k: 'example', label: 'Unified name example', ltr: true }, { k: 'patients', label: 'Patients', type: 'num' }, { k: 'lines', label: 'Dispensing lines', type: 'num', sum: true },
                { k: 'dispensed_value', label: 'Dispensed', type: 'money', sum: true }, { k: 'billed_value', label: 'Billed', type: 'money', sum: true }, { k: 'billed_lines', label: 'Billed lines', type: 'num', hidden: true },
                { k: 'unbilled_value', label: 'Confirmed unclaimed', type: 'money', sum: true, cls: 'font-bold text-rose-700' }, { k: 'review_value', label: 'Doubtful unclaimed', type: 'money', sum: true }, { k: 'findings', label: 'Findings', type: 'num', sum: true }] });
        v('piGo').onclick = () => ctl.reload();
    }

    /* ── months / pharmacies (grouping chosen by the user) ── */
    async function viewMonths() {
        const rows = (await get('pha_month_summary?select=*&limit=10000')).data.map(r => ({ ...r, lines: +r.lines, value: +r.value, unbilled: +r.unbilled, review: +r.review }));
        const G = { month: 'Month', pharmacy: 'Pharmacy', status: 'Status' }, cur = viewMonths.g || ['month', 'pharmacy'], stOnly = viewMonths.st || '';
        body().innerHTML = `<div class="bg-white rounded-xl shadow p-3 flex flex-wrap gap-4 items-center text-sm"><b>Group by:</b>${Object.entries(G).map(([k, l]) => `<label><input type="checkbox" data-g="${k}" ${cur.includes(k) ? 'checked' : ''}> ${l}</label>`).join('')}
            <label>Status ${sel('pmS', [['', 'All'], ...Object.entries(SCOPE).map(([k, m]) => [k, m[0]])], stOnly)}</label></div><div id="pmTbl"></div>`;
        const draw = () => {
            const gs = [...body().querySelectorAll('[data-g]')].filter(c => c.checked).map(c => c.dataset.g), st = body().querySelector('#pmS').value; viewMonths.g = gs; viewMonths.st = st;
            const agg = new Map(); for (const r of rows) { if (st && r.status !== st) continue; const key = gs.map(k => r[k]).join('|'), o = agg.get(key) || { ...Object.fromEntries(gs.map(k => [k, r[k]])), lines: 0, value: 0, unbilled: 0, review: 0 }; o.lines += r.lines; o.value += r.value; o.unbilled += r.unbilled; o.review += r.review; agg.set(key, o); }
            const data = [...agg.values()].map(o => ({ ...o, value: +o.value.toFixed(2), unbilled: +o.unbilled.toFixed(2), review: +o.review.toFixed(2) }));
            T().create(body().querySelector('#pmTbl'), { id: 'months_' + gs.join('_'), size: 100, exportName: 'pharmacy_audit_months', data, sort: gs.includes('month') ? [{ k: 'month', dir: 'desc' }] : [{ k: 'value', dir: 'desc' }], cols: [
                ...gs.map(k => ({ k, label: G[k], ltr: k === 'month', render: k === 'status' ? r => badge(SCOPE, r.status) : undefined, get: k === 'status' ? r => (SCOPE[r.status] || [r.status])[0] : undefined })),
                { k: 'lines', label: 'Lines', type: 'num', sum: true }, { k: 'value', label: 'Dispensed value', type: 'money', sum: true }, { k: 'unbilled', label: 'Unbilled (audited)', type: 'money', sum: true, cls: 'text-rose-700' }, { k: 'review', label: 'Doubtful unclaimed', type: 'money', sum: true }] });
        };
        body().querySelectorAll('[data-g],#pmS').forEach(e => e.onchange = draw); draw();
    }

    /* ── mapping of billed items to dispensed medications (server-side list: no more timeout) ── */
    async function viewMap() {
        const keys = (await pageAll('pha_med_keys?select=med_key&order=value.desc,med_key.asc')).map(k => k.med_key), cat = await catalog(), names = [...new Set([...cat.values()].map(c => c.unique_name))].sort(), F = viewMap.f = viewMap.f || 'unmapped';
        body().innerHTML = `<div class="bg-white rounded-xl shadow p-3 space-y-2 text-sm"><p class="text-xs text-gray-600">Billed drug items and the matching dispensing names. Choose or type the medication, or <b>-</b> if it is not a pharmacy drug. A suggestion is saved only when you click.
            Sorting here uses one column (server side).</p><div class="flex flex-wrap gap-3 items-end"><label>View ${sel('pmF', [['unmapped', 'Unmapped'], ['auto', 'Mapped automatically'], ['manual', 'Mapped manually'], ['not_drug', 'Not a drug (-)'], ['all', 'All']], F)}</label>
            <button id="pmAcc" class="px-3 py-1.5 bg-emerald-600 text-white rounded-lg">Accept strong suggestions (≥ 90%) on this page</button><span id="pmMsg" class="text-xs"></span></div>
            <datalist id="paKeys">${[...names, ...keys].map(k => `<option value="${esc(k)}">`).join('')}</datalist>
            <div class="border-t pt-2 space-y-1"><div class="font-semibold">Upload a mapping file</div><div class="text-xs text-gray-600">Upload the pharmacy item file (Item + Unique Name) first, then the State Fund item file (Original Name + Matched Modified Name).</div>
            <input id="pmFile" type="file" accept=".xlsx,.xls,.csv"><label class="text-xs"><input id="pmRep" type="checkbox"> Replace existing manual mappings</label><div id="pmOut" class="text-xs"></div></div></div><div id="pmTbl"></div>`;
        const sug = {}; let last = [];
        const ctl = T().create(body().querySelector('#pmTbl'), { id: 'map', size: 50, exportName: 'pharmacy_audit_item_map', sort: [{ k: 'value', dir: 'desc' }],
            fetch: async ({ sort, q, page, size }) => { const s = sort[0] || { k: 'value', dir: 'desc' }; const r = await rpc('pha_map_list', { p_q: clean(q), p_filter: body().querySelector('#pmF').value, p_sort: s.k, p_dir: s.dir, p_limit: size, p_offset: page * size }); last = r.rows; return { rows: r.rows, total: r.total, note: sort.length > 1 ? 'Sorted by the first column only' : '' }; },
            afterRender: (tb, rows) => {
                rows.forEach((r, i) => { const s = sug[r.item_name] = r.med_key ? null : suggestKey(r.item_name, keys); const cell = tb.querySelector(`tr[data-i="${i}"] [data-act]`); if (!cell) return;
                    cell.innerHTML = `<input list="paKeys" data-in class="border rounded p-1 w-56" dir="ltr" value="${esc(r.med_key && r.med_key !== '-' ? r.med_key : '')}">` + (s ? ` <button data-sug="${esc(s.key)}" class="px-2 py-0.5 rounded bg-amber-100 text-amber-900" title="Confidence ${Math.round(s.score * 100)}%">Suggestion: <span dir="ltr">${esc(s.key)}</span> (${Math.round(s.score * 100)}%)</button>` : '') +
                        ` <button data-save class="px-2 py-1 bg-indigo-600 text-white rounded">Save</button> <button data-nd class="px-2 py-1 bg-gray-200 rounded" title="Not a drug">-</button>`;
                    const inp = cell.querySelector('[data-in]'), done = txt => { const tr = cell.closest('tr'); tr.classList.add('bg-emerald-50'); cell.innerHTML = `<span class="text-emerald-700">✔ ${esc(txt)}</span>`; };
                    const save = guard(async v => { if (!v) return; const k = v === '-' ? '-' : medKey(v); if (!k) { body().querySelector('#pmMsg').textContent = 'Invalid name'; return; } await rpc('pha_map_item', { p_item: r.item_name, p_med_key: k }); done(k); });
                    cell.querySelector('[data-save]').onclick = () => save(inp.value.trim()); cell.querySelector('[data-nd]').onclick = () => save('-'); const sb = cell.querySelector('[data-sug]'); if (sb) sb.onclick = () => { inp.value = sb.dataset.sug; }; });
            },
            cols: [{ k: 'item_name', label: 'Billed item', ltr: true }, { k: 'lines', label: 'Lines', type: 'num', sum: true }, { k: 'value', label: 'Value', type: 'money', sum: true }, { k: 'last_date', label: 'Last bill', ltr: true },
                { k: 'med_key', label: 'Current medication', ltr: true }, { k: 'source', label: 'Status', render: r => badge(SRC, r.source), get: r => (SRC[r.source] || [r.source])[0] }, { k: 'act', label: 'Matching medication', sortable: false, noSearch: true, noExport: true, render: () => '<span data-act></span>' }] });
        body().querySelector('#pmFile').onchange = async e => {
            const file = e.target.files[0], out = body().querySelector('#pmOut'); if (!file) return;
            try {
                out.textContent = 'Reading ' + file.name + ' …';
                const wb = global.XLSX.read(await file.arrayBuffer(), { type: 'array' }), m = readMapping(global.XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: null }));
                if (m.error) { out.textContent = '✘ ' + m.error; return; }
                if (m.kind === 'catalog') {
                    let saved = 0, applied = 0;
                    for (let i = 0; i < m.rows.length; i += 500) { const r = await rpc('pha_catalog_save', { p_rows: m.rows.slice(i, i + 500) }); saved += r.saved; applied = r.applied; while (applied === 20000) applied = await rpc('pha_apply_catalog', { p_limit: 20000 }); out.textContent = `${saved} / ${m.rows.length}`; }
                    await rpc('pha_request_run', { p_trigger: 'item catalogue' }); out.textContent = `✔ Saved ${saved} pharmacy items with unified names`;
                } else {
                    const billed = []; for (;;) { const r = await rpc('pha_map_list', { p_q: '', p_filter: 'all', p_sort: 'value', p_dir: 'desc', p_limit: 500, p_offset: billed.length }); billed.push(...r.rows); if (!r.rows.length || billed.length >= r.total) break; }
                    const known = new Set([...keys, ...names.map(medKey)].filter(Boolean)), plan = planSfMap(m.rows, billed, known, body().querySelector('#pmRep').checked); let n = 0;
                    for (let i = 0; i < plan.rows.length; i += 500) n += await rpc('pha_map_bulk', { p_rows: plan.rows.slice(i, i + 500) });
                    out.textContent = `✔ Saved ${n} mappings · unified name not found in dispensing (not saved) ${plan.unknown.length} · different manual mappings kept ${plan.kept.length}`;
                    if (plan.unknown.length && global.XLSX.writeFile) { const nb = global.XLSX.utils.book_new(); global.XLSX.utils.book_append_sheet(nb, global.XLSX.utils.aoa_to_sheet([['Original Name', 'Matched Modified Name'], ...plan.unknown.map(x => [x.item, x.unique_name])]), 'unknown'); global.XLSX.writeFile(nb, 'sf_mapping_unrecognized.xlsx'); }
                    ctl.reload();
                }
            } catch (x) { out.textContent = '✘ ' + ((x.response && x.response.data && x.response.data.message) || x.message); }
            e.target.value = '';
        };
        body().querySelector('#pmF').onchange = e => { viewMap.f = e.target.value; ctl.reload(); };
        body().querySelector('#pmAcc').onclick = guard(async () => {
            const rows = last.filter(r => !r.med_key && sug[r.item_name] && sug[r.item_name].score >= 0.9).map(r => ({ item: r.item_name, med_key: sug[r.item_name].key })), m = body().querySelector('#pmMsg');
            if (!rows.length) { m.textContent = 'No strong suggestions on this page'; return; } const n = await rpc('pha_map_bulk', { p_rows: rows }); m.innerHTML = `<span class="text-emerald-700">✔ Saved ${n} mappings saved; new match requested</span>`; ctl.reload(); });
    }

    /* ───── ICU / BMT: admissions are held out of pharmacy findings; ICU under-billing older than 3 months is the outcome ───── */
    const TOL = 100, ICU_FROM = '2026-07-01';
    const ICU_STATE = { under: 'Under-billed ICU (outcome)', verify: 'Over 3 months: verify (no bill / not checked)', admitted: 'Still admitted', within: 'Within 3 months', ok: 'Billed', waived: 'Waived' };
    function addMonths(iso, n) {
        const [y, m, d] = iso.split('-').map(Number), last = new Date(Date.UTC(y, m + n, 0)).getUTCDate();
        return new Date(Date.UTC(y, m - 1 + n, Math.min(d, last))).toISOString().slice(0, 10);
    }
    /* t = icu_stay_tracking row, rec = icu_recovery_cases_v row. Under-billed = bill - billed on ICU decrees - recovered on other decrees. */
    function icuStay(s, t, rec, today) {
        const out = { ...s, bill: null, billed: null, recovered: null, under: 0, note: '' };
        if (t) { out.bill = t.bill_total == null ? null : Number(t.bill_total); out.billed = Number(t.billed_value) || 0; }
        out.recovered = rec ? Number(rec.recovered) || 0 : 0;
        if (!s.check_out) return { ...out, state: 'admitted' };
        if (s.unit !== 'icu') return null;
        if (t && t.manual_status === 'waived') return { ...out, state: 'waived' };
        if (today <= addMonths(s.check_out, 3)) return { ...out, state: 'within' };
        if (t && (t.manual_status === 'closed' || t.status === 'closed')) return { ...out, state: 'ok' };
        if (!out.bill) return { ...out, state: 'verify', note: t ? 'no ICU bill' : 'not tracked by the ICU audit yet' };
        const under = Math.round((out.bill - out.billed - out.recovered) * 100) / 100;
        const note = t.last_check_ok === false || (rec && ['verification_error', 'incomplete_read'].includes(rec.recovery_status)) ? 'last SMC check incomplete' : '';
        return under > TOL ? { ...out, state: 'under', under, note } : { ...out, state: 'ok' };
    }
    async function viewIcu() {
        body().innerHTML = 'Loading…';
        const deps = await pageAll('departments?select=id,name_ar&order=id');
        const unit = new Map(deps.map(d => [d.id, { 'العناية المركزة': 'icu', 'زرع النخاع': 'bmt' }[String(d.name_ar || '').trim()]]).filter(x => x[1]));
        const [adm, track, rec] = await Promise.all([
            pageAll(`patient_admissions?select=id,department_id,check_in_date,check_out_date,financial_category_id,patients(name,national_id)&department_id=in.(${[...unit.keys()]})&or=(check_out_date.is.null,check_out_date.gte.${ICU_FROM})&order=id`),
            pageAll('icu_stay_tracking?select=*&order=admission_id'), pageAll('icu_recovery_cases_v?select=*&order=admission_id')]);
        const T = new Map(track.map(r => [r.admission_id, r])), C = new Map(rec.map(r => [Number(r.admission_id), r]));
        const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date());
        const rows = adm.filter(a => a.financial_category_id == null || Number(a.financial_category_id) === 4).map(a => icuStay({
            unit: unit.get(a.department_id), name: (a.patients || {}).name || '', nid: (a.patients || {}).national_id || '',
            check_in: String(a.check_in_date || '').slice(0, 10), check_out: String(a.check_out_date || '').slice(0, 10) }, T.get(a.id), C.get(Number(a.id)), today)).filter(Boolean)
            .sort((a, b) => b.under - a.under || a.check_in.localeCompare(b.check_in));
        const total = rows.reduce((s, r) => s + r.under, 0);
        body().innerHTML = `<div class="bg-white rounded-xl shadow p-3 text-sm space-y-3">
          <p><b>Under-billed from ICU patients (over 3 months since discharge): ${money(total)} EGP</b>. This is the whole ICU bill shortfall, kept separate from the pharmacy unclaimed total.</p>
          <label>Show <select id="piS" class="border rounded p-1"><option value="">All</option>${Object.entries(ICU_STATE).map(([k, l]) => `<option value="${k}"${k === 'under' ? ' selected' : ''}>${l} (${rows.filter(r => r.state === k).length})</option>`).join('')}</select></label>
          <button id="piX" class="border rounded px-3 py-1">Download Excel</button><div id="piT" class="overflow-x-auto"></div></div>`;
        const q = s => body().querySelector(s), shown = () => rows.filter(r => !q('#piS').value || r.state === q('#piS').value);
        const cells = r => ({ Patient: r.name, 'National ID': r.nid, Unit: r.unit.toUpperCase(), Admitted: r.check_in, Discharged: r.check_out || '—', Status: ICU_STATE[r.state],
            'ICU bill': r.bill, 'Billed on ICU decrees': r.billed, 'Recovered on other decrees': r.recovered, 'Under-billed': r.under, Note: r.note });
        const draw = () => {
            const list = shown().map(cells);
            q('#piT').innerHTML = list.length ? `<table class="w-full text-xs"><thead><tr>${Object.keys(list[0]).map(k => `<th class="p-1 text-left">${k}</th>`).join('')}</tr></thead><tbody>${list.map(r =>
                `<tr class="border-t">${Object.values(r).map(v => `<td class="p-1">${esc(typeof v === 'number' ? money(v) : v == null ? '—' : v)}</td>`).join('')}</tr>`).join('')}</tbody></table>` : 'No stays.';
        };
        q('#piS').onchange = draw; q('#piX').onclick = () => downloadRows(shown().map(cells), 'icu_bmt_followup.xlsx'); draw();
    }

    function open() {
        const d = global.document; sec = d.getElementById(SECTION_ID);
        if (!sec) { sec = d.createElement('div'); sec.id = SECTION_ID; sec.className = 'section hidden'; (d.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen') || d.querySelector('main') || d.body).appendChild(sec); }
        const AC = global.AccessControl; if (!AC) { sec.textContent = 'Could not verify permissions.'; return; }      // fail closed
        if (!AC.guard(SECTION_ID, MODULE_ID, TITLE)) return;
        if (!d.getElementById('paCss')) { const st = d.createElement('style'); st.id = 'paCss'; st.textContent = CSS; d.head.appendChild(st);
            d.addEventListener('keydown', e => { if (e.key === 'Escape') sec.querySelectorAll('#pfDrill,#ppDrill').forEach(x => { x.innerHTML = ''; }); }); }
        sec.classList.remove('hidden'); show(tab);
    }
    global.PharmacyAudit = { icuStay, addMonths, unclaimedRows, parseRows, isoDate, suggestKey, medKey, readMapping, planSfMap, numberRows, checkRows };
    global.loadPharmacyAudit = open; global.pharmacyAuditReady = true;
})(typeof window !== 'undefined' ? window : globalThis);
