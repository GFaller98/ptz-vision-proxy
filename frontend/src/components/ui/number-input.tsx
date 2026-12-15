import type { ComponentProps, ReactNode, Ref } from 'react';
import { NumberField as NumberFieldPrimitive } from '@base-ui/react/number-field';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { cn } from '@/lib/utils';

/**
 * Semantic presets for numeric entry. Each mode fixes the display format, the
 * default step and the unit adornment, so call sites only declare what the
 * value means, not how to render it.
 */
export type NumberInputMode =
  'integer' | 'decimal' | 'percentage' | 'pixels' | 'seconds' | 'milliseconds' | 'port';

interface ModePreset {
  format: Intl.NumberFormatOptions;
  step: number;
  prefix?: string;
  suffix?: string;
}

// Fraction digits are generous on purpose: the display must never round a
// prefilled value (e.g. 0.375) that a mere focus + blur would then commit
// back rounded.
const MODE_PRESETS: Record<NumberInputMode, ModePreset> = {
  integer: { format: { maximumFractionDigits: 0 }, step: 1 },
  decimal: { format: { maximumFractionDigits: 6 }, step: 1 },
  percentage: { format: { maximumFractionDigits: 4 }, step: 1, suffix: '%' },
  pixels: { format: { maximumFractionDigits: 1 }, step: 1, suffix: 'px' },
  seconds: { format: { maximumFractionDigits: 2 }, step: 0.1, suffix: 's' },
  milliseconds: { format: { maximumFractionDigits: 0 }, step: 10, suffix: 'ms' },
  // Ports never get a thousands separator.
  port: { format: { maximumFractionDigits: 0, useGrouping: false }, step: 1 },
};

export interface NumberInputProps extends Pick<
  ComponentProps<'input'>,
  | 'id'
  | 'name'
  | 'placeholder'
  | 'autoFocus'
  | 'aria-invalid'
  | 'aria-label'
  | 'aria-labelledby'
  | 'aria-describedby'
> {
  /** The numeric value. `null` means empty; the unit never lives in the value. */
  value: number | null | undefined;
  onChange?: (value: number | null) => void;
  onBlur?: () => void;
  mode?: NumberInputMode;
  min?: number;
  max?: number;
  step?: number;
  /** Step applied while holding Shift (defaults to 10x the step). */
  largeStep?: number;
  /** Maximum fraction digits; overrides the mode preset. */
  precision?: number;
  /** Text or node shown before the value. Overrides the mode default. */
  prefix?: ReactNode;
  /** Text or node shown after the value (e.g. "px", "s"). Overrides the mode default. */
  suffix?: ReactNode;
  /** Opt-in mouse wheel stepping while the input is focused and hovered. */
  wheel?: boolean;
  disabled?: boolean;
  readOnly?: boolean;
  required?: boolean;
  className?: string;
  /** Forwarded to the inner input so a form can focus it on error. */
  ref?: Ref<HTMLInputElement>;
}

/**
 * Numeric input: keeps a real number in state while the UI shows formatting,
 * unit adornments and stacked increment/decrement steppers. ArrowUp/Down step,
 * Shift steps by `largeStep`, Home/End jump to min/max, buttons repeat while
 * held. Invalid characters never commit.
 */
export function NumberInput({
  value,
  onChange,
  onBlur,
  mode = 'decimal',
  min,
  max,
  step,
  largeStep,
  precision,
  prefix,
  suffix,
  wheel = false,
  disabled,
  readOnly,
  required,
  className,
  id,
  name,
  placeholder,
  autoFocus,
  ref,
  ...aria
}: NumberInputProps) {
  const preset = MODE_PRESETS[mode];
  const format: Intl.NumberFormatOptions =
    precision === undefined
      ? preset.format
      : {
          ...preset.format,
          maximumFractionDigits: precision,
          ...(preset.format.minimumFractionDigits !== undefined
            ? { minimumFractionDigits: Math.min(preset.format.minimumFractionDigits, precision) }
            : {}),
        };
  const resolvedPrefix = prefix ?? preset.prefix;
  const resolvedSuffix = suffix ?? preset.suffix;
  const resolvedStep = step ?? preset.step;

  return (
    <NumberFieldPrimitive.Root
      value={value ?? null}
      onValueChange={(next) => onChange?.(next)}
      min={min}
      max={max}
      step={resolvedStep}
      largeStep={largeStep ?? resolvedStep * 10}
      format={format}
      locale="en-US"
      allowWheelScrub={wheel}
      disabled={disabled}
      readOnly={readOnly}
      required={required}
      name={name}
      className={cn('w-full min-w-0', className)}
    >
      <NumberFieldPrimitive.Group
        className={cn(
          'flex h-9 w-full min-w-0 items-stretch rounded-md border border-input bg-transparent shadow-xs transition-[color,box-shadow] dark:bg-input/30',
          'focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50',
          'has-[input[aria-invalid=true]]:border-destructive has-[input[aria-invalid=true]]:ring-destructive/20 dark:has-[input[aria-invalid=true]]:ring-destructive/40',
          'has-[input:disabled]:pointer-events-none has-[input:disabled]:opacity-50',
        )}
      >
        {resolvedPrefix != null ? (
          <span className="flex shrink-0 items-center pl-3 text-sm text-muted-foreground select-none">
            {resolvedPrefix}
          </span>
        ) : null}
        <NumberFieldPrimitive.Input
          ref={ref}
          id={id}
          placeholder={placeholder}
          autoFocus={autoFocus}
          onBlur={onBlur}
          className={cn(
            'w-full min-w-0 flex-1 bg-transparent py-1 text-base tabular-nums outline-none md:text-sm',
            'selection:bg-primary selection:text-primary-foreground placeholder:text-muted-foreground',
            'disabled:cursor-not-allowed',
            resolvedPrefix != null ? 'pl-2' : 'pl-3',
            resolvedSuffix != null ? 'pr-2' : 'pr-1',
          )}
          {...aria}
        />
        {resolvedSuffix != null ? (
          <span className="flex shrink-0 items-center pr-1.5 text-sm text-muted-foreground select-none">
            {resolvedSuffix}
          </span>
        ) : null}
        <div className="m-1 flex shrink-0 flex-col overflow-hidden rounded-sm border border-input bg-muted/30">
          <NumberFieldPrimitive.Increment
            tabIndex={-1}
            aria-label="Increase"
            className="flex flex-1 cursor-pointer items-center justify-center border-b border-input px-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <ChevronUp className="size-3" />
          </NumberFieldPrimitive.Increment>
          <NumberFieldPrimitive.Decrement
            tabIndex={-1}
            aria-label="Decrease"
            className="flex flex-1 cursor-pointer items-center justify-center px-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <ChevronDown className="size-3" />
          </NumberFieldPrimitive.Decrement>
        </div>
      </NumberFieldPrimitive.Group>
    </NumberFieldPrimitive.Root>
  );
}
