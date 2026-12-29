# EmbyBond Desktop（Windows）

EmbyBond Desktop 是 EmbyBond 聚合核心与 EBCache 预读缓存的 Windows 桌面管理器。它把两条 Go 核心作为后台子进程管理，提供白底浅色、四页导航（概览 / 设置 / 播放记录 / 诊断）的中文图形界面：配置 Emby 地址与线路、从 Clash Verge Rev（Mihomo）读取节点并生成扩展脚本、一键应用、自动恢复、应用失败回滚与崩溃恢复，并在概览与诊断页展示“是否真正聚合 / 是否真正预读”的证据和分段吞吐。

> 适用人群：在 Windows 电脑上通过 Clash Verge Rev（或手动本地 SOCKS5）观看 Emby，并希望用多条线路叠加带宽、同时利用本地预读缓存减少卡顿的用户。
>
> 当前版本：**v1.3.2**（详见 [CHANGELOG.md](CHANGELOG.md)）。核心：EmbyBond 0.5.20 / EBCache 0.3.2（锁定提交与补丁校验见 `desktop\cores.lock`；可复现构建见 [docs/BUILDING.md](docs/BUILDING.md)）。
>
> 源码仓库：<https://github.com/woosphinx/EmbyBond-Desktop>（`main`）。

---

## 一、它是怎么工作的

```
Emby 客户端 / 播放器
        │  连接 http://127.0.0.1:18096（本地缓存入口，仅本机）
        ▼
  EBCache（预读缓存，127.0.0.1:18096）
        │  上游 http://127.0.0.1:18098
        ▼
  EmbyBond（多线路聚合，127.0.0.1:18098）
        │  经本地 SOCKS5 入口分发到不同节点
        ▼
  Clash Verge Rev 扩展监听器 127.0.0.1:17891–17894（EmbyBond-In1..In4）
  或 手动 SOCKS5 入口（host:port）
        ▼
  你的 Emby 服务器（https://…）
```

- **聚合 + 缓存**（默认）：两个核心按顺序启动（先 EmbyBond，后 EBCache），停止时按相反顺序优雅停止。播放器统一连接 `http://127.0.0.1:18096`；EBCache 内部经 `http://127.0.0.1:18098` 访问 EmbyBond。
- **只聚合**：仅启动 EmbyBond，直接监听 `http://127.0.0.1:18096`，不依赖 EBCache；播放器仍使用 `http://127.0.0.1:18096`。
- **只缓存**：仅启动 EBCache，直接连原 Emby，不做聚合；播放器连接 `http://127.0.0.1:18096`。
- **两者关闭**：不启动核心，播放器改用原 Emby 地址。
- **缓存水位联动（v1.2.1）**：聚合+缓存模式下，EBCache 通过本机只读接口 `/__ebcache/feedback` 提供连续前向缓存字节数、容量、实际前向高/低水位（`forward_high_watermark_bytes` / `forward_low_watermark_bytes`）、缓存耗尽等待次数与上游重连次数；`/__ebcache/status` 同时输出当前缓存会话与 `mediaSessionId`。EmbyBond 以 `消费速率 = 可信码率 × 播放倍速` 为统一口径计算保护时长、动态目标与倍率（`target = min(消费速率 × 倍率, 最大目标)`），并使用真实前向高水位计算最大保护时长与分界点缩放（均衡模式初始 <10s 3.0× / 10–30s 2.0× / 30–60s 1.5× / >60s 1.2×）。缓存不足时快速提高目标、缓存充足时逐步降低目标并优先释放 P4/P3；降档带 15% 滞回与 15s 延迟；缓存已满按真实前向高水位判定，达到高水位不因下游背压误触发补线；反馈缺失/过期/会话不匹配时恢复独立调度。线路启停始终只由 EmbyBond 决定。只聚合模式不配置该反馈，不依赖缓存核心。
- **验证结果复用（v1.2.1）**：媒体一致性验证结果与抽样哈希进入有容量上限、带 TTL 的短期缓存，键包含规范化源站身份（协议+主机+端口）、大小写敏感的媒体路径、总长度、可靠实体特征（仅强 ETag 或抽样内容哈希；弱 ETag `W/...` 与单独 Last-Modified 不足以复用）及线路绑定身份；不得仅凭路径+长度跨映射复用抽样哈希，并发相同验证合并执行。新增线路绑定验证代数 `currentVerificationGeneration`：节点绑定变化递增代数并清空验证缓存，旧验证任务即使晚到也无法写回结果或标记线路已验证，旧调度会话不能继续把失效验证用于新分块请求。
- **Clash 恢复与暂停保护（v1.2.0）**：后台自动恢复、主动应用、停止与回滚共用串行操作锁；P1 节点不可用时把 P1 组指向 REJECT 并通知 EmbyBond 暂停新聚合会话（已有播放连接尽量保持），恢复后复核实际绑定并在节点绑定变化时使验证缓存失效；不改 Clash 全局策略组、系统代理、TUN 或订阅。
- **本地接口与日志（v1.2.0）**：核心状态读取复用桌面已有 `reqwest`（禁止系统代理、总超时与 2 MiB 响应上限），读取失败保留上次有效数据并标记过期；核心日志按行脱敏（去掉认证 URL 查询串、Cookie/Token/Secret 等），每个核心滚动保留最多 3 个 5 MiB 文件。

