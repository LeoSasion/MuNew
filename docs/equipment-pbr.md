# 装备 PBR 贴图接入与验收

[返回使用说明](../README.md) · [模型和贴图的独立编辑](asset-editing.md)

适用于 MuNew 场景中穿在角色身上的装备。**底色跟随模型加载，手工法线、金属粗糙度和自发光通过 `Data/PBR/manifest.json` 接入。** 只在 GLB 里挂上 `normalTexture`，无法保证游戏使用这张图。加载器提取底色后会替换原材质，装备着色器再按底色查找配套贴图。

## 先确认受光条件

场景初始化时建立半球光和方向光，还可按画质使用局部点光源。普通护甲无需单独挂灯。即使灯光固定，法线改变表面朝向也会影响明暗和高光。光线接近均匀时，差异可能很小。

| 游戏设置 | 对普通受光装备的影响 |
| --- | --- |
| 材质 · 经典（0） | 使用标准材质，保留模型顶点法线，跳过装备 PBR 贴图。底色本身要能交代甲片层次。 |
| 材质 · 角色（1）或增强（2） | 使用 PBR 材质。角色与穿戴装备属于角色档的覆盖范围。加色光片和指定为平光的界面模型另走标准材质。 |
| 细节（0–9） | 强度为档位除以 9，同时影响凹凸、金属度、高光和附加自发光。设为 0 会同时将这些强度置零。 |

“光照”与“材质”是两个独立选项。当前初始值为光照 1、材质 1、细节 6，已有用户设置可能不同。可通过进图后控制台 `muMat()` 的 `option` 和 `pbrMaterials` 核对实际状态。

## 接入手工贴图

1. 按[资源编辑流程](asset-editing.md)建立基线。默认 S6 在 `runtime/client/Data/PBR/` 放置清单和图片。切换版本或自定义数据地址时，核对当前 `resolveDataUrl('PBR/manifest.json')` 的实际请求。
2. 在准备后的 `runtime/client/src/common/pbrMaps.ts` 的 `build()` 处检查 `textureSourceName(texture)`。它优先使用贴图包记住的原始标签，再取内部标签或纹理名，最后只保留路径末段。**大小写和已有扩展名都保留。** 例如 `Player/upper22` 对应 `upper22`，`Player/upper22.png` 对应 `upper22.png`。不要用模型名做键。
3. 将条目合并进现有清单。下例假设实际键是 `upper22`，三个文件名均相对于 `PBR/`。

```json
{
  "upper22": {
    "normal": "upper22_n.png",
    "metallicRoughness": "upper22_mr.png",
    "emissive": "upper22_e.png"
  }
}
```

同名键会跨目录命中。多个部件共用底色时先核对 UV 和使用者。若改用独立图集，给底色设置唯一源标签并重新确认键名，避免不同装备都叫 `Diffuse`。每张独立底色各登记一项。

清单缺失、解析失败或键未命中时，客户端会尝试从底色自动推导。条目缺任一字段也会触发推导，成功后手工图优先，未指定的通道使用推导结果。推导失败时整组可能退回占位图。已填字段指向的文件加载失败时，不能依赖自动补图。需要明确关闭自发光时可指定纯黑图。

## 贴图约定

| 数据 | 制作与读取 |
| --- | --- |
| 底色 | 颜色图按 sRGB 制作，GLB 中保留底色纹理，保留透明裁切和必要的烘焙层次。以经典档检查暗部可读性，避免把强方向高光重复画入底色。 |
| `normal` | RGB 切线空间法线，线性数据。平面参考色为 `(128, 128, 255)`。用折脊、镶边和叠甲表现起伏，纯分色线可保持平坦。 |
| `metallicRoughness` | 线性数据。G 为粗糙度，越亮越粗糙。B 为金属度，越亮越偏金属。R 和 A 建议填 255。当前装备材质没有把 R 接作 AO。 |
| `emissive` | 此客户端按线性 RGB 读取，黑色无贡献。仅给需要发光的区域留值，金色包边的反射交由材质处理。 |

