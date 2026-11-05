/* =====================================================================================================
   modules/activity-tracker.js  -  DISABLED (no-op stub)
   Keeps the same public API so index.html / loader.js keep working, but does NOTHING:
   no fetch/XHR wrapping, no click/key listeners, no timers, no requests to user_activity_log.
   To enable tracking again, restore the previous version of this file (and drop the DB trigger
   000_activity_disabled in 01_fix.sql section 1).
   ===================================================================================================== */
(function (global) {
  'use strict';
  var noop = function () {};
  var resolved = function () { return Promise.resolve(true); };
  global.ActivityTracker = {
    __ready: true, __disabled: true,
    init: noop, moduleOpen: noop, denied: noop,
    login: noop, sessionRestore: noop,
    logoutNow: resolved, flush: resolved,
    deviceId: function () { return null; }
  };
})(typeof window !== 'undefined' ? window : globalThis);
