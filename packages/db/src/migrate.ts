import type { Database } from './database.ts';
import { migrations as allMigrations, type Migration } from './migrations.ts';

const CREATE_LEDGER = `CREATE TABLE IF NOT EXISTS schema_migrations (
  version     INTEGER PRIMARY KEY,
  name        TEXT NOT NULL,
  applied_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
)`;

/**
 * Applies pending migrations in order. Each migration and its ledger row are
 * one transaction, so a failed migration leaves the schema at the previous
 * version. Resolves to the versions applied by this call.
 */
export async function migrate(
  db: Database,
  migrations: readonly Migration[] = allMigrations,
): Promise<number[]> {
  await db.execute(CREATE_LEDGER);
  const rows = await db.select<{ version: number }>('SELECT version FROM schema_migrations');
  const applied = new Set(rows.map((r) => r.version));
  const current = Math.max(0, ...applied);

  const done: number[] = [];
  for (const m of migrations) {
    if (applied.has(m.version)) continue;
    if (m.version < current) {
      throw new Error(
        `Migration ${m.version} (${m.name}) is older than the applied version ${current}`,
      );
    }
    await db.batch([
      { sql: m.sql },
      {
        sql: 'INSERT INTO schema_migrations (version, name) VALUES (?, ?)',
        params: [m.version, m.name],
      },
    ]);
    done.push(m.version);
  }
  return done;
}
