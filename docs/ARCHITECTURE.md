# CineLAN 系统架构设计文档

## 1. 总体拓扑（零公网 · 局域网 / 手机热点）

```text
+-------------------------------------------------------------------+
|               macOS / Windows Electron 导播台                      |
|  [React Broadcast UI]  <--IPC-->  [Electron Main Process]         |
|   - PVW / PGM 双监看               - mDNS / Bonjour (_cinelan._tcp)|
|   - Canvas/GPU 合成器              - WebSocket 信令 (:9876)        |
|   - WebRTC Host-only 接收          - HTTPS 伴侣机位 (:9877)        |
|   - 静态照片美白/瘦身瘦腿工坊       - HTTP ISO 原片归档 (/upload)   |
|   - 桌面录屏 & 本机摄像头接入       - FFmpeg 硬编录 (VT / NVENC)    |
+------------------------^--------------------------^---------------+
                         | LAN Wi-Fi / 手机热点      |
                         | (WebSocket + WebRTC)     |
        +----------------+------------+  +----------+----------------+
        | iOS CineLAN App (RN)        |  | Android CineLAN App (RN)  |
        | - AVFoundation Pro Camera   |  | - Camera2 Capability Tier |
        | - Metal 皮肤美白 Shader      |  | - GLES3 / Vulkan 美颜管线  |
        | - 本地满血 ISO / ZSL 拍照    |  | - 逻辑多摄 ZOOM_RATIO 适配 |
        | - 一键切换：机位端 / 导播端   |  | - 一键切换：机位端 / 导播端 |
        +-----------------------------+  +---------------------------+
```

## 2. 局域网 / 热点低延迟策略

1. **双通道发现**：优先通过 mDNS (`_cinelan._tcp`) 零配置自动发现；针对热点或路由器开启 AP 隔离/屏蔽组播的场景，提供带局域网 IP、端口与配对 Token 的二维码直连。
2. **Host-only WebRTC**：强制 `iceServers: []`，跳过公网 STUN/TURN，直接建立局域网点对点媒体链路，5GHz Wi-Fi/热点下典型端到端延迟 **40–100ms**。
3. **双流策略防热点拥塞**：
   * 监看/导播流走低延迟无 B 帧自适应码率（默认 720p/1080p 2–6 Mbps）。
   * 多机高画质录制（模式 2）同时触发各手机本地满血硬编 ISO 落盘，录完后走局域网 HTTP 批量回传，避免多路 4K 并发打满手机热点带宽。
4. **多机位同步校时**：采用 4 时间戳 NTP/PTP 往返测距算法（`packages/protocol/src/clockSync.ts`），在滑动窗口中取 RTT 最低 50% 样本的中位数过滤 Wi-Fi 抖动，同步起录误差控制在单帧内。

## 3. 原生相机能力适配矩阵（对标 Blackmagic Camera）

| 能力 | iOS (`AVFoundation`) | Android (`Camera2 API`) |
| :--- | :--- | :--- |
| 多镜头切换 | `builtInUltraWideCamera` / `Wide` / `Telephoto` / `Front` | 优先检测物理 ID；国产机隐藏副摄时自动切换 `LogicalMultiCamera + CONTROL_ZOOM_RATIO` |
| 手动曝光 | `setExposureModeCustom(duration, iso)` | `CONTROL_AE_MODE_OFF` + `SENSOR_SENSITIVITY` + `SENSOR_EXPOSURE_TIME`（依 `MANUAL_SENSOR` 能力开闭） |
| 手动对焦 | `setFocusModeLocked(lensPosition)` | `CONTROL_AF_MODE_OFF` + `LENS_FOCUS_DISTANCE` |
| 手动白平衡 | `deviceWhiteBalanceGains(for: tempAndTint)` | `COLOR_CORRECTION_GAINS`（依硬件级别 `FULL`/`LEVEL_3` 启用） |
| 高级色彩 | iPhone 15 Pro+ 探测 `.appleLog` / ProRes | 10-bit Dynamic Range Profile（Android 13+） |
| 无中断拍照 | `AVCapturePhotoOutput` 独立 ZSL 抓拍不中断推流 | 双 Target 并发 CaptureSession（Preview/MediaCodec + ImageReader JPEG） |

## 4. 皮肤美白与瘦身瘦腿性能分级（开源栈）

全部采用开源实现，零商用 SDK 授权费：
* **皮肤表面美白与磨皮**：YCbCr 肤色软掩码 + 保边双边滤波 + 保护高光的 Gamma 提亮（GLSL / Apple Metal Shader 单帧 1–3ms）。
* **瘦身 / 瘦腿 / 腿部拉长**：基于 MediaPipe Pose（33 点人体骨骼）或默认人像锚点生成高斯逆向位移场，叠加边界防拉弯锚定（Edge-Pinning Guard）与双线性插值重采样。
* **性能与温控分级（`evaluateBeautyTier`）**：
  * **T1 旗舰档**（Apple Silicon Mac / 独显 Windows / 旗舰 NPU 手机）：静态高清全量美体 + 实时视频美白与轻度瘦身（手机限 30fps）。
  * **T2 主流档**：静态拍照全量美白/瘦身瘦腿 + 实时视频仅开启 GPU 美白磨皮（关闭实时形变防发热掉帧）。
  * **T3 轻量档 / 高温降频态**：自动关闭实时视频美颜美体，仅拍照后处理或交由桌面导播端 GPU 承担。

## 5. 三种录制模式实现

1. **模式 1（`switch-pgm`）**：GPU 合成当前 PGM 机位（含硬切与 Dissolve 淡入淡出）流式写入 FFmpeg 硬件编码（macOS `h264_videotoolbox` / Windows `h264_nvenc` / `h264_mf` / 兜底 `libx264`）输出 `+faststart` MP4，并导出 CMX 3600 `.edl` 与 `.timeline.json` 以便在达芬奇中无损回切原片。
2. **模式 2（`multi-iso`）**：导播端计算 `syncStartTimestampMs = now + computeSyncStartLeadMs(maxRtt)` 广播给全部机位；同时在桌面端为每一路输入流开启独立并发录制轨道，实现“端侧本地满血 ISO + 桌面端同步多轨落盘”。
3. **模式 3（`multiview-composite`）**：基于 `computeLayoutSlots` 支持 `pip-br/bl/tr/tl`（可调小窗比例与圆角边框）、`split-h`、`split-v`、`triple`、`quad` 布局，通过离屏 Canvas/GPU 单通道合成后交由硬件编码输出单一视频文件。
