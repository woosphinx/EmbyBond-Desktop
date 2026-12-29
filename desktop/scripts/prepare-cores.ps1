#Requires -Version 7.0
<#
.SYNOPSIS
    依据 cores.lock 准备 EmbyBond / EBCache 核心源码：拉取锁定提交、校验版本/协议/补丁并应用补丁。

.DESCRIPTION
    - 正式构建：只从 cores.lock 的完整 Git Commit SHA 拉取源码到项目内缓存目录
      desktop\build\core-cache\<core>\<commit>\，校验工作树干净后复制到 desktop\build\cores-src。
    - 已有正确缓存时直接复用，不访问网络；配合 -Offline 可完全离线准备。
    - 显式指定 -DevEmbyBondSrc / -DevEBCacheSrc 时从本地开发目录复制，
      返回结果 BuildType=development；不会修改或清理本地开发目录。
    - 校验失败（lockVersion、Desktop 版本、Commit 格式、核心版本、协议声明、补丁 SHA-256）
      一律抛出明确错误，不静默继续。

.OUTPUTS
    PSCustomObject：供 build-cores.ps1 生成 build-info.json。
#>
param(
    [string]$LockFile = "",
    [string]$WorkDir = "",
    [string]$CacheDir = "",
    [string]$GitExe = "",
    [string]$DevEmbyBondSrc = "",
    [string]$DevEBCacheSrc = "",
    [switch]$Offline
)

$ErrorActionPreference = "Stop"
$DesktopDir = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
if (-not $LockFile) { $LockFile = Join-Path $DesktopDir "cores.lock" }
if (-not $WorkDir) { $WorkDir = Join-Path $DesktopDir "build\cores-src" }
if (-not $CacheDir) { $CacheDir = Join-Path $DesktopDir "build\core-cache" }
$PatchesDir = Join-Path $DesktopDir "patches"

function Resolve-Git {
    param([string]$Hint)
    $candidates = @()
    if ($Hint) { $candidates += $Hint }
    if ($env:EMBYBOND_GIT) { $candidates += $env:EMBYBOND_GIT }
    $cmd = Get-Command git.exe -ErrorAction SilentlyContinue
    if ($cmd) { $candidates += $cmd.Source }
    if ($env:LOCALAPPDATA) { $candidates += (Join-Path $env:LOCALAPPDATA "EmbyBondBuildTools\mingit\cmd\git.exe") }
    $candidates += "C:\Program Files\Git\cmd\git.exe"
    foreach ($c in $candidates) {
        if ($c -and (Test-Path -LiteralPath $c)) { return (Resolve-Path -LiteralPath $c).Path }
    }
    throw "找不到 git.exe。请安装 Git for Windows 或用 -GitExe / 环境变量 EMBYBOND_GIT 指定路径。"
}

function Invoke-Git {
    param([string]$Git, [string]$Repo, [string[]]$GitArgs, [switch]$AllowFail)
    $out = & $Git -C $Repo @GitArgs 2>&1
    $code = $LASTEXITCODE
    if ($code -ne 0 -and -not $AllowFail) {
        $text = (@($out) | ForEach-Object { "$_" }) -join "`n"
        throw "git $($GitArgs -join ' ') 失败（退出码 $code）：$text"
    }
    return @{ Code = $code; Output = @($out) }
}

function Get-GitHead {
    param([string]$Git, [string]$Repo)
    $r = Invoke-Git -Git $Git -Repo $Repo -GitArgs @("rev-parse", "HEAD") -AllowFail
    if ($r.Code -ne 0 -or -not $r.Output.Count) { return "" }
    return (($r.Output | Select-Object -First 1) -as [string]).Trim()
}

function Get-GitDirty {
    param([string]$Git, [string]$Repo)
    $r = Invoke-Git -Git $Git -Repo $Repo -GitArgs @("status", "--porcelain", "--untracked-files=no") -AllowFail
    if ($r.Code -ne 0) { return $null }
    return (@($r.Output | Where-Object { "$_".Trim() -ne "" }).Count -gt 0)
}

