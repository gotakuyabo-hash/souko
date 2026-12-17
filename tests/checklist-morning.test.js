const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

function loadIsSameMorningDate() {
  const source = fs.readFileSync(path.join(__dirname, '../public/checklist.html'), 'utf8');
  const match = source.match(/function isSameMorningDate\(data, targetDate\) \{[\s\S]*?\n\}/);
  assert.ok(match);

  const context = vm.createContext({ window: {} });
  vm.runInContext(`${match[0]}\nwindow.isSameMorningDate = isSameMorningDate`, context);
  return context.window.isSameMorningDate;
}

function loadMorningHierarchyHelpers() {
  const source = fs.readFileSync(path.join(__dirname, '../public/checklist.html'), 'utf8');
  const levelMatch = source.match(/function morningItemLevel\(item\) \{[\s\S]*?\n\}/);
  const elementLevelMatch = source.match(/function morningElementLevel\(element\) \{[\s\S]*?\n\}/);
  const textMatch = source.match(/function morningItemText\(item\) \{[\s\S]*?\n\}/);
  const flattenMatch = source.match(/function flattenMorningItems\(items, baseLevel = 1, path = 'root'\) \{[\s\S]*?\n\}/);
  const tableMatch = source.match(/function morningTableData\(value\) \{[\s\S]*?\n\}/);
  assert.ok(levelMatch);
  assert.ok(elementLevelMatch);
  assert.ok(textMatch);
  assert.ok(flattenMatch);
  assert.ok(tableMatch);

  const context = vm.createContext({ window: {} });
  vm.runInContext(
    `${levelMatch[0]}\n${elementLevelMatch[0]}\n${textMatch[0]}\n${flattenMatch[0]}\n${tableMatch[0]}\nwindow.helpers = { morningItemLevel, morningElementLevel, flattenMorningItems, morningTableData }`,
    context
  );
  return context.window.helpers;
}

test('morning data accepts 朝礼_YYYYMMDD filename format', () => {
  const isSameMorningDate = loadIsSameMorningDate();

  assert.equal(isSameMorningDate({ title: '朝礼_20261207' }, '2026-12-07'), true);
  assert.equal(isSameMorningDate({ id: '朝礼_20261207' }, '2026-12-07'), true);
  assert.equal(isSameMorningDate({ title: '朝礼_20261208' }, '2026-12-07'), false);
});

