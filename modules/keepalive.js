let _keepAliveTimer = null;

function startKeepAlive() {
  stopKeepAlive();
  const FOUR_MINUTES = 4 * 60 * 1000;
  const SUPABASE_URL = 'https://rwvxhoubyztyeeyhamrn.supabase.co';

  async function ping() {
    try {
      const token = localStorage.getItem('access_token');
      if (!token) return;

      await fetch(`${SUPABASE_URL}/rest/v1/system_settings?select=id&limit=1`, {
        headers: {
          'apikey': 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InJ3dnhob3VieXp0eWVleWhhbXJuIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTE4MTQwNjgsImV4cCI6MjEwNzM5MDA2OH0.V7VpbN42bmYAsvJXwpVWCZO-xAl2vH2RheR3JFQ3zT0',
          'Authorization': `Bearer ${token}`
        }
      });
      console.log('[keepalive] DB ping OK');
    } catch(e) {
      console.warn('[keepalive] ping failed (non-critical):', e.message);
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
}

window.startKeepAlive = startKeepAlive;
window.stopKeepAlive  = stopKeepAlive;