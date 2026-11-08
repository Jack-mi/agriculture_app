const auth = require('./auth');
const domain = require('./business-domain');

function clean(value) {
  if (Array.isArray(value)) return value.map(clean);
  if (!value || typeof value !== 'object') return value;
  const result = {};
  Object.keys(value).forEach(field => { if (value[field] !== undefined && !['_id', '_openid', 'localPath', 'uploadFailed'].includes(field)) result[field] = clean(value[field]); });
  return result;
}
async function ownedRows(txn, col, owner, databaseCommand) {
  const rows = [];
  let cursor = '';
  while (true) {
    const filter = { _openid: owner };
    if (cursor) filter._id = databaseCommand.gt(cursor);
    const result = await txn.collection(col).where(filter).orderBy('_id', 'asc').limit(100).get();
    result.data.forEach(record => rows.push(Object.assign(clean(record), col === 'tags' || col === 'weather' ? {} : { id: record._id })));
    if (result.data.length < 100) break;
    cursor = result.data[result.data.length - 1]._id;
    if (rows.length > 10000) auth.fail('CAPACITY_LIMIT');
  }
  return rows;
}
async function readSnapshot(txn, owner, databaseCommand) {
  const snapshot = { weather: {}, tags: domain.normalizeTags({}) };
  let tagsId = 'tags_' + auth.digest(owner);
  for (const col of domain.COLLECTIONS) {
    const rows = await ownedRows(txn, col, owner, databaseCommand || txn.command);
    if (col === 'tags') {
      if (rows.length > 1) auth.fail('TAGS_CONFLICT');
      if (rows.length) {
        const raw = await txn.collection('tags').where({ _openid: owner }).limit(1).get();
        tagsId = raw.data[0]._id;
        snapshot.tags = domain.normalizeTags(rows[0]);
      }
    } else if (col === 'weather') {
      rows.forEach(row => {
        if (row.plotId && row.date) {
          const day = Object.assign({}, row);
          delete day.plotId; delete day.date;
          snapshot.weather[row.plotId] = snapshot.weather[row.plotId] || {};
          snapshot.weather[row.plotId][row.date] = day;
        }
      });
    } else snapshot[col] = rows;
  }
  return { snapshot, tagsId };
}
function validateCommand(command) {
  if (!command || command.contractVersion !== 2 || !domain.COMMANDS.includes(command.commandType) || !/^[\w@#.:/-]{1,160}$/.test(command.commandId || '') || !Array.isArray(command.expectedVersions) || command.expectedVersions.length > 500 || JSON.stringify(command).length > 200000) auth.fail('VALIDATION');
  if (command.payloadHash !== domain.fingerprint(command.operations || command.payload)) auth.fail('PAYLOAD_CHANGED');
  if (command.occurredAtMs !== undefined && (!Number.isSafeInteger(command.occurredAtMs) || command.occurredAtMs <= 0 || command.occurredAtMs > Date.now() + 60000)) auth.fail('VALIDATION');
  if (command.operations && (!Array.isArray(command.operations) || !command.operations.length || command.operations.length > 30 || command.operations[0].commandType !== command.commandType || domain.fingerprint(command.operations[0].payload) !== domain.fingerprint(command.payload))) auth.fail('VALIDATION');
  const keys = command.expectedVersions.map(reference => reference.collection + ':' + reference.id);
  if (new Set(keys).size !== keys.length) auth.fail('VALIDATION');
  command.expectedVersions.forEach(reference => { if (!domain.COLLECTIONS.includes(reference.collection) || !/^[\w@#.:/-]{1,160}$/.test(reference.id || '') || reference.version !== null && !/^[a-f0-9]{16}$/.test(reference.version || '')) auth.fail('VALIDATION'); });
}
function createCommands(db) {
  function verifyScope(record, operations, snapshot) {
    const filter = record.scopeRange && record.scopeRange.filter || {};
    const allowed = new Set(snapshot.seasons.filter(season => !season.deletedAt && (!filter.seasonId || season.id === filter.seasonId) && (!filter.plotId || season.plotId === filter.plotId) && (!Array.isArray(filter.seasonIds) || filter.seasonIds.includes(season.id))).map(season => season.id));
    const allowedPlots = new Set(snapshot.seasons.filter(season => allowed.has(season.id)).map(season => season.plotId));
    if (filter.plotId) allowedPlots.add(filter.plotId);
    if (!filter.seasonId && !filter.plotId && !Array.isArray(filter.seasonIds)) return;
    operations.forEach(operation => {
      const payload = operation.payload, value = payload.patch || payload;
      const ids = (value.allocationLedger || []).map(item => item.seasonId).concat(value.seasonId || payload.seasonId || []);
      if (ids.some(id => id && !allowed.has(id)) || (value.plotId || payload.plotId) && !allowedPlots.has(value.plotId || payload.plotId)) auth.fail('SCOPE_VIOLATION');
      for (const [field, collection] of [['costId', 'costs'], ['logId', 'logs'], ['taskId', 'tasks']]) {
        const id = payload[field] || (collection === 'costs' && operation.commandType === 'cost.update' ? payload.id : null);
        if (!id) continue;
        const target = snapshot[collection].find(item => item.id === id);
        if (!target || (collection === 'costs' ? !domain.activeAllocations(target).some(item => allowed.has(item.seasonId)) : !allowed.has(target.seasonId))) auth.fail('SCOPE_VIOLATION');
      }
    });
  }
  async function reviseDraft(owner, event) {
    return db.runTransaction(async txn => {
      await auth.touch(txn, owner, event);
      const id = auth.digest(owner + '\0' + event.actionId);
      let record = await auth.read(txn, 'advisorActions', id);
      if (!record) {
        const request = await auth.read(txn, 'advisorRequests', auth.digest(owner + '\0' + event.reqId));
        const draft = request && !request.deletedAt && request.status === 'succeeded' && (request.result.actions || []).find(value => value.actionId === event.actionId);
        if (!draft) auth.fail('unknown_action');
        record = { _openid: owner, actionId: event.actionId, reqId: event.reqId, cardId: event.actionId, threadKey: request.threadKey, actionType: draft.type, draft, status: 'draft', draftVersion: 1, scopeRange: request.scopeRange || { filter: {}, q: '', version: 1 }, executionGeneration: 1 };
      }
      if (record._openid !== owner || !['draft', 'claimed', 'prepared'].includes(record.status) || record.confirmedCommand) auth.fail('CONFIRMATION_STARTED');
      const thread = await auth.read(txn, 'advisorThreads', auth.digest(owner + '\0' + record.threadKey));
      if (record.deletedAt || thread && thread.deletedAt) auth.fail('thread_deleted');
      if (event.expectedDraftVersion !== (record.draftVersion || 1)) auth.fail('DRAFT_VERSION_CONFLICT');
      if (!event.card || event.card.type !== record.actionType || event.card.id !== record.cardId || event.card.actionId !== record.actionId) auth.fail('target_mismatch');
      if (!['cost.create', 'cost.update', 'log.create', 'log.update', 'plot.locate'].includes(record.actionType)) auth.fail('VALIDATION');
      const { snapshot } = await readSnapshot(txn, owner, db.command);
      const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
      const original = record.canonicalDraft || domain.actionCard(record.draft, snapshot, today);
      const card = clean(event.card);
      if (record.actionType.endsWith('update') && (card.payload.costId || card.payload.logId) !== (original.payload.costId || original.payload.logId) || record.actionType === 'plot.locate' && card.payload.plotId !== original.payload.plotId) auth.fail('target_mismatch');
      const operations = domain.actionOperations(card, snapshot, today);
      verifyScope(record, operations, snapshot);
      domain.execute(snapshot, { commandId: 'draft:' + event.actionId, commandType: operations[0].commandType, payload: operations[0].payload, ...(operations.length > 1 ? { operations } : {}) }, { today });
      record.canonicalDraft = card;
      record.expectedTargets = operations.map(operation => ({ entityType: operation.commandType.startsWith('configuration.') || operation.commandType.startsWith('stock.') || operation.commandType.startsWith('recurring.') ? 'tags' : operation.commandType.split('.')[0], entityId: operation.payload.id || operation.payload.costId || operation.payload.logId || operation.payload.taskId || operation.payload.seasonId || operation.payload.plotId || 'tags' }));
      record.draftVersion = (record.draftVersion || 1) + 1;
      record.draftHash = domain.actionBinding(operations);
      record.draftMetadata = domain.draftMetadata({ ...card, draftVersion: record.draftVersion }, snapshot, today, { ...original, metadata: record.draftMetadata });
      record.scopeDigest = domain.fingerprint(record.scopeRange);
      await txn.collection('advisorActions').doc(id).set({ data: Object.assign(clean(record), { _openid: owner }) });
      return { ok: true, draftVersion: record.draftVersion, draftHash: record.draftHash, scopeDigest: record.scopeDigest, draftMetadata: record.draftMetadata };
    });
  }
  async function dispatch(owner, event) {
    await auth.verify(db, owner, event);
    if (event.action === 'reviseBusinessDraft') return reviseDraft(owner, event);
    if (event.action === 'getBusinessCommand') {
      const record = await auth.read(db, 'config', 'mutation_' + auth.digest(owner + '\0' + event.commandId));
      return { ok: true, receipt: record && record.receipt || null };
    }
    if (event.action !== 'applyBusinessCommand') return actionState(owner, event);
    const command = clean(event.command);
    validateCommand(command);
    return db.runTransaction(async txn => {
      await auth.touch(txn, owner, event);
      const mutationId = 'mutation_' + auth.digest(owner + '\0' + command.commandId);
      const previous = await auth.read(txn, 'config', mutationId);
      if (previous) {
        if (previous.payloadHash !== command.payloadHash || previous.commandType !== command.commandType) auth.fail('id_conflict');
        return { ok: true, duplicate: true, status: 'cloudApplied', receipt: previous.receipt, changedRefs: previous.changedRefs };
      }
      let action;
      const actionId = command.actionId && auth.digest(owner + '\0' + command.actionId);
      if (actionId) {
        action = await auth.read(txn, 'advisorActions', actionId);
        if (!action || !action.confirmedCommand || domain.fingerprint(action.confirmedCommand) !== domain.fingerprint(command) || ['cancelled', 'rejected'].includes(action.status)) auth.fail('ACTION_CANCELLED');
        if (!['localSaving', 'localSavedAwaitingSync', 'cloudApplied'].includes(action.status)) auth.fail('CONFIRMATION_REQUIRED');
      }
      const { snapshot, tagsId } = await readSnapshot(txn, owner, db.command);
      const result = domain.execute(snapshot, command, { today: new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10), now: Date.now() });
      const expectedKeys = new Set(command.expectedVersions.map(reference => reference.collection + ':' + reference.id));
      if (result.requiredReferences.some(reference => !expectedKeys.has(reference.collection + ':' + reference.id))) auth.fail('VERSION_CONFLICT');
      for (const change of result.changes) {
        if (!expectedKeys.has(change.collection + ':' + change.id)) auth.fail('VERSION_CONFLICT');
        const id = change.collection === 'tags' ? tagsId : change.id;
        const original = await auth.read(txn, change.collection, id);
        if (original && original._openid !== owner) auth.fail('forbidden');
        if (change.next) {
          const next = clean(change.next);
          if (change.collection === 'weather') { const split = change.id.indexOf('@'); next.plotId = change.id.slice(0, split); next.date = change.id.slice(split + 1); }
          for (const attachment of next.attachments || []) {
            if (!attachment.fileID) auth.fail('ATTACHMENT_PENDING');
            const ticket = await auth.read(txn, 'config', 'file_' + auth.digest(attachment.fileID));
            const known = (original && original.attachments || []).some(item => item.fileID === attachment.fileID);
            if (!known && (!ticket || ticket._openid !== owner || ticket.costId !== change.id || !ticket.verified)) auth.fail('forbidden');
          }
          await txn.collection(change.collection).doc(id).set({ data: Object.assign({}, next, { _openid: owner, updatedAt: Date.now() }) });
        } else if (original) await txn.collection(change.collection).doc(id).remove();
      }
      const receipt = Object.assign({}, result.receipt, { localStatus: 'notObserved', syncStatus: 'synced', actionStatus: 'cloudApplied', source: 'verified_cloud', appliedAt: Date.now() });
      const changedRefs = result.changes.map(change => ({ collection: change.collection, id: change.id, version: domain.version(change.next) }));
      await txn.collection('config').doc(mutationId).set({ data: { _openid: owner, commandId: command.commandId, commandType: command.commandType, payloadHash: command.payloadHash, receipt, changedRefs, at: Date.now() } });
      if (actionId) await txn.collection('advisorActions').doc(actionId).update({ data: { status: 'cloudApplied', businessReceipt: receipt, targets: changedRefs, executionGeneration: action.executionGeneration || 1 } });
      return { ok: true, status: 'cloudApplied', receipt, changedRefs, errors: [] };
    });
  }
  async function actionState(owner, event) {
    return db.runTransaction(async txn => {
      await auth.touch(txn, owner, event);
      const id = auth.digest(owner + '\0' + event.actionId);
      const record = await auth.read(txn, 'advisorActions', id);
      if (!record || event.claimToken !== record.claimToken) auth.fail('forbidden');
      if (event.action === 'prepareBusinessAction') {
        const command = clean(event.command);
        validateCommand(command);
        if (command.actionId !== event.actionId || record.status === 'cancelled' || record.status === 'rejected' || record.status === 'cloudApplied') auth.fail('ACTION_CANCELLED');
        const aliases = { 'season.create': 'season.start', 'season.harvest': 'harvest.upsert', 'season.variety': 'season.update', 'memory.add': 'memory.create', 'memory.remove': 'memory.forget', 'weather.set': 'weather.correct', 'tag.cost': 'configuration.apply', 'tag.log': 'configuration.apply', 'tag.income': 'configuration.apply', 'stock.adjust': command.operations ? 'stock.item.create' : 'stock.move' };
        if (command.commandType !== (aliases[record.actionType] || record.actionType)) auth.fail('target_mismatch');
        const payload = command.payload || {};
        const targets = record.expectedTargets || [];
        const primary = targets.find(target => !['tags', 'recurring'].includes(target.entityType));
        if (primary) {
          const id = payload[primary.entityType + 'Id'] || payload[primary.entityType === 'season' ? 'seasonId' : primary.entityType === 'memory' ? 'memoryId' : 'id'] || payload.id;
          if (id !== primary.entityId) auth.fail('target_mismatch');
        }
        if (record.actionType === 'log.create') {
          const operations = command.operations || [{ commandType: command.commandType, payload }];
          const expectedSeasons = record.draft && record.draft.log && record.draft.log.seasonIds || record.draft && record.draft.payload && (record.draft.payload.seasonIds || [record.draft.payload.seasonId]) || [];
          const logs = operations.filter(operation => operation.commandType === 'log.create');
          if (!logs.length || logs.some((operation, index) => operation.payload.id !== 'ai_' + event.actionId + ':' + index || expectedSeasons.length && !expectedSeasons.includes(operation.payload.seasonId))) auth.fail('target_mismatch');
          const extras = operations.filter(operation => operation.commandType !== 'log.create');
          if (extras.length > 1 || extras.some(operation => operation.commandType !== 'cost.create' || logs.length !== 1 || operation.payload.logId !== logs[0].payload.id || operation.payload.id !== 'ai_' + event.actionId + ':cost:0')) auth.fail('target_mismatch');
        } else if (!primary && !targets.length) auth.fail('CONFIRMATION_REQUIRED');
        if (command.operations && record.actionType !== 'log.create') {
          const extras = command.operations.slice(1);
          if (!(record.actionType === 'task.dismiss' && extras.every(operation => operation.commandType === 'memory.create') || record.actionType === 'stock.adjust' && extras.every(operation => operation.commandType === 'stock.move'))) auth.fail('target_mismatch');
        }
        if (record.confirmedCommand && domain.fingerprint(record.confirmedCommand) !== domain.fingerprint(command)) auth.fail('PAYLOAD_CHANGED');
        if (record.confirmedCommand && ['localSaving', 'localSavedAwaitingSync'].includes(record.status)) return { ok: true, status: record.status, generation: record.executionGeneration || 1 };
        if (!record.confirmedCommand) {
          if (!record.canonicalDraft || command.draftVersion !== (record.draftVersion || 1) || command.scopeDigest !== record.scopeDigest) auth.fail('DRAFT_VERSION_CONFLICT');
          const { snapshot } = await readSnapshot(txn, owner, db.command);
          const operations = command.operations || [{ commandType: command.commandType, payload: command.payload }];
          verifyScope(record, operations, snapshot);
          const authorized = domain.actionOperations(record.canonicalDraft, snapshot, new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10));
          if (domain.actionBinding(operations) !== record.draftHash || JSON.stringify(domain.stable(operations)) !== JSON.stringify(domain.stable(authorized))) auth.fail('PAYLOAD_CHANGED');
        }
        if (!['claimed', 'prepared', 'cloudClaimed'].includes(record.status)) auth.fail('CONFIRMATION_REQUIRED');
        await txn.collection('advisorActions').doc(id).update({ data: { confirmedCommand: command, status: 'cloudClaimed', executionGeneration: record.executionGeneration || 1 } });
        return { ok: true, status: 'cloudClaimed', generation: record.executionGeneration || 1 };
      }
      if (event.action === 'cancelBusinessAction') {
        if (['localSaving', 'localSavedAwaitingSync', 'cloudApplied'].includes(record.status)) auth.fail('CANCEL_NOT_ALLOWED');
        if (['cancelled', 'rejected'].includes(record.status)) return { ok: true, status: record.status };
        await txn.collection('advisorActions').doc(id).update({ data: { status: 'cancelled', executionGeneration: (record.executionGeneration || 1) + 1 } });
        return { ok: true, status: 'cancelled' };
      }
      if (['cancelled', 'rejected'].includes(record.status)) auth.fail('ACTION_CANCELLED');
      if (event.executionGeneration !== (record.executionGeneration || 1)) auth.fail('VERSION_CONFLICT');
      if (event.action === 'beginBusinessAction') {
        if (!record.confirmedCommand || !['cloudClaimed', 'localSaving'].includes(record.status)) auth.fail('CONFIRMATION_REQUIRED');
        await txn.collection('advisorActions').doc(id).update({ data: { status: 'localSaving' } });
        return { ok: true, status: 'localSaving', generation: record.executionGeneration || 1 };
      }
      if (event.action === 'markBusinessLocalSaved') {
        if (record.status !== 'localSaving' && record.status !== 'localSavedAwaitingSync') auth.fail('VERSION_CONFLICT');
        await txn.collection('advisorActions').doc(id).update({ data: { status: 'localSavedAwaitingSync' } });
        return { ok: true, status: 'localSavedAwaitingSync' };
      }
      auth.fail('bad_action');
    });
  }
  return { dispatch };
}
module.exports = { createCommands, validateCommand, readSnapshot };
