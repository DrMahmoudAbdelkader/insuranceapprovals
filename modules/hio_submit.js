/* HIO portal control page. window.loadHioSubmit() */
(function (w) {
  'use strict';
  const API = 'https://mafonoitqwwztotgigjg.supabase.co/rest/v1/', SEC = 'hioSubmitSection';
  const esc = v => String(v ?? '—').replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
  const get = async path => { const r = await fetch(API + path, { headers: w.getHeaders() }); if (!r.ok) throw new Error(await r.text()); return r.json(); };
  const every = async p => { const out = []; for (;;) { const x = await get(`${p}&limit=1000&offset=${out.length}`); out.push(...x); if (x.length < 1000) return out; } };
  const fn = async body => {
    const r = await fetch(API.replace('rest/v1/', 'functions/v1/hio'), { method: 'POST', headers: { ...w.getHeaders(), 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  };
  const SITE = { PENDING: 'فاتورة معلقة', NEW: 'قرار جديد (يحتاج قبول على الموقع)', NOT_FOUND: 'غير موجود' };
  const JOB = { CHECKED: 'يوجد اختلاف', MATCHED: 'مطابق', ITEMS_ADDED: 'تمت الإضافة', REVIEW: 'يحتاج مراجعة', NOT_PENDING: 'ليس بالفواتير المعلقة', FAILED: 'فشل' };
  const DIFF = { ok: 'مطابق', missing: 'ناقص بالموقع', qty: 'اختلاف الكمية', extra: 'زيادة بالموقع' };
  const RUN = { QUEUED: 'في انتظار بدء التشغيل', RUNNING: 'جاري التنفيذ', WAITING_CAPTCHA: 'اكتب كود التحقق', CANCEL: 'جاري الإلغاء', CANCELLED: 'تم الإلغاء', DONE: 'انتهى', FAILED: 'فشل' };
  const ACTIVE = ['QUEUED', 'RUNNING', 'WAITING_CAPTCHA', 'CANCEL'];
  let rows = [], jobs = {}, from = new Date(Date.now() - 60 * 864e5).toISOString().slice(0, 10), only = '', picked = new Set(), timer = null, seen = '';
  const $ = id => document.getElementById(id);

  async function load() {
    const [a, j] = await Promise.all([every(`v_hio_approvals?select=*&issue_date=gte.${from}&order=issue_date.desc,approval_id`),
      every('hio_jobs?select=approval_id,status,site_state,invoice_no,log,diff,updated_at&order=approval_id')]);
    rows = a; jobs = Object.fromEntries(j.map(x => [x.approval_id, x])); draw();
  }
  const shown = () => rows.filter(a => !only || jobs[a.approval_id]?.site_state === only);

  function detail(j) {
    if (!j || !(j.diff || j.log?.length)) return '';
    return `<details><summary>تفاصيل</summary>${(j.log || []).map(x => `<div dir="ltr">${esc(x)}</div>`).join('')}
      ${j.diff ? `<table style="width:100%"><tr><th>الكود</th><th>البند</th><th>كمية/سعر البرنامج</th><th>كمية/سعر الموقع</th><th>النتيجة</th></tr>
      ${j.diff.map(d => `<tr style="color:${d.state !== 'ok' ? '#b91c1c' : d.app_price != null && d.site_price != null && Math.abs(d.app_price - d.site_price) > 0.01 ? '#b45309' : 'inherit'}"><td>${esc(d.code)}</td><td>${esc(d.name)}</td><td>${esc(d.app_qty)} / ${esc(d.app_price)}</td><td>${esc(d.site_qty)} / ${esc(d.site_price)}</td><td>${DIFF[d.state]}</td></tr>`).join('')}</table>` : ''}</details>`;
  }
  function draw() {
    const list = shown();
    $('hioBody').innerHTML = `<p>من تاريخ <input type="date" id="hioFrom" value="${from}">
      حالة الموقع <select id="hioOnly"><option value="">الكل</option>${Object.entries(SITE).map(([k, v]) => `<option value="${k}" ${k === only ? 'selected' : ''}>${v}</option>`).join('')}</select></p>
      <p><button data-act="sync">١ تحديث حالة الموقع (المعروض)</button> | <button data-act="check">٢ مقارنة المحدد (بدون تغيير)</button> | <button data-act="apply">٣ إضافة الناقص للمحدد</button>
      <label><input type="checkbox" id="hioExtra"> أضف حتى لو بالفاتورة بنود زيادة</label></p>
      <table style="width:100%;text-align:right"><thead><tr><th><input type="checkbox" id="hioAll"></th><th>الموافقة</th><th>التاريخ</th><th>المريض</th><th>البنود</th><th>غير مربوط</th><th>القيمة</th><th>الموقع</th><th>النتيجة</th></tr></thead><tbody>
      ${list.map(a => { const j = jobs[a.approval_id]; return `<tr><td><input type="checkbox" data-id="${esc(a.approval_id)}" ${a.missing ? 'disabled' : picked.has(a.approval_id) ? 'checked' : ''}></td><td>${esc(a.approval_number)}</td><td>${esc(a.issue_date)}</td><td>${esc(a.patient_name)}</td><td>${a.lines}</td><td style="color:#b91c1c">${a.missing || ''}</td><td>${Number(a.value || 0).toFixed(2)}</td><td>${esc(SITE[j?.site_state])} ${j?.invoice_no ? esc(j.invoice_no) : ''}</td><td>${esc(JOB[j?.status])} ${detail(j)}</td></tr>`; }).join('')}</tbody></table>`;
    $('hioFrom').onchange = e => { from = e.target.value; picked.clear(); load().catch(x => alert(x.message)); };
    $('hioOnly').onchange = e => { only = e.target.value; picked.clear(); draw(); };
    $('hioAll').onchange = e => document.querySelectorAll(`#${SEC} [data-id]:not(:disabled)`).forEach(c => { c.checked = e.target.checked; c.onchange(); });
    document.querySelectorAll(`#${SEC} [data-id]`).forEach(c => { c.onchange = () => c.checked ? picked.add(c.dataset.id) : picked.delete(c.dataset.id); });
    document.querySelectorAll(`#${SEC} [data-act]`).forEach(b => { b.onclick = () => start(b.dataset.act); });
  }
  async function start(mode) {
    const ids = mode === 'sync' ? shown().slice(0, 500).map(a => a.approval_id) : [...picked];
    if (!ids.length) return alert('اختر موافقة واحدة على الأقل');
    const extra = $('hioExtra').checked;
    if (mode === 'apply' && !confirm(`ستضاف البنود الناقصة إلى ${ids.length} فاتورة معلقة على موقع الهيئة (بدون رفع مرفقات أو إرسال). متابعة؟`)) return;
    try { await fn({ action: 'start', mode, ids, allow_extra: extra }); seen = ''; watch(); } catch (x) { alert(x.message); }
  }
  async function watch() {
    clearTimeout(timer);
    let active = true;
    try {
      const [run] = await get('hio_run?id=eq.1&select=status,mode,message,done,ids,captcha_image');
      active = ACTIVE.includes(run.status);
      const key = `${run.status}|${run.done}|${(run.captcha_image || '').slice(-30)}`;
      if (key !== seen && $('hioRun')) {                 // redraw only on change, so typing is not lost
        const first = !seen; seen = key;
        $('hioRun').innerHTML = run.status === 'IDLE' ? '' : `<div style="border:1px solid #ccc;padding:10px;margin:8px 0"><b>${esc(RUN[run.status])}</b>
          ${run.mode !== 'sync' ? `${run.done} / ${run.ids.length}` : ''} ${run.message ? `<span dir="ltr">${esc(run.message)}</span>` : ''}
          ${active ? '<button id="hioCancel">إلغاء</button>' : ''}
          ${run.captcha_image ? `<p><img src="${esc(run.captcha_image)}" alt="captcha"> <input id="hioCode" autocomplete="off"> <button id="hioSend">إرسال الكود</button></p>` : ''}</div>`;
        if ($('hioCancel')) $('hioCancel').onclick = () => fn({ action: 'cancel' }).catch(x => alert(x.message));
        if ($('hioSend')) $('hioSend').onclick = () => fn({ action: 'captcha', code: $('hioCode').value }).catch(x => alert(x.message));
        if (!first) await load();
      }
    } catch (_) { /* try again */ }
    if (active && $('hioRun')) timer = setTimeout(watch, 3000);
  }
  w.loadHioSubmit = () => {
    let s = $(SEC);
    if (!s) { s = document.createElement('div'); s.id = SEC; s.className = 'section'; (document.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen') || document.body).appendChild(s); }
    s.innerHTML = '<div dir="rtl" style="padding:16px"><h2>مطالبات موقع التأمين الصحي (صرف غير مطالب به)</h2><div id="hioRun"></div><div id="hioBody">جاري التحميل…</div></div>';
    seen = '';
    load().then(watch).catch(e => { $('hioBody').textContent = e.message; });
  };
})(window);
