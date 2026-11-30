"""Select USB network drivers from this BSP's depmod indexes and stage their firmware."""

import shutil
import subprocess
import sys
from pathlib import Path


def module_name(path):
    return Path(path).name.split(".ko", 1)[0].replace("-", "_")


def is_network_driver(path):
    # A few modems and older Wi-Fi drivers live outside drivers/net.
    return (
        "/drivers/net/" in path
        or "/drivers/usb/atm/" in path
        or module_name(path) in {"option", "sierra", "qcserial", "cdc_acm", "cdc_wdm"}
        or any(f"/staging/{name}/" in path for name in (
            "gdm724x", "ks7010", "r8188eu", "rtl8188eu", "rtl8192u", "rtl8712",
            "vt6656", "wlan-ng",
        ))
    )


def stage_firmware(module_dir, paths, overlay):
    source = Path("/lib/firmware")
    destination = overlay / "lib/firmware"
    requested = set()
    for path in sorted(paths):
        info = subprocess.check_output(["modinfo", "-F", "firmware", module_dir / path], text=True)
        requested.update(name for name in info.splitlines() if name)
    for pattern in sorted(requested):
        if Path(pattern).is_absolute() or ".." in Path(pattern).parts:
            continue
        for suffix in ("", ".zst", ".xz"):
            for asset in source.glob(pattern + suffix):
                if not asset.is_file():
                    continue
                name = str(asset.relative_to(source))
                target = destination / (name.removesuffix(suffix) if suffix else name)
                if target.exists():
                    continue
                target.parent.mkdir(parents=True, exist_ok=True)
                if suffix:
                    tool = "zstd" if suffix == ".zst" else "xz"
                    with asset.open("rb") as compressed, target.open("wb") as output:
                        subprocess.run([tool, "-dc"], stdin=compressed, stdout=output, check=True)
                else:
                    shutil.copyfile(asset, target)
    shutil.copyfile("/usr/share/doc/linux-firmware/copyright", overlay / "usr/share/oec/linux-firmware-copyright")


def main(module_dir, overlay):
    usb_aliases = set()
    for line in (module_dir / "modules.alias").read_text().splitlines():
        fields = line.split()
        if len(fields) == 3 and fields[0] == "alias" and fields[1].startswith("usb:"):
            usb_aliases.add(fields[2].replace("-", "_"))
    dependencies = {}
    for line in (module_dir / "modules.dep").read_text().splitlines():
        path, deps = line.split(":", 1)
        dependencies[path] = deps.split()
    drivers = {path for path in dependencies if is_network_driver(path) and module_name(path) in usb_aliases}
    if not drivers:
        raise ValueError("The BSP has no indexed USB network modules")
    catalog = overlay / "usr/share/oec/usb-net-drivers.txt"
    catalog.parent.mkdir(parents=True, exist_ok=True)
    catalog.write_text("".join(f"{name}\n" for name in sorted({module_name(path) for path in drivers})))
    # modules.dep lists the transitive dependencies in module load order.
    needed = drivers.union(dep for path in drivers for dep in dependencies[path])
    stage_firmware(module_dir, needed, overlay)
    print(f"Staged USB networking support for {len(drivers)} modules")


if __name__ == "__main__":
    main(Path(sys.argv[1]), Path(sys.argv[2]))
