import { describe, expect, it } from 'vitest';
import { defaultReaderSettings } from './index.ts';

describe('defaultReaderSettings', () => {
  it('uses sane defaults', () => {
    expect(defaultReaderSettings.flow).toBe('paginated');
    expect(defaultReaderSettings.fontScale).toBeGreaterThan(0);
  });
});
