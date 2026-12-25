const geometry = require('./plot-geometry.js');

const MIN_SCREEN_PX = 3;
const MIN_GEO_METERS = 0.8;
const MAX_POINTS = 1200;
const MIN_PATH_METERS = 5;

function initial() {
  return { status: 'preview', points: [], lengthM: 0, result: null, error: '' };
}

function screenDistance(first, second) {
  return Math.hypot(first.x - second.x, first.y - second.y);
}

class StrokeController {
  constructor(options) {
    this.options = options;
    this.state = initial();
    this.generation = 0;
    this.screen = null;
  }

  emit() {
    if (this.options.onChange) this.options.onChange({ ...this.state, points: this.state.points.slice() });
  }

  arm() {
    if (!['preview', 'result'].includes(this.state.status)) return;
    this.state = { ...initial(), status: 'armed' };
    this.emit();
  }

  down(screen, point) {
    if (!['armed', 'result'].includes(this.state.status) || !geometry.validPoint(point)) return;
    this.state = { ...initial(), status: 'stroking', points: [point] };
    this.screen = screen;
    this.emit();
  }

  move(screen, point) {
    if (this.state.status !== 'stroking' || !geometry.validPoint(point) || this.state.points.length >= MAX_POINTS) return;
    const previous = this.state.points[this.state.points.length - 1];
    if (screenDistance(this.screen, screen) < MIN_SCREEN_PX || geometry.distance(previous, point) < MIN_GEO_METERS) return;
    this.state.points = this.state.points.concat([point]);
    this.state.lengthM += geometry.distance(previous, point);
    this.screen = screen;
    this.emit();
  }

  cancel() {
    this.generation++;
    this.state = initial();
    this.screen = null;
    this.emit();
  }

  reset() {
    this.cancel();
    this.arm();
  }

  async up() {
    if (this.state.status !== 'stroking') return;
    if (this.state.points.length < 2 || this.state.lengthM < MIN_PATH_METERS) {
      this.state = { ...this.state, status: 'armed', error: 'too_short' };
      this.emit();
      return;
    }
    const points = this.state.points.slice();
    const request = {
      requestId: this.options.requestId(),
      zoom: this.options.zoom(),
      layerType: this.options.layerType(),
      coordinateSystem: 'gcj02',
      viewportCorners: this.options.viewportCorners(),
      shapePoints: points
    };
    const generation = ++this.generation;
    this.state = { ...this.state, status: 'recognizing', error: '' };
    this.emit();
    try {
      const result = await this.options.recognize(request);
      if (generation !== this.generation) return;
      if (!result || geometry.measure(result.vertices).error) throw new Error('invalid_result');
      this.state = { ...this.state, status: 'result', result, error: '' };
    } catch (error) {
      if (generation !== this.generation) return;
      this.state = { ...initial(), error: error.code || error.message || 'recognition_failed' };
    }
    this.emit();
  }
}

module.exports = { StrokeController, MIN_PATH_METERS, MAX_POINTS };
