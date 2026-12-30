/**
 * Stable booking request identity + idempotency key cache for reception desk.
 * Acknowledgement state and conflict IDs are part of the fingerprint.
 */

export type BookingIntent = {
  patientId: string;
  serviceId: string;
  departmentId?: string;
  resourceIds: string[];
  startLocal: string;
  durationMinutes: number;
  acknowledgeOverlap: boolean;
  acknowledgedConflictIds: string[];
  immediateCheckIn?: boolean;
  waitlistEntryId?: string;
  acknowledgePreferredWindow?: boolean;
};

export type ReceptionStockPlan = { expected_bom_version: string | null; items: {item_id: string; quantity_scaled: number}[] };

export type CourseChoice = {course_id?:string;sessions?:number;policy_version?:number;new_group?:string};
export type GroupLineIntent = {
  course?:CourseChoice;
  note?:string;
  confirmVisit?:boolean;
  stockPlan?: ReceptionStockPlan;
  clientLineId: string;
  serviceId: string;
  departmentId?: string;
  resourceIds: string[];
  startLocal: string;
  durationMinutes: number;
  acknowledgeOverlap: boolean;
  acknowledgedConflictIds: string[];
};

export type GroupBookingIntent = {
  patientId: string;
  lines: GroupLineIntent[];
  immediateCheckIn?: boolean;
};

export function bookingFingerprint(intent: BookingIntent): string {
  const normalized = [
    intent.patientId,
    intent.serviceId,
    intent.departmentId ?? "",
    [...intent.resourceIds].sort().join(","),
    intent.startLocal,
    String(intent.durationMinutes),
    intent.acknowledgeOverlap ? "1" : "0",
    [...intent.acknowledgedConflictIds].sort().join(","),
    intent.immediateCheckIn ? "1" : "0",
    intent.waitlistEntryId ?? "",
    intent.acknowledgePreferredWindow ? "1" : "0",
  ].join("|");
  return hashFingerprint(`desk-${normalized}`);
}

export function groupBookingFingerprint(intent: GroupBookingIntent): string {
  const lines = [...intent.lines]
    .map((line) =>
      [
        line.clientLineId,
        line.serviceId,
        line.departmentId ?? "",
        [...line.resourceIds].sort().join(","),
        line.startLocal,
        String(line.durationMinutes),
        line.acknowledgeOverlap ? "1" : "0",
        [...line.acknowledgedConflictIds].sort().join(","),
        JSON.stringify([line.course,line.note,line.confirmVisit]),
        line.stockPlan ? JSON.stringify({...line.stockPlan,items:[...line.stockPlan.items].sort((a,b)=>a.item_id.localeCompare(b.item_id))}) : "",
      ].join("~"),
    )
    .sort()
    .join(";");
  const normalized = [
    intent.patientId,
    lines,
    intent.immediateCheckIn ? "1" : "0",
  ].join("|");
  return hashFingerprint(`group-${normalized}`);
}

function hashFingerprint(normalized: string): string {
  let hash = 0;
  for (let i = 0; i < normalized.length; i += 1) {
    hash = (hash * 31 + normalized.charCodeAt(i)) >>> 0;
  }
  return `desk-${hash.toString(16)}-${normalized.length}`;
}

export class IdempotencyKeyStore {
  private readonly cache = new Map<string, string>();

  keyFor(intent: BookingIntent, createId: () => string = () => crypto.randomUUID()): string {
    return this.keyForFingerprint(bookingFingerprint(intent), createId);
  }

  keyForGroup(
    intent: GroupBookingIntent,
    createId: () => string = () => crypto.randomUUID(),
  ): string {
    return this.keyForFingerprint(groupBookingFingerprint(intent), createId);
  }

  private keyForFingerprint(fingerprint: string, createId: () => string): string {
    const existing = this.cache.get(fingerprint);
    if (existing) return existing;
    const created = createId();
    this.cache.set(fingerprint, created);
    return created;
  }

  clear(): void {
    this.cache.clear();
  }

  size(): number {
    return this.cache.size;
  }
}

/** Conflict ids ordered for stable fingerprints / ack payloads. */
export function sortedConflictIds(
  conflicts: Array<{ appointment_id: string }>,
): string[] {
  return conflicts.map((c) => c.appointment_id).sort();
}
