/**
 * 读取当前评测集（eval/CURRENT.json → eval_No.2），给 Home 判定提供标签体系与相近样例。
 * 不把评测目录打进 API 打包路径依赖 import.meta.url，改为从仓库根目录读盘。
 */
import fs from "node:fs";
import path from "node:path";
import type { EegWindowInput, GoalId } from "@contracts/agents";
import type { WindowSummary } from "./waveform-window";

export interface EvalPointer {
  id: string;
  dir: string;
  note?: string;
}

export interface EvalExemplar {
  id: string;
  label: string;
  scenario: string;
  userUtterance: string;
  dominantGoal: GoalId;
  waveformProfile?: string;
  stats: {
    arousalMean: number;
    focusMean: number;
    calmMean: number;
    arousalTrend: number;
    focusTrend: number;
    calmTrend: number;
    focusStd: number;
    calmStd: number;
  };
}

export const LABEL_DEFAULT_GOAL: Record<string, GoalId> = {
  depleted: "sleep",
  wired: "calm",
  revved: "focus",
  foggy: "focus",
  scattered: "focus",
  dimming: "calm",
  still: "calm",
  neutral: "calm",
};

const LABEL_ZH: Record<string, string> = {
  depleted: "透支的电池",
  wired: "绷紧的弦",
  revved: "空转的引擎",
  foggy: "起雾的玻璃",
  scattered: "撒落的珠子",
  dimming: "将熄的灯",
  still: "平静的水面",
  neutral: "平常的天气",
};

let cached: { pointer: EvalPointer; exemplars: EvalExemplar[] } | null = null;

export function findRepoRoot(): string {
  const seeds = [process.cwd(), path.resolve(process.cwd(), "..")];
  for (const seed of seeds) {
    let dir = seed;
    for (let i = 0; i < 8; i++) {
      if (fs.existsSync(path.join(dir, "eval", "CURRENT.json"))) return dir;
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return process.cwd();
}

function loadJSONL<T>(filepath: string): T[] {
  if (!fs.existsSync(filepath)) return [];
  const text = fs.readFileSync(filepath, "utf8").trim();
  if (!text) return [];
  return text.split("\n").map((line) => JSON.parse(line) as T);
}

export function loadEvalBundle(): { pointer: EvalPointer; exemplars: EvalExemplar[] } {
  if (cached) return cached;
  const root = findRepoRoot();
  const pointer = JSON.parse(
    fs.readFileSync(path.join(root, "eval", "CURRENT.json"), "utf8"),
  ) as EvalPointer;
  const statesPath = path.join(root, "eval", pointer.dir, "states.jsonl");
  const rows = loadJSONL<{
    id: string;
    label: string;
    scenario?: string;
    userUtterance?: string;
    expect?: { dominantGoal?: GoalId };
    meta?: { waveformProfile?: string };
    waveformStats?: Record<string, number>;
  }>(statesPath);
  const exemplars: EvalExemplar[] = rows.map((r) => ({
    id: r.id,
    label: r.label,
    scenario: r.scenario ?? "",
    userUtterance: r.userUtterance ?? "",
    dominantGoal: r.expect?.dominantGoal ?? LABEL_DEFAULT_GOAL[r.label] ?? "calm",
    waveformProfile: r.meta?.waveformProfile,
    stats: {
      arousalMean: r.waveformStats?.arousalMean ?? 0,
      focusMean: r.waveformStats?.focusMean ?? 0,
      calmMean: r.waveformStats?.calmMean ?? 0,
      arousalTrend: r.waveformStats?.arousalTrend ?? 0,
      focusTrend: r.waveformStats?.focusTrend ?? 0,
      calmTrend: r.waveformStats?.calmTrend ?? 0,
      focusStd: r.waveformStats?.focusStd ?? 0,
      calmStd: r.waveformStats?.calmStd ?? 0,
    },
  }));
  cached = { pointer, exemplars };
  return cached;
}

export function defaultGoalForLabel(label: string): GoalId {
  return LABEL_DEFAULT_GOAL[label] ?? "calm";
}

function trendSign(dir: WindowSummary["trend"]["focus"]): number {
  if (dir === "rising") return 1;
  if (dir === "falling") return -1;
  return 0;
}

function distance(ex: EvalExemplar, summary: WindowSummary): number {
  const s = ex.stats;
  const meanErr =
    Math.abs(s.arousalMean - summary.means.arousal) +
    Math.abs(s.focusMean - summary.means.focus) +
    Math.abs(s.calmMean - summary.means.calm);
  const trendErr =
    Math.abs(Math.sign(s.focusTrend) - trendSign(summary.trend.focus)) * 8 +
    Math.abs(Math.sign(s.calmTrend) - trendSign(summary.trend.calm)) * 6 +
    Math.abs(Math.sign(s.arousalTrend) - trendSign(summary.trend.arousal)) * 6;
  const volErr =
    Math.abs(s.focusStd - summary.std.focus) + Math.abs(s.calmStd - summary.std.calm);
  return meanErr + trendErr + volErr;
}

export function nearestEvalExemplars(label: string, summary: WindowSummary, n = 3): EvalExemplar[] {
  const { exemplars } = loadEvalBundle();
  const pool = exemplars.filter((e) => e.label === label);
  const src = pool.length ? pool : exemplars;
  return [...src].sort((a, b) => distance(a, summary) - distance(b, summary)).slice(0, n);
}

export function evalRubricText(): string {
  const { pointer, exemplars } = loadEvalBundle();
  const lines = [
    `当前评测集 ${pointer.id}（${exemplars.length} 条状态样本）。标签与默认改进目标：`,
    ...Object.entries(LABEL_DEFAULT_GOAL).map(
      ([key, goal]) => `- ${key}「${LABEL_ZH[key] ?? key}」→ ${goal}`,
    ),
    "字段约定：专注=attention/ThinkGear 0x04，平静=meditation/0x05，不可对调。",
  ];
  return lines.join("\n");
}

export function exemplarsToText(items: EvalExemplar[]): string {
  if (!items.length) return "（没有相近评测样例）";
  return items
    .map(
      (e) =>
        `- ${e.id} 标签 ${e.label} / 情景「${e.scenario}」/ 波形 ${e.waveformProfile ?? "?"} / 目标 ${e.dominantGoal}` +
        (e.userUtterance ? ` / 用户可能说「${e.userUtterance}」` : ""),
    )
    .join("\n");
}

/** 给测试或调试用：从窗口均值构造一个便于对照的摘要键 */
export function windowAsEvalInput(_window: EegWindowInput, summary: WindowSummary) {
  return summary.means;
}
