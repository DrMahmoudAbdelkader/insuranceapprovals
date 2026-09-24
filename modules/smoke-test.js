const assert = require('node:assert/strict');

global.window = global;
global.document = {
  getElementById: () => null,
  createElement: () => ({ style: {}, appendChild() {}, remove() {}, click() {} }),
  head: { appendChild() {} },
  body: { appendChild() {} },
};

global.localStorage = { getItem: () => null, setItem: () => {} };
require('./dept-normalization.js');

const norm = global.DeptNormalization;
assert.ok(norm, 'DeptNormalization should be exposed');
assert.equal(typeof norm.computePrescribingWorkingDays, 'function');
assert.equal(norm.computePrescribingWorkingDays('outpatient', '2026-01-01', '2026-01-07'), 5,
  'Outpatient must exclude Friday 2 Jan and holiday 7 Jan');
assert.equal(norm.computePrescribingWorkingDays('daycare', '2026-01-01', '2026-01-07'), 6,
  'Daycare must exclude only Friday 2 Jan');
assert.equal(norm.prescribingRuleFor('outpatient-and daycare').label, 'Outpatient');
assert.equal(norm.prescribingRuleFor('داي كير').label, 'Daycare');

require('./prescribing-dashboard.js');
assert.ok(global._pd, 'Prescribing dashboard public API should be exposed');
['toggleCompare', 'closeCompare', 'setCompareNormalization', 'runCompare', 'exportCompareExcel'].forEach(name => {
  assert.equal(typeof global._pd[name], 'function', `${name} should be a public dashboard action`);
});

console.log('Smoke test passed: prescription normalization and two-period comparison API are available.');
