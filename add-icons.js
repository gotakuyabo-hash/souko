// ポータル（index.html）の絵文字を読んで、各アプリのタブアイコンに入れるスクリプト
// あわせて、各アプリに「ポータルに戻る」ボタン（🏠）をつける
// GitHub Actions でデプロイの直前に実行する（リポジトリのファイル自体は変わりません）
// ポータルで絵文字を変えれば、次のデプロイでタブのアイコンも自動で変わります
//
// 🏠ボタン（2026/11 改良）
//   ・画面の左はしに、小さな「つまみ」として出す（下の角に置くと、各アプリのボタンと重なっていたため）
//   ・つまみは上下に動かせる。動かした位置はアプリごとに端末に覚える（次に開いたときも同じ位置）
//   ・ふだんは半分すけている。指・マウスを乗せると濃くなる。印刷には出ない
//   ・出したくないアプリは <meta name="portal-back" content="off"> を書く
//   ・最初の位置を変えたいアプリは <meta name="portal-back" content="20"> のように、上からの％を書く（ふつうは50＝まん中）
//
// Firebaseのバージョン確認（2026/11 追加）
//   ・アプリによってFirebaseのバージョンが違うと、ここで知らせる（デプロイは止めない）
const fs = require('fs');
const path = require('path');

// 公開フォルダ（firebase.json の hosting.public）を読む。なければ public
let DIR = 'public';
try {
  const h = JSON.parse(fs.readFileSync('firebase.json', 'utf8')).hosting;
  DIR = (Array.isArray(h) ? h[0] : h).public || DIR;
} catch (e) {}

const portal = fs.readFileSync(path.join(DIR, 'index.html'), 'utf8');
const ICONS = {};
// 例： title: "📑 まとまるくん", desc: "…", href: "shipping-format.html"
const re = /title:\s*"([^"\s]+)\s[^"]*"[^}]*?href:\s*"([^"]+\.html)"/g;
let m;
while ((m = re.exec(portal))) ICONS[m[2]] = m[1];

const tag = e => '<link rel="icon" href="data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 100 100%22><text y=%22.9em%22 font-size=%2290%22>' + e + '</text></svg>">';

// 左はしの🏠つまみ。押すとポータルへ。上下に動かせる（位置はアプリごとに覚える）
const BACK = top => `<!--portal-back-->
<a href="/" id="portal-back" draggable="false" title="ポータルに戻る（上下に動かせます）" aria-label="ポータルに戻る" style="--pb-top:${top}%">🏠</a>
<style>
#portal-back{position:fixed;left:0;top:var(--pb-top,50%);transform:translateY(-50%);z-index:2147483000;
  width:26px;height:44px;border-radius:0 10px 10px 0;display:flex;align-items:center;justify-content:center;
  font-size:15px;line-height:1;text-decoration:none;background:rgba(255,255,255,.95);
  border:1px solid #c9d0d8;border-left:0;box-shadow:0 1px 5px rgba(0,0,0,.18);opacity:.5;
  touch-action:none;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none;cursor:pointer;
  transition:opacity .15s,width .15s}
#portal-back:hover,#portal-back:focus-visible,#portal-back.pb-drag{opacity:1;width:38px}
#portal-back.pb-drag{transition:none;cursor:grabbing}
@media print{#portal-back{display:none!important}}
</style>
<script>
(function(){
  var a = document.getElementById('portal-back'); if (!a) return;
  var KEY = 'portal_back_top:' + location.pathname;
  try { var v = localStorage.getItem(KEY); if (v) a.style.setProperty('--pb-top', v); } catch (e) {}
  var down = false, moved = false, y0 = 0, c0 = 0;
  a.addEventListener('pointerdown', function (e) {
    if (e.button) return;
    if (e.pointerType === 'mouse') e.preventDefault();   // マウスでリンクを引っぱる動き（ブラウザの機能）を止める
    down = true; moved = false; y0 = e.clientY;
    var r = a.getBoundingClientRect(); c0 = r.top + r.height / 2;
    try { a.setPointerCapture(e.pointerId); } catch (_) {}
  });
  a.addEventListener('pointermove', function (e) {
    if (!down) return;
    var dy = e.clientY - y0;
    if (!moved && Math.abs(dy) < 6) return;   // 少しのブレはタップとみなす
    moved = true; a.classList.add('pb-drag');
    var h = window.innerHeight, y = Math.min(h - 26, Math.max(26, c0 + dy));
    a.style.setProperty('--pb-top', (Math.round(y / h * 1000) / 10) + '%');
  });
  function up() {
    if (!down) return; down = false; a.classList.remove('pb-drag');
    if (moved) { try { localStorage.setItem(KEY, a.style.getPropertyValue('--pb-top')); } catch (e) {} }
  }
  a.addEventListener('pointerup', up);
  a.addEventListener('pointercancel', up);
  // 動かしたあとの「クリック」ではポータルに移らない
  a.addEventListener('click', function (e) { if (moved) { e.preventDefault(); moved = false; } });
  a.addEventListener('contextmenu', function (e) { e.preventDefault(); });
  a.addEventListener('dragstart', function (e) { e.preventDefault(); });
})();
</script>
<!--/portal-back-->`;

