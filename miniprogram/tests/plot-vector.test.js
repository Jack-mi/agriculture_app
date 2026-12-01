const test = require('node:test');
const assert = require('node:assert/strict');
const vector = require('../subpackages/plot/plot-vector');

const field = [[117, 34], [117.001, 34], [117.001, 34.001], [117, 34.001], [117, 34]];
const other = [[118, 35], [118.001, 35], [118.001, 35.001], [118, 35.001], [118, 35]];
const feature = (id, coordinates, name) => ({ type: 'Feature', id, properties: { name }, geometry: { type: 'Polygon', coordinates: [coordinates] } });

test('vector parcel files accept owned WGS84 features without inventing data', () => {
  const result = vector.parse(JSON.stringify({ type: 'FeatureCollection', features: [feature('a', field, '东地'), feature('b', other, '西地')] }));
  assert.equal(result.features.length, 2);
  assert.equal(result.features[0].name, '东地');
  assert.equal(result.features[0].vertices.length, 4);
  assert.equal(vector.select(result.features, [117.0005, 34.0005]).feature.id, 'a');
  assert.equal(vector.select(result.features, [117.01, 34.01]).error, 'not_found');
  assert.equal(vector.select(result.features, [117.0005, 34.0005]).feature.name, '东地');
});

test('overlapping parcels are ambiguous instead of silently choosing one', () => {
  const result = vector.parse(JSON.stringify({ type: 'FeatureCollection', features: [feature('a', field), feature('b', field)] }));
  assert.equal(vector.select(result.features, [117.0005, 34.0005]).error, 'overlap');
  assert.equal(vector.select(result.features, [NaN, 34]).error, 'point');
});

test('vector parcel parser rejects malformed geometry, CRS overrides and empty collections', () => {
  assert.equal(vector.parse('{').error, 'format');
  assert.equal(vector.parse(JSON.stringify({ type: 'FeatureCollection', features: [] })).error, 'shape');
  assert.equal(vector.parse(JSON.stringify({ type: 'FeatureCollection', crs: {}, features: [feature('a', field)] })).error, 'crs');
  assert.equal(vector.parse(JSON.stringify({ type: 'FeatureCollection', features: [feature('a', field.slice(0, -1))] })).error, 'feature');
});
