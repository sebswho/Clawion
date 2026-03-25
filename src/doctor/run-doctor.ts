import type { DoctorReport } from "../domain/types.ts";
import type { ShellAdapter } from "../system/shell.ts";

interface DoctorOptions {
  shell: ShellAdapter;
  sudoCommands?: string[];
}

export async function runDoctor(options: DoctorOptions): Promise<DoctorReport> {
  const sudoCommands = options.sudoCommands ?? [];
  const [docker, systemd, nginx] = await Promise.all([
    options.shell.exec("docker --version"),
    options.shell.exec("systemctl --version"),
    options.shell.exec("nginx -v")
  ]);

  const checks = [
    {
      id: "docker.available",
      ok: docker.exitCode === 0,
      summary: docker.exitCode === 0 ? "Docker CLI is available" : "Docker CLI is missing"
    },
    {
      id: "systemd.available",
      ok: systemd.exitCode === 0,
      summary: systemd.exitCode === 0 ? "systemd is available" : "systemd is missing"
    },
    {
      id: "nginx.available",
      ok: nginx.exitCode === 0,
      summary: nginx.exitCode === 0 ? "nginx is available" : "nginx is missing"
    },
    {
      id: "sudo.allowlist.nonempty",
      ok: sudoCommands.length > 0,
      summary: sudoCommands.length > 0 ? "sudo allowlist configured" : "sudo allowlist is empty"
    }
  ];

  return {
    ok: checks.every((check) => check.ok),
    checks
  };
}
