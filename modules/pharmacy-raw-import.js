/** pharmacy-raw-import.js — the "raw designs" tab of the Pharmacy Audit module.
 *  The pharmacy system produces THREE exports; this accepts them as they come (no pre-processing in Excel):
 *    1  item movement log   (per item: sales بيع / returns مرتجع, invoice number, patient name, quantity, time)   -> pha_log_moves
 *    2  Sales Bills         (per bill: bill number = invoice number, B-Connect patient code, name, time, value)  -> pha_invoice_codes
 *    3  sales per patient per item (period totals: quantity, unit price, total)                                   -> pha_item_sales + price history
 *  then pha_build_dispensings() (SQL, see pha_raw_migration.sql) nets the returns against their own invoice, gives every invoice its patient and
 *  every item its Unique Name / price, and writes pha_dispensings — the table the audit engine reads.
 *  Parsers are pure functions (window.PharmacyRawImport.*) so they are tested in node against the real exports. */
(function (global) {
    'use strict';
    const LOG_SHEETS = { daycare: 'Daycare', inpatient_part1: 'Inpatient', inpatient_part2: 'Inpatient', inpatient: 'Inpatient', outpatient: 'Outpatient', delivery: 'Delivery' };
    const PHARMACIES = ['Inpatient', 'Daycare', 'Outpatient', 'Delivery'];
    const RETURNS = ['مرتجع بيع على فاتورة', 'مرتجع بيع عام'];
    const MAX_MOVES = 450000;

    /* ───────────── pure parsers ───────────── */
    const p2 = n => String(n).padStart(2, '0');
    function tsOf(v) {
        if (v == null || v === '') return null;
        if (typeof v === 'number') { if (!isFinite(v) || v < 20000) return null; return new Date(Math.round((v - 25569) * 86400) * 1000).toISOString().replace('T', ' ').slice(0, 19); }
        if (v instanceof Date) return isNaN(v) ? null : v.toISOString().replace('T', ' ').slice(0, 19);
        const s = String(v).trim();
        let m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2}):(\d{2}):\s*([AP])M$/i);                 // the log's text form: 30/04/2026 04:44: PM
        if (m) return `${m[3]}-${m[2]}-${m[1]} ${p2((+m[4]) % 12 + (/p/i.test(m[6]) ? 12 : 0))}:${m[5]}:00`;
        m = s.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/);
        if (m) return `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}:${m[6] || '00'}`;
        m = s.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?/);
        if (m) return `${m[3]}-${p2(m[2])}-${p2(m[1])} ${p2(m[4])}:${m[5]}:${m[6] || '00'}`;
        return null;
    }
    function docOf(x) {
        if (x == null) return '';
        if (typeof x === 'number') return Number.isInteger(x) ? String(x) : String(x).replace(/\.0$/, '');
        return String(x).trim().replace(/\.0$/, '');
    }
    function codeOf(x) {
        const s = docOf(x); return ['', 'nan', 'none', 'null', '0'].includes(s.toLowerCase()) ? null : s;
    }
    const num = v => { if (v == null || v === '') return null; const n = Number(String(v).replace(/,/g, '')); return isFinite(n) ? n : null; };

    /** design 1. aoa = sheet rows (header:1). Item blocks: a row whose 2nd cell is 'إسم الصنف' carries the item name in the 1st cell;
     *  movement rows: [1] customer, [2] invoice no, [3] qty, [6] movement type, [7] time. Sales are negative, returns positive (as in the log). */
    function parseLog(aoa, pharmacy) {
        const moves = [], seen = new Map(); let item = null, noTs = 0, bad = 0, ignored = 0;
        for (let i = 1; i < aoa.length; i++) {
            const r = aoa[i] || [], c1 = r[1];
            if (c1 === 'إسم الصنف') { item = String(r[0] == null ? '' : r[0]).trim(); continue; }
            if (c1 === 'المستخدم' || (r[0] == null && c1 == null) || (typeof c1 === 'string' && c1.startsWith('إجم'))) continue;
            if (r[6] == null || r[7] == null || !item) continue;
            const mt = r[6] === 'بيع' ? 'sale' : (RETURNS.includes(r[6]) ? 'return' : null);
            if (!mt) { ignored++; continue; }                                               // stock receipts, department issues... are not dispensing
            const qty = num(r[3]), ts = tsOf(r[7]), doc = docOf(r[2]);
            if (qty == null || !doc) { bad++; continue; }
            if (!ts) { noTs++; continue; }
            const party = String(c1 == null ? '' : c1).trim(), base = [pharmacy, doc, item, ts, qty, mt].join('|'), n = (seen.get(base) || 0) + 1; seen.set(base, n);
            moves.push({ k: base + '#' + n, pharmacy, doc, item, party, ts, qty, mtype: mt });
        }
        return { moves, noTs, bad, ignored };
    }

    /** design 2. Read BY POSITION (the system writes Arabic headers that some tools garble): 0 bill no, 2 patient code, 3 name, 4 time, 5 item count, 9 net value. */
    function parseBills(aoa, pharmacy) {
        const byNo = new Map(); let bad = 0;
        for (const r of aoa) {
            if (!r || num(r[0]) == null) continue;
            const ts = tsOf(r[4]); if (!ts) { bad++; continue; }
            const nm = typeof r[3] === 'string' && r[3].replace(/[?\s]/g, '') !== '' ? r[3].trim() : null, no = docOf(r[0]);
            byNo.set(no, { pharmacy, bill_no: no, patient_code: codeOf(r[2]), patient_name: nm, bill_ts: ts, items: num(r[5]), total_value: num(r[9]) });
        }
        const rows = [...byNo.values()];
        return { rows, bad, noCode: rows.filter(x => !x.patient_code).length };
    }

    /** design 3. Header row first; a data row has the item name in [8] and a numeric quantity in [5]; [4] total, [6] unit price, [7] company, [11] patient code.
     *  Subtotal rows ('الإجمالى') have no item name and are skipped. Aggregated per patient + item so one RPC call never carries the same key twice. */
    function parseItemSales(aoa) {
        const agg = new Map(); let bad = 0;
        for (let i = 1; i < aoa.length; i++) {
            const r = aoa[i] || [];
            if (r[8] == null || String(r[8]).trim() === '' || num(r[5]) == null) continue;
            const pc = codeOf(r[11]); if (!pc) { bad++; continue; }
            const item = String(r[8]).trim(), k = pc + '|' + item, a = agg.get(k) || { patient_code: pc, item, qty: 0, total: 0, price: null, company: null };
            a.qty += num(r[5]); a.total += num(r[4]) || 0; a.price = num(r[6]) != null ? num(r[6]) : a.price; a.company = r[7] != null ? String(r[7]) : a.company; agg.set(k, a);
        }
        return { rows: [...agg.values()], bad };
    }

    const addDays = (iso, n) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
    const pharmacyFromName = n => { n = String(n || '').toLowerCase(); return n.includes('daycare') || n.includes('day_care') ? 'Daycare' : n.includes('inpatient') ? 'Inpatient' : n.includes('delivery') ? 'Delivery' : n.includes('outpatient') ? 'Outpatient' : ''; };
    const chunk = (a, n) => { const o = []; for (let i = 0; i < a.length; i += n) o.push(a.slice(i, i + n)); return o; };

    /* ───────────── screen ───────────── */
    function render(host, ctx) {
        const { rpc, get, esc, money } = ctx, d = global.document;
        const sel = (id, def) => `<select id="${id}" class="border rounded p-1 text-sm">${PHARMACIES.map(p => `<option value="${p}" ${p === def ? 'selected' : ''}>${p}</option>`).join('')}</select>`;
        const box = (title, help, inner) => `<div class="bg-white rounded-xl shadow p-4 space-y-2"><h3 class="font-bold">${title}</h3><p class="text-xs text-gray-600">${help}</p>${inner}</div>`;
        host.innerHTML = `<div class="space-y-4" dir="rtl">
          ${box('① سجل حركة الأصناف (Item movement log)', 'ملف الصيدلية الخام لكل صنف: بيع ومرتجع ورقم الفاتورة واسم المريض. الأوراق المسمّاة daycare / inpatient_part1 / inpatient_part2 / outpatient / delivery تُعرَف تلقائياً؛ أي ورقة أخرى تُنسب للصيدلية المختارة. المرتجعات تُخصم من فاتورتها نفسها. حتى 450 ألف حركة للملف: للملفات الأكبر استخدم ملفات شهرية.',
              `<div class="flex flex-wrap gap-2 items-center text-sm"><label>صيدلية الأوراق غير المعروفة ${sel('rwLogPh', 'Outpatient')}</label><input id="rwLog" type="file" accept=".xlsb,.xlsx,.xls" multiple></div><div id="rwLogOut" class="text-sm"></div>`)}
          ${box('② فواتير البيع (Sales Bills)', 'تصدير «فواتير المبيعات» من نظام الصيدلية. رقم الفاتورة = رقم المستند في السجل، ومنه يُعرَف كود المريض (B-Connect). ارفع ملف كل صيدلية على حدة واختر الصيدلية.',
              `<div class="flex flex-wrap gap-2 items-center text-sm"><label>الصيدلية ${sel('rwBillPh', 'Outpatient')}</label><input id="rwBill" type="file" accept=".xls,.xlsx,.xlsb" multiple></div><div id="rwBillOut" class="text-sm"></div>`)}
          ${box('③ مبيعات كل مريض لكل صنف (Sales per patient per item)', 'تقرير الفترة (شهري أو أي فترة): الكمية وسعر الوحدة والإجمالي. يُستخدم لـ <b>أسعار الأصناف</b> ولإثبات أن بناء الصرف مطابق للتقرير. أدخل فترة التقرير.',
              `<div class="flex flex-wrap gap-2 items-center text-sm"><label>الصيدلية ${sel('rwItemPh', 'Outpatient')}</label><label>من <input id="rwItemFrom" type="date" class="border rounded p-1"></label><label>إلى <input id="rwItemTo" type="date" class="border rounded p-1"></label><input id="rwItem" type="file" accept=".xlsx,.xls,.xlsb"></div><div id="rwItemOut" class="text-sm"></div>`)}
          ${box('④ بناء سجل الصرف', 'يربط الثلاثة: يخصم المرتجعات، يعطي كل فاتورة مريضها، وكل صنف اسمه الموحّد وسعره، ويكتب النتيجة في سجل الصرف الذي تقرأه المطابقة. يعمل على نوافذ من 7 أيام. إعادة البناء آمنة (لا تكرار). لا يُضاف سطر موجود أصلاً من الملف النظيف.',
              `<div class="flex flex-wrap gap-2 items-center text-sm"><label>من <input id="rwBFrom" type="date" class="border rounded p-1"></label><label>إلى <input id="rwBTo" type="date" class="border rounded p-1"></label>
                <button id="rwBuild" class="px-3 py-1.5 bg-indigo-600 text-white rounded-lg">ابنِ سجل الصرف</button><button id="rwRun" class="px-3 py-1.5 bg-emerald-600 text-white rounded-lg">اطلب المطابقة الآن</button></div>
                <div id="rwBuildOut" class="text-sm"></div><div id="rwState" class="text-xs text-gray-700"></div>`)}
          <div id="rwUnc"></div><div id="rwCat"></div>
          ${box('⑤ الإثبات: المبني مقابل تقرير ③', 'لكل (مريض، صنف) تُقارَن الكمية المبنية من ① + ② بكمية التقرير. الفروق عادةً مرتجعات سُجِّلت بعد وقت طباعة التقرير، أو فواتير بلا كود مريض.',
              `<div class="flex flex-wrap gap-2 items-center text-sm"><label>الصيدلية ${sel('rwPrPh', 'Outpatient')}</label><label>من <input id="rwPrFrom" type="date" class="border rounded p-1"></label><label>إلى <input id="rwPrTo" type="date" class="border rounded p-1"></label><button id="rwProof" class="px-3 py-1.5 bg-gray-700 text-white rounded-lg">قارن</button></div><div id="rwProofOut" class="text-sm"></div>`)}
        </div>`;
        const q = id => host.querySelector('#' + id), say = (id, t, cls) => { const el = d.createElement('div'); el.textContent = t; if (cls) el.className = cls; q(id).appendChild(el); return el; };
        const err = e => (e.response && e.response.data && (e.response.data.message || e.response.data.hint)) || e.message;
        const book = async f => global.XLSX.read(await f.arrayBuffer(), { type: 'array', cellDates: false });
        const aoaOf = ws => global.XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: null });

        q('rwLog').onchange = async e => {
            for (const f of e.target.files) {
                const line = say('rwLogOut', 'قراءة ' + f.name + ' …'); let all = [], notes = [];
                try {
                    const wb = await book(f);
                    for (const sn of wb.SheetNames) {
                        const ph = LOG_SHEETS[sn.trim().toLowerCase()] || q('rwLogPh').value, r = parseLog(aoaOf(wb.Sheets[sn]), ph);
                        if (!r.moves.length) continue; all = all.concat(r.moves);
                        notes.push(`${sn}→${ph}: ${r.moves.length}` + (r.noTs ? ` (بلا وقت ${r.noTs})` : '') + (r.bad ? ` (غير صالح ${r.bad})` : ''));
                        wb.Sheets[sn] = null;
                    }
                    if (!all.length) { line.textContent = '✘ ' + f.name + ': لم تُوجد حركات بيع/مرتجع — تأكد أنه سجل حركة الأصناف'; continue; }
                    if (all.length > MAX_MOVES) { line.textContent = `✘ ${f.name}: ${all.length} حركة (الحد ${MAX_MOVES}) — قسّمه إلى ملفات شهرية`; continue; }
                    const id = await rpc('pha_raw_begin', { p_file: f.name, p_rows: all.length, p_kind: 'log' }); let n = 0, dup = 0, done = 0;
                    for (const part of chunk(all, 3000)) { const r = await rpc('pha_log_import', { p_batch: id, p_rows: part }); n += r.new; dup += r.dup; done += part.length; line.textContent = `${f.name}: ${done} / ${all.length}`; }
                    await rpc('pha_raw_end', { p_batch: id });
                    line.textContent = `✔ ${f.name}: جديد ${n} · مكرر ${dup} — ${notes.join(' ؛ ')}`;
                } catch (x) { line.textContent = '✘ ' + f.name + ': ' + err(x); }
            }
            e.target.value = ''; refresh();
        };
        q('rwBill').onchange = async e => {
            for (const f of e.target.files) {
                const line = say('rwBillOut', 'قراءة ' + f.name + ' …');
                try {
                    const g = pharmacyFromName(f.name); if (g) q('rwBillPh').value = g;
                    const wb = await book(f), r = parseBills(aoaOf(wb.Sheets[wb.SheetNames[0]]), q('rwBillPh').value);
                    if (!r.rows.length) { line.textContent = '✘ ' + f.name + ': لا فواتير (الأعمدة: 0 رقم الفاتورة · 2 كود المريض · 4 الوقت)'; continue; }
                    const id = await rpc('pha_raw_begin', { p_file: f.name, p_rows: r.rows.length, p_kind: 'bills' });
                    for (const part of chunk(r.rows, 2000)) await rpc('pha_bills_import', { p_batch: id, p_rows: part });
                    await rpc('pha_raw_end', { p_batch: id });
                    line.textContent = `✔ ${f.name} (${q('rwBillPh').value}): ${r.rows.length} فاتورة` + (r.noCode ? ` · بلا كود مريض ${r.noCode}` : '') + (r.bad ? ` · بلا وقت ${r.bad}` : '');
                } catch (x) { line.textContent = '✘ ' + f.name + ': ' + err(x); }
            }
            e.target.value = ''; refresh();
        };
        q('rwItem').onchange = async e => {
            const f = e.target.files[0], from = q('rwItemFrom').value, to = q('rwItemTo').value; if (!f) return;
            const line = say('rwItemOut', 'قراءة ' + f.name + ' …');
            try {
                if (!from || !to || to < from) { line.textContent = '✘ أدخل فترة التقرير (من / إلى) أولاً ثم اختر الملف'; e.target.value = ''; return; }
                const wb = await book(f), r = parseItemSales(aoaOf(wb.Sheets[wb.SheetNames[0]]));
                if (!r.rows.length) { line.textContent = '✘ ' + f.name + ': لا سطور (صنف في العمود 9، كمية في العمود 6، كود المريض في العمود 12)'; return; }
                const id = await rpc('pha_raw_begin', { p_file: f.name, p_rows: r.rows.length, p_kind: 'item_sales' });
                for (const part of chunk(r.rows, 2500)) await rpc('pha_item_sales_import', { p_batch: id, p_pharmacy: q('rwItemPh').value, p_from: from, p_to: to, p_rows: part });
                await rpc('pha_raw_end', { p_batch: id });
                q('rwPrPh').value = q('rwItemPh').value; q('rwPrFrom').value = from; q('rwPrTo').value = to;
                line.textContent = `✔ ${f.name}: ${r.rows.length} (مريض، صنف) · الأسعار حُدِّثت من ${from}` + (r.bad ? ` · بلا كود ${r.bad}` : '');
            } catch (x) { line.textContent = '✘ ' + f.name + ': ' + err(x); }
            e.target.value = ''; refresh();
        };

        q('rwBuild').onclick = async () => {
            const a = q('rwBFrom').value, b = q('rwBTo').value, out = q('rwBuildOut'); out.textContent = '';
            if (!a || !b || b < a) { say('rwBuildOut', 'حدّد الفترة (من / إلى)', 'text-rose-700'); return; }
            const tot = { log_lines: 0, built: 0, removed: 0, skipped_already_in_clean_design: 0, uncoupled_invoices: 0, uncoupled_lines: 0 }; let cur = a, line = say('rwBuildOut', '…'), items = 0, unpriced = 0;
            q('rwBuild').disabled = true;
            try {
                while (cur <= b) {
                    const to = addDays(cur, 6) > b ? b : addDays(cur, 6); let r;
                    try { r = await rpc('pha_build_dispensings', { p_from: cur, p_to: to }); }
                    catch (x) { if (!/timeout|57014/i.test(JSON.stringify(x.response && x.response.data) + x.message)) throw x; r = null; for (let k = cur; k <= to; k = addDays(k, 1)) { const s = await rpc('pha_build_dispensings', { p_from: k, p_to: k }); for (const key in tot) tot[key] += s[key] || 0; items = Math.max(items, s.items_without_unique_name || 0); unpriced += s.unpriced_lines || 0; } }
                    if (r) { for (const key in tot) tot[key] += r[key] || 0; items = Math.max(items, r.items_without_unique_name || 0); unpriced += r.unpriced_lines || 0; }
                    line.textContent = `${to} …`; cur = addDays(to, 1);
                }
                line.textContent = `✔ سطور السجل ${tot.log_lines} · مبنية ${tot.built} · محذوفة (مرتجع لاحق) ${tot.removed} · موجودة أصلاً في الملف النظيف ${tot.skipped_already_in_clean_design} · فواتير بلا مريض ${tot.uncoupled_invoices} (${tot.uncoupled_lines} سطر) · سطور بلا سعر ${unpriced}`;
            } catch (x) { line.textContent = '✘ ' + err(x); }
            q('rwBuild').disabled = false; refresh();
        };
        q('rwRun').onclick = async () => { try { await rpc('pha_request_run', { p_trigger: 'after raw import' }); say('rwBuildOut', '✔ طُلبت المطابقة — تبدأ خلال دقائق (أو من تبويب الحالة)'); } catch (x) { say('rwBuildOut', '✘ ' + err(x), 'text-rose-700'); } };

        async function refresh() {
            try {
                const s = await rpc('pha_raw_status', {});
                if (s.moves.min && !q('rwBFrom').value) { q('rwBFrom').value = s.moves.min; q('rwBTo').value = s.moves.max; }
                q('rwState').innerHTML = `حركات السجل: <b>${s.moves.rows}</b> (${s.moves.min || '—'} → ${s.moves.max || '—'}) · فواتير: <b>${s.bills.rows}</b> · فواتير السجل بلا مريض: <b class="${s.invoices_uncoupled ? 'text-rose-700' : ''}">${s.invoices_uncoupled}</b> · سطور مبنية: <b>${s.built.rows}</b> بقيمة ${money(s.built.value)} (بلا سعر ${s.built.unpriced} · بلا اسم موحّد ${s.built.no_unique_name}) · تقرير ③: ${s.item_sales.rows} سطر`;
                const a = q('rwBFrom').value || null, b = q('rwBTo').value || null;
                if (s.invoices_uncoupled && a && b) {
                    const u = await rpc('pha_uncoupled_invoices', { p_from: a, p_to: b, p_limit: 60 });
                    q('rwUnc').innerHTML = u.length ? `<div class="bg-amber-50 border border-amber-300 rounded-xl p-3 text-xs"><div class="font-semibold mb-1">فواتير في السجل لا يعرّفها أي ملف فواتير (ارفع ملف الفواتير لهذه الصيدلية/الفترة) — الأحدث أولاً</div><table class="w-full text-right"><tbody>${u.map(x => `<tr class="border-t"><td class="p-1">${esc(x.pharmacy)}</td><td class="p-1" dir="ltr">${esc(x.doc)}</td><td class="p-1">${esc(x.party)}</td><td class="p-1" dir="ltr">${esc(x.ts)}</td><td class="p-1">${x.lines}</td></tr>`).join('')}</tbody></table></div>` : '';
                } else q('rwUnc').innerHTML = '';
                const miss = await rpc('pha_catalog_missing', { p_limit: 80 });
                if (miss.length) {
                    const names = await get('pha_item_catalog?select=unique_name&unique_name=not.is.null&limit=5000'), uniq = [...new Set(names.data.map(x => x.unique_name))].sort();
                    q('rwCat').innerHTML = `<div class="bg-white rounded-xl shadow p-4 space-y-2"><h3 class="font-bold">أصناف بلا اسم موحّد (لا تدخل المطابقة قبل تسميتها)</h3><p class="text-xs text-gray-600">اكتب الاسم الموحّد (Unique Name) كما في الملف النظيف — يُحفظ ويُطبَّق على كل سطورها، ويُستخدم في كل استيراد قادم.</p>
                      <datalist id="rwUniq">${uniq.map(u => `<option value="${esc(u)}">`).join('')}</datalist>
                      <table class="w-full text-xs text-right"><thead class="bg-gray-100"><tr>${['الصنف (خام)', 'سطور', 'الكمية', 'القيمة', 'الاسم الموحّد', 'الشكل'].map(h => `<th class="p-2">${h}</th>`).join('')}</tr></thead><tbody>
                      ${miss.map((m, i) => `<tr class="border-t"><td class="p-2" dir="ltr">${esc(m.item)}</td><td class="p-2">${m.lines}</td><td class="p-2">${m.qty}</td><td class="p-2">${money(m.value)}</td><td class="p-2"><input list="rwUniq" id="rcU${i}" class="border rounded p-1 w-56" dir="ltr"></td><td class="p-2"><input id="rcF${i}" class="border rounded p-1 w-24" dir="ltr"></td></tr>`).join('')}</tbody></table>
                      <button id="rcSave" class="px-3 py-1.5 bg-indigo-600 text-white rounded-lg text-sm">حفظ الأسماء المكتوبة</button><span id="rcOut" class="text-sm mr-2"></span></div>`;
                    q('rcSave').onclick = async () => {
                        const rows = miss.map((m, i) => ({ item: m.item, unique_name: q('rcU' + i).value.trim(), form: q('rcF' + i).value.trim() })).filter(r => r.unique_name);
                        if (!rows.length) return; try { let applied = 0; const r = await rpc('pha_catalog_save', { p_rows: rows }); applied = r.applied; while (applied === 20000) { applied = await rpc('pha_apply_catalog', { p_limit: 20000 }); } q('rcOut').textContent = `✔ حُفظ ${r.saved} صنف`; refresh(); } catch (x) { q('rcOut').textContent = '✘ ' + err(x); }
                    };
                } else q('rwCat').innerHTML = '';
            } catch (x) { q('rwState').textContent = '✘ ' + err(x); }
        }
        q('rwProof').onclick = async () => {
            const out = q('rwProofOut'); out.textContent = '…';
            try {
                const r = await rpc('pha_item_proof', { p_pharmacy: q('rwPrPh').value, p_from: q('rwPrFrom').value, p_to: q('rwPrTo').value, p_limit: 60 });
                const ok = r.pairs && r.equal === r.pairs;
                out.innerHTML = `<div class="${ok ? 'text-emerald-700' : 'text-amber-700'} font-semibold">أزواج (مريض، صنف): ${r.pairs} · متطابقة ${r.equal} · كمية مختلفة ${r.differs} · في التقرير فقط ${r.report_only} · في المبني فقط ${r.built_only} · قيمة التقرير ${money(r.report_value)} / المبني ${money(r.built_value)}</div>
                  ${r.rows.length ? `<table class="w-full text-xs text-right mt-2"><thead class="bg-gray-100"><tr>${['الحالة', 'كود المريض', 'الصنف', 'كمية التقرير', 'كمية المبني', 'قيمة التقرير', 'قيمة المبني'].map(h => `<th class="p-1">${h}</th>`).join('')}</tr></thead><tbody>${r.rows.map(x => `<tr class="border-t"><td class="p-1">${esc(x.verdict)}</td><td class="p-1" dir="ltr">${esc(x.patient_code)}</td><td class="p-1" dir="ltr">${esc(x.item)}</td><td class="p-1">${x.report_qty == null ? '—' : x.report_qty}</td><td class="p-1">${x.built_qty == null ? '—' : x.built_qty}</td><td class="p-1">${money(x.report_value)}</td><td class="p-1">${money(x.built_value)}</td></tr>`).join('')}</tbody></table>` : ''}`;
            } catch (x) { out.textContent = '✘ ' + err(x); }
        };
        refresh();
    }

    global.PharmacyRawImport = { tsOf, docOf, codeOf, parseLog, parseBills, parseItemSales, addDays, pharmacyFromName, render, LOG_SHEETS };
})(typeof window !== 'undefined' ? window : globalThis);