function Get-CoreSourceFromCache {
    param([string]$Git, [string]$Name, [string]$Repo, [string]$Commit, [string]$CacheRoot, [switch]$OfflineOnly)
    $coreCache = Join-Path $CacheRoot $Name
    $dir = Join-Path $coreCache $Commit
    $valid = $false
    if (Test-Path -LiteralPath (Join-Path $dir ".git")) {
        $head = Get-GitHead -Git $Git -Repo $dir
        if ($head -eq $Commit) {
            $dirty = Get-GitDirty -Git $Git -Repo $dir
            if ($dirty -eq $false) { $valid = $true }
        }
    }
    if ($valid) {
        Write-Host "  复用缓存源码 $Name@$($Commit.Substring(0,12))：$dir"
        return $dir
    }
    if ($OfflineOnly) {
        throw "离线构建失败：缓存中没有干净且提交匹配的 $Name 源码（需要 $Commit）。请先联网执行 prepare-cores.ps1 / build-cores.ps1 准备依赖。"
    }
    if (Test-Path -LiteralPath $dir) {
        # 该目录位于 Desktop 自有的 build 缓存内，可安全重建；不会触碰用户核心开发目录。
        Remove-Item -LiteralPath $dir -Recurse -Force
    }
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    Invoke-Git -Git $Git -Repo $dir -GitArgs @("init", "-q") | Out-Null
    Invoke-Git -Git $Git -Repo $dir -GitArgs @("remote", "add", "origin", $Repo) | Out-Null
    Invoke-Git -Git $Git -Repo $dir -GitArgs @("config", "core.autocrlf", "false") | Out-Null
    Write-Host "  拉取 $Name@$($Commit.Substring(0,12)) <- $Repo"
    try {
        Invoke-Git -Git $Git -Repo $dir -GitArgs @("fetch", "--depth", "1", "origin", $Commit) | Out-Null
    } catch {
        throw "无法从 $Repo 拉取锁定 Commit $Commit：$($_.Exception.Message)"
    }
    Invoke-Git -Git $Git -Repo $dir -GitArgs @("checkout", "-q", "--detach", "FETCH_HEAD") | Out-Null
    $head = Get-GitHead -Git $Git -Repo $dir
    if ($head -ne $Commit) {
        throw "$Name 源码 Commit 校验失败：期望 $Commit，实际 $head"
    }
    $dirty = Get-GitDirty -Git $Git -Repo $dir
    if ($dirty) { throw "$Name 缓存源码存在未提交修改：$dir" }
    return $dir
}

function Copy-Tree {
    param([string]$Src, [string]$Dst)
    if (-not (Test-Path -LiteralPath $Src)) { throw "源目录不存在: $Src" }
    if (Test-Path -LiteralPath $Dst) { Remove-Item -LiteralPath $Dst -Recurse -Force }
    New-Item -ItemType Directory -Force -Path $Dst | Out-Null
    $excludes = @(
        ".git", ".github", ".work", ".verification", "node_modules", "dist", "build", "target",
        "android", "ios", "mobile", "webui", "docs",
        "Next version upgrade instructions", "蘑菇emby 配置"
    )
    $rcArgs = @($Src, $Dst, "/E", "/NFL", "/NDL", "/NJH", "/NJS", "/NP", "/XD") + $excludes
    & robocopy @rcArgs | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "robocopy 失败 ($LASTEXITCODE): $Src -> $Dst" }
}

