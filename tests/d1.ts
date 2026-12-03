import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

export function testDatabase(migrations: string[] = ['0001_identity.sql']) {
  const sqlite = new DatabaseSync(':memory:');
  let calls = 0;
  let batchDepth = 0;
  for (const file of migrations) sqlite.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  class Statement {
    constructor(public sql: string, public values: unknown[] = []) {}
    bind(...values: unknown[]) { return new Statement(this.sql, values); }
    async first(column?: string) {
      if (!batchDepth) calls++;
      const row = sqlite.prepare(this.sql).get(...this.values as never[]);
      return row ? (column ? row[column] : { ...row }) : null;
    }
    async all() { if (!batchDepth) calls++; return { success: true, results: sqlite.prepare(this.sql).all(...this.values as never[]).map(row => ({ ...row })) }; }
    async raw() { if (!batchDepth) calls++; return sqlite.prepare(this.sql).all(...this.values as never[]).map(row => Object.values(row)); }
    async run() {
      if (!batchDepth) calls++;
      const statement = sqlite.prepare(this.sql);
      if (statement.columns().length) {
        const results = statement.all(...this.values as never[]).map(row => ({ ...row }));
        return { success: true, results, meta: { changes: Number(sqlite.prepare('SELECT changes() AS count').get()?.['count'] || 0), last_row_id: 0 } };
      }
      const result = statement.run(...this.values as never[]);
      return { success: true, results: [], meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid) } };
    }
  }
  return {
    sqlite,
    get calls() { return calls; },
    resetCalls() { calls = 0; },
    prepare: (sql: string) => new Statement(sql),
    batch: async (statements: Statement[]) => {
      calls++;
      batchDepth++;
      sqlite.exec('BEGIN');
      try {
        const results = [];
        for (const statement of statements) results.push(await statement.run());
        sqlite.exec('COMMIT');
        return results;
      } catch (error) { sqlite.exec('ROLLBACK'); throw error; }
      finally { batchDepth--; }
    },
  };
}
