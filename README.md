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

## WebGL 与 WebGPU

客户端长期支持 WebGL 和 WebGPU，默认使用自动模式。请通过 localhost 或 HTTPS 运行。在游戏中按 **O → 画面 → 质量** 可查看当前后端、指定下次启动的后端或重新测速。设置立即保存，切换在重新启动后生效。点击「重启游戏」或「重新测速」时需要确认，会结束当前会话。

### 自动选择

- 每次启动先检查适配器。缺少 WebGPU、识别到软件适配器或每个着色阶段不足 15 个统一缓冲区时，直接使用 WebGL，跳过双后端测速与转换器下载。
- 支持两种后端时，首次启动在同一 512 × 320 测试场景绘制 96 个带光照和纹理的物件。两个引擎各预热 2 组，再交错测量 10 组。每组渲染两帧，读回一个像素等待绘制完成。该测试用于选型，实际地图和战斗帧率仍需单独验证。
- 综合耗时按中位数的 70% 和 P90 的 30% 计算。WebGPU 耗时比 WebGL 低超过 5% 时选 WebGPU，接近时优先 WebGL。保留获选引擎，释放测试场景和另一个引擎。
- 手动偏好存入本机浏览器的 `mu_renderer`。测速结果存入 `mu_renderer_benchmark`，有效期 30 天。浏览器标识、可见适配器信息或测试版本变化会触发重测。切到后台中断的测试不保存。存储不可用时本次仍可自动选择，但不能跨次复用。
- 「重新测速」会清除结果、切回自动模式并在确认后重启。若只是手动选择，不会覆盖原来的测速结果。

### 调试入口

URL 参数优先于本机偏好。通过设置选择后会清除 URL 的 `renderer` 参数。控制台运行 `document.querySelector('canvas.game-canvas').dataset.renderer` 可核对当前实际后端。

| 离线入口 | 行为 |
| --- | --- |
| `/offline` | 首次使用自动模式，以后遵循已保存的偏好。 |
| `/offline?renderer=auto` | 使用自动模式，包括已有的有效测速缓存。 |
| `/offline?renderer=webgl` | 直接启动 WebGL，不请求 WebGPU 编译器。 |
| `/offline?renderer=webgpu` | 主动试用 WebGPU。允许软件适配器。设备只支持 12 个统一缓冲区时，增强和最高档最多同时使用 5 个局部点光源，原预算为 8 个。 |
| `/offline?renderer=webgpu&gpuBones=1&gpuBatch=1` | 额外测试两项计算着色器，可分别删去一项作对照。 |

WebGPU 后端及随 Babylon.js 固定版本提供的着色器转换器按需加载。自动测速初次对比和启动 WebGPU 时会加载转换器。缺少适配器、设备或画布初始化异常、转换器加载失败或启动及测速超过 15 秒时会回退 WebGL。自动模式发生初始化或测速故障时，对该设备短暂沿用 WebGL 5 分钟，避免重复等待。运行中设备丢失由 Babylon.js 恢复，当前不会在游戏中热切换后端。

- `gpuBones=1` 将符合条件的动画场景物件合并计算骨骼矩阵。角色、挂点、需要 CPU 读回的矩阵以及不兼容的骨架保留原路径。查看 `document.querySelector('canvas').gpuBones`。
- `gpuBatch=1` 保留 CPU 地块粗筛，由 GPU 逐株检查视锥并填入草地实例缓冲，沿用单次草地绘制。查看 `window.__muGrassGpu`。
- [Rust 与 WebAssembly](wasm/README.md) 只加速地形 Worker 的 128×128 到 256×256 贴图重采样，两个渲染后端共享。编译或执行失败时走 TypeScript。正常启动无需安装 Rust。

构建时将启动入口、世界状态和主程序分别与静态依赖合并。WebGPU、实验计算模块、版本与地图按需加载。两种后端共用游戏资源。验收时应分别验证画面、帧时间、加载、地图切换和设备恢复。

### 目标设备复测

在已安装 Chrome 和 Node.js 的电脑上，用本地构建启动预览。另开终端在仓库根目录运行下列命令。测试依赖只安装到忽略的 `work/` 目录。

```bash
npm install --prefix work --no-save --package-lock=false playwright-core@1.66.1
node tools/render-check.mjs http://localhost:4173 0
```

