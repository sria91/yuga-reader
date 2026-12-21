import { SETTING_LIMITS, THEMES, type ReaderSettings } from '@yuga/reader';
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

export function SettingsPanel({
  settings,
  onChange,
  onClose,
}: {
  settings: ReaderSettings;
  onChange: (patch: Partial<ReaderSettings>) => void;
  onClose: () => void;
}) {
  const panel = usePanel<HTMLElement>(onClose);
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
          disabled={value <= limits.min}
          onClick={() => step(-1)}
        >
          −
        </button>
        <output aria-live="polite" className="w-12 text-center text-sm tabular-nums">
          {format(value)}
        </output>
        <button
          type="button"
          aria-label={increase}
          className={button}
          disabled={value >= limits.max}
          onClick={() => step(1)}
        >
          +
        </button>
      </div>
    </div>
  );
}
