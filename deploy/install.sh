#!/bin/bash
# Usage: sudo bash deploy/install.sh /path/to/verified-runtime-files private-ip
# A private installation never requests public certificates or opens a firewall.
set -Eeuo pipefail
umask 022
die() { echo "$*" >&2; exit 1; }
[[ $EUID == 0 ]] || die 'Run the installer as root.'
[[ $# == 2 || ( $# == 3 && ${3:-} == --relay ) ]] || die 'Usage: install.sh runtime-directory private-ip [--relay]'
runtime=$(realpath "$1")
ip=$2
external=off
if [[ ${3:-} == --relay ]]; then external=relay; fi
[[ $ip =~ ^(10\.[0-9]{1,3}|172\.(1[6-9]|2[0-9]|3[01])|192\.168|127\.0)\.[0-9]{1,3}\.[0-9]{1,3}$ ]] || die 'Expected an assigned private IPv4 address.'
ip -4 -o addr show | awk '{split($4,a,"/");print a[1]}' | grep -Fxq "$ip" || die 'Address is not assigned on this server.'
cd "$(dirname "$0")/.."
for tool in tar xz sha256sum systemctl runuser useradd curl flock; do command -v "$tool" >/dev/null || die "Missing: $tool"; done
exec 9>/run/webshow-install.lock
flock -n 9 || die 'Another Webshow install is in progress.'
case "$(uname -m)" in
  aarch64) arch=arm64; edge=arm64 ;;
  x86_64) arch=x64; edge=amd64 ;;
  *) die 'Unsupported CPU architecture.' ;;
esac
node="node-v24.24.0-linux-$arch"
caddy="caddy_2.11.9_linux_$edge.tar.gz"
runtime_hashes=$(awk -v a="$node.tar.xz" -v b="$caddy" '$2==a || $2==b' deploy/runtime.sha256)
[[ $(wc -l <<< "$runtime_hashes") == 2 ]] || die 'Missing runtime checksums.'
(cd "$runtime" && sha256sum --check - <<< "$runtime_hashes")
sha256sum --check --quiet SHA256SUMS
base=/opt/webshow
config=/etc/webshow
current=$base/current
version=$(sha256sum SHA256SUMS | cut -c1-16)
previous=$(readlink -f "$current" 2>/dev/null || true)
release="$base/releases/$version"
if [[ -e $base && ! -f $base/.owned ]]; then die "$base exists and is not managed by Webshow."; fi
if [[ ! -f $base/.owned ]]; then
  for name in webshow webshow-edge; do
    if id "$name" >/dev/null 2>&1; then die "Account $name already exists."; fi
  done
  for path in "$config" /var/lib/webshow /var/lib/webshow-edge /var/backups/webshow /etc/systemd/system/webshow* /usr/local/sbin/webshow-admin; do
    [[ ! -e $path ]] || die "$path already exists."
  done
fi
install -d -m 0755 "$base" "$base/releases" "$config"
touch "$base/.owned"
for name in webshow webshow-edge; do
  id "$name" >/dev/null 2>&1 || useradd --system --user-group --no-create-home --home-dir "/var/lib/$name" --shell /usr/sbin/nologin "$name"
  install -d -m 0700 -o "$name" -g "$name" "/var/lib/$name"
