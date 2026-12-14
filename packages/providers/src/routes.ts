interface ApiEndpoint {
  baseUrl: string;
  apiKeyRef: string;
  model: string;
}

export interface DirectApiRoute extends ApiEndpoint {
  kind: "direct";
  protocol: "openai-responses" | "openai-chat" | "anthropic";
}

export interface ProxyRoute extends ApiEndpoint {
  kind: "proxy";
  providerId: string;
  driver: { id: "codex"; protocol: "openai-responses" } | { id: "claude"; protocol: "anthropic" };
}

export const routeCapabilities = {
  direct: { available: false, protocols: ["openai-responses", "openai-chat", "anthropic"] },
  proxy: { available: true, drivers: { codex: "openai-responses", claude: "anthropic" } },
} as const;
