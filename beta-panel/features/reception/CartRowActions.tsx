"use client";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Popover } from "@/components/ui/Popover";

type Props = {
  label: string;
  inline?: boolean;
  onEdit?: () => void;
  onRemove?: () => void;
  removeMessage?: string;
  disabled?: boolean;
  testId: string;
};

/** Reusable overflow actions; existing confirmed records are never silently deleted. */
export function CartRowActions({label,inline,onEdit,onRemove,removeMessage,disabled,testId}:Props) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open,setOpen] = useState(false);
  const [confirm,setConfirm] = useState(false);
  if (!onEdit && !onRemove) return null;
  return <>
    {inline ? <>
      {onEdit && <Button size="sm" variant="ghost" icon="editBox" data-tip="ویرایش خدمت" aria-label={`ویرایش ${label}`} disabled={disabled} onClick={onEdit} data-testid={testId+"-edit"}/>}
      {onRemove && <Button size="sm" variant="ghost" icon="trash" className="desk-reset" data-tip={testId==="multi-patient-actions"?"حذف از سبد":"حذف ردیف"} aria-label={`حذف ${label}`} disabled={disabled} onClick={()=>removeMessage ? setConfirm(true) : onRemove()} data-testid={testId+"-remove"}/>}
    </> : <>
    <Button ref={anchor} size="sm" variant="ghost" icon="more" className="desk-row-action-trigger"
      aria-label={`عملیات ${label}`} aria-expanded={open} aria-haspopup="dialog"
      data-testid={testId} disabled={disabled} onClick={()=>setOpen(v=>!v)}/>
    <Popover open={open} onClose={()=>{setOpen(false);anchor.current?.focus();}} anchorRef={anchor}
      label={`عملیات ${label}`} align="end" className="desk-row-action-menu" testId={testId+"-menu"}>
      {onEdit ? <Button size="sm" variant="ghost" icon="edit" onClick={()=>{setOpen(false);onEdit();}} data-testid={testId+"-edit"}>ویرایش</Button> : null}
      {onRemove ? <Button size="sm" variant="danger" icon="trash" onClick={()=>{setOpen(false);if(removeMessage)setConfirm(true);else onRemove();}} data-testid={testId+"-remove"}>حذف</Button> : null}
    </Popover>
    </>}
    <ConfirmDialog open={confirm} title={`حذف ${label}`} tone="danger" confirmLabel="حذف"
      onCancel={()=>setConfirm(false)} onConfirm={()=>{setConfirm(false);onRemove?.();}} testId={testId+"-confirm"}>
      {removeMessage ?? "ردیف از سبد حذف می‌شود."}
    </ConfirmDialog>
  </>;
}
