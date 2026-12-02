#!/usr/bin/env bash
set -euo pipefail
trap 'printf "Image check failed at line %s: %s\n" "$LINENO" "$BASH_COMMAND" >&2' ERR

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
cp "$image" "$work/oec.img.gz"
bash config/oec/files/usr/libexec/oec-unpack-image "$work/oec.img.gz"
unpacked=$(( $(stat -c %b "$work/oec.img") * 512 ))
# Reproduce a full flash to the measured original 8 GB eMMC on a temporary disk.
truncate -s 7818182656 "$work/oec.img"
loop=$(losetup --find --show --partscan "$work/oec.img")
udevadm settle
source config/oec/files/usr/sbin/openwrt-tf
init_oec_slots "$loop" "${loop}p"
before=$(blkid -s UUID -o value "${loop}p3")
init_oec_slots "$loop" "${loop}p"
[[ -n $before && $(blkid -s UUID -o value "${loop}p3") == "$before" ]]
a=$(blockdev --getsize64 "${loop}p2"); b=$(blockdev --getsize64 "${loop}p3")
shared=$(blockdev --getsize64 "${loop}p4")
(( a >= 2558*1048576 && b >= a && b-a < 1048576 ))
(( shared > unpacked + $(stat -c %s "$image") + 128*1048576 ))
printf 'Factory layout: A %d MiB, B %d MiB, shared %d MiB; sparse upgrade uses %d MiB plus download.\n' "$((a/1048576))" "$((b/1048576))" "$((shared/1048576))" "$((unpacked/1048576))"
mount -o ro,noload "${loop}p1" "$work/boot"
if ! mount -t btrfs -o ro,rescue=nologreplay "${loop}p2" "$work/root"; then
    blkid "${loop}p2"
    dmesg | tail -n 25
    btrfs check --readonly "${loop}p2"
    exit 1
fi
root="$work/root"
for helper in usr/sbin/openwrt-tf usr/libexec/oec-docker-storage usr/libexec/oec-unpack-image \
    usr/libexec/oec-ttyd-login usr/libexec/rpcd/oecwrt.terminal usr/libexec/rpcd/oecwrt.leases; do
    cmp "config/oec/files/$helper" "$root/$helper"
    [[ -x "$root/$helper" ]]
done
for helper in dhcp_release dhcp_release6; do
    [[ -x "$root/usr/libexec/oec-dhcp/$helper" ]]
    file "$root/usr/libexec/oec-dhcp/$helper" | grep -qi 'aarch64'
done
views="$root/www/luci-static/resources/view"
grep -Fq 'command=/usr/libexec/oec-ttyd-login' "$root/etc/init.d/ttyd"
grep -Eq "option[[:space:]]+command[[:space:]]+'/bin/login -f root'" "$root/etc/config/ttyd"
grep -Fq ".default='/bin/login -f root'" "$views/ttyd/config.js"
for view in network/dhcp.js status/include/40_dhcp.js; do
    grep -Fq 'leaseActions.actions(lease,false)' "$views/$view"
    grep -Fq 'leaseActions.actions(lease,true)' "$views/$view"
done
for asset in www/luci-static/resources/{oec/leases,view/ttyd/term}.js usr/share/rpcd/acl.d/oecwrt-{leases,terminal}.json; do
    cmp "config/oec/files/$asset" "$root/$asset"
