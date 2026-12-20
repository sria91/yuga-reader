import { describe, expect, it } from 'vitest';
import { migrations } from './index.ts';

describe('migrations', () => {
  it('are numbered contiguously from 1', () => {
    expect(migrations.map((m) => m.version)).toEqual(migrations.map((_, i) => i + 1));
  });

  it('include the core tables', () => {
    const init = migrations[0]?.sql ?? '';
    for (const table of ['books', 'annotations', 'reading_state', 'books_fts']) {
      expect(init).toContain(`CREATE ${table === 'books_fts' ? 'VIRTUAL ' : ''}TABLE ${table}`);
    }
  });
});
