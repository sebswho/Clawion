# Clawion Test Map

This repository uses a TDD-first workflow.

## Layers

- `finding-engine.test.ts`
  Verifies snapshot-to-finding conversion.
- `policy-engine.test.ts`
  Verifies risk tier to execution policy mapping.
- `backup-guard.test.ts`
  Verifies restore path safety and allowlist rules.
- `doctor.test.ts`
  Verifies environment readiness checks.
- `executor.integration.test.ts`
  Verifies guarded execution, auto-remediation, and blocking behavior.
- `cli.test.ts`
  Verifies command-level workflows including `findings`, `status`, `incidents`, `approvals`, `demo`, `daemon serve`, `run`, `approve`, and `history`.
- `api.test.ts`
  Verifies local incident API routes including replay, approval actions, and SSE.
- `feishu-channel.test.ts`
  Verifies Feishu/Lark card rendering and target normalization.

## Commands

- `bun test`
  Runs the full automated test suite.
- `bun run typecheck`
  Verifies TypeScript correctness.
- `bun run build`
  Verifies the Bun build output.
- `bun run selftest`
  Runs the full self-test pipeline in order.

## TDD Expectation

When adding or changing behavior:

1. Add or update a failing test first.
2. Make the minimum implementation change needed to pass.
3. Run `bun run selftest` before claiming completion or committing.
