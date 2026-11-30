const auth = require('./auth');
const domain = require('./business-domain');
const crypto = require('crypto');
const { removeForPlot } = require('./plot-boundaries');

const REVIEW_TYPES = ['plot.remove', 'season.purge', 'recycle.purge', 'recycle.empty', 'recurring.releaseOccurrence'];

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
async function runTransaction(db, callback) {
  for (let attempt = 0; ; attempt++) {
    try { return await db.runTransaction(callback); }
    catch (error) {
      const code = error.code === undefined ? error.errCode : error.code;
      const conflict = code === undefined
        ? /DATABASE_TRANSACTION_CONFLICT|TransactionConflict|-501001/i.test(String(error.message || '') + ' ' + String(error.errMsg || ''))
        : /^(DATABASE_TRANSACTION_CONFLICT|TransactionConflict|-501001)$/i.test(String(code));
      if (!conflict || attempt >= 5) throw error;
      await new Promise(resolve => setTimeout(resolve, 30 * (attempt + 1) + Math.floor(Math.random() * 30)));
    }
  }
}
function operationTargets(operations) {
  return operations.flatMap(({ commandType, payload }) => {
    if (/^(stock|recurring)\./.test(commandType) || ['accounts.update', 'configuration.apply'].includes(commandType)) return { entityType: 'tags', entityId: 'tags' };
    if (commandType.startsWith('recycle.')) return (commandType === 'recycle.empty' ? payload.targets : [payload]).map(target => {
      if (!['costs', 'logs', 'seasons'].includes(target.collection) || !/^[\w@#.:/-]{1,160}$/.test(target.id || '')) auth.fail('VALIDATION');
      return { entityType: target.collection.slice(0, -1), entityId: target.id };
    });
    if (commandType === 'harvest.upsert' && payload.mode === 'batch') return payload.rows.map(row => {
      if (!/^[\w@#.:/-]{1,160}$/.test(row.seasonId || '')) auth.fail('VALIDATION');
      return { entityType: 'season', entityId: row.seasonId };
    });
    const entityType = ['debt.settle', 'debt.unsettle'].includes(commandType) || commandType.startsWith('grainSale.') ? 'cost'
      : ['budget.set', 'harvest.upsert', 'stage.calibrate'].includes(commandType) ? 'season'
      : commandType.startsWith('weather.') ? 'plot' : commandType.split('.')[0];
    const entityId = payload.id || payload[entityType + 'Id'];
    if (!/^[\w@#.:/-]{1,160}$/.test(entityId || '')) auth.fail('VALIDATION');
    return { entityType, entityId };
  });
}
function validateReview(record, command, result) {
  const review = record && record.review;
  if (!review || command.impactReviewId !== review.impactReviewId || command.impactHash !== review.impactHash) auth.fail('REVIEW_REQUIRED');
  if (JSON.stringify(domain.stable(command)) !== JSON.stringify(domain.stable(review.command))) auth.fail('PAYLOAD_CHANGED');
  if (reviewHash(result.changes) !== review.impactHash || JSON.stringify(domain.stable(result.requiredReferences)) !== JSON.stringify(domain.stable(command.expectedVersions))) auth.fail('REVIEW_CHANGED');
}
function reviewHash(changes) { return crypto.createHash('sha256').update(JSON.stringify(domain.stable(changes))).digest('hex'); }
function createCommands(db) {
  const transaction = callback => runTransaction(db, callback);
  async function verifyScope(record, operations, snapshot, txn, owner) {
    const filter = record.scopeRange && record.scopeRange.filter || {};
    const restricted = !!(filter.seasonId || filter.plotId || Array.isArray(filter.seasonIds));
    const allowed = new Set(snapshot.seasons.filter(season => (!filter.seasonId || season.id === filter.seasonId) && (!filter.plotId || season.plotId === filter.plotId) && (!Array.isArray(filter.seasonIds) || filter.seasonIds.includes(season.id))).map(season => season.id));
    const allowedPlots = new Set(Array.isArray(filter.plotIds) ? filter.plotIds : snapshot.seasons.filter(season => allowed.has(season.id)).map(season => season.plotId));
    if (filter.plotId) allowedPlots.add(filter.plotId);
    const costSeasons = cost => [...new Set(domain.ledgerOf(cost).flatMap(item => [item.seasonId, item.originSeasonId]).filter(Boolean))];
    const costPlots = cost => [...new Set(domain.ledgerOf(cost).flatMap(item => [item.plotId, item.originPlotId]).filter(Boolean))];
    const checkTarget = (collection, id, allShares = false) => {
      const target = domain.collectionRecord(snapshot, collection, id);
      if (!target) auth.fail('SCOPE_VIOLATION');
      const ids = collection === 'costs' ? costSeasons(target) : collection === 'seasons' ? [target.id] : [target.seasonId, target.deletedWithSeason].filter(Boolean);
      const plots = collection === 'costs' ? costPlots(target) : [];
      const byPlot = collection === 'costs' && target.allocationKind === 'plot' && !filter.seasonId && (filter.plotId || Array.isArray(filter.plotIds));
      const candidates = byPlot ? plots : ids;
      const allowedIds = byPlot ? allowedPlots : allowed;
      if (restricted && (!candidates.length || (allShares ? candidates.some(id => !allowedIds.has(id)) : !candidates.some(id => allowedIds.has(id))))) auth.fail('SCOPE_VIOLATION');
      return target;
    };
    const newLogs = new Map();
    for (const operation of operations) {
      const payload = operation.payload, value = payload.patch || payload;
      if (operation.commandType.startsWith('recycle.')) {
        const targets = operation.commandType === 'recycle.empty' ? payload.targets : [payload];
        if (!Array.isArray(targets) || !targets.length) auth.fail('VALIDATION');
        for (const target of targets) {
          if (!['costs', 'logs', 'seasons'].includes(target.collection)) auth.fail('VALIDATION');
          checkTarget(target.collection, target.id, true);
        }
      }
      if (operation.commandType === 'recurring.releaseOccurrence') {
        const rule = snapshot.tags.recurring.find(rule => rule.id === payload.ruleId);
        const occurrence = rule && (rule.occurrences || []).find(item => item.key === payload.occurrenceKey);
        if (!occurrence || !payload.deletedCostRef || payload.deletedCostRef.costId !== occurrence.costId || payload.deletedCostRef.commandId && payload.deletedCostRef.commandId !== occurrence.commandId) auth.fail('SCOPE_VIOLATION');
        if (restricted) {
          let original = snapshot.costs.find(cost => cost.id === occurrence.costId);
          if (!original && occurrence.commandId && txn) {
            let mutation = await auth.read(txn, 'config', 'mutation_' + auth.digest(owner + '\0' + occurrence.commandId));
            if (!mutation && /:\d+$/.test(occurrence.commandId)) mutation = await auth.read(txn, 'config', 'mutation_' + auth.digest(owner + '\0' + occurrence.commandId.replace(/:\d+$/, '')));
            const source = mutation && mutation._openid === owner && mutation.receipt && mutation.receipt.actionId && await auth.read(txn, 'advisorActions', auth.digest(owner + '\0' + mutation.receipt.actionId));
            const command = source && source._openid === owner && source.confirmedCommand;
            if (command && command.commandId === mutation.commandId && command.payloadHash === mutation.payloadHash && source.status === 'cloudApplied' && command.payloadHash === domain.fingerprint(command.operations || command.payload)) {
              const candidates = command.operations || [{ commandType: command.commandType, payload: command.payload }];
              original = candidates.map(item => item.commandType === 'recurring.recordOccurrence' ? item.payload.costPayload : ['cost.create', 'grainSale.create'].includes(item.commandType) ? item.payload : null).find(cost => cost && cost.id === occurrence.costId);
            }
          }
          if (!original) auth.fail('SCOPE_SOURCE_MISSING');
          const ids = costSeasons(original);
          if (!ids.length || ids.some(id => !allowed.has(id)) || rule.seasonId && !allowed.has(rule.seasonId) || occurrence.seasonId && !allowed.has(occurrence.seasonId) || rule.plotId && !allowedPlots.has(rule.plotId) || occurrence.plotId && !allowedPlots.has(occurrence.plotId)) auth.fail('SCOPE_VIOLATION');
        }
      }
      if (operation.commandType.startsWith('memory.') && payload.scope) {
        const scope = payload.scope;
        const season = scope.seasonId && snapshot.seasons.find(item => item.id === scope.seasonId && !item.deletedAt);
        if (scope.seasonId && !season || scope.plotId && !snapshot.plots.some(item => item.id === scope.plotId && !item.deletedAt) || season && scope.plotId && season.plotId !== scope.plotId) auth.fail('SCOPE_VIOLATION');
      }
      if (!restricted) continue;
      if (operation.commandType === 'plot.update' && Array.isArray(filter.plotIds) && !allowedPlots.has(payload.id)) auth.fail('SCOPE_VIOLATION');
      const ids = (value.allocationLedger || []).flatMap(item => [item.seasonId, item.originSeasonId]).concat(value.seasonId || payload.seasonId || []);
      const plotIds = (value.allocationLedger || []).flatMap(item => [item.plotId, item.originPlotId]).concat(value.plotId || payload.plotId || [], value.plotIds || []);
      if (ids.some(id => id && !allowed.has(id)) || (value.plotId || payload.plotId) && !allowedPlots.has(value.plotId || payload.plotId)) auth.fail('SCOPE_VIOLATION');
      if (plotIds.some(id => id && !allowedPlots.has(id))) auth.fail('SCOPE_VIOLATION');
      if (operation.commandType.startsWith('memory.')) {
        const prior = payload.memoryId && snapshot.memory.find(item => item.id === payload.memoryId);
        if (payload.memoryId && !prior) auth.fail('SCOPE_VIOLATION');
        for (const scope of [prior, payload.scope].filter(Boolean)) {
          if (scope.seasonId && !allowed.has(scope.seasonId) || scope.plotId && !allowedPlots.has(scope.plotId) || !scope.seasonId && !scope.plotId) auth.fail('SCOPE_VIOLATION');
        }
        if (!prior && (!payload.scope || !payload.scope.seasonId && !payload.scope.plotId)) auth.fail('SCOPE_VIOLATION');
      }
      for (const [field, collection] of [['costId', 'costs'], ['logId', 'logs'], ['taskId', 'tasks']]) {
        const id = payload[field] || (collection === 'costs' && operation.commandType === 'cost.update' ? payload.id : null);
        if (!id) continue;
        if (collection === 'logs' && operation.commandType === 'cost.create' && newLogs.has(id)) {
          if (!allowed.has(newLogs.get(id))) auth.fail('SCOPE_VIOLATION');
          continue;
        }
        checkTarget(collection, id, collection === 'costs' && Array.isArray(filter.plotIds));
      }
      if (operation.commandType === 'log.create') newLogs.set(payload.id, payload.seasonId);
    }
  }
  async function reviseDraft(owner, event) {
    return transaction(async txn => {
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
      if (original.canonicalCommand === true && JSON.stringify(operationTargets(operations)) !== JSON.stringify(operationTargets(domain.actionOperations(original, snapshot, today)))) auth.fail('target_mismatch');
      await verifyScope(record, operations, snapshot, txn, owner);
      domain.execute(snapshot, { commandId: 'draft:' + event.actionId, commandType: operations[0].commandType, payload: operations[0].payload, ...(operations.length > 1 ? { operations } : {}) }, { today });
      record.canonicalDraft = card;
      record.expectedTargets = card.canonicalCommand === true ? operationTargets(operations) : operations.map(operation => ({ entityType: operation.commandType.startsWith('configuration.') || operation.commandType.startsWith('stock.') || operation.commandType.startsWith('recurring.') ? 'tags' : operation.commandType.split('.')[0], entityId: operation.payload.id || operation.payload.costId || operation.payload.logId || operation.payload.taskId || operation.payload.seasonId || operation.payload.plotId || 'tags' }));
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
      if (!/^[\w@#.:/-]{1,160}$/.test(event.commandId || '')) auth.fail('VALIDATION');
      if (event.command) {
        validateCommand(event.command);
        if (event.command.commandId !== event.commandId) auth.fail('id_conflict');
      }
      const record = await auth.read(db, 'config', 'mutation_' + auth.digest(owner + '\0' + event.commandId));
      if (!record) return { ok: true, receipt: null };
      if (record._openid !== owner) auth.fail('forbidden');
      if (record.commandId !== event.commandId || event.command && (record.commandType !== event.command.commandType || record.payloadHash !== event.command.payloadHash)) auth.fail('id_conflict');
      return { ok: true, status: 'cloudApplied', receipt: record.receipt,
        commandIdentity: { owner, commandId: record.commandId, commandType: record.commandType, payloadHash: record.payloadHash }, changedRefs: record.changedRefs };
    }
    if (event.action !== 'applyBusinessCommand') return actionState(owner, event);
    const command = clean(event.command);
    validateCommand(command);
    return transaction(async txn => {
      await auth.touch(txn, owner, event);
      const mutationId = 'mutation_' + auth.digest(owner + '\0' + command.commandId);
      const previous = await auth.read(txn, 'config', mutationId);
      if (previous) {
        if (previous.payloadHash !== command.payloadHash || previous.commandType !== command.commandType) auth.fail('id_conflict');
        return { ok: true, duplicate: true, status: 'cloudApplied', receipt: previous.receipt, changedRefs: previous.changedRefs };
      }
      const reviewedOperations = (command.operations || [{ commandType: command.commandType }]).filter(operation => REVIEW_TYPES.includes(operation.commandType));
      if (command.actionId && reviewedOperations.length && (!REVIEW_TYPES.includes(command.commandType) || command.operations && command.operations.length !== 1)) auth.fail('REVIEW_REQUIRED');
      let action;
      const actionId = command.actionId && auth.digest(owner + '\0' + command.actionId);
      if (actionId) {
        action = await auth.read(txn, 'advisorActions', actionId);
        if (!action || !action.confirmedCommand || domain.fingerprint(action.confirmedCommand) !== domain.fingerprint(command) || ['cancelled', 'rejected'].includes(action.status)) auth.fail('ACTION_CANCELLED');
        if (!['localSaving', 'localSavedAwaitingSync', 'cloudApplied'].includes(action.status)) auth.fail('CONFIRMATION_REQUIRED');
      }
      const { snapshot, tagsId } = await readSnapshot(txn, owner, db.command);
      await verifyScope(action || {}, command.operations || [{ commandType: command.commandType, payload: command.payload }], snapshot, txn, owner);
      const result = domain.execute(snapshot, command, { today: new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10), now: Date.now() });
      if (action && REVIEW_TYPES.includes(command.commandType)) {
        validateReview(action, command, result);
        if (command.commandType !== 'plot.remove' && action.draftHash !== domain.actionBinding(command.operations || [{ commandType: command.commandType, payload: command.payload }])) auth.fail('PAYLOAD_CHANGED');
      }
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
        } else if (original) {
          if (change.collection === 'plots') await removeForPlot(txn, owner, id);
          await txn.collection(change.collection).doc(id).remove();
        }
      }
      const receipt = Object.assign({}, result.receipt, { localStatus: 'notObserved', syncStatus: 'synced', actionStatus: 'cloudApplied', source: 'verified_cloud', appliedAt: Date.now() });
      const changedRefs = result.changes.map(change => ({ collection: change.collection, id: change.id, version: domain.version(change.next) }));
      await txn.collection('config').doc(mutationId).set({ data: { _openid: owner, commandId: command.commandId, commandType: command.commandType, payloadHash: command.payloadHash, receipt, changedRefs, at: Date.now() } });
      if (actionId) await txn.collection('advisorActions').doc(actionId).update({ data: { status: 'cloudApplied', businessReceipt: receipt, targets: changedRefs, executionGeneration: action.executionGeneration || 1 } });
      return { ok: true, status: 'cloudApplied', receipt, changedRefs, errors: [] };
    });
  }
  async function actionState(owner, event) {
    return transaction(async txn => {
      await auth.touch(txn, owner, event);
      const id = auth.digest(owner + '\0' + event.actionId);
      const record = await auth.read(txn, 'advisorActions', id);
      if (!record || event.claimToken !== record.claimToken) auth.fail('forbidden');
      if (event.action === 'getBusinessReview') {
        const fields = ['action', 'actionId', 'claimToken', 'draftVersion', 'scopeDigest', 'sessionToken', 'expectedOpenid', 'userInfo', 'tcbContext'];
        const extraFields = Object.keys(event).filter(field => !fields.includes(field));
        if (extraFields.length) return { ok: false, reason: 'REVIEW_REQUEST_FIELDS_INVALID', unexpectedFields: extraFields.filter(field => /^[a-zA-Z_][a-zA-Z0-9_]{0,60}$/.test(field)) };
        if (!REVIEW_TYPES.includes(record.actionType) || record.confirmedCommand || record.deletedAt || !['claimed', 'prepared'].includes(record.status)) auth.fail('CONFIRMATION_STARTED');
        const thread = record.threadKey && await auth.read(txn, 'advisorThreads', auth.digest(owner + '\0' + record.threadKey));
        if (thread && thread.deletedAt) auth.fail('thread_deleted');
        if (!record.canonicalDraft || event.draftVersion !== record.draftVersion || event.scopeDigest !== record.scopeDigest) auth.fail('DRAFT_VERSION_CONFLICT');
        const { snapshot } = await readSnapshot(txn, owner, db.command);
        const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
        let operations;
        if (record.actionType === 'plot.remove') {
          const plotId = record.canonicalDraft.payload.plotId;
          operations = [{ commandType: 'plot.remove', payload: { plotId, impactReceiptId: crypto.randomBytes(24).toString('hex'), affectedRecordIds: domain.plotRemovalImpact(snapshot, plotId).affectedRecordIds } }];
        } else {
          operations = domain.actionOperations(record.canonicalDraft, snapshot, today);
          if (domain.actionBinding(operations) !== record.draftHash) auth.fail('PAYLOAD_CHANGED');
        }
        await verifyScope(record, operations, snapshot, txn, owner);
        if (record.review && record.review.expiresAt > Date.now()) {
          try {
            const result = domain.execute(snapshot, record.review.command, { today });
            validateReview(record, record.review.command, result);
            return { ok: true, impactReviewId: record.review.impactReviewId, impactHash: record.review.impactHash, command: record.review.command, changes: result.changes, expectedVersions: record.review.command.expectedVersions };
          } catch (error) { if (!['VERSION_CONFLICT', 'REVIEW_CHANGED', 'PAYLOAD_CHANGED'].includes(error.code)) throw error; }
        }
        const impactReviewId = crypto.randomBytes(24).toString('hex');
        const command = { contractVersion: 2, commandId: 'review:' + event.actionId, actionId: event.actionId, requestId: record.reqId, commandType: operations[0].commandType, payload: operations[0].payload, draftVersion: record.draftVersion, scopeDigest: record.scopeDigest, occurredAtMs: Date.now(), impactReviewId };
        command.payloadHash = domain.fingerprint(command.payload);
        const result = domain.execute(snapshot, command, { today });
        command.expectedVersions = result.requiredReferences;
        command.impactHash = reviewHash(result.changes);
        try { validateCommand(command); }
        catch (error) { if (error.code === 'VALIDATION') auth.fail('REVIEW_COMMAND_INVALID'); throw error; }
        const review = { impactReviewId, impactHash: command.impactHash, command, expiresAt: Date.now() + 15 * 60000 };
        await txn.collection('advisorActions').doc(id).update({ data: { review } });
        return { ok: true, impactReviewId, impactHash: review.impactHash, command, changes: result.changes, expectedVersions: command.expectedVersions };
      }
      if (event.action === 'prepareBusinessAction') {
        const command = clean(event.command);
        validateCommand(command);
        if (command.actionId !== event.actionId || record.status === 'cancelled' || record.status === 'rejected' || record.status === 'cloudApplied') auth.fail('ACTION_CANCELLED');
        const aliases = { 'season.create': 'season.start', 'season.harvest': 'harvest.upsert', 'season.variety': 'season.update', 'memory.add': 'memory.create', 'memory.remove': 'memory.forget', 'weather.set': 'weather.correct', 'tag.cost': 'configuration.apply', 'tag.log': 'configuration.apply', 'tag.income': 'configuration.apply', 'stock.adjust': command.operations ? 'stock.item.create' : 'stock.move' };
        if (command.commandType !== (aliases[record.actionType] || record.actionType)) auth.fail('target_mismatch');
        const payload = command.payload || {};
        const dedicated = REVIEW_TYPES.includes(record.actionType);
        const canonical = record.canonicalDraft && record.canonicalDraft.canonicalCommand === true;
        const { snapshot } = canonical && !dedicated ? await readSnapshot(txn, owner, db.command) : {};
        const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
        const canonicalOperations = canonical && !dedicated ? domain.actionOperations(record.canonicalDraft, snapshot, today) : null;
        const targets = canonicalOperations ? operationTargets(canonicalOperations) : record.actionType === 'configuration.apply' && !(record.expectedTargets || []).length ? [{ entityType: 'tags', entityId: 'tags' }] : record.expectedTargets || [];
        const primary = dedicated ? null : targets.find(target => !['tags', 'recurring'].includes(target.entityType));
        if (primary) {
          const target = canonical ? operationTargets([{ commandType: command.commandType, payload }])[0] : record.actionType === 'weather.set' ? { entityType: 'plot', entityId: payload.plotId } : { entityType: primary.entityType, entityId: payload[primary.entityType + 'Id'] || payload[primary.entityType === 'season' ? 'seasonId' : primary.entityType === 'memory' ? 'memoryId' : 'id'] || payload.id };
          if (target.entityType !== primary.entityType || target.entityId !== primary.entityId) auth.fail('target_mismatch');
        }
        if (record.actionType === 'log.create' && !canonical) {
          const operations = command.operations || [{ commandType: command.commandType, payload }];
          const expectedSeasons = record.draft && record.draft.log && record.draft.log.seasonIds || record.draft && record.draft.payload && (record.draft.payload.seasonIds || [record.draft.payload.seasonId]) || [];
          const logs = operations.filter(operation => operation.commandType === 'log.create');
          if (!logs.length || logs.some((operation, index) => operation.payload.id !== 'ai_' + event.actionId + ':' + index || expectedSeasons.length && !expectedSeasons.includes(operation.payload.seasonId))) auth.fail('target_mismatch');
          const extras = operations.filter(operation => operation.commandType !== 'log.create');
          if (extras.length > 1 || extras.some(operation => operation.commandType !== 'cost.create' || logs.length !== 1 || operation.payload.logId !== logs[0].payload.id || operation.payload.id !== 'ai_' + event.actionId + ':cost:0')) auth.fail('target_mismatch');
        } else if (!dedicated && !primary && !targets.length) auth.fail('CONFIRMATION_REQUIRED');
        if (command.operations && record.actionType !== 'log.create') {
          const extras = command.operations.slice(1);
          if (!(record.actionType === 'task.dismiss' && extras.every(operation => operation.commandType === 'memory.create') || record.actionType === 'stock.adjust' && extras.every(operation => operation.commandType === 'stock.move'))) auth.fail('target_mismatch');
        }
        if (record.confirmedCommand && domain.fingerprint(record.confirmedCommand) !== domain.fingerprint(command)) auth.fail('PAYLOAD_CHANGED');
        if (record.confirmedCommand && ['localSaving', 'localSavedAwaitingSync'].includes(record.status)) return { ok: true, status: record.status, generation: record.executionGeneration || 1 };
        if (!record.confirmedCommand) {
          if (!record.canonicalDraft || command.draftVersion !== (record.draftVersion || 1) || command.scopeDigest !== record.scopeDigest) auth.fail('DRAFT_VERSION_CONFLICT');
          const state = snapshot || (await readSnapshot(txn, owner, db.command)).snapshot;
          const operations = command.operations || [{ commandType: command.commandType, payload: command.payload }];
          await verifyScope(record, operations, state, txn, owner);
          const authorized = record.actionType === 'plot.remove' ? [{ commandType: 'plot.remove', payload: { plotId: record.canonicalDraft.payload.plotId, impactReceiptId: command.payload.impactReceiptId, affectedRecordIds: domain.plotRemovalImpact(state, record.canonicalDraft.payload.plotId).affectedRecordIds } }] : canonicalOperations || domain.actionOperations(record.canonicalDraft, state, today);
          if (record.actionType !== 'plot.remove' && domain.actionBinding(operations) !== record.draftHash || JSON.stringify(domain.stable(operations)) !== JSON.stringify(domain.stable(authorized))) auth.fail('PAYLOAD_CHANGED');
          const result = domain.execute(state, command, { today });
          if (dedicated) {
            if (!record.review || record.review.expiresAt <= Date.now()) auth.fail('REVIEW_REQUIRED');
            validateReview(record, command, result);
          }
        }
        if (!['claimed', 'prepared', 'cloudClaimed'].includes(record.status)) auth.fail('CONFIRMATION_REQUIRED');
        await txn.collection('advisorActions').doc(id).update({ data: { confirmedCommand: command, status: 'cloudClaimed', executionGeneration: record.executionGeneration || 1, ...(canonicalOperations ? { expectedTargets: targets } : {}) } });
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
module.exports = { createCommands, validateCommand, readSnapshot, operationTargets, runTransaction };
