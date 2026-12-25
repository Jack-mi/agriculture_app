// 灾害预警统一规则（前后端单一真源：miniprogram/utils/weather-alerts.js ↔ cloudfunctions/weatherDaily/weather-alerts.js）
// 覆盖：连阴雨、暴雨、霜冻/急剧降温、大风、干热风。
// 连续降雨严格按自然日连续性判定，缺日或雨量缺测立即中断；不把数组相邻当日期连续。
function md(d) { return (+d.slice(5, 7)) + '月' + (+d.slice(8)) + '日'; }

function validRain(day) {
  return !!(day && day.p !== null && day.p !== undefined && day.p !== '' && Number.isFinite(Number(day.p)) && Number(day.p) >= 0);
}

function nextDay(date) {
  const time = Date.parse(date + 'T00:00:00Z');
  return Number.isFinite(time) ? new Date(time + 86400000).toISOString().slice(0, 10) : '';
}

function evaluateAlerts(days, today) {
  const out = [];
  const f = (days || []).filter(x => x && x.date > today).slice(0, 10);

  // 连阴雨：连续 ≥3 个相邻自然日，每日 ≥5mm 且累计 ≥30mm
  for (let i = 0; i < f.length; i++) {
    let j = i, sum = 0;
    while (j < f.length && validRain(f[j]) && Number(f[j].p) >= 5 && (j === i || nextDay(f[j - 1].date) === f[j].date)) {
      sum += Number(f[j].p);
      j++;
    }
    if (j - i >= 3 && sum >= 30) {
      const rounded = Math.round(sum);
      out.push({
        type: 'rain',
        name: '连阴雨',
        level: sum >= 60 ? '紧急' : '警惕',
        start: f[i].date,
        end: f[j - 1].date,
        sum: rounded,
        text: md(f[i].date) + '–' + md(f[j - 1].date) + ' 连阴雨约 ' + rounded + 'mm',
        pushText: md(f[i].date) + '起连阴雨约' + rounded + 'mm',
        rule: '连续 ≥3 天日降雨 ≥5mm，且累计 ≥30mm',
        days: f.slice(i, j)
      });
      break;
    }
  }

  // 暴雨：单日 ≥50mm
  const storm = f.find(x => x.p >= 50);
  if (storm && !out.some(a => a.type === 'rain')) {
    out.push({
      type: 'rain',
      name: '暴雨',
      level: '紧急',
      start: storm.date,
      end: storm.date,
      sum: storm.p,
      text: md(storm.date) + ' 暴雨约 ' + storm.p + 'mm',
      pushText: md(storm.date) + '暴雨约' + storm.p + 'mm',
      rule: '单日降雨 ≥50mm',
      days: [storm]
    });
  }

  // 降温霜冻：最低温 ≤0℃，或 48 小时内日均温降 ≥8℃
  const frost = f.find(x => x.tmin !== null && x.tmin !== undefined && x.tmin <= 0);
  let drop = null;
  for (let i = 2; i < f.length; i++) {
    if (f[i - 2].t - f[i].t >= 8) { drop = f[i]; break; }
  }
  if (frost || drop) {
    const d = frost || drop;
    out.push({
      type: 'frost',
      name: '霜冻',
      level: frost && frost.tmin <= -3 ? '警惕' : '注意',
      start: d.date,
      end: d.date,
      text: frost ? md(d.date) + ' 最低 ' + frost.tmin + '℃，有霜冻' : md(d.date) + ' 前后降温 8℃ 以上',
      pushText: frost ? md(d.date) + '最低' + frost.tmin + '℃有霜冻' : md(d.date) + '前后降温8℃以上',
      rule: '最低气温 ≤0℃，或 48 小时降温 ≥8℃',
      days: [d]
    });
  }

  // 大风：日最大风速 ≥10.8 m/s（6 级）
  const wind = f.find(x => x.wind >= 10.8);
  if (wind) {
    out.push({
      type: 'wind',
      name: '大风',
      level: wind.wind >= 13.9 ? '警惕' : '注意',
      start: wind.date,
      end: wind.date,
      text: md(wind.date) + ' 大风 ' + wind.wind + 'm/s',
      pushText: md(wind.date) + '大风' + wind.wind + 'm/s',
      rule: '日最大风速 ≥10.8m/s（6 级）',
      days: [wind]
    });
  }

  // 干热风：最高温 ≥32℃ 且风速 ≥3m/s（5–6 月）
  const m = +String(today || '').slice(5, 7);
  if (m >= 5 && m <= 6) {
    const dh = f.find(x => x.tmax >= 32 && x.wind >= 3);
    if (dh) {
      out.push({
        type: 'dryHotWind',
        name: '干热风',
        level: dh.tmax >= 35 ? '警惕' : '注意',
        start: dh.date,
        end: dh.date,
        text: md(dh.date) + ' 干热风（最高 ' + dh.tmax + '℃）',
        pushText: md(dh.date) + '干热风最高' + dh.tmax + '℃',
        rule: '最高气温 ≥32℃ 且风速 ≥3m/s',
        days: [dh]
      });
    }
  }

  return out;
}

function evalPushAlerts(days, today) {
  return evaluateAlerts(days, today).map(a => ({
    type: a.type,
    name: a.name,
    level: a.level,
    start: a.start,
    text: a.pushText
  }));
}

module.exports = { evaluateAlerts, evalPushAlerts };
