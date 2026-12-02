#!/usr/bin/env bash
# Check the actual boot DTB, kernel modules and OpenWrt's LED service with a disposable sysfs.
set -euo pipefail
trap 'printf "Front LED check failed at line %s: %s\n" "$LINENO" "$BASH_COMMAND" >&2' ERR
dtb=$1
root=$2
kernel=$3
work=$4
rgb=/front-led-controller/multi-led
dt() { fdtget "$dtb" "$@"; }

[[ $(dt /gpio-leds status) == disabled ]]
[[ $(fdtget -l "$dtb" /gpio-leds | sort | xargs) == 'blue-led green-led red-led' ]]
[[ $(dt /front-led-controller compatible) == pwm-leds-multicolor ]]
[[ $(dt "$rgb" label) == oec:rgb:status && $(dt "$rgb" max-brightness) == 255 ]]
[[ $(dt "$rgb" color) == 9 ]]
id=0
for color in red green blue; do
    id=$((id + 1))
    pwm=/pwm-front-$color
    [[ $(dt "$pwm" compatible) == pwm-gpio && $(dt "$pwm" '#pwm-cells') == 3 ]]
    [[ $(dt "$pwm" gpios) == "$(dt "/gpio-leds/$color-led" gpios)" ]]
    [[ $(dt "$rgb/led-$color" color) == "$id" ]]
    [[ $(dt "$rgb/led-$color" pwms) == "$(dt "$pwm" phandle) 0 4000000 0" ]]
done
for driver in pwm-gpio leds-pwm-multicolor; do
    modinfo -b "$root" -k "$kernel" "$driver" > /dev/null
    grep -Fxq "$driver" "$root/etc/modules.d/75-oec-front-led"
done
cmp config/oec/files/www/luci-static/resources/view/system/led-trigger/default-on.js \
    "$root/www/luci-static/resources/view/system/led-trigger/default-on.js"
[[ -L "$root/etc/rc.d/S96led" ]]

config_dir="$work/led-config"
delta_dir="$work/led-delta"
lamp="$work/led-class/oec:rgb:status"
mkdir -p "$config_dir" "$delta_dir" "$lamp"
touch "$config_dir/system" "$lamp/brightness" "$lamp/multi_intensity"
printf '255\n' > "$lamp/max_brightness"
printf '[none] default-on\n' > "$lamp/trigger"
# Drivers may enumerate the channels in a different order from the source DTS.
printf 'blue red green\n' > "$lamp/multi_index"
uci() { qemu-aarch64-static -L "$root" "$root/sbin/uci" -c "$config_dir" -P "$delta_dir" "$@"; }
( . "$root/etc/uci-defaults/98-oec-front-led" )
[[ $(uci get system.oec_front.sysfs) == oec:rgb:status ]]
[[ $(uci get system.oec_front.trigger) == default-on ]]
[[ $(uci get system.oec_front.default) == 1 ]]
sed -e "s|/sys/class/leds|$work/led-class|g" -e "s|/var/run/led.state|$work/led.state|g" \
    "$root/etc/init.d/led" > "$work/led-service"

exercise_led() (
    set +eu
    extra_command() { :; }
    config_get() {
        local saved
        if [[ $# == 2 ]]; then uci -q get "system.$1.$2"; return; fi
        saved=$(uci -q get "system.$2.$3") || saved=${4:-}
        printf -v "$1" '%s' "$saved"
    }
    config_get_bool() { config_get "$@"; }
    . "$work/led-service"
    load_led oec_front
)
exercise_led
[[ $(cat "$lamp/trigger") == default-on && $(cat "$lamp/brightness") == 255 ]]
[[ $(cat "$lamp/multi_intensity") == '143 255 137' ]]
uci set system.oec_front.brightness=128
exercise_led
[[ $(cat "$lamp/trigger") == default-on && $(cat "$lamp/brightness") == 128 ]]
uci set system.oec_front.brightness=0
exercise_led
[[ $(cat "$lamp/trigger") == none && $(cat "$lamp/brightness") == 0 ]]
[[ $(cat "$lamp/multi_intensity") == '143 255 137' ]]
# A saved adjustment, including black, survives the next defaults pass.
for color in red green blue; do uci set "system.oec_front.color_$color=0"; done
uci commit system
( . "$root/etc/uci-defaults/98-oec-front-led" )
exercise_led
[[ $(cat "$lamp/multi_intensity") == '0 0 0' ]]
printf 'Verified OEC front RGB: 250 Hz GPIO PWM, static R/G/B 255/137/143, saved color override.\n'
