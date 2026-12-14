# @clef/wire

入口为 `src/index.ts`，接口见 `src/ports.ts`。握手和双端确认前不交付业务，连接间不复用临时密钥、计数器或确认。Unix 地址所有权未知时不得覆盖。协议变更同步更新版本和 `fixtures/crypto-test-vectors.json`。

包内最短验证命令为 `pnpm typecheck && pnpm test`。
