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
    /* ---------- look ---------- */
    const ORDER = ['P', 'A0', 'A01', 'A02', 'R01', 'PAID'];   // display order only: the path of a bill
    const TONE = { P: '#b7791f', A0: '#2563a8', A01: '#0b7f86', A02: '#6d55b5', R01: '#b4233c', PAID: '#17794e' };
    const tone = f => TONE[f] || '#64748b';
    const ordered = flags => [...flags].sort((a, b) => (ORDER.indexOf(a) + 1 || 99) - (ORDER.indexOf(b) + 1 || 99));
    const num = v => `<bdi dir="ltr">${v}</bdi>`;
    const dirCls = v => v > 0 ? 'up' : v < 0 ? 'down' : 'flat';

    function spark(vals, color, w = 120, h = 34) {
        if (vals.length < 2) return '';
        const lo = Math.min(...vals), hi = Math.max(...vals), k = hi === lo ? 0 : (h - 6) / (hi - lo);
        const pts = vals.map((v, i) => `${(i * w / (vals.length - 1)).toFixed(1)},${(hi === lo ? h / 2 : h - 3 - (v - lo) * k).toFixed(1)}`).join(' ');
        return `<svg class="sl-spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true"><polygon fill="${color}" opacity=".1" points="0,${h} ${pts} ${w},${h}"/><polyline fill="none" stroke="${color}" stroke-width="1.8" stroke-linejoin="round" vector-effect="non-scaling-stroke" points="${pts}"/></svg>`;
    }
    function bigChart(series, metric, color) {
        const vals = series.map(p => p[metric]); if (vals.length < 2) return '<div class="sl-empty">لا توجد بيانات كافية للرسم بعد.</div>';
        const W = 900, H = 240, L = 86, R = 14, T = 12, B = 28, lo = Math.min(...vals), hi = Math.max(...vals);
        const x = i => L + i * (W - L - R) / (vals.length - 1), y = v => hi === lo ? (T + H - B) / 2 : H - B - (v - lo) * (H - T - B) / (hi - lo);
        const pts = vals.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
        const grid = (hi === lo ? [hi] : [hi, (hi + lo) / 2, lo]).map(v => `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" class="sl-grid"/><text x="${L - 8}" y="${y(v) + 4}" text-anchor="end">${money(v)}</text>`).join('');
        const dots = vals.map((v, i) => `<circle cx="${x(i).toFixed(1)}" cy="${y(v).toFixed(1)}" r="${vals.length > 80 ? 2 : 3.5}" fill="${color}"><title>${esc(cairo(series[i].t))}: ${money(v)}</title></circle>`).join('');
        return `<div class="sl-scroll"><svg class="sl-chart" viewBox="0 0 ${W} ${H}" dir="ltr">${grid}<polygon fill="${color}" opacity=".09" points="${L},${H - B} ${pts} ${W - R},${H - B}"/><polyline fill="none" stroke="${color}" stroke-width="2.2" stroke-linejoin="round" points="${pts}"/>${dots}
          <text x="${L}" y="${H - 6}">${esc(cairo(series[0].t))}</text><text x="${W - R}" y="${H - 6}" text-anchor="end">${esc(cairo(series[series.length - 1].t))}</text></svg></div>`;
    }

    /* ---------- view ---------- */
    const rowsOf = site => S.rows.filter(r => r.site === site);
    function view() {
        const nowMs = new Date(S.now || Date.now()).getTime(), rows = rowsOf(S.site);
        const seg = (items, attr, cur) => `<div class="sl-seg">${items.map(([k, t]) => `<button type="button" data-${attr}="${k}" class="${String(cur) === String(k) ? 'on' : ''}" aria-pressed="${String(cur) === String(k)}">${t}</button>`).join('')}</div>`;
        const tabs = seg(Object.entries(SITES), 'site', S.site);
        const win = seg([[24, '24 ساعة'], [48, '48 ساعة'], [168, '7 أيام'], [720, '30 يوم']], 'hours', S.hours);
        if (!rows.length) return `<div class="sl-bar">${tabs}${win}<span class="sl-gap"></span><button type="button" class="sl-btn" data-refresh>تحديث</button></div><div class="sl-panel sl-empty">لا توجد لقطات لهذا الموقع بعد. شغّل workflow «SMC dashboard live» مرة يدويًا.</div>`;
        const last = rows[rows.length - 1], age = staleHours(last.taken_at, nowMs), stale = age > STALE_H;
        const flags = ordered(flagsOf(rows)), all = flags.reduce((a, f) => ({ c: a.c + stageOf(last, f).count, v: a.v + stageOf(last, f).value }), { c: 0, v: 0 });
        const sel = S.card && flags.includes(S.card) ? S.card : null;

        const bar = `<div class="sl-bar">${tabs}${win}<span class="sl-gap"></span>
            <label class="sl-switch"><input type="checkbox" data-auto ${S.timer ? 'checked' : ''}><i></i>تحديث تلقائي</label>
            <button type="button" class="sl-btn" data-refresh>تحديث</button><button type="button" class="sl-btn" data-csv>تصدير CSV</button></div>`;

        const stat = (t, v, unit, s) => `<div class="sl-stat"><span>${t}</span><b>${num(v)}${unit ? ` <small>${unit}</small>` : ''}</b><em>${s}</em></div>`;
        const live = flags.filter(f => stageOf(last, f).value > 0);
        const share = f => all.v ? stageOf(last, f).value * 100 / all.v : 0;
        const hero = `<div class="sl-hero">
            <div class="sl-status ${stale ? 'stale' : ''}"><i></i>آخر لقطة: ${num(esc(cairo(last.taken_at)))} (منذ ${age < 1 ? Math.round(age * 60) + ' دقيقة' : age.toFixed(1) + ' ساعة'})${stale ? ' — التحديث متأخر، راجع workflow «SMC dashboard live» في GitHub' : ''}</div>
            <div class="sl-stats">
              ${stat('مجموع البطاقات', money(all.v), 'ج', money(all.c) + ' فاتورة')}
              ${stat('مسددة', money(last.paid_value), 'ج', money(last.paid_count) + ' فاتورة')}
              ${stat('غير مسددة', money(last.unpaid_value), 'ج', money(last.unpaid_count) + ' فاتورة')}
              ${stat('إجمالي الفواتير', money(last.total_invoices), '', rows.length + ' لقطة في النافذة المختارة')}
            </div>
            ${live.length ? `<div class="sl-flowttl">توزيع قيمة البطاقات على المراحل</div>
            <div class="sl-rail">${live.map(f => `<button type="button" data-card="${esc(f)}" class="${sel && sel !== f ? 'dim' : ''}" style="flex-grow:${share(f).toFixed(3)};background:${tone(f)}" title="${esc(LABEL[f] || f)}: ${money(stageOf(last, f).value)} ج" aria-label="${esc(LABEL[f] || f)}"></button>`).join('')}</div>
            <div class="sl-legend">${live.map(f => `<span><i style="background:${tone(f)}"></i>${esc(LABEL[f] || f)} ${num(share(f).toFixed(1) + '%')}</span>`).join('')}</div>` : ''}
          </div>`;

        const cards = flags.map(f => {
            const st = cardStats(rows, f, nowMs), on = sel === f, idle = !st.cur.count && !st.cur.value;
            const dl = (d, lbl) => d ? `<div class="sl-delta"><span>${lbl}</span><b class="${dirCls(d.dv)}">${num(sgn(d.dv) + ' ج')}</b><small>${num(sgn(d.dc))} فاتورة</small></div>` : '';
            return `<button type="button" data-card="${esc(f)}" aria-pressed="${on}" class="sl-card ${on ? 'on' : ''} ${idle ? 'idle' : ''}" style="--t:${tone(f)}">
              <div class="sl-cardhead"><span>${esc(LABEL[f] || f)}</span><code dir="ltr">${esc(f)}</code></div>
              <div class="sl-count">${num(money(st.cur.count))} <small>فاتورة</small></div>
              <div class="sl-value">${num(money(st.cur.value))} <small>ج</small></div>
              <div class="sl-avg">متوسط الفاتورة: ${st.cur.count ? num(money(st.cur.value / st.cur.count)) + ' ج' : '—'}</div>
              ${spark(st.series.map(p => p.value), tone(f))}${dl(st.step, 'منذ آخر لقطة')}${dl(st.day, 'منذ 24 ساعة')}</button>`;
        }).join('');

        const detail = sel ? (() => { const st = cardStats(rows, sel, nowMs);
            return `<div class="sl-panel"><div class="sl-head"><h3><i style="background:${tone(sel)}"></i>${esc(LABEL[sel] || sel)} — التطور</h3><span class="sl-gap"></span>${seg([['value', 'القيمة'], ['count', 'العدد']], 'metric', S.metric)}</div>${bigChart(st.series, S.metric, tone(sel))}</div>`; })() : '';

        const feed = changes(rows).filter(c => (!sel || c.flag === sel) && Math.abs(c.dv) >= S.feedMin), pages = Math.max(1, Math.ceil(feed.length / 25));
        S.feedPage = Math.min(S.feedPage, pages - 1);
        const pill = (v, text) => `<span class="sl-pill ${dirCls(v)}">${num(text)}</span>`;
        const feedRows = feed.slice(S.feedPage * 25, S.feedPage * 25 + 25).map(c => `<tr><td>${num(esc(cairo(c.t)))}</td><td><i class="sl-dot" style="background:${tone(c.flag)}"></i>${esc(LABEL[c.flag] || c.flag)}</td>
            <td>${pill(c.dc, sgn(c.dc))}</td><td>${pill(c.dv, sgn(c.dv))}</td><td>${num(money(c.count) + ' / ' + money(c.value))}</td></tr>`).join('');
        const table = `<div class="sl-panel"><div class="sl-head"><h3>سجل التغييرات ${sel ? '— ' + esc(LABEL[sel] || sel) : ''}</h3><span class="sl-muted">${feed.length} تغيير</span><span class="sl-gap"></span><label class="sl-min">أقل فرق بالقيمة <input data-min type="number" min="0" value="${S.feedMin}"></label></div>
            <div class="sl-scroll"><table><thead><tr><th>الوقت</th><th>البطاقة</th><th>Δ العدد</th><th>Δ القيمة</th><th>العدد / القيمة بعد التغيير</th></tr></thead><tbody>${feedRows || '<tr><td class="sl-empty" colspan="5">لا تغييرات في هذه النافذة.</td></tr>'}</tbody></table></div>
            <div class="sl-pager"><button type="button" class="sl-btn" data-pg="-1" ${S.feedPage ? '' : 'disabled'}>السابق</button><span>${S.feedPage + 1} / ${pages}</span><button type="button" class="sl-btn" data-pg="1" ${S.feedPage < pages - 1 ? '' : 'disabled'}>التالي</button></div></div>`;

        return `${bar}${hero}<div class="sl-cards">${cards}</div>${detail}${table}
          <div class="sl-note">القيم هي ما تعرضه لوحة SMC نفسها لحظة القراءة (بدون مطابقة مع السجل). للمطابقة مع السجل المحلي افتح وحدة «سلامة بيانات مشتريات SF».</div>`;
    }
    function csv() {
        const rows = rowsOf(S.site), flags = flagsOf(rows), head = ['taken_at', 'paid_value', 'unpaid_value', 'total_invoices', ...flags.flatMap(f => [f + '_count', f + '_value'])];
        const body = rows.map(r => [r.taken_at, r.paid_value, r.unpaid_value, r.total_invoices, ...flags.flatMap(f => [stageOf(r, f).count, stageOf(r, f).value])].join(','));
        const a = global.document.createElement('a'); a.href = URL.createObjectURL(new Blob(['\ufeff' + [head.join(','), ...body].join('\n')], { type: 'text/csv;charset=utf-8' }));
        a.download = `smc_live_${S.site}_${new Date().toISOString().slice(0, 10)}.csv`; a.click();
    }

    /* ---------- styles (scoped to this section) ---------- */
    const CSS = `
#X{--ink:#102a36;--mut:#5d7079;--line:#dde6e9;--card:#fff;--acc:#0b6e78;font-family:'IBM Plex Sans Arabic','Segoe UI',Tahoma,sans-serif;color:var(--ink);font-variant-numeric:tabular-nums}
#X .sl-root{display:flex;flex-direction:column;gap:14px;max-width:1280px;margin:0 auto}
#X #slBody{display:flex;flex-direction:column;gap:14px}
#X h2,#X h3{margin:0;font-weight:700}#X h2{font-size:24px}#X h3{font-size:16px;display:flex;align-items:center;gap:8px}
#X h3 i,#X .sl-dot{width:10px;height:10px;border-radius:3px;display:inline-block}#X .sl-dot{margin-inline-end:8px}
#X .sl-title{display:flex;align-items:baseline;gap:12px;flex-wrap:wrap}#X .sl-title span,#X .sl-muted,#X .sl-note{color:var(--mut);font-size:13px}
#X button{font:inherit;cursor:pointer}#X button:disabled{opacity:.4;cursor:default}
#X button:focus-visible,#X input:focus-visible,#X .sl-switch input:focus-visible+i{outline:2px solid var(--acc);outline-offset:2px}
#X .sl-bar,#X .sl-head,#X .sl-pager{display:flex;align-items:center;gap:10px;flex-wrap:wrap}#X .sl-gap{flex:1}
#X .sl-seg{display:inline-flex;background:#e8eef0;border-radius:10px;padding:3px}
#X .sl-seg button{border:0;background:transparent;color:var(--mut);padding:5px 12px;border-radius:8px;font-size:13px}
#X .sl-seg button.on{background:var(--card);color:var(--ink);font-weight:700;box-shadow:0 1px 3px rgba(16,42,54,.18)}
#X .sl-btn{border:1px solid var(--line);background:var(--card);color:var(--ink);border-radius:9px;padding:6px 14px;font-size:13px}
#X .sl-btn:hover:not(:disabled){border-color:var(--acc);color:var(--acc)}
#X .sl-switch{display:inline-flex;align-items:center;gap:8px;font-size:13px;margin:0;cursor:pointer}
#X .sl-switch input{position:absolute;opacity:0;width:1px;height:1px}
#X .sl-switch i{width:34px;height:20px;border-radius:20px;background:#c3d0d5;position:relative}
#X .sl-switch i::after{content:'';position:absolute;top:3px;right:3px;width:14px;height:14px;border-radius:50%;background:#fff;transition:right .15s}
#X .sl-switch input:checked+i{background:var(--acc)}#X .sl-switch input:checked+i::after{right:17px}
#X .sl-hero{background:#0f2f3a;color:#fff;border-radius:18px;padding:20px 24px}
#X .sl-status{display:flex;align-items:center;gap:8px;font-size:13px;color:#b9d3d8}
#X .sl-status i{width:9px;height:9px;border-radius:50%;background:#4ade9c;box-shadow:0 0 0 4px rgba(74,222,156,.18)}
#X .sl-status.stale{color:#ffd0d6}#X .sl-status.stale i{background:#ff6b7f;box-shadow:0 0 0 4px rgba(255,107,127,.22)}
#X .sl-stats{display:grid;grid-template-columns:1.4fr 1.4fr 1fr 1fr;margin:18px 0 20px;gap:16px}
#X .sl-stat{display:flex;flex-direction:column;border-inline-start:1px solid rgba(255,255,255,.16);padding-inline-start:16px}
#X .sl-stat:first-child{border:0;padding:0}
#X .sl-stat span,#X .sl-stat em{font-size:12.5px;color:#a9c6cc;font-style:normal}
#X .sl-stat b{font-size:26px;line-height:1.35}#X .sl-stat:first-child b{font-size:34px}#X .sl-stat small{font-size:13px;font-weight:400}
#X .sl-flowttl{font-size:12.5px;color:#a9c6cc;margin-bottom:8px}
#X .sl-rail{display:flex;gap:3px;height:18px;border-radius:6px;overflow:hidden}
#X .sl-rail button{border:0;padding:0;flex-basis:0;min-width:6px;filter:brightness(1.35)}#X .sl-rail button.dim{opacity:.3}
#X .sl-legend{display:flex;flex-wrap:wrap;gap:6px 18px;margin-top:10px;font-size:12.5px;color:#dcebee}
#X .sl-legend i{display:inline-block;width:9px;height:9px;border-radius:2px;margin-inline-end:6px;filter:brightness(1.35)}
#X .sl-cards{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px}
#X .sl-card{display:block;width:100%;text-align:right;color:var(--ink);background:var(--card);border:1px solid var(--line);border-top:4px solid var(--t);border-radius:14px;padding:14px 16px}
#X .sl-card:hover{border-color:var(--t)}#X .sl-card.on{border-color:var(--t);box-shadow:0 0 0 2px var(--t)}
#X .sl-card.idle .sl-count,#X .sl-card.idle .sl-value{color:#98a8af}
#X .sl-cardhead{display:flex;justify-content:space-between;gap:8px;font-weight:700;font-size:14px}
#X .sl-cardhead code{font:700 11px/1.8 inherit;color:var(--t);background:#f1f5f6;border-radius:5px;padding:0 7px}
#X .sl-count{font-size:32px;font-weight:700;line-height:1.35;margin-top:6px}#X .sl-count small,#X .sl-value small{font-size:12px;font-weight:400;color:var(--mut)}
#X .sl-value{font-size:18px;font-weight:600;color:var(--t)}#X .sl-avg{font-size:12px;color:var(--mut)}
#X .sl-spark{display:block;width:100%;height:38px;margin:10px 0}
#X .sl-delta{display:grid;grid-template-columns:1fr auto 92px;gap:8px;font-size:12px;border-top:1px solid #edf2f3;padding:5px 0}
#X .sl-delta span,#X .sl-delta small{color:var(--mut);font-size:12px}#X .sl-delta small{text-align:left}
#X .up{color:#17794e}#X .down{color:#b4233c}#X .flat{color:#8c9ca3}
#X .sl-panel{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:16px}
#X .sl-head{margin-bottom:12px}#X .sl-scroll{overflow:auto;max-height:560px}
#X .sl-chart{direction:ltr;display:block;width:100%;min-width:560px}#X .sl-chart text{font-size:11px;fill:#5d7079}#X .sl-grid{stroke:#e5ecee;stroke-dasharray:3 4}
#X table{width:100%;border-collapse:collapse;text-align:right;font-size:13px}
#X th{position:sticky;top:0;background:#f1f5f6;color:var(--mut);font-weight:600;padding:9px 12px;white-space:nowrap}
#X td{padding:9px 12px;border-bottom:1px solid #edf2f3;white-space:nowrap}#X tbody tr:hover{background:#f7fafb}
#X .sl-pill{display:inline-block;min-width:80px;text-align:center;border-radius:20px;padding:1px 10px;font-weight:600}
#X .sl-pill.up{background:#e5f4ec}#X .sl-pill.down{background:#fbe9ec}#X .sl-pill.flat{background:#eef2f3}
#X .sl-min{font-size:13px;margin:0}#X .sl-min input{width:110px;border:1px solid var(--line);border-radius:8px;padding:4px 8px;margin-inline-start:6px}
#X .sl-pager{justify-content:center;margin-top:12px;font-size:13px}
#X .sl-empty{padding:24px;text-align:center;color:var(--mut)}
@media (max-width:1000px){#X .sl-cards{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media (max-width:640px){#X .sl-cards{grid-template-columns:1fr}}
@media (max-width:760px){#X .sl-stats{grid-template-columns:1fr 1fr}#X .sl-stat:nth-child(odd){border:0;padding:0}#X .sl-hero{padding:16px}#X .sl-stat b,#X .sl-stat:first-child b{font-size:22px}}
@media (prefers-reduced-motion:reduce){#X *,#X *::after{transition:none!important}}`.replace(/#X/g, '#' + SECTION_ID);
    function addStyles() {
        const d = global.document; if (d.getElementById('slStyles')) return;
        const font = d.createElement('link'); font.rel = 'stylesheet'; font.href = 'https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;600;700&display=swap';
        const st = d.createElement('style'); st.id = 'slStyles'; st.textContent = CSS;
        d.head.append(font, st);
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
            addStyles();
            sec.innerHTML = `<div dir="rtl" class="sl-root"><div class="sl-title"><h2>${TITLE}</h2><span>تُحدَّث كل ساعة من لوحتي SMC</span></div><div id="slBody"><div class="sl-panel sl-empty">جارٍ التحميل…</div></div></div>`;
            sec.addEventListener('click', onClick);
            sec.addEventListener('change', e => { if (e.target.matches('[data-auto]')) setAuto(e.target.checked); else if (e.target.matches('[data-min]')) { S.feedMin = Math.max(0, +e.target.value || 0); S.feedPage = 0; paint(); } });
        }
        sec.classList.remove('hidden'); setAuto(true); load();
    }
    global.SmcLive = { cardStats, changes, staleHours, flagsOf, stageOf, view, _state: S };
    global.loadSmcLive = open; global.smcLiveReady = true;
})(typeof window !== 'undefined' ? window : globalThis);
