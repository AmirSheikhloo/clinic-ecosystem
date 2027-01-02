import assert from "node:assert/strict";
import { test } from "node:test";
import { contactStateLabel, isActiveWaitlistStatus, preferredWindow, WaitlistCreateIntent, waitlistStatusFromUrl } from "./waitlist-model";

test("waitlist URL status and terminal state mapping", () => {
  assert.equal(waitlistStatusFromUrl(null), "OPEN");
  assert.equal(waitlistStatusFromUrl("ALL"), "");
  assert.equal(waitlistStatusFromUrl("CONTACTED"), "CONTACTED");
  assert.equal(waitlistStatusFromUrl("unexpected"), "OPEN");
  assert.equal(isActiveWaitlistStatus("OPEN"), true);
  assert.equal(isActiveWaitlistStatus("CONTACTED"), true);
  for (const status of ["CANCELLED", "EXPIRED", "CONVERTED", "unknown"]) assert.equal(isActiveWaitlistStatus(status), false);
  assert.equal(contactStateLabel("UNREACHABLE"), "در دسترس نبود");
});

test("optional preferred window is absent or requires all three fields", () => {
  assert.deepEqual(preferredWindow("", "", ""), {ok:true,start:null,end:null});
  for (const args of [["2027-01-01","",""],["","09:00","10:00"],["2027-01-01","09:00",""]]) {
    assert.equal(preferredWindow(args[0],args[1],args[2]).ok,false);
  }
});

test("preferred window validates actual civil date and increasing HH:mm", () => {
  for (const args of [["2027-02-30","09:00","10:00"],["2027-01-01","24:00","10:00"],["2027-01-01","10:00","10:00"],["2027-01-01","10:00","09:00"]]) {
    assert.equal(preferredWindow(args[0],args[1],args[2]).ok,false);
  }
  assert.deepEqual(preferredWindow("2027-01-01","09:00","10:00"), {ok:true,start:"2027-01-01T05:30:00.000Z",end:"2027-01-01T06:30:00.000Z"});
});

test("uncertain create retries keep the key; successful independent requests rotate it", () => {
  const store = new WaitlistCreateIntent();
  let n = 0;
  const create = () => String(++n);
  const a = { patient_id: "p", notes: "a" };
  const b = { ...a, notes: "b" };
  assert.equal(store.keyFor(a, create), "1");
  assert.equal(store.keyFor(b, create), "2");
  assert.equal(store.keyFor(a, create), "1");
  store.complete(a);
  assert.equal(store.keyFor(a, create), "3");
});
