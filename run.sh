#!/bin/sh
set -eu
# 部署启动脚本：平台以 nodejs 运行时执行本脚本
# 服务端零运行时依赖（src/supabase.js 只用原生 fetch），因此无需安装 node_modules

cd "$(dirname "$0")"
exec node src/server.js
