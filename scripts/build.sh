#!/bin/sh
set -eu
# 从项目根目录执行: sh scripts/build.sh
# 构建 dist/ 用于部署（Trae 平台等托管服务）

cd "$(dirname "$0")/.."
rm -rf dist
mkdir -p dist
cp -r src/ dist/src/
cp .env.example dist/
cp package.json dist/
cp run.sh dist/
chmod +x dist/run.sh
