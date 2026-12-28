# MuNew

基于 [OpenMu-Client-Babylon](https://github.com/Ignies/OpenMu-Client-Babylon/tree/41147b8171fae04825eb6ad59b0b6a973cf928f3) 的浏览器客户端优化版，默认使用 Season 6 Episode 3。仓库只保存改动过的 [客户端源码、样式和测试](client/src)、准备脚本及说明。客户端基础代码和运行资源在本地按需下载，服务端独立获取。

## 下载并启动客户端

准备好 Git、Python 3 和 [Bun](https://bun.sh/)。以下命令可在 Linux、macOS 或 Windows 的 WSL 终端中执行。

```bash
git clone --depth 1 https://github.com/LeoSasion/MuNew.git
cd MuNew
python3 prepare.py
cd runtime/client
bun install
bun run dev
```

也可以[下载 MuNew 源码 ZIP](https://github.com/LeoSasion/MuNew/archive/refs/heads/main.zip)，解压后在包含 `prepare.py` 的目录打开终端，从 `python3 prepare.py` 这一步开始。ZIP 只含本项目源码。脚本仍需通过 Git 访问上游仓库。

- **离线体验**　开发服务器启动后，打开 [localhost:5173/offline](http://localhost:5173/offline)。无需启动游戏服务端。
- **联网调试**　准备好 OpenMU 服务端和账号后，在另一个终端进入 `runtime/client`，执行 `HOSTNAME=127.0.0.1 bun run proxy`，再打开 [localhost:5173/online](http://localhost:5173/online)，选择自己的服务器。浏览器通过代理连接游戏端口。

若 Vite 提示端口已占用，请改用终端实际显示的端口，保留路径。请勿直接双击打开 `index.html`。

## 本地美术缓存

运行 `python3 prepare.py` 时会从本机的 S6 数据生成可选缓存。过程使用 Python 标准库，无需再安装转换工具。原版 GLB 和 OZT 保留，供缺失或解码失败时回退。运行时优先选择可用的缓存，使用自定义数据源时请留意版本和路径。

- `public/game-assets/Player/player-v1.rig` 存放原始浮点关键帧。脚本只为经过校验的角色文件生成缓存。替换模型后请重新运行准备脚本。
- `public/munew-sprites/` 存放界面和小地图的无损 PNG。相同内容只保存一次。切换到自定义 Data URL 或其他版本时直接使用对应的原文件。
- 这两处都在 `runtime/client/` 下。默认数据本地约多用 36 MiB，旧文件和缓存都不提交。若更新了本地资源，重新运行准备脚本后刷新页面。手动部署时要同步更新缓存目录和索引。直接删除两个缓存也能运行。

启动菜单可先选择服务器、打开设置或下载面板。底部显示后台加载进度，进入场景仍保留原先的准备条件和超时保护。

## 只下载代码

做代码审查或类型检查时，在 MuNew 根目录执行以下命令即可跳过大资源。以后直接运行 `python3 prepare.py` 可以补齐资源，无需重新克隆 MuNew。

```bash
python3 prepare.py --source-only
cd runtime/client
bun install
bun run tsc
```

仅源码模式不具备进图条件，依赖资源文件的测试也可能失败。对已经下载资源的目录使用该参数会保留现有资源。

## 下载来源和文件位置

[准备脚本](prepare.py) 固定使用客户端提交 [41147b8](https://github.com/Ignies/OpenMu-Client-Babylon/commit/41147b8171fae04825eb6ad59b0b6a973cf928f3)。首次运行通过 Git 稀疏检出下载所需文件，随后应用 `client/upstream.diff` 和 `client/src` 下的改动，并排除三个已经合并的旧 ECS 系统。默认不下载背景音乐目录和 MIDI 文件。请仅使用有权使用的资源。

| 本地目录 | 用途 |
| --- | --- |
| `client/src/` | MuNew 维护的源码，包括光照、ECS 调度、技能、材质、对象池和测试 |
| `runtime/client/Data/` | S6 地图、语言表和客户端数据 |
| `runtime/client/public/game-assets/` | 浏览器使用的模型、贴图和特效 |
| `runtime/client/public/js/` | 模型和纹理解码器 |
| `runtime/client/Data-v097d/`、`runtime/client/public/game-assets-v097d/` | 0.97d 的配套数据 |

若页面停留在资源加载阶段，先确认已在仓库根目录执行不带参数的 `python3 prepare.py`，再检查 `runtime/client/Data/World1/EncTerrain1.map` 和 `runtime/client/public/game-assets/Player/Angel.glb` 是否存在。应从 `runtime/client` 启动 Vite。

## 更新和开发

用 Git 克隆的工作区可在仓库根目录执行 `git pull --ff-only`，再运行 `python3 prepare.py`。新增模块和原有覆盖文件在 `client/src`，本轮对上游已有文件的局部修改在 `client/upstream.diff`。准备脚本从固定提交还原这些文件，再同步到 `runtime/client/src`。若脚本提示运行目录有本地修改，先保存或合并这些修改再继续。运行目录、依赖和编译结果都已忽略。

## 服务端

联网时可使用 [MUnique/OpenMU](https://github.com/MUnique/OpenMU/tree/2662dc2de0c9bcbd1e17b0a71a7d235a0a252fc3)。本项目未改动服务端，参考版本为 [2662dc2](https://github.com/MUnique/OpenMU/commit/2662dc2de0c9bcbd1e17b0a71a7d235a0a252fc3)。如需部署，请参阅该版本的 [Docker 本地部署说明](https://github.com/MUnique/OpenMU/blob/2662dc2de0c9bcbd1e17b0a71a7d235a0a252fc3/deploy/all-in-one/README.md)。
