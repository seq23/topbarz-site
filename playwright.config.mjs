import { defineConfig, devices } from "@playwright/test";

// Serves public/ with wrangler pages dev, which applies _headers and 404.html the way Cloudflare Pages does.
export default defineConfig({
  testDir: "tests",
  testMatch: "**/*.spec.mjs",
  testIgnore: ["walk.spec.mjs", "walk-faults.spec.mjs"], // the scroll walk and its fault proofs have their own config (playwright.walk.config.mjs)
  timeout: 60000,
  retries: 0,
  reporter: [["list"]],
  webServer: {
    command: "npx wrangler pages dev public --port 8788 --ip 127.0.0.1",
    url: "http://127.0.0.1:8788/",
    reuseExistingServer: !process.env.CI,
    timeout: 120000,
  },
  use: { baseURL: "http://127.0.0.1:8788", channel: process.env.PW_CHANNEL || undefined },
  projects: [
    { name: "phone-390", use: { ...devices["iPhone 13"], browserName: "chromium", viewport: { width: 390, height: 844 } } },
    { name: "phone-320", use: { ...devices["iPhone 13"], browserName: "chromium", viewport: { width: 320, height: 640 } } },
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } } },
  ],
});
