#!/bin/bash
# 编译并打包 DeepSeek Harness 的 macOS arm64 原生 Swift 启动器
set -e
cd "$(dirname "$0")"

echo "==> 编译 arm64 可执行文件..."
swiftc -O -swift-version 5 -target arm64-apple-macosx13.0 \
    -framework Cocoa -framework WebKit \
    main.swift -o DeepSeekHarness

APP="DeepSeek Harness.app"
echo "==> 打包 $APP ..."
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp DeepSeekHarness "$APP/Contents/MacOS/DeepSeekHarness"
cp Info.plist "$APP/Contents/Info.plist"

# 图标：若同目录存在 AppIcon.icns 则打包进去
if [ -f AppIcon.icns ]; then
  cp AppIcon.icns "$APP/Contents/Resources/AppIcon.icns"
fi

echo "==> adhoc 签名..."
codesign --force --deep --sign - "$APP"

ARCH=$(lipo -info DeepSeekHarness | awk -F': ' '{print $NF}')
echo "==> 完成: $APP (架构: $ARCH)"
