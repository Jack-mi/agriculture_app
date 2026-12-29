'use strict';
const zlib = require('zlib');

const MAX_RAW_BYTES = 2 * 1024 * 1024;
const MAX_BASE64_LEN = 2800000;
const MAX_TEXT_CHARS = 16000;
const MAX_UNZIPPED_BYTES = 8 * 1024 * 1024;
const TEXT_EXTS = new Set(['txt', 'csv', 'tsv', 'md', 'json', 'log']);
const BINARY_EXTS = new Set(['docx', 'xlsx', 'pdf']);
const ALLOWED_EXTS = new Set([...TEXT_EXTS, ...BINARY_EXTS]);

function cleanName(raw) {
  return String(raw || '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, 120);
}

function extOf(name, explicit) {
  const raw = String(explicit || '').trim().toLowerCase().replace(/^\./, '');
  if (raw) return raw;
  const match = String(name || '').toLowerCase().match(/\.([a-z0-9]+)$/);
  return match ? match[1] : '';
}

function validateAttachment(att) {
  if (!att || typeof att !== 'object' || Array.isArray(att)) {
    return { ok: false, reason: 'badargs', message: '附件格式无效' };
  }
  const name = cleanName(att.name);
  const ext = extOf(name, att.ext);
  const encoding = att.encoding;
  const content = att.content;
  if (!name || !ALLOWED_EXTS.has(ext)) {
    return { ok: false, reason: 'unsupported_type', message: '暂不支持这类文件，请发图片或 TXT / CSV / Word / Excel / PDF 文件。' };
  }
  if (encoding !== 'utf8' && encoding !== 'base64') {
    return { ok: false, reason: 'badargs', message: '附件编码不支持' };
  }
  if (typeof content !== 'string' || !content.length) {
    return { ok: false, reason: 'empty_file', message: '这个文件是空的，请换一个文件。' };
  }
  if (encoding === 'base64') {
    if (content.length > MAX_BASE64_LEN) {
      return { ok: false, reason: 'file_too_large', message: '文件超过 2MB，请先裁剪或截图后再发。' };
    }
    const compact = content.replace(/\s+/g, '');
    if (!/^[a-zA-Z0-9+/]+={0,2}$/.test(compact)) {
      return { ok: false, reason: 'badargs', message: '文件内容编码异常，请重新选择。' };
    }
    return { ok: true, name, ext, encoding, content: compact };
  }
  if (Buffer.byteLength(content, 'utf8') > MAX_RAW_BYTES) {
    return { ok: false, reason: 'file_too_large', message: '文件超过 2MB，请先拆分或截图后再发。' };
  }
  return { ok: true, name, ext, encoding, content };
}

function decodeXmlEntities(text) {
  return String(text || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&#([0-9]+);/g, (_, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&amp;/g, '&');
}

function readZipEntries(buffer, predicate) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) return [];
  const maxScan = Math.max(0, buffer.length - 65557);
  let eocdOffset = -1;
  for (let i = buffer.length - 22; i >= maxScan; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) return [];
  const entryCount = buffer.readUInt16LE(eocdOffset + 10);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);
  let cursor = cdOffset;
  let totalInflated = 0;
  const entries = [];
  for (let i = 0; i < entryCount && cursor + 46 <= buffer.length; i++) {
    if (buffer.readUInt32LE(cursor) !== 0x02014b50) break;
    const method = buffer.readUInt16LE(cursor + 10);
    const compSize = buffer.readUInt32LE(cursor + 20);
    const uncompSize = buffer.readUInt32LE(cursor + 24);
    const nameLen = buffer.readUInt16LE(cursor + 28);
    const extraLen = buffer.readUInt16LE(cursor + 30);
    const commentLen = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const nameEnd = cursor + 46 + nameLen;
    if (nameEnd > buffer.length) break;
    const entryName = buffer.toString('utf8', cursor + 46, nameEnd);
    cursor = nameEnd + extraLen + commentLen;
    if (predicate && !predicate(entryName)) continue;
    if (uncompSize > MAX_UNZIPPED_BYTES || totalInflated + uncompSize > MAX_UNZIPPED_BYTES) continue;
    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== 0x04034b50) continue;
    const localNameLen = buffer.readUInt16LE(localOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > buffer.length) continue;
    const slice = buffer.subarray(dataStart, dataEnd);
    let data = null;
    if (method === 0) {
      data = slice;
    } else if (method === 8) {
      try { data = zlib.inflateRawSync(slice, { maxOutputLength: MAX_UNZIPPED_BYTES }); }
      catch (e) { continue; }
    } else {
      continue;
    }
    totalInflated += data.length;
    if (totalInflated > MAX_UNZIPPED_BYTES) break;
    entries.push({ name: entryName, data });
  }
  return entries;
}

