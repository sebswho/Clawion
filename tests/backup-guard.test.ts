import { describe, expect, test } from "bun:test";
import { isRestorePathAllowed, isSafeRelativePath } from "../src/backup/guard.ts";

describe("backup guard", () => {
  test("only allows safe project restore paths", () => {
    expect(isSafeRelativePath("workspace/app/config.json")).toBe(true);
    expect(isSafeRelativePath("../etc/passwd")).toBe(false);
    expect(isRestorePathAllowed("project", "workspace/app/config.json")).toBe(true);
    expect(isRestorePathAllowed("project", "secrets.txt")).toBe(false);
  });
});