done
release="$root/etc/flippy-openwrt-release"
grep -Fx "BOARD='wxy-oect'" "$release"
grep -Fx "KERNEL_TAGS='rk35xx'" "$release"
grep -Fx "KERNEL_VERSION='$kernel'" "$release"
grep -q 'rk3566-wxy-oec-turbo-4g.dtb' "$work/boot/extlinux/extlinux.conf"
[[ $(find "$work/boot" -type f -name '*.dtb' -printf '%f\n') == rk3566-wxy-oec-turbo-4g.dtb ]]
[[ $(awk -F: '{gsub(/[[:space:]]/, "", $14); print $14}' "$root/etc/model_database.conf") == wxy-oect ]]
shopt -s nullglob
modules=("$root"/lib/modules/"$kernel"*)
[[ ${#modules[@]} == 1 ]]
kernel_release=${modules[0]##*/}
for option in NAMESPACES PID_NS CGROUPS CGROUP_PIDS MEMCG VETH BRIDGE OVERLAY_FS NF_NAT SECCOMP \
    ROCKCHIP_RKNPU ROCKCHIP_MPP_SERVICE ROCKCHIP_MPP_RKVDEC2 ROCKCHIP_MPP_RKVENC DRM_PANFROST; do
    grep -Eq "^CONFIG_${option}=(y|m)$" "$work/boot/config-$kernel_release"
done
for node in npu@fde40000 gpu@fde60000 mpp-srv rkvenc@fdf40000 rkvdec@fdf80200; do
    [[ $(fdtget -t s "$work/boot/dtb/rockchip/rk3566-wxy-oec-turbo-4g.dtb" "/$node" status) == okay ]]
done
for module in veth bridge overlay xt_addrtype; do
    modinfo -b "$root" -k "$kernel_release" "$module" >/dev/null
done
test -x "$root/usr/libexec/rpcd/oecwrt.compose"
test -x "$root/usr/libexec/oec-docker-events"
test -x "$root/sbin/cpuinfo"
jq -e '."luci-app-dockerman".read.file["/usr/libexec/oec-docker-events"] == ["exec"]' \
    "$root/usr/share/rpcd/acl.d/oecwrt-docker-events.json" >/dev/null
cpu_fixture="$work/cpu"
mkdir -p "$cpu_fixture/policy0" "$cpu_fixture/thermal_zone0"
fdtget -t s "$work/boot/dtb/rockchip/rk3566-wxy-oec-turbo-4g.dtb" / compatible | tr ' ' '\0' > "$cpu_fixture/compatible"
for core in 0 1 2 3; do echo "processor : $core"; done > "$cpu_fixture/cpuinfo"
echo 1416000 > "$cpu_fixture/policy0/scaling_cur_freq"
echo 34400 > "$cpu_fixture/thermal_zone0/temp"
sed -e "s|/proc/device-tree/compatible|$cpu_fixture/compatible|g" -e "s|/proc/cpuinfo|$cpu_fixture/cpuinfo|g" \
    -e "s|/sys/devices/system/cpu/cpufreq|$cpu_fixture|g" -e "s|/sys/class/thermal|$cpu_fixture|g" \
    "$root/sbin/cpuinfo" > "$work/cpuinfo-test.sh"
[[ $(sh "$work/cpuinfo-test.sh") == 'Rockchip RK3566 (ARM Cortex-A55) x 4 (1416MHz, 34.4°C)' ]]
hotfix=(sbin/cpuinfo usr/libexec/oec-docker-events usr/share/rpcd/acl.d/oecwrt-docker-events.json
    www/luci-static/resources/view/dockerman/events.js)
for path in "${hotfix[@]}"; do cmp "config/oec/files/$path" "$root/$path"; done
tar -C "$root" -czf results/OECWRT-LuCI-events-cpu.tar.gz "${hotfix[@]}"
jq -e '."admin/services/dockerman/compose".action.path == "dockerman/compose"' \
    "$root/usr/share/luci/menu.d/oecwrt-compose.json" >/dev/null
bash config/oec/verify-front-led.sh "$work/boot/dtb/rockchip/rk3566-wxy-oec-turbo-4g.dtb" "$root" "$kernel_release" "$work"
catalog="$root/usr/share/oec/usb-net-drivers.txt"
for name in rndis_host cdc_ncm cdc_ether r8152 asix ax88179_178a lan78xx ipheth \
    cdc_mbim qmi_wwan rtl8xxxu mt7921u rt2800usb; do
    grep -Fxq "$name" "$catalog" || { echo "Missing USB driver: $name"; exit 1; }
done
while read -r name; do
    modinfo -b "$root" -k "$kernel_release" -F filename "$name" >/dev/null
done < "$catalog"
modprobe -d "$root" -S "$kernel_release" -R 'usb:v0BDAp8153d3000dc00dsc00dp00icFFiscFFip00in00' | grep -Fx r8152
cp "$catalog" results/usb-net-drivers.txt
for path in etc/board.d/99-oec-network etc/uci-defaults/99-oec etc/hotplug.d/net/95-oec-tether \
    etc/hotplug.d/usb/30-oec-net-drivers etc/modules.d/76-oec-tether sbin/kmod \
    lib/firmware/aic8800_usb/aic8800DC/fmacfw_calib_8800dc_u02.bin etc/openclash/core/clash_meta; do
    test -s "$root/$path"
done
grep -Fx 'ucidef_set_hostname OECWRT' "$root/etc/board.d/99-oec-network"
grep -Fx 'ucidef_set_model_name OEC' "$root/etc/board.d/99-oec-network"
grep -Fq "system.@system[0].hostname=OECWRT" "$root/etc/uci-defaults/99-oec"
grep -Fx "DISTRIB_ID='OECWRT'" "$root/etc/openwrt_release"
grep -Fq "DISTRIB_DESCRIPTION='OECWRT " "$root/etc/openwrt_release"
grep -Fx 'NAME="OECWRT"' "$root/usr/lib/os-release"
grep -Fx 'ID="oecwrt"' "$root/usr/lib/os-release"
grep -Fq 'PRETTY_NAME="OECWRT ' "$root/usr/lib/os-release"
grep -Fq 'OECWRT ' "$root/etc/banner"
grep -Fq 'echo OEC > /tmp/sysinfo/model' "$root/lib/preinit/03_oec_model"
file "$root/etc/openclash/core/clash_meta" | grep -i 'aarch64'
apk="$repo/oec-imagebuilder/staging_dir/host/bin/apk"
"$apk" --root "$root" --no-network query --format json --fields name,version --all-matches --installed '*' > results/packages.json
jq -r '.[] | .name' results/packages.json | sort -u > "$work/names"
[[ $(grep '^luci-theme-' "$work/names") == luci-theme-apioai-wrt-ui ]]
if grep -Eq '^luci-.*argon' "$work/names"; then exit 1; fi
if grep -Eq '^luci-(app-amlogic|i18n-amlogic-.*)$' "$work/names"; then exit 1; fi
for file in etc/config/amlogic usr/share/luci/menu.d/luci-app-amlogic.json usr/share/rpcd/ucode/luci.amlogic \
    usr/share/amlogic/amlogic_check_firmware.sh www/luci-static/resources/view/amlogic; do
    [[ ! -e "$root/$file" ]]
done
[[ -x "$root/usr/sbin/openwrt-update-rockchip" && -x "$root/usr/sbin/openwrt-backup" ]]
grep -Fxq uuidgen "$work/names"
# Exercise image selection and sparse unpacking without executing the updater's disk operations.
mkdir "$work/staging"
(
    cd "$work/staging"
    printf 'first' | gzip > six-one.img.gz
    printf 'selected' | gzip > six-twelve.img.gz
    sed -n '/^if \[\[ "${IMG_NAME}" == \*\.img\.gz/,/^fi$/p' "$root/usr/sbin/openwrt-update-rockchip" |
        sed "s@/usr/libexec/oec-unpack-image@$root/usr/libexec/oec-unpack-image@g" > selection.sh
    error_msg() { echo "$*" >&2; exit 1; }
    IMG_NAME=six-twelve.img.gz
    source ./selection.sh
    [[ "$IMG_NAME" == six-twelve.img && $(cat "$IMG_NAME") == selected && -f six-one.img.gz ]]
)
[[ -L "$root/etc/rc.d/S98apioai-traffic" && -x "$root/usr/libexec/apioai-traffic" ]]
[[ -L "$root/etc/rc.d/S98apioai-accelerators" && -x "$root/etc/init.d/apioai-accelerators" ]]
test -x "$root/usr/libexec/rpcd/apioai.accelerators"
test -s "$root/www/luci-static/resources/apioai/accelerators.js"
theme_pkgs=("$repo"/oec-imagebuilder/packages/luci-theme-apioai-wrt-ui-*.apk)
[[ ${#theme_pkgs[@]} == 1 ]]
theme_version=$(jq -er '.[] | select(.name == "luci-theme-apioai-wrt-ui") | .version' results/packages.json)
[[ ${theme_pkgs[0]##*/} == "luci-theme-apioai-wrt-ui-$theme_version.apk" ]]
mkdir "$work/theme"
"$apk" extract --allow-untrusted --no-chown --destination "$work/theme" "${theme_pkgs[0]}"
for file in glass.css luci.css applications.css dropdowns.js realtime.css realtime.js icons.css icons.woff2 appearance.js APIOAI-square.png; do
    cmp "$work/theme/www/luci-static/apioai-wrt-ui/$file" "$root/www/luci-static/apioai-wrt-ui/$file"
done
[[ ! -e "$root/www/luci-static/argon" && ! -e "$root/www/luci-static/bootstrap" ]]
bash config/oec/verify-settings.sh "$root" "$work"
# Exercise the legacy notification in the actual packaged LuCI module.
node - "$root/www/luci-static/resources/view/status/nftables.js" <<'NODE'
const source = require('fs').readFileSync(process.argv[2], 'utf8');
const assert = require('assert/strict');
async function warns(hasLegacyBinary, backend) {
    const rules = '*filter\n-A FORWARD -j DROP\nCOMMIT\n';
    const fs = {
        stat: () => hasLegacyBinary ? Promise.resolve({}) : Promise.reject(new Error('absent')),
        exec_direct: (path, args) => Promise.resolve(path.endsWith('/nft') ? {} :
            args?.[0] === '--version' ? 'v1.8.10 ' + backend : rules)
    };
    let warned = false;
    const module = new Function('view', 'fs', 'L', '_', 'ui', 'E', source)(
        {extend: o => o}, fs, {resolveDefault: (value, fallback) => value.catch(() => fallback)},
        text => text, {addNotification: () => { warned = true; }}, () => ({}));
    const [, v4, v6] = await module.load();
    module.checkLegacyRules(v4, v6);
    return warned;
}
(async () => {
    assert.equal(await warns(false, '(nf_tables)'), false);
    assert.equal(await warns(false, '(legacy)'), true);
    assert.equal(await warns(true, '(nf_tables)'), true);
    console.log('LuCI distinguishes nft compatibility rules from actual legacy rules');
})().catch(error => { console.error(error); process.exitCode = 1; });
NODE
while read -r name; do
    # ophub replaces the ImageBuilder kernel and modules with the matching RK35xx set.
    case "$name" in ''|'#'*|-*|kmod-*) continue ;; esac
    grep -Fxq "$name" "$work/names" || { echo "Missing package: $name"; exit 1; }
done < config/oec/packages.txt
printf 'Verified %s packages, %s USB network modules, kernel %s and OEC boot files.\n' \
    "$(wc -l < "$work/names")" "$(wc -l < "$catalog")" "$kernel"
