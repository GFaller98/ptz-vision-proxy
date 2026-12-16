import { useState, type ReactNode } from 'react';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Spinner } from '@/components/ui/spinner';

export interface PromptDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  label: string;
  initialValue?: string;
  placeholder?: string;
  submitLabel?: string;
  maxLength?: number;
  /** Return an error message to keep the dialog open, or a promise; a rejection keeps it open too. */
  onSubmit: (value: string) => void | string | Promise<unknown>;
}

/** Asks for one line of text (rename a preset, name a new view). */
export function PromptDialog({ open, onOpenChange, title, description, ...form }: PromptDialogProps) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent className="sm:max-w-md">
        {/* Mounted only while open, so every opening starts from initialValue. */}
        <PromptForm
          {...form}
          title={title}
          description={description}
          onBusy={setBusy}
          onDone={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  );
}

interface PromptFormProps extends Omit<PromptDialogProps, 'open' | 'onOpenChange'> {
  onBusy: (busy: boolean) => void;
  onDone: () => void;
}

function PromptForm({
  title,
  description,
  label,
  initialValue = '',
  placeholder,
  submitLabel = 'Save',
  maxLength = 100,
  onSubmit,
  onBusy,
  onDone,
}: PromptFormProps) {
  const [value, setValue] = useState(initialValue);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusyState] = useState(false);
  const setBusy = (next: boolean) => {
    setBusyState(next);
    onBusy(next);
  };

  const submit = async () => {
    const trimmed = value.trim();
    if (!trimmed) {
      setError('Please enter a name');
      return;
    }
    setBusy(true);
    try {
      const result = await onSubmit(trimmed);
      if (typeof result === 'string') {
        setError(result);
        return;
      }
      onDone();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        {description ? <DialogDescription>{description}</DialogDescription> : null}
      </DialogHeader>
      <div className="grid gap-2">
        <Label htmlFor="prompt-value">{label}</Label>
        <Input
          id="prompt-value"
          value={value}
          onChange={(event) => setValue(event.target.value)}
          placeholder={placeholder}
          maxLength={maxLength}
          aria-invalid={error ? true : undefined}
          autoFocus
        />
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone} disabled={busy}>
          Cancel
        </Button>
        <Button type="submit" disabled={busy}>
          {busy ? <Spinner /> : null}
          {submitLabel}
        </Button>
      </DialogFooter>
    </form>
  );
}
