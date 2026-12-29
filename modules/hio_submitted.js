/* Claims Submission > submitted purchasings: documentation and statistics. window.loadHioSubmitted() */
(function (w) {
  'use strict';
  const API = 'https://mafonoitqwwztotgigjg.supabase.co/rest/v1/', SEC = 'hioSubmittedSection';
  const esc = v => String(v ?? '—').replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
  const money = v => Number(v || 0).toLocaleString('en', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const all = async p => { const out = []; for (;;) { const r = await fetch(`${API}${p}&limit=1000&offset=${out.length}`, { headers: w.getHeaders() }); if (!r.ok) throw new Error(await r.text()); const x = await r.json(); out.push(...x); if (x.length < 1000) return out; } };
  let rows = [], notes = [], f, view = 'subs', open = new Set();
  const reset = () => { f = { q: '', cat: '', from: '', to: '', sort: 'submitted_at', asc: false, n: 0 }; };
  const sum = a => a.reduce((t, r) => t + +r.value, 0);
  const groups = (a, k) => a.reduce((m, r) => ((m[r[k]] ||= []).push(r), m), {});
  const filtered = () => { const q = f.q.trim().toLowerCase(); return rows.filter(r => (!q || [r.patient_name, r.national_id, r.approval_number, r.invoice_no, r.item_name].join(' ').toLowerCase().includes(q))
    && (!f.cat || r.category === f.cat) && (!f.from || String(r.submitted_at).slice(0, 10) >= f.from) && (!f.to || String(r.submitted_at).slice(0, 10) <= f.to)); };
  const sorted = a => a.sort((x, y) => (typeof x[f.sort] === 'number' ? x[f.sort] - y[f.sort] : String(x[f.sort] ?? '').localeCompare(String(y[f.sort] ?? ''), 'ar', { numeric: true })) * (f.asc ? 1 : -1));
  const th = c => c.map(([k, l]) => `<th data-sort="${k}">${l} ${f.sort === k ? (f.asc ? '▲' : '▼') : ''}</th>`).join('');
  const table = (head, body) => `<div class="card"><table><tr>${head}</tr>${body || '<tr><td>لا توجد نتائج</td></tr>'}</table></div>`;
  const itemRows = a => a.map(r => `<tr><td>${esc(r.service_date)}</td><td>${esc(r.item_name)}</td><td>${esc(r.category)}</td><td>${esc(r.quantity)}</td><td>${money(r.unit_price)}</td><td>${money(r.value)}</td></tr>`).join('');
  function draw() {
    const data = filtered(), subs = Object.values(groups(data, 'approval_id')).map(a => ({ ...a[0], items: a, lines: a.length, value: sum(a) }));
    const list = view === 'subs' ? sorted(subs) : sorted(data.map(r => ({ ...r, value: +r.value })));
    const pages = Math.max(1, Math.ceil(list.length / 50)); f.n = Math.min(f.n, pages - 1);
    const shown = list.slice(f.n * 50, f.n * 50 + 50), total = sum(data);
    const kpi = (l, v, s) => `<div class="card">${l}<b>${v}</b><small>${s || ''}</small></div>`;
    const cats = Object.entries(groups(data, 'category')).map(([k, a]) => [k, a.length, sum(a)]).sort((a, b) => b[2] - a[2]);
    document.getElementById('hsBody').innerHTML = `<div class="kpis">${kpi('المطالبات المرسلة', subs.length)}${kpi('البنود المرسلة', data.length)}${kpi('القيمة', money(total), 'ج.م')}${kpi('المرضى', new Set(data.map(r => r.national_id)).size)}</div>
      <div class="kpis">${cats.map(([k, n, v]) => `<div class="card cat ${f.cat === k ? 'on' : ''}" data-cat="${esc(k)}">${esc(k)}<b>${money(v)}</b><small>${n} بند · ${total ? Math.round(100 * v / total) : 0}%</small><div class="bar"><i style="width:${total ? 100 * v / total : 0}%"></i></div></div>`).join('')}</div>` +
      (view === 'subs' ? table(th([['submitted_at', 'تاريخ التسجيل'], ['approval_number', 'الموافقة'], ['patient_name', 'المريض'], ['national_id', 'الرقم القومي'], ['invoice_no', 'الفاتورة'], ['lines', 'البنود'], ['value', 'القيمة']]),
        shown.map(s => { const d = notes.filter(n => n.approval_id === s.approval_id); return `<tr class="row" data-open="${esc(s.approval_id)}"><td>${esc(String(s.submitted_at).slice(0, 10))}</td><td dir="ltr">${esc(s.approval_number)}</td><td>${esc(s.patient_name)}</td><td>${esc(s.national_id)}</td><td>${esc(s.invoice_no)}</td><td>${s.lines}${d.length ? ' ⚠' : ''}</td><td>${money(s.value)}</td></tr>` +
          (open.has(s.approval_id) ? `<tr><td colspan="7"><table><tr><th>تاريخ الصرف</th><th>الصنف</th><th>الفئة</th><th>الكمية</th><th>السعر</th><th>الإجمالي</th></tr>${itemRows(s.items)}</table>${d.map(n => `<p>⚠ ${esc(n.item_name)}: البرنامج ${money(n.app_price)} / الموقع ${money(n.site_price)} — ${esc(n.status)} · ${esc(n.decided_by)} · ${esc(n.note)}</p>`).join('')}</td></tr>` : ''); }).join(''))
        : table(th([['service_date', 'تاريخ الصرف'], ['item_name', 'الصنف'], ['category', 'الفئة'], ['quantity', 'الكمية'], ['unit_price', 'السعر'], ['value', 'الإجمالي']]), itemRows(shown))) +
      `<div>صفحة ${f.n + 1} من ${pages} <button class="btn" data-page="-1">السابق</button><button class="btn" data-page="1">التالي</button></div>`;
    const each = (s, fn) => document.querySelectorAll(`#${SEC} ${s}`).forEach(fn);
    each('[data-cat]', e => { e.onclick = () => { f.cat = f.cat === e.dataset.cat ? '' : e.dataset.cat; f.n = 0; draw(); }; });
    each('[data-sort]', e => { e.onclick = () => { f.asc = f.sort === e.dataset.sort && !f.asc; f.sort = e.dataset.sort; draw(); }; });
    each('[data-open]', e => { e.onclick = () => { const k = e.dataset.open; open.has(k) ? open.delete(k) : open.add(k); draw(); }; });
    each('[data-page]', e => { e.onclick = () => { f.n = Math.max(0, f.n + +e.dataset.page); draw(); }; });
  }
  function csv() {
    const k = ['submitted_at', 'approval_number', 'patient_name', 'national_id', 'invoice_no', 'service_date', 'item_name', 'category', 'quantity', 'unit_price', 'value'];
    const cell = v => `"${String(v ?? '').replace(/^[=+\-@]/, "'$&").replace(/"/g, '""')}"`;
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['\ufeff' + [k, ...filtered().map(r => k.map(x => r[x]))].map(r => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv' })); a.download = 'hio-submitted.csv'; a.click();
  }
  w.loadHioSubmitted = async () => {
    let s = document.getElementById(SEC);
    if (!s) { s = document.createElement('div'); s.id = SEC; s.className = 'section'; (document.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen') || document.body).appendChild(s); }
    const P = '#' + SEC; reset(); open.clear();
    s.innerHTML = `<style>${P}{direction:rtl}${P} .card{background:#fff;border:1px solid #e5e7eb;border-radius:14px;padding:14px;margin-bottom:12px;overflow-x:auto}${P} .kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px}${P} .kpis b{display:block;font-size:22px}${P} .cat{cursor:pointer}${P} .cat.on{border:2px solid #4f46e5}${P} .bar{height:6px;background:#eef2ff;border-radius:9px}${P} .bar i{display:block;height:6px;background:#4f46e5;border-radius:9px}${P} table{width:100%;font-size:13px;border-collapse:collapse}${P} th{background:#f8fafc;text-align:right;padding:8px;cursor:pointer}${P} td{padding:8px;border-top:1px solid #f1f5f9}${P} tr.row{cursor:pointer}${P} tr.row:hover{background:#eef2ff}${P} input,${P} select{border:1px solid #cbd5e1;border-radius:8px;padding:6px 10px;margin:3px}${P} .btn{background:#4f46e5;color:#fff;border-radius:8px;padding:6px 14px;margin:3px}</style>
      <div class="card"><h2 style="font-size:20px;font-weight:700">المطالبات المرسلة — توثيق وإحصاءات</h2><input id="hsQ" size="40" placeholder="المريض / الرقم القومي / الموافقة / الفاتورة / الصنف">من <input type="date" id="hsFrom">إلى <input type="date" id="hsTo"><select id="hsView"><option value="subs">حسب المطالبة</option><option value="items">حسب البند</option></select><button class="btn" id="hsCsv">تصدير CSV</button></div><div id="hsBody" class="card">جاري التحميل…</div>`;
    const $ = id => document.getElementById(id);
    try {
      [rows, notes] = await Promise.all([all('v_hio_submitted_items?select=*&order=purchase_id'), all('hio_price_conflicts?select=*&order=id')]);
      $('hsBody').className = ''; view = 'subs';
      $('hsQ').oninput = e => { f.q = e.target.value; f.n = 0; draw(); };
      $('hsFrom').onchange = e => { f.from = e.target.value; draw(); }; $('hsTo').onchange = e => { f.to = e.target.value; draw(); };
      $('hsView').onchange = e => { view = e.target.value; f.sort = view === 'subs' ? 'submitted_at' : 'service_date'; f.n = 0; draw(); };
      $('hsCsv').onclick = csv; draw();
    } catch (e) { $('hsBody').innerHTML = `<p dir="ltr">${esc(e.message)}</p>`; }
  };
})(window);
