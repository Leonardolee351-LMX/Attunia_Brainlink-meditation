/**
 * 跨页面的真机数据总线。
 * 连接页挂上串口/BLE 后，校准页继续读同一路样本，而不是再走模拟曲线。
 * BrainLink / ThinkGear 与 Grove GSR（CH340、9600 ASCII）共用这条总线，用 modality 区分，避免把皮电标成脑电。
 */

import {
  GSR_BAUD,
  GSR_NO_DATA_HINT,
  buildGsrSample,
  isGsrHardwareHint,
  type GsrSample,
} from "./gsr";

export type DeviceFamily = "brainlink" | "neurosky" | "muse" | "neurosity" | "emotiv" | "openbci" | "gsr" | "unknown";

export interface ScannedDevice {
  port: string;
  description: string;
  hwid: string;
  mac: string;
  bluetoothName: string;
  family: DeviceFamily | string;
  role: string;
  preferredLite: boolean;
  eegLikely: boolean;
  score: number;
}

export type BioModality = "eeg" | "gsr" | "demo";

export interface GsrLive {
  value: number;
  resistanceOhm: number | null;
  conductanceSiemens: number | null;
  conductanceMicrosiemens: number | null;
}

export interface LiveBio {
  arousal: number;
  focus: number;
  calm: number;
  attention: number | null;
  meditation: number | null;
  signal: number | null;
  at: number;
  /** eeg = BrainLink attention/meditation；gsr = 皮电派生，不得标成脑电。 */
  modality?: BioModality;
  gsr?: GsrLive;
}

export type LiveSource = "serial" | "ble" | "webserial" | "demo";

type Listener = (bio: LiveBio) => void;

const KEY = "nf-live-device";

let bleHold: { disconnect: () => void } | null = null;
let source: LiveSource | null = null;
let deviceName = "";
let last: LiveBio | null = null;
let lastRaw: number[] = [];
const RING_MS = 8000;
const ring: LiveBio[] = [];
let serialTimer: number | null = null;
const listeners = new Set<Listener>();
const rawListeners = new Set<(raw: number[]) => void>();
const statusListeners = new Set<() => void>();

export function serialBridgeBase(): string {
  return "/serial-bridge";
}

export function getLiveSnapshot(): {
  source: LiveSource | null;
  deviceName: string;
  last: LiveBio | null;
} {
  return { source, deviceName, last };
}

export function isLiveHardware(): boolean {
  return source === "serial" || source === "ble" || source === "webserial";
}

export function subscribeLive(cb: Listener): () => void {
  listeners.add(cb);
  if (last) cb(last);
  return () => listeners.delete(cb);
}

export function subscribeRaw(cb: (raw: number[]) => void): () => void {
  rawListeners.add(cb);
  if (lastRaw.length) cb(lastRaw);
  return () => rawListeners.delete(cb);
}

/** 连接源变化（配对 / 断开）时通知，不依赖下一次脑电样本。 */
export function subscribeLiveStatus(cb: () => void): () => void {
  statusListeners.add(cb);
  cb();
  return () => statusListeners.delete(cb);
}

export function getLiveRaw(): number[] {
  return lastRaw;
}

/** 校准页挂载时把 session 里的真机连接拉回来，并继续轮询串口桥。 */
export function resumeLiveSession(): LiveSource | null {
  // 同一页内的路由跳转：内存里的连接保持。整页刷新后内存为空，不恢复真机配对。
  if (source === "serial" || source === "ble" || source === "webserial") return source;
  try {
    const stored = sessionStorage.getItem(KEY);
    if (!stored) return source;
    const j = JSON.parse(stored) as {
      source?: LiveSource;
      deviceName?: string;
      last?: LiveBio;
    };
    if (j.source === "serial" || j.source === "ble" || j.source === "webserial") {
      return source;
    }
    if (j.source === "demo") {
      source = "demo";
      deviceName = j.deviceName ?? "演示信号";
      if (j.last) last = j.last;
    }
  } catch {
    /* ignore */
  }
  return source;
}

