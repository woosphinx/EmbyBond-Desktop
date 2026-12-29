#Requires -Version 7.0
<#
.SYNOPSIS
    构建 EmbyBond Desktop（Release 可执行 + NSIS 安装包）并收集产物到 dist\。

.DESCRIPTION
    1. 始终先调用 build-cores.ps1：按 cores.lock 校验并准备核心源码、应用补丁、编译侧车并生成 build-info.json。
       正式构建不接受 -SkipCores，也不读取未锁定的本地核心修改。
    2. 优先使用 Tauri CLI（desktop\node_modules\@tauri-apps\cli\tauri.js）执行 `tauri build`，
       由 Tauri 负责编译 Release、拷贝侧车并按 tauri.conf.json 生成 NSIS 安装包。
    3. 若没有 Tauri CLI 或指定 -PortableOnly，则退化为 `cargo build --release`，只收集便携版。
    4. 收集到 desktop\dist：
         EmbyBondDesktop-v<ver>-windows-x64\  便携目录（主程序 + 两个侧车 + WebView2Loader.dll + build-info.json）
         EmbyBondDesktop-v<ver>-windows-x64.zip
         EmbyBondDesktop_<ver>_x64-setup.exe   NSIS 安装包（若已生成）
         build-info.json / clash-verge-extension.js / clash-listeners.yaml / README.md / CHANGELOG.md

.EXAMPLE
    pwsh -File .\scripts\build-desktop.ps1
    pwsh -File .\scripts\build-desktop.ps1 -Offline
    pwsh -File .\scripts\build-desktop.ps1 -DevEmbyBondSrc D:\src\EmbyBond -DevEBCacheSrc D:\src\EBCache -PortableOnly
    pwsh -File .\scripts\build-desktop.ps1 -PortableOnly
#>
param(
    [switch]$RebuildCores,
    [switch]$SkipCores,
    [switch]$PortableOnly,
    [string]$LockFile = "",
    [string]$CacheDir = "",
    [string]$GitExe = "",
    [string]$GoExe = "",
    [Alias("EmbyBondSrc")]
    [string]$DevEmbyBondSrc = "",
    [Alias("EBCacheSrc")]
    [string]$DevEBCacheSrc = "",
    [switch]$Offline
)

$ErrorActionPreference = "Stop"
$DesktopDir = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$TauriDir = Join-Path $DesktopDir "src-tauri"
$BinariesDir = Join-Path $TauriDir "binaries"
$DistDir = Join-Path $DesktopDir "dist"

if ($SkipCores) {
    throw "已移除 -SkipCores：正式构建必须按 cores.lock 校验并准备核心（含补丁与 build-info.json）。仅调试 Rust 界面时请直接在 desktop\src-tauri 下运行 cargo。"
}
if ($RebuildCores) { Write-Host "提示：当前构建流程每次都会按 cores.lock 校验并重建侧车，-RebuildCores 不再需要。" }

$cargoBin = if ($env:USERPROFILE) { Join-Path $env:USERPROFILE ".cargo\bin" } else { "" }
if ($cargoBin -and (Test-Path -LiteralPath $cargoBin)) { $env:Path = "$cargoBin;$env:Path" }
$rustcExe = Get-Command rustc.exe -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source -ErrorAction SilentlyContinue
if ($rustcExe) {
    $triple = "x86_64-pc-windows-gnu"
    try {
        foreach ($l in (& $rustcExe -vV)) { if ($l -match '^host:\s*(\S+)') { $triple = $Matches[1] } }
    } catch { }
    $gnuCandidates = @(
        (Join-Path (Split-Path $rustcExe -Parent) "..\lib\rustlib\$triple\bin"),
        (Join-Path $env:USERPROFILE ".rustup\toolchains\stable-$triple\bin")
    )
    foreach ($p in $gnuCandidates) {
        if ($p -and (Test-Path -LiteralPath $p)) {
            $full = (Resolve-Path -LiteralPath $p).Path
            if ($env:Path -notlike "*$full*") { $env:Path = "$full;$env:Path" }
            break
        }
    }
}

$conf = Get-Content -LiteralPath (Join-Path $TauriDir "tauri.conf.json") -Raw -Encoding UTF8 | ConvertFrom-Json
$version = $conf.version

function Find-Node {
    if ($env:EMBYBOND_NODE -and (Test-Path -LiteralPath $env:EMBYBOND_NODE)) { return $env:EMBYBOND_NODE }
    $c = Get-Command node.exe -ErrorAction SilentlyContinue
    if ($c) { return $c.Source }
    $bases = if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA "Doubao\User Data\sandbox_runtime\bases" } else { "" }
    if ($bases -and (Test-Path -LiteralPath $bases)) {
        $hit = Get-ChildItem -Path (Join-Path $bases "*\node\node.exe") -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
        if ($hit) { return $hit.FullName }
    }
    return $null
}

Write-Host "== EmbyBond Desktop build v$version (host $triple) =="

# 1) 侧车核心：始终按 cores.lock 校验并准备，避免使用过期或未锁定二进制。
Write-Host "`n-- 校验 cores.lock 并构建 Go 侧车核心 --"
$coreArgs = @{
    LockFile = $LockFile
    CacheDir = $CacheDir
    GitExe = $GitExe
    GoExe = $GoExe
    DevEmbyBondSrc = $DevEmbyBondSrc
    DevEBCacheSrc = $DevEBCacheSrc
}
if ($Offline) { $coreArgs.Offline = $true }
& (Join-Path $PSScriptRoot "build-cores.ps1") @coreArgs
if ($LASTEXITCODE -ne 0) { throw "build-cores.ps1 失败 ($LASTEXITCODE)" }
$buildInfoPath = Join-Path $DesktopDir "build-info.json"
if (-not (Test-Path -LiteralPath $buildInfoPath)) { throw "build-cores.ps1 未生成 build-info.json: $buildInfoPath" }

