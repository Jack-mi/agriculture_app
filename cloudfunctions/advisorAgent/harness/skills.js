'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const BY_ROLE = { bookkeeper: 'bookkeeping', agronomist: 'agronomy', logger: 'fieldwork' };
const DRAFT_BY_ROLE = { bookkeeper: 'bookkeeping-draft', agronomist: 'agronomy-draft', logger: 'fieldwork-draft' };
function load(role, { readOnly = true } = {}) {
  const name = (readOnly ? BY_ROLE : DRAFT_BY_ROLE)[role];
  if (!name) throw new Error('unknown_skill_role');
  const filename = path.join(__dirname, '..', 'skills', name, 'SKILL.md');
  const source = fs.readFileSync(filename, 'utf8');
  const match = source.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!match) throw new Error('invalid_skill:' + name);
  const field = key => {
    const found = match[1].match(new RegExp('^' + key + ':\\s*(.+)$', 'm'));
    if (!found) throw new Error('invalid_skill_' + key + ':' + name);
    return found[1].trim();
  };
  if (field('name') !== name || !field('description') || !/^\d+\.\d+\.\d+$/.test(field('version'))) throw new Error('invalid_skill_metadata:' + name);
  return { name, version: field('version'), sha256: crypto.createHash('sha256').update(source).digest('hex'), text: match[2].trim().slice(0, 8000) };
}
module.exports = { load, BY_ROLE, DRAFT_BY_ROLE };
