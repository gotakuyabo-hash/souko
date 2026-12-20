const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('edited prompt templates verify localStorage writes and save on close', () => {
    const source = fs.readFileSync(path.join(__dirname, '../public/chat-reply.html'), 'utf8');

    assert.match(source, /localStorage\.setItem\(PROMPT_TEMPLATES_KEY,\s*serialized\)/);
    assert.match(source, /localStorage\.getItem\(PROMPT_TEMPLATES_KEY\)\s*!==\s*serialized/);
    assert.match(source, /window\.closePromptTemplates\s*= function\(\)\s*\{/);
    assert.match(source, /if\s*\(!saveAllPromptTemplates\(\)\)\s*return;/);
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
