const track = require('./plot-track.js');

function quality(sample) {
  const fixed = sample && sample.fixQuality === 4 && sample.rmcValid === true &&
    Number.isFinite(sample.differentialAge) && sample.differentialAge <= 5 &&
    Number.isFinite(sample.satellites) && sample.satellites >= 12 &&
    Number.isFinite(sample.accuracyM) && sample.accuracyM > 0;
  return fixed ? 'rtk_fixed' : 'unverified';
}

function summary(samples) {
  const accuracies = samples.map(sample => sample.accuracyM).filter(Number.isFinite).sort((first, second) => first - second);
  const percentile = ratio => accuracies.length ? accuracies[Math.min(accuracies.length - 1, Math.ceil(accuracies.length * ratio) - 1)] : null;
  return {
    classification: samples.length && samples.every(sample => quality(sample) === 'rtk_fixed') ? 'rtk_fixed' : 'unverified',
    fieldVerified: false,
    sampleCount: samples.length,
    rejectedCount: 0,
    accuracyP50: percentile(0.5),
    accuracyP95: percentile(0.95)
  };
}

function finish(samples) {
  const accepted = samples.filter(sample => quality(sample) === 'rtk_fixed');
  const result = track.finish(accepted);
  return { ...result, quality: { ...summary(samples), rejectedCount: samples.length - accepted.length } };
}

module.exports = { quality, summary, finish };
