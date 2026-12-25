#!/usr/bin/env node
'use strict';
// 跨端 / 跨云函数共享模块字节一致性守卫（只读，不自动拷贝）。
// 任何一组共享副本出现单边修改、缺失或内容漂移时直接失败退出。
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

const SHARED_GROUPS = [
  {
    name: 'cloud auth.js',
    files: [
      'cloudfunctions/accountCleanup/auth.js',
      'cloudfunctions/advisorAgent/auth.js',
      'cloudfunctions/advisorChat/auth.js',
      'cloudfunctions/feedback/auth.js',
      'cloudfunctions/login/auth.js',
      'cloudfunctions/plotRecognition/auth.js',
      'cloudfunctions/userRecords/auth.js',
      'cloudfunctions/weatherBackfill/auth.js',
      'cloudfunctions/weatherDaily/auth.js',
      'cloudfunctions/weatherForecast/auth.js'
    ]
  },
  {
    name: 'business-defaults.js',
    files: [
      'miniprogram/utils/business-defaults.js',
      'cloudfunctions/advisorAgent/business-defaults.js',
      'cloudfunctions/userRecords/business-defaults.js'
    ]
  },
  {
    name: 'business-domain.js',
    files: [
      'miniprogram/utils/business-domain.js',
      'cloudfunctions/advisorAgent/business-domain.js',
      'cloudfunctions/userRecords/business-domain.js'
    ]
  },
  {
    name: 'error-info.js',
    files: [
      'miniprogram/utils/error-info.js',
      'cloudfunctions/advisorAgent/error-info.js',
      'cloudfunctions/advisorChat/error-info.js',
      'cloudfunctions/userRecords/error-info.js'
    ]
  },
  {
    name: 'weather-position.js',
    files: [
      'miniprogram/utils/weather-position.js',
      'cloudfunctions/advisorAgent/weather-position.js',
      'cloudfunctions/weatherBackfill/weather-position.js',
      'cloudfunctions/weatherDaily/weather-position.js',
      'cloudfunctions/weatherForecast/weather-position.js'
    ]
  },
  {
    name: 'qweather.js',
    files: [
      'cloudfunctions/advisorAgent/qweather.js',
      'cloudfunctions/weatherBackfill/qweather.js',
      'cloudfunctions/weatherDaily/qweather.js',
      'cloudfunctions/weatherForecast/qweather.js'
    ]
  },
  {
    name: 'plot-geodesic.js',
    files: [
      'miniprogram/subpackages/plot/lib/plot-geodesic.js',
      'cloudfunctions/userRecords/plot-geodesic.js'
    ]
  },
  {
    name: 'plot-geometry.js',
    files: [
      'miniprogram/subpackages/plot/lib/plot-geometry.js',
      'cloudfunctions/userRecords/plot-geometry.js'
    ]
  },
  {
    name: 'weather-alerts.js',
    files: [
      'miniprogram/utils/weather-alerts.js',
      'cloudfunctions/weatherDaily/weather-alerts.js'
    ]
  }
];

function compareShared(root = ROOT, groups = SHARED_GROUPS) {
  const problems = [];
  for (const group of groups) {
    const existing = [];
    for (const rel of group.files) {
      const full = path.join(root, rel);
      if (!fs.existsSync(full)) {
        problems.push(`[${group.name}] 缺少文件：${rel}`);
      } else {
        existing.push({ rel, buf: fs.readFileSync(full) });
      }
    }
    if (existing.length < 2) continue;
    const base = existing[0];
    for (let i = 1; i < existing.length; i++) {
      if (!base.buf.equals(existing[i].buf)) {
        problems.push(`[${group.name}] 内容漂移：${existing[i].rel} ≠ ${base.rel}`);
      }
    }
  }
  return { groupCount: groups.length, fileCount: groups.reduce((n, g) => n + g.files.length, 0), problems };
}

function checkCloudConfigs(root = ROOT) {
  const timeoutsPath = path.join(root, 'docs/cloud/timeouts.json');
  const timeouts = JSON.parse(fs.readFileSync(timeoutsPath, 'utf8')).functions || {};
  const cfRoot = path.join(root, 'cloudfunctions');
  const problems = [];
  for (const [fn, spec] of Object.entries(timeouts)) {
    const cfgPath = path.join(cfRoot, fn, 'config.json');
    if (!fs.existsSync(cfgPath)) {
      problems.push(`[cloud config] 缺少 cloudfunctions/${fn}/config.json`);
      continue;
    }
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    if (cfg.timeout !== undefined && cfg.timeout !== spec.timeoutSeconds) {
      problems.push(`[cloud config] cloudfunctions/${fn}/config.json timeout=${cfg.timeout} ≠ timeouts.json (${spec.timeoutSeconds})`);
    } else if (cfg.timeout === undefined) {
      problems.push(`[cloud config] cloudfunctions/${fn}/config.json 未显式声明 timeout（应为 ${spec.timeoutSeconds}）`);
    }
  }
  return problems;
}

if (require.main === module) {
  const shared = compareShared();
  const cfgProblems = checkCloudConfigs();
  const allProblems = shared.problems.concat(cfgProblems);
  if (allProblems.length) {
    console.error('✖ 共享模块或云函数配置不一致：\n  ' + allProblems.join('\n  '));
    process.exit(1);
  }
  console.log(`✔ 共享模块一致（${shared.groupCount} 组 / ${shared.fileCount} 个文件），云函数 config.json 与 timeouts.json 一致`);
}

module.exports = { SHARED_GROUPS, compareShared, checkCloudConfigs };
