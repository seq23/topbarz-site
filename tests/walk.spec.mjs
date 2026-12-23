import { test, expect } from "@playwright/test";
import { mkdirSync } from "node:fs";

// The scroll walk (walk-scroll-standard, 23 Dec 2026), run by playwright.walk.config.mjs:
// a real visitor arrives, scrolls the whole page like a person (wheel steps of 70% of the screen, 250 ms pause),
// taps every visible path and fills the booth form with a marked TEST entry. Stop SCROLL_JUMP when the page moves under her.
// CI stubs /api/lead (nothing real is sent). WALK_REAL_SUBMIT=1 with WALK_BASE_URL sends ONE marked TEST on two projects.

const FILM = "filmstrip";
mkdirSync(FILM, { recursive: true });
const REAL = process.env.WALK_REAL_SUBMIT === "1" && !!process.env.WALK_BASE_URL;
const REAL_PROJECTS = new Set(["phone-chromium", "phone-webkit"]); // the limit is 5 an hour per visitor

const MAX_CLS = 0.1; // above: fail. 0.05 to 0.1: warn only (25% margin rule)
const WARN_CLS = 0.05;
const MAX_POSITION_DRIFT = 24; // px
const MAX_HEIGHT_DRIFT = 24; // px
const MAX_PINNED_HEIGHT_CHANGE = 8; // px
const MIN_TOUCH_TARGET = 44; // px, phone and tablet

test.beforeEach(async ({ page }) => {
  // Layout shifts without recent input, summed from the first paint.
  await page.addInitScript(() => {
    window.__cls = 0;
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) if (!e.hadRecentInput) window.__cls += e.value;
      }).observe({ type: "layout-shift", buffered: true });
    } catch {
      window.__cls = -1; // the engine cannot report layout shifts (WebKit): the walk falls back to the height and position checks
    }
  });
});

