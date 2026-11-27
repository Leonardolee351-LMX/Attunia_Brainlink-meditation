import { describe, expect, it } from "vitest";
import {
  GSR_ADC_POLE,
  GsrAsciiParser,
  arousalFromGsrConductance,
  buildGsrSample,
  formatConductance,
  formatResistance,
  gsrConductanceSiemens,
  gsrResistanceOhm,
  parseGsrLine,
} from "./gsr";

describe("parseGsrLine", () => {
  it("parses a bare integer from AnalogReadSerial", () => {
    expect(parseGsrLine("400")).toEqual({ kind: "value", value: 400, raw: "400" });
    expect(parseGsrLine("  256\r")).toEqual({ kind: "value", value: 256, raw: "256" });
  });

  it("parses sensorValue lines from the demo sketch", () => {
    expect(parseGsrLine("sensorValue=456")).toEqual({
      kind: "value",
      value: 456,
      raw: "sensorValue=456",
    });
    expect(parseGsrLine("sensorValue = 200")).toMatchObject({ kind: "value", value: 200 });
    expect(parseGsrLine("sensor_value=180")).toMatchObject({ kind: "value", value: 180 });
  });

  it("treats threshold lines as calibration, not a skin sample", () => {
    expect(parseGsrLine("threshold =123")).toEqual({
      kind: "threshold",
      value: 123,
      raw: "threshold =123",
    });
  });

  it("ignores emotion-event lines and empty text", () => {
    expect(parseGsrLine("Emotion Changes Detected!")).toMatchObject({ kind: "event" });
    expect(parseGsrLine("")).toMatchObject({ kind: "ignored" });
    expect(parseGsrLine("hello")).toMatchObject({ kind: "ignored" });
  });

  it("marks out-of-range or non-integer ADC values as invalid", () => {
    expect(parseGsrLine("-1")).toMatchObject({ kind: "invalid", value: -1 });
    expect(parseGsrLine("1024")).toMatchObject({ kind: "invalid", value: 1024 });
    expect(parseGsrLine("12.5")).toMatchObject({ kind: "ignored" });
  });
});

describe("Grove GSR resistance and conductance", () => {
  it("matches the completed Grove formula at known points", () => {
    expect(gsrResistanceOhm(0)).toBe(20_000);
    expect(gsrResistanceOhm(256)).toBe(60_000);
    expect(gsrResistanceOhm(400)).toBeCloseTo(18_240_000 / 112, 6);
    expect(gsrResistanceOhm(511)).toBe(20_460_000);
  });

  it("returns null at the pole and for out-of-range values", () => {
    expect(gsrResistanceOhm(GSR_ADC_POLE)).toBeNull();
    expect(gsrResistanceOhm(513)).toBeNull();
    expect(gsrResistanceOhm(-1)).toBeNull();
    expect(gsrResistanceOhm(1024)).toBeNull();
    expect(gsrConductanceSiemens(512)).toBeNull();
  });

  it("computes conductance as 1/R in siemens", () => {
    expect(gsrConductanceSiemens(0)).toBeCloseTo(1 / 20_000, 12);
    expect(gsrConductanceSiemens(256)).toBeCloseTo(1 / 60_000, 12);
  });
});

describe("GsrAsciiParser", () => {
  it("emits samples for integer lines and prefixed sensorValue lines", () => {
    const parser = new GsrAsciiParser();
    const samples = parser.push("400\nsensorValue=256\n");
    expect(samples).toHaveLength(2);
    expect(samples[0].value).toBe(400);
    expect(samples[0].resistanceOhm).toBeCloseTo(18_240_000 / 112, 6);
    expect(samples[1].value).toBe(256);
    expect(samples[1].resistanceOhm).toBe(60_000);
  });

  it("reassembles a line split across chunks", () => {
    const parser = new GsrAsciiParser();
    expect(parser.push("12")).toEqual([]);
    const rest = parser.push("3\n");
    expect(rest).toHaveLength(1);
    expect(rest[0].value).toBe(123);
  });

  it("skips threshold, event, invalid and out-of-range lines in a mixed stream", () => {
    const parser = new GsrAsciiParser();
    const samples = parser.push(
      "threshold =123\nEmotion Changes Detected!\n-8\n1024\nabc\nsensorValue=400\n",
    );
    expect(samples).toHaveLength(1);
    expect(samples[0].value).toBe(400);
  });

  it("keeps raw ADC at the pole but leaves resistance and conductance null", () => {
    const parser = new GsrAsciiParser();
    const samples = parser.push("512\n");
    expect(samples).toHaveLength(1);
    expect(samples[0].value).toBe(512);
    expect(samples[0].resistanceOhm).toBeNull();
    expect(samples[0].conductanceSiemens).toBeNull();
  });

  it("accepts CRLF from Serial.println on Windows", () => {
    const parser = new GsrAsciiParser();
    const samples = parser.push("200\r\n300\r\n");
    expect(samples.map((s) => s.value)).toEqual([200, 300]);
  });
});

describe("GSR-derived calm/arousal labeling helpers", () => {
  it("maps higher conductance to higher arousal, not EEG attention", () => {
    const wet = buildGsrSample(0);
    const dry = buildGsrSample(500);
    expect(wet.conductanceSiemens! > dry.conductanceSiemens!).toBe(true);
    expect(wet.arousalFromGsr).toBeGreaterThan(dry.arousalFromGsr);
    expect(wet.calmFromGsr).toBeLessThan(dry.calmFromGsr);
    expect(arousalFromGsrConductance(null)).toBe(50);
  });

  it("formats resistance and conductance for the device page", () => {
    expect(formatResistance(20_000)).toBe("20.0 kΩ");
    expect(formatConductance(1 / 20_000)).toMatch(/µS/);
    expect(formatResistance(null)).toBe("—");
    expect(formatConductance(null)).toBe("—");
  });
});
