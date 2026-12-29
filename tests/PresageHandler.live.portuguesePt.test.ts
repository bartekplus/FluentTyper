import { createLiveConfig, createLiveHandler, runPrediction } from "./support/presageLive";

describe("PresageHandler live European Portuguese (pt_PT)", () => {
  test("pt_PT engine creates and returns European Portuguese predictions", async () => {
    const handler = await createLiveHandler();
    handler.setConfig({ ...createLiveConfig([]) });

    const bus = await runPrediction(handler, "autocar", "", "pt_PT");
    expect(bus.predictions.map((p) => p.trim())).toContain("autocarro");

    const phone = await runPrediction(handler, "telemóv", "", "pt_PT");
    expect(phone.predictions.map((p) => p.trim())).toContain("telemóvel");

    const econ = await runPrediction(handler, "económ", "", "pt_PT");
    expect(econ.predictions.map((p) => p.trim())).toContain("económico");
  });

  test("pt_PT spelling predictor corrects typos to European Portuguese forms", async () => {
    const handler = await createLiveHandler();
    handler.setConfig({ ...createLiveConfig([]), insertSpaceAfterAutocomplete: false });

    const econ = await runPrediction(handler, "econômico", "", "pt_PT");
    expect(econ.predictions.map((p) => p.trim())).toContain("económico");

    const busTypo = await runPrediction(handler, "autocaroo", "", "pt_PT");
    expect(busTypo.predictions.map((p) => p.trim())).toContain("autocarro");
  });

  test("pt_BR and other engines still initialize alongside pt_PT", async () => {
    const handler = await createLiveHandler();
    handler.setConfig({ ...createLiveConfig([]) });

    const br = await runPrediction(handler, "caipir", "", "pt_BR");
    expect(br.predictions.map((p) => p.trim())).toContain("caipira");

    const english = await runPrediction(handler, "th", "", "en_US");
    expect(english.predictions.map((p) => p.trim())).toContain("the");
  });
});
