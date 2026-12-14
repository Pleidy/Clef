# Clef 独立 Node

`node-runtime-pin.json` 固定运行时版本和官方发布归档的 SHA-256。升级时从对应版本的 [Node 发布目录](https://nodejs.org/dist/) 核对 `SHASUMS256.txt`，同步更新根清单的 `engines.node`。不在仓库保存二进制。

在本包目录执行以下命令。下载默认按当前 Node 的平台和架构选包，可在目录之后传入目标，如 `darwin-x64`、`linux-arm64` 或 `win32-x64`。下载内容通过校验后才写入指定目录。离线复验需要保留官方文件名。

```sh
out="$(mktemp -d)"
pnpm download "$out"
pnpm verify "$out"/node-v*
pnpm test
```

脚本仅用 Node 内置模块。开发依赖 TypeScript 用于静态检查，@types/node 提供 Node 24 类型，Vitest 运行离线归档测试。
