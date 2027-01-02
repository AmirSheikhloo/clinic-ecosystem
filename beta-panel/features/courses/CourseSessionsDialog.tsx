"use client";

import { useRef, useState } from "react";
import { Alert } from "@/components/feedback/Alert";
import { SelectMenu } from "@/components/forms/SelectMenu";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { apiJson } from "@/lib/api";
import { formatJalaliDateTime } from "@/lib/format/jalali";
import { useApiQuery } from "@/lib/use-api-query";
import { useIdempotencyKey } from "@/lib/use-idempotency";
import {SessionLink} from "./SessionLink";
import { CourseTeam } from "./CourseTeam";

type CourseSessions = {
  items: { id: string; session_no: number; appointment_id?:string; completion_at_utc: string | null; status: string }[];
  candidates: { id: string; occurred_at_utc: string; appointment_id: string | null }[];
  can_record: boolean;
  aggregate_version: number;
};

const SESSION_STATUS: Record<string, string> = {
  COMPLETED: "انجام‌شده", PLANNED: "برنامه‌ریزی‌شده", BOOKED: "نوبت‌دار", VOIDED: "باطل‌شده", SUPERSEDED: "جایگزین‌شده",
};

export function CourseSessionsDialog({ courseId, serviceName, canManageTeam, onClose, onRecorded }: {
  courseId: string; serviceName: string; canManageTeam: boolean; onClose: () => void; onRecorded: () => void;
}) {
  const url = `/api/v1/courses/${courseId}/sessions`;
  const sessions = useApiQuery<CourseSessions>(url, "بارگذاری جلسات ناموفق بود");
  const [selectedId, setSelectedId] = useState("");
  const [error, setError] = useState("");
  const [success, setSuccess] = useState(false);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const intent = useIdempotencyKey();
  const data = sessions.data;
  const evidence = data?.candidates.find(candidate => candidate.id === selectedId);
  const ready = !!data && !sessions.loading && !sessions.refreshing && !sessions.error;

  async function record() {
    if (!data?.can_record || !ready || !evidence || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    setSuccess(false);
    const body = { service_record_id: evidence.id, appointment_id: evidence.appointment_id };
    try {
      const result = await apiJson(url + "/complete", {
        method: "POST",
        body: { ...body, idempotency_key: intent.keyFor(body) },
        version: data.aggregate_version,
        fallbackMessage: "ثبت جلسه ناموفق بود",
      });
      if (!result.ok) {
        setError(result.message);
        return;
      }
      intent.reset();
      setSelectedId("");
      setSuccess(true);
      sessions.reload();
      onRecorded();
    } catch {
      setError("ثبت جلسه ناموفق بود. دوباره تلاش کنید.");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return <Dialog open title="جلسات دوره درمان" description={serviceName}
    onClose={() => { if (!busy) onClose(); }} testId="course-sessions-dialog" footer={<>
      <Button variant="cancel" disabled={busy} onClick={onClose}>بستن</Button>
      {data?.can_record ? <Button disabled={!ready || !evidence} loading={busy} onClick={() => void record()}
        data-testid="course-session-submit">ثبت جلسه انجام‌شده</Button> : null}
    </>}>
    <div className="space-y-4">
      {sessions.loading || sessions.refreshing ? <p className="ds-hint" role="status">در حال دریافت جلسات…</p> : null}
      {(sessions.error || error) ? <Alert>{sessions.error?.message ?? error}{" "}
        <Button size="sm" variant="ghost" onClick={() => { setError(""); sessions.reload(); }}>تلاش دوباره</Button></Alert> : null}
      {success ? <Alert tone="ok" testId="course-session-success">جلسه ثبت شد و پیشرفت دوره به‌روز شد.</Alert> : null}
      {data?.items.length ? <ol className="divide-y divide-[var(--ds-border)]" data-testid="course-session-history">
        {data.items.map(session => <li key={session.id} className="flex flex-wrap justify-between gap-2 py-2 text-sm tabular-nums">
          <span>جلسه {session.session_no} · {SESSION_STATUS[session.status] ?? "نامشخص"}</span>
          <SessionLink session={session}/>
          {session.completion_at_utc ? <span>{formatJalaliDateTime(session.completion_at_utc)}</span> : null}
        </li>)}
      </ol> : ready ? <p className="ds-hint">جلسه‌ای ثبت نشده است.</p> : null}
      {data?.can_record && data.candidates.length ? <SelectMenu label="خدمت انجام‌شده" value={selectedId} onChange={setSelectedId}
        disabled={!ready || busy} searchable options={data.candidates.map(item => ({
          value: item.id, label: formatJalaliDateTime(item.occurred_at_utc) + " · " + (item.appointment_id ?? item.id).slice(0, 8),
        }))} testId="course-session-evidence" /> : null}
      {ready && data?.can_record && !data.candidates.length ? <p className="ds-hint">خدمت انجام‌شدهٔ ثبت‌نشده‌ای برای این دوره وجود ندارد.</p> : null}
      {canManageTeam ? <CourseTeam courseId={courseId} /> : null}
    </div>
  </Dialog>;
}
