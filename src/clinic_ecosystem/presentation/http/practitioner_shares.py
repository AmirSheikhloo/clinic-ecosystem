"""Manage practitioner share rules and read the existing revenue-share ledger."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field
from sqlalchemy import text

from clinic_ecosystem.application.shared.errors import Conflict, NotFound, PreconditionFailed, ValidationFailed
from clinic_ecosystem.domain.access import permissions as perm
from clinic_ecosystem.infrastructure.persistence.audit import SqlAuditStore
from clinic_ecosystem.infrastructure.persistence.uow import SqlAlchemyUnitOfWork
from clinic_ecosystem.presentation.http.dependencies import AuthenticatedPrincipal, get_authenticated_principal, get_uow
from clinic_ecosystem.presentation.http.scope_access import load_scopes, require_object_scope
from clinic_ecosystem.shared_kernel.uuid7 import new_uuid7

router = APIRouter(prefix="/api/v1/finance/practitioner-shares", tags=["practitioner-shares"])
Principal = Annotated[AuthenticatedPrincipal, Depends(get_authenticated_principal)]
Uow = Annotated[SqlAlchemyUnitOfWork, Depends(get_uow)]
MAX_EXPORT_ROWS = 10_000


class RuleIn(BaseModel):
    service_id: UUID | None = None
    rule_kind: Literal["PERCENT_BPS", "FIXED_IRR"]
    rule_value: int = Field(strict=True, ge=0, le=9_223_372_036_854_775_807)
    discount_policy: Literal["AFFECTS_SHARE", "CLINIC_FUNDED"] = "AFFECTS_SHARE"
    is_active: bool = True
    expected_version: int = Field(ge=0, lt=2_147_483_647)


async def _rule_context(principal: Principal, uow: Uow, staff_id: UUID) -> dict:
    require_object_scope(await load_scopes(principal, uow, perm.PRACTITIONER_SHARE_CONFIGURE))
    await _require_schema(uow, "public.practitioner_share_rule_versions")
    params = {"tenant": principal.claims.tenant_id, "staff": staff_id}
    active = await uow.session.scalar(text("""
        SELECT is_active FROM staff_profiles WHERE tenant_id=:tenant AND id=:staff
          AND staff_kind IN ('DOCTOR','SPECIALIST','PRACTITIONER','MULTI_PRACTITIONER')
    """), params)
    if active is None:
        raise NotFound("Practitioner profile not found", code="practitioner_not_found")
    return {**params, "staff_active": active}


async def _require_schema(uow: Uow, relation: str) -> None:
    if not await uow.session.scalar(text("SELECT to_regclass(:relation) IS NOT NULL"), {"relation": relation}):
        raise Conflict("Operational schema unavailable", code="ops_schema_unavailable")


@router.get("/staff/{staff_id}/rules")
async def list_rules(principal: Principal, uow: Uow, staff_id: UUID, service_id: UUID | None = None) -> dict:
    params = await _rule_context(principal, uow, staff_id)
    rows = (await uow.session.execute(text("""
        SELECT DISTINCT ON (r.service_id) r.service_id, s.service_name, r.version, r.rule_kind,
          r.rule_value::text, r.discount_policy, r.is_active, r.created_at_utc
        FROM practitioner_share_rule_versions r
        LEFT JOIN services s ON s.tenant_id=r.tenant_id AND s.id=r.service_id
        WHERE r.tenant_id=:tenant AND r.staff_profile_id=:staff
        ORDER BY r.service_id NULLS FIRST, r.version DESC
    """), params)).mappings().all()
    active = {row["service_id"]: dict(row) for row in rows if row["is_active"]}
    return {"items": [dict(row) for row in rows], "effective": active.get(service_id) or active.get(None)}


@router.get("/staff/{staff_id}/history")
async def rule_history(
    principal: Principal, uow: Uow, staff_id: UUID, service_id: UUID | None = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 25,
    before_version: Annotated[int | None, Query(ge=1)] = None,
) -> dict:
    params = await _rule_context(principal, uow, staff_id)
    rows = (await uow.session.execute(text("""
        SELECT version, rule_kind, rule_value::text, discount_policy, is_active, created_by_user_id, created_at_utc
        FROM practitioner_share_rule_versions
        WHERE tenant_id=:tenant AND staff_profile_id=:staff
          AND service_id IS NOT DISTINCT FROM CAST(:service AS uuid)
          AND (CAST(:before AS integer) IS NULL OR version < :before)
        ORDER BY version DESC LIMIT :limit
    """), {**params, "service": service_id, "before": before_version, "limit": limit + 1})).mappings().all()
    return {"items": [dict(row) for row in rows[:limit]],
            "next_before_version": rows[limit - 1]["version"] if len(rows) > limit else None}


@router.put("/staff/{staff_id}/rules")
async def save_rule(principal: Principal, uow: Uow, staff_id: UUID, body: RuleIn) -> dict:
    params = await _rule_context(principal, uow, staff_id)
    if body.rule_kind == "PERCENT_BPS" and body.rule_value > 10000:
        raise ValidationFailed("Percentage cannot exceed 100%", code="share_rule_invalid")
    if body.is_active and not params["staff_active"]:
        raise Conflict("Practitioner is inactive", code="practitioner_inactive")
    params["service"] = body.service_id
    if body.service_id is not None:
        service_active = await uow.session.scalar(text("""
            SELECT is_active FROM services WHERE tenant_id=:tenant AND id=:service
        """), params)
        if service_active is None or (body.is_active and not service_active):
            raise NotFound("Service not available", code="service_not_found")

    # Scope is known before locking; first creation and subsequent versions serialize on the same key.
    lock_key = f"ops.share-rule:{params['tenant']}:{staff_id}:{body.service_id}"
    await uow.session.execute(text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"), {"key": lock_key})
    require_object_scope(await load_scopes(principal, uow, perm.PRACTITIONER_SHARE_CONFIGURE))
    previous = (await uow.session.execute(text("""
        SELECT version, rule_kind, rule_value, discount_policy, is_active FROM practitioner_share_rule_versions
        WHERE tenant_id=:tenant AND staff_profile_id=:staff
          AND service_id IS NOT DISTINCT FROM CAST(:service AS uuid)
        ORDER BY version DESC LIMIT 1
    """), params)).mappings().one_or_none()
    current_version = previous["version"] if previous else 0
    if current_version != body.expected_version:
        raise PreconditionFailed("Share rule was changed", extra={"current_version": current_version})
    if not body.is_active and previous is None:
        raise ValidationFailed("No rule exists to deactivate", code="share_rule_invalid")
    values = (body.rule_kind, body.rule_value, body.discount_policy, body.is_active)
    if previous and tuple(previous[name] for name in ("rule_kind", "rule_value", "discount_policy", "is_active")) == values:
        return {"version": current_version}

    rule_id = new_uuid7()
    version = current_version + 1
    await uow.session.execute(text("""
        INSERT INTO practitioner_share_rule_versions (id,tenant_id,staff_profile_id,service_id,version,
          rule_kind,rule_value,discount_policy,is_active,created_by_user_id,created_at_utc)
        VALUES (:id,:tenant,:staff,:service,:version,:kind,:value,:discount_policy,:active,:actor,clock_timestamp())
    """), {**params, "id": rule_id, "version": version, "kind": body.rule_kind,
            "value": body.rule_value, "discount_policy": body.discount_policy,
            "active": body.is_active, "actor": principal.account.id})
    await SqlAuditStore(uow.session).append(
        tenant_id=params["tenant"], actor_type="USER_ACCOUNT", actor_id=principal.account.id,
        operation="finance.practitioner_share_rule_saved", target_type="practitioner_share_rule", target_id=rule_id,
        details={"staff_profile_id": str(staff_id), "service_id": str(body.service_id) if body.service_id else None,
                 "version": version, "rule_kind": body.rule_kind, "rule_value": body.rule_value,
                 "discount_policy": body.discount_policy, "is_active": body.is_active},
    )
    await uow.commit()
    return {"version": version}


@router.get("/recorded")
async def recorded_shares(
    principal: Principal, uow: Uow, start_at_utc: datetime, end_at_utc: datetime,
    staff_id: UUID | None = None, service_id: UUID | None = None, department_id: UUID | None = None,
    own: bool = False, limit: Annotated[int, Query(ge=1, le=100)] = 25,
    offset: Annotated[int, Query(ge=0, le=10000)] = 0,
    export_all: bool = False,
) -> dict:
    permission = perm.PRACTITIONER_SHARE_VIEW_OWN if own else perm.PRACTITIONER_SHARE_REPORT
    # Own access is narrower than its grant: the beneficiary is bound to the actor's person.
    require_object_scope(await load_scopes(principal, uow, permission))
    await _require_schema(uow, "public.revenue_share_allocations")
    if (start_at_utc.utcoffset() is None or end_at_utc.utcoffset() is None
            or not timedelta(0) < end_at_utc - start_at_utc <= timedelta(days=31)):
        raise ValidationFailed("Invalid share report range", code="invalid_time_range")
    limit, offset = _report_page(limit,offset,export_all)
    params = {"tenant": principal.claims.tenant_id, "start": start_at_utc, "end": end_at_utc,
              "staff": staff_id, "service": service_id, "department": department_id,
              "own": own, "person": principal.account.person_id if own else None,
              "limit": limit + 1, "offset": offset}
    has_realization = await uow.session.scalar(
        text("SELECT to_regclass('public.revenue_share_realization_events') IS NOT NULL")
    )
    realized_union = """
        UNION ALL
        SELECT t.staff_profile_id, concat_ws(' ',p.first_name,p.last_name), sr.service_id,
          s.service_name, COALESCE(l.department_id,i.department_id), d.department_name,
          greatest(e.delta_irr,0), least(e.delta_irr,0)
        FROM revenue_share_realization_events e
        JOIN revenue_share_performed_terms t ON t.tenant_id=e.tenant_id AND t.id=e.terms_id
        JOIN staff_profiles sp ON sp.tenant_id=t.tenant_id AND sp.id=t.staff_profile_id
        JOIN tenant_persons p ON p.tenant_id=sp.tenant_id AND p.id=sp.person_id
        JOIN service_records sr ON sr.tenant_id=t.tenant_id AND sr.id=t.service_record_id
        JOIN invoice_lines l ON l.tenant_id=e.tenant_id AND l.id=e.invoice_line_id
        JOIN invoice_documents i ON i.tenant_id=l.tenant_id AND i.id=l.invoice_id
        JOIN services s ON s.tenant_id=sr.tenant_id AND s.id=sr.service_id
        LEFT JOIN departments d ON d.tenant_id=l.tenant_id AND d.id=COALESCE(l.department_id,i.department_id)
        WHERE e.tenant_id=:tenant AND e.occurred_at_utc>=:start AND e.occurred_at_utc<:end
          AND e.delta_irr<>0 AND (NOT :own OR sp.person_id=CAST(:person AS uuid))
          AND (CAST(:staff AS uuid) IS NULL OR t.staff_profile_id=:staff)
          AND (CAST(:service AS uuid) IS NULL OR sr.service_id=:service)
          AND (CAST(:department AS uuid) IS NULL OR COALESCE(l.department_id,i.department_id)=:department)
    """ if has_realization else ""
    rows = (await uow.session.execute(text(f"""
        WITH entries AS (
            SELECT a.id, a.staff_profile_id, concat_ws(' ',p.first_name,p.last_name) AS staff_name,
              l.service_id, s.service_name, COALESCE(l.department_id,i.department_id) AS department_id,
              d.department_name, a.amount_irr, a.created_at_utc
            FROM revenue_share_allocations a
            JOIN invoice_documents i ON i.tenant_id=a.tenant_id AND i.id=a.invoice_id
            JOIN invoice_lines l ON l.tenant_id=a.tenant_id AND l.id=a.invoice_line_id AND l.invoice_id=i.id
            JOIN staff_profiles sp ON sp.tenant_id=a.tenant_id AND sp.id=a.staff_profile_id
            JOIN tenant_persons p ON p.tenant_id=sp.tenant_id AND p.id=sp.person_id
            LEFT JOIN services s ON s.tenant_id=l.tenant_id AND s.id=l.service_id
            LEFT JOIN departments d ON d.tenant_id=l.tenant_id AND d.id=COALESCE(l.department_id,i.department_id)
            WHERE a.tenant_id=:tenant AND a.beneficiary_kind IN ('DOCTOR','SPECIALIST')
              AND i.status IN ('POSTED','VOIDED') AND a.created_at_utc>=:start AND a.created_at_utc<:end
              AND (NOT :own OR sp.person_id=CAST(:person AS uuid))
              AND (CAST(:staff AS uuid) IS NULL OR a.staff_profile_id=:staff)
              AND (CAST(:service AS uuid) IS NULL OR l.service_id=:service)
              AND (CAST(:department AS uuid) IS NULL OR COALESCE(l.department_id,i.department_id)=:department)
        ), changes AS (
            SELECT a.original_share_id, SUM(a.delta_irr) AS delta
            FROM revenue_share_adjustments a JOIN entries e ON e.id=a.original_share_id
            WHERE a.tenant_id=:tenant AND a.occurred_at_utc<:end GROUP BY a.original_share_id
        ), facts AS (
            SELECT e.staff_profile_id,e.staff_name,e.service_id,e.service_name,e.department_id,e.department_name,
              e.amount_irr AS gross, COALESCE(c.delta,0) AS adjustment
            FROM entries e LEFT JOIN changes c ON c.original_share_id=e.id
            {realized_union}
        )
        SELECT staff_profile_id,staff_name,service_id,service_name,department_id,department_name,
          SUM(gross)::text AS gross_share_irr,SUM(adjustment)::text AS adjustment_irr,
          SUM(gross+adjustment)::text AS net_share_irr,
          (SUM(SUM(gross+adjustment)) OVER ())::text AS range_net_irr
        FROM facts
        GROUP BY staff_profile_id,staff_name,service_id,service_name,department_id,department_name
        ORDER BY staff_name,staff_profile_id,service_name,service_id,department_name,department_id
        LIMIT :limit OFFSET :offset
    """), params)).mappings().all()
    amount = rows[0]["range_net_irr"] if rows else "0" if offset == 0 else None
    _require_complete_export(len(rows),export_all)
    return {"items": [{key:value for key,value in row.items() if key != "range_net_irr"} for row in rows[:limit]],
            "has_more": len(rows) > limit, "range_net_irr": amount}


@router.get("/realizations")
async def share_realizations(
    principal: Principal, uow: Uow, start_at_utc: datetime, end_at_utc: datetime,
    staff_id: UUID | None = None, service_id: UUID | None = None, department_id: UUID | None = None,
    own: bool = False, limit: Annotated[int, Query(ge=1,le=100)] = 25,
    offset: Annotated[int, Query(ge=0,le=10000)] = 0,
    export_all: bool = False,
    date_basis: Literal["recognition", "performance"] = "recognition",
) -> dict:
    permission = perm.PRACTITIONER_SHARE_VIEW_OWN if own else perm.PRACTITIONER_SHARE_REPORT
    require_object_scope(await load_scopes(principal,uow,permission))
    await _require_schema(uow,"public.revenue_share_realization_events")
    if (start_at_utc.utcoffset() is None or end_at_utc.utcoffset() is None
            or not timedelta(0)<end_at_utc-start_at_utc<=timedelta(days=31)):
        raise ValidationFailed("Invalid share report range",code="invalid_time_range")
    limit, offset = _report_page(limit,offset,export_all)
    params = {"tenant":principal.claims.tenant_id,"person":principal.account.person_id,"own":own,
              "start":start_at_utc,"end":end_at_utc,"staff":staff_id,"service":service_id,
              "department":department_id,"limit":limit+1,"offset":offset,"date_basis":date_basis}
    rows = (await uow.session.execute(text("""
        WITH page AS (
          SELECT e.*, c.service_record_id,c.staff_profile_id,c.rule_id,c.policy_override_id,c.shared_plan_id,
            concat_ws(' ',person.first_name,person.last_name) AS staff_name,
            sr.occurred_at_utc AS performed_at_utc,s.service_name,d.department_name,
            coalesce(pu.value_irr,l.gross_service_amount) AS gross_service_amount,l.discount_amount,
            coalesce(pu.value_irr,l.patient_payable_amount) AS patient_payable_amount
          FROM revenue_share_realization_events e
          JOIN revenue_share_performed_terms c ON c.tenant_id=e.tenant_id AND c.id=e.terms_id
          JOIN service_records sr ON sr.tenant_id=c.tenant_id AND sr.id=c.service_record_id
          JOIN staff_profiles p ON p.tenant_id=c.tenant_id AND p.id=c.staff_profile_id
          JOIN tenant_persons person ON person.tenant_id=p.tenant_id AND person.id=p.person_id
          JOIN invoice_lines l ON l.tenant_id=e.tenant_id AND l.id=e.invoice_line_id
          JOIN invoice_documents i ON i.tenant_id=l.tenant_id AND i.id=l.invoice_id
          JOIN services s ON s.tenant_id=sr.tenant_id AND s.id=sr.service_id
          LEFT JOIN treatment_package_uses u ON u.tenant_id=e.tenant_id AND u.id=e.package_use_id
          LEFT JOIN treatment_package_units pu ON pu.tenant_id=u.tenant_id AND pu.package_id=u.package_id AND pu.ordinal=u.unit_ordinal
          LEFT JOIN departments d ON d.tenant_id=l.tenant_id AND d.id=COALESCE(l.department_id,i.department_id)
          WHERE e.tenant_id=:tenant AND (
            (:date_basis='recognition' AND e.occurred_at_utc>=:start AND e.occurred_at_utc<:end)
            OR (:date_basis='performance' AND sr.occurred_at_utc>=:start AND sr.occurred_at_utc<:end)
          )
            AND (NOT :own OR p.person_id=CAST(:person AS uuid))
            AND (CAST(:staff AS uuid) IS NULL OR c.staff_profile_id=:staff)
            AND (CAST(:service AS uuid) IS NULL OR sr.service_id=:service)
            AND (CAST(:department AS uuid) IS NULL OR COALESCE(l.department_id,i.department_id)=:department)
          ORDER BY e.occurred_at_utc DESC,e.position DESC LIMIT :limit OFFSET :offset
        )
        SELECT e.id,e.staff_name,e.service_name,e.department_name,e.occurred_at_utc,e.performed_at_utc,
          CASE WHEN e.event_kind<>'ORDINARY' THEN e.event_kind
               WHEN a.id IS NOT NULL THEN a.allocation_kind
               WHEN e.package_use_id IS NOT NULL THEN 'PACKAGE_REDEMPTION'
               WHEN e.correlation_id=e.service_record_id THEN 'PERFORMED' ELSE 'POSTED' END AS source_kind,
          COALESCE(a.id,e.correlation_id) AS source_id,
          e.event_kind,e.reverses_event_id,e.package_use_id,
          r.version AS rule_version,r.created_at_utc AS rule_valid_from_utc,r.rule_kind,
          r.rule_value::text AS rule_value,coalesce(p.selected_policy,r.discount_policy) AS discount_policy,
          coalesce(p.default_policy,r.discount_policy) AS default_discount_policy,e.policy_override_id,
          e.shared_plan_id,m.weight::text AS basis_weight,m.gross_basis_irr::text AS gross_basis_irr,
          m.payable_basis_irr::text AS payable_basis_irr,
          e.gross_service_amount::text AS tariff_irr,e.discount_amount::text AS discount_irr,
          e.patient_payable_amount::text AS payable_irr,e.collected_irr::text AS collected_irr,
          e.contractual_irr::text AS contractual_irr,e.cumulative_irr::text AS realized_irr,
          e.delta_irr::text AS delta_irr,e.clinic_funded_irr::text AS clinic_funded_irr,
          (e.cumulative_irr-e.clinic_funded_irr)::text AS patient_funded_irr,
          CASE WHEN NOT :own THEN greatest(e.collected_irr-others.total,0)::text ELSE NULL END AS clinic_remainder_irr
        FROM page e
        JOIN practitioner_share_rule_versions r ON r.tenant_id=e.tenant_id AND r.id=e.rule_id
        LEFT JOIN invoice_line_share_policies p ON p.tenant_id=e.tenant_id AND p.id=e.policy_override_id
        LEFT JOIN invoice_shared_share_members m ON m.tenant_id=e.tenant_id
          AND m.plan_id=e.shared_plan_id AND m.staff_profile_id=e.staff_profile_id
        LEFT JOIN receipt_allocations a ON a.tenant_id=e.tenant_id AND a.id=e.source_allocation_id
        LEFT JOIN LATERAL (
          SELECT sum(peer.cumulative_irr) AS total FROM revenue_share_realization_events peer
          WHERE NOT :own AND peer.event_kind='ORDINARY' AND peer.tenant_id=e.tenant_id AND peer.invoice_line_id=e.invoice_line_id
            AND peer.source_allocation_id IS NOT DISTINCT FROM e.source_allocation_id
            AND peer.package_use_id IS NOT DISTINCT FROM e.package_use_id
        ) others ON true
        ORDER BY e.occurred_at_utc DESC,e.position DESC
    """),params)).mappings().all()
    _require_complete_export(len(rows),export_all)
    return {"items":[dict(row) for row in rows[:limit]],"has_more":len(rows)>limit}


def _report_page(limit: int, offset: int, export_all: bool) -> tuple[int,int]:
    return (MAX_EXPORT_ROWS,0) if export_all else (limit,offset)


def _require_complete_export(rows: int, export_all: bool) -> None:
    if export_all and rows>MAX_EXPORT_ROWS:
        raise ValidationFailed("Narrow the range or filters for a complete export",code="share_export_range_too_large")
