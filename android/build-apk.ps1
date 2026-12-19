param([switch]$DebugBuild)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
if (-not $env:ANDROID_HOME) { $env:ANDROID_HOME = Join-Path $env:LOCALAPPDATA 'Android\Sdk' }
if (-not $env:JAVA_HOME) { $env:JAVA_HOME = 'C:\Program Files\Java\jdk-17' }
if (-not (Test-Path -LiteralPath "$env:ANDROID_HOME\platforms\android-35\android.jar")) {
    throw "Pasang Android SDK Platform 35 atau periksa ANDROID_HOME."
}
if (-not (Test-Path -LiteralPath '..\frontend\node_modules\@craco\craco')) {
    throw "Instal dependensi di folder frontend dengan yarn install --frozen-lockfile."
}

if ($DebugBuild) {
    & .\gradlew.bat :app:assembleDebug
    exit $LASTEXITCODE
}

# Keep signing credentials out of the source tree, even if the project is zipped.
$keyDirectory = Join-Path $HOME '.android\fodoc'
$keyFile = Join-Path $keyDirectory 'release.p12'
$config = Join-Path $keyDirectory 'signing.properties'
if (-not (Test-Path -LiteralPath $config)) {
    if (Test-Path -LiteralPath $keyFile) { throw 'Pulihkan signing.properties dari cadangan kunci FODOC.' }
    New-Item -ItemType Directory -Path $keyDirectory -Force | Out-Null
    $random = New-Object byte[] 32
    $generator = [Security.Cryptography.RandomNumberGenerator]::Create()
    $generator.GetBytes($random)
    $generator.Dispose()
    $env:FODOC_SIGN_PASS = [Convert]::ToBase64String($random)
    try {
        & "$env:JAVA_HOME\bin\keytool.exe" -genkeypair -alias fodoc -keystore $keyFile -storetype PKCS12 -keyalg RSA -keysize 3072 -validity 10000 -storepass:env FODOC_SIGN_PASS -dname 'CN=FODOC Android'
        if ($LASTEXITCODE -ne 0) { throw "Kunci APK tidak berhasil dibuat." }
        @(
            'storeFile=release.p12'
            'keyAlias=fodoc'
            "storePassword=$env:FODOC_SIGN_PASS"
            "keyPassword=$env:FODOC_SIGN_PASS"
        ) | Set-Content -LiteralPath $config -Encoding ascii
    } finally {
        Remove-Item Env:FODOC_SIGN_PASS -ErrorAction SilentlyContinue
    }
}
& .\gradlew.bat :app:assembleRelease --console plain
if ($LASTEXITCODE -ne 0) { throw "Build APK gagal." }

$apk = 'app\build\outputs\apk\release\app-release.apk'
$tools = Get-ChildItem -LiteralPath "$env:ANDROID_HOME\build-tools" -Directory |
    Where-Object { $_.Name -match '^\d+\.\d+\.\d+$' } |
    Sort-Object { [version]$_.Name } -Descending | Select-Object -First 1
& "$($tools.FullName)\apksigner.bat" verify --verbose $apk
if ($LASTEXITCODE -ne 0) { throw "Verifikasi tanda tangan APK gagal." }
New-Item -ItemType Directory -Path release -Force | Out-Null
Copy-Item -LiteralPath $apk -Destination release\FODOC.apk -Force
Get-FileHash -LiteralPath release\FODOC.apk -Algorithm SHA256 | Format-List

# Publish the APK on the website. Older installs read android.json and offer this download.
$meta = (Get-Content -Raw -LiteralPath 'app\build\outputs\apk\release\output-metadata.json' | ConvertFrom-Json).elements[0]
$site = Join-Path $PSScriptRoot '..\frontend\public\app'
New-Item -ItemType Directory -Path $site -Force | Out-Null
Copy-Item -LiteralPath release\FODOC.apk -Destination (Join-Path $site 'FODOC.apk') -Force
$notes = @()
if (Test-Path -LiteralPath 'release-notes.txt') {
    $notes = @(Get-Content -LiteralPath 'release-notes.txt' -Encoding UTF8 | ForEach-Object { $_.Trim() } | Where-Object { $_ })
}
$manifest = [ordered]@{
    versionCode    = [int]$meta.versionCode
    versionName    = [string]$meta.versionName
    url            = '/app/FODOC.apk'
    minVersionCode = 0
    notes          = $notes
}
[IO.File]::WriteAllText((Join-Path $site 'android.json'), ($manifest | ConvertTo-Json -Depth 3), (New-Object Text.UTF8Encoding $false))
Write-Host "FODOC $($meta.versionName) ($($meta.versionCode)) disalin ke frontend\public\app."
Write-Host 'Commit dan push folder frontend agar Vercel menerbitkannya dan aplikasi versi lama menampilkan tombol unduh.'
