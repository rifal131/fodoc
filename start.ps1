<#
  FODOC - Jalankan Backend (FastAPI :8000) dan Frontend (React :3000) sekaligus.

  Pemakaian (buka PowerShell di folder proyek):
    .\start.ps1              Backend + Frontend
    .\start.ps1 -Online      + Cloudflare Tunnel (link publik HTTPS untuk backend)
    .\start.ps1 -NoBrowser   Tanpa membuka browser otomatis
    .\start.ps1 -Stop        Matikan backend & frontend yang sedang jalan

  Jika muncul error "running scripts is disabled", jalankan sekali:
    Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
  atau:
    powershell -ExecutionPolicy Bypass -File .\start.ps1
#>
param(
    [switch]$Online,
    [switch]$NoBrowser,
    [switch]$Stop
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"   # progress bar Invoke-WebRequest di PS 5.1 bikin lambat
$Root        = $PSScriptRoot
$BackendDir  = Join-Path $Root "backend"
$FrontendDir = Join-Path $Root "frontend"
$BackendPort  = 8000
$FrontendPort = 3000

function Write-Step([string]$msg) { Write-Host "[*] $msg" -ForegroundColor Cyan }
function Write-Ok([string]$msg)   { Write-Host "[OK] $msg" -ForegroundColor Green }
function Write-Warn([string]$msg) { Write-Host "[!] $msg" -ForegroundColor Yellow }
function Stop-WithError([string]$msg) {
    Write-Host "[X] $msg" -ForegroundColor Red
    Read-Host "Tekan Enter untuk keluar" | Out-Null
    exit 1
}

function Get-ListeningPids([int]$port) {
    $conns = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
    if (-not $conns) { return @() }
    return @($conns | Select-Object -ExpandProperty OwningProcess -Unique)
}

function Quote-Ps([string]$text) {
    # Bungkus teks dengan kutip tunggal PowerShell (aman untuk path berspasi / kurung)
    return "'" + $text.Replace("'", "''") + "'"
}

function Start-Window([string]$title, [string]$workdir, [string]$command) {
    # Buka jendela PowerShell baru. Pakai -EncodedCommand supaya path dengan spasi
    # dan tanda kurung (misal "fodoc_project_source (1)") tidak rusak saat dikirim.
    $full = "`$host.UI.RawUI.WindowTitle = $(Quote-Ps $title); Set-Location -LiteralPath $(Quote-Ps $workdir); $command"
    $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($full))
    Start-Process -FilePath "powershell.exe" -WorkingDirectory $workdir `
        -ArgumentList "-NoExit -ExecutionPolicy Bypass -EncodedCommand $encoded" | Out-Null
}

function Get-LanIp {
    # IP laptop di WiFi/LAN (adapter yang punya gateway, jadi adapter VirtualBox tidak ikut)
    try {
        $cfg = Get-NetIPConfiguration -ErrorAction Stop |
            Where-Object { $_.IPv4DefaultGateway -ne $null -and $_.NetAdapter.Status -eq "Up" } |
            Select-Object -First 1
        if ($cfg -and $cfg.IPv4Address) { return $cfg.IPv4Address[0].IPAddress }
    } catch { }
    return $null
}

Write-Host ""
Write-Host "=================================================================" -ForegroundColor DarkGray
Write-Host "  FODOC - Foto Dokumentasi | Universitas Mercu Buana" -ForegroundColor White
Write-Host "=================================================================" -ForegroundColor DarkGray

# ---------------------------------------------------------------- -Stop
if ($Stop) {
    foreach ($port in @($BackendPort, $FrontendPort)) {
        $pids = Get-ListeningPids $port
        if ($pids.Count -eq 0) {
            Write-Warn "Tidak ada proses di port $port."
            continue
        }
        foreach ($procId in $pids) {
            try {
                Stop-Process -Id $procId -Force -ErrorAction Stop
                Write-Ok "Proses $procId di port $port dihentikan."
            } catch {
                Write-Warn "Gagal menghentikan proses $procId di port ${port}: $($_.Exception.Message)"
            }
        }
    }
    exit 0
}

# ---------------------------------------------------------------- Cek folder & berkas
if (-not (Test-Path -LiteralPath $BackendDir))  { Stop-WithError "Folder backend tidak ditemukan di $Root" }
if (-not (Test-Path -LiteralPath $FrontendDir)) { Stop-WithError "Folder frontend tidak ditemukan di $Root" }
if (-not (Test-Path -LiteralPath (Join-Path $BackendDir "server.py"))) { Stop-WithError "backend\server.py tidak ditemukan." }
if (-not (Test-Path -LiteralPath (Join-Path $BackendDir ".env"))) {
    Stop-WithError "backend\.env tidak ditemukan. Isi minimal MONGO_URL, DB_NAME, JWT_SECRET (lihat backend\README.md)."
}

# ---------------------------------------------------------------- Python backend
$VenvPython = Join-Path $BackendDir "myenv\Scripts\python.exe"
if (Test-Path -LiteralPath $VenvPython) {
    $Python = $VenvPython
} else {
    $sysPy = Get-Command python -ErrorAction SilentlyContinue
    if (-not $sysPy) { Stop-WithError "Python tidak ditemukan. Buat venv dulu (Python 3.12): py -3.12 -m venv backend\myenv lalu backend\myenv\Scripts\python.exe -m pip install -r backend\requirements.txt" }
    $Python = $sysPy.Source
    Write-Warn "backend\myenv tidak ditemukan, memakai Python sistem: $Python"
}

Write-Step "Cek library backend (fastapi, uvicorn, motor)..."
# Windows PowerShell 5.1: stderr program native + ErrorActionPreference Stop bisa dianggap error,
# jadi cek ini dijalankan dengan mode Continue.
$prevEap = $ErrorActionPreference
$ErrorActionPreference = "Continue"
& $Python -c "import fastapi, uvicorn, motor" 2>$null | Out-Null
$libOk = ($LASTEXITCODE -eq 0)
$ErrorActionPreference = $prevEap
if (-not $libOk) {
    Stop-WithError "Library backend belum lengkap. Jalankan: `"$Python`" -m pip install -r backend\requirements.txt"
}
Write-Ok "Python siap: $Python"

