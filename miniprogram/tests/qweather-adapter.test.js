const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const qweather = require('../../cloudfunctions/weatherForecast/qweather');

test('the forecast and the scheduled job ship byte-identical QWeather adapters', () => {
  const source = fs.readFileSync(path.join(__dirname, '../../cloudfunctions/weatherForecast/qweather.js'), 'utf8');
  assert.equal(fs.readFileSync(path.join(__dirname, '../../cloudfunctions/weatherDaily/qweather.js'), 'utf8'), source);
});

test('maps a QWeather day onto the field contract the app already uses', () => {
  const day = {
    forecastStartTime: '2026-11-29T00:00+08:00',
    temperatureAvg: { value: 3.03 }, temperatureMax: { value: 9.54 }, temperatureMin: { value: -0.59 },
    daytime: { condition: { code: '305' }, wind: { speed: { value: 1.03 } }, precipitation: { amount: { value: 5.5 }, probability: 0.64 } },
    nighttime: { condition: { code: '100' }, wind: { speed: { value: 4.2 } }, precipitation: { amount: { value: 2.5 }, probability: 0.2 } }
  };
  assert.deepEqual(qweather.mapDay(day), {
    date: '2026-11-29', t: 3, tmax: 9.5, tmin: -0.6, p: 8, wind: 4.2, weatherCode: 61, precipProbabilityPct: 64
  });
});

test('derives Beijing natural dates from UTC and offset timestamps', () => {
  assert.equal(qweather.beijingDate('2026-11-28T16:00Z'), '2026-11-29');
  assert.equal(qweather.beijingDate('2026-11-29T00:00+08:00'), '2026-11-29');
  assert.equal(qweather.beijingDate('2026-11-29T00:00'), '2026-11-29');
  assert.equal(qweather.beijingDate(''), '');
});

test('maps hourly and current values into the units the client renders', () => {
  const hour = {
    forecastTime: '2026-11-29T16:00+08:00', temperature: { value: 9.54 }, humidity: 0.27,
    wind: { direction: { degree: 223 }, speed: { value: 1.45 } },
    precipitation: { probability: 0, amount: { value: 0 } }, condition: { code: '100' }
  };
  assert.deepEqual(qweather.mapHour(hour), {
    time: '2026-11-29T16:00+08:00', temperatureC: 9.5, humidityPct: 27, windKmh: 5.2,
    windDirectionDeg: 223, precipProbabilityPct: 0, precipMm: 0, weatherCode: 0
  });
  const current = {
    validTime: '2026-11-29T15:15+08:00', temperature: { value: 7.85 }, feelsLike: { value: 4.59 },
    wind: { speed: { value: 2.36 } }, condition: { code: '100' }
  };
  assert.deepEqual(qweather.mapCurrent(current), {
    time: '2026-11-29T15:15+08:00', temperatureC: 7.9, apparentTemperatureC: 4.6,
    weatherCode: 0, isDay: true, windKmh: 8.5
  });
  assert.equal(qweather.mapCurrent(Object.assign({}, current, { validTime: '2026-11-29T03:00+08:00' })).isDay, false);
});
