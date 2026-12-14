# macOS 钥匙串

Electron 和独立 Node 都调用系统自带的 /usr/bin/security，无需构建原生模块。Electron safeStorage 的加密结果需要另存，且独立引擎不能直接使用 Electron API。第三方绑定还需要验证 Electron 与固定 Node 的二进制兼容性。现有系统工具能覆盖写入、覆盖和按引用读取，因此没有增加外部依赖。

服务名是 com.clef.provider、com.clef.relay 和 com.clef.device。设置保存服务名与账户引用。账户在工具入口编码成 base64url，口令编码成单行放入 security -i 的标准输入。编码只处理引号、换行和二进制表示，保密由钥匙串提供。按 [Apple 工具实现](https://github.com/apple-oss-distributions/Security/blob/main/SecurityTool/macOS/security.c) 的 4096 字节行缓冲区拒绝会被截断的写入，否则尾部的目标钥匙串可能丢失。读取只捕获标准输出，工具原始错误不会转发给日志或界面。

引擎每次启动执行端读取当前引用，启动时才解析。Codex 和 Claude 各自在所属子进程的独立环境里接收 OPENAI_API_KEY 或 ANTHROPIC_API_KEY。没有配置引用时保留执行端原有登录方式。已有引用却找不到条目时，桌面按会话提示重新录入。系统工具授权边界是当前用户，不能提供仅限签名 App 本身的访问隔离。

macOS 测试用 sandbox-exec 限定 security create-keychain 和 delete-keychain 只可写新建的临时目录。两条命令默认都会维护搜索列表，测试在创建、读写和删除后核对原列表，全程显式指定临时钥匙串。