function clearHardwareSessionOnLoad() {
  try {
    const stored = sessionStorage.getItem(KEY);
    if (!stored) return;
    const j = JSON.parse(stored) as { source?: LiveSource };
    if (j.source === "serial" || j.source === "ble" || j.source === "webserial") {
      sessionStorage.setItem(KEY, JSON.stringify({ source: null, deviceName: "", last: null, at: Date.now() }));
    }
  } catch {
    /* ignore */
  }
}

async function releaseOpenWebSerialPorts() {
  const serial = typeof navigator !== "undefined" ? navigator.serial : undefined;
  if (!serial?.getPorts) return;
  try {
    const ports = await serial.getPorts();
    for (const port of ports) {
      if (!port.readable && !port.writable) continue;
      try {
        await port.close();
      } catch {
        /* 可能已在关闭 */
      }
    }
  } catch {
    /* 无权限或浏览器不支持 */
  }
}

if (typeof window !== "undefined") {
  clearHardwareSessionOnLoad();
  void releaseOpenWebSerialPorts();
  void fetch(`${serialBridgeBase()}/api/close`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  }).catch(() => null);
  window.addEventListener("pagehide", () => {
    stopLive();
    void releaseOpenWebSerialPorts();
  });
}

function persist() {
  try {
    sessionStorage.setItem(
      KEY,
      JSON.stringify({ source, deviceName, last, at: Date.now() }),
    );
  } catch {
    /* ignore */
  }
  statusListeners.forEach((cb) => {
    try {
      cb();
    } catch {
      /* ignore */
    }
  });
}

export function restoreLiveMeta(): { source: LiveSource | null; deviceName: string } {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return { source: null, deviceName: "" };
    const j = JSON.parse(raw) as { source?: LiveSource; deviceName?: string };
    return { source: j.source ?? null, deviceName: j.deviceName ?? "" };
  } catch {
    return { source: null, deviceName: "" };
  }
}

function pushRing(bio: LiveBio) {
  ring.push(bio);
  const cutoff = Date.now() - RING_MS;
  while (ring.length && ring[0]!.at < cutoff) ring.shift();
}

function emit(bio: LiveBio) {
  last = bio;
  pushRing(bio);
  persist();
  listeners.forEach((cb) => cb(bio));
}

/** 最近 ms 毫秒内的直播样本（用于对话跟随时取近窗，不必再等 3 秒） */
export function getRecentLive(ms = 3000): LiveBio[] {
  const since = Date.now() - ms;
  return ring.filter((s) => s.at >= since);
}

export function metricToBio(m: {
  attention?: number | null;
  meditation?: number | null;
  signal?: number | null;
  at?: number;
}): LiveBio {
  const attention = m.attention ?? null;
  const meditation = m.meditation ?? null;
  const signal = m.signal ?? null;
  const focus = attention ?? 50;
  const calm = meditation ?? 50;
  const contactPenalty = signal != null && signal >= 150 ? 12 : 0;
  const arousal = Math.max(8, Math.min(97, Math.round(100 - calm * 0.85 + contactPenalty)));
  return {
    arousal,
    focus,
    calm,
    attention,
    meditation,
    signal,
    at: m.at ?? Date.now(),
    modality: "eeg",
  };
}

export function gsrToBio(s: GsrSample): LiveBio {
  return {
    // focus 不是皮电指标，保持中性占位，UI 不得把它标成 attention。
    arousal: s.arousalFromGsr,
    focus: 50,
    calm: s.calmFromGsr,
    attention: null,
    meditation: null,
    signal: s.conductanceSiemens != null ? 0 : 200,
    at: s.at,
    modality: "gsr",
    gsr: {
      value: s.value,
      resistanceOhm: s.resistanceOhm,
      conductanceSiemens: s.conductanceSiemens,
      conductanceMicrosiemens: s.conductanceMicrosiemens,
    },
  };
}

export function isGsrScannedDevice(d: ScannedDevice): boolean {
  return (
    d.family === "gsr" ||
    isGsrHardwareHint(`${d.description} ${d.hwid} ${d.bluetoothName} ${d.port}`)
  );
}

export function pickGsrDevice(devices: ScannedDevice[]): ScannedDevice | null {
  return devices.find((d) => isGsrScannedDevice(d)) ?? null;
}

