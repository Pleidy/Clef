# @clef/relay

`src/main.ts` 是 systemd 入口，`src/server.ts` 创建中继，`src/ports.ts` 定义 JSON 和时钟接口。部署与接入约定见 `DEPLOY.md`，桌面复制 `DEPLOY.txt` 原文。

- 认证、撤销、容量检查完成后才能登记或替换连接。先持久化撤销再回执。
- 中继只处理连接元数据和密文。根秘密、凭证、地址、消息内容均不写日志。
- 根目录安装工作区依赖后，包内执行 `pnpm typecheck && pnpm build && pnpm test`。测试单线程，使用临时数据库、本机随机端口和虚拟时钟。
