import type { ClawionStore, ExecutionRecord, FeishuConfig, Incident, LlmCallRecord } from "../../src/domain/types.ts";

export function createMemoryHistoryStore(): ClawionStore & {
  records: ExecutionRecord[];
  incidents: Incident[];
  feishuConfig: FeishuConfig | null;
  llmCalls: LlmCallRecord[];
} {
  const records: ExecutionRecord[] = [];
  const incidents: Incident[] = [];
  const llmCalls: LlmCallRecord[] = [];
  let feishuConfig: FeishuConfig | null = null;
  return {
    records,
    incidents,
    feishuConfig,
    llmCalls,
    async append(record) {
      records.push(record);
    },
    async appendLlmCall(record) {
      llmCalls.push(record);
    },
    async listLlmCalls() {
      return [...llmCalls];
    },
    async list() {
      return [...records];
    },
    async upsertIncident(incident) {
      const existingIndex = incidents.findIndex((item) => item.id === incident.id);
      if (existingIndex === -1) {
        incidents.push(incident);
        return;
      }
      incidents[existingIndex] = incident;
    },
    async getIncident(id) {
      return incidents.find((incident) => incident.id === id) ?? null;
    },
    async listIncidents() {
      return [...incidents];
    },
    async clearIncidents() {
      incidents.length = 0;
    },
    async saveFeishuConfig(config) {
      feishuConfig = config;
      this.feishuConfig = config;
    },
    async getFeishuConfig() {
      return feishuConfig;
    }
  };
}
