import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { liveCheck, oneRound } from "../scripts/live-check.mjs";

const NOT_FOUND = "<!doctype html><title>Not found</title><meta name=robots content=noindex><p>Not found</p>";
const HOME = "<!doctype html><h1>Top Barz</h1>";

// A stand-in for the deployed site. mode: "good" | "spa" (every path answers the home page with 200) | "soft404" (200 with a not-found page marked noindex)
// | "flaky" (alternates request by request) | "alternating" (good rounds and bad rounds take turns) | "nofunction".
function site(mode) {
  let n = 0, badRound = false;
  const server = http.createServer((req, res) => {
    const send = (code, type, body) => { res.writeHead(code, { "content-type": type }); res.end(body); };
    const p = req.url.split("?")[0];
    if (p === "/") return send(200, "text/html", HOME);
    if (p === "/robots.txt") { badRound = !badRound; return send(200, "text/plain", "User-agent: *\nSitemap: https://x/sitemap.xml"); }
    if (p === "/sitemap.xml") return send(200, "application/xml", "<urlset></urlset>");
    if (p === "/api/lead") return mode === "nofunction" ? send(404, "text/html", NOT_FOUND) : send(405, "application/json", "{}");
    if (mode === "soft404") return send(200, "text/html", NOT_FOUND);
    if (mode === "alternating" && badRound) return send(200, "text/html", HOME);
    if (mode === "spa" || (mode === "flaky" && n++ % 2 === 0)) return send(200, "text/html", HOME);
    return send(404, "text/html", NOT_FOUND);
  });
  return new Promise((ok) => server.listen(0, "127.0.0.1", () => ok({ base: `http://127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections(); server.close(); } })));
}
const quick = { waitMs: 5, deadlineMs: 400, log: () => {} };

test("a site that answers unknown paths with 404 and serves its files passes", async () => {
  const s = await site("good");
  assert.deepEqual(await oneRound(s.base), []);
  assert.equal((await liveCheck(s.base, quick)).ok, true);
  s.close();
});

test("a single-page-app fallback (200 for an unknown path) fails the check", async () => {
  const s = await site("spa");
  const r = await liveCheck(s.base, quick);
  assert.equal(r.ok, false);
  assert.match(r.problems.join(" "), /want 404/);
  s.close();
});

test("a not-found page that answers 200 (a soft 404, even marked noindex) fails the check", async () => {
  const s = await site("soft404");
  const r = await liveCheck(s.base, quick);
  assert.equal(r.ok, false);
  assert.match(r.problems.join(" "), /want 404/);
  s.close();
});

test("rounds that alternate good and bad never pass: two clean rounds must be in a row", async () => {
  const s = await site("alternating");
  assert.equal((await liveCheck(s.base, quick)).ok, false);
  s.close();
});

test("an edge that serves the old site every other request fails; the check never passes on one lucky round", async () => {
  const s = await site("flaky");
  assert.equal((await liveCheck(s.base, quick)).ok, false);
  s.close();
});

test("a deploy without the form function fails the check", async () => {
  const s = await site("nofunction");
  const r = await liveCheck(s.base, quick);
  assert.equal(r.ok, false);
  assert.match(r.problems.join(" "), /api\/lead/);
  s.close();
});

test("an unreachable site is a failure, not a pass", async () => {
  const r = await liveCheck("http://127.0.0.1:9", quick);
  assert.equal(r.ok, false);
});
