// Top Barz booth requests: receives the JSON that topbarz.com/api/lead forwards and files one row per request.
// Runs as the West Peek Ventures info account, bound to the sheet "Top Barz booth requests". The web-app address is the secret.
var FIELDS = [
  'name', 'email', 'phone', 'event_type', 'start_date', 'end_date', 'start_time', 'end_time',
  'address', 'length', 'booth_mode', 'top_sign_text', 'vinyl_color', 'logo_uploaded',
  'genre', 'beats', 'add_ons', 'budget', 'payment_terms', 'notes'
];

function reply(ok, error) {
  var body = ok ? { ok: true } : { ok: false, error: error };
  return ContentService.createTextOutput(JSON.stringify(body)).setMimeType(ContentService.MimeType.JSON);
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
    var data = JSON.parse(e.postData.contents);
    if (!data || typeof data !== 'object' || !data.name || !data.email) return reply(false, 'bad_request');
    var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheets()[0];
    if (sheet.getLastRow() === 0) {
      sheet.appendRow(['received_at'].concat(FIELDS));
      sheet.setFrozenRows(1);
    }
    var row = [new Date().toISOString()];
    FIELDS.forEach(function (k) { row.push(data[k] === undefined || data[k] === null ? '' : String(data[k])); });
    var range = sheet.getRange(sheet.getLastRow() + 1, 1, 1, row.length);
    range.setNumberFormat('@'); // keep phones, dates and times as typed text
    range.setValues([row]);
    SpreadsheetApp.flush();
    return reply(true);
  } catch (err) {
    return reply(false, 'failed');
  } finally {
    try { lock.releaseLock(); } catch (ignore) {}
  }
}
