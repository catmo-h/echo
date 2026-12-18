#!/bin/bash
set -euo pipefail
umask 077

directory=$(cd -- "$(dirname -- "$0")" && pwd -P)
app=''
for candidate in "$directory/Echo.app" "$HOME/Applications/Echo.app" /Applications/Echo.app; do
  if [[ -x "$candidate/Contents/Resources/node" && -f "$candidate/Contents/Resources/media-setup/setup-media.mjs" ]]; then
    app=$candidate
    break
  fi
done
[[ -n "$app" ]] || { printf '%s\n' '请先解压 Echo，或将 Echo.app 放入应用程序目录。'; exit 1; }
[[ "$(/usr/bin/uname -m)" == arm64 ]] || { printf '%s\n' '此安装程序适用于 Apple 芯片。'; exit 1; }
/usr/bin/codesign --verify --deep "$app"
resources="$app/Contents/Resources"
data=$(/usr/bin/printenv TINGJU_DATA_DIR || true)
if [[ -z "$data" ]]; then data="$HOME/Library/Application Support/听句"; fi
destination="$data/media"
if [[ -f "$destination/manifest.json" ]]; then
  for worker in transcribe-local.py media-runtime.py proofread.py; do
    /bin/cp "$resources/media-setup/$worker" "$destination/$worker"
  done
  printf '%s\n' '媒体工具已更新。请重新打开 Echo。本地识别模型会在首次使用时下载。'
  exit 0
fi
if [[ -e "$destination" || -L "$destination" ]]; then
  printf '%s\n' "媒体工具目录不完整，请先移走此目录，再重试。" "$destination"
  exit 1
fi
/bin/mkdir -p "$data"
stage=$(/usr/bin/mktemp -d "$data/.media-setup.XXXXXXXX")
cleanup() { /bin/rm -rf -- "$stage"; }
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Download tools from the upstream project. Use the verified Apple silicon asset.
printf '%s\n' '正在下载媒体工具。首次安装需要联网。'
/usr/bin/curl --proto '=https' --proto-redir '=https' --fail --location --silent --show-error \
  --retry 2 --connect-timeout 20 --max-time 180 \
  --output "$stage/uv.tar.gz" 'https://github.com/astral-sh/uv/releases/download/0.13.9/uv-aarch64-apple-darwin.tar.gz'
(cd "$stage" && printf '%s  %s\n' '5aeca67f2283f75235de40d0bd9c0a5bbc5fce23b6d48b3bf9fa1b2db08382ca' uv.tar.gz | /usr/bin/shasum -a 256 -c -)
/usr/bin/tar -xzf "$stage/uv.tar.gz" -C "$stage" uv-aarch64-apple-darwin/uv
(cd "$stage" && "$resources/node" "$resources/media-setup/setup-media.mjs" \
  --portable --uv "$stage/uv-aarch64-apple-darwin/uv" --dir "$stage/media" --multilingual)
"$resources/node" -e '
  const fs=require("node:fs");
  const [prepared,destination]=process.argv.slice(1);
  if(fs.existsSync(destination)) throw Error("媒体工具目录已存在，请重新打开 Echo。");
  fs.renameSync(prepared,destination);
' "$stage/media" "$destination"
for worker in transcribe-local.py media-runtime.py proofread.py; do
    /bin/cp "$resources/media-setup/$worker" "$destination/$worker"
  done
  printf '%s\n' '媒体工具已更新。请重新打开 Echo。本地识别模型会在首次使用时下载。'
