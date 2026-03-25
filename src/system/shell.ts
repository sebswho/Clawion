export interface CommandResult {
  command: string;
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface ShellAdapter {
  exec(command: string): Promise<CommandResult>;
}

export function createBunShell(): ShellAdapter {
  return {
    async exec(command) {
      const proc = Bun.spawn(["bash", "-lc", command], {
        stdout: "pipe",
        stderr: "pipe"
      });

      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited
      ]);

      return {
        command,
        exitCode,
        stdout: stdout.trim(),
        stderr: stderr.trim()
      };
    }
  };
}
