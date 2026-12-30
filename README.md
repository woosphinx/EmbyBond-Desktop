# EmbyBond Desktop

**More bandwidth. More buffer. One Windows app.**

[简体中文](README.zh-CN.md) · [Releases](https://github.com/woosphinx/EmbyBond-Desktop/releases) · [Changelog](CHANGELOG.md)

EmbyBond Desktop brings multi-path streaming and independent read-ahead caching together on Windows. It manages the EmbyBond and EmbyCache cores behind a simple desktop interface, so you can keep your preferred Emby player and make better use of the network connections you already have.

Designed especially for Windows users who rely on Clash Verge Rev (Mihomo) to access their Emby server. Instead of relying on a single proxy node, select up to four existing nodes and combine their bandwidth on demand, with optional local buffering. Separately configured local SOCKS5 endpoints are also supported. It is not a VPN client or a media player.

## Features

- **Up to four paths:** Select separate nodes in Clash Verge Rev or enter distinct SOCKS5 endpoints; choose priority supplementation or capacity-aware balancing.
- **Independent prefetch:** Configure a rolling memory or hybrid cache to help absorb short network interruptions.
- **Cache-aware bandwidth:** Local feedback adjusts target bandwidth based on media consumption and buffer protection, raising it quickly when needed and reducing it gradually when sufficient.
- **Four operating modes:** Aggregation + caching (default), aggregation only, caching only, or both off. The active modes share one stable local playback address.
- **Simple control:** Three-step setup, light interface, live overview, settings, playback history and diagnostics; current and historical data are clearly distinguished.
- **Reliable service management:** Apply configurations with rollback, optional Windows sign-in startup, tray operation, bounded crash recovery, and automatic child-process cleanup.
- **Traceable builds:** Pin both shared cores to specific commits, verify patches, and record versions and checksums in a build manifest.

## How it works

```mermaid
flowchart LR
    A["Emby server"] --> P["Clash / SOCKS5 paths"]
    P --> B["EmbyBond"]
    B --> C["EmbyCache"]
    C --> D["Emby player"]
```

In combined mode, the player connects to `http://127.0.0.1:18096`; EmbyCache reads from EmbyBond on port 18098. Either core can run on its own at the same player address. When both are disabled, use the original server URL. All playback listeners are local to the Windows computer.

## Getting started

**Requirements:** Windows 10/11 x64 and WebView2. Aggregation requires an HTTPS Emby origin and existing proxy paths. Cache-only mode does not require multiple proxy nodes.

Check [Releases](https://github.com/woosphinx/EmbyBond-Desktop/releases) for available Windows assets. If no installer is published for the source version you want, [build from source](docs/BUILDING.md); local builds produce an NSIS installer and/or portable files in `desktop/dist/`. Keep both core executables alongside the portable app.

1. **Connect Emby:** Enter the server URL and trusted media hostnames (these may differ from the login host).
2. **Connect paths:** For Clash Verge Rev, enable its local HTTP controller, enter the address and secret, and follow the one-time extension-script instructions in the wizard if required. Choose P1–P4 in priority order. Alternatively configure separate local SOCKS5 endpoints manually.
3. **Choose caching and scheduling:** Set the cache size (256 / 512 / 1024 / 2048 MiB), storage mode, target preset and allocation mode. Check and apply the configuration.
4. Set your Emby player's server address to `http://127.0.0.1:18096` and sign in with your existing credentials.

The Clash extension adds dedicated loopback listeners (default ports 17891–17894) and selection groups; it does not modify your existing TUN, DNS, mixed port, or global proxy rules. It will not overwrite conflicting entries. The controller secret is stored in Windows Credential Manager.

## Current version and shared cores

| Component | Source version / dependency |
| --- | --- |
| Desktop | 1.3.2 |
| EmbyBond | 0.5.20, commit `48d7e4d` + desktop patch |
| EmbyCache | 0.3.2, commit `c98230b` + desktop patch |

[cores.lock](desktop/cores.lock) is the authoritative dependency lock, not the latest versions of the upstream repositories. The latest source includes reproducible core preparation and build-manifest reporting; the changelog records that this refactor was not repackaged into a new installer.

Desktop uses the existing local feedback interface and validates media/session identity before using buffer data. EmbyBond main now contains the [Cache Feedback Protocol v1 specification and receiver](https://github.com/woosphinx/EmbyBond/blob/main/docs/cache-feedback-v1.md), but Desktop's pinned core predates that receiver. Its lock still records `pending-upstream` as the build's protocol status; the declared range is a compatibility target, not a claim of implemented cross-device support.

## Choose the right tool

All three projects are independent tools focused on Emby playback. They do not replace your media player or provide a general-purpose VPN.

| Project | Best for |
| --- | --- |
| [EmbyBond](https://github.com/woosphinx/EmbyBond) | Multi-path streaming on an OpenWrt router |
| [EmbyCache (EBCache)](https://github.com/woosphinx/EBCache) | Independent read-ahead caching on Android TV or a computer |
| [EmbyBond Desktop](https://github.com/woosphinx/EmbyBond-Desktop) | Bandwidth aggregation and caching on Windows |

Each can be used without the others. For a home network, combine EmbyBond on the router with EmbyCache on your playback device. On Windows, Desktop manages both shared cores locally.

## Compatibility and limitations

- Windows x64 only; Clash integration supports local HTTP controllers, not named-pipe controllers. Manual SOCKS5 is available as an alternative.
- Eligible media must support stable HTTP byte ranges. Unsupported or unverifiable media uses normal forwarding where possible; no universal speedup or uninterrupted playback is guaranteed.
- Hybrid caching has a desktop-specific temporary-directory budget equal to configured capacity plus one block (1 MiB). Leftover cache files count against that budget; insufficient space triggers safe passthrough instead of allocating another window.
- The local playback URL is not accessible on another device. Logs and diagnostic exports redact credentials; keep private server configuration on your computer.
- Prior build and local smoke-check evidence is recorded in the changelog. The latest build-lock refactor has not been verified with new end-to-end real playback or a clean-machine installation.

## Documentation

- [Windows setup, settings and troubleshooting (中文)](docs/setup.zh-CN.md)
- [Build from source (中文)](docs/BUILDING.md)
- [Core update procedure (中文)](docs/CORE_UPDATE_SOP.md)
- [Upstream patch backlog (中文)](docs/UPSTREAM_PATCH_BACKLOG.md)
- [All version changes](CHANGELOG.md)

## License and acknowledgments

The bundled [EmbyBond](desktop/licenses/EmbyBond-LICENSE.txt) and [EmbyCache](desktop/licenses/EBCache-LICENSE.txt) cores are MIT-licensed. The desktop layer uses Tauri, Rust and other open-source components; see their respective licenses. The desktop application's own license is not separately declared at the repository root. EmbyBond Desktop is an independent project, not affiliated with or endorsed by Emby or Clash Verge Rev.
