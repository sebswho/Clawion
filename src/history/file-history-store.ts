import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import type { ClawionStore, ExecutionRecord, FeishuConfig, Incident, LlmCallRecord } from "../domain/types.ts";

function parseRows<T>(rows: Array<{ payload: string }>): T[] {
  return rows.map((row) => JSON.parse(row.payload) as T);
}

export class FileHistoryStore implements ClawionStore {
  private readonly db: Database;

  constructor(private readonly filePath = join(homedir(), ".clawion", "clawion.sqlite")) {
    mkdirSync(dirname(this.filePath), { recursive: true });
    this.db = new Database(this.filePath);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS execution_records (
        id TEXT PRIMARY KEY,
        payload TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS incidents (
        id TEXT PRIMARY KEY,
        payload TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS llm_calls (
        id TEXT PRIMARY KEY,
        payload TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        payload TEXT NOT NULL
      );
    `);
  }

  async append(record: ExecutionRecord): Promise<void> {
    this.db
      .query("INSERT OR REPLACE INTO execution_records (id, payload, created_at) VALUES (?, ?, ?)")
      .run(record.id, JSON.stringify(record), record.timestamp);
  }

  async list(): Promise<ExecutionRecord[]> {
    const rows = this.db
      .query("SELECT payload FROM execution_records ORDER BY datetime(created_at) ASC, rowid ASC")
      .all() as Array<{ payload: string }>;
    return parseRows<ExecutionRecord>(rows);
  }

  async appendLlmCall(record: LlmCallRecord): Promise<void> {
    this.db
      .query("INSERT OR REPLACE INTO llm_calls (id, payload, created_at) VALUES (?, ?, ?)")
      .run(record.id, JSON.stringify(record), record.timestamp);
  }

  async listLlmCalls(): Promise<LlmCallRecord[]> {
    const rows = this.db
      .query("SELECT payload FROM llm_calls ORDER BY datetime(created_at) ASC, rowid ASC")
      .all() as Array<{ payload: string }>;
    return parseRows<LlmCallRecord>(rows);
  }

  async upsertIncident(incident: Incident): Promise<void> {
    this.db
      .query("INSERT OR REPLACE INTO incidents (id, payload, updated_at) VALUES (?, ?, ?)")
      .run(incident.id, JSON.stringify(incident), incident.updatedAt);
  }

  async getIncident(id: string): Promise<Incident | null> {
    const row = this.db.query("SELECT payload FROM incidents WHERE id = ?").get(id) as { payload: string } | null;
    return row ? (JSON.parse(row.payload) as Incident) : null;
  }

  async listIncidents(): Promise<Incident[]> {
    const rows = this.db
      .query("SELECT payload FROM incidents ORDER BY datetime(updated_at) DESC, rowid DESC")
      .all() as Array<{ payload: string }>;
    return parseRows<Incident>(rows);
  }

  async clearIncidents(): Promise<void> {
    this.db.exec("DELETE FROM incidents");
  }

  async saveFeishuConfig(config: FeishuConfig): Promise<void> {
    this.db
      .query("INSERT OR REPLACE INTO settings (key, payload) VALUES (?, ?)")
      .run("feishu.config", JSON.stringify(config));
  }

  async getFeishuConfig(): Promise<FeishuConfig | null> {
    const row = this.db
      .query("SELECT payload FROM settings WHERE key = ?")
      .get("feishu.config") as { payload: string } | null;
    return row ? (JSON.parse(row.payload) as FeishuConfig) : null;
  }
}
