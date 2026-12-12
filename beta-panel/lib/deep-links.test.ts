import assert from "node:assert/strict";
import test from "node:test";
import {
  appointmentsOpenHref,
  appointmentsPatientListHref,
  financePatientHref,
  parseUuidQueryParam,
} from "./deep-links";

test("parseUuidQueryParam accepts canonical UUIDs", () => {
  assert.equal(
    parseUuidQueryParam("a1b2c3d4-e5f6-7890-abcd-ef1234567890"),
    "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
  );
});

test("parseUuidQueryParam rejects empty, truncated, and non-uuid values", () => {
  assert.equal(parseUuidQueryParam(null), null);
  assert.equal(parseUuidQueryParam(""), null);
  assert.equal(parseUuidQueryParam("not-a-uuid"), null);
  assert.equal(parseUuidQueryParam("a1b2c3d4-e5f6-7890-abcd-ef1234567890XXX"), null);
});

test("appointmentsOpenHref builds list deep links", () => {
  const href = appointmentsOpenHref({
    dateYmd: "2026-11-28",
    appointmentId: "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
  });
  assert.match(href, /view=list/);
  assert.match(href, /date=2026-11-28/);
  assert.match(href, /open=a1b2c3d4-e5f6-7890-abcd-ef1234567890/);
});

test("financePatientHref builds patient filter links", () => {
  assert.equal(
    financePatientHref("a1b2c3d4-e5f6-7890-abcd-ef1234567890"),
    "/finance?patient=a1b2c3d4-e5f6-7890-abcd-ef1234567890",
  );
});

test("appointmentsPatientListHref builds patient-scoped list links", () => {
  assert.equal(
    appointmentsPatientListHref("a1b2c3d4-e5f6-7890-abcd-ef1234567890"),
    "/appointments?view=list&patient=a1b2c3d4-e5f6-7890-abcd-ef1234567890",
  );
});
