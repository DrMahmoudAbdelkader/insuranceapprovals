/** smc-live-dashboard.js - live SMC dashboard: what the SMC dashboards show NOW (count + value per card), how it moved, and a change feed.
 *  Read-only. Data: smc_live_snapshots (hourly, workflow "SMC dashboard live"). Polls one tiny RPC every minute; loads the window only when a new snapshot exists. */
(function (global) {
    'use strict';
    const RPC = 'https://mafonoitqwwztotgigjg.supabase.co/rest/v1/rpc/', SECTION_ID = 'smcLiveSection', MODULE_ID = 'smclive', TITLE = 'لوحة SMC المباشرة';
    const SITES = { new: 'New_Dashboard', old: 'Old_Dashboard' };
    const LABEL = {
        A0:  'مراجعة مالي وإداري',
        A01: 'مرحلة المراجعة طبيب',
        A02: 'مرحلة المراجعة صيدلي',
        P:   'معلّقة (لم تُرسل)',
        R01: 'مرتجعة للمستشفى',
        PAID: 'مسددة'
    };      // other flags show their code
    const STALE_H = 2.5, POLL_MS = 60000;
    const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const money = v => v == null ? '—' : Number(v).toLocaleString('en-US', { maximumFractionDigits: 0 });
    const sgn = (v, f = money) => v == null ? '—' : (v > 0 ? '+' : v < 0 ? '−' : '') + f(Math.abs(v));
    const cairo = ts => new Date(ts).toLocaleString('en-GB', { timeZone: 'Africa/Cairo', dateStyle: 'short', timeStyle: 'short' });
    const S = { hours: 48, site: 'new', card: null, metric: 'value', feedPage: 0, feedMin: 0, rows: [], now: null, latest: {}, timer: null, sec: null };

    /* ---------- pure logic (tested) ---------- */
    const stageOf = (row, flag) => (row.stages && row.stages[flag]) || { count: 0, value: 0 };   // a card the dashboard stops showing is 0
    const flagsOf = rows => [...new Set(rows.flatMap(r => Object.keys(r.stages || {})))].sort();
    /** per card: latest, delta vs previous snapshot, delta vs ~24 h earlier, series */
    function cardStats(rows, flag, nowMs) {
        const last = rows[rows.length - 1], prev = rows[rows.length - 2];
        const dayAgo = [...rows].reverse().find(r => nowMs - new Date(r.taken_at) >= 23.5 * 36e5);
        const cur = stageOf(last, flag), d = (o) => o ? { dc: cur.count - stageOf(o, flag).count, dv: Math.round((cur.value - stageOf(o, flag).value) * 100) / 100 } : null;
        return { cur, step: d(prev), day: d(dayAgo), series: rows.map(r => ({ t: r.taken_at, ...stageOf(r, flag) })) };
    }
    /** every card change between two consecutive snapshots of one site, newest first */
    function changes(rows) {
        const out = [], flags = flagsOf(rows);
        for (let i = 1; i < rows.length; i++) flags.forEach(f => {
            const a = stageOf(rows[i - 1], f), b = stageOf(rows[i], f), dc = b.count - a.count, dv = Math.round((b.value - a.value) * 100) / 100;
            if (dc || dv) out.push({ t: rows[i].taken_at, site: rows[i].site, flag: f, dc, dv, count: b.count, value: b.value });
        });
        return out.reverse();
    }
    const staleHours = (ts, nowMs) => ts ? (nowMs - new Date(ts)) / 36e5 : Infinity;
    function spark(vals, w = 120, h = 32) {
        if (vals.length < 2) return '';
        const lo = Math.min(...vals), hi = Math.max(...vals), k = hi === lo ? 0 : (h - 4) / (hi - lo);
        return `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}"><polyline fill="none" stroke="#4f46e5" stroke-width="2" points="${vals.map((v, i) => `${(i * w / (vals.length - 1)).toFixed(1)},${(h - 2 - (v - lo) * k).toFixed(1)}`).join(' ')}"/></svg>`;
    }
    function bigChart(series, metric) {
        const vals = series.map(p => p[metric]); if (vals.length < 2) return '<div class="text-sm text-gray-500 p-4">لا توجد بيانات كافية للرسم بعد.</div>';
        const W = 640, H = 180, lo = Math.min(...vals), hi = Math.max(...vals), k = hi === lo ? 0 : (H - 30) / (hi - lo);
        const pts = vals.map((v, i) => `${(40 + i * (W - 50) / (vals.length - 1)).toFixed(1)},${(H - 15 - (v - lo) * k).toFixed(1)}`).join(' ');
        return `<svg viewBox="0 0 ${W} ${H}" class="w-full" dir="ltr"><polyline fill="none" stroke="#4f46e5" stroke-width="2" points="${pts}"/>
          <text x="2" y="14" font-size="11" fill="#6b7280">${money(hi)}</text><text x="2" y="${H - 4}" font-size="11" fill="#6b7280">${money(lo)}</text>
          <text x="40" y="${H}" font-size="10" fill="#6b7280">${esc(cairo(series[0].t))}</text><text x="${W - 120}" y="${H}" font-size="10" fill="#6b7280">${esc(cairo(series[series.length - 1].t))}</text></svg>`;
    }

    /* ---------- view ---------- */
    const rowsOf = site => S.rows.filter(r => r.site === site);
    function view() {
        const nowMs = new Date(S.now || Date.now()).getTime(), rows = rowsOf(S.site);
        const tabs = Object.entries(SITES).map(([k, n]) => `<button data-site="${k}" class="px-3 py-1.5 rounded-lg border ${S.site === k ? 'bg-indigo-600 text-white' : 'bg-white'}">${n}</button>`).join('');
        const win = [[24, '24 ساعة'], [48, '48 ساعة'], [168, '7 أيام'], [720, '30 يوم']].map(([h, t]) => `<button data-hours="${h}" class="px-2 py-1 rounded border text-sm ${S.hours === h ? 'bg-gray-800 text-white' : 'bg-white'}">${t}</button>`).join('');
        if (!rows.length) return `<div class="bg-white rounded-xl shadow p-4 flex gap-2 flex-wrap">${tabs}</div><div class="bg-white rounded-xl shadow p-6">لا توجد لقطات لهذا الموقع بعد. شغّل workflow «SMC dashboard live» مرة يدويًا.</div>`;
        const last = rows[rows.length - 1], age = staleHours(last.taken_at, nowMs), stale = age > STALE_H;
        const flags = flagsOf(rows), all = flags.reduce((a, f) => ({ c: a.c + stageOf(last, f).count, v: a.v + stageOf(last, f).value }), { c: 0, v: 0 });
        const kpi = (t, v, s) => `<div class="bg-white rounded-xl shadow p-3"><div class="text-xs text-gray-500">${t}</div><div class="text-xl font-bold" dir="ltr">${v}</div><div class="text-xs text-gray-500">${s || ''}</div></div>`;
        const cards = flags.map(f => {
            const st = cardStats(rows, f, nowMs), on = S.card === f, dl = (d, lbl) => d ? `<div class="text-xs ${d.dv > 0 ? 'text-emerald-700' : d.dv < 0 ? 'text-rose-700' : 'text-gray-400'}" dir="ltr">${lbl}: ${sgn(d.dc)} · ${sgn(d.dv)}</div>` : '';
            return `<button data-card="${esc(f)}" class="text-right bg-white rounded-xl shadow p-4 border-2 ${on ? 'border-indigo-600' : 'border-transparent'} hover:shadow-md">
              <div class="font-bold">${esc(LABEL[f] || f)} <span class="text-xs text-gray-400" dir="ltr">${esc(f)}</span></div>
              <div class="text-2xl font-bold" dir="ltr">${money(st.cur.count)} <span class="text-sm font-normal text-gray-500">فاتورة</span></div>
              <div class="text-lg text-indigo-700" dir="ltr">${money(st.cur.value)} ج</div><div class="text-xs text-gray-500">متوسط الفاتورة: ${st.cur.count ? money(st.cur.value / st.cur.count) : '—'} ج</div>
              ${dl(st.step, 'منذ آخر لقطة')}${dl(st.day, 'منذ 24 ساعة')}<div class="mt-1">${spark(st.series.map(p => p.value))}</div></button>`;
        }).join('');
        const sel = S.card && flags.includes(S.card) ? S.card : null;
        const detail = sel ? (() => { const st = cardStats(rows, sel, nowMs);
            return `<div class="bg-white rounded-xl shadow p-4"><div class="flex items-center gap-2 mb-2"><b>${esc(LABEL[sel] || sel)} — التطور</b>
              <button data-metric="value" class="px-2 py-0.5 rounded border text-sm ${S.metric === 'value' ? 'bg-gray-800 text-white' : ''}">القيمة</button><button data-metric="count" class="px-2 py-0.5 rounded border text-sm ${S.metric === 'count' ? 'bg-gray-800 text-white' : ''}">العدد</button></div>${bigChart(st.series, S.metric)}</div>`; })() : '';
        const feed = changes(rows).filter(c => (!S.card || c.flag === S.card) && Math.abs(c.dv) >= S.feedMin), pages = Math.max(1, Math.ceil(feed.length / 25));
        S.feedPage = Math.min(S.feedPage, pages - 1);
        const feedRows = feed.slice(S.feedPage * 25, S.feedPage * 25 + 25).map(c => `<tr class="border-t"><td class="p-2" dir="ltr">${esc(cairo(c.t))}</td><td class="p-2">${esc(LABEL[c.flag] || c.flag)}</td>
            <td class="p-2" dir="ltr">${sgn(c.dc)}</td><td class="p-2 ${c.dv > 0 ? 'text-emerald-700' : 'text-rose-700'}" dir="ltr">${sgn(c.dv)}</td><td class="p-2" dir="ltr">${money(c.count)} / ${money(c.value)}</td></tr>`).join('');
        return `<div class="bg-white rounded-xl shadow p-4 flex gap-2 flex-wrap items-center">${tabs}<span class="mr-auto"></span>${win}
            <label class="text-sm"><input type="checkbox" data-auto ${S.timer ? 'checked' : ''}> تحديث تلقائي</label><button data-refresh class="px-3 py-1.5 rounded-lg border">تحديث</button><button data-csv class="px-3 py-1.5 rounded-lg border">تصدير CSV</button></div>
          <div class="rounded-xl p-3 text-sm ${stale ? 'bg-rose-50 text-rose-800' : 'bg-emerald-50 text-emerald-800'}">آخر لقطة: ${esc(cairo(last.taken_at))} (منذ ${age < 1 ? Math.round(age * 60) + ' دقيقة' : age.toFixed(1) + ' ساعة'})${stale ? ' — التحديث متأخر، راجع workflow «SMC dashboard live» في GitHub' : ''}</div>
          <div class="grid grid-cols-2 md:grid-cols-5 gap-3">${kpi('إجمالي الفواتير', money(last.total_invoices))}${kpi('مسددة', money(last.paid_value) + ' ج', money(last.paid_count) + ' فاتورة')}${kpi('غير مسددة', money(last.unpaid_value) + ' ج', money(last.unpaid_count) + ' فاتورة')}${kpi('مجموع البطاقات', money(all.v) + ' ج', money(all.c) + ' فاتورة')}${kpi('عدد اللقطات', rows.length, 'في النافذة المختارة')}</div>
          <div class="grid grid-cols-1 md:grid-cols-3 gap-3">${cards}</div>${detail}
          <div class="bg-white rounded-xl shadow p-4"><div class="flex items-center gap-3 mb-2"><b>سجل التغييرات ${sel ? '— ' + esc(LABEL[sel] || sel) : ''}</b><label class="text-sm">أقل فرق بالقيمة <input data-min type="number" min="0" value="${S.feedMin}" class="border rounded w-24 px-1"></label><span class="text-sm text-gray-500">${feed.length} تغيير</span></div>
            <div class="overflow-x-auto"><table class="w-full text-sm text-right"><thead><tr class="bg-gray-100"><th class="p-2">الوقت</th><th class="p-2">البطاقة</th><th class="p-2">Δ العدد</th><th class="p-2">Δ القيمة</th><th class="p-2">العدد / القيمة بعد التغيير</th></tr></thead><tbody>${feedRows || '<tr><td class="p-3 text-gray-500" colspan="5">لا تغييرات في هذه النافذة.</td></tr>'}</tbody></table></div>
            <div class="flex gap-2 mt-2 items-center"><button data-pg="-1" class="px-2 border rounded">السابق</button><span class="text-sm">${S.feedPage + 1} / ${pages}</span><button data-pg="1" class="px-2 border rounded">التالي</button></div></div>
          <div class="text-xs text-gray-500">القيم هي ما تعرضه لوحة SMC نفسها لحظة القراءة (بدون مطابقة مع السجل). للمطابقة مع السجل المحلي افتح وحدة «سلامة بيانات مشتريات SF».</div>`;
    }
    function csv() {
        const rows = rowsOf(S.site), flags = flagsOf(rows), head = ['taken_at', 'paid_value', 'unpaid_value', 'total_invoices', ...flags.flatMap(f => [f + '_count', f + '_value'])];
        const body = rows.map(r => [r.taken_at, r.paid_value, r.unpaid_value, r.total_invoices, ...flags.flatMap(f => [stageOf(r, f).count, stageOf(r, f).value])].join(','));
        const a = global.document.createElement('a'); a.href = URL.createObjectURL(new Blob(['\ufeff' + [head.join(','), ...body].join('\n')], { type: 'text/csv;charset=utf-8' }));
        a.download = `smc_live_${S.site}_${new Date().toISOString().slice(0, 10)}.csv`; a.click();
    }

    /* ---------- data + wiring ---------- */
    const call = (fn, body) => global.axios.post(RPC + fn, body || {}, { headers: global.getHeaders ? global.getHeaders() : {} }).then(r => r.data);
    const paint = () => { const b = S.sec && S.sec.querySelector('#slBody'); if (b) b.innerHTML = view(); };
    async function load() {
        const b = S.sec.querySelector('#slBody');
        try { const d = await call('smc_live_overview', { p_hours: S.hours }); S.rows = d.rows || []; S.now = d.now; S.latest = {}; S.rows.forEach(r => { if (!S.latest[r.site] || r.taken_at > S.latest[r.site]) S.latest[r.site] = r.taken_at; }); paint(); }
        catch (e) { b.textContent = 'تعذّر التحميل: ' + ((e.response && e.response.data && e.response.data.message) || e.message); }
    }
    async function poll() {
        if (global.document.hidden || !S.sec || S.sec.classList.contains('hidden')) return;
        try { const l = await call('smc_live_latest'); if (Object.keys(l).some(k => l[k] !== S.latest[k])) await load(); else { S.now = new Date().toISOString(); paint(); } } catch (_) { /* next tick */ }
    }
    function setAuto(on) { clearInterval(S.timer); S.timer = on ? setInterval(poll, POLL_MS) : null; }
    function onClick(e) {
        const t = e.target.closest('[data-site],[data-hours],[data-card],[data-metric],[data-pg],[data-refresh],[data-csv]'); if (!t) return; const d = t.dataset;
        if (d.site) { S.site = d.site; S.card = null; S.feedPage = 0; paint(); }
        else if (d.hours) { S.hours = +d.hours; load(); }
        else if (d.card) { S.card = S.card === d.card ? null : d.card; S.feedPage = 0; paint(); }
        else if (d.metric) { S.metric = d.metric; paint(); }
        else if (d.pg) { S.feedPage = Math.max(0, S.feedPage + +d.pg); paint(); }
        else if ('refresh' in d) load(); else if ('csv' in d) csv();
    }
    function open() {
        const d = global.document; let sec = d.getElementById(SECTION_ID);
        if (!sec) { sec = d.createElement('div'); sec.id = SECTION_ID; sec.className = 'section hidden'; (d.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen') || d.querySelector('main') || d.body).appendChild(sec); }
        const AC = global.AccessControl;
        if (!AC) { sec.textContent = 'تعذّر التحقق من الصلاحيات.'; return; }           // fail closed
        if (!AC.guard(SECTION_ID, MODULE_ID, TITLE)) return;
        S.sec = sec;
        if (!sec.querySelector('#slBody')) {
            sec.innerHTML = `<div dir="rtl" class="space-y-4"><div class="bg-white rounded-xl shadow p-4 flex items-center gap-3"><h2 class="text-xl font-bold">${TITLE}</h2><span class="text-sm text-gray-500">تُحدَّث كل ساعة من لوحتي SMC</span></div><div id="slBody" class="space-y-4">جارٍ التحميل…</div></div>`;
            sec.addEventListener('click', onClick);
            sec.addEventListener('change', e => { if (e.target.matches('[data-auto]')) setAuto(e.target.checked); else if (e.target.matches('[data-min]')) { S.feedMin = Math.max(0, +e.target.value || 0); S.feedPage = 0; paint(); } });
        }
        sec.classList.remove('hidden'); setAuto(true); load();
    }
    global.SmcLive = { cardStats, changes, staleHours, flagsOf, stageOf, view, _state: S };
    global.loadSmcLive = open; global.smcLiveReady = true;
})(typeof window !== 'undefined' ? window : globalThis);
