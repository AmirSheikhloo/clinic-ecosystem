"""Financial explanations tied to their authoritative invoice operations."""

from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Query
from pydantic import BaseModel, Field
from sqlalchemy import text

from clinic_ecosystem.application.shared.errors import Conflict, NotFound, ValidationFailed
from clinic_ecosystem.application.shared.idempotent import run_idempotent, validate_key
from clinic_ecosystem.domain.access import permissions as perm
from clinic_ecosystem.infrastructure.persistence.audit import SqlAuditStore
from clinic_ecosystem.infrastructure.persistence.finance_ops import SqlFinanceOps
from clinic_ecosystem.infrastructure.persistence.permissions import SqlPermissionService
from clinic_ecosystem.infrastructure.persistence.uow import SqlAlchemyUnitOfWork
from clinic_ecosystem.presentation.http.dependencies import AuthenticatedPrincipal,get_authenticated_principal,get_uow
from clinic_ecosystem.presentation.http.note_query import NoteQuery
from clinic_ecosystem.presentation.http.scope_access import deny, load_scopes, require_object_scope
from clinic_ecosystem.shared_kernel.uuid7 import new_uuid7

router = APIRouter(prefix="/api/v1/finance/invoices",tags=["invoice-notes"])
Principal = Annotated[AuthenticatedPrincipal,Depends(get_authenticated_principal)]
Uow = Annotated[SqlAlchemyUnitOfWork,Depends(get_uow)]
SourceKind = Literal["TERMS","DISCOUNT","REFUND","ALLOCATION","ADJUSTMENT","SHARE"]

_SOURCES = """
  SELECT 'DISCOUNT' AS kind,id,occurred_at_utc
  FROM draft_discount_actions WHERE tenant_id=:tenant AND invoice_id=:invoice
  UNION ALL
  SELECT 'DISCOUNT',id,created_at_utc FROM invoice_lines
  WHERE tenant_id=:tenant AND invoice_id=:invoice AND line_status='ACTIVE' AND discount_amount>0
  UNION ALL
  SELECT CASE WHEN adjustment_kind='POST_PAYMENT_DISCOUNT' THEN 'DISCOUNT' ELSE 'ADJUSTMENT' END,
    id,occurred_at_utc
  FROM financial_adjustments WHERE tenant_id=:tenant AND invoice_id=:invoice
  UNION ALL
  SELECT 'REFUND',id,occurred_at_utc
  FROM clinic_payment_refunds WHERE tenant_id=:tenant AND invoice_id=:invoice
  UNION ALL
  SELECT 'ALLOCATION',id,occurred_at_utc
  FROM receipt_allocations WHERE tenant_id=:tenant AND invoice_id=:invoice
  UNION ALL
  SELECT 'SHARE',e.id,e.occurred_at_utc
  FROM revenue_share_realization_events e JOIN invoice_lines l ON l.tenant_id=e.tenant_id AND l.id=e.invoice_line_id
  WHERE :can_share AND l.tenant_id=:tenant AND l.invoice_id=:invoice AND e.delta_irr<0
"""


class InvoiceNoteIn(BaseModel):
    source_kind: SourceKind = "TERMS"
    source_id: UUID | None = None
    body: str = Field(min_length=1,max_length=2000)
    show_in_report: bool = False


class RetractInvoiceNoteIn(BaseModel):
    reason: str = Field(min_length=1,max_length=200)


