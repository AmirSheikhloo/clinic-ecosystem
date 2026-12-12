import type { KeyboardEvent } from "react";
import { toLatinDigits } from "@/lib/format/digits";
import { parseJalaliInput } from "@/lib/calendar/jalali-input";

type Kind = "date" | "time";
type Range = readonly [number,number];
type Pending = {index:number;count:number;unfinished:Set<number>};
const pending = new WeakMap<HTMLInputElement,Pending>();
const ranges = (kind:Kind):readonly Range[] => kind==="date" ? [[0,4],[5,7],[8,10]] : [[0,2],[3,5]];
const selectedIndex = (position:number, kind:Kind) => ranges(kind).findIndex(([,end])=>position<=end);
export function resetDeskSegments(input:HTMLInputElement|null){if(input)pending.delete(input);}
export function clampDeskText(text:string,kind:Kind):string {
  const pattern=kind==="date"?/^\d{4}\/\d{2}\/\d{2}$/:/^\d{2}:\d{2}$/;
  if(!pattern.test(text))return text;
  const [a,b,c]=text.split(kind==="date"?"/":":").map(Number);
  const pad=(v:number)=>String(v).padStart(2,"0");
  if(kind==="time")return pad(a===24?0:Math.min(a,23))+":"+pad(b===60?0:Math.min(b,59));
  const year=Math.max(1300,Math.min(1499,a));const month=Math.max(1,Math.min(12,b));
  let day=Math.max(1,Math.min(31,c));
  while(day>1&&!parseJalaliInput(year+"/"+pad(month)+"/"+pad(day)))day--;
  return year+"/"+pad(month)+"/"+pad(day);
}
export function selectDeskSegment(input:HTMLInputElement,kind:Kind) {
  if(input.value.length !== (kind==="date"?10:5)) return;
  const index=selectedIndex(input.selectionStart??0,kind);
  const range=ranges(kind)[Math.max(0,index)];
  input.setSelectionRange(range[0],range[1]);
}
export function editDeskSegment(event:KeyboardEvent<HTMLInputElement>,kind:Kind,commit:(text:string,complete:boolean)=>void):boolean {
  const input=event.currentTarget;
  const text=input.value;
  if(text.length!==(kind==="date"?10:5)||event.ctrlKey||event.metaKey||event.altKey) return false;
  const digit=toLatinDigits(event.key);
  const parts=ranges(kind);
  const start=input.selectionStart??0;
  const index=selectedIndex(start,kind);
  if(index<0) return false;
  const [a,b]=parts[index];
  if(event.key==="ArrowLeft"||event.key==="ArrowRight") {
    event.preventDefault();
    const [x,y]=parts[Math.max(0,Math.min(parts.length-1,index+(event.key==="ArrowLeft"?-1:1)))];
    input.setSelectionRange(x,y);return true;
  }
  if(!/^\d$/.test(digit))return false;
  if(input.selectionStart===0 && input.selectionEnd===text.length){pending.delete(input);return false;}
  event.preventDefault();
  const prev=pending.get(input);
  const whole=input.selectionStart===a&&input.selectionEnd===b;
  const count=whole||prev?.index!==index?0:prev.count;
  const pos=Math.min(b-1,a+count);
  const initial=count===0?text.slice(0,a)+"0".repeat(b-a)+text.slice(b):text;
  let next=initial.slice(0,pos)+digit+initial.slice(pos+1);
  const complete=pos===b-1;
  const unfinished=new Set(prev?.unfinished??[]);
  if(complete)unfinished.delete(index);else unfinished.add(index);
  if(complete && unfinished.size===0)next=clampDeskText(next,kind);
  pending.set(input,{index,count:complete?0:count+1,unfinished});
  commit(next,unfinished.size===0);
  const nextRange=complete && index<parts.length-1?parts[index+1]:null;
  requestAnimationFrame(()=>{if(document.activeElement===input){if(nextRange)input.setSelectionRange(nextRange[0],nextRange[1]);else if(complete)input.setSelectionRange(a,b);else input.setSelectionRange(pos+1,pos+1);}});
  return true;
}