三张手工图使用 `gammaSpace = false`、`invertY = false`。按底色的同一套 UV、裁切和朝向导出。独立 2K 图集与原版分件 UV 不能混用。改动 UV 后重烘焙并检查切线、镜像岛和接缝。

**图片上下翻转与法线绿通道反向是两件事。** 当前自动推导使用图像行向下的高度差，法线 XY 与 `(-dx, -dy)` 同向。用已知凸起的甲片检查手工图，在同一光位下对照原图与仅反转 G 的版本。只在确认 Y 方向相反时执行一次 `G = 255 - G`，不要凭 WebGL 或 WebGPU 的名称选择版本。

## 游戏内验收

1. 按资源编辑流程重新准备资源。清单和贴图结果有缓存，换图后完整刷新页面。检查网络请求返回的清单内容与图片，发布时确认目标数据目录也包含这些文件。
2. 进入实际地图穿上装备，选“角色”或“增强”，细节设为非零。运行 `muMat()` 核对档位、`detailStrength` 和 `bumpLevel`。它能显示材质状态，无法单独证明某张手工图已命中。
3. 在装备材质绑定 `bumpSampler` 处检查目标网格。等异步加载完成后，手工图名称为 `pbr_<清单中的文件名>`（本例为 `pbr_upper22_n.png`），推导图为 `pbr_n_<源名称>`，占位图为 `pbr_flatNormal`。同时核对 `reflectivitySampler` 和 `muEmissiveSampler`。
4. 单测法线时，固定模型、底色、金属粗糙度、自发光、细节档位、相机和光照，只把 `normal` 在平面图与手工图之间切换。删掉字段可能会启用自动法线。对照近景与游戏常用俯视距离，再用经典档检查底色。记录地图、材质与光照档位、细节值和实机截图。涉及着色器改动时分别复核 WebGL 与 WebGPU。Blender 等离线预览单独标注。

## 维护依据

升级时对照 [prepare.py](../prepare.py) 的固定版本、[材质补丁](../client/patches/common.diff)和[渲染补丁](../client/patches/render.diff)。下列链接固定到当前上游版本。

- [场景灯光](https://github.com/Ignies/OpenMu-Client-Babylon/blob/41147b8171fae04825eb6ad59b0b6a973cf928f3/src/lighting/keyRig.ts#L30-L82) · [默认选项](https://github.com/Ignies/OpenMu-Client-Babylon/blob/41147b8171fae04825eb6ad59b0b6a973cf928f3/src/common/gameOptions.ts#L517-L520) · [材质档位](https://github.com/Ignies/OpenMu-Client-Babylon/blob/41147b8171fae04825eb6ad59b0b6a973cf928f3/src/common/materialQuality.ts#L24-L110)
- [模型材质替换](https://github.com/Ignies/OpenMu-Client-Babylon/blob/41147b8171fae04825eb6ad59b0b6a973cf928f3/src/common/modelLoader.ts#L496-L556) · [装备采样与绑定](https://github.com/Ignies/OpenMu-Client-Babylon/blob/41147b8171fae04825eb6ad59b0b6a973cf928f3/src/common/itemMaterial.ts#L1333-L1453) · [清单与缓存](https://github.com/Ignies/OpenMu-Client-Babylon/blob/41147b8171fae04825eb6ad59b0b6a973cf928f3/src/common/pbrMaps.ts#L345-L480)
- [自动推导](https://github.com/Ignies/OpenMu-Client-Babylon/blob/41147b8171fae04825eb6ad59b0b6a973cf928f3/src/common/pbrDerive.ts#L111-L175) · [材质诊断](https://github.com/Ignies/OpenMu-Client-Babylon/blob/41147b8171fae04825eb6ad59b0b6a973cf928f3/src/scenes/materialDebug.ts#L22-L77) · [发布复制规则](https://github.com/Ignies/OpenMu-Client-Babylon/blob/41147b8171fae04825eb6ad59b0b6a973cf928f3/tools/copyData.ts#L51-L52)
