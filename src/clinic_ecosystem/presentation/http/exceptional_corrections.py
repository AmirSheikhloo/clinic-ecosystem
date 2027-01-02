"""Versioned evidence-based review of exceptional appointment outcomes."""

from __future__ import annotations

import json
from datetime import datetime, timezone
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Header
from fastapi.encoders import jsonable_encoder
from pydantic import BaseModel, Field, StringConstraints
from sqlalchemy import text

from clinic_ecosystem.application.shared.errors import Conflict, NotFound, ValidationFailed
from clinic_ecosystem.application.shared.idempotent import fingerprint, run_idempotent, validate_key
from clinic_ecosystem.domain.access import permissions as perm
from clinic_ecosystem.infrastructure.persistence.appointment_admin import SqlAppointmentAdmin
from clinic_ecosystem.infrastructure.persistence.audit import SqlAuditStore
from clinic_ecosystem.infrastructure.persistence.outbox import SqlOutboxStore
from clinic_ecosystem.infrastructure.persistence.finance_ops import SqlFinanceOps
from clinic_ecosystem.infrastructure.persistence.line_settlement import SqlLineSettlement
from clinic_ecosystem.infrastructure.persistence.permissions import SqlPermissionService
from clinic_ecosystem.presentation.http.appointment_admin import Principal, Uow, _require_appointment_permission
from clinic_ecosystem.presentation.http.scope_access import load_scopes, require_object_scope
from clinic_ecosystem.shared_kernel.uuid7 import new_uuid7

router = APIRouter(prefix="/api/v1/appointments", tags=["appointment-admin"])
Key = Annotated[str | None, Header(alias="Idempotency-Key")]
Target = Literal["COMPLETED","CANCELLED","NO_SHOW"]
Assessment = Literal["ACTUAL","ERRONEOUS"]
REF = Annotated[str, StringConstraints(strip_whitespace=True,min_length=1,max_length=200)]
Reason = Annotated[str, StringConstraints(strip_whitespace=True,min_length=1,max_length=500)]


class HistoricalShareEvidence(BaseModel):
    original_share_ids: list[UUID] = Field(min_length=1, max_length=100)
    archive_reference: REF
    document_sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    verified_original: Literal[True]


class ReviewIn(BaseModel):
    target_status: Target
    assessment: Assessment
    expected_version: int = Field(ge=1)
    plan_token: str = Field(pattern=r"^[0-9a-f]{64}$")
    reason: Reason
    evidence_reference: REF
    confirm_financial_release: bool = False
    stock_movement_evidence: REF | None = None
    historical_share_evidence: HistoricalShareEvidence | None = None
    resume_review_id: UUID | None = None


async def _rows(uow, sql, **params):
    return (await uow.session.execute(text(sql),params)).mappings()


async def _review_scope(principal,uow,appointment_id):
    for permission in (perm.APPOINTMENTS_VIEW_DETAILS,perm.APPOINTMENTS_CORRECT_STATUS):
        await _require_appointment_permission(principal,uow,appointment_id,permission)
    if not await uow.session.scalar(text("SELECT to_regclass('public.appointment_performance_reviews') IS NOT NULL")):
        raise Conflict("Exceptional review is unavailable",code="ops_schema_unavailable")


