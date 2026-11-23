Component({
  properties: {
    model: { type: Object, value: {} }
  },
  methods: {
    noop() {},
    measure(callback) { this.createSelectorQuery().select('.coach-popover').boundingClientRect(callback).exec(); },
    next() { this.triggerEvent('next'); },
    skip() { this.triggerEvent('skip'); }
  }
});
