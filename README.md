# Clef 1.0.0

**Build 10024 · Wire v19** · [简体中文](README.zh-CN.md)

Run coding tasks on your Mac, follow several agents in one conversation and review their changes before merging. The local engine keeps tasks running when you close the desktop window. A paired iPhone can answer questions and review approvals while you are away.

![Session overview](docs/design/release/overview.png)

## Install and update on Apple silicon

Download the macOS arm64 release. This build is ad-hoc signed and has no Apple notarization. Verify the checksum and signature in the folder containing `Clef.zip` and `SHA256SUMS`.

```sh
shasum -a 256 -c SHA256SUMS
ditto -x -k Clef.zip .
res="$PWD/Clef.app/Contents/Resources"
codesign --verify --deep --strict "$PWD/Clef.app"
"$res/node-runtime/bin/node" "$res/clefd/install.mjs"
```

The installer copies Clef to `/Applications/Clef.app`, registers the per-user LaunchAgent `com.clef.clefd.v19` and opens the app. Node, the engine, terminal host, CLI and MCP server are bundled.

Use the in-app updater for later builds. Keep `Clef.app.sig` beside the extracted app when selecting a local update. The updater checks the signature, waits for active work to finish and retains a rollback snapshot until activation succeeds.

## Start a task

1. In Settings, check the provider CLI, sign in and choose a model profile. Clef supports Codex, Claude Code, Antigravity, OpenCode, Pi and DSH. Available controls vary by provider.
2. Choose a project or a temporary workspace, start a chat and describe the change. Choose an isolated Git worktree to review edits separately.
3. Delegate subtasks, answer requests and inspect the diff and checks before confirming a merge. External Antigravity conversations are read-only in Clef.

![Session details and file changes](docs/design/release/session.png)

![Providers and workspace settings](docs/design/release/settings.png)

## Connect an iPhone or browser

Install the [iPhone client](apps/mobile/README.md) with Wire v19. On the same LAN or Tailscale network, open **Settings → Phone & relay** on the Mac. Scan the invitation within two minutes, compare the six digits and confirm on both devices. You can grant read-only access or revoke a device there.

For LAN browser control, configure trusted HTTPS using [phone-https.json](apps/mobile/README.md). The browser can list conversations and send messages with control access. For remote use after direct pairing, deploy a [private relay](deploy/relay/README.md) and enter its WSS URL and deployment secret on the Mac. The Mac keeps the secret in Keychain and issues device credentials.

## Sync and deletion

Names, folders, pins, archives, manual order and acknowledged reminders sync across control devices. **Noted** dismisses a reminder without answering the request. Read-only acknowledgements stay local.

Archive a chat to hide it. **Permanent deletion** stops its tasks and removes its Clef history and children across devices. Other tasks that depend on it block deletion. Clef preserves project sources, native client histories and modified worktrees. It can remove clean isolated worktrees and unshared temporary workspaces. Save any files you need first.

## CLI and MCP

From a project folder, start a run and wait for its results.

```sh
export PATH="/Applications/Clef.app/Contents/Resources/clefd:$PATH"
clef list-sessions --json
clef start --run-id review-1 --provider codex --prompt "Review the test coverage"
clef wait --run-id review-1 --json
```

In **Settings → Integrations**, preview and apply the client configuration, then restart the client. For manual stdio setup, merge this entry into the client configuration.

```json
{
  "mcpServers": {
    "clef": {
      "command": "/Applications/Clef.app/Contents/Resources/node-runtime/bin/node",
      "args": ["/Applications/Clef.app/Contents/Resources/clefd/mcp.js"]
    }
  }
}
```

Start work with `agent_start` or `agent_batch`. Pass the returned cursor to subsequent `agent_wait` calls, reply with `agent_reply`, inspect reports with `agent_view` and close the run with `agent_finish_run`. See the [orchestration examples](packages/mcp/SKILL.md).

## Build from source

Use Node 24.23.0 and pnpm 10.34.10 on Apple silicon. For release packaging, provide the matching PEM signing key through the masked environment variable `CLEF_UPDATE_PRIVATE_KEY`.

```sh
pnpm install --frozen-lockfile
pnpm version:check
pnpm check:protocol
pnpm check:artifacts
bash scripts/package.sh
```

The default output is `/private/tmp/clef-release/`. See [build checks](scripts/README.md) and the [Wire protocol](docs/next/protocol.md).
