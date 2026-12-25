const CATEGORIES = [
  "อาหารและเครื่องดื่ม",
  "เดินทาง",
  "ช้อปปิ้ง",
  "บิลและสาธารณูปโภค",
  "โอนให้บุคคล",
  "สุขภาพ",
  "อื่นๆ"
];

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization"
};

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...CORS_HEADERS
    }
  });
}

function getBangkokDateTime() {
  const now = new Date();
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Bangkok",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  });
  const parts = Object.fromEntries(fmt.formatToParts(now).map(p => [p.type, p.value]));
  const dateStr = `${parts.year}-${parts.month}-${parts.day}`;
  const timeStr = `${parts.hour === "24" ? "00" : parts.hour}:${parts.minute}`;
  return { dateStr, timeStr };
}

function normalizeTime(val) {
  const s = String(val || "").trim();
  const m = s.match(/^(\d{1,2}):(\d{2})/);
  return m ? `${m[1].padStart(2, "0")}:${m[2]}` : s;
}

function makeDedupKey(date, time, amount, recipient) {
  const d = String(date || "").trim();
  const t = normalizeTime(time);
  const a = (Number(amount) || 0).toFixed(2);
  const r = String(recipient || "").trim().toLowerCase().replace(/\s+/g, "");
  return `${d}|${t}|${a}|${r}`;
}

async function hashPassword(password, salt = "sliptracker-salt-v1") {
  const data = new TextEncoder().encode(`${salt}:${password}`);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, "0")).join("");
}

function randomCode(len = 6) {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let out = "";
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  for (let i = 0; i < len; i++) out += chars[bytes[i] % chars.length];
  return out;
}

async function authenticateRequest(request, env, bodyObj = null) {
  // 1. Bearer Token (สำหรับระบบ Multi-User Auth)
  const authHeader = request.headers.get("Authorization") || "";
  if (authHeader.startsWith("Bearer ")) {
    const token = authHeader.slice(7).trim();
    const session = await env.DB.prepare(
      "SELECT s.user_id, s.workspace_id, u.name, u.email FROM sessions s JOIN users u ON s.user_id = u.id WHERE s.token = ? AND s.expires_at > datetime('now')"
    ).bind(token).first();
    if (!session) throw new Error("Session หมดอายุหรือไม่ถูกต้อง");
    return {
      userId: session.user_id,
      workspaceId: session.workspace_id,
      senderName: session.name
    };
  }

  // 2. Legacy DASHBOARD_KEY (เพื่อให้เว็บ PWA และแอป Android เดิมใช้งานต่อได้ทันที)
  const url = new URL(request.url);
  const key = url.searchParams.get("key") || (bodyObj && bodyObj.key) || "";
  if (!env.DASHBOARD_KEY || key === env.DASHBOARD_KEY) {
    return {
      userId: null,
      workspaceId: env.DEFAULT_WORKSPACE_ID || "default-family",
      senderName: (bodyObj && bodyObj.sender) || ""
    };
  }

  throw new Error("รหัสลับหรือ Token ไม่ถูกต้อง");
}

