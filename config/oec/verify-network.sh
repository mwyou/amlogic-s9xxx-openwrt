#!/usr/bin/env bash
# Sourced inside verify-compose.sh's private mount, PID and network namespaces.
guest() { chroot "$root" /usr/bin/env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin HOME=/root "$@"; }
peer() { ip netns exec "$@"; }
await_check() {
    local description=$1
    shift
    for ((second=0; second<75; second++)); do
        if "$@"; then return 0; fi
        sleep 1
    done
    echo "Timed out waiting for $description" >&2
    return 1
}

link_peer() {
    local local_ns=$1 local_if=$2 remote_ns=$3 remote_if=$4
    ip link add "$local_if" type veth peer name "$remote_if"
    ip link set "$remote_if" netns "$remote_ns"
    if [[ $local_ns != router ]]; then ip link set "$local_if" netns "$local_ns"; fi
    ip -n "$remote_ns" link set "$remote_if" up
}

peer_dhcp_server() {
    local ns=$1 dev=$2 start=$3 end=$4
    local -a v6=()
    if [[ $ns == phone ]]; then
        v6=(--enable-ra "--ra-param=$dev,10,90" "--dhcp-range=::,constructor:$dev,ra-only,64,10m")
    fi
    peer "$ns" chroot "$root" /usr/sbin/dnsmasq --keep-in-foreground --conf-file=/dev/null \
        --no-hosts --no-resolv --port=0 --user=root --group=root --bind-interfaces \
        --interface="$dev" --dhcp-range="$start,$end,255.255.255.0,10m" "${v6[@]}" \
        --dhcp-leasefile="/tmp/$ns.leases" --pid-file="/tmp/$ns.pid" --log-facility=- \
        >"$root/tmp/$ns-dhcp.log" 2>&1 &
}

