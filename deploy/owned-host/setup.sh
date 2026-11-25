#!/bin/sh
set -eu
mode=${1:---check}
account=${2:-}
case "$mode" in --check|--install) ;; *) echo 'Usage: setup.sh --check | --install USER' >&2; exit 2 ;; esac
if [ "$mode" = --install ]; then
  if [ "$(id -u)" != 0 ]; then echo 'Run installation with sudo.' >&2; exit 2; fi
  case "$account" in ''|root|-*|*[!a-zA-Z0-9_-]*) echo 'Specify an existing non-root user.' >&2; exit 2 ;; esac
  id "$account" >/dev/null
  . /etc/os-release
  case "$ID" in ubuntu|debian) ;; *) echo 'Automatic setup supports Ubuntu and Debian.' >&2; exit 2 ;; esac
  if ! command -v docker >/dev/null 2>&1; then
    apt-get update
    DEBIAN_FRONTEND=noninteractive apt-get install -y docker.io
  fi
  if ! command -v python3 >/dev/null 2>&1 || ! command -v sshd >/dev/null 2>&1; then
    apt-get update
    DEBIAN_FRONTEND=noninteractive apt-get install -y python3 openssh-server
  fi
  systemctl enable --now docker
  systemctl enable --now ssh
  usermod -aG docker "$account"
  echo 'Installation complete. Reconnect SSH to apply docker group membership.'
  exit 0
fi
command -v python3 >/dev/null 2>&1 || { echo 'Python 3 is missing.' >&2; exit 1; }
python3 - <<'PY'
import json, os, platform, shutil, subprocess
report = dict(os=platform.system(), architecture=platform.machine(), user=os.getuid(), dockerInstalled=bool(shutil.which('docker')), freeBytes=shutil.disk_usage('/').free)
try:
    result = subprocess.run(['docker', 'info', '--format', '{{.ServerVersion}}'], capture_output=True, text=True, timeout=15)
    report['dockerAccessible'] = result.returncode == 0
    report['dockerVersion'] = result.stdout.strip() if result.returncode == 0 else None
except (FileNotFoundError, subprocess.TimeoutExpired):
    report['dockerAccessible'] = False
    report['dockerVersion'] = None
print(json.dumps(report))
raise SystemExit(0 if report['dockerAccessible'] and report['os'] == 'Linux' else 1)
PY