末尾数字对应经典 0、增强 1、最高 2。脚本轮换 WebGL、WebGPU、WebGPU 加两项计算着色器，各测三次。每次启动独立的 Chrome，在离线人物就绪后预热 3 秒、采样 10 秒。请保持浏览器前台。原始帧间隔、P95、实际后端和截图写入 `work/render-*/`。遇到后端回退、检测到软件渲染、计算路径未执行或采样异常时，记录会标为无效。有效标记只表明采样条件满足，仍需核对显卡、画面和各项指标。

有两个本地版本时，可把旧版地址作为第三个参数。下例中 4173 为新版，4174 为旧版。对照模式交错运行四轮 WebGL 和 WebGPU，关闭实验计算选项。每次人物就绪后预热 4.7 秒，固定机位记录 10 秒，再旋转及拉远镜头 6 秒。结果中的 `sweep` 保存移动机位数据。

```bash
node tools/render-check.mjs http://localhost:4173 0 http://localhost:4174
```

`runs.json` 的 `heroMs` 记录从导航开始到离线角色就绪的耗时。`startup` 在同一检查点记录 HTTP(S) 请求，`byCategory` 分列各类资源。`encodedBodyBytes` 只累计当时已完成且可计量的响应体，`estimatedTransferBytes` 另含估算的响应头，不含请求头和 TLS。未完成、失败、大小未知和零传输请求分别计数。对照时同时查看这些计数，避免把延后到就绪之后的字节误算为压缩收益。

装备光晕的离屏纹理由 256×256 缩至 128×128，按比例调整模糊半径。游戏主画面、人物贴图、文字与阴影分辨率不变。开发服务器下可用 `/offline?renderer=webgpu&fullGlow=1` 对照原光晕，WebGL 同样适用。

## 场景加载与资源释放

- 启动时保留英文回退，只额外加载当前语言。首次使用大师技能时再加载对应图标。S6 另有 21 张公会、商城、任务或大师窗口专用图片改为首次使用时加载。首次开窗可能需要短暂等待，登出时释放这些图片，保留登录与设置共用图。部署时请同时保留其他语言的 JS 文件供切换。
- 直接打开 S6 的 `/offline` 时，跳过登录、选服和创建角色专用的 10 张图。第 97 轮按固定版本清单模拟，首批从 57 张减至 47 张，计入进图预载后从 164 张减至 154 张。8 张本地转换图与 2 张原始 OZJ 文件合计 118,277 字节，实际网络流量受缓存和服务器压缩影响。在线入口、普通菜单和 0.97d 保留原预载清单。
- 第 98 轮让 S6 的 11 张技能、指令和状态图按需加载。技能栏框架仍预载。按清单模拟，离线直入的预载合计从 154 张降至 143 张，在线从 164 张降至 153 张。这 11 张图合计 765,097 字节，首屏出现的技能和状态仍会加载对应图，首次展开其他图标可能短暂等待。
- 同一地图有多个地形槽位指向同一个文件时，只取一次。使用纹理数组时，内容相同的 JPEG 只解码一次，原有槽位和 UV 保持不变。所有图层都是相同尺寸的正方形时，可直接复制到数组，省去 Worker 往返和切换画质时的重复上传。混合尺寸仍交给 Worker 重采样。
- 地形在 Worker 中按地块计算法线，顶点颜色的第四通道保存混合权重。地形与地图边缘共享 16 位图层编号和同一套着色器。两个后端使用相同的分辨率和贴图来源。
- 模型、贴图和阴影材质按场景复用。切图会使旧地图的待加载模型失效，销毁场景时注销设置和贴图监听器。寻路节点在搜索时按需创建。

## 本地美术缓存

运行 `python3 prepare.py` 时会从本机的 S6 数据生成可选缓存。基础转换只需 Python 标准库。若要生成更小的无损 WebP，可在同一个 Python 环境先执行 `python3 -m pip install Pillow`，再运行准备脚本。原版 GLB 和 OZT 保留，供缺失或解码失败时回退。运行时优先选择可用的缓存，使用自定义数据源时请留意版本和路径。

