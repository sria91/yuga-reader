import { describe, expect, it } from 'vitest';
import { createWebAdapter } from './web.ts';

describe('web adapter', () => {
  it('reports the web platform', async () => {
    const info = await createWebAdapter().info();
    expect(info.kind).toBe('web');
  });
});
