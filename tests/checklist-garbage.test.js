const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

function loadGarbageItems() {
  const source = fs.readFileSync(path.join(__dirname, '../public/checklist.html'), 'utf8');
  const extract = re => {
    const match = source.match(re);
    if (!match) throw new Error(`Could not extract test block: ${re}`);
    return match[0];
  };

  const schedule = extract(/const GARBAGE_SCHEDULE = \{[\s\S]*?\n\};/);
  const base = extract(/const BIWEEKLY_BASE = \{[\s\S]*?\n\};/);
  const overrides = extract(/const GARBAGE_OVERRIDES = \{[\s\S]*?\n\};/);
  const isBiweekly = extract(/function isBiweeklyDate\(date, baseDate\) \{[\s\S]*?\n\}/);
  const garbageItems = extract(/function garbageItems\(date\) \{[\s\S]*?\n\}/);
  const parseDate = 'function parseDate(s) { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); }';

  const context = vm.createContext({ window: {} });
  vm.runInContext(
    `${schedule}\n${base}\n${overrides}\n${parseDate}\n${isBiweekly}\n${garbageItems}\nwindow.garbageItems = garbageItems`,
    context
  );
  return context.window.garbageItems;
}

test('Monday garbage schedule alternates between hazardous/non-burnable and PET', () => {
  const garbageItems = loadGarbageItems();

  assert.deepEqual(
    JSON.parse(JSON.stringify(garbageItems('2026-12-07'))),
    ['不燃ごみ・有害ごみ']
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(garbageItems('2026-12-14'))),
    ['ペットボトル']
  );
});

test('weekday garbage schedule and special exceptions', () => {
  const garbageItems = loadGarbageItems();

  assert.deepEqual(
    JSON.parse(JSON.stringify(garbageItems('2026-12-08'))),
    ['燃やせるごみ', 'カン', '枝草葉']
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(garbageItems('2026-12-09'))),
    ['古紙', '古布']
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(garbageItems('2026-12-10'))),
    ['容器包装プラスチック']
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(garbageItems('2026-12-11'))),
    ['燃やせるごみ', 'ビン', 'シュレッダー紙', '枝草葉']
  );
  assert.deepEqual(JSON.parse(JSON.stringify(garbageItems('2026-08-17'))), ['ペットボトル']);
  assert.deepEqual(JSON.parse(JSON.stringify(garbageItems('2026-09-14'))), ['ペットボトル']);
  assert.deepEqual(JSON.parse(JSON.stringify(garbageItems('2026-01-05'))), ['燃やせるごみ', 'カン']);
  assert.deepEqual(JSON.parse(JSON.stringify(garbageItems('2026-01-08'))), ['燃やせるごみ', 'ビン']);
});

test('upcoming garbage notice includes tomorrow and day after tomorrow', () => {
  const source = fs.readFileSync(path.join(__dirname, '../public/checklist.html'), 'utf8');
  const extract = re => {
    const match = source.match(re);
    if (!match) throw new Error(`Could not extract test block: ${re}`);
    return match[0];
  };

  const schedule = extract(/const GARBAGE_SCHEDULE = \{[\s\S]*?\n\};/);
  const base = extract(/const BIWEEKLY_BASE = \{[\s\S]*?\n\};/);
  const overrides = extract(/const GARBAGE_OVERRIDES = \{[\s\S]*?\n\};/);
  const isBiweekly = extract(/function isBiweeklyDate\(date, baseDate\) \{[\s\S]*?\n\}/);
  const garbageItems = extract(/function garbageItems\(date\) \{[\s\S]*?\n\}/);
  const upcoming = extract(/function upcomingGarbageItems\(date\) \{[\s\S]*?\n\}/);
  const parseDate = 'function parseDate(s) { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); }';
  const fmtD = 'function fmtD(d) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; }';
  const addDays = 'function addDays(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }';

  const context = vm.createContext({ window: {} });
  vm.runInContext(
    `${schedule}\n${base}\n${overrides}\n${parseDate}\n${fmtD}\n${addDays}\n${isBiweekly}\n${garbageItems}\n${upcoming}\nwindow.upcomingGarbageItems = upcomingGarbageItems`,
    context
  );

  assert.deepEqual(
    JSON.parse(JSON.stringify(context.window.upcomingGarbageItems('2026-12-07'))),
    [
      { date: '2026-12-08', items: ['燃やせるごみ', 'カン', '枝草葉'] },
      { date: '2026-12-09', items: ['古紙', '古布'] }
    ]
  );
});
