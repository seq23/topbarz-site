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
console.log(`site check ok (${assets.length} asset references checked)`);
