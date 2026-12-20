/**
 * Claude推敲用QAドキュメント作成（コックピット chat-reply.html から呼ぶ）
 *
 * 【デプロイ方法】gotakuyabo@gmail.com でログインして作業する
 *   1. https://script.google.com/ で「新しいプロジェクト」→ このファイルの中身を貼り付けて保存
 *   2. 「デプロイ」→「新しいデプロイ」→ 種類「ウェブアプリ」
 *        次のユーザーとして実行：自分（gotakuyabo@gmail.com）
 *        アクセスできるユーザー：全員
 *   3. 権限の確認を許可（Googleドキュメント・ドライブ・外部サービスへの接続）
 *   4. 表示された「ウェブアプリのURL（…/exec）」を chat-reply.html の QA_DOC_GAS_URL に貼る
 *
 * 【安全のしくみ】
 *   合言葉はこのスクリプトに書かない。届いた合言葉をコックピットのサーバー（Cloud Functions）の
 *   ping で確認し、正しいときだけドキュメントを作る。
 */

// コックピットのサーバー（合言葉の確認に使う）
var COCKPIT_API_URL = 'https://asia-northeast1-souko-2de57.cloudfunctions.net/api';
// ドキュメントを入れるフォルダ（マイドライブ直下。なければ自動で作る）
var FOLDER_NAME = 'Claude推敲用QA';
// true：リンクを知っている人は編集できる（別のGoogleアカウントのスマホ・Claudeからも開いて直せる）
// false：gotakuyabo@gmail.com だけが開ける
var SHARE_WITH_LINK = true;

function doGet() {
  return json_({ ok: true, message: 'Claude推敲用QAドキュメント作成' });
}

function doPost(e) {
  try {
    var p = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (!checkSecret_(p.secret)) return json_({ ok: false, error: '合言葉が違います' });

    var roomName = String(p.roomName || 'ルーム').slice(0, 60);
    var body = String(p.text || '').slice(0, 50000);
    if (!body.trim()) return json_({ ok: false, error: '本文がありません' });

    var now = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyyMMdd-HHmm');
    var doc = DocumentApp.create('推敲QA_' + roomName + '_' + now);
    writeBody_(doc.getBody(), body);
    doc.saveAndClose();

    var file = DriveApp.getFileById(doc.getId());
    file.moveTo(getFolder_());
    if (SHARE_WITH_LINK) file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.EDIT);

    return json_({ ok: true, url: doc.getUrl(), id: doc.getId() });
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err) });
  }
}

// 合言葉をコックピットのサーバーで確認（正しい合言葉は10分間おぼえておく）
function checkSecret_(secret) {
  secret = String(secret || '');
  if (!secret) return false;
  var cache = CacheService.getScriptCache();
  var hash = Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, secret));
  if (cache.get('ok_' + hash)) return true;
  var res = UrlFetchApp.fetch(COCKPIT_API_URL, {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify({ action: 'ping', secret: secret }),
    muteHttpExceptions: true
  });
  var ok = false;
  try { ok = JSON.parse(res.getContentText()).status === 'success'; } catch (e) {}
  if (ok) cache.put('ok_' + hash, '1', 600);
  return ok;
}

// 「# 」「## 」で始まる行は見出しにする。それ以外はそのまま段落
function writeBody_(b, text) {
  b.clear();
  var lines = text.split('\n');
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];
    var para;
    if (/^## /.test(line)) {
      para = b.appendParagraph(line.slice(3)).setHeading(DocumentApp.ParagraphHeading.HEADING2);
    } else if (/^# /.test(line)) {
      para = b.appendParagraph(line.slice(2)).setHeading(DocumentApp.ParagraphHeading.HEADING1);
    } else {
      para = b.appendParagraph(line).setHeading(DocumentApp.ParagraphHeading.NORMAL);
    }
  }
  // clear() 後に残る先頭の空段落を消す
  if (b.getNumChildren() > 1 && b.getChild(0).asText().getText() === '') b.removeChild(b.getChild(0));
}

function getFolder_() {
  var it = DriveApp.getRootFolder().getFoldersByName(FOLDER_NAME);
  return it.hasNext() ? it.next() : DriveApp.getRootFolder().createFolder(FOLDER_NAME);
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