function extractDocx(buffer) {
  const entries = readZipEntries(buffer, name => name === 'word/document.xml');
  if (!entries.length) {
    return { ok: false, reason: 'doc_parse_failed', message: '没能读取这份 Word 文档内容，请确认是标准 .docx 文件或改为截图发给我。' };
  }
  const xml = entries[0].data.toString('utf8');
  const text = decodeXmlEntities(
    xml
      .replace(/<w:tab\s*\/?>/g, '\t')
      .replace(/<w:(?:br|cr)(?:\s[^>]*)?\/?>/g, '\n')
      .replace(/<\/w:p>/g, '\n')
      .replace(/<\/w:tr>/g, '\n')
      .replace(/<\/w:tc>/g, '\t')
      .replace(/<[^>]+>/g, '')
  )
    .replace(/\r/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!text) return { ok: false, reason: 'empty_file', message: '这份 Word 文档里没有可读文字。' };
  return { ok: true, text };
}

function parseSharedStrings(xml) {
  const values = [];
  const siRe = /<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g;
  let match;
  while ((match = siRe.exec(xml)) !== null) {
    const tParts = [];
    const tRe = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
    let tMatch;
    while ((tMatch = tRe.exec(match[1])) !== null) tParts.push(decodeXmlEntities(tMatch[1]));
    values.push(tParts.join(''));
  }
  return values;
}

function colIndexFromRef(ref) {
  const match = String(ref || '').match(/^([A-Z]+)/i);
  if (!match) return -1;
  let col = 0;
  for (const ch of match[1].toUpperCase()) col = col * 26 + (ch.charCodeAt(0) - 64);
  return col - 1;
}

function extractXlsx(buffer) {
  const entries = readZipEntries(buffer, name => name === 'xl/sharedStrings.xml' || /^xl\/worksheets\/sheet\d+\.xml$/.test(name));
  const sharedEntry = entries.find(e => e.name === 'xl/sharedStrings.xml');
  const sharedStrings = sharedEntry ? parseSharedStrings(sharedEntry.data.toString('utf8')) : [];
  const sheets = entries
    .filter(e => /^xl\/worksheets\/sheet\d+\.xml$/.test(e.name))
    .sort((a, b) => Number(a.name.match(/\d+/)[0]) - Number(b.name.match(/\d+/)[0]))
    .slice(0, 3);
  if (!sheets.length) {
    return { ok: false, reason: 'xlsx_parse_failed', message: '没能读取这份 Excel 表格内容，请确认是标准 .xlsx 文件或另存为 CSV 后发送。' };
  }
  const sections = [];
  for (const sheet of sheets) {
    const xml = sheet.data.toString('utf8');
    const rowRe = /<row(?:\s[^>]*)?>([\s\S]*?)<\/row>/g;
    const rows = [];
    let rowMatch;
    while ((rowMatch = rowRe.exec(xml)) !== null && rows.length < 200) {
      const cells = [];
      const cellRe = /<c\b([^>]*)>([\s\S]*?)<\/c>/g;
      let cellMatch;
      while ((cellMatch = cellRe.exec(rowMatch[1])) !== null) {
        const attrs = cellMatch[1] || '';
        const body = cellMatch[2] || '';
        const typeMatch = attrs.match(/\bt="([^"]+)"/);
        const type = typeMatch ? typeMatch[1] : '';
        const refMatch = attrs.match(/\br="([^"]+)"/);
        const col = refMatch ? colIndexFromRef(refMatch[1]) : cells.length;
        let val = '';
        if (type === 'inlineStr') {
          const tParts = [];
          const tRe = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
          let tm;
          while ((tm = tRe.exec(body)) !== null) tParts.push(decodeXmlEntities(tm[1]));
          val = tParts.join('');
        } else {
          const vMatch = body.match(/<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/);
          if (vMatch) {
            const rawV = decodeXmlEntities(vMatch[1]);
            val = type === 's' ? (sharedStrings[Number(rawV)] !== undefined ? sharedStrings[Number(rawV)] : rawV) : rawV;
          }
        }
        const target = col >= 0 && col < 50 ? col : cells.length;
        while (cells.length < target) cells.push('');
        cells[target] = String(val).replace(/[\r\n\t]+/g, ' ').trim();
      }
      if (cells.some(Boolean)) rows.push(cells.join('\t'));
    }
    if (rows.length) {
      const label = sheet.name.replace(/^xl\/worksheets\/|\.xml$/g, '');
      sections.push(`[${label}]\n${rows.join('\n')}`);
    }
  }
  const text = sections.join('\n\n').trim();
  if (!text) return { ok: false, reason: 'empty_file', message: '这份 Excel 表格里没有可读数据。' };
  return { ok: true, text };
}

