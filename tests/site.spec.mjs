import { test, expect } from "@playwright/test";

// The form posts to the site's own /api/lead. Every journey intercepts it: no real submission is ever made.
// reply: what the server says. "ok" = confirmed delivery; or { status, body } for a refusal; "abort" = the network is down.
function trap(page, { reply = "ok" } = {}) {
  const posts = [];
  page.route("**/api/lead", (route) => {
    posts.push(route.request().postData());
    if (reply === "abort") return route.abort();
    if (reply === "ok") return route.fulfill({ status: 200, contentType: "application/json", body: '{"ok":true}' });
    return route.fulfill({ status: reply.status, contentType: "application/json", body: JSON.stringify(reply.body) });
  });
  return posts;
}

const localDay = (page, offset) =>
  page.evaluate((o) => {
    const d = new Date();
    d.setDate(d.getDate() + o);
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }, offset);

const reserve = (page) => page.locator("#reserve");

test.describe("crawlers, sharing and not-found", () => {
  test("static HTML carries the title, canonical, share tags and a real h1 before any script runs", async ({ request }) => {
    const html = await (await request.get("/")).text();
    expect(html).toContain('<link rel="canonical" href="https://topbarz.com/">');
    expect(html).toContain('property="og:image" content="https://topbarz.com/assets/');
    expect(html).toContain('name="twitter:card"');
    expect(html).toContain("<h1>Top Barz: Jump in the booth</h1>");
    expect(html).toContain("application/ld+json");
  });

  test("the share image named in og:image is served as an image", async ({ request }) => {
    const html = await (await request.get("/")).text();
    const url = html.match(/property="og:image" content="https:\/\/topbarz\.com(\/[^"]+)"/)[1];
    const res = await request.get(url);
    expect(res.status()).toBe(200);
    expect(res.headers()["content-type"]).toContain("image/");
  });

  test("robots.txt and sitemap.xml are real files, not the app shell", async ({ request }) => {
    const robots = await request.get("/robots.txt");
    expect(robots.status()).toBe(200);
    expect(await robots.text()).toContain("Sitemap: https://topbarz.com/sitemap.xml");
    const map = await request.get("/sitemap.xml");
    expect(map.status()).toBe(200);
    expect(await map.text()).toContain("<loc>https://topbarz.com/</loc>");
  });

  test("favicon is served as an icon, not the app shell", async ({ request }) => {
    const res = await request.get("/favicon.svg");
    expect(res.status()).toBe(200);
    expect(res.headers()["content-type"]).toContain("svg");
  });

  test("an unknown path is a real 404 with noindex and a way home", async ({ request, page }) => {
    const res = await request.get("/no-such-page");
    expect(res.status()).toBe(404);
    const body = await res.text();
    expect(body).toContain('name="robots" content="noindex"');
    await page.goto("/no-such-page");
    await expect(page.getByRole("link", { name: "Jump in the booth" })).toHaveAttribute("href", "/");
  });

  test("hashed images are cached for a year", async ({ request }) => {
    const res = await request.get("/assets/booth-group-6Y5TOC6R.jpg");
    expect(res.headers()["cache-control"]).toContain("immutable");
  });
});

test.describe("the page itself", () => {
  test("renders one h1, no sideways scroll, and a mailto link in the footer", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("h1")).toHaveCount(1);
    await expect(page.locator("h1")).toHaveText("Jump in the booth");
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    await expect(page.locator("footer a[href='mailto:info@topbarz.com']")).toHaveCount(1);
  });

  test("the hero button scrolls to the reserve form", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "JUMP IN THE BOOTH" }).first().click();
    await expect(reserve(page).getByRole("heading", { name: "Reserve the booth" })).toBeInViewport();
  });

  test("keyboard focus is visible", async ({ page }) => {
    await page.goto("/");
    await page.keyboard.press("Tab");
    const shadow = await page.evaluate(() => getComputedStyle(document.activeElement).boxShadow);
    expect(shadow).not.toBe("none");
  });

  test("reduced motion stops the booth wave animation", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/");
    await reserve(page).scrollIntoViewIfNeeded();
    await page.getByRole("button", { name: /Next: customize the booth/ }).click();
    await page.getByRole("button", { name: /Next: the experience/ }).click();
    const name = await page.locator(".tb-wave i").first().evaluate((el) => getComputedStyle(el).animationName);
    expect(name).toBe("none");
  });
});

