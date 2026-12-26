import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth, GoogleAuthProvider, signInWithPopup, onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { getFirestore, collection, doc, getDoc, getDocs, onSnapshot, setDoc, serverTimestamp, writeBatch, runTransaction, updateDoc, deleteDoc, deleteField, FieldPath, query, where } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { LZ, lzCode, lzDelOut, lzFeeRows, lzLoad, lzLoadBillData, lzReset, lzSelect, lzStock, lzStore, openLzIn, openLzOut, renderLz, smOutDo } from "./irai-lazada.js";
import { ZC, openZcCart, openZcIn, openZcShopEdit, renderZc, zcAdd, zcKey, zcLoad } from "./irai-zaico.js";

const firebaseConfig = {
  apiKey: "AIzaSyAFeCMbCRN0Rj3dKnLu25Nw6f_M0RG_wg0",
  authDomain: "souko-2de57.firebaseapp.com",
  projectId: "souko-2de57",
  storageBucket: "souko-2de57.firebasestorage.app",
  messagingSenderId: "642116656086",
  appId: "1:642116656086:web:139cc5558a4ef6ebda6277",
  measurementId: "G-8WG8GWQGCR"
};
const EXPORT_URL = "https://script.google.com/macros/s/AKfycby4qkkn5M5RWNyc5wUmKTwzhSuxaZy1cdC4guM-HvOukLBZhypasiXzLfp2x0RQo1iX/exec";
const SYNC_URL = "https://script.google.com/macros/s/AKfycbyStZxpa5W-3pPABmJXTxQKEaWhOfAqarjnLOGXxRGhHhF9E3XOys-MRBFgluzxty2i1A/exec";
const LOOKUP_URL = "https://asia-northeast1-souko-2de57.cloudfunctions.net/apiLookupProduct";

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

const HOKAN_RATE = 80;
const HOKAN_FREE_MONTHS = 1;
const PALLET_RATE = 3500;
const HOKAN_FORMS = ['shopee'];

const FORM_ORDER = [['shopee', 'Shopee'], ['domestic', '国内EC'], ['rs', '注文配送']];
const S = { cancels: {}, sellers: new Map(), lots: new Map(), lotsErr: '', view: 'req', sq: '', sfilter: 'have', openSellers: new Set(), billMonth: '', reqs: new Map(), acts: new Map(), form: 'all', status: 'open', type: 'all', q: '', limit: 100, user: null, unsubs: [], loaded: { reqs: false, acts: false } };
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const DAY = 86400000;
const ymd = d => d.toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' });
const todayYmd = () => ymd(new Date());
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const half = v => String(v ?? '').replace(/[０-９Ａ-Ｚａ-ｚ]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0));
const toNum = v => { const m = half(v).replace(/,/g, '').match(/\d+/); return m ? Number(m[0]) : 0; };
const norm = v => half(v).toLowerCase().replace(/[\s ]/g, '');
const isJan = v => /^(\d{8}|\d{13})$/.test(String(v || '').trim());
const yen = n => n.toLocaleString('ja-JP') + '円';

const isSadamono = r => {
  const u = half(r.user || '').toUpperCase().replace(/[\s \-]/g, '');
  const n = String(r.name || '');
  // 「191」だけの入力は WBC191 など別セラーと区別できないため、定者さん扱いにしない
  return u === 'IP191' || /定者/.test(n);
};
const isTeishaText = t => /定者|(?<![0-9A-Za-z])IP[\s\-]*191(?!\d)/i.test(String(t || ''));
const isShopeeHokan = r => HOKAN_FORMS.includes(norm(r.form)) || /shopee/i.test(String(r.formLabel || ''));
const isHokanIn  = r => !isSadamono(r) && isShopeeHokan(r) && /保管/.test(r.type || '') && !/出荷|発送|出庫/.test(r.type || '') && !/Amazon\s*返品|アマゾン\s*返品/i.test(r.type || '');
const isHokanOut = r => !isSadamono(r) && isShopeeHokan(r) &&
 /出荷|発送|出庫|返品|Amazon\s*返品|アマゾン\s*返品/i.test(r.type || '');
const isLzHokanIn  = r => isSadamono(r) && isShopeeHokan(r) && /保管/.test(r.type || '') && !/出荷|発送|出庫/.test(r.type || '') && !/Amazon\s*返品|アマゾン\s*返品/i.test(r.type || '');
const isLzHokanOut = r => isSadamono(r) && isShopeeHokan(r) &&
 /出荷|発送|出庫|返品|Amazon\s*返品|アマゾン\s*返品/i.test(r.type || '');

const toYmd = v => { const m = half(v).trim().match(/^(\d{4})[\/\-.年](\d{1,2})[\/\-.月](\d{1,2})日?$/); return m ? `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}` : ''; };
const EXP_SOON_DAYS = 30;
function expBadge(exp) {
  if (!exp) return '';
  const d = Math.round((Date.parse(exp) - Date.parse(todayYmd())) / DAY);
  if (d < 0) return '<span class="badge fee">賞味期限切れ</span>';
  if (d <= EXP_SOON_DAYS) return `<span class="badge exp">期限まで${d}日</span>`;
  return '';
}
function addMonths(s, n) {
  const [y, m, d] = s.split('-').map(Number);
  const last = new Date(Date.UTC(y, m - 1 + n + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + n, Math.min(d, last))).toISOString().slice(0, 10);
}
const daysSince = s => Math.max(0, Math.round((Date.parse(todayYmd()) - Date.parse(s)) / DAY));
const monthEnd = ym => { const [y, m] = ym.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); };
const prevMonth = () => { const [y, m] = todayYmd().split('-').map(Number); return addMonths(`${y}-${String(m).padStart(2, '0')}-01`, -1).slice(0, 7); };
const feeStart = l => addMonths(l.inDate, HOKAN_FREE_MONTHS);
const remainAt = (l, date) => {
  const lateIn = date ? (l.addIns || []).filter(a => a.date > date).reduce((s, a) => s + (Number(a.qty) || 0), 0) : 0;
  const outQty = (l.outs || []).filter(o => !date || o.date <= date).reduce((s, o) => s + (Number(o.qty) || 0), 0);
  return (Number(l.qtyIn) || 0) - lateIn - outQty;
};
const remain = l => remainAt(l);
function inboundRemainAt(l, date) {
  const addIns = (l.addIns || []).filter(a => Number(a.qty) > 0 && (!date || a.date <= date));
  const batches = [
    { date: l.inDate, qty: Math.max(0, (Number(l.qtyIn) || 0) - (l.addIns || []).reduce((sum, a) => sum + (Number(a.qty) || 0), 0)) },
    ...addIns.map(a => ({ date: a.date, qty: Number(a.qty) || 0 }))
  ].sort((a, b) => String(a.date).localeCompare(String(b.date)));
  let outQty = (l.outs || []).filter(o => !date || o.date <= date).reduce((sum, o) => sum + (Number(o.qty) || 0), 0);
  return batches.map(batch => {
    const used = Math.min(batch.qty, outQty);
    outQty -= used;
    return { ...batch, qty: batch.qty - used };
  });
}
const billableRemainAt = (l, date) => inboundRemainAt(l, date)
  .filter(b => b.qty > 0 && b.date && addMonths(b.date, HOKAN_FREE_MONTHS) <= date)
  .reduce((sum, b) => sum + b.qty, 0);
const nextFeeStart = (l, date) => inboundRemainAt(l, date)
  .filter(b => b.qty > 0 && b.date && addMonths(b.date, HOKAN_FREE_MONTHS) > date)
  .map(b => addMonths(b.date, HOKAN_FREE_MONTHS)).sort()[0] || '';
const sellerKey = r => String(r.user || r.name || '').trim();
const liveLots = () => [...S.lots.values()].filter(l => !l.deleted);
const lotsOf = seller => liveLots().filter(l => l.seller === seller).sort((a, b) => a.inDate.localeCompare(b.inDate));
const lotShelf = l => String((l && (l.shelf ?? l.shelfNumber ?? l.place ?? l.location)) || '').trim();

let IDX = null;
function idx() {
  if (IDX) return IDX;
  const ins = new Map(), outs = new Map();
  liveLots().forEach(l => {
    if (l.reqId) (ins.get(l.reqId) || ins.set(l.reqId, []).get(l.reqId)).push(l);
    (l.addIns || []).forEach(a => { if (a.reqId) (ins.get(a.reqId) || ins.set(a.reqId, []).get(a.reqId)).push(l); });
    (l.outs || []).forEach(o => { if (o.reqId) (outs.get(o.reqId) || outs.set(o.reqId, []).get(o.reqId)).push({ ...o, lot: l }); });
  });
  return IDX = { ins, outs };
}
const lotsIn = reqId => idx().ins.get(reqId) || [];
const outsOf = reqId => idx().outs.get(reqId) || [];

const OID_RE = /^(\d{6}[0-9A-Z]{6,10})(?![0-9A-Z])/i;
function parseOidLine(raw) {
  const line = String(raw || '').trim().replace(/^[・•●○■□◆◇▶►\-*]+[\s ]*/, '');
  const m = half(line).match(OID_RE);
  if (!m || isJan(half(m[1]))) return null;
  let rest = line.slice(m[0].length).replace(/^[\s :：、,，\-]+/, '').trim();
  let qty = 1;
  const q = half(rest).match(/^(.*?)[\s ]*(?:[x×X＊*][\s ]*(\d+)\s*(?:個|点|枚|本|セット|pcs)?|(\d+)\s*(?:個|点|枚|本|セット|pcs))$/i);
  if (q && q[1].trim()) { qty = Number(q[2] || q[3]) || 1; rest = rest.slice(0, q[1].length).trim(); }
  const b = rest.match(/^[「『"“](.*)[」』"”]$/);
  const product = (b ? b[1] : rest).trim();
  return product ? { product, qty, orderId: half(m[1]).toUpperCase() } : null;
}

function parseItems(r) {
  const fs = (r.fields || []).filter(f => f.v && !/^https?:\/\//.test(f.v));
  const isQ = k => /数量|個数|点数|入数/.test(k);
  const isP = k => !isQ(k) && /商品|品名|アイテム|SKU|内容/i.test(k);
  const ps = fs.filter(f => isP(f.k)), qs = fs.filter(f => isQ(f.k));
  const lines = v => String(v).split(/\r?\n/).map(t => t.trim()).filter(Boolean).map(t => {
    const o = parseOidLine(t); if (o) return o;
    const m = half(t).match(/^(.*?)[\s ]*(?:[x×X＊*]|数量[:：]?)[\s ]*(\d+)\s*(?:個|点|枚|本|セット|pcs)?$/i)
           || half(t).match(/^(.*?)[\s ]+(\d+)\s*(?:個|点|枚|本|セット|pcs)$/i);
    return m ? { product: m[1].trim(), qty: Number(m[2]) } : { product: t, qty: 0 };
  });
  let items;
  if (ps.length && ps.length === qs.length) items = ps.map((p, i) => ({ product: String(p.v).trim(), qty: toNum(qs[i].v) }));
  else if (ps.length) items = ps.flatMap(p => lines(p.v));
  else items = [{ product: String(r.product || '').trim(), qty: qs.length ? toNum(qs[0].v) : 0 }];
  if (items.length === 1 && !items[0].qty && qs.length === 1) items[0].qty = toNum(qs[0].v);
  return items.filter(i => i.product || i.qty);
}

function planOut(r, items) {
  const pool = lotsOf(sellerKey(r)).filter(l => remain(l) > 0).map(l => ({ l, left: remain(l) }));
  const plan = new Map();
  if (!items.length) return null;
  for (const it of items) {
    const n = norm(it.product);
    if (!it.qty || !n) return null;
    let c = pool.filter(p => norm(p.l.product) === n);
    if (!c.length) c = pool.filter(p => { const m = norm(p.l.product); return m && (m.includes(n) || n.includes(m)); });
    if (new Set(c.map(p => norm(p.l.product))).size !== 1) return null;
    let need = it.qty;
    for (const p of c) {
      const t = Math.min(need, p.left);
      if (t > 0) { plan.set(p.l.id, (plan.get(p.l.id) || 0) + t); p.left -= t; need -= t; }
      if (!need) break;
    }
    if (need) return null;
  }
  return [...plan].map(([id, qty]) => ({ id, qty }));
}

async function openLazadaForSadamono(r, mode) {
  S.view = 'lz';
  render();
  const waitUntil = async test => {
    for (let i = 0; i < 100 && !test(); i++) await new Promise(resolve => setTimeout(resolve, 100));
  };
  await waitUntil(() => LZ.sellers.length > 0 || !!LZ.sellersErr);
  if (LZ.sellersErr) {
    toast(LZ.sellersErr);
    return;
  }
  if (!LZ.sellers.length) {
    toast('ラザダくんのセラー一覧を読み込めませんでした。少し待ってから、もう一度開いてください');
    return;
  }
  const seller = LZ.sellers.find(x => isTeishaText(`${x.name || ''} ${x.platform || ''}`) || ['IP191', '191'].includes(String(x.id || '').trim().toUpperCase()));
  if (!seller) {
    toast('ラザダくんで定者さん（IP191）のセラーが見つかりません。セラー管理を確認してください');
    return;
  }
  if (LZ.sid !== seller.id) {
    lzSelect(seller.id);
  }
  if (!LZ.D) {
    await lzLoad();
  }
  if (!LZ.D) {
    toast(LZ.err || '定者さんの在庫を読み込めませんでした。少し待ってから、もう一度開いてください');
    return;
  }
  if (mode === 'in') {
    const orderNo = reqOrderId(r);
    const onDone = async () => { await writeAction(r, { done: true, doneDate: todayJST() }); };
    openLzIn({ defaultNote: [orderNo, r.id].filter(Boolean).join(' / '), onDone });
    toast('定者さんのラザダ在庫画面を開きました。入庫登録後に依頼が自動で完了します');
    return;
  }
  let targetKey = '';
  if (LZ.D) {
    const want = parseItems(r);
    const rows = lzStock(LZ.D).rows;
    if (want.length === 1) {
      const n = norm(want[0].product);
      const hit = rows.find(x => norm(x.name || x.product || '') === n || norm(x.code || '') === n)
               || rows.find(x => { const m = norm(x.name || x.product || ''); return m && n && (m.includes(n) || n.includes(m)); });
      if (hit) targetKey = hit.key;
    }
  }
  const orderNo = reqOrderId(r);
  let defaultQty = 0;
  const want = parseItems(r);
  if (want.length === 1) defaultQty = Number(want[0].qty) || 0;
  const onDone = async () => { await writeAction(r, { done: true, doneDate: todayJST() }); };
  openLzOut(targetKey, { orderId: orderNo, defaultNote: [orderNo, r.id].filter(Boolean).join(' / '), defaultQty, onDone });
  toast('定者さんのラザダ在庫画面を開きました。出庫登録後に依頼が自動で完了します');
}

const freeOf = l => remain(l);

const janOf = l => { const j = half(l.jan || '').replace(/\s/g, ''); return isJan(j) ? j : ''; };
const sameJanLots = (seller, jan) => !jan ? [] : liveLots().filter(l => l.seller === seller && janOf(l) === jan && remain(l) > 0).sort((a, b) => a.inDate.localeCompare(b.inDate));
const groupOutLots = lots => {
  const m = new Map();
  lots.forEach(l => {
    const jan = janOf(l);
    const key = jan ? `j:${jan}` : `l:${l.id}`;
    if (!m.has(key)) m.set(key, { key, jan, lotIds: [], lots: [], product: l.product || '', model: l.model || '', remain: 0, free: 0, shelves: new Set() });
    const g = m.get(key);
    g.lotIds.push(l.id);
    g.lots.push(l);
    const shelf = lotShelf(l);
    if (shelf && shelf !== '-') g.shelves.add(shelf);
    g.remain += remain(l);
    g.free += freeOf(l);
  });
  return [...m.values()].map(({ shelves, ...g }) => ({ ...g, shelf: [...shelves].join('・') })).sort((a, b) => (a.product || '').localeCompare(b.product || ''));
};
const expandOutQuantity = (lotIds, qty) => {
  const lines = [];
  let need = toNum(qty);
  lotIds.forEach(id => {
    if (need <= 0) return;
    const l = S.lots.get(id);
    if (!l || l.deleted) return;
    const n = Math.min(need, Math.max(0, freeOf(l)));
    if (n > 0) lines.push({ id, qty: n });
    need -= n;
  });
  return lines;
};
function janNameMismatches() {
  const m = new Map();
  liveLots().forEach(l => {
    const j = janOf(l); if (!j || remain(l) <= 0) return;
    const k = l.seller + '\t' + j;
    (m.get(k) || m.set(k, []).get(k)).push(l);
  });
  return [...m.values()].filter(ls => new Set(ls.map(l => l.product.trim())).size > 1)
    .map(ls => ls.sort((a, b) => a.inDate.localeCompare(b.inDate)));
}
function alignNamesOnAdd(r, items) {
  const changes = [];
  items.forEach(it => {
    const seller = r ? sellerKey(r) : it.seller;
    const jan = isJan(half(it.jan || '').trim()) ? half(it.jan).trim() : '';
    const base = sameJanLots(seller, jan)[0];
    if (base && base.product.trim() !== String(it.product || '').trim()) changes.push({ it, name: base.product });
  });
  if (!changes.length) return;
  if (confirm(`同じJANの在庫がすでにあります。商品名を今の在庫の名前にそろえますか？\n（そろえると、セラー様のシートで同じ商品だと分かりやすくなります）\n\n` +
    changes.map(c => `・${c.it.product}\n → ${c.name}`).join('\n'))) changes.forEach(c => { c.it.product = c.name; });
}
async function alignJanNames(seller, jan, name) {
  const targets = sameJanLots(seller, jan).filter(l => l.product.trim() !== name.trim());
  if (!targets.length) return 0;
  const b = writeBatch(db);
  targets.forEach(l => b.update(doc(db, 'hokan_lots', l.id), { product: name }));
  await b.commit();
  return targets.length;
}

async function addLots(r, items, inDate) {
  alignNamesOnAdd(r, items);
  for (let i = 0; i < items.length; i += 400) {
    const b = writeBatch(db);
    items.slice(i, i + 400).forEach(it => b.set(doc(collection(db, 'hokan_lots')), {
      seller: r ? sellerKey(r) : it.seller, sellerName: r ? (r.name || '') : (it.sellerName || ''),
      product: it.product, qtyIn: it.qty, inDate, reqId: r ? r.id : '', outs: [], addIns: [], memo: '', orderId: it.orderId || '', jan: it.jan || '', model: it.model || '', expiry: it.expiry || '', shelf: it.shelf || '',
      by: S.user.email, at: serverTimestamp()
    }));
    await b.commit();
    if (items.length > 400) toast(`登録中… ${Math.min(i + 400, items.length)}／${items.length}件`);
  }
}

async function undoReqIns(lots, reqId) {
  await runTransaction(db, async tx => {
    const ids = [...new Set(lots.map(l => l.id))], got = [];
    for (const id of ids) got.push(await tx.get(doc(db, 'hokan_lots', id)));
    const changes = [];
    for (const s of got) {
      if (!s.exists()) throw new Error('取り消す在庫が見つかりません。画面を更新してから、もう一度お試しください');
      const d = s.data();
      const outQty = (d.outs || []).reduce((sum, o) => sum + (Number(o.qty) || 0), 0);
      if (d.reqId === reqId) {
        if (outQty > 0) throw new Error('この入庫分はすでに出庫があるため、在庫は取り消せません');
        if ((d.addIns || []).some(a => a.reqId && a.reqId !== reqId)) {
          throw new Error('この在庫には別の依頼で追加入庫があるため、最初の入庫は取り消せません');
        }
        changes.push([s.ref, null]);
        continue;
      }
      const target = (d.addIns || []).filter(a => a.reqId === reqId);
      if (!target.length) throw new Error('追加入庫の記録が見つかりません。画面を更新してから、もう一度お試しください');
      const sub = target.reduce((sum, a) => sum + (Number(a.qty) || 0), 0);
      const qtyIn = (Number(d.qtyIn) || 0) - sub;
      if (qtyIn < outQty) throw new Error(`「${d.product}」は追加入庫後に出庫されているため、追加入庫を取り消すと在庫が合いません`);
      changes.push([s.ref, { qtyIn, addIns: (d.addIns || []).filter(a => a.reqId !== reqId) }]);
    }
    for (const [ref, data] of changes) {
      if (data) tx.update(ref, data);
      else tx.delete(ref);
    }
  });
}

// ========== 入庫・出庫の入力欄に出す「候補」 ==========
// 社内の在庫データ（読み込み済みのもの）から探すので、Firestoreやzaicoの読み取りは増えない。
// SG に「入力欄のid（または .hk-p／.hk-c）」→ 候補の出し方 を登録しておくと、その欄に入力したときに下に候補が出る。
const SG = new Map();
const sgText = v => String(v ?? '').normalize('NFKC').toLowerCase().replace(/[\u3041-\u3096]/g, c => String.fromCharCode(c.charCodeAt(0) + 0x60));   // 全角半角・ひらがなカタカナの違いをなくす
const sgKey = v => sgText(v).replace(/\s/g, '');
// 名前がどれくらい似ているか（0〜1）。2文字ずつに区切って、短いほうの何割が重なるかを見る
function sgSim(a, b) {
  a = sgKey(a).replace(/[^\p{L}\p{N}]/gu, ''); b = sgKey(b).replace(/[^\p{L}\p{N}]/gu, '');
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const grams = s => { const g = new Set(); for (let i = 0; i < s.length - 1; i++) g.add(s.slice(i, i + 2)); return g; };
  const x = grams(a), y = grams(b);
  let n = 0; x.forEach(g => { if (y.has(g)) n++; });
  return n / Math.min(x.size, y.size);
}
// list … { name, code, sub, qty, extra, data } の一覧。似た名前は、ぴったり含む商品がないときだけ出す
function sgSearch(list, text) {
  const words = sgText(text).split(/\s+/).filter(Boolean), q = sgKey(text);
  if (!words.length) return { hits: list, similar: false };
  const hits = [];
  list.forEach(x => {
    const hay = sgKey(`${x.name} ${x.code || ''} ${x.extra || ''}`);
    if (!words.every(w => hay.includes(w))) return;
    hits.push({ x, s: (x.code && sgKey(x.code) === q) || sgKey(x.name) === q ? 3 : sgKey(x.name).startsWith(q) || (x.code && sgKey(x.code).startsWith(q)) ? 2 : 1 });
  });
  if (hits.length) return { hits: hits.sort((a, b) => b.s - a.s).map(h => h.x), similar: false };
  if (/^[\d\-]+$/.test(q)) return { hits: [], similar: false };
  const near = list.map(x => ({ x, s: sgSim(text, x.name) })).filter(h => h.s >= 0.5).sort((a, b) => b.s - a.s);
  return { hits: near.map(h => h.x), similar: true };
}
const SG_MAX = 20;
const sg = { box: null, el: null, cfg: null, hits: [], cur: -1 };
const sgCfg = el => !el || !el.classList ? null : SG.get(el.id) || (el.classList.contains('hk-p') ? SG.get('.hk-p') : el.classList.contains('hk-c') ? SG.get('.hk-c') : null) || null;
const sgCount = () => sg.hits.length;
function sgHide() { if (sg.box) sg.box.remove(); Object.assign(sg, { box: null, el: null, cfg: null, hits: [], cur: -1 }); }
function sgShow(el) {
  const cfg = sgCfg(el);
  sgHide();
  if (!cfg) return;
  const text = el.value.trim();
  if (!text && cfg.needText) return;
  const list = cfg.list(el, text);
  if (!list) return;
  let { hits, similar } = typeof list === 'string' ? { hits: [], similar: false } : sgSearch(list, text);
  if (cfg.hideExact && hits.length === 1 && sgKey(hits[0].code) === sgKey(text)) return;   // コードがぴったり合えば、欄の側で自動で選ばれる
  if (!hits.length && typeof list !== 'string' && (!text || cfg.quiet)) return;
  const host = el.closest('.hk-row, .field'); if (!host) return;
  const box = document.createElement('div');
  box.className = 'sg'; box.setAttribute('role', 'listbox'); box.setAttribute('aria-label', '候補');
  const head = typeof list === 'string' ? list : !hits.length ? '当てはまる候補がありません' : similar ? '似ている商品' : (cfg.head || '候補') ;
  box.innerHTML = `<div class="sg-h">${esc(head)}</div>` +
    hits.slice(0, SG_MAX).map((x, i) => `<button type="button" class="sg-i" role="option" tabindex="-1" data-i="${i}"><span>${esc(x.name || '（商品名なし）')}<small>${esc(x.sub || '')}</small></span>${x.qty == null ? '' : `<b class="${Number(x.qty) > 0 ? '' : 'zero'}"><small>在庫</small>${esc(x.qty)}</b>`}</button>`).join('') +
    (hits.length > SG_MAX ? `<div class="sg-h">ほか${hits.length - SG_MAX}件（続けて入力すると絞り込めます）</div>` : '');
  const h = host.getBoundingClientRect(), r = el.getBoundingClientRect();
  box.style.top = (r.bottom - h.top + 3) + 'px';
  box.onmousedown = e => e.preventDefault();   // 候補を押したときに、先に入力欄から外れて閉じてしまうのを防ぐ
  box.onclick = e => { e.preventDefault(); e.stopPropagation(); const b = e.target.closest('.sg-i'); if (b) sgPick(+b.dataset.i); };
  host.appendChild(box);
  Object.assign(sg, { box, el, cfg, hits: hits.slice(0, SG_MAX), cur: -1 });
}
function sgPick(i) {
  const { el, cfg } = sg, x = sg.hits[i];
  if (!x) return;
  sgHide();
  $('sheet').dataset.dirty = '1';
  cfg.pick(x.data, el);
}
function sgMove(d) {
  const n = sg.hits.length; if (!n) return;
  sg.cur = (sg.cur + d + (sg.cur < 0 && d < 0 ? 1 : 0) + n) % n;
  sg.box.querySelectorAll('.sg-i').forEach((b, i) => { b.setAttribute('aria-selected', i === sg.cur); if (i === sg.cur) b.scrollIntoView({ block: 'nearest' }); });
}
document.addEventListener('focusin', e => { if (sgCfg(e.target)) sgShow(e.target); else if (sg.box && !sg.box.contains(e.target)) sgHide(); });
document.addEventListener('focusout', e => { if (e.target === sg.el) sgHide(); });
document.addEventListener('input', e => { if (sgCfg(e.target)) sgShow(e.target); }, true);
document.addEventListener('keydown', e => {
  if (!sg.box || e.target !== sg.el || e.isComposing) return;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { if (sg.hits.length) { e.preventDefault(); sgMove(e.key === 'ArrowDown' ? 1 : -1); } return; }
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); sgHide(); return; }
  if (e.key === 'Enter' && sg.cur >= 0) { e.preventDefault(); e.stopPropagation(); sgPick(sg.cur); }
}, true);