start_network_lab() {
    mkdir -p /run/netns
    mount -t tmpfs tmpfs /run/netns
    local ns
    for ns in phone home client switch; do
        ip netns add "$ns"
        ip -n "$ns" link set lo up
    done
    link_peer router usb0 phone tether
    link_peer router eth0 switch wired
    link_peer switch downstream client client0
    link_peer switch upstream home home0
    ip -n switch link add sw type bridge
    ip -n switch link set sw up
    for port in wired downstream upstream; do ip -n switch link set "$port" master sw; done
    ip -n switch link set downstream up
    # The phone and the house can independently reach the same test address.
    # Their HTTP responses identify which gateway actually carried a request.
    probe_ip=198.51.100.23
    for ns in phone home; do
        ip -n "$ns" addr add "$probe_ip/32" dev lo
        mkdir -p "$work/$ns"
        echo "$ns" > "$work/$ns/index.html"
        peer "$ns" python3 -m http.server 8000 --bind "$probe_ip" --directory "$work/$ns" >"$work/$ns-http.log" 2>&1 &
    done
    ip -n phone addr add 172.26.0.1/24 dev tether
    ip -n phone -6 addr add 2001:db8:ffff::23/128 dev lo nodad
    peer phone sysctl -qw net.ipv6.conf.all.forwarding=1
    peer client sysctl -qw net.ipv6.conf.client0.accept_ra=2 net.ipv6.conf.client0.autoconf=1
    ip -n home addr add 10.46.0.1/24 dev home0
    ip -n phone link set tether down
    peer_dhcp_server phone tether 172.26.0.20 172.26.0.29
    peer_dhcp_server home home0 10.46.0.60 10.46.0.79

    guest sh -ec '
        mkdir -p /tmp/.uci /tmp/sysinfo /tmp/resolv.conf.d /var/run/ubus /var/lock /var/log /var/state /var/etc
        templates=/usr/share/ucode/luci/template
        for template in "$templates"/themes/apioai-wrt-ui/*.ut "$templates"/apioai/*.ut; do
            ucode -T -c -o /tmp/oec-theme.ucb "$template"
        done
        touch /tmp/resolv.conf.d/resolv.conf.auto
        echo wxy-oect > /tmp/sysinfo/board_name
        /bin/config_generate
        sh /etc/uci-defaults/12_network-generate-ula
        sh /etc/uci-defaults/15_odhcpd
        sh /etc/uci-defaults/90-apioai-wrt-ui
        sh /etc/uci-defaults/99-oec
        test "$(uci get luci.main.mediaurlbase)" = /luci-static/apioai-wrt-ui
        test "$(uci show luci.themes | grep -c "^luci\.themes\.")" = 1
        test "$(uci get luci.themes.Apioai_Wrt_UI)" = /luci-static/apioai-wrt-ui
        echo OECWRT > /proc/sys/kernel/hostname
        password=$(cat /proc/sys/kernel/random/uuid)
        umask 077
        printf %s "$password" > /tmp/ci-password
        uci set "rpcd.@login[0].password=$(uhttpd -m "$password")"
        uci commit rpcd
    '
    guest ubusd >"$root/tmp/ubusd.log" 2>&1 &
    await_check ubus guest test -S /var/run/ubus/ubus.sock
    guest procd -S >"$root/tmp/procd.log" 2>&1 &
    guest ubus -t 15 wait_for service
    # Set only per-network-namespace sysctls from the firmware defaults.
    sysctl -qw net.ipv4.ip_forward=1 net.ipv6.conf.all.forwarding=1
    guest sysctl -p /etc/sysctl.d/20-oec-router.conf
    guest /etc/init.d/log start
    await_check 'guest syslog socket' guest test -S /dev/log
    guest logger -t oec-ci 'guest syslog ready'
    await_check 'guest log delivery' guest sh -c 'logread -e "guest syslog ready" | grep -Fq "guest syslog ready"'
    guest /etc/init.d/network start
    guest ubus -t 15 wait_for network.interface.lan
    guest /etc/init.d/firewall start
    guest /etc/init.d/dnsmasq start
    guest /etc/init.d/odhcpd start
    guest /etc/init.d/rpcd start
    guest ubus -t 25 wait_for oecwrt.mode
    guest ubus -t 15 wait_for apioai.accelerators
    guest ubus -t 3 call apioai.accelerators usage | jq -e '(.units | type) == "object" and .uptime > 0'
    guest /usr/libexec/rpcd/oecwrt.mode call read <<<'{}' | jq -e '.mode=="router"'
    guest uhttpd -f -h /www -x /cgi-bin -u /ubus -p 0.0.0.0:8081 >"$root/tmp/uhttpd.log" 2>&1 &
    local page=http://127.0.0.1:8081/cgi-bin/luci/admin/network/oecmode
    curl -sS --retry 5 --retry-connrefused "$page" -o "$work/unauth"
    grep -q 'name="luci_password"' "$work/unauth"
    curl -sS -c "$work/cookies" --data-urlencode luci_username=root --data-urlencode "luci_password@$root/tmp/ci-password" "$page" >/dev/null
    session=$(awk '$6 == "sysauth_http" {print $7}' "$work/cookies")
    [[ -n $session ]]
    curl -fsS -b "$work/cookies" "$page" -o "$work/mode-view"
    grep -Fq "instantiateView('network/oecmode')" "$work/mode-view"
    curl -fsS http://127.0.0.1:8081/luci-static/resources/view/network/oecmode.js | cmp - "$root/www/luci-static/resources/view/network/oecmode.js"
    curl -fsS -b "$work/cookies" http://127.0.0.1:8081/cgi-bin/luci/admin/status/overview -o "$work/overview"
    if ! grep -Fq "instantiateView('apioai/overview')" "$work/overview"; then
        echo 'LuCI did not select the native OEC dashboard for the active theme' >&2
        grep -oE "instantiateView\('[^']+'\)" "$work/overview" >&2 || true
        return 1
    fi
}

mode_call() {
    local body
    body=$(jq -nc --arg sid "$session" --arg method "$1" --argjson args "$2" \
        '{jsonrpc:"2.0",id:1,method:"call",params:[$sid,"oecwrt.mode",$method,$args]}')
    curl -fsS -H 'Content-Type: application/json' --data-binary "$body" http://127.0.0.1:8081/ubus/ |
        jq -ce 'if .result[0] == 0 then .result[1] else error((.error // .result)|tostring) end'
}

submit_mode() {
    local revision
    revision=$(mode_call read '{}' | jq -er '.revision')
    mode_call apply "$(jq -c --arg revision "$revision" '. + {$revision}' <<< "$1")"
}

apply_mode() {
    submit_mode "$1" | jq -e '.accepted == true'
    await_check 'network activation worker' guest flock -n /var/lock/oec-mode.lock true
}

has_address() { ip -o -4 addr | awk '{print $4}' | grep -Fxq "$1"; }
home_address() { guest ubus call network.interface.oec_home status | jq -er '.["ipv4-address"][0].address // empty'; }
leased_from_home() { [[ $(home_address) == 10.46.0.* ]]; }
peer_fetch() { peer "$1" curl -4fsS --noproxy '*' --connect-timeout 2 --max-time 4 "$2"; }

client_lease() {
    cat >"$root/tmp/test-lease" <<'LEASE'
#!/bin/sh
[ "$1" = bound ] || exit 0
ip -4 addr flush dev "$interface"
ip addr add "$ip/$mask" dev "$interface"
ip route replace default via "${router%% *}" dev "$interface"
printf '%s %s %s\n' "$ip" "$router" "$dns" > /tmp/client-lease
LEASE
    chmod +x "$root/tmp/test-lease"
    peer client chroot "$root" /sbin/udhcpc -f -n -q -t 8 -T 2 -i client0 -s /tmp/test-lease
    cat "$root/tmp/client-lease"
}

exercise_wired_roles() {
    local original='{"mode":"router","ip":"192.168.1.1","mask":"255.255.255.0","start":"192.168.1.100","end":"192.168.1.249"}'
    await_check 'first boot router without USB' has_address 192.168.1.1/24
    mode_call read '{}' | jq -e '.mode=="router" and .router.ip=="192.168.1.1" and .router.end=="192.168.1.249"'
    client_lease
    read -r addr gateway dns < "$root/tmp/client-lease"
    [[ $addr == 192.168.1.* && $gateway == 192.168.1.1 && $dns == 192.168.1.1 ]]
    (( ${addr##*.} >= 100 && ${addr##*.} <= 249 ))
    ip -n phone link set tether up
    ip -n phone -6 addr add 2001:db8:46:1::1/64 dev tether nodad
    await_check 'IPv6 on the USB WAN' guest sh -c 'ubus call network.interface.wan6 status | jsonfilter -e "@[\"ipv6-address\"][0].address" | grep -q "^2001:db8:46:1:"'
    await_check 'LAN relay advertisement' peer client rdisc6 -1 -r 1 -w 1000 client0
    await_check 'downstream IPv6 through the USB uplink' peer client ping -6 -c 1 -W 1 2001:db8:ffff::23
    await_check 'USB forwarding' peer_fetch client "http://$probe_ip:8000/"
    [[ $(peer_fetch client "http://$probe_ip:8000/") == phone ]]
    echo 'First boot is a DHCP-serving router with or without a phone'

    submit_mode '{"mode":"static","ip":"10.46.0.7","mask":"255.255.255.0","gateway":"10.99.0.1"}' | jq -e 'has("error")'
    submit_mode '{"mode":"router","ip":"192.168.1.1","mask":"255.255.255.0","start":"192.168.1.1","end":"192.168.1.30"}' | jq -e 'has("error")'
    guest /etc/init.d/apioai-traffic start
    await_check 'first real USB traffic sample' guest test -s /tmp/apioai-traffic/history
    OEC_TEST_LEASE=$(cut -d' ' -f1 "$root/tmp/client-lease") node config/oec/verify-theme.cjs < "$root/tmp/ci-password"
    await_check 'browser-applied routing profile' guest flock -n /var/lock/oec-mode.lock true
    await_check 'custom router address' has_address 192.168.22.1/25
    client_lease
    read -r addr gateway dns < "$root/tmp/client-lease"
    [[ $gateway == 192.168.22.1 && $dns == "$gateway" && $addr == 192.168.22.* ]]
    (( ${addr##*.} >= 11 && ${addr##*.} <= 29 ))
    echo 'Authenticated RPC rejects invalid fields and applies a custom subnet and DHCP range'

    apply_mode '{"mode":"dhcp"}'
    if has_address 192.168.22.1/25 || peer client chroot "$root" /sbin/udhcpc -f -n -q -t 2 -T 2 -i client0 -s /bin/true; then
        echo 'Static address or OEC DHCP server still present in bypass mode' >&2
        return 1
    fi
    local rs_status=0
    peer client rdisc6 -1 -r 2 -w 1000 client0 || rs_status=$?
    [[ $rs_status == 2 ]]
    ip -n switch link set upstream up
    await_check 'home DHCP management address' leased_from_home
    await_check 'single-arm redirect policy' redirect_disabled
    client_lease
    [[ $(cut -d' ' -f2 "$root/tmp/client-lease") == 10.46.0.1 ]]
    ip -n client route replace default via "$(home_address)" dev client0
    [[ $(peer_fetch client "http://$probe_ip:8000/") == home ]]
    ip -n phone link set tether down
    ip -n phone link set tether up
    guest /etc/init.d/network restart
    await_check 'saved DHCP profile after restarting netifd' leased_from_home
    [[ $(guest curl -fsS --max-time 3 "http://$probe_ip:8000/") == home ]]
    echo 'Bypass gets an upstream lease, stops DHCP/RA and routes selected clients through the home gateway'

    apply_mode '{"mode":"static","ip":"10.46.0.25","mask":"255.255.255.0","gateway":"10.46.0.1","dns":"10.46.0.1 10.46.0.53"}'
    await_check 'static bypass address' has_address 10.46.0.25/24
    [[ $(guest uci get network.oec_home.dns) == '10.46.0.1 10.46.0.53' ]]
    [[ $(guest curl -fsS --max-time 3 "http://$probe_ip:8000/") == home ]]
    guest sh /etc/uci-defaults/99-oec
    mode_call read '{}' | jq -e '.mode=="static" and .static.ip=="10.46.0.25" and .router.ip=="192.168.22.1"'
    ip -n switch link set upstream down
    apply_mode "$original"
    await_check 'manual return to router' has_address 192.168.1.1/24
    client_lease
    [[ $(peer_fetch client "http://$probe_ip:8000/") == phone ]]
    echo 'Static bypass, saved profiles and manual return to router verified'
}

redirect_disabled() { [[ $(guest cat /proc/sys/net/ipv4/conf/eth0/send_redirects) == 0 ]]; }

check_legacy() {
    # The runner's explicit legacy readers share the firmware's network
    # namespace. They inspect the actual kernel tables even when the firmware
    # installs only the nft frontends. A non-ACCEPT base policy also matters.
    local reader dump
    for reader in iptables-legacy-save ip6tables-legacy-save; do
        dump=$("$reader") || return 1
        if grep -Eq '^-A |^:[^ ]+ (DROP|REJECT) ' <<< "$dump"; then
            printf 'Unexpected %s state:\n%s\n' "$reader" "$dump" >&2
            return 1
        fi
    done
    echo "IPv4/IPv6 legacy tables verified clean ($1)"
}

verify_container_paths() {
    local container net bridge port wan_ip
    container=$(guest docker ps -q --filter label=com.docker.compose.project=ci-probe)
    net=$(guest docker network inspect ci-probe_default --format '{{.Id}}')
    bridge=br-${net:0:12}
    # This chroot has no kernel uevent listener. Deliver the two real bridge
    # add events to the same hotplug handler used by procd on the device.
    for port in docker0 "$bridge" br-lan; do
        guest env ACTION=add INTERFACE="$port" sh /etc/hotplug.d/net/96-oec-docker-bridge
    done
    [[ $(guest cat "/sys/class/net/$bridge/netdev_group") == 1667 ]]
    [[ $(guest cat /sys/class/net/br-lan/netdev_group) != 1667 ]]
    wan_ip=$(guest ubus call network.interface.wan status | jq -er '.["ipv4-address"][0].address')
    for phase in initial reloaded; do
        [[ $phase != reloaded ]] || guest fw4 reload
        check_legacy "$phase"
        [[ $(peer_fetch client "http://$probe_ip:8000/") == phone ]]
        [[ $(guest docker exec "$container" /usr/bin/curl -fsS --max-time 3 "http://$probe_ip:8000/") == phone ]]
        [[ $(guest docker run --rm --network bridge oecwrt-smoke:local /usr/bin/curl -fsS --max-time 3 "http://$probe_ip:8000/") == phone ]]
        [[ $(peer_fetch client http://192.168.1.1:18080/) == oec-compose ]]
        if peer_fetch phone "http://$wan_ip:18080/"; then
            echo 'WAN reached a Docker published port' >&2
            return 1
        fi
        echo "$phase: downstream and both container bridges reach WAN, LAN reaches the published port, WAN is filtered"
    done
    apply_mode '{"mode":"dhcp"}'
    ip -n switch link set upstream up
    await_check 'wired DHCP with Docker running' leased_from_home
    client_lease
    guest fw4 reload
    check_legacy 'bypass with running containers'
    [[ $(peer_fetch client "http://$(home_address):18080/") == oec-compose ]]
    [[ $(guest docker exec "$container" /usr/bin/curl -fsS --max-time 3 "http://$probe_ip:8000/") == home ]]
    echo 'Running Compose project remains reachable and uses the home uplink after a manual switch'
}