桌面程序只监听本机回环地址，不对外网开放端口；Clash 扩展脚本生成的 4 个 SOCKS5 监听器也固定绑定 `127.0.0.1`，`udp: false`。

---

## 二、系统要求

| 项目 | 要求 |
| --- | --- |
| 系统 | Windows 10 / 11 x64 |
| WebView2 运行时 | 安装包会内嵌引导程序自动处理；便携版若系统缺少 WebView2 需自行安装 |
| Emby | 建议使用 HTTPS 地址（如 `https://emby.example.com`） |
| 线路来源 | Clash Verge Rev（开启外部控制器，默认 `http://127.0.0.1:9097`）**或** 任何本地 SOCKS5 入口 |
| 权限 | 普通用户即可（当前用户安装，无需管理员） |

---

## 三、安装与启动

本项目 `dist\` 目录（构建产物）中提供：

- `EmbyBondDesktop-v1.3.2-windows-x64\` 便携目录：双击 `EmbyBond Desktop.exe` 运行。
- `EmbyBondDesktop-v1.3.2-windows-x64.zip` 便携版压缩包。
- `EmbyBond Desktop_1.3.2_x64-setup.exe` NSIS 安装包（按当前用户安装，开始菜单与桌面快捷方式）。
- `screenshots\`：四个主页面（概览 / 设置 / 播放记录 / 诊断）的实际界面截图。
- `clash-verge-extension.js`：默认端口（17890 基准，实际 17891–17894）的 Clash Verge Rev 扩展脚本，可直接粘贴使用。

> 便携目录中必须保留 `embybond.exe`、`ebcache.exe`（以及可能的 `WebView2Loader.dll`）与主程序在同一目录，不要单独复制主程序。

关闭主窗口默认最小化到系统托盘（后台继续运行核心）；通过托盘菜单或左侧栏底部“退出程序”可停止核心并退出程序，顶部“启动服务 / 停止服务”按钮按当前状态切换。

---

## 四、界面与快速上手

主界面为统一浅色主题（背景 `#F6F7F9`、白色卡片、主色 `#527CA3`、低饱和状态色），左侧为四个一级导航：**概览 / 设置 / 播放记录 / 诊断**，底部为“配置引导”和“退出程序”。常用功能直接可见，专业与低频信息收进诊断页和折叠区。

### 快速上手（配置引导，三步）

首次使用（尚未应用配置）时程序默认进入 **配置引导**；已完成配置的用户默认进入“概览”，需要时可在左侧底部点击“配置引导”重新打开。引导已精简为三步：

