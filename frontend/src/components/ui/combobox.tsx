import { useMemo, useState, type ReactNode } from 'react';
import { Check, ChevronsUpDown, Loader2, X } from 'lucide-react';

import { Button } from '@/components/ui/button';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandPopoverContent,
  CommandSeparator,
} from '@/components/ui/command';
import { Popover, PopoverTrigger } from '@/components/ui/popover';
import { TruncatedText } from '@/components/ui/truncated-text';
import { matchesSearch, normalizeSearchText } from '@/lib/search';
import { cn } from '@/lib/utils';

export interface ComboboxOption {
  value: string;
  label: string;
  /** Extra text the search also matches (aliases, driver id), never shown. */
  keywords?: string;
  /** Muted second line under the label. */
  description?: string;
  /** Group heading. Groups render in the order they first appear in `options`. */
  group?: string;
  /** Small node at the end of the row, e.g. a "Tested" badge. */
  badge?: ReactNode;
}

/** Row pinned under the options, fed with the current search text. */
export interface ComboboxAction {
  key: string;
  label: string;
  icon?: ReactNode;
  onSelect: (query: string) => void;
}

export interface ComboboxProps {
  options: ComboboxOption[];
  /** Second list after a separator, under `secondaryHeading`. */
  secondaryOptions?: ComboboxOption[];
  secondaryHeading?: string;
  value: string | undefined;
  onChange: (value: string | undefined) => void;
  placeholder?: string;
  searchPlaceholder?: string;
  emptyLabel?: string;
  /** Shows a busy row instead of options while the data loads. */
  loading?: boolean;
  /** Shows an inline clear button when a value is selected. */
  clearable?: boolean;
  disabled?: boolean;
  id?: string;
  'aria-invalid'?: boolean;
  className?: string;
  /** Actions listed after the options, built from the search text. */
  actions?: (query: string) => ComboboxAction[];
  /** Trigger text when no option matches the value but the field still holds one. */
  fallbackLabel?: string;
}

const NO_OPTIONS: ComboboxOption[] = [];

/** Splits options into groups, keeping the order in which each group first appears. */
function groupOptions(list: ComboboxOption[]): { heading: string | undefined; options: ComboboxOption[] }[] {
  const groups = new Map<string, ComboboxOption[]>();
  for (const option of list) {
    const key = option.group ?? '';
    const bucket = groups.get(key);
    if (bucket) bucket.push(option);
    else groups.set(key, [option]);
  }
  return [...groups].map(([heading, options]) => ({ heading: heading || undefined, options }));
}

/**
 * Single-select searchable combobox: click opens a popover, typing filters
 * (accent-insensitive, matching labels and keywords), arrows navigate and
 * Enter or click selects. Use it whenever the user picks from a dataset; keep
 * plain Select for short fixed lists where search adds nothing.
 *
 * Safe inside a Dialog: the popover is non-modal and stops wheel and touch
 * events before the dialog's scroll lock sees them (see popover.tsx).
 */
