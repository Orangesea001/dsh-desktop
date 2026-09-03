# Swift arm64 启动器（DeepSeek Harness macOS App）

DeepSeek Harness 的 macOS **arm64 原生**启动器，用 Swift + WKWebView 实现。相比 x86_64 版（需 Rosetta 转译）和 Electron 版，启动更快、更省内存。

## 特性

- **arm64 原生**：Apple Silicon 上无需 Rosetta，秒开
- **自动拉起服务**：双击时若 3080 未运行，自动执行 `npx @deepseek-ai/dsh web` 启动
- **退出即停服务**：关窗口 / Cmd+Q 时一并停掉后台 DSH 服务，下次打开即为全新启动
- 内嵌 WKWebView，直接显示 `http://127.0.0.1:3080`

## 依赖

- macOS 13+（Apple Silicon）
- Xcode 命令行工具（`swiftc`）
- Node.js（用于运行 DSH 本体）

## 编译

一键脚本：

```bash
./build.sh
```

或手动：

```bash
swiftc -O -swift-version 5 -target arm64-apple-macosx13.0 \
    -framework Cocoa -framework WebKit main.swift -o DeepSeekHarness
```

## 使用

1. 把生成的 `DeepSeek Harness.app` 拖到「应用程序」或桌面
2. 双击打开即可（本地 adhoc 签名，无隔离属性，可直接打开）

## 文件说明

- `main.swift`：启动器全部逻辑
- `Info.plist`：app 配置（bundle id、版本号等）
- `AppIcon.icns`：应用图标
- `build.sh`：一键编译打包脚本

## 行为逻辑

1. 双击启动 → 检查 `127.0.0.1:3080` 是否已运行
2. 未运行 → 后台拉起 `npx @deepseek-ai/dsh web`（日志写入 `~/.dsh/dsh-web.log`）
3. 轮询等待服务就绪 → 在 WKWebView 中加载界面
4. 关窗口 / Cmd+Q → 停掉后台 DSH 服务 → 退出
