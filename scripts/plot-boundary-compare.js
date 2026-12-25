#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const importer = require('../miniprogram/subpackages/plot/lib/plot-import');
const geodesic = require('../miniprogram/subpackages/plot/lib/plot-geodesic');

const { Geodesic } = createRequire(path.join(__dirname, '../miniprogram/package.json'))('geographiclib-geodesic');
const WGS84 = Geodesic.WGS84;
const EARTH_RADIUS = 6371008.8;

function parse(filename) {
  const result = importer.parse(fs.readFileSync(filename, 'utf8'));
  if (result.error) throw new Error('invalid_reference_or_candidate:' + result.error);
  return result.vertices;
}

function sample(vertices, stepM = 1) {
  const points = [];
  for (let index = 0; index < vertices.length; index++) {
    const first = vertices[index], second = vertices[(index + 1) % vertices.length];
    const line = WGS84.Inverse(first[1], first[0], second[1], second[0]);
    const parts = Math.max(1, Math.ceil(line.s12 / stepM));
    for (let part = 0; part < parts; part++) {
      const point = WGS84.Direct(first[1], first[0], line.azi1, line.s12 * part / parts);
      points.push([point.lon2, point.lat2]);
    }
  }
  return points;
}

function projected(point, origin) {
  // shortcut: field-scale tangent projection; upgrade to exact geodesic cross-track for multi-kilometre parcels.
  return [(point[0] - origin[0]) * Math.PI / 180 * Math.cos(origin[1] * Math.PI / 180) * EARTH_RADIUS,
    (point[1] - origin[1]) * Math.PI / 180 * EARTH_RADIUS];
}

function pointSegment(point, first, second, origin) {
  const p = projected(point, origin), a = projected(first, origin), b = projected(second, origin);
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const ratio = dx || dy ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy))) : 0;
  return Math.hypot(p[0] - a[0] - ratio * dx, p[1] - a[1] - ratio * dy);
}

function deviations(source, target, origin) {
  return sample(source).map(point => {
    let minimum = Infinity;
    for (let index = 0; index < target.length; index++) {
      minimum = Math.min(minimum, pointSegment(point, target[index], target[(index + 1) % target.length], origin));
    }
    return minimum;
  });
}

function percentile(sorted, ratio) {
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * ratio) - 1)];
}

function compare(reference, candidate, options = {}) {
  const expected = geodesic.measureWgs84(reference), actual = geodesic.measureWgs84(candidate);
  if (expected.error || actual.error) throw new Error('invalid_reference_or_candidate');
  const origin = reference[0];
  const distances = deviations(reference, candidate, origin).concat(deviations(candidate, reference, origin)).sort((a, b) => a - b);
  const absolute = Math.abs(actual.areaM2 - expected.areaM2);
  const p95 = percentile(distances, 0.95);
  return {
    areaM2: { reference: expected.areaM2, candidate: actual.areaM2, absolute, relativePct: absolute / expected.areaM2 * 100 },
    boundaryM: { p50: percentile(distances, 0.5), p95, max: distances.at(-1) },
    samples: distances.length,
    algorithm: 'wgs84-local-tangent-v1',
    p95LimitM: options.p95LimitM === undefined ? 0.5 : options.p95LimitM,
    passed: p95 <= (options.p95LimitM === undefined ? 0.5 : options.p95LimitM)
  };
}

if (require.main === module) {
  try {
    if (process.argv.length !== 4) throw new Error('usage: node scripts/plot-boundary-compare.js reference.geojson candidate.geojson');
    const result = compare(parse(path.resolve(process.argv[2])), parse(path.resolve(process.argv[3])));
    console.log(JSON.stringify(result, null, 2));
    if (!result.passed) process.exitCode = 1;
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}

module.exports = { compare, sample, pointSegment };
