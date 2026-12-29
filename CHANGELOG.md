# 更新日志（EmbyBond Desktop）

本项目从 v1.0.0 开始独立版本号；核心版本号沿用上游（EmbyBond 0.5.20 / EBCache 0.3.2）。

## 共享核心与可复现构建改造（2026-12-29，Desktop 1.3.2）

面向长期维护的构建体系改造：建立“两个权威核心仓库 + Desktop 等独立应用”的锁定依赖机制。保留现有 Desktop 功能、配置格式、UI 结构与核心调度算法；Go 核心版本仍为 EmbyBond 0.5.20 / EBCache 0.3.2，Desktop 版本保持 1.3.2（本轮未重新打包安装包）。

### 1. `cores.lock` 升级到 lockVersion 2
- 记录桌面端版本、两个权威核心的 GitHub 仓库、核心版本、**完整 40 位 Git Commit SHA**、协同协议目标范围、每个补丁的路径 / SHA-256 / 是否必需 / 分类摘要、构建工具链与验证记录。
- 核心锁定提交修正为实际权威基线：EmbyBond `48d7e4d135b284089309e4dae8b3a5613596d4bb`（0.5.20）、EBCache `c98230b4bd00ff6a4aeb12eaa219e8e16a3951dd`（0.3.2）；此前锁文件记录的是旧本地仓库 HEAD，与实际源码不一致。
- 协同协议 `cache-feedback` 目标范围 `>=1.0 <2.0`，权威规范位置指向 EmbyBond 仓库 `docs/cache-feedback-v1.md`；因该文档尚未合入上游，`protocol.status` 明确标记 `pending-upstream`，不虚构正式兼容。

### 2. 新增 `desktop/scripts/prepare-cores.ps1` 并改造构建脚本
- `prepare-cores.ps1`：读取并校验 lockVersion、Desktop 版本与 `package.json`/`tauri.conf.json` 一致、仓库地址、完整 SHA、核心版本、两核心与顶层协议声明一致、补丁 SHA-256、未登记 `.patch` 文件；在项目内缓存 `desktop/build/core-cache/<core>/<sha>` 按锁定 Commit 浅拉取并检查 HEAD 与工作树干净；已有正确缓存直接复用；复制到 `desktop/build/cores-src` 后再校验源码版本并应用补丁。
- `build-cores.ps1`：先调用 prepare 流程，再编译 Windows x64 侧车（EmbyBond 通过 `-ldflags -X embybond/internal/version.Commit=<锁定commit>` 注入提交号），生成 `desktop/build-info.json`（Desktop/核心版本与 Commit、构建类型、协议状态、补丁、二进制 SHA-256、工具链版本与耗时）。支持 `-Offline` 复用缓存离线构建；显式 `-DevEmbyBondSrc` / `-DevEBCacheSrc`（兼容旧参数名 `-EmbyBondSrc` / `-EBCacheSrc`）时从本地核心目录只读复制并在清单标记 `development`，不修改或清理用户现有核心开发目录。
- 工具探测去掉开发者用户名的绝对路径硬编码：按参数 / 环境变量（`EMBYBOND_GIT`、`EMBYBOND_GO` 等）/ PATH / `%LOCALAPPDATA%\EmbyBondBuildTools` 查找 Git、Go、Cargo、Rustc、Node。
- `build-desktop.ps1`：每次构建都先按 `cores.lock` 校验并构建核心（移除 `-SkipCores` 旁路），透传 `-Offline` 与 `-Dev*` 参数；将 `build-info.json` 复制到便携目录、zip 与 `dist\`；`Compress-Archive` 失败时回退系统 `tar.exe` 生成 zip。

### 3. 构建信息展示
- Rust 新增 `desktop/src-tauri/src/build_info.rs`，用 `include_str!("../../build-info.json")` 嵌入构建清单，解析失败时安全降级为 `unknown` 而不影响诊断页；`get_bootstrap` 新增 `build_info` 字段。
- 诊断页「核心服务与进程」新增「构建信息」区：构建类型、构建时间、Desktop/核心版本与短 Commit、协同协议目标范围与 `pending-upstream` 状态及权威路径、补丁 SHA-256、二进制 SHA-256、工具链版本；设置常规页核心版本改为读取构建清单（开发构建附加标注）。

### 4. 补丁分类与文档
- 新增 `docs/UPSTREAM_PATCH_BACKLOG.md`：逐项分类 EmbyBond 1 个文件补丁（EB-1～EB-5）与 EBCache 6 个文件补丁（EC-1～EC-10）为通用核心功能 / 通用 Bug 修复 / Windows 平台适配 / Desktop 专属集成，列出待上游合入顺序与协议状态；本轮不直接修改上游核心仓库、不删除任何补丁。
- 新增 `docs/BUILDING.md`（新电脑构建说明、离线/开发构建、故障处理、安全边界、验证记录与未验证项）与 `docs/CORE_UPDATE_SOP.md`（后续更新核心版本标准操作流程）；更新 README 构建章节、诊断说明与核心许可基线 commit。
- 本地整理 Desktop Git 仓库：新增 `.gitignore` 排除构建产物、缓存、依赖目录与敏感运行文件，完成本地初始提交；已创建公开 GitHub 仓库 <https://github.com/woosphinx/EmbyBond-Desktop> 并推送 `main` 分支（本地提交 `b7f80ef`），后续可在干净机器克隆复验。

### 5. 验证
- 通过（累计约 2 分钟，不含首次 Rust 编译 79.03 s）：`prepare-cores.ps1`/`build-cores.ps1` 按完整 SHA 拉取并校验两核心；`build-cores.ps1 -Offline` 复用缓存成功编译（5.92 s）；错误 commit（离线/在线）、错误 coreVersion、协议 `protocolRange` 不一致均明确非零报错；`cargo build --release` 成功；`build-info.json` 与锁文件、缓存工作树源码版本、二进制实际 SHA-256 一致；Rust `include_str!` 嵌入编译通过；`node --check desktop/src/app.js` 通过；开发模式参数预检输出 `development`。
- 首次成功编译耗时：核心构建 10.15 s（Go 构建缓存已存在，EmbyBond 缓存已先拉取、本次拉取 EBCache）；Rust `cargo build --release` 79.03 s。
- 未验证：Go 核心完整测试矩阵/压力测试、真实影视播放、路由器/电视/ADB、生产部署、干净新 Windows 机器全新构建与 NSIS 安装/卸载、本轮 NSIS 安装包与便携 zip 重新生成。

## v1.3.2（2026-12-29）

小幅前端优化：修复线路工作状态判断、增加本次播放流量分布、压缩概览高度、按工作模式展示内容、完善状态过期与恢复提示。本轮只修改桌面前端，未修改 EmbyBond / EBCache 核心调度算法与配置格式，核心仍为 EmbyBond 0.5.20 / EBCache 0.3.2。

### 1. 修复线路工作状态判断
- 重写 `exitDisplayState()`：以核心当前返回的调度状态为主，优先识别 `gate_state="draining"`（正在退出）；`working` 仅在该线路 `active` 或仍有 `in_flight` 任务时显示“工作中”，否则显示“待命”；`active`/`in_flight` 仅作辅助判断，各线路互不影响。
- 累计交付字节（`session_bytes`）和历史吞吐（`effective_mbps` 等）不再参与当前工作状态判断，修复已退回待命的 P3/P4 因本次会话曾产生流量仍显示“工作中”的问题。
- 补齐核心状态映射：`working` 工作中、`standby` 待命、`verifying/validating` 验证中、`cooldown` 恢复中、`excluded/rejected` 校验未通过、`disabled` 已关闭、`degraded/fault` 异常或不可用、`draining` 正在退出；未知状态安全回退为待命，不会读取 `undefined` 导致初始化失败。

### 2. 本次播放流量分布
- 线路状态表格下方新增原生 CSS 横向堆叠进度条与图例：按当前活跃媒体会话 `exits.P1..P4.delivered_bytes` 计算各线路占比及 P1+P2、P3+P4 合计占比，配色 P1 `#6488AD`、P2 `#9BB7D0`、P3 `#C4AD87`、P4 `#DFCCAB`。
- 只统计有效交付字节，不计入探测、验证、重试与无效 Hedge 流量；无有效流量或仅存在历史会话时显示“等待播放”，不生成虚假百分比；状态过期时显示“状态已过期，等待核心恢复后更新”。

