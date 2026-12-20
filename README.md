# CineLAN

**CineLAN** 是一套 100% 开源技术栈构建的 **局域网 / 手机热点低延迟多平台多机位互联、Blackmagic 级原生相机管控、导播监看与多模式录制系统**。

## 核心特性

* **零外网低延迟局域网 / 热点互通**：mDNS (Bonjour) 自动发现 + 二维码扫码直连，内嵌 WebSocket 信令、NTP-like 局域网校时与 Host-only WebRTC 媒体通道（无公网 STUN/TURN 依赖）。
* **跨平台四端架构**：
  * **移动端（iOS / Android 单 App 双角色）**：`apps/mobile`（React Native + 原生 Swift AVFoundation / Metal & Kotlin Camera2），同一 App 一键切换 **「机位拍摄端」** 与 **「移动导播台」**。
  * **电脑端（macOS / Windows 专业导播台）**：`apps/desktop`（Electron + React + TypeScript + FFmpeg 硬件编码），支持 PVW/PGM 双监看、多机位监看墙、本机摄像头与**桌面录屏源**接入、远程相机参数调节。
* **三种多设备录制模式**：
  1. **模式 1 · 多设备切换录制（Switch PGM）**：导播实时硬切（`CUT`）或淡入淡出（`AUTO`）切机位并硬编落盘成片，同时自动导出达芬奇/Premiere 兼容的 **CMX 3600 `.edl` 切点工程**。
  2. **模式 2 · 多设备同时录制（Multi-ISO）**：基于局域网校准时钟下发未来同帧触发时间，所有设备同步开录/停录各自独立视频，并支持手机端本地满血 ISO 通过局域网回传电脑。
  3. **模式 3 · 画中画 / 多屏分屏合成录制（Blackmagic Multi-View）**：实时将多机位以画中画（可调比例与圆角）、左右/上下二分屏、一大两小三屏或四宫格合成为单个硬件编码 MP4 视频。
* **开源人像皮肤美白 & 瘦身瘦腿（按性能自动分级）**：
  * `packages/image-engine` 提供零商用授权费的 YCbCr 肤色检测、保边磨皮、皮肤美白（含 GLSL / Apple Metal Shader）以及边缘防畸变的瘦身收腰/瘦腿/腿部拉长网格变形算法。
  * 根据设备算力与温控自动划分为 `T1_FLAGSHIP` / `T2_MAINSTREAM` / `T3_LIGHT`，确保静态拍照高质量出图且实时推流不发热掉帧。

## 工程结构

```text
CineLAN/
├── packages/
│   ├── protocol/        # 跨端共享信令协议、NTP校时算法、CMX3600 EDL导出、设备美颜性能分级
│   └── image-engine/    # 开源人像美白/磨皮、瘦身瘦腿网格变形、画中画/多屏合成渲染引擎
├── apps/
│   ├── desktop/         # Electron + React + Vite + FFmpeg 桌面导播台（macOS & Windows）
│   └── mobile/          # React Native 双角色 App + Swift(AVFoundation/Metal) + Kotlin(Camera2)
├── docs/
│   └── ARCHITECTURE.md  # 完整架构设计与协议规范
└── scripts/
    └── check-env.mjs    # 开发环境一键自检
```

## 快速开始

```bash
# 1. 检查本地环境（Node / pnpm / Electron / FFmpeg / 网卡 / 移动端工具链）
pnpm env:check

# 2. 运行所有核心算法与信令单元测试
pnpm test

# 3. 启动 macOS / Windows 桌面导播台（开发模式，支持热更新）
pnpm dev:desktop

# 4. 生产构建与四端打包
pnpm build
pnpm package:mac          # 打包 macOS arm64 DMG / ZIP（未公证）
pnpm package:mac:signed   # 打包并执行 Apple Developer ID 签名与公证（详见 docs/APPLE_SIGNING_GUIDE.md）
pnpm package:win          # 打包 Windows x64 NSIS 安装包
pnpm package:ios          # 打包 iOS 无签名 IPA（用于 AltStore / SideStore / Sideloadly / 重签）
pnpm package:ios:dev      # 使用本机 Apple Development 证书自动签名导出 iOS IPA
pnpm package:android      # 打包 Android Release APK
```

### 预编译安装包下载 & iOS 持续自动续签

前往 [GitHub Releases](https://github.com/recode2025/CineLAN/releases) 直接下载 **macOS (`.dmg`/`.zip`)**、**Windows (`x64 Setup.exe`)**、**Android (`.apk`)** 与 **iOS (`.ipa`)** 安装包。

* **iOS 免电脑自动续签（推荐 SideStore / AltStore）**：在 SideStore 或 AltStore 中添加官方源即可实现每 7 天后台自动续签与一键升级：
  ```text
  https://raw.githubusercontent.com/recode2025/CineLAN/main/altstore-source.json
  ```
* **本机 Mac 每 5 天自动重签并无线推送 iPhone**：执行 `bash scripts/auto-resign-ios.sh --install-launchd`。
* **GitHub Actions 云端自动重签与 macOS 公证**：详见 [docs/APPLE_SIGNING_GUIDE.md](docs/APPLE_SIGNING_GUIDE.md)。

### 零安装体验手机连电脑导播台

启动 `pnpm dev:desktop` 后，点击顶栏 IP / 二维码按钮：
1. 确保手机与电脑连接在**同一 Wi-Fi** 或 **同一手机热点**下。
2. 使用手机扫描弹窗右侧的 **「手机浏览器免装测试机位」** 二维码（自签名 HTTPS 端口 `9877`），即可无需等待原生 App 编译，立刻体验多机位低延迟推流、Tally 红绿灯同步与远程抓拍美颜修图。
3. 桌面端默认自带 2 路演示机位，并可一键接入 **本机摄像头** 与 **桌面录屏源** 直接测试三种录制模式。
