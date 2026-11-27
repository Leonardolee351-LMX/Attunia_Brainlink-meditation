# Attunia auto-deploy + start (PowerShell)
# Right-click -> Run with PowerShell, or:
#   powershell -ExecutionPolicy Bypass -File .\start.ps1

$ErrorActionPreference = "Continue"
Set-Location -LiteralPath $PSScriptRoot

function Add-PathIfExists([string]$dir) {
  if ($dir -and (Test-Path -LiteralPath $dir)) {
    $env:Path = "$dir;$env:Path"
  }
}

function Add-OfficialPythonPaths {
  # Official CPython 3.10 (pyserial) must precede Anaconda and the Windows Store stub.
  foreach ($ver in @("Python310", "Python312", "Python313", "Python311")) {
    $root = Join-Path $env:LOCALAPPDATA "Programs\Python\$ver"
    Add-PathIfExists $root
    Add-PathIfExists (Join-Path $root "Scripts")
    Add-PathIfExists "C:\$ver"
    Add-PathIfExists "C:\$ver\Scripts"
  }
}

function Resolve-AttuniaPython {
  $candidates = @()
  if ($env:PYTHON -and (Test-Path -LiteralPath $env:PYTHON)) { $candidates += $env:PYTHON }
  foreach ($ver in @("Python310", "Python312", "Python313", "Python311")) {
    $candidates += (Join-Path $env:LOCALAPPDATA "Programs\Python\$ver\python.exe")
    $candidates += "C:\$ver\python.exe"
  }
  foreach ($exe in $candidates) {
    if ($exe -and (Test-Path -LiteralPath $exe)) { return $exe }
  }
  $py = Get-Command py -ErrorAction SilentlyContinue
  if ($py) {
    try {
      $exe = & $py.Source -3.10 -c "import sys; print(sys.executable)" 2>$null
      if ($LASTEXITCODE -eq 0 -and $exe -and (Test-Path -LiteralPath $exe.Trim())) {
        return $exe.Trim()
      }
    } catch {}
  }
  foreach ($cmd in @(Get-Command python -All -ErrorAction SilentlyContinue)) {
    $p = $cmd.Source
    if (-not $p) { continue }
    if ($p -match "WindowsApps|anaconda|miniconda") { continue }
    return $p
  }
  return $null
}

function Ensure-Path {
  Write-Host "[0/5] Prepare PATH ..."
  Add-OfficialPythonPaths
  Add-PathIfExists "D:\node.js"
  Add-PathIfExists "$env:ProgramFiles\nodejs"
  Add-PathIfExists "${env:ProgramFiles(x86)}\nodejs"
  Add-PathIfExists "$env:LOCALAPPDATA\Programs\nodejs"
}

function Get-NpmCmd {
  $cmd = Get-Command npm.cmd -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  return "npm.cmd"
}

function Ensure-Node {
  Write-Host "[1/5] Ensure Node.js runtime ..."
  $node = Get-Command node -ErrorAction SilentlyContinue
  $npm = Get-Command npm.cmd -ErrorAction SilentlyContinue
  if ($node -and $npm) {
    $nodeVer = node -v
    $npmVer = cmd /c "npm.cmd -v"
    Write-Host "      found node $nodeVer / npm $npmVer"
    return
  }

  Write-Host "      Node missing. Trying winget install OpenJS.NodeJS.LTS ..."
  if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
    Write-Host "[ERROR] No Node and no winget. Install https://nodejs.org/ then retry."
    Read-Host "Press Enter to exit"
    exit 1
  }
  winget install -e --id OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements
  Add-PathIfExists "$env:ProgramFiles\nodejs"
  Add-PathIfExists "$env:LOCALAPPDATA\Programs\nodejs"
  try {
    $nodeVer = node -v
    $npmVer = cmd /c "npm.cmd -v"
    Write-Host "      node $nodeVer / npm $npmVer"
  } catch {
    Write-Host "[ERROR] Node still not on PATH. Re-open Explorer and run again."
    Read-Host "Press Enter to exit"
    exit 1
  }
}