function unescapePdfLiteral(raw) {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch !== '\\') { out += ch; continue; }
    i += 1;
    const next = raw[i];
    if (next === undefined) break;
    if (next === 'n') out += '\n';
    else if (next === 'r') out += '\r';
    else if (next === 't') out += '\t';
    else if (next === 'b') out += '\b';
    else if (next === 'f') out += '\f';
    else if (next === '(' || next === ')' || next === '\\') out += next;
    else if (/[0-7]/.test(next)) {
      const oct = raw.slice(i, i + 3).match(/^[0-7]{1,3}/)[0];
      out += String.fromCharCode(parseInt(oct, 8));
      i += oct.length - 1;
    } else {
      out += next;
    }
  }
  return out;
}

function extractPdfOperators(content) {
  const parts = [];
  const blockRe = /BT[\s\S]*?ET/g;
  let block;
  while ((block = blockRe.exec(content)) !== null) {
    const seg = block[0];
    const litRe = /\(([^()\\]*(?:\\.[^()\\]*)*)\)/g;
    let m;
    while ((m = litRe.exec(seg)) !== null) {
      const s = unescapePdfLiteral(m[1]).trim();
      if (s) parts.push(s);
    }
  }
  return parts.join(' ');
}

function extractPdf(buffer) {
  const raw = buffer.toString('latin1');
  const pieces = [];
  const direct = extractPdfOperators(raw);
  if (direct) pieces.push(direct);
  const streamRe = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let m;
  let count = 0;
  while ((m = streamRe.exec(raw)) !== null && count < 40) {
    count += 1;
    const start = m.index + m[0].indexOf(m[1]);
    const slice = buffer.subarray(start, start + m[1].length);
    try {
      const inflated = zlib.inflateSync(slice, { maxOutputLength: 2 * 1024 * 1024 }).toString('latin1');
      const extracted = extractPdfOperators(inflated);
      if (extracted) pieces.push(extracted);
    } catch (e) {
      // ignore non-FlateDecode or binary streams
    }
  }
  const text = pieces.join('\n').replace(/[^\x09\x0a\x0d\x20-\x7e\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]+/g, ' ').replace(/[ \t]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  const readable = text.replace(/\s+/g, '');
  if (readable.length < 4) {
    return { ok: false, reason: 'pdf_no_text', message: '这份 PDF 没有可直接读取的文字（可能是扫描件或加密文档），建议截图或拍照发给我识别。' };
  }
  return { ok: true, text };
}

function clampText(text) {
  const normalized = String(text || '').trim();
  if (normalized.length <= MAX_TEXT_CHARS) return { text: normalized, truncated: false };
  return { text: normalized.slice(0, MAX_TEXT_CHARS), truncated: true };
}

function extractAttachment(att) {
  const check = validateAttachment(att);
  if (!check.ok) return check;
  const { name, ext, encoding, content } = check;
  if (TEXT_EXTS.has(ext)) {
    const rawText = encoding === 'base64' ? Buffer.from(content, 'base64').toString('utf8') : content;
    const trimmed = rawText.replace(/\u0000/g, '').trim();
    if (!trimmed) return { ok: false, reason: 'empty_file', message: '这个文本文件里没有可读内容。' };
    const { text, truncated } = clampText(trimmed);
    return { ok: true, name, ext, text, truncated };
  }
  const buffer = encoding === 'base64' ? Buffer.from(content, 'base64') : Buffer.from(content, 'utf8');
  if (buffer.length > MAX_RAW_BYTES) {
    return { ok: false, reason: 'file_too_large', message: '文件超过 2MB，请先裁剪或截图后再发。' };
  }
  let res;
  if (ext === 'docx') res = extractDocx(buffer);
  else if (ext === 'xlsx') res = extractXlsx(buffer);
  else if (ext === 'pdf') res = extractPdf(buffer);
  else res = { ok: false, reason: 'unsupported_type', message: '暂不支持这类文件。' };
  if (!res.ok) return res;
  const { text, truncated } = clampText(res.text);
  return { ok: true, name, ext, text, truncated };
}

module.exports = {
  MAX_RAW_BYTES,
  MAX_BASE64_LEN,
  MAX_TEXT_CHARS,
  TEXT_EXTS,
  BINARY_EXTS,
  ALLOWED_EXTS,
  cleanName,
  extOf,
  validateAttachment,
  extractAttachment
};
