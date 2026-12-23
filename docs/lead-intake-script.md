# Where the booth requests land

The "Reserve the booth" form posts to our own `/api/lead`, which forwards each request to a Google Apps Script web app. That script and its sheet live in the Drive of the West Peek Ventures info account, in the sheet "Top Barz booth requests". Scooter has the sheet shared with him as an editor and has nothing to set up.

- **What the script does:** `doPost` reads the JSON, files one row (a `received_at` column plus the form fields, as text), and answers `{"ok":true}`. A body without a name or email, or any failure, answers `{"ok":false,...}` and the website shows the email fallback. It sends no email. The source is `docs/lead-intake.gs`; it is a bound script, so it is pasted into the sheet's Extensions, Apps Script.
- **The address is the secret.** The web app is deployed as "Execute as: the info account, Who has access: Anyone". Its address is never written in this repo. It is the Pages secret `LEAD_ENDPOINT` (production and preview) and the vault entry `TOPBARZ_LEAD_ENDPOINT`.
- **`LEAD_TOKEN`** is still sent in every post and still has to be set (the function refuses to run without it), but this script ignores it and never writes it down.
- **To change the script:** open the sheet while signed in as the info account, edit the script, then Deploy, Manage deployments, the pencil, Version: New version, Deploy. Keep the same deployment so the address does not change. A brand-new deployment gives a new address: put it in `LEAD_ENDPOINT` (both environments), the vault entry, and redeploy the site.
- **How to check it:** post a request marked TEST to `/api/lead`; it answers `{"ok":true}` and one new row appears in the sheet. Mark that row test afterwards.
