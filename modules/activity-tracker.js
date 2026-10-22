/* =====================================================================================================
   modules/activity-tracker.js  -  records what each signed-in user does into public.user_activity_log
   Works with this app's own auth (axios + localStorage 'access_token'), no supabase-js needed.
   Loaded from index.html BEFORE loader.js and started by the inline ActivityTracker.init(...) call there.

   Sends (small, batched, via the user's own token):
     login / session_restore / logout   hooks in index.html
     module_open / denied               hooks in loader.js navigateTo()
     usage  (every 10 min + tab hide)   request count, per-table counts, clicks/keys   (detail.tables, detail.ui)
     write  (same flush)                POST/PATCH/PUT/DELETE count and tables

   User id, time, IP and browser are stamped by the DATABASE trigger, so they cannot be faked from here.
   Only table / function NAMES and counts are recorded: never row content, filters or patient data.
   Counts every request the page makes to Supabase, whether it goes through axios (XHR) or fetch.
   Failures are swallowed on purpose: tracking must never break the app.

   Limit: a user who blocks this script produces no usage rows. The server-side auth rows
   (user_activity_backfill.sql) cannot be blocked, which is why the dashboard shows both.
   ===================================================================================================== */
(function (global) {
  'use strict';
  if (global.ActivityTracker && global.ActivityTracker.__ready) return;

  var VERSION = 2;
  var cfg = null, origFetch = null, started = false;
  var queue = [];
  var cur = fresh();
  var lastModule = { name: null, at: 0 };
  var sendTimer = null;

  function fresh() { return { reqs: 0, tables: {}, writes: 0, wtables: {}, ui: 0 }; }
  function rid() {
    try { return crypto.randomUUID(); } catch (e) { return 'x' + Math.random().toString(36).slice(2) + Date.now().toString(36); }
  }

  /* The app calls localStorage.clear() on every logout / session expiry, so the device id also lives in a
     long-lived cookie. Without it every login would look like a brand-new device. */
  function readCookie(n) { try { var m = document.cookie.match(new RegExp('(?:^|; )' + n + '=([^;]*)')); return m ? decodeURIComponent(m[1]) : null; } catch (e) { return null; } }
  function writeCookie(n, v) { try { document.cookie = n + '=' + encodeURIComponent(v) + '; max-age=' + 63072000 + '; path=/; SameSite=Lax' + (location.protocol === 'https:' ? '; Secure' : ''); } catch (e) {} }
  var deviceId = (function () {
    var d = null;
    try { d = localStorage.getItem('ual_device'); } catch (e) {}
    d = d || readCookie('ual_device') || rid();
    try { localStorage.setItem('ual_device', d); } catch (e) {}
    writeCookie('ual_device', d);
    return d;
  })();
  var sessionId = (function () {
    try { var s = sessionStorage.getItem('ual_session'); if (!s) { s = rid(); sessionStorage.setItem('ual_session', s); } return s; }
    catch (e) { return rid(); }
  })();

  function token() { try { return localStorage.getItem('access_token'); } catch (e) { return null; } }

  /* ---------- count requests: axios uses XHR, other code may use fetch ---------- */
  function classify(url) {
    if (!cfg || typeof url !== 'string') return null;
    if (url.indexOf(cfg.supabaseUrl) !== 0) return null;
    var p = url.slice(cfg.supabaseUrl.length).split('?')[0], m;
    if ((m = p.match(/^\/rest\/v1\/rpc\/([^/]+)/))) return /^activity_/.test(m[1]) ? null : 'rpc:' + m[1];
    if ((m = p.match(/^\/rest\/v1\/([^/]+)/)))      return m[1] === 'user_activity_log' ? null : m[1];
    if (p.indexOf('/auth/v1/') === 0)               return 'auth';
    if (p.indexOf('/storage/v1/') === 0)            return 'storage';
    if ((m = p.match(/^\/functions\/v1\/([^/]+)/))) return 'fn:' + m[1];
    return 'other';
  }
  function count(url, method) {
    try {
      var t = classify(String(url));
      if (!t) return;
      method = String(method || 'GET').toUpperCase();
      cur.reqs++; cur.tables[t] = (cur.tables[t] || 0) + 1;
      if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS' && t !== 'auth') {
        cur.writes++; cur.wtables[t] = (cur.wtables[t] || 0) + 1;
      }
    } catch (e) { /* never break the app */ }
  }
  function wrapNetwork() {
    if (typeof global.fetch === 'function' && !origFetch) {
      origFetch = global.fetch.bind(global);
      global.fetch = function (input, init) {
        try { count(typeof input === 'string' ? input : (input && input.url) || '', (init && init.method) || (input && input.method)); } catch (e) {}
        return origFetch(input, init);
      };
    }
    if (global.XMLHttpRequest && !global.XMLHttpRequest.__ualWrapped) {
      var P = global.XMLHttpRequest.prototype, open = P.open, send = P.send;
      P.open = function (method, url) { try { this.__ual = [method, String(url)]; } catch (e) {} return open.apply(this, arguments); };
      P.send = function () { try { if (this.__ual) count(this.__ual[1], this.__ual[0]); } catch (e) {} return send.apply(this, arguments); };
      global.XMLHttpRequest.__ualWrapped = true;
    }
  }

  /* ---------- sending ---------- */
  function row(type, module, n, detail) {
    return { event_type: type, module: module || null, device_id: deviceId, session_id: sessionId, req_count: n || 0, detail: detail || null };
  }
  function post(rows, keepalive) {
    var tk = token();
    if (!rows.length || !tk || !cfg) return Promise.resolve(false);
    return origFetch(cfg.supabaseUrl + '/rest/v1/user_activity_log', {
      method: 'POST', keepalive: !!keepalive,
      headers: { 'Content-Type': 'application/json', apikey: cfg.anonKey, Authorization: 'Bearer ' + tk, Prefer: 'return=minimal' },
      body: JSON.stringify(rows)
    }).then(function (r) {
      if (!r.ok) { try { console.warn('[ActivityTracker] POST failed', r.status); } catch (e) {} }
      return r.ok;
    }, function (e) { try { console.warn('[ActivityTracker] network error', e); } catch (x) {} return false; });
  }
  function takeUsageRows() {
    var rows = [];
    if (cur.reqs || cur.ui) rows.push(row('usage', null, cur.reqs, { tables: cur.tables, ui: cur.ui, v: VERSION }));
    if (cur.writes) rows.push(row('write', null, cur.writes, { tables: cur.wtables }));
    cur = fresh();
    return rows;
  }
  function flush(keepalive) {
    if (!cfg || !origFetch) return Promise.resolve(false);
    if (!token()) return Promise.resolve(false);          // not signed in: keep counters, send after login
    var rows = queue.splice(0).concat(takeUsageRows());
    if (!rows.length) return Promise.resolve(true);
    if (rows.length > 40) rows = rows.slice(-40);
    return post(rows, keepalive).then(function (ok) {
      if (!ok && queue.length < 60) queue = rows.concat(queue);   // retry on the next flush
      return ok;
    });
  }
  function soon() { clearTimeout(sendTimer); sendTimer = setTimeout(function () { flush(false); }, 1500); }
  function push(type, module, detail) { queue.push(row(type, module, 0, detail)); soon(); }

  /* ---------- public events ---------- */
  function moduleOpen(name, detail) {
    if (!name) return;
    var now = Date.now();
    if (lastModule.name === name && now - lastModule.at < 5000) return;
    lastModule = { name: String(name), at: now };
    push('module_open', String(name), detail);
  }
  function denied(name, detail) { if (name) { queue.push(row('denied', String(name), 0, detail)); soon(); } }
  function login()          { cur = fresh(); push('login', null); }
  function sessionRestore() { push('session_restore', null); }
  /* call at the TOP of logout()/handleSessionExpired(), before localStorage.clear(): the token is still there */
  function logoutNow(reason) { queue.push(row('logout', null, 0, reason ? { reason: String(reason) } : null)); return flush(true); }

  function init(options) {
    if (started) return;
    cfg = { supabaseUrl: String((options && options.supabaseUrl) || '').replace(/\/$/, ''), anonKey: options && options.anonKey };
    if (!cfg.supabaseUrl || !cfg.anonKey) { cfg = null; return; }
    started = true;
    wrapNetwork();
    var onUi = function () { cur.ui++; };
    document.addEventListener('click',   onUi, { capture: true, passive: true });
    document.addEventListener('keydown', onUi, { capture: true, passive: true });
    document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') flush(true); });
    global.addEventListener('pagehide', function () { flush(true); });
    setInterval(function () { flush(false); }, (options && options.flushMs) || 10 * 60 * 1000);
  }

  global.ActivityTracker = {
    __ready: true, init: init, moduleOpen: moduleOpen, denied: denied,
    login: login, sessionRestore: sessionRestore, logoutNow: logoutNow,
    flush: function () { return flush(false); }, deviceId: function () { return deviceId; }
  };
})(typeof window !== 'undefined' ? window : globalThis);
