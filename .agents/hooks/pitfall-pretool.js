#!/usr/bin/env node
'use strict';
// Antigravity PreToolUse Hook：实时拦截已知高危操作（docs/pitfalls.md）。
// 严格遵循 camelCase protojson 契约；解析失败时 fail-open 返回 {"decision":"allow"}。
const fs = require('node:fs');
const path = require('node:path');

function respond(decision, reason) {
  const payload = reason ? { decision, reason } : { decision };
  process.stdout.write(JSON.stringify(payload) + '\n');
}

function main() {
  let raw = '';
  try { raw = fs.readFileSync(0, 'utf8'); } catch { return respond('allow'); }
  if (!raw.trim()) return respond('allow');
  let input;
  try { input = JSON.parse(raw); } catch { return respond('allow'); }

  const toolCall = input && input.toolCall;
  if (!toolCall || typeof toolCall.name !== 'string') return respond('allow');
  const name = toolCall.name;
  const args = toolCall.args && typeof toolCall.args === 'object' ? toolCall.args : {};
  const repoRoot = path.resolve(__dirname, '../..');

  let guard;
  try { guard = require(path.join(repoRoot, 'scripts/pitfall-guard.js')); }
  catch { return respond('allow'); }

  if (name === 'run_command') {
    const res = guard.inspectCommand(args.CommandLine || '', { root: repoRoot });
    return respond(res.decision === 'deny' ? 'deny' : 'allow', res.reason || '');
  }

  if (name === 'write_file') {
    const res = guard.inspectFileEdit(args.Path || '', args.Content || '', { root: repoRoot, isFullWrite: true });
    return respond(res.decision === 'deny' ? 'deny' : 'allow', res.reason || '');
  }

  if (name === 'edit_file') {
    const filePath = args.Path || '';
    const edits = Array.isArray(args.Edits) && args.Edits.length
      ? args.Edits
      : [{ Target: args.Target || '', Replacement: args.Replacement || '' }];
    for (const edit of edits) {
      const res = guard.inspectFileEdit(filePath, edit.Replacement || '', {
        root: repoRoot,
        target: edit.Target || '',
        isFullWrite: false
      });
      if (res.decision === 'deny') return respond('deny', res.reason || '');
    }
    return respond('allow');
  }

  return respond('allow');
}

try { main(); } catch { respond('allow'); }
