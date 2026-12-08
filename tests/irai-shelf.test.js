const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = name => fs.readFileSync(path.join(__dirname, '../public', name), 'utf8');
const between = (text, start, end) => text.slice(text.indexOf(start), text.indexOf(end, text.indexOf(start)));

test('inspection sheet prints escaped shelf aliases without changing the QR payload', () => {
  let html, qrData;
  const document = {
    body: { appendChild() {} },
    createElement() {
      return { style: {}, contentDocument: { open() {}, write(s) { html = s; }, close() {} } };
    }
  };
  const qrcode = () => ({ addData(s) { qrData = s; }, make() {}, createDataURL() { return 'data:image/png;base64,abc'; } });
  const context = vm.createContext({ window: { qrcode }, qrcode, document, setTimeout() {} });
  vm.runInContext(source('pack-qr.js'), context);
  const sheet = { orderId: 'order', src: 'hk', items: [
    { code: '123', name: 'one', qty: 1, shelfNumber: ' A<& ' },
    { code: '456', name: 'two', qty: 2, shelf: '-' },
    { code: '789', name: 'three', qty: 3, tana: 'B-2' }
  ] };
  context.window.PackQr.printSheets([sheet], 'test', 'https://example.test/pack');
  assert.match(html, /<th>棚番<\/th><th>コード<\/th>/);
  assert.match(html, /<td class="s"><b>A&lt;&amp;<\/b><\/td>/);
  assert.match(html, /<td class="s">-<\/td>/);
  assert.match(html, /<td class="s"><b>B-2<\/b><\/td>/);
  assert.equal(qrData, 'https://example.test/pack#' + context.window.PackQr.sheetHash(sheet, 'https://example.test/pack'));
  assert.equal(context.window.PackQr.sheetHash(sheet, ''), context.window.PackQr.sheetHash({ ...sheet, items: sheet.items.map(({ shelf, shelfNumber, tana, ...x }) => x) }, ''));
});

