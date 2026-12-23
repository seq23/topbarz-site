// The booth request form, server side. The page posts here (same origin); this checks the fields, limits abuse,
// then forwards to the Google Apps Script that files the request, and says "ok" only when that script confirms.
// Every doubt ends as a refusal or "not delivered", never as success.

export const FALLBACK_EMAIL = "info@topbarz.com";
export const LIMIT_PER_VISITOR_HOUR = 5;
export const LIMIT_ALL_VISITORS_DAY = 150;
export const MAX_BODY_BYTES = 16 * 1024;
export const FORWARD_TIMEOUT_MS = 12000;

const TEXT_FIELDS = {
  name: 100, email: 254, phone: 40, notes: 2000, event_type: 60, address: 300, length: 30,
  top_sign_text: 80, logo_uploaded: 40, genre: 60, beats: 500, add_ons: 300, budget: 60, payment_terms: 60,
};
const OWN_HOSTS = ["topbarz.com", "www.topbarz.com", "topbarz-site.pages.dev"];

const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
export const reply = (status, body, extra = {}) => new Response(JSON.stringify(body), { status, headers: { ...headers, ...extra } });
const refuse = (message, field) => ({ ok: false, message, field });

// A spreadsheet reads a leading = or @ (or + or - before a letter or bracket) as a formula; keep it as plain text.
const plain = (s) => (/^[=@]|^[+-][A-Za-z(]/.test(s) ? "'" + s : s);

function text(value, max, { multiline = false } = {}) {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string" && typeof value !== "number") return null;
  let s = String(value).replace(multiline ? /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g : /[\u0000-\u001F\u007F]/g, " ").trim();
  if (s.length > max) return null;
  return plain(s);
}

const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s + "T00:00:00Z")) && new Date(s + "T00:00:00Z").toISOString().startsWith(s);

export function validateLead(raw, now = new Date()) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return refuse("That request could not be read. Please try again.");
  const lead = {};
  for (const [key, max] of Object.entries(TEXT_FIELDS)) {
    const v = text(raw[key], max, { multiline: key === "notes" || key === "beats" });
    if (v === null) return refuse(`The ${key.replace(/_/g, " ")} is too long or not text. Please shorten it.`, key);
    lead[key] = v;
  }
  if (!lead.name) return refuse("Add your name and a valid email so we can reach you.", "name");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(lead.email)) return refuse("Add your name and a valid email so we can reach you.", "email");

  for (const key of ["start_date", "end_date"]) {
    const v = text(raw[key], 10);
    if (v === null || (v !== "" && !isDay(v))) return refuse("That date is not valid. Pick it from the calendar.", key);
    lead[key] = v;
  }
  // One day of slack for visitors west of UTC, whose "today" is still yesterday on the server's clock.
  const floor = new Date(now.getTime() - 86400000).toISOString().slice(0, 10);
  if (lead.start_date && lead.start_date < floor) return refuse("Your start date is in the past. Pick today or later, or leave it blank and we will sort it out on the call.", "start_date");
  if (lead.start_date && lead.end_date && lead.end_date < lead.start_date) return refuse("Your end date is before your start date.", "end_date");

  for (const key of ["start_time", "end_time"]) {
    const v = text(raw[key], 5);
    if (v === null || (v !== "" && !/^([01]\d|2[0-3]):[0-5]\d$/.test(v))) return refuse("That time is not valid.", key);
    lead[key] = v;
  }
  const mode = text(raw.booth_mode, 20);
  if (mode === null || !["", "standard", "advanced"].includes(mode)) return refuse("That booth choice is not valid.", "booth_mode");
  lead.booth_mode = mode;
  const color = text(raw.vinyl_color, 7);
  if (color === null || (color !== "" && !/^#[0-9a-fA-F]{6}$/.test(color))) return refuse("That color is not valid.", "vinyl_color");
  lead.vinyl_color = color;
  return { ok: true, lead };
}

export function originAllowed(request) {
  const origin = request.headers.get("origin");
  if (!origin) return true; // same-origin form posts from some browsers send none; the rate limit still applies
  let host;
  try { host = new URL(origin).hostname; } catch { return false; }
  return OWN_HOSTS.includes(host) || host.endsWith(".topbarz-site.pages.dev") || host === "127.0.0.1" || host === "localhost";
}

async function sha256(s) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// One statement per counter, so two requests at the same instant cannot both read the old count: the row is created at 1,
// or raised by 1 only while it is under the limit (an expired row restarts at 1). A row at its limit is left untouched
// (no write at all), so a bot hammering the form cannot use up the database's write quota. No row back = "limited".
const TAKE = `INSERT INTO limit_counts (key, count, expires_at) VALUES (?1, 1, ?2)
  ON CONFLICT(key) DO UPDATE SET
    count = CASE WHEN expires_at <= ?3 THEN 1 ELSE count + 1 END,
    expires_at = CASE WHEN expires_at <= ?3 THEN ?2 ELSE expires_at END
  WHERE expires_at <= ?3 OR count < ?4
  RETURNING count`;
const CLEAN = "DELETE FROM limit_counts WHERE expires_at <= ?1";

// Returns "taken", "limited" or "unknown": anything but a clean answer from the database is "unknown".
function readTake(res, limit) {
  if (!res || !Array.isArray(res.results)) return "unknown";
  if (res.results.length === 0) return "limited";
  const count = res.results[0]?.count;
  return res.results.length === 1 && Number.isInteger(count) && count >= 1 && count <= limit ? "taken" : "unknown";
}

// Returns "ok", "limited", or "unknown" (the counter database is missing, unreadable or answered oddly: refuse, never let it through).
export async function takeSlot(env, ip, now = new Date()) {
  const db = env.LIMITS_DB;
  if (!db || typeof db.prepare !== "function" || typeof db.batch !== "function") return "unknown";
  try {
    const nowSec = Math.floor(now.getTime() / 1000);
    const hour = now.toISOString().slice(0, 13);
    const day = now.toISOString().slice(0, 10);
    const visitorKey = `v:${hour}:${(await sha256(ip || "unknown")).slice(0, 32)}`;
    // Expired rows are removed in the same transaction as the visitor's count.
    const [, visitor] = await db.batch([
      db.prepare(CLEAN).bind(nowSec),
      db.prepare(TAKE).bind(visitorKey, nowSec + 3700, nowSec, LIMIT_PER_VISITOR_HOUR),
    ]);
    const v = readTake(visitor, LIMIT_PER_VISITOR_HOUR);
    if (v !== "taken") return v;
    const d = readTake(await db.prepare(TAKE).bind(`d:${day}`, nowSec + 90000, nowSec, LIMIT_ALL_VISITORS_DAY).all(), LIMIT_ALL_VISITORS_DAY);
    return d === "taken" ? "ok" : d;
  } catch {
    return "unknown";
  }
}

// The script's reply must say the request was filed. An HTML page (its error page), an empty reply or a reply we cannot read is not a yes.
export function readScriptReply(status, body) {
  if (status < 200 || status >= 300) return false;
  const t = String(body || "").trim();
  if (!t || t.startsWith("<")) return false;
  try {
    const j = JSON.parse(t);
    if (j && typeof j === "object") {
      if (j.ok === false || j.success === false || j.error) return false;
      if (j.ok === true || j.success === true) return true;
      return ["ok", "success", "saved", "received"].includes(String(j.result ?? j.status ?? "").toLowerCase());
    }
  } catch { /* plain text: checked below */ }
  return ["ok", "success", "done", "saved", "received", "submitted"].includes(t.toLowerCase().replace(/[^a-z]/g, ""));
}

// The script's address and the shared token are Pages secrets (never in this public repo). Returns null unless both are
// set and the address is a real web address (https, or http on this machine for tests).
export function leadConfig(env) {
  const endpoint = typeof env?.LEAD_ENDPOINT === "string" ? env.LEAD_ENDPOINT.trim() : "";
  const token = typeof env?.LEAD_TOKEN === "string" ? env.LEAD_TOKEN.trim() : "";
  if (!endpoint || !token) return null;
  let url;
  try { url = new URL(endpoint); } catch { return null; }
  const local = url.hostname === "127.0.0.1" || url.hostname === "localhost";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) return null;
  return { endpoint, token };
}

