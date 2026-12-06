import { Icon } from "@/components/ui/Icon";
import { IconTooltip } from "@/components/ui/IconTooltip";

export function AppointmentNoteMarker({ onOpen }: { onOpen?: () => void }) {
  if (onOpen) return <IconTooltip description="یادداشت فعال برای این نوبت ثبت شده است."
    className="ds-appointment-note-icon ds-appointment-note-button" icon="note" tone="info"
    aria-label="باز کردن یادداشت‌های نوبت" onClick={onOpen}
    data-testid="appointment-note-marker" tooltipTestId="appointment-note-tooltip" />;
  return <span className="ds-appointment-note-icon" data-testid="appointment-note-marker">
    <Icon name="note" size="sm" />
    <span className="sr-only">یادداشت فعال برای نوبت ثبت شده است.</span>
  </span>;
}
