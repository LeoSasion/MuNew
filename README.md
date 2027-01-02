# MuNew

基于 [OpenMu-Client-Babylon](https://github.com/Ignies/OpenMu-Client-Babylon/tree/41147b8171fae04825eb6ad59b0b6a973cf928f3) 的浏览器客户端优化版，默认使用 Season 6 Episode 3。仓库保存改动过的[客户端源码、样式和测试](client/src)、黑炎套装的自制 WebP 贴图、准备脚本及说明。客户端基础代码和其余运行资源在本地按需下载，服务端独立获取。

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

**编辑资源前**　请先阅读[模型和贴图的独立编辑](docs/asset-editing.md)，建立基线并核对依赖。

### 离线试穿龙炎套装

运行 `python3 prepare.py` 并启动开发服务器后，在 Season 6 打开[龙炎 +0](http://localhost:5173/offline?dragonFlame=0) 或[龙炎 +11](http://localhost:5173/offline?dragonFlame=11)。`dragonFlame` 接受 0 到 15 的整数，默认使用剑士。建议先在材质「角色」、细节 6 下看头角、胸甲和小腿金色折脊，再切到「经典」检查底色。

[龙炎资源](client/dragon-flame)包含五个 Male22 模型和 14 张贴图。五张 `_mr35.png` 已将原图蓝通道按 `Math.round(B * 0.35)` 缩放，绿通道粗糙度保持原值。准备和渲染时无需再次缩放。手套和护腿共用一张纯黑自发光图。按[装备 PBR 验收流程](docs/equipment-pbr.md)核对胸甲时，金属粗糙度采样器应绑定 `pbr_munew-dragon-flame/mudragon22armorv1_mr35.png`。

### 离线试穿黑炎套装

主线已包含黑炎 8 秒循环版。拉取更新后运行 `python3 prepare.py --isolate-assets`，启动开发服务器并完整刷新页面。装备强化保留原有的整件光效和独立计时。

在 Season 6 下打开[全套 +0](http://localhost:5173/offline?darkSoul=0)。按 **O → 画面**，物品特效选「两者」或「增强」，材质选「角色」或「增强」，细节先设为 6。转到正背面和斜侧，检查以下位置。

- 头盔的鹰眼收在眉甲下方的凹槽中。瞳芯在亮黄和暗红之间变化，下缘只保留金属折边。角色本人的眼睛沿用原贴图。
- 黑炎每 8 秒循环一次，胸前在一个周期内发出三道向外扩散的脉冲。固定镜头，先看胸口由亮黄转暗红，再看肩部和腹部的分支依次亮起。左右共用 UV 的部件也应有不同亮度。前后肩甲的分支在黑色甲片内折转，直至尖端消失。背部七节骨缝分别发光。
- 黑炎头盔和胸甲同时穿戴时，穿戴副本会隐藏遮住背甲的长发片。换下胸甲时恢复。只穿头盔时保留原发片。
- 护裆兽眼与下方两道窄槽发光。披风两角沿用 A9 的弱发光遮罩，金属高光随视角变化。中央龙纹和下摆中间的亮芯随波峰起伏。正面露出的内侧和背面共用同一套 UV，龙纹与下摆之间留有暗色布面。

[脉冲着色器](client/src/common/lavaPulse.ts) 在胸骨局部坐标内计算传播距离。胸甲中心位于骨骼 18 的局部点 `(0.095, 0.17, 0)`，衣甲各处用同一游戏时钟。内缩后的发光贴图限定亮芯范围，空间噪声控制波峰的弯折、速度差和局部热度。调整循环时长只需改 `pulseSeconds`。验收循环时固定角色姿态和环境光，比较相隔一个周期的发光层。角色移动或佩戴其他强化特效时，整幅画面会随场景变化。

用[仅关闭法线](http://localhost:5173/offline?darkSoul=0&lavaNormal=0)、[关闭黑炎替换](http://localhost:5173/offline?darkSoul=0&lava=0)、[全套 +11](http://localhost:5173/offline?darkSoul=11) 和[全套 +13](http://localhost:5173/offline?darkSoul=13) 分别检查细节、原装备和强化光晕。开发参数 `darkSoul` 接受 0 到 15 的整数。经典材质跳过法线和金属粗糙度。关闭物品特效时保留底色。

#### 贴图接入

[穿戴逻辑](client/src/common/darkSoulGear.ts) 同时匹配模型路径和底色标签。头、胸、手、腿、靴五件装备使用六组贴图，披风属于腿甲。未修改原 GLB、骨骼、共享底色或图标。修改[客户端贴图](client/src/common/munew-dark-soul/)后重新准备资源。发光和流向贴图由下方脚本生成。

按[装备 PBR 规范](docs/equipment-pbr.md)使用独立底色标签，例如 `munew-dark-soul-armor.webp`。六张底色和六张流向图由 Vite 打包。资源准备时会把[六项清单](client/src/common/munew-dark-soul/manifest.json)合并进 `runtime/client/Data/PBR/manifest.json`，保留其他条目，同名冲突时停止。18 张数据贴图写入相邻的 `munew-dark-soul/` 目录。自定义数据地址也需发布这份清单和目录。

| 贴图后缀 | 用途 | 宽、高相对底色 |
| --- | --- | --- |
| `.webp` | sRGB 底色 | 原尺寸 |
| `-emit.webp` | 内缩后的线性 RGB 自发光，黑色不发光 | 头盔原尺寸，其他 1/2 |
| `-flow.webp` | 左半为流向与传播距离，右半为裂口剖面 | 自发光图的两倍宽，等高 |
| `-normal.webp` | 线性切线空间法线，缩放后归一化 | 披风 1/4，其他 1/2 |
| `-mr.webp` | R 固定 255，G 粗糙度，B 金属度 | 披风 1/8，其他 1/4 |

所有贴图使用 `invertY=false`。运行 `muMat()` 核对档位。等资源加载后检查装备绑定，`bumpSampler` 和 `reflectivitySampler` 应分别指向 `pbr_munew-dark-soul/armor-normal.webp` 和 `pbr_munew-dark-soul/armor-mr.webp`。生成的亮芯图由 `shiny2Sampler` 采样。PBR 模式下，黑炎复用 `muEmissiveSampler` 采样流向图，跳过普通的自发光叠加。经典模式和流向图未就绪时沿用原胸骨脉冲。黑炎的熔岩由装备材质绘制，GlowLayer 跳过这张亮芯图，以免在外壳上重复叠加一层平面发光。装备强化光效仍独立处理。

裂隙的原始遮罩保存在 [tools/dark-soul-source/](tools/dark-soul-source/)。修改这些遮罩或模型后，在仓库根目录运行 `python tools/bake_flow.py /path/to/public/game-assets/Player`，需要 NumPy、SciPy 和 Pillow。脚本在站立姿势下把胸口距离投影到装备 UV，根据发光强度计算沿纹路传播的最短路径，再用局部纹路方向修正流向。分离的 UV 岛各自用胸口距离接续，重叠的 UV 共享静态流向。着色器用实时胸骨距离修正偏移，让两层噪波沿纹路交替滚动。脚本从同一份原稿向外扩出槽口、向内收紧亮芯，分别写入 `-flow.webp` 右半图和 `-emit.webp`。重复运行不会继续缩小亮芯。用 `python -m unittest discover -s tests -p test_lava_masks.py` 检查成品贴图，所有非零发光纹素必须位于槽口内至少一个纹素处。

#### 黑炎裂隙的深度

[近景着色器](client/src/common/lavaRelief.ts) 使用 PBR 视差遮蔽。沿用客户端的长度换算，1 厘米等于 0.01 个场景单位。深度指从外表面沿法线到熔岩池底的距离。原模型没有封闭的内衬，表中数值是材质设计值。模型轮廓、碰撞和投影保持原样。

| 构件 | 设计深度 | 依据 |
| --- | --- | --- |
| 胸前主槽 | 最深 5 cm | 胸骨到胸口基准面为 17 cm，中央预留 12 cm。内衬沿胸甲隆起起伏，主槽下部保持深度，接近腰部活动甲时收浅 |
| 肩甲 | 1–4.2 cm | 根部厚，外侧尖端和活动甲片薄 |
| 护臂、护腕 | 1–2.4 cm | 前臂中段较厚，腕肘附近收浅 |
| 胫甲、膝盖、靴 | 1–3.25 cm | 膝盖凸起处较厚，踝部和鞋头较薄 |
| 头盔、腿甲 | 分别最深 2.2、2.5 cm | 面甲眼槽和髋关节周围保留活动空间 |
| 披风 | 扣件最深 1.35 cm | 布面只保留原流光 |

[生成脚本](tools/bake_flow.py) 把骨骼归属和站姿下的三维位置投到 UV，用局部纹素的面积估计裂隙宽度，窄处降低池底深度。共用 UV 时取更薄的部件。右半图 R 解码为 `20R − 3` 纹素的有符号距离，G 解码为 `5G` 厘米，0 表示无凹槽。B 标记胸甲镜像轴。胸甲两半图的 A 分别保存横纵方向的投影比例，乘以 8 得到纹素数每厘米。

着色器沿视线自适应采样，最多 24 步，取首次遇到内壁或池底的位置。胸甲左右使用同一投影面，采样跨过中轴时镜像折返。近处只有视线抵达池底时才显示亮芯。硬质槽口的倒角不叠加镜面高光，倒角主体最多透出 0.2% 的底层材质颜色。内壁保留暗色层次和熔岩的微弱漫反射，外围金饰沿用原有材质。远处淡出视差，仍用最高分辨率的槽口距离裁掉外壳上的光，防止低分辨率贴图采样越界。验收时从正面向左右转 30–40 度，观察近侧边缘遮住亮芯，确认胸前没有沿中线出现的暗缝。

全套 30 张 WebP 共 1,182,810 字节。按 RGBA8 加各级 mip 估算，全部加载约 17.73 MiB，流向与剖面合图约 5.07 MiB。同场景共用，合图按需加载，复用已有的采样器和绘制通道。

## 当前进度与使用指南

[R261 至 R265](docs/r261-r265.md) 修复切图超时误报和复活后残留移动目标。草地按实际格数直接写入最终缓冲，保留密度与画面。记录包含对照数据、离线测试命令和实机复核范围。

[R216 至 R260](docs/r216-r260.md) 基于 R215（`912041a`），保留固定版客户端与现有资源体系，按需吸收联网、渲染、拾取、跨图回收和动画改进，补齐草地及装备对应的箭体。账号簿只记录名称，读取旧记录时会移除已存密码。测试范围、画面对照条件及回退开关见本轮记录。

[R201 至 R215](docs/r201-r215.md) 从已验收的 R200（`a4c883f`）继续，修复预下载估算和索引失败处理，精简技能拖尾、火烟着色器、图片匹配与分包读取。记录包含固定场景画面对照和实机复核步骤。

| 任务 | 入口 |
| --- | --- |
| 核对模型、框架、玩法与服务端的来源 | [上游差异溯源](docs/upstream-provenance.md) |
| 准备可选缓存、逐项开关 | [模型、地形和装备](docs/cache-options.md) |
| 修改资源、检查动态引用、分离共用图片 | [独立编辑](docs/asset-editing.md) |
| 接入装备法线、金属粗糙度和自发光，核对游戏内材质 | [装备 PBR 贴图接入与验收](docs/equipment-pbr.md) |
| 选择预下载档位、安装版本和语言、打包分发 | [预下载和发布](docs/delivery.md) |
| 核对地形光照、场景加载、职业技能、移动落点与发布还原 | [第 186 至 200 轮](docs/r186-r200.md) |
| 核对装备还原、地形缓存、技能、常驻光效与模型构建 | [第 171 至 185 轮](docs/r171-r185.md) |
| 核对预下载任务、地图排序、职业技能、战斗轨迹与模型目录 | [第 156 至 170 轮](docs/r156-r170.md) |
| 核对天气、光照、特效回收、缓存上限与编辑保护 | [第 141 至 155 轮](docs/r141-r155.md) |
| 核对高清预下载、切图、拖尾、光照、寻路及分包还原 | [第 124 至 140 轮](docs/r124-r140.md) |
| 回看旧样本、地图分包和差分更新 | [第 100 至 109 轮](docs/rounds-100-109.md) |
| 复查启动请求、场景加载和模型压缩 | [第 110 至 114 轮](docs/rounds-110-114.md) |
| 核对早期修复和未启用的实验 | [回归与实验](docs/experiments.md) |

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

末尾数字对应经典 0、增强 1、最高 2。脚本轮换 WebGL、WebGPU、WebGPU 加两项计算着色器，各测三次。每次启动独立的 Chrome，在离线人物就绪后预热至少 3 秒，等到世界画面就绪，再采样 10 秒。请保持浏览器前台。原始帧间隔、P95、P99、超过 50 毫秒的帧数、实际后端和截图写入 `work/render-*/`。遇到后端回退、检测到软件渲染、计算路径未执行或采样异常时，记录会标为无效。有效标记只表明采样条件满足，仍需核对显卡、画面和各项指标。

有两个本地版本时，可把旧版地址作为第三个参数。下例中 4173 为新版，4174 为旧版。对照模式交错运行四轮 WebGL 和 WebGPU，关闭实验计算选项。每次人物就绪后预热至少 4.7 秒，等到世界画面就绪，固定机位记录 10 秒，再旋转及拉远镜头 6 秒。结果中的 `sweep` 保存移动机位数据。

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

- `public/game-assets/Player/player-v1.rig` 存放原始浮点关键帧。脚本只为经过校验的角色文件生成缓存。第 97 轮复用字节相同的时间轴和动画轨道，第 104 轮进一步复用相同的关键帧片段，保持原浮点值和 v1 格式。准备时分别压缩原布局和可缩小的去重布局，保留较小的结果。离线生成会额外耗时。替换模型后请重新运行准备脚本。
- `public/munew-sprites/` 保存界面和小地图的无损缓存。仅当 WebP 比 PNG 更小且解码后每个像素的 RGBA 都完全相同时才采用 WebP。缺少编码器时保留 PNG。小图会比较可用的真彩 PNG、索引 PNG 和自适应过滤 PNG，保留更小的无损结果。相同源内容跨路径只转换一次。切换到自定义 Data URL 或其他版本时直接使用对应的原文件。
- 这两处都在 `runtime/client/` 下。第 95 轮 S6 的界面缓存约占 23.1 MiB，纯 PNG 约占 34.7 MiB。缓存和游戏资源都不提交。若更新了本地资源，重新运行准备脚本后刷新页面。手动部署时要同步更新缓存目录和索引。直接删除两个缓存也能运行。

抽测 81 张小型 S6 界面图，缓存文件大小逐张求和，从 119,476 降至 114,605 字节，解码后的 RGBA 逐像素一致。该样本不代表整套界面资源。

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

## 回归检查

在仓库根目录用 Python 3.10+ 和 Node.js 22.18+ 运行离线测试。完整客户端检查、受控缓存复测和连续切图的命令见[本轮记录](docs/r124-r140.md)。

```bash
python3 -B -m unittest discover -s tests
node --test tools/*.test.mjs
```

## 下载来源和文件位置

[准备脚本](prepare.py) 固定使用客户端提交 [41147b8](https://github.com/Ignies/OpenMu-Client-Babylon/commit/41147b8171fae04825eb6ad59b0b6a973cf928f3)。首次运行通过 Git 稀疏检出下载所需文件，随后应用 [分组补丁](client/patches) 和 `client/src` 下的改动，并排除三个已经合并的旧 ECS 系统。首次运行默认仅检出 S6 发布需要的 Data 文件。使用 `--full-data` 可补齐原始转换输入。默认不下载背景音乐目录和 MIDI 文件。请仅使用有权使用的资源。

| 本地目录 | 用途 |
| --- | --- |
| `client/src/` | MuNew 维护的源码，包括光照、ECS 调度、技能、材质、对象池和测试 |
| `runtime/client/Data/` | S6 小地图、语言表和客户端数据 |
| `runtime/client/public/game-assets/` | 浏览器使用的模型、贴图和特效 |
| `runtime/client/public/js/` | 模型和纹理解码器 |
| `runtime/client/Data-v097d/`、`runtime/client/public/game-assets-v097d/` | 0.97d 的配套数据 |

若页面停留在资源加载阶段，先确认已在仓库根目录执行不带参数的 `python3 prepare.py`，再检查 `runtime/client/public/game-assets/World1/EncTerrain1.map` 和 `runtime/client/public/game-assets/Player/Angel.glb` 是否存在。应从 `runtime/client` 启动 Vite。

## 更新和开发

用 Git 克隆的工作区可在仓库根目录执行 `git pull --ff-only`，再运行 `python3 prepare.py`。新增模块和原有覆盖文件在 `client/src`，本轮对上游已有文件的局部修改在 [分组补丁](client/patches)。准备脚本从固定提交还原这些文件，再同步到 `runtime/client/`。构建工具位于 `client/tools/`，构建命令、下载清单和服务工作线程的上游改动同样由补丁维护。若脚本提示运行目录有本地修改，先保存或合并这些修改再继续。运行目录、依赖和编译结果都已忽略。

## 服务端

联网时可使用 [MUnique/OpenMU](https://github.com/MUnique/OpenMU/tree/2662dc2de0c9bcbd1e17b0a71a7d235a0a252fc3)。本项目未改动服务端，参考版本为 [2662dc2](https://github.com/MUnique/OpenMU/commit/2662dc2de0c9bcbd1e17b0a71a7d235a0a252fc3)。如需部署，请参阅该版本的 [Docker 本地部署说明](https://github.com/MUnique/OpenMU/blob/2662dc2de0c9bcbd1e17b0a71a7d235a0a252fc3/deploy/all-in-one/README.md)。
