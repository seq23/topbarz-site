import test from "node:test";
import assert from "node:assert/strict";
import { handleLead, validateLead, readScriptReply, takeSlot, LIMIT_PER_VISITOR_HOUR, LIMIT_ALL_VISITORS_DAY } from "../functions/_lib/lead.js";

const NOW = new Date("2026-12-23T18:00:00Z");
const good = { name: "TEST Person", email: "test@example.com", phone: "", notes: "", event_type: "Corporate event", start_date: "2026-12-30", end_date: "", booth_mode: "standard" };

function kv(seed = {}, { failGet = false, failPut = false } = {}) {
  const m = new Map(Object.entries(seed));
  return {
    m,
    get: async (k) => { if (failGet) throw new Error("kv down"); return m.get(k) ?? null; },
    put: async (k, v) => { if (failPut) throw new Error("kv down"); m.set(k, v); },
  };
}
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
  const res = await run(post(good), { LIMITS: kv() }, f);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
  assert.equal(f.calls.length, 1);
  assert.equal(JSON.parse(f.calls[0].body).name, "TEST Person");
});

test("the script unreachable, erroring, or answering with its HTML error page is never success", async () => {
  for (const f of [script("", { throws: true }), script('{"ok":true}', { status: 500 }), script("<!DOCTYPE html><title>Error</title>"), script(""), script('{"ok":false,"error":"x"}'), script("who knows")]) {
    const res = await run(post(good), { LIMITS: kv() }, f);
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
    const res = await run(post(body), { LIMITS: kv() }, f);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal(f.calls.length, 0);
  }
  const f = script('{"ok":true}');
  assert.equal((await run(post("{not json", { raw: true }), { LIMITS: kv() }, f)).status, 400);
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
  const store = kv();
  const res = await run(post({ ...good, tb_hp: "http://spam.example" }), { LIMITS: store }, f);
  assert.equal(res.status, 200);
  assert.equal(f.calls.length, 0);
  assert.equal(store.m.size, 0);
});

test("rate limit: the sixth request from one visitor in an hour is refused and not forwarded; another visitor is unaffected", async () => {
  const store = kv();
  const f = script('{"ok":true}');
  for (let i = 0; i < LIMIT_PER_VISITOR_HOUR; i++) assert.equal((await run(post(good), { LIMITS: store }, f)).status, 200);
  const sixth = await run(post(good), { LIMITS: store }, f);
  assert.equal(sixth.status, 429);
  assert.equal(sixth.headers.get("retry-after"), "3600");
  assert.equal(f.calls.length, LIMIT_PER_VISITOR_HOUR);
  assert.equal((await run(post(good, { ip: "198.51.100.9" }), { LIMITS: store }, f)).status, 200);
  assert.equal(JSON.stringify([...store.m.keys()]).includes("203.0.113.7"), false, "the address is stored only hashed");
});

test("rate limit: an all-visitors daily cap stops a spread-out flood", async () => {
  const store = kv({ "d:2026-12-23": String(LIMIT_ALL_VISITORS_DAY) });
  const f = script('{"ok":true}');
  assert.equal((await run(post(good), { LIMITS: store }, f)).status, 429);
  assert.equal(f.calls.length, 0);
});

test("outage: an unreadable, unwritable or missing counter store refuses (503), never lets the request through", async () => {
  for (const env of [{ LIMITS: kv({}, { failGet: true }) }, { LIMITS: kv({}, { failPut: true }) }, {}, { LIMITS: kv({ "d:2026-12-23": "garbage" }) }]) {
    const f = script('{"ok":true}');
    const res = await run(post(good), env, f);
    assert.equal(res.status, 503);
    assert.equal(f.calls.length, 0);
  }
  assert.equal(await takeSlot({}, "1.1.1.1", NOW), "unknown");
});

test("another website cannot post here; the page's own addresses can", async () => {
  const f = script('{"ok":true}');
  assert.equal((await run(post(good, { origin: "https://evil.example" }), { LIMITS: kv() }, f)).status, 403);
  assert.equal((await run(post(good, { origin: "https://topbarz.com.evil.example" }), { LIMITS: kv() }, f)).status, 403);
  assert.equal(f.calls.length, 0);
  for (const origin of ["https://www.topbarz.com", "https://topbarz-site.pages.dev", "https://abc123.topbarz-site.pages.dev"]) {
    assert.equal((await run(post(good, { origin }), { LIMITS: kv() }, script('{"ok":true}'))).status, 200, origin);
  }
});

test("an oversized body is refused before it is read into the script", async () => {
  const f = script('{"ok":true}');
  const res = await run(post({ ...good, notes: "x".repeat(20000) }), { LIMITS: kv() }, f);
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
