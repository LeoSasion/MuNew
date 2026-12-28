# 地形贴图重采样

客户端已包含由 `tiles.rs` 生成的 `tilesWasm.ts`。正常构建无需 Rust，也没有额外的网络请求。在地形 Worker 首次把 128×128 RGBA 贴图放大到 256×256 时，才会编译并实例化这段 Wasm。模块没有导入项，单实例保留 384 KiB 线性内存。每次同步处理一层，结果立即复制到可转移的输出缓冲区。

同尺寸的贴图直接复制。任意其他尺寸、禁用 Wasm、CSP 拦截或 Wasm 运行异常都会使用 TypeScript 路径。无需放宽 CSP。最近邻和双线性两种模式保留原有的周期边界和舍入规则。

## 重建与校验

从 MuNew 根目录执行。为确保生成文件逐字节一致，请使用 Rust 1.101.0 和对应版本的 wasm32 标准库。生成脚本只需要 Python 3 和 rustc。

```sh
rustup toolchain install 1.101.0 --profile minimal --target wasm32-unknown-unknown
rustup run 1.101.0 python3 wasm/build.py --check
```

修改 Rust 后，先运行 `rustup run 1.101.0 python3 wasm/build.py`，再用 `python3 prepare.py` 更新运行目录。不要直接编辑生成文件。

## 验证

准备好客户端和依赖后，使用 Node 24 运行合成测试。这里测量的是贴图打包时间，不包括图片解码、线程通信、GPU 上传或整张地图的加载时间。

```sh
node wasm/bench.mjs
cd runtime/client
node node_modules/vitest/vitest.mjs run src/common/terrain/tilePack.test.ts
```

基准按固定种子构造 6 张 128×128 和 3 张 256×256 的 RGBA 贴图，预热 6 轮后轮换顺序测量 42 轮，每次都与 TypeScript 输出逐字节比较。可向 `bench.mjs` 传入原版 `tilePack.ts` 的路径，额外比较优化前的版本。
