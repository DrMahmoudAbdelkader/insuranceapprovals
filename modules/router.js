/**
 * router.js — turns the current module into part of the URL (#id), so the
 * browser's own back/forward buttons, refresh, bookmarking, and
 * right-click/ctrl-click "open in new tab" all work the way they do on any
 * normal website.
 *
 * Uses hash routing (#patients, #purchases, ...) on purpose, NOT
 * history.pushState with real paths — the hash is never sent to the server,
 * so there is zero risk of a 404 on refresh or on "open in new tab",
 * regardless of how index.html is hosted.
 *
 * No dependency on the rest of the app. Load it in index.html BEFORE loader.js.
 *
 *   window.AppRouter.register('patients', () => navigateTo('patients'));
 *   window.AppRouter.go('patients');
 *   window.AppRouter.restoreFromUrl('dashboard');   // 'dashboard' = fallback
 *
 * v2 — render-function contract (this is what keeps URL and screen in sync when access is refused):
 *   a render function MAY return
 *     false      -> "nothing was rendered" (e.g. access denied). The URL is NOT committed; it is put back to the
 *                   last good route (or the fallback route when there is none).
 *     'otherId'  -> "I rendered a different module instead" (e.g. the access-control fallback). The URL is replaced
 *                   with #otherId so a refresh/bookmark lands where the user actually is.
 *     anything else (undefined/true) -> rendered as asked (previous behaviour, fully backward compatible).
 *   A render function that THROWS no longer leaves currentId / the URL pointing at a screen that never appeared.
 *   Also: '#patients?x=1' and '#patients/anything' resolve to 'patients'; percent-encoded hashes are decoded.
 */
(function (global) {
    'use strict';

    const routes = Object.create(null);   // id -> render function (no prototype: '#constructor' is not a route)
    let currentId = null;       // id actually on screen
    let restored = false;       // guards against restoring twice
    let fallbackRouteId = null; // remembered from restoreFromUrl(), used by popstate / refused routes
    let rendering = false;      // re-entrancy guard (a render fn that itself calls go())

    function register(id, renderFn) {
        if (typeof renderFn !== 'function') {
            console.warn('[AppRouter] register() needs a function for id:', id);
            return;
        }
        routes[id] = renderFn;
    }

    function unregisterAll() {
        Object.keys(routes).forEach(k => delete routes[k]);
    }

    function currentRouteIdFromUrl() {
        let h = (global.location.hash || '').replace(/^#\/?/, '').trim();
        try { h = decodeURIComponent(h); } catch (_) { /* malformed % sequence: use as typed */ }
        h = h.split(/[?\/]/)[0].trim();
        return h || null;
    }

    function setHash(id, replace) {
        const hash = '#' + id;
        if (replace) {
            global.history.replaceState({ routeId: id }, '', hash);
        } else if (global.location.hash !== hash) {
            global.history.pushState({ routeId: id }, '', hash);
        }
    }

    // Runs the render fn for `id` and reports what really ended up on screen.
    // Returns the id shown, or null when nothing was rendered.
    function render(id) {
        const fn = routes[id];
        if (!fn) return null;
        let result;
        try {
            result = fn();
        } catch (e) {
            console.error('[AppRouter] render failed for "' + id + '":', e);
            return null;
        }
        if (result === false) return null;
        if (typeof result === 'string' && result !== id && routes[result]) return result;
        return id;
    }

    // Renders `id` and updates the URL. Call this for every navigation so the URL never drifts out of sync.
    //   opts.replace = true  -> history.replaceState (no new back-stack entry)
    //   opts.silent  = true  -> render only, never touch the URL (rare)
    function go(id, opts) {
        opts = opts || {};
        if (!routes[id]) {
            console.warn('[AppRouter] no route registered for "' + id + '"');
            return false;
        }
        if (rendering) {                 // a render fn called go() itself: let the outer call finish first
            console.warn('[AppRouter] go("' + id + '") ignored: already rendering');
            return false;
        }

        rendering = true;
        let shown;
        try { shown = render(id); } finally { rendering = false; }

        if (shown === null) {
            // refused / failed: keep the URL honest about what is on screen
            if (!opts.silent) {
                const back = currentId || fallbackRouteId;
                if (back && back !== id && routes[back] && !currentId) {
                    // nothing on screen yet (e.g. first load on a refused hash): show the fallback
                    rendering = true;
                    let fb;
                    try { fb = render(back); } finally { rendering = false; }
                    if (fb) { currentId = fb; setHash(fb, true); }
                } else if (currentId) {
                    setHash(currentId, true);   // put the previous hash back, no new history entry
                }
            }
            return false;
        }

        currentId = shown;
        if (!opts.silent) setHash(shown, opts.replace || shown !== id);   // a redirect never adds a history entry
        return true;
    }

    // Call once, after your sidebar/modules are built and every id you support has been register()ed.
    // Reads whatever is currently in the URL (typed by hand, a bookmark, a fresh tab) and jumps straight there;
    // falls back to `fallbackId` if the hash is empty, unknown or refused.
    function restoreFromUrl(fallbackId) {
        const wanted = currentRouteIdFromUrl();
        const id = (wanted && routes[wanted]) ? wanted : fallbackId;
        fallbackRouteId = fallbackId; // remember so popstate can use it too
        restored = true;
        if (!id || !routes[id]) {
            console.warn('[AppRouter] restoreFromUrl: no route for "' + id + '"');
            return;
        }
        if (!go(id, { replace: true }) && id !== fallbackId && routes[fallbackId]) {
            go(fallbackId, { replace: true });   // the typed/bookmarked hash was refused -> land on the fallback
        }
    }

    // Browser back/forward (also fires when the hash is edited by hand). Never fires for normal clicks (those use go()).
    // If the entry we land on is unknown or refused, fall back to the same id restoreFromUrl() was given.
    global.addEventListener('popstate', function (e) {
        if (!restored) return; // ignore any stray event before init
        let id = (e.state && e.state.routeId) || currentRouteIdFromUrl();
        if (!id || !routes[id]) id = fallbackRouteId;
        if (!id || !routes[id]) return;

        if (rendering) return;
        rendering = true;
        let shown;
        try { shown = render(id); } finally { rendering = false; }

        if (shown === null && fallbackRouteId && id !== fallbackRouteId && routes[fallbackRouteId]) {
            rendering = true;
            try { shown = render(fallbackRouteId); } finally { rendering = false; }
        }
        if (shown) {
            currentId = shown;
            if (shown !== id) setHash(shown, true);   // history entry itself is replaced, not added
        } else if (currentId) {
            setHash(currentId, true);
        }
    });

    global.AppRouter = {
        register,
        unregisterAll,
        go,
        restoreFromUrl,
        back: function () { global.history.back(); },
        get currentId() { return currentId; },
    };
})(window);