# 统一 diff 应用器：支持多文件、新增文件(/dev/null)、上下文/增/删行。返回应用的文件数。
function Apply-UnifiedPatch {
    param([string]$Root, [string]$PatchPath)
    if (-not (Test-Path -LiteralPath $PatchPath)) { throw "补丁不存在: $PatchPath" }
    $lines = [System.IO.File]::ReadAllLines($PatchPath, [System.Text.Encoding]::UTF8)
    $i = 0
    $files = 0
    while ($i -lt $lines.Count) {
        $line = $lines[$i]
        if (-not $line.StartsWith("--- ")) { $i++; continue }
        if ($i + 1 -ge $lines.Count -or -not $lines[$i + 1].StartsWith("+++ ")) { throw "补丁格式错误（缺少 +++ 头）: $PatchPath" }
        $minus = $line.Substring(4).Trim()
        $plus = $lines[$i + 1].Substring(4).Trim()
        $i += 2
        $rel = if ($plus -like "b/*") { $plus.Substring(2) } else { $minus.Substring(2) }
        if ($rel -match '(^|/)\.\.(/|$)' -or [System.IO.Path]::IsPathRooted($rel)) { throw "补丁路径不安全: $rel" }
        $target = Join-Path $Root ($rel -replace '/', '\')
        $isNew = ($minus -eq "/dev/null")
        $exists = Test-Path -LiteralPath $target
        if (-not $isNew -and -not $exists) { throw "补丁目标文件不存在: $rel" }
        $orig = if ($isNew -or -not $exists) { @() } else { [System.IO.File]::ReadAllLines($target, [System.Text.Encoding]::UTF8) }
        $out = [System.Collections.Generic.List[string]]::new()
        $cursor = 0
        $mismatch = $null
        while ($i -lt $lines.Count -and $lines[$i].StartsWith("@@")) {
            if (-not ($lines[$i] -match '^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@')) { throw "补丁块头格式错误: $($lines[$i])" }
            $oldStart = [int]$Matches[1]
            $oldCount = if ($Matches[2] -ne $null -and $Matches[2] -ne "") { [int]$Matches[2] } else { 1 }
            $i++
            $hunkStart = if ($oldCount -eq 0 -and $oldStart -eq 0) { 0 } elseif ($oldCount -eq 0) { $oldStart } else { $oldStart - 1 }
            if ($hunkStart -lt $cursor) { throw "补丁块顺序异常: $rel" }
            while ($cursor -lt $hunkStart) { $out.Add($orig[$cursor]); $cursor++ }
            while ($i -lt $lines.Count -and -not $lines[$i].StartsWith("@@") -and -not $lines[$i].StartsWith("--- ")) {
                $hl = $lines[$i]
                if ($hl.StartsWith("\")) { $i++; continue }
                if ($hl.Length -eq 0) { $hl = " " }
                $tag = $hl.Substring(0, 1)
                $text = $hl.Substring(1)
                if ($tag -eq " ") {
                    if ($cursor -ge $orig.Count -or $orig[$cursor] -ne $text) { $mismatch = "上下文不匹配 $rel 第 $($cursor + 1) 行: 期望 [$text]"; break }
                    $out.Add($text); $cursor++
                } elseif ($tag -eq "-") {
                    if ($cursor -ge $orig.Count -or $orig[$cursor] -ne $text) { $mismatch = "删除行不匹配 $rel 第 $($cursor + 1) 行: 期望 [$text]"; break }
                    $cursor++
                } elseif ($tag -eq "+") {
                    $out.Add($text)
                } else {
                    $mismatch = "无法识别的补丁行: $hl"
                }
                if ($mismatch) { break }
                $i++
            }
            if ($mismatch) { break }
        }
        if ($mismatch) { throw "补丁应用失败（源码版本可能已变化）: $mismatch" }
        while ($cursor -lt $orig.Count) { $out.Add($orig[$cursor]); $cursor++ }
        $dir = Split-Path $target -Parent
        if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
        $text = ($out -join "`n") + "`n"
        [System.IO.File]::WriteAllText($target, $text, [System.Text.UTF8Encoding]::new($false))
        $files++
    }
    return $files
}

function Read-CoreVersion {
    param([string]$Root, [string]$CoreName, [string]$VersionSource)
    $path = Join-Path $Root ($VersionSource -replace '/', '\')
    if (-not (Test-Path -LiteralPath $path)) { throw "$CoreName 版本源文件不存在: $VersionSource" }
    $text = Get-Content -LiteralPath $path -Raw -Encoding UTF8
    if ($CoreName -eq "embybond") {
        $m = [regex]::Match($text, '(?m)^\s*Version\s*=\s*"([^"]+)"')
        if ($m.Success) { return $m.Groups[1].Value }
    } else {
        $m = [regex]::Match($text, '(?m)^const\s+version\s*=\s*"([^"]+)"')
        if ($m.Success) { return $m.Groups[1].Value }
    }
    throw "无法从 $VersionSource 解析 $CoreName 核心版本号"
}

function Assert-RelativePath {
    param([string]$Value, [string]$Field)
    if (-not $Value -or $Value -match '(^|[\\/])\.\.([\\/]|$)' -or [System.IO.Path]::IsPathRooted($Value)) {
        throw "cores.lock 字段 $Field 必须是项目相对路径: [$Value]"
    }
}

# ------------------------------------------------------------------ 读取并校验 cores.lock
if (-not (Test-Path -LiteralPath $LockFile)) { throw "找不到锁文件: $LockFile" }
$lock = Get-Content -LiteralPath $LockFile -Raw -Encoding UTF8 | ConvertFrom-Json
if ($null -eq $lock) { throw "cores.lock 无法解析" }
if ($lock.lockVersion -ne 2) { throw "不支持的 cores.lock 格式版本: $($lock.lockVersion)（需要 lockVersion=2）" }

$pkgPath = Join-Path $DesktopDir "package.json"
$pkg = Get-Content -LiteralPath $pkgPath -Raw -Encoding UTF8 | ConvertFrom-Json
if ([string]$lock.desktopVersion -ne [string]$pkg.version) {
    throw "Desktop 版本不一致：cores.lock desktopVersion=$($lock.desktopVersion)，desktop/package.json version=$($pkg.version)"
}
$tauriConfPath = Join-Path $DesktopDir "src-tauri\tauri.conf.json"
$tauriConf = Get-Content -LiteralPath $tauriConfPath -Raw -Encoding UTF8 | ConvertFrom-Json
if ([string]$lock.desktopVersion -ne [string]$tauriConf.version) {
    throw "Desktop 版本不一致：cores.lock desktopVersion=$($lock.desktopVersion)，tauri.conf.json version=$($tauriConf.version)"
}

$proto = $lock.protocol
if (-not $proto -or -not $proto.name -or -not $proto.supportedRange) { throw "cores.lock 缺少 protocol.name / protocol.supportedRange" }
if ([string]$proto.status -notin @("pending-upstream", "merged-upstream")) {
    throw "cores.lock protocol.status 无效: [$($proto.status)]（允许 pending-upstream / merged-upstream）"
}
Assert-RelativePath -Value ([string]$proto.authority.path) -Field "protocol.authority.path"
$authorityRepo = [string]$proto.authority.repo
if (-not $authorityRepo) { throw "cores.lock 缺少 protocol.authority.repo" }
$supportedRange = ([string]$proto.supportedRange).Trim()

$coreNames = @("embybond", "ebcache")
$coreSpecs = @{}
foreach ($name in $coreNames) {
    $spec = $lock.cores.$name
    if (-not $spec) { throw "cores.lock 缺少核心定义: $name" }
    $repo = [string]$spec.repo
    if ($repo -notmatch '^https://github\.com/[^/\s]+/[^/\s]+(\.git)?$') { throw "$name repo 不是受支持的 GitHub HTTPS 地址: $repo" }
    $commit = [string]$spec.commit
    if ($commit -notmatch '^[0-9a-f]{40}$') { throw "$name commit 必须是完整 40 位小写 Git Commit SHA，实际: [$commit]" }
    $ver = [string]$spec.coreVersion
    if ($ver -notmatch '^\d+\.\d+\.\d+$') { throw "$name coreVersion 格式无效: [$ver]" }
    Assert-RelativePath -Value ([string]$spec.versionSource) -Field "$name.versionSource"
    Assert-RelativePath -Value ([string]$spec.entry) -Field "$name.entry"
    if (-not [string]$spec.package) { throw "$name 缺少 package（go build 包路径）" }
    $coreRange = ([string]$spec.protocolRange).Trim()
    if (-not $coreRange) { throw "$name 缺少 protocolRange 协议声明" }
    if ($coreRange -ne $supportedRange) {
        throw "协同协议声明不一致：$name 声明 [$coreRange]，cores.lock protocol.supportedRange 为 [$supportedRange]"
    }
    if (-not $spec.patches -or @($spec.patches).Count -eq 0) { throw "$name 未声明任何补丁（如确无需补丁请显式写 patches: [] 并更新脚本）" }
    $coreSpecs[$name] = $spec
}
if ($authorityRepo -ne [string]$coreSpecs["embybond"].repo) {
    throw "协议权威仓库与 EmbyBond 核心仓库不一致：$authorityRepo vs $($coreSpecs['embybond'].repo)"
}

# 补丁登记检查：patches 目录中的 .patch 必须全部在锁文件中登记，防止未校验补丁混入正式构建。
$registered = @{}
foreach ($name in $coreNames) {
    foreach ($p in @($coreSpecs[$name].patches)) {
        $pp = ([string]$p.path) -replace '\\', '/'
        Assert-RelativePath -Value $pp -Field "$name.patch.path"
        if ($pp -notmatch '^patches/[^/]+\.patch$') { throw "$name 补丁路径必须位于 patches/ 下: $pp" }
        if ($registered.ContainsKey($pp)) { throw "补丁在 cores.lock 中重复登记: $pp" }
        $registered[$pp] = $true
        if ([string]$p.sha256 -notmatch '^[0-9a-f]{64}$') { throw "$name 补丁 $pp 的 sha256 必须是 64 位小写十六进制" }
    }
}
foreach ($file in Get-ChildItem -LiteralPath $PatchesDir -Filter "*.patch" -File -ErrorAction SilentlyContinue) {
    $rel = "patches/$($file.Name)"
    if (-not $registered.ContainsKey($rel)) { throw "发现未在 cores.lock 登记的补丁文件: $rel（请登记校验值或移除）" }
}

$git = Resolve-Git -Hint $GitExe
$anyDev = [bool]$DevEmbyBondSrc -or [bool]$DevEBCacheSrc
$buildType = if ($anyDev) { "development" } else { "official" }

Write-Host "== prepare-cores ($buildType) =="
Write-Host "  lock:  $LockFile"
Write-Host "  work:  $WorkDir"
Write-Host "  cache: $CacheDir"
Write-Host "  git:   $git"

if (Test-Path -LiteralPath $WorkDir) { Remove-Item -LiteralPath $WorkDir -Recurse -Force }
New-Item -ItemType Directory -Force -Path $WorkDir | Out-Null

$coreResults = [ordered]@{}
$patchResults = New-Object System.Collections.Generic.List[object]
$formalDocPresent = $false

foreach ($name in $coreNames) {
    $spec = $coreSpecs[$name]
    $devSrc = if ($name -eq "embybond") { $DevEmbyBondSrc } else { $DevEBCacheSrc }
    $displayName = if ($name -eq "embybond") { "EmbyBond" } else { "EBCache" }
    $sourceType = "locked"
    $sourceRoot = ""
    $actualCommit = [string]$spec.commit
    $dirty = $false
    $lockMatch = $true

    if ($devSrc) {
        $sourceType = "local-dev"
        $sourceRoot = (Resolve-Path -LiteralPath $devSrc).Path
        if (-not (Test-Path -LiteralPath (Join-Path $sourceRoot "go.mod"))) {
            throw "开发源码目录不像 Go 仓库（缺少 go.mod）: $sourceRoot"
        }
        $h = Get-GitHead -Git $git -Repo $sourceRoot
        $actualCommit = if ($h) { $h } else { "unknown" }
        $d = Get-GitDirty -Git $git -Repo $sourceRoot
        $dirty = if ($null -eq $d) { $true } else { [bool]$d }
        Write-Host "[$displayName] 开发模式本地源码: $sourceRoot（HEAD=$actualCommit dirty=$dirty）"
        if ($actualCommit -ne [string]$spec.commit) { $lockMatch = $false }
    } else {
        $sourceRoot = Get-CoreSourceFromCache -Git $git -Name $name -Repo ([string]$spec.repo) -Commit ([string]$spec.commit) -CacheRoot $CacheDir -OfflineOnly:$Offline
        Write-Host "[$displayName] 锁定提交 $($spec.commit.Substring(0,12)) 校验通过"
    }

    if ($name -eq "embybond") {
        $docPath = Join-Path $sourceRoot (([string]$proto.authority.path) -replace '/', '\')
        $formalDocPresent = Test-Path -LiteralPath $docPath
        if ([string]$proto.status -eq "merged-upstream" -and -not $formalDocPresent) {
            throw "协议状态为 merged-upstream，但 EmbyBond 源码中不存在权威协议文档: $($proto.authority.path)"
        }
    }

    $dst = Join-Path $WorkDir $displayName
    Copy-Tree -Src $sourceRoot -Dst $dst

    $actualVersion = Read-CoreVersion -Root $dst -CoreName $name -VersionSource ([string]$spec.versionSource)
    if ($actualVersion -ne [string]$spec.coreVersion) {
        if ($sourceType -eq "locked") {
            throw "$displayName 核心版本与 cores.lock 不一致：源码实际 $actualVersion，锁定 $($spec.coreVersion)（commit $($spec.commit)）"
        }
        Write-Warning "$displayName 开发源码版本 $actualVersion 与 cores.lock $($spec.coreVersion) 不一致（已标记 development 构建）"
        $lockMatch = $false
    }

    Write-Host "[$displayName] 应用补丁并校验 SHA-256"
    $appliedPatches = New-Object System.Collections.Generic.List[object]
    foreach ($p in @($spec.patches)) {
        $relPath = ([string]$p.path) -replace '\\', '/'
        $patchFull = Join-Path $DesktopDir ($relPath -replace '/', '\')
        if (-not (Test-Path -LiteralPath $patchFull)) { throw "补丁文件不存在: $relPath" }
        $sha = (Get-FileHash -LiteralPath $patchFull -Algorithm SHA256).Hash.ToLower()
        if ($sha -ne ([string]$p.sha256).ToLower()) {
            throw "补丁校验失败 $relPath：cores.lock 记录 $($p.sha256)，实际 $sha"
        }
        $count = Apply-UnifiedPatch -Root $dst -PatchPath $patchFull
        Write-Host "  已应用 $relPath（$count 个文件，sha256=$($sha.Substring(0,12))…）"
        $rec = [ordered]@{
            core = $name
            path = $relPath
            sha256 = $sha
            required = [bool]$p.required
            applied = $true
            filesTouched = $count
            category = [string]$p.category
        }
        $appliedPatches.Add($rec)
        $patchResults.Add($rec)
    }

    $entryPath = Join-Path $dst (([string]$spec.entry) -replace '/', '\')
    if (-not (Test-Path -LiteralPath $entryPath)) {
        throw "$displayName 应用补丁后仍缺少入口文件: $($spec.entry)"
    }

    $coreResults[$name] = [ordered]@{
        displayName = $displayName
        repo = [string]$spec.repo
        version = $actualVersion
        lockedVersion = [string]$spec.coreVersion
        commit = $actualCommit
        lockedCommit = [string]$spec.commit
        source = $sourceType
        dirty = $dirty
        lockMatch = $lockMatch
        protocolRange = [string]$spec.protocolRange
        entry = [string]$spec.entry
        package = [string]$spec.package
        workDir = $dst
        patches = $appliedPatches.ToArray()
    }
}

$result = [ordered]@{
    buildType = $buildType
    desktopVersion = [string]$lock.desktopVersion
    lockFile = $LockFile
    workDir = $WorkDir
    cacheDir = $CacheDir
    protocol = [ordered]@{
        name = [string]$proto.name
        version = [string]$proto.version
        supportedRange = $supportedRange
        authorityRepo = $authorityRepo
        authorityPath = [string]$proto.authority.path
        status = [string]$proto.status
        formalDocPresent = $formalDocPresent
        note = [string]$proto.note
    }
    cores = $coreResults
    patches = $patchResults.ToArray()
}
Write-Host "prepare-cores 完成：$buildType，补丁 $($patchResults.Count) 项，协议状态 $($proto.status)"
return [pscustomobject]$result