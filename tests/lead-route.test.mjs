// The REAL route: wrangler pages dev serves public/ and functions/ the way Cloudflare Pages does, with a local counter store
// and a stand-in for the Google script. Nothing here can reach a real inbox or sheet.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const PORT = 8799;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "TEST-route-token";
let scriptMode = "ok";
const received = [];
let stub, dev, state;

const good = { name: "TEST Person", email: "test@example.com", booth_mode: "standard" };
const post = (body, ip = "203.0.113.50") =>
  fetch(`${BASE}/api/lead`, { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": ip }, body: JSON.stringify(body) });

before(async () => {
  stub = http.createServer((req, res) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => {
      received.push(b);
      if (scriptMode === "html") { res.writeHead(200, { "content-type": "text/html" }); return res.end("<!DOCTYPE html><title>Error</title>"); }
      if (scriptMode === "500") { res.writeHead(500); return res.end("boom"); }
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"ok":true}');
    });
  });
  await new Promise((r) => stub.listen(0, "127.0.0.1", r));
  state = mkdtempSync(path.join(tmpdir(), "tbs-route-"));
  // The real counter database: the repo's own migration is applied to the local D1 that wrangler pages dev uses.
  const mig = spawnSync("npx", ["wrangler", "d1", "migrations", "apply", "topbarz-limits", "--local", "--persist-to", state], { stdio: "pipe", input: "y\n" });
  if (mig.status !== 0) throw new Error("local D1 migration failed: " + String(mig.stderr).slice(-400));
  dev = spawn("npx", ["wrangler", "pages", "dev", "public", "--port", String(PORT), "--ip", "127.0.0.1", "--persist-to", state,
    "--binding", `LEAD_ENDPOINT=http://127.0.0.1:${stub.address().port}/exec`, "--binding", `LEAD_TOKEN=${TOKEN}`], { stdio: "ignore" });
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(`${BASE}/robots.txt`)).ok) return; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error("wrangler pages dev did not start");
});
after(() => { dev?.kill("SIGTERM"); stub?.close(); });

test("real route: a good request is forwarded to the script and answered ok only after it confirms", async () => {
  const res = await post(good);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
  assert.equal(received.length, 1);
  assert.equal(JSON.parse(received[0]).name, "TEST Person");
  assert.equal(JSON.parse(received[0]).token, TOKEN, "the script gets the shared token");
});

test("real route: the script failing or answering with an HTML page is a 502, not ok", async () => {
  for (const mode of ["500", "html"]) {
    scriptMode = mode;
    const res = await post(good, "203.0.113.51");
    assert.equal(res.status, 502, mode);
    assert.equal((await res.json()).ok, false);
  }
  scriptMode = "ok";
});

test("real route: a bad email is a 400 and never reaches the script; GET is 405", async () => {
  const before = received.length;
  assert.equal((await post({ ...good, email: "nope" }, "203.0.113.52")).status, 400);
  assert.equal(received.length, before);
  const get = await fetch(`${BASE}/api/lead`);
  assert.equal(get.status, 405);
  assert.equal(get.headers.get("allow"), "POST");
});

test("real route: the hidden field is answered ok and sent nowhere", async () => {
  const before = received.length;
  assert.equal((await post({ ...good, tb_hp: "spam" }, "203.0.113.53")).status, 200);
  assert.equal(received.length, before);
});

test("real route: the sixth request from one visitor in an hour is 429 with the real counter store", async () => {
  const ip = "203.0.113.60";
  for (let i = 0; i < 5; i++) assert.equal((await post(good, ip)).status, 200, `request ${i + 1}`);
  const sixth = await post(good, ip);
  assert.equal(sixth.status, 429);
  assert.equal(sixth.headers.get("retry-after"), "3600");
});

test("real route: 10 parallel posts from one visitor against the real D1 give exactly 5 ok and 5 429", async () => {
  const before = received.length;
  const res = await Promise.all(Array.from({ length: 10 }, () => post(good, "203.0.113.70")));
  const codes = res.map((r) => r.status).sort();
  assert.deepEqual(codes, [200, 200, 200, 200, 200, 429, 429, 429, 429, 429]);
  assert.equal(received.length - before, 5);
});
