import { useEffect, useRef } from "react";
import { sceneBgmSrc } from "@/lib/scene-audio";
import { subscribeGuidanceDuck } from "@/lib/tts";
import type { WorkSceneId } from "@/lib/scenes";

const BASE_VOL = 0.34;
const DUCK_VOL = 0.14;
const FADE_MS = 900;

function smoothstep(t: number) {
  const x = Math.min(1, Math.max(0, t));
  return x * x * (3 - 2 * x);
}

type Prestarted = { sceneId: WorkSceneId; el: HTMLAudioElement };
let prestarted: Prestarted | null = null;

/**
 * 在点击/触摸的同一拍调用，让浏览器允许播放背景音。
 * 校准页一进页就自动开始，没有二次点击，所以要从「下一步：状态校准」先解锁并起播第一段。
 */
export function unlockSceneBgm(sceneId: WorkSceneId = "post-meet") {
  if (prestarted?.sceneId === sceneId && !prestarted.el.paused) return;
  if (prestarted && prestarted.sceneId !== sceneId) {
    prestarted.el.pause();
    prestarted.el.removeAttribute("src");
    prestarted.el.load();
    prestarted = null;
  }
  const el = prestarted?.el ?? new Audio();
  el.loop = true;
  el.preload = "auto";
  if (prestarted?.sceneId !== sceneId) el.src = sceneBgmSrc(sceneId);
  el.volume = BASE_VOL;
  void el.play().catch(() => {});
  prestarted = { sceneId, el };
}

/** 场景声景：循环、场景切换交叉淡入淡出、可随引导语闪避。被自动播放策略拦住时，会等下一次点击再起播。 */
export function useSceneBgm(sceneId: WorkSceneId, playing: boolean) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const duckRef = useRef(false);
  const playingRef = useRef(playing);
  /** 递增后，所有进行中的 fade 停止 */
  const epochRef = useRef(0);
  /** 每个 audio 各自的 raf，支持交叉淡入淡出并行 */
  const rafByEl = useRef(new WeakMap<HTMLAudioElement, number>());
  const gestureOffRef = useRef<(() => void) | null>(null);

  playingRef.current = playing;

  const settleVol = () => (duckRef.current ? DUCK_VOL : BASE_VOL);

  const cancelElFade = (el: HTMLAudioElement) => {
    const id = rafByEl.current.get(el);
    if (id) {
      cancelAnimationFrame(id);
      rafByEl.current.delete(el);
    }
  };

  const bumpEpoch = () => {
    epochRef.current += 1;
  };

  const clearGesture = () => {
    gestureOffRef.current?.();
    gestureOffRef.current = null;
  };

  const fadeTo = (
    el: HTMLAudioElement,
    to: number,
    ms: number,
    onDone?: () => void,
  ) => {
    cancelElFade(el);
    const epoch = epochRef.current;
    const from = el.volume;
    const t0 = performance.now();
    const step = (now: number) => {
      if (epoch !== epochRef.current) {
        rafByEl.current.delete(el);
        return;
      }
      const p = smoothstep((now - t0) / ms);
      try {
        el.volume = from + (to - from) * p;
      } catch {
        rafByEl.current.delete(el);
        return;
      }
      if (p < 1) {
        rafByEl.current.set(el, requestAnimationFrame(step));
      } else {
        rafByEl.current.delete(el);
        try {
          el.volume = to;
        } catch {
          /* disposed */
        }
        onDone?.();
      }
    };
    rafByEl.current.set(el, requestAnimationFrame(step));
  };

  const dispose = (el: HTMLAudioElement | null) => {
    if (!el) return;
    cancelElFade(el);
    el.pause();
    el.removeAttribute("src");
    el.load();
  };

  const playWhenAllowed = (el: HTMLAudioElement) => {
    clearGesture();
    const attempt = () => {
      if (!playingRef.current || audioRef.current !== el) return;
      void el
        .play()
        .then(() => {
          clearGesture();
          fadeTo(el, settleVol(), FADE_MS);
        })
        .catch(() => {
          if (gestureOffRef.current) return;
          const evts = ["pointerdown", "keydown", "touchstart"] as const;
          const onGesture = () => attempt();
          evts.forEach((e) => window.addEventListener(e, onGesture, { capture: true }));
          gestureOffRef.current = () => {
            evts.forEach((e) => window.removeEventListener(e, onGesture, true));
          };
        });
    };
    attempt();
  };

  // 场景切换：优先接管已在点击里起播的轨；否则旧轨淡出 + 新轨淡入
  useEffect(() => {
    const prev = audioRef.current;
    let el: HTMLAudioElement;
    if (prestarted && prestarted.sceneId === sceneId) {
      el = prestarted.el;
      prestarted = null;
    } else {
      el = new Audio(sceneBgmSrc(sceneId));
      el.loop = true;
      el.preload = "auto";
      el.volume = 0;
    }
    audioRef.current = el;

    if (prev && prev !== el) {
      fadeTo(prev, 0, FADE_MS, () => dispose(prev));
    }

    if (playingRef.current) {
      if (el.paused) playWhenAllowed(el);
      else fadeTo(el, settleVol(), FADE_MS);
    }

    return () => {
      clearGesture();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sceneId]);

  // 播放 / 暂停带淡入淡出
  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    if (playing) {
      if (el.paused) playWhenAllowed(el);
      else fadeTo(el, settleVol(), FADE_MS);
    } else {
      clearGesture();
      fadeTo(el, 0, FADE_MS * 0.75, () => {
        el.pause();
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing]);

  useEffect(() => {
    const unduck = subscribeGuidanceDuck((on) => {
      duckRef.current = on;
      const el = audioRef.current;
      if (!el || !playingRef.current) return;
      if (rafByEl.current.has(el)) return;
      el.volume = on ? DUCK_VOL : BASE_VOL;
    });
    return () => {
      unduck();
      clearGesture();
      bumpEpoch();
      dispose(audioRef.current);
      audioRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const seek = (deltaSec: number) => {
    const el = audioRef.current;
    if (!el || !Number.isFinite(el.duration)) return;
    el.currentTime = Math.max(0, Math.min(el.duration - 0.2, el.currentTime + deltaSec));
  };

  return { seek };
}
