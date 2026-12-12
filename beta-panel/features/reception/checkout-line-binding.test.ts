import assert from "node:assert/strict";
import test from "node:test";
import { appointmentIdForLine } from "./checkout-line-binding";
import type { DraftServiceLine } from "./types";

function line(partial: Partial<DraftServiceLine> & { key: string; serviceId: string }): DraftServiceLine {
  return {
    serviceName: "svc",
    resourceIds: [],
    resourceNames: [],
    localStart: "2026-11-28T10:00",
    durationMinutes: 30,
    priceIrr: 1000,
    ...partial,
  };
}

test("appointmentIdForLine prefers stamped appointmentId on the draft line", () => {
  const id = appointmentIdForLine(
    line({ key: "k1", serviceId: "svc-a", appointmentId: "stamped" }),
    {
      appointmentId: "appt-fallback",
      lines: [{ clientLineId: "k1", serviceId: "svc-a", appointmentId: "from-booking" }],
    },
  );
  assert.equal(id, "stamped");
});

test("appointmentIdForLine matches by service id", () => {
  const id = appointmentIdForLine(line({ key: "k1", serviceId: "svc-a" }), {
    appointmentId: "appt-fallback",
    lines: [{ clientLineId: "other", serviceId: "svc-a", appointmentId: "appt-a" }],
  });
  assert.equal(id, "appt-a");
});

test("appointmentIdForLine matches by client line key", () => {
  const id = appointmentIdForLine(line({ key: "client-1", serviceId: "svc-x" }), {
    appointmentId: "appt-fallback",
    lines: [{ clientLineId: "client-1", serviceId: "svc-other", appointmentId: "appt-c" }],
  });
  assert.equal(id, "appt-c");
});

test("appointmentIdForLine uses sole booking line but not a bare primary id", () => {
  assert.equal(
    appointmentIdForLine(line({ key: "k", serviceId: "s" }), {
      appointmentId: "only",
      lines: [{ clientLineId: "z", serviceId: "other", appointmentId: "only-line" }],
    }),
    "only-line",
  );
  assert.equal(
    appointmentIdForLine(line({ key: "k", serviceId: "s" }), { appointmentId: "primary" }),
    null,
  );
});

test("appointmentIdForLine returns null when multi-line booking cannot bind", () => {
  const id = appointmentIdForLine(line({ key: "k", serviceId: "missing" }), {
    appointmentId: "primary",
    lines: [
      { clientLineId: "a", serviceId: "s1", appointmentId: "a1" },
      { clientLineId: "b", serviceId: "s2", appointmentId: "a2" },
    ],
  });
  assert.equal(id, null);
});