async def _related_financial_lines(uow, params):
    return [dict(row) for row in (await _rows(uow,"""
        SELECT l.id,d.id AS invoice_id,d.status,d.aggregate_version,d.department_id,l.line_status,l.line_kind,
          l.patient_payable_amount
           + COALESCE((SELECT sum(a.patient_delta_irr) FROM financial_adjustments a
              WHERE a.tenant_id=l.tenant_id AND a.invoice_line_id=l.id),0) AS obligation,
          COALESCE((SELECT sum(CASE WHEN a.allocation_kind='APPLY' THEN a.amount_irr ELSE -a.amount_irr END)
                    FROM receipt_allocations a WHERE a.tenant_id=l.tenant_id AND a.invoice_line_id=l.id),0) AS allocated,
          b.refundable,b.pending,l.charge_without_service_reason,covered.package_id,covered.cancelled,
          covered.package_services,covered.corrected_package_payable,
          ARRAY(SELECT a.id FROM receipt_allocations a WHERE a.tenant_id=l.tenant_id AND a.invoice_line_id=l.id ORDER BY a.id) AS allocations,
          ARRAY(SELECT a.id FROM financial_adjustments a WHERE a.tenant_id=l.tenant_id AND a.invoice_line_id=l.id ORDER BY a.id) AS adjustments,
          ARRAY(SELECT a.id FROM clinic_payment_refunds a WHERE a.tenant_id=l.tenant_id AND a.invoice_line_id=l.id ORDER BY a.id) AS refunds
        FROM invoice_lines l JOIN invoice_documents d ON d.tenant_id=l.tenant_id AND d.id=l.invoice_id
        CROSS JOIN LATERAL (
          SELECT coalesce(sum(x.amount_irr-f.refunded),0) AS refundable,coalesce(sum(r.reversed-f.refunded),0) AS pending
          FROM receipt_allocations x JOIN payment_receipts p ON p.tenant_id=x.tenant_id AND p.id=x.receipt_id
          CROSS JOIN LATERAL (SELECT coalesce(sum(amount_irr),0) AS reversed FROM receipt_allocations
             WHERE tenant_id=x.tenant_id AND reverses_allocation_id=x.id) r
          CROSS JOIN LATERAL (SELECT coalesce(sum(amount_irr),0) AS refunded FROM clinic_payment_refunds
             WHERE tenant_id=x.tenant_id AND original_allocation_id=x.id) f
          WHERE x.tenant_id=l.tenant_id AND x.invoice_line_id=l.id AND x.allocation_kind='APPLY'
            AND p.actor_type='STAFF_USER' AND p.payment_method IN ('CASH','POS','MANUAL_CARD_TRANSFER')
        ) b
        LEFT JOIN LATERAL (
          SELECT p.id AS package_id,c.id IS NOT NULL AS cancelled,
            ARRAY(SELECT DISTINCT unit.service_id FROM treatment_package_units unit
                  WHERE unit.tenant_id=p.tenant_id AND unit.package_id=p.id ORDER BY unit.service_id) AS package_services,
            CASE WHEN c.id IS NOT NULL THEN remaining.value_irr
              + least(p.maximum_cancellation_fee_irr,p.agreed_irr-remaining.value_irr) END AS corrected_package_payable
          FROM treatment_package_uses u JOIN treatment_package_agreements p ON p.tenant_id=u.tenant_id AND p.id=u.package_id
          LEFT JOIN treatment_package_cancellations c ON c.tenant_id=p.tenant_id AND c.package_id=p.id
          CROSS JOIN LATERAL (
            SELECT coalesce(sum(unit.value_irr),0) AS value_irr
            FROM effective_package_uses active JOIN treatment_package_units unit
              ON unit.tenant_id=active.tenant_id AND unit.package_id=active.package_id AND unit.ordinal=active.unit_ordinal
            WHERE active.tenant_id=p.tenant_id AND active.package_id=p.id AND active.id<>u.id
          ) remaining
          WHERE u.tenant_id=l.tenant_id AND u.service_record_id=:service_record AND p.invoice_line_id=l.id
        ) covered ON true
        WHERE l.tenant_id=:tenant AND (
          l.appointment_id=:appointment OR l.service_record_id=:service_record OR EXISTS (
            SELECT 1 FROM service_record_charge_links x WHERE x.tenant_id=l.tenant_id AND x.invoice_line_id=l.id
              AND x.service_record_id=:service_record
          ) OR EXISTS (SELECT 1 FROM treatment_package_uses u JOIN treatment_package_agreements p
             ON p.tenant_id=u.tenant_id AND p.id=u.package_id WHERE u.tenant_id=l.tenant_id
               AND u.service_record_id=:service_record AND p.invoice_line_id=l.id)
        ) ORDER BY l.id
    """,**params)).all()]


def _scope_id(value):
    return UUID(str(value)) if value is not None else None


