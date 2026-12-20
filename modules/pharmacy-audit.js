/** pharmacy-audit.js — pharmacy dispensings vs State Fund receipts. Import the clean dispensing design here; the engine (GitHub workflow ph-audit.yml) matches it
 *  to the saved receipts after every sync and whenever something is imported or mapped. Nothing is matched in the browser. */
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
        const need = ['patient_code', 'item', 'quantity', 'disp_date', 'pharmacy', 'unique_name', 'total'], missing = need.filter(k => idx[k] < 0);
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

    /* ───── screen ───── */
    let sec, tab = 'status', page = 0, openId = null; const PAGE = 40;
    const shell = () => `<div dir="rtl" class="space-y-4">
      <div class="bg-white rounded-xl shadow p-4 flex flex-wrap items-center gap-2"><h2 class="text-xl font-bold ml-4">${TITLE}</h2>
        ${[['status', 'الاستيراد والحالة'], ['raw', 'استيراد التصاميم الخام'], ['findings', 'النتائج'], ['map', 'ربط الأصناف']].map(([k, l]) => `<button data-tab="${k}" class="px-3 py-1.5 rounded-lg text-sm ${tab === k ? 'bg-indigo-600 text-white' : 'bg-gray-100'}">${l}</button>`).join('')}</div>
      <div id="paBody" class="space-y-4"></div></div>`;
    const body = () => sec.querySelector('#paBody'), fail = e => { body().innerHTML = `<div class="bg-rose-50 border border-rose-300 rounded-xl p-4 text-sm">${esc((e.response && e.response.data && (e.response.data.message || e.response.data.hint)) || e.message)}</div>`; };
    function show(t) { tab = t; sec.innerHTML = shell(); sec.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => { page = 0; openId = null; show(b.dataset.tab); }); ({ status: viewStatus, raw: viewRaw, findings: viewFindings, map: viewMap })[t]().catch(fail); }

    async function viewRaw() {            // the three raw pharmacy exports -> pha_dispensings (parsers + screen live in pharmacy-raw-import.js)
        if (!global.PharmacyRawImport) { body().innerHTML = '<div class="bg-amber-50 border border-amber-300 rounded-xl p-4 text-sm">تعذّر تحميل وحدة الاستيراد الخام (pharmacy-raw-import.js) — حدّث الصفحة.</div>'; return; }
        global.PharmacyRawImport.render(body(), { rpc, get, esc, money });
    }
    async function viewStatus() {
        const o = await rpc('pha_overview'), run = o.run, d = o.disp;
        const runTxt = !run ? 'لم يتم أي تشغيل بعد' : run.status === 'done' ? 'آخر مطابقة: ' + when(run.finished_at) : run.status === 'error' ? 'فشل آخر تشغيل: ' + esc(run.error) : run.status === 'running' ? 'جارٍ التشغيل…' : 'في الانتظار (تبدأ تلقائياً بعد المزامنة أو خلال 3 ساعات)';
        const st = run && run.stats || {}, card = (t, v, c) => `<div class="rounded-xl border p-3 bg-white"><div class="text-xs text-gray-500">${t}</div><div class="text-lg font-bold ${c || ''}">${v}</div></div>`;
        body().innerHTML = `<div class="grid grid-cols-2 md:grid-cols-4 gap-3">${card('سطور الصرف المستوردة', Number(d.lines).toLocaleString('en-US'))}${card('الفترة', d.min ? d.min + ' → ' + d.max : '—')}
          ${card('نتائج مفتوحة', o.findings.n)}${card('قيمة غير مفوترة (مفتوحة)', money(o.findings.unbilled), 'text-rose-700')}</div>
        <div class="bg-white rounded-xl shadow p-4 space-y-2"><div class="text-sm">${runTxt}</div>
          ${st.unidentified_lines != null ? `<div class="text-xs text-gray-600">سطور بلا رقم قومي (لا تُدقَّق): ${st.unidentified_lines} · سطور بلا سعر: ${st.unpriced_lines} · فواتير أدوية غير مربوطة بصنف: ${st.billed_unmapped_lines} · صرف لمرضى بلا أي فوترة SF: ${money(st.dispensed_no_sf_billing_value)} ج.م</div>` : ''}
          <button id="paRun" class="px-3 py-1.5 bg-indigo-600 text-white rounded-lg text-sm">مطابقة الآن</button></div>
        <div class="bg-white rounded-xl shadow p-4 space-y-3"><h3 class="font-bold">استيراد ملف الصرف (التصميم النظيف: 12 عموداً) — أو استخدم تبويب «استيراد التصاميم الخام» للملفات الثلاثة الأصلية</h3>
          <p class="text-xs text-gray-600">ارفع الملفات شهرياً (حتى ~150 ألف سطر للملف). إعادة رفع نفس الملف أو فترة متداخلة آمنة: لا يُضاف إلا الجديد. بعد الاستيراد تبدأ المطابقة تلقائياً.</p>
          <input id="paFile" type="file" accept=".xlsx,.xls,.csv" multiple class="text-sm"><div id="paProg" class="text-sm"></div></div>
        <div class="bg-white rounded-xl shadow p-4"><h3 class="font-bold mb-2">آخر عمليات الاستيراد</h3><table class="w-full text-xs text-right"><thead class="bg-gray-100"><tr>${['الملف', 'سطور الملف', 'جديد', 'مكرر', 'من', 'إلى', 'وقت'].map(h => `<th class="p-2">${h}</th>`).join('')}</tr></thead><tbody>
          ${(o.batches || []).map(b => `<tr class="border-t"><td class="p-2">${esc(b.filename)}</td><td class="p-2">${b.rows_in_file}</td><td class="p-2">${b.rows_new}</td><td class="p-2">${b.rows_dup}</td><td class="p-2">${b.date_min || '—'}</td><td class="p-2">${b.date_max || '—'}</td><td class="p-2">${when(b.created_at)}</td></tr>`).join('')}</tbody></table></div>`;
        body().querySelector('#paRun').onclick = async e => { e.target.disabled = true; try { await rpc('pha_request_run', { p_trigger: 'button' }); show('status'); } catch (x) { fail(x); } };
        body().querySelector('#paFile').onchange = async e => { for (const f of e.target.files) await importFile(f); e.target.value = ''; };
    }
    async function importFile(file) {
        const prog = body().querySelector('#paProg'), say = t => { const d = global.document.createElement('div'); d.textContent = t; prog.appendChild(d); return d; };
        try {
            const line = say('قراءة ' + file.name + ' …'), wb = global.XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: false }), ws = wb.Sheets[wb.SheetNames[0]];
            const res = parseRows(global.XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: null }));
            if (res.error) { line.textContent = '✘ ' + res.error; return; }
            if (res.rows.length > 200000) { line.textContent = '✘ الملف كبير (' + res.rows.length + ' سطر): قسّمه إلى ملفات شهرية.'; return; }
            const id = await rpc('pha_import_begin', { p_file: file.name, p_rows: res.rows.length }); let n = 0, dup = 0;
            for (let i = 0; i < res.rows.length; i += 1500) {
                const r = await rpc('pha_import_rows', { p_batch: id, p_rows: res.rows.slice(i, i + 1500) }); n += r.new; dup += r.dup;
                line.textContent = `${file.name}: ${Math.min(i + 1500, res.rows.length)} / ${res.rows.length}`;
            }
            await rpc('pha_import_end', { p_batch: id });
            line.textContent = `✔ ${file.name}: جديد ${n} · مكرر ${dup}` + (res.bad ? ` · سطور غير صالحة ${res.bad}` : '') + ' — تمت جدولة المطابقة';
        } catch (e) { say('✘ ' + ((e.response && e.response.data && e.response.data.message) || e.message)); }
    }

    async function viewFindings() {
        const f = viewFindings.f = viewFindings.f || { status: 'open', min: 200, q: '' };
        body().innerHTML = `<div class="bg-white rounded-xl shadow p-3 flex flex-wrap gap-2 items-end text-sm">
          <label>الحالة <select id="pfS" class="border rounded p-1"><option value="">الكل</option>${Object.entries(STATUS).map(([k, v]) => `<option value="${k}" ${f.status === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
          <label>أقل قيمة غير مفوترة <input id="pfM" type="number" value="${f.min}" class="border rounded p-1 w-24"></label>
          <label>بحث <input id="pfQ" value="${esc(f.q)}" placeholder="اسم / رقم قومي / دواء" class="border rounded p-1 w-56"></label>
          <button id="pfGo" class="px-3 py-1.5 bg-indigo-600 text-white rounded-lg">عرض</button><button id="pfX" class="px-3 py-1.5 bg-emerald-600 text-white rounded-lg">تصدير Excel</button></div>
          <div id="pfList"></div><div id="pfDrill"></div>`;
        const q = () => { const s = body().querySelector('#pfS').value, m = Number(body().querySelector('#pfM').value) || 0, t = body().querySelector('#pfQ').value.trim().replace(/[(),*]/g, ' ');
            Object.assign(f, { status: s, min: m, q: t }); let p = `pha_findings?select=*&active=eq.true&unbilled_value=gte.${m}&order=unbilled_value.desc` + (s ? '&status=eq.' + s : '');
            if (t) p += `&or=(patient_name.ilike.*${encodeURIComponent(t)}*,national_id.ilike.*${encodeURIComponent(t)}*,med_key.ilike.*${encodeURIComponent(t)}*)`; return p; };
        const load = async () => {
            const r = await get(q(), { Range: `${page * PAGE}-${page * PAGE + PAGE - 1}`, Prefer: 'count=exact' }), total = +(r.headers['content-range'] || '0/0').split('/')[1] || 0, list = body().querySelector('#pfList');
            list.innerHTML = `<div class="text-xs text-gray-600 mb-1">${total} نتيجة · مجموع الصفحة غير المفوتر ${money(r.data.reduce((s, x) => s + Number(x.unbilled_value), 0))}</div><div class="overflow-x-auto bg-white rounded-xl shadow"><table class="w-full text-xs text-right"><thead class="bg-gray-100"><tr>
              ${['المريض', 'الدواء', 'الصيدلية', 'الفترة', 'المصروف', 'المفوتر', 'غير مفوتر', 'مراجعة 15-60 يوم', 'أحداث', 'الحالة'].map(h => `<th class="p-2">${h}</th>`).join('')}</tr></thead><tbody>
              ${r.data.map(x => `<tr class="border-t hover:bg-indigo-50 cursor-pointer" data-id="${x.id}"><td class="p-2"><b>${esc(x.patient_name)}</b><div class="text-gray-500" dir="ltr">${esc(x.national_id)}</div></td><td class="p-2">${esc(x.med_key)}</td><td class="p-2">${esc(x.pharmacies)}</td>
              <td class="p-2" dir="ltr">${x.first_date} → ${x.last_date}</td><td class="p-2">${money(x.dispensed_value)}</td><td class="p-2">${money(x.billed_value)}</td><td class="p-2 font-bold text-rose-700">${money(x.unbilled_value)}</td><td class="p-2">${money(x.review_value)}</td><td class="p-2">${x.unbilled_events}</td><td class="p-2">${STATUS[x.status] || x.status}</td></tr>`).join('')}</tbody></table></div>
              <div class="flex gap-2 mt-2 text-sm"><button id="pfPrev" class="px-3 py-1 bg-gray-100 rounded" ${page ? '' : 'disabled'}>السابق</button><button id="pfNext" class="px-3 py-1 bg-gray-100 rounded" ${(page + 1) * PAGE >= total ? 'disabled' : ''}>التالي</button></div>`;
            list.querySelectorAll('tr[data-id]').forEach(tr => tr.onclick = () => drill(r.data.find(x => String(x.id) === tr.dataset.id)));
            list.querySelector('#pfPrev').onclick = () => { page--; load().catch(fail); }; list.querySelector('#pfNext').onclick = () => { page++; load().catch(fail); };
        };
        body().querySelector('#pfGo').onclick = () => { page = 0; load().catch(fail); };
        body().querySelector('#pfX').onclick = async () => {
            const r = await get(q(), { Range: '0-4999' }), rows = r.data.map(x => ({ 'المريض': x.patient_name, 'الرقم القومي': x.national_id, 'الدواء': x.med_key, 'الصيدلية': x.pharmacies, 'من': x.first_date, 'إلى': x.last_date,
                'المصروف': +x.dispensed_value, 'المفوتر': +x.billed_value, 'غير مفوتر': +x.unbilled_value, 'مراجعة': +x.review_value, 'الحالة': STATUS[x.status], 'ملاحظة': x.note }));
            const wb = global.XLSX.utils.book_new(); global.XLSX.utils.book_append_sheet(wb, global.XLSX.utils.json_to_sheet(rows), 'نتائج'); global.XLSX.writeFile(wb, 'pharmacy_audit_findings.xlsx'); };
        await load();
    }
    async function drill(x) {
        const box = body().querySelector('#pfDrill'); box.innerHTML = 'جارٍ التحميل…';
        const [ev, bl] = await Promise.all([get(`pha_events?select=*&national_id=eq.${x.national_id}&med_key=eq.${encodeURIComponent(x.med_key)}&order=disp_date`), rpc('pha_billed_lines', { p_nid: x.national_id, p_med_key: x.med_key })]);
        const tbl = (h, rows) => `<div class="overflow-x-auto"><table class="w-full text-xs text-right"><thead class="bg-gray-100"><tr>${h.map(t => `<th class="p-2">${t}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>`;
        box.innerHTML = `<div class="bg-white rounded-xl shadow p-4 space-y-3 border-2 border-indigo-300"><div class="font-bold">${esc(x.patient_name)} — ${esc(x.med_key)}</div>
          <div class="grid md:grid-cols-2 gap-4"><div><div class="font-semibold text-sm mb-1">الصرف غير المغطى / للمراجعة</div>${tbl(['التاريخ', 'الصيدلية', 'الكمية', 'القيمة', 'غير مفوتر', 'مراجعة'], ev.data.map(e => `<tr class="border-t"><td class="p-2" dir="ltr">${e.disp_date}</td><td class="p-2">${esc(e.pharmacy)}</td><td class="p-2">${e.quantity}</td><td class="p-2">${money(e.value)}</td><td class="p-2 text-rose-700">${money(e.unbilled)}</td><td class="p-2">${money(e.review)}</td></tr>`).join(''))}</div>
          <div><div class="font-semibold text-sm mb-1">الفواتير المسجلة لنفس الدواء (SF)</div>${tbl(['التاريخ', 'إيصال', 'الصنف', 'الكمية', 'القيمة'], bl.map(b => `<tr class="border-t"><td class="p-2" dir="ltr">${b.service_date}</td><td class="p-2">${esc(b.receipt_id)}</td><td class="p-2">${esc(b.item_name)}</td><td class="p-2">${b.quantity == null ? '' : b.quantity}</td><td class="p-2">${money(b.value)}</td></tr>`).join('') || '<tr><td class="p-2 text-gray-500" colspan="5">لا توجد فواتير</td></tr>')}</div></div>
          <div class="flex flex-wrap gap-2 items-center text-sm"><select id="pdS" class="border rounded p-1">${Object.entries(STATUS).map(([k, v]) => `<option value="${k}" ${x.status === k ? 'selected' : ''}>${v}</option>`).join('')}</select>
          <input id="pdN" value="${esc(x.note || '')}" placeholder="ملاحظة" class="border rounded p-1 flex-1"><button id="pdSave" class="px-3 py-1.5 bg-indigo-600 text-white rounded-lg">حفظ القرار</button></div></div>`;
        box.querySelector('#pdSave').onclick = async () => { try { await rpc('pha_review', { p_id: x.id, p_status: box.querySelector('#pdS').value, p_note: box.querySelector('#pdN').value }); show('findings'); } catch (e) { fail(e); } };
        box.scrollIntoView && box.scrollIntoView({ behavior: 'smooth' });
    }

    async function viewMap() {
        const [items, keys] = await Promise.all([rpc('pha_unmapped_items', { p_limit: 150 }), get('pha_med_keys?select=med_key&order=value.desc&limit=1000')]);
        body().innerHTML = `<div class="bg-white rounded-xl shadow p-4 space-y-2"><p class="text-xs text-gray-600">أصناف مفوترة (أدوية) لم يستطع النظام ربطها بدواء مصروف — الأعلى قيمة أولاً. اكتب/اختر اسم الدواء كما في أسماء الصرف، أو اكتب <b>-</b> إن لم تكن دواءً من الصيدلية. يُحفظ الربط ويُطبَّق على كل المرضى تلقائياً.</p>
          <datalist id="paKeys">${keys.data.map(k => `<option value="${esc(k.med_key)}">`).join('')}</datalist>
          <table class="w-full text-xs text-right"><thead class="bg-gray-100"><tr>${['الصنف المفوتر', 'سطور', 'القيمة', 'الدواء المقابل', ''].map(h => `<th class="p-2">${h}</th>`).join('')}</tr></thead><tbody>
          ${items.map((i, n) => `<tr class="border-t"><td class="p-2" dir="ltr">${esc(i.item_name)}</td><td class="p-2">${i.lines}</td><td class="p-2">${money(i.value)}</td><td class="p-2"><input list="paKeys" id="pm${n}" class="border rounded p-1 w-64" dir="ltr"></td>
          <td class="p-2"><button data-n="${n}" class="px-2 py-1 bg-indigo-600 text-white rounded">حفظ</button></td></tr>`).join('') || '<tr><td class="p-3 text-emerald-700" colspan="5">كل الأصناف المفوترة مربوطة ✔</td></tr>'}</tbody></table></div>`;
        body().querySelectorAll('button[data-n]').forEach(b => b.onclick = async () => { const n = b.dataset.n, v = body().querySelector('#pm' + n).value.trim(); if (!v) return;
            try { await rpc('pha_map_item', { p_item: items[n].item_name, p_med_key: v }); b.closest('tr').remove(); } catch (e) { fail(e); } });
    }

    function open() {
        const d = global.document; sec = d.getElementById(SECTION_ID);
        if (!sec) { sec = d.createElement('div'); sec.id = SECTION_ID; sec.className = 'section hidden'; (d.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen') || d.querySelector('main') || d.body).appendChild(sec); }
        const AC = global.AccessControl; if (!AC) { sec.textContent = 'تعذّر التحقق من الصلاحيات.'; return; }      // fail closed
        if (!AC.guard(SECTION_ID, MODULE_ID, TITLE)) return;
        sec.classList.remove('hidden'); show(tab);
    }
    global.PharmacyAudit = { parseRows, isoDate };
    global.loadPharmacyAudit = open; global.pharmacyAuditReady = true;
})(typeof window !== 'undefined' ? window : globalThis);