# Tim memakai Python 3.12 (sama dengan layanan pengenalan wajah paket_rifal)
$prevEap = $ErrorActionPreference
$ErrorActionPreference = "Continue"
$pyVer = (& $Python -c "import sys; print('%d.%d' % sys.version_info[:2])" 2>$null | Out-String).Trim()
$ErrorActionPreference = $prevEap
if ($pyVer -ne "3.12") {
    Write-Warn "Python $pyVer terdeteksi, standar tim Python 3.12. Buat ulang venv: hapus backend\myenv, lalu 'py -3.12 -m venv backend\myenv' dan 'backend\myenv\Scripts\python.exe -m pip install -r backend\requirements.txt'."
}

# Layanan pengenalan wajah tim (RECOG_API_URL di backend\.env)
$RecogUrl = ""
foreach ($line in Get-Content -LiteralPath (Join-Path $BackendDir ".env")) {
    if ($line -match '^\s*RECOG_API_URL\s*=\s*(.+?)\s*$') { $RecogUrl = $Matches[1].Trim('"').Trim("'").TrimEnd('/') }
}
if ($RecogUrl) {
    Write-Step "Cek layanan pengenalan wajah $RecogUrl (request pertama memuat model, bisa sampai 30 detik)..."
    try {
        $st = Invoke-WebRequest -Uri "$RecogUrl/status" -UseBasicParsing -TimeoutSec 60
        Write-Ok "Layanan pengenalan wajah aktif: $RecogUrl"
    } catch {
        Write-Warn "Layanan pengenalan wajah di $RecogUrl belum menjawab. Jalankan dulu paket_rifal: uvicorn api_server:app --host 127.0.0.1 --port 8100"
    }
} else {
    Write-Warn "RECOG_API_URL belum diisi di backend\.env, pengenalan wajah memakai pipeline lokal (mode cadangan)."
}

# ---------------------------------------------------------------- Node / frontend
$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) { Stop-WithError "Node.js tidak ditemukan. Install Node.js LTS dari https://nodejs.org lalu jalankan ulang." }
$yarn = Get-Command yarn -ErrorAction SilentlyContinue
if ($yarn) { $Pm = "yarn" } else { $Pm = "npm" }

$needInstall = -not (Test-Path -LiteralPath (Join-Path $FrontendDir "node_modules"))
if ($needInstall) {
    Write-Warn "frontend\node_modules belum ada, akan menjalankan '$Pm install' dulu (bisa beberapa menit)."
    if ($Pm -eq "yarn") { $installCmd = "yarn install; " } else { $installCmd = "npm install --legacy-peer-deps; " }
} else {
    $installCmd = ""
}
if ($Pm -eq "yarn") { $runCmd = "yarn start" } else { $runCmd = "npm start" }
Write-Ok "Node siap ($($node.Source)), frontend dijalankan dengan '$Pm'."