# 2) Tauri / Cargo 构建
$node = Find-Node
$tauriJs = Join-Path $DesktopDir "node_modules\@tauri-apps\cli\tauri.js"
$bundleOk = $false
Push-Location -LiteralPath $DesktopDir
try {
    if (-not $PortableOnly -and $node -and (Test-Path -LiteralPath $tauriJs)) {
        Write-Host "`n-- tauri build（Release + NSIS 安装包）--"
        & $node $tauriJs build
        if ($LASTEXITCODE -ne 0) { throw "tauri build 失败 ($LASTEXITCODE)" }
        $bundleOk = $true
    } else {
        Write-Host "`n-- cargo build --release（便携版）--"
        Push-Location -LiteralPath $TauriDir
        try {
            cargo build --release
            if ($LASTEXITCODE -ne 0) { throw "cargo build --release 失败 ($LASTEXITCODE)" }
        } finally { Pop-Location }
    }
} finally { Pop-Location }

# 3) 收集产物
$releaseDir = Join-Path $TauriDir "target\release"
$distPortable = Join-Path $DistDir "EmbyBondDesktop-v$version-windows-x64"
New-Item -ItemType Directory -Force -Path $DistDir | Out-Null
if (Test-Path -LiteralPath $distPortable) { Remove-Item -LiteralPath $distPortable -Recurse -Force }
New-Item -ItemType Directory -Force -Path $distPortable | Out-Null

$mainExeSrc = Join-Path $releaseDir "embybond-desktop.exe"
if (-not (Test-Path -LiteralPath $mainExeSrc)) { throw "未找到 Release 主程序: $mainExeSrc" }
Copy-Item -LiteralPath $mainExeSrc -Destination (Join-Path $distPortable "EmbyBond Desktop.exe") -Force
foreach ($side in @("embybond.exe", "ebcache.exe")) {
    $sp = Join-Path $releaseDir $side
    if (-not (Test-Path -LiteralPath $sp)) {
        $alt = Join-Path $releaseDir ($side -replace '\.exe$', "-$triple.exe")
        if (Test-Path -LiteralPath $alt) { $sp = $alt } else { throw "未找到侧车: $sp" }
    }
    Copy-Item -LiteralPath $sp -Destination (Join-Path $distPortable $side) -Force
}
$wv = Join-Path $releaseDir "WebView2Loader.dll"
if (Test-Path -LiteralPath $wv) { Copy-Item -LiteralPath $wv -Destination (Join-Path $distPortable "WebView2Loader.dll") -Force }
Copy-Item -LiteralPath $buildInfoPath -Destination (Join-Path $distPortable "build-info.json") -Force
Copy-Item -LiteralPath $buildInfoPath -Destination (Join-Path $DistDir "build-info.json") -Force

$zipPath = Join-Path $DistDir "EmbyBondDesktop-v$version-windows-x64.zip"
if (Test-Path -LiteralPath $zipPath) { Remove-Item -LiteralPath $zipPath -Force }
$zipped = $false
try {
    Compress-Archive -Path (Join-Path $distPortable "*") -DestinationPath $zipPath -CompressionLevel Optimal -ErrorAction Stop
    $zipped = $true
} catch {
    Write-Warning "Compress-Archive 失败（$($_.Exception.Message)），改用系统 tar.exe 生成 zip。"
    if (Test-Path -LiteralPath $zipPath) { Remove-Item -LiteralPath $zipPath -Force }
}
if (-not $zipped) {
    $tar = Get-Command tar.exe -ErrorAction SilentlyContinue
    if (-not $tar) { throw "无法生成便携 zip：Compress-Archive 与 tar.exe 均不可用。" }
    & $tar.Source -a -c -f $zipPath -C $distPortable .
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $zipPath)) { throw "tar.exe 生成 zip 失败 ($LASTEXITCODE)" }
}

$installer = Get-ChildItem -LiteralPath (Join-Path $releaseDir "bundle\nsis") -Filter "*.exe" -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
if ($bundleOk -and $installer) {
    Copy-Item -LiteralPath $installer.FullName -Destination (Join-Path $DistDir $installer.Name) -Force
    Write-Host "安装包: $($installer.Name) ($($installer.Length) bytes)"
} else {
    Write-Warning "未生成 NSIS 安装包（bundleOk=$bundleOk）；仅交付便携版。"
}

# 4) 附带脚本与文档
Copy-Item -LiteralPath (Join-Path $DesktopDir "examples\clash-verge-extension.js") -Destination (Join-Path $DistDir "clash-verge-extension.js") -Force
Copy-Item -LiteralPath (Join-Path $DesktopDir "examples\clash-listeners.yaml") -Destination (Join-Path $DistDir "clash-listeners.yaml") -Force
foreach ($doc in @("README.md", "CHANGELOG.md")) {
    $srcDoc = Join-Path $DesktopDir "..\$doc"
    if (Test-Path -LiteralPath $srcDoc) { Copy-Item -LiteralPath $srcDoc -Destination (Join-Path $DistDir $doc) -Force }
}

Write-Host "`n产物已收集到 $DistDir ："
Get-ChildItem -LiteralPath $DistDir | ForEach-Object {
    if ($_.PSIsContainer) {
        Write-Host ("  {0}\  ({1} 个文件)" -f $_.Name, (Get-ChildItem -LiteralPath $_.FullName -File | Measure-Object).Count)
    } else {
        Write-Host ("  {0}  {1:N1} MB" -f $_.Name, ($_.Length / 1MB))
    }
}