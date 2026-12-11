export type ReplyCategory =
  | "Shopee発送代行"
  | "社内・自社"
  | "その他取引先・個別"
  | "FBAラクロジ";

export type ReplyJudgment = "そのまま" | "軽い修正";
export type ReplyTone = "通常" | "より丁寧め" | "簡潔め";

export interface AutoReplyReferencePair {
  id: string | number;
  date: string;
  category: ReplyCategory;
  room_id: string | number;
  room_name: string;
  judgment: ReplyJudgment;
  edit_rate: number;
  intent_hint?: string;
  incoming_context?: string;
  incoming_latest: string;
  ideal_reply: string;
}
