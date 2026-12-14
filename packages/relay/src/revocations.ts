import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { Scope } from "./ports.js";

export class Revocations {
  readonly deploymentId: string;
  private readonly db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS deployment (id TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS revocations (device TEXT PRIMARY KEY, generation INTEGER NOT NULL);
    `);
    const row = this.db.prepare("SELECT id FROM deployment").get();
    this.deploymentId = row ? String(row.id) : randomUUID();
    if (!row) this.db.prepare("INSERT INTO deployment VALUES (?)").run(this.deploymentId);
  }

  through({ roomId, deviceId }: Scope): number {
    const row = this.db.prepare("SELECT generation FROM revocations WHERE device = ?")
      .get(JSON.stringify([roomId, deviceId]));
    return Number(row?.generation ?? -1);
  }

  revoke({ roomId, deviceId }: Scope, generation: number): number {
    const row = this.db.prepare(`
      INSERT INTO revocations (device, generation) VALUES (?, ?)
      ON CONFLICT(device) DO UPDATE SET generation = max(generation, excluded.generation)
      RETURNING generation
    `).get(JSON.stringify([roomId, deviceId]), generation);
    return Number(row!.generation);
  }

  close() {
    this.db.close();
  }
}