### 3. 概览紧凑化
- 压缩服务卡片、指标卡片、缓存卡片、线路表格行高与卡片间距，减少重复状态与说明；缓存保护时长只在核心指标卡片中突出显示一次。
- 保持核心指标 27 px 字号不变；1120×880 窗口可完整显示核心运行信息，960×660 窗口无横向溢出，允许必要的纵向滚动。

### 4. 按工作模式展示
- 聚合＋缓存：四项聚合指标、缓存卡片、线路状态与调度说明；综合 EmbyBond 与 EBCache 活动状态，缓存向播放器交付而聚合核心暂未取流时显示“正在播放 · 缓存供给”，不误报等待播放。
- 只聚合：媒体码率、实际聚合交付速度、动态目标带宽（三列指标）与线路状态，隐藏缓存卡片。
- 只缓存：上游速度、播放器交付速度（两列指标）与缓存卡片；以 EBCache 的 `mainPlaybackActive` / `playbackUsingCache` 判断播放活动，隐藏线路表格与调度说明。
- 关闭：仅显示服务已停止状态与说明，隐藏指标、缓存、线路与调度区域。
- 手动 SOCKS5 模式不显示无关的 Clash 状态；缓存反馈或媒体码率无法确认时显示“未知”。

### 5. 状态过期与恢复
- 轮询 `get_status` 失败时保留上一次有效状态并标记 `statusStale`，概览顶部显示唯一的低饱和度橙色提示“状态更新暂时中断，正在重新连接核心。”（可附带上次有效数据时间）。
- 受影响的服务状态、核心指标、缓存卡片、线路状态与流量分布分别标记为过期，线路速率与流量显示“—”，不把过期数据当作实时速度或实际运行状态；核心恢复响应后自动清除全部过期标记。
- 复用后端已有的 `stale` / `cached_at` 字段，未新增核心接口。

### 版本与验证
- 版本：Desktop 1.3.2（EmbyBond 0.5.20 / EBCache 0.3.2）。
- 已通过：`node --check desktop/src/app.js`；基于模拟状态数据的 Chrome 无头前端冒烟检查——P3/P4 曾产生流量但状态为 `standby` 时显示“待命”，`excluded`/`cooldown`/`draining`/未知状态映射正确，流量占比 50/25/15/10% 与 P1+P2 75%、P3+P4 25% 计算正确，无有效流量显示“等待播放”，聚合＋缓存 / 只聚合 / 只缓存 / 关闭四种模式的显隐与指标正确，`stale` 与读取失败/恢复提示正常，1120×880 与 960×660 均无横向溢出。
- 重新构建 Windows x64 NSIS 安装包与便携 zip。

## v1.3.1（2026-12-29）

修复 v1.3.0 启动初始化阶段的 `TypeError: Cannot read properties of undefined (reading 'cls')` 以及空闲状态媒体码率单位显示问题。

- 线路状态映射表 `EXIT_STATE` 补齐 `closed` 与 `recovering` 两个键：修复核心刚启动、聚合进程尚未就绪（`bond_running=false`）时，概览将线路显示为“已关闭”分支取到 `undefined` 并抛出初始化异常的问题；冷却恢复分支也同样不再取空。
- 空闲无播放时“媒体码率”显示为“未知”且不再附带多余的 `Mbps` 单位。
- 其余功能与 v1.3.0 相同；核心仍为 EmbyBond 0.5.20 / EBCache 0.3.2，未修改核心算法。

### 版本与验证
- 版本：Desktop 1.3.1。
- 已通过：`node --check desktop/src/app.js`；检查 `EXIT_STATE` 全部分支均有定义，覆盖 `bond_running=false` 的启动阶段与空闲状态渲染路径；重新构建 Windows x64 NSIS 安装包与便携 zip。

## v1.3.0（2026-12-29）

桌面端 UI 现代化改版（白底浅色主题 + 四页信息架构 + 三步首次引导）。本轮只调整前端界面、信息架构与交互体验，**不修改 EmbyBond / EBCache 核心播放算法与接口**，沿用 EmbyBond 0.5.20 / EBCache 0.3.2。

### 1. 统一浅色设计系统
- 重写 `desktop/src/style.css`：页面背景 `#F6F7F9`、卡片 `#FFFFFF`、主色 `#527CA3`、主文字 `#243041`、次文字 `#64748B`、分隔线 `#E5E7EB`、低饱和正常/警告/异常色、8–12 px 圆角、系统字体（Segoe UI / 微软雅黑）、等宽数字 `tabular-nums`、轻量线性图标；无大面积深色背景、高饱和渐变或发光描边。
- 正文 13–14 px，区块标题 16–18 px，核心指标 24–30 px；优先适配 960×660 与 1120×880 窗口，窄窗口自动收缩侧栏为图标导航。

