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
  const SUPABASE_URL = 'https://qayhkvtgkflxvlhstiuz.supabase.co';
  const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InFheWhrdnRna2ZseHZsaHN0aXV6Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTAxMDYzODQsImV4cCI6MjEwNTY4MjM4NH0.pGpJFXFmMCfKv1ROeEIHRvOiCt_PJau0m35YFQGd6DY';

  let _idleTimer = null;
  let _warnTimer = null;
  let _refreshInterval = null;
  let _isRefreshing = false;
  let _onExpired = null;
  let _started = false;

  const IDLE_WARN_MS = 25 * 60 * 1000;        // warn at 25 min idle
  const IDLE_LOGOUT_MS = 55 * 60 * 1000;      // hand off to onExpired at 55 min idle
  const REFRESH_INTERVAL_MS = 4 * 60 * 1000;  // proactively refresh every 4 min
  const ACTIVITY_EVENTS = ['mousemove', 'mousedown', 'keydown', 'touchstart', 'scroll', 'click'];

  function _http() {
    // The rest of the app loads axios globally (see index.html) — reuse it
    // instead of pulling in a second HTTP mechanism.
    if (typeof window !== 'undefined' && window.axios) return window.axios;
    return null;
  }

  /**
   * Exchanges the stored refresh_token for a new access_token.
   * Returns true on success (localStorage already updated), false on
   * failure (localStorage left untouched — caller decides what to do,
   * exactly like the `if (!refreshed) throw err;` in index.html today).
   */
  async function refreshAccessToken() {
    const refreshToken = localStorage.getItem('refresh_token');
    if (!refreshToken) return false;

    const axiosLib = _http();
    if (!axiosLib) {
      console.warn('[SessionManager] axios not available — cannot refresh token');
      return false;
    }

    if (_isRefreshing) {
      // Avoid firing two refresh calls in parallel (e.g. the proactive
      // interval and a 401 retry landing at the same time) — wait briefly
      // and re-check localStorage instead of racing Supabase.
      await new Promise(res => setTimeout(res, 300));
      return !!localStorage.getItem('access_token');
    }

    _isRefreshing = true;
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
      _isRefreshing = false;
    }
  }

  /**
   * Call once after login / session restore succeeds. onExpiredCallback is
   * index.html's handleSessionExpired — this file only ever calls it after
   * IDLE_LOGOUT_MS of true inactivity; it never clears storage or reloads
   * on its own.
   */
  function start(onExpiredCallback) {
    _onExpired = typeof onExpiredCallback === 'function' ? onExpiredCallback : null;
    if (_started) { // re-start (e.g. after re-login) instead of stacking timers/listeners
      stop();
    }
    _started = true;
    _startActivityMonitor();
    _startTokenRefresh();
  }

  function stop() {
    _stopActivityMonitor();
    _stopTokenRefresh();
    _hideSessionWarning();
    _started = false;
  }

  function _startActivityMonitor() {
    _resetIdleTimers();
    ACTIVITY_EVENTS.forEach(evt => {
      document.addEventListener(evt, _onUserActivity, { passive: true });
    });
  }

  function _stopActivityMonitor() {
    ACTIVITY_EVENTS.forEach(evt => {
      document.removeEventListener(evt, _onUserActivity);
    });
    if (_idleTimer) clearTimeout(_idleTimer);
    if (_warnTimer) clearTimeout(_warnTimer);
  }

  function _onUserActivity() {
    _resetIdleTimers();
    _hideSessionWarning();
  }

  function _resetIdleTimers() {
    if (_idleTimer) clearTimeout(_idleTimer);
    if (_warnTimer) clearTimeout(_warnTimer);

    _warnTimer = setTimeout(_showSessionWarning, IDLE_WARN_MS);
    _idleTimer = setTimeout(() => {
      stop();
      if (_onExpired) _onExpired();
    }, IDLE_LOGOUT_MS);
  }

  function _startTokenRefresh() {
    _stopTokenRefresh();
    _refreshInterval = setInterval(() => { refreshAccessToken(); }, REFRESH_INTERVAL_MS);
  }

  function _stopTokenRefresh() {
    if (_refreshInterval) {
      clearInterval(_refreshInterval);
      _refreshInterval = null;
    }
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
      if (status === 401 || status === 403) {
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
      overlay.querySelector('div > div:nth-child(2)').textContent =
        'جاري الاتصال... (الاتصال الأول يستغرق أطول وقتاً)';
    }, 3000);

    return () => {
      clearTimeout(timeout);
      overlay.style.display = 'none';
    };
  }

  return { start, stop, refreshAccessToken, safeQuery, showConnectingOverlay };
})();

if (typeof window !== 'undefined') {
  window.SessionManager = SessionManager;
}
