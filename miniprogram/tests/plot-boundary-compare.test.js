const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createRequire } = require('node:module');
const { compare } = require('../../scripts/plot-boundary-compare');

const { Geodesic } = createRequire(path.join(__dirname, '../package.json'))('geographiclib-geodesic');
const field = [[117, 34], [117.001, 34], [117.001, 34.001], [117, 34.001]];

test('identical WGS84 reference and candidate boundaries have sub-millimetre numerical residue only', () => {
  const result = compare(field, field);
  assert.ok(result.boundaryM.p95 < 0.001);
  assert.equal(result.areaM2.absolute, 0);
  assert.equal(result.passed, true);
  assert.ok(result.samples > 400, 'long edges are sampled instead of checking corners only');
});

test('a two metre whole-field shift fails P95 even though its area is unchanged', () => {
  const shifted = field.map(([longitude, latitude]) => {
    const point = Geodesic.WGS84.Direct(latitude, longitude, 90, 2);
    return [point.lon2, point.lat2];
  });
  const result = compare(field, shifted);
  assert.ok(result.areaM2.absolute < 0.001);
  assert.ok(Math.abs(result.boundaryM.p95 - 2) < 0.01, JSON.stringify(result));
  assert.equal(result.passed, false);
});

test('comparison CLI emits JSON and uses P95 as its exit gate', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'plot-boundary-compare-'));
  const script = path.join(__dirname, '../../scripts/plot-boundary-compare.js');
  const write = (name, vertices) => {
    const filename = path.join(directory, name);
    fs.writeFileSync(filename, JSON.stringify({ type: 'Polygon', coordinates: [[...vertices, vertices[0]]] }));
    return filename;
  };
  try {
    const reference = write('reference.geojson', field);
    const same = write('same.geojson', field);
    const success = spawnSync(process.execPath, [script, reference, same], { encoding: 'utf8' });
    assert.equal(success.status, 0, success.stderr);
    assert.equal(JSON.parse(success.stdout).passed, true);
    const shifted = write('shifted.geojson', field.map(([longitude, latitude]) => {
      const point = Geodesic.WGS84.Direct(latitude, longitude, 90, 2);
      return [point.lon2, point.lat2];
    }));
    const rejected = spawnSync(process.execPath, [script, reference, shifted], { encoding: 'utf8' });
    assert.equal(rejected.status, 1, rejected.stderr);
    assert.equal(JSON.parse(rejected.stdout).passed, false);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});
