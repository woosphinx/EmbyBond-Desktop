# 新电脑构建说明与验证记录

本文面向拿到 Desktop 源码的新机器/新同事：不依赖任何开发者个人绝对路径，即可按 `cores.lock` 定位并构建两个权威核心。桌面项目根目录指本仓库根目录（包含 `README.md`、`desktop\`、`docs\`）。

## 1. 需要准备的工具

| 工具 | 要求 / 当前验证版本 | 检测方式（按优先级） |
| --- | --- | --- |
| PowerShell | 7.0+（当前 7.6.4） | 系统安装；所有构建脚本需 `pwsh` |
| Git for Windows | 2.x（当前 2.56.1.windows.2） | `-GitExe` → `EMBYBOND_GIT` → PATH `git.exe` → `%LOCALAPPDATA%\EmbyBondBuildTools\mingit\cmd\git.exe` → `C:\Program Files\Git\cmd\git.exe` |
| Go | 1.23+（当前 1.27.5 windows/amd64） | `-GoExe` → `EMBYBOND_GO` → PATH `go.exe` → `%LOCALAPPDATA%\EmbyBondBuildTools\go-sdk\go\bin\go.exe` → `C:\Program Files\Go\bin\go.exe` |
| Rust | stable（当前 rustc/cargo 1.100.1） | PATH → `%USERPROFILE%\.cargo\bin`（可用 `EMBYBOND_CARGO` / `EMBYBOND_RUSTC` 覆盖） |
| Rust host 工具链 | 默认验证为 `x86_64-pc-windows-gnu`；MSVC 工具链也可（脚本自动识别 host triple） | 若为 GNU triple，脚本会把工具链 `bin` 目录加入 `PATH` 以找到 `windres/ar/ld` 等；这些仅构建机需要，不随应用分发 |
| Node.js（可选） | 20+（当前 v22.23.2） | PATH → `EMBYBOND_NODE` → `%LOCALAPPDATA%\Doubao\User Data\sandbox_runtime\bases\*\node\node.exe`；仅用于调用 Tauri CLI。没有 Node 时可用 `build-desktop.ps1 -PortableOnly` 走 `cargo build --release` |
| Tauri CLI（Node 方式时） | `desktop\package.json` 声明的 `@tauri-apps/cli`（当前 2.13.1） | 在 `desktop\` 执行 `npm ci` 安装到 `desktop\node_modules` |
| Windows 构建环境 | WebView2 Runtime（运行目标机需要）、NSIS 打包由 Tauri CLI 提供 | 便携版可在 Windows 10/11 x64 直接运行 |

> 当前本机的 MinGit/Go 位于 `C:\Users\<用户名>\AppData\Local\EmbyBondBuildTools\...`，脚本只使用 `%LOCALAPPDATA%` 环境变量拼出该路径，**源码和锁文件中没有开发者用户名或绝对路径**。

## 2. 获取源码与首次构建

Desktop 独立仓库：<https://github.com/woosphinx/EmbyBond-Desktop>（`main` 分支）。本地构建步骤：

```powershell
cd "C:\path\to\EmbyBond Desktop"

git clone https://github.com/woosphinx/EmbyBond-Desktop.git "EmbyBond Desktop"
cd "EmbyBond Desktop"

# 1) 必选：准备核心源码、校验 cores.lock、应用并校验补丁、编译两个侧车、生成 build-info.json
pwsh -File .\desktop\scripts\build-cores.ps1

# 2) 可选：构建 Release + NSIS 安装包并收集到 desktop\dist
#    需要先在 desktop\ 执行 npm ci（或者已有 node_modules / Tauri CLI）；脚本会自动再次校验核心
pwsh -File .\desktop\scripts\build-desktop.ps1

