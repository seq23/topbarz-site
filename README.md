# topbarz-site

Top Barz's main site, served by the Cloudflare Pages project `topbarz-site` at topbarz.com and www.topbarz.com (and topbarz.xyz once that domain is recovered; its Cloudflare zone already points here).

`public/` is the built bundle pulled from the live deployment on 18 Dec 2026; the original React source was not kept. Small text edits are made in `public/app.js`.

- `npm run check`: the site names no dead mailbox and every file it loads exists.
- `npm run deploy`: runs the check, then deploys `public/` to production.

DNS for both domains is on Cloudflare (account SL Taylor). 
## The request form

The page posts to its own `/api/lead` (`functions/api/lead.js`, logic in `functions/_lib/lead.js`). The function checks every field again, refuses other websites' posts, counts per visitor (hashed address, 5 an hour) and per day (150) in the D1 database `topbarz-limits` (binding `LIMITS_DB`, one atomic statement per counter, schema in `migrations/`, apply with `npm run migrate`), drops bots that fill the hidden `tb_hp` field, then forwards to the Google Apps Script that files the request, with a shared `token` field. The page shows "You are in." only when the script's reply says the request was filed; anything else shows the email fallback. If the counter database cannot be read the function refuses (503 `unavailable`); if a secret is missing it refuses with 503 `not_configured`.

- **Secrets** (Pages secrets, never in the repo): `LEAD_ENDPOINT` (the address of the lead script in the info account's Drive, see `docs/lead-intake-script.md`; vault `TOPBARZ_LEAD_ENDPOINT`) and `LEAD_TOKEN` (still required and sent, the script ignores it; vault `TOPBARZ_LEAD_TOKEN`). Set with `wrangler pages secret put <NAME> --project-name topbarz-site` for production; preview deployments take the same two names as secret variables in the Pages project settings (the `wrangler pages secret` command has no preview flag). Where the lead script lives and how to change it: `docs/lead-intake-script.md`.
- `npm run test:unit`: the function's behaviour with fakes. `npm run test:route`: the real route under `wrangler pages dev` with a stand-in script.
- `npm run deploy` runs the check and unit tests, uploads, then `npm run live-check` against https://topbarz.com: unknown paths must answer 404 on every sample, robots.txt and sitemap.xml must be real files, and `/api/lead` must be deployed. A fresh deploy takes a few seconds to reach every edge, so the check needs two clean rounds in a row.
- `wrangler.toml` is the source of truth for the Pages project's bindings (the project had none set in the dashboard).
