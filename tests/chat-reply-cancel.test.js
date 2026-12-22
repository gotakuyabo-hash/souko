const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../public/chat-reply.html'), 'utf8');
const pick = (from, to) => { const i = source.indexOf(from); assert.ok(i >= 0, from); return source.slice(i, source.indexOf(to, i)); };
const ctx = vm.createContext({});
vm.runInContext(pick('function detectNums(', 'function numChipsHtml(') + 'const CX_MAX = 100;' + pick('const CX_LABEL_RE', '// 外した番号の一覧') + ';this.scan = cxScanNos;', ctx);
const nos = t => Array.from(ctx.scan(t).nos);
const dropped = t => Array.from(ctx.scan(t).dropped, x => x.n);

test('見出し付き：商品コードは入らない', () => {
    assert.deepEqual(nos('受注番号：10001234\n商品コード：ABC-12345\n数量：1'), ['10001234']);
    assert.deepEqual(dropped('受注番号：10001234\n商品コード：ABC-12345\n数量：1'), ['ABC-12345']);
    assert.deepEqual(nos('【商品コード】\nABC-12345\n【受注番号】\nXY-100234\nXY-100235\nキャンセルお願いします'), ['XY-100234', 'XY-100235']);
    assert.deepEqual(nos('[To:123456]山田さん\n注文番号 250-1234567-1234567 SKU: AB12-CD34'), ['250-1234567-1234567']);
    assert.deepEqual(nos('[商品コード]ABC-12345 [受注番号]10001234'), ['10001234']);
});
test('表の貼り付け：列で見分ける', () => {
    assert.deepEqual(nos('商品コード\t受注番号\t数量\n12345678\t20005678\t1\n12345679\t20005679\t2'), ['20005678', '20005679']);
    assert.deepEqual(nos('10001234\t98765432\t1\n10001235\t98765433\t1'), ['10001234', '10001235']);
    assert.deepEqual(nos('受注番号  商品コード\n10001234  ABC-12345'), ['10001234']);
});
test('見出しなし：形・数量・同じ行の番号で見分ける', () => {
    assert.deepEqual(nos('123456-20261220-0123456789 abc-12345\nキャンセルでお願いします'), ['123456-20261220-0123456789']);
    assert.deepEqual(nos('261130MPCMG96F\nTSHIRT-001-BK ×2'), ['261130MPCMG96F']);
    assert.deepEqual(nos('10001234 4901234567894 B0ABCDEFGH'), ['10001234']);
    assert.deepEqual(nos('10001234 https://item.rakuten.co.jp/shop/abc-12345/'), ['10001234']);
    assert.deepEqual(nos('mystore-10012345 と m12345678901 をキャンセル'), ['mystore-10012345', 'm12345678901']);
});
test('受注番号だけの一覧はこれまでどおり全部拾う', () => {
    assert.deepEqual(nos('以下キャンセルで\nABC-10001\nABC-10002\n20001234'), ['ABC-10001', 'ABC-10002', '20001234']);
    assert.deepEqual(nos('10001234、10001235 10001236'), ['10001234', '10001235', '10001236']);
    assert.deepEqual(nos('追跡番号 1234-5678-9012 を止めて'), ['123456789012']);
    assert.deepEqual(nos('TEL 090-1234-5678 〒182-0004 2026-12-22'), []);
    const many = Array.from({ length: 60 }, (_, i) => String(10001000 + i));
    assert.deepEqual(nos(many.join('\n')), many);
});
