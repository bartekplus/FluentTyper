class PresageCallback {
  constructor() {
    this.predictions = [];
  }

  getPredictions() {
    return this.predictions;
  }

  implement(callback) {
    const getPredictions = this.getPredictions.bind(this);
    getPredictions.callback = callback;
    return getPredictions;
  }
}

class NativePredictions {
  constructor(predictions) {
    this.predictions = predictions;
  }

  size() {
    return this.predictions.length;
  }
  get(idx) {
    const entry = this.predictions[idx];
    if (entry && typeof entry === "object") {
      return {
        prediction: entry.prediction,
        probability: typeof entry.probability === "number" ? entry.probability : 1.0 / (idx + 1),
      };
    }
    return { prediction: entry, probability: 1.0 / (idx + 1) };
  }
}

class FakeLibPresage {
  constructor(getPredictions, xmlPath) {
    this.xmlPath = xmlPath;
    this.getPredictions = getPredictions;
  }
  predictWithProbability() {
    mod.lastPastStream = this.getPredictions.callback?.get_past_stream() ?? "";
    return new NativePredictions(this.getPredictions());
  }
  config() {
    return "";
  }
}

class Module {
  constructor() {
    this.Presage = FakeLibPresage;
    this.PresageCallback = new PresageCallback();
    this.FS = {
      writeFile: () => {},
      readFile: () => {
        throw new Error("ENOENT");
      },
      stat: () => ({ size: 0 }),
    };
  }
}
const mod = new Module();
export { mod };