async def _context(principal: Principal,uow: Uow,invoice_id: UUID) -> dict:
    scopes = await load_scopes(principal,uow,perm.FINANCE_INVOICE_VIEW)
    if not scopes:
        deny()
    if not await uow.session.scalar(text("SELECT to_regclass('public.invoice_operational_notes') IS NOT NULL")):
        raise Conflict("Financial note schema unavailable",code="ops_schema_unavailable")
    tenant = principal.claims.tenant_id
    finance = SqlFinanceOps(uow.session)
    invoice = await finance.get_invoice(tenant_id=tenant,invoice_id=invoice_id)
    if invoice is None:
        raise NotFound("Invoice not found",code="invoice_not_found")
    lines = await finance.list_lines(tenant_id=tenant,invoice_id=invoice_id)
    objects = [{"department_id":invoice["department_id"]}, *[
        {"department_id":line["department_id"] or invoice["department_id"],
         "service_id":line["service_id"],"provider_resource_id":line["provider_resource_id"]}
        for line in lines
    ]]
    for obj in objects:
        require_object_scope(scopes,**obj)
    writes = await load_scopes(principal,uow,perm.FINANCE_ADJUSTMENT)
    allow = SqlPermissionService(uow.session)
    return {"tenant":tenant,"invoice":invoice_id,"author":principal.account.id,
            "can_write":all(allow.allows(writes,**obj) for obj in objects),
            "can_share":allow.is_unrestricted(await load_scopes(principal,uow,perm.PRACTITIONER_SHARE_REPORT))}


@router.get("/{invoice_id}/operational-notes")
async def invoice_notes(invoice_id: UUID,principal: Principal,uow: Uow,query: Annotated[NoteQuery, Query()]) -> dict:
    params = {**await _context(principal,uow,invoice_id),**query.sql_params()}
    notes = (await uow.session.execute(text("""
        SELECT n.id,n.source_kind,n.source_id,n.created_at_utc,n.show_in_report,
          CASE WHEN r.id IS NULL OR :can_write THEN n.body END AS body,
          concat_ws(' ',p.first_name,p.last_name) AS author_name,
          r.created_at_utc AS retracted_at_utc,
          CASE WHEN :can_write THEN r.body END AS retraction_reason
        FROM invoice_operational_notes n JOIN user_accounts u ON u.tenant_id=n.tenant_id AND u.id=n.author_user_id
        LEFT JOIN tenant_persons p ON p.tenant_id=u.tenant_id AND p.id=u.person_id
        LEFT JOIN invoice_operational_notes r
          ON r.tenant_id=n.tenant_id AND r.invoice_id=n.invoice_id AND r.retracts_note_id=n.id
        WHERE n.tenant_id=:tenant AND n.invoice_id=:invoice AND n.retracts_note_id IS NULL
          AND (:can_share OR n.source_kind<>'SHARE')
          AND (NOT :report_only OR (r.id IS NULL AND n.show_in_report))
          AND (:note_query='' OR (r.id IS NULL AND strpos(lower(n.body), lower(:note_query))>0))
        ORDER BY n.created_at_utc DESC,n.id DESC LIMIT :note_limit OFFSET :note_offset
    """),params)).mappings().all()
    options = []
    if params["can_write"] and not query.report_only:
        rows = (await uow.session.execute(text(f"""
            SELECT * FROM ({_SOURCES}) source ORDER BY occurred_at_utc DESC,id LIMIT 100
        """),params)).mappings().all()
        options = [dict(row) for row in rows]
    items, has_more = query.read_page(notes)
    return {"items":items,"has_more":has_more,"sources":options,"can_write":params["can_write"]}


async def _retraction_source(uow: Uow, params: dict, original: UUID):
    row = (await uow.session.execute(text("""
        SELECT n.source_kind,n.source_id,EXISTS (
            SELECT 1 FROM invoice_operational_notes r WHERE r.tenant_id=n.tenant_id
              AND r.invoice_id=n.invoice_id AND r.retracts_note_id=n.id
        ) AS retracted FROM invoice_operational_notes n
        WHERE n.tenant_id=:tenant AND n.invoice_id=:invoice AND n.retracts_note_id IS NULL
          AND n.id=:original AND (:can_share OR n.source_kind<>'SHARE')
    """), {**params,"original":original})).mappings().one_or_none()
    if row is None:
        raise NotFound("Invoice note not found",code="invoice_note_not_found")
    return row


