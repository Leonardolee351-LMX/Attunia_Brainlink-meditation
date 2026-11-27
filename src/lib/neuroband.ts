/**
 * 生物信号设备接入层(Web Bluetooth / Web Serial)。
 *
 * 目前支持/预留:
 * 1. BrainLink 头环(宏智力):BLE 串口透传,service 0xFFE0 / notify 特征 0xFFE1,
 *    数据为 TGAM 风格分包协议(0xAA 0xAA 同步头),57600,可解出 attention / meditation / 信号质量
 * 2. 湿电极耳夹设备(自研):预留同样的连接通路,硬件确定后替换厂商 UUID 与数据解析
 * 3. 任意演示设备:acceptAllDevices 兜底连接
 * 4. 自定制 Grove GSR 皮电:CH340 USB 串口,9600 8N1 ASCII(见 gsr.ts),与 ThinkGear 分开,切勿混用波特率
 *
 * 浏览器不支持(如 iOS Safari)或用户取消时,调用方降级为模拟信号。
 */

import {
  CH340_USB_VENDOR_ID,
  GSR_BAUD,
  GsrAsciiParser,
  isCh340Usb,
  type GsrSample,
} from "./gsr";

// ───────────────────────────── 通用类型 ─────────────────────────────

export type DeviceKind = "brainlink" | "earclip" | "generic" | "gsr";

export interface BandConnection {
  /** 设备自报名字,如 "BrainLink Pro" */
  name: string;
  /** 设备类型 */
  kind: DeviceKind;
  /** true = 真实蓝牙设备;false = 模拟信号 */
  real: boolean;
  /** 真实连接时的 GATT 句柄(模拟时为 null) */
  server: BluetoothRemoteGATTServer | null;
}

export function isBluetoothAvailable(): boolean {
  return typeof navigator !== "undefined" && "bluetooth" in navigator;
}

export function isWebSerialAvailable(): boolean {
  return typeof navigator !== "undefined" && "serial" in navigator;
}

export type ConnectErrorKind = "unsupported" | "cancelled" | "failed";

export class BandConnectError extends Error {
  kind: ConnectErrorKind;
  constructor(kind: ConnectErrorKind, message: string) {
    super(message);
    this.kind = kind;
  }
}

async function requestAndConnect(
  options: RequestDeviceOptions,
  kind: DeviceKind,
): Promise<BandConnection> {
  if (!isBluetoothAvailable()) {
    throw new BandConnectError("unsupported", "当前浏览器不支持 Web Bluetooth");
  }
  let device: BluetoothDevice;
  try {
    device = await navigator.bluetooth!.requestDevice(options);
  } catch (e) {
    throw new BandConnectError("cancelled", (e as Error).message);
  }
  try {
    const server = await device.gatt!.connect();
    return { name: device.name || "未命名设备", kind, real: true, server };
  } catch (e) {
    throw new BandConnectError("failed", (e as Error).message);
  }
}

/** 弹出系统设备选择器,连接任意 BLE 设备(演示/兜底) */
export async function connectBandViaBluetooth(): Promise<BandConnection> {
  return requestAndConnect(
    {
      acceptAllDevices: true,
      optionalServices: ["battery_service", "device_information", 0xffe0, 0xfe60],
    },
    "generic",
  );
}

// ───────────────────────────── BrainLink ─────────────────────────────

/** BrainLink 一次解析出的数据点 */
export interface BrainLinkSample {
  /** 专注度 attention / concentration eSense,0~100。来自 0x04。 */
  attention: number | null;
  /** 冥想度 meditation eSense,0~100。来自 0x05，不要和 0x04 专注度对调。 */
  meditation: number | null;
  /** 信号质量,0=最好,200=未佩戴 */
  signal: number | null;
  at: number;
}

export interface BrainLinkConnection extends BandConnection {
  kind: "brainlink";
  /** 订阅实时数据流;返回取消订阅函数 */
  onSample(cb: (s: BrainLinkSample) => void): () => void;
  disconnect(): void;
}

/**
 * BrainLink 分包协议解析器(0xAA 0xAA 同步头)。
 * 数据包结构:[0xAA][0xAA][LENGTH][PAYLOAD...][CHECKSUM]
 * PAYLOAD 由若干 [CODE][VALUE...] 组成:
 *   0x02 → 信号质量(1 字节,0 最好,200 未佩戴)
 *   0x04 → attention / concentration / 专注 (1 字节,0~100)
 *   0x05 → meditation / 冥想 (1 字节,0~100)
 *   0x80 → 原始脑波(后跟 2 字节长度,3 字节数据)——本层跳过
 *   0x83 → 八通道功率(后跟 1 字节长度 0x18,24 字节数据)——本层跳过
 * 官方 TGAM.py 在 AA AA 20 大包中: c[32] 是 attention, c[34] 是 meditation
 * (即 payload 里 0x04 后一字节、0x05 后一字节)。其折线图把这两列的颜色标题写反了，以打印字段和字节码为准。
 */
/** ThinkGear / TGAM 分包解析。BLE notify 与 COM 字节流共用。 */
export class ThinkGearParser {
  private buf: number[] = [];