### 2. 四页导航与信息架构
- 左侧固定侧栏：概览 / 设置 / 播放记录 / 诊断四个一级导航，底部“配置引导”与“退出程序”（退出不再占据主要操作区）；顶部按服务状态显示“启动服务 / 停止服务”。
- **概览**：依次为服务状态（运行/停止/异常、当前模式、Clash 状态、本机播放器地址与复制，注明仅当前电脑可用）、四项实时指标（媒体码率、实际聚合交付速度、动态目标带宽、估计缓存保护时长）、横向缓存卡片（前向缓存字节、真实前向高水位、进度条、固定池容量、估计保护时长、状态与动态倍率）、P1–P4 四行线路表（线路/节点/中文状态/当前速率/本次有效流量）、单行调度说明与可展开详情。无播放时显示“等待播放”，实时值显示 0 或未知，历史数据不再冒充实时；等待期间的正常现象使用中性状态。
- **设置**：拆分为服务器 / 线路 / 缓存 / 调度 / 常规五个二级分类；线路区四条线路合并在同一张可编辑表格（启用、节点、单行状态、排序），Clash 控制器地址/密钥/扩展脚本/基础端口收进“Clash 连接设置”折叠区，正常连接只显示“已连接 + 重新配置”；新增统一底部草稿与应用栏（未修改禁用应用按钮、修改后提示未应用、字段附近显示校验错误、播放中应用提示可能中断）。
- **播放记录**：从控制台独立为简洁表格（播放时间 / 媒体码率 / 首字节耗时 / 平均缓存保护 / P3/P4 流量占比），点击行展开传输时长、各线路有效交付、倍率变化、缓存耗尽等待、重连/救援/重试、结束原因，支持复制摘要。修复 `Invalid Date`，时间统一格式化并转换为本地时间；客户端主动取消请求归类为“播放器主动结束（非故障）”；保留最近 20 条、单文件 ≤2 MiB 限制。
- **诊断**：按“核心服务与进程 / Clash 控制器和线路核对 / 调度器及媒体会话 / 缓存详细统计 / 核心事件及运行日志”五类集中展示低技术细节；日志支持按核心与级别筛选及复制；保留脱敏、媒体主机白名单提示与一键加入并应用；仅需用户处理的异常在概览主动提示并可定位诊断。

### 3. 首次配置引导精简为三步
- 第 1 步连接 Emby（服务器 + 媒体地址）；第 2 步连接 Clash 并选择线路（控制器/密钥验证；扩展未生效时才展开安装与重试说明，已生效自动跳过；P1 默认选中首个候选节点并对齐过滤条件）；第 3 步选择缓存与调度、汇总检查并应用。
- 保留原有控制器校验、扩展完整性校验、凭据保护与失败回滚；已完成配置的用户默认进入概览，仅首次未配置或主动点击时进入引导。

### 4. 交互与渲染稳定性
- 合理拆分页面渲染函数，复用原有 Tauri 命令、接口字段与配置草稿/应用机制；不引入前端框架或新依赖。
- Clash 核对结果只在发生实质变化时重绘依赖区域，正在编辑输入框/下拉框时延后重绘；实时轮询更新概览与诊断但不重建表单，避免滚动位置变化、下拉关闭或输入失焦。
- 线路状态统一翻译为工作中 / 待命 / 验证中 / 恢复中 / 不可用 / 已关闭；停用线路节点显示为“—”；历史 P3/P4 占比为 0 时显示 0.0% 而非“未知”；缓存状态补充中文标签。

### 版本与验证
- 版本：Desktop 1.3.0（升级桌面版本号以对应全新 UI，核心仍为 EmbyBond 0.5.20 / EBCache 0.3.2）。
- 已通过：`node --check desktop/src/app.js`；基于本地 mock Tauri 桥的 Chrome 无头渲染检查：在 1120×880 与 960×660 两种尺寸下，概览 / 设置 / 播放记录 / 诊断四页在“播放中”与“空闲”状态均无脚本错误、无横向溢出；三步引导自动流程（连接 Emby → Clash 验证 → 线路选择 → 缓存调度 → 汇总检查）可到达第 3 步且无报错；交互冒烟覆盖导航切换、设置分区、调度/分配分段选择、保存草稿、播放记录展开、日志级别筛选、调度详情展开、启动/停止确认流程。
- 本轮未重新运行核心聚合算法完整测试；安装包为新版 UI 重新构建的 Windows x64 NSIS 与便携 zip。

## v1.2.1（2026-12-29）

修复 v1.2.0 实播反馈的“高码率影片缓存保护时长与倍率判断错误、缓存已满却仍降档、播放倍速被忽略、控制台媒体码率/聚合/缓存匹配不准、验证结果跨线路或旧任务回写复用”等问题，并新增持久化历史播放诊断摘要。

### 1. 缓存真实前向水位与动态倍率降档修复
- EBCache 0.3.2 在 `CacheFeedback` 中新增 `forward_high_watermark_bytes`、`forward_low_watermark_bytes`、`starvation_count`、`reconnect_count`，`/__ebcache/status` 包装输出 `forwardHighWatermarkBytes` / `forwardLowWatermarkBytes` / `starvationCount`，并在存在活动缓存会话时附带 `mediaSessionId`。
- EmbyBond 0.5.20 动态目标改用真实前向高水位（缺失时兼容回退缓存容量，二者皆无则反馈无效）：`消费速率 = 可信媒体码率 × 播放倍速`（1×/1.5×/2× 等）；`maxProtectionSec = 高水位 × 8 / 消费速率`，保护时长分界点按 `maxProtectionSec × 0.90 / (60 × 1.15)` 缩放，避免高码率影片因缓存容量有限永远停在最高倍率；目标 `min(消费速率 × 倍率, 最大目标上限)`。缓存已满按真实前向高水位（≥高水位或 ≥95%）判定；反馈缺失、过期、会话不匹配、码率不可信或只聚合模式回退原有独立调度。
- 自适应报告新增：`consumption_mbps`、`cache_feedback_valid_samples`、`cache_protection_avg/min_sec`、`cache_feedback_valid_ratio`、`cache_multiplier_changes`、`cache_starvation_count`、`cache_reconnect_count`、`cache_forward_high/low_watermark_bytes`、`cache_session_id`，用于解释目标变化与降档/释放线路的依据。