async def _write(invoice_id: UUID,principal: Principal,uow: Uow,key: str | None,
                 body: InvoiceNoteIn | RetractInvoiceNoteIn, original: UUID | None=None) -> dict:
    context = await _context(principal,uow,invoice_id)
    if not context["can_write"]:
        deny()
    message = (body.body if isinstance(body,InvoiceNoteIn) else body.reason).strip()
    if not message:
        raise ValidationFailed("Enter the financial note or its retraction reason",code="appointment_note_required")

    async def authorize_replay(_response):
        if isinstance(body,InvoiceNoteIn) and body.source_kind == "SHARE" and not context["can_share"]:
            deny()
        if original is not None:
            await _retraction_source(uow, context, original)

    async def record() -> dict:
        await uow.session.execute(text("""
            SELECT id FROM invoice_documents WHERE tenant_id=:tenant AND id=:invoice FOR UPDATE
        """),context)
        params = await _context(principal,uow,invoice_id)
        if not params["can_write"]:
            deny()
        report = False
        if isinstance(body,InvoiceNoteIn):
            kind,source,report = body.source_kind,body.source_id,body.show_in_report
            if kind=="SHARE" and not params["can_share"]:
                deny()
            if (kind=="TERMS")!=(source is None):
                raise ValidationFailed("Choose an existing invoice operation",code="invoice_note_source_invalid")
            if source and not await uow.session.scalar(text(f"""
                SELECT EXISTS (SELECT 1 FROM ({_SOURCES}) item WHERE item.kind=:kind AND item.id=:source)
            """),{**params,"kind":kind,"source":source}):
                raise ValidationFailed("Choose an existing invoice operation",code="invoice_note_source_invalid")
        else:
            row = await _retraction_source(uow, params, original)
            if row["retracted"]:
                raise Conflict("Note was already retracted",code="appointment_note_retracted")
            kind,source = row["source_kind"],row["source_id"]
        note = new_uuid7()
        await uow.session.execute(text("""
            INSERT INTO invoice_operational_notes(id,tenant_id,invoice_id,source_kind,source_id,body,
              show_in_report,retracts_note_id,author_user_id,created_at_utc)
            VALUES (:id,:tenant,:invoice,:kind,:source,:body,:report,:original,:author,now())
        """),{**params,"id":note,"kind":kind,"source":source,"body":message,"report":report,"original":original})
        await SqlAuditStore(uow.session).append(
            tenant_id=params["tenant"],actor_type="USER_ACCOUNT",actor_id=params["author"],
            operation="finance.invoice_note_retracted" if original else "finance.invoice_note_added",
            target_type="invoice",target_id=invoice_id,
            details={"note_id":str(note),"source_kind":kind,"source_id":str(source) if source else None,
                     "retracts_note_id":str(original) if original else None},
        )
        return {"id":str(note)}

    result,replayed = await run_idempotent(
        uow,tenant_id=context["tenant"],principal_id=principal.claims.principal_id,
        scope=f"finance.invoice_note:{invoice_id}:{original or 'new'}",key=validate_key(key),
        request_payload=body.model_dump(mode="json"),action=record,authorize_replay=authorize_replay,
    )
    return {**result,"replayed":replayed}


@router.post("/{invoice_id}/operational-notes")
async def add_invoice_note(invoice_id: UUID,body: InvoiceNoteIn,principal: Principal,uow: Uow,
                           idempotency_key: Annotated[str | None,Header()] = None) -> dict:
    return await _write(invoice_id,principal,uow,idempotency_key,body)


@router.post("/{invoice_id}/operational-notes/{note_id}/retract")
async def retract_invoice_note(invoice_id: UUID,note_id: UUID,body: RetractInvoiceNoteIn,principal: Principal,uow: Uow,
                               idempotency_key: Annotated[str | None,Header()] = None) -> dict:
    return await _write(invoice_id,principal,uow,idempotency_key,body,note_id)