- `public/game-assets/Player/player-v1.rig` 存放原始浮点关键帧。脚本只为经过校验的角色文件生成缓存。第 97 轮复用字节相同的时间轴和动画轨道，保持原浮点值和 v1 格式。准备时分别压缩原布局和可缩小的去重布局，保留较小的结果。离线生成会额外耗时。替换模型后请重新运行准备脚本。
- `public/munew-sprites/` 保存界面和小地图的无损缓存。仅当 WebP 比 PNG 更小且解码后每个像素的 RGBA 都完全相同时才采用 WebP。缺少编码器时保留 PNG。小图会比较可用的真彩 PNG、索引 PNG 和自适应过滤 PNG，保留更小的无损结果。相同源内容跨路径只转换一次。切换到自定义 Data URL 或其他版本时直接使用对应的原文件。
- 这两处都在 `runtime/client/` 下。第 95 轮 S6 的界面缓存约占 23.1 MiB，纯 PNG 约占 34.7 MiB。缓存和游戏资源都不提交。若更新了本地资源，重新运行准备脚本后刷新页面。手动部署时要同步更新缓存目录和索引。直接删除两个缓存也能运行。

抽测 81 张小型 S6 界面图，缓存文件大小逐张求和，从 119,476 降至 114,605 字节，解码后的 RGBA 逐像素一致。该样本不代表整套界面资源。

启动菜单可先选择服务器、打开设置或下载面板。底部显示后台加载进度，进入场景仍保留原先的准备条件和超时保护。

### 跨地图共享模型贴图（实验选项）

在仓库根目录运行 `python3 prepare.py --shared-models` 生成 `runtime/client/public/munew-models/`，随后照常启动或构建。此选择记录在该工作区，后续准备会更新缓存。用 `/offline?sharedModels=1` 启用，去掉参数或使用 `?nogz` 可恢复原模型路径。仅对本地 S6 的 `Object数字/*.glb` 生效。构建目录会额外保留可选缓存和原文件，磁盘用量会上升。发布时同步部署同一版本的目录和模型。

脚本跨模型按内容识别至少 2 KiB 的重复内嵌图片，对保留原偏移的模型主体做 gzip，并按候选模型实际分摊的图片和索引成本筛选。同一地图内，共用贴图的小模型可合并到一个 gzip 包。每包最多 6 个模型，原始模型合计不超过 256 KiB。打包时去掉图片占位，所有成员都要用且没有其他模型使用的图片只在包尾放一份。只取一个成员时，模型包和所需独立图片相对第 96 轮的额外响应体限制为 8 KiB，索引另计。索引压缩后更小时使用 gzip 加 Base64，客户端也能读取旧版 JSON。

客户端复用同时进行的请求，最多保留 24 个解压后的小包。按需取出每个模型的独立副本，还原整份 GLB 后校验 SHA-256，再交给原加载器。分片损坏、超时、缺失或完整性校验失败时继续原来的 gzip/GLB 路径。预下载仍使用原文件。激活缓存服务时优先沿用已预下载的模型。

本地验证需要 Node.js 22.18+。第一条命令核对勇者大陆的 GLB，省略地图名可遍历所有 `Object` 目录。第二条额外估算只加载少量模型时的开销。第三条在同一个预览地址交错测试关闭和启用共享贴图的两组数据，需先按上文准备 Chrome、Playwright 和构建预览。

```bash
node tools/check-models.mjs Object1
node tools/check-models.mjs --window=5 Object1
MU_SHARED_MODELS=1 node tools/render-check.mjs http://localhost:4173 0 http://localhost:4173
```

第 97 轮对照使用固定上游资源。第一组覆盖勇者大陆 `Object1` 全部 115 个模型。第二组在此基础上，从 `Object2`、`Object3`、`Object4` 各取按文件名排序的前 14 个 GLB。原路径用 Node 24 gzip 9 估算。共享路径计入模型包、图片、索引及回退模型的响应体，不含 HTTP 头。每个样本各从冷缓存起步。

| 样本 | 原路径（字节 / 请求） | 第 96 轮 | 第 97 轮 | 较原路径节省流量 |
| --- | ---: | ---: | ---: | ---: |
| 115 个模型 | 1,406,296 / 115 | 921,586 / 142 | 891,846 / 110 | 36.58% |
| 157 个模型 | 1,777,010 / 157 | 1,190,716 / 195 | 1,149,002 / 147 | 35.34% |

