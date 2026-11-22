// Homepage briefing is derived from synchronized plot/season/task/weather data.
// It never calls a model or writes records; the advisor composer handles follow-ups.
const valid = value => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
const number = value => Math.round(Number(value) * 10) / 10;

function weatherAt(plotId, today, forecastOf, observedOf) {
  const forecast = typeof forecastOf === 'function' ? forecastOf(plotId) || [] : [];
  const day = forecast.find(item => item && item.date === today) || {};
  const observed = typeof observedOf === 'function' ? observedOf(plotId, today) || {} : {};
  const precipitation = valid(day.p) ? Number(day.p) : valid(observed.p) ? Number(observed.p) : null;
  const wind = valid(day.wind) ? Number(day.wind) : valid(observed.wind) ? Number(observed.wind) : null;
  const low = valid(day.tmin) ? Number(day.tmin) : null;
  const high = valid(day.tmax) ? Number(day.tmax) : null;
  const mean = valid(day.t) ? Number(day.t) : valid(observed.t) ? Number(observed.t) : null;
  const temperature = low !== null && high !== null ? number(low) + '–' + number(high) + '°C' : mean !== null ? '日均温 ' + number(mean) + '°C' : '气温待更新';
  const rain = precipitation === null ? '降雨量待更新' : precipitation > 0 ? '有雨 ' + number(precipitation) + 'mm' : '无雨';
  return {
    available: low !== null || high !== null || mean !== null || precipitation !== null || wind !== null,
    precipitation, wind,
    text: '今天' + temperature + '，' + rain + (wind !== null && wind >= 10.8 ? '，大风 ' + number(wind) + 'm/s' : '')
  };
}

function empty(kind, title, detail, primaryText) {
  return { kind, title, detail, focusText: '', sample: false, evidence: [], taskId: '', primaryText, primaryKind: kind, followUp: '' };
}

function build(input) {
  if (input.guest) {
    const sample = input.sample || {};
    return {
      kind: 'guest', title: '示例：AI参谋结合地块和天气给建议', detail: sample.answer || '登录后，这里会结合你的地块、天气和待办给出解读。',
      focusText: [sample.plot, sample.area + ' 亩', sample.crop, sample.dayN ? '播种第 ' + sample.dayN + ' 天' : ''].filter(Boolean).join(' · '),
      sample: true, evidence: [{ label: '示例地块', text: [sample.plot, sample.area + ' 亩', sample.crop].filter(Boolean).join(' · ') }, { label: '示例问题', text: sample.ask || '' }].filter(item => item.text),
      taskId: '', primaryText: '用我的地开始', primaryKind: 'start', followUp: sample.ask || ''
    };
  }
  if (!input.hasPlots) return empty('addPlot', '先添加第一块地', '有了地块和种植季，AI参谋才能结合天气、生育期和待办给出解读。', '添加地块');
  const seasons = (input.seasons || []).filter(season => season && season.status === 'growing');
  if (!seasons.length) return empty('newSeason', '先开一季，再让AI参谋看地', '记录作物和播种日后，这里会结合生育期、地块天气和待办给出解读。', '开始新一季');

  const tasks = input.tasks || [];
  const task = tasks[0] || null;
  const season = task && seasons.find(item => item.id === task.seasonId) || seasons[0];
  const plot = (input.plots || []).find(item => item.id === season.plotId) || {};
  const stage = (input.stages || []).find(item => item.id === season.id) || {};
  const plotName = plot.name || task && task.plot || '当前地块';
  const crop = stage.crop || task && task.crop || '作物';
  const dayN = stage.dayN || null;
  const weather = weatherAt(season.plotId, input.today, input.forecastOf, input.observedOf);
  const focusText = [plotName, valid(plot.area) ? number(plot.area) + ' 亩' : '', crop, dayN ? '播种第 ' + dayN + ' 天' : stage.stage || ''].filter(Boolean).join(' · ');
  const evidence = [
    { label: '生育期', text: plotName + ' · ' + crop + (dayN ? ' · 播种第 ' + dayN + ' 天' : '') + (stage.stage ? ' · ' + stage.stage : '') },
    { label: '地块天气', text: weather.available ? weather.text : '地块天气待更新，未使用当前位置天气代替' },
    { label: '待办', text: task ? task.title + (task.due ? ' · ' + task.due : '') : '当前没有待办' }
  ];
  let title, detail;
  if (!task) {
    title = plotName + crop + '当前没有待办';
    detail = weather.available && weather.precipitation === 0 ? '今天无雨，适合巡田看看苗情；有情况可直接告诉AI参谋。' : '可结合生育期安排一次巡田，观察结果可直接告诉AI参谋。';
  } else if (weather.precipitation !== null && weather.precipitation >= 50) {
    title = '有强降雨，先核对「' + task.title + '」是否要调整';
    detail = weather.text + '；原待办' + (task.due ? task.due : '仍需核对') + '，不要冒雨作业。';
  } else if (weather.wind !== null && weather.wind >= 10.8 && /打药|喷施|飞防|喷雾/.test(task.title)) {
    title = '今天风偏大，打药安排先避开大风时段';
    detail = weather.text + '；请结合药剂说明和田间条件调整「' + task.title + '」。';
  } else if (weather.precipitation !== null && weather.precipitation > 0) {
    title = '今天有雨，「' + task.title + '」先看田间条件';
    detail = weather.text + '；原待办' + (task.due ? task.due : '仍需核对') + '，不要仅凭日期冒雨安排。';
  } else if (weather.available) {
    title = weather.precipitation === 0 ? '今天无雨，适合先处理「' + task.title + '」' : plotName + '先处理「' + task.title + '」';
    detail = weather.text + '；' + (task.due ? '待办' + task.due + '。' : '请结合田间实际情况安排。');
  } else {
    title = plotName + '先处理「' + task.title + '」';
    detail = (task.due ? '待办' + task.due : '请结合生育期安排') + '；地块天气待更新，安排前再核对实时天气。';
  }
  return {
    kind: task ? 'task' : 'ready', title, detail, focusText, sample: false, evidence,
    taskId: task ? task.id : '', primaryText: task ? '查看待办' : '接着问', primaryKind: task ? 'task' : 'follow',
    followUp: task ? plotName + '：' + task.title + '，今天该怎么安排？' : plotName + crop + '现在该重点看什么？'
  };
}

module.exports = { build, weatherAt };
