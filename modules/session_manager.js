/**
 * SESSION MANAGER — Fixes "session doesn't survive refresh / new tab"
 *
 * IMPORTANT: this app does NOT use the supabase-js SDK. index.html talks to
 * Supabase directly with axios (POST /auth/v1/token, GET/POST /rest/v1/...)
 * and keeps access_token / refresh_token in localStorage by hand — see
 * login() and attemptSessionRestore() in index.html. So this file must not
 * assume a `supabase` client object with `.auth.*` methods; there isn't one.
 *
 * WHAT INDEX.HTML ACTUALLY CALLS (this is the contract this file must meet):
 *   window.SessionManager.start(handleSessionExpired)   // in _bootAppShell()
 *   window.SessionManager.refreshAccessToken()          // in attemptSessionRestore()
 *
 * ROOT CAUSE of the "always back at login on refresh / new tab" bug:
 *   login() stores refresh_token in localStorage but nothing, anywhere in
 *   the app, ever POSTs it to Supabase's grant_type=refresh_token endpoint.
 *   So once the short-lived access_token expires, every subsequent request
 *   (including the profile fetch in attemptSessionRestore()) gets a 401.
 *   The previous version of this file only exposed init/safeQuery/
 *   showConnectingOverlay — no start(), no refreshAccessToken() — so both
 *   `typeof window.SessionManager.start === 'function'` and the
 *   refreshAccessToken check in index.html were silently false, the token
 *   was never refreshed, and attemptSessionRestore() fell into its catch
 *   block and wiped localStorage, dumping the user back on the login form.
 *
 * WHAT THIS FILE DOES NOW:
 *   1. refreshAccessToken() — exchanges the stored refresh_token for a new
 *      access_token via POST {SUPABASE_URL}/auth/v1/token?grant_type=refresh_token,
 *      and writes the new tokens back to localStorage. Returns true/false;
 *      never clears localStorage itself (index.html decides what to do on
 *      failure, same as today).
 *   2. start(onExpiredCallback) — called once after a successful login or
 *      session restore:
 *        - proactively refreshes the access token on an interval (well
 *          inside typical JWT lifetimes) so it never gets a chance to expire
 *          under an active user
 *        - tracks activity (mouse/key/touch/scroll/click)
 *        - shows a warning banner after 25 min fully idle
 *        - after 55 min fully idle, stops the timers and calls
 *          onExpiredCallback() — index.html's handleSessionExpired() owns
 *          clearing localStorage and reloading, this file never does that
 *          itself, so there's exactly one place that forces the login
 *          screen back up
 *   3. safeQuery(axiosCallFn) — optional helper: wraps any axios call and,
 *      on 401/403, refreshes the token and retries once.
 *   4. showConnectingOverlay() — unchanged, cosmetic helper.
 */

