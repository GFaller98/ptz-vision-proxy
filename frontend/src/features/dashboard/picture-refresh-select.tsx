import { ImageIcon, Pause } from 'lucide-react';

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

import { PICTURE_REFRESH_OPTIONS, usePictureRefresh, type PictureRefresh } from './picture-refresh';

/** Picture refresh picker in the dashboard header. Stored per browser. */
export function PictureRefreshSelect() {
  const [refresh, setRefresh] = usePictureRefresh();
  const Icon = refresh === 'paused' ? Pause : ImageIcon;
  const current = PICTURE_REFRESH_OPTIONS.find((option) => option.value === refresh);
  return (
    <Select value={refresh} onValueChange={(value) => setRefresh(value as PictureRefresh)}>
      <SelectTrigger size="sm" aria-label="Picture refresh" className="min-w-36">
        <Icon className="text-muted-foreground" aria-hidden />
        {/* Explicit children: the items carry a hint line that must not show in the trigger. */}
        <SelectValue>{current?.label}</SelectValue>
      </SelectTrigger>
      <SelectContent align="end" className="w-72">
        {PICTURE_REFRESH_OPTIONS.map((option) => (
          <SelectItem key={option.value} value={option.value} textValue={option.label}>
            <div className="flex flex-col gap-0.5">
              <span>{option.label}</span>
              {option.hint ? <span className="text-xs text-muted-foreground">{option.hint}</span> : null}
            </div>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
