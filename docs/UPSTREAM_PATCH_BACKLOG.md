# Desktop 补丁分类与待上游合入清单（2026-12-29）

本文逐项记录 `desktop\patches\` 中两个补丁的分类、当前状态和上游化建议。**本轮只做分类与清单整理，不直接修改上游核心仓库，也不删除任何补丁**：经对照锁定基线确认，EmbyBond `48d7e4d135b284089309e4dae8b3a5613596d4bb`（v0.5.20）与 EBCache `c98230b4bd00ff6a4aeb12eaa219e8e16a3951dd`（v0.3.2）均尚未包含下列补丁内容；补丁均在基线上干净应用并成功编译。长期目标为零核心补丁，但必须逐项确认上游已合入且行为等价后，才允许删除对应补丁片段。

分类口径：

- **通用核心功能**：与 Desktop 形态无关、对 OpenWrt/LuCI 等其他入口同样有价值的能力。
- **通用 Bug 修复**：与平台无关的竞态、边界条件或诊断缺陷修复。
- **Windows 平台适配**：针对 Windows 无控制台子进程、文件占用/删除语义等的适配。
- **Desktop 专属集成**：为桌面端最小侧车入口、联调或配置调优而存在，可长期保留为薄补丁，或推动上游提供可选正式入口/配置项。

## 1. EmbyBond 补丁：`patches/embybond-desktop.patch`

- 目标基线：EmbyBond `0.5.20` / `48d7e4d135b284089309e4dae8b3a5613596d4bb`
- SHA-256：`c61c9e7fd4e5a6fe428d328c54152f271d3c27586f22a854816ac357c4130b52`
- 触碰文件：1 个（仅新增 `cmd/embybond-desktop/main.go`，139 行；不修改任何核心算法文件）

| 编号 | 位置 / 内容 | 分类 | 状态 | 上游化建议 |
| --- | --- | --- | --- | --- |
| EB-1 | 新增 `cmd/embybond-desktop/main.go`：最小桌面侧车入口，复用 `config.Load/Finalize`、`proxy.NewServer`、统计落盘与优雅退出，**不引入 `internal/admin` / LuCI 管理栈** | Desktop 专属集成 | 保留补丁；上游待评估 | Go `internal/` 包限制使入口必须位于核心仓库内。建议上游评估提供官方可选 `cmd/embybond-desktop`（不改变现有 `cmd/embybond`/管理页），合入后删除整个补丁。 |
| EB-2 | 入口 `-config` / `EMBYBOND_CONFIG`、`-listen`、`-check`、`-version` 参数与校验后退出 | Desktop 专属集成 | 保留补丁；上游待评估 | 随 EB-1 一并上游化；可作为通用无管理页侧车入口的基础。 |
| EB-3 | `watchStdin`：读取 stdin 的 `stop` / `quit` / `exit` 或 EOF 触发优雅关闭；同时保留 `os.Interrupt` / `SIGTERM` | Windows 平台适配 | 待上游合入 | Windows GUI 监督进程无法向无控制台子进程投递 Unix SIGTERM；建议上游统一 sidecar 控制约定（与 EC-1 协调），核心入口支持后删除补丁。 |
| EB-4 | `http.Server.ErrorLog` 使用 `filterAbortWriter` 过滤 `http: panic serving` 中的 `http.ErrAbortHandler` | 通用 Bug 修复（日志降噪） | 待上游合入 | 主动中止分块响应是正常控制流，建议上游通用过滤，避免错误日志污染诊断。 |
| EB-5 | `debug.SetMemoryLimit`：当 `GlobalBufferMB > 0` 时设置 `GlobalBufferBytes()*3 + 16 MiB` 软内存上限 | 通用核心功能（运行保护） | 待上游评估 | 建议上游作为可选配置项实现（允许 0 关闭），而非硬编码在 Desktop 入口。 |

## 2. EBCache 补丁：`patches/ebcache-desktop.patch`

- 目标基线：EBCache `0.3.2` / `c98230b4bd00ff6a4aeb12eaa219e8e16a3951dd`
- SHA-256：`ba9be10f75904ff05f7515f33eae5c407cfbdefd3c95a29b4a8bc2b2d48ba166`
- 触碰文件：6 个（`cmd/ebcache/main.go`、`internal/cache/cache.go`、`internal/stats/stats.go`、`internal/session/manager.go`、`internal/session/session.go`、`internal/proxy/server.go`）

| 编号 | 位置 / 内容 | 分类 | 状态 | 上游化建议 |
| --- | --- | --- | --- | --- |
| EC-1 | `cmd/ebcache/main.go`：监听 stdin 的 `stop`/`quit`/`exit` 或 EOF；`sync.Once` 执行 `httpSrv.Shutdown(5s)`；`Serve` 返回后再次确保排空再释放缓存文件 | Windows 平台适配 + 通用 Bug 修复（退出期竞态） | 待上游合入 | 与 EB-3 统一成上游 sidecar 控制约定；同时修复 Unix 下信号与 Serve 返回之间可能重复/遗漏 Shutdown 的边界。 |
| EC-2 | `internal/cache/cache.go`：新增 `WindowStats{Used,Hot,LogicalFileSize,Blocks}` 与 `(*Window).Stats()` | 通用核心功能（诊断统计） | 待上游合入 | 将内存热缓存、逻辑文件大小、有效块字节区分开，避免状态接口把逻辑文件大小误报为有效缓存数据。 |
| EC-3 | `internal/cache/cache.go`：新增 `WindowFileSize(capacity,total,blockSize)` 与 `TempDirUsage(dir)`（只统计专属目录 `ebcache-*.dat`，不触碰其他文件） | 通用核心功能（临时文件预算辅助） | 待上游合入 | 预算计算与目录占用统计可独立上游化；Windows 上因占用未能删除的残留文件仍计入预算。 |
| EC-4 | `internal/stats/stats.go`：`Snapshot` 新增 `tempFileLogicalBytes`、`hotCacheBytes`、`tempDirUsedBytes`、`tempBudgetBytes`（JSON 字段） | 通用核心功能（诊断遥测） | 待上游合入（依赖 EC-2/EC-3） | 保留各口径独立，禁止把逻辑文件大小或目录占用展示为有效缓存字节。 |
| EC-5 | `internal/session/manager.go`：新增 `createMu` 串行化创建；淘汰会话先从 map 摘除并在不持有 `m.mu` 时 `Close()`（等待预取 goroutine、在途 I/O、关闭并删除旧临时文件）后再创建新窗口；创建失败时保留 `lastErr` | 通用 Bug 修复（并发创建竞态 + Windows 旧临时文件占用/重叠） | 待上游合入 | 修复同 key 并发创建、超过 `MaxSessions` 及 Windows 旧临时文件未删净即建新窗口的问题；建议上游补充并发 Create/淘汰测试。 |
| EC-6 | `internal/session/manager.go`：新增全局 `tempBudget`（`perSess*maxS + block*maxS`）并在 `Create` 建窗前检查 `used+need > tempBudget`，超限写入 `lastErr` 并拒绝创建（由调用方安全降级透传） | 通用核心功能（配额安全透传） | 待上游合入（依赖 EC-3/EC-4） | 防止 Windows 残留临时文件累积失控；超限不崩溃、不淘汰正在使用的会话。 |
| EC-7 | `internal/session/manager.go`：`sessionStatusSnapshot`/`Status()` 汇总 `hot`、`fileLogical`、`tempDirUsedBytes`、`tempBudgetBytes`；仅 hybrid 模式上报目录占用与预算 | 通用核心功能（诊断统计） | 待上游合入（依赖 EC-2/EC-4/EC-6） | 与 EC-6 一起上游化；memory 模式保持 0 值。 |
| EC-8 | `internal/session/session.go`：`Ensure`/重置逻辑在 `s.win == nil` 时也重建窗口；hybrid 模式建窗前检查 `tempBudget`，超限时保留会话、记录 `lastErr`、返回错误供调用方透传，后续请求可重试 | 通用 Bug 修复（失败后无窗口无法恢复） + 通用核心功能（预算） | 待上游合入（依赖 EC-3/EC-6） | 修复窗口创建失败后会话永久处于 `win==nil` 的边界；预算拒绝不得使会话失效。 |
| EC-9 | `internal/proxy/server.go`：上游 `ResponseHeaderTimeout` 由 30s 调整为 60s | Desktop 专属集成（配置调优） | 保留补丁；上游待评估 | Desktop 上游是 EmbyBond，首范围请求前可能执行实体探测（默认 `probe_timeout_sec=25s`）再取首块；建议上游改成可配置项，合入后删除补丁。 |
| EC-10 | `internal/proxy/server.go`：会话创建失败调用 `NoteUnused` 时附带 `prefetch.SafeError(err)` 原因 | 通用 Bug 修复（诊断可观测性） | 待上游合入 | 便于状态页区分预算超限、上游错误与不可缓存原因。 |

## 3. 待上游合入顺序建议

为避免并行核心开发冲突，本轮不直接修改上游 `woosphinx/EmbyBond` / `woosphinx/EBCache`。后续由核心维护任务按以下顺序合入（每项合入后需在 Desktop 对照锁定 Commit 重新验证并删除对应补丁 hunk）：

1. **EBCache 通用修复/功能**：EC-1 → EC-2/EC-3 → EC-4/EC-7 → EC-5 → EC-6/EC-8 → EC-10；补测试：并发 Create/淘汰、不可删残留计入预算、hybrid 超限降级透传、`win==nil` 重建、stdin EOF 优雅退出。
2. **EBCache 桌面调优**：EC-9 改为配置项或上游确认 60s 合理后删除补丁。
3. **EmbyBond**：EB-4/EB-5 通用修复与运行保护 → EB-1/EB-2/EB-3 官方可选桌面入口与统一 sidecar 控制约定（与 EC-1 一起约定，避免两套协议）。
4. **协议文档**：在 EmbyBond 仓库落地 `docs/cache-feedback-v1.md`（见下节），核心版本声明其支持范围后，再把 `cores.lock` 的 `protocol.status` 从 `pending-upstream` 改为 `merged-upstream`。

## 4. 协同协议状态（截至 2026-12-29）

- 权威规范位置（目标）：`https://github.com/woosphinx/EmbyBond` 的 `docs/cache-feedback-v1.md`。
- 当前实际：EmbyBond 权威仓库尚无 `docs/` 目录与 `docs/cache-feedback-v1.md`（GitHub API 404）；EBCache 的 `docs/` 仅有 `technical.md`。因此协议文档**尚未上游合入**。
- Desktop 现状：保持既有本机反馈方式——EBCache 提供 `GET /__ebcache/feedback`，EmbyBond 通过 `X-EmbyBond-Media-Id` 关联媒体会话并读取缓存水位/动态带宽反馈，配合 `/__embybond/control`；现有兼容降级逻辑不变。
- `cores.lock` / `build-info.json` 标记：`protocol.status = "pending-upstream"`、`formalDocPresent = false`、兼容范围 `>=1.0 <2.0`。这只是桌面端目标兼容范围，**不虚构协议已合入或核心已声明兼容**。
- Desktop **不在前端或 Rust 层重新实现核心调度算法**；缓存水位计算、动态带宽调度与降级仍由 EmbyBond/EBCache 核心负责。