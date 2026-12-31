# 模型和贴图的独立编辑

[返回使用说明](../README.md) · [目标设备复测](../README.md#目标设备复测)

制作装备材质时，另见[装备 PBR 贴图接入与验收](equipment-pbr.md)，核对底色源名称、通道布局和游戏内绑定。

## 第 115 轮 · 独立编辑模型和贴图

第一次修改前，在 MuNew 根目录执行一次 `python3 prepare.py --isolate-assets` 建立资源快照。隔离模式默认开启，旧的可选缓存开关仍按原设置生效。要生成全部 S6 可选缓存，可用下面的命令。

```bash
python3 prepare.py --isolate-assets --shared-models --shared-core --shared-gear --shared-terrain
```

**只编辑源文件。** `game-assets/`、`items/`、`packs/` 从 `runtime/client/public/` 起算，`Data/` 从 `runtime/client/` 起算。下例文件名为示例，请换成本地路径，大小写须一致。将自制源文件另行备份或纳入自己的版本管理，运行目录默认不随 MuNew 提交。

| 操作 | 预期行为 |
| --- | --- |
| 添加、替换或移除一个 GLB | 同一工具版本和构建选项下，其他模型的内容分片和对应地址保持不变。增量构建按源内容复用已校验的模型缓存。 |
| 只改一个模型内嵌的图片 | 修改该模型并重新导出。字节相同的图片可以复用，其他原件保持独立。最后一份引用消失后才清理对应的生成文件。 |
| 只改多个模型共用的外部贴图 | 先用下方命令分离，再编辑新图片。覆盖原图会触发共享变更检查。 |
| 删除或改名 | 先查影响，修改真实使用者的路径和规则后再构建。若模型仍引用旧贴图、缓冲区，或代码仍指向已删除的原件，准备步骤会失败。 |

### 修改一个模型的外部贴图

```bash
python3 assets.py impact game-assets/Item/iron.png
python3 fork_texture.py game-assets/Item/a.glb game-assets/Item/iron.png game-assets/Item/a-iron.png
# 在美术工具中修改新图 a-iron.png，保留 iron.png 原样
python3 assets.py status
python3 assets.py check
python3 prepare.py
(cd runtime/client && bun run build)
```

分离命令在同一资源目录树下新建同扩展名的副本，更新指定 GLB 或 glTF 中所有匹配的图片 URI，保留 GLB 二进制块。目标已存在时停止。只有明确要给所有使用者换图时才用 `python3 prepare.py --allow-shared-change game-assets/Item/iron.png`，放行仅对本次、该路径有效，不能绕过缺件检查。

`impact` 列出直接使用者、直接依赖、删除是否受阻及具有相同内嵌图片的模型。相同内嵌图片不构成文件依赖。`status` 与上次成功准备的快照比较，`check` 检查当前引用。生产构建先执行 `assets.py verify`，检查是否漏跑准备步骤或上次准备中断。快照及增量缓存保存在 `runtime/client/.git/`，不会发给玩家。不要直接编辑 `munew-*`、`dist`、归档或精简托管目录。改完源文件后重新生成这些产物。

### 动态引用和单项例外

[asset-rules.json](../asset-rules.json) 默认三项为空。下例为角色标记一个可查询的 ID，指定一件装备跳过可选缓存，并登记一处运行时才拼出的文件路径。

```json
{
  "ids": { "hero": "game-assets/Player/player.glb" },
  "independent": ["game-assets/Player/HelmClass01.glb"],
  "references": { "shop-preview": ["game-assets/Item/a.glb"] }
}
```

用 `python3 assets.py impact hero` 查询。改名时可保留 ID 并改映射，游戏代码和数据表中的真实路径需同步修改。规则里的目标必须存在。单项例外适用于模型、角色骨架、装备、地形、界面图和高清包精简。草卡共用同一张运行时渐变图，排除其中一张时，该地图改用原始草卡。

### 隔离范围和开销

- 检查覆盖 S6 的 GLB、glTF、外部图片与二进制缓冲区、常用材质格式、地形图、物品图标及两档内置高清包清单。扫描客户端源码中的静态路径。首次准备允许上游代码提到未安装的可选文件。运行时拼接、服务器下发、地图或表格内的编号和跨目录自定义加载逻辑需要在 `references` 中登记。0.97d 和第三方包不在此次检查范围内。
- 模型、装备部件和地形贴图分别选用独立缓存或原件。内容相同时仍可复用。目录清单、预下载计划和整包索引会随成员改变，按组计算的下载方案也可能变化。装备和地形拆包可能增加请求数。模型、贴图均未引入新的有损转换。
- 普通隔离构建保留两档高清包原始 URL。第 121 至 122 轮增加了只在主动预下载时复用相同图片的机制。仅在新版本有独立发布路径、旧版本仍可访问旧文件时，使用 `MU_PRUNE_PACKS=1 bun run build`，以内容摘要生成独立 WebP 地址并去重。未修改图片的地址与使用者数量无关。保留原件的例外路径仍按原路径访问。
- 如需重测前几轮的分组方案，用 `python3 prepare.py --no-isolate-assets`，此时不保证其他成员的包地址稳定。选择会保留，使用 `--isolate-assets` 切回。两种模式都执行引用检查。前几轮表格是各自版本的样本结果。