1. **第 1 步 · 连接 Emby 与媒体地址**：填写服务器地址（如 `wfc.vban.xyz` 或直接粘贴 `https://wfc.vban.xyz:443`）和端口（默认 443）。程序只在本机监听 `http://127.0.0.1:18096`（仅当前电脑可用，电视/手机不能填该地址），不监听你的服务器域名。若实际承载播放的媒体域名与登录服务器不同（例如登录 `wfc.vban.xyz`、媒体 `6i6i6.com`），选择「不一样，单独填写」并填媒体域名（可直接粘贴链接自动提取域名）。聚合模式要求服务器地址为 HTTPS。
2. **第 2 步 · 连接 Clash 并选择线路**：在 Clash Verge Rev「设置 → 外部控制」复制地址端口（通常 `127.0.0.1:9097`）与密钥，点“验证控制器连接”。控制器和密钥正确但扩展未生效时，页面会展开扩展脚本安装说明：在 Clash Verge Rev 的「订阅」页对配置右键 →「编辑扩展脚本」，复制完整扩展配置粘贴保存并应用，再点“重新验证”。验证通过后自动跳过安装说明并列出 P1–P4：P1 必选（主线路），需要叠加再勾选 P2–P4（必须连续启用且节点互不相同，默认自动选中 P1 第一个候选节点）。若播放时还会 302 跳到其他媒体域名，可到「设置 → 服务器 → 媒体主机白名单」补全。
3. **第 3 步 · 选择缓存与调度并应用**：选择缓存容量（256 / 512 / 1024 / 2048 MiB）与缓存模式、调度预设（稳健 / 均衡 / 极速）和分配方式（优先级补足 / 均衡分配）。页面会汇总配置并检查；通过后点击“应用并重启”，程序先校验配置、写入 Clash 策略组选中项并读回验证，再顺序启动核心，任一步失败自动恢复上一份可用配置。最后在 Emby 客户端/播放器里填 `http://127.0.0.1:18096` 即可观看。

扩展脚本说明：只新增 4 个策略组 `EmbyBond-P1..P4` 与 4 个监听器 `EmbyBond-In1..In4`（端口 17891–17894，基准端口 17890 可在「设置 → 线路 → Clash 连接设置」折叠区修改），不改 mixed-port、DNS、规则、TUN 和已有策略组；组内第一个成员是 `REJECT`（未绑定前不转发）；重复应用幂等；端口/名称冲突会抛错停止。扩展已安装且验证通过时，引导会直接跳过安装说明。

### 设置页面（五个二级分类）

设置页左侧为二级导航，底部为统一的草稿与应用栏（未修改时“已应用”按钮禁用；修改后提示“存在未应用的更改”；字段校验失败在对应输入附近显示原因；正在播放时应用前会提示可能中断播放）：

- **服务器**：Emby 服务器地址、工作模式（聚合 + 缓存 / 只聚合 / 只缓存 / 关闭，仅显示当前模式需要的设置）、媒体主机地址与白名单。
- **线路**：Clash Verge 自动选节点或手动 SOCKS5 模式；P1–P4 集中在同一张可编辑表格内（启用、线路、节点、单行状态、排序），不重复显示节点名称、控制器核对结果和本地端口。Clash 控制器地址、密钥、扩展脚本和基础端口收进“Clash 连接设置”折叠区；正常连接时只显示“已连接”和“重新配置”按钮。
- **缓存**：缓存容量、缓存模式（混合缓存 = 磁盘临时文件 + 内存热缓存；纯内存 = 仅 RAM，不落盘），并明确说明缓存采用固定容量循环存储。
- **调度**：稳健 / 均衡 / 极速三档预设与优先级补足 / 均衡分配两种线路分配方式；动态倍率算法细节收进帮助说明。
- **常规**：登录 Windows 后自动启动、启动到托盘、数据目录（折叠）与软件/核心版本，主界面不直接展示完整本地路径。

### 手动 SOCKS5 模式（没有 Clash 控制器时）

在「设置 → 线路」把连接方式切到 `手动 SOCKS5 端口`，为 P1（及连续启用的 P2–P4）各填一个**互不相同**的本地 SOCKS5 地址（如 `127.0.0.1:1081`、`127.0.0.1:1082`）。如果你在用 Clash Verge Rev，可以参考 `examples/clash-listeners.yaml` 自己配置 4 个本地 SOCKS 监听器，然后在这里填对应的端口。此模式不依赖外部控制器和 secret。

> 说明：Clash Verge Rev 默认仅提供命名管道控制器（`verge-mihomo` 命名管道），本程序**只支持 HTTP 控制器**（`http://127.0.0.1:<端口>` / `localhost`），请确认已在 Clash Verge Rev 开启 HTTP 外部控制器；若只有命名管道，请使用手动 SOCKS5 模式。

---

## 五、四个页面怎么看