test('decision and action item blocks are recognized as tasks', () => {
  const source = fs.readFileSync(path.join(__dirname, '../public/checklist.html'), 'utf8');
  assert.match(source, /決定事項/);
  assert.match(source, /アクション(?:アイテム)?/);
  assert.match(source, /morningTaskKey\(data, 'block'/);
  assert.match(source, /onchange: e => saveMorningTask\(key, e\.target\.checked\)/);
});

test('morning items load nesting levels and nested children', () => {
  const { morningItemLevel, morningElementLevel, flattenMorningItems, morningTableData } = loadMorningHierarchyHelpers();

  assert.equal(morningItemLevel({ level: 2 }), 2);
  assert.equal(morningItemLevel({ nestingLevel: 0 }), 1);
  assert.equal(morningItemLevel({ nestingLevel: 2 }), 3);
  assert.equal(morningItemLevel({ heading: 'HEADING_2' }), 2);
  assert.equal(morningElementLevel({ nestingLevel: 0, level: 0 }), 1);
  assert.equal(morningElementLevel({ nestingLevel: 1, level: 0 }), 2);

  const flattened = flattenMorningItems([
    { text: '親項目', nestingLevel: 0, children: [
      { content: '子項目', nestingLevel: 1 },
      { text: '孫項目', children: [{ body: '孫の子項目' }] }
    ] }
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(flattened.map(({ text, level }) => ({ text, level })))), [
    { text: '親項目', level: 1 },
    { text: '子項目', level: 2 },
    { text: '孫項目', level: 2 },
    { text: '孫の子項目', level: 3 }
  ]);

  assert.deepEqual(JSON.parse(JSON.stringify(morningTableData({
    headers: ['項目', '担当'],
    rows: [['安全確認', '現場']]
  }))), {
    headers: ['項目', '担当'],
    rows: [['安全確認', '現場']]
  });
});

test('morning document elements preserve heading and list indentation', () => {
  const checklist = fs.readFileSync(path.join(__dirname, '../public/checklist.html'), 'utf8');
  const meeting = fs.readFileSync(path.join(__dirname, '../public/meeting.html'), 'utf8');
  const meetingGas = fs.readFileSync(path.join(__dirname, '../meeting-gas/Code.gs'), 'utf8');

  assert.match(checklist, /Array\.isArray\(data\.elements\)/);
  assert.match(checklist, /cache: 'no-store'/);
  assert.match(checklist, /element\.nestingLevel \?\? element\.nesting/);
  assert.match(checklist, /\.morning-list-item\[data-level="1"\]\{padding-left:16px !important\}/);
  assert.match(checklist, /\.morning-list-item\[data-level="2"\]\{padding-left:32px !important\}/);
  assert.match(checklist, /function morningLevelProps\(level\)/);
  assert.match(checklist, /'data-level': String\(value\)/);
  assert.match(checklist, /if \(isNumbered\)/);
  assert.match(checklist, /Math\.min\(morningElementLevel\([\s\S]*?\) - 1, 8\)/);
  assert.match(checklist, /headingLevel/);
  assert.match(meeting, /function getElementNestingLevel\(element\)/);
  assert.match(meeting, /\["leftIndent", "indentStart"\]/);
  assert.match(meeting, /\.tile-body \.paragraph-row\[data-nesting-level="1"\] \{ margin-left:20px; \}/);
  assert.match(meetingGas, /action === "latest_morning"/);
  assert.match(meetingGas, /findLatestMorningDocument/);
  assert.match(meetingGas, /ElementType\.LIST_ITEM/);
  assert.match(meetingGas, /insertListItem/);
  assert.match(meetingGas, /getParagraphIndentLevel/);
  assert.match(meetingGas, /nestingLevel:\s*nestingLevel/);
  assert.doesNotMatch(meetingGas, /indentLevel:\s*nestingLevel/);
  assert.doesNotMatch(meetingGas, /level:\s*nestingLevel\s*\+\s*1/);
});

test('morning loading timeout remains active through JSON parsing', () => {
  const checklist = fs.readFileSync(path.join(__dirname, '../public/checklist.html'), 'utf8');
  const loadMatch = checklist.match(/async function loadMorning\(date\) \{[\s\S]*?\n\}/);

  assert.ok(loadMatch);
  assert.match(loadMatch[0], /let timeoutId = null/);
  assert.match(loadMatch[0], /timeoutId = setTimeout/);
  assert.match(loadMatch[0], /const json = await res\.json\(\)/);
  assert.match(loadMatch[0], /finally \{[\s\S]*if \(timeoutId\) clearTimeout\(timeoutId\)/);
  assert.doesNotMatch(loadMatch[0], /const res = await fetch\([^;]+\);\n\s*clearTimeout\(timeoutId\)/);
});

test('morning and meeting use Google Docs references while chat reply stays unchanged', () => {
  const checklist = fs.readFileSync(path.join(__dirname, '../public/checklist.html'), 'utf8');
  const meeting = fs.readFileSync(path.join(__dirname, '../public/meeting.html'), 'utf8');
  const chatReply = fs.readFileSync(path.join(__dirname, '../public/chat-reply.html'), 'utf8');

  assert.match(checklist, /docs\.google\.com\/document/);
  assert.doesNotMatch(checklist, /Array\.isArray\(data\.rows\)/);
  assert.doesNotMatch(checklist, /MORNING\.sheetUrl|MORNING\.sheetId/);
  assert.doesNotMatch(checklist, /json\.sheetUrl|payload\.sheetUrl|json\.spreadsheetUrl|payload\.spreadsheetUrl/);
  assert.match(meeting, /getQueryDocId/);
  assert.match(meeting, /docs\.google\.com\/document\/d\//);
  assert.match(chatReply, /chat-reply/);
});

test('meeting document rows use compact spacing', () => {
  const meeting = fs.readFileSync(path.join(__dirname, '../public/meeting.html'), 'utf8');
  assert.match(meeting, /\.paragraph-text \{[\s\S]*?line-height:\s*1\.45;/);
  assert.match(meeting, /\.tile-body \{[\s\S]*?gap:\s*4px;/);
  assert.match(meeting, /\.tile-body \.paragraph-row \{[\s\S]*?padding:\s*10px 105px 10px 12px;/);
});
