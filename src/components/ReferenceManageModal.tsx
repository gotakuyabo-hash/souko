import { useEffect, useState } from "react";
import { initReferenceStore, exportJson, importJson } from "../services/referenceStore";

export function ReferenceManageModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (open) initReferenceStore().then(pairs => setCount(pairs.length));
  }, [open]);
  if (!open) return null;
  return (
    <div role="dialog" aria-modal="true">
      <h2>過去履歴ナレッジ管理</h2>
      <div>現在の総事例数：{count}件</div>
      <input type="file" accept=".json,application/json" onChange={async event => {
        const file = event.target.files?.[0];
        if (file) {
          const imported = await importJson(file);
          setCount(previous => previous + imported);
        }
      }} />
      <button onClick={exportJson}>エクスポート</button>
      <button onClick={onClose}>閉じる</button>
    </div>
  );
}
