#!/usr/bin/env bash
set -euo pipefail

root=$PWD
profile="$root/config/oec"
builder="$root/oec-imagebuilder"
packager="$root/ophub"
mkdir -p "$builder" "$packager/openwrt-armsr"
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT

fetch() {
    local url=$1 destination=$2 digest=$3
    curl --fail --show-error --silent --location --retry 4 --retry-all-errors "$url" -o "$destination"
    printf '%s  %s\n' "$digest" "$destination" | sha256sum --check --status
}

version=25.12.2
ib="immortalwrt-imagebuilder-$version-armsr-armv8.Linux-x86_64.tar.zst"
fetch "https://downloads.immortalwrt.org/releases/$version/targets/armsr/armv8/$ib" "$scratch/$ib" \
    a8c1ffda15e7d79854ff4afd711da3e7224e84945c79f03d80fc6cf48727cb9c
tar --zstd -xf "$scratch/$ib" -C "$builder" --strip-components=1
mkdir -p "$builder/packages" "$builder/files/etc/openclash/core"

# Package the native LuCI theme and its small tmpfs traffic sampler.
theme=luci-theme-apioai-wrt-ui
theme_version=1.1.0-r1
cp -a "$profile/$theme" "$scratch/theme"
chmod 755 "$scratch/theme/etc/init.d/apioai-traffic" "$scratch/theme/usr/libexec/apioai-traffic" \
    "$scratch/theme/etc/uci-defaults/90-apioai-wrt-ui"
mkdir -p "$scratch/theme/etc/rc.d"
ln -s ../init.d/apioai-traffic "$scratch/theme/etc/rc.d/S98apioai-traffic"
"$builder/staging_dir/host/bin/apk" mkpkg --files "$scratch/theme" \
    --info "name:$theme" --info "version:$theme_version" --info arch:noarch \
    --info license:GPL-2.0-only --info 'description:OECWRT liquid glass LuCI theme' \
    --info 'depends:luci-base luci-theme-argon' --output "$builder/packages/$theme-$theme_version.apk"

# The official luci-light collection hard-depends on Bootstrap. Supply the same
# web server, protocols and admin modules with Argon so luci-ssl and the distro
# defaults can keep their normal dependency on luci-light.
"$builder/staging_dir/host/bin/apk" mkpkg \
    --info name:oec-luci-light --info version:1-r1 --info arch:aarch64_generic \
    --info license:Apache-2.0 --info 'description:LuCI light with Argon for OEC' \
    --info provides:luci-light=1 \
    --info 'depends:luci-mod-admin-full luci-app-firewall luci-proto-ipv6 luci-proto-ppp luci-theme-argon rpcd-mod-rrdns uhttpd uhttpd-mod-ubus' \
    --output "$builder/packages/oec-luci-light-1-r1.apk"

# The two out-of-feed LuCI apps follow the same maintainers as mwyou/OpenWRT-CI.
easy=https://github.com/EasyTier/luci-app-easytier/releases/download/v2.6.4
fetch "$easy/EasyTier-v2.6.4-aarch64_generic-SNAPSHOT.zip" "$scratch/easytier.zip" \
    8d9c037a515946f03e50a4ab8649613285f413200c15820fe00907aeaf882152
unzip -jq "$scratch/easytier.zip" 'easytier-2*.apk' 'luci-app-easytier-*.apk' \
    'luci-i18n-easytier-zh-cn-*.apk' -d "$builder/packages"

wol=https://github.com/VIKINGYFY/packages/releases/download/apk-packages-arm64
fetch "$wol/luci-app-wolultra-20261016-r1.apk" "$builder/packages/luci-app-wolultra-20261016-r1.apk" \
    134e7515355482305092ca725355129fbe7cb221d9f6e9b3bc35b7d70d09ce1d