async def _require_effect_scopes(principal, uow, *, assessment, facts, department_id, service_id, providers):
    effects = {
        "finance": (perm.FINANCE_INVOICE_VIEW, perm.FINANCE_ADJUSTMENT),
        "course": (perm.COURSES_VIEW, perm.COURSES_MANAGE),
        "stock": (perm.INVENTORY_VIEW, perm.INVENTORY_ADJUST),
        "share": (perm.PRACTITIONER_SHARE_REPORT, perm.FINANCE_ADJUSTMENT),
        "historical_share": (perm.PRACTITIONER_SHARE_REPORT, perm.FINANCE_ADJUSTMENT),
    }
    service = _scope_id(service_id)
    for component, permissions in effects.items():
        if not facts[component]:
            continue
        for permission in permissions if assessment == "ERRONEOUS" else permissions[:1]:
            allowed = await load_scopes(principal, uow, permission)
            departments = {row["department_id"] for row in facts["finance"]} if component == "finance" else {department_id}
            for department in departments:
                for provider in providers or [None]:
                    require_object_scope(allowed, department_id=_scope_id(department), service_id=service,
                                         provider_resource_id=_scope_id(provider))
            if component == "finance":
                for row in facts["finance"]:
                    for package_service in row.get("package_services") or []:
                        require_object_scope(allowed, department_id=_scope_id(row["department_id"]),
                                             service_id=_scope_id(package_service))