两组分别有 66 和 89 个模型通过共享路径逐字节还原，其余沿用原路径。样本覆盖率会影响合并收益。`--window=5` 从每个文件名开始，按排序循环取 5 个相邻文件，按唯一 URL 计费。勇者大陆 115 组均值为原路径 61,143 字节、共享路径 61,453 字节。改为 10 个时分别为 122,287 和 108,849 字节。文件名顺序仅用于可重复的抽样，实际进图请求取决于场景。共享模型默认关闭，部署前请结合 `startup`、`heroMs` 和首次开窗表现判断。

### 跨地图共享地形贴图（实验选项）

在仓库根目录运行 `python3 prepare.py --shared-terrain`，再照常启动或构建。访问 `/offline?sharedTerrain=1` 开启，去掉参数或加上 `&nogz` 即使用原加载路径。仅对本地默认 S6 资源生效。准备脚本会记住工作区选项。需要同时启用模型和地形缓存时，使用 `python3 prepare.py --shared-models --shared-terrain` 和 `/offline?sharedModels=1&sharedTerrain=1`。

准备脚本在 `runtime/client/public/munew-terrain/` 下生成地图索引和压缩包。相同内容跨地图只存一份，仅将使用地图集合相同的图片打包。按每张 OZJ 的前 16 KiB 和其余部分分段排列再 gzip，单包解压上限 2 MiB。客户端按原始顺序还原并逐文件校验 SHA-256。解压后的包最多保留 8 MiB、64 个，优先保留更多地图共用的内容。已有预下载的 OZJ 优先走原路径。包缺失、超时、损坏或只需要包内部分图层时保留原文件加载方式。

草地着色器使用每张草卡沿高度方向的颜色表。脚本直接预计算这张表，保留透明度权重、槽位和方向。卡片格式不支持或校验失败时仍运行原来的转换。修改资源后需重新运行准备脚本，将原文件与缓存同步部署。保留原文件供回退意味着占用更多磁盘空间，本次完整地形缓存约 22.7 MiB。

第 98 轮在固定上游的 46 个地图目录一起生成缓存后测试。下表只统计地表贴图、光照图、草卡及相关索引和包。原路径对每张 OZJ 按文件大小计一次，草卡按 Node 24 gzip 9 估算。新路径统计客户端缓存生效后的响应体，含回退，不模拟浏览器 HTTP 缓存。各行独立冷启动，最后一行按目录名字典序遍历。读取次数不含缺失草卡探测。

| 测试范围 | 原路径（字节 / 次） | 第 98 轮（字节 / 次） | 响应体减少 |
| --- | ---: | ---: | ---: |
| 勇者大陆 World1 | 606,825 / 11 | 527,318 / 4 | 13.10% |
| World1 到 World4 | 2,643,377 / 49 | 2,198,383 / 14 | 16.83% |
| 全部 46 个目录 | 53,846,787 / 618 | 24,471,933 / 147 | 54.55% |

596 张 OZJ 中有 595 张逐字节还原，World35 的光照图因压缩收益不足保留原文件。22 张草卡预计算得到的纹理与原始加载器输出逐字节一致。切图顺序会影响共享收益，表中数字不能直接换算为首次可操控时间。

以下命令在准备资源后运行。目录核对需要 Node.js 22.18+。最后一条使用前文的本机浏览器测试环境，交错测量地形缓存的开关效果。

```bash
node tools/check-terrain.mjs World1
node tools/check-terrain.mjs World1 World2 World3 World4
node tools/check-terrain.mjs
MU_SHARED_TERRAIN=1 node tools/render-check.mjs http://localhost:4173 0 http://localhost:4173
```

### 角色装备按套加载（第 99 轮，实验选项）

在仓库根目录运行 `python3 prepare.py --shared-gear`，随后照常启动或构建。打开 `/offline?sharedGear=1` 启用，去掉参数或加上 `&nogz` 恢复逐件加载。可与 `--shared-models`、`--shared-terrain` 一起使用。准备脚本会记住这项选择。请同步部署原文件和生成的 `runtime/client/public/munew-gear/`，本轮可选缓存额外占用约 4.18 MB。