test('inbound form reads and persists an optional shelf', async () => {
  const js = source('irai.js');
  const fields = {
    '.hk-p': { value: 'item' }, '.hk-q': { value: '2' },
    '.hk-c': { value: '12345678', dataset: {} }, '.hk-exp': { value: '' },
    '.hk-shelf': { value: ' A-1 ' }, '.hk-oid': { value: '' }
  };
  let saved;
  const context = vm.createContext({
    document: { querySelectorAll: () => [{ querySelector: key => fields[key] }] },
    $: () => null, half: String, toNum: Number, isJan: v => /^\d{8}$/.test(v),
    esc: v => String(v ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;'),
    alignNamesOnAdd() {}, S: { user: { email: 'test' } }, db: {},
    doc: () => ({}), collection: () => ({}), serverTimestamp: () => 'now',
    writeBatch: () => ({ set: (ref, value) => { saved = value; }, commit: async () => {} })
  });
  vm.runInContext(
    between(js, 'const itemRow =', '\nconst oidToggle') + '\n' +
    between(js, 'function readRows(', '\nasync function findProduct') + '\n' +
    between(js, 'async function addLots(', '\nasync function appendToLots') +
    '\nthis.api = { itemRow, readRows, addLots };', context);
  assert.match(context.api.itemRow({ shelf: 'A"&' }), /value="A&quot;&amp;"/);
  const items = context.api.readRows({ seller: 'seller' });
  assert.equal(items[0].shelf, 'A-1');
  await context.api.addLots(null, items, '2026-12-08');
  assert.equal(saved.shelf, 'A-1');
  fields['.hk-shelf'].value = ' ';
  await context.api.addLots(null, context.api.readRows({ seller: 'seller' }), '2026-12-08');
  assert.equal(saved.shelf, '');
});

test('plans and completed withdrawals aggregate shelves and old plans use current lots', async () => {
  const js = source('irai.js');
  const lots = [
    { id: 'a', product: 'item', jan: '12345678', qtyIn: 4, shelf: 'A-1', outs: [] },
    { id: 'b', product: 'item', jan: '12345678', qtyIn: 4, shelfNumber: 'B-2', outs: [] },
    { id: 'c', product: 'item', jan: '12345678', qtyIn: 4, place: 'A-1', outs: [] }
  ];
  let printed, saved;
  const context = vm.createContext({
    S: { lots: new Map(lots.map(l => [l.id, l])), packPlans: {}, user: { email: 'test' } },
    half: v => String(v ?? ''), isJan: v => /^\d{8}$/.test(v),
    remain: l => l.qtyIn, reservedOf: () => 0, printPackSheets: sheets => { printed = sheets; },
    PACK_DOC: () => ({}), setDoc: async (ref, value) => { saved = value; }, deleteField: () => null,
    PACK_KEEP_DAYS: 30, DAY: 86400000, outsOf: () => lots.map(lot => ({ lot, qty: 1 })),
    reqOrderId: () => 'order', sellerKey: () => 'seller', todayJST: () => 'today', toast() {}
  });
  vm.runInContext(
    between(js, 'const lotShelf =', '\nlet IDX') + '\n' +
    between(js, 'const freeOf =', '\nasync function cancelPlan') + '\n' +
    between(js, 'const janOf =', '\nconst expandOutQuantity') + '\n' +
    between(js, 'function printHkPack(', '\nconst shipNormK') +
    '\nthis.api = { createPackPlan, printPlanSheet, printHkPack, groupOutLots };', context);
  const { api } = context;
  assert.equal(api.groupOutLots(lots)[0].shelf, 'A-1・B-2');
  const plan = await api.createPackPlan({
    id: 'p', seller: 'seller', orderId: 'order',
    lines: lots.map(l => ({ lotId: l.id, qty: 1 }))
  });
  assert.equal(saved.plans.p.items[1].shelf, 'B-2');
  assert.equal(plan.items[0].shelf, 'A-1');
  assert.equal(printed[0].items[0].shelf, 'A-1・B-2');
  assert.equal(printed[0].items[0].qty, 3);
  api.printPlanSheet('old', { items: plan.items.map(({ shelf, ...item }) => item) });
  assert.equal(printed[0].items[0].shelf, 'A-1・B-2');
  api.printHkPack({ id: 'req', type: 'out' });
  assert.equal(printed[0].items[0].shelf, 'A-1・B-2');
});

test('Lazada listeners are registered once after login and reset on logout', () => {
  const js = source('irai-lazada.js');
  const registered = [], removed = [];
  const context = vm.createContext({
    S: { user: null }, db: {}, LZ: { unsub: null, bySeller: new Map() },
    doc: (db, collection, id) => id,
    onSnapshot: (id, callback) => { registered.push({ id, callback }); return () => removed.push(id); },
    render() {}, console
  });
  vm.runInContext(
    'let SM_REMARKS = null, SM_OUTS = {}, smUnsubs = [];\n' +
    between(js, 'function lzReset()', '\nasync function lzRun') + '\n' +
    between(js, 'function lzWatchSm()', '\nfunction smQtyIn') +
    '\nthis.api = { lzReset, lzWatchSm, state: () => [SM_REMARKS, SM_OUTS] };', context);
  context.api.lzWatchSm();
  assert.equal(registered.length, 0);
  context.S.user = {};
  context.api.lzWatchSm();
  context.api.lzWatchSm();
  assert.equal(registered.length, 2);
  registered[0].callback({ exists: () => true, data: () => ({ orders: { x: true } }) });
  registered[1].callback({ exists: () => true, data: () => ({ items: [1] }) });
  context.api.lzReset();
  assert.equal(removed.length, 2);
  assert.equal(context.api.state()[0], null);
  assert.equal(Object.keys(context.api.state()[1]).length, 0);
  context.api.lzWatchSm();
  assert.equal(registered.length, 4);
});
