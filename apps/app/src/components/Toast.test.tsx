import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Toast, ToastRegion } from './Toast.tsx';

describe('Toast', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('goes by itself, waiting while the pointer is on it', () => {
    const onClose = vi.fn();
    render(
      <ToastRegion>
        <Toast onClose={onClose} autoHideMs={5000}>
          Library is up to date.
        </Toast>
      </ToastRegion>,
    );
    expect(screen.getByRole('status')).toHaveTextContent('Library is up to date.');

    const toast = screen.getByText('Library is up to date.');
    fireEvent.pointerEnter(toast.parentElement!);
    act(() => vi.advanceTimersByTime(10_000));
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.pointerLeave(toast.parentElement!);
    act(() => vi.advanceTimersByTime(4999));
    expect(onClose).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('waits while focus is in it, even when the pointer leaves', () => {
    const onClose = vi.fn();
    render(
      <Toast onClose={onClose} autoHideMs={5000}>
        3 books added.
      </Toast>,
    );
    const toast = screen.getByText('3 books added.').parentElement!;
    fireEvent.pointerEnter(toast);
    act(() => screen.getByRole('button', { name: 'Dismiss' }).focus());
    fireEvent.pointerLeave(toast);
    act(() => vi.advanceTimersByTime(10_000));
    expect(onClose).not.toHaveBeenCalled();

    act(() => screen.getByRole('button', { name: 'Dismiss' }).blur());
    act(() => vi.advanceTimersByTime(5000));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('stays until closed without a time, and has no close button without onClose', () => {
    const onClose = vi.fn();
    const { rerender } = render(<Toast onClose={onClose}>2 couldn’t be read</Toast>);
    act(() => vi.advanceTimersByTime(60_000));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(onClose).toHaveBeenCalledOnce();

    rerender(<Toast>Scanning…</Toast>);
    expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull();
  });
});
