import { useState } from "react";
import type { ReplyTone } from "../types/autoReply";
import type { SimilarPair } from "../services/similaritySearcher";

export interface AIReplyPanelProps {
  roomId: string | number;
  roomName: string;
  incomingContext: string;
  incomingLatest: string;
  sendHandler: (text: string) => Promise<void> | void;
  onGenerate: (input: {
    roomId: string | number;
    roomName: string;
    incomingContext: string;
    incomingLatest: string;
    instructionMemo: string;
    tone: ReplyTone;
  }) => Promise<{ text: string; matches: SimilarPair[] }>;
  onSavePair: (idealReply: string) => Promise<void>;
  onOpenManage?: () => void;
}

export function AIReplyPanel(props: AIReplyPanelProps) {
  const [memo, setMemo] = useState("");
  const [text, setText] = useState("");
  const [tone, setTone] = useState<ReplyTone>("通常");
  const [loading, setLoading] = useState(false);
  const [matches, setMatches] = useState<SimilarPair[]>([]);
  const [openMatches, setOpenMatches] = useState(false);

  async function generate(nextTone: ReplyTone = tone) {
    setLoading(true);
    setTone(nextTone);
    try {
      const result = await props.onGenerate({
        roomId: props.roomId,
        roomName: props.roomName,
        incomingContext: props.incomingContext,
        incomingLatest: props.incomingLatest,
        instructionMemo: memo,
        tone: nextTone
      });
      setText(result.text);
      setMatches(result.matches);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div>
      <input value={memo} onChange={event => setMemo(event.target.value)} placeholder="AIへの指示メモ" />
      <button onClick={() => generate("通常")} disabled={loading}>AI返信案を生成</button>
      <textarea value={text} onChange={event => setText(event.target.value)} />
      <div>
        {(["通常", "より丁寧め", "簡潔め"] as ReplyTone[]).map(item =>
          <button key={item} onClick={() => generate(item)} disabled={loading}>{item}</button>
        )}
      </div>
      <button onClick={() => navigator.clipboard.writeText(text)}>コピー</button>
      <button onClick={() => props.sendHandler(text)}>Chatworkに送信</button>
      <button onClick={() => props.onSavePair(text)}>★ 良い返信として保存（ナレッジ蓄積）</button>
      {props.onOpenManage && <button onClick={props.onOpenManage}>ナレッジ管理</button>}
      <button onClick={() => setOpenMatches(value => !value)}>▼ 参照した過去事例（{matches.length}件）</button>
      {openMatches && matches.map(item =>
        <div key={String(item.pair.id)}>
          <b>{item.pair.room_name}</b>
          <div>{item.pair.incoming_latest}</div>
          <div>{item.pair.intent_hint}</div>
          <div>{item.pair.ideal_reply}</div>
        </div>
      )}
    </div>
  );
}
