import { mkdirSync } from "node:fs";
import { appendFile, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import type { ExecutionRecord, HistoryStore } from "../domain/types.ts";

export class FileHistoryStore implements HistoryStore {
  constructor(private readonly filePath = join(homedir(), ".clawion", "history.jsonl")) {
    mkdirSync(dirname(this.filePath), { recursive: true });
  }

  async append(record: ExecutionRecord): Promise<void> {
    await appendFile(this.filePath, `${JSON.stringify(record)}\n`, "utf8");
  }

  async list(): Promise<ExecutionRecord[]> {
    try {
      const raw = await readFile(this.filePath, "utf8");
      return raw
        .split("\n")
        .filter(Boolean)
        .map((line: string) => JSON.parse(line) as ExecutionRecord);
    } catch {
      return [];
    }
  }
}
