"""Independent commercial treatment agreements backed by the clinic ledger."""

from __future__ import annotations

from datetime import date, datetime, timezone
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Header, Query
from pydantic import BaseModel, Field, StringConstraints
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from clinic_ecosystem.application.shared.errors import Conflict, NotFound, ValidationFailed
from clinic_ecosystem.application.shared.idempotent import run_idempotent, validate_key
from clinic_ecosystem.domain.access import permissions as perm
from clinic_ecosystem.infrastructure.persistence.audit import SqlAuditStore
from clinic_ecosystem.infrastructure.persistence.appointment_admin import SqlAppointmentAdmin
from clinic_ecosystem.infrastructure.persistence.finance_ops import SqlFinanceOps
from clinic_ecosystem.infrastructure.persistence.line_settlement import SqlLineSettlement
from clinic_ecosystem.infrastructure.persistence.permissions import SqlPermissionService
from clinic_ecosystem.presentation.http.finance import Principal, Uow, _require_ops
from clinic_ecosystem.presentation.http.schedule_validation import require_department_eligibility
from clinic_ecosystem.presentation.http.scope_access import load_scopes, require_object_scope
from clinic_ecosystem.shared_kernel.uuid7 import new_uuid7

router = APIRouter(prefix="/api/v1/finance/treatment-packages", tags=["finance"])
Key = Annotated[str | None, Header(alias="Idempotency-Key")]
Title = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
Reference = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160)]
Reason = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]


class UnitIn(BaseModel):
    service_id: UUID
    count: int = Field(ge=1, le=100)
    weight: int = Field(default=1, ge=1, le=100_000)


class PurchaseIn(BaseModel):
    patient_id: UUID
    department_id: UUID | None = None
    course_id: UUID | None = None
    reference: Reference
    title: Title
    price_irr: int = Field(ge=1, le=999_999_999_999)
    agreed_cancellation_fee_irr: int = Field(default=0, ge=0, le=999_999_999_999)
    expires_on_tehran: date | None = None
    services: list[UnitIn] = Field(min_length=1, max_length=100)


class RedeemIn(BaseModel):
    service_record_id: UUID


class CancelIn(BaseModel):
    reason: Reason
    expected_used_irr: int = Field(ge=0)
    expected_allocated_irr: int = Field(ge=0)
    expected_pending_refund_irr: int = Field(ge=0)


async def _rows(uow, query, **params):
    return (await uow.session.execute(text(query), params)).mappings()


async def _scope(principal, uow, permission, department, services):
    scopes = await load_scopes(principal, uow, permission)
    for service in set(services):
        require_object_scope(scopes, department_id=department, service_id=service)


async def _ledger(principal, uow, package):
    balance = (await _rows(uow, """
        SELECT COALESCE(sum(a.amount_irr-a.reversed),0) allocated,
          COALESCE(sum(a.reversed-a.refunded) FILTER (WHERE a.staff),0) pending,
          COALESCE(sum(a.amount_irr-a.refunded) FILTER (WHERE a.staff),0) refundable,
          COALESCE(sum(a.refunded),0) refunded,COALESCE(sum(a.amount_irr),0) matched_receipts
        FROM (
          SELECT ra.amount_irr,
            COALESCE((SELECT sum(b.amount_irr) FROM receipt_allocations b WHERE b.tenant_id=ra.tenant_id
                      AND b.reverses_allocation_id=ra.id),0) reversed,
            COALESCE((SELECT sum(f.amount_irr) FROM clinic_payment_refunds f WHERE f.tenant_id=ra.tenant_id
                      AND f.original_allocation_id=ra.id),0) refunded,
            r.actor_type='STAFF_USER' AND r.payment_method IN ('CASH','POS','MANUAL_CARD_TRANSFER') AS staff
          FROM receipt_allocations ra JOIN payment_receipts r ON r.tenant_id=ra.tenant_id AND r.id=ra.receipt_id
          WHERE ra.tenant_id=:tenant AND ra.invoice_line_id=:line AND ra.allocation_kind='APPLY'
        ) a
    """, tenant=principal.claims.tenant_id, line=package["invoice_line_id"])).one()
    used = sum(unit["value_irr"] for unit in package["units"] if unit["service_record_id"] is not None)
    payable = package["agreed_irr"] + await uow.session.scalar(text("""
        SELECT coalesce(sum(patient_delta_irr),0) FROM financial_adjustments
        WHERE tenant_id=:tenant AND invoice_line_id=:line
    """), {"tenant": principal.claims.tenant_id, "line": package["invoice_line_id"]})
    payable = int(payable)
    return {
        "used_irr": used, "unused_contract_irr": package["agreed_irr"]-used,
        "payable_irr": payable, "allocated_irr": int(balance["allocated"]),
        "outstanding_irr": payable-int(balance["allocated"]),
        "pending_refund_irr": int(balance["pending"]), "refundable_irr": int(balance["refundable"]),
        "matched_receipts_irr": int(balance["matched_receipts"]), "refunded_irr": int(balance["refunded"]),
    }


