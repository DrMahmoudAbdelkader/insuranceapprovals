/**
 * smoke-test.js — run from the modules folder:  node smoke-test.js
 *
 * v2: every section runs independently and is reported on its own (the old file stopped at the first
 * failed assert and never set a non-zero exit code on an unexpected exception). Exit code is 1 if ANY
 * section fails. A section whose module file is not in the folder is reported as SKIPPED (loudly) instead
 * of crashing the run.
 *
 * Sections
 *   1. prescription normalization + two-period comparison API   (dept-normalization.js, prescribing-dashboard.js)
 *   2. router contract (refused / redirected / throwing routes keep URL and screen in sync)
 *   3. access-control grants (strict vs legacy, own-property lookups, no caching of "not logged in")
 *   4. permissions.js API surface + fail-closed behaviour
 *   5. every patched UI module loads headless and registers its public functions
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

/* ── minimal browser stubs ─────────────────────────────────────────────── */
const listeners = {};
let _hash = '';
const _store = {};
global.window = global;
global.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, remove() {}, click() {} }),
  head: { appendChild() {} },
  body: { appendChild() {} },
};
global.localStorage = { getItem: k => (k in _store ? _store[k] : null), setItem: (k, v) => { _store[k] = String(v); }, removeItem: k => { delete _store[k]; } };
global.location = { get hash() { return _hash; } };
global.history = {
  pushState(_s, _t, h) { _hash = h; },
  replaceState(_s, _t, h) { _hash = h; },
  back() {},
};
global.addEventListener = (n, f) => { listeners[n] = f; };
global.showToast = () => {};
global.confirm = () => true;

const here = p => path.join(__dirname, p);
const has = f => fs.existsSync(here(f));

const results = [];
async function section(name, requires, fn) {
  const missing = (requires || []).filter(f => !has(f));
  if (missing.length) {
    results.push({ name, status: 'SKIP', note: 'missing: ' + missing.join(', ') });
    return;
  }
  try {
    await fn();
    results.push({ name, status: 'PASS' });
  } catch (e) {
    results.push({ name, status: 'FAIL', note: e && e.message ? e.message : String(e) });
    process.exitCode = 1;
  }
}

