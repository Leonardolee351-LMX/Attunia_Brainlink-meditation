import { describe, expect, it } from "vitest";
import { evalRubricText, loadEvalBundle, nearestEvalExemplars } from "./eval-context";
import { summarizeWindow } from "./waveform-window";

describe("eval-context", () => {
  it("能读到当前评测集并给出标签体系", () => {
    const bundle = loadEvalBundle();
    expect(bundle.pointer.id).toMatch(/eval_No\./);
    expect(bundle.exemplars.length).toBeGreaterThanOrEqual(240);
    expect(evalRubricText()).toContain("wired");
    expect(evalRubricText()).toContain("0x04");
  });

  it("高唤醒低平静的近窗样例应靠近 wired / calm", () => {
    const summary = summarizeWindow({
      source: "live",
      durationMs: 3000,
      modality: "eeg",
      samples: [
        { t: 0, arousal: 88, focus: 42, calm: 28, attention: 42, meditation: 28, signal: 0 },
        { t: 1000, arousal: 86, focus: 40, calm: 26, attention: 40, meditation: 26, signal: 0 },
        { t: 2000, arousal: 90, focus: 38, calm: 24, attention: 38, meditation: 24, signal: 0 },
        { t: 3000, arousal: 87, focus: 41, calm: 25, attention: 41, meditation: 25, signal: 0 },
      ],
    });
    const near = nearestEvalExemplars("wired", summary, 3);
    expect(near.length).toBeGreaterThan(0);
    expect(near.every((e) => e.label === "wired")).toBe(true);
    expect(near[0]?.dominantGoal).toBe("calm");
  });
});