async def _package(principal, uow, package_id, permission, *, lock=False):
    tenant = principal.claims.tenant_id
    header = (await _rows(uow, """
        SELECT p.*,i.status AS invoice_status,i.invoice_number
        FROM treatment_package_agreements p JOIN invoice_documents i ON i.tenant_id=p.tenant_id AND i.id=p.invoice_id
        WHERE p.tenant_id=:tenant AND p.id=:package
    """ + (" FOR UPDATE OF i" if lock else ""), tenant=tenant, package=package_id)).one_or_none()
    if header is None:
        raise NotFound("Treatment package not found", code="package_not_found")
    units = [dict(r) for r in (await _rows(uow, """
        SELECT u.ordinal,u.service_id,s.service_name,u.weight,u.value_irr,
               x.service_record_id,record.occurred_at_utc AS performed_at_utc,record.appointment_id
        FROM treatment_package_units u JOIN services s ON s.tenant_id=u.tenant_id AND s.id=u.service_id
        LEFT JOIN effective_package_uses x ON x.tenant_id=u.tenant_id AND x.package_id=u.package_id AND x.unit_ordinal=u.ordinal
        LEFT JOIN service_records record ON record.tenant_id=x.tenant_id AND record.id=x.service_record_id
        WHERE u.tenant_id=:tenant AND u.package_id=:package ORDER BY u.ordinal
    """, tenant=tenant, package=package_id)).all()]
    services = [u["service_id"] for u in units]
    await _scope(principal, uow, perm.FINANCE_INVOICE_VIEW, header["department_id"], services)
    if permission != perm.FINANCE_INVOICE_VIEW:
        await _scope(principal, uow, permission, header["department_id"], services)
    cancellation = (await _rows(uow, """
        SELECT used_irr,fee_irr,retained_irr,released_irr,reason,recorded_at_utc
        FROM treatment_package_cancellations WHERE tenant_id=:tenant AND package_id=:package
    """, tenant=tenant, package=package_id)).one_or_none()
    data = {**header, "units": units, "cancellation": dict(cancellation) if cancellation else None}
    data.pop("tenant_id")
    return {**data, **await _ledger(principal, uow, data)}


@router.get("")
async def packages(principal: Principal, uow: Uow, patient_id: UUID = Query()) -> dict:
    finance = SqlFinanceOps(uow.session)
    await _require_ops(finance)
    tenant = principal.claims.tenant_id
    scopes = await load_scopes(principal, uow, perm.FINANCE_INVOICE_VIEW)
    if not scopes:
        require_object_scope(scopes)
    rows = (await _rows(uow, """
        SELECT p.id,p.title,p.agreement_reference,p.department_id,p.agreed_irr,p.units_count,
               p.invoice_id,i.status AS invoice_status,c.id IS NOT NULL AS cancelled,
               ARRAY(SELECT DISTINCT u.service_id FROM treatment_package_units u
                     WHERE u.tenant_id=p.tenant_id AND u.package_id=p.id) AS services
        FROM treatment_package_agreements p JOIN invoice_documents i ON i.tenant_id=p.tenant_id AND i.id=p.invoice_id
        LEFT JOIN treatment_package_cancellations c ON c.tenant_id=p.tenant_id AND c.package_id=p.id
        WHERE p.tenant_id=:tenant AND p.patient_id=:patient
        ORDER BY p.recorded_at_utc DESC,p.id DESC
    """, tenant=tenant, patient=patient_id)).all()
    permissions = SqlPermissionService(uow.session)
    return {"items": [{key: value for key, value in row.items() if key != "services"} for row in rows
        if row["services"] and all(permissions.allows(scopes,department_id=row["department_id"],service_id=s)
                                    for s in row["services"])]}


