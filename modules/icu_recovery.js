/**
 * ICU recovery - outdated (unclaimable) balances, recovery through other decrees, coverage alerts.
 * All money figures come from the SQL views (icu_recovery_cases_v / icu_coverage_alerts_v); writes go
 * only through the icu_recovery_* RPCs, which validate again on the server.
 */
(function () {
    'use strict';
    const URL_ = 'https://mafonoitqwwztotgigjg.supabase.co/rest/v1/';
    const TOL = () => window.ICU_CLOSE_TOLERANCE || 100;     // a balance of this many EGP or less is ignored: the case is closed
    const STATUS = {
        closed_small: ['مغلق - المتبقي ≤ 100 ج.م (مُتجاوز عنه)', 'bg-emerald-100 text-emerald-700'],
        closed_claimed: ['مُطالَب بالكامل ومغلق (المتبقي ≤ 100 ج.م)', 'bg-emerald-100 text-emerald-700'],
        verification_error: ['تعذر التحقق', 'bg-red-100 text-red-700'],
        incomplete_read: ['قراءة القرارات غير مكتملة', 'bg-red-50 text-red-700'],
        no_balance: ['لا يوجد رصيد متبقٍ بالقرارات', 'bg-slate-200 text-slate-700'],
        pending_request: ['طلب قرار قيد الدراسة', 'bg-amber-100 text-amber-800'],
        pending_investigation: ['بانتظار فحص القرارات', 'bg-gray-100 text-gray-700'],
        pending_allocation: ['بانتظار التوزيع', 'bg-blue-100 text-blue-700'],
        pending_billing: ['بانتظار الفوترة على قرار آخر', 'bg-indigo-100 text-indigo-700'],
        partially_recovered: ['مُسترد جزئياً - بانتظار الباقي', 'bg-teal-100 text-teal-700'],
        billed_other_partial: ['مُفوتر على قرار آخر - يوجد متبقي', 'bg-teal-100 text-teal-800'],
        fully_recovered: ['مُسترد بالكامل', 'bg-emerald-100 text-emerald-700'],
        over_allocated: ['توزيع زائد - يحتاج مراجعة', 'bg-orange-100 text-orange-700'],
    };
    const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const num = v => Math.round((Number(v) || 0) * 100) / 100;
    const money = v => v == null ? '—' : num(v).toLocaleString('en-US', { minimumFractionDigits: 2 });
    const d10 = v => v ? String(v).slice(0, 10) : '';
    const cairoDay = v => v ? new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date(v)) : '';
    const sum = (a, f) => num(a.reduce((s, x) => s + (Number(f(x)) || 0), 0));
    const $ = id => document.getElementById(id);
    const PORTAL = { new: 'الموقع الجديد', old: 'الموقع القديم' };
    const portalName = d => (d.portals || []).map(p => PORTAL[p] || p).join(' + ') || '—';
    const toast = (m, t) => window.showToast && window.showToast(m, t || 'info');

    let D = { cases: [], decrees: [], receipts: [], allocs: [], links: [], excl: [], icu: new Set() };
    let shown = [], open = new Set(), byAdm = new Map(), loadError = '';

    /* closed by tolerance: (a) the uncovered balance itself is <= TOL, or (b) amounts were already submitted over other decrees
     * (proposed / recovered) and what is still unrecovered is <= TOL. Cases whose decrees could not be read are never auto-closed. */
    function closedBy(c) {
        if (!c || ['verification_error', 'incomplete_read'].includes(c.recovery_status)) return null;
        if (num(c.uncovered_value) <= TOL()) return 'small';
        if (num(c.proposed) + num(c.recovered) > 0 && num(c.unrecovered) <= TOL()) return 'claimed';
        return null;
    }
    const decState = d => !d ? 'unknown' : d.unreachable ? 'dead' : /م[فق]توح/.test(d.expired_text || '') ? 'open' : /مغلق/.test(d.expired_text || '') ? 'closed' : 'unknown';
    const DEC = { open: ['مفتوح - فوتر مباشرة', 'bg-emerald-600 text-white'], closed: ['مغلق - بانتظار فتح القرار', 'bg-amber-500 text-white'], unknown: ['حالة القرار غير مقروءة', 'bg-gray-300 text-gray-800'], dead: ['غير متاح', 'bg-orange-500 text-white'] };
    const decBadge = d => { const s = decState(d); return `<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold ${DEC[s][1]}">${DEC[s][0]}</span>`; };
    const ACT = { open: 'فوتر الآن', closed: 'انتظر فتح القرار ثم فوتر', unknown: 'تحقق من حالة القرار', dead: 'القرار غير متاح' };
    // what still has to be billed for a case: its active allocations with an unbilled rest. Closed-by-tolerance cases are not listed (a remainder <= 100 is ignored).
    const toBillOf = c => closedBy(c) ? [] : D.allocs.filter(a => Number(a.admission_id) === Number(c.admission_id) && a.state === 'active').map(a => {
        const d = D.decrees.find(x => x.decree_number === a.decree_number && x.patient_nid === a.patient_nid) || {};
        return { a, d, left: Math.max(0, num(a.proposed - linked(l => l.allocation_id === a.id))), st: decState(d) };
    }).filter(x => x.left > 0);
    const effStatus = c => { const k = closedBy(c); return k ? 'closed_' + k : c.recovery_status; };
    const headers = extra => Object.assign({}, window.getHeaders ? window.getHeaders() : {}, extra || {});
    async function fetchAll(table, filters, order) {
        const out = [];
        for (let off = 0; ; off += 1000) {
            const r = await fetch(`${URL_}${table}?select=*${filters ? '&' + filters : ''}&order=${order}`,
                { headers: headers({ Range: `${off}-${off + 999}`, 'Range-Unit': 'items' }) });
            if (!r.ok) throw new Error(`${table}: ${r.status} ${(await r.text()).slice(0, 150)}`);
            const b = await r.json(); out.push(...b);
            if (b.length < 1000) return out;
        }
    }
    async function fetchIn(table, col, vals, order) {
        const out = [];
        for (let i = 0; i < vals.length; i += 60) out.push(...await fetchAll(table, `${col}=in.(${vals.slice(i, i + 60).map(encodeURIComponent).join(',')})`, order));
        return out;
    }
    async function rpc(fn, body) {
        const r = await fetch(`${URL_}rpc/${fn}`, { method: 'POST', headers: headers({ 'Content-Type': 'application/json' }), body: JSON.stringify(body) });
        if (!r.ok) { const t = await r.text(); let m = t; try { m = JSON.parse(t).message; } catch (e) { /* raw */ } throw new Error(m); }
    }
    function allowed() {
        if (!window.getHeaders || !localStorage.getItem('access_token')) return false;
        if (window.AccessControl) return window.AccessControl.canAccess('icurevenuecycle');
        return ['admin', 'manager', 'supervisor'].includes(window.currentUserRole);
    }

    /* ── data ── */
    async function loadData() {
        const cases = await fetchAll('icu_recovery_cases_v', '', 'admission_id');
        const nids = [...new Set(cases.map(c => c.patient_nid))];
        const [decrees, receipts, allocs, excl, icuDec] = await Promise.all([
            fetchIn('icu_patient_decrees', 'patient_nid', nids, 'decree_number'),
            fetchIn('icu_decree_receipts', 'patient_nid', nids, 'registered_at,receipt_id'),
            fetchIn('icu_recovery_allocations', 'patient_nid', nids, 'id'),
            fetchIn('icu_recovery_receipt_exclusions', 'admission_id', cases.map(c => c.admission_id), 'receipt_id'),
            fetchAll('icu_stay_decrees', '', 'decree_number'),
        ]);
        const links = await fetchIn('icu_recovery_receipt_links', 'allocation_id', allocs.map(a => a.id), 'allocation_id,receipt_id');
        D = { cases, decrees, receipts, allocs, links, excl, icu: new Set(icuDec.map(d => String(d.decree_number))) };
        byAdm = new Map(cases.map(c => [Number(c.admission_id), c]));
    }
    async function load() {
        if (!allowed()) return;
        try { await loadData(); loadError = ''; }
        catch (e) { loadError = e.message; console.error('[icu_recovery]', e); }
        render();
        if (window.ircApplyFilters) window.ircApplyFilters();        // outdated badges on the stays tab
    }

    /* ── panel ── */
    const inp = 'p-2 border rounded-lg text-sm bg-white';
    function mount() {
        const p = $('ircPanelRecovery');
        if (!p || p.dataset.ready) return !!p;
        p.dataset.ready = '1';
        p.innerHTML = `<div id="irrCards" class="grid grid-cols-2 md:grid-cols-6 gap-2 mb-4"></div>
          <div class="flex flex-wrap gap-2 mb-3 items-end text-xs text-gray-500">
            <input id="irrQ" class="${inp}" placeholder="اسم / رقم قومي / رقم قرار">
            <select id="irrStatus" class="${inp}"><option value="">كل الحالات</option>${Object.entries(STATUS).map(([k, v]) => `<option value="${k}">${v[0]}</option>`).join('')}</select>
            <select id="irrPortal" class="${inp}"><option value="">كل الحسابات</option><option value="new">الحساب الجديد</option><option value="old">الحساب القديم</option></select>
            <label>خروج من<br><input type="date" id="irrFrom" class="${inp}"></label><label>إلى<br><input type="date" id="irrTo" class="${inp}"></label>
            <label>فاتورة (قرار) من<br><input type="date" id="irrRFrom" class="${inp}"></label><label>إلى<br><input type="date" id="irrRTo" class="${inp}"></label>
            <select id="irrDec" class="${inp}"><option value="">كل حالات قرار الفوترة</option><option value="open">لديه فوترة على قرار مفتوح (مباشرة)</option><option value="closed">بانتظار فتح القرار (مغلق)</option><option value="unknown">حالة القرار غير مقروءة</option></select>
            <input type="number" id="irrMin" class="${inp} w-32" placeholder="أقل متبقي">
            <select id="irrSort" class="${inp}"><option value="unrecovered">الأعلى متبقياً</option><option value="check_out_date">أقدم خروج</option><option value="patient_name">اسم المريض</option><option value="recovery_status">الحالة</option><option value="other_available">الأعلى رصيداً متاحاً</option></select>
          </div><div id="irrTable" class="overflow-x-auto"></div>`;
        p.addEventListener('input', render);
        return true;
    }
    function filtered() {
        const v = id => ($(id) && $(id).value) || '';
        const q = v('irrQ').trim().toLowerCase(), st = v('irrStatus'), po = v('irrPortal'), from = v('irrFrom'), to = v('irrTo'),
            rf = v('irrRFrom'), rt = v('irrRTo'), min = Number(v('irrMin')) || 0, key = v('irrSort') || 'unrecovered';
        return D.cases.filter(c => {
            const dec = D.decrees.filter(d => d.patient_nid === c.patient_nid);
            if (q && !`${c.patient_name} ${c.patient_nid} ${dec.map(d => d.decree_number).join(' ')}`.toLowerCase().includes(q)) return false;
            if (st && effStatus(c) !== st) return false;
            if (po && !dec.some(d => (d.portals || []).includes(po))) return false;
            if (from && d10(c.check_out_date) < from) return false;
            if (to && d10(c.check_out_date) > to) return false;
            if (num(c.unrecovered) < min) return false;
            if (v('irrDec') && !toBillOf(c).some(x => x.st === v('irrDec'))) return false;
            if ((rf || rt) && !D.receipts.some(r => r.patient_nid === c.patient_nid && (!rf || cairoDay(r.registered_at) >= rf) && (!rt || cairoDay(r.registered_at) <= rt))) return false;
            return true;
        }).sort((a, b) => ['unrecovered', 'other_available'].includes(key) ? num(b[key]) - num(a[key]) : String(key === 'recovery_status' ? effStatus(a) : a[key]).localeCompare(String(key === 'recovery_status' ? effStatus(b) : b[key]), 'ar'));
    }
    function cards(list) {
        const n = s => list.filter(c => effStatus(c) === s).length;
        const outdated = list.filter(c => c.outdated && c.recovery_status !== 'pending_request' && !closedBy(c));
        const live = list.filter(c => !closedBy(c));       // the ignored remainder of closed cases is left out of every sum
        const perPatient = [...new Map(live.map(c => [c.patient_nid, c.other_available])).values()];
        return [['حالات متقادمة', outdated.length], ['رصيد متقادم غير مغطى', money(sum(outdated, c => c.uncovered_value))],
            ['أرصدة متاحة بقرارات أخرى', money(sum(perPatient, x => x))], ['استرداد مقترح (نشط)', money(sum(live, c => c.proposed))],
            ['مُسترد فعلياً', money(sum(list, c => c.recovered))], ['غير مُسترد', money(sum(live, c => c.unrecovered))], ['مغلقة (متبقي ≤ 100)', list.length - live.length],
            ...['open', 'closed', 'unknown'].map(k => { const t = list.flatMap(toBillOf).filter(x => x.st === k); return [k === 'open' ? 'للفوترة الآن (قرار مفتوح)' : k === 'closed' ? 'بانتظار فتح القرار (مغلق)' : 'قرار غير مقروء الحالة', `${t.length} · ${money(sum(t, x => x.left))}`]; }),
            ['بانتظار الفحص', n('pending_investigation')], ['فحص غير مكتمل', n('incomplete_read')], ['لا يوجد رصيد بالقرارات', n('no_balance')], ['بانتظار التوزيع', n('pending_allocation')], ['بانتظار الفوترة', n('pending_billing')],
            ['مُسترد جزئياً', n('partially_recovered') + n('billed_other_partial')], ['مُسترد بالكامل', n('fully_recovered')],
            ['حالات بها فرق مطابقة', list.filter(c => c.discrepancies > 0).length]];
    }
    function render() {
        if (!mount()) return;
        shown = filtered();
        $('irrCards').innerHTML = cards(shown).map(([l, v]) => `<div class="border rounded-xl p-2 text-center bg-slate-50"><div class="font-extrabold text-slate-800">${v}</div><div class="text-[11px] text-gray-500">${l}</div></div>`).join('');
        if (loadError) { $('irrTable').innerHTML = `<div class="text-red-600 text-sm py-6 text-center">تعذر التحميل: ${esc(loadError)}</div>`; return; }
        const heads = ['المريض', 'الدخول / الخروج', 'فاتورة العناية', 'مغطى بقرارات العناية', 'مُفوتر عليها', 'غير مغطى', 'متاح بقرارات أخرى', 'مقترح', 'مُسترد فعلياً', 'غير مُسترد', 'الحالة'];
        $('irrTable').innerHTML = shown.length ? `<table class="w-full text-xs text-right"><thead class="bg-gray-100"><tr>${heads.map(h => `<th class="p-2">${h}</th>`).join('')}</tr></thead><tbody>${shown.map(c => {
            const s = STATUS[effStatus(c)] || [effStatus(c), ''], cb = closedBy(c);
            const warn = (!c.new_ok || !c.old_ok) && c.last_attempt_at ? `<div class="text-red-600" title="${esc(c.scan_note)}">⚠ فحص غير مكتمل</div>` : '';
            return `<tr class="border-b cursor-pointer hover:bg-slate-50" onclick="irrToggle(${c.admission_id})">
              <td class="p-2"><b>${esc(c.patient_name)}</b>${c.manual_status === 'closed' ? ' <span class="px-1.5 rounded bg-gray-200 text-gray-700">مغلقة يدوياً</span>' : ''}<div class="font-mono">${esc(c.patient_nid)}</div></td><td class="p-2">${d10(c.check_in_date)}<br>${d10(c.check_out_date)}</td>
              ${[c.bill_total, c.covered_value, c.billed_value, c.uncovered_value, c.other_available, c.proposed, c.recovered, c.unrecovered].map(v => `<td class="p-2">${money(v)}</td>`).join('')}
              <td class="p-2"><span class="px-2 py-0.5 rounded-full ${s[1]}">${s[0]}</span>${cb ? `<div class="text-gray-500">المتبقي المُتجاوز عنه: ${money(cb === 'small' ? c.uncovered_value : c.unrecovered)}</div>` : ''}${c.recovery_status === 'verification_error' ? `<div class="text-gray-500">${c.check_ok ? 'قرار عناية لم تُقرأ قيمته' : 'آخر مراجعة للإقامة بها أخطاء قراءة'}</div>` : ''}${c.recovery_status === 'incomplete_read' ? `<div class="text-gray-500">${esc(c.scan_note)}</div>` : ''}${warn}</td></tr>${open.has(Number(c.admission_id)) ? `<tr><td colspan="11" class="p-3 bg-slate-50">${details(c)}</td></tr>` : ''}`;
        }).join('')}</tbody></table>` : '<div class="text-center text-gray-400 py-10 text-sm">لا توجد حالات</div>';
    }
    const linked = f => sum(D.links.filter(f), l => l.amount);
    const canAllocate = c => c.outdated && !closedBy(c) && !['verification_error', 'pending_request', 'fully_recovered', 'no_balance'].includes(c.recovery_status);
    function details(c) {
        const allocs = D.allocs.filter(a => Number(a.admission_id) === Number(c.admission_id));
        const dec = D.decrees.filter(d => d.patient_nid === c.patient_nid).sort((a, b) => String(b.decree_date).localeCompare(String(a.decree_date)));
        const deadSet = new Set(dec.filter(d => d.unreachable).map(d => d.decree_number));
        const btn = (txt, call, cls) => `<button class="px-2 py-1 rounded border ${cls || ''}" onclick="${call}">${txt}</button>`;
        return `<div class="flex flex-wrap gap-3 mb-2">${canAllocate(c) ? btn('توزيع استرداد', `irrAllocate(${c.admission_id})`, 'bg-teal-600 text-white') : ''}
            <span>ICU تحت قرارات لم تُفوتر: <b>${money(c.icu_awaiting_billing)}</b></span>
            ${num(c.unreachable_excluded) > 0 ? `<span class="text-orange-700 font-semibold">⚠ ${c.unreachable_decrees} قرار عناية غير متاح (برتقالي) — مستبعد ${money(c.unreachable_excluded)} من التغطية</span>` : ''}<span>آخر فحص كامل: ${cairoDay(c.last_complete_at) || '—'}</span></div>
          ${allocs.map(a => { const done = linked(l => l.allocation_id === a.id); return `<div class="border rounded p-2 mb-1 bg-white">قرار <b>${esc(a.decree_number)}</b> ${a.state === 'active' ? decBadge(D.decrees.find(x => x.decree_number === a.decree_number && x.patient_nid === a.patient_nid)) : ''} — مقترح ${money(a.proposed)} — فعلي ${money(done)} — ${esc(a.created_by_name)} ${cairoDay(a.created_at)}
              ${a.state === 'active' && deadSet.has(a.decree_number) ? '<span class="text-orange-700 font-semibold">⚠ القرار غير متاح — لن تصدر عليه فواتير ولا يُحجز منه رصيد؛ ألغِ المتبقي ووزّع على قرار آخر</span> ' : ''}
              ${a.state === 'active' ? (deadSet.has(a.decree_number) ? '' : btn('تعديل', `irrAmend(${a.id})`) + ' ') + btn('إنهاء/إلغاء المتبقي', `irrRelease(${a.id})`, 'text-red-600') : `(منتهي: ${esc(a.release_reason)})`}</div>`; }).join('')}
          ${dec.length ? dec.map(d => {
              const recs = D.receipts.filter(r => r.decree_number === d.decree_number);
              const icu = D.icu.has(d.decree_number);
              return `<div class="${d.unreachable ? 'border-2 border-orange-400 bg-orange-50' : 'border bg-white'} rounded-lg p-2 mb-2"><div><b>${esc(d.decree_number)}</b> ${d10(d.decree_date)} — القيمة ${money(d.decree_value)} — المتبقي ${d.unreachable ? `<span class="line-through text-gray-400">${money(d.value_left)}</span> <b class="text-orange-700">مستبعد</b>` : `<b>${money(d.value_left)}</b>`} — ${esc(d.expired_text)} ${esc(d.status_text)} <span class="px-2 py-0.5 rounded-full text-[11px] font-semibold ${(d.portals || []).includes('new') ? 'bg-sky-100 text-sky-800' : 'bg-violet-100 text-violet-800'}">${portalName(d)}</span>
                ${decBadge(d)}
                ${icu ? '<span class="text-teal-700">(قرار عناية - محتسب في التغطية)</span>' : ''} ${d.deceased_on ? `<span class="text-red-600">تاريخ وفاة ${d10(d.deceased_on)}</span>` : ''}
                ${num(d.reconcile_diff) ? `<span class="text-red-600">⚠ فرق مطابقة ${money(d.reconcile_diff)}</span>` : ''} ${d.portal_conflict ? `<span class="text-red-600">⚠ ${esc(d.portal_conflict)}</span>` : ''}</div>
                ${d.unreachable ? `<div class="text-xs text-orange-900 bg-orange-100 border border-orange-300 rounded p-1 my-1">مظلل باللون البرتقالي على المجالس الطبية (تخطى فترة الصلاحية)${d.unreachable_since ? ' — رُصد ' + cairoDay(d.unreachable_since) : ''}: لا يمكن فتحه ولا الفوترة تحته، لذلك رصيده الظاهر على البوابة مستبعد من الرصيد المتاح ومن التوزيع. الفواتير أدناه آخر ما قُرئ قبل ذلك.</div>` : ''}
                <div class="text-gray-600">${esc(d.description) || '—'}</div>
                ${recs.map((r, i) => {
                    const mine = linked(l => l.receipt_id === r.receipt_id && allocs.some(a => a.id === l.allocation_id));
                    const ex = D.excl.find(x => x.receipt_id === r.receipt_id && Number(x.admission_id) === Number(c.admission_id));
                    const later = allocs.some(a => a.decree_number === d.decree_number && new Date(r.registered_at) >= new Date(a.created_at));
                    return `<div class="border-t py-1 ${r.active ? '' : 'line-through text-gray-400'}">${i + 1}) فاتورة ${esc(r.receipt_id)} — ${cairoDay(r.registered_at)} — ${money(r.value)} — ${esc(r.status_text)} — ${esc(r.title)}
                      ${mine ? `<b class="text-emerald-700">محتسب ${money(mine)}</b>` : ''} ${ex ? `<span class="text-orange-600">مستبعد: ${esc(ex.reason)}</span> ${btn('إرجاع', `irrExclude(${c.admission_id},'${esc(r.receipt_id)}',false)`)}` : later ? btn('لا تخص الاسترداد', `irrExclude(${c.admission_id},'${esc(r.receipt_id)}',true)`) : ''}</div>`;
                }).join('')}</div>`;
          }).join('') : '<div class="text-gray-500">لم تُقرأ القرارات بعد - تُقرأ في المراجعة الآلية القادمة.</div>'}`;
    }

    /* ── actions ── */
    async function act(fn, body) {
        try { await rpc(fn, body); toast('تم الحفظ', 'success'); closeModal(); await load(); }
        catch (e) { toast('❌ ' + e.message, 'error'); }
    }
    const closeModal = () => $('irrModal') && $('irrModal').remove();
    window.irrToggle = id => { open.has(id) ? open.delete(id) : open.add(id); render(); };
    window.irrAllocate = function (adm) {
        const c = byAdm.get(adm);
        const room = num(c.uncovered_value - c.recovered - c.reserved);
        const free = d => d.unreachable ? 0 : num(d.value_left - sum(D.allocs.filter(a => a.decree_number === d.decree_number && a.state === 'active'),
            a => Math.max(0, a.proposed - linked(l => l.allocation_id === a.id))));
        const list = D.decrees.filter(d => d.patient_nid === c.patient_nid && !D.icu.has(d.decree_number) && free(d) > 0
            && !D.allocs.some(a => Number(a.admission_id) === adm && a.decree_number === d.decree_number && a.state === 'active'));
        list.sort((x, y) => ['open', 'unknown', 'closed'].indexOf(decState(x)) - ['open', 'unknown', 'closed'].indexOf(decState(y)));
        const hiddenDead = D.decrees.filter(d => d.patient_nid === c.patient_nid && d.unreachable && !D.icu.has(d.decree_number));
        closeModal();
        document.body.insertAdjacentHTML('beforeend', `<div id="irrModal" class="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4" dir="rtl">
          <div class="bg-white rounded-2xl p-5 w-full max-w-3xl max-h-[90vh] overflow-y-auto text-sm">
            <h3 class="font-bold mb-1">توزيع استرداد — ${esc(c.patient_name)}</h3>
            <p class="mb-3">المتاح للتوزيع من رصيد العناية غير المغطى: <b>${money(room)}</b>. المبلغ مقترح فقط ولا يُعد إيراداً قبل صدور فاتورة.</p>
            ${hiddenDead.length ? `<p class="mb-2 text-xs text-orange-800 bg-orange-50 border border-orange-300 rounded p-2">استُبعد ${hiddenDead.length} قرار غير متاح (مظلل باللون البرتقالي — لا يمكن فتحه ولا الفوترة تحته): ${hiddenDead.map(d => esc(d.decree_number) + ' (' + money(d.value_left) + ')').join('، ')}</p>` : ''}
            ${list.map(d => `<div class="flex gap-2 items-center border-b py-2"><input type="checkbox" class="irrPick" data-d="${esc(d.decree_number)}" data-free="${free(d)}">
              <div class="flex-1"><b>${esc(d.decree_number)}</b> (${portalName(d)}) ${d10(d.decree_date)} ${decBadge(d)} — متاح ${money(free(d))}<div class="text-xs text-gray-500">${esc(d.description)}</div></div>
              <input type="number" step="0.01" min="0" class="irrAmt ${inp} w-32" placeholder="المبلغ"></div>`).join('') || '<p>لا توجد قرارات برصيد متاح.</p>'}
            <div id="irrTotal" class="font-bold my-3"></div>
            <button id="irrOk" disabled class="bg-teal-600 text-white px-4 py-2 rounded-lg disabled:opacity-40">تأكيد وإرسال</button>
            <button id="irrNo" class="px-4 py-2">إلغاء</button></div></div>`);
        const m = $('irrModal');
        const picks = () => [...m.querySelectorAll('.irrPick')].filter(x => x.checked)
            .map(x => ({ decree_number: x.dataset.d, amount: num(x.parentElement.querySelector('.irrAmt').value), free: Number(x.dataset.free) }));
        const check = () => {
            const p = picks(), total = sum(p, x => x.amount);
            $('irrTotal').textContent = `إجمالي المقترح ${money(total)} — يتبقى ${money(room - total)}`;
            $('irrOk').disabled = !p.length || total > room + 0.004 || p.some(x => x.amount <= 0 || x.amount > x.free + 0.004);
        };
        m.addEventListener('input', check); check();
        $('irrNo').onclick = closeModal;
        $('irrOk').onclick = () => {
            $('irrOk').disabled = true;
            act('icu_recovery_allocate', { p_admission: adm, p_lines: picks().map(x => ({ decree_number: x.decree_number, amount: x.amount })) });
        };
    };
    window.irrAmend = id => {
        const amount = prompt('المبلغ المقترح الجديد'); if (amount === null) return;
        const reason = prompt('سبب التعديل'); if (reason) act('icu_recovery_amend', { p_id: id, p_amount: Number(amount), p_reason: reason });
    };
    window.irrRelease = id => { const r = prompt('سبب إنهاء/إلغاء التوزيع (المُفوتر فعلياً يبقى محتسباً)'); if (r) act('icu_recovery_release', { p_id: id, p_reason: r }); };
    window.irrExclude = (adm, receipt, exclude) => {
        const reason = exclude ? prompt('سبب استبعاد الفاتورة من الاسترداد') : '';
        if (reason !== null && (!exclude || reason)) act('icu_recovery_exclude_receipt', { p_admission: adm, p_receipt: receipt, p_reason: reason, p_exclude: exclude });
    };

    /* ── Excel (rows of the currently filtered cases) ── */
    async function exportXlsx() {
        const nids = new Set(shown.map(c => c.patient_nid)), adms = new Set(shown.map(c => Number(c.admission_id)));
        const allocs = D.allocs.filter(a => adms.has(Number(a.admission_id))), ids = new Set(allocs.map(a => a.id));
        const audit = await fetchIn('icu_recovery_audit', 'admission_id', [...adms], 'id');
        const wb = XLSX.utils.book_new();
        const sheet = (name, rows) => XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), name);
        // Sheet 1: what the billing staff still has to bill. Built from ALL cases so a screen filter never hides a line.
        const caseOf = a => D.cases.find(c => Number(c.admission_id) === Number(a.admission_id)) || {};
        const toBill = D.allocs.filter(a => a.state === 'active' && !closedBy(caseOf(a))).map(a => {
            const c = caseOf(a), d = D.decrees.find(x => x.decree_number === a.decree_number && x.patient_nid === a.patient_nid) || {};
            const done = linked(l => l.allocation_id === a.id);
            return { 'الرقم القومي': a.patient_nid, 'المريض': c.patient_name, 'رقم القرار': a.decree_number, 'الموقع': portalName(d),
                'حالة القرار': DEC[decState(d)][0], 'الإجراء': ACT[decState(d)],
                'المطلوب فوترته الآن': Math.max(0, num(a.proposed - done)), 'القيمة المحددة للتوزيع': num(a.proposed), 'المُفوتر منها': done,
                'المتبقي بالقرار (على الموقع)': d.value_left, 'وصف القرار': d.description, 'تاريخ القرار': d10(d.decree_date), 'صلاحية القرار': d.expired_text,
                'دخول العناية': d10(c.check_in_date), 'خروج العناية': d10(c.check_out_date), 'وزعها': a.created_by_name, 'تاريخ التوزيع': cairoDay(a.created_at),
                'تنبيه': d.unreachable ? 'القرار غير متاح على الموقع - لا يمكن الفوترة عليه' : '' };
        }).filter(r => r['المطلوب فوترته الآن'] > 0).sort((x, y) => ['فوتر الآن', 'تحقق من حالة القرار', 'انتظر فتح القرار ثم فوتر', 'القرار غير متاح'].indexOf(x['الإجراء']) - ['فوتر الآن', 'تحقق من حالة القرار', 'انتظر فتح القرار ثم فوتر', 'القرار غير متاح'].indexOf(y['الإجراء']) || String(x['الرقم القومي']).localeCompare(String(y['الرقم القومي'])));
        const listed = new Set(toBill.map(r => r['الرقم القومي'] + '|' + r['رقم القرار']));
        const rest = D.decrees.filter(d => !listed.has(d.patient_nid + '|' + d.decree_number))
            .sort((x, y) => String(x.patient_nid).localeCompare(String(y.patient_nid))).map(d => ({
                'الرقم القومي': d.patient_nid, 'المريض': (D.cases.find(c => c.patient_nid === d.patient_nid) || {}).patient_name, 'رقم القرار': d.decree_number,
                'الموقع': portalName(d), 'حالة القرار': DEC[decState(d)][0], 'المتبقي بالقرار': d.unreachable ? 0 : d.value_left, 'القيمة الأصلية': d.decree_value, 'وصف القرار': d.description,
                'تاريخ القرار': d10(d.decree_date), 'صلاحية القرار': d.expired_text, 'الحالة': d.status_text,
                'قرار عناية': D.icu.has(d.decree_number) ? 'نعم' : 'لا', 'غير متاح على الموقع': d.unreachable ? 'نعم' : 'لا' }));
        const billSheet = (name, rows, head) => {
            const ws = rows.length ? XLSX.utils.json_to_sheet(rows) : XLSX.utils.aoa_to_sheet([head]);
            ws['!cols'] = Object.keys(rows[0] || head).map((k, i) => ({ wch: i < 2 ? 24 : 18 }));
            if (rows.length) ws['!autofilter'] = { ref: ws['!ref'] };
            XLSX.utils.book_append_sheet(wb, ws, name);
        };
        billSheet('للفوترة', toBill, ['الرقم القومي', 'المريض', 'رقم القرار', 'الموقع', 'المطلوب فوترته الآن']);
        billSheet('باقي القرارات', rest, ['الرقم القومي', 'المريض', 'رقم القرار', 'الموقع', 'المتبقي بالقرار']);
        sheet('الحالات', shown.map(c => ({ 'المريض': c.patient_name, 'الرقم القومي': c.patient_nid, 'الدخول': d10(c.check_in_date), 'الخروج': d10(c.check_out_date),
            'فاتورة العناية': num(c.bill_total), 'قيمة قرارات العناية': num(c.decree_total), 'المغطى': num(c.covered_value), 'المُفوتر على قرارات العناية': num(c.billed_value),
            'قرارات عناية بانتظار الفوترة': num(c.icu_awaiting_billing), 'غير مغطى': num(c.uncovered_value), 'مقترح': num(c.proposed), 'مُسترد': num(c.recovered),
            'منه معتمد': num(c.recovered_approved), 'غير مُسترد': num(c.unrecovered), 'الحالة': (STATUS[effStatus(c)] || [effStatus(c)])[0],
            'فحص الحساب الجديد': c.new_ok ? 'مكتمل' : 'غير مكتمل', 'فحص الحساب القديم': c.old_ok ? 'مكتمل' : 'غير مكتمل', 'فروق مطابقة': c.discrepancies,
            'قرارات عناية غير متاحة': c.unreachable_decrees, 'مستبعد لعدم إتاحة القرار': num(c.unreachable_excluded) })));
        sheet('القرارات', D.decrees.filter(d => nids.has(d.patient_nid)).map(d => ({ 'الرقم القومي': d.patient_nid, 'رقم القرار': d.decree_number, 'الموقع': portalName(d),
            'التاريخ': d10(d.decree_date), 'الوصف': d.description, 'القيمة الأصلية': d.decree_value, 'المتبقي (كما على البوابة)': d.value_left, 'المتبقي المتاح': d.unreachable ? 0 : d.value_left, 'قرار غير متاح (برتقالي)': d.unreachable ? 'نعم' : 'لا', 'رُصد منذ': d.unreachable ? cairoDay(d.unreachable_since) : '', 'إجمالي الفواتير': d.receipts_total,
            'فرق المطابقة': d.reconcile_diff, 'منتهي': d.expired_text, 'الحالة': d.status_text, 'قرار عناية': D.icu.has(d.decree_number) ? 'نعم' : 'لا' })));
        sheet('الفواتير', D.decrees.filter(d => nids.has(d.patient_nid)).flatMap(d => D.receipts.filter(r => r.decree_number === d.decree_number).map((r, i) => ({
            'الرقم القومي': r.patient_nid, 'رقم القرار': r.decree_number, 'الموقع': portalName(r), 'التسلسل': i + 1, 'رقم الفاتورة': r.receipt_id,
            'التاريخ': cairoDay(r.registered_at), 'القيمة': num(r.value), 'كود الحالة': r.status_code, 'الحالة': r.status_text, 'ما زالت بالموقع': r.active ? 'نعم' : 'لا' }))));
        sheet('التوزيعات', allocs.map(a => ({ 'الرقم القومي': a.patient_nid, 'الإقامة': a.admission_id, 'رقم القرار': a.decree_number, 'المقترح': num(a.proposed),
            'الفعلي': linked(l => l.allocation_id === a.id), 'النشاط': a.state, 'المستخدم': a.created_by_name, 'التاريخ': cairoDay(a.created_at), 'سبب الإنهاء': a.release_reason })));
        sheet('الاسترداد المؤكد', D.links.filter(l => ids.has(l.allocation_id)).map(l => {
            const a = allocs.find(x => x.id === l.allocation_id), r = D.receipts.find(x => x.receipt_id === l.receipt_id) || {};
            return { 'الرقم القومي': a.patient_nid, 'رقم القرار': a.decree_number, 'رقم الفاتورة': l.receipt_id, 'تاريخ الفاتورة': cairoDay(r.registered_at), 'المحتسب': num(l.amount) };
        }));
        sheet('سجل المراجعة', audit.map(x => ({ 'الوقت': x.at, 'المستخدم': x.actor_name, 'الإجراء': x.action, 'الإقامة': x.admission_id, 'التفاصيل': JSON.stringify(x.details) })));
        XLSX.writeFile(wb, `استرداد_العناية_${cairoDay(new Date())}.xlsx`);
    }

    /* ── landing page alert ── */
    let alertAt = 0, alertToken = '';
    function landingVisible() {
        const dash = $('dashboardSection');
        if (window.AccessControl && !window.AccessControl.canAccess('dashboard')) return true;
        return !!dash && !dash.classList.contains('hidden');
    }
    async function renderAlert(force) {
        const main = document.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen');
        if (!main) return;
        let box = $('icuCoverageAlert');
        if (!box) { box = document.createElement('div'); box.id = 'icuCoverageAlert'; main.prepend(box); }
        const token = localStorage.getItem('access_token') || '';
        if (!allowed()) { box.innerHTML = ''; alertAt = 0; return; }
        box.style.display = landingVisible() ? '' : 'none';
        if (!landingVisible() || (!force && token === alertToken && Date.now() - alertAt < 60000)) return;
        alertAt = Date.now(); alertToken = token;
        try {
            const rows = (await fetchAll('icu_coverage_alerts_v', '', 'days_elapsed.desc,admission_id')).filter(r => num(r.uncovered_value) > TOL());
            const none = rows.filter(r => r.followup === 'no_request'), pend = rows.filter(r => r.followup !== 'no_request');
            const table = list => `<div class="overflow-x-auto"><table class="w-full text-xs text-right bg-white"><thead class="bg-red-50"><tr>${['المريض', 'الرقم القومي', 'الدخول', 'الخروج', 'الفاتورة', 'المغطى', 'غير المغطى', 'تاريخ الخطاب/القرار', 'الأيام', 'آخر حالة طلب', 'المتابعة'].map(h => `<th class="p-2">${h}</th>`).join('')}</tr></thead><tbody>${list.map(r => `<tr class="border-b">
                <td class="p-2 font-bold">${esc(r.patient_name)}</td><td class="p-2 font-mono">${esc(r.patient_nid)}</td><td class="p-2">${d10(r.check_in_date)}</td><td class="p-2">${d10(r.check_out_date)}</td>
                <td class="p-2">${money(r.bill_total)}</td><td class="p-2">${money(r.covered_value)}</td><td class="p-2 font-bold text-red-700">${money(r.uncovered_value)}</td>
                <td class="p-2">${r.anchor_kind === 'admin_letter' ? 'خطاب' : 'قرار'} ${d10(r.anchor_date)}</td><td class="p-2 font-bold">${r.days_elapsed}</td><td class="p-2">${esc(r.latest_status)}</td>
                <td class="p-2">${r.followup === 'no_request' ? '<b class="text-red-700">لم يُقدم طلب - أولوية</b>' : 'طلب قيد الدراسة'}${r.check_ok ? '' : ' ⚠ آخر فحص غير مكتمل'}</td></tr>`).join('')}</tbody></table></div>`;
            box.innerHTML = !rows.length ? '' : `<div class="mb-5 border-2 border-red-600 rounded-xl overflow-hidden" dir="rtl">
                <div class="bg-red-700 text-white p-3 font-bold"><i class="ri-alarm-warning-fill"></i> تغطية ناقصة لفواتير العناية — ${none.length} حالة بلا طلب جديد (${money(sum(none, r => r.uncovered_value))} ج.م)</div>
                ${none.length ? `<div class="max-h-80 overflow-y-auto">${table(none)}</div>` : ''}
                ${pend.length ? `<details class="p-2 bg-amber-50"><summary class="cursor-pointer text-sm">${pend.length} حالة قُدم لها طلب وما زال قيد الدراسة</summary>${table(pend)}</details>` : ''}</div>`;
        } catch (e) {
            box.innerHTML = `<div class="mb-4 border border-red-300 text-red-700 rounded-lg p-2 text-sm">تعذر تحميل تنبيهات تغطية العناية: ${esc(e.message)}</div>`;
        }
    }

    window.icuRecovery = {
        load, export: () => exportXlsx().catch(e => toast('❌ فشل التصدير: ' + e.message, 'error')),
        caseOf: adm => byAdm.get(Number(adm)),
        isOutdated: adm => { const c = byAdm.get(Number(adm)); return !!c && c.outdated && c.recovery_status !== 'pending_request' && !closedBy(c); },
        decState, toBillOf, isClosed: adm => !!closedBy(byAdm.get(Number(adm))), closedBy, effStatus,
    };
    function start() {
        const main = document.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen');
        if (!main) { setTimeout(start, 1000); return; }
        let t;
        new MutationObserver(m => {
            if (m.some(x => x.target.classList && x.target.classList.contains('section'))) { clearTimeout(t); t = setTimeout(() => renderAlert(), 300); }
        }).observe(main, { subtree: true, attributes: true, attributeFilter: ['class'] });
        setInterval(() => renderAlert(), 15000);      // picks up login / permission load; data re-read at most once a minute
        renderAlert(true);
    }
    start();
})();
