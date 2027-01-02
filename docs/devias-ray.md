# 冰风谷 · RaySynapse 冬景

[公共渲染模块](world-ray.md) · [勇者大陆](lorencia-ray.md)

## 进入地图

从仓库根目录运行 `python3 prepare.py`，在 `runtime/client` 里执行 `bun install` 和 `bun run dev`，打开[离线冰风谷](http://127.0.0.1:5173/offline?map=devias)。开发环境可以用[原画面入口](http://127.0.0.1:5173/offline?map=devias&ray=legacy)检查场景。正式版忽略这个调试参数。

客户端地图编号为 2，地形资源来自 World3。支持硬件 WebGPU 时，连续四帧就绪后开始准备场景，首帧通过检查并完成状态同步后才切换绘制。旧画布的 `data-ray` 变为 `active`，新图层为 `#devias-live`。游戏仍负责角色、相机、拾取和碰撞。切图先恢复原有绘制，再按目标地图准备下一帧。软件适配器、设备不可用或接管失败时保留兼容画面。联网模式暂未接入。

## 材质和光照

- [地表](../client/src/deviasRay/snow.ts)按 World3 的 14 个材质槽混合。压实雪、粉雪和风积雪保留不同粗糙度，石路的积雪按原贴图亮度分布，冰面使用连续世界坐标生成裂隙。室内木板、地毯和铺石不叠加雪纹。同一高度的地块接缝按[顶点位置](../client/src/worldRay/terrainNormals.ts)共享法线，保留原 UV 和地形高度。底色采样和法线生成复用[地形图集](../client/src/worldRay/terrainAtlas.ts)。
- [冬景](../client/src/deviasRay/winter.ts)用冷色天光、低层雾和稀疏风雪表现室外。从[地图物件](../client/src/deviasRay/lamps.ts)读取 20 支蜡烛、5 处壁炉和 4 处营火的位置。火光随时间微动。街边旗帜使用粗糙布面，避免把 `badge_03` 当作金属饰件。
- [窗灯](../client/src/deviasRay/windows.ts)只处理满足尺寸和几何条件的 `light_02` 光片。根据原窗口的朝向生成四格暖光窗和照向街面的灯，保留无法识别的原件。局部泛光限制高亮窗格周围的扩散范围。
- 沿用现有模型、NPC 和贴图资源。材质、灯光和窗格在运行时生成。探针间接光和追踪遮蔽受设备资源限制，需检查 `indirectLight.limited`。

## 同帧对照

开发服务器运行后，在仓库根目录安装取景工具依赖并选择机位。需要本机 Chromium 以及 Dawn 可用的 WebGPU 适配器。可通过 `CHROME_PATH` 指定浏览器。需要 Chromium 使用软件 WebGL 时设置 `MU_SWIFTSHADER=1`。

```bash
npm install --prefix work --no-save playwright-core esbuild sharp webgpu@0.4.0
node tools/devias-check.mjs lane
node tools/devias-check.mjs street
node tools/devias-check.mjs ice
```

[取景工具](../tools/devias-check.mjs)会冻结离线客户端的相机和游戏帧，记录原图、几何、贴图和投影矩阵。关闭浏览器后，由 Dawn 用同一套冬景代码离屏重放。每次在 `work/devias-*` 写出 `original.png`、`winter.png` 和 `capture.json`。另有 `drifts` 机位用于检查雪坡。投影检查要求有可见采样点且最大偏差小于 0.05 像素。离屏重放只验证固定画面，实时接管、传送、技能和帧率需要另测。

验收时从冰风谷传至勇者大陆，返回后再往返一张尚未接入的地图。检查旧图层是否卸载、新画面是否跟随相机，以及回退时客户端是否仍能连续绘制。
