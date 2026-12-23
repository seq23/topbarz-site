import { test, expect } from "@playwright/test";
import { scrollWalk, watchErrors, installObservers, stillAt, FILM } from "./walk-lib.mjs";

// The scroll walk (walk-scroll-standard, 23 Dec 2026), run by playwright.walk.config.mjs:
// a real visitor arrives, scrolls the whole page like a person (wheel steps of 70% of the screen, 250 ms pause),
// taps every visible path and fills the booth form with a marked TEST entry. Stop SCROLL_JUMP when the page moves under her.
// CI stubs /api/lead (nothing real is sent). WALK_REAL_SUBMIT=1 with WALK_BASE_URL sends ONE marked TEST on two projects.

const REAL = process.env.WALK_REAL_SUBMIT === "1" && !!process.env.WALK_BASE_URL;
const REAL_PROJECTS = new Set(["phone-chromium", "phone-webkit"]); // the limit is 5 an hour per visitor

test.beforeEach(async ({ page }) => installObservers(page));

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
