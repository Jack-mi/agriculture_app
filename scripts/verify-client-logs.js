const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { executor } = require('./local-data-backup');
const { createAdmin } = require('./cloud-admin');

function verify() {
  const admin = createAdmin();
  const evaluate = executor();
  const marker = 'verify_logs_' + Date.now().toString(36) + '_' + crypto.randomBytes(4).toString('hex');
  const receipt = { at: new Date().toISOString(), marker, checks: {}, cleanup: false, businessWrites: 0, rawConversationRead: false };
  let owner;
  try {
    owner = evaluate('function(){return wx.getStorageSync("guyuji_openid")||"";}');
    if (!owner) throw new Error('no_account');
    const before = evaluate('function(){const owner=wx.getStorageSync("guyuji_openid");return ["guyuji_db_v1","guyuji_chat_threads","guyuji_chat_v2_"+owner].map(key=>JSON.stringify({key,value:wx.getStorageSync(key)})).join("\\n");}');
    const beforeHash = crypto.createHash('sha256').update(before).digest('hex');
    const source = 'async function(){const owner=' + JSON.stringify(owner) + ',marker=' + JSON.stringify(marker) + ';if(wx.getStorageSync("guyuji_openid")!==owner)throw new Error("account_changed");const diagnostic=require("utils/diagnostics.js"),activity=require("utils/activity.js");const original=wx.cloud.callFunction;const first=diagnostic.report("voice.recognize",{retcode:-30003,msg:"fixture-only-private-text"},{owner,reqId:marker});const repeated=diagnostic.report("voice.recognize",{retcode:-30003},{owner,reqId:marker});let offlineRetained=false;try{wx.cloud.callFunction=function(input){if(input.name==="userRecords"&&input.data.action==="putEvents")return Promise.reject(new Error("offline"));return original.call(this,input);};await activity.flush();offlineRetained=(wx.getStorageSync(activity.KEY+owner)||[]).some(event=>event.id===first);}finally{wx.cloud.callFunction=original;}await activity.flush();const pending=(wx.getStorageSync(activity.KEY+owner)||[]).filter(event=>event.reqId===marker);return {created:!!first,deduplicated:repeated===null,offlineRetained,uploaded:pending.length===0,buildVersion:require("utils/build-version.js"),loggerAvailable:typeof wx.getRealtimeLogManager==="function"};}';
    Object.assign(receipt.checks, evaluate(source));
    const result = admin.query('db.collection("userEvents").where(' + JSON.stringify({ _openid: owner, reqId: marker }) + ').field({id:true,source:true,diagnostic:true,appVersion:true,expiresAt:true}).get()');
    const row = result.rows[0];
    Object.assign(receipt.checks, { cloudSingleEvent: result.rows.length === 1, originalCode: !!row && row.diagnostic.nativeCode === '-30003', testSource: !!row && row.source === 'test', versioned: !!row && row.appVersion === require('../miniprogram/utils/build-version'), expiry: !!row && row.expiresAt > Date.now(), noPrivateText: !JSON.stringify(result.rows).includes('fixture-only-private-text') });
    const after = evaluate('function(){const owner=wx.getStorageSync("guyuji_openid");return ["guyuji_db_v1","guyuji_chat_threads","guyuji_chat_v2_"+owner].map(key=>JSON.stringify({key,value:wx.getStorageSync(key)})).join("\\n");}');
    receipt.checks.businessAndChatPreserved = beforeHash === crypto.createHash('sha256').update(after).digest('hex');
  } catch (error) {
    receipt.failed = true;
  } finally {
    if (owner) {
      try {
        admin.wx('/tcb/databasedelete', { env: admin.env, query: 'db.collection("userEvents").where(' + JSON.stringify({ _openid: owner, reqId: marker, source: 'test' }) + ').remove()' });
        const cloudRemaining = admin.query('db.collection("userEvents").where(' + JSON.stringify({ _openid: owner, reqId: marker }) + ').field({id:true}).get()').rows.length;
        const localClean = evaluate('function(){const owner=' + JSON.stringify(owner) + ',marker=' + JSON.stringify(marker) + ';if(wx.getStorageSync("guyuji_openid")!==owner)return false;const key="guyuji_activity_pending_v2_"+owner;const saved=wx.getStorageSync(key)||[];wx.setStorageSync(key,saved.filter(event=>event.reqId!==marker));return !(wx.getStorageSync(key)||[]).some(event=>event.reqId===marker);}');
        receipt.cleanup = cloudRemaining === 0 && localClean === true;
      } catch (error) { receipt.cleanup = false; }
    }
    const booleans = Object.entries(receipt.checks).filter(([key]) => key !== 'buildVersion');
    receipt.ok = !receipt.failed && receipt.cleanup && booleans.length > 0 && booleans.every(([,value]) => value === true);
    const directory = path.join(os.homedir(), '.local/share/agriculture');
    fs.writeFileSync(path.join(directory, 'client-log-verification.json'), JSON.stringify(receipt, null, 2), { mode: 0o600 });
  }
  return receipt;
}

if (require.main === module) {
  try { const result = verify(); console.log(JSON.stringify(result)); if (!result.ok) process.exitCode = 1; }
  catch (error) { console.error('客户端日志端到端验证未通过，请核对私有回执；没有输出业务数据或凭据。'); process.exitCode = 1; }
}

module.exports = { verify };
