/* HIO claim queue. window.loadHioSubmit() */
(function (w) {
  'use strict';
  const API = 'https://mafonoitqwwztotgigjg.supabase.co/rest/v1/', SEC = 'hioSubmitSection';
  const esc = v => String(v ?? '—').replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
  const api = async (path, o = {}) => { const r = await fetch(API + path, { ...o, headers: { ...w.getHeaders(), 'Content-Type': 'application/json', ...o.headers } }); if (!r.ok) throw new Error(await r.text()); return r; };
  const every = async p => { const out = []; for (;;) { const x = await (await api(`${p}&limit=1000&offset=${out.length}`)).json(); out.push(...x); if (x.length < 1000) return out; } };
  let rows = [], from = new Date(Date.now() - 60 * 864e5).toISOString().slice(0, 10);
  async function load() {
    const [lines, jobs] = await Promise.all([every(`v_hio_lines?select=*&issue_date=gte.${from}&order=approval_id,purchase_id,hio_code`), every('hio_jobs?select=approval_id,status,invoice_no&order=approval_id')]);
    const g = {};
    for (const l of lines) { const a = g[l.approval_id] || (g[l.approval_id] = { ...l, lines: 0, missing: 0, value: 0, seen: new Set() });
      if (!a.seen.has(l.purchase_id)) { a.seen.add(l.purchase_id); a.lines++; a.value += l.quantity * l.unit_price; if (!l.mapped) a.missing++; } }
    jobs.forEach(j => g[j.approval_id] && Object.assign(g[j.approval_id], { status: j.status, invoice: j.invoice_no }));
    rows = Object.values(g).filter(a => a.status !== 'SUBMITTED').sort((a, b) => String(b.issue_date).localeCompare(a.issue_date));
    draw();
  }
  function draw() {
    document.getElementById(SEC).innerHTML = `<div dir="rtl" style="padding:16px"><h2>مطالبات التأمين الصحي للرفع على موقع الهيئة (${rows.length})</h2>
      <p>من تاريخ <input type="date" id="hioFrom" value="${from}"> <button id="hioQueue">إضافة المحدد لقائمة الرفع</button></p>
      <table style="width:100%;text-align:right"><thead><tr><th><input type="checkbox" id="hioAll"></th><th>الموافقة</th><th>التاريخ</th><th>المريض</th><th>البنود</th><th>غير مربوط</th><th>القيمة</th><th>الحالة</th></tr></thead><tbody>
      ${rows.map(a => `<tr><td><input type="checkbox" data-id="${esc(a.approval_id)}" ${a.missing || a.status ? 'disabled' : ''}></td><td>${esc(a.approval_number)}</td><td>${esc(a.issue_date)}</td><td>${esc(a.patient_name)}</td><td>${a.lines}</td><td style="color:#b91c1c">${a.missing || ''}</td><td>${a.value.toFixed(2)}</td><td>${esc(a.status)} ${a.invoice ? esc(a.invoice) : ''}</td></tr>`).join('')}</tbody></table></div>`;
    document.getElementById('hioAll').onchange = e => document.querySelectorAll(`#${SEC} [data-id]:not(:disabled)`).forEach(c => { c.checked = e.target.checked; });
    document.getElementById('hioFrom').onchange = e => { from = e.target.value; load().catch(x => alert(x.message)); };
    document.getElementById('hioQueue').onclick = async () => {
      const ids = [...document.querySelectorAll(`#${SEC} [data-id]:checked`)].map(c => ({ approval_id: c.dataset.id }));
      if (!ids.length) return;
      try { await api('hio_jobs', { method: 'POST', body: JSON.stringify(ids) }); await load(); } catch (x) { alert(x.message); }
    };
  }
  w.loadHioSubmit = () => { let s = document.getElementById(SEC); if (!s) { s = document.createElement('section'); s.id = SEC; (document.querySelector('main') || document.body).appendChild(s); } s.textContent = 'جاري التحميل…'; load().catch(e => { s.textContent = e.message; }); };
})(window);