### 2. 媒体一致性验证缓存键与线路绑定代数加固
- 实体标识改为规范化源站（协议+主机+端口，不含查询串）+ 大小写敏感媒体路径 + 总长度，避免不同路径大小写/源站串用。
- 仅强 ETag（非空且不以 `W/` 开头）或抽样内容哈希可作为可靠实体特征；弱 ETag 与单独 Last-Modified 不生成验证/抽样缓存键，仍要求实时一致性校验，不降低安全标准。
- 跨映射抽样哈希缓存仅在存在强 ETag 时复用；验证缓存键包含实体特征、线路绑定身份与验证代数 `currentVerificationGeneration`。
- 节点绑定变化时先递增代数再清缓存；进行中的旧验证任务即使晚到也按取消处理，不写回结果，调度器在新代数下拒绝旧验证结果并触发重新验证。

### 3. 控制台媒体会话匹配与显示修正
- 桌面与核心通过 EBCache `mediaSessionId` 与 EmbyBond `media_session_id` 严格匹配判断当前媒体实体是否一致；缓存保护时长仅在匹配且水位反馈有效时显示，历史会话明确标注，不匹配/缺标识/反馈无效均显示“未知”，不再借用其他影片码率自算。
- 缓存卡片展示前向高低水位、反馈有效率、倍率变化次数、缓存耗尽等待/重连；线路表区分“当前有效速率”（`adaptive.exits[].effective_mbps`）与“历史容量 EWMA”，历史聚合结果不再显示为当前聚合中。
- 新增“历史播放诊断摘要”卡片：自动加载最近记录，支持刷新、复制最近一条与逐条复制。

### 4. 持久化历史播放诊断摘要（EmbyBond 0.5.20）
- 新增 `playback_history_file` 配置（桌面端写入 `%LOCALAPPDATA%\EmbyBondDesktop\history\playback-history.json`）；最多保留 20 条有效播放记录，总 JSON 硬上限 2 MiB，采用临时文件 + 替换的原子写入，重启后可读。
- 过滤探测/元数据/1 字节与过小请求；同一 `MediaKey`（源站+路径+长度哈希）间隔 ≤5 分钟的续读合并；记录转移时长、TTFB、码率/来源/可信度、缓存保护均值/最低、水位反馈有效比例与样本数、倍率变化、高低水位、缓存耗尽/重连、线路交付字节与占比（仅 P1–P4，不含节点名）、上游取流、额外取流、关键分块救援、重试次数与结束原因。无法遥测的字段写入 `null`；不保存完整 URL、Token、Cookie、密码或代理密钥。
- 桌面新增 `get_playback_history` 命令（最多读取 20 条、最新在前，>2 MiB 拒绝读取，文件缺失返回空）。

### 版本与验证
- 版本：Desktop 1.2.1；EmbyBond 0.5.20（sha256 `f5146974…`）；EBCache 0.3.2（sha256 `6bf77503…`）。
- 已通过：EmbyBond `go test ./internal/proxy` 中 v1.2.1 纯函数/历史 5 项（1.6s）及既有 `Hedge|V0510|V055|V057` 回归；EBCache `internal/prefetch` 与 `internal/proxy` 回归（整套 proxy 运行时 `TestConcurrentSeekAndGenerationSwitch` 偶发 `unexpected EOF`，单跑通过 0.02s，疑似既有并发抖动）；桌面 `cargo test --lib` 5 项；`node --check app.js`；`build-cores.ps1` 应用补丁并编译双核心；临时端口冒烟（19096/19098）验证 healthz、EBCache 状态/反馈新字段与 EmbyBond `invalidate_verification` 返回 `verification_clear=true`。
- 受验证时间预算限制，未在真实播放器中完整实播验证降档/释放线路与历史摘要实机写入；相关行为以单元测试与冒烟为依据，详见 `cores.lock`。

## v1.2.0（2026-12-29）

六项协同调度与稳定性优化，重点解决预缓存与带宽目标脱节、重复验证拖慢首字节、控制台会话误选、Clash 恢复竞争、只聚合模式入口不统一以及本地状态/日志管理问题。

### 1. EBCache 缓存水位反馈与动态带宽目标联动
- EBCache 0.3.1 新增只读本机接口 `GET /__ebcache/feedback`，返回当前主媒体会话标识、EmbyBond 媒体映射标识（来自上游响应头 `X-EmbyBond-Media-Id`）、连续前向缓存字节、缓存容量、估计码率（未知为 null）、播放活动状态、缓存状态与更新时间；EBCache 不启停任何线路。
- EmbyBond 0.5.19 新增 `cache_feedback_url` / `cache_feedback_interval_ms` 配置，聚合+缓存模式由桌面端指向 `http://127.0.0.1:18096/__ebcache/feedback`，聚合模式留空不依赖 EBCache；EmbyBond 用独立回环 HTTP 客户端每 1s 顺序拉取，不经过系统代理、不堆积请求。
- 动态目标：使用可信媒体码率计算保护时长；均衡模式初始分界 <10s → 3.0×、10–30s → 2.0×、30–60s → 1.5×、>60s → 1.2×，并按实际可用缓存容量等比缩放分界点，避免高码率影片永远无法降档。稳健/极速以各自 2.0×/4.0× 为锚点等比缩放。
- 升档（缓存不足）立即生效；降档需越过边界 15% 并持续 15s；反馈缺失、过期、媒体会话不匹配或码率不可信时回退原有固定倍率独立调度；播放器暂停、缓存已满（≥95%）或下游背压时不把吞吐下降误判为缺带宽。调度报告新增 `target_reason`、`cache_feedback_valid/note`、`cache_protection_sec`、`cache_multiplier`、`cache_full`。

### 2. 媒体一致性验证结果复用
- EmbyBond 0.5.19 在 `media.go` 增加短期验证缓存：正结果 TTL 5 分钟、证明不一致 TTL 60 秒、最多 256 条；抽样哈希缓存最多 128 条、TTL 5 分钟。
- 缓存键包含媒体实体标识（路径 + 总长度）、可靠实体特征（强 ETag/Last-Modified，或首/中/尾抽样内容哈希）与线路绑定身份（节点 ID/名称/SOCKS 地址）；仅凭 URL 不复用，无可靠特征不缓存。
- 同一验证任务并发时通过共享 flight 合并等待；`refresh=true` 强制复验；Clash 节点绑定变化或实体特征变化时清理缓存并使映射层已验证线路失效。

