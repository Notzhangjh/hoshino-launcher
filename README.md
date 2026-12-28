# Hoshino Launcher

一个对标 PCL2 的 Minecraft 启动器：版本安装、启动、模组 / 光影 / 材质包下载。界面是粉、蓝、金三色的「星野色」——粉色取自小鸟游星野的发色，蓝色和金色取自她的瞳孔颜色。

> 非官方启动器，与 Mojang / Microsoft / 小鸟游星野无关。支持微软正版登录，未登录时自动使用离线账户。
>
> 仓库：<https://github.com/Notzhangjh/hoshino-launcher>
>
> 维护：Notzhangjh（GitHub: [@Notzhangjh](https://github.com/Notzhangjh)）

## 下载

到 [Releases](https://github.com/Notzhangjh/hoshino-launcher/releases) 下载最新版：

- `Hoshino.Launcher-0.3.4-win.zip`：免解压版，解压后双击 `Hoshino Launcher.exe`（推荐）
- `HoshinoLauncher-0.3.4-portable.exe`：单文件便携版，会释放到 `%TEMP%`

![首页](screens/home.png)

| 下载中心 | 实例管理 |
| --- | --- |
| ![下载中心](screens/downloads.png) | ![实例管理](screens/instance.png) |

| 多账户 | 切换账户 |
| --- | --- |
| ![多账户](screens/settings.png) | ![切换账户](screens/accounts-menu.png) |

| 暗色模式 |
| --- |
| ![暗色](screens/home-dark.png) |

| 整合包 | 微软登录 |
| --- | --- |
| ![整合包](screens/modpacks.png) | ![微软登录](screens/login-modal.png) |

| 启动过场 | 启动失败 |
| --- | --- |
| ![启动](screens/launch-46.png) | ![启动失败](screens/launch-error.png) |

| 文件补全 | 实例补全 |
| --- | --- |
| ![文件补全](screens/repair-versions.png) | ![实例补全](screens/repair-instance.png) |

| CurseForge 连接 | CurseForge 版本匹配 |
| --- | --- |
| ![CurseForge 连接](screens/cf-connect-modal.png) | ![CurseForge 版本匹配](screens/cf-project-detail.png) |

| 首页背景 | 首页背景设置 |
| --- | --- |
| ![首页背景](screens/home-bg.png) | ![首页背景设置](screens/home-bg-modal.png) |

## 当前进度

基础框架和第一条完整链路已经跑通：

- **版本**：Mojang 版本清单 + Fabric / Forge / NeoForge / Quilt 加载器安装，原版与 Fabric / Forge 已在 1.20.1 实测安装并成功启动；natives、资源文件、版本隔离都已处理。启动前按版本 JSON 的 `javaVersion.majorVersion` 选择 Java，**缺少对应 Java（如 26.4 需要 Java 25）会自动从 Adoptium 下载 Temurin JRE 到 `data/java/`**，不再静默回退到旧版本。
- **文件补全**：启动前快速检查主 jar、依赖库与资源文件，缺什么补什么；版本页的「补全文件」会做一次完整校验（含 SHA1 和资源索引重建），进度显示在右下角任务托盘。启动前检查可在设置里关闭。
- **多账户**：微软正版登录（`microsoft.com/link` 输入 8 位代码）与任意数量离线账户并存；侧栏和设置页都能随时切换，当前身份同步到启动界面。令牌只存本机 `data/accounts.json`，启动时自动刷新；旧版 `data/account.json` 会自动迁移。
- **整合包**：本地导入 `.mrpack` / CurseForge 整合包 zip，自动识别 MC 版本与加载器、创建独立实例、安装内容；导入按钮在「下载中心 → 整合包」。
- **更新**：默认检查 `Notzhangjh/hoshino-launcher` 的 Releases，也可以在设置里换成自己的 GitHub 仓库或 HTTPS 清单；文件夹版下载 ZIP 到启动器目录下的 `updates/`，安装时由助手等待启动器退出、覆盖文件并重启；便携版下载并替换 exe。启动时检查可关，失败不打扰。
- **内容**：Modrinth、CurseForge、MC百科三路搜索；模组依赖会递归安装（如 Iris 自动带上 Sodium）；光影和材质包复用同一套安装管线。
- **CurseForge**：设置 → 下载或下载中心右上角可连接 CurseForge（粘贴自己的免费 API Key，先测试再保存）；没有 Key 时也能粘贴项目链接或精确 slug 打开项目并直接下载。打开项目后会按当前实例的 MC 版本和加载器拉取并筛出可安装版本，自动选中匹配文件并标记「匹配」，旧版本不会因为只取第一页而消失。
- **MC百科下载**：搜索 MC百科项目后，能桥接回 CurseForge / Modrinth 的项目仍可直接安装；只有 MC百科下载页的项目会显示下载链接和「打开 MC百科下载页」入口，不再假装可以直连安装。
- **Fabric API 自动匹配**：在游戏版本页选择 Fabric 安装版本时，会按目标 MC 版本自动匹配最新的 Fabric API，默认勾选并在安装完成后放进该实例的 `mods` 目录；不想装可以在安装表单里关掉。
- **实例**：按版本隔离的 mods / resourcepacks / shaderpacks，可启用、禁用、删除、打开目录。
- **首页背景**：首页的「设置背景」可以选择 JPG / PNG / WebP / GIF（最大 10 MB），实时预览并调整 5%–95% 不透明度，保存后可随时更换或移除；图片保存在本机 `data/home/`，只作用于启动游戏这一页，其他页面不会读取或显示。开启背景后，首页的卡片、快捷下载项、运行环境与启动横幅都会变成高透明度的磨砂玻璃块，背景图能直接透出来。
- **界面**：首页、游戏版本、下载中心（4 个内容 tab + 版本安装）、实例详情、设置；明暗主题 + 强调色，窗口无边框。
- **启动过场**：每个版本启动时进入全屏「轨道方块」界面，实时显示版本 / 账户 / Java / 依赖 / 进程 / 窗口六个阶段、百分比、当前日志和耗时；Java 自动下载的真实进度也在其中，失败可直接重试，按 Esc 收起后启动继续在后台进行。
- **任务**：安装/删除都是后台任务，SSE 推送进度，右下角任务托盘可看日志、可取消。
- **品牌**：粉底白 Z 光环图标，粉蓝金主题，应用名 Hoshino Launcher。

## 技术栈

| 层 | 技术 |
| --- | --- |
| 桌面外壳 | Electron 45（无边框窗口 + preload 桥） |
| 前端 | Vite 8 + React 19 + TypeScript |
| 后端 | Node 26 + Express 5 + SSE（任务进度） |

前后端通过 REST + SSE 通信；开发时 Vite 把 `/api` 代理到 `127.0.0.1:54321`，因此也能直接用浏览器预览界面。

## 开发

```bash
npm install
npm run dev        # 同时起后端(54321) + Vite(5173) + Electron
npm run dev:web    # 只起前端，浏览器打开 http://127.0.0.1:5173
npm run dev:server # 只起后端
```

构建并启动：

```bash
npm run build      # 前端 dist/ + 后端 dist-server/
npm start          # Electron 加载构建产物
```

打包便携版（Windows x64）：

```bash
npm run package
# 单文件自解压版：release/HoshinoLauncher-0.3.4-portable.exe（约 112 MB，未签名）

npx electron-builder --win zip --x64
# 解压版：release/Hoshino Launcher-0.3.4-win.zip（约 162 MB）
```

**推荐用 ZIP 版**：解压到任意目录，双击 `Hoshino Launcher.exe` 即可，不写临时目录、不会被 NSIS 的 `%TEMP%` 权限问题卡住。单文件便携版会先把约 400 MB 释放到 `%TEMP%`，如果 Temp 里有别的安装器留下的、当前用户无写权限的 `ns*.tmp` 目录，会报 `Error writing temporary file`；删掉那个目录（需要管理员）或直接用 ZIP 版。

首次启动会在用户数据目录建 `data/`（`%APPDATA%\Hoshino Launcher\data`），换 exe 或解压目录不会丢存档。打包使用的是 Electron 45 的已安装版本，不需要额外运行时。

数据默认放在 `data/`（可用 `HOSHINO_DATA_DIR` 覆盖）：

```
data/
  minecraft/versions/<版本名>/     # 每个版本独立目录（mods/resourcepacks/shaderpacks）
  minecraft/libraries/ assets/      # 共享依赖与资源
  java/                             # 启动器托管的 Java
  logs/                             # 游戏日志
  accounts.json                     # 多账户与当前账户（令牌仅本机，勿分享）
  account.json.migrated             # 旧版单账户文件迁移后的备份
  settings.json
```

更新包优先放在启动器安装目录的 `updates/`（不可写时才回退到数据目录）：

```
<安装目录>/
  Hoshino Launcher.exe
  updates/                          # 下载的更新包 + apply-update.log
```

## 视觉

| 元素 | 值 |
| --- | --- |
| 主色（粉） | `#C2547C`，悬停 `#A53A63`，暗色主题 `#E58CAE` |
| 瞳孔蓝 | `#4F74B8`，暗色 `#92B2EA` |
| 瞳孔金 | `#E8B64D`，深金 `#B17C1C` |
| 背景 | 浅色 `#F8F4F7`，暗色 `#16111B` |
| 图标 | 粉色渐变圆角方 + 白色 Z + 右上金色光环，见 `assets/icon.svg` |

图标源文件是 `assets/icon.svg`；`node scripts/render-icon.mjs` 会用本机 Chrome 渲染出 16–512 的 PNG 和 `icon.ico`，再复制到 `public/`。

## HTTP API

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/settings` | 读取设置 |
| PUT | `/api/settings` | 更新设置（部分字段） |
| GET | `/api/home/background` | 读取首页背景图片 |
| POST | `/api/home/background` | 上传首页背景图片（字节流，≤10 MB） |
| GET | `/api/system/info` | 系统信息 |
| GET | `/api/java` | 已探测的 Java |
| GET | `/api/versions/remote` | Mojang 版本清单 |
| GET | `/api/versions/loaders` | 加载器版本（Fabric/Quilt/Forge/NeoForge） |
| GET | `/api/versions/local` | 已安装版本 |
| POST | `/api/versions/install` | 安装版本（异步任务） |
| POST | `/api/versions/launch` | 启动游戏（同步，兼容旧接口） |
| POST | `/api/versions/launch-task` | 启动游戏并返回任务 id（启动过场用） |
| POST | `/api/versions/:id/repair` | 后台补全版本文件（默认完整校验） |
| GET | `/api/tasks/:id` | 读取任务进度（启动过场轮询兜底） |
| DELETE | `/api/versions/:id` | 删除版本 |
| GET | `/api/content/search` | 搜索模组/光影/材质/整合包 |
| GET | `/api/content/project` | 项目详情与文件 |
| POST | `/api/content/install` | 安装内容（异步任务） |
| POST | `/api/content/curseforge/test` | 验证 CurseForge API Key |
| POST | `/api/content/import` | 上传并导入本地整合包（字节流） |
| GET | `/api/auth/account` | 当前账号（兼容旧接口，无则 null，不返回令牌） |
| GET | `/api/auth/accounts` | 已绑定账户列表与当前账户 id |
| POST | `/api/auth/accounts/offline` | 创建并切换到离线账户 |
| POST | `/api/auth/accounts/:id/switch` | 切换当前账户 |
| DELETE | `/api/auth/accounts/:id` | 移除本地账户 |
| POST | `/api/auth/microsoft/start` | 发起设备码登录 |
| POST | `/api/auth/microsoft/poll` | 轮询登录结果 |
| POST | `/api/auth/logout` | 删除当前账户的本地令牌 |
| GET | `/api/update/check` | 检查启动器更新 |
| POST | `/api/update/download` | 下载更新包（异步任务） |
| POST | `/api/update/install` | 启动更新助手，退出后替换并重启 |
| GET | `/api/instances/:id/content` | 实例内容列表 |
| POST | `/api/instances/:id/content/toggle` | 启用/禁用 |
| DELETE | `/api/instances/:id/content/file` | 删除文件 |
| GET | `/api/events` | SSE：任务进度与日志 |

## 目录结构

```
electron/    Electron 主进程与 preload
server/      Express API、Minecraft 安装/启动、内容下载
shared/      前后端共享类型
src/         React 界面（pages / components / state / styles）
assets/      图标源文件与多尺寸 PNG / ICO
scripts/     截图、图标渲染、Electron 启动包装
```

## 下载源

- Minecraft 元数据与资源：官方优先，失败自动回退 BMCLAPI（设置里可强制）。
- 模组/光影/材质：Modrinth 直连；CurseForge 可在设置 → 下载或下载中心连接自己的免费 API Key，连接后走官方搜索与 API；没有 Key 时通过 cfwidget 按项目链接/slug 获取文件并直连 ForgeCDN 下载。
- MC百科：有桥接的项目下载会走 CurseForge / Modrinth 直链；只有 MC百科下载页的项目显示「打开 MC百科下载页」，不绕过它的下载页。

## 已知限制

- 微软登录使用 Minecraft 官方客户端的设备码流程；如果微软调整客户端 ID 或接口，可能临时失效，可用 `HOSHINO_MSA_CLIENT_ID` 覆盖。
- 没有 CurseForge API Key 时，CurseForge 只能按精确 slug/项目链接查，自由关键词搜索会提示补 Key；整合包内容也依赖 Key。CurseForge 搜索和 Key 本身需要能访问 `api.curseforge.com`。
- Quilt / NeoForge 只验证了元数据，没做完整安装回归；很老的 Forge 版本可能装不上。
- 首次启动 26.x 等需要新 Java 的版本时，会从 Adoptium 自动下载约 90 MB 的 Temurin JRE 到 `data/java/`；网络受限时会启动失败，可手动把 JRE 放进该目录。
- 更新源必须是 GitHub 仓库或 HTTPS 清单；GitHub Release 没有上传安装包时只能复制发布页链接。
- 0.2.5 及更早版本下载更新只等 60 秒，遇到约 162 MB 的 ZIP 可能中途超时；首次升级到 0.2.7 请手动下载 ZIP 覆盖。0.2.7 起下载会等待 30 分钟。
- 自动替换只支持可写的安装目录（解压版 / 便携版）；装在 `Program Files` 等只读目录时只显示下载页链接，需要手动替换。
- 更新助手通过 Windows WMI 启动，避免跟随启动器进程一起退出；个别安全策略禁用 WMI 时会提示无法启动更新助手。
- 还没有代码签名证书，SmartScreen 可能提示「未知发布者」；macOS / Linux 包也没打。
- 单文件便携版依赖可写的 `%TEMP%` 解压约 400 MB；Temp 里有旧安装器留下的只读 `ns*.tmp` 时会报 `Error writing temporary file`，改用 ZIP 版即可。
- 在受限的 Windows 会话（CI、部分远程桌面）里 Chromium 沙箱起不来时，用 `HOSHINO_NO_SANDBOX=1 npm start` 启动；日常桌面环境不需要。

## 环境变量

| 变量 | 说明 |
| --- | --- |
| `HOSHINO_PORT` | API 端口，默认 `54321` |
| `HOSHINO_DATA_DIR` | 数据目录，默认项目下 `data/` |
| `HOSHINO_HIDDEN` | `1` 时 Electron 不显示窗口（截图/脚本用） |
| `HOSHINO_NO_SANDBOX` | `1` 时关闭 Chromium 沙箱（受限桌面用） |
| `HOSHINO_MSA_CLIENT_ID` | 覆盖微软设备码登录的客户端 ID（默认用官方 Minecraft 客户端 ID） |
| `HOSHINO_API` | 指定 Electron 加载的 API 地址 |
| `HOSHINO_INSTALL_DIR` | 覆盖启动器安装目录（更新包与替换目标） |
| `HOSHINO_UPDATE_MODE` | 覆盖更新模式：`zip` / `portable` / `dev` / `installed` |

## 界面截图脚本

```bash
npm run build:web
npx vite preview --port 4173      # 或 npm run dev:web
node scripts/shot.mjs "http://127.0.0.1:4173/#/" screens/home.png
node scripts/shot.mjs "http://127.0.0.1:4173/#/settings" screens/settings.png
```

截图使用本机 Chrome（puppeteer-core），并模拟 `prefers-reduced-motion`，避免截到入场动画的中间帧。
