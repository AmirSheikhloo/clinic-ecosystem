import { Icon } from "@/components/ui/Icon";

export function AppointmentNoteMarker() {
  return <span className="inline-flex shrink-0 align-middle text-[var(--ds-primary)]"
    title="یادداشت نوبت دارد" data-testid="appointment-note-marker">
    <Icon name="edit" size="sm" />
    <span className="sr-only">یادداشت نوبت دارد</span>
  </span>;
}