const versions = {};   // Firebaseのバージョン → そのバージョンを使っているファイル

for (const [file, emoji] of Object.entries(ICONS)) {
  if (file === 'index.html') continue; // ポータル自身は除く
  // ポータルのリンク名と実際のファイル名が少し違うとき（chat-reply.html → chatreply.html など）も探す
  const loose = n => n.toLowerCase().replace(/[-_]/g, '');
  const real = fs.existsSync(path.join(DIR, file)) ? file
    : fs.readdirSync(DIR).find(n => loose(n) === loose(file));
  if (!real) { console.log('見つからない：' + file); continue; }
  const p = path.join(DIR, real);
  let s = fs.readFileSync(p, 'utf8');
  if (!/<\/title>/i.test(s)) { console.log('titleがない：' + file); continue; }
  s = s.replace(/^[ \t]*<link rel="icon"[^\n]*\n?/gm, ''); // 古いアイコンの行を消す
  s = s.replace(/<\/title>/i, '</title>\n' + tag(emoji));
  // ポータルに戻るボタン（すでに入っていたら入れ直す）
  s = s.replace(/<!--portal-back-->[\s\S]*?<!--\/portal-back-->\n?/g, '');
  const opt = (s.match(/<meta\s+name=["']portal-back["']\s+content=["']([^"']*)["']/i) || [])[1] || '';
  if (/^off$/i.test(opt.trim())) {
    console.log('OK ' + emoji + ' ' + real + '（🏠なし）');
  } else {
    const top = /^\d{1,2}(\.\d+)?$/.test(opt.trim()) ? Math.min(95, Math.max(5, Number(opt))) : 50;
    if (/<\/body>/i.test(s)) s = s.replace(/<\/body>(?![\s\S]*<\/body>)/i, BACK(top) + '\n</body>');
    else s += '\n' + BACK(top);
    console.log('OK ' + emoji + ' ' + real);
  }
  fs.writeFileSync(p, s);
  (s.match(/firebasejs\/(\d+\.\d+\.\d+)/g) || []).forEach(x => { const v = x.split('/')[1]; (versions[v] = versions[v] || new Set()).add(real); });
}

// Firebaseのバージョンがそろっているか（そろっていなくてもデプロイは続ける）
const vs = Object.keys(versions);
if (vs.length > 1) {
  console.log('\n⚠ Firebaseのバージョンがアプリによって違います（そろえると安心です）');
  vs.forEach(v => console.log('  ' + v + '：' + [...versions[v]].join('、')));
} else if (vs.length === 1) {
  console.log('\nFirebaseのバージョン：' + vs[0] + '（すべてのアプリでそろっています）');
}