const SessionManager = (() => {
  // Same public anon key already hardcoded in keepalive.js — safe to
  // duplicate, it's the anon key, not a secret.
  const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
  const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im1hZm9ub2l0cXd3enRvdGdpZ2pnIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTU1OTYxNDQsImV4cCI6MjExMTE3MjE0NH0.dJlfIPu1FF0-U5nfd4fhxdFzUrKK4wknmujDpDVf0qg';

  let _idleTimer = null;
  let _warnTimer = null;
  let _refreshInterval = null;
  let _refreshPromise = null;     // single-flight: concurrent callers share ONE request
  let _onExpired = null;
  let _started = false;
  let _lastStamp = 0;

  const IDLE_WARN_MS = 25 * 60 * 1000;        // warn at 25 min idle
  const IDLE_LOGOUT_MS = 55 * 60 * 1000;      // hand off to onExpired at 55 min idle
  const REFRESH_CHECK_MS = 60 * 1000;         // check token expiry every minute
  const REFRESH_BEFORE_MS = 5 * 60 * 1000;    // refresh when < 5 min of life left
  const STAMP_THROTTLE_MS = 5000;
  const ACTIVITY_EVENTS = ['mousemove', 'mousedown', 'keydown', 'touchstart', 'scroll', 'click'];

  function _http() {
    if (typeof window !== 'undefined' && window.axios) return window.axios;
    return null;
  }

  // ms-epoch expiry of the stored access token (0 if unreadable)
  function _tokenExpiryMs() {
    try {
      const t = localStorage.getItem('access_token');
      if (!t) return 0;
      const p = JSON.parse(atob(t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
      return p.exp ? p.exp * 1000 : 0;
    } catch (_) { return 0; }
  }

  // Shared "last activity" timestamp. index.html's F5-restore and other tabs read it;
  // previously nothing ever wrote it, so an actively-working user was logged out on refresh.
  function _stampActivity(force) {
    const now = Date.now();
    if (!force && now - _lastStamp < STAMP_THROTTLE_MS) return;
    _lastStamp = now;
    try { localStorage.setItem('last_activity', String(now)); } catch (_) {}
  }

  function _lastActivity() {
    let v = 0;
    try { v = parseInt(localStorage.getItem('last_activity') || '0', 10) || 0; } catch (_) {}
    return Math.max(v, _lastStamp);
  }

  /**
   * Exchanges the stored refresh_token for a new access_token.
   * Single-flight: Supabase rotates refresh tokens, so two parallel refreshes
   * would make the second one fail and could log the user out.
   * Returns true/false; never clears localStorage itself.
   */
  function refreshAccessToken() {
    if (_refreshPromise) return _refreshPromise;
    const refreshToken = localStorage.getItem('refresh_token');
    if (!refreshToken) return Promise.resolve(false);

    const axiosLib = _http();
    if (!axiosLib) {
      console.warn('[SessionManager] axios not available — cannot refresh token');
      return Promise.resolve(false);
    }

    _refreshPromise = (async () => {
      try {
        const resp = await axiosLib.post(
          `${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`,
          { refresh_token: refreshToken },
          { headers: { apikey: SUPABASE_ANON_KEY, 'Content-Type': 'application/json' } }
        );
        if (!resp.data || !resp.data.access_token) return false;
        localStorage.setItem('access_token', resp.data.access_token);
        localStorage.setItem('refresh_token', resp.data.refresh_token || refreshToken);
        console.log('[SessionManager] access token refreshed');
        return true;
      } catch (e) {
        console.warn('[SessionManager] token refresh failed:', e.message);
        return false;
      } finally {
        _refreshPromise = null;
      }
    })();
    return _refreshPromise;
  }

  async function _refreshIfNeeded() {
    const exp = _tokenExpiryMs();
    if (!exp || exp - Date.now() < REFRESH_BEFORE_MS) await refreshAccessToken();
  }

  function start(onExpiredCallback) {
    _onExpired = typeof onExpiredCallback === 'function' ? onExpiredCallback : null;
    if (_started) stop();
    _started = true;
    _stampActivity(true);
    _startActivityMonitor();
    _startTokenRefresh();
    document.addEventListener('visibilitychange', _onVisible);
  }

  function stop() {
    _stopActivityMonitor();
    _stopTokenRefresh();
    _hideSessionWarning();
    document.removeEventListener('visibilitychange', _onVisible);
    _started = false;
  }

  // Timers are throttled/frozen in background tabs; on return, re-evaluate from the
  // shared timestamp and make sure the token is still fresh.
  function _onVisible() {
    if (document.visibilityState !== 'visible' || !_started) return;
    if (Date.now() - _lastActivity() >= IDLE_LOGOUT_MS) { _onIdleDue(); return; }
    _refreshIfNeeded();
    _resetIdleTimers();
  }

  function _startActivityMonitor() {
    _resetIdleTimers();
    ACTIVITY_EVENTS.forEach(evt => document.addEventListener(evt, _onUserActivity, { passive: true }));
  }

  function _stopActivityMonitor() {
    ACTIVITY_EVENTS.forEach(evt => document.removeEventListener(evt, _onUserActivity));
    if (_idleTimer) clearTimeout(_idleTimer);
    if (_warnTimer) clearTimeout(_warnTimer);
  }

  function _onUserActivity() {
    _stampActivity(false);
    _resetIdleTimers();
    _hideSessionWarning();
  }

  function _resetIdleTimers() {
    if (_idleTimer) clearTimeout(_idleTimer);
    if (_warnTimer) clearTimeout(_warnTimer);
    const idle = Math.max(0, Date.now() - _lastActivity());
    _warnTimer = setTimeout(_onWarnDue, Math.max(1000, IDLE_WARN_MS - idle));
    _idleTimer = setTimeout(_onIdleDue, Math.max(1000, IDLE_LOGOUT_MS - idle));
  }

  // Another tab may have been active: trust the shared timestamp, not our own timer.
  function _onWarnDue() {
    const idle = Date.now() - _lastActivity();
    if (idle >= IDLE_WARN_MS) _showSessionWarning();
    else _warnTimer = setTimeout(_onWarnDue, Math.max(1000, IDLE_WARN_MS - idle));
  }

  function _onIdleDue() {
    const idle = Date.now() - _lastActivity();
    if (idle < IDLE_LOGOUT_MS) {
      _idleTimer = setTimeout(_onIdleDue, Math.max(1000, IDLE_LOGOUT_MS - idle));
      return;
    }
    stop();
    if (_onExpired) _onExpired();
  }

  function _startTokenRefresh() {
    _stopTokenRefresh();
    _refreshInterval = setInterval(_refreshIfNeeded, REFRESH_CHECK_MS);
    _refreshIfNeeded();
  }

  function _stopTokenRefresh() {
    if (_refreshInterval) { clearInterval(_refreshInterval); _refreshInterval = null; }
  }

  function _showSessionWarning() {
    let banner = document.getElementById('__session-warning');
    if (!banner) {
      banner = document.createElement('div');
      banner.id = '__session-warning';
      banner.style.cssText = `
        position: fixed; top: 0; left: 0; right: 0; z-index: 99999;
        background: #f59e0b; color: #1c1917; text-align: center;
        padding: 12px 16px; font-size: 14px; font-weight: 600;
        direction: rtl; cursor: pointer;
      `;
      banner.innerHTML = `
        ⚠️ جلستك على وشك الانتهاء بسبب عدم النشاط.
        <strong>انقر هنا أو تحرك لتجديدها.</strong>
      `;
      banner.addEventListener('click', () => {
        _hideSessionWarning();
        _stampActivity(true);
        _resetIdleTimers();
        refreshAccessToken();
      });
      document.body.prepend(banner);
    }
    banner.style.display = 'block';
  }

  function _hideSessionWarning() {
    const banner = document.getElementById('__session-warning');
    if (banner) banner.style.display = 'none';
  }

  function _showToast(message, type = 'info', duration = 3000) {
    const colors = { info: '#3b82f6', warning: '#f59e0b', error: '#ef4444', success: '#10b981' };
    const toast = document.createElement('div');
    toast.style.cssText = `
      position: fixed; bottom: 24px; right: 24px; z-index: 99999;
      background: ${colors[type]}; color: white;
      padding: 14px 20px; border-radius: 8px; font-size: 14px;
      direction: rtl; max-width: 380px; box-shadow: 0 4px 12px rgba(0,0,0,0.3);
    `;
    toast.textContent = message;
    document.body.appendChild(toast);
    setTimeout(() => toast.remove(), duration);
  }

  /**
   * Optional helper for modules that want auto-retry-on-401 around a raw
   * axios call, e.g.:
   *   const data = await SessionManager.safeQuery(() =>
   *     axios.get(url, { headers: getHeaders() })
   *   );
   */
  async function safeQuery(axiosCallFn) {
    try {
      return await axiosCallFn();
    } catch (err) {
      const status = err.response && err.response.status;
      if (status === 401) {   // 403 is a permission problem, a refresh cannot fix it
        console.warn('[SessionManager] auth error — refreshing token and retrying');
        const ok = await refreshAccessToken();
        if (!ok) {
          _showToast('انتهت صلاحية الجلسة. يرجى تسجيل الدخول مرة أخرى.', 'error');
          throw err;
        }
        return await axiosCallFn();
      }
      throw err;
    }
  }

  function showConnectingOverlay() {
    let overlay = document.getElementById('__connecting-overlay');
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = '__connecting-overlay';
      overlay.style.cssText = `
        position: fixed; inset: 0; z-index: 99998;
        background: rgba(15, 23, 42, 0.85);
        display: flex; flex-direction: column;
        align-items: center; justify-content: center;
        color: white; font-size: 16px; direction: rtl;
      `;
      overlay.innerHTML = `
        <div style="text-align:center;">
          <div style="width:48px;height:48px;border:4px solid rgba(255,255,255,0.3);
               border-top-color:white;border-radius:50%;animation:spin 1s linear infinite;
               margin:0 auto 16px;"></div>
          <div style="font-size:18px;font-weight:600;margin-bottom:8px;">جاري الاتصال...</div>
          <div style="font-size:14px;color:rgba(255,255,255,0.7);">
            قد يستغرق الاتصال الأول بضع ثوانٍ. يرجى الانتظار.
          </div>
        </div>
        <style>@keyframes spin { to { transform: rotate(360deg); } }</style>
      `;
      document.body.appendChild(overlay);
    }
    overlay.style.display = 'flex';

    const timeout = setTimeout(() => {
      const sub = overlay.querySelector('div > div:nth-child(3)') || overlay.querySelector('div > div:nth-child(2)');
      if (sub) sub.textContent = 'جاري الاتصال... (الاتصال الأول يستغرق أطول وقتاً)';
    }, 3000);

    return () => {
      clearTimeout(timeout);
      overlay.style.display = 'none';
    };
  }

  return { start, stop, refreshAccessToken, safeQuery, showConnectingOverlay, _tokenExpiryMs };
})();

if (typeof window !== 'undefined') {
  window.SessionManager = SessionManager;
}