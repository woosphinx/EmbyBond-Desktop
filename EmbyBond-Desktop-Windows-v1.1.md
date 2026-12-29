# EmbyBond Desktop for Windows 开发任务书 v1.1

版本 1.1 · 可直接交给开发 AI 执行 · 项目暂用名 EmbyBond Desktop

## 1. 本轮要交付什么

新建独立 Windows 项目。用户已有 Clash Verge Rev 和喜欢的 Emby 播放器，希望打开一个中文桌面应用，填一次 Emby 地址、指定 1–4 条出口、选择是否缓存，此后播放器始终只填同一个本地地址和原 Emby 账号。电脑独立工作，不依赖 OpenWrt。仅处理主动接入的 Emby 流量。

首版交付 Windows x64 可运行程序、可安装包、可复制的 Clash Verge Rev 扩展脚本和本地控制器接入向导、中文 README 和唯一 CHANGELOG.md。把运行所需的 Go 核心随包分发，用户不必安装 Go 或 Rust。未签名包明确标注。未经用户要求不发布、不修改生产路由器、不推送原仓库、不替用户覆盖订阅。

**验证总预算 5 分钟，所有自动测试、冒烟、重试合并计时。** 详见第 9 节。开发与首次安装工具链、编译打包单列，不得把反复构建算作开发来延长验证。

## 2. 可复用的源码与边界

