type Owner = { account_id: string; dashboard_scope_revision?: string | null };

/** One short-lived draft in the current tab, never serialized in URL or browser storage. */
let handoff: { key: string; reason: string; expires: number } | undefined;
const key = (owner: Owner, appointment: string, version: number, target: string) =>
  JSON.stringify([owner.account_id, owner.dashboard_scope_revision, appointment, version, target]);

export function rememberCorrectionReason(
  owner: Owner | null | undefined, appointment: string, version: number, target: string, reason: string,
) {
  if (owner) handoff = { key: key(owner, appointment, version, target), reason, expires: Date.now() + 60_000 };
}

export function takeCorrectionReason(
  owner: Owner | null | undefined, appointment: string, version: number, target: string,
) {
  const draft = handoff;
  handoff = undefined;
  return owner && draft?.key === key(owner, appointment, version, target) && draft.expires > Date.now()
    ? draft.reason : "";
}
