import type { ShellAdapter } from "../system/shell.ts";
import type { DockerContainerStatus, FailedUnitStatus, Snapshot } from "../system/snapshot.ts";

function parseDockerPsLine(line: string): { id: string; name: string; state: string; status: string } | null {
  if (!line.trim()) {
    return null;
  }

  try {
    const parsed = JSON.parse(line) as Record<string, string>;
    return {
      id: parsed.ID ?? "",
      name: parsed.Names ?? "",
      state: parsed.State ?? "unknown",
      status: parsed.Status ?? ""
    };
  } catch {
    return null;
  }
}

function parseInspectStatus(stdout: string): { health: string; restartCount: number } {
  const parts = stdout.trim().split(/\s+/).filter(Boolean);
  const health = parts[0]?.replaceAll('"', "") ?? "unknown";
  const restartCount = Number(parts[1] ?? "0");
  return {
    health,
    restartCount: Number.isFinite(restartCount) ? restartCount : 0
  };
}

function parseDiskPercent(stdout: string): number {
  const lines = stdout.trim().split("\n");
  const last = lines[lines.length - 1] ?? "";
  const match = last.match(/(\d+)%/);
  return match ? Number(match[1]) : 0;
}

function parseMemoryPercent(stdout: string): number {
  const line = stdout
    .trim()
    .split("\n")
    .find((item) => item.startsWith("Mem:"));
  if (!line) {
    return 0;
  }

  const parts = line.split(/\s+/).filter(Boolean);
  const total = Number(parts[1] ?? "0");
  const used = Number(parts[2] ?? "0");
  if (!total) {
    return 0;
  }
  return Math.round((used / total) * 100);
}

function parseFailedUnits(stdout: string): FailedUnitStatus[] {
  return stdout
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const parts = line.split(/\s+/);
      return {
        name: parts[0] ?? "unknown.service",
        state: parts[2] ?? "failed"
      };
    });
}

async function collectDocker(shell: ShellAdapter): Promise<Snapshot["docker"]> {
  const ps = await shell.exec("docker ps --format {{json .}}");
  if (ps.exitCode !== 0) {
    return { installed: false, containers: [] };
  }

  const containers: DockerContainerStatus[] = [];
  for (const line of ps.stdout.split("\n")) {
    const parsed = parseDockerPsLine(line);
    if (!parsed?.id || !parsed.name) {
      continue;
    }

    const inspect = await shell.exec(
      `docker inspect ${parsed.id} --format {{json .State.Health.Status}} {{json .RestartCount}}`
    );
    const { health, restartCount } = parseInspectStatus(inspect.stdout);
    containers.push({
      id: parsed.id,
      name: parsed.name,
      state: parsed.state,
      health: health || (parsed.status.includes("unhealthy") ? "unhealthy" : "unknown"),
      restartCount
    });
  }

  return {
    installed: true,
    containers
  };
}

async function collectSystemd(shell: ShellAdapter): Promise<Snapshot["systemd"]> {
  const result = await shell.exec("systemctl list-units --type=service --state=failed --no-legend --no-pager");
  return {
    units: result.exitCode === 0 ? parseFailedUnits(result.stdout) : []
  };
}

async function collectNginx(shell: ShellAdapter): Promise<Snapshot["nginx"]> {
  const result = await shell.exec("nginx -t");
  return {
    installed: result.exitCode === 0 || !result.stderr.includes("command not found"),
    configOk: result.exitCode === 0
  };
}

async function collectHost(shell: ShellAdapter): Promise<Snapshot["host"]> {
  const [disk, memory] = await Promise.all([shell.exec("df -Pk /"), shell.exec("free")]);
  return {
    disk: { usedPercent: disk.exitCode === 0 ? parseDiskPercent(disk.stdout) : 0 },
    memory: { usedPercent: memory.exitCode === 0 ? parseMemoryPercent(memory.stdout) : 0 }
  };
}

export async function collectSnapshot(shell: ShellAdapter): Promise<Snapshot> {
  const [docker, systemd, nginx, host] = await Promise.all([
    collectDocker(shell),
    collectSystemd(shell),
    collectNginx(shell),
    collectHost(shell)
  ]);

  return {
    collectedAt: new Date().toISOString(),
    docker,
    systemd,
    nginx,
    host,
    probes: []
  };
}
