/* 取り違えやすい商品名のチェック（USくん・梱包くんで共通）
   きっかけ：No.20144 Annie Store様（Derila 枕カバーを「枕本体が届いた」と誤認された件）
   商品名に「カバー」と「枕・本体・セット」の両方があるとき：
     ・「のみ・only」がない → level:'warn'（要確認。梱包くんでは入れる前に確認画面）
     ・「のみ・only」がある → level:'info'（「カバーのみ」などを大きく見せる。長い商品名の最後に埋もれやすいため）
   言葉を増やすときは、下の WORDS だけ直せば両方のアプリに反映されます */
(function (root) {
  const WORDS = {
    a:    /カバー|cover/i,                         // 付属品の側
    b:    /枕|本体|セット|\bpillow\b|\bset\b/i,     // 本体の側
    only: /のみ|\bonly\b/i                          // これがあれば、どちらか書いてある
  };
  function check(name) {
    const s = String(name || '').normalize('NFKC');
    if (!s || !WORDS.a.test(s) || !WORDS.b.test(s)) return null;
    if (WORDS.only.test(s)) {
      const what = /本体\s*のみ|本体\s*only/i.test(s) ? '本体のみ'
        : /(カバー|ケース)\s*のみ|cover\s*only/i.test(s) ? 'カバーのみ'
        : (s.match(/(\S{1,8}?)\s*のみ/) || [])[0] || 'only';
      return {
        level: 'info',
        label: '中身：' + what,
        msg: '商品名に「' + what + '」とあります。画像にほかの物が写っていても、入れるのは「' + what + '」だけです'
      };
    }
    return {
      level: 'warn',
      label: '要確認：カバー／本体',
      msg: '商品名に「カバー」と「枕・本体・セット」の両方があります。画像だけで判断せず、カバーだけか本体か（セットか）を確かめてから入れてください'
    };
  }
  root.ItemCaution = { check, WORDS };
})(typeof window !== 'undefined' ? window : globalThis);
