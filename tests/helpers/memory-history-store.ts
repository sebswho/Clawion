import type { ExecutionRecord, HistoryStore } from "../../src/domain/types.ts";

export function createMemoryHistoryStore(): HistoryStore & { records: ExecutionRecord[] } {
  const records: ExecutionRecord[] = [];
  return {
    records,
    async append(record) {
      records.push(record);
    },
    async list() {
      return [...records];
    }
  };
}
