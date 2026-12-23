// Fails the deploy if the site still names the dead .xyz mailbox, or if a file the page loads is missing.
import { readFileSync, existsSync } from "node:fs";
const js = readFileSync("public/app.js", "utf8");
const html = readFileSync("public/index.html", "utf8");
const fail = (m) => { console.error("NAMED STOP [SITE_CHECK] " + m); process.exit(1); };
if (/info@topbarz\.xyz/.test(js)) fail("public/app.js still shows info@topbarz.xyz (its mailbox is dead); use info@topbarz.com");
for (const f of ["app.js", "app.css"]) if (!html.includes("/" + f) || !existsSync("public/" + f)) fail("index.html must load /" + f + " and the file must exist");
const assets = [...js.matchAll(/\.\/assets\/([A-Za-z0-9._-]+)/g)];
if (!assets.length) fail("public/app.js contains no asset references");
for (const m of assets) if (!existsSync("public/assets/" + m[1])) fail("missing image public/assets/" + m[1]);
// Search and sharing basics: the shell names its canonical address and share image, and the crawler files exist.
const canon = html.match(/<link rel="canonical" href="([^"]+)"/);
if (!canon) fail("index.html has no canonical link");
const og = html.match(/property="og:image" content="https:\/\/topbarz\.com\/([^"]+)"/);
if (!og) fail("index.html has no og:image on topbarz.com");
if (!existsSync("public/" + og[1])) fail("og:image file missing: public/" + og[1]);
for (const f of ["robots.txt", "sitemap.xml", "404.html", "favicon.svg"]) if (!existsSync("public/" + f)) fail("missing public/" + f);
if (!/<h1>/.test(html)) fail("index.html has no static h1 for crawlers and no-JS visitors");
console.log(`site check ok (${assets.length} asset references checked)`);
