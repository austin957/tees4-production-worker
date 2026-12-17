function affiliateWorkbookWindowOpen_() {
  const minute = Number(Utilities.formatDate(new Date(), 'America/Chicago', 'HHmm'));
  return minute < 1615 || minute >= 2200;
}

/* Production Worker integration. Install only with the reviewed AffiliateProduction.gs and ArtworkProduction.gs changes. */
function withAffiliateMasterInputCoordination_(workbook, run) {
  if (!affiliateWorkbookWindowOpen_()) return { added: 0, errors: [], deferred: 'PRODUCTION_WINDOW' };
  const metadataId = 2147483647;
  const metadataKey = 'tees4_master_input_lock_v1';
  const owner = 'affiliate:' + Date.now() + ':' + Utilities.getUuid().toLowerCase();
  const spreadsheetId = workbook.getId();
  function identity(record) {
    return record && record.metadataId === metadataId && record.metadataKey === metadataKey &&
      /^(worker|artwork|affiliate):[0-9]{13}:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(record.metadataValue);
  }

  try {
    const response = Sheets.Spreadsheets.batchUpdate({ requests: [{ createDeveloperMetadata: { developerMetadata: {
      metadataId: metadataId, metadataKey: metadataKey, metadataValue: owner, visibility: 'DOCUMENT', location: { spreadsheet: true }
    } } }] }, spreadsheetId);
    const record = response.replies[0].createDeveloperMetadata.developerMetadata;
    if (!identity(record) || record.metadataValue !== owner) throw new Error('Unverified workbook lock acquisition.');
  } catch (error) {
    // Read back the original attempt. Never repeat a create when its outcome is unknown.
    const response = Sheets.Spreadsheets.DeveloperMetadata.search({
      dataFilters: [{ developerMetadataLookup: { metadataId: metadataId } }]
    }, spreadsheetId);
    const matches = response.matchedDeveloperMetadata || [];
    if (!matches.length) throw new Error('MASTER_INPUT_COORDINATION_UNKNOWN');
    const record = matches[0].developerMetadata;
    if (matches.length !== 1 || !identity(record)) throw new Error('MASTER_INPUT_COORDINATION_CONFLICT');
    if (record.metadataValue !== owner) return { added: 0, errors: [], deferred: 'MASTER_INPUT_BUSY' };
  }

  let uncertainWrite = false;
  function writeBatch(requests) {
    if (!affiliateWorkbookWindowOpen_()) throw new Error('PRODUCTION_WINDOW');
    try { return Sheets.Spreadsheets.batchUpdate({ requests: requests }, spreadsheetId); }
    catch (error) {
      uncertainWrite = true;
      throw error;
    }
  }
  try {
    return run(writeBatch);
  } finally {
    if (uncertainWrite) throw new Error('MASTER_INPUT_COORDINATION_WRITE_UNCERTAIN: workbook lock retained');
    try {
      const response = Sheets.Spreadsheets.batchUpdate({ requests: [{ deleteDeveloperMetadata: { dataFilter: {
        developerMetadataLookup: { metadataId: metadataId, metadataKey: metadataKey, metadataValue: owner }
      } } }] }, spreadsheetId);
      const records = response.replies[0].deleteDeveloperMetadata.deletedDeveloperMetadata;
      if (!records || records.length !== 1 || !identity(records[0]) || records[0].metadataValue !== owner) throw new Error('Unverified release.');
    } catch (error) {
      throw new Error('MASTER_INPUT_COORDINATION_RELEASE_UNKNOWN');
    }
  }
}