async function extractExpenseWithGemini(env, input) {
  const { dateStr, timeStr } = getBangkokDateTime();
  const extraContext = input.type === "text"
    ? `ข้อความจากผู้ใช้: "${input.text}"`
    : `คำอธิบายเพิ่มเติมจากผู้ใช้: "${input.caption || ""}"`;

  const prompt = `คุณคือผู้ช่วยบันทึกรายจ่ายของประเทศไทย
วันและเวลาปัจจุบันในไทยคือ: ${dateStr} เวลา ${timeStr}
จงวิเคราะห์ข้อมูลที่ได้รับ (อาจเป็นรูปสลิป/ใบเสร็จ, เสียงพูดภาษาไทย, หรือข้อความสั้นๆ เช่น "ค่าข้าว 50") แล้วตอบกลับเป็น JSON ตามโครงสร้างต่อไปนี้เท่านั้น:
{
  "is_expense": true หรือ false (true หากเป็นสลิป/ใบเสร็จ หรือเป็นการแจ้งรายจ่ายที่มีจำนวนเงิน, false หากเป็นรูปอื่นหรือข้อความพูดคุยทั่วไป),
  "date": "YYYY-MM-DD" (แปลง พ.ศ. เป็น ค.ศ. เสมอ; หากไม่ได้ระบุวันที่ ให้ใช้วันที่ปัจจุบันคือ ${dateStr}),
  "time": "HH:mm" (เวลา 24 ชม.; หากไม่ได้ระบุเวลา ให้ใช้เวลาปัจจุบันคือ ${timeStr}),
  "bank": "ชื่อธนาคาร/ช่องทาง เช่น KBank, SCB, TrueMoney หรือ 'เงินสด / ไม่ระบุ' หากไม่ได้ระบุ",
  "recipient": "ชื่อผู้รับเงิน ชื่อร้านค้า หรือชื่อรายการสั้นๆ",
  "amount": ตัวเลขทศนิยม (ห้ามใส่ลูกน้ำหรือคำว่าบาท),
  "category": "เลือก 1 หมวดหมู่ที่เหมาะสมที่สุดจาก: อาหารและเครื่องดื่ม, เดินทาง, ช้อปปิ้ง, บิลและสาธารณูปโภค, โอนให้บุคคล, สุขภาพ, อื่นๆ",
  "note": "รายละเอียดเพิ่มเติมหรือข้อความที่ถอดได้"
}
${extraContext}`;

  const parts = [{ text: prompt }];
  if (input.base64) {
    let mimeType = input.mimeType;
    if (!mimeType || mimeType === "application/octet-stream") {
      mimeType = input.type === "audio" ? "audio/ogg" : "image/jpeg";
    }
    parts.push({
      inline_data: { mime_type: mimeType, data: input.base64 }
    });
  }

  const payload = {
    contents: [{ parts }],
    generationConfig: {
      responseMimeType: "application/json",
      temperature: 0.1
    }
  };

  const models = [env.GEMINI_MODEL || "gemini-3.1-flash-lite", "gemini-3.6-flash", "gemini-3.8-flash"];
  let lastError = "";

  for (const model of models) {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${env.GEMINI_API_KEY}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      }
    );
    const json = await res.json();
    if (!json.error && json.candidates && json.candidates[0]) {
      return JSON.parse(json.candidates[0].content.parts[0].text);
    }
    lastError = json.error ? json.error.message : "ไม่ได้รับคำตอบจากโมเดล";
  }

  throw new Error(lastError);
}

