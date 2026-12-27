const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
require('../public/shipping-format-master.js');
const { create } = globalThis.MasterCache;

function setup() {
  const server = new Map(), reads = { all: 0, since: 0 };
  let t = 1e12, saved = null, failSince = false;
  let at = t;
  const put = (id, d) => { const when = at; server.set(id, { ...(server.get(id) || {}), ...d, updatedAt: { toDate: () => new Date(when) } }); };
  const deps = {
    readAll: async () => { reads.all++; return [...server]; },
    readSince: async s => { if (failSince) throw new Error('x'); const r = [...server].filter(([, d]) => d.updatedAt.toDate() > s); reads.since += r.length; return r; },
    count: async () => server.size,
    store: { get: async () => saved, set: async v => { saved = structuredClone(v); } },
    now: () => t
  };
  return { server, reads, put, deps, tick(ms) { t += ms; at = t; }, fail(v) { failSince = v; } };
}

test('2回目からは変わった分だけを読み、開き直しても全件を読まない', async () => {
  const s = setup();
  for (let i = 0; i < 100; i++) s.put('S' + i, { shelfNumber: 'A-1' });
  s.tick(3600e3);
  assert.equal((await create(s.deps).load()).size, 100);
  s.tick(3600e3);
  s.put('S5', { shelfNumber: 'B-2' });
  s.put('NEW', { shelfNumber: 'C-1' });
  const m = await create(s.deps).load();
  assert.equal(m.get('S5').shelfNumber, 'B-2');
  assert.equal(m.size, 101);
  assert.deepEqual(s.reads, { all: 1, since: 2 });
});

test('削除されたとき・削除と追加が同時のときは全件を読み直す', async () => {
  const s = setup(), c = create(s.deps);
  s.put('A', {}); s.put('B', {});
  await c.load(); s.tick(3600e3);
  s.server.delete('A'); s.put('C', {});
  assert.deepEqual([...(await c.load()).keys()].sort(), ['B', 'C']);
  assert.equal(s.reads.all, 2);
});

test('自分で削除したと伝えれば、全件を読み直さない', async () => {
  const s = setup(), c = create(s.deps);
  s.put('A', {}); s.put('B', {});
  await c.load(); s.tick(3600e3);
  s.server.delete('A'); c.forget('A');
  assert.deepEqual([...(await c.load()).keys()], ['B']);
  assert.equal(s.reads.all, 1);
});

test('7日たったとき・強制・変更分の読み取り失敗では全件を読む', async () => {
  const s = setup(), c = create(s.deps);
  s.put('A', {}); await c.load();
  s.tick(8 * 86400e3); await c.load(); assert.equal(s.reads.all, 2);
  await c.load(true); assert.equal(s.reads.all, 3);
  s.fail(true); await c.load(); assert.equal(s.reads.all, 4);
});

test('読み込んだ中身を書き換えても、次に読むデータは汚れない', async () => {
  const s = setup(), c = create(s.deps);
  s.put('SET', { components: [{ barcode: '1' }] });
  (await c.load()).get('SET').components[0].barcode = 'x';
  s.tick(3600e3);
  assert.equal((await c.load()).get('SET').components[0].barcode, '1');
});

test('全件も読めないときはエラーを返し、古いデータで進めない', async () => {
  const s = setup(), c = create(s.deps);
  s.put('A', {}); await c.load();
  s.fail(true); s.deps.readAll = null;
  const c2 = create({ ...s.deps, readAll: async () => { throw new Error('offline'); } });
  await assert.rejects(c2.load(), /offline/);
});

test('商品マスタへの書き込みは、すべて updatedAt を入れている', () => {
  for (const f of ['shipping-format.js', 'pack.html']) {
    const src = fs.readFileSync(path.join(__dirname, '../public', f), 'utf8');
    for (const m of src.matchAll(/setDoc\(doc\(db, ?["']product_masters["'], [^)]*\), ?(\{|data\))?/g)) {
      const tail = src.slice(m.index, m.index + 420).split(/\{ merge: true \}\)|\n\s*\}? ?catch/)[0];
      const before = src.slice(Math.max(0, m.index - 1200), m.index);
      assert.ok(/updatedAt/.test(tail) || (/\), ?data/.test(tail) && /updatedAt/.test(before)), f + ': ' + tail.slice(0, 120));
    }
  }
});
