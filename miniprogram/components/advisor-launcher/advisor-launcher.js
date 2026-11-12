const entry = require('../../utils/advisor-entry.js');

Component({
  properties: {
    source: { type: String, value: 'index' },
    plotId: { type: String, value: '' },
    seasonId: { type: String, value: '' },
    bottom: { type: Number, value: 200 }
  },
  methods: {
    open() {
      const source = this.data.source;
      const context = { sourcePage: source };
      if (source === 'ledger') context.scopeType = 'ledger';
      if (source === 'plots') {
        let plotId = this.data.plotId, seasonId = this.data.seasonId;
        if (!plotId) {
          const growing = require('../../utils/store.js').seasons.growing();
          if (growing.length === 1) {
            plotId = growing[0].plotId;
            seasonId = growing[0].id;
          }
        }
        if (plotId) context.plotId = plotId;
        if (seasonId) context.seasonId = seasonId;
      }
      entry.open(context);
    }
  }
});