async def _plan(principal,uow,appointment_id,target,assessment,*,lock=False):
    tenant=principal.claims.tenant_id
    args={"tenant":tenant,"appointment":appointment_id}
    command=(await _rows(uow,"""
        SELECT a.id,a.aggregate_version,a.status,a.department_id,a.service_id,a.capacity_pool,a.scheduled_start_at_utc,
          a.beneficiary_patient_id AS patient_id,
          ARRAY(SELECT ar.resource_id FROM appointment_resource_allocations ar
            JOIN bookable_resources r ON r.tenant_id=ar.tenant_id AND r.id=ar.resource_id
            WHERE ar.tenant_id=a.tenant_id AND ar.appointment_id=a.id AND r.resource_type='PRACTITIONER'
            ORDER BY ar.resource_id) AS providers
        FROM appointments a WHERE a.tenant_id=:tenant AND a.id=:appointment
    """,**args)).one_or_none()
    if not command:
        raise NotFound("Appointment not found",code="appointment_not_found")
    if command["status"]!="COMPLETED" or command["capacity_pool"]!="MANUAL":
        raise Conflict("Review requires a completed manual appointment",code="exceptional_review_source_changed")
    if (assessment=="ACTUAL")!=(target=="COMPLETED"):
        raise ValidationFailed("Actual performance retains the completed outcome",code="exceptional_assessment_incompatible")
    if target=="NO_SHOW" and datetime.now(timezone.utc)<command["scheduled_start_at_utc"]:
        raise Conflict("No-show cannot be recorded before scheduled start",code="no_show_before_start")
    record = (await _rows(uow,"""
        SELECT id,occurred_at_utc,department_id FROM effective_service_records
        WHERE tenant_id=:tenant AND appointment_id=:appointment AND record_kind='PERFORMED'
    """,**args)).one_or_none()
    if not record:
        raise Conflict("An effective performed record is required",code="exceptional_review_source_changed")
    args["service_record"]=record["id"]
    lines=await _related_financial_lines(uow,args)
    if lock:
        invoices=sorted({row["invoice_id"] for row in lines})
        await _rows(uow,"SELECT id FROM appointments WHERE tenant_id=:tenant AND id=:appointment FOR UPDATE",**args)
        await _rows(uow,"""
            SELECT id FROM invoice_documents WHERE tenant_id=:tenant AND id=ANY(CAST(:invoices AS uuid[])) ORDER BY id FOR UPDATE
        """,**args,invoices=invoices)
        await _rows(uow,"""
            SELECT c.id FROM treatment_courses c WHERE c.tenant_id=:tenant AND EXISTS (
                SELECT 1 FROM treatment_course_sessions s WHERE s.tenant_id=c.tenant_id AND s.course_id=c.id
                  AND s.service_record_id=:service_record AND s.status='COMPLETED')
            ORDER BY c.id FOR UPDATE
        """,**args)
        await _rows(uow,"""
            SELECT l.id FROM inventory_lots l WHERE l.tenant_id=:tenant AND EXISTS (
                SELECT 1 FROM stock_movements m WHERE m.tenant_id=l.tenant_id AND m.lot_id=l.id
                  AND m.movement_kind='SERVICE_CONSUMPTION' AND (m.appointment_id=:appointment OR m.service_record_id=:service_record))
            ORDER BY l.id FOR UPDATE
        """,**args)
        result=await _plan(principal,uow,appointment_id,target,assessment)
        if sorted({UUID(row["invoice_id"]) for row in result["facts"]["finance"]})!=invoices:
            raise Conflict("Financial sources changed; refresh the plan",code="exceptional_plan_stale")
        return result
    course=[dict(row) for row in (await _rows(uow,"""
        SELECT s.id,c.id AS course_id,c.aggregate_version,s.session_no
        FROM treatment_course_sessions s JOIN treatment_courses c ON c.tenant_id=s.tenant_id AND c.id=s.course_id
        WHERE s.tenant_id=:tenant AND s.service_record_id=:service_record AND s.status='COMPLETED'
        ORDER BY s.id
    """,**args)).all()]
    stock=[dict(row) for row in (await _rows(uow,"""
        SELECT m.id,m.item_id,m.lot_id,-m.quantity_delta AS quantity,
          coalesce((SELECT sum(r.quantity_delta) FROM stock_movements r WHERE r.tenant_id=m.tenant_id
                    AND r.original_movement_id=m.id AND r.movement_kind='RETURN'),0) AS returned,
          ARRAY(SELECT r.id FROM stock_movements r WHERE r.tenant_id=m.tenant_id AND r.original_movement_id=m.id
                AND r.movement_kind='RETURN' ORDER BY r.id) AS returns
        FROM stock_movements m WHERE m.tenant_id=:tenant AND m.movement_kind='SERVICE_CONSUMPTION'
          AND (m.appointment_id=:appointment OR m.service_record_id=:service_record) ORDER BY m.id
    """,**args)).all()]
    shares=[dict(row) for row in (await _rows(uow,"""
        SELECT t.id,e.net,e.events
        FROM revenue_share_performed_terms t JOIN LATERAL (
          SELECT coalesce(sum(x.delta_irr),0) AS net,array_agg(x.id ORDER BY x.position) AS events
          FROM revenue_share_realization_events x WHERE x.tenant_id=t.tenant_id AND x.terms_id=t.id
        ) e ON e.events IS NOT NULL
        WHERE t.tenant_id=:tenant AND t.service_record_id=:service_record ORDER BY t.id
    """,**args)).all()]
    legacy_shares=[dict(row) for row in (await _rows(uow,"""
        SELECT a.id,a.invoice_line_id,a.beneficiary_kind,a.amount_irr+coalesce(sum(x.delta_irr),0) AS net,
          EXISTS (
            SELECT 1 FROM staff_practitioner_resources m JOIN appointment_resource_allocations ar
              ON ar.tenant_id=m.tenant_id AND ar.resource_id=m.bookable_resource_id
            WHERE m.tenant_id=a.tenant_id AND m.staff_profile_id=a.staff_profile_id AND ar.appointment_id=:appointment
          ) AS assigned,
          (SELECT f.id FROM financial_adjustments f
           WHERE f.tenant_id=a.tenant_id AND f.invoice_line_id=a.invoice_line_id AND f.invoice_id=a.invoice_id
             AND f.adjustment_kind='CHARGE_CANCELLATION' AND f.patient_delta_irr<0
           ORDER BY f.occurred_at_utc DESC,f.id DESC LIMIT 1) AS existing_release_id,
          ARRAY(SELECT y.id FROM revenue_share_adjustments y
                WHERE y.tenant_id=a.tenant_id AND y.original_share_id=a.id ORDER BY y.id) AS adjustment_ids
        FROM revenue_share_allocations a LEFT JOIN revenue_share_adjustments x ON x.tenant_id=a.tenant_id AND x.original_share_id=a.id
        WHERE a.tenant_id=:tenant AND a.invoice_line_id=ANY(CAST(:lines AS uuid[]))
        GROUP BY a.id,a.invoice_line_id,a.amount_irr ORDER BY a.id
    """,**args,lines=[row["id"] for row in lines])).all()]
    notes=[dict(row) for row in (await _rows(uow,"""
        SELECT id FROM encounter_clinical_notes WHERE tenant_id=:tenant AND appointment_id=:appointment ORDER BY id
    """,**args)).all()]
    # Complete evidence still contributes to version checks. Note content and IDs are never returned.
    clinical_scope=await load_scopes(principal,uow,perm.PRACTITIONER_CLINICAL_VIEW)
    show_clinical=SqlPermissionService(uow.session).allows(
        clinical_scope,department_id=record["department_id"],service_id=command["service_id"],
        provider_resource_id=command["providers"][0] if command["providers"] else None,
    )
    fields={"finance":lines,"course":course,"stock":stock,"share":shares,"historical_share":legacy_shares,"clinical":bool(notes) if show_clinical else False}
    released_lines = {row["id"] for row in _charge_releases({"facts": fields})}
    for row in legacy_shares:
        row["evidence_eligible"] = (
            row["net"] > 0 and row["beneficiary_kind"] in {"DOCTOR", "SPECIALIST"} and row["assigned"]
            and (row["invoice_line_id"] in released_lines or row["existing_release_id"] is not None)
        )

    await _require_effect_scopes(principal, uow, assessment=assessment, facts=fields,
                                 department_id=record["department_id"], service_id=command["service_id"],
                                 providers=command["providers"])
    stored=[dict(row) for row in (await _rows(uow,"""
        SELECT id,requested_status,assessment,state,evidence_reference,recorded_at_utc
        FROM appointment_performance_reviews WHERE tenant_id=:tenant AND source_service_record_id=:service_record
        ORDER BY recorded_at_utc DESC,id DESC LIMIT 10
    """,**args)).all()]
    snapshot=jsonable_encoder({"appointment":dict(command),"performance":dict(record),"assessment":assessment,
        "target_status":target,"facts":fields,"history":stored})
    return {**snapshot,"plan_token":fingerprint({**snapshot,"clinical_evidence":jsonable_encoder(notes)})}


