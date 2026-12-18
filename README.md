# topbarz-site

Top Barz's main site, served by the Cloudflare Pages project `topbarz-site` at topbarz.com and www.topbarz.com (and topbarz.xyz once that domain is recovered; its Cloudflare zone already points here).

`public/` is the built bundle pulled from the live deployment on 18 Dec 2026; the original React source was not kept. Small text edits are made in `public/app.js`.

- `npm run check`: the site names no dead mailbox and every file it loads exists.
- `npm run deploy`: runs the check, then deploys `public/` to production.

DNS for both domains is on Cloudflare (account SL Taylor). The form posts to a Google Apps Script.
