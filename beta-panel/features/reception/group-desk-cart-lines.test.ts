import assert from "node:assert/strict";
import test from "node:test";
import {groupDeskCartLines} from "./group-desk-cart-lines";
import type {DraftServiceLine} from "./types";
const row:DraftServiceLine={key:"a",serviceId:"s",serviceName:"Test",resourceIds:["r"],resourceNames:["R"],localStart:"2026-12-10T12:00",durationMinutes:30,priceIrr:2000};
test("groups identical unbooked lines without mutating source or booked identity",()=>{const input=[row,{...row,key:"b"},{...row,key:"c",appointmentId:"apt"},{...row,key:"d",localStart:"2026-12-10T13:00"}];const groups=groupDeskCartLines(input);assert.deepEqual(groups.map(g=>[g.count,g.total]),[[2,4000],[1,2000],[1,2000]]);assert.equal(input.length,4);});