def _charge_releases(plan):
    return [row for row in plan["facts"]["finance"]
            if row["line_kind"]=="SERVICE" and row["line_status"]=="ACTIVE" and row["status"]=="POSTED"
            and row["obligation"]>0 and not row["charge_without_service_reason"]]


def _draft_line_releases(plan):
    return [row for row in plan["facts"]["finance"]
            if row["line_kind"]=="SERVICE" and row["line_status"]=="ACTIVE" and row["status"]=="DRAFT"
            and not row["charge_without_service_reason"]]


def _package_charge_releases(plan):
    return [row for row in plan["facts"]["finance"] if row["cancelled"]
            and row["obligation"]>row["corrected_package_payable"]]


def _financial_confirmation_required(plan):
    return bool(_charge_releases(plan) or _draft_line_releases(plan) or _package_charge_releases(plan))


def _pending(plan, stock_attestation, *, financial_confirmation=False, share_evidence=None):
    facts=plan["facts"]
    pending=[]
    if not financial_confirmation and _financial_confirmation_required(plan):
        pending.append("FINANCE")
    verified = {str(share) for share in share_evidence.original_share_ids} if share_evidence else set()
    if any(row["net"] and row["id"] not in verified for row in facts["historical_share"]):
        pending.append("SHARE")
    if not stock_attestation and any(row["returned"]!=row["quantity"] for row in facts["stock"]):
        pending.append("STOCK")
    return pending


def _validate_historical_evidence(plan, evidence):
    if evidence is None:
        return
    eligible = {row["id"] for row in plan["facts"]["historical_share"] if row["evidence_eligible"]}
    supplied = {str(share) for share in evidence.original_share_ids}
    if plan["assessment"] != "ERRONEOUS" or supplied != eligible or len(supplied) != len(evidence.original_share_ids):
        raise ValidationFailed("Historical source must match the eligible original share records",
                               code="historical_share_evidence_mismatch")


async def _reverse_reviewed_historical_shares(uow, tenant, review, actor, plan, evidence, now):
    if evidence is None:
        return
    for row in plan["facts"]["historical_share"]:
        if not row["evidence_eligible"]:
            continue
        inserted = await _rows(uow, """
            INSERT INTO revenue_share_adjustments (
                id,tenant_id,original_share_id,financial_adjustment_id,delta_irr,reason_code,operator_user_id,
                actor_type,actor_id,department_id,shift_id,correlation_id,occurred_at_utc,created_at_utc
            )
            SELECT :id,:tenant,:share, f.id,:delta,'PERFORMANCE_CORRECTION',:actor,
                'STAFF_USER',:actor,f.department_id,f.shift_id,:review,:now,:now
            FROM financial_adjustments f
            WHERE f.tenant_id=:tenant AND f.invoice_line_id=:line
              AND f.adjustment_kind='CHARGE_CANCELLATION' AND f.patient_delta_irr<0
              AND (f.correlation_id=:review OR f.id=CAST(:existing AS uuid))
            ORDER BY (f.correlation_id=:review) DESC,f.occurred_at_utc DESC,f.id DESC LIMIT 1
            RETURNING id
        """, id=new_uuid7(), tenant=tenant, share=UUID(row["id"]), delta=-int(row["net"]), actor=actor,
             review=review, now=now, line=UUID(row["invoice_line_id"]), existing=row["existing_release_id"])
        if inserted.one_or_none() is None:
            raise Conflict("A linked financial release is required for the historical share",
                           code="historical_share_evidence_mismatch")


