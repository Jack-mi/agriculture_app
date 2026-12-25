const test = require('node:test');
const assert = require('node:assert/strict');
const { StrokeController } = require('../subpackages/plot/lib/plot-stroke');
const { NmeaParser, checksum } = require('../subpackages/plot/lib/rtk-nmea');
const rtk = require('../subpackages/plot/lib/plot-rtk');
const { BleRtkConnection, decode } = require('../subpackages/plot/lib/plot-rtk-ble');
const rtkFile = require('../subpackages/plot/lib/plot-rtk-file');
const geodesic = require('../subpackages/plot/lib/plot-geodesic');

const origin = [117, 34];
const point = index => [117 + index * 0.00001, 34];

function sentence(body) {
  let value = 0;
  for (const character of body) value ^= character.charCodeAt(0);
  return `$${body}*${value.toString(16).toUpperCase().padStart(2, '0')}`;
}

const gga = sentence('GNGGA,025530.00,3400.0000,N,11700.0000,E,4,18,0.7,10.0,M,0.0,M,1.0,0000');
const rmc = sentence('GNRMC,025530.00,A,3400.0000,N,11700.0000,E,0.2,10.0,011226,,,D');
const gst = sentence('GNGST,025530.00,0.1,0.1,0.1,0.0,0.1,0.1,0.12');

test('stroke state machine validates input, cancels stale recognition and returns valid candidates', async () => {
  const states = [];
  let resolveRecognition;
  const controller = new StrokeController({
    onChange: state => states.push(state.status),
    requestId: () => 'request_1', zoom: () => 18, layerType: () => 'satellite', viewportCorners: () => [origin],
    recognize: () => new Promise(resolve => { resolveRecognition = resolve; })
  });
  controller.arm();
  controller.down({ x: 0, y: 0 }, origin);
  controller.move({ x: 1, y: 1 }, point(0.5));
  controller.move({ x: 10, y: 10 }, point(1));
  await controller.up();
  assert.equal(controller.state.error, 'too_short');
  controller.down({ x: 0, y: 0 }, origin);
  for (let index = 1; index <= 6; index++) controller.move({ x: index * 10, y: 0 }, point(index));
  const pending = controller.up();
  controller.cancel();
  resolveRecognition({ vertices: [origin, point(5), [117.00005, 34.00005]] });
  await pending;
  assert.equal(controller.state.status, 'preview');
  assert.ok(states.includes('stroking'));
  assert.ok(states.includes('recognizing'));
});

test('stroke accepts a valid remote result after a sufficiently long path', async () => {
  const vertices = [origin, point(6), [117.00006, 34.00006]];
  const controller = new StrokeController({
    requestId: () => 'request_2', zoom: () => 18, layerType: () => 'satellite', viewportCorners: () => [origin],
    recognize: async request => {
      assert.equal(request.coordinateSystem, 'gcj02');
      assert.equal(request.shapePoints.length, 7);
      return { vertices, candidateId: 'candidate_1' };
    }
  });
  controller.arm();
  controller.down({ x: 0, y: 0 }, origin);
  for (let index = 1; index <= 6; index++) controller.move({ x: index * 10, y: 0 }, point(index));
  await controller.up();
  assert.equal(controller.state.status, 'result');
  assert.equal(controller.state.result.candidateId, 'candidate_1');
});

test('NMEA parser handles fragmented packets, checksums and quality fields', () => {
  const parser = new NmeaParser();
  assert.equal(checksum(gga), true);
  assert.equal(parser.push(gga.slice(0, 20)).length, 0);
  const packets = parser.push(gga.slice(20) + '\r\n' + rmc + '\n' + gst + '\n');
  assert.deepEqual(packets.map(packet => packet.type), ['GGA', 'RMC', 'GST']);
  const sample = parser.sample(1000);
  assert.equal(sample.fixQuality, 4);
  assert.equal(sample.satellites, 18);
  assert.equal(sample.differentialAge, 1);
  assert.equal(sample.accuracyM, 0.12);
  assert.equal(sample.point[0], 117);
  assert.equal(sample.point[1], 34);
  assert.equal(rtk.quality(sample), 'rtk_fixed');
  assert.equal(parser.push(gga.slice(0, -1) + '0\n')[0], undefined);
});