export type SerialProtocol = "thinkgear" | "gsr" | "auto";

function stopSerialPoll() {
  if (serialTimer != null) {
    window.clearInterval(serialTimer);
    serialTimer = null;
  }
}

export function stopLive(): void {
  const wasSerial = source === "serial";
  stopSerialPoll();
  bleHold?.disconnect();
  bleHold = null;
  source = null;
  deviceName = "";
  last = null;
  ring.length = 0;
  persist();
  // 释放 COM 口，方便插拔或交给官方 Python 脚本使用。
  if (wasSerial) {
    void fetch(`${serialBridgeBase()}/api/close`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    }).catch(() => null);
  }
}

/** 本机 TGAM 在 COM11。COM10 同为 CH340 但无数据；COM23 / COM22 为 BrainLink Lite 预留。 */
export const PREFERRED_THINKGEAR_PORTS: string[] = ["COM11", "COM23", "COM22"];

export async function scanEegDevices(): Promise<{
  devices: ScannedDevice[];
  preferredPorts: string[];
  gsrPorts?: string[];
  bridgeError?: string;
  livePort?: string;
}> {
  try {
    const res = await fetch(`${serialBridgeBase()}/devices`);
    if (!res.ok) throw new Error(`bridge ${res.status}`);
    const j = (await res.json()) as {
      devices?: ScannedDevice[];
      preferredPorts?: string[];
      gsrPorts?: string[];
      bridge?: { port?: string; error?: string };
    };
    return {
      devices: j.devices ?? [],
      preferredPorts: j.preferredPorts ?? [...PREFERRED_THINKGEAR_PORTS],
      gsrPorts: j.gsrPorts ?? (j.devices ?? []).filter((d) => isGsrScannedDevice(d)).map((d) => d.port),
      livePort: j.bridge?.port,
      bridgeError: j.bridge?.error || undefined,
    };
  } catch {
    return {
      devices: [],
      preferredPorts: [...PREFERRED_THINKGEAR_PORTS],
      bridgeError: "本机串口桥未启动（BrainLink Lite 走 COM，不是 Web Bluetooth）",
    };
  }
}

