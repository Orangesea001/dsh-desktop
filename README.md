# DeepSeek Harness 自建桌面端

> 一个**自建、受控**的原生 macOS（Apple Silicon）Electron 桌面端，承载官方 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）Web UI。
>
> 定位：**不把运行时交给第三方桌面壳**，直接跟随官方 `@deepseek-ai/dsh` 线，自带运行时，覆盖桌面体验所需的能力。

- **版本**：V1（`0.1.1`）
- **平台**：macOS arm64（Apple Silicon，M 系列）
- **技术栈**：Electron 43 · Node 23（内置）· 官方 DSH core（`@deepseek-ai/dsh`）
- **图标**：官方 DeepSeek Harness 鲸鱼 logo（白底黑鲸鱼圆角图标，直接复用 DSH Desktop 的 `icon.icns`）

---

## 一、功能特性（V1）

### 桌面壳能力
- **系统托盘**：打开 / 会话管理 / 模型 / 语言 / 模式 / Profile / 终端 / 更新 / 开机自启 / 全局快捷键 / 退出。
- **关窗隐藏**：点窗口红点缩回托盘，Dock 点击或托盘「打开」恢复。
- **全局快捷键**：`⌘⇧Space` 唤起窗口（可开关、状态持久化）。
- **开机自启**：托盘勾选开关，由 macOS 登录项管理。
- **兼容模式 / 高级模式**：高级模式启用 macOS vibrancy + `hiddenInset` 标题栏 + 顶部拖动区。
- **内存/Token 显示**：托盘实时显示本 App 内存占用与 DSH 输出 Token 用量。

### DSH 集成能力
- **服务管理**：自动拉起/复用 `dsh web` 服务，端口 3080，就绪轮询 + 失败重试。
- **Profile 管理**：列出/切换/新建 `web`、`desktop` 等 profile。
- **插件管理**：走捆绑的 pnpm + `dsh plugin`（`update`/`add`/`remove`）。
- **模型快速切换**：托盘「模型」菜单改 `agent-default-model`（新会话生效），列表可配置。
- **语言切换**：中文 / English，改 `locale.preference`（热生效）。
- **更新检查**：核心版本对比 npm registry；桌面端自更新钩子（可选配置端点）。

### 会话管理面板（独立窗口）
- 列出全部会话（标题 / 目录 / 时间 / 轮数 / Token）。
- 搜索过滤、删除、重命名、在 Finder 中显示、复制 ID、刷新、跳回主界面。

---

## 二、技术架构

```
┌─────────────────────────────────────────────┐
│  自建 Electron 桌面端（arm64）                │
│  ┌────────────┐  ┌─────────────────────────┐ │
│  │ main.js     │  │ BrowserWindow (WKWebView)│ │
│  │ 托盘/生命周期│→│ 加载 http://127.0.0.1:3080 │ │
│  │ IPC/服务管理│  └─────────────────────────┘ │
│  └────────────┘                              │
│         │ spawn（自带运行时）                  │
│         ▼                                     │
│  ┌─────────────────────────────────────────┐ │
│  │ 官方 @deepseek-ai/dsh web 进程（Node）    │ │
│  │  ← 自带 runtime/node + 195 个核心插件      │ │
│  └─────────────────────────────────────────┘ │
└─────────────────────────────────────────────┘
```

### 自带运行时（self-contained）
打包后 App 内捆绑，**不依赖系统 node/npx**：

| 组件 | 说明 |
|---|---|
| `runtime/node` | 独立 arm64 Node v23.9.0 |
| `node_modules/@deepseek-ai/*` | 官方 DSH 核心（195 个包，跟随 `@deepseek-ai/dsh` 最新） |
| `node_modules/pnpm` | 插件管理用 pnpm 11 |

运行 DSH 的方式（`resolveDsh()`）优先级：
1. 环境变量 `DSH_BIN` 指定；
2. 捆绑的 `node_modules/@deepseek-ai/dsh/lib/bin.js`（用 `runtime/node` 跑）；
3. 回退 `npx -y @deepseek-ai/dsh`（开发期）。

> 第三方插件（`dshmarket`、`@linxin666/dsh-web-ui-all` 等）装在 profile 目录 `~/.dsh/profiles/*/node_modules`，属用户数据，不在 App 包内。

---

## 三、目录结构