// In the page: what is pinned (fixed or sticky) and what of it covers a control that is fully on screen.
function probe() {
  const vw = window.innerWidth, vh = window.innerHeight;
  const visible = (el) => {
    const r = el.getBoundingClientRect(), s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none" && s.opacity !== "0";
  };
  const pinnedAncestor = (el) => {
    for (let n = el; n && n !== document.documentElement; n = n.parentElement) {
      const p = getComputedStyle(n).position;
      if (p === "fixed" || p === "sticky") return n;
    }
    return null;
  };
  const label = (el) => (el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + (el.className && typeof el.className === "string" ? "." + el.className.split(" ")[0] : "") + " " + (el.textContent || el.getAttribute("aria-label") || "").trim().slice(0, 30)).trim();
  const pinned = [];
  for (const el of document.querySelectorAll("body *")) {
    const p = getComputedStyle(el).position;
    if ((p === "fixed" || p === "sticky") && visible(el)) pinned.push({ name: label(el), height: Math.round(el.getBoundingClientRect().height) });
  }
  const covered = [];
  for (const el of document.querySelectorAll("input, select, textarea, button, a[href]")) {
    if (!visible(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.left < 0 || r.top < 0 || r.right > vw || r.bottom > vh) continue; // only controls fully on screen
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    if (!hit || el.contains(hit) || hit.contains(el)) continue;
    const pin = pinnedAncestor(hit);
    if (pin) covered.push(label(el) + " is covered by " + label(pin));
  }
  return {
    y: Math.round(window.scrollY),
    maxY: Math.max(0, Math.round(document.documentElement.scrollHeight - vh)),
    height: document.documentElement.scrollHeight,
    cls: window.__cls,
    pinned,
    covered,
  };
}

async function settleLoad(page) {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForLoadState("networkidle");
}

// Wait until the page has stopped moving (smooth scrolling, momentum): four equal reads in a row, 80 ms apart.
// WebKit animates a wheel step, and starts late, so a single equal pair is not "still".
async function stillAt(page) {
  let last = -1, same = 0;
  for (let i = 0; i < 60; i++) {
    const y = await page.evaluate(() => Math.round(window.scrollY));
    same = y === last ? same + 1 : 0;
    if (same >= 4) return y;
    last = y;
    await page.waitForTimeout(80);
  }
  return last;
}

async function wheelBy(page, dy) {
  const before = await page.evaluate(() => Math.round(window.scrollY));
  let wheelWorked = true;
  try {
    await page.mouse.move(40, 40);
    await page.mouse.wheel(0, dy);
  } catch (e) {
    wheelWorked = false; // mobile WebKit has no synthetic wheel: "Mouse wheel is not supported in mobile WebKit"
  }
  await page.waitForTimeout(250);
  const moved = await stillAt(page);
  if (wheelWorked && before !== moved) return "wheel";
  // The engine has no wheel or ignored it: nudge the page directly, and say so in the report.
  await page.evaluate((d) => window.scrollBy({ top: d, behavior: "instant" }), dy);
  await page.waitForTimeout(250);
  await stillAt(page);
  return "scrollBy";
}

async function scrollWalk(page, testInfo, name) {
  const problems = [], warnings = [];
  const vp = testInfo.project.name; // <size>-<engine>
  const touch = vp.startsWith("phone") || vp.startsWith("tablet");
  await settleLoad(page);
  const start = await page.evaluate(probe);
  const stepPx = Math.round((await page.evaluate(() => window.innerHeight)) * 0.7);
  const pinnedBase = new Map(start.pinned.map((p) => [p.name, { min: p.height, max: p.height }]));
  const clsAtStart = Math.max(0, start.cls);
  let expected = 0, step = 0, method = "wheel";
  const shoot = async () => page.screenshot({ path: `${FILM}/${name}-${vp}-${String(step).padStart(2, "0")}.png` });
  await shoot();
  for (;;) {
    const before = await page.evaluate(() => Math.round(window.scrollY));
    const max = (await page.evaluate(probe)).maxY;
    if (before >= max) break;
    step++;
    const used = await wheelBy(page, stepPx);
    if (used === "scrollBy") method = "scrollBy";
    expected = Math.min(before + stepPx, max);
    const s = await page.evaluate(probe);
    const atBottom = s.y >= s.maxY - 2;
    if (!atBottom && Math.abs(s.y - expected) > MAX_POSITION_DRIFT) problems.push(`step ${step}: scrollY ${s.y}, expected ${expected} (jump of ${Math.abs(s.y - expected)} px)`);
    if (Math.abs(s.height - start.height) > MAX_HEIGHT_DRIFT) problems.push(`step ${step}: page height ${start.height} -> ${s.height}`);
    for (const c of s.covered) problems.push(`step ${step}: ${c}`);
    for (const p of s.pinned) {
      const b = pinnedBase.get(p.name) || { min: p.height, max: p.height };
      b.min = Math.min(b.min, p.height);
      b.max = Math.max(b.max, p.height);
      pinnedBase.set(p.name, b);
    }
    await shoot();
    if (step > 60) { problems.push("more than 60 scroll steps: the page keeps growing"); break; }
  }
  for (const [n, b] of pinnedBase) if (b.max - b.min > MAX_PINNED_HEIGHT_CHANGE) problems.push(`${n} changed height ${b.min} -> ${b.max} px while scrolling`);

  // The bottom: the footer must be reachable, not covered, and a finger-sized target on touch screens.
  const foot = await page.evaluate((min) => {
    const out = [];
    const vh = window.innerHeight, vw = window.innerWidth;
    for (const a of document.querySelectorAll("footer a, footer button")) {
      const r = a.getBoundingClientRect();
      const cut = r.top < 0 || r.bottom > vh + 1 || r.left < 0 || r.right > vw + 1;
      const hit = document.elementFromPoint(Math.min(vw - 1, Math.max(0, r.left + r.width / 2)), Math.min(vh - 1, Math.max(0, r.top + r.height / 2)));
      const covered = !hit || !(a.contains(hit) || hit.contains(a));
      out.push({ text: (a.textContent || a.getAttribute("href") || "").trim().slice(0, 30), h: Math.round(r.height), cut, covered });
    }
    return out;
  }, MIN_TOUCH_TARGET);
  for (const f of foot) {
    if (f.cut) problems.push(`footer link "${f.text}" is cut off at the bottom`);
    if (f.covered) problems.push(`footer link "${f.text}" is covered at the bottom`);
    if (touch && f.h < MIN_TOUCH_TARGET) problems.push(`footer link "${f.text}" is ${f.h} px tall, under ${MIN_TOUCH_TARGET} px`);
  }

  // Back up to the top once.
  for (let i = 0; i < 80; i++) {
    const y = await page.evaluate(() => Math.round(window.scrollY));
    if (y <= 0) break;
    await wheelBy(page, -stepPx);
  }
  const top = await page.evaluate(probe);
  if (top.y > 2) problems.push(`could not get back to the top: scrollY ${top.y}`);
  if (Math.abs(top.height - start.height) > MAX_HEIGHT_DRIFT) problems.push(`page height ${start.height} -> ${top.height} after the round trip`);

  const end = await page.evaluate(probe);
  if (end.cls >= 0) {
    const shift = end.cls - clsAtStart;
    if (shift > MAX_CLS) problems.push(`layout shift during the scroll: ${shift.toFixed(3)} (limit ${MAX_CLS})`);
    else if (shift > WARN_CLS) warnings.push(`layout shift ${shift.toFixed(3)} during the scroll (warns above ${WARN_CLS})`);
    if (clsAtStart > MAX_CLS) warnings.push(`layout shift on load ${clsAtStart.toFixed(3)}`);
  } else {
    warnings.push("this engine does not report layout shifts: height and position checks only");
  }
  testInfo.annotations.push({ type: `scroll ${name}`, description: `${step} steps (${method}), ${warnings.join("; ") || "no warnings"}` });
  return problems;
}


// WALK_ERROR: zero tolerance (her words 23 Dec 2026: "EVERYTHING WORKS AS INTENDED AND HAS NO BUGS NOR ERRORS").
// A console error, an uncaught page error, a failed request, a same-site 4xx/5xx or a broken image fails the walk.
// ALLOWED names a third-party message and why; it is empty because this site loads nothing from a third party.
const ALLOWED = [];
function watchErrors(page, { expect404 } = {}) {
  const found = [];
  const allowed = (text) => ALLOWED.some((a) => text.includes(a.match));
  const add = (kind, text) => !allowed(text) && found.push(`${kind}: ${text}`);
  const origin = () => new URL(page.url() === "about:blank" ? "http://x" : page.url()).origin;
  page.on("pageerror", (e) => add("pageerror", String(e)));
  page.on("console", (m) => ["error", "warning"].includes(m.type()) && add("console." + m.type(), `${m.text()} (${m.location().url})`));
  page.on("requestfailed", (r) => add("requestfailed", `${r.url()} ${r.failure()?.errorText}`));
  page.on("response", (r) => {
    const u = new URL(r.url());
    if (r.status() < 400) return;
    if (expect404 && u.pathname === expect404 && r.status() === 404) return; // the page this test asks for on purpose
    if (u.origin === origin() || u.hostname === "topbarz.com") add("http " + r.status(), r.url());
  });
  return {
    async finish(step) {
      const broken = await page.evaluate(() => [...document.images].filter((i) => !(i.complete && i.naturalWidth > 0)).map((i) => i.currentSrc || i.src));
      for (const b of broken) add("broken image", b);
      expect(found, `WALK_ERROR on ${step}:\n` + found.join("\n")).toEqual([]);
    },
  };
}

test("home: scroll top to bottom like a person, then every visible path", async ({ page }, testInfo) => {
  const watch = watchErrors(page);
  const posts = [];
  if (!(REAL && REAL_PROJECTS.has(testInfo.project.name))) {
    await page.route("**/api/lead", (route) => {
      posts.push(route.request().postData());
      return route.fulfill({ status: 200, contentType: "application/json", body: '{"ok":true}' });
    });
  }

  await page.goto("/");
  await expect(page.locator("h1")).toHaveText("Jump in the booth");
  const problems = await scrollWalk(page, testInfo, "home");
  expect(problems, "SCROLL_JUMP on the home page:\n" + problems.join("\n")).toEqual([]);

  // Every visible path. Links: each goes somewhere real.
  const links = await page.$$eval("a[href]", (as) => as.filter((a) => a.getBoundingClientRect().width > 0).map((a) => a.getAttribute("href")));
  expect(links.length).toBeGreaterThan(0);
  for (const href of new Set(links)) {
    if (href.startsWith("mailto:")) expect(href).toMatch(/^mailto:[^@\s]+@[^@\s]+\.[a-z]+/i);
    else if (href.startsWith("#")) await expect(page.locator(href)).toHaveCount(1);
    else expect((await page.request.get(new URL(href, page.url()).toString())).status(), href).toBe(200);
  }
  // Buttons outside the form: each one does something the visitor can see (the hero buttons take her to the form).
  await page.evaluate(() => window.scrollTo(0, 0));
  const hero = page.locator("button:visible").filter({ hasText: /JUMP IN THE BOOTH/i });
  const heroCount = await hero.count();
  for (let i = 0; i < heroCount; i++) {
    await page.evaluate(() => window.scrollTo(0, 0));
    await stillAt(page);
    await hero.nth(i).click();
    await expect(page.locator("#reserve").getByRole("heading", { name: "Reserve the booth" })).toBeInViewport();
  }

  // The booth form, one marked TEST entry. Each step must leave the visitor looking at the form, not at empty space.
  const reserve = page.locator("#reserve");
  const looking = async (what) => {
    await stillAt(page);
    const inView = await page.evaluate(() => {
      const r = document.querySelector("#reserve").getBoundingClientRect();
      return r.bottom > 80 && r.top < window.innerHeight - 80;
    });
    expect(inView, `after ${what} the form is not on screen`).toBe(true);
  };
  await reserve.scrollIntoViewIfNeeded();
  await reserve.getByRole("button", { name: /Next: customize the booth/ }).click();
  await looking("step 1");
  await reserve.getByRole("button", { name: /Next: the experience/ }).click();
  await looking("step 2");
  const who = `TEST walk ${testInfo.project.name}`;
  await reserve.getByLabel("Your name (required)").fill(who);
  await reserve.getByLabel("Email (required)").fill("seq.taylor@gmail.com");
  await page.getByRole("button", { name: "Request the booth" }).click();
  await expect(reserve.getByText("You are in.")).toBeVisible({ timeout: 20000 });
  await looking("sending");
  await page.screenshot({ path: `${FILM}/home-${testInfo.project.name}-thanks.png` });
  if (!REAL) {
    expect(posts).toHaveLength(1);
    expect(JSON.parse(posts[0]).name).toBe(who);
  }
  await watch.finish("home");
});

test("a page that does not exist: scroll it, and the way home works", async ({ page }, testInfo) => {
  const watch = watchErrors(page, { expect404: "/nope-404-check" });
  const res = await page.goto("/nope-404-check");
  expect(res.status()).toBe(404);
  const problems = await scrollWalk(page, testInfo, "notfound");
  expect(problems, "SCROLL_JUMP on the not-found page:\n" + problems.join("\n")).toEqual([]);
  await page.getByRole("link", { name: "Jump in the booth" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator("h1")).toHaveText("Jump in the booth");
  await watch.finish("not-found");
});
