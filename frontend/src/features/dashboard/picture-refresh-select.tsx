import { ImageIcon, Pause, Video } from 'lucide-react';

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

import {
  effectiveRefresh,
  PICTURE_REFRESH_OPTIONS,
  usePictureRefresh,
  type PictureRefresh,
} from './picture-refresh';

/**
 * Picture refresh picker in the dashboard header. Stored per browser. "Live" is listed only when some camera
 * streams through go2rtc and this browser can play it.
 */
export function PictureRefreshSelect({ liveAvailable }: { liveAvailable: boolean }) {
  const [stored, setRefresh] = usePictureRefresh();
  const refresh = effectiveRefresh(stored, liveAvailable);
  const Icon = refresh === 'paused' ? Pause : refresh === 'live' ? Video : ImageIcon;
  const options = PICTURE_REFRESH_OPTIONS.filter((option) => option.value !== 'live' || liveAvailable);
  const current = options.find((option) => option.value === refresh);
  return (
    <Select value={refresh} onValueChange={(value) => setRefresh(value as PictureRefresh)}>
      <SelectTrigger size="sm" aria-label="Picture refresh" className="min-w-36">
        <Icon className="text-muted-foreground" aria-hidden />
        {/* Explicit children: the items carry a hint line that must not show in the trigger. */}
        <SelectValue>{current?.label}</SelectValue>
      </SelectTrigger>
      <SelectContent align="end" className="w-72">
        {options.map((option) => (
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
