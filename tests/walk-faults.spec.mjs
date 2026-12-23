import { test, expect } from "@playwright/test";
import { scrollWalk, watchErrors, installObservers } from "./walk-lib.mjs";

// Proof that each check of the walk goes red on the exact fault it claims to catch (and stays green on a clean page).
// The fixtures are tiny pages served from a made-up origin; nothing here touches the real site.

const ORIGIN = "https://fault.test";
const sections = (n = 10) => Array.from({ length: n }, (_, i) => `<section style="height:600px;border-bottom:1px solid #444"><h2>Section ${i}</h2><button id="b${i}">Button ${i}</button></section>`).join("");
const page_ = (head, body, foot = "<footer><a href='mailto:a@b.co' style='display:inline-block;padding:20px'>a@b.co</a></footer>") =>
  `<!doctype html><html><head><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">${head}</head><body style="margin:0;font:16px sans-serif">${body}${foot}</body></html>`;

async function serve(page, html, extra) {
  await page.route(`${ORIGIN}/**`, (route) => {
    const u = new URL(route.request().url());
    if (extra && extra(u, route)) return;
    return route.fulfill({ status: 200, contentType: "text/html", body: html });
  });
  await page.goto(`${ORIGIN}/`);
}

test.beforeEach(async ({ page }) => installObservers(page));

// WALK_ERROR watcher.
const errorCases = [
  ["a console error", "<script>console.error('boom')</script>", /console\.error: boom/],
  ["an uncaught page error", "<script>setTimeout(() => { throw new Error('uncaught thing') }, 50)</script>", /pageerror: .*uncaught thing/],
  ["a same-site 500", "<script>fetch('/api/broken')</script>", /http 500/],
  ["a same-site 404 that nobody asked for", "<script>fetch('/missing.json')</script>", /http 404/],
  ["a broken image", "<img alt='x' src='data:image/png;base64,AAAA'>", /broken image/],
];
for (const [name, body, want] of errorCases) {
  test(`WALK_ERROR: ${name} fails the walk`, async ({ page }) => {
    const watch = watchErrors(page);
    await serve(page, page_("", body), (u, route) => {
      if (u.pathname === "/api/broken") return route.fulfill({ status: 500, body: "x" }), true;
      if (u.pathname === "/missing.json") return route.fulfill({ status: 404, body: "x" }), true;
    });
    await page.waitForTimeout(300);
    await expect(watch.finish("fixture")).rejects.toThrow(want);
  });
}

test("WALK_ERROR: a failed request fails the walk", async ({ page }) => {
  const watch = watchErrors(page);
  await serve(page, page_("", "<script>fetch('/api/dropped').catch(() => {})</script>"), (u, route) => {
    if (u.pathname === "/api/dropped") return route.abort("connectionreset"), true;
  });
  await page.waitForTimeout(300);
  await expect(watch.finish("fixture")).rejects.toThrow(/requestfailed/);
});

test("WALK_ERROR: a clean page passes, and the 404 asked for on purpose is allowed", async ({ page }) => {
  const watch = watchErrors(page, { expect404: "/" });
  await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ status: new URL(route.request().url()).pathname === "/" ? 404 : 200, contentType: "text/html", body: page_("", "<h1>Not found</h1>") }));
  await page.goto(`${ORIGIN}/`);
  await watch.finish("fixture");
});

// SCROLL_JUMP checks.
test("SCROLL_JUMP: a clean tall page walks with no problems", async ({ page }, testInfo) => {
  await serve(page, page_("", sections()));
  expect(await scrollWalk(page, testInfo, "fault-clean")).toEqual([]);
});

test("SCROLL_JUMP: a page that moves the visitor back is caught", async ({ page }, testInfo) => {
  const head = "<script>let done=false;addEventListener('scroll',()=>{if(!done&&scrollY>700){done=true;scrollBy(0,-300)}})</script>";
  await serve(page, page_(head, sections()));
  expect((await scrollWalk(page, testInfo, "fault-jump")).join("\n")).toMatch(/scrollY \d+, expected \d+ \(jump of/);
});

test("SCROLL_JUMP: a page that grows while scrolling is caught", async ({ page }, testInfo) => {
  const head = "<script>let done=false;addEventListener('scroll',()=>{if(!done&&scrollY>300){done=true;const d=document.createElement('div');d.style.height='400px';document.body.appendChild(d)}})</script>";
  await serve(page, page_(head, sections()));
  expect((await scrollWalk(page, testInfo, "fault-grow")).join("\n")).toMatch(/page height \d+ -> \d+/);
});

test("SCROLL_JUMP: a pinned bar that covers a control is caught", async ({ page }, testInfo) => {
  const body = "<div style='position:fixed;left:0;right:0;bottom:0;height:260px;background:#c00;z-index:5'>cookie bar</div>" + sections();
  await serve(page, page_("", body));
  expect((await scrollWalk(page, testInfo, "fault-covered")).join("\n")).toMatch(/is covered by/);
});

test("SCROLL_JUMP: a sticky header that changes height is caught", async ({ page }, testInfo) => {
  const head = "<script>addEventListener('scroll',()=>{document.getElementById('hd').style.height=(scrollY>200?90:50)+'px'})</script>";
  await serve(page, page_(head, "<header id='hd' style='position:sticky;top:0;height:50px;background:#222;color:#fff'>menu</header>" + sections()));
  expect((await scrollWalk(page, testInfo, "fault-pinned")).join("\n")).toMatch(/changed height 50 -> 90/);
});

test("SCROLL_JUMP: a footer link smaller than a finger is caught on touch screens only", async ({ page }, testInfo) => {
  await serve(page, page_("", sections(3), "<footer style='padding:20px'><a href='mailto:a@b.co'>a@b.co</a></footer>"));
  const problems = (await scrollWalk(page, testInfo, "fault-small")).join("\n");
  if (/^(phone|tablet)/.test(testInfo.project.name)) expect(problems).toMatch(/footer link "a@b.co" is \d+ px tall, under 44 px/);
  else expect(problems).not.toMatch(/under 44 px/);
});

test("SCROLL_JUMP: layout shift above the limit is caught (engines that report it)", async ({ page, browserName }, testInfo) => {
  test.skip(browserName !== "chromium", "WebKit does not report layout shifts: the walk warns and uses the height and position checks");
  const head = "<style>html,body{overflow-anchor:none}</style><script>let done=false;addEventListener('scroll',()=>{if(!done&&scrollY>100){done=true;setTimeout(()=>{document.getElementById('top').style.height='500px'},0)}})</script>";
  await serve(page, page_(head, "<div id='top' style='height:0'></div>" + sections()));
  expect((await scrollWalk(page, testInfo, "fault-cls")).join("\n")).toMatch(/layout shift during the scroll/);
});

test("WALK_ERROR: the allowed 404 does not hide a different 404 on the same page", async ({ page }) => {
  const watch = watchErrors(page, { expect404: "/" });
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    return route.fulfill({ status: path === "/" || path === "/missing.json" ? 404 : 200, contentType: "text/html", body: page_("", "<script>fetch('/missing.json')</script>") });
  });
  await page.goto(`${ORIGIN}/`);
  await page.waitForTimeout(300);
  await expect(watch.finish("fixture")).rejects.toThrow(/missing\.json/);
});