### 1. 概览
日常查看服务、播放、缓存及线路状态，从上到下依次为：
- **服务状态**：运行中 / 已停止 / 异常、当前工作模式、Clash 连接状态（手动 SOCKS5 模式不显示无关的 Clash 状态）、本机播放器地址及复制按钮（明确提示该地址仅当前电脑可用）。顶部按钮按当前状态切换“启动服务 / 停止服务”；只有需要用户处理的异常（启动失败、降级运行）才在本页提示，点击可直达诊断详情。
- **核心播放指标**：按当前生效工作模式展示——聚合＋缓存显示媒体码率、实际聚合交付速度、动态目标带宽、估计缓存保护时长四项大号实时指标；只聚合隐藏缓存卡片并显示前三项；只缓存显示上游速度与播放器交付速度（以 EBCache 的 `mainPlaybackActive` 等真实状态判断播放活动）；关闭模式仅显示服务已停止。聚合＋缓存会综合两个核心的活动状态，缓存正在向播放器交付而聚合核心暂未取流时显示“正在播放 · 缓存供给”，不会误报等待播放。单位以小字显示，不在主卡片堆积会话 ID、字段名、算法来源或英文错误码。
- **缓存状态**：一张横向缓存卡片，展示当前前向缓存字节数、实际前向缓存高水位、按真实可用前向高水位计算的进度条、固定缓存池容量、缓存状态与当前动态倍率；缓存保护时长只在核心指标卡片中突出显示一次。
- **线路状态**：P1–P4 四行统一表格（线路 / 节点 / 状态 / 当前速率 / 本次有效流量）。状态以核心返回的调度状态为主要依据（`working` 工作中、`standby` 待命、`verifying` 验证中、`cooldown` 恢复中、`excluded` 校验未通过、`disabled` 已关闭、`degraded/fault` 异常或不可用、`gate_state=draining` 正在退出），仅用该线路的 `active` 与在途任务辅助判断，不再以累计交付字节或历史吞吐推断当前是否工作；未知状态安全回退为待命。
- **本次播放流量分布**：线路表格下方的横向堆叠进度条，按当前媒体会话各线路的有效交付字节展示 P1–P4 占比及 P1+P2、P3+P4 合计占比（P1 `#6488AD`、P2 `#9BB7D0`、P3 `#C4AD87`、P4 `#DFCCAB`）；不计入探测、验证、重试和无效 Hedge 流量。无有效流量时显示“等待播放”，不计算虚假百分比；历史会话与当前会话严格区分。
- **当前调度说明**：一行中文描述当前调度决策（如“P1、P2 已满足目标，其他线路待命”），点击“查看详情”展开调度原因、目标、倍率、缓存水位反馈等。
- **状态过期处理**：核心状态接口读取失败时保留上一次有效数据，对受影响的服务状态、指标、缓存、线路与流量分布明确标记为过期（线路速率与流量显示“—”），并显示统一的低饱和度橙色提示“状态更新暂时中断，正在重新连接核心。”；恢复正常读取后自动移除，不把过期数据当作实时速度或实际线路运行状态。
- **无播放状态**：显示“等待播放”，实时指标为 0 或未知，最近一次历史会话不会冒充当前实时速度；等待期间的缓存反馈未匹配、上游未连接、线路待命等正常现象使用中性状态，不显示为故障。
- 概览已做紧凑化处理：优先保证 1120×880 窗口内完整显示核心运行信息，960×660 窗口内无横向溢出并允许必要的纵向滚动。

### 2. 设置
见上文“设置页面（五个二级分类）”。所有修改共用一份草稿与已应用配置，保存草稿不会立即生效，需点击底部“应用并重启”。

### 3. 播放记录
展示最近 20 次有效播放诊断摘要（单文件不超过 2 MiB，全部时间为本地时间）。默认表格列为播放时间 / 媒体码率 / 首字节耗时 / 平均缓存保护 / P3/P4 流量占比；点击任意一行展开完整诊断信息：传输时长、各线路有效交付流量与占比、动态倍率变化、缓存耗尽等待、上游重连、关键分块救援与重试次数、会话结束原因，并可“复制诊断摘要”。客户端主动取消请求（`canceled` 等）归类为“播放器主动结束（非故障）”，不记为播放失败。