### 3. 控制台媒体会话选择与显示
- 前端新增统一 `isProbeLikeSession` / `pickMainSession`：排除 ≤64 KiB 的小 Range 探测、1 字节探测、元数据/探测模式会话；优先当前有效媒体传输，无活跃会话时选最近完成的有效媒体会话并标注“历史会话”。
- 历史会话不再显示“真正聚合中”；缓存保护时长只用匹配媒体实体的可信码率，无法确认时显示“未知”；状态读取失败时保留上次有效数据并标记“状态过期”。
- 聚合卡片显示媒体码率及可信度、动态目标带宽/倍率、缓存保护时长、调度目标原因、水位反馈是否有效；P1–P4 区分线路历史容量 EWMA 与本会话有效均速/有效流量/上游流量；缓存与吞吐卡片复用同一主会话选择结果。

### 4. Clash 自动恢复与并发安全
- 后台监控与 `do_apply`、`stop_service` 共用 `Arc<Mutex<()>>` 串行操作锁；自动恢复写入前先持锁并在锁内重新读取已应用配置。
- P1 节点不可用或恢复读回不一致/失败时，将 P1 组指向 REJECT，并调用 EmbyBond `/__embybond/control` 设置真实暂停保护：阻止新聚合会话，已有活动会话尽量保持；恢复可用后解除。主动应用因 P1 失败时同样阻止旧核心继续调度新会话。
- 恢复写入后再次读取控制器复核实际节点绑定；任何绑定变化都会通知 EmbyBond 清空短期验证签名缓存和映射已验证集合；不修改 Clash 全局策略组、系统代理、TUN 或订阅。

### 5. 统一访问端口
- 三种启用模式统一使用 `http://127.0.0.1:18096`：只聚合时 EmbyBond 监听 18096 且不启动 EBCache；只缓存时 EBCache 监听 18096 且不启动 EmbyBond；聚合+缓存时 EBCache 监听 18096、EmbyBond 监听 18098 作为内部上游。
- 同步修改端口占用预检、核心健康检查、状态接口读取地址（按模式选择 18096/18098）、本地播放器地址可用性判断和失败回滚逻辑；只聚合模式不再依赖 EBCache 判断可用。

### 6. HTTP 状态读取与日志管理
- 桌面端移除自写 HTTP 响应/chunked 解析，改用共享 `reqwest::Client`（`.no_proxy()`、连接超时 350ms、请求总超时上限、响应体 2 MiB 上限）；状态轮询失败时在 `StatusCache` 保留上次有效数据并返回 `stale=true` 与 `cached_at`。
- 核心日志由管道读取线程写入滚动日志：每核心最多 `core.log`、`.1`、`.2` 共 3 个 5 MiB 文件；按行脱敏认证 URL 查询串、token/cookie/secret/password/authorization 等字段。

### 版本与验证
- 版本：Desktop 1.2.0；EmbyBond 0.5.19（sha256 `60eb8eea…`）；EBCache 0.3.1（sha256 `63c49561…`）。
- 已通过：`cargo test --lib` 5 项；EmbyBond `go test ./internal/proxy -run "Hedge|V0510|V055|V057"`；EBCache `go test ./internal/prefetch ./internal/proxy`；`build-cores.ps1` 应用补丁并编译双核心；`tauri build` 生成 v1.2.0 NSIS 安装包。
- 受验证时间预算限制，未在真实播放器中完整播放验证动态目标切换/Clash 节点掉线实况；相关行为以源码路径与单元/回归测试为依据，详见 `cores.lock`。

## v1.1.4（2026-12-28）

修复控制台「是否真正聚合」卡片显示“状态暂不可读 / 核心状态响应无法解析 / 状态读取失败，自动重试中”，但播放实际正常的问题。

### 根因

桌面端读取核心状态接口的 `http_get_local` 用裸 TCP 读取后直接截取 `\r\n\r\n` 后面的原始字节，没有处理 HTTP/1.1 的 `Transfer-Encoding: chunked`。正常播放时 EmbyBond 的 `/__embybond/status` 带有 200 条 recent_events、活动会话与分块日志，响应超过 2 KB 后 Go HTTP 服务改用 chunked 编码；原始 chunk 长度行混进 JSON，导致 `serde_json` 解析失败，界面误报状态不可读。EBCache 状态较小仍带 Content-Length，所以缓存卡片正常。

### 修复

- `supervisor.rs` 的 `http_get_local` 改为读取完整响应后按 HTTP/1.1 解析状态行、响应头和响应体：支持 `Transfer-Encoding: chunked`（含 chunk 扩展与分块边界）、`Content-Length` 和无长度响应；读取超时下限提高到 800 ms 避免大状态体被截断。
- 新增 Rust 单元测试 `parses_chunked_status_body`、`parses_content_length_status_body`。
- 修复后控制台可正常解析含活动会话/200 条事件的 EmbyBond 状态，显示“真正聚合中”、P1–P4 分线路有效交付/上游字节/分块成功失败数与聚合指标；核心仍为 v0.5.17。

### 播放流畅度与缓存预读优化

- 根因：播放初期 EBCache 前向预读缓冲为 0，而 EmbyBond 默认目标仅 1.5× 码率（约 14.6 Mbps），P1+P2 约 18 Mbps 已“达标”，调度器把 P3/P4 配额降为 0 并反复验证/恢复；相对 9.75 Mbps 媒体，净填充速度只有约 8 Mbps，填满约 226 MiB 保护缓冲需要近 4 分钟，这期间任何交付抖动都直接传到播放器造成卡顿。每次拖动进度后窗口重建也要重新经历这个慢填充过程。
- 桌面端目标倍率改为更高预读档位：稳健 2.0×、均衡 3.0×（默认）、极速 4.0×（写入运行时 `target_mode=custom` + `safety_factor`）。缓存未满时 EmbyBond 会积极调动 P1–P4 预读；EBCache 到达高水位后暂停读取，EmbyBond 随背压停止取流，稳态流量仍以播放码率为主。
- EmbyBond 单请求窗口 `window_mb` 8→16、`exit_concurrency` 4→6、`global_buffer_mb` 12→24，允许 4 线路更多分块同时在途并吸收乱序延迟，减少有序交付抖动；EBCache 预读读取块 `chunk_kib` 64→256，降低频繁小块读写开销。
- 控制台文案修正：“连续前向数据”改为“前向预读缓冲”；“丢弃”改为“滑窗回收”并说明这是播放位置前进后对更早历史缓存块的正常淘汰，不是缓存损坏或取流失败；“估计码率 / 保护时长”在 EBCache 未直接提供时，使用 EmbyBond 已识别的媒体码率与前向缓冲换算显示。

