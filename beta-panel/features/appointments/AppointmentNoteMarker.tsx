import { Icon } from "@/components/ui/Icon";

export function AppointmentNoteMarker() {
  return <span className="relative inline-flex shrink-0 align-middle text-[var(--ds-primary)]"
    title="یادداشت نوبت دارد" data-testid="appointment-note-marker">
    <Icon name="edit" size="sm" />
    <span aria-hidden="true" className="absolute -end-0.5 -top-0.5 size-1.5 rounded-full bg-red-600" />
    <span className="sr-only">یادداشت نوبت دارد</span>
  </span>;
}