async def _apply_draft_line_releases(uow, tenant, actor, plan, reason, now):
    releases = _draft_line_releases(plan)
    if not releases:
        return
    invoices = sorted({UUID(row["invoice_id"]) for row in releases})
    await _rows(uow, """
        UPDATE invoice_lines SET line_status='REMOVED'
        WHERE tenant_id=:tenant AND id=ANY(CAST(:lines AS uuid[])) AND line_status='ACTIVE'
    """, tenant=tenant, lines=[UUID(row["id"]) for row in releases])
    await _rows(uow, """
        WITH disposition AS (
          SELECT d.id, NOT EXISTS (
            SELECT 1 FROM invoice_lines l WHERE l.tenant_id=d.tenant_id AND l.invoice_id=d.id AND l.line_status='ACTIVE'
          ) AS is_empty
          FROM invoice_documents d WHERE d.tenant_id=:tenant AND d.id=ANY(CAST(:invoices AS uuid[]))
        )
        UPDATE invoice_documents d SET status=CASE WHEN disposition.is_empty THEN 'VOIDED' ELSE 'DRAFT' END,
          voided_at_utc=CASE WHEN disposition.is_empty THEN CAST(:now AS timestamptz) END,
          voided_by_user_id=CASE WHEN disposition.is_empty THEN CAST(:actor AS uuid) END,
          void_reason=CASE WHEN disposition.is_empty THEN :reason END,
          aggregate_version=d.aggregate_version+1,updated_at_utc=:now
        FROM disposition WHERE d.tenant_id=:tenant AND d.id=disposition.id AND d.status='DRAFT'
    """, tenant=tenant, invoices=invoices, actor=actor, reason=reason[:200], now=now)


async def _apply_charge_releases(uow, tenant, review_id, actor, plan, reason, now):
    await _apply_draft_line_releases(uow, tenant, actor, plan, reason, now)
    finance=SqlFinanceOps(uow.session)
    for row in _charge_releases(plan) + _package_charge_releases(plan):
        department=UUID(row["department_id"]) if row["department_id"] else None
        shift=await finance.current_shift(tenant_id=tenant,department_id=department,required=True)
        amount=row["obligation"]
        reason_code="PERFORMANCE_CORRECTION"
        if row["cancelled"]:
            amount-=row["corrected_package_payable"]
            reason_code="PACKAGE_PERFORMANCE_CORRECTION"
        await SqlLineSettlement(uow.session).execute(
            tenant_id=tenant,invoice_id=UUID(row["invoice_id"]),line_id=UUID(row["id"]),user_id=actor,now=now,
            shift_id=shift,operation="PERFORMANCE_CORRECTION",amount=amount,method=None,
            reason_code=reason_code,reason_text=reason,confirm_money_out=False,
            expected={"payable_irr":row["obligation"],"paid_irr":row["allocated"],
                      "refundable_irr":row["refundable"],"pending_irr":row["pending"]},
            charge_correction_id=review_id,
        )


async def _reverse_recognized_shares(uow,tenant,review_id,actor,record,reason,evidence,now):
    await _rows(uow,"""
        INSERT INTO revenue_share_realization_events (
          id,tenant_id,terms_id,invoice_line_id,contractual_irr,collected_irr,cumulative_irr,
          delta_irr,clinic_funded_irr,operator_user_id,correlation_id,occurred_at_utc,event_kind,
          reverses_event_id,funding_reason,evidence_reference,performance_review_id,package_use_id
        )
        SELECT gen_random_uuid(),p.tenant_id,p.terms_id,p.invoice_line_id,p.contractual_irr,0,0,
          -p.cumulative_irr,0,:actor,:review,:now,
          CASE WHEN p.clinic_funded_irr>0 THEN 'CLINIC_REVERSAL' ELSE 'PERFORMANCE_REVERSAL' END,
          coalesce(p.reverses_event_id,p.id),:reason,:evidence,:review,p.package_use_id
        FROM revenue_share_performed_terms t
        JOIN LATERAL (
          SELECT * FROM revenue_share_realization_events e WHERE e.tenant_id=t.tenant_id AND e.terms_id=t.id
          ORDER BY position DESC LIMIT 1
        ) p ON p.cumulative_irr>0
        WHERE t.tenant_id=:tenant AND t.service_record_id=:record
        ORDER BY t.staff_profile_id
    """,tenant=tenant,review=review_id,actor=actor,record=record,reason=reason,evidence=evidence,now=now)