export function Combobox({
  options,
  secondaryOptions = NO_OPTIONS,
  secondaryHeading,
  value,
  onChange,
  placeholder = 'Select…',
  searchPlaceholder = 'Search…',
  emptyLabel = 'No results.',
  loading = false,
  clearable = false,
  disabled = false,
  id,
  className,
  actions,
  fallbackLabel,
  ...props
}: ComboboxProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');

  const selected = useMemo(
    () =>
      options.find((option) => option.value === value) ??
      secondaryOptions.find((option) => option.value === value),
    [options, secondaryOptions, value],
  );

  const query = search.trim();
  const [filtered, filteredSecondary] = useMemo(() => {
    if (!query) return [options, secondaryOptions];
    const normalized = normalizeSearchText(query);
    // Rank so an exact value hit beats a word-prefix hit beats a plain
    // substring hit: the first highlighted option is the one Enter picks.
    const rank = (option: ComboboxOption) => {
      if (normalizeSearchText(option.value) === normalized) return 0;
      const haystack = normalizeSearchText(`${option.label} ${option.keywords ?? ''}`);
      return haystack.split(/\s+/).some((word) => word.startsWith(normalized)) ? 1 : 2;
    };
    const rankList = (list: ComboboxOption[]) =>
      list
        .filter((option) => matchesSearch(`${option.label} ${option.keywords ?? ''}`, query))
        .map((option, index) => ({ option, index, rank: rank(option) }))
        .sort((a, b) => a.rank - b.rank || a.index - b.index)
        .map((entry) => entry.option);
    return [rankList(options), rankList(secondaryOptions)];
  }, [options, secondaryOptions, query]);

  // While searching, ranking decides the order, so groups collapse into one list.
  const groups = useMemo(
    () => (query ? [{ heading: undefined, options: filtered }] : groupOptions(filtered)),
    [filtered, query],
  );

  const handleOpenChange = (next: boolean) => {
    if (next) setSearch('');
    setOpen(next);
  };

  const renderItem = (option: ComboboxOption) => (
    <CommandItem
      key={option.value}
      value={option.value}
      onSelect={() => {
        onChange(option.value);
        setOpen(false);
      }}
    >
      <Check className={cn('size-4', option.value === value ? 'opacity-100' : 'opacity-0')} />
      {option.description ? (
        <span className="flex min-w-0 flex-1 flex-col">
          <TruncatedText text={option.label} className="min-w-0" />
          <span className="truncate text-xs text-muted-foreground">{option.description}</span>
        </span>
      ) : (
        <TruncatedText text={option.label} className="min-w-0 flex-1" />
      )}
      {option.badge ? <span className="ml-2 shrink-0">{option.badge}</span> : null}
    </CommandItem>
  );
  const actionRows = loading || !actions ? [] : actions(query);
  const triggerLabel = selected?.label ?? fallbackLabel;

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          aria-invalid={props['aria-invalid']}
          id={id}
          disabled={disabled}
          className={cn(
            // shrink + min-w-0 override the Button base's shrink-0 so the
            // trigger never blows out of a grid column; the label truncates.
            'w-full min-w-0 shrink justify-between font-normal',
            !triggerLabel && 'text-muted-foreground',
            className,
          )}
        >
          <TruncatedText text={triggerLabel ?? placeholder} className="min-w-0 flex-1 text-left" />
          <span className="flex shrink-0 items-center gap-1">
            {clearable && triggerLabel && !disabled ? (
              <span
                role="button"
                tabIndex={-1}
                aria-label="Clear selection"
                className="rounded-sm p-0.5 opacity-60 hover:opacity-100"
                onPointerDown={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  onChange(undefined);
                }}
              >
                <X className="size-3.5" />
              </span>
            ) : null}
            <ChevronsUpDown className="size-3.5 opacity-50" />
          </span>
        </Button>
      </PopoverTrigger>
      {/* Grows to the content: the trigger width is the floor, the viewport
          minus the gutter is the ceiling. */}
      <CommandPopoverContent>
        <Command shouldFilter={false}>
          <CommandInput placeholder={searchPlaceholder} value={search} onValueChange={setSearch} />
          <CommandList>
            {loading ? (
              <div
                role="status"
                aria-live="polite"
                className="flex items-center gap-2 px-3 py-2.5 text-sm text-muted-foreground"
              >
                <Loader2 className="size-4 animate-spin" aria-hidden />
                Loading…
              </div>
            ) : (
              <CommandEmpty>{actionRows.length > 0 ? null : emptyLabel}</CommandEmpty>
            )}
            {loading
              ? null
              : groups.map((group, index) => (
                  <CommandGroup key={group.heading ?? `group-${index}`} heading={group.heading}>
                    {group.options.map(renderItem)}
                  </CommandGroup>
                ))}
            {!loading && filteredSecondary.length > 0 ? (
              <>
                <CommandSeparator />
                <CommandGroup heading={secondaryHeading}>{filteredSecondary.map(renderItem)}</CommandGroup>
              </>
            ) : null}
            {actionRows.length > 0 ? (
              <>
                {filtered.length + filteredSecondary.length > 0 ? <CommandSeparator /> : null}
                <CommandGroup>
                  {actionRows.map((action) => (
                    <CommandItem
                      key={action.key}
                      value={`__action__${action.key}`}
                      onSelect={() => {
                        setOpen(false);
                        action.onSelect(query);
                      }}
                    >
                      {action.icon}
                      <span className="min-w-0 flex-1 truncate">{action.label}</span>
                    </CommandItem>
                  ))}
                </CommandGroup>
              </>
            ) : null}
          </CommandList>
        </Command>
      </CommandPopoverContent>
    </Popover>
  );
}
