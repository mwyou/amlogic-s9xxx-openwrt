#!/usr/bin/env python3
"""Adapt the native LuCI views and ttyd service shipped by the pinned image builder."""
import argparse
import re
from pathlib import Path


def replace(text, old, new, count=1):
    if text.count(old) != count:
        raise ValueError(f"Unsupported upstream layout at {old[:75]!r}")
    return text.replace(old, new)


def configure_terminal(root, factory):
    service = root / "etc/init.d/ttyd"
    anchor = '\t[ -z "$command" ] && return 1'
    guarded = anchor + """

	# Match the argument words procd receives, including pasted whitespace.
	if (set -f; set -- $command; [ "$*" = '/bin/login -f root' ]); then
		command=/usr/libexec/oec-ttyd-login
		url_arg=1
		check_origin=1
	fi"""
    service.write_bytes(replace(service.read_text(encoding="utf-8"), anchor, guarded).encode())
    view = root / "www/luci-static/resources/view/ttyd/config.js"
    field = "s.option(form.Value,'command',_('Command'))"
    view.write_bytes(replace(view.read_text(encoding="utf-8"), field, field + ".default='/bin/login -f root'").encode())
    if factory:
        config = root / "etc/config/ttyd"
        text, count = re.subn(r"""(?m)^(\s*option\s+command\s+)['"]?/bin/login(?: -f root)?['"]?[ \t]*$""",
                              r"\1'/bin/login -f root'", config.read_text(encoding="utf-8"))
        if count != 1:
            raise ValueError("Unexpected factory ttyd command")
        config.write_bytes(text.encode())


def configure_leases(root):
    views = root / "www/luci-static/resources/view"
    dhcp = views / "network/dhcp.js"
    data = dhcp.read_text(encoding="utf-8")
    include = "'require oec.leases as leaseActions';"
    data = replace(data, "'require ui';", "'require ui';" + include)
    data = replace(data, "callNetworkDevices(),listServices(),", "callNetworkDevices(),listServices(),leaseActions.load(),")
    header = "E('th',{'class':'th'},_('Remaining time'))"
    actions = "E('th',{'class':'th cbi-section-actions'},'操作')"
    data = replace(data, header + "])", header + ",leaseActions.available()?" + actions + ":E([])])", 2)
    for family in ("dhcpv4", "dhcpv6"):
        end = "if(L.hasSystemFeature('odhcpd','" + family + "'))\ncolumns.unshift(lease.interface||'-');return columns;"
        data = replace(data, end, end.replace("return columns;", "if(leaseActions.available())columns.push(leaseActions.actions(lease," +
            ("true" if family == "dhcpv6" else "false") + "));return columns;"))
    dhcp.write_bytes(data.encode())

    status = views / "status/include/40_dhcp.js"
    data = replace(status.read_text(encoding="utf-8"), "'require rpc';", "'require rpc';" + include)
    data = replace(data, "L.resolveDefault(uci.load('dhcp'))]", "L.resolveDefault(uci.load('dhcp')),leaseActions.load()]")
    # Both pages share the same reserve/expire controls, including when a lease is already static.
    start = data.index("handleCreateStaticLease(lease,ev)")
    data = data[:start] + data[data.index("renderLeases(dhcp_leases,host_hints,macaddr){", start):]
    start = data.index("const isReadonlyView=")
    data = data[:start] + "const isReadonlyView=!leaseActions.available();" + data[data.index("const table=E(", start):]
    data = replace(data, "_('Static Lease')", "'操作'", 2)
    start = data.index("let disabled=null;")
    data = data[:start] + data[data.index("const columns=", start):]
    for identity in ("macaddr", "duid"):
        start = data.index("if(!isReadonlyView&&lease." + identity)
        end = data.index("return columns;", start)
        if "this.handleCreateStaticLease" not in data[start:end]:
            raise ValueError("Unexpected static lease action")
        data = data[:start] + "if(!isReadonlyView)columns.push(leaseActions.actions(lease," + ("true" if identity == "duid" else "false") + "));" + data[end:]
    data = re.sub(r"isMACStatic:\{\},isDUIDStatic:\{\},isDUIDIAIDStatic:\{\},", "", data, count=1)
    status.write_bytes(data.encode())


if __name__ == "__main__":
    cli = argparse.ArgumentParser()
    cli.add_argument("root", type=Path)
    cli.add_argument("--factory", action="store_true")
    args = cli.parse_args()
    configure_terminal(args.root, args.factory)
    configure_leases(args.root)