@router.get("/purchase-options")
async def purchase_options(principal: Principal, uow: Uow, patient_id: UUID, department_id: UUID | None = None) -> dict:
    await _require_ops(SqlFinanceOps(uow.session))
    tenant = principal.claims.tenant_id
    view = await load_scopes(principal,uow,perm.FINANCE_INVOICE_VIEW)
    draft = await load_scopes(principal,uow,perm.FINANCE_INVOICE_DRAFT)
    if not view or not draft:
        require_object_scope([])
    authority = SqlPermissionService(uow.session)
    departments = (await _rows(uow, """
        SELECT id,department_name FROM departments WHERE tenant_id=:tenant AND is_active ORDER BY department_name,id
    """, tenant=tenant)).all()
    services = (await _rows(uow, """
        SELECT id,service_name FROM services WHERE tenant_id=:tenant AND is_active ORDER BY service_name,id
    """,tenant=tenant)).all()

    def allows(dept, service):
        return all(authority.allows(scope,department_id=dept,service_id=service) for scope in (view,draft))

    course_scope = await load_scopes(principal,uow,perm.COURSES_VIEW)
    links = {(row["department_id"],row["service_id"]) for row in (await _rows(uow, """
        SELECT department_id,service_id FROM department_service_links WHERE tenant_id=:tenant AND is_active
    """,tenant=tenant)).all()}

    def selectable(dept, service):
        return (dept is None or (dept,service) in links) and allows(dept,service)

    courses = (await _rows(uow, """
        SELECT c.id,c.service_id,s.service_name FROM treatment_courses c
        JOIN services s ON s.tenant_id=c.tenant_id AND s.id=c.service_id
        WHERE c.tenant_id=:tenant AND c.patient_id=:patient AND c.status IN ('ACTIVE','PAUSED','REASSESSMENT_REQUIRED')
        ORDER BY c.created_at_utc DESC,c.id
    """,tenant=tenant,patient=patient_id)).all() if course_scope else []
    return {"services":[dict(row) for row in services if selectable(department_id,row["id"])],
            "departments":[dict(row) for row in departments if any(selectable(row["id"],s["id"]) for s in services)],
            "allow_unassigned":any(allows(None,row["id"]) for row in services),
            "courses":[dict(row) for row in courses if selectable(department_id,row["service_id"])
                       and authority.allows(course_scope,department_id=department_id,service_id=row["service_id"])]}


@router.get("/{package_id}/eligible-services")
async def eligible_services(principal: Principal, uow: Uow, package_id: UUID) -> dict:
    await _require_ops(SqlFinanceOps(uow.session))
    package = await _package(principal,uow,package_id,perm.FINANCE_INVOICE_VIEW)
    if package["invoice_status"]!="POSTED" or package["cancellation"]:
        return {"items":[]}
    permissions = [await load_scopes(principal,uow,code) for code in (perm.APPOINTMENTS_VIEW_DETAILS,perm.APPOINTMENTS_COMPLETE)]
    if not all(permissions):
        return {"items":[]}
    services = list({u["service_id"] for u in package["units"] if u["service_record_id"] is None})
    if not services:
        return {"items":[]}
    rows = (await _rows(uow, """
        SELECT s.id,s.service_id,c.service_name,s.appointment_id,s.occurred_at_utc,
          ARRAY(SELECT ra.resource_id FROM appointment_resource_allocations ra JOIN bookable_resources r
                 ON r.tenant_id=ra.tenant_id AND r.id=ra.resource_id
                 WHERE ra.tenant_id=s.tenant_id AND ra.appointment_id=s.appointment_id AND r.resource_type='PRACTITIONER')
            AS providers
        FROM effective_service_records s JOIN services c ON c.tenant_id=s.tenant_id AND c.id=s.service_id
        JOIN appointments a ON a.tenant_id=s.tenant_id AND a.id=s.appointment_id
        WHERE s.tenant_id=:tenant AND s.patient_id=:patient AND a.department_id IS NOT DISTINCT FROM CAST(:dept AS uuid)
          AND (a.department_id IS NULL OR a.department_id=s.department_id)
          AND s.record_kind='PERFORMED' AND s.appointment_id IS NOT NULL AND s.service_id=ANY(:services)
          AND (CAST(:expiry AS date) IS NULL OR (s.occurred_at_utc AT TIME ZONE 'Asia/Tehran')::date<=:expiry)
          AND (CAST(:course AS uuid) IS NULL OR EXISTS (SELECT 1 FROM treatment_course_sessions cs
            WHERE cs.tenant_id=s.tenant_id AND cs.course_id=:course AND cs.service_record_id=s.id AND cs.status='COMPLETED'))
          AND NOT EXISTS (SELECT 1 FROM effective_package_uses u JOIN service_records prior
            ON prior.tenant_id=u.tenant_id AND prior.id=u.service_record_id WHERE u.tenant_id=s.tenant_id
            AND (u.service_record_id=s.id OR (u.package_id=:package AND
              (prior.occurred_at_utc,prior.id)>(s.occurred_at_utc,s.id))))
          AND NOT EXISTS (SELECT 1 FROM invoice_lines l JOIN invoice_documents i ON i.tenant_id=l.tenant_id AND i.id=l.invoice_id
            WHERE l.tenant_id=s.tenant_id AND (l.appointment_id=s.appointment_id OR l.service_record_id=s.id)
              AND l.line_kind='SERVICE' AND l.line_status='ACTIVE' AND i.status IN ('DRAFT','POSTED'))
        ORDER BY s.occurred_at_utc,s.id
    """,tenant=principal.claims.tenant_id,patient=package["patient_id"],dept=package["department_id"],
        services=services,expiry=package["expires_on_tehran"],course=package["course_id"],package=package_id)).all()
    authority = SqlPermissionService(uow.session)
    return {"items":[{k:v for k,v in row.items() if k!="providers"} for row in rows
                    if all(authority.allows(scope,department_id=package["department_id"],service_id=row["service_id"],
                                            provider_resource_id=provider)
                           for scope in permissions for provider in row["providers"] or [None])][:100]}


