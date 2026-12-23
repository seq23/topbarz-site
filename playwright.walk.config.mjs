import { defineConfig, devices } from "@playwright/test";

// The scroll walk (walk-scroll-standard, 23 Dec 2026): every page, at phone 390, tablet 820 and desktop 1440,
// in Chromium and WebKit, with a filmstrip (filmstrip/) and a video per test (test-results/).
const sizes = {
  phone: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
  tablet: { viewport: { width: 820, height: 1180 }, isMobile: true, hasTouch: true },
  desktop: { viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false },
};
const engines = { chromium: devices["Desktop Chrome"], webkit: devices["Desktop Safari"] };

const projects = [];
for (const [engine, base] of Object.entries(engines)) {
  for (const [size, opts] of Object.entries(sizes)) {
    projects.push({
      name: `${size}-${engine}`,
      use: { ...base, ...opts, browserName: engine, video: "on" },
    });
  }
}

export default defineConfig({
  testDir: "tests",
  testMatch: ["walk.spec.mjs", "walk-faults.spec.mjs"],
  timeout: 120000,
  retries: 0,
  reporter: [["list"]],
  // WALK_BASE_URL walks a deployed preview instead of the local Pages server.
  webServer: process.env.WALK_BASE_URL
    ? undefined
    : {
        command: "npx wrangler pages dev public --port 8788 --ip 127.0.0.1",
        url: "http://127.0.0.1:8788/",
        reuseExistingServer: !process.env.CI,
        timeout: 120000,
      },
  use: { baseURL: process.env.WALK_BASE_URL || "http://127.0.0.1:8788" },
  projects,
});
