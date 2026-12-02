let pending = null;

function available() {
  return ['startLocationUpdate', 'stopLocationUpdate', 'onLocationChange', 'offLocationChange'].every(name => typeof wx[name] === 'function');
}

function start(onPoint, onError) {
  if (!available() || pending) return null;
  const request = { closed: false };
  pending = request;
  const listener = value => { if (request.started && !request.closed) onPoint(value); };
  wx.onLocationChange(listener);
  function stop() {
    if (request.closed) return;
    request.closed = true;
    wx.offLocationChange(listener);
    if (request.started) {
      wx.stopLocationUpdate({ complete: () => { if (pending === request) pending = null; } });
    }
  }
  wx.startLocationUpdate({
    type: 'gcj02',
    success: () => {
      request.started = true;
      if (request.closed) wx.stopLocationUpdate({ complete: () => { if (pending === request) pending = null; } });
    },
    fail: error => {
      const notify = !request.closed;
      stop();
      if (pending === request) pending = null;
      if (notify) onError(error);
    }
  });
  return stop;
}

module.exports = { available, start };
