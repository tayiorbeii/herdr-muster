#!/usr/bin/env bash
# Copies the mod into Herdr Desktop as two folders: muster and muster-panes (Jump Pane).
# Both hold the same code. mod.open takes a popup's settings only from mod.json, and a mod
# cannot import from another mod's folder, so the second mode needs its own copy.
#   desktop/install.sh            install; stops if either folder exists
#   desktop/install.sh --replace  back up the existing folders, then replace them
# Set HERDR_APP_HOME to install somewhere other than ~/.config/herdr-app.
set -euo pipefail
unset CDPATH # It would make cd print a second path below.

source_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/muster" && pwd)"
app_home="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
mods="$app_home/mods"
[[ -d "$app_home" ]] || { echo "No Herdr Desktop folder at $app_home" >&2; exit 1; }
[[ $# -eq 0 || "$*" == "--replace" ]] || { echo "usage: $0 [--replace]" >&2; exit 2; }

existing=()
for name in muster muster-panes; do
  if [[ -e "$mods/$name" || -L "$mods/$name" ]]; then existing+=("$name"); fi
done
if (( ${#existing[@]} )) && [[ "${1:-}" != "--replace" ]]; then
  echo "Already installed: ${existing[*]}. Use --replace." >&2; exit 1
fi

# Both copies are complete before anything installed moves. The hidden folder keeps the
# app from loading them early.
mkdir -p "$mods"
staged="$(mktemp -d "$mods/.muster-install.XXXXXX")"
backup=""
installed=()
finish() {
  local status=$?
  if (( status )); then
    for name in ${installed[@]+"${installed[@]}"}; do rm -rf "${mods:?}/$name"; done
    if [[ -n "$backup" ]]; then
      for name in "${existing[@]}"; do
        if [[ -e "$backup/$name" || -L "$backup/$name" ]]; then mv "$backup/$name" "$mods/$name"; fi
      done
    fi
    echo "Install failed. The mods folder is as it was." >&2
  fi
  rm -rf "$staged"
}
trap finish EXIT

for name in muster muster-panes; do
  mkdir "$staged/$name"
  cp "$source_dir"/*.js "$staged/$name/"
done
cp "$source_dir/mod.json" "$staged/muster/mod.json"
cp "$source_dir/mod.panes.json" "$staged/muster-panes/mod.json"

if (( ${#existing[@]} )); then
  backup="${XDG_STATE_HOME:-$HOME/.local/state}/herdr-muster/backups/$(date +%Y%m%d-%H%M%S)-$$"
  mkdir -p "$backup"
  for name in "${existing[@]}"; do mv "$mods/$name" "$backup/"; done
  echo "Backed up ${existing[*]} to $backup"
fi
for name in muster muster-panes; do
  mv "$staged/$name" "$mods/$name"
  installed+=("$name")
  echo "Installed $mods/$name"
done
