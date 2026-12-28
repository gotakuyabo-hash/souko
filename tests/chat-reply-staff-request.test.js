const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = p => fs.readFileSync(path.join(__dirname, p), 'utf8');
const cut = (s, from, to) => { const i = s.indexOf(from); assert.ok(i >= 0, from); const j = s.indexOf(to, i); assert.ok(j > i, to); return s.slice(i, j); };

// ---- サーバー側 ----
const srv = read('../cockpit-functions/index.js');
const sctx = vm.createContext({});
vm.runInContext(cut(srv, 'function isRequestToMe(', 'async function getMeId(') + cut(srv, 'function stripTags(', '\n}\n') + '\n}\n;this.find = findStaffRequests; this.ask = looksLikeAsk;', sctx);
const ME = '1', MATSU = '2', TANAKA = '10', SATO = '11', BOT = '90', SELLER = '500';
let n = 0;
const msg = (id, body) => ({ message_id: String(++n), send_time: n * 100, body, account: { account_id: id, name: id } });
const opt = internal => ({ meId: ME, myIds: [ME, MATSU, TANAKA, SATO], ownerIds: [ME, MATSU], botIds: [BOT], internal });
const find = (msgs, internal) => Array.from(sctx.find(msgs, opt(!!internal)).reqs, m => m.body);
const REQ = '[To:1]ラクロジスタッフさん\n在庫を確認してください';

test('依頼のあとに自社の発言が続いても残る', () => {
    assert.deepEqual(find([msg(TANAKA, REQ), msg(TANAKA, '写真です')]), [REQ]);
    assert.deepEqual(find([msg(TANAKA, REQ), msg(SATO, '了解です'), msg(BOT, '通知'), msg(SELLER, 'お願いします')]), [REQ]);
    assert.deepEqual(find([msg(MATSU, REQ), msg(MATSU, '急ぎです')]), [REQ]);
});
test('自分（または別の自社アカウント）が発言したら外れる', () => {
    assert.deepEqual(find([msg(TANAKA, REQ), msg(ME, '確認しました')]), []);
    assert.deepEqual(find([msg(TANAKA, REQ), msg(MATSU, '対応します')]), []);
});
test('宛先なしのスタッフの発言は、お客様のルームでは拾わず、社内ルームでは拾う', () => {
    assert.deepEqual(find([msg(TANAKA, '発送しました')]), []);
    assert.deepEqual(find([msg(TANAKA, '在庫みてください')], true), ['在庫みてください']);
    assert.deepEqual(find([msg(SELLER, REQ), msg(BOT, REQ)]), []);
    assert.deepEqual(find([msg(TANAKA, '[info][title][dtext:task_done][/title][task aid=1 st=done lt=0]確認[/task][/info]')]), []);
});
test('依頼の言い回し', () => {
    ['在庫を確認してください', '出荷お願いします', 'これ届いてますか', '返信しておいて'].forEach(t => assert.ok(sctx.ask(t), t));
    ['[rp aid=1 to=1-2]ありがとうございます', '了解です。よろしくお願いします', '出荷しました'].forEach(t => assert.ok(!sctx.ask(t), t));
});

// ---- 画面側 ----
const html = read('../public/chat-reply.html');
const front = (meta, handled, extra) => {
    const c = vm.createContext(Object.assign({ roomsMeta: { 7: meta }, handledMap: handled ? { 7: handled } : {}, baselineAt: 0,
        isLine: () => false, isKakunin: () => false, triageCatAi: () => 'check', roomOpenQuestions: () => [] }, extra));
    vm.runInContext(cut(html, 'function roomEff(', '        // 要対応の判定（Firestore') + cut(html, 'function computeTodoMeta(', '        function todoCardHtml(') + ';this.todo = computeTodoMeta; this.isStaff = isStaffReq;', c);
    return c;
};
const M = { lastUpdate: 300, msgUpdate: 300, lastMsgTime: 300, lastMine: true, custTimes: [], staffReqTimes: [200], unread: 0 };
test('最後が自社の発言でも、未対応の依頼は要対応に出る', () => {
    const c = front(M, { handledAt: 100 }), auto = [];
    const out = c.todo(auto);
    assert.equal(out.length, 1); assert.equal(out[0].waitSince, 200); assert.equal(auto.length, 0); assert.ok(c.isStaff('7'));
});
test('対応済みにした依頼は、あとで自社の発言が続いても戻らない', () => {
    const c = front(M, { handledAt: 250 });
    assert.equal(c.todo([]).length, 0); assert.ok(!c.isStaff('7'));
});
test('お礼だけ・確認待ち・以前のデータは固定しない', () => {
    assert.ok(!front(M, null, { triageCatAi: () => 'none' }).isStaff('7'));
    assert.ok(!front(M, null, { isKakunin: () => true }).isStaff('7'));
    assert.equal(front(Object.assign({}, M, { staffReqTimes: undefined }), { handledAt: 100 }).todo([]).length, 0);
});
