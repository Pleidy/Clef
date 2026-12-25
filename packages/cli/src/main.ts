#!/usr/bin/env node
import { LocalEngine } from "@clef/client-runtime/local";
import { cli } from "./cli.ts";

const controller = new AbortController();
process.once("SIGINT", () => controller.abort());
try {
  console.log(await cli(process.argv.slice(2), new LocalEngine(), controller.signal));
} catch (error) {
  const message = error instanceof Error ? error.message : "";
  const system = (error as NodeJS.ErrnoException)?.code ?? "";
  const usage = system.startsWith("ERR_PARSE_ARGS") || ["未知命令", "参数格式无效", "unknown-queue-action"].includes(message);
  const [code, hint] = usage ? ["invalid-arguments", "请用 clef --help 核对命令和参数格式"]
    : message.includes("协议版本") || message === "Incompatible Clef Wire version" ? ["incompatible", "Clef 已更新，请退出并重新打开当前终端后重试"]
    : ["ENOENT", "ECONNREFUSED"].includes(system)
      ? ["engine-offline", "请启动 Clef，等待本机引擎连接后重试"]
      : ["EPIPE", "ECONNRESET"].includes(system) || message.includes("连接已断开") ? ["disconnected", "引擎连接已断开，请按原游标续接"]
      : message.includes("明确发送派发指令") ? ["delegation-required", "请在原会话中明确发送派发指令"]
      : ["request-failed", "请求未完成，请检查引擎状态，查询原操作结果后再重试"];
  if (!controller.signal.aborted) {
    console.error(process.argv.includes("--json") ? JSON.stringify({ state: "error", code, hint }) : code + " · " + hint);
  }
  process.exitCode = controller.signal.aborted ? 130 : usage ? 2 : 1;
}
