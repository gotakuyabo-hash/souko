const CLOUD_COLLECTION = 'tanaoroshi_results';
const cloudStatus = document.getElementById('firebaseStatus');
const cloudList = document.getElementById('cloudHistoryList');
const sessionLabel = document.getElementById('sessionLabel');
sessionLabel.value = load(KEY_LABEL) || '';
sessionLabel.addEventListener('change', () => save(KEY_LABEL, sessionLabel.value.trim()));

let cloudModulePromise;
async function cloudAccess() {
  const { app, auth } = await getYahooAuth();
  if (!auth.currentUser) throw new Error('Googleログインしてください。');
  if (!cloudModulePromise) {
    cloudModulePromise = import('https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore-lite.js')
      .catch(err => { cloudModulePromise = null; throw err; });
  }
  const fs = await cloudModulePromise;
  return { fs, db: fs.getFirestore(app) };
}

function snapshotPayload() {
  const rows = sorted().map((it, i) => ({
    no: i + 1,
    code: String(it.code),
    name: String(it.name || ''),
    barcode: String(it.barcode || ''),
    loc: String(it.loc || ''),
    total: Number(it.total) || 0,
    avail: Number(it.avail ?? it.total) || 0,
    actual: hasCount(it.code) ? Number(counts[it.code]) : null,
    diff: diffOf(it),
    memo: String(memos[it.code] || '')
  }));
  return {
    label: sessionLabel.value.trim() || items.info || '棚卸結果',
    savedAt: new Date().toISOString(),
    info: items.info || DEFAULT_INFO,
    totalItems: rows.length,
    doneCount: rows.filter(row => row.actual !== null).length,
    shortCount: rows.filter(row => row.diff !== null && row.diff < 0).length,
    overCount: rows.filter(row => row.diff !== null && row.diff > 0).length,
    okCount: rows.filter(row => row.diff === 0).length,
    rows
  };
}

function restoreSnapshot(data, id) {
  const rows = Array.isArray(data.itemsList) && data.itemsList.length ? data.itemsList : data.rows;
  if (!Array.isArray(rows) || !rows.length) throw new Error('商品データがないため読み込めません。');
  const nextCounts = Object.create(null);
  const nextMemos = Object.create(null);
  const seen = new Set();
  const list = rows.map(row => {
    if (!row || typeof row.code !== 'string' || !row.code.trim() || seen.has(row.code)) {
      throw new Error('商品データの品番が不正または重複しています。');
    }
    seen.add(row.code);
    const total = Number(row.total);
    const avail = Number(row.avail ?? row.total);
    if (!Number.isFinite(total) || !Number.isFinite(avail)) throw new Error('在庫数が不正です。');
    const actual = data.counts && typeof data.counts === 'object' && Object.hasOwn(data.counts, row.code)
      ? data.counts[row.code] : row.actual;
    if (actual !== null && actual !== undefined && actual !== '') {
      const count = Number(actual);
      if (!Number.isSafeInteger(count) || count < 0) throw new Error('実数が不正です。');
      nextCounts[row.code] = count;
    }
    const memo = data.memos && typeof data.memos === 'object' && Object.hasOwn(data.memos, row.code)
      ? data.memos[row.code] : row.memo;
    if (memo) nextMemos[row.code] = String(memo);
    return {
      code: row.code, name: String(row.name || ''), barcode: String(row.barcode || ''),
      total, avail, loc: String(row.loc || '')
    };
  });
  return {
    items: { info: String(data.info || `Firestore：${data.label || id}`), list },
    counts: nextCounts, memos: nextMemos,
    meta: { updated: new Date().toISOString(), source: `Firestore：${data.label || id}` },
    label: String(data.label || '')
  };
}

function persistRestoredSnapshot(snapshot) {
  const changes = [
    [KEY_ITEMS, snapshot.items], [KEY_COUNTS, snapshot.counts],
    [KEY_MEMOS, snapshot.memos], [KEY_META, snapshot.meta], [KEY_LABEL, snapshot.label]
  ];
  const backups = [];
  try {
    for (const [key, value] of changes) {
      const previous = localStorage.getItem(key);
      localStorage.setItem(key, JSON.stringify(value));
      backups.push([key, previous]);
    }
  } catch (err) {
    let rollbackFailed = false;
    for (const [key, previous] of backups.reverse()) {
      try {
        if (previous === null) localStorage.removeItem(key);
        else localStorage.setItem(key, previous);
      } catch (rollbackError) {
        console.error('棚卸データの復元に失敗しました。', rollbackError);
        rollbackFailed = true;
      }
    }
    throw new Error(rollbackFailed
      ? '端末への保存と元データの復元に失敗しました。再読込せず、CSV出力で入力内容を退避してください。'
      : '端末への保存に失敗しました。現在の入力は変更していません。');
  }
  items = snapshot.items;
  counts = snapshot.counts;
  memos = snapshot.memos;
  meta = snapshot.meta;
  sessionLabel.value = snapshot.label;
}

