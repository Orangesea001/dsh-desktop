# 版本说明（V1）

## V1.0.1（当前）

**发布日期**：2026-08-16

自建原生 arm64 Electron 桌面端的第一版，承载官方 DeepSeek Harness（跟随 `@deepseek-ai/dsh` 线），自带运行时，不依赖第三方桌面壳。

### 核心能力

**桌面壳**
- 系统托盘（打开 / 会话管理 / 模型 / 语言 / 模式 / Profile / 终端 / 更新 / 开机自启 / 全局快捷键 / 退出）
- 关窗隐藏到托盘，Dock / 托盘一键恢复
- 全局快捷键 `⌘⇧Space`（可开关、状态持久化到 `~/.dsh/desktop-state.json`）
- 开机自启（macOS 登录项，托盘勾选）
- 兼容模式 / 高级模式（macOS vibrancy + `hiddenInset` + 顶部拖动区）
- 托盘实时显示本 App 内存占用与 DSH 输出 Token 用量

**DSH 集成**
- 服务管理：自动拉起/复用 `dsh web`（端口 3080），就绪轮询 + 失败重试
- Profile 管理：列出/切换/新建
- 插件管理：捆绑 pnpm + `dsh plugin`
- 模型快速切换（改 `agent-default-model`，列表可配置 `~/.dsh/quick-models.json`）
- 语言切换（中/英，改 `locale.preference`，热生效）
- 更新检查（核心版本对比 npm registry）+ 桌面端自更新钩子（可选端点）

**会话管理面板**（独立窗口）
- 列出 / 搜索 / 删除 / 重命名 / 在 Finder 中显示 / 复制 ID / 刷新

### 自带运行时（self-contained）
- `runtime/node`：独立 arm64 Node v23.9.0（构建时复制，不入库）
- `node_modules/@deepseek-ai/*`：官方 DSH 核心（195 个包）
- `node_modules/pnpm`：插件管理用

### 技术栈
- Electron 43.4.0（arm64）
- 官方 `@deepseek-ai/dsh` `0.1.0-rc.6`
- pnpm 11

### 图标
- 官方 DeepSeek Harness 鲸鱼 logo（白底黑鲸鱼圆角图标），直接复用 DSH Desktop 的 `icon.icns`（`build/icon.icns`）
- 托盘：官方鲸鱼单色模板（Retina 1x/2x）

### 性能优化
- 代理探测缓存（10 分钟）
- Token 统计 mtime 缓存
- 后台渲染节流、关闭拼写检查、关闭无用 Chromium 特性

### 已知限制
1. 会话「恢复」未做一键直达（DSH 无按 ID 恢复的公开 URL）
2. 删除/重命名「正在进行的会话」可能被服务端写回
3. 会话重命名的解压取 seq 依赖系统 `zstd` 二进制
4. 未公证（本机自用无碍，分发需 Apple 签名公证）
5. 桌面端自更新仅提供客户端钩子，需自备更新端点
6. Token 仅统计输出 tokens（`decodeTokens`）

### 产物
- DMG：`release/DeepSeek-Harness-0.1.1-arm64.dmg`
- 安装后应用名：`DeepSeek Harness 自建版.app`
