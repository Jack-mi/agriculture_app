function scene(current) {
  if (!current) return '';
  const { weatherCode: code, isDay, windKmh } = current;
  if ([95, 96, 99].includes(code)) return 'storm';
  if ([71, 73, 75, 77, 85, 86].includes(code)) return 'snow';
  if ([51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82].includes(code)) return 'rain';
  if ([45, 48].includes(code)) return 'fog';
  if (![0, 1, 2, 3].includes(code)) return '';
  if (windKmh >= 40) return 'wind';
  if (code === 0) return isDay === false ? 'night' : 'sun';
  return code === 3 ? 'overcast' : 'clouds';
}

function label(current, key) {
  if (current && [56, 57, 66, 67].includes(current.weatherCode)) return '冻雨';
  if (current && [96, 99].includes(current.weatherCode)) return '雷雨伴冰雹';
  return { sun: '晴', night: '夜晴', clouds: '多云', overcast: '阴', fog: '雾', wind: '大风', rain: '雨', storm: '雷雨', snow: '雪' }[key] || '当前天气待获取';
}

module.exports = { scene, label };
