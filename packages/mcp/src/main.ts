#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { LocalEngine } from "@clef/client-runtime/local";
import { createServer } from "./server.ts";

const server = createServer(new LocalEngine(undefined, "mcp"));
await server.connect(new StdioServerTransport());
process.stdin.once("end", () => void server.close());
