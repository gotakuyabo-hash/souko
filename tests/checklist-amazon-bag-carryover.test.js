const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const src = fs.readFileSync(path.join(__dirname, '../public/checklist.html'), 'utf8');
const cut = (a, b) => { const i = src.indexOf(a), j = src.indexOf(b, i); assert.ok(i >= 0 && j > i, a); return src.slice(i, j); };
const keys = cut('const AMAZON_BAG_ORDER_TEXT_KEYS', 'function amazonBagOrderTextFromCounts');
const text = cut('function amazonBagOrderTextFromCounts', 'function watchBagWeek');
const blank = cut('function blankOut', 'async function loadTemplate');
const ctx = vm.createContext({});
vm.runInContext(`const clone = o => JSON.parse(JSON.stringify(o));${keys}\n${text}\n${blank}; this.api = { parseAmazonBagOrder, amazonBagOrderText, blankOut };`, ctx);
const { parseAmazonBagOrder, amazonBagOrderText, blankOut } = ctx.api;

const order = n => ({ responseId: 'R_x', bagCount: String(n), labelCount: '5', labelType: 'じゃばら（感熱紙）' });
const item = (n, value) => ({ type: 'amazonBagOrder', title: 'Amazonバッグ発注確認', value, orderDetail: order(n), orderDetails: [order(n)] });

test('前の日から引き継がれただけの発注は数えない・表示しない', () => {
  const d = { sections: { evening: [item(10, '')] } };
  const r = parseAmazonBagOrder(d);
  assert.equal(r.bagCases, 0);
  assert.equal(r.labelCases, 0);
  assert.equal(amazonBagOrderText(d), '');
});
test('その日の本物の発注は数える', () => {
  const v = '集荷バッグ 13ケース・じゃばら（感熱紙） 5部・配達希望日: 2026-12-29';
  assert.equal(parseAmazonBagOrder({ amazonBagOrders: [order(13)], sections: { evening: [item(13, v)] } }).bagCases, 13);
  assert.equal(parseAmazonBagOrder({ sections: { evening: [item(13, v)] } }).bagCases, 13);
});
test('手入力した数は、引き継ぎの中身が残っていても数える', () => {
  assert.equal(parseAmazonBagOrder({ sections: { evening: [{ ...item(10, ''), bagCases: 4 }] } }).bagCases, 4);
});
test('新しい日には発注の中身を引き継がない', () => {
  const it = blankOut({ evening: [{ ...item(10, 'x'), bagCases: 1, labelCases: 1 }] }).evening[0];
  assert.deepEqual(Object.keys(it).sort(), ['title', 'type', 'value']);
});
test('1週間の合計は、本物の発注だけになる（2026/12/28の週の形）', () => {
  const v = '集荷バッグ 13ケース・じゃばら（感熱紙） 5部';
  const week = [{ amazonBagOrders: [order(13)], sections: { evening: [item(13, v)] } }, ...Array(6).fill({ sections: { evening: [item(10, '')] } })];
  assert.equal(week.reduce((n, d) => n + parseAmazonBagOrder(d).bagCases, 0), 13);
});
