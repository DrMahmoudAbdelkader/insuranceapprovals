/* Claims Submission: HIO portal. window.loadHioSubmit() */
(function (w) {
  'use strict';
  const API = 'https://mafonoitqwwztotgigjg.supabase.co/rest/v1/', SEC = 'hioSubmitSection', SIZE = 25;
  const $ = id => document.getElementById(id), qa = s => document.querySelectorAll(`#${SEC} ${s}`);
  const esc = v => String(v ?? '—').replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
  const money = v => Number(v || 0).toLocaleString('en', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const req = async (path, o = {}) => { const r = await fetch(API + path, { ...o, headers: { ...w.getHeaders(), ...o.headers } }); if (!r.ok) throw new Error(await r.text()); return r; };
  const get = async p => (await req(p)).json();
  const page = async (p, n) => { const r = await req(`${p}&limit=${SIZE}&offset=${n * SIZE}`, { headers: { Prefer: 'count=exact' } }); return { rows: await r.json(), total: +(r.headers.get('content-range') || '/0').split('/')[1] || 0 }; };
  const all = async p => { const out = []; for (;;) { const x = await get(`${p}&limit=1000&offset=${out.length}`); out.push(...x); if (x.length < 1000) return out; } };
  const fn = async body => {
    const r = await fetch(API.replace('rest/v1/', 'functions/v1/hio'), { method: 'POST', headers: w.getHeaders(), body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (r.status === 403) { let mail = ''; try { mail = JSON.parse(atob(w.getHeaders().Authorization.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).email; } catch (_) {} throw new Error(`غير مصرح: أضف ${mail} إلى السر HIO_ALLOWED_EMAILS في Supabase`); }
    if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
    return j;
  };
  const SITE = { PENDING: 'فاتورة معلقة', NEW: 'قرار جديد (يحتاج قبول)', NOT_FOUND: 'غير موجود' };
  const JOB = { CHECKED: 'يوجد اختلاف', MATCHED: 'مطابق', ITEMS_ADDED: 'أضيفت البنود (بلا مرفق)', ATTACHED: 'البنود والمرفق جاهزان', PARTIAL: 'أضيف جزء من البنود', ATTACH_FAILED: 'البنود أضيفت وفشل المرفق', REVIEW: 'يحتاج مراجعة', NOT_PENDING: 'ليس بالمعلقة', FAILED: 'فشل' };
  // [background, side bar] per result
  const TONE = { NONE: ['#ffffff', '#cbd5e1'], CHECKED: ['#eff6ff', '#3b82f6'], MATCHED: ['#ecfeff', '#0891b2'], ATTACHED: ['#dcfce7', '#16a34a'], ITEMS_ADDED: ['#fef9c3', '#ca8a04'],
    PARTIAL: ['#ffedd5', '#ea580c'], ATTACH_FAILED: ['#f3e8ff', '#9333ea'], REVIEW: ['#fce7f3', '#db2777'], FAILED: ['#fee2e2', '#dc2626'], NOT_PENDING: ['#f1f5f9', '#64748b'] };
  const tone = s => TONE[s] || TONE.NONE;
  const legend = () => Object.entries({ NONE: 'لم تُعالج بعد', ...JOB }).map(([k, v]) => `<button data-status="${k}" style="background:${tone(k)[0]};border:2px solid ${f.status === k ? tone(k)[1] : 'transparent'};border-right:6px solid ${tone(k)[1]};border-radius:8px;padding:4px 10px;margin:3px">${v}</button>`).join('');
  const DIFF = { ok: 'مطابق', missing: 'ناقص بالموقع', qty: 'اختلاف كمية', extra: 'زيادة بالموقع' };
  const RUN = { QUEUED: 'في انتظار البدء', RUNNING: 'جاري التنفيذ', WAITING_CAPTCHA: 'اكتب كود التحقق', CANCEL: 'جاري الإلغاء', CANCELLED: 'أُلغي', DONE: 'انتهى', FAILED: 'فشل' };
  const COLS = [['approval_number', 'الموافقة'], ['issue_date', 'التاريخ'], ['patient_name', 'المريض'], ['lines', 'البنود'], ['missing', 'غير مربوط'], ['value', 'القيمة'], ['site_state', 'الموقع'], ['status', 'النتيجة']];
  const TABS = { stats: 'نظرة عامة', list: 'الصرف غير المطالب به', map: 'ربط الأصناف', sent: 'المرسلة', prices: 'تعارض الأسعار', help: 'دليل الاستخدام' };
  const fresh = () => ({ q: '', from: '', to: '', ready: '', site: '', status: '', sent: '', sort: 'issue_date', asc: false, n: 0 });
  let tab = 'stats', other = false, anyPrice = false, f = fresh(), mf = { q: '', n: 0, sort: 'value' }, rows = [], picked = new Set(), items = null, timer, seen = '', ticket = 0;

  const CSS = `#${SEC}{direction:rtl}#${SEC} .card{background:#fff;border:1px solid #e5e7eb;border-radius:12px;padding:14px;margin-bottom:12px;overflow-x:auto}
  #${SEC} .tabs button{padding:9px 18px;border-bottom:3px solid transparent;font-weight:600;color:#64748b}#${SEC} .tabs button.on{color:#4f46e5;border-color:#4f46e5}
  #${SEC} table{width:100%;border-collapse:collapse;font-size:13px}#${SEC} th{background:#f8fafc;text-align:right;padding:8px;cursor:pointer;white-space:nowrap}#${SEC} td{padding:8px;border-top:1px solid #f1f5f9}
  #${SEC} tr.row{cursor:pointer}#${SEC} tr.row:hover{background:#eef2ff}#${SEC} input,#${SEC} select{border:1px solid #cbd5e1;border-radius:8px;padding:6px 10px;margin:3px}
  #${SEC} .btn{background:#4f46e5;color:#fff;border-radius:8px;padding:7px 14px;margin:3px}#${SEC} .btn.alt{background:#eef2ff;color:#3730a3}#${SEC} .btn:disabled{opacity:.4}
  #${SEC} .kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:12px;margin-bottom:12px}#${SEC} .kpis b{display:block;font-size:22px}#${SEC} .bad{color:#b91c1c;font-weight:700}#${SEC} .good{color:#047857}`;

  const pager = (total, n) => `<div style="margin-top:8px">${total} نتيجة · صفحة ${n + 1} من ${Math.max(1, Math.ceil(total / SIZE))}
    <button class="btn alt" data-page="-1" ${n ? '' : 'disabled'}>السابق</button><button class="btn alt" data-page="1" ${(n + 1) * SIZE < total ? '' : 'disabled'}>التالي</button></div>`;
  const options = (map, sel, first) => `<option value="">${first}</option>` + Object.entries(map).map(([k, v]) => `<option value="${k}" ${k === sel ? 'selected' : ''}>${v}</option>`).join('');
  const filters = () => {
    const p = [], q = f.q.replace(/[(),*"\\]/g, ' ').trim();
    if (q) p.push('or=' + encodeURIComponent(`(patient_name.ilike.*${q}*,approval_number.ilike.*${q}*,national_id.ilike.*${q}*)`));
    if (f.from) p.push('issue_date=gte.' + f.from);
    if (f.to) p.push('issue_date=lte.' + f.to);
    if (f.ready) p.push(f.ready === 'yes' ? 'missing=eq.0' : 'missing=gt.0');
    if (f.site) p.push('site_state=eq.' + f.site);
    if (f.status) p.push(f.status === 'NONE' ? 'and=(or(status.is.null,status.eq.QUEUED))' : 'status=eq.' + f.status);
    if (f.sent !== 'all') p.push('submitted=is.' + (f.sent === 'yes'));
    return `v_hio_approvals2?select=*&${p.join('&')}&order=${f.sort}.${f.asc ? 'asc' : 'desc'}.nullslast,approval_id`;
  };

  async function render() {
    const me = ++ticket, body = $('hioBody');
    qa('[data-tab]').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
    body.innerHTML = '<div class="card">جاري التحميل…</div>';
    try { const html = await view[tab](); if (me !== ticket) return; body.innerHTML = html; wire[tab]?.(); }
    catch (e) { if (me === ticket) body.innerHTML = `<div class="card bad" dir="ltr">${esc(e.message)}</div>`; }
  }
  const view = {
    async stats() {
      const s = await get('rpc/hio_stats'), t = s.total;
      const kpi = (label, big, small, go) => `<div class="card" ${go ? `data-go="${go}" style="cursor:pointer"` : ''}>${label}<b>${big}</b><small>${small}</small></div>`;
      return `<div class="kpis">${kpi('موافقات لم يُطالب بها', t.approvals, money(t.value) + ' ج.م', 'all')}${kpi('جاهزة للإضافة', `<span class="good">${t.ready}</span>`, money(t.ready_value) + ' ج.م', 'yes')}
        ${kpi('متوقفة على ربط الأصناف', `<span class="bad">${t.blocked}</span>`, money(t.blocked_value) + ' ج.م', 'no')}${kpi('أصناف تحتاج ربط', s.unmapped_items, `+ ${s.custom_lines} سطر «صنف آخر» بلا كود`, 'map')}</div>
        <div class="card"><h3>حسب شهر الموافقة (اضغط لعرض الشهر)</h3><table><tr><th>الشهر</th><th>الموافقات</th><th>الجاهزة</th><th>القيمة</th></tr>${(s.months || []).map(m => `<tr class="row" data-month="${m.month}"><td>${m.month}</td><td>${m.approvals}</td><td>${m.ready}</td><td>${money(m.value)}</td></tr>`).join('')}</table></div>`;
    },
    async list() {
      const d = await page(filters(), f.n); rows = d.rows;
      const jobs = rows.length ? await get(`hio_jobs?select=approval_id,log,diff&approval_id=in.(${rows.map(r => r.approval_id).join(',')})`) : [];
      const job = Object.fromEntries(jobs.map(j => [j.approval_id, j])); rows.forEach(r => Object.assign(r, job[r.approval_id]));
      return `<div class="card"><input id="hioQ" placeholder="اسم المريض / رقم الموافقة / الرقم القومي" size="34" value="${esc(f.q)}">
        من <input type="date" data-f="from" value="${f.from}"> إلى <input type="date" data-f="to" value="${f.to}">
        <select data-f="ready">${options({ yes: 'جاهزة', no: 'بها أصناف غير مربوطة' }, f.ready, 'كل الموافقات')}</select><select data-f="site">${options(SITE, f.site, 'كل حالات الموقع')}</select>
        <select data-f="sent">${options({ yes: 'المرسلة فقط', all: 'الكل' }, f.sent, 'إخفاء المرسلة')}</select>
        <button class="btn alt" id="hioReset">مسح الفلاتر</button><button class="btn alt" id="hioCsv">تصدير CSV</button></div>
        <div class="card"><button class="btn alt" data-act="sync"> تحديث حالة الموقع</button><button class="btn alt" data-act="check"> مقارنة المحدد</button><button class="btn" data-act="apply"> إضافة الناقص</button>
        <button class="btn alt" id="hioMark">تسجيل المحدد كمُرسل</button>
        <label><input type="checkbox" id="hioExtra">احذف البنود الزائدة/المختلفة من الفاتورة</label>
        <label title="إذا فرض الموقع سعراً مختلفاً يُضاف البند بسعر الموقع ويُسجَّل في «تعارض الأسعار» كإرسال إجباري"><input type="checkbox" id="hioPrice" ${anyPrice ? 'checked' : ''}>أضف البنود المختلفة السعر (بسعر الموقع)</label>
        <label title="كود لا يعرضه الموقع يُضاف أيضاً كخدمة أخرى. الأصناف غير المربوطة وأصناف «صنف آخر» تُضاف في خانة «خدمة أخرى» بالموقع بالاسم والكمية والسعر كما في البرنامج"><input type="checkbox" id="hioOther" ${other ? 'checked' : ''}>أضف الأصناف غير المربوطة كـ «خدمة أخرى»</label> <b id="hioCount">${picked.size} محدد</b></div>
        <div class="card">${legend()}<table><tr><th><input type="checkbox" id="hioAll"></th>${COLS.map(([k, l]) => `<th data-sort="${k}">${l} ${f.sort === k ? (f.asc ? '▲' : '▼') : ''}</th>`).join('')}</tr>
        ${rows.map(a => `<tr class="row" data-open="${esc(a.approval_id)}" style="background:${tone(a.status)[0]}"><td style="border-right:6px solid ${tone(a.status)[1]}"><input type="checkbox" data-id="${esc(a.approval_id)}" ${a.missing && !other ? 'disabled' : picked.has(a.approval_id) ? 'checked' : ''}></td><td dir="ltr">${esc(a.approval_number)}</td><td>${esc(a.issue_date)}</td><td>${esc(a.patient_name)}</td><td>${a.lines}</td><td class="bad">${a.missing ? a.missing + (other ? ' ← خدمة أخرى' : '') : ''}</td><td>${money(a.value)}</td><td>${esc(SITE[a.site_state])} ${a.invoice_no ? esc(a.invoice_no) : ''}</td><td>${esc(JOB[a.status])}</td></tr>`).join('') || '<tr><td colspan="9">لا توجد نتائج</td></tr>'}</table>${pager(d.total, f.n)}</div>`;
    },
    async sent() {
      const d = await page('hio_submitted?select=approval_id,approval_number,patient_name,invoice_no,total,submitted_at&order=submitted_at.desc', f.n);
      return `<div class="card"><table><tr><th>الموافقة</th><th>المريض</th><th>رقم الفاتورة</th><th>القيمة</th><th>تاريخ التسجيل</th><th></th></tr>${d.rows.map(r => `<tr><td dir="ltr">${esc(r.approval_number)}</td><td>${esc(r.patient_name)}</td><td>${esc(r.invoice_no)}</td><td>${money(r.total)}</td><td>${esc(r.submitted_at.slice(0, 10))}</td><td><button class="btn alt" data-undo="${esc(r.approval_id)}">تراجع</button></td></tr>`).join('') || '<tr><td colspan="6">لا توجد</td></tr>'}</table>${pager(d.total, f.n)}</div>`;
    },
    async map() {
      await loadItems();
      const name = Object.fromEntries(items.map(i => [i.hio_key, i.item_name])), q = mf.q.replace(/[*&]/g, ' ').trim();
      const d = await page(`v_hio_unmapped?select=*${q ? '&item_name=ilike.' + encodeURIComponent(`*${q}*`) : ''}&order=${mf.sort}.desc,service_item_id`, mf.n);
      return `<datalist id="hioItems">${items.map(i => `<option value="${esc(i.hio_key)} | ${esc(i.item_name)} | ${money(i.contract_price)}">`).join('')}</datalist>
        <div class="card"><input id="hioMq" placeholder="ابحث في أصناف البرنامج" value="${esc(mf.q)}"><select id="hioMs">${[['value', 'الأعلى قيمة'], ['approvals', 'الأكثر موافقات'], ['lines', 'الأكثر تكراراً']].map(([k, l]) => `<option value="${k}" ${mf.sort === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
        <p>اكتب اسم أو كود صنف الموقع ثم اختره من القائمة. يُحفظ الربط ويُطبَّق على كل صرف لاحق. راجع التركيز وحجم العبوة.</p></div>
        <div class="card"><table><tr><th>صنف البرنامج</th><th>السطور</th><th>الموافقات</th><th>القيمة</th><th>صنف الموقع</th><th></th></tr>${d.rows.map(r => `<tr><td>${esc(r.item_name)}</td><td>${r.lines}</td><td>${r.approvals}</td><td>${money(r.value)}</td>
        <td><input list="hioItems" size="55" data-item="${r.service_item_id}" value="${r.suggestion ? esc(`${r.suggestion} | ${name[r.suggestion]}`) : ''}">${r.suggestion ? '<small>اقتراح غير معتمد</small>' : ''}</td><td><button class="btn" data-save="${r.service_item_id}">ربط</button></td></tr>`).join('') || '<tr><td colspan="6">كل الأصناف مربوطة</td></tr>'}</table>${pager(d.total, mf.n)}</div>`;
    },
    async prices() {
      const d = await page('hio_price_conflicts?select=*&order=status.desc,detected_at.desc', f.n), ids = d.rows.map(r => r.approval_id);
      const ap = ids.length ? Object.fromEntries((await get(`v_hio_approvals2?select=approval_id,approval_number,patient_name&approval_id=in.(${ids})`)).map(a => [a.approval_id, a])) : {};
      const S = { OPEN: 'بانتظار المراجعة', FORCED: 'إرسال إجباري معتمد', PRICE_FIXED: 'تم تصحيح سعر البرنامج' };
      return `<div class="card"><p>الموقع يفرض سعراً مختلفاً. البند المفتوح لا يُضاف حتى تقرر (أو حتى توافق على فرق السعر عند «إضافة الناقص»). بعد الاعتماد أعد «إضافة الناقص» (يُضاف بسعر الموقع).</p><table><tr><th>الموافقة</th><th>المريض</th><th>الصنف</th><th>سعر البرنامج</th><th>سعر الموقع</th><th>الحالة</th><th>القرار</th></tr>${d.rows.map(r => `<tr><td dir="ltr">${esc(ap[r.approval_id]?.approval_number)}</td><td>${esc(ap[r.approval_id]?.patient_name)}</td><td>${esc(r.item_name)}</td><td>${money(r.app_price)}</td><td class="bad">${money(r.site_price)}</td><td>${S[r.status]}<br><small>${r.decided_by ? esc(`${r.decided_by}: ${r.note}`) : ''}</small></td><td><button class="btn" data-dec="${r.id}" data-s="FORCED">إرسال إجباري</button><button class="btn alt" data-dec="${r.id}" data-s="PRICE_FIXED">صححت السعر</button></td></tr>`).join('')}</table></div>${pager(d.total, f.n)}`;
    },
    async help() {
      return `<div class="card"><h3>خطوات العمل</h3><ol style="list-style:decimal;padding-inline-start:20px"><li>من «ربط الأصناف» اربط الأصناف الأعلى قيمة أولاً.</li><li>من القائمة حدّد الموافقات ثم «تحديث حالة الموقع» (لا يغيّر شيئاً).</li><li>«مقارنة المحدد» تعرض الفرق مع الفاتورة المعلقة (حتى ٢٠ موافقة، بدون تغيير).</li><li>«إضافة الناقص» تضيف البنود الناقصة فقط ثم تعيد المقارنة.</li><li>إن كانت الموافقة بها أصناف غير موجودة بالموقع: فعّل «أضف الأصناف غير المربوطة كخدمة أخرى» فتصبح الموافقة قابلة للتحديد، ويُضاف كل صنف في خانة «خدمة أخرى» بالموقع باسمه وكميته وسعره كما في البرنامج.</li></ol>
        <p>القرار الجديد يُقبل يدوياً على الموقع أولاً. لا يوجد رفع مرفقات ولا إرسال. «يحتاج مراجعة» = اختلاف كمية أو بنود زيادة. سطر «صنف آخر» لا يمكن ربطه من هنا، ويُضاف كخدمة أخرى عند تفعيل الخيار. الصنف المربوط يُضاف دائماً بكوده.</p></div>`;
    },
  };
  const paging = o => qa('[data-page]').forEach(b => { b.onclick = () => { o.n += +b.dataset.page; render(); }; });
  const wire = {
    prices() {
      paging(f);
      qa('[data-dec]').forEach(b => { b.onclick = async () => { const note = prompt('سبب القرار (يُحفظ مع اسمك):'); if (!note) return; try { await rpc('hio_price_decide', { p_id: +b.dataset.dec, p_status: b.dataset.s, p_note: note }); render(); } catch (x) { alert(x.message); } }; });
    },
    sent() {
      paging(f);
      qa('[data-undo]').forEach(b => { b.onclick = async () => { if (confirm('إرجاعها إلى قائمة غير المرسلة؟')) { await rpc('hio_unmark_submitted', { p_id: b.dataset.undo }).catch(x => alert(x.message)); render(); } }; });
    },
    stats() {
      qa('[data-go]').forEach(c => { c.onclick = () => { const g = c.dataset.go; f = fresh(); f.ready = g === 'all' ? '' : g; tab = g === 'map' ? 'map' : 'list'; render(); }; });
      qa('[data-month]').forEach(r => { r.onclick = () => { const [y, m] = r.dataset.month.split('-'); f = fresh(); f.from = `${y}-${m}-01`; f.to = `${y}-${m}-${new Date(y, m, 0).getDate()}`; tab = 'list'; render(); }; });
    },
    list() {
      paging(f);
      const set = () => { picked.clear(); f.n = 0; render(); };
      $('hioQ').onchange = e => { f.q = e.target.value; set(); };
      qa('[data-f]').forEach(e => { e.onchange = () => { f[e.dataset.f] = e.value; set(); }; });
      $('hioOther').onchange = e => { other = e.target.checked; picked.clear(); render(); };
      $('hioPrice').onchange = e => { anyPrice = e.target.checked; };
      $('hioReset').onclick = () => { f = fresh(); set(); };
      qa('[data-status]').forEach(b => { b.onclick = () => { f.status = f.status === b.dataset.status ? '' : b.dataset.status; set(); }; });
      qa('[data-sort]').forEach(h => { h.onclick = () => { f.asc = f.sort === h.dataset.sort && !f.asc; f.sort = h.dataset.sort; f.n = 0; render(); }; });
      qa('[data-id]').forEach(c => { c.onclick = e => e.stopPropagation(); c.onchange = () => { c.checked ? picked.add(c.dataset.id) : picked.delete(c.dataset.id); $('hioCount').textContent = picked.size + ' محدد'; }; });
      $('hioAll').onchange = e => qa('[data-id]:not(:disabled)').forEach(c => { c.checked = e.target.checked; c.onchange(); });
      qa('[data-open]').forEach(tr => { tr.onclick = e => { if (!e.target.closest('input')) open(tr).catch(x => alert(x.message)); }; });
      qa('[data-act]').forEach(b => { b.onclick = () => start(b.dataset.act); });
      $('hioMark').onclick = async () => {
        if (!picked.size) return alert('حدّد موافقة واحدة على الأقل');
        if (!confirm(`تأكيد: تم إرسال ${picked.size} فاتورة على موقع الهيئة؟ (تسجيل فقط، لا يرسل شيئاً)`)) return;
        try { await rpc('hio_mark_submitted', { p_ids: [...picked] }); picked.clear(); render(); } catch (x) { alert(x.message); }
      };
      $('hioCsv').onclick = async () => {
        const data = await all(filters()), cell = v => `"${String(v ?? '').replace(/^[=+\-@]/, "'$&").replace(/"/g, '""')}"`;
        const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['\ufeff' + [COLS.map(c => c[1]), ...data.map(r => COLS.map(c => r[c[0]]))].map(r => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv' })); a.download = 'hio-unclaimed.csv'; a.click();
      };
    },
    map() {
      paging(mf);
      $('hioMq').onchange = e => { mf.q = e.target.value; mf.n = 0; render(); };
      $('hioMs').onchange = e => { mf.sort = e.target.value; mf.n = 0; render(); };
      qa('[data-save]').forEach(b => { b.onclick = async () => {
        const key = document.querySelector(`#${SEC} [data-item="${b.dataset.save}"]`).value.split('|')[0].trim(), hit = items.find(i => i.hio_key === key);
        if (!hit) return alert('اختر صنفاً من القائمة');
        if (!confirm(`ربط بالصنف: ${hit.item_name}؟`)) return;
        try { await req('rpc/hio_map', { method: 'POST', body: JSON.stringify({ p_item: +b.dataset.save, p_key: key }) }); render(); } catch (x) { alert(x.message); }
      }; });
    },
  };
  const rpc = (name, body) => req('rpc/' + name, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const loadItems = async () => { if (!items) items = await all('hio_items?select=hio_key,item_name,contract_price&order=hio_key'); };
  // contract price of the map the site will receive (split items and drugs without a price are not compared)
  async function prices(lines) {
    const ids = [...new Set(lines.map(l => l.service_item_id).filter(Boolean))], out = {};
    for (let i = 0; i < ids.length; i += 200) (await all(`v_hio_item_map_ready?select=service_item_id,contract_price,parts&service_item_id=in.(${ids.slice(i, i + 200)})&order=service_item_id,is_preferred.desc,hio_key`))
      .forEach(m => { if (!(m.service_item_id in out)) out[m.service_item_id] = m.parts > 1 ? null : m.contract_price; });
    return out;
  }
  const clash = (l, p) => p[l.service_item_id] != null && Math.abs(p[l.service_item_id] - l.unit_price) > 0.01;
  async function open(tr) {
    if (tr.nextElementSibling?.dataset.detail) return tr.nextElementSibling.remove();
    const a = rows.find(r => r.approval_id === tr.dataset.open);
    const lines = await all(`v_hio_details?select=*&approval_id=eq.${a.approval_id}&order=service_date,purchase_id`);
    await loadItems(); const price = await prices(lines);
    if (tr.nextElementSibling?.dataset.detail) return;   // a second click while loading
    tr.insertAdjacentHTML('afterend', `<tr data-detail="1"><td colspan="9" style="background:#f8fafc"><b>${esc(a.patient_name)}</b> · ${esc(a.national_id)}
      <table><tr><th>تاريخ الصرف</th><th>صنف البرنامج</th><th>الكمية</th><th>السعر</th><th>الإجمالي</th><th>صنف الموقع</th></tr>${lines.map(l => `<tr><td>${esc(l.service_date)}</td><td>${esc(l.item_name)}</td><td>${esc(l.quantity)}</td><td>${money(l.unit_price)}</td><td>${money(l.quantity * l.unit_price)}</td><td class="${l.mapped ? '' : 'bad'}">${l.mapped ? `${esc(l.hio)} ${clash(l, price) ? `<span class="bad">· سعر العقد ${money(price[l.service_item_id])}</span>` : ''} <button class="btn alt" data-unmap="${l.service_item_id}">فك الربط</button>` : l.service_item_id ? `<input list="hioPick" size="40" placeholder="غير مربوط: اكتب اسم أو كود"><button class="btn" data-map="${l.service_item_id}">ربط</button><small> أو يُضاف كخدمة أخرى</small>` : 'صنف آخر (يُضاف كخدمة أخرى)'}</td></tr>`).join('')}</table>
      ${(a.log || []).map(x => `<div dir="ltr" class="bad">${esc(x)}</div>`).join('')}
      ${a.diff ? `<h4>آخر مقارنة مع الموقع</h4><table><tr><th>الكود</th><th>البند</th><th>البرنامج (كمية/سعر)</th><th>الموقع (كمية/سعر)</th><th>النتيجة</th></tr>${a.diff.map(d => `<tr class="${d.state === 'ok' ? '' : 'bad'}"><td>${d.list === 'O' ? 'خدمة أخرى' : esc(d.code)}</td><td>${esc(d.name)}</td><td>${esc(d.app_qty)} / ${esc(d.app_price)}</td><td>${esc(d.site_qty)} / ${esc(d.site_price)}</td><td>${DIFF[d.state]}</td></tr>`).join('')}</table>` : ''}</td></tr>`);
    const box = tr.nextElementSibling;
    box.firstElementChild.insertAdjacentHTML('beforeend', `<datalist id="hioPick">${items.map(i => `<option value="${esc(i.hio_key)} | ${esc(i.item_name)} | ${money(i.contract_price)}">`).join('')}</datalist>`);
    const reload = async () => { box.remove(); await open(tr); };
    box.querySelectorAll('[data-map]').forEach(b => { b.onclick = async () => {
      const hit = items.find(i => i.hio_key === b.previousElementSibling.value.split('|')[0].trim());
      if (!hit) return alert('اختر صنفاً من القائمة');
      if (!confirm(`ربط بالصنف: ${hit.item_name}؟ يُطبَّق على كل صرف لهذا الصنف.`)) return;
      try { await rpc('hio_map', { p_item: +b.dataset.map, p_key: hit.hio_key }); await reload(); } catch (x) { alert(x.message); }
    }; });
    box.querySelectorAll('[data-unmap]').forEach(b => { b.onclick = async () => {
      if (!confirm('فك ربط هذا الصنف في كل الموافقات؟')) return;
      try { await rpc('hio_unmap', { p_item: +b.dataset.unmap }); await reload(); } catch (x) { alert(x.message); }
    }; });
    await planPanel(tr, a, lines);
  }
  async function planPanel(tr, a, lines) {
    const id = a.approval_id, days = [...new Set(lines.map(l => String(l.service_date || '').slice(0, 10)).filter(Boolean))].sort();
    const [[ap], [saved], stays] = await Promise.all([get(`approvals?select=description,issue_date&id=eq.${id}`), get(`hio_plan?approval_id=eq.${id}`), get(`purchases?select=stay_to&approval_id=eq.${id}&stay_to=not.is.null&claim_id=is.null&order=stay_to.desc&limit=1`)]);
    const p = saved || (stays.length ? { kind: 'in', bill_from: ap.issue_date, bill_to: stays[0].stay_to } : { kind: 'out', bill_from: days[0], bill_to: days[0] });
    const box = document.createElement('div'); box.className = 'card';
    box.innerHTML = `<b>فاتورة الموقع</b><p>${esc(ap.description)}</p><p>أيام الصرف: ${days.join(' ، ')}</p>
      <select class="k"><option value="out">خارجي (يوم الصرف)</option><option value="in" ${p.kind === 'in' ? 'selected' : ''}>داخلي (من تاريخ الموافقة لنهاية الإقامة)</option></select>
      من <input type="date" class="s" value="${String(p.bill_from || '').slice(0, 10)}"> إلى <input type="date" class="e" value="${String(p.bill_to || '').slice(0, 10)}"><button class="btn save">حفظ الفترة</button>
      <p>ملفات المطالبة PDF لهذه الفاتورة: <input type="file" accept="application/pdf" multiple class="f"><button class="btn up">رفع</button> <span class="n"></span></p>`;
    tr.nextElementSibling.firstElementChild.prepend(box);
    const q = c => box.querySelector('.' + c), store = API.replace('rest/v1/', 'storage/v1/object/');
    const auth = () => { const h = { ...w.getHeaders() }; delete h['Content-Type']; return h; };
    const count = async () => { const r = await fetch(store + 'list/hio-docs', { method: 'POST', headers: { ...auth(), 'Content-Type': 'application/json' }, body: JSON.stringify({ prefix: `${id}/${q('s').value}` }) }); q('n').textContent = r.ok ? `${(await r.json()).length} ملف محفوظ` : 'تعذر قراءة الملفات'; };
    q('k').onchange = () => { if (q('k').value === 'in') { q('s').value = ap.issue_date; q('e').value = stays[0]?.stay_to?.slice(0, 10) || ''; } else q('s').value = q('e').value = days[0]; count(); };
    q('s').onchange = () => { if (q('k').value === 'out') q('e').value = q('s').value; count(); };
    q('save').onclick = async () => {
      try { await req('hio_plan?on_conflict=approval_id', { method: 'POST', headers: { 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates' }, body: JSON.stringify({ approval_id: id, kind: q('k').value, bill_from: q('s').value, bill_to: q('e').value, updated_at: new Date().toISOString() }) }); alert('حُفظت الفترة'); } catch (x) { alert(x.message); }
    };
    q('up').onclick = async () => {
      let i = 0;
      for (const file of [...q('f').files].sort((x, y) => x.name.localeCompare(y.name, undefined, { numeric: true }))) {
        const r = await fetch(`${store}hio-docs/${id}/${q('s').value}/${Date.now()}_${String(i++).padStart(3, '0')}.pdf`, { method: 'POST', headers: { ...auth(), 'Content-Type': 'application/pdf' }, body: file });
        if (!r.ok) return alert(await r.text());
      }
      count();
    };
    count();
  }
  // the refusals the worker would raise, found before a run starts (same codes as in the job log and the Actions log)
  async function preflight(ids) {
    const sid = x => String(x), list = ids.join(',');
    const lines = await all(`v_hio_details?select=approval_id,purchase_id,item_name,quantity,unit_price,mapped,service_date&approval_id=in.(${list})&order=purchase_id`);
    const plans = new Set((await all(`hio_plan?select=approval_id&approval_id=in.(${list})`)).map(x => sid(x.approval_id)));
    const stays = new Set((await all(`purchases?select=approval_id&approval_id=in.(${list})&stay_to=not.is.null&claim_id=is.null`)).map(x => sid(x.approval_id)));
    const out = [];
    for (const id of ids) {
      const ls = lines.filter(l => sid(l.approval_id) === sid(id)), no = rows.find(r => sid(r.approval_id) === sid(id))?.approval_number || id;
      if (!ls.length) { out.push(`${no}: [NO_UNCLAIMED_LINES] لا يوجد صرف غير مطالب به`); continue; }
      const days = new Set(ls.map(l => String(l.service_date || '').slice(0, 10)).filter(Boolean));
      if (!plans.has(sid(id)) && !stays.has(sid(id)) && days.size > 1) out.push(`${no}: [NO_BILL_PERIOD] عدة تواريخ صرف بلا فترة فاتورة: افتح الموافقة واحفظ «الفترة»`);
      const un = ls.filter(l => !l.mapped);
      if (un.length && !other) out.push(`${no}: [UNMAPPED_ITEM] ${un.length} صنف غير مربوط: اربطه أو فعّل «خدمة أخرى»`);
      if (un.length && other) {
        if (un.some(l => !String(l.item_name || '').trim())) out.push(`${no}: [UNMAPPED_NO_NAME] صنف غير مربوط بلا اسم`);
        if (un.some(l => !(+l.unit_price > 0) || !(+l.quantity > 0))) out.push(`${no}: [UNMAPPED_NO_QTY_OR_PRICE] صنف غير مربوط بلا سعر أو كمية`);
      }
    }
    return out;
  }
  async function start(mode) {
    const ids = mode === 'sync' && !picked.size ? rows.map(a => a.approval_id) : [...picked];
    if (!ids.length) return alert('حدّد موافقة واحدة على الأقل');
    if (mode !== 'sync' && ids.length > 20) return alert('الحد ٢٠ موافقة في التشغيلة');
    if (mode !== 'sync') try {
      const bad = await preflight(ids);
      if (bad.length) return alert(`لن تبدأ التشغيلة: ${bad.length} موافقة بها مشكلة ستوقفها (الكود بين الأقواس):\n${bad.slice(0, 8).join('\n')}${bad.length > 8 ? '\n…' : ''}`);
    } catch (x) { return alert(x.message); }
    if (mode === 'apply' && !confirm(`إضافة البنود الناقصة إلى ${ids.length} فاتورة على موقع الهيئة (بدون رفع أو إرسال)؟`)) return;
    let allowPrice = mode === 'apply' && anyPrice;
    if (mode === 'apply') try {
      const lines = await all(`v_hio_details?select=approval_id,purchase_id,service_item_id,item_name,quantity,unit_price,mapped&approval_id=in.(${ids})&order=purchase_id`), p = await prices(lines);
      const bad = lines.filter(l => l.mapped && clash(l, p)), free = other ? lines.filter(l => !l.mapped) : [];
      if (free.length) {
        const noPrice = free.filter(l => !(+l.unit_price > 0) || !(+l.quantity > 0));
        if (noPrice.length) return alert(`${noPrice.length} صنف بلا سعر أو كمية، مثل: ${noPrice.slice(0, 3).map(l => l.item_name).join('، ')}\nالموقع يطلب الاسم والكمية والسعر. عدّلها في الصرف أولاً.`);
        if (!confirm(`${free.length} سطر بلا كود هيئة سيُضاف كـ «خدمة أخرى» بقيمة ${money(free.reduce((t, l) => t + l.quantity * l.unit_price, 0))} ج.م، مثل:\n${free.slice(0, 5).map(l => `${l.item_name}: ${l.quantity} × ${l.unit_price}`).join('\n')}\nقد ترفضها الهيئة عند المراجعة. متابعة؟`)) return;
      }
      // differences the site itself reported on an earlier run: the contract price cannot show these
      const open = allowPrice ? [] : await all(`hio_price_conflicts?select=item_name,app_price,site_price&status=eq.OPEN&approval_id=in.(${ids})&order=id`);
      if (open.length) allowPrice = confirm(`${open.length} بند رفضه الموقع سابقاً لاختلاف السعر:\n${open.slice(0, 5).map(c => `${c.item_name}: البرنامج ${c.app_price} / الموقع ${c.site_price}`).join('\n')}\nOK = أضفه بسعر الموقع (وأي بند آخر يختلف سعره في هذه التشغيلة)\nCancel = شغّل بدونه`);
      if (bad.length && !allowPrice) {
        if (!confirm(`${bad.length} بند بسعر مختلف عن العقد، مثل:\n${bad.slice(0, 5).map(l => `${l.item_name}: ${l.unit_price} / ${p[l.service_item_id]}`).join('\n')}\nاضغط موافق (OK) لإضافتها. أي بند يفرض الموقع له سعراً مختلفاً في هذه التشغيلة (حتى غير المذكور هنا) يُضاف بسعر الموقع.`)) return;
        allowPrice = true;
      }
    } catch (x) { return alert(x.message); }
    try {
      const r = await fn({ action: 'start', mode, ids, allow_extra: $('hioExtra').checked, allow_other: other, allow_price: allowPrice });
      if (allowPrice && r.stored_allow_price !== true) {   // an old function would silently block the items again
        await fn({ action: 'cancel' }).catch(() => {});
        return alert('لم تُسجَّل الموافقة على فرق السعر، فأُلغيت التشغيلة.\nالسبب: دالة hio في Supabase قديمة (انشر index.ts الجديد) أو عمود allow_price غير موجود (شغّل hio_accept_price.sql).');
      }
      if (other && r.stored_allow_other !== true) {   // the run would refuse every unmapped item: stop it now and say why
        await fn({ action: 'cancel' }).catch(() => {});
        return alert('لم يُسجَّل خيار «خدمة أخرى» في التشغيلة، فأُلغيت.\nالسبب: دالة hio في Supabase قديمة (انشرها من index.ts الجديد) أو عمود allow_other غير موجود (شغّل hio_other_service.sql).');
      }
      seen = ''; watch();
    } catch (x) { alert(x.message); }
  }
  async function watch() {
    clearTimeout(timer);
    let active = true;
    try {
      const [run] = await get('hio_run?id=eq.1&select=status,mode,message,done,ids,captcha_image');
      active = ['QUEUED', 'RUNNING', 'WAITING_CAPTCHA', 'CANCEL'].includes(run.status);
      const key = `${run.status}|${run.done}|${(run.captcha_image || '').slice(-30)}`;
      if (key !== seen && $('hioRun')) {
        const first = !seen; seen = key;
        $('hioRun').innerHTML = run.status === 'IDLE' ? '' : `<div class="card"><b>آخر تشغيلة: ${esc(RUN[run.status])}</b> ${run.mode !== 'sync' ? `${run.done} / ${run.ids.length}` : ''} <span dir="ltr">${run.message ? esc(run.message) : ''}</span>
          ${active ? '<button class="btn alt" id="hioCancel">إلغاء</button>' : ''}${run.captcha_image ? `<p><img src="${esc(run.captcha_image)}" alt="captcha"><input id="hioCode" autocomplete="off"><button class="btn" id="hioSend">إرسال الكود</button></p>` : ''}</div>`;
        if ($('hioCancel')) $('hioCancel').onclick = () => fn({ action: 'cancel' }).catch(x => alert(x.message));
        if ($('hioSend')) $('hioSend').onclick = () => fn({ action: 'captcha', code: $('hioCode').value }).catch(x => alert(x.message));
        if (!first && tab === 'list') render();
      }
    } catch (_) { /* try again */ }
    if (active && $('hioRun')) timer = setTimeout(watch, 3000);
  }
  w.loadHioSubmit = () => {
    let s = $(SEC);
    if (!s) { s = document.createElement('div'); s.id = SEC; s.className = 'section'; (document.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen') || document.body).appendChild(s); }
    s.innerHTML = `<style>${CSS}</style><div class="card"><h2 style="font-size:20px;font-weight:700">مطالبات التأمين الصحي — الرفع لموقع الهيئة</h2><div class="tabs">${Object.entries(TABS).map(([k, v]) => `<button data-tab="${k}">${v}</button>`).join('')}</div></div><div id="hioRun"></div><div id="hioBody"></div>`;
    qa('[data-tab]').forEach(b => { b.onclick = () => { tab = b.dataset.tab; render(); }; });
    seen = ''; render(); watch();
  };
})(window);
