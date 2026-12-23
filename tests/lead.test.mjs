import test from "node:test";
import assert from "node:assert/strict";
import { fakeD1 } from "./d1-sqlite.mjs";
import { handleLead, validateLead, readScriptReply, takeSlot, LIMIT_PER_VISITOR_HOUR, LIMIT_ALL_VISITORS_DAY } from "../functions/_lib/lead.js";

const NOW = new Date("2026-12-23T18:00:00Z");
const good = { name: "TEST Person", email: "test@example.com", phone: "", notes: "", event_type: "Corporate event", start_date: "2026-12-30", end_date: "", booth_mode: "standard" };

const SECRETS = { LEAD_ENDPOINT: "https://script.example/exec", LEAD_TOKEN: "TEST-token-value" };
const store = (opts) => { const db = fakeD1(opts); return { db, env: { LIMITS_DB: db, ...SECRETS } }; };
const env = () => store().env;
const rows = (db) => db.sqlite.prepare("SELECT key, count FROM limit_counts").all();
const post = (body, { ip = "203.0.113.7", origin = "https://topbarz.com", raw = false } = {}) =>
  new Request("https://topbarz.com/api/lead", {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": ip, ...(origin ? { origin } : {}) },
    body: raw ? body : JSON.stringify(body),
  });
const script = (reply, { status = 200, throws = false } = {}) => {
  const calls = [];
  const fn = async (url, init) => { calls.push({ url: String(url), body: init.body }); if (throws) throw new Error("network"); return new Response(reply, { status }); };
  fn.calls = calls;
  return fn;
};
const run = (req, env, fetchImpl) => handleLead(req, env, { fetchImpl, now: NOW });

test("a confirmed delivery answers ok, and the lead reaches the script exactly as validated", async () => {
  const f = script('{"ok":true}');
  const res = await run(post(good), env(), f);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
  assert.equal(f.calls.length, 1);
  assert.equal(JSON.parse(f.calls[0].body).name, "TEST Person");
});

test("the script unreachable, erroring, or answering with its HTML error page is never success", async () => {
  for (const f of [script("", { throws: true }), script('{"ok":true}', { status: 500 }), script("<!DOCTYPE html><title>Error</title>"), script(""), script('{"ok":false,"error":"x"}'), script("who knows")]) {
    const res = await run(post(good), env(), f);
    assert.equal(res.status, 502);
    assert.equal((await res.json()).ok, false);
  }
});

test("readScriptReply: only a clear yes counts", () => {
  assert.equal(readScriptReply(200, '{"result":"success"}'), true);
  assert.equal(readScriptReply(200, "OK"), true);
  assert.equal(readScriptReply(200, '{"status":"error"}'), false);
  assert.equal(readScriptReply(302, "ok"), false);
  assert.equal(readScriptReply(200, "<html>ok</html>"), false);
  assert.equal(readScriptReply(200, "<!-- -->ok"), false); // markup that reduces to the word ok is still markup
  assert.equal(readScriptReply(200, "<>ok"), false);
});

test("bad fields are refused server-side and nothing is forwarded", async () => {
  const cases = [
    { ...good, name: "" }, { ...good, name: "   " }, { ...good, email: "nope" }, { ...good, email: "a b@c.com" },
    { ...good, email: "a@b.com\nbcc: x@y.com" }, { ...good, name: "x".repeat(101) }, { ...good, notes: "x".repeat(2001) },
    { ...good, start_date: "2026-02-30" }, { ...good, start_date: "2026-12-01" }, { ...good, start_date: "2026-12-30", end_date: "2026-12-29" },
    { ...good, start_time: "25:00" }, { ...good, booth_mode: "evil" }, { ...good, vinyl_color: "red" }, { ...good, phone: { a: 1 } }, [], null, "text",
  ];
  for (const body of cases) {
    const f = script('{"ok":true}');
    const res = await run(post(body), env(), f);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal(f.calls.length, 0);
  }
  const f = script('{"ok":true}');
  assert.equal((await run(post("{not json", { raw: true }), env(), f)).status, 400);
  assert.equal(f.calls.length, 0);
});

