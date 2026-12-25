// Importing view.js registers the <foliate-view> element; it has no useful exports for us.
declare module '*/vendor/foliate-js/view.js';

declare module '*/vendor/foliate-js/epubcfi.js' {
  /** Negative, zero or positive, as `a` comes before, at or after `b` in the book. */
  export function compare(a: string, b: string): number;
  /** A range CFI's start (or end, `toEnd`); a CFI that is not a range, as it is. */
  export function collapse(cfi: string, toEnd?: boolean): string;
}

declare module '*/vendor/foliate-js/overlayer.js' {
  type Draw = (rects: DOMRectList, options?: { color?: string; width?: number }) => SVGElement;
  export const Overlayer: { highlight: Draw; underline: Draw; outline: Draw };
}
