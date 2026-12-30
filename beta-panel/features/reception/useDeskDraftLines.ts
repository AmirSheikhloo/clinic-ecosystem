"use client";

import { useState } from "react";
import { tehranNowLocalInput } from "@/lib/tehran";
import type { DraftServiceLine, Service } from "./types";

type BuildArgs = {
  extras?:import('./types').VisitExtras;
  serviceId: string;
  departmentId?: string;
  services: Service[];
  resourceIds: string[];
  resourceNames: string[];
  localStart: string;
  durationMinutes: number;
  selectionOk: boolean;
  stockPlan?: DraftServiceLine["stockPlan"];
};

/** Queued multi-service lines for one reception group (independent appointment IDs on submit). */
export function useDeskDraftLines(patientId: string | null = null) {
  const [draftLines, setDraftLines] = useState<DraftServiceLine[]>([]);
  const [seenPatientId, setSeenPatientId] = useState(patientId);
  if (seenPatientId !== patientId) {
    setSeenPatientId(patientId);
    setDraftLines([]);
  }

  function buildLine(args: BuildArgs, keyPrefix: string): DraftServiceLine | null {
    if (!args.serviceId || !args.localStart || !args.selectionOk) return null;
    const service = args.services.find((item) => item.id === args.serviceId);
    if (!service) return null;
    return {
      key: `${keyPrefix}-${args.serviceId}-${args.localStart}-${args.resourceIds.join(",")}`,
      serviceId: args.serviceId,
      serviceName: service.service_name,
      departmentId: args.departmentId,
      resourceIds: [...args.resourceIds],
      resourceNames: [...args.resourceNames],
      localStart: args.localStart,
      durationMinutes: args.durationMinutes,
      priceIrr: service.default_price_irr ?? 0,
      stockPlan: args.stockPlan,
      ...args.extras,
    };
  }

  function addDraftLine(args: BuildArgs, replaceKey?: string): boolean {
    const line = buildLine(args, "line");
    if (!line || (replaceKey && !draftLines.some(row=>row.key===replaceKey && !row.appointmentId))) return false;
    if (replaceKey) setDraftLines(prev=>prev.map(row=>row.key===replaceKey && !row.appointmentId ? {...line,key:replaceKey,upcoming:row.upcoming,discountIrr:Math.min(row.discountIrr??0,line.priceIrr)} : row));
    else {
      const key = crypto.randomUUID();
      setDraftLines(prev=>[...prev,{...line,key}]);
    }
    return true;
  }

  function removeDraftLine(key: string) {
    setDraftLines((prev) => prev.filter((line) => line.key !== key));
  }

  function clearDraftLines() {
    setDraftLines([]);
  }

  function restoreForPatient(id:string,lines:DraftServiceLine[]){setSeenPatientId(id);setDraftLines(lines.map(line=>({...line})));}

  /** Replace the queue (e.g. group book → booked-* cashier lines). */
  function replaceDraftLines(lines: DraftServiceLine[]) {
    setDraftLines(lines);
  }

  /** Queue an explicit booked line for cashier without clearing the live form. */
  function ensureDraftLine(line: DraftServiceLine) {
    setDraftLines((prev) => (prev.some((item) => item.key === line.key) ? prev : [...prev, line]));
  }

  function liveDraftLine(args: BuildArgs): DraftServiceLine | null {
    return buildLine(args, "draft");
  }

  function setWalkInNow(setLocalStart: (value: string) => void) {
    setLocalStart(tehranNowLocalInput());
  }

  return {
    draftLines,
    addDraftLine,
    ensureDraftLine,
    removeDraftLine,
    clearDraftLines,
    replaceDraftLines,
    restoreForPatient,
    liveDraftLine,
    setWalkInNow,
    canSubmitGroup: draftLines.length > 0,
  };
}

export type DeskDraftLines = ReturnType<typeof useDeskDraftLines>;