test("boundaries: yesterday (UTC) and today are accepted, two days ago is not; an end on the start day is accepted", () => {
  assert.equal(validateLead({ ...good, start_date: "2026-12-22" }, NOW).ok, true);
  assert.equal(validateLead({ ...good, start_date: "2026-12-23" }, NOW).ok, true);
  assert.equal(validateLead({ ...good, start_date: "2026-12-21" }, NOW).ok, false);
  assert.equal(validateLead({ ...good, start_date: "2026-12-30", end_date: "2026-12-30" }, NOW).ok, true);
  assert.equal(validateLead({ ...good, name: "x".repeat(100) }, NOW).ok, true);
});

test("unknown keys are dropped and a leading = or @ is kept as plain text for the spreadsheet", () => {
  const r = validateLead({ ...good, evil: "x", name: "=HYPERLINK(\"http://x\")", notes: "@SUM(1)" }, NOW);
  assert.equal(r.ok, true);
  assert.equal("evil" in r.lead, false);
  assert.equal(r.lead.name.startsWith("'="), true);
  assert.equal(r.lead.notes.startsWith("'@"), true);
  assert.equal(validateLead({ ...good, phone: "+1 901 555 0100" }, NOW).lead.phone, "+1 901 555 0100");
});

test("the hidden field catches a bot: it is told ok, nothing is forwarded or counted", async () => {
  const f = script('{"ok":true}');
  const s = store();
  const res = await run(post({ ...good, tb_hp: "http://spam.example" }), s.env, f);
  assert.equal(res.status, 200);
  assert.equal(f.calls.length, 0);
  assert.equal(rows(s.db).length, 0);
});

test("rate limit: the sixth request from one visitor in an hour is refused and not forwarded; another visitor is unaffected", async () => {
  const s = store();
  const f = script('{"ok":true}');
  for (let i = 0; i < LIMIT_PER_VISITOR_HOUR; i++) assert.equal((await run(post(good), s.env, f)).status, 200);
  const sixth = await run(post(good), s.env, f);
  assert.equal(sixth.status, 429);
  assert.equal(sixth.headers.get("retry-after"), "3600");
  assert.equal(f.calls.length, LIMIT_PER_VISITOR_HOUR);
  assert.equal((await run(post(good, { ip: "198.51.100.9" }), s.env, f)).status, 200);
  assert.equal(JSON.stringify(rows(s.db)).includes("203.0.113.7"), false, "the address is stored only hashed");
});

test("rate limit: a refused request leaves the visitor's row untouched, so a flood cannot grow the table or use the write quota", async () => {
  const s = store();
  const f = script('{"ok":true}');
  for (let i = 0; i < LIMIT_PER_VISITOR_HOUR + 20; i++) await run(post(good), s.env, f);
  const visitor = rows(s.db).find((r) => r.key.startsWith("v:"));
  assert.equal(visitor.count, LIMIT_PER_VISITOR_HOUR);
  assert.equal(rows(s.db).find((r) => r.key.startsWith("d:")).count, LIMIT_PER_VISITOR_HOUR, "refused requests do not use the day's allowance");
});

test("rate limit: an all-visitors daily cap stops a spread-out flood", async () => {
  const s = store();
  s.db.sqlite.prepare("INSERT INTO limit_counts (key, count, expires_at) VALUES ('d:2026-12-23', ?, ?)").run(LIMIT_ALL_VISITORS_DAY, Math.floor(NOW.getTime() / 1000) + 3600);
  const f = script('{"ok":true}');
  assert.equal((await run(post(good), s.env, f)).status, 429);
  assert.equal(f.calls.length, 0);
  assert.equal(rows(s.db).find((r) => r.key === "d:2026-12-23").count, LIMIT_ALL_VISITORS_DAY, "the day's count is not pushed past its cap");
});

