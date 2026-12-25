/** The reader header's icons, in the text's colour; shown alone on phones. */

const stroke = {
  'aria-hidden': true,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.75,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
} as const;

export function BackIcon({ className = 'h-5 w-5' }: { className?: string }) {
  return (
    <svg {...stroke} className={className}>
      <path d="M19 12H5M11 18l-6-6 6-6" />
    </svg>
  );
}

export function ContentsIcon({ className = 'h-5 w-5' }: { className?: string }) {
  return (
    <svg {...stroke} className={className}>
      <path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01" strokeWidth={2} />
    </svg>
  );
}

export function NotesIcon({ className = 'h-5 w-5' }: { className?: string }) {
  return (
    <svg {...stroke} className={className}>
      <path d="M7 3.5h7.5L19 8v11.5a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1v-15a1 1 0 0 1 1-1z" />
      <path d="M14 3.5V8.5h5M9 13h6M9 16.5h4" />
    </svg>
  );
}
