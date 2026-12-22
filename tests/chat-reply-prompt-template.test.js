const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('shared prompt templates: save, import without duplicates, delete, and never overwrite broken data', async () => {
    const source = fs.readFileSync(path.join(__dirname, '../cockpit-functions/index.js'), 'utf8');
    const code = source.slice(source.indexOf('const PT_MAX_ITEMS'), source.indexOf('// ==============================\n// ルームごとの「状況の整理」メモ'));
    let doc = null;
    const ref = { get: async () => ({ exists: !!doc, get: k => doc[k] }) };
    const db = {
        collection: () => ({ doc: () => ref }),
        runTransaction: async fn => fn({ get: r => r.get(), set: (r, d) => { doc = d; } })
    };
    const api = new Function('db', 'nowSec', 'crypto', code + ';return { getPromptTemplates, savePromptTemplate, deletePromptTemplate, importPromptTemplates };')(db, () => 1, require('node:crypto'));

    assert.equal((await api.getPromptTemplates()).length, 4);
    const saved = await api.savePromptTemplate({ name: ' 退会 ', cat: '契約', text: 'https://example.com/form' });
    assert.equal(saved.items.length, 5);
    assert.equal(saved.items[4].name, '退会');
    assert.equal((await api.savePromptTemplate({ id: saved.id, name: '退会2', text: 'x' })).items.length, 5);
    const imp = await api.importPromptTemplates([{ id: 'polite', name: '退会2', text: 'x' }, { id: 'polite', name: '別', text: 'y' }, { name: '' }]);
    assert.equal(imp.added, 1);
    assert.equal(new Set(imp.items.map(t => t.id)).size, 6);
    assert.equal((await api.deletePromptTemplate(saved.id)).items.length, 5);
    await assert.rejects(api.savePromptTemplate({ name: '', text: 'x' }));
    doc = { json: '{broken' };
    await assert.rejects(api.savePromptTemplate({ name: 'a', text: 'b' }));
    assert.equal(doc.json, '{broken');
});

test('restored reply drafts remain eligible for bulk sending', () => {
    const source = fs.readFileSync(path.join(__dirname, '../public/chat-reply.html'), 'utf8');

    assert.match(
        source,
        /ta\.dataset\.lastSaved\s*=.*\n\s*if \(ta\.value\.trim\(\)\) ta\.dataset\.batchSendEligible = '1';/
    );
});

test('bulk sending validates reply targets and reports failed room names', () => {
    const source = fs.readFileSync(path.join(__dirname, '../public/chat-reply.html'), 'utf8');

    assert.match(source, /callApi\("get_reply_refs"/);
    assert.match(source, /replyRefs\[refKey\]\.error/);
    assert.match(source, /failedNames\.push/);
});

test('bulk sending collects reply drafts from every textarea in a selected card', () => {
    const source = fs.readFileSync(path.join(__dirname, '../public/chat-reply.html'), 'utf8');

    assert.match(source, /card\.querySelectorAll\('textarea\[id\^="reply_text_"\]'\)/);
    assert.match(source, /if \(text \|\| files\.length\) targets\.push/);
    assert.match(source, /markReplied\(m\.replyTo\.mid\)/);
});

test('reply panel has a button that copies a Q&A doc for Claude proofreading', () => {
    const source = fs.readFileSync(path.join(__dirname, '../public/chat-reply.html'), 'utf8');

    assert.match(source, /onclick="copyQaDocForClaude\('\$\{key\}', this\)"/);
    assert.match(source, /window\.copyQaDocForClaude\s*= async function\(key, btn\)/);
    assert.match(source, /const QA_DOC_GAS_URL = /);
    assert.match(source, /function buildQaDocForClaude\(m, replyText, customPrompt\)/);
});