export async function startSerialLive(
  port?: string,
  opts?: { protocol?: SerialProtocol; baud?: number },
): Promise<{ name: string; port: string; protocol: SerialProtocol }> {
  const protocol: SerialProtocol = opts?.protocol ?? "thinkgear";
  const baud = opts?.baud ?? (protocol === "gsr" ? GSR_BAUD : 57600);
  const requested = (port || (protocol === "gsr" ? "auto" : "COM11")).toUpperCase();
  const order =
    protocol === "gsr"
      ? [requested, "auto"].filter((p, i, arr) => arr.indexOf(p) === i)
      : [requested, ...PREFERRED_THINKGEAR_PORTS.filter((p) => p !== requested), "auto"];

  type Peek = {
    ok?: boolean;
    port?: string;
    baud?: number;
    protocol?: string;
    error?: string;
    bytes?: number;
    packets?: number;
    bytes_delta?: number;
    metric?: { attention?: number | null; meditation?: number | null; signal?: number | null; at?: number };
    gsr?: {
      value?: number;
      resistanceOhm?: number | null;
      conductanceSiemens?: number | null;
      conductanceMicrosiemens?: number | null;
      at?: number;
    };
    raw_tail?: number[];
  };

  const peek = async (): Promise<Peek> => {
    const res = await fetch(`${serialBridgeBase()}/latest`);
    return (await res.json()) as Peek;
  };

  const ingest = (j: Peek) => {
    if (Array.isArray(j.raw_tail) && j.raw_tail.length) {
      lastRaw = j.raw_tail;
      rawListeners.forEach((cb) => cb(lastRaw));
    }
    if (j.gsr && typeof j.gsr.value === "number") {
      emit(gsrToBio(buildGsrSample(j.gsr.value, "", j.gsr.at)));
      return;
    }
    if (j.metric && protocol !== "gsr") emit(metricToBio(j.metric));
  };

  const liveProtocol = (j: Peek): SerialProtocol =>
    j.protocol === "gsr" || protocol === "gsr" ? "gsr" : "thinkgear";

  const attach = (j: Peek & { port: string }) => {
    const proto = liveProtocol(j);
    source = "serial";
    deviceName =
      proto === "gsr"
        ? `Grove GSR · ${j.port} @${j.baud ?? GSR_BAUD}`
        : `${j.port && String(j.port).toUpperCase().includes("COM") ? "TGAM / ThinkGear" : "BrainLink Lite"} · ${j.port} @${j.baud ?? 57600}`;
    ingest(j);
    persist();
    if (!serialTimer) {
      serialTimer = window.setInterval(async () => {
        try {
          ingest(await peek());
        } catch {
          /* 下一拍 */
        }
      }, 120);
    }
  };

  const already = await peek().catch(() => null);
  if (already?.ok && already.port) {
    const sameProto =
      protocol === "auto" ||
      already.protocol === protocol ||
      (protocol === "gsr" && already.protocol === "gsr") ||
      (protocol === "thinkgear" && already.protocol !== "gsr");
    const streaming = (already.bytes_delta ?? 0) > 0;
    if (sameProto && (streaming || (protocol === "gsr" && already.protocol === "gsr"))) {
      attach(already as Peek & { port: string });
      return { name: deviceName, port: already.port, protocol: liveProtocol(already) };
    }
  }

  // 桥若卡在 switching port，按当前协议用 auto 解开。
  if (already?.error === "switching port") {
    await fetch(`${serialBridgeBase()}/api/open`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ port: "auto", baud, protocol }),
    }).catch(() => null);
    await new Promise((r) => setTimeout(r, 600));
  }

  stopSerialPoll();
  let lastErr =
    protocol === "gsr"
      ? GSR_NO_DATA_HINT
      : "没有读到 ThinkGear 数据。请确认头环已开机，本机桥默认走 COM11（不要选无数据的 COM10）。";
  for (const target of order) {
    const opened = await fetch(`${serialBridgeBase()}/api/open`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ port: target, baud, protocol }),
    })
      .then((r) => r.json() as Promise<Peek>)
      .catch(() => null);

    if (opened?.error && opened.error !== "switching port") lastErr = opened.error;

    let baseBytes: number | null = null;
    // GSR: 打开端口会复位 Arduino，多等几秒；口已打开即可挂上，数据可稍后到达。
    const attempts = protocol === "gsr" ? 40 : 50;
    for (let i = 0; i < attempts; i++) {
      const j = (i === 0 && opened ? opened : await peek().catch(() => null));
      if (!j) {
        await new Promise((r) => setTimeout(r, 200));
        continue;
      }
      const livePort = (j.port || "").toUpperCase();
      const want = target.toUpperCase();
      const portMatch = want === "AUTO" || livePort === want;
      const streaming = (j.bytes_delta ?? 0) > 0 || (baseBytes != null && (j.bytes ?? 0) > baseBytes);

      if (j.ok && livePort && (portMatch || streaming)) {
        attach(j as Peek & { port: string });
        if (baseBytes == null) baseBytes = j.bytes ?? 0;
        if (protocol === "gsr") return { name: deviceName, port: j.port!, protocol: "gsr" };
        if (streaming) return { name: deviceName, port: j.port!, protocol: "thinkgear" };
      }
      if (j.error && j.error !== "switching port") lastErr = j.error;
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  if (protocol !== "gsr") {
    await fetch(`${serialBridgeBase()}/api/open`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ port: "auto", baud: 57600, protocol: "thinkgear" }),
    }).catch(() => null);
  }
  throw new Error(lastErr);
}

function attachBleLive(
  name: string,
  sample: { attention: number | null; meditation: number | null; signal: number | null; at: number },
) {
  source = "ble";
  deviceName = name;
  emit(metricToBio(sample));
}

export function holdBleConnection(conn: { name: string; onSample: (cb: (s: { attention: number | null; meditation: number | null; signal: number | null; at: number }) => void) => () => void; disconnect: () => void }) {
  bleHold?.disconnect();
  const off = conn.onSample((s) => attachBleLive(conn.name, s));
  bleHold = {
    disconnect() {
      off();
      conn.disconnect();
    },
  };
  source = "ble";
  deviceName = conn.name;
  persist();
}

