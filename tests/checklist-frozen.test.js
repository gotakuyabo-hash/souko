const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('vm');
const path = require('node:path');

function loadFrozenCount() {
  const source = fs.readFileSync(path.join(__dirname, '../public/checklist.html'), 'utf8');
  const extract = re => {
    const match = source.match(re);
    assert.ok(match);
    return match[0];
  };
  const keyFn = extract(/function frozenOrderKey\(raw\) \{[\s\S]*?\n\}/);
  const dayFn = extract(/function frozenDay\(\) \{[\s\S]*?\n\}/);
  const countFn = extract(/function frozenCount\(\) \{[\s\S]*?\n\}/);
  const context = vm.createContext({ window: {} });
  vm.runInContext(
    `${dayFn}\n${keyFn}\n${countFn}\nwindow.frozenOrderKey=frozenOrderKey;\nwindow.frozenCount=frozenCount`,
    context
  );
  return context;
}

test('frozen count excludes canceled order numbers after normalization', () => {
  const context = loadFrozenCount();
  vm.runInContext(`
    const FROZEN = {
      days: {'2026-12-07': { orders: ['No:ABC-123', 'DEF 456', 'GHI789'] }},
      shipCancelKeys: new Set(['ABC123']),
      shipmentCancelKeys: new Set(['GHI789'])
    };
    const CL = { date: '2026-12-07' };
  `, context);
  assert.equal(vm.runInContext('frozenCount()', context), 1);
});
