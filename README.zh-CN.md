# EmbyBond Desktop

**更多可用带宽，更多播放缓冲，一个 Windows 应用。**

[English](README.md) · [下载安装](https://github.com/woosphinx/EmbyBond-Desktop/releases) · [更新日志](CHANGELOG.md)

EmbyBond Desktop 将多线路聚合与独立主动预缓存带到 Windows。它通过简洁的桌面界面统一管理 EmbyBond 和 EmbyCache 核心，让你继续使用喜欢的 Emby 播放器，同时更充分地利用现有网络线路。

尤其适合依赖 Clash Verge Rev（Mihomo）访问 Emby 服务器的 Windows 用户。无需再局限于单个代理节点，即可选择最多四个已有节点，按需叠加带宽，并可配合本机预缓存。也支持独立配置的本机 SOCKS5 入口。本身不是 VPN 客户端，也不是媒体播放器。

## 核心功能

- **最多四条线路：** 从 Clash Verge Rev 选择不同节点，或填写独立 SOCKS5 入口，支持优先级补足和容量感知均衡。
- **独立主动预读：** 可配置循环内存或混合缓存，缓解短时断流。
- **缓存感知带宽：** 本机反馈根据媒体消耗与缓存保护程度调整目标带宽，缓存不足时快速提高，充足时逐步降低。
- **四种工作模式：** 聚合＋缓存（默认）、只聚合、只缓存、两者关闭。启用的模式共用统一的本机播放地址。
- **简洁的控制界面：** 三步配置引导、浅色界面、实时概览、设置、播放记录与诊断，明确区分实时数据和历史数据。
- **可靠的后台服务管理：** 配置应用失败回滚、可选登录 Windows 自启、托盘运行、有限次数崩溃恢复与自动清理子进程。
- **可追溯的构建：** 将两个共享核心锁定至指定提交，校验补丁，在构建清单中记录版本及校验值。

## 工作原理

```mermaid
flowchart LR
    A["Emby 服务器"] --> P["Clash / SOCKS5 线路"]
    P --> B["EmbyBond"]
    B --> C["EmbyCache"]
    C --> D["Emby 播放器"]
```

聚合＋缓存模式下，播放器连接 `http://127.0.0.1:18096`，EmbyCache 从 18098 端口的 EmbyBond 获取数据。两个核心也可分别独立运行，播放器地址不变；两者关闭时使用原服务器地址。播放入口仅供当前 Windows 电脑访问。

## 快速开始

**系统要求：** Windows 10/11 x64 与 WebView2。聚合需要 HTTPS Emby 源站及已有代理线路；只缓存不需要多个代理节点。

请在 [Releases](https://github.com/woosphinx/EmbyBond-Desktop/releases) 查看可用 Windows 安装包。如果需要的源码版本没有对应发布包，请 [从源码构建](docs/BUILDING.md)；本地构建产物位于 `desktop/dist/`，包括 NSIS 安装包和/或便携版。便携版需将两个核心程序与主程序保留在同一目录。

1. **连接 Emby：** 填写服务器地址和受信任的媒体域名（可能与登录域名不同）。
2. **连接线路：** 使用 Clash Verge Rev 时，开启本机 HTTP 控制器，填写地址及密钥；如未安装扩展脚本，按引导完成一次性设置。按优先级选择 P1～P4。也可手动配置独立的本机 SOCKS5 入口。
3. **选择缓存与调度：** 设置缓存容量（256 / 512 / 1024 / 2048 MiB）、存储方式、目标预设及分配模式，检查并应用。
4. 在 Emby 播放器中填写 `http://127.0.0.1:18096`，使用原账号登录。

Clash 扩展只添加专用回环监听器（默认端口 17891～17894）和策略组，不修改现有 TUN、DNS、混合端口或全局代理规则，不覆盖冲突配置。控制器密钥保存在 Windows 凭据管理器。

## 当前版本与共享核心

| 组件 | 源码版本 / 锁定依赖 |
| --- | --- |
| Desktop | 1.3.2 |
| EmbyBond | 0.5.20，提交 `48d7e4d` ＋桌面补丁 |
| EmbyCache | 0.3.2，提交 `c98230b` ＋桌面补丁 |

[cores.lock](desktop/cores.lock) 是依赖版本的权威来源，而不是上游仓库的最新版本。当前源码包含可复现的核心准备流程与构建清单展示；更新日志注明，本轮构建重构尚未重新打包为新安装包。

Desktop 使用现有本机反馈接口，使用缓存水位前校验媒体与会话身份。EmbyBond 主分支已包含 [Cache Feedback Protocol v1 规范和接收端](https://github.com/woosphinx/EmbyBond/blob/main/docs/cache-feedback-v1.md)，但 Desktop 锁定的核心早于此接收端。锁文件的协议状态仍为 `pending-upstream`，所声明的协议范围仅为兼容目标，不代表已支持跨设备反馈。

## 选择适合你的工具

三个项目均为专注于 Emby 播放的独立工具，不替代原有播放器，也不提供通用 VPN 功能。

| 项目 | 适用场景 |
| --- | --- |
| [EmbyBond](https://github.com/woosphinx/EmbyBond) | 在 OpenWrt 路由器上实现多线路播放加速 |
| [EmbyCache（EBCache）](https://github.com/woosphinx/EBCache) | 在 Android TV 或电脑上独立进行主动预缓存 |
| [EmbyBond Desktop](https://github.com/woosphinx/EmbyBond-Desktop) | 在 Windows 上使用带宽聚合与缓存 |

三个项目均可独立使用。家庭网络可以将路由器上的 EmbyBond 与播放设备上的 EmbyCache 搭配；Windows 则可使用 Desktop 在本机统一管理两个共享核心。

## 兼容性与使用限制

- 仅支持 Windows x64。Clash 联动只支持本机 HTTP 控制器，不支持命名管道控制器；可改用手动 SOCKS5。
- 聚合与预读要求稳定的 HTTP 字节范围媒体。不支持或无法校验的媒体在可行时普通转发，不承诺固定加速倍数或绝不卡顿。
- 混合缓存具有 Desktop 专用临时目录预算，等于配置容量加一个块（1 MiB）。残留缓存文件计入预算，不足时安全透传而不继续创建新窗口。
- 本机播放地址不可供其他设备访问。日志和诊断导出对凭据脱敏；私有服务器配置保留在本机。
- 既往构建与本地冒烟验证记录见更新日志。本轮核心锁定构建重构尚未完成新的真实播放及干净机器安装验证。

## 文档

- [Windows 安装、设置与故障排查](docs/setup.zh-CN.md)
- [源码构建指南](docs/BUILDING.md)
- [核心更新流程](docs/CORE_UPDATE_SOP.md)
- [上游补丁待合入清单](docs/UPSTREAM_PATCH_BACKLOG.md)
- [全部版本更新日志](CHANGELOG.md)

## 许可证与致谢

随附的 [EmbyBond](desktop/licenses/EmbyBond-LICENSE.txt) 和 [EmbyCache](desktop/licenses/EBCache-LICENSE.txt) 核心采用 MIT 许可证。桌面层使用 Tauri、Rust 等开源组件，遵循各自许可证。桌面应用自身的许可证尚未在仓库根目录单独声明。EmbyBond Desktop 是独立项目，与 Emby 或 Clash Verge Rev 官方无隶属或背书关系。