### 4. 诊断
集中展示低频技术信息，按五类锚点组织：
1. **核心服务与进程**：状态机阶段、生效模式、两个核心进程 PID、生效线路、运行实例/配置版本、启动时间、原始路径信息（折叠），以及**构建信息**（Desktop/核心版本与完整 Commit、official/development 构建类型、协同协议目标范围与 `pending-upstream` 状态、补丁 SHA-256、二进制 SHA-256、工具链版本；数据来自嵌入的 `build-info.json`）。
2. **Clash 控制器和线路核对**：控制器状态、Mihomo 版本、核对时间，以及 4 个 `EmbyBond-P*` 组的组选中节点、候选数量、入口端口和出口核对结果。
3. **调度器及媒体会话**：聚合结论（真正聚合 / 单路透传 / 未启用聚合）、会话表（调度状态、EWMA 速率、本会话有效交付、上游字节、分块成功/失败、最近错误）、调度目标来源与缓存反馈样本等。
4. **缓存详细统计**：临时文件逻辑大小、内存热缓存（RAM）、临时目录占用与预算、上游连接/重连、媒体会话匹配、缓存水位反馈有效率、累计命中/滑窗回收、异常标记、最近错误，以及三段链路独立吞吐（客户端←EBCache、EBCache←上游/EmbyBond、EmbyBond←各出口，绝不相加）和媒体诊断。
5. **核心事件及运行日志**：合并 EmbyBond 最近事件、EBCache 错误/状态与桌面核心消息；支持按核心分类（EmbyBond / EBCache / 桌面端）与错误级别（错误 / 警告 / 信息）筛选及一键复制，保留隐私脱敏；媒体跳转主机未命中白名单时给出拒绝原因与跳转主机名并提供“加入白名单并应用”按钮。

---

## 六、行为与安全细节

- **配置草稿与应用**：界面中的修改会先存为草稿（`settings.json` 的 `draft`），只有点“应用并重启”才生效；启动核心始终使用“已应用”的配置。
- **自动恢复**：上一次退出时服务处于运行状态，则下次启动程序会自动按上次已应用的配置启动核心（点击“停止服务”会取消自动恢复）。
- **看门狗与崩溃恢复**：运行期间看门狗每 0.9 秒检查两个核心子进程；某个核心异常退出时，60 秒窗口内前 2 次会自动重启（同一配置，同时重启另一核心保证顺序）；窗口内第 3 次异常退出则停止自动恢复并进入“失败”状态提示，不会无限重启。应用新配置失败时的回滚见上一节。
- **优雅停止**：停止服务时向核心 stdin 写入 `stop`，核心优雅关闭；超时（bond 约 2 秒 / cache 约 3 秒）才会强制结束。核心侧在 stdin 收到 `stop/quit/exit` 或管道关闭（父进程退出/崩溃）时也会自行优雅退出。
- **Job Object**：两个核心子进程都加入带 `KILL_ON_JOB_CLOSE` 的 Windows Job Object，即使桌面程序崩溃或被强制结束，子进程也会被系统自动结束，不会残留占用端口。
- **Clash 控制器密钥**：只保存在 Windows 凭据管理器（目标名 `EmbyBondDesktop/clash-controller-secret`），不会写入 `settings.json` 或运行时配置文件；界面可“清除已保存密钥”。
- **控制器地址限制**：只允许 `http://127.0.0.1:<port>` 或 `http://localhost:<port>`，并且访问控制器时不走系统代理。
- **应用退出时恢复选择**：Clash 模式下退出或停止服务时，会尝试把 `EmbyBond-P*` 组恢复到应用前的选择（原为 REJECT 则恢复 REJECT）。
- **临时缓存预算**：混合缓存模式使用专用临时目录 `%LOCALAPPDATA%\EmbyBondDesktop\cache\temp`，预算 = 缓存容量 + 1 个块（1 MiB）。目录中残留的 `ebcache-*.dat`（例如被其他进程占用暂时删不掉）会计入已用并占用预算；预算不足时核心会**拒绝新建缓存窗口并自动安全透传**（播放不受影响），控制台会显示中文原因。预算恢复后下一次请求可自动重试缓存。只统计该专属目录内的 `ebcache-*.dat`，不会触碰无关文件。
- **数据目录**：`%LOCALAPPDATA%\EmbyBondDesktop\`
  - `settings.json`（草稿与已应用配置）
  - `runtime\embybond.json`、`runtime\ebcache.json` 及各自的 `.lastgood.json`
  - `cache\temp\`（混合缓存临时文件）
  - `logs\embybond.log`、`logs\ebcache.log`（核心日志，超过 5 MiB 时轮转重开）
  - `stats\embybond-traffic.json`（按线路累计流量，由 EmbyBond 写入）
- **开机自启**：可选（默认关闭），仅写入当前用户 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`。
- **单实例**：重复启动会唤醒已运行的主窗口。

