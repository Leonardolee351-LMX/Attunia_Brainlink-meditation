/**
 * 首页开屏 / 对话前采集约 3 秒直播脑电窗口。
 * 未配对不假装采到了真机数据；演示源会明确标成 demo。
 */
import type { EegWindowInput, EegWindowSample } from "@contracts/agents";
import {
  getLiveRaw,
  getLiveSnapshot,
  getRecentLive,
  isLiveHardware,
  subscribeLive,
  type LiveBio,
} from "./live-device";

export const HOME_CAPTURE_MS = 3000;

function toSample(bio: LiveBio, t0: number): EegWindowSample {
  return {
    t: bio.at - t0,
    arousal: bio.arousal,
    focus: bio.focus,
    calm: bio.calm,
    attention: bio.attention,
    meditation: bio.meditation,
    signal: bio.signal,
  };
}

function rawHint(): EegWindowInput["rawHint"] {
  const raw = getLiveRaw();
  if (!raw || raw.length < 8) return undefined;
  let min = raw[0]!;
  let max = raw[0]!;
  let sum = 0;
  let sum2 = 0;
  for (const v of raw) {
    if (v < min) min = v;
    if (v > max) max = v;
    sum += v;
    sum2 += v * v;
  }
  const n = raw.length;
  const mean = sum / n;
  const std = Math.sqrt(Math.max(0, sum2 / n - mean * mean));
  return { n, range: max - min, std: Math.round(std * 10) / 10 };
}

function modalityOf(bio: LiveBio | null): EegWindowInput["modality"] {
  if (!bio?.modality || bio.modality === "demo") return undefined;
  return bio.modality;
}

/**
 * 采集约 durationMs 的直播样本。
 * - 真机：订阅总线等满窗口再返回，source=live
 * - 仅演示：立即返回当前点（如有），source=demo，不把演示当成直播
 * - 未配对：立即返回空窗，source=unpaired
 */
export function captureLiveWindow(durationMs = HOME_CAPTURE_MS): Promise<EegWindowInput> {
  const snap = getLiveSnapshot();
  if (!isLiveHardware()) {
    if (snap.source === "demo" && snap.last) {
      return Promise.resolve({
        source: "demo",
        durationMs: 0,
        modality: undefined,
        samples: [toSample({ ...snap.last, at: Date.now() }, Date.now())],
      });
    }
    return Promise.resolve({ source: "unpaired", durationMs: 0, samples: [] });
  }

  const startedAt = Date.now();
  const t0 = snap.last?.at ?? startedAt;
  const samples: EegWindowSample[] = [];
  const seen = new Set<string>();
  const push = (bio: LiveBio) => {
    const key = `${bio.at}|${Math.round(bio.focus)}|${Math.round(bio.calm)}|${Math.round(bio.arousal)}|${bio.signal ?? ""}`;
    if (seen.has(key)) return;
    seen.add(key);
    samples.push(toSample(bio, t0));
  };
  if (snap.last) push(snap.last);

  return new Promise((resolve) => {
    const off = subscribeLive((bio) => {
      if (!isLiveHardware()) return;
      push(bio);
    });
    const timer = window.setTimeout(() => {
      off();
      const last = getLiveSnapshot().last;
      resolve({
        source: isLiveHardware() ? "live" : "unpaired",
        durationMs: Date.now() - startedAt,
        modality: modalityOf(last),
        samples,
        rawHint: rawHint(),
      });
    }, durationMs);
    void timer;
  });
}

export function meansFromWindow(
  window: EegWindowInput,
): { arousal: number; focus: number; calm: number } | null {
  if (!window.samples.length) return null;
  const n = window.samples.length;
  const sum = window.samples.reduce(
    (acc, s) => {
      acc.arousal += s.arousal;
      acc.focus += s.focus;
      acc.calm += s.calm;
      return acc;
    },
    { arousal: 0, focus: 0, calm: 0 },
  );
  return {
    arousal: Math.round(sum.arousal / n),
    focus: Math.round(sum.focus / n),
    calm: Math.round(sum.calm / n),
  };
}

/** 取已经缓冲的近 3 秒样本，不再额外等待。未配对则返回空窗。 */
export function snapshotRecentWindow(ms = HOME_CAPTURE_MS): EegWindowInput {
  const snap = getLiveSnapshot();
  if (!isLiveHardware()) {
    if (snap.source === "demo" && snap.last) {
      const now = Date.now();
      return {
        source: "demo",
        durationMs: 0,
        samples: [toSample({ ...snap.last, at: now }, now)],
      };
    }
    return { source: "unpaired", durationMs: 0, samples: [] };
  }
  const recent = getRecentLive(ms);
  const list = recent.length ? recent : snap.last ? [snap.last] : [];
  if (!list.length) return { source: "live", durationMs: 0, modality: modalityOf(snap.last), samples: [] };
  const t0 = list[0]!.at;
  return {
    source: "live",
    durationMs: Math.max(0, (list[list.length - 1]!.at - t0) || 0),
    modality: modalityOf(list[list.length - 1]!),
    samples: list.map((b) => toSample(b, t0)),
    rawHint: rawHint(),
  };
}
