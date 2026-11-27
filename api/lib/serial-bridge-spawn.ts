import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const BRIDGE = "http://127.0.0.1:8765/health";
let child: ChildProcess | null = null;

function collectorScript(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const inRepo = path.resolve(here, "../../collector/serial_bridge.py");
  const sibling = path.resolve(here, "../../../collector/serial_bridge.py");
  return fs.existsSync(inRepo) ? inRepo : sibling;
}

function resolvePython(): string {
  const fromEnv = process.env.PYTHON?.trim();
  const localAppData =
    process.env.LOCALAPPDATA ||
    (process.env.USERPROFILE ? path.join(process.env.USERPROFILE, "AppData", "Local") : "");
  const candidates: string[] = [];
  if (fromEnv) candidates.push(fromEnv);
  for (const ver of ["310", "312", "313", "311"]) {
    if (localAppData) {
      candidates.push(path.join(localAppData, "Programs", "Python", `Python${ver}`, "python.exe"));
    }
    candidates.push(`C:\\Python${ver}\\python.exe`);
  }
  for (const exe of candidates) {
    if (exe && fs.existsSync(exe)) return exe;
  }
  try {
    const r = spawnSync("py", ["-3.10", "-c", "import sys; print(sys.executable)"], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 4000,
    });
    const exe = r.stdout?.trim();
    if (r.status === 0 && exe && fs.existsSync(exe)) return exe;
  } catch {
    /* ignore */
  }
  return fromEnv || "python";
}

async function bridgeUp(): Promise<boolean> {
  try {
    const res = await fetch(BRIDGE, { signal: AbortSignal.timeout(800) });
    return res.ok;
  } catch {
    return false;
  }
}

/** 开发时拉起本机 COM 桥；已在跑则复用。启动时不打开任何串口，由前端配对后再指定协议与波特率。 */
export async function ensureSerialBridge(): Promise<void> {
  if (await bridgeUp()) {
    console.log("[eeg] serial bridge already on :8765");
    return;
  }
  const script = collectorScript();
  if (!fs.existsSync(script)) {
    console.warn("[eeg] missing", script);
    return;
  }
  const py = resolvePython();
  child = spawn(py, ["-u", script, "--port", "none", "--http", "8765", "--no-browser"], {
    cwd: path.dirname(script),
    stdio: "inherit",
    windowsHide: true,
    env: { ...process.env, PYTHON: py },
  });
  child.on("exit", (code) => {
    console.warn("[eeg] serial bridge exited", code);
    child = null;
  });
}
