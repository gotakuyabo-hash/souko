const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const s = fs.readFileSync(path.join(__dirname, '../public/checklist.html'), 'utf8');
const cut = (a, b) => s.slice(s.indexOf(a), s.indexOf(b, s.indexOf(a)));
const make = prev => new Function('prev', `
  const clone = o => JSON.parse(JSON.stringify(o));
  const db = null, collection = () => 0, where = () => 0, documentId = () => 0, orderBy = () => 0, limit = () => 0, query = () => 0;
  const getDocs = async () => ({ empty: !prev, docs: prev ? [{ data: () => ({ sections: prev }) }] : [] });
  ${cut('const SECTIONS = [', 'const TOILET_ASSIGNEES')}
  ${cut('const DEFAULTS = {', 'const DEFAULT_SERVICES')}
  ${cut('function normItem(', 'function morningItemLevel')}
  return { normSections, loadTemplate };`)(prev);
const old = {
  morning: [], afternoon: [], peak: [], reflection: [{ type: 'textarea', title: '明日気をつける点', value: '' }],
  noon: [{ type: 'text', title: '遅れ／詰まり', value: '少し遅れ' }],
  evening: [{ type: 'checkbox', title: '受注反映履歴確認', checked: true }, { type: 'amazonBagOrder', title: 'Amazonバッグ発注確認', value: '' }]
};
const types = secs => Object.values(secs).flat().map(i => i.type);

test('翌日の項目に記入欄を引き継がず、チェックとバッグ発注は残す', async () => {
  assert.deepEqual(types(await make(old).loadTemplate('2026-12-23')), ['checkbox', 'amazonBagOrder']);
  assert.ok(!types(await make(null).loadTemplate('2026-12-23')).some(t => t.startsWith('text')));
});
test('過去の記録と、記入済みの内容は消さない', () => {
  const { normSections } = make(null);
  assert.equal(types(normSections(old, '2026-12-21')).filter(t => t.startsWith('text')).length, 2);
  assert.equal(normSections(old, '2026-12-22').noon[0].value, '少し遅れ');
  assert.equal(normSections(old, '2026-12-22').reflection.length, 0);
});