fetch "$wol/luci-i18n-wolultra-zh-cn-20261016-r1.apk" "$builder/packages/luci-i18n-wolultra-zh-cn-20261016-r1.apk" \
    dbeafcb2a6cc954af349e44e9e806fd778e865d6507fbfb45cf09cb068e52051

box=https://github.com/ophub/luci-app-amlogic/releases/download/26.11.2801-js
fetch "$box/luci-app-amlogic-26.11.2801-r2.apk" "$builder/packages/luci-app-amlogic-26.11.2801-r2.apk" \
    aa1fd0f08fef5ae6dda8419f54f5e2c915beb2399e0e909894560dbd4d7af8d7
fetch "$box/luci-i18n-amlogic-zh-cn-0.apk" "$builder/packages/luci-i18n-amlogic-zh-cn-0.apk" \
    868b3e586786c57a8f88781edb1f113412284a45870f2b0b81952408899165f8

fetch https://github.com/MetaCubeX/mihomo/releases/download/v1.19.34/mihomo-linux-arm64-v1.19.34.gz \
    "$scratch/mihomo.gz" daaf78a6240a282cdfd75bcbf98fe321f6bd52765cc29e79f344191198f0b50f
gzip -dc "$scratch/mihomo.gz" > "$builder/files/etc/openclash/core/clash_meta"
chmod 0755 "$builder/files/etc/openclash/core/clash_meta"

# Index the modules shipped by the selected BSP, before remake installs that same archive.
mkdir -p "$scratch/modules/lib/modules"
modules_archive=("$packager/make-openwrt/kernel/rk35xx/$OEC_KERNEL"/modules-*.tar.gz)
[[ ${#modules_archive[@]} == 1 && -s "${modules_archive[0]}" ]]
tar -xzf "${modules_archive[0]}" -C "$scratch/modules/lib/modules"
module_dir=("$scratch/modules/lib/modules/$OEC_KERNEL"*)
[[ ${#module_dir[@]} == 1 && -d "${module_dir[0]}" ]]
depmod -b "$scratch/modules" "${module_dir[0]##*/}"
python3 "$profile/usb-net-drivers.py" "${module_dir[0]}" "$builder/files"

# The vendor AIC USB driver constructs its firmware paths at runtime.
git clone --quiet --filter=blob:none --no-checkout https://github.com/radxa-pkg/aic8800.git "$scratch/aic"
git -C "$scratch/aic" sparse-checkout set src/USB/driver_fw/fw
git -C "$scratch/aic" checkout --quiet --detach 5562c254b0231be34588dc608ec28c4f1d613285
mkdir -p "$builder/files/lib/firmware/aic8800_usb"
cp -a "$scratch/aic/src/USB/driver_fw/fw/." "$builder/files/lib/firmware/aic8800_usb/"
cp "$scratch/aic/LICENSE" "$builder/files/usr/share/oec/AIC8800-LICENSE"

cd "$builder"
sed -i -E '/^CONFIG_TARGET_ROOTFS_(CPIOGZ|EXT4FS|SQUASHFS)=y$/s/^([^=]+)=y$/# \1 is not set/' .config
sed -i '/CONFIG_TARGET_ROOTFS_TARGZ/d' .config
printf '%s\n' CONFIG_TARGET_ROOTFS_TARGZ=y >> .config
package_list=$(awk 'NF && $1 !~ /^#/ { print $1 }' "$profile/packages.txt" | paste -sd ' ' -)
make image PROFILE=generic PACKAGES="$package_list" FILES="$builder/files"

target_dir=bin/targets/armsr/armv8
rootfs="$target_dir/immortalwrt-$version-armsr-armv8-generic-targz-rootfs.tar.gz"
if [[ ! -s "$rootfs" ]]; then
    printf 'Missing generic profile archive: %s\n' "$rootfs" >&2
    ls -lh "$target_dir" >&2
    exit 1
fi
cp -v "$rootfs" "$packager/openwrt-armsr/"
