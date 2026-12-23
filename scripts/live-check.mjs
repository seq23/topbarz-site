// Checks the DEPLOYED site (default https://topbarz.com), not the local files. Run by `npm run deploy` right after the upload,
// and any time by hand: node scripts/live-check.mjs https://topbarz.com
// A new deploy reaches Cloudflare's edges a few seconds apart (24 Dec 2026: the same unknown path answered 404 and 200 in turn),
// so every probe is sampled several times and the check passes only after two clean rounds in a row. Exit 0 = proven, 1 = not.
const SAMPLES = 8;
const unknownPath = (i) => `/nope-404-check-${Date.now().toString(36)}-${i}`;

async function get(base, path, fetchImpl, init = {}) {
  const res = await fetchImpl(new URL(path, base), { redirect: "manual", ...init });
  return { status: res.status, type: res.headers.get("content-type") || "", robots: res.headers.get("x-robots-tag") || "", body: await res.text() };
}

export async function oneRound(base, fetchImpl = fetch) {
  const problems = [];
  const note = (ok, msg) => { if (!ok) problems.push(msg); };
  try {
    for (let i = 0; i < SAMPLES; i++) {
      const p = unknownPath(i);
      const r = await get(base, p, fetchImpl);
      note(r.status === 404, `unknown path ${p} answered ${r.status}, want 404`);
      note(/noindex/i.test(r.body + r.robots), `unknown path ${p} is not marked noindex`);
    }
    const robots = await get(base, "/robots.txt", fetchImpl);
    note(robots.status === 200 && /^text\/plain/i.test(robots.type) && /sitemap/i.test(robots.body), `robots.txt answered ${robots.status} ${robots.type}`);
    const map = await get(base, "/sitemap.xml", fetchImpl);
    note(map.status === 200 && /xml/i.test(map.type) && map.body.includes("<urlset"), `sitemap.xml answered ${map.status} ${map.type}`);
    const home = await get(base, "/", fetchImpl);
    note(home.status === 200 && /text\/html/i.test(home.type) && /<h1/i.test(home.body), `home answered ${home.status}`);
    // The form endpoint must be deployed and refuse anything but POST (a GET sends nothing anywhere).
    const lead = await get(base, "/api/lead", fetchImpl);
    note(lead.status === 405, `GET /api/lead answered ${lead.status}, want 405 (the form function is not deployed?)`);
  } catch (e) {
    problems.push(`request failed: ${e && e.message}`);
  }
  return problems;
}

export async function liveCheck(base, { fetchImpl = fetch, rounds = 2, waitMs = 10000, deadlineMs = 180000, log = console.log } = {}) {
  const start = Date.now();
  let clean = 0, last = [];
  for (;;) {
    last = await oneRound(base, fetchImpl);
    clean = last.length === 0 ? clean + 1 : 0;
    if (clean >= rounds) return { ok: true, problems: [] };
    if (Date.now() - start + waitMs > deadlineMs) return { ok: false, problems: last.length ? last : ["only " + clean + " clean round(s) before the deadline"] };
    log(`live check: not clean yet (${last[0] || "waiting for a second clean round"}); retrying in ${waitMs / 1000}s`);
    await new Promise((r) => setTimeout(r, waitMs));
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const base = process.argv[2] || "https://topbarz.com";
  const r = await liveCheck(base);
  if (r.ok) console.log(`live check PASS on ${base}`);
  else { console.error(`live check FAIL on ${base}:\n- ${r.problems.slice(0, 6).join("\n- ")}`); process.exit(1); }
}
