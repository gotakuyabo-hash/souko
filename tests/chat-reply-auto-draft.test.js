const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const server = fs.readFileSync(path.join(__dirname, '../cockpit-functions/index.js'), 'utf8');
const page = fs.readFileSync(path.join(__dirname, '../public/chat-reply.html'), 'utf8');
const cut = (s, a, b) => { const i = s.indexOf(a); assert.ok(i >= 0, a); const j = s.indexOf(b, i); assert.ok(j > i, b); return s.slice(i, j); };

const msg = (who, body) => ({ account: { account_id: who, name: who }, body });
const target = (rid, msgs, extra) => ({ rid, msgs, isMineMsg: m => m.account.account_id === 'me', ...extra });
function load(reply) {
    const calls = [];
    const gen = async (p, o) => { calls.push({ p, o }); return { ai_reply: await reply(p) }; };
    const api = new Function('generateAiReply', 'stripTags', 'console', cut(server, 'const AUTO_DRAFT = true', 'async function triageRooms(') + ';return { addAutoDrafts };')(gen, s => s, { error() {} });
    return { ...api, calls };
}

test('「すぐ返せる」と「依頼」だけ下書きを作る', async () => {
    const { addAutoDrafts, calls } = load(async () => '承知致しました。');
    const ms = [msg('me', '前回'), msg('c', '納品します')];
    const res = { 1: { cat: 'easy', sub: '' }, 2: { cat: 'check', sub: 'order' }, 3: { cat: 'check', sub: 'trouble' }, 4: { cat: 'none', sub: '' }, 5: { cat: 'easy', sub: '' }, 6: { cat: 'easy', sub: '' } };
    await addAutoDrafts('staff', [1, 2, 3, 4].map(i => target(String(i), ms)).concat(target('5', [msg('me', 'x')]), target('6', ms, { staffReqs: [{}] }), target('7', ms)), res);
    assert.deepEqual(Object.keys(res).filter(k => res[k].draft), ['1', '2']);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].o.auto, true);
    assert.equal(calls[0].p.context, '【自社】me：前回\n\n【未返信】c：納品します');
});
test('「作成しない」と失敗は空のまま、仕分けは残る', async () => {
    const { addAutoDrafts } = load(async p => { if (p.room_id === '2') throw new Error('x'); return '「作成しない」'; });
    const res = { 1: { cat: 'easy', sub: '' }, 2: { cat: 'easy', sub: '' } };
    await addAutoDrafts('staff', ['1', '2'].map(i => target(i, [msg('c', 'q')])), res);
    assert.ok(!res[1].draft && !res[2].draft);
    assert.equal(res[2].cat, 'easy');
});
test('画面：最新メッセージの下書きだけを、対象の仕分けの時だけ出す', () => {
    const run = o => {
        const s = { meta: { lastMsgId: '9' }, c: { draft: 'D', pointFor: '9', forMsgId: '9' }, cat: 'easy', sub: '', staff: false, has: false, ...o };
        return new Function('s', 'const roomsMeta={1:s.meta},msgCache={1:s.c},isStaffReq=()=>s.staff,roomHasDraft=()=>s.has,triageCat=()=>s.cat,triageSub=()=>s.sub;'
            + cut(page, 'function autoDraftOf(', 'function autoDraftHtml(') + ';return autoDraftOf(1);')(s);
    };
    assert.equal(run({}), 'D');
    assert.equal(run({ cat: 'check', sub: 'order' }), 'D');
    for (const o of [{ cat: 'check', sub: 'kakunin' }, { cat: 'none' }, { meta: { lastMsgId: '10' } }, { meta: { lastMsgId: '9', lastMine: true } }, { staff: true }, { has: true }, { c: null }]) assert.equal(run(o), '', JSON.stringify(o));
});
