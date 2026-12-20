# CineLAN 苹果签名与持续自动续签完整方案（macOS + iOS）

本文档针对 CineLAN 的双苹果端产物提供可直接落地的签名、公证、分发与 **IPA 签名持续自动更新** 方案：
- **macOS 电脑端导播台**：`apps/desktop`（Bundle ID: `com.cinelan.director`）
- **iOS 手机端双角色 App**：`apps/mobile/ios`（Bundle ID: `com.cinelan.mobile`）

---

## 一、如何一直自动更新 iOS IPA 签名（3 套可联动方案）

苹果对未上架 App Store 的免费个人签名施加 **7 天有效期限制**。为了避免每周手动重签，本仓库已内置 **3 套自动续签方案**，按需求任选或组合使用：

### 方案 A（强烈推荐 · 零成本、无需连电脑）：SideStore / AltStore 官方源自动续签
本仓库根目录已维护标准 **AltStore / SideStore v2 Source**：
```text
https://raw.githubusercontent.com/recode2025/CineLAN/main/altstore-source.json
```
1. 在 iPhone 上安装开源免费的 **SideStore**（AltStore 衍生版，内置本地回环 VPN，支持脱离电脑独立重签）。
2. 打开 SideStore → **Sources** → 点击 `+` → 粘贴上方 `altstore-source.json` 链接，点击 **CineLAN** 一键安装。
3. 开启 SideStore 的 **Background Refresh**，或在 iOS「快捷指令」中添加每日凌晨自动化任务执行 **Refresh All Apps**。
4. **效果**：免费 Apple ID 即可在手机端每 7 天内自动后台续签、**永不过期**；后续仓库发布新 Release 时，GitHub Actions 会自动更新 `altstore-source.json`，手机端可直接一键升级。

### 方案 B（本机 Mac 无人值守每 5 天自动重签 + 局域网无线推送）
如果你长期使用自己的 Mac 且希望直接通过 Xcode 个人团队自动续签并推送到局域网内的 iPhone：
1. 确保 iPhone 与 Mac 已通过 Xcode 配对并勾选 **Connect via network**。
2. 在 Mac 上安装已内置的 `launchd` 定时任务（每 5 天自动拉取新描述文件、重新导出签名 IPA 并无线刷新到在线 iPhone）：
   ```bash
   bash scripts/auto-resign-ios.sh --install-launchd
   ```
3. 手动立即执行一次：
   ```bash
   bash scripts/auto-resign-ios.sh --push-device
   ```
4. 查看运行日志：`~/Library/Logs/cinelan-ios-autoresign.log`；如需卸载定时任务：
   ```bash
   bash scripts/auto-resign-ios.sh --uninstall-launchd
   ```

### 方案 C（GitHub Actions 云端定时重签 · 适合付费证书 / 团队 P12 证书）
本仓库已配置定时工作流 [`.github/workflows/resign-ipa.yml`](../.github/workflows/resign-ipa.yml)（每 5 天定时运行一次，同时支持新 Release 发布时自动触发及手动 `workflow_dispatch`）：
1. 在 GitHub 仓库进入 **Settings → Secrets and variables → Actions**，添加以下 Secrets：
   - `IOS_CERT_P12_BASE64`：`.p12` 签名证书的 Base64（`base64 -i cert.p12 | pbcopy`）
   - `IOS_CERT_PASSWORD`：`.p12` 证书密码
   - `IOS_PROVISION_PROFILE_BASE64`：对应 `.mobileprovision` 描述文件的 Base64
   - `IOS_BUNDLE_ID`（可选）：若证书绑定了自定义 Bundle ID，填在此处
2. 配置后，GitHub Actions 会自动下载最新 Release 的 `CineLAN-*-ios-unsigned.ipa`，深度重签 App 与所有内嵌 Framework，并将最新的 `CineLAN-*-ios-signed.ipa` 自动覆盖上传到 Release。
3. 未配置上述 Secrets 时，工作流会自动跳过并正常通过，不会产生报错邮件。

> **零安装应急方案**：无论何时，只要打开桌面端导播台，手机用系统自带 Safari 扫码连接桌面端自签名 HTTPS 伴侣机位（端口 `9877`，内置本地 CA 证书 `/ca.crt`），即可免装 App 直接推流拍摄，不受任何苹果签名限制。

---

## 二、签名方案总览与选型

| 使用场景 | 成本 | iOS 手机端方案 | macOS 电脑端方案 | 有效期 / 限制 |
| :--- | :--- | :--- | :--- | :--- |
| **1. 个人自用 / 局域网自测** | **免费**（普通 Apple ID） | SideStore 订阅 `altstore-source.json` 自动续签 / Xcode USB 直装 / 本机 `auto-resign-ios.sh` | Ad-hoc 或本机 `Apple Development` 签名 + `xattr -cr` | 免费签名 7 天周期（SideStore / launchd 自动续签可实现长期免维护）；最多 3 个自签 App |
| **2. 个人/工作室正式对外分发（推荐）** | **\$99 / 年**（Apple Developer Program） | **TestFlight**（免 UDID）或 **Ad-Hoc `.ipa`**（≤100 台设备）或 **App Store / Unlisted App** | **`Developer ID Application` 签名 + Apple 公证（Notarization）+ Stapling** | TestFlight 90 天/版（10,000 人）；Ad-Hoc 1 年；App Store 永久；macOS 公证 DMG 全球任意 Mac 无拦截 |
| **3. 企业内部大规模部署** | **\$99 / 年**（ABM Custom Apps）或 **\$299 / 年**（Enterprise） | **Apple Business Manager + Custom Apps**（官方主推，无 100 台上限） | `Developer ID Application` + 公证 | 需公司邓白氏编码（D-U-N-S） |

