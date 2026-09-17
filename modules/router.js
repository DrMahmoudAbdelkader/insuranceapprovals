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
 * This file has NO dependency on the rest of the app. It just tracks
 * "which id is the current route" and calls whatever render function you
 * registered for that id. Load it in index.html BEFORE loader.js:
 *
 *   <script src="modules/router.js"></script>
 *   <script src="modules/loader.js"></script>
 *
 * Usage (see the loader.js patch notes for exact call sites):
 *
 *   // once, when you know how to render each id:
 *   window.AppRouter.register('patients', () => navigateTo('patients'));
 *   window.AppRouter.register('purchases', () => navigateTo('purchases'));
 *
 *   // when the user clicks a sidebar item:
 *   window.AppRouter.go('patients');
 *
 *   // once, after the sidebar/modules are ready, to support refresh /
 *   // deep links / opening a module directly in a new tab:
 *   window.AppRouter.restoreFromUrl('dashboard'); // 'dashboard' = fallback
 */
(function (global) {
    'use strict';

    const routes = {};      // id -> render function
    let currentId = null;
    let restored = false;   // guards against restoring twice
    let fallbackRouteId = null; // remembered from restoreFromUrl(), used by popstate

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
        const h = (global.location.hash || '').replace(/^#/, '').trim();
        return h || null;
    }

    // Renders `id` and updates the URL. Call this for every navigation —
    // sidebar clicks, programmatic redirects, everything — so the URL never
    // drifts out of sync with what's actually on screen.
    //   opts.replace = true  -> history.replaceState (no new back-stack entry)
    //   opts.silent  = true  -> render only, never touch the URL (rare)
    function go(id, opts) {
        opts = opts || {};
        const fn = routes[id];
        if (!fn) {
            console.warn('[AppRouter] no route registered for "' + id + '"');
            return false;
        }
        currentId = id;
        fn();
        if (!opts.silent) {
            const hash = '#' + id;
            if (opts.replace) {
                global.history.replaceState({ routeId: id }, '', hash);
            } else if (global.location.hash !== hash) {
                global.history.pushState({ routeId: id }, '', hash);
            }
        }
        return true;
    }

    // Call once, after your sidebar/modules are built and every id you
    // support has been register()ed. Reads whatever is currently in the
    // URL (typed by hand, a bookmark, or a fresh tab opened from a link)
    // and jumps straight there; falls back to `fallbackId` (e.g.
    // 'dashboard') if the hash is empty or unknown.
    function restoreFromUrl(fallbackId) {
        const wanted = currentRouteIdFromUrl();
        const id = (wanted && routes[wanted]) ? wanted : fallbackId;
        fallbackRouteId = fallbackId; // remember so popstate can use it too
        restored = true;
        go(id, { replace: true });
    }

    // Browser back/forward. This fires on the actual back/forward buttons
    // (and programmatic history.back()/forward()) — never on a normal click,
    // since normal clicks go through go() above.
    //
    // Landing on the entry BEFORE the very first pushState (typed URL with
    // no hash, or the pre-restoreFromUrl entry) means e.state is null AND
    // the hash is empty, so `id` used to come out null and this handler did
    // nothing — the URL changed but the screen didn't, which is exactly the
    // "back button doesn't really go back" bug. Fall back to the same id
    // restoreFromUrl() was given (e.g. 'dashboard') so there's always
    // something to render.
    global.addEventListener('popstate', function (e) {
        if (!restored) return; // ignore any stray event before init
        let id = (e.state && e.state.routeId) || currentRouteIdFromUrl();
        if (!id || !routes[id]) {
            id = fallbackRouteId;
        }
        if (id && routes[id]) {
            currentId = id;
            routes[id]();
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
