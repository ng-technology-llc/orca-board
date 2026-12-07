#!/usr/bin/env bash
# 装固定版本的 Playwright chromium-headless-shell，校验 zip 与可执行文件 sha256，不对就不装。本机和 CI 用的是同一份。
# 用法：tools/install-chromium-headless-shell.sh [ms-playwright 缓存目录]
# 升级：对照 playwright-core/browsers.json 同步改 REVISION、VERSION 和下面四行 zip_sum / bin_sum。
set -euo pipefail

REVISION=1255
VERSION=159.0.8154.6

case "$(uname -s)-$(uname -m)" in
  Linux-x86_64)
    url_rel="linux64/chrome-headless-shell-linux64.zip"
    subdir="chrome-headless-shell-linux64"
    zip_sum="77a6442fd3c8acd3bef9e1067fc26f5ef464277d22f0e8cb58dc3e4077a3e458"
    bin_sum="24eb0a14de64ab0c9c2e283a5512ca817db64af8fd853cdb4d818f19a8e23b9b"
    ;;
  Linux-aarch64|Linux-arm64)
    url_rel="linux-arm64/chrome-headless-shell-linux-arm64.zip"
    subdir="chrome-headless-shell-linux-arm64"
    zip_sum="e1262e9f4f244c441dcb54aa0e9abe4cf7b266ab02dc666fd975bd55aba9b3dc"
    bin_sum="3e818d32e2fe5749b54c65179d282d14d0af39010ed0fbdd24122af1aca22046"
    ;;
  Darwin-x86_64)
    url_rel="mac-x64/chrome-headless-shell-mac-x64.zip"
    subdir="chrome-headless-shell-mac-x64"
    zip_sum="89c56fb080ab4e9ba76656d5669af2b2dfc313c11434871e8f4e351c08a5ffca"
    bin_sum="2a878c4e649338940a6d49b37a82c2a638bea96a3aeb15305726808c739d6b74"
    ;;
  Darwin-arm64)
    url_rel="mac-arm64/chrome-headless-shell-mac-arm64.zip"
    subdir="chrome-headless-shell-mac-arm64"
    zip_sum="b08e7beaf02a19e2ee5ed6955f9c3853ab9176cd5bb57ba87afbb82e9f81cc29"
    bin_sum="605805a90bbf1ed37d35929c086a829a7b4e67d4324032e813853de61d0b7170"
    ;;
  *)
    echo "不支持的平台：$(uname -s)-$(uname -m)" >&2
    exit 1
    ;;
esac

resolve_cache_root() {
  if [ -n "${1:-}" ]; then
    printf '%s\n' "$1"
    return
  fi
  if [ -n "${PLAYWRIGHT_BROWSERS_PATH:-}" ] && [ "${PLAYWRIGHT_BROWSERS_PATH}" != "0" ]; then
    printf '%s\n' "$PLAYWRIGHT_BROWSERS_PATH"
    return
  fi
  if [ "$(uname -s)" = "Darwin" ]; then
    printf '%s\n' "$HOME/Library/Caches/ms-playwright"
  else
    printf '%s\n' "${XDG_CACHE_HOME:-$HOME/.cache}/ms-playwright"
  fi
}

verify_sha256() {
  local expected=$1
  local target=$2
  local label=$3
  if command -v sha256sum >/dev/null 2>&1; then
    if ! printf '%s  %s\n' "$expected" "$target" | sha256sum -c --quiet -; then
      echo "SHA-256 校验失败（${label}）：${target}" >&2
      return 1
    fi
  elif command -v shasum >/dev/null 2>&1; then
    if ! printf '%s  %s\n' "$expected" "$target" | shasum -a 256 -c --quiet -; then
      echo "SHA-256 校验失败（${label}）：${target}" >&2
      return 1
    fi
  else
    echo "缺少 sha256sum 或 shasum，无法校验文件完整性" >&2
    return 1
  fi
}

cache_root=$(resolve_cache_root "${1:-}")
target_dir="${cache_root}/chromium_headless_shell-${REVISION}"
target_bin="${target_dir}/${subdir}/chrome-headless-shell"

if [ -f "$target_bin" ]; then
  verify_sha256 "$bin_sum" "$target_bin" "cached-binary"
  chmod +x "$target_bin"
  echo "chromium-headless-shell ${VERSION} (r${REVISION}) 校验通过：${target_bin}"
  exit 0
fi

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

base_url="${ORCA_PLAYWRIGHT_DOWNLOAD_BASE_URL:-https://cdn.playwright.dev/builds/cft/${VERSION}}"
archive_path="${tmp}/archive.zip"
curl -fsSL -o "$archive_path" "${base_url}/${url_rel}"
verify_sha256 "$zip_sum" "$archive_path" "download-zip"

extract_dir="${tmp}/extracted"
mkdir -p "$extract_dir"
if command -v unzip >/dev/null 2>&1; then
  unzip -q "$archive_path" -d "$extract_dir"
else
  python3 -m zipfile -e "$archive_path" "$extract_dir"
fi

extracted_bin="${extract_dir}/${subdir}/chrome-headless-shell"
if [ ! -f "$extracted_bin" ]; then
  echo "解压后缺少预期可执行文件：${extracted_bin}" >&2
  exit 1
fi
verify_sha256 "$bin_sum" "$extracted_bin" "extracted-binary"
chmod +x "$extracted_bin"

mkdir -p "$cache_root"
rm -rf "$target_dir"
mv "$extract_dir" "$target_dir"
echo "装好了：${target_bin} (${VERSION}, r${REVISION})"
