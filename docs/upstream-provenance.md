# 上游差异溯源：模型、框架与玩法

核对日期为 2027-01-02。本文追踪 Ignies 的浏览器客户端从哪里来、改了什么。范围限于上游公开仓库及提交记录，未比较 MuNew 的本地改动。

**结论**　Ignies 从 afrokick 的网页客户端继续开发，按 MuMain 同源的 C++ 客户端移植操作和表现，使用经典 MU 资源，并接入 OpenMU 的服务端、协议和数据。排查问题时应把模型文件、客户端行为和服务端判定分别核对。

## 先选对版本

| 版本 | 用途 |
| --- | --- |
| [Ignies 41147b8](https://github.com/Ignies/OpenMu-Client-Babylon/blob/41147b8171fae04825eb6ad59b0b6a973cf928f3/README.md) | [MuNew 文档固定的客户端基线](https://github.com/LeoSasion/MuNew/blob/964088e59c8e1ce3953e4c1f6beb36388bad4c25/README.md)。下文未特别标注的客户端链接均指向此提交。 |
| [Ignies 39bced3](https://github.com/Ignies/OpenMu-Client-Babylon/blob/39bced3e44f2c1232501c71abf0b18d318d390ad/docs/file_tree.md) | 较新的上游对照。目录已调整，不能直接套用路径或假定功能已同步。 |
| [OpenMU 2662dc2](https://github.com/MUnique/OpenMU/tree/2662dc2de0c9bcbd1e17b0a71a7d235a0a252fc3) | MuNew 文档列出的独立服务端参考版本。实际联调还需记录运行中的版本、插件及配置。 |

## 框架与资源从哪里来

- **网页客户端**　[afrokick/muonlinejs](https://github.com/afrokick/muonlinejs) 已提供 TypeScript、Babylon.js 和 Bun 的 WebSocket 到 TCP 代理。[上游致谢](https://github.com/Ignies/OpenMu-Client-Babylon/blob/41147b8171fae04825eb6ad59b0b6a973cf928f3/README.md#thanks) 记录了经 Ignies/muonlinejs 继续开发、再独立建仓的过程。Ignies 改用经典 MU 界面和原版模型数据，移植了更多客户端行为。固定版可查 [React、MobX 和 Babylon.js 依赖](https://github.com/Ignies/OpenMu-Client-Babylon/blob/41147b8171fae04825eb6ad59b0b6a973cf928f3/package.json)、[ECS 系统装配](https://github.com/Ignies/OpenMu-Client-Babylon/blob/41147b8171fae04825eb6ad59b0b6a973cf928f3/src/ecs/createWorld.ts)和[版本选择](https://github.com/Ignies/OpenMu-Client-Babylon/blob/41147b8171fae04825eb6ad59b0b6a973cf928f3/versions/registry.ts)。S6EP3 和 0.97d 均有入口，覆盖程度不同。
- **C++ 行为**　Ignies 点名参考 [Munormae/MuOnlineClient](https://github.com/Munormae/MuOnlineClient)。它和 [MuMain](https://github.com/Mutizens/MuMain) 均追溯到 Season 5.2 源码，且两库都有同一个提交 [79b1d6a（Munormae）](https://github.com/Munormae/MuOnlineClient/commit/79b1d6ae1070513402b3cb0e3af6fc85e5b76583) 和 [79b1d6a（MuMain）](https://github.com/Mutizens/MuMain/commit/79b1d6ae1070513402b3cb0e3af6fc85e5b76583)。这能证明共同历史，无法据此确定每段移植使用的 C++ 版本。
- **模型与贴图**　[转换工具](https://github.com/Ignies/OpenMu-Client-Babylon/blob/41147b8171fae04825eb6ad59b0b6a973cf928f3/tools/bmdToGlb.ts) 解析 Data 中的 BMD 模型和骨骼动画，解析工作参考 [xulek 的查看器](https://github.com/xulek/muonline-bmd-viewer)。工具匹配 OZJ、OZT 等贴图并输出 GLB。README 强调原生 BMD 解析，实际资源链也包含转换后的 GLB。上游曾修复[输出路径大小写](https://github.com/Ignies/OpenMu-Client-Babylon/commit/ccacc16f2a55fb0c60d87f1a67eacdd8e4675006)和[坐骑跨目录找贴图](https://github.com/Ignies/OpenMu-Client-Babylon/commit/34d403370f3f8a636fb15e46a8cba64acac4a733)。目前无法将全部二进制资源归到某一个 MuMain 发布包。

## 从具体差异定位来源

| 现象 | 上游实现与证据 | 优先核对 |
| --- | --- | --- |
| 有模型却无法显示或穿戴 | [5a4b376](https://github.com/Ignies/OpenMu-Client-Babylon/commit/5a4b37625f391a02fccaa7ef5c6ee1606ba44169) 从 MuMain 的 `data-ae25b665b4ba545e` 补入 19 行装备定义，涵盖格斗家套装、披风和大天使武器。模型和图标此前已存在，穿戴需求另按服务端校正。 | [装备回归测试](https://github.com/Ignies/OpenMu-Client-Babylon/blob/41147b8171fae04825eb6ad59b0b6a973cf928f3/src/common/portedItems.test.ts)里的组号、编号、模型路径，再核对服务端要求。 |
| 披风位置或翅膀发光异常 | [翅膀实现](https://github.com/Ignies/OpenMu-Client-Babylon/blob/41147b8171fae04825eb6ad59b0b6a973cf928f3/src/common/wings.ts) 按 C++ 的 ZzzCharacter.cpp 和 ZzzObject.cpp 实现挂点和分层绘制。 | 区分模型骨骼、挂点选择、材质绘制。 |
| 普攻距离或施法时机异常 | [普攻系统](https://github.com/Ignies/OpenMu-Client-Babylon/blob/41147b8171fae04825eb6ad59b0b6a973cf928f3/src/ecs/systems/attackSystem.ts) 引用 ZzzInterface.cpp 第 3283–3356 行，[施法系统](https://github.com/Ignies/OpenMu-Client-Babylon/blob/41147b8171fae04825eb6ad59b0b6a973cf928f3/src/ecs/systems/skillCastSystem.ts) 引用第 6703–7130 行和各职业逻辑。 | 逐项比对输入、目标、动作帧和发包时间，另查服务端是否接受请求。 |
| 技能编号、职业限制或伤害不符 | [技能表](https://github.com/Ignies/OpenMu-Client-Babylon/blob/41147b8171fae04825eb6ad59b0b6a973cf928f3/src/common/skillsDatabase.ts) 根据 OpenMU 的 VersionSeasonSix/SkillsInitializer.cs 生成。动画和施法表现由客户端实现。 | 先对齐协议编号和实际服务器配置。伤害结算查服务端，显示时机查客户端。 |
| NPC 或物品包解析错位 | [生成器](https://github.com/Ignies/OpenMu-Client-Babylon/blob/41147b8171fae04825eb6ad59b0b6a973cf928f3/src/common/packets/generate.ts) 将 OpenMU 系 XML 转成 TypeScript。较新版的[协议说明](https://github.com/Ignies/OpenMu-Client-Babylon/blob/39bced3e44f2c1232501c71abf0b18d318d390ad/versions/shared/packets/readme.md)还记录了 NPC 效果列表的可变长度修正。 | 比较当前版本的 XML、生成类和服务端包结构，避免直接修改生成文件。 |

## 较新版上游的扩展边界

在 `39bced3` 中，[OpenMU 集成说明](https://github.com/Ignies/OpenMu-Client-Babylon/blob/39bced3e44f2c1232501c71abf0b18d318d390ad/openmu/readme.md)记录了在官方镜像上加载插件 DLL 的方案，扩展市场托管、令牌登录和模块通信。[目录说明](https://github.com/Ignies/OpenMu-Client-Babylon/blob/39bced3e44f2c1232501c71abf0b18d318d390ad/docs/file_tree.md)另列注册、商城、市场与运维服务。部署时应逐项确认，不能把这些扩展当作标准 OpenMU 自带玩法。

[表现增强清单](https://github.com/Ignies/OpenMu-Client-Babylon/blob/39bced3e44f2c1232501c71abf0b18d318d390ad/versions/shared/improvements/readme.md)区分 Classic 与增强选项，例如其他玩家的动作速度、登录场景灯光和火把声音。复核经典表现时记录画质档位与独立开关，避免把主动增强误判为移植偏差。

## 后续如何记录差异

每条记录保留客户端提交、游戏版本、服务端提交与配置、资源路径或对象编号、原始出处、复现步骤和验证结果。C++ 行号取自上游注释，换版本时按函数名重新定位。未经文件比对的资源来源标为待核实。

编辑资源前另见[模型和贴图的独立编辑](asset-editing.md)与[装备 PBR 贴图接入与验收](equipment-pbr.md)。
