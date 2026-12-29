import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getFirestore, collection, doc, getDoc, getDocs, setDoc, deleteDoc, writeBatch, query, orderBy, limit, arrayUnion, where, onSnapshot, deleteField, runTransaction, documentId, getDocsFromServer, getCountFromServer } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { getAuth, GoogleAuthProvider, signInWithPopup, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
// 品名・記事の欄から受注番号を取り出す：「No:受注番号」は短くても記号（#など）があってもそのまま（例：No:#1163）。それ以外は欄まるごとが番号のときだけ
// 送り状の照合キー：中身は ship-keys.js（まとまるくん・USくん・梱包くん・依頼くんで共通）
const segOrderNo = t => ShipKeys.segOrderNo(t);


const firebaseConfig = {
  apiKey: "AIzaSyAFeCMbCRN0Rj3dKnLu25Nw6f_M0RG_wg0",
  authDomain: "souko-2de57.firebaseapp.com",
  projectId: "souko-2de57",
  storageBucket: "souko-2de57.firebasestorage.app"
};
const app = initializeApp(firebaseConfig);
const db = getFirestore(app);

// 送り状を確認する（英語住所・送り状種類）の状態
var addrEdits = new Map();      // 受注番号 → 画面で直した住所（CSVにだけ使う）
var addrChecked = new Set();    // 確認済みにした受注番号
var typeOverrides = new Map();  // 受注番号 → 送り状種類（画面で変えたもの）
var enOpen = false;
var zipTownCache = new Map();   // 郵便番号 → 町名までの住所（zipcloud）。見つからない番号は null
var zipPending = new Set(), zipFailed = new Set();

/* =========================================================
   日次報告チェックリスト（checklist.html）の出荷件数へ自動で足す（共通部品）
   - setCounts：その日の件数をそのまま入れる（アプリ側で数え直せるとき）
   - addOrders：その日に出荷した注文番号を貯めて、重複を除いた数を入れる
   保存先：shukka_records/{日付} の _meta.auto.{データID}
           （チェックリストで足す先を選んだサービスは「手入力＋自動」の合計になる）
   ========================================================= */
// 出荷件数の自動加算：中身は shukka-auto.js（まとまるくん・梱包くん・ラザダくん・分割くん・USくんで共通）
const shukkaAuto = (typeof ShukkaAuto !== 'undefined' && ShukkaAuto.create)
  ? ShukkaAuto.create({ getDb: () => db, fsUrl: 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js' })
  : null;

// 共通ファイル・ライブラリが読み込めているか確かめ、足りないときは画面の上に出す
function checkRequiredScripts() {
  const need = [
    ['ShipKeys', 'ship-keys.js', '佐川CSV・出荷通知の照合'],
    ['ShukkaAuto', 'shukka-auto.js', 'チェックリストの出荷件数'],
    ['MasterCache', 'shipping-format-master.js', '商品マスタの読み取りを減らす機能（ないときは毎回全件を読みます）'],
    ['ZaicoCache', 'zaico-cache.js', 'zaicoの在庫の写し（ないときはzaicoから直接読みます）'],
    ['AddressCheck', 'address-check.js', '英語住所の変換・住所の確認'],
    ['IssuedCsv', 'issued-csv.js', '発行済みデータの保存'],
    ['Encoding', 'encoding-japanese（ライブラリ）', '送り状CSVの書き出し'],
    ['qrcode', 'qrcode-generator（ライブラリ）', '検品シートのQR']
  ];
  const missing = need.filter(([g]) => typeof window[g] === 'undefined');
  if (!missing.length) return;
  console.warn('読み込めていないファイル', missing);
  const el = document.createElement('div');
  el.style.cssText = 'position:sticky;top:0;z-index:9999;background:#fdecea;color:#a93226;border-bottom:2px solid #c0392b;padding:8px 12px;font-size:13px;font-weight:700';
  el.innerHTML = '⚠ 次のファイルを読み込めませんでした（HTMLと同じフォルダにあるか、読み込む順番を確認してください）：<br>'
    + missing.map(([, f, use]) => `・${escapeHtml(f)}（${escapeHtml(use)}が使えません）`).join('<br>');
  document.body.prepend(el);
}

// 送り状CSVを出力した注文を、今日の出荷としてショップごとに数える（同じ注文は何回出力しても1件）
async function registerShukka(orderNos) {
  if (!orderNos.length) return;
  if (!shukkaAuto) { toast('shukka-auto.js がないため、チェックリストの出荷件数を足せませんでした'); return; }
  const shopMap = getOrderShopMap();
  const byShop = new Map();
  orderNos.forEach(no => { const shop = String(shopMap.get(no) || '').trim(); if (!byShop.has(shop)) byShop.set(shop, []); byShop.get(shop).push(no); });
  const d = new Date(), date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  try {
    const res = [];
    for (const [shop, nos] of byShop) {
      const key = shop ? 'mm_' + shop.replace(/[^\w\u3040-\u30ff\u3400-\u9fff]/g, '').slice(0, 40) + '_' + (function (str) { let h = 5381; for (const ch of str) h = ((h << 5) + h + ch.codePointAt(0)) >>> 0; return h.toString(36); })(shop) : 'mm__noshop';
      res.push(...await shukkaAuto.addOrders(key, 'まとまるくん ' + (shop || '（ショップなし）'), date, nos));
    }
    console.info(shukkaAuto.describe(res));
  } catch (e) {
    console.warn(e);
    toast('チェックリストの出荷件数を更新できませんでした');
  }
}
// 冷凍の件数をチェックリストに出す（settings/frozen_shipments に 日付 → 冷凍の受注番号 を貯める。同じ注文を何回出力しても1件）
async function registerFrozen(orderNos, date) {
  const d = new Date();
  date = date || `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const day = { at: new Date().toISOString() };
  const nos = [...new Set(orderNos)].filter(Boolean);
  if (nos.length) day.orders = arrayUnion(...nos);
  try { await setDoc(doc(db, 'settings', 'frozen_shipments'), { [date]: day }, { merge: true }); return true; }
  catch (e) { console.warn(e); toast('チェックリストの冷凍件数を更新できませんでした'); return false; }
}
// 発行済みCSV（B2・e飛伝）の冷凍の送り状を、チェックリストの冷凍件数に足す（あとから冷凍で作り直した送り状も入る）
//   受注番号は、読み込んである受注CSVの番号に合わせる（送り状CSVを出したときの記録と二重に数えないため）
async function registerFrozenFromIssued(rows) {
  const frozen = rows.filter(r => r.frozen);
  if (!frozen.length) return 0;
  const orderNos = new Set();
  try { getAllOrderRows().forEach(r => { const n = cleanOrderNoNormalized(r[COL.ORDER]); if (n) orderNos.add(n); }); } catch (e) { /* 受注CSVなし */ }
  const byDate = new Map();
  frozen.forEach(r => {
    const cands = [r.orderNo, r.managementNo, ...(r.texts || []).map(t => ShipKeys.segOrderNo(t))].map(cleanOrderNoNormalized).filter(Boolean);
    const no = cands.find(c => orderNos.has(c)) || cands[0] || ('TRK' + r.tracking);
    const date = r.date || rbYmd();
    if (!byDate.has(date)) byDate.set(date, []);
    byDate.get(date).push(no);
  });
  let n = 0;
  for (const [date, nos] of byDate) if (await registerFrozen(nos, date)) n += new Set(nos).size;
  return n;
}
const URL_CREATE_SHIPMENT = "https://asia-northeast1-souko-2de57.cloudfunctions.net/apiCreateZaicoShipment";
const URL_LIST_ZAICO_INVENTORIES = "https://asia-northeast1-souko-2de57.cloudfunctions.net/apiListZaicoInventories";
// zaicoの関数はログインした人だけ使える。ログインのしるし（IDトークン）を付けて送る
async function zaicoIdTokenOrEmpty() { try { return await zaicoIdToken(); } catch (e) { return ''; } }
async function zaicoIdToken() {
  const u = getAuth(app).currentUser;
  if (!u) throw new Error('ログインしていないため、zaicoにつなげません。ログインしてから、もう一度お試しください');
  return u.getIdToken();
}
// 出庫指示の伝票を packProgress/{日付} に控える（梱包くんが、その日の梱包が全部終わったとき「出庫済み」にする）
async function recordZaicoSlip(data) {
  const id = String((data && data.packingSlipId) || '').trim();
  if (!id) { console.warn('zaicoの伝票IDが返っていないため、梱包くんでの自動「出庫済み」はできません'); return false; }
  const d0 = new Date(), day = `${d0.getFullYear()}-${String(d0.getMonth() + 1).padStart(2, '0')}-${String(d0.getDate()).padStart(2, '0')}`;
  try {
    await setDoc(doc(db, 'packProgress', day), { date: day, zaicoSlips: { [id]: { id, slipNum: String(data.slipNum || ''), at: d0.toISOString(), completedAt: '' } } }, { merge: true });
    return true;
  } catch (e) { console.warn('zaico伝票の記録', e); return false; }
}
// 検品シートのQRを読んだときに開く梱包チェックページ（Firebase Hostingに置いた pack.html）
const PACK_URL = "https://souko-2de57.web.app/pack.html";

// 受注CSVの列番号（0始まり）
const COL = { SHOP: 3, ORDER: 5, KOBAN: 6, NAME_ALT: 14, MEMO: 27, SKU: 30, ITEM: 31, QTY: 34, NAME: 40, PREF: 43 /* AR列 */ };

const loose = v => String(v || '')
  .normalize('NFKC')
  .replace(/[！-～]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
  .replace(/[^0-9A-Z]/gi, '')
  .toUpperCase();

function findOrderIdHeaderIndex(header) {
  return (header || []).findIndex(h => {
    const s = String(h || '').replace(/[　\s]/g, '').replace(/ＩＤ/gi, 'ID');
    return /受注.*ID/i.test(s);
  });
}

function getOrderIdForOrderNo(orderNo) {
  const normalizedNo = cleanOrderNoNormalized(orderNo);
  if (!normalizedNo) return '';
  for (const file of uploadedFiles.filter(f => f.type === 'order')) {
    const idIndex = findOrderIdHeaderIndex(file.header);
    if (idIndex < 0) continue;
    const row = (file.rows || []).find(r =>
      r && cleanOrderNoNormalized(r[COL.ORDER]) === normalizedNo
    );
    if (row) {
      const id = normText(row[idIndex]);
      if (id) return id;
    }
  }
  return '';
}

function findOrderDateHeaderIndex(header) {
  for (let i = 0; i < (header || []).length; i++) {
    const s = String(header[i] || '').replace(/[　\s]/g, '');
    if (/^(受注|注文|オーダー)(受付)?(日時|日付|時間)$/.test(s)) return i;
    if (/(受注|注文|オーダー).*(日時|日付)/.test(s)) return i;
  }
  return -1;
}

function getOrderDateIndexForRow(row) {
  for (const file of uploadedFiles.filter(f => f.type === 'order')) {
    if ((file.rows || []).includes(row)) {
      return findOrderDateHeaderIndex(file.header);
    }
  }
  return -1;
}

function parseOrderDateMs(value) {
  const s = String(value || '').trim();
  if (!s) return null;
  let m = s.match(/(20\d{2})[\/\-年](\d{1,2})[\/\-月]?(\d{1,2})日?\s*(\d{1,2})?[:時]?(\d{1,2})?/);
  if (m) {
    const y = Number(m[1]), mo = Number(m[2]) - 1, d = Number(m[3]);
    const h = m[4] ? Number(m[4]) : 0, mi = m[5] ? Number(m[5]) : 0;
    const ms = new Date(y, mo, d, h, mi, 0).getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  const ms = Date.parse(s.replace(/\//g, '-'));
  return Number.isFinite(ms) ? ms : null;
}

function getOrderDateText(row) {
  const idx = getOrderDateIndexForRow(row);
  if (idx < 0) return '';
  return String(row[idx] || '').trim();
}

function getOrderDateMs(row) {
  const idx = getOrderDateIndexForRow(row);
  if (idx < 0) return null;
  return parseOrderDateMs(row[idx]);
}

let uploadedFiles = [];
let pickGroups = [];        // バーコード単位でまとめたピック行
let masterMapCache = null;  // 商品マスタ（SKU → マスタ）。ピック数算出か検品シート印刷で1回だけ読む
let masterMapCacheAt = 0;   // 商品マスタを読んだ時刻（直前に読んだものは読み直さない）
const MASTER_FRESH_MS = 2 * 60 * 1000;
// 商品マスタの読み取り：中身は shipping-format-master.js（端末に保存した分＋変わった分だけ読む）
const masterCol = () => collection(db, 'product_masters');
const masterRows = snap => snap.docs.map(d => [d.id, d.data()]);
const masterCache = typeof MasterCache !== 'undefined' ? MasterCache.create({
  readAll: async () => masterRows(await getDocsFromServer(masterCol())),
  readSince: async since => masterRows(await getDocsFromServer(query(masterCol(), where('updatedAt', '>', since)))),
  count: async () => (await getCountFromServer(masterCol())).data().count
}) : null;
async function loadMasterMap(force) {
  masterMapCache = masterCache ? await masterCache.load(force) : new Map(masterRows(await getDocs(masterCol())));
  masterMapCacheAt = Date.now();
  return masterMapCache;
}
let pickMeta = null;
let pickStale = false;
let dataLoadGeneration = 0;
let stockAllocationReady = false;
let stockAllocationStale = true;
let stockAllocationPromise = null;
let stockAllocationVersion = 0;
let stockHoldSet = new Set();
let stockHoldAlerts = [];
let shipCancelSet = new Set();
const activeActionLocks = new Set();
let pickSort = { col: 'shelfNumber', asc: true };
let pickFilterIssues = false;
let orderSortState = { col: 'standard', asc: true };
let masterItemsCache = [];
let masterRendered = [];
let draggedIndex = null;

window.addEventListener('DOMContentLoaded', () => {
  initDropZone();
  initBulkDrop();
  initCustomerNameStorage();
  initOkiSettings();
  initAddrSetting();
  updateAccumulatedData(false);
  // 商品マスタ・コックピット依頼は、ログインできたとき（onAuthStateChanged）に1回だけ読む
  initCwSender();
  checkRequiredScripts();
});

/* ---------- 共通 ---------- */
function escapeHtml(str) {
  if (str === undefined || str === null) return '';
  return String(str).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}
let toastTimer = null;
function toast(msg) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
}

function initCustomerNameStorage() {
  const inputEl = document.getElementById('customerNameInput');
  if (!inputEl) return;
  let saved = null;
  try { saved = localStorage.getItem('zaico_customer_name'); } catch (e) {}
  inputEl.value = saved !== null ? saved : "自己配";
  inputEl.addEventListener('input', () => {
    try { localStorage.setItem('zaico_customer_name', inputEl.value); } catch (e) {}
  });
}

window.switchTab = (tabId) => {
  document.querySelectorAll('.tab-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === tabId));
  document.querySelectorAll('.tab-content').forEach(c => c.classList.toggle('active', c.id === tabId));
  if (tabId === 'masterTab') loadMasterItems();
  if (tabId === 'zaicoLogTab') loadZaicoLogs();
};

/* ---------- CSV読み込み ---------- */
function initDropZone() {
  const dropZone = document.getElementById('dropZone');
  const fileInput = document.getElementById('fileInput');
  dropZone.addEventListener('click', () => fileInput.click());
  dropZone.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } });
  ['dragenter', 'dragover'].forEach(ev => dropZone.addEventListener(ev, (e) => { e.preventDefault(); e.stopPropagation(); dropZone.classList.add('is-over'); }));
  ['dragleave', 'drop'].forEach(ev => dropZone.addEventListener(ev, (e) => { e.preventDefault(); e.stopPropagation(); dropZone.classList.remove('is-over'); }));
  dropZone.addEventListener('drop', (e) => { if (e.dataTransfer.files.length > 0) handleFiles(e.dataTransfer.files); });
  fileInput.addEventListener('change', (e) => { if (e.target.files.length > 0) handleFiles(e.target.files); });
}

function handleFiles(files) {
  const generation = dataLoadGeneration;
  Array.from(files).forEach(file => {
    const reader = new FileReader();
    reader.onload = function (e) {
      if (generation !== dataLoadGeneration) return;
      const buffer = e.target.result;
      let text = '';
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(buffer); }
      catch (err) { text = new TextDecoder('shift_jis').decode(buffer); }

      const rows = parseRobustCSV(text);
      if (rows.length > 0) {
        const sampleStr = rows.slice(0, 5).map(r => r.join(',')).join('\n');
        const type = getFileType(file.name, sampleStr);
        let headerRow = [];
        let dataStartIndex = 0;

        if (type !== 'yamato') {
          for (let i = 0; i < Math.min(rows.length, 5); i++) {
            if (rows[i].length > 5 && rows[i].some(c => ['受注番号', '受注ID', 'e飛伝', '氏名', '店舗'].some(k => String(c).includes(k)))) {
              headerRow = rows[i]; dataStartIndex = i + 1; break;
            }
          }
          if (headerRow.length === 0) { headerRow = rows[0]; dataStartIndex = 1; }
        }

        const fileRows = rows.slice(dataStartIndex).filter(r => r && r.length > 5 && r.some(c => String(c).trim() !== ''));
        const added = {
          id: Date.now().toString(36) + Math.random().toString(36).slice(2),
          name: file.name, type, header: headerRow, rows: fileRows
        };
        uploadedFiles.push(added);
        if (type === 'order' && typeof rbKeep === 'function') rbKeep(added);   // 出荷通知CSV用に、このブラウザに残す
      }
      updateAccumulatedData(true);
    };
    reader.readAsArrayBuffer(file);
  });
  document.getElementById('fileInput').value = '';
}

function getFileType(fileName, sampleStr) {
  const lower = fileName.toLowerCase();
  if (lower.includes('sagawa') || lower.includes('ehiden') || lower.includes('佐川')) return 'sagawa';
  if (lower.includes('order') || lower.includes('受注') || lower.includes('納品書')) return 'order';
  if (lower.includes('yamato') || lower.includes('ヤマト') || lower.includes('b2') || lower.includes('クロネコ') || lower.includes('送り状')) return 'yamato';
  if (sampleStr.includes('お届け先コード') || sampleStr.includes('e飛伝') || sampleStr.includes('お客様管理番号')) return 'sagawa';
  if (sampleStr.includes('受注番号') || sampleStr.includes('受注ID') || sampleStr.includes('店舗名')) return 'order';
  return 'yamato';
}

window.removeFile = (fileId) => {
  uploadedFiles = uploadedFiles.filter(f => f.id !== fileId);
  updateAccumulatedData(true);
};

window.resetAllData = () => {
  if (!confirm("読み込んだCSVとピックリストをすべてリセットしますか？\n（商品マスタは消えません）")) return;
  dataLoadGeneration++;
  if (autoPickTimer) {
    clearTimeout(autoPickTimer);
    autoPickTimer = null;
  }
  autoPickPending = false;
  uploadedFiles = [];
  pickGroups = []; pickMeta = null; pickStale = false;
  masterMapCache = null;
  masterRendered = [];
  rbCloudCache = null;
  invalidateStockAllocation();
  orderSortState = { col: 'standard', asc: true };
  addrEdits.clear();
  addrChecked.clear();
  typeOverrides.clear();
  enOpen = false;
  zipPending.clear();
  zipFailed.clear();
  const fileInput = document.getElementById('fileInput');
  if (fileInput) fileInput.value = '';
  const bulkPaste = document.getElementById('bulkPaste');
  if (bulkPaste) bulkPaste.value = '';
  const bulkPreview = document.getElementById('bulkPreviewArea');
  if (bulkPreview) bulkPreview.innerHTML = '';
  if (typeof window.clearBulk === 'function') window.clearBulk();
  const orderArea = document.getElementById('orderArea');
  const orderEmpty = document.getElementById('orderEmpty');
  if (orderArea) orderArea.classList.add('hidden');
  if (orderEmpty) orderEmpty.classList.remove('hidden');
  const enBlock = document.getElementById('enBlock');
  const jpBlock = document.getElementById('jpBlock');
  const checkEmpty = document.getElementById('checkEmpty');
  if (enBlock) { enBlock.innerHTML = ''; enBlock.classList.add('hidden'); }
  if (jpBlock) { jpBlock.innerHTML = ''; jpBlock.classList.add('hidden'); }
  if (checkEmpty) checkEmpty.classList.remove('hidden');
   const zaicoNextNote = document.getElementById('zaicoNextNote');
  if (zaicoNextNote) zaicoNextNote.innerHTML = '';
  updateAccumulatedData(false);
  toast('リセットしました');
};

function getAllOrderRows() { return uploadedFiles.filter(f => f.type === 'order').flatMap(f => f.rows); }
function getAllYamatoRows() { return uploadedFiles.filter(f => f.type === 'yamato').flatMap(f => f.rows); }
function getAllSagawaRows() { return uploadedFiles.filter(f => f.type === 'sagawa').flatMap(f => f.rows); }

async function loadShipCancelSet(force = false) {
  if (!issuedUser || (!force && shipCancelSet.size > 0)) return;
  try {
    const snap = await getDoc(doc(db, 'settings', 'ship_cancels'));
    const keys = (snap.exists() && snap.data().keys) || {};
    const next = new Set();
    Object.entries(keys).forEach(([key, value]) => {
      [key, value && (value.orderNo || value.word)].forEach(raw => {
        const normalized = cleanOrderNoNormalized(raw);
        if (normalized) next.add(normalized);
      });
    });
    shipCancelSet = next;
  } catch (e) {
    console.warn('キャンセル済み受注番号を読み込めませんでした:', e);
  }
}

function isOrderCanceled(orderNo) {
  const normalized = cleanOrderNoNormalized(orderNo);
  return !!normalized && shipCancelSet.has(normalized);
}

function isOrderExcluded(orderNo) {
  const normalized = cleanOrderNoNormalized(orderNo);
  return !!normalized && (stockHoldSet.has(normalized) || shipCancelSet.has(normalized));
}

async function updateAccumulatedData(dataChanged) {
  if (dataChanged) await loadShipCancelSet(true);
  if (dataChanged && pickGroups.length > 0) pickStale = true;
  if (dataChanged) invalidateStockAllocation();
  if (dataChanged) scheduleAutoPick();
  applyOrderSort();
  renderSources();
  renderOrderSection();
  updateButtons();
  renderPickSection();
  if (typeof rbRenderInfo === 'function') rbRenderInfo();
}

function renderSources() {
  const defs = [
    { type: 'order', label: '受注CSV', unit: '行' },
    { type: 'yamato', label: 'ヤマトCSV', unit: '件' },
    { type: 'sagawa', label: '佐川CSV', unit: '件' }
  ];
  let html = '';
  defs.forEach(d => {
    const files = uploadedFiles.filter(f => f.type === d.type);
    const count = files.reduce((s, f) => s + f.rows.length, 0);
    html += `<div class="src ${d.type} ${files.length ? 'loaded' : ''}">
      <div class="src-head"><span>${d.label}</span>
        <span class="src-count">${files.length ? `${count}${d.unit}` : '<span class="empty">未読み込み</span>'}</span></div>`;
    if (files.length) {
      html += `<div class="src-files">` + files.map(f =>
        `<div class="file-chip"><span>${escapeHtml(f.name)}（${f.rows.length}${d.unit}）</span><button onclick="removeFile('${f.id}')">外す</button></div>`
      ).join('') + `</div>`;
    }
    html += `</div>`;
  });
  document.getElementById('sourceList').innerHTML = html;
}

function updateButtons() {
  const orders = getAllOrderRows();
  const hasOrder = orders.length > 0;
  const yCount = getAllYamatoRows().length;
  const sCount = getAllSagawaRows().length;
  const orderCount = getOrderUniqueIds().size;
  const okiCount = getOkinawaOrderNos().size;

  setBtn('printBtn', hasOrder, 'printHint', hasOrder ? `${orderCount}件` : '受注CSVが必要です');
  const okiOn = getOkiSettings().enabled;
  const okiConvertible = okiOn && sCount > 0 && okiCount > 0;
  let yHint = '受注CSVが必要です';
  if (hasOrder) {
    if (!yCount && !okiConvertible) yHint = 'ヤマトCSVが必要です';
    else yHint = [yCount ? `元データ ${yCount}件` : '', okiConvertible ? `沖縄 ${okiCount}件を含む` : ''].filter(Boolean).join('・');
  }
  setBtn('yamatoBtn', hasOrder && (yCount > 0 || okiConvertible), 'yamatoHint', yHint);
  setBtn('ehidenBtn', hasOrder && sCount > 0, 'sagawaHint', !hasOrder ? '受注CSVが必要です' : (!sCount ? '佐川CSVが必要です' : (okiOn && okiCount ? `沖縄 ${okiCount}件はヤマトへ` : '')));
  const canSend = pickGroups.length > 0 && !pickStale;
  let zaicoHint = 'ピック数を計算しています…';
  if (!hasOrder) zaicoHint = '受注CSVが必要です';
  else if (canSend) zaicoHint = `${pickGroups.filter(g => g.barcode && g.shelfNumber).length}明細`;
  else if (!activeActionLocks.has('calcPickBtn') && !pickGroups.length && !pickMeta) zaicoHint = 'ピック数を再計算してください';
  else if (pickMeta && !pickStale && !pickGroups.length && !activeActionLocks.has('calcPickBtn')) zaicoHint = 'ピック対象がありません';
  setBtn('zaicoBtn', canSend, 'zaicoHint', zaicoHint);
}
function setBtn(id, enabled, hintId, hint) {
  const button = document.getElementById(id);
  const hintElement = document.getElementById(hintId);
  if (button) button.disabled = !enabled;
  if (hintElement) hintElement.textContent = hint || '';
}

/* ---------- 受注確認 ---------- */
function isOkinawaFromOrderRow(r) {
  const v = String(r && r[COL.PREF] !== undefined ? r[COL.PREF] : '').toLowerCase();
  return v.includes('沖縄') || v.includes('おきなわ') || v.includes('okinawa');
}
function getOkinawaOrderNos() {
  const set = new Set();
  getAllOrderRows().forEach(r => {
    if (isOkinawaFromOrderRow(r)) { const n = cleanOrderNoNormalized(r[COL.ORDER]); if (n) set.add(n); }
  });
  // 佐川CSVの郵便番号が沖縄（AR列が空欄・英語でも拾えるように）
  const ids = getOrderUniqueIds();
  getAllSagawaRows().forEach(r => {
    const info = lookupZip(r[SG.ZIP]);
    if (!info || info.pref !== '沖縄県') return;
    for (const c of r) { const n = cleanOrderNoNormalized(c); if (n && ids.has(n)) { set.add(n); break; } }
  });
  return set;
}
// 受注番号（正規化済み）→ 画面表示用の受注番号
function orderLabel(n) {
  const r = getAllOrderRows().find(row => cleanOrderNoNormalized(row[COL.ORDER]) === n);
  return r ? String(r[COL.ORDER]) : n;
}
// 受注ごとに、ヤマト・佐川どちらの送り状データがあるか
function getShipDataCoverage() {
  const ids = getOrderUniqueIds();
  ids.forEach(n => { if (isOrderCanceled(n)) ids.delete(n); });
  const yRows = getAllYamatoRows(), sRows = getAllSagawaRows();
  const okiOn = getOkiSettings().enabled;
  const oki = getOkinawaOrderNos();
  const collect = (rows) => {
    const set = new Set();
    rows.forEach(r => { for (const c of r) { const n = cleanOrderNoNormalized(c); if (n && ids.has(n)) { set.add(n); break; } } });
    return set;
  };
  const inY = collect(yRows), inS = collect(sRows);
  const missing = [], both = [];
  ids.forEach(n => {
    const y = inY.has(n), sg = inS.has(n);
    if (!y && !sg) missing.push(n);
    // 沖縄設定ONなら佐川側は除外されるので重複にならない
    else if (y && sg && !(okiOn && oki.has(n))) both.push(n);
  });
  return { missing, both, hasShipData: yRows.length + sRows.length > 0 };
}
function coverageWarnLines() {
  const cov = getShipDataCoverage();
  const lines = [];
  if (cov.missing.length) lines.push(`送り状データが見つからない受注 ${cov.missing.length}件（ヤマト・佐川どちらにも出ていません）：\n${cov.missing.slice(0, 20).map(n => '・' + orderLabel(n)).join('\n')}${cov.missing.length > 20 ? `\n ほか${cov.missing.length - 20}件` : ''}`);
  if (cov.both.length) lines.push(`ヤマト・佐川の両方にある受注 ${cov.both.length}件（二重に送り状が出ます）：\n${cov.both.slice(0, 20).map(n => '・' + orderLabel(n)).join('\n')}${cov.both.length > 20 ? `\n ほか${cov.both.length - 20}件` : ''}`);
  return lines;
}
function getOrderUniqueIds() {
  const set = new Set();
  getAllOrderRows().forEach(r => { const n = cleanOrderNoNormalized(r[COL.ORDER]); if (n) set.add(n); });
  return set;
}

// 検品シートと送り状で共通の並び順
// ① 通常配送 ② ネコポス ③ 冷凍。各グループ内はショップ名順
const NEKOPOS_TYPES = new Set(['7', 'A']); // ヤマトB2の送り状種類：ネコポス（クロネコゆうパケット）
const KIND_RANK = { other: 0, nekopos: 1, frozen: 2 };
function getOrderKindMap() {
  const map = new Map();
  getAllYamatoRows().forEach(r => {
    const type = String(r[1] || '').trim().toUpperCase();
    const isFrozen = String(r[B2.COOL] || '').trim() === '1';
    r.forEach(c => {
      const n = cleanOrderNoNormalized(c);
      if (!n) return;
      if (isFrozen) map.set(n, 'frozen');
      else if (!map.has(n) && /^[0-9A-Z]$/.test(type)) map.set(n, NEKOPOS_TYPES.has(type) ? 'nekopos' : 'other');
    });
  });
  getAllSagawaRows().forEach(r => {
    if (String(r[SG.COOL] || '').trim() !== '003') return;
    r.forEach(c => {
      const n = cleanOrderNoNormalized(c);
      if (n) map.set(n, 'frozen');
    });
  });
  // 送り状種類を画面で変えた注文・沖縄宛てをネコポスで出す注文も、ネコポスとしてまとめる
  const oki = getOkiSettings();
  if (oki.enabled && oki.invoiceType === 'A') getOkinawaOrderNos().forEach(n => { if (map.get(n) !== 'frozen' && !map.has(n)) map.set(n, 'nekopos'); });
  typeOverrides.forEach((t, n) => {
    if (map.get(n) !== 'frozen') map.set(n, NEKOPOS_TYPES.has(t) ? 'nekopos' : 'other');
  });
  return map;
}

const SHIP_TYPE_NAMES = {
  'A': 'ネコポス',
  '7': 'ネコポス（ゆうパケット）',
  '0': '宅急便',
  '8': '宅急便コンパクト',
  '2': 'コレクト',
  '3': 'クロネコゆうメール',
  '4': 'タイム',
  '5': '着払い',
  '6': '発払い（複数口）',
  '9': 'コンパクトコレクト',
  'SAGAWA': '佐川'
};
const SHIP_TYPE_RANK = {
  'A': 10, '7': 11,
  '0': 20, '8': 21, '1': 22, '9': 23, '2': 24, '3': 25, '4': 26, '5': 27, '6': 28,
  'SAGAWA': 30
};

function getOrderShipTypeMap() {
  const map = new Map();
  const ids = getOrderUniqueIds();
  const yTemplate = getAllYamatoRows().find(r => /^[0-9A-Z]$/.test(String(r[1] || '').trim())) || null;
  getAllYamatoRows().forEach(r => {
    const rawType = String(r[B2.TYPE] || '').trim().toUpperCase();
    const type = /^[0-9A-Z]$/.test(rawType) ? rawType : '';
    r.forEach(c => {
      const n = cleanOrderNoNormalized(c);
      if (!n || !ids.has(n) || map.has(n) || !type) return;
      map.set(n, typeOverrides.has(n) && !NEKOPOS_TYPES.has(type) ? String(typeOverrides.get(n)).trim().toUpperCase() : type);
    });
  });

  const oki = getOkiSettings();
  const okiNos = getOkinawaOrderNos();
  getAllSagawaRows().forEach(r => {
    let no = '';
    r.forEach(c => {
      const n = cleanOrderNoNormalized(c);
      if (!no && n && ids.has(n)) no = n;
    });
    if (!no || map.has(no)) return;
    if (oki.enabled && okiNos.has(no)) {
      const type = oki.invoiceType !== 'auto'
        ? oki.invoiceType
        : (yTemplate ? String(yTemplate[B2.TYPE] || '').trim().toUpperCase() : '0') || '0';
      map.set(no, String(typeOverrides.get(no) || type).trim().toUpperCase());
    } else {
      map.set(no, 'SAGAWA');
    }
  });
  typeOverrides.forEach((type, no) => {
    if (!map.has(no) || !NEKOPOS_TYPES.has(String(map.get(no)).trim().toUpperCase())) {
      map.set(no, String(type).trim().toUpperCase());
    }
  });
  return map;
}

function shipTypeName(type) {
  const key = String(type || '').trim().toUpperCase();
  return SHIP_TYPE_NAMES[key] || (key ? '種類' + key : '未設定');
}

function compareShipTypes(typeA, typeB) {
  const a = String(typeA || '').trim().toUpperCase();
  const b = String(typeB || '').trim().toUpperCase();
  const rankA = SHIP_TYPE_RANK[a] || 500;
  const rankB = SHIP_TYPE_RANK[b] || 500;
  if (rankA !== rankB) return rankA - rankB;
  if (rankA === 500) {
    if (a !== b) return shipTypeName(a).localeCompare(shipTypeName(b), 'ja', { numeric: true });
  } else if (a !== b) {
    return a.localeCompare(b, 'ja', { numeric: true });
  }
  return 0;
}

function getOrderMemo(rows) {
  let fallback = '';
  for (const r of rows || []) {
    const memo = normText(r[COL.MEMO]);
    if (!memo) continue;
    const kb = r[COL.KOBAN] !== undefined ? String(r[COL.KOBAN]).trim() : '';
    if (kb.endsWith('-0') || kb === '0') return memo;
    if (!fallback) fallback = memo;
  }
  return fallback;
}

function getCompanyRank(shipType) {
  const t = String(shipType || '').trim().toUpperCase();
  if (!t) return 2;
  if (t === 'SAGAWA') return 1;
  return 0;
}

function getTypeRank(kind, shipType) {
  if (kind === 'frozen') return 900;
  const t = String(shipType || '').trim().toUpperCase();
  if (kind === 'nekopos') return 500 + (SHIP_TYPE_RANK[t] || 0);
  if (t === 'SAGAWA') return 0;
  return SHIP_TYPE_RANK[t] || 100;
}

function getShelfKeysForRow(row, masterMap) {
  const sku = row[COL.SKU] !== undefined ? String(row[COL.SKU]).trim() : '';
  const master = sku ? masterMap.get(sku) : null;
  const keys = [];
  if (master && master.isSet && Array.isArray(master.components)) {
    master.components.forEach(c => {
      const shelf = String(c.shelfNumber || c.shelf_number || '').trim();
      if (shelf) keys.push(shelf);
    });
  } else if (master) {
    const shelf = String(master.shelfNumber || master.shelf_number || '').trim();
    if (shelf) keys.push(shelf);
  }
  return [...new Set(keys)].sort((a, b) => compareShelfText(a, b));
}

function compareShelfText(a, b) {
  const sa = String(a || '').trim();
  const sb = String(b || '').trim();
  if (!sa && sb) return 1;
  if (sa && !sb) return -1;
  if (!sa && !sb) return 0;
  const ra = shelfPickRank(sa), rb = shelfPickRank(sb);   // ストアのピック順が先のものを前へ
  if (ra !== rb) return ra - rb;
  return -sa.localeCompare(sb, 'ja', { numeric: true, sensitivity: 'base' });
}

function compareShelfLists(a, b) {
  const aa = Array.isArray(a) ? a : [];
  const bb = Array.isArray(b) ? b : [];
  const max = Math.max(aa.length, bb.length);
  for (let i = 0; i < max; i++) {
    if (i >= aa.length) return 1;
    if (i >= bb.length) return -1;
    const c = compareShelfText(aa[i], bb[i]);
    if (c) return c;
  }
  return 0;
}

function compareOrders(a, b) {
  return compareShopOrder(a, b);
}

function hasMultipleSkus(rows) {
  return new Set(rows
    .map(r => r[COL.SKU] !== undefined ? String(r[COL.SKU]).trim() : '')
    .filter(Boolean)).size > 1;
}

function compareShopOrder(a, b) {
  if (orderSortState.col === 27) {
    const ma = String(a.memo || '').trim();
    const mb = String(b.memo || '').trim();
    if (ma === '' && mb !== '') return 1;
    if (ma !== '' && mb === '') return -1;
    if (ma !== mb) {
      const c = ma.localeCompare(mb, 'ja', { numeric: true });
      return orderSortState.asc ? c : -c;
    }
    return (a.originalIndex ?? 0) - (b.originalIndex ?? 0);
  }
  if (orderSortState.col === 'shipType') {   // 配送種別で並べ替え（もう一度押すと逆順）
    const c = compareShipTypes(a.shipType, b.shipType);
    if (c) return orderSortState.asc ? c : -c;
  }
  const ca = getCompanyRank(a.shipType), cb = getCompanyRank(b.shipType);
  if (ca !== cb) return ca - cb;
  const ta = getTypeRank(a.kind, a.shipType), tb = getTypeRank(b.kind, b.shipType);
  if (ta !== tb) return ta - tb;
  if (orderSortState.col === 'standard') {
    const ma = a.multiSku ? 1 : 0, mb = b.multiSku ? 1 : 0;
    if (ma !== mb) return ma - mb;
  }
  const pa = a.pickRank ?? PICK_ORDER_DEFAULT, pb = b.pickRank ?? PICK_ORDER_DEFAULT;   // ストアのピック順
  if (pa !== pb) return pa - pb;
  const sc = compareShelfLists(a.shelfKeys, b.shelfKeys);
  if (sc) return sc;
  const da = a.orderDateMs ?? Infinity, db = b.orderDateMs ?? Infinity;
  if (da !== db) return da - db;
  return (a.originalIndex ?? 0) - (b.originalIndex ?? 0);
}

// 受注番号ごとのショップ名（検品シートと同じ決め方：N-0行か最初の行のショップ名）
function getOrderShopMap() {
  const map = new Map();
  getAllOrderRows().forEach(r => {
    const n = cleanOrderNoNormalized(r[COL.ORDER]);
    if (!n) return;
    const koBanVal = r[COL.KOBAN] !== undefined ? String(r[COL.KOBAN]).trim() : '';
    if (!map.has(n)) { map.set(n, r[COL.SHOP] || ''); return; }
    if ((koBanVal.endsWith('-0') || koBanVal === '0') && r[COL.SHOP]) map.set(n, r[COL.SHOP]);
  });
  return map;
}

// 送り状出力用：検品シートと同じ順番の受注番号リスト
function getOrderNosInSheetOrder() {
  const shopMap = getOrderShopMap();
  const kindMap = getOrderKindMap();
  const shipTypeMap = getOrderShipTypeMap();
  const masterMap = masterMapCache || new Map();
  const rowsByNo = new Map();
  getAllOrderRows().forEach(r => {
    const no = cleanOrderNoNormalized(r[COL.ORDER]);
    if (!no) return;
    if (!rowsByNo.has(no)) rowsByNo.set(no, []);
    rowsByNo.get(no).push(r);
  });
  return Array.from(shopMap.entries())
    .map(([no, shop], originalIndex) => {
      const rows = rowsByNo.get(no) || [];
      rows.sort((ra, rb) => compareRowsForPick(ra, rb, masterMap));
      let orderDateMs = null;
      rows.forEach(r => {
        const ms = getOrderDateMs(r);
        if (ms != null && (orderDateMs == null || ms < orderDateMs)) orderDateMs = ms;
      });
      const shelfKeys = [...new Set(rows.flatMap(r => getShelfKeysForRow(r, masterMap)))]
        .sort((a, b) => compareShelfText(a, b));
      return {
        no,
        shop,
        memo: getOrderMemo(rows),
        kind: kindMap.get(no) || 'other',
        shipType: shipTypeMap.get(no) || '',
        orderDateMs,
        shelfKeys,
        pickRank: ordersPickRank(rows, masterMap),
        multiSku: hasMultipleSkus(rows),
        originalIndex
      };
    })
    .sort(compareOrders)
    .map(o => o.no);
}

function renderOrderSection() {
  const all = getAllOrderRows();
  document.getElementById('orderEmpty').classList.toggle('hidden', all.length > 0);
  document.getElementById('orderArea').classList.toggle('hidden', all.length === 0);
  if (!all.length) { document.getElementById('orderPreviewArea').innerHTML = ''; return; }

  const oki = getOkinawaOrderNos();
  document.getElementById('orderStats').innerHTML =
    `<span class="stat">受注 <b>${getOrderUniqueIds().size}</b> 件</span>` +
    `<span class="stat">明細 <b>${all.length}</b> 行</span>` +
    `<span class="stat ${oki.size ? 'alert' : ''}">沖縄宛て <b>${oki.size}</b> 件</span>`;

  const canceledNos = [...new Set(getAllOrderRows()
    .map(r => cleanOrderNoNormalized(r[COL.ORDER]))
    .filter(n => n && isOrderCanceled(n)))];

  // 送り状データ（ヤマト・佐川）との突き合わせ
  const cov = getShipDataCoverage();
  let notice = '';
  if (canceledNos.length) {
    document.getElementById('orderStats').innerHTML += `<span class="stat alert">キャンセル除外 <b>${canceledNos.length}</b> 件</span>`;
    notice += `<div class="notice alert" style="margin-bottom:8px;font-weight:700">キャンセル済みの受注を在庫引当・ピック・送り状・検品シート・出荷通知から除外します：${canceledNos.slice(0, 30).map(n => escapeHtml(orderLabel(n))).join('、')}${canceledNos.length > 30 ? ` ほか${canceledNos.length - 30}件` : ''}</div>`;
  }
  if (cov.hasShipData) {
    if (cov.missing.length) {
      document.getElementById('orderStats').innerHTML += `<span class="stat alert">送り状データなし <b>${cov.missing.length}</b> 件</span>`;
      notice += `<div class="notice warn" style="margin-bottom:8px">ヤマトCSVにも佐川CSVにも見つからない受注があります（送り状が出ません）：${cov.missing.slice(0, 30).map(n => escapeHtml(orderLabel(n))).join('、')}${cov.missing.length > 30 ? ` ほか${cov.missing.length - 30}件` : ''}</div>`;
    }
    if (cov.both.length) {
      document.getElementById('orderStats').innerHTML += `<span class="stat warn">ヤマト・佐川の両方にある <b>${cov.both.length}</b> 件</span>`;
      notice += `<div class="notice warn" style="margin-bottom:8px">ヤマトCSVと佐川CSVの両方に入っている受注があります（両方で送り状が出ます）：${cov.both.slice(0, 30).map(n => escapeHtml(orderLabel(n))).join('、')}${cov.both.length > 30 ? ` ほか${cov.both.length - 30}件` : ''}</div>`;
    }
  }
  document.getElementById('shipNotice').innerHTML = notice;

  document.getElementById('sortStandard')?.classList.toggle('on', orderSortState.col === 'standard');
  document.getElementById('sortAB')?.classList.toggle('on', orderSortState.col === 27);
  const sortAB = document.getElementById('sortAB');
  if (sortAB) sortAB.textContent = 'メモ1で並べ替え（AB列）' + (orderSortState.col === 27 ? (orderSortState.asc ? ' ▲' : ' ▼') : '');

  renderOrderPreview();
  renderCheckSection();
}

window.sortOrderRowsStandard = () => {
  if (!uploadedFiles.some(f => f.type === 'order')) return;
  orderSortState = { col: 'standard', asc: true };
  (async () => {
    try {
      await getMasterMapCached();
    } catch (e) {
      console.warn(e);
    }
    applyOrderSort();
    renderOrderSection();
  })();
};

window.sortOrderRowsByCol = (colIndex) => {
  const orderFiles = uploadedFiles.filter(f => f.type === 'order');
  if (!orderFiles.length) return;
  if (orderSortState.col === colIndex) orderSortState.asc = !orderSortState.asc;
  else { orderSortState.col = colIndex; orderSortState.asc = true; }
  applyOrderSort();
  renderOrderSection();
};

window.sortOrderRowsByShipType = () => {
  const orderFiles = uploadedFiles.filter(f => f.type === 'order');
  if (!orderFiles.length) return;
  if (orderSortState.col === 'shipType') orderSortState.asc = !orderSortState.asc;
  else { orderSortState.col = 'shipType'; orderSortState.asc = true; }
  applyOrderSort();
  renderOrderSection();
};

function applyOrderSort() {
  const orderFiles = uploadedFiles.filter(f => f.type === 'order');
  const kindMap = getOrderKindMap();
  const shipTypeMap = getOrderShipTypeMap();
  const masterMap = masterMapCache || new Map();
  orderFiles.forEach(file => {
    const groups = new Map();
    file.rows.forEach(row => {
      const no = cleanOrderNoNormalized(row[COL.ORDER]) || String(row[COL.ORDER] ?? '');
      if (!groups.has(no)) groups.set(no, []);
      groups.get(no).push(row);
    });
    const dateIdx = findOrderDateHeaderIndex(file.header);
    const items = Array.from(groups.entries()).map(([no, rows], originalIndex) => {
      rows.sort((ra, rb) => compareRowsForPick(ra, rb, masterMap));
      let orderDateMs = null;
      if (dateIdx >= 0) {
        rows.forEach(r => {
          const ms = parseOrderDateMs(r[dateIdx]);
          if (ms != null && (orderDateMs == null || ms < orderDateMs)) orderDateMs = ms;
        });
      }
      const shelfKeys = [...new Set(rows.flatMap(r => getShelfKeysForRow(r, masterMap)))]
        .sort((a, b) => compareShelfText(a, b));
      const shopRow = rows.find(r => {
        const kb = r[COL.KOBAN] !== undefined ? String(r[COL.KOBAN]).trim() : '';
        return kb.endsWith('-0') || kb === '0';
      }) || rows[0];
      return {
        rows,
        obj: {
          no,
          shop: shopRow ? (shopRow[COL.SHOP] || '') : '',
          memo: getOrderMemo(rows),
          kind: kindMap.get(no) || 'other',
          shipType: shipTypeMap.get(no) || '',
          orderDateMs,
          shelfKeys,
          pickRank: ordersPickRank(rows, masterMap),
          multiSku: hasMultipleSkus(rows),
          originalIndex
        }
      };
    });
    items.sort((a, b) => compareOrders(a.obj, b.obj));
    file.rows = items.flatMap(x => x.rows);
  });
}

function renderOrderPreview() {
  const all = getAllOrderRows();
  const LIMIT = 200;
  const rows = all.slice(0, LIMIT);
  const dateIdxAvailable = all.some(r => getOrderDateIndexForRow(r) >= 0);
  const shipTypeMap = getOrderShipTypeMap();
  let html = `<div class="table-wrap"><table><thead><tr>
      <th>受注番号</th>${dateIdxAvailable ? '<th>受注日時</th>' : ''}<th>配送種別</th><th>項番</th><th>宛名</th><th>SKU</th><th>AB列（メモ1）</th><th>AF列（商品名）</th><th class="num">数量</th><th>AR列</th>
    </tr></thead><tbody>`;
  rows.forEach(r => {
    const oki = isOkinawaFromOrderRow(r);
    const no = cleanOrderNoNormalized(r[COL.ORDER]);
    const shipType = shipTypeMap.get(no) || '';
    html += `<tr class="${oki ? 'row-okinawa' : ''}">
      <td><code>${escapeHtml(r[COL.ORDER])}</code>${isOrderCanceled(no) ? ' <span class="badge badge-err">キャンセル済</span>' : ''}</td>
      ${dateIdxAvailable ? `<td style="white-space:nowrap">${escapeHtml(formatOrderDateShort(getOrderDateText(r), getOrderDateMs(r)))}</td>` : ''}
      <td>${escapeHtml(shipTypeName(shipType))}</td>
      <td>${escapeHtml(r[COL.KOBAN])}</td>
      <td>${escapeHtml(r[COL.NAME] || r[COL.NAME_ALT])}</td>
      <td><code>${escapeHtml(r[COL.SKU])}</code></td>
      <td>${escapeHtml(r[COL.MEMO])}</td>
      <td>${escapeHtml(r[COL.ITEM])}</td>
      <td class="num">${escapeHtml(r[COL.QTY] || '1')}</td>
      <td>${escapeHtml(r[COL.PREF])}${oki ? ' <span class="badge badge-okinawa">沖縄</span>' : ''}</td>
    </tr>`;
  });
  html += `</tbody></table></div>`;
  if (all.length > LIMIT) html += `<p class="empty" style="margin:6px 0 0">先頭 ${LIMIT} 行を表示しています（全 ${all.length} 行）</p>`;
  document.getElementById('orderPreviewArea').innerHTML = html;
}

/* ---------- ピック計算 ---------- */
// 項番 "N-k" を分解（例: "1-0" → {main:"1", sub:"0"}）
function parseKoban(v) {
  const s = String(v === undefined || v === null ? '' : v).trim();
  const m = s.match(/^(.*)-(\d+)$/);
  return m ? { main: m[1], sub: String(Number(m[2])) } : null;
}

async function withActionLock(buttonId, runningText, action) {
  if (activeActionLocks.has(buttonId)) return;
  const button = document.getElementById(buttonId);
  if (button && button.disabled) return;
  activeActionLocks.add(buttonId);
  if (button) {
    button.dataset.originalInnerHTML = button.innerHTML;
    button.disabled = true;
    const hint = button.querySelector('.hint');
    if (hint) hint.textContent = runningText;
    else button.textContent = runningText;
  }
  try {
    await action();
  } finally {
    activeActionLocks.delete(buttonId);
    if (button) {
      button.innerHTML = button.dataset.originalInnerHTML || button.innerHTML;
      delete button.dataset.originalInnerHTML;
      updateButtons();
    }
  }
}

// セット品の親行（同じ受注に子行 N-1, N-2… がある N-0 行）を除外し、SKU単位で数量を合計
async function safeEnsureStockAllocation() {
  try {
    await ensureStockAllocation();
    return true;
  } catch (e) {
    console.warn('在庫引当に失敗したため、処理を確認します', e);
    const message = '在庫引当を確認できませんでした。\n\n'
      + '引当なしでこのまま続行すると、在庫不足の注文を保留できない可能性があります。\n\n'
      + '再試行せず、引当なしで続行しますか？';
    if (!confirm(message)) {
      stockAllocationReady = false;
      stockAllocationStale = true;
      return false;
    }
    stockHoldSet = new Set();
    stockHoldAlerts = [];
    stockAllocationReady = false;
    stockAllocationStale = true;
    renderStockHoldAlert();
    return true;
  }
}

function invalidateStockAllocation() {
  stockAllocationVersion++;
  stockAllocationReady = false;
  stockAllocationStale = true;
  stockAllocationPromise = null;
  stockHoldSet = new Set();
  stockHoldAlerts = [];
  renderStockHoldAlert();
}

async function ensureStockAllocation() {
  // 計算の途中でCSVやマスタが変わったときは、新しいデータで計算し直してから進む（最大5回）
  for (let tries = 0; tries < 5; tries++) {
    if (stockAllocationReady && !stockAllocationStale) return;
    if (!stockAllocationPromise) {
      const run = calculateStockAllocation(stockAllocationVersion);
      stockAllocationPromise = run;
      run.finally(() => { if (stockAllocationPromise === run) stockAllocationPromise = null; }).catch(() => {});
    }
    await stockAllocationPromise;
  }
  if (!(stockAllocationReady && !stockAllocationStale)) throw new Error('在庫引当の途中でデータが変わり続けたため、引当を終えられませんでした');
}

async function calculateStockAllocation(version) {
  await loadShipCancelSet(true);
  const allRows = getAllOrderRows();
  if (!allRows.length) {
    if (version !== stockAllocationVersion) return;
    stockHoldSet = new Set();
    stockHoldAlerts = [];
    stockAllocationReady = true;
    stockAllocationStale = false;
    return;
  }

  let masterMap = masterMapCache;
  if (!masterMap) {
    try {
      masterMap = await loadMasterMap();
    } catch (e) {
      if (version !== stockAllocationVersion) return;
      throw new Error('商品マスタを読み込めませんでした: ' + (e && e.message ? e.message : String(e)));
    }
  }

  let inv = null;
  try {
    inv = await Promise.race([
      loadZaicoInventories(false),
      new Promise(r => setTimeout(() => r(null), 15000))
    ]);
  }
  catch (e) {
    throw new Error('Zaico在庫を読み込めませんでした: ' + (e && e.message ? e.message : String(e)));
  }
  if (inv === null) {
    throw new Error('Zaico在庫の取得が15秒以内に完了しませんでした');
  }
  const invByCode = new Map();
  (inv || []).forEach(x => {
    const code = loose(String(x.code || '').trim());
    if (!code) return;
    if (!invByCode.has(code)) invByCode.set(code, x);
  });
  const stockRemaining = new Map();
  const findInventory = (skuCode, barcode) => {
    for (const value of [barcode, skuCode]) {
      const code = loose(String(value || '').trim());
      if (code && invByCode.has(code)) return invByCode.get(code);
    }
    return null;
  };
  const stockQuantityOf = item => {
    const raw = item && (item.quantity ?? item.qty ?? item.stock ?? item.logical_quantity ?? item.available_quantity ?? item.count);
    if (raw === undefined || raw === null || String(raw).trim() === '') return null;
    const n = Number(String(raw).replace(/[^0-9.\-]/g, ''));
    return Number.isFinite(n) ? n : null;
  };

  const groups = new Map();
  allRows.forEach(r => {
    const orderNo = String(r[COL.ORDER] || '').trim();
    const key = cleanOrderNoNormalized(orderNo);
    if (!key) return;
    if (!groups.has(key)) groups.set(key, { orderNo, rows: [], dateMs: Infinity, dateText: '' });
    const g = groups.get(key);
    g.rows.push(r);
    const ms = getOrderDateMs(r);
    if (ms != null && ms < g.dateMs) g.dateMs = ms;
    if (!g.dateText) g.dateText = getOrderDateText(r);
  });
  const sorted = Array.from(groups.values()).sort((a, b) => {
    const da = a.dateMs == null ? Infinity : a.dateMs;
    const db = b.dateMs == null ? Infinity : b.dateMs;
    if (da !== db) return da - db;
    return String(a.orderNo).localeCompare(String(b.orderNo), 'ja', { numeric: true });
  });

  let holdsDoc = null;
  try {
    holdsDoc = await getDoc(doc(db, 'settings', 'ship_holds'));
  } catch (e) {
    if (version !== stockAllocationVersion) return;
    throw new Error('出荷保留の記録を読み込めませんでした: ' + (e && e.message ? e.message : String(e)));
  }
  const oldHolds = (holdsDoc && holdsDoc.exists() && holdsDoc.data().holds) || {};
  const excluded = new Set(Object.entries(oldHolds)
    .filter(([, h]) => h && h.kind !== 'stock')
    .map(([k]) => cleanOrderNoNormalized(k)));
  const newStockHolds = {};
  const alerts = [];

  for (const g of sorted) {
    if (isOrderCanceled(g.orderNo)) continue;
    const parentKeys = new Set();
    g.rows.forEach(r => {
      const k = parseKoban(r[COL.KOBAN]);
      if (k && k.sub !== '0') parentKeys.add(cleanOrderNoNormalized(r[COL.ORDER]) + '|' + k.main);
    });
    const demand = new Map();
    g.rows.forEach(r => {
      const k = parseKoban(r[COL.KOBAN]);
      if (k && k.sub === '0' && parentKeys.has(cleanOrderNoNormalized(r[COL.ORDER]) + '|' + k.main)) return;
      const qty = r[COL.QTY] !== undefined && String(r[COL.QTY]).trim() !== '' ? Number(r[COL.QTY]) || 0 : 1;
      const skuCode = String(r[COL.SKU] || '').trim();
      const m = skuCode ? masterMap.get(skuCode) : null;
      if (m && m.isSet && Array.isArray(m.components) && m.components.length) {
        m.components.forEach(c => {
          const barcode = String(c.barcode || '').trim();
          const compSku = String(c.skuCode || '').trim();
          const code = barcode || compSku || skuCode;
          const inv = findInventory(compSku, barcode);
          const ent = demand.get(code) || { code, skuCode: compSku || skuCode, barcode, name: c.productName || barcode || compSku || skuCode, qty: 0, inv };
          ent.qty += qty * (Number(c.qty) || 1);
          demand.set(code, ent);
        });
      } else {
        // 商品マスタにないSKUは在庫引当の対象外とし、在庫不足保留や出力停止の原因にしない
        if (!m) return;
        const barcode = m && m.barcode ? String(m.barcode).trim() : '';
        const code = barcode || skuCode;
        if (!code) return;
        const inv = findInventory(skuCode, barcode);
        const ent = demand.get(code) || { code, skuCode, barcode, name: m ? (m.productName || m.product_name || r[COL.ITEM]) : (r[COL.ITEM] || skuCode), qty: 0, inv };
        ent.qty += qty * (Number(m.multiplier) || 1);
        demand.set(code, ent);
      }
    });

    const missing = [];
    for (const ent of demand.values()) {
      const inv = ent.inv;
      if (!inv) continue;
      let remain = null;
      if (inv) {
        const invKey = inv.id ? 'id:' + inv.id : 'code:' + loose(inv.code);
        if (!stockRemaining.has(invKey)) {
          stockRemaining.set(invKey, stockQuantityOf(inv));
        }
        remain = stockRemaining.get(invKey);
      }
      if (remain === null) continue;
      const shortage = ent.qty - remain;
      if (shortage > 0) missing.push({ code: ent.code, skuCode: ent.skuCode, barcode: ent.barcode, name: ent.name, need: ent.qty, stock: remain, shortage });
    }
    if (missing.length) {
      excluded.add(cleanOrderNoNormalized(g.orderNo));
      const now = new Date();
      const hold = {
        kind: 'stock',
        orderNo: g.orderNo,
        orderDateMs: Number.isFinite(g.dateMs) ? g.dateMs : null,
        orderDateText: g.dateText || '',
        at: now.toISOString(),
        atSec: Math.floor(now.getTime() / 1000),
        by: 'まとまるくん',
        date: todayStringLocal(),
        missing,
        skuCodes: [...new Set(missing.map(m => m.skuCode || m.barcode).filter(Boolean))]
      };
      newStockHolds[cleanOrderNoNormalized(g.orderNo)] = hold;
      alerts.push({ orderNo: g.orderNo, orderDateText: g.dateText || '未取得', missing });
    } else {
      for (const ent of demand.values()) {
        if (!ent.inv) continue;
        const invKey = ent.inv.id ? 'id:' + ent.inv.id : 'code:' + loose(ent.inv.code);
        const remain = stockRemaining.get(invKey);
        if (remain === null || remain === undefined) continue;
        stockRemaining.set(invKey, remain - ent.qty);
      }
    }
  }

  try {
    const upd = { updatedAt: new Date().toISOString() };
    upd.holds = {};
    const loadedKeys = new Set(groups.keys());   // いま読み込んでいる受注CSVの注文
    const oldLimitSec = Math.floor(Date.now() / 1000) - 14 * 86400;
    Object.keys(oldHolds).forEach(k => {
      const h = oldHolds[k];
      if (!h || h.kind !== 'stock') return;
      // 読み込んでいる注文の保留だけ計算し直す。それ以外（別のPC・前のバッチの注文）は残し、14日より古い保留だけ片づける
      if (loadedKeys.has(cleanOrderNoNormalized(k)) || (Number(h.atSec) > 0 && Number(h.atSec) < oldLimitSec)) upd.holds[k] = deleteField();
    });
    Object.assign(upd.holds, newStockHolds);
    await setDoc(doc(db, 'settings', 'ship_holds'), upd, { merge: true });
  } catch (e) {
    if (version !== stockAllocationVersion) return;
    throw new Error('在庫引当の保留を保存できませんでした: ' + (e && e.message ? e.message : String(e)));
  }

  if (version === stockAllocationVersion) {
    stockHoldSet = excluded;
    stockHoldAlerts = alerts;
    stockAllocationReady = true;
    stockAllocationStale = false;
    renderStockHoldAlert();
  }
}

function todayStringLocal() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function formatOrderDateShort(text, ms) {
  if (text) {
    // 年つき（2026/12/18 など）を先に見る。時刻がない日付だけのときは時刻を出さない
    const s = String(text);
    const m = s.match(/(?:20\d{2}[\/\-年])(\d{1,2})[\/\-月](\d{1,2})日?(?:\s*(\d{1,2})[:時](\d{1,2})?)?/)
           || s.match(/(\d{1,2})[\/\-月](\d{1,2})日?(?:\s*(\d{1,2})[:時](\d{1,2})?)?/);
    if (m) return `${String(m[1]).padStart(2, '0')}/${String(m[2]).padStart(2, '0')}` + (m[3] ? ` ${String(m[3]).padStart(2, '0')}:${String(m[4] || 0).padStart(2, '0')}` : '');
  }
  if (Number.isFinite(ms)) {
    const d = new Date(ms);
    return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }
  return '未取得';
}

function renderStockHoldAlert() {
  const el = document.getElementById('stockHoldAlert');
  if (!el) return;
  if (!stockHoldAlerts.length) { el.style.display = 'none'; el.innerHTML = ''; return; }
  const details = stockHoldAlerts.slice(0, 20).map(a => {
    const miss = a.missing.map(m => `${escapeHtml(m.name || m.code)}（不足 ${m.shortage}、在庫 ${m.stock}、必要 ${m.need}）`).join('、');
    return `対象SKU：${miss} ／ 最古の未引当注文：${escapeHtml(a.orderNo)} ／ 注文日時：${escapeHtml(formatOrderDateShort(a.orderDateText))}`;
  }).join('<br>');
  el.style.display = '';
  el.innerHTML = `⚠ 欠品保留が発生しました（${stockHoldAlerts.length}件）<br>${details}${stockHoldAlerts.length > 20 ? `<br>ほか${stockHoldAlerts.length - 20}件` : ''}`;
}

function buildSkuItems(allOrders) {
  const parentKeys = new Set();
  allOrders.forEach(r => {
    const k = parseKoban(r[COL.KOBAN]);
    if (k && k.sub !== '0') parentKeys.add(cleanOrderNoNormalized(r[COL.ORDER]) + '|' + k.main);
  });

  let excluded = 0;
  const map = new Map();
  allOrders.forEach(r => {
    const k = parseKoban(r[COL.KOBAN]);
    if (k && k.sub === '0' && parentKeys.has(cleanOrderNoNormalized(r[COL.ORDER]) + '|' + k.main)) { excluded++; return; }
    const name = r[COL.ITEM] ? String(r[COL.ITEM]) : '';
    if (!name) return;
    const skuCode = r[COL.SKU] ? String(r[COL.SKU]).trim() : '';
    const qty = r[COL.QTY] !== undefined && String(r[COL.QTY]).trim() !== '' ? Number(r[COL.QTY]) || 0 : 1;
    const parts = name.trim().split(/\s+/);
    const extracted = parts.length ? parts[parts.length - 1] : '';
    const key = skuCode || name;
    const ordNo = r[COL.ORDER] ? String(r[COL.ORDER]).trim() : '';
    if (!map.has(key)) map.set(key, { skuCode, csvName: name, orderQty: 0, extractedBarcode: extracted, orderNos: new Set() });
    const ent = map.get(key);
    ent.orderQty += qty;
    if (ordNo) ent.orderNos.add(ordNo);
  });
  return { skuItems: Array.from(map.values()), excluded };
}

// バーコードが同じSKUを1行にまとめる（バーコードなしはSKU単位）
function groupSkuItems(skuItems) {
  const groups = new Map();
  skuItems.forEach(s => {
    const bc = (s.barcode || '').trim();
    const key = bc ? 'bc:' + bc : 'sku:' + (s.skuCode || s.productName);
    if (!groups.has(key)) groups.set(key, { key, barcode: bc, shelfNumber: '', skus: [] });
    groups.get(key).skus.push(s);
  });
  const list = Array.from(groups.values());
  list.forEach(g => finalizeGroup(g, false));
  return list;
}

function finalizeGroup(g, keepShelf) {
  const shelves = [...new Set(g.skus.map(s => (s.shelfNumber || '').trim()).filter(Boolean))];
  if (!keepShelf || !g.shelfNumber) g.shelfNumber = shelves[0] || '';
  g.shelfConflict = shelves.length > 1;
  g.productName = g.skus[0].productName;
  g.orderQty = g.skus.reduce((sum, s) => sum + s.orderQty, 0);
  g.pickCount = g.skus.reduce((sum, s) => sum + s.orderQty * (s.multiplier || 1), 0);
  g.uniformMultiplier = g.skus.every(s => (s.multiplier || 1) === (g.skus[0].multiplier || 1));
  g.unregistered = g.skus.some(s => s.status !== 'REGISTERED' || !s.skuCode);
}

function groupHasIssue(g) {
  return g.unregistered || !g.shelfNumber || !g.barcode || g.shelfConflict || g.setCountIssue;
}

/* ---------- セット数の確認（商品名の「2個セット」と倍率の食い違い） ----------
   例：商品名が「2個セット」なのに倍率1で登録 → 注文2で2個しか出ない（本来4個）。
   商品名・SKUから「N個セット」「N本組」「Npcs」などを読み取り、倍率（セット品は中身の個数の合計）と比べる。
   箱入りのセット商品を1個として出すなど、食い違っていて正しいときは setCountOk に N を保存して警告を出さない */
function setCountFromText(text) {
  const t = String(text || '').normalize('NFKC');
  const m = t.match(/(?<!\d)(\d{1,2})\s*(?:個|本|袋|箱|点|枚|缶|足|個入り?|パック)?\s*(?:セット|組|set\b)/i)
    || t.match(/(?<!\d)(\d{1,2})\s*pcs/i);
  const n = m ? Number(m[1]) : 0;
  return n >= 2 ? n : 0;
}
function expectedSetCount(...texts) {
  for (const t of texts) { const n = setCountFromText(t); if (n) return n; }
  return 0;
}
// 商品マスタ1件のチェック（商品マスタタブ用）。食い違いがあれば { expected, actual } を返す
function masterSetCountMismatch(it) {
  if (!it) return null;
  const expected = expectedSetCount(it.productName || it.product_name, it.skuCode || it.id);
  if (!expected) return null;
  const actual = it.isSet
    ? (it.components || []).reduce((a, c) => a + (Number(c.qty) || 1), 0)
    : (Number(it.multiplier) || 1);
  if (actual === expected || Number(it.setCountOk) === expected) return null;
  return { expected, actual };
}
function setCountKey(s) { return s.fromSet ? 'set:' + s.setCode : 'sku:' + (s.skuCode || s.csvName); }
// ピック表のチェック：受注CSVの商品名・マスタの商品名・SKUのセット数と、1注文あたりのピック数を比べる
function findSetCountIssues(groups) {
  const all = groups.flatMap(g => g.skus);
  const out = [];
  const seen = new Set();
  all.forEach(s => {
    const key = setCountKey(s);
    if (seen.has(key)) return;
    seen.add(key);
    if (!s.fromSet && s.status !== 'REGISTERED') return;   // 未登録は「マスタ未登録」で出る
    const expected = expectedSetCount(s.csvName, s.fromSet ? s.setName : s.productName, s.fromSet ? s.setCode : s.skuCode);
    if (!expected) return;
    const actual = s.fromSet
      ? all.filter(x => x.fromSet && x.setCode === s.setCode).reduce((a, x) => a + (Number(x.multiplier) || 1), 0)
      : (Number(s.multiplier) || 1);
    if (actual === expected || Number(s.setCountOk) === expected) return;
    out.push({ key, isSet: !!s.fromSet, skuCode: s.fromSet ? s.setCode : s.skuCode, name: s.fromSet ? s.setName : (s.productName || s.csvName), csvName: s.csvName, expected, actual, orderQty: s.orderQty || 0 });
  });
  return out;
}
function setCountIssueLines(list) {
  return list.map(x => `・${x.name}（${x.skuCode || 'SKUなし'}）：商品名は${x.expected}個セット／今の設定は1注文${x.actual}個（注文${x.orderQty} → 今のピック${x.orderQty * x.actual}個・本来${x.orderQty * x.expected}個）`).join('\n');
}

// ピック数は受注CSVを読み込んだとき（受注・マスタが変わったとき）に自動で算出する
let autoPickTimer = null;
let autoPickPending = false;
function scheduleAutoPick() {
  clearTimeout(autoPickTimer);
  autoPickTimer = setTimeout(runAutoPick, 300);   // 複数ファイルをまとめて読み込んだときは1回だけ計算する
}
// 商品マスタを保存・削除したあとに呼ぶ：引当てとピック数を新しいマスタで計算し直す
function onMasterChanged() {
  masterMapCache = null;
  invalidateStockAllocation();
  if (getAllOrderRows().length) {
    if (pickGroups.length) pickStale = true;
    scheduleAutoPick();
  }
  updateButtons();
}
async function runAutoPick() {
  if (!getAllOrderRows().length) return;
  if (activeActionLocks.has('calcPickBtn')) { autoPickPending = true; return; }   // 計算中なら、終わってからもう一度
  await window.processOrderPickCalculation({ auto: true });
  // 引当て・資材サイズ反映後に並べ直す
  try { await loadPackMaterials(); } catch (e) { console.warn(e); }
  applyOrderSort(); renderOrderSection(); renderCheckSection();
  updateButtons();   // 計算が終わった状態でボタンの表示を直す
  if (autoPickPending) { autoPickPending = false; scheduleAutoPick(); }
}

window.processOrderPickCalculation = (opts = {}) => withActionLock('calcPickBtn', '引き当て中…', async () => {
  const auto = !!opts.auto;
  let allOrders = getAllOrderRows();
  if (!allOrders.length) { if (!auto) alert('受注データが読み込まれていません。'); return; }
  if (!await safeEnsureStockAllocation()) return;
  allOrders = allOrders.filter(r => !isOrderExcluded(r[COL.ORDER]));
  if (!allOrders.length) {
    document.getElementById('pickSection').classList.remove('hidden');
    document.getElementById('pickResultArea').innerHTML = '<p class="empty alert">すべての注文がキャンセル、欠品保留または出荷保留のため、ピック対象がありません。</p>';
    pickGroups = [];
    pickMeta = { excluded: getAllOrderRows().length, skuCount: 0 };
    pickStale = false;
    updateButtons();
    return;
  }
  const { skuItems, excluded } = buildSkuItems(allOrders);

  document.getElementById('pickSection')?.classList.remove('hidden');
  const pickResultArea = document.getElementById('pickResultArea');
  if (pickResultArea) pickResultArea.innerHTML = '<p class="empty">商品マスタと照合しています…</p>';
  try {
    // 直前（2分以内）に読んだ商品マスタがあれば、それを使う（引当とあわせて2回読んでいた）
    let masterMap = masterMapCache;
    if (!masterMap || Date.now() - masterMapCacheAt > MASTER_FRESH_MS) {
      masterMap = await loadMasterMap();
    }

    // バーコード → 棚番（セットの中身の棚番が空のとき、単品マスタから拾う）
    const shelfByBc = new Map();
    masterMap.forEach(m => {
      const bc = String(m.barcode || '').trim();
      const sh = String(m.shelfNumber || m.shelf_number || '').trim();
      if (bc && sh && !m.isSet && !shelfByBc.has(bc)) shelfByBc.set(bc, sh);
    });

    // セット品は中身の商品に分解する
    const expanded = [];
    skuItems.forEach(s => {
      const m = s.skuCode ? masterMap.get(s.skuCode) : null;
      if (m && m.isSet && Array.isArray(m.components) && m.components.length) {
        m.components.forEach((c, ci) => {
          const bc = String(c.barcode || '').trim();
          expanded.push({
            skuCode: s.skuCode, csvName: s.csvName, orderQty: s.orderQty, extractedBarcode: '',
            orderNos: s.orderNos,
            fromSet: true, setCode: s.skuCode, setName: m.productName || s.skuCode,
            setComponents: m.components, compIndex: ci,
            status: 'REGISTERED',
            setCountOk: m.setCountOk,
            multiplier: Number(c.qty) || 1,
            shelfNumber: String(c.shelfNumber || '').trim() || shelfByBc.get(bc) || '',
            productName: c.productName || bc,
            barcode: bc,
            zaicoItemId: c.zaicoItemId ? String(c.zaicoItemId) : '', zaicoItemIdBarcode: bc
          });
        });
      } else expanded.push(s);
    });
    skuItems.length = 0;
    expanded.forEach(x => skuItems.push(x));

    skuItems.forEach(s => {
      if (s.fromSet) return;
      const m = s.skuCode ? masterMap.get(s.skuCode) : null;
      s.status = m ? 'REGISTERED' : 'UNREGISTERED';
      s.multiplier = m ? (Number(m.multiplier) || 1) : 1;
      s.setCountOk = m ? m.setCountOk : undefined;
      s.shelfNumber = m ? String(m.shelfNumber || m.shelf_number || '').trim() : '';
      s.productName = m ? (m.productName || m.product_name || s.csvName) : s.csvName;
      s.barcode = (m && m.barcode) ? String(m.barcode).trim() : s.extractedBarcode;
      s.zaicoItemId = (m && m.zaicoItemId) ? String(m.zaicoItemId) : '';
      s.zaicoItemIdBarcode = (m && m.barcode) ? String(m.barcode).trim() : '';
    });

    // zaicoでコード（バーコード欄）を変えた商品：商品マスタの古いバーコードのままだとzaicoに出庫登録できないので、
    // マスタに覚えているzaicoの商品IDから今のコードを引いて差し替え、商品マスタも直す
    try { await Promise.race([loadZaicoInventories(), new Promise(r => setTimeout(r, 5000))]); } catch (e) { console.warn('zaicoの在庫一覧を読めませんでした', e); }
    const codeFixes = await fixChangedZaicoCodes(skuItems);
    if (codeFixes.length) toast('zaicoでコードが変わった商品 ' + codeFixes.length + '件を、新しいコードに直しました：' + codeFixes.map(f => f.name + '（' + f.from + '→' + f.to + '）').join('、'));

    pickGroups = groupSkuItems(skuItems);
    pickMeta = { excluded, skuCount: skuItems.length };
    pickStale = false;
    sortPickGroups();
    renderPickSection();
    updateButtons();
    if (!auto) document.getElementById('pickSection').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (err) {
    console.error(err);
    const pickResultArea = document.getElementById('pickResultArea');
    if (pickResultArea) pickResultArea.innerHTML = `<div class="notice warn">商品マスタを取得できませんでした：${escapeHtml(err.message)}</div>`;
  }
});


// 画面の入力内容をメモリに反映（変更があったところだけ）
function syncInputs() {
  pickGroups.forEach((g, i) => {
    const bc = document.getElementById(`barcode_${i}`);
    const sh = document.getElementById(`shelf_${i}`);
    if (bc && bc.value.trim() !== g.barcode) { g.barcode = bc.value.trim(); g.skus.forEach(s => s.barcode = g.barcode); }
    if (sh && sh.value.trim() !== g.shelfNumber) { g.shelfNumber = sh.value.trim(); g.skus.forEach(s => s.shelfNumber = g.shelfNumber); }
    const ps = document.getElementById(`pstore_${i}`);
    if (ps) g.skus.forEach(s => { s.store = ps.value; });
    g.skus.forEach((s, j) => {
      const mi = document.getElementById(`mult_${i}_${j}`);
      if (mi) s.multiplier = Number(mi.value) || 1;
    });
    finalizeGroup(g, true);
  });
}

// バーコード変更後などに組み直す（並び順はなるべく維持）
function regroup() {
  const flat = pickGroups.flatMap(g => g.skus);
  pickGroups = groupSkuItems(flat);
}

function pickSortValue(g, col) {
  if (col === 'skuCode') return g.skus[0].skuCode || '';
  return g[col] !== undefined ? g[col] : '';
}
function sortPickGroups() {
  const { col, asc } = pickSort;
  pickGroups.sort((a, b) => {
    let va = pickSortValue(a, col), vb = pickSortValue(b, col);
    // ストアのピック順が先のものを上へ（並べ替えの向きに関係なく）。空欄の棚番は下で扱う
    if (col === 'shelfNumber' && va !== '' && vb !== '') { const ra = groupPickRank(a), rb = groupPickRank(b); if (ra !== rb) return ra - rb; }
    if (typeof va === 'number' && typeof vb === 'number') return asc ? va - vb : vb - va;
    // 空欄は常に下へ
    if (va === '' && vb !== '') return 1;
    if (vb === '' && va !== '') return -1;
    const c = String(va).toLowerCase().localeCompare(String(vb).toLowerCase(), 'ja', { numeric: true });
    return asc ? c : -c;
  });
}
window.sortTable = (col) => {
  syncInputs();
  if (pickSort.col === col) pickSort.asc = !pickSort.asc;
  else { pickSort.col = col; pickSort.asc = true; }
  sortPickGroups();
  renderPickSection();
};
window.togglePickFilter = () => {
  syncInputs();
  pickFilterIssues = !pickFilterIssues;
  renderPickSection();
};

function renderPickSection() {
  const section = document.getElementById('pickSection');
  const area = document.getElementById('pickResultArea');
  if (!pickGroups.length) { section.classList.add('hidden'); area.innerHTML = ''; return; }
  section.classList.remove('hidden');

  const arrow = (c) => pickSort.col !== c ? '' : (pickSort.asc ? ' ▲' : ' ▼');
  setCountIssuesShown = findSetCountIssues(pickGroups);
  const scByKey = new Map(setCountIssuesShown.map(x => [x.key, x]));
  pickGroups.forEach(g => { g.setCountIssue = g.skus.some(s => scByKey.has(setCountKey(s))); });
  const merged = pickGroups.filter(g => g.skus.length > 1).length;
  const unreg = pickGroups.filter(g => g.unregistered).length;
  const noShelf = pickGroups.filter(g => !g.shelfNumber).length;
  const noBc = pickGroups.filter(g => !g.barcode).length;
  const conflict = pickGroups.filter(g => g.shelfConflict).length;
  const totalPick = pickGroups.reduce((s, g) => s + g.pickCount, 0);
  const issues = pickGroups.filter(groupHasIssue).length;

  let html = '';
  if (pickStale) html += `<div class="notice warn" style="margin-bottom:12px">受注CSVまたは商品マスタが変わったので、ピック数を計算し直しています…</div>`;
  html += `<div class="toolbar"><div class="stats">
      <span class="stat">ピック行 <b>${pickGroups.length}</b></span>
      <span class="stat">ピック数合計 <b>${totalPick}</b></span>
      ${merged ? `<span class="stat info">同バーコード合算 <b>${merged}</b></span>` : ''}
      ${pickMeta && pickMeta.excluded ? `<span class="stat">セット親行を除外 <b>${pickMeta.excluded}</b></span>` : ''}
      ${unreg ? `<span class="stat warn">マスタ未登録 <b>${unreg}</b></span>` : ''}
      ${noShelf ? `<span class="stat warn">棚番なし <b>${noShelf}</b></span>` : ''}
      ${noBc ? `<span class="stat warn">バーコードなし <b>${noBc}</b></span>` : ''}
      ${conflict ? `<span class="stat alert">棚番が食い違い <b>${conflict}</b></span>` : ''}
      ${setCountIssuesShown.length ? `<span class="stat alert">セット数の確認 <b>${setCountIssuesShown.length}</b></span>` : ''}
    </div><span class="spacer"></span>
    <button class="btn btn-ghost btn-sm ${pickFilterIssues ? 'on' : ''}" onclick="togglePickFilter()">要対応のみ表示（${issues}）</button>
    <button class="btn btn-primary btn-sm" onclick="saveAllOrderPickItems()">入力内容をまとめて保存</button>
  </div>`;
  if (setCountIssuesShown.length) html += `<div class="zaico-next has-problem setcount-alert" style="margin:0 0 12px">
    <b>⚠ 商品名のセット数と倍率が合わない商品が ${setCountIssuesShown.length} 件あります。</b>このままだと数量の誤出荷になるおそれがあります。倍率（セット品は中身の個数）を確認してください。
    <ul class="setcount-list">${setCountIssuesShown.map((x, k) => `<li><b>${escapeHtml(x.name)}</b> <code>${escapeHtml(x.skuCode || 'SKUなし')}</code><br>
      商品名は<b>${x.expected}個セット</b>ですが、今の設定は1注文<b>${x.actual}個</b>です（注文${x.orderQty} → 今のピック${x.orderQty * x.actual}個／本来${x.orderQty * x.expected}個）
      <div class="toolbar" style="margin:4px 0 0">
        ${x.isSet ? `<span class="empty">セット品です。商品マスタタブの「セット品の登録」で中身の個数を直してください。</span>` : `<button class="btn btn-primary btn-sm" onclick="fixSetCount(${k})">倍率を${x.expected}にして保存</button>`}
        <button class="btn btn-ghost btn-sm" onclick="confirmSetCountOk(${k})">今の設定で正しい（警告を出さない）</button>
      </div></li>`).join('')}</ul></div>`;
  if (unreg) html += `<div class="zaico-next has-problem" style="margin:0 0 12px">
    <b>マスタ未登録が ${unreg} 件あります。</b>ここからzaicoの商品を選んで登録できます。<br>
    <div class="toolbar" style="margin:8px 0 0">
      <button class="btn btn-primary btn-sm" onclick="startZaicoRegisterFlow()">未登録を1件ずつzaicoから登録する</button>
      <button class="btn btn-ghost btn-sm" onclick="autoLinkByBarcode()">バーコードがzaicoと一致するものをまとめて登録</button>
    </div></div>`;

  html += `<div class="table-wrap tall"><table><thead><tr>
      <th></th>
      <th class="sortable" onclick="sortTable('shelfNumber')">棚番${arrow('shelfNumber')}</th>
      <th class="sortable" onclick="sortTable('productName')">商品名 / SKU${arrow('productName')}</th>
      <th class="sortable" onclick="sortTable('barcode')">バーコード${arrow('barcode')}</th>
      <th class="sortable num" onclick="sortTable('orderQty')">注文数${arrow('orderQty')}</th>
      <th>倍率</th>
      <th class="sortable num" onclick="sortTable('pickCount')">ピック数${arrow('pickCount')}</th>
      <th></th>
    </tr></thead><tbody>`;

  pickGroups.forEach((g, i) => {
    if (pickFilterIssues && !groupHasIssue(g)) return;
    const isMerged = g.skus.length > 1;
    const badges = [];
    if (isMerged) badges.push(`<span class="badge badge-merge">${g.skus.length}SKU合算</span>`);
    if (g.unregistered) badges.push(`<span class="badge badge-warn">マスタ未登録</span>`);
    if (g.shelfConflict) badges.push(`<span class="badge badge-okinawa">棚番が食い違い</span>`);
    g.skus.forEach(s => { const x = scByKey.get(setCountKey(s)); if (x && !badges.some(b => b.includes(x.key))) badges.push(`<span class="badge badge-setcount" data-k="${escapeHtml(x.key)}">セット数の確認：名前は${x.expected}個・設定は${x.actual}個</span>`); });

    if (g.skus.some(s => s.fromSet)) badges.push(`<span class="badge badge-set">セットの中身</span>`);
    const skuLines = g.skus.map(s => s.fromSet
      ? `<div><code>${escapeHtml(s.setCode)}</code> <span class="badge badge-set">セット</span> ${escapeHtml(s.setName)}・注文 ${s.orderQty}×${s.multiplier}</div>`
      : `<div><code>${escapeHtml(s.skuCode || '（SKUなし）')}</code> ${isMerged ? `注文 ${s.orderQty}${s.shelfNumber && g.shelfConflict ? `・棚 ${escapeHtml(s.shelfNumber)}` : ''}` : ''}${isMerged && s.productName !== g.productName ? `<br>${escapeHtml(s.productName)}` : ''}</div>`
    ).join('');

    const multInputs = g.skus.map((s, j) =>
      `<label class="mult-item">${isMerged || s.fromSet ? `<span title="${escapeHtml(s.skuCode)}">${s.fromSet ? 'セット内個数' : escapeHtml(s.skuCode || 'SKUなし')}</span>` : ''}<input type="number" min="1" id="mult_${i}_${j}" value="${s.multiplier || 1}" onkeydown="handleKeydown(event, ${i})" onchange="recalcRow(${i})"></label>`
    ).join('');

    html += `<tr id="row_${i}" class="${groupHasIssue(g) ? 'row-issue' : ''}" draggable="true"
        ondragstart="onDragStart(event, ${i})" ondragover="onDragOver(event)" ondragleave="onDragLeave(event)" ondrop="onDrop(event, ${i})" ondragend="onDragEnd(event)">
      <td class="drag-handle" title="ドラッグで並べ替え">≡</td>
      <td style="width:110px"><input type="text" id="shelf_${i}" value="${escapeHtml(g.shelfNumber)}" placeholder="例: A-1-2" onkeydown="handleKeydown(event, ${i})">${g.unregistered && g.skus.some(s => s.skuCode && !s.fromSet) ? `<div style="margin-top:4px">${storeSelectHtml(`pstore_${i}`, (g.skus.find(s => s.store) || {}).store || '', `style="width:100%" title="ストアを選ぶと棚番が自動で入ります" onchange="pickStoreChanged(${i})"`, '未設定')}</div>` : ''}</td>
      <td><div class="prod-name">${escapeHtml(g.productName)}</div>
        ${badges.length ? `<div class="badges">${badges.join('')}</div>` : ''}
        <div class="sku-lines">${skuLines}</div></td>
      <td style="width:150px"><input type="text" id="barcode_${i}" value="${escapeHtml(g.barcode)}" placeholder="バーコード" onkeydown="handleKeydown(event, ${i})"></td>
      <td class="num">${g.orderQty}</td>
      <td><div class="mult-stack">${multInputs}</div></td>
      <td class="num"><span class="pick-count" id="pick_cell_${i}">${g.pickCount}</span></td>
      <td><button class="btn btn-ghost btn-sm" onclick="saveGroup(${i})">保存</button>${(g.unregistered || !g.barcode) ? `<br><button class="btn btn-ghost btn-sm" style="margin-top:4px;white-space:nowrap" onclick="pickFromZaicoForRow(${i})">zaicoから選ぶ</button>` : ''}${g.unregistered && g.skus.length === 1 && g.skus[0].skuCode ? `<br><button class="btn btn-ghost btn-sm" style="margin-top:4px;white-space:nowrap" onclick="startSetFromRow(${i})">セット品として登録</button>` : ''}</td>
    </tr>`;
  });
  html += `</tbody></table></div>`;
  html += `<p class="empty" style="margin:8px 0 0">保存すると、その行のSKUすべてに同じ棚番・バーコードが登録されます。入力欄で Enter キーを押しても保存できます。</p>`;
  area.innerHTML = html;
}

// ピックリスト（未登録の行）：ストアを選んだら棚番を振る。「未設定」なら棚番は入れたまま
window.pickStoreChanged = (i) => {
  const g = pickGroups[i];
  const sel = document.getElementById(`pstore_${i}`);
  if (!g || !sel) return;
  const store = sel.value;
  g.skus.forEach(s => { s.store = store; });
  if (!store) return;
  const shelfEl = document.getElementById(`shelf_${i}`);
  let shelf = shelfOfSameBarcode(store, (document.getElementById(`barcode_${i}`) || {}).value || g.barcode);
  if (!shelf) {
    const reserved = [...document.querySelectorAll('#pickResultArea input[id^="shelf_"]')].filter(x => x !== shelfEl).map(x => x.value);
    const r = nextShelfFor(store, reserved);
    if (r.error) { alert(r.error); return; }
    shelf = r.shelf;
  }
  if (shelfEl) shelfEl.value = shelf;
  g.shelfNumber = shelf; g.skus.forEach(s => { s.shelfNumber = shelf; });
  toast(`棚番 ${shelf} を入れました（「保存」で商品マスタに登録します）`);
};

window.recalcRow = (i) => {
  const g = pickGroups[i];
  if (!g) return;
  g.skus.forEach((s, j) => { const mi = document.getElementById(`mult_${i}_${j}`); if (mi) s.multiplier = Number(mi.value) || 1; });
  finalizeGroup(g, true);
  const cell = document.getElementById(`pick_cell_${i}`);
  if (cell) cell.textContent = g.pickCount;
};

// セット数の警告：倍率を商品名のセット数に直して保存（ふつうの商品だけ）
let setCountIssuesShown = [];
window.fixSetCount = async (k) => {
  const x = setCountIssuesShown[k];
  if (!x || x.isSet) return;
  syncInputs();
  const targets = pickGroups.flatMap(g => g.skus).filter(s => !s.fromSet && setCountKey(s) === x.key);
  if (!targets.length) return;
  if (!confirm(`「${x.name}」（${x.skuCode}）の倍率を ${x.actual} → ${x.expected} にして商品マスタに保存しますか？`)) return;
  try {
    for (const s of targets) { s.multiplier = x.expected; await saveSkuMaster(s); }
    pickGroups.forEach(g => finalizeGroup(g, true));
    renderPickSection();
    updateButtons();
    toast(`倍率を ${x.expected} にしました`);
  } catch (err) { console.error(err); alert('保存できませんでした：' + err.message); }
};
// セット数の警告：今の設定で正しい（箱入りのセットを1個で出す など）→ 商品マスタに覚えて、次から警告を出さない
window.confirmSetCountOk = async (k) => {
  const x = setCountIssuesShown[k];
  if (!x || !x.skuCode) return;
  if (!confirm(`「${x.name}」（${x.skuCode}）は、商品名は${x.expected}個セットですが、1注文${x.actual}個で出すのが正しいですか？\n（OKすると、この商品では次から警告を出しません）`)) return;
  try {
    masterMapCache = null;
    await setDoc(doc(db, 'product_masters', x.skuCode), { setCountOk: x.expected, updatedAt: new Date() }, { merge: true });
    pickGroups.flatMap(g => g.skus).filter(s => setCountKey(s) === x.key).forEach(s => { s.setCountOk = x.expected; });
    const cached = masterItemsCache.find(m => (m.skuCode || m.id) === x.skuCode);
    if (cached) cached.setCountOk = x.expected;
    renderPickSection();
    toast('今の設定で正しいとして記録しました');
  } catch (err) { console.error(err); alert('保存できませんでした：' + err.message); }
};

/* ドラッグ並べ替え */
window.onDragStart = (e, i) => { draggedIndex = i; e.currentTarget.classList.add('dragging'); };
window.onDragOver = (e) => { e.preventDefault(); const tr = e.target.closest('tr'); if (tr) tr.classList.add('drag-over'); };
window.onDragLeave = (e) => { const tr = e.target.closest('tr'); if (tr) tr.classList.remove('drag-over'); };
window.onDrop = (e, target) => {
  e.preventDefault();
  const tr = e.target.closest('tr'); if (tr) tr.classList.remove('drag-over');
  if (draggedIndex === null || draggedIndex === target) return;
  syncInputs();
  const moved = pickGroups.splice(draggedIndex, 1)[0];
  pickGroups.splice(target, 0, moved);
  renderPickSection();
};
window.onDragEnd = () => {
  document.querySelectorAll('#pickResultArea tr').forEach(r => r.classList.remove('dragging', 'drag-over'));
  draggedIndex = null;
};

window.handleKeydown = (event, i) => {
  if (event.key === 'Enter') { event.preventDefault(); saveGroup(i, true); }
};

async function saveSkuMaster(s) {
  if (s.fromSet) {
    const comps = s.setComponents.map((c, k) => k === s.compIndex
      ? { ...c, barcode: s.barcode || c.barcode || '', shelfNumber: s.shelfNumber || '', qty: s.multiplier || 1, zaicoItemId: validZaicoId(s) || null } : c);
    s.setComponents.splice(0, s.setComponents.length, ...comps);
    masterMapCache = null; invalidateStockAllocation(); await setDoc(doc(db, "product_masters", s.setCode), { components: comps, updatedAt: new Date() }, { merge: true });
    return;
  }
  const data = {
    skuCode: s.skuCode, barcode: s.barcode || '', productName: s.productName,
    multiplier: s.multiplier || 1, shelfNumber: s.shelfNumber, zaicoItemId: validZaicoId(s) || null, updatedAt: new Date()
  };
  if (s.store) data.store = s.store;   // ピックリストでストアを選んだときだけ（「未設定」は書かない）
  masterMapCache = null; invalidateStockAllocation(); await setDoc(doc(db, "product_masters", s.skuCode), data, { merge: true });
  const cached = masterItemsCache.find(m => (m.skuCode || m.id) === s.skuCode);
  if (cached) Object.assign(cached, data); else masterItemsCache.push({ id: s.skuCode, ...data });
}

/* zaicoでコード（バーコード欄）が変わった商品を、今のコードに直す（ピック数算出のときに呼ぶ）
   条件：商品マスタのバーコードがzaicoの在庫一覧にない ＆ マスタに覚えているzaicoの商品IDがzaicoにあって、コードが違う
   画面の値（skuItems）を直し、商品マスタ（セット品は中身）にも新しいバーコードを書く。直した一覧を返す */
async function fixChangedZaicoCodes(items) {
  if (!zaicoInvLoadedAt || !zaicoInv.length) return [];
  const codes = new Set(zaicoInv.map(x => x.code).filter(Boolean));
  const byId = new Map(zaicoInv.map(x => [String(x.id), x]));
  const fixes = [], seen = new Set(), setUpdates = new Map();
  for (const s of items) {
    const bc = String(s.barcode || '').trim();
    if (!s.zaicoItemId || (bc && codes.has(bc))) continue;
    const x = byId.get(String(s.zaicoItemId));
    if (!x || !x.code || x.code === bc) continue;
    s.barcode = x.code; s.zaicoItemIdBarcode = x.code;
    const key = (s.fromSet ? s.setCode + '#' + s.compIndex : s.skuCode) || '';
    if (!key || seen.has(key)) continue;
    seen.add(key);
    fixes.push({ name: s.productName || x.title, from: bc || '（なし）', to: x.code });
    if (s.fromSet) {
      const comps = setUpdates.get(s.setCode) || s.setComponents;
      comps[s.compIndex] = { ...comps[s.compIndex], barcode: x.code };
      setUpdates.set(s.setCode, comps);
    } else {
      try { await setDoc(doc(db, 'product_masters', s.skuCode), { barcode: x.code, barcodeFrom: bc, barcodeFixedAt: new Date().toISOString(), barcodeFixedBy: 'zaicoのコード変更に合わせて自動', updatedAt: new Date() }, { merge: true }); }
      catch (err) { console.warn('商品マスタのバーコードを直せませんでした', s.skuCode, err); }
    }
  }
  for (const [code, comps] of setUpdates) {
    try { await setDoc(doc(db, 'product_masters', code), { components: comps, updatedAt: new Date() }, { merge: true }); }
    catch (err) { console.warn('セットの中身のバーコードを直せませんでした', code, err); }
  }
  if (fixes.length) masterMapCache = null;
  return fixes;
}

// zaicoの商品IDは、そのIDを覚えたときのバーコードと今のバーコードが同じときだけ使う
function validZaicoId(s) {
  return (s.zaicoItemId && s.zaicoItemIdBarcode && s.zaicoItemIdBarcode === String(s.barcode || '').trim()) ? s.zaicoItemId : '';
}
// 出荷登録の速さのため：バーコード → zaicoの商品ID
function zaicoIdForGroup(g) {
  if (zaicoInvLoadedAt) {
    const x = zaicoInv.find(v => v.code === g.barcode);
    if (x && x.id) return String(x.id);
  }
  const s = g.skus.find(s => validZaicoId(s));
  return s ? validZaicoId(s) : '';
}
// 送信後にサーバーが返した「バーコード → zaicoの商品ID」を商品マスタに覚えさせる（次回から速くなる）
async function learnZaicoIds(map) {
  if (!map) return;
  const done = new Set();
  const setUpdates = new Map();
  for (const g of pickGroups) {
    for (const s of g.skus) {
      const id = map[String(s.barcode || '').trim()];
      if (!id || validZaicoId(s) === String(id)) continue;
      s.zaicoItemId = String(id);
      s.zaicoItemIdBarcode = String(s.barcode).trim();
      if (s.fromSet) {
        const comps = setUpdates.get(s.setCode) || s.setComponents;
        comps[s.compIndex] = { ...comps[s.compIndex], zaicoItemId: String(id) };
        setUpdates.set(s.setCode, comps);
      } else if (s.skuCode && !done.has(s.skuCode)) {
        done.add(s.skuCode);
        try { await setDoc(doc(db, 'product_masters', s.skuCode), { zaicoItemId: String(id), updatedAt: new Date() }, { merge: true }); }
        catch (err) { console.warn('zaico商品IDを保存できませんでした', s.skuCode, err); }
      }
    }
  }
  for (const [code, comps] of setUpdates) {
    masterMapCache = null; try { await setDoc(doc(db, 'product_masters', code), { components: comps, updatedAt: new Date() }, { merge: true }); }
    catch (err) { console.warn('セットのzaico商品IDを保存できませんでした', code, err); }
  }
}

window.saveGroup = async (i, silent = false) => {
  syncInputs();
  const g = pickGroups[i];
  if (!g) return;
  if (!g.shelfNumber) { alert('棚番を入力してください。'); return; }
  const targets = g.skus.filter(s => s.skuCode);
  if (!targets.length) { alert('SKUコードがない商品はマスタに保存できません。'); return; }
  try {
    for (const s of targets) {
      s.shelfNumber = g.shelfNumber;
      s.barcode = g.barcode;
      await saveSkuMaster(s);
      s.status = 'REGISTERED';
    }
    regroup();
    renderPickSection();
    updateButtons();
    toast(silent ? '保存しました（Enter）' : '保存しました');
  } catch (err) {
    console.error(err);
    alert('保存できませんでした：' + err.message);
  }
};

window.saveAllOrderPickItems = async () => {
  if (!confirm('棚番が入っている行を、まとめて商品マスタに保存しますか？')) return;
  syncInputs();
  let ok = 0, skipped = 0;
  for (const g of pickGroups) {
    if (!g.shelfNumber) { skipped += g.skus.length; continue; }
    for (const s of g.skus) {
      if (!s.skuCode) { skipped++; continue; }
      try {
        s.shelfNumber = g.shelfNumber;
        s.barcode = g.barcode;
        await saveSkuMaster(s);
        s.status = 'REGISTERED';
        ok++;
      } catch (err) { console.error(err); skipped++; }
    }
  }
  regroup();
  renderPickSection();
  updateButtons();
  alert(`保存しました。\n保存: ${ok} SKU\n未保存（棚番またはSKUなし）: ${skipped} SKU`);
};

window.sendToZaico = () => withActionLock('zaicoBtn', '送信中…', async () => {
  if (!await safeEnsureStockAllocation()) return;
  if (!pickGroups.length || pickStale) { alert('ピック数を計算しています。終わってからもう一度押してください。'); if (!activeActionLocks.has('calcPickBtn')) scheduleAutoPick(); return; }
  const inputEl = document.getElementById('customerNameInput');
  const customerName = (inputEl ? inputEl.value.trim() : '') || '自己配';

  syncInputs();
  pickGroups.forEach(g => finalizeGroup(g, true));
  const scIssues = findSetCountIssues(pickGroups);
  if (scIssues.length && !confirm(`商品名のセット数と倍率が合わない商品が ${scIssues.length} 件あります。数量の誤出荷になるおそれがあります。\n\n${setCountIssueLines(scIssues)}\n\nこのまま zaico に出庫登録しますか？\n（キャンセルして、ピック表の警告から倍率を確認できます）`)) { renderPickSection(); document.querySelector('.setcount-alert')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); return; }
  const validItems = [];
  const notSent = [];
  const notSentItems = [];
  pickGroups.forEach(g => {
    const heldOnly = g.skus && g.skus.length && g.skus.every(s => s.orderNos && [...s.orderNos].every(no => isOrderExcluded(no)));
    if (heldOnly) return;
    if (!g.barcode || !g.shelfNumber) {
      const lack = [!g.barcode ? 'バーコード' : '', !g.shelfNumber ? '棚番' : ''].filter(Boolean).join('・');
      notSent.push(`・${g.productName || g.skus[0].skuCode || '（名前なし）'}（ピック数 ${g.pickCount}）：${lack}がありません`);
      notSentItems.push({ barcode: g.barcode || '', productName: g.productName || g.skus[0].skuCode || '（名前なし）', shelfNumber: g.shelfNumber || '', pickCount: g.pickCount, skuCodes: g.skus.filter(s => !s.fromSet).map(s => s.skuCode).filter(Boolean), reason: `${lack}がないため送信していません` });
      return;
    }
    const mult = g.uniformMultiplier ? (g.skus[0].multiplier || 1) : 1;
    validItems.push({
      barcode: g.barcode,
      productName: g.productName,
      orderQty: g.uniformMultiplier ? g.orderQty : g.pickCount,
      multiplier: mult,
      shelfNumber: g.shelfNumber,
      pickCount: g.pickCount,
      inventoryId: zaicoIdForGroup(g),
      status: "REGISTERED"
    });
  });

  if (!validItems.length) { alert('送信できる明細がありません。\nバーコードと棚番の両方が入っている行だけが送信されます。\n\n' + notSent.join('\n')); return; }
  if (!confirm(`取引先「${customerName}」として、画面の並び順で ${validItems.length} 明細をzaicoに送信しますか？${notSent.length ? `\n\n※次の ${notSent.length} 行はzaicoに送られませんが、このまま送信してOKです。\n（出荷作業はふだん通り続けてください。あとで「zaico出庫履歴」タブから送れます）\n${notSent.join('\n')}` : ''}`)) return;

  const btn = document.getElementById('zaicoBtn');
  if (btn) btn.disabled = true;
  const zaicoHint = document.getElementById('zaicoHint');
  if (zaicoHint) zaicoHint.textContent = '送信中…';
  try {
    const idToken = await zaicoIdToken();
    const res = await fetch(URL_CREATE_SHIPMENT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: validItems, customerName, idToken })
    });
    const data = await res.json();
    if (data.success) {
      const failures = pickZaicoFailures(data, validItems);
      const registered = Number(data.count);
      const hasCount = !isNaN(registered) && data.count !== undefined && data.count !== null;
      const unknownGap = !failures.length && hasCount && registered < validItems.length ? validItems.length - registered : 0;

      let msg = `zaicoに出庫指示を登録しました。\n伝票番号: ${data.slipNum}（${hasCount ? registered : validItems.length}明細）`;
      if (failures.length) {
        msg += `\n\n【zaicoに登録できなかった商品 ${failures.length}件】\nzaicoに商品がない（マスタなし）などの理由です。\n▶ 出荷作業はこのまま続けてOKです。この画面で送り直したり、手で出庫したりしないでください。\n▶「zaico出庫履歴」タブに未対応として残したので、あとで担当者がその商品だけ送り直します。\n`;
        msg += failures.map(f => `・${f.productName || '（商品名不明）'}${f.barcode ? `／バーコード ${f.barcode}` : ''}${f.shelfNumber ? `／棚番 ${f.shelfNumber}` : ''}${f.pickCount !== '' ? `／ピック数 ${f.pickCount}` : ''}${f.reason ? `（${f.reason}）` : ''}`).join('\n');
      } else if (unknownGap) {
        msg += `\n\n【注意】送信した ${validItems.length} 明細のうち ${unknownGap} 明細が登録されていません。\nzaicoにない商品がある可能性があります。zaicoの伝票で、登録されていない商品を確認してください。`;
      }
      if (notSent.length) msg += `\n\n【送信しなかった行 ${notSent.length}件】（出荷作業はこのまま続けてOK）\n${notSent.join('\n')}`;
      const saved = await saveZaicoLog(buildZaicoLog({ kind: 'success', customerName, slipNum: data.slipNum, validItems, notSentItems, failures, unknownGap, registered: hasCount ? registered : null }));
      msg += saved ? '\n\n※この送信内容は「zaico出庫履歴」タブで確認できます。' : '\n\n※履歴の保存に失敗しました（送信自体は完了しています）。';
      alert(msg);
      showZaicoNextNote({ ok: true, slipNum: data.slipNum, problems: failures.length + notSent.length, unknownGap, saved });
      recordZaicoSlip(data);
      learnZaicoIds(data.inventoryIds);
      toast(failures.length || unknownGap ? '登録できなかった商品があります（出荷は続けてOK）' : 'zaicoに送信しました');
      if (failures.length) console.warn('zaicoに登録できなかった商品', failures);
    } else {
      const failures = pickZaicoFailures(data, validItems);
      let msg = '送信できませんでした：' + (data.error || '');
      if (failures.length) msg += `\n\n【登録できなかった商品】\n${failures.map(f => `・${f.productName || '（商品名不明）'}${f.barcode ? `／バーコード ${f.barcode}` : ''}${f.reason ? `（${f.reason}）` : ''}`).join('\n')}`;
      const saved = await saveZaicoLog(buildZaicoLog({ kind: 'error', customerName, slipNum: data.slipNum || '', validItems, notSentItems, failures, errorMessage: data.error || '送信できませんでした' }));
      if (saved) msg += '\n\n※この内容は「zaico出庫履歴」タブに記録しました。';
      alert(msg);
      showZaicoNextNote({ ok: false, saved });
    }
  } catch (err) {
    console.error(err);
    await saveZaicoLog(buildZaicoLog({ kind: 'network', customerName, slipNum: '', validItems, notSentItems, failures: [], errorMessage: '通信エラー：' + err.message }));
    alert('通信エラーが発生しました：' + err.message + '\n\nzaico側に登録されたかどうか分からないため、続けて送り直さないでください（二重に出庫される可能性があります）。\n担当者がzaicoの出庫一覧を確認します。（この内容は「zaico出庫履歴」タブに記録しました）');
    showZaicoNextNote({ ok: false, network: true, saved: true });
  } finally {
    updateButtons();
  }
});

/* ---------- zaico送信 ---------- */
// サーバーから返ってきた「登録できなかった商品」を取り出す（apiCreateZaicoShipment は missingBarcodes にバーコードの配列を返す）
function pickZaicoFailures(data, sentItems) {
  const keys = ['missingBarcodes', 'notFound', 'not_found', 'skipped', 'skippedItems', 'failed', 'failedItems', 'missing', 'missingItems', 'unregistered', 'errors'];
  let raw = [];
  keys.forEach(k => { if (Array.isArray(data && data[k])) raw = raw.concat(data[k]); });
  const byBarcode = new Map(sentItems.map(it => [String(it.barcode), it]));
  const seen = new Set();
  const out = [];
  raw.forEach(x => {
    let bc = '', name = '', reason = '';
    if (x && typeof x === 'object') {
      bc = String(x.barcode || x.code || x.jan || '').trim();
      name = String(x.productName || x.title || x.name || '').trim();
      reason = String(x.reason || x.message || x.error || '').trim();
    } else {
      bc = String(x || '').trim();
    }
    const hit = bc ? byBarcode.get(bc) : null;
    if (!name && hit) name = hit.productName;
    const key = bc || name;
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push({ barcode: bc, productName: name, shelfNumber: hit ? hit.shelfNumber : '', pickCount: hit ? hit.pickCount : '', reason });
  });
  return out;
}

/* ---------- zaico出庫履歴 ---------- */
// 保存先：Firestore の zaico_shipment_logs（保存できないときはこのブラウザに一時保存）
const ZAICO_LOG_COL = 'zaico_shipment_logs';
const ZAICO_LOG_LOCAL_KEY = 'zaico_shipment_logs_local';
let zaicoLogs = [];
let zaicoLogsLoaded = false;
let logProblemOnly = false;
let logOpenOnly = false;
let logView = 'byLog';

function localDateStr(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// 送信結果から、1回分の履歴データを作る
function buildZaicoLog({ kind, customerName, slipNum, validItems, notSentItems, failures, unknownGap = 0, registered = null, errorMessage = '' }) {
  const now = new Date();
  const failMap = new Map();
  (failures || []).forEach(f => { if (f.barcode) failMap.set(String(f.barcode), f); });
  const items = [];
  validItems.forEach(it => {
    const base = { barcode: String(it.barcode || ''), productName: it.productName || '', shelfNumber: it.shelfNumber || '', pickCount: it.pickCount, orderQty: it.orderQty, multiplier: it.multiplier };
    const f = failMap.get(String(it.barcode));
    if (kind === 'network') items.push({ ...base, result: 'check', reason: '通信エラーのため、zaicoに登録されたか不明です' });
    else if (kind === 'error') { items.push({ ...base, result: 'failed', reason: (f && f.reason) || errorMessage || '送信できませんでした' }); failMap.delete(String(it.barcode)); }
    else if (f) { items.push({ ...base, result: 'failed', reason: f.reason || 'zaicoに商品がないなどの理由で登録されませんでした' }); failMap.delete(String(it.barcode)); }
    else if (unknownGap) items.push({ ...base, result: 'check', reason: `送信${validItems.length}明細のうち${unknownGap}明細が未登録。どれが未登録かzaicoで確認してください` });
    else items.push({ ...base, result: 'registered', reason: '' });
  });
  // 送った明細と結びつかない「登録できなかった商品」も残す
  (failures || []).forEach(f => {
    if (f.barcode && !failMap.has(String(f.barcode))) return;
    if (!f.barcode && !f.productName) return;
    items.push({ barcode: f.barcode || '', productName: f.productName || '（商品名不明）', shelfNumber: f.shelfNumber || '', pickCount: f.pickCount, orderQty: '', multiplier: '', result: 'failed', reason: f.reason || '登録されませんでした' });
  });
  (notSentItems || []).forEach(n => items.push({ ...n, orderQty: '', multiplier: '', result: 'notSent' }));

  const count = r => items.filter(x => x.result === r).length;
  const counts = { registered: count('registered'), failed: count('failed'), notSent: count('notSent'), check: count('check') };
  const status = kind === 'success' ? (counts.failed || counts.notSent || counts.check ? 'partial' : 'ok') : 'error';
  return {
    id: `${localDateStr(now).replace(/-/g, '')}-${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}-${Math.random().toString(36).slice(2, 6)}`,
    createdAt: now.toISOString(),
    date: localDateStr(now),
    customerName: customerName || '',
    slipNum: slipNum ? String(slipNum) : '',
    status,
    kind,
    errorMessage: errorMessage || '',
    sentCount: validItems.length,
    registeredCountFromZaico: registered,
    counts,
    sourceFiles: (typeof uploadedFiles !== 'undefined' ? uploadedFiles : []).filter(f => f.type === 'order').map(f => f.name).slice(0, 20),
    handled: false,
    items
  };
}

function readLocalLogs() {
  try { return JSON.parse(localStorage.getItem(ZAICO_LOG_LOCAL_KEY) || '[]'); } catch (e) { return []; }
}
function writeLocalLogs(list) {
  try { localStorage.setItem(ZAICO_LOG_LOCAL_KEY, JSON.stringify(list.slice(0, 200))); return true; } catch (e) { return false; }
}

async function saveZaicoLog(log) {
  let ok = false;
  try {
    await setDoc(doc(db, ZAICO_LOG_COL, log.id), log);
    ok = true;
  } catch (err) {
    console.warn('zaico履歴をFirestoreに保存できませんでした。このブラウザに保存します', err);
    const list = readLocalLogs();
    list.unshift({ ...log, localOnly: true });
    ok = writeLocalLogs(list);
  }
  if (ok) {
    zaicoLogs = [{ ...log }, ...zaicoLogs.filter(x => x.id !== log.id)];
    if (document.getElementById('zaicoLogTab').classList.contains('active')) renderZaicoLogs();
  }
  return ok;
}

window.loadZaicoLogs = async () => {
  const area = document.getElementById('logArea');
  if (!zaicoLogsLoaded) area.innerHTML = '<p class="empty">履歴を読み込んでいます…</p>';
  let list = [];
  try {
    const snap = await getDocs(query(collection(db, ZAICO_LOG_COL), orderBy('createdAt', 'desc'), limit(500)));
    snap.forEach(d => list.push({ ...d.data(), id: d.id }));
  } catch (err) {
    console.warn(err);
    toast('履歴を読み込めませんでした（このブラウザの履歴だけ表示します）');
  }
  const local = readLocalLogs().filter(l => !list.some(x => x.id === l.id));
  zaicoLogs = [...list, ...local].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  zaicoLogsLoaded = true;
  renderZaicoLogs();
};

window.setLogRange = (days) => {
  const from = document.getElementById('logFrom'), to = document.getElementById('logTo');
  if (days === null) { from.value = ''; to.value = ''; }
  else { const d = new Date(); to.value = localDateStr(d); d.setDate(d.getDate() - days); from.value = localDateStr(d); }
  renderZaicoLogs();
};
window.toggleLogProblemOnly = () => {
  logProblemOnly = !logProblemOnly;
  document.getElementById('logOnlyProblem').classList.toggle('on', logProblemOnly);
  renderZaicoLogs();
};
window.toggleLogOpenOnly = () => {
  logOpenOnly = !logOpenOnly;
  document.getElementById('logOnlyOpen').classList.toggle('on', logOpenOnly);
  renderZaicoLogs();
};
window.setLogView = (v) => {
  logView = v;
  document.getElementById('logViewByLog').classList.toggle('on', v === 'byLog');
  document.getElementById('logViewProblems').classList.toggle('on', v === 'problems');
  renderZaicoLogs();
};

const isProblem = it => it.result === 'failed' || it.result === 'notSent' || it.result === 'check';
const logHasProblem = l => (l.items || []).some(isProblem);

function filteredZaicoLogs() {
  const from = document.getElementById('logFrom').value;
  const to = document.getElementById('logTo').value;
  const q = document.getElementById('logSearch').value.trim().toLowerCase();
  return zaicoLogs.filter(l => {
    if (from && l.date < from) return false;
    if (to && l.date > to) return false;
    if (logProblemOnly && !logHasProblem(l)) return false;
    if (logOpenOnly && (!logHasProblem(l) || l.handled)) return false;
    if (q) {
      const hay = [l.customerName, l.slipNum, ...(l.items || []).flatMap(it => [it.productName, it.barcode, it.shelfNumber])].join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function fmtLogTime(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return iso || '';
  const w = '日月火水木金土'[d.getDay()];
  return `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}(${w}) ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

const RESULT_LABEL = { registered: '登録OK', failed: '登録できず', notSent: '送信せず', check: '要確認' };
const RESULT_BADGE = { registered: 'badge-ok', failed: 'badge-fail', notSent: 'badge-warn', check: 'badge-upd' };
const RESULT_ROW = { registered: '', failed: 'row-fail', notSent: 'row-notsent', check: 'row-check' };

function logItemTable(items, withReason = true, actionFn = null) {
  return `<div class="table-wrap tall"><table><thead><tr>
    <th>結果</th><th>商品名</th><th>バーコード</th><th>棚番</th><th class="num">ピック数</th>${withReason ? '<th>理由・やること</th>' : ''}${actionFn ? '<th></th>' : ''}
  </tr></thead><tbody>${items.map(it => `<tr class="${RESULT_ROW[it.result] || ''}">
    <td><span class="badge ${RESULT_BADGE[it.result] || 'badge-muted'}">${RESULT_LABEL[it.result] || escapeHtml(it.result)}</span></td>
    <td class="prod-name">${escapeHtml(it.productName)}</td>
    <td>${it.barcode ? `<code>${escapeHtml(it.barcode)}</code>` : '<span class="empty">なし</span>'}</td>
    <td>${escapeHtml(it.shelfNumber) || '<span class="empty">なし</span>'}</td>
    <td class="num">${escapeHtml(it.pickCount)}</td>
    ${withReason ? `<td>${escapeHtml(it.reason)}</td>` : ''}${actionFn ? `<td>${actionFn(it)}</td>` : ''}
  </tr>`).join('')}</tbody></table></div>`;
}

function renderZaicoLogs() {
  const area = document.getElementById('logArea');
  const stats = document.getElementById('logStats');
  if (!zaicoLogsLoaded) return;
  const logs = filteredZaicoLogs();

  const sum = { registered: 0, failed: 0, notSent: 0, check: 0 };
  logs.forEach(l => (l.items || []).forEach(it => { if (sum[it.result] !== undefined) sum[it.result]++; }));
  const openCount = logs.filter(l => logHasProblem(l) && !l.handled).length;
  stats.innerHTML = `
    <span class="stat">送信した回数<b>${logs.length}</b></span>
    <span class="stat">登録できた明細<b>${sum.registered}</b></span>
    <span class="stat ${sum.failed ? 'alert' : ''}">登録できなかった<b>${sum.failed}</b></span>
    <span class="stat ${sum.notSent ? 'warn' : ''}">送信しなかった<b>${sum.notSent}</b></span>
    ${sum.check ? `<span class="stat info">要確認<b>${sum.check}</b></span>` : ''}
    <span class="stat ${openCount ? 'alert' : ''}">未対応の回<b>${openCount}</b></span>`;

  if (!zaicoLogs.length) { area.innerHTML = '<div class="notice">まだ履歴がありません。「出荷処理」タブでzaicoに出庫指示を送信すると、ここに記録されます。</div>'; return; }
  if (!logs.length) { area.innerHTML = '<div class="notice">条件に合う履歴がありません。</div>'; return; }

  if (logView === 'problems') {
    const rows = [];
    logs.forEach(l => (l.items || []).filter(isProblem).forEach(it => rows.push({ l, it })));
    if (!rows.length) { area.innerHTML = '<div class="notice">この条件では、登録できなかった商品はありません。</div>'; return; }
    area.innerHTML = `<div class="table-wrap tall"><table><thead><tr>
      <th>送信日時</th><th>取引先</th><th>伝票番号</th><th>結果</th><th>商品名</th><th>バーコード</th><th>棚番</th><th class="num">ピック数</th><th>理由・やること</th><th>対応</th>
    </tr></thead><tbody>${rows.map(({ l, it }) => `<tr class="${l.handled ? '' : RESULT_ROW[it.result]}">
      <td style="white-space:nowrap">${escapeHtml(fmtLogTime(l.createdAt))}</td>
      <td>${escapeHtml(l.customerName)}</td>
      <td>${escapeHtml(l.slipNum) || '<span class="empty">なし</span>'}</td>
      <td><span class="badge ${RESULT_BADGE[it.result]}">${RESULT_LABEL[it.result]}</span></td>
      <td class="prod-name">${escapeHtml(it.productName)}</td>
      <td>${it.barcode ? `<code>${escapeHtml(it.barcode)}</code>` : '<span class="empty">なし</span>'}</td>
      <td>${escapeHtml(it.shelfNumber)}</td>
      <td class="num">${escapeHtml(it.pickCount)}</td>
      <td>${escapeHtml(it.reason)}</td>
      <td>${l.handled ? '<span class="badge badge-done">対応済み</span>' : `${(it.result === 'failed' || it.result === 'notSent') ? `<button class="btn btn-primary btn-sm" onclick="resendZaicoProblems('${escapeHtml(l.id)}')">未登録分を送る</button> ` : ''}<button class="btn btn-ghost btn-sm" onclick="setZaicoLogHandled('${escapeHtml(l.id)}', true)">対応済みにする</button>`}</td>
    </tr>`).join('')}</tbody></table></div>
    <p class="bulk-help">「未登録分を送る」「対応済みにする」は、その回（同じ送信）の未登録商品すべてが対象です。</p>`;
    return;
  }

  area.innerHTML = `<div class="log-list">${logs.map(l => {
    const items = l.items || [];
    const failed = items.filter(it => it.result === 'failed');
    const check = items.filter(it => it.result === 'check');
    const notSent = items.filter(it => it.result === 'notSent');
    const okItems = items.filter(it => it.result === 'registered');
    const problem = failed.length + check.length + notSent.length > 0;
    const cls = ['log-card', problem ? 'has-problem' : '', l.handled ? 'handled' : '', l.status === 'error' ? 'is-error' : ''].join(' ');
    const statusBadge = l.status === 'error' ? '<span class="badge badge-fail">送信エラー</span>'
      : problem ? (l.handled ? '<span class="badge badge-done">対応済み</span>' : '<span class="badge badge-fail">未対応あり</span>')
      : '<span class="badge badge-ok">すべて登録OK</span>';
    return `<details class="${cls}" ${problem && !l.handled ? 'open' : ''}>
      <summary>
        <span class="log-time">${escapeHtml(fmtLogTime(l.createdAt))}</span>
        <span class="log-cust">${escapeHtml(l.customerName)}</span>
        <span class="log-slip">伝票番号 ${escapeHtml(l.slipNum) || 'なし'}</span>
        ${statusBadge}
        ${l.localOnly ? '<span class="badge badge-muted">このブラウザにだけ保存</span>' : ''}
        <span class="log-counts">
          <span class="stat">登録OK<b>${okItems.length}</b></span>
          ${failed.length ? `<span class="stat alert">登録できず<b>${failed.length}</b></span>` : ''}
          ${check.length ? `<span class="stat info">要確認<b>${check.length}</b></span>` : ''}
          ${notSent.length ? `<span class="stat warn">送信せず<b>${notSent.length}</b></span>` : ''}
        </span>
      </summary>
      <div class="log-body">
        ${l.errorMessage ? `<div class="log-msg">${escapeHtml(l.errorMessage)}</div>` : ''}
        ${failed.length ? `<div class="log-sub danger">登録できなかった商品 ${failed.length}件</div>${l.handled ? '' : `<div class="todo-steps">やること<ol><li>zaicoに、このバーコードの商品を登録する（すでにあればバーコードが合っているか確認）</li><li>下の「この回の未登録分だけzaicoに送る」を押す</li></ol>※登録OKだった商品は送られないので、二重出庫にはなりません</div>`}${logItemTable(failed)}` : ''}
        ${check.length ? `<div class="log-sub">要確認 ${check.length}件</div>${logItemTable(check)}` : ''}
        ${notSent.length ? `<div class="log-sub warn">送信しなかった行 ${notSent.length}件</div>${l.handled ? '' : `<div class="todo-steps">やること<ol><li>右の「zaicoから選ぶ」でzaicoの商品を選ぶ（商品マスタに自動で登録されます）</li><li>下の「この回の未登録分だけzaicoに送る」を押す</li></ol></div>`}${logItemTable(notSent, true, l.handled ? null : it => (it.skuCodes && it.skuCodes.length) ? `<button class="btn btn-ghost btn-sm" style="white-space:nowrap" onclick="linkNotSentFromZaico('${escapeHtml(l.id)}', ${(l.items || []).indexOf(it)})">zaicoから選ぶ</button>` : '<span class="empty">商品マスタタブで登録</span>')}` : ''}
        ${okItems.length ? `<details class="log-ok-items" ${problem ? '' : 'open'}><summary>登録できた商品 ${okItems.length}件を表示</summary>${logItemTable(okItems, false)}</details>` : ''}
        <div class="log-actions">
          ${problem ? (l.handled
            ? `<button class="btn btn-ghost btn-sm" onclick="setZaicoLogHandled('${escapeHtml(l.id)}', false)">未対応に戻す</button><span class="muted">${l.handledAt ? escapeHtml(fmtLogTime(l.handledAt)) + ' に対応済み' : ''}</span>`
            : `${(failed.length || notSent.length) ? `<button class="btn btn-primary btn-sm" onclick="resendZaicoProblems('${escapeHtml(l.id)}')">この回の未登録分だけzaicoに送る</button>` : ''}<button class="btn btn-ghost btn-sm" onclick="setZaicoLogHandled('${escapeHtml(l.id)}', true)">対応済みにする</button><span class="muted">${check.length ? '要確認の商品はzaicoの伝票を見て、足りない分を手で出庫してから押してください' : '手で出庫した場合はこちらを押してください'}</span>`) : ''}
          ${l.handledNote ? `<span class="muted">${escapeHtml(l.handledNote)}</span>` : ''}
          ${l.resendOf ? '<span class="badge badge-muted">送り直し分</span>' : ''}
          ${l.sourceFiles && l.sourceFiles.length ? `<span class="muted">受注CSV：${escapeHtml(l.sourceFiles.join('、'))}</span>` : ''}
        </div>
      </div>
    </details>`;
  }).join('')}</div>`;
}
window.renderZaicoLogs = renderZaicoLogs;

window.setZaicoLogHandled = async (id, handled) => {
  const log = zaicoLogs.find(l => l.id === id);
  if (!log) return;
  const patch = { handled, handledAt: handled ? new Date().toISOString() : '' };
  try {
    if (log.localOnly) {
      writeLocalLogs(readLocalLogs().map(l => l.id === id ? { ...l, ...patch } : l));
    } else {
      await setDoc(doc(db, ZAICO_LOG_COL, id), patch, { merge: true });
    }
    Object.assign(log, patch);
    renderZaicoLogs();
    toast(handled ? '対応済みにしました' : '未対応に戻しました');
  } catch (err) {
    console.error(err);
    alert('保存できませんでした：' + err.message);
  }
};

window.exportZaicoLogCsv = () => {
  const logs = filteredZaicoLogs();
  if (!logs.length) { alert('書き出す履歴がありません。'); return; }
  const rows = [['送信日時', '取引先', '伝票番号', '結果', '商品名', 'バーコード', '棚番', 'ピック数', '理由', '対応']];
  logs.forEach(l => (l.items || []).forEach(it => rows.push([
    fmtLogTime(l.createdAt), l.customerName, l.slipNum, RESULT_LABEL[it.result] || it.result, it.productName, it.barcode, it.shelfNumber, it.pickCount, it.reason,
    isProblem(it) ? (l.handled ? '対応済み' : '未対応') : ''
  ])));
  downloadUtf8Csv(rows, `zaico出庫履歴_${localDateStr(new Date())}.csv`);
};

/* ---------- zaicoの在庫一覧（マスタ登録用） ---------- */
// サーバー（apiListZaicoInventories）が zaico API の在庫一覧を全ページ取ってきて返す
let zaicoInv = [];
let zaicoInvLoadedAt = null;
let zaicoInvLoading = null;

let zaicoInvProgress = null; // 読み込み中の件数を画面に出すための関数
const ZAICO_INV_LS = 'zaico_inv_cache_v1';
function readZaicoInvCache() {
  try {
    const c = JSON.parse(localStorage.getItem(ZAICO_INV_LS) || 'null');
    if (c && Array.isArray(c.items) && c.at) { zaicoInv = c.items; zaicoInvLoadedAt = new Date(c.at); return true; }
  } catch (e) {}
  return false;
}
function writeZaicoInvCache() {
  try { localStorage.setItem(ZAICO_INV_LS, JSON.stringify({ at: zaicoInvLoadedAt.toISOString(), items: zaicoInv })); } catch (e) { console.warn('在庫一覧を端末に保存できませんでした', e); }
}
/* ---------- zaicoの在庫の「写し」（zaico_inventory_cache）----------
   依頼まとめ管理・配送管理アプリと同じものを見る。関数が10分ごと（7〜21時）に作り直し、
   在庫修正・削除の直後はその商品だけ patches に入る。読めないときは今までどおりzaicoから直接取り寄せる */
const URL_SYNC_ZAICO_INVENTORY = "https://asia-northeast1-souko-2de57.cloudfunctions.net/apiSyncZaicoInventory";
const ZINV = { meta: null, base: null, baseV: null, patches: new Map(), on: false, failed: false, asked: false, ready: null, readyFn: null };
function zinvStart() {
  if (typeof ZaicoCache === 'undefined') { ZINV.failed = true; return Promise.resolve(false); }   // zaico-cache.js がないときはzaicoから直接読む
  if (ZINV.on || ZINV.failed) return ZINV.ready;
  ZINV.on = true;
  ZINV.ready = new Promise(res => { ZINV.readyFn = res; });
  const ref = doc(db, 'zaico_inventory_cache', 'current');
  const fail = e => { console.warn('在庫の写しを読めないため、zaicoから直接取り寄せます', e); ZINV.failed = true; ZINV.on = false; if (ZINV.readyFn) ZINV.readyFn(false); };
  onSnapshot(ref, async snap => {
    const m = snap.data();
    if (!m) {   // まだ写しがない → 作ってもらう（できるまで待つ）
      if (!ZINV.asked) {   // ログインのしるしを付けて頼む。失敗の返事が来たら、待たずにzaicoから直接読む
        ZINV.asked = true;
        zaicoIdTokenOrEmpty()
          .then(idToken => fetch(URL_SYNC_ZAICO_INVENTORY, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ by: 'まとまるくん', idToken }) }))
          .then(async r => {
            let d = null; try { d = await r.json(); } catch (_) {}
            if (!r.ok || (d && d.success === false)) throw new Error((d && d.error) || ('在庫の写しを作れませんでした（' + r.status + '）'));
          })
          .catch(fail);
      }
      return;
    }
    ZINV.meta = m;
    if (ZINV.baseV !== m.v) {
      const ps = await getDocs(collection(ref, 'parts'));
      const base = ZaicoCache.join(m, ps.docs.map(d => d.data()));   // 組み立て方は zaico-cache.js（共通）
      if (!base || ZINV.meta.v !== m.v) return;   // 書き込みの途中
      ZINV.base = base; ZINV.baseV = m.v;
    }
    zinvApply();
  }, fail);
  onSnapshot(collection(ref, 'patches'), snap => {
    snap.docChanges().forEach(c => c.type === 'removed' ? ZINV.patches.delete(c.doc.id) : ZINV.patches.set(c.doc.id, c.doc.data()));
    zinvApply();
  }, fail);
  return ZINV.ready;
}
// 写し＋そのあとの変更を合わせて zaicoInv にする（開いている画面があれば描き直す）
function zinvApply() {
  if (!ZINV.base || !ZINV.meta) return;
  zaicoInv = ZaicoCache.applyPatches(ZINV.base, ZINV.patches, ZINV.meta).map(x => ({ id: x.id, title: String(x.title || ''), code: String(x.code || '').trim(),
    place: String(x.place || '').trim(), quantity: x.quantity ?? '', unit: x.unit || '', category: x.category || '' }));
  zaicoInvLoadedAt = new Date(ZINV.meta.at || Number(ZINV.meta.v));
  writeZaicoInvCache();
  if (ZINV.readyFn) { ZINV.readyFn(true); ZINV.readyFn = null; }
  try { if (zp) renderZaicoPicker(); } catch (e) {}
  try { if (typeof renderZaicoInvTable === 'function' && document.getElementById('zaicoInvArea') && zaicoInvMasters.length) renderZaicoInvTable(); } catch (e) {}   // 商品マスタタブで一覧を出しているときだけ
}
async function loadZaicoInventories(force = false) {
  if (!ZINV.failed) {
    if (force) {
      if (zaicoInvProgress) zaicoInvProgress(0);
      try {
        const idToken = await zaicoIdTokenOrEmpty();
        const res = await fetch(URL_SYNC_ZAICO_INVENTORY, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ by: 'まとまるくん', idToken }) });
        const d = await res.json();
        if (!d.success) throw new Error(d.error || '更新できませんでした');
      } catch (e) { console.warn('在庫の写しを更新できなかったので、zaicoから直接取り寄せます', e); return loadZaicoInventoriesDirect(true); }
    }
    const ok = await Promise.race([zinvStart(), new Promise(r => setTimeout(() => r(null), 60000))]);
    if (ok && !force) return zaicoInv;
    if (force && ZINV.baseV) {   // 作り直した写しが届くまで少し待つ
      for (let i = 0; i < 30 && ZINV.meta && Date.now() - Number(ZINV.meta.v) > 120000; i++) await new Promise(r => setTimeout(r, 1000));
      return zaicoInv;
    }
    if (ok) return zaicoInv;
  }
  return loadZaicoInventoriesDirect(force);
}
async function loadZaicoInventoriesDirect(force = false) {
  if (!force && !zaicoInvLoadedAt) readZaicoInvCache(); // 前回読み込んだ一覧があればすぐ使う
  if (zaicoInvLoadedAt && !force) return zaicoInv;
  if (zaicoInvLoading) return zaicoInvLoading;
  zaicoInvLoading = (async () => {
    const all = [];
    let page = 1;
    const idToken = await zaicoIdToken();
    for (let guard = 0; page && guard < 200; guard++) {
      let res;
      try {
        res = await fetch(`${URL_LIST_ZAICO_INVENTORIES}?page=${page}&pages=10&idToken=${encodeURIComponent(idToken)}`);
      } catch (err) {
        throw new Error('zaico在庫一覧の関数につながりませんでした（Failed to fetch）。関数がデプロイされているか、外から呼び出せる設定になっているか確認してください。');
      }
      let data;
      try { data = await res.json(); }
      catch (e) { throw new Error(`zaico在庫一覧の関数から正しい返事がありませんでした（${res.status}）`); }
      if (!data.success) throw new Error(data.error || 'zaicoの在庫一覧を取得できませんでした');
      (data.items || []).forEach(x => all.push({
        id: x.id, title: String(x.title || ''), code: String(x.code || '').trim(),
        place: String(x.place || '').trim(), quantity: x.quantity ?? '', unit: x.unit || '', category: x.category || ''
      }));
      if (zaicoInvProgress) zaicoInvProgress(all.length);
      page = data.nextPage || null;
    }
    zaicoInv = all;
    zaicoInvLoadedAt = new Date();
    writeZaicoInvCache();
    return zaicoInv;
  })();
  try { return await zaicoInvLoading; } finally { zaicoInvLoading = null; }
}

const normKey = v => toHalf(String(v || '')).toLowerCase().replace(/\s+/g, '');
function searchZaicoInv(q, list = zaicoInv) {
  const words = toHalf(String(q || '')).toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return list;
  return list.filter(x => {
    const hay = normKey(`${x.title} ${x.code} ${x.place} ${x.category}`);
    return words.every(w => hay.includes(w.replace(/\s+/g, '')));
  });
}

// ---- 選択ダイアログ ----
// 候補の並び：バーコード一致 → 型番などの英数字が一致 → 商品名が似ている 順
function hintTokens(hint) {
  const name = toHalf(String(hint.name || '')).toLowerCase();
  const codes = (hint.codes || []).map(c => normKey(c)).filter(c => c.length >= 3);
  const alnum = (name.match(/[a-z0-9][a-z0-9\-_.]{2,}/g) || []).map(t => t.replace(/[\-_.]/g, ''));
  const jp = name.replace(/[a-z0-9\s\-_.()（）【】\[\]／/・,、。]+/g, ' ').trim();
  const grams = new Set();
  jp.split(/\s+/).forEach(w => { for (let i = 0; i < w.length - 1; i++) grams.add(w.slice(i, i + 2)); });
  return { codes, alnum: [...new Set([...alnum, ...codes])], grams };
}
function scoreZaicoItem(x, t) {
  const code = normKey(x.code);
  const hay = normKey(`${x.title} ${x.code}`).replace(/[\-_.]/g, '');
  let sc = 0;
  if (code && t.codes.includes(code)) sc += 1000;
  t.alnum.forEach(a => { if (a && hay.includes(a)) sc += 80; });
  if (t.grams.size) {
    const title = toHalf(x.title).toLowerCase();
    let hit = 0;
    t.grams.forEach(g => { if (title.includes(g)) hit++; });
    sc += Math.round(40 * hit / t.grams.size);
  }
  return sc;
}

let zp = null; // 今開いているダイアログの設定
// 新商品の登録で最後に選んだストア（続けて登録するときに同じストアを初めから選んでおく）
let zpLastStore = '';
window.openZaicoPicker = async ({ title = '', hint = {}, needShelf = false, shelfFor = null, storeFor = null, onPick, onSkip = null, multi = false, addedQty = null, basket = null, onClose = null }) => {
  zp = { hint, tokens: hintTokens(hint), needShelf, shelfFor: shelfFor || (x => x.place || ''), storeFor, onPick, onSkip, selected: null, multi, addedQty, basket, onClose };
  if (needShelf) loadShelfStores().then(() => { if (zp && zp.selected) renderZaicoPicker(); });
  document.getElementById('zpSkip').classList.toggle('hidden', !onSkip);
  document.getElementById('zpTarget').textContent = title;
  document.getElementById('zpSearch').value = '';
  document.getElementById('zaicoPicker').classList.add('open');
  const list = document.getElementById('zpList');
  if (!zaicoInvLoadedAt) readZaicoInvCache();
  if (!zaicoInvLoadedAt) {
    list.innerHTML = '<p class="empty">zaicoの在庫一覧を読み込んでいます…（初回だけ時間がかかります）</p>';
    zaicoInvProgress = n => { list.innerHTML = `<p class="empty">zaicoの在庫一覧を読み込んでいます…（${n.toLocaleString()}件）</p>`; };
    try { await loadZaicoInventories(); }
    catch (err) { list.innerHTML = `<div class="notice warn">読み込めませんでした：${escapeHtml(err.message)}</div>`; return; }
  }
  renderZaicoPicker();
};
window.closeZaicoPicker = () => { const cb = zp && zp.onClose; document.getElementById('zaicoPicker').classList.remove('open'); zp = null; if (cb) cb(); };
window.skipZaicoPicker = () => { const cb = zp && zp.onSkip; closeZaicoPicker(); if (cb) cb(); };
window.reloadZaicoPicker = async () => {
  const list = document.getElementById('zpList');
  list.innerHTML = '<p class="empty">zaicoから読み直しています…</p>';
  zaicoInvProgress = n => { list.innerHTML = `<p class="empty">zaicoから読み直しています…（${n.toLocaleString()}件）</p>`; };
  try { await loadZaicoInventories(true); renderZaicoPicker(); }
  catch (err) { list.innerHTML = `<div class="notice warn">読み込めませんでした：${escapeHtml(err.message)}</div>`; }
};
let zpShown = [];
window.renderZaicoPicker = () => {
  if (!zp) return;
  const q = document.getElementById('zpSearch').value.trim();
  let list = q ? searchZaicoInv(q) : zaicoInv;
  if (q && !list.length) list = searchZaicoInv(q.split(/\s+/)[0]);
  const scored = list.map(x => ({ x, sc: scoreZaicoItem(x, zp.tokens) }));
  scored.sort((a, b) => (b.sc - a.sc) || (a.x.code ? 0 : 1) - (b.x.code ? 0 : 1));
  const shown = q ? scored : scored.filter(o => o.sc > 0);
  zpShown = shown.slice(0, 60).map(o => o.x);
  const area = document.getElementById('zpList');
  const age = `<div class="zp-age">zaicoの在庫 ${zaicoInv.length.toLocaleString()}件・${escapeHtml(fmtLogTime(zaicoInvLoadedAt.toISOString()))} 時点（新しく登録した商品が出ないときは「zaicoから読み直す」）</div>`;
  const sel = zp.multi ? null : zp.selected;
  const basketHtml = zp.multi && zp.basket ? zp.basket() : '';
  const selHtml = sel ? `<div class="zp-sel">
      <div class="t">${escapeHtml(sel.title)}</div>
      <div class="m">バーコード <code>${escapeHtml(sel.code)}</code>${sel.place ? `・保管場所 ${escapeHtml(sel.place)}` : ''}</div>
      <div class="row">
        ${zp.needShelf ? `${storeSelectHtml('zpStore', zp.store || '', 'class="zp-store" title="ストアを選ぶと棚番が自動で入ります" onchange="zpStoreChanged()"', 'ストアを選ぶ')}<input type="text" id="zpShelf" value="${escapeHtml(zp.shelf ?? zp.shelfFor(sel))}" placeholder="棚番（ストアを選ぶと自動で入ります）" oninput="if(zp) zp.shelf = this.value" onkeydown="if(event.key==='Enter'){event.preventDefault();confirmZaicoPick()}">` : ''}
        <button class="btn btn-primary" onclick="confirmZaicoPick()">この商品で登録</button>
        <button class="btn btn-ghost btn-sm" onclick="zpClearSel()">選び直す</button>
      </div></div>` : '';
  let body;
  if (!zpShown.length) {
    body = q ? '<p class="empty">見つかりません。言葉を短くするか、型番やJANの一部で探してください。zaicoにない商品は、先にzaicoで登録してください。</p>'
             : '<p class="empty">候補が見つかりませんでした。上の欄に商品名・型番・JANの一部を入れて探してください。</p>';
  } else {
    body = `<p class="empty" style="margin:0 0 6px">${q ? `「${escapeHtml(q)}」で ${shown.length}件` : 'この商品に近い候補'}${shown.length > 60 ? '（上位60件）' : ''}　※${zp.multi ? 'タップするたびに1個ずつ追加されます' : 'タップして選んでください'}</p>
    <div class="zp-cards">${zpShown.map((x, k) => {
      const exact = x.code && zp.tokens.codes.includes(normKey(x.code));
      const added = zp.multi && zp.addedQty ? zp.addedQty(x) : 0;
      return `<button type="button" class="zp-card ${x.code ? '' : 'disabled'} ${added ? 'added' : ''}" ${x.code ? `onclick="zpSelect(${k})"` : 'disabled'}>
        <div class="t">${escapeHtml(x.title)}${exact ? '<span class="tag">バーコード一致</span>' : ''}${added ? `<span class="tag tag-added">✓ 追加済み ×${added}</span>` : ''}</div>
        <div class="m"><span>${x.code ? `JAN <code>${escapeHtml(x.code)}</code>` : 'バーコードなし（zaicoで登録が必要）'}</span>${x.place ? `<span>保管場所 ${escapeHtml(x.place)}</span>` : ''}<span>在庫 ${escapeHtml(x.quantity)}${escapeHtml(x.unit)}</span></div>
      </button>`;
    }).join('')}</div>`;
  }
  const keepTop = area.scrollTop;
  area.innerHTML = basketHtml + selHtml + age + body;
  if (zp.multi) area.scrollTop = keepTop;
  if (sel) { area.scrollTop = 0; const el = document.getElementById('zpShelf'); if (el && !el.value) el.focus(); }
};
window.zpSelect = async (k) => {
  if (!zp) return;
  const x = zpShown[k];
  if (zp.multi) { await zp.onPick(x, zp.shelfFor(x)); if (zp) renderZaicoPicker(); return; }
  zp.selected = x;
  zp.shelf = undefined;
  zp.store = '';
  if (zp.needShelf) {
    // 棚番がまだないときは、前に選んだストア（受注の行で選んであればそのストア）で棚番を振っておく
    const cur = toHalf(String(zp.shelfFor(x) || '')).trim();
    const store = (zp.storeFor && zp.storeFor()) || zpLastStore;
    if (store && shelfStores.some(st => st.name === store)) {
      zp.store = store;
      if (!cur || !shelfStores.some(st => st.code && cur.toUpperCase().startsWith(st.code + '-'))) zpApplyStore(x, store, false);
    }
  }
  renderZaicoPicker();
};
window.zpClearSel = () => { if (!zp) return; zp.selected = null; zp.shelf = undefined; renderZaicoPicker(); };
// ストアから棚番を決めて入れる（同じバーコードの商品がもうそのストアにあればその棚番）
function zpApplyStore(x, store, notify) {
  const same = shelfOfSameBarcode(store, x && x.code);
  if (same) { zp.shelf = same; if (notify) toast(`同じ商品が ${same} にあるので、その棚番を入れました`); return true; }
  const reserved = [...document.querySelectorAll('#pickResultArea input[id^="shelf_"]')].map(el => el.value);
  const r = nextShelfFor(store, reserved);
  if (r.error) { alert(r.error); return false; }
  zp.shelf = r.shelf;
  if (notify) toast(`棚番 ${r.shelf} を入れました（「この商品で登録」で確定します）`);
  return true;
}
window.zpStoreChanged = () => {
  if (!zp || !zp.selected) return;
  const store = (document.getElementById('zpStore') || {}).value || '';
  zp.store = store;
  const shelfEl = document.getElementById('zpShelf');
  if (shelfEl) zp.shelf = shelfEl.value;
  if (store) { zpLastStore = store; zpApplyStore(zp.selected, store, true); }
  renderZaicoPicker();
};
window.confirmZaicoPick = async () => {
  if (!zp || !zp.selected) return;
  let shelf = '';
  if (zp.needShelf) {
    shelf = toHalf((document.getElementById('zpShelf') || {}).value || '').trim();
    if (!shelf) { alert('ストアを選ぶか、棚番を入力してください。'); return; }
  }
  const x = zp.selected, cb = zp.onPick;
  const store = zp.needShelf ? ((document.getElementById('zpStore') || {}).value || '') : '';
  if (store) zpLastStore = store;
  closeZaicoPicker();
  if (cb) await cb(x, shelf, store);
};

// ---- 出荷処理タブ：ピック表の行から ----
window.pickFromZaicoForRow = (i, extra = {}) => {
  syncInputs();
  const g = pickGroups[i];
  if (!g) return;
  openZaicoPicker({
    title: `${extra.prefix || ''}受注の商品：${g.productName}（SKU ${g.skus.map(s => s.skuCode).filter(Boolean).join('、') || 'なし'}）`,
    hint: { name: g.productName, codes: [g.barcode, ...g.skus.map(s => s.skuCode)] },
    needShelf: true,
    shelfFor: x => g.shelfNumber || x.place || '',
    storeFor: () => (g.skus.find(s => s.store) || {}).store || '',
    onSkip: extra.onSkip,
    onPick: async (x, shelf, store) => {
      await applyZaicoToGroup(g, x, shelf, store);
      if (extra.onDone) extra.onDone();
    }
  });
};

// zaicoの商品をピック行に当てはめて保存（棚番がなければ聞く）
async function applyZaicoToGroup(g, x, shelf, store = '') {
  if (!shelf) { toast('棚番がないため保存していません。棚番を入れて「保存」を押してください'); return false; }
  const targets = g.skus.filter(s => s.skuCode);
  if (!targets.length) { alert('SKUコードがない商品はマスタに保存できません。'); return false; }
  try {
    g.barcode = x.code;
    g.shelfNumber = shelf;
    for (const s of targets) {
      s.barcode = x.code;
      s.shelfNumber = shelf;
      if (store) s.store = store;
      s.zaicoItemId = String(x.id); s.zaicoItemIdBarcode = x.code;
      await saveSkuMaster(s);
      s.status = 'REGISTERED';
    }
    regroup();
    renderPickSection();
    updateButtons();
    toast('商品マスタに登録しました');
    return true;
  } catch (err) {
    console.error(err);
    alert('保存できませんでした：' + err.message);
    return false;
  }
}

// 未登録の行を1件ずつ、zaicoの選択画面で登録していく
window.startZaicoRegisterFlow = () => {
  syncInputs();
  const queue = pickGroups.filter(g => g.unregistered).map(g => g.key);
  if (!queue.length) { toast('未登録の行はありません'); return; }
  let pos = 0;
  const next = () => {
    while (pos < queue.length) {
      const i = pickGroups.findIndex(g => g.key === queue[pos] && g.unregistered);
      pos++;
      if (i >= 0) {
        pickFromZaicoForRow(i, { prefix: `（${pos}/${queue.length}件目）`, onSkip: next, onDone: next });
        return;
      }
    }
    const left = pickGroups.filter(g => g.unregistered).length;
    alert(left ? `最後まで確認しました。\nまだ未登録が ${left} 件あります（飛ばした商品・セット品など）。` : 'すべて登録できました。');
  };
  next();
};

// 受注CSVの商品名などから取ったバーコードがzaicoと一致する行を、まとめて登録
window.autoLinkByBarcode = async () => {
  syncInputs();
  const area = document.getElementById('pickResultArea');
  let inv;
  try { toast('zaicoの在庫一覧を読み込んでいます…'); inv = await loadZaicoInventories(); }
  catch (err) { alert('zaicoの在庫一覧を読み込めませんでした：' + err.message); return; }
  const byCode = new Map(inv.filter(x => x.code).map(x => [x.code, x]));
  const hits = pickGroups.filter(g => g.unregistered && g.barcode && byCode.has(g.barcode) && g.skus.some(s => s.skuCode));
  if (!hits.length) { alert('バーコードがzaicoと一致する未登録の行はありませんでした。\n「未登録を1件ずつzaicoから登録する」で選んでください。'); return; }
  const noShelf = hits.filter(g => !g.shelfNumber && !byCode.get(g.barcode).place);
  const ok = hits.filter(g => !noShelf.includes(g));
  if (!ok.length) { alert(`一致した ${hits.length} 件は、棚番もzaicoの保管場所も空のため登録できません。\n棚番を入れて「保存」を押してください。`); return; }
  if (!confirm(`zaicoとバーコードが一致した ${ok.length} 件を商品マスタに登録します。\n棚番が空の行は、zaicoの保管場所を棚番として入れます。\n\n${ok.map(g => `・${g.productName}（${g.barcode}／棚番 ${g.shelfNumber || byCode.get(g.barcode).place}）`).join('\n')}${noShelf.length ? `\n\n※棚番が決められない ${noShelf.length} 件は登録しません` : ''}`)) return;
  let done = 0;
  for (const g of ok) {
    const x = byCode.get(g.barcode);
    const shelf = g.shelfNumber || x.place;
    try {
      for (const s of g.skus.filter(s => s.skuCode)) {
        s.barcode = x.code; s.shelfNumber = shelf;
        s.zaicoItemId = String(x.id); s.zaicoItemIdBarcode = x.code;
        await saveSkuMaster(s);
        s.status = 'REGISTERED';
      }
      done++;
    } catch (err) { console.error(err); }
  }
  regroup();
  renderPickSection();
  updateButtons();
  alert(`${done} 件を登録しました。${pickGroups.filter(g => g.unregistered).length ? '\n残りは「未登録を1件ずつzaicoから登録する」で選んでください。' : ''}`);
};

// ---- 履歴タブ：送信しなかった商品から ----
window.linkNotSentFromZaico = (logId, idx) => {
  const log = zaicoLogs.find(l => l.id === logId);
  const it = log && (log.items || [])[idx];
  if (!it) return;
  openZaicoPicker({
    title: `受注の商品：${it.productName}（SKU ${(it.skuCodes || []).join('、')}）`,
    hint: { name: it.productName, codes: [it.barcode, ...(it.skuCodes || [])] },
    needShelf: true,
    shelfFor: x => it.shelfNumber || x.place || '',
    onPick: async (x, shelf, store) => {
      try {
        // セット品かどうかは、その商品だけ読んで確かめる（商品マスタを全件読んでいた）
        const setSkus = [];
        for (const c of it.skuCodes) {
          const d = await getDoc(doc(db, 'product_masters', c));
          if (d.exists() && d.data().isSet) setSkus.push(c);
        }
        if (setSkus.length) { alert('この商品はセット品です。商品マスタタブの「セット品の登録」で中身を設定してください。'); return; }
        for (const sku of it.skuCodes) {
          masterMapCache = null; await setDoc(doc(db, 'product_masters', sku), {
            skuCode: sku, barcode: x.code, shelfNumber: shelf,
            productName: it.productName || x.title, zaicoItemId: x.id, updatedAt: new Date(),
            ...(store ? { store } : {})
          }, { merge: true });
        }
        const items = log.items.map((y, k) => k === idx ? { ...y, barcode: x.code, shelfNumber: shelf, reason: 'zaicoから商品マスタに登録済み。「未登録分だけzaicoに送る」で送れます' } : y);
        onMasterChanged();
        await patchZaicoLog(logId, { items });
        renderZaicoLogs();
        toast('商品マスタに登録しました');
      } catch (err) {
        console.error(err);
        alert('登録できませんでした：' + err.message);
      }
    }
  });
};

// ---- 商品マスタタブ：zaicoの在庫一覧から登録 ----
let zaicoInvMasters = [];
window.loadZaicoInvForMaster = async (force = false) => {
  const area = document.getElementById('zaicoInvArea');
  if (!force && !zaicoInvLoadedAt) readZaicoInvCache();
  area.innerHTML = '<p class="empty">zaicoの在庫一覧と商品マスタを読み込んでいます…</p>';
  zaicoInvProgress = n => { area.innerHTML = `<p class="empty">zaicoの在庫一覧を読み込んでいます…（${n.toLocaleString()}件）</p>`; };
  try {
    const [, masterMap] = await Promise.all([loadZaicoInventories(force), loadMasterMap(), loadShelfStores()]);
    zaicoInvMasters = [];
    masterMap.forEach((d, id) => zaicoInvMasters.push({ id, ...d }));
    renderZaicoInvTable();
  } catch (err) {
    area.innerHTML = `<div class="notice warn">読み込めませんでした：${escapeHtml(err.message)}</div>`;
  }
};
let zaicoInvShown = [];
window.renderZaicoInvTable = () => {
  const area = document.getElementById('zaicoInvArea');
  if (!zaicoInvLoadedAt) return;
  const skusByBc = new Map();
  zaicoInvMasters.forEach(m => {
    const bc = String(m.barcode || '').trim();
    if (!bc) return;
    if (!skusByBc.has(bc)) skusByBc.set(bc, []);
    skusByBc.get(bc).push(m.skuCode || m.id);
  });
  zaicoInvMasters.filter(m => m.isSet).forEach(m => (m.components || []).forEach(c => {
    const bc = String(c.barcode || '').trim();
    if (!bc) return;
    if (!skusByBc.has(bc)) skusByBc.set(bc, []);
    skusByBc.get(bc).push(`${m.skuCode || m.id}（セット）`);
  }));
  const unlinkedOnly = document.getElementById('zaicoInvUnlinkedOnly').checked;
  const all = searchZaicoInv(document.getElementById('zaicoInvSearch').value);
  const list = all.filter(x => !unlinkedOnly || !skusByBc.has(x.code));
  zaicoInvShown = list.slice(0, 100);
  const noCode = zaicoInv.filter(x => !x.code).length;
  if (!zaicoInvShown.length) { area.innerHTML = `<div class="notice">${unlinkedOnly ? 'マスタ未登録のzaico商品はありません。' : '条件に合う商品がありません。'}</div>`; return; }
  area.innerHTML = `<p class="empty" style="margin:0 0 8px">${list.length}件${list.length > 100 ? '（上位100件を表示。検索でしぼり込んでください）' : ''}・zaico ${zaicoInv.length.toLocaleString()}件中・${escapeHtml(fmtLogTime(zaicoInvLoadedAt.toISOString()))} 時点${noCode ? `（バーコードなし ${noCode}件は登録できません）` : ''}</p>
  <div class="zi-cards">${zaicoInvShown.map((x, k) => {
    const linked = skusByBc.get(x.code) || [];
    return `<div class="zi-card">
      <div class="t">${escapeHtml(x.title)} ${linked.length ? '' : '<span class="badge badge-warn">未登録</span>'}</div>
      <div class="m"><span>${x.code ? `JAN <code>${escapeHtml(x.code)}</code>` : 'バーコードなし'}</span>${x.place ? `<span>保管場所 ${escapeHtml(x.place)}</span>` : ''}<span>在庫 ${escapeHtml(x.quantity)}${escapeHtml(x.unit)}</span>${linked.length ? `<span>登録済みSKU：${linked.map(escapeHtml).join('、')}</span>` : ''}</div>
      ${x.code ? `<div class="row">
        <input type="text" id="zi_sku_${k}" placeholder="SKUコード（受注CSVのSKU）" onkeydown="if(event.key==='Enter'){event.preventDefault();registerFromZaicoInv(${k})}">
        <input type="number" min="1" id="zi_mult_${k}" value="1" title="1注文あたりのピック数">
        ${storeSelectHtml(`zi_store_${k}`, '', `onchange="autoShelfZaicoInv(${k})" title="ストアを選ぶと、そのストアの次の棚番が入ります"`)}
        <input type="text" id="zi_shelf_${k}" value="${escapeHtml(x.place)}" placeholder="棚番">
        <button class="btn btn-primary btn-sm" onclick="registerFromZaicoInv(${k})">${linked.length ? 'SKUを追加' : '登録'}</button>
      </div>` : '<span class="empty">zaicoでバーコードを登録すると使えます</span>'}
    </div>`;
  }).join('')}</div>
  <p class="bulk-help">入力欄は左から「SKUコード」「倍率（1注文あたりのピック数）」「ストア」「棚番」です。ストアを選ぶと、そのストアの次の棚番が自動で入ります（ストアは上の「ストアと棚の設定」で登録します）。同じ商品を複数のSKUで売っている場合は、SKUごとに登録してください。</p>`;
};
window.registerFromZaicoInv = async (k) => {
  const x = zaicoInvShown[k];
  if (!x) return;
  const sku = toHalf(document.getElementById(`zi_sku_${k}`).value).trim();
  const mult = Number(document.getElementById(`zi_mult_${k}`).value) || 1;
  const shelf = toHalf(document.getElementById(`zi_shelf_${k}`).value).trim();
  const storeEl = document.getElementById(`zi_store_${k}`);
  const store = storeEl ? storeEl.value : '';
  if (!sku) { alert('SKUコードを入力してください。'); return; }
  if (!shelf) { alert('棚番を入力してください。'); return; }
  const exist = zaicoInvMasters.find(m => (m.skuCode || m.id) === sku);
  if (exist && exist.isSet) { alert(`SKU「${sku}」はセット品として登録されています。\n「セット品の登録」で編集してください。`); return; }
  const scZi = masterSetCountMismatch({ productName: (exist && (exist.productName || exist.product_name)) || x.title, skuCode: sku, multiplier: mult, setCountOk: exist && exist.setCountOk });
  if (scZi && !confirmSetCountOnSave([{ name: (exist && (exist.productName || exist.product_name)) || x.title, skuCode: sku, ...scZi }])) return;
  if (exist && String(exist.barcode || '') && String(exist.barcode) !== x.code &&
      !confirm(`SKU「${sku}」はすでに別のバーコード（${exist.barcode}）で登録されています。\nzaicoのバーコード（${x.code}）に置き換えますか？`)) return;
  try {
    const data = { skuCode: sku, barcode: x.code, productName: (exist && (exist.productName || exist.product_name)) || x.title, multiplier: mult, shelfNumber: shelf, zaicoItemId: x.id, updatedAt: new Date() };
    if (store) data.store = store;
    masterMapCache = null; await setDoc(doc(db, 'product_masters', sku), data, { merge: true });
    zaicoInvMasters = [...zaicoInvMasters.filter(m => (m.skuCode || m.id) !== sku), { ...(exist || {}), id: sku, ...data }];
    const cached = masterItemsCache.find(m => (m.skuCode || m.id) === sku);
    if (cached) Object.assign(cached, data); else if (masterItemsCache.length) masterItemsCache.push({ id: sku, ...data });
    renderZaicoInvTable();
    onMasterChanged();
    toast(`SKU ${sku} を登録しました`);
  } catch (err) {
    console.error(err);
    alert('登録できませんでした：' + err.message);
  }
};

/* ---------- セット品（1SKU＝違う商品の組み合わせ） ---------- */
// product_masters/{セットSKU} に { isSet: true, productName, components: [{ barcode, productName, qty, shelfNumber, zaicoItemId }] } で保存
let setComps = [];
let setEditingSku = '';

function renderSetComps() {
  const area = document.getElementById('setCompArea');
  if (!area) return;
  if (!setComps.length) { area.innerHTML = '<p class="empty">中身の商品がまだありません。下の欄でJANをスキャンするか、「zaicoから中身の商品を選ぶ」で追加してください。</p>'; return; }
  const total = setComps.reduce((a, c) => a + (Number(c.qty) || 0), 0);
  const noShelf = setComps.filter(c => !c.shelfNumber).length;
  area.innerHTML = `<div class="table-wrap"><table><thead><tr><th>中身の商品</th><th>バーコード</th><th>1セットあたりの個数</th><th>棚番</th><th></th></tr></thead><tbody>
  ${setComps.map((c, k) => `<tr>
    <td class="prod-name">${escapeHtml(c.productName)}</td>
    <td><code>${escapeHtml(c.barcode)}</code></td>
    <td style="width:140px"><span class="qty-step"><button type="button" onclick="stepSetQty(${k},-1)" aria-label="1つ減らす">−</button><input type="number" min="1" value="${c.qty}" onchange="setComps[${k}].qty = Math.max(1, Number(this.value) || 1); renderSetComps()"><button type="button" onclick="stepSetQty(${k},1)" aria-label="1つ増やす">＋</button></span></td>
    <td style="width:120px"><input type="text" class="set-comp-shelf ${c.shelfNumber ? '' : 'empty-shelf'}" value="${escapeHtml(c.shelfNumber)}" placeholder="棚番を入力" onchange="setComps[${k}].shelfNumber = toHalfPub(this.value).trim(); renderSetComps()"></td>
    <td><button class="btn btn-ghost btn-sm" onclick="removeSetComponent(${k})">外す</button></td>
  </tr>`).join('')}</tbody></table></div>
  <p class="set-total">中身 ${setComps.length}種類・1セットで合計 ${total}個${noShelf ? `　<b style="color:#d9534f">棚番が空の商品が ${noShelf}件あります（赤い欄）</b>` : ''}</p>`;
}
window.renderSetComps = renderSetComps;
window.stepSetQty = (k, d) => { const c = setComps[k]; if (!c) return; c.qty = Math.max(1, (Number(c.qty) || 1) + d); renderSetComps(); };

// 中身の商品を1個追加（同じ商品があれば個数を+1）
function setShelfFor(x) {
  const m = masterItemsCache.find(it => !it.isSet && String(it.barcode || '').trim() === x.code && (it.shelfNumber || it.shelf_number));
  return m ? String(m.shelfNumber || m.shelf_number).trim() : (x.place || '');
}
function addSetComp(x, shelf) {
  const same = setComps.find(c => c.barcode === x.code);
  if (same) { same.qty += 1; if (!same.shelfNumber && shelf) same.shelfNumber = shelf; }
  else setComps.push({ barcode: x.code, productName: x.title, qty: 1, shelfNumber: shelf || '', zaicoItemId: x.id });
  renderSetComps();
}
function setBasketHtml() {
  const name = document.getElementById('setName').value || document.getElementById('setSku').value || 'セット';
  return `<div class="zp-basket"><div class="row"><b>「${escapeHtml(name)}」の中身：${setComps.length}種類・${setComps.reduce((a, c) => a + (Number(c.qty) || 0), 0)}個</b>
    <span class="spacer" style="flex:1"></span><button class="btn btn-primary btn-sm" onclick="closeZaicoPicker()">選び終わった</button></div>
    ${setComps.length ? `<div class="items">${setComps.map((c, k) => `<span class="chip"><span title="${escapeHtml(c.productName)}">${escapeHtml(c.productName)} ×${c.qty}</span><button type="button" onclick="setBasketMinus(${k})" aria-label="1つ減らす">−</button></span>`).join('')}</div>` : '<div style="color:var(--muted);margin-top:4px">下の候補をタップすると追加されます。同じ商品をもう一度タップすると個数が増えます。</div>'}
  </div>`;
}
window.setBasketMinus = k => {
  const c = setComps[k]; if (!c) return;
  if (c.qty > 1) c.qty -= 1; else setComps.splice(k, 1);
  renderSetComps(); renderZaicoPicker();
};

// JANをスキャン／入力して追加（スペース・改行・カンマ区切りでまとめてもOK）
window.addSetComponentsByJan = async () => {
  const el = document.getElementById('setJanInput');
  const codes = toHalf(el.value).split(/[\s,、]+/).map(v => v.trim()).filter(Boolean);
  if (!codes.length) { el.focus(); return; }
  if (!zaicoInvLoadedAt) readZaicoInvCache();
  if (!zaicoInvLoadedAt) {
    toast('zaicoの在庫一覧を読み込んでいます…');
    try { await loadZaicoInventories(); } catch (err) { alert('zaicoの在庫一覧を読み込めませんでした：' + err.message); return; }
  }
  const notFound = [], many = [];
  codes.forEach(code => {
    const hits = zaicoInv.filter(x => x.code && normKey(x.code) === normKey(code));
    if (hits.length === 1) addSetComp(hits[0], setShelfFor(hits[0]));
    else if (hits.length > 1) many.push(code);
    else notFound.push(code);
  });
  el.value = '';
  el.focus();
  if (many.length) {
    addSetComponentFromZaico(many[0]);
    toast(`JAN ${many[0]} はzaicoに複数あります。一覧から選んでください`);
  }
  if (notFound.length) alert(`zaicoで見つからないJANがありました：\n${notFound.join('\n')}\n\nzaicoに登録されているか確認してください（最近登録した商品は「zaicoから読み直す」で出てきます）。`);
};
window.setComps = setComps;
window.toHalfPub = v => toHalf(v);
window.removeSetComponent = k => { setComps.splice(k, 1); renderSetComps(); if (zp && zp.multi) renderZaicoPicker(); };

window.addSetComponentFromZaico = async (search = '') => {
  await openZaicoPicker({
    title: `セット「${document.getElementById('setName').value || document.getElementById('setSku').value || '（未入力）'}」に入れる商品をタップしてください。続けて何個でも選べます`,
    hint: { name: document.getElementById('setName').value, codes: [document.getElementById('setSku').value] },
    multi: true,
    // 棚番：単品マスタにあればそれ、なければzaicoの保管場所（あとで表で直せます）
    shelfFor: setShelfFor,
    addedQty: x => { const c = setComps.find(c => c.barcode === x.code); return c ? c.qty : 0; },
    basket: setBasketHtml,
    onPick: async (x, shelf) => addSetComp(x, shelf),
    onClose: () => { const el = document.getElementById('setCompArea'); if (el && setComps.length) el.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
  });
  if (search) { document.getElementById('zpSearch').value = search; renderZaicoPicker(); }
};

// セット品の指定資材（選んでいる値は setMaterial に持つ。検索などで一覧を描き直しても消えないように）
let setMaterial = '';
function renderSetMat() {
  const w = document.getElementById('setMatWrap'); if (!w) return;
  w.innerHTML = materialSelectHtml('setMat', setMaterial).replace('<select ', '<select onchange="setMaterialChanged(this.value)" ');
}
window.setMaterialChanged = v => { setMaterial = v; };
window.clearSetForm = () => {
  setEditingSku = '';
  setMaterial = ''; renderSetMat();
  document.getElementById('setSku').value = '';
  document.getElementById('setName').value = '';
  setComps.splice(0, setComps.length);
  renderSetComps();
};

window.saveSetMaster = async () => {
  const sku = toHalf(document.getElementById('setSku').value).trim();
  const name = document.getElementById('setName').value.trim();
  if (!sku) { alert('セットのSKUコードを入力してください。'); return; }
  if (sku.includes('/')) { alert('SKUコードに「/」は使えません。'); return; }
  if (!setComps.length) { alert('中身の商品を1つ以上追加してください。'); return; }
  const noShelf = setComps.filter(c => !c.shelfNumber);
  if (noShelf.length) { renderSetComps(); alert('棚番が空の商品があります（赤い欄に入れてください）：\n' + noShelf.map(c => '・' + c.productName).join('\n')); const el = document.querySelector('.set-comp-shelf.empty-shelf'); if (el) el.focus(); return; }
  if (setComps.length === 1 && !confirm('中身が1種類だけです。\n同じ商品の2個セットなどは、ふつうの商品マスタで「倍率」を使う方法でも登録できます。\nこのままセット品として保存しますか？')) return;

  const exist = masterItemsCache.find(it => (it.skuCode || it.id) === sku);
  if (exist && !exist.isSet && !confirm(`SKU「${sku}」はふつうの商品として登録されています。\nセット品に切り替えますか？（バーコード・棚番の設定はなくなります）`)) return;
  if (exist && exist.isSet && setEditingSku !== sku && !confirm(`セット「${sku}」はすでにあります。上書きしますか？`)) return;

  const scSet = masterSetCountMismatch({ productName: name, skuCode: sku, isSet: true, components: setComps, setCountOk: exist && exist.setCountOk });
  if (scSet && !confirmSetCountOnSave([{ name: name || sku, skuCode: sku, expected: scSet.expected, actual: `中身の合計${scSet.actual}個` }])) return;
  const data = {
    skuCode: sku, productName: name || sku, isSet: true,
    components: setComps.map(c => ({ barcode: c.barcode, productName: c.productName, qty: Number(c.qty) || 1, shelfNumber: c.shelfNumber, zaicoItemId: c.zaicoItemId ?? null })),
    barcode: '', shelfNumber: '', multiplier: 1, material: setMaterial, updatedAt: new Date()
  };
  if (scSet) data.setCountOk = scSet.expected;
  else if (exist && exist.setCountOk) data.setCountOk = exist.setCountOk;
  try {
    masterMapCache = null; invalidateStockAllocation(); await setDoc(doc(db, 'product_masters', sku), data);
    masterItemsCache = [...masterItemsCache.filter(it => (it.skuCode || it.id) !== sku), { id: sku, ...data }];
    onMasterChanged(); // 引当てとピック数を自動で算出し直す
    updateButtons();
    clearSetForm();
    renderSetList();
    renderMasterTable(masterItemsCache);
    toast(`セット品「${data.productName}」を保存しました`);
  } catch (err) {
    console.error(err);
    alert('保存できませんでした：' + err.message);
  }
};

window.editSetMaster = (sku) => {
  const m = masterItemsCache.find(it => (it.skuCode || it.id) === sku && it.isSet);
  if (!m) return;
  setEditingSku = sku;
  document.getElementById('setSku').value = sku;
  document.getElementById('setName').value = m.productName || '';
  setMaterial = m.material || ''; renderSetMat();
  setComps.splice(0, setComps.length, ...(m.components || []).map(c => ({ ...c, qty: Number(c.qty) || 1, shelfNumber: c.shelfNumber || '' })));
  renderSetComps();
  document.getElementById('setSection').scrollIntoView({ behavior: 'smooth' });
};

window.deleteSetMaster = async (sku) => {
  if (!confirm(`セット品「${sku}」を削除しますか？`)) return;
  try {
    masterMapCache = null; await deleteDoc(doc(db, 'product_masters', sku)); if (masterCache) masterCache.forget(sku);
    masterItemsCache = masterItemsCache.filter(it => (it.skuCode || it.id) !== sku);
    renderSetList();
    onMasterChanged();
    toast('削除しました');
  } catch (err) { alert('削除できませんでした：' + err.message); }
};

window.renderSetList = () => {
  const area = document.getElementById('setListArea');
  if (!area) return;
  renderSetComps();
  const q = normKey(document.getElementById('setSearch').value);
  const sets = masterItemsCache.filter(it => it.isSet).filter(m => !q || normKey(`${m.skuCode || m.id} ${m.productName} ${m.material || ''} ${(m.components || []).map(c => c.productName + ' ' + c.barcode).join(' ')}`).includes(q))
    .sort((a, b) => String(a.skuCode || a.id).localeCompare(String(b.skuCode || b.id)));
  if (!sets.length) { area.innerHTML = `<p class="empty">${q ? '見つかりません。' : 'まだセット品はありません。'}</p>`; return; }
  area.innerHTML = `<div class="set-list">${sets.map(m => {
    const sku = m.skuCode || m.id;
    const sc = masterSetCountMismatch(m);
    return `<div class="set-card">
      <div class="set-head"><span class="badge badge-set">セット</span><b>${escapeHtml(m.productName)}</b><code>${escapeHtml(sku)}</code>${sc ? `<span class="badge badge-setcount">名前は${sc.expected}個セット・中身は合計${sc.actual}個</span>` : ''}${m.material ? `<span class="badge" style="background:#fff3c4;color:#7a4d00;border:1px solid #d68910">📦 ${escapeHtml(m.material)}</span>` : ''}<span class="spacer" style="flex:1"></span>
        <button class="btn btn-ghost btn-sm" onclick="editSetMaster('${escapeHtml(sku)}')">編集</button>
        <button class="btn btn-ghost btn-sm" onclick="deleteSetMaster('${escapeHtml(sku)}')">削除</button></div>
      <ul>${(m.components || []).map(c => `<li>${escapeHtml(c.productName)} ×${escapeHtml(c.qty)}　<span class="zaico-reg-ok">${escapeHtml(c.barcode)}・棚 ${escapeHtml(c.shelfNumber) || 'なし'}</span></li>`).join('')}</ul>
    </div>`;
  }).join('')}</div>`;
};

// ピック表の「マスタ未登録」行から、セット品の登録を始める
window.startSetFromRow = (i) => {
  const g = pickGroups[i];
  if (!g) return;
  const s = g.skus[0];
  switchTab('masterTab');
  clearSetForm();
  document.getElementById('setSku').value = s.skuCode;
  document.getElementById('setName').value = s.csvName || s.productName || '';
  setTimeout(() => {
    document.getElementById('setSection').scrollIntoView({ behavior: 'smooth' });
    addSetComponentFromZaico();
  }, 100);
};

// 送信後に、ボタンの下へ「このあとどうするか」を出す（スタッフが止まらないように）
function showZaicoNextNote({ ok, slipNum = '', problems = 0, unknownGap = 0, network = false, saved = true }) {
  const el = document.getElementById('zaicoNextNote');
  if (!el) return;
  const link = `<button class="btn btn-ghost btn-sm" onclick="switchTab('zaicoLogTab')">zaico出庫履歴を開く</button>`;
  if (ok && !problems && !unknownGap) {
    el.innerHTML = `<div class="zaico-next"><b>✅ zaico送信完了</b>（伝票番号 ${escapeHtml(slipNum)}）<br>ピッキング作業を続けてください。</div>`;
  } else if (ok) {
    el.innerHTML = `<div class="zaico-next has-problem"><b>⚠ zaicoに登録できなかった商品が ${problems || unknownGap} 件あります</b>（伝票番号 ${escapeHtml(slipNum)}）<br>
      ▶ <b>出荷作業はこのまま続けてOK</b>です。送り直し・手での出庫はしないでください。<br>
      ▶ ${saved ? '履歴に「未対応」で残しました。あとで担当者がその商品だけ送ります。' : '履歴の保存に失敗しました。担当者に声をかけてください。'} ${link}</div>`;
  } else {
    el.innerHTML = `<div class="zaico-next has-problem"><b>⚠ zaicoへの送信がうまくいきませんでした</b><br>
      ▶ ${network ? '<b>もう一度押さないでください</b>（二重に出庫される可能性があります）。' : '出荷作業はこのまま続けてOKです。'}担当者に声をかけてください。 ${saved ? link : ''}</div>`;
  }
}

// 履歴の1回分から「登録できなかった／送信しなかった商品」だけを zaico に送り直す
let resendBusy = false;
window.resendZaicoProblems = async (id) => {
  if (resendBusy) return;
  const log = zaicoLogs.find(l => l.id === id);
  if (!log) return;
  const targets = (log.items || []).filter(it => it.result === 'failed' || it.result === 'notSent');
  if (!targets.length) { alert('送り直す商品がありません。'); return; }

  // 商品マスタを読み直して、あとから入れたバーコード・棚番を拾う
  let masters = [];
  try {
    (await loadMasterMap()).forEach((d, id) => masters.push({ sku: id, ...d }));
  } catch (err) {
    console.warn('商品マスタを読めませんでした', err);
  }
  const bySku = new Map(masters.map(m => [String(m.sku), m]));
  const shelfOf = m => String((m && (m.shelfNumber || m.shelf_number)) || '').trim();
  const barcodeOf = m => String((m && m.barcode) || '').trim();

  const merged = new Map();
  const still = [];
  targets.forEach(it => {
    let barcode = String(it.barcode || '').trim();
    let shelf = String(it.shelfNumber || '').trim();
    let name = it.productName || '';
    const hits = (it.skuCodes || []).map(c => bySku.get(String(c))).filter(Boolean);
    if (!barcode) barcode = hits.map(barcodeOf).find(Boolean) || '';
    if (!shelf) shelf = hits.map(shelfOf).find(Boolean) || '';
    if (barcode && !shelf) shelf = shelfOf(masters.find(m => barcodeOf(m) === barcode && shelfOf(m))) || '';
    const qty = Number(it.pickCount) || 0;
    if (!barcode || !shelf || !qty) {
      const lack = [!barcode ? 'バーコード' : '', !shelf ? '棚番' : '', !qty ? 'ピック数' : ''].filter(Boolean).join('・');
      still.push({ barcode, productName: name, shelfNumber: shelf, pickCount: it.pickCount, skuCodes: it.skuCodes || [], reason: `${lack}がないため送信していません` });
      return;
    }
    if (merged.has(barcode)) { const m = merged.get(barcode); m.orderQty += qty; m.pickCount += qty; }
    else {
      const hit = zaicoInvLoadedAt ? zaicoInv.find(v => v.code === barcode) : null;
      merged.set(barcode, { barcode, productName: name, orderQty: qty, multiplier: 1, shelfNumber: shelf, pickCount: qty, inventoryId: hit ? String(hit.id) : '', status: 'REGISTERED' });
    }
  });
  const validItems = Array.from(merged.values());

  if (!validItems.length) {
    alert('まだ送れる商品がありません。\n商品マスタにバーコード・棚番を入れてから、もう一度押してください。\n\n' + still.map(s => `・${s.productName}：${s.reason}`).join('\n'));
    return;
  }
  const listTxt = validItems.map(v => `・${v.productName}（バーコード ${v.barcode}／棚番 ${v.shelfNumber}／${v.pickCount}個）`).join('\n');
  if (!confirm(`取引先「${log.customerName}」として、次の ${validItems.length} 商品だけをzaicoに送ります。\n（前回登録OKだった商品は送りません）\n\n${listTxt}${still.length ? `\n\n※まだ送れない商品 ${still.length} 件は、新しい履歴に引き継ぎます` : ''}\n\nzaicoに商品を登録してから押していますか？`)) return;

  resendBusy = true;
  let data;
  try {
    const idToken = await zaicoIdToken();
    const res = await fetch(URL_CREATE_SHIPMENT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: validItems, customerName: log.customerName, idToken })
    });
    data = await res.json();
  } catch (err) {
    resendBusy = false;
    console.error(err);
    alert('通信エラーが発生しました：' + err.message + '\n\nzaicoに登録されたか分からないため、続けて押さないでください。zaicoの出庫一覧で確認してください。');
    return;
  }
  resendBusy = false;

  if (!data.success) {
    const failures = pickZaicoFailures(data, validItems);
    alert('送信できませんでした：' + (data.error || '') + (failures.length ? '\n\n' + failures.map(f => `・${f.productName || f.barcode}${f.reason ? `（${f.reason}）` : ''}`).join('\n') : '') + '\n\nzaicoに商品が登録されているか確認してください。');
    return;
  }
  const failures = pickZaicoFailures(data, validItems);
  const registered = Number(data.count);
  const hasCount = !isNaN(registered) && data.count !== undefined && data.count !== null;
  const unknownGap = !failures.length && hasCount && registered < validItems.length ? validItems.length - registered : 0;
  recordZaicoSlip(data);
  const newLog = buildZaicoLog({ kind: 'success', customerName: log.customerName, slipNum: data.slipNum, validItems, notSentItems: still, failures, unknownGap, registered: hasCount ? registered : null });
  newLog.resendOf = log.id;
  await saveZaicoLog(newLog);

  // 元の回は「送り直し済み」で閉じる（残った問題は新しい履歴に引き継ぐ）
  const left = failures.length + still.length + unknownGap;
  const note = `${fmtLogTime(newLog.createdAt)} に送り直し（伝票番号 ${data.slipNum}）${left ? '・残りは新しい履歴に引き継ぎ' : ''}`;
  await patchZaicoLog(log.id, { handled: true, handledAt: new Date().toISOString(), handledNote: note });
  renderZaicoLogs();
  alert(left
    ? `送り直しました（伝票番号 ${data.slipNum}）。\nまだ登録できなかった商品が ${left} 件あります。新しい履歴に残したので、そちらを確認してください。`
    : `送り直しました（伝票番号 ${data.slipNum}）。\nすべて登録できたので、この回は「対応済み」にしました。`);
};

async function patchZaicoLog(id, patch) {
  const log = zaicoLogs.find(l => l.id === id);
  if (!log) return;
  try {
    if (log.localOnly) writeLocalLogs(readLocalLogs().map(l => l.id === id ? { ...l, ...patch } : l));
    else await setDoc(doc(db, ZAICO_LOG_COL, id), patch, { merge: true });
    Object.assign(log, patch);
  } catch (err) {
    console.error(err);
    alert('履歴の更新に失敗しました：' + err.message);
  }
}

/* ---------- 住所の日本語化（郵便番号データ：日本郵便 KEN_ALL・事業所番号より作成） ---------- */
const PREFS = ["北海道","青森県","岩手県","宮城県","秋田県","山形県","福島県","茨城県","栃木県","群馬県","埼玉県","千葉県","東京都","神奈川県","新潟県","富山県","石川県","福井県","山梨県","長野県","岐阜県","静岡県","愛知県","三重県","滋賀県","京都府","大阪府","兵庫県","奈良県","和歌山県","鳥取県","島根県","岡山県","広島県","山口県","徳島県","香川県","愛媛県","高知県","福岡県","佐賀県","長崎県","熊本県","大分県","宮崎県","鹿児島県","沖縄県"];
const PREF_ROMAJI = ["hokkaido","aomori","iwate","miyagi","akita","yamagata","fukushima","ibaraki","tochigi","gunma","saitama","chiba","tokyo","kanagawa","niigata","toyama","ishikawa","fukui","yamanashi","nagano","gifu","shizuoka","aichi","mie","shiga","kyoto","osaka","hyogo","nara","wakayama","tottori","shimane","okayama","hiroshima","yamaguchi","tokushima","kagawa","ehime","kochi","fukuoka","saga","nagasaki","kumamoto","oita","miyazaki","kagoshima","okinawa"];
const ZIP_RUNS_RAW = "7ps.dya.2g,7.0.3r,2.bh.2g,15k.6pq.2m,102.24.2i,k5.5xy.2l,7.23.2i,3.f.2l,7.2.2i,1.3.2l,2.1w.2i,10i.6se.2h,xe.6n8.2j,12l.6qk.2k,ger.1u.8v,z.0.8s,a.2c.8v,6.1.8s,3v.e.8u,19.0.8k,1.u.8u,a.1f.8k,1.0.8u,1.0.8k,6.58.8u,36.dss.8v,10i.o5.8r,6f.71.8y,5ik.46.8r,11h.6n5.8q,12n.84.8l,8.8e.8d,31.2m.8l,8i.57.8d,35.5k0.8l,12l.6pc.8t,10g.6my.8w,12u.1l.8m,3z.2l.90,e4.631.8m,13b.aw.8c,30.m0.8t,7.g.8s,2c.0.8i,1.3.8s,7.h.8i,1v.0.8s,1.0.8i,4.2k.8j,8.4d.8h,6s.b1.8n,2.4y.8o,3f.av.8w,8.5.8p,2n.4a.8f,1b.2n.8m,gt.5b.8f,8.2m.8g,h.6j.8f,az.7t.8z,27.0.5y,a.0.90,2i.6y.8m,3ac.aa.8r,k.84.8q,7.3.8x,8a.8.8q,3e.8n.8e,1n.pk.8l,28.3x.8v,5lm.ds.70,4.2o.6x,4.4z.6z,m.2e.70,4.0.71,5ve.31.70,1.1.71,8.z.70,6.0.71,5.b.70,1.8.71,2.2y.70,xi.6pb.6c,10h.6my.6s,12u.6k5.6t,15n.9b.6q,6.0.6r,1f.6ar.6q,145.6my.74,12u.6pa.77,10i.as.6u,x.5a.6f,636.2.6u,15l.2j.6i,a.2j.74,31.d7.76,90.2k.6d,30.2k.6e,jp.4.6u,3i.2.6f,1w.98.6u,26.0.70,au.2v.74,2o.6k.72,1s.2p.71,bs.22.70,g.5z.6v,is.0.6w,t.55.6o,2c.2n.6w,3u.a.6f,1n.ds.6n,n.5c.6l,2f.34.6j,31.7c.6n,37.g3.6p,3e.0.6i,2r.2n.6k,z.29.6i,2h.2.6m,2q.2k.6g,8.7.6h,36.5c.6i,2g.4.6k,10u.u0.6c,rh.2l.78,7.5m.6y,gn.bp.6c,g2.2n.75,6.88.6t,3.2l.73,p7.5n.6r,3eg.nr.6a,6i.e.67,1b.c.6a,s.5f.65,4.f.64,56.0.5v,a.2f.65,568.54.6a,10i.6pa.5u,8qa.1r.5g,8.3.5k,r.6mj.5g,10g.6no.5y,124.0.59,1.4.5q,6.2d.59,7.a.5q,6m5.0.59,10i.0.63,2s.3z.62,1l.6q.6b,ib.5c.63,7.o.5s,7.m.63,13.0.5s,9.5mf.63,xo.2p.5t,4.8.58,2k.7.5t,2k.2k.5v,9.4.5t,2y.w.5v,1m.68l.5t,10i.1n.6a,16.2l.62,6.2k.5z,mg.19.60,1k.f.61,2d.2k.6a,mg.8g.68,5f.2l.69,8.gh.58,2y.2n.5x,5.0.5w,b.4.63,6.1z.5w,30.e.61,7.0.63,a.6.61,11.0.63,i.0.61,3k5.28.6a,163.0.5a,1.5.5c,5.x.5a,1f.0.5c,3.0.5a,2.39.5e,3q.2.5a,1c.av.5c,5t.2o.5u,3.c.5f,80.5n.5b,2p.2.5d,8c.3q.5h,5.5.5u,5.4.5h,p.5.5u,1.0.5h,1.0.5u,2.0.5h,3.0.5u,1.0.5h,7.0.5k,2.0.5b,9.29.5k,9.2k.5l,7.2q.5i,2.2o.5l,f.4m.5i,67.27.5n,l.f.5j,2d.2l.66,30.n.6a,g0.1l.5m,1s.20.5q,8.0.5j,2s.2m.59,5.3.5r,2p.2k.5p,8.0.5o,1.0.59,a.1.5o,dl.41.59,3la.8dh.u,6v.2o.o,5.1e.12,2s.15.o,8.2q.4m,2v.d6d.u,10q.1u.33,y.3q.3j,2p.2g.p,2.0.n,22.0.p,6.2m.n,e1.7g.32,w.3h.1m,5fd.2l.33,11h.2h.4p,b.w.4o,1w.2o.4q,41.3.q,7.c.4q,68h.18.4p,138.q.1v,5.2k.1u,25.5.18,2n.3.19,6d8.1i.1v,12n.x.s,1v.2m.1a,6.3k.3x,4s.2m.t,64w.3w.s,10i.6sa.1s,10a.2k.1r,4f.1s.1q,55.y.1x,h5.41.3u,2w.2n.4n,5.v.4t,1x.1g.4s,at.47.1u,13.4i.r,1w.34.1s,5qb.56.12,36.1j.e,2y.53.31,9w.3d.f,27.4c.2q,18.7w.2p,9x.90.4l,2o.lp.p,3b.3n.1t,fj.6u.3i,y.b1.n,8p.0.1t,5a.4h.4u,30.3g.4r,7.0.2e,1y.2j.4r,364.ecc.1o,138.10.q,1s.g.2e,55.6gx.q,10i.6qa.4k,zi.6ok.x,118.8.37,2k.8r.36,1ge.f.37,5xg.6oa.2c,11i.6lq.3f,142.x.2v,8.0.3f,4f.66.24,68f.0.2v,15n.10.3m,37.3g.q,56.3t.3m,17.9x.3o,7b.3r.4k,z.4l.10,4.4a.z,4d.24.10,3q.3g.37,6.2.2b,26.1.37,9.47.2b,1x.m2.2c,2o.c.3f,3yq.2s.3m,103.1r.2f,kn.e.2g,2d.4.2k,5s9.2w.2f,1.0.2g,1.h.2f,1.0.2k,1.i.2f,1.0.2g,1.1.2f,1.0.2g,1.2.2f,1.0.2g,1.2.2f,1.0.2k,2.2.2f,1.0.2g,1.1.2f,1.0.2k,1.4.2f,1.0.2g,1.0.2k,1.1.2f,1.0.2g,1.1.2f,1.0.2k,1.2.2f,1.1.2g,1.0.2f,1.0.2g,c.q.2f,1.0.2g,1.3.2f,2.0.2g,1.2.2f,1.0.2g,1.8.2f,1.0.2g,1.5.2f,1.0.2g,1.3c.2f,j.0.2g,1.1.2f,12z.2o.3r,5o.2n.2z,5.2k.30,bc.51.11,1y.43.27,l7.16.2h,m6.4h.3q,9.0.1s,a.bf.3q,26.9.3r,3n6.0.11,15n.6os.2o,110.6o5.2n,1nw.665.2f,xe.6nz.2k,11t.2c.15,57.0.4k,a.6ka.15,xp.6oy.35,10u.5e.1w,4d.c.1f,11.9w.1e,19.1i.1w,6t.1h.3s,8.0.1w,v.3.3s,6.e.1w,g.0.2z,1p.0.1w,mg.1w.0,d.0.4f,b.2.0,ql.49r.1w,162.2l.42,1m.x.1w,bl.1u.35,7c.d.1g,11.3.15,g.2q.1g,2.55.1h,f.q.1f,5dr.2c.35,13b.7va.2d,2.7r.c,l.2p.3y,2v.2q.40,ad.6.2d,n.2q.d,2u.21.8,1.0.c,i.5.8,3.2o.9,50p.1y.2d,1et.6ok.4f,118.1a.3h,13.2l.3t,3.0.2y,b.6.3t,2.2k.3z,30.2k.34,gw.67.2y,5je.57.3h,10g.43.3g,71.9n.54,bi.3.3g,h.1.2d,2h.5pz.3g,10i.6pz.4g,zt.1n.1p,m.0.4g,28.6n0.1p,yb.1c.3k,2b.5y.1c,6.0.3q,32.5.3l,677.55.3k,14p.3.3g,v.1.2d,36.2p.a,oa.3.2d,q.2n.5,5.72.6,1a.2p.1,8f.2l.56,7.p.55,7n.g.52,f.33.57,9.0.2y,15.0.57,d1.7.3k,3o.4d.3l,2c.6z.4j,27.93.4i,5m.2k.4h,2v1.hc.2d,114.g.4f,4.2.1w,9.2a.4f,q.2p.43,1s.2.3h,11.2n.53,e1.1k.4v,p.0.3t,b.2n.4v,2c.q.4g,4l.k.1p,f9.1.41,1.0.1p,1v.7.y,5d.48.41,4ih.73.2d,11c.1m.20,16.da.3a,67.1z.20,8t.2v.39,30.2l.38,gw.53t.20,zm.4k.7,10.42.3b,6aj.0.7,15n.6ob.3e,11h.6oa.j,1qj.7oa.4z,7w.3n.51,s1.2.50,4t0.4w.4z,12g.f.2u,5.0.17,1e.em.4y,9k.7k.2w,4y.58.2x,2.4.4y,6.2a.2x,i.3y.3p,697.6pz.2u,12m.y.4z,1a.0.14,b.1.4z,2z.8a.3n,2.2k.50,27.0.16,1o.4.50,10.90.16,2y.1y.17,i.0.16,c.6w.17,3o.4.2u,9v.h.50,2w.5o.1z,2o.15.4y,27.5.2w,z.4.4y,bk.g.1z,17.7d.1y,54b.7q.b,49.75.h,ax.1z.20,1c.2n.3c,2x.2n.3d,2y.4q.h,a.aw.25,4s.97.26,af.5.j,3h.4i.i,3k.g.14,22.g.i,n.fc.4w,9.2o.4x,oa.6j.l,23.94.14,36r.7v6.13,7p.2f.21,698.0.13,112.54.4e,g.4i.4d,6a3.46.4e,11h.3s.4b,1u.e.13,p.0.4b,1f.18.13,2d.4t.21,1l.2c.45,60x.54.4b,zc.6q5.44,zn.6pa.1d,10i.6pa.1b,10i.11.3w,1r.33.v,2s.2i.w,jq.2j.3v,5n0.4w.3w,13a.2k.4,30.2k.3,2b.0.1d,q.3n.1b,fs.3o.2,2h.2d.48,2m.2l.47,7.3d.4a,3c.3.47,6l.0.1b,j.4o.k,3o.2.m,3b.7j.g,1d.2.1j,58.d.1i,1k.1f.1j,1d.g.1i,19.0.1l,v.6.1i,2u.17.1l,fh.a8.1k,35.1.3w,ef.c.2r,2g.6s.2s,1j.2n.2r,2x.2k.2t,8.4b.2s,42.6o.1n,17.ae.3w,2kv.gs.49,4m.8.13,65.7f.22,x.2q.23,2b.i2.13,1x.2k.4c,t.je.4b,2a.2k.4c,4e.3.28,1b.3.4b,2o.2q.28,b6.75.29,17.3i.2a,hx.5e.44,4w.47.46,c7.33.44,t.8x.45,2mo.e.ig,2e.34.in,2h.0.ie,2r.33.iw,2i.0.je,dv.35.i7,2g.0.it,2r.67.ic,26.0.ju,b3.33.iq,2xa.208.ig,1.0.ja,4.0.ia,4.0.ig,7.0.ia,3.0.fm,1.0.ia,8.0.j6,2.0.ig,8.0.fh,1.9.ig,6.8.ia,2.0.ig,1.0.j7,a.0.j6,1.0.gt,36.7lz.ig,2.0.iv,9.0.ia,2.1c.ig,1.1.ia,1.7sd.ig,x1.6mk.ia,17.0.il,5.0.j6,3.19.ia,2.0.im,3.7np.ia,10.0.ig,6.t.ia,10j.6pq.ja,5.0.j6,5.fei.ja,2.0.j6,4.7qp.ja,7rz.0.ii,xk.ei6.ih,xe.6pp.iu,1.0.iv,8.7q1.iu,zl.efr.if,zt.6nh.jk,o7n.efr.jt,i.0.fg,9cg.5z7.jt,138.ecp.jl,vxz.efr.il,zt.m5a.j6,102.1u.j7,p.0.ja,1.0.ii,1.0.io,4k4.1zs.j7,2.0.ii,f.j.j7,1.3.ja,5.0.j7,1.1.ja,7.13.j7,n.6.ja,3.7.j7,1.0.ja,2.ext.j7,7.0.ja,dp.16.j7,1r.0.ja,gg2.m7d.ii,y0.tuc.io,o63.eet.j9,10r.em3.jd,th.6ml.i9,36.0.jd,t.uw7.i9,8nx.ebz.iv,3r.0.iu,10z.dve.iv,1p.2.ib,cl.2d.iv,i.0.i9,1.15.iv,10o.eho.ib,xw.m4u.iz,11x.6u8.iv,u5.ecc.js,8t1.egi.j3,1.0.ig,1.2.eo,1.7lg.j3,138.u0y.ji,u6.6rt.j5,xz.6o8.i8,11k.6nh.jr,12b.6pv.is,zx.6sb.ir,xh.6sb.ij,xh.6se.ik,xe.6pp.ip,104.6po.jq,103.6mh.j2,13b.y.jh,1u.22.i6,7.b.jn,8.n.jo,r5.2q.jp,5k3.57.jh,10g.6pa.ix,10i.ef2.id,10i.ec9.jc,13b.6pa.iy,10i.o.jf,ll.x.i6,5wz.3e.jf,129.2h.jv,c.6.jm,1s.4.jv,10.e.jm,6dw.77.jv,ge0.6pa.jb,10i.6mh.jq,13b.6qr.j0,z1.6ml.j8,137.6ok.jj,118.16.im,l3.n.jg,5xa.0.im,3.0.jg,5.0.im,1.0.jg,1.13.im,4.0.jg,6.0.im,5.0.jg,1.0.im,a.0.jg,8.3.im,d.0.jg,a.23.im,10i.6mh.j1,13b.6mh.j4,8t3.7g2.k8,9q.6oz.k5,10t.6n0.k9,12s.6ml.ka,137.6mk.k6,138.6mk.kb,138.6nr.k7,o7d.6mi.kt,2.0.kg,d.0.kt,3.0.ia,5.b.kt,3.0.kr,2.3w.kt,yb.6rh.kr,yb.ecc.kn,138.6pc.ku,10h.6mg.kw,13b.6m2.ks,13q.6l8.kw,gk4.6rh.kx,yb.6x2.kg,sq.6pc.ki,10g.7rc.ko,7o8.6lq.kq,142.6od.kv,134.7pn.ky,19.5h.jw,d.e6h.ky,10g.1v.kh,x.0.jx,1.7.ky,3.2a.jx,2.1.ky,1.1.jx,6en.33.kh,12k.6n2.kk,12q.6n6.k3,12m.15.k2,1n.c.kf,9.20.k2,2.0.kf,2.2t.k2,2.2l.ke,7.2p.kz,8g.634.k2,10f.mp.kj,o.5ws.kl,1.s.kj,3.0.kl,6.w.kj,6.0.kl,8.0.kj,3.1.kl,c.1.kj,12u.o.km,r.6k3.kj,5.0.km,3.v.kj,1p.1.km,11h.6lo.kp,144.z.kl,g.6k3.lg,a.0.kl,6.0.ib,4.1o.kl,1k.0.lg,18.0.kl,za.6pa.lg,10i.6pa.lf,10i.1k.k4,18.2l.k1,8.2p.k4,d.8w.le,64.5yx.k4,138.6mx.l6,12v.t.kd,1z.2g.l2,c.1i.l0,1a.2q.l1,b7.2f.l6,5w.2n.l4,31x.14.l2,9.2p.l0,2h0.k.kd,g.0.l1,1.1a.kd,13b.2g.l5,c.2o.lh,6ey.4w.l5,10i.6pa.kc,10i.6ln.jz,1qe.5y5.k4,15e.1l.l3,4.0.kf,6ig.2f.l3,138.0.l8,1.3.la,6.9.l8,2.8.lb,1z.2w.l9,6eh.0.l8,5.0.lb,5.m.l8,5.13.lb,8.0.la,163.0.jy,1.d.jz,7.d.jy,7.1f.l7,1.0.jz,1.0.l7,2.0.jy,1.0.l7,3.2.ld,2q.2o.lc,jk.2q.k0,3.2j.kc,9.2j.l3,6n4.6ql.gp,z7.6ql.gs,z7.6ql.gt,z7.6ql.gq,z7.6mh.gu,j.16.gp,2f.7jc.gu,15n.7rn.gr,n3h.10.hi,1s.2q.hk,3.12.hr,nx.2q.he,2u.2q.gy,2.13.hm,2.p.hj,5.0.ho,l.4.hm,4.2k.gw,9.2m.gy,e2.2p.hi,3.2k.gy,4po.7uj.hi,10w.6mk.hc,138.1c.ho,1g.2p.ht,i6.dp2.ho,12v.6oq.hn,112.6mc.gl,13g.6pa.hj,10i.6pa.hr,10i.6pa.hl,gg3.q.hd,4.0.i2,1.3.ha,6lz.8.hd,12m.1w.hh,w.2n.h8,gu.63g.hh,103.6ln.h0,145.o3.gk,x.s.gx,5ud.4.gk,4.1.gx,1.22.gk,1.0.gx,2.4x.gk,yb.3t.hd,1r.2k.h6,e5.631.hd,10i.2z.i1,2m.2j.hd,e5.60o.i1,12v.6mx.hs,15n.0.i4,1.2j.hd,9.2j.i4,9.5b.i1,9.2j.hf,8.2k.i3,bc.2k.gm,9.ax.h7,6.2l.ha,7.2l.h9,8.2j.h7,5s.2q.go,2.3h.i2,4v.5z.hf,cy.5.go,59a.6n6.hb,8se.61.hg,54.3s.gz,7c.12.hg,8d.13.gz,5ne.55.hg,10i.6kf.h5,15d.8s.i0,dh.p.gv,5x7.2s.i0,2s.7n0.gv,12v.6my.i5,12u.27.hp,l.2q.hx,2.2q.hy,6bv.4l.hp,112.5c.gj,8.2p.h2,6bw.0.gj,18g.2p.hb,2.1x.hq,2.0.hg,l.6.hq,ma.2n.gz,ba.78.h5,14.83.h4,9.gi.gv,1a.q.i5,99.1w.h1,n5.2j.hp,8.2k.hv,8.g.hu,5.q.hz,19.0.hu,2.1.hz,1.1.hu,3.2l.hw,8.5b.gj,bc.2k.h3,8.2n.gn,5q.5.i5,3gu.1x.bx,1g.2l.bn,2e.2q.cj,2.2o.ci,4.84.cg,9.24.bx,7m.15.cj,1.0.bx,2.0.cj,5.11.cb,3.12.bp,3.b.cb,2.0.bp,1.1.cb,4.2y.ch,5.29.cg,9.2j.bv,8.2o.bt,gs.5i.bo,3.2k.c1,i.2f.bp,3.2o.c1,cm.18.bp,5p.2q.cn,dz.2k.bx,8.49.bp,1b.2m.c8,6.2p.cl,31s.3s.bx,10i.nt.cu,18.1.cg,5v3.32.cu,12l.13.bv,1p.2q.bz,6en.2d.bv,13a.6k7.c1,15l.6mx.br,12v.6pq.bp,102.89.bw,3.2k.cc,8.2n.cd,6.5b.by,63p.2d.bw,10i.6mx.cm,12v.8mz.cl,5.7e.c8,3q.5h.ck,6bv.6q5.c9,12f.2l.cp,30.o.c3,24.3.c4,2p.8.c3,gq.p.c9,1t.1v.bq,w.2l.c6,8.5c.cr,30.2j.co,8l.h.cr,2b.n.ct,4w.2n.ca,gt.2p.c7,5o.2p.c0,3.ax.co,6v.1v.c9,2k.2z.c5,4.0.dd,2i.2j.c2,3.0.c5,g.7.c2,45i.6kf.bq,15d.6pa.c3,10i.1c.ct,3.9x.cf,68t.4a.ct,11d.1c.ce,3.r.bn,n.6hm.ce,1.6.bn,4.0.ce,1.2.bn,2.35.ce,11t.ecp.c4,12u.6kf.cs,185.2q.c0,3.2m.ck,6.2o.c9,jj.2p.cq,o.5h.c4,2a.6b.bu,af.5.cp,o.e.c2,1b.0.cp,8.ph.c2,6s.9k.bs,4uw.7v9.d3,2.2q.cw,17.24.d3,2c.5b.dg,5t.2c.d3,38.7.d5,3.0.dj,2h.cu.d5,c7.h.d3,5x.4i.d5,8.0.d0,k.7x.d5,bj.25.d3,2.2q.dc,2.2q.da,2.5r.dd,ay.5e.db,5.6z.d8,31r.2b.d3,13b.ew.dj,1t.2j.d6,60x.57.dj,10g.1x.d4,w.f.cy,z.7.d4,y.2.cy,gv.u.d4,7i.2j.d6,5nb.6t.d4,yk.do.d2,9.5c.dh,60w.7c.d2,yb.0.df,1.2.di,8.2z.df,53.2p.di,7eq.6pa.de,10i.6p2.cz,10q.5q.d6,5.1.dj,9.0.cz,6e0.55.d6,13a.2n.cx,6.s.d4,2a.8.d6,29.3b.cy,2.9.d7,1t.3.cy,2.2o.d7,b9.2p.d3,2.2k.d1,8.5d.cv,26.h9.d9,8.6q.d0,1n.d.d9,57.co.df,17.6v.di,l8.6.de,2c.5h.d6,48u.0.ej,15.y.ep,6.0.ej,jz.1k.em,3yx.2h.ej,1uz.7.em,2.0.ej,1.0.em,7.k.ep,9.3.em,1.1.ep,1.0.ej,4.5.ep,2.0.em,1.1.ep,1.0.em,4.1.ep,7.0.em,1.0.ep,1.0.em,4.0.ep,4.19.em,d.0.ep,m.0.em,2.0.ep,f.m.em,2.0.ep,1v.0.ej,6i.0.em,y.0.ep,1s.0.ej,1.0.em,1.0.ej,5a.24.ep,3g.2.em,4.0.ep,1.1.em,2.0.ep,1.n.em,1.0.ej,4.8.em,2.0.ep,1.w.em,3.0.ep,1.0.ej,1.0.ep,2.0.ej,b.7.em,3.8.ep,2.9.em,10.m.ep,8.0.em,e.2f.ej,5n.26.er,k2.5xx.ek,a.0.er,2.j.ek,1.0.er,4.14.ek,3.0.er,6.0.ek,1.1.er,11.rr.ek,ag.lzp.fg,15n.5.gd,6.r.fk,6j3.0.gd,1.6.fk,2.0.gd,c.0.fk,b.0.gd,m.x.fk,1v.0.gd,b.0.fk,112.17.el,nt.5v9.eq,3.d.el,1.0.eq,1.h.el,f.3.eq,3.p.el,1.0.eq,1d.0.el,j.0.eq,b.0.el,2m.0.eq,yg.6mi.es,13b.d.ej,lu.11.eo,5wy.k.ej,1.0.eo,1.g.ej,a.0.eo,4.c.ej,3.5.eo,2.8.ej,1.0.eo,18.1k.ej,10i.6pa.en,10i.1k.gb,18.2m.fi,7.2m.ew,e1.z.f4,5wy.a.gb,9.0.f4,4.1p.gb,3.0.f4,m.24.gb,10i.6lq.eu,142.6mx.fb,12v.1b.gf,1h.2l.f8,gw.60o.gf,2d.0.eu,10i.6pa.fo,10i.0.fa,1.1a.f7,ky.5xw.fa,1.0.f7,2.0.fa,4.0.f7,15g.6pa.ew,10i.6mh.f5,13b.6mx.ga,15n.2q.gc,2.2o.g3,md.r.ew,3.r.f5,y.0.ew,1.n.f5,5.0.d6,1z.0.f5,6px.1u.fh,x.2p.fx,3.2n.fd,5.2o.fz,4.0.f2,1.o.f3,6.1q.f2,1.0.f3,1.1.f2,8h.am.fh,2.0.fx,3.6.fh,1.0.fx,1.2.fh,2.2q.fn,2.2q.g2,ma.2n.gi,4se.4l.fh,112.10.fp,1s.2q.fc,6en.2s.fp,12v.6oq.fm,112.6ln.fj,145.10.ff,5.6j9.f1,1.0.ff,m.p.f1,2.0.ff,5.k.f1,13b.25.fr,n.2n.fu,5.2k.fw,8.11.fv,4.p.ft,5.6.g6,3.c.fv,3.0.ft,b9.f.fy,5xi.0.fr,2c.0.fy,g.7.fr,12o.6mh.et,13b.6mk.gg,138.6mk.f0,138.6pa.fl,10i.6ng.g1,12c.6n0.ge,12s.2c.ev,jw.d.f9,5xk.a.ev,6.0.f9,3.b.ev,8.3.f9,8.0.ev,3.0.f9,2.c.ev,a.0.f9,8.2v.ev,10g.6mx.fs,12v.6nt.f6,11z.6mz.gh,12t.6md.g0,13f.23.fq,p.2q.ez,2.0.ey,1.p.fq,5.h.ey,3.3.fq,12.5.ey,1.0.fq,3.2k.ey,698.55.fq,10i.1v.g4,4.1.g7,s.5c.g5,6c1.4.g7,4h.k.g4,13b.7.g1,3.2f.gh,3.2o.g0,3.2n.ex,jm.2m.g0,5.10.fe,5.7.g0,18.0.fe,1.2.g0,3.0.fe,2.2k.g9,8.2k.g8,9.2n.g4,5.p.g8,4v.5h.g4,66a.2g.ei,d.2k.dl,30.5e.e2,5.7.ec,4.2d.ed,2.0.ec,2.2k.eg,8.i.ee,3.6.ec,1w.0.ee,6.2d.ei,5y.2o.dm,5.5f.ei,5.5.eb,2n.5.e1,1.0.g4,4.29.e1,8.0.e0,1.3.e1,7.6.e0,dg.2j.ei,8.2k.ea,8.5i.e4,2u.r.e8,4t.g.e9,7x.2j.ei,3b.b.dw,9.4h.ei,8.5.dt,6.n.ei,11.3.dr,i.0.ei,1.1.dt,6.2k.ds,3pl.4n.ei,i.0.im,10i.6pc.dr,10g.6pa.dl,10i.6q6.e2,zm.27.eh,l.2l.ef,6es.55.eh,10i.6n0.eb,12s.1k.e5,18.g.dk,5.o.e5,1b.1.dk,1.0.e5,2z.2o.dk,5o.68l.e5,10i.86.e7,7.4.dw,6.29.e7,3.0.dw,5.5l.du,2r.2k.dz,8.3r.dw,a5.a.dy,1.1.du,28.3.dy,6.4.dv,6.1.dy,2g.5f.dv,5.0.dx,1.3.du,7.2b.dx,1.0.du,1.1.dx,568.37.e7,12g.26.e6,m.f.do,6.5p.e6,22.2q.dq,66b.0.e6,18f.2p.e3,4.8.e4,2.2o.e3,m2.2j.e7,8.2q.dp,2.bw.dn,ad.2p.dr,3.2p.dl,3.5.e2,5.2f.dk,6hf.78w.qp,7.2q.oz,2u.2q.pf,jt.1je.qp,2n.4.ow,m5.3mc.qp,xj.2r.qq,jh.11.p0,1s.5v8.qq,3.2.p0,1.3e.qq,11z.6pa.pi,10i.2o.q5,1.0.dv,5o.35.pk,2f.35.pt,7.1.pk,1y.2y.pt,3.8.q5,83.2k.px,9.0.pu,a.0.pw,2h.6.pv,2m.8.py,j9.2x.pk,5.0.pm,29.0.pk,8.9.pm,4s0.2w.q5,12r.6pa.pk,10i.gg.oy,8.2t.q3,b4.cd.oy,1i.7.q4,gi.3.oy,7.0.qq,29.4yk.oy,zk.6mz.ps,792.fe.qp,16x.f.pn,6.0.e3,1z.6.pn,2.2q.pl,2v.5h.qd,2.2q.pz,2v.2p.ps,5n.2n.qp,4.2l.ox,7.2k.ov,jp.2j.pi,8.1m.qr,3.0.lv,v.6.qr,2.3.pg,i.1.qr,1d.0.pi,l.0.pg,j.7.qr,2a.2k.ph,9.1.qr,9.3.ph,2e.2k.pe,5qd.i8.qj,67.4.qf,r.1k.qj,1.0.qf,1.0.qj,4.0.qf,4.2t.qj,3.2l.qe,7.5ok.qj,yb.d.qk,8.0.qo,27.2k.qn,j.2i.qk,k.1z.pm,1.6bn.qk,138.6pa.ql,10i.6mx.qm,12v.6pa.q6,10i.6t.qs,1j.5l.pc,2s.0.p6,2s.0.p8,2s.p.qs,7m.8.p2,5pd.57.qs,10g.6p6.pj,10m.2t.qa,2s.2j.qc,9.6es.qa,12n.6pa.q1,10i.13.qj,w.0.q0,u.5e.qo,2x.5l.ot,1e.42.q0,b7.3.p5,i.52.qs,2p.b.pb,2i.0.p3,a.1.pb,25.0.p3,34.2m.p9,5p.2.p1,3b.av.qs,dk.2l.pd,7.2n.pa,5.4.p7,7.0.pa,59.2.p4,5i.2p.ou,3.2k.op,5s.3o.qt,1x.0.or,k.0.qt,1z.3.or,10.1v.pj,d.2f.oq,2.2p.os,gr.3.q8,5h.4.q9,2o.9.q7,do.0.qa,2r.3.qb,2q.5c.q0,gw.2l.q2,6.2.qg,2r.1.q1,9.0.qg,2i.h.qj,2a.2t.qh,2r.2.qi,9.0.qh,au.83.q2,31.0.pp,2r.2o.pq,5.1n.qj,9h.2j.q1,j.52.pr,7.5l.po,b3.2b.oj,h.2o.ok,5.89.o4,2.5f.o6,2y.1u.oj,6s.k.ok,28.89.oj,3.4.nz,25.1.oj,1.3.nz,1.5jw.oj,xi.p.of,4w.2j.ny,8.a.o9,a.0.oe,b.1t.o9,1.1.oe,2u.0.ob,1.1.oa,9.29.ob,3.0.oa,2.0.ob,63k.2s.of,12v.1k.on,40.s.od,6dt.27.on,13g.j.og,2.2.oc,8.6m2.og,12v.0.oi,1.f.oh,5.z.oi,41.5.oh,5.6h2.oi,12v.1c.oh,3.s.ol,6hy.0.oh,1i.m.ol,8.0.oh,13b.6mx.ol,12v.7b.oo,12.l.o1,6b7.1i.oo,145.6mh.o1,163.15.ny,1.0.o3,1e.6.ny,2.b.o3,2h.i.o2,53.3i.of,fy.5b.oi,31.1.o1,gm.8a.o5,3.5h.o8,2u.y.o7,5h.5f.o8,2x.1q.om,8.3s.o8,4j.2k.om,9.3.ol,7.29.oj,1.0.ol,7.19.nz,6.w.o0,2.9.nz,1.0.o0,1.0.nz,1.0.o0,1.0.nz,4pi.ov.se,5p.3n.sr,1x.3o.t0,il.87.s3,4.p4.s4,2p.1.se,2q.f.sw,2d.2o.su,3ph.5t.se,t.0.t2,z1.0.s0,1.0.sm,a.nj.s0,17.h.t1,d.k.t2,5tr.2e.s0,m.v.t1,3.4.s0,2.0.t1,1.0.t2,1.e.s0,2.31.t2,a.0.s0,xp.6pp.sa,103.2v.sk,8.0.s2,2d.0.sk,z.1v.s2,2.5d.st,7.g.sv,55.f.s1,60a.54.sk,10i.6ln.s2,145.13.s1,34.am.ss,65c.32.s1,1rm.dq1.s7,10i.6pa.s6,13a.2l.sm,8.2m.s7,6.2j.s6,7ex.6rm.sy,10y.2p.sz,3.2p.sj,2.2p.sc,4.5h.sl,dz.v.sp,1x.us.sy,m0.5g.sx,4.2j.s7,53k.0.sy,669.lu.sz,8ni.6rx.sx,xu.6pz.sj,zt.6qa.sp,zi.7vo.s8,2g.3a.sd,2b.4.sy,664.55.s8,9cj.7bt.sf,3.5f.si,gt.30.sf,2k.yc.sh,fo.2n.sf,2x.mj.sg,9.0.tc,22.0.sg,4h9.ecp.sf,12w.6mw.sh,12w.6p9.sf,10i.6od.sb,1c.13m.sq,21.2l.s5,8k.2k.sg,bc.2o.sq,4.2j.sn,9.5.sb,5.1.sq,28.2w.sb,5.2l.so,6.2q.s9,58z.55.sq,10i.6q6.sn,zm.6ob.so,11i.7pr.uv,2t.5.ut,19.5.uv,11.5k.ut,jo.e.uv,2e.2m.ut,5.i8.u4,7d.5x.tb,25.f.uw,5.1y.tb,dw.5l.uv,2q.87.ug,3bm.j1.uv,10i.6mz.ut,12t.6n7.uq,12l.27.ty,l.2m.uy,7.1a.ty,1i.dt.ur,3.46.ty,5k.43.tv,2.2q.uz,jj.2p.ty,3.j8.uw,76.p.ty,p.1s.uw,1u.47k.ty,xp.6my.ur,12u.6pa.tv,10i.6p4.uo,10o.6qj.t8,14t.2l.ta,2z.5.tc,7ek.6xw.tg,rv.6pp.tt,103.1w.ud,kd.1b.tt,1h.5x0.ud,1.0.tt,v.1.ud,12u.6rt.tg,xz.6ob.tf,11h.6rt.tp,xz.6rf.tq,yd.6q0.tj,zs.eb0.ts,14k.6q8.te,zk.6se.to,xe.6qr.th,z1.6mh.tm,13b.6py.ti,zu.6pz.tk,zt.6pz.tn,zt.6pa.tr,10i.6nm.tl,7uf.3.te,1.0.tg,107.10.u5,f.z.u2,2.9.u5,1.0.u2,2.2p.t4,4.83.uw,e4.2q.uu,3.2n.uw,mc.2q.uj,2.2q.um,2.2q.uk,3.2k.ul,8.1j.uk,hw.2o.ul,4.5p.ui,50f.6n5.uw,12n.6pa.un,1pj.5ve.uw,15d.6rt.tu,xz.6pa.td,10i.eai.u7,152.6o1.uh,11r.6s3.u0,10h.0.t6,1.6.t7,e.25.t6,2.2p.us,4.2m.u6,jl.2q.ux,3.2p.ue,3.1a.ux,6od.6p5.t9,10n.6pa.tz,10i.6q2.u8,zq.6n5.uf,12n.6r7.tw,yl.ee2.u6,11i.6pc.tx,10g.6pp.ue,1un.0.ua,1.f.t3,f.1p.ua,1.2v.t3,5.2j.up,8.0.uc,1.r.u1,3.g.uc,6ll.6s8.t5,xk.6pa.up,10j.ef1.t5,10j.6mw.up,12v.od.u9,o.5ik.u3,ck.10.u9,i.0.u3,3.h.u9,q.1b.u3,12.y.u9,zk.0.ub,1.f.t3,e.6jb.ub,4.0.t3,3.0.ub,2.0.t3,1.0.ub,1.a.t3,5.e.ub,4.3.t3,1h.0.ub,1.0.t3,12u.1x.u1,kc.n.vo,5x9.1.u1,1.0.vo,2.1e.u1,8tx.7v4.rg,8.5c.rp,8.j.rl,2.12.rm,2.f.rl,g.0.rm,3.0.rl,1.0.rm,1.1.rl,2.2o.ri,4.8f.rj,5i.2p.rg,3.z.rl,1t.2k.rj,30.2j.rl,e4.6f.rf,4q.2j.rg,9.8c.rw,5k.1j.rg,18.2o.rw,4.2n.r1,2y.2s.rw,2r.2k.rr,9.5h.rw,2v.zw.rv,8.2j.rz,9.5b.rb,8l.i.rt,2.8.r7,2.1v.ru,2.0.rt,1.27.rg,1.0.ru,b.0.rg,1.0.ru,1.0.rg,1.0.r7,1.0.rg,1.0.rt,1.0.r7,2.3u.rs,2tr.6mg.rg,13b.10.ra,1s.0.rc,1.5.ra,5.i.rc,c.1f.ra,6.0.rc,2.2n.re,6.ay.rn,2y.5g.ra,6s.4b.ry,2w.2n.qw,6.2n.ra,b8.2l.qv,8.q.ra,21.2p.rd,3.2n.rk,6.5.rj,4mj.2v.ra,12s.6py.r7,zu.1k.rq,f.6.r0,n.q.r6,4.0.r5,4q.6g.qz,65d.0.r0,2.0.rq,2.0.r0,3.2q.rq,12q.5r.rz,1s.0.rx,eq.1l.rz,6q.39.rx,2c.5p9.rz,10e.6s3.r9,xp.6pa.qx,13b.2p.r7,2.2q.r5,2.2l.r2,7.33.qy,gd.3e.r4,26.2o.r3,z.1p.r4,31.s6.qu,2e.1.rz,b3.2m.qu,6.rj.rz,9.9k.rx,ff.ay.r8,gu.ac.ro,i1.4r.rh,t.1.qx,27.n3.rh,1x.rp.qx,ji.5c.vc,9.2p.vr,3.2j.vp,bd.4q.vc,6d.3k.v3,55d.12.vc,1q.6.v2,4.e.v1,ah.i.vc,2.0.v2,3.1o.vc,3.0.v1,d.1x.vc,10y.5i.vn,2.p.v0,6.q.vb,4.w.v0,1.1.vb,1.0.v0,2.0.vb,2v.5c.v0,5s.665.vn,15r.6d5.vc,14a.6pp.vr,103.6pa.vp,10i.61.vm,2b.1i.vf,43.2p.v5,5n.18t.vm,2f.sr.vp,3tx.57.vm,10g.27.v5,l.3e.vh,g3.b1.v5,x.g.vj,1i.6j.vh,fo.2n.vj,4v6.55.v5,10i.1b.vs,y.0.v5,3c.e0.vl,60k.g.vs,157.8a.v6,2u.af.va,q.5ys.v6,17j.3f.v4,1c.1.vr,k.0.v4,j.2a.vr,7.2p.vk,4.5f.v5,b9.2j.v4,5t.8m.v6,at.0.vd,15.7.vm,3.1t.vd,54.6i.ve,1u.bf.vi,2i.5y.v7,6.0.vg,1z.0.v7,30.90.vg,7p.d6.vq,el.3j.v8,22.g.vq,7v.3r.v9,37p.a3.vt,2q.4.wr,6.b4.vt,6d.m0.wb,5t.4y.vt,l.5c.w9,8.2o.w7,b8.2g.vy,d.58.vz,c.5c.w3,3v4.4l.vt,112.aw.w4,jp.2j.vv,9.2m.vx,6.2p.w8,5hb.2s.w4,12v.2h.vv,33.0.w1,1.12.vv,2.u.w1,q.0.vv,3.1k.w0,6a9.4l.vv,112.6k7.w8,4.0.w7,3.3x.w8,11h.6mh.vu,13b.6mk.w5,138.6pa.wa,10i.6pb.vx,10h.6oq.w3,13v.j7.wa,8k.0.w2,1f.5.vv,5.g.w2,i.0.vv,6.5c.vw,8.5h.vx,2.2q.w6,2v.2j.w3,698.6mk.xw,d.0.xt,1.4.xw,4.0.xt,1.1d.xw,k.0.xt,8.2v.xw,2.4.xt,1.7ph.xw,xp.6p4.y7,10o.6ob.y4,11h.6mh.ye,13b.6mh.y1,13b.6pa.xx,10i.6vj.y3,u9.6pa.yg,10i.0.xt,6sa.0.zh,xj.m6g.xt,yv.6pc.xz,10g.6pa.y9,10i.6mi.yf,13a.6k5.y2,15n.6mc.y0,8t9.0.yt,a.0.yy,a.0.yv,6ju.0.yy,b.0.yt,1r.0.yy,13b.6ok.yb,118.6lj.xy,149.6ke.y8,15e.6qr.ya,z1.6mk.y5,138.6ln.yd,145.6ou.y6,10y.6k5.yc,15n.6mh.xv,13b.6qh.xu,zb.ec1.z4,13j.6pa.z0,10i.1n.yr,15.5.z6,6.o.z5,24.8.z6,w.7.z0,y.0.z6,8.2k.z5,bd.0.zh,5y5.4y.yr,10g.ec9.xi,13b.6pa.ym,10i.7si.z2,7n2.6pa.za,10i.6s3.yi,xp.6pa.z8,10i.6ml.yk,137.6oq.yp,112.6mh.xs,13b.6mk.xk,138.6k5.xd,15n.lzq.yn,15m.6mx.yo,12v.6pa.xe,10i.6mk.yq,138.0.z1,1.10.z3,mc.19.z1,2x.5.xg,5sh.0.z1,l.d.z3,f.5.z1,3.5.z3,h.0.xg,3.0.z3,2.3.z1,138.6ob.yj,11h.z.xh,6.6j0.xf,1d.z.xh,13b.6mh.ys,13b.6mi.xq,8t2.6mh.yh,13b.27.xo,l.2p.xn,5n.1n.yx,2.0.z7,k.f.yx,4.2k.yv,5t.631.xo,10i.6pp.xm,103.e.zb,6f1.63.xr,z.0.zb,13b.6k8.xr,15k.6pa.xj,10i.23.yz,6.0.zb,k0.d.yu,5z1.3n.yz,10i.6pa.yl,10i.6pa.z7,10i.25.yt,e.3.yy,6hl.1r.yt,13u.0.xl,5k.2k.z9,8.2k.yw,5y5.r.xp,2v.8c.xl,14t.6v7.wk,ul.0.wo,2t.18.wn,2y.84.wp,4e.2o.wv,8g.4a.wr,1a.2e.wm,4.5.wy,1.2q.wm,50q.go.wo,12v.6wv.wj,sx.6u7.wn,vl.6ui.wl,va.6pa.ws,10i.6mk.wr,138.6m3.wq,gj9.0.wt,2s.2o.wx,4.2h.x7,b.0.wi,1.2.x6,8.2c.wi,1.0.x6,1.0.wi,jk.2p.wt,6si.6ok.wy,118.6pa.wm,10i.1a.we,md.2.wu,1c.f.wm,5x1.0.we,13b.6mk.wu,139.q1.wp,5g7.8e.wt,5i.0.wp,9.0.wt,1.0.wp,9.k.wt,f.145.wp,1.q.wt,65i.ih.wp,112.7.ww,mc.5yz.xb,1.0.ww,4.u.xb,3.0.ww,t.0.xb,1c.0.ww,1.0.xb,2y.0.ww,y4.0.wf,1.n.xc,1b.6i6.wf,1.0.xc,9.0.wf,7.0.xc,7.0.wf,u.0.xc,3.9.wf,3.f.xc,18v.p.x0,6.h.x4,w.0.x0,2.0.x4,1.0.x0,1.1.x4,1.0.x0,1.2.x4,3.0.x0,2.0.x4,1.p0.x0,5.2n.x2,5.2l.x3,7.m.x1,6ma.6kc.x5,15g.6pa.wg,10i.1u.wv,3q.71.xa,67k.46.wv,11h.6mk.x8,161.ebp.x9,112.6b.wz,4t.2l.wd,66g.1y.wz,13p.6pc.wh,8t1.89.wv,jj.2j.xa,1d.x.x8,r.m.x5,od.0.wc,v.k.wz,a.6l.wc,3.ty.wh,4yd.0.118,2t.4m.11g,4.1.yn,g.5.11g,mg.ub.118,9.x.11c,1v.5.118,z.g.11c,4cs.861.118,13a.2q.117,3.c.118,8.2.117,26.6.119,e.1z.118,6ca.4y.117,10g.3p.11e,1v.69.119,lj.g.11b,2c.4.11a,m5.3i.119,22.5b.112,4mx.55.11e,10i.26.11f,m.19.11q,i8.609.11f,13a.2p.116,3.1i.11r,hz.y.10r,5wy.a.116,4.0.10r,5.7f.116,xp.0.11j,1.m.10t,s.16.10s,7.2q.11k,3.5.11m,5.6.11l,4.1z.11n,1.0.11m,1.0.11n,1.0.11m,3.0.11n,2.0.11m,1.2p.11n,b7.x.11h,1v.18.11j,5tw.0.10s,2.0.11h,8.0.10t,o.0.11h,k.0.10t,u.0.11j,5x.0.10s,xe.bn.10p,2.4.113,is.fr.10x,59t.a.10p,15d.0.10z,1.18.10w,4b.2k.114,8.7c.110,25.m.10p,3u.5xw.10z,9.0.10w,b.14.10z,19j.0.11p,1.h.10q,3.19.11p,5.5.11o,g.0.11p,1.0.10q,jo.1l.115,3.5.11i,e.d.115,2.0.11i,5.2q.115,p2.2q.11o,2.42.11d,ky.i.10y,3.7.10z,1s.72.10y,1i.3r.111,1t.5.10u,2n.9.10v,4rz.a4.11v,11.n.12i,h.d.12f,12.0.12i,gw.15.12g,k.e.12f,h.0.12g,4.0.12f,5.1i.12g,24.2.12i,i.3h.12g,5.0.11s,514.8b5.11v,y6.6ln.12f,145.7.128,e.d.127,h.o.126,1a.dg.127,6.3.11s,57.5xw.127,15n.y.11x,7.4.124,4c.h.120,oj.5b.121,5oj.v.11x,10i.5s.11z,2l.68.12h,q.0.121,64u.a.11z,15d.84.12h,9.d.12l,lv.5tz.12h,118.yb.11y,10.0.10x,n.0.11y,r.4.vq,74.3.10x,g.5.12a,2o.2j.12h,57r.4.11y,145.2r.12e,1.1p.11t,a.0.11u,r.0.11t,2.0.11u,1.1.11s,9.2f.11u,2.2k.113,9.4.11u,6a0.18.12e,164.2j.12f,30.3t.125,if.y.123,1u.y.122,1u.w.121,9.1.11x,2r.3.121,1k.11.120,fn.2q.12k,2.9f.12l,1p.ft.12j,97.3p.129,cz.6.12b,5.29.129,j.9u.12b,ev.0.12c,v.h.12d,n.1.12c,3k.13.12d,w.0.12c,28.f.12d,hn.2j.12i,8.1m.11w,3.e.11v,h.0.11w,9.12.11v,1p.84.12i,bc.2n.11s,6.f.12e,25c.7v7.106,p5.8d.108,a.m.10i,1w.3e.108,da.ax.10c,4mv.d.106,b.0.10e,1.7k.106,xe.1t.107,6.0.108,ka.608.107,13b.6rj.10d,y9.6mh.10e,13b.6m2.109,13q.33.100,a.nc.zo,9g.2m.100,2y.gn.101,l.5.100,5.a1.101,13.4qz.100,10i.2x.10b,6.0.10a,j6.5zt.10b,13q.6m2.10a,13q.6kf.10h,15d.eed.zu,117.ecp.10i,12v.6oa.zh,11i.on.zs,4.0.zv,5ve.4k.zs,113.4e.zv,3.1.zs,12.2k.zw,6c1.0.zv,15n.vc.10n,4t.6s.10g,5eq.2o.10n,11h.6oq.10k,1vn.1c.10i,c.0.108,1.0.10i,13.14.zs,a.0.10i,1d.89.ze,e0.k6.zg,7m.zv.zf,jp.5b.zz,9.ta.10k,1a.7j.10g,s.72.10f,2cm.7sw.zq,9.2.10o,26.ue.zq,6.2k.zc,2z.2n.zx,6.2j.zc,bd.91.zq,22.1ch.zr,4io.6m8.zq,10r.1d.zy,9r.9y.zd,2b.1l.zy,5n.3z.zd,1l.5e.zm,5em.7ux.zy,10i.1w.zj,w.0.zk,1.10.zj,4.16.zk,1.4j.zj,kx.2k.zl,9.2o.zj,3.2n.zt,jm.a4.zn,4no.57.zj,10g.6pc.10o,10g.1x.10j,w.v.zp,6gq.1.10j,15d.3x.102,k.st.10l,2.2p.10m,5la.16.102,164.2p.zn,3.2m.zm,6.n.10j,lk.6m.zp,l7.1u.zq,x.2n.105,5.2k.103,9.k4.104,4w.48.zz,f8.5e.zc,6.2p.zq,3.2m.zc,kg.h.zi,3.e.zc,r.cu.zi,3cq.6a.134,23.8p.12n,2e.2k.12p,9.63g.134,103.6k5.12r,15n.19.12m,1j.7n.12v,q.6s.12m,1j.o.12x,25.61k.12m,11z.2x.12z,2o.q.131,o.6.12z,17.1v.131,c2.631.12z,10i.24.12q,o.7.13h,2w.2k.13i,2p.d.13g,68o.55.12q,10i.6oq.13j,o97.dq.134,6.3s.12x,a4.69.134,22.1w.12o,hl.5h.12w,2.6s.12y,fh.6j.132,1t.2j.12z,8.0.133,b.10.12z,4.2.133,13.0.12z,e4.5c.130,30.z.12u,1t.hp.12t,1r.d5.12s,3c7.1p2.139,35.dn.13k,b2.8s.13l,3uh.85.139,xj.6mx.136,12u.6pa.138,10i.6pd.136,10f.6k6.137,15m.o.13a,25.2.13b,1c.6ia.13a,13b.d.13d,2f.gg.13f,9.cc.13e,24.5mh.13d,15e.ea.13b,39.0.13f,dm.5x0.13b,xn.6ob.13c,14a.az.139,5.b9.136,5f.8c.13k,u.e7.135,7h.ar.137,6h.97.13a,1d.2k.13b,5i.7d.13c,9l.57.13a,d.0.13f,3c.22.13a,2n.37.13e,ba.d.13c,1v.2j.13n,9.68.13m,23.2n.13n,3bl.ng.13z,1.0.140,1.6.13z,1.0.140,1.2f.13z,1.3.140,6.2.13z,1.2.140,5.5th.13z,1.1.140,1.19.13z,1.0.140,1.1g.13z,1.0.140,1.5.13z,3.0.140,1.4z.13z,10b.e.13r,g.y.13z,r.3.13r,2.0.13z,4.2p.140,2.2q.14g,kd.sg.13z,1a.ay.14f,6.o.14c,g0.2k.13s,p7.ax.146,acg.5.13y,5.dm.140,1.0.13y,1.9.140,3.0.13y,t.1t.140,7eg.5.13y,1.0.13z,1.0.13y,3.5.141,1.13.13y,1.0.13z,1.6y.13y,2.0.141,1.13.13y,5.0.13z,3.0.141,2.0.13z,6.54.13y,77r.dj.141,138.6nb.13s,12h.6of.147,11d.c5.14c,1r.6.14e,663.2c.14c,13b.25.143,67.b9.14d,2o.bt.143,22.2l.13v,30.1a.13p,5d6.4c.143,176.2l.13s,2o.3i.13w,23.z.141,1t.3t.14f,3.z.141,g.0.14f,3.2.141,1.0.14f,8f.2j.140,mh.2p.13z,3p.9l.13t,bt.2p.13z,5n.2p.13p,2u.10.13o,1s.q.13p,4v.1e.143,6y.2j.14c,8.2k.13u,5t.y.143,451.42.13r,5.0.140,2s.nn.13r,2r.2.14b,2q.sv8.13r,zr.2q.14a,3.2j.144,31.1.14a,oy.2q.13x,2v.q4.13q,4tg.g.14a,12v.6mz.13q,12t.b0.14h,jk.3y.13t,1x.29.14h,9.w.148,3a.3.13t,5cz.2s.14h,12w.2w.148,2o.0.149,5k.690.148,15n.6mh.142,164.5e.144,5.2q.145,ji.68.14b,m5.7t.14h,45.6z.142,8a.5c.148,5t.8p.142,4rv.f2.159,8.0.14s,6y.cw.159,41.do.158,5j.csr.159,10g.b7.14s,8.0.14k,k.1.154,ik.2w.14k,2p.5z.14i,19.4.14s,1k.4r.14k,8l.ax.14s,3t.a.159,4is.2w.14s,12r.6pa.14i,8qa.q.15a,4u.5n.15b,6dj.k.15a,10i.6ns.154,120.6k5.153,15n.bb.14j,2m.3.153,39.636.14j,186.e.159,q.1.14s,31.15.159,t.1ir.14i,j.6.15a,18.0.14i,v.2.15a,jn.2p.159,3.l.154,27.6.14k,2m.2p.154,d.2j.158,2r.l.153,aj.5r.14j,mb.sp.153,1l.dx.14j,9.5.14k,2j8.6os.14v,2.0.14o,2.37.14v,7.0.151,1.2.14v,107.2q.14z,3.2m.14y,6.b6.14r,c6.u.14y,1e.10z.14t,gx.33.14z,27.1b.14y,d.3x.14u,9.0.14t,y.6y.14u,9v.t.14q,2.0.150,1p.1.14q,7.2q.14n,ji.2q.14w,3pe.1w.151,kd.5xw.14x,2.7.151,1.1.14x,17.0.151,9.2.14x,4.2a.151,35.0.14x,yb.6pp.152,103.1s.14x,11.5n.14l,6by.80.14x,xe.6pa.14o,10i.0.150,1.1y.14p,a.6hw.150,1.3.14p,1.1d.150,1a.0.14p,1.0.150,12u.129.14l,k3.89.157,2w.4s0.14l,10b.8d.155,5u.5v.14w,603.2u.155,12t.7h.156,w.n.150,25.5e.155,5.1l.14m,4.6.155,p.6.14m,b7.5c.14r,8.dp.14y,7.6.14r,86.50z.156,12g.1f.15k,a.2.15p,6m.wz.15k,5et.0.15p,9.7rv.15k,13b.5l.15l,2s.5b.15k,gw.2o.15n,4b.1b.15l,2.4.15m,2o.2q.15o,dy.mw.15g,4b6.7p.15l,xp.6m9.15e,13j.6n7.15c,12l.eei.15f,112.2z.15t,3g.al.15i,9.0.15f,50.8m.15t,32.0.15i,a.5r3.15t,8t3.2m.15l,7kd.cn.15d,42.2k.15q,bc.l84.15d,12n.2n.15i,6.0.15r,32.7m2.15i,18.51.15q,31.0.15r,2s.2k.15q,80.b5.15i,j.4.15h,5jm.32.15i,12l.6o2.15h,11q.7q5.15j,5i.5b.15h,699.4v.15j,10i.dx.15r,32.2.15u,2g.65t.15r,13v.4w.15h,py.ab.15i,ep.4r.15q,mh.8c.15r,2i.2r.15u,b.0.15r,a.1.15u,2r.0.15r,28.pc.15s,as.162.15d,2m1.83h.16z,3a.5w.16t,26.4.16j,ds.ay.16z,8i.87.16w,5.2k.16l,h5.0.16y,ri.1i.16r,1.0.16s,11.2.16r,2y.5i.16s,4j.3.16r,2kp.fq.16z,a.1.16j,3.k.16z,4w.0.16j,xz.21.16q,8.6hx.16l,1.8.16q,4.0.16l,z.1g.16q,12u.6n4.16l,12o.6ko.16n,154.6kc.16p,15g.7.16o,4.5d.16m,6eh.1.16o,15m.6mh.16k,13b.25.16x,o.2m.16k,6hi.1.16x,15n.2p.16z,2.2o.16v,5.i.16m,2a.x4.16k,8.2p.16x,b7.av.16j,j.dd.16u,5eo.7va.164,2.0.167,1.6.166,4.9.167,1p.8.166,3.6.167,1q.i.16i,lh.16.164,7.2q.169,2.2k.165,9.av.16h,8l.2m.16d,2y.2m.15v,2y.2m.15w,gt.66.162,iu.2n.160,1u.6.164,x.2n.15y,2x.5.15x,ih.9.16g,l.10g.16f,2ow.6mx.16i,12v.v.163,13.0.164,6i7.2s.163,12v.6mx.16g,12v.d.16b,2g.dq.16a,65j.0.16b,13q.6pa.15z,10j.6m8.16d,13j.6kb.15v,189.2n.168,q.2m.16i,lu.i1.16g,9r.86.16c,jm.w.164,1v.2q.161,3.86.15z,5.41.16d,9v.az.16e,5p.2n.15w,6.i4.15v,3ib.8cw.18h,7g.2k.17o,30.12.18g,4i.bj.17m,55.1a.17l,5.g.18d,p.1.17l,1.0.18d,3j.87.17l,dh.3e.18h,30.5f.17q,22.2k.186,8.p.17r,g.1.17q,cr.cc.189,co.2m.18h,5.bq.188,26.2l.17y,bb.2.17z,5i.3.17u,7.0.17x,b.i.17v,2.j.17t,7t.db.180,28.36.17w,gb.1aw.18h,8n.6k6.189,15m.6mh.17k,13b.1s.17s,1.0.189,5q.6cq.17s,15j.5f.187,5.az.18f,5.4w.18e,5yl.2s.187,12v.6k5.18c,15n.4j.17n,25.8z.17p,2u.33.17n,o.2k.182,5t.5pk.17n,15n.7m.181,q.1r.183,8q.66h.181,14u.7k.185,49.6.189,h1.2k.18b,8.3b.18a,7u.83.184,66h.7tx.17f,1e.n.17e,i.13.17f,1.0.17e,6.0.17f,1.4.17e,2.0.17f,1.2v.17e,2v.2l.17i,e3.2j.17f,8.gr.170,89.2z.174,ot.2q.173,3.2m.172,5.84.179,k9.3d0.17f,10r.20.17d,8.0.171,k1.631.17d,10i.6mx.17i,12v.1uj.171,f.53.17j,4k5.34.171,12i.2h.17b,5w.2j.179,699.2u.17b,12t.87.175,5.ej.17h,26.e.17g,5gu.dx.175,15m.13u.17g,1v.2z.17b,2l.596.17g,15d.x4.17c,30.5r.177,gh.d.176,x.0.17c,1a.0.176,tz.3e.17c,8k.m2.178,33j.2w.17c,15b.f4.17a,5.0.17d,1f.n.17a,ah.86.17i,2y.os.171,8.87.17f,b8.5y.172,2f.1x.17b,6f.2k.17c,4sf.3a.18y,2b.2p.18v,2.5.18p,1.0.18v,1.2h.18p,69e.7sb.18y,12v.2k.18u,jp.55.18v,5sr.7.18u,2.0.18v,1.d.18u,9.7.18v,3.n.18u,1.0.18v,3.1.18u,6.0.18v,3.3d.18u,153.2r.18v,ei.65u.18u,xp.6mx.18w,12v.6nl.18s,127.6pa.18t,10i.1k.1ab,f.e.18t,f.2q.1ac,gr.cx.18t,y.2k.1ag,5hh.0.1ab,1i.x.18t,138.6n2.18x,12q.6k5.18m,15n.24.19n,k5.1.19p,5xv.19.19n,5.0.19p,2.1e.19n,1.0.19p,1.h.19n,3.0.19p,2.0.19n,2.0.19p,2.y.19n,1.0.19p,1.1o.19n,4.0.19p,3.1s.19n,106.2p.1a3,4.3g.19s,lk.x.19r,1u.2k.1ae,a.2m.19o,jk.9.1a1,2.4.1a6,6.1z.1a1,1.0.1a6,1.1.1a1,1.0.1a6,4.9.1a2,c.0.1a6,a.1s.1a2,2.1.1a6,2.2q.1a5,2.2q.1a4,2.2k.1a0,e4.2q.18z,2.34.19u,2g.38.196,5.1.19u,24.go.196,2.2k.1aa,8.2l.1ad,jn.i9.1b8,39v.1a.19p,5.i.19s,lq.5wz.19p,1.0.19s,1.m.19p,1.0.19s,1.10.19p,1.2.19s,1.0.19p,1.4.19s,c.2.19p,1.0.19s,1.17.19p,2.9.19s,1.0.19p,1.0.19s,1.17.19p,1.0.19s,1.s.19p,1l.2.19n,jo.2f.19p,bf.5.19s,3.0.1a5,3.6ou.19s,10n.z.19r,1t.1j.19q,6.g.19r,3.c.19q,1.0.19r,5.0.19q,6en.89.19r,xe.6pa.19o,10i.oa.199,r.2a.194,5su.0.199,9.0.194,1.0.199,j.11.194,a.3.199,5.0.194,29.0.199,112.6ko.1ba,154.2d.19w,f.2q.195,6en.55.19w,10i.az.19t,jl.gg.1a7,595.32.19t,12l.38.1ah,2c.aw.191,8.2o.190,5.2j.1ah,8k.6.1af,5.3.1ah,26.0.1af,1.5py.1ah,12r.6k3.191,15n.y.19m,1v.1g.197,qc.5f.19i,4.q.19j,22.2k.19l,5ep.4l.19m,112.6ln.197,145.27.1a8,m.5b.18o,30.0.19k,b.0.19h,k.1.19k,1w.c.19f,2g.3f.19h,25.2k.18o,5vm.2t.1a8,12l.6mx.19e,12x.0.19g,j.6mk.19e,12n.6k5.19g,15n.6k5.1a9,18f.85.19z,7ew.83.18n,30.p.18l,is.2n.18n,4.2q.18k,41a.1o0.18n,10g.6pa.192,10i.6mx.19d,12v.6mx.19v,12v.2d.18q,f.2q.18r,3.6gw.18q,13b.6mx.18j,12v.e9x.193,15n.20.19a,s.2q.198,3.hc.19c,d8.83.19a,9.5c.19b,56n.3.19a,1y.0.19c,g.2d.19a,10i.0.18n,5l.o.18j,g.n.19d,s.0.18j,1.0.19d,2.0.18j,e2.dt.18n,3.36.18i,6.0.1d6,20.5.18i,5ej.13.18n,14l.nz.1am,6l.2j.1ai,p9.530.1am,10f.2h.1b0,33.5.1ak,6eg.55.1b0,10i.f.1aw,g.4.1ax,g.h.1aw,x.3.1ax,3.g.1aw,1x.5.1ax,4.2k.1aw,8.2.1am,6bq.0.1ax,1.2r.1aw,12v.6i.1av,1u.2m.1ap,697.55.1av,10i.6nl.1az,127.6kf.1aq,15d.6k5.1ao,15n.zw.1an,30.1a.1ar,1j.5h8.1an,12v.42.1al,73.2j.1bg,66h.0.1al,15n.0.1am,2s.0.1aj,1.d.1ai,7.3.1aj,25.4.1am,2o.f.1aq,2d.2.1au,2p.2p.1at,8g.11.1am,4i.3d.1au,27.2m.1b1,7.2j.1ap,30.2q.1ay,b6.2.1as,2r.5e.1av,jm.5c.1an,nk.1i.1az,1k.z.1al,mn.2p.1an,1h.d.1al,2hx.2f.1am,138.8qb.1bl,lt.0.1bi,1.a.1bh,a.22.1bi,1.2.1bh,3.ub.1bl,9.83.1bj,b49.m1.1bl,xi.1ro.1b2,9.2j.1b7,2h.1.1b2,h7.66.1b7,3zu.2s.1b2,12v.84.1bk,9.b6.1bm,b2.5u5.1bk,112.6pa.1bb,10i.6pa.1b9,10i.1x.1b3,2.0.1bl,u.2j.1b3,30.2k.1b4,9.n6.1b3,re.oi.1bj,4o.0.1b3,14.0.1bj,ly.dz.1b7,2o.c.1b5,2r.amq.1b3,160.b1.1bk,gr.83.1bm,9.2j.1bb,9.up.1b6,f5.8f.1b3,42.2k.1bd,8.2q.1bf,2.3p.1be,a8.d9.1bg,n.rx.1bc,87.av.1b3,2ph.16.1c4,1.1.1c8,1.0.1c4,1.p.1c8,1.0.1c4,1.1.1c8,1.2.1c4,1.0.1c8,2.0.1c4,1.0.1c8,1.4.1c5,1.0.1c8,jt.n.1c4,2.0.1c6,1.6.1c4,1.0.1c6,7.f.1c4,5.0.1c5,1.5wa.1c4,1.0.1c8,1.1.1c4,1.0.1c8,1.4.1c4,1.2.1c8,1.0.1c4,1.0.1c5,1.3.1c4,1.0.1c8,1.2.1c4,1.0.1c8,1.b.1c4,1.0.1c5,1.6.1c4,3.0.1c6,1.e.1c4,1.0.1c8,1.0.1c4,1.0.1c5,2.e.1c4,1.0.1c8,1.g.1c4,1.0.1c8,1.k.1c4,1.0.1c8,p.2h.1c4,1h.3.1c8,1.xg.1c4,2t.2p.1c5,2v.b1.1c2,2u.2q.1ca,3.2j.1cb,30.2q.1bx,3.dh.1co,bj.2j.1c7,8.2p.1bs,2v.2k.1cy,gw.9.1bo,m.0.1bq,1p.4.1bo,4.b.1bq,u.4.1br,1e.3i.1bq,u.di.1bp,4k.3s.1c6,1s.2j.1c1,9.2j.1bt,30.2o.1br,4.11.1bt,ea.e.1c6,6.25.1c8,1h.2m.1c9,6.2p.1c5,dz.2m.1bn,2y.s5.1by,j3.6.1c5,3.10.1c7,i.7.1c5,1.0.1c4,1.b.1c5,bl.r.1c7,1.9.1c5,1tn.7.1c7,1.0.1c4,1.b.1c7,1.2.1c4,1.0.1c7,1.0.1c4,7.0.1c7,8.1.1c4,1.4.1c7,1.3.1c4,1.0.1c7,1.6.1c4,1.1.1c7,1.7.1c6,1.6.1c4,5t2.0.1c7,2.0.1c4,1.1e.1c7,f.14.1c4,1.0.1c6,1.8.1c4,2.0.1c6,b.0.1c4,2.0.1c6,4.0.1c7,c.0.1c4,1.0.1c7,3.x.1c4,d.0.1c6,1.8.1c7,1.5.1c4,4.1.1c7,n.1e.1c4,xi.1vc.1by,24.33.1bz,5a.4jh.1by,10i.6pa.1cn,10i.21.1c9,r.2l.1cb,6es.24.1c9,13j.2d.1bv,g.5e.1bn,8.v.1by,cz.631.1bv,10i.6mh.1c3,13b.2f.1bu,4.1.1ch,1.8.1cl,2r.3.1cf,2p.2l.1cm,7.1f.1ce,1d.2q.1cg,2.p.1cj,23.2n.1ci,6.o.1bu,5x8.0.1cl,1.0.1ch,1.2q.1bu,15n.2q.1cd,3.2m.1c9,5.m.1cc,26.2m.1c0,6.5g.1c1,b8.2l.1cq,7.0.1cp,1.7.1co,3.2a.1cp,2.3.1co,2u.2x.1cv,2n.6a.1cz,aj.0.1cv,g.2n.1ct,2c.3.1cu,a.0.1ct,27.1.1cu,7.2q.1cw,2.2o.1ct,4.5.1cx,2o.6.1ct,a4.4.1c0,q.7k.1c1,3j.33.1bn,dm.8q.1bv,2d.8.1bw,3.34.1bv,26.e.1bw,8s.2m.1bv,24.7n.1cs,o.2k.1cr,bd.e.1bv,2o.2p.1cs,2k.5.1ck,2rw.6pb.1d4,10g.0.19y,1.5r.1d0,i.0.19x,1x.dw.1d0,6.x.19y,1u.2l.19x,5sk.24.1d0,8.0.19y,o.27.1d0,10g.o9.1d5,6c.2y.1dg,36.2d.1d3,2n.0.1d7,32.16.1d3,6fv.15.1d8,c.gh.1d3,627.0.1d8,15n.6pc.1d2,10g.6pa.1de,10i.6oq.1d1,112.6pa.1d6,10i.6ln.1dd,16y.n.1d0,r.d.1d5,1l.4.1d0,6.7x.1d5,2c.73.1dg,1a.14.1d8,50.h.1d5,4j.f.1d8,54.2q.1dh,e9.2k.1d4,5h.2t.1d9,2s.2.1d1,26.2.1d9,9.jq.1d1,jz.4r.1d6,9.66.1db,26.3f.1da,8.0.1db,1w.34.1da,59.bz.1dc,j.1.1d2,14.3.1dc,e2.2j.1dd,9.xp.1df,2f.ao.1d4,1mr.8f.1dr,12.0.1e6,3.h0.1dr,40.3g.1e0,24.2q.1e1,jj.5c.1dr,a.0.1e7,i.4xw.1dr,zf.y9.1e6,1w.35.1dn,5gv.1u.1e6,13t.6t.1dt,1k.2u.1e3,b2.2c.1dt,5z.2k.1e4,8.2n.1e2,38.5v.1e4,5b5.55.1dt,10g.5x.1dv,2g.5.1dx,2o.0.1dw,je.34.1dx,2g.2u.1dy,5i.4.1dw,5bl.2f.1dv,138.6.1dp,2m.5.1dm,6k0.1t.1dp,112.6nw.1e7,11w.6n7.1ds,12l.6pa.1du,10i.6ln.1dj,16y.dq.1dt,5.2q.1dz,5n.2.1dx,5i.2j.1dv,8.1.1do,2r.2.1dk,2q.2q.1dl,2v.5e.1dr,6.2j.1e7,8.2p.1dq,4a.46.1dr,2s.mo.1du,2m.67.1dj,h5.6p.1di,8.2k.1e5,9.2t.1e7,45y.2e.1fb,mn.2.1fc,5v2.1bd.1fb,2q.as.1eu,9.5v.1ed,59.dn.1fb,e4.2k.1ee,31.2n.1fe,jk.98.1f8,4o.2l.1ez,7.2l.1f0,bb.5t.1f1,j8.5k.1fd,nc.47.1ei,mg.92.1em,4u.3n.1ek,ak.62.1eg,lf.2k.1eh,8.2o.1eo,4.9.1ef,15g.633.1fb,10g.xa.1fe,2.8n.1f4,2h.0.1f3,1.4.1fe,6.4.1f3,25.0.1fe,1.0.1f3,gv.5c.1f5,8.2w.1f2,4jt.32.1fe,12l.1w.1eq,w.7.1ep,1.0.1eq,2c.3x.1ep,i.1.1eq,1n.1.1ep,2h.ms.1eq,4z.ul.1en,dv.36.1ej,2e.99.1el,3r8.57.1eq,10g.18b.1f6,3i.g1.1f7,3z.ac.1e9,4e0.55.1f6,10i.2c.1e8,s9.gj.1f6,5bt.2d.1e8,10i.v.1ec,2s.7a.1ed,k8.5p0.1ec,15n.2r.1ey,2.3c.1ec,6e0.0.1ey,190.al.1ea,hh.0.1f9,28.82.1eb,2r.3x.1f9,1o.3h.1f6,4v.2j.1e8,9.8z.1ev,7.0.1fb,1p.4.1ev,2x.2j.1fb,8l.2u.1ev,3.0.1fb,f.2i.1ev,2i.5u.1ec,dm.2j.1ew,9.8f.1fa,3j.2.1ee,d0.2m.1fa,6.dt.1er,b7.5c.1es,8.8f.1fa,ds.34.1et,2g.9.1ex,2k.83.1et,bd.5u.1ew,1.0.1et,1.0.1ex,30.3.1ew,2f.1.1fe,2g.2k.1ew,10c.6kz.1gj,2.0.1gh,1.1a7.1gj,3.2n.1gi,5.2m.1gh,6.5c.1g6,9.i.1fo,dd.2o.1g9,5.2j.1fo,8.2l.1g2,7.5f.1fo,e1.y.1gf,1u.r.1fz,21.2n.1fh,5.2o.1fg,5.55.1gf,f.w.1fz,a7.2l.1g3,3a.55.1ga,4.2n.1gc,6.2j.1gb,8.2k.1gd,8.2n.1g8,5.2k.1g7,4ol.6kv.1gj,160.3c.1fk,g5.60q.1gj,12t.z.1ge,1t.2n.1fi,5.2n.1fj,5.2q.1fl,2.2p.1fv,gs.2j.1ff,8.2m.1fy,6.2k.1fu,kt.1j.1ge,4.6c.1ff,4op.55.1ge,10i.q.1fp,4u.2k.1fw,30.2m.1fq,6.2o.1fr,4.2n.1g5,5.2o.1g4,9l.f.1fp,18.2k.1fx,8.2k.1ft,8.2w.1fs,3j.5fh.1fp,110.gg.1g0,8.2k.1g1,60x.2s.1g0,12v.cl.1gg,i0.i2.1fn,1d.2k.1fm,53l.2.1gg,gl6.4d.nv,16.5d.np,bc.1m.nv,6p.84.no,kt.9a.nv,p.1l.nl,f4.gf.nv,be.4v.nh,39c.57.nv,16.0.np,za.6mx.nm,12v.6pa.nq,10j.6n6.np,12l.6pc.nu,10g.ox.nw,5o.2m.nn,6.5rd.nw,112.2g.nx,d.av.nk,gx.5up.nx,10i.9x.nt,4.11.nr,697.2o.nt,12v.6lz.nv,3.0.nh,5.35.nv,139.5b.nn,9.20.nv,s.5h.np,2.8a.nh,5m.30.nj,1z.0.nu,l.84.ni,e4.z.nr,1t.5c.ns,5vc.5c.nd,8.0.n2,1.u.nd,u.w.n2,2.um.nd,jk.b6.n5,gm.4e8.nd,xf.0.nc,669.4x.nd,8z.0.nc,4.3.nd,2.0.nc,1.0.nd,1.0.nc,3.c.nd,2.0.nc,1.b.nd,3.0.nc,2.g.nd,2.0.nc,1.7.nd,1.0.nc,1.0.nd,1.0.nc,1.0.nd,1.0.nc,2.1.nd,1.0.nc,1.6.nd,1.0.nc,c.5h.nd,3.1c.nc,vz.ip.n0,6.0.nh,3e.631.n0,10i.rq.n1,2u.2q.n9,2.0.na,1.1a.n9,4.r.na,e.2.n9,1.1.na,1.0.n9,5k4.57.n1,10g.6rt.n5,xz.25.n6,n.da.n8,n.68n.n6,10g.6pa.mz,10i.85.ne,8.ay.nf,e1.7g.n4,hl.7d.nb,4t7.0.ne,12v.74.nb,19.2m.nf,696.30.nb,15g.2p.n9,3.2n.n5,4.5f.n3,gt.5d.my,7.5e.n7,2z.83.ng,5t.5b.mz,1x.v.nb,5vd.5h.mp,2.0.mn,1.23.mm,5.8.mn,3.6.mm,2.4u.ml,93.ex.mp,n.g.mm,f.0.mp,9.h.mm,x.mf.mp,q7.24.mm,414.7uz.mp,10g.5i.mr,3.2p.mo,3.g.mu,1i.0.mo,l.6.mu,b7.60y.mr,12l.1l.mv,1.0.mq,3.3q.mv,6.2m.mq,6.6jr.mv,xp.1l.mq,x.8.mv,6he.46.mq,z.0.mv,2.0.mq,10g.6pa.ms,10i.ol.mt,6.0.ml,5ve.0.mt,1.0.mp,5.4z.mt,10i.6p2.mw,10q.2e.mx,f.5.mj,1j.8.mk,2.6ii.mx,12j.0.mp,2t.1j.mv,f.0.n7,l.0.mv,13.57.mq,2b.2j.mp,8.2l.mj,7.2q.mk,8f.4u.mv,p.5c.mu,9.dt.mo,4j.8s.mp,o.2m.mo,6.4o1.mp,11i.6pa.mg,10i.6pa.mc,10j.xr.lk,3h.5n.lr,5d9.7sz.lk,12g.2q.lv,3.2j.lk,9.6jp.lv,10i.63.ma,29.2p.lo,4.6e7.ma,10g.6mx.mi,12v.5i.lw,3.4.mg,6.6lm.lw,yb.6my.lr,15x.yj.mc,6v.3x.lk,9z.3q.lv,1u.z4.lk,2o.f5.ma,2m.2q.li,2v.rl.mg,gu.5c.lu,1x.sn.lt,9.2n.mi,5.2l.mg,en.5g.ll,4.0.pe,28.61.lr,2v.7.lw,3.0.mg,z9.0.m0,1.1y.m2,1.g.lz,d.0.m2,1.0.m0,1.2.m3,1.0.m2,1.8.m3,1.0.m2,1.r.m3,1.0.lz,1.a.m3,1.0.lz,4.0.m2,1.4n.m3,d4.1r.m2,1.1.lz,1.q.m2,8.c.lz,1.0.m2,1.27.lz,2z.q.m5,4.2.lz,1.1.m3,1.5.lz,1.0.m3,1.8.lz,s.h.m5,1.0.lz,3.36.m1,7.m.m6,1.0.m1,1.4.m6,1g.2p.m1,dz.83.m5,mh.7s.m0,3y8.3l.lz,3.7.m2,1.r.lz,9.3.m2,1.0.lz,k.8.m2,1.1.lz,4.1.m2,1.1.lz,2.0.m2,1.0.m3,1.0.lz,1.0.m2,1.0.lz,1.0.m2,2.0.lz,3.0.m2,2.1.lz,2.0.m2,1.6.lz,2.1.m2,1.79c.lz,1.0.m5,1.eq.lz,10i.6k6.ln,15x.6of.m6,112.34.mf,9.20.mg,2.0.mf,6.l.mg,6h9.1v.mf,10i.6pc.lj,10g.6nv.m4,11x.2k.m7,8.2p.lq,4.6k4.m7,103.1m.m8,3.0.lx,3w.6jp.m8,13b.12.mb,2.o.mg,6.3h.mb,4.2l.me,8.0.m5,1.5f.m6,b8.1a.lm,1i.1j.lj,18.2q.mb,2.2p.lp,2v.p.ls,23.7o.lm,p.av.mh,9.6b.m7,20.6b.md,7m.2n.m8,4.2k.ly,31.gg.m8,8k.9b.m9,450.8a.bc,2v.bc.a2,2.0.bc,2a.2r.a2,31.84.bc,7.2t.a4,2r.84.b6,5t.52z.bc,10g.2m.b3,6.2k.bh,31.jc.b3,5ek.0.bk,1.0.b3,9.dm.bk,7.0.b3,3.0.bk,5.2n.b3,23.0.bk,10i.ba.bm,2m.5c.aq,j.636.bm,12v.19d.bl,1am.5y.b2,24.ul.b0,b2.67.av,i.48.at,c.0.aw,g.i.at,3e.er.au,8.2k.b9,8.2k.ba,10c.2o.b1,4.2l.bb,30.1y.bl,t.5c.b8,8.8.b7,2k.8.aw,2l.ah.bl,v6.2g.a1,3.0.ap,k.6ju.a1,12v.6p2.a6,10q.5e.ak,5q.2t.bd,8c.60o.ak,12v.9n.a8,49.0.aa,1.e.a8,6.b.aa,1x.63g.a8,15n.g.ao,2c.37.an,2y.5.ao,22.5r.a9,7bp.2p.bi,3.2o.bj,5.2j.b3,8.2k.ar,gw.5c.as,8.2k.ap,9.34.a1,2f.2k.a5,8.2l.a3,da.bt.be,5.0.bd,1e.ex.be,c.2o.bf,5.2j.a6,8.0.az,1.12.ak,2.1g.az,e4.5z.ak,2c.9d.bg,ae.10.a6,1i.40.a7,i8.e.a6,6.4c.am,3.c.a6,3.8c.am,5.2l.ax,gv.3i.ay,23.3a.al,1wx.11ke.a0,10i.6pa.ab,10i.6ke.b4,gov.5h.a0,1q.8.ag,2v.2n.ah,g.0.ae,21.1.ah,b8.2k.ae,8.2.af,2q.2k.ad,8.2n.ac,5.2k.ai,8.4.aj,2u.1f.ai,9k.a3.ab,11.15.b4,1x.51.b5,8v.2l.a0,58s.6ol.7f,7.0.7b,3.3j.7f,106.10.7q,1s.f.7r,2e.5q.7v,ay.1u.7f,3q.6.7b,2l.2q.7l,5m.2o.86,e0.b5.7g,gn.3j.7d,18.0.89,9.h.7d,1.0.89,2.2k.7s,9.2o.89,3.2k.8b,8.0.89,1.b.8a,8.1w.89,4.5.8a,1.0.89,b6.1f.7k,1d.63.7j,2ri.6.7d,dr.23.7f,8.0.7d,13b.11.7b,4.7.7l,4j.6f4.7b,b.0.7l,2.18.7b,7.0.7l,6.5h.7b,xe.6ni.7c,12a.6pc.7e,10g.5f.7m,gu.n.7p,7.17.7n,r.0.7c,5v4.l.7m,9.o.7n,m.0.7p,o.6.7m,1c.0.7n,11d.90.85,25.1.83,8a.2k.7u,9.114.85,1r.2l.82,1c.4tg.85,13b.1x.88,v.56.87,f.gq.83,5i.3d.85,27.2m.7o,gu.gg.80,4mx.6.88,12o.ax.81,8.25.7u,n.67q.81,178.55.84,5o.4n.7h,y.0.7i,u.3.84,1u.2k.7i,9.7.7x,3.2f.7i,2v.3.84,2o.2n.7w,5.2m.7y,2y.7.7x,4.0.7y,29.0.7x,8.5f.7z,8s.51.7a,8.2l.79,7.0.7t,1.b.7l,8.24.7t,hd.8p.7f,ij.2j.7o,9.8.88,2k.3a.7o,2c.2h.80,9.5b.83,a.or.80,bb.ax.7o,5s.0.80,a.6e.7o,2cz.26.97,66.2k.9i,8.2l.9h,8.1o.95,3v.2k.9s,9.2q.97,5l.4w.9p,p.7l.9q,gb.5qb.97,bg.1u.95,kf.0.9p,5xw.34.95,12j.3b.9o,3y.3o.9n,26.35.93,h.2.9m,4o.3d.9u,6d.5s1.9o,12m.6o2.9x,11q.6n7.94,12l.6oq.9g,112.34.98,2g.2t.99,6bs.2t.98,12u.xi.9z,2m.2k.9k,5hh.4a.9z,11d.6nt.9w,14r.79.9m,1o.j8.9v,2g.8x.9t,i1.8.9n,l.2l.93,mf.5c.91,9.0.97,5j.x.9r,4n.2p.9j,8f.15.92,1n.9x.96,17.5.9d,ds.2i.98,9.2k.9f,8.e.9c,2e.f.9e,2y.2b.9c,ds.37.9b,2o.2k.9a,5i.8.9l,17.0.9z,1d.14.9w,1o.0.9a,a.1f.9w,77.fz.9z,4.1w.9l,3.6.9w,4.1.9l,9p.4h.9w,8.h.9y,2w.2.9w,8.2s.9y";
const CITY_RAW = "0:三笠市:ミカサシ|0:上川郡上川町:カミカワグンカミカワチョウ|0:上川郡下川町:カミカワグンシモカワチョウ|0:上川郡剣淵町:カミカワグンケンブチチョウ|0:上川郡和寒町:カミカワグンワッサムチョウ|0:上川郡当麻町:カミカワグントウマチョウ|0:上川郡愛別町:カミカワグンアイベツチョウ|0:上川郡新得町:カミカワグンシントクチョウ|0:上川郡東川町:カミカワグンヒガシカワチョウ|0:上川郡東神楽町:カミカワグンヒガシカグラチョウ|0:上川郡比布町:カミカワグンピップチョウ|0:上川郡清水町:カミカワグンシミズチョウ|0:上川郡美瑛町:カミカワグンビエイチョウ|0:上川郡鷹栖町:カミカワグンタカスチョウ|0:上磯郡木古内町:カミイソグンキコナイチョウ|0:上磯郡知内町:カミイソグンシリウチチョウ|0:中川郡中川町:ナカガワグンナカガワチョウ|0:中川郡幕別町:ナカガワグンマクベツチョウ|0:中川郡本別町:ナカガワグンホンベツチョウ|0:中川郡池田町:ナカガワグンイケダチョウ|0:中川郡美深町:ナカガワグンビフカチョウ|0:中川郡豊頃町:ナカガワグントヨコロチョウ|0:中川郡音威子府村:ナカガワグンオトイネップムラ|0:久遠郡せたな町:クドウグンセタナチョウ|0:亀田郡七飯町:カメダグンナナエチョウ|0:二海郡八雲町:フタミグンヤクモチョウ|0:伊達市:ダテシ|0:余市郡仁木町:ヨイチグンニキチョウ|0:余市郡余市町:ヨイチグンヨイチチョウ|0:余市郡赤井川村:ヨイチグンアカイガワムラ|0:函館市:ハコダテシ|0:利尻郡利尻富士町:リシリグンリシリフジチョウ|0:利尻郡利尻町:リシリグンリシリチョウ|0:勇払郡むかわ町:ユウフツグンムカワチョウ|0:勇払郡占冠村:ユウフツグンシムカップムラ|0:勇払郡厚真町:ユウフツグンアツマチョウ|0:勇払郡安平町:ユウフツグンアビラチョウ|0:北広島市:キタヒロシマシ|0:北斗市:ホクトシ|0:北見市:キタミシ|0:十勝郡浦幌町:トカチグンウラホロチョウ|0:千歳市:チトセシ|0:厚岸郡厚岸町:アッケシグンアッケシチョウ|0:厚岸郡浜中町:アッケシグンハマナカチョウ|0:古宇郡泊村:フルウグントマリムラ|0:古宇郡神恵内村:フルウグンカモエナイムラ|0:古平郡古平町:フルビラグンフルビラチョウ|0:名寄市:ナヨロシ|0:増毛郡増毛町:マシケグンマシケチョウ|0:士別市:シベツシ|0:夕張市:ユウバリシ|0:夕張郡栗山町:ユウバリグンクリヤマチョウ|0:夕張郡由仁町:ユウバリグンユニチョウ|0:夕張郡長沼町:ユウバリグンナガヌマチョウ|0:天塩郡天塩町:テシオグンテシオチョウ|0:天塩郡幌延町:テシオグンホロノベチョウ|0:天塩郡豊富町:テシオグントヨトミチョウ|0:天塩郡遠別町:テシオグンエンベツチョウ|0:奥尻郡奥尻町:オクシリグンオクシリチョウ|0:宗谷郡猿払村:ソウヤグンサルフツムラ|0:室蘭市:ムロランシ|0:富良野市:フラノシ|0:寿都郡寿都町:スッツグンスッツチョウ|0:寿都郡黒松内町:スッツグンクロマツナイチョウ|0:小樽市:オタルシ|0:山越郡長万部町:ヤマコシグンオシャマンベチョウ|0:岩内郡共和町:イワナイグンキョウワチョウ|0:岩内郡岩内町:イワナイグンイワナイチョウ|0:岩見沢市:イワミザワシ|0:島牧郡島牧村:シママキグンシママキムラ|0:川上郡弟子屈町:カワカミグンテシカガチョウ|0:川上郡標茶町:カワカミグンシベチャチョウ|0:帯広市:オビヒロシ|0:常呂郡佐呂間町:トコログンサロマチョウ|0:常呂郡置戸町:トコログンオケトチョウ|0:常呂郡訓子府町:トコログンクンネップチョウ|0:幌泉郡えりも町:ホロイズミグンエリモチョウ|0:広尾郡大樹町:ヒロオグンタイキチョウ|0:広尾郡広尾町:ヒロオグンヒロオチョウ|0:恵庭市:エニワシ|0:斜里郡小清水町:シャリグンコシミズチョウ|0:斜里郡斜里町:シャリグンシャリチョウ|0:斜里郡清里町:シャリグンキヨサトチョウ|0:新冠郡新冠町:ニイカップグンニイカップチョウ|0:日高郡新ひだか町:ヒダカグンシンヒダカチョウ|0:旭川市:アサヒカワシ|0:有珠郡壮瞥町:ウスグンソウベツチョウ|0:札幌市中央区:サッポロシチュウオウク|0:札幌市北区:サッポロシキタク|0:札幌市南区:サッポロシミナミク|0:札幌市厚別区:サッポロシアツベツク|0:札幌市手稲区:サッポロシテイネク|0:札幌市東区:サッポロシヒガシク|0:札幌市清田区:サッポロシキヨタク|0:札幌市白石区:サッポロシシロイシク|0:札幌市西区:サッポロシニシク|0:札幌市豊平区:サッポロシトヨヒラク|0:松前郡松前町:マツマエグンマツマエチョウ|0:松前郡福島町:マツマエグンフクシマチョウ|0:枝幸郡中頓別町:エサシグンナカトンベツチョウ|0:枝幸郡枝幸町:エサシグンエサシチョウ|0:枝幸郡浜頓別町:エサシグンハマトンベツチョウ|0:根室市:ネムロシ|0:様似郡様似町:サマニグンサマニチョウ|0:標津郡中標津町:シベツグンナカシベツチョウ|0:標津郡標津町:シベツグンシベツチョウ|0:樺戸郡新十津川町:カバトグンシントツカワチョウ|0:樺戸郡月形町:カバトグンツキガタチョウ|0:樺戸郡浦臼町:カバトグンウラウスチョウ|0:檜山郡上ノ国町:ヒヤマグンカミノクニチョウ|0:檜山郡厚沢部町:ヒヤマグンアッサブチョウ|0:檜山郡江差町:ヒヤマグンエサシチョウ|0:歌志内市:ウタシナイシ|0:江別市:エベツシ|0:沙流郡平取町:サルグンビラトリチョウ|0:沙流郡日高町:サルグンヒダカチョウ|0:河東郡上士幌町:カトウグンカミシホロチョウ|0:河東郡士幌町:カトウグンシホロチョウ|0:河東郡音更町:カトウグンオトフケチョウ|0:河東郡鹿追町:カトウグンシカオイチョウ|0:河西郡中札内村:カサイグンナカサツナイムラ|0:河西郡更別村:カサイグンサラベツムラ|0:河西郡芽室町:カサイグンメムロチョウ|0:浦河郡浦河町:ウラカワグンウラカワチョウ|0:深川市:フカガワシ|0:滝川市:タキカワシ|0:瀬棚郡今金町:セタナグンイマカネチョウ|0:爾志郡乙部町:ニシグンオトベチョウ|0:留萌市:ルモイシ|0:留萌郡小平町:ルモイグンオビラチョウ|0:登別市:ノボリベツシ|0:白糠郡白糠町:シラヌカグンシラヌカチョウ|0:白老郡白老町:シラオイグンシラオイチョウ|0:目梨郡羅臼町:メナシグンラウスチョウ|0:石狩市:イシカリシ|0:石狩郡当別町:イシカリグントウベツチョウ|0:石狩郡新篠津村:イシカリグンシンシノツムラ|0:砂川市:スナガワシ|0:磯谷郡蘭越町:イソヤグンランコシチョウ|0:礼文郡礼文町:レブングンレブンチョウ|0:稚内市:ワッカナイシ|0:積丹郡積丹町:シャコタングンシャコタンチョウ|0:空知郡上富良野町:ソラチグンカミフラノチョウ|0:空知郡上砂川町:ソラチグンカミスナガワチョウ|0:空知郡中富良野町:ソラチグンナカフラノチョウ|0:空知郡南富良野町:ソラチグンミナミフラノチョウ|0:空知郡南幌町:ソラチグンナンポロチョウ|0:空知郡奈井江町:ソラチグンナイエチョウ|0:紋別市:モンベツシ|0:紋別郡湧別町:モンベツグンユウベツチョウ|0:紋別郡滝上町:モンベツグンタキノウエチョウ|0:紋別郡興部町:モンベツグンオコッペチョウ|0:紋別郡西興部村:モンベツグンニシオコッペムラ|0:紋別郡遠軽町:モンベツグンエンガルチョウ|0:紋別郡雄武町:モンベツグンオウムチョウ|0:網走市:アバシリシ|0:網走郡大空町:アバシリグンオオゾラチョウ|0:網走郡津別町:アバシリグンツベツチョウ|0:網走郡美幌町:アバシリグンビホロチョウ|0:美唄市:ビバイシ|0:芦別市:アシベツシ|0:苫前郡初山別村:トママエグンショサンベツムラ|0:苫前郡羽幌町:トママエグンハボロチョウ|0:苫前郡苫前町:トママエグントママエチョウ|0:苫小牧市:トマコマイシ|0:茅部郡森町:カヤベグンモリマチ|0:茅部郡鹿部町:カヤベグンシカベチョウ|0:虻田郡ニセコ町:アブタグンニセコチョウ|0:虻田郡京極町:アブタグンキョウゴクチョウ|0:虻田郡倶知安町:アブタグンクッチャンチョウ|0:虻田郡喜茂別町:アブタグンキモベツチョウ|0:虻田郡洞爺湖町:アブタグントウヤコチョウ|0:虻田郡留寿都村:アブタグンルスツムラ|0:虻田郡真狩村:アブタグンマッカリムラ|0:虻田郡豊浦町:アブタグントヨウラチョウ|0:赤平市:アカビラシ|0:足寄郡足寄町:アショログンアショロチョウ|0:足寄郡陸別町:アショログンリクベツチョウ|0:野付郡別海町:ノツケグンベツカイチョウ|0:釧路市:クシロシ|0:釧路郡釧路町:クシログンクシロチョウ|0:阿寒郡鶴居村:アカングンツルイムラ|0:雨竜郡北竜町:ウリュウグンホクリュウチョウ|0:雨竜郡妹背牛町:ウリュウグンモセウシチョウ|0:雨竜郡幌加内町:ウリュウグンホロカナイチョウ|0:雨竜郡沼田町:ウリュウグンヌマタチョウ|0:雨竜郡秩父別町:ウリュウグンチップベツチョウ|0:雨竜郡雨竜町:ウリュウグンウリュウチョウ|1:つがる市:ツガルシ|1:むつ市:ムツシ|1:三戸郡三戸町:サンノヘグンサンノヘマチ|1:三戸郡五戸町:サンノヘグンゴノヘマチ|1:三戸郡南部町:サンノヘグンナンブチョウ|1:三戸郡新郷村:サンノヘグンシンゴウムラ|1:三戸郡田子町:サンノヘグンタッコマチ|1:三戸郡階上町:サンノヘグンハシカミチョウ|1:三沢市:ミサワシ|1:上北郡おいらせ町:カミキタグンオイラセチョウ|1:上北郡七戸町:カミキタグンシチノヘマチ|1:上北郡六ヶ所村:カミキタグンロッカショムラ|1:上北郡六戸町:カミキタグンロクノヘマチ|1:上北郡東北町:カミキタグントウホクマチ|1:上北郡横浜町:カミキタグンヨコハママチ|1:上北郡野辺地町:カミキタグンノヘジマチ|1:下北郡佐井村:シモキタグンサイムラ|1:下北郡大間町:シモキタグンオオママチ|1:下北郡東通村:シモキタグンヒガシドオリムラ|1:下北郡風間浦村:シモキタグンカザマウラムラ|1:中津軽郡西目屋村:ナカツガルグンニシメヤムラ|1:五所川原市:ゴショガワラシ|1:八戸市:ハチノヘシ|1:北津軽郡中泊町:キタツガルグンナカドマリマチ|1:北津軽郡板柳町:キタツガルグンイタヤナギマチ|1:北津軽郡鶴田町:キタツガルグンツルタマチ|1:十和田市:トワダシ|1:南津軽郡大鰐町:ミナミツガルグンオオワニマチ|1:南津軽郡田舎館村:ミナミツガルグンイナカダテムラ|1:南津軽郡藤崎町:ミナミツガルグンフジサキマチ|1:平川市:ヒラカワシ|1:弘前市:ヒロサキシ|1:東津軽郡今別町:ヒガシツガルグンイマベツマチ|1:東津軽郡外ヶ浜町:ヒガシツガルグンソトガハママチ|1:東津軽郡平内町:ヒガシツガルグンヒラナイマチ|1:東津軽郡蓬田村:ヒガシツガルグンヨモギタムラ|1:西津軽郡深浦町:ニシツガルグンフカウラマチ|1:西津軽郡鰺ヶ沢町:ニシツガルグンアジガサワマチ|1:青森市:アオモリシ|1:黒石市:クロイシシ|2:一関市:イチノセキシ|2:上閉伊郡大槌町:カミヘイグンオオツチチョウ|2:下閉伊郡山田町:シモヘイグンヤマダマチ|2:下閉伊郡岩泉町:シモヘイグンイワイズミチョウ|2:下閉伊郡普代村:シモヘイグンフダイムラ|2:下閉伊郡田野畑村:シモヘイグンタノハタムラ|2:久慈市:クジシ|2:九戸郡九戸村:クノヘグンクノヘムラ|2:九戸郡洋野町:クノヘグンヒロノチョウ|2:九戸郡軽米町:クノヘグンカルマイマチ|2:九戸郡野田村:クノヘグンノダムラ|2:二戸市:ニノヘシ|2:二戸郡一戸町:ニノヘグンイチノヘマチ|2:八幡平市:ハチマンタイシ|2:北上市:キタカミシ|2:和賀郡西和賀町:ワガグンニシワガマチ|2:大船渡市:オオフナトシ|2:奥州市:オウシュウシ|2:宮古市:ミヤコシ|2:岩手郡岩手町:イワテグンイワテマチ|2:岩手郡葛巻町:イワテグンクズマキマチ|2:岩手郡雫石町:イワテグンシズクイシチョウ|2:気仙郡住田町:ケセングンスミタチョウ|2:滝沢市:タキザワシ|2:盛岡市:モリオカシ|2:紫波郡矢巾町:シワグンヤハバチョウ|2:紫波郡紫波町:シワグンシワチョウ|2:胆沢郡金ケ崎町:イサワグンカネガサキチョウ|2:花巻市:ハナマキシ|2:西磐井郡平泉町:ニシイワイグンヒライズミチョウ|2:遠野市:トオノシ|2:釜石市:カマイシシ|2:陸前高田市:リクゼンタカタシ|3:亘理郡亘理町:ワタリグンワタリチョウ|3:亘理郡山元町:ワタリグンヤマモトチョウ|3:仙台市太白区:センダイシタイハクク|3:仙台市宮城野区:センダイシミヤギノク|3:仙台市泉区:センダイシイズミク|3:仙台市若林区:センダイシワカバヤシク|3:仙台市青葉区:センダイシアオバク|3:伊具郡丸森町:イググンマルモリマチ|3:刈田郡七ヶ宿町:カッタグンシチカシュクマチ|3:刈田郡蔵王町:カッタグンザオウマチ|3:加美郡加美町:カミグンカミマチ|3:加美郡色麻町:カミグンシカマチョウ|3:名取市:ナトリシ|3:塩竈市:シオガマシ|3:多賀城市:タガジョウシ|3:大崎市:オオサキシ|3:宮城郡七ヶ浜町:ミヤギグンシチガハママチ|3:宮城郡利府町:ミヤギグンリフチョウ|3:宮城郡松島町:ミヤギグンマツシママチ|3:富谷市:トミヤシ|3:岩沼市:イワヌマシ|3:本吉郡南三陸町:モトヨシグンミナミサンリクチョウ|3:東松島市:ヒガシマツシマシ|3:柴田郡大河原町:シバタグンオオガワラマチ|3:柴田郡川崎町:シバタグンカワサキマチ|3:柴田郡村田町:シバタグンムラタマチ|3:柴田郡柴田町:シバタグンシバタマチ|3:栗原市:クリハラシ|3:気仙沼市:ケセンヌマシ|3:牡鹿郡女川町:オシカグンオナガワチョウ|3:登米市:トメシ|3:白石市:シロイシシ|3:石巻市:イシノマキシ|3:角田市:カクダシ|3:遠田郡涌谷町:トオダグンワクヤチョウ|3:遠田郡美里町:トオダグンミサトマチ|3:黒川郡大和町:クロカワグンタイワチョウ|3:黒川郡大衡村:クロカワグンオオヒラムラ|3:黒川郡大郷町:クロカワグンオオサトチョウ|4:にかほ市:ニカホシ|4:仙北市:センボクシ|4:仙北郡美郷町:センボクグンミサトチョウ|4:北秋田市:キタアキタシ|4:北秋田郡上小阿仁村:キタアキタグンカミコアニムラ|4:南秋田郡五城目町:ミナミアキタグンゴジョウメマチ|4:南秋田郡井川町:ミナミアキタグンイカワマチ|4:南秋田郡八郎潟町:ミナミアキタグンハチロウガタマチ|4:南秋田郡大潟村:ミナミアキタグンオオガタムラ|4:大仙市:ダイセンシ|4:大館市:オオダテシ|4:山本郡三種町:ヤマモトグンミタネチョウ|4:山本郡八峰町:ヤマモトグンハッポウチョウ|4:山本郡藤里町:ヤマモトグンフジサトマチ|4:横手市:ヨコテシ|4:湯沢市:ユザワシ|4:潟上市:カタガミシ|4:由利本荘市:ユリホンジョウシ|4:男鹿市:オガシ|4:秋田市:アキタシ|4:能代市:ノシロシ|4:雄勝郡東成瀬村:オガチグンヒガシナルセムラ|4:雄勝郡羽後町:オガチグンウゴマチ|4:鹿角市:カヅノシ|4:鹿角郡小坂町:カヅノグンコサカマチ|5:上山市:カミノヤマシ|5:北村山郡大石田町:キタムラヤマグンオオイシダマチ|5:南陽市:ナンヨウシ|5:天童市:テンドウシ|5:寒河江市:サガエシ|5:尾花沢市:オバナザワシ|5:山形市:ヤマガタシ|5:新庄市:シンジョウシ|5:最上郡大蔵村:モガミグンオオクラムラ|5:最上郡戸沢村:モガミグントザワムラ|5:最上郡最上町:モガミグンモガミマチ|5:最上郡真室川町:モガミグンマムロガワマチ|5:最上郡舟形町:モガミグンフナガタマチ|5:最上郡金山町:モガミグンカネヤママチ|5:最上郡鮭川村:モガミグンサケガワムラ|5:村山市:ムラヤマシ|5:東村山郡中山町:ヒガシムラヤマグンナカヤママチ|5:東村山郡山辺町:ヒガシムラヤマグンヤマノベマチ|5:東根市:ヒガシネシ|5:東田川郡三川町:ヒガシタガワグンミカワマチ|5:東田川郡庄内町:ヒガシタガワグンショウナイマチ|5:東置賜郡川西町:ヒガシオキタマグンカワニシマチ|5:東置賜郡高畠町:ヒガシオキタマグンタカハタマチ|5:米沢市:ヨネザワシ|5:西村山郡大江町:ニシムラヤマグンオオエマチ|5:西村山郡朝日町:ニシムラヤマグンアサヒマチ|5:西村山郡河北町:ニシムラヤマグンカホクチョウ|5:西村山郡西川町:ニシムラヤマグンニシカワマチ|5:西置賜郡小国町:ニシオキタマグンオグニマチ|5:西置賜郡白鷹町:ニシオキタマグンシラタカマチ|5:西置賜郡飯豊町:ニシオキタマグンイイデマチ|5:酒田市:サカタシ|5:長井市:ナガイシ|5:飽海郡遊佐町:アクミグンユザマチ|5:鶴岡市:ツルオカシ|6:いわき市:イワキシ|6:二本松市:ニホンマツシ|6:伊達市:ダテシ|6:伊達郡国見町:ダテグンクニミマチ|6:伊達郡川俣町:ダテグンカワマタマチ|6:伊達郡桑折町:ダテグンコオリマチ|6:会津若松市:アイヅワカマツシ|6:南会津郡下郷町:ミナミアイヅグンシモゴウマチ|6:南会津郡南会津町:ミナミアイヅグンミナミアイヅマチ|6:南会津郡只見町:ミナミアイヅグンタダミマチ|6:南会津郡檜枝岐村:ミナミアイヅグンヒノエマタムラ|6:南相馬市:ミナミソウマシ|6:双葉郡双葉町:フタバグンフタバマチ|6:双葉郡大熊町:フタバグンオオクママチ|6:双葉郡富岡町:フタバグントミオカマチ|6:双葉郡川内村:フタバグンカワウチムラ|6:双葉郡広野町:フタバグンヒロノマチ|6:双葉郡楢葉町:フタバグンナラハマチ|6:双葉郡浪江町:フタバグンナミエマチ|6:双葉郡葛尾村:フタバグンカツラオムラ|6:喜多方市:キタカタシ|6:大沼郡三島町:オオヌマグンミシママチ|6:大沼郡会津美里町:オオヌマグンアイヅミサトマチ|6:大沼郡昭和村:オオヌマグンショウワムラ|6:大沼郡金山町:オオヌマグンカネヤママチ|6:安達郡大玉村:アダチグンオオタマムラ|6:岩瀬郡天栄村:イワセグンテンエイムラ|6:岩瀬郡鏡石町:イワセグンカガミイシマチ|6:本宮市:モトミヤシ|6:東白川郡塙町:ヒガシシラカワグンハナワマチ|6:東白川郡棚倉町:ヒガシシラカワグンタナグラマチ|6:東白川郡矢祭町:ヒガシシラカワグンヤマツリマチ|6:東白川郡鮫川村:ヒガシシラカワグンサメガワムラ|6:河沼郡会津坂下町:カワヌマグンアイヅバンゲマチ|6:河沼郡柳津町:カワヌマグンヤナイヅマチ|6:河沼郡湯川村:カワヌマグンユガワムラ|6:田村市:タムラシ|6:田村郡三春町:タムラグンミハルマチ|6:田村郡小野町:タムラグンオノマチ|6:白河市:シラカワシ|6:相馬市:ソウマシ|6:相馬郡新地町:ソウマグンシンチマチ|6:相馬郡飯舘村:ソウマグンイイタテムラ|6:石川郡古殿町:イシカワグンフルドノマチ|6:石川郡平田村:イシカワグンヒラタムラ|6:石川郡浅川町:イシカワグンアサカワマチ|6:石川郡玉川村:イシカワグンタマカワムラ|6:石川郡石川町:イシカワグンイシカワマチ|6:福島市:フクシマシ|6:耶麻郡北塩原村:ヤマグンキタシオバラムラ|6:耶麻郡猪苗代町:ヤマグンイナワシロマチ|6:耶麻郡磐梯町:ヤマグンバンダイマチ|6:耶麻郡西会津町:ヤマグンニシアイヅマチ|6:西白河郡中島村:ニシシラカワグンナカジマムラ|6:西白河郡泉崎村:ニシシラカワグンイズミザキムラ|6:西白河郡矢吹町:ニシシラカワグンヤブキマチ|6:西白河郡西郷村:ニシシラカワグンニシゴウムラ|6:郡山市:コオリヤマシ|6:須賀川市:スカガワシ|7:かすみがうら市:カスミガウラシ|7:つくばみらい市:ツクバミライシ|7:つくば市:ツクバシ|7:ひたちなか市:ヒタチナカシ|7:下妻市:シモツマシ|7:久慈郡大子町:クジグンダイゴマチ|7:北相馬郡利根町:キタソウマグントネマチ|7:北茨城市:キタイバラキシ|7:取手市:トリデシ|7:古河市:コガシ|7:土浦市:ツチウラシ|7:坂東市:バンドウシ|7:守谷市:モリヤシ|7:小美玉市:オミタマシ|7:常総市:ジョウソウシ|7:常陸大宮市:ヒタチオオミヤシ|7:常陸太田市:ヒタチオオタシ|7:日立市:ヒタチシ|7:東茨城郡城里町:ヒガシイバラキグンシロサトマチ|7:東茨城郡大洗町:ヒガシイバラキグンオオアライマチ|7:東茨城郡茨城町:ヒガシイバラキグンイバラキマチ|7:桜川市:サクラガワシ|7:水戸市:ミトシ|7:潮来市:イタコシ|7:牛久市:ウシクシ|7:猿島郡五霞町:サシマグンゴカマチ|7:猿島郡境町:サシマグンサカイマチ|7:石岡市:イシオカシ|7:神栖市:カミスシ|7:稲敷市:イナシキシ|7:稲敷郡河内町:イナシキグンカワチマチ|7:稲敷郡美浦村:イナシキグンミホムラ|7:稲敷郡阿見町:イナシキグンアミマチ|7:笠間市:カサマシ|7:筑西市:チクセイシ|7:結城市:ユウキシ|7:結城郡八千代町:ユウキグンヤチヨマチ|7:行方市:ナメガタシ|7:那珂市:ナカシ|7:那珂郡東海村:ナカグントウカイムラ|7:鉾田市:ホコタシ|7:高萩市:タカハギシ|7:鹿嶋市:カシマシ|7:龍ケ崎市:リュウガサキシ|8:さくら市:サクラシ|8:下都賀郡壬生町:シモツガグンミブマチ|8:下都賀郡野木町:シモツガグンノギマチ|8:下野市:シモツケシ|8:佐野市:サノシ|8:塩谷郡塩谷町:シオヤグンシオヤマチ|8:塩谷郡高根沢町:シオヤグンタカネザワマチ|8:大田原市:オオタワラシ|8:宇都宮市:ウツノミヤシ|8:小山市:オヤマシ|8:日光市:ニッコウシ|8:栃木市:トチギシ|8:河内郡上三川町:カワチグンカミノカワマチ|8:真岡市:モオカシ|8:矢板市:ヤイタシ|8:芳賀郡市貝町:ハガグンイチカイマチ|8:芳賀郡益子町:ハガグンマシコマチ|8:芳賀郡芳賀町:ハガグンハガマチ|8:芳賀郡茂木町:ハガグンモテギマチ|8:足利市:アシカガシ|8:那須塩原市:ナスシオバラシ|8:那須烏山市:ナスカラスヤマシ|8:那須郡那珂川町:ナスグンナカガワマチ|8:那須郡那須町:ナスグンナスマチ|8:鹿沼市:カヌマシ|9:みどり市:ミドリシ|9:伊勢崎市:イセサキシ|9:佐波郡玉村町:サワグンタマムラマチ|9:利根郡みなかみ町:トネグンミナカミマチ|9:利根郡川場村:トネグンカワバムラ|9:利根郡昭和村:トネグンショウワムラ|9:利根郡片品村:トネグンカタシナムラ|9:前橋市:マエバシシ|9:北群馬郡吉岡町:キタグンマグンヨシオカマチ|9:北群馬郡榛東村:キタグンマグンシントウムラ|9:吾妻郡中之条町:アガツマグンナカノジョウマチ|9:吾妻郡嬬恋村:アガツマグンツマゴイムラ|9:吾妻郡東吾妻町:アガツマグンヒガシアガツママチ|9:吾妻郡草津町:アガツマグンクサツマチ|9:吾妻郡長野原町:アガツマグンナガノハラマチ|9:吾妻郡高山村:アガツマグンタカヤマムラ|9:多野郡上野村:タノグンウエノムラ|9:多野郡神流町:タノグンカンナマチ|9:太田市:オオタシ|9:安中市:アンナカシ|9:富岡市:トミオカシ|9:桐生市:キリュウシ|9:沼田市:ヌマタシ|9:渋川市:シブカワシ|9:甘楽郡下仁田町:カンラグンシモニタマチ|9:甘楽郡南牧村:カンラグンナンモクムラ|9:甘楽郡甘楽町:カンラグンカンラマチ|9:藤岡市:フジオカシ|9:邑楽郡千代田町:オウラグンチヨダマチ|9:邑楽郡大泉町:オウラグンオオイズミマチ|9:邑楽郡明和町:オウラグンメイワマチ|9:邑楽郡板倉町:オウラグンイタクラマチ|9:邑楽郡邑楽町:オウラグンオウラマチ|9:館林市:タテバヤシシ|9:高崎市:タカサキシ|10:さいたま市中央区:サイタマシチュウオウク|10:さいたま市北区:サイタマシキタク|10:さいたま市南区:サイタマシミナミク|10:さいたま市大宮区:サイタマシオオミヤク|10:さいたま市岩槻区:サイタマシイワツキク|10:さいたま市桜区:サイタマシサクラク|10:さいたま市浦和区:サイタマシウラワク|10:さいたま市緑区:サイタマシミドリク|10:さいたま市西区:サイタマシニシク|10:さいたま市見沼区:サイタマシミヌマク|10:ふじみ野市:フジミノシ|10:三郷市:ミサトシ|10:上尾市:アゲオシ|10:久喜市:クキシ|10:児玉郡上里町:コダマグンカミサトマチ|10:児玉郡神川町:コダマグンカミカワマチ|10:児玉郡美里町:コダマグンミサトマチ|10:入間市:イルマシ|10:入間郡三芳町:イルマグンミヨシマチ|10:入間郡毛呂山町:イルマグンモロヤママチ|10:入間郡越生町:イルマグンオゴセマチ|10:八潮市:ヤシオシ|10:加須市:カゾシ|10:北本市:キタモトシ|10:北葛飾郡杉戸町:キタカツシカグンスギトマチ|10:北葛飾郡松伏町:キタカツシカグンマツブシマチ|10:北足立郡伊奈町:キタアダチグンイナマチ|10:南埼玉郡宮代町:ミナミサイタマグンミヤシロマチ|10:吉川市:ヨシカワシ|10:和光市:ワコウシ|10:坂戸市:サカドシ|10:大里郡寄居町:オオサトグンヨリイマチ|10:富士見市:フジミシ|10:川口市:カワグチシ|10:川越市:カワゴエシ|10:幸手市:サッテシ|10:志木市:シキシ|10:戸田市:トダシ|10:所沢市:トコロザワシ|10:新座市:ニイザシ|10:日高市:ヒダカシ|10:春日部市:カスカベシ|10:朝霞市:アサカシ|10:本庄市:ホンジョウシ|10:東松山市:ヒガシマツヤマシ|10:桶川市:オケガワシ|10:比企郡ときがわ町:ヒキグントキガワマチ|10:比企郡吉見町:ヒキグンヨシミマチ|10:比企郡小川町:ヒキグンオガワマチ|10:比企郡嵐山町:ヒキグンランザンマチ|10:比企郡川島町:ヒキグンカワジママチ|10:比企郡滑川町:ヒキグンナメガワマチ|10:比企郡鳩山町:ヒキグンハトヤママチ|10:深谷市:フカヤシ|10:熊谷市:クマガヤシ|10:狭山市:サヤマシ|10:白岡市:シラオカシ|10:秩父市:チチブシ|10:秩父郡小鹿野町:チチブグンオガノマチ|10:秩父郡東秩父村:チチブグンヒガシチチブムラ|10:秩父郡横瀬町:チチブグンヨコゼマチ|10:秩父郡皆野町:チチブグンミナノマチ|10:秩父郡長瀞町:チチブグンナガトロマチ|10:羽生市:ハニュウシ|10:草加市:ソウカシ|10:蓮田市:ハスダシ|10:蕨市:ワラビシ|10:行田市:ギョウダシ|10:越谷市:コシガヤシ|10:飯能市:ハンノウシ|10:鴻巣市:コウノスシ|10:鶴ヶ島市:ツルガシマシ|11:いすみ市:イスミシ|11:佐倉市:サクラシ|11:八千代市:ヤチヨシ|11:八街市:ヤチマタシ|11:勝浦市:カツウラシ|11:匝瑳市:ソウサシ|11:千葉市中央区:チバシチュウオウク|11:千葉市稲毛区:チバシイナゲク|11:千葉市緑区:チバシミドリク|11:千葉市美浜区:チバシミハマク|11:千葉市花見川区:チバシハナミガワク|11:千葉市若葉区:チバシワカバク|11:南房総市:ミナミボウソウシ|11:印旛郡栄町:インバグンサカエマチ|11:印旛郡酒々井町:インバグンシスイマチ|11:印西市:インザイシ|11:君津市:キミツシ|11:四街道市:ヨツカイドウシ|11:大網白里市:オオアミシラサトシ|11:夷隅郡大多喜町:イスミグンオオタキマチ|11:夷隅郡御宿町:イスミグンオンジュクマチ|11:安房郡鋸南町:アワグンキョナンマチ|11:富津市:フッツシ|11:富里市:トミサトシ|11:山武市:サンムシ|11:山武郡九十九里町:サンブグンクジュウクリマチ|11:山武郡横芝光町:サンブグンヨコシバヒカリマチ|11:山武郡芝山町:サンブグンシバヤママチ|11:市原市:イチハラシ|11:市川市:イチカワシ|11:成田市:ナリタシ|11:我孫子市:アビコシ|11:旭市:アサヒシ|11:木更津市:キサラヅシ|11:東金市:トウガネシ|11:松戸市:マツドシ|11:柏市:カシワシ|11:流山市:ナガレヤマシ|11:浦安市:ウラヤスシ|11:白井市:シロイシ|11:習志野市:ナラシノシ|11:船橋市:フナバシシ|11:茂原市:モバラシ|11:袖ケ浦市:ソデガウラシ|11:野田市:ノダシ|11:銚子市:チョウシシ|11:鎌ケ谷市:カマガヤシ|11:長生郡一宮町:チョウセイグンイチノミヤマチ|11:長生郡白子町:チョウセイグンシラコマチ|11:長生郡睦沢町:チョウセイグンムツザワマチ|11:長生郡長南町:チョウセイグンチョウナンマチ|11:長生郡長柄町:チョウセイグンナガラマチ|11:長生郡長生村:チョウセイグンチョウセイムラ|11:館山市:タテヤマシ|11:香取市:カトリシ|11:香取郡多古町:カトリグンタコマチ|11:香取郡東庄町:カトリグントウノショウマチ|11:香取郡神崎町:カトリグンコウザキマチ|11:鴨川市:カモガワシ|12:あきる野市:アキルノシ|12:三宅島三宅村:ミヤケジマミヤケムラ|12:三鷹市:ミタカシ|12:世田谷区:セタガヤク|12:中央区:チュウオウク|12:中野区:ナカノク|12:八丈島八丈町:ハチジョウジマハチジョウマチ|12:八王子市:ハチオウジシ|12:利島村:トシマムラ|12:北区:キタク|12:千代田区:チヨダク|12:台東区:タイトウク|12:品川区:シナガワク|12:国分寺市:コクブンジシ|12:国立市:クニタチシ|12:墨田区:スミダク|12:多摩市:タマシ|12:大島町:オオシママチ|12:大田区:オオタク|12:小平市:コダイラシ|12:小笠原村:オガサワラムラ|12:小金井市:コガネイシ|12:府中市:フチュウシ|12:御蔵島村:ミクラジマムラ|12:文京区:ブンキョウク|12:新宿区:シンジュクク|12:新島村:ニイジマムラ|12:日野市:ヒノシ|12:昭島市:アキシマシ|12:杉並区:スギナミク|12:東久留米市:ヒガシクルメシ|12:東大和市:ヒガシヤマトシ|12:東村山市:ヒガシムラヤマシ|12:板橋区:イタバシク|12:武蔵村山市:ムサシムラヤマシ|12:武蔵野市:ムサシノシ|12:江戸川区:エドガワク|12:江東区:コウトウク|12:清瀬市:キヨセシ|12:渋谷区:シブヤク|12:港区:ミナトク|12:狛江市:コマエシ|12:町田市:マチダシ|12:目黒区:メグロク|12:神津島村:コウヅシマムラ|12:福生市:フッサシ|12:稲城市:イナギシ|12:立川市:タチカワシ|12:練馬区:ネリマク|12:羽村市:ハムラシ|12:荒川区:アラカワク|12:葛飾区:カツシカク|12:西多摩郡奥多摩町:ニシタマグンオクタママチ|12:西多摩郡日の出町:ニシタマグンヒノデマチ|12:西多摩郡檜原村:ニシタマグンヒノハラムラ|12:西多摩郡瑞穂町:ニシタマグンミズホマチ|12:西東京市:ニシトウキョウシ|12:調布市:チョウフシ|12:豊島区:トシマク|12:足立区:アダチク|12:青ヶ島村:アオガシマムラ|12:青梅市:オウメシ|13:三浦市:ミウラシ|13:三浦郡葉山町:ミウラグンハヤママチ|13:中郡二宮町:ナカグンニノミヤマチ|13:中郡大磯町:ナカグンオオイソマチ|13:伊勢原市:イセハラシ|13:南足柄市:ミナミアシガラシ|13:厚木市:アツギシ|13:大和市:ヤマトシ|13:小田原市:オダワラシ|13:川崎市中原区:カワサキシナカハラク|13:川崎市多摩区:カワサキシタマク|13:川崎市宮前区:カワサキシミヤマエク|13:川崎市川崎区:カワサキシカワサキク|13:川崎市幸区:カワサキシサイワイク|13:川崎市高津区:カワサキシタカツク|13:川崎市麻生区:カワサキシアサオク|13:平塚市:ヒラツカシ|13:座間市:ザマシ|13:愛甲郡愛川町:アイコウグンアイカワマチ|13:愛甲郡清川村:アイコウグンキヨカワムラ|13:横浜市中区:ヨコハマシナカク|13:横浜市保土ケ谷区:ヨコハマシホドガヤク|13:横浜市南区:ヨコハマシミナミク|13:横浜市戸塚区:ヨコハマシトツカク|13:横浜市旭区:ヨコハマシアサヒク|13:横浜市栄区:ヨコハマシサカエク|13:横浜市泉区:ヨコハマシイズミク|13:横浜市港北区:ヨコハマシコウホクク|13:横浜市港南区:ヨコハマシコウナンク|13:横浜市瀬谷区:ヨコハマシセヤク|13:横浜市磯子区:ヨコハマシイソゴク|13:横浜市神奈川区:ヨコハマシカナガワク|13:横浜市緑区:ヨコハマシミドリク|13:横浜市西区:ヨコハマシニシク|13:横浜市都筑区:ヨコハマシツヅキク|13:横浜市金沢区:ヨコハマシカナザワク|13:横浜市青葉区:ヨコハマシアオバク|13:横浜市鶴見区:ヨコハマシツルミク|13:横須賀市:ヨコスカシ|13:海老名市:エビナシ|13:相模原市中央区:サガミハラシチュウオウク|13:相模原市南区:サガミハラシミナミク|13:相模原市緑区:サガミハラシミドリク|13:秦野市:ハダノシ|13:綾瀬市:アヤセシ|13:茅ヶ崎市:チガサキシ|13:藤沢市:フジサワシ|13:足柄上郡中井町:アシガラカミグンナカイマチ|13:足柄上郡大井町:アシガラカミグンオオイマチ|13:足柄上郡山北町:アシガラカミグンヤマキタマチ|13:足柄上郡松田町:アシガラカミグンマツダマチ|13:足柄上郡開成町:アシガラカミグンカイセイマチ|13:足柄下郡湯河原町:アシガラシモグンユガワラマチ|13:足柄下郡真鶴町:アシガラシモグンマナヅルマチ|13:足柄下郡箱根町:アシガラシモグンハコネマチ|13:逗子市:ズシシ|13:鎌倉市:カマクラシ|13:高座郡寒川町:コウザグンサムカワマチ|14:三島郡出雲崎町:サントウグンイズモザキマチ|14:三条市:サンジョウシ|14:上越市:ジョウエツシ|14:中魚沼郡津南町:ナカウオヌマグンツナンマチ|14:五泉市:ゴセンシ|14:佐渡市:サドシ|14:刈羽郡刈羽村:カリワグンカリワムラ|14:加茂市:カモシ|14:北蒲原郡聖籠町:キタカンバラグンセイロウマチ|14:十日町市:トオカマチシ|14:南蒲原郡田上町:ミナミカンバラグンタガミマチ|14:南魚沼市:ミナミウオヌマシ|14:南魚沼郡湯沢町:ミナミウオヌマグンユザワマチ|14:妙高市:ミョウコウシ|14:小千谷市:オヂヤシ|14:岩船郡粟島浦村:イワフネグンアワシマウラムラ|14:岩船郡関川村:イワフネグンセキカワムラ|14:新潟市中央区:ニイガタシチュウオウク|14:新潟市北区:ニイガタシキタク|14:新潟市南区:ニイガタシミナミク|14:新潟市東区:ニイガタシヒガシク|14:新潟市江南区:ニイガタシコウナンク|14:新潟市秋葉区:ニイガタシアキハク|14:新潟市西区:ニイガタシニシク|14:新潟市西蒲区:ニイガタシニシカンク|14:新発田市:シバタシ|14:村上市:ムラカミシ|14:東蒲原郡阿賀町:ヒガシカンバラグンアガマチ|14:柏崎市:カシワザキシ|14:燕市:ツバメシ|14:糸魚川市:イトイガワシ|14:胎内市:タイナイシ|14:西蒲原郡弥彦村:ニシカンバラグンヤヒコムラ|14:見附市:ミツケシ|14:長岡市:ナガオカシ|14:阿賀野市:アガノシ|14:魚沼市:ウオヌマシ|15:下新川郡入善町:シモニイカワグンニュウゼンマチ|15:下新川郡朝日町:シモニイカワグンアサヒマチ|15:中新川郡上市町:ナカニイカワグンカミイチマチ|15:中新川郡立山町:ナカニイカワグンタテヤママチ|15:中新川郡舟橋村:ナカニイカワグンフナハシムラ|15:南砺市:ナントシ|15:富山市:トヤマシ|15:射水市:イミズシ|15:小矢部市:オヤベシ|15:氷見市:ヒミシ|15:滑川市:ナメリカワシ|15:砺波市:トナミシ|15:高岡市:タカオカシ|15:魚津市:ウオヅシ|15:黒部市:クロベシ|16:かほく市:カホクシ|16:七尾市:ナナオシ|16:加賀市:カガシ|16:小松市:コマツシ|16:河北郡内灘町:カホクグンウチナダマチ|16:河北郡津幡町:カホクグンツバタマチ|16:珠洲市:スズシ|16:白山市:ハクサンシ|16:羽咋市:ハクイシ|16:羽咋郡宝達志水町:ハクイグンホウダツシミズチョウ|16:羽咋郡志賀町:ハクイグンシカマチ|16:能美市:ノミシ|16:能美郡川北町:ノミグンカワキタマチ|16:輪島市:ワジマシ|16:野々市市:ノノイチシ|16:金沢市:カナザワシ|16:鳳珠郡穴水町:ホウスグンアナミズマチ|16:鳳珠郡能登町:ホウスグンノトチョウ|16:鹿島郡中能登町:カシマグンナカノトマチ|17:あわら市:アワラシ|17:三方上中郡若狭町:ミカタカミナカグンワカサチョウ|17:三方郡美浜町:ミカタグンミハマチョウ|17:丹生郡越前町:ニュウグンエチゼンチョウ|17:今立郡池田町:イマダテグンイケダチョウ|17:勝山市:カツヤマシ|17:南条郡南越前町:ナンジョウグンミナミエチゼンチョウ|17:吉田郡永平寺町:ヨシダグンエイヘイジチョウ|17:坂井市:サカイシ|17:大野市:オオノシ|17:大飯郡おおい町:オオイグンオオイチョウ|17:大飯郡高浜町:オオイグンタカハマチョウ|17:小浜市:オバマシ|17:敦賀市:ツルガシ|17:福井市:フクイシ|17:越前市:エチゼンシ|17:鯖江市:サバエシ|18:上野原市:ウエノハラシ|18:中央市:チュウオウシ|18:中巨摩郡昭和町:ナカコマグンショウワチョウ|18:北杜市:ホクトシ|18:北都留郡丹波山村:キタツルグンタバヤマムラ|18:北都留郡小菅村:キタツルグンコスゲムラ|18:南アルプス市:ミナミアルプスシ|18:南巨摩郡南部町:ミナミコマグンナンブチョウ|18:南巨摩郡富士川町:ミナミコマグンフジカワチョウ|18:南巨摩郡早川町:ミナミコマグンハヤカワチョウ|18:南巨摩郡身延町:ミナミコマグンミノブチョウ|18:南都留郡富士河口湖町:ミナミツルグンフジカワグチコマチ|18:南都留郡山中湖村:ミナミツルグンヤマナカコムラ|18:南都留郡忍野村:ミナミツルグンオシノムラ|18:南都留郡西桂町:ミナミツルグンニシカツラチョウ|18:南都留郡道志村:ミナミツルグンドウシムラ|18:南都留郡鳴沢村:ミナミツルグンナルサワムラ|18:大月市:オオツキシ|18:富士吉田市:フジヨシダシ|18:山梨市:ヤマナシシ|18:甲州市:コウシュウシ|18:甲府市:コウフシ|18:甲斐市:カイシ|18:笛吹市:フエフキシ|18:西八代郡市川三郷町:ニシヤツシログンイチカワミサトチョウ|18:都留市:ツルシ|18:韮崎市:ニラサキシ|19:上伊那郡中川村:カミイナグンナカガワムラ|19:上伊那郡南箕輪村:カミイナグンミナミミノワムラ|19:上伊那郡宮田村:カミイナグンミヤダムラ|19:上伊那郡箕輪町:カミイナグンミノワマチ|19:上伊那郡辰野町:カミイナグンタツノマチ|19:上伊那郡飯島町:カミイナグンイイジママチ|19:上水内郡信濃町:カミミノチグンシナノマチ|19:上水内郡小川村:カミミノチグンオガワムラ|19:上水内郡飯綱町:カミミノチグンイイヅナマチ|19:上田市:ウエダシ|19:上高井郡小布施町:カミタカイグンオブセマチ|19:上高井郡高山村:カミタカイグンタカヤマムラ|19:下伊那郡下條村:シモイナグンシモジョウムラ|19:下伊那郡喬木村:シモイナグンタカギムラ|19:下伊那郡売木村:シモイナグンウルギムラ|19:下伊那郡大鹿村:シモイナグンオオシカムラ|19:下伊那郡天龍村:シモイナグンテンリュウムラ|19:下伊那郡平谷村:シモイナグンヒラヤムラ|19:下伊那郡松川町:シモイナグンマツカワマチ|19:下伊那郡根羽村:シモイナグンネバムラ|19:下伊那郡泰阜村:シモイナグンヤスオカムラ|19:下伊那郡豊丘村:シモイナグントヨオカムラ|19:下伊那郡阿南町:シモイナグンアナンチョウ|19:下伊那郡阿智村:シモイナグンアチムラ|19:下伊那郡高森町:シモイナグンタカモリマチ|19:下水内郡栄村:シモミノチグンサカエムラ|19:下高井郡山ノ内町:シモタカイグンヤマノウチマチ|19:下高井郡木島平村:シモタカイグンキジマダイラムラ|19:下高井郡野沢温泉村:シモタカイグンノザワオンセンムラ|19:中野市:ナカノシ|19:伊那市:イナシ|19:佐久市:サクシ|19:北佐久郡御代田町:キタサクグンミヨタマチ|19:北佐久郡立科町:キタサクグンタテシナマチ|19:北佐久郡軽井沢町:キタサクグンカルイザワマチ|19:北安曇郡小谷村:キタアヅミグンオタリムラ|19:北安曇郡松川村:キタアヅミグンマツカワムラ|19:北安曇郡池田町:キタアヅミグンイケダマチ|19:北安曇郡白馬村:キタアヅミグンハクバムラ|19:千曲市:チクマシ|19:南佐久郡佐久穂町:ミナミサクグンサクホマチ|19:南佐久郡北相木村:ミナミサクグンキタアイキムラ|19:南佐久郡南牧村:ミナミサクグンミナミマキムラ|19:南佐久郡南相木村:ミナミサクグンミナミアイキムラ|19:南佐久郡小海町:ミナミサクグンコウミマチ|19:南佐久郡川上村:ミナミサクグンカワカミムラ|19:埴科郡坂城町:ハニシナグンサカキマチ|19:塩尻市:シオジリシ|19:大町市:オオマチシ|19:安曇野市:アヅミノシ|19:小県郡長和町:チイサガタグンナガワマチ|19:小県郡青木村:チイサガタグンアオキムラ|19:小諸市:コモロシ|19:岡谷市:オカヤシ|19:木曽郡上松町:キソグンアゲマツマチ|19:木曽郡南木曽町:キソグンナギソマチ|19:木曽郡大桑村:キソグンオオクワムラ|19:木曽郡木曽町:キソグンキソマチ|19:木曽郡木祖村:キソグンキソムラ|19:木曽郡王滝村:キソグンオウタキムラ|19:東御市:トウミシ|19:東筑摩郡山形村:ヒガシチクマグンヤマガタムラ|19:東筑摩郡朝日村:ヒガシチクマグンアサヒムラ|19:東筑摩郡生坂村:ヒガシチクマグンイクサカムラ|19:東筑摩郡筑北村:ヒガシチクマグンチクホクムラ|19:東筑摩郡麻績村:ヒガシチクマグンオミムラ|19:松本市:マツモトシ|19:茅野市:チノシ|19:諏訪市:スワシ|19:諏訪郡下諏訪町:スワグンシモスワマチ|19:諏訪郡原村:スワグンハラムラ|19:諏訪郡富士見町:スワグンフジミマチ|19:長野市:ナガノシ|19:須坂市:スザカシ|19:飯山市:イイヤマシ|19:飯田市:イイダシ|19:駒ヶ根市:コマガネシ|20:下呂市:ゲロシ|20:不破郡垂井町:フワグンタルイチョウ|20:不破郡関ケ原町:フワグンセキガハラチョウ|20:中津川市:ナカツガワシ|20:加茂郡七宗町:カモグンヒチソウチョウ|20:加茂郡八百津町:カモグンヤオツチョウ|20:加茂郡坂祝町:カモグンサカホギチョウ|20:加茂郡富加町:カモグントミカチョウ|20:加茂郡川辺町:カモグンカワベチョウ|20:加茂郡東白川村:カモグンヒガシシラカワムラ|20:加茂郡白川町:カモグンシラカワチョウ|20:可児市:カニシ|20:可児郡御嵩町:カニグンミタケチョウ|20:各務原市:カカミガハラシ|20:土岐市:トキシ|20:多治見市:タジミシ|20:大垣市:オオガキシ|20:大野郡白川村:オオノグンシラカワムラ|20:安八郡安八町:アンパチグンアンパチチョウ|20:安八郡神戸町:アンパチグンゴウドチョウ|20:安八郡輪之内町:アンパチグンワノウチチョウ|20:山県市:ヤマガタシ|20:岐阜市:ギフシ|20:恵那市:エナシ|20:揖斐郡大野町:イビグンオオノチョウ|20:揖斐郡揖斐川町:イビグンイビガワチョウ|20:揖斐郡池田町:イビグンイケダチョウ|20:本巣市:モトスシ|20:本巣郡北方町:モトスグンキタガタチョウ|20:海津市:カイヅシ|20:瑞浪市:ミズナミシ|20:瑞穂市:ミズホシ|20:美濃加茂市:ミノカモシ|20:美濃市:ミノシ|20:羽島市:ハシマシ|20:羽島郡岐南町:ハシマグンギナンチョウ|20:羽島郡笠松町:ハシマグンカサマツチョウ|20:郡上市:グジョウシ|20:関市:セキシ|20:飛騨市:ヒダシ|20:養老郡養老町:ヨウロウグンヨウロウチョウ|20:高山市:タカヤマシ|21:三島市:ミシマシ|21:下田市:シモダシ|21:伊東市:イトウシ|21:伊豆の国市:イズノクニシ|21:伊豆市:イズシ|21:周智郡森町:シュウチグンモリマチ|21:富士宮市:フジノミヤシ|21:富士市:フジシ|21:島田市:シマダシ|21:御前崎市:オマエザキシ|21:御殿場市:ゴテンバシ|21:掛川市:カケガワシ|21:榛原郡吉田町:ハイバラグンヨシダチョウ|21:榛原郡川根本町:ハイバラグンカワネホンチョウ|21:沼津市:ヌマヅシ|21:浜松市中央区:ハママツシチュウオウク|21:浜松市天竜区:ハママツシテンリュウク|21:浜松市浜名区:ハママツシハマナク|21:湖西市:コサイシ|21:焼津市:ヤイヅシ|21:熱海市:アタミシ|21:牧之原市:マキノハラシ|21:田方郡函南町:タガタグンカンナミチョウ|21:磐田市:イワタシ|21:菊川市:キクガワシ|21:藤枝市:フジエダシ|21:袋井市:フクロイシ|21:裾野市:スソノシ|21:賀茂郡南伊豆町:カモグンミナミイズチョウ|21:賀茂郡東伊豆町:カモグンヒガシイズチョウ|21:賀茂郡松崎町:カモグンマツザキチョウ|21:賀茂郡河津町:カモグンカワヅチョウ|21:賀茂郡西伊豆町:カモグンニシイズチョウ|21:静岡市清水区:シズオカシシミズク|21:静岡市葵区:シズオカシアオイク|21:静岡市駿河区:シズオカシスルガク|21:駿東郡小山町:スントウグンオヤマチョウ|21:駿東郡清水町:スントウグンシミズチョウ|21:駿東郡長泉町:スントウグンナガイズミチョウ|22:あま市:アマシ|22:みよし市:ミヨシシ|22:一宮市:イチノミヤシ|22:丹羽郡大口町:ニワグンオオグチチョウ|22:丹羽郡扶桑町:ニワグンフソウチョウ|22:刈谷市:カリヤシ|22:北名古屋市:キタナゴヤシ|22:北設楽郡東栄町:キタシタラグントウエイチョウ|22:北設楽郡設楽町:キタシタラグンシタラチョウ|22:北設楽郡豊根村:キタシタラグントヨネムラ|22:半田市:ハンダシ|22:名古屋市中区:ナゴヤシナカク|22:名古屋市中川区:ナゴヤシナカガワク|22:名古屋市中村区:ナゴヤシナカムラク|22:名古屋市北区:ナゴヤシキタク|22:名古屋市千種区:ナゴヤシチクサク|22:名古屋市南区:ナゴヤシミナミク|22:名古屋市名東区:ナゴヤシメイトウク|22:名古屋市天白区:ナゴヤシテンパクク|22:名古屋市守山区:ナゴヤシモリヤマク|22:名古屋市昭和区:ナゴヤシショウワク|22:名古屋市東区:ナゴヤシヒガシク|22:名古屋市港区:ナゴヤシミナトク|22:名古屋市熱田区:ナゴヤシアツタク|22:名古屋市瑞穂区:ナゴヤシミズホク|22:名古屋市緑区:ナゴヤシミドリク|22:名古屋市西区:ナゴヤシニシク|22:大府市:オオブシ|22:安城市:アンジョウシ|22:小牧市:コマキシ|22:尾張旭市:オワリアサヒシ|22:岡崎市:オカザキシ|22:岩倉市:イワクラシ|22:常滑市:トコナメシ|22:弥富市:ヤトミシ|22:愛知郡東郷町:アイチグントウゴウチョウ|22:愛西市:アイサイシ|22:新城市:シンシロシ|22:日進市:ニッシンシ|22:春日井市:カスガイシ|22:東海市:トウカイシ|22:江南市:コウナンシ|22:津島市:ツシマシ|22:海部郡大治町:アマグンオオハルチョウ|22:海部郡蟹江町:アマグンカニエチョウ|22:海部郡飛島村:アマグントビシマムラ|22:清須市:キヨスシ|22:瀬戸市:セトシ|22:犬山市:イヌヤマシ|22:田原市:タハラシ|22:知多市:チタシ|22:知多郡南知多町:チタグンミナミチタチョウ|22:知多郡東浦町:チタグンヒガシウラチョウ|22:知多郡武豊町:チタグンタケトヨチョウ|22:知多郡美浜町:チタグンミハマチョウ|22:知多郡阿久比町:チタグンアグイチョウ|22:知立市:チリュウシ|22:碧南市:ヘキナンシ|22:稲沢市:イナザワシ|22:蒲郡市:ガマゴオリシ|22:西尾市:ニシオシ|22:西春日井郡豊山町:ニシカスガイグントヨヤマチョウ|22:豊川市:トヨカワシ|22:豊明市:トヨアケシ|22:豊橋市:トヨハシシ|22:豊田市:トヨタシ|22:長久手市:ナガクテシ|22:額田郡幸田町:ヌカタグンコウタチョウ|22:高浜市:タカハマシ|23:いなべ市:イナベシ|23:三重郡川越町:ミエグンカワゴエチョウ|23:三重郡朝日町:ミエグンアサヒチョウ|23:三重郡菰野町:ミエグンコモノチョウ|23:亀山市:カメヤマシ|23:伊勢市:イセシ|23:伊賀市:イガシ|23:北牟婁郡紀北町:キタムログンキホクチョウ|23:南牟婁郡御浜町:ミナミムログンミハマチョウ|23:南牟婁郡紀宝町:ミナミムログンキホウチョウ|23:名張市:ナバリシ|23:員弁郡東員町:イナベグントウインチョウ|23:四日市市:ヨッカイチシ|23:多気郡多気町:タキグンタキチョウ|23:多気郡大台町:タキグンオオダイチョウ|23:多気郡明和町:タキグンメイワチョウ|23:尾鷲市:オワセシ|23:度会郡南伊勢町:ワタライグンミナミイセチョウ|23:度会郡大紀町:ワタライグンタイキチョウ|23:度会郡度会町:ワタライグンワタライチョウ|23:度会郡玉城町:ワタライグンタマキチョウ|23:志摩市:シマシ|23:松阪市:マツサカシ|23:桑名市:クワナシ|23:桑名郡木曽岬町:クワナグンキソサキチョウ|23:津市:ツシ|23:熊野市:クマノシ|23:鈴鹿市:スズカシ|23:鳥羽市:トバシ|24:大津市:オオツシ|24:守山市:モリヤマシ|24:彦根市:ヒコネシ|24:愛知郡愛荘町:エチグンアイショウチョウ|24:東近江市:ヒガシオウミシ|24:栗東市:リットウシ|24:湖南市:コナンシ|24:犬上郡多賀町:イヌカミグンタガチョウ|24:犬上郡甲良町:イヌカミグンコウラチョウ|24:犬上郡豊郷町:イヌカミグントヨサトチョウ|24:甲賀市:コウカシ|24:米原市:マイバラシ|24:草津市:クサツシ|24:蒲生郡日野町:ガモウグンヒノチョウ|24:蒲生郡竜王町:ガモウグンリュウオウチョウ|24:近江八幡市:オウミハチマンシ|24:野洲市:ヤスシ|24:長浜市:ナガハマシ|24:高島市:タカシマシ|25:与謝郡与謝野町:ヨサグンヨサノチョウ|25:与謝郡伊根町:ヨサグンイネチョウ|25:久世郡久御山町:クセグンクミヤマチョウ|25:乙訓郡大山崎町:オトクニグンオオヤマザキチョウ|25:亀岡市:カメオカシ|25:京丹後市:キョウタンゴシ|25:京田辺市:キョウタナベシ|25:京都市上京区:キョウトシカミギョウク|25:京都市下京区:キョウトシシモギョウク|25:京都市中京区:キョウトシナカギョウク|25:京都市伏見区:キョウトシフシミク|25:京都市北区:キョウトシキタク|25:京都市南区:キョウトシミナミク|25:京都市右京区:キョウトシウキョウク|25:京都市山科区:キョウトシヤマシナク|25:京都市左京区:キョウトシサキョウク|25:京都市東山区:キョウトシヒガシヤマク|25:京都市西京区:キョウトシニシキョウク|25:八幡市:ヤワタシ|25:南丹市:ナンタンシ|25:向日市:ムコウシ|25:城陽市:ジョウヨウシ|25:宇治市:ウジシ|25:宮津市:ミヤヅシ|25:木津川市:キヅガワシ|25:相楽郡南山城村:ソウラクグンミナミヤマシロムラ|25:相楽郡和束町:ソウラクグンワヅカチョウ|25:相楽郡笠置町:ソウラクグンカサギチョウ|25:相楽郡精華町:ソウラクグンセイカチョウ|25:福知山市:フクチヤマシ|25:綴喜郡井手町:ツヅキグンイデチョウ|25:綴喜郡宇治田原町:ツヅキグンウジタワラチョウ|25:綾部市:アヤベシ|25:舞鶴市:マイヅルシ|25:船井郡京丹波町:フナイグンキョウタンバチョウ|25:長岡京市:ナガオカキョウシ|26:三島郡島本町:ミシマグンシマモトチョウ|26:交野市:カタノシ|26:八尾市:ヤオシ|26:南河内郡千早赤阪村:ミナミカワチグンチハヤアカサカムラ|26:南河内郡太子町:ミナミカワチグンタイシチョウ|26:南河内郡河南町:ミナミカワチグンカナンチョウ|26:吹田市:スイタシ|26:和泉市:イズミシ|26:四條畷市:シジョウナワテシ|26:堺市中区:サカイシナカク|26:堺市北区:サカイシキタク|26:堺市南区:サカイシミナミク|26:堺市堺区:サカイシサカイク|26:堺市東区:サカイシヒガシク|26:堺市美原区:サカイシミハラク|26:堺市西区:サカイシニシク|26:大東市:ダイトウシ|26:大阪市中央区:オオサカシチュウオウク|26:大阪市住之江区:オオサカシスミノエク|26:大阪市住吉区:オオサカシスミヨシク|26:大阪市北区:オオサカシキタク|26:大阪市城東区:オオサカシジョウトウク|26:大阪市大正区:オオサカシタイショウク|26:大阪市天王寺区:オオサカシテンノウジク|26:大阪市平野区:オオサカシヒラノク|26:大阪市旭区:オオサカシアサヒク|26:大阪市東住吉区:オオサカシヒガシスミヨシク|26:大阪市東成区:オオサカシヒガシナリク|26:大阪市東淀川区:オオサカシヒガシヨドガワク|26:大阪市此花区:オオサカシコノハナク|26:大阪市浪速区:オオサカシナニワク|26:大阪市淀川区:オオサカシヨドガワク|26:大阪市港区:オオサカシミナトク|26:大阪市生野区:オオサカシイクノク|26:大阪市福島区:オオサカシフクシマク|26:大阪市西区:オオサカシニシク|26:大阪市西成区:オオサカシニシナリク|26:大阪市西淀川区:オオサカシニシヨドガワク|26:大阪市都島区:オオサカシミヤコジマク|26:大阪市阿倍野区:オオサカシアベノク|26:大阪市鶴見区:オオサカシツルミク|26:大阪狭山市:オオサカサヤマシ|26:守口市:モリグチシ|26:富田林市:トンダバヤシシ|26:寝屋川市:ネヤガワシ|26:岸和田市:キシワダシ|26:摂津市:セッツシ|26:東大阪市:ヒガシオオサカシ|26:松原市:マツバラシ|26:枚方市:ヒラカタシ|26:柏原市:カシワラシ|26:池田市:イケダシ|26:河内長野市:カワチナガノシ|26:泉佐野市:イズミサノシ|26:泉北郡忠岡町:センボクグンタダオカチョウ|26:泉南市:センナンシ|26:泉南郡岬町:センナングンミサキチョウ|26:泉南郡熊取町:センナングンクマトリチョウ|26:泉南郡田尻町:センナングンタジリチョウ|26:泉大津市:イズミオオツシ|26:箕面市:ミノオシ|26:羽曳野市:ハビキノシ|26:茨木市:イバラキシ|26:藤井寺市:フジイデラシ|26:豊中市:トヨナカシ|26:豊能郡能勢町:トヨノグンノセチョウ|26:豊能郡豊能町:トヨノグントヨノチョウ|26:貝塚市:カイヅカシ|26:門真市:カドマシ|26:阪南市:ハンナンシ|26:高槻市:タカツキシ|26:高石市:タカイシシ|27:たつの市:タツノシ|27:三木市:ミキシ|27:三田市:サンダシ|27:丹波市:タンバシ|27:丹波篠山市:タンバササヤマシ|27:伊丹市:イタミシ|27:佐用郡佐用町:サヨウグンサヨウチョウ|27:加古川市:カコガワシ|27:加古郡播磨町:カコグンハリマチョウ|27:加古郡稲美町:カコグンイナミチョウ|27:加東市:カトウシ|27:加西市:カサイシ|27:南あわじ市:ミナミアワジシ|27:多可郡多可町:タカグンタカチョウ|27:姫路市:ヒメジシ|27:宍粟市:シソウシ|27:宝塚市:タカラヅカシ|27:小野市:オノシ|27:尼崎市:アマガサキシ|27:川西市:カワニシシ|27:川辺郡猪名川町:カワベグンイナガワチョウ|27:揖保郡太子町:イボグンタイシチョウ|27:明石市:アカシシ|27:朝来市:アサゴシ|27:洲本市:スモトシ|27:淡路市:アワジシ|27:相生市:アイオイシ|27:神崎郡市川町:カンザキグンイチカワチョウ|27:神崎郡神河町:カンザキグンカミカワチョウ|27:神崎郡福崎町:カンザキグンフクサキチョウ|27:神戸市中央区:コウベシチュウオウク|27:神戸市兵庫区:コウベシヒョウゴク|27:神戸市北区:コウベシキタク|27:神戸市垂水区:コウベシタルミク|27:神戸市東灘区:コウベシヒガシナダク|27:神戸市灘区:コウベシナダク|27:神戸市西区:コウベシニシク|27:神戸市長田区:コウベシナガタク|27:神戸市須磨区:コウベシスマク|27:美方郡新温泉町:ミカタグンシンオンセンチョウ|27:美方郡香美町:ミカタグンカミチョウ|27:芦屋市:アシヤシ|27:西宮市:ニシノミヤシ|27:西脇市:ニシワキシ|27:豊岡市:トヨオカシ|27:赤穂市:アコウシ|27:赤穂郡上郡町:アコウグンカミゴオリチョウ|27:養父市:ヤブシ|27:高砂市:タカサゴシ|28:五條市:ゴジョウシ|28:北葛城郡上牧町:キタカツラギグンカンマキチョウ|28:北葛城郡広陵町:キタカツラギグンコウリョウチョウ|28:北葛城郡河合町:キタカツラギグンカワイチョウ|28:北葛城郡王寺町:キタカツラギグンオウジチョウ|28:吉野郡上北山村:ヨシノグンカミキタヤマムラ|28:吉野郡下北山村:ヨシノグンシモキタヤマムラ|28:吉野郡下市町:ヨシノグンシモイチチョウ|28:吉野郡十津川村:ヨシノグントツカワムラ|28:吉野郡吉野町:ヨシノグンヨシノチョウ|28:吉野郡大淀町:ヨシノグンオオヨドチョウ|28:吉野郡天川村:ヨシノグンテンカワムラ|28:吉野郡川上村:ヨシノグンカワカミムラ|28:吉野郡東吉野村:ヨシノグンヒガシヨシノムラ|28:吉野郡野迫川村:ヨシノグンノセガワムラ|28:吉野郡黒滝村:ヨシノグンクロタキムラ|28:大和郡山市:ヤマトコオリヤマシ|28:大和高田市:ヤマトタカダシ|28:天理市:テンリシ|28:奈良市:ナラシ|28:宇陀市:ウダシ|28:宇陀郡御杖村:ウダグンミツエムラ|28:宇陀郡曽爾村:ウダグンソニムラ|28:山辺郡山添村:ヤマベグンヤマゾエムラ|28:御所市:ゴセシ|28:桜井市:サクライシ|28:橿原市:カシハラシ|28:生駒市:イコマシ|28:生駒郡三郷町:イコマグンサンゴウチョウ|28:生駒郡安堵町:イコマグンアンドチョウ|28:生駒郡平群町:イコマグンヘグリチョウ|28:生駒郡斑鳩町:イコマグンイカルガチョウ|28:磯城郡三宅町:シキグンミヤケチョウ|28:磯城郡川西町:シキグンカワニシチョウ|28:磯城郡田原本町:シキグンタワラモトチョウ|28:葛城市:カツラギシ|28:香芝市:カシバシ|28:高市郡明日香村:タカイチグンアスカムラ|28:高市郡高取町:タカイチグンタカトリチョウ|29:伊都郡かつらぎ町:イトグンカツラギチョウ|29:伊都郡九度山町:イトグンクドヤマチョウ|29:伊都郡高野町:イトグンコウヤチョウ|29:和歌山市:ワカヤマシ|29:岩出市:イワデシ|29:御坊市:ゴボウシ|29:新宮市:シングウシ|29:日高郡みなべ町:ヒダカグンミナベチョウ|29:日高郡印南町:ヒダカグンイナミチョウ|29:日高郡日高川町:ヒダカグンヒダカガワチョウ|29:日高郡日高町:ヒダカグンヒダカチョウ|29:日高郡由良町:ヒダカグンユラチョウ|29:日高郡美浜町:ヒダカグンミハマチョウ|29:有田市:アリダシ|29:有田郡広川町:アリダグンヒロガワチョウ|29:有田郡有田川町:アリダグンアリダガワチョウ|29:有田郡湯浅町:アリダグンユアサチョウ|29:東牟婁郡串本町:ヒガシムログンクシモトチョウ|29:東牟婁郡北山村:ヒガシムログンキタヤマムラ|29:東牟婁郡古座川町:ヒガシムログンコザガワチョウ|29:東牟婁郡太地町:ヒガシムログンタイジチョウ|29:東牟婁郡那智勝浦町:ヒガシムログンナチカツウラチョウ|29:橋本市:ハシモトシ|29:海南市:カイナンシ|29:海草郡紀美野町:カイソウグンキミノチョウ|29:田辺市:タナベシ|29:紀の川市:キノカワシ|29:西牟婁郡すさみ町:ニシムログンスサミチョウ|29:西牟婁郡上富田町:ニシムログンカミトンダチョウ|29:西牟婁郡白浜町:ニシムログンシラハマチョウ|30:倉吉市:クラヨシシ|30:八頭郡八頭町:ヤズグンヤズチョウ|30:八頭郡智頭町:ヤズグンチヅチョウ|30:八頭郡若桜町:ヤズグンワカサチョウ|30:境港市:サカイミナトシ|30:岩美郡岩美町:イワミグンイワミチョウ|30:日野郡日南町:ヒノグンニチナンチョウ|30:日野郡日野町:ヒノグンヒノチョウ|30:日野郡江府町:ヒノグンコウフチョウ|30:東伯郡三朝町:トウハクグンミササチョウ|30:東伯郡北栄町:トウハクグンホクエイチョウ|30:東伯郡湯梨浜町:トウハクグンユリハマチョウ|30:東伯郡琴浦町:トウハクグンコトウラチョウ|30:米子市:ヨナゴシ|30:西伯郡伯耆町:サイハクグンホウキチョウ|30:西伯郡南部町:サイハクグンナンブチョウ|30:西伯郡大山町:サイハクグンダイセンチョウ|30:西伯郡日吉津村:サイハクグンヒエヅソン|30:鳥取市:トットリシ|31:仁多郡奥出雲町:ニタグンオクイズモチョウ|31:出雲市:イズモシ|31:大田市:オオダシ|31:安来市:ヤスギシ|31:松江市:マツエシ|31:江津市:ゴウツシ|31:浜田市:ハマダシ|31:益田市:マスダシ|31:邑智郡川本町:オオチグンカワモトマチ|31:邑智郡美郷町:オオチグンミサトチョウ|31:邑智郡邑南町:オオチグンオオナンチョウ|31:隠岐郡海士町:オキグンアマチョウ|31:隠岐郡知夫村:オキグンチブムラ|31:隠岐郡西ノ島町:オキグンニシノシマチョウ|31:隠岐郡隠岐の島町:オキグンオキノシマチョウ|31:雲南市:ウンナンシ|31:飯石郡飯南町:イイシグンイイナンチョウ|31:鹿足郡吉賀町:カノアシグンヨシカチョウ|31:鹿足郡津和野町:カノアシグンツワノチョウ|32:久米郡久米南町:クメグンクメナンチョウ|32:久米郡美咲町:クメグンミサキチョウ|32:井原市:イバラシ|32:倉敷市:クラシキシ|32:備前市:ビゼンシ|32:加賀郡吉備中央町:カガグンキビチュウオウチョウ|32:勝田郡勝央町:カツタグンショウオウチョウ|32:勝田郡奈義町:カツタグンナギチョウ|32:和気郡和気町:ワケグンワケチョウ|32:小田郡矢掛町:オダグンヤカゲチョウ|32:岡山市中区:オカヤマシナカク|32:岡山市北区:オカヤマシキタク|32:岡山市南区:オカヤマシミナミク|32:岡山市東区:オカヤマシヒガシク|32:新見市:ニイミシ|32:津山市:ツヤマシ|32:浅口市:アサクチシ|32:浅口郡里庄町:アサクチグンサトショウチョウ|32:瀬戸内市:セトウチシ|32:玉野市:タマノシ|32:真庭市:マニワシ|32:真庭郡新庄村:マニワグンシンジョウソン|32:笠岡市:カサオカシ|32:総社市:ソウジャシ|32:美作市:ミマサカシ|32:苫田郡鏡野町:トマタグンカガミノチョウ|32:英田郡西粟倉村:アイダグンニシアワクラソン|32:赤磐市:アカイワシ|32:都窪郡早島町:ツクボグンハヤシマチョウ|32:高梁市:タカハシシ|33:三原市:ミハラシ|33:三次市:ミヨシシ|33:世羅郡世羅町:セラグンセラチョウ|33:呉市:クレシ|33:大竹市:オオタケシ|33:安芸郡坂町:アキグンサカチョウ|33:安芸郡府中町:アキグンフチュウチョウ|33:安芸郡海田町:アキグンカイタチョウ|33:安芸郡熊野町:アキグンクマノチョウ|33:安芸高田市:アキタカタシ|33:尾道市:オノミチシ|33:山県郡北広島町:ヤマガタグンキタヒロシマチョウ|33:山県郡安芸太田町:ヤマガタグンアキオオタチョウ|33:広島市中区:ヒロシマシナカク|33:広島市佐伯区:ヒロシマシサエキク|33:広島市南区:ヒロシマシミナミク|33:広島市安佐北区:ヒロシマシアサキタク|33:広島市安佐南区:ヒロシマシアサミナミク|33:広島市安芸区:ヒロシマシアキク|33:広島市東区:ヒロシマシヒガシク|33:広島市西区:ヒロシマシニシク|33:庄原市:ショウバラシ|33:府中市:フチュウシ|33:廿日市市:ハツカイチシ|33:東広島市:ヒガシヒロシマシ|33:江田島市:エタジマシ|33:神石郡神石高原町:ジンセキグンジンセキコウゲンチョウ|33:福山市:フクヤマシ|33:竹原市:タケハラシ|33:豊田郡大崎上島町:トヨタグンオオサキカミジマチョウ|34:下松市:クダマツシ|34:下関市:シモノセキシ|34:光市:ヒカリシ|34:周南市:シュウナンシ|34:大島郡周防大島町:オオシマグンスオウオオシマチョウ|34:宇部市:ウベシ|34:山口市:ヤマグチシ|34:山陽小野田市:サンヨウオノダシ|34:岩国市:イワクニシ|34:柳井市:ヤナイシ|34:熊毛郡上関町:クマゲグンカミノセキチョウ|34:熊毛郡平生町:クマゲグンヒラオチョウ|34:熊毛郡田布施町:クマゲグンタブセチョウ|34:玖珂郡和木町:クガグンワキチョウ|34:美祢市:ミネシ|34:萩市:ハギシ|34:長門市:ナガトシ|34:防府市:ホウフシ|34:阿武郡阿武町:アブグンアブチョウ|35:三好市:ミヨシシ|35:三好郡東みよし町:ミヨシグンヒガシミヨシチョウ|35:勝浦郡上勝町:カツウラグンカミカツチョウ|35:勝浦郡勝浦町:カツウラグンカツウラチョウ|35:吉野川市:ヨシノガワシ|35:名東郡佐那河内村:ミョウドウグンサナゴウチソン|35:名西郡石井町:ミョウザイグンイシイチョウ|35:名西郡神山町:ミョウザイグンカミヤマチョウ|35:小松島市:コマツシマシ|35:徳島市:トクシマシ|35:板野郡上板町:イタノグンカミイタチョウ|35:板野郡北島町:イタノグンキタジマチョウ|35:板野郡松茂町:イタノグンマツシゲチョウ|35:板野郡板野町:イタノグンイタノチョウ|35:板野郡藍住町:イタノグンアイズミチョウ|35:海部郡海陽町:カイフグンカイヨウチョウ|35:海部郡牟岐町:カイフグンムギチョウ|35:海部郡美波町:カイフグンミナミチョウ|35:美馬市:ミマシ|35:美馬郡つるぎ町:ミマグンツルギチョウ|35:那賀郡那賀町:ナカグンナカチョウ|35:阿南市:アナンシ|35:阿波市:アワシ|35:鳴門市:ナルトシ|36:さぬき市:サヌキシ|36:三豊市:ミトヨシ|36:丸亀市:マルガメシ|36:仲多度郡まんのう町:ナカタドグンマンノウチョウ|36:仲多度郡多度津町:ナカタドグンタドツチョウ|36:仲多度郡琴平町:ナカタドグンコトヒラチョウ|36:善通寺市:ゼンツウジシ|36:坂出市:サカイデシ|36:小豆郡土庄町:ショウズグントノショウチョウ|36:小豆郡小豆島町:ショウズグンショウドシマチョウ|36:木田郡三木町:キタグンミキチョウ|36:東かがわ市:ヒガシカガワシ|36:綾歌郡宇多津町:アヤウタグンウタヅチョウ|36:綾歌郡綾川町:アヤウタグンアヤガワチョウ|36:観音寺市:カンオンジシ|36:香川郡直島町:カガワグンナオシマチョウ|36:高松市:タカマツシ|37:上浮穴郡久万高原町:カミウケナグンクマコウゲンチョウ|37:今治市:イマバリシ|37:伊予市:イヨシ|37:伊予郡松前町:イヨグンマサキチョウ|37:伊予郡砥部町:イヨグントベチョウ|37:八幡浜市:ヤワタハマシ|37:北宇和郡松野町:キタウワグンマツノチョウ|37:北宇和郡鬼北町:キタウワグンキホクチョウ|37:南宇和郡愛南町:ミナミウワグンアイナンチョウ|37:喜多郡内子町:キタグンウチコチョウ|37:四国中央市:シコクチュウオウシ|37:大洲市:オオズシ|37:宇和島市:ウワジマシ|37:新居浜市:ニイハマシ|37:東温市:トウオンシ|37:松山市:マツヤマシ|37:西予市:セイヨシ|37:西宇和郡伊方町:ニシウワグンイカタチョウ|37:西条市:サイジョウシ|37:越智郡上島町:オチグンカミジマチョウ|38:南国市:ナンコクシ|38:吾川郡いの町:アガワグンイノチョウ|38:吾川郡仁淀川町:アガワグンニヨドガワチョウ|38:四万十市:シマントシ|38:土佐市:トサシ|38:土佐清水市:トサシミズシ|38:土佐郡土佐町:トサグントサチョウ|38:土佐郡大川村:トサグンオオカワムラ|38:安芸市:アキシ|38:安芸郡北川村:アキグンキタガワムラ|38:安芸郡奈半利町:アキグンナハリチョウ|38:安芸郡安田町:アキグンヤスダチョウ|38:安芸郡東洋町:アキグントウヨウチョウ|38:安芸郡田野町:アキグンタノチョウ|38:安芸郡芸西村:アキグンゲイセイムラ|38:安芸郡馬路村:アキグンウマジムラ|38:室戸市:ムロトシ|38:宿毛市:スクモシ|38:幡多郡三原村:ハタグンミハラムラ|38:幡多郡大月町:ハタグンオオツキチョウ|38:幡多郡黒潮町:ハタグンクロシオチョウ|38:長岡郡大豊町:ナガオカグンオオトヨチョウ|38:長岡郡本山町:ナガオカグンモトヤマチョウ|38:須崎市:スサキシ|38:香南市:コウナンシ|38:香美市:カミシ|38:高岡郡中土佐町:タカオカグンナカトサチョウ|38:高岡郡佐川町:タカオカグンサカワチョウ|38:高岡郡四万十町:タカオカグンシマントチョウ|38:高岡郡日高村:タカオカグンヒダカムラ|38:高岡郡檮原町:タカオカグンユスハラチョウ|38:高岡郡津野町:タカオカグンツノチョウ|38:高岡郡越知町:タカオカグンオチチョウ|38:高知市:コウチシ|39:うきは市:ウキハシ|39:みやま市:ミヤマシ|39:三井郡大刀洗町:ミイグンタチアライマチ|39:三潴郡大木町:ミズマグンオオキマチ|39:中間市:ナカマシ|39:久留米市:クルメシ|39:京都郡みやこ町:ミヤコグンミヤコマチ|39:京都郡苅田町:ミヤコグンカンダマチ|39:八女市:ヤメシ|39:八女郡広川町:ヤメグンヒロカワマチ|39:北九州市八幡東区:キタキュウシュウシヤハタヒガシク|39:北九州市八幡西区:キタキュウシュウシヤハタニシク|39:北九州市小倉北区:キタキュウシュウシコクラキタク|39:北九州市小倉南区:キタキュウシュウシコクラミナミク|39:北九州市戸畑区:キタキュウシュウシトバタク|39:北九州市若松区:キタキュウシュウシワカマツク|39:北九州市門司区:キタキュウシュウシモジク|39:古賀市:コガシ|39:嘉穂郡桂川町:カホグンケイセンマチ|39:嘉麻市:カマシ|39:大川市:オオカワシ|39:大牟田市:オオムタシ|39:大野城市:オオノジョウシ|39:太宰府市:ダザイフシ|39:宗像市:ムナカタシ|39:宮若市:ミヤワカシ|39:小郡市:オゴオリシ|39:春日市:カスガシ|39:朝倉市:アサクラシ|39:朝倉郡東峰村:アサクラグントウホウムラ|39:朝倉郡筑前町:アサクラグンチクゼンマチ|39:柳川市:ヤナガワシ|39:田川市:タガワシ|39:田川郡大任町:タガワグンオオトウマチ|39:田川郡川崎町:タガワグンカワサキマチ|39:田川郡添田町:タガワグンソエダマチ|39:田川郡福智町:タガワグンフクチマチ|39:田川郡糸田町:タガワグンイトダマチ|39:田川郡赤村:タガワグンアカムラ|39:田川郡香春町:タガワグンカワラマチ|39:直方市:ノオガタシ|39:福岡市中央区:フクオカシチュウオウク|39:福岡市南区:フクオカシミナミク|39:福岡市博多区:フクオカシハカタク|39:福岡市城南区:フクオカシジョウナンク|39:福岡市早良区:フクオカシサワラク|39:福岡市東区:フクオカシヒガシク|39:福岡市西区:フクオカシニシク|39:福津市:フクツシ|39:筑後市:チクゴシ|39:筑紫野市:チクシノシ|39:築上郡上毛町:チクジョウグンコウゲマチ|39:築上郡吉富町:チクジョウグンヨシトミマチ|39:築上郡築上町:チクジョウグンチクジョウマチ|39:糟屋郡久山町:カスヤグンヒサヤママチ|39:糟屋郡宇美町:カスヤグンウミマチ|39:糟屋郡志免町:カスヤグンシメマチ|39:糟屋郡新宮町:カスヤグンシングウマチ|39:糟屋郡篠栗町:カスヤグンササグリマチ|39:糟屋郡粕屋町:カスヤグンカスヤマチ|39:糟屋郡須惠町:カスヤグンスエマチ|39:糸島市:イトシマシ|39:行橋市:ユクハシシ|39:豊前市:ブゼンシ|39:遠賀郡岡垣町:オンガグンオカガキマチ|39:遠賀郡水巻町:オンガグンミズマキマチ|39:遠賀郡芦屋町:オンガグンアシヤマチ|39:遠賀郡遠賀町:オンガグンオンガチョウ|39:那珂川市:ナカガワシ|39:鞍手郡小竹町:クラテグンコタケマチ|39:鞍手郡鞍手町:クラテグンクラテマチ|39:飯塚市:イイヅカシ|40:三養基郡みやき町:ミヤキグンミヤキチョウ|40:三養基郡上峰町:ミヤキグンカミミネチョウ|40:三養基郡基山町:ミヤキグンキヤマチョウ|40:伊万里市:イマリシ|40:佐賀市:サガシ|40:唐津市:カラツシ|40:多久市:タクシ|40:嬉野市:ウレシノシ|40:小城市:オギシ|40:東松浦郡玄海町:ヒガシマツウラグンゲンカイチョウ|40:杵島郡大町町:キシマグンオオマチチョウ|40:杵島郡江北町:キシマグンコウホクマチ|40:杵島郡白石町:キシマグンシロイシチョウ|40:武雄市:タケオシ|40:神埼市:カンザキシ|40:神埼郡吉野ヶ里町:カンザキグンヨシノガリチョウ|40:藤津郡太良町:フジツグンタラチョウ|40:西松浦郡有田町:ニシマツウラグンアリタチョウ|40:鳥栖市:トスシ|40:鹿島市:カシマシ|41:五島市:ゴトウシ|41:佐世保市:サセボシ|41:北松浦郡佐々町:キタマツウラグンサザチョウ|41:北松浦郡小値賀町:キタマツウラグンオヂカチョウ|41:南島原市:ミナミシマバラシ|41:南松浦郡新上五島町:ミナミマツウラグンシンカミゴトウチョウ|41:壱岐市:イキシ|41:大村市:オオムラシ|41:対馬市:ツシマシ|41:島原市:シマバラシ|41:平戸市:ヒラドシ|41:東彼杵郡川棚町:ヒガシソノギグンカワタナチョウ|41:東彼杵郡東彼杵町:ヒガシソノギグンヒガシソノギチョウ|41:東彼杵郡波佐見町:ヒガシソノギグンハサミチョウ|41:松浦市:マツウラシ|41:西彼杵郡時津町:ニシソノギグントギツチョウ|41:西彼杵郡長与町:ニシソノギグンナガヨチョウ|41:西海市:サイカイシ|41:諫早市:イサハヤシ|41:長崎市:ナガサキシ|41:雲仙市:ウンゼンシ|42:上天草市:カミアマクサシ|42:上益城郡嘉島町:カミマシキグンカシママチ|42:上益城郡山都町:カミマシキグンヤマトチョウ|42:上益城郡御船町:カミマシキグンミフネマチ|42:上益城郡甲佐町:カミマシキグンコウサマチ|42:上益城郡益城町:カミマシキグンマシキマチ|42:下益城郡美里町:シモマシキグンミサトマチ|42:人吉市:ヒトヨシシ|42:八代市:ヤツシロシ|42:八代郡氷川町:ヤツシログンヒカワチョウ|42:合志市:コウシシ|42:天草市:アマクサシ|42:天草郡苓北町:アマクサグンレイホクマチ|42:宇土市:ウトシ|42:宇城市:ウキシ|42:山鹿市:ヤマガシ|42:水俣市:ミナマタシ|42:熊本市中央区:クマモトシチュウオウク|42:熊本市北区:クマモトシキタク|42:熊本市南区:クマモトシミナミク|42:熊本市東区:クマモトシヒガシク|42:熊本市西区:クマモトシニシク|42:玉名市:タマナシ|42:玉名郡南関町:タマナグンナンカンマチ|42:玉名郡和水町:タマナグンナゴミマチ|42:玉名郡玉東町:タマナグンギョクトウマチ|42:玉名郡長洲町:タマナグンナガスマチ|42:球磨郡あさぎり町:クマグンアサギリチョウ|42:球磨郡五木村:クマグンイツキムラ|42:球磨郡多良木町:クマグンタラギマチ|42:球磨郡山江村:クマグンヤマエムラ|42:球磨郡水上村:クマグンミズカミムラ|42:球磨郡湯前町:クマグンユノマエマチ|42:球磨郡球磨村:クマグンクマムラ|42:球磨郡相良村:クマグンサガラムラ|42:球磨郡錦町:クマグンニシキマチ|42:荒尾市:アラオシ|42:菊池市:キクチシ|42:菊池郡大津町:キクチグンオオヅマチ|42:菊池郡菊陽町:キクチグンキクヨウマチ|42:葦北郡津奈木町:アシキタグンツナギマチ|42:葦北郡芦北町:アシキタグンアシキタマチ|42:阿蘇市:アソシ|42:阿蘇郡南小国町:アソグンミナミオグニマチ|42:阿蘇郡南阿蘇村:アソグンミナミアソムラ|42:阿蘇郡小国町:アソグンオグニマチ|42:阿蘇郡産山村:アソグンウブヤマムラ|42:阿蘇郡西原村:アソグンニシハラムラ|42:阿蘇郡高森町:アソグンタカモリマチ|43:中津市:ナカツシ|43:佐伯市:サイキシ|43:別府市:ベップシ|43:国東市:クニサキシ|43:大分市:オオイタシ|43:宇佐市:ウサシ|43:日田市:ヒタシ|43:東国東郡姫島村:ヒガシクニサキグンヒメシマムラ|43:杵築市:キツキシ|43:津久見市:ツクミシ|43:玖珠郡九重町:クスグンココノエマチ|43:玖珠郡玖珠町:クスグンクスマチ|43:由布市:ユフシ|43:竹田市:タケタシ|43:臼杵市:ウスキシ|43:豊後大野市:ブンゴオオノシ|43:豊後高田市:ブンゴタカダシ|43:速見郡日出町:ハヤミグンヒジマチ|44:えびの市:エビノシ|44:串間市:クシマシ|44:児湯郡川南町:コユグンカワミナミチョウ|44:児湯郡新富町:コユグンシントミチョウ|44:児湯郡木城町:コユグンキジョウチョウ|44:児湯郡西米良村:コユグンニシメラソン|44:児湯郡都農町:コユグンツノチョウ|44:児湯郡高鍋町:コユグンタカナベチョウ|44:北諸県郡三股町:キタモロカタグンミマタチョウ|44:宮崎市:ミヤザキシ|44:小林市:コバヤシシ|44:延岡市:ノベオカシ|44:日南市:ニチナンシ|44:日向市:ヒュウガシ|44:東臼杵郡椎葉村:ヒガシウスキグンシイバソン|44:東臼杵郡美郷町:ヒガシウスキグンミサトチョウ|44:東臼杵郡諸塚村:ヒガシウスキグンモロツカソン|44:東臼杵郡門川町:ヒガシウスキグンカドガワチョウ|44:東諸県郡国富町:ヒガシモロカタグンクニトミチョウ|44:東諸県郡綾町:ヒガシモロカタグンアヤチョウ|44:西臼杵郡五ヶ瀬町:ニシウスキグンゴカセチョウ|44:西臼杵郡日之影町:ニシウスキグンヒノカゲチョウ|44:西臼杵郡高千穂町:ニシウスキグンタカチホチョウ|44:西諸県郡高原町:ニシモロカタグンタカハルチョウ|44:西都市:サイトシ|44:都城市:ミヤコノジョウシ|45:いちき串木野市:イチキクシキノシ|45:伊佐市:イサシ|45:出水市:イズミシ|45:出水郡長島町:イズミグンナガシマチョウ|45:南さつま市:ミナミサツマシ|45:南九州市:ミナミキュウシュウシ|45:垂水市:タルミズシ|45:大島郡与論町:オオシマグンヨロンチョウ|45:大島郡伊仙町:オオシマグンイセンチョウ|45:大島郡和泊町:オオシマグンワドマリチョウ|45:大島郡喜界町:オオシマグンキカイチョウ|45:大島郡大和村:オオシマグンヤマトソン|45:大島郡天城町:オオシマグンアマギチョウ|45:大島郡宇検村:オオシマグンウケンソン|45:大島郡徳之島町:オオシマグントクノシマチョウ|45:大島郡瀬戸内町:オオシマグンセトウチチョウ|45:大島郡知名町:オオシマグンチナチョウ|45:大島郡龍郷町:オオシマグンタツゴウチョウ|45:奄美市:アマミシ|45:姶良市:アイラシ|45:姶良郡湧水町:アイラグンユウスイチョウ|45:志布志市:シブシシ|45:指宿市:イブスキシ|45:日置市:ヒオキシ|45:曽於市:ソオシ|45:曽於郡大崎町:ソオグンオオサキチョウ|45:枕崎市:マクラザキシ|45:熊毛郡中種子町:クマゲグンナカタネチョウ|45:熊毛郡南種子町:クマゲグンミナミタネチョウ|45:熊毛郡屋久島町:クマゲグンヤクシマチョウ|45:肝属郡南大隅町:キモツキグンミナミオオスミチョウ|45:肝属郡東串良町:キモツキグンヒガシクシラチョウ|45:肝属郡肝付町:キモツキグンキモツキチョウ|45:肝属郡錦江町:キモツキグンキンコウチョウ|45:薩摩川内市:サツマセンダイシ|45:薩摩郡さつま町:サツマグンサツマチョウ|45:西之表市:ニシノオモテシ|45:阿久根市:アクネシ|45:霧島市:キリシマシ|45:鹿児島市:カゴシマシ|45:鹿児島郡三島村:カゴシマグンミシマムラ|45:鹿児島郡十島村:カゴシマグントシマムラ|45:鹿屋市:カノヤシ|46:うるま市:ウルマシ|46:中頭郡中城村:ナカガミグンナカグスクソン|46:中頭郡北中城村:ナカガミグンキタナカグスクソン|46:中頭郡北谷町:ナカガミグンチャタンチョウ|46:中頭郡嘉手納町:ナカガミグンカデナチョウ|46:中頭郡西原町:ナカガミグンニシハラチョウ|46:中頭郡読谷村:ナカガミグンヨミタンソン|46:八重山郡与那国町:ヤエヤマグンヨナグニチョウ|46:八重山郡竹富町:ヤエヤマグンタケトミチョウ|46:南城市:ナンジョウシ|46:名護市:ナゴシ|46:国頭郡今帰仁村:クニガミグンナキジンソン|46:国頭郡伊江村:クニガミグンイエソン|46:国頭郡国頭村:クニガミグンクニガミソン|46:国頭郡大宜味村:クニガミグンオオギミソン|46:国頭郡宜野座村:クニガミグンギノザソン|46:国頭郡恩納村:クニガミグンオンナソン|46:国頭郡本部町:クニガミグンモトブチョウ|46:国頭郡東村:クニガミグンヒガシソン|46:国頭郡金武町:クニガミグンキンチョウ|46:宜野湾市:ギノワンシ|46:宮古島市:ミヤコジマシ|46:宮古郡多良間村:ミヤコグンタラマソン|46:島尻郡与那原町:シマジリグンヨナバルチョウ|46:島尻郡久米島町:シマジリグンクメジマチョウ|46:島尻郡伊平屋村:シマジリグンイヘヤソン|46:島尻郡伊是名村:シマジリグンイゼナソン|46:島尻郡八重瀬町:シマジリグンヤエセチョウ|46:島尻郡北大東村:シマジリグンキタダイトウソン|46:島尻郡南大東村:シマジリグンミナミダイトウソン|46:島尻郡南風原町:シマジリグンハエバルチョウ|46:島尻郡座間味村:シマジリグンザマミソン|46:島尻郡渡名喜村:シマジリグントナキソン|46:島尻郡渡嘉敷村:シマジリグントカシキソン|46:島尻郡粟国村:シマジリグンアグニソン|46:沖縄市:オキナワシ|46:浦添市:ウラソエシ|46:石垣市:イシガキシ|46:糸満市:イトマンシ|46:豊見城市:トミグスクシ|46:那覇市:ナハシ";
let ZIP_INDEX = null;

function buildZipIndex() {
  const starts = [], ends = [], ids = [];
  let prev = 0;
  ZIP_RUNS_RAW.split(',').forEach(part => {
    const [d, l, i] = part.split('.').map(x => parseInt(x, 36));
    const s = prev + d, e = s + l;
    starts.push(s); ends.push(e); ids.push(i); prev = e;
  });
  const cities = CITY_RAW.split('|').map(x => { const [p, c, k] = x.split(':'); return { pref: PREFS[Number(p)], city: c, kana: k }; });
  ZIP_INDEX = { starts, ends, ids, cities };
}

function lookupZip(zip) {
  const z = String(zip || '').replace(/[０-９]/g, s => String.fromCharCode(s.charCodeAt(0) - 0xFEE0)).replace(/\D/g, '');
  if (z.length !== 7) return null;
  if (!ZIP_INDEX) buildZipIndex();
  const n = Number(z), { starts, ends, ids, cities } = ZIP_INDEX;
  let lo = 0, hi = starts.length - 1, hit = -1;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (starts[mid] <= n) { hit = mid; lo = mid + 1; } else hi = mid - 1; }
  if (hit < 0 || n > ends[hit]) return null;
  return cities[ids[hit]];
}

// カタカナ → ローマ字（照合用なので大まかでOK）
const KANA_ROMA = (() => {
  const m = {};
  const rows = [['', 'アイウエオ'], ['k', 'カキクケコ'], ['s', 'サシスセソ'], ['t', 'タチツテト'], ['n', 'ナニヌネノ'], ['h', 'ハヒフヘホ'], ['m', 'マミムメモ'],
    ['y', 'ヤ_ユ_ヨ'], ['r', 'ラリルレロ'], ['w', 'ワヰ_ヱヲ'], ['g', 'ガギグゲゴ'], ['z', 'ザジズゼゾ'], ['d', 'ダヂヅデド'], ['b', 'バビブベボ'], ['p', 'パピプペポ']];
  rows.forEach(([c, ks]) => [...ks].forEach((k, i) => { if (k !== '_') m[k] = c + 'aiueo'[i]; }));
  Object.assign(m, { 'シ': 'shi', 'チ': 'chi', 'ツ': 'tsu', 'フ': 'fu', 'ジ': 'ji', 'ヂ': 'ji', 'ヅ': 'zu', 'ヰ': 'i', 'ヱ': 'e', 'ヲ': 'o', 'ン': 'n', 'ヴ': 'vu',
    'ァ': 'a', 'ィ': 'i', 'ゥ': 'u', 'ェ': 'e', 'ォ': 'o' });
  return m;
})();
function kanaToRomaji(kana) {
  const s = [...String(kana || '')];
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i], next = s[i + 1];
    if (c === 'ッ') { const r = KANA_ROMA[next] || ''; out += r ? r[0] : ''; continue; }
    if (c === 'ー') { out += out.slice(-1); continue; }
    let r = KANA_ROMA[c] || '';
    if (next === 'ャ' || next === 'ュ' || next === 'ョ') {
      const v = { 'ャ': 'a', 'ュ': 'u', 'ョ': 'o' }[next];
      if (r === 'shi' || r === 'chi') r = r.slice(0, -1) + v;
      else if (r === 'ji') r = 'j' + v;
      else r = r.slice(0, -1) + 'y' + v;
      i++;
    }
    out += r;
  }
  return out;
}
// ローマ字の表記ゆれをそろえる（Tōkyō / Tokyo / Toukyou → toky など）
function canonRoma(str) {
  let s = String(str || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z]/g, '');
  s = s.replace(/sh/g, 'sy').replace(/syi/g, 'si').replace(/ch/g, 'ty').replace(/tyi/g, 'ti').replace(/tsu/g, 'tu').replace(/fu/g, 'hu')
    .replace(/j/g, 'zy').replace(/zyi/g, 'zi').replace(/m(?=[bpm])/g, 'n');
  s = s.replace(/ou/g, 'o').replace(/oo/g, 'o').replace(/uu/g, 'u').replace(/aa/g, 'a').replace(/ii/g, 'i').replace(/ee/g, 'e');
  return s;
}

const PREF_MARKERS = ['ken', 'to', 'fu', 'do', 'pref', 'prefecture'];
const CITY_MARKERS = ['shi', 'ku', 'cho', 'machi', 'gun', 'mura', 'son', 'city', 'ward', 'town', 'village', 'county'];
const ALL_MARKERS = new Set([...PREF_MARKERS, ...CITY_MARKERS]);

// 英単語（ローマ字）を位置つきで取り出す。「Kohoku ku」のように後ろに区切り語があれば1語にまとめる
function romajiTokens(str) {
  const re = /[A-Za-z\u00C0-\u024F'’.\-]+/g;
  const raw = [];
  let m;
  while ((m = re.exec(str))) raw.push({ start: m.index, end: m.index + m[0].length, text: m[0] });
  const toks = [];
  for (let i = 0; i < raw.length; i++) {
    const t = { ...raw[i] };
    const nx = raw[i + 1];
    if (nx && /^[\s\-]*$/.test(str.slice(t.end, nx.start)) && ALL_MARKERS.has(nx.text.toLowerCase().replace(/[.'’]/g, ''))) {
      t.end = nx.end; t.text = str.slice(t.start, t.end); i++;
    }
    const words = t.text.toLowerCase().replace(/[.'’]/g, '').split(/[\s\-]+/).filter(Boolean);
    const last = words[words.length - 1];
    t.marker = words.length > 1 && ALL_MARKERS.has(last) ? last : '';
    t.full = canonRoma(words.join(''));
    t.stem = canonRoma(t.marker ? words.slice(0, -1).join('') : words.join(''));
    toks.push(t);
  }
  return toks;
}
function removeSpans(str, spans) {
  let out = str;
  spans.sort((a, b) => b.start - a.start).forEach(sp => { out = out.slice(0, sp.start) + ' ' + out.slice(sp.end); });
  return out;
}
function tidyAddress(str) {
  return String(str).replace(/[\s\u3000]+/g, ' ').replace(/\s*,\s*/g, ', ').replace(/(,\s*)+/g, ', ')
    .replace(/^[\s,]+|[\s,]+$/g, '').trim();
}
function hasJapanese(str) { return /[\u3040-\u30ff\u3400-\u9fff\uff66-\uff9f]/.test(str); }

// 「横浜市港北区」→ ["横浜市","港北区"]、「余市郡余市町」→ ["余市郡","余市町"]
function cityComponents(city) {
  const parts = String(city || '').match(/.+?(市|区|郡|町|村)/g) || [];
  const out = [];
  parts.forEach(p => { if (p.length === 1 && out.length) out[out.length - 1] += p; else out.push(p); });
  const joined = out.join('');
  if (joined.length < city.length) out.push(city.slice(joined.length));
  return out.filter(Boolean);
}

function isPrefToken(t, prefIdx) {
  const p = canonRoma(PREF_ROMAJI[prefIdx]);
  if (t.full === p || t.stem === p) return t.marker === '' || PREF_MARKERS.includes(t.marker);
  return prefIdx === 0 && t.stem === canonRoma('hokkai') && t.marker === 'do';
}
function otherPrefOf(t) {
  if (!PREF_MARKERS.includes(t.marker)) return -1;
  return PREF_ROMAJI.findIndex(r => canonRoma(r) === t.stem);
}
function isCityToken(t, cityR) {
  if (!t.stem || !cityR) return false;
  if (t.marker && CITY_MARKERS.includes(t.marker)) return t.stem.length >= 2 && cityR.includes(t.stem);
  if (t.marker || t.stem.length < 4) return false;
  if (cityR.includes(t.stem + 'si')) return true;                                  // 「Yokohama」のような市の名前だけ
  // 「Fujinomiyashi」のように区切りなし。「Shinjuku（町名）」が「新宿区」に当たらないよう、
  // 市区町村名の先頭に一致して残りが「ku」「si」だけになるものは町名とみなす
  if (!/(si|ku|tyo|mati|gun|mura|son)$/.test(t.stem)) return false;
  if (cityR === t.stem || cityR.endsWith(t.stem)) return true;
  return cityR.startsWith(t.stem) && cityR.length - t.stem.length >= 3;
}

/**
 * 郵便番号を手がかりに、住所の都道府県（必要なら市区町村）を日本語にする。
 * 日本語の都道府県名で始まる住所は変えない（郵便番号と食い違えば warn のみ）。
 */
function localizeAddress(addr, zip) {
  const original = normText(addr);
  const res = { text: original, changed: false, warn: '' };
  if (!original) return res;
  const info = lookupZip(zip);
  const jpPref = PREFS.find(p => original.startsWith(p));

  if (!info) {
    if (!jpPref) res.warn = hasJapanese(original) ? '都道府県がなく、郵便番号からも補えませんでした' : '郵便番号から住所を特定できず、英語のままです';
    return res;
  }
  if (jpPref) {
    // 日本語の住所の食い違いは「住所の確認」（address-check.js）でまとめて出すので、ここでは出さない
    // （address-check.js が読み込めなかったときだけ、これまでどおりここで知らせる）
    if (jpPref !== info.pref && !window.AddressCheck) res.warn = `住所は${jpPref}、郵便番号は${info.pref}です`;
    return res;
  }

  const prefIdx = PREFS.indexOf(info.pref);
  const comps = cityComponents(info.city);
  const cityR = canonRoma(kanaToRomaji(info.kana));

  // 英語の都道府県名（郵便番号と一致するもの）と「Japan」を取り除く
  // 佐川の固定長分割で「Shizuoka-kenFuji…」のようにくっついた語を分ける
  const work = original.replace(/([a-z])([A-Z])/g, '$1 $2');
  const toks = romajiTokens(work);
  const prefSpans = toks.filter(t => isPrefToken(t, prefIdx) || ['japan', 'nihon', 'nippon'].map(canonRoma).includes(t.full));
  toks.forEach(t => { const o = otherPrefOf(t); if (o >= 0 && o !== prefIdx) res.warn = `住所に${PREFS[o]}とありますが、郵便番号は${info.pref}です`; });
  let rest = tidyAddress(removeSpans(work, prefSpans));
  // 住所に紛れ込んだ郵便番号（その行の郵便番号と同じもの）を取り除く
  const zipDigits = String(zip || '').replace(/[０-９]/g, s => String.fromCharCode(s.charCodeAt(0) - 0xFEE0)).replace(/\D/g, '');
  rest = tidyAddress(rest.replace(/〒?\s*[0-9０-９]{3}\s*[-－‐ー]?\s*[0-9０-９]{4}/g, m =>
    m.replace(/[０-９]/g, s => String.fromCharCode(s.charCodeAt(0) - 0xFEE0)).replace(/\D/g, '') === zipDigits ? ' ' : m));

  // 市区町村：日本語ですでに書かれていれば足さない
  let addCity = '';
  if (hasJapanese(rest)) {
    const k = comps.findIndex(c => rest.startsWith(c));
    if (k >= 0) addCity = comps.slice(0, k).join('');           // 「港北区…」なら「横浜市」だけ補う
    else if (!comps.some(c => rest.includes(c))) addCity = info.city;
  } else {
    addCity = info.city;
  }
  if (addCity) {
    const cands = romajiTokens(rest).filter(t => isCityToken(t, cityR));
    // 「Fuji 1-2, Fuji-shi」のように、区切り語つき（Fuji-shi）と同じ名前の語は町名として残す
    const marked = cands.filter(t => t.marker);
    const citySpans = cands.filter(t => t.marker || !marked.some(m => m.full.startsWith(t.stem)));
    rest = tidyAddress(removeSpans(rest, citySpans));
  }

  const prefix = info.pref + addCity;
  const text = prefix + (rest ? (/^[\x21-\x7e]/.test(rest) ? ' ' : '') + rest : '');
  res.text = text;
  res.changed = text !== original;
  return res;
}
function isAddrConvertOn() {
  const cb = document.getElementById('addrToJa');
  return cb ? cb.checked : true;
}


/* ---------- 送り状出力 ---------- */
function cleanOrderNoNormalized(rawStr) {
  if (!rawStr) return "";
  return String(rawStr).normalize("NFKC")
    .replace(/^No:?[\.\s]*/i, "")
    .replace(/[！-～]/g, s => String.fromCharCode(s.charCodeAt(0) - 0xFEE0))
    .replace(/[\s\u3000\uFEFF\-\_\u2010-\u2015\u30fc\uff0d\uff3f]/g, "").toUpperCase();
}
function cleanPhone(phoneStr) {
  if (!phoneStr) return "";
  let s = String(phoneStr).trim();
  if (s.startsWith('+81')) s = '0' + s.substring(3);
  return s;
}

/* ---------- 沖縄宛て：佐川データ → ヤマトB2 変換 ---------- */
const OKI_KEY = 'oki_yamato_settings';
// ヤマトB2の列番号（0始まり）
const B2 = { MGMT: 0, TYPE: 1, COOL: 2, SHIP_DATE: 4, DELIV_DATE: 5, TIME: 6, TEL: 8, ZIP: 10, ADDR: 11, APT: 12, CO1: 13, CO2: 14, NAME: 15,
  S_TEL: 19, S_ZIP: 21, S_ADDR: 22, S_APT: 23, S_NAME: 24, ITEM1: 27, ITEM2: 29, BILL_CODE: 39, BILL_CLASS: 40, FARE_NO: 41, DROP_LOC: 95 };
const YAMATO_BILL_CODE = '09050540672';
// 佐川e飛伝CSVの列番号（0始まり）
const SG = { TEL: 2, ZIP: 3, ADDR1: 4, ADDR2: 5, ADDR3: 6, NAME1: 7, NAME2: 8, MGMT: 9, S_TEL: 17, S_ZIP: 18, S_ADDR1: 19, S_ADDR2: 20,
  S_NAME1: 21, ITEM1: 24, ITEM2: 25, COOL: 43, DATE: 44, TIME: 45 };
const SG_COOL_TO_B2 = { '002': '2', '003': '1' };                 // 冷蔵→2、冷凍→1、それ以外→0
const SG_TIME_TO_B2 = { '01': '0812', '14': '1416', '16': '1618', '18': '1820', '19': '1921', '04': '1921' };

// 配送希望日が指定の期間より先の場合は、送り状を出力しない。
// 佐川は14日前以内、ヤマト冷凍は3日前以内、ヤマト通常は7日前以内。
function parseShippingDate(raw) {
  let s = String(raw == null ? '' : raw).trim()
    .replace(/[年月．]/g, m => m === '年' || m === '．' ? '-' : '-')
    .replace(/日/g, '')
    .replace(/[年月]/g, '-');
  if (/^\d{8}$/.test(s)) return { y: Number(s.slice(0, 4)), m: Number(s.slice(4, 6)), d: Number(s.slice(6, 8)) };
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (m) return { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (m) return { y: Number(m[3]), m: Number(m[1]), d: Number(m[2]) };
  m = s.match(/^(\d{1,2})[/-](\d{1,2})$/);
  if (m) {
    const today = getTodayString().split('/').map(Number);
    return { y: today[0], m: Number(m[1]), d: Number(m[2]) };
  }
  return null;
}
function shippingDateWithinWindow(raw, leadDays) {
  const wanted = parseShippingDate(raw);
  if (!wanted) return { ok: true, wanted: '', text: '' };
  const wantedMs = Date.UTC(wanted.y, wanted.m - 1, wanted.d);
  if (!Number.isFinite(wantedMs) || new Date(wantedMs).getUTCFullYear() !== wanted.y ||
      new Date(wantedMs).getUTCMonth() + 1 !== wanted.m || new Date(wantedMs).getUTCDate() !== wanted.d) {
    return { ok: true, wanted: '', text: '' };
  }
  const today = getTodayString().split('/').map(Number);
  const todayMs = Date.UTC(today[0], today[1] - 1, today[2]);
  const diffDays = Math.round((wantedMs - todayMs) / 86400000);
  const text = `${wanted.y}/${String(wanted.m).padStart(2, '0')}/${String(wanted.d).padStart(2, '0')}`;
  return { ok: diffDays <= leadDays, wanted: text, diffDays };
}

function initAddrSetting() {
  const cb = document.getElementById('addrToJa');
  let saved = '1';
  try { const v = localStorage.getItem('addr_to_ja'); if (v !== null) saved = v; } catch (e) {}
  cb.checked = saved === '1';
  cb.addEventListener('change', () => { try { localStorage.setItem('addr_to_ja', cb.checked ? '1' : '0'); } catch (e) {} renderCheckSection(); });
}
function initOkiSettings() {
  let saved = { enabled: true, invoiceType: 'auto', fareNo: '' };
  try { Object.assign(saved, JSON.parse(localStorage.getItem(OKI_KEY) || '{}')); } catch (e) {}
  const cb = document.getElementById('okiToYamato');
  const sel = document.getElementById('okiInvoiceType');
  const fare = document.getElementById('okiFareNo');
  cb.checked = !!saved.enabled;
  sel.value = saved.invoiceType === '1' ? 'auto' : (saved.invoiceType || 'auto');
  if (saved.invoiceType === '1') {
    saved.invoiceType = 'auto';
    try { localStorage.setItem(OKI_KEY, JSON.stringify(saved)); } catch (e) {}
  }
  fare.value = saved.fareNo || '';
  const onChange = () => {
    try { localStorage.setItem(OKI_KEY, JSON.stringify(getOkiSettings())); } catch (e) {}
    document.getElementById('okiSettings').classList.toggle('hidden', !cb.checked);
    updateButtons();
    renderOrderSection();
  };
  [cb, sel].forEach(el => el.addEventListener('change', onChange));
  fare.addEventListener('input', onChange);
  document.getElementById('okiSettings').classList.toggle('hidden', !cb.checked);
}
function getOkiSettings() {
  const cb = document.getElementById('okiToYamato');
  const sel = document.getElementById('okiInvoiceType');
  const fare = document.getElementById('okiFareNo');
  return { enabled: cb ? cb.checked : true, invoiceType: sel ? sel.value : 'auto', fareNo: fare ? fare.value.trim() : '' };
}

// 文字幅：半角=1、全角=2（B2の「全角○文字」は ○×2 で判定）
function charWidth(ch) { const c = ch.charCodeAt(0); return (c <= 0x7e || (c >= 0xff61 && c <= 0xff9f)) ? 1 : 2; }
function widthOf(str) { let w = 0; for (const ch of str) w += charWidth(ch); return w; }
function cutByWidth(str, max) { let w = 0, out = ''; for (const ch of String(str || '')) { const cw = charWidth(ch); if (w + cw > max) break; out += ch; w += cw; } return out; }
// 佐川e飛伝の品名1：半角・全角に関係なく、この文字数まで
const SAGAWA_ITEM_MAX = 16;
function cutByChars(str, max) { return Array.from(String(str || '')).slice(0, max).join('').trim(); }
// 佐川の品名2：「No:受注番号」（半角32文字まで）。追跡番号の紐づけにも使うので、途中で切らない
const SAGAWA_ORDER_WIDTH = 32;
function sagawaOrderItem(orderNo) { return 'No:' + normText(orderNo).normalize('NFKC').replace(/^No[:：.]\s*/i, ''); }
function normText(v) { return String(v === undefined || v === null ? '' : v).replace(/[\s\u3000]+/g, ' ').trim(); }

// 住所などを、空白の区切りをなるべく保ちながら複数の欄に振り分ける
function splitIntoFields(text, limits) {
  const out = limits.map(() => '');
  let fi = 0, overflow = false;
  for (let t of normText(text).split(' ').filter(Boolean)) {
    while (t && fi < limits.length) {
      const sep = out[fi] ? ' ' : '';
      if (widthOf(out[fi] + sep + t) <= limits[fi]) { out[fi] += sep + t; t = ''; }
      else if (!out[fi]) { const head = cutByWidth(t, limits[fi]); out[fi] = head; t = t.slice(head.length); fi++; }
      else fi++;
    }
    if (t) { overflow = true; break; }
  }
  return { fields: out, overflow };
}

// 住所を欄に入れる：①単語で区切って入れる → 入りきらなければ ②単語の途中でも詰めて入れる
// → それでも入りきらなければ ③英語の住所を短く書き換えて（Apartment→Apt など）もう一度。末尾が切れるのは③でも無理なときだけ
function charFill(text, limits) {
  const out = limits.map(() => '');
  let fi = 0, w = 0;
  for (const ch of normText(text)) {
    if (fi >= limits.length) return { fields: out, overflow: true };
    if (ch === ' ' && !out[fi]) continue;
    const cw = charWidth(ch);
    if (w + cw > limits[fi]) { out[fi] = out[fi].trimEnd(); fi++; w = 0; if (fi >= limits.length) return { fields: out, overflow: true }; if (ch === ' ') continue; }
    out[fi] += ch; w += cw;
  }
  out[fi] = (out[fi] || '').trimEnd();
  return { fields: out, overflow: false };
}
const ADDR_ABBR = [
  [/\bapartments?\b/gi, m => /s$/i.test(m) ? 'Apts' : 'Apt'], [/\bbuilding\b/gi, 'Bldg'], [/\broom\b/gi, 'Rm'],
  [/\bheights\b/gi, 'Hts'], [/\bresidence\b/gi, 'Res'], [/\bmansion\b/gi, 'Mans'], [/\bfloor\b/gi, 'F'],
  [/\bnumber\b/gi, 'No'], [/\bprefecture\b/gi, ''], [/[,，]\s*/g, ','], [/\s*-\s*/g, '-'], [/\b(japan|nihon|nippon)\b/gi, '']
];
function shortenAddress(text) {
  let t = normText(text);
  ADDR_ABBR.forEach(([re, to]) => { t = t.replace(re, to); });
  return normText(t.replace(/,{2,}/g, ',').replace(/^,|,$/g, ''));
}
function fitAddressFields(text, limits) {
  let r = splitIntoFields(text, limits);
  if (!r.overflow) return { ...r, shortened: false };
  r = charFill(text, limits);
  if (!r.overflow) return { ...r, shortened: false };
  const short = shortenAddress(text);
  r = splitIntoFields(short, limits);
  if (r.overflow) r = charFill(short, limits);
  return { ...r, shortened: true };
}
function addrWarn(split, who, label = '住所') {
  if (split.overflow) return `・${who}：${label}が長く、短く書き換えても末尾が入りきりませんでした（送り状を確認してください）`;
  if (split.shortened) return `・${who}：${label}が長いため、Apartment→Apt などに短くして入れました`;
  return '';
}

function convertSagawaRowToB2(s, template, settings, addrOverride) {
  const len = Math.max(B2.DROP_LOC + 1, template ? template.length : 0);
  const row = Array(len).fill('');
  const warns = [];
  const tpl = (i) => template && template[i] !== undefined ? String(template[i]).trim() : '';

  row[B2.MGMT] = normText(s[SG.MGMT]);
  row[B2.TYPE] = settings.invoiceType !== 'auto' ? settings.invoiceType : (tpl(B2.TYPE) || '0');
  row[B2.COOL] = SG_COOL_TO_B2[normText(s[SG.COOL])] || '0';
  row[B2.SHIP_DATE] = getTodayString();
  const d = normText(s[SG.DATE]);
  if (/^\d{8}$/.test(d)) row[B2.DELIV_DATE] = `${d.slice(0, 4)}/${d.slice(4, 6)}/${d.slice(6, 8)}`;
  const t = normText(s[SG.TIME]);
  if (SG_TIME_TO_B2[t]) row[B2.TIME] = SG_TIME_TO_B2[t];
  else if (t && t !== '00') warns.push('時間帯指定（ヤマトにない枠）を外しました');

  row[B2.TEL] = cleanPhone(s[SG.TEL]);
  row[B2.ZIP] = normText(s[SG.ZIP]);
  // お届け先住所：住所(全角32)・建物名(全角16)・会社部門1(全角25)・会社部門2(全角25)
  let addrText = [s[SG.ADDR1], s[SG.ADDR2], s[SG.ADDR3]].map(v => v || '').join(''); // 佐川は固定長で分割しているので、そのままつなげる
  if (addrOverride) addrText = addrOverride;            // 「送り状を確認する」で直した住所
  else if (isAddrConvertOn()) {
    const loc = convertAddr(addrText, s[SG.ZIP]);
    addrText = loc.text;
    if (loc.warn) warns.push(loc.warn);
  }
  const addr = fitAddressFields(addrText, [64, 32, 50, 50]);
  [row[B2.ADDR], row[B2.APT], row[B2.CO1], row[B2.CO2]] = addr.fields;
  if (addr.overflow) warns.push('住所が長く、短く書き換えても末尾が入りきりませんでした');
  else if (addr.shortened) warns.push('住所が長いため、Apartment→Apt などに短くしました');
  row[B2.NAME] = cutByWidth(normText(s[SG.NAME1]), 32);
  if (widthOf(normText(s[SG.NAME1])) > 32) warns.push('お届け先名を16文字で切りました');
  const name2 = normText(s[SG.NAME2]);
  if (name2) {
    if (!row[B2.CO1]) row[B2.CO1] = cutByWidth(name2, 50);
    else if (!row[B2.CO2]) row[B2.CO2] = cutByWidth(name2, 50);
  }

  // ご依頼主（ショップ）
  row[B2.S_TEL] = cleanPhone(s[SG.S_TEL]);
  row[B2.S_ZIP] = normText(s[SG.S_ZIP]);
  const sAddr = splitIntoFields([s[SG.S_ADDR1], s[SG.S_ADDR2]].map(v => v || '').join(''), [64, 32]);
  [row[B2.S_ADDR], row[B2.S_APT]] = sAddr.fields;
  row[B2.S_NAME] = cutByWidth(normText(s[SG.S_NAME1]), 32);

  // 品名欄は文字数制限のため、受注番号はお客様管理番号に入れる
  row[B2.ITEM1] = cutByWidth(normText(s[SG.ITEM1]), 50);
  row[B2.ITEM2] = cutByWidth(normText(s[SG.ITEM2]), 50);

  row[B2.BILL_CODE] = YAMATO_BILL_CODE;
  row[B2.BILL_CLASS] = tpl(B2.BILL_CLASS);
  row[B2.FARE_NO] = settings.fareNo || tpl(B2.FARE_NO) || '01';
  return { row, warns };
}

window.exportYamatoCsv = () => withActionLock('yamatoBtn', 'ヤマトCSVを引き当て中…', async () => {
  if (!await safeEnsureStockAllocation()) return;
  if (zipsStillLoading()) return;
  try { await getMasterMapCached(); } catch (e) { console.warn(e); }
  try { await loadPackMaterials(); } catch (e) { console.warn(e); }
  const uniqueOrderNos = getOrderNosInSheetOrder().filter(n => !isOrderExcluded(n)); // 検品シートと同じ並び・欠品保留・キャンセルは除外
  const shippedNos = []; // チェックリストの出荷件数に足す注文
  const frozenNos = []; // チェックリストに出す冷凍の注文
  const yamatoRows = getAllYamatoRows();
  const sagawaRows = getAllSagawaRows();
  const settings = getOkiSettings();
  const okinawaOrderNos = getOkinawaOrderNos();
  if (!getAllOrderRows().length) { alert("受注データが読み込まれていません。"); return; }
  if (!yamatoRows.length && !(settings.enabled && sagawaRows.length && okinawaOrderNos.size)) { alert("ヤマトデータが読み込まれていません。"); return; }

  // 送り状種類などを合わせるための見本行（ヘッダー行は除く）
  const template = yamatoRows.find(r => /^[0-9A-Z]$/.test(String(r[1] || '').trim())) || null;

  const outputRows = [];
  const todayStr = getTodayString();
  let fromYamato = 0, converted = 0, addrChangedY = 0, addrEditedY = 0;
  const missingOki = [], warnLines = [];
  const futureExcludedY = [];

  uniqueOrderNos.forEach(oNum => {
    const matched = yamatoRows.find(r => r.some(c => cleanOrderNoNormalized(c) === oNum));
    if (matched) {
      const newRow = [...matched];
      while (newRow.length < 42) newRow.push("");
      const leadDays = String(newRow[B2.COOL] || '').trim() === '1' ? 3 : 7;
      const deliveryWindow = shippingDateWithinWindow(newRow[B2.DELIV_DATE], leadDays);
      if (!deliveryWindow.ok) {
        futureExcludedY.push(`${oNum}（希望日 ${deliveryWindow.wanted}・${leadDays}日前以内のみ）`);
        return;
      }
      newRow[4] = todayStr;
      newRow[B2.BILL_CODE] = YAMATO_BILL_CODE;
      newRow[26] = "";
      for (let c = 0; c < newRow.length; c++) {
        if (String(newRow[c]).startsWith('+81')) newRow[c] = cleanPhone(newRow[c]);
      }
      const who = normText(newRow[B2.NAME]) || oNum;
      // L列（住所）：画面で直した住所があればそれを使う。なければ英語の住所を郵便番号から日本語に
      if (addrEdits.has(oNum)) { newRow[B2.ADDR] = addrEdits.get(oNum); addrEditedY++; }
      else if (isAddrConvertOn()) {
        const loc = convertAddr(newRow[B2.ADDR], newRow[B2.ZIP]);
        if (loc.changed) { newRow[B2.ADDR] = loc.text; addrChangedY++; }
        if (loc.warn) warnLines.push(`・${who}：${loc.warn}`);
      }
      { const ac = addrEdits.has(oNum) ? null : addrCheck([newRow[B2.ADDR], newRow[B2.APT]].map(normText).filter(Boolean).join(' '), newRow[B2.ZIP]);
        if (ac && !addrChecked.has(oNum)) warnLines.push(addrCheckLine(who, ac)); }
      // L列は全角32文字、M列（建物名）は全角16文字（半角は0.5文字）。超えたら、はみ出した分をM列→N列→O列の順に送る
      if (widthOf(normText(newRow[B2.ADDR])) > 64) {
        const combined = [newRow[B2.ADDR], newRow[B2.APT], newRow[B2.CO1], newRow[B2.CO2]].map(normText).filter(Boolean).join(' ');
        const split = fitAddressFields(combined, [64, 32, 50, 50]);
        [newRow[B2.ADDR], newRow[B2.APT], newRow[B2.CO1], newRow[B2.CO2]] = split.fields;
        const w = addrWarn(split, who); if (w) warnLines.push(w);
      } else if (widthOf(normText(newRow[B2.APT])) > 32) {
        const combined = [newRow[B2.APT], newRow[B2.CO1], newRow[B2.CO2]].map(normText).filter(Boolean).join(' ');
        const split = fitAddressFields(combined, [32, 50, 50]);
        [newRow[B2.APT], newRow[B2.CO1], newRow[B2.CO2]] = split.fields;
        const w = addrWarn(split, who, '建物名・会社名'); if (w) warnLines.push(w);
      }
      const itemStr = String(newRow[B2.ITEM1] || '');
      if (widthOf(itemStr) > 50) newRow[B2.ITEM1] = cutByWidth(itemStr, 50);
      newRow[B2.ITEM1] = cutByWidth(normText(newRow[B2.ITEM1]), 50);
      newRow[B2.ITEM2] = cutByWidth(normText(newRow[B2.ITEM2]), 50);
      applyTypeOverride(newRow, oNum, who, warnLines);
      outputRows.push(newRow);
      shippedNos.push(oNum);
      if (String(newRow[B2.COOL] || '').trim() === '1') frozenNos.push(oNum); // クール区分 1＝冷凍
      fromYamato++;
      return;
    }
    // ヤマトCSVにない沖縄宛ては、佐川データから書き換える
    if (settings.enabled && okinawaOrderNos.has(oNum)) {
      const sRow = sagawaRows.find(r => r.some(c => cleanOrderNoNormalized(c) === oNum));
      if (!sRow) { missingOki.push(oNum); return; }
      const { row, warns } = convertSagawaRowToB2(sRow, template, settings, addrEdits.get(oNum));
      const leadDays = String(row[B2.COOL] || '').trim() === '1' ? 3 : 7;
      const deliveryWindow = shippingDateWithinWindow(row[B2.DELIV_DATE], leadDays);
      if (!deliveryWindow.ok) {
        futureExcludedY.push(`${oNum}（希望日 ${deliveryWindow.wanted}・${leadDays}日前以内のみ）`);
        return;
      }
      if (addrEdits.has(oNum)) addrEditedY++;
      applyTypeOverride(row, oNum, normText(row[B2.NAME]) || oNum, warnLines);
      outputRows.push(row);
      shippedNos.push(oNum);
      if (String(row[B2.COOL] || '').trim() === '1') frozenNos.push(oNum);
      converted++;
      if (warns.length) warnLines.push(`・${row[B2.NAME] || oNum}：${warns.join('／')}`);
      const ac = addrEdits.has(oNum) ? null : addrCheck([row[B2.ADDR], row[B2.APT]].map(normText).filter(Boolean).join(' '), row[B2.ZIP]);
      if (ac && !addrChecked.has(oNum)) warnLines.push(addrCheckLine(row[B2.NAME] || oNum, ac));
    }
  });

  if (!outputRows.length) {
    if (futureExcludedY.length) alert(`ヤマトで出力できる注文がありません。配送希望日が先すぎる ${futureExcludedY.length}件は除外しました。\n${futureExcludedY.join('\n')}`);
    else alert("ヤマトで出力できる注文が見つかりませんでした。");
    return;
  }
  const maxLen = Math.max(...outputRows.map(r => r.length));
  outputRows.forEach(r => {
    while (r.length < maxLen) r.push('');
    r[B2.BILL_CODE] = YAMATO_BILL_CODE;
    r[B2.ITEM1] = cutByWidth(normText(r[B2.ITEM1]), 50);
    r[B2.ITEM2] = cutByWidth(normText(r[B2.ITEM2]), 50);
  });
  warnLines.push(...exportCsvGeneric(outputRows, "yamato_processed.csv", r => normText(r[B2.NAME]) || normText(r[B2.MGMT])));
  const covLines = coverageWarnLines();

  if (converted || addrEditedY || futureExcludedY.length || missingOki.length || warnLines.length || covLines.length) {
    let msg = `ヤマトCSVを出力しました（${outputRows.length}件）。\n・ヤマトCSVから：${fromYamato}件\n・沖縄宛てを佐川データから書き換え：${converted}件`;
    if (addrChangedY) msg += `\n・英語の住所を日本語にした件数：${addrChangedY}件`;
    if (addrEditedY) msg += `\n・画面で直した住所を使った件数：${addrEditedY}件`;
    if (futureExcludedY.length) msg += `\n・配送希望日が先すぎるため除外：${futureExcludedY.length}件\n${futureExcludedY.join('\n')}`;
    if (missingOki.length) msg += `\n\n佐川CSVにもヤマトCSVにもない沖縄宛てが ${missingOki.length}件あり、出力できませんでした。`;
    if (warnLines.length) msg += `\n\n確認が必要な行：\n${warnLines.join('\n')}`;
    if (covLines.length) msg += `\n\n${covLines.join('\n\n')}`;
    alert(msg);
  } else {
    toast(`ヤマトCSVを出力しました（${outputRows.length}件${addrChangedY ? `・住所の日本語化 ${addrChangedY}件` : ''}）`);
  }
  registerShukka(shippedNos);
  if (shippedNos.length) registerFrozen(frozenNos);
});

window.exportEhidenCsv = () => withActionLock('ehidenBtn', '佐川CSVを引き当て中…', async () => {
  if (!await safeEnsureStockAllocation()) return;
  if (zipsStillLoading()) return;
  try { await getMasterMapCached(); } catch (e) { console.warn(e); }
  try { await loadPackMaterials(); } catch (e) { console.warn(e); }
  const uniqueOrderNos = getOrderNosInSheetOrder().filter(n => !isOrderExcluded(n)); // 欠品保留・キャンセルは送り状へ出さない
  const shippedNos = []; // チェックリストの出荷件数に足す注文
  const frozenNos = []; // チェックリストに出す冷凍の注文
  const sagawaRows = getAllSagawaRows();
  if (!sagawaRows.length) { alert("佐川データが読み込まれていません。"); return; }

  // 沖縄判定：受注CSVのAR列＋佐川CSVの郵便番号
  const okinawaOrderNos = getOkinawaOrderNos();
  const okiOn = getOkiSettings().enabled;
  const addrOn = isAddrConvertOn();
  const warnLines = [];
  let addrChanged = 0, addrEditedS = 0;
  const futureExcludedS = [];

  const header = sagawaDataHeader();
  const outputRows = header.length > 0 ? [header] : [];
  let targetIdx = header.findIndex(h => String(h).includes('品名１') || String(h).includes('品名1'));
  if (targetIdx === -1) targetIdx = 24;

  let excludedCount = 0;
  uniqueOrderNos.forEach(oNum => {
    if (okiOn && okinawaOrderNos.has(oNum)) { excludedCount++; return; }
    const matched = sagawaRows.find(r => r.some(c => cleanOrderNoNormalized(c) === oNum));
    if (!matched) return;
    const deliveryWindow = shippingDateWithinWindow(matched[SG.DATE], 14);
    if (!deliveryWindow.ok) {
      futureExcludedS.push(`${oNum}（希望日 ${deliveryWindow.wanted}・14日前以内のみ）`);
      return;
    }
    const newRow = [...matched];
    for (let c = 0; c < newRow.length; c++) {
      if (String(newRow[c]).startsWith('+81')) newRow[c] = cleanPhone(newRow[c]);
    }
    // J列（お客様管理番号）は変更せず、品名2へ「No:受注番号」を入れる。
    newRow[SG.ITEM2] = sagawaOrderItem(orderLabel(oNum));
    if (widthOf(newRow[SG.ITEM2]) > SAGAWA_ORDER_WIDTH) warnLines.push(`・${orderLabel(oNum)}：受注番号が長いため、品名2が半角${SAGAWA_ORDER_WIDTH}文字を超えています。e飛伝で切れていないか確認してください`);
    // 品名1：半角・全角に関係なく16文字まで（余分な空白はまとめ、最後の空白は削る）
    if (newRow[targetIdx]) {
      const item = normText(newRow[targetIdx]);
      newRow[targetIdx] = cutByChars(item, SAGAWA_ITEM_MAX);
    }
    // 住所1〜3（各全角16文字）：英語の住所なら、郵便番号から都道府県・市区町村を日本語に
    if (addrEdits.has(oNum)) {
      // 「送り状を確認する」で直した住所を3欄に入れる
      const who = normText(newRow[SG.NAME1]) || oNum;
      const split = fitAddressFields(addrEdits.get(oNum), [32, 32, 32]);
      [newRow[SG.ADDR1], newRow[SG.ADDR2], newRow[SG.ADDR3]] = split.fields;
      addrEditedS++;
      const w = addrWarn(split, who); if (w) warnLines.push(w);
    } else if (addrOn) {
      const who = normText(newRow[SG.NAME1]) || oNum;
      const loc = convertAddr([newRow[SG.ADDR1], newRow[SG.ADDR2], newRow[SG.ADDR3]].map(v => v || '').join(''), newRow[SG.ZIP]);
      if (loc.changed) {
        const split = fitAddressFields(loc.text, [32, 32, 32]);
        [newRow[SG.ADDR1], newRow[SG.ADDR2], newRow[SG.ADDR3]] = split.fields;
        addrChanged++;
        const w = addrWarn(split, who); if (w) warnLines.push(w);
      }
      if (loc.warn) warnLines.push(`・${who}：${loc.warn}`);
    }
    if (!addrEdits.has(oNum) && !addrChecked.has(oNum)) {
      const ac = addrCheck([newRow[SG.ADDR1], newRow[SG.ADDR2], newRow[SG.ADDR3]].map(v => v || '').join(''), newRow[SG.ZIP]);
      if (ac) warnLines.push(addrCheckLine(normText(newRow[SG.NAME1]) || oNum, ac));
    }
    // 住所1〜3のどれかが全角16文字（半角32）を超えていたら、3欄に詰め直す（e飛伝で切られないように）
    if ([SG.ADDR1, SG.ADDR2, SG.ADDR3].some(i => widthOf(normText(newRow[i])) > 32)) {
      const who = normText(newRow[SG.NAME1]) || oNum;
      const split = fitAddressFields([newRow[SG.ADDR1], newRow[SG.ADDR2], newRow[SG.ADDR3]].map(normText).filter(Boolean).join(' '), [32, 32, 32]);
      [newRow[SG.ADDR1], newRow[SG.ADDR2], newRow[SG.ADDR3]] = split.fields;
      const w = addrWarn(split, who); if (w) warnLines.push(w);
    }
    outputRows.push(newRow);
    shippedNos.push(oNum);
    if (normText(newRow[SG.COOL]) === '003') frozenNos.push(oNum); // 佐川 003＝冷凍
  });

  if (outputRows.length <= (header.length > 0 ? 1 : 0)) {
    if (futureExcludedS.length) alert(`佐川で出力できる注文がありません。配送希望日が先すぎる ${futureExcludedS.length}件は除外しました。\n${futureExcludedS.join('\n')}`);
    else alert("佐川データと一致する有効なデータがありません。");
    return;
  }
  warnLines.push(...exportCsvGeneric(outputRows, "ehiden_processed.csv", r => normText(r[SG.NAME1]) || normText(r[SG.MGMT])));
  registerShukka(shippedNos);
  if (shippedNos.length) registerFrozen(frozenNos);
  let msg = `佐川CSVを出力しました（${outputRows.length - (header.length > 0 ? 1 : 0)}件）。`;
  if (okiOn) msg += `\n・沖縄宛て ${excludedCount} 件はヤマトで出すため除外しています。`;
  else if (okinawaOrderNos.size) msg += `\n・沖縄宛ても佐川に含めています（「沖縄宛てはヤマト」の設定がOFFのため）。`;
  if (futureExcludedS.length) msg += `\n・配送希望日が先すぎるため除外：${futureExcludedS.length}件\n${futureExcludedS.join('\n')}`;
  if (addrOn) msg += `\n・英語の住所を日本語にした件数：${addrChanged}件`;
  if (addrEditedS) msg += `\n・画面で直した住所を使った件数：${addrEditedS}件`;
  if (warnLines.length) msg += `\n\n確認が必要な行：\n${warnLines.join('\n')}`;
  const cov = coverageWarnLines();
  if (cov.length) msg += `\n\n${cov.join('\n\n')}`;
  alert(msg);
});

/* ===== 英語住所 → 日本語：中身は address-check.js（まとまるくん・USくんで共通） ===== */
function convertEnglishAddressEx(en, z, zip7){
  if (!window.AddressCheck || !AddressCheck.convertEnglishAddressEx) throw new Error('address-check.js を読み込めませんでした（同じフォルダに置いてください）');
  return AddressCheck.convertEnglishAddressEx(en, z, zip7);
}
function convertEnglishAddress(en, z, zip7){ return convertEnglishAddressEx(en, z, zip7).addr; }

/* ---------- 郵便番号から町名まで調べる（zipcloud。USyoshidaと同じ変換をするため） ---------- */
function zip7Of(zip) { return String(zip || '').replace(/[０-９]/g, s => String.fromCharCode(s.charCodeAt(0) - 0xFEE0)).replace(/\D/g, ''); }
// 郵便番号から町名まで調べる：中身は address-check.js（zipcloud。見つからない:null／通信エラー:undefined）
function zipcloudLookup(z7){
  if (!window.AddressCheck || !AddressCheck.zipcloudLookup) return Promise.resolve(undefined);
  return AddressCheck.zipcloudLookup(z7);
}
// 英語住所の郵便番号をまとめて調べ、終わったら画面を描き直す
function prefetchZips(zips) {
  const need = [...new Set(zips)].filter(z => z.length === 7 && !zipTownCache.has(z) && !zipPending.has(z) && !zipFailed.has(z));
  if (!need.length) return;
  need.forEach(z => zipPending.add(z));
  Promise.all(need.map(z => zipcloudLookup(z).then(v => {
    zipPending.delete(z);
    if (v === undefined) zipFailed.add(z); else zipTownCache.set(z, v);
  }))).then(() => {
    if (need.some(z => zipFailed.has(z))) toast('郵便番号の住所を調べられないものがありました（市区町村まで日本語にします）');
    renderCheckSection();
  });
}
// 住所を日本語にする：英語の住所は町名まで（USyoshidaと同じ）、日本語の住所はこれまでどおり
function convertAddr(addr, zip) {
  const original = normText(addr);
  if (!original || hasJapanese(original)) return localizeAddress(addr, zip);
  const z7 = zip7Of(zip), z = zipTownCache.get(z7);
  if (z) {
    const c = convertEnglishAddressEx(original, z, z7);
    return { text: c.addr, changed: c.addr !== original, warn: c.notes.join('、') };
  }
  const loc = localizeAddress(addr, zip);
  if (z === null || z7.length !== 7) return loc;
  return { ...loc, warn: [loc.warn, '町名を調べられず、市区町村まで日本語にしました'].filter(Boolean).join('、') };
}
/* ---------- 住所チェック（郵便番号と市区町村・区。浜松市の旧区名なども）address-check.js ---------- */
// このアプリに入っている郵便番号データ（lookupZip）で照合するので、通信はしません
function addrCheck(addr, zip) {
  if (!window.AddressCheck) return null;
  const a = normText(addr);
  if (!a || !hasJapanese(a)) return null;           // 英語の住所は「英語住所」の確認で見る
  const r = AddressCheck.compare(a, lookupZip(zip), zip);
  return (r.status === 'warn' || r.status === 'error') ? r : null;
}
function addrCheckLine(who, r) {
  return `・${who}：住所の確認：${r.messages.join('、')}${r.zipAddress ? `（郵便番号の住所：${r.zipAddress}）` : ''}`;
}

// 日本語の住所で、郵便番号と合わないものの一覧
function jpItems(targets) {
  return targets.map(t => {
    const text = addrEdits.has(t.no) ? addrEdits.get(t.no) : t.addr;
    const r = addrCheck(text, t.zip);
    // 合わない住所と、合わなかったものを手で直した住所（直した結果を見られるように）を出す
    const fixed = addrEdits.has(t.no) && !!addrCheck(t.addr, t.zip);
    return (r || fixed) ? { ...t, text, r, edited: addrEdits.has(t.no) } : null;
  }).filter(Boolean);
}
function renderJpBlock(box, targets) {
  const items = jpItems(targets);
  box.classList.toggle('hidden', !items.length);
  if (!items.length) { box.innerHTML = ''; return; }
  const need = items.filter(i => i.r && !addrChecked.has(i.no)).length;
  box.innerHTML = `<div class="chk-head"><h3>住所の確認（郵便番号と市区町村） ${items.length}件</h3>`
    + (need ? `<span class="badge badge-okinawa">要確認 ${need}件</span>` : '')
    + `<span class="spacer"></span></div>`
    + `<p class="chk-note">郵便番号の住所と、市区町村・区が合わない住所です（浜松市の旧区名など）。直した内容はCSVにだけ使い、元のCSVは変えません。</p><div class="chk-list">`
    + items.map(i => {
      const ok = addrChecked.has(i.no);
      const cls = 'en-row' + (i.r && !ok ? ' is-need' : '') + (ok || !i.r ? ' is-ok' : '');
      return `<div class="${cls}">
        <div class="who"><b>${escapeHtml(orderLabel(i.no))}</b><br>${escapeHtml(i.name)}</div>
        <div><div class="en-src">〒${escapeHtml(i.zip)}${i.r && i.r.zipAddress ? '　' + escapeHtml(i.r.zipAddress) : ''}</div>
          <input class="jp-in" data-no="${escapeHtml(i.no)}" value="${escapeHtml(i.text)}" enterkeyhint="done" aria-label="お届け先住所">
          ${i.r ? `<div class="warn">${i.r.messages.map(escapeHtml).join('／')}</div>` : '<div class="split">直した住所は郵便番号と合っています</div>'}
          ${ok ? '<span class="badge" style="background:#e3efe8;color:var(--yamato)">確認済み</span>' : ''}
          ${i.edited ? '<span class="badge" style="background:#e6eef5;color:var(--accent)">手で修正</span>' : ''}</div>
        <div class="ops">
          ${i.r && i.r.suggest ? `<button type="button" class="btn btn-primary btn-sm jp-fix" data-no="${escapeHtml(i.no)}" data-v="${escapeHtml(i.r.suggest)}">「${escapeHtml(i.r.suggest)}」に直す</button>` : ''}
          ${i.r ? `<button type="button" class="btn btn-ghost btn-sm jp-ok" data-no="${escapeHtml(i.no)}">${ok ? '確認を外す' : 'このままでOK'}</button>` : ''}
          ${i.edited ? `<button type="button" class="btn btn-ghost btn-sm en-reset" data-no="${escapeHtml(i.no)}">元の住所に戻す</button>` : ''}</div>
      </div>`;
    }).join('') + `</div>`;
}
document.addEventListener('click', e => {
  const t = e.target;
  if (t.classList.contains('jp-fix')) { addrEdits.set(t.dataset.no, t.dataset.v); renderCheckSection(); toast('住所を直しました（CSVにだけ使います）'); }
  else if (t.classList.contains('jp-ok')) {
    const no = t.dataset.no;
    if (addrChecked.has(no)) addrChecked.delete(no); else addrChecked.add(no);
    renderCheckSection();
  }
});
document.addEventListener('change', e => {
  const t = e.target;
  if (t.classList && t.classList.contains('jp-in')) {
    const v = normText(t.value), no = t.dataset.no;
    const cur = addrEdits.has(no) ? addrEdits.get(no) : (getShipTargets().find(x => x.no === no) || {}).addr;
    if (v && v !== cur) addrEdits.set(no, v);
    renderCheckSection();
  }
});
document.addEventListener('keydown', e => {
  const t = e.target;
  if (e.key === 'Enter' && t.classList && t.classList.contains('jp-in') && !e.isComposing) { e.preventDefault(); t.blur(); }
});

function zipsStillLoading() {
  if (!zipPending.size) return false;
  alert('郵便番号から住所を調べています。数秒待ってから、もう一度押してください。');
  return true;
}

/* ---------- 送り状を確認する（英語住所のまとめて確認） ---------- */
// （状態の変数はファイルの先頭で宣言しています）
const TYPE_NAMES = { '0': '宅急便', '8': '宅急便コンパクト', 'A': 'ネコポス', '7': 'ネコポス（ゆうパケット）', '2': 'コレクト', '3': 'クロネコゆうメール', '4': 'タイム', '5': '着払い', '6': '発払い（複数口）', '9': 'コンパクトコレクト' };
function typeName(t) { return TYPE_NAMES[t] || (t ? '種類' + t : '—'); }

function findRowByOrder(rows, oNum) { return rows.find(r => r.some(c => cleanOrderNoNormalized(c) === oNum)); }

// 送り状になる注文の一覧：どのCSVから出るか・住所・送り状種類
function getShipTargets() {
  const yRows = getAllYamatoRows(), sRows = getAllSagawaRows();
  const oki = getOkiSettings(), okiNos = getOkinawaOrderNos();
  const template = yRows.find(r => /^[0-9A-Z]$/.test(String(r[1] || '').trim())) || null;
  const out = [];
  getOrderNosInSheetOrder().forEach(no => {
    const y = findRowByOrder(yRows, no);
    if (y) {
      const yType = String(y[B2.TYPE] || '').trim().toUpperCase();
      out.push({
        no, dest: 'yamato', from: 'yamato', name: normText(y[B2.NAME]), zip: normText(y[B2.ZIP]),
        addr: normText(y[B2.ADDR]), item: normText(y[B2.ITEM1]), type: yType,
        isNekopos: NEKOPOS_TYPES.has(yType),
        hasDate: !!normText(y[B2.DELIV_DATE]) || !!normText(y[B2.TIME])
      });
      return;
    }
    const s = findRowByOrder(sRows, no);
    if (!s) return;
    const toYamato = oki.enabled && okiNos.has(no);
    const sType = toYamato ? (oki.invoiceType !== 'auto' ? oki.invoiceType : (template ? String(template[B2.TYPE]).trim() : '0') || '0') : '';
    out.push({
      no, dest: toYamato ? 'yamato' : 'sagawa', from: 'sagawa', name: normText(s[SG.NAME1]), zip: normText(s[SG.ZIP]),
      addr: normText([s[SG.ADDR1], s[SG.ADDR2], s[SG.ADDR3]].map(v => v || '').join('')), item: normText(s[SG.ITEM1]),
      type: sType,
      isNekopos: NEKOPOS_TYPES.has(sType),
      hasDate: /^\d{8}$/.test(normText(s[SG.DATE])) || (!!normText(s[SG.TIME]) && normText(s[SG.TIME]) !== '00'), oki: toYamato
    });
  });
  return out;
}

// 出力時に送り状種類ごとの制限を適用する
function applyTypeOverride(row, oNum, who, warnLines) {
  const origType = String(row[B2.TYPE] || '').trim().toUpperCase();
  if (NEKOPOS_TYPES.has(origType)) {
    if (typeOverrides.has(oNum) && typeOverrides.get(oNum) !== origType) {
      warnLines.push(`・${who}：ネコポスは送り状種類の変更対象外のため「${typeName(origType)}」のまま維持しました`);
    }
  } else if (typeOverrides.has(oNum)) {
    row[B2.TYPE] = typeOverrides.get(oNum);
  }
  const type = String(row[B2.TYPE] || '').trim().toUpperCase();
  if (NEKOPOS_TYPES.has(type) && (normText(row[B2.DELIV_DATE]) || normText(row[B2.TIME]))) {
    row[B2.DELIV_DATE] = '';
    row[B2.TIME] = '';
    warnLines.push(`・${who}：ネコポスは日時指定できないため、指定日・時間帯を外しました`);
  }
  while (row.length <= B2.DROP_LOC) row.push('');
  if (String(row[B2.DROP_LOC] || '').trim()) {
    row[B2.DROP_LOC] = '';
  }
}

function renderCheckSection() {
  const enB = document.getElementById('enBlock');
  if (!enB) return;
  const targets = getAllOrderRows().length ? getShipTargets() : [];
  const ids = new Set(targets.map(t => t.no));
  [addrEdits, typeOverrides].forEach(m => [...m.keys()].forEach(k => { if (!ids.has(k)) m.delete(k); }));
  [...addrChecked].forEach(k => { if (!ids.has(k)) addrChecked.delete(k); });
  targets.forEach(t => { if (t.isNekopos) typeOverrides.delete(t.no); });
  document.getElementById('checkEmpty').classList.toggle('hidden', targets.length > 0);
  if (isAddrConvertOn()) prefetchZips(targets.filter(t => t.addr && !hasJapanese(t.addr)).map(t => zip7Of(t.zip)));
  renderEnBlock(enB, targets);
  const jpB = document.getElementById('jpBlock');
  if (jpB) renderJpBlock(jpB, targets);
}

function enItems(targets) {
  const on = isAddrConvertOn();
  return targets.filter(t => t.addr && !hasJapanese(t.addr)).map(t => {
    const loc = on ? convertAddr(t.addr, t.zip) : { text: t.addr, changed: false, warn: '' };
    const text = addrEdits.has(t.no) ? addrEdits.get(t.no) : loc.text;
    const limits = t.dest === 'yamato' ? [64, 32, 50, 50] : [32, 32, 32];
    const split = fitAddressFields(text, limits);
    const stillEn = !hasJapanese(text);
    const need = !addrChecked.has(t.no) && (!!loc.warn || stillEn || split.overflow);
    return { ...t, loc, text, split, need, edited: addrEdits.has(t.no) };
  });
}

function renderEnBlock(box, targets) {
  const items = enItems(targets);
  box.classList.toggle('hidden', !items.length);
  if (!items.length) { box.innerHTML = ''; return; }
  const need = items.filter(i => i.need).length, done = items.filter(i => addrChecked.has(i.no)).length;
  let html = `<div class="chk-head"><h3>英語住所 ${items.length}件</h3>`
    + (need ? `<span class="badge badge-okinawa">要確認 ${need}件</span>` : '')
    + (zipPending.size ? `<span class="chk-note">郵便番号から住所を調べています…</span>` : '')
    + `<span class="chk-note">確認済み ${done}／${items.length}</span><span class="spacer"></span>`
    + `<button type="button" class="btn btn-ghost btn-sm" id="enToggle">${enOpen ? '一覧を閉じる' : 'まとめて確認する'}</button></div>`;
  if (enOpen) {
    html += `<p class="chk-note">住所欄を直して Enter で次へ進みます。英語のまま入れても、郵便番号から町名まで日本語にし直します。直した内容はCSVにだけ使い、元のCSVは変えません。</p><div class="chk-list">`
      + items.map(i => {
        const z7 = zip7Of(i.zip), zc = zipTownCache.get(z7), info = lookupZip(i.zip);
        const hint = zc ? `〒${i.zip} ${zc.pref}${zc.city}${zc.towns.map(x => x.town).filter(t => t && !/以下/.test(t)).slice(0, 3).join('・')}`
          : zipPending.has(z7) ? `〒${i.zip} 調べています…`
          : info ? `〒${i.zip} ${info.pref}${info.city}` : `〒${i.zip}（郵便番号から住所が見つかりません）`;
        const f = i.split.fields;
        const split = i.dest === 'yamato'
          ? `ヤマト${i.oki ? '（沖縄・佐川から書き換え）' : ''}：${escapeHtml(f[0])}${f[1] ? ' ／ 建物名欄：' + escapeHtml(f[1]) : ''}${f[2] ? ' ／ 会社名欄：' + escapeHtml(f.slice(2).filter(Boolean).join(' ')) : ''}`
          : `佐川：${f.filter(Boolean).map(escapeHtml).join(' ／ ')}`;
        const warns = [i.loc.warn, !hasJapanese(i.text) ? '日本語になっていません' : '', i.split.overflow ? '住所が長く、末尾が入りきりません' : ''].filter(Boolean);
        const cls = 'en-row' + (i.need ? ' is-need' : '') + (addrChecked.has(i.no) ? ' is-ok' : '');
        return `<div class="${cls}" data-no="${escapeHtml(i.no)}">
          <div class="who"><b>${escapeHtml(orderLabel(i.no))}</b><br>${escapeHtml(i.name)}</div>
          <div><div class="en-src">元：${escapeHtml(i.addr)}</div><div class="en-src">${escapeHtml(hint)}</div>
            <input class="en-in" data-no="${escapeHtml(i.no)}" value="${escapeHtml(i.text)}" enterkeyhint="next" aria-label="お届け先住所">
            <div class="split${i.split.overflow ? ' over' : ''}">${split}</div>
            ${warns.length ? `<div class="warn">${warns.map(escapeHtml).join('／')}</div>` : ''}
            ${addrChecked.has(i.no) ? '<span class="badge" style="background:#e3efe8;color:var(--yamato)">確認済み</span>' : ''}
            ${i.edited ? '<span class="badge" style="background:#e6eef5;color:var(--accent)">手で修正</span>' : ''}</div>
          <div class="ops"><button type="button" class="btn ${addrChecked.has(i.no) ? 'btn-ghost' : 'btn-primary'} btn-sm en-ok" data-no="${escapeHtml(i.no)}">${addrChecked.has(i.no) ? '確認を外す' : 'OK'}</button>
            ${i.edited ? `<button type="button" class="btn btn-ghost btn-sm en-reset" data-no="${escapeHtml(i.no)}">自動変換に戻す</button>` : ''}</div>
        </div>`;
      }).join('') + `</div>`;
  }
  box.innerHTML = html;
}
function enFocus(no) {
  const el = no && document.querySelector(`#enBlock .en-in[data-no="${CSS.escape(no)}"]`);
  if (el) {
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
    el.scrollIntoView({ block: 'nearest' });
  }
}
function enNext(no) {
  const nos = enItems(getShipTargets()).map(i => i.no), k = nos.indexOf(no);
  return nos.slice(k + 1).find(n => !addrChecked.has(n)) || nos.find(n => !addrChecked.has(n)) || null;
}
function enApply(no, value, markChecked) {
  const t = getShipTargets().find(x => x.no === no);
  if (!t) return;
  let v = normText(value);
  const cur = enItems([t])[0];
  if (v && v !== cur.text) {
    if (!hasJapanese(v)) v = convertAddr(v, t.zip).text;
    addrEdits.set(no, v);
  }
  if (markChecked) addrChecked.add(no);
  renderCheckSection();
}

if (!window.__enBlockBound) {
  window.__enBlockBound = true;
  document.addEventListener('click', e => {
    const t = e.target;
    if (t.id === 'enToggle') {
      enOpen = !enOpen;
      renderCheckSection();
      if (enOpen) {
        const f = enItems(getShipTargets()).find(i => i.need);
        enFocus(f && f.no);
      }
      return;
    }
    const row = t.closest('.en-row');
    if (!row) return;
    const no = row.dataset.no;
    if (t.classList.contains('en-ok')) {
      if (addrChecked.has(no)) {
        addrChecked.delete(no);
        renderCheckSection();
        return;
      }
      const inp = row.querySelector('.en-in');
      enApply(no, inp ? inp.value : '', true);
      const nextNo = enNext(no);
      if (nextNo) enFocus(nextNo);
      else toast('英語住所の確認がすべて完了しました');
    } else if (t.classList.contains('en-reset')) {
      addrEdits.delete(no);
      addrChecked.delete(no);
      renderCheckSection();
      enFocus(no);
      toast('自動変換に戻しました');
    }
  });
  document.addEventListener('keydown', e => {
    const t = e.target;
    if (e.key === 'Enter' && t.classList && t.classList.contains('en-in') && !e.isComposing) {
      e.preventDefault();
      const no = t.dataset.no;
      enApply(no, t.value, true);
      const nextNo = enNext(no);
      if (nextNo) enFocus(nextNo);
      else toast('英語住所の確認がすべて完了しました');
    }
  });
  document.addEventListener('change', e => {
    const t = e.target;
    if (t.classList && t.classList.contains('en-in')) enApply(t.dataset.no, t.value, false);
  });
}

function sagawaDataHeader() {
  const f = uploadedFiles.find(item => item.type === 'sagawa');
  return f ? f.header : [];
}

/* ---------- 検品シートのQR（スマホで読むと梱包チェックページが開く） ----------
   QRの中身： pack.html#o=受注番号&i=バーコード*数量,バーコード*数量,…
   バーコードは商品マスタのバーコード（＝zaicoのバーコード欄＝商品に貼ってあるシール）。
   セット品は中身に分解し、入数（multiplier）も掛ける。マスタ未登録・バーコードなしは「!SKU*数量」で入れる */
async function getMasterMapCached() {
  if (masterMapCache) return masterMapCache;
  return loadMasterMap();
}
// おまけ扱いにする商品名のキーワード（必要に応じて足してください）
const PACK_OMAKE_RE = /おまけ|オマケ|ノベルティ|特典|プレゼント|サンプル|試供品|同梱|チラシ|ステッカー/;
/* ピック数算出の画面やzaicoの在庫一覧から、マスタ未登録の商品のバーコードを拾うためのヒント
   （zaico送信と同じバーコードをQRにも入れる。商品マスタに保存する前・zaico送信の前に印刷しても照合できるように）
   Firestoreは読まない（zaicoの在庫一覧は、画面で読み込み済みのもの／端末に保存してあるものだけ使う） */
function buildPackHints() {
  const hints = new Map();   // SKU → { barcode, multiplier }
  if (!zaicoInvLoadedAt) readZaicoInvCache();
  const zcodes = (zaicoInvLoadedAt && zaicoInv.length) ? new Set(zaicoInv.map(x => x.code).filter(Boolean)) : null;
  const zById = zcodes ? new Map(zaicoInv.map(x => [String(x.id), x])) : null;
  if (pickGroups.length && !pickStale) {
    try { syncInputs(); } catch (e) { console.warn(e); }   // 画面で打ち込んだだけ（未保存）のバーコードも使う
    pickGroups.forEach(g => g.skus.forEach(s => {
      if (s.fromSet || !s.skuCode) return;
      const bc = String(s.barcode || '').trim();
      // マスタ登録済みのバーコードはそのまま。未登録で名前から拾っただけのものは、zaicoにあるときだけ使う
      if (!bc) return;
      if (s.status !== 'REGISTERED' && zcodes && !zcodes.has(bc)) return;
      if (s.status !== 'REGISTERED' && !zcodes && bc === s.extractedBarcode) return;
      hints.set(s.skuCode, { barcode: bc, multiplier: Number(s.multiplier) || 1 });
    }));
  }
  return { hints, zcodes, zById, changed: [] };
}
/* zaicoでコード（バーコード欄）が変わった商品：マスタの古いバーコードがzaicoにないときは、
   マスタに覚えているzaicoの商品IDから、今のzaicoのコードを使う（商品に貼ってあるシールに合わせる） */
function currentZaicoCode(bc, zaicoItemId, packHints, name) {
  bc = String(bc || '').trim();
  if (!packHints || !packHints.zcodes) return bc;
  if (bc && packHints.zcodes.has(bc)) return bc;
  const x = zaicoItemId ? packHints.zById.get(String(zaicoItemId)) : null;
  if (x && x.code && x.code !== bc) {
    if (bc) packHints.changed.push({ name: name || x.title, from: bc, to: x.code });
    return x.code;
  }
  return bc;
}
function buildPackItems(rows, masterMap, packHints = null) {
  const { skuItems } = buildSkuItems(rows);   // セットの親行（子行があるもの）は除く
  const hints = packHints ? packHints.hints : new Map();
  const zcodes = packHints ? packHints.zcodes : null;
  // kind: ''＝バーコードで照合 / 'nobc'＝マスタにあるがバーコードなし（おまけ等）/ 'unreg'＝マスタ未登録
  // nobc・unreg はスマホで「目視で確認」するので、商品名も一緒に入れる
  const items = new Map();
  const add = (code, qty, kind, name, setCode = '', setQty = 0, setName = '') => {
    const k = kind + '|' + code;
    if (items.has(k)) {
      items.get(k).qty += qty;
      if (setCode) {
        items.get(k).setQty = (Number(items.get(k).setQty) || 0) + setQty;
      }
    } else {
      items.set(k, { code, qty, kind, name: kind ? String(name || '') : '', setCode, setQty, setName });
    }
  };
  skuItems.forEach(s => {
    const m = s.skuCode ? masterMap.get(s.skuCode) : null;
    if (m && m.isSet && Array.isArray(m.components) && m.components.length) {
      const setName = (m.productName || m.product_name || s.csvName || s.skuCode || '').trim();
      m.components.forEach(c => {
        const bc = currentZaicoCode(c.barcode, c.zaicoItemId, packHints, c.productName);
        const q = s.orderQty * (Number(c.qty) || 1);
        if (bc) add(bc, q, '', '', s.skuCode || s.csvName, s.orderQty, setName);
        else add(c.productName || s.skuCode || s.csvName, q, 'nobc', c.productName || s.csvName, s.skuCode || s.csvName, s.orderQty, setName);
      });
      return;
    }
    const h = s.skuCode ? hints.get(s.skuCode) : null;
    const masterBc = m && m.barcode ? String(m.barcode).trim() : '';
    // 商品名の最後の語（zaico送信でも使うバーコード）が、zaicoに実在するときは照合に使う
    const ex = String(s.extractedBarcode || '').trim();
    const exBc = (ex && zcodes && zcodes.has(ex)) ? ex : '';
    const bc = currentZaicoCode((h && h.barcode) || masterBc || exBc, m && m.zaicoItemId, packHints, (m && (m.productName || m.product_name)) || s.csvName);
    const q = s.orderQty * ((h && h.barcode) ? h.multiplier : (m ? (Number(m.multiplier) || 1) : 1));
    if (bc) add(bc, q, '');
    else {
      // マスタにない行でも、名前がおまけっぽいものは「マスタ未登録」ではなく「バーコードなし（おまけ等）」として出す
      const nm = (m && (m.productName || m.product_name)) || s.csvName;
      const isOmake = PACK_OMAKE_RE.test(String(s.csvName || '') + ' ' + String(nm || ''));
      add(s.skuCode || s.csvName, q, (m || isOmake) ? 'nobc' : 'unreg', nm);
    }
  });
  return [...items.values()];
}
/* QRの1商品の書き方：
   バーコードで照合 → コード*数量
   おまけ等（バーコードなし） → ?コード:商品名*数量
   マスタ未登録 → !コード:商品名*数量   （商品名はQRが細かくなりすぎないよう12文字まで） */
/* この注文の指定資材（商品マスタの「資材」）
   1つの注文に資材がいくつかあるときは、いちばん大きい資材を1つだけ使う（セット品・複数購入も同じ）
   大きさは資材マスタの「大きさ」で決める。大きさが入っていない資材があるときは、選べないので全部出す（「+」でつなぐ） */
function packMaterialsOf(rows, masterMap) {
  const set = new Set();
  rows.forEach(r => {
    const sku = r[COL.SKU] !== undefined ? String(r[COL.SKU]).trim() : '';
    const m = sku ? masterMap.get(sku) : null;
    if (m && m.material) set.add(String(m.material).trim());
  });
  const list = [...set].filter(Boolean);
  if (list.length <= 1) return list;
  if (list.some(n => !packMaterialSize[n])) return list;
  return [list.reduce((a, b) => packMaterialSize[b] > packMaterialSize[a] ? b : a)];
}
// この注文のSKU（梱包くんで資材を直すとき用）。QRが細かくなりすぎないよう、合わせて160文字まで
function packSkusOf(rows) {
  const list = [...new Set(rows.map(r => r[COL.SKU] !== undefined ? String(r[COL.SKU]).trim() : '').filter(Boolean))];
  const enc = list.map(encodeURIComponent).join(',');
  return enc.length <= 160 ? list : [];
}
const PACK_QR_MAX_LEN = 120;   // SKUの一覧（k=）を入れてもよいQRの長さ（文字数）
function packQrDataUrl(orderNo, items, mats, skus) {
  if (typeof qrcode !== 'function') return '';
  const enc = encodeURIComponent;
  const encodeItem = x => {
    const pre = x.kind === 'nobc' ? '?' : x.kind === 'unreg' ? '!' : '';
    const nm = x.kind ? ':' + enc(String(x.name || '').replace(/\s+/g, ' ').trim().slice(0, 12)) : '';
    return pre + enc(String(x.code).slice(0, 40)) + nm + '*' + x.qty;
  };
  const list = items.map(encodeItem).join(',');
  // この注文のSKU（k=）は梱包くんの「資材を直す」にしか使わないので、QRが細かくなりすぎるときは入れない
  //   （QRは19mm角で印刷するため、長いと1マスが小さくなって読めなくなる。120文字まで＝1マス約0.4mm以上）
  const base = `${PACK_URL}#o=${enc(String(orderNo).trim())}&i=${list}`;
  const matPart = mats && mats.length ? '&m=' + enc(mats.join('+')) : '';
  const withK = skus && skus.length ? base + '&k=' + skus.map(enc).join(',') + matPart : '';
  let url = withK && withK.length <= PACK_QR_MAX_LEN ? withK : base + matPart;

  // セット品の構成部品が多く、i=が長すぎるときはセット本体を1項目に畳む。
  // 構成部品ごとのバーコード照合が使える通常時は展開表示を維持する。
  if (url.length > PACK_QR_MAX_LEN) {
    const compactItems = [];
    const setEntries = new Map();
    items.forEach(x => {
      if (x.setCode) {
        const setQty = Math.max(
          Number(x.setQty) || 0,
          setEntries.has(x.setCode) ? Number(setEntries.get(x.setCode).qty) || 0 : 0
        );
        setEntries.set(x.setCode, {
          code: x.setCode,
          qty: setQty,
          kind: 'nobc',
          name: x.setName || x.setCode
        });
      } else {
        compactItems.push(x);
      }
    });
    setEntries.forEach(x => compactItems.push(x));
    const compactList = compactItems.map(encodeItem).join(',');
    const compactBase = `${PACK_URL}#o=${enc(String(orderNo).trim())}&i=${compactList}`;
    const compactWithK = skus && skus.length ? compactBase + '&k=' + skus.map(enc).join(',') + matPart : '';
    const compactUrl = compactWithK && compactWithK.length <= PACK_QR_MAX_LEN ? compactWithK : compactBase + matPart;
    if (compactList !== list && compactUrl.length < url.length) url = compactUrl;
  }
  try {
    const qr = qrcode(0, 'M');   // 0 = 中身の長さに合わせて自動
    qr.addData(url, 'Byte');
    qr.make();
    return qr.createDataURL(4, 0);
  } catch (e) { console.warn('QRを作れませんでした', orderNo, e); return ''; }
}

/* ---------- 検品シート ---------- */
// 印刷用のタブの中で「このまま印刷する／やめる」を聞く
// （元の画面で confirm を出すと、印刷用のタブが前に出ているため、ブラウザが自動で「キャンセル」にして閉じてしまう）
function askInPrintWin(win, msg){
  return new Promise(resolve => {
    try {
      const d = win.document;
      d.open();
      d.write('<html><head><meta charset="utf-8"><title>確認</title></head><body style="font-family:sans-serif;padding:20px;max-width:720px">'
        + '<p style="font-weight:700;font-size:16px;margin:0 0 10px">印刷の前に確認してください</p>'
        + '<pre style="white-space:pre-wrap;font-family:inherit;font-size:14px;background:#fff8e8;border:1px solid #e0c48a;border-radius:8px;padding:12px">' + escapeHtml(msg) + '</pre>'
        + '<div style="display:flex;gap:10px;margin-top:14px"><button id="ok" style="padding:10px 18px;font-size:15px;font-weight:700">このまま印刷する</button><button id="ng" style="padding:10px 18px;font-size:15px">やめる</button></div></body></html>');
      d.close();
      d.getElementById('ok').onclick = () => { d.body.innerHTML = '<p style="padding:20px">検品シートを作っています…</p>'; resolve(true); };
      d.getElementById('ng').onclick = () => resolve(false);
      win.focus();
    } catch (e) { resolve(confirm(msg + '\n\nこのまま印刷しますか？')); }
  });
}
window.openPrintPreview = () => withActionLock('printBtn', '検品シート作成中…', async () => {
  const printWin = window.open('', '_blank');
  if (!printWin) { alert('印刷用のウィンドウを開けませんでした。ポップアップを許可してください。'); return; }
  if (!await safeEnsureStockAllocation()) { printWin.close(); return; }
  const allOrders = getAllOrderRows().filter(r => !isOrderExcluded(r[COL.ORDER]));
  if (!allOrders.length) { alert('受注データがありません。'); printWin.close(); return; }

  printWin.document.write('<p style="font-family:sans-serif;padding:20px;">検品シートを作っています…</p>');
  let masterMap = new Map();
  try { masterMap = await getMasterMapCached(); }
  catch (e) { console.warn(e); toast('商品マスタを読めなかったため、QRは「マスタ未登録」扱いで作ります'); }
  // コードが変わった商品に合わせるため、zaicoの在庫の写しを読む（数件の読み取りのみ。5秒で諦めて手元の一覧を使う）
  try { await Promise.race([loadZaicoInventories(), new Promise(r => setTimeout(r, 5000))]); } catch (e) { console.warn('zaicoの在庫一覧を読めませんでした', e); }
  const packHints = buildPackHints();
  // 資材の大きさ（いちばん大きい資材を選ぶため。読み込み済みなら読まない）
  try { await loadPackMaterials(); } catch (e) { console.warn(e); }

  const todayStr = new Date().toLocaleDateString();
  const koBanIdx = COL.KOBAN;
  const orderGroupMap = new Map();

  allOrders.forEach(r => {
    const orderNo = r[COL.ORDER] !== undefined ? r[COL.ORDER] : '';
    const normalizedNo = cleanOrderNoNormalized(orderNo);
    if (!normalizedNo) return;
    const koBanVal = r[koBanIdx] !== undefined ? String(r[koBanIdx]).trim() : '';
    if (!orderGroupMap.has(normalizedNo)) {
      orderGroupMap.set(normalizedNo, { orderNo, shop: r[COL.SHOP] || '', name: r[COL.NAME] || '', rows: [] });
    }
    const group = orderGroupMap.get(normalizedNo);
    const orderDateMs = getOrderDateMs(r);
    if (orderDateMs != null && (group.orderDateMs == null || orderDateMs < group.orderDateMs)) group.orderDateMs = orderDateMs;
    if (!group.orderDateText) {
      const orderDateText = getOrderDateText(r);
      if (orderDateText) group.orderDateText = orderDateText;
    }
    if (koBanVal.endsWith('-0') || koBanVal === '0' || group.rows.length === 0) {
      if (r[COL.SHOP]) group.shop = r[COL.SHOP];
      if (r[COL.NAME]) group.name = r[COL.NAME];
    }
    group.rows.push(r);
  });

  // 標準順（配送会社→配送種別→梱包サイズ→ピック数）またはメモ1欄順で並べる
  const kindMap = getOrderKindMap();
  const shipTypeMap = getOrderShipTypeMap();
  const groups = Array.from(orderGroupMap.values());
  groups.forEach((g, i) => {
    const no = cleanOrderNoNormalized(g.orderNo);
    g.rows.sort((ra, rb) => compareRowsForPick(ra, rb, masterMap));
    g.shelfKeys = [...new Set(g.rows.flatMap(r => getShelfKeysForRow(r, masterMap)))]
      .sort((a, b) => compareShelfText(a, b));
    g.pickRank = ordersPickRank(g.rows, masterMap);
    g.kind = kindMap.get(no) || 'other';
    g.shipType = shipTypeMap.get(no) || '';
    g.memo = getOrderMemo(g.rows);
    g.multiSku = hasMultipleSkus(g.rows);
    g.originalIndex = i;
  });
  groups.sort(compareOrders);
  // 「1/5」の数え方：ショップごとにネコポスと通常配送をまたいで連番にする
  const shopTotals = new Map();
  groups.forEach(g => { const k = String(g.shop || '').trim(); shopTotals.set(k, (shopTotals.get(k) || 0) + 1); });
  const shopSeen = new Map();

  // QRの中身を先に作り、バーコードで照合できない（マスタ未登録の）商品があれば印刷前に知らせる
  groups.forEach(g => { g.packItems = buildPackItems(g.rows, masterMap, packHints); g.mats = packMaterialsOf(g.rows, masterMap); });
  // 梱包くんの「残り○件」用に、今日印刷した注文を packProgress/{日付} に足す（書き込み1回）
  try {
    const pk = v => String(v || '').normalize('NFKC').replace(/[\s　\-‐－−ー―]/g, '').toUpperCase();
    const d0 = new Date(), day = `${d0.getFullYear()}-${String(d0.getMonth() + 1).padStart(2, '0')}-${String(d0.getDate()).padStart(2, '0')}`;
    const plan = {}; groups.forEach(g => {
      const k = pk(g.orderNo);
      if (k) plan[k] = {
        orderNo: String(g.orderNo).trim(),
        shop: String(g.shop || '').trim().slice(0, 40),
        orderDateMs: g.orderDateMs != null ? g.orderDateMs : null,
        orderDateText: g.orderDateText || '',
        codes: [...new Set(g.packItems.map(x => String(x.code || '')).filter(Boolean).map(loose))]
      };
    });
    if (Object.keys(plan).length) setDoc(doc(db, 'packProgress', day), { date: day, plan, updatedAt: d0.toISOString() }, { merge: true }).catch(e => console.warn('packProgress', e));
  } catch (e) { console.warn('packProgress', e); }
  const unregNames = [...new Set(groups.flatMap(g => g.packItems.filter(x => x.kind === 'unreg').map(x => x.name || x.code)))];
  // コードが変わった商品（QRは今のzaicoのコードで作った）と、zaicoに見つからないバーコード
  const changedTxt = [...new Map(packHints.changed.map(c => [c.from + '>' + c.to, c])).values()]
    .map(c => `・${c.name}：${c.from} → ${c.to}`);
  const notInZaico = packHints.zcodes ? [...new Set(groups.flatMap(g => g.packItems.filter(x => !x.kind && !packHints.zcodes.has(String(x.code))).map(x => x.code)))] : [];
  if (changedTxt.length || notInZaico.length) {
    const msg = [
      changedTxt.length ? `【zaicoでコードが変わっていた商品】QRは今のzaicoのコードで作りました。商品マスタのバーコードも直しておくと、zaico送信もずれません。\n${changedTxt.slice(0, 10).join('\n')}${changedTxt.length > 10 ? `\n…ほか ${changedTxt.length - 10} 件` : ''}` : '',
      notInZaico.length ? `【zaicoの在庫一覧に見つからないバーコード】梱包くんで照合できない可能性があります。zaicoで今のコードを確認し、商品マスタを直してください。\n${notInZaico.slice(0, 10).map(c => '・' + c).join('\n')}${notInZaico.length > 10 ? `\n…ほか ${notInZaico.length - 10} 件` : ''}` : ''
    ].filter(Boolean).join('\n\n');
    if (!(await askInPrintWin(printWin, msg))) { printWin.close(); return; }
  }
  if (unregNames.length) {
    const list = unregNames.slice(0, 15).map(n => '・' + n).join('\n') + (unregNames.length > 15 ? `\n…ほか ${unregNames.length - 15} 件` : '');
    toast(`商品マスタにない ${unregNames.length} 商品は目視確認で出力します`);
    console.info(`商品マスタ未登録（目視確認）:\n${list}`);
  }

  const htmlPages = [];
  groups.forEach((group) => {
    const shopKey = String(group.shop || '').trim();
    const shopNo = (shopSeen.get(shopKey) || 0) + 1;
    shopSeen.set(shopKey, shopNo);
    const shopCountLabel = `${shopNo}/${shopTotals.get(shopKey)}`;
    let itemRowsHtml = '', totalQty = 0;
    // セット品の親行（同じ受注に子行 N-1, N-2… がある N-0 行）は合計数量に入れない
    const setParents = new Set();
    group.rows.forEach(r => { const k = parseKoban(r[koBanIdx]); if (k && k.sub !== '0') setParents.add(k.main); });
    group.rows.forEach(mRow => {
      const koBan = mRow[koBanIdx] !== undefined ? String(mRow[koBanIdx]).trim() : '';
      const itemCode = mRow[COL.SKU] !== undefined ? mRow[COL.SKU] : '';
      const itemName = mRow[COL.ITEM] !== undefined ? mRow[COL.ITEM] : '';
      const qtyRaw = mRow[COL.QTY] !== undefined && String(mRow[COL.QTY]).trim() !== '' ? String(mRow[COL.QTY]).trim() : '1';
      const kb = parseKoban(koBan);
      const isSetParent = !!(kb && kb.sub === '0' && setParents.has(kb.main));
      // 数量2以上は黒地に白抜きの大きな数字で目立たせる（白黒印刷でもわかるように）
      const isMulti = (Number(qtyRaw) || 0) >= 2;
      const qtyNum = isMulti ? `<span style="display:inline-block;min-width:22px;padding:1px 5px;background:#000;color:#fff;border-radius:4px;font-size:15pt;font-weight:900;line-height:1.2;">${escapeHtml(qtyRaw)}</span><br><span style="font-size:7pt;font-weight:bold;">個数注意</span>` : escapeHtml(qtyRaw);
      const qty = isSetParent ? `<span style="font-size:8pt;font-weight:normal;color:#666;">セット</span><br>${qtyNum}` : qtyNum;
      if (!isSetParent) totalQty += Number(qtyRaw) || 0;
      const isChild = koBan && !koBan.endsWith('-0') && koBan !== '0';
      itemRowsHtml += `
        <tr style="border-bottom: 1px solid #ddd; background:${isChild ? '#fafbfc' : '#ffffff'};">
          <td style="text-align:center; padding:4px;"><div style="width:14px;height:14px;border:1.5px solid #333;margin:0 auto;"></div></td>
          <td style="padding:4px; ${isChild ? 'padding-left:12px; font-size:9.5pt;' : 'font-weight:bold; font-size:10pt;'}">
            ${isChild ? '└ ' : ''}${escapeHtml(itemName)}<br><span style="font-size:7.5pt; color:#666;">${escapeHtml(itemCode)} ${koBan ? '(' + escapeHtml(koBan) + ')' : ''}</span>
          </td>
          <td style="text-align:center; font-weight:bold; font-size:11pt; padding:4px;">${qty}</td>
        </tr>`;
    });

    const qrSrc = packQrDataUrl(group.orderNo, group.packItems, group.mats, packSkusOf(group.rows));
    const qrCell = qrSrc
      ? `<td style="width:21mm;padding-left:4px;text-align:center;vertical-align:top;"><img src="${qrSrc}" style="width:19mm;height:19mm;image-rendering:pixelated;display:block;margin:0 auto;"><div style="font-size:6pt;line-height:1.1;margin-top:1px;">スマホで読んで<br>梱包チェック</div></td>`
      : '';

    htmlPages.push(`
    <div class="page" style="width:94mm;height:144mm;padding:3mm;box-sizing:border-box;page-break-after:always;font-family:sans-serif;background:#fff;overflow:hidden;">
      <div style="font-size:13pt;font-weight:bold;border-bottom:2px solid #333;padding-bottom:2px;margin-bottom:6px;display:flex;justify-content:space-between;align-items:flex-end;">
        <span>出荷検品シート${group.kind === 'nekopos' ? '<span class="sheet-kind" style="font-size:8.5pt;font-weight:bold;color:#fff;background:#d35400;padding:1px 6px;border-radius:3px;margin-left:6px;">ネコポス</span>' : group.kind === 'frozen' ? '<span class="sheet-kind" style="font-size:8.5pt;font-weight:bold;color:#fff;background:#2874a6;padding:1px 6px;border-radius:3px;margin-left:6px;">冷凍</span>' : '<span class="sheet-kind" style="font-size:8.5pt;font-weight:bold;color:#fff;background:#5d6b77;padding:1px 6px;border-radius:3px;margin-left:6px;">通常配送</span>'}</span><span style="font-size:9pt;font-weight:normal;">合計数量: ${totalQty}</span>
      </div>
      <table style="width:100%;margin-bottom:6px;"><tr><td style="font-size:11.5pt;font-weight:bold;border-bottom:2px solid #333;padding-bottom:2px;">${escapeHtml(group.name) || '（宛名なし）'} 様</td><td style="text-align:right;font-weight:bold;font-size:10.5pt;color:#c0392b;">${escapeHtml(group.shop) || '（ショップなし）'}<br><span style="font-size:8.5pt;color:#333;font-weight:normal;">このショップの ${shopCountLabel}</span></td>${qrCell}</tr></table>
      <table style="width:100%;border-collapse:collapse;margin-bottom:6px;background:#f8f9fa;border:1px solid #ccc;"><tr><td style="padding:3px 5px;font-size:8.5pt;"><b>受注番号:</b> ${escapeHtml(group.orderNo)}</td><td style="padding:3px 5px;font-size:8.5pt;text-align:right;"><b>受注日時:</b> ${escapeHtml(formatOrderDateShort(group.orderDateText, group.orderDateMs))}</td></tr><tr><td colspan="2" style="padding:3px 5px;font-size:8.5pt;text-align:right;"><b>発行日:</b> ${todayStr}</td></tr></table>
      ${group.mats.length ? `<div style="margin-bottom:6px;padding:3px 6px;border:2px solid #000;border-radius:4px;font-size:11pt;font-weight:900;">📦 資材：${group.mats.map(escapeHtml).join(' ＋ ')}</div>` : ''}
      <table style="width:100%;border-collapse:collapse;">
        <thead><tr style="background:#2c3e50;color:#fff;font-size:9pt;"><th style="width:12%;padding:4px;text-align:center;">確認</th><th style="width:73%;padding:4px;text-align:left;">商品名 / コード</th><th style="width:15%;padding:4px;text-align:center;">数量</th></tr></thead>
        <tbody>${itemRowsHtml}</tbody>
      </table>
    </div>`);
  });

  printWin.document.open();
  printWin.document.write(`<html><head><title>出荷検品シート</title><style>@page { size: 100mm 150mm; margin: 0; } body { margin: 0; background: #eee; -webkit-print-color-adjust: exact; print-color-adjust: exact; }</style></head><body>${htmlPages.join('')}<script>window.onload = function() { setTimeout(() => window.print(), 400); };<\/script></body></html>`);
  printWin.document.close();
});

/* ---------- 資材マスタ（settings/pack_materials：資材マスタの画面 materials.html で登録） ----------
   商品マスタの「資材」欄の選択肢に使う。商品マスタを開いたときに1回だけ読む */
let packMaterialsCache = null;
let packMaterialSize = {};   // 資材名 → 大きさの順番（資材マスタの「大きさ」。数字が大きいほど大きい資材）
async function loadPackMaterials(force) {
  if (packMaterialsCache && !force) return packMaterialsCache;
  try {
    const d = await getDoc(doc(db, 'settings', 'pack_materials'));
    const items = (d.exists() && d.data().items) || {};
    packMaterialsCache = Object.keys(items);
    packMaterialSize = {};
    Object.entries(items).forEach(([n, v]) => { const s = Number(v && v.size); if (s > 0) packMaterialSize[n] = s; });
  } catch (e) { console.warn('資材マスタを読めませんでした', e); packMaterialsCache = packMaterialsCache || []; }
  return packMaterialsCache;
}
function materialSelectHtml(id, cur) {
  const list = [...(packMaterialsCache || [])];
  if (cur && !list.includes(cur)) list.push(cur);   // 資材マスタから消した資材でも、今の値は残して見せる
  return `<select id="${id}" style="width:100%"><option value="">（指定なし）</option>${list.map(n => `<option value="${escapeHtml(n)}"${n === cur ? ' selected' : ''}>${escapeHtml(n)}${(packMaterialsCache || []).includes(n) ? '' : '（資材マスタにない）'}</option>`).join('')}</select>`;
}

/* ---------- ストアと棚の設定（新商品の棚番を自動で振る） ----------
   settings/shelf_stores に { stores: [{ name, code, floor, shelves, pickOrder }] } で保存。
   自動で振るのは棚まで：ストア記号-地上(1F)/地下の部屋(BF1〜BF9)-棚(2桁)　例：RS-BF3-03
   段と並び順（-T02-5 など）は、あとで手で付け足す。
   棚が複数あるときは、今そのストアの商品がいちばん後ろの棚に入っている棚（まだなければ1つ目の棚）。
   pickOrder：ピックの順番（小さいほど先）。空欄は 50 として扱い、ストア記号のない棚番も 50。
   同じ番号どうしは、これまでどおり棚番の順 */
const PICK_ORDER_DEFAULT = 50;
let shelfStores = [];
let shelfStoresLoaded = false;
async function loadShelfStores(force) {
  if (shelfStoresLoaded && !force) return shelfStores;
  try {
    const d = await getDoc(doc(db, 'settings', 'shelf_stores'));
    shelfStores = ((d.exists() && d.data().stores) || []).map(normShelfStore);
    shelfStoresLoaded = true;
  } catch (e) { console.warn('ストア設定を読めませんでした', e); }
  return shelfStores;
}
// 地下は部屋ごとに分ける（BF1・BF2はmedi、BF3はそれ以外。4つ目からは増えた部屋）。部屋を分ける前の「地下」は地下3として読む
const FLOORS = ['地上', ...Array.from({ length: 9 }, (_, i) => '地下' + (i + 1))];
const normFloor = f => f === '地下' ? '地下3' : FLOORS.includes(f) ? f : '地上';
// 部屋番号のない前の棚番（RS-BF-03）を、今の書き方（RS-BF3-03）にして比べる
const roomShelf = v => String(v || '').replace(/(^|-)BF(?=-)/, '$1BF3');
function normShelfStore(s) {
  return {
    name: String(s.name || '').trim(),
    code: toHalf(String(s.code || '')).trim().toUpperCase(),
    floor: normFloor(s.floor),
    shelves: toHalf(String(s.shelves || '')).trim(),
    // 前の版の「ピック順を最後に」（pickLast）は 99 として読む
    pickOrder: /^\d+$/.test(toHalf(String(s.pickOrder ?? '')).trim()) ? Number(toHalf(String(s.pickOrder)).trim()) : (s.pickLast ? 99 : '')
  };
}
const floorMark = f => { const m = normFloor(f).match(/^地下(\d)$/); return m ? 'BF' + m[1] : '1F'; };
const pad2 = v => /^\d+$/.test(String(v)) ? String(Number(v)).padStart(2, '0') : String(v).toUpperCase();
const shelfListOf = s => String(s.shelves || '').split(/[,、，\s]+/).map(x => x.trim()).filter(Boolean);
const shelfPrefixOf = s => `${s.code}-${floorMark(s.floor)}-`;
// 棚番のピック順（ストア記号で始まる棚番は、そのストアのピック順。それ以外は 50）
function shelfPickRank(shelf) {
  const v = toHalf(String(shelf || '')).trim().toUpperCase();
  if (!v) return PICK_ORDER_DEFAULT;
  const s = shelfStores.find(x => x.code && v.startsWith(x.code + '-'));
  return s && s.pickOrder !== '' ? s.pickOrder : PICK_ORDER_DEFAULT;
}
// ストア名のピック順（設定にない・空欄なら 50）
function storePickRank(name) {
  const s = name ? shelfStores.find(x => x.name === name) : null;
  return s && s.pickOrder !== '' ? s.pickOrder : PICK_ORDER_DEFAULT;
}
// 商品マスタ1件のピック順：ストアが選ばれていればそのストアの順番。なければ棚番のストア記号で判断
function masterPickRank(m, shelf) {
  if (m && m.store) return storePickRank(m.store);
  return shelfPickRank(shelf != null ? shelf : (m && (m.shelfNumber || m.shelf_number)));
}
// 受注CSVの1行のピック順
function rowPickRank(row, masterMap) {
  const sku = row[COL.SKU] !== undefined ? String(row[COL.SKU]).trim() : '';
  const m = sku ? masterMap.get(sku) : null;
  if (m && m.store) return storePickRank(m.store);
  const keys = getShelfKeysForRow(row, masterMap);
  return keys.length ? Math.min(...keys.map(shelfPickRank)) : PICK_ORDER_DEFAULT;
}
const ordersPickRank = (rows, masterMap) => rows.length ? Math.min(...rows.map(r => rowPickRank(r, masterMap))) : PICK_ORDER_DEFAULT;
// 1つの注文の中の行の並び：ピック順 → 棚番
function compareRowsForPick(ra, rb, masterMap) {
  return (rowPickRank(ra, masterMap) - rowPickRank(rb, masterMap)) || compareShelfLists(getShelfKeysForRow(ra, masterMap), getShelfKeysForRow(rb, masterMap));
}
// ピックリスト1行（同じバーコードのSKUのまとまり）のピック順
function groupPickRank(g) {
  const mm = masterMapCache || new Map(masterItemsCache.map(m => [String(m.skuCode || m.id), m]));
  const ranks = (g.skus || []).map(sk => masterPickRank(sk.skuCode ? mm.get(String(sk.skuCode)) : null, sk.shelfNumber || g.shelfNumber));
  return ranks.length ? Math.min(...ranks) : shelfPickRank(g.shelfNumber);
}
// 今使われている棚番（単品マスタ・セットの中身・まだ保存していない入力中のもの）
function usedShelfNumbers() {
  const used = new Set();
  const add = v => { const s = toHalf(String(v || '')).trim().toUpperCase(); if (s) used.add(s); };
  [...masterItemsCache, ...zaicoInvMasters].forEach(m => {
    add(m.shelfNumber || m.shelf_number);
    (m.components || []).forEach(c => add(c.shelfNumber));
  });
  return used;
}
// ストア名から棚番（棚まで）を決める。reserved：同じ画面でもう振った（まだ保存していない）棚番
function nextShelfFor(storeName, reserved) {
  const s = shelfStores.find(x => x.name === storeName);
  if (!s) return { error: `ストア「${storeName}」がストア設定にありません` };
  const shelves = shelfListOf(s).map(pad2);
  if (!s.code || !shelves.length) return { error: `ストア「${storeName}」の記号か棚が設定されていません` };
  const prefix = shelfPrefixOf(s).toUpperCase();
  let last = 0;
  const used = usedShelfNumbers();
  (reserved || []).forEach(v => used.add(toHalf(String(v || '')).trim().toUpperCase()));
  used.forEach(raw => {
    const v = roomShelf(raw);
    if (!v.startsWith(prefix)) return;
    const i = shelves.indexOf(pad2(v.slice(prefix.length).split('-')[0]));
    if (i > last) last = i;
  });
  return { shelf: prefix + shelves[last] };
}
// 同じバーコードの商品が、もうそのストアの棚に置いてあればその棚番（同じ商品に2つ目の場所を作らない）
function shelfOfSameBarcode(storeName, barcode) {
  const s = shelfStores.find(x => x.name === storeName);
  const bc = String(barcode || '').trim();
  if (!s || !bc) return '';
  const prefix = shelfPrefixOf(s).toUpperCase();
  const hit = [...masterItemsCache, ...zaicoInvMasters].find(m => !m.isSet && String(m.barcode || '').trim() === bc && roomShelf(String(m.shelfNumber || '').trim().toUpperCase()).startsWith(prefix));
  return hit ? roomShelf(String(hit.shelfNumber).trim().toUpperCase()) : '';
}
function storeSelectHtml(id, cur, attrs = '', blankLabel = '（ストア）') {
  const names = shelfStores.map(s => s.name).filter(Boolean);
  if (cur && !names.includes(cur)) names.push(cur);
  return `<select id="${id}" ${attrs}><option value="">${escapeHtml(blankLabel)}</option>${names.map(n => `<option value="${escapeHtml(n)}"${n === cur ? ' selected' : ''}>${escapeHtml(n)}</option>`).join('')}</select>`;
}

// ストア設定の画面
let shelfStoreDraft = null;
function renderShelfStores() {
  const area = document.getElementById('shelfStoreArea');
  if (!area) return;
  if (!shelfStoreDraft) shelfStoreDraft = shelfStores.map(s => ({ ...s }));
  const rows = shelfStoreDraft.map((s, k) => {
    const ns = normShelfStore(s);
    const nx = ns.name && ns.code && shelfListOf(ns).length ? nextShelfFor(ns.name) : null;
    const saved = shelfStores.some(x => x.name === ns.name);
    return `<tr>
      <td><input type="text" value="${escapeHtml(s.name)}" placeholder="例：RSショップ" onchange="editShelfStore(${k},'name',this.value)"></td>
      <td style="width:80px"><input type="text" value="${escapeHtml(s.code)}" placeholder="例：RS" onchange="editShelfStore(${k},'code',this.value)"></td>
      <td style="width:90px"><select onchange="editShelfStore(${k},'floor',this.value)">${FLOORS.map(f => `<option${normFloor(s.floor) === f ? ' selected' : ''}>${f}</option>`).join('')}</select></td>
      <td style="width:120px"><input type="text" value="${escapeHtml(s.shelves)}" placeholder="例：3,4" onchange="editShelfStore(${k},'shelves',this.value)"></td>
      <td style="width:90px"><input type="number" min="1" max="999" value="${escapeHtml(s.pickOrder ?? '')}" placeholder="50" onchange="editShelfStore(${k},'pickOrder',this.value)"></td>
      <td style="white-space:nowrap">${!saved ? '<span class="empty">保存後に表示</span>' : nx ? (nx.error ? `<span style="color:var(--danger)">${escapeHtml(nx.error)}</span>` : `<code>${escapeHtml(nx.shelf)}</code>`) : ''}</td>
      <td><button class="btn btn-danger btn-sm" onclick="removeShelfStore(${k})">削除</button></td>
    </tr>`;
  }).join('');
  area.innerHTML = `<div class="table-wrap"><table><thead><tr><th>ストア名</th><th>記号</th><th>地上/地下の部屋</th><th>棚（カンマ区切り）</th><th>ピック順</th><th>次に振る棚番</th><th></th></tr></thead>
    <tbody>${rows || '<tr><td colspan="8" class="empty" style="text-align:center">まだストアがありません。「＋ ストアを追加」から登録してください。</td></tr>'}</tbody></table></div>`;
}
window.editShelfStore = (k, key, val) => { shelfStoreDraft[k][key] = val; };
window.addShelfStore = () => { shelfStoreDraft.push({ name: '', code: '', floor: '地上', shelves: '', pickOrder: '' }); renderShelfStores(); };
window.removeShelfStore = (k) => {
  const s = shelfStoreDraft[k];
  if (s.name && !confirm(`ストア「${s.name}」を設定から外しますか？（「ストア設定を保存」で確定します。登録済みの商品の棚番は変わりません）`)) return;
  shelfStoreDraft.splice(k, 1); renderShelfStores();
};
window.saveShelfStores = async () => {
  const list = shelfStoreDraft.map(normShelfStore).filter(s => s.name || s.code || s.shelves);
  const errs = [];
  list.forEach((s, i) => {
    if (!s.name) errs.push(`${i + 1}行目：ストア名が空です`);
    if (!s.code) errs.push(`${i + 1}行目：記号が空です`);
    else if (!/^[A-Z0-9]+$/.test(s.code)) errs.push(`${i + 1}行目：記号は英数字で入れてください（例：RS）`);
    if (!shelfListOf(s).length) errs.push(`${i + 1}行目：棚が空です`);
    if (shelfListOf(s).some(x => x.includes('-'))) errs.push(`${i + 1}行目：棚に「-」は使えません`);
  });
  if (shelfStoreDraft.some(d => { const v = toHalf(String(d.pickOrder ?? '')).trim(); return v !== '' && !/^\d+$/.test(v); })) errs.push('ピック順は0以上の整数で入れてください（空欄なら50）');
  const dupName = list.map(s => s.name).filter((n, i, a) => n && a.indexOf(n) !== i);
  if (dupName.length) errs.push(`同じストア名が2つあります：${[...new Set(dupName)].join('、')}`);
  const dupPlace = list.map(s => shelfPrefixOf(s)).filter((n, i, a) => a.indexOf(n) !== i);
  if (dupPlace.length) errs.push(`記号と地上/地下が同じストアが2つあります：${[...new Set(dupPlace)].join('、')}（棚番がかぶるので記号を変えてください）`);
  if (errs.length) { alert('保存できません。\n' + errs.join('\n')); return; }
  try {
    await setDoc(doc(db, 'settings', 'shelf_stores'), { stores: list, updatedAt: new Date() });
    shelfStores = list; shelfStoresLoaded = true;
    shelfStoreDraft = list.map(s => ({ ...s }));
    renderShelfStores();
    renderBatchStore();
    renderZaicoInvTable();
    filterMasterTable();
    if (pickGroups.length) { syncInputs(); sortPickGroups(); renderPickSection(); }
    toast('ストア設定を保存しました');
  } catch (e) { alert('保存できませんでした：' + e.message); }
};

// zaicoの在庫一覧：ストアを選んだら棚番を入れる
window.autoShelfZaicoInv = (k) => {
  const store = document.getElementById(`zi_store_${k}`).value;
  const shelfEl = document.getElementById(`zi_shelf_${k}`);
  if (!store) return;
  const same = shelfOfSameBarcode(store, (zaicoInvShown[k] || {}).code);
  if (same) { shelfEl.value = same; toast(`同じ商品が ${same} にあるので、その棚番を入れました`); return; }
  const reserved = [...document.querySelectorAll('#zaicoInvArea input[id^="zi_shelf_"]')].filter(x => x !== shelfEl).map(x => x.value);
  const r = nextShelfFor(store, reserved);
  if (r.error) { alert(r.error); return; }
  shelfEl.value = r.shelf;
  toast(`棚番 ${r.shelf} を入れました（「登録」で確定します）`);
};
// 商品マスタの表：その行のストアで次の棚番を入れる
window.autoShelfMaster = (i) => {
  const store = document.getElementById(`master_store_${i}`).value;
  if (!store) { alert('先にストアを選んでください。'); return; }
  const shelfEl = document.getElementById(`master_shelf_${i}`);
  if (shelfEl.value.trim() && !confirm(`棚番「${shelfEl.value.trim()}」を、新しい棚番に変えますか？`)) return;
  const same = shelfOfSameBarcode(store, document.getElementById(`master_bc_${i}`).value);
  if (same && same !== shelfEl.value.trim()) { shelfEl.value = same; toast(`同じ商品が ${same} にあるので、その棚番を入れました（「保存」で確定します）`); return; }
  const reserved = [...document.querySelectorAll('#masterResultArea input[id^="master_shelf_"]')].filter(x => x !== shelfEl).map(x => x.value);
  const r = nextShelfFor(store, reserved);
  if (r.error) { alert(r.error); return; }
  shelfEl.value = r.shelf;
  toast(`棚番 ${r.shelf} を入れました（「保存」で確定します）`);
};

/* ---------- 商品マスタ ---------- */
window.loadMasterItems = async (force) => {
  const area = document.getElementById('masterResultArea');
  if (area) area.innerHTML = '<p class="empty">マスタデータを取得しています…</p>';
  try {
    const [masterMap] = await Promise.all([loadMasterMap(force === true), loadPackMaterials(true), loadShelfStores()]);
    masterItemsCache = [];
    masterMap.forEach((d, id) => masterItemsCache.push({ id, ...d }));
    document.getElementById('masterSearch').value = '';
    document.getElementById('shelfFilter').value = '';
    renderMasterTable(masterItemsCache);
    renderSetList();
    renderSetMat();
    renderBatchMat();
    renderBatchStore();
    renderShelfStores();
  } catch (err) {
    if (area) area.innerHTML = `<div class="notice warn">マスタを取得できませんでした：${escapeHtml(err.message)}</div>`;
  }
};

function barcodeCounts() {
  const counts = new Map();
  masterItemsCache.forEach(it => {
    const bc = String(it.barcode || '').trim();
    if (bc) counts.set(bc, (counts.get(bc) || 0) + 1);
  });
  return counts;
}

function renderMasterTable(items) {
  const area = document.getElementById('masterResultArea');
  if (!area) return;
  items = items.filter(it => !it.isSet); // セット品は「セット品の登録」で扱う
  masterRendered = items.map(it => ({
    skuCode: it.skuCode || it.id || '',
    name: it.productName || it.product_name || '',
    barcode: it.barcode || '',
    shelf: it.shelfNumber || it.shelf_number || '',
    mult: it.multiplier || 1,
    material: it.material || '',
    store: it.store || ''
  }));
  const counts = barcodeCounts();

  let html = `<p class="empty" style="margin:0 0 8px">${masterRendered.length} 件を表示中</p>
    <div class="table-wrap tall"><table><thead><tr>
      <th>商品名</th><th>SKUコード</th><th>バーコード</th><th>倍率</th><th>ストア</th><th>棚番</th><th>資材</th><th></th>
    </tr></thead><tbody>`;
  if (!masterRendered.length) {
    html += `<tr><td colspan="8" class="empty" style="text-align:center">該当するマスタはありません。</td></tr>`;
  } else {
    masterRendered.forEach((m, i) => {
      const shared = m.barcode && (counts.get(String(m.barcode).trim()) || 0) > 1;
      const sc = masterSetCountMismatch(items[i]);
      html += `<tr class="${m.shelf && !sc ? '' : 'row-issue'}">
        <td><input type="text" id="master_name_${i}" value="${escapeHtml(m.name)}"></td>
        <td><code>${escapeHtml(m.skuCode)}</code></td>
        <td style="width:170px"><input type="text" id="master_bc_${i}" value="${escapeHtml(m.barcode)}" placeholder="バーコード">
          ${shared ? `<div class="badges"><span class="badge badge-merge">同じバーコード ${counts.get(String(m.barcode).trim())}SKU</span></div>` : ''}</td>
        <td style="width:80px"><input type="number" min="1" id="master_mult_${i}" value="${m.mult}">${sc ? `<div class="badges"><span class="badge badge-setcount" title="商品名のセット数と倍率が合っていません">名前は${sc.expected}個セット</span></div>` : ''}</td>
        <td style="width:120px">${storeSelectHtml('master_store_' + i, m.store, 'style="width:100%"')}</td>
        <td style="width:170px;white-space:nowrap"><input type="text" id="master_shelf_${i}" value="${escapeHtml(m.shelf)}" placeholder="棚番" style="width:calc(100% - 44px)"> <button class="btn btn-ghost btn-sm" title="選んだストアの次の棚番を入れる" onclick="autoShelfMaster(${i})">振る</button></td>
        <td style="width:140px">${materialSelectHtml('master_mat_' + i, m.material)}</td>
        <td style="white-space:nowrap">
          <button class="btn btn-ghost btn-sm" onclick="updateMaster(${i})">保存</button>
          <button class="btn btn-danger btn-sm" onclick="deleteMaster(${i})">削除</button>
        </td>
      </tr>`;
    });
  }
  html += `</tbody></table></div>`;
  area.innerHTML = html;
}

window.filterMasterTable = () => {
  const kw = document.getElementById('masterSearch').value.toLowerCase();
  const skw = document.getElementById('shelfFilter').value.toLowerCase().trim();
  const filtered = masterItemsCache.filter(item => {
    const name = String(item.productName || item.product_name || '').toLowerCase();
    const sku = String(item.skuCode || item.id || '').toLowerCase();
    const bc = String(item.barcode || '').toLowerCase();
    const sh = String(item.shelfNumber || item.shelf_number || '').toLowerCase();
    const mat = String(item.material || '').toLowerCase();
    const st = String(item.store || '').toLowerCase();
    const mKw = name.includes(kw) || sku.includes(kw) || bc.includes(kw) || sh.includes(kw) || mat.includes(kw) || st.includes(kw);
    const mSh = (skw === '') ? true : (skw === '空欄' || skw === '未設定') ? sh === '' : sh.includes(skw);
    return mKw && mSh;
  });
  renderMasterTable(filtered);
};
window.filterNoMaterial = () => {
  const kw = document.getElementById('masterSearch').value.toLowerCase();
  const skw = document.getElementById('shelfFilter').value.toLowerCase().trim();
  renderMasterTable(masterItemsCache.filter(it => {
    if (it.material) return false;
    const sh = String(it.shelfNumber || it.shelf_number || '').toLowerCase();
    const txt = [it.productName || it.product_name, it.skuCode || it.id, it.barcode, sh].join(' ').toLowerCase();
    return (!kw || txt.includes(kw)) && (!skw || sh.includes(skw));
  }));
};
function renderBatchMat() {
  const w = document.getElementById('batchMatWrap'); if (!w) return;
  w.innerHTML = materialSelectHtml('batchMatInput', '');
}
window.applyBatchMaterial = () => {
  const sel = document.getElementById('batchMatInput');
  if (!sel) return;
  const val = sel.value;
  const inputs = document.querySelectorAll('#masterResultArea select[id^="master_mat_"]');
  if (!inputs.length) { alert('対象の行がありません。'); return; }
  if (!val && !confirm('「（指定なし）」を選んでいます。表示中の ' + inputs.length + ' 行の資材の指定を外しますか？')) return;
  inputs.forEach(x => { x.value = val; });
  const noShelf = [...inputs].filter(x => { const i = x.id.replace('master_mat_', ''); const sh = document.getElementById('master_shelf_' + i); return sh && !sh.value.trim(); }).length;
  toast(`${inputs.length} 行に資材「${val || '指定なし'}」を入れました。「表示中のマスタをまとめて保存」で確定します` + (noShelf ? `（棚番が空の ${noShelf} 行は保存されません）` : ''));
};
function renderBatchStore() {
  const w = document.getElementById('batchStoreWrap'); if (!w) return;
  w.innerHTML = storeSelectHtml('batchStoreInput', '', 'style="width:100%"');
}
window.applyBatchStore = () => {
  const sel = document.getElementById('batchStoreInput');
  if (!sel) return;
  const val = sel.value;
  const inputs = document.querySelectorAll('#masterResultArea select[id^="master_store_"]');
  if (!inputs.length) { alert('対象の行がありません。'); return; }
  if (!val && !confirm('「（ストア）」を選んでいます。表示中の ' + inputs.length + ' 行のストアを外しますか？')) return;
  inputs.forEach(x => { x.value = val; });
  const noShelf = [...inputs].filter(x => { const i = x.id.replace('master_store_', ''); const sh = document.getElementById('master_shelf_' + i); return sh && !sh.value.trim(); }).length;
  toast(`${inputs.length} 行にストア「${val || 'なし'}」を入れました。「表示中のマスタをまとめて保存」で確定します` + (noShelf ? `（棚番が空の ${noShelf} 行は保存されません）` : ''));
};
// 表示中の行の棚番を、選んであるストアでまとめて振る（保存は「表示中のマスタをまとめて保存」）
//  ・もうストア記号で始まっている棚番 → そのまま
//  ・1F-07-T01-1 のような今の棚番 → 頭にストア記号をつける（US-1F-07-T01-1。段・並び順はそのまま）
//  ・空欄や P・S など → そのストアの次の棚（US-1F-01 など）
window.applyAutoShelfAll = () => {
  const stores = document.querySelectorAll('#masterResultArea select[id^="master_store_"]');
  if (!stores.length) { alert('対象の行がありません。'); return; }
  const plan = [];
  stores.forEach(sel => {
    const i = sel.id.replace('master_store_', '');
    const shelfEl = document.getElementById('master_shelf_' + i);
    const st = shelfStores.find(x => x.name === sel.value);
    if (!st || !st.code || !shelfEl) return;
    const cur = toHalf(shelfEl.value).trim().toUpperCase();
    if (cur.startsWith(st.code + '-')) return;
    plan.push({ i, st, shelfEl, cur });
  });
  if (!plan.length) { alert('振り直す行はありません。\n（ストアが選ばれていない行と、もうストア記号の付いた棚番の行は変えません）'); return; }
  const nPrefix = plan.filter(x => /^(1F|BF\d*)-/.test(x.cur)).length;
  if (!confirm(`表示中の ${plan.length} 行の棚番を、ストアに合わせて振り直します。
・今の棚番の頭にストア記号を付ける：${nPrefix} 行（例：1F-07-T01-1 → ${plan[0].st.code}-1F-07-T01-1）
・棚番が空欄・P/S などの行はストアの棚を入れる：${plan.length - nPrefix} 行

画面に入れるだけなので、確認してから「表示中のマスタをまとめて保存」で確定してください。`)) return;
  const reserved = [];
  let done = 0, errs = [];
  plan.forEach(({ st, shelfEl, cur }) => {
    let v;
    if (/^(1F|BF\d*)-/.test(cur)) v = `${st.code}-${roomShelf(cur)}`;
    else {
      const r = nextShelfFor(st.name, reserved);
      if (r.error) { errs.push(r.error); return; }
      v = r.shelf;
    }
    shelfEl.value = v; reserved.push(v); done++;
  });
  toast(`${done} 行の棚番を振りました。「表示中のマスタをまとめて保存」で確定します`);
  if (errs.length) alert('振れなかった行があります：\n' + [...new Set(errs)].join('\n'));
};
window.filterNoStore = () => {
  const kw = document.getElementById('masterSearch').value.toLowerCase();
  renderMasterTable(masterItemsCache.filter(it => {
    if (it.store) return false;
    const txt = [it.productName || it.product_name, it.skuCode || it.id, it.barcode, it.shelfNumber || it.shelf_number].join(' ').toLowerCase();
    return !kw || txt.includes(kw);
  }));
};
// 商品名のセット数と倍率（セット品は中身の個数）が合わない商品だけ表示する
window.filterSetCountMismatch = () => {
  if (!masterItemsCache.length) { alert('先に商品マスタを読み込んでください。'); return; }
  const bad = masterItemsCache.filter(it => masterSetCountMismatch(it));
  const sets = bad.filter(it => it.isSet);
  renderMasterTable(bad);
  if (!bad.length) { toast('セット数と倍率が合わない商品はありません'); return; }
  if (sets.length) alert(`セット品にも ${sets.length} 件あります（「セット品の登録」で中身の個数を確認してください）：\n` + sets.map(it => { const r = masterSetCountMismatch(it); return `・${it.productName}（${it.skuCode || it.id}）：名前は${r.expected}個セット／中身は合計${r.actual}個`; }).join('\n'));
  else toast(`${bad.length} 件あります。倍率を直して保存してください`);
};
window.filterUnassignedShelf = () => { document.getElementById('shelfFilter').value = '空欄'; filterMasterTable(); };
window.filterSharedBarcode = () => {
  const counts = barcodeCounts();
  const filtered = masterItemsCache
    .filter(it => { const bc = String(it.barcode || '').trim(); return bc && counts.get(bc) > 1; })
    .sort((a, b) => String(a.barcode).localeCompare(String(b.barcode)));
  renderMasterTable(filtered);
};

window.applyBatchShelf = () => {
  const val = document.getElementById('batchShelfInput').value.trim();
  if (!val) { alert('一括設定する棚番を入力してください。'); return; }
  const inputs = document.querySelectorAll('#masterResultArea input[id^="master_shelf_"]');
  if (!inputs.length) { alert('対象の行がありません。'); return; }
  inputs.forEach(input => input.value = val);
  toast(`${inputs.length} 行に棚番を入れました。「まとめて保存」で確定します`);
};

function readMasterRow(i) {
  return {
    skuCode: masterRendered[i].skuCode,
    productName: document.getElementById(`master_name_${i}`).value.trim(),
    barcode: document.getElementById(`master_bc_${i}`).value.trim(),
    multiplier: Number(document.getElementById(`master_mult_${i}`).value) || 1,
    shelfNumber: document.getElementById(`master_shelf_${i}`).value.trim(),
    material: document.getElementById(`master_mat_${i}`).value,
    store: document.getElementById(`master_store_${i}`).value
  };
}

// 保存前のセット数チェック。OKなら setCountOk を付けて保存する（警告を出さない）
function confirmSetCountOnSave(list) {
  return confirm(`商品名のセット数と倍率が合っていません。\n\n${list.map(x => `・${x.name}（${x.skuCode}）：商品名は${x.expected}個セット／倍率は${x.actual}`).join('\n')}\n\n倍率を直すときは「キャンセル」してください。\nこのままで正しい（箱入りのセットを1個で出す など）ときは「OK」で保存します。次からこの商品では警告を出しません。`);
}
function masterRowSetCount(m) {
  const cached = masterItemsCache.find(it => (it.skuCode || it.id) === m.skuCode);
  const r = masterSetCountMismatch({ ...m, setCountOk: cached && cached.setCountOk });
  return r ? { name: m.productName || m.skuCode, skuCode: m.skuCode, ...r } : null;
}

window.updateMaster = async (i) => {
  const m = readMasterRow(i);
  if (!m.shelfNumber) { alert('棚番を入力してください。'); return; }
  const sc = masterRowSetCount(m);
  if (sc) { if (!confirmSetCountOnSave([sc])) return; m.setCountOk = sc.expected; }
  try {
    masterMapCache = null; await setDoc(doc(db, "product_masters", m.skuCode), { ...m, updatedAt: new Date() }, { merge: true });
    const cached = masterItemsCache.find(it => (it.skuCode || it.id) === m.skuCode);
    if (cached) Object.assign(cached, m);
    onMasterChanged();
    toast('保存しました');
  } catch (e) { alert('保存できませんでした：' + e.message); }
};

window.deleteMaster = async (i) => {
  const m = masterRendered[i];
  if (!confirm(`「${m.name}（${m.skuCode}）」をマスタから削除しますか？`)) return;
  try {
    masterMapCache = null; await deleteDoc(doc(db, "product_masters", m.skuCode)); if (masterCache) masterCache.forget(m.skuCode);
    masterItemsCache = masterItemsCache.filter(it => (it.skuCode || it.id) !== m.skuCode);
    filterMasterTable();
    onMasterChanged();
    toast('削除しました');
  } catch (e) { alert('削除できませんでした：' + e.message); }
};

window.saveAllMasters = async () => {
  if (!confirm('表示中のマスタのうち、棚番が入っているものをまとめて保存しますか？')) return;
  let count = 0;
  const scList = [];
  for (let i = 0; i < masterRendered.length; i++) { const m = readMasterRow(i); if (!m.shelfNumber) continue; const sc = masterRowSetCount(m); if (sc) scList.push(sc); }
  if (scList.length && !confirmSetCountOnSave(scList)) return;
  const scOk = new Map(scList.map(x => [x.skuCode, x.expected]));
  for (let i = 0; i < masterRendered.length; i++) {
    const m = readMasterRow(i);
    if (!m.shelfNumber) continue;
    if (scOk.has(m.skuCode)) m.setCountOk = scOk.get(m.skuCode);
    try {
      masterMapCache = null; await setDoc(doc(db, "product_masters", m.skuCode), { ...m, updatedAt: new Date() }, { merge: true });
      count++;
    } catch (e) { console.error(e); }
  }
  if (count) onMasterChanged();
  alert(`${count} 件のマスタを保存しました。`);
  loadMasterItems();
};

/* ---------- 商品マスタ一括登録 ---------- */
let bulkRows = [];   // 確認後の行
const BULK_COLS = [
  { key: 'skuCode', label: 'SKUコード', alias: ['sku', 'skuコード', 'sku_code', 'skucode', '商品コード', '品番', '管理番号'] },
  { key: 'productName', label: '商品名', alias: ['商品名', '品名', 'name', 'productname', 'product_name', '和名'] },
  { key: 'barcode', label: 'バーコード', alias: ['バーコード', 'jan', 'janコード', 'barcode', 'ean'] },
  { key: 'multiplier', label: '倍率', alias: ['倍率', '入数', 'セット数', 'multiplier'] },
  { key: 'shelfNumber', label: '棚番', alias: ['棚番', '棚番号', 'ロケ', 'ロケーション', 'shelf', 'shelfnumber', 'shelf_number'] },
  { key: 'material', label: '資材', alias: ['資材', '梱包資材', '指定資材', '資材名', 'material'] },
  { key: 'store', label: 'ストア', alias: ['ストア', 'ストア名', '店舗', '店舗名', 'ショップ', 'ショップ名', 'store'] }
];
// 資材の欄で「なし」「-」と書くと、指定を外す（空欄は「空欄は今のまま」の設定に従う）
const BULK_KEYS = ['productName', 'barcode', 'multiplier', 'shelfNumber', 'material', 'store'];
const BULK_MAT_CLEAR = /^(なし|無し|-|ー|－|×|x)$/i;

function initBulkDrop() {
  const dz = document.getElementById('bulkDrop');
  if (!dz) return;
  ['dragenter', 'dragover'].forEach(ev => dz.addEventListener(ev, e => { e.preventDefault(); dz.classList.add('is-over'); }));
  ['dragleave', 'drop'].forEach(ev => dz.addEventListener(ev, e => { e.preventDefault(); dz.classList.remove('is-over'); }));
  dz.addEventListener('drop', e => { const f = e.dataTransfer.files[0]; if (f) onBulkFile(f); });
}

window.onBulkFile = async (file) => {
  if (!file) return;
  const buffer = await file.arrayBuffer();
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(buffer); }
  catch (err) { text = new TextDecoder('shift_jis').decode(buffer); }
  document.getElementById('bulkPaste').value = text.replace(/^\uFEFF/, '');
  toast(`「${file.name}」を読み込みました`);
  previewBulk();
};

window.clearBulk = () => {
  document.getElementById('bulkPaste').value = '';
  document.getElementById('bulkPreviewArea').innerHTML = '';
  bulkRows = [];
};

// 区切り文字（カンマ／タブ）を指定して読む
function parseDelimited(text, delim) {
  const rows = []; let row = [], val = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i], n = text[i + 1];
    if (q) {
      if (c === '"') { if (n === '"') { val += '"'; i++; } else q = false; }
      else val += c;
    } else if (c === '"' && val === '') q = true;
    else if (c === delim) { row.push(val); val = ''; }
    else if (c === '\r' || c === '\n') {
      if (c === '\r' && n === '\n') i++;
      row.push(val); rows.push(row); row = []; val = '';
    } else val += c;
  }
  if (val !== '' || row.length) { row.push(val); rows.push(row); }
  return rows.filter(r => r.some(v => String(v).trim() !== ''));
}

function toHalf(str) {
  return String(str).replace(/[０-９Ａ-Ｚａ-ｚ]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0)).replace(/[－ー―]/g, '-').replace(/　/g, ' ');
}
function normHeader(h) { return toHalf(String(h)).toLowerCase().replace(/[\s　()（）]/g, ''); }

function mapHeader(row) {
  const idx = {};
  row.forEach((h, i) => {
    const nh = normHeader(h);
    BULK_COLS.forEach(c => { if (idx[c.key] === undefined && c.alias.some(a => normHeader(a) === nh)) idx[c.key] = i; });
  });
  return idx.skuCode !== undefined ? idx : null;
}

window.previewBulk = async (keepScroll = false) => {
  const text = document.getElementById('bulkPaste').value;
  await Promise.all([loadPackMaterials(), loadShelfStores()]);   // 資材名・ストア名の確認用（読み込み済みなら読まない）
  const matSet = new Set(packMaterialsCache || []);
  const area = document.getElementById('bulkPreviewArea');
  if (!text.trim()) { area.innerHTML = '<div class="notice warn">CSVを選ぶか、データを貼り付けてください。</div>'; return; }

  const firstLine = text.split(/\r?\n/).find(l => l.trim()) || '';
  const delim = firstLine.includes('\t') ? '\t' : ',';
  const rows = parseDelimited(text, delim);
  let idx = mapHeader(rows[0] || []);
  const hasHeader = !!idx;
  if (!idx) idx = { skuCode: 0, productName: 1, barcode: 2, multiplier: 3, shelfNumber: 4, material: 5, store: 6 };
  const dataRows = hasHeader ? rows.slice(1) : rows;
  const keepBlank = document.getElementById('bulkKeepBlank').checked;

  const current = new Map();
  masterItemsCache.forEach(it => current.set(String(it.skuCode || it.id), it));

  bulkRows = dataRows.map((r, n) => {
    const lineNo = n + 1 + (hasHeader ? 1 : 0);
    const get = k => idx[k] === undefined ? '' : String(r[idx[k]] ?? '').trim();
    const inp = {
      skuCode: get('skuCode'),
      productName: get('productName'),
      barcode: toHalf(get('barcode')).replace(/\s/g, ''),
      multiplier: toHalf(get('multiplier')),
      shelfNumber: toHalf(get('shelfNumber')).trim(),
      material: get('material'),
      store: get('store')
    };
    const errors = [];
    const isSet = !!(current.get(inp.skuCode) && current.get(inp.skuCode).isSet);
    // 資材：「なし」なら外す、資材マスタにない名前はエラー
    let mat = inp.material;
    if (BULK_MAT_CLEAR.test(mat)) mat = '\u0000clear';
    else if (mat && !matSet.has(mat)) errors.push(`資材「${mat}」が資材マスタにありません（名前を資材マスタと同じにしてください）`);
    if (!inp.skuCode) errors.push('SKUコードが空です');
    else if (isSet && !mat) errors.push('セット品のSKUです（資材だけはCSVで入れられます。そのほかは「セット品の登録」で編集してください）');
    else if (inp.skuCode.includes('/') || inp.skuCode === '.' || inp.skuCode === '..' || /^__.*__$/.test(inp.skuCode)) errors.push('SKUコードに「/」などの使えない文字があります');
    if (inp.store && !shelfStores.some(x => x.name === inp.store)) errors.push(`ストア「${inp.store}」がストア設定にありません（「ストアと棚の設定」と同じ名前にしてください）`);
    if (/e\+/i.test(inp.barcode)) errors.push('バーコードが「4.9E+12」の形になっています（Excelで列を文字列にしてください）');
    let mult = null;
    if (inp.multiplier !== '') {
      mult = Number(inp.multiplier);
      if (!Number.isInteger(mult) || mult < 1) { errors.push('倍率は1以上の整数で入れてください'); mult = null; }
    }

    const old = current.get(inp.skuCode);
    const before = old ? {
      productName: old.productName || old.product_name || '',
      barcode: old.barcode || '',
      multiplier: old.multiplier || 1,
      shelfNumber: old.shelfNumber || old.shelf_number || '',
      material: old.material || '',
      store: old.store || ''
    } : null;
    const pick = (k, v, emptyVal) => (v === '' || v === null) ? (keepBlank && before ? before[k] : emptyVal) : v;
    const after = {
      skuCode: inp.skuCode,
      productName: pick('productName', inp.productName, ''),
      barcode: pick('barcode', inp.barcode, ''),
      multiplier: pick('multiplier', mult, 1),
      shelfNumber: pick('shelfNumber', inp.shelfNumber, ''),
      material: mat === '\u0000clear' ? '' : pick('material', mat, ''),
      store: pick('store', inp.store, '')
    };
    // セット品は資材だけ書き換える（中身・名前などはそのまま）
    if (isSet && before) ['productName', 'barcode', 'multiplier', 'shelfNumber', 'store'].forEach(k => { after[k] = before[k]; });
    // ストアがあって棚番が空なら、あとで自動で振る
    const needAuto = !isSet && !!after.store && !after.shelfNumber;
    const changed = before ? BULK_KEYS.filter(k => String(before[k]) !== String(after[k])) : [];
    const status = errors.length ? 'error' : !before ? 'new' : changed.length ? 'update' : 'same';
    return { lineNo, after, before, changed, status, errors, isSet, needAuto };
  });

  // 同じSKUが複数行ある場合は、下の行を使う
  const lastIdx = new Map();
  bulkRows.forEach((b, i) => { if (b.status !== 'error') lastIdx.set(b.after.skuCode, i); });
  bulkRows.forEach((b, i) => {
    if (b.status !== 'error' && lastIdx.get(b.after.skuCode) !== i) { b.status = 'dup'; }
  });

  // 棚番の自動振り分け（行の順番どおり。同じバーコードの商品は同じ棚番にする）
  const reserved = [];
  const autoByBc = new Map();
  [...bulkRows].sort((a, b) => a.lineNo - b.lineNo).forEach(b => {
    if (!b.needAuto || b.status === 'error' || b.status === 'dup') return;
    const bcKey = b.after.store + '|' + b.after.barcode;
    let shelf = (b.after.barcode && autoByBc.get(bcKey)) || shelfOfSameBarcode(b.after.store, b.after.barcode);
    if (!shelf) {
      const r = nextShelfFor(b.after.store, reserved);
      if (r.error) { b.errors.push(r.error); b.status = 'error'; return; }
      shelf = r.shelf; reserved.push(shelf);
    }
    if (b.after.barcode) autoByBc.set(bcKey, shelf);
    b.after.shelfNumber = shelf; b.autoShelf = true;
    if (b.before) { b.changed = BULK_KEYS.filter(k => String(b.before[k]) !== String(b.after[k])); b.status = b.changed.length ? 'update' : 'same'; }
  });

  renderBulkPreview(hasHeader, delim);
  if (!keepScroll) area.scrollIntoView({ behavior: 'smooth', block: 'start' });
};

function renderBulkPreview(hasHeader, delim) {
  const area = document.getElementById('bulkPreviewArea');
  const cnt = s => bulkRows.filter(b => b.status === s).length;
  const nNew = cnt('new'), nUpd = cnt('update'), nSame = cnt('same'), nErr = cnt('error'), nDup = cnt('dup');
  const targets = nNew + nUpd;
  const noShelf = bulkRows.filter(b => (b.status === 'new' || b.status === 'update') && !b.isSet && !b.after.shelfNumber).length;
  const nAuto = bulkRows.filter(b => (b.status === 'new' || b.status === 'update') && b.autoShelf).length;
  const nMat = bulkRows.filter(b => (b.status === 'new' || b.status === 'update') && b.changed.includes('material')).length;

  let html = `<div class="toolbar">
    <div class="stats">
      <span class="stat info">新規 <b>${nNew}</b></span>
      <span class="stat info">更新 <b>${nUpd}</b></span>
      <span class="stat">変更なし <b>${nSame}</b></span>
      ${nDup ? `<span class="stat warn">重複（下の行を使用） <b>${nDup}</b></span>` : ''}
      ${nErr ? `<span class="stat alert">エラー <b>${nErr}</b></span>` : ''}
    </div>
    <span class="spacer"></span>
    <button class="btn btn-primary" ${targets ? '' : 'disabled'} onclick="commitBulk()">新規・更新の ${targets} 件を登録する</button>
  </div>
  <p class="empty" style="margin:0 0 8px">${hasHeader ? '見出し行から列を読み取りました' : '見出し行がないため「SKUコード・商品名・バーコード・倍率・棚番・資材・ストア」の順で読み取りました'}（${delim === '\t' ? 'タブ区切り' : 'カンマ区切り'}）。${nErr ? 'エラーの行は登録されません。' : ''}${noShelf ? `棚番が空のまま登録される商品が ${noShelf} 件あります。` : ''}${nMat ? `資材が変わる商品 ${nMat} 件（セット品は資材だけ変わります）。` : ''}${nAuto ? `ストアから棚番を自動で振った商品 ${nAuto} 件（「自動」の印）。` : ''}</p>`;

  const label = { new: '<span class="badge badge-new">新規</span>', update: '<span class="badge badge-upd">更新</span>', same: '<span class="badge badge-same">変更なし</span>', error: '<span class="badge badge-err">エラー</span>', dup: '<span class="badge badge-warn">重複</span>' };
  const cell = (b, k) => {
    const v = b.after[k];
    if (b.status === 'update' && b.changed.includes(k)) {
      return `<td class="changed">${escapeHtml(v) || '<span class="empty">（空）</span>'}<span class="chg">${escapeHtml(b.before[k]) || '（空）'}</span></td>`;
    }
    return `<td>${escapeHtml(v)}</td>`;
  };
  html += `<div class="table-wrap"><table><thead><tr>
    <th>行</th><th>判定</th><th>SKUコード</th><th>商品名</th><th>バーコード</th><th>倍率</th><th>棚番</th><th>資材</th><th>ストア</th>
  </tr></thead><tbody>`;
  // エラー → 新規 → 更新 → その他 の順に表示
  const order = { error: 0, new: 1, update: 2, dup: 3, same: 4 };
  [...bulkRows].sort((a, b) => order[a.status] - order[b.status] || a.lineNo - b.lineNo).forEach(b => {
    html += `<tr class="${b.status === 'error' ? 'row-err' : ''}">
      <td class="num">${b.lineNo}</td>
      <td>${label[b.status]}${b.errors.length ? `<div style="color:var(--danger);font-size:11px;margin-top:2px">${b.errors.map(escapeHtml).join('<br>')}</div>` : ''}</td>
      <td><code>${escapeHtml(b.after.skuCode)}</code>${b.isSet ? ' <span class="badge badge-set">セット</span>' : ''}</td>
      ${cell(b, 'productName')}${cell(b, 'barcode')}${cell(b, 'multiplier')}${cell(b, 'shelfNumber').replace(/<\/td>$/, b.autoShelf ? ' <span class="badge badge-new">自動</span></td>' : '</td>')}${cell(b, 'material')}${cell(b, 'store')}
    </tr>`;
  });
  html += `</tbody></table></div>`;
  area.innerHTML = html;
}

window.commitBulk = async () => {
  const targets = bulkRows.filter(b => b.status === 'new' || b.status === 'update');
  if (!targets.length) return;
  if (!confirm(`商品マスタに ${targets.length} 件を登録します。よろしいですか？\n（新規 ${targets.filter(b => b.status === 'new').length} 件／更新 ${targets.filter(b => b.status === 'update').length} 件）`)) return;
  const area = document.getElementById('bulkPreviewArea');
  const btn = area.querySelector('.btn-primary');
  if (btn) { btn.disabled = true; btn.textContent = '登録しています…'; }
  let done = 0;
  try {
    for (let i = 0; i < targets.length; i += 400) {
      const batch = writeBatch(db);
      targets.slice(i, i + 400).forEach(b => {
        masterMapCache = null;
        const data = b.isSet ? { material: b.after.material } : b.after;   // セット品は資材だけ
        batch.set(doc(db, "product_masters", b.after.skuCode), { ...data, updatedAt: new Date() }, { merge: true });
      });
      await batch.commit();
      done += Math.min(400, targets.length - i);
      if (btn) btn.textContent = `登録しています… ${done}/${targets.length}`;
    }
    onMasterChanged();
    alert(`${done} 件を商品マスタに登録しました。`);
    clearBulk();
    loadMasterItems();
  } catch (e) {
    console.error(e);
    if (done) onMasterChanged();
    alert(`途中で止まりました（${done} 件までは登録済み）：${e.message}\nもう一度「内容を確認する」からやり直してください。`);
    await loadMasterItems();
    previewBulk(true);
  }
};

function downloadUtf8Csv(rows, filename) {
  const csv = rows.map(r => r.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n');
  const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); document.body.removeChild(a); URL.revokeObjectURL(url);
}

window.downloadMasterTemplate = () => {
  downloadUtf8Csv([
    BULK_COLS.map(c => c.label),
    ['ABC-001', 'サンプル商品A', '4901234567890', '1', '', 'k60', 'RSショップ'],
    ['ABC-001-2P', 'サンプル商品A 2個セット', '4901234567890', '2', '', 'k80', 'RSショップ'],
    ['XYZ-010', 'サンプル商品B（棚番を自分で決める）', '4909876543210', '1', '1F-07-T01-1', 'k60', '']
  ], '商品マスタ_一括登録テンプレート.csv');
};

window.exportMasterCsv = () => {
  if (!masterItemsCache.length) { alert('マスタがまだ読み込まれていません。'); return; }
  // セット品も出す（取り込むときは資材だけが変わる）。資材の欄を埋めて取り込めば、まとめて資材を登録できる
  const rows = [...masterItemsCache]
    .sort((a, b) => String(a.skuCode || a.id).localeCompare(String(b.skuCode || b.id)))
    .map(it => [it.skuCode || it.id, it.productName || it.product_name || '', it.isSet ? '' : (it.barcode || ''), it.isSet ? '' : (it.multiplier || 1), it.isSet ? '' : (it.shelfNumber || it.shelf_number || ''), it.material || '', it.isSet ? '' : (it.store || '')]);
  downloadUtf8Csv([BULK_COLS.map(c => c.label), ...rows], `商品マスタ_${getTodayString().replace(/\//g, '')}.csv`);
};

/* ---------- CSVユーティリティ ---------- */
function parseRobustCSV(text) {
  const rows = []; let currentRow = [], currentVal = '', inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i], nextC = text[i + 1];
    if (inQuotes) {
      if (c === '"') { if (nextC === '"') { currentVal += '"'; i++; } else { inQuotes = false; } }
      else currentVal += c;
    } else {
      if (c === '"') inQuotes = true;
      else if (c === ',') { currentRow.push(currentVal); currentVal = ''; }
      else if (c === '\r' || c === '\n') {
        if (c === '\r' && nextC === '\n') i++;
        currentRow.push(currentVal); rows.push(currentRow); currentRow = []; currentVal = '';
      } else currentVal += c;
    }
  }
  if (currentVal !== '' || currentRow.length > 0) { currentRow.push(currentVal); rows.push(currentRow); }
  return rows;
}

function parseCsvStringToUint8(csvString) {
  const unicodeList = Encoding.stringToCode(csvString);
  const sjisCodeList = Encoding.convert(unicodeList, { to: 'SJIS', from: 'UNICODE', type: 'array' });
  return new Uint8Array(sjisCodeList);
}

// Shift_JIS（Windowsの拡張文字を含む）に入らない文字を置き換える
const SJIS_FIX = { '〜': '～', '—': '―', '−': '－', '–': '-', '‑': '-', '﹣': '－', '·': '・', '•': '・', '\u00a0': ' ', '𠮷': '吉', '¢': '￠', '£': '￡', '¬': '￢', '‖': '∥' };
const sjisOkCache = new Map();
function sjisOk(ch) {
  if (sjisOkCache.has(ch)) return sjisOkCache.get(ch);
  const sj = Encoding.convert(Encoding.stringToCode(ch), { to: 'SJIS', from: 'UNICODE', type: 'array' });
  const back = Encoding.codeToString(Encoding.convert(sj, { to: 'UNICODE', from: 'SJIS', type: 'array' }));
  const ok = back === ch;
  sjisOkCache.set(ch, ok);
  return ok;
}
function toSjisSafe(str) {
  let out = '';
  const bad = [];
  for (const ch of str) {
    if (sjisOk(ch)) { out += ch; continue; }
    let r = SJIS_FIX[ch];
    if (r === undefined) {
      const d = ch.normalize('NFD').replace(/[\u0300-\u036f]/g, '');   // é → e など
      if (d && d !== ch && [...d].every(sjisOk)) r = d;
    }
    if (r === undefined) {
      bad.push(ch);
      r = /[\u200d\ufe0f]|\p{Extended_Pictographic}/u.test(ch) ? '' : '〓';   // 絵文字は消す、それ以外は〓
    }
    out += r;
  }
  return { out, bad };
}

// CSVを書き出す。使えない文字があった行は、確認用のメッセージを返す
function exportCsvGeneric(dataRows, filename, labelOf) {
  const warns = [];
  const safeRows = dataRows.map(r => {
    const bad = new Set();
    const row = r.map(v => {
      const res = toSjisSafe(String(v !== undefined && v !== null ? v : ''));
      res.bad.filter(c => !/[\u200d\ufe0f]/.test(c)).forEach(c => bad.add(c));
      return res.out;
    });
    if (bad.size) warns.push(`・${(labelOf && labelOf(r)) || '（名前なし）'}：送り状に使えない文字（${[...bad].join(' ')}）を〓に置き換えたか削除しました`);
    return row;
  });
  const csvString = safeRows.map(r => r.map(v => `"${v.replace(/"/g, '""')}"`).join(",")).join("\r\n");
  const blob = new Blob([parseCsvStringToUint8(csvString)], { type: 'text/csv;charset=shift_jis;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); document.body.removeChild(a); URL.revokeObjectURL(url);
  return warns;
}

/* =========================================================
   コックピットからの送り状依頼（matomaru_requests）
   - コックピットでチャットから読み取った宛先・商品名・数量が届く
   - 「取り込む」で、受注CSVの行と送り状CSV（ヤマトB2／佐川e飛伝）の行を作って一覧に入れる
     → 検品シート・送り状CSV・ピック・zaico出庫は、いつもの手順のまま
   ========================================================= */
let cwRequests = [];
const CW_SENDER_KEY = 'cw_sender_v1';
function initCwSender() {
  let v = {};
  try { v = JSON.parse(localStorage.getItem(CW_SENDER_KEY) || '{}') || {}; } catch (e) {}
  [['cwSenderTel', 'tel'], ['cwSenderZip', 'zip'], ['cwSenderAddr', 'addr'], ['cwSenderName', 'name']].forEach(([id, k]) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.value = v[k] || '';
    el.addEventListener('input', () => {
      const cur = getCwSender();
      try { localStorage.setItem(CW_SENDER_KEY, JSON.stringify(cur)); } catch (e) {}
    });
  });
}
function getCwSender() {
  const g = id => { const el = document.getElementById(id); return el ? el.value.trim() : ''; };
  return { tel: g('cwSenderTel'), zip: g('cwSenderZip').replace(/[^0-9]/g, ''), addr: g('cwSenderAddr'), name: g('cwSenderName') };
}
window.loadCwRequests = async function loadCwRequests() {
  try {
    const snap = await getDocs(query(collection(db, 'matomaru_requests'), where('status', '==', 'open')));
    cwRequests = [];
    snap.forEach(d => cwRequests.push(d.data()));
    cwRequests.sort((a, b) => (a.createdAtSec || 0) - (b.createdAtSec || 0));
  } catch (e) {
    console.warn(e);
    cwRequests = [];
  }
  renderCwRequests();
};
// 商品名からSKUを推測（商品マスタの商品名・SKUと照合。見つからなければ空）
function guessSku(name) {
  const n = normText(name).toLowerCase();
  if (!n) return '';
  const exact = masterItemsCache.find(m => normText(m.productName || m.product_name).toLowerCase() === n || String(m.id).toLowerCase() === n);
  if (exact) return exact.id;
  const part = masterItemsCache.filter(m => { const pn = normText(m.productName || m.product_name).toLowerCase(); return pn && (pn.includes(n) || n.includes(pn)); });
  return part.length === 1 ? part[0].id : '';
}
function renderCwRequests() {
  const sec = document.getElementById('cwInboxSection');
  const area = document.getElementById('cwInboxArea');
  if (!sec || !area) return;
  sec.classList.toggle('hidden', !cwRequests.length);
  if (!cwRequests.length) { area.innerHTML = ''; return; }
  const imported = new Set(uploadedFiles.filter(f => f.cwId).map(f => f.cwId));
  const opts = masterItemsCache.slice(0, 3000).map(m => `<option value="${escapeHtml(m.id)}">${escapeHtml(m.productName || m.product_name || '')}</option>`).join('');
  area.innerHTML = `<datalist id="cwSkuList">${opts}</datalist>
    <div style="display:flex;justify-content:flex-end;margin-bottom:8px"><button class="btn btn-ghost btn-sm" onclick="loadCwRequests()">🔄 最新にする</button></div>` +
    cwRequests.map((r, i) => {
      const rc = r.recipient || {};
      const items = (r.items && r.items.length) ? r.items : [];
      const chaku = r.payment === 'chaku' || r.invoiceType === '5';
      const carrier = (r.carrier === 'sagawa' ? '佐川・' + (chaku ? '着払い' : '元払い')
        : 'ヤマト・' + (chaku ? '着払い' : ({ '0': '発払い', '8': 'コンパクト', 'A': 'ネコポス' }[r.invoiceType] || '発払い')));
      return `<div class="cw-req" ${chaku ? 'style="border-left-color:var(--danger)"' : ''}>
        <div class="cw-req-head">${chaku ? '<span class="badge" style="background:var(--danger);color:#fff;border-radius:4px;padding:1px 6px;font-size:11px;font-weight:700">着払い</span>' : ''}<b>${escapeHtml(rc.name || '')}${rc.company ? '（' + escapeHtml(rc.company) + '）' : ''}</b>
          <code>${escapeHtml(r.id)}</code><span class="cw-req-meta">${escapeHtml(carrier)}・${escapeHtml(r.shop || '')}・${escapeHtml(r.roomName || '')}・${escapeHtml(r.by || '')}</span></div>
        <div class="cw-req-addr">〒${escapeHtml(rc.zip || '')} ${escapeHtml(rc.address || '')} ${escapeHtml(rc.building || '')}　TEL ${escapeHtml(rc.tel || '（なし）')}</div>
        ${r.memo ? `<div class="cw-req-meta">メモ：${escapeHtml(r.memo)}</div>` : ''}
        ${items.length ? `<table><thead><tr><th>商品名（チャット）</th><th style="width:40%">SKU（商品マスタ）</th><th style="width:60px">数量</th></tr></thead><tbody>
          ${items.map((it, j) => `<tr><td>${escapeHtml(it.name)}</td>
            <td><input id="cwsku_${i}_${j}" list="cwSkuList" value="${escapeHtml(guessSku(it.name))}" placeholder="SKUを選ぶ（空欄は未登録扱い）"></td>
            <td><input id="cwqty_${i}_${j}" type="number" min="1" value="${Number(it.qty) || 1}"></td></tr>`).join('')}
          </tbody></table>` : '<div class="cw-req-meta">商品の指定なし</div>'}
        <div class="cw-btns">
          <button class="btn btn-ghost btn-sm" onclick="cancelCwRequest(${i})">削除</button>
          <button class="btn btn-primary btn-sm" onclick="importCwRequest(${i})" ${imported.has(r.id) ? 'disabled' : ''}>${imported.has(r.id) ? '取り込み済み' : '取り込む'}</button>
        </div>
      </div>`;
    }).join('');
}
function prefOf(addr) {
  const m = normText(addr).match(/^(東京都|北海道|(?:京都|大阪)府|.{2,3}県)/);
  return m ? m[1] : '';
}
window.importCwRequest = async function (i) {
  const r = cwRequests[i];
  if (!r) return;
  const rc = r.recipient || {};
  const sender = getCwSender();
  const shop = normText(r.shop) || sender.name;
  if (!sender.tel || !sender.zip || !sender.addr) {
    alert('ご依頼主（差出人）の電話番号・郵便番号・住所を、下の「ご依頼主の設定」に入れてください。');
    document.querySelector('#cwInboxSection details').open = true;
    return;
  }
  const orderNo = r.id;
  const items = (r.items || []).map((it, j) => ({
    name: it.name,
    sku: (document.getElementById(`cwsku_${i}_${j}`) || {}).value || '',
    qty: Math.max(1, parseInt((document.getElementById(`cwqty_${i}_${j}`) || {}).value, 10) || 1)
  }));
  const label = normText(r.itemLabel) || (items[0] ? items[0].name : '');

  // 受注CSVの行（商品ごと）
  const mkOrderRow = (it, j) => {
    const row = Array(46).fill('');
    row[COL.SHOP] = shop;
    row[COL.ORDER] = orderNo;
    row[COL.KOBAN] = `${j + 1}-0`;
    row[COL.NAME_ALT] = rc.name || '';
    row[COL.MEMO] = r.memo || '';
    row[COL.SKU] = it ? it.sku.trim() : '';
    row[COL.ITEM] = it ? it.name : '';
    row[COL.QTY] = it ? String(it.qty) : '';
    row[COL.NAME] = rc.name || '';
    row[COL.PREF] = prefOf(rc.address);
    return row;
  };
  const orderRows = items.length ? items.map(mkOrderRow) : [mkOrderRow(null, 0)];

  // 送り状CSVの行
  let shipFile;
  if (r.carrier === 'sagawa') {
    const sFile = uploadedFiles.find(f => f.type === 'sagawa' && !f.cwId);
    const tpl = getAllSagawaRows().find(x => !x.__cw) || null;
    if (!tpl) { alert('佐川で出すには、先にいつもの佐川CSVを1つ読み込んでください（e飛伝の設定値を合わせるために使います）。'); return; }
    const row = [...tpl];
    // お届け先・品名・クール・日時はいったん空に（荷姿・個数・便種などの設定値は見本のまま）
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 22, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, SG.COOL, SG.DATE, SG.TIME].forEach(c => { if (c < row.length) row[c] = ''; });
    row[SG.MGMT] = orderNo;
    row[SG.TEL] = cleanPhone(rc.tel);
    row[SG.ZIP] = String(rc.zip || '').replace(/[^0-9]/g, '');
    const a = fitAddressFields([rc.address, rc.building].filter(Boolean).join(' '), [32, 32, 32]);
    [row[SG.ADDR1], row[SG.ADDR2], row[SG.ADDR3]] = a.fields;
    row[SG.NAME1] = cutByWidth(normText(rc.name), 32);
    row[SG.NAME2] = cutByWidth(normText(rc.company), 32);
    row[SG.S_TEL] = cleanPhone(sender.tel);
    row[SG.S_ZIP] = sender.zip;
    const sa = splitIntoFields(sender.addr, [32, 32]);
    [row[SG.S_ADDR1], row[SG.S_ADDR2]] = sa.fields;
    row[SG.S_NAME1] = cutByWidth(shop, 32);
    row[SG.ITEM1] = cutByChars(label, SAGAWA_ITEM_MAX);
    row[SG.ITEM2] = sagawaOrderItem(orderNo);
    // 元着区分（1=元払い／2=着払い）。列の位置は読み込んだ佐川CSVの見出しから探す
    const hdr = sFile ? sFile.header : [];
    const payIdx = hdr.findIndex(h => String(h).includes('元着区分'));
    if (r.payment === 'chaku') {
      if (payIdx === -1) { alert('佐川CSVの見出しに「元着区分」の列が見つからないため、着払いにできませんでした。e飛伝で着払いに直してください。'); }
      else { while (row.length <= payIdx) row.push(''); row[payIdx] = '2'; }
    } else if (payIdx !== -1 && String(row[payIdx] || '').trim() === '2') row[payIdx] = '1';   // 見本が着払いだった時は元払いに戻す
    row.__cw = true;
    shipFile = { type: 'sagawa', header: sFile ? sFile.header : [], rows: [row] };
  } else {
    const tpl = getAllYamatoRows().find(x => /^[0-9A-Z]$/.test(String(x[1] || '').trim())) || null;
    const tv = c => tpl && tpl[c] !== undefined ? String(tpl[c]).trim() : '';
    const row = Array(Math.max(B2.DROP_LOC + 1, tpl ? tpl.length : 0)).fill('');
    row[B2.MGMT] = orderNo;
    row[B2.TYPE] = (r.payment === 'chaku' || r.invoiceType === '5') ? '5' : (r.invoiceType || '0');   // 5＝着払い
    row[B2.COOL] = '0';
    row[B2.SHIP_DATE] = getTodayString();
    row[B2.TEL] = cleanPhone(rc.tel);
    row[B2.ZIP] = String(rc.zip || '').replace(/[^0-9]/g, '');
    if (widthOf(normText(rc.address)) <= 64) {
      row[B2.ADDR] = normText(rc.address);
      const rest = fitAddressFields([rc.building, rc.company].filter(Boolean).join(' '), [32, 50, 50]);
      [row[B2.APT], row[B2.CO1], row[B2.CO2]] = rest.fields;
    } else {
      const all = fitAddressFields([rc.address, rc.building, rc.company].filter(Boolean).join(' '), [64, 32, 50, 50]);
      [row[B2.ADDR], row[B2.APT], row[B2.CO1], row[B2.CO2]] = all.fields;
    }
    row[B2.NAME] = cutByWidth(normText(rc.name), 32);
    row[B2.S_TEL] = cleanPhone(sender.tel);
    row[B2.S_ZIP] = sender.zip;
    const sa = splitIntoFields(sender.addr, [64, 32]);
    [row[B2.S_ADDR], row[B2.S_APT]] = sa.fields;
    row[B2.S_NAME] = cutByWidth(shop, 32);
    row[B2.ITEM1] = cutByWidth(label, 50);
    row[B2.ITEM2] = cutByWidth('No:' + orderNo, 50);
    row[B2.BILL_CODE] = YAMATO_BILL_CODE;
    row[B2.BILL_CLASS] = tv(B2.BILL_CLASS);
    row[B2.FARE_NO] = tv(B2.FARE_NO) || '01';
    shipFile = { type: 'yamato', header: [], rows: [row] };
  }

  const stamp = Date.now().toString(36);
  uploadedFiles.push({ id: 'cwo_' + stamp, cwId: r.id, name: `コックピット依頼 ${r.id}（受注）`, type: 'order', header: [], rows: orderRows });
  uploadedFiles.push({ id: 'cws_' + stamp, cwId: r.id, name: `コックピット依頼 ${r.id}（${r.carrier === 'sagawa' ? '佐川' : 'ヤマト'}）`, type: shipFile.type, header: shipFile.header, rows: shipFile.rows });
  updateAccumulatedData(true);
  try {
    await setDoc(doc(db, 'matomaru_requests', r.id), { status: 'imported', importedAt: new Date().toISOString(), importedSkus: items.map(it => it.sku) }, { merge: true });
  } catch (e) { console.warn(e); toast('取り込みましたが、依頼の状態を更新できませんでした'); }
  cwRequests.splice(i, 1);
  renderCwRequests();
  toast(`${r.id} を取り込みました（下の一覧に入りました）`);
};
window.cancelCwRequest = async function (i) {
  const r = cwRequests[i];
  if (!r || !confirm(`${r.id}（${(r.recipient || {}).name || ''}）の依頼を削除しますか？`)) return;
  try {
    await setDoc(doc(db, 'matomaru_requests', r.id), { status: 'cancelled', cancelledAt: new Date().toISOString() }, { merge: true });
    cwRequests.splice(i, 1);
    renderCwRequests();
  } catch (e) { alert('削除できませんでした：' + e.message); }
};

function getTodayString() {
  const d = new Date();
  return `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`;
}

/* ---------- 発行済みデータ（共有の記録 shipments） ----------
   コックピット（🚚 送り状）・配送管理アプリと同じ保存先・同じ形：shipments/{yamato|sagawa}_{伝票番号}
   保存にはGoogleログインが要る（共有の記録はログインした人だけが読み書きできる）
   同じ内容の送り状はもう一度書き込まない（その出荷日の記録を読んで見比べる） */
const issuedAuth = getAuth(app);
let issuedUser = null;
onAuthStateChanged(issuedAuth, u => {
  issuedUser = u; issuedRenderLogin(); if (typeof rbRenderInfo === 'function') rbRenderInfo();
  if (u) {
    if (!masterItemsCache.length) loadMasterItems().then(() => loadCwRequests());
    loadShipCancelSet(true).then(() => {
      if (getAllOrderRows().length) updateAccumulatedData(true);
    });
  }
  // ログイン必須：ログインしていなければ画面を覆う
  const g = document.getElementById('loginGate'); if (g) g.style.display = u ? 'none' : 'flex';
});
(() => {
  const b = document.getElementById('gateLoginBtn'); if (!b) return;
  b.onclick = () => {
    document.getElementById('gateErr').textContent = '';
    const pr = new GoogleAuthProvider(); pr.setCustomParameters({ prompt:'select_account' });
    signInWithPopup(issuedAuth, pr).catch(e => { if (!/popup-closed|cancelled-popup/.test(e.code || '')) document.getElementById('gateErr').textContent = 'ログインできませんでした：' + e.message; });
  };
})();
function issuedRenderLogin(){
  // 出荷処理タブにも、ログインの状態とボタンを出す（受注CSVを別のパソコン・チェックリスト用に残すにはログインが要る）
  const mb = document.getElementById('mainLoginBox');
  if (mb) {
    mb.innerHTML = issuedUser
      ? `<span style="color:#1e8e4f">✓ ログイン中（${escapeHtml(issuedUser.email || '')}）：受注CSVは出荷通知用に残ります</span>`
      : `<span style="color:#b9770e;font-weight:700">⚠ ログインしていません。受注CSVがチェックリスト・別のパソコンから使えません。</span> <button class="btn btn-sm" id="mainLoginBtn">Googleでログイン</button>`;
    const mbtn = document.getElementById('mainLoginBtn');
    if (mbtn) mbtn.onclick = () => { const pr = new GoogleAuthProvider(); pr.setCustomParameters({ prompt:'select_account' }); signInWithPopup(issuedAuth, pr).catch(e => { if (!/popup-closed|cancelled-popup/.test(e.code || '')) alert('ログインできませんでした：' + e.message); }); };
  }
  const box = document.getElementById('issuedLoginBox'); if (!box) return;
  box.innerHTML = issuedUser
    ? `<p style="margin:0 0 8px;font-size:12px;color:#5d6b77">ログイン中：${escapeHtml(issuedUser.email || issuedUser.displayName || '')}</p>`
    : `<div style="background:#fff8e8;border:1px solid #d68910;border-radius:8px;padding:10px;margin-bottom:10px;font-size:13px">保存するには、初回だけ社内のGoogleアカウントでログインしてください。<button class="btn btn-sm" id="issuedLoginBtn" style="margin-left:8px">Googleでログイン</button></div>`;
  const b = document.getElementById('issuedLoginBtn');
  if (b) b.onclick = () => { const pr = new GoogleAuthProvider(); pr.setCustomParameters({ prompt:'select_account' }); signInWithPopup(issuedAuth, pr).catch(e => { if (!/popup-closed|cancelled-popup/.test(e.code || '')) alert('ログインできませんでした：' + e.message); }); };
}
// 発行済みCSVの読み取り：中身は issued-csv.js（まとまるくん・cloudfandingで共通。コックピットと同じ読み方）
function issuedReadText(file){ return IssuedCsv.readText(file); }
function issuedParseCsv(text){ return IssuedCsv.parse(text); }
function issuedDate(s){ return IssuedCsv.date(s); }
function issuedRowsFromCsv(rows, fileName){ return IssuedCsv.fromRows(rows, fileName); }
// 送り状の照合キー：中身は ship-keys.js（まとまるくん・USくん・梱包くん・依頼くんで共通）
const shipNormK = s => ShipKeys.norm(s);
const shipNormNameK = s => ShipKeys.normName(s);
function shipNosK(texts){ return ShipKeys.nosFromTexts(texts); }
function shipKeysK(r){ return ShipKeys.keys(r); }   // コックピットのサーバー（shipKeys）と同じ作り方
// このパソコンで保存した送り状の控え（localStorage・30日）。同じ内容の送り状は、読みにも書きにも行かない
//   まとまるくん・USくんで共通（同じ置き場所・同じ作り方）。別のパソコンで同じCSVを入れたときだけ、書き込みが重複する（中身は同じなので問題なし）
const SHIP_SAVED_KEY = 'ship_saved_v1';
function shipSavedLoad(){ try { return JSON.parse(localStorage.getItem(SHIP_SAVED_KEY) || '{}') || {}; } catch (e) { return {}; } }
function shipSavedStore(m){
  const lim = Math.floor(Date.now() / 1000) - 30 * 86400;
  Object.keys(m).forEach(k => { if (!m[k] || (m[k][1] || 0) < lim) delete m[k]; });
  try { localStorage.setItem(SHIP_SAVED_KEY, JSON.stringify(m)); } catch (e) { console.warn('ship_saved', e); }
}
function shipSig(d){
  const s = [d.carrier, d.tracking, d.type, d.date, d.name, d.orderNo, d.items, (d.nos || []).join(',')].map(v => String(v == null ? '' : v)).join('\u0001');
  let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return h.toString(36) + s.length.toString(36);
}
async function issuedSave(files){
  const box = document.getElementById('issuedResult');
  if (!issuedUser) { box.innerHTML = '<p style="color:#c0392b;font-weight:700">先にGoogleでログインしてください</p>'; return; }
  box.innerHTML = '<p>読み込み中…</p>';
  const all = {}, errors = [], deleted = {};
  for (const f of Array.from(files || [])) {
    try {
      const r = issuedRowsFromCsv(issuedParseCsv(await issuedReadText(f)), f.name);
      if (r.error) errors.push(r.error); else if (!r.rows.length) errors.push(`${f.name}：送り状の行が見つかりませんでした`);
      r.rows.forEach(x => { all[x.carrier + '_' + x.tracking] = x; });
      (r.deleted || []).forEach(x => { deleted[x.carrier + '_' + x.tracking] = x; });
    } catch (e) { errors.push(e.message); }
  }
  const list = Object.entries(all).map(([id, r]) => {
    const texts = r.texts.slice(0, 8);
    const data = { carrier:r.carrier, carrierName: r.carrier === 'sagawa' ? '佐川急便' : 'ヤマト運輸', tracking:r.tracking, type:r.type || '',
      date:r.date, name:r.name.slice(0, 60), tel:String(r.tel || '').slice(0, 30), zip:String(r.zip || '').replace(/\D/g, '').slice(0, 10),
      orderNo:r.orderNo.slice(0, 60), managementNo:String(r.managementNo || r.orderNo || '').slice(0, 60), fixedNo:String(r.fixedNo || '').slice(0, 16), nos:shipNosK(texts), items:texts.join(' / ').slice(0, 300),
      file:String(r.file || '').slice(0, 100), importedAt:Math.floor(Date.now() / 1000), importedFrom:'まとまるくん', importedBy:issuedUser.email || '' };
    data.keys = shipKeysK({ tracking:data.tracking, orderNo:data.orderNo, managementNo:data.managementNo, fixedNo:data.fixedNo, name:data.name, texts, nos:data.nos });
    return { id, data };
  });
  Object.keys(all).forEach(id => delete deleted[id]);   // 同じ伝票番号が生きている行もあれば、取り消さない
  if (!list.length && !Object.keys(deleted).length) { box.innerHTML = errors.length ? `<p style="color:#c0392b">${errors.map(escapeHtml).join('<br>')}</p>` : '<p>送り状がありませんでした</p>'; return; }
  try {
    // このパソコンで保存済み・同じ内容の送り状は、読みにも書きにも行かない（Firestoreの読み取りを使わない）
    const saved = shipSavedLoad(), nowSec = Math.floor(Date.now() / 1000);
    const todo = list.filter(x => { const e = saved[x.id]; return !e || e[0] !== shipSig(x.data); });
    // e飛伝で削除された送り状：取り消しの印を付ける（このパソコンで一度付けたものは、もう書かない）
    const cx = Object.keys(deleted).filter(id => !(saved['cx:' + id]));
    const writes = [...todo.map(x => [x.id, x.data]),
      ...cx.map(id => [id, { canceled:true, canceledAt:nowSec, canceledBy:issuedUser.email || '', canceledReason:'e飛伝で削除' }])];
    for (let i = 0; i < writes.length; i += 400) {
      const batch = writeBatch(db);
      writes.slice(i, i + 400).forEach(([id, data]) => batch.set(doc(db, 'shipments', id), data, { merge:true }));
      await batch.commit();
    }
    todo.forEach(x => { saved[x.id] = [shipSig(x.data), nowSec]; });
    cx.forEach(id => { saved['cx:' + id] = ['1', nowSec]; });
    shipSavedStore(saved);
    const frozenN = await registerFrozenFromIssued(Object.values(all));
    const y = list.filter(x => x.data.carrier === 'yamato').length;
    box.innerHTML = (errors.length ? `<p style="color:#c0392b">${errors.map(escapeHtml).join('<br>')}</p>` : '')
      + `<p style="font-weight:700;color:#1e8e4f">✓ ${list.length}件（ヤマト ${y}・佐川 ${list.length - y}）を確認しました：新しく保存 ${todo.length}件${list.length - todo.length ? `・保存済みのためそのまま ${list.length - todo.length}件` : ''}</p>`
      + (cx.length ? `<p style="font-weight:700;color:#b9770e">e飛伝で削除された送り状 ${cx.length}件を、取り消し済みにしました（出荷通知・紐づけに使いません）</p>` : '')
      + (frozenN ? `<p style="font-weight:700;color:#2874a6">❄️ 冷凍の送り状 ${frozenN}件を、チェックリストの冷凍件数に反映しました</p>` : '');
    toast(`発行済みデータを保存しました（新しく ${todo.length}件）`);
  } catch (e) {
    box.innerHTML = `<p style="color:#c0392b;font-weight:700">保存できませんでした：${escapeHtml(e.message)}（Firestoreのルールで shipments の読み書きを許可してください）</p>`;
  }
}
(() => {
  const drop = document.getElementById('issuedDrop'), input = document.getElementById('issuedFile');
  if (!drop || !input) return;
  input.addEventListener('change', () => { issuedSave(input.files); input.value = ''; });
  ['dragenter','dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.style.borderColor = '#0f5f8a'; }));
  ['dragleave','drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.style.borderColor = ''; }));
  drop.addEventListener('drop', e => { if (e.dataTransfer && e.dataTransfer.files.length) issuedSave(e.dataTransfer.files); });
  issuedRenderLogin();
})();

/* ---------- Robot-in 出荷通知CSV ----------
   受注CSV（出荷処理タブで読み込んだもの）× 共有の記録 shipments（その出荷日・キャンセル済みは除く）を受注番号で紐づける
   アカウントは受注CSVの見出しで見分ける：メディは「Ri_skuコード」など Ri_ で始まる列がある。ロジにはない
   書き換える列：H ステータスコード・AZ 出荷完了日・BD 配送会社・BE 送り状番号（配送方法などはそのまま） */
const RB_DEFAULT = 'ロジ=120\nメディ=212';
function rbStatuses(){
  const map = {};
  String(document.getElementById('rbStatus').value || '').split(/\r?\n/).forEach(l => {
    const m = l.match(/^\s*(.+?)\s*[=＝:：]\s*(-?\d+)\s*$/); if (m) map[m[1]] = m[2];
  });
  return map;
}
function rbAccOf(header){ return (header || []).some(h => /^Ri_/.test(String(h || '').trim())) ? 'メディ' : 'ロジ'; }
function rbIsOrderFile(f){ return f && f.type === 'order' && !f.cwId && f.header && f.header.length > 56; }
// ピック数算出などで読み込んだ受注CSVを、日付ごとに残す。14日たったら消す
//  ・このブラウザ（IndexedDB）：読み書きの回数は0
//  ・Firestore robotinOrders：別のパソコンでも出荷通知を作れるように。1ファイル＝1〜数ドキュメント（行ごとには書かない）
//    ログインしているときだけ。データはJSONの文字列で、25万文字ごとに分ける（1ドキュメント1MBまでのため）
const RB_DB = 'matomaru_robotin', RB_STORE = 'orders', RB_KEEP_DAYS = 14;
function rbYmd(d){ d = d || new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }
function rbDb(){
  return new Promise((resolve, reject) => {
    if (!window.indexedDB) { reject(new Error('このブラウザでは保存できません')); return; }
    const rq = indexedDB.open(RB_DB, 1);
    rq.onupgradeneeded = () => { const st = rq.result.createObjectStore(RB_STORE, { keyPath:'id' }); st.createIndex('date', 'date'); };
    rq.onsuccess = () => resolve(rq.result); rq.onerror = () => reject(rq.error);
  });
}
async function rbKeep(f){
  if (!rbIsOrderFile(f)) return;
  try {
    const db2 = await rbDb(), date = rbYmd();
    const tx = db2.transaction(RB_STORE, 'readwrite'), st = tx.objectStore(RB_STORE);
    // 同じ日に同じ名前のファイルを入れ直したときは上書き
    st.put({ id: date + '|' + f.name, date, name: f.name, header: f.header, rows: f.rows, savedAt: Date.now() });
    const limit = Date.now() - RB_KEEP_DAYS * 86400000;
    st.openCursor().onsuccess = e => { const c = e.target.result; if (!c) return; if ((c.value.savedAt || 0) < limit) c.delete(); c.continue(); };
    await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); });
  } catch (e) { console.warn('受注CSVをブラウザに残せませんでした', e); }
  await rbKeepCloud(f);
  rbRenderInfo();
}
function rbHash(str){ let h = 5381; for (const ch of String(str)) h = ((h << 5) + h + ch.codePointAt(0)) >>> 0; return h.toString(36); }
async function rbKeepCloud(f){
  if (!issuedUser) { rbCloudNote = '別のパソコンでも使うには、「発行済みデータ」タブでGoogleログインしてから受注CSVを読み込んでください'; return; }
  try {
    const date = rbYmd(), savedAt = Date.now(), json = JSON.stringify({ header:f.header, rows:f.rows }), SIZE = 250000;
    const parts = Math.max(1, Math.ceil(json.length / SIZE)), base = date + '_' + rbHash(f.name);
    const batch = writeBatch(db);
    for (let i = 0; i < parts; i++) batch.set(doc(db, 'robotinOrders', base + '_' + i), { date, name:f.name.slice(0, 120), part:i, parts, savedAt, savedBy: issuedUser.email || '', data: json.slice(i * SIZE, (i + 1) * SIZE) });
    await batch.commit();
    rbCloudNote = ''; rbCloudCache = null;
    // 14日より前のものは、1日1回だけ消す
    const today = rbYmd(); let last = ''; try { last = localStorage.getItem('mm_robot_purge') || ''; } catch (_) {}
    if (last !== today) {
      const limit = rbYmd(new Date(Date.now() - RB_KEEP_DAYS * 86400000));
      const old = await getDocs(query(collection(db, 'robotinOrders'), where('date', '<', limit)));
      if (!old.empty) { const b2 = writeBatch(db); old.forEach(d => b2.delete(d.ref)); await b2.commit(); }
      try { localStorage.setItem('mm_robot_purge', today); } catch (_) {}
    }
  } catch (e) { rbCloudNote = '別のパソコン用に保存できませんでした：' + e.message + '（Firestoreのルールで robotinOrders の読み書きを許可してください）'; console.warn(e); }
}
let rbCloudNote = '';
let rbCloudCache = null;   // 画面の表示のたびに読まないよう、5分はそのまま使う（作るときは読み直す）
async function rbKeptCloud(date, fresh){
  if (!issuedUser) return [];
  if (!fresh && rbCloudCache && rbCloudCache.date === date && Date.now() - rbCloudCache.at < 300000) return rbCloudCache.list;
  const snap = await getDocs(query(collection(db, 'robotinOrders'), where('date', '==', date)));
  const by = new Map();
  snap.forEach(d => { const v = d.data(); const g = by.get(v.name) || {}; (g[v.savedAt] = g[v.savedAt] || []).push(v); by.set(v.name, g); });
  const out = [];
  by.forEach((g, name) => {
    const latest = Math.max(...Object.keys(g).map(Number)), list = g[latest].sort((a, b) => a.part - b.part);
    if (list.length !== list[0].parts) return;   // 途中までしかないものは使わない
    try { const o = JSON.parse(list.map(x => x.data).join('')); out.push({ date, name, header:o.header, rows:o.rows, savedAt:latest, by:list[0].savedBy }); } catch (_) {}
  });
  rbCloudCache = { date, at: Date.now(), list: out };
  return out;
}
async function rbKept(date){
  try {
    const db2 = await rbDb();
    return await new Promise((resolve, reject) => {
      const rq = db2.transaction(RB_STORE).objectStore(RB_STORE).index('date').getAll(date);
      rq.onsuccess = () => resolve(rq.result || []); rq.onerror = () => reject(rq.error);
    });
  } catch (e) { console.warn(e); return []; }
}
// 出荷通知に使う受注CSV：その日にこのブラウザに残したもの＋いま読み込んでいるもの（同じ名前は1つに）
async function rbOrderFiles(date, fresh){
  const map = new Map();
  try { (await rbKeptCloud(date, fresh)).forEach(f => map.set(f.name, { name:f.name, header:f.header, rows:f.rows, kept:true, by:f.by })); }
  catch (e) { rbCloudNote = '別のパソコンで読み込んだ受注CSVを読めませんでした：' + e.message; }
  (await rbKept(date)).forEach(f => map.set(f.name, { name:f.name, header:f.header, rows:f.rows, kept:true }));
  uploadedFiles.filter(rbIsOrderFile).forEach(f => map.set(f.name, { name:f.name, header:f.header, rows:f.rows, kept:false }));
  return [...map.values()];
}
function rbRecipient(src, header){
  const find = re => (header || []).findIndex(h => re.test(String(h || '').trim()));
  const ci = find(/^(お届け先名称|お届け先名)[１1]?$/);
  const ti = find(/^お届け先電話番号(?:枝番)?$/);
  const zi = find(/^お届け先郵便番号$/);
  return { name:ci >= 0 ? src[ci] : '', tel:ti >= 0 ? src[ti] : '', postal:zi >= 0 ? src[zi] : '' };
}
function rbResolveShipmentCandidates(ships, exactCandidates, key, src, header){
  const recipient = rbRecipient(src, header);
  const sagawa = ShipKeys.resolveSagawaOrder(ships, key, recipient);
  const exact = exactCandidates || [];
  if (sagawa.length) {
    const other = exact.filter(x => x.carrier !== 'sagawa');
    return [...other, ...sagawa];
  }
  return exact;
}
async function rbRenderInfo(){
  const el = document.getElementById('rbInfo'); if (!el) return;
  const date = (document.getElementById('rbDate') || {}).value || rbYmd();
  const fs = await rbOrderFiles(date);
  if (!fs.length) { el.innerHTML = `<span style="color:#5d6b77">${escapeHtml(date)} に読み込んだ受注CSVがありません。「出荷処理」タブで受注CSVを読み込むと${RB_KEEP_DAYS}日間残り、ここで使えます（ログインしていれば別のパソコンでも）。</span>` + (rbCloudNote ? `<div style="color:#b9770e;margin-top:4px">⚠ ${escapeHtml(rbCloudNote)}</div>` : ''); return; }
  const st = rbStatuses();
  el.innerHTML = `<div style="margin-bottom:2px">使う受注CSV（${escapeHtml(date)} に読み込んだもの）</div>` + fs.map(f => { const a = rbAccOf(f.header);
    return `・${escapeHtml(f.name)}（${f.rows.length}行${f.by ? '・' + escapeHtml(f.by) : ''}）→ <b>${a}</b>` + (st[a] ? `：ステータス ${st[a]}` : ' <span style="color:#c0392b;font-weight:700">ステータスコードが未設定です</span>'); }).join('<br>')
    + (rbCloudNote ? `<div style="color:#b9770e;margin-top:4px">⚠ ${escapeHtml(rbCloudNote)}</div>` : '');
}
async function rbMake(){
  const out = document.getElementById('rbResult');
  const st = rbStatuses(), date = document.getElementById('rbDate').value;
  const rbOnlyPackedEl = document.getElementById('rbOnlyPacked');
  const rbOnlyPacked = rbOnlyPackedEl ? rbOnlyPackedEl.checked : true;
  const fs = date ? await rbOrderFiles(date, true) : [];
  if (date && !fs.length) { alert(date + ' に読み込んだ受注CSVがありません。「出荷処理」タブで受注CSVを読み込んでください'); return; }
  if (!issuedUser) { alert('共有の記録を読むには、上の「Googleでログイン」を押してください'); return; }
  if (!date) { alert('送り状の出荷日を選んでください'); return; }
  const accs = [...new Set(fs.map(f => rbAccOf(f.header)))];
  const noSt = accs.filter(a => !st[a]);
  if (noSt.length) { alert(`${noSt.join('・')}のステータスコードを入れてください（例：${noSt[0]}=212）`); return; }
  if (!confirm(accs.map(a => `${a}：ステータス ${st[a]}`).join('\n') + `\n\n出荷日 ${date} の送り状で、出荷通知CSVを作ります。よろしいですか？` + (rbOnlyPacked ? '\n\n※ 梱包アプリ完了済みの注文のみ出力します' : ''))) return;
  out.textContent = '共有の記録を読み込み中…';
  const rbMultiList = []; document.getElementById('rbMulti').innerHTML = '';
  let ships = [];
  try {
    const snap = await getDocs(query(collection(db, 'shipments'), where('date', '==', date)));
    snap.forEach(d => ships.push(d.data()));
  } catch (e) { out.textContent = '共有の記録を読めませんでした：' + e.message; return; }
  const canceled = ships.filter(x => x.canceled).length;
  // US吉田様の送り状（品名に「(No.○○)」があるもの）は使わない：出荷保留を外す必要があるのでUSくんで作る
  const usCount = ships.filter(x => !x.canceled && Array.isArray(x.nos) && x.nos.length).length;
  ships = ships.filter(x => !x.canceled && !(Array.isArray(x.nos) && x.nos.length));
  // 依頼まとめ管理で「キャンセル済み」にした受注番号
  const cxSet = new Set();
  try {
    const cs = await getDoc(doc(db, 'settings', 'ship_cancels'));   // 読み取り1回（依頼まとめ管理がまとめて書く）
    Object.entries((cs.exists() && cs.data().keys) || {}).forEach(([k, v]) => {
      [k, v && (v.orderNo || v.word)].forEach(raw => { const n = cleanOrderNoNormalized(raw); if (n) cxSet.add(n); });
    });
  } catch (e) { out.textContent = 'キャンセル済みの受注番号を読めませんでした：' + e.message; return; }
  // 欠品で保留中の注文（holds）と、保留を解除した注文（carry）：settings/ship_holds・読み取り1回
  let holdSet = new Set(), holdCarry = {};
  try { const hd = await getDoc(doc(db, 'settings', 'ship_holds')); holdSet = new Set(Object.keys((hd.exists() && hd.data().holds) || {}).map(cleanOrderNoNormalized)); holdCarry = (hd.exists() && hd.data().carry) || {}; }
  catch (e) { out.textContent = '欠品保留の記録を読めませんでした：' + e.message; return; }
  // 梱包アプリ完了済みの受注番号（packProgress/{YYYY-MM-DD}）
  const packedSet = new Set();
  if (rbOnlyPacked) {
    const shiftYmd = (ymd, amount) => {
      const d = new Date(ymd + 'T00:00:00');
      d.setDate(d.getDate() + amount);
      return rbYmd(d);
    };
    const today = rbYmd();
    const earlier = date < today ? date : today;
    const later = date > today ? date : today;
    const fromDate = shiftYmd(earlier, -RB_KEEP_DAYS);
    const toDate = shiftYmd(later, RB_KEEP_DAYS);
    try {
      const ps = await getDocs(query(
        collection(db, 'packProgress'),
        where('date', '>=', fromDate),
        where('date', '<=', toDate)
      ));
      ps.forEach(d => {
        const done = d.data().done || {};
        Object.keys(done).forEach(k => {
          const normalized = cleanOrderNoNormalized(k);
          if (!normalized) return;
          packedSet.add(normalized);
          let cancelKey = normalized;
          if (typeof ShipKeys !== 'undefined' && typeof ShipKeys.cancelKey === 'function') cancelKey = ShipKeys.cancelKey(k);
          if (cancelKey) packedSet.add(cancelKey);
        });
      });
    } catch (e) {
      out.textContent = '梱包アプリの完了記録を読めませんでした：' + e.message;
      return;
    }
  }
  const packedHas = orderNo => {
    const normalized = cleanOrderNoNormalized(orderNo);
    if (!normalized) return false;
    if (packedSet.has(normalized)) return true;
    if (typeof ShipKeys !== 'undefined' && typeof ShipKeys.cancelKey === 'function') {
      return packedSet.has(ShipKeys.cancelKey(normalized)) || packedSet.has(ShipKeys.cancelKey(orderNo));
    }
    return false;
  };
  const carryNotes = [];
  const allNotPacked = new Set();
  const byOrder = new Map();
  // お客様管理番号のほか、品名・記事の欄ひとつずつも照合する
  // 佐川は固定の16桁（発行済みCSVの「No:受注番号」から計算したもの・印字されたもの）で紐づける
  ships.forEach(x => {
    const ks = new Set();
    // 佐川は固定16桁（fixedNo）だけを照合キーに使う。受注番号・管理番号へフォールバックしない。
    if (x.carrier === 'sagawa') {
      const fixed = cleanOrderNoNormalized(x.fixedNo);
      if (/^\d{16}$/.test(fixed)) ks.add(fixed);
    } else {
      ks.add(cleanOrderNoNormalized(x.orderNo));
      ks.add(cleanOrderNoNormalized(x.managementNo));
      ks.add(cleanOrderNoNormalized(x.fixedNo));
    }
    if (x.carrier !== 'sagawa') {
      String(x.items || '').split(' / ').forEach(t => { const v = segOrderNo(t); if (v) ks.add(cleanOrderNoNormalized(v)); });
    }
    ks.forEach(k => { if (!k) return; if (!byOrder.has(k)) byOrder.set(k, []); byOrder.get(k).push(x); });
  });
  const now = new Date(), today = `${now.getFullYear()}/${String(now.getMonth() + 1).padStart(2, '0')}/${String(now.getDate()).padStart(2, '0')}`;
  const log = [`出荷日 ${date} の送り状：${ships.length}件` + (canceled ? `（キャンセルで取消済みの ${canceled}件は使いません）` : '') + (usCount ? `（US吉田様の ${usCount}件はUSくんで作るので外しました）` : '')];
  const used = new Set(), plans = [];
  // この日にもう出した注文（robotinNotified/{日付}）。追加の依頼で作り直すときは、新しい注文だけにする
  const nref = doc(db, 'robotinNotified', date);
  let prev = new Set();
  try { const ns = await getDoc(nref); prev = new Set((ns.exists() && ns.data().keys) || []); } catch (e) { console.warn('robotinNotified', e); }
  accs.forEach(acc => {
    const files = fs.filter(f => rbAccOf(f.header) === acc);
    const header = [...files[0].header]; while (header.length <= 56) header.push('');
    const rows = [], none = [], multi = [], done = new Set(), cx = new Set(), held = new Set();
    const notPacked = new Set();
    let y = 0, sg = 0; const seen = new Set();
    const rowSeen = new Set();
    files.forEach(f => f.rows.forEach(src => {
      const key = cleanOrderNoNormalized(src[5]); if (!key) return;
      const rk = [src[1], src[6], src[29]].join('|'); if (rowSeen.has(rk)) return; rowSeen.add(rk);   // 同じ行が2つのファイルにあれば1つに
      // 発送済み（2）・キャンセルなど（マイナス）の注文は対象にしない
      const code = String(src[7] || '').trim();
      if (code === '2' || /^-/.test(code)) { done.add(key); return; }
      if (cxSet.has(key)) { cx.add(String(src[5]).trim()); return; }   // キャンセル済みの受注番号
      if (holdSet.has(key)) { held.add(String(src[5]).trim()); return; }   // 梱包くんで欠品で保留にした注文
      if (rbOnlyPacked && !packedHas(src[5]) && !packedHas(key)) {
        const orderNo = String(src[5]).trim();
        notPacked.add(orderNo);
        allNotPacked.add(orderNo);
        return;
      }
      const list = rbResolveShipmentCandidates(ships, byOrder.get(key), key, src, f.header);
      if (!list || !list.length) { if (!seen.has(key)) none.push(String(src[5]).trim()); seen.add(key); return; }
      const pick = list.slice().sort((a, b) => (b.importedAt || 0) - (a.importedAt || 0))[0];   // 作り直しがあれば、あとから取り込んだほう
      if (!seen.has(key)) {
        if (list.length > 1) { multi.push(`${String(src[5]).trim()}（${list.length}件 → ${pick.tracking}）`); rbMultiList.push({ orderNo:String(src[5]).trim(), list, pick }); }
        pick.carrier === 'sagawa' ? sg++ : y++;
      }
      seen.add(key); list.forEach(x => used.add(x.carrier + x.tracking));
      const row = [...src]; while (row.length <= 56) row.push('');
      row[7] = st[acc]; row[51] = today; row[55] = pick.carrier === 'sagawa' ? '佐川急便' : 'ヤマト運輸'; row[56] = pick.tracking;
      rows.push({ key, carrier: pick.carrier, row });
    }));
    const n = y + sg;
    const pl = { acc, header, rows, files, logAt: log.length + 1 };
    plans.push(pl);
    log.push('', `■ ${acc}（ステータス ${st[acc]}）：${n}件（ヤマト ${y}・佐川 ${sg}）`);
    if (multi.length) log.push('  ℹ️ 送り状が複数ある注文（あとから取り込んだほうを使用）：' + multi.join('、'));
    if (done.size) log.push(`  ・発送済み・キャンセルなどのため外した注文：${done.size}件`);
    if (cx.size) log.push(`  ・依頼まとめ管理でキャンセル済みにした注文 ${cx.size}件を外しました：` + [...cx].join('、'));
    if (held.size) log.push(`  ・欠品で保留中の注文 ${held.size}件を外しました：` + [...held].join('、'));
    if (notPacked.size) log.push(`  ・梱包アプリ未完了のため外した注文 ${notPacked.size}件：` + [...notPacked].slice(0, 30).join('、') + (notPacked.size > 30 ? ' ほか' : ''));
    // 受注CSVはステータスをしぼらずに出してよいので、送り状がない注文は件数だけ出す
    if (none.length) log.push(`  ・この日の送り状がない注文（対象外）：${none.length}件` + (none.length <= 20 ? '（' + none.join('、') + '）' : ''));
    if (!n) log.push('  紐づけできた注文が0件のため、ファイルは作っていません');
  });
  // 欠品で保留を解除した注文（carry）：送り状を作った日のあとでも、ここで入れる
  const carried = [];   // { K, key }
  for (const [K, c] of Object.entries(holdCarry)) {
    const key = cleanOrderNoNormalized(K);
    if (cxSet.has(key)) continue;
    if (rbOnlyPacked && !packedHas(c.orderNo || K) && !packedHas(key)) {
      carryNotes.push(`${c.orderNo || K}：梱包アプリでの梱包がまだ完了していません`);
      continue;
    }
    if (plans.some(p => p.rows.some(r => r.key === key))) { carried.push({ K, key }); continue; }
    let srcFiles = fs.filter(f => f.rows.some(r => cleanOrderNoNormalized(r[5]) === key));
    if (!srcFiles.length && c.date) {
      srcFiles = (await rbOrderFiles(c.date, true)).filter(f => f.header && f.header.length > 56 && f.rows.some(r => cleanOrderNoNormalized(r[5]) === key));
    }
    if (!srcFiles.length) { carryNotes.push(`${c.orderNo || K}：受注CSVが残っていません（まとまるくんで受注CSVを読み込み直してください）`); continue; }
    const labels = [];
    (await getDocs(query(collection(db, 'shipments'), where('keys', 'array-contains', K)))).forEach(d => { const x = d.data(); if (!x.canceled && !(Array.isArray(x.nos) && x.nos.length)) labels.push(x); });
    if (!labels.length) { carryNotes.push(`${c.orderNo || K}：${c.remake ? '新しい送り状の発行済みCSVがまだ入っていません' : '送り状が見つかりません'}`); continue; }
    const pick = labels.sort((a, b) => (b.importedAt || 0) - (a.importedAt || 0))[0];
    const f = srcFiles[0], acc = rbAccOf(f.header);
    if (!st[acc]) { carryNotes.push(`${c.orderNo || K}：${acc}のステータスコードが未設定です`); continue; }
    let plan = plans.find(p => p.acc === acc);
    if (!plan) { const header = [...f.header]; while (header.length <= 56) header.push(''); plan = { acc, header, rows: [], files: [f] }; plans.push(plan); }
    f.rows.filter(r => cleanOrderNoNormalized(r[5]) === key).forEach(src => {
      const code = String(src[7] || '').trim(); if (code === '2' || /^-/.test(code)) return;
      const row = [...src]; while (row.length <= 56) row.push('');
      row[7] = st[acc]; row[51] = today; row[55] = pick.carrier === 'sagawa' ? '佐川急便' : 'ヤマト運輸'; row[56] = pick.tracking;
      plan.rows.push({ key, carrier: pick.carrier, row });
    });
    carried.push({ K, key });
  }
  if (carried.length) log.push('', `ℹ️ 欠品の保留を解除した注文 ${carried.length}件も入れます：` + carried.map(c => (holdCarry[c.K] && holdCarry[c.K].orderNo) || c.K).join('、'));
  if (carryNotes.length) log.push('', '⚠️ 保留を解除したが入れられなかった注文：\n  ' + carryNotes.join('\n  '));
  // 前回までに出した注文があれば、新しい分だけにするか選ぶ
  const allKeys = new Set(plans.flatMap(p => p.rows.map(r => r.key)));
  const oldKeys = [...allKeys].filter(k => prev.has(k)), newKeys = [...allKeys].filter(k => !prev.has(k));
  let onlyNew = false;
  if (oldKeys.length) {
    if (confirm(`出荷日 ${date} は、もう出荷通知CSVを作っています。\n前回までに出した ${oldKeys.length}件は外して、新しい ${newKeys.length}件だけ作ります。よろしいですか？\n（キャンセルを押すと、全部作り直すか選べます）`)) onlyNew = true;
    else if (!confirm(`前回までに出した注文も含めて、全部（${allKeys.size}件）作り直しますか？\n※ Robot-inで発送済みに移した注文を取り込むと、もう一度ステータス${Object.values(st).join('・')}に戻ります。ファイルをなくしたときだけ使ってください。`)) { out.textContent = log.join('\n') + '\n\nやめました（ファイルは作っていません）'; return; }
    log.push('', onlyNew ? `ℹ️ 前回までに出した ${oldKeys.length}件は外しました（新しい ${newKeys.length}件だけ）` : `ℹ️ 前回までに出した ${oldKeys.length}件も含めて、全部作り直しました`);
  }
  const doneKeys = new Set();
  plans.forEach(p => {
    const use = p.rows.filter(r => !onlyNew || !prev.has(r.key));
    if (!use.length) { if (p.rows.length) log.push(`  ${p.acc}：新しい注文がないため、ファイルは作っていません`); return; }
    const base = (p.files[0].name || 'order.csv').replace(/\.csv$/i, '');
    const warns = exportCsvGeneric([p.header, ...use.map(r => r.row)], `updated_status${st[p.acc]}_${p.acc}_${base}${onlyNew ? '_追加' : ''}.csv`, r => '受注番号 ' + r[5]);
    if (warns.length) log.push(`  ⚠️ ${p.acc}：Shift_JISにない文字を置き換えた行：\n  ` + warns.join('\n  '));
    use.forEach(r => doneKeys.add(r.key));
  });
  const carryDone = carried.filter(c => doneKeys.has(c.key));
  if (carryDone.length) { const del = {}; carryDone.forEach(c => { del[c.K] = deleteField(); }); try { await setDoc(doc(db, 'settings', 'ship_holds'), { carry: del }, { merge: true }); } catch (e) { console.warn('ship_holds', e); } }
  if (doneKeys.size) {   // チェックリストの「Robot-in 出荷通知」にレ点を付ける
    const ck = await checkChecklistRobot(date);
    if (ck === 'ok') log.push('', '✓ チェックリストの「Robot-in 出荷通知」にレ点を付けました');
    else if (ck === 'already') log.push('', '✓ チェックリストの「Robot-in 出荷通知」は、もうレ点が付いています');
    else if (ck === 'none') log.push('', '⚠️ チェックリストの記録が見つからず、レ点を付けられませんでした（チェックリストで手で付けてください）');
    else log.push('', '⚠️ チェックリストにレ点を付けられませんでした（' + ck.replace(/^error:/, '') + '）。チェックリストで手で付けてください');
    if (rbOnlyPacked && allNotPacked.size) log.push('', 'ℹ️ まだ梱包未完了の注文が残っています（あとから梱包完了分だけ追加で出力できます）');
  }
  if (doneKeys.size) {
    try { await setDoc(nref, { date, keys: [...new Set([...prev, ...doneKeys])], at: new Date().toISOString(), by: (issuedUser && issuedUser.email) || '' }, { merge: true }); }
    catch (e) { log.push('', '⚠️ 出した注文の記録を保存できませんでした（Firestoreのルールで robotinNotified の読み書きを許可してください）：' + e.message); }
  }
  const left = ships.filter(x => !used.has(x.carrier + x.tracking));
  if (left.length) log.push('', `ℹ️ 受注CSVに見当たらない送り状 ${left.length}件（ほかの店舗・別のアカウントの分など）：` + left.slice(0, 30).map(x => x.orderNo || x.name || x.tracking).join('、') + (left.length > 30 ? ' ほか' : ''));
  out.textContent = log.join('\n');
  rbRenderMulti(rbMultiList);
}
/* ---------- キャンセル（受注番号で止める）：依頼まとめ管理と同じ記録 ----------
   shipCancels/{受注番号を詰めたもの} と settings/ship_cancels（1つにまとめた一覧）に書く。見つかった送り状は取り消し済みにする */
// 部分一致の候補：これからキャンセルする注文を探せるように、受注CSV（14日分）の受注番号から探す
//  ・このパソコンに残っている受注CSV（IndexedDB）といま読み込んでいるもの：読み取り0回
//  ・ほかのパソコンで読み込んだ受注CSV（robotinOrders・14日分）：1ファイル1〜数ドキュメントだけ。5分は読み直さない
//  ・キャンセル済みの一覧（上で読んだもの）：読み取り0回
let mmCxCloudCache = null;
async function mmCxCandidates(cxMap){
  const m = new Map();
  const add = (no, info) => {
    no = String(no || '').trim(); const k = shipNormK(no); if (!k) return;
    const c = m.get(k) || { orderNo: no, names: new Set(), items: new Set(), dates: new Set(), status: '', cx: false };
    if (info.cx) c.cx = true;
    if (info.name) c.names.add(info.name);
    if (info.item) c.items.add(info.item);
    if (info.date) c.dates.add(info.date);
    if (info.code === '2') c.status = '発送済み';
    else if (/^-/.test(info.code || '') && c.status !== '発送済み') c.status = 'Robot-inでキャンセルなど';
    m.set(k, c);
  };
  const addRows = (rows, date) => (rows || []).forEach(r => add(r[COL.ORDER], {
    name: String(r[COL.NAME] || r[COL.NAME_ALT] || '').trim(), item: String(r[COL.ITEM] || '').trim(), date, code: String(r[7] || '').trim() }));
  // このパソコン
  try {
    const db2 = await rbDb();
    const all = await new Promise((resolve, reject) => { const rq = db2.transaction(RB_STORE).objectStore(RB_STORE).getAll(); rq.onsuccess = () => resolve(rq.result || []); rq.onerror = () => reject(rq.error); });
    all.forEach(f => addRows(f.rows, f.date));
  } catch (e) { console.warn('このパソコンの受注CSVを読めませんでした', e); }
  uploadedFiles.filter(rbIsOrderFile).forEach(f => addRows(f.rows, rbYmd()));
  // ほかのパソコン（ログイン時）
  let cloudErr = '';
  if (issuedUser) {
    try {
      if (!mmCxCloudCache || Date.now() - mmCxCloudCache.at > 300000) {
        const limit = rbYmd(new Date(Date.now() - RB_KEEP_DAYS * 86400000));
        const snap = await getDocs(query(collection(db, 'robotinOrders'), where('date', '>=', limit)));
        const by = new Map();
        snap.forEach(d => { const v = d.data(); const id = v.date + '|' + v.name; const g = by.get(id) || {}; (g[v.savedAt] = g[v.savedAt] || []).push(v); by.set(id, g); });
        const list = [];
        by.forEach(g => {
          const latest = Math.max(...Object.keys(g).map(Number)), parts = g[latest].sort((a, b) => a.part - b.part);
          if (parts.length !== parts[0].parts) return;
          try { const o = JSON.parse(parts.map(x => x.data).join('')); list.push({ date: parts[0].date, rows: o.rows }); } catch (_) {}
        });
        mmCxCloudCache = { at: Date.now(), list };
      }
      mmCxCloudCache.list.forEach(f => addRows(f.rows, f.date));
    } catch (e) { cloudErr = 'ほかのパソコンで読み込んだ受注CSVは探せませんでした：' + e.message; }
  }
  Object.entries(cxMap || {}).forEach(([k, v]) => add((v && (v.orderNo || v.word)) || k, { cx: true }));
  return { map: m, cloudErr };
}

function mmCxParseDirectWords(value) {
  const text = String(value == null ? '' : value).replace(/\r\n?/g, '\n').replace(/^[\uFEFF]/, '');
  const words = [];
  text.split('\n').forEach(line => {
    let row = String(line || '').trim();
    if (!row) return;
    // スプレッドシート/CSV貼り付けではタブ以降を商品名・型番列として扱い、受注番号列だけを読む
    row = row.split(/\t|;|\|/)[0].trim();
    row.split(/[,、，]/).forEach(part => {
      String(part || '').trim().split(/\s+/).forEach(raw => {
        let word = String(raw || '').trim()
          .replace(/^["'[({]+/, '')
          .replace(/["'\])}]+$/, '')
          .replace(/^No[:：.]?\s*/i, '');
        if (!word || /^(型番|SKU|品番|商品番号)/i.test(word)) return;
        if (word.includes('-') && /^\d+-\d+$/.test(word)) {
          // そのまま受注番号として使うため、電話番号や郵便番号っぽいものだけ除外
        }
        words.push(word);
      });
    });
  });
  return words;
}

async function mmCxDirectRegister(explicitList = null) {
  if (!issuedUser) { alert('ログインしてください'); return; }
  const source = explicitList !== null
    ? explicitList
    : mmCxParseDirectWords(document.getElementById('mmCxQ').value || '');
  const words = [];
  const keys = [];
  const seen = new Set();
  let shortCount = 0;
  source.forEach(raw => {
    const word = String(raw || '').trim();
    if (!word) return;
    const key = shipNormK(word);
    if (key.length < 4) { shortCount++; return; }
    if (!seen.has(key)) {
      seen.add(key);
      words.push(word);
      keys.push(key);
    }
  });
  if (shortCount) alert(`受注番号は4文字以上のみ登録します。${shortCount}件を除外しました。`);
  if (!words.length) { alert('登録できる受注番号がありません（4文字以上が必要です）'); return; }
  if (!confirm(`次の受注番号をキャンセル済みに事前登録しますか？\n\n${words.join('\n')}\n\n受注CSVアップロード前でも登録され、出荷処理と共有記録で止まります。`)) return;

  try {
    const cxd = await getDoc(doc(db, 'settings', 'ship_cancels'));
    const existingKeys = (cxd.exists() && cxd.data().keys) || {};
    const registrations = [];
    keys.forEach((key, i) => {
      if (!existingKeys[key]) registrations.push({ key, orderNo: words[i] });
    });
    if (!registrations.length) {
      toast('未登録の対象はありません');
      await loadShipCancelSet(true);
      if (getAllOrderRows().length) await updateAccumulatedData(true);
      if (mmCxAllRows) await mmCxLoadAll();
      return;
    }

    const now = new Date();
    const at = now.toISOString();
    const atSec = Math.floor(now / 1000);
    const by = issuedUser.email || '';
    const settingsKeys = {};
    registrations.forEach(({ key, orderNo }) => {
      settingsKeys[key] = { orderNo, at, atSec, by };
    });

    const operations = [];
    registrations.forEach(({ key, orderNo }) => {
      operations.push(b => b.set(doc(db, 'shipCancels', key), {
        key, orderNo, canceled: true, at, atSec, by, reqId: 'matomaru'
      }, { merge: true }));
    });
    operations.push(b => b.set(doc(db, 'settings', 'ship_cancels'), {
      keys: settingsKeys, updatedAt: at
    }, { merge: true }));
    for (const registration of registrations) {
      const snap = await getDocs(query(collection(db, 'shipments'), where('keys', 'array-contains', registration.key)));
      snap.forEach(d => {
        const shipment = d.data();
        if (!shipment.canceled) {
          operations.push(b => b.set(doc(db, 'shipments', d.id), {
            canceled: true,
            canceledAt: at,
            canceledBy: by,
            canceledReqId: 'matomaru',
            canceledWord: registration.orderNo
          }, { merge: true }));
        }
      });
    }

    for (let i = 0; i < operations.length; i += 500) {
      const batch = writeBatch(db);
      operations.slice(i, i + 500).forEach(operation => operation(batch));
      await batch.commit();
    }

    toast(`${registrations.length}件を事前キャンセル登録しました`);
    await loadShipCancelSet(true);
    if (getAllOrderRows().length) await updateAccumulatedData(true);
    if (mmCxAllRows) await mmCxLoadAll();
  } catch (e) {
    alert('事前キャンセル登録できませんでした：' + e.message);
  }
}

async function mmCxFind(){
  const box = document.getElementById('mmCxList');
  if (!issuedUser) { box.innerHTML = '<p style="color:#c0392b">ログインしてください</p>'; return; }
  const raw = [...new Set(String(document.getElementById('mmCxQ').value || '').split(/[\s,、，]+/).map(v => v.trim()).filter(v => shipNormK(v).length >= 4))].slice(0, 10);
  if (!raw.length) { box.innerHTML = '<p style="color:#5d6b77">受注番号を入れてください（4文字以上）</p>'; return; }
  box.innerHTML = '<p style="color:#5d6b77">探しています…</p>';
  try {
    const cxd = await getDoc(doc(db, 'settings', 'ship_cancels'));
    const cxMap = (cxd.exists() && cxd.data().keys) || {};
    // もう出荷通知CSVに出した注文か（直近7日）
    const sent = new Map();
    for (let i = 0; i < 7; i++) {
      const id = new Date(Date.now() - i * 86400000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' });
      try { const nd = await getDoc(doc(db, 'robotinNotified', id)); if (nd.exists()) (nd.data().keys || []).forEach(k => { if (!sent.has(k)) sent.set(k, id); }); } catch (e) { break; }
    }
    // 入れた番号が一部だけのときは、候補の中から当てはまる受注番号に置き換える
    const { map: cands, cloudErr } = await mmCxCandidates(cxMap);
    const words = [], picks = [], misses = [];
    for (const w of raw) {
      const k = shipNormK(w);
      if (cands.has(k)) { words.push(cands.get(k).orderNo); continue; }   // ぴったり一致
      const hit = [...cands.entries()].filter(([ck]) => ck.includes(k));
      if (hit.length === 1) words.push(hit[0][1].orderNo);                // 1件だけ当たれば、そのまま使う
      else if (hit.length > 1) picks.push({ word: w, hit: hit.slice(0, 30), more: hit.length - 30 });
      else words.push(w);                                                  // 候補になければ、入れたとおりに探す
    }
    const uniq = [...new Set(words)].slice(0, 10);
    const items = [];
    for (const w of uniq) {
      const k = shipNormK(w), ships = [];
      (await getDocs(query(collection(db, 'shipments'), where('keys', 'array-contains', k)))).forEach(d => ships.push({ id: d.id, ...d.data() }));
      items.push({ word: w, key: k, cx: cxMap[k] || null, ships, sentOn: sent.get(cleanOrderNoNormalized(w)) || '', cand: cands.get(k) || null });
    }
    const candLabel = c => {
      const bits = [];
      if (c.names.size) bits.push([...c.names].slice(0, 2).join('・'));
      if (c.items.size) { const it = [...c.items][0]; bits.push((it.length > 24 ? it.slice(0, 24) + '…' : it) + (c.items.size > 1 ? ` ほか${c.items.size - 1}点` : '')); }
      if (c.dates.size) bits.push([...c.dates].sort().pop().slice(5).replace('-', '/') + '受注CSV');
      return bits.join('／');
    };
    const candTag = c => c.cx ? '<span style="color:#c0392b;font-weight:700">キャンセル済み</span>' : c.status ? `<span style="color:#b9770e;font-weight:700">${escapeHtml(c.status)}</span>` : '';
    const pickHtml = picks.map(p => `<div style="border-top:1px solid #e3e8ec;padding:8px 0">
      <b>「${escapeHtml(p.word)}」を含む受注番号が ${p.hit.length + Math.max(0, p.more)}件あります</b>　<small style="color:#5d6b77">押すと、その注文を出します</small>
      <div style="display:flex;flex-direction:column;gap:4px;margin-top:6px">${p.hit.map(([, c]) => `<button class="btn btn-sm" style="text-align:left;justify-content:flex-start" data-cxpick="${escapeHtml(c.orderNo)}"><b>${escapeHtml(c.orderNo)}</b> ${candTag(c)} <small style="color:#5d6b77">${escapeHtml(candLabel(c))}</small></button>`).join('')}</div>
      <button class="btn btn-sm" data-cxdirect="${escapeHtml(p.word)}" style="border-color:#c0392b;color:#c0392b;margin-top:6px">上記ではなく『${escapeHtml(p.word)}』そのものを事前キャンセル登録する</button>
      ${p.more > 0 ? `<div style="font-size:12px;color:#5d6b77;margin-top:4px">ほか ${p.more}件。もう少し長く入れてください</div>` : ''}</div>`).join('');
    const noteHtml = (raw.some(w => !uniq.includes(w) && !picks.some(p => p.word === w)) ? '<div style="font-size:12px;color:#5d6b77;padding:4px 0">※ 番号の一部から受注番号を見つけて表示しています（14日分の受注CSVとキャンセル済みの一覧から）</div>' : '')
      + (cloudErr ? `<div style="font-size:12px;color:#b9770e;padding:4px 0">⚠ ${escapeHtml(cloudErr)}</div>` : '');
    box.innerHTML = noteHtml + pickHtml + items.map((it, i) => `<div style="border-top:1px solid #e3e8ec;padding:8px 0">
      <b>受注番号 ${escapeHtml(it.word)}</b>${it.cand && candLabel(it.cand) ? ` <small style="color:#5d6b77">${escapeHtml(candLabel(it.cand))}</small>` : ''}${it.cand && it.cand.status ? ` <span style="color:#b9770e;font-weight:700">${escapeHtml(it.cand.status)}</span>` : ''}　${it.cx ? `<span style="color:#c0392b;font-weight:700">キャンセル済み</span> <small style="color:#5d6b77">${escapeHtml(String(it.cx.at || '').slice(0, 16).replace('T', ' '))} ${escapeHtml(it.cx.by || '')}</small> <button class="btn btn-sm" data-cxundo="${i}">戻す</button>` : `<button class="btn btn-sm" style="border-color:#c0392b;color:#c0392b" data-cxset="${i}">キャンセル済みにする</button>`}
      ${it.sentOn ? `<div style="color:#c0392b;font-size:12px;margin-top:4px">⚠ ${escapeHtml(it.sentOn.slice(5).replace('-', '/'))}に出荷通知CSVに出し済みです。Robot-inで発送済みに移す前に、この注文のチェックを外すか、キャンセルのステータスに移してください。</div>` : ''}
      <div style="font-size:12px;color:#5d6b77;margin-top:4px">${it.ships.length ? '送り状：' + it.ships.map(x => `${x.carrier === 'sagawa' ? '佐川' : 'ヤマト'} ${escapeHtml(x.tracking)}（${escapeHtml(x.date || '')}）${x.canceled ? '【取り消し済み】' : ''}`).join('、') : '送り状の記録はまだありません（あとで取り込んでも出荷通知には入りません）'}</div></div>`).join('');
    const setCx = async (it, on) => {
      const b = writeBatch(db), now = new Date(), by = issuedUser.email || '';
      b.set(doc(db, 'shipCancels', it.key), on ? { key: it.key, orderNo: it.word, canceled: true, at: now.toISOString(), atSec: Math.floor(now / 1000), by, reqId: 'matomaru' }
        : { canceled: false, uncanceledAt: now.toISOString(), uncanceledBy: by, atSec: Math.floor(now / 1000) }, { merge: true });
      b.set(doc(db, 'settings', 'ship_cancels'), { keys: { [it.key]: on ? { orderNo: it.word, at: now.toISOString(), atSec: Math.floor(now / 1000), by } : deleteField() }, updatedAt: now.toISOString() }, { merge: true });
      if (on) it.ships.filter(x => !x.canceled).forEach(x => b.set(doc(db, 'shipments', x.id), { canceled: true, canceledAt: now.toISOString(), canceledBy: by, canceledReqId: 'matomaru', canceledWord: it.word }, { merge: true }));
      await b.commit();
    };
    box.querySelectorAll('[data-cxpick]').forEach(btn => btn.onclick = () => {
      document.getElementById('mmCxQ').value = btn.dataset.cxpick;
      mmCxFind();
    });
    box.querySelectorAll('[data-cxdirect]').forEach(btn => btn.onclick = () => mmCxDirectRegister([btn.dataset.cxdirect]));
    box.querySelectorAll('[data-cxset]').forEach(btn => btn.onclick = async () => {
      const it = items[Number(btn.dataset.cxset)];
      if (!confirm(`受注番号 ${it.word} をキャンセル済みにしますか？\n送り状 ${it.ships.filter(x => !x.canceled).length}件も取り消します。`)) return;
      try {
        await setCx(it, true); toast('キャンセル済みにしました');
        await loadShipCancelSet(true);
        if (getAllOrderRows().length) await updateAccumulatedData(true);
        mmCxFind();
      } catch (e) { alert('できませんでした：' + e.message); }
    });
    box.querySelectorAll('[data-cxundo]').forEach(btn => btn.onclick = async () => {
      const it = items[Number(btn.dataset.cxundo)];
      if (!confirm('キャンセル済みを戻しますか？（取り消した送り状は、依頼まとめ管理で個別に戻してください）')) return;
      try {
        await setCx(it, false); toast('戻しました');
        await loadShipCancelSet(true);
        if (getAllOrderRows().length) await updateAccumulatedData(true);
        mmCxFind();
      } catch (e) { alert('戻せませんでした：' + e.message); }
    });
  } catch (e) { box.innerHTML = `<p style="color:#c0392b">探せませんでした：${escapeHtml(e.message)}</p>`; }
}
(() => {
  const b = document.getElementById('mmCxBtn'), direct = document.getElementById('mmCxDirectBtn'), q = document.getElementById('mmCxQ');
  if (!b || !q) return;
  b.onclick = () => mmCxFind();
  if (direct) direct.onclick = () => mmCxDirectRegister();
  q.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      mmCxFind();
    }
  });
})();
/* ---------- キャンセル済みの一覧・一覧内の検索 ----------
   settings/ship_cancels を1回だけ読む（読み取り1回）。一覧内の検索は読み込んだデータの中で絞り込むので、読み取りは増えない */
let mmCxAllRows = null;
function mmCxFmt(r){
  if (r.at) return String(r.at).slice(0, 16).replace('T', ' ');
  if (r.atSec) return new Date(r.atSec * 1000).toLocaleString('sv-SE', { timeZone: 'Asia/Tokyo' }).slice(0, 16);
  return '';
}
function mmCxRenderAll(){
  const box = document.getElementById('mmCxAll');
  if (!mmCxAllRows) return;
  const f = String(document.getElementById('mmCxFilter').value || '').trim().toLowerCase();
  const fk = shipNormK(f);
  const fd = f.replace(/\//g, '-');   // 11/27 → 11-27 でも日付に当たるように
  const rows = !f ? mmCxAllRows : mmCxAllRows.filter(r => {
    const txt = (r.orderNo + ' ' + r.by + ' ' + r.when).toLowerCase();
    return txt.includes(f) || (fk && r.key.toLowerCase().includes(fk.toLowerCase())) || (fd && r.when.includes(fd));
  });
  if (!mmCxAllRows.length) { box.innerHTML = '<p style="color:#5d6b77">キャンセル済みの受注番号はありません</p>'; return; }
  box.innerHTML = `<div style="color:#5d6b77;margin-bottom:6px">${f ? `「${escapeHtml(f)}」で ${rows.length}件 ／ 全${mmCxAllRows.length}件` : `全${mmCxAllRows.length}件（新しい順）`}　<small>受注番号を押すと、送り状の状況を上に出します</small></div>`
    + (rows.length ? `<div style="overflow-x:auto"><table style="border-collapse:collapse;width:100%;min-width:420px">
      <thead><tr style="background:#f3f6f8"><th style="text-align:left;padding:6px">受注番号</th><th style="text-align:left;padding:6px">キャンセル日時</th><th style="text-align:left;padding:6px">登録した人</th><th style="padding:6px"></th></tr></thead>
      <tbody>${rows.map(r => `<tr style="border-top:1px solid #e3e8ec">
        <td style="padding:6px"><a href="#" data-cxopen="${escapeHtml(r.key)}" style="font-weight:700">${escapeHtml(r.orderNo)}</a></td>
        <td style="padding:6px;white-space:nowrap">${escapeHtml(r.when)}</td>
        <td style="padding:6px">${escapeHtml(r.by)}</td>
        <td style="padding:6px;text-align:right"><button class="btn btn-sm" data-cxallundo="${escapeHtml(r.key)}">戻す</button></td></tr>`).join('')}</tbody></table></div>`
      : '<p style="color:#5d6b77">当てはまる受注番号はありません</p>');
  const byKey = k => mmCxAllRows.find(r => r.key === k);
  box.querySelectorAll('[data-cxopen]').forEach(a => a.onclick = e => {
    e.preventDefault();
    const r = byKey(a.dataset.cxopen); if (!r) return;
    document.getElementById('mmCxQ').value = r.orderNo;
    mmCxFind();
    document.getElementById('mmCxQ').scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
  box.querySelectorAll('[data-cxallundo]').forEach(btn => btn.onclick = async () => {
    const r = byKey(btn.dataset.cxallundo); if (!r) return;
    if (!confirm(`受注番号 ${r.orderNo} のキャンセル済みを戻しますか？（取り消した送り状は、依頼まとめ管理で個別に戻してください）`)) return;
    try {
      const b = writeBatch(db), now = new Date(), by = issuedUser.email || '';
      b.set(doc(db, 'shipCancels', r.key), { canceled: false, uncanceledAt: now.toISOString(), uncanceledBy: by, atSec: Math.floor(now / 1000) }, { merge: true });
      b.set(doc(db, 'settings', 'ship_cancels'), { keys: { [r.key]: deleteField() }, updatedAt: now.toISOString() }, { merge: true });
      await b.commit();
      mmCxAllRows = mmCxAllRows.filter(x => x.key !== r.key);   // 読み直さずに一覧から外す
      mmCxRenderAll();
      await loadShipCancelSet(true);
      if (getAllOrderRows().length) await updateAccumulatedData(true);
      toast('戻しました');
    } catch (e) { alert('戻せませんでした：' + e.message); }
  });
}
async function mmCxLoadAll(){
  const box = document.getElementById('mmCxAll');
  if (!issuedUser) { box.innerHTML = '<p style="color:#c0392b">ログインしてください</p>'; return; }
  box.innerHTML = '<p style="color:#5d6b77">読み込んでいます…</p>';
  try {
    const cxd = await getDoc(doc(db, 'settings', 'ship_cancels'));
    const keys = (cxd.exists() && cxd.data().keys) || {};
    mmCxAllRows = Object.entries(keys).map(([key, v]) => {
      v = v || {};
      return { key, orderNo: String(v.orderNo || v.word || key), by: String(v.by || ''), when: mmCxFmt(v), sec: Number(v.atSec) || (v.at ? Math.floor(Date.parse(v.at) / 1000) : 0) || 0 };
    }).sort((a, b) => b.sec - a.sec);
    document.getElementById('mmCxFilter').style.display = '';
    document.getElementById('mmCxAllBtn').textContent = '一覧を読み直す';
    mmCxRenderAll();
  } catch (e) { box.innerHTML = `<p style="color:#c0392b">読み込めませんでした：${escapeHtml(e.message)}</p>`; }
}
(() => {
  const b = document.getElementById('mmCxAllBtn'), f = document.getElementById('mmCxFilter');
  if (!b || !f) return;
  b.onclick = () => mmCxLoadAll();
  f.addEventListener('input', () => mmCxRenderAll());
})();
// チェックリスト（warehouse_reports/{日付}）の夕方の「Robot-in 出荷通知」にレ点を付ける
// チェックリストは、ほかのアプリが付けたレ点を消さずに取り込む作り
// その日のチェックリストがまだ保存されていない日は、チェックリストと同じく「直前の記録日の項目」を空にして作り、レ点を付ける
// 戻り値：'ok'（付けた）／'already'（もう付いていた）／'none'（チェックリストの記録が1日もない）／'error:…'
async function checkChecklistRobot(date){
  const TITLE = 'Robot-in 出荷通知';
  const ref = doc(db, 'warehouse_reports', date);
  const blankOut = secs => {
    const o = {};
    for (const k in secs) o[k] = (Array.isArray(secs[k]) ? secs[k] : []).map(it => {
      const x = Object.assign({}, it); if ('value' in x) x.value = ''; if ('checked' in x) x.checked = false; return x;
    });
    return o;
  };
  try {
    let tpl = null;
    const first = await getDoc(ref);
    if (!first.exists()) {   // まだ保存されていない日だけ、直前の記録日の項目を読む（読み取り1回）
      const qs = await getDocs(query(collection(db, 'warehouse_reports'), where(documentId(), '<', date), orderBy(documentId(), 'desc'), limit(1)));
      if (!qs.empty) tpl = blankOut(qs.docs[0].data().sections || {});
    }
    let result = '';
    await runTransaction(db, async tx => {
      const cur = await tx.get(ref), exists = cur.exists();
      if (!exists && !tpl) { result = 'none'; return; }
      const secs = exists ? (cur.data().sections || {}) : tpl;
      const ev = Array.isArray(secs.evening) ? secs.evening.slice() : [];
      const i = ev.findIndex(x => x && x.type === 'checkbox' && x.title === TITLE);
      if (i >= 0 && ev[i].checked) { result = 'already'; return; }
      if (i >= 0) ev[i] = Object.assign({}, ev[i], { checked: true }); else ev.unshift({ type: 'checkbox', title: TITLE, checked: true });
      const body = { sections: Object.assign({}, secs, { evening: ev }), updatedAt: new Date().toISOString(), updatedBy: 'matomaru' };
      if (!exists) { body.date = date; body.frozenChecked = false; }
      tx.set(ref, body, { merge: true });
      result = 'ok';
    });
    return result;
  } catch (e) { console.warn('checklist', e); return 'error:' + (e.code || e.message); }
}
// 送り状を作り直した注文（佐川→ネコポスなど。佐川は確定後に削除できないので両方残る）
// どれを使うか選ぶと、ほかの送り状を取り消し済みにする（次からはその1つだけを使う）
const RB_CAR = { yamato:'ヤマト', sagawa:'佐川' };
function rbRenderMulti(items){
  const box = document.getElementById('rbMulti'); if (!box) return;
  if (!items.length) { box.innerHTML = ''; return; }
  const when = x => x.importedAt ? new Date(x.importedAt * 1000).toLocaleString('ja-JP', { month:'numeric', day:'numeric', hour:'2-digit', minute:'2-digit' }) : '';
  box.innerHTML = `<div style="border:1px solid #d68910;background:#fff8e8;border-radius:8px;padding:10px">
    <p style="margin:0 0 6px;font-weight:700">送り状が2つ以上ある注文 ${items.length}件：いまは、あとから取り込んだ送り状で作っています。違うときは、使う送り状を選んでください（ほかの送り状は取り消し済みになり、もう一度「出荷通知CSVを作る」を押すと反映されます）</p>`
    + items.map((m, i) => `<div style="padding:6px 0;border-top:1px dashed #e0c48a"><b>${escapeHtml(m.orderNo)}</b><br>`
      + m.list.map((x, j) => `<label style="display:inline-flex;gap:4px;align-items:center;margin-right:14px"><input type="radio" name="rbm${i}" value="${j}" ${x === m.pick ? 'checked' : ''}>${RB_CAR[x.carrier] || x.carrier} ${escapeHtml(x.tracking)}${x.type ? '（種類 ' + escapeHtml(x.type) + '）' : ''} <span style="color:#5d6b77">${escapeHtml(when(x))}取込</span></label>`).join('')
      + `<button class="btn btn-sm" data-rbm="${i}">これを使う</button></div>`).join('') + '</div>';
  box.querySelectorAll('[data-rbm]').forEach(b => b.onclick = async () => {
    const m = items[Number(b.dataset.rbm)], sel = box.querySelector(`input[name="rbm${b.dataset.rbm}"]:checked`);
    if (!m || !sel) return;
    const keep = m.list[Number(sel.value)], others = m.list.filter(x => x !== keep);
    if (!confirm(`${m.orderNo} は ${RB_CAR[keep.carrier]} ${keep.tracking} を使います。\nほかの送り状（${others.map(x => RB_CAR[x.carrier] + ' ' + x.tracking).join('、')}）は取り消し済みにします。よろしいですか？`)) return;
    try {
      const batch = writeBatch(db);
      others.forEach(x => batch.set(doc(db, 'shipments', x.carrier + '_' + x.tracking), { canceled:true, canceledAt:Math.floor(Date.now() / 1000), canceledBy:(issuedUser && issuedUser.email) || '', canceledReason:'作り直し（' + keep.carrier + '_' + keep.tracking + 'を使用）' }, { merge:true }));
      await batch.commit();
      b.textContent = '✓ 取り消しました'; b.disabled = true;
      toast('ほかの送り状を取り消しました。もう一度「出荷通知CSVを作る」を押してください');
    } catch (e) { alert('取り消せませんでした：' + e.message); }
  });
}
(() => {
  const d = document.getElementById('rbDate'), t = document.getElementById('rbStatus'), b = document.getElementById('rbBtn');
  if (!d || !t || !b) return;
  const n = new Date(); d.value = `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`;
  // ステータスコードは settings/robotin_notify に保存（チェックリスト・別のパソコンと共通）
  let saved = null; try { saved = localStorage.getItem('mm_robot_status'); } catch (_) {}
  t.value = saved || RB_DEFAULT;
  getDoc(doc(db, 'settings', 'robotin_notify')).then(snap => {
    const v = snap.exists() && snap.data().statuses;
    if (v && document.activeElement !== t) { t.value = v; try { localStorage.setItem('mm_robot_status', v); } catch (_) {} rbRenderInfo(); }
  }).catch(e => console.warn('robotin_notify', e));
  let stTimer = null;
  t.addEventListener('input', () => {
    try { localStorage.setItem('mm_robot_status', t.value); } catch (_) {}
    rbRenderInfo();
    clearTimeout(stTimer);
    stTimer = setTimeout(() => setDoc(doc(db, 'settings', 'robotin_notify'), { statuses: t.value, updatedAt: new Date().toISOString() }, { merge: true })
      .catch(e => toast('ステータスコードを保存できませんでした：' + e.message)), 1200);
  });
  b.onclick = () => rbMake();
  d.addEventListener('change', () => rbRenderInfo());
  rbRenderInfo();
})();
