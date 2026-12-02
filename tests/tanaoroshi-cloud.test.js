const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

function setup() {
  const nodes = new Map();
  const node = id => {
    if (!nodes.has(id)) nodes.set(id, { value: '', addEventListener() {} });
    return nodes.get(id);
  };
  const storage = new Map();
  const context = vm.createContext({
    document: { getElementById: node, querySelector: () => node('result') },
    localStorage: {
      getItem: key => storage.has(key) ? storage.get(key) : null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key)
    },
    load: () => null, save: () => true,
    KEY_LABEL: 'label', KEY_ITEMS: 'items', KEY_COUNTS: 'counts', KEY_MEMOS: 'memos', KEY_META: 'meta',
    DEFAULT_INFO: 'default',
    items: { info: 'stock', list: [{ code: '__proto__', name: 'item', total: 3, avail: 1 }] },
    counts: Object.assign(Object.create(null), { ['__proto__']: 0 }),
    memos: Object.assign(Object.create(null), { ['__proto__']: 'memo' }),
    meta: {},
    console
  });
  vm.runInContext(`
    function sorted() { return items.list; }
    function hasCount(code) { return Object.hasOwn(counts, code); }
    function diffOf(it) { return hasCount(it.code) ? counts[it.code] - it.total : null; }
  `, context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/tanaoroshi-cloud.js'), 'utf8'), context);
  return { context, nodes, storage };
}

test('snapshot round-trip preserves zero counts, memos, and special product codes', () => {
  const { context } = setup();
  const restored = vm.runInContext('restoreSnapshot(snapshotPayload(), "id")', context);
  assert.equal(restored.items.list[0].code, '__proto__');
  assert.equal(restored.items.list[0].avail, 1);
  assert.equal(restored.counts.__proto__, 0);
  assert.equal(restored.memos.__proto__, 'memo');
});

test('legacy snapshots restore and malformed snapshots are rejected', () => {
  const { context } = setup();
  const restored = vm.runInContext(`restoreSnapshot({
    itemsList: [{ code: 'A', total: 3, avail: 1 }],
    counts: { A: 0 }, memos: { A: 'note' }
  }, 'id')`, context);
  assert.equal(restored.counts.A, 0);
  assert.equal(restored.memos.A, 'note');
  assert.throws(() => vm.runInContext(`restoreSnapshot({ rows: [
    { code: 'A', total: 2 }, { code: 'A', total: 3 }
  ] }, 'id')`, context), /重複/);
});

test('failed local restore rolls back persisted values and leaves current state intact', () => {
  const { context, storage } = setup();
  storage.set('items', 'previous');
  const original = context.localStorage.setItem;
  context.localStorage.setItem = (key, value) => {
    if (key === 'counts') throw new Error('quota');
    original(key, value);
  };
  assert.throws(() => vm.runInContext('persistRestoredSnapshot(restoreSnapshot(snapshotPayload(), "id"))', context), /保存に失敗/);
  assert.equal(storage.get('items'), 'previous');
  assert.equal(context.items.info, 'stock');
});
