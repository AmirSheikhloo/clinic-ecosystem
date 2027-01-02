"use client";

import { useState } from "react";
import { Alert } from "@/components/feedback/Alert";
import { useToast } from "@/components/feedback/Toast";
import { SelectMenu } from "@/components/forms/SelectMenu";
import { Button } from "@/components/ui/Button";
import { apiJson } from "@/lib/api";
import { useApiQuery } from "@/lib/use-api-query";

type Member = { id: string; name: string; version: number; is_active: boolean; can_share_notes: boolean; eligible: boolean };

export function CourseTeam({ courseId }: { courseId: string }) {
  const [open, setOpen] = useState(false);
  const [memberId, setMemberId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const toast = useToast();
  const url = `/api/v1/courses/${courseId}/team`;
  const team = useApiQuery<{items: Member[]}>(open ? url : null, "بارگذاری تیم درمان ناموفق بود");
  const member = team.data?.items.find(row => row.id === memberId);

  async function save(isActive: boolean, canShare: boolean) {
    if (!member || busy || (isActive && !member.eligible)) return;
    setBusy(true);
    setError("");
    try {
      const result = await apiJson(url + "/" + member.id, {method: "PUT",
        body: {expected_version: member.version, is_active: isActive, can_share_notes: canShare},
        fallbackMessage: "ثبت انتساب ناموفق بود"});
      if (!result.ok) {
        setError(result.message);
        if (result.status === 412) team.reload();
        return;
      }
      toast.success(isActive ? "دسترسی درمانگر ثبت شد" : "دسترسی درمانگر لغو شد");
      team.reload();
    } finally { setBusy(false); }
  }

  return <section className="space-y-3 border-t border-[var(--ds-border)] pt-3" data-testid="course-team">
    <Button size="sm" variant="subtle" aria-expanded={open} onClick={() => setOpen(!open)} data-testid="course-team-toggle">
      تیم درمان
    </Button>
    {open ? <>
      {team.loading || team.refreshing ? <p role="status" className="ds-hint">در حال دریافت تیم درمان…</p> : null}
      {team.error || error ? <Alert>{team.error?.message ?? error}</Alert> : null}
      {team.data?.items.length === 0 ? <p className="ds-hint">درمانگر قابل انتسابی تعریف نشده است.</p> : null}
      {team.data?.items.length ? <SelectMenu label="درمانگر دوره" searchable value={memberId}
        onChange={setMemberId} disabled={busy || team.refreshing} testId="course-team-member"
        options={team.data.items.map(row => ({value:row.id,label:row.name + (row.is_active ? " · عضو تیم" : "")}))} /> : null}
      {member && !team.refreshing ? <div className="flex flex-wrap gap-2">
        {member.eligible && (!member.is_active || member.can_share_notes) ?
          <Button size="sm" variant="subtle" disabled={busy} onClick={() => void save(true,false)}
            data-testid="course-team-progress">انتساب برای پیشرفت دوره</Button> : null}
        {member.eligible && !member.can_share_notes ?
          <Button size="sm" disabled={busy} onClick={() => void save(true,true)}
            data-testid="course-team-share">انتساب با یادداشت مشترک</Button> : null}
        {member.is_active ? <Button size="sm" variant="danger" disabled={busy} onClick={() => void save(false,false)}
          data-testid="course-team-remove">لغو دسترسی به دوره</Button> : null}
      </div> : null}
    </> : null}
  </section>;
}
