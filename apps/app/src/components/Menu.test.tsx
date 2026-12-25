import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Menu } from './Menu.tsx';

function setup() {
  const chosen = vi.fn();
  const behind = vi.fn();
  render(
    <>
      <button type="button" onClick={behind}>
        Behind
      </button>
      <Menu label="More" buttonClassName="" items={[{ label: 'Export', onSelect: chosen }]} />
    </>,
  );
  return { chosen, behind };
}

describe('Menu', () => {
  it('closes on a click elsewhere without pressing what is there', async () => {
    const { behind } = setup();
    await userEvent.click(screen.getByRole('button', { name: 'More' }));
    expect(screen.getByRole('menu')).toBeInTheDocument();

    await userEvent.click(screen.getByTestId('menu-backdrop'));
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(behind).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: 'Behind' }));
    expect(behind).toHaveBeenCalledOnce();
  });

  it('runs the item chosen, and closes with Escape giving focus back', async () => {
    const { chosen } = setup();
    const more = screen.getByRole('button', { name: 'More' });
    await userEvent.click(more);
    await userEvent.click(screen.getByRole('menuitem', { name: 'Export' }));
    expect(chosen).toHaveBeenCalledOnce();

    await userEvent.click(more);
    expect(screen.getByRole('menuitem', { name: 'Export' })).toHaveFocus();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(more).toHaveFocus();
  });
});