  push(chunk: Uint8Array): BrainLinkSample[] {
    this.buf.push(...chunk);
    const out: BrainLinkSample[] = [];
    for (;;) {
      // 找到同步头
      while (this.buf.length >= 2 && !(this.buf[0] === 0xaa && this.buf[1] === 0xaa)) {
        this.buf.shift();
      }
      if (this.buf.length < 4) break;
      const len = this.buf[2];
      if (len > 169) {
        // 非法长度,跳过一个字节重新同步
        this.buf.shift();
        continue;
      }
      if (this.buf.length < 3 + len + 1) break; // 等更多数据
      const payload = this.buf.slice(3, 3 + len);
      // 校验和:~sum(payload) & 0xFF
      const sum = payload.reduce((s, b) => (s + b) & 0xff, 0);
      const checksum = this.buf[3 + len];
      this.buf.splice(0, 4 + len);
      if (((~sum) & 0xff) !== checksum) continue; // 校验失败丢包

      let attention: number | null = null;
      let meditation: number | null = null;
      let signal: number | null = null;
      for (let i = 0; i < payload.length; ) {
        const code = payload[i];
        if (code >= 0x80) {
          // 多字节字段:[code][vlen][v...]
          const vlen = payload[i + 1] ?? 0;
          i += 2 + vlen;
          continue;
        }
        const v = payload[i + 1];
        if (code === 0x02) signal = v;
        else if (code === 0x04) attention = v;
        else if (code === 0x05) meditation = v;
        i += 2;
      }
      if (attention !== null || meditation !== null || signal !== null) {
        out.push({ attention, meditation, signal, at: Date.now() });
      }
    }
    return out;
  }
}

/** BrainLink BLE 透传:service 0xFFE0,notify 特征通常为 0xFFE1 */
const BRAINLINK_SERVICE = 0xffe0;
const BRAINLINK_NOTIFY_CANDIDATES = [0xffe1, 0xffe4, 0xffe2];

/**
 * 连接 BrainLink 头环并订阅实时数据流。
 * 依赖 Chrome/Edge/Android 的 Web Bluetooth;桌面 Chrome 需开启蓝牙。
 */
export async function connectBrainLink(): Promise<BrainLinkConnection> {
  const conn = await requestAndConnect(
    {
      filters: [
        { namePrefix: "BrainLink" },
        { namePrefix: "Brainlink" },
        { namePrefix: "Macrotellect" },
        { namePrefix: "BL" },
      ],
      optionalServices: [BRAINLINK_SERVICE, "battery_service", "device_information"],
    },
    "brainlink",
  );

  const parser = new ThinkGearParser();
  const listeners = new Set<(s: BrainLinkSample) => void>();
  let characteristic: BluetoothRemoteGATTCharacteristic | null = null;

  // 依次尝试常见的 notify 特征 UUID
  const service = await conn.server!.getPrimaryService(BRAINLINK_SERVICE).catch(() => null);
  if (service) {
    for (const uuid of BRAINLINK_NOTIFY_CANDIDATES) {
      characteristic = await service.getCharacteristic(uuid).catch(() => null);
      if (characteristic) break;
    }
  }

  if (characteristic) {
    const ch = characteristic;
    const handler = (ev: Event) => {
      const value = (ev.target as BluetoothRemoteGATTCharacteristic).value;
      if (!value) return;
      for (const s of parser.push(new Uint8Array(value.buffer))) {
        listeners.forEach((cb) => cb(s));
      }
    };
    ch.addEventListener("characteristicvaluechanged", handler);
    await ch.startNotifications().catch(() => {});
  }

  return {
    ...conn,
    kind: "brainlink",
    onSample(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    disconnect() {
      try {
        conn.server?.disconnect();
      } catch {
        /* 已断开 */
      }
      listeners.clear();
    },
  };
}

/**
 * Chrome Web Serial：Windows 已把 Lite 配对成 COM 口后，浏览器直接读 57600 字节流并解析 ThinkGear。
 * 这不是 Web Bluetooth。Lite 的经典蓝牙 SPP 进不了 GATT 选择器。
 */
export async function connectBrainLinkWebSerial(): Promise<BrainLinkConnection> {
  if (!isWebSerialAvailable()) {
    throw new BandConnectError("unsupported", "当前浏览器不支持 Web Serial。请用 Chrome / Edge，并已在 Windows 配对 BrainLink Lite。");
  }
  const serial = navigator.serial;
  if (!serial) {
    throw new BandConnectError("unsupported", "当前浏览器不支持 Web Serial");
  }
  let port: SerialPort;
  try {
    port = await serial.requestPort();
  } catch (e) {
    throw new BandConnectError("cancelled", (e as Error).message);
  }
  try {
    if (port.readable || port.writable) {
      try {
        await port.close();
      } catch {
        /* 刷新后可能仍占用，先释放再打开 */
      }
    }
    if (!port.readable) {
      await port.open({ baudRate: 57600 });
    }
  } catch (e) {
    throw new BandConnectError("failed", (e as Error).message);
  }

  const parser = new ThinkGearParser();
  const listeners = new Set<(s: BrainLinkSample) => void>();
  let stopped = false;
  const reader = port.readable?.getReader();

  void (async () => {
    if (!reader) return;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done || stopped) break;
        if (!value) continue;
        for (const s of parser.push(value)) listeners.forEach((cb) => cb(s));
      }
    } catch {
      /* 端口被关闭 */
    }
  })();

  return {
    name: isCh340Usb(port.getInfo())
      ? "TGAM · CH340 · Web Serial @57600"
      : port.getInfo().usbProductId
        ? `USB 串口 ${port.getInfo().usbProductId} @57600`
        : "BrainLink Lite · Web Serial @57600",
    kind: "brainlink",
    real: true,
    server: null,
    onSample(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    disconnect() {
      stopped = true;
      try {
        void reader?.cancel();
      } catch {
        /* ignore */
      }
      try {
        void port.close();
      } catch {
        /* ignore */
      }
      listeners.clear();
    },
  };
}