async def _restore_course_units(uow,tenant,review_id,courses,now):
    for row in courses:
        course=UUID(row["course_id"])
        await _rows(uow,"""
            UPDATE treatment_course_sessions SET status='SUPERSEDED',exceptional_review_id=:review,updated_at_utc=:now
            WHERE tenant_id=:tenant AND id=:session AND status='COMPLETED'
        """,tenant=tenant,session=UUID(row["id"]),review=review_id,now=now)
        await _rows(uow,"""
            UPDATE treatment_courses c SET completed_session_count=completed_session_count-1,
              last_completion_date_tehran=(SELECT max(s.completion_tehran_date) FROM treatment_course_sessions s
                WHERE s.tenant_id=c.tenant_id AND s.course_id=c.id AND s.status='COMPLETED'),
              status=CASE WHEN status IN ('ACTIVE','COMPLETED') THEN 'REASSESSMENT_REQUIRED' ELSE status END,
              next_suggested_date_tehran=NULL,aggregate_version=aggregate_version+1,updated_at_utc=:now
            WHERE c.tenant_id=:tenant AND c.id=:course
        """,tenant=tenant,course=course,now=now)
        await _rows(uow,"""
            UPDATE treatment_recall_schedules SET status='SUPERSEDED',updated_at_utc=:now
            WHERE tenant_id=:tenant AND course_id=:course AND status IN ('SCHEDULED','ATTEMPTED','RETRYABLE')
        """,tenant=tenant,course=course,now=now)


@router.get("/{appointment_id}/exceptional-review")
async def exceptional_impact(appointment_id:UUID,principal:Principal,uow:Uow,
                             target_status:Target="COMPLETED",assessment:Assessment="ACTUAL") -> dict:
    await _review_scope(principal,uow,appointment_id)
    plan=await _plan(principal,uow,appointment_id,target_status,assessment)
    return {**plan,"pending_effects":_pending(plan,None) if assessment=="ERRONEOUS" else [],
            "charge_release_required":assessment=="ERRONEOUS" and _financial_confirmation_required(plan)}