```
dsh-desktop/
├── main.js                 # Electron 主进程（托盘/窗口/服务/IPC/更新/会话管理）
├── preload.js              # 主窗口 preload（暴露 dshDesktop）
├── sessions.html           # 会话管理面板 UI
├── sessions-preload.js     # 会话面板 preload（暴露 sessionsApi）
├── package.json            # 依赖 + electron-builder 配置
├── runtime/node            # 捆绑的 arm64 Node（构建时复制）
├── assets/                 # 托盘图标（官方鲸鱼单色模板）
├── build/                  # electron-builder 资源：icon.icns / icon.png / icon.svg
└── release/                # 构建产物：.app + DMG
```

---

## 四、构建与部署

### 依赖
- Node（arm64）≥ 22，建议与内置版本一致（23.9.0）
- `electron`、`electron-builder`（devDependencies）
- `@deepseek-ai/dsh`、`pnpm`（dependencies，即自带运行时）

### 准备自带运行时（Node 二进制）
`runtime/node` 是构建时从本机 arm64 Node 复制的独立二进制，**不入库**。构建/打包前先执行：
```bash
mkdir -p runtime
cp /opt/homebrew/bin/node runtime/node   # 或用你本机的 arm64 node 路径
chmod +x runtime/node
```

### 开发运行
```bash
npm install          # 需先配置 npm 缓存/镜像（见下）
npm start            # electron .
```

### 打包 arm64 DMG
```bash
node_modules/.bin/electron-builder --mac   # 生成 release/*.dmg
# 若 electron 下载失败，先手动触发二进制下载：
#   electron_config_cache=... node node_modules/electron/install.js
```

### 国内网络注意
- npm 缓存建议重定向：`export npm_config_cache=~/.npm-cache`
- Electron 二进制走镜像：`export ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/`
- electron-builder 用本地已装 Electron：`build.electronDist = node_modules/electron/dist`

### 签名
- 本地自用：`codesign --deep --force --sign - "release/mac-arm64/DeepSeek Harness 自建版.app"`
- 分发需 Apple Developer 公证（`identity` 当前为 `null`）。

---

## 五、配置与数据

App 会读写 `~/.dsh` 下的若干文件：

| 文件 | 用途 |
|---|---|
| `~/.dsh/settings.yaml` | DSH 设置（模型 / 语言 `locale.preference` / 主题等） |
| `~/.dsh/quick-models.json` | 托盘「模型」快捷列表（可编辑） |
| `~/.dsh/desktop-state.json` | 本 App 自身状态（全局快捷键开关） |
| `~/.dsh/self-update.json` | 可选：桌面端自更新端点 `{ "url": "...latest.json" }` |
| `~/.dsh/storages/session_projcache.json` | 会话投影缓存（Token 统计、标题、目录） |
| `~/.dsh/sessions/` | 会话源数据（`session.jsonl.zstd`） |

---

## 六、关键实现说明

- **语言切换**：`settings.yaml` 的 `locale.preference`（`zh`/`en`），DSH 用 chokidar 监听该文件，热生效。
- **模型切换**：`agent-default-model.model`，新会话生效。
- **Token 统计**：汇总 `session_projcache.json` 各会话 `decodeTokens`，带 mtime 缓存。
- **会话重命名**：向 `session.jsonl.zstd` 末尾追加一帧 `session/title` 事件（`source.kind: 'user'`，与官方 `SessionTitleService.rename` 一致），用 `node:zlib` 的 zstd 压缩，取最大 `seq + 1` 保证单调。
- **代理**：自动探测 7890/7897/7891/1080/10808/9090 端口注入 `HTTP_PROXY`，结果缓存 10 分钟；本地 loopback 不受影响。

---

## 七、已知限制（V1）

1. **会话「恢复」未做一键直达**：DSH 无按 ID 恢复的公开 URL，会话切换需在 DSH 网页侧边栏完成；面板定位为「管理」（浏览/清理/定位）。
2. **删除/重命名「正在进行的会话」可能被服务端写回**：源数据是 append-only 日志，建议对历史会话操作。
3. **会话重命名的解压取 seq 依赖系统 `zstd` 二进制**（`/opt/homebrew/bin/zstd`）；其余能力均在自带运行时内。
4. **未公证**：本机自用无碍；分发需 Apple 签名公证。
5. **桌面端自更新仅提供客户端钩子**：需自备一个返回 `{version, url}` 的 JSON 端点。
6. **Token 仅统计输出 tokens**（`decodeTokens`）。

---

## 八、版本记录

| 版本 | 说明 |
|---|---|
| **0.1.1（V1）** | 完整桌面能力：托盘/关窗隐藏/Profile/模式/终端/插件管理/更新/模型切换/语言切换/会话管理（含重命名）/开机自启/全局快捷键/内存与 Token 显示；原生 arm64；自带运行时；官方鲸鱼图标；性能优化（代理与 Token 缓存、后台节流）。 |
