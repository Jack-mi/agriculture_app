const { NmeaParser } = require('./rtk-nmea.js');

const NUS_SERVICE = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
const NUS_NOTIFY = '6e400003-b5a3-f393-e0a9-e50e24dcca9e';

function decode(buffer) {
  const bytes = new Uint8Array(buffer);
  let text = '';
  for (const byte of bytes) text += String.fromCharCode(byte);
  return text;
}

class BleRtkConnection {
  constructor(options) {
    this.deviceId = options.deviceId;
    this.serviceId = (options.serviceId || NUS_SERVICE).toUpperCase();
    this.characteristicId = (options.characteristicId || NUS_NOTIFY).toUpperCase();
    this.onPoint = options.onPoint;
    this.onError = options.onError;
    this.parser = new NmeaParser();
    this.active = false;
    this.valueListener = event => {
      if (!this.active || event.deviceId !== this.deviceId) return;
      const packets = this.parser.push(decode(event.value));
      if (!packets.length) return;
      const sample = this.parser.sample(Date.now());
      if (sample) this.onPoint(sample);
    };
    this.connectionListener = event => {
      if (event.deviceId === this.deviceId && !event.connected && this.active) this.stop();
    };
  }

  call(name, options = {}) {
    return new Promise((resolve, reject) => {
      if (typeof wx[name] !== 'function') return reject(new Error('unsupported'));
      wx[name]({ ...options, success: resolve, fail: reject });
    });
  }

  async start() {
    if (this.active) return;
    await this.call('openBluetoothAdapter');
    try {
      await this.call('createBLEConnection', { deviceId: this.deviceId, timeout: 10000 });
      const services = await this.call('getBLEDeviceServices', { deviceId: this.deviceId });
      if (!services.services.some(item => item.uuid.toUpperCase() === this.serviceId)) throw new Error('service_not_found');
      const characteristics = await this.call('getBLEDeviceCharacteristics', { deviceId: this.deviceId, serviceId: this.serviceId });
      if (!characteristics.characteristics.some(item => item.uuid.toUpperCase() === this.characteristicId && item.properties.notify)) throw new Error('characteristic_not_found');
      this.active = true;
      wx.onBLECharacteristicValueChange(this.valueListener);
      if (wx.onBLEConnectionStateChange) wx.onBLEConnectionStateChange(this.connectionListener);
      await this.call('notifyBLECharacteristicValueChange', { deviceId: this.deviceId, serviceId: this.serviceId, characteristicId: this.characteristicId, state: true });
    } catch (error) {
      await this.stop();
      if (this.onError) this.onError(error);
      throw error;
    }
  }

  async stop() {
    const wasActive = this.active;
    this.active = false;
    if (wx.offBLECharacteristicValueChange) wx.offBLECharacteristicValueChange(this.valueListener);
    if (wx.offBLEConnectionStateChange) wx.offBLEConnectionStateChange(this.connectionListener);
    if (!wasActive) return;
    await this.call('notifyBLECharacteristicValueChange', { deviceId: this.deviceId, serviceId: this.serviceId, characteristicId: this.characteristicId, state: false }).catch(() => {});
    await this.call('closeBLEConnection', { deviceId: this.deviceId }).catch(() => {});
    await this.call('closeBluetoothAdapter').catch(() => {});
  }
}

module.exports = { BleRtkConnection, decode };
