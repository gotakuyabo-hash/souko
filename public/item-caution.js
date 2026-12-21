/* 取り違えやすい商品名のチェック（USくん・梱包くんで共通）
   きっかけ：No.20144 Annie Store様（Derila 枕カバーの注文に、枕本体を発送してしまった件）
   ① 商品名に「カバー」と「枕・本体・セット」の両方がある → confirm:true（梱包くんで箱に入れる前に確認画面）
       ・「のみ・only」がある → 「中身：カバーのみ」などを青枠で大きく表示（level:'info'）
       ・ない → 「要確認：カバー／本体」を赤枠で表示（level:'warn'）
   ② 「工具のみ」「ツールのみ」「本体のみ」「〇〇単品」 → 中身を青枠で表示するだけ（confirm:false）
   言葉を増やすときは、下の WORDS だけ直せば両方のアプリに反映されます
   ※「ケース」「ピロー」は入れない（収納ケースバンドル・スーツケース等にも出てしまうため。2026/12 入力シートで確認） */
(function (root) {
  const WORDS = {
    a:    /カバー|cover/i,                         // 付属品の側
    b:    /枕|本体|セット|\bpillow\b|\bset\b/i,     // 本体の側
    only: /のみ|\bonly\b/i,                         // これがあれば、どちらか書いてある
    part: /(工具|ツール|本体)\s*のみ|[^\s【】()（）\[\]+＋/|・、,]{1,8}単品/   // 一部だけの商品
  };
  function check(name) {
    const s = String(name || '').normalize('NFKC');
    if (!s) return null;
    if (WORDS.a.test(s) && WORDS.b.test(s)) {
      if (WORDS.only.test(s)) {
        const what = /本体\s*(のみ|only)/i.test(s) ? '本体のみ'
          : /(カバー|ケース)\s*のみ|cover\s*only/i.test(s) ? 'カバーのみ'
          : (s.match(/(\S{1,8}?)\s*のみ/) || [])[0] || 'only';
        return {
          level: 'info', confirm: true,
          label: '中身：' + what,
          msg: '商品名に「' + what + '」とあります。画像にほかの物（本体など）が写っていても、入れるのは「' + what + '」だけです'
        };
      }
      return {
        level: 'warn', confirm: true,
        label: '要確認：カバー／本体',
        msg: '商品名に「カバー」と「枕・本体・セット」の両方があります。画像だけで判断せず、カバーだけか本体か（セットか）を確かめてから入れてください'
      };
    }
    const m = s.match(WORDS.part);
    if (m) {
      const what = m[0].replace(/\s+/g, '');
      return {
        level: 'info', confirm: false,
        label: '中身：' + what,
        msg: '商品名に「' + what + '」とあります。画像にほかの物が写っていても、届いた物だけを入れてください'
      };
    }
    return null;
  }
  root.ItemCaution = { check, WORDS };
})(typeof window !== 'undefined' ? window : globalThis);
