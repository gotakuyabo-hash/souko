import type { AutoReplyReferencePair } from "../types/autoReply";

export interface SimilarityQuery {
  roomId: string | number;
  roomName: string;
  incomingLatest: string;
  incomingContext?: string;
  instructionMemo?: string;
}

export interface SimilarPair {
  pair: AutoReplyReferencePair;
  score: number;
}

export function detectCategory(roomName: string): AutoReplyReferencePair["category"] {
  if (/shopee/i.test(roomName)) return "Shopee発送代行";
  if (/fba|ラクロジ/i.test(roomName)) return "FBAラクロジ";
  if (/社内|自社/i.test(roomName)) return "社内・自社";
  return "その他取引先・個別";
}

function tokenize(text: string): Set<string> {
  return new Set(
    (text.toLowerCase().match(/[a-z0-9]+|[\u30a0-\u30ff\u3040-\u309f\u4e00-\u9faf]+/g) || [])
  );
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size && !b.size) return 0;
  let intersection = 0;
  a.forEach(value => { if (b.has(value)) intersection++; });
  return intersection / new Set([...a, ...b]).size;
}

export function findSimilarPairs(pairs: AutoReplyReferencePair[], query: SimilarityQuery): SimilarPair[] {
  const category = detectCategory(query.roomName);
  const queryText = [query.incomingLatest, query.incomingContext, query.instructionMemo].filter(Boolean).join("\n");
  const queryTokens = tokenize(queryText);
  const keywords = ["order id", "arrangement", "連携解除", "セット組", "在庫", "納品", "csv", "請求", "アカウント", "追跡番号", "集荷"];

  return pairs.map(pair => {
    let score = 0;
    if (String(pair.room_id) === String(query.roomId)) score += 10;
    if (pair.category === category) score += 3;
    const haystack = [pair.incoming_latest, pair.incoming_context, pair.intent_hint].filter(Boolean).join("\n").toLower();
    keywords.forEach(keyword => {
      if (queryText.toLowerCase().includes(keyword) && haystack.includes(keyword)) score += 1.5;
    });
    score += jaccard(queryTokens, tokenize(haystack)) * 6;
    if (pair.judgment === "そのまま" || Number(pair.edit_rate) === 0) score += 2;
    return { pair, score };
  }).sort((a, b) => b.score - a.score).slice(0, 5);
}
