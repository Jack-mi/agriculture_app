const test = require('node:test');
const assert = require('node:assert/strict');
const LM = require('../utils/lunar');

const GOLDEN = [
  ['1950-01-01', { dayText: '十三', monthText: '冬月', gz: '己丑年', hou: '冬至 三候', term: '', curName: '冬至', next: { name: '小寒', days: 5 } }],
  ['1950-02-17', { dayText: '初一', monthText: '正月', gz: '庚寅年', hou: '立春 三候', term: '', curName: '立春', next: { name: '雨水', days: 2 } }],
  ['1955-04-22', { dayText: '初一', monthText: '闰三月', gz: '乙未年', hou: '谷雨 初候', term: '', curName: '谷雨', next: { name: '立夏', days: 14 } }],
  ['1970-01-01', { dayText: '廿四', monthText: '冬月', gz: '己酉年', hou: '冬至 三候', term: '', curName: '冬至', next: { name: '小寒', days: 5 } }],
  ['1984-11-23', { dayText: '初一', monthText: '闰十月', gz: '甲子年', hou: '小雪 初候', term: '', curName: '小雪', next: { name: '大雪', days: 14 } }],
  ['2000-02-29', { dayText: '廿五', monthText: '正月', gz: '庚辰年', hou: '雨水 三候', term: '', curName: '雨水', next: { name: '惊蛰', days: 5 } }],
  ['2020-05-23', { dayText: '初一', monthText: '闰四月', gz: '庚子年', hou: '小满 初候', term: '', curName: '小满', next: { name: '芒种', days: 13 } }],
  ['2023-03-22', { dayText: '初一', monthText: '闰二月', gz: '癸卯年', hou: '春分 初候', term: '', curName: '春分', next: { name: '清明', days: 14 } }],
  ['2023-04-20', { dayText: '初一', monthText: '三月', gz: '癸卯年', hou: '谷雨 初候', term: '谷雨', curName: '谷雨', next: { name: '立夏', days: 16 } }],
  ['2024-02-04', { dayText: '廿五', monthText: '腊月', gz: '癸卯年', hou: '立春 初候', term: '立春', curName: '立春', next: { name: '雨水', days: 15 } }],
  ['2024-02-10', { dayText: '初一', monthText: '正月', gz: '甲辰年', hou: '立春 二候', term: '', curName: '立春', next: { name: '雨水', days: 9 } }],
  ['2024-02-29', { dayText: '二十', monthText: '正月', gz: '甲辰年', hou: '雨水 三候', term: '', curName: '雨水', next: { name: '惊蛰', days: 5 } }],
  ['2025-07-25', { dayText: '初一', monthText: '闰六月', gz: '乙巳年', hou: '大暑 初候', term: '', curName: '大暑', next: { name: '立秋', days: 13 } }],
  ['2026-01-05', { dayText: '十七', monthText: '冬月', gz: '乙巳年', hou: '小寒 初候', term: '小寒', curName: '小寒', next: { name: '大寒', days: 15 } }],
  ['2026-02-04', { dayText: '十七', monthText: '腊月', gz: '乙巳年', hou: '立春 初候', term: '立春', curName: '立春', next: { name: '雨水', days: 14 } }],
  ['2026-02-17', { dayText: '初一', monthText: '正月', gz: '丙午年', hou: '立春 三候', term: '', curName: '立春', next: { name: '雨水', days: 1 } }],
  ['2026-12-22', { dayText: '十四', monthText: '冬月', gz: '丙午年', hou: '冬至 初候', term: '冬至', curName: '冬至', next: { name: '小寒', days: 14 } }],
  ['2026-12-24', { dayText: '十六', monthText: '冬月', gz: '丙午年', hou: '冬至 初候', term: '', curName: '冬至', next: { name: '小寒', days: 12 } }],
  ['2033-12-22', { dayText: '初一', monthText: '闰冬月', gz: '癸丑年', hou: '冬至 初候', term: '', curName: '冬至', next: { name: '小寒', days: 14 } }],
  ['2049-12-31', { dayText: '初七', monthText: '腊月', gz: '己巳年', hou: '冬至 三候', term: '', curName: '冬至', next: { name: '小寒', days: 5 } }],
  ['2050-12-31', { dayText: '十八', monthText: '冬月', gz: '庚午年', hou: '冬至 二候', term: '', curName: '冬至', next: { name: '小寒', days: 5 } }]
];

test('compact lunar module matches 6tail lunar-javascript on leap months, CNY, solar terms, and hou boundaries', () => {
  for (const [date, expected] of GOLDEN) {
    const actual = LM.info(date);
    assert.equal(actual.dayText, expected.dayText, date + ' dayText');
    assert.equal(actual.monthText, expected.monthText, date + ' monthText');
    assert.equal(actual.gz, expected.gz, date + ' gz');
    assert.equal(actual.hou, expected.hou, date + ' hou');
    assert.equal(actual.term, expected.term, date + ' term');
    assert.equal(actual.curName, expected.curName, date + ' curName');
    assert.deepEqual(actual.next, expected.next, date + ' next');
    assert.ok(actual.proverb.length > 0, date + ' proverb');
    assert.ok(actual.tip.length > 0, date + ' tip');
  }
});

test('compact lunar module rejects out-of-range years cleanly', () => {
  assert.throws(() => LM.info('1949-12-31'), RangeError);
  assert.throws(() => LM.info('2051-01-01'), RangeError);
});
