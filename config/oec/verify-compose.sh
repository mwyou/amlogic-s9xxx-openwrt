#!/usr/bin/env bash
# Run on a native ARM64 runner in private mount, PID, network and UTS namespaces.
# The test writes only to a decompressed copy of the release image.
set -Eeuo pipefail
trap 'printf "Runtime check failed at %s:%s: %s\n" "${BASH_SOURCE[0]}" "$LINENO" "$BASH_COMMAND" >&2' ERR
[[ $(uname -m) == aarch64 ]]
mount --make-rprivate /
mount -t proc proc /proc
ip link set lo up
work=$(mktemp -d)
root="$work/root"
loop=
sata_loop=
cleanup() {
    if [[ $? != 0 && -d "$root/tmp" ]]; then
        ps -eo pid,ppid,stat,comm,wchan:32 >&2 || true
        timeout -k 1s 5s chroot "$root" logread | tail -100 || true
        tail -60 "$root/tmp/procd.log" 2>/dev/null || true
        tail -50 "$root/tmp/oec-mode-apply.log" 2>/dev/null || true
        tail -30 "$root/tmp/phone-dhcp.log" 2>/dev/null || true
        ip -n client -6 addr 2>/dev/null || true
        ip -n phone -6 route 2>/dev/null || true
        ip -brief addr
        ip route
        chroot "$root" ubus -t 3 call network.interface dump || true
        chroot "$root" nft list ruleset > "$work/ruleset" 2>/dev/null || true
        grep -E 'hook forward|iifgroup|oifgroup|oec|br-lan|docker0|br-[[:xdigit:]]{12}' "$work/ruleset" | tail -70 || true
    fi
    if mountpoint -q "$root"; then umount -R "$root" || umount -l "$root"; fi
    if [[ -n "$sata_loop" ]]; then losetup -d "$sata_loop"; fi
    if [[ -n "$loop" ]]; then losetup -d "$loop"; fi
    rm -rf "$work"
}
trap cleanup EXIT
mkdir "$root"
gzip -dc "$1" > "$work/firmware.img"
loop=$(losetup -fP --show "$work/firmware.img")
udevadm settle
mount -t btrfs "${loop}p2" "$root"
# logd creates /dev/log. Give the guest its own socket and device directory.
mount -t tmpfs -o mode=0755,nosuid tmpfs "$root/dev"
for node in null zero full random urandom tty console; do
    if [[ -c /dev/$node ]]; then cp -a "/dev/$node" "$root/dev/"; fi
done
cp -a "$loop" "${loop}p2" "$root/dev/"
mkdir -p "$root/dev/pts" "$root/dev/shm"
mount -t devpts -o newinstance,ptmxmode=0666,mode=0620,gid=5 devpts "$root/dev/pts"
ln -s pts/ptmx "$root/dev/ptmx"
ln -s /proc/self/fd "$root/dev/fd"
for stream in 0:stdin 1:stdout 2:stderr; do ln -s "/proc/self/fd/${stream%:*}" "$root/dev/${stream#*:}"; done
mount -t tmpfs -o mode=1777,nosuid,nodev tmpfs "$root/dev/shm"
mount --bind /proc "$root/proc"
# /proc/kmsg has a shared read cursor even in a private PID namespace.
# The runner collects its own kernel log. The guest still runs its real logd.
mount --bind /dev/null "$root/proc/kmsg"
mount -t sysfs sysfs "$root/sys"
mount --bind /sys/fs/cgroup "$root/sys/fs/cgroup"
mount -t tmpfs tmpfs "$root/tmp"