## v1.1.3（2026-12-28）

修复无强 ETag 源站在抽样校验模式下起播过慢、被播放器取消的问题（v1.1.2 实测：EmbyBond 在返回首字节前同步对 P1 做首/中/尾 3 个 64KiB 抽样，串行经高延迟代理耗时约 14.5 秒，qEmby 超时取消，表现为 `base content sample failed` 与反复卡顿）。

### 核心（EmbyBond 0.5.17）

- **抽样校验移出首字节路径**：`probeMetadataLazy` 不再在起播时同步抽样基线路；P1 只需 1 字节探测即可开始交付，抽样基线在调度器首次验证 P2–P4 时按需计算一次并被各候选共享。未验证通过的备用线路仍不会参与聚合，实体一致性门槛不变。
- **抽样窗口并发请求**：`sampleHashes` 的 prefix / middle / suffix 三个 64KiB Range 改为并发发起，进一步缩短 P2–P4 按需验证时间。
- 桌面端继续使用 `entity_validation=sampled` 与 EBCache `no_data_timeout_sec=20`。
- `go test ./internal/config ./internal/proxy` 全部通过；核心版本 0.5.17。

## v1.1.2（2026-12-28）

修复接入 `strm.6i6i6.com` 后播放反复卡顿/重连、P2–P4 无法参与聚合的问题。

### 根因

1. 桌面端生成 EmbyBond 运行时配置时把 `entity_validation` 固定为 `strict`。`strm.6i6i6.com` 源站不返回强 ETag，严格模式按设计把 P2–P4 全部以 `no strong ETag in strict mode` 排除，只剩 P1 单线；单线 `configured_aggregate=false`。
2. 桌面端给 EBCache 固定 `prefetch.no_data_timeout_sec=3`，而 EmbyBond 起播要先探测线路、抽样校验并取首个分块，实测首字节约 4–5 秒。EBCache 的 3 秒无数据看门狗在首字节到达前就取消上游请求（`upstream data timeout (no data received)`），播放器随后重试，形成“上游重连中 / 未命中缓存”循环卡顿。

### 修复

- `src-tauri/src/config.rs`：桌面端生成的 EmbyBond 配置改为 `entity_validation: "sampled"`。有强 ETag 的源站仍按严格 ETag 校验；没有强 ETag 的源站（strm 跳转/对象存储/CDN）会先对各线路首/中/尾各 64 KiB 做 SHA-256 抽样一致性校验，一致后才允许多线聚合，不一致的线路仍会被排除并回退。
- EBCache 运行时配置 `prefetch.no_data_timeout_sec` 由 3 提高到 20 秒，覆盖 EmbyBond 起播探测与抽样校验耗时，避免首字节到达前被看门狗误杀。
- 新增 `v1.1.2` 安装包/便携版（核心仍为 v0.5.16，无需重编核心）。

## v1.1.1（2026-12-28）

修复播放时媒体 302 跳转被直通绕过 EmbyBond 的问题（表现：控制台无聚合信息、EBCache 上游未连接，Clash Verge 连接记录显示播放器直接经 TUN 策略组访问 `strm.6i6i6.com`）。

### 根因与修复

- **根因**：媒体主机白名单之前是“逐字符精确匹配”。白名单填 `6i6i6.com` 时，实际播放 302 跳转到的 `strm.6i6i6.com` 未命中，EmbyBond 只能把 302 原样透传（`redirect_mode=pass-through`），播放器随即直连该域名，绕过了 18096/18098 聚合与缓存。
- **核心（EmbyBond 0.5.16）**：`media_hosts` / 重定向主机白名单改为支持子域名——填 `6i6i6.com` 自动覆盖 `strm.6i6i6.com` 等任意层级子域名，同时仍拒绝 `not6i6i6.com`、`6i6i6.com.evil.com` 形似域名；新增 `TestMediaHostMatchesSubdomains` 单测。
- **控制台诊断**：检测到 `redirect_mode=pass-through` 且有 `redirect_host` 且不在当前白名单时，在「核心事件与媒体主机诊断」顶部显示黄色警告与一键「加入白名单并应用…」按钮（走正常应用确认流程）。
- 配置引导第 2 步与高级设置文案同步说明：填主域名自动覆盖其子域名，只有跳到完全不同的其他域名才需补充白名单。

## v1.1.0（2026-12-28）

界面重构：新增「配置引导」6 步向导，复杂页面收进「高级设置」标签页，降低首次配置和日常修改的理解成本。

### 新增配置引导（默认首页）

按顺序一步步填写，每一步只展示必要信息和说明：

1. **服务器**：服务（Emby）/ 服务器地址 / 端口；地址与端口可分开填，也可粘贴 `https://域名:端口` 完整链接自动拆分，并实时预览最终地址。
2. **媒体地址（本机监听与媒体主机）**：解释程序只监听本机 `http://127.0.0.1:18096`（播放器填这个），不监听服务器或媒体域名；可选择媒体地址与服务器相同/不同。不同时只需填实际转发的媒体域名（可直接粘贴链接自动提取），程序会自动把媒体跳转改写到本机入口，并显示最终播放链路。保留其余多个媒体主机的提示（在高级设置里管理）。
3. **连接 Clash**：给出 Clash Verge Rev「设置 → 外部控制 / External Controller」的操作路径，填入地址+端口和密钥/Secret；点“下一步”立即验证控制器，出错会明确区分地址格式不对、连不上控制器（含检查混合端口 7890 的提示）、密钥不正确。
4. **扩展脚本**：给出 Clash Verge Rev「订阅」页右键正在使用的配置 →「编辑扩展脚本」→ 粘贴保存 → 点回配置应用的完整步骤；提供「复制完整扩展配置」一键复制按钮（带“已复制 ✓”反馈）和内容查看。
5. **测试连接**：自动测试并分类诊断失败原因——控制器地址错误、控制器连不上、密钥错误、扩展未生效（找不到 EmbyBond-P1..P4）、扩展不完整、扩展已生效但节点为 0；每种都提供返回对应步骤或重新测试按钮。
6. **线路与应用**：P1 主线路必选，P2–P4 勾选时自动连续启用；同一节点不可重复。点「测试并检查配置」会重新探测 Clash、核对所选节点仍在候选列表中并校验草稿，全部通过后才显示「应用并重启」。任何修改都会使检查失效并要求重新检查。

### 界面整理