脚本在本地 S6 的 `Player/` 目录中按系列和编号分组，保留原始 GLB 的头部、对齐字节和数据段。相同的嵌入贴图等数据段只存一份。对于含重复顶点的模型，尝试将完全相同的记录改存为索引和按字段排列的字节，保留 gzip 后更小的版本。全程不更改顶点精度或贴图分辨率。

客户端收集同一轮同步发出的同套请求。单件换装优先复用已预下载的套装，否则直接走原路径。已由服务工作线程预下载的单件文件继续使用原路径。剩余至少两件时读取系列索引，按实际需要的部位估算逐件 gzip 成本，只有整包加索引还能节省超过 256 字节时才取包。部分换装可能多读一次索引。解压和重建各限 1 MiB，校验包名对应的摘要及每份 GLB 的 SHA-256。读取失败、超时、校验失败或模型解析失败时，退回原 gzip/GLB 路径。

下表使用固定上游资源，每行独立从冷缓存开始，依次按套同时请求对应部位。原路径按 Node 24 gzip 9 逐件估算，新路径由客户端解码器实际读取本地索引和包，计入回退。396 份 GLB 与原件逐字节一致。仅统计装备响应体，不含请求头、其他资源或渲染时间。准备脚本打印的基线使用 Python gzip，与 Node 的结果略有差异。

| 范围 | 逐件 gzip（字节 / 次） | 按套加载（字节 / 次） | 响应体减少 |
| --- | ---: | ---: | ---: |
| Class01 的 5 件 | 82,998 / 5 | 30,125 / 2 | 63.70% |
| 18 套默认装备共 90 件 | 1,937,182 / 90 | 669,796 / 19 | 65.42% |
| 82 套共 396 件 | 6,792,735 / 396 | 4,183,419 / 89 | 38.41% |

重复收到外观更新时，同一角色、同一骨架和同一槽位的防具沿用已挂载的模型，仍刷新强化、发光和拾取状态。独立管理的头部、武器、翅膀和宠物不复用。已被后续请求替换的防具或宠物加载完成后会释放未挂载的克隆。这项改动无需打开装备缓存。

前三条命令用 Node.js 22.18+ 检查本地缓存。最后一条按上文的浏览器测试步骤对比开关效果。

```bash
node tools/check-gear.mjs Class01
node tools/check-gear.mjs Class
node tools/check-gear.mjs
MU_SHARED_GEAR=1 node tools/render-check.mjs http://localhost:4173 0 http://localhost:4173
```

## 第 100 轮 · 精简构建与预下载

本轮改动在 `perf/lossless-asset-delivery` 分支。更新代码后重新运行 `python3 prepare.py`，再在 `runtime/client` 内运行 `bun install` 和 `bun run build`。下载面板依赖生产构建生成的清单，用 `bun run preview` 检查。请将客户端脚本、`sw.js`、清单和资源作为同一版本部署。

### 发布目录

默认构建在复制 Data 后、生成 gzip 前清理 `dist`。只处理 `game-assets` 和 `game-assets-v097d` 的数字 World 目录。JPG/TGA 必须与同名 OZJ/OZT 去掉包头后的内容完全一致。小地图、标记表和树叶图必须与实际复制到对应 Data 目录的同路径文件逐字节相同。先核对整组再移除，保留不匹配的文件、地形和草卡。仓库源码及运行目录里的 `public`、`Data` 保持原样。

| 构建命令（在 runtime/client 中） | 结果 |
| --- | --- |
| `bun run build` | 默认精简，保留高清纹理 |
| `MU_SPLIT_PACKS=1 bun run build` | 把 S6 高清纹理单独放到 `dist-packs/`，主目录只需原画质资源 |
| `MU_FULL_DIST=1 bun run build` | 跳过目录清理和纹理分离，供回退或自定义资源对照 |

单独发布时将 `dist-packs/` 挂载到站点的 `packs/`，或在构建时用 `VITE_TEXTURE_PACKS_URL` 指向该目录。若上次导出的内容不同，请先移走旧的 `dist-packs/` 再构建。分开托管能缩小主目录，保留两份发布内容时仍要为高清文件预留空间。

### 预下载

