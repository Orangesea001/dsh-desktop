'use strict';

const { contextBridge } = require('electron');

// 暴露最小接口给页面（后续可扩展 profile/mode 信息、原生菜单桥接等）
contextBridge.exposeInMainWorld('dshDesktop', {
  platform: process.platform,
  arch: process.arch,
  version: '0.1.0',
});
