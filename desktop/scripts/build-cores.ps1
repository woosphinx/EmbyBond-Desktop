#Requires -Version 7.0
<#
.SYNOPSIS
    按 cores.lock 准备并构建 EmbyBond / EBCache Windows x64 侧车核心，同时生成 build-info.json。

.DESCRIPTION
    1. 调用 prepare-cores.ps1：严格按 cores.lock 的完整 Commit 准备源码（项目内缓存，支持复用与 -Offline），
       校验版本与协议声明、校验补丁 SHA-256 并应用补丁。
    2. 用 Go 编译（CGO_ENABLED=0, GOOS=windows, GOARCH=amd64）到 src-tauri\binaries，
       按 Rust host triple 命名 sidecar；EmbyBond 通过 -ldflags 注入锁定 Commit。
    3. 生成 desktop\build-info.json，记录 Desktop/核心/协议/补丁/工具链与实际二进制哈希。

    正式构建不带 -Dev* 参数，只使用锁定的核心提交。传入 -DevEmbyBondSrc / -DevEBCacheSrc
    （兼容旧参数名 -EmbyBondSrc / -EBCacheSrc）时使用本地核心源码并标记为 development 构建。

.EXAMPLE
    pwsh -File .\scripts\build-cores.ps1
    pwsh -File .\scripts\build-cores.ps1 -Offline
    pwsh -File .\scripts\build-cores.ps1 -DevEmbyBondSrc D:\src\EmbyBond -DevEBCacheSrc D:\src\EBCache
#>
param(
    [string]$LockFile = "",
    [string]$WorkDir = "",
    [string]$CacheDir = "",
    [string]$GitExe = "",
    [Alias("EmbyBondSrc")]
    [string]$DevEmbyBondSrc = "",
    [Alias("EBCacheSrc")]
    [string]$DevEBCacheSrc = "",
    [string]$GoExe = "",
    [string]$BinariesDir = "",
    [switch]$Offline,
    [switch]$KeepWorkDir
)

$ErrorActionPreference = "Stop"
$sw = [System.Diagnostics.Stopwatch]::StartNew()
$DesktopDir = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
if (-not $WorkDir) { $WorkDir = Join-Path $DesktopDir "build\cores-src" }
if (-not $BinariesDir) { $BinariesDir = Join-Path $DesktopDir "src-tauri\binaries" }
$PrepareScript = Join-Path $PSScriptRoot "prepare-cores.ps1"

function Resolve-Tool {
    param([string]$Hint, [string]$EnvName, [string[]]$Candidates, [string]$CommandName, [string]$ErrorMessage)
    $list = @()
    if ($Hint) { $list += $Hint }
    if ($EnvName -and (Get-Item -Path "Env:$EnvName" -ErrorAction SilentlyContinue)) { $list += (Get-Item -Path "Env:$EnvName").Value }
    $cmd = Get-Command $CommandName -ErrorAction SilentlyContinue
    if ($cmd) { $list += $cmd.Source }
    $list += $Candidates
    foreach ($c in $list) {
        if ($c -and (Test-Path -LiteralPath $c)) { return (Resolve-Path -LiteralPath $c).Path }
    }
    throw $ErrorMessage
}

$localTools = if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA "EmbyBondBuildTools" } else { "" }
$goCandidates = @()
if ($localTools) { $goCandidates += (Join-Path $localTools "go-sdk\go\bin\go.exe") }
$goCandidates += "C:\Program Files\Go\bin\go.exe"
$go = Resolve-Tool -Hint $GoExe -EnvName "EMBYBOND_GO" -Candidates $goCandidates -CommandName "go.exe" -ErrorMessage "找不到 go.exe。请安装 Go 1.23+，或通过 -GoExe / 环境变量 EMBYBOND_GO 指定路径。"
$goRoot = Split-Path (Split-Path $go -Parent) -Parent

$gitCandidates = @()
if ($localTools) { $gitCandidates += (Join-Path $localTools "mingit\cmd\git.exe") }
$gitCandidates += "C:\Program Files\Git\cmd\git.exe"
$git = Resolve-Tool -Hint $GitExe -EnvName "EMBYBOND_GIT" -Candidates $gitCandidates -CommandName "git.exe" -ErrorMessage "找不到 git.exe。请安装 Git for Windows，或通过 -GitExe / 环境变量 EMBYBOND_GIT 指定路径。"