---

## 七、常见问题与故障处理

| 现象 | 可能原因与处理 |
| --- | --- |
| 提示端口被占用（18096 / 18098 / 17891–17894） | 关闭之前的 EmbyBond/旧核心进程；或确认 Clash Verge Rev 中没有被其他程序占用的同端口监听器；必要时修改扩展脚本的监听起始端口并重新粘贴脚本。 |
| Clash 控制器 401 / 无法连接 | 检查 Clash Verge Rev 是否开启 HTTP 外部控制器（默认 127.0.0.1:9097）与 secret 是否一致；本程序不支持命名管道控制器。 |
| 扩展脚本冲突报错 | 配置里已存在同名 `EmbyBond-P*` / `EmbyBond-In*` 但内容不同，或端口被其他监听器占用。脚本不会覆盖冲突项，请调整起始端口或清理旧条目。 |
| 节点列表为空 / 选不到节点 | 订阅节点尚未加载：在 Clash Verge Rev 重载配置/扩展脚本后，回到桌面程序点“测试连接 / 读取节点”。 |
| 提示线路不可达 | 启用的 P1–P4 本地 SOCKS5 入口需能 TCP 连通，且 P2–P4 必须连续启用；手动模式不要重复填同一端口。 |
| 提示媒体主机未命中白名单 | 在“事件与媒体主机诊断”里查看被拒的跳转主机名，把它加入 `媒体主机白名单` 后重新应用。 |
| 能播放但“是否真正聚合”显示未聚合 | 只有单线路可用、节点出口相同、或服务器/媒体不支持范围请求等。查看会话表各线路分块成功/失败与最近错误。 |
| 缓存状态为 `not_using_cache` 且原因是预算不足 | `cache\temp` 里有删不掉的残留 `ebcache-*.dat`（可能某播放器/进程仍占用）。关闭占用该文件的程序，或退出程序后手动删除该目录中的残留文件。预算不足期间播放会被安全透传，不受影响。 |
| 程序意外退出 | 直接重新打开即可；子核心会被系统一并清理，下次启动可自动恢复。若运行中核心在 60 秒内连续异常退出 3 次，看门狗会停止自动恢复并提示失败，此时请查看 `logs\` 中对应核心日志后点“启动服务”重试。 |
| 卸载/迁移前 | 在托盘或界面点“退出”停止服务；如需彻底清理，卸载后手动删除 `%LOCALAPPDATA%\EmbyBondDesktop`。 |

---

## 八、已知限制与未验证项

- **仅支持 HTTP 控制器**：不支持 Clash Verge Rev 的命名管道控制器；控制器地址仅限本机回环。
- **仅 Windows x64**：本版本不提供其他平台产物。
- **构建工具链**：本机验证使用 Rust `stable-x86_64-pc-windows-gnu`（1.100.1）构建，侧车文件按 host triple 命名为 `*-x86_64-pc-windows-gnu.exe`；如改用 MSVC 工具链，`scripts\build-cores.ps1` 会按 rustc host 自动匹配 triple。发布目录中已将侧车拷贝为 `embybond.exe` 与 `ebcache.exe` 与主程序放在一起。
- **可复现构建与核心锁定**：正式构建按 `desktop\cores.lock` 的完整 Commit SHA 拉取两个权威核心到项目内缓存、校验版本与协议声明并应用 SHA-256 校验通过的补丁，不依赖开发者绝对路径；离线构建与本地核心联调（标记 development）说明见 [docs/BUILDING.md](docs/BUILDING.md)。
- **未验证项（如实说明）**：
  - 未在真实 Emby 服务器 + 真实 Clash Verge Rev 订阅节点上完成端到端聚合播放与预读实测（需要你的 Emby 账号、节点与可播放媒体）；
  - NSIS 安装包仅在本机构建产出，未在干净的 Windows 机器上验证安装/卸载全流程；
  - 桌面程序的自动化冒烟测试验证了启动自动恢复、双核心按序启动与健康检查、运行时配置生成、状态字段透出、强杀父进程后 Job Object 清理子进程；界面点击交互未做逐项自动化测试。
- 概览、播放记录与诊断页不展示任何完整 URL/Token/Cookie；如你在白名单或配置中填写了私有域名，它们只保存在本机 `%LOCALAPPDATA%\EmbyBondDesktop\settings.json` 中。

---

## 九、从源码构建与测试（开发者）

目录概览（`desktop\`）：

```
desktop\
  src\                  前端静态页面（index.html / style.css / app.js / icon.png）
  src-tauri\            Rust 后端（Tauri 2）
    src\main.rs         程序入口
    src\lib.rs          Tauri 初始化、托盘、窗口事件、退出清理
    src\config.rs       设置模型、校验、运行时配置生成、原子写入
    src\winutil.rs      Job Object、凭据管理器、开机自启
    src\supervisor.rs   侧车解析、端口预检、顺序启停、健康门禁、看门狗与回滚
    src\clash.rs        扩展脚本生成、Mihomo 控制器客户端、节点绑定/恢复/监控、SOCKS5 握手
    src\status.rs       并发拉取两个核心 status
    src\commands.rs     Tauri command 与自动恢复（Bootstrap 下发 build_info）
    src\build_info.rs   嵌入 build-info.json 并做安全降级
    binaries\           构建出的 Go 侧车（embybond/ebcache 的 *-<triple>.exe，不提交）
  scripts\
    prepare-cores.ps1   按 cores.lock 拉取/校验核心源码与补丁（支持 -Offline / -Dev*）
    build-cores.ps1     调用 prepare-cores → 编译 Go 侧车 → 生成 build-info.json
    build-desktop.ps1   始终校验核心 + Release 构建 + NSIS 安装包 + 收集产物到 dist\
    test-ebcache-fixture.py  EBCache 本地 fixture 冒烟测试（预读/命中/优雅停止/预算残留）
    test-embybond-sidecar.py EmbyBond 侧车冒烟测试（-version/-check/healthz/status/stdin stop）
    test-desktop-smoke.py    桌面程序冒烟测试（隔离 LOCALAPPDATA、自动恢复、Job Object 清理；需要 18096/18098/18791/18792 端口空闲）
    test-clash-extension.js  Clash 扩展脚本测试（Node）
  patches\              对 EmbyBond / EBCache 的最小补丁（统一 diff，SHA-256 登记在 cores.lock）
  examples\             扩展脚本与监听器 YAML 示例
  licenses\             两核心的 MIT 许可证
  cores.lock            lockVersion 2：核心仓库/版本/完整 Commit/协议范围/补丁校验/工具链/验证记录
  build-info.json       最近一次 build-cores 生成的构建清单（Rust include_str! 嵌入；dist 同步携带）
