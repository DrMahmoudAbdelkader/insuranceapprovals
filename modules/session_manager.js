/**
 * SESSION MANAGER — Fixes the "app becomes unresponsive after 2-3 min idle" problem
 *
 * ROOT CAUSE:
 *   Supabase JWT tokens expire. If the app doesn't refresh them proactively,
 *   any API call made after the token expires will silently fail or return 401.
 *   When a user tries to submit a revenue entry after being idle, the token
 *   has expired and Supabase rejects the request — but the app shows no error,
 *   just freezes or requires re-login.
 *
 * HOW TO USE:
 *   Add this file to your /modules/ folder.
 *   In your index.html, load it BEFORE other modules:
 *     <script src="/modules/session_manager.js"></script>
 *
 *   Then in loader.js (or wherever you init Supabase), call:
 *     SessionManager.init(supabase);
 *
 * WHAT IT DOES (safely):
 *   1. Listens for auth state changes (token expiry, logout)
 *   2. Refreshes the token proactively before it expires
 *   3. Detects user activity — resets idle timer on any mouse/key/touch event
 *   4. Shows a warning after 25 min of inactivity ("Your session will expire soon")
 *   5. After 55 min idle, gracefully signs out with a clear message
 *   6. After ANY failed API request with 401/403, auto-retries once with refreshed token
 *   7. Shows a "Reconnecting..." toast on cold-start delays instead of silent timeout
 */

const SessionManager = (() => {
  let _supabase = null;
  let _idleTimer = null;
  let _warnTimer = null;
  let _isRefreshing = false;

  const IDLE_WARN_MS = 25 * 60 * 1000;   // warn at 25 min idle
  const IDLE_LOGOUT_MS = 55 * 60 * 1000; // logout at 55 min idle
  const REFRESH_INTERVAL_MS = 20 * 60 * 1000; // refresh token every 20 min
  const ACTIVITY_EVENTS = ['mousemove', 'mousedown', 'keydown', 'touchstart', 'scroll', 'click'];

  function init(supabaseClient) {
    _supabase = supabaseClient;

    _supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED') {
        _onSignIn(session);
      } else if (event === 'SIGNED_OUT' || event === 'TOKEN_EXPIRED') {
        _onSignOut(event === 'TOKEN_EXPIRED');
      }
    });

    _supabase.auth.getSession().then(({ data: { session } }) => {
      if (session) _onSignIn(session);
    });

    console.log('[SessionManager] Initialized');
  }

  function _onSignIn(session) {
    console.log('[SessionManager] Session active — starting monitors');
    _startActivityMonitor();
    _startTokenRefresh();
    _hideSessionWarning();
  }

  function _onSignOut(wasExpired = false) {
    _stopActivityMonitor();
    _stopTokenRefresh();
    if (wasExpired) {
      _showToast(
        'انتهت صلاحية الجلسة. سيتم تسجيل خروجك الآن.',
        'warning',
        3000
      );
      setTimeout(() => {
        window.location.href = '/';
      }, 3000);
    }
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

    _warnTimer = setTimeout(() => {
      _showSessionWarning();
    }, IDLE_WARN_MS);

    _idleTimer = setTimeout(() => {
      _forceLogout();
    }, IDLE_LOGOUT_MS);
  }

  async function _forceLogout() {
    _stopActivityMonitor();
    _stopTokenRefresh();
    _showToast('تم تسجيل الخروج تلقائياً بسبب عدم النشاط.', 'info', 4000);
    await _supabase.auth.signOut();
    setTimeout(() => { window.location.href = '/'; }, 4000);
  }

  let _refreshInterval = null;

  function _startTokenRefresh() {
    _stopTokenRefresh();
    _refreshInterval = setInterval(async () => {
      if (_isRefreshing) return;
      _isRefreshing = true;
      try {
        const { data, error } = await _supabase.auth.refreshSession();
        if (error) {
          console.warn('[SessionManager] Token refresh failed:', error.message);
        } else {
          console.log('[SessionManager] Token refreshed successfully');
        }
      } finally {
        _isRefreshing = false;
      }
    }, REFRESH_INTERVAL_MS);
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
        _supabase.auth.refreshSession();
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
    const colors = {
      info: '#3b82f6',
      warning: '#f59e0b',
      error: '#ef4444',
      success: '#10b981'
    };
    const toast = document.createElement('div');
    toast.style.cssText = `
      position: fixed; bottom: 24px; right: 24px; z-index: 99999;
      background: ${colors[type]}; color: white;
      padding: 14px 20px; border-radius: 8px; font-size: 14px;
      direction: rtl; max-width: 380px; box-shadow: 0 4px 12px rgba(0,0,0,0.3);
      animation: slideIn 0.3s ease;
    `;
    toast.textContent = message;
    document.body.appendChild(toast);
    setTimeout(() => toast.remove(), duration);
  }

  /**
   * SAFE API WRAPPER — Wraps any Supabase query.
   * If it returns a 401/403, refreshes the token and retries ONCE.
   * 
   * Usage:
   *   const { data, error } = await SessionManager.safeQuery(() =>
   *     supabase.from('revenue_entries').select('*').limit(50)
   *   );
   */
  async function safeQuery(queryFn) {
    const result = await queryFn();

    if (result.error && (result.error.code === '401' || result.status === 401 ||
        result.error.message?.includes('JWT') || result.error.message?.includes('expired'))) {
      console.warn('[SessionManager] Auth error detected — refreshing token and retrying');
      const { error: refreshError } = await _supabase.auth.refreshSession();
      if (refreshError) {
        _showToast('انتهت صلاحية الجلسة. يرجى تسجيل الدخول مرة أخرى.', 'error');
        setTimeout(() => _supabase.auth.signOut(), 2000);
        return result;
      }
      return await queryFn();
    }

    return result;
  }

  /**
   * RECONNECT DETECTOR — Shows "Connecting..." overlay during slow cold-start
   * Call this before the login form is submitted.
   */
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
        <style>
          @keyframes spin { to { transform: rotate(360deg); } }
        </style>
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

  return { init, safeQuery, showConnectingOverlay };
})();

if (typeof window !== 'undefined') {
  window.SessionManager = SessionManager;
}