# 仅便携版（不生成 NSIS，cargo build --release）
pwsh -File .\desktop\scripts\build-desktop.ps1 -PortableOnly
```

首次执行 `build-cores.ps1` 会自动：

1. 读取并校验 `desktop\cores.lock`（lockVersion=2、Desktop 版本与 `package.json`/`tauri.conf.json` 一致、两个核心仓库为 GitHub HTTPS、Commit 为完整 40 位 SHA、coreVersion 为 semver、两个核心及顶层协议声明一致、`patches\*.patch` 无未登记文件）；
2. 在项目自有缓存 `desktop\build\core-cache\<core>\<full-sha>\` 用 `git init` + `fetch --depth 1 origin <sha>` 拉取指定提交，校验 HEAD 等于锁定 SHA 且工作树干净；已存在正确缓存时直接复用；
3. 把缓存或显式开发源码复制到 `desktop\build\cores-src\<Core>`，从源码读取版本号并再次校验，按 `cores.lock` 校验补丁 SHA-256 后应用补丁；
4. 用 Go 编译两个 Windows x64 侧车到 `desktop\src-tauri\binaries\<name>-<host-triple>.exe`（`CGO_ENABLED=0 GOOS=windows GOARCH=amd64 -trimpath -ldflags "-s -w"`；EmbyBond 额外注入 `-X embybond/internal/version.Commit=<锁定commit>`）；
5. 生成 `desktop\build-info.json`，记录 Desktop 版本、构建类型（official/development）、两个核心版本/仓库/完整 Commit/源码状态、协同协议目标范围与 `pending-upstream` 状态、补丁 SHA-256、二进制 SHA-256、工具链版本与耗时。

`build-desktop.ps1` 每次都会先执行上述核心校验/构建，**不接受 `-SkipCores`**（避免正式包混入过期或本地未锁定的核心二进制）。Rust 端通过 `include_str!("../../build-info.json")` 嵌入该清单，在「诊断 → 核心服务与进程 → 构建信息」以及「设置 → 常规 → 核心版本」展示。

## 3. 离线构建

联网完成过一次正确缓存后：

```powershell
pwsh -File .\desktop\scripts\build-cores.ps1 -Offline
pwsh -File .\desktop\scripts\build-desktop.ps1 -Offline
```

- `-Offline` 下若 `desktop\build\core-cache\<core>\<sha>` 不存在、HEAD 不匹配或工作树不干净，会明确报错退出，不会联网也不会退回 `main`/分支。
- 不要把 `desktop\build\core-cache` 或 `desktop\build\cores-src` 中的源码当成开发目录修改；缓存工作树不干净会被校验拒绝，必要时删除对应缓存目录让它重新拉取（不会触碰用户其他核心开发目录）。

## 4. 开发构建（本地核心联调）

日常联合调试时，显式指定本地核心目录（只读复制，不修改、不清理你的开发目录）：

```powershell
pwsh -File .\desktop\scripts\build-cores.ps1 `
  -DevEmbyBondSrc "D:\src\EmbyBond" `
  -DevEBCacheSrc "D:\src\EBCache"

# 兼容旧参数名（同样标记为开发构建）
pwsh -File .\desktop\scripts\build-cores.ps1 -EmbyBondSrc "D:\src\EmbyBond" -EBCacheSrc "D:\src\EBCache"
```

规则：

- 只要传入任一 `-Dev*` 参数，`build-info.json` 的 `buildType` 即为 `development`，记录实际 git HEAD、`dirty` 与 `lockMatch`；版本与 `cores.lock` 不一致时输出警告但继续（仅开发构建）。
- 未传 `-Dev*` 的正式构建只读取 `cores.lock` 锁定提交的干净缓存，禁止本地未锁定修改。
- 本地目录没有 `.git` 时 commit 记为 `unknown`，`dirty=true`，仍明确标为 `development`。
- 仍会校验并应用 `cores.lock` 中登记的补丁；补丁 SHA-256 不匹配会报错，不会静默使用。

## 5. 常见问题

- **找不到 git/go/cargo/rustc**：参考第 1 节安装对应工具，或通过 `-GitExe` / `-GoExe` / `EMBYBOND_GIT` / `EMBYBOND_GO` 指定。`cargo` 需在 PATH 或 `%USERPROFILE%\.cargo\bin`。
- **lock 报错**：按报错文本修正 `cores.lock`（完整 SHA、coreVersion、protocolRange 等），不要绕过校验；详见 `docs\CORE_UPDATE_SOP.md`。
- **补丁应用失败**：说明上游源码上下文变化。在 `desktop\patches\*.patch` 中基于新提交 rebase（保持改动最小），重新计算 SHA-256 写入 `cores.lock`，同步更新 `docs\UPSTREAM_PATCH_BACKLOG.md`。
- **压缩便携 zip 失败**：`build-desktop.ps1` 在 `Compress-Archive` 失败时会回退到系统 `tar.exe -a -c -f <zip> -C <dir> .`。
- **不想重新生成 NSIS**：使用 `-PortableOnly`；仍会先校验核心并重新生成 `build-info.json`。
- **诊断页显示构建信息未知/解析失败**：说明嵌入的 `build-info.json` 无法解析；重新执行 `build-cores.ps1` 生成合法 JSON 后重新编译 Rust。

## 6. 安全与仓库边界

- `.gitignore` 排除 `desktop\build\`、`desktop\dist\`、`desktop\node_modules\`、`desktop\src-tauri\target\`、`desktop\src-tauri\binaries\`、`desktop\src-tauri\gen\`、日志/临时文件等；用户运行配置、凭据、订阅地址、Emby Token、代理节点、私人日志与缓存不进入本仓库。
- `build-info.json` 只记录版本、Commit、SHA-256、协议状态与工具链版本，不记录本机绝对路径或用户配置。
- Deadline：正式构建禁止使用 `main`/`latest`/分支；只允许 `cores.lock` 完整 SHA。当前三个独立应用分别维护自己的仓库/构建，`desktop\cores.lock` 仅锁定两个权威核心：
  - `https://github.com/woosphinx/EmbyBond`
  - `https://github.com/woosphinx/EBCache`