export function holdWebSerialConnection(conn: {
  name: string;
  onSample: (cb: (s: { attention: number | null; meditation: number | null; signal: number | null; at: number }) => void) => () => void;
  disconnect: () => void;
}) {
  bleHold?.disconnect();
  const off = conn.onSample((s) => {
    source = "webserial";
    deviceName = conn.name;
    emit(metricToBio(s));
  });
  bleHold = {
    disconnect() {
      off();
      conn.disconnect();
    },
  };
  source = "webserial";
  deviceName = conn.name;
  persist();
}

export function holdGsrWebSerialConnection(conn: {
  name: string;
  onSample: (cb: (s: GsrSample) => void) => () => void;
  disconnect: () => void;
}) {
  bleHold?.disconnect();
  const off = conn.onSample((s) => {
    source = "webserial";
    deviceName = conn.name;
    emit(gsrToBio(s));
  });
  bleHold = {
    disconnect() {
      off();
      conn.disconnect();
    },
  };
  source = "webserial";
  deviceName = conn.name;
  if (!last || last.modality !== "gsr") {
    emit({
      arousal: 50,
      focus: 50,
      calm: 50,
      attention: null,
      meditation: null,
      signal: null,
      at: Date.now(),
      modality: "gsr",
    });
  } else {
    persist();
  }
}

export function startDemoLive(name = "演示信号"): void {
  stopSerialPoll();
  source = "demo";
  deviceName = name;
  emit({
    arousal: 62,
    focus: 55,
    calm: 50,
    attention: 55,
    meditation: 50,
    signal: 0,
    at: Date.now(),
    modality: "demo",
  });
}

/**
 * 演示态手动调三通道。真机连接时拒绝写入。
 * 改 focus/calm 时按 live 公式重算 arousal；也可单独覆写 arousal。
 */
export function setDemoBio(patch: {
  focus?: number;
  calm?: number;
  arousal?: number;
}): boolean {
  if (source === "serial" || source === "ble" || source === "webserial") return false;
  if (source !== "demo") startDemoLive();
  const focus = Math.round(patch.focus ?? last?.focus ?? 55);
  const calm = Math.round(patch.calm ?? last?.calm ?? 50);
  const arousal =
    patch.arousal != null
      ? Math.round(patch.arousal)
      : Math.max(8, Math.min(97, Math.round(100 - calm * 0.85)));
  emit({
    arousal: Math.max(0, Math.min(100, arousal)),
    focus: Math.max(0, Math.min(100, focus)),
    calm: Math.max(0, Math.min(100, calm)),
    attention: Math.max(0, Math.min(100, focus)),
    meditation: Math.max(0, Math.min(100, calm)),
    signal: 0,
    at: Date.now(),
    modality: "demo",
  });
  return true;
}

/** 是否可用演示滑条（未接真机） */
export function canAdjustDemoBio(): boolean {
  return source !== "serial" && source !== "ble" && source !== "webserial";
}

export function pickDefaultDevice(devices: ScannedDevice[], preferredPorts: string[]): ScannedDevice | null {
  const order = preferredPorts.length ? preferredPorts : PREFERRED_THINKGEAR_PORTS;
  for (const port of order) {
    const hit = devices.find((d) => d.port.toUpperCase() === port.toUpperCase());
    if (hit && !isGsrScannedDevice(hit)) return hit;
  }
  const lite = devices.find((d) => d.family === "brainlink" && !isGsrScannedDevice(d));
  if (lite) return lite;
  const eeg = devices.find((d) => d.eegLikely && !isGsrScannedDevice(d));
  if (eeg) return eeg;
  return devices.find((d) => !isGsrScannedDevice(d)) ?? null;
}

export function familyLabel(family: string): string {
  const map: Record<string, string> = {
    brainlink: "BrainLink",
    neurosky: "NeuroSky / TGAM",
    muse: "Muse",
    neurosity: "Neurosity",
    emotiv: "Emotiv",
    openbci: "OpenBCI",
    gsr: "Grove GSR / CH340",
    unknown: "未识别",
  };
  return map[family] ?? family;
}
