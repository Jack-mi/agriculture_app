// 和风天气 v1 适配层（零依赖）：JWT(Ed25519) 鉴权 + 每日/实时/逐小时三个只读端点。
// 对外输出与原 Open-Meteo 字段同名，调用方不需要感知供应商切换。
// 凭据只从环境变量读：QWEATHER_API_HOST / QWEATHER_PROJECT_ID / QWEATHER_KEY_ID /
// QWEATHER_DEVELOPER_ID / QWEATHER_PRIVATE_KEY，缺任意一项即视为未配置。
const https = require('https');
const crypto = require('crypto');
const zlib = require('zlib');

const TOKEN_TTL = 900; // 秒，和风允许的最长有效期是 24 小时，这里按官方建议取 15 分钟

function config() {
  const host = (process.env.QWEATHER_API_HOST || '').trim();
  const projectId = (process.env.QWEATHER_PROJECT_ID || '').trim();
  const keyId = (process.env.QWEATHER_KEY_ID || '').trim();
  const developerId = (process.env.QWEATHER_DEVELOPER_ID || '').trim();
  const privateKey = (process.env.QWEATHER_PRIVATE_KEY || '').replace(/\\n/g, '\n').trim();
  return host && projectId && keyId && developerId && privateKey ? { host, projectId, keyId, developerId, privateKey } : null;
}

function available() { return !!config(); }

let cachedToken = { value: '', expiresAt: 0 };

// 和风 JWT：Header 用 alg + kid(凭据ID)，Payload 用 iss(开发者ID) + sub(项目ID) + iat + exp
function token(cfg) {
  if (cachedToken.value && Date.now() < cachedToken.expiresAt - 60000) return cachedToken.value;
  const now = Math.floor(Date.now() / 1000);
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const input = encode({ alg: 'EdDSA', kid: cfg.keyId }) + '.' + encode({ iss: cfg.developerId, sub: cfg.projectId, iat: now - 30, exp: now + TOKEN_TTL });
  const signature = crypto.sign(null, Buffer.from(input), cfg.privateKey).toString('base64url');
  cachedToken = { value: input + '.' + signature, expiresAt: (now + TOKEN_TTL) * 1000 };
  return cachedToken.value;
}

function request(cfg, path, timeout) {
  return new Promise((resolve, reject) => {
    let timer;
    let req;
    const fail = error => { clearTimeout(timer); reject(error); };
    req = https.get({ host: cfg.host, path, headers: { Authorization: 'Bearer ' + token(cfg), 'Accept-Encoding': 'gzip' } }, res => {
      const chunks = [];
      res.on('error', fail);
      res.on('aborted', () => fail(Object.assign(new Error('upstream response aborted'), { code: 'upstream' })));
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        clearTimeout(timer);
        // 先判状态码：错误响应不需要解压解析
        if (res.statusCode !== 200) return reject(Object.assign(new Error('http_' + res.statusCode), { code: 'upstream' }));
        let body = Buffer.concat(chunks);
        if (res.headers['content-encoding'] === 'gzip') {
          try { body = zlib.gunzipSync(body); } catch (error) { return reject(Object.assign(new Error('bad_gzip'), { code: 'upstream' })); }
        }
        let parsed;
        try { parsed = JSON.parse(body.toString('utf8')); } catch (error) { return reject(Object.assign(new Error('bad_json'), { code: 'upstream' })); }
        resolve(parsed);
      });
    });
    req.on('error', fail);
    timer = setTimeout(() => req.destroy(Object.assign(new Error('timeout'), { code: 'upstream_timeout' })), timeout || 8000);
  });
}

const round1 = value => (typeof value === 'number' && Number.isFinite(value) ? Math.round(value * 10) / 10 : null);
const num = value => (value && typeof value.value === 'number' ? value.value : null);
const maxOf = (...values) => {
  const hits = values.filter(value => typeof value === 'number' && Number.isFinite(value));
  return hits.length ? Math.max(...hits) : null;
};
const sumOf = (...values) => {
  const hits = values.filter(value => typeof value === 'number' && Number.isFinite(value));
  return hits.length ? hits.reduce((total, value) => total + value, 0) : null;
};