@router.get("/appointment/{appointment_id}")
async def appointment_coverage(principal: Principal,uow: Uow,appointment_id: UUID) -> dict:
    await _require_ops(SqlFinanceOps(uow.session))
    tenant=principal.claims.tenant_id
    appointment_scopes=await load_scopes(principal,uow,perm.APPOINTMENTS_VIEW_DETAILS)
    finance_scopes=await load_scopes(principal,uow,perm.FINANCE_INVOICE_VIEW)
    appointment=await SqlAppointmentAdmin(uow.session).get_appointment(
        tenant_id=tenant,appointment_id=appointment_id,scopes=appointment_scopes,
    )
    if appointment is None:
        raise NotFound("Appointment not found",code="appointment_not_found")
    if not finance_scopes:
        require_object_scope([])
    rows=(await _rows(uow,"""
        SELECT DISTINCT ON (p.id) p.id,p.title,p.department_id,p.course_id,x.unit_ordinal,u.value_irr,
          ARRAY(SELECT DISTINCT k.service_id FROM treatment_package_units k
                WHERE k.tenant_id=p.tenant_id AND k.package_id=p.id) AS services
        FROM appointments a JOIN treatment_package_agreements p ON p.tenant_id=a.tenant_id
          AND p.patient_id=a.beneficiary_patient_id AND p.department_id IS NOT DISTINCT FROM a.department_id
        JOIN invoice_documents i ON i.tenant_id=p.tenant_id AND i.id=p.invoice_id AND i.status='POSTED'
        JOIN treatment_package_units u ON u.tenant_id=p.tenant_id AND u.package_id=p.id AND u.service_id=a.service_id
        LEFT JOIN effective_package_uses x ON x.tenant_id=u.tenant_id AND x.package_id=u.package_id AND x.unit_ordinal=u.ordinal
        LEFT JOIN service_records performed ON performed.tenant_id=a.tenant_id AND performed.id=x.service_record_id
        WHERE a.tenant_id=:tenant AND a.id=:appointment AND (
          performed.appointment_id=a.id OR (x.id IS NULL AND a.status IN ('CONFIRMED','CHECKED_IN','COMPLETED')
          AND (p.expires_on_tehran IS NULL OR (a.scheduled_start_at_utc AT TIME ZONE 'Asia/Tehran')::date<=p.expires_on_tehran)
          AND (p.course_id IS NULL OR EXISTS (SELECT 1 FROM treatment_course_sessions cs WHERE cs.tenant_id=a.tenant_id
            AND cs.appointment_id=a.id AND cs.course_id=p.course_id AND cs.status IN ('BOOKED','COMPLETED')))
          AND NOT EXISTS (SELECT 1 FROM treatment_package_cancellations c WHERE c.tenant_id=p.tenant_id AND c.package_id=p.id)
          AND NOT EXISTS (SELECT 1 FROM invoice_lines l JOIN invoice_documents d ON d.tenant_id=l.tenant_id AND d.id=l.invoice_id
            WHERE l.tenant_id=a.tenant_id AND l.appointment_id=a.id AND l.line_kind='SERVICE'
              AND l.line_status='ACTIVE' AND d.status IN ('DRAFT','POSTED'))
        )) ORDER BY p.id,x.unit_ordinal NULLS LAST,u.ordinal
    """,tenant=tenant,appointment=appointment_id)).all()
    authority=SqlPermissionService(uow.session)
    return {"items":[{k:v for k,v in row.items() if k not in {"services","department_id","course_id"}}
                    for row in rows if all(authority.allows(finance_scopes,department_id=row["department_id"],service_id=s)
                                           for s in row["services"])]}