docs\
  BUILDING.md           新电脑构建说明、离线/开发构建、验证记录与未验证项
  CORE_UPDATE_SOP.md    后续更新核心版本的标准操作流程
  UPSTREAM_PATCH_BACKLOG.md 核心补丁逐项分类与待上游合入清单、协议状态
```

### 1. 构建 Go 侧车核心（按 cores.lock 自动定位）

```powershell
# 默认：读取 desktop\cores.lock → 拉取/复用锁定 Commit 缓存 → 校验版本/协议/补丁 → 编译 → 生成 build-info.json
pwsh -File .\desktop\scripts\build-cores.ps1
# 已有正确缓存时离线构建（不访问网络）
pwsh -File .\desktop\scripts\build-cores.ps1 -Offline
# 本地核心联调：显式指定开发源码，build-info 标记 development（只读复制，不修改开发目录）
pwsh -File .\desktop\scripts\build-cores.ps1 -DevEmbyBondSrc ..\EmbyBond -DevEBCacheSrc ..\EBCache
# 兼容旧参数名 -EmbyBondSrc / -EBCacheSrc（同样按开发构建处理）；也可指定 -GoExe / -GitExe / -CacheDir
```

- 需要 Git、Go 1.23+（验证为 go1.27.5）、Rust 工具链（build-info 记录版本；编译侧车本身只需 Go/Git）；工具按 PATH → 环境变量（`EMBYBOND_GIT` / `EMBYBOND_GO`）→ `%LOCALAPPDATA%\EmbyBondBuildTools` 探测，不再硬编码开发者用户名。
- 官方缓存位于 `desktop\build\core-cache\<core>\<full-sha>`，工作副本位于 `desktop\build\cores-src`；修改缓存或本地源码不会被静默接受，HEAD/工作树/版本/补丁任一不符即报错。
- 补丁 SHA-256 与 `cores.lock` 不符、`patches\` 存在未登记 `.patch`、Desktop/核心版本或两个核心的 `protocolRange` 与顶层声明不一致时，脚本明确报错退出。完整故障处理与更新流程见 [docs/BUILDING.md](docs/BUILDING.md) 与 [docs/CORE_UPDATE_SOP.md](docs/CORE_UPDATE_SOP.md)。

### 2. 构建桌面程序与安装包

```powershell
cd .\desktop
npm ci                       # 安装 @tauri-apps/cli（仅首次）
pwsh -File .\scripts\build-desktop.ps1
```

- `build-desktop.ps1` 每次都会先执行 `build-cores.ps1` 校验并构建核心（不再允许 `-SkipCores`），再把 `build-info.json` 放进便携目录、zip 与 `dist\`；支持透传 `-Offline`、`-DevEmbyBondSrc` / `-DevEBCacheSrc`；
- 需要 Rust 工具链（验证为 rustc/cargo 1.100.1，host `x86_64-pc-windows-gnu`）、Node.js（运行 Tauri CLI）；GNU 工具链构建机需要 `windres/dlltool` 等 binutils（工具链 `bin` 目录会自动加入 PATH），这些只影响构建环境，不随应用分发；
- 输出在 `desktop\dist\`；`-PortableOnly` 可跳过 NSIS 只出便携版（仍先校验核心）；
- 核心补丁分类与待上游合入项见 [docs/UPSTREAM_PATCH_BACKLOG.md](docs/UPSTREAM_PATCH_BACKLOG.md)；协同协议权威文档 `docs/cache-feedback-v1.md` 尚未合入 EmbyBond 上游，当前 `protocol.status=pending-upstream`，保留现有本机反馈方式。

### 3. 测试

```powershell
# EBCache 本地 fixture 冒烟（26 项断言；需要 Python 3）
python .\desktop\scripts\test-ebcache-fixture.py --exe .\desktop\src-tauri\binaries\ebcache-x86_64-pc-windows-gnu.exe

