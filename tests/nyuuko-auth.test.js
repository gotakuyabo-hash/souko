const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('stock entry page uses the Firebase auth domain', () => {
  const source = fs.readFileSync(path.join(__dirname, '../public/nyuuko.html'), 'utf8');

  assert.match(source, /location\.hostname === "souko-2de57\.web\.app"/);
  assert.match(source, /https:\/\/souko-2de57\.firebaseapp\.com/);
  assert.match(source, /auth\.getRedirectResult\(\)/);
});

test('stock entry API calls refresh the ID token after 401', () => {
  const source = fs.readFileSync(path.join(__dirname, '../public/nyuuko.html'), 'utf8');

  assert.match(source, /res\.status !== 401/);
  assert.match(source, /currentUser\.getIdToken\(true\)/);
});
