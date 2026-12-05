function taskflowHandleAnimeSnapshot(request) {
  const snapshot = taskflowPrepareAnimeSnapshot(request.records);
  if (!snapshot) {
    return taskflowJsonResponse({ ok: false, error: 'Invalid Anime snapshot payload.' });
  }
  try {
    writeAnimeSnapshot(snapshot);
    return taskflowJsonResponse({ ok: true, recordCount: request.records.length });
  } catch (error) {
    console.error('Anime Tsundoku sync failed: ' + error.message);
    throw new Error('Anime Tsundoku sync could not be saved.');
  }
}

function taskflowPrepareAnimeSnapshot(records) {
  if (!Array.isArray(records)) return null;

  const seenIds = new Set();
  const rows = [['id', 'recordJson']];
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    if (!record || typeof record !== 'object' || Array.isArray(record) ||
        typeof record.id !== 'string' || !record.id.trim() || seenIds.has(record.id)) {
      return null;
    }
    seenIds.add(record.id);

    const recordJson = JSON.stringify(record);
    if (record.id.length > 49000 || recordJson.length > 49000) return null;
    rows.push([taskflowTextCell(record.id), taskflowTextCell(recordJson)]);
  }
  return rows;
}

function writeAnimeSnapshot(values) {
  const sheetName = 'Anime Tsundoku';
  const spreadsheet = taskflowGetSpreadsheet();
  const sheet = spreadsheet.getSheetByName(sheetName) || spreadsheet.insertSheet(sheetName);

  sheet.clearContents();
  const range = sheet.getRange(1, 1, values.length, 2);
  range.setNumberFormat('@');
  range.setValues(values);
}