export async function forwardLead(env, lead, fetchImpl = fetch) {
  const config = leadConfig(env);
  if (!config) return false;
  try {
    const res = await fetchImpl(config.endpoint, {
      method: "POST",
      headers: { "content-type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ ...lead, token: config.token }),
      redirect: "follow",
      signal: AbortSignal.timeout(FORWARD_TIMEOUT_MS),
    });
    return readScriptReply(res.status, await res.text());
  } catch {
    return false;
  }
}

export async function handleLead(request, env, { fetchImpl = fetch, now = new Date() } = {}) {
  if (!originAllowed(request)) return reply(403, { ok: false, error: "forbidden" });
  const declared = Number(request.headers.get("content-length") || 0);
  if (declared > MAX_BODY_BYTES) return reply(413, { ok: false, error: "too_large", message: "That request is too large. Shorten the notes, or email us." });
  let raw;
  try {
    const body = await request.text();
    if (body.length > MAX_BODY_BYTES) return reply(413, { ok: false, error: "too_large", message: "That request is too large. Shorten the notes, or email us." });
    raw = JSON.parse(body);
  } catch {
    return reply(400, { ok: false, error: "invalid", message: "That request could not be read. Please try again." });
  }
  // A hidden field no person sees: a bot that fills every box fills this one. It is told "ok" and nothing is sent anywhere.
  if (raw && typeof raw === "object" && String(raw.tb_hp || "").trim() !== "") return reply(200, { ok: true });

  const checked = validateLead(raw, now);
  if (!checked.ok) return reply(400, { ok: false, error: "invalid", message: checked.message, field: checked.field });

  // Not set up (a missing or unusable secret) is named and refused before a slot is used, never answered as a success.
  if (!leadConfig(env)) {
    console.error("lead: not_configured (LEAD_ENDPOINT or LEAD_TOKEN missing or invalid)");
    return reply(503, { ok: false, error: "not_configured" });
  }

  const slot = await takeSlot(env, request.headers.get("cf-connecting-ip"), now);
  if (slot === "limited") return reply(429, { ok: false, error: "rate_limited" }, { "retry-after": "3600" });
  if (slot === "unknown") return reply(503, { ok: false, error: "unavailable" });

  const delivered = await forwardLead(env, checked.lead, fetchImpl);
  if (!delivered) return reply(502, { ok: false, error: "not_delivered" });
  return reply(200, { ok: true });
}