@router.get("/{package_id}")
async def detail(principal: Principal, uow: Uow, package_id: UUID) -> dict:
    await _require_ops(SqlFinanceOps(uow.session))
    return await _package(principal, uow, package_id, perm.FINANCE_INVOICE_VIEW)


async def _change(principal, uow, key, scope, payload, action):
    try:
        result, replayed = await run_idempotent(
            uow, tenant_id=principal.claims.tenant_id, principal_id=principal.claims.principal_id,
            scope=scope, key=validate_key(key), request_payload=payload.model_dump(mode="json"), action=action,
        )
    except DBAPIError as exc:
        if getattr(exc.orig, "sqlstate", None) in {"CE301", "23505"}:
            raise Conflict("Package agreement or ledger conflict", code="package_conflict") from exc
        raise
    return {**result, "replayed": replayed}


async def _audit(principal, uow, operation, package_id, details):
    await SqlAuditStore(uow.session).append(
        tenant_id=principal.claims.tenant_id, actor_type="USER_ACCOUNT", actor_id=principal.account.id,
        operation=f"finance.package_{operation}", target_type="treatment_package", target_id=package_id,
        details=details,
    )


@router.post("", status_code=201)
async def purchase(principal: Principal, uow: Uow, body: PurchaseIn, idempotency_key: Key = None) -> dict:
    finance = SqlFinanceOps(uow.session)
    await _require_ops(finance)
    tenant = principal.claims.tenant_id
    service_ids = [unit.service_id for unit in body.services]
    for permission in (perm.FINANCE_INVOICE_VIEW, perm.FINANCE_INVOICE_DRAFT):
        await _scope(principal, uow, permission, body.department_id, service_ids)
    distribution = [unit for unit in body.services for _ in range(unit.count)]
    if len(distribution)>100 or len(set(service_ids))!=len(service_ids) or body.agreed_cancellation_fee_irr>body.price_irr:
        raise ValidationFailed("Invalid package units or cancellation fee", code="package_terms_invalid")

    async def action():
        patient = (await _rows(uow, "SELECT id FROM patient_profiles WHERE tenant_id=:tenant AND id=:id",
                               tenant=tenant, id=body.patient_id)).first()
        if patient is None:
            raise NotFound("Patient not found", code="patient_not_found")
        services = (await _rows(uow, "SELECT id FROM services WHERE tenant_id=:tenant AND id=ANY(:services) AND is_active",
                                tenant=tenant, services=service_ids)).all()
        if len(services)!=len(service_ids):
            raise ValidationFailed("Select active services", code="package_service_invalid")
        if body.department_id is not None and not (await _rows(uow, """
            SELECT id FROM departments WHERE tenant_id=:tenant AND id=:dept AND is_active
        """, tenant=tenant, dept=body.department_id)).first():
            raise ValidationFailed("Select an active department", code="package_department_invalid")
        if body.department_id is not None:
            for service_id in sorted(service_ids):
                await require_department_eligibility(uow,tenant_id=tenant,department_id=body.department_id,
                                                     service_id=service_id,practitioner_ids=[])
        if body.course_id:
            await _scope(principal,uow,perm.COURSES_VIEW,body.department_id,service_ids)
            course = (await _rows(uow, """
                SELECT patient_id,service_id FROM treatment_courses WHERE tenant_id=:tenant AND id=:id
            """, tenant=tenant, id=body.course_id)).one_or_none()
            if not course or course["patient_id"]!=body.patient_id or (
                set(service_ids)!={course["service_id"]}
            ):
                raise ValidationFailed("Course, patient, department and services must match", code="package_course_mismatch")
        now = datetime.now(timezone.utc)
        package_id = new_uuid7()
        invoice_id = await finance.create_draft_invoice(
            tenant_id=tenant, patient_id=body.patient_id, department_id=body.department_id, reception_group_id=None,
            lines=[{"line_kind":"PACKAGE","description":body.title,"code":f"PKG-{package_id.hex}",
                    "unit_price_irr":body.price_irr}], now=now,
        )
        line = (await _rows(uow, "SELECT id FROM invoice_lines WHERE tenant_id=:tenant AND invoice_id=:invoice",
                            tenant=tenant, invoice=invoice_id)).one()["id"]
        params = {"tenant":tenant, "package":package_id, "invoice":invoice_id, "line":line, "patient":body.patient_id,
                  "dept":body.department_id, "course":body.course_id, "reference":body.reference, "title":body.title,
                  "price":body.price_irr, "fee":body.agreed_cancellation_fee_irr, "count":len(distribution),
                  "expires":body.expires_on_tehran, "actor":principal.account.id, "now":now}
        await _rows(uow, """
            INSERT INTO treatment_package_agreements (
                tenant_id,id,invoice_id,invoice_line_id,patient_id,department_id,course_id,agreement_reference,
                title,agreed_irr,maximum_cancellation_fee_irr,units_count,expires_on_tehran,operator_user_id,recorded_at_utc
            ) VALUES (:tenant,:package,:invoice,:line,:patient,:dept,:course,:reference,:title,:price,:fee,:count,:expires,:actor,:now)
        """, **params)
        await _rows(uow, """
            INSERT INTO treatment_package_units(tenant_id,package_id,ordinal,service_id,weight,value_irr)
            SELECT :tenant,:package,x.ordinal,x.service,x.weight,v.value
            FROM unnest(CAST(:services AS uuid[]),CAST(:weights AS bigint[])) WITH ORDINALITY x(service,weight,ordinal)
            JOIN unnest(ops_freeze_weighted_pool(:price,CAST(:weights AS bigint[]))) WITH ORDINALITY v(value,ordinal)
              ON v.ordinal=x.ordinal
        """, **params, services=[u.service_id for u in distribution], weights=[u.weight for u in distribution])
        await _audit(principal,uow,"drafted",package_id,{"invoice_id":str(invoice_id),"units":len(distribution)})
        return {"id":str(package_id),"invoice_id":str(invoice_id),"invoice_line_id":str(line)}
    return await _change(principal,uow,idempotency_key,"finance.package_purchase",body,action)


