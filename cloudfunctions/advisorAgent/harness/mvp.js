'use strict';
const skills = require('./skills');

const VERSION = 'mas-harness-mvp/1';
const DRAFT_VERSION = 'mas-harness-draft/1';
const READ_ONLY_TOOL = /^(?:query_|read_record$|kb_search$|pesticide_check$|weather_forecast$|memory_search$|agro_calc$)/;
const READ_ONLY_INTENT = /只读|仅查询|只查询|不修改|不要修改|不要写入/;
const QUERY_INTENT = /查|看|多少|汇总|对比|分析|复盘|能不能|适不适合|怎么样|情况|天气|生育期|余额|欠款/;
const GENERAL_READ_INTENT = /查|看|多少|汇总|对比|分析|复盘|总结|盘点|概况|整体|哪些|什么|怎么|咋样|能不能|能否|可不可以|适不适合|有没有|是否|几[个块次天斤亩]|算|统计|去年|前年|往季|积温|降雨|霜冻|大风|最高温|最低温|温度|介绍|解释|科普|为什么|原因|怎么办|徒长|防治|还剩|余额|欠|天气|生育期|资料|情况/;
const DRAFT_INTENT = /拟|起草|草稿|帮我记|记一下|记下|提醒我|设提醒/;
const WRITE_INTENT = /记一笔|记账|入账|新增|创建|修改|更正|改成|删除|删掉|移除|恢复|永久|彻底|清空|完成待办|标记完成|安排.{0,8}待办|开季|收获|售粮|卖粮|结款|付款|预付|入库|出库|校准|定位|保存|记住|忘掉/;

