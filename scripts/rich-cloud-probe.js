const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { createAdmin, ROOT } = require('./cloud-admin');
function waitForActive(admin, name, options) {
  const now = options && options.now || Date.now;
  const sleep = options && options.sleep || (() => execFileSync('sleep', ['2']));
  const deadline = now() + (options && options.timeoutMs || 360000);
  let state;
  do {
    state = admin.cloud('scf', 'GetFunction', { FunctionName: name, Namespace: admin.env, ShowCode: 'FALSE' }, '2018-04-16');
    if (state.Status === 'Active') return state;
    if (['CreateFailed', 'UpdateFailed', 'Deleted', 'Deleting'].includes(state.Status)) throw Object.assign(new Error('probe_not_ready:' + state.Status), { probe: name, state: state.Status });
    if (now() >= deadline) break;
    sleep();
  } while (now() <= deadline);
  throw Object.assign(new Error('probe_readiness_timeout:' + (state && state.Status)), { probe: name, state: state && state.Status });
}

function run(options) {
  options = options || {};
  const admin = createAdmin();
  if (admin.env !== 'cloud1-d5gzevmwkdff99eb5') throw new Error('unexpected_environment');
  const name = 'richProbe' + Date.now().toString(36);
  const owner = 'probe_' + name;
  const receiptId = name + '_receipt';
  const secret = crypto.randomBytes(32).toString('hex');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'rich-probe-'));
  let created = false;
  let runError;
  try {
    fs.cpSync(path.join(ROOT, 'cloudfunctions/advisorAgent'), directory, { recursive: true, filter: source => !source.split(path.sep).includes('node_modules') });
    fs.renameSync(path.join(directory, 'index.js'), path.join(directory, 'agent.js'));
    fs.mkdirSync(path.join(directory, 'business'));
    ['service.js', 'business.js', 'business-command.js', 'business-domain.js', 'business-defaults.js', 'auth.js', 'error-info.js'].forEach(file => fs.copyFileSync(path.join(ROOT, 'cloudfunctions/userRecords', file), path.join(directory, 'business', file)));
    fs.mkdirSync(path.join(directory, 'profile'));
    ['index.js', 'auth.js'].forEach(file => fs.copyFileSync(path.join(ROOT, 'cloudfunctions/login', file), path.join(directory, 'profile', file)));
    fs.writeFileSync(path.join(directory, 'index.js'), `const cloud=require('wx-server-sdk');
cloud.init({env:cloud.DYNAMIC_CURRENT_ENV});
const actualContext=cloud.getWXContext;
cloud.getWXContext=()=>({OPENID:${JSON.stringify(owner)}});
const agent=require('./agent');
const auth=require('./auth');
const {createService}=require('./business/service');
const domain=require('./business/business-domain');
const profile=require('./profile');
const {readSnapshot}=require('./business/business-command');
const run=async event=>{
if(event.secret!==${JSON.stringify(secret)})return {ok:false,reason:'noauth'};
const db=cloud.database(),owner=${JSON.stringify(owner)},checks={};
const ids={plot:owner+'_plot',otherPlot:owner+'_other',season:owner+'_season',otherSeason:owner+'_other_season',cost:owner+'_cost',log:owner+'_log'};
try{
await db.collection('users').doc(owner).set({data:{_openid:owner,status:'active',version:1,accountEpoch:1}});
const issued=await db.runTransaction(txn=>auth.issue(txn,{_id:owner,_openid:owner,status:'active',version:1,accountEpoch:1},'rich-probe'));
const session={expectedOpenid:owner,sessionToken:issued.sessionToken};
const service=createService(db);
const call=event=>service.dispatch(owner,Object.assign({},event,session));
const changedProfile=await profile.main(Object.assign({action:'profile.update',nickname:'隔离验证资料',profileVersion:1},session));
checks.profileAuthority=changedProfile.ok&&changedProfile.profileVersion===2&&(await db.collection('users').doc(owner).get()).data.nickName==='隔离验证资料';
const profileConflict=await profile.main(Object.assign({action:'profile.update',nickname:'不应覆盖',profileVersion:1},session));
checks.profileVersionConflict=!profileConflict.ok&&profileConflict.reason==='PROFILE_VERSION_CONFLICT';
const fakeAvatar=await profile.main(Object.assign({action:'profile.update',verifiedAvatarRef:'cloud://unverified/private/avatar',profileVersion:2},session));
checks.profileAvatarRejected=!fakeAvatar.ok;
let counter=0;
const command=async(type,payload)=>{
const state=await db.runTransaction(txn=>readSnapshot(txn,owner,db.command));
const envelope={contractVersion:2,commandId:owner+':command:'+(++counter),occurredAtMs:Date.now(),commandType:type,payload,payloadHash:domain.fingerprint(payload)};
const predicted=domain.execute(state.snapshot,envelope,{today:new Date(Date.now()+28800000).toISOString().slice(0,10)});
envelope.expectedVersions=predicted.requiredReferences;
const result=await call({action:'applyBusinessCommand',command:envelope});
if(!result.ok)throw new Error('command_failed:'+type);
return {result,envelope};
};
const write=async(collection,id,next)=>{const before=await call({action:'readBusiness',collection,id});next=Object.assign({},next);delete next._id;delete next._openid;return call({action:'writeBusiness',collection,id,previous:before.record,next});};
await write('plots',ids.plot,{id:ids.plot,name:'隔离东地',area:10,lat:36.8,lng:116.9});
await write('plots',ids.otherPlot,{id:ids.otherPlot,name:'隔离西地',area:20});
await write('seasons',ids.season,{id:ids.season,plotId:ids.plot,crop:'corn',sowDate:'2026-11-01',status:'growing'});
await write('seasons',ids.otherSeason,{id:ids.otherSeason,plotId:ids.otherPlot,crop:'wheat',sowDate:'2026-11-01',status:'growing'});
await write('logs',ids.log,{id:ids.log,seasonId:ids.season,date:'2026-11-03',ops:['施肥'],text:'专用隔离测试',stockApplied:[{name:'测试肥',qty:2}]});
await write('tags',owner+'_tags',{stock:[{name:'测试肥',unit:'袋',onHand:8,lastPrice:2}],accounts:[{key:'cash',name:'测试现金',init:100}]});
const cost={id:ids.cost,date:'2026-11-03',cat:'agri',sub:'化肥',dir:'out',amount:100,allocations:[{seasonId:ids.season,amount:33.33},{seasonId:ids.otherSeason,amount:66.67}],debt:{party:'隔离供货方',settled:false,paidAmount:40},logId:ids.log};
await write('costs',ids.cost,cost);
checks.businessRoundTrip=(await call({action:'readBusiness',collection:'costs',id:ids.cost})).record.allocations[0].amount===33.33;
const context={today:'2026-11-03',sourcePage:'ledger',currentSeasonId:ids.season,plotId:ids.plot,ledgerRange:{filter:{seasonId:ids.season},version:1},plots:[{plotId:ids.plot,name:'隔离东地',area:10}],seasons:[{id:ids.season,seasonId:ids.season,plotId:ids.plot,crop:'玉米',status:'growing'}]};
if(event.intentOnly){
await write('plots',ids.otherPlot,{id:ids.otherPlot,name:'隔离东地',area:20});
const ambiguousContext={today:'2026-11-05',sourcePage:'index',ledgerRange:{filter:{currentGrowing:true},version:1},plots:[{plotId:ids.plot,name:'隔离东地',area:10},{plotId:ids.otherPlot,name:'隔离东地',area:20}],seasons:[{seasonId:ids.season,plotId:ids.plot,crop:'corn',status:'growing'},{seasonId:ids.otherSeason,plotId:ids.otherPlot,crop:'wheat',status:'growing'}]};
const duplicateName=await agent.main(Object.assign({message:'给隔离东地记今天100元化肥费，已经付了。只拟草稿。',reqId:'same_name',ctxKey:'same_name',source:'test',context:ambiguousContext},session));
checks.sameNameNoGuessedWrite=duplicateName.ok&&duplicateName.status==='succeeded'&&(duplicateName.actions||[]).length===0&&/哪|两|多个|亩|选择|具体/.test(duplicateName.reply||'');
checks.sameNameDiagnostic={ok:duplicateName.ok,status:duplicateName.status||'',reply:duplicateName.reply||'',actions:duplicateName.actions||[],model:duplicateName.model||'',toolTrace:duplicateName.toolTrace||[]};
const ordinal=await agent.main(Object.assign({message:'把第二笔改成120元。',reqId:'missing_reference',ctxKey:'missing_reference',source:'test',context:ambiguousContext},session));
checks.ordinalNoGuessedWrite=ordinal.ok&&ordinal.status==='succeeded'&&(ordinal.actions||[]).length===0&&/哪|编号|第二|指|具体|记录|账/.test(ordinal.reply||'');
checks.ordinalDiagnostic={ok:ordinal.ok,status:ordinal.status||'',reply:ordinal.reply||'',actions:ordinal.actions||[],model:ordinal.model||'',toolTrace:ordinal.toolTrace||[]};
const explicit=await agent.main(Object.assign({message:'给当前这季记2026年11月3日一笔固定120元化肥支出，没付给老王。只拟草稿。',reqId:'explicit_unpaid',ctxKey:'explicit_unpaid',source:'test',context},session));
const expense=(explicit.actions||[]).find(action=>action.type==='cost.create');
const expenseSnapshot=(await db.runTransaction(txn=>readSnapshot(txn,owner,db.command))).snapshot;
const normalizedExpense=expense&&domain.actionCard(expense,expenseSnapshot,'2026-11-05');
checks.explicitUnpaidDraft=!!explicit.ok&&!!normalizedExpense&&normalizedExpense.payload.totalCents===12000&&normalizedExpense.payload.settlement.state==='unpaid'&&normalizedExpense.payload.settlement.party==='老王';
checks.explicitDiagnostic={ok:explicit.ok,status:explicit.status||'',reply:explicit.reply||'',actions:explicit.actions||[],model:explicit.model||'',toolTrace:explicit.toolTrace||[]};
checks.noBusinessWriteBeforeConfirmation=(await db.collection('costs').where({_openid:owner}).count()).total===1;
return {ok:Object.values(checks).filter(value=>typeof value==='boolean').every(Boolean),checks,productionUserWrites:0};
}
if(!event.dataOnly){
const result=await agent.main(Object.assign({message:'查当前这季支出和未付，回答精确到分并列原账编号，不要扩大范围。',reqId:'rich_query',ctxKey:'rich',source:'test',context},session));
checks.realModel=!!result.ok&&result.status==='succeeded'&&!!result.model;
checks.realScopedTool=(result.toolTrace||[]).some(name=>['query_summary','query_costs','query_debts'].some(tool=>name.endsWith(':'+tool)));
checks.realScopedAmount=/33[.．]33/.test(result.reply||'');
checks.queryDiagnostic={ok:result.ok,status:result.status||'',reason:result.reason||'',model:result.model||'',toolTrace:result.toolTrace||[],diagnostic:result.diagnostic||null};
const persisted=await call({action:'getRequest',reqId:'rich_query'});
checks.requestReadBack=!!persisted.request&&persisted.request.status==='succeeded';
const draft=await agent.main(Object.assign({message:'帮我给当前这季记今天一笔固定20元化肥支出，已付款，不挂账户。只拟草稿让我确认。',reqId:'rich_draft',ctxKey:'rich',source:'test',context},session));
const action=(draft.actions||[]).find(action=>action.type==='cost.create');
checks.realDraft=!!draft.ok&&!!action;
checks.draftDiagnostic={ok:draft.ok,status:draft.status||'',reason:draft.reason||'',model:draft.model||'',toolTrace:draft.toolTrace||[]};
if(action){
const rawState=await db.runTransaction(txn=>readSnapshot(txn,owner,db.command));
const edited=domain.actionCard(action,rawState.snapshot,'2026-11-05');
edited.payload.note='用户在表单核对后的修改';
const revision=await call({action:'reviseBusinessDraft',actionId:action.actionId,reqId:action.reqId,card:edited,expectedDraftVersion:1});
checks.realDraftRevision=revision.ok&&revision.draftVersion===2;
const claim=await call({action:'claimAction',actionId:action.actionId,reqId:action.reqId,cardId:action.actionId,threadKey:'rich'});
const targetId='ai_'+action.actionId+':0';
const state=await db.runTransaction(txn=>readSnapshot(txn,owner,db.command));
const payload=domain.actionOperations(claim.action.canonicalDraft,state.snapshot,'2026-11-05')[0].payload;
const envelope={contractVersion:2,commandId:owner+':ai:'+action.actionId,occurredAtMs:Date.now(),commandType:'cost.create',payload,payloadHash:domain.fingerprint(payload),actionId:action.actionId,draftVersion:claim.action.draftVersion,scopeDigest:claim.action.scopeDigest};
envelope.expectedVersions=domain.execute(state.snapshot,envelope,{today:'2026-11-05'}).requiredReferences;
try{await call({action:'prepareBusinessAction',actionId:action.actionId,claimToken:claim.claimToken,command:Object.assign({},envelope,{draftVersion:1})});checks.staleDraftRejected=false;}catch(error){checks.staleDraftRejected=error.code==='DRAFT_VERSION_CONFLICT';}
const prepared=await call({action:'prepareBusinessAction',actionId:action.actionId,claimToken:claim.claimToken,command:envelope});
await call({action:'beginBusinessAction',actionId:action.actionId,claimToken:claim.claimToken,executionGeneration:prepared.generation});
await call({action:'markBusinessLocalSaved',actionId:action.actionId,claimToken:claim.claimToken,executionGeneration:prepared.generation});
await call({action:'deleteThread',threadKey:'rich'});
checks.pendingSurvivesConversationDelete=!!(await call({action:'getAction',actionId:action.actionId})).action.confirmedCommand;
await call({action:'applyBusinessCommand',command:envelope});
await call({action:'applyBusinessCommand',command:envelope});
const repeated=await call({action:'claimAction',actionId:action.actionId,reqId:action.reqId,cardId:action.actionId,threadKey:'rich'});
checks.confirmationIdempotent=!repeated.claimed&&repeated.action.status==='cloudApplied'&&(await db.collection('costs').where({_openid:owner,id:targetId}).count()).total===1;
}
}
const seasonBefore=(await call({action:'readBusiness',collection:'seasons',id:ids.season})).record;
await write('seasons',ids.season,Object.assign({},seasonBefore,{status:'done',harvestDate:'2026-11-03',yieldJin:100,saleCostId:owner+'_sale'}));
await write('costs',owner+'_sale',{id:owner+'_sale',dir:'in',cat:'grain',amount:100,date:'2026-11-03',allocations:[{seasonId:ids.season,amount:100}],saleQtyAllocations:[{seasonId:ids.season,qty:100}],harvestSeasonId:ids.season});
await write('costs',owner+'_sale',{id:owner+'_sale',dir:'in',cat:'grain',amount:120,date:'2026-11-03',allocations:[{seasonId:ids.season,amount:120}],saleQtyAllocations:[{seasonId:ids.season,qty:120}],harvestSeasonId:ids.season});
checks.harvestCorrectionSingle=(await db.collection('costs').where({_openid:owner,harvestSeasonId:ids.season}).count()).total===1;
const season=(await call({action:'readBusiness',collection:'seasons',id:ids.season})).record;
await write('seasons',ids.season,Object.assign({},season,{deletedAt:Date.now(),deletionInfo:{version:1,shares:[{costId:ids.cost,allocations:[{seasonId:ids.season,amount:33.33}],saleQtyAllocations:[]}]}}));
checks.seasonDeletionRoundTrip=!!(await call({action:'readBusiness',collection:'seasons',id:ids.season})).record.deletionInfo;
delete season.deletedAt;delete season.deletionInfo;
await write('seasons',ids.season,season);
checks.seasonRestoreRoundTrip=!(await call({action:'readBusiness',collection:'seasons',id:ids.season})).record.deletedAt;
await command('harvest.upsert',{mode:'single',seasonId:ids.season,date:'2026-11-03',yieldJinDecimal:'1000'});
const saleId=owner+'_new_sale';
await command('grainSale.create',{id:saleId,date:'2026-11-04',dir:'in',category:'grain',totalCents:480000,allocationLedger:[{seasonId:ids.season,originSeasonId:ids.season,amountCents:480000,attributionState:'active'}],soldQtyJinDecimal:'4000',grainAllocations:[{seasonId:ids.season,quantityJinDecimal:'4000'}],settlement:{state:'unpaid',party:'隔离粮站'}});
const settled=await command('debt.settle',{costId:saleId,payment:{id:saleId+':payment',amountCents:200000,occurredOn:'2026-11-05',timePrecision:'date'}});
await call({action:'applyBusinessCommand',command:settled.envelope});
checks.commandSettlement=(await call({action:'readBusiness',collection:'costs',id:saleId})).record.settlements.length===1;
await command('harvest.upsert',{mode:'single',seasonId:ids.season,date:'2026-11-03',yieldJinDecimal:'1100'});
checks.harvestQuantityIndependent=(await call({action:'readBusiness',collection:'costs',id:saleId})).record.soldQtyJinDecimal==='4000';
await command('season.start',{id:owner+'_next',plotId:ids.plot,crop:'wheat',sowDate:'2026-11-04'});
await command('season.remove',{seasonId:ids.season});
const deletedSale=(await call({action:'readBusiness',collection:'costs',id:saleId})).record;
checks.deletePreservesPayment=domain.totalCents(deletedSale)===480000&&domain.paidCents(deletedSale)===200000&&domain.activeAllocations(deletedSale).length===0;
await command('season.restore',{seasonId:ids.season});
checks.restorePastSeason=(await call({action:'readBusiness',collection:'seasons',id:owner+'_next'})).record.status==='growing'&&(await call({action:'readBusiness',collection:'seasons',id:ids.season})).record.status==='done';
await command('cost.remove',{costId:saleId});
await command('recycle.restore',{collection:'costs',id:saleId});
checks.deletedRecordReceipt=(await call({action:'readBusiness',collection:'costs',id:saleId})).record.deletedAt===undefined;
const installmentId=owner+'_installment';
await command('recurring.create',{id:installmentId,name:'隔离三期',dir:'out',category:'asset',frequency:'month',startAt:'2026-08-01',day:1,calc:{mode:'fixed'},installTotalCents:10000,installPeriods:3});
for(const [index,amount] of [[1,3333],[2,3333],[3,3334]]){
const occurrenceDate='2026-'+String(index+7).padStart(2,'0')+'-01';
const payload={ruleId:installmentId,date:occurrenceDate,occurrenceKey:installmentId+':I:'+index,costPayload:{id:owner+'_period_'+index,dir:'out',date:'2026-11-05',category:'asset',totalCents:amount,allocationLedger:[{seasonId:ids.otherSeason,originSeasonId:ids.otherSeason,amountCents:amount,attributionState:'active'}],settlement:{state:'unknown'}}};
const current=await db.runTransaction(txn=>readSnapshot(txn,owner,db.command));
const incorrect=JSON.parse(JSON.stringify(payload));incorrect.costPayload.totalCents=10000;incorrect.costPayload.allocationLedger[0].amountCents=10000;
const invalidCommand={contractVersion:2,commandId:owner+':invalid-period:'+index,commandType:'recurring.recordOccurrence',payload:incorrect,payloadHash:domain.fingerprint(incorrect),expectedVersions:[{collection:'tags',id:'tags',version:domain.version(current.snapshot.tags)}]};
let rejected=false;try{await call({action:'applyBusinessCommand',command:invalidCommand});}catch(error){rejected=error.code==='INSTALLMENT_AMOUNT_MISMATCH';}
if(!rejected)throw new Error('installment_incorrect_amount_accepted');
await command('recurring.recordOccurrence',payload);
}
const installmentState=await db.runTransaction(txn=>readSnapshot(txn,owner,db.command));
checks.installmentAmountGuard=installmentState.snapshot.costs.filter(record=>record.recurringId===installmentId).reduce((total,record)=>total+record.totalCents,0)===10000&&installmentState.snapshot.tags.recurring.find(rule=>rule.id===installmentId).enabled===false;
const guarded=(await call({action:'readBusiness',collection:'costs',id:saleId})).record;
let legacyBlocked=false;
try{await write('costs',saleId,{id:saleId,date:guarded.date,dir:'in',cat:'grain',amount:1,allocations:[{seasonId:ids.season,amount:1}],debt:{party:'隔离粮站',paidAmount:0,settled:false}});}catch(error){legacyBlocked=error.code==='SYNC_RACE';}
const guardedAfter=(await call({action:'readBusiness',collection:'costs',id:saleId})).record;
checks.legacyCostGuard=legacyBlocked&&domain.totalCents(guardedAfter)===domain.totalCents(guarded)&&domain.paidCents(guardedAfter)===domain.paidCents(guarded);
const quantitySample={id:owner+'_quantity',dir:'in',cat:'grain',amount:100,allocations:[{seasonId:ids.season,amount:50},{seasonId:ids.otherSeason,amount:30}],saleQtyAllocations:[{seasonId:ids.season,qty:500},{seasonId:ids.otherSeason,qty:300}],calc:{mode:'perJin',qty:1000,unit:'斤'}};
checks.legacyQuantityConflict=!domain.grainQuantity(quantitySample,ids.season).known&&!domain.grainQuantity(quantitySample,ids.otherSeason).known;
let impactState=(await db.runTransaction(txn=>readSnapshot(txn,owner,db.command))).snapshot;
const impact=domain.plotRemovalImpact(impactState,ids.plot);
const removalPayload={plotId:ids.plot,impactReceiptId:owner+':reviewed-impact',affectedRecordIds:impact.affectedRecordIds};
const removalCommand={contractVersion:2,commandId:owner+':remove-plot',commandType:'plot.remove',payload:removalPayload,payloadHash:domain.fingerprint(removalPayload),expectedVersions:impact.references};
const lateLog=owner+'_late_log';
await write('logs',lateLog,{id:lateLog,seasonId:ids.season,date:'2026-11-05',text:'确认期间新增'});
let impactBlocked=false;try{await call({action:'applyBusinessCommand',command:removalCommand});}catch(error){impactBlocked=error.code==='IMPACT_CHANGED';}
checks.plotConfirmationGuard=impactBlocked&&!!(await call({action:'readBusiness',collection:'plots',id:ids.plot})).record&&!!(await call({action:'readBusiness',collection:'logs',id:lateLog})).record;
impactState=(await db.runTransaction(txn=>readSnapshot(txn,owner,db.command))).snapshot;
const freshImpact=domain.plotRemovalImpact(impactState,ids.plot);
await command('plot.remove',{plotId:ids.plot,impactReceiptId:owner+':reviewed-again',affectedRecordIds:freshImpact.affectedRecordIds});
const removedSale=(await call({action:'readBusiness',collection:'costs',id:saleId})).record;
checks.plotRemovalPaymentPreserved=!(await call({action:'readBusiness',collection:'plots',id:ids.plot})).record&&domain.totalCents(removedSale)===domain.totalCents(guarded)&&domain.paidCents(removedSale)===domain.paidCents(guarded)&&removedSale.allocationLedger.every(allocation=>allocation.attributionState==='unassigned');
return {ok:Object.values(checks).filter(value=>typeof value==='boolean').every(Boolean),checks,productionUserWrites:0};
}catch(error){return {ok:false,checks,code:error.code||error.errCode||'',message:String(error.message).slice(0,300)}}
finally{for(const collection of ['plots','seasons','costs','logs','tasks','tags','config','users','advisorThreads','advisorMessages','advisorRequests','advisorActions','advisorProgress','userEvents']){for(;;){const rows=await db.collection(collection).where({_openid:owner}).limit(100).get();if(!rows.data.length)break;await Promise.all(rows.data.map(row=>db.collection(collection).doc(row._id).remove()));}}}
};
exports.main=async event=>{if(event.secret!==${JSON.stringify(secret)})return {ok:false};const result=await run(event);await cloud.database().collection('config').doc(${JSON.stringify(receiptId)}).set({data:{result,at:Date.now(),probe:true}});return result;};`);
    execFileSync(process.execPath, ['--check', path.join(directory, 'index.js')]);
    const filename = path.join(directory, 'code.zip');
    execFileSync('zip', ['-q', '-r', filename, '.', '-x', 'code.zip', 'node_modules/*'], { cwd: directory });
    const original = admin.cloud('scf', 'GetFunction', { FunctionName: 'advisorAgent', Namespace: admin.env, ShowCode: 'FALSE' }, '2018-04-16');
    const result = admin.cloud('tcb', 'CreateFunction', { FunctionName: name, EnvId: admin.env, Stamp: 'MINI_QCBASE', Code: { ZipFile: fs.readFileSync(filename).toString('base64') }, CodeSource: 'ZipFile', Handler: 'index.main', InstallDependency: 'TRUE', Runtime: original.Runtime, Role: original.Role, Timeout: 150, MemorySize: 256, Environment: original.Environment });
    if (result.SCFErrorCode) throw new Error(result.SCFErrorCode);
    created = true;
    waitForActive(admin, name);
    admin.cloud('scf', 'Invoke', { FunctionName: name, Namespace: admin.env, InvocationType: 'Event', ClientContext: JSON.stringify({ secret, dataOnly: !!options.dataOnly, intentOnly: !!options.intentOnly }) }, '2018-04-16');
    let receipt;
    for (let attempt = 0; attempt < 80; attempt++) {
      const result = admin.query('db.collection("config").doc(' + JSON.stringify(receiptId) + ').get()').rows;
      if (result.length && result[0].result) { receipt = result[0].result; break; }
      execFileSync('sleep', ['2']);
    }
    if (!receipt) throw new Error('probe_receipt_timeout');
    const filenameReceipt = path.join(ROOT, options.intentOnly ? 'tmp/v5-intent-cloud-probe.json' : 'tmp/rich-v3/v5-cloud-probe.json');
    receipt.observedAt = new Date().toISOString();
    receipt.dataOnly = !!options.dataOnly;
    receipt.intentOnly = !!options.intentOnly;
    fs.writeFileSync(filenameReceipt, JSON.stringify(receipt, null, 2));
    return receipt;
  } catch (error) {
    runError = error;
    throw error;
  } finally {
    try { admin.wx('/tcb/databasedelete', { env: admin.env, query: 'db.collection("config").doc(' + JSON.stringify(receiptId) + ').remove()' }); } catch (error) {}
    let cleanupError;
    if (created) {
      try { admin.cloud('tcb', 'DeleteFunction', { EnvId: admin.env, FunctionName: name }); }
      catch (error) { cleanupError = error; }
    }
    if (cleanupError) {
      const pending = { function: name, receiptId, directory, error: String((runError || cleanupError).message), cleanupError: String(cleanupError.message), observedAt: new Date().toISOString() };
      fs.writeFileSync(path.join(ROOT, 'tmp/v5-cloud-probe-pending.json'), JSON.stringify(pending, null, 2), { mode: 0o600 });
      if (!runError) throw cleanupError;
    } else fs.rmSync(directory, { recursive: true, force: true });
  }
}
if (require.main === module) { try { const result = run({ dataOnly: process.argv.includes('--data-only'), intentOnly: process.argv.includes('--intent-only') }); console.log(JSON.stringify(result)); if (!result.ok) process.exitCode = 1; } catch (error) { console.error(error.message); process.exitCode = 1; } }
module.exports = { run, waitForActive };