async function loadCloudHistory() {
  const { fs, db } = await cloudAccess();
  const q = fs.query(fs.collection(db, CLOUD_COLLECTION), fs.orderBy('savedAt', 'desc'), fs.limit(20));
  const result = await fs.getDocs(q);
  cloudList.replaceChildren();
  if (result.empty) {
    cloudList.textContent = '保存履歴はまだありません。';
    return;
  }
  result.forEach(snap => {
    const data = snap.data();
    const wrap = document.createElement('div');
    wrap.className = 'bg-slate-800/80 border border-slate-700 rounded-lg px-2.5 py-1.5 flex items-center justify-between gap-2';
    const info = document.createElement('div');
    info.className = 'min-w-0';
    const title = document.createElement('div');
    title.className = 'font-bold text-slate-100 truncate';
    title.textContent = data.label || snap.id;
    const detail = document.createElement('div');
    detail.className = 'text-[10px] text-slate-400';
    const date = new Date(data.savedAt);
    const when = Number.isNaN(date.getTime()) ? '' : date.toLocaleString('ja-JP');
    detail.textContent = `${when} ／ 済 ${data.doneCount ?? 0}/${data.totalItems ?? 0} ／ 不足 ${data.shortCount ?? 0} ／ 余り ${data.overCount ?? 0}`;
    info.append(title, detail);
    const actions = document.createElement('div');
    actions.className = 'flex items-center gap-1 shrink-0';
    for (const [action, label, color] of [['load', '読込', 'bg-blue-600'], ['delete', '削除', 'bg-rose-700']]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `${color} text-white text-[11px] font-bold px-2 py-1 rounded`;
      button.dataset.cloudAction = action;
      button.dataset.id = snap.id;
      button.textContent = label;
      actions.appendChild(button);
    }
    wrap.append(info, actions);
    cloudList.appendChild(wrap);
  });
}

let cloudBusy = false;
async function runCloud(operation) {
  if (cloudBusy) return;
  cloudBusy = true;
  try {
    await operation();
  } catch (err) {
    console.error('Firestore操作に失敗しました。', err);
    cloudStatus.textContent = `Firestoreエラー: ${err.message}`;
  } finally {
    cloudBusy = false;
  }
}

async function refreshCloudHistory() {
  cloudStatus.textContent = '履歴を取得中...';
  await loadCloudHistory();
  cloudStatus.textContent = '履歴を更新しました。';
}

async function saveCloudResult() {
  if (!items.list.length) throw new Error('保存対象の商品がありません。');
  const payload = snapshotPayload();
  const { fs, db } = await cloudAccess();
  cloudStatus.textContent = 'Firestoreへ保存中...';
  await fs.addDoc(fs.collection(db, CLOUD_COLLECTION), payload);
  cloudStatus.textContent = `Firestore保存完了（${payload.label} / ${payload.doneCount}/${payload.totalItems}件）`;
  try {
    await loadCloudHistory();
  } catch (err) {
    console.error('履歴の更新に失敗しました。', err);
    cloudStatus.textContent += `。履歴の更新に失敗しました: ${err.message}`;
  }
}

document.getElementById('firebaseLoginBtn').addEventListener('click', () => runCloud(async () => {
  const { auth, authModule } = await getYahooAuth();
  if (!auth.currentUser) await authModule.signInWithPopup(auth, new authModule.GoogleAuthProvider());
  await refreshCloudHistory();
}));
document.getElementById('saveFirebaseBtn').addEventListener('click', () => {
  setView('result');
  runCloud(saveCloudResult);
});
document.getElementById('saveResultFirebaseBtn').addEventListener('click', () => runCloud(saveCloudResult));
document.getElementById('refreshCloudListBtn').addEventListener('click', () => runCloud(refreshCloudHistory));
document.querySelector('.view-btn[data-view="result"]').addEventListener('click', () => runCloud(refreshCloudHistory));
cloudList.addEventListener('click', e => {
  const button = e.target.closest('button[data-cloud-action]');
  if (!button) return;
  runCloud(async () => {
    const { fs, db } = await cloudAccess();
    const ref = fs.doc(db, CLOUD_COLLECTION, button.dataset.id);
    if (button.dataset.cloudAction === 'delete') {
      if (!confirm('この保存履歴をFirestoreから削除しますか？')) return;
      await fs.deleteDoc(ref);
      cloudStatus.textContent = '削除しました。';
      try { await loadCloudHistory(); }
      catch (err) { cloudStatus.textContent += ` 履歴の更新に失敗しました: ${err.message}`; }
      return;
    }
    const snap = await fs.getDoc(ref);
    if (!snap.exists()) throw new Error('保存履歴が見つかりません。');
    const data = snap.data();
    const snapshot = restoreSnapshot(data, snap.id);
    if (!confirm(`Firestoreの棚卸結果「${snapshot.label || snap.id}」をこの端末に読み込みますか？\n現在の入力内容は上書きされます。`)) return;
    persistRestoredSnapshot(snapshot);
    filter = 'all';
    document.getElementById('search').value = '';
    render();
    renderResult();
    cloudStatus.textContent = `読み込み完了: ${snapshot.label || snap.id}`;
  });
});
