import type { ReactNode } from 'react';

/**
 * The three cards' shared surface: one labelled input/select and the card shell.
 *
 * The `data-inference-field` / `data-inference-field-error` attributes are the page's own
 * declaration of an editable field and its problem, so a browser scenario reads the same thing
 * the form shows. Every field is disabled while a request is in flight; there is no second
 * editing surface.
 */

export const inferenceInputClass =
  'w-full rounded-md border border-border bg-background px-2 py-1 text-sm text-foreground disabled:opacity-50';

type InferenceFieldProps = {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  error?: string | undefined;
  type?: 'text' | 'number' | 'password';
  disabled?: boolean;
  autoComplete?: string;
};

export function InferenceField({
  id,
  label,
  value,
  onChange,
  error,
  type = 'text',
  disabled = false,
  autoComplete,
}: InferenceFieldProps) {
  return (
    <label className="flex flex-col gap-1 text-xs text-muted-foreground">
      <span>{label}</span>
      <input
        type={type}
        inputMode={type === 'number' ? 'numeric' : undefined}
        autoComplete={autoComplete}
        className={inferenceInputClass}
        value={value}
        disabled={disabled}
        data-inference-field={id}
        aria-invalid={error !== undefined}
        onChange={(event) => onChange(event.target.value)}
      />
      {error !== undefined && (
        <span className="text-[11px] text-destructive" data-inference-field-error={id}>
          {error}
        </span>
      )}
    </label>
  );
}

type InferenceSelectProps = {
  id: string;
  label: string;
  value: string;
  options: ReadonlyArray<{ value: string; label: string }>;
  onChange: (value: string) => void;
  disabled?: boolean;
};

export function InferenceSelect({
  id,
  label,
  value,
  options,
  onChange,
  disabled = false,
}: InferenceSelectProps) {
  return (
    <label className="flex flex-col gap-1 text-xs text-muted-foreground">
      <span>{label}</span>
      <select
        className={inferenceInputClass}
        value={value}
        disabled={disabled}
        data-inference-field={id}
        onChange={(event) => onChange(event.target.value)}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>{option.label}</option>
        ))}
      </select>
    </label>
  );
}

type InferenceCardProps = {
  id: string;
  title: string;
  description: string;
  focused: boolean;
  children: ReactNode;
};

/** One of the three cards; `focused` marks the card the report panel's deep link asked for. */
export function InferenceCard({ id, title, description, focused, children }: InferenceCardProps) {
  return (
    <section
      data-inference-card={id}
      data-inference-focused={String(focused)}
      className={`space-y-3 rounded-md border p-3 ${
        focused
          ? 'border-primary/60 bg-primary/5 ring-2 ring-primary/30'
          : 'border-border/60'
      }`}
    >
      <div>
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</h3>
        <p className="mt-1 text-[11px] text-muted-foreground">{description}</p>
      </div>
      {children}
    </section>
  );
}