async function insertExpense(env, workspaceId, userId, slipData, senderName) {
  const date = String(slipData.date || "").trim();
  const time = normalizeTime(slipData.time || "");
  const amount = Number(slipData.amount) || 0;
  const recipient = String(slipData.recipient || "").trim();
  const dedupKey = makeDedupKey(date, time, amount, recipient);

  try {
    const res = await env.DB.prepare(
      `INSERT INTO expenses (workspace_id, user_id, date, time, bank, recipient, amount, category, note, sender, dedup_key)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      workspaceId,
      userId,
      date,
      time,
      String(slipData.bank || ""),
      recipient,
      amount,
      String(slipData.category || "อื่นๆ"),
      String(slipData.note || ""),
      String(senderName || ""),
      dedupKey
    ).run();

    return { duplicate: false, id: res.meta.last_row_id };
  } catch (err) {
    if (String(err.message).includes("UNIQUE")) {
      return { duplicate: true };
    }
    throw err;
  }
}

async function handleAuth(request, env, path) {
  if (path === "/auth/register" && request.method === "POST") {
    const { email, password, name, invite_code } = await request.json();
    if (!email || !password || !name) {
      return jsonResponse({ error: "กรุณากรอกอีเมล รหัสผ่าน และชื่อที่แสดง" }, 400);
    }

    const userId = crypto.randomUUID();
    const passwordHash = await hashPassword(password);

    let workspaceId;
    let inviteCodeOut;

    if (invite_code) {
      const ws = await env.DB.prepare("SELECT id, invite_code FROM workspaces WHERE invite_code = ?")
        .bind(invite_code.trim().toUpperCase()).first();
      if (!ws) return jsonResponse({ error: "ไม่พบ Workspace จากรหัสเชิญนี้" }, 404);
      workspaceId = ws.id;
      inviteCodeOut = ws.invite_code;
    } else {
      workspaceId = crypto.randomUUID();
      inviteCodeOut = randomCode(6);
      await env.DB.prepare("INSERT INTO workspaces (id, name, invite_code) VALUES (?, ?, ?)")
        .bind(workspaceId, `บัญชีของ ${name}`, inviteCodeOut).run();
    }

    try {
      await env.DB.prepare("INSERT INTO users (id, email, name, password_hash) VALUES (?, ?, ?, ?)")
        .bind(userId, email.trim().toLowerCase(), name.trim(), passwordHash).run();
    } catch (_) {
      return jsonResponse({ error: "อีเมลนี้ถูกใช้งานแล้ว" }, 409);
    }

    await env.DB.prepare("INSERT INTO workspace_members (workspace_id, user_id, display_name, role) VALUES (?, ?, ?, ?)")
      .bind(workspaceId, userId, name.trim(), invite_code ? "member" : "owner").run();

    const token = crypto.randomUUID() + "-" + randomCode(12);
    await env.DB.prepare("INSERT INTO sessions (token, user_id, workspace_id, expires_at) VALUES (?, ?, ?, datetime('now', '+30 days'))")
      .bind(token, userId, workspaceId).run();

    return jsonResponse({ token, user: { id: userId, email, name }, workspace: { id: workspaceId, invite_code: inviteCodeOut } });
  }

  if (path === "/auth/login" && request.method === "POST") {
    const { email, password } = await request.json();
    const passwordHash = await hashPassword(password || "");
    const user = await env.DB.prepare("SELECT id, email, name FROM users WHERE email = ? AND password_hash = ?")
      .bind(String(email || "").trim().toLowerCase(), passwordHash).first();
    if (!user) return jsonResponse({ error: "อีเมลหรือรหัสผ่านไม่ถูกต้อง" }, 401);

    const member = await env.DB.prepare(
      "SELECT wm.workspace_id, w.invite_code FROM workspace_members wm JOIN workspaces w ON wm.workspace_id = w.id WHERE wm.user_id = ?"
    ).bind(user.id).first();

    const token = crypto.randomUUID() + "-" + randomCode(12);
    await env.DB.prepare("INSERT INTO sessions (token, user_id, workspace_id, expires_at) VALUES (?, ?, ?, datetime('now', '+30 days'))")
      .bind(token, user.id, member.workspace_id).run();

    return jsonResponse({ token, user, workspace: { id: member.workspace_id, invite_code: member.invite_code } });
  }

  if (path === "/auth/me" && request.method === "GET") {
    const auth = await authenticateRequest(request, env);
    return jsonResponse({ user: { id: auth.userId, name: auth.senderName }, workspace_id: auth.workspaceId });
  }

  return jsonResponse({ error: "Not Found" }, 404);
}

async function handleTelegramWebhook(contents, env) {
  try {
    if (contents.callback_query) {
      const cb = contents.callback_query;
      const parts = String(cb.data || "").split("|");
      if (parts[0] === "cat" && parts.length === 3) {
        const expenseId = Number(parts[1]);
        const selectedCat = CATEGORIES[Number(parts[2])] || "อื่นๆ";
        await env.DB.prepare("UPDATE expenses SET category = ? WHERE id = ?").bind(selectedCat, expenseId).run();

        await fetch(`https://api.telegram.org/bot${env.TELEGRAM_TOKEN}/answerCallbackQuery`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ callback_query_id: cb.id, text: `เปลี่ยนเป็นหมวด "${selectedCat}" แล้ว` })
        });
      }
      return;
    }

    const message = contents.message;
    if (!message) return;

    const chatId = String(message.chat.id);
    const senderId = String(message.from.id);
    const allowedMap = JSON.parse(env.ALLOWED_TELEGRAM_USERS || "{}");
    const senderName = allowedMap[senderId];

    if (Object.keys(allowedMap).length > 0 && !senderName) {
      await sendTelegram(env, chatId, `⛔ คุณไม่มีสิทธิ์ใช้งานบอทนี้ (User ID: ${senderId})`);
      return;
    }

    let inputPayload = null;
    if (message.photo && message.photo.length > 0) {
      const { base64, mimeType } = await downloadTelegramFile(env, message.photo[message.photo.length - 1].file_id, "image/jpeg");
      inputPayload = { type: "image", base64, mimeType, caption: message.caption || "" };
    } else if (message.voice) {
      const { base64, mimeType } = await downloadTelegramFile(env, message.voice.file_id, message.voice.mime_type || "audio/ogg");
      inputPayload = { type: "audio", base64, mimeType, caption: message.caption || "" };
    } else if (message.text && !message.text.startsWith("/")) {
      inputPayload = { type: "text", text: message.text.trim() };
    }

    if (!inputPayload) {
      await sendTelegram(env, chatId, "📸 ส่งรูปสลิป 🎙️ ส่งเสียง หรือ ✍️ พิมพ์รายจ่าย (เช่น 'ค่าข้าว 50') เข้ามาได้เลยครับ");
      return;
    }

    const slipData = await extractExpenseWithGemini(env, inputPayload);
    if (!slipData.is_expense) {
      await sendTelegram(env, chatId, "⚠️ ไม่พบข้อมูลรายจ่าย ลองส่งสลิปหรือพิมพ์เช่น 'ค่าข้าว 50' นะครับ");
      return;
    }

    const workspaceId = env.DEFAULT_WORKSPACE_ID || "default-family";
    const saved = await insertExpense(env, workspaceId, null, slipData, senderName || "Telegram");
    if (saved.duplicate) {
      await sendTelegram(env, chatId, `⚠️ รายการนี้เคยบันทึกไปแล้วครับ (${slipData.date} ${slipData.time} • ${slipData.amount} บาท)`);
      return;
    }

    const keyboard = [];
    for (let i = 0; i < CATEGORIES.length; i += 2) {
      const row = [{ text: CATEGORIES[i], callback_data: `cat|${saved.id}|${i}` }];
      if (CATEGORIES[i + 1]) row.push({ text: CATEGORIES[i + 1], callback_data: `cat|${saved.id}|${i + 1}` });
      keyboard.push(row);
    }

    const text = [
      "📝 บันทึกเบื้องต้นแล้ว (เลือกหมวดหมู่ด้านล่างได้เลย)",
      `👤 ผู้ส่ง: ${senderName || "Telegram"}`,
      `📅 วันที่: ${slipData.date} (${slipData.time})`,
      `🏦 ธนาคาร: ${slipData.bank}`,
      `🏪 รายการ/ผู้รับ: ${slipData.recipient}`,
      `💰 ยอดเงิน: ${Number(slipData.amount).toLocaleString()} บาท`,
      `🏷️ หมวดหมู่เบื้องต้น: ${slipData.category}`
    ].join("\n");

    await fetch(`https://api.telegram.org/bot${env.TELEGRAM_TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text, reply_markup: { inline_keyboard: keyboard } })
    });
  } catch (err) {
    console.error("Telegram Webhook Error:", err);
  }
}

async function downloadTelegramFile(env, fileId, fallbackMime) {
  const infoRes = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_TOKEN}/getFile?file_id=${fileId}`);
  const info = await infoRes.json();
  const fileRes = await fetch(`https://api.telegram.org/file/bot${env.TELEGRAM_TOKEN}/${info.result.file_path}`);
  const buf = await fileRes.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return { base64: btoa(binary), mimeType: fallbackMime };
}

