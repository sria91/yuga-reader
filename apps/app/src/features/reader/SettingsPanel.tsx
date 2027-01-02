import {
  PAGE_ZOOM_LIMITS,
  SETTING_LIMITS,
  THEMES,
  type OpenedBook,
  type ReaderSettings,
} from '@yuga/reader';
import type { ReactNode } from 'react';
import { usePanel } from './usePanel.ts';

type Limits = (typeof SETTING_LIMITS)[keyof typeof SETTING_LIMITS];

const THEME_OPTIONS = [
  { value: 'light', label: 'Light' },
  { value: 'sepia', label: 'Sepia' },
  { value: 'dark', label: 'Dark' },
] as const;

const FONT_OPTIONS = [
  { value: 'original', label: 'Book' },
  { value: 'serif', label: 'Serif' },
  { value: 'sans-serif', label: 'Sans' },
  { value: 'monospace', label: 'Mono' },
] as const;

const FLOW_OPTIONS = [
  { value: 'paginated', label: 'Pages' },
  { value: 'scrolled', label: 'Scroll' },
] as const;

const FIT_OPTIONS = [
  { value: 'fit-page', label: 'Fit page' },
  { value: 'fit-width', label: 'Fit width' },
] as const;

/**
 * The reader's settings for the book open. A book of fixed pages (a PDF, a
 * comic) has no text to restyle: it gets zoom instead, and a PDF can have its
 * pages darkened with the theme.
 */
export function SettingsPanel({
  settings,
  book,
  onChange,
  onZoom,
  onClose,
}: {
  settings: ReaderSettings;
  book: Pick<OpenedBook, 'layout' | 'format'> | null;
  onChange: (patch: Partial<ReaderSettings>) => void;
  /** One zoom step in (1) or out (-1). */
  onZoom: (step: 1 | -1) => void;
  onClose: () => void;
}) {
  const panel = usePanel<HTMLElement>(onClose);
  const fixed = book?.layout === 'fixed';
  const zoom = settings.pageZoom;
  return (
    <div className="absolute inset-0 z-10">
      <button
        type="button"
        aria-label="Close reading settings"
        className="absolute inset-0 bg-black/10"
        onClick={onClose}
      />
      <section
        ref={panel}
        tabIndex={-1}
        aria-label="Reading settings"
        className="absolute top-2 right-2 flex w-80 max-w-[calc(100%-1rem)] flex-col gap-4 rounded-lg border border-current/15 bg-(--reader-bg) p-4 shadow-xl"
      >
        <Choice
          legend="Theme"
          name="theme"
          options={THEME_OPTIONS}
          value={settings.theme}
          onChange={(theme) => onChange({ theme })}
          swatch={(v) => (
            <span
              aria-hidden
              className="inline-block size-4 rounded-full border border-stone-400"
              style={{ background: THEMES[v].background }}
            />
          )}
        />
        {fixed && (
          <>
            <Choice
              legend="Zoom"
              name="zoom"
              options={FIT_OPTIONS}
              value={typeof zoom === 'number' ? ('' as never) : zoom}
              onChange={(pageZoom) => onChange({ pageZoom })}
            />
            <Steps
              label="Page size"
              value={typeof zoom === 'number' ? `${zoom}%` : 'Fitted'}
              decrease="Zoom out"
              increase="Zoom in"
              canDecrease={typeof zoom !== 'number' || zoom > PAGE_ZOOM_LIMITS.min}
              canIncrease={typeof zoom !== 'number' || zoom < PAGE_ZOOM_LIMITS.max}
              onStep={onZoom}
            />
          </>
        )}
        {book?.format === 'pdf' && settings.theme !== 'light' && (
          <label className="flex cursor-pointer items-center justify-between gap-2 text-sm">
            <span>
              Darken pages
              <span className="block text-xs opacity-70">
                The page in the theme’s colours, pictures too
              </span>
            </span>
            <input
              type="checkbox"
              checked={settings.darkenPages}
              onChange={(e) => onChange({ darkenPages: e.target.checked })}
              className="size-4 accent-current"
            />
          </label>
        )}
        {!fixed && (
          <>
            <Choice
              legend="Font"
              name="font"
              options={FONT_OPTIONS}
              value={settings.fontFamily}
              onChange={(fontFamily) => onChange({ fontFamily })}
            />
            <Stepper
              label="Text size"
              value={settings.fontScale}
              limits={SETTING_LIMITS.fontScale}
              format={(v) => `${v}%`}
              decrease="Smaller text"
              increase="Larger text"
              onChange={(fontScale) => onChange({ fontScale })}
            />
            <Stepper
              label="Line spacing"
              value={settings.lineHeight}
              limits={SETTING_LIMITS.lineHeight}
              format={(v) => v.toFixed(1)}
              decrease="Tighter lines"
              increase="Looser lines"
              onChange={(lineHeight) => onChange({ lineHeight })}
            />
            <Stepper
              label="Margins"
              value={settings.marginPct}
              limits={SETTING_LIMITS.marginPct}
              format={(v) => `${v}%`}
              decrease="Narrower margins"
              increase="Wider margins"
              onChange={(marginPct) => onChange({ marginPct })}
            />
            <Choice
              legend="Layout"
              name="flow"
              options={FLOW_OPTIONS}
              value={settings.flow}
              onChange={(flow) => onChange({ flow })}
            />
          </>
        )}
      </section>
    </div>
  );
}