test("rate limit: the day counter lets exactly the cap through across many visitors", async () => {
  const s = store();
  const f = script('{"ok":true}');
  let ok = 0;
  for (let i = 0; i < LIMIT_ALL_VISITORS_DAY + 10; i++) if ((await run(post(good, { ip: `10.0.${i >> 8}.${i & 255}` }), s.env, f)).status === 200) ok++;
  assert.equal(ok, LIMIT_ALL_VISITORS_DAY);
});

test("atomic: 10 parallel takes against the limit of 5 give exactly 5 ok", async () => {
  const s = store({ delayMs: 5 });
  const results = await Promise.all(Array.from({ length: 10 }, () => takeSlot(s.env, "203.0.113.7", NOW)));
  assert.equal(results.filter((r) => r === "ok").length, LIMIT_PER_VISITOR_HOUR);
  assert.equal(results.filter((r) => r === "limited").length, 10 - LIMIT_PER_VISITOR_HOUR);
  assert.equal(rows(s.db).find((r) => r.key.startsWith("v:")).count, LIMIT_PER_VISITOR_HOUR);
});

test("atomic: parallel requests from the same visitor forward exactly 5 times", async () => {
  const s = store({ delayMs: 5 });
  const f = script('{"ok":true}');
  const res = await Promise.all(Array.from({ length: 10 }, () => run(post(good), s.env, f)));
  assert.equal(res.filter((r) => r.status === 200).length, LIMIT_PER_VISITOR_HOUR);
  assert.equal(f.calls.length, LIMIT_PER_VISITOR_HOUR);
});

test("an expired counter row restarts at 1 and is cleaned up; a live one of another hour is kept", async () => {
  const s = store();
  const nowSec = Math.floor(NOW.getTime() / 1000);
  const ins = s.db.sqlite.prepare("INSERT INTO limit_counts (key, count, expires_at) VALUES (?, ?, ?)");
  ins.run("v:old:aaaa", 5, nowSec - 1);
  ins.run("v:other:bbbb", 3, nowSec + 1000);
  assert.equal(await takeSlot(s.env, "203.0.113.7", NOW), "ok");
  const keys = rows(s.db).map((r) => r.key);
  assert.equal(keys.includes("v:old:aaaa"), false, "expired row removed");
  assert.equal(keys.includes("v:other:bbbb"), true, "live row kept");
  // The same key, expired, restarts at 1 instead of staying at its old limit.
  const hourKey = rows(s.db).find((r) => r.key.startsWith("v:2026")).key;
  s.db.sqlite.prepare("UPDATE limit_counts SET count = 5, expires_at = ? WHERE key = ?").run(nowSec - 1, hourKey);
  assert.equal(await takeSlot(s.env, "203.0.113.7", NOW), "ok");
  assert.equal(rows(s.db).find((r) => r.key === hourKey).count, 1);
});

test("outage: a missing, down or oddly answering counter database refuses (503), never lets the request through", async () => {
  const cases = [{ ...SECRETS }, { LIMITS_DB: fakeD1({ fail: "all" }), ...SECRETS }, { LIMITS_DB: fakeD1({ fail: "shape" }), ...SECRETS }, { LIMITS_DB: { prepare: () => ({}) }, ...SECRETS }];
  for (const e of cases) {
    const f = script('{"ok":true}');
    const res = await run(post(good), e, f);
    assert.equal(res.status, 503);
    assert.equal((await res.json()).error, "unavailable");
    assert.equal(f.calls.length, 0);
  }
  assert.equal(await takeSlot({}, "1.1.1.1", NOW), "unknown");
});

test("outage: a counter row with a count that makes no sense is unknown, not ok", async () => {
  const s = store();
  const odd = { ...s.db, batch: async () => [{ results: [] }, { results: [{ count: "banana" }] }] };
  assert.equal(await takeSlot({ LIMITS_DB: odd }, "1.1.1.1", NOW), "unknown");
  const twoRows = { ...s.db, batch: async () => [{ results: [] }, { results: [{ count: 1 }, { count: 2 }] }] };
  assert.equal(await takeSlot({ LIMITS_DB: twoRows }, "1.1.1.1", NOW), "unknown");
});

