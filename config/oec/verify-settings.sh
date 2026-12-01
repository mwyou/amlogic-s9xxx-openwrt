#!/usr/bin/env bash
# Verify the installed settings and exercise the ARM dnsmasq on an isolated virtual LAN.
set -euo pipefail
trap 'printf "Settings check failed at line %s: %s\n" "$LINENO" "$BASH_COMMAND" >&2' ERR
root=$1
work=$2
uci() { qemu-aarch64-static -L "$root" "$root/sbin/uci" -q -c "$root/etc/config" "$@"; }

[[ $(uci get luci.main.mediaurlbase) == /luci-static/apioai-wrt-ui ]]
[[ $(uci get 'argon.@global[0].primary') == '#F4B9BD' ]]
[[ $(uci get 'argon.@global[0].dark_primary') == '#F8CECF' ]]
[[ $(uci get 'argon.@global[0].mode') == normal ]]
[[ $(uci get 'argon.@global[0].online_wallpaper') == none ]]
grep -Fq '.cbi-button-apply { color: #3c2935' "$root/usr/share/ucode/luci/template/themes/argon/header_login.ut"
wallpaper_dir=/www/luci-static/argon/background
wallpaper=wallhaven-e8r75w.png
[[ $(find "$root$wallpaper_dir" -maxdepth 1 -iregex '.*\.\(jpe?g\|png\|gif\|webp\|mp4\|webm\)' -printf '%f\n') == "$wallpaper" ]]
cmp "config/oec/files$wallpaper_dir/$wallpaper" "$root$wallpaper_dir/$wallpaper"
cmp "$root/www/luci-static/apioai-wrt-ui/login-background.png" "$root$wallpaper_dir/$wallpaper"
printf 'Verified local Argon login background: %s\n' "$wallpaper"

board="$root/etc/board.d/99-oec-network"
grep -Fqx 'ucidef_set_interfaces_lan_wan "$lan_device" usb0' "$board"
gateway=$(awk '$1=="ucidef_set_interface" && $2=="lan" && $3=="ipaddr" {print $4}' "$board")
[[ "$gateway" == 192.168.1.1 ]]
[[ -L "$root/etc/rc.d/S19dnsmasq" && -x "$root/etc/init.d/dnsmasq" ]]
[[ $(uci get dhcp.lan.interface) == lan && $(uci get dhcp.wan.ignore) == 1 ]]
[[ $(uci get dhcp.lan.ignore || echo 0) == 0 ]]
start=$(uci get dhcp.lan.start)
limit=$(uci get dhcp.lan.limit)
lease=$(uci get dhcp.lan.leasetime)
[[ "$start/$limit/$lease" == 100/150/12h ]]
prefix=${gateway%.*}
end=$((start + limit - 1))

server=oec-server-$$
client=oec-client-$$
pid=
cleanup() {
    if [[ -n "$pid" ]]; then kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; fi
    ip netns del "$client" 2>/dev/null || true
    ip netns del "$server" 2>/dev/null || true
}
trap cleanup EXIT
ip netns add "$server"
ip netns add "$client"
ip -n "$server" link add eth0 type veth peer name peer0
ip -n "$server" link set peer0 netns "$client"
ip -n "$server" addr add "$gateway/24" dev eth0
ip -n "$server" link set lo up
ip -n "$server" link set eth0 up
ip -n "$client" link set peer0 up
ip netns exec "$server" qemu-aarch64-static -L "$root" "$root/usr/sbin/dnsmasq" \
    --keep-in-foreground --conf-file=/dev/null --no-resolv --no-hosts --log-facility=- \
    --user=root --group=root --interface=eth0 --bind-interfaces --dhcp-authoritative \
    --pid-file="$work/dnsmasq.pid" --dhcp-leasefile="$work/dnsmasq.leases" \
    --dhcp-range="$prefix.$start,$prefix.$end,255.255.255.0,$lease" &
pid=$!
cat > "$work/on-lease" <<'EOF'
#!/bin/sh
[ "$1" = bound ] || exit 0
printf '%s\n' "$ip" "$router" "$dns" > "${0%/*}/lease-result"
EOF
chmod +x "$work/on-lease"
ip netns exec "$client" udhcpc \
    -f -n -q -i peer0 -s "$work/on-lease" -t 5 -T 2
mapfile -t received < "$work/lease-result"
ip=${received[0]}
[[ ${ip%.*} == "$prefix" && ${received[1]} == "$gateway" && ${received[2]} == "$gateway" ]]
(( ${ip##*.} >= start && ${ip##*.} <= end ))
printf 'DHCP lease %s, gateway %s, DNS %s, pool %s.%s-%s.%s, lease time %s\n' \
    "$ip" "${received[1]}" "${received[2]}" "$prefix" "$start" "$prefix" "$end" "$lease"
