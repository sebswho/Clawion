# Clawion

Clawion is the incident loop for self-hosted servers.

It is built for the moment after a VPS or Docker host starts drifting out of shape:

1. Clawion detects the failure
2. Clawion explains what it thinks is happening
3. Clawion sends a structured incident card to Feishu/Lark
4. the operator approves, rejects, or snoozes the action
5. Clawion executes the runbook, verifies the result, and records a replay trail

The current wedge is intentionally narrow and opinionated:

- single-host Ubuntu/Debian environments
- Docker containers, systemd units, nginx config checks, and root disk pressure
- low-risk auto-remediation plus approval-gated higher-risk actions
- OpenAI-compatible LLM analysis for summaries and operator guidance
- Feishu/Lark-first incident delivery

## Why it feels different

Clawion is not trying to be a generic chat bot with server access.

It treats incident handling as a product surface:

- a structured incident object instead of loose logs
- explicit runbooks and risk tiers instead of arbitrary shell execution
- approval and replay as first-class features
- LLM reasoning for explanation, not privileged decision-making

## 3-Minute Quickstart

### 1. Install dependencies

```bash
bun install
```

### 2. Initialize config

```bash
bun run src/cli.ts init --config .clawion.local.json
```

### 3. Configure Feishu/Lark

```bash
bun run src/cli.ts channels feishu connect \
  --config .clawion.local.json \
  --app-id cli_xxx \
  --app-secret secret_xxx \
  --target chat_id:oc_xxx \
  --callback-token verify_xxx \
  --encrypt-key encrypt_xxx
```

### 4. Verify the Feishu channel

```bash
bun run src/cli.ts channels feishu verify --config .clawion.local.json --json
```

### 5. Verify the LLM endpoint

This uses the `llm` section in your config file. The first implementation targets OpenAI-compatible APIs.

```bash
bun run src/cli.ts llm test --config .clawion.local.json --json
```

### 6. Start the local incident API

Export an API bearer token before starting the daemon. Clawion keeps read-only routes open locally, but all write routes now require bearer auth.

```bash
export CLAWION_API_BEARER_TOKEN=replace_me_with_a_long_random_token
```

```bash
bun run src/cli.ts daemon serve --config .clawion.local.json --port 8787
```

The daemon now binds to `127.0.0.1` by default. Change `api.bindHost` or `CLAWION_API_BIND_HOST` only if you intentionally want remote access.

Useful endpoints:

- `GET /healthz`
- `GET /readyz`
- `GET /api/incidents`
- `GET /api/incidents/:id`
- `GET /api/incidents/:id/replay`
- `POST /api/incidents/:id/approve`
- `POST /api/incidents/:id/reject`
- `POST /api/incidents/:id/snooze`
- `POST /webhooks/feishu/card-action`
- `GET /api/stream`

`POST /api/incidents/:id/approve`, `POST /api/incidents/:id/reject`, and `POST /api/incidents/:id/snooze` require:

```bash
Authorization: Bearer $CLAWION_API_BEARER_TOKEN
```

## Demo Flow

Clawion ships with a demo stack that is deliberately easy to break.

```bash
bun run src/cli.ts demo up --json
bun run src/cli.ts demo break --json
```

Then run a heartbeat:

```bash
bun run src/cli.ts status --config .clawion.local.json --json
```

If you want to seed the incident flow without a live host, you can still inject demo incidents directly:

```bash
bun run src/cli.ts demo inject systemd-failed --json
bun run src/cli.ts incidents list --json
```

When you want to clean up:

```bash
bun run src/cli.ts demo reset --json
```

See [demo/README.md](/Users/swamartin/.codex/worktrees/78b9/Clawion/demo/README.md) for the full demo lifecycle.

## Current CLI Surface

- `clawion init`
- `clawion doctor`
- `clawion llm test`
- `clawion findings`
- `clawion status`
- `clawion incidents list`
- `clawion incidents show <incident-id>`
- `clawion incidents replay <incident-id>`
- `clawion approvals approve <incident-id>`
- `clawion approvals reject <incident-id>`
- `clawion approvals snooze <incident-id>`
- `clawion channels feishu connect`
- `clawion channels feishu verify`
- `clawion demo up|break|inject|reset`
- `clawion daemon serve`
- `clawion daemon install`
- `clawion run <playbook>`
- `clawion approve <job>`
- `clawion history`

## Config Model

The config file is explicit and designed for self-hosted operation:

- `llm`
  provider, base URL, model, timeout
- `feishu`
  app ID, target, approval operators, callback token, encrypt key
- `daemon`
  heartbeat interval, dedupe window, log level
- `callbacks`
  public base URL and Feishu webhook path
- `api`
  bind host, bearer token, write-action rate limits, webhook rate limits
- `storage`
  config path, SQLite path, log path

Sensitive values are no longer written back to the JSON config file. Provide them at runtime through environment variables such as:

- `CLAWION_LLM_API_KEY`
- `CLAWION_FEISHU_APP_SECRET`
- `CLAWION_FEISHU_CALLBACK_TOKEN`
- `CLAWION_FEISHU_ENCRYPT_KEY`
- `CLAWION_API_BEARER_TOKEN`

## Systemd Install

Generate a host-level service file:

```bash
bun run src/cli.ts daemon install \
  --config /etc/clawion/clawion.json \
  --output ./clawion.service
```

This writes a ready-to-review systemd unit that runs the API daemon with your config path.

## Safety Model

Clawion is deliberately conservative:

- playbooks are explicit and command-scoped
- LLM output explains and summarizes; it does not choose privileged actions
- high-risk actions remain approval-gated
- verification decides whether a runbook truly resolved the incident
- replay and postmortem output are treated as core product features

## Testing

Run the full verification pipeline:

```bash
bun run selftest
```

The suite covers:

- config loading and persistence
- snapshot-to-finding logic
- execution policy and guarded runbooks
- incident API routes and SSE
- LLM analysis integration with graceful fallback
- Feishu card sending, webhook signature validation, and callback handling
- CLI flows for init, verify, incidents, approvals, demo, and daemon install