test('RTK summary never marks field verification from device claims alone', () => {
  const parser = new NmeaParser();
  parser.push(gga + '\n' + rmc + '\n' + gst + '\n');
  const valid = parser.sample(1000);
  const degraded = { ...valid, fixQuality: 5 };
  const result = rtk.finish([valid, valid, valid, valid, valid]);
  assert.equal(result.quality.classification, 'rtk_fixed');
  assert.equal(result.quality.fieldVerified, false);
  assert.equal(rtk.summary([valid, degraded]).classification, 'unverified');
});

test('BLE adapter parses NMEA notifications and always releases listeners', async () => {
  const previousWx = global.wx;
  const listeners = new Set();
  const calls = [];
  global.wx = {
    openBluetoothAdapter: options => options.success(),
    createBLEConnection: options => options.success(),
    getBLEDeviceServices: options => options.success({ services: [{ uuid: '6E400001-B5A3-F393-E0A9-E50E24DCCA9E' }] }),
    getBLEDeviceCharacteristics: options => options.success({ characteristics: [{ uuid: '6E400003-B5A3-F393-E0A9-E50E24DCCA9E', properties: { notify: true } }] }),
    notifyBLECharacteristicValueChange: options => { calls.push(options.state); options.success(); },
    closeBLEConnection: options => options.success(), closeBluetoothAdapter: options => options.success(),
    onBLECharacteristicValueChange: listener => listeners.add(listener), offBLECharacteristicValueChange: listener => listeners.delete(listener),
    onBLEConnectionStateChange() {}, offBLEConnectionStateChange() {}
  };
  try {
    const samples = [];
    const connection = new BleRtkConnection({ deviceId: 'device', onPoint: sample => samples.push(sample) });
    await connection.start();
    const bytes = new TextEncoder().encode(gga + '\n' + rmc + '\n' + gst + '\n');
    assert.equal(decode(bytes.buffer).includes('GNGGA'), true);
    listeners.forEach(listener => listener({ deviceId: 'device', value: bytes.buffer }));
    assert.equal(samples[0].fixQuality, 4);
    listeners.forEach(listener => listener({ deviceId: 'device', value: bytes.buffer }));
    assert.equal(samples.length, 1, 'same NMEA epoch must not be counted twice');
    const next = value => sentence(value.slice(1, value.indexOf('*')).replaceAll('025530.00', '025531.00'));
    for (const chunk of [next(gga) + '\n', next(rmc) + '\n', next(gst) + '\n', next(gst) + '\n']) {
      const nextBytes = new TextEncoder().encode(chunk);
      listeners.forEach(listener => listener({ deviceId: 'device', value: nextBytes.buffer }));
    }
    assert.equal(samples.length, 3, 'a new epoch emits one quality upgrade, not repeated fixed points');
    assert.equal(samples[1].accuracyM, null);
    assert.equal(samples[2].accuracyM, 0.12);
    await connection.stop();
    assert.equal(listeners.size, 0);
    assert.deepEqual(calls, [true, false]);
  } finally { if (previousWx === undefined) delete global.wx; else global.wx = previousWx; }
});

test('RTK file requires aligned per-point quality and produces a verified-geometry candidate only', () => {
  const parser = new NmeaParser();
  parser.push(gga + '\n' + rmc + '\n' + gst + '\n');
  const sample = parser.sample(1000);
  const coordinates = [[117, 34], [117.001, 34], [117.001, 34.001], [117, 34.001], [117, 34]];
  const feature = { type: 'Feature', properties: { samples: coordinates.map(() => sample) }, geometry: { type: 'LineString', coordinates } };
  const result = rtkFile.read(JSON.stringify(feature));
  assert.equal(result.source, 'rtk_file');
  assert.equal(result.quality.classification, 'rtk_fixed');
  assert.equal(result.quality.fieldVerified, false);
  assert.equal(result.vertices.length, 4);
  assert.equal(rtkFile.read(JSON.stringify({ ...feature, properties: {} })).error, 'quality');
  assert.equal(rtkFile.read(JSON.stringify({ type: 'LineString', coordinates: [] })).error, 'vertices');
});

test('RTK WGS84 geometry uses ellipsoid and matches the cloud implementation', () => {
  const vertices = [[117, 34], [117.001, 34], [117.001, 34.001], [117, 34.001]];
  const result = geodesic.measureWgs84(vertices);
  assert.equal(result.algorithmVersion, 'wgs84-geodesic-v1');
  assert.ok(Math.abs(result.areaM2 - 10247.4817) < 0.001);
  assert.ok(Math.abs(result.perimeterM - 406.6133) < 0.001);
  assert.equal(result.areaM2, require('../../cloudfunctions/userRecords/plot-geodesic').measureWgs84(vertices).areaM2);
});