| 模块 | 已核对的基线 | 工作范围 |
|---|---|---|
| EmbyBond | [63a700d](https://github.com/woosphinx/EmbyBond/tree/63a700d2d5e1317fe217400bea7642693d8425cb) | Emby API 转发、媒体地址映射、出口校验、Range 并发、有序交付、带宽调度 |
| EmbyCache | [8f1b8d9](https://github.com/woosphinx/EBCache/tree/8f1b8d96e4ac9cdb11877683f75d5ad0269eb9bb) | 主动预读、缓存、Seek、断点重连、播放器兼容 |
| Rust + Tauri 2 | Windows 桌面层 | 配置、托盘、启停、进程监管、状态汇总、打包 |
| Clash Verge Rev / Mihomo | 用户现有软件，外部依赖 | 代理协议、节点、订阅和网络路由 |

以这两个 SHA 为可复现起点，记录在 cores.lock。若使用更新提交，记录实际 SHA 和差异。保留两份 MIT 许可与版权声明。优先通过构建脚本抓取锁定源码或读取本地副本，补丁保存在新项目 patches/，不直接改用户原工程。禁止在第三个 Go 模块里跨仓库导入 internal 包。无需把 Go 重写为 Rust，也不引入第二个代理内核、VPN 驱动或系统服务。

## 3. 桌面架构与实际流向

采用一个桌面进程和最多两个独立 Go 子进程。Rust 只处理控制和状态，视频字节不经过 WebView 或 Tauri IPC。按请求方向看，播放器先请求缓存，缓存按需向聚合核心取流，聚合核心经指定 SOCKS5 出口获取媒体。

| 用户选择 | 127.0.0.1:18096 对播放器提供服务 | 内部上游 |
|---|---|---|
| 聚合 + 缓存（默认） | EBCache | EmbyBond 127.0.0.1:18098，再到 Mihomo |
| 只聚合 | EmbyBond | 直接连接各独立 SOCKS5 端口 |
| 只缓存 | EBCache | 原 Emby URL，按操作系统网络路由访问 |
| 两者关闭 | 停止本地服务 | 界面明确提示本地地址不可用，不额外开发第三套转发器 |

仅一条代理线路且希望使用缓存时，使用“聚合 + 缓存”并只启用 P1，按核心支持的单出口方式运行。现有 EBCache 的 HTTP Transport 显式关闭环境代理，单独使用时不能假设它会自动采用 Clash 系统混合端口。系统 TUN 可能改变实际路由，不自动启停 TUN，不把一个混合端口重复填四次当作多线路。

不要另加反向代理层。保留原有 Host、Location、媒体映射、认证、PlaybackInfo 和播放进度转发。播放器始终使用 18096，模式切换通过重启相关核心实现。状态界面明确提示会中断当前播放，改动先保存为草稿，用户点击应用才生效。

建议结构

```text
desktop/
  src/                      中文界面、状态视图、设置
  src-tauri/src/
    config.rs               校验、生成运行配置、原子替换
    supervisor.rs           启停状态机、子进程、故障恢复
    status.rs               两个核心状态 DTO 与汇总
    clash.rs                扩展生成、控制器鉴权、节点绑定与恢复
    commands.rs             最小化 Tauri 命令集合
  src-tauri/binaries/       构建时生成，不提交二进制
  scripts/build-cores.ps1
  examples/clash-listeners.yaml
  patches/  licenses/  cores.lock
```

## 4. 首版必做的 Clash Verge Rev 联动

**首次配置一次，日常在 Desktop 里选节点。** 用户无需手写 YAML、逐个开端口、切换全局节点或开启 TUN。仅缓存模式跳过向导。以下为开发要求，实际兼容性按安装版本记录。

### 4.1 首次接入

1. Desktop 生成一段可复制的 JavaScript。用户在 Clash Verge Rev 当前配置适用的扩展脚本中粘贴并应用一次。已有脚本先备份，提供合并片段，在原 main 返回最终配置前调用辅助函数，不能重复定义 main。仅首次安装、修改端口或切到未应用扩展的配置时需要重新应用。
2. Rust 后端尝试连接已知本机控制器。无法检测时，向导引导用户在 Clash 中确认或启用本地 API，填写地址及密钥。用户确认一次管理范围。若只有 Windows 命名管道，支持时用本机管道，否则提供本地 API 设置说明或手动端口模式。不要扫描端口、读取订阅文件或假设某个端口始终可用。
3. 在 Desktop 下拉选择具体节点，按需启用并排序。聚合至少选择 P1，其余依次添加，禁止重复。保存后复制播放器入口。日常重启自动核对并恢复，无需每次粘贴脚本。

### 4.2 扩展生成规则

按以下逻辑生成可直接使用的脚本。四个监听器固定绑定四个专属 select 组，启用几路由 Desktop 控制。示例端口可在生成前整组调整。仅绑定回环，保留原 mixed-port、DNS、规则、TUN 和已有组。

```js
function addEmbyBond(config) {
  const groups = config["proxy-groups"] || [];
  const listeners = config.listeners || [];
  const names = (config.proxies || []).map(p => p.name).filter(Boolean);
  const providers = Object.keys(config["proxy-providers"] || {});
  const nextGroups = [], nextListeners = [];
  for (let i = 1; i <= 4; i++) {
    const name = "EmbyBond-P" + i;
    const group = {name, type: "select", proxies: ["REJECT", ...names]};
    if (providers.length) group.use = providers.slice();
    nextGroups.push(group);
    nextListeners.push({name: "EmbyBond-In" + i, type: "mixed",
      listen: "127.0.0.1", port: 17890 + i, proxy: name});
  }
  // 实现时必须补齐下文的冲突检查与去重后再返回。
  return {...config, "proxy-groups": groups.concat(nextGroups),
          listeners: listeners.concat(nextListeners)};
}
function main(config) { return addEmbyBond(config); }
```

以上为生成模板。交付脚本必须先完整检查再合并。相同条目重复应用只保留一份，名称与现有节点或组冲突、端口被其他监听占用、已有同名条目内容不同均停止并提示。不得自动覆盖。检查系统端口时区分已归属本扩展的监听器。无节点时保持 REJECT，等 provider 就绪。不要把脚本中的首选项当成实际选择，Mihomo 可能恢复历史选择。卸载时引导撤销本扩展并重新应用。

### 4.3 控制器契约

- 后端只连接明确指定的本地控制器，TCP 限 127.0.0.1，禁用环境代理和重定向。密钥通过 Bearer 发送，持久化用 Windows 凭据管理器。界面确认属于 Desktop 自身的操作限制，不能承诺 Mihomo 密钥只有四组权限。前端不得获得通用 API 转发能力。
- GET /version 检查连通与鉴权，GET /proxies 核对四个专属组的类型、all、now。用组成员和实际出站类型筛出具体节点，排除策略组、DIRECT、REJECT、GLOBAL 等内置项。只向 UI 返回必要字段。区分控制器不可达、鉴权失败、脚本缺失、节点加载中和端口不可用。
- 仅允许 PUT /proxies/{URL编码后的专属组名}，请求体为 `{"name":"实际节点名"}`。写前确认目标仍在该组，已选中则跳过。写后读回 now，检查对应 mixed 入口 SOCKS5 握手。只将已核对且启用的连续线路写入 exits，api_exit 指向 P1。禁用线路从新配置移除，可在连接排空后将专属组设为 REJECT。
- 多组变更串行执行，保存旧选择，全部读回成功再提交本地配置。部分失败仅在当前值仍为本次写入值时尝试恢复旧选择，无法恢复就提示重新核对。禁止修改其他组、全局模式、重载整个配置或关闭所有连接。播放中修改默认下次播放生效，避免旧连接仍走原节点或中途切换出口。
- 启动、控制器重连、订阅刷新后重新核对，低频轮询并合并重复事件。控制器地址变更需重新确认。节点暂缺先等 provider 加载，确实失效显示线路和原名，禁止模糊替换或自动直连。P1 失效暂停新聚合，其他线路失效仅保留前面连续有效的线路，提示用户重排。控制器短时离线保留当前播放，不反复重启或继续盲写。
- 区分入口可用、组绑定已读回、实际出口已核实、本次有效交付字节。必要时只读 /connections 核对本应用连接链，证据不足显示未核实。端口不同不保证物理出口独立。
- 保留手动模式，允许填写已有独立本地 SOCKS5 端口，无需控制器，禁用自动选节点和恢复组绑定。不得静默降级。仅缓存模式不依赖 Clash。

- 上游限制多 IP、代理或并发取流时尊重其规则。不得伪造播放、绕过访问限制或解除媒体一致性校验。

## 5. 代码接入与配置契约

### 5.1 先编译命令行入口

在各自仓库根目录，使用各自 go.mod 要求的工具链。Windows PowerShell 示例，输出目录先创建并使用绝对路径。

```powershell
$env:GOOS = "windows"
$env:GOARCH = "amd64"
$env:CGO_ENABLED = "0"
# 在 EmbyBond 根目录
go build -trimpath -o "$out\embybond-x86_64-pc-windows-msvc.exe" ./cmd/embybond
# 在 EBCache 根目录
go build -trimpath -o "$out\ebcache-x86_64-pc-windows-msvc.exe" ./cmd/ebcache
```

这是拟执行命令，尚未证明两个入口在目标机均可编译。先读 cmd/embybond/main.go，它静态引入 internal/admin，运行时不开 -admin 不会消除编译依赖。若遇 Linux 专属 syscall、进程控制或路径依赖，只隔离报错处。必要时在 EmbyBond 模块内部新增 cmd/embybond-desktop 最小入口，复用现有配置加载、代理初始化、统计落盘与关闭流程，不复制调度器。不携带 LuCI、procd、UCI 或 Web 管理进程。

Tauri bundle.externalBin 指定 binaries/embybond 与 binaries/ebcache，编译产物带目标三元组后缀。按 Tauri 的运行时路径解析 sidecar，不依赖工作目录和系统 PATH。仅后端能启动这两个固定程序，参数使用独立字符串数组，不提供任意 shell 命令接口。

### 5.2 EmbyBond 运行配置

从 config/openwrt.example.json 识别字段，结合 internal/config/config.go 的默认值与 Finalize 生成。下方为字段示例，实际写入时替换域名和绝对路径，按当前核心校验要求补齐。启动前复用 -check，避免维护第二套复杂配置规则。

```json
{
  "listen": "127.0.0.1:18098",
  "origin": "https://emby.example.com",
  "api_exit": "127.0.0.1:17891",
  "exits": [
    {"name":"P1","socks":"127.0.0.1:17891"},
    {"name":"P2","socks":"127.0.0.1:17892"}
  ],
  "media_hosts": ["media.example.com"],
  "media_redirect_hosts": [],
  "mode": "smart",
  "target_mode": "balanced",
  "allocation_mode": "supplement",
  "aggregate": true,
  "entity_validation": "strict"
}
```

- socks 和 api_exit 均为 host:port，不添加 socks5://。exits 数组顺序定义优先级，保持配置槽位与运行出口的映射。P1 是默认 API 出口。P1 不可用时明确提示，禁止静默改走直连或把登录请求切换到另一个 IP。
- media_hosts 是实际媒体跳转主机，可能与登录域名不同。首版提供高级输入和未命中原因，不默认信任所有域名。不能聚合时允许使用核心原有安全透传，并明确显示单路透传。优先复用现有 media.go 中的探测与校验。
- target_mode 控制码率倍率，allocation_mode 控制补足或均衡，两者独立。智能模式优先读取核心已有媒体码率和推断结果。已知 20 Mbps、倍率 1.5 时目标约 30 Mbps。未知时标明回退来源。禁止用预读突发速度代替媒体码率。
- 保留现有 P1/P2 双核心策略、P3/P4 按缺口补足和逆序回收。不要宣称 P1 满足就必然不启用 P2。若要严格逐路模式，作为后续独立选项。桌面层不二次分片、不再计算配额、不根据节点名称判断成本。
- stats_file 显式设置为当前用户应用数据目录内的绝对路径。运行参数使用 -config <绝对路径>，保证与配置一致，检查 CLI 默认 flag 是否会覆盖 JSON。

### 5.3 EBCache 运行配置

```json
{
  "listen": "127.0.0.1:18096",
  "upstream": "http://127.0.0.1:18098",
  "cache": {
    "capacity_mib": 512, "mode": "hybrid",
    "block_kib": 1024, "backward_mib": 16, "hot_mib": 64
  },
  "prefetch": {
    "high_watermark": 0.95, "low_watermark": 0.75,
    "pause_timeout_sec": 20, "no_data_timeout_sec": 3
  },
  "session": {"max_sessions": 1, "idle_timeout_sec": 600, "stop_grace_sec": 15}
}
```

启动使用 -config <绝对路径>，运行时补上 cache.temp_dir。仅缓存模式将 upstream 改为真正的服务器 URL。保持 TLS 校验，不允许把 upstream 指回自己的监听器或形成环路。

**两套核心配合的三个重点**

1. 避免每个缓存块建立新 Range。保持长连接，只在必要的 Seek、恢复或暂停后重建。普通 GET 保持 200，单 Range 保持 206，HLS/DASH 等继续透明转发。
2. 检查 internal/session/prefetch.go。现有 3 秒计时还覆盖 OpenRange，EmbyBond 首次探测可能更慢。若发生起播重复取消，分离打开请求与已开始传输后的静默超时。前者结合上游实际探测预算设置，后者保留 3 秒。高水位主动等待不计时，不设整部影片总超时。重连从成功写入终点继续，保持实体一致。
3. 用户关注固定缓存总量。Windows 默认 512 MiB 混合缓存，256/512/1024/2048 MiB 可选。现有窗口内循环复用，但 Manager.Create 先新建、后关闭旧窗口，切换影片时新旧文件可能重叠。Windows 版要求单实例、单活动会话、专用目录和全局媒体临时文件预算。切换时串行保留新建资格，在释放 Manager 锁后取消旧写入、等在途 I/O 退出并删除旧文件，再申请新窗口。所有创建失败路径也要释放旧资源。未删残留计入预算，超额时停止新建并提示或安全透传。不得持 Manager 锁等待旧协程结束。可用独立创建互斥锁串行化并在重新加锁后复查 closed。不要清扫其他程序或用户目录。区分有效缓存、连续前向数据、临时文件逻辑大小和 RAM 热缓存，不能将其中一项冒充磁盘总占用。

## 6. 桌面进程、配置和故障处理

建议 Rust 实现单一 Supervisor，用命令队列串行处理 Start、Apply、Stop、Exit。配置版本号和运行实例 ID 随事件传递，忽略旧进程延迟退出事件。UI 不直接修改运行中的核心文件。

```text
Stopped → Starting → Ready → Stopping → Stopped
Starting / Ready → Degraded 或 Failed
Apply → 校验草稿 → 关闭旧实例 → 启动新实例 → 成功后保存
失败 → 清理本次子进程 → 恢复上一份可用配置一次 → 显示具体错误
```

- 配置写入 %LOCALAPPDATA% 下独立目录，分别存 settings.json、runtime、cache、logs。临时文件同目录写入后安全替换，保留上次可用配置。不要硬编码 Windows 账号或开发机路径。
- 单实例防止重复绑定和重复清理缓存。启用聚合先检查已配置的 SOCKS5 入口，启动 Bond，等待 /__embybond/healthz，再启动 Cache 并检查 /__ebcache/healthz。仅启动当前模式需要的进程。服务就绪与远端可播放分开显示，端口被占用时不能把其他进程识别为自己的。
- 关闭顺序为 Cache、Bond。Windows 子进程建议通过受控 stdin 停止命令或专用父子管道触发优雅退出，复用核心 Close 和统计落盘。原 CLI 依赖信号，不能假设 Windows 无控制台进程能收到 Unix 终止信号。超时只终止自己持有句柄的进程。使用 Windows Job Object 的关闭回收机制或等效方案防止孤儿进程。
- 核心崩溃可限次恢复，建议 60 秒最多两次。Clash 未启动时显示等待，低频重查本地端口，不反复拉起核心。用户手动停止后取消恢复。关闭窗口默认收至托盘，退出托盘才关闭整个应用。登录自启可选，默认关闭。
- 所有本地监听默认且首版固定 127.0.0.1。播放器内输入账号密码，桌面设置不保存。日志不包含原始播放 URL、映射 ID、Token、Cookie、请求体、订阅链接或代理密钥。前端无任意进程执行与文件读取权限，保留上游许可证。
- 首版不自动修改系统代理、TUN、防火墙、Clash 订阅和节点配置，不要求管理员权限。

## 7. 界面及可观测性

一个主窗口和托盘即可。首页依次提供上游服务器、工作模式、P1–P4、缓存容量与模式、保存并启动、复制播放器地址。提供“连接 Clash”和“复制扩展脚本”，每行显示节点下拉、启用、排序及绑定状态。P1/P2 默认展示，P3/P4 可展开。高级项包括媒体主机白名单、目标模式和分配模式。按用户排列顺序显示出口，不预设成本。

Rust 后端并行读取 /__embybond/status 与 /__ebcache/status，显式禁用系统代理访问回环。界面打开时每秒一次，隐藏时降低频率或停止，避免并发轮询堆积。读取失败保留最后成功时间并标记过期。以真实 JSON 和 Go struct 标签生成适配，不虚构字段。

| 用户需要判断 | 显示内容 |
|---|---|
| 程序是否正常 | 核心在线、等待 Clash、监听失败、代理不可达、启动失败原因 |
| 是否真正聚合 | 当前聚合或透传、目标及来源、各出口本会话有效流量和速率 |
| 是否真正预读 | cacheState、playbackUsingCache、contiguousForwardBytes、缓存占用、重连次数 |
| 卡顿发生在哪里 | 上游取流、聚合有序交付、缓存到播放器的交付分别显示，不相加 |

不把“服务运行中”当成聚合成功。也不把 EBCache 的 HTTP 已交付位置当成视频解码位置。禁止用本地突发读取速度推算影片码率。缺少可靠信息就显示未知。状态字段不全时优先保证播放链路。

## 8. 开发顺序与范围控制

1. **先做可运行链路。** 完成第 4 节脚本生成、绑定和恢复。 编译两个 Go CLI，按实际出口生成最小配置，用同一个播放器地址跑通两路聚合和预读。若无 Windows 或 Clash 环境，继续完成构建与本地模拟，记录缺少的实机证据。
2. **再做桌面壳。** 实现进程管理、三种工作模式、配置持久化、中文状态、托盘与安装包。保留 Go 核心独立更新能力。
3. **收尾。** 修复已经确认的 Windows 路径、启动、文件释放和进程退出问题，输出短说明与已知限制。不要扩展到订阅管理、播放器、转码或通用代理。

以后仅在真实使用表明有必要时，再做缓存水位联动。若实现联动，应由 Bond 独占线路决策权。缓存端只提供带会话标识、时间戳、连续可用字节与变化趋势的反馈。反馈缺失或过期时恢复原调度，避免两层控制器相互追逐。

## 9. 轻量验收与停止规则

**一个总计时器，累计到 300 秒立即结束验证并交付。** 不要求跑满，顺利时约 2–3 分钟。每项最多一次，只有失败且修复后才允许在剩余预算内定点复测一次。任一测试超时必须终止相应测试进程，不能挂在后台继续跑。

| 项目 | 上限 | 足够的证据 |
|---|---:|---|
| 联动与生命周期 | 60 秒 | 模拟两组选择读回、重复应用不增项、节点消失不误选， 生成配置有效、目标端口启动，退出后释放本应用端口 |
| 聚合与缓存 | 75 秒 | 一个可控媒体源，两个出口各有有效字节，数据顺序正确，限制下游读取后前向缓存增长。若 P1 足够，模拟限速制造缺口，不强行要求真实环境四路全开 |
| 缓存与恢复 | 75 秒 | 小容量临时窗口，切换一次媒体检查旧文件释放。模拟一次短停流，已有缓存能继续读，恢复后字节连续 |
| Windows 实机冒烟 | 60 秒 | 条件具备时打开一次播放器，确认登录、起播和实际出口。无条件则跳过并注明 |
| 余量 | 30 秒 | 只用于定位首个失败或一次短复测 |

使用现有短测试或一个本地小型 fixture，模拟场景使用小数据和可控时钟。不得重新跑完整 A–E 矩阵、全仓长测、循环测速、长时间断网、全量 race 或多部电影重复播放。不改生产网络，不把未运行写成通过。不要为了凑测试结果放宽断言。测试时间耗尽仍可完成代码和文档，明确列出未验证项，不重新启动计时器。

## 10. 交付格式

- 可安装或便携的 Windows x64 构建产物、源码、构建脚本、锁定版本及第三方许可。构建条件缺失时报告真实阻塞和最短复现命令。
- 一份 README，包含 首次接入、两出口示例、撤销扩展、手动模式、播放器地址、停止与卸载、如何恢复原 Emby 地址。一个 CHANGELOG.md 管理全部版本。
- 最终回复只写完成内容、运行方法、实际验证结果与用时、未解决问题。不要贴长日志。

## 11. 交给开发 AI 的提示词

请按本任务书直接开发 Windows x64 首版。先读第 4 节，用一次扩展安装完成四个固定入口，日常在 Desktop 下拉选节点。交付可粘贴的完整脚本，补齐模板缺失的冲突与幂等检查。保留手动端口模式、Go 双核心和统一播放器地址。不得改用户原有代理策略或生产环境。严格遵守第 9 节，所有验证累计最多 300 秒，缺实机就标明，禁止循环复测。按第 10 节交付。

## 技术依据

- [Mihomo API](https://wiki.metacubex.one/api/) · [Clash Verge Rev 扩展脚本](https://www.clashverge.dev/guide/script.html)


- [Mihomo listeners 通用字段](https://wiki.metacubex.one/config/inbound/listeners/) 和 [Tauri 2 sidecar](https://v2.tauri.app/develop/sidecar/)
- [EmbyBond 配置](https://github.com/woosphinx/EmbyBond/blob/63a700d2d5e1317fe217400bea7642693d8425cb/internal/config/config.go) · [入口](https://github.com/woosphinx/EmbyBond/blob/63a700d2d5e1317fe217400bea7642693d8425cb/cmd/embybond/main.go)
- [EBCache 入口](https://github.com/woosphinx/EBCache/blob/8f1b8d96e4ac9cdb11877683f75d5ad0269eb9bb/cmd/ebcache/main.go) · [缓存会话管理](https://github.com/woosphinx/EBCache/blob/8f1b8d96e4ac9cdb11877683f75d5ad0269eb9bb/internal/session/manager.go)

