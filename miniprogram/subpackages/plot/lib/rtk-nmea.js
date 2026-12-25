function checksum(line) {
  const match = /^\$([^*]+)\*([0-9A-Fa-f]{2})$/.exec(line);
  if (!match) return null;
  let value = 0;
  for (const character of match[1]) value ^= character.charCodeAt(0);
  return value === parseInt(match[2], 16);
}

function coordinate(value, direction, longitude) {
  const degreeDigits = longitude ? 3 : 2;
  if (!value || !direction || value.length <= degreeDigits) return null;
  const degrees = Number(value.slice(0, degreeDigits));
  const minutes = Number(value.slice(degreeDigits));
  if (!Number.isFinite(degrees) || !Number.isFinite(minutes) || minutes >= 60) return null;
  const result = degrees + minutes / 60;
  return ['S', 'W'].includes(direction) ? -result : result;
}

function number(value) {
  if (value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

class NmeaParser {
  constructor() {
    this.buffer = '';
    this.gga = null;
    this.rmc = null;
    this.gst = null;
    this.lastSampleSignature = '';
  }

  push(chunk) {
    if (typeof chunk !== 'string') return [];
    this.buffer += chunk;
    if (this.buffer.length > 65536) this.buffer = this.buffer.slice(-32768);
    const lines = this.buffer.split(/\r?\n/);
    this.buffer = lines.pop();
    return lines.map(line => this.line(line.trim())).filter(Boolean);
  }

  line(line) {
    if (!checksum(line)) return null;
    const fields = line.slice(1, line.indexOf('*')).split(',');
    const type = fields[0].slice(-3);
    if (type === 'GGA') {
      if (fields.length < 15) return null;
      const point = [coordinate(fields[4], fields[5], true), coordinate(fields[2], fields[3], false)];
      this.gga = { point, deviceTime: fields[1], fixQuality: number(fields[6]), satellites: number(fields[7]), hdop: number(fields[8]), differentialAge: number(fields[13]) };
    } else if (type === 'RMC') {
      if (fields.length < 10) return null;
      this.rmc = { valid: fields[2] === 'A', deviceDate: fields[9], deviceTime: fields[1] };
    } else if (type === 'GST') {
      if (fields.length < 9) return null;
      this.gst = { deviceTime: fields[1], accuracyM: number(fields[8]) };
    } else return null;
    return { type, data: this[type.toLowerCase()] };
  }

  sample(receivedAt) {
    if (!this.gga || !this.rmc) return null;
    const deviceTime = this.gga.deviceTime;
    if (!deviceTime || this.rmc.deviceTime !== deviceTime) return null;
    const [longitude, latitude] = this.gga.point;
    if (!Number.isFinite(longitude) || !Number.isFinite(latitude) || Math.abs(longitude) > 180 || Math.abs(latitude) > 90) return null;
    const gst = this.gst && this.gst.deviceTime === deviceTime ? this.gst : null;
    const signature = this.rmc.deviceDate + ':' + deviceTime + ':' + (gst ? gst.accuracyM : '');
    if (signature === this.lastSampleSignature) return null;
    this.lastSampleSignature = signature;
    return {
      point: [longitude, latitude],
      receivedAt,
      deviceTime,
      deviceDate: this.rmc.deviceDate,
      fixQuality: this.gga.fixQuality,
      satellites: this.gga.satellites,
      hdop: this.gga.hdop,
      differentialAge: this.gga.differentialAge,
      accuracyM: gst && gst.accuracyM,
      rmcValid: this.rmc.valid
    };
  }
}

module.exports = { NmeaParser, checksum };
