import type { KeyboardEvent } from "react";
import { toLatinDigits } from "@/lib/format/digits";

type Kind = "date" | "time";
type Range = readonly [number,number];
const ranges = (kind:Kind):readonly Range[] => kind==="date" ? [[0,4],[5,7],[8,10]] : [[0,2],[3,5]];
const selectedIndex = (position:number, kind:Kind) => ranges(kind).findIndex(([,end])=>position<end+1);
export function selectDeskSegment(input:HTMLInputElement,kind:Kind) {
  if(input.value.length !== (kind==="date"?10:5)) return;
  const index=selectedIndex(input.selectionStart??0,kind);
  const range=ranges(kind)[Math.max(0,index)];
  input.setSelectionRange(range[0],range[1]);
}
export function editDeskSegment(event:KeyboardEvent<HTMLInputElement>,kind:Kind,commit:(text:string)=>void):boolean {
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
  if(input.selectionStart===0 && input.selectionEnd===text.length)return false;
  event.preventDefault();
  const pos=input.selectionEnd===b && input.selectionStart===a ? a : Math.min(b-1,Math.max(a,start));
  let next=text.slice(0,pos)+digit+text.slice(pos+1);
  const complete=pos===b-1;
  if(complete && kind==="time"){
    const n=Number(next.slice(a,b));const limit=index===0?24:60;
    if(n>limit){input.setSelectionRange(a,b);return true;}
    if(n===limit)next=next.slice(0,a)+"00"+next.slice(b);
  }
  commit(next);
  const nextRange=complete && index<parts.length-1?parts[index+1]:null;
  requestAnimationFrame(()=>{if(document.activeElement===input){if(nextRange)input.setSelectionRange(nextRange[0],nextRange[1]);else if(complete)input.setSelectionRange(a,b);else input.setSelectionRange(pos+1,pos+1);}});
  return true;
}
