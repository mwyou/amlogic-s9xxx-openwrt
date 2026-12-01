# OECWRT · 网心云 OEC

OECWRT 基于 ImmortalWrt 25.12.2，适用于 RK3566、原装 eMMC 的网心云 OEC。`immortalwrt` 是本仓库的默认分支和固件构建分支。固件使用 ophub 的 `wxy-oect` 板型及最新发布的 RK35xx 6.1.x 内核。ophub 已在 2 GB OEC 的讨论中确认板型通用。[上游答复](https://github.com/ophub/amlogic-s9xxx-armbian/issues/3662#issuecomment-5594070116)

## 连接与管理

- 在安卓手机上开启 USB 网络共享，OEC 的 USB WAN 会通过 DHCP 获取地址。
- 将电脑或交换机接到 OEC 的实体网口。这个网口是 LAN，网关和 DNS 均为 `192.168.1.1`。默认 IPv4 地址池为 `192.168.1.100` 至 `192.168.1.249`，租期 12 小时。
- 用浏览器打开 `192.168.1.1`。系统名称和默认主机名为 `OECWRT`，硬件型号为 `OEC`。Argon 默认随系统切换深浅模式，浅色用 `#F4B9BD`，深色用 `#F8CECF`。登录背景使用固件内置的 `wallhaven-e8r75w.png`，断网时也能显示。配色可在 Argon 设置中调整。
- 系统启动后，前面板 RGB 灯以浅色主题的淡粉色为目标常亮。打开 **系统 → LED 配置 → OEC front RGB → 编辑**，可调整红、绿、蓝三路强度（0–255）。默认值为 255、137、143。灯珠和面罩会影响实际色调。

固件预装 Samba、DiskMan、OpenClash（含 Mihomo）、EasyTier、UPnP、WOL Ultra、Cloudflared、ttyd、FileBrowser Go、Docker、Compose、DockerMan 和晶晨宝盒。[预装软件配置](config/oec/packages.txt)

## Docker 编排

在 LuCI 打开 **服务 → Dockerman JS → 编排**，选择 **新建项目**，填写名称及 Compose YAML，点 **部署**。页面会校验并保存配置，然后在后台启动服务。可查看部署结果、服务状态、停止项目，或再次部署以启动或应用修改。Docker 引擎默认开机启动，数据目录为 `/opt/docker/`。

面板读取 `/opt/compose/<项目名>/` 下的 Compose 文件，新项目保存为 `compose.yaml`。从命令行管理同一项目时，在该目录运行 `docker compose -p <项目名> ps` 即可查看容器。项目的重启行为由 YAML 中各服务的 `restart` 配置决定。

## 下载与构建

从 [Releases](https://github.com/mwyou/amlogic-s9xxx-openwrt/releases) 下载 OEC 的 `.img.gz`。使用同一版本的 `SHA256SUMS` 校验镜像，`packages.json` 和 `usb-net-drivers.txt` 分别列出成品的软件包和可按 USB 设备 ID 匹配的网络模块。

要重新构建，打开 [OECWRT 构建工作流](https://github.com/mwyou/amlogic-s9xxx-openwrt/actions/workflows/build-oec.yml)，在 `immortalwrt` 分支选择 **Run workflow**。发布前会验证设备树、主题、驱动和虚拟 LAN 上的 DHCP 租约。ARM64 测试使用成品镜像的用户空间和 Docker 引擎，登录 LuCI 编排页，部署、停止并再次启动测试容器。首次启动的默认配置位于 [OEC 配置目录](config/oec/files)。

打包脚本来自 [ophub/amlogic-s9xxx-openwrt](https://github.com/ophub/amlogic-s9xxx-openwrt/tree/64d2b8cd56caeb8575be9e30b6edeb300970d663)。工作流固定打包器版本，构建时取用 OEC 所需的文件。
