# Clef 工程检查

在根目录用 `package.json` 指定的 Node 执行 `npx --yes pnpm@10.34.10 install`。所有包共用根锁文件。根依赖 TypeScript 6 提供类型检查及解析静态导入的编译器 API，@types/node 提供 Node 24 类型，oxlint 检查代码，Vitest 串行运行工具测试及各包的 Vitest 项目。它们都仅用于开发。

- `pnpm typecheck` 和 `pnpm lint` 检查工具脚本与 workspace 内各包。用临时目录执行 `HOME="$(mktemp -d)" TMPDIR="$(mktemp -d)" pnpm test`。
- `pnpm version:check` 和 `pnpm version:generate` 分别校验和同步产品元数据、手机端清单、Expo 版本以及根目录中英文 README 和手机端 README 的构建号与协议标记。
- `node scripts/doctor.mjs` 检查本地工具链、签名身份、版本一致性和外部执行端 CLI。
- `pnpm check:boundaries` 按 `process-boundaries.json` 检查静态可解析的模块引用。各入口的相对路径只在本源码目录内使用，跨包引用走允许的包名。引擎包含 engine、orchestrator、store、output 和 providers。
- `pnpm check:protocol [基线提交]` 将当前消息定义与 Git 快照比较（默认 HEAD）。手机和桌面定义变化须升 `PROTOCOL_VERSION`。本机基线为 `packages/contracts/test/snapshots/local.json`，新增可选字段不升号，删除、改名、改类型、收紧约束或增加必填字段须升 `LOCAL_VERSION`。本机最低版本低于 32 时，脚本还对照 `v31.json` 检查新增可选回包字段是否登记到 `packages/engine/src/local-replies.ts` 的 `localFields`。最低版本升至 32 后可删除清单和这项检查。改完在 `packages/contracts` 执行 `pnpm snapshot`。
- `pnpm check:artifacts` 仅为本次构建设置带标记的 `CLEF_RELAY_URL`，生成并校验版本文件，串行执行各包的 build 脚本，逐文件扫描版本输出、根和各包的 dist、应用的 out。当前检查未压缩的构建目录。安装包的签名、fuse、原生依赖与终端资源由 `package.sh` 复核。

## 执行端真实对话验收

在 macOS 仓库根目录运行 `node scripts/verify-providers.mjs --service my-relay --model my-model`。两个参数均为必填。将 `my-relay` 换成 Clef「设置 → 执行端与模型 → 模型服务」的服务名称，将 `my-model` 换成该服务下的模型 ID。

脚本从本机设置和钥匙串读取指定服务的地址和凭据，通过独立的本地端口调用模型，会消耗模型额度。临时配置统一使用 `clef-verify`。脚本按 `Driver.options` 为每个执行端输出一行，核对版本、检测状态、模型来源、实际回复、`proof.txt` 的写入事件、检查点和文件内容。未覆盖时列出原因，有失败时退出码为 1。临时 HOME 和 CLEF_HOME 在退出时删除。

## 打包和切换

先执行 `pnpm check:artifacts`，再运行 `bash scripts/package.sh`。安装、切换和分步归档详见[说明](../README.zh-CN.md)。发行包固定包含 `scripts/update.pem` 公开证书。发布机的密钥对保存在仓库外的 `~/Library/Application Support/Clef-release-keys/`，私钥只经标准输入交给签名脚本。发布离线更新时执行以下命令，脚本使用包内证书验签通过后才写入 `Clef.app.sig`。

```sh
node scripts/sign-update.ts path/to/Clef.app < path/to/update.key
```
