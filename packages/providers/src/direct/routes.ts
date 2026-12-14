import type { ApiProtocol, Driver, ProviderRoute } from "@clef/contracts";
import type { DirectApiRoute as Endpoint, ProxyRoute as LegacyProxy } from "../routes.ts";

const protocols = ["openai-responses", "openai-chat", "anthropic"] as const;
const drivers = {
  codex: ["openai-responses"], claude: ["anthropic"], agy: [],
  opencode: protocols, pi: protocols, dsh: protocols,
} as const satisfies Record<Driver, readonly ApiProtocol[]>;

export const routeCapabilities = {
  direct: { available: true, protocols },
  proxy: { available: true, drivers: { ...drivers, codex: drivers.codex[0], claude: drivers.claude[0] } },
} as const;

type Credentials = { credentialType?: "api-key" | "bearer" };
export type DirectApiRoute = Endpoint & Credentials;
export type ProxyRoute = Omit<LegacyProxy, "driver"> & Credentials & {
  driver: LegacyProxy["driver"] | { id: "pi" | "opencode" | "dsh"; protocol: ApiProtocol };
};
export interface SavedProvider extends Omit<DirectApiRoute, "kind"> {
  id: string;
  name: string;
  enabled: boolean;
  runMode: "proxy" | "direct";
  defaultDriver?: Driver;
}

const names = Object.keys(drivers) as Driver[];
const normalize = (name: string) => name.toLowerCase().replace(/\s/gu, "");
export function driverId(name: string) {
  const key = normalize(name);
  return key === "antigravity" ? "agy" : names.find(id => id === key);
}

export function driversForProtocol(protocol: ApiProtocol, enabled: readonly Driver[] = names) {
  return names.filter(id => enabled.includes(id) && (drivers[id] as readonly ApiProtocol[]).includes(protocol));
}

export function resolveRoute(saved: readonly SavedProvider[], name: string, enabled: readonly Driver[] = names,
                             driver?: Driver): DirectApiRoute | ProxyRoute {
  const active = saved.filter(p => p.enabled);
  const exact = saved.find(p => p.id === name);
  const matches = exact ? [exact] : active.filter(p => normalize(p.name) === normalize(name));
  if (matches.length > 1) throw new Error(`代理端重名，请使用 ID ${matches.map(p => p.id).join("、")}`);
  const provider = matches[0];
  if (!provider?.enabled) throw new Error("找不到已启用的代理端");
  const { model, apiKeyRef, baseUrl, credentialType, protocol, defaultDriver } = provider;
  const endpoint = { model, apiKeyRef, baseUrl, credentialType };
  if (provider.runMode === "direct") return { ...endpoint, kind: "direct", protocol };
  const candidates = driversForProtocol(protocol, enabled);
  const id = driver ?? (defaultDriver && candidates.includes(defaultDriver) ? defaultDriver : candidates[0]);
  if (!candidates.includes(id)) throw new Error("该协议没有匹配的已启用驱动");
  return { ...endpoint, kind: "proxy", providerId: provider.id, driver: { id, protocol } as ProxyRoute["driver"] };
}

export function apiBase(baseUrl: string, protocol: ApiProtocol) {
  const base = baseUrl.replace(/\/+$/, "");
  if (protocol === "anthropic") return base.replace(/\/v1(?:\/(messages|models))?$/i, "");
  return /\/v1$/i.test(base) ? base : base + "/v1";
}

export function cliRoute(driver: Driver, transport: Extract<ProviderRoute, { kind: "native" }>["transport"],
                         proxy?: ProxyRoute): ProviderRoute {
  if (!proxy) return { kind: "native", driver, transport };
  const { id, protocol } = proxy.driver;
  if (id !== driver || !driversForProtocol(protocol).includes(driver)) throw new Error("代理端与驱动协议不匹配");
  return { kind: "proxy", driver, transport, protocol };
}
