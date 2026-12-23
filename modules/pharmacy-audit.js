/** pharmacy-audit.js — pharmacy dispensings vs State Fund receipts. Import the dispensing data here; the engine (GitHub workflow ph-audit.yml) matches it
 *  to the saved receipts after every sync and whenever something is imported, mapped or mapped. Nothing is matched in the browser.
 *  Screens: status · coverage (State Fund patients = those with receipts) · findings · patients · medications · months/pharmacies · item mapping · raw import. Tables come from pa-table.js. */
(function (global) {
    'use strict';
    const BASE = 'https://mafonoitqwwztotgigjg.supabase.co/rest/v1/', SECTION_ID = 'pharmacyAuditSection', MODULE_ID = 'pharmacyaudit', TITLE = 'تدقيق الصيدلية';
    const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const money = v => v == null ? '—' : Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const when = ts => ts ? new Date(ts).toLocaleString('en-GB', { timeZone: 'Africa/Cairo' }) : '—';
    const H = () => (global.getHeaders ? global.getHeaders() : {});
    const rpc = async (fn, body) => (await global.axios.post(BASE + 'rpc/' + fn, body || {}, { headers: H() })).data;
    const get = async (path, extra) => (await global.axios.get(BASE + path, { headers: { ...H(), ...(extra || {}) } }));
    const STATUS = { open: 'مفتوح', justified: 'مبرَّر', false_finding: 'نتيجة خاطئة', billed_later: 'فُوتر لاحقاً', recovered: 'تم التحصيل' };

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
        if (missing.length) return { error: 'أعمدة ناقصة في الملف: ' + missing.join('، ') };
        const seen = new Map(), rows = []; let bad = 0;
        for (const r of aoa.slice(1)) {
            if (!r || r.every(c => c == null || c === '')) continue;
            const o = {}; for (const k in idx) o[k] = idx[k] < 0 ? null : r[idx[k]];
            const date = isoDate(o.disp_date), qty = num(o.quantity); if (!date || qty == null || !text(o.item)) { bad++; continue; }
            let nid = text(o.national_id); if (!/^\d{14}$/.test(nid)) nid = '';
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
    const SCOPE = { audited: ['مُدقَّق مقابل إيصالات SF', 'bg-emerald-100 text-emerald-800'], out_of_scope: ['خارج النطاق (بلا إيصالات SF)', 'bg-amber-100 text-amber-800'], unidentified: ['غير معرّف الهوية', 'bg-gray-200 text-gray-700'],
        no_key: ['صنف بلا اسم موحّد', 'bg-gray-200 text-gray-700'], unpriced: ['بلا سعر', 'bg-gray-200 text-gray-700'] };
    const badge = (map, k) => { const m = map[k]; return m ? `<span class="px-2 py-0.5 rounded ${m[1]}">${m[0]}</span>` : esc(k); };
    const SRC = { none: ['غير مربوط', 'bg-rose-100 text-rose-800'], auto: ['تلقائي', 'bg-sky-100 text-sky-800'], manual: ['يدوي', 'bg-indigo-100 text-indigo-800'] };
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
        if (!kind) return { error: 'المطلوب عمودا Original Name + Matched Modified Name أو Item + Unique Name' };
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
#S #pfDrill:not(:empty),#S #ppDrill:not(:empty){position:fixed;top:0;bottom:0;left:0;width:min(920px,96vw);overflow:auto;z-index:60;background:#f8fafc;padding:12px;box-shadow:0 0 0 100vmax rgba(15,23,42,.45)}`.replace(/#S/g, '#' + SECTION_ID);

    /* ───── screen ───── */
    let sec, tab = 'status', openId = null;
    const TABS = [['status', 'الحالة والاستيراد'], ['coverage', 'التغطية (مرضى SF)'], ['findings', 'النتائج'], ['patients', 'المرضى'], ['items', 'الأدوية'], ['months', 'الأشهر والصيدليات'], ['map', 'ربط الأصناف'], ['raw', 'استيراد التصاميم الخام']];
    const shell = () => `<div dir="rtl" class="space-y-4"><h2 class="text-2xl font-bold">${TITLE}</h2>
      <nav class="pa-tabs" role="tablist">${TABS.map(([k, l]) => `<button role="tab" data-tab="${k}" aria-selected="${tab === k}">${l}</button>`).join('')}</nav>
      <div id="paBody" class="space-y-4"></div></div>`;
    const body = () => sec.querySelector('#paBody'), fail = e => { body().innerHTML = `<div class="bg-rose-50 border border-rose-300 rounded-xl p-4 text-sm">${esc((e.response && e.response.data && (e.response.data.message || e.response.data.hint)) || e.message)}</div>`; };
    function show(t) {
        tab = t; sec.innerHTML = shell(); sec.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => { openId = null; show(b.dataset.tab); });
        if (!global.PaTable) { body().innerHTML = '<div class="bg-amber-50 border border-amber-300 rounded-xl p-4 text-sm">تعذّر تحميل مكوّن الجداول (pa-table.js) — حدّث الصفحة.</div>'; return; }
        ({ status: viewStatus, coverage: viewCoverage, findings: viewFindings, patients: viewPatients, items: viewItems, months: viewMonths, map: viewMap, raw: viewRaw })[t]().catch(fail);
    }
    const guard = fn => async e => { try { await fn(e); } catch (x) { fail(x); } };

    async function viewRaw() {            // the three raw pharmacy exports -> pha_dispensings (parsers + screen live in pharmacy-raw-import.js)
        if (!global.PharmacyRawImport) { body().innerHTML = '<div class="bg-amber-50 border border-amber-300 rounded-xl p-4 text-sm">تعذّر تحميل وحدة الاستيراد الخام (pharmacy-raw-import.js) — حدّث الصفحة.</div>'; return; }
        global.PharmacyRawImport.render(body(), { rpc, get, esc, money });
    }

    /* ── status ── */
    async function viewStatus() {
        const o = await rpc('pha_overview'), run = o.run, d = o.disp;
        const runTxt = !run ? 'لم يتم أي تشغيل بعد' : run.status === 'done' ? 'آخر مطابقة: ' + when(run.finished_at) : run.status === 'error' ? 'فشل آخر تشغيل: ' + esc(run.error) : run.status === 'running' ? 'جارٍ التشغيل…' : 'في الانتظار (تبدأ تلقائياً بعد المزامنة أو خلال 3 ساعات)';
        const st = run && run.stats || {};
        body().innerHTML = `<div class="bg-sky-50 border border-sky-300 rounded-xl p-3 text-sm">⚠ المطابقة تتم <b>فقط مقابل إيصالات صندوق الدولة (State Fund) المحفوظة</b>. مريض الصندوق = كل من يظهر رقمه القومي في الإيصالات المحفوظة؛ أي صرف لرقم قومي
            ليس له إيصال (خاص، تأمين صحي…) لا يُقارن ويظهر حجمه في تبويب «التغطية».</div>
        <div class="grid grid-cols-2 md:grid-cols-4 gap-3">${card('سطور الصرف المستوردة', Number(d.lines).toLocaleString('en-US'))}${card('الفترة', d.min ? d.min + ' → ' + d.max : '—')}
          ${card('نتائج مفتوحة', o.findings.n)}${card('قيمة غير مفوترة (مفتوحة)', money(o.findings.unbilled), 'text-rose-700')}
          ${st.out_of_scope_patients != null ? card('خارج النطاق (بلا إيصالات)', money(st.dispensed_non_sf_value) + ' ج.م', 'text-amber-700', `${st.out_of_scope_patients} مريض · ${st.out_of_scope_lines} سطر`) : ''}
          ${st.sf_patients_without_drug_billing != null ? card('مرضى SF بلا أي فاتورة دواء', st.sf_patients_without_drug_billing + ' مريض', st.sf_patients_without_drug_billing ? 'text-rose-700' : '', 'لهم إيصالات ولا دواء مفوتر — يُختبرون') : ''}
          ${st.unidentified_lines != null ? card('سطور بلا هوية', Number(st.unidentified_lines).toLocaleString('en-US'), '', 'لا تُدقَّق') : ''}${st.unpriced_lines != null ? card('سطور بلا سعر', Number(st.unpriced_lines).toLocaleString('en-US')) : ''}</div>
        <div class="bg-white rounded-xl shadow p-4 space-y-2"><div class="text-sm">${runTxt}</div>
          ${st.billed_unmapped_lines != null ? `<div class="text-xs text-gray-600">فواتير أدوية غير مربوطة بصنف: ${Number(st.billed_unmapped_lines).toLocaleString('en-US')} · سطور بلا اسم موحّد: ${st.no_unique_name_lines || 0}</div>` : ''}
          <button id="paRun" class="px-3 py-1.5 bg-indigo-600 text-white rounded-lg text-sm">مطابقة الآن</button></div>
        <div class="bg-white rounded-xl shadow p-4 space-y-3"><h3 class="font-bold">استيراد ملف الصرف (التصميم النظيف: 12 عموداً) — أو استخدم تبويب «استيراد التصاميم الخام» للملفات الثلاثة الأصلية</h3>
          <p class="text-xs text-gray-600">ارفع الملفات شهرياً (حتى ~150 ألف سطر للملف). إعادة رفع نفس الملف أو فترة متداخلة آمنة: لا يُضاف إلا الجديد. بعد الاستيراد تبدأ المطابقة تلقائياً.</p>
          <input id="paFile" type="file" accept=".xlsx,.xls,.csv" multiple class="text-sm"><div id="paProg" class="text-sm"></div></div>
        <div class="bg-white rounded-xl shadow p-4"><h3 class="font-bold mb-2">آخر عمليات الاستيراد</h3><div id="paBatches"></div></div>`;
        body().querySelector('#paRun').onclick = async e => { e.target.disabled = true; try { await rpc('pha_request_run', { p_trigger: 'button' }); show('status'); } catch (x) { fail(x); } };
        body().querySelector('#paFile').onchange = async e => { const files = [...e.target.files]; e.target.value = ''; if (files.length) await importFiles(files); };
        T().create(body().querySelector('#paBatches'), { id: 'batches', size: 25, sizes: [10, 25, 50], search: false, export: false, data: o.batches || [], cols: [
            { k: 'filename', label: 'الملف' }, { k: 'rows_in_file', label: 'سطور الملف', type: 'num' }, { k: 'rows_new', label: 'جديد', type: 'num' }, { k: 'rows_dup', label: 'مكرر', type: 'num' },
            { k: 'date_min', label: 'من', ltr: true }, { k: 'date_max', label: 'إلى', ltr: true }, { k: 'created_at', label: 'وقت', render: r => when(r.created_at) }], sort: [{ k: 'created_at', dir: 'desc' }] });
    }
    async function importFiles(files) {
        const prog = body().querySelector('#paProg'), say = t => { prog.textContent = t; };
        try {
            const all = new Map(); let bad = 0, inFiles = 0;
            for (const f of files) {
                say('قراءة ' + f.name + ' …');
                const wb = global.XLSX.read(await f.arrayBuffer(), { type: 'array', cellDates: false }), res = parseRows(global.XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: null }));
                if (res.error) return say('✘ ' + f.name + ': ' + res.error);
                bad += res.bad; for (const r of res.rows) { if (all.has(r.k)) inFiles++; else all.set(r.k, r); }
            }
            const rows = [...all.values()]; if (!rows.length) return say('لا توجد سطور صالحة.' + (bad ? ` (${bad} غير صالحة)` : ''));
            if (rows.length > 200000) return say('✘ أكثر من 200 ألف سطر: قسّم الملفات.');
            if (rows.some(r => !r.unique_name)) { const cat = await catalog(); for (const r of rows) if (!r.unique_name) { const c = cat.get(norm(r.item)); if (c) { r.unique_name = c.unique_name; r.form = r.form || c.form || ''; } } }
            const res = await checkRows(rows, (d, t) => say(`فحص قاعدة البيانات ${d} / ${t}`));
            prog.innerHTML = `<div class=\"space-y-3 mt-2\"><div class=\"font-bold\">نتيجة الفحص — لم يُرفع شيء بعد</div>
              <div class=\"grid grid-cols-2 md:grid-cols-4 gap-3\">${card('سطور الملفات', rows.length.toLocaleString('en-US'), '', [inFiles && `${inFiles} مكرر بين الملفات`, bad && `${bad} غير صالح`].filter(Boolean).join(' · '))}
              ${card('جديدة', res.fresh.length.toLocaleString('en-US'), 'text-emerald-700')}${card('محفوظة مسبقاً (تُستبعد)', res.dup.length.toLocaleString('en-US'), 'text-rose-700')}${card('متشابهة (راجعها)', res.similar.length.toLocaleString('en-US'), 'text-amber-700', 'نفس المريض والصنف والتاريخ والكمية، وتختلف القيمة أو الصيدلية أو كتابة الصنف')}</div>
              <label class=\"block\"><input type=\"checkbox\" data-inc> ارفع المتشابهة أيضاً</label>
              <div class=\"flex flex-wrap gap-2\"><button data-up class=\"px-4 py-2 bg-indigo-600 text-white rounded-lg\"></button>
              ${res.dup.length ? '<button data-dl=\"dup\" class=\"px-3 py-2 bg-gray-100 rounded-lg\">تنزيل المستبعدة</button>' : ''}${res.similar.length ? '<button data-dl=\"similar\" class=\"px-3 py-2 bg-gray-100 rounded-lg\">تنزيل المتشابهة</button>' : ''}
              <button data-no class=\"px-3 py-2 bg-gray-100 rounded-lg\">إلغاء</button></div></div>`;
            const up = prog.querySelector('[data-up]'), inc = prog.querySelector('[data-inc]'), chosen = () => inc.checked ? res.fresh.concat(res.similar) : res.fresh;
            const label = () => { const n = chosen().length; up.textContent = n ? `رفع ${n.toLocaleString('en-US')} سطر` : 'لا جديد للرفع'; up.disabled = !n; }; inc.onchange = label; label();
            prog.querySelectorAll('[data-dl]').forEach(x => x.onclick = () => downloadRows(res[x.dataset.dl], 'pharmacy_' + x.dataset.dl));
            prog.querySelector('[data-no]').onclick = () => say('أُلغي الرفع.');
            up.onclick = async () => {
                const send = chosen(); up.disabled = true;
                try {
                    const id = await rpc('pha_import_begin', { p_file: [...files].map(f => f.name).join(' + '), p_rows: send.length }); let n = 0, dup = 0;
                    for (let i = 0; i < send.length; i += 1500) { const r = await rpc('pha_import_rows', { p_batch: id, p_rows: send.slice(i, i + 1500) }); n += r.new; dup += r.dup; up.textContent = `${Math.min(i + 1500, send.length)} / ${send.length}`; }
                    await rpc('pha_import_end', { p_batch: id });
                    say(`✔ أُضيف ${n} · رفضه الخادم كمكرر ${dup} · استُبعد قبل الرفع ${rows.length - send.length} — تمت جدولة المطابقة`);
                } catch (e) { say('✘ توقف الرفع: ' + ((e.response && e.response.data && e.response.data.message) || e.message) + ' — أعد اختيار الملف وسيُستبعد ما حُفظ.'); }
            };
        } catch (e) { say('✘ لم يُرفع شيء: ' + ((e.response && e.response.data && e.response.data.message) || e.message)); }
    }

    /* ── coverage: who is a State Fund patient (has receipts) and who is not; the financial category is shown for information only ── */
    const categories = async () => [...new Set((await get('pha_coverage?select=category&limit=5000')).data.map(x => x.category))].sort((a, b) => String(a).localeCompare(String(b), 'ar'));
    async function viewCoverage() {
        const cv = await get('pha_coverage?select=*&limit=5000'), by = {};
        for (const r of cv.data) { const c = by[r.category] = by[r.category] || { category: r.category, lines: 0, value: 0 }; c['p_' + r.status] = +r.patients; c['l_' + r.status] = +r.lines; c['v_' + r.status] = +r.value; c.lines += +r.lines; c.value += +r.value; }
        const rows = Object.values(by), tot = k => rows.reduce((s, r) => s + (r[k] || 0), 0);
        body().innerHTML = `<div class="bg-sky-50 border border-sky-300 rounded-xl p-3 text-sm space-y-1"><div><b>من هو مريض صندوق الدولة؟</b> كل من يظهر رقمه القومي في إيصالات صندوق الدولة المحفوظة. يُطابَق صرفه مع الإيصالات؛ أي صرف لرقم قومي ليس له أي إيصال يُعدّ خارج النطاق ولا يُقارن.</div>
            <div class="text-xs text-gray-600">الفئة المالية في بيانات المريض معروضة للمعلومة فقط ولا تُغيّر النطاق. لا حاجة لأي تفعيل يدوي: بمجرد ظهور إيصال لمريض يُختبر في المطابقة التالية.</div></div>
          <div class="pa-bar">${[['audited', '#0f766e'], ['out_of_scope', '#d97706'], ['unidentified', '#94a3b8']].map(([k, c]) => `<button data-go="${k}" title="${SCOPE[k][0]}: ${money(tot('v_' + k))}" style="background:${c};flex:${Math.max(0, tot('v_' + k))} 0 0"></button>`).join('')}</div>
          <div class="grid grid-cols-2 md:grid-cols-4 gap-3">${card('مُدقَّق (له إيصالات)', money(tot('v_audited')) + ' ج.م', 'text-emerald-700', tot('p_audited') + ' مريض — اعرضهم', 'audited')}${card('خارج النطاق (بلا إيصالات)', money(tot('v_out_of_scope')) + ' ج.م', 'text-amber-700', tot('p_out_of_scope') + ' مريض — اعرضهم', 'out_of_scope')}
            ${card('غير معرّف الهوية', money(tot('v_unidentified')) + ' ج.م', '', tot('l_unidentified') + ' سطر — اعرضهم', 'unidentified')}${card('بلا اسم موحّد / بلا سعر', (tot('l_no_key') + tot('l_unpriced')).toLocaleString('en-US') + ' سطر')}</div>
          <div class="rounded-xl bg-white p-3 text-sm space-y-2"><button id="paChk" class="px-3 py-1.5 bg-indigo-600 text-white rounded-lg">فحص صحة التصنيف</button> <span class="text-xs text-gray-500">يبحث عن مرضى كان يجب أن يُدقَّقوا، وأكواد متعارضة</span><div id="paChkTbl"></div></div>
          <p class="text-xs text-gray-500">انقر أي فئة في الجدول لعرض مرضاها.</p><div id="paCov"></div>`;
        const openPatients = pre => { viewPatients.preset = pre; show('patients'); };
        body().querySelectorAll('[data-go]').forEach(x => x.onclick = () => openPatients({ scope: x.dataset.go }));
        body().querySelector('#paChk').onclick = guard(async () => {
            const data = await rpc('pha_scope_check'), box = body().querySelector('#paChkTbl');
            if (!data.length) { box.textContent = '✔ لا تعارضات ظاهرة.'; return; }
            T().create(box, { id: 'scope_chk', size: 25, exportName: 'classification_check', data, cols: [{ k: 'issue', label: 'المشكلة' }, { k: 'patient_name', label: 'المريض' }, { k: 'patient_code', label: 'كود الصيدلية', ltr: true }, { k: 'national_id', label: 'الرقم القومي', ltr: true }, { k: 'detail', label: 'تفاصيل', ltr: true }, { k: 'value', label: 'قيمة الصرف', type: 'money', sum: true }] });
        });
        const money0 = r => ({ type: 'money', sum: true, ...r });
        T().create(body().querySelector('#paCov'), { id: 'coverage', size: 50, exportName: 'pharmacy_audit_coverage', data: rows, sort: [{ k: 'value', dir: 'desc' }], colFilters: true, onRow: r => openPatients({ cat: r.category }), cols: [
            { k: 'category', label: 'الفئة المالية (معلومة فقط)' },
            money0({ k: 'lines', label: 'سطور', type: 'num' }), money0({ k: 'value', label: 'القيمة' }),
            money0({ k: 'v_audited', label: 'قيمة مُدقَّقة' }), { k: 'p_audited', label: 'مرضى مُدقَّقون', type: 'num', sum: true },
            money0({ k: 'v_out_of_scope', label: 'قيمة خارج النطاق' }), { k: 'p_out_of_scope', label: 'مرضى خارج النطاق', type: 'num', sum: true },
            { k: 'l_no_key', label: 'بلا اسم موحّد', type: 'num', sum: true, hidden: true }, { k: 'l_unpriced', label: 'بلا سعر', type: 'num', sum: true, hidden: true }, money0({ k: 'v_unidentified', label: 'غير معرّف', hidden: true })] });
    }

    /* ── findings (server-side filter / sort / page) ── */
    const FSTATUS = Object.entries(STATUS);
    async function viewFindings() {
        const pre = viewFindings.preset || {}; viewFindings.preset = null;
        const cats = await categories();
        body().innerHTML = `<div class="bg-white rounded-xl shadow p-3 flex flex-wrap gap-3 items-end text-sm" id="pfBar">
            <label>الحالة ${sel('pfS', [['', 'الكل'], ...FSTATUS], pre.status != null ? pre.status : 'open')}</label>
            <label>الفئة المالية ${sel('pfC', [['', 'الكل'], ...cats.map(c => [c, c])], pre.cat || '')}</label>
            <label>الصيدلية <input id="pfP" class="border rounded p-1 w-28" value="${esc(pre.pharmacy || '')}"></label>
            <label>الدواء <input id="pfD" class="border rounded p-1 w-36" value="${esc(pre.med || '')}" dir="ltr"></label>
            <label>غير مفوتر ≥ <input id="pfM" type="number" value="${pre.min != null ? pre.min : 200}" class="border rounded p-1 w-24"></label>
            <label>مصروف ≥ <input id="pfMD" type="number" value="" class="border rounded p-1 w-24"></label>
            <label>آخر صرف من ${dateIn('pfF')}</label><label>إلى ${dateIn('pfT')}</label>
            <label><input id="pfZ" type="checkbox"> بلا أي فاتورة</label><label><input id="pfR" type="checkbox"> بها مبلغ للمراجعة</label>
            <button id="pfGo" class="px-3 py-1.5 bg-indigo-600 text-white rounded-lg">تطبيق</button></div>
          <div id="pfTbl"></div><div id="pfDrill"></div>`;
        const v = id => body().querySelector('#' + id), filt = () => {
            let p = `pha_findings?select=*&active=eq.true&unbilled_value=gte.${Number(v('pfM').value) || 0}`;
            if (v('pfS').value) p += '&status=eq.' + v('pfS').value; if (v('pfC').value) p += '&fin_category=eq.' + enc(v('pfC').value);
            if (clean(v('pfP').value)) p += '&pharmacies=ilike.*' + enc(clean(v('pfP').value)) + '*'; if (clean(v('pfD').value)) p += '&med_key=ilike.*' + enc(clean(v('pfD').value)) + '*';
            if (Number(v('pfMD').value)) p += '&dispensed_value=gte.' + Number(v('pfMD').value); if (v('pfF').value) p += '&last_date=gte.' + v('pfF').value; if (v('pfT').value) p += '&first_date=lte.' + v('pfT').value;
            if (v('pfZ').checked) p += '&billed_lines=eq.0'; if (v('pfR').checked) p += '&review_value=gt.0'; return p;
        };
        const ctl = T().create(body().querySelector('#pfTbl'), { id: 'findings', size: 50, exportName: 'pharmacy_audit_findings', sort: [{ k: 'unbilled_value', dir: 'desc' }],
            onRow: x => drill(x), rowClass: x => x.status === 'open' ? '' : 'opacity-70',
            fetch: async ({ sort, q, page, size }) => {
                let p = filt(); const t = clean(q); if (t) p += `&or=(patient_name.ilike.*${enc(t)}*,national_id.ilike.*${enc(t)}*,patient_code.ilike.*${enc(t)}*,med_key.ilike.*${enc(t)}*)`;
                p += '&' + order(sort, [{ k: 'unbilled_value', dir: 'desc' }]) + ',id.asc';
                try { const r = await get(p, range(page, size)); return { rows: r.data, total: totalOf(r) }; } catch (e) { if (e.response && e.response.status === 416) return { rows: [], total: 0 }; throw e; } },
            cols: [
                { k: 'patient_name', label: 'المريض', render: x => `<b>${esc(x.patient_name)}</b><div class="text-gray-500" dir="ltr">${esc(x.national_id)}</div>` }, { k: 'fin_category', label: 'الفئة المالية' }, { k: 'med_key', label: 'الدواء', ltr: true },
                { k: 'pharmacies', label: 'الصيدلية', hidden: true }, { k: 'first_date', label: 'أول صرف', ltr: true }, { k: 'last_date', label: 'آخر صرف', ltr: true },
                { k: 'dispensed_lines', label: 'سطور الصرف', type: 'num', hidden: true }, { k: 'dispensed_qty', label: 'كمية', type: 'num', hidden: true }, { k: 'max_single_value', label: 'أكبر صرفة', type: 'money', hidden: true },
                { k: 'dispensed_value', label: 'المصروف', type: 'money', sum: true }, { k: 'billed_value', label: 'المفوتر', type: 'money', sum: true }, { k: 'billed_lines', label: 'سطور الفواتير', type: 'num', hidden: true },
                { k: 'last_billed_date', label: 'آخر فاتورة', ltr: true, hidden: true },
                { k: 'unbilled_value', label: 'غير مفوتر', type: 'money', sum: true, cls: 'font-bold text-rose-700' }, { k: 'review_value', label: 'مراجعة 15–60 يوم', type: 'money', sum: true },
                { k: 'unbilled_events', label: 'أحداث', type: 'num' }, { k: 'cover', label: 'تغطية %', sortable: false, get: x => +x.dispensed_value ? Math.round(100 * (+x.billed_value) / (+x.dispensed_value)) : null, type: 'num', hidden: true },
                { k: 'status', label: 'الحالة', render: x => esc(STATUS[x.status] || x.status), get: x => STATUS[x.status] || x.status }, { k: 'note', label: 'ملاحظة', hidden: true, sortable: false }] });
        v('pfGo').onclick = () => ctl.reload(); body().querySelectorAll('#pfBar select,#pfBar input[type=checkbox]').forEach(e => e.onchange = () => ctl.reload());
        if (pre.q) { const qi = body().querySelector('[data-q]'); if (qi) { qi.value = pre.q; qi.dispatchEvent(new global.Event('input')); } }
    }
    async function drill(x) {
        const box = body().querySelector('#pfDrill'); box.innerHTML = '<div class="p-3 text-sm">جارٍ التحميل…</div>';
        const [ev, bl] = await Promise.all([get(`pha_events?select=*&national_id=eq.${enc(x.national_id)}&med_key=eq.${enc(x.med_key)}&order=disp_date&limit=5000`), rpc('pha_billed_lines', { p_nid: x.national_id, p_med_key: x.med_key })]);
        box.innerHTML = `<div class="bg-white rounded-xl shadow p-4 space-y-3 border-2 border-indigo-300"><div class="flex flex-wrap gap-4 items-baseline"><div class="font-bold">${esc(x.patient_name)} — <span dir="ltr">${esc(x.med_key)}</span></div>
            <div class="text-xs text-gray-600">الفئة: ${esc(x.fin_category || '—')} · رقم قومي <span dir="ltr">${esc(x.national_id)}</span> · كود الصيدلية <span dir="ltr">${esc(x.patient_code || '—')}</span></div></div>
          <div class="grid md:grid-cols-2 gap-4"><div><div class="font-semibold text-sm mb-1">الصرف غير المغطى / للمراجعة</div><div id="dvEv"></div></div><div><div class="font-semibold text-sm mb-1">الفواتير المسجلة لنفس الدواء (SF)</div><div id="dvBl"></div></div></div>
          <div class="flex flex-wrap gap-2 items-center text-sm"><select id="pdS" class="border rounded p-1">${FSTATUS.map(([k, l]) => `<option value="${k}" ${x.status === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
            <input id="pdN" value="${esc(x.note || '')}" placeholder="ملاحظة" class="border rounded p-1 flex-1"><button id="pdSave" class="px-3 py-1.5 bg-indigo-600 text-white rounded-lg">حفظ القرار</button>
            <button id="pdClose" class="px-3 py-1.5 bg-gray-100 rounded-lg">إغلاق</button></div></div>`;
        T().create(box.querySelector('#dvEv'), { id: 'dv_ev', size: 25, sizes: [10, 25, 100], search: false, exportName: 'dispensings_' + x.med_key, data: ev.data, sort: [{ k: 'disp_date', dir: 'asc' }], cols: [
            { k: 'disp_date', label: 'التاريخ', ltr: true }, { k: 'pharmacy', label: 'الصيدلية' }, { k: 'quantity', label: 'الكمية', type: 'num' }, { k: 'value', label: 'القيمة', type: 'money', sum: true }, { k: 'unbilled', label: 'غير مفوتر', type: 'money', sum: true }, { k: 'review', label: 'مراجعة', type: 'money', sum: true }] });
        T().create(box.querySelector('#dvBl'), { id: 'dv_bl', size: 25, sizes: [10, 25, 100], search: false, exportName: 'billed_' + x.med_key, data: bl, sort: [{ k: 'service_date', dir: 'asc' }], cols: [
            { k: 'service_date', label: 'التاريخ', ltr: true }, { k: 'receipt_id', label: 'إيصال', ltr: true }, { k: 'item_name', label: 'الصنف', ltr: true }, { k: 'quantity', label: 'الكمية', type: 'num' }, { k: 'value', label: 'القيمة', type: 'money', sum: true }] });
        box.querySelector('#pdClose').onclick = () => { box.innerHTML = ''; };
        box.querySelector('#pdSave').onclick = guard(async () => { await rpc('pha_review', { p_id: x.id, p_status: box.querySelector('#pdS').value, p_note: box.querySelector('#pdN').value }); x.status = box.querySelector('#pdS').value; x.note = box.querySelector('#pdN').value; box.innerHTML = '<div class="p-2 text-sm text-emerald-700">✔ تم حفظ القرار</div>'; });
        box.scrollIntoView && box.scrollIntoView({ behavior: 'smooth' });
    }

    /* ── patients (every dispensed patient, tested or not) ── */
    async function viewPatients() {
        const pre = viewPatients.preset || {}; viewPatients.preset = null;
        const cats = await categories();
        body().innerHTML = `<div class="bg-white rounded-xl shadow p-3 flex flex-wrap gap-3 items-end text-sm" id="ppBar">
            <label>النطاق ${sel('ppS', [['', 'الكل'], ['audited', 'مُدقَّق'], ['out_of_scope', 'خارج النطاق'], ['unidentified', 'غير معرّف']], pre.scope || '')}</label>
            <label>الفئة المالية ${sel('ppC', [['', 'الكل'], ...cats.map(c => [c, c])], pre.cat || '')}</label>
            <label>مصروف ≥ <input id="ppM" type="number" class="border rounded p-1 w-24"></label><label>غير مفوتر ≥ <input id="ppU" type="number" class="border rounded p-1 w-24"></label>
            <label><input id="ppF" type="checkbox"> لديهم نتائج فقط</label><button id="ppGo" class="px-3 py-1.5 bg-indigo-600 text-white rounded-lg">تطبيق</button></div><div id="ppTbl"></div><div id="ppDrill"></div>`;
        const v = id => body().querySelector('#' + id);
        const ctl = T().create(body().querySelector('#ppTbl'), { id: 'patients', size: 50, exportName: 'pharmacy_audit_patients', sort: [{ k: 'dispensed_value', dir: 'desc' }], onRow: x => patientDrill(x),
            fetch: async ({ sort, q, page, size }) => {
                let p = 'pha_patients?select=*'; if (v('ppS').value) p += '&scope=eq.' + v('ppS').value; if (v('ppC').value) p += '&fin_category=eq.' + enc(v('ppC').value);
                if (Number(v('ppM').value)) p += '&dispensed_value=gte.' + Number(v('ppM').value); if (Number(v('ppU').value)) p += '&unbilled_value=gte.' + Number(v('ppU').value); if (v('ppF').checked) p += '&findings=gt.0';
                const t = clean(q); if (t) p += `&or=(patient_name.ilike.*${enc(t)}*,national_id.ilike.*${enc(t)}*,patient_code.ilike.*${enc(t)}*)`;
                p += '&' + order(sort, [{ k: 'dispensed_value', dir: 'desc' }]) + ',pat_key.asc';
                try { const r = await get(p, range(page, size)); return { rows: r.data, total: totalOf(r) }; } catch (e) { if (e.response && e.response.status === 416) return { rows: [], total: 0 }; throw e; } },
            cols: [{ k: 'patient_name', label: 'المريض', render: x => `<b>${esc(x.patient_name)}</b><div class="text-gray-500" dir="ltr">${esc(x.national_id || '')}</div>` }, { k: 'patient_code', label: 'كود الصيدلية', ltr: true },
                { k: 'fin_category', label: 'الفئة المالية' }, { k: 'scope', label: 'النطاق', render: x => badge(SCOPE, x.scope), get: x => (SCOPE[x.scope] || [x.scope])[0] }, { k: 'lines', label: 'سطور', type: 'num', sum: true }, { k: 'items', label: 'أدوية', type: 'num' },
                { k: 'dispensed_value', label: 'المصروف', type: 'money', sum: true }, { k: 'billed_value', label: 'المفوتر (لنفس الأدوية)', type: 'money', sum: true }, { k: 'unbilled_value', label: 'غير مفوتر', type: 'money', sum: true, cls: 'text-rose-700 font-bold' },
                { k: 'review_value', label: 'مراجعة', type: 'money', sum: true, hidden: true }, { k: 'findings', label: 'نتائج', type: 'num', sum: true }, { k: 'first_date', label: 'أول صرف', ltr: true, hidden: true }, { k: 'last_date', label: 'آخر صرف', ltr: true }, { k: 'pharmacies', label: 'الصيدليات', hidden: true }] });
        v('ppGo').onclick = () => ctl.reload(); body().querySelectorAll('#ppBar select,#ppBar input[type=checkbox]').forEach(e => e.onchange = () => ctl.reload());
    }
    async function patientDrill(x) {
        const box = body().querySelector('#ppDrill'); box.innerHTML = '<div class="p-3 text-sm">جارٍ التحميل…</div>';
        const conds = [x.patient_code ? `patient_code.eq.${enc(clean(x.patient_code))}` : '', x.national_id ? `national_id.eq.${enc(x.national_id)}` : ''].filter(Boolean).join(',');
        const [dl, fi] = await Promise.all([conds ? get(`pha_dispensings?select=disp_date,pharmacy,item,unique_name,quantity,price,total,src&or=(${conds})&order=disp_date.desc&limit=5000`) : { data: [] }, x.national_id ? get(`pha_findings?select=*&national_id=eq.${enc(x.national_id)}&active=eq.true&order=unbilled_value.desc`) : { data: [] }]);
        box.innerHTML = `<div class="bg-white rounded-xl shadow p-4 space-y-3 border-2 border-indigo-300"><div class="font-bold">${esc(x.patient_name)} <span class="text-xs text-gray-500" dir="ltr">${esc(x.national_id || '')}</span> ${badge(SCOPE, x.scope)}</div>
          ${x.scope === 'out_of_scope' ? `<div class="text-xs bg-amber-50 border border-amber-300 rounded p-2">هذا الرقم القومي ليس له أي إيصال في إيصالات صندوق الدولة المحفوظة، فلا يُعدّ مريض صندوق دولة ولا تُختبر صرفياته. إن ظهر له إيصال بعد المزامنة القادمة يُختبر تلقائياً في المطابقة التالية.</div>` : ''}
          <div id="pdWhy" class="text-xs bg-white border rounded p-2">جارٍ فحص سبب التصنيف…</div>
          ${fi.data.length ? '<div class="font-semibold text-sm">نتائجه</div><div id="pdF"></div>' : ''}<div class="font-semibold text-sm">كل سطور الصرف (${dl.data.length})</div><div id="pdL"></div><button id="ppClose" class="px-3 py-1.5 bg-gray-100 rounded-lg text-sm">إغلاق</button></div>`;
        if (fi.data.length) T().create(box.querySelector('#pdF'), { id: 'pd_f', size: 25, search: false, export: false, data: fi.data, sort: [{ k: 'unbilled_value', dir: 'desc' }], onRow: r => { viewFindings.preset = { med: r.med_key, status: '', min: 0, q: r.patient_name }; show('findings'); }, cols: [
            { k: 'med_key', label: 'الدواء', ltr: true }, { k: 'dispensed_value', label: 'المصروف', type: 'money' }, { k: 'billed_value', label: 'المفوتر', type: 'money' }, { k: 'unbilled_value', label: 'غير مفوتر', type: 'money' }, { k: 'status', label: 'الحالة', render: r => esc(STATUS[r.status] || r.status) }] });
        T().create(box.querySelector('#pdL'), { id: 'pd_l', size: 50, exportName: 'patient_dispensings', data: dl.data, sort: [{ k: 'disp_date', dir: 'desc' }], cols: [
            { k: 'disp_date', label: 'التاريخ', ltr: true }, { k: 'pharmacy', label: 'الصيدلية' }, { k: 'item', label: 'الصنف (كما صُرف)', ltr: true }, { k: 'unique_name', label: 'الاسم الموحّد', ltr: true }, { k: 'quantity', label: 'الكمية', type: 'num' }, { k: 'price', label: 'السعر', type: 'money' }, { k: 'total', label: 'القيمة', type: 'money', sum: true }, { k: 'src', label: 'المصدر' }] });
        rpc('pha_explain_patient', { p_nid: x.national_id || '', p_code: x.patient_code || '' }).then(w => { box.querySelector('#pdWhy').innerHTML = [['الرقم القومي على سطور الصرف', w.row_nids], ['الرقم حسب ربط الأكواد', w.map_nids], ['الرقم حسب بيانات المرضى (BConnect)', w.patient_nids], ['إيصالات SF سارية لهذه الأرقام', w.receipts]].map(([l, v]) => `<div>${l}: <b dir="ltr">${esc(v || v === 0 ? v : '—')}</b></div>`).join(''); })
            .catch(() => { const el = box.querySelector('#pdWhy'); if (el) el.textContent = 'تعذّر فحص السبب (هل نُفِّذ ملف SQL؟)'; });
        box.querySelector('#ppClose').onclick = () => { box.innerHTML = ''; }; box.scrollIntoView && box.scrollIntoView({ behavior: 'smooth' });
    }

    /* ── medications ── */
    async function viewItems() {
        body().innerHTML = '<div class="bg-white rounded-xl shadow p-3 flex flex-wrap gap-3 items-end text-sm"><label>غير مفوتر ≥ <input id="piU" type="number" class="border rounded p-1 w-24"></label><label><input id="piF" type="checkbox"> بها نتائج فقط</label><button id="piGo" class="px-3 py-1.5 bg-indigo-600 text-white rounded-lg">تطبيق</button><span class="text-xs text-gray-500">انقر صفاً لعرض نتائج هذا الدواء</span></div><div id="piTbl"></div>';
        const v = id => body().querySelector('#' + id);
        const ctl = T().create(v('piTbl'), { id: 'items', size: 50, exportName: 'pharmacy_audit_items', sort: [{ k: 'unbilled_value', dir: 'desc' }], onRow: x => { viewFindings.preset = { med: x.med_key, status: '', min: 0 }; show('findings'); },
            fetch: async ({ sort, q, page, size }) => {
                let p = 'pha_item_summary?select=*'; if (Number(v('piU').value)) p += '&unbilled_value=gte.' + Number(v('piU').value); if (v('piF').checked) p += '&findings=gt.0';
                const t = clean(q); if (t) p += `&or=(med_key.ilike.*${enc(t)}*,example.ilike.*${enc(t)}*)`; p += '&' + order(sort, [{ k: 'unbilled_value', dir: 'desc' }]) + ',med_key.asc';
                try { const r = await get(p, range(page, size)); return { rows: r.data, total: totalOf(r) }; } catch (e) { if (e.response && e.response.status === 416) return { rows: [], total: 0 }; throw e; } },
            cols: [{ k: 'med_key', label: 'الدواء (المفتاح)', ltr: true }, { k: 'example', label: 'مثال من الاسم الموحّد', ltr: true }, { k: 'patients', label: 'مرضى', type: 'num' }, { k: 'lines', label: 'سطور صرف', type: 'num', sum: true },
                { k: 'dispensed_value', label: 'المصروف', type: 'money', sum: true }, { k: 'billed_value', label: 'المفوتر', type: 'money', sum: true }, { k: 'billed_lines', label: 'سطور فواتير', type: 'num', hidden: true },
                { k: 'unbilled_value', label: 'غير مفوتر', type: 'money', sum: true, cls: 'font-bold text-rose-700' }, { k: 'review_value', label: 'مراجعة', type: 'money', sum: true }, { k: 'findings', label: 'نتائج', type: 'num', sum: true }] });
        v('piGo').onclick = () => ctl.reload();
    }

    /* ── months / pharmacies (grouping chosen by the user) ── */
    async function viewMonths() {
        const rows = (await get('pha_month_summary?select=*&limit=10000')).data.map(r => ({ ...r, lines: +r.lines, value: +r.value, unbilled: +r.unbilled, review: +r.review }));
        const G = { month: 'الشهر', pharmacy: 'الصيدلية', status: 'الحالة' }, cur = viewMonths.g || ['month', 'pharmacy'], stOnly = viewMonths.st || '';
        body().innerHTML = `<div class="bg-white rounded-xl shadow p-3 flex flex-wrap gap-4 items-center text-sm"><b>تجميع حسب:</b>${Object.entries(G).map(([k, l]) => `<label><input type="checkbox" data-g="${k}" ${cur.includes(k) ? 'checked' : ''}> ${l}</label>`).join('')}
            <label>الحالة ${sel('pmS', [['', 'الكل'], ...Object.entries(SCOPE).map(([k, m]) => [k, m[0]])], stOnly)}</label></div><div id="pmTbl"></div>`;
        const draw = () => {
            const gs = [...body().querySelectorAll('[data-g]')].filter(c => c.checked).map(c => c.dataset.g), st = body().querySelector('#pmS').value; viewMonths.g = gs; viewMonths.st = st;
            const agg = new Map(); for (const r of rows) { if (st && r.status !== st) continue; const key = gs.map(k => r[k]).join('|'), o = agg.get(key) || { ...Object.fromEntries(gs.map(k => [k, r[k]])), lines: 0, value: 0, unbilled: 0, review: 0 }; o.lines += r.lines; o.value += r.value; o.unbilled += r.unbilled; o.review += r.review; agg.set(key, o); }
            const data = [...agg.values()].map(o => ({ ...o, value: +o.value.toFixed(2), unbilled: +o.unbilled.toFixed(2), review: +o.review.toFixed(2) }));
            T().create(body().querySelector('#pmTbl'), { id: 'months_' + gs.join('_'), size: 100, exportName: 'pharmacy_audit_months', data, sort: gs.includes('month') ? [{ k: 'month', dir: 'desc' }] : [{ k: 'value', dir: 'desc' }], cols: [
                ...gs.map(k => ({ k, label: G[k], ltr: k === 'month', render: k === 'status' ? r => badge(SCOPE, r.status) : undefined, get: k === 'status' ? r => (SCOPE[r.status] || [r.status])[0] : undefined })),
                { k: 'lines', label: 'سطور', type: 'num', sum: true }, { k: 'value', label: 'قيمة الصرف', type: 'money', sum: true }, { k: 'unbilled', label: 'غير مفوتر (مُدقَّق)', type: 'money', sum: true, cls: 'text-rose-700' }, { k: 'review', label: 'مراجعة', type: 'money', sum: true }] });
        };
        body().querySelectorAll('[data-g],#pmS').forEach(e => e.onchange = draw); draw();
    }

    /* ── mapping of billed items to dispensed medications (server-side list: no more timeout) ── */
    async function viewMap() {
        const keys = (await pageAll('pha_med_keys?select=med_key&order=value.desc,med_key.asc')).map(k => k.med_key), cat = await catalog(), names = [...new Set([...cat.values()].map(c => c.unique_name))].sort(), F = viewMap.f = viewMap.f || 'unmapped';
        body().innerHTML = `<div class="bg-white rounded-xl shadow p-3 space-y-2 text-sm"><p class="text-xs text-gray-600">أصناف الفواتير (أدوية) وما يقابلها من أسماء الصرف. اختر/اكتب اسم الدواء، أو <b>-</b> إن لم يكن دواءً صيدلياً. «اقتراح» تخمين لا يُحفظ إلا بضغطك.
            الفرز هنا بعمود واحد (على الخادم).</p><div class="flex flex-wrap gap-3 items-end"><label>العرض ${sel('pmF', [['unmapped', 'غير المربوط'], ['auto', 'مربوط تلقائياً'], ['manual', 'مربوط يدوياً'], ['not_drug', 'ليس دواءً (-)'], ['all', 'الكل']], F)}</label>
            <button id="pmAcc" class="px-3 py-1.5 bg-emerald-600 text-white rounded-lg">قبول الاقتراحات القوية (≥ 90%) في هذه الصفحة</button><span id="pmMsg" class="text-xs"></span></div>
            <datalist id="paKeys">${[...names, ...keys].map(k => `<option value="${esc(k)}">`).join('')}</datalist>
            <div class="border-t pt-2 space-y-1"><div class="font-semibold">رفع ملف ربط</div><div class="text-xs text-gray-600">ملف أصناف الصيدلية (Item + Unique Name) أولاً، ثم ملف أصناف صندوق الدولة (Original Name + Matched Modified Name).</div>
            <input id="pmFile" type="file" accept=".xlsx,.xls,.csv"><label class="text-xs"><input id="pmRep" type="checkbox"> استبدال الربط اليدوي الموجود</label><div id="pmOut" class="text-xs"></div></div></div><div id="pmTbl"></div>`;
        const sug = {}; let last = [];
        const ctl = T().create(body().querySelector('#pmTbl'), { id: 'map', size: 50, exportName: 'pharmacy_audit_item_map', sort: [{ k: 'value', dir: 'desc' }],
            fetch: async ({ sort, q, page, size }) => { const s = sort[0] || { k: 'value', dir: 'desc' }; const r = await rpc('pha_map_list', { p_q: clean(q), p_filter: body().querySelector('#pmF').value, p_sort: s.k, p_dir: s.dir, p_limit: size, p_offset: page * size }); last = r.rows; return { rows: r.rows, total: r.total, note: sort.length > 1 ? 'الفرز بأول عمود فقط' : '' }; },
            afterRender: (tb, rows) => {
                rows.forEach((r, i) => { const s = sug[r.item_name] = r.med_key ? null : suggestKey(r.item_name, keys); const cell = tb.querySelector(`tr[data-i="${i}"] [data-act]`); if (!cell) return;
                    cell.innerHTML = `<input list="paKeys" data-in class="border rounded p-1 w-56" dir="ltr" value="${esc(r.med_key && r.med_key !== '-' ? r.med_key : '')}">` + (s ? ` <button data-sug="${esc(s.key)}" class="px-2 py-0.5 rounded bg-amber-100 text-amber-900" title="ثقة ${Math.round(s.score * 100)}%">اقتراح: <span dir="ltr">${esc(s.key)}</span> (${Math.round(s.score * 100)}%)</button>` : '') +
                        ` <button data-save class="px-2 py-1 bg-indigo-600 text-white rounded">حفظ</button> <button data-nd class="px-2 py-1 bg-gray-200 rounded" title="ليس دواءً">-</button>`;
                    const inp = cell.querySelector('[data-in]'), done = txt => { const tr = cell.closest('tr'); tr.classList.add('bg-emerald-50'); cell.innerHTML = `<span class="text-emerald-700">✔ ${esc(txt)}</span>`; };
                    const save = guard(async v => { if (!v) return; const k = v === '-' ? '-' : medKey(v); if (!k) { body().querySelector('#pmMsg').textContent = 'اسم غير صالح'; return; } await rpc('pha_map_item', { p_item: r.item_name, p_med_key: k }); done(k); });
                    cell.querySelector('[data-save]').onclick = () => save(inp.value.trim()); cell.querySelector('[data-nd]').onclick = () => save('-'); const sb = cell.querySelector('[data-sug]'); if (sb) sb.onclick = () => { inp.value = sb.dataset.sug; }; });
            },
            cols: [{ k: 'item_name', label: 'الصنف المفوتر', ltr: true }, { k: 'lines', label: 'سطور', type: 'num', sum: true }, { k: 'value', label: 'القيمة', type: 'money', sum: true }, { k: 'last_date', label: 'آخر فاتورة', ltr: true },
                { k: 'med_key', label: 'الدواء الحالي', ltr: true }, { k: 'source', label: 'الحالة', render: r => badge(SRC, r.source), get: r => (SRC[r.source] || [r.source])[0] }, { k: 'act', label: 'الدواء المقابل', sortable: false, noSearch: true, noExport: true, render: () => '<span data-act></span>' }] });
        body().querySelector('#pmFile').onchange = async e => {
            const file = e.target.files[0], out = body().querySelector('#pmOut'); if (!file) return;
            try {
                out.textContent = 'قراءة ' + file.name + ' …';
                const wb = global.XLSX.read(await file.arrayBuffer(), { type: 'array' }), m = readMapping(global.XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: null }));
                if (m.error) { out.textContent = '✘ ' + m.error; return; }
                if (m.kind === 'catalog') {
                    let saved = 0, applied = 0;
                    for (let i = 0; i < m.rows.length; i += 500) { const r = await rpc('pha_catalog_save', { p_rows: m.rows.slice(i, i + 500) }); saved += r.saved; applied = r.applied; while (applied === 20000) applied = await rpc('pha_apply_catalog', { p_limit: 20000 }); out.textContent = `${saved} / ${m.rows.length}`; }
                    await rpc('pha_request_run', { p_trigger: 'item catalogue' }); out.textContent = `✔ حُفظ ${saved} صنف صيدلية باسمه الموحّد`;
                } else {
                    const billed = []; for (;;) { const r = await rpc('pha_map_list', { p_q: '', p_filter: 'all', p_sort: 'value', p_dir: 'desc', p_limit: 500, p_offset: billed.length }); billed.push(...r.rows); if (!r.rows.length || billed.length >= r.total) break; }
                    const known = new Set([...keys, ...names.map(medKey)].filter(Boolean)), plan = planSfMap(m.rows, billed, known, body().querySelector('#pmRep').checked); let n = 0;
                    for (let i = 0; i < plan.rows.length; i += 500) n += await rpc('pha_map_bulk', { p_rows: plan.rows.slice(i, i + 500) });
                    out.textContent = `✔ حُفظ ${n} ربط · اسم موحّد غير موجود في الصرف (لم يُحفظ) ${plan.unknown.length} · ربط يدوي مختلف تُرك كما هو ${plan.kept.length}`;
                    if (plan.unknown.length && global.XLSX.writeFile) { const nb = global.XLSX.utils.book_new(); global.XLSX.utils.book_append_sheet(nb, global.XLSX.utils.aoa_to_sheet([['Original Name', 'Matched Modified Name'], ...plan.unknown.map(x => [x.item, x.unique_name])]), 'unknown'); global.XLSX.writeFile(nb, 'sf_mapping_unrecognized.xlsx'); }
                    ctl.reload();
                }
            } catch (x) { out.textContent = '✘ ' + ((x.response && x.response.data && x.response.data.message) || x.message); }
            e.target.value = '';
        };
        body().querySelector('#pmF').onchange = e => { viewMap.f = e.target.value; ctl.reload(); };
        body().querySelector('#pmAcc').onclick = guard(async () => {
            const rows = last.filter(r => !r.med_key && sug[r.item_name] && sug[r.item_name].score >= 0.9).map(r => ({ item: r.item_name, med_key: sug[r.item_name].key })), m = body().querySelector('#pmMsg');
            if (!rows.length) { m.textContent = 'لا اقتراحات قوية في هذه الصفحة'; return; } const n = await rpc('pha_map_bulk', { p_rows: rows }); m.innerHTML = `<span class="text-emerald-700">✔ حُفظ ${n} ربط وطُلبت مطابقة جديدة</span>`; ctl.reload(); });
    }

    function open() {
        const d = global.document; sec = d.getElementById(SECTION_ID);
        if (!sec) { sec = d.createElement('div'); sec.id = SECTION_ID; sec.className = 'section hidden'; (d.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen') || d.querySelector('main') || d.body).appendChild(sec); }
        const AC = global.AccessControl; if (!AC) { sec.textContent = 'تعذّر التحقق من الصلاحيات.'; return; }      // fail closed
        if (!AC.guard(SECTION_ID, MODULE_ID, TITLE)) return;
        if (!d.getElementById('paCss')) { const st = d.createElement('style'); st.id = 'paCss'; st.textContent = CSS; d.head.appendChild(st);
            d.addEventListener('keydown', e => { if (e.key === 'Escape') sec.querySelectorAll('#pfDrill,#ppDrill').forEach(x => { x.innerHTML = ''; }); }); }
        sec.classList.remove('hidden'); show(tab);
    }
    global.PharmacyAudit = { parseRows, isoDate, suggestKey, medKey, readMapping, planSfMap, numberRows, checkRows };
    global.loadPharmacyAudit = open; global.pharmacyAuditReady = true;
})(typeof window !== 'undefined' ? window : globalThis);
