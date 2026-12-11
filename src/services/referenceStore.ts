import type { AutoReplyReferencePair } from "../types/autoReply";

const DB_NAME = "chatwork_ai_reply_refs";
const STORE_NAME = "pairs";
let memoryPairs: AutoReplyReferencePair[] = [];
let initialized = false;

async function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      const store = db.createObjectStore(STORE_NAME, { keyPath: "id" });
      store.createIndex("room_id", "room_id");
      store.createIndex("category", "category");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function readAll(): Promise<AutoReplyReferencePair[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readonly");
    const request = tx.objectStore(STORE_NAME).getAll();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function writeMany(pairs: AutoReplyReferencePair[]): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    pairs.forEach(pair => tx.objectStore(STORE_NAME).put(pair));
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function initReferenceStore(): Promise<AutoReplyReferencePair[]> {
  if (initialized) return memoryPairs;
  initialized = true;
  try {
    const cached = await readAll();
    if (cached.length) {
      memoryPairs = cached;
    } else {
      const response = await fetch("/auto_reply_reference_pairs.json");
      if (!response.ok) throw new Error("参照データの取得に失敗しました");
      memoryPairs = await response.json();
      await writeMany(memoryPairs);
    }
  } catch (error) {
    console.warn("referenceStore initialization failed:", error);
  }
  return memoryPairs;
}

export async function addPair(pair: AutoReplyReferencePair): Promise<void> {
  await initReferenceStore();
  const index = memoryPairs.findIndex(item => String(item.id) === String(pair.id));
  if (index >= 0) memoryPairs[index] = pair;
  else memoryPairs.push(pair);
  await writeMany([pair]);
}

export async function mergePairs(pairs: AutoReplyReferencePair[]): Promise<void> {
  await initReferenceStore();
  await writeMany(pairs);
  const merged = new Map(memoryPairs.map(pair => [String(pair.id), pair]));
  pairs.forEach(pair => merged.set(String(pair.id), pair));
  memoryPairs = Array.from(merged.values());
}

export async function importJson(file: File): Promise<number> {
  const pairs = JSON.parse(await file.text()) as AutoReplyReferencePair[];
  if (!Array.isArray(pairs)) throw new Error("JSON配列ではありません");
  await mergePairs(pairs);
  return pairs.length;
}

export function exportJson(): void {
  const blob = new Blob([JSON.stringify(memoryPairs, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "auto_reply_reference_pairs.json";
  anchor.click();
  URL.revokeObjectURL(url);
}