$cargoCandidates = @()
$rustcCandidates = @()
if ($env:USERPROFILE) {
    $cargoCandidates += (Join-Path $env:USERPROFILE ".cargo\bin\cargo.exe")
    $rustcCandidates += (Join-Path $env:USERPROFILE ".cargo\bin\rustc.exe")
}
$cargo = Resolve-Tool -Hint "" -EnvName "EMBYBOND_CARGO" -Candidates $cargoCandidates -CommandName "cargo.exe" -ErrorMessage "找不到 cargo.exe。请安装 Rust 工具链或加入 PATH。"
$rustc = Resolve-Tool -Hint "" -EnvName "EMBYBOND_RUSTC" -Candidates $rustcCandidates -CommandName "rustc.exe" -ErrorMessage "找不到 rustc.exe。请安装 Rust 工具链或加入 PATH。"

# GNU 工具链的 bin 目录（含 windres 等）加入 PATH，便于本机 Tauri/Go 构建。
$triple = "x86_64-pc-windows-gnu"
try {
    $rustcInfo = & $rustc -vV 2>$null
    foreach ($line in $rustcInfo) {
        if ($line -match '^host:\s*(\S+)') { $triple = $Matches[1]; break }
    }
} catch { }
$gnuBin = Join-Path (Split-Path $rustc -Parent) "..\lib\rustlib\$triple\bin"
if ($triple -eq "x86_64-pc-windows-gnu") {
    $gnuBinCandidates = @(
        (Join-Path (Split-Path $rustc -Parent) "..\lib\rustlib\$triple\bin"),
        (Join-Path $env:USERPROFILE ".rustup\toolchains\stable-$triple\bin")
    )
    foreach ($d in $gnuBinCandidates) {
        if ($d -and (Test-Path -LiteralPath $d)) {
            $full = (Resolve-Path -LiteralPath $d).Path
            if ($env:Path -notlike "*$full*") { $env:Path = "$full;$env:Path" }
            break
        }
    }
}

$nodeExe = ""
try {
    $nodeCandidates = @()
    $sandboxBases = if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA "Doubao\User Data\sandbox_runtime\bases" } else { "" }
    if ($sandboxBases -and (Test-Path -LiteralPath $sandboxBases)) {
        $nodeCandidates += @(Get-ChildItem -Path (Join-Path $sandboxBases "*\node\node.exe") -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1 -ExpandProperty FullName)
    }
    $nodeExe = Resolve-Tool -Hint "" -EnvName "EMBYBOND_NODE" -Candidates $nodeCandidates -CommandName "node.exe" -ErrorMessage "node 未找到"
} catch { $nodeExe = "" }

function Get-ToolVersion {
    param([string]$Exe, [string]$Fallback = "unknown")
    if (-not $Exe -or -not (Test-Path -LiteralPath $Exe)) { return $Fallback }
    try {
        if ([System.IO.Path]::GetFileNameWithoutExtension($Exe) -ieq "go") {
            $line = & $Exe version 2>$null | Select-Object -First 1
        } else {
            $line = & $Exe --version 2>$null | Select-Object -First 1
        }
        if ($line) { return ("$line").Trim() }
    } catch { }
    return $Fallback
}

Write-Host "== build-cores =="
Write-Host "Go:     $go"
Write-Host "GOROOT: $goRoot"
Write-Host "Git:    $git"
Write-Host "Triple: $triple"

$prepareArgs = @{
    LockFile = $LockFile
    WorkDir = $WorkDir
    CacheDir = $CacheDir
    GitExe = $git
    DevEmbyBondSrc = $DevEmbyBondSrc
    DevEBCacheSrc = $DevEBCacheSrc
}
if ($Offline) { $prepareArgs.Offline = $true }
$prepared = & $PrepareScript @prepareArgs
if (-not $prepared) { throw "prepare-cores.ps1 未返回结果" }

if (-not (Test-Path -LiteralPath $BinariesDir)) { New-Item -ItemType Directory -Force -Path $BinariesDir | Out-Null }
$env:GOROOT = $goRoot
$env:GOOS = "windows"
$env:GOARCH = "amd64"
$env:CGO_ENABLED = "0"
$env:GOTOOLCHAIN = "local"
$env:GOFLAGS = "-trimpath"
$goBinDir = Split-Path $go -Parent
$env:Path = "$goBinDir;$env:Path"

