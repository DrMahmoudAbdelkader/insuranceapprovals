/** pa-table.js — one flexible data table for the Pharmacy Audit screens (local or server-side data).
 *  Sorting: click a header = ascending, again = descending, again = off. SHIFT+click adds a second / third sort key (a small number shows the priority).
 *  Also: global search, per-table column chooser, page size, first/prev/next/last + jump to page, totals row, Excel export of the FULL filtered set, reset.
 *  Sort / page size / hidden columns are remembered per table id in localStorage (optional: everything works without it).
 *  Pure helpers (sortRows, filterRows, pageCount) are exported so they can be unit-tested without a browser. */
(function (global) {
    'use strict';
    const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const NUM = { num: 1, money: 1 };
    const money = v => v == null || v === '' ? '—' : Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const intf = v => v == null || v === '' ? '—' : Number(v).toLocaleString('en-US', { maximumFractionDigits: 3 });
    const store = { get(k) { try { return JSON.parse(global.localStorage.getItem(k)); } catch (e) { return null; } }, set(k, v) { try { global.localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* private window etc. */ } } };

    const raw = (c, r) => c.get ? c.get(r) : r[c.k];
    function cmp(c, a, b) {
        const x = raw(c, a), y = raw(c, b), nx = x == null || x === '', ny = y == null || y === '';
        if (nx || ny) return nx === ny ? 0 : nx ? 1 : -1;                                   // empty values always last (before the direction flip, see sortRows)
        if (NUM[c.type]) return Number(x) - Number(y);
        return String(x).localeCompare(String(y), 'ar', { numeric: true, sensitivity: 'base' });
    }
    /** stable multi-key sort; sort = [{k, dir:'asc'|'desc'}, ...]; empty values stay at the bottom whichever the direction */
    function sortRows(rows, cols, sort) {
        const by = {}; cols.forEach(c => by[c.k] = c); const keys = (sort || []).filter(s => by[s.k]);
        if (!keys.length) return rows.slice();
        return rows.map((r, i) => [r, i]).sort((A, B) => {
            for (const s of keys) {
                const c = by[s.k], x = raw(c, A[0]), y = raw(c, B[0]), ex = x == null || x === '', ey = y == null || y === '';
                if (ex || ey) { if (ex !== ey) return ex ? 1 : -1; continue; }
                const d = cmp(c, A[0], B[0]); if (d) return s.dir === 'desc' ? -d : d;
            }
            return A[1] - B[1];
        }).map(p => p[0]);
    }
    const textOf = (c, r) => { const v = raw(c, r); return v == null ? '' : String(v).toLowerCase(); };
    /** q = free text across the visible columns ; colFilters = {k: text} ; every word of q must appear */
    function filterRows(rows, cols, q, colFilters) {
        const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean), cf = Object.entries(colFilters || {}).filter(([, v]) => String(v).trim() !== '');
        if (!words.length && !cf.length) return rows;
        const by = {}; cols.forEach(c => by[c.k] = c);
        return rows.filter(r => {
            if (words.length) { const hay = cols.filter(c => !c.noSearch).map(c => textOf(c, r)).join(' \u0001 '); if (!words.every(w => hay.includes(w))) return false; }
            return cf.every(([k, v]) => by[k] && textOf(by[k], r).includes(String(v).trim().toLowerCase()));
        });
    }
    const pageCount = (total, size) => Math.max(1, Math.ceil((total || 0) / Math.max(1, size)));

    function create(host, opt) {
        const cols = opt.cols, id = 'pa_' + (opt.id || 'tbl'), saved = store.get(id) || {};
        const S = { sort: Array.isArray(saved.sort) ? saved.sort.filter(s => cols.some(c => c.k === s.k)) : (opt.sort || []), size: saved.size || opt.size || 50, page: 0, q: '', cf: {}, hidden: new Set(saved.hidden || cols.filter(c => c.hidden).map(c => c.k)), rows: opt.data || [], total: 0, busy: false, seq: 0 };
        if (saved.sort === undefined && opt.sort) S.sort = opt.sort.slice();
        const remote = typeof opt.fetch === 'function', sizes = opt.sizes || [25, 50, 100, 250, 500], doc = host.ownerDocument || global.document;
        const vis = () => cols.filter(c => !S.hidden.has(c.k));
        const persist = () => store.set(id, { sort: S.sort, size: S.size, hidden: [...S.hidden] });
        host.innerHTML = `<div class="pa-t space-y-2">
          <div class="flex flex-wrap items-center gap-2 text-sm" data-bar>
            ${opt.search === false ? '' : '<input data-q placeholder="Search all columns…" class="border rounded p-1 w-56">'}
            <span data-extra></span>
            <details class="relative"><summary class="px-2 py-1 bg-gray-100 rounded cursor-pointer select-none">Columns</summary>
              <div class="absolute z-20 bg-white border rounded shadow p-2 mt-1 max-h-72 overflow-auto min-w-[12rem]" data-colmenu>${cols.map(c => `<label class="block whitespace-nowrap"><input type="checkbox" data-col="${esc(c.k)}" ${S.hidden.has(c.k) ? '' : 'checked'}> ${esc(c.label)}</label>`).join('')}</div></details>
            <label>Rows <select data-size class="border rounded p-1">${sizes.map(n => `<option ${n === S.size ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
            <button data-reset class="px-2 py-1 bg-gray-100 rounded" title="Clear sorting and search">Reset</button>
            ${opt.export === false ? '' : '<button data-export class="px-2 py-1 bg-emerald-600 text-white rounded">Export Excel</button>'}
            <span data-info class="text-xs text-gray-600 ml-auto"></span></div>
          <div class="overflow-x-auto bg-white rounded-xl shadow max-h-[70vh]"><table class="w-full text-xs text-left"><thead class="bg-gray-100 sticky top-0 z-10" data-head></thead><tbody data-body></tbody><tfoot data-foot class="bg-gray-50 font-semibold"></tfoot></table></div>
          <div class="flex flex-wrap items-center gap-1 text-sm" data-pager></div></div>`;
        const $ = s => host.querySelector(s);

        const sortMark = k => { const i = S.sort.findIndex(s => s.k === k); if (i < 0) return '<span class="text-gray-300">⇅</span>'; return (S.sort[i].dir === 'asc' ? '▲' : '▼') + (S.sort.length > 1 ? `<sup>${i + 1}</sup>` : ''); };
        function head() {
            $('[data-head]').innerHTML = '<tr>' + vis().map(c => `<th class="p-2 whitespace-nowrap ${c.sortable === false ? '' : 'cursor-pointer select-none hover:bg-gray-200'}" data-k="${esc(c.k)}" title="${c.sortable === false ? '' : 'Click to sort, Shift+click for a second sort'}">${esc(c.label)} ${c.sortable === false ? '' : sortMark(c.k)}</th>`).join('') + '</tr>' +
                (opt.colFilters ? '<tr>' + vis().map(c => `<th class="p-1"><input data-cf="${esc(c.k)}" value="${esc(S.cf[c.k] || '')}" class="border rounded p-0.5 w-full min-w-[4rem] font-normal" placeholder="Filter"></th>`).join('') + '</tr>' : '');
            $('[data-head]').querySelectorAll('th[data-k]').forEach(th => th.onclick = e => {
                const c = cols.find(x => x.k === th.dataset.k); if (c.sortable === false) return;
                const i = S.sort.findIndex(s => s.k === c.k), cur = i < 0 ? null : S.sort[i].dir, first = c.firstDir || (NUM[c.type] ? 'desc' : 'asc'), other = first === 'asc' ? 'desc' : 'asc', next = cur == null ? first : cur === first ? other : null;
                if (e.shiftKey) { if (i >= 0) { if (next) S.sort[i].dir = next; else S.sort.splice(i, 1); } else S.sort.push({ k: c.k, dir: next }); }
                else S.sort = next ? [{ k: c.k, dir: next }] : [];
                S.page = 0; persist(); refresh();
            });
            $('[data-head]').querySelectorAll('input[data-cf]').forEach(inp => { inp.onclick = e => e.stopPropagation(); inp.oninput = () => { S.cf[inp.dataset.cf] = inp.value; clearTimeout(inp._t); inp._t = setTimeout(() => { S.page = 0; refresh(true); }, 250); }; });
        }
        const cell = (c, r) => c.render ? c.render(r) : c.type === 'money' ? money(raw(c, r)) : c.type === 'num' ? intf(raw(c, r)) : esc(raw(c, r) == null || raw(c, r) === '' ? '—' : raw(c, r));
        function body(rows, total) {
            const vs = vis();
            $('[data-body]').innerHTML = rows.map((r, i) => `<tr class="border-t ${opt.onRow ? 'hover:bg-indigo-50 cursor-pointer' : ''} ${opt.rowClass ? opt.rowClass(r) : ''}" data-i="${i}">${vs.map(c => `<td class="p-2 ${c.cls || ''}" dir="${c.ltr ? 'ltr' : 'auto'}">${cell(c, r)}</td>`).join('')}</tr>`).join('') ||
                `<tr><td class="p-4 text-gray-500 text-center" colspan="${vs.length}">${opt.empty || 'No data'}</td></tr>`;
            const sums = vs.filter(c => c.sum), where = remote ? 'page' : 'shown';
            $('[data-foot]').innerHTML = sums.length ? `<tr>${vs.map((c, i) => c.sum ? `<td class="p-2">${c.type === 'money' ? money(rows.reduce((s, r) => s + (Number(raw(c, r)) || 0), 0)) : intf(rows.reduce((s, r) => s + (Number(raw(c, r)) || 0), 0))}</td>` : `<td class="p-2 text-gray-500">${i === 0 ? 'Total ' + where : ''}</td>`).join('')}</tr>` : '';
            if (opt.onRow) $('[data-body]').querySelectorAll('tr[data-i]').forEach(tr => tr.onclick = e => { if (!e.target.closest('input,button,select,a,label')) opt.onRow(rows[+tr.dataset.i], e); });
            if (opt.afterRender) opt.afterRender($('[data-body]'), rows, ctl);
        }
        function pager(total) {
            const n = pageCount(total, S.size); if (S.page >= n) S.page = n - 1; const p = S.page, b = (l, t, d) => `<button data-pg="${t}" class="px-2 py-1 bg-gray-100 rounded ${d ? 'opacity-40' : ''}" ${d ? 'disabled' : ''}>${l}</button>`;
            $('[data-pager]').innerHTML = b('«', 'first', p === 0) + b('Previous', 'prev', p === 0) + `<span class="px-2">Page <input data-jump type="number" min="1" max="${n}" value="${p + 1}" class="border rounded p-0.5 w-16"> of ${n}</span>` + b('Next', 'next', p >= n - 1) + b('»', 'last', p >= n - 1);
            $('[data-pager]').querySelectorAll('[data-pg]').forEach(x => x.onclick = () => { S.page = { first: 0, prev: p - 1, next: p + 1, last: n - 1 }[x.dataset.pg]; refresh(!remote); });
            const j = $('[data-jump]'); j.onchange = () => { S.page = Math.min(n, Math.max(1, +j.value || 1)) - 1; refresh(!remote); };
        }
        function info(total, shown, extra) { $('[data-info]').textContent = `${Number(total).toLocaleString('en-US')} rows` + (shown !== total ? ` of ${Number(shown).toLocaleString('en-US')}` : '') + (extra ? ' · ' + extra : ''); }
        const view = () => { const f = filterRows(S.rows, vis().concat(cols.filter(c => S.hidden.has(c.k) && S.cf[c.k])), S.q, S.cf), s = sortRows(f, cols, S.sort); return { all: S.rows.length, rows: s }; };
        async function refresh(localOnly) {
            const my = ++S.seq;
            if (!remote) { head(); const v = view(), n = v.rows.length; S.page = Math.min(S.page, pageCount(n, S.size) - 1); body(v.rows.slice(S.page * S.size, (S.page + 1) * S.size), n); pager(n); info(n, v.all); return; }
            head(); $('[data-info]').textContent = 'Loading…';
            try {
                const r = await opt.fetch({ sort: S.sort.slice(), q: S.q, cf: { ...S.cf }, page: S.page, size: S.size });
                if (my !== S.seq) return;                                                       // an older answer arriving late must not overwrite a newer one
                S.rows = r.rows; S.total = r.total; S.page = Math.min(S.page, pageCount(r.total, S.size) - 1); body(r.rows, r.total); pager(r.total); info(r.total, r.total, r.note);
            } catch (e) { if (my === S.seq) { $('[data-info]').textContent = ''; $('[data-body]').innerHTML = `<tr><td class="p-4 text-rose-700" colspan="${vis().length}">${esc((e.response && e.response.data && (e.response.data.message || e.response.data.hint)) || e.message)}</td></tr>`; } }
        }
        const q = $('[data-q]'); if (q) q.oninput = () => { clearTimeout(q._t); q._t = setTimeout(() => { S.q = q.value; S.page = 0; refresh(); }, remote ? 400 : 150); };
        $('[data-size]').onchange = e => { S.size = +e.target.value; S.page = 0; persist(); refresh(); };
        $('[data-reset]').onclick = () => { S.sort = (opt.sort || []).slice(); S.q = ''; S.cf = {}; S.page = 0; if (q) q.value = ''; persist(); refresh(); };
        host.querySelectorAll('[data-col]').forEach(cb => cb.onchange = () => { cb.checked ? S.hidden.delete(cb.dataset.col) : S.hidden.add(cb.dataset.col); persist(); refresh(true); });
        const ex = $('[data-export]');
        if (ex) ex.onclick = async () => {
            ex.disabled = true; const old = ex.textContent; ex.textContent = 'Preparing…';
            try {
                let rows; if (!remote) rows = view().rows;
                else if (opt.exportAll) rows = sortRows(await opt.exportAll({ q: S.q, cf: { ...S.cf } }, n => { ex.textContent = `Preparing… ${n.toLocaleString('en-US')} rows`; }), cols, S.sort);
                else { rows = []; for (let p = 0; ; p++) { const r = await opt.fetch({ sort: S.sort.slice(), q: S.q, cf: { ...S.cf }, page: p, size: 1000 }); rows = rows.concat(r.rows); if (rows.length >= r.total || !r.rows.length) break; } }
                const vs = cols.filter(c => !c.noExport), out = rows.map(r => Object.fromEntries(vs.map(c => [c.label, c.exportValue ? c.exportValue(r) : (NUM[c.type] ? (raw(c, r) == null || raw(c, r) === '' ? null : Number(raw(c, r))) : (raw(c, r) == null ? '' : raw(c, r)))])));
                const X = global.XLSX; if (!X) throw new Error('Excel library not loaded');
                const wb = X.utils.book_new(); X.utils.book_append_sheet(wb, X.utils.json_to_sheet(out), 'data'); X.writeFile(wb, (opt.exportName || 'pharmacy_audit') + '.xlsx', { compression: true });
            } catch (e) { global.alert && global.alert('Export failed: ' + ((e.response && e.response.data && e.response.data.message) || e.message)); } finally { ex.disabled = false; ex.textContent = old; }
        };
        const ctl = { reload: () => refresh(), setData(rows) { S.rows = rows; S.page = 0; refresh(); }, state: () => ({ sort: S.sort.slice(), size: S.size, page: S.page, q: S.q, hidden: [...S.hidden] }), extra: () => $('[data-extra]'), rows: () => S.rows };
        if (opt.extra) opt.extra($('[data-extra]'), ctl);
        refresh(); return ctl;
    }
    global.PaTable = { create, sortRows, filterRows, pageCount, money, intf, esc };
})(typeof window !== 'undefined' ? window : globalThis);
