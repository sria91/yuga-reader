/**
 * A PDF's own page numbers ("page labels"): the numbers printed on its pages,
 * such as roman numerals for the front matter and 1 where the text begins.
 * Yuga counts pages from 1 as well, so both are shown where they differ.
 */

/** The printed name of page `page` (from 1), or its number if the PDF names none. */
export function pageName(page: number, labels?: readonly string[] | null): string {
  return labels?.[page - 1]?.trim() || String(page);
}

/**
 * The page (from 1) that `input` names: a printed page name first ("xii",
 * "12", "A-3", in any case), else a page number counted from 1. Null if
 * neither is in the book.
 */
export function findPage(
  input: string,
  count: number,
  labels?: readonly string[] | null,
): number | null {
  const wanted = input.trim().toLowerCase();
  if (!wanted) return null;
  if (labels) {
    const at = labels.findIndex((label) => label.trim().toLowerCase() === wanted);
    if (at >= 0) return at + 1;
  }
  if (!/^\d+$/.test(wanted)) return null;
  const page = Number(wanted);
  return page >= 1 && page <= count ? page : null;
}

/** pdf.js's labels, kept only if they say something counting from 1 doesn't. */
export function usefulLabels(labels: readonly string[] | null, count: number): string[] | null {
  if (!labels || labels.length !== count) return null;
  return labels.some((label, i) => label.trim() !== String(i + 1)) ? [...labels] : null;
}