(async () => {
  /* 1 ─ prescription normalization (original assertions, unchanged) */
  await section('prescription normalization + comparison API', ['dept-normalization.js', 'prescribing-dashboard.js'], () => {
    require(here('dept-normalization.js'));
    const norm = global.DeptNormalization;
    assert.ok(norm, 'DeptNormalization should be exposed');
    assert.equal(typeof norm.computePrescribingWorkingDays, 'function');
    assert.equal(norm.computePrescribingWorkingDays('outpatient', '2026-01-01', '2026-01-07'), 5,
      'Outpatient must exclude Friday 2 Jan and holiday 7 Jan');
    assert.equal(norm.computePrescribingWorkingDays('daycare', '2026-01-01', '2026-01-07'), 6,
      'Daycare must exclude only Friday 2 Jan');
    assert.equal(norm.prescribingRuleFor('outpatient-and daycare').label, 'Outpatient');
    assert.equal(norm.prescribingRuleFor('داي كير').label, 'Daycare');

    require(here('prescribing-dashboard.js'));
    assert.ok(global._pd, 'Prescribing dashboard public API should be exposed');
    ['toggleCompare', 'closeCompare', 'setCompareNormalization', 'runCompare', 'exportCompareExcel'].forEach(name => {
      assert.equal(typeof global._pd[name], 'function', `${name} should be a public dashboard action`);
    });
  });

  /* 2 ─ router contract */
  await section('router contract', ['router.js'], () => {
    require(here('router.js'));
    const R = global.AppRouter;
    R.register('dashboard', () => {});
    R.register('patients', () => {});
    R.register('claims', () => false);          // access refused
    R.register('refunds', () => 'patients');    // redirected elsewhere
    R.register('boom', () => { throw new Error('x'); });

    _hash = '#claims'; R.restoreFromUrl('dashboard');
    assert.equal(R.currentId, 'dashboard', 'refused hash on first load must land on the fallback');
    assert.equal(_hash, '#dashboard');
    R.go('patients');
    assert.equal(_hash, '#patients');
    R.go('claims');
    assert.equal(R.currentId, 'patients', 'refused navigation keeps the previous screen');
    assert.equal(_hash, '#patients', 'refused navigation must not leave the refused hash in the URL');
    R.go('refunds');
    assert.equal(_hash, '#patients', 'a redirect rewrites the URL to where the user really is');
    const origErr = console.error; console.error = () => {};
    R.go('boom');
    console.error = origErr;
    assert.equal(R.currentId, 'patients', 'a throwing render must not move currentId');
    _hash = '#constructor'; listeners.popstate({ state: null });
    assert.equal(R.currentId, 'dashboard', 'prototype names are not routes');
  });

  /* 3 ─ access-control */
  await section('access-control grants', ['access-control.js'], async () => {
    require(here('access-control.js'));
    const AC = global.AccessControl;
    AC.registerModules([
      { id: 'patients', title: 'p', icon: '', allowedRoles: ['staff'] },
      { id: 'claims', title: 'c', icon: '', allowedRoles: ['admin'] },
      { id: 'userManagement', title: 'u', icon: '', allowedRoles: ['admin', 'staff'] },
      { id: 'revenue', title: 'r', icon: '', allowedRoles: ['staff'] },
      { id: 'decreestatustracking', title: 'd', icon: '', allowedRoles: ['admin'] },
    ], []);

    AC._setProfileForTest({ role: 'staff', module_permissions: null, allowed_department_ids: [] });
    assert.ok(AC.canAccess('patients'), 'legacy role rule');
    assert.ok(!AC.canAccess('claims'));
    assert.ok(!AC.canAccess('userManagement'), 'owner-only for everyone else');

    AC._setProfileForTest({ role: 'staff', module_permissions: { claims: { on: true } } });
    assert.ok(!AC.canAccess('patients'), 'strict once migrated: unticked = blocked even if the role allowed it');
    assert.ok(AC.canAccess('claims'));
    assert.ok(!AC.canAccess('constructor') && !AC.canAccess('toString'), 'own-property lookups only');

    AC._setProfileForTest({ role: 'x', module_permissions: { decreestatustracking: { on: true, features: { compare: true, export: false } } } });
    assert.ok(AC.canUse('decreestatustracking', 'compare'));
    assert.ok(!AC.canUse('decreestatustracking', 'export'));
    assert.ok(!AC.canUse('decreestatustracking', 'constructor'));

    AC._setProfileForTest({ role: 'x', module_permissions: { revenue: { on: true, departments: ['3', '7'] } } });
    assert.deepEqual(AC.allowedDepartmentIds(), [3, 7]);

    assert.equal(await AC.ready(), null, 'not logged in yet');
    global.axios = { get: async () => ({ data: [{ role: 'staff', module_permissions: { patients: { on: true } } }] }) };
    _store.access_token = 'a.' + Buffer.from(JSON.stringify({ sub: 'u1' })).toString('base64') + '.c';
    const p = await AC.ready();
    assert.ok(p && p.role === 'staff', 'a "not logged in" result must not be cached');
    assert.ok(AC.canAccess('patients'));
    delete _store.access_token; delete global.axios;
  });

  /* 4 ─ permissions.js */
  await section('permissions API + fail-closed', ['permissions.js'], async () => {
    global.axios = { get: async () => { throw new Error('Network Error'); } };
    global.currentUser = { user: { id: 'u1' } };
    const origErr = console.error; console.error = () => {};
    require(here('permissions.js'));
    await new Promise(r => setTimeout(r, 20));
    console.error = origErr;
    ['hasPermission', 'hasAnyPermission', 'hasAllPermissions', 'getVisibleSections', 'logActivity', 'loadUserPermissions']
      .forEach(n => assert.equal(typeof global[n], 'function', n + ' should be exposed'));
    assert.equal(global.permissionsReady, false, 'a failed profile load must not report ready');
    assert.equal(global.hasPermission('view_dashboard'), false, 'no profile => no permissions');

    // inactive account => nothing
    global.axios = { get: async () => ({ data: [{ role: 'admin', is_active: false }] }) };
    assert.equal(await global.loadUserPermissions(), false);
    assert.equal(global.hasPermission('view_dashboard'), false, 'inactive admin gets nothing');

    // active staff
    global.axios = { get: async () => ({ data: [{ role: 'staff', is_active: true, allowed_department_ids: [] }] }) };
    assert.equal(await global.loadUserPermissions(), true);
    assert.equal(global.hasPermission('refund_purchase'), true);
    assert.equal(global.hasPermission('close_claim'), false);
    assert.ok(global.getVisibleSections().includes('refunds'));
    delete global.axios; delete global.currentUser;
  });

  /* 5 ─ patched UI modules load headless and expose their public API */
  const MODULES = {
    'hi-claims-reports.js':             ['generateClaimsReport', 'closeClaim'],
    'hi-dispensing-refunds.js':         ['searchPatientsForRefund', 'selectRefundPatient', 'searchPurchasesForRefund', 'openRefundModal', 'confirmRefund', 'closeRefundModal', 'toggleOtherReason'],
    'hi-approvals-dispensing-reports.js': ['setReportTab', 'generateReport', 'exportReportToExcel'],
    'hi-claims-archive.js':             ['loadArchiveClaims', 'exportArchiveClaimsToExcel', 'printArchiveClaims', 'showClaimDetails'],
    'hi-approvals-entry.js':            ['loadApprovals', 'showAddApprovalModal', 'addApproval'],
    'hi-claims.js':                     ['searchApprovalsForClaim', 'selectAllApprovals', 'deselectAllApprovals', 'toggleSelectAll', 'updateSelectedCount'],
    'hi-statistics.js':                 ['loadHiStats'],
    'archive-decrees.js': ['loadArchiveDecrees', 'exportArchiveDecreesToExcel', 'printArchiveDecrees', 'filterArchiveDecrees'],
    'patient-balances.js': ['refreshPatientBalances', 'onPatientBalancesDeptFilterChange', 'renderPatientBalancesTable', 'exportPatientBalancesToExcel'],
    'keepalive.js':       ['startKeepAlive', 'stopKeepAlive'],
  };
  for (const [file, fns] of Object.entries(MODULES)) {
    await section(`module ${file}`, [file], () => {
      require(here(file));
      fns.forEach(n => assert.equal(typeof global[n], 'function', `${file}: window.${n} should be registered`));
    });
  }

  /* 6 ─ health-insurance pure logic (descriptions matching, claim sorting / expired-by-default, statistics) */
  await section('hi logic: descriptions, claim sorting, statistics', ['hi-approvals-entry.js', 'hi-claims.js', 'hi-statistics.js'], () => {
    const D = global.HIApprovals.descriptions;
    assert.equal(D.similarity('علاج كيماوي - دورة أولى', 'علاج كيماوي دورة اولى'), 1, 'punctuation / hamza differences are not different descriptions');
    const items = [{ text: 'علاج كيماوي دورة اولى', key: D.norm('علاج كيماوي دورة اولى'), predefinedId: 1 }];
    assert.ok(D.findSimilar(items, 'علاج كيماوي - دورة أولى').exact, 'exact duplicate must be caught');
    assert.ok(D.findSimilar(items, 'علاج كيماوي دورة اولى لمرضى القولون').similar.length, 'near duplicate must be suggested');
    assert.equal(D.findSimilar(items, 'تحاليل دم شاملة').similar.length, 0);
    const C = global.HIClaims;
    const l = [{ id: 1, expiry_raw: '2026-03-01', total_value: 5 }, { id: 2, expiry_raw: '2026-01-15', total_value: 9 }, { id: 3, expiry_raw: '', total_value: 1 }];
    assert.deepEqual(C.sortApprovals(l, 'expiry_date', 'asc').map(a => a.id), [2, 1, 3]);
    assert.deepEqual(C.sortApprovals(l, 'total_value', 'desc').map(a => a.id), [2, 1, 3]);
    C.applyAsOf(l, '2026-02-01');
    assert.deepEqual(l.map(a => a.isExpired), [false, true, false], 'expired <=> expiry < as-of date');
    const S = global.HIStatistics.aggregate({ from: '2026-10-01', to: '2026-10-31', today: '2026-10-18', rules: { pct: 10, discounted: n => n !== 'أدوية' },
      purchases: [{ id: 1, approval_id: 10, quantity: 1, unit_price: 1000, service_date: '2026-10-05', claim_id: null, is_refunded: false, service_items_backup: { item_name: 'x', service_types: { type_name: 'أشعة' } } }],
      approvals: [{ id: 10, issue_date: '2026-09-01', expiry_date: '2026-10-10', patient_id: 1 }], patients: [{ id: 1, name: 'a', usufruct_law: 'معاشات' }], claims: [], claimPurchases: [], claimApprovals: [],
      backlogPurchases: [], backlogApprovals: [], snapshot: {} });
    assert.equal(S.totals.ready, 1000, 'unclaimed purchase of an expired approval is READY to claim');
    assert.equal(S.totals.net, 900);
  });

  /* ── report ── */
  const w = Math.max(...results.map(r => r.name.length));
  console.log('');
  results.forEach(r => console.log(`${r.status.padEnd(5)} ${r.name.padEnd(w)}${r.note ? '  — ' + r.note : ''}`));
  const failed = results.filter(r => r.status === 'FAIL').length;
  const skipped = results.filter(r => r.status === 'SKIP').length;
  console.log(`\n${results.length - failed - skipped} passed, ${failed} failed, ${skipped} skipped`);
  if (!failed && !skipped) console.log('Smoke test passed: prescription normalization, router, access control, permissions and all modules load.');
})();
