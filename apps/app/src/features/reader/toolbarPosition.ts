interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

const GAP = 8;

/**
 * Where the selection toolbar goes in the reader (`bounds`), given the text's
 * `rect` and the bar's `size`.
 *
 * By the text: above it if there is room, else below; never off either side.
 *
 * Docked, for selections on touch screens: the system puts its own menu
 * (Copy, Look Up…) by the selection there, and a page can't move or hide it.
 * So the bar goes to the bottom of the reader, or to the top when the
 * selection reaches into the bottom part, clear of both.
 */
export function toolbarPosition(
  rect: Box,
  bounds: { width: number; height: number },
  size: { width: number; height: number },
  docked: boolean,
): { top: number; left: number } {
  if (docked) {
    const bottom = bounds.height - size.height - GAP;
    const top = rect.top + rect.height > bounds.height * 0.6 ? GAP : bottom;
    return { top: Math.max(0, top), left: Math.max(GAP, (bounds.width - size.width) / 2) };
  }
  const above = rect.top - size.height - GAP;
  const top = Math.max(
    0,
    above >= 0 ? above : Math.min(rect.top + rect.height + GAP, bounds.height - size.height),
  );
  const centre = rect.left + rect.width / 2 - size.width / 2;
  const left = Math.max(GAP, Math.min(centre, bounds.width - size.width - GAP));
  return { top, left };
}
