/* Refused bills repricing dashboard. LOADER: window.loadRefusedRepricing(), window.refusedRepricingReady */
(function (w) {
  'use strict';
  const API = 'https://mafonoitqwwztotgigjg.supabase.co/rest/v1/', SEC = 'refusedRepricingSection', ID = 'rbrm', TITLE = 'SMC Refused Bills Tracing';
  const ST = { ALREADY_COMPLIANT: ['مطابقة لأسعار 2017 (رفض غير صحيح)', '#0d9488'], NOT_CHECKED: ['لم يتم التحقق', '#64748b'], OUTSTANDING: ['تحتاج إعادة تسعير', '#dc2626'], REPRICED_AWAITING_RESUBMIT: ['تم التسعير ولم ترسل', '#d97706'], REFUSED_OTHER_REASON: ['مرفوضة لسبب آخر', '#7c3aed'], RESUBMITTED: ['أعيد إرسالها', '#2563eb'], APPROVED: ['معتمدة', '#16a34a'] };
  const S = { tab: 'overview', page: 0, size: 50, account: '', category: '', state: '', q: '', min: '', sort: 'reduction', asc: false };
  /* paging helpers: ONE row-count choice (S.size, 0 = all) for every list; the choice is remembered in this browser */
  const SIZES = [25, 50, 100, 250, 500, 1000, 2500, 5000, 0], MAX_PER_RUN = 500, REPRICE_MAX = 20000;   // MAX_PER_RUN: bills per preview / apply request (the list itself has no limit)
  try { const v = localStorage.getItem('rbSize'); if (v !== null && SIZES.includes(Number(v))) S.size = Number(v); } catch (e) { /* private window */ }
  const sizeLabel = x => x ? Number(x).toLocaleString('en-US') : 'الكل';
  const slicePage = (list, page, size) => size ? list.slice(page * size, (page + 1) * size) : list;
  const pagesOf = (total, size) => size ? Math.max(1, Math.ceil(total / size)) : 1;
  const hasNext = (page, size, total) => !!size && (page + 1) * size < total;
  const pagerHtml = (k, page, total) => `<div class="rb-tools" style="margin-top:8px"><button data-pgk="${k}" data-pgd="-1" ${page ? '' : 'disabled'}>السابق</button><span>${Number(total).toLocaleString('en-US')} نتيجة · صفحة ${page + 1} من ${pagesOf(total, S.size)}</span><button data-pgk="${k}" data-pgd="1" ${hasNext(page, S.size, total) ? '' : 'disabled'}>التالي</button></div>`;
  /** PostgREST answers at most 1000 rows per request: read as many requests as the page needs. size 0 = everything. -> { rows, total } */
  async function fetchPaged(path, size, page) {
    const STEP = 1000, want = size || Infinity; let rows = [], total = 0;
    for (let off = size ? page * size : 0; rows.length < want; off += STEP) {
      const lim = Math.min(STEP, want - rows.length), r = await api(`${path}&limit=${lim}&offset=${off}`, { headers: { Prefer: 'count=exact' } }), part = await r.json();
      total = Number((r.headers.get('content-range') || '/0').split('/')[1]) || total; rows.push(...part);
      if (part.length < lim) break;
    }
    return { rows, total: total || rows.length };
  }
  /* end paging helpers */
  const $ = id => document.getElementById(id);
  const esc = v => String(v ?? '—').replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
  const n = v => Number(v || 0).toLocaleString('en-US', { maximumFractionDigits: 2 });
  const day = v => v ? String(v).slice(0, 10) : '—';
  const badge = s => `<span class="rb-badge" style="--c:${(ST[s] || ST.NOT_CHECKED)[1]}">${esc((ST[s] || [s])[0])}</span>`;
  const bar = (p, c) => `<div class="rb-bar"><i style="width:${Math.min(100, p || 0)}%;background:${c}"></i></div>`;
  const tbl = (head, rows) => `<div class="rb-scroll"><table><thead><tr>${head.map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.join('') || `<tr><td colspan="${head.length}">لا توجد بيانات</td></tr>`}</tbody></table></div>`;
  const tr = (cells, attr = '') => `<tr ${attr}>${cells.map(c => `<td>${c}</td>`).join('')}</tr>`;
  const kv = o => `<div class="rb-kv">${Object.entries(o).map(([k, v]) => `<div><small>${k}</small><b>${esc(v)}</b></div>`).join('')}</div>`;
  const CSS = `#${SEC}{--bd:#e2e8f0}#${SEC} .rb{direction:rtl;padding:16px;display:grid;gap:14px;grid-template-columns:minmax(0,1fr);color:#0f172a}
  .rb-head{background:linear-gradient(120deg,#0f766e,#1e40af);color:#fff;border-radius:16px;padding:18px}.rb-head h2{font-size:22px;font-weight:700}
  .rb-cards{display:grid;gap:10px;grid-template-columns:repeat(auto-fit,minmax(170px,1fr))}.rb-card,.rb-panel{background:#fff;border:1px solid #e2e8f0;border-radius:14px;padding:14px;box-shadow:0 2px 8px #0f172a0d}
  .rb-card{cursor:pointer;border-top:4px solid var(--c)}.rb-card.on{outline:2px solid var(--c)}.rb-card b{font-size:24px;display:block}
  .rb-tabs,.rb-tools{display:flex;gap:8px;flex-wrap:wrap}.rb button,.rb input,.rb select,.rb-draw button{border:1px solid #cbd5e1;border-radius:10px;padding:7px 12px;background:#fff;color:#0f172a}.rb button.on{background:#1e40af;color:#fff}
  .rb-scroll{overflow:auto;max-height:65vh}.rb-scroll table{width:100%;font-size:13px;text-align:right;white-space:nowrap}.rb-scroll th{position:sticky;top:0;background:#f1f5f9;padding:9px;cursor:pointer}.rb-scroll td{padding:8px;border-top:1px solid #eef2f7}.rb-scroll tr[data-id]:hover{background:#eff6ff;cursor:pointer}
  .rb-badge{color:var(--c);border:1px solid var(--c);border-radius:99px;padding:2px 9px;font-size:12px}.rb-bar{height:8px;background:#e2e8f0;border-radius:9px;overflow:hidden;min-width:90px}.rb-bar i{display:block;height:100%}
  .rb-draw{position:fixed;inset:0;background:#0f172a80;z-index:9999;direction:rtl;color:#0f172a}.rb-draw>div{position:absolute;inset:0 auto 0 0;width:min(900px,100%);background:#f8fafc;overflow:auto;padding:18px;display:grid;gap:12px;align-content:start;grid-template-columns:minmax(0,1fr)}
  .rb .rb-chip{border:1px solid var(--c);border-radius:99px;padding:4px 12px}.rb .rb-chip.on{background:var(--c);color:#fff}.rb-diag h3{font-size:18px;margin-bottom:4px}.rb-draw details{margin:8px 0;border:1px solid #e2e8f0;border-radius:10px;padding:6px 10px;background:#fff}.rb-draw summary{cursor:pointer;font-weight:600}.rb a[data-inv],.rb-draw a{color:#1d4ed8;text-decoration:underline}
  .rb-kv{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px}.rb-kv small{display:block;color:#64748b}.rb-note{border-right:3px solid #1e40af;padding:6px 10px;margin:6px 0;background:#f1f5f9}`;
  async function api(path, opt = {}) {
    const r = await fetch(API + path, { ...opt, headers: { ...w.getHeaders(), 'Content-Type': 'application/json', ...opt.headers } });
    if (!r.ok) throw new Error(await r.text());
    return r;
  }
  const get = async p => (await api(p)).json();
  const rpc = async f => (await api('rpc/' + f, { method: 'POST', body: '{}' })).json();
  async function every(path) { const out = []; for (;;) { const p = await get(`${path}&limit=1000&offset=${out.length}`); out.push(...p); if (p.length < 1000) return out; } }
  const fail = e => { const b = $('rbBody'); if (b) b.innerHTML = `<div class="rb-panel" style="color:#b91c1c">${esc(e.message)}</div>`; };
  const filter = () => (S.account === 'old' ? '&site->>account=eq.old' : S.account === 'new' ? '&and=(or(site->>account.is.null,site->>account.eq.new))' : '') + (S.category ? `&site->>category=eq.${S.category}` : '') + (S.state ? `&state=eq.${S.state}` : '') + (S.min ? `&reduction=gte.${S.min}` : '') + (S.q ? `&or=(receipt_id.eq.${S.q},decree_number.eq.${S.q},national_id.eq.${S.q})` : '');
  function save(rows, name) {
    if (!w.XLSX) return alert('XLSX library not loaded');
    const wb = w.XLSX.utils.book_new(); w.XLSX.utils.book_append_sheet(wb, w.XLSX.utils.json_to_sheet(rows), 'Sheet1'); w.XLSX.writeFile(wb, name);
  }
  async function cards() {
    const rows = await rpc('rbrm_summary'), sum = k => rows.reduce((a, r) => a + Number(r[k] || 0), 0), total = sum('bills');
    const done = rows.filter(r => r.state === 'RESUBMITTED' || r.state === 'APPROVED').reduce((a, r) => a + Number(r.bills), 0);
    $('rbHead').innerHTML = `<h2>${TITLE}</h2><div>${n(total)} فاتورة · قيمة البنود ${n(sum('value_2023'))} · بعد التسعير ${n(sum('value_2017'))} · الفرق ${n(sum('reduction'))}</div>${bar(done / total * 100, '#4ade80')}<small>أعيد إرسالها أو اعتمدت: ${n(done)} من ${n(total)}</small>`;
    $('rbCards').innerHTML = Object.entries(ST).map(([k, [label, c]]) => { const r = rows.find(x => x.state === k) || {}; return `<div class="rb-card ${S.state === k ? 'on' : ''}" data-state="${k}" style="--c:${c}">${label}<b>${n(r.bills)}</b><small>الفرق ${n(r.reduction)}</small>${bar(r.bills / total * 100, c)}</div>`; }).join('');
  }
  /* ───── old account: refusal categories, tick boxes, fix queue ───── */
  const OL = { DUP_LAB: 'تحليل مكرر', DUP_HIV: 'إيدز مكرر', DUP_OTHER: 'تكرار غير معملي', ALREADY_BILLED: 'سبق المحاسبة', LAB_RESULTS: 'نتائج التحاليل', MISSING_SUPPORTIVE: 'العلاج التدعيمي', MISSING_MAIN: 'العلاج الأساسي', MISSING_TREATMENT: 'علاج غير محدد', DECREE_SCOPE: 'منطوق القرار', REASON_REQUIRED: 'مطلوب سبب', PROTOCOL_CHANGE: 'تغيير البروتوكول', AFTER_DEATH: 'بعد الوفاة', DECREE_PERIOD: 'مدة القرار', SUPPLIES_STATEMENT: 'بيان المستلزمات', RADIOLOGY_REPORT: 'تقرير أشعة', PRINT_SIGNATURE: 'طباعة وتوقيع', OTHER: 'أخرى' };
  const DK = { MAJOR_TREATMENT: 'علاج رئيسي (كيماوي/موجه/هرموني)', SUPPORTIVE: 'تدعيمي', SUPPORTIVE_AND_BLOOD: 'تدعيمي + دم', BLOOD: 'دم', OTHER_PLAN: 'أخرى', NO_TEXT: 'نص القرار غير متوفر' };
  const FP = { DEDUPE_ONLY: 'تكرار فقط', DEDUPE_PLUS_OTHER: 'تكرار + أسباب أخرى', OTHER_WORK: 'بدون تكرار تحاليل' };
  const OT = { NO_MED_SUPPORTIVE: 'لا يوجد علاج - قرار تدعيمي / دم', NO_MED_MAJOR: 'لا يوجد علاج - قرار علاج رئيسي', NO_MED_UNKNOWN: 'لا يوجد علاج - نوع القرار غير معروف', DUP_LAB: 'تحليل مكرر', DUP_HIV: 'إيدز مكرر', LAB_RESULTS: 'نتائج التحاليل', PROTOCOL_CHANGE: 'سبب تغيير العلاج / البروتوكول', REASON_REQUIRED: 'مطلوب سبب طبي', DECREE_SCOPE: 'منطوق القرار', DECREE_PERIOD: 'تاريخ خارج مدة القرار', AFTER_DEATH: 'بعد الوفاة', ALREADY_BILLED: 'سبق المحاسبة', SUPPLIES_STATEMENT: 'بيان المستلزمات', RADIOLOGY_REPORT: 'تقرير أشعة', PRINT_SIGNATURE: 'أصل / طباعة وتوقيع', DUP_OTHER: 'تكرار غير معملي', OTHER: 'أخرى' };
  const NT = { List_Price_Compliance: 'الالتزام بلائحة الأسعار', Other__Medication_Price_Query: 'استفسار عن سعر دواء', Other__Medication_Choice_Or_Dosage_Clarification: 'توضيح اختيار / جرعة دواء', Other__Lab_Test_Query_Or_Duplicate: 'استفسار / تكرار تحاليل', Other__Dispensing_Dates_Or_Documentation: 'تواريخ الصرف / المستندات', Other__Invoice_Decree_Mismatch: 'عدم تطابق الفاتورة والقرار', Other__Invoice_Total_Reconciliation: 'مطابقة إجمالي الفاتورة', Other__Invoice_Incomplete_Or_Unapproved: 'فاتورة ناقصة / غير معتمدة', Other__Decree_Or_Invoice_Date_After_Death: 'تاريخ بعد الوفاة', Other__Decree_Text_Compliance: 'الالتزام بمنطوق القرار', Other__Awaiting_Reviewer_Recommendation: 'بانتظار توصية المراجع', Uncategorized: 'غير مصنف', HIV_CAUSE: 'لماذا تحليل الإيدز؟ (سبب طبي)', HORMONE_SWITCH: 'العلاج الهرموني: أي دواء؟ (تغيير العلاج)' };
  const DONE = ['APPROVED', 'RESUBMITTED'];
  const HORMONE = '(ليتروزول|[اا]?ن[اا]?سترازول|تاموفين|تاموكس[^ ]*|اكس[يم]?مستين|[اا]رومازين)';
  /* new account: the two medical-cause questions first, otherwise the monitor's category. Latest note only. */
  function newType(category, note) {
    const t = String(note || '').replace(/[\u064B-\u0652\u0640]/g, '').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/\s+/g, ' ');
    if (/الوفاه/.test(t)) return 'Other__Decree_Or_Invoice_Date_After_Death';
    if (/ايدز|hiv/i.test(t) && /ل[ا ]{0,3}م[ا]{0,2}ذ|سبب/.test(t) && !/تكرار|مكرر|مرتين/.test(t)) return 'HIV_CAUSE';
    if (new RegExp(HORMONE + '.* ام .*' + HORMONE).test(t)) return 'HORMONE_SWITCH';
    return category || 'Uncategorized';
  }
  const byText = (a, b) => String(a ?? '').localeCompare(String(b ?? ''), 'ar');
  const SORTS = { type: ['حسب نوع الرفض (الأكثر أولاً)', (a, b, c) => c[b.refusal_type] - c[a.refusal_type] || byText(a.refusal_type, b.refusal_type) || b.bill_value - a.bill_value],
    value: ['الأعلى قيمة', (a, b) => b.bill_value - a.bill_value], decree: ['رقم القرار', (a, b) => byText(a.decree_number, b.decree_number)], patient: ['اسم المريض', (a, b) => byText(a.patient_name, b.patient_name)] };
  const O = { account: 'old', state: '', type: '', sort: 'type', label: '',  kind: '', path: '', queued: '', rows: [], picked: new Set() };
  const isDup = r => r.labels.includes('DUP_LAB') || r.labels.includes('DUP_HIV');
  const typeCounts = () => O.rows.reduce((c, r) => (c[r.refusal_type] = (c[r.refusal_type] || 0) + 1, c), {});
  const isNew = () => O.account === 'new', names = () => isNew() ? NT : OT;
  const filtered = () => O.rows.filter(r => (!O.state || r.state === O.state) && (!O.type || r.refusal_type === O.type) && (!O.label || r.labels.includes(O.label)) && (!O.kind || r.decree_kind === O.kind) && (!O.path || r.fix_path === O.path)
    && (!O.queued || (O.queued === 'yes') === (r.last_action_status === 'QUEUED')) && (!S.q || [r.receipt_id, r.decree_number, r.national_id].includes(S.q)) && (!S.min || Number(r.bill_value) >= Number(S.min)));
  const shown = () => { const c = typeCounts(); return filtered().sort((a, b) => SORTS[O.sort][1](a, b, c)); };
  const pageRows = () => slicePage(shown(), S.page, S.size);
  const sel = (id, map, cur, all) => `<select data-of="${id}"><option value="">${all}</option>${Object.entries(map).map(([k, v]) => `<option value="${k}" ${k === cur ? 'selected' : ''}>${v}</option>`).join('')}</select>`;
  function oldHtml() {
    const list = shown(), rows = pageRows(), count = {};
    O.rows.forEach(r => r.labels.forEach(l => count[l] = (count[l] || 0) + 1));
    const labelNames = Object.fromEntries(Object.entries(OL).filter(([k]) => count[k]).sort((a, b) => count[b[0]] - count[a[0]]).map(([k, v]) => [k, `${v} (${n(count[k])})`]));
    const tc = typeCounts(), types = Object.keys(tc).sort((a, b) => tc[b] - tc[a]);
    const chips = `<div class="rb-panel"><b>${isNew() ? 'الحساب الجديد' : 'الحساب القديم'} - فواتير تحتاج إصلاح: نوع الرفض (آخر ملاحظة فقط)</b><div class="rb-tools" style="margin-top:8px">${[['', 'الكل', O.rows.length], ...types.map(t => [t, names()[t] || t, tc[t]])].map(([k, v, c]) => `<button data-type="${k}" class="${O.type === k ? 'on' : ''}">${v} (${n(c)})</button>`).join('')}</div></div>`;
    return (isNew() ? '' : runHtml()) + chips + `<div class="rb-panel"><div class="rb-tools">${sel('sort', Object.fromEntries(Object.entries(SORTS).map(([k, v]) => [k, v[0]])), O.sort, 'ترتيب')}${isNew() ? sel('state', Object.fromEntries(Object.entries(ST).filter(([k]) => !DONE.includes(k)).map(([k, v]) => [k, v[0]])), O.state, 'كل الحالات') : sel('label', labelNames, O.label, 'كل أسباب الرفض') + sel('kind', DK, O.kind, 'كل أنواع القرارات') + sel('path', FP, O.path, 'كل مسارات الإصلاح') + sel('queued', { yes: 'في قائمة الإصلاح', no: 'ليست في القائمة' }, O.queued, 'الكل')}</div>
      <div class="rb-tools" style="margin:8px 0"><b>المحدد: ${n(O.picked.size)}</b><button data-act="all">تحديد كل النتائج (${n(list.length)})</button><button data-act="none">إلغاء التحديد</button>${isNew() ? '' : '<button data-act="preview">معاينة إصلاح التكرار</button><button data-act="apply">تنفيذ الإصلاح</button><button data-act="cancel">إزالة من القائمة</button>'}<button data-act="export">تصدير المحدد</button></div>
      ${tbl([`<input type="checkbox" data-pageall ${rows.length && rows.every(r => O.picked.has(r.receipt_id)) ? 'checked' : ''}>`, 'الفاتورة', 'القرار', 'المريض', 'القيمة', 'نوع الرفض', ...(isNew() ? ['الحالة'] : ['كل الأسباب بالملاحظة', 'نوع القرار', 'الإجراء']), 'آخر سبب رفض'], rows.map(r => tr([`<input type="checkbox" data-pick="${esc(r.receipt_id)}" ${O.picked.has(r.receipt_id) ? 'checked' : ''}>`, `<a href="#" data-open="${esc(r.receipt_id)}">${esc(r.receipt_id)}</a>`, esc(r.decree_number), esc(r.patient_name), n(r.bill_value), `<b>${esc(names()[r.refusal_type] || r.refusal_type)}</b>`, ...(isNew() ? [badge(r.state)] : [r.labels.map(l => esc(OL[l] || l)).join('، '), `<span title="${esc(r.decree_text || '')}">${esc(DK[r.decree_kind])}</span>`, esc(queueText(r))]), esc(r.latest_note)])))}
      <div class="rb-tools"><button data-old="-1" ${S.page ? '' : 'disabled'}>السابق</button><span>${n(list.length)} نتيجة · صفحة ${S.page + 1}</span><button data-old="1" ${hasNext(S.page, S.size, list.length) ? '' : 'disabled'}>التالي</button></div></div>`;
  }
  const redraw = () => { $('rbBody').innerHTML = oldHtml(); };
  async function loadOld(account = O.account) {
    if (account !== O.account) Object.assign(O, { account, state: '', type: '', label: '', kind: '', path: '', queued: '', picked: new Set() });
    if (account === 'old') {
      O.rows = await every('rbrm_old?select=*&order=receipt_id');
      O.queue = Object.fromEntries((await every('rbrm_fix_log?select=receipt_id,message&status=eq.QUEUED&order=id')).map(x => [x.receipt_id, x]));
      O.run = await lastRun();
    }
    else O.rows = (await every(`rbrm_bills?select=receipt_id,decree_number,national_id,state,latest_note,category:site->>category,value:site->>value,patient_name:site->>patient_name&or=(site->>account.is.null,site->>account.eq.new)&state=not.in.(${DONE})&order=receipt_id`))
      .map(r => ({ ...r, bill_value: Number(r.value || 0), labels: [], refusal_type: newType(r.category, r.latest_note) })); const ids = new Set(O.rows.map(r => r.receipt_id)); O.picked = new Set([...O.picked].filter(i => ids.has(i))); }
  const FN = API.replace('rest/v1/', 'functions/v1/trigger-rbrm-run');
  const RS = { requested: 'في انتظار البدء', running: 'جار التنفيذ', done: 'اكتمل', error: 'توقف بخطأ' };
  const active = x => x && (x.status === 'requested' || x.status === 'running');
  const lastRun = async () => { try { return (await get('rbrm_runs?select=*&order=id.desc&limit=1'))[0]; } catch (e) { return null; } };
  const queueText = r => { const q = O.queue?.[r.receipt_id]; if (!q) return r.last_action_status === 'QUEUED' ? '—' : FS[r.last_action_status] || '—';
    const m = String(q.message || ''); return !m ? 'بانتظار المعاينة' : m.startsWith('DRY_RUN_WOULD_FIX') ? 'جاهز للتنفيذ' : m; };
  function runHtml() {
    const x = O.run; if (!x) return '';
    return `<div class="rb-panel"><b>آخر تشغيل: ${x.mode === 'apply' ? 'تنفيذ' : 'معاينة'} · ${RS[x.status]}</b> ${n(x.processed)} من ${n(x.total)} ${bar(x.total ? x.processed / x.total * 100 : 0, x.status === 'error' ? '#dc2626' : '#16a34a')}<small>${Object.entries(x.stats || {}).map(([k, v]) => `${esc(k)}: ${n(v)}`).join(' · ')} ${x.error ? esc(x.error) : ''}</small></div>`;
  }
  /* live tracking while a run is active */
  let timer = null;
  function watchRun() {
    clearTimeout(timer); if (!active(O.run)) return;
    timer = setTimeout(async () => {
      try {
        if (!$(SEC) || S.tab !== 'old') return;
        const x = await lastRun(); if (!x) return watchRun();
        O.run = x; if (!active(x)) await loadOld('old');
        redraw(); watchRun();
      } catch (e) { watchRun(); }
    }, 6000);
  }
  async function oldAction(act) {
    const chosen = O.rows.filter(r => O.picked.has(r.receipt_id));
    if (act === 'all') { shown().forEach(r => O.picked.add(r.receipt_id)); return redraw(); }
    if (act === 'none') { O.picked.clear(); return redraw(); }
    if (!chosen.length) return alert('لم يتم تحديد أي فاتورة');
    if (act === 'export') return save(chosen.map(r => ({ receipt_id: r.receipt_id, decree_number: r.decree_number, national_id: r.national_id, patient_name: r.patient_name, bill_value: r.bill_value, last_reason: r.latest_note, refusal_type: names()[r.refusal_type] || r.refusal_type, categories: r.labels.map(l => OL[l] || l).join(' | '), decree_kind: DK[r.decree_kind], decree_text: r.decree_text })), `${O.account}_refusals_selected.xlsx`);
    if (act === 'preview' || act === 'apply') {
      const list = chosen.filter(r => act === 'preview' ? isDup(r) : String(O.queue[r.receipt_id]?.message || '').startsWith('DRY_RUN_WOULD_FIX'));
      if (!list.length) return alert(act === 'preview' ? 'لا يوجد ضمن المحدد فواتير بتحليل مكرر' : 'لا توجد ضمن المحدد فواتير لها معاينة ناجحة');
      if (list.length > MAX_PER_RUN) return alert('الحد الأقصى 500 فاتورة في المرة الواحدة');
      if (act === 'apply' && !confirm(`سيتم تعديل ${list.length} فاتورة على موقع المجالس الطبية فعلياً. هل راجعت المعاينة؟`)) return;
      const res = await fetch(FN, { method: 'POST', headers: { ...w.getHeaders(), 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: act, receipts: list.map(r => r.receipt_id) }) });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) alert(out.error || `HTTP ${res.status}`);
    }
    if (act === 'cancel') {
      const ids = chosen.filter(r => r.last_action_status === 'QUEUED').map(r => r.receipt_id);
      if (!ids.length || !confirm(`إزالة ${ids.length} فاتورة من القائمة؟`)) return;
      for (let i = 0; i < ids.length; i += 200) await api(`rbrm_fix_log?status=eq.QUEUED&receipt_id=in.(${ids.slice(i, i + 200).join(',')})`, { method: 'PATCH', body: '{"status":"CANCELLED"}' });
    }
    await loadOld(); redraw(); watchRun();
  }
  function oldEvents(root) {
    root.addEventListener('change', e => {
      if (!['old', 'new'].includes(S.tab)) return; const x = e.target.dataset;
      if (x.of) { O[x.of] = e.target.value || (x.of === 'sort' ? 'type' : ''); S.page = 0; }
      else if (x.pick) { e.target.checked ? O.picked.add(x.pick) : O.picked.delete(x.pick); }
      else if (x.pageall !== undefined) pageRows().forEach(r => e.target.checked ? O.picked.add(r.receipt_id) : O.picked.delete(r.receipt_id));
      else return;
      redraw();
    });
    root.addEventListener('click', e => {
      if (!['old', 'new'].includes(S.tab)) return; const x = e.target.dataset;
      if (x.type !== undefined) { O.type = x.type; S.page = 0; redraw(); }
      else if (x.act) oldAction(x.act).catch(err => alert(err.message));
      else if (x.old) { S.page += Number(x.old); redraw(); }
      else if (x.open) { e.preventDefault(); detail(x.open).catch(fail); }
    });
  }
  /* ───── fix history: every queued / executed action with before and after ───── */
  const FS = { QUEUED: 'في الانتظار', DONE: 'تم', FAILED: 'فشل', SKIPPED: 'لم يعدل', CANCELLED: 'ملغي' };
  const H = { status: '', sort: 'new', rows: [], page: 0 };
  const diff = x => x.value_after == null || x.value_before == null ? 0 : Number(x.value_after) - Number(x.value_before);
  const HS = { new: ['الأحدث', (a, b) => b.id - a.id], diff: ['أكبر فرق في القيمة', (a, b) => diff(a) - diff(b)], status: ['الحالة', (a, b) => a.status.localeCompare(b.status) || b.id - a.id] };
  const historyRows = () => H.rows.filter(x => !H.status || x.status === H.status).sort(HS[H.sort][1]);
  const linesHtml = (title, list) => !list?.length ? '' : `<b>${title}</b>${tbl(['الخدمة', 'الكمية', 'القيمة', 'التاريخ'], list.map(l => tr([esc(l.name), n(l.qty), n(l.cost), esc(l.date)])))}`;
  function historyHtml() {
    H.page = Math.min(H.page, pagesOf(historyRows().length, S.size) - 1); const list = historyRows(), count = s => H.rows.filter(x => x.status === s).length, done = H.rows.filter(x => x.status === 'DONE');
    return `<div class="rb-panel">${kv({ ...Object.fromEntries(Object.entries(FS).map(([k, v]) => [v, n(count(k))])), 'فرق قيمة الفواتير المنفذة': n(done.reduce((s, x) => s + diff(x), 0)) })}
      <div class="rb-tools" style="margin:8px 0">${sel('hstatus', FS, H.status, 'كل الحالات')}${sel('hsort', Object.fromEntries(Object.entries(HS).map(([k, v]) => [k, v[0]])), H.sort, 'ترتيب')}<button data-hexport>تصدير</button></div>
      ${tbl(['الفاتورة', 'القرار', 'الحالة', 'قبل', 'بعد', 'الوقت', 'النتيجة', 'التفاصيل'], slicePage(list, H.page, S.size).map(x => tr([esc(x.receipt_id), esc(x.decree_number), esc(FS[x.status] || x.status), x.value_before == null ? '—' : n(x.value_before), x.value_after == null ? '—' : n(x.value_after), esc(new Date(x.done_at || x.queued_at).toLocaleString('en-GB')), esc(x.message),
        `<details><summary>عرض</summary>${x.status === 'QUEUED' && x.preview ? '<b>معاينة (لم ينفذ بعد)</b>' : ''}${(x.changes || x.preview?.changes || []).map(c => `<div class="rb-note">${esc(c.Action)} · ${esc(c.Status)} · ${esc(c.Item)}<br>قبل: ${esc(c.Before)}<br>بعد: ${esc(c.After)}<br>${esc(c.Detail)}</div>`).join('')}${linesHtml('البنود قبل', x.lines_before || x.preview?.lines)}${linesHtml('البنود بعد', x.lines_after)}</details>`])))}${pagerHtml('hist', H.page, list.length)}</div>`;
  }
  /* ───── repricing: start from the app, permanent record, investigation of every bill, value per SUBMISSION period ───── */
  const P = { account: 'new', grain: 'month', q: '', month: '', status: '', reason: '', variance: false, sort: 'reduction', asc: false, rows: [], picked: new Set(), page: 0 };
  const RST = { NONE: 'لم تُعالَج', QUEUED: 'في انتظار التنفيذ', PREVIEWED: 'جاهزة للتنفيذ', DONE: 'تم التسعير', PARTIAL: 'تم جزئياً', FAILED: 'فشل', CHECK: 'تحتاج مراجعة', SKIPPED: 'لم تعدل', CANCELLED: 'ملغاة', CONFIRMED: 'مسعّرة بالموقع (لا إجراء)' };
  const RSC = { NONE: '#64748b', QUEUED: '#2563eb', PREVIEWED: '#d97706', DONE: '#16a34a', PARTIAL: '#ea580c', FAILED: '#dc2626', CHECK: '#7c3aed', SKIPPED: '#475569', CANCELLED: '#94a3b8', CONFIRMED: '#0d9488' };
  const STUCK = ['SKIPPED', 'PARTIAL', 'FAILED', 'CHECK'];
  /* why a bill is not (fully) repriced: [short label, what it means, what to do]. The worker stores the code on every attempt (reason_code). */
  const RSN = {
    NONE: ['لم تُعالَج بعد', 'لم تُشغَّل عليها أي محاولة.', 'حددها ونفّذ «تنفيذ التسعير مباشرة».'],
    QUEUED: ['بانتظار التنفيذ', 'في طابور التشغيل.', 'انتظر انتهاء التشغيل الجاري.'],
    READY: ['جاهزة للتنفيذ', 'المعاينة سليمة ولم تُنفَّذ بعد.', 'حددها ونفّذ.'],
    REPRICED: ['تم التسعير', 'عُدّلت بنود الفاتورة على الموقع وتم التحقق.', '—'],
    AMBIGUOUS_NAME: ['اسم غير محدد', 'بنود موجودة بقائمة 2017 لكن سطرين أو أكثر بالموقع بنفس السعر الحالي وسعرهم الجديد مختلف (مثل الكوليسترول 25 و LDL 40)، ولا يعرف التطبيق أي سطر يخص أي بند. لم يخمّن حتى لا يضع سعراً خاطئاً.', 'نفّذ rbrm_reprice_ambiguity.sql (الجزء ب يعرض، الجزء ج يضيف اسم كل بند) ثم أعد التنفيذ. أو استعلم rbrm_reprice_ambiguities.'],
    ITEM_NOT_FOUND: ['البند غير موجود بالفاتورة', 'لم يجد التطبيق بالموقع سطراً مطابقاً (اسم/تاريخ/كمية) لبند مسجل.', 'افتح الفاتورة وقارن بنود الموقع؛ قد يكون سُعِّر يدوياً أو اختلف الاسم.'],
    PRICE_MISMATCH: ['سعر الموقع يختلف عن المسجل', 'سعر البند بالموقع ليس السعر الذي سجله التطبيق فلم يُغيَّر.', 'راجع السعر الفعلي بالموقع، ثم نفّذ إن كان سليماً.'],
    EDIT_FAILED: ['فشل تعديل الموقع', 'رفض الموقع حفظ التعديل أو انقطع الاتصال.', 'أعد المحاولة؛ إن تكرر راجع رسالة المحاولة.'],
    NOT_VERIFIED: ['عُدِّل ولم يتأكد', 'تم إرسال التعديل لكن القراءة بعده لم تؤكده.', 'افتح الفاتورة بالموقع وتأكد من القيم.'],
    UNEXPECTED_CHANGES: ['تغييرات غير متوقعة', 'تغيرت بنود أخرى غير التي تُسعَّر أثناء التنفيذ.', 'راجع البنود قبل/بعد في المحاولة.'],
    CHANGED_SINCE_RECORDED: ['تغيّرت عما سجله التطبيق', 'الفاتورة على الموقع تختلف عما سجله التطبيق، فلم يُعدَّل شيء وحُفظت حالتها الفعلية.', 'راجع البنود الفعلية ثم نفّذ إن كانت سليمة.'],
    ALREADY_AT_NEW_PRICE: ['مسعّرة بالموقع (لا إجراء)', 'كل بنود الفاتورة المسجلة ظاهرة بالموقع بسعر 2017 بالفعل، فلم يُعدَّل شيء. حالتها «تحتاج إعادة تسعير» بالتطبيق لأن الرصد لم يُعد قراءتها بعد التسعير.', 'لا تعديل مطلوب. الرصد يحدّث حالتها تلقائياً (يومياً 03:23 UTC)، أو شغّل «Refused bills repricing monitor» يدوياً بـ dry_run = false و limit = 0. راجع جدول «قراءة الرصد» بالأسفل.'],
    ABOVE_LIST_NOT_RECORDED: ['بنود أعلى من القائمة لم تُسجَّل', 'الموقع فيه بنود أسعارها أعلى من قائمة 2017، لكن التطبيق لم يسجلها كبنود للتسعير.', 'شغّل الرصد لتسجيل البنود، ثم نفّذ.'],
    ITEMS_NOT_IN_2017_LIST: ['بنود خارج قائمة 2017', 'الفاتورة مرفوضة للتسعير لكن بنودها غير موجودة بالقائمة فلا يمكن تسعيرها تلقائياً.', 'أضف البنود للقائمة (الأسعار) أو سعّر يدوياً.'],
    ALREADY_AT_OR_BELOW_LIST: ['كل البنود ضمن القائمة', 'لا يوجد بند يتجاوز قائمة 2017 بالموقع؛ السبب الحقيقي للرفض غالباً ليس السعر أو سُعِّرت يدوياً.', 'راجع ملاحظة المراجع بالفاتورة.'],
    SITE_BILL_EMPTY: ['لم تُقرأ بنود من الموقع', 'صفحة الفاتورة لم تعرض بنوداً.', 'افتح الفاتورة بالموقع للتأكد.'],
    MONITOR_HAS_NO_ITEMS: ['الرصد لم يقرأ بنود الفاتورة', 'لا توجد بنود مخزنة من قراءة الرصد لهذه الفاتورة، فلا يمكن مقارنتها بقائمة 2017.', 'شغّل الرصد لقراءتها ثم أعد المحاولة.'],
    NO_LINES_RECORDED: ['لا بنود مسجلة', 'لا توجد بنود للتسعير ولم تتم المقارنة بالقائمة.', 'أعد التنفيذ بعد تحميل قائمة الأسعار.'],
    UNUSABLE_LINE: ['بند غير صالح', 'كمية أو سعر بند مسجل غير صالح للتسعير الآمن.', 'صحّح البند أو سعّره يدوياً.'],
    NOT_OUTSTANDING: ['لم تعد تحتاج تسعير', 'حالة الفاتورة بالتطبيق لم تعد «تحتاج إعادة تسعير».', '—'],
    NO_RESULT: ['بدون نتيجة', 'لم يُنتج التشغيل أي نتيجة للبنود.', 'أعد المحاولة.'],
    LEGACY_NO_LINES: ['لا بنود مسجلة (لم تُشخَّص)', 'محاولة قديمة: «لا بنود أعلى من قائمة 2017». لم يُسجَّل السبب الحقيقي وقتها.', 'أعد «تنفيذ التسعير مباشرة»: سيقرأ التطبيق الفاتورة ويحدد السبب.'],
    LEGACY_ISSUES: ['بنود لم تُسعَّر (السبب غير مسجل)', 'محاولة قديمة بها بنود لم تُسعَّر.', 'افتح الفاتورة لترى البنود أو أعد التنفيذ.'],
    LEGACY_OTHER: ['سبب غير مسجل', 'محاولة قديمة بلا سبب مسجل.', 'أعد التنفيذ.']
  };
  const RSK = { ALREADY_AT_NEW_PRICE: '#0d9488', REPRICED: '#16a34a', READY: '#d97706', QUEUED: '#2563eb', NONE: '#64748b' };
  const rsnLabel = k => (RSN[k] || [k])[0];
  const rsnBadge = k => k ? `<span class="rb-badge" style="--c:${RSK[k] || (/^LEGACY/.test(k) ? '#64748b' : '#dc2626')}" title="${esc((RSN[k] || [])[2] || '')}">${esc(rsnLabel(k))}</span>` : '—';
  const stBadge = s => `<span class="rb-badge" style="--c:${RSC[s || 'NONE'] || '#64748b'}">${esc(RST[s || 'NONE'] || s)}</span>`;
  const legacyReason = j => { const m = String(j.message || ''); if (m.startsWith('⚠')) return 'CHANGED_SINCE_RECORDED'; if (j.status === 'QUEUED') return 'QUEUED'; if (j.status === 'PREVIEWED') return 'READY'; if (j.status === 'DONE') return 'REPRICED';
    if (j.status === 'SKIPPED' && /ALL_OK/.test(m)) return 'ALREADY_AT_NEW_PRICE'; if (/no lines above/.test(m)) return 'LEGACY_NO_LINES'; if (j.status === 'PARTIAL' || /issue/.test(m)) return 'LEGACY_ISSUES'; return 'LEGACY_OTHER'; };
  const reasonOf = j => !j ? 'NONE' : j.reason_code || legacyReason(j);
  /* a bill whose lines the site already shows at the 2017 price is not "not repriced": it needs no action (the monitor refreshes its state) */
  const effSt = j => !j ? 'NONE' : j.status === 'SKIPPED' && reasonOf(j) === 'ALREADY_AT_NEW_PRICE' ? 'CONFIRMED' : j.status;
  const money = v => v == null ? '—' : n(v);
  const GAP = 0.5;                                                   // |recorded drop − actual drop| above this is flagged for a look
  const PSORT = { receipt: r => Number(r.receipt_id), decree: r => r.decree_number, submitted: r => r.submitted, v23: r => Number(r.value_2023), v17: r => Number(r.value_2017), rec: r => r.rec,
    status: r => r.st, reason: r => rsnLabel(r.reason), act: r => r.act, gap: r => r.gap, attempts: r => r.attempts, updated: r => r.updated };
  const cmpNull = (a, b) => a == null || a === '' ? (b == null || b === '' ? 0 : 1) : b == null || b === '' ? -1 : null;
  const pBase = () => P.rows.filter(r => (!P.month || r.submitted.startsWith(P.month)) && (!P.q || [r.receipt_id, r.decree_number, r.national_id].some(v => String(v).includes(P.q))));
  const pShown = () => {
    const f = pBase().filter(r => (!P.status || (P.status === 'STUCK' ? STUCK.includes(r.st) : r.st === P.status)) && (!P.reason || r.reason === P.reason) && (!P.variance || (r.gap != null && Math.abs(r.gap) > GAP)));
    const key = PSORT[P.sort] || PSORT.rec, dir = P.asc ? 1 : -1;
    return f.sort((a, b) => { const x = key(a), y = key(b), z = cmpNull(x, y); if (z !== null) return z;
      return (typeof x === 'number' && typeof y === 'number' ? x - y : byText(x, y)) * dir || Number(b.receipt_id) - Number(a.receipt_id); });
  };
  const opts = (map, cur) => Object.entries(map).map(([k, v]) => `<option value="${k}" ${k === cur ? 'selected' : ''}>${v}</option>`).join('');
  const thS = (label, key) => `<span data-rsort="${key}">${label}${P.sort === key ? (P.asc ? ' ▲' : ' ▼') : ''}</span>`;
  const chip = (attr, val, label, count, on, c) => `<button class="rb-chip ${on ? 'on' : ''}" ${attr}="${val}" style="--c:${c || '#1e40af'}">${label} <b>${n(count)}</b></button>`;
  async function repriceHtml() {
    const acc = P.account === 'old' ? 'site->>account=eq.old' : 'or=(site->>account.is.null,site->>account.eq.new)';
    const [bills, jobs, runs, per] = await Promise.all([
      every(`rbrm_bills?select=receipt_id,decree_number,national_id,value_2023,value_2017,reduction,submitted:site->>registered_at&state=eq.OUTSTANDING&${acc}&order=receipt_id`),
      every('rbrm_reprice_bills?select=id,receipt_id,run_id,status,message,reason_code,value_before,value_after,lines_repriced,lines_issues,done_at,queued_at&order=id'),
      get('rbrm_reprice_runs?select=*&order=id.desc&limit=1'),
      api('rpc/rbrm_reprice_period', { method: 'POST', body: JSON.stringify({ p_grain: P.grain, p_account: P.account }) }).then(r => r.json())]);
    const last = {}, tries = {}; jobs.forEach(j => { last[j.receipt_id] = j; tries[j.receipt_id] = (tries[j.receipt_id] || 0) + 1; });
    P.rows = bills.map(b => { const job = last[b.receipt_id], rec = Number(b.reduction || 0),
      act = job && job.value_before != null && job.value_after != null && ['DONE', 'PARTIAL', 'PREVIEWED'].includes(job.status) ? Number(job.value_before) - Number(job.value_after) : null;
      return { ...b, receipt_id: String(b.receipt_id), submitted: String(b.submitted || '').slice(0, 10), job, attempts: tries[b.receipt_id] || 0, rec, act, gap: act == null ? null : act - rec, reason: reasonOf(job), st: effSt(job), updated: job?.done_at || job?.queued_at || '' }; });
    const base = pBase(), list = pShown(), run = runs[0], cnt = k => base.filter(r => r.st === k).length, stuck = base.filter(r => STUCK.includes(r.st)).length;
    const ready = cnt('PREVIEWED'), flagged = base.filter(r => String(r.job?.message || '').startsWith('⚠')).length, varN = base.filter(r => r.gap != null && Math.abs(r.gap) > GAP).length;
    const byReason = {}; base.filter(r => !P.status || (P.status === 'STUCK' ? STUCK.includes(r.st) : r.st === P.status)).forEach(r => { byReason[r.reason] = (byReason[r.reason] || 0) + 1; });
    P.page = Math.min(P.page, pagesOf(list.length, S.size) - 1);
    const sumAct = list.reduce((s, r) => s + (r.act || 0), 0), sumRec = list.filter(r => r.act != null).reduce((s, r) => s + r.rec, 0);
    return `<div class="rb-panel"><div class="rb-tools"><select data-p="account">${opts({ new: 'الحساب الجديد', old: 'الحساب القديم' }, P.account)}</select>
      <label>شهر التقديم <input type="month" data-p="month" value="${P.month}"></label><input data-p="q" placeholder="فاتورة / قرار / رقم قومي" value="${esc(P.q === '' ? '' : P.q)}">
      <select data-p="reason"><option value="">كل الأسباب</option>${Object.keys(byReason).sort((a, b) => byReason[b] - byReason[a]).map(k => `<option value="${esc(k)}" ${P.reason === k ? 'selected' : ''}>${esc(rsnLabel(k))} (${n(byReason[k])})</option>`).join('')}</select>
      <label><input type="checkbox" data-pv ${P.variance ? 'checked' : ''}> فرق بين المسجل والفعلي فقط (${n(varN)})</label></div>
      <div class="rb-tools" style="margin:8px 0">${chip('data-pst', '', 'الكل', base.length, !P.status, '#1e40af')}${chip('data-pst', 'STUCK', 'العالقة (لم تكتمل)', stuck, P.status === 'STUCK', '#dc2626')}
        ${['NONE', 'QUEUED', 'PREVIEWED', 'DONE', 'CONFIRMED', 'PARTIAL', 'SKIPPED', 'FAILED', 'CHECK'].map(k => chip('data-pst', k, RST[k], cnt(k), P.status === k, RSC[k])).join('')}</div>
      <div class="rb-tools" style="margin:8px 0"><b>المحدد: ${n(P.picked.size)}</b><button data-rp="all">تحديد كل النتائج (${n(list.length)})</button><button data-rp="ready">تحديد الجاهزة (${n(ready)})</button><button data-rp="flagged">تحديد المُعلَّمة ⚠ (${n(flagged)})</button><button data-rp="stuck">تحديد العالقة (${n(stuck)})</button><button data-rp="none">إلغاء</button><button data-rp="preview">1) معاينة</button><button data-rp="apply">تنفيذ التسعير مباشرة</button><button data-rp="refresh">تحديث</button><button data-rp="exportview">تصدير القائمة الحالية</button><button data-rp="export">تصدير سجل التسعير</button></div>
      <div class="rb-note">«تنفيذ التسعير مباشرة»: يفحص كل فاتورة على الموقع أولاً؛ إن كانت كما سجلها التطبيق تُسعَّر فوراً، وإن اختلف أي بند <b>لا يُعدَّل شيء فيها</b> وتُعلَّم ⚠ مع حالتها الفعلية. الفواتير العالقة: اضغط رقم الفاتورة (أو 🔍) لترى سبب تعثرها، وكل محاولة عليها، وبنودها كما قرأها التطبيق من الموقع. «تحديد العالقة» ثم «تنفيذ» يعيد المحاولة ويُسجِّل السبب الفعلي. · في النتائج: مجموع الانخفاض الفعلي ${n(sumAct)} مقابل المسجل ${n(sumRec)} للفواتير المقروءة.</div>
      ${run ? `<div class="rb-note">آخر تشغيل #${run.id} (${run.mode}): ${run.status} · ${run.processed}/${run.total} ${esc(run.error || '')} · <a href="#" data-gohist="${run.id}">فتح هذا التشغيل في السجل</a></div>` : ''}
      ${tbl(['', thS('الفاتورة', 'receipt'), thS('القرار', 'decree'), thS('تاريخ التقديم', 'submitted'), thS('قبل', 'v23'), thS('بعد', 'v17'), thS('الفرق المسجل', 'rec'), thS('الحالة', 'status'), thS('السبب', 'reason'),
        'القيمة بالموقع قبل ← بعد', thS('الانخفاض الفعلي', 'act'), thS('فرق عن المسجل', 'gap'), thS('محاولات', 'attempts'), thS('آخر تحديث', 'updated'), ''], slicePage(list, P.page, S.size).map(r => { const j = r.job || {};
        return tr([`<input type="checkbox" data-rpick="${esc(r.receipt_id)}" ${P.picked.has(r.receipt_id) ? 'checked' : ''}>`, `<a href="#" data-inv="${esc(r.receipt_id)}">${esc(r.receipt_id)}</a>`, esc(r.decree_number), esc(r.submitted), n(r.value_2023), n(r.value_2017), n(r.rec),
          stBadge(r.st), rsnBadge(r.reason), j.value_before == null ? '—' : `${money(j.value_before)} ← ${money(j.value_after)}`, r.act == null ? '—' : n(r.act),
          r.gap == null ? '—' : `<span style="color:${Math.abs(r.gap) > GAP ? '#b45309' : '#64748b'}">${n(r.gap)}</span>`, n(r.attempts), r.updated ? esc(new Date(r.updated).toLocaleString('en-GB')) : '—', `<button data-inv="${esc(r.receipt_id)}" title="فحص الفاتورة">🔍</button>`]); }))}
      ${pagerHtml('rp', P.page, list.length)}</div>
      <div class="rb-panel"><h3>الانخفاض حسب فترة تقديم الفاتورة</h3><select data-p="grain">${opts({ day: 'يوم', week: 'أسبوع', month: 'شهر', quarter: 'ربع سنة', year: 'سنة' }, P.grain)}</select>
      ${tbl(['الفترة', 'فواتير مسعّرة', 'قبل', 'بعد', 'الانخفاض', '%', 'فواتير متبقية', 'انخفاض متوقع'], per.map(x => tr([day(x.period), n(x.bills), n(x.value_before), n(x.value_after), n(x.value_drop), n(x.drop_pct), n(x.pending_bills), n(x.pending_drop)])))}</div>`;
  }
  const pRedraw = () => repriceHtml().then(h => { if (S.tab === 'reprice') $('rbBody').innerHTML = h; }).catch(fail);
  async function triggerReprice(mode, account, ids) {
    const res = await fetch(API.replace('rest/v1/', 'functions/v1/trigger-rbrm-reprice'), { method: 'POST', headers: { ...w.getHeaders(), 'Content-Type': 'application/json' }, body: JSON.stringify({ mode, account, receipts: ids }) });
    if (!res.ok) throw new Error(await res.text());
  }
  async function pAction(act) {
    if (act === 'all') pShown().forEach(r => P.picked.add(r.receipt_id));              // every result, on every page: no 500 limit
    else if (act === 'flagged') {
      const f = pShown().filter(r => String(r.job?.message || '').startsWith('⚠')); f.forEach(r => P.picked.add(r.receipt_id));
      if (!f.length) alert('لا توجد فواتير مُعلَّمة ⚠ في النتائج.');
    }
    else if (act === 'stuck') {
      const f = pShown().filter(r => STUCK.includes(r.st)); f.forEach(r => P.picked.add(r.receipt_id));
      if (!f.length) alert('لا توجد فواتير عالقة في النتائج.');
    }
    else if (act === 'ready') {
      const ready = pShown().filter(r => r.job?.status === 'PREVIEWED'); ready.forEach(r => P.picked.add(r.receipt_id));
      if (!ready.length) alert('لا توجد فواتير جاهزة للتنفيذ بعد: لم تتم معاينة أي فاتورة (أو المعاينة لم تكتمل).\nيمكنك الضغط «تنفيذ التسعير مباشرة» دون معاينة.');
    }
    else if (act === 'none') P.picked.clear();
    else if (act === 'export') return save(await every('rbrm_reprice_report?select=*&order=bill_id,line_no'), 'repricing_record.xlsx');
    else if (act === 'exportview') return save(pShown().map(r => ({ receipt_id: r.receipt_id, decree_number: r.decree_number, national_id: r.national_id, submitted: r.submitted, value_2023: r.value_2023, value_2017: r.value_2017, recorded_drop: r.rec,
      status: RST[r.st], reason: rsnLabel(r.reason), reason_code: r.reason, site_value_before: r.job?.value_before, site_value_after: r.job?.value_after, actual_drop: r.act, gap: r.gap, attempts: r.attempts, updated: r.updated, message: r.job?.message })), 'repricing_list.xlsx');
    else if (act === 'preview' || act === 'apply') {
      const byId = new Map(P.rows.map(r => [r.receipt_id, r]));
      const ids = [...P.picked].filter(id => { const r = byId.get(id); return r && (act === 'preview' ? true : r.job?.status !== 'DONE'); });
      if (!ids.length) return alert(act === 'apply' ? 'حدد فواتير لم يتم تسعيرها بعد' : 'حدد فواتير');
      if (ids.length > REPRICE_MAX) return alert(`بحد أقصى ${n(REPRICE_MAX)} فاتورة في المرة`);
      if (act === 'apply' && !confirm(`تسعير ${n(ids.length)} فاتورة على موقع SMC مباشرة؟\nكل فاتورة تُفحص أولاً: التي تختلف عما سجله التطبيق لن تُعدَّل وتُعلَّم ⚠ للمراجعة. وكل فاتورة لا تُسعَّر يُسجَّل سبب ذلك.`)) return;
      if (act === 'preview' && ids.length > 500 && !confirm(`معاينة ${n(ids.length)} فاتورة؟ (لا تغير شيئاً على الموقع)`)) return;
      await triggerReprice(act, P.account, ids);
    }
    await pRedraw();
  }
  function repriceEvents(root) {
    root.addEventListener('change', e => {
      if (S.tab !== 'reprice') return; const x = e.target.dataset;
      if (x.rpick) e.target.checked ? P.picked.add(x.rpick) : P.picked.delete(x.rpick);
      else if (x.pv !== undefined) { P.variance = e.target.checked; P.page = 0; }
      else if (x.p) { P[x.p] = e.target.value; P.page = 0; if (x.p === 'account') { P.picked.clear(); P.status = P.reason = ''; } }
      else return;
      pRedraw();
    });
    root.addEventListener('click', e => {
      const inv = e.target.closest('[data-inv]'); if (inv) { e.preventDefault(); investigate(inv.dataset.inv).catch(x => alert(x.message)); return; }
      const gh = e.target.closest('[data-gohist]'); if (gh) { e.preventDefault(); HV.src = 'reprice'; HV.run = gh.dataset.gohist; HV.page = 0; S.tab = 'history'; go(); return; }
      if (S.tab !== 'reprice') return;
      const st = e.target.closest('[data-pst]'); if (st) { P.status = st.dataset.pst; P.reason = ''; P.page = 0; pRedraw(); return; }
      const so = e.target.closest('[data-rsort]'); if (so) { const k = so.dataset.rsort; P.asc = P.sort === k && !P.asc; P.sort = k; P.page = 0; pRedraw(); return; }
      if (e.target.dataset.rp) pAction(e.target.dataset.rp).catch(x => alert(x.message));
    });
  }
  /* ───── investigate ONE bill end to end: diagnosis, every attempt, every line as the site showed it, what the app recorded ───── */
  const VERDICT = { ABOVE_2017_LIST: ['أعلى من قائمة 2017', '#dc2626'], AT_OR_BELOW_2017_LIST: ['ضمن القائمة', '#16a34a'], NOT_IN_2017_LIST: ['غير موجود بالقائمة', '#d97706'], LIST_NOT_LOADED: ['القائمة غير محمّلة', '#64748b'], OUT_OF_SCOPE: ['مستبعد من التسعير', '#64748b'], NOT_A_SERVICE: ['ليس خدمة', '#64748b'] };
  const LS = { REPRICED_OK: ['تم', '#16a34a'], ALREADY_AT_NEW_PRICE: ['بالسعر الجديد بالفعل', '#0d9488'], DRY_RUN_WOULD_REPRICE: ['سيُسعَّر', '#d97706'], PRICE_MISMATCH_NOT_CHANGED: ['السعر مختلف', '#dc2626'],
    ITEM_NOT_FOUND: ['غير موجود', '#dc2626'], AMBIGUOUS_NOT_CHANGED: ['اسم غير محدد', '#dc2626'], REPRICE_FAILED: ['فشل', '#dc2626'], REPRICED_BUT_NOT_VERIFIED: ['لم يتأكد', '#7c3aed'], ...VERDICT };
  const lsBadge = s => { const v = LS[s]; return v ? `<span class="rb-badge" style="--c:${v[1]}">${v[0]}</span>` : esc(s); };
  const PHASE = { preview: 'معاينة', apply: 'تنفيذ', diagnose: 'تشخيص (قراءة الموقع)' };
  const linesTbl = ls => tbl(['#', 'الخدمة (التطبيق)', 'اسم البند بالموقع', 'الكود', 'التاريخ', 'الكمية', 'قبل', 'بعد', 'الفرق', 'الحالة', 'تفصيل'], ls.map(l => tr([n(l.line_no), esc(l.item_name), esc(l.site_item_name), esc(l.item_code), day(l.dispensing_date), n(l.qty), money(l.cost_before), money(l.cost_after),
    l.cost_before == null || l.cost_after == null ? '—' : n(l.cost_before - l.cost_after), lsBadge(l.status), esc(l.detail)])));
  /* the monitor's stored reading of the bill, judged against the 2017 list exactly as the monitor does (names are Arabic; a name claimed by two codes is left out) */
  const cnorm = t => String(t || '').normalize('NFKC').replace(/^[^:：]{2,30}[:：]\s*/, '').replace(/[\u064B-\u0652\u0670\u0640]/g, '').replace(/[إأآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/ؤ/g, 'و').replace(/ئ/g, 'ي').replace(/\s+/g, ' ').trim().toLowerCase();
  /* owner's 2017 decisions: keep in step with rbrm_owner_prices.py in the pipeline repo */
  const OWNER_PRICES = {"كريتانيين بالسيروم": 25, "الكرياتنين بالسيرم": 25, "الكرياتنين بالسيروم": 25, "كرياتنين بالسيرم": 25, "موجات صوتية على الغدة الدرقية\\الرقبة": 260, "موجات صوتية على الغدة الدرقية\\\\الرقبة": 260, "دوبلكس على اوردة الذراع": 260, "موجات صوتية عن طريق المهبل": 240, "دوبلكس على اوردة الساق": 470, "اشعة على الصدر": 120, "ماموجرام على الثديين": 310, "موجات صوتية على الاجزاء الصغيرة": 260, "موجات صوتية على الثدى": 310, "اشعة على اليد /القدم": 120, "بي سي ار": 650, "اشعة على مفصل الركبة": 120, "اشعة مقطعية على الصدر بالصبغة": 1175, "دوبلكس على اوردة وشرايين الرقبة": 1100, "اشعة مقطعية على الصدر والبطن والحوض بالصبغة": 1525, "اشعة مقطعية على المخ بدون صبغة": 250, "تلفزيونيه على الراس والرقبه": 260, "دوبلكس على شرايين الساق": 470, "اشعة على الحوض": 120, "اشعة مقطعية على المخ بالصبغة": 1000, "رسم قلب بالمجهود": 120, "موجات صوتيه على الرحم عن طريق المهبل": 260, "اتش دي ال": 35, "اشعة على الفقرات الصدرية": 120, "اشعة على الفقرات العنقية": 120, "اشعة على الفقرات القطنية": 120, "اشعة على مفصل الحوض": 120, "اشعة مقطعية على القلب بالصبغة": 470, "دهون ثلاثيه": 40, "سي ايه 15.3": 140, "سي ايه ايه": 95, "مزرعة من السائل البلورى من الرئه": 80, "TIBC": 80};
  const OWNER_EXCLUDED = ["عينه صغرى", "جهاز مسح ذرى بوزيترونى", "مسح ذرى بوزيترونى", "اخذ عينه تحت الاشعه", "صبغ مناعى", "بذل نخاع من النسيج"];
  function monitorView(items, cat) {
    const by = new Map(); cat.forEach(c => { const k = cnorm(c.name_ar); by.set(k, (by.get(k) || new Map()).set(c.service_code, c)); });
    Object.entries(OWNER_PRICES).forEach(([name, price]) => by.set(cnorm(name), new Map([['owner', { name_ar: name, price_2017: price }]])));
    const skip = new Set(OWNER_EXCLUDED.map(cnorm));
    const rows = items.map(i => { const qty = Number(i.Quantity) || 1, total = Number(i.Price) || 0, unit = total / qty, ent = by.get(cnorm(i.Item_Name)), e = ent && ent.size === 1 ? [...ent.values()][0] : null;
      return { name: i.Item_Name, qty, total, unit, list: e ? Number(e.price_2017) : null, verdict: skip.has(cnorm(i.Item_Name)) ? 'OUT_OF_SCOPE' : !e ? 'NOT_IN_2017_LIST' : unit > Number(e.price_2017) + 0.05 / qty ? 'ABOVE_2017_LIST' : 'AT_OR_BELOW_2017_LIST' }; });
    return { rows, above: rows.filter(r => r.verdict === 'ABOVE_2017_LIST'), missing: rows.filter(r => r.verdict === 'NOT_IN_2017_LIST') };
  }
  function monitorNote(m, chk, att) {
    if (!m.rows.length) return '<div class="rb-note">لا توجد بنود مخزنة من قراءة الرصد لهذه الفاتورة.</div>';
    const when = chk ? chk.toLocaleString('en-GB') : 'غير معروف', stale = chk && att && chk < att;
    if (m.above.length) return `<div class="rb-note" style="border-color:#dc2626">${stale ? 'قراءة الرصد (' + when + ') أقدم من آخر محاولة، وفيها' : 'الرصد قرأ الفاتورة (' + when + ') وما زال فيها'} <b>${n(m.above.length)}</b> بند أعلى من قائمة 2017 (الصفوف الحمراء).${stale ? ' شغّل الرصد ليعيد قراءتها بعد التسعير.' : ' هذه هي البنود التي تُبقيها «تحتاج إعادة تسعير»؛ إن لم تكن ضمن بنود التسعير المسجلة فهي فجوة رصد.'}</div>`;
    return `<div class="rb-note" style="border-color:#16a34a">آخر قراءة للرصد (${when}): لا يوجد بند أعلى من قائمة 2017${m.missing.length ? '، و' + n(m.missing.length) + ' بند خارج القائمة' : ''}.${stale ? ' هذه القراءة أقدم من آخر محاولة، وسيحدّث الرصد حالة الفاتورة عند تشغيله التالي.' : ''}</div>`;
  }
  async function investigate(rid) {
    const key = encodeURIComponent(rid);
    const safe = p => get(p).catch(() => []);
    const [[b], recLines, att, plines, ev, fix, cat] = await Promise.all([get(`rbrm_bills?receipt_id=eq.${key}`), safe(`rbrm_lines?receipt_id=eq.${key}&order=line_no`),
      get(`rbrm_reprice_attempts?receipt_id=eq.${key}&order=id.desc`).catch(() => get(`rbrm_reprice_bills?select=*&receipt_id=eq.${key}&order=id.desc`)),
      safe(`rbrm_reprice_lines?receipt_id=eq.${key}&order=bill_id.desc,phase,line_no&limit=2000`), safe(`rbrm_events?receipt_id=eq.${key}&order=at.desc`), safe(`rbrm_fix_log?receipt_id=eq.${key}&order=id.desc`), safe('rbrm_catalog?select=service_code,name_ar,price_2017&order=service_code&limit=1000')]);
    if (!b) return alert('الفاتورة غير موجودة في جدول الفواتير');
    const s = b.site || {}, h = s.header || {}, last = att[0], code = reasonOf(last), info = RSN[code] || [code, '', ''], det = last?.reason_detail || {};
    const rec = Number(b.reduction || 0), act = last && last.value_before != null && last.value_after != null ? Number(last.value_before) - Number(last.value_after) : null;
    const monitor = monitorView(s.items || [], cat), lastAt = last ? new Date(last.done_at || last.preview_at || last.queued_at) : null, chkAt = b.checked_at ? new Date(b.checked_at) : null;
    const byBill = {}; plines.forEach(l => (byBill[l.bill_id] = byBill[l.bill_id] || []).push(l));
    const account = (s.account || 'new') === 'old' ? 'old' : 'new';
    const d = document.createElement('div'); d.className = 'rb-draw';
    d.innerHTML = `<div><div class="rb-tools"><button data-close>إغلاق ✕</button><button data-copy>نسخ رقم الفاتورة</button>${b.state === 'OUTSTANDING' ? '<button data-retry>إعادة المحاولة الآن (تنفيذ مباشر)</button>' : ''}<button data-xl>تصدير تقرير هذه الفاتورة</button></div>
      <h2>فاتورة ${esc(b.receipt_id)} ${badge(b.state)} ${last ? stBadge(effSt(last)) : stBadge('NONE')}</h2>
      <div class="rb-panel rb-diag" style="border-right:5px solid ${RSK[code] || (/^LEGACY/.test(code) ? '#64748b' : '#dc2626')}"><h3>التشخيص: ${esc(info[0])}</h3><p>${esc(info[1])}</p><p><b>المطلوب:</b> ${esc(info[2])}</p>
        ${last ? kv({ 'الحالة': RST[effSt(last)] || last.status, 'كود السبب': last.reason_code || '(محاولة قديمة بلا كود)', 'الانخفاض المسجل': n(rec), 'الانخفاض الفعلي بالموقع': act == null ? '—' : n(act), 'الفرق': act == null ? '—' : n(act - rec), 'رسالة آخر محاولة': last.message }) : '<p>لم تُجرَ أي محاولة على هذه الفاتورة.</p>'}
        ${det.lines ? `<div class="rb-note">نتائج البنود: ${Object.entries(det.lines).map(([k, v]) => `${esc((LS[k] || [k])[0])}: ${n(v)}`).join(' · ')}</div>` : ''}</div>
      <div class="rb-panel"><h3>البيانات</h3>${kv({ 'القرار': b.decree_number, 'الرقم القومي': b.national_id, 'الحساب': account === 'old' ? 'القديم' : 'الجديد', 'تاريخ التقديم': day(s.registered_at), 'حالة الموقع': s.status_text, 'رقم المطالبة': s.claim_no, 'قيمة القرار': h.decree_value,
        'قبل (مسجل)': n(b.value_2023), 'بعد (2017)': n(b.value_2017), 'عدد بنود التسعير': b.lines_count, 'آخر فحص': b.checked_at ? new Date(b.checked_at).toLocaleString('en-GB') : '—' })}</div>
      <div class="rb-panel"><h3>قراءة الرصد مقارنةً بقائمة 2017 (هي ما يُبقي الفاتورة «تحتاج إعادة تسعير»)</h3>${monitorNote(monitor, chkAt, lastAt)}
        ${tbl(['الخدمة', 'الكمية', 'إجمالي السطر', 'سعر الوحدة', 'سعر 2017', 'الحكم'], monitor.rows.map(x => tr([esc(x.name), n(x.qty), n(x.total), n(x.unit), x.list == null ? '—' : n(x.list), `<span class="rb-badge" style="--c:${VERDICT[x.verdict][1]}">${VERDICT[x.verdict][0]}</span>`], x.verdict === 'ABOVE_2017_LIST' ? 'style="background:#fef2f2"' : '')))}</div>
      <div class="rb-panel"><h3>محاولات التسعير (${n(att.length)})</h3>${tbl(['#', 'تشغيل', 'النوع', 'الحالة', 'السبب', 'قبل ← بعد (بالموقع)', 'الانخفاض الفعلي', 'بنود', 'رسالة', 'الوقت'], att.map(a => tr([n(a.id), a.run_id ? `<a href="#" data-gohist="${a.run_id}">#${a.run_id}</a>` : '—', esc(a.run_mode || ''), stBadge(effSt(a)), rsnBadge(reasonOf(a)), a.value_before == null ? '—' : `${money(a.value_before)} ← ${money(a.value_after)}`,
        a.value_before == null || a.value_after == null ? '—' : n(a.value_before - a.value_after), `سُعِّر ${n(a.lines_repriced)} · مشاكل ${n(a.lines_issues)}`, esc(a.message), esc(new Date(a.done_at || a.preview_at || a.queued_at).toLocaleString('en-GB'))])))}</div>
      <div class="rb-panel"><h3>بنود كل محاولة كما قرأها التطبيق من الموقع</h3>${att.length ? att.map((a, i) => `<details ${i === 0 ? 'open' : ''}><summary>محاولة #${a.id} · ${RST[effSt(a)] || a.status} · ${esc(rsnLabel(reasonOf(a)))}</summary>${(byBill[a.id] || []).length ? [...new Set(byBill[a.id].map(l => l.phase))].map(ph => `<b>${PHASE[ph] || ph}</b>${linesTbl(byBill[a.id].filter(l => l.phase === ph))}`).join('') : '<div class="rb-note">لا توجد بنود محفوظة لهذه المحاولة.</div>'}</details>`).join('') : '—'}</div>
      <div class="rb-panel"><h3>البنود التي سجلها التطبيق للتسعير</h3>${tbl(['التاريخ', 'الخدمة', 'الكود', 'الكمية', 'سعر 2023', 'سعر 2017', 'الفرق'], recLines.map(l => tr([day(l.dispensing_date), esc(l.item_name), esc(l.service_code), n(l.qty), n(l.unit_2023), n(l.price_2017), n(l.qty * Math.max(0, l.unit_2023 - l.price_2017))])))}</div>
      <div class="rb-panel"><h3>ملاحظات المراجعين (الأحدث أولاً)</h3>${(s.notes || (b.latest_note ? [b.latest_note] : [])).slice().reverse().map(t => `<div class="rb-note">${esc(t)}</div>`).join('') || 'لم تقرأ بعد'}</div>
      <div class="rb-panel"><h3>كل بنود الفاتورة كما قرأها الرصد من الموقع</h3>${tbl(['الخدمة', 'الكمية', 'الوحدة', 'إجمالي السطر', 'تاريخ الصرف', 'ملاحظات'], (s.items || []).map(i => tr([i.Item_Name, i.Quantity, i.Unit, n(i.Price), i.Dispensing_Date, i.Notes].map(esc))))}</div>
      <div class="rb-panel"><h3>سجل حالة الفاتورة</h3>${events(ev)}</div>
      ${fix.length ? `<div class="rb-panel"><h3>سجل إصلاح الحساب القديم لهذه الفاتورة</h3>${tbl(['#', 'الحالة', 'قبل', 'بعد', 'رسالة', 'الوقت'], fix.map(x => tr([n(x.id), esc(FS[x.status] || x.status), money(x.value_before), money(x.value_after), esc(x.message), esc(new Date(x.done_at || x.queued_at).toLocaleString('en-GB'))])))}</div>` : ''}</div>`;
    d.onclick = async e => {
      if (e.target === d || e.target.dataset.close !== undefined) d.remove();
      else if (e.target.dataset.copy !== undefined) navigator.clipboard.writeText(b.receipt_id);
      else if (e.target.dataset.retry !== undefined) {
        if (!confirm('تشغيل «تنفيذ التسعير مباشرة» على هذه الفاتورة فقط؟ (تُفحص أولاً ولا تُعدَّل إلا إن طابقت ما سجله التطبيق)')) return;
        try { await triggerReprice('apply', account, [String(b.receipt_id)]); alert('بدأ التشغيل. حدّث الشاشة بعد دقائق لرؤية النتيجة.'); d.remove(); } catch (x) { alert(x.message); }
      }
      else if (e.target.dataset.gohist) { e.preventDefault(); HV.src = 'reprice'; HV.run = e.target.dataset.gohist; HV.page = 0; d.remove(); S.tab = 'history'; go(); }
      else if (e.target.dataset.xl !== undefined) {
        if (!w.XLSX) return alert('XLSX library not loaded');
        const wb = w.XLSX.utils.book_new(), add = (name, rows) => w.XLSX.utils.book_append_sheet(wb, w.XLSX.utils.json_to_sheet(rows.length ? rows : [{}]), name);
        add('attempts', att.map(({ preview, ...a }) => ({ ...a, reason_detail: JSON.stringify(a.reason_detail || {}) }))); add('attempt_lines', plines); add('recorded_lines', recLines); add('site_items', (s.items || [])); add('status_events', ev);
        w.XLSX.writeFile(wb, `bill_${b.receipt_id}_investigation.xlsx`);
      }
    };
    document.body.appendChild(d);
  }
  /* ───── repricing log ("سجل الإصلاحات"): every attempt on every bill, server-side filter / sort / paging ───── */
  const HV = { src: 'reprice', status: '', mode: '', reason: '', run: '', q: '', from: '', to: '', sort: 'id', asc: false, page: 0, total: 0, rows: [], runs: [], counts: {} };
  const HSORTS = { id: 'الأحدث', done_at: 'وقت التنفيذ', receipt_id: 'رقم الفاتورة', submitted_at: 'تاريخ التقديم', actual_drop: 'الانخفاض الفعلي', recorded_drop: 'الانخفاض المسجل', value_before: 'القيمة قبل', status: 'الحالة', reason_code: 'السبب' };
  const hvFilter = () => (HV.status ? `&status=eq.${HV.status}` : '') + (HV.mode ? `&run_mode=eq.${HV.mode}` : '') + (HV.reason ? `&reason_code=eq.${encodeURIComponent(HV.reason)}` : '') + (HV.run ? `&run_id=eq.${encodeURIComponent(HV.run)}` : '')
    + (HV.from ? `&queued_at=gte.${HV.from}` : '') + (HV.to ? `&queued_at=lte.${HV.to}T23:59:59` : '') + (HV.q ? `&or=(receipt_id.eq.${encodeURIComponent(HV.q)},decree_number.eq.${encodeURIComponent(HV.q)},national_id.eq.${encodeURIComponent(HV.q)})` : '');
  const hvPath = () => `rbrm_reprice_attempts?select=*&order=${HV.sort}.${HV.asc ? 'asc' : 'desc'}.nullslast,id.desc${hvFilter()}`;
  const countOf = async p => Number((await api(`${p}&limit=1`, { headers: { Prefer: 'count=exact' } })).headers.get('content-range')?.split('/')[1] || 0);
  const hvSel = (k, map, cur, all) => `<select data-hv="${k}"><option value="">${all}</option>${opts(map, cur)}</select>`;
  const thH = (label, key) => `<span data-hsort="${key}">${label}${HV.sort === key ? (HV.asc ? ' ▲' : ' ▼') : ''}</span>`;
  const RUNS = { requested: 'في انتظار البدء', running: 'جار التنفيذ', done: 'اكتمل', error: 'توقف بخطأ' };
  async function hvLoad() {
    const [paged, runs, ...cs] = await Promise.all([fetchPaged(hvPath(), S.size, HV.page), get('rbrm_reprice_runs?select=*&order=id.desc&limit=12'), ...Object.keys(RST).filter(k => k !== 'NONE').map(k => countOf(`rbrm_reprice_attempts?select=id&status=eq.${k}`))]);
    HV.rows = paged.rows; HV.total = paged.total; HV.runs = runs; HV.counts = Object.fromEntries(Object.keys(RST).filter(k => k !== 'NONE').map((k, i) => [k, cs[i]]));
  }
  const srcBar = () => `<div class="rb-panel"><div class="rb-tools">${[['reprice', 'سجل تسعير الفواتير المرفوضة'], ['old', 'سجل إصلاح الحساب القديم (الإصلاح التلقائي)']].map(([k, l]) => `<button class="${HV.src === k ? 'on' : ''}" data-hsrc="${k}">${l}</button>`).join('')}</div></div>`;
  function hvHtml() {
    const reasons = Object.fromEntries(Object.keys(RSN).filter(k => !/^(NONE|QUEUED|READY|LEGACY)/.test(k)).map(k => [k, rsnLabel(k)]));
    return srcBar() + `
      <div class="rb-panel"><h3>سجل محاولات التسعير</h3><p class="rb-note">كل سطر = محاولة واحدة (معاينة أو تنفيذ) على فاتورة واحدة، تُحفظ للأبد مع القيمة قبل/بعد والسبب. اضغط رقم الفاتورة لفتح ملفها الكامل.</p>
      ${kv(Object.fromEntries(Object.entries(HV.counts).map(([k, v]) => [RST[k], n(v)])))}
      <div class="rb-tools" style="margin:8px 0"><input data-hv="q" placeholder="فاتورة / قرار / رقم قومي" value="${esc(HV.q)}">${hvSel('status', Object.fromEntries(Object.entries(RST).filter(([k]) => k !== 'NONE')), HV.status, 'كل الحالات')}${hvSel('mode', { preview: 'معاينة', apply: 'تنفيذ' }, HV.mode, 'كل الأنواع')}${hvSel('reason', reasons, HV.reason, 'كل الأسباب')}
        <input data-hv="run" type="number" placeholder="رقم التشغيل" value="${esc(HV.run)}" style="width:110px"><label>من <input type="date" data-hv="from" value="${HV.from}"></label><label>إلى <input type="date" data-hv="to" value="${HV.to}"></label>
        ${hvSel('sort', HSORTS, HV.sort, 'ترتيب')}<button data-hv-dir>${HV.asc ? '▲ تصاعدي' : '▼ تنازلي'}</button><button data-hv-clear>مسح الفلاتر</button><button data-hv-export>تصدير النتائج</button></div>
      ${tbl([thH('#', 'id'), thH('الفاتورة', 'receipt_id'), 'القرار', thH('تاريخ التقديم', 'submitted_at'), 'تشغيل', 'النوع', thH('الحالة', 'status'), thH('السبب', 'reason_code'), thH('قبل', 'value_before'), 'بعد', thH('الانخفاض الفعلي', 'actual_drop'), thH('المسجل', 'recorded_drop'), 'بنود', 'رسالة', thH('الوقت', 'done_at'), ''],
        HV.rows.map(x => tr([n(x.id), `<a href="#" data-inv="${esc(x.receipt_id)}">${esc(x.receipt_id)}</a>`, esc(x.decree_number), day(x.submitted_at), x.run_id ? `<a href="#" data-hrun="${x.run_id}">#${x.run_id}</a>` : '—', esc(x.run_mode === 'apply' ? 'تنفيذ' : x.run_mode === 'preview' ? 'معاينة' : ''), stBadge(effSt(x)), rsnBadge(reasonOf(x)),
          money(x.value_before), money(x.value_after), money(x.actual_drop), money(x.recorded_drop), `سُعِّر ${n(x.lines_repriced)} · مشاكل ${n(x.lines_issues)}`, esc(String(x.message || '').slice(0, 140)), esc(new Date(x.done_at || x.preview_at || x.queued_at).toLocaleString('en-GB')), `<button data-inv="${esc(x.receipt_id)}">🔍</button>`])))}
      ${pagerHtml('hv', HV.page, HV.total)}</div>
      <div class="rb-panel"><h3>آخر التشغيلات</h3>${tbl(['#', 'النوع', 'الحساب', 'الحالة', 'تقدم', 'نتائج', 'طلب بواسطة', 'وقت الطلب', 'خطأ', ''], HV.runs.map(r => tr([n(r.id), r.mode === 'apply' ? 'تنفيذ' : 'معاينة', r.account === 'old' ? 'القديم' : 'الجديد', RUNS[r.status] || esc(r.status), `${n(r.processed)} / ${n(r.total)}`,
        esc(Object.entries(r.stats || {}).map(([k, v]) => `${RST[k] || k}: ${n(v)}`).join(' · ')), esc(r.requested_by), esc(new Date(r.requested_at).toLocaleString('en-GB')), esc(r.error), `<button data-hrun="${r.id}">سجلها</button>`])))}</div>`;
  }
  const hvRedraw = async () => { try { await hvLoad(); if (S.tab === 'history' && HV.src === 'reprice') $('rbBody').innerHTML = hvHtml(); } catch (e) { fail(e); } };
  function hvEvents(root) {
    root.addEventListener('change', e => {
      const k = e.target.dataset.hv; if (S.tab !== 'history' || !k) return;
      HV[k] = k === 'q' ? e.target.value.replace(/\D/g, '') : e.target.value; if (k === 'sort' && !HV.sort) HV.sort = 'id'; HV.page = 0; hvRedraw();
    });
    root.addEventListener('click', e => {
      if (S.tab !== 'history') return; const t = e.target, x = t.closest('[data-hsrc],[data-hsort],[data-hrun],[data-hv-dir],[data-hv-clear],[data-hv-export]'); if (!x) return;
      const dd = x.dataset;
      if (dd.hsrc) { HV.src = dd.hsrc; go(); }
      else if (dd.hsort) { HV.asc = HV.sort === dd.hsort && !HV.asc; HV.sort = dd.hsort; HV.page = 0; hvRedraw(); }
      else if (dd.hrun) { e.preventDefault(); HV.run = dd.hrun; HV.page = 0; hvRedraw(); }
      else if (dd.hvDir !== undefined) { HV.asc = !HV.asc; hvRedraw(); }
      else if (dd.hvClear !== undefined) { Object.assign(HV, { status: '', mode: '', reason: '', run: '', q: '', from: '', to: '', sort: 'id', asc: false, page: 0 }); hvRedraw(); }
      else if (dd.hvExport !== undefined) every(hvPath()).then(rows => save(rows.map(({ preview, ...r }) => ({ ...r, reason_detail: JSON.stringify(r.reason_detail || {}) })), 'repricing_attempts.xlsx')).catch(x2 => alert(x2.message));
    });
  }
  /* ───── tracing + financials: local and app repricing, one row per bill ───── */
  const F = { grain: 'month', stage: 'NEEDS_REPRICING', page: 0, q: '' };
  const SG = { NEEDS_REPRICING: 'مرفوضة وتحتاج إعادة تسعير', REPRICED_STILL_REFUSED: 'سُعِّرت وما زالت مرفوضة للسعر (لم يثبت إعادة إرسالها)', REFUSED_PRICE_AGAIN: 'أعيد إرسالها ثم رُفضت لنفس السبب', REFUSED_OTHER_AFTER_REPRICING: 'سُعِّرت ثم رُفضت لسبب آخر', REFUSED_OTHER: 'مرفوضة لسبب آخر', NOT_SENT: 'معلّقة لم ترسل', UNDER_REVIEW: 'تحت المراجعة', ACCEPTED: 'مقبولة', NOTHING_TO_REPRICE: 'رفض سعري بلا بنود أعلى من لائحة 2017', UNVERIFIED: 'تسعير لم يتم التحقق منه', NOT_READ: 'لم تُقرأ بعد', OTHER: 'حالة أخرى' };
  const SRC = { LOCAL: 'محلي', APP: 'بالتطبيق', BOTH: 'محلي + تطبيق' };
  const fPath = () => `rpc/rbrm_trace_list?p_stage=${F.q ? 'ALL' : F.stage}${F.q ? `&or=(receipt_id.eq.${F.q},decree_number.eq.${F.q})` : ''}`;
  const fRow = r => ({ decree_number: r.decree_number, receipt_id: r.receipt_id, account: r.account, stage: SG[r.stage] || r.stage, code: r.code, submitted: r.submitted, value_now: r.value_now, reduction_local: r.red_local, reduction_app: r.red_app, unverified: r.unverified, category: r.category, note: r.note });
  async function financeHtml() {
    const d = await (await api('rpc/rbrm_financials', { method: 'POST', body: JSON.stringify({ p_grain: F.grain }) })).json(), t = d.total || {};
    const { rows, total } = await fetchPaged(fPath(), S.size, F.page);
    const cols = ['original_required', 'original_repriced', 'after_value', 'reduction', 'reduction_local', 'reduction_app', 'unverified'];
    const names = ['أصل قيمة ما يحتاج تسعير', 'أصل قيمة ما سُعِّر', 'القيمة بعد التسعير', 'إجمالي الانخفاض', 'انخفاض محلي', 'انخفاض بالتطبيق', 'لم يتم التحقق منه'];
    const order = ['original_repriced', 'after_value', 'reduction', 'original_required', 'reduction_local', 'reduction_app', 'unverified'];    // period table only
    return `<div class="rb-panel">${kv(Object.fromEntries(cols.map((c, i) => [names[i], n(t[c])])))}
      <small>${n(t.repriced_bills)} فاتورة مسعّرة من ${n(t.bills)}. ${Number(t.no_value) ? `${n(t.no_value)} فاتورة لم تُعرف قيمتها بعد: انخفاضها ${n(t.reduction_no_value)} محسوب في إجمالي الانخفاض وغير داخل في «أصل قيمة ما سُعِّر» و«القيمة بعد التسعير».` : ''} آخر قراءة من الموقع: ${day(d.read_at)}</small>
      <div class="rb-tools"><button data-fr>تحديث الأرقام</button></div></div>
      <div class="rb-panel"><h3>حسب فترة تقديم الفاتورة</h3><select data-fg>${opts({ day: 'يوم', week: 'أسبوع', month: 'شهر', quarter: 'ربع سنة', year: 'سنة' }, F.grain)}</select>
      ${tbl(['الفترة', 'فواتير', 'فواتير مسعّرة', ...order.map(c => names[cols.indexOf(c)])], (d.periods || []).map(p => tr([day(p.period), n(p.bills), n(p.repriced_bills), ...order.map(c => n(p[c]))])))}</div>
      <div class="rb-panel"><h3>مصير الفواتير المسعّرة</h3>${tbl(['المرحلة', 'مصدر التسعير', 'فواتير', 'الانخفاض', 'القيمة الحالية'], (d.outcomes || []).map(o => tr([SG[o.stage] || o.stage, SRC[o.source], n(o.bills), n(o.reduction), n(o.value)])))}</div>
      <div class="rb-panel"><h3>المرفوضات حسب سبب الرفض</h3>${tbl(['السبب', 'فواتير', 'القيمة'], (d.reasons || []).map(r => tr([esc(r.category.replace('Other__', '').replace(/_/g, ' ')), n(r.bills), n(r.value)])))}</div>
      <div class="rb-panel"><h3>الفواتير حسب المرحلة</h3><div class="rb-tools">${(d.stages || []).map(s => `<button data-fs="${s.stage}" class="${!F.q && F.stage === s.stage ? 'on' : ''}">${SG[s.stage] || s.stage} (${n(s.bills)})</button>`).join('')}</div>
      <div class="rb-tools" style="margin:8px 0"><input data-fq placeholder="رقم القرار أو الفاتورة" value="${F.q}"><button data-fx>تصدير Excel</button></div>
      ${tbl(['القرار', 'الفاتورة', 'المرحلة', 'كود الحالة', 'القيمة الحالية', 'انخفاض محلي', 'انخفاض بالتطبيق', 'آخر ملاحظة'], rows.map(r => tr([esc(r.decree_number), esc(r.receipt_id), SG[r.stage] || r.stage, esc(r.code), n(r.value_now), n(r.red_local), n(r.red_app), esc(r.note)])))}
      <div class="rb-tools"><button data-fp="-1" ${F.page ? '' : 'disabled'}>السابق</button><span>${n(total)} نتيجة · صفحة ${F.page + 1}</span><button data-fp="1" ${hasNext(F.page, S.size, total) ? '' : 'disabled'}>التالي</button></div></div>`;
  }
  const fRedraw = () => financeHtml().then(h => { if (S.tab === 'finance') $('rbBody').innerHTML = h; }).catch(fail);
  function fClick(e) {
    const x = e.target.dataset;
    if (x.fs) { F.stage = x.fs; F.page = 0; F.q = ''; fRedraw(); }
    else if (x.fp) { F.page += Number(x.fp); fRedraw(); }
    else if (x.fr !== undefined) { e.target.disabled = true; api('rpc/rbrm_refresh', { method: 'POST', body: '{}' }).then(fRedraw).catch(fail); }
    else if (x.fx !== undefined) every(fPath()).then(l => save(l.map(fRow), `refused_trace_${F.q || F.stage}.xlsx`)).catch(fail);
  }
  function fChange(e) {
    const x = e.target.dataset;
    if (x.fg !== undefined) { F.grain = e.target.value; fRedraw(); }
    else if (x.fq !== undefined) { F.q = e.target.value.replace(/\D/g, ''); F.page = 0; fRedraw(); }
  }
  const VIEWS = {
    finance: financeHtml,
    reprice: repriceHtml,
    async history() { if (HV.src === 'old') { H.page = 0; H.rows = await every('rbrm_fix_log?select=*&order=id.desc'); return srcBar() + historyHtml(); } await hvLoad(); return hvHtml(); },
    async old() { await loadOld('old'); watchRun(); return oldHtml(); },
    async new() { await loadOld('new'); return oldHtml(); },
    done: () => VIEWS.bills(),
    async reasons() {
      const out = [];
      for (const [acc, title, map] of [['new', 'الحساب الجديد', NT], ['old', 'الحساب القديم', OT]]) {
        await loadOld(acc); const c = typeCounts();
        out.push(`<div class="rb-panel"><h3>${title}: فواتير تحتاج إصلاح حسب نوع الرفض (آخر ملاحظة)</h3>${tbl(['نوع الرفض', 'الفواتير', 'قيمة الفواتير'], Object.keys(c).sort((a, b) => c[b] - c[a]).map(t => tr([esc(map[t] || t), n(c[t]), n(O.rows.filter(r => r.refusal_type === t).reduce((s, r) => s + Number(r.bill_value || 0), 0))], `data-otype="${esc(t)}" data-acc="${acc}"`)))}</div>`);
      }
      return out.join('');
    },
    async validate() {
      const rows = await get(`rbrm_export?select=*&state=eq.OUTSTANDING&order=${encodeURIComponent('"Bill_No (Receipt_ID)"')},line_no&limit=200&offset=${S.page * 200}`);
      return `<div class="rb-panel"><h3>تحقق من الأسعار المستخدمة</h3>${tbl(['الفاتورة', 'القرار', 'الخدمة', 'الكود', 'الكمية', 'سعر 2023 بالموقع', 'سعر 2017', 'الإجمالي الحالي', 'بعد التسعير', 'الفرق'], rows.map(r => { const q = r.Qty, o = r.Current_Value, p = r.New_Unit_Value; return tr([esc(r['Bill_No (Receipt_ID)']), esc(r.Decree_Number), esc(r.Item_Name_On_Bill), esc(r.Item_Code), n(q), n(o), n(p), n(q * o), n(q * Math.min(o, p)), n(q * Math.max(0, o - p))], `data-id="${esc(r['Bill_No (Receipt_ID)'])}"`); }))}
      <div class="rb-tools"><button data-page="-1" ${S.page ? '' : 'disabled'}>السابق</button><button data-page="1" ${rows.length === 200 ? '' : 'disabled'}>التالي</button></div></div>`;
    },
    async overview() {
      const [sv, ev, top] = await Promise.all([rpc('rbrm_services'), get('rbrm_events?select=*&order=at.desc&limit=8'), get('rbrm_bills?select=*&order=reduction.desc&limit=8')]);
      const max = Number(sv[0]?.reduction || 1);
      return `<div class="rb-panel"><h3>أعلى الخدمات في فرق السعر</h3>${tbl(['الخدمة', 'الفرق', ''], sv.slice(0, 10).map(s => tr([esc(s.name), n(s.reduction), bar(s.reduction / max * 100, '#1e40af')])))}</div>
      <div class="rb-panel"><h3>أعلى الفواتير</h3>${tbl(['الفاتورة', 'القرار', 'الحالة', 'الفرق'], top.map(b => tr([esc(b.receipt_id), esc(b.decree_number), badge(b.state), n(b.reduction)], `data-id="${esc(b.receipt_id)}"`)))}</div>
      <div class="rb-panel"><h3>آخر التغييرات</h3>${events(ev)}</div>`;
    },
    async bills() {
      const { rows, total } = await fetchPaged(`rbrm_bills?select=*&order=${S.sort}.${S.asc ? 'asc' : 'desc'}.nullslast,receipt_id${filter()}${S.tab === 'done' ? `&state=in.(${DONE})` : S.state ? '' : `&state=not.in.(${DONE})`}`, S.size, S.page);
      const cols = [['receipt_id', 'الفاتورة'], ['decree_number', 'القرار'], ['national_id', 'الرقم القومي'], ['state', 'الحالة'], ['lines_count', 'البنود'], ['value_2023', 'قبل'], ['value_2017', 'بعد'], ['reduction', 'الفرق'], ['checked_at', 'آخر فحص']];
      return `<div class="rb-panel">${tbl(cols.map(([k, l]) => `<span data-sort="${k}">${l}${S.sort === k ? (S.asc ? ' ▲' : ' ▼') : ''}</span>`).concat(`<span data-sort="site->>category">نوع الرفض (الحساب الجديد)${S.sort === 'site->>category' ? (S.asc ? ' ▲' : ' ▼') : ''}</span>`, 'آخر سبب رفض'), rows.map(b => tr([esc(b.receipt_id), esc(b.decree_number), esc(b.national_id), badge(b.state), n(b.lines_count), n(b.value_2023), n(b.value_2017), n(b.reduction), day(b.checked_at), esc(b.site?.account === 'old' ? '— (تبويب الحساب القديم)' : NT[newType(b.site?.category, b.latest_note)] || b.site?.category), esc(b.latest_note && b.latest_note.slice(0, 60))], `data-id="${esc(b.receipt_id)}"`)))}
      <div class="rb-tools"><button data-page="-1" ${S.page ? '' : 'disabled'}>السابق</button><span>${n(total)} نتيجة · صفحة ${S.page + 1}</span><button data-page="1" ${hasNext(S.page, S.size, total) ? '' : 'disabled'}>التالي</button></div></div>`;
    },
    async services() {
      return `<div class="rb-panel">${tbl(['الكود', 'الخدمة', 'فواتير', 'بنود', 'الكمية', 'قبل', 'بعد', 'الفرق'], (await rpc('rbrm_services')).map(s => tr([esc(s.service_code), esc(s.name), n(s.bills), n(s.lines), n(s.qty), n(s.value_2023), n(s.value_2017), n(s.reduction)])))}</div>`;
    },
    async changes() {
      const { rows, total } = await fetchPaged('rbrm_events?select=*&order=at.desc', S.size, S.page);
      return `<div class="rb-panel">${events(rows)}<div class="rb-tools"><button data-page="-1" ${S.page ? '' : 'disabled'}>السابق</button><span>${n(total)} نتيجة · صفحة ${S.page + 1} من ${pagesOf(total, S.size)}</span><button data-page="1" ${hasNext(S.page, S.size, total) ? '' : 'disabled'}>التالي</button></div></div>`;
    },
    async prices() {
      const rows = await every('rbrm_catalog?select=*&order=service_code,name_ar');
      return `<div class="rb-panel">${tbl(['الكود', 'الاسم', 'سعر 2017'], rows.map(c => tr([esc(c.service_code), esc(c.name_ar), n(c.price_2017)])))}</div>`;
    }
  };
  const events = list => tbl(['الوقت', 'الفاتورة', 'من', 'إلى'], list.map(e => tr([new Date(e.at).toLocaleString('en-GB'), esc(e.receipt_id), badge(e.from_state), badge(e.to_state)], `data-id="${esc(e.receipt_id)}"`)));
  async function draw() {
    cards().catch(fail);
    document.querySelectorAll('#rbTabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === S.tab));
    const tab = S.tab; $('rbBody').innerHTML = '<div class="rb-panel">جاري التحميل…</div>';
    const html = await VIEWS[tab](); if (tab === S.tab) $('rbBody').innerHTML = html;
  }
  const go = () => draw().catch(fail);
  async function detail(id) {
    const key = encodeURIComponent(id);
    const [[b], lines, ev] = await Promise.all([get(`rbrm_bills?receipt_id=eq.${key}`), get(`rbrm_lines?receipt_id=eq.${key}&order=line_no`), get(`rbrm_events?receipt_id=eq.${key}&order=at.desc`)]);
    const s = b.site || {}, h = s.header || {};
    const d = document.createElement('div'); d.className = 'rb-draw';
    d.innerHTML = `<div><div><button data-close>إغلاق ✕</button> <button data-copy>نسخ رقم الفاتورة</button> <button data-inv="${esc(b.receipt_id)}">فحص التسعير والمحاولات</button></div><h2>فاتورة ${esc(b.receipt_id)} ${badge(b.state)}</h2>
    <div class="rb-panel">${kv({ 'القرار': b.decree_number, 'تاريخ القرار': h.decree_date, 'قيمة القرار': h.decree_value, 'الرقم القومي': b.national_id, 'رقم الفاتورة المالية': s.claim_no, 'حالة الموقع': s.status_text, 'كود الحالة': s.status, 'تاريخ التسجيل': day(s.registered_at), 'تاريخ الفاتورة': h.invoice_date, 'قيمة الفاتورة بالموقع': s.value, 'الخصم %': h.discount, 'قابلة للتعديل': s.editable == null ? null : (s.editable ? 'نعم' : 'لا'), 'آخر فحص': day(b.checked_at) })}</div>
    <div class="rb-panel">${kv({ 'قيمة البنود قبل': n(b.value_2023), 'بعد': n(b.value_2017), 'الفرق': n(b.reduction) })}</div>
    <div class="rb-panel"><h3>ملاحظات المراجعين (الأحدث أولاً — الأولى فقط تحدد نوع الرفض)</h3>${(s.notes || (b.latest_note ? [b.latest_note] : [])).slice().reverse().map(t => `<div class="rb-note">${esc(t)}</div>`).join('') || 'لم تقرأ بعد'}</div>
    <div class="rb-panel"><h3>بنود إعادة التسعير</h3>${tbl(['التاريخ', 'الخدمة', 'الكود', 'الكمية', 'سعر 2023', 'سعر 2017', 'الفرق'], lines.map(l => tr([day(l.dispensing_date), esc(l.item_name), esc(l.service_code), n(l.qty), n(l.unit_2023), n(l.price_2017), n(l.qty * Math.max(0, l.unit_2023 - l.price_2017))])))}</div>
    <div class="rb-panel"><h3>كل بنود الفاتورة كما في الموقع</h3>${tbl(['الخدمة', 'الكمية', 'الوحدة', 'إجمالي السطر', 'تاريخ الصرف', 'ملاحظات'], (s.items || []).map(i => tr([i.Item_Name, i.Quantity, i.Unit, n(i.Price), i.Dispensing_Date, i.Notes].map(esc))))}</div>
    <div class="rb-panel"><h3>سجل الحالة</h3>${events(ev)}</div></div>`;
    d.onclick = e => { if (e.target === d || e.target.dataset.close !== undefined) d.remove(); if (e.target.dataset.copy !== undefined) navigator.clipboard.writeText(b.receipt_id); if (e.target.dataset.inv !== undefined) { d.remove(); investigate(e.target.dataset.inv).catch(x => alert(x.message)); } };
    document.body.appendChild(d);
  }
  async function exportBills() { save((await every(`rbrm_bills?select=*&order=receipt_id${filter()}`)).map(({ site, ...b }) => ({ ...b, state: ST[b.state][0], site_status: site?.status_text, site_value: site?.value, claim_no: site?.claim_no })), 'refused_bills.xlsx'); }
  /* ───── export the bills on screen as input for the submission script (SMC_Unified.py excel --account … --excel …) ───── */
  const READY = ['REPRICED_AWAITING_RESUBMIT', 'ALREADY_COMPLIANT'];
  const money2 = v => { const x = Number(String(v ?? '').replace(/,/g, '')); return v == null || v === '' || Number.isNaN(x) ? '' : x; };
  /* -> { new: { Submit, All_Viewed }, old: {…} }. Submit = the first sheet, the only one the script reads. Ticked bills are the user's own choice. */
  function submissionSheets(list, bills, ticked, account) {
    const by = new Map(bills.map(b => [String(b.receipt_id), b])), out = {}, seen = new Set();
    list.forEach(item => {
      const id = String(item.receipt_id); if (seen.has(id)) return; seen.add(id);
      const b = by.get(id) || item, acc = (b.account || (by.has(id) ? 'new' : account)) === 'old' ? 'old' : 'new';
      const row = { Decree_Number: String(b.decree_number || ''), Receipt_ID: id, Bill_Value: money2(b.value ?? b.bill_value), National_ID: String(b.national_id || ''), Patient_Name: b.patient_name || '',
        Account: acc, Claim_No: String(b.claim_no || ''), State: (ST[b.state] || [b.state || ''])[0], Site_Status_Code: b.status || '', Site_Status: b.status_text || '', Bill_Date: String(b.registered_at || '').slice(0, 10),
        Invoice_Date: b.invoice_date || '', Decree_Date: b.decree_date || '', Decree_Value: money2(b.decree_value), Lines_Count: b.lines_count ?? '', Value_Before_Reprice: money2(b.value_2023),
        Value_After_Reprice: money2(b.value_2017), Reduction: money2(b.reduction), Refusal_Type: b.category || '', Latest_Note: String(b.latest_note || '').slice(0, 32000), Last_Checked: String(b.checked_at || '').slice(0, 10) };
      const o = out[acc] || (out[acc] = { Submit: [], All_Viewed: [] });
      o.All_Viewed.push(row);
      if (row.Decree_Number && (ticked ? !DONE.includes(b.state) : READY.includes(b.state))) o.Submit.push(row);
    });
    return out;
  }
  /* the bills of the open tab: the ticked ones, else every result of its filters (all pages) */
  async function viewedBills() {
    const pick = (rows, set) => { const t = rows.filter(r => set.has(r.receipt_id)); return { list: t.length ? t : rows, ticked: !!t.length }; };
    if (S.tab === 'reprice') return { ...pick(pShown(), P.picked), account: P.account };
    if (S.tab === 'old' || S.tab === 'new') return { ...pick(shown(), O.picked), account: O.account };
    let list;
    if (S.tab === 'history') list = HV.src === 'old' ? historyRows() : await every(hvPath());
    else if (S.tab === 'validate') list = (await every('rbrm_export?select=*&state=eq.OUTSTANDING&order=' + encodeURIComponent('"Bill_No (Receipt_ID)"') + ',line_no')).map(r => ({ receipt_id: r['Bill_No (Receipt_ID)'] }));
    else list = await every(`rbrm_bills?select=receipt_id&order=receipt_id${filter()}${S.tab === 'done' ? `&state=in.(${DONE})` : S.tab === 'bills' && !S.state ? `&state=not.in.(${DONE})` : ''}`);
    return { list, ticked: false, account: S.tab === 'history' && HV.src === 'old' ? 'old' : S.account || 'new' };
  }
  async function exportSubmission() {
    if (!w.XLSX) return alert('XLSX library not loaded');
    const { list, ticked, account } = await viewedBills();
    if (!list.length) return alert('لا توجد فواتير معروضة للتصدير.');
    const site = ['value', 'patient_name', 'claim_no', 'status', 'status_text', 'registered_at', 'category', 'account'].map(k => `${k}:site->>${k}`),
      head = ['invoice_date', 'decree_date', 'decree_value'].map(k => `${k}:site->header->>${k}`);
    const bills = await every(`rbrm_bills?select=receipt_id,decree_number,national_id,state,lines_count,value_2023,value_2017,reduction,latest_note,checked_at,${[...site, ...head]}&order=receipt_id`);
    const sheets = submissionSheets(list, bills, ticked, account), stamp = new Date().toISOString().slice(0, 10), done = [];
    Object.entries(sheets).forEach(([acc, o]) => {
      const wb = w.XLSX.utils.book_new(), cols = Object.keys(o.All_Viewed[0]);
      Object.entries(o).forEach(([name, rows]) => w.XLSX.utils.book_append_sheet(wb, w.XLSX.utils.json_to_sheet(rows, { header: cols }), name));
      w.XLSX.writeFile(wb, `bills_to_submit_${acc}_${stamp}.xlsx`);
      done.push(`الحساب ${acc === 'old' ? 'القديم' : 'الجديد'}: ${n(o.Submit.length)} للإرسال من ${n(o.All_Viewed.length)} معروضة`);
    });
    alert(done.join('\n') + '\n\nالورقة الأولى (Submit) فقط هي التي يرسلها السكربت.');
  }
  async function exportReprice() {
    const ids = new Set((await every(`rbrm_bills?select=receipt_id&order=receipt_id${filter()}`)).map(b => b.receipt_id));
    const rows = await every('rbrm_export?select=*&order=' + encodeURIComponent('"Bill_No (Receipt_ID)"') + ',line_no');
    save(rows.filter(r => ids.has(r['Bill_No (Receipt_ID)'])).map(({ state, line_no, ...r }) => r), 'All_Labs_To_Be_Repriced.xlsx');
  }
  async function open() {
    let sec = $(SEC);
    if (!sec) { sec = document.createElement('section'); sec.id = SEC; (document.querySelector('main') || document.body).appendChild(sec); }
    if (!w.AccessControl) { sec.textContent = 'تعذّر التحقق من الصلاحيات'; return; }
    if (!w.AccessControl.guard(SEC, ID, TITLE)) return;
    if (!$('rbStyle')) { const s = document.createElement('style'); s.id = 'rbStyle'; s.textContent = CSS; document.head.appendChild(s); }
    const out = w.AccessControl.canUse(ID, 'export');
    sec.innerHTML = `<div class="rb"><div class="rb-head" id="rbHead">${TITLE}</div><div class="rb-cards" id="rbCards"></div>
    <div class="rb-tools"><input id="rbQ" placeholder="فاتورة / قرار / رقم قومي" value="${S.q}"><input id="rbMin" type="number" placeholder="أقل فرق" value="${S.min}">
    <select id="rbAcc"><option value="">كل الحسابات</option><option value="new">الحساب الجديد</option><option value="old">الحساب القديم</option></select>
    <select id="rbType"><option value="">نوع الرفض…</option><optgroup label="الحساب الجديد">${Object.entries(NT).map(([k, v]) => `<option value="new:${k}" ${S.category === k ? 'selected' : ''}>${v}</option>`).join('')}</optgroup><optgroup label="الحساب القديم">${Object.entries(OT).map(([k, v]) => `<option value="old:${k}">${v}</option>`).join('')}</optgroup></select>
    <label title="عدد الصفوف المعروضة في القوائم">عدد الصفوف <select id="rbSize">${SIZES.map(x => `<option value="${x}" ${x === S.size ? 'selected' : ''}>${sizeLabel(x)}</option>`).join('')}</select></label>
    <button id="rbClear">مسح الفلاتر</button><button id="rbRefresh">تحديث</button>${out ? '<button id="rbX1">تصدير الفواتير</button><button id="rbX2">ملف إعادة التسعير</button><button id="rbX3" title="الفواتير المحددة، أو كل نتائج التبويب المفتوح">Excel للإرسال (المعروض)</button>' : ''}</div>
    <div class="rb-tabs" id="rbTabs">${Object.entries({ finance: 'التتبع المالي', overview: 'نظرة عامة', reprice: 'إعادة التسعير', new: 'مرفوضات الحساب الجديد', old: 'مرفوضات الحساب القديم', done: 'معتمدة / أعيد إرسالها', history: 'سجل الإصلاحات', reasons: 'أسباب الرفض', validate: 'التحقق من الأسعار', bills: 'الفواتير', services: 'الخدمات', changes: 'سجل التغييرات', prices: 'قائمة أسعار 2017' }).map(([k, v]) => `<button data-tab="${k}">${v}</button>`).join('')}</div><div id="rbBody" style="display:grid;gap:12px;grid-template-columns:minmax(0,1fr)"></div></div>`;
    const set = o => { Object.assign(S, { page: 0 }, o); go(); };
    const openType = async (a, t) => { await loadOld(a); O.type = t; set({ tab: a, category: '' }); };
    sec.firstChild.onclick = e => {
      const t = e.target.closest('[data-otype],[data-cat],[data-state],[data-tab],[data-sort],[data-page],[data-id]'); if (!t) return; const x = t.dataset;
      if (x.otype) openType(x.acc, x.otype).catch(fail);
      else if (x.cat) set({ category: x.cat, account: x.acc, state: '', tab: 'bills' });
      else if (x.state) set({ state: S.state === x.state ? '' : x.state, tab: DONE.includes(x.state) ? 'done' : 'bills' });
      else if (x.tab) set({ tab: x.tab, state: '' });
      else if (x.sort) set({ sort: x.sort, asc: S.sort === x.sort && !S.asc });
      else if (x.page) { S.page += Number(x.page); go(); }
      else detail(x.id).catch(fail);
    };
    $('rbQ').onchange = e => set({ q: e.target.value.replace(/\D/g, ''), tab: 'bills' });
    $('rbMin').onchange = e => set({ min: e.target.value, tab: 'bills' });
    $('rbSize').onchange = e => { try { localStorage.setItem('rbSize', e.target.value); } catch (x) { /* private window */ } set({ size: Number(e.target.value) }); };
    $('rbClear').onclick = () => { $('rbQ').value = $('rbMin').value = $('rbType').value = ''; O.type = O.label = O.kind = O.path = O.queued = ''; set({ q: '', min: '', state: '', category: '', account: '' }); };
    $('rbAcc').value = S.account; $('rbAcc').onchange = e => set({ account: e.target.value, tab: 'bills' });
    $('rbRefresh').onclick = go;
    $('rbType').onchange = e => { const [a, t] = e.target.value.split(':'); if (!t) return; openType(a, t).catch(fail); };
    if (out) { $('rbX1').onclick = () => exportBills().catch(fail); $('rbX2').onclick = () => exportReprice().catch(fail); $('rbX3').onclick = () => exportSubmission().catch(e => alert(e.message)); }
    sec.firstChild.addEventListener('change', e => { const k = e.target.dataset.of; if (S.tab !== 'history' || !k) return; H[k === 'hsort' ? 'sort' : 'status'] = e.target.value || (k === 'hsort' ? 'new' : ''); H.page = 0; $('rbBody').innerHTML = historyHtml(); });
    sec.firstChild.addEventListener('click', e => { if (e.target.dataset.hexport !== undefined) save(historyRows().map(x => ({ receipt_id: x.receipt_id, decree_number: x.decree_number, action: x.action, status: x.status, value_before: x.value_before, value_after: x.value_after, queued_at: x.queued_at, done_at: x.done_at, message: x.message, changes: (x.changes || []).map(c => `${c.Action} ${c.Item}: ${c.Before} => ${c.After}`).join(' | ') })), 'refused_bills_fix_history.xlsx'); });
    sec.firstChild.addEventListener('change', fChange); sec.firstChild.addEventListener('click', fClick);
    oldEvents(sec.firstChild); repriceEvents(sec.firstChild); hvEvents(sec.firstChild);
    sec.firstChild.addEventListener('click', e => {
      const b = e.target.closest('[data-pgk]'); if (!b) return; const d = Number(b.dataset.pgd);
      if (b.dataset.pgk === 'hist') { H.page = Math.max(0, H.page + d); $('rbBody').innerHTML = historyHtml(); }
      else if (b.dataset.pgk === 'hv') { HV.page = Math.max(0, HV.page + d); hvRedraw(); }
      else if (b.dataset.pgk === 'rp') { P.page = Math.max(0, P.page + d); pRedraw(); }
    });
    go();
  }
  w.loadRefusedRepricing = open; w.refusedRepricingReady = true;
})(window);
