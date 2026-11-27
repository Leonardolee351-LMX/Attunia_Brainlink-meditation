#!/usr/bin/env python3
"""Attunia local COM bridge: BrainLink ThinkGear (57600) and Grove GSR / CH340 (9600).

The HTTP API is consumed by the Vite `/serial-bridge` proxy:

  GET  /health
  GET  /devices
  GET  /latest
  POST /api/open   JSON {"port": "COM11"|"auto", "baud": 9600|57600, "protocol": "gsr"|"thinkgear"|"auto"}

Opening a port may pulse DTR and reset an Arduino; GSR sketches need a few seconds
before they print ASCII lines. A CH340 adapter may be TGAM (ThinkGear 57600) or
a Grove GSR board (9600 ASCII); honour the requested protocol.

GSR formula (Seeed Grove, siemens = 1/R):
  R = ((1024 + 2 * value) * 10000) / (512 - value)
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Optional
from urllib.parse import urlparse

try:
    import serial
    from serial.tools import list_ports
except ImportError:
    print("pyserial is required:  python -m pip install pyserial", file=sys.stderr)
    raise

CH340_VID = 0x1A86
GSR_BAUD = 9600
THINKGEAR_BAUD = 57600
PREFERRED_TGAM = ("COM11",)
PREFERRED_LITE = ("COM23", "COM22")
PREFERRED_PORTS = PREFERRED_TGAM + PREFERRED_LITE
GSR_POLE = 512

# ── protocol helpers ─────────────────────────────────────────────────────────

def gsr_resistance_ohm(value: int) -> Optional[float]:
    if value < 0 or value > 1023 or value >= GSR_POLE:
        return None
    return ((1024 + 2 * value) * 10000) / (GSR_POLE - value)


def parse_gsr_line(line: str) -> Optional[int]:
    raw = line.replace("\r", "").strip()
    if not raw:
        return None
    if re.search(r"emotion\s+changes\s+detected", raw, re.I):
        return None
    if re.search(r"threshold\s*=", raw, re.I):
        return None
    m = re.search(r"sensor\s*_?value\s*=\s*([-+]?\d+)", raw, re.I)
    if m:
        n = int(m.group(1))
        return n if 0 <= n <= 1023 else None
    if re.fullmatch(r"[-+]?\d+", raw):
        n = int(raw)
        return n if 0 <= n <= 1023 else None
    return None


class ThinkGearParser:
    def __init__(self) -> None:
        self.buf = bytearray()

    def push(self, chunk: bytes) -> list[dict[str, Any]]:
        self.buf.extend(chunk)
        out: list[dict[str, Any]] = []
        while True:
            while len(self.buf) >= 2 and not (self.buf[0] == 0xAA and self.buf[1] == 0xAA):
                self.buf.pop(0)
            if len(self.buf) < 4:
                break
            length = self.buf[2]
            if length > 169:
                self.buf.pop(0)
                continue
            if len(self.buf) < 3 + length + 1:
                break
            payload = bytes(self.buf[3 : 3 + length])
            checksum = self.buf[3 + length]
            del self.buf[: 4 + length]
            if ((~sum(payload)) & 0xFF) != checksum:
                continue
            attention = meditation = signal = None
            i = 0
            while i < len(payload):
                code = payload[i]
                if code >= 0x80:
                    vlen = payload[i + 1] if i + 1 < len(payload) else 0
                    i += 2 + vlen
                    continue
                v = payload[i + 1] if i + 1 < len(payload) else None
                if code == 0x02:
                    signal = v
                elif code == 0x04:
                    attention = v
                elif code == 0x05:
                    meditation = v
                i += 2
            if attention is not None or meditation is not None or signal is not None:
                out.append(
                    {
                        "attention": attention,
                        "meditation": meditation,
                        "signal": signal,
                        "at": int(time.time() * 1000),
                    }
                )
        return out


# ── port classification ──────────────────────────────────────────────────────

def classify_port(port: Any) -> dict[str, Any]:
    desc = port.description or ""
    hwid = port.hwid or ""
    name = (getattr(port, "name", None) or port.device or "").upper()
    vid = getattr(port, "vid", None)
    blob = f"{desc} {hwid} {getattr(port, 'product', '') or ''}".upper()
    mac = ""
    m = re.search(r"([0-9A-F]{2}[:-]){5}[0-9A-F]{2}", hwid.upper())
    if m:
        mac = m.group(0)

    family = "unknown"
    eeg_likely = False
    preferred_tgam = name in PREFERRED_TGAM or name == "COM11"
    preferred_lite = name in PREFERRED_LITE
    score = 10
    bluetooth_name = ""
    role = "serial"

    explicit_gsr = "GROVE GSR" in blob or "GROVE-GSR" in blob or " GSR " in f" {blob} " or "皮电" in (desc + hwid)
    is_ch340 = vid == CH340_VID or "CH340" in blob or "CH341" in blob or "1A86" in blob
    if explicit_gsr:
        family = "gsr"
        role = "gsr"
        score = 80
        bluetooth_name = "Grove GSR / CH340"
    elif is_ch340:
        # 本套自定制硬件：TGAM 经 CH340 USB 串口，57600 ThinkGear（见 TGAM_USB_alldata.py）
        family = "neurosky"
        eeg_likely = True
        role = "eeg"
        score = 88
        bluetooth_name = "TGAM · CH340"
    elif "BRAINLINK" in blob or "MACROTELLECT" in blob:
        family = "brainlink"
        eeg_likely = True
        role = "eeg"
        score = 95
        bluetooth_name = "BrainLink"
    elif "NEUROSKY" in blob or "TGAM" in blob:
        family = "neurosky"
        eeg_likely = True
        role = "eeg"
        score = 85
        bluetooth_name = "NeuroSky"
    elif "BLUETOOTH" in blob or "BTHENUM" in hwid.upper() or "STANDARD SERIAL OVER BLUETOOTH" in blob:
        family = "brainlink" if preferred_lite else "unknown"
        eeg_likely = preferred_lite
        role = "bluetooth-spp"
        score = 70 if preferred_lite else 40
        bluetooth_name = desc
    if preferred_tgam and family != "gsr":
        family = "neurosky"
        eeg_likely = True
        role = "eeg"
        score = max(score, 99)
        bluetooth_name = "TGAM · CH340"
    if preferred_lite and family != "gsr":
        family = "brainlink"
        eeg_likely = True
        score = max(score, 90)

    return {
        "port": port.device,
        "description": desc,
        "hwid": hwid,
        "mac": mac,
        "bluetoothName": bluetooth_name or desc,
        "family": family,
        "role": role,
        "preferredLite": preferred_lite and family != "gsr",
        "eegLikely": eeg_likely,
        "score": score,
        "vid": vid,
    }


def list_devices() -> list[dict[str, Any]]:
    return [classify_port(p) for p in list_ports.comports()]


def pick_auto(protocol: str, baud: int) -> Optional[str]:
    devices = list_devices()
    if protocol == "gsr" or baud == GSR_BAUD:
        for d in devices:
            if d["family"] == "gsr":
                return d["port"]
        return None
    for want in PREFERRED_PORTS:
        for d in devices:
            if d["port"].upper() == want and d["family"] != "gsr":
                return d["port"]
    for d in devices:
        if d["family"] == "brainlink" or d["eegLikely"]:
            return d["port"]
    return None


def infer_protocol(port_name: str, baud: int, requested: str) -> str:
    if requested in ("gsr", "thinkgear"):
        return requested
    if baud == GSR_BAUD:
        return "gsr"
    if baud == THINKGEAR_BAUD:
        return "thinkgear"
    devices = list_devices()
    hit = next((d for d in devices if d["port"].upper() == port_name.upper()), None)
    if hit and hit["family"] == "gsr":
        return "gsr"
    return "thinkgear"


# ── live reader state ────────────────────────────────────────────────────────

class Bridge:
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.ser: Optional[serial.Serial] = None
        self.thread: Optional[threading.Thread] = None
        self.stop = threading.Event()
        self.port = ""
        self.baud = 0
        self.protocol = ""
        self.error = ""
        self.switching = False
        self.bytes_total = 0
        self.bytes_at_peek = 0
        self.packets = 0
        self.raw_tail: list[int] = []
        self.metric: Optional[dict[str, Any]] = None
        self.gsr: Optional[dict[str, Any]] = None
        self.ascii_buf = ""
        self.tg = ThinkGearParser()

    def _snap(self, consume_delta: bool) -> dict[str, Any]:
        delta = self.bytes_total - self.bytes_at_peek
        if consume_delta:
            self.bytes_at_peek = self.bytes_total
        else:
            delta = 0
        return {
            "ok": bool(self.ser and self.ser.is_open and not self.error),
            "port": self.port or None,
            "baud": self.baud or None,
            "protocol": self.protocol or None,
            "error": self.error or None,
            "bytes": self.bytes_total,
            "packets": self.packets,
            "bytes_delta": delta,
            "metric": self.metric,
            "gsr": self.gsr,
            "raw_tail": list(self.raw_tail),
        }

    def snapshot(self) -> dict[str, Any]:
        with self.lock:
            return self._snap(True)

    def snapshot_no_consume(self) -> dict[str, Any]:
        with self.lock:
            return self._snap(False)

    def close(self) -> None:
        self.stop.set()
        if self.thread and self.thread.is_alive() and threading.current_thread() is not self.thread:
            self.thread.join(timeout=2)
        with self.lock:
            if self.ser:
                try:
                    self.ser.close()
                except Exception:
                    pass
                self.ser = None
            self.thread = None

    def open(self, port: str, baud: int, protocol: str) -> dict[str, Any]:
        want = (port or "auto").strip()
        with self.lock:
            if self.switching:
                return self._busy()
            # Already on the requested port / protocol / baud: reuse.
            if (
                self.ser
                and self.ser.is_open
                and self.port
                and want.upper() not in ("", "AUTO")
                and self.port.upper() == want.upper()
                and self.baud == baud
                and (not protocol or protocol == "auto" or protocol == self.protocol)
            ):
                self.error = ""
                return self._snap(False)
            self.switching = True
            self.error = "switching port"

        try:
            self.close()
            resolved = want
            if resolved.lower() == "auto":
                resolved = pick_auto(protocol if protocol != "auto" else "", baud) or ""
                if not resolved:
                    with self.lock:
                        self.switching = False
                        self.error = (
                            "没有找到可自动打开的串口。TGAM / 头环请选 CH340 或 outgoing COM（57600），"
                            "皮电 GSR 请在其他连接方式里按 9600 打开。"
                        )
                        self.port = ""
                        return self._snap(False)

            proto = infer_protocol(resolved, baud, protocol)
            # Honour the requested protocol: TGAM on CH340 is ThinkGear 57600.
            if proto == "gsr" and baud != GSR_BAUD:
                baud = GSR_BAUD
            if proto == "thinkgear" and baud != THINKGEAR_BAUD:
                # If caller explicitly asked thinkgear keep their baud; default 57600 when auto.
                if baud not in (THINKGEAR_BAUD, GSR_BAUD) or protocol != "thinkgear":
                    baud = THINKGEAR_BAUD

            try:
                ser = serial.Serial(
                    resolved,
                    baudrate=baud,
                    bytesize=serial.EIGHTBITS,
                    parity=serial.PARITY_NONE,
                    stopbits=serial.STOPBITS_ONE,
                    timeout=0.2,
                    xonxoff=False,
                    rtscts=False,
                    dsrdtr=False,
                )
            except Exception as exc:
                with self.lock:
                    self.switching = False
                    self.error = (
                        f"无法打开 {resolved}：{exc}。"
                        "请确认端口存在，且未被 Arduino 串口监视器或其他程序占用。"
                    )
                    self.port = resolved
                    self.baud = baud
                    self.protocol = proto
                return self.snapshot_no_consume()

            with self.lock:
                self.ser = ser
                self.port = resolved
                self.baud = baud
                self.protocol = proto
                self.error = ""
                self.bytes_total = 0
                self.bytes_at_peek = 0
                self.packets = 0
                self.raw_tail = []
                self.metric = None
                self.gsr = None
                self.ascii_buf = ""
                self.tg = ThinkGearParser()
                self.stop = threading.Event()
                self.thread = threading.Thread(target=self._read_loop, name="serial-read", daemon=True)
                self.thread.start()
                self.switching = False
                return self._snap(False)
        except Exception as exc:
            with self.lock:
                self.switching = False
                self.error = str(exc)
            return self.snapshot_no_consume()

    def _busy(self) -> dict[str, Any]:
        snap = self._snap(False)
        snap["error"] = "switching port"
        snap["ok"] = False
        return snap

    def _ingest(self, chunk: bytes) -> None:
        if not chunk:
            return
        with self.lock:
            self.bytes_total += len(chunk)
            tail = list(chunk[-80:])
            self.raw_tail = (self.raw_tail + tail)[-160:]
            proto = self.protocol

        if proto == "gsr":
            text = chunk.decode("latin1", errors="ignore")
            with self.lock:
                self.ascii_buf += text
                buf = self.ascii_buf
            samples = []
            while True:
                nl = re.search(r"\r\n|\n|\r", buf)
                if not nl:
                    break
                line = buf[: nl.start()]
                buf = buf[nl.end() :]
                value = parse_gsr_line(line)
                if value is None:
                    continue
                r = gsr_resistance_ohm(value)
                g = (1.0 / r) if r else None
                samples.append(
                    {
                        "value": value,
                        "resistanceOhm": r,
                        "conductanceSiemens": g,
                        "conductanceMicrosiemens": (g * 1e6) if g is not None else None,
                        "at": int(time.time() * 1000),
                    }
                )
            with self.lock:
                self.ascii_buf = buf
                if samples:
                    self.gsr = samples[-1]
                    self.packets += len(samples)
            return

        # ThinkGear binary
        packets = self.tg.push(chunk)
        if packets:
            with self.lock:
                self.metric = packets[-1]
                self.packets += len(packets)

    def _read_loop(self) -> None:
        while not self.stop.is_set():
            ser = self.ser
            if ser is None:
                break
            try:
                waiting = ser.in_waiting
                chunk = ser.read(waiting or 1)
            except Exception as exc:
                with self.lock:
                    self.error = f"读取 {self.port} 失败：{exc}"
                break
            if chunk:
                self._ingest(chunk)


BRIDGE = Bridge()


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt: str, *args: Any) -> None:  # noqa: A003
        sys.stderr.write("[bridge] " + (fmt % args) + "\n")

    def _send(self, code: int, body: Any) -> None:
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Allow-Methods", "GET,POST,OPTIONS")
        self.end_headers()
        self.wfile.write(data)

    def do_OPTIONS(self) -> None:  # noqa: N802
        self._send(200, {"ok": True})

    def do_GET(self) -> None:  # noqa: N802
        path = urlparse(self.path).path.rstrip("/") or "/"
        if path in ("/health", "/"):
            self._send(200, {"ok": True, "service": "attunia-serial-bridge"})
            return
        if path == "/devices":
            devices = list_devices()
            preferred = [p for p in PREFERRED_PORTS if any(d["port"].upper() == p for d in devices)]
            snap = BRIDGE.snapshot_no_consume()
            self._send(
                200,
                {
                    "devices": devices,
                    "preferredPorts": preferred or list(PREFERRED_PORTS),
                    "gsrPorts": [d["port"] for d in devices if d["family"] == "gsr"],
                    "bridge": {"port": snap.get("port"), "error": snap.get("error"), "protocol": snap.get("protocol")},
                },
            )
            return
        if path == "/latest":
            self._send(200, BRIDGE.snapshot())
            return
        self._send(404, {"error": "not found"})

    def do_POST(self) -> None:  # noqa: N802
        path = urlparse(self.path).path.rstrip("/") or "/"
        length = int(self.headers.get("Content-Length") or "0")
        raw = self.rfile.read(length) if length else b"{}"
        try:
            body = json.loads(raw.decode("utf-8") or "{}")
        except json.JSONDecodeError:
            self._send(400, {"error": "invalid json"})
            return
        if path in ("/api/open", "/open"):
            port = str(body.get("port") or "auto")
            try:
                baud = int(body.get("baud") or 0)
            except (TypeError, ValueError):
                baud = 0
            protocol = str(body.get("protocol") or "auto").lower()
            if protocol not in ("gsr", "thinkgear", "auto"):
                protocol = "auto"
            if not baud:
                baud = GSR_BAUD if protocol == "gsr" else THINKGEAR_BAUD
            self._send(200, BRIDGE.open(port, baud, protocol))
            return
        if path in ("/api/close", "/close"):
            BRIDGE.close()
            with BRIDGE.lock:
                BRIDGE.port = ""
                BRIDGE.error = ""
                BRIDGE.switching = False
            self._send(200, {"ok": True})
            return
        self._send(404, {"error": "not found"})


def main() -> None:
    parser = argparse.ArgumentParser(description="Attunia serial bridge (ThinkGear 57600 + Grove GSR 9600)")
    parser.add_argument("--port", default="none", help="COM port to open at startup, 'auto', or 'none'")
    parser.add_argument("--baud", type=int, default=THINKGEAR_BAUD)
    parser.add_argument("--protocol", default="auto", choices=("auto", "gsr", "thinkgear"))
    parser.add_argument("--http", type=int, default=8765)
    parser.add_argument("--no-browser", action="store_true")
    args = parser.parse_args()

    # '--port auto --baud 57600' is how the Node spawner starts us.
    # pick_auto will take COM11 first (this machine's TGAM), then COM22/23, then any other CH340.
    startup = (args.port or "none").lower()
    if startup not in ("", "none", "auto"):
        BRIDGE.open(args.port, args.baud, args.protocol)
    elif startup == "auto" and args.protocol == "gsr":
        BRIDGE.open("auto", GSR_BAUD, "gsr")
    elif startup == "auto":
        target = pick_auto("thinkgear", THINKGEAR_BAUD)
        if target:
            BRIDGE.open(target, THINKGEAR_BAUD, "thinkgear")

    server = ThreadingHTTPServer(("127.0.0.1", args.http), Handler)
    print(f"[bridge] http://127.0.0.1:{args.http}  gsr=9600 thinkgear=57600", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        BRIDGE.close()
        server.server_close()


if __name__ == "__main__":
    main()
