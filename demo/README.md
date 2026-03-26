# Clawion Demo Stack

This stack exists to make the first Phase 1 story easy to reproduce:

1. start a known-good service
2. break its health check on purpose
3. let Clawion detect the unhealthy container
4. watch the incident flow into Feishu
5. approve the fix and inspect the replay trail

## Start the stack

```bash
docker compose -f demo/docker-compose.yml up -d
```

The service exposes a simple HTTP endpoint on `http://127.0.0.1:18080`.

## Break the stack

```bash
docker exec clawion-demo-api sh -lc 'touch /tmp/clawion-break'
```

Within the next health-check window, Docker marks the container unhealthy.

## Restore the stack manually

```bash
docker exec clawion-demo-api sh -lc 'rm -f /tmp/clawion-break'
docker restart clawion-demo-api
```

## Tear it down

```bash
docker compose -f demo/docker-compose.yml down -v
```
