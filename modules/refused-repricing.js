/* Refused bills repricing (2017 price list). Read-only. LOADER: window.loadRefusedRepricing(), window.refusedRepricingReady */
(function (w) {
  'use strict';
  const API = 'https://mafonoitqwwztotgigjg.supabase.co/rest/v1/', SEC = 'refusedRepricingSection', ID = 'rbrm', TITLE = 'إعادة تسعير المطالبات المرفوضة';
  const STATES = { NOT_CHECKED: 'لم يتم التحقق', OUTSTANDING: 'تحتاج إعادة تسعير', REPRICED_AWAITING_RESUBMIT: 'تم التسعير ولم ترسل', REFUSED_OTHER_REASON: 'مرفوضة لسبب آخر', RESUBMITTED: 'أعيد إرسالها', APPROVED: 'معتمدة' };
  const S = { page: 0, state: '', q: '' }, $ = id => document.getElementById(id);
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
  const money = v => Number(v || 0).toLocaleString('en-US', { maximumFractionDigits: 2 });
  async function api(path, opt = {}) {
    const r = await fetch(API + path, { ...opt, headers: { ...w.getHeaders(), ...opt.headers } });
    if (!r.ok) throw new Error(await r.text());
    return r;
  }
  const fail = e => { $('rbrmBody').innerHTML = `<tr><td colspan="7" class="p-4 text-red-600">${esc(e.message)}</td></tr>`; };
  const filter = () => (S.state ? `&state=eq.${S.state}` : '') + (S.q ? `&or=(receipt_id.eq.${S.q},decree_number.eq.${S.q},national_id.eq.${S.q})` : '');
  async function cards() {
    const rows = await (await api('rpc/rbrm_summary', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).json();
    $('rbrmCards').innerHTML = rows.map(r => `<div class="border rounded-lg p-3"><div class="text-sm">${STATES[r.state]}</div><b class="text-xl">${money(r.bills)}</b>
      <div class="text-xs">قبل ${money(r.value_2023)} · بعد ${money(r.value_2017)}<br>الفرق ${money(r.reduction)}</div></div>`).join('') || 'لا توجد بيانات';
  }
  async function table() {
    const r = await api(`rbrm_bills?select=*&order=reduction.desc,receipt_id&limit=50&offset=${S.page * 50}${filter()}`, { headers: { Prefer: 'count=exact' } });
    const total = Number((r.headers.get('content-range') || '/0').split('/')[1]), rows = await r.json();
    $('rbrmBody').innerHTML = rows.map(b => `<tr class="border-t cursor-pointer" data-id="${esc(b.receipt_id)}">${[b.receipt_id, b.decree_number, b.national_id, STATES[b.state], money(b.value_2023), money(b.value_2017), money(b.reduction)].map(v => `<td class="p-2">${esc(v)}</td>`).join('')}</tr>`).join('');
    $('rbrmInfo').textContent = `${total} مطالبة · صفحة ${S.page + 1}`;
    $('rbrmPrev').disabled = !S.page; $('rbrmNext').disabled = (S.page + 1) * 50 >= total;
  }
  async function lines(tr) {
    if (tr.nextElementSibling?.dataset.lines) return tr.nextElementSibling.remove();
    const rows = await (await api(`rbrm_lines?receipt_id=eq.${encodeURIComponent(tr.dataset.id)}&order=line_no`)).json();
    tr.insertAdjacentHTML('afterend', `<tr data-lines="1"><td colspan="7" class="p-3 text-xs">${rows.map(l => `${esc(l.dispensing_date)} · ${esc(l.item_name)} (${esc(l.service_code)}) × ${l.qty}: ${money(l.unit_2023)} ← ${money(l.price_2017)}`).join('<br>')}</td></tr>`);
  }
  async function exportXlsx() {
    if (!w.XLSX) return alert('XLSX library not loaded');
    const all = [], f = filter();
    for (let o = 0; ; o += 1000) {
      const part = await (await api(`rbrm_export?select=*&order=${encodeURIComponent('"Bill_No (Receipt_ID)"')},line_no&limit=1000&offset=${o}${f.replace('receipt_id.eq', encodeURIComponent('"Bill_No (Receipt_ID)"') + '.eq').replace('decree_number.eq', 'Decree_Number.eq').replace('national_id.eq', 'National_ID.eq')}`)).json();
      all.push(...part.map(({ state, line_no, ...row }) => row));
      if (part.length < 1000) break;
    }
    const wb = w.XLSX.utils.book_new();
    w.XLSX.utils.book_append_sheet(wb, w.XLSX.utils.json_to_sheet(all), 'Sheet1');
    w.XLSX.writeFile(wb, 'All_Labs_To_Be_Repriced.xlsx');
  }
  async function open() {
    let sec = $(SEC);
    if (!sec) { sec = document.createElement('section'); sec.id = SEC; document.querySelector('main')?.appendChild(sec) || document.body.appendChild(sec); }
    if (!w.AccessControl) { sec.textContent = 'تعذّر التحقق من الصلاحيات'; return; }
    if (!w.AccessControl.guard(SEC, ID, TITLE)) return;
    sec.innerHTML = `<div dir="rtl" class="p-4 space-y-3"><h2 class="text-xl font-bold">${TITLE}</h2><div id="rbrmCards" class="grid grid-cols-2 md:grid-cols-3 gap-2"></div>
      <div class="flex flex-wrap gap-2"><input id="rbrmQ" class="border rounded p-2" placeholder="مطالبة / قرار / رقم قومي"><select id="rbrmState" class="border rounded p-2"><option value="">كل الحالات</option>${Object.entries(STATES).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select>
      ${w.AccessControl.canUse(ID, 'export') ? '<button id="rbrmExport" class="border rounded p-2">تصدير Excel</button>' : ''}</div>
      <div class="overflow-x-auto"><table class="w-full text-sm text-right"><thead><tr>${['المطالبة', 'القرار', 'الرقم القومي', 'الحالة', 'قبل', 'بعد', 'الفرق'].map(h => `<th class="p-2">${h}</th>`).join('')}</tr></thead><tbody id="rbrmBody"></tbody></table></div>
      <button id="rbrmPrev" class="border rounded px-3">السابق</button> <span id="rbrmInfo"></span> <button id="rbrmNext" class="border rounded px-3">التالي</button></div>`;
    const reload = () => table().catch(fail);
    $('rbrmQ').onchange = e => { S.q = e.target.value.replace(/\D/g, ''); S.page = 0; reload(); };
    $('rbrmState').onchange = e => { S.state = e.target.value; S.page = 0; reload(); };
    $('rbrmQ').value = S.q; $('rbrmState').value = S.state;
    $('rbrmPrev').onclick = () => { S.page--; reload(); };
    $('rbrmNext').onclick = () => { S.page++; reload(); };
    $('rbrmBody').onclick = e => { const tr = e.target.closest('tr[data-id]'); if (tr) lines(tr).catch(fail); };
    if ($('rbrmExport')) $('rbrmExport').onclick = () => exportXlsx().catch(fail);
    cards().catch(fail); reload();
  }
  w.loadRefusedRepricing = open; w.refusedRepricingReady = true;
})(window);