# ---------------------------------------------------------------- Jalankan Backend
$backendRunning = (Get-ListeningPids $BackendPort).Count -gt 0
if ($backendRunning) {
    Write-Warn "Port $BackendPort sudah dipakai. Backend dianggap sudah jalan (pakai .\start.ps1 -Stop untuk mematikan)."
} else {
    Write-Step "Menjalankan Backend FastAPI di port $BackendPort ..."
    $backendCmd = "`$env:PYTHONUTF8 = '1'; `$env:PORT = '$BackendPort'; & $(Quote-Ps $Python) server.py"
    Start-Window -title "FODOC Backend :$BackendPort" -workdir $BackendDir -command $backendCmd
}

# ---------------------------------------------------------------- Jalankan Frontend
$frontendRunning = (Get-ListeningPids $FrontendPort).Count -gt 0
if ($frontendRunning) {
    Write-Warn "Port $FrontendPort sudah dipakai. Frontend dianggap sudah jalan."
} else {
    Write-Step "Menjalankan Frontend React di port $FrontendPort ..."
    $browserEnv = ""
    if ($NoBrowser) { $browserEnv = "`$env:BROWSER = 'none'; " }
    $frontendCmd = "`$env:PORT = '$FrontendPort'; $browserEnv$installCmd$runCmd"
    Start-Window -title "FODOC Frontend :$FrontendPort" -workdir $FrontendDir -command $frontendCmd
}

# ---------------------------------------------------------------- Cloudflare Tunnel (opsional)
if ($Online) {
    $cloudflared = Join-Path $BackendDir "cloudflared.exe"
    if (Test-Path -LiteralPath $cloudflared) {
        Write-Step "Membuka Cloudflare Tunnel ke backend ..."
        $tunnelCmd = "& $(Quote-Ps $cloudflared) tunnel --url http://127.0.0.1:$BackendPort"
        Start-Window -title "FODOC Cloudflare Tunnel" -workdir $BackendDir -command $tunnelCmd
    } else {
        Write-Warn "backend\cloudflared.exe tidak ditemukan, tunnel dilewati."
    }
}

# ---------------------------------------------------------------- Tunggu backend siap
Write-Step "Menunggu backend siap (model AI dimuat, bisa 10 sampai 60 detik)"
$deadline = (Get-Date).AddSeconds(150)
$ready = $false
while ((Get-Date) -lt $deadline) {
    try {
        $resp = Invoke-WebRequest -Uri "http://127.0.0.1:$BackendPort/api/" -UseBasicParsing -TimeoutSec 3
        if ($resp.StatusCode -eq 200) { $ready = $true; break }
    } catch { }
    Write-Host "." -NoNewline
    Start-Sleep -Seconds 2
}
Write-Host ""
if ($ready) {
    Write-Ok "Backend aktif di http://localhost:$BackendPort/api"
} else {
    Write-Warn "Backend belum menjawab. Cek pesan error di jendela 'FODOC Backend'."
}

$lanIp = Get-LanIp
Write-Host ""
Write-Host "=================================================================" -ForegroundColor DarkGray
Write-Host "  Laptop          : http://localhost:$FrontendPort" -ForegroundColor White
if ($lanIp) {
    Write-Host "  HP (WiFi sama)  : http://${lanIp}:$FrontendPort   (untuk upload foto dari HP)" -ForegroundColor White
}
Write-Host "  API Backend     : http://localhost:$BackendPort/api" -ForegroundColor White
if ($RecogUrl) {
    Write-Host "  Pengenalan wajah: $RecogUrl/docs" -ForegroundColor White
}
if ($Online) {
    Write-Host "  Link publik     : lihat URL https://....trycloudflare.com di jendela Tunnel" -ForegroundColor White
}
Write-Host ""
Write-Host "  Frontend butuh +-30 detik untuk compile pertama kali." -ForegroundColor DarkGray
Write-Host "  Kamera verifikasi wajah di HP butuh HTTPS; lewat IP WiFi pakai unggah foto." -ForegroundColor DarkGray
Write-Host "  Berhenti: tutup kedua jendela FODOC, atau jalankan .\start.ps1 -Stop" -ForegroundColor DarkGray
Write-Host "=================================================================" -ForegroundColor DarkGray