- 顶部标签改为「配置引导 / 控制台 / 高级设置」；未应用配置时默认进入配置引导。
- 原有完整原始表单（模式、手动 SOCKS5、缓存、端口、多个媒体主机、目标/分配模式、开机自启、合并片段脚本）整理到「高级设置」，并在顶部加说明提示。
- 已验证配置后再次打开引导，若控制器验证时扩展已就绪，可直接跳到选择线路步骤；`applied` 配置存在且控制器正常时引导可直接显示在已就绪状态。
- 引导页与高级设置共享同一份草稿并双向同步，避免两个页面数值不一致。

### 其他修复

- **测试连接不再覆盖已保存密钥**：填错密钥测试失败时不会把之前正确的密钥覆盖；只有 Clash 鉴权通过后才写入 Windows 凭据管理器。
- 高级设置里改控制器地址/密钥/端口基址/工作模式/连接方式会同步重置引导页的验证状态，避免使用过期结论。

## v1.0.1（2026-12-28）

缺陷修复：Clash Verge Rev 控制器点“测试连接 / 读取节点”后，界面连接状态与节点列表不到 2 秒被清空。

### 修复内容

- **后台监控不再覆盖未应用草稿的探测结果**
  - 原因：后台监控每 4.2 秒检查一次 `settings.json`，在只保存了草稿、尚未点击“应用并重启”（`applied` 为空）时，会把 Clash 视图覆盖成“尚未应用配置”；前端每秒轮询又把该状态刷回界面，于是刚读到的扩展组、节点下拉列表被清空。
  - 现在本次会话“测试连接”成功后，监控线程按这份草稿做只读刷新（只读 `/version`、`/proxies`、`/connections`，不会改写 Clash 中的组选择）：控制器正常时节点列表持续可见；控制器断开时如实显示“无法连接”；点击“应用并重启”后切换到已应用配置的监控/自动恢复逻辑。
  - 只保存草稿改了控制器地址、端口基址或节点选择时，探测快照同步更新；切到手动 SOCKS5、只缓存或关闭模式后自动丢弃探测快照。
  - 测试连接失败的结果也会记录到后端状态，不再只在界面短暂停留。
- **界面轮询按实质变化重绘**
  - 仅当 Clash 视图的组、候选节点、选中项、提示等实质内容变化时才重建线路表格与节点下拉框（忽略“核对时间”的变化）；正在操作下拉框或输入框时推迟到失焦后重绘，避免每秒重建导致下拉被关闭、输入焦点丢失。
- 新增 3 个 Rust 单元测试覆盖上述监控行为（内置假控制器，不依赖本机 Clash）。

## v1.0.0（2026-12-28）

首个 Windows 桌面版本：Rust + Tauri 2 桌面层 + 两个 Go 核心 sidecar（EmbyBond、EBCache），中文界面，面向普通用户。

### 新增功能

- **桌面外壳（Tauri 2，Windows x64）**
  - 单实例运行；关闭主窗口默认最小化到托盘（托盘菜单：显示主窗口 / 启动服务 / 停止服务 / 退出）。
  - 深色中文界面，两个标签页：**控制台**、**配置与线路**。
  - 退出、托盘“退出”、停止服务时按顺序优雅停止核心并清理。
- **配置与运行时**
  - 四种工作模式：聚合 + 缓存（默认）/ 只聚合 / 只缓存 / 两者关闭。
  - 配置分为“草稿”和“已应用”两份：界面修改先自动存草稿，点击“应用并重启”才生效。
  - 运行时配置原子写入 `%LOCALAPPDATA%\EmbyBondDesktop\runtime\`，并保留 `.lastgood.json` 上次可用配置。
  - 默认固定端口：本地缓存入口 `127.0.0.1:18096`，聚合入口 `127.0.0.1:18098`；核心参数按方案固定（EmbyBond：chunk 512 KiB / window 8 MiB / exit_concurrency 4 / global_buffer 12 MiB / max_active_sessions 2 / probe_timeout 25 s / chunk_timeout 30 s / mapping_ttl 10800 s / max_mappings 512；EBCache：高水位 0.95 / 低水位 0.75 / chunk 64 KiB / pause 20 s / no_data 3 s / block 1024 KiB / backward 16 MiB / hot 64 MiB / max_sessions 1）。
  - 缓存容量可选 256 / 512（默认）/ 1024 / 2048 MiB；缓存模式可选混合缓存（默认）或纯内存缓存。
  - 目标模式：稳健 1.2× / 均衡 1.5×（默认）/ 极速 2.0×；分配模式：补足（默认）/ 均衡。
  - 媒体主机白名单（每行一个主机名，防跳转 SSRF；未填写时聚合模式不可应用），提供“填入 Emby 登录域名”快捷按钮。
  - 开机自启（当前用户 Run 键，默认关闭）。
- **Clash Verge Rev / Mihomo 模式**
  - 生成本机扩展脚本：新增 `EmbyBond-P1..P4`（select，首项 REJECT，包含 proxies 节点与 proxy-providers 的 use）与 `EmbyBond-In1..In4`（SOCKS5，`listen: 127.0.0.1`，端口为起始端口 +1..+4，默认 17891–17894，`udp: false`）；不改 mixed-port、DNS、规则、TUN 和已有策略组。
  - 脚本幂等；端口、名称冲突或同名但内容不同会抛错停止，不覆盖用户配置。
  - 提供“完整脚本”与“合并片段（已有脚本）”两种复制方式；界面内弹窗展示脚本内容并可一键复制。
  - 控制器地址仅允许本机回环（`http://127.0.0.1:<port>` / `localhost`）；访问控制器时不走系统代理（`no_proxy`）。
  - 控制器 secret 保存到 Windows 凭据管理器（`EmbyBondDesktop/clash-controller-secret`），不写入配置文件；支持“清除已保存密钥”。
  - “测试连接 / 读取节点”：读取专属策略组的实际候选节点，并核对控制器中扩展脚本/监听器是否已生效。
  - 应用时通过控制器把每条启用线路的节点写入对应 `EmbyBond-P*` 组并读回校验；停止/退出/回滚时尝试恢复应用前的组选择。
  - 后台监控控制器与组状态，发现被外部改动或扩展缺失时提示并尝试恢复。
  - 支持 2 线路（P1–P2）与 3–4 线路（展开 P3 / P4）。
- **手动 SOCKS5 模式**
  - 每条线路填一个独立的本地 SOCKS5 `host:port`；校验格式、去重、P1 必启用且 P2–P4 连续启用、禁止与扩展监听端口冲突。
