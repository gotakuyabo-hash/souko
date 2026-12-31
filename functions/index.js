const { onDocumentWritten } = require("firebase-functions/v2/firestore");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { onRequest, onCall, HttpsError } = require("firebase-functions/v2/https");
const { logger } = require("firebase-functions");
const { defineSecret } = require("firebase-functions/params");
const admin = require("firebase-admin");
const crypto = require("crypto");

if (!admin.apps.length) {
    admin.initializeApp();
}

async function requireAppUser(req, res) {
    const h = String(req.get('Authorization') || "").match(/^Bearer\s+(.+)$/i);
    const token = (h && h[1]) || (req.body && typeof req.body === "object" && req.body.idToken) || (req.query && req.query.idToken) || "";
    let email = "";
    try {
        if (!token) throw new Error("no token");
        const decoded = await admin.auth().verifyIdToken(String(token));
        if (decoded.cockpit === true) {
            if (SHOP_EDIT_ALLOWED_EMAILS.length || SHOP_EDIT_ALLOWED_DOMAINS.length) {
                res.status(403).json({ success: false, error: "合言葉ログインではzaicoを使えません。Googleでログインし直してください" });
                return null;
            }
            return "合言葉ログイン:" + String(decoded.uid || "");
        }
        email = String(decoded.email || "").toLowerCase();
        if (!email || decoded.email_verified === false) throw new Error("no email");
    } catch (e) {
        res.status(401).json({ success: false, error: "ログインを確認できませんでした。画面を読み込み直して、ログインし直してください" });
        return null;
    }
    const okEmail = SHOP_EDIT_ALLOWED_EMAILS.map(x => x.toLowerCase()).includes(email);
    const okDomain = SHOP_EDIT_ALLOWED_DOMAINS.some(d => email.endsWith("@" + d.toLowerCase()));
    if ((SHOP_EDIT_ALLOWED_EMAILS.length || SHOP_EDIT_ALLOWED_DOMAINS.length) && !okEmail && !okDomain) {
        res.status(403).json({ success: false, error: `${email} にはzaicoを使う許可がありません` });
        return null;
    }
    return email;
}

const COMPANY_ID = "220891";
const zaicoApiTokenSecret = defineSecret("ZAICO_API_TOKEN");
const slackWebhookUrlSecret = defineSecret("SLACK_WEBHOOK_URL");

const shopeemateUserSecret = defineSecret("SHOPEEMATE_USER");
const shopeematePassSecret = defineSecret("SHOPEEMATE_PASS");
const mercariUserSecret = defineSecret("MERCARI_USER");
const yahooAppIdSecret = defineSecret("YAHOO_APPID");
const teishaAllowedEmailsSecret = defineSecret("TEISHA_ALLOWED_EMAILS");

// Robot-inのログイン情報（JSON）：[{"name":"ロジ","url":"https://ri○○.robot-in.com/paas/admin/","user":"…","pass":"…"}, …]
const robotinAccountsSecret = defineSecret("ROBOTIN_ACCOUNTS");

const SHUKKA_SECRETS = [
    shopeemateUserSecret,
    shopeematePassSecret,
    mercariUserSecret,
    yahooAppIdSecret,
    teishaAllowedEmailsSecret
];

const COOLDOWN_TIME_MS = 15 * 60 * 1000;
const COOLDOWN_COLLECTION = "notification_cooldowns";

async function canSendNotification(uniqueKey) {
    const db = admin.firestore();
    const ref = db.collection(COOLDOWN_COLLECTION).doc(uniqueKey);

    try {
        return await db.runTransaction(async (tx) => {
            const snap = await tx.get(ref);
            const now = Date.now();
            const lastSentAt = snap.exists ? (snap.data().lastSentAt || 0) : 0;

            if (now - lastSentAt < COOLDOWN_TIME_MS) {
                return false;
            }

            tx.set(ref, {
                lastSentAt: now,
                updatedAt: admin.firestore.FieldValue.serverTimestamp()
            });
            return true;
        });
    } catch (error) {
        logger.error(`クールダウン判定でエラーが発生しました (${uniqueKey}):`, error);
        return true;
    }
}

async function sendSlackNotification(text, webhookUrl, actionUrl = null, actionButtonText = "アプリを開く") {
    try {
        if (!webhookUrl) {
            logger.error("❌ SLACK_WEBHOOK_URL が設定されていません。");
            return;
        }

        const messageWithMention = `<!channel>\n` + text;

        const blocks = [
            {
                "type": "section",
                "text": {
                    "type": "mrkdwn",
                    "text": messageWithMention
                }
            }
        ];

        if (actionUrl) {
            blocks.push({
                "type": "actions",
                "elements": [
                    {
                        "type": "button",
                        "text": {
                            "type": "plain_text",
                            "text": actionButtonText,
                            "emoji": true
                        },
                        "url": actionUrl
                    }
                ]
            });
        }

        const payload = {
            blocks: blocks
        };

        const res = await fetch(webhookUrl, {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify(payload),
        });

        if (!res.ok) {
            const errText = await res.text();
            logger.error("❌ Slack Webhook エラー:", errText);
        } else {
            logger.info("✅ Slack通知の送信に成功しました！");
        }
    } catch (error) {
        logger.error("Slack通知の送信に失敗しました:", error);
    }
}

exports.notifySharedNotes = onDocumentWritten(
    { document: "shared_notes/{docId}", region: "asia-northeast1", secrets: [slackWebhookUrlSecret] },
    async (event) => {
        const snap = event.data;
        if (!snap || !snap.after.exists) return;
        const docId = event.params.docId;
        const data = snap.after.data();

        if (snap.before.exists) {
            const before = snap.before.data();
            const isSame =
                (before.title || "") === (data.title || "") &&
                (before.name || "") === (data.name || "") &&
                (before.category || "") === (data.category || "") &&
                (before.content || "") === (data.content || "");
            if (isSame) {
                logger.info(`共有ノート ${docId} は内容に変更がないため通知をスキップしました。`);
                return;
            }
        }

        const title = data.title || data.name || "無題";
        const category = data.category || "未分類";
        const content = data.content ? (data.content.length > 50 ? data.content.substring(0, 50) + "..." : data.content) : "内容なし";

        let messageText = `📝 *共有ノートが更新されました！*\n>・ *タイトル:* ${title}\n>・ *カテゴリ:* ${category}\n>・ *内容:* ${content}\n>・ *ID:* ${docId}`;
        await sendSlackNotification(messageText, slackWebhookUrlSecret.value(), "https://souko-2de57.web.app/notes.html", "ノートを開く");
    }
);

exports.notifyStaffRequests = onDocumentWritten(
    { document: "staff_requests/{docId}", region: "asia-northeast1", secrets: [slackWebhookUrlSecret] },
    async (event) => {
        const snap = event.data;
        if (!snap || !snap.after.exists) return;
        if (snap.before.exists) return;

        const docId = event.params.docId;
        const data = snap.after.data();

        const messageText = `🆕 *スタッフから新しい依頼が届きました！*\n>・ *依頼者:* ${data.from || "スタッフ"}\n>・ *宛先:* ${data.to || "未設定"}\n>・ *内容:* ${data.task || "内容なし"}\n>・ *ID:* ${docId}`;
        await sendSlackNotification(messageText, slackWebhookUrlSecret.value(), "https://souko-2de57.web.app/notes.html?tab=staff", "依頼を確認する");
    }
);

exports.notifyWarehouseReports = onDocumentWritten(
    { document: "warehouse_reports/{dateId}", region: "asia-northeast1", secrets: [slackWebhookUrlSecret] },
    async (event) => {
        logger.info(`日次報告チェックリストのSlack通知は停止中です: ${event.params.dateId}`);
        return;
    }
);

exports.checkUnorderedMaterials = onSchedule(
    {
        schedule: "0 12,15 * * *",
        timeZone: "Asia/Tokyo",
        region: "asia-northeast1",
        secrets: [slackWebhookUrlSecret]
    },
    async (event) => {
        const db = admin.firestore();

        try {
            const snapshot = await db.collection("material_orders")
                .where("status", "==", "未発注")
                .get();

            if (snapshot.empty) {
                logger.info("未発注の資材はありません。");
                return;
            }

            let messageText = `📦 *【定期通知】未発注の資材一覧*\n`;
            let hasUnordered = false;

            snapshot.forEach(doc => {
                const data = doc.data();
                const items = data.itemsData || [];

                items.forEach(item => {
                    if (item.status === "未発注") {
                        hasUnordered = true;
                        const itemName = item.name || item.itemName || item.title || "品名不明";
                        const quantity = item.qty || item.quantity || "数量不明";
                        messageText += `>・ *${itemName}* （数量: ${quantity}） [ID: ${doc.id}]\n`;
                    }
                });
            });

            if (!hasUnordered) {
                logger.info("未発注の資材はありません。");
                return;
            }

            await sendSlackNotification(messageText, slackWebhookUrlSecret.value(), "https://souko-2de57.web.app/material.html", "資材発注を確認する");
            logger.info("未発注資材の定期通知を送信しました。");
        } catch (error) {
            logger.error("未発注資材の定期チェックでエラーが発生しました:", error);
        }
    }
);