function crossDomain(event) {
  const message = String(event && event.message || '');
  const domains = [/账本|账目|支出|收入|费用|欠款|结款|库存|预算/, /农事|种植|小麦|玉米|天气|农业|生育|地块|植保|管理建议/, /日志|待办|作业记录/];
  return domains.filter(pattern => pattern.test(message)).length >= 2;
}
function shouldOrchestrate(event) { return !(event && (event.image || event.attachment)) && crossDomain(event); }
function eligible(event, route) {
  const message = String(event && event.message || '');
  const affirmative = message.replace(/(?:不|不要|禁止|无需)(?:修改|新增|创建|删除|删掉|写入|记账|入账|保存|执行|处理|更改|变更|清空|移除)(?:任何|所有|业务|相关|原始|原有|数据|记录|操作|内容|信息)*/g, '');
  return route === 'orchestrator' && crossDomain(event) && !(event && (event.image || event.attachment)) && READ_ONLY_INTENT.test(message) && !WRITE_INTENT.test(affirmative);
}
function isImplicitReadOnly(event, route) {
  const message = String(event && event.message || '');
  if (!message || (event && (event.image || event.attachment))) return false;
  if (route !== 'orchestrator' || !crossDomain(event)) return false;
  const affirmative = message.replace(/(?:不|不要|禁止|无需)(?:修改|新增|创建|删除|删掉|写入|记账|入账|保存|执行|处理|更改|变更|清空|移除)(?:任何|所有|业务|相关|原始|原有|数据|记录|操作|内容|信息)*/g, '');
  return QUERY_INTENT.test(message) && !WRITE_INTENT.test(affirmative) && !DRAFT_INTENT.test(affirmative);
}
function isReadOnlyQuery(event) {
  const message = String(event && event.message || '');
  if (!message || (event && (event.image || event.attachment))) return false;
  const affirmative = message.replace(/(?:不|不要|禁止|无需)(?:修改|新增|创建|删除|删掉|写入|记账|入账|保存|执行|处理|更改|变更|清空|移除)(?:任何|所有|业务|相关|原始|原有|数据|记录|操作|内容|信息)*/g, '');
  if (WRITE_INTENT.test(affirmative) || DRAFT_INTENT.test(affirmative)) return false;
  if (/帮我(?:记|写|建|改|删|算后记|开|校|移|补)/.test(affirmative)) return false;
  return GENERAL_READ_INTENT.test(message) || READ_ONLY_INTENT.test(message);
}
function publicSkill(skill) { return { name: skill.name, version: skill.version, sha256: skill.sha256 }; }
async function schedule(packets, execute, { maxParallel = 2, transition = async () => {}, readOnly = true } = {}) {
  if (!Array.isArray(packets) || packets.length > 3 || new Set(packets.map(packet => packet.id)).size !== packets.length) throw new Error('invalid_work_packets');
  const results = new Array(packets.length);
  let cursor = 0;
  async function worker() {
    for (;;) {
      const index = cursor++;
      if (index >= packets.length) return;
      const packet = packets[index];
      const startedAt = Date.now();
      await transition({ packetId: packet.id, agent: packet.agent, status: 'running', attempt: 1, startedAt });
      try {
        const value = await execute(packet);
        if (readOnly && value && value.drafted) throw new Error('read_only_packet_drafted');
        results[index] = value;
        await transition({ packetId: packet.id, status: value && value.error ? 'failed' : 'succeeded', finishedAt: Date.now(), durationMs: Date.now() - startedAt, ...(value && value.error ? { error: String(value.error).slice(0, 80) } : {}) });
      } catch (error) {
        results[index] = { error: 'packet_failed' };
        await transition({ packetId: packet.id, status: 'failed', finishedAt: Date.now(), durationMs: Date.now() - startedAt, error: String(error.code || error.message || 'packet_failed').slice(0, 80) });
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(maxParallel, packets.length) }, worker));
  return results;
}
function createRun({ reqId, openid, records, experts, budget, readOnly = true, executionGeneration }) {
  const packets = new Map();
  const skillRefs = new Map();
  const transition = async value => {
    packets.set(value.packetId, { ...(packets.get(value.packetId) || {}), ...value });
    await records.checkpoint(openid, reqId, { version: readOnly ? VERSION : DRAFT_VERSION, readOnly, packet: packets.get(value.packetId) }, executionGeneration);
  };
  return {
    async begin() {
      await records.checkpoint(openid, reqId, { version: readOnly ? VERSION : DRAFT_VERSION, readOnly, status: 'running', maxParallel: readOnly ? 2 : 1, budget: { modelTurns: budget.n } }, executionGeneration);
    },
    prepare(calls) {
      return calls.map((call, index) => {
        const fn = call.function || {};
        const spec = experts[fn.name];
        if (!spec || !call.id) return { invalid: true, raw: fn.name || '' };
        let args;
        try { args = JSON.parse(fn.arguments || '{}'); } catch { args = null; }
        if (!args || typeof args.request !== 'string' || !args.request.trim() || args.request.length > 800 || Object.keys(args).some(key => key !== 'request')) return { invalid: true, raw: fn.name };
        const skill = skills.load(spec.role, { readOnly });
        skillRefs.set(skill.name, publicSkill(skill));
        const allowedTools = spec.tools.filter(tool => readOnly ? READ_ONLY_TOOL.test(tool.function.name) : true);
        if (!allowedTools.length) return { invalid: true, raw: fn.name };
        return { id: reqId + ':packet:' + String(call.id).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80), call, spec, request: args.request, agent: spec.role, skill, allowedTools };
      });
    },
    async execute(packets, runPacket) {
      if (packets.some(packet => packet.invalid)) return packets.map(packet => ({ error: 'invalid_work_packet', packet }));
      const runnable = packets.filter(packet => !packet.invalid);
      for (const packet of runnable) await transition({ packetId: packet.id, agent: packet.agent, status: 'prepared', attempt: 1, skill: publicSkill(packet.skill), allowedTools: packet.allowedTools.map(tool => tool.function.name) });
      const values = await schedule(runnable, runPacket, { maxParallel: readOnly ? 2 : 1, transition, readOnly });
      return values.map((value, index) => ({ ...value, packet: runnable[index] }));
    },
    summary() {
      const rows = Array.from(packets.values());
      return { version: readOnly ? VERSION : DRAFT_VERSION, readOnly, maxParallel: readOnly ? 2 : 1, packetCount: rows.length, succeeded: rows.filter(row => row.status === 'succeeded').length, failed: rows.filter(row => row.status === 'failed').length, skills: Array.from(skillRefs.values()) };
    }
  };
}
module.exports = { VERSION, DRAFT_VERSION, eligible, isImplicitReadOnly, isReadOnlyQuery, crossDomain, shouldOrchestrate, schedule, createRun, READ_ONLY_TOOL };
