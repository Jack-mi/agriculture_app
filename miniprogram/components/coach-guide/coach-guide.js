Component({
  properties: {
    model: { type: Object, value: {} }
  },
  methods: {
    noop() {},
    next() { this.triggerEvent('next'); },
    skip() { this.triggerEvent('skip'); }
  }
});