---

## 三、免费个人账号本地编译与安装（iOS & macOS）

### 3.1 iOS 手机端
1. 连接 iPhone 并开启 **设置 → 隐私与安全性 → 开发者模式**（iOS 16+ 必需）。
2. 方式 1（命令行一键签名导出，自动识别本机钥匙串 Team ID）：
   ```bash
   pnpm package:ios:dev
   # 若需指定唯一 Bundle ID（防止与全球已有 ID 冲突）：
   bash scripts/package-ios.sh --mode development --team-id YOUR_TEAM_ID --bundle-id com.yourname.cinelan.mobile
   ```
3. 方式 2（Xcode 图形界面安装）：
   ```bash
   cd apps/mobile/ios && pod install && open CineLAN.xcworkspace
   ```
   在 `TARGETS → CineLAN → Signing & Capabilities` 勾选 **Automatically manage signing**，选择你的 Team 后点击 **Run (⌘R)**。首次打开需在手机 **设置 → 通用 → VPN 与设备管理** 信任开发者。

### 3.2 macOS 电脑端（未公证版放行）
- 本机可运行 `bash scripts/sign-mac.sh --mode local-dev` 使用本地 `Apple Development` 证书重签并清除隔离属性。
- 发给其他 Mac 时，对方拖入「应用程序」后执行一次即可放行：
  ```bash
  xattr -dr com.apple.quarantine "/Applications/CineLAN Director.app"
  ```

---

## 四、正式对外分发（Apple Developer Program \$99/年）

### 4.1 macOS：Developer ID 签名 + Apple 公证（Notarization）
项目已内置：
- 权限清单：[entitlements.mac.plist](../apps/desktop/build/entitlements.mac.plist)（含 Hardened Runtime 所需的 Electron JIT、`disable-library-validation`、摄像头、麦克风、局域网权限）
- 自动公证钩子：[notarize.mjs](../apps/desktop/build/notarize.mjs)（已接入 `electron-builder.yml` 的 `afterSign`，基于原生 `xcrun notarytool` + `xcrun stapler`）
- 签包脚本：[sign-mac.sh](../scripts/sign-mac.sh)

操作步骤：
1. 在 Xcode → `Settings` → `Accounts` → `Manage Certificates...` → `+` 创建 **Developer ID Application** 证书。
2. 一次性存储 `notarytool` 凭据到钥匙串：
   ```bash
   xcrun notarytool store-credentials "cinelan-notary" \
     --apple-id "you@example.com" \
     --team-id "YOUR_TEAM_ID" \
     --password "xxxx-xxxx-xxxx-xxxx"
   ```
3. 一键出签包、公证、装订票据并校验 Gatekeeper：
   ```bash
   APPLE_KEYCHAIN_PROFILE="cinelan-notary" pnpm package:mac:signed
   ```
   > CI/CD 环境也支持直接使用 App Store Connect API Key：`APPLE_API_KEY`、`APPLE_API_KEY_ID`、`APPLE_API_ISSUER`。

### 4.2 iOS：TestFlight / Ad-Hoc / App Store
项目已预置 `ExportOptions.development.plist`、`ExportOptions.adhoc.plist` 与 `ExportOptions.appstore.plist`：
- **TestFlight / App Store**：
  ```bash
  bash scripts/package-ios.sh --mode appstore --team-id YOUR_TEAM_ID --bundle-id com.yourdomain.cinelan.mobile
  xcrun altool --upload-app -f apps/mobile/release/ios/CineLAN-0.1.0-ios-appstore.ipa \
    --type ios --apiKey YOUR_KEY_ID --apiIssuer YOUR_ISSUER_ID
  ```
- **Ad-Hoc `.ipa`（1 年有效，≤100 台设备）**：
  ```bash
  bash scripts/package-ios.sh --mode adhoc --team-id YOUR_TEAM_ID --bundle-id com.yourdomain.cinelan.mobile
  ```

---

## 五、常见问题排查

1. **Bundle ID 冲突**：提示 `The app identifier "com.cinelan.mobile" cannot be registered to your development team` 时，通过 `--bundle-id com.你的前缀.cinelan.mobile` 指定全局唯一标识。
2. **macOS 公证报证书类型错误**：确认钥匙串里使用的是 `Developer ID Application`（而非 `Apple Development`），且 `hardenedRuntime: true` 已启用。
3. **iOS 真机局域网连不上导播台**：首次启动请允许「本地网络」权限（`Info.plist` 已声明 `NSLocalNetworkUsageDescription` 与 `_cinelan._tcp`），并确认未开启拦截局域网网段的全局 VPN。
