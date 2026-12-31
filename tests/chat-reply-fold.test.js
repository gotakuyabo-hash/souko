const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../public/chat-reply.html'), 'utf8');
const a = source.indexOf('const foldedCards = new Map()');
const code = source.slice(a, source.indexOf('function setFold(', a));
const make = () => {
    const ctx = vm.createContext({ qs: [], getAccount: () => 'staff', safeId: x => String(x) });
    vm.runInContext('function roomQuestionsOf() { return qs; }' + code + ';this.f = { foldedCards, foldKey, foldSig, isFolded };', ctx);
    return ctx;
};

test('はじめは広げた状態', () => assert.equal(make().f.isFolded('1', '100'), false));
test('畳んだカードは、同じ内容なら畳んだまま。新しいメッセージで広がる', () => {
    const { f } = make();
    f.foldedCards.set(f.foldKey('1'), f.foldSig('1', '100'));
    assert.equal(f.isFolded('1', '100'), true);
    assert.equal(f.isFolded('1', ''), true);
    assert.equal(f.isFolded('1', '101'), false);
    assert.equal(f.isFolded('1', '101'), false);
});
test('渡辺さんの回答が来たら広がる', () => {
    const ctx = make(), f = ctx.f;
    f.foldedCards.set(f.foldKey('1'), f.foldSig('1', '100'));
    ctx.qs = [{ no: 5, status: 'open' }];
    assert.equal(f.isFolded('1', '100'), true);
    ctx.qs = [{ no: 5, status: 'answered' }];
    assert.equal(f.isFolded('1', '100'), false);
});
test('読込中に畳んでも、本文が届いた後も畳んだまま', () => {
    const { f } = make();
    f.foldedCards.set(f.foldKey('1'), '');
    assert.equal(f.isFolded('1', '100'), true);
    assert.equal(f.isFolded('1', '101'), false);
});
