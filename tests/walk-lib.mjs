import { expect } from "@playwright/test";
import { mkdirSync } from "node:fs";

// Shared by the walk (walk.spec.mjs) and the proof that each check catches its fault (walk-faults.spec.mjs).
export const FILM = "filmstrip";
mkdirSync(FILM, { recursive: true });

const MAX_CLS = 0.1; // above: fail. 0.05 to 0.1: warn only (25% margin rule)
const WARN_CLS = 0.05;
const MAX_POSITION_DRIFT = 24; // px
const MAX_HEIGHT_DRIFT = 24; // px
const MAX_PINNED_HEIGHT_CHANGE = 8; // px
const MIN_TOUCH_TARGET = 44; // px, phone and tablet

export async function installObservers(page) {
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
}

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

export async function settleLoad(page) {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForLoadState("networkidle");
}

// Wait until the page has stopped moving (smooth scrolling, momentum): four equal reads in a row, 80 ms apart.
// WebKit animates a wheel step, and starts late, so a single equal pair is not "still".
export async function stillAt(page) {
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

export async function scrollWalk(page, testInfo, name) {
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
export function watchErrors(page, { expect404 } = {}) {
  const found = [];
  const allowed = (text) => ALLOWED.some((a) => text.includes(a.match));
  const add = (kind, text) => !allowed(text) && found.push(`${kind}: ${text}`);
  const origin = () => new URL(page.url() === "about:blank" ? "http://x" : page.url()).origin;
  page.on("pageerror", (e) => add("pageerror", String(e)));
  page.on("console", (m) => {
    if (!["error", "warning"].includes(m.type())) return;
    // The browser logs "Failed to load resource ... 404" for the not-found page this test asks for on purpose: that one line only.
    const own = expect404 && new URL(m.location().url || "http://x").pathname === expect404 && /Failed to load resource.*\b404\b/.test(m.text());
    if (!own) add("console." + m.type(), `${m.text()} (${m.location().url})`);
  });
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