source config/oec/verify-network.sh
echo 'Starting isolated network and LuCI'
start_network_lab
check_legacy 'initial fw4'
docker_ready() { guest docker info >/dev/null 2>&1; }
no_docker() {
    guest /etc/init.d/dockerd start || :
    if docker_ready; then echo 'Docker started without writable native SATA' >&2; return 1; fi
    guest /usr/libexec/rpcd/oecwrt.compose call projects <<<'{}' | jq -e '.storage_ready == false and (.projects|length)==0'
}
no_docker
echo 'Confirmed no service on the internal disk; preparing the virtual SATA filesystem'
# Only the controller identity is simulated. The mount, filesystem, dockerd
# and container writes use a separate, real loop-backed ext4 volume.
truncate -s 850M "$work/sata.img"
sata_loop=$(losetup -f --show "$work/sata.img")
cp -a "$sata_loop" "$root/dev/"
mkfs.ext4 -q "$sata_loop"
mkdir -p "$root/mnt/ci-disk" "$work/class-block"
cp -a /sys/class/block/. "$work/class-block/"
mount "$sata_loop" "$root/mnt/ci-disk"
no_docker
disk=${sata_loop##*/}
fixture="$work/class-block/fc800000.sata/ata1/host0/block/$disk"
mkdir -p "$fixture"
ln -sfn "fc800000.sata/ata1/host0/block/$disk" "$work/class-block/$disk"
mount --bind "$work/class-block" "$root/sys/class/block"
mount -o remount,ro "$root/mnt/ci-disk"
no_docker
mount -o remount,rw "$root/mnt/ci-disk"
guest /usr/libexec/oec-docker-storage attach
echo 'Verified the storage guard; exercising routing and LuCI'
exercise_wired_roles
guest /etc/init.d/dockerd boot
await_check 'firmware Docker engine' docker_ready
check_legacy 'Docker startup'

chroot "$root" /usr/bin/env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin HOME=/root /bin/sh -e <<'GUEST'
mkdir -p /var/run/ubus /var/lock /tmp/probe/bin /tmp/probe/lib /tmp/probe/tmp
diagnostics() {
	status=$?
	set +e
	if [ "$status" != 0 ]; then
		for log in /tmp/dockerd.log /tmp/rpcd.log /tmp/uhttpd.log /tmp/oecwrt-compose/ci-probe/log; do
			[ ! -f "$log" ] || tail -30 "$log"
		done
	fi
	exit "$status"
}
trap diagnostics EXIT
# Use the same one-use login as the routing profile test.
password=$(cat /tmp/ci-password)
for i in $(seq 1 25); do
	ubus list oecwrt.compose 2>/dev/null | grep -Fxq oecwrt.compose && break
	sleep 1
done
ubus -v list oecwrt.compose | grep -F '"deploy"'
base=http://127.0.0.1:8081
page="$base/cgi-bin/luci/admin/services/dockerman/compose"
curl -sS --retry 5 --retry-connrefused "$page" -o /tmp/unauth.html
grep -q 'name="luci_password"' /tmp/unauth.html
curl -sS -c /tmp/cookies --data-urlencode luci_username=root --data-urlencode "luci_password=$password" "$page" >/dev/null
session=$(awk '$6 == "sysauth_http" { print $7 }' /tmp/cookies)
[ -n "$session" ]
curl -fsS -b /tmp/cookies "$page" > /tmp/compose.html
grep -Fq "instantiateView('dockerman/compose')" /tmp/compose.html
curl -fsS "$base/luci-static/resources/view/dockerman/compose.js" | cmp - /www/luci-static/resources/view/dockerman/compose.js
echo 'Authenticated LuCI route loaded the embedded DockerMan Compose view'
[ -L /etc/rc.d/S99dockerd ]
[ "$(uci -q get dockerd.globals.data_root)" = /mnt/oec-sata/docker ]
docker version --format 'ARM64 Docker server {{.Server.Version}}, client {{.Client.Version}}'
docker compose version
events_page="$base/cgi-bin/luci/admin/services/dockerman/events"
curl -fsS -b /tmp/cookies "$events_page" | grep -Fq "instantiateView('dockerman/events')"
curl -fsS "$base/luci-static/resources/view/dockerman/events.js" | cmp - /www/luci-static/resources/view/dockerman/events.js
event_history() {
	local payload
	payload=$(jq -nc --arg sid "$session" \
		'{jsonrpc:"2.0",id:1,method:"call",params:[$sid,"file","exec",{command:"/usr/libexec/oec-docker-events"}]}')
	curl -fsS --max-time 12 -H 'Content-Type: application/json' --data-binary "$payload" "$base/ubus/" |
		jq -r 'if .result[0] == 0 and .result[1].code == 0 then .result[1].stdout // "" else error(tostring) end'
}
event_history > /tmp/initial-events.ndjson
data_root=$(docker info --format '{{.DockerRootDir}}')
[ "${data_root%/}" = /mnt/oec-sata/docker ]
jq -e '.iptables and .["ip-forward-no-drop"]' /tmp/oec-dockerd.json
iptables --version | grep -F nf_tables
iptables-save --version | grep -F nf_tables
ip6tables-save --version | grep -F nf_tables

# Import a local ARM64 image so registry availability cannot affect this deployment.
mkdir -p /tmp/probe/www
echo oec-compose > /tmp/probe/www/index.html
ln -s busybox /tmp/probe/bin/sh
cp -L /lib/ld-musl-aarch64.so.1 /tmp/probe/lib/
for binary in /bin/busybox /usr/bin/curl /usr/sbin/uhttpd; do
	mkdir -p "/tmp/probe${binary%/*}"
	cp -L "$binary" "/tmp/probe$binary"
	for lib in $(/lib/ld-musl-aarch64.so.1 --list "$binary" | awk '$2 == "=>" && $3 ~ /^\// { print $3 }'); do
		mkdir -p "/tmp/probe${lib%/*}"
		cp -L "$lib" "/tmp/probe$lib"
	done
done
tar -C /tmp/probe -cf /tmp/probe.tar .
docker import /tmp/probe.tar oecwrt-smoke:local
cat >/tmp/project.yaml <<'YAML'
services:
  probe:
    image: oecwrt-smoke:local
    pull_policy: never
    command: ["/usr/sbin/uhttpd", "-f", "-p", "0.0.0.0:8080", "-h", "/www"]
    ports:
      - "18080:8080"
YAML

panel() {
	local body
	body=$(jq -nc --arg sid "$session" --arg method "$1" --argjson args "$2" \
		'{jsonrpc:"2.0",id:1,method:"call",params:[$sid,"oecwrt.compose",$method,$args]}')
	curl -fsS -H 'Content-Type: application/json' --data-binary "$body" "$base/ubus/" |
		jq -ce 'if .result[0] == 0 then .result[1] else error((.error // .result) | tostring) end'
}
project='{"project":"ci-probe"}'
invalid=$(panel validate '{"project":"ci-probe","yaml":"services: ["}')
printf '%s\n' "$invalid" | jq -e '.error | length > 0' >/dev/null
payload=$(jq -nc --rawfile yaml /tmp/project.yaml '{project:"ci-probe",yaml:$yaml,revision:""}')
saved=$(panel save "$payload")
revision=$(printf '%s\n' "$saved" | jq -er '.revision')
request=$(jq -nc --arg revision "$revision" '{project:"ci-probe",revision:$revision}')
panel projects '{}' | jq -e '.projects | index("ci-probe") != null' >/dev/null
panel read "$project" | jq -j '.yaml' >/tmp/loaded.yaml
cmp /tmp/project.yaml /tmp/loaded.yaml
panel save "$payload" | jq -e 'has("error")' >/dev/null

run_job() {
	panel "$1" "$request" | jq -e '.state == "running"' >/dev/null
	for i in $(seq 1 60); do
		reply=$(panel status "$project")
		case "$(printf '%s' "$reply" | jq -r '.state')" in
			done) return 0 ;;
			running) sleep 1 ;;
			*) printf '%s\n' "$reply"; return 1 ;;
		esac
	done
	return 1
}
run_job deploy
container=$(docker ps -q --filter label=com.docker.compose.project=ci-probe)
docker exec "$container" /bin/busybox echo 'Container started via the LuCI Compose backend'
panel ps "$project" | jq -e '.output | contains("running")' >/dev/null
run_job stop
[ "$(docker inspect --format '{{.State.Status}}' "$container")" = exited ]
event_history > /tmp/stopped-events.ndjson
jq -es --arg id "$container" 'any(.[]; .Type == "container" and .Action == "die" and (.Actor.ID | startswith($id)))' /tmp/stopped-events.ndjson >/dev/null
echo 'Authenticated Docker Events history returned within deadline and contains the container exit'
run_job deploy
[ "$(docker inspect --format '{{.State.Running}}' "$container")" = true ]
printf 'Verified ARM64 Docker, data root %s, Compose YAML save/read, validation, deploy, status, stop and restart.\n' "$data_root"
GUEST

verify_container_paths
guest env ACTION=remove DEVPATH="/devices/platform/fc800000.sata/ata1/host0/block/$disk" sh /etc/hotplug.d/block/95-oec-docker-sata
if docker_ready; then echo 'Docker still running after SATA removal' >&2; exit 1; fi
test -s "$root/mnt/ci-disk/compose/ci-probe/compose.yaml"
test -d "$root/mnt/ci-disk/docker/containers"
test ! -e "$root/mnt/oec-sata/docker"