test("secrets: no LEAD_ENDPOINT, no LEAD_TOKEN or a bad address is a named 503 not_configured, nothing is forwarded or counted", async () => {
  for (const secrets of [{}, { LEAD_ENDPOINT: SECRETS.LEAD_ENDPOINT }, { LEAD_TOKEN: SECRETS.LEAD_TOKEN }, { LEAD_ENDPOINT: "  ", LEAD_TOKEN: "x" }, { LEAD_ENDPOINT: "not a url", LEAD_TOKEN: "x" }, { LEAD_ENDPOINT: "http://script.example/exec", LEAD_TOKEN: "x" }]) {
    const s = store();
    const f = script('{"ok":true}');
    const res = await run(post(good), { LIMITS_DB: s.db, ...secrets }, f);
    assert.equal(res.status, 503, JSON.stringify(Object.keys(secrets)));
    assert.deepEqual(await res.json(), { ok: false, error: "not_configured" });
    assert.equal(f.calls.length, 0);
    assert.equal(rows(s.db).length, 0, "no slot used");
  }
});

test("secrets: the script gets the token as a field and the address from the secret; neither is ever in a reply", async () => {
  const f = script('{"ok":true}');
  const res = await run(post(good), env(), f);
  assert.equal(f.calls[0].url, SECRETS.LEAD_ENDPOINT);
  assert.equal(JSON.parse(f.calls[0].body).token, SECRETS.LEAD_TOKEN);
  const text = await res.text();
  assert.equal(text.includes(SECRETS.LEAD_TOKEN) || text.includes("script.example"), false);
  // A visitor cannot choose the token: a "token" field in the post is not forwarded.
  const g = script('{"ok":true}');
  await run(post({ ...good, token: "forged" }), env(), g);
  assert.equal(JSON.parse(g.calls[0].body).token, SECRETS.LEAD_TOKEN);
});

test("the public repo holds no Apps Script address", async () => {
  const { readFileSync, readdirSync } = await import("node:fs");
  const lib = readFileSync(new URL("../functions/_lib/lead.js", import.meta.url), "utf8");
  assert.equal(/script\.google\.com\/macros/.test(lib), false);
  assert.equal(/DEFAULT_ENDPOINT/.test(lib), false);
  for (const f of readdirSync(new URL("../public/", import.meta.url))) {
    if (!/\.(js|html|txt|xml|json)$/.test(f)) continue;
    assert.equal(/script\.google\.com\/macros\/s\/AKfy/.test(readFileSync(new URL("../public/" + f, import.meta.url), "utf8")), false, f);
  }
});

test("another website cannot post here; the page's own addresses can", async () => {
  const f = script('{"ok":true}');
  assert.equal((await run(post(good, { origin: "https://evil.example" }), env(), f)).status, 403);
  assert.equal((await run(post(good, { origin: "https://topbarz.com.evil.example" }), env(), f)).status, 403);
  assert.equal(f.calls.length, 0);
  for (const origin of ["https://www.topbarz.com", "https://topbarz-site.pages.dev", "https://abc123.topbarz-site.pages.dev"]) {
    assert.equal((await run(post(good, { origin }), env(), script('{"ok":true}'))).status, 200, origin);
  }
});

test("an oversized body is refused before it is read into the script", async () => {
  const f = script('{"ok":true}');
  const res = await run(post({ ...good, notes: "x".repeat(20000) }), env(), f);
  assert.equal(res.status, 413);
  assert.equal(f.calls.length, 0);
});

test("the form function accepts only POST", async () => {
  const { onRequest, onRequestPost } = await import("../functions/api/lead.js");
  assert.equal(typeof onRequestPost, "function");
  const res = await onRequest();
  assert.equal(res.status, 405);
  assert.equal(res.headers.get("allow"), "POST");
});
