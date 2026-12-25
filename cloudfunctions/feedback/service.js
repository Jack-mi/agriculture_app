const CATEGORIES = ['bug', 'idea', 'data', 'other'];
const ENV_VERSIONS = ['develop', 'trial', 'release'];
const MIN_CONTENT = 5;
const MAX_CONTENT = 500;
const MAX_IMAGES = 3;
const MIN_GAP_MS = 30 * 1000;
const DAILY_LIMIT = 20;
const SECRET_PATTERN = /data:[^;]+;base64,|-----BEGIN .*PRIVATE KEY-----|\b(?:sk|AKIA)-[A-Za-z0-9]{16,}/;

function fail(code) { const error = new Error(code); error.code = code; throw error; }

function text(value, max) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') fail('badargs');
  const trimmed = value.trim();
  if (trimmed.length > max || SECRET_PATTERN.test(trimmed)) fail('badargs');
  return trimmed;
}

function imageId(value) {
  if (typeof value !== 'string' || value.length > 300 || !/^cloud:\/\/[A-Za-z0-9._-]+\/feedback\/[A-Za-z0-9._/-]+$/.test(value)) fail('badargs');
  return value;
}

const PAGE_PATTERN = /^(?:pages|subpackages)\/[a-z0-9-]+\/[a-z0-9-]+$/i;

function beijingDayStart(nowMs) {
  const day = new Date(nowMs + 8 * 3600e3).toISOString().slice(0, 10);
  return Date.parse(day + 'T00:00:00+08:00');
}

function validation(event) {
  const content = text(event.content, MAX_CONTENT);
  if (content.length < MIN_CONTENT) fail('badargs');
  const images = event.images === undefined ? [] : event.images;
  if (!Array.isArray(images) || images.length > MAX_IMAGES) fail('badargs');
  const page = text(event.page, 64);
  if (page && !PAGE_PATTERN.test(page)) fail('badargs');
  const submissionId = text(event.submissionId, 32);
  if (!/^[a-f0-9]{16,32}$/.test(submissionId)) fail('badargs');
  return {
    category: CATEGORIES.includes(event.category) ? event.category : 'other',
    content,
    images: images.map(imageId),
    page,
    appVersion: text(event.appVersion, 20),
    envVersion: ENV_VERSIONS.includes(event.envVersion) ? event.envVersion : '',
    system: text(event.system, 40),
    model: text(event.model, 40),
    submissionId
  };
}

function createService(db) {
  async function submit(openid, event) {
    const record = validation(event);
    const now = Date.now();
    const duplicate = await db.collection('feedback').where({ _openid: openid, submissionId: record.submissionId }).limit(1).get();
    if (duplicate.data.length) {
      const existing = duplicate.data[0];
      return { ok: true, id: existing._id, createdAt: existing.createdAt, duplicate: true };
    }
    const recent = await db.collection('feedback').where({ _openid: openid }).orderBy('createdAt', 'desc').limit(5).get();
    const last = recent.data.reduce((latest, item) => Math.max(latest, item.createdAt || 0), 0);
    if (last && now - last < MIN_GAP_MS) fail('too_fast');
    const dayStart = beijingDayStart(now);
    const today = await db.collection('feedback').where({ _openid: openid, createdAt: db.command.gt(dayStart) }).count();
    if (today.total >= DAILY_LIMIT) fail('too_many');
    const added = await db.collection('feedback').add({
      data: Object.assign({ _openid: openid, status: 'new', createdAt: now }, record)
    });
    return { ok: true, id: added._id, createdAt: now };
  }
  return { submit };
}

module.exports = { createService, validation, beijingDayStart, CATEGORIES, MAX_CONTENT, MAX_IMAGES };
