import { describe, expect, it } from 'vitest';
import { toolbarPosition } from './toolbarPosition.ts';

const bounds = { width: 400, height: 800 };
const size = { width: 300, height: 44 };

describe('toolbarPosition', () => {
  it('sits above the text, or below it at the top, kept on screen', () => {
    const text = { left: 150, top: 300, width: 100, height: 20 };
    expect(toolbarPosition(text, bounds, size, false)).toEqual({ top: 248, left: 50 });
    expect(toolbarPosition({ ...text, top: 10 }, bounds, size, false).top).toBe(38);
    expect(toolbarPosition({ ...text, left: 0, width: 10 }, bounds, size, false).left).toBe(8);
    expect(toolbarPosition({ ...text, left: 390 }, bounds, size, false).left).toBe(92);
  });

  it('docks at the bottom, clear of the system’s menu by the selection', () => {
    const text = { left: 150, top: 300, width: 100, height: 20 };
    expect(toolbarPosition(text, bounds, size, true)).toEqual({ top: 748, left: 50 });
  });

  it('docks at the top when the selection reaches the bottom part', () => {
    const text = { left: 150, top: 600, width: 100, height: 20 };
    expect(toolbarPosition(text, bounds, size, true)).toEqual({ top: 8, left: 50 });
  });

  it('stays on screen when the bar is wider than the reader', () => {
    expect(
      toolbarPosition(
        { left: 0, top: 0, width: 1, height: 1 },
        bounds,
        { width: 500, height: 88 },
        true,
      ),
    ).toEqual({ top: 704, left: 8 });
  });
});