done
install -d -m 0700 -o webshow -g webshow /var/backups/webshow
if [[ ! -d $release ]]; then
  stage=$(mktemp -d "$base/releases/.staging.XXXXXXXX")
  chmod 755 "$stage"
  while read -r sum file; do
    [[ $file =~ ^[a-zA-Z0-9_./-]+$ && $file != /* && $file != *..* && ! -L $file ]] || die 'Unexpected file in release.'
    install -D -m 0644 "$file" "$stage/$file"
  done < SHA256SUMS
  install -m 0644 SHA256SUMS "$stage/"
  (cd "$stage" && sha256sum --check --quiet SHA256SUMS)
  mkdir "$stage/bin"
  tar -xJf "$runtime/$node.tar.xz" -C "$stage/bin" --no-same-owner --strip-components=2 "$node/bin/node"
  tar -xzf "$runtime/$caddy" -C "$stage/bin" --no-same-owner caddy
  chmod 755 "$stage/bin/"{node,caddy}
  "$stage/bin/node" -e "require('node:sqlite')"
  "$stage/bin/caddy" version
  mv -T "$stage" "$release"
fi
(cd "$release" && sha256sum --check --quiet SHA256SUMS)
if [[ ! -f $config/server.env ]]; then
  [[ ! -f /var/lib/webshow/webshow.sqlite ]] || die 'Existing database without configuration.'
  install -m 0600 /dev/null "$config/server.env"
  cat > "$config/server.env" <<EOF
NODE_ENV=production
WEBSHOW_LIVE_DIR=/var/lib/webshow
WEBSHOW_LIVE_PORT=4310
WEBSHOW_LIVE_ORIGIN=https://$ip:8443
WEBSHOW_TUNNEL_PORT=4310
WEBSHOW_EXTERNAL=$external
WEBSHOW_CONTACT=请联系向你提供邀请码的站点管理员
WEBSHOW_FOOTER=内网试运行
EOF
  sed "s/__PRIVATE_IP__/$ip/g" "$release/deploy/Caddyfile.private" > "$config/Caddyfile"
fi
[[ -f $config/Caddyfile ]] || die 'Missing Caddyfile. Restore configuration before continuing.'
runuser -u webshow-edge -- env HOME=/var/lib/webshow-edge XDG_DATA_HOME=/var/lib/webshow-edge/data \
  XDG_CONFIG_HOME=/var/lib/webshow-edge/config "$release/bin/caddy" validate --config "$config/Caddyfile" --adapter caddyfile
if [[ ! -e /var/lib/webshow/webshow.sqlite ]]; then
  [[ ! -L "$current" ]] || die 'Missing production database. Restore the data volume first.'
  (cd "$release"; runuser -u webshow -- env WEBSHOW_LIVE_DIR=/var/lib/webshow ./bin/node live/admin.mjs init >/dev/null)
elif [[ -L "$current" && $previous != "$release" ]]; then
  /usr/local/sbin/webshow-admin backup /var/backups/webshow
fi
activate() {
  local dir=$1
  [[ -d $dir && $dir == "$base/releases/"* ]] || return 1
  ln -s "$dir" "$base/.link.$$"
  mv -Tf "$base/.link.$$" "$current"
  install -m 0755 "$dir/deploy/webshow-admin" /usr/local/sbin/webshow-admin
  install -m 0644 "$dir/deploy/"webshow*.{service,timer} /etc/systemd/system/
  systemctl daemon-reload
  systemctl reset-failed webshow.service webshow-edge.service 2>/dev/null || true
  systemctl enable webshow.service webshow-edge.service webshow-backup.timer
  systemctl restart webshow.service webshow-edge.service webshow-backup.timer
}
probe() {
  local host resolve
  local ca=/var/lib/webshow-edge/data/caddy/pki/authorities/local/root.crt
  local -a tls=()
  host=$(sed -n 's#^WEBSHOW_LIVE_ORIGIN=https://##p' "$config/server.env")
  resolve=$host
  [[ $host == *:* ]] || resolve="$host:443"
  if grep -q 'tls internal' "$config/Caddyfile"; then tls=(--cacert "$ca"); fi
  for n in {1..35}; do
    if systemctl is-active --quiet webshow-edge.service &&
        curl --noproxy '*' -fsS --max-time 3 "${tls[@]}" --resolve "$resolve:$ip" \
          "https://$host/readyz" 2>/dev/null | grep -q '"ok":true'; then return 0; fi
    sleep 1
  done
  return 1
}
rollback() {
  trap - ERR
  if [[ "$previous" == "$base/releases/"* && -d "$previous" && "$previous" != "$release" ]]; then
    echo 'Activation failed. Rolling back to previous executable.' >&2
    activate "$previous"
    probe || echo 'Check previous deployment manually.' >&2
  fi
  exit 1
}
trap rollback ERR
activate "$release"
probe
systemctl start webshow-backup.service
trap - ERR
printf 'Webshow release %s ready. New administrator: sudo webshow-admin bootstrap\n' "$version"