// ───────────────────────────── Grove GSR / CH340 ─────────────────────────────

export interface GsrConnection extends BandConnection {
  kind: "gsr";
  onSample(cb: (s: GsrSample) => void): () => void;
  disconnect(): void;
}

/**
 * Chrome / Edge Web Serial：打开 CH340 口，按 9600 8N1 读 Grove GSR ASCII 行。
 * 打开端口可能因 DTR 复位 Arduino，读循环会一直等，不必发启动指令。
 * 这与 connectBrainLinkWebSerial（57600 ThinkGear）是两条互不混用的通路。
 */
export async function connectGsrWebSerial(): Promise<GsrConnection> {
  if (!isWebSerialAvailable()) {
    throw new BandConnectError(
      "unsupported",
      "当前浏览器不支持 Web Serial。请用 Chrome / Edge 连接 CH340 皮电串口。",
    );
  }
  const serial = navigator.serial;
  if (!serial) {
    throw new BandConnectError("unsupported", "当前浏览器不支持 Web Serial");
  }
  let port: SerialPort;
  try {
    // 优先列出 CH340；若系统过滤后没有设备，再弹出全部串口供手动选择。
    try {
      port = await serial.requestPort({ filters: [{ usbVendorId: CH340_USB_VENDOR_ID }] });
    } catch (e) {
      const msg = (e as Error).message || "";
      if (/No port selected|USER_CANCELLED|NotFoundError/i.test((e as Error).name + " " + msg)) {
        // 可能只是没有匹配过滤器的口，改不筛选再试一次会再弹窗；若用户已取消则抛出。
        if ((e as Error).name === "NotFoundError") {
          port = await serial.requestPort();
        } else {
          throw e;
        }
      } else {
        throw e;
      }
    }
  } catch (e) {
    throw new BandConnectError("cancelled", (e as Error).message);
  }
  try {
    if (port.readable || port.writable) {
      try {
        await port.close();
      } catch {
        /* 刷新后可能仍占用 */
      }
    }
    if (!port.readable) {
      await port.open({
        baudRate: GSR_BAUD,
        dataBits: 8,
        stopBits: 1,
        parity: "none",
        flowControl: "none",
      });
    }
  } catch (e) {
    throw new BandConnectError(
      "failed",
      `${(e as Error).message}。请确认 COM 口未被串口监视器或其他程序占用。`,
    );
  }

  const parser = new GsrAsciiParser();
  const listeners = new Set<(s: GsrSample) => void>();
  let stopped = false;
  const reader = port.readable?.getReader();
  const info = port.getInfo();
  const name = isCh340Usb(info)
    ? "Grove GSR · CH340 · Web Serial @9600"
    : info.usbProductId
      ? `Grove GSR · USB 串口 ${info.usbProductId} @9600`
      : "Grove GSR · Web Serial @9600";

  void (async () => {
    if (!reader) return;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done || stopped) break;
        if (!value) continue;
        for (const s of parser.push(value)) listeners.forEach((cb) => cb(s));
      }
    } catch {
      /* 端口被关闭 */
    }
  })();

  return {
    name,
    kind: "gsr",
    real: true,
    server: null,
    onSample(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    disconnect() {
      stopped = true;
      try {
        void reader?.cancel();
      } catch {
        /* ignore */
      }
      try {
        void port.close();
      } catch {
        /* ignore */
      }
      listeners.clear();
    },
  };
}

// ───────────────────────────── 湿电极耳夹(预留) ─────────────────────────────

/**
 * 湿电极耳夹设备(自研,预留通道)。
 * 硬件协议确定后:把 PLACEHOLDER 换成真实 Service/Characteristic UUID,
 * 并在这里实现对应的数据包解析(预计输出单通道 EEG 原始值 + 接触质量)。
 */
export async function connectEarClip(): Promise<BandConnection> {
  return requestAndConnect(
    {
      // TODO(硬件确定后):filters: [{ namePrefix: "ONDA-Ear" }], optionalServices 换真实 UUID
      acceptAllDevices: true,
      optionalServices: [0xffe0, 0xfe60, "battery_service"],
    },
    "earclip",
  );
}
