import { describe, expect, test } from "bun:test";
import { runDoctor } from "../src/doctor/run-doctor.ts";
import { createFakeShell } from "./helpers/fake-shell.ts";

describe("doctor", () => {
  test("reports tool availability and sudo allowlist hygiene", async () => {
    const shell = createFakeShell({
      "docker --version": { exitCode: 0, stdout: "Docker version 27.0.0" },
      "systemctl --version": { exitCode: 0, stdout: "systemd 255" },
      "nginx -v": { exitCode: 0, stderr: "nginx version: nginx/1.24.0" }
    });

    const report = await runDoctor({
      shell,
      sudoCommands: ["systemctl restart nginx", "docker restart api"]
    });

    expect(report.ok).toBe(true);
    expect(report.checks.map((check) => check.id)).toEqual([
      "docker.available",
      "systemd.available",
      "nginx.available",
      "sudo.allowlist.nonempty"
    ]);
  });
});
