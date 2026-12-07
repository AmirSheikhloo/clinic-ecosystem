import { test } from "node:test";
import assert from "node:assert/strict";
import { enqueueToast, isPersistentToast, toastWindow, type ToastTone } from "./toast-queue";

type Item = {
  id:number; tone:ToastTone; message:string; leaving:boolean;
  action?:()=>void; href?:string; dedupeKey?:string;
};
const item = (id:number,tone:ToastTone,message=String(id),extra:Partial<Item>={}):Item =>
  ({id,tone,message,leaving:false,...extra});

test("a burst cannot displace a persistent error or a still-relevant action", () => {
  let state:Item[]=[];
  state=enqueueToast(state,item(1,"danger"));
  state=enqueueToast(state,item(2,"info","retry",{action:()=>{}}));
  for(let id=3;id<15;id++)state=enqueueToast(state,item(id,"ok"));
  assert.deepEqual(toastWindow(state).visible.map(x=>x.id),[1,2,13,14]);
  assert.deepEqual(state.filter(isPersistentToast).map(x=>x.id),[1,2]);
});

test("only transient capacity is bounded and queued actions keep exact order and identity", () => {
  let state:Item[]=[];
  for(let id=1;id<=7;id++)state=enqueueToast(state,item(id,"danger"));
  state=enqueueToast(state,item(8,"info","view",{href:"/appointments"}));
  state=enqueueToast(state,item(9,"ok"));
  assert.equal(state.length,8);
  assert.deepEqual(toastWindow(state).visible.map(x=>x.id),[1,2,3,4]);
  assert.equal(toastWindow(state).waiting,4);
  state=state.filter(x=>x.id!==2);
  assert.deepEqual(toastWindow(state).visible.map(x=>x.id),[1,3,4,5]);
});

test("an explicit duplicate updates its callback in place while independent actions both survive", () => {
  const older=()=>0;
  const newer=()=>1;
  let state=[item(1,"danger","same"),item(2,"info","retry",{action:older,dedupeKey:"target-1"})];
  state=enqueueToast(state,item(3,"danger","same"));
  state=enqueueToast(state,item(4,"info","retry",{action:newer,dedupeKey:"target-1"}));
  state=enqueueToast(state,item(5,"info","retry",{action:older,dedupeKey:"target-2"}));
  assert.deepEqual(state.map(x=>x.id),[1,2,5]);
  assert.equal(state[1]?.action,newer);
});