@router.post("/{appointment_id}/exceptional-review")
async def apply_exceptional_review(appointment_id:UUID,body:ReviewIn,principal:Principal,uow:Uow,idempotency_key:Key=None) -> dict:
    await _review_scope(principal,uow,appointment_id)
    tenant=principal.claims.tenant_id
    key=validate_key(idempotency_key)

    async def action():
        plan=await _plan(principal,uow,appointment_id,body.target_status,body.assessment,lock=True)
        if plan["plan_token"]!=body.plan_token or plan["appointment"]["aggregate_version"]!=body.expected_version:
            raise Conflict("Dependent facts changed; refresh the plan",code="exceptional_plan_stale")
        if body.resume_review_id and not any(str(body.resume_review_id)==row["id"] and row["state"]=="AWAITING_EFFECTS"
                                             and row["evidence_reference"]==body.evidence_reference
                                             for row in plan["history"]):
            raise Conflict("Pending review does not match the evidence",code="exceptional_evidence_stale")
        _validate_historical_evidence(plan, body.historical_share_evidence)
        pending=(_pending(plan,body.stock_movement_evidence,financial_confirmation=body.confirm_financial_release,
                          share_evidence=body.historical_share_evidence)
                 if body.assessment=="ERRONEOUS" else [])
        review_id=new_uuid7()
        now=datetime.now(timezone.utc)
        state="AWAITING_EFFECTS" if pending else "APPLIED"
        effects={"facts":plan["facts"],"pending":pending,"stock_movement_evidence":body.stock_movement_evidence,
                 "confirmed_financial_release":body.confirm_financial_release,"providers":plan["appointment"]["providers"]}
        if body.historical_share_evidence:
            effects["historical_share_evidence"] = body.historical_share_evidence.model_dump(mode="json")
        await _rows(uow,"""
            INSERT INTO appointment_performance_reviews (
              id,tenant_id,appointment_id,expected_version,source_service_record_id,requested_status,
              assessment,state,reason,evidence_reference,effects,recorded_by_user_id,recorded_at_utc,amendments_review_id
            ) VALUES (:id,:tenant,:appointment,:version,:record,:target,:assessment,:state,:reason,:evidence,
                      CAST(:effects AS jsonb),:actor,:now,:resume)
        """,id=review_id,tenant=tenant,appointment=appointment_id,version=body.expected_version,
             record=UUID(plan["performance"]["id"]),target=body.target_status,assessment=body.assessment,state=state,
             reason=body.reason,evidence=body.evidence_reference,effects=json.dumps(effects),actor=principal.account.id,
             now=now,resume=body.resume_review_id)
        version=body.expected_version
        if state=="APPLIED" and body.assessment=="ERRONEOUS":
            await _apply_charge_releases(uow,tenant,review_id,principal.account.id,plan,body.reason,now)
            await _reverse_reviewed_historical_shares(uow,tenant,review_id,principal.account.id,plan,
                                                      body.historical_share_evidence,now)
            await _reverse_recognized_shares(uow,tenant,review_id,principal.account.id,UUID(plan["performance"]["id"]),
                                             body.reason,body.evidence_reference,now)
            for row in plan["facts"]["finance"]:
                if row["package_id"]:
                    await _rows(uow,"""
                        SELECT ops_sync_package_collections(:tenant,:package,NULL,:actor,NULL,:review,:now,:review)
                    """,tenant=tenant,package=UUID(row["package_id"]),actor=principal.account.id,review=review_id,now=now)
            await _restore_course_units(uow,tenant,review_id,plan["facts"]["course"],now)
            admin=SqlAppointmentAdmin(uow.session)
            version=await admin.transition_appointment(tenant_id=tenant,appointment_id=appointment_id,
                expected_version=body.expected_version,new_status=body.target_status,start_at_utc=None,end_at_utc=None,now=now)
            if version is None:
                raise Conflict("Appointment changed",code="exceptional_plan_stale")
            await admin.set_allocation_status(tenant_id=tenant,appointment_id=appointment_id,new_status=body.target_status,
                                              from_states=("CONFIRMED","CHECKED_IN","COMPLETED"))
            await SqlOutboxStore(uow.session).stage(tenant_id=tenant,message_type="appointment.status_corrected",
                payload={"event_type":"appointment.status_corrected","appointment_id":str(appointment_id),"aggregate_version":version})
        await SqlAuditStore(uow.session).append(tenant_id=tenant,actor_type="USER_ACCOUNT",actor_id=principal.account.id,
            operation="appointment.exceptional_review",target_type="appointment",target_id=appointment_id,
            details={"review_id":str(review_id),"state":state,"assessment":body.assessment,"pending_effects":pending})
        return {"id":str(review_id),"state":state,"pending_effects":pending,"aggregate_version":version}

    async def authorize_replay(result):
        review = (await _rows(uow, """
            SELECT r.assessment,r.effects,s.department_id,s.service_id,
              ARRAY(SELECT ar.resource_id FROM appointment_resource_allocations ar
                    JOIN bookable_resources b ON b.tenant_id=ar.tenant_id AND b.id=ar.resource_id
                    WHERE ar.tenant_id=r.tenant_id AND ar.appointment_id=r.appointment_id
                      AND b.resource_type='PRACTITIONER' ORDER BY ar.resource_id) AS historical_providers
            FROM appointment_performance_reviews r JOIN service_records s
              ON s.tenant_id=r.tenant_id AND s.id=r.source_service_record_id
            WHERE r.tenant_id=:tenant AND r.id=:review AND r.appointment_id=:appointment
              AND r.recorded_by_user_id=:actor
        """, tenant=tenant, review=UUID(result["id"]), appointment=appointment_id,
             actor=principal.account.id)).one_or_none()
        if not review:
            raise NotFound("Review not found", code="exceptional_review_source_changed")
        await _require_effect_scopes(
            principal, uow, assessment=review["assessment"], facts=review["effects"]["facts"],
            department_id=review["department_id"], service_id=review["service_id"],
            providers=review["effects"].get("providers", review["historical_providers"]),
        )

    result,replayed=await run_idempotent(uow,tenant_id=tenant,principal_id=principal.claims.principal_id,
        scope=f"appointment.exceptional_review:{appointment_id}",key=key,
        request_payload=body.model_dump(mode="json"),action=action,authorize_replay=authorize_replay)
    return {**result,"replayed":replayed}
