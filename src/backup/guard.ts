import type { RestoreScope } from "../domain/types.ts";

export function isSafeRelativePath(relPath: string): boolean {
  if (!relPath || relPath.startsWith("/") || relPath.includes("//")) {
    return false;
  }
  if (relPath.includes("\n") || relPath.includes("\r")) {
    return false;
  }
  return !/(^|\/)\.\.(\/|$)/.test(relPath);
}

export function isRestorePathAllowed(scope: RestoreScope, relPath: string): boolean {
  if (!isSafeRelativePath(relPath)) {
    return false;
  }

  if (scope === "memory") {
    return ["MEMORY.md", "AGENTS.md", "USER.md", "SOUL.md", "TOOLS.md"].includes(relPath) || relPath.startsWith("memory/");
  }

  return (
    relPath === "openclaw.json" ||
    relPath.startsWith("workspace/") ||
    relPath.startsWith("extensions/") ||
    relPath.startsWith("skills/") ||
    relPath.startsWith("prompts/") ||
    relPath.startsWith("tools/") ||
    relPath.startsWith("logs/")
  );
}
