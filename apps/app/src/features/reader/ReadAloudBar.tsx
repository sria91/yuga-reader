import { SETTING_LIMITS } from '@yuga/reader';
import type { ReadAloudStatus } from './useReadAloud.ts';

const icon = {
  'aria-hidden': true,
  viewBox: '0 0 24 24',
  className: 'h-5 w-5',
  fill: 'currentColor',
} as const;

/** A speaker, in the text's colour: the footer's Read aloud button. */
export function SpeakerIcon() {
  return (
    <svg
      {...icon}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" />
      <path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11" />
    </svg>
  );
}

const RATES: number[] = [];
for (
  let r = SETTING_LIMITS.speechRate.min;
  r <= SETTING_LIMITS.speechRate.max;
  r += SETTING_LIMITS.speechRate.step
)
  RATES.push(r);

const control = 'rounded-md p-2 hover:bg-current/10';

/** The controls while reading aloud, at the bottom of the reader. */
export function ReadAloudBar({
  status,
  rate,
  onPause,
  onResume,
  onPrev,
  onNext,
  onRate,
  onStop,
}: {
  status: Exclude<ReadAloudStatus, 'idle'>;
  rate: number;
  onPause: () => void;
  onResume: () => void;
  onPrev: () => void;
  onNext: () => void;
  onRate: (rate: number) => void;
  onStop: () => void;
}) {
  return (
    <div
      role="toolbar"
      aria-label="Read aloud"
      className="absolute bottom-3 left-1/2 z-20 flex -translate-x-1/2 items-center gap-0.5 rounded-full border border-current/15 bg-(--reader-bg) px-2 py-1 shadow-lg"
    >
      <button type="button" className={control} aria-label="Previous paragraph" onClick={onPrev}>
        <svg {...icon}>
          <path d="M6 5h2v14H6zM20 5v14L9.5 12z" />
        </svg>
      </button>
      {status === 'playing' ? (
        <button type="button" className={control} aria-label="Pause" onClick={onPause}>
          <svg {...icon}>
            <path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" />
          </svg>
        </button>
      ) : (
        <button type="button" className={control} aria-label="Resume" onClick={onResume}>
          <svg {...icon}>
            <path d="M7 4.5v15L19.5 12z" />
          </svg>
        </button>
      )}
      <button type="button" className={control} aria-label="Next paragraph" onClick={onNext}>
        <svg {...icon}>
          <path d="M16 5h2v14h-2zM4 5v14l10.5-7z" />
        </svg>
      </button>
      <label className="flex items-center px-1 text-sm">
        <span className="sr-only">Speed</span>
        <select
          value={rate}
          onChange={(e) => onRate(Number(e.target.value))}
          className="rounded-md bg-transparent px-1 py-1.5 text-sm font-medium hover:bg-current/10"
        >
          {RATES.map((r) => (
            <option key={r} value={r}>
              {r}×
            </option>
          ))}
        </select>
      </label>
      <button type="button" className={control} aria-label="Stop reading aloud" onClick={onStop}>
        <svg {...icon}>
          <path d="M6.5 6.5h11v11h-11z" />
        </svg>
      </button>
    </div>
  );
}
