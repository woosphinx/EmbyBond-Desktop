# 核心版本更新标准操作流程（SOP）

适用范围：更新 Desktop 使用的 EmbyBond / EBCache 权威核心版本、调整核心补丁或协同协议声明时。Desktop 项目根目录指包含 `README.md`、`desktop\`、`docs\` 的 `EmbyBond Desktop` 目录。

## 0. 原则

- 权威核心仓库只有两个：
  - EmbyBond：`https://github.com/woosphinx/EmbyBond`
  - EBCache：`https://github.com/woosphinx/EBCache`
- 正式构建只认同 `desktop\cores.lock` 中**完整 40 位 Commit SHA**，禁止用 `main`、`latest`、tag 或本地分支代替。
- 不直接覆盖或清理其他核心开发目录（例如项目父目录下的 `EmbyBond\`、`EBCache\`）；Desktop 脚本只读写 `desktop\build\` 下的自有缓存/工作目录。
- 不为 Desktop 另写一套调度算法；核心调度、缓存水位与兼容降级逻辑只在上游核心中维护，桌面端补丁尽量薄。
- 通用功能与通用 Bug 修复优先按 `docs\UPSTREAM_PATCH_BACKLOG.md` 回归上游；只有确认上游已包含等价实现并验证通过后，才删除 Desktop 补丁。

## 1. 选择上游提交

1. 在上游核心仓库的提交记录中选定目标版本提交，复制其**完整 40 位 SHA**（不要用短 SHA）。例如 EmbyBond v0.5.20 为 `48d7e4d135b284089309e4dae8b3a5613596d4bb`，EBCache v0.3.2 为 `c98230b4bd00ff6a4aeb12eaa219e8e16a3951dd`。
2. 确认核心版本号来源文件中的版本与提交匹配：
   - EmbyBond：`internal/version/version.go` 的 `Version = "x.y.z"`
   - EBCache：`cmd/ebcache/main.go` 的 `const version = "x.y.z"`
3. 查看该提交相对上一锁定版本的改动是否包含通用功能/修复（若存在通用改动尚未进上游，应先按补丁清单推动上游合入，而不是只改 Desktop）。

## 2. 更新 cores.lock

编辑 `desktop\cores.lock`（`lockVersion: 2`）：

- 对应核心的 `commit` 改为新的完整 40 位 SHA；
- `coreVersion` 改为源码版本号；
- 若补丁内容有调整，更新该补丁的 `sha256`（PowerShell：`(Get-FileHash -Algorithm SHA256 .\desktop\patches\xxx.patch).Hash.ToLower()`）和 `summary`；
- 若 Desktop 发布版本变化，`desktopVersion` 必须与 `desktop\package.json`、`desktop\src-tauri\tauri.conf.json` 同步；
- 协议字段：
  - 权威文档 `docs/cache-feedback-v1.md` 未合入 EmbyBond 前，保持 `protocol.status = "pending-upstream"`，不得声称正式兼容；
  - 上游已合入权威文档、且核心实际声明协议范围后，再把 `status` 改为 `merged-upstream` 并填写真实 `protocolRange`（两个核心与顶层 `protocol.supportedRange` 必须一致）。
- 若新增/删除补丁文件：`patches\` 下每个 `.patch` 都必须在 `cores.lock` 登记；存在未登记 `.patch` 文件时正式构建会直接报错。

## 3. 预检与构建

在 Desktop 根目录执行：

```powershell
# 只准备源码并校验 lock / 版本 / 协议 / 补丁（项目内缓存 desktop\build\core-cache）
pwsh -File .\desktop\scripts\prepare-cores.ps1

# 准备并编译两个核心，生成 desktop\build-info.json
pwsh -File .\desktop\scripts\build-cores.ps1
```

常见明确报错与处理：

| 报错 | 处理 |
| --- | --- |
| `Desktop 版本不一致` | 同步 `cores.lock desktopVersion` 与 `package.json` / `tauri.conf.json` |
| `commit 必须是完整 40 位小写 Git Commit SHA` | 使用完整 SHA |
| `无法从 … 拉取锁定 Commit` | 检查网络、仓库地址与 SHA 是否存在于该仓库；或先联网准备后使用 `-Offline` |
| `核心版本与 cores.lock 不一致` | 修正 `coreVersion`/`commit` 或确认选对提交 |
| `协同协议声明不一致` | 对齐两个核心的 `protocolRange` 与 `protocol.supportedRange` |
| `补丁校验失败` | 重新生成补丁并更新 `sha256`；禁止绕过校验 |
| `补丁应用失败（源码版本可能已变化）` | 对照上游冲突文件手工 rebase 补丁，保持改动最小 |
| `发现未在 cores.lock 登记的补丁文件` | 登记新补丁的 path/sha256/category 或删除无用补丁 |

如上游变更导致补丁冲突：只调整 `desktop\patches\*.patch`，不要修改 `desktop\build\core-cache` 中的缓存源码；修正后重跑预检，并同步更新 `docs\UPSTREAM_PATCH_BACKLOG.md`。

## 4. 验证与记录

1. 运行 `pwsh -File .\desktop\scripts\build-cores.ps1`，确认退出码 0、`desktop\build-info.json` 中 `cores.*.commit`/`version`/补丁/二进制 SHA-256 与实际一致。
2. 若修改了核心源码或补丁行为，按影响范围补跑对应核心单元/冒烟测试（不要求每次全量矩阵；至少覆盖被改动的模块）。
3. 需要桌面安装包时执行 `pwsh -File .\desktop\scripts\build-desktop.ps1`（该脚本会再次强制按 lock 准备核心并校验补丁；不接受 `-SkipCores`）。
4. 更新 `CHANGELOG.md`（追加记录，不覆盖历史）、`README.md` 中版本/核心版本/验证说明与本文档相关记录。

## 5. 提交与发布纪律

- 本地 Git 提交前确认没有包含用户配置、登录凭据、订阅地址、Emby Token、代理节点、私人日志或缓存（`.gitignore` 已排除 `desktop\build\`、`desktop\dist\`、`desktop\node_modules\`、`desktop\src-tauri\target\`、`desktop\src-tauri\binaries\` 等）。
- `desktop\cores.lock` 与 `desktop\patches\*.patch` 必须一起提交；`desktop\build-info.json` 记录当前锁定的构建结果，可随版本提交。
- Desktop 独立 GitHub 仓库建立后，以本仓库 `main` 作为桌面应用来源；核心仍固定在 `cores.lock` 的 SHA，不自动跟随核心 `main`。

## 6. 回滚

- 回滚到上一核心版本：把 `cores.lock` 的 `commit`/`coreVersion`/补丁 `sha256`/协议字段改回上一版并重新执行 `build-cores.ps1`。缓存中已有正确提交会直接复用，无需重新下载。
- 不要通过修改 `build\core-cache` 内文件实现回滚；那会因工作树不干净或 HEAD 不匹配被校验拒绝。