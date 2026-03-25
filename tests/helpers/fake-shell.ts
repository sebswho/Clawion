import type { CommandResult, ShellAdapter } from "../../src/system/shell.ts";

type ResponseMap = Record<string, Partial<CommandResult>>;

export function createFakeShell(responses: ResponseMap): ShellAdapter {
  return {
    async exec(command) {
      const response = responses[command];
      if (!response) {
        return {
          command,
          exitCode: 127,
          stdout: "",
          stderr: `unhandled command: ${command}`
        };
      }

      return {
        command,
        exitCode: response.exitCode ?? 0,
        stdout: response.stdout ?? "",
        stderr: response.stderr ?? ""
      };
    }
  };
}