Write-Host "`n[build] 编译 Windows x64 核心（CGO_ENABLED=0）"
$buildResults = @{}
foreach ($name in @("embybond", "ebcache")) {
    $core = $prepared.cores.$name
    $outName = "$name-$triple.exe"
    $outPath = Join-Path $BinariesDir $outName
    $ldflags = "-s -w"
    $injectedCommit = $false
    if ($name -eq "embybond") {
        # 固定注入锁定 Commit（开发构建注入实际 HEAD，未跟踪文件不影响提交号）。
        $ldflags += " -X embybond/internal/version.Commit=$($core.commit)"
        $injectedCommit = $true
    }
    Write-Host "  go build $($core.package) -> $outName"
    Push-Location -LiteralPath $core.workDir
    try {
        & $go build -trimpath -ldflags $ldflags -o $outPath $core.package
        if ($LASTEXITCODE -ne 0) { throw "go build 失败: $name (退出码 $LASTEXITCODE)" }
    } finally {
        Pop-Location
    }
    $hash = (Get-FileHash -LiteralPath $outPath -Algorithm SHA256).Hash.ToLower()
    $len = (Get-Item -LiteralPath $outPath).Length
    Write-Host "    $outName  $len bytes  sha256=$hash"
    $relBin = ([System.IO.Path]::GetRelativePath($DesktopDir, $outPath)) -replace '\\', '/'
    $buildResults[$name] = [ordered]@{
        file = $relBin
        bytes = [long]$len
        sha256 = $hash
        ldflagsCommitInjected = $injectedCommit
    }
}

$tauriCliVersion = "unknown"
$tauriCliPkg = Join-Path $DesktopDir "node_modules\@tauri-apps\cli\package.json"
if (Test-Path -LiteralPath $tauriCliPkg) {
    try { $tauriCliVersion = (Get-Content -LiteralPath $tauriCliPkg -Raw -Encoding UTF8 | ConvertFrom-Json).version } catch { }
}

$pkg = Get-Content -LiteralPath (Join-Path $DesktopDir "package.json") -Raw -Encoding UTF8 | ConvertFrom-Json
$builtAt = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
$coreInfo = [ordered]@{}
foreach ($name in @("embybond", "ebcache")) {
    $c = $prepared.cores.$name
    $coreInfo[$name] = [ordered]@{
        version = $c.version
        lockedVersion = $c.lockedVersion
        repo = $c.repo
        commit = $c.commit
        lockedCommit = $c.lockedCommit
        source = $c.source
        dirty = [bool]$c.dirty
        lockMatch = [bool]$c.lockMatch
        protocolRange = $c.protocolRange
        patches = @($c.patches)
        binary = $buildResults[$name]
    }
}
$p = $prepared.protocol
$buildInfo = [ordered]@{
    schemaVersion = 1
    buildType = $prepared.buildType
    builtAt = $builtAt
    desktop = [ordered]@{
        version = [string]$pkg.version
        productName = "EmbyBond Desktop"
    }
    protocol = [ordered]@{
        name = $p.name
        version = $p.version
        supportedRange = $p.supportedRange
        authorityRepo = $p.authorityRepo
        authorityPath = $p.authorityPath
        status = $p.status
        formalDocPresent = [bool]$p.formalDocPresent
        note = $p.note
    }
    cores = $coreInfo
    patches = @($prepared.patches)
    toolchain = [ordered]@{
        go = (Get-ToolVersion -Exe $go)
        goos = "windows"
        goarch = "amd64"
        cgoEnabled = "0"
        goBuildFlags = 'CGO_ENABLED=0 GOOS=windows GOARCH=amd64 -trimpath -ldflags "-s -w"; EmbyBond 注入 -X embybond/internal/version.Commit=<commit>'
        rustc = (Get-ToolVersion -Exe $rustc)
        cargo = (Get-ToolVersion -Exe $cargo)
        git = (Get-ToolVersion -Exe $git -Fallback "unknown")
        node = (Get-ToolVersion -Exe $nodeExe)
        tauriCli = $tauriCliVersion
        hostTriple = $triple
        powershell = $PSVersionTable.PSVersion.ToString()
    }
    timings = [ordered]@{
        coreBuildSeconds = [math]::Round($sw.Elapsed.TotalSeconds, 2)
    }
}

$buildInfoPath = Join-Path $DesktopDir "build-info.json"
$json = $buildInfo | ConvertTo-Json -Depth 12
[System.IO.File]::WriteAllText($buildInfoPath, $json + "`n", [System.Text.UTF8Encoding]::new($false))
Write-Host "`n已生成构建清单: $buildInfoPath（buildType=$($buildInfo.buildType)）"

if (-not $KeepWorkDir) {
    # 默认保留 build\cores-src 便于核对；prepare-cores 每次都会从缓存/开发源重建该目录。
}
Write-Host "完成。核心产物位于 $BinariesDir，耗时 $([math]::Round($sw.Elapsed.TotalSeconds, 2)) 秒"