async function sendTelegram(env, chatId, text) {
  await fetch(`https://api.telegram.org/bot${env.TELEGRAM_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text })
  });
}

export default {
  async fetch(request, env, ctx) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const path = url.pathname;

    try {
      // Telegram Webhook Endpoint
      if (path === "/telegram" && request.method === "POST") {
        const contents = await request.json();
        ctx.waitUntil(handleTelegramWebhook(contents, env));
        return new Response("OK", { status: 200 });
      }

      // Auth Endpoints
      if (path.startsWith("/auth/")) {
        return await handleAuth(request, env, path);
      }

      // GET / or GET /expenses -> ดึงรายการทั้งหมดของ Workspace
      if ((path === "/" || path === "/expenses") && request.method === "GET") {
        const auth = await authenticateRequest(request, env);
        const { results } = await env.DB.prepare(
          "SELECT id AS row, date, time, bank, recipient, amount, category, note, sender FROM expenses WHERE workspace_id = ? ORDER BY date DESC, time DESC, id DESC"
        ).bind(auth.workspaceId).all();

        return jsonResponse({ data: results });
      }

      // POST / หรือ /expenses/* -> รองรับทั้ง REST ใหม่ และ action รูปแบบเดิมของเว็บ/Android
      if (request.method === "POST") {
        const body = await request.json();
        const auth = await authenticateRequest(request, env, body);
        const action = body.action || (path === "/expenses/quick" ? "app_quick_expense" : path === "/expenses/slip" ? "app_upload_slip" : "");

        if (action === "app_quick_expense") {
          const slipData = await extractExpenseWithGemini(env, { type: "text", text: body.text || "" });
          if (!slipData.is_expense) throw new Error("ไม่พบข้อมูลรายจ่ายในข้อความ");
          const saved = await insertExpense(env, auth.workspaceId, auth.userId, slipData, body.sender || auth.senderName);
          if (saved.duplicate) throw new Error("รายการนี้เคยบันทึกไปแล้ว");
          return jsonResponse({ ok: true, id: saved.id, message: `บันทึก "${slipData.recipient}" ${Number(slipData.amount).toLocaleString()} บาท แล้ว` });
        }

        if (action === "app_upload_slip") {
          const slipData = await extractExpenseWithGemini(env, {
            type: "image",
            base64: body.imageBase64 || "",
            mimeType: body.mimeType || "image/jpeg",
            caption: body.caption || ""
          });
          if (!slipData.is_expense) throw new Error("รูปนี้ไม่น่าใช่สลิปโอนเงินหรือใบเสร็จ");
          const saved = await insertExpense(env, auth.workspaceId, auth.userId, slipData, body.sender || auth.senderName);
          if (saved.duplicate) throw new Error("สลิปนี้เคยบันทึกไปแล้ว");
          return jsonResponse({ ok: true, id: saved.id, message: `อ่านสลิป "${slipData.recipient}" ${Number(slipData.amount).toLocaleString()} บาท แล้ว` });
        }

        if (action === "update_expense") {
          const d = body.data || {};
          const rowId = Number(body.row);
          const dedupKey = makeDedupKey(d.date, d.time, d.amount, d.recipient);
          await env.DB.prepare(
            "UPDATE expenses SET date = ?, time = ?, bank = ?, recipient = ?, amount = ?, category = ?, note = ?, sender = ?, dedup_key = ? WHERE id = ? AND workspace_id = ?"
          ).bind(d.date || "", d.time || "", d.bank || "", d.recipient || "", Number(d.amount) || 0, d.category || "อื่นๆ", d.note || "", d.sender || "", dedupKey, rowId, auth.workspaceId).run();
          return jsonResponse({ ok: true });
        }

        if (action === "delete_expense") {
          await env.DB.prepare("DELETE FROM expenses WHERE id = ? AND workspace_id = ?")
            .bind(Number(body.row), auth.workspaceId).run();
          return jsonResponse({ ok: true });
        }

        return jsonResponse({ error: "ไม่รู้จักคำสั่งที่ส่งมา" }, 400);
      }

      // REST PUT /expenses/:id & DELETE /expenses/:id
      const match = path.match(/^\/expenses\/(\d+)$/);
      if (match && request.method === "PUT") {
        const auth = await authenticateRequest(request, env);
        const d = await request.json();
        const id = Number(match[1]);
        const dedupKey = makeDedupKey(d.date, d.time, d.amount, d.recipient);
        await env.DB.prepare(
          "UPDATE expenses SET date = ?, time = ?, bank = ?, recipient = ?, amount = ?, category = ?, note = ?, sender = ?, dedup_key = ? WHERE id = ? AND workspace_id = ?"
        ).bind(d.date || "", d.time || "", d.bank || "", d.recipient || "", Number(d.amount) || 0, d.category || "อื่นๆ", d.note || "", d.sender || "", dedupKey, id, auth.workspaceId).run();
        return jsonResponse({ ok: true });
      }

      if (match && request.method === "DELETE") {
        const auth = await authenticateRequest(request, env);
        await env.DB.prepare("DELETE FROM expenses WHERE id = ? AND workspace_id = ?")
          .bind(Number(match[1]), auth.workspaceId).run();
        return jsonResponse({ ok: true });
      }

      return jsonResponse({ error: "Not Found" }, 404);
    } catch (err) {
      return jsonResponse({ error: err.message || "Internal Server Error" }, 400);
    }
  }
};
