# OECWRT · 网心云 OEC

OECWRT 基于 ImmortalWrt 25.12.2，适用于 RK3566、原装 eMMC 的网心云 OEC。`immortalwrt` 是本仓库的默认分支和固件构建分支。每次构建使用 ophub 的 `wxy-oect` 板型，分别选取最新发布的 RK35xx 6.1.x 和 6.12.x 内核。两份镜像共用插件和路由配置，USB 网卡模块随各自的内核打包。ophub 已在 2 GB OEC 的讨论中确认板型通用。[上游答复](https://github.com/ophub/amlogic-s9xxx-armbian/issues/3662#issuecomment-5594070116)

## 连接与管理

第一次开机默认做主路由。将电脑接到 OEC 原生网口，打开 `http://192.168.1.1`。手机插拔和 USB 断网均保留所选模式。打开 **网络 → 工作模式** 修改并保存，页面会给出重新登录的方法。

| 工作模式 | 页面参数 | 网线接法 |
| --- | --- | --- |
| 主路由 | 管理 IP 默认 `192.168.1.1`，掩码 `255.255.255.0`。DHCP 起止地址默认 `192.168.1.100` 至 `192.168.1.249`，租期 12 小时。 | 原生网口接电脑或独立交换机，安卓手机开启 USB 网络共享作为 WAN。未插手机时也能管理 OEC。 |
| 旁路由 · 自动获取 | 管理 IP、网关和 DNS 由家中主路由分配。可在主路由 DHCP 客户端列表中查找 `OECWRT`。 | 原生网口接家中主路由 LAN。 |
| 旁路由 · 固定 IP | 填写同网段的空闲管理 IP、掩码和上游网关。DNS 可填写多个地址，留空使用网关。 | 原生网口接家中主路由 LAN。 |

点击 **保存并应用** 后有 8 秒换线。旁路模式关闭 OEC 的下游 DHCP 和 IPv6 路由通告。需要经 OEC 转发的设备可以单独将 IPv4 网关设为 OEC 的管理地址。

主路由模式下，`wan6` 跟随 USB WAN 请求 IPv6 地址和前缀。针对仅通告一个公网 /64 的手机或随身 Wi-Fi，出厂配置用 odhcpd 在 USB WAN 和有线 LAN 之间中继 RA、DHCPv6 和 NDP。下游设备可自动获取公网 IPv6 地址。旁路模式使用 `oec_home` 接入主路由，由主路由负责通告。

- 系统名称和默认主机名为 `OECWRT`，硬件型号为 `OEC`。固件只预装 `apioai-wrt-ui`，使用独立主题仓库发布并校验过的 APK。淡粉色主题的登录壁纸随固件保存在 `/www/luci-static/apioai-wrt-ui/login-background.png`。电脑侧栏和手机顶部导航列出所有授权分组和二级入口。插件子页在右侧页签中切换，页标题固定，正文独立滚动。「主题设置」可切换深浅色或降低透明度，偏好保存在当前浏览器。[独立主题与安装包](https://github.com/mwyou/apioai-wrt-ui/releases)
- 状态总览集中显示管理地址、工作模式、运行时间、CPU、固件、内存、存储分区、物理端口、上游网络、UPnP 映射和 DHCPv4／DHCPv6 租约。桌面上设备与存储、内存与端口、上游网络与 UPnP 分别同排等高。端口和上游接口在卡片内居中，超过宽度时左右滑动，UPnP 映射列表上下滚动。流量图可切换最近 1、6 或 24 小时，样本每分钟保存在内存里，重启后重新累计。
- 打开 **系统 → LED 配置 → OEC front RGB → 编辑**，在常亮模式下用滑条调整红、绿、蓝（0–255）和总亮度（0–100%），保存并应用后生效。亮度调到 0% 可关灯并保留配色。默认三路强度为 255、137、143，总亮度 100%。网页配色在 **系统 → 主题设置** 中单独选择。
- **网络 → DHCP → 租约** 和 **状态 → 状态总览** 的租约表都支持「设为静态」和「释放租约」。静态绑定先进入待应用配置。确认释放后，路由器会核对服务端租约是否已移除。在线设备可能继续使用或重新申请同一地址。
- **系统 → 终端** 使用顶栏下方的可用空间。出厂实例和新建实例的默认命令均为 `/bin/login -f root`。打开终端时，LuCI 为当前 root 会话签发一次性凭据。

固件预装 Samba、DiskMan、OpenClash（含 Mihomo）、EasyTier、UPnP、WOL Ultra、Cloudflared、ttyd、FileBrowser Go、Docker、Compose 和 DockerMan。[预装软件配置](config/oec/packages.txt)

## eMMC 与系统升级

原装 8 GB eMMC 全新刷机后，A、B 两个系统分区各约 2.5 GiB。第 4 分区使用剩余空间（本机约 1.7 GiB），供本地 A/B 升级暂存和展开镜像。将已校验的本机发布镜像放在共享分区（原装 eMMC 通常挂载在 `/mnt/mmcblk0p4`），在终端运行 `openwrt-update-rockchip 镜像文件名.img.gz`，按提示写入备用系统槽。已有安装通过 A/B 更新时沿用原分区表，调整分区大小需要全新刷机。

总览顶部的「存储寿命」用绿、黄、红渐变条显示 eMMC 的 A/B 已用寿命区间和支持 SMART 的硬盘耐久度。eMMC 的斜纹段是芯片报告的估算范围，备用块状态独立显示。点击「检测」可刷新。没有相应读数时，主题会隐藏整个区域。

同一卡片每 3 秒刷新 NPU、GPU、VPU 解码和 VPU 编码的使用状态。视频使用率取该组最忙引擎的驱动读数，缺少百分比时可以通过硬件中断显示近期活动。

## Docker 编排

Docker 仅在 OEC 原生 SATA 口上有已读写挂载的 ext4、Btrfs 或 XFS 分区时启动。只有一个合适的分区时，系统将它绑定到 `/mnt/oec-sata`。有多个分区时，在「挂载点」将选用的分区挂载到该路径。镜像、容器和命名卷保存在硬盘的 `docker/` 目录。无硬盘时，路由和 LuCI 可照常使用。

在 LuCI 打开 **服务 → Dockerman JS → 编排**，选择 **新建项目**，填写名称和 YAML 后点 **部署**。面板在 SATA 硬盘的 `compose/<项目名>/` 中保存 YAML；相对绑定路径也以该目录为准。可在网页查看状态、停止和部署项目。终端可在同一目录运行 `docker compose -p <项目名> ps`。

固件使用 fw4 和 iptables-nft。默认 Docker 桥和 Compose 自动命名的桥可出网，有线侧可以访问已发布端口，USB WAN 默认拦截这些端口的新连接。

LuCI 防火墙状态页会辨认 `iptables-save` 的实际后端。发布测试从 Linux 内核分别读取 IPv4 和 IPv6 的 legacy 表，在启动 Docker、部署容器、重载 fw4 和切换旁路后检查规则和默认策略。

## 下载与构建

同一次发布包含两份 `.img.gz`。文件名中的 `_k6.1.` 或 `_k6.12.` 表示内核系列，完整版本号紧随 `_k`。下载后用同一发布的 `SHA256SUMS` 校验。6.1 的软件包和 USB 网卡驱动清单分别为 `packages.json`、`usb-net-drivers.txt`，6.12 对应 `packages-6.12.json`、`usb-net-drivers-6.12.txt`。[下载固件](https://github.com/mwyou/amlogic-s9xxx-openwrt/releases)

要重新构建，打开 [OECWRT 构建工作流](https://github.com/mwyou/amlogic-s9xxx-openwrt/actions/workflows/build-oec.yml)，在 `immortalwrt` 分支选择 **Run workflow**。发布前会验证设备树、主题、驱动和 DHCP 租约。ARM64 测试使用成品镜像的 netifd、dnsmasq、odhcpd、fw4 和 Docker，在虚拟手机、家中主路由和下游电脑之间切换网络，登录 LuCI 编排页部署、停止并重启容器，并在重载 fw4 前后检查转发和端口隔离。首次启动的默认配置位于 [OEC 配置目录](config/oec/files)。

打包脚本来自 [ophub/amlogic-s9xxx-openwrt](https://github.com/ophub/amlogic-s9xxx-openwrt/tree/64d2b8cd56caeb8575be9e30b6edeb300970d663)。工作流固定打包器版本，构建时取用 OEC 所需的文件。
