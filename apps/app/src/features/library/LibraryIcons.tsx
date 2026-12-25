/** The library toolbar's icons, in the text's colour; shown alone on phones. */

const stroke = {
  'aria-hidden': true,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.75,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
} as const;

type IconProps = { className?: string };
const size = 'h-4 w-4 shrink-0 max-sm:h-5 max-sm:w-5';

export function RescanIcon({ className = size }: IconProps) {
  return (
    <svg {...stroke} className={className}>
      <path d="M19.5 11A7.5 7.5 0 0 0 5.6 7.5M4.5 4v4h4" />
      <path d="M4.5 13a7.5 7.5 0 0 0 13.9 3.5M19.5 20v-4h-4" />
    </svg>
  );
}

export function StopIcon({ className = size }: IconProps) {
  return (
    <svg {...stroke} className={className}>
      <rect x="6.5" y="6.5" width="11" height="11" rx="1.5" />
    </svg>
  );
}

export function ImportIcon({ className = size }: IconProps) {
  return (
    <svg {...stroke} className={className}>
      <path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M5 19.5h14" />
    </svg>
  );
}

export function FolderIcon({ className = size }: IconProps) {
  return (
    <svg {...stroke} className={className}>
      <path d="M3.5 7a1.5 1.5 0 0 1 1.5-1.5h4l2 2h8A1.5 1.5 0 0 1 20.5 9v8.5A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5z" />
    </svg>
  );
}

export function MoreIcon({ className = size }: IconProps) {
  return (
    <svg {...stroke} className={className}>
      <path d="M5.5 12h.01M12 12h.01M18.5 12h.01" strokeWidth={3} />
    </svg>
  );
}

export function SelectIcon({ className = size }: IconProps) {
  return (
    <svg {...stroke} className={className}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="m8.5 12.5 2.5 2.5 4.5-5" />
    </svg>
  );
}

/** For menu items: always small. */
const itemSize = 'h-4 w-4 shrink-0 opacity-80';

export function StatsIcon({ className = itemSize }: IconProps) {
  return (
    <svg {...stroke} className={className}>
      <path d="M4.5 19.5h15M7.5 16v-4M12 16V7M16.5 16v-6" />
    </svg>
  );
}

export function MarkdownFileIcon({ className = itemSize }: IconProps) {
  return (
    <svg {...stroke} className={className}>
      <path d="M7 3.5h7.5L19 8v11.5a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1v-15a1 1 0 0 1 1-1z" />
      <path d="M14 3.5V8.5h5M9 13h6M9 16.5h4" />
    </svg>
  );
}

export function JsonFileIcon({ className = itemSize }: IconProps) {
  return (
    <svg {...stroke} className={className}>
      <path d="M9 4.5c-1.8 0-2.5.8-2.5 2.5v2.2c0 1.4-.6 2.3-2 2.8 1.4.5 2 1.4 2 2.8V17c0 1.7.7 2.5 2.5 2.5" />
      <path d="M15 4.5c1.8 0 2.5.8 2.5 2.5v2.2c0 1.4.6 2.3 2 2.8-1.4.5-2 1.4-2 2.8V17c0 1.7-.7 2.5-2.5 2.5" />
    </svg>
  );
}
