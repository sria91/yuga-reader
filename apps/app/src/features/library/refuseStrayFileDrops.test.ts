import { describe, expect, it } from 'vitest';
import { refuseStrayFileDrops } from './refuseStrayFileDrops.ts';

describe('refuseStrayFileDrops', () => {
  it('stops a dropped file from navigating the page', () => {
    const target = new EventTarget() as Window;
    refuseStrayFileDrops(target);
    const drop = new Event('drop', { cancelable: true });
    Object.defineProperty(drop, 'dataTransfer', { value: { types: ['Files'] } });
    target.dispatchEvent(drop);
    expect(drop.defaultPrevented).toBe(true);

    const text = new Event('drop', { cancelable: true });
    Object.defineProperty(text, 'dataTransfer', { value: { types: ['text/plain'] } });
    target.dispatchEvent(text);
    expect(text.defaultPrevented).toBe(false);
  });
});
