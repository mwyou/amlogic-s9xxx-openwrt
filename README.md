# 网心云 OEC · ImmortalWrt

适用于 RK3566、原装 eMMC 的网心云 OEC。本项目使用 ophub 的 `wxy-oect` 板型和 RK35xx 6.1 系列内核，配合 ImmortalWrt 25.12.2。ophub 已在 2 GB OEC 的讨论中确认板型通用。[上游答复](https://github.com/ophub/amlogic-s9xxx-armbian/issues/3662#issuecomment-5594070116)

## 连接与管理

- 在安卓手机上开启 USB 网络共享，OEC 的 USB WAN 会通过 DHCP 获取地址。
- 将电脑或交换机接到 OEC 的实体网口。这个网口是 LAN，网关和 DNS 均为 `192.168.1.1`。默认 IPv4 地址池为 `192.168.1.100` 至 `192.168.1.249`，租期 12 小时。
- 用浏览器打开 `192.168.1.1`。全新安装的主机名和 LuCI 型号均为 `OEC`。Argon 默认随系统切换深浅模式，浅色用 `#F4B9BD`，深色用 `#F8CECF`。登录背景使用固件内置的 `wallhaven-e8r75w.png`，断网时也能显示。配色可在 Argon 设置中调整。
- 系统启动后，前面板 RGB 灯以浅色主题的淡粉色为目标常亮。打开 **系统 → LED 配置 → OEC front RGB → 编辑**，可调整红、绿、蓝三路强度（0–255）。默认值为 255、137、143。灯珠和面罩会影响实际色调。

固件预装 Samba、DiskMan、OpenClash（含 Mihomo）、EasyTier、UPnP、WOL Ultra、Cloudflared、ttyd、FileBrowser Go、Docker、Compose、DockerMan 和晶晨宝盒。[预装软件配置](config/oec/packages.txt)

## 下载与构建

从 [Releases](https://github.com/mwyou/amlogic-s9xxx-openwrt/releases) 下载 OEC 的 `.img.gz`。使用同一版本的 `SHA256SUMS` 校验镜像，`packages.json` 和 `usb-net-drivers.txt` 分别列出成品的软件包和可按 USB 设备 ID 匹配的网络模块。

要重新构建，打开 [OEC 构建工作流](https://github.com/mwyou/amlogic-s9xxx-openwrt/actions/workflows/build-oec.yml)，选择 **Run workflow**。每次构建会选择 ophub 发布的最新 RK35xx 6.1.x，按原装 eMMC 的布局打包，并在发布前验证设备树、主题、驱动和虚拟 LAN 上的 DHCP 租约。首次启动的默认配置位于 [OEC 配置目录](config/oec/files)。

打包脚本来自 [ophub/amlogic-s9xxx-openwrt](https://github.com/ophub/amlogic-s9xxx-openwrt/tree/64d2b8cd56caeb8575be9e30b6edeb300970d663)。工作流固定打包器版本，构建时取用 OEC 所需的文件。
