#!/bin/sh
set -eu
cd "$(dirname "$0")"
if ! [ -x /opt/homebrew/bin/python3 ] && ! [ -x /usr/local/bin/python3 ]; then
  if ! command -v brew >/dev/null; then
    printf '%s\n' "请按 docs/INSTALL.md 安装 Homebrew。See docs/INSTALL.en.md to install Homebrew."
    exit 1
  fi
  printf '%s' "Install Homebrew Python? 输入 yes 继续 › "
  read -r confirm
  [ "$confirm" = yes ] || exit 0
  brew install python
fi
exec ./omp-pocket install