// 和风 daily 的时间戳带 +08:00；统一折成北京自然日的日期串
function beijingDate(value) {
  if (typeof value !== 'string' || !value) return '';
  const normalized = /(?:Z|[+-]\d{2}:?\d{2})$/.test(value) ? value : value + '+08:00';
  const time = Date.parse(normalized);
  return Number.isFinite(time) ? new Date(time + 8 * 3600e3).toISOString().slice(0, 10) : '';
}

// 客户端与订阅消息都按 WMO 码解析天气现象，这里把和风码归一化，老客户端无需发版即可继续显示。
const WMO = {
  100: 0, 101: 2, 102: 1, 103: 2, 104: 3, 150: 0, 151: 2, 152: 1, 153: 2,
  300: 80, 301: 82, 302: 95, 303: 99, 304: 96, 305: 61, 306: 63, 307: 65, 308: 65,
  309: 51, 310: 65, 311: 65, 312: 65, 313: 66, 314: 61, 315: 63, 316: 65, 317: 65, 318: 65, 399: 61,
  400: 71, 401: 73, 402: 75, 403: 75, 404: 68, 405: 68, 406: 68, 407: 85, 408: 71, 409: 73, 410: 75, 499: 71,
  500: 45, 501: 45, 502: 45, 503: 45, 504: 45, 507: 45, 508: 45, 509: 45, 510: 45, 511: 45, 512: 45, 513: 45, 514: 45, 515: 45,
  900: 0, 901: 0
};
const wmoOf = code => (Number.isFinite(code) ? (WMO[code] === undefined ? null : WMO[code]) : null);

function mapDay(day) {
  const daytime = day.daytime || {};
  const nighttime = day.nighttime || {};
  const probability = maxOf(
    daytime.precipitation && typeof daytime.precipitation.probability === 'number' ? daytime.precipitation.probability : null,
    nighttime.precipitation && typeof nighttime.precipitation.probability === 'number' ? nighttime.precipitation.probability : null
  );
  const code = Number((daytime.condition || {}).code || (nighttime.condition || {}).code);
  return {
    date: beijingDate(day.forecastStartTime),
    t: round1(num(day.temperatureAvg)),
    tmax: round1(num(day.temperatureMax)),
    tmin: round1(num(day.temperatureMin)),
    p: round1(sumOf(num(daytime.precipitation && daytime.precipitation.amount), num(nighttime.precipitation && nighttime.precipitation.amount))),
    // 风取白天/夜间持续风速的较大值，不用 windGustMax：阵风口径会把大风预警放大
    wind: round1(maxOf(num(daytime.wind && daytime.wind.speed), num(nighttime.wind && nighttime.wind.speed))),
    weatherCode: wmoOf(code),
    precipProbabilityPct: probability === null ? null : Math.round(probability * 100)
  };
}

function mapCurrent(hour) {
  const code = Number((hour.condition || {}).code);
  const time = beijingDate(hour.validTime);
  return {
    time: hour.validTime,
    temperatureC: round1(num(hour.temperature)),
    apparentTemperatureC: round1(num(hour.feelsLike)),
    weatherCode: wmoOf(code),
    // 和风实时没有 isDay，用当地 06–18 点近似昼夜
    isDay: time ? (Number(hour.validTime.slice(11, 13)) >= 6 && Number(hour.validTime.slice(11, 13)) < 18) : null,
    windKmh: round1(num(hour.wind && hour.wind.speed) === null ? null : num(hour.wind && hour.wind.speed) * 3.6)
  };
}

