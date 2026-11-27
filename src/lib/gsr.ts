/**
 * Grove GSR（皮电 / 皮肤电导）编解码。
 *
 * 对应自定制 Arduino + CH340 USB 串口设备，不是 BrainLink / ThinkGear。
 *
 * 串口参数：9600 8N1，无流量控制，ASCII 文本，无需启动指令。
 * 打开端口时 Windows/Chrome 可能会拉低 DTR，从而复位 Arduino；
 * 请给板子几秒启动时间，这段时间可能没有数据。
 *
 * 草图：
 * - AnalogReadSerial.ino：对 A2 采 10 次平均后 Serial.println(gsr_average)，每行一个整数。
 * - Arduino_GSR.ino：同样 9600，可能打印 `threshold =123`、`sensorValue=456`、
 *   `Emotion Changes Detected!`（事件行忽略，threshold 不是皮肤采样）。
 *
 * 电阻公式（Seeed Grove GSR，已按标准写法补全原文缺漏的乘号）：
 *   R = ((1024 + 2 * value) * 10000) / (512 - value)   单位：欧姆
 *   电导 G = 1 / R                                      单位：西门子
 * value == 512 时分母为 0；value > 512 时电阻为负，均视为公式不可用。
 * ADC 合法范围是 0..1023；超出范围的行丢弃。
 */

export const GSR_BAUD = 9600;
export const GSR_ADC_MIN = 0;
export const GSR_ADC_MAX = 1023;
/** 公式分母 (512 - value) 的极点，不可求电阻。 */
export const GSR_ADC_POLE = 512;

/** WCH CH340/CH341 USB-UART 的 Vendor ID。TGAM 与 Grove GSR 都可能走这颗芯片，单靠 VID 不能当成皮电。 */
export const CH340_USB_VENDOR_ID = 0x1a86;

export const GSR_NO_DATA_HINT =
  "已打开串口，但还没有收到皮电数据。请确认：已向 Arduino 烧录 AnalogReadSerial 或 Arduino_GSR 草图（9600 波特率）、板子已供电，且 COM 口未被串口监视器或其他程序占用。打开端口时 Arduino 可能因 DTR 复位，请再等几秒。";

export type GsrLineKind = "value" | "threshold" | "event" | "invalid" | "ignored";

export interface ParsedGsrLine {
  kind: GsrLineKind;
  /** 解析到的整数；ignored / 纯事件行没有。 */
  value?: number;
  raw: string;
}

export interface GsrSample {
  /** 原始 ADC（0..1023），来自 10 次采样平均或 sensorValue。 */
  value: number;
  /** 皮肤电阻，欧姆。公式不可用时为 null。 */
  resistanceOhm: number | null;
  /** 电导，西门子。公式不可用时为 null。 */
  conductanceSiemens: number | null;
  /** 电导，微西门子，便于展示。 */
  conductanceMicrosiemens: number | null;
  /**
   * 由电导派生的 0–100 唤醒，仅供训练页作平静/唤醒指示。
   * 必须标注来源是 GSR，不得当作 BrainLink attention。
   */
  arousalFromGsr: number;
  /** 由电导派生的 0–100 平静 = 100 附近减去唤醒，同样必须标注来源是 GSR。 */
  calmFromGsr: number;
  at: number;
  rawLine: string;
}

export function isCh340Usb(info: { usbVendorId?: number | null }): boolean {
  return info.usbVendorId === CH340_USB_VENDOR_ID;
}

export function isGsrHardwareHint(text: string): boolean {
  const s = text.toUpperCase();
  // CH340/CH341 只是 USB 转串口，本套硬件的 TGAM 也走这颗芯片，不能据此判成皮电。
  return s.includes("GROVE GSR") || s.includes("GROVE-GSR") || /\bGSR\b/.test(s) || s.includes("皮电");
}

/**
 * 解析一行 ASCII。不抛异常：非法或超范围返回 invalid/ignored，由调用方跳过。
 */
export function parseGsrLine(line: string): ParsedGsrLine {
  const raw = line.replace(/\r$/, "").trim();
  if (!raw) return { kind: "ignored", raw: line };

  if (/emotion\s+changes\s+detected/i.test(raw)) {
    return { kind: "event", raw };
  }

  const threshold = raw.match(/threshold\s*=\s*([-+]?\d+)/i);
  if (threshold) {
    return { kind: "threshold", value: Number(threshold[1]), raw };
  }

  const sensor = raw.match(/sensor\s*_?value\s*=\s*([-+]?\d+)/i);
  if (sensor) {
    return classifyAdc(Number(sensor[1]), raw);
  }

  if (/^[-+]?\d+$/.test(raw)) {
    return classifyAdc(Number(raw), raw);
  }

  return { kind: "ignored", raw };
}

