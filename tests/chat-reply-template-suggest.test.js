const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const server = fs.readFileSync(path.join(__dirname, '../cockpit-functions/index.js'), 'utf8');
const page = fs.readFileSync(path.join(__dirname, '../public/chat-reply.html'), 'utf8');
const starter = require('../cockpit-functions/prompt-templates-starter.json');
const cut = (s, a, b) => { const i = s.indexOf(a); assert.ok(i >= 0, a); const j = s.indexOf(b, i); assert.ok(j > i, b); return s.slice(i, j); };

function loadPt(state) {
    const ref = { get: async () => ({ exists: !!state.doc, get: k => state.doc[k] }) };
    const db = { collection: () => ({ doc: () => ref }),
        runTransaction: async fn => fn({ get: r => r.get(), set: (r, d, o) => { state.doc = o && o.merge ? { ...state.doc, ...d } : d; } }) };
    return new Function('db', 'nowSec', 'crypto', cut(server, 'const PT_MAX_ITEMS', '// ==============================\n// ルームごとの「状況の整理」メモ')
        + ';return { seedStarterTemplates, ptForAi, ptPick, getPromptTemplates, savePromptTemplate, deletePromptTemplate };')(db, () => 1, require('node:crypto'));
}

test('the starter list is the same for the page and the server', () => {
    assert.deepEqual(starter, JSON.parse(fs.readFileSync(path.join(__dirname, '../public/prompt-templates-starter.json'), 'utf8')));
});

test('starter templates are seeded once, keep same-named ones, and do not come back after deletion', async () => {
    const state = { doc: null }, api = loadPt(state);
    await api.savePromptTemplate({ name: starter[0].name, text: '直した内容' });
    assert.equal(await api.seedStarterTemplates(starter), starter.length - 1);
    const items = await api.getPromptTemplates();
    assert.equal(items.find(t => t.name === starter[0].name).text, '直した内容');
    assert.equal(new Set(items.map(t => t.id)).size, items.length);
    await api.deletePromptTemplate(items.find(t => t.name === '休会').id);
    assert.equal(await api.seedStarterTemplates(starter), 0);
    assert.ok(!(await api.getPromptTemplates()).some(t => t.name === '休会'));
    state.doc = { json: '{broken' };
    await assert.rejects(api.seedStarterTemplates(starter));
    assert.equal(state.doc.json, '{broken');
});

test('triage returns only valid suggested templates', async () => {
    const api = loadPt({ doc: null });
    const tpls = api.ptForAi([{ id: 'w', cat: '書き方', name: '丁寧', text: 'x' }, { id: 'a', cat: '', name: 'A', text: 'x' }, { id: 'b', cat: '', name: 'B', text: 'y' }]);
    assert.deepEqual(tpls.map(t => t.id), ['a', 'b']);
    let sys = '', fail = false;
    const make = new Function('callAI', 'ptPick', 'stripTags', 'normSub', 'isMedicarryRoom', 'TRIAGE_MSGS', 'TRIAGE_CHARS', 'TRIAGE_MODEL', 'TRIAGE_CATS', 'TRIAGE_WHO', 'db',
        cut(server, 'const PT_LOG_KEEP', '// ==============================\n// 合言葉ログイン') + ';return { triageChunk, loadPromptExamples };');
    const log = (context, customPrompt, more) => ({ data: () => ({ mode: 'reply', status: 'generated', context, customPrompt, createdAt: 5, ...more }) });
    const q = { where: () => q, orderBy: () => q, limit: () => q, get: async () => ({ docs: [
        log('[To:1]届きましたか', '受領、本日発送'), log('[To:1]届きましたか', '古い指示'), log('新規', 'x', { mode: 'compose' }), log('送信', 'x', { status: 'sent' })] }) };
    const { triageChunk: chunk, loadPromptExamples } = make(
        async (p, o) => {
            if (!o.system.includes('【定型文の一覧】')) return JSON.stringify({ rooms: [
                { id: '1', cat: 'easy', conf: 'high', point: 'p' }, { id: '2', cat: 'none', conf: 'high' }, { id: '3', cat: 'check', conf: 'high' }] });
            sys = o.system;
            if (fail) throw new Error('x');
            return JSON.stringify({ rooms: [{ id: '1', tpl: [2, 2, 99, '1', null] }, { id: '2', tpl: [1] }] });
        },
        api.ptPick, s => String(s || '').replace(/\[[^\]]*\]/g, ''), s => s || 'other', () => false, 10, 600, 'm', ['none', 'easy', 'check'], ['staff', 'watanabe', 'engineer'], { collection: () => q });
    const used = await loadPromptExamples();
    assert.equal(used, '・「届きましたか」→ 受領、本日発送');
    const rooms = ['1', '2', '3'].map(rid => ({ rid, name: 'r', mineIds: [], msgs: [{ body: 'x', send_time: 1 }] }));
    const r = await chunk(rooms, { byRoom: {}, tpls, used });
    assert.match(sys, /1．A：x\n2．B：y/);
    assert.match(sys, /→ 受領、本日発送/);
    assert.deepEqual(r['1'].tpl, [{ id: 'b', name: 'B' }, { id: 'a', name: 'A' }]);
    assert.deepEqual(r['2'].tpl, []);
    assert.deepEqual(r['3'].tpl, []);
    assert.deepEqual((await chunk(rooms, { byRoom: {} }))['1'].tpl, []);
    fail = true;   // 定型文選びに失敗しても、仕分けは残る
    const f = await chunk(rooms, { byRoom: {}, tpls });
    assert.equal(f['1'].cat, 'easy');
    assert.deepEqual(f['1'].tpl, []);
});

test('suggestions show in card reply panels and on the latest message, and tapping fills the prompt', async () => {
    const window = { messageStore: { k: { roomId: '5', replyTo: { mid: '10' } }, old: { roomId: '5', replyTo: { mid: '9' } }, card: { roomId: '5', inCard: true, replyTo: { mid: '9' } } } };
    const meta = { 5: { lastMsgId: '10', triageFor: '10' } };
    const cache = { 5: { pointFor: '10', tpl: [{ id: 'pt_ab-1', name: '<b>' }] } };
    const applied = [];
    const make = new Function('window', 'msgCache', 'roomsMeta', 'esc', 'safeId', 'callApi', 'showToast', 'applied',
        'let ptKey, ptItems = null, ptLoadedAt = 0; const ptSet = x => { ptItems = x; ptLoadedAt = Date.now(); }; const applyPromptTemplate = id => applied.push([ptKey, id]);'
        + cut(page, 'function ptSuggestHtml', 'window.openPromptTemplates') + ';return ptSuggestHtml;');
    const html = make(window, cache, meta, s => String(s).replace(/</g, '&lt;').replace(/>/g, '&gt;'), s => String(s || '').replace(/[^0-9]/g, ''),
        async () => ({ items: [{ id: 'pt_ab-1', name: 'x', text: 'y' }] }), () => {}, applied);
    assert.match(html('k'), /'k', 'pt_ab-1', this/);
    assert.match(html('k'), /&lt;b&gt;/);
    assert.equal(html('old'), '');
    assert.match(html('card'), /'card', 'pt_ab-1', this/);
    await window.applySuggestedTemplate('k', 'pt_ab-1', {});
    await window.applySuggestedTemplate('k', 'gone', {});
    assert.deepEqual(applied, [['k', 'pt_ab-1']]);
    meta[5].lastMsgId = '11';
    assert.equal(html('k'), '');
});