@router.post("/{package_id}/redeem")
async def redeem(principal: Principal, uow: Uow, package_id: UUID, body: RedeemIn, idempotency_key: Key = None) -> dict:
    tenant = principal.claims.tenant_id
    package = await _package(principal,uow,package_id,perm.FINANCE_INVOICE_VIEW)
    required = [await load_scopes(principal,uow,permission)
                for permission in (perm.APPOINTMENTS_VIEW_DETAILS,perm.APPOINTMENTS_COMPLETE)]
    if not all(required):
        require_object_scope([])
    supported = list({unit["service_id"] for unit in package["units"]})
    record = (await _rows(uow, """
        SELECT s.id,s.appointment_id,s.patient_id,s.service_id,a.department_id,
         ARRAY(SELECT ra.resource_id FROM appointment_resource_allocations ra JOIN bookable_resources r
           ON r.tenant_id=ra.tenant_id AND r.id=ra.resource_id
           WHERE ra.tenant_id=s.tenant_id AND ra.appointment_id=s.appointment_id AND r.resource_type='PRACTITIONER')
           AS providers
        FROM effective_service_records s JOIN appointments a ON a.tenant_id=s.tenant_id AND a.id=s.appointment_id
        WHERE s.tenant_id=:tenant AND s.id=:record AND s.record_kind='PERFORMED' AND s.patient_id=:patient
          AND a.department_id IS NOT DISTINCT FROM CAST(:department AS uuid) AND s.service_id=ANY(:services)
    """, tenant=tenant, record=body.service_record_id,patient=package["patient_id"],
        department=package["department_id"],services=supported)).one_or_none()
    if not record or record["appointment_id"] is None:
        raise NotFound("Performed appointment not found", code="package_performance_not_found")
    for scopes in required:
        for resource in record["providers"] or [None]:
            require_object_scope(scopes,department_id=record["department_id"],service_id=record["service_id"],
                                 provider_resource_id=resource)

    async def action():
        locked = await _rows(uow, """
            SELECT id FROM appointments WHERE tenant_id=:tenant AND id=:appointment FOR UPDATE
        """, tenant=tenant, appointment=record["appointment_id"])
        if locked.one_or_none() is None:
            raise NotFound("Performed appointment not found", code="package_performance_not_found")
        package = await _package(principal,uow,package_id,perm.FINANCE_INVOICE_VIEW,lock=True)
        unit = next((u for u in package["units"] if u["service_record_id"] is None and u["service_id"]==record["service_id"]),None)
        if not unit:
            raise Conflict("No eligible unused unit",code="package_unit_unavailable")
        if package["invoice_status"]!="POSTED" or package["cancellation"]:
            raise Conflict("Package is not available",code="package_unavailable")
        use_id = new_uuid7()
        await _rows(uow, """
            INSERT INTO treatment_package_uses(id,tenant_id,package_id,unit_ordinal,service_record_id,operator_user_id,recorded_at_utc)
            VALUES (:id,:tenant,:package,:unit,:record,:actor,:now)
        """, id=use_id,tenant=tenant,package=package_id,unit=unit["ordinal"],record=body.service_record_id,
             actor=principal.account.id,now=datetime.now(timezone.utc))
        await _audit(principal,uow,"redeemed",package_id,{"service_record_id":str(body.service_record_id),"unit":unit["ordinal"]})
        return {"id":str(use_id),"unit_ordinal":unit["ordinal"],"unit_value_irr":unit["value_irr"]}
    return await _change(principal,uow,idempotency_key,f"finance.package_redeem:{package_id}",body,action)


