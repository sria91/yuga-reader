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

/** Two devices' changes going both ways. */
export function SyncIcon({ className = size }: IconProps) {
  return (
    <svg {...stroke} className={className}>
      <path d="M4.5 9.5h13l-3.5-3.5" />
      <path d="M19.5 14.5h-13l3.5 3.5" />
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

export function DrawerIcon({ className = size }: IconProps) {
  return (
    <svg {...stroke} className={className}>
      <path d="M4.5 6.5h15M4.5 12h15M4.5 17.5h15" />
    </svg>
  );
}

export function BooksIcon({ className = itemSize }: IconProps) {
  return (
    <svg {...stroke} className={className}>
      <path d="M5 4.5h3.5v15H5zM10.5 4.5H14v15h-3.5zM15.5 5.5l3.2-.8 3 13.6-3.2.8z" />
    </svg>
  );
}

export function CollectionIcon({ className = itemSize }: IconProps) {
  return (
    <svg {...stroke} className={className}>
      <path d="M6.5 4.5h11v15l-5.5-3.5-5.5 3.5z" />
    </svg>
  );
}

export function SmartCollectionIcon({ className = itemSize }: IconProps) {
  return (
    <svg {...stroke} className={className}>
      <path d="M12 3.5l1.9 5.1 5.1 1.9-5.1 1.9L12 17.5l-1.9-5.1L5 10.5l5.1-1.9zM18 16l.8 2.2L21 19l-2.2.8L18 22l-.8-2.2L15 19l2.2-.8z" />
    </svg>
  );
}

export function PlusIcon({ className = itemSize }: IconProps) {
  return (
    <svg {...stroke} className={className}>
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

export function PencilIcon({ className = itemSize }: IconProps) {
  return (
    <svg {...stroke} className={className}>
      <path d="M15.5 5.5l3 3L9 18H6v-3zM13.5 7.5l3 3" />
    </svg>
  );
}

export function SearchIcon({ className = size }: IconProps) {
  return (
    <svg {...stroke} className={className}>
      <circle cx="10.5" cy="10.5" r="6" />
      <path d="m15 15 4.5 4.5" />
    </svg>
  );
}

export function SortIcon({ className = size }: IconProps) {
  return (
    <svg {...stroke} className={className}>
      <path d="M8 4.5v15M4.5 16 8 19.5l3.5-3.5M16 19.5v-15M12.5 8 16 4.5 19.5 8" />
    </svg>
  );
}

export function FilterIcon({ className = size }: IconProps) {
  return (
    <svg {...stroke} className={className}>
      <path d="M4.5 6h15M7.5 12h9M10.5 18h3" />
    </svg>
  );
}

export function GridIcon({ className = size }: IconProps) {
  return (
    <svg {...stroke} className={className}>
      <rect x="4.5" y="4.5" width="6" height="6" rx="1" />
      <rect x="13.5" y="4.5" width="6" height="6" rx="1" />
      <rect x="4.5" y="13.5" width="6" height="6" rx="1" />
      <rect x="13.5" y="13.5" width="6" height="6" rx="1" />
    </svg>
  );
}

export function ListIcon({ className = size }: IconProps) {
  return (
    <svg {...stroke} className={className}>
      <path d="M9 6h10.5M9 12h10.5M9 18h10.5M4.5 6h.01M4.5 12h.01M4.5 18h.01" />
    </svg>
  );
}