## 7. 本轮验证记录（2026-12-29）

验证总耗时在 5 分钟预算内（首次正常编译单独记录）。

| 验证项 | 结果 | 说明 |
| --- | --- | --- |
| `cores.lock` 正确定位两个核心 | 通过 | 按完整 SHA 从 GitHub 拉取/复用 EmbyBond `48d7e4d135b284089309e4dae8b3a5613596d4bb`（0.5.20）与 EBCache `c98230b4bd00ff6a4aeb12eaa219e8e16a3951dd`（0.3.2）；HEAD、工作树干净、版本、两个补丁 SHA-256 全部通过 |
| 不依赖原绝对路径即可准备依赖 | 通过 | 工具改为 PATH/环境变量/`%LOCALAPPDATA%` 探测，缓存与工作目录为项目相对路径 `desktop\build\core-cache`、`desktop\build\cores-src`；`build-cores.ps1 -Offline` 复用缓存成功编译（5.92s） |
| 错误 Commit 或不兼容版本明确报错 | 通过 | 错误 commit：离线报“缓存中没有干净且提交匹配的源码”，在线报 `git fetch ... not our ref`；`coreVersion=9.9.9` 报“EmbyBond 核心版本与 cores.lock 不一致（源码实际 0.5.20）”；`protocolRange` 不一致报“协同协议声明不一致”；均为非零退出 |
| 现有开发环境完成一次正常编译 | 通过 | `build-cores.ps1` 成功：embybond 8,557,056 bytes / sha256 `6368a8bd5975180f407d16be595ffd8e0f927f8cf6ef2e14dbf6e9e4dc1d0fb0`，ebcache 7,984,128 bytes / sha256 `6bf775034a5e2bdf69c157fa8c9639ad2d271b9116d20e9fe0a1f206bb4774d5`；`cargo build --release` 成功（含 4 条既有未使用代码警告） |
| 构建清单与实际核心源码一致 | 通过 | `build-info.json` 中 commit/version/source=locked/dirty=false/patch sha256/二进制实际 sha256 均一致；Rust `include_str!` 编译通过；`node --check desktop\src\app.js` 通过 |

**首次正常编译耗时**：`build-cores.ps1` 首次成功 10.15 s（EmbyBond 已在首次试跑时拉取，本次拉取 EBCache；Go 构建缓存已存在）；随后 `cargo build --release` 首次成功 79.03 s。

**未验证事项**：未运行 Go 核心完整测试矩阵、压力测试或真实影视播放；未连接路由器/电视/ADB、未做生产部署；未在干净的新 Windows 机器实际演练全新构建与 NSIS 安装/卸载；本轮未重新生成 NSIS 安装包与便携 zip（仅完成正常编译与清单验证）。

## 8. 仍待建立/处理的事项

- **Desktop 独立 GitHub 仓库**：已创建公开仓库 <https://github.com/woosphinx/EmbyBond-Desktop> 并推送 `main` 分支；仍需在干净的新 Windows 机器上按本文实际克隆验证一次，并补记真实干净环境首次耗时。
- **协同协议上游合入**：`docs/cache-feedback-v1.md` 尚未合入 `woosphinx/EmbyBond`；合入前 `protocol.status` 保持 `pending-upstream`（详见 `docs\UPSTREAM_PATCH_BACKLOG.md`）。
- **核心补丁回归上游**：按 `docs\UPSTREAM_PATCH_BACKLOG.md` 的清单推进通用功能/修复合入，确认上游等价实现后再删除对应 Desktop 补丁（本轮不直接修改上游）。