// ---- 保管在庫の入庫：同じセラーが前に預けた商品を候補に出す ----
function hokanProducts(seller) {
  const m = new Map();
  lotsOf(seller).forEach(l => {   // 保管日の古い順なので、最後に残るのがいちばん新しい情報
    const code = janOf(l) || String(l.model || '').trim(), k = (code || '') + '\t' + norm(l.product);
    const p = m.get(k) || { left: 0, shelf: '' };
    m.delete(k);
    m.set(k, { product: l.product, jan: janOf(l), model: l.model || '', left: p.left + remain(l), shelf: lotShelf(l) || p.shelf, inDate: l.inDate });
  });
  return [...m.values()].reverse();
}
const rowSuggest = {
  list: (el, text) => {
    const seller = ($('nlS') || $('hkSeller') || { value: '' }).value.trim();
    if (!seller) return '先に管理番号（セラー）を入れると、候補が出ます';
    return hokanProducts(seller).map(p => ({ name: p.product, code: p.jan || p.model, qty: p.left, data: p,
      sub: [p.jan ? 'JAN ' + p.jan : p.model, p.shelf && '棚番 ' + p.shelf, '前回 ' + p.inDate].filter(Boolean).join('・') }));
  },
  head: '前に預かった商品', quiet: true,
  pick: (p, el) => {
    const row = el.closest('.hk-row'), ci = row.querySelector('.hk-c'), sh = row.querySelector('.hk-shelf');
    row.querySelector('.hk-p').value = p.product;
    if (p.jan || p.model) { ci.value = p.jan || p.model; ci.dataset.jan = p.jan || ''; }
    if (!sh.value.trim()) sh.value = p.shelf;
    row.querySelector('.hk-hits').innerHTML = '';
    rowsTotal();
    row.querySelector('.hk-q').focus();
  }
};
SG.set('.hk-p', rowSuggest);
SG.set('.hk-c', { ...rowSuggest, needText: true });

function parsePaste(text) {
  const merged = new Map();
  const put = (product, jan, qty, orderId = '', expiry = '') => {
    const key = product + '\t' + jan + '\t' + orderId + '\t' + expiry;
    const m = merged.get(key) || { product, code: jan, qty: 0, orderId, expiry };
    m.qty += qty; merged.set(key, m);
  };
  String(text).split(/\r?\n/).forEach(raw => {
    const line = raw.trim();
    if (!line) return;
    if (!line.includes('\t')) { const o = parseOidLine(line); if (o) { put(o.product, '', o.qty, o.orderId); return; } }
    if (!line.includes('\t')) {
      const h = half(line);
      const m = h.match(/^(.*?)[\s ]*(?:[x×X＊*]|数量[:：]?)[\s ]*([\d,]+)\s*(?:個|点|枚|本|セット|pcs)?$/i)
             || h.match(/^(.*?)[\s ]*([\d,]+)\s*(?:個|点|枚|本|セット|pcs)$/i);
      if (m && m[1].trim()) {
        const words = line.slice(0, m[1].length).trim().split(/[\s ]+/);
        const ji = words.findIndex(w => isJan(half(w)));
        const jan = ji >= 0 ? half(words.splice(ji, 1)[0]) : '';
        const ei = words.findIndex(w => toYmd(w));
        const expiry = ei >= 0 ? toYmd(words.splice(ei, 1)[0]) : '';
        const product = words.join(' ').trim(), qty = toNum(m[2]);
        if (product && qty) { put(product, jan, qty, '', expiry); return; }
      }
    }
    const cols = (line.includes('\t') ? line.split('\t') : line.split(/[,，]/)).map(c => c.trim()).filter(Boolean);
    if (cols.length < 2) return;
    let qi = -1;
    const ei = cols.findIndex(c => toYmd(c));
    const expiry = ei >= 0 ? toYmd(cols.splice(ei, 1)[0]) : '';
    for (let i = cols.length - 1; i >= 1; i--) if (/^[0-9０-９,，]+\s*(個|点|枚|本|セット|pcs)?$/i.test(cols[i])) { qi = i; break; }
    if (qi < 0) return;
    const head = cols.slice(0, qi);
    const ji = head.findIndex(c => isJan(half(c)));
    const jan = ji >= 0 ? half(head.splice(ji, 1)[0]) : '';
    const qty = toNum(cols[qi]), product = head.join(' ').trim();
    if (!qty || !product) return;
    put(product, jan, qty, '', expiry);
  });
  return [...merged.values()];
}
const pasteBox = () => `<details class="bd paste" style="margin:8px 0"><summary>Excel・スプレッドシートからまとめて貼り付け</summary>
  <textarea id="hkPaste" rows="6" placeholder="「商品名」「数量」の列をコピーして貼り付けるか、「商品名 1個」のように1行ずつ書いて貼り付けてください（JAN・賞味期限（2026/12/31 の形）があれば一緒に読み込みます。見出し行があっても大丈夫です）"></textarea>
  <div class="actions" style="margin-top:6px"><button class="mini" id="hkPasteGo">下の表に読み込む</button></div></details>`;
function rowsTotal() {
  const rows = [...document.querySelectorAll('#hkRows .hk-row')].map(x => ({ p: x.querySelector('.hk-p').value.trim(), q: toNum(x.querySelector('.hk-q').value) })).filter(x => x.p || x.q);
  if ($('hkTotal')) $('hkTotal').textContent = rows.length ? `${rows.length}商品・合計${rows.reduce((s, x) => s + x.q, 0)}点` : '';
}
function bindRows(onChange) {
  if (!$('hkRows')) return;
  const changed = () => { if (onChange) onChange(); rowsTotal(); };
  $('hkAdd').onclick = () => { $('hkRows').insertAdjacentHTML('beforeend', itemRow()); changed(); };
  $('hkRows').onclick = e => {
    const b = e.target.closest('.hk-del'); if (b) { b.parentElement.remove(); changed(); return; }
    const f = e.target.closest('.hk-find'); if (f) findProduct(f.closest('.hk-row'), f);
    const c = e.target.closest('.hk-cam');
    if (c) {
      const row = c.closest('.hk-row');
      openCamera(code => {
        const ci = row.querySelector('.hk-c');
        ci.value = code; ci.dataset.jan = '';
        $('sheet').dataset.dirty = '1';
        findProduct(row, row.querySelector('.hk-find'));
      });
    }
  };
  $('hkRows').onkeydown = e => {
    if (e.key === 'Enter' && e.target.classList.contains('hk-c')) { e.preventDefault(); const row = e.target.closest('.hk-row'); findProduct(row, row.querySelector('.hk-find')); }
  };
  $('hkRows').oninput = e => { if (e.target.classList.contains('hk-c')) e.target.dataset.jan = ''; rowsTotal(); };
  if ($('hkCancel')) $('hkCancel').onchange = () => $('hkRows').classList.toggle('oid', $('hkCancel').checked);
  if ($('hkPasteGo')) $('hkPasteGo').onclick = () => {
    const items = parsePaste($('hkPaste').value);
    if (!items.length) { toast('商品名と数量を読み取れませんでした。「商品名」「数量」の2列をコピーするか、「商品名 1個」の形で貼り付けてください'); return; }
    const filled = [...document.querySelectorAll('#hkRows .hk-row')].some(x => x.querySelector('.hk-p').value.trim() || x.querySelector('.hk-q').value.trim());
    if (filled) $('hkRows').insertAdjacentHTML('beforeend', items.map(itemRow).join(''));
    else $('hkRows').innerHTML = items.map(itemRow).join('');
    if (items.some(i => i.orderId) && $('hkCancel')) { $('hkCancel').checked = true; $('hkRows').classList.add('oid'); }
    $('hkPaste').value = '';
    $('hkPaste').closest('details').open = false;
    changed();
    toast(`${items.length}商品を読み込みました。内容を確認して登録してください`);
  };
  rowsTotal();
}
async function applyOut(plan, info) {
  await runTransaction(db, async tx => {
    const got = [];
    for (const p of plan) got.push([p, await tx.get(doc(db, 'hokan_lots', p.id))]);
    for (const [p, s] of got) {
      if (!s.exists()) throw new Error('在庫が見つかりません');
      const l = s.data();
      if (remain(l) < p.qty) throw new Error(`「${l.product}」の残りが足りません（残り${remain(l)}点）`);
    }
    for (const [p, s] of got) tx.update(s.ref, { outs: [...(s.data().outs || []), {
      id: uid(), date: info.date, qty: p.qty, reqId: info.reqId || '', memo: info.memo || '', by: S.user.email, at: new Date().toISOString() }] });
  });
}
async function removeOuts(lotIds, test) {
  await runTransaction(db, async tx => {
    const got = [];
    for (const id of lotIds) got.push(await tx.get(doc(db, 'hokan_lots', id)));
    for (const s of got) if (s.exists()) tx.update(s.ref, { outs: (s.data().outs || []).filter(o => !test(o)) });
  });
}