function mapHour(hour) {
  const code = Number((hour.condition || {}).code);
  const speed = num(hour.wind && hour.wind.speed);
  return {
    time: hour.forecastTime,
    temperatureC: round1(num(hour.temperature)),
    humidityPct: typeof hour.humidity === 'number' ? Math.round(hour.humidity * 100) : null,
    windKmh: speed === null ? null : round1(speed * 3.6),
    windDirectionDeg: round1(hour.wind && hour.wind.direction ? hour.wind.direction.degree : null),
    precipProbabilityPct: hour.precipitation && typeof hour.precipitation.probability === 'number' ? Math.round(hour.precipitation.probability * 100) : null,
    precipMm: round1(num(hour.precipitation && hour.precipitation.amount)),
    weatherCode: wmoOf(code)
  };
}

async function daily(lat, lng, days) {
  const cfg = config();
  if (!cfg) throw Object.assign(new Error('qweather_not_configured'), { code: 'not_configured' });
  const body = await request(cfg, '/weather/v1/daily/' + lat + '/' + lng + '?days=' + (days || 7) + '&localTime=true');
  return (body.days || []).map(mapDay);
}

async function current(lat, lng) {
  const cfg = config();
  if (!cfg) throw Object.assign(new Error('qweather_not_configured'), { code: 'not_configured' });
  const body = await request(cfg, '/weather/v1/current/' + lat + '/' + lng + '?localTime=true');
  return mapCurrent(body, lat, lng);
}

async function hourly(lat, lng, hours) {
  const cfg = config();
  if (!cfg) throw Object.assign(new Error('qweather_not_configured'), { code: 'not_configured' });
  const body = await request(cfg, '/weather/v1/hourly/' + lat + '/' + lng + '?hours=' + (hours || 24) + '&localTime=true');
  return (body.hours || []).map(mapHour);
}

// 时光机只接受 LocationID，且不含今天；同一坐标的 LocationID 进程内缓存，避免每块地都查一次 GeoAPI。
const locationCache = new Map();

async function locationId(cfg, lat, lng) {
  const key = Number(lat).toFixed(4) + ',' + Number(lng).toFixed(4);
  if (locationCache.has(key)) return locationCache.get(key);
  const body = await request(cfg, '/geo/v2/city/lookup?location=' + Number(lng).toFixed(4) + ',' + Number(lat).toFixed(4) + '&lang=zh');
  const id = body && body.location && body.location[0] && body.location[0].id;
  if (!id) throw Object.assign(new Error('geo_empty'), { code: 'upstream' });
  if (locationCache.size >= 500) locationCache.delete(locationCache.keys().next().value);
  locationCache.set(key, id);
  return id;
}

// 逐日历史：和风日值没有风速和日均温，日均温取逐小时均值、风取逐小时最大风速（km/h → m/s）。
async function history(lat, lng, dates) {
  const cfg = config();
  if (!cfg) throw Object.assign(new Error('qweather_not_configured'), { code: 'not_configured' });
  const id = await locationId(cfg, lat, lng);
  const out = {};
  for (const date of dates) {
    const body = await request(cfg, '/v7/historical/weather?location=' + id + '&date=' + String(date).replace(/-/g, '') + '&unit=m');
    const daily = body && body.weatherDaily;
    if (!daily) continue;
    const hourly = body.weatherHourly || [];
    const temps = hourly.map(hour => Number(hour.temp)).filter(Number.isFinite);
    const winds = hourly.map(hour => Number(hour.windSpeed)).filter(Number.isFinite);
    const tmax = Number(daily.tempMax), tmin = Number(daily.tempMin);
    out[date] = {
      t: round1(temps.length ? temps.reduce((sum, value) => sum + value, 0) / temps.length : (tmax + tmin) / 2),
      tmax: round1(tmax),
      tmin: round1(tmin),
      p: round1(Number(daily.precip)),
      wind: winds.length ? round1(Math.max(...winds) / 3.6) : null,
      provider: 'qweather'
    };
  }
  return out;
}

module.exports = { available, daily, current, hourly, history, beijingDate, mapDay, mapCurrent, mapHour };
