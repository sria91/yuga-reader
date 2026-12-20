/**
 * @yuga/db: the single source of truth for the SQL schema.
 * Native (sqlx) and web (wa-sqlite) both apply `migrations/*.sql` in order.
 */
export interface Migration {
  version: number;
  name: string;
  sql: string;
}

const files = import.meta.glob<string>('../migrations/*.sql', {
  query: '?raw',
  import: 'default',
  eager: true,
});

export const migrations: Migration[] = Object.entries(files)
  .map(([path, sql]) => {
    const match = /\/(\d{4})_([\w-]+)\.sql$/.exec(path);
    if (!match?.[1] || !match[2]) throw new Error(`Bad migration file name: ${path}`);
    return { version: Number(match[1]), name: match[2], sql };
  })
  .sort((a, b) => a.version - b.version);