- S6 使用 `assets-index.json`，0.97d 使用 `assets-index-v097d.json`。S6 必选组保留公共数据和英文回退，当前语言自动必选，其他语言可以额外勾选。切换后仍可按需读取其他语言。
- 两个版本共用一份按内容命名的 `items-index-*.json`。下载面板先显示数量和体积，勾选图标并开始下载后才读取明细。发布时请保留该文件。
- 本地 S6 优先预下载生成的界面图和角色骨架。开启装备或地形共享后，预下载同样使用对应的索引和压缩包。多个部位或地图共用的 URL 只计一次，所选高清包按清单总大小计入进度。面板按计划字节计量，命中缓存也计入完成进度，重试和回退可能改变实际流量。
- 下载器按所选资源检查缓存。优选文件缺失或未通过校验时逐个回退到 gzip 和原文件。已下载的整套装备可以直接用于单件换装，已下载的地形包也可服务部分图层。未预下载时仍沿用按需加载规则。服务工作线程支持站点子目录。浏览器缓存需要 HTTPS 或 localhost。

如需同时测试装备和地形，访问预览站点的 `/?sharedGear=1&sharedTerrain=1` 并打开下载面板。以下命令从仓库根目录运行。检查脚本需要 Node.js 22.18+，读取构建结果，用本地文件模拟冷下载和再次下载。两组分别关闭和启用已生成的共享缓存。

```bash
python3 prepare.py --shared-gear --shared-terrain
(cd runtime/client && bun install && bun run build)
node tools/check-downloads.mjs Chi
node tools/check-downloads.mjs Chi World1
node tools/check-downloads.mjs Chi --all-maps
```

### 第 100 轮样本复测

固定上游版本，使用同一批可核验的资源。样本含 S6 的 46 个 World 目录中的贴图和部分标记、0.97d 的 World1 图片、90 个默认装备模型、55 张界面图、657 个语言文件以及相关缓存。语言目录中有 89 个文件未能取得与上游一致的字节，两个版本的对照都排除了它们。未包括全部游戏数据、高清纹理、应用代码或其他模型。用 Node 24 gzip 9 生成副本，运行两版清单脚本，地图显示名使用 World 编号。

| 中文预下载范围 | 第 99 轮（字节 / 次） | 第 100 轮默认 | 第 100 轮启用装备和地形共享 |
| --- | ---: | ---: | ---: |
| 必选资源 | 10,819,680 / 803 | 4,356,680 / 238 | 3,089,294 / 167 |
| 必选资源和 World1 | 16,539,506 / 825 | 6,725,986 / 257 | 5,429,100 / 180 |
| 必选资源和 46 个地图目录 | 103,863,937 / 1,579 | 72,896,288 / 972 | 42,669,817 / 446 |

各行分别从空缓存开始，计入主清单和所需索引的响应体，不含 HTTP 头、压缩探测和浏览器缓存协商。在同一份预下载缓存中重复运行，资源请求为零。该测试衡量预下载量，不能推算首次可操控时间或整款游戏体积。

同一发布样本从 2,942 个文件、358,749,654 字节降到 2,653 个文件、239,155,257 字节，减少 33.34%。第 99 轮的归档工具已经会去重，因此两次 `.mu` 文件都约为 91.44 MB。新版解包后全部文件与精简目录一致。另用 8,128 个图标的上游文件名和大小模拟图标目录，分离出的明细为 215,428 字节，未计入上表。

## 第 101 轮 · 增量更新与分块发布

在 `perf/lossless-asset-delivery` 分支更新后重新执行 `python3 prepare.py` 和 `(cd runtime/client && bun install && bun run build)`。升级时保留玩家已有的浏览器缓存。请将新生成的 `updates-*.bin` 与资源、版本清单、客户端和 `sw.js` 同批发布。S6 和 0.97d 共用内容相同的校验清单。

### 玩家更新

进入下载面板并开始预下载就会检查所选分组。在同一面板再次开始时会重新验证主清单。进度和面板总量包含命中缓存的文件。跳过预下载的玩家仍走原有加载路径。更新只覆盖本次选中的组，独立高清包沿用原机制。

