#!/usr/bin/env bash
set -euo pipefail

repo=$PWD
image=$1
kernel=$2
work=$(mktemp -d)
loop=
cleanup() {
    mountpoint -q "$work/boot" && umount "$work/boot"
    mountpoint -q "$work/root" && umount "$work/root"
    if [[ -n "$loop" ]]; then losetup -d "$loop"; fi
    rm -rf "$work"
}
trap cleanup EXIT
mkdir -p "$work/root" "$work/boot" results
gzip -dc "$image" > "$work/oec.img"
loop=$(losetup --find --show --partscan --read-only "$work/oec.img")
udevadm settle
mount -o ro,noload "${loop}p1" "$work/boot"
mount -o ro,nologreplay "${loop}p2" "$work/root"
root="$work/root"
release="$root/etc/flippy-openwrt-release"
grep -Fx "BOARD='wxy-oect'" "$release"
grep -Fx "KERNEL_TAGS='rk35xx'" "$release"
grep -Fx "KERNEL_VERSION='$kernel'" "$release"
grep -q 'rk3566-wxy-oec-turbo-4g.dtb' "$work/boot/extlinux/extlinux.conf"
[[ -n $(find "$work/boot" -name rk3566-wxy-oec-turbo-4g.dtb -print -quit) ]]
shopt -s nullglob
modules=("$root"/lib/modules/"$kernel"*)
[[ ${#modules[@]} == 1 ]]
for name in rndis_host cdc_ncm; do
    [[ -n $(find "${modules[0]}" -name "$name.ko*" -print -quit) ]] || { echo "Missing $name"; exit 1; }
done
for path in etc/board.d/99-oec-network etc/uci-defaults/99-oec etc/hotplug.d/net/95-oec-tether \
    etc/modules.d/76-oec-tether etc/openclash/core/clash_meta; do
    test -s "$root/$path"
done
file "$root/etc/openclash/core/clash_meta" | grep -i 'aarch64'
apk="$repo/oec-imagebuilder/staging_dir/host/bin/apk"
"$apk" --root "$root" --no-network query --format json --fields name,version --installed '*' > results/packages.json
jq -r '.[] | .name' results/packages.json | sort -u > "$work/names"
while read -r name; do
    # ophub replaces the ImageBuilder kernel and modules with the matching RK35xx set.
    case "$name" in ''|'#'*|-*|kmod-*) continue ;; esac
    grep -Fxq "$name" "$work/names" || { echo "Missing package: $name"; exit 1; }
done < config/oec/packages.txt
printf 'Verified %s packages, %s, Android USB modules and OEC boot files.\n' "$(wc -l < "$work/names")" "$kernel"