# Clash 扩展脚本逻辑测试（13 项断言；需要 Node.js）
node .\desktop\scripts\test-clash-extension.js .\desktop\examples\clash-verge-extension.js

# EmbyBond 侧车冒烟测试（8 项断言；需要 Python 3，占用 18098 端口）
python .\desktop\scripts\test-embybond-sidecar.py .\desktop\src-tauri\binaries\embybond-x86_64-pc-windows-gnu.exe

# 桌面程序冒烟测试（12 项断言；需要 Python 3，会临时占用 18096/18098/18791/18792）
python .\desktop\scripts\test-desktop-smoke.py '.\desktop\dist\EmbyBondDesktop-v1.3.2-windows-x64\EmbyBond Desktop.exe'
```

`cores.lock` 的 `verification` 字段与本轮记录见 [docs/BUILDING.md](docs/BUILDING.md) 第 7 节（2026-12-29 共享核心与可复现构建改造的有限验证结果及未验证事项）。

---

## 十、许可与致谢

- EmbyBond：MIT License，仓库 <https://github.com/woosphinx/EmbyBond>，锁定提交 `48d7e4d135b284089309e4dae8b3a5613596d4bb`（核心版本 0.5.20）+ `patches\embybond-desktop.patch`。
- EBCache：MIT License，仓库 <https://github.com/woosphinx/EBCache>，锁定提交 `c98230b4bd00ff6a4aeb12eaa219e8e16a3951dd`（核心版本 0.3.2）+ `patches\ebcache-desktop.patch`。
- 许可证原文见 `desktop\licenses\EmbyBond-LICENSE.txt` 与 `desktop\licenses\EBCache-LICENSE.txt`。
- 桌面层使用 Tauri 2（MIT/Apache-2.0）、Rust、serde、reqwest、windows-sys 等开源组件。