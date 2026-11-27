/**
 * 把约 3 秒脑电窗口压成可给评测集 / MiniMax 使用的变化摘要。
 * 判定依据是窗口内的趋势、波动和信号质量，而不是单点快照。
 *
 * ThinkGear 信号：0 为接触良好，200 为脱落；>=150 视为接触差。
 * focus = attention (0x04)，calm = meditation (0x05)，不可对调。
 */
import type { EegWindowInput, EegWindowSample } from "@contracts/agents";

export type TrendDir = "rising" | "falling" | "stable";
export type SignalQuality = "good" | "fair" | "poor" | "unknown";

export interface ChannelStats {
  mean: number;
  std: number;
  start: number;
  end: number;
  delta: number;
  slope: number;
  trend: TrendDir;
}

export interface WindowSummary {
  sampleCount: number;
  uniqueCount: number;
  durationMs: number;
  source: EegWindowInput["source"];
  modality: "eeg" | "gsr" | "unknown";
  means: { arousal: number; focus: number; calm: number };
  start: { arousal: number; focus: number; calm: number };
  end: { arousal: number; focus: number; calm: number };
  deltas: { arousal: number; focus: number; calm: number };
  std: { arousal: number; focus: number; calm: number };
  trend: { arousal: TrendDir; focus: TrendDir; calm: TrendDir };
  slopes: { arousal: number; focus: number; calm: number };
  signalQuality: SignalQuality;
  poorRatio: number;
  confident: boolean;
  notable: string[];
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function mean(xs: number[]): number {
  if (!xs.length) return 0;
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

function std(xs: number[]): number {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  const v = mean(xs.map((x) => (x - m) ** 2));
  return Math.sqrt(v);
}

/** 对时间（秒）做简单线性回归，返回每秒斜率 */
function slopePerSec(timesMs: number[], values: number[]): number {
  if (values.length < 2) return 0;
  const t0 = timesMs[0]!;
  const ts = timesMs.map((t) => (t - t0) / 1000);
  const tBar = mean(ts);
  const vBar = mean(values);
  let num = 0;
  let den = 0;
  for (let i = 0; i < ts.length; i++) {
    const dt = ts[i]! - tBar;
    num += dt * (values[i]! - vBar);
    den += dt * dt;
  }
  if (den < 1e-6) return 0;
  return num / den;
}

function trendOf(slope: number, delta: number, sigma: number): TrendDir {
  const meaningful = Math.max(4, sigma * 0.9);
  if (Math.abs(delta) < meaningful && Math.abs(slope) < 1.2) return "stable";
  if (slope > 0.35 || delta > meaningful) return "rising";
  if (slope < -0.35 || delta < -meaningful) return "falling";
  return "stable";
}

const TREND_ZH: Record<TrendDir, string> = {
  rising: "上升",
  falling: "下降",
  stable: "平稳",
};

/** 同一设备时间戳或三通道完全重复的点只保留一条，避免 120ms 轮询把 1Hz eSense 放大成假平稳。 */
export function uniqueWindowSamples(samples: EegWindowSample[]): EegWindowSample[] {
  const out: EegWindowSample[] = [];
  let lastKey = "";
  for (const s of samples) {
    const key = `${Math.round(s.t)}|${Math.round(s.arousal)}|${Math.round(s.focus)}|${Math.round(s.calm)}|${s.signal ?? ""}`;
    if (key === lastKey) continue;
    lastKey = key;
    out.push(s);
  }
  return out;
}

function channel(samples: EegWindowSample[], key: "arousal" | "focus" | "calm"): ChannelStats {
  const values = samples.map((s) => s[key]);
  const times = samples.map((s) => s.t);
  const start = values[0] ?? 0;
  const end = values[values.length - 1] ?? start;
  const delta = end - start;
  const sigma = std(values);
  const slope = slopePerSec(times, values);
  return {
    mean: round1(mean(values)),
    std: round1(sigma),
    start: round1(start),
    end: round1(end),
    delta: round1(delta),
    slope: round1(slope),
    trend: trendOf(slope, delta, sigma),
  };
}

function signalQualityOf(samples: EegWindowSample[]): { quality: SignalQuality; poorRatio: number } {
  const scored = samples.filter((s) => s.signal != null && Number.isFinite(s.signal));
  if (!scored.length) return { quality: "unknown", poorRatio: 0 };
  const poor = scored.filter((s) => (s.signal ?? 0) >= 150).length;
  const fair = scored.filter((s) => {
    const v = s.signal ?? 0;
    return v >= 50 && v < 150;
  }).length;
  const poorRatio = poor / scored.length;
  if (poorRatio >= 0.7) return { quality: "poor", poorRatio };
  if (poorRatio >= 0.3 || fair / scored.length >= 0.5) return { quality: "fair", poorRatio };
  return { quality: "good", poorRatio };
}

export function summarizeWindow(input: EegWindowInput): WindowSummary {
  const unique = uniqueWindowSamples(input.samples ?? []);
  const modality = input.modality ?? "unknown";
  const empty: WindowSummary = {
    sampleCount: input.samples?.length ?? 0,
    uniqueCount: unique.length,
    durationMs: input.durationMs,
    source: input.source,
    modality,
    means: { arousal: 0, focus: 0, calm: 0 },
    start: { arousal: 0, focus: 0, calm: 0 },
    end: { arousal: 0, focus: 0, calm: 0 },
    deltas: { arousal: 0, focus: 0, calm: 0 },
    std: { arousal: 0, focus: 0, calm: 0 },
    trend: { arousal: "stable", focus: "stable", calm: "stable" },
    slopes: { arousal: 0, focus: 0, calm: 0 },
    signalQuality: "unknown",
    poorRatio: 0,
    confident: false,
    notable: ["窗口内没有可用脑电样本"],
  };
  if (input.source === "unpaired" || unique.length === 0) {
    return {
      ...empty,
      notable: input.source === "unpaired" ? ["设备未配对，没有采集到直播脑电"] : empty.notable,
    };
  }

  const a = channel(unique, "arousal");
  const f = channel(unique, "focus");
  const c = channel(unique, "calm");
  const { quality, poorRatio } = signalQualityOf(unique);
  const durationOk = input.durationMs >= 1500 || unique.length >= 3;
  const confident =
    input.source === "live" &&
    modality !== "gsr" &&
    quality !== "poor" &&
    unique.length >= 2 &&
    durationOk;

  const notable: string[] = [];
  if (input.source === "demo") notable.push("这是演示信号，不是直播脑电");
  if (modality === "gsr") notable.push("当前是皮电通道，不能当作脑电专注/平静来判定");
  if (quality === "poor") notable.push("整段窗口接触质量差，不能自信判定状态");
  else if (quality === "fair") notable.push("接触一般，判定需留有余地");
  if (f.trend !== "stable") notable.push(`专注（attention / 0x04）近窗${TREND_ZH[f.trend]}`);
  if (c.trend !== "stable") notable.push(`平静（meditation / 0x05）近窗${TREND_ZH[c.trend]}`);
  if (a.trend !== "stable") notable.push(`唤醒近窗${TREND_ZH[a.trend]}`);
  if (f.std >= 8) notable.push("专注波动较大");
  if (c.std >= 8) notable.push("平静波动较大");
  if (input.rawHint && input.rawHint.n >= 16 && input.rawHint.range > 400) {
    notable.push("原始波形振幅偏大");
  }
  if (!notable.length) notable.push("近 3 秒三通道变化不大，状态相对平稳");

  return {
    sampleCount: input.samples.length,
    uniqueCount: unique.length,
    durationMs: input.durationMs,
    source: input.source,
    modality,
    means: { arousal: a.mean, focus: f.mean, calm: c.mean },
    start: { arousal: a.start, focus: f.start, calm: c.start },
    end: { arousal: a.end, focus: f.end, calm: c.end },
    deltas: { arousal: a.delta, focus: f.delta, calm: c.delta },
    std: { arousal: a.std, focus: f.std, calm: c.std },
    trend: { arousal: a.trend, focus: f.trend, calm: c.trend },
    slopes: { arousal: a.slope, focus: f.slope, calm: c.slope },
    signalQuality: quality,
    poorRatio: round1(poorRatio),
    confident,
    notable,
  };
}

export function summaryToText(s: WindowSummary): string {
  const trend = (k: "arousal" | "focus" | "calm", label: string) =>
    `${label}均 ${s.means[k]}（${s.start[k]}→${s.end[k]}，${TREND_ZH[s.trend[k]]}，波动 ${s.std[k]}）`;
  return [
    `来源 ${s.source}${s.modality && s.modality !== "unknown" ? ` / ${s.modality}` : ""}，窗 ${s.durationMs}ms，有效点 ${s.uniqueCount}/${s.sampleCount}`,
    trend("focus", "专注"),
    trend("calm", "平静"),
    trend("arousal", "唤醒"),
    `信号 ${s.signalQuality}（差信号占比 ${Math.round(s.poorRatio * 100)}%），${s.confident ? "可判定" : "不宜自信判定"}`,
    s.notable.join("；"),
  ].join("。");
}
