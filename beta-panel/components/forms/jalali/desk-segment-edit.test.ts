import assert from "node:assert/strict";
import test from "node:test";
import {clampDeskText} from "./desk-segment-edit";
test("manual desk date bounds are clamped to actual Persian month lengths",()=>{assert.equal(clampDeskText("1405/18/19","date"),"1405/12/19");assert.equal(clampDeskText("1405/07/31","date"),"1405/07/30");assert.equal(clampDeskText("1405/00/00","date"),"1405/01/01");});
test("manual desk time wraps exact boundaries and clamps larger input",()=>{assert.equal(clampDeskText("24:60","time"),"00:00");assert.equal(clampDeskText("81:99","time"),"23:59");});