const sellerDocId = k => String(k).replace(/\//g, '_');
const sellerInfo = k => S.sellers.get(sellerDocId(k)) || {};
const feeMode = k => { const m = sellerInfo(k).feeMode; return m === 'pallet' || m === 'none' ? m : 'item'; };
const palletFee = k => { const d = sellerInfo(k); return (Number(d.pallets) || 0) * (Number(d.palletRate) || 0); };
function feeLabel(k) {
  const m = feeMode(k), d = sellerInfo(k);
  if (m === 'pallet') return `パレット契約 ${Number(d.pallets) || 0}枚 × ${yen(Number(d.palletRate) || 0)}／月`;
  if (m === 'none') return '保管料なし（別請求など）';
  return `1点 月${HOKAN_RATE}円（${HOKAN_FREE_MONTHS}ヶ月無料）`;
}
function shareLine(seller) {
  const d = sellerInfo(seller);
  const parts = [];
  if (feeMode(seller) !== 'item') parts.push(`<b>${esc(feeLabel(seller))}</b>`);
  if (d.sheetUrl && d.mails) parts.push(`<span class="badge free" style="margin:0">作成済み・共有済み</span>`);
  else if (d.sheetUrl) parts.push(`<span class="badge fee" style="margin:0">作成済み・セラー未共有</span>`);
  else if (d.mails) parts.push('<span class="warn">未作成（次の更新で作ります）</span>');
  else parts.push('<span class="warn">未作成・共有メール未設定</span>');
  if (d.sheetUrl) parts.push(`<a href="${esc(d.sheetUrl)}" target="_blank" rel="noopener">シートを開く</a>${d.updatedAt ? ` 更新 ${esc(String(d.updatedAt).slice(5, 16).replace('T', ' '))}` : ''}`);
  if (d.error) parts.push(`<span class="err">${esc(d.error)}</span>`);
  return `<div class="share"><span>${parts.join(' ')}</span><button class="mini" data-share="${esc(seller)}">共有設定</button></div>`;
}
const sumQty = a => a.reduce((s, x) => s + x.qty, 0);

function needsHokanDialog(r) {
  if (isHokanIn(r)) return true;
  if (isHokanOut(r)) return true;
  if (isLzHokanIn(r)) return true;
  if (isLzHokanOut(r)) return true;
  if (isShopeeHokan(r) && (/保管/.test(r.type || '') || /出荷|発送|出庫|返品|Amazon\s*返品|アマゾン\s*返品/i.test(r.type || ''))) return true;
  return false;
}

async function stockOnUndo(r, silent) {
  const ins = lotsIn(r.id), outs = outsOf(r.id);
  if (isHokanIn(r) && ins.length) {
    if (silent || confirm('登録・追加入庫した在庫も取り消しますか？')) {
      await undoReqIns(ins, r.id);
    }
  }
  if (isHokanOut(r)) {
    if (outs.length && (silent || confirm(`出庫した在庫（${sumQty(outs)}点）を元に戻しますか？`))) {
      await removeOuts([...new Set(outs.map(o => o.lot.id))], o => o.reqId === r.id);
    }
  }
}

const todayJST = () => new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

$('loginBtn').onclick = () => signInWithPopup(auth, new GoogleAuthProvider()).catch(e => $('loginMsg').textContent = 'ログインできませんでした：' + e.message);
$('logout').onclick = () => signOut(auth);

onAuthStateChanged(auth, user => {
  S.unsubs.forEach(u => u()); S.unsubs = [];
  S.loaded = { reqs: false, acts: false };
  S.reqs.clear(); S.acts.clear(); S.narrow = false; S.allLoaded = false;
  S.lots.clear(); S.sellers.clear(); S.cancels = {}; S.lotsErr = ''; IDX = null;
  S.user = user;
  lzReset();
  $('loginView').hidden = !!user;
  $('appView').hidden = !user;
  if (!user) return;
  $('userEmail').textContent = user.email;
  listen();
});

function listen() {
  const denied = e => {
    $('list').innerHTML = `<div class="alert">${e.code === 'permission-denied'
      ? 'このアカウントには閲覧の許可がありません。管理者に追加を依頼してください。'
      : '読み込みに失敗しました：' + esc(e.message)}</div>`;
  };
  listenReqs(denied);
  S.unsubs.push(onSnapshot(collection(db, 'hokan_lots'), snap => {
    snap.docChanges().forEach(c => c.type === 'removed' ? S.lots.delete(c.doc.id) : S.lots.set(c.doc.id, { id: c.doc.id, ...c.doc.data() }));
    IDX = null;
    S.lotsErr = '';
    render();
  }, e => { S.lotsErr = e.code === 'permission-denied' ? '保管在庫（hokan_lots）を読み書きする許可がありません。Firestoreのルールに追加してください。' : '保管在庫を読み込めませんでした：' + e.message; render(); }));
  S.unsubs.push(onSnapshot(collection(db, 'hokan_sellers'), snap => {
    snap.docChanges().forEach(c => c.type === 'removed' ? S.sellers.delete(c.doc.id) : S.sellers.set(c.doc.id, c.doc.data()));
    render();
  }, () => {}));
  S.unsubs.push(onSnapshot(doc(db, 'settings', 'jan_images'), d => {
    IMG.map = Object.assign({}, IMG.map, (d.data() || {}).codes || {}); IMG.loaded = true; render();
  }, () => { IMG.loaded = true; }));
  S.unsubs.push(onSnapshot(doc(db, 'settings', 'irai_cancel'), d => { S.cancels = (d.data() || {}).ids || {}; render(); }, () => {}));
  S.unsubs.push(onSnapshot(doc(db, 'irai_meta', 'status'), d => {
    const m = d.data() || {};
    $('meta').textContent = m.syncedAt ? 'シート同期 ' + m.syncedAt.slice(5) : 'シート同期 待機中';
    $('alerts').innerHTML = (m.errors || []).map(e => `<div class="alert">同期できなかったシートがあります：${esc(e)}</div>`).join('');
  }, () => {}));
}

const REQ_RECENT_DAYS = 60;
const ACT_RECENT_DAYS = 90;
async function listenReqs(denied) {
  const reqCol = collection(db, 'irai_requests'), actCol = collection(db, 'irai_actions');
  const since = Date.now() - REQ_RECENT_DAYS * DAY, actSince = new Date(Date.now() - ACT_RECENT_DAYS * DAY);
  if (!S.user) return;
  S.narrow = true; S.allLoaded = false;
  const actQ = query(actCol, where('at', '>=', actSince));
  const apply = (map, c) => c.type === 'removed' ? (S.allLoaded && S.narrow ? null : map.delete(c.doc.id)) : map.set(c.doc.id, c.doc.data());
  const inQ = [new Set(), new Set()], ready = [false, false];
  const watch = (q, i) => onSnapshot(q, snap => {
    snap.docChanges().forEach(c => {
      const id = c.doc.id;
      if (c.type === 'removed') {
        inQ[i].delete(id);
        if (!inQ[1 - i].has(id) && !(S.allLoaded && S.narrow)) S.reqs.delete(id);
      } else { inQ[i].add(id); S.reqs.set(id, c.doc.data()); }
    });
    ready[i] = true; if (ready[0] && ready[1]) { S.loaded.reqs = true; render(); }
  }, denied);
  S.unsubs.push(watch(query(reqCol, where('done', '==', false)), 0));
  S.unsubs.push(watch(query(reqCol, where('t', '>=', since)), 1));
  S.unsubs.push(onSnapshot(actQ, snap => { snap.docChanges().forEach(c => apply(S.acts, c)); S.loaded.acts = true; render(); }, denied));
}

async function loadAllReqs(btn) {
  if (S.allLoaded || S.loadingAll) return;
  S.loadingAll = true; if (btn) { btn.disabled = true; btn.textContent = '読み込み中…'; }
  try {
    const [rs, as] = await Promise.all([getDocs(collection(db, 'irai_requests')), getDocs(collection(db, 'irai_actions'))]);
    rs.forEach(d => { if (!S.reqs.has(d.id)) S.reqs.set(d.id, d.data()); });
    as.forEach(d => { if (!S.acts.has(d.id)) S.acts.set(d.id, d.data()); });
    S.allLoaded = true;
  } catch (e) { toast('過去分を読み込めませんでした：' + e.message); }
  finally { S.loadingAll = false; render(); }
}

function effective(r) {
  const a = S.acts.get(r.id);
  let e = r;
  if (a) {
    const fix = a.userFix ? { user: a.userFix, userOrig: r.user, nameOrig: r.name, name: a.nameFix || r.name, userFix: a.userFix, nameFix: a.nameFix || '' } : {};
    e = { ...r, done: a.done, doneDate: a.doneDate, note: a.note ?? r.note, pending: true, error: a.error || '', ...fix };
  }
  const c = S.cancels[r.id];
  if (c) e = { ...e, done: true, doneDate: c.date || e.doneDate, canceled: true, cancelReason: c.reason || '', cancelBy: c.by || '', cancelDate: c.date || '' };
  return e;
}
const statusOk = r => S.status === 'all' || (S.status === 'open' ? !r.done : S.status === 'cancel' ? !!r.canceled : (r.done && !r.canceled));
function allRecs() { return [...S.reqs.values()].map(effective); }
function find(id) { const r = S.reqs.get(id); return r ? effective(r) : null; }

function ageText(t) {
  if (!t) return { txt: '', late: false };
  const d = Math.floor((Date.now() - t) / DAY);
  return { txt: d <= 0 ? '今日' : d + '日前', late: d >= 2 };
}

function filtered(recs) {
  const q = S.q.trim().toLowerCase();
  const list = recs.filter(r =>
    (S.form === 'all' || r.form === S.form) &&
    statusOk(r) &&
    (S.type === 'all' || r.type === S.type) &&
    (!q || [r.order, r.user, r.name, r.email, r.product, r.note, r.cancelReason, ...(r.fields || []).map(f => f.v)].join(' ').toLowerCase().includes(q))
  );
  list.sort((a, b) => S.status === 'open' ? a.t - b.t : b.t - a.t);
  return list;
}

let summaryTimer = null, lastSummary = '';
function saveSummary(recs) {
  if (!S.loaded.reqs || !S.loaded.acts || !S.user) return;
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' });
  const forms = {};
  recs.forEach(r => {
    const f = forms[r.form] ||= { pending: 0, today: 0 };
    if (!r.done) f.pending++;
    if (r.t && new Date(r.t).toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' }) === today) f.today++;
  });
  clearTimeout(summaryTimer);
  summaryTimer = setTimeout(() => {
    const json = JSON.stringify(forms);
    if (json === lastSummary) return;
    lastSummary = json;
    setDoc(doc(db, 'settings', 'irai_summary'), { forms, at: serverTimestamp(), by: S.user.email })
      .catch(e => console.warn('未対応件数の保存に失敗', e));
  }, 2000);
}

function render() {
  const recs = allRecs();
  saveSummary(recs);
  document.querySelectorAll('#views button').forEach(b => b.setAttribute('aria-pressed', b.dataset.v === S.view));
  $('reqView').hidden = S.view !== 'req';
  $('stockView').hidden = S.view !== 'stock';
  $('billView').hidden = S.view !== 'bill';
  $('lzView').hidden = S.view !== 'lz';
  $('zcView').hidden = S.view !== 'zc';
  $('zcBar').hidden = !(S.view === 'zc' && ZC.cart.size && !ZC.editMode);
  if (S.view === 'req') renderReq(recs);
  else if (S.view === 'stock') renderStock();
  else if (S.view === 'lz') renderLz();
  else if (S.view === 'zc') renderZc();
  else renderBill();

  const sh = $('sheet'), openId = sh.dataset.id;
  if (openId && sh.classList.contains('open')) {
    if (sh.dataset.kind === 'lot') { if (S.lots.has(openId)) fillLotSheet(openId); }
    else { const r = find(openId); if (r) fillSheet(r); }
  }
}

function renderReq(recs) {
  const open = f => recs.filter(r => !r.done && (f === 'all' || r.form === f)).length;
  const tabs = [['all', 'すべて'], ...FORM_ORDER];
  $('tabs').innerHTML = tabs.map(([k, lb]) =>
    `<button class="tab" data-f="${k}" aria-pressed="${S.form === k}"><span class="lb">${esc(lb)}</span><span class="num">${open(k)}<small>件</small></span></button>`).join('');

  const base = recs.filter(r => (S.form === 'all' || r.form === S.form) && statusOk(r));
  const types = {};
  base.forEach(r => types[r.type] = (types[r.type] || 0) + 1);
  if (S.type !== 'all' && !types[S.type]) S.type = 'all';
  $('chips').innerHTML = `<button class="chip" data-t="all" aria-pressed="${S.type === 'all'}">すべての種別<span>${base.length}</span></button>` +
    Object.keys(types).sort((a, b) => types[b] - types[a]).map(t =>
      `<button class="chip" data-t="${esc(t)}" data-k="${kindOf(t)}" aria-pressed="${S.type === t}">${esc(t)}<span>${types[t]}</span></button>`).join('');

  document.querySelectorAll('#status button').forEach(b => b.setAttribute('aria-pressed', b.dataset.s === S.status));

  const list = filtered(recs);
  const shown = list.slice(0, S.limit);
  $('list').innerHTML = shown.length ? shown.map(itemHtml).join('') :
    `<div class="empty">${S.status === 'open' && !S.q ? '未対応の依頼はありません。' : S.status === 'cancel' && !S.q ? '取り消した依頼はありません。' : '条件に合う依頼はありません。検索語や種別を変えてみてください。'}</div>`;
  $('more').hidden = list.length <= S.limit;
  $('more').textContent = `さらに表示（残り${list.length - S.limit}件）`;
  const pastNote = $('pastNote');
  pastNote.hidden = !(S.narrow && !S.allLoaded && (S.status !== 'open' || S.q.trim()));
  if (!pastNote.hidden) pastNote.innerHTML = `対応済の依頼は直近${REQ_RECENT_DAYS}日分を表示しています。<button class="mini" id="loadPast">それより前も読み込む</button>`;
}

function statusTag(r) {
  if (r.error) return `<span class="err">${esc(r.error)}</span>`;
  if (r.pending) return `<span class="pending">シート反映待ち</span>`;
  return '';
}

function hokanTag(r) {
  if (r.canceled) return '';
  if (isLzHokanIn(r) || isLzHokanOut(r)) return '<span class="badge free" style="margin:0">ラザダ在庫（定者）</span>';
  if (isHokanIn(r)) return lotsIn(r.id).length ? '<span class="hk-ok">在庫登録済</span>' : (r.done ? '<span class="pending">在庫未登録</span>' : '');
  if (isHokanOut(r)) {
    if (outsOf(r.id).length) return '<span class="hk-ok">出庫済</span>';
    return r.done ? '<span class="pending">在庫未出庫</span>' : '';
  }
  return '';
}

// 依頼の種別ごとの色分け（色は irai.css の [data-k]）。in=保管 out=出荷・配送 ret=返品 cx=キャンセル etc=その他
function kindOf(type) {
  const t = half(type || '');
  if (/返品|返送/.test(t)) return 'ret';
  if (/出荷|発送|出庫/.test(t)) return 'out';
  if (/保管|入庫/.test(t)) return 'in';
  if (/キャンセル|取消|取り消/.test(t)) return 'cx';
  if (/配送|転送/.test(t)) return 'out';
  return 'etc';
}

function itemHtml(r) {
  const a = ageText(r.t);
  const tags = statusTag(r) + hokanTag(r);
  const doneTag = r.canceled ? `<span class="cxl">取消 ${esc(r.cancelDate)}</span>` : r.done ? `<span>済 ${esc(r.doneDate)}</span>` : '';
  return `<div class="item ${r.done ? 'is-done' : ''} ${r.canceled ? 'is-cancel' : ''}" data-f="${r.form}" data-k="${kindOf(r.type)}">
    <div class="band"><span class="type">${esc(r.type)}</span><span class="age ${!r.done && a.late ? 'late' : ''}">${a.txt}</span></div>
    <button class="body" data-open="${esc(r.id)}">
      <div class="l2">${r.user ? `<span class="no">${esc(r.user)}</span>` : ''}${esc(r.name || (r.user ? '' : '（名前なし）'))}</div>
      ${r.order ? `<div class="ord">${esc(r.order)}</div>` : ''}
      <div class="l3">${r.canceled && r.cancelReason ? `理由：${esc(r.cancelReason)} ` : ''}${esc(r.product)}</div>
      <div class="l1"><span class="form">${esc(r.formLabel)}</span>${doneTag}${tags}</div>
    </button>
    <button class="quick ${r.done ? '' : 'do'}" data-quick="${esc(r.id)}">${r.done ? '戻す' : '完了'}</button>
  </div>`;
}

function openSheet(r, focusHokan = false) {
  $('sheet').dataset.id = r.id;
  $('sheet').dataset.kind = 'req';
  $('sheet').dataset.dirty = '';
  fillSheet(r, true);
  $('bg').style.display = 'block';
  requestAnimationFrame(() => {
    $('sheet').classList.add('open');
    if (focusHokan) {
      const target = $('sheet').querySelector('.hk');
      if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  });
}

function fillSheet(r, force) {
  if (!force && sheetBusy()) return;
  const rows = [['受付日時', r.ts], ['管理番号', r.user + (r.userOrig ? `（依頼時は ${r.userOrig}・修正済み）` : '')], ['名前', r.name], ['メール', r.email],
    ...(r.fields || []).map(f => [f.k, f.v])].filter(x => x[1]);
  const isUrl = v => /^https?:\/\//.test(v);
  const val = v => isUrl(v) ? `<a href="${esc(v)}" target="_blank" rel="noopener">ファイルを開く</a>` : esc(v);
  $('sheet').dataset.f = r.form;
  $('sheet').dataset.k = kindOf(r.type);
  $('sheet').innerHTML = `
    <div class="sheet-h">
      <div><h2><span class="kind">${esc(r.type)}</span></h2><div class="sub">${esc(r.formLabel)} ${r.canceled ? '<span class="cxl">取消 ' + esc(r.cancelDate) + '</span>' : r.done ? '対応済 ' + r.doneDate : '未対応・' + ageText(r.t).txt} ${statusTag(r)}</div></div>
      <button class="close" id="closeSheet" aria-label="閉じる">×</button>
    </div>
    ${r.canceled ? `<div class="cxl-box"><b>この依頼は取り消し済みです</b><br>
      取消日 ${esc(r.cancelDate)}${r.cancelBy ? ` 操作 ${esc(r.cancelBy)}` : ''}${r.cancelReason ? `<br>理由：${esc(r.cancelReason)}` : ''}</div>` : ''}
    <dl>${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd class="${isUrl(v) ? '' : 'copy'}" data-copy="${esc(v)}">${val(v)}</dd>`).join('')}</dl>
    <p class="hint">項目をタップするとコピーできます。</p>
    ${r.noteLabel ? `<div class="note"><label for="noteIn">${esc(r.noteLabel)}</label>
      <div class="note-row"><input id="noteIn" value="${esc(r.note || '')}"><button class="btn" id="saveNote">保存</button></div></div>` : ''}
    ${r.canceled ? '' : fixBar(r) + hokanPanel(r)}
    ${shipCancelPanel(r)}
    <div class="actions">
      <button class="primary ${r.done ? 'undo' : ''}" id="toggleDone">${r.canceled ? '取り消しをやめる（未対応に戻す）' : r.done ? '未対応に戻す' : '完了にする'}</button>
      <a class="link" href="${esc(r.url)}" target="_blank" rel="noopener">シートで開く</a>
    </div>
    ${r.canceled ? '' : `<div class="actions" style="margin-top:10px;justify-content:flex-end"><button class="mini danger" id="cancelReq">この依頼を取り消す</button></div>`}`;
  $('closeSheet').onclick = closeSheet;
  if ($('toggleDone')) $('toggleDone').onclick = () => {
    if (!r.done && !r.canceled && needsHokanDialog(r)) { toggleDone(r.id, false, true); return; }
    closeSheet(); toggleDone(r.id);
  };
  if ($('cancelReq')) $('cancelReq').onclick = () => cancelReq(r.id);
  if ($('saveNote')) $('saveNote').onclick = () => saveNote(r.id, $('noteIn').value);
  bindHokanPanel(r);
  bindShipCancel(r);
}

function openCancelOnly() {
  const r = { id: 'chat-' + Date.now().toString(36), type: 'キャンセル', fields: [], order: '' };
  const sh = $('sheet');
  sh.dataset.id = r.id; sh.dataset.kind = 'cx'; sh.dataset.dirty = '';
  sh.innerHTML = `<div class="sheet-h"><div><h2>キャンセル（受注番号で止める）</h2><div class="sub">チャットなどで来たキャンセル依頼用</div></div><button class="close" id="closeSheet" aria-label="閉じる">×</button></div>`
    + shipCancelPanel(r);
  $('closeSheet').onclick = closeSheet;
  bindShipCancel(r);
  $('scBox').open = true;
  showSheet();
  setTimeout(() => $('scQ') && $('scQ').focus(), 100);
}
function closeSheet() { const sh = $('sheet'); sh.classList.remove('open'); sh.dataset.id = ''; sh.dataset.kind = ''; sh.dataset.edit = ''; sh.dataset.dirty = ''; $('bg').style.display = 'none'; }
function showSheet() { $('bg').style.display = 'block'; requestAnimationFrame(() => $('sheet').classList.add('open')); }
function sheetBusy() {
  const sh = $('sheet'), ae = document.activeElement;
  return sh.dataset.dirty === '1' || (ae && sh.contains(ae) && /INPUT|TEXTAREA|SELECT/.test(ae.tagName));
}
function refill() { $('sheet').dataset.dirty = ''; if (document.activeElement) document.activeElement.blur(); render(); }

const itemRow = (it = {}) => `<div class="hk-row">
  <input class="hk-p" placeholder="商品名" value="${esc(it.product || '')}">
  <input class="hk-q num-in" inputmode="numeric" placeholder="数量" value="${it.qty || ''}">
  <button class="mini hk-del" aria-label="この行を消す">×</button>
  <div class="hk-code"><input class="hk-c" placeholder="JAN・型番（入れて🔍で商品名を検索）" value="${esc(it.code || it.jan || it.model || '')}" data-jan="${esc(it.jan || '')}">
    <button class="mini hk-cam" aria-label="カメラでJANを読む">📷</button>
    <button class="mini hk-find" aria-label="ネットで商品を検索">🔍 検索</button></div>
  <div class="hk-hits"></div>
  <label class="hk-exp-w">賞味期限<input class="hk-exp" type="date" value="${esc(it.expiry || '')}" aria-label="賞味期限（任意）"><small>任意</small></label>
  <label class="hk-exp-w">棚番<input class="hk-shelf" placeholder="例：A-1（任意）" value="${esc(it.shelf || '')}" aria-label="棚番（任意）"><small>任意</small></label>
  <input class="hk-oid" placeholder="キャンセル品のOrder ID" value="${esc(it.orderId || '')}"></div>`;
const oidToggle = (on = false) => `<label class="oid-toggle"><input type="checkbox" id="hkCancel" ${on ? 'checked' : ''}> キャンセル品として登録する（Order IDを入れる）</label>`;

function reqOrderId(r) {
  const f = (r.fields || []).find(x => /order\s*id|オーダー\s*id|注文番号|注文id/i.test(x.k || '') && String(x.v || '').trim());
  return String(r.order || (f ? f.v : '') || '').trim();
}

function readRows(extra = {}) {
  const withOid = $('hkCancel') && $('hkCancel').checked;
  return [...document.querySelectorAll('#hkRows .hk-row')].map(x => {
    const ci = x.querySelector('.hk-c'), code = half(ci.value).trim();
    return { ...extra,
      product: x.querySelector('.hk-p').value.trim(), qty: toNum(x.querySelector('.hk-q').value),
      jan: isJan(code) ? code : (ci.dataset.jan || ''), model: isJan(code) ? '' : code,
      expiry: x.querySelector('.hk-exp').value || '', shelf: x.querySelector('.hk-shelf').value.trim(),
      orderId: withOid ? x.querySelector('.hk-oid').value.trim() : '' };
  }).filter(i => i.product || i.qty);
}

async function lookupProduct(code, box, onSelect) {
  if (!code) { toast('JANか型番を入れてください'); return; }
  if (!/^https:\/\/script\.google\.com\/macros\/s\/.+\/exec$/.test(EXPORT_URL)) { toast('EXPORT_URL が設定されていません'); return; }
  try {
    const idToken = await S.user.getIdToken();
    let r;
    let lastError;
    const endpoints = [
      {
        url: EXPORT_URL,
        headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
        body: JSON.stringify({ idToken, action: 'lookup', code })
      },
      {
        url: LOOKUP_URL,
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + idToken },
        body: JSON.stringify({ code })
      }
    ];
    for (const endpoint of endpoints) {
      for (let attempt = 0; attempt < 2; attempt++) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 15000);
        try {
          const res = await fetch(endpoint.url, {
            method: 'POST',
            headers: endpoint.headers,
            body: endpoint.body,
            cache: 'no-store',
            signal: controller.signal
          });
          clearTimeout(timer);
          if (!res.ok) {
            lastError = new Error(`商品検索サーバーが応答しませんでした（HTTP ${res.status}）`);
            if (res.status >= 500 || res.status === 429) continue;
            throw lastError;
          }
          try { r = await res.json(); }
          catch (_) { throw new Error('商品検索サーバーから読み取れない応答が返りました'); }
          if (r && r.ok) break;
          lastError = new Error(r && r.message ? r.message : '商品検索サーバーからエラー応答が返りました');
        } catch (e) {
          clearTimeout(timer);
          lastError = e && e.name === 'AbortError' ? new Error('商品検索がタイムアウトしました') : e;
          if (attempt < 1) await new Promise(resolve => setTimeout(resolve, 500 * (attempt + 1)));
        }
        if (r && r.ok) break;
      }
      if (r && r.ok) break;
    }
    if (!r) throw lastError || new Error('商品検索サーバーに接続できませんでした');
    if (!r.ok) { box.innerHTML = ''; toast(r.message || '検索できませんでした'); return; }
    if (!(r.items || []).length) { box.innerHTML = '<p class="hint">見つかりませんでした。商品名を手で入れてください。</p>'; return; }
    box.innerHTML = r.items.map((h, i) => `<button class="hk-hit" data-i="${i}">${h.image ? `<img src="${esc(h.image)}" alt="" loading="lazy">` : ''}
        <span>${esc(h.clean || h.name)}<small>${esc([h.brand, h.jan && 'JAN ' + h.jan].filter(Boolean).join('・'))}</small></span></button>`).join('')
      + '<div class="credit"><a href="https://developer.yahoo.co.jp/sitemap/" target="_blank" rel="noopener">Web Services by Yahoo! JAPAN</a></div>';
    box.querySelectorAll('.hk-hit').forEach(b => b.onclick = () => {
      const h = r.items[+b.dataset.i];
      onSelect(h);
      box.innerHTML = '';
    });
  } catch (e) {
    const message = e && e.message ? e.message : '商品検索サーバーに接続できませんでした';
    box.innerHTML = '';
    toast(`${message}。少し待ってから、もう一度お試しください。`);
  }
}

async function findProduct(row, btn) {
  const ci = row.querySelector('.hk-c'), code = half(ci.value).trim(), box = row.querySelector('.hk-hits');
  if (!code) { toast('JANか型番を入れてください'); ci.focus(); return; }
  sgHide();
  btn.disabled = true; btn.textContent = '検索中…';
  try {
    await lookupProduct(code, box, h => {
      row.querySelector('.hk-p').value = h.clean || h.name;
      if (h.jan && !isJan(code)) ci.dataset.jan = h.jan;
      $('sheet').dataset.dirty = '1';
      rowsTotal();
      const q = row.querySelector('.hk-q'); if (!q.value) q.focus();
    });
  } finally {
    btn.disabled = false; btn.textContent = '🔍 検索';
  }
}

function fixBar(r) {
  return `<div class="fixbar"><span>管理番号 <b>${esc(sellerKey(r) || 'なし')}</b>${r.userOrig ? `（依頼時は ${esc(r.userOrig)}）` : ''} ${esc(r.name || '')}</span>
    <button class="mini" id="hkFix">管理番号を直す</button></div>`;
}

function hokanPanel(r) {
  if (isLzHokanIn(r) || isLzHokanOut(r)) {
    const isOut = isLzHokanOut(r);
    return `<div class="hk"><h3>ラザダ在庫連携（定者さん専用）</h3>
      <p class="hint">定者さん（IP191）の保管在庫はラザダくんで管理しています。下のボタンからラザダ在庫画面を開いて${isOut ? '手動出庫（検品書出力）' : '入庫登録'}を行ってから完了にしてください。</p>
      <div class="actions"><button class="primary" id="lzOpenSadamono">${isOut ? '📦 ラザダくん（手動出庫）を開く' : '＋ ラザダくん（入庫登録）を開く'}</button></div></div>`;
  }
  const body = hokanPanelBody(r);
  if (!body) return '';
  return body;
}

async function fixSeller(r) {
  const cur = sellerKey(r), orig = r.userOrig || r.user;
  const k = (prompt(`正しい管理番号を入れてください（今：${cur}）\n依頼時の番号に戻すときは「${orig}」を入れてください。`, cur) || '').trim();
  if (!k || k === cur) return;
  if (isHokanOut(r) && outsOf(r.id).length) { toast('すでに出庫済みです。先に「未対応に戻す」を押してから直してください'); return; }
  const guess = sellerInfo(k).name || (lotsOf(k)[0] || {}).sellerName || (k === orig ? (r.nameOrig || '') : '') || '';
  const name = (prompt('セラー名を確認してください', guess || r.name || '') ?? '').trim();
  if (isSadamono({ user: k, name }) && lotsIn(r.id).some(l => l.reqId === r.id)) {
    toast('この依頼はすでに保管在庫に入庫済みです。定者さん（ラザダ在庫）に直す前に、入庫した在庫を削除してください');
    return;
  }
  const back = k === (r.userOrig || '');
  try {
    await writeAction(r, back ? { userFix: '', nameFix: '' } : { userFix: k, nameFix: name });
    const ins = lotsIn(r.id).filter(l => l.reqId === r.id);
    if (ins.length) {
      const b = writeBatch(db);
      ins.forEach(l => b.update(doc(db, 'hokan_lots', l.id), { seller: k, sellerName: name || l.sellerName || '' }));
      await b.commit();
    }
    toast(`管理番号を ${k} に直しました` + (ins.length ? `（在庫${ins.length}件も移しました）` : ''));
    refill();
  } catch (e) { toast('直せませんでした：' + e.message); }
}

function hokanSellerOptions(r) {
  const sellers = new Map();
  allRecs().filter(x => sellerKey(x)).forEach(x => {
    if (!sellers.has(sellerKey(x))) sellers.set(sellerKey(x), x.name || '');
  });
  S.sellers.forEach(d => {
    if (d.seller) sellers.set(d.seller, d.name || sellers.get(d.seller) || '');
  });
  liveLots().forEach(l => {
    if (l.seller) sellers.set(l.seller, l.sellerName || sellers.get(l.seller) || '');
  });
  const cur = sellerKey(r);
  if (cur) sellers.set(cur, r.name || sellers.get(cur) || '');
  return [...sellers].sort((a, b) => a[0].localeCompare(b[0], 'ja')).map(([k, n]) =>
    `<option value="${esc(k)}" ${k === cur ? 'selected' : ''}>${esc(k)}${n ? ' - ' + esc(n) : ''}</option>`).join('');
}

function hokanPanelBody(r) {
  if (!isHokanIn(r) && !isHokanOut(r)) return '';
  const who = esc(sellerKey(r) || '（管理番号なし）');

  if (isHokanIn(r)) {
    const ins = lotsIn(r.id);
    if (ins.length) return `<div class="hk"><h3>保管在庫：登録済み</h3>
      ${ins.map(l => {
        const added = (l.addIns || []).filter(a => a.reqId === r.id).reduce((s, a) => s + (Number(a.qty) || 0), 0);
        return `<div class="pend-row" style="border-top:1px solid var(--line)"><span style="font-size:13px">${esc(l.product)} ${added ? `追加入庫 +${added}点（計${l.qtyIn}点・残り${remain(l)}点）` : `${l.qtyIn}点（残り${remain(l)}点）`} 保管日 ${esc(l.inDate)}${l.expiry ? ` 賞味期限 ${esc(l.expiry)}${expBadge(l.expiry)}` : ''}${l.orderId ? ` Order ID ${esc(l.orderId)}` : ''}</span>
          ${l.orderId ? `<button class="mini" data-printlabel="${esc(l.id)}">🏷️ ラベル印刷</button>` : ''}<button class="mini" data-editlot="${esc(l.id)}">✏️ 編集</button></div>`;
      }).join('')}
      <p class="hint">「編集」から商品名・数量・保管日・賞味期限などを直せます。</p></div>`;

    const items = parseItems(r);
    const withOid = !!reqOrderId(r) || items.some(i => i.orderId);

    return `<div class="hk lotform-req">
      <h3>入庫処理</h3>
      <label class="field"><span>セラーを選択</span><select id="hkSeller">${hokanSellerOptions(r)}</select></label>
      <h3>どの在庫品を入庫しますか？（${who}）</h3>
      ${items.length ? `<p>依頼内容：${items.map(i => esc(i.product) + (i.qty ? ' ×' + i.qty : '')).join('、')}</p>` : ''}
      <div id="hkInNewBox">
        ${pasteBox()}
        ${oidToggle(withOid)}
        <div id="hkRows" class="${withOid ? 'oid' : ''}">${(items.length ? items : [{}]).map(it => itemRow({ ...it, orderId: it.orderId || reqOrderId(r) })).join('')}</div>
        <div class="total" id="hkTotal"></div>
        <button class="mini" id="hkAdd">＋商品を追加</button>
      </div>

      <label class="field"><span>入庫日（保管日）</span><input type="date" id="hkDate" value="${todayYmd()}"></label>
      <div class="actions" style="flex-wrap:wrap">
        <button class="primary" id="hkRegIn">登録して完了</button>
      </div></div>`;
  }

  const outs = outsOf(r.id);
  if (outs.length) return `<div class="hk"><h3>保管在庫：出庫済み</h3>
    ${outs.map(o => `<p>${esc(o.lot.product)} −${o.qty}点 出庫日 ${esc(o.date)}${lotShelf(o.lot) ? ' 棚番 ' + esc(lotShelf(o.lot)) : ''}</p>`).join('')}
    <div class="actions" style="margin-top:8px"><button class="mini" id="hkPack">📦 梱包チェック用QRを印刷</button></div>
    <p class="hint">取り消すときは「未対応に戻す」を押してください。QRを梱包くんで読むと、JANのある商品はバーコードで照合できます。</p></div>`;

  const want = parseItems(r);
  const lots = lotsOf(sellerKey(r)).filter(l => remain(l) > 0);
  const plan = new Map((planOut(r, want) || []).map(p => [p.id, p.qty]));
  // 依頼の商品名（またはOrder ID・JAN）に近い在庫を「候補」として上に出す。数量は自動では入れない
  const oid = reqOrderId(r), scoreOf = g => Math.max(0,
    g.lots.some(l => l.orderId && (norm(l.orderId) === norm(oid) || want.some(w => norm(w.orderId) === norm(l.orderId)))) ? 1 : 0,
    ...want.map(w => (g.jan && half(w.product).includes(g.jan)) ? 1 : Math.max(...g.lots.map(l => sgSim(w.product, l.product)))));
  const groups = groupOutLots(lots).map(g => ({ ...g, score: scoreOf(g), planned: g.lotIds.reduce((sum, id) => sum + (plan.get(id) || 0), 0) }))
    .sort((a, b) => (b.planned > 0) - (a.planned > 0) || (b.score >= 0.5 ? b.score : 0) - (a.score >= 0.5 ? a.score : 0));
  return `<div class="hk lotform-req">
    <h3>出庫処理</h3>
    <label class="field"><span>セラーを選択</span><select id="hkSeller">${hokanSellerOptions(r)}</select></label>
    <h3>どの在庫品を出荷しますか？（${who}）</h3>
    ${want.length ? `<p>依頼内容：${want.map(i => esc(i.product) + (i.qty ? ' ×' + i.qty : '')).join('、')}</p>` : ''}
    ${groups.length > 5 ? '<input id="hkOutQ" type="search" autocomplete="off" placeholder="商品名・JAN・棚番・Order IDで絞り込む" style="margin:4px 0 8px">' : ''}
    ${groups.length ? groups.map(g => {
      const planned = g.planned;
      const dates = [...new Set(g.lots.map(l => l.inDate).filter(Boolean))].join('・');
      const expiry = g.lots.map(l => expBadge(l.expiry)).filter(Boolean).join('');
      return `<div class="hk-row out" data-find="${esc(sgKey([g.jan, g.shelf, ...g.lots.flatMap(l => [l.product, l.model, l.orderId])].join(' ')))}">
        <div class="lbl">${g.score >= 0.5 || planned > 0 ? '<span class="sg-tag">候補</span>' : ''}${esc(g.product)}<small>${g.jan ? 'JAN ' + esc(g.jan) + '・' : '<b>JANなし（目視）</b>・'}${g.shelf ? '棚番 ' + esc(g.shelf) + '・' : ''}保管日 ${esc(dates)}${expiry ? '・' + expiry : ''}・残り${g.remain}点</small></div>
        <input class="hk-o num-in" data-lots="${esc(g.lotIds.join(','))}" inputmode="numeric" value="${planned}" aria-label="${esc(g.product)}の出庫数"></div>`;
    }).join('')
      : '<p>このセラーの保管在庫がありません。管理番号が間違っていないか確認してください（上の「管理番号を直す」で直せます）。</p>'}
    ${lots.length ? `<label class="field"><span>出庫日（即時出庫時）</span><input type="date" id="hkDate" value="${todayYmd()}"></label>
    <div class="actions" style="flex-wrap:wrap">
      <button class="primary" id="hkOut">出庫して完了</button>
    </div>` : ''}
  </div>`;
}

function bindHokanPanel(r) {
  const sh = $('sheet');
  if ($('hkSeller')) $('hkSeller').onchange = async () => {
    const k = $('hkSeller').value.trim();
    if (!k) return;
    const d = sellerInfo(k);
    const name = d.name || (lotsOf(k)[0] || {}).sellerName || k;
    const back = k === (r.userOrig || r.user);
    try {
      await writeAction(r, back ? { userFix: '', nameFix: '' } : { userFix: k, nameFix: name });
      const selected = back
        ? { ...r, user: r.userOrig || r.user, name: r.nameOrig || r.name, userFix: '', nameFix: '' }
        : { ...r, user: k, name, userFix: k, nameFix: name };
      sh.dataset.dirty = '';
      fillSheet(selected, true);
      toast(`セラーを ${k} に変更しました。対象商品を選択してください`);
    } catch (e) {
      toast('セラーを変更できませんでした：' + e.message);
    }
  };
  if ($('lzOpenSadamono')) $('lzOpenSadamono').onclick = () => {
    closeSheet();
    openLazadaForSadamono(r, isLzHokanOut(r) ? 'out' : 'in').catch(e => toast('ラザダくんを開けませんでした：' + e.message));
  };
  if ($('hkFix')) $('hkFix').onclick = () => fixSeller(r);
  if ($('hkPack')) $('hkPack').onclick = () => printHkPack(r);
  sh.querySelectorAll('[data-printlabel]').forEach(b => b.onclick = () => {
    const lot = S.lots.get(b.dataset.printlabel);
    if (!lot) return;
    printOrderIdLabels([{ product: lot.product, qtyIn: lot.qtyIn, orderId: lot.orderId }], lot.seller);
  });

  const doHokanIn = async () => {
    const date = $('hkDate').value;
    if (!date) { toast('入庫日を入れてください'); return; }

    const items = readRows();
    if (!items.length || items.some(i => !i.product || !i.qty)) { toast('商品名と数量（1以上）を入れてください'); return; }
    try {
      await addLots(r, items, date);
      if (!r.done) await writeAction(r, { done: true, doneDate: todayJST() });
      toast(`在庫に${sumQty(items)}点新規登録しました`);
      printOrderIdLabels(items, sellerKey(r));
      refill();
      promptSheetIfNone(r);
    } catch (e) { toast('保存できませんでした：' + e.message); }
  };
  if ($('hkRegIn')) $('hkRegIn').onclick = doHokanIn;

  bindRows(() => { sh.dataset.dirty = '1'; });
  if ($('hkOutQ')) {
    $('hkOutQ').oninput = () => {
      const words = sgText($('hkOutQ').value).split(/\s+/).filter(Boolean);
      // 数量を入れた商品は、絞り込んでも隠さない（気づかずに出庫しないように）
      sh.querySelectorAll('.hk-row.out[data-find]').forEach(x => { x.hidden = !words.every(w => x.dataset.find.includes(w)) && !toNum(x.querySelector('.hk-o').value); });
    };
  }
  if ($('hkOut')) $('hkOut').onclick = async () => {
    const short = [];
    const plan = [...document.querySelectorAll('.hk-o')].reduce((out, x) => {
      const qty = toNum(x.value);
      if (qty > 0) {
        const lines = expandOutQuantity((x.dataset.lots || '').split(',').filter(Boolean), qty);
        const got = sumQty(lines);
        if (got < qty) short.push(`${(x.getAttribute('aria-label') || '').replace(/の出庫数$/, '')}（${qty}点 → 在庫${got}点）`);
        out.push(...lines);
      }
      return out;
    }, []);
    if (short.length) { toast('在庫が足りない商品があります。数量を直してください：' + short.join('、')); return; }
    if (!plan.length) { toast('出庫する数量を入れてください'); return; }
    const date = $('hkDate').value; if (!date) { toast('出庫日を入れてください'); return; }
    try {
      await applyOut(plan, { date, reqId: r.id });
      if (!r.done) await writeAction(r, { done: true, doneDate: todayJST() });
      toast(`在庫を${sumQty(plan)}点出庫しました`);
      printHkPack(r, plan);
      refill();
    } catch (e) { toast('出庫できませんでした：' + e.message); }
  };
}

const PACK_URL = new URL('pack.html', location.href).href.split('#')[0];
function printPackSheets(sheets, heading){
  if (!window.PackQr){ alert('pack-qr.js を読み込めませんでした（同じフォルダに置いてください）'); return; }
  return PackQr.printSheets(sheets, heading, PACK_URL);
}

// seller：セラーの管理番号（下3桁の上に印刷する）
function printOrderIdLabels(items, seller){
  const sellerNo = String(seller || '').trim();
  const labels = [];
  (items || []).forEach(it => {
    const orderId = String(it.orderId || '').trim();
    if (!orderId) return;
    const suffix = orderId.slice(-3);
    const qty = Math.max(0, Math.floor(Number(it.qtyIn != null ? it.qtyIn : it.qty) || 0));
    for (let i = 0; i < qty; i++) labels.push({ suffix, full: orderId, product: it.product || '' });
  });
  if (!labels.length) return false;

  const fr = document.createElement('iframe');
  fr.style.cssText = 'position:fixed;width:0;height:0;border:0;left:-9999px';
  document.body.appendChild(fr);
  const doc = fr.contentDocument || fr.contentWindow.document;
  doc.open();
  doc.write(`<!doctype html><html><head><meta charset="utf-8"><style>
    @page { size: 52mm 29mm; margin: 0; }
    html, body { margin: 0; padding: 0; background: #fff; }
    .label { width: 52mm; height: 29mm; box-sizing: border-box; padding: 1.5mm 3mm; display: flex; flex-direction: column; justify-content: center; align-items: center; text-align: center; page-break-after: always; break-after: page; overflow: hidden; }
    .label:last-child { page-break-after: auto; break-after: auto; }
    .small { font-size: 7pt; line-height: 1.1; height: 4mm; overflow: hidden; width: 100%; }
    .seller { font-family: "BIZ UDPGothic", sans-serif; font-size: 14pt; font-weight: 700; line-height: 1.1; width: 100%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .seller.long { font-size: 9pt; }
    .suffix { font-family: "BIZ UDPGothic", sans-serif; font-size: 28pt; font-weight: 700; line-height: 1; letter-spacing: 0.04em; }
    .full { font-size: 6pt; line-height: 1.1; height: 3.5mm; margin-top: 0.5mm; color: #555; overflow: hidden; width: 100%; }
  </style></head><body>${labels.map(l => `<div class="label"><div class="small">${esc(l.product)}</div>${sellerNo ? `<div class="seller${sellerNo.length > 10 ? ' long' : ''}">${esc(sellerNo)}</div>` : ''}<div class="suffix">${esc(l.suffix)}</div><div class="full">${esc(l.full)}</div></div>`).join('')}</body></html>`);
  doc.close();
  setTimeout(() => {
    fr.contentWindow.focus();
    fr.contentWindow.print();
    setTimeout(() => fr.remove(), 1200);
  }, 300);
  return true;
}

function printHkPack(r, plan){
  const m = new Map();
  const printRows = plan
    ? plan.map(p => ({ lot: S.lots.get(p.id), qty: p.qty })).filter(row => row.lot)
    : outsOf(r.id).map(o => ({ lot: o.lot, qty: o.qty }));
  printRows.forEach(({ lot: l, qty }) => {
    const jan = half(l.jan || '').replace(/\s/g, '');
    const key = isJan(jan) ? 'j:' + jan : 'l:' + l.id;
    if (!m.has(key)) m.set(key, { code: isJan(jan) ? jan : '', name: l.product + (l.model ? ' ' + l.model : ''), qty: 0, unknown: !isJan(jan), shelves: new Set() });
    const item = m.get(key), shelf = lotShelf(l);
    item.qty += qty;
    if (shelf && shelf !== '-') item.shelves.add(shelf);
  });
  const items = [...m.values()].filter(x => x.qty > 0).map(({ shelves, ...item }) => ({ ...item, shelf: [...shelves].join('・') }));
  if (!items.length) { toast('出庫した商品がありません'); return; }
  const oid = reqOrderId(r) || [sellerKey(r), r.doneDate || todayJST()].filter(Boolean).join(' ');
  printPackSheets([{ orderId: oid, src: 'hk', sub: [r.type, sellerKey(r), r.name].filter(Boolean).join(' '), items }], '保管在庫');
}

const shipNormK = s => ShipKeys.norm(s);
function shipCancelPanel(r) {
  const isCx = /キャンセル|取消|取り消/.test(r.type || '') || r.canceled;
  const oid = reqOrderId(r);
  return `<details class="bd" id="scBox" style="margin-top:14px" ${isCx ? 'open' : ''}><summary><b>🚚 送り状データを取り消す</b>（キャンセルのとき）</summary>
    <p class="hint">受注番号で「キャンセル済み」にすると、その受注番号は出荷通知CSV（まとまるくん・チェックリスト・USくん）に入らず、梱包くんでも止まります。あとから送り状を作って取り込んでも同じです。発行済みデータが取り込まれる前でもキャンセル済みにできます。B2クラウド・e飛伝の送り状の削除は、それぞれの画面で行ってください。</p>
    <div class="note-row" style="margin-top:6px"><input id="scQ" value="${esc(oid)}" placeholder="受注番号（複数は改行・スペース区切り）"><button class="btn" id="scFind">探す</button></div>
    <div id="scList" style="margin-top:8px"></div></details>`;
}
function bindShipCancel(r) {
  if (!$('scFind')) return;
  const run = () => findShipsForCancel(r);
  $('scFind').onclick = run;
  $('scQ').onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); run(); } };
  $('scQ').oninput = () => { $('sheet').dataset.dirty = '1'; };
  if ($('scQ').value.trim() && $('scBox').open) run();
}
async function findShipsForCancel(r) {
  const box = $('scList');
  if (!window.ShipKeys) { box.innerHTML = '<p class="err">ship-keys.js を読み込めませんでした（同じフォルダに置いてください）</p>'; return; }
  const words = [...new Set($('scQ').value.split(/[\s,、，]+/).map(shipNormK).filter(k => k.length >= 4))];
  if (!words.length) { box.innerHTML = '<p class="hint">受注番号を入れてください（4文字以上）</p>'; return; }
  box.innerHTML = '<p class="hint">探しています…</p>';
  try {
    const raw = [...new Set($('scQ').value.split(/[\s,、，]+/).map(v => v.trim()).filter(v => shipNormK(v).length >= 4))].slice(0, 10);
    const ocx = new Map();
    for (const w of raw) { const k = shipNormK(w); const d = await getDoc(doc(db, 'shipCancels', k)); ocx.set(k, { word: w, key: k, ...(d.exists() ? d.data() : {}) }); }
    const setOrderCx = async (keys, on) => {
      const b = writeBatch(db), now = new Date();
      keys.forEach(k => { const o = ocx.get(k); b.set(doc(db, 'shipCancels', k), on
        ? { key: k, orderNo: o.word, canceled: true, at: now.toISOString(), atSec: Math.floor(now / 1000), by: S.user.email, reqId: r.id }
        : { canceled: false, uncanceledAt: now.toISOString(), uncanceledBy: S.user.email, atSec: Math.floor(now / 1000) }, { merge: true }); });
      const map = {}; keys.forEach(k => { map[k] = on ? { orderNo: ocx.get(k).word, at: now.toISOString(), atSec: Math.floor(now / 1000), by: S.user.email } : deleteField(); });
      b.set(doc(db, 'settings', 'ship_cancels'), { keys: map, updatedAt: now.toISOString() }, { merge: true });
      await b.commit();
    };
    const lowK = k => String(k).toLowerCase().replace(/_/g, '');
    const sent = new Map();
    for (let i = 0; i < 7; i++) {
      const d = new Date(Date.now() - i * 86400000), id = d.toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' });
      try { const nd = await getDoc(doc(db, 'robotinNotified', id)); if (nd.exists()) (nd.data().keys || []).forEach(k => { if (!sent.has(k)) sent.set(k, id); }); } catch (e) { break; }
    }
    ocx.forEach(o => { o.sentOn = sent.get(lowK(o.key)) || ''; });
    const sentWarn = [...ocx.values()].filter(o => o.sentOn);
    const orderHtml = (sentWarn.length ? `<div class="err" style="margin-bottom:8px;padding:8px;border:1px solid var(--err,#c0392b);border-radius:8px">⚠ ${sentWarn.map(o => esc(o.word) + '（' + esc(o.sentOn.slice(5).replace('-', '/')) + 'に出荷通知CSVに出し済み）').join('、')}<br>Robot-inでは、もうステータス120（ロジ）／212（メディ）に移っています。<b>発送済みに移す前に、Robot-inでこの注文のチェックを外すか、キャンセルのステータスに移してください。</b>すでに発送済みに移していたら、ショップ側でキャンセルの手続きが必要です。</div>` : '')
      + '<div style="margin-bottom:8px">' + [...ocx.values()].map(o => `<div class="pend-row" style="border-top:1px solid var(--line)">
        <span style="font-size:13px"><b>受注番号 ${esc(o.word)}</b> ${o.canceled ? `<span class="cxl">キャンセル済み</span> <small style="color:var(--sub)">${esc(String(o.at || '').slice(0, 16).replace('T', ' '))} ${esc(o.by || '')}</small>` : '<small style="color:var(--sub)">キャンセル済みにしていません</small>'}</span>
        ${o.canceled ? `<button class="mini" data-ocundo="${esc(o.key)}">戻す</button>` : `<button class="mini danger" data-occx="${esc(o.key)}">キャンセル済みにする</button>`}</div>`).join('') + '</div>';
    const bindOrder = () => {
      box.querySelectorAll('[data-occx]').forEach(b => b.onclick = async () => {
        const o = ocx.get(b.dataset.occx);
        if (!confirm(`受注番号 ${o.word} をキャンセル済みにしますか？\n見つかった送り状があれば、それも取り消します。`)) return;
        try {
          await setOrderCx([o.key], true);
          const ids = [...found.values()].filter(x => !x.canceled && (x.keys || []).includes(o.key)).map(x => x.id);
          if (ids.length) await setCx(ids, true);
          toast('キャンセル済みにしました' + (ids.length ? `（送り状 ${ids.length}件も取り消し）` : '')); findShipsForCancel(r);
        } catch (e) { toast('できませんでした：' + e.message); }
      });
      box.querySelectorAll('[data-ocundo]').forEach(b => b.onclick = async () => {
        if (!confirm('キャンセル済みを戻しますか？（取り消した送り状は、必要なら下で個別に戻してください）')) return;
        try { await setOrderCx([b.dataset.ocundo], false); toast('戻しました'); findShipsForCancel(r); } catch (e) { toast('戻せませんでした：' + e.message); }
      });
    };
    const found = new Map();
    for (const w of words.slice(0, 10)) {
      const keys = [w]; if (/^\d{5,6}$/.test(w)) keys.push(String(Number(w)));
      for (const k of [...new Set(keys)]) {
        const snap = await getDocs(query(collection(db, 'shipments'), where('keys', 'array-contains', k)));
        snap.forEach(d => found.set(d.id, { id: d.id, ...d.data() }));
      }
    }
    const list = [...found.values()].sort((a, b) => String(b.date).localeCompare(String(a.date)));
    const setCx = async (ids, on) => {
      const b = writeBatch(db);
      ids.forEach(id => b.set(doc(db, 'shipments', id), on
        ? { canceled: true, canceledAt: new Date().toISOString(), canceledBy: S.user.email, canceledReqId: r.id, canceledWord: $('scQ').value.trim().slice(0, 200) }
        : { canceled: false, uncanceledAt: new Date().toISOString(), uncanceledBy: S.user.email }, { merge: true }));
      await b.commit();
    };
    if (!list.length) { box.innerHTML = orderHtml + '<p class="hint">送り状データはまだ見つかりません（発行済みデータが取り込まれていないか、番号が違うかもしれません）。受注番号をキャンセル済みにしておけば、あとで取り込まれても出荷通知に入りません。</p>'; bindOrder(); return; }
    const live = list.filter(x => !x.canceled);
    box.innerHTML = orderHtml + '<p class="hint" style="margin:4px 0">送り状データ</p>' + list.map(x => `<div class="pend-row" style="border-top:1px solid var(--line)">
        <span style="font-size:13px;${x.canceled ? 'opacity:.6;text-decoration:line-through' : ''}"><b>${esc(x.carrierName || '')} ${esc(x.tracking)}</b> ${esc(x.date || '')} ${esc(x.name || '')}<br>
          <small style="color:var(--sub)">${esc(x.orderNo || '')}${x.items ? ' ' + esc(String(x.items).slice(0, 80)) : ''}</small></span>
        ${x.canceled ? `<span><span class="cxl">取消済み</span> <button class="mini" data-scundo="${esc(x.id)}">戻す</button></span>`
                     : `<button class="mini danger" data-sccx="${esc(x.id)}">取り消す</button>`}</div>`).join('')
      + (live.length > 1 ? `<div class="actions" style="margin-top:6px"><button class="mini danger" id="scAll">見つかった${live.length}件をまとめて取り消す</button></div>` : '');
    bindOrder();
    box.querySelectorAll('[data-sccx]').forEach(b => b.onclick = async () => {
      const x = found.get(b.dataset.sccx);
      if (!confirm(`${x.carrierName} ${x.tracking}（${x.name || ''}）の送り状データを取り消しますか？`)) return;
      try { await setCx([x.id], true); toast('送り状データを取り消しました'); findShipsForCancel(r); } catch (e) { toast('取り消せませんでした：' + e.message); }
    });
    box.querySelectorAll('[data-scundo]').forEach(b => b.onclick = async () => {
      try { await setCx([b.dataset.scundo], false); toast('取り消しを戻しました'); findShipsForCancel(r); } catch (e) { toast('戻せませんでした：' + e.message); }
    });
    if ($('scAll')) $('scAll').onclick = async () => {
      if (!confirm(`${live.length}件の送り状データを取り消しますか？`)) return;
      try { await setCx(live.map(x => x.id), true); toast(`${live.length}件の送り状データを取り消しました`); findShipsForCancel(r); } catch (e) { toast('取り消せませんでした：' + e.message); }
    };
  } catch (e) {
    box.innerHTML = `<p class="err">探せませんでした：${esc(e.code === 'permission-denied' ? 'Firestoreのルールで shipments・shipCancels の読み書きを許可してください' : e.message)}</p>`;
  }
}

const IMG = { map: {}, loaded: false, queue: [], busy: false, asked: new Set() };
const IMG_MAX_PER_OPEN = 100;
const IMG_RETRY_DAYS = 30;
function imgTag(code) {
  const c = half(code || '').replace(/\s/g, '');
  if (!isJan(c)) return '';
  const hit = IMG.map[c];
  if (hit && hit.u) return `<img class="pimg" src="${esc(hit.u)}" alt="" loading="lazy" referrerpolicy="no-referrer">`;
  if (IMG.loaded && (!hit || (!hit.u && Date.now() - (hit.t || 0) > IMG_RETRY_DAYS * DAY))) imgAsk(c);
  return '';
}
function imgAsk(c) {
  if (IMG.asked.has(c) || IMG.asked.size >= IMG_MAX_PER_OPEN) return;
  IMG.asked.add(c); IMG.queue.push(c);
  if (!IMG.busy) setTimeout(imgPump, 300);
}
async function imgPump() {
  if (IMG.busy || !IMG.queue.length || !S.user) return;
  if (!/^https:\/\/script\.google\.com\/macros\/s\/.+\/exec$/.test(EXPORT_URL)) return;
  IMG.busy = true;
  const found = {};
  try {
    const idToken = await S.user.getIdToken();
    for (const code of IMG.queue.splice(0, 10)) {
      try {
        const res = await fetch(EXPORT_URL, { method: 'POST', body: JSON.stringify({ idToken, action: 'lookup', code }) });
        const r = await res.json();
        if (!r.ok) continue;
        const items = r.items || [];
        const h = items.find(x => x.image && half(x.jan || '') === code) || items.find(x => x.image);
        found[code] = { u: h ? h.image : '', t: Date.now() };
      } catch (e) {}
    }
    if (Object.keys(found).length) {
      Object.assign(IMG.map, found);
      await setDoc(doc(db, 'settings', 'jan_images'), { codes: found }, { merge: true }).catch(e => console.warn('商品画像を保存できませんでした', e));
      render();
    }
  } finally {
    IMG.busy = false;
    if (IMG.queue.length) setTimeout(imgPump, 1500);
  }
}

const CAM = { stream: null, controls: null, raf: 0, done: null };
const janOk = t => /^\d{8}$|^\d{13}$/.test(t);
async function openCamera(onCode) {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { toast('このブラウザではカメラを使えません'); return; }
  const video = $('camVideo');
  $('camMsg').textContent = 'カメラを起動しています…';
  $('cam').hidden = false;
  let finished = false;
  const finish = code => {
    if (finished) return; finished = true;
    closeCamera();
    if (navigator.vibrate) navigator.vibrate(80);
    toast('JAN ' + code + ' を読みました');
    onCode(code);
  };
  CAM.done = () => { finished = true; };
  try {
    if ('BarcodeDetector' in window && (await BarcodeDetector.getSupportedFormats()).includes('ean_13')) {
      CAM.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
      video.srcObject = CAM.stream;
      await video.play();
      const det = new BarcodeDetector({ formats: ['ean_13', 'ean_8'] });
      $('camMsg').textContent = 'バーコードを緑の枠に合わせてください';
      const loop = async () => {
        if (finished) return;
        try {
          const hits = await det.detect(video);
          const h = hits.find(x => janOk(String(x.rawValue || '')));
          if (h) { finish(String(h.rawValue)); return; }
        } catch (e) {}
        CAM.raf = requestAnimationFrame(loop);
      };
      loop();
    } else {
      const { BrowserMultiFormatReader } = await import('https://esm.sh/@zxing/browser@0.1.5');
      if (finished) return;
      const reader = new BrowserMultiFormatReader();
      $('camMsg').textContent = 'バーコードを緑の枠に合わせてください';
      CAM.controls = await reader.decodeFromConstraints({ video: { facingMode: { ideal: 'environment' } }, audio: false }, video, res => {
        if (res && janOk(res.getText())) finish(res.getText());
      });
      if (finished) closeCamera();
    }
  } catch (e) {
    console.warn(e);
    closeCamera();
    toast(e && e.name === 'NotAllowedError' ? 'カメラの使用が許可されていません。ブラウザの設定でカメラを許可してください' : 'カメラを起動できませんでした：' + (e.message || e));
  }
}
function closeCamera() {
  if (CAM.done) CAM.done();
  cancelAnimationFrame(CAM.raf);
  try { if (CAM.controls) CAM.controls.stop(); } catch (e) {}
  if (CAM.stream) CAM.stream.getTracks().forEach(t => t.stop());
  const v = $('camVideo'); v.pause(); v.srcObject = null;
  CAM.stream = null; CAM.controls = null; CAM.done = null;
  $('cam').hidden = true;
}
$('camClose').onclick = closeCamera;

function renderStock() {
  const al = [];
  if (S.lotsErr) al.push(`<div class="alert">${esc(S.lotsErr)}</div>`);
  const mis = janNameMismatches();
  if (mis.length) al.push(`<div class="alert"><b>同じJANなのに商品名が違う在庫が${mis.length}組あります。</b>セラー様のシートで別の商品に見えるので、開いてキラッと光る「この商品名にそろえる」を押してください。
    ${mis.slice(0, 30).map(ls => `<div class="pend-row"><button class="open" data-lot="${esc(ls[0].id)}">${esc(ls[0].sellerName || ls[0].seller)} JAN ${esc(janOf(ls[0]))} <small>${ls.map(l => esc(l.product)).join(' ／ ')}</small></button></div>`).join('')}</div>`);
  $('stockAlerts').innerHTML = al.join('');

  const q = S.sq.trim().toLowerCase(), today = todayYmd();
  const groups = new Map();
  liveLots().forEach(l => {
    const rem = remain(l);
    if (S.sfilter === 'have' && rem <= 0) return;
    if (q && ![l.seller, l.sellerName, l.product, l.orderId, l.jan, l.model, l.expiry, lotShelf(l)].join(' ').toLowerCase().includes(q)) return;
    if (!groups.has(l.seller)) groups.set(l.seller, []);
    groups.get(l.seller).push(l);
  });
  S.sellers.forEach(d => {
    if (!d.seller || groups.has(d.seller)) return;
    if (q && ![d.seller, d.name].join(' ').toLowerCase().includes(q)) return;
    groups.set(d.seller, []);
  });
  if (!groups.size) {
    $('stockList').innerHTML = `<div class="empty">${q ? '条件に合う在庫はありません。' : '保管在庫はまだありません。保管依頼を完了にするか、「＋手動で入庫」から登録してください。'}</div>`;
    return;
  }
  $('stockList').innerHTML = [...groups].sort((a, b) => a[0].localeCompare(b[0], 'ja')).map(([seller, lots]) => {
    lots.sort((a, b) => a.inDate.localeCompare(b.inDate));
    const total = lots.reduce((s, l) => s + remain(l), 0);
    const itemMode = feeMode(seller) === 'item';
    const fee = itemMode ? lots.reduce((s, l) => s + billableRemainAt(l, today), 0) : 0;
    const title = (lots[0] && lots[0].sellerName) || sellerInfo(seller).name || seller;
    const isOpen = !!q || S.openSellers.has(seller);
    const arrow = `<span class="s-arrow" style="display:inline-block;width:1em;font-size:11px;color:var(--sub)">${isOpen ? '▼' : '▶'}</span>`;
    if (!lots.length) return `<details class="seller" data-seller="${esc(seller)}" ${isOpen ? 'open' : ''}>
      <summary class="seller-h" style="list-style:none;cursor:pointer"><span>${arrow}<b>${esc(title)}</b> <span class="sum">${esc(seller)}</span></span>
        <span class="sum">${lotsOf(seller).some(l => remain(l) > 0) ? '在庫あり' : lotsOf(seller).length ? '残りの在庫はありません' : '在庫はまだありません'}</span></summary>
      ${shareLine(seller)}</details>`;
    return `<details class="seller" data-seller="${esc(seller)}" ${isOpen ? 'open' : ''}>
      <summary class="seller-h" style="list-style:none;cursor:pointer"><span>${arrow}<b>${esc(title)}</b> <span class="sum">${esc(seller)}</span></span>
        <span class="sum">残り ${total}点${fee ? `／保管料対象 ${fee}点` : ''}</span></summary>
      ${shareLine(seller)}
      <div class="lot-grid">
      ${lots.map(l => { const rem = remain(l), billable = billableRemainAt(l, today), nextFee = nextFeeStart(l, today);
        return `<button class="lot ${rem > 0 ? '' : 'zero'}" data-lot="${esc(l.id)}"><span class="pimg-wrap">${imgTag(l.jan)}<span class="p">${esc(l.product)}</span>
          <span class="d">${l.jan || l.model ? `${esc([l.jan && 'JAN ' + l.jan, l.model && '型番 ' + l.model].filter(Boolean).join('・'))} ` : ''}${l.orderId ? `<span class="badge cancel" style="margin:0 4px 0 0">キャンセル品 ${esc(l.orderId)}</span>` : ''}${lotShelf(l) ? `棚番 ${esc(lotShelf(l))} ` : ''}保管日 ${esc(l.inDate)}（${daysSince(l.inDate)}日）${l.expiry ? ` 賞味期限 ${esc(l.expiry)}` : ''}${rem > 0 ? expBadge(l.expiry) : ''}${rem > 0 && itemMode ? (billable ? `<span class="badge fee">保管料対象 ${billable}点</span>${nextFee ? `<span class="badge free">${esc(nextFee.slice(5).replace('-', '/'))}まで${rem - billable}点無料</span>` : ''}` : nextFee ? `<span class="badge free">${esc(nextFee.slice(5).replace('-', '/'))}まで無料</span>` : '') : ''}</span></span>
          <span class="q">${rem}<small>／${l.qtyIn}点</small></span></button>`; }).join('')}
      </div></details>`;
  }).join('');
}

function openLotSheet(id, edit) {
  const sh = $('sheet');
  sh.dataset.id = id; sh.dataset.kind = 'lot'; sh.dataset.dirty = ''; sh.dataset.edit = edit ? '1' : '';
  fillLotSheet(id, true);
  showSheet();
}
function fillLotSheet(id, force) {
  if (!force && sheetBusy()) return;
  const l = S.lots.get(id); if (!l) return;
  const rem = remain(l), req = l.reqId ? find(l.reqId) : null;
  const sameNames = sameJanLots(l.seller, janOf(l)).filter(x => x.id !== id && x.product.trim() !== l.product.trim());
  const sh = $('sheet');
  sh.dataset.f = 'shopee';
  sh.innerHTML = `
    <div class="sheet-h"><div class="pimg-wrap">${imgTag(l.jan)}<h2>${esc(l.product)}</h2><div class="sub">${esc(l.sellerName || '')} ${esc(l.seller)} 残り${rem}点／${l.qtyIn}点</div></div>
      <div style="display:flex;gap:4px;align-items:center"><button class="mini" id="lotEdit">✏️ 編集</button><button class="close" id="closeSheet" aria-label="閉じる">×</button></div></div>
    <dl>
      <dt>保管日</dt><dd>${esc(l.inDate)}（${daysSince(l.inDate)}日経過）</dd>
      <dt>棚番</dt><dd>${esc(lotShelf(l) || '-')}</dd>
      <dt>保管料</dt><dd>${feeMode(l.seller) === 'item' ? `${esc(feeStart(l))} から 1点あたり月${HOKAN_RATE}円（税抜）` : esc(feeLabel(l.seller)) + '（税抜）'}</dd>
      ${l.expiry ? `<dt>賞味期限</dt><dd>${esc(l.expiry)} ${expBadge(l.expiry) || '（期限内）'}</dd>` : ''}
      ${l.jan ? `<dt>JAN</dt><dd class="copy" data-copy="${esc(l.jan)}">${esc(l.jan)}</dd>` : ''}
      ${sameNames.length ? `<dt>同じJAN</dt><dd>名前が違う在庫が${sameNames.length}件あります（${sameNames.map(x => `“${esc(x.product)}”`).join('')}）<br><button class="mini" id="lotAlign">この商品名にそろえる</button></dd>` : ''}
      ${l.model ? `<dt>型番</dt><dd class="copy" data-copy="${esc(l.model)}">${esc(l.model)}</dd>` : ''}
      ${l.orderId ? `<dt>Order ID</dt><dd class="copy" data-copy="${esc(l.orderId)}">${esc(l.orderId)}（キャンセル品）</dd>` : ''}
      ${l.memo ? `<dt>メモ</dt><dd>${esc(l.memo)}</dd>` : ''}
      <dt>元の依頼</dt><dd>${req ? `<button class="mini" id="lotReq">${esc(req.type)}を開く</button>` : (l.reqId ? '（表示期間外）' : '手動で入庫')}</dd>
    </dl>
    ${l.orderId ? `<div class="actions" style="justify-content:flex-start;margin:10px 0"><button class="mini" id="lotPrintLabel">🏷️ 52×29mmラベルを印刷（下3桁 ${esc(l.orderId.slice(-3))}）</button></div>` : ''}
    <div class="hk lotform">
      <h3>手動で出庫</h3>
      <div class="hk-row out"><label class="lbl" for="loQty">出庫する数（残り${rem}点）</label><input id="loQty" class="num-in" inputmode="numeric" value="${rem > 0 ? 1 : 0}"></div>
      <label class="field"><span>出庫日</span><input type="date" id="loDate" value="${todayYmd()}"></label>
      <label class="field"><span>メモ（任意・注文番号など）</span><input id="loMemo"></label>
      <label class="oid-toggle"><input type="checkbox" id="loPrint" checked> 出庫時に検品書を印刷する</label>
      <div class="actions"><button class="primary" id="loOut" ${rem > 0 ? '' : 'disabled'}>出庫する</button></div>
    </div>
    <h3 style="font-size:15px;margin:16px 0 0">出庫の履歴</h3>
    ${(l.outs || []).length ? `<ul class="hist">${[...l.outs].sort((a, b) => b.date.localeCompare(a.date)).map(o => `<li><span>${esc(o.date)} −${o.qty}点 ${esc(o.reqId ? '依頼から' : '手動')}${o.memo ? ' ' + esc(o.memo) : ''}</span>
      <button class="mini danger" data-cancel="${esc(o.id)}">取り消す</button></li>`).join('')}</ul>` : '<p class="hint">まだ出庫はありません。</p>'}
    <details class="bd lotform" id="leBox" style="margin-top:16px" ${sh.dataset.edit === '1' ? 'open' : ''}><summary><b>✏️ 入庫した商品の情報を編集する</b>（商品名・数量・保管日・賞味期限など）・削除</summary>
      <label class="field"><span>管理番号（間違っていたら直す）</span><input id="leS" value="${esc(l.seller)}"></label>
      <label class="field"><span>セラー名</span><input id="leSN" value="${esc(l.sellerName || '')}"></label>
      <label class="field"><span>商品名</span><input id="leP" value="${esc(l.product)}"></label>
      <label class="field"><span>入庫数</span><input id="leQ" class="num-in" inputmode="numeric" value="${l.qtyIn}"></label>
      <label class="field"><span>保管日</span><input type="date" id="leD" value="${esc(l.inDate)}"></label>
      <label class="field"><span>棚番（任意）</span><input id="leSh" value="${esc(lotShelf(l))}"></label>
      <label class="field"><span>賞味期限（任意）</span><input type="date" id="leE" value="${esc(l.expiry || '')}"></label>
      <label class="field"><span>JAN（任意）</span><input id="leJ" inputmode="numeric" value="${esc(l.jan || '')}"></label>
      <label class="field"><span>型番（任意）</span><input id="leMd" value="${esc(l.model || '')}"></label>
      <div class="actions"><button class="mini" id="leYahooSearch" type="button">🔍 ヤフショAPIで商品名を検索</button></div>
      <div id="leYahooHits"></div>
      <label class="field"><span>キャンセル品のOrder ID（任意）</span><input id="leO" value="${esc(l.orderId || '')}"></label>
      <label class="field"><span>メモ</span><input id="leM" value="${esc(l.memo || '')}"></label>
      <div class="actions"><button class="primary" id="leSave">保存する</button><button class="mini danger" id="leDel">この在庫を削除</button></div>
    </details>`;
  $('closeSheet').onclick = closeSheet;
  if ($('lotPrintLabel')) $('lotPrintLabel').onclick = () => {
    printOrderIdLabels([{ product: l.product, qtyIn: l.qtyIn, orderId: l.orderId }], l.seller);
  };
  $('leBox').ontoggle = () => { sh.dataset.edit = $('leBox').open ? '1' : ''; };
  $('lotEdit').onclick = () => { $('leBox').open = true; sh.dataset.edit = '1'; $('leBox').scrollIntoView({ behavior: 'smooth', block: 'start' }); setTimeout(() => $('leP').focus(), 300); };
  $('leYahooSearch').onclick = async () => {
    const code = half($('leJ').value).trim() || half($('leMd').value).trim();
    if (!code) { toast('JANまたは型番を入れてから検索してください'); return; }
    const b = $('leYahooSearch');
    b.disabled = true; b.textContent = '検索中…';
    try {
      await lookupProduct(code, $('leYahooHits'), h => {
        $('leP').value = h.clean || h.name;
        if (h.jan) $('leJ').value = h.jan;
        if (!isJan(code) && h.jan) $('leMd').value = code;
      });
    } finally {
      b.disabled = false; b.textContent = '🔍 ヤフショAPIで商品名を検索';
    }
  };
  if ($('lotReq')) $('lotReq').onclick = () => openSheet(req);
  if ($('lotAlign')) $('lotAlign').onclick = async () => {
    if (!confirm(`同じJAN（${janOf(l)}）の在庫${sameNames.length}件の商品名を「${l.product}」にそろえますか？\n数量・保管日は変わりません。セラー用シートは次の更新で反映されます。`)) return;
    try { const n = await alignJanNames(l.seller, janOf(l), l.product); toast(`${n}件の商品名をそろえました`); refill(); }
    catch (e) { toast('そろえられませんでした：' + e.message); }
  };
  $('loOut').onclick = async () => {
    const qty = toNum($('loQty').value), date = $('loDate').value;
    const memo = $('loMemo').value.trim();
    const shouldPrint = $('loPrint') ? $('loPrint').checked : true;
    if (!qty) { toast('出庫する数を入れてください'); return; }
    if (!date) { toast('出庫日を入れてください'); return; }
    try {
      await applyOut([{ id, qty }], { date, memo });
      toast(`${qty}点出庫しました`);
      refill();
      if (shouldPrint) {
        printPackSheets([{
          orderId: memo || [l.seller, date].filter(Boolean).join(' '),
          src: 'hk',
          sub: ['手動出庫', l.seller, l.sellerName, date].filter(Boolean).join(' '),
          items: [{ code: janOf(l), name: l.product + (l.model ? ' ' + l.model : ''), qty, shelf: typeof lotShelf === 'function' ? lotShelf(l) : (l.shelf || ''), unknown: !janOf(l) }]
        }], '保管在庫（手動出庫）');
      }
    }
    catch (e) { toast('出庫できませんでした：' + e.message); }
  };
  sh.querySelectorAll('[data-cancel]').forEach(b => b.onclick = async () => {
    if (!confirm('この出庫を取り消して、在庫を元に戻しますか？')) return;
    try { await removeOuts([id], o => o.id === b.dataset.cancel); toast('出庫を取り消しました'); refill(); }
    catch (e) { toast('取り消せませんでした：' + e.message); }
  });
  $('leSave').onclick = async () => {
    const qtyIn = toNum($('leQ').value), inDate = $('leD').value, product = $('leP').value.trim();
    const seller = $('leS').value.trim(), sellerName = $('leSN').value.trim();
    if (!seller) { toast('管理番号を入れてください'); return; }
    const used = sumQty(l.outs || []);
    if (!product || !qtyIn || !inDate) { toast('商品名・入庫数・保管日を入れてください'); return; }
    if (qtyIn < used) { toast(`すでに${used}点出庫しているため、入庫数は${used}以上にしてください`); return; }
    try { await updateDoc(doc(db, 'hokan_lots', id), { seller, sellerName, product, qtyIn, inDate, memo: $('leM').value.trim(), orderId: $('leO').value.trim(), jan: half($('leJ').value).trim(), model: half($('leMd').value).trim(), expiry: $('leE').value || '', shelf: $('leSh').value.trim() }); sh.dataset.edit = ''; toast('保存しました'); refill(); }
    catch (e) { toast('保存できませんでした：' + e.message); }
  };
  $('leDel').onclick = async () => {
    if (!confirm(`「${l.product}」（残り${rem}点）を在庫から削除しますか？出庫の履歴も消え、保管料の計算からも外れます。`)) return;
    try { await deleteDoc(doc(db, 'hokan_lots', id)); closeSheet(); toast('削除しました'); }
    catch (e) { toast('削除できませんでした：' + e.message); }
  };
}

function promptSheetIfNone(r) {
  const k = sellerKey(r);
  if (!k || !isHokanIn(r)) return;
  const d = sellerInfo(k);
  if (d.sheetUrl || d.noSheet) return;
  setTimeout(() => openShareSheet(k, { name: r.name || '', notice: true }), 300);
}

function openShareSheet(seller, opt = {}) {
  const sh = $('sheet'), d = sellerInfo(seller);
  const name = d.name || opt.name || (lotsOf(seller)[0] || {}).sellerName || '';
  sh.dataset.id = 'share'; sh.dataset.kind = 'share'; sh.dataset.dirty = '1'; sh.dataset.f = 'shopee';
  sh.innerHTML = `
    <div class="sheet-h"><div><h2>セラー用シートの共有設定</h2><div class="sub">${esc(seller)}</div></div>
      <button class="close" id="closeSheet" aria-label="閉じる">×</button></div>
    ${opt.notice ? `<div class="alert" style="margin-top:10px">このセラーさんには、まだセラー用シートがありません。メールを入れて「保存してシートを作成」を押すと、在庫を見られるシートを作って共有します。
      <div class="actions" style="margin-top:6px"><button class="mini" id="shLater">あとで作る</button><button class="mini" id="shNever">このセラーはシートを作らない</button></div></div>` : ''}
    <div class="lotform">
      <label class="field"><span>セラー名（シートに表示されます）</span><input id="shN" value="${esc(name)}"></label>
      <label class="field"><span>共有するメール（複数は , 区切り）</span><input id="shM" type="email" multiple value="${esc(d.mails || '')}" placeholder="seller@example.com"></label>
      <div class="hk" style="margin-top:12px">
        <h3>保管料の決め方</h3>
        <label class="oid-toggle"><input type="radio" name="shFee" value="item" ${feeMode(seller) === 'item' ? 'checked' : ''}> 1点ごと（標準：保管日から${HOKAN_FREE_MONTHS}ヶ月を過ぎた分 × ${HOKAN_RATE}円）</label>
        <label class="oid-toggle"><input type="radio" name="shFee" value="pallet" ${feeMode(seller) === 'pallet' ? 'checked' : ''}> パレット契約（パレット枚数 × 単価 の月額）</label>
        <div id="shPallet" style="display:${feeMode(seller) === 'pallet' ? 'grid' : 'none'};grid-template-columns:1fr 1fr;gap:8px;margin:4px 0 6px">
          <label class="field" style="margin:0"><span>パレット枚数</span><input id="shPn" class="num-in" inputmode="numeric" value="${esc(d.pallets ?? '')}"></label>
          <label class="field" style="margin:0"><span>1パレットの月額（税抜）</span><input id="shPr" class="num-in" inputmode="numeric" value="${esc(d.palletRate || PALLET_RATE)}"></label>
        </div>
        <label class="oid-toggle"><input type="radio" name="shFee" value="none" ${feeMode(seller) === 'none' ? 'checked' : ''}> 保管料なし（別の契約で請求するなど）</label>
        <p class="hint">パレット契約・保管料なしのセラーは、1点ごとの保管料はかかりません。在庫の記録と出庫は今までどおりです。</p>
      </div>
      <p class="hint">保存すると、次の更新でセラー用シートが作られ、閲覧者として共有されます。すぐに反映したいときは「セラー用シートを今すぐ更新」を押してください。</p>
      <dl>
        <dt>セラー用シート</dt><dd>${d.sheetUrl ? `<a href="${esc(d.sheetUrl)}" target="_blank" rel="noopener">開く</a>` : 'まだ作成されていません'}</dd>
        <dt>シート上の点数</dt><dd>${d.qty ?? '-'}点</dd>
        <dt>今月の保管料</dt><dd>${d.fee != null ? yen(Number(d.fee)) : '-'}（見込み）</dd>
        <dt>最終更新</dt><dd>${esc(d.updatedAt || '-')}</dd>
        ${d.error ? `<dt>エラー</dt><dd class="err">${esc(d.error)}</dd>` : ''}
      </dl>
      <div class="actions">
        <button class="primary" id="shMake">${d.sheetUrl ? '保存してシートを更新' : '保存してシートを作成'}</button>
        <button class="mini" id="shSave">保存だけする</button>
      </div>
      ${d.sheetUrl ? `<div class="actions"><button class="mini" id="shGuide">セラーさんへの案内文をコピー</button></div>` : ''}
      <details class="bd" style="margin-top:14px"><summary>間違って作った管理番号をまとめる・削除する</summary>
        <p class="hint">管理番号を間違えて依頼され、別のセラーとして登録されてしまったときに使います。</p>
        <div class="actions">
          <button class="mini" id="shMerge">正しい管理番号にまとめる</button>
          <button class="mini danger" id="shDel">この管理番号を削除</button>
        </div>
      </details>
    </div>`;
  $('closeSheet').onclick = closeSheet;
  if ($('shLater')) $('shLater').onclick = closeSheet;
  if ($('shNever')) $('shNever').onclick = async () => {
    try {
      await setDoc(doc(db, 'hokan_sellers', sellerDocId(seller)), { seller, name: $('shN').value.trim(), noSheet: true, by: S.user.email, at: serverTimestamp() }, { merge: true });
      closeSheet(); toast('このセラーは次からシート作成を表示しません（共有設定からいつでも作れます）');
    } catch (e) { toast('保存できませんでした：' + e.message); }
  };
  sh.querySelectorAll('input[name="shFee"]').forEach(x => x.onchange = () => {
    $('shPallet').style.display = sh.querySelector('input[name="shFee"]:checked').value === 'pallet' ? 'grid' : 'none';
  });
  const save = async (requireMail = false) => {
    const mails = $('shM').value.split(/[,，、\s]+/).map(m => m.trim()).filter(Boolean);
    const bad = mails.filter(m => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(m));
    if (bad.length) { toast('メールアドレスの形を確認してください：' + bad.join(', ')); return false; }
    if (requireMail && !mails.length) { toast('シートを作成するには、共有するメールアドレスを1件以上入力してください'); $('shM').focus(); return false; }
    const mode = (document.querySelector('input[name="shFee"]:checked') || {}).value || 'item';
    if (mode === 'pallet' && (!toNum($('shPn').value) || !toNum($('shPr').value))) { toast('パレット枚数と1パレットの月額を入れてください'); return false; }
    try {
      await setDoc(doc(db, 'hokan_sellers', sellerDocId(seller)),
        { seller, name: $('shN').value.trim(), mails: mails.join(', '), feeMode: mode, noSheet: false,
          pallets: mode === 'pallet' ? toNum($('shPn').value) : 0, palletRate: mode === 'pallet' ? toNum($('shPr').value) : 0,
          by: S.user.email, at: serverTimestamp() }, { merge: true });
      return true;
    } catch (e) { toast('保存できませんでした：' + e.message); return false; }
  };
  $('shSave').onclick = async () => { if (await save()) { closeSheet(); toast('共有設定を保存しました'); } };
  $('shMake').onclick = async () => {
    if (!/^https:\/\/script\.google\.com\/macros\/s\/.+\/exec$/.test(EXPORT_URL)) { toast('EXPORT_URL が設定されていません'); return; }
    if (!(await save(true))) return;
    const b = $('shMake'); b.disabled = true; b.textContent = '作成中…（10〜30秒ほどかかります）';
    try {
      const r = await callExport({ seller });
      S.sellers.set(sellerDocId(seller), {
        ...sellerInfo(seller),
        seller,
        name: $('shN').value.trim(),
        mails: $('shM').value.split(/[,，、\s]+/).map(m => m.trim()).filter(Boolean).join(', '),
        sheetUrl: r.url
      });
      openShareSheet(seller);
      toast(d.sheetUrl ? 'シートを更新しました' : 'シートを作成しました。案内文をコピーしてセラーさんに送れます');
    } catch (e) {
      toast(e && e.message ? e.message : '作成できませんでした。少し待ってから、もう一度お試しください。');
      b.disabled = false; b.textContent = '保存してもう一度試す';
    }
  };
  if ($('shGuide')) $('shGuide').onclick = () => copy(guideText(seller));
  $('shMerge').onclick = () => mergeSeller(seller);
  $('shDel').onclick = () => deleteSeller(seller);
  showSheet();
}

function guideFee(seller) {
  const m = feeMode(seller), d = sellerInfo(seller);
  if (m === 'pallet') return `【保管料について】
・ご契約どおり、パレット${Number(d.pallets) || 0}枚 × ${(Number(d.palletRate) || 0).toLocaleString('ja-JP')}円（税抜）を毎月ご請求いたします。
・シートでは、お預かりしている商品の数量をご確認いただけます。`;
  if (m === 'none') return `【保管料について】
・保管料は、ご契約の内容に沿ってご請求いたします。`;
  return `【保管料について】
・保管日から${HOKAN_FREE_MONTHS}ヶ月を過ぎた商品は、1点あたり月${HOKAN_RATE}円（税抜）の保管料がかかります。
・毎月末時点の残数で計算し、翌月にご請求いたします。
・シートの「状態」が「保管料対象」になっている商品が対象です。
 「今月の保管料（見込み）」もあわせてご確認ください。`;
}

function guideText(seller) {
  const d = sellerInfo(seller);
  const name = d.name || (lotsOf(seller)[0] || {}).sellerName || seller;
  return `${name}様

いつもラクロジをご利用いただき、ありがとうございます。
お預かりしている商品の在庫を、いつでもご確認いただけるシートをご用意しました。

▼保管在庫シート
${d.sheetUrl || ''}
${d.mails ? `
※ご登録のメールアドレス（${d.mails}）で共有しております。
 Googleにログインした状態で開いてください。
` : ''}
【シートの見方】
・商品ごとに、保管日・入庫数・出庫数・残数を確認いただけます。
・シートは1時間ごとに自動で更新されます。

${guideFee(seller)}

【出荷のご依頼について】
・これまでどおり、依頼フォームの「保管品出荷依頼」からお申し込みください。
・商品名は、シートの「商品名」をそのままコピーしてご記入いただくと、
 スムーズに出荷手続きができます。

ご不明な点がありましたら、お気軽にお問い合わせください。
引き続きどうぞよろしくお願いいたします。`;
}

async function callExport(body) {
  if (!/^https:\/\/script\.google\.com\/macros\/s\/.+\/exec$/.test(EXPORT_URL)) throw new Error('EXPORT_URL が設定されていません');
  const idToken = await S.user.getIdToken();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60000);
  let res;
  try {
    res = await fetch(EXPORT_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
      body: JSON.stringify({ idToken, ...body }),
      cache: 'no-store',
      signal: controller.signal
    });
  } catch (e) {
    if (e && e.name === 'AbortError') throw new Error('シート作成がタイムアウトしました。しばらくしてからもう一度お試しください');
    throw new Error('シート作成GASにつながりませんでした');
  } finally {
    clearTimeout(timer);
  }
  let r;
  try {
    r = await res.json();
  } catch (e) {
    throw new Error(`GASの応答を読み取れませんでした（HTTP ${res.status}）`);
  }
  if (!res.ok) throw new Error(r.message || `シート作成に失敗しました（HTTP ${res.status}）`);
  if (!r.ok) throw new Error(r.message || '処理できませんでした');
  return r;
}
const trashSheet = url => url ? callExport({ action: 'trash', url }) : Promise.resolve();

async function mergeSeller(from) {
  const to = (prompt(`まとめ先の「正しい管理番号」を入れてください。\n${from} の在庫をすべて移して、${from} は一覧から消します。`) || '').trim();
  if (!to || to === from) return;
  const lots = lotsOf(from), dF = sellerInfo(from), dT = sellerInfo(to);
  const toName = dT.name || (lotsOf(to)[0] || {}).sellerName || dF.name || '';
  if (!confirm(`${from}（${dF.name || ''}）の在庫${lots.length}件を、${to}（${toName}）に移します。よろしいですか？`)) return;
  let keepSheet = false;
  if (dF.sheetUrl && !dT.sheetUrl) {
    keepSheet = confirm(`${from} のセラー用シートを、${to} のシートとして引き継ぎますか？\n\n・OK：引き継ぐ（共有先のメールもそのまま）\n・キャンセル：このシートはゴミ箱に入れる`);
  }
  try {
    for (let i = 0; i < lots.length; i += 400) {
      const b = writeBatch(db);
      lots.slice(i, i + 400).forEach(l => b.update(doc(db, 'hokan_lots', l.id), { seller: to, sellerName: toName || l.sellerName || '' }));
      await b.commit();
    }
    if (keepSheet) {
      await setDoc(doc(db, 'hokan_sellers', sellerDocId(to)), {
        seller: to, name: toName, sheetUrl: dF.sheetUrl, mails: dF.mails || '', feeMode: dF.feeMode || 'item',
        pallets: dF.pallets || 0, palletRate: dF.palletRate || 0, noSheet: false, by: S.user.email, at: serverTimestamp() }, { merge: true });
    } else if (dF.sheetUrl) {
      await trashSheet(dF.sheetUrl);
    }
    await deleteDoc(doc(db, 'hokan_sellers', sellerDocId(from)));
    closeSheet();
    toast(`${from} を ${to} にまとめました。セラー用シートは次の更新で反映されます`);
  } catch (e) { toast('まとめられませんでした：' + e.message); }
}

async function deleteSeller(k) {
  if (lotsOf(k).length) { toast('この管理番号には在庫の記録が残っています。「正しい管理番号にまとめる」を使ってください'); return; }
  const d = sellerInfo(k);
  if (!confirm(`${k}（${d.name || ''}）を一覧から削除します。` + (d.sheetUrl ? '\nセラー用シートもゴミ箱に入れます（30日以内ならドライブから戻せます）。' : '') + '\nよろしいですか？')) return;
  try {
    if (d.sheetUrl) await trashSheet(d.sheetUrl);
    await deleteDoc(doc(db, 'hokan_sellers', sellerDocId(k)));
    closeSheet(); toast(`${k} を削除しました`);
  } catch (e) { toast('削除できませんでした：' + e.message); }
}

async function exportNow() {
  const b = $('exportNow');
  if (!/^https:\/\/script\.google\.com\/macros\/s\/.+\/exec$/.test(EXPORT_URL)) {
    toast('EXPORT_URL（書き出しGASのウェブアプリURL）が設定されていません'); return;
  }
  b.disabled = true; b.textContent = '更新中…';
  try {
    const r = await callExport({});
    toast(r.ok ? `セラー用シートを更新しました（${r.updated}件）` : (r.message || '更新できなかったセラーがあります'));
  } catch (e) {
    toast('更新できませんでした。少し待ってから、もう一度お試しください。');
  } finally {
    b.disabled = false; b.textContent = 'セラー用シートを今すぐ更新';
  }
}

function openNewLotSheet() {
  const sh = $('sheet');
  const sellers = new Map();
  allRecs().filter(r => sellerKey(r)).forEach(r => { if (!sellers.get(sellerKey(r))) sellers.set(sellerKey(r), r.name || ''); });
  S.sellers.forEach(d => { if (d.seller) sellers.set(d.seller, d.name || sellers.get(d.seller) || ''); });
  liveLots().forEach(l => sellers.set(l.seller, l.sellerName || sellers.get(l.seller) || ''));
  sh.dataset.id = 'new'; sh.dataset.kind = 'new'; sh.dataset.dirty = '1'; sh.dataset.f = 'shopee';
  sh.innerHTML = `
    <div class="sheet-h"><div><h2>手動で入庫</h2><div class="sub">依頼フォームを通さずに預かった在庫を登録します</div></div>
      <button class="close" id="closeSheet" aria-label="閉じる">×</button></div>
    <div class="lotform">
      <label class="field"><span>管理番号（セラー）</span><input id="nlS" autocomplete="off" placeholder="管理番号かセラー名で探す"></label>
      <label class="field"><span>セラー名</span><input id="nlN"></label>
      <div class="hk" style="margin-top:12px">${pasteBox()}${oidToggle()}<div id="hkRows">${itemRow()}</div><div class="total" id="hkTotal"></div><button class="mini" id="hkAdd">＋商品を追加</button></div>
      <label class="field"><span>保管日（入庫した日）</span><input type="date" id="nlD" value="${todayYmd()}"></label>
      <div class="actions"><button class="primary" id="nlSave">在庫に登録する</button></div>
    </div>`;
  $('closeSheet').onclick = closeSheet;
  $('nlS').oninput = () => { const n = sellers.get($('nlS').value.trim()); if (n && !$('nlN').value) $('nlN').value = n; };
  SG.set('nlS', {
    list: () => [...sellers].sort((a, b) => a[0].localeCompare(b[0], 'ja')).map(([k, n]) => ({ name: k, extra: n, sub: n, data: { k, n } })),
    head: 'セラー', quiet: true,
    pick: ({ k, n }) => { $('nlS').value = k; if (n) $('nlN').value = n; document.querySelector('#hkRows .hk-p')?.focus(); }
  });
  bindRows();
  $('nlSave').onclick = async () => {
    const seller = $('nlS').value.trim(), sellerName = $('nlN').value.trim(), inDate = $('nlD').value;
    const items = readRows({ seller, sellerName });
    if (!seller) { toast('管理番号を入れてください'); return; }
    if (!items.length || items.some(i => !i.product || !i.qty)) { toast('商品名と数量（1以上）を入れてください'); return; }
    if (!inDate) { toast('保管日を入れてください'); return; }
    if (items.length >= 20 && !confirm(`${seller} に ${items.length}商品・合計${sumQty(items)}点を登録します。よろしいですか？`)) return;
    $('nlSave').disabled = true;
    try { await addLots(null, items, inDate); printOrderIdLabels(items, seller); closeSheet(); toast(`在庫に${sumQty(items)}点登録しました`); }
    catch (e) { $('nlSave').disabled = false; toast('保存できませんでした：' + e.message); }
  };
  showSheet();
}

function billData() {
  const ym = S.billMonth || prevMonth(), cut = monthEnd(ym);
  const rows = new Map();
  if (!LZ.billLoaded && !LZ.billLoading) lzLoadBillData();
  const get = (k, name) => {
    if (!rows.has(k)) rows.set(k, { seller: k, name: name || sellerInfo(k).name || '', mode: feeMode(k), qty: 0, amount: 0, lots: [] });
    const g = rows.get(k); if (!g.name && name) g.name = name; return g;
  };
  liveLots().forEach(l => {
    if (l.inDate > cut) return;
    const rem = remainAt(l, cut), mode = feeMode(l.seller);
    if (rem <= 0 || mode === 'none') return;
    const billable = mode === 'item' ? billableRemainAt(l, cut) : rem;
    if (mode === 'item' && billable <= 0) return;
    const g = get(l.seller, l.sellerName);
    const amount = mode === 'item' ? billable * HOKAN_RATE : 0;
    g.qty += billable; g.amount += amount;
    g.lots.push({ product: l.product, jan: l.jan || '', model: l.model || '', orderId: l.orderId || '', inDate: l.inDate, expiry: l.expiry || '', rem, billable, amount });
  });
  LZ.bySeller.forEach((D, sid) => {
    const seller = LZ.sellers.find(x => x.id === sid) || {};
    const teisha = isTeishaText([seller.name, seller.platform, D.title].filter(Boolean).join(' '));
    const lzRows = lzFeeRows(D, ym);
    const qty = lzRows.reduce((s, r) => s + (Number(r.left) || 0), 0);
    if (!qty) return;
    const management = teisha ? 'IP191' : sid;
    const g = get('lz:' + sid, seller.name || D.title || 'ラザダ在庫');
    g.mode = 'item';
    g.seller = management;
    g.source = 'lazada';
    g.qty += qty;
    g.amount += qty * HOKAN_RATE;
    lzRows.forEach(r => g.lots.push({
      product: r.name || '', jan: r.code || '', model: '', orderId: '', inDate: r.inDate,
      expiry: '', rem: Number(r.left) || 0, billable: Number(r.left) || 0,
      amount: (Number(r.left) || 0) * HOKAN_RATE
    }));
  });
  S.sellers.forEach(d => { if (d.seller && feeMode(d.seller) === 'pallet' && palletFee(d.seller) > 0) get(d.seller, d.name); });
  rows.forEach(g => { if (g.mode === 'pallet') { const d = sellerInfo(g.seller); g.pallets = Number(d.pallets) || 0; g.palletRate = Number(d.palletRate) || 0; g.amount = palletFee(g.seller); } });
  const list = [...rows.values()].filter(g => g.amount > 0).sort((a, b) => a.seller.localeCompare(b.seller, 'ja'));
  list.forEach(g => g.lots.sort((a, b) => String(a.inDate || '').localeCompare(String(b.inDate || ''))));
  return { ym, cut, list };
}
const billQty = g => g.mode === 'pallet' ? `パレット${g.pallets}枚` : `${g.qty}点`;
function renderBill() {
  const { ym, cut, list } = billData();
  if ($('billMonth').value !== ym) $('billMonth').value = ym;
  $('billRule').textContent = `${cut} 時点で、保管日から${HOKAN_FREE_MONTHS}ヶ月以上たっている在庫の残り点数 × ${HOKAN_RATE}円 で計算しています。パレット契約のセラーは「枚数 × 単価」の月額で、「保管料なし」のセラーは含みません（金額はすべて税抜・月ごとの請求）。`;
  if (LZ.billLoading) { $('billBody').innerHTML = '<div class="loading">ラザダ在庫を読み込み中…</div>'; return; }
  if (LZ.billErr) { $('billBody').innerHTML = `<div class="alert">${esc(LZ.billErr)}</div>`; return; }
  if (S.lotsErr) { $('billBody').innerHTML = `<div class="alert">${esc(S.lotsErr)}</div>`; return; }
  if (!list.length) { $('billBody').innerHTML = `<div class="empty">${esc(ym)} の保管料の対象はありません。</div>`; return; }
  const ta = list.reduce((s, g) => s + g.amount, 0);
  $('billBody').innerHTML = `<div class="tbl"><table class="bill">
      <thead><tr><th>管理番号</th><th>セラー名</th><th class="n">対象</th><th class="n">保管料（税抜）</th></tr></thead>
      <tbody>${list.map(g => `<tr><td>${esc(g.seller)}</td><td>${esc(g.name)}${g.source === 'lazada' ? '<span class="badge lz">ラザダ在庫</span>' : ''}${g.mode === 'pallet' ? '<span class="badge cancel">パレット契約</span>' : ''}</td>
        <td class="n">${billQty(g)}</td><td class="n">${yen(g.amount)}</td></tr>`).join('')}</tbody>
      <tfoot><tr><td colspan="3">合計（${list.length}セラー）</td><td class="n">${yen(ta)}</td></tr></tfoot>
    </table></div>
    ${list.map(g => `<details class="bd"><summary>${esc(g.name || g.seller)} の内訳${g.source === 'lazada' ? '<span class="badge lz">ラザダ在庫</span>' : ''}${g.mode === 'pallet' ? `（パレット${g.pallets}枚 × ${yen(g.palletRate)}）` : `（${g.lots.length}件）`}</summary>
      ${g.lots.length ? `<div class="tbl"><table class="bill"><thead><tr><th>商品名</th><th>保管日</th><th class="n">月末の残り</th><th class="n">保管料</th></tr></thead>
      <tbody>${g.lots.map(x => `<tr><td>${esc(x.product)}</td><td>${esc(x.inDate)}</td><td class="n">${x.rem}点</td><td class="n">${g.mode === 'pallet' ? '-' : yen(x.amount)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="hint">月末時点の在庫はありません。</p>'}</details>`).join('')}`;
}
function billCopy() {
  const { ym, list } = billData();
  if (!list.length) { toast('コピーする対象がありません'); return; }
  const tsv = [['請求月', '管理番号', 'セラー名', '契約', '数量', '単位', '単価（税抜）', '保管料（税抜）'].join('\t'),
    ...list.map(g => g.mode === 'pallet'
      ? [ym, g.seller, g.name, 'パレット契約', g.pallets, 'パレット', g.palletRate, g.amount].join('\t')
      : [ym, g.seller, g.name, g.source === 'lazada' ? 'ラザダ在庫（1点ごと）' : '1点ごと', g.qty, '点', HOKAN_RATE, g.amount].join('\t'))].join('\n');
  copy(tsv);
}
function billCsv() {
  const { ym, list } = billData();
  if (!list.length) { toast('保存する対象がありません'); return; }
  const q = v => `"${String(v).replace(/"/g, '""')}"`;
  const lines = [['請求月', '管理番号', 'セラー名', '契約', '商品名', 'JAN', '型番', 'キャンセル品のOrder ID', '保管日', '月末の残り', '単価（税抜）', '保管料（税抜）', '賞味期限'].map(q).join(',')];
  list.forEach(g => {
    if (g.mode === 'pallet') lines.push([ym, g.seller, g.name, `パレット契約（${g.pallets}枚）`, '（月額）', '', '', '', '', '', g.palletRate, g.amount, ''].map(q).join(','));
    g.lots.forEach(x => lines.push([ym, g.seller, g.name, g.mode === 'pallet' ? 'パレット契約' : (g.source === 'lazada' ? 'ラザダ在庫（1点ごと）' : '1点ごと'), x.product, x.jan, x.model, x.orderId, x.inDate, x.rem,
      g.mode === 'pallet' ? '' : HOKAN_RATE, g.mode === 'pallet' ? '' : x.amount, x.expiry].map(q).join(',')));
  });
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = `保管料_${ym}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function writeAction(r, patch) {
  return setDoc(doc(db, 'irai_actions', r.id), {
    form: r.form,
    done: r.done,
    doneDate: r.doneDate || '',
    note: r.note ?? null,
    userFix: r.userFix || '',
    nameFix: r.nameFix || '',
    ...patch,
    by: S.user.email,
    at: serverTimestamp()
  });
}

const cancelRef = () => doc(db, 'settings', 'irai_cancel');
async function cancelReq(id) {
  const r = find(id); if (!r || r.canceled) return;
  const reason = prompt(`この依頼を取り消します。\n${r.type} ${[r.user, r.name].filter(Boolean).join(' ')}\n\n理由（任意。例：セラー様都合でキャンセル、重複依頼）`, '');
  if (reason === null) return;
  try {
    if (lotsIn(r.id).length || outsOf(r.id).length) await stockOnUndo(r, false);
    const date = todayJST();
    await setDoc(cancelRef(), { ids: { [r.id]: { reason: reason.trim(), date, by: S.user.email, at: new Date().toISOString() } } }, { merge: true });
    if (!r.done) await writeAction(r, { done: true, doneDate: date });
    closeSheet();
    toast('依頼を取り消しました', () => restoreReq(id, true));
  } catch (e) { toast('取り消せませんでした：' + e.message); }
}

async function restoreReq(id, isUndo) {
  const r = find(id); if (!r || !r.canceled) return;
  if (!isUndo && !confirm('取り消しをやめて、この依頼を「未対応」に戻しますか？')) return;
  try {
    await updateDoc(cancelRef(), new FieldPath('ids', id), deleteField());
    await writeAction(r, { done: false, doneDate: '' });
    toast((isHokanIn(r) || isHokanOut(r) || isLzHokanIn(r) || isLzHokanOut(r))
      ? '未対応に戻しました。取り消したときに戻した在庫の登録・出庫は戻っていないので、必要ならもう一度行ってください'
      : '取り消しをやめて、未対応に戻しました');
  } catch (e) { toast('戻せませんでした：' + e.message); }
}

async function toggleDone(id, isUndo, fromSheet) {
  const r = find(id); if (!r) return;
  if (r.canceled) { await restoreReq(id); return; }
  const next = !r.done;
  try {
    if (next && !isUndo && needsHokanDialog(r)) {
      if (fromSheet) {
        if (!confirm('在庫の登録・出庫をせずに、この依頼を完了にしますか？\n（あとから在庫に反映するときは、依頼を開いて登録・出庫してください）')) return;
        closeSheet();
        await writeAction(r, { done: true, doneDate: todayJST() });
        toast('在庫に反映せずに完了にしました', () => toggleDone(id, true));
        return;
      }
      openSheet(r, true);
      toast((isHokanOut(r) || isLzHokanOut(r) || (/出荷|発送|出庫/.test(r.type || '') || /Amazon\s*返品|アマゾン\s*返品/i.test(r.type || '')))
        ? 'どの在庫品を出荷するか選択し、出庫して完了してください'
        : '入庫する商品を入力し、登録して完了してください');
      return;
    }
    if (!next) await stockOnUndo(r, isUndo);
    await writeAction(r, { done: next, doneDate: next ? todayJST() : '' });
    if (!isUndo) toast(next ? '完了にしました' : '未対応に戻しました', () => toggleDone(id, true));
    if (next && !isUndo) promptSheetIfNone(r);
  } catch (e) { toast('保存できませんでした：' + e.message); }
}

function saveNote(id, v) {
  const r = find(id); if (!r) return;
  writeAction(r, { note: v })
    .then(() => { document.activeElement.blur(); toast(r.noteLabel + 'を保存しました'); })
    .catch(e => toast('保存できませんでした：' + e.message));
}

let toastTimer;
function toast(msg, undo) {
  $('toastMsg').textContent = msg;
  $('toastUndo').hidden = !undo;
  $('toastUndo').onclick = () => { $('toast').style.display = 'none'; undo && undo(); };
  $('toast').style.display = 'flex';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').style.display = 'none', undo ? 5000 : 2500);
}
function copy(text) {
  const done = () => toast('コピーしました');
  if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(text).then(done).catch(fallback);
  else fallback();
  function fallback() {
    const t = document.createElement('textarea'); t.value = text; document.body.appendChild(t);
    t.select(); try { document.execCommand('copy'); done(); } catch (e) {} t.remove();
  }
}

async function syncNow() {
  const b = $('syncNow');
  if (!/^https:\/\/script\.google\.com\/macros\/s\/.+\/exec$/.test(SYNC_URL)) {
    toast('「今すぐ更新」のURL（SYNC_URL）が設定されていません。GASのウェブアプリURLを入れてください。');
    return;
  }
  b.disabled = true; b.textContent = '更新中…';
  try {
    const idToken = await S.user.getIdToken();
    const res = await fetch(SYNC_URL, { method: 'POST', body: JSON.stringify({ idToken }) });
    const r = await res.json();
    if (r.ok) toast('シートの最新内容を反映しました');
    else toast(r.message || ('一部のシートを同期できませんでした：' + (r.errors || []).join('／')));
  } catch (e) {
    toast('更新できませんでした。通信状況を確認して、もう一度お試しください。');
  } finally {
    b.disabled = false; b.textContent = '今すぐ更新';
  }
}

function formFromHash() {
  const k = decodeURIComponent(location.hash.slice(1));
  if (k === 'hokan') { S.view = 'stock'; return true; }
  if (k === 'hokan-bill') { S.view = 'bill'; return true; }
  if (k === 'lazada') { S.view = 'lz'; return true; }
  if (k === 'zaico') { S.view = 'zc'; return true; }
  if (!FORM_ORDER.some(([f]) => f === k)) return false;
  S.view = 'req'; S.form = k; S.status = 'open'; S.type = 'all'; S.limit = 100;
  return true;
}
formFromHash();
window.addEventListener('hashchange', () => { if (formFromHash()) render(); });

$('openCx').onclick = () => openCancelOnly();
$('syncNow').onclick = syncNow;
$('views').onclick = e => { const b = e.target.closest('button'); if (!b) return; S.view = b.dataset.v; render(); };
$('sq').oninput = e => { S.sq = e.target.value; render(); };
$('sfilter').onclick = e => { const b = e.target.closest('button'); if (!b) return; S.sfilter = b.dataset.s;
  document.querySelectorAll('#sfilter button').forEach(x => x.setAttribute('aria-pressed', x === b)); render(); };
$('addLot').onclick = openNewLotSheet;
$('stockList').addEventListener('toggle', e => {
  const det = e.target.closest('details.seller');
  if (!det) return;
  const k = det.dataset.seller;
  if (!S.sq.trim()) {
    if (det.open) S.openSellers.add(k); else S.openSellers.delete(k);
  }
  const ar = det.querySelector('.s-arrow');
  if (ar) ar.textContent = det.open ? '▼' : '▶';
}, true);
$('stockList').onclick = e => {
  const sh = e.target.closest('[data-share]'); if (sh) { openShareSheet(sh.dataset.share); return; }
  const b = e.target.closest('[data-lot]'); if (b) openLotSheet(b.dataset.lot);
};
$('exportNow').onclick = exportNow;
$('lzSeller').onchange = e => lzSelect(e.target.value);
$('lzReload').onclick = () => { if (LZ.sid) lzLoad(); };
$('lzOutBtn').onclick = () => openLzOut('');
$('lzInBtn').onclick = () => openLzIn();
$('lzq').oninput = e => { LZ.q = e.target.value; renderLz(); };
$('lzq').onkeydown = e => {
  if (e.key !== 'Enter' || e.isComposing || !LZ.D) return;
  e.preventDefault();
  const c = lzCode(e.target.value); if (!c) return;
  const r = lzStock(LZ.D).rows.find(x => x.code === c);
  if (r) openLzOut(r.key); else toast('このコードの商品が見つかりません');
};
$('lzqCam').onclick = () => openCamera(code => {
  if (!LZ.D) { toast('在庫を読み込み中です'); return; }
  const r = lzStock(LZ.D).rows.find(x => x.code === code);
  if (r) openLzOut(r.key);
  else { $('lzq').value = code; LZ.q = code; renderLz(); toast('このコードの商品が見つかりません（' + code + '）'); }
});
$('lzfilter').onclick = e => { const b = e.target.closest('button'); if (!b) return; LZ.filter = b.dataset.s;
  document.querySelectorAll('#lzfilter button').forEach(x => x.setAttribute('aria-pressed', x === b)); renderLz(); };
$('lzList').onclick = e => { const b = e.target.closest('[data-lzkey]'); if (b) openLzOut(b.dataset.lzkey); };
$('lzHist').onclick = e => { const b = e.target.closest('[data-lzdel]'); if (b) lzDelOut(b.dataset.lzdel); };
$('lzView').onclick = e => { const b = e.target.closest('[data-sm-out]'); if (b) smOutDo(b.dataset.smOut); };
$('zcShop').onchange = e => { ZC.shop = e.target.value; lzStore('zcShop', ZC.shop); ZC.limit = 200; renderZc(); };
$('zcReload').onclick = () => zcLoad(true);
$('zcInBtn').onclick = () => openZcIn('');
$('zcq').oninput = e => { ZC.q = e.target.value; ZC.limit = 200; renderZc(); };
$('zcq').onkeydown = e => {
  if (e.key !== 'Enter' || e.isComposing) return;
  e.preventDefault();
  const c = half(e.target.value).replace(/\s/g, ''); if (!c) return;
  const hits = ZC.items.filter(x => x.code === c);
  const inShop = hits.filter(x => !ZC.shop || zcKey(x) === ZC.shop);
  const x = inShop[0] || hits[0];
  if (!x) { toast('このバーコードの商品がzaicoにありません'); return; }
  if ((inShop.length || hits.length) > 1) toast('同じバーコードの商品が複数あります。一覧から選んでください');
  else if (ZC.editMode) { e.target.value = ''; ZC.q = ''; renderZc(); openZcShopEdit(x.id); }
  else { zcAdd(x.id, 1); e.target.value = ''; ZC.q = ''; renderZc(); }
};
$('zcqCam').onclick = () => openCamera(c => {
  const hits = ZC.items.filter(x => x.code === c);
  const inShop = hits.filter(x => !ZC.shop || ZC.shop === '*' || zcKey(x) === ZC.shop);
  const x = inShop[0] || hits[0];
  if (!x) {
    if (confirm(`バーコード ${c} の商品がzaicoにありません。新しい商品として登録しますか？`)) openZcIn(c);
    return;
  }
  if ((inShop.length || hits.length) > 1) { $('zcq').value = c; ZC.q = c; renderZc(); toast('同じバーコードの商品が複数あります。一覧から選んでください'); return; }
  if (ZC.editMode) openZcShopEdit(x.id); else { zcAdd(x.id, 1); render(); }
});
$('zcfilter').onclick = e => { const b = e.target.closest('button'); if (!b) return; ZC.filter = b.dataset.s;
  document.querySelectorAll('#zcfilter button').forEach(x => x.setAttribute('aria-pressed', x === b)); renderZc(); };
$('zcList').onclick = e => { const b = e.target.closest('[data-zcid]'); if (!b) return; if (ZC.editMode) openZcShopEdit(b.dataset.zcid); else { zcAdd(b.dataset.zcid, 1); render(); } };
$('zcEditMode').onclick = () => {
  ZC.editMode = !ZC.editMode;
  $('zcEditMode').setAttribute('aria-pressed', ZC.editMode);
  $('zcEditMode').textContent = ZC.editMode ? '変更を終える' : 'ショップ名・在庫数を変更';
  $('zcEditNote').hidden = !ZC.editMode;
  render();
};
$('zcMore').onclick = () => { ZC.limit += 200; renderZc(); };
$('zcBarClear').onclick = () => { if (confirm('出庫指示の中身を空にしますか？')) { ZC.cart.clear(); render(); } };
$('zcBarGo').onclick = openZcCart;
$('newShare').onclick = () => {
  const k = (prompt('セラーの管理番号を入れてください（依頼フォームと同じ番号）') || '').trim();
  if (k) openShareSheet(k);
};
$('stockAlerts').onclick = async e => {
  const lt = e.target.closest('[data-lot]'); if (lt) { openLotSheet(lt.dataset.lot); return; }
};
$('billMonth').onchange = e => { S.billMonth = e.target.value; render(); };
$('billCopy').onclick = billCopy;
$('billCsv').onclick = billCsv;
$('sheet').addEventListener('input', e => { if (e.target.closest('.lotform-req, .lotform')) $('sheet').dataset.dirty = '1'; });
$('tabs').onclick = e => { const b = e.target.closest('.tab'); if (!b) return; S.form = b.dataset.f; S.type = 'all'; S.limit = 100; render(); };
$('status').onclick = e => { const b = e.target.closest('button'); if (!b) return; S.status = b.dataset.s; S.type = 'all'; S.limit = 100; render(); };
$('chips').onclick = e => { const b = e.target.closest('.chip'); if (!b) return; S.type = b.dataset.t; S.limit = 100; render(); };
$('q').oninput = e => { S.q = e.target.value; S.limit = 100; render(); };
$('more').onclick = () => { S.limit += 100; render(); };
$('pastNote').onclick = e => { const b = e.target.closest('#loadPast'); if (b) loadAllReqs(b); };
$('list').onclick = e => {
  const q = e.target.closest('[data-quick]'); if (q) { toggleDone(q.dataset.quick); return; }
  const o = e.target.closest('[data-open]'); if (o) { const r = find(o.dataset.open); if (r) openSheet(r); }
};
$('sheet').onclick = e => {
  const el = e.target.closest('[data-editlot]'); if (el) { openLotSheet(el.dataset.editlot, true); return; }
  const d = e.target.closest('dd.copy'); if (d) copy(d.dataset.copy);
};
$('bg').onclick = closeSheet;
document.addEventListener('keydown', e => { if (e.key === 'Escape') { if (!$('cam').hidden) closeCamera(); else closeSheet(); } });

export { $, EXPORT_URL, S, SG, closeSheet, db, esc, half, imgTag, openCamera, printPackSheets, render, sgCount, sgHide, showSheet, toNum, toast, todayYmd, ymd };
