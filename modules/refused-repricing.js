/* Refused bills repricing dashboard. LOADER: window.loadRefusedRepricing(), window.refusedRepricingReady */
(function (w) {
  'use strict';
  const API = 'https://mafonoitqwwztotgigjg.supabase.co/rest/v1/', SEC = 'refusedRepricingSection', ID = 'rbrm', TITLE = 'إعادة تسعير الفواتير المرفوضة';
  const ST = { NOT_CHECKED: ['لم يتم التحقق', '#64748b'], OUTSTANDING: ['تحتاج إعادة تسعير', '#dc2626'], REPRICED_AWAITING_RESUBMIT: ['تم التسعير ولم ترسل', '#d97706'], REFUSED_OTHER_REASON: ['مرفوضة لسبب آخر', '#7c3aed'], RESUBMITTED: ['أعيد إرسالها', '#2563eb'], APPROVED: ['معتمدة', '#16a34a'] };
  const S = { tab: 'overview', page: 0, size: 50, account: '', category: '', state: '', q: '', min: '', sort: 'reduction', asc: false };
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
  const O = { label: '', kind: '', path: '', queued: '', rows: [], picked: new Set() };
  const isDup = r => r.labels.includes('DUP_LAB') || r.labels.includes('DUP_HIV');
  const shown = () => O.rows.filter(r => (!O.label || r.labels.includes(O.label)) && (!O.kind || r.decree_kind === O.kind) && (!O.path || r.fix_path === O.path)
    && (!O.queued || (O.queued === 'yes') === (r.last_action_status === 'QUEUED')) && (!S.q || [r.receipt_id, r.decree_number, r.national_id].includes(S.q)) && (!S.min || Number(r.bill_value) >= Number(S.min)));
  const pageRows = () => shown().slice(S.page * S.size, (S.page + 1) * S.size);
  const sel = (id, map, cur, all) => `<select data-of="${id}"><option value="">${all}</option>${Object.entries(map).map(([k, v]) => `<option value="${k}" ${k === cur ? 'selected' : ''}>${v}</option>`).join('')}</select>`;
  function oldHtml() {
    const list = shown(), rows = pageRows(), count = {};
    O.rows.forEach(r => r.labels.forEach(l => count[l] = (count[l] || 0) + 1));
    const names = Object.fromEntries(Object.entries(OL).filter(([k]) => count[k]).sort((a, b) => count[b[0]] - count[a[0]]).map(([k, v]) => [k, `${v} (${n(count[k])})`]));
    return `<div class="rb-panel"><div class="rb-tools">${sel('label', names, O.label, 'كل أسباب الرفض')}${sel('kind', DK, O.kind, 'كل أنواع القرارات')}${sel('path', FP, O.path, 'كل مسارات الإصلاح')}${sel('queued', { yes: 'في قائمة الإصلاح', no: 'ليست في القائمة' }, O.queued, 'الكل')}</div>
      <div class="rb-tools" style="margin:8px 0"><b>المحدد: ${n(O.picked.size)}</b><button data-act="all">تحديد كل النتائج (${n(list.length)})</button><button data-act="none">إلغاء التحديد</button><button data-act="queue">إضافة لقائمة إصلاح التكرار</button><button data-act="cancel">إزالة من القائمة</button><button data-act="export">تصدير المحدد</button></div>
      ${tbl([`<input type="checkbox" data-pageall ${rows.length && rows.every(r => O.picked.has(r.receipt_id)) ? 'checked' : ''}>`, 'الفاتورة', 'القرار', 'المريض', 'القيمة', 'التصنيف', 'نوع القرار', 'الإجراء', 'سبب الرفض'], rows.map(r => tr([`<input type="checkbox" data-pick="${esc(r.receipt_id)}" ${O.picked.has(r.receipt_id) ? 'checked' : ''}>`, `<a href="#" data-open="${esc(r.receipt_id)}">${esc(r.receipt_id)}</a>`, esc(r.decree_number), esc(r.patient_name), n(r.bill_value), r.labels.map(l => esc(OL[l] || l)).join('، '), `<span title="${esc(r.decree_text || '')}">${esc(DK[r.decree_kind])}</span>`, esc(r.last_action_status || '—'), esc(r.latest_note)])))}
      <div class="rb-tools"><button data-old="-1" ${S.page ? '' : 'disabled'}>السابق</button><span>${n(list.length)} نتيجة · صفحة ${S.page + 1}</span><button data-old="1" ${(S.page + 1) * S.size < list.length ? '' : 'disabled'}>التالي</button></div></div>`;
  }
  const redraw = () => { $('rbBody').innerHTML = oldHtml(); };
  async function loadOld() { O.rows = await every('rbrm_old?select=*&order=receipt_id'); const ids = new Set(O.rows.map(r => r.receipt_id)); O.picked = new Set([...O.picked].filter(i => ids.has(i))); }
  async function oldAction(act) {
    const chosen = O.rows.filter(r => O.picked.has(r.receipt_id));
    if (act === 'all') { shown().forEach(r => O.picked.add(r.receipt_id)); return redraw(); }
    if (act === 'none') { O.picked.clear(); return redraw(); }
    if (!chosen.length) return alert('لم يتم تحديد أي فاتورة');
    if (act === 'export') return save(chosen.map(r => ({ receipt_id: r.receipt_id, decree_number: r.decree_number, national_id: r.national_id, patient_name: r.patient_name, bill_value: r.bill_value, last_reason: r.latest_note, categories: r.labels.map(l => OL[l] || l).join(' | '), decree_kind: DK[r.decree_kind], decree_text: r.decree_text })), 'old_refusals_selected.xlsx');
    if (act === 'queue') {
      const add = chosen.filter(r => isDup(r) && r.last_action_status !== 'QUEUED');
      if (!add.length) return alert('لا يوجد ضمن المحدد فواتير بتحليل مكرر غير مضافة');
      if (!confirm(`إضافة ${add.length} فاتورة لقائمة إصلاح التكرار؟ (${chosen.length - add.length} لا تنطبق). لا يتم تعديل الموقع الآن.`)) return;
      const batch = crypto.randomUUID();
      for (let i = 0; i < add.length; i += 500) await api('rbrm_fix_log', { method: 'POST', body: JSON.stringify(add.slice(i, i + 500).map(r => ({ batch_id: batch, receipt_id: r.receipt_id, decree_number: r.decree_number, action: 'DEDUPE_LABS', note_before: r.latest_note, value_before: r.bill_value }))) });
    }
    if (act === 'cancel') {
      const ids = chosen.filter(r => r.last_action_status === 'QUEUED').map(r => r.receipt_id);
      if (!ids.length || !confirm(`إزالة ${ids.length} فاتورة من القائمة؟`)) return;
      for (let i = 0; i < ids.length; i += 200) await api(`rbrm_fix_log?status=eq.QUEUED&receipt_id=in.(${ids.slice(i, i + 200).join(',')})`, { method: 'PATCH', body: '{"status":"CANCELLED"}' });
    }
    await loadOld(); redraw();
  }
  function oldEvents(root) {
    root.addEventListener('change', e => {
      if (S.tab !== 'old') return; const x = e.target.dataset;
      if (x.of) { O[x.of] = e.target.value; S.page = 0; }
      else if (x.pick) { e.target.checked ? O.picked.add(x.pick) : O.picked.delete(x.pick); }
      else if (x.pageall !== undefined) pageRows().forEach(r => e.target.checked ? O.picked.add(r.receipt_id) : O.picked.delete(r.receipt_id));
      else return;
      redraw();
    });
    root.addEventListener('click', e => {
      if (S.tab !== 'old') return; const x = e.target.dataset;
      if (x.act) oldAction(x.act).catch(err => alert(err.message));
      else if (x.old) { S.page += Number(x.old); redraw(); }
      else if (x.open) { e.preventDefault(); detail(x.open).catch(fail); }
    });
  }
  const VIEWS = {
    async old() { await loadOld(); return oldHtml(); },
    async reasons() {
      const g = {};
      for (const b of await every('rbrm_bills?select=receipt_id,state,reduction,account:site->>account,category:site->>category,invoice:site->>value&order=receipt_id')) {
        const k = (b.account || 'new') + '|' + (b.category || ''), r = g[k] || (g[k] = { bills: 0, value: 0, cut: 0 });
        r.bills++; r.value += Number(b.invoice || 0); r.cut += Number(b.reduction || 0);
      }
      return `<div class="rb-panel"><h3>أسباب الرفض حسب الحساب (آخر ملاحظة)</h3>${tbl(['الحساب', 'السبب', 'الفواتير', 'قيمة الفواتير', 'فرق التسعير'], Object.entries(g).sort((a, b) => b[1].bills - a[1].bills).map(([k, r]) => { const [a, c] = k.split('|'); return tr([a === 'old' ? 'القديم' : 'الجديد', esc(c || 'لم يصنف بعد'), n(r.bills), n(r.value), n(r.cut)], c ? `data-cat="${esc(c)}" data-acc="${a}"` : ''); }))}</div>`;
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
      const r = await api(`rbrm_bills?select=*&order=${S.sort}.${S.asc ? 'asc' : 'desc'}.nullslast,receipt_id&limit=${S.size}&offset=${S.page * S.size}${filter()}`, { headers: { Prefer: 'count=exact' } });
      const total = Number((r.headers.get('content-range') || '/0').split('/')[1]), rows = await r.json();
      const cols = [['receipt_id', 'الفاتورة'], ['decree_number', 'القرار'], ['national_id', 'الرقم القومي'], ['state', 'الحالة'], ['lines_count', 'البنود'], ['value_2023', 'قبل'], ['value_2017', 'بعد'], ['reduction', 'الفرق'], ['checked_at', 'آخر فحص']];
      return `<div class="rb-panel">${tbl(cols.map(([k, l]) => `<span data-sort="${k}">${l}${S.sort === k ? (S.asc ? ' ▲' : ' ▼') : ''}</span>`).concat('سبب الرفض'), rows.map(b => tr([esc(b.receipt_id), esc(b.decree_number), esc(b.national_id), badge(b.state), n(b.lines_count), n(b.value_2023), n(b.value_2017), n(b.reduction), day(b.checked_at), esc(b.latest_note && b.latest_note.slice(0, 60))], `data-id="${esc(b.receipt_id)}"`)))}
      <div class="rb-tools"><button data-page="-1" ${S.page ? '' : 'disabled'}>السابق</button><span>${n(total)} نتيجة · صفحة ${S.page + 1}</span><button data-page="1" ${(S.page + 1) * S.size < total ? '' : 'disabled'}>التالي</button></div></div>`;
    },
    async services() {
      return `<div class="rb-panel">${tbl(['الكود', 'الخدمة', 'فواتير', 'بنود', 'الكمية', 'قبل', 'بعد', 'الفرق'], (await rpc('rbrm_services')).map(s => tr([esc(s.service_code), esc(s.name), n(s.bills), n(s.lines), n(s.qty), n(s.value_2023), n(s.value_2017), n(s.reduction)])))}</div>`;
    },
    async changes() { return `<div class="rb-panel">${events(await get('rbrm_events?select=*&order=at.desc&limit=500'))}</div>`; },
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
    d.innerHTML = `<div><div><button data-close>إغلاق ✕</button> <button data-copy>نسخ رقم الفاتورة</button></div><h2>فاتورة ${esc(b.receipt_id)} ${badge(b.state)}</h2>
    <div class="rb-panel">${kv({ 'القرار': b.decree_number, 'تاريخ القرار': h.decree_date, 'قيمة القرار': h.decree_value, 'الرقم القومي': b.national_id, 'رقم الفاتورة المالية': s.claim_no, 'حالة الموقع': s.status_text, 'كود الحالة': s.status, 'تاريخ التسجيل': day(s.registered_at), 'تاريخ الفاتورة': h.invoice_date, 'قيمة الفاتورة بالموقع': s.value, 'الخصم %': h.discount, 'قابلة للتعديل': s.editable == null ? null : (s.editable ? 'نعم' : 'لا'), 'آخر فحص': day(b.checked_at) })}</div>
    <div class="rb-panel">${kv({ 'قيمة البنود قبل': n(b.value_2023), 'بعد': n(b.value_2017), 'الفرق': n(b.reduction) })}</div>
    <div class="rb-panel"><h3>ملاحظات المراجعين (الأحدث أولاً)</h3>${(s.notes || (b.latest_note ? [b.latest_note] : [])).slice().reverse().map(t => `<div class="rb-note">${esc(t)}</div>`).join('') || 'لم تقرأ بعد'}</div>
    <div class="rb-panel"><h3>بنود إعادة التسعير</h3>${tbl(['التاريخ', 'الخدمة', 'الكود', 'الكمية', 'سعر 2023', 'سعر 2017', 'الفرق'], lines.map(l => tr([day(l.dispensing_date), esc(l.item_name), esc(l.service_code), n(l.qty), n(l.unit_2023), n(l.price_2017), n(l.qty * Math.max(0, l.unit_2023 - l.price_2017))])))}</div>
    <div class="rb-panel"><h3>كل بنود الفاتورة كما في الموقع</h3>${tbl(['الخدمة', 'الكمية', 'الوحدة', 'إجمالي السطر', 'تاريخ الصرف', 'ملاحظات'], (s.items || []).map(i => tr([i.Item_Name, i.Quantity, i.Unit, n(i.Price), i.Dispensing_Date, i.Notes].map(esc))))}</div>
    <div class="rb-panel"><h3>سجل الحالة</h3>${events(ev)}</div></div>`;
    d.onclick = e => { if (e.target === d || e.target.dataset.close !== undefined) d.remove(); if (e.target.dataset.copy !== undefined) navigator.clipboard.writeText(b.receipt_id); };
    document.body.appendChild(d);
  }
  async function exportBills() { save((await every(`rbrm_bills?select=*&order=receipt_id${filter()}`)).map(({ site, ...b }) => ({ ...b, state: ST[b.state][0], site_status: site?.status_text, site_value: site?.value, claim_no: site?.claim_no })), 'refused_bills.xlsx'); }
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
    <select id="rbSize">${[25, 50, 100, 500].map(x => `<option ${x === S.size ? 'selected' : ''}>${x}</option>`).join('')}</select>
    <button id="rbClear">مسح الفلاتر</button><button id="rbRefresh">تحديث</button>${out ? '<button id="rbX1">تصدير الفواتير</button><button id="rbX2">ملف إعادة التسعير</button>' : ''}</div>
    <div class="rb-tabs" id="rbTabs">${Object.entries({ overview: 'نظرة عامة', old: 'مرفوضات الحساب القديم', reasons: 'أسباب الرفض', validate: 'التحقق من الأسعار', bills: 'الفواتير', services: 'الخدمات', changes: 'سجل التغييرات', prices: 'قائمة أسعار 2017' }).map(([k, v]) => `<button data-tab="${k}">${v}</button>`).join('')}</div><div id="rbBody" style="display:grid;gap:12px;grid-template-columns:minmax(0,1fr)"></div></div>`;
    const set = o => { Object.assign(S, { page: 0 }, o); go(); };
    sec.firstChild.onclick = e => {
      const t = e.target.closest('[data-cat],[data-state],[data-tab],[data-sort],[data-page],[data-id]'); if (!t) return; const x = t.dataset;
      if (x.cat) set({ category: x.cat, account: x.acc, state: '', tab: 'bills' });
      else if (x.state) set({ state: S.state === x.state ? '' : x.state, tab: 'bills' });
      else if (x.tab) set({ tab: x.tab });
      else if (x.sort) set({ sort: x.sort, asc: S.sort === x.sort && !S.asc });
      else if (x.page) { S.page += Number(x.page); go(); }
      else detail(x.id).catch(fail);
    };
    $('rbQ').onchange = e => set({ q: e.target.value.replace(/\D/g, ''), tab: 'bills' });
    $('rbMin').onchange = e => set({ min: e.target.value, tab: 'bills' });
    $('rbSize').onchange = e => set({ size: Number(e.target.value), tab: 'bills' });
    $('rbClear').onclick = () => { $('rbQ').value = $('rbMin').value = ''; set({ q: '', min: '', state: '', category: '', account: '' }); };
    $('rbAcc').value = S.account; $('rbAcc').onchange = e => set({ account: e.target.value, tab: 'bills' });
    $('rbRefresh').onclick = go;
    if (out) { $('rbX1').onclick = () => exportBills().catch(fail); $('rbX2').onclick = () => exportReprice().catch(fail); }
    oldEvents(sec.firstChild);
    go();
  }
  w.loadRefusedRepricing = open; w.refusedRepricingReady = true;
})(window);