function Ensure-NpmDeps {
  Write-Host "[2/5] Deploy npm product dependencies ..."
  if (-not (Test-Path "package.json")) {
    Write-Host "[ERROR] package.json missing."
    Read-Host "Press Enter to exit"
    exit 1
  }
  $npm = Get-NpmCmd
  if (-not (Test-Path "node_modules\vite\package.json")) {
    Write-Host "      npm install ..."
    & $npm install
  } else {
    Write-Host "      refreshing deps ..."
    & $npm install --no-fund --no-audit
  }
  if ($LASTEXITCODE -ne 0) {
    Write-Host "[ERROR] npm install failed."
    Read-Host "Press Enter to exit"
    exit 1
  }
  Write-Host "      npm dependencies OK."
}

function Ensure-LocalConfig {
  Write-Host "[3/5] Seed local runtime config ..."
  if (-not (Test-Path ".env")) {
    if (Test-Path ".env.example") { Copy-Item ".env.example" ".env" -Force }
    else { New-Item ".env" -ItemType File | Out-Null }
    Write-Host "      created .env"
  }
  New-Item -ItemType Directory -Force -Path "config" | Out-Null
  if (-not (Test-Path "config\llm-apis.local.md") -and (Test-Path "config\llm-apis.md")) {
    Copy-Item "config\llm-apis.md" "config\llm-apis.local.md" -Force
    Write-Host "      created config\llm-apis.local.md (edit for your keys)"
  }
  if (-not (Test-Path "config\media-apis.local.md") -and (Test-Path "config\media-apis.md")) {
    Copy-Item "config\media-apis.md" "config\media-apis.local.md" -Force
    Write-Host "      created config\media-apis.local.md"
  }
  Write-Host "      local config OK."
}

function Test-LocalApp {
  try {
    $code = & curl.exe -s -o $null -m 2 -w "%{http_code}" http://127.0.0.1:3000/ 2>$null
    if ($LASTEXITCODE -eq 0 -and $code -and [int]$code -ge 200) { return $true }
  } catch {}
  return $false
}

function Ensure-PythonBridge {
  Write-Host "[4/5] Optional serial-bridge runtime (ThinkGear COM11 57600 / Grove GSR 9600) ..."
  $inRepo = Join-Path $PSScriptRoot "collector\serial_bridge.py"
  $sibling = Join-Path (Split-Path $PSScriptRoot -Parent) "collector\serial_bridge.py"
  $bridge = if (Test-Path -LiteralPath $inRepo) { $inRepo } elseif (Test-Path -LiteralPath $sibling) { $sibling } else { $inRepo }
  $py = Resolve-AttuniaPython
  if ($py) { $env:PYTHON = $py }
  if (-not (Test-Path -LiteralPath $bridge)) {
    Write-Host "      serial_bridge.py not found (demo / Web Serial still OK)"
    return
  }
  if (-not $py) {
    Write-Host "      Official Python not found; skip pyserial. Demo / Web Serial still OK."
    return
  }
  Write-Host "      python: $py"
  & $py -c "import serial" 2>$null
  if ($LASTEXITCODE -ne 0) {
    Write-Host "      installing pyserial ..."
    & $py -m pip install --user pyserial
  } else {
    Write-Host "      pyserial OK."
  }
  Write-Host "      bridge script: $bridge"
  Write-Host "      Bridge starts with the app and does not open a COM port until you pair."
}

Write-Host ""
Write-Host "========================================"
Write-Host "  Attunia  auto-deploy + start"
Write-Host "========================================"
Write-Host "  folder: $PWD"
Write-Host ""

Ensure-Path
Ensure-Node
Ensure-NpmDeps
Ensure-LocalConfig
Ensure-PythonBridge

Write-Host ""
Write-Host "[5/5] Start product  http://localhost:3000"
Write-Host "      Close this window to stop the server."
Write-Host ""

if (Test-LocalApp) {
  Write-Host "      Port 3000 is already serving. Opening the existing app."
  Start-Process "http://localhost:3000/"
  Read-Host "Press Enter to exit"
  exit 0
}

Start-Process cmd.exe -ArgumentList '/c','timeout /t 4 /nobreak >nul & start http://localhost:3000/' -WindowStyle Hidden
$npm = Get-NpmCmd
& $npm run dev
Write-Host ""
Write-Host "Server stopped (exit $LASTEXITCODE)."
Read-Host "Press Enter to exit"
