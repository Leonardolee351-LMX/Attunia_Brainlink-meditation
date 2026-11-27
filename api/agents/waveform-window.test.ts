import { describe, expect, it } from "vitest";
import { summarizeWindow, uniqueWindowSamples } from "./waveform-window";
import type { EegWindowInput, EegWindowSample } from "@contracts/agents";

function sample(t: number, focus: number, calm: number, arousal: number, signal = 0): EegWindowSample {
  return { t, focus, calm, arousal, attention: focus, meditation: calm, signal };
}

describe("uniqueWindowSamples", () => {
  it("去掉轮询造成的完全重复点", () => {
    const samples = [
      sample(0, 40, 50, 60),
      sample(0, 40, 50, 60),
      sample(1000, 50, 50, 60),
    ];
    expect(uniqueWindowSamples(samples)).toHaveLength(2);
  });
});

describe("summarizeWindow", () => {
  it("未配对或空窗不能自信判定", () => {
    const empty = summarizeWindow({ source: "unpaired", durationMs: 0, samples: [] });
    expect(empty.confident).toBe(false);
    expect(empty.notable.join("")).toMatch(/未配对/);
  });

  it("根据近窗变化判定专注上升、平静下降", () => {
    const samples = [
      sample(0, 30, 70, 40),
      sample(1000, 40, 62, 48),
      sample(2000, 52, 54, 55),
      sample(3000, 60, 46, 62),
    ];
    const s = summarizeWindow({ source: "live", durationMs: 3000, modality: "eeg", samples });
    expect(s.trend.focus).toBe("rising");
    expect(s.trend.calm).toBe("falling");
    expect(s.confident).toBe(true);
    expect(s.means.focus).toBeGreaterThan(40);
  });

  it("整段差信号时不自信判定", () => {
    const samples = [
      sample(0, 80, 20, 90, 200),
      sample(1000, 82, 18, 92, 200),
      sample(2000, 84, 16, 94, 200),
    ];
    const s = summarizeWindow({ source: "live", durationMs: 3000, modality: "eeg", samples });
    expect(s.signalQuality).toBe("poor");
    expect(s.confident).toBe(false);
  });

  it("皮电窗口不能当成脑电自信判定", () => {
    const samples = [sample(0, 50, 40, 70, 0), sample(1000, 50, 42, 68, 0), sample(2000, 50, 44, 66, 0)];
    const s = summarizeWindow({ source: "live", durationMs: 2500, modality: "gsr", samples });
    expect(s.confident).toBe(false);
    expect(s.notable.join("")).toMatch(/皮电/);
  });
});

// keep a typed unused binding so refactors stay honest
const _shape: EegWindowInput = { source: "demo", durationMs: 0, samples: [] };
void _shape;
