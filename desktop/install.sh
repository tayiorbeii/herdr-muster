#!/usr/bin/env bash
# Copies the mod into Herdr Desktop as two folders: muster and muster-panes (Jump Pane).
# Both hold the same code. mod.open takes a popup's settings only from mod.json, and a mod
# cannot import from another mod's folder, so the second mode needs its own copy.
#   desktop/install.sh            install; stops if either folder exists
#   desktop/install.sh --replace  back up the existing folders, then replace them
# Set HERDR_APP_HOME to install somewhere other than ~/.config/herdr-app.
set -euo pipefail

source_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/muster" && pwd)"
app_home="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
mods="$app_home/mods"
[[ -d "$app_home" ]] || { echo "No Herdr Desktop folder at $app_home" >&2; exit 1; }
[[ $# -eq 0 || "$*" == "--replace" ]] || { echo "usage: $0 [--replace]" >&2; exit 2; }

existing=()
for name in muster muster-panes; do
  if [[ -e "$mods/$name" || -L "$mods/$name" ]]; then existing+=("$name"); fi
done
if (( ${#existing[@]} )); then
  [[ "${1:-}" == "--replace" ]] || { echo "Already installed: ${existing[*]}. Use --replace." >&2; exit 1; }
  backup="${XDG_STATE_HOME:-$HOME/.local/state}/herdr-muster/backups/$(date +%Y%m%d-%H%M%S)-$$"
  mkdir -p "$backup"
  for name in "${existing[@]}"; do mv "$mods/$name" "$backup/"; done
  echo "Backed up ${existing[*]} to $backup"
fi

mkdir -p "$mods"
for name in muster muster-panes; do
  # A hidden name keeps the app from loading a half-copied mod.
  staged="$(mktemp -d "$mods/.$name.XXXXXX")"
  chmod 755 "$staged"
  cp "$source_dir"/*.js "$staged/"
  if [[ "$name" == muster ]]; then cp "$source_dir/mod.json" "$staged/mod.json"
  else cp "$source_dir/mod.panes.json" "$staged/mod.json"; fi
  mv "$staged" "$mods/$name"
  echo "Installed $mods/$name"
done