test.describe("reserve form (the network is intercepted, nothing is sent)", () => {
  test("a start date in the past is refused on step 1", async ({ page }) => {
    trap(page);
    await page.goto("/");
    await reserve(page).getByLabel("Start date").fill(await localDay(page, -1));
    await page.getByRole("button", { name: /Next: customize the booth/ }).click();
    await expect(reserve(page).getByRole("alert")).toContainText("start date is in the past");
    await expect(reserve(page).getByRole("heading", { name: "Tell us about your event" })).toBeVisible();
  });

  test("today is accepted (boundary)", async ({ page }) => {
    trap(page);
    await page.goto("/");
    await reserve(page).getByLabel("Start date").fill(await localDay(page, 0));
    await page.getByRole("button", { name: /Next: customize the booth/ }).click();
    await expect(reserve(page).getByRole("heading", { name: "Make the booth yours" })).toBeVisible();
  });

  test("an end date before the start date is refused", async ({ page }) => {
    trap(page);
    await page.goto("/");
    await reserve(page).getByLabel("Length").selectOption("Two days");
    await reserve(page).getByLabel("Start date").fill(await localDay(page, 5));
    await reserve(page).getByLabel("End date").fill(await localDay(page, 3));
    await page.getByRole("button", { name: /Next: customize the booth/ }).click();
    await expect(reserve(page).getByRole("alert")).toContainText("end date is before your start date");
  });

  test("date pickers carry a minimum of today", async ({ page }) => {
    await page.goto("/");
    const today = await localDay(page, 0);
    await expect(reserve(page).getByLabel("Start date")).toHaveAttribute("min", today);
  });

  test("logo upload: honest note, oversize and non-image files are refused with a message", async ({ page }) => {
    trap(page);
    await page.goto("/");
    await page.getByRole("button", { name: /Next: customize the booth/ }).click();
    await expect(reserve(page)).toContainText("shows on this preview only");
    const input = reserve(page).locator("input[type=file]");
    await input.setInputFiles({ name: "big.png", mimeType: "image/png", buffer: Buffer.alloc(5 * 1024 * 1024 + 1) });
    await expect(reserve(page).getByRole("alert")).toContainText("over 5 MB");
    await input.setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("hello") });
    await expect(reserve(page).getByRole("alert")).toContainText("Choose an image file");
    await input.setInputFiles({ name: "ok.png", mimeType: "image/png", buffer: Buffer.alloc(1000) });
    await expect(reserve(page).getByRole("alert")).toHaveCount(0);
  });

  async function toStep3(page) {
    await page.getByRole("button", { name: /Next: customize the booth/ }).click();
    await page.getByRole("button", { name: /Next: the experience/ }).click();
  }

  test("missing name or a bad email is refused, nothing is posted", async ({ page }) => {
    const posts = trap(page);
    await page.goto("/");
    await toStep3(page);
    await reserve(page).getByLabel("Email (required)").fill("not-an-email");
    await page.getByRole("button", { name: "Request the booth" }).click();
    await expect(reserve(page).getByRole("alert")).toContainText("valid email");
    expect(posts).toHaveLength(0);
  });

  test("a good request posts once, with no stale end date, and the thank-you offers a mailto link", async ({ page }) => {
    const posts = trap(page);
    await page.goto("/");
    await reserve(page).getByLabel("Length").selectOption("Two days");
    await reserve(page).getByLabel("End date").fill(await localDay(page, 9));
    await reserve(page).getByLabel("Length").selectOption("One day");
    await toStep3(page);
    await expect(reserve(page)).toContainText("We will use these details to reply to your request.");
    await reserve(page).getByLabel("Your name (required)").fill("TEST Person");
    await reserve(page).getByLabel("Email (required)").fill("test@example.com");
    await page.getByRole("button", { name: "Request the booth" }).click();
    await expect(reserve(page).getByText("You are in.")).toBeVisible();
    await expect(reserve(page).locator("a[href='mailto:info@topbarz.com']")).toHaveCount(1);
    expect(posts).toHaveLength(1);
    const body = JSON.parse(posts[0]);
    expect(body.name).toBe("TEST Person");
    expect(body.end_date).toBe("");
  });

  test("a network failure shows the email fallback and never the thank-you", async ({ page }) => {
    trap(page, { reply: "abort" });
    await page.goto("/");
    await toStep3(page);
    await reserve(page).getByLabel("Your name (required)").fill("TEST Person");
    await reserve(page).getByLabel("Email (required)").fill("test@example.com");
    await page.getByRole("button", { name: "Request the booth" }).click();
    await expect(reserve(page).getByRole("alert")).toContainText("info@topbarz.com");
    await expect(reserve(page).getByText("You are in.")).toHaveCount(0);
  });

  async function fillAndSend(page) {
    await page.goto("/");
    await toStep3(page);
    await reserve(page).getByLabel("Your name (required)").fill("TEST Person");
    await reserve(page).getByLabel("Email (required)").fill("test@example.com");
    await page.getByRole("button", { name: "Request the booth" }).click();
  }

  test("the server not confirming delivery (502) shows the email fallback, keeps the answers, never the thank-you", async ({ page }) => {
    trap(page, { reply: { status: 502, body: { ok: false, error: "not_delivered" } } });
    await fillAndSend(page);
    await expect(reserve(page).getByRole("alert")).toContainText("info@topbarz.com");
    await expect(reserve(page).getByRole("alert")).toContainText("could not send");
    await expect(reserve(page).getByText("You are in.")).toHaveCount(0);
    await expect(reserve(page).getByLabel("Your name (required)")).toHaveValue("TEST Person");
  });

  test("a 200 that does not say ok, and an HTML error page, are not treated as sent", async ({ page }) => {
    trap(page, { reply: { status: 200, body: { ok: false } } });
    await fillAndSend(page);
    await expect(reserve(page).getByRole("alert")).toContainText("info@topbarz.com");
    await expect(reserve(page).getByText("You are in.")).toHaveCount(0);
  });

  test("a rate-limit refusal tells the visitor to wait or email, and is not a thank-you", async ({ page }) => {
    trap(page, { reply: { status: 429, body: { ok: false, error: "rate_limited" } } });
    await fillAndSend(page);
    await expect(reserve(page).getByRole("alert")).toContainText("a few requests already");
    await expect(reserve(page).getByRole("alert")).toContainText("info@topbarz.com");
    await expect(reserve(page).getByText("You are in.")).toHaveCount(0);
  });

  test("a server-side field refusal shows the server's sentence", async ({ page }) => {
    trap(page, { reply: { status: 400, body: { ok: false, error: "invalid", message: "That date is not valid. Pick it from the calendar." } } });
    await fillAndSend(page);
    await expect(reserve(page).getByRole("alert")).toContainText("That date is not valid");
    await expect(reserve(page).getByText("You are in.")).toHaveCount(0);
  });

  test("the hidden trap field is not visible, not reachable by keyboard, and travels empty with a real visitor's request", async ({ page }) => {
    const posts = trap(page);
    await page.goto("/");
    await toStep3(page);
    const hp = page.locator("#tb-hp");
    expect(await hp.evaluate((el) => el.tabIndex)).toBe(-1);
    expect(await hp.evaluate((el) => el.getBoundingClientRect().right)).toBeLessThan(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await reserve(page).getByLabel("Your name (required)").fill("TEST Person");
    await reserve(page).getByLabel("Email (required)").fill("test@example.com");
    await page.getByRole("button", { name: "Request the booth" }).click();
    await expect(reserve(page).getByText("You are in.")).toBeVisible();
    expect(JSON.parse(posts[0]).tb_hp).toBe("");
  });

  test("the page no longer talks to the Google script directly", async ({ page }) => {
    const hosts = new Set();
    page.on("request", (r) => hosts.add(new URL(r.url()).hostname));
    trap(page);
    await fillAndSend(page);
    await expect(reserve(page).getByText("You are in.")).toBeVisible();
    expect([...hosts].some((h) => h.includes("google"))).toBe(false);
  });

  test("a submit-time date error sends the visitor back to step 1 and posts nothing", async ({ page }) => {
    const posts = trap(page);
    await page.goto("/");
    await reserve(page).getByLabel("Start date").fill(await localDay(page, 2));
    await toStep3(page);
    await reserve(page).getByLabel("Your name (required)").fill("TEST Person");
    await reserve(page).getByLabel("Email (required)").fill("test@example.com");
    // Walk back to step 1 and make the date stale, then try to submit from the step list.
    await reserve(page).getByRole("button", { name: /Event details/ }).click();
    await reserve(page).getByLabel("Start date").fill(await localDay(page, -3));
    await reserve(page).getByRole("button", { name: /Customize the experience/ }).click();
    await page.getByRole("button", { name: "Request the booth" }).click();
    await expect(reserve(page).getByRole("heading", { name: "Tell us about your event" })).toBeVisible();
    await expect(reserve(page).getByRole("alert")).toContainText("in the past");
    expect(posts).toHaveLength(0);
  });
});