- 构建按稳定顺序为原文件和可用的 gzip 副本生成分组校验清单。主清单的 `built` 字段改为内容标识。分组清单使用完整 SHA-256 命名，按需下载，在浏览器中按版本和组替换保存。清单无法校验时停止本次更新。
- 每 128 KiB 记录 SHA-256 的前 16 字节，末块可更短。小文件只需一条记录。旧缓存即使同名同大小也要校验。内容相同就复用，局部改变时通过 HTTP Range 补齐变化的连续区段。按摘要命名的共享资源包、替代资源及其目录仍使用已有的整文件校验机制。
- 单个文件最多请求 4 段，超过 4 段或要补的字节超过文件的 75% 时直接取整份。服务器忽略 Range 并返回 HTTP 200 时会直接校验完整响应。分段不可用或校验失败时重试整份，gzip 仍可回退原文件。没有强制要求服务器支持分段。
- 浏览器需要 HTTPS 或 localhost 以使用 CacheStorage 和 Web Crypto。按文件完成校验后才替换该文件，取消和重试可复用已完成的部分。变更靠近文件开头或压缩后偏移发生变化时，可能需要传输整个文件。对支持分段的服务器，建议原样提供静态二进制文件和 gzip 副本，避免动态重压缩。

### 构建增量包

既有 `.mu` 全量包可继续使用。若部署端已有上一版的完整静态目录，可以用 `--base` 生成增量包。两端应使用相同内容的旧目录，输出路径需要尚不存在。以下命令从仓库根目录运行。

```bash
python3 release.py pack runtime/client/dist update.mu --base previous-dist
python3 release.py unpack update.mu next-dist --base previous-dist
```

打包时按内容查找旧目录中的 128 KiB 数据块，可以复用改名和移动的文件。增量包记录目录和文件变更，保留原有的解压、去包头及相同文件复用规则。解包先核对基线，再还原到独立新目录，逐文件核验 SHA-256 并核对目标目录清单。失败会清理本次创建的目录。需要为完整新目录预留磁盘空间。基线不匹配时请获取相应全量包。只对受信任的构建和基线执行这些操作。

### 复测

`tools/check-downloads.mjs` 需要 Node.js 22.18+。增加 `--from` 后，先预下载旧版，再用同一份模拟缓存更新到新版，逐个比对最终内容。默认读取 `runtime/client/dist`，可用 `--dist` 指定其他目录。下列第二条模拟服务器忽略 Range。没有上一版时去掉 `--from previous-dist` 即可检查冷下载和重复下载。

```bash
node tools/check-downloads.mjs Chi World1 --monsters --from previous-dist
node tools/check-downloads.mjs Chi World1 --monsters --from previous-dist --no-range
node tools/check-downloads.mjs Eng --v097d --all-maps --from previous-dist
```

固定上游的 S6 样本有 35 份源文件，包括 5 件 Class01 防具、8 个体积最大的怪物 GLB、19 份 World1 资源和 3 份中文 BMD。测试旧目录的 `Monster151.glb` 和 `MoveReq_chi.bmd` 各改变距离文件末尾 2,048 字节处的一个字节，目标目录使用原始文件。两边都重新生成副本和索引。使用 Node 24 gzip 9，地图名用 World 编号，保留小地图 WebP。仅模拟下载和还原，未运行改动过的模型或表格。

| S6 预下载场景 | 响应体字节 | 请求数 |
| --- | ---: | ---: |
| 默认冷下载 | 4,438,786 | 41 |
| 同样资源从第 100 轮缓存迁移，仅取主清单和分组校验表 | 5,410 | 5 |
| 两处修改，服务器忽略 Range | 229,943 | 5 |
| 两处修改，服务器支持 Range | 98,871 | 5 |
| 更新后再次检查，主清单按完整响应计 | 2,482 | 1 |

分段比仅按文件更新少传 131,072 字节，减少 57.00%。大文件只取了 93,992 字节，另有 925 字节的中文表副本和 3,954 字节的清单。校验信息让首次下载比第 100 轮同一批样本增加 3,270 字节。统计包含主清单，未计 HTTP 头、压缩探测和缓存协商。

发布测试另含 0.97d 的 3 张 World1 贴图、生成的缓存及两版清单。76 个文件的完整 `.mu` 包为 7,468,406 字节，两处修改的增量包为 97,734 字节。解包后全部文件与目标目录一致。这些数字只代表上述受控样本，实际更新量取决于所选资源、变化位置和服务器响应。