function classifyAdc(n: number, raw: string): ParsedGsrLine {
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < GSR_ADC_MIN || n > GSR_ADC_MAX) {
    return { kind: "invalid", value: Number.isFinite(n) ? n : undefined, raw };
  }
  return { kind: "value", value: n, raw };
}

/**
 * Grove GSR 电阻（欧姆）。value==512 或超范围时返回 null，避免除零。
 */
export function gsrResistanceOhm(value: number): number | null {
  if (!Number.isFinite(value) || value < GSR_ADC_MIN || value > GSR_ADC_MAX) return null;
  if (value >= GSR_ADC_POLE) return null;
  return ((1024 + 2 * value) * 10000) / (GSR_ADC_POLE - value);
}

export function gsrConductanceSiemens(value: number): number | null {
  const r = gsrResistanceOhm(value);
  if (r == null || r <= 0) return null;
  return 1 / r;
}

/**
 * 将电导映射为 0–100 的唤醒。电导越高（皮肤越湿、交感越活跃）唤醒越高。
 * 这是皮电派生量，不是 EEG。
 */
export function arousalFromGsrConductance(conductanceSiemens: number | null): number {
  if (conductanceSiemens == null || conductanceSiemens <= 0) return 50;
  const uS = conductanceSiemens * 1e6;
  const lo = Math.log10(0.05);
  const hi = Math.log10(20);
  const clamped = Math.log10(Math.min(20, Math.max(0.05, uS)));
  const t = (clamped - lo) / (hi - lo);
  return Math.max(8, Math.min(97, Math.round(8 + t * 89)));
}

export function buildGsrSample(value: number, rawLine = "", at = Date.now()): GsrSample {
  const resistanceOhm = gsrResistanceOhm(value);
  const conductanceSiemens = gsrConductanceSiemens(value);
  const conductanceMicrosiemens =
    conductanceSiemens != null ? conductanceSiemens * 1e6 : null;
  const arousalFromGsr = arousalFromGsrConductance(conductanceSiemens);
  return {
    value,
    resistanceOhm,
    conductanceSiemens,
    conductanceMicrosiemens,
    arousalFromGsr,
    calmFromGsr: Math.max(3, Math.min(92, 105 - arousalFromGsr)),
    at,
    rawLine,
  };
}

/** 流式 ASCII 解析器，可处理被拆开的 TCP/串口块。 */
export class GsrAsciiParser {
  private buf = "";

  push(chunk: Uint8Array | string): GsrSample[] {
    const text = typeof chunk === "string" ? chunk : new TextDecoder("latin1").decode(chunk);
    this.buf += text;
    const out: GsrSample[] = [];
    for (;;) {
      const nl = this.buf.search(/\r\n|\n|\r/);
      if (nl < 0) break;
      const line = this.buf.slice(0, nl);
      const skip = this.buf.startsWith("\r\n", nl) ? 2 : 1;
      this.buf = this.buf.slice(nl + skip);
      const parsed = parseGsrLine(line);
      if (parsed.kind === "value" && parsed.value != null) {
        out.push(buildGsrSample(parsed.value, parsed.raw));
      }
    }
    return out;
  }

  /** 测试或关端口时冲出最后一行（没有换行的残留）。 */
  flush(): GsrSample[] {
    if (!this.buf) return [];
    const parsed = parseGsrLine(this.buf);
    this.buf = "";
    if (parsed.kind === "value" && parsed.value != null) {
      return [buildGsrSample(parsed.value, parsed.raw)];
    }
    return [];
  }
}

export function formatResistance(ohm: number | null): string {
  if (ohm == null) return "—";
  if (ohm >= 1_000_000) return `${(ohm / 1_000_000).toFixed(2)} MΩ`;
  if (ohm >= 1_000) return `${(ohm / 1_000).toFixed(1)} kΩ`;
  return `${Math.round(ohm)} Ω`;
}

export function formatConductance(siemens: number | null): string {
  if (siemens == null) return "—";
  const uS = siemens * 1e6;
  if (uS >= 10) return `${uS.toFixed(1)} µS`;
  if (uS >= 1) return `${uS.toFixed(2)} µS`;
  return `${uS.toFixed(3)} µS`;
}
