# Closing the old open Apps Script address

The "Reserve the booth" form posts to our own `/api/lead`, which forwards each request to the Google Apps Script that files it. Until the script checks a shared token, anyone who knows the script's address can still post to it directly and fill the sheet. This page is the change that closes that.

The function already sends the token in every post, as the field `token` in the JSON body. The script ignores fields it does not know, so nothing changes until you paste the check below. Do it in this order so no request is ever refused:

1. In the script editor: Project Settings (the gear), Script Properties, Add script property. Name `LEAD_TOKEN`. Value: the token you were sent (it is kept in our vault as `TOPBARZ_LEAD_TOKEN` and in the site's Pages secret `LEAD_TOKEN`; it is never written in this repo).
2. At the top of your `doPost(e)`, before anything is written to the sheet, paste:

```js
function doPost(e) {
  var data;
  try { data = JSON.parse(e.postData.contents); } catch (err) { data = null; }
  var expected = PropertiesService.getScriptProperties().getProperty('LEAD_TOKEN');
  if (!expected || !data || data.token !== expected) {
    // Apps Script cannot set a 403; a reply that says ok:false is enough, the website treats it as not delivered.
    return ContentService.createTextOutput(JSON.stringify({ ok: false, error: 'forbidden' }))
      .setMimeType(ContentService.MimeType.JSON);
  }
  delete data.token; // so the token is never written into the sheet
  // ... your existing code continues here, using `data` instead of parsing the body again
}
```

3. Deploy: Deploy, Manage deployments, the pencil on your current deployment, Version: New version, Deploy. Keep the same deployment so the address does not change.

How to check it worked: a post to the script's address without the token should now answer `{"ok":false,"error":"forbidden"}` and add no row; the website form should still show "You are in." and add a row.

If the form shows the email fallback after you deploy, the pasted token and the site's token differ: ask for the token again and re-paste it.
