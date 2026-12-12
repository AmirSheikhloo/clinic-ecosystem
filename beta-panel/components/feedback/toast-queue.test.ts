import { test } from "node:test";
import assert from "node:assert/strict";
import { enqueueToast, isPersistentToast, spendToastTime, toastWindow, type ToastTone } from "./toast-queue";

type Item = {
  id: number; tone: ToastTone; message: string; leaving: boolean; action?: () => number;
  dedupeKey?: string; originKey?: string; timedUndo?: boolean;
};
const item = (id: number, tone: ToastTone, extra: Partial<Item> = {}): Item =>
  ({ id, tone, message: String(id), leaving: false, ...extra });

test("UX73-Q01: eight errors and two actions survive transient bursts; Undo has one visible slot", () => {
  let state: Item[] = [];
  for (let id = 1; id <= 8; id++) state = enqueueToast(state, item(id, "danger"));
  state = enqueueToast(state, item(9, "info", { action: () => 9 }));
  state = enqueueToast(state, item(10, "warning", { action: () => 10 }));
  const undo = item(11, "info", { action: () => 11, timedUndo: true });
  state = enqueueToast(state, undo);
  for (let id = 12; id <= 24; id++) state = enqueueToast(state, item(id, "ok"));
  assert.equal(isPersistentToast(undo), false);
  assert.equal(state.length, 15);
  assert.equal(state.filter(isPersistentToast).length, 10);
  assert.deepEqual(toastWindow(state).visible.map(x => x.id), [1, 2, 3, 11]);
  assert.equal(toastWindow(state).waiting, 7);
  const replacement = enqueueToast(state, { ...undo, id: 25 });
  assert.deepEqual(toastWindow(replacement.filter(x => x.id !== 1)).visible.map(x => x.id), [2, 3, 4, 25]);
});

test("UX73-Q03: narrow slots reveal new optional results without a transient-only backlog control", () => {
  const state = [item(1, "ok"), item(2, "ok")];
  assert.deepEqual(toastWindow(state, 1), { visible: [state[1]], waiting: 0 });
});

test("UX73-Q02: same text from separate actions or records is never an implicit duplicate", () => {
  let state = [
    item(1, "danger", { message: "same" }),
    item(2, "info", { message: "retry", originKey: "first", dedupeKey: "retry", action: () => 0 }),
  ];
  state = enqueueToast(state, item(3, "danger", { message: "same" }));
  state = enqueueToast(state, item(4, "info", { message: "retry", originKey: "first", dedupeKey: "retry", action: () => 1 }));
  state = enqueueToast(state, item(5, "info", { message: "retry", originKey: "second", dedupeKey: "retry", action: () => 2 }));
  assert.deepEqual(state.map(x => x.id), [1, 2, 3, 5]);
  assert.equal(state[1]?.action?.(), 1);
});

for (const duration of [3000, 4500, 7500, 10_000]) {
  test(`UX73-T${duration}: only elapsed usable milliseconds count across pause and transfer`, () => {
    let remaining = spendToastTime(duration, 430, true);
    remaining = spendToastTime(remaining, 21_000, false);
    assert.equal(remaining, duration - 430);
    remaining = spendToastTime(remaining, 870, true);
    assert.equal(remaining, duration - 1300);
    assert.equal(spendToastTime(remaining, duration, true), 0);
  });
}
