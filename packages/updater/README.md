# Clef 本机更新

## 生命周期

launchd 只启动一个协调进程，持有按协议版本命名的本地控制套接字。写者运行在随包 Node 上。关闭窗口保留托盘，退出 App 释放托盘和订阅。两种操作都不会停止写者或执行端。宿主失联时已收到执行端会话 ID 的 Codex、Claude 轮次显示可续接，否则显示仅可查看历史。是否还能找回远端会话由执行端决定。

plist 使用 RunAtLoad 和 KeepAlive.SuccessfulExit=false。异常退出由 launchd 重拉，正常退出仍能停机。和下一次连接时才唤醒相比，无界面期间也能恢复服务。service.json 的运行标记和累计次数用于诊断，未正常退出的重启也会计入，不设重试次数上限。重启时有未决执行端请求的轮次按宿主输入水位核对，其他排队和未结束轮次记为中断，显示「待核对」。

## 更新签名材料

本机源码安装不需要更新私钥。要启用离线更新，在首次打包前由发布者在仓库外创建固定签名身份。以下命令只用于首次创建，已部署后保留同一证书。OpenSSL 会交互询问加密私钥的口令。

```sh
umask 077
signing="$HOME/Library/Application Support/Clef Signing"
mkdir -m 700 "$signing"
openssl req -newkey rsa:3072 -x509 -days 3650 -subj "/CN=Clef Updates" \
  -keyout "$signing/update.key" -out "$signing/update.pem"
```

将加密的 update.key 留在此私有目录，口令可存本机钥匙串。不要把私钥放进工作树、环境变量、日志或应用资源。桌面打包只读取 update.pem，经 X509Certificate 重新导出公开证书。没有证书的安装无法验证离线更新，需要先用同一公开证书重新打包并安装。macOS 代码签名身份由 CSC_NAME 指向钥匙串，和更新清单签名独立。

在受控发布环境签署已完成代码签名的 App。私钥解密后只经管道传递，禁用命令跟踪和输出转储。

```sh
openssl pkey -in "$HOME/Library/Application Support/Clef Signing/update.key" | node scripts/sign-update.ts "$app"
```

## 离线发布与接管

1. 根 package.json 是产品版本来源。打包前构建 @clef/engine，桌面打包阶段将固定的公开证书写入 packages/engine/dist/update.pem，随 clefd 打包。两个版本需使用同一份证书。首次部署必须已经包含协调者和公钥。
2. App 完成 macOS 签名后，受控发布作业将 PEM 私钥通过标准输入送给 `node scripts/sign-update.ts <App路径>`。得到同目录的 `<App路径>.sig`。签名内容为包标识、产品版本和代码目录哈希。私钥不放入应用包。
3. 在托盘选择「从本地更新…」。协调者检查可用空间，暂存包，核对 com.clef.app、codesign --verify --deep --strict、固定证书和离线签名。核验通过后写 pending-update.json，暂停新派发，保留进行中的轮次和停止操作，等结构化任务和宿主完成收尾。
4. 旧写者退出后用 SQLite backup 创建含 WAL 提交的一致快照。候选版本在临时副本执行迁移和 integrity_check，绑定实际地址并拒绝业务，加载打包的 node-pty，启动真实宿主完成 claim、offer、confirm、ready、drained。试运行不启动执行端。
5. 在同一卷内替换 App，启动暂停接单的新版写者，核对实际版本和原任务数，提交后开放服务。失败时停止候选写者，恢复旧包和同一快照并启动旧版。待更新记录仍在时，下次启动也会走回滚。App 目录由两次 rename 切换，若机器恰在两次移动之间掉电，需要先从暂存目录将 previous.app 移回原路径。工作区和附件不参与数据库回滚。
6. 在线桌面收到成功状态后自动 relaunch，设置页显示实际服务版本、可见任务数和旧宿主收尾状态。现有本机 MCP 每次调用都会重连，跨更新途中已断开的长等待需要重新发起。无法热替换的外部客户端需重新连接。

没有远程更新源。electron-updater 对固定自签的支持仍未核实。测试使用临时 .app 外壳、固定 Node、已构建的真实引擎和宿主。外壳的 macOS 代码签名为 ad hoc，离线清单由临时自签证书对应的私钥签名。没有安装应用、加载 LaunchAgent 或验证 Gatekeeper 的首次下载体验。

从仓库根执行 `pnpm --filter @clef/engine build`，再用 `pnpm exec vitest run --pool=threads --maxWorkers=1 --no-file-parallelism packages/updater`。
