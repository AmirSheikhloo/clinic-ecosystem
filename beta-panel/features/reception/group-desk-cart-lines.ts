import type { DraftServiceLine } from "./types";

/** Group visually only. Booked appointments always keep separate identity. */
export function groupDeskCartLines(lines: DraftServiceLine[]) {
  const groups = new Map<string,{line:DraftServiceLine;count:number;total:number}>();
  for(const line of lines){
    const key = line.appointmentId ? JSON.stringify(["booked",line.key]) : JSON.stringify(["draft",line.serviceId,line.departmentId??null,line.localStart,line.durationMinutes,line.priceIrr,[...line.resourceIds].sort()]);
    const existing=groups.get(key);
    if(existing){existing.count++;existing.total+=line.priceIrr;}else groups.set(key,{line,count:1,total:line.priceIrr});
  }
  return [...groups.values()];
}
