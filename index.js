import express from "express";
import fetch from "node-fetch";
import cookie from "cookie";
import { nanoid } from "nanoid";

const WP_INGEST_URL = process.env.WP_INGEST_URL;   // e.g. https://YOUR-SITE.com/wp-json/lu360/v1/ingest
const WP_TOKEN      = process.env.WP_TOKEN;        // copy from WP → AI Leads → Settings

if (!WP_INGEST_URL || !WP_TOKEN) {
  console.error("Missing WP_INGEST_URL or WP_TOKEN");
  process.exit(1);
}

const app = express();
app.use(express.json({ limit: "2mb" }));

function getStableChatId(req, res, incoming) {
  if (incoming.chat_id) return String(incoming.chat_id);
  const cookies = cookie.parse(req.headers.cookie || "");
  if (cookies.lu360_chat_id) return cookies.lu360_chat_id;
  const id = `conv_${nanoid(12)}`;
  res.setHeader("Set-Cookie", cookie.serialize("lu360_chat_id", id, {
    httpOnly: false, sameSite: "Lax", path: "/", maxAge: 60 * 60 * 24 * 7
  }));
  return id;
}

function getIdempotencyKey(body, chatId) {
  if (body.idempotency_key) return String(body.idempotency_key);
  const seq = Number.isInteger(body.seq) ? body.seq : Date.now();
  return `${chatId}:${seq}`;
}

function pickNewTurns(body) {
  if (Array.isArray(body.new_messages) && body.new_messages.length) return body.new_messages;
  if (Array.isArray(body.messages) && body.messages.length) return [body.messages[body.messages.length - 1]];
  if (body.message) return [{ role: "user", text: String(body.message) }];
  return [];
}

app.get("/healthz", (req, res) => res.status(200).send("ok"));

app.post("/forward", async (req, res) => {
  try {
    const incoming = req.body || {};
    const chat_id = getStableChatId(req, res, incoming);
    const idempotency_key = getIdempotencyKey(incoming, chat_id);

    const payload = {
      chat_id,
      idempotency_key,
      name: incoming.name || "",
      email: incoming.email || "",
      phone: incoming.phone || "",
      message: incoming.message || "",
      messages: pickNewTurns(incoming),
      source: incoming.source || "do-agent",
      platform: incoming.platform || "digitalocean",
      scheduled_time: incoming.scheduled_time || incoming.meeting_time || "",
      meta: {
        page_url: incoming.meta?.page_url || req.headers["x-page-url"] || req.headers.referer || "",
        ...(incoming.meta || {})
      }
    };

    const r = await fetch(`${WP_INGEST_URL}?token=${encodeURIComponent(WP_TOKEN)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });

    const text = await r.text();
    let data; try { data = JSON.parse(text); } catch { data = { raw: text }; }

    res.status(r.status).json({ ok: r.ok, data, forwarded: payload });
  } catch (e) {
    console.error(e);
    res.status(500).json({ ok: false, error: String(e) });
  }
});

const port = process.env.PORT || 8080;
app.listen(port, () => console.log(`Forwarder listening on ${port}`));