- **核心进程管理（Supervisor）**
  - 顺序启动：端口预检 → 逐条线路本地 SOCKS5 入口真实 TCP 可达（trim 连续前缀）→ `embybond -check` → 启动 EmbyBond 并等待 `healthz` → 启动 EBCache 并等待 `healthz`；任一步失败清理已启动核心并回滚上次可用配置。
  - 顺序停止：先 EBCache 后 EmbyBond；stdin 发 `stop` 优雅等待，超时强制结束。
  - 看门狗：运行期间检测子进程退出；60 秒窗口内前 2 次异常退出自动重启（同一配置，并先停掉另一核心再按顺序重启）；第 3 次则停止自动恢复并进入失败状态提示。
  - 应用回滚：应用新配置的任一步失败时停止已启动的核心；若应用前有正在运行的配置，则从 `.lastgood.json` 还原运行时文件并重启上一份可用配置（界面同时提示新配置失败原因）；若恢复也失败或之前没有运行中的配置，则停在失败状态。
  - Job Object（`KILL_ON_JOB_CLOSE`）：桌面程序崩溃或被强杀时，子核心随进程终止，不残留端口占用。
  - 自动恢复：上次退出时处于运行状态时，下次启动自动按已应用配置启动核心；“停止服务”取消自动恢复。
- **控制台**
  - 本地地址条与复制按钮、核心服务状态/实例/配置版本/消息。
  - “是否真正聚合”：来自 `/__embybond/status`，区分上游取流字节与聚合有序有效交付字节，展示 `actual_aggregate` / 双出口 / 并行交付 / 各线路 EWMA、分块成功失败、最近错误；不把探测、校验、重试、对冲字节算作有效交付。
  - “是否真正预读（EBCache）”：来自 `/__ebcache/status`，分列有效缓存、连续前向、临时文件逻辑大小、内存热缓存、临时目录已用/预算、缓存状态、最近错误与未使用原因。
  - “分段吞吐”：客户端←EBCache、EBCache←上游/EmbyBond、EmbyBond←出口三段独立展示，绝不相加。
  - 核心事件（已脱敏）与媒体主机诊断计数、媒体跳转白名单拒绝原因、缓存核心最近错误。
  - 1 秒轮询（窗口隐藏时 5 秒），并监听后端 `core-state` 事件即时刷新。

### Go 核心补丁

- **EmbyBond（+ `patches/embybond-desktop.patch`）**
  - 新增最小桌面入口 `cmd/embybond-desktop`：复用 `config.Load/Finalize`、`proxy.NewServer`、统计落盘与关闭路径，不引入 `internal/admin`（LuCI/procd 管理栈）；支持 `-config` / `-listen` / `-check` / `-version`；stdin 收到 `stop/quit/exit` 或 EOF 时优雅关闭；过滤 `ErrAbortHandler` 日志；按缓冲区设置 Go 软内存上限。
- **EBCache（+ `patches/ebcache-desktop.patch`）**
  - `cmd/ebcache`：支持无控制台 Windows 进程通过 stdin（`stop/quit/exit` 或 EOF）优雅关闭，`sync.Once` 防重复关闭。
  - `internal/proxy`：`ResponseHeaderTimeout` 30 s → 60 s（覆盖 EmbyBond 探测预算，与 3 s 无数据 watchdog 分离）；会话创建失败原因附带安全化错误信息。
  - `internal/cache`：新增窗口文件大小估算、窗口统计、临时目录占用统计（仅统计专属目录内 `ebcache-*.dat`，含不可删除残留）。
  - `internal/stats` / `internal/session`：状态新增 `tempFileLogicalBytes`、`hotCacheBytes`、`tempDirUsedBytes`、`tempBudgetBytes`。
  - `internal/session`：会话创建串行化（旧会话完全释放后再建新窗口）；新增混合缓存临时文件预算（容量 + 1 个块），超预算时拒绝建窗并安全透传（不影响播放，后续请求自动重试）；`win == nil` 时触发重建。

### 构建与交付

- `scripts/build-cores.ps1`：复制源码 → 应用 patches → 交叉/本机编译 Go 侧车（`CGO_ENABLED=0`，`-trimpath -ldflags "-s -w"`）到 `src-tauri/binaries`，自动匹配 Rust host triple 命名。
- `scripts/build-desktop.ps1`：Tauri Release 构建 + NSIS 安装包 + 产物收集到 `dist\`（便携目录、便携 zip、安装包、扩展脚本示例、README、CHANGELOG）。
- `cores.lock`：记录核心 commit、二进制 SHA-256、工具链、验证与未验证项。
- `licenses/`：EmbyBond、EBCache 的 MIT 许可证原文。
- `examples/clash-verge-extension.js`、`examples/clash-listeners.yaml`：默认端口 17890 的扩展示例与手动监听器示例。

### 验证（v1.0.0 发布时）

- `scripts/build-cores.ps1` 从原始仓库全新复制 + 补丁 + 编译成功，产物哈希与 `cores.lock` 一致。
- EBCache 本地 fixture 冒烟测试 26/26 通过：预读推进、缓存命中（源站请求数不增加）、stdin `stop` 与 EOF 优雅退出（退出码 0）、退出后临时文件清理、残留文件超预算的中文诊断与安全透传。
- EmbyBond 侧车冒烟测试 8/8 通过：`-version`、`-check`、`healthz`、`status` 出口字段、无出口请求返回 502 不崩溃、stdin `stop` 优雅退出。
- Clash 扩展脚本 Node 测试 13/13 通过：生成 4 组 4 监听器、保留其他配置、幂等、Provider `use`、空节点、端口/名称冲突抛错。
- 桌面程序隔离环境冒烟测试 12/12 通过：启动自动恢复、按序启动双核心并通过 healthz、使用已应用的两条手动线路、EBCache 新诊断字段透出、runtime 配置与日志生成、强杀父进程后 Job Object 清理子进程且端口关闭。
- Release 构建与 NSIS 打包成功：`EmbyBond Desktop_1.0.0_x64-setup.exe`（约 6.86 MiB）；Release 版启动后截屏确认 WebView2 正常渲染中文界面。
- 未验证项：真实 Emby 服务器 + 真实 Clash Verge Rev 订阅下的端到端聚合播放/预读；NSIS 安装包在干净机器的安装/卸载流程；界面交互的逐项自动化测试。

### 已知限制

- Clash 控制器仅支持本机 HTTP，不支持 Clash Verge Rev 命名管道控制器（可用手动 SOCKS5 模式替代）。
- 仅提供 Windows x64 版本。
- 发布版使用 Rust GNU 工具链（host `x86_64-pc-windows-gnu`）构建。