## 压缩静态发布目录

构建完成后，可在仓库根目录用 Python 3.10+ 将静态目录打成单个 `.mu` 包。使用同一份 `release.py` 解包后再托管还原的目录。输出包与解包目录都需使用尚不存在的路径，包应放在输入目录外。只打包有权分发的资源。

```bash
(cd runtime/client && bun run build)
python3 release.py pack runtime/client/dist client.mu
python3 release.py unpack client.mu restored-dist
```

工具按内容去重。若现有 `.gz` 解压后与原件完全相同，仅存原始 gzip 数据和还原规则。OZJ 去掉 24 字节头、OZT 去掉 4 字节头后与 JPG 或 TGA 完全匹配时也可复用。还原时逐文件校验 SHA-256。保留相对路径、空目录和文件内容，不保留时间戳或权限。拒绝符号链接及特殊文件，目录总大小上限 16 GiB。解包后磁盘占用与原目录相同。

第 99 轮样本含 948 个 GLB（Player 420 个、Object1 115 个、Item 413 个）、World1 的 11 对包头图片和对应 JPG/TGA，以及用 Node 24 gzip 9 为 GLB 和 OZT 生成的 949 个副本。共 1,919 个文件，原始目录 54,890,946 字节。普通 ZIP（Python DEFLATE 9）为 27,677,826 字节，去重包为 13,578,564 字节，比 ZIP 小 50.94%。解包后逐文件比对一致。该样本不含额外的可选缓存或其余游戏文件，不能据此推算整包节省比例。

## 只下载代码

做代码审查或类型检查时，在 MuNew 根目录执行以下命令即可跳过大资源。以后直接运行 `python3 prepare.py` 可以补齐资源，无需重新克隆 MuNew。

```bash
python3 prepare.py --source-only
cd runtime/client
bun install
bun run tsc
```

仅源码模式不具备进图条件，依赖资源文件的测试也可能失败。对已经下载资源的目录使用该参数会保留现有资源。

### 第 95 轮回归检查

本轮修复了场景销毁后仍收到输入、特效纹理跨场景复用、切图失败后 GPU 资源未释放，以及着色器编译失败和设备恢复后光影缺失的问题。自动选型缓存中的 WebGL 无法启动时会尝试可用的 WebGPU。升级会检查本地暂存的更改及目标路径，遇到冲突时先保存自己的修改。

在仓库根目录运行以下命令。仅源码模式会保留上游 Basis 解码器以验证 KTX2。完整资源校验需要在有权使用的本地资源环境执行。

```bash
python3 -B -m unittest discover -s tests
node --test tools/*.test.mjs
python3 prepare.py --source-only
cd runtime/client
bun install
bun run tsc
APP_ENV=prod bunx vite build
bunx vitest run
```

未下载资源时，地图文件名、模型、表情、文本和物品表等用例可能报缺失。可用上文的目标设备复测步骤核对真实地图帧率。本次对比中的合成场景只用于隔离光束渲染和 GPU 排队等待开销。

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

用 Git 克隆的工作区可在仓库根目录执行 `git pull --ff-only`，再运行 `python3 prepare.py`。新增模块和原有覆盖文件在 `client/src`，本轮对上游已有文件的局部修改在 `client/upstream.diff`。准备脚本从固定提交还原这些文件，再同步到 `runtime/client/`。构建工具位于 `client/tools/`，构建命令、下载清单和服务工作线程的上游改动同样由补丁维护。若脚本提示运行目录有本地修改，先保存或合并这些修改再继续。运行目录、依赖和编译结果都已忽略。

## 服务端

联网时可使用 [MUnique/OpenMU](https://github.com/MUnique/OpenMU/tree/2662dc2de0c9bcbd1e17b0a71a7d235a0a252fc3)。本项目未改动服务端，参考版本为 [2662dc2](https://github.com/MUnique/OpenMU/commit/2662dc2de0c9bcbd1e17b0a71a7d235a0a252fc3)。如需部署，请参阅该版本的 [Docker 本地部署说明](https://github.com/MUnique/OpenMU/blob/2662dc2de0c9bcbd1e17b0a71a7d235a0a252fc3/deploy/all-in-one/README.md)。
