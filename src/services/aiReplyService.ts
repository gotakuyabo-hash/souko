import type { SimilarPair } from "./similaritySearcher";
import type { ReplyTone } from "../types/autoReply";

export interface AIReplyInput {
  roomId: string | number;
  roomName: string;
  incomingContext: string;
  incomingLatest: string;
  instructionMemo?: string;
  tone: ReplyTone;
  matches: SimilarPair[];
  generate: (payload: Record<string, unknown>) => Promise<{ ai_reply?: string }>;
}

export function buildFewShotPrompt(matches: SimilarPair[]): string {
  return matches.map((item, index) => {
    const pair = item.pair;
    return `事例${index + 1}\n状況: ${pair.incoming_context || "なし"}\n相手の最新文: ${pair.incoming_latest}\n対応方針ヒント: ${pair.intent_hint || "なし"}\n確定返信: ${pair.ideal_reply}`;
  }).join("\n\n");
}

export async function generateAIReply(input: AIReplyInput): Promise<string> {
  const data = await input.generate({
    room_id: input.roomId,
    room_name: input.roomName,
    context: input.incomingContext,
    incoming_latest: input.incomingLatest,
    custom_prompt: input.instructionMemo || "",
    tone: input.tone,
    few_shot: buildFewShotPrompt(input.matches)
  });
  return data.ai_reply || "";
}