exports.reportTotalShukkaCounts = onSchedule(
    {
        schedule: "0 12,15,17 * * *",
        timeZone: "Asia/Tokyo",
        region: "asia-northeast1",
        secrets: [slackWebhookUrlSecret]
    },
    async (event) => {
        const db = admin.firestore();

        try {
            const todayStr = new Date().toLocaleDateString('ja-JP', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit' }).replace(/\//g, '-');
            const docRef = db.collection("shukka_records").doc(todayStr);
            const docSnap = await docRef.get();

            if (!docSnap.exists) {
                logger.info(`本日の出荷件数データ (${todayStr}) はまだ存在しません。`);
                return;
            }

            const data = docSnap.data();
            let totalCount = 0;
            Object.values(data).forEach(val => {
                const num = parseInt(val, 10);
                if (!isNaN(num)) totalCount += num;
            });

            let messageText = `📊 *【定期通知】本日の総出荷件数*\n>・ *対象日:* ${todayStr}\n>・ *総合計:* ${totalCount.toLocaleString()} 件`;

            await sendSlackNotification(messageText, slackWebhookUrlSecret.value(), "https://souko-2de57.web.app/checklist.html", "出荷集計を開く");
            logger.info("総出荷件数の定期通知を送信しました。");
        } catch (error) {
            logger.error("総出荷件数の定期通知でエラーが発生しました:", error);
        }
    }
);

exports.checkDailyIncompleteTasks = onSchedule(
    {
        schedule: "30 17 * * *",
        timeZone: "Asia/Tokyo",
        region: "asia-northeast1",
        secrets: [slackWebhookUrlSecret]
    },
    async (event) => {
        const db = admin.firestore();

        try {
            const todayStr = new Date().toLocaleDateString('ja-JP', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit' }).replace(/\//g, '-');
            const docRef = db.collection("warehouse_reports").doc(todayStr);
            const docSnap = await docRef.get();

            if (!docSnap.exists) {
                logger.info("本日の日次報告データがまだ存在しません。");
                return;
            }

            const data = docSnap.data();
            const sections = data.sections || {};
            let uncheckedItems = [];

            for (const sectionKey of Object.keys(sections)) {
                const items = sections[sectionKey] || [];
                items.forEach(item => {
                    if (item.type === "checkbox" && item.checked === false) {
                        uncheckedItems.push(item.title || "無題のチェック項目");
                    }
                });
            }

            if (uncheckedItems.length === 0) {
                logger.info("未完了の項目はありません。");
                return;
            }

            let messageText = `⏰ *定時になりましたが、以下のチェックが未完了です！* (${todayStr})\n`;
            uncheckedItems.forEach(title => {
                messageText += `>・ ${title}\n`;
            });

            await sendSlackNotification(messageText, slackWebhookUrlSecret.value(), "https://souko-2de57.web.app/checklist.html", "チェックリストを開く");
            logger.info("定時チェックのSlack通知を送信しました。");
        } catch (error) {
            logger.error("定時チェックの処理でエラーが発生しました:", error);
        }
    }
);

exports.apiCreateZaicoShipment = onRequest(
    { region: "asia-northeast1", timeoutSeconds: 300, secrets: [zaicoApiTokenSecret] },
    async (req, res) => {
        const ZAICO_API_TOKEN = zaicoApiTokenSecret.value();
        res.set('Access-Control-Allow-Origin', '*');
        res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');

        if (req.method === 'OPTIONS') {
            res.status(204).send('');
            return;
        }
        const caller = await requireAppUser(req, res);
        if (!caller) return;

        try {
            const items = req.body.items;
            const customerName = req.body.customerName || "受注一括出荷";

            if (!items || !Array.isArray(items) || items.length === 0) {
                res.status(400).json({ success: false, error: "Invalid items data" });
                return;
            }

            const codeToInventoryIdMap = new Map();
            const zaicoHeaders = { "Authorization": `Bearer ${ZAICO_API_TOKEN}` };

            const withId = [];
            const seen = new Set();
            for (const item of items) {
                const bc = String(item.barcode).trim();
                const id = String(item.inventoryId || "").trim();
                if (id && bc && !seen.has(bc)) { seen.add(bc); withId.push({ bc, id }); }
            }
            let idHits = 0;
            const CONCURRENCY = 5;
            for (let i = 0; i < withId.length; i += CONCURRENCY) {
                await Promise.all(withId.slice(i, i + CONCURRENCY).map(async ({ bc, id }) => {
                    try {
                        const r = await fetch(`https://web.zaico.co.jp/api/v2/orgs/companies/${COMPANY_ID}/inventories/${encodeURIComponent(id)}.json`, { method: "GET", headers: zaicoHeaders });
                        if (!r.ok) return;
                        const d = await r.json();
                        const inv = d.inventory || d.data || d;
                        const invCode = String(inv.code || inv.inventory_code || "").trim();
                        if (invCode === bc) { codeToInventoryIdMap.set(bc, inv.id || inv.inventory_id || id); idHits++; }
                    } catch (e) {
                        logger.warn(`inventory_id ${id} の確認に失敗しました。一覧から探します。`, e.message);
                    }
                }));
            }

            const targetBarcodes = new Set(items.map(item => String(item.barcode).trim()).filter(bc => !codeToInventoryIdMap.has(bc)));
            logger.info(`出荷対象 ${items.length} 件：IDで確認 ${idHits} 件／一覧から探す ${targetBarcodes.size} 件`);
            let foundInScan = 0;

            let page = 1;
            let hasMore = targetBarcodes.size > 0;
            const perPage = 100;
            const MAX_PAGES = 1000;

            while (hasMore && foundInScan < targetBarcodes.size) {
                const url = `https://web.zaico.co.jp/api/v2/orgs/companies/${COMPANY_ID}/inventories.json?page=${page}&per_page=${perPage}`;
                const inventoriesRes = await fetch(url, { method: "GET", headers: zaicoHeaders });

                if (!inventoriesRes.ok) {
                    const errText = await inventoriesRes.text();
                    throw new Error(`zaico在庫の検索に失敗しました (page ${page}): ${errText}`);
                }

                const inventoriesData = await inventoriesRes.json();
                const inventoryList = inventoriesData.inventories || inventoriesData.data || [];

                if (inventoryList.length === 0) {
                    hasMore = false;
                    break;
                }

                for (const inv of inventoryList) {
                    const invCode = String(inv.code || inv.inventory_code || "").trim();
                    if (targetBarcodes.has(invCode) && !codeToInventoryIdMap.has(invCode)) {
                        codeToInventoryIdMap.set(invCode, inv.id || inv.inventory_id);
                        foundInScan++;
                    }
                }

                if (inventoryList.length < perPage || page >= MAX_PAGES) {
                    if (page >= MAX_PAGES) {
                        logger.warn(`在庫検索が安全上限 (${MAX_PAGES}ページ) に達しました。`);
                    }
                    hasMore = false;
                } else {
                    page++;
                }
            }

            const jstToday = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' });
            const reqDate = String(req.body.estimatedDeliveryDate || '').trim();
            const scheduledDate = /^\d{4}-\d{2}-\d{2}$/.test(reqDate) ? reqDate : jstToday;

            const deliveries = [];
            const missingBarcodes = [];

            for (const item of items) {
                const bc = String(item.barcode).trim();
                const inventoryId = codeToInventoryIdMap.get(bc);

                if (inventoryId) {
                    deliveries.push({
                        inventory_id: String(inventoryId),
                        quantity: String(item.pickCount),
                        estimated_delivery_date: scheduledDate
                    });
                } else {
                    missingBarcodes.push(bc);
                }
            }

            if (deliveries.length === 0) {
                res.status(400).json({
                    success: false,
                    error: "zaico側に対応する在庫ID（inventory_id）が見つかりませんでした。バーコードを確認してください。",
                    missingBarcodes: missingBarcodes
                });
                return;
            }

            const slipNum = "SLIP-" + Date.now();

            const todayStr = new Date().toLocaleDateString('ja-JP', {
                timeZone: 'Asia/Tokyo',
                year: 'numeric',
                month: '2-digit',
                day: '2-digit'
            }).replace(/\//g, '-');

            const zaicoPayload = {
                num: slipNum,
                customer_name: customerName,
                status: "before_delivery",
                delivery_date: todayStr,
                date_of_issue: todayStr,
                deliveries: deliveries
            };

            const zaicoRes = await fetch(`https://web.zaico.co.jp/api/v2/orgs/companies/${COMPANY_ID}/packing_slips.json`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "Authorization": `Bearer ${ZAICO_API_TOKEN}`
                },
                body: JSON.stringify(zaicoPayload)
            });

            const zaicoData = await zaicoRes.json();

            if (!zaicoRes.ok) {
                logger.error("zaico v2 API エラーレスポンス:", zaicoData);
                res.status(500).json({ success: false, error: "zaico API Error: " + JSON.stringify(zaicoData) });
                return;
            }

            logger.info("zaico v2 出庫登録成功:", zaicoData);
            res.json({
                success: true,
                slipNum: slipNum,
                packingSlipId: String(zaicoData.data_id || zaicoData.id || (zaicoData.packing_slip && zaicoData.packing_slip.id) || (zaicoData.data && zaicoData.data.id) || ""),
                count: deliveries.length,
                missingCount: missingBarcodes.length,
                missingBarcodes: missingBarcodes,
                inventoryIds: Object.fromEntries(codeToInventoryIdMap),
                zaicoResponse: zaicoData
            });

        } catch (error) {
            logger.error("zaico出庫指示の送信でエラーが発生しました:", error);
            res.status(500).json({ success: false, error: error.message });
        }
    }
);

const pickText = (v) => {
    if (v === null || v === undefined) return "";
    if (typeof v === "object") return String(v.name || v.title || "");
    return String(v);
};

const pickImage = (inv) => {
    const cands = [inv.item_image, inv.image, inv.inventory_image, inv.photo, inv.image_url, inv.item_image_url,
                   Array.isArray(inv.images) ? inv.images[0] : null, Array.isArray(inv.item_images) ? inv.item_images[0] : null];
    for (const c of cands) {
        if (!c) continue;
        const u = typeof c === "string" ? c : (c.url || c.original || c.large || c.medium || c.thumb || "");
        if (typeof u === "string" && /^https?:\/\//.test(u)) return u;
    }
    return "";
};

exports.apiListZaicoInventories = onRequest(
    { region: "asia-northeast1", timeoutSeconds: 120, memory: "512MiB", secrets: [zaicoApiTokenSecret] },
    async (req, res) => {
        res.set('Access-Control-Allow-Origin', '*');
        res.set('Access-Control-Allow-Methods', 'GET, OPTIONS');
        res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
        if (req.method === 'OPTIONS') {
            res.status(204).send('');
            return;
        }
        if (!(await requireAppUser(req, res))) return;

        try {
            const ZAICO_API_TOKEN = zaicoApiTokenSecret.value();
            const perPage = 100;
            const startPage = Math.max(1, parseInt(req.query.page, 10) || 1);
            const pagesPerCall = Math.min(20, Math.max(1, parseInt(req.query.pages, 10) || 10));
            const items = [];
            let nextPage = null;
            let fields = null;

            for (let page = startPage; page < startPage + pagesPerCall; page++) {
                const url = `https://web.zaico.co.jp/api/v2/orgs/companies/${COMPANY_ID}/inventories.json?page=${page}&per_page=${perPage}`;
                const r = await fetch(url, { method: "GET", headers: { "Authorization": `Bearer ${ZAICO_API_TOKEN}` } });
                if (!r.ok) {
                    const errText = await r.text();
                    throw new Error(`zaico在庫一覧の取得に失敗しました (page ${page}, ${r.status}): ${errText.slice(0, 300)}`);
                }
                const data = await r.json();
                const list = data.inventories || data.data || [];

                for (const inv of list) {
                    items.push({
                        id: inv.id || inv.inventory_id,
                        title: pickText(inv.title || inv.name),
                        code: String(inv.code || inv.inventory_code || "").trim(),
                        place: pickText(inv.place || inv.location),
                        quantity: inv.quantity ?? inv.logical_quantity ?? "",
                        unit: pickText(inv.unit),
                        category: pickText(inv.category),
                        user_group: inv.user_group ?? inv.group ?? inv.user_groups ?? inv.groups ?? null,
                        optional_attributes: inv.optional_attributes ?? inv.optional_attribute_values ?? inv.custom_fields ?? null,
                        item_image: { url: pickImage(inv) }
                    });
                    if (!fields) fields = Object.keys(inv);
                }
                if (list.length < perPage) { nextPage = null; break; }
                nextPage = page + 1;
            }

            res.json({ success: true, page: startPage, nextPage, count: items.length, fields, items });
        } catch (error) {
            logger.error("zaico在庫一覧の取得でエラーが発生しました:", error);
            res.status(500).json({ success: false, error: error.message });
        }
    }
);

const ZAICO_DELETED_COL = "zaico_deleted_inventories";
const SHOP_ATTR_NAME = "ショップ名";
const SHOP_EDIT_ALLOWED_EMAILS = [];
const SHOP_EDIT_ALLOWED_DOMAINS = [];

const attrName = (a) => String((a && (a.name ?? a.title ?? a.label ?? a.optional_attribute_name ?? a.key)) || "").trim();
const attrValue = (a) => {
    const v = a && (a.value ?? a.val ?? a.content ?? a.text);
    return v === null || v === undefined ? "" : String(typeof v === "object" ? (v.name ?? v.value ?? "") : v).trim();
};
function readShop(inv) {
    const a = inv.optional_attributes ?? inv.optional_attribute_values ?? inv.custom_fields;
    if (Array.isArray(a)) { const f = a.find(x => attrName(x) === SHOP_ATTR_NAME); return f ? attrValue(f) : ""; }
    if (a && typeof a === "object") return String(a[SHOP_ATTR_NAME] ?? "").trim();
    return "";
}
const zaicoErrJa = (t) => /stocktaking/i.test(String(t)) ? "zaicoで棚卸の最中のため、変更・削除できません。zaicoで棚卸を終えてから、もう一度お試しください" : "";
const readCode = (inv) => String(inv.code ?? inv.inventory_code ?? "").trim();
const ZAICO_CODE_LOG_COL = "zaico_code_changes";

async function fixProductMasters(oldCode, newCode, inventoryId, oldShared) {
    const db = admin.firestore();
    const col = db.collection("product_masters");
    const touched = new Map();
    const mine = (bc, zid) => !!oldCode && bc === oldCode && (!oldShared || String(zid || "") === String(inventoryId));
    const singles = [];
    if (oldCode) (await col.where("barcode", "==", oldCode).get()).forEach(d => singles.push(d));
    singles.forEach(d => {
        const m = d.data();
        if (m.isSet) return;
        if (!mine(String(m.barcode || "").trim(), m.zaicoItemId)) return;
        touched.set(d.id, { ref: d.ref, data: { barcode: newCode, zaicoItemId: String(inventoryId) }, sku: d.id });
    });
    let sets = 0;
    (await col.where("isSet", "==", true).get()).forEach(d => {
        const m = d.data();
        if (!Array.isArray(m.components)) return;
        let hit = false;
        const comps = m.components.map(c => {
            const bc = String(c && c.barcode || "").trim();
            if (!mine(bc, c && c.zaicoItemId) || bc === newCode) return c;
            hit = true;
            return Object.assign({}, c, { barcode: newCode, zaicoItemId: String(inventoryId) });
        });
        if (hit) { touched.set(d.id, { ref: d.ref, data: { components: comps }, sku: d.id, isSet: true }); sets++; }
    });
    const list = [...touched.values()];
    for (let i = 0; i < list.length; i += 400) {
        const batch = db.batch();
        list.slice(i, i + 400).forEach(t => batch.set(t.ref, Object.assign({}, t.data, { updatedAt: admin.firestore.FieldValue.serverTimestamp(), updatedBy: "zaicoバーコード変更" }), { merge: true }));
        await batch.commit();
    }
    return { skus: list.filter(t => !t.isSet).map(t => t.sku), sets: list.filter(t => t.isSet).map(t => t.sku) };
}
const readQty = (inv) => { const n = Number(inv.quantity ?? inv.logical_quantity); return isNaN(n) ? null : n; };

exports.apiUpdateZaicoShop = onRequest(
    { region: "asia-northeast1", timeoutSeconds: 60, secrets: [zaicoApiTokenSecret] },
    async (req, res) => {
        res.set('Access-Control-Allow-Origin', '*');
        res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
        res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
        if (req.method === 'OPTIONS') { res.status(204).send(''); return; }
        if (req.method !== 'POST') { res.status(405).json({ success: false, error: "POSTで送ってください" }); return; }

        let email = "";
        try {
            const m = String(req.get('Authorization') || "").match(/^Bearer\s+(.+)$/i);
            if (!m) throw new Error("no token");
            const decoded = await admin.auth().verifyIdToken(m[1]);
            email = String(decoded.email || "").toLowerCase();
            if (!email || decoded.email_verified === false) throw new Error("no email");
        } catch (e) {
            res.status(401).json({ success: false, error: "ログインを確認できませんでした。ログインし直してください" });
            return;
        }
        const okEmail = SHOP_EDIT_ALLOWED_EMAILS.map(x => x.toLowerCase()).includes(email);
        const okDomain = SHOP_EDIT_ALLOWED_DOMAINS.some(d => email.endsWith("@" + d.toLowerCase()));
        if ((SHOP_EDIT_ALLOWED_EMAILS.length || SHOP_EDIT_ALLOWED_DOMAINS.length) && !okEmail && !okDomain) {
            res.status(403).json({ success: false, error: `${email} にはzaicoの商品を変更する許可がありません` });
            return;
        }

        try {
            const b = req.body || {};
            const id = String(b.inventoryId || "").trim();
            if (!/^\d+$/.test(id)) { res.status(400).json({ success: false, error: "在庫IDがありません" }); return; }
            const wantDelete = b.delete === true;
            const wantShop = Object.prototype.hasOwnProperty.call(b, "shop");
            const wantQty = Object.prototype.hasOwnProperty.call(b, "quantity");
            const wantCode = Object.prototype.hasOwnProperty.call(b, "code");
            const code = wantCode ? String(b.code || "").trim() : "";
            if (wantCode && !code) { res.status(400).json({ success: false, error: "バーコードを空欄にはできません" }); return; }
            if (code.length > 100) { res.status(400).json({ success: false, error: "バーコードが長すぎます" }); return; }
            if (!wantDelete && !wantShop && !wantQty && !wantCode) { res.status(400).json({ success: false, error: "変更する項目がありません" }); return; }
            const shop = wantShop ? String(b.shop || "").trim() : "";
            if (shop.length > 100) { res.status(400).json({ success: false, error: "ショップ名が長すぎます" }); return; }
            const qty = wantQty ? Number(b.quantity) : null;
            if (wantQty && (!isFinite(qty) || qty < 0)) { res.status(400).json({ success: false, error: "在庫数は0以上の数で入れてください" }); return; }

            const ZAICO_API_TOKEN = zaicoApiTokenSecret.value();
            const url = `https://web.zaico.co.jp/api/v2/orgs/companies/${COMPANY_ID}/inventories/${encodeURIComponent(id)}.json`;
            const headers = { "Authorization": `Bearer ${ZAICO_API_TOKEN}`, "Content-Type": "application/json" };
            const getInv = async () => {
                const r = await fetch(url, { method: "GET", headers });
                const t = await r.text();
                if (!r.ok) throw new Error(`zaicoの商品を読めませんでした (${r.status}): ${t.slice(0, 300)}`);
                const d = JSON.parse(t);
                return d.inventory || d.data || d;
            };

            const inv = await getInv();
            const beforeShop = readShop(inv), beforeQty = readQty(inv), beforeCode = readCode(inv);

            if (wantDelete) {
                const expect = b.expectQuantity;
                if (expect !== undefined && expect !== null && expect !== "" && Number(expect) !== beforeQty) {
                    res.status(409).json({ success: false, conflict: true, inventoryId: id, currentQuantity: beforeQty,
                        error: `zaicoの在庫数が ${expect} から ${beforeQty} に変わっています（その間に入出庫がありました）。内容を確かめてから、もう一度削除してください` });
                    return;
                }
                const db = admin.firestore();
                const logRef = db.collection(ZAICO_DELETED_COL).doc();
                await logRef.set({
                    inventoryId: id, title: String(inv.title || inv.name || ""), code: String(inv.code || inv.inventory_code || ""),
                    shop: beforeShop, quantity: beforeQty, unit: String(inv.unit || ""), place: String(inv.place || ""),
                    raw: JSON.parse(JSON.stringify(inv)), deletedBy: email, deletedAt: admin.firestore.FieldValue.serverTimestamp(), status: "deleting"
                });
                const dr = await fetch(url, { method: "DELETE", headers });
                const dt = await dr.text();
                if (!dr.ok && dr.status !== 404) {
                    await logRef.update({ status: "failed", error: dt.slice(0, 500) });
                    throw new Error(zaicoErrJa(dt) || `zaicoで削除できませんでした (${dr.status}): ${dt.slice(0, 300)}`);
                }
                const chk = await fetch(url, { method: "GET", headers });
                const gone = chk.status === 404;
                await logRef.update({ status: gone ? "deleted" : "unconfirmed" });
                logger.info(`zaico商品を削除 ${id}「${inv.title || ""}」（在庫${beforeQty}）by ${email}（確認${gone ? "OK" : "NG"}）`);
                if (!gone) {
                    res.status(500).json({ success: false, inventoryId: id, error: "zaicoは削除を受け付けましたが、まだ商品が残っています。zaicoの画面で確認してください" });
                    return;
                }
                await writeInvPatch(id, null, email);
                res.json({ success: true, deleted: true, inventoryId: id, backupId: logRef.id });
                return;
            }
            const payload = {};
            if (wantQty && beforeQty !== qty) {
                if (b.expectQuantity !== undefined && b.expectQuantity !== null && b.expectQuantity !== "" && Number(b.expectQuantity) !== beforeQty) {
                    res.status(409).json({ success: false, conflict: true, inventoryId: id, currentQuantity: beforeQty,
                        error: `zaicoの在庫数が ${b.expectQuantity} から ${beforeQty} に変わっています（その間に入出庫がありました）。読み直してから、もう一度入れてください` });
                    return;
                }
                payload.quantity = String(qty);
            }
            if (wantCode && beforeCode !== code) {
                if (b.expectCode !== undefined && b.expectCode !== null && String(b.expectCode).trim() !== beforeCode) {
                    res.status(409).json({ success: false, conflict: true, inventoryId: id, currentQuantity: beforeQty, currentCode: beforeCode,
                        error: `zaicoのバーコードが「${b.expectCode}」から「${beforeCode}」に変わっています。読み直してから、もう一度入れてください` });
                    return;
                }
                payload.code = code;
            }
            if (wantShop && beforeShop !== shop) {
                const cur = inv.optional_attributes ?? inv.optional_attribute_values ?? null;
                const attrs = {};
                if (Array.isArray(cur)) cur.forEach(a => { const k = attrName(a); if (k) attrs[k] = attrValue(a); });
                else if (cur && typeof cur === "object") Object.keys(cur).forEach(k => { const v = cur[k]; attrs[k] = v === null || v === undefined ? "" : String(typeof v === "object" ? (v.value ?? v.name ?? "") : v); });
                attrs[SHOP_ATTR_NAME] = shop;
                payload.optional_attributes = attrs;
            }
            if (!Object.keys(payload).length) {
                res.json({ success: true, verified: true, unchanged: true, inventoryId: id, shop: beforeShop, quantity: beforeQty });
                return;
            }

            const body = JSON.stringify(payload);
            let r = await fetch(url, { method: "PUT", headers, body });
            if (r.status === 404 || r.status === 405) r = await fetch(url, { method: "PATCH", headers, body });
            const rt = await r.text();
            if (!r.ok) throw new Error(zaicoErrJa(rt) || `zaicoで書き換えられませんでした (${r.status}): ${rt.slice(0, 300)}`);

            const afterInv = await getInv();
            const afterShop = readShop(afterInv), afterQty = readQty(afterInv), afterCode = readCode(afterInv);
            const ng = [];
            if (payload.code !== undefined && afterCode !== code) ng.push(`バーコードが「${afterCode}」のまま`);
            if (payload.optional_attributes && afterShop !== shop) ng.push(`ショップ名が「${afterShop}」のまま`);
            if (payload.quantity !== undefined && afterQty !== qty) ng.push(`在庫数が ${afterQty} のまま`);
            logger.info(`zaico商品を変更 ${id} by ${email}：` +
                (payload.optional_attributes ? `ショップ名「${beforeShop}」→「${shop}」 ` : "") +
                (payload.quantity !== undefined ? `在庫数 ${beforeQty}→${qty} ` : "") +
                (payload.code !== undefined ? `バーコード「${beforeCode}」→「${code}」 ` : "") + (ng.length ? "（確認NG：" + ng.join("・") + "）" : "（確認OK）"));
            if (ng.length) {
                res.status(500).json({ success: false, verified: false, inventoryId: id, shop: afterShop, quantity: afterQty,
                    error: `zaicoは受け付けましたが、${ng.join("・")}でした。送り方を調整する必要があります`, zaicoResponse: rt.slice(0, 500) });
                return;
            }
            await writeInvPatch(id, slimInv(afterInv), email);
            let masters = null, masterError = "";
            if (payload.code !== undefined) {
                try { masters = await fixProductMasters(beforeCode, code, id, b.oldCodeShared === true); }
                catch (e) { masterError = e.message; logger.error("商品マスタのバーコードを直せませんでした:", e); }
                try {
                    await admin.firestore().collection(ZAICO_CODE_LOG_COL).add({
                        inventoryId: id, title: String(inv.title || inv.name || ""), before: beforeCode, after: code,
                        masters: masters || null, masterError, by: email, at: admin.firestore.FieldValue.serverTimestamp()
                    });
                } catch (e) { logger.warn("バーコード変更の記録を残せませんでした:", e.message); }
            }
            res.json({ success: true, verified: true, inventoryId: id, before: { shop: beforeShop, quantity: beforeQty, code: beforeCode },
                shop: afterShop, quantity: afterQty, code: afterCode, masters, masterError });
        } catch (error) {
            logger.error("zaicoの商品変更でエラーが発生しました:", error);
            res.status(500).json({ success: false, error: error.message });
        }
    }
);

const ZINV_COL = "zaico_inventory_cache";
const ZINV_PART = 200000;
const zinvRef = () => admin.firestore().collection(ZINV_COL).doc("current");
function slimInv(inv) {
    return {
        id: String(inv.id || inv.inventory_id || ""), title: pickText(inv.title || inv.name),
        code: String(inv.code || inv.inventory_code || "").trim(), place: pickText(inv.place || inv.location),
        quantity: inv.quantity ?? inv.logical_quantity ?? "", unit: pickText(inv.unit), category: pickText(inv.category),
        shop: readShop(inv),
        img: pickImage(inv)
    };
}
async function syncZaicoInventory(by) {
    const token = zaicoApiTokenSecret.value();
    const start = Date.now();
    const items = [];
    for (let page = 1; page <= 1000; page++) {
        const url = `https://web.zaico.co.jp/api/v2/orgs/companies/${COMPANY_ID}/inventories.json?page=${page}&per_page=100`;
        const r = await fetch(url, { method: "GET", headers: { "Authorization": `Bearer ${token}` } });
        if (!r.ok) throw new Error(`zaico在庫一覧の取得に失敗しました (page ${page}, ${r.status}): ${(await r.text()).slice(0, 300)}`);
        const data = await r.json();
        const list = data.inventories || data.data || [];
        list.forEach(inv => items.push(slimInv(inv)));
        if (list.length < 100) break;
    }
    const json = JSON.stringify(items);
    const n = Math.max(1, Math.ceil(json.length / ZINV_PART));
    const db = admin.firestore(), ref = zinvRef();
    const h = require("crypto").createHash("md5").update(json).digest("base64");
    const metaSnap = await ref.get();
    const prev = metaSnap.exists ? metaSnap.data() : null;
    if (prev && prev.h === h) {
        logger.info(`zaico在庫に変化なし：${items.length}件（書き込みなし）by ${by || ""}`);
        return { count: items.length, v: prev.v, unchanged: true };
    }
    const batch = db.batch();
    for (let i = 0; i < n; i++) batch.set(ref.collection("parts").doc("p" + i), { v: start, i, s: json.slice(i * ZINV_PART, (i + 1) * ZINV_PART) });
    const prevParts = prev ? Number(prev.parts || 0) : n + 10;
    for (let i = n; i < prevParts; i++) batch.delete(ref.collection("parts").doc("p" + i));
    batch.set(ref, { v: start, h, parts: n, count: items.length, at: new Date().toISOString(), by: by || "" });
    await batch.commit();
    const old = await ref.collection("patches").where("at", "<=", start).get();
    for (let i = 0; i < old.docs.length; i += 400) {
        const b = db.batch();
        old.docs.slice(i, i + 400).forEach(d => b.delete(d.ref));
        await b.commit();
    }
    logger.info(`zaico在庫の写しを更新しました：${items.length}件（${n}分割）by ${by || ""}`);
    return { count: items.length, v: start };
}
async function writeInvPatch(id, item, by) {
    try {
        await zinvRef().collection("patches").doc(String(id)).set({ at: Date.now(), item: item || null, by: by || "" });
    } catch (e) { logger.warn("在庫の写しに反映できませんでした:", e.message); }
}

exports.scheduledZaicoInventorySync = onSchedule(
    { schedule: "every 10 minutes from 07:00 to 21:00", timeZone: "Asia/Tokyo", region: "asia-northeast1",
      timeoutSeconds: 540, memory: "512MiB", secrets: [zaicoApiTokenSecret] },
    async () => {
        try { await syncZaicoInventory("定期更新"); }
        catch (e) { logger.error("zaico在庫の写しの定期更新でエラーが発生しました:", e); }
    }
);

exports.apiSyncZaicoInventory = onRequest(
    { region: "asia-northeast1", timeoutSeconds: 540, memory: "512MiB", secrets: [zaicoApiTokenSecret] },
    async (req, res) => {
        res.set('Access-Control-Allow-Origin', '*');
        res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
        res.set('Access-Control-Allow-Headers', 'Content-Type');
        if (req.method === 'OPTIONS') { res.status(204).send(''); return; }
        try {
            const meta = await zinvRef().get();
            const m = meta.exists ? meta.data() : null;
            if (m && Date.now() - Number(m.v || 0) < 30 * 1000) { res.json({ success: true, skipped: true, count: m.count, v: m.v }); return; }
            const by = String((req.body && req.body.by) || "手動更新").slice(0, 100);
            const r = await syncZaicoInventory(by);
            res.json({ success: true, count: r.count, v: r.v });
        } catch (error) {
            logger.error("zaico在庫の写しの更新でエラーが発生しました:", error);
            res.status(500).json({ success: false, error: error.message });
        }
    }
);

exports.apiZaicoInbound = onRequest(
    { region: "asia-northeast1", timeoutSeconds: 120, secrets: [zaicoApiTokenSecret] },
    async (req, res) => {
        res.set('Access-Control-Allow-Origin', '*');
        res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
        res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
        if (req.method === 'OPTIONS') { res.status(204).send(''); return; }
        if (req.method !== 'POST') { res.status(405).json({ success: false, error: "POSTで送ってください" }); return; }

        let email = "";
        try {
            const m = String(req.get('Authorization') || "").match(/^Bearer\s+(.+)$/i);
            if (!m) throw new Error("no token");
            const decoded = await admin.auth().verifyIdToken(m[1]);
            email = String(decoded.email || "").toLowerCase();
            if (!email || decoded.email_verified === false) throw new Error("no email");
        } catch (e) {
            res.status(401).json({ success: false, error: "ログインを確認できませんでした。ログインし直してください" });
            return;
        }
        const okEmail = SHOP_EDIT_ALLOWED_EMAILS.map(x => x.toLowerCase()).includes(email);
        const okDomain = SHOP_EDIT_ALLOWED_DOMAINS.some(d => email.endsWith("@" + d.toLowerCase()));
        if ((SHOP_EDIT_ALLOWED_EMAILS.length || SHOP_EDIT_ALLOWED_DOMAINS.length) && !okEmail && !okDomain) {
            res.status(403).json({ success: false, error: `${email} にはzaicoの商品を変更する許可がありません` });
            return;
        }

        const ZAICO_API_TOKEN = zaicoApiTokenSecret.value();
        const base = `https://web.zaico.co.jp/api/v2/orgs/companies/${COMPANY_ID}`;
        const headers = { "Authorization": `Bearer ${ZAICO_API_TOKEN}`, "Content-Type": "application/json" };
        const getInv = async (id) => {
            const r = await fetch(`${base}/inventories/${encodeURIComponent(id)}.json`, { method: "GET", headers });
            const t = await r.text();
            if (!r.ok) throw new Error(`zaicoの商品を読めませんでした (${r.status}): ${t.slice(0, 300)}`);
            const d = JSON.parse(t);
            return d.inventory || d.data || d;
        };
        const jstToday = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' });

        try {
            const b = req.body || {};
            const mode = String(b.mode || "");

            if (mode === "add") {
                const id = String(b.inventoryId || "").trim();
                if (!/^\d+$/.test(id)) { res.status(400).json({ success: false, error: "在庫IDがありません" }); return; }
                const n = Number(b.quantity);
                if (!isFinite(n) || n <= 0) { res.status(400).json({ success: false, error: "入庫数は1以上で入れてください" }); return; }

                const inv = await getInv(id);
                const beforeQty = readQty(inv);
                if (b.expectQuantity !== undefined && b.expectQuantity !== null && b.expectQuantity !== "" && Number(b.expectQuantity) !== beforeQty) {
                    res.status(409).json({ success: false, conflict: true, inventoryId: id, currentQuantity: beforeQty,
                        error: `zaicoの在庫数が ${b.expectQuantity} から ${beforeQty} に変わっています（その間に入出庫がありました）。内容を確かめてから、もう一度入庫してください` });
                    return;
                }

                const num = "IN-" + Date.now();
                const payload = {
                    num,
                    customer_name: String(b.supplier || "依頼まとめ管理（入庫）").slice(0, 100),
                    status: "purchased",
                    purchase_date: jstToday,
                    memo: String(b.memo || "").slice(0, 500),
                    purchases: [{ inventory_id: String(id), quantity: String(n), unit_price: "0", purchase_date: jstToday }]
                };
                const r = await fetch(`${base}/purchases.json`, { method: "POST", headers, body: JSON.stringify(payload) });
                const rt = await r.text();
                if (!r.ok) {
                    logger.error("zaico入庫の登録に失敗しました:", rt.slice(0, 500));
                    res.status(500).json({ success: false, purchaseFailed: true, inventoryId: id, currentQuantity: beforeQty,
                        error: zaicoErrJa(rt) || `zaicoに入庫を記録できませんでした (${r.status}): ${rt.slice(0, 300)}` });
                    return;
                }

                const after = await getInv(id);
                const afterQty = readQty(after);
                const ok = afterQty === beforeQty + n;
                logger.info(`zaico入庫 ${id}「${inv.title || ""}」${beforeQty}→${afterQty}（+${n}）伝票 ${num} by ${email}（確認${ok ? "OK" : "NG"}）`);
                await writeInvPatch(id, slimInv(after), email);
                if (!ok) {
                    res.status(500).json({ success: false, verified: false, purchaseCreated: true, inventoryId: id, num, before: beforeQty, quantity: afterQty,
                        error: `zaicoに入庫の伝票（${num}）は作りましたが、在庫数が ${beforeQty} → ${afterQty} でした。zaicoの入庫一覧で確認してください（続けて入れ直さないでください）` });
                    return;
                }
                res.json({ success: true, verified: true, inventoryId: id, num, before: beforeQty, quantity: afterQty });
                return;
            }

            if (mode === "create") {
                const title = String(b.title || "").trim();
                const code = String(b.code || "").trim();
                const shop = String(b.shop || "").trim();
                const place = String(b.place || "").trim();
                const unit = String(b.unit || "").trim();
                const n = b.quantity === "" || b.quantity === undefined || b.quantity === null ? 0 : Number(b.quantity);
                if (!title) { res.status(400).json({ success: false, error: "商品名を入れてください" }); return; }
                if (title.length > 200 || code.length > 100 || shop.length > 100 || place.length > 100) { res.status(400).json({ success: false, error: "入力が長すぎます" }); return; }
                if (!isFinite(n) || n < 0) { res.status(400).json({ success: false, error: "数量は0以上で入れてください" }); return; }

                if (code) {
                    for (let page = 1; page <= 1000; page++) {
                        const r = await fetch(`${base}/inventories.json?page=${page}&per_page=100`, { method: "GET", headers });
                        if (!r.ok) throw new Error(`zaico在庫の確認に失敗しました (page ${page}, ${r.status})`);
                        const data = await r.json();
                        const list = data.inventories || data.data || [];
                        const hit = list.find(inv => readCode(inv) === code);
                        if (hit) {
                            res.status(409).json({ success: false, exists: true, inventoryId: String(hit.id || hit.inventory_id), item: slimInv(hit),
                                error: `このバーコードの商品は、すでにzaicoにあります（${pickText(hit.title || hit.name)}）。新しく作らずに、その商品に入庫してください` });
                            return;
                        }
                        if (list.length < 100) break;
                    }
                }

                const payload = { title, quantity: String(n) };
                if (code) payload.code = code;
                if (place) payload.place = place;
                if (unit) payload.unit = unit;
                if (shop) payload.optional_attributes = { [SHOP_ATTR_NAME]: shop };
                const r = await fetch(`${base}/inventories.json`, { method: "POST", headers, body: JSON.stringify(payload) });
                const rt = await r.text();
                if (!r.ok) throw new Error(zaicoErrJa(rt) || `zaicoに商品を作れませんでした (${r.status}): ${rt.slice(0, 300)}`);
                let created = {};
                try { const d = JSON.parse(rt); created = d.inventory || d.data || d; } catch (e) {}
                const id = String(created.id || created.inventory_id || created.data_id || "");
                if (!id) {
                    res.status(500).json({ success: false, error: "zaicoは受け付けましたが、作った商品のIDがわかりませんでした。zaicoの画面で確認してください（続けて作り直さないでください）", zaicoResponse: rt.slice(0, 500) });
                    return;
                }
                const after = await getInv(id);
                const ng = [];
                if (readCode(after) !== code) ng.push(`バーコードが「${readCode(after)}」`);
                if (shop && readShop(after) !== shop) ng.push(`ショップ名が「${readShop(after)}」`);
                if (readQty(after) !== n) ng.push(`数量が ${readQty(after)}`);
                logger.info(`zaico商品を新規作成 ${id}「${title}」${code} 数量${n} ショップ「${shop}」by ${email}` + (ng.length ? `（確認NG：${ng.join("・")}）` : "（確認OK）"));
                await writeInvPatch(id, slimInv(after), email);
                res.json({ success: true, verified: !ng.length, warning: ng.length ? `作りましたが、${ng.join("・")}になっています。zaicoの画面で確認してください` : "", inventoryId: id, item: slimInv(after) });
                return;
            }

            res.status(400).json({ success: false, error: "mode は add か create を指定してください" });
        } catch (error) {
            logger.error("zaicoの入庫・新規登録でエラーが発生しました:", error);
            res.status(500).json({ success: false, error: error.message });
        }
    }
);

const SHUKKA_CFG = {
    DAYS: 3,
    CLIENT_ID: "cf_shukka",
    SM_BASE: "https://crossborder-auto.magitech-tool-lab.com",
    SM_MAX_PAGES: 40,
    SM_LOOKBACK_DAYS: 14,
    MER_API: "https://rex-server.f5.si/api/rex/delivery/get",
    MER_MODE: "shipdate",
    MER_DAYS: 7,
    TEISHA_KEYWORD: "定者",
    TEISHA_STATUS: "1",
    TEISHA_DOC: "settings/teisha_remarks",
    JAN_CACHE_DOC: "settings/jan_image_cache"
};

const sleepMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function formatJstIso(dateObj) {
    const y = dateObj.getUTCFullYear();
    const m = String(dateObj.getUTCMonth() + 1).padStart(2, "0");
    const d = String(dateObj.getUTCDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
}

function recentDatesJst(n) {
    const out = [];
    const now = Date.now();
    for (let i = 0; i < n; i++) {
        out.push(formatJstIso(new Date(now - i * 86400000 + 9 * 60 * 60 * 1000)));
    }
    return out;
}

function shiftDateIso(iso, days) {
    const [y, m, d] = iso.split("-").map(Number);
    return formatJstIso(new Date(Date.UTC(y, m - 1, d + days)));
}

function toIsoDate(s) {
    const m = String(s || "").match(/(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})/);
    return m ? `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}` : "";
}

function stripCellHtml(html) {
    return html
        .replace(/<(?:[^>"']|"[^"]*"|'[^']*')*>/g, " ")
        .replace(/&nbsp;/g, " ")
        .replace(/&amp;/g, "&")
        .replace(/\s+/g, " ")
        .trim();
}

function collectCookies(res, jar) {
    const cookies = typeof res.headers.getSetCookie === "function"
        ? res.headers.getSetCookie()
        : (res.headers.get("set-cookie") ? [res.headers.get("set-cookie")] : []);
    cookies.forEach((c) => {
        const kv = String(c).split(";")[0];
        const i = kv.indexOf("=");
        if (i > 0) jar[kv.slice(0, i).trim()] = kv.slice(i + 1).trim();
    });
}

function buildCookieHeader(jar) {
    return Object.entries(jar)
        .map(([k, v]) => `${k}=${v}`)
        .join("; ");
}

async function loginShopeeMate() {
    const user = shopeemateUserSecret.value().trim();
    const pass = shopeematePassSecret.value().trim();
    if (!user || !pass) {
        throw new Error("シークレット SHOPEEMATE_USER / SHOPEEMATE_PASS を設定してください");
    }

    const jar = {};
    const loginUrl = SHUKKA_CFG.SM_BASE + "/daikoLogin/";
    const r1 = await fetch(loginUrl, { redirect: "manual" });
    collectCookies(r1, jar);
    const html = await r1.text();
    const m =
        html.match(/name=["']csrfmiddlewaretoken["'][^>]*value=["']([^"']+)/i) ||
        html.match(/value=["']([^"']+)["'][^>]*name=["']csrfmiddlewaretoken["']/i);
    const token = m ? m[1] : jar.csrftoken;
    if (!token) throw new Error("ShopeeMateのログイン画面を読めませんでした");

    const body = new URLSearchParams({
        csrfmiddlewaretoken: token,
        username: user,
        password: pass
    });

    const r2 = await fetch(loginUrl, {
        method: "POST",
        body: body.toString(),
        redirect: "manual",
        headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            Cookie: buildCookieHeader(jar),
            Referer: loginUrl
        }
    });
    collectCookies(r2, jar);
    if (r2.status !== 302 || !jar.sessionid) {
        throw new Error("ShopeeMateにログインできませんでした（ユーザー名・パスワードを確認してください）");
    }
    return jar;
}

function parseSmColumns(html) {
    const thead = (html.replace(/<!--[\s\S]*?-->/g, "").match(/<thead[\s\S]*?<\/thead>/i) || [""])[0];
    const ths = (thead.match(/<th[\s\S]*?<\/th>/gi) || []).map(stripCellHtml);
    const find = (label, def) => {
        const i = ths.findIndex((t) => t.indexOf(label) >= 0);
        return i >= 0 ? i : def;
    };
    return {
        orderNo: find("注文番号", 2),
        requested: find("依頼日", 8),
        shipped: find("発送日", 11),
        status: find("ｽﾃｰﾀｽ", 21)
    };
}

function parseSmRows(html, cols) {
    const body = html.replace(/<script[\s\S]*?<\/script>/gi, "").replace(/<!--[\s\S]*?-->/g, "");
    const parts = body.split(/<tr\s+data-order-id=/i).slice(1);
    const out = [];
    parts.forEach((p) => {
        p = p.split(/<\/tbody>/i)[0];
        const tds = p.match(/<td[^>]*>[\s\S]*?<\/td>/gi) || [];
        if (tds.length < 20) return;
        const t = tds.map(stripCellHtml);
        const orderNo = (t[cols.orderNo] || "").split(" ")[0];
        if (!orderNo) return;
        out.push({
            orderNo,
            requested: toIsoDate(t[cols.requested]),
            shipped: toIsoDate(t[cols.shipped]),
            status: t[cols.status] || ""
        });
    });
    return out;
}

async function fetchShopeeMateCounts(dates) {
    const jar = await loginShopeeMate();
    const want = new Set(dates);
    const perDay = {};
    dates.forEach((d) => (perDay[d] = new Set()));
    const cutoff = shiftDateIso(dates[dates.length - 1], -SHUKKA_CFG.SM_LOOKBACK_DAYS);
    const listBase = SHUKKA_CFG.SM_BASE + "/orders/daiko/?search=&status=3";
    let cols = null;

    for (let page = 1; page <= SHUKKA_CFG.SM_MAX_PAGES; page++) {
        const r = await fetch(listBase + "&page=" + page, {
            redirect: "manual",
            headers: { Cookie: buildCookieHeader(jar) }
        });
        if (r.status === 302) {
            throw new Error("ShopeeMateのログインが切れました（ユーザー名・パスワードを確認してください）");
        }
        if (r.status === 404 && page > 1) break;
        if (r.status !== 200) {
            throw new Error(`ShopeeMateの一覧を読めませんでした（${r.status}）`);
        }

        const html = await r.text();
        cols = cols || parseSmColumns(html);
        const rows = parseSmRows(html, cols);
        if (!rows.length) break;

        rows.forEach((x) => {
            if (x.status && x.status.indexOf("発送済") < 0) return;
            if (want.has(x.shipped)) perDay[x.shipped].add(x.orderNo);
        });

        if (rows.every((x) => x.requested && x.requested < cutoff)) break;
        await sleepMs(300);
    }

    const out = {};
    dates.forEach((d) => (out[d] = perDay[d].size));
    return out;
}

async function fetchMercariCounts(dates) {
    const user = mercariUserSecret.value().trim();
    if (!user) throw new Error("シークレット MERCARI_USER を設定してください");
    const today = dates[0];
    const days = SHUKKA_CFG.MER_MODE === "shipdate" ? recentDatesJst(SHUKKA_CFG.MER_DAYS) : [today];
    const months = [...new Set(days.map((d) => d.slice(0, 7)))];
    const list = [];

    for (const m of months) {
        const r = await fetch(SHUKKA_CFG.MER_API, {
            method: "POST",
            headers: {
                "Content-Type": "text/plain;charset=UTF-8",
                Referer: "https://rex-v1.blueash-tools.net/"
            },
            body: JSON.stringify({ userName: user, date: m, type: "shipper" })
        });
        if (r.status !== 200) {
            throw new Error(`メルカリの一覧を読めませんでした（${r.status}）`);
        }
        let arr;
        try {
            arr = await r.json();
        } catch (e) {
            throw new Error("メルカリの一覧の形が想定と違います");
        }
        if (!Array.isArray(arr)) throw new Error("メルカリの一覧の形が想定と違います");
        list.push(...arr);
    }

    const seen = new Set();
    const rows = list.filter((x) => x && !seen.has(x.id) && seen.add(x.id));

    if (SHUKKA_CFG.MER_MODE === "nyuko") {
        return { [today]: rows.filter((x) => String(x.status || "").indexOf("入庫済") === 0).length };
    }

    const out = {};
    days.forEach((d) => (out[d] = 0));
    rows.forEach((x) => {
        const st = String(x.status || "");
        if (st === "破棄" || st === "未入荷") return;
        const d = toIsoDate(x.shippedDate);
        if (d in out) out[d]++;
    });
    return out;
}

function hashServiceId(str) {
    let h = 5381;
    for (const ch of str) h = ((h << 5) + h + ch.codePointAt(0)) >>> 0;
    return "n_" + h.toString(36);
}

function parseIntOrZero(v) {
    const n = parseInt(v, 10);
    return isNaN(n) ? 0 : n;
}

function reconcileShukkaServices(d) {
    const items = Array.isArray(d && d.items)
        ? d.items.filter((x) => x && x.id && typeof x.name === "string")
        : null;
    const names = Array.isArray(d && d.services)
        ? d.services.filter((x) => typeof x === "string" && x.trim())
        : null;
    if (items && (!names || items.map((x) => x.name).join("\u0000") === names.join("\u0000"))) {
        return items.map((x) => ({ id: x.id, name: x.name }));
    }
    const DEFAULT_SERVICES = [
        "サービス1",
        "サービス2",
        "サービス3",
        "サービス4",
        "サービス5",
        "サービス6",
        "サービス7",
        "サービス8"
    ];
    const src = names && names.length ? names : items ? items.map((x) => x.name) : DEFAULT_SERVICES;
    const used = new Set();
    return src.map((name) => {
        const hit = items && items.find((x) => x.name === name && !used.has(x.id));
        const id = hit ? hit.id : hashServiceId(name);
        used.add(id);
        return { id, name };
    });
}

function readShukkaAutoMap(d, list) {
    const ids = new Set(list.map((s) => s.id));
    const m = {};
    if (d && d.autoMap && typeof d.autoMap === "object") {
        for (const [cid, sid] of Object.entries(d.autoMap)) {
            if (sid && ids.has(sid)) m[cid] = sid;
        }
        return m;
    }
    (Array.isArray(d && d.items) ? d.items : []).forEach((x) => {
        if (x && x.auto && ids.has(x.id)) m[x.auto] = x.id;
    });
    return m;
}

async function loadShukkaServices() {
    const db = admin.firestore();
    const snap = await db.doc("settings/shukka_services").get();
    const d = snap.exists ? snap.data() : null;
    const list = reconcileShukkaServices(d);
    return { services: list, autoMap: readShukkaAutoMap(d, list) };
}

function sumAutoForService(s, auto, ctx) {
    return Object.keys(ctx.autoMap)
        .filter((cid) => ctx.autoMap[cid] === s.id)
        .reduce((a, cid) => a + (auto && auto[cid] != null ? parseIntOrZero(auto[cid]) : 0), 0);
}

function recordToServiceCounts(data, ctx) {
    const out = {};
    if (data && data._meta && data._meta.counts) {
        for (const [id, v] of Object.entries(data._meta.counts)) out[id] = parseIntOrZero(v);
        return out;
    }
    for (const [k, v] of Object.entries(data || {})) {
        if (k.startsWith("_")) continue;
        const s = ctx.services.find((x) => x.name === k);
        if (s) out[s.id] = v === "" || v == null ? "" : parseIntOrZero(v);
    }
    return out;
}

function extractManualCounts(data, ctx) {
    const meta = data && data._meta;
    const out = recordToServiceCounts(data, ctx);
    if (meta && meta.manual) {
        for (const [id, v] of Object.entries(meta.manual)) {
            out[id] = v === "" || v == null ? "" : parseIntOrZero(v);
        }
        return out;
    }
    if (meta && meta.auto) {
        ctx.services.forEach((s) => {
            if (typeof out[s.id] !== "number") return;
            const v = out[s.id] - sumAutoForService(s, meta.auto, ctx);
            out[s.id] = v > 0 ? v : "";
        });
    }
    return out;
}

function buildShukkaRecord(manual, auto, ctx) {
    const top = {};
    const counts = {};
    const names = {};
    const man = {};
    ctx.services.forEach((s) => {
        const m = manual[s.id];
        const a = sumAutoForService(s, auto, ctx);
        const mv = typeof m === "number" && !isNaN(m) ? m : "";
        names[s.id] = s.name;
        man[s.id] = mv;
        if (mv === "" && !a) {
            top[s.name] = "";
            return;
        }
        const t = (mv === "" ? 0 : mv) + a;
        counts[s.id] = t;
        top[s.name] = t;
    });
    return Object.assign(top, {
        _meta: {
            counts,
            manual: man,
            auto: Object.assign({}, auto),
            names,
            updatedAt: new Date().toISOString(),
            updatedBy: SHUKKA_CFG.CLIENT_ID
        }
    });
}

async function writeAutoShukkaCount(date, cid, n, ctx) {
    const db = admin.firestore();
    const ref = db.doc("shukka_records/" + date);
    await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists && n === 0) return;
        const data = snap.exists ? snap.data() : null;
        const prevAuto = (data && data._meta && data._meta.auto) || {};
        if (data && data._meta && data._meta.manual && prevAuto[cid] === n) return;
        const auto = Object.assign({}, prevAuto, { [cid]: n });
        const rec = buildShukkaRecord(extractManualCounts(data, ctx), auto, ctx);
        tx.set(ref, rec);
    });
}

async function registerShukkaSource(cid, name, error) {
    const db = admin.firestore();
    await db.doc("settings/shukka_auto_sources").set(
        {
            [cid]: {
                name,
                via: "cloud_functions",
                lastRunAt: new Date().toISOString(),
                lastError: error || ""
            }
        },
        { merge: true }
    );
}

async function executeShukkaImport() {
    const dates = recentDatesJst(SHUKKA_CFG.DAYS);
    const ctx = await loadShukkaServices();
    const sources = {
        gas_shopee: { name: "Shopee（自動）", fetch: fetchShopeeMateCounts },
        gas_mercari: { name: "メルカリ（自動）", fetch: fetchMercariCounts }
    };
    const report = [];

    for (const [cid, src] of Object.entries(sources)) {
        try {
            const counts = await src.fetch(dates);
            for (const d of Object.keys(counts)) {
                await writeAutoShukkaCount(d, cid, counts[d] || 0, ctx);
            }
            await registerShukkaSource(cid, src.name, "");
            const summary = Object.keys(counts)
                .map((d) => `${d} ${counts[d]}件`)
                .join("、");
            report.push(`✅ ${src.name}：${summary}`);
        } catch (e) {
            logger.error(e);
            try {
                await registerShukkaSource(cid, src.name, String(e.message || e));
            } catch (e2) {}
            report.push(`❌ ${src.name}：${e.message || e}`);
        }
    }
    const text = report.join("\n");
    logger.info(text);
    return text;
}

function parseTeishaColumns(html) {
    const thead = (html.replace(/<!--[\s\S]*?-->/g, "").match(/<thead[\s\S]*?<\/thead>/i) || [""])[0];
    const ths = (thead.match(/<th[\s\S]*?<\/th>/gi) || []).map(stripCellHtml);
    const exact = (label, def) => {
        const i = ths.findIndex((t) => t === label);
        return i >= 0 ? i : def;
    };
    const find = (label, def) => {
        const i = ths.findIndex((t) => t.indexOf(label) >= 0);
        return i >= 0 ? i : def;
    };
    return {
        user: find("ﾕｰｻﾞｰ名", 1),
        orderNo: find("注文番号", 2),
        remark: exact("備考", 3),
        country: exact("国", 4),
        product: find("商品名", 6),
        qty: find("販売数", 7),
        requested: find("依頼日", 8)
    };
}

exports.apiLookupProduct = onRequest(
    { region: "asia-northeast1", timeoutSeconds: 30, secrets: [yahooAppIdSecret] },
    async (req, res) => {
        res.set("Access-Control-Allow-Origin", "*");
        res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
        res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
        if (req.method === "OPTIONS") {
            res.status(204).send("");
            return;
        }

        const caller = await requireAppUser(req, res);
        if (!caller) return;
        const code = String(req.body && req.body.code || "").replace(/[^0-9A-Za-z]/g, "").trim();
        if (!code) {
            res.status(400).json({ ok: false, message: "JANか型番を入れてください" });
            return;
        }

        const appid = yahooAppIdSecret.value().trim();
        if (!appid || appid.toLowerCase() === "none") {
            res.status(503).json({ ok: false, message: "商品検索APIの設定が完了していません" });
            return;
        }

        try {
            const params = new URLSearchParams({
                appid,
                results: "5",
                image_size: "300"
            });
            if (/^\d{8,14}$/.test(code)) params.set("jan_code", code);
            else params.set("query", code);

            const response = await fetch("https://shopping.yahooapis.jp/ShoppingWebService/V3/itemSearch?" + params.toString());
            if (!response.ok) {
                res.status(response.status).json({ ok: false, message: "商品検索APIでエラーが発生しました" });
                return;
            }
            const data = await response.json();
            const items = (data.hits || []).map(hit => {
                const jan = String(hit.code || hit.janCode || hit.jan_code || "").trim();
                return {
                    name: String(hit.name || "").trim(),
                    clean: String(hit.name || "").trim(),
                    brand: hit.seller && hit.seller.name ? String(hit.seller.name) : "",
                    jan,
                    image: hit.exImage && hit.exImage.url
                        ? hit.exImage.url
                        : hit.image && hit.image.medium
                            ? hit.image.medium
                            : ""
                };
            });
            res.status(200).json({ ok: true, items });
        } catch (error) {
            logger.warn("商品検索プロキシでエラー", error);
            res.status(502).json({ ok: false, message: "商品検索APIに接続できませんでした" });
        }
    }
);

function parseTeishaRows(html, cols) {
    const body = html.replace(/<script[\s\S]*?<\/script>/gi, "").replace(/<!--[\s\S]*?-->/g, "");
    const out = [];
    body
        .split(/<tr\s+data-order-id=/i)
        .slice(1)
        .forEach((p) => {
            p = p.split(/<\/tbody>/i)[0];
            const tds = p.match(/<td[^>]*>[\s\S]*?<\/td>/gi) || [];
            if (tds.length < 15) return;
            const t = tds.map(stripCellHtml);
            const orderNo = (t[cols.orderNo] || "").split(" ")[0];
            if (!orderNo) return;
            out.push({
                orderNo,
                user: t[cols.user] || "",
                remark: (t[cols.remark] || "").slice(0, 300),
                country: t[cols.country] || "",
                product: (t[cols.product] || "").slice(0, 120),
                qty: parseInt(String(t[cols.qty] || "").replace(/[^0-9]/g, ""), 10) || 1,
                requested: toIsoDate(t[cols.requested])
            });
        });
    return out;
}

async function attachJanImagesToTeisha(items) {
    const appid = yahooAppIdSecret.value().trim();
    if (!appid || appid.toLowerCase() === "none") {
        items.forEach((x) => (x.images = []));
        return;
    }

    const db = admin.firestore();
    const cacheRef = db.doc(SHUKKA_CFG.JAN_CACHE_DOC);
    const cacheSnap = await cacheRef.get();
    const cache = cacheSnap.exists ? cacheSnap.data() || {} : {};
    let dirty = false;
    const now = Date.now();

    for (const item of items) {
        const codes = [...new Set(String(item.remark || "").match(/\d{8,14}/g) || [])];
        const imgs = [];
        for (const code of codes) {
            const hit = cache[code];
            if (hit && (hit.url || now - hit.at < 7 * 86400000)) {
                if (hit.url) imgs.push({ code, url: hit.url });
                continue;
            }
            let url = "";
            try {
                const apiUrl =
                    "https://shopping.yahooapis.jp/ShoppingWebService/V3/itemSearch?appid=" +
                    encodeURIComponent(appid) +
                    "&jan_code=" +
                    encodeURIComponent(code) +
                    "&results=5&image_size=300";
                const r = await fetch(apiUrl);
                if (r.status === 200) {
                    const data = await r.json();
                    const hits = data.hits || [];
                    const h = hits.find((x) => x && ((x.exImage && x.exImage.url) || (x.image && x.image.medium)));
                    if (h) url = (h.exImage && h.exImage.url) || h.image.medium || "";
                    cache[code] = { url, at: now };
                    dirty = true;
                } else {
                    logger.warn("Yahoo!ショッピングAPI", r.status);
                }
            } catch (e) {
                logger.warn("Yahoo!ショッピングAPI", e);
            }
            if (url) imgs.push({ code, url });
            await sleepMs(200);
        }
        item.images = imgs;
    }

    if (dirty) {
        await cacheRef.set(cache, { merge: true });
    }
}

async function fetchTeishaRemarksList() {
    const jar = await loginShopeeMate();
    const out = [];
    const seen = new Set();
    const requesters = [
        { who: "定者", keyword: "定者", requireRemark: true }
    ];

    for (const requester of requesters) {
        const url =
            SHUKKA_CFG.SM_BASE +
            "/orders/daiko/?search=" +
            encodeURIComponent(requester.keyword) +
            "&status=" +
            SHUKKA_CFG.TEISHA_STATUS;
        let cols = null;

        for (let page = 1; page <= 10; page++) {
            const r = await fetch(url + "&page=" + page, {
                redirect: "manual",
                headers: { Cookie: buildCookieHeader(jar) }
            });
            if (r.status === 302) throw new Error("ShopeeMateのログインが切れました");
            if (r.status === 404 && page > 1) break;
            if (r.status !== 200) throw new Error(`ShopeeMateの一覧を読めませんでした（${r.status}）`);

            const html = await r.text();
            cols = cols || parseTeishaColumns(html);
            const rows = parseTeishaRows(html, cols);
            if (!rows.length) break;

            rows.forEach((x) => {
                if (requester.requireRemark && !x.remark) return;
                if (x.user && x.user.indexOf(requester.keyword) < 0) return;
                const key = requester.who + "|" + x.orderNo;
                if (seen.has(key)) return;
                seen.add(key);
                out.push({ ...x, who: requester.who });
            });

            if (html.indexOf("page=" + (page + 1)) < 0) break;
            await sleepMs(300);
        }
    }

    await attachJanImagesToTeisha(out);
    return out.sort(
        (a, b) => String(a.requested).localeCompare(String(b.requested)) || a.orderNo.localeCompare(b.orderNo)
    );
}

async function executeTeishaRefresh(force) {
    const db = admin.firestore();
    const now = new Date();
    const docRef = db.doc(SHUKKA_CFG.TEISHA_DOC);
    try {
        const items = await fetchTeishaRemarksList();
        const curSnap = await docRef.get();
        const cur = curSnap.exists ? curSnap.data() : null;
        const same = cur && JSON.stringify(cur.items || []) === JSON.stringify(items);

        if (
            !force &&
            same &&
            cur.at &&
            now - new Date(cur.at) < 55 * 60 * 1000 &&
            !cur.error
        ) {
            logger.info(`変化なし（${items.length}件）`);
            return { count: items.length };
        }

        await docRef.set({
            items,
            count: items.length,
            at: now.toISOString(),
            error: ""
        });
        logger.info(`備考つきの依頼：${items.length}件`);
        return { count: items.length };
    } catch (e) {
        logger.error(e);
        try {
            await docRef.set(
                {
                    error: String(e.message || e).slice(0, 200),
                    errorAt: now.toISOString()
                },
                { merge: true }
            );
        } catch (writeError) {
            logger.error(writeError);
        }
        if (force) throw e;
        return { count: 0 };
    }
}

exports.scheduledShukkaImport = onSchedule(
    {
        schedule: "0 9,17 * * *",
        timeZone: "Asia/Tokyo",
        region: "asia-northeast1",
        timeoutSeconds: 300,
        memory: "256MiB",
        secrets: SHUKKA_SECRETS
    },
    async () => {
        await executeShukkaImport();
    }
);

exports.scheduledTeishaRemarks = onSchedule(
    {
        schedule: "0 8,12 * * 1-5",
        timeZone: "Asia/Tokyo",
        region: "asia-northeast1",
        timeoutSeconds: 300,
        memory: "256MiB",
        secrets: SHUKKA_SECRETS
    },
    async () => {
        await executeTeishaRefresh(false);
    }
);

exports.refreshTeisha = onCall(
    {
        region: "asia-northeast1",
        timeoutSeconds: 120,
        memory: "256MiB",
        secrets: SHUKKA_SECRETS
    },
    async () => {
        try {
            const result = await executeTeishaRefresh(true);
            return { ok: true, count: result.count };
        } catch (error) {
            logger.error(error);
            throw new HttpsError(
                "internal",
                "注文を更新できませんでした。ログを確認してください。"
            );
        }
    }
);
exports.apiCreateZaicoPackingSlip = onRequest(
    { region: "asia-northeast1", timeoutSeconds: 300, secrets: [zaicoApiTokenSecret] },
    async (req, res) => {
        const ZAICO_API_TOKEN = zaicoApiTokenSecret.value();
        res.set('Access-Control-Allow-Origin', '*');
        res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
        res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
        if (req.method === 'OPTIONS') { res.status(204).send(''); return; }
        const caller = await requireAppUser(req, res);
        if (!caller) return;

        const db = admin.firestore();
        const dedupKey = String(req.body && req.body.dedupKey || "").trim();
        if (req.body && req.body.allowZaico === false) {
            res.status(400).json({ success: false, error: "商品マスタ未登録の商品がある検品書はzaico出庫できません", unregistered: true });
            return;
        }
        const itemsBeforeValidation = Array.isArray(req.body && req.body.items) ? req.body.items : [];
        if (itemsBeforeValidation.some(item => item && (item.unregistered === true || item.unknown === true))) {
            res.status(400).json({ success: false, error: "商品マスタ未登録の商品がある検品書はzaico出庫できません", unregistered: true });
            return;
        }
        const dedupRef = dedupKey
            ? db.collection("zaicoPackingSlipDedup").doc(crypto.createHash("sha256").update(dedupKey).digest("hex"))
            : null;
        if (dedupRef) {
            try {
                const prior = await dedupRef.get();
                if (prior.exists) {
                    const d = prior.data() || {};
                    if (d.response) { res.json(d.response); return; }
                    if (d.pendingAt && Date.now() - d.pendingAt < 5 * 60 * 1000) {
                        res.status(409).json({ success: false, error: "この伝票は送信処理中です。完了後に再試行してください。" });
                        return;
                    }
                }
                await dedupRef.set({ pendingAt: Date.now(), caller }, { merge: true });
            } catch (err) {
                logger.error("apiCreateZaicoPackingSlip dedup error:", err);
                res.status(500).json({ success: false, error: err.message || "Internal Server Error" });
                return;
            }
        }
        const clearDedup = async () => {
            if (dedupRef) {
                try { await dedupRef.delete(); } catch (e) { logger.warn("Failed to clear zaico packing slip dedup:", e); }
            }
        };

        try {
            const items = req.body.items || [];
            const customerName = req.body.customerName || "受注一括出荷";
            if (!Array.isArray(items) || items.length === 0) {
                await clearDedup();
                res.status(400).json({ success: false, error: "Invalid items data" });
                return;
            }

            const codeToInventoryIdMap = new Map();
            const zaicoHeaders = { "Authorization": `Bearer ${ZAICO_API_TOKEN}` };
            const withId = [];
            const seen = new Set();
            for (const item of items) {
                const bc = String(item.barcode || "").trim();
                const id = String(item.inventoryId || "").trim();
                if (id && bc && !seen.has(bc)) { seen.add(bc); withId.push({ bc, id }); }
            }
            for (let i = 0; i < withId.length; i += 5) {
                await Promise.all(withId.slice(i, i + 5).map(async ({ bc, id }) => {
                    try {
                        const r = await fetch(`https://web.zaico.co.jp/api/v2/orgs/companies/${COMPANY_ID}/inventories/${encodeURIComponent(id)}.json`, { method: "GET", headers: zaicoHeaders });
                        if (!r.ok) return;
                        const d = await r.json();
                        const inv = d.inventory || d.data || d;
                        if (String(inv.code || inv.inventory_code || "").trim() === bc) {
                            codeToInventoryIdMap.set(bc, inv.id || inv.inventory_id || id);
                        }
                    } catch (e) {}
                }));
            }

            const targetBarcodes = new Set(items.map(i => String(i.barcode || "").trim()).filter(bc => bc && !codeToInventoryIdMap.has(bc)));
            let page = 1;
            while (targetBarcodes.size > 0 && page <= 1000) {
                const r = await fetch(`https://web.zaico.co.jp/api/v2/orgs/companies/${COMPANY_ID}/inventories.json?page=${page}&per_page=100`, { method: "GET", headers: zaicoHeaders });
                if (!r.ok) throw new Error(`zaico在庫検索エラー (${r.status})`);
                const d = await r.json();
                const list = d.inventories || d.data || [];
                if (list.length === 0) break;
                for (const inv of list) {
                    const c = String(inv.code || inv.inventory_code || "").trim();
                    if (targetBarcodes.has(c) && !codeToInventoryIdMap.has(c)) {
                        codeToInventoryIdMap.set(c, inv.id || inv.inventory_id);
                        targetBarcodes.delete(c);
                    }
                }
                if (list.length < 100) break;
                page++;
            }

            const todayStr = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' });
            const reqDate = String(req.body.estimatedDeliveryDate || '').trim();
            const scheduledDate = /^\d{4}-\d{2}-\d{2}$/.test(reqDate) ? reqDate : todayStr;

            const deliveries = [];
            const missingBarcodes = [];
            for (const item of items) {
                const bc = String(item.barcode || "").trim();
                const inventoryId = codeToInventoryIdMap.get(bc);
                if (inventoryId) {
                    deliveries.push({
                        inventory_id: String(inventoryId),
                        quantity: String(item.pickCount),
                        estimated_delivery_date: scheduledDate
                    });
                } else {
                    missingBarcodes.push(bc);
                }
            }

            if (deliveries.length === 0) {
                await clearDedup();
                res.status(400).json({ success: false, error: "zaico側に対応する在庫IDが見つかりませんでした", missingBarcodes });
                return;
            }

            const slipNum = "SLIP-" + Date.now();
            const zaicoRes = await fetch(`https://web.zaico.co.jp/api/v2/orgs/companies/${COMPANY_ID}/packing_slips.json`, {
                method: "POST",
                headers: { "Content-Type": "application/json", "Authorization": `Bearer ${ZAICO_API_TOKEN}` },
                body: JSON.stringify({
                    num: slipNum,
                    customer_name: customerName,
                    status: "before_delivery",
                    delivery_date: todayStr,
                    date_of_issue: todayStr,
                    deliveries
                })
            });

            const zaicoData = await zaicoRes.json();
            if (!zaicoRes.ok) {
                await clearDedup();
                res.status(500).json({ success: false, error: "zaico API Error: " + JSON.stringify(zaicoData) });
                return;
            }

            const createdSlip = zaicoData.packing_slip || zaicoData.data || zaicoData;
            const packingSlipId = createdSlip && createdSlip.id ? String(createdSlip.id) : "";

            const response = {
                success: true,
                slipNum,
                packingSlipId,
                count: deliveries.length,
                missingCount: missingBarcodes.length,
                missingBarcodes,
                inventoryIds: Object.fromEntries(codeToInventoryIdMap)
            };
            if (dedupRef) await dedupRef.set({ response, completedAt: Date.now() }, { merge: true });
            res.json(response);
        } catch (err) {
            logger.error("apiCreateZaicoPackingSlip error:", err);
            await clearDedup();
            res.status(500).json({ success: false, error: err.message || "Internal Server Error" });
        }
    }
);

exports.apiCompleteZaicoPackingSlip = onRequest(
    { region: "asia-northeast1", timeoutSeconds: 60, secrets: [zaicoApiTokenSecret] },
    async (req, res) => {
        const ZAICO_API_TOKEN = zaicoApiTokenSecret.value();
        res.set('Access-Control-Allow-Origin', '*');
        res.set('Access-Control-Allow-Methods', 'POST, PUT, OPTIONS');
        res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
        if (req.method === 'OPTIONS') { res.status(204).send(''); return; }
        const caller = await requireAppUser(req, res);
        if (!caller) return;

        try {
            const packingSlipId = String(req.body.packingSlipId || "").trim();
            if (!packingSlipId) {
                res.status(400).json({ success: false, error: "packingSlipId が指定されていません" });
                return;
            }
            const url = `https://web.zaico.co.jp/api/v2/orgs/companies/${COMPANY_ID}/packing_slips/${encodeURIComponent(packingSlipId)}.json`;
            const zaicoRes = await fetch(url, {
                method: "PUT",
                headers: { "Content-Type": "application/json", "Authorization": `Bearer ${ZAICO_API_TOKEN}` },
                body: JSON.stringify({ status: "completed_delivery" })
            });
            const zaicoData = await zaicoRes.json();
            if (!zaicoRes.ok) {
                res.status(500).json({ success: false, error: "zaico API Error: " + JSON.stringify(zaicoData) });
                return;
            }
            res.json({ success: true, packingSlipId, data: zaicoData });
        } catch (err) {
            logger.error("apiCompleteZaicoPackingSlip error:", err);
            res.status(500).json({ success: false, error: err.message || "Internal Server Error" });
        }
    }
);

// =============================================================
// 外部セラー向け 発送状況問い合わせ API（追記用・衝突回避版）
// =============================================================
exports.checkshipments = onCall(
  {
    region: "asia-northeast1",
  },
  async (request) => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "ログインが必要です。");
    }

    const COLLECTION_SHIPMENTS = "shipments";
    const MAX_SEARCH_COUNT = 20;
    const MIN_ORDER_NO_LENGTH = 6;

    const toOrderKey = (v) =>
      String(v || "")
        .normalize("NFKC")
        .replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
        .replace(/^No[:：.]?\s*/i, "")
        .replace(/[\s　\-_‐－−ー―]/g, "")
        .toUpperCase();

    const toSagawaNo = (orderNo) => {
      const s = toOrderKey(orderNo);
      if (!s) return "";
      let h1 = 0xdeadbeef ^ s.length;
      let h2 = 0x41c6ce57 ^ s.length;
      for (let i = 0; i < s.length; i++) {
        const ch = s.charCodeAt(i);
        h1 = Math.imul(h1 ^ ch, 2654435761);
        h2 = Math.imul(h2 ^ ch, 1597334677);
      }
      h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
      h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
      const hex = (
        (h1 >>> 0).toString(16).padStart(8, "0") +
        (h2 >>> 0).toString(16).padStart(8, "0") +
        Math.imul(h1 ^ s.length, 0x45d9f3b).toString(16).padStart(8, "0") +
        Math.imul(h2 ^ s.length, 0x45d9f3b).toString(16).padStart(8, "0")
      ).replace(/-/g, "0");
      const n = BigInt("0x" + hex) % 10000000000000000n;
      return n.toString().padStart(16, "0");
    };

    const rawList = request.data && request.data.orderNos;
    if (!Array.isArray(rawList) || rawList.length === 0) {
      throw new HttpsError("invalid-argument", "受注番号を入力してください。");
    }
    if (rawList.length > MAX_SEARCH_COUNT) {
      throw new HttpsError(
        "invalid-argument",
        `1回の検索は最大 ${MAX_SEARCH_COUNT} 件までです。`
      );
    }

    const db = admin.firestore();

    const results = await Promise.all(
      rawList.map(async (raw) => {
        const inputOrderNo = String(raw || "").trim();
        const key = toOrderKey(inputOrderNo);

        if (!key || key.length < MIN_ORDER_NO_LENGTH) {
          return {
            inputOrderNo,
            status: "invalid",
            message: `${MIN_ORDER_NO_LENGTH}文字以上で入力してください`,
            records: [],
          };
        }

        const sagawaNo = toSagawaNo(inputOrderNo);
          const yamatoShortKey =
          inputOrderNo.length > 20 ? toOrderKey(inputOrderNo.slice(0, 20)) : "";

        const candidates = Array.from(
          new Set([key, sagawaNo, yamatoShortKey].filter(Boolean))
        );
        

        const snap = await db
          .collection(COLLECTION_SHIPMENTS)
          .where("keys", "array-contains-any", candidates)
          .get();

        if (snap.empty) {
          return {
            inputOrderNo,
            status: "not_found",
            message: "該当なし（未発送・確認中）",
            records: [],
          };
        }

        const records = snap.docs
          .map((doc) => {
            const d = doc.data() || {};
            return {
              date: d.date || "",
              carrier: d.carrier || "",
              carrierName: d.carrierName || d.carrier || "",
              tracking: d.tracking || "",
            };
          })
          .sort((a, b) => String(b.date).localeCompare(String(a.date)));

        return {
          inputOrderNo,
          status: "shipped",
          message: "発送済み",
          records,
        };
      })
    );

    return { results };
  }
);

// ==============================
// Robot-in の受注反映履歴の確認（通知漏れのショップがないか）
//   17:10・17:25・17:50 に、ロジ・メディの履歴を読み、今日梱包した注文のショップがすべて「成功」で出ていれば
//   チェックリスト（warehouse_reports/{日付}）の「受注反映履歴確認」にレ点を付ける。17:30の未完了通知（checkDailyIncompleteTasks）に間に合わせる
//   結果は settings/robot_history に残し、チェックリストの画面に出す
// ==============================
const RH = require("./robot-history");
const RH_DOC = "settings/robot_history";
const RH_TITLE = /受注反映履歴/;

async function rhLoadPacked(db, date) {
    const set = new Set();
    const day = await db.doc(`packProgress/${date}`).get();
    Object.keys((day.exists && day.data().done) || {}).forEach((k) => set.add(RH.rhNorm(k)));
    // USくん（No.で梱包した注文）
    const from = new Date(date + "T00:00:00+09:00"), to = new Date(from.getTime() + 86400000);
    for (const c of (await db.collection("deliveryClients").get()).docs) {
        const qs = await c.ref.collection("orders").where("pack.at", ">=", from.toISOString()).where("pack.at", "<", to.toISOString()).get();
        qs.forEach((d) => {
            const v = d.data(), id = String(v.orderId || "").trim();
            if (v.pack && v.pack.done && id && id !== "有在庫用") set.add(RH.rhNorm(id));
        });
    }
    set.delete("");
    const cx = await db.doc("settings/ship_cancels").get();
    Object.keys((cx.exists && cx.data().keys) || {}).forEach((k) => set.delete(RH.rhNorm(k)));
    return set;
}

// 受注CSVは直近4日分だけ読み、ショップがわからない注文が残ったときだけ14日分まで読む
async function rhLoadShops(db, date, packed) {
    const col = db.collection("robotinOrders"), near = shiftDateIso(date, -3);
    const map = RH.rhShopMap((await col.where("date", ">=", near).where("date", "<=", date).get()).docs.map((d) => d.data()));
    if ([...packed].some((k) => !map.has(k) && !RH.rhIsShopee(k))) {
        const old = await col.where("date", ">=", shiftDateIso(date, -14)).where("date", "<", near).get();
        RH.rhShopMap(old.docs.map((d) => d.data())).forEach((v, k) => { if (!map.has(k)) map.set(k, v); });
    }
    return map;
}

const rhFindItem = (sections) => {
    for (const items of Object.values(sections || {})) {
        const it = (Array.isArray(items) ? items : []).find((x) => x && x.type === "checkbox" && RH_TITLE.test(String(x.title || "")));
        if (it) return it;
    }
    return null;
};
async function rhTick(db, date) {
    const ref = db.collection("warehouse_reports").doc(date);
    return db.runTransaction(async (tx) => {
        const snap = await tx.get(ref), sections = snap.exists ? snap.data().sections : null, it = rhFindItem(sections);
        if (!it) return false;
        if (!it.checked) {
            it.checked = true;
            tx.set(ref, { sections, updatedAt: new Date().toISOString(), updatedBy: "server_robot_history" }, { merge: true });
        }
        return true;
    });
}

async function executeRobotHistory(manual) {
    const db = admin.firestore(), ref = db.doc(RH_DOC), date = recentDatesJst(1)[0];
    const prevSnap = await ref.get(), prev = prevSnap.exists ? prevSnap.data() : {};
    if (!manual) {
        const rep = await db.collection("warehouse_reports").doc(date).get();
        const it = rep.exists ? rhFindItem(rep.data().sections) : null;
        if (it && it.checked) { logger.info("受注反映履歴：もうレ点が付いています"); return null; }
        // ログインに失敗した日は、くり返して試さない（アカウントのロックを防ぐ）
        if (prev.date === date && prev.authFailed) { logger.info("受注反映履歴：今日はログインに失敗しているため見送りました"); return null; }
    }
    // 手動でも、ログイン失敗のあと35分は試さない（Robot-inのロックは30分ほどで解ける）
    if (manual && prev.authFailed && Date.now() - new Date(prev.at).getTime() < 35 * 60 * 1000) throw new HttpsError("resource-exhausted", "少し前にログインに失敗したため、35分ほど待ってから試してください");
    const out = { date, at: new Date().toISOString(), rows: [], unknown: [], unknownCount: 0, shopee: 0, pass: false, ticked: false, error: "", authFailed: false };
    try {
        const packed = await rhLoadPacked(db, date);
        if (!packed.size) {
            out.error = "今日の梱包の記録がないため、判定していません";
        } else {
            const hist = new Map(), errors = [];
            for (const acc of RH.parseAccounts(robotinAccountsSecret.value())) {
                try { RH.rhMerge(hist, await RH.fetchHistory(acc, date)); }
                catch (e) { errors.push(`${acc.name || "?"}：${e.message}`); if (e.auth) out.authFailed = true; }
            }
            const res = RH.rhJudge(packed, await rhLoadShops(db, date, packed), hist);
            Object.assign(out, { rows: res.rows, unknown: res.unknown.slice(0, 20), unknownCount: res.unknown.length, shopee: res.shopee, error: errors.join(" ／ ") });
            out.pass = res.pass && !errors.length;   // 片方のアカウントでも読めなかったときは、レ点を付けない
            if (out.pass) out.ticked = await rhTick(db, date);
        }
    } catch (e) {
        logger.error("受注反映履歴の確認でエラー", e);
        out.error = String(e.message || e).slice(0, 200);
    }
    await ref.set(out);
    logger.info(`受注反映履歴：ショップ${out.rows.length}・${out.pass ? "OK" : "要確認"}${out.error ? "・" + out.error : ""}`);
    return out;
}

const RH_OPTIONS = { region: "asia-northeast1", timeoutSeconds: 300, memory: "256MiB", secrets: [robotinAccountsSecret] };

exports.scheduledRobotHistory = onSchedule(
    { ...RH_OPTIONS, schedule: "10,25,50 17 * * *", timeZone: "Asia/Tokyo" },
    async () => { await executeRobotHistory(false); }
);

// チェックリストの「いま自動で確認」ボタン。ログインが必要。続けて押されても2分は動かさない
exports.checkRobotHistoryNow = onCall(RH_OPTIONS, async (request) => {
    const t = (request.auth && request.auth.token) || {}, email = String(t.email || "").toLowerCase();
    const limited = SHOP_EDIT_ALLOWED_EMAILS.length || SHOP_EDIT_ALLOWED_DOMAINS.length;
    const allowed = SHOP_EDIT_ALLOWED_EMAILS.map((x) => x.toLowerCase()).includes(email) || SHOP_EDIT_ALLOWED_DOMAINS.some((d) => email.endsWith("@" + d.toLowerCase()));
    if (!email || t.email_verified === false) throw new HttpsError("unauthenticated", "ログインしてください");
    if (limited && !allowed) throw new HttpsError("permission-denied", "このアカウントでは使えません");
    const db = admin.firestore(), lock = db.doc("settings/robot_history_lock");
    await db.runTransaction(async (tx) => {
        const s = await tx.get(lock);
        if (s.exists && Date.now() - (s.data().at || 0) < 2 * 60 * 1000) throw new HttpsError("resource-exhausted", "続けては実行できません。2分ほど待ってください");
        tx.set(lock, { at: Date.now() });
    });
    await executeRobotHistory(true);   // 結果は settings/robot_history から画面に出る
    return { ok: true };
});