function Choice<T extends string>({
  legend,
  name,
  options,
  value,
  onChange,
  swatch,
}: {
  legend: string;
  name: string;
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  swatch?: (value: T) => ReactNode;
}) {
  return (
    <fieldset>
      <legend className="mb-1.5 text-xs font-medium opacity-70">{legend}</legend>
      <div className="flex rounded-md bg-current/10 p-0.5">
        {options.map((o) => (
          <label
            key={o.value}
            className="flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded px-2 py-1.5 text-sm has-checked:bg-(--reader-bg) has-checked:font-semibold has-checked:shadow-sm has-focus-visible:outline-2"
          >
            <input
              type="radio"
              name={name}
              value={o.value}
              checked={value === o.value}
              onChange={() => onChange(o.value)}
              className="sr-only"
            />
            {swatch?.(o.value)}
            {o.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function Stepper({
  label,
  value,
  limits,
  format,
  decrease,
  increase,
  onChange,
}: {
  label: string;
  value: number;
  limits: Limits;
  format: (v: number) => string;
  decrease: string;
  increase: string;
  onChange: (v: number) => void;
}) {
  const step = (dir: 1 | -1) => {
    const next = Math.round((value + dir * limits.step) * 100) / 100;
    onChange(Math.min(limits.max, Math.max(limits.min, next)));
  };
  return (
    <Steps
      label={label}
      value={format(value)}
      decrease={decrease}
      increase={increase}
      canDecrease={value > limits.min}
      canIncrease={value < limits.max}
      onStep={step}
    />
  );
}

function Steps({
  label,
  value,
  decrease,
  increase,
  canDecrease,
  canIncrease,
  onStep,
}: {
  label: string;
  value: string;
  decrease: string;
  increase: string;
  canDecrease: boolean;
  canIncrease: boolean;
  onStep: (dir: 1 | -1) => void;
}) {
  const button =
    'size-8 rounded-md bg-current/10 text-base font-medium hover:bg-current/20 disabled:opacity-40';
  return (
    <div role="group" aria-label={label} className="flex items-center justify-between gap-2">
      <span className="text-xs font-medium opacity-70">{label}</span>
      <div className="flex items-center gap-2">
        <button
          type="button"
          aria-label={decrease}
          className={button}
          disabled={!canDecrease}
          onClick={() => onStep(-1)}
        >
          −
        </button>
        <output aria-live="polite" className="w-14 text-center text-sm tabular-nums">
          {value}
        </output>
        <button
          type="button"
          aria-label={increase}
          className={button}
          disabled={!canIncrease}
          onClick={() => onStep(1)}
        >
          +
        </button>
      </div>
    </div>
  );
}
