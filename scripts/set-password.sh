#!/usr/bin/env bash
set -euo pipefail

repo_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
env_file="$repo_dir/.env"
gui=false
if command -v kdialog >/dev/null 2>&1 && [[ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]]; then
  gui=true
fi

show_error() {
  if $gui; then kdialog --title "Coding WebUI" --error "$1"; else printf 'Error: %s\n' "$1" >&2; fi
}

while true; do
  if $gui; then
    password="$(kdialog --title "Coding WebUI password" --password "Enter a new website password (12+ characters):")" || exit 0
    confirm="$(kdialog --title "Confirm Coding WebUI password" --password "Enter the same password again:")" || exit 0
  elif [[ -t 0 ]]; then
    read -r -s -p "New Coding WebUI password (12+ characters): " password; printf '\n'
    read -r -s -p "Confirm password: " confirm; printf '\n'
  else
    printf 'A graphical session or interactive terminal is required.\n' >&2
    exit 1
  fi

  if [[ "$password" != "$confirm" ]]; then show_error "The passwords do not match."; continue; fi
  if (( ${#password} < 12 )); then show_error "Use at least 12 characters."; continue; fi
  safe_password='^[A-Za-z0-9._~!@#$%^&*+=,:/?-]+$'
  if [[ ! "$password" =~ $safe_password ]]; then
    show_error "Use letters, numbers, or: . _ ~ ! @ # $ % ^ & * + = , : / ? -"
    continue
  fi
  break
done

umask 077
tmp_file="$(mktemp "${env_file}.tmp.XXXXXX")"
trap 'rm -f -- "$tmp_file"' EXIT
updated=false
{
  if [[ -f "$env_file" ]]; then
    while IFS= read -r line || [[ -n "$line" ]]; do
      if [[ "$line" == WEBUI_PASSWORD=* ]]; then
        if ! $updated; then printf "WEBUI_PASSWORD='%s'\n" "$password"; updated=true; fi
      else
        printf '%s\n' "$line"
      fi
    done < "$env_file"
  fi
  if ! $updated; then printf "WEBUI_PASSWORD='%s'\n" "$password"; fi
} > "$tmp_file"
chmod 600 "$tmp_file"
mv -- "$tmp_file" "$env_file"
trap - EXIT
unset password confirm

(cd "$repo_dir" && docker compose up -d --force-recreate coding-webui)

message="Password updated and Coding WebUI restarted. Reopen the website if the browser cached the old login."
if $gui; then kdialog --title "Coding WebUI" --msgbox "$message"; else printf '%s\n' "$message"; fi
