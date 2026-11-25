/**
 * keepalive.js — periodic DB ping so the Supabase project/connection stays warm while a user is logged in.
 * Patched: no duplicated anon key (uses the app's getHeaders(), so key + token stay in one place),
 * real success check (fetch does not throw on 401/500, so "ping OK" was logged for failures),
 * no overlapping pings, request timeout, skips while the tab is hidden/offline,
 * 401 is reported once (session_manager owns refresh/logout — this file never touches the session).
 */

let _keepAliveTimer = null;
let _keepAliveBusy = false;
let _keepAliveWarned401 = false;

function startKeepAlive() {
  stopKeepAlive();
  const FOUR_MINUTES = 4 * 60 * 1000;
  const TIMEOUT_MS = 15 * 1000;
  const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';

  async function ping() {
    if (_keepAliveBusy) return;                                   // previous ping still in flight
    if (typeof document !== 'undefined' && document.hidden) return;   // background tab: nothing to keep warm for
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

    const token = localStorage.getItem('access_token');
    if (!token) return;                                           // logged out

    _keepAliveBusy = true;
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), TIMEOUT_MS) : null;
    try {
      const headers = typeof window.getHeaders === 'function' ? window.getHeaders() : null;
      if (!headers || !headers.apikey) { console.warn('[keepalive] getHeaders() unavailable — skipped'); return; }

      const res = await fetch(`${SUPABASE_URL}/rest/v1/system_settings?select=id&limit=1`, {
        headers,
        signal: ctrl ? ctrl.signal : undefined
      });

      if (res.ok) {
        _keepAliveWarned401 = false;
        console.log('[keepalive] DB ping OK');
      } else if (res.status === 401 || res.status === 403) {
        if (!_keepAliveWarned401) {
          _keepAliveWarned401 = true;
          console.warn('[keepalive] token rejected (' + res.status + ') — session likely expired');
        }
      } else {
        console.warn('[keepalive] ping returned HTTP ' + res.status + ' (non-critical)');
      }
    } catch (e) {
      console.warn('[keepalive] ping failed (non-critical):', e && e.name === 'AbortError' ? 'timeout' : (e && e.message));
    } finally {
      if (timer) clearTimeout(timer);
      _keepAliveBusy = false;
    }
  }

  _keepAliveTimer = setInterval(ping, FOUR_MINUTES);
  ping(); // ping immediately on login too
}

function stopKeepAlive() {
  if (_keepAliveTimer) {
    clearInterval(_keepAliveTimer);
    _keepAliveTimer = null;
  }
  _keepAliveBusy = false;
  _keepAliveWarned401 = false;
}

window.startKeepAlive = startKeepAlive;
window.stopKeepAlive  = stopKeepAlive;
