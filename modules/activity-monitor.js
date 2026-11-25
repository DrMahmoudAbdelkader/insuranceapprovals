/* =====================================================================================================
   activity-monitor.js  -  OWNER-ONLY visual dashboard over public.user_activity_log

       window.loadActivityMonitor()   // called by loader.js navigateTo('activitymonitor'); mounts into #activityMonitorSection

   Talks to Supabase with the app's own getHeaders() / localStorage token (no supabase-js).
   Access: the page checks the signed-in user against OWNER_ID before showing anything, but the real lock is
   in the database: activity_overview() / activity_user_detail() raise 'forbidden' for every other user and RLS
   hides the table. Hiding the menu entry from other roles is still wise; it is only cosmetic.

   What you see
     - one row per user with 24-cell "hour strip" (Cairo time) so night / off-hours use is visible at a glance
     - flags:  same login on 2+ browsers at the same time, many devices / IPs, heavy request volume,
               blocked module attempts, night activity
     - hourly (or daily) request timeline
     - click a user: devices & IPs they used, day-by-day totals, tables they hit most, modules they opened,
       and the recent login / module / denied events
     - CSV export of the user table
   ===================================================================================================== */
(function (global) {
  'use strict';

  var OWNER_ID = '9b8fa9a6-0567-4a93-8e21-d0f8bc098394';
  var RANGES = [
    { k: '24h', label: 'Last 24 hours', ms: 864e5 },
    { k: '3d',  label: '3 days',  ms: 3 * 864e5 },
    { k: '7d',  label: '7 days',  ms: 7 * 864e5 },
    { k: '30d', label: '30 days', ms: 30 * 864e5 },
    { k: 'all', label: 'Everything', ms: null }
  ];

  var CSS = [
    '.am{--ink:#14232e;--mut:#5d6f7c;--line:#d6dde3;--paper:#f4f6f8;--card:#fff;--ok:#0f766e;--okbg:#d9efec;--warn:#a15c07;--warnbg:#fdecc8;--bad:#b42318;--badbg:#fbdad6;',
    'font:14px/1.45 "Segoe UI",Tahoma,system-ui,sans-serif;color:var(--ink);background:var(--paper);padding:20px;min-height:100%}',
    '@media (prefers-color-scheme:dark){.am{--ink:#e6edf2;--mut:#93a4b1;--line:#2b3b47;--paper:#0f1a22;--card:#16252f;--ok:#4fd1c0;--okbg:#14403b;--warn:#f2b45a;--warnbg:#47340f;--bad:#ff8a7d;--badbg:#4b1f1b}}',
    '.am *{box-sizing:border-box}.am h1{font-size:20px;margin:0;font-weight:650}.am h2{font-size:14px;margin:0 0 10px;font-weight:650}',
    '.am-top{display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between;margin-bottom:14px}',
    '.am-chips{display:flex;gap:6px;flex-wrap:wrap}',
    '.am button{font:inherit;color:inherit;background:var(--card);border:1px solid var(--line);border-radius:6px;padding:6px 12px;cursor:pointer}',
    '.am button:hover{border-color:var(--mut)}.am button:focus-visible{outline:2px solid var(--ok);outline-offset:2px}',
    '.am button[aria-pressed=true]{background:var(--ink);color:var(--paper);border-color:var(--ink)}',
    '.am-sum{display:flex;flex-wrap:wrap;gap:28px;margin:4px 0 18px}.am-sum b{display:block;font-size:22px;font-variant-numeric:tabular-nums}.am-sum span{color:var(--mut);font-size:12px}',
    '.am-card{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:14px;margin-bottom:16px;overflow-x:auto}',
    '.am table{border-collapse:collapse;width:100%;min-width:860px}.am th{font-weight:600;text-align:start;color:var(--mut);font-size:12px;padding:6px 8px;border-bottom:1px solid var(--line);white-space:nowrap}',
    '.am td{padding:8px;border-bottom:1px solid var(--line);vertical-align:middle}.am tr.am-row{cursor:pointer}.am tr.am-row:hover td{background:color-mix(in srgb,var(--ink) 5%,transparent)}',
    '.am td.n,.am th.n{text-align:end;font-variant-numeric:tabular-nums}.am small{color:var(--mut)}',
    '.am-pill{display:inline-block;border-radius:10px;padding:1px 8px;font-size:12px;margin:0 4px 4px 0;white-space:nowrap}',
    '.am-pill.bad{background:var(--badbg);color:var(--bad)}.am-pill.warn{background:var(--warnbg);color:var(--warn)}.am-pill.ok{background:var(--okbg);color:var(--ok)}',
    '.am-strip{display:inline-grid;grid-template-columns:repeat(24,6px);gap:1px;height:16px;align-items:end}.am-strip i{display:block;background:var(--ok);min-height:1px;border-radius:1px}',
    '.am-strip i.night{background:var(--warn)}',
    '.am-drawer{position:fixed;inset:0 0 0 auto;width:min(720px,100%);background:var(--paper);border-inline-start:1px solid var(--line);box-shadow:-8px 0 24px rgba(0,0,0,.18);overflow:auto;padding:20px;z-index:9999}',
    '.am-bar{display:flex;align-items:center;gap:8px;margin:3px 0}.am-bar div{height:10px;background:var(--ok);border-radius:2px;min-width:2px}.am-bar span{font-variant-numeric:tabular-nums;color:var(--mut);font-size:12px}',
    '.am-err{color:var(--bad);background:var(--badbg);padding:10px 12px;border-radius:6px;margin-bottom:12px}',
    '.am-empty{color:var(--mut);padding:18px 4px}',
    '@media (prefers-reduced-motion:no-preference){.am-drawer{animation:amin .16s ease-out}@keyframes amin{from{transform:translateX(24px);opacity:0}}}'
  ].join('');

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function num(n) { return Number(n || 0).toLocaleString('en-US'); }
  function when(ts) {
    if (!ts) return '-';
    try { return new Date(ts).toLocaleString('en-GB', { timeZone: 'Africa/Cairo', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }); } catch (e) { return String(ts); }
  }
  function ua(s) {
    s = s || ''; if (!s || s === '-') return '-';
    var b = /Edg\//.test(s) ? 'Edge' : /OPR\//.test(s) ? 'Opera' : /Firefox\//.test(s) ? 'Firefox' : /Chrome\//.test(s) ? 'Chrome' : /Safari\//.test(s) ? 'Safari' : 'Other';
    var o = /Android/.test(s) ? 'Android' : /iPhone|iPad/.test(s) ? 'iOS' : /Windows/.test(s) ? 'Windows' : /Mac OS/.test(s) ? 'macOS' : /Linux/.test(s) ? 'Linux' : '';
    return b + (o ? ' / ' + o : '');
  }
  function median(a) { a = a.filter(function (x) { return x > 0; }).sort(function (x, y) { return x - y; }); return a.length ? a[Math.floor(a.length / 2)] : 0; }

  /* ---------- flags: simple, explainable rules ---------- */
  function flagsFor(u, med) {
    var f = [], hrs = u.hours || {}, total = 0, night = 0, h;
    for (h in hrs) { var v = Number(hrs[h]) || 0; total += v; if (Number(h) >= 0 && Number(h) <= 5) night += v; }
    if (u.overlap_buckets >= 1) f.push({ s: u.overlap_buckets >= 3 ? 'bad' : 'warn', t: 'Same login on ' + u.max_devices + ' browsers at once', w: 3 + Math.min(u.overlap_buckets, 5) });
    if (u.devices >= 3 || u.ips >= 4) f.push({ s: 'warn', t: u.devices + ' devices / ' + u.ips + ' IPs', w: 2 });
    if (u.requests >= Math.max(3 * med, 1500)) f.push({ s: 'warn', t: 'Heavy usage', w: 2 });
    if (u.denied > 0) f.push({ s: u.denied >= 3 ? 'bad' : 'warn', t: u.denied + ' blocked attempt' + (u.denied > 1 ? 's' : ''), w: 3 });
    if (total >= 200 && night / total >= 0.4) f.push({ s: 'warn', t: 'Night activity', w: 2 });
    return f;
  }

  function strip(hours) {
    var max = 0, i, vals = [];
    for (i = 0; i < 24; i++) { var v = Number((hours || {})[i]) || 0; vals.push(v); if (v > max) max = v; }
    return '<span class="am-strip" title="Requests per hour of day, Cairo time (amber = 00:00-05:59)">' + vals.map(function (v, i) {
      return '<i class="' + (i <= 5 ? 'night' : '') + '" style="height:' + (max ? Math.max(6, Math.round(v / max * 100)) : 6) + '%;opacity:' + (v ? 1 : .25) + '"></i>';
    }).join('') + '</span>';
  }

  function timelineSvg(tl, daily) {
    if (!tl || !tl.length) return '<div class="am-empty">No usage recorded in this period yet. Rows appear 10 minutes after users start working with the tracker installed.</div>';
    var pts = {}, order = [];
    tl.forEach(function (p) {
      var k = daily ? String(p.h).slice(0, 10) : String(p.h);
      if (!(k in pts)) { pts[k] = 0; order.push(k); }
      pts[k] += Number(p.req) || 0;
    });
    var max = Math.max.apply(null, order.map(function (k) { return pts[k]; })) || 1, W = 900, H = 120, bw = Math.max(2, Math.floor((W - 10) / order.length) - 1);
    var bars = order.map(function (k, i) {
      var h = Math.max(1, Math.round(pts[k] / max * (H - 18)));
      return '<rect x="' + (5 + i * (bw + 1)) + '" y="' + (H - 14 - h) + '" width="' + bw + '" height="' + h + '" fill="var(--ok)"><title>' + esc(k.replace('T', ' ')) + ': ' + num(pts[k]) + ' requests</title></rect>';
    }).join('');
    return '<svg viewBox="0 0 ' + W + ' ' + H + '" width="100%" role="img" aria-label="Requests over time">' + bars +
      '<text x="5" y="' + (H - 2) + '" font-size="10" fill="var(--mut)">' + esc(order[0].replace('T', ' ')) + '</text>' +
      '<text x="' + (W - 5) + '" y="' + (H - 2) + '" font-size="10" text-anchor="end" fill="var(--mut)">' + esc(order[order.length - 1].replace('T', ' ')) + '</text>' +
      '<text x="' + (W - 5) + '" y="10" font-size="10" text-anchor="end" fill="var(--mut)">max ' + num(max) + (daily ? ' / day' : ' / hour') + '</text></svg>';
  }

  function bars(obj, limit) {
    var arr = Object.keys(obj || {}).map(function (k) { return [k, Number(obj[k]) || 0]; }).sort(function (a, b) { return b[1] - a[1]; }).slice(0, limit || 8);
    if (!arr.length) return '<div class="am-empty">Nothing recorded.</div>';
    var max = arr[0][1] || 1;
    return arr.map(function (r) { return '<div class="am-bar"><div style="width:' + Math.round(r[1] / max * 220) + 'px"></div><span>' + esc(r[0]) + ' &nbsp; ' + num(r[1]) + '</span></div>'; }).join('');
  }

  /* ---------- plumbing for this app: axios-style auth in localStorage, REST via fetch ---------- */
  function baseUrl() { return (typeof SUPABASE_URL !== 'undefined' && SUPABASE_URL) || 'https://mafonoitqwwztotgigjg.supabase.co'; }
  function hdrs() { return typeof global.getHeaders === 'function' ? global.getHeaders() : { 'Content-Type': 'application/json' }; }
  function defaultRpc(name, args) {
    function call() { return fetch(baseUrl() + '/rest/v1/rpc/' + name, { method: 'POST', headers: hdrs(), body: JSON.stringify(args || {}) }); }
    function pack(r) {
      return r.json().catch(function () { return null; }).then(function (j) {
        return r.ok ? { data: j } : { error: { message: (j && (j.message || j.hint)) || ('HTTP ' + r.status) } };
      });
    }
    return call().then(function (r) {
      if (r.status === 401 && global.SessionManager && typeof global.SessionManager.refreshAccessToken === 'function') {
        return Promise.resolve(global.SessionManager.refreshAccessToken()).then(function (ok) { return ok ? call().then(pack) : pack(r); });
      }
      return pack(r);
    });
  }
  function currentUserId() {
    try {
      var part = (localStorage.getItem('access_token') || '').split('.')[1] || '';
      var p = JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/')));
      if (p.sub) return p.sub;
    } catch (e) {}
    return global.currentUser && global.currentUser.user && global.currentUser.user.id || null;
  }

  function mount(root, opts) {
    var rpc = (opts && opts.rpc) || defaultRpc, getUid = (opts && opts.userId) || currentUserId, state = { range: '7d', data: null, sort: 'risk' };
    if (!root) throw new Error('ActivityMonitor.mount(root, { rpc?, userId? })');
    if (!document.getElementById('am-css')) { var st = document.createElement('style'); st.id = 'am-css'; st.textContent = CSS; document.head.appendChild(st); }
    root.innerHTML = '<div class="am"><div class="am-empty">Loading…</div></div>';
    var box = root.firstChild;

    function window_() {
      var r = RANGES.filter(function (x) { return x.k === state.range; })[0];
      return { from: r.ms ? new Date(Date.now() - r.ms).toISOString() : '2000-01-01T00:00:00Z', to: new Date(Date.now() + 6e4).toISOString(), daily: !r.ms || r.ms > 3 * 864e5 };
    }

    function load() {
      var w = window_();
      box.querySelector('.am-body') && (box.querySelector('.am-body').style.opacity = .5);
      return rpc('activity_overview', { p_from: w.from, p_to: w.to }).then(function (res) {
        if (res.error) throw res.error;
        state.data = res.data; render(w);
      }).catch(function (e) { box.innerHTML = '<div class="am-err">Could not load the activity data: ' + esc(e && e.message || e) + '. Run user_activity_log.sql first, and sign in as the owner account.</div>'; });
    }

    function render(w) {
      var d = state.data || {}, users = (d.users || []).slice(), med = median(users.map(function (u) { return u.requests; }));
      users.forEach(function (u) { u._f = flagsFor(u, med); u._risk = u._f.reduce(function (a, x) { return a + x.w; }, 0); });
      users.sort(state.sort === 'req' ? function (a, b) { return b.requests - a.requests; } : function (a, b) { return b._risk - a._risk || b.requests - a.requests; });
      var totalReq = users.reduce(function (a, u) { return a + u.requests; }, 0), flagged = users.filter(function (u) { return u._risk > 0; }).length;

      var html = '<div class="am-top"><h1>User activity</h1><div class="am-chips">' + RANGES.map(function (r) {
        return '<button data-r="' + r.k + '" aria-pressed="' + (r.k === state.range) + '">' + r.label + '</button>';
      }).join('') + '<button data-act="refresh">Refresh</button><button data-act="csv">Export CSV</button></div></div>' +
        '<div class="am-sum"><div><b>' + num(users.length) + '</b><span>users seen</span></div><div><b>' + num(totalReq) + '</b><span>requests recorded</span></div>' +
        '<div><b>' + num(flagged) + '</b><span>users with flags</span></div><div><b>' + num((d.denied_recent || []).length) + '</b><span>blocked attempts</span></div></div>' +
        '<div class="am-body">';

      if ((d.denied_recent || []).length) {
        html += '<div class="am-card"><h2>Blocked module attempts (most recent)</h2><table><thead><tr><th>When (Cairo)</th><th>User</th><th>Module</th><th>IP</th></tr></thead><tbody>' +
          d.denied_recent.slice(0, 15).map(function (x) { return '<tr><td>' + when(x.ts) + '</td><td>' + esc(x.email || '-') + '</td><td>' + esc(x.module || '-') + '</td><td>' + esc(x.ip || '-') + '</td></tr>'; }).join('') + '</tbody></table></div>';
      }

      html += '<div class="am-card"><h2>Requests over time</h2>' + timelineSvg(d.timeline, w.daily) + '</div>';

      html += '<div class="am-card"><h2>Users <small>(click a row for devices, IPs and details; sorted by ' + (state.sort === 'req' ? 'requests' : 'flags, then requests') + ' - <a href="#" data-act="sort">switch</a>)</small></h2>';
      if (!users.length) html += '<div class="am-empty">No activity in this period. If you just installed it, run user_activity_backfill.sql to import past logins and sessions.</div>';
      else html += '<table><thead><tr><th>User</th><th>Flags</th><th class="n">Requests</th><th class="n">Writes</th><th class="n">Logins</th><th class="n">Devices</th><th class="n">IPs</th><th>Hours (Cairo)</th><th>Last seen</th></tr></thead><tbody>' +
        users.map(function (u) {
          return '<tr class="am-row" tabindex="0" data-u="' + esc(u.user_id) + '"><td><b>' + esc(u.full_name || u.email || u.user_id.slice(0, 8)) + '</b><br><small>' + esc(u.email || '') + (u.role ? ' &middot; ' + esc(u.role) : '') + '</small></td><td>' +
            (u._f.length ? u._f.map(function (f) { return '<span class="am-pill ' + f.s + '">' + esc(f.t) + '</span>'; }).join('') : '<span class="am-pill ok">normal</span>') +
            '</td><td class="n">' + num(u.requests) + '</td><td class="n">' + num(u.writes) + '</td><td class="n">' + num(u.logins) + '</td><td class="n">' + num(u.devices) + '</td><td class="n">' + num(u.ips) + '</td><td>' + strip(u.hours) + '</td><td>' + when(u.last_seen) + '</td></tr>';
        }).join('') + '</tbody></table>';
      html += '</div></div>';
      box.innerHTML = html;
      state.users = users;
    }

    function openDetail(uid) {
      var w = window_(), u = (state.users || []).filter(function (x) { return x.user_id === uid; })[0] || {};
      var dr = document.createElement('div'); dr.className = 'am am-drawer'; dr.setAttribute('role', 'dialog'); dr.setAttribute('aria-label', 'User detail');
      dr.innerHTML = '<div class="am-top"><h1>' + esc(u.full_name || u.email || 'User') + '</h1><button data-act="close">Close</button></div><div class="am-empty">Loading…</div>';
      document.body.appendChild(dr);
      dr.querySelector('[data-act=close]').focus();
      dr.addEventListener('click', function (e) { if (e.target.getAttribute && e.target.getAttribute('data-act') === 'close') dr.remove(); });
      dr.addEventListener('keydown', function (e) { if (e.key === 'Escape') dr.remove(); });
      rpc('activity_user_detail', { p_user: uid, p_from: w.from, p_to: w.to }).then(function (res) {
        if (res.error) throw res.error;
        var d = res.data || {}, h = '<div class="am-top"><h1>' + esc(u.full_name || (d.user && d.user.email) || 'User') + '<br><small>' + esc((d.user && d.user.email) || '') + '</small></h1><button data-act="close">Close</button></div>';
        h += '<div class="am-card"><h2>Flags</h2>' + ((u._f || []).length ? u._f.map(function (f) { return '<span class="am-pill ' + f.s + '">' + esc(f.t) + '</span>'; }).join('') : '<span class="am-pill ok">nothing unusual</span>') + '</div>';
        h += '<div class="am-card"><h2>Devices and IPs used</h2><table><thead><tr><th>Browser</th><th>IP</th><th>Device</th><th>First</th><th>Last</th><th class="n">Requests</th></tr></thead><tbody>' +
          (d.sessions || []).map(function (s) { return '<tr><td>' + esc(ua(s.ua)) + '</td><td>' + esc(s.ip) + '</td><td><small>' + esc(String(s.device_id).slice(0, 8)) + '</small></td><td>' + when(s.first_seen) + '</td><td>' + when(s.last_seen) + '</td><td class="n">' + num(s.req) + '</td></tr>'; }).join('') + '</tbody></table></div>';
        h += '<div class="am-card"><h2>Day by day</h2><table style="min-width:0"><thead><tr><th>Day</th><th class="n">Requests</th><th class="n">Events</th><th class="n">Devices</th><th class="n">IPs</th></tr></thead><tbody>' +
          (d.daily || []).slice().reverse().map(function (x) { return '<tr><td>' + esc(x.day) + '</td><td class="n">' + num(x.req) + '</td><td class="n">' + num(x.events) + '</td><td class="n">' + num(x.devices) + '</td><td class="n">' + num(x.ips) + '</td></tr>'; }).join('') + '</tbody></table></div>';
        var tt = {}; (u.top_tables || []).forEach(function (t) { tt[t.t] = t.n; });
        h += '<div class="am-card"><h2>Tables hit most</h2>' + bars(tt, 6) + '</div><div class="am-card"><h2>Modules opened</h2>' + bars(u.module_counts, 10) + '</div>';
        h += '<div class="am-card"><h2>Recent events</h2><table style="min-width:0"><thead><tr><th>When (Cairo)</th><th>Event</th><th>Module</th><th>IP</th></tr></thead><tbody>' +
          (d.events || []).slice(0, 60).map(function (e) { return '<tr><td>' + when(e.ts) + '</td><td>' + esc(e.event_type) + '</td><td>' + esc(e.module || '') + '</td><td>' + esc(e.ip || '') + '</td></tr>'; }).join('') + '</tbody></table></div>';
        dr.innerHTML = h; dr.querySelector('[data-act=close]').focus();
      }).catch(function (e) { dr.innerHTML = '<div class="am-err">Could not load: ' + esc(e && e.message || e) + '</div><button data-act="close">Close</button>'; });
    }

    function csv() {
      var rows = [['email', 'name', 'role', 'requests', 'writes', 'logins', 'denied', 'devices', 'ips', 'overlap_10min_windows', 'flags', 'last_seen']];
      (state.users || []).forEach(function (u) { rows.push([u.email, u.full_name, u.role, u.requests, u.writes, u.logins, u.denied, u.devices, u.ips, u.overlap_buckets, u._f.map(function (f) { return f.t; }).join(' | '), u.last_seen]); });
      var text = rows.map(function (r) { return r.map(function (c) { c = c == null ? '' : String(c); return /[",\n]/.test(c) ? '"' + c.replace(/"/g, '""') + '"' : c; }).join(','); }).join('\n');
      var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['\ufeff' + text], { type: 'text/csv;charset=utf-8' }));
      a.download = 'user_activity_' + state.range + '.csv'; document.body.appendChild(a); a.click(); a.remove();
    }

    box.addEventListener('click', function (e) {
      var t = e.target, b = t.closest && t.closest('[data-r],[data-act],[data-u]'); if (!b) return;
      if (b.hasAttribute('data-r')) { state.range = b.getAttribute('data-r'); load(); }
      else if (b.getAttribute('data-act') === 'refresh') load();
      else if (b.getAttribute('data-act') === 'csv') csv();
      else if (b.getAttribute('data-act') === 'sort') { e.preventDefault(); state.sort = state.sort === 'risk' ? 'req' : 'risk'; render(window_()); }
      else if (b.hasAttribute('data-u')) openDetail(b.getAttribute('data-u'));
    });
    box.addEventListener('keydown', function (e) { if (e.key === 'Enter' && e.target.getAttribute && e.target.getAttribute('data-u')) openDetail(e.target.getAttribute('data-u')); });

    // UI gate (the database is the real gate)
    Promise.resolve(getUid()).then(function (id) {
      if (id !== OWNER_ID) { box.innerHTML = '<div class="am-err">This page is available to the app owner only.</div>'; return; }
      load();
    });
  }

  global.ActivityMonitor = { mount: mount };
  // loader.js calls this each time the owner opens the tab (a fresh load = fresh numbers)
  global.loadActivityMonitor = function () {
    var root = document.getElementById('activityMonitorSection');
    if (root) mount(root);
  };
  global.activityMonitorReady = true;
})(typeof window !== 'undefined' ? window : globalThis);
