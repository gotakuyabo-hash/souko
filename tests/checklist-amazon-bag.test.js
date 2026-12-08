const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '../public/checklist.html'), 'utf8');

function loadAmazonBagFunctions() {
  const start = source.indexOf('function findAmazonBagSection(data)');
  const end = source.indexOf('function amazonBagOrderTextFromCounts', start);
  assert.ok(start >= 0 && end > start);

  const context = vm.createContext({});
  vm.runInContext(`
    const roundCases = n => Math.round((Number(n) || 0) * 1000) / 1000;
    const fmtCases = n => String(roundCases(n));
    const AMAZON_BAG_ORDER_TEXT_KEYS = [];
    const AMAZON_BAG_ORDER_OBJECT_KEYS = ['amazonBagOrder', 'amazonBagOrderDetails', 'bagOrder', 'amazonBag'];
    function amazonBagOrderTextFromCounts(bagCases, labelCases) {
      const parts = [];
      if (bagCases > 0) parts.push('オレンジバッグ ' + fmtCases(bagCases) + 'ケース');
      if (labelCases > 0) parts.push('ラベル ' + fmtCases(labelCases) + 'ケース');
      return parts.join(' / ');
    }
    ${source.slice(start, end)}
    this.api = { parseAmazonBagOrder, parseBagAndLabelFromText };
  `, context);
  return context.api;
}

test('manual Amazon bag order values take priority', () => {
  const { parseAmazonBagOrder } = loadAmazonBagFunctions();
  const result = parseAmazonBagOrder({
    amazonBagOrders: [{ bagCount: 10, labelCount: 3, labelType: 'じゃばら（感熱紙）' }],
    sections: {
      evening: [{
        title: 'Amazonバッグ 発注確認',
        bagCases: 2,
        labelCases: 1
      }]
    }
  });
  assert.equal(result.bagCases, 2);
  assert.equal(result.labelCases, 1);
  assert.equal(result.unknownQty, false);
});

test('top-level Amazon bag orders and section details are summed', () => {
  const { parseAmazonBagOrder } = loadAmazonBagFunctions();

  const topLevelResult = parseAmazonBagOrder({
      amazonBagOrders: [
        { bagCount: 6 },
        { bagCount: 4, labelCount: 3, labelType: 'じゃばら（感熱紙）' }
      ]
  });
  assert.equal(topLevelResult.bagCases, 10);
  assert.equal(topLevelResult.labelCases, 1);

  const result = parseAmazonBagOrder({
    sections: {
      evening: [{
        title: 'Amazonバッグ 発注確認',
        orderDetails: [
          { bagCount: 3 },
          { bagCount: 2, labelCount: 6, labelType: '感熱紙' }
        ],
        orderDetail: { labelCount: 3, labelType: 'ラベル（ケース）' }
      }]
    }
  });
  assert.equal(result.bagCases, 5);
  assert.equal(result.labelCases, 5);
});

test('structured counts accept decimal or string values and deduplicate mirrors', () => {
  const { parseAmazonBagOrder } = loadAmazonBagFunctions();

  const result = parseAmazonBagOrder({
    amazonBagOrders: [{ bagCount: '2.5', labelCount: '6', labelType: 'ラベル（ケース）' }],
    sections: {
      evening: [{
        title: 'Amazonバッグ 発注確認',
        orderDetails: [{ bagCount: '2.5', labelCount: '6', labelType: 'ラベル（ケース）' }]
      }]
    }
  });
  assert.equal(result.bagCases, 2.5);
  assert.equal(result.labelCases, 6);
});

test('text parsing handles bag, label, summary, and delivery date segments', () => {
  const { parseAmazonBagOrder, parseBagAndLabelFromText } = loadAmazonBagFunctions();

  assert.deepEqual(JSON.parse(JSON.stringify(parseBagAndLabelFromText('集荷バッグ 10ケース・じゃばら（感熱紙） 3部・配達希望日: 2026-12-08'))), {
    bagCases: 10,
    labelCases: 1
  });
  assert.deepEqual(JSON.parse(JSON.stringify(parseBagAndLabelFromText('集荷バッグ 10枚'))), {
    bagCases: 10,
    labelCases: 0
  });
  assert.deepEqual(JSON.parse(JSON.stringify(parseBagAndLabelFromText('【2回発注】合計：集荷バッグ 10ケース・じゃばら（感熱紙） 3部 / ①(09:15) 集荷バッグ 10ケース / ②(14:20) じゃばら（感熱紙） 3部'))), {
    bagCases: 10,
    labelCases: 1
  });
  assert.equal(parseAmazonBagOrder({
    sections: { evening: [{ title: 'Amazonバッグ 発注確認', value: '集荷バッグ 10ケース・じゃばら（感熱紙） 3部・配達希望日: 2026-12-08' }] }
  }).bagCases, 10);
});

test('bag quota is disabled by default and label quota is configurable', () => {
  const start = source.indexOf('function normalizeBagQuotaNumber');
  const end = source.indexOf('function paintBagQuota', start);
  assert.ok(start >= 0 && end > start);

  const context = vm.createContext({
    CL: { date: '2026-12-08' },
    BAG_QUOTA: { bagEnabled: false, bagWeeklyCases: 0, labelEnabled: true, labelWeeklyCases: 5 },
    roundCases: n => Math.round((Number(n) || 0) * 1000) / 1000,
    fmtCases: n => String(Math.round((Number(n) || 0) * 1000) / 1000),
    weekRange: () => ({ start: '2026-12-07', end: '2026-12-13' }),
    todayJST: () => '2026-12-08',
    parseDate: s => new Date(s + 'T00:00:00'),
    fmtD: d => d.toISOString().slice(0, 10),
    addDays: (d, n) => new Date(d.getTime() + n * 86400000),
    getEffectiveBagDay: () => ({ bagCases: 0, labelCases: 0 })
  });
  vm.runInContext(`${source.slice(start, end)}\nthis.api = { calcBagItemQuota };`, context);

  const bag = context.api.calcBagItemQuota('bag');
  const label = context.api.calcBagItemQuota('label');
  assert.equal(bag.status, 'disabled');
  assert.equal(bag.weeklyCases, 0);
  assert.equal(label.status, 'ok');
  assert.equal(label.weeklyCases, 5);
  assert.equal(label.needCases, 5);
});

test('normItem preserves GAS orderDetail and orderDetails', () => {
  const match = source.match(/function normItem\(it, key\) \{[\s\S]*?\n\}/);
  assert.ok(match);

  const context = vm.createContext({ DEFAULTS: {} });
  vm.runInContext(`${match[0]}\nthis.normItem = normItem`, context);
  const result = context.normItem({
    title: 'Amazonバッグ 発注確認',
    type: 'text',
    value: '集荷バッグ',
    orderDetail: { bagCount: 2 },
    orderDetails: [{ labelCount: 3, labelType: 'じゃばら（感熱紙）' }]
  }, 'evening');

  assert.equal(result.type, 'amazonBagOrder');
  assert.deepEqual(JSON.parse(JSON.stringify(result.orderDetail)), { bagCount: 2 });
  assert.deepEqual(JSON.parse(JSON.stringify(result.orderDetails)), [{ labelCount: 3, labelType: 'じゃばら（感熱紙）' }]);
});