@router.post("/{package_id}/cancel")
async def cancel(principal: Principal, uow: Uow, package_id: UUID, body: CancelIn, idempotency_key: Key = None) -> dict:
    tenant = principal.claims.tenant_id
    await _package(principal,uow,package_id,perm.FINANCE_ADJUSTMENT)

    async def action():
        package = await _package(principal,uow,package_id,perm.FINANCE_ADJUSTMENT,lock=True)
        if package["invoice_status"]!="POSTED" or package["cancellation"]:
            raise Conflict("Only an active posted package can be cancelled",code="package_unavailable")
        if (body.expected_used_irr,body.expected_allocated_irr,body.expected_pending_refund_irr)!=(
            package["used_irr"],package["allocated_irr"],package["pending_refund_irr"]
        ):
            raise Conflict("Package financial position changed",code="package_stale")
        now = datetime.now(timezone.utc)
        cancellation_id = new_uuid7()
        fee = min(package["maximum_cancellation_fee_irr"],package["unused_contract_irr"])
        retained = package["used_irr"]+fee
        released = package["agreed_irr"]-retained
        await _rows(uow, """
            INSERT INTO treatment_package_cancellations
            (id,tenant_id,package_id,used_irr,fee_irr,retained_irr,released_irr,reason,operator_user_id,recorded_at_utc)
            VALUES (:id,:tenant,:package,:used,:fee,:retained,:released,:reason,:actor,:now)
        """, id=cancellation_id,tenant=tenant,package=package_id,used=package["used_irr"],fee=fee,retained=retained,
             released=released,reason=body.reason,actor=principal.account.id,now=now)
        if released:
            shift = await SqlFinanceOps(uow.session).current_shift(tenant_id=tenant,department_id=package["department_id"],required=True)
            await SqlLineSettlement(uow.session).execute(
                tenant_id=tenant,invoice_id=package["invoice_id"],line_id=package["invoice_line_id"],user_id=principal.account.id,
                now=now,shift_id=shift,operation="PACKAGE_CANCELLATION",amount=released,method=None,
                reason_code="PACKAGE_CANCELLATION",reason_text=body.reason,confirm_money_out=False,
                expected={"payable_irr":package["payable_irr"],"paid_irr":package["allocated_irr"],
                          "refundable_irr":package["refundable_irr"],"pending_irr":package["pending_refund_irr"]},
                charge_correction_id=cancellation_id,
            )
        await _audit(principal,uow,"cancelled",package_id,{"retained_irr":retained,"released_irr":released})
        return {"id":str(cancellation_id),"retained_irr":retained,"released_irr":released,"fee_irr":fee}
    return await _change(principal,uow,idempotency_key,f"finance.package_cancel:{package_id}",body,action)
