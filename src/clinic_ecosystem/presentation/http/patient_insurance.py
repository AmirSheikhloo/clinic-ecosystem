"""Informational patient coverage. This module has no pricing or ledger write path."""

from __future__ import annotations

from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy import text

from clinic_ecosystem.application.shared.errors import Conflict, NotFound, PreconditionFailed, ValidationFailed
from clinic_ecosystem.domain.access import permissions as perm
from clinic_ecosystem.infrastructure.persistence.audit import SqlAuditStore
from clinic_ecosystem.infrastructure.persistence.uow import SqlAlchemyUnitOfWork
from clinic_ecosystem.presentation.http.dependencies import AuthenticatedPrincipal, get_authenticated_principal, get_uow
from clinic_ecosystem.presentation.http.scope_access import load_scopes, require_object_scope
from clinic_ecosystem.shared_kernel.uuid7 import new_uuid7

router = APIRouter(prefix="/api/v1", tags=["patient-insurance"])
Principal = Annotated[AuthenticatedPrincipal, Depends(get_authenticated_principal)]
Uow = Annotated[SqlAlchemyUnitOfWork, Depends(get_uow)]


class CoverageIn(BaseModel):
    supplementary_id: UUID | None = None
    coverage_status: Literal["RECORDED", "UNINSURED", "UNKNOWN"]
    insurer_id: UUID | None = None
    expected_version: int = Field(ge=0, lt=2_147_483_647)


async def require_coverage_schema(uow: Uow) -> None:
    if not await uow.session.scalar(text("""
        SELECT EXISTS (SELECT 1 FROM pg_attribute
          WHERE attrelid=to_regclass('public.patient_insurance_coverages')
            AND attname='version' AND NOT attisdropped)
    """)):
        raise Conflict("Informational coverage schema unavailable", code="ops_schema_unavailable")


@router.get("/patients/{patient_id}/insurance")
async def get_coverage(principal: Principal, uow: Uow, patient_id: UUID) -> dict:
    require_object_scope(await load_scopes(principal, uow, perm.PATIENTS_VIEW_PROFILE))
    await require_coverage_schema(uow)
    tenant = principal.claims.tenant_id
    row = (await uow.session.execute(text("""
        SELECT COALESCE(c.coverage_status,'UNKNOWN') AS coverage_status, c.insurer_id,
          i.insurer_name, c.supplementary_id, x.insurer_name AS supplementary_name, COALESCE(c.version,0) AS version, c.updated_at_utc
        FROM patient_profiles p
        LEFT JOIN patient_insurance_coverages c ON c.tenant_id=p.tenant_id AND c.patient_profile_id=p.id
        LEFT JOIN clinic_insurers i ON i.tenant_id=c.tenant_id AND i.id=c.insurer_id
        LEFT JOIN clinic_insurers x ON x.tenant_id=c.tenant_id AND x.id=c.supplementary_id
        WHERE p.tenant_id=:tenant AND p.id=:patient
    """), {"tenant":tenant, "patient":patient_id})).mappings().one_or_none()
    if row is None:
        raise NotFound("Patient profile not found", code="patient_not_found")
    scopes = await load_scopes(principal,uow,perm.PATIENTS_UPDATE)
    can_edit = any(scope.scope_mode == "ALL" for scope in scopes)
    insurers = []
    if can_edit:
        options = (await uow.session.execute(text("""
            SELECT id, insurer_name FROM clinic_insurers
            WHERE tenant_id=:tenant AND is_active ORDER BY insurer_name,id
        """), {"tenant":tenant})).mappings().all()
        insurers = [dict(option) for option in options]
    return {**dict(row), "can_edit":can_edit, "insurers":insurers}


@router.put("/patients/{patient_id}/insurance")
async def save_coverage(principal: Principal, uow: Uow, patient_id: UUID, body: CoverageIn) -> dict:
    require_object_scope(await load_scopes(principal, uow, perm.PATIENTS_VIEW_PROFILE))
    result = await write_coverage(principal, uow, patient_id, body)
    await uow.commit()
    return result


async def write_coverage(principal, uow, patient_id, body):
    require_object_scope(await load_scopes(principal, uow, perm.PATIENTS_UPDATE))
    await require_coverage_schema(uow)
    if (body.coverage_status == "RECORDED") != (body.insurer_id is not None):
        raise ValidationFailed("An insured profile requires an insurer", code="coverage_insurer_invalid")
    tenant = principal.claims.tenant_id
    params = {"tenant":tenant,"patient":patient_id,"insurer":body.insurer_id,
              "status":body.coverage_status,"expected":body.expected_version}
    if not await uow.session.scalar(text("SELECT id FROM patient_profiles WHERE tenant_id=:tenant AND id=:patient"), params):
        raise NotFound("Patient profile not found", code="patient_not_found")
    if body.insurer_id and not await uow.session.scalar(text("""
        SELECT id FROM clinic_insurers WHERE tenant_id=:tenant AND id=:insurer AND is_active
    """), params):
        raise ValidationFailed("Insurer is unavailable", code="coverage_insurer_invalid")

    previous=(await uow.session.execute(text("""
        SELECT insurer_id,supplementary_id,coverage_status,version FROM patient_insurance_coverages
        WHERE tenant_id=:tenant AND patient_profile_id=:patient FOR UPDATE
    """), params)).mappings().one_or_none()
    old_supplementary=previous["supplementary_id"] if previous else None
    params["supplementary"]=body.supplementary_id if "supplementary_id" in body.model_fields_set else old_supplementary
    if params["supplementary"] and params["supplementary"]!=old_supplementary and not await uow.session.scalar(text("""
        SELECT id FROM clinic_insurers WHERE tenant_id=:tenant AND id=:supplementary AND is_active FOR SHARE
    """), params):
        raise ValidationFailed("Supplementary insurer unavailable",code="coverage_insurer_invalid")

    if body.expected_version == 0:
        version = await uow.session.scalar(text("""
            INSERT INTO patient_insurance_coverages (id,tenant_id,patient_profile_id,coverage_status,
                insurer_id,supplementary_id,created_at_utc,updated_at_utc,version)
            VALUES (:id,:tenant,:patient,:status,:insurer,:supplementary,now(),now(),1)
            ON CONFLICT (tenant_id,patient_profile_id) DO NOTHING RETURNING version
        """), {**params,"id":new_uuid7()})
    else:
        version = await uow.session.scalar(text("""
            UPDATE patient_insurance_coverages SET coverage_status=:status, insurer_id=:insurer,supplementary_id=:supplementary,
                updated_at_utc=now(), version=version+1
            WHERE tenant_id=:tenant AND patient_profile_id=:patient AND version=:expected
            RETURNING version
        """), params)
    if version is None:
        raise PreconditionFailed("Coverage changed. Reload the patient profile before saving")

    await SqlAuditStore(uow.session).append(
        tenant_id=tenant,actor_type="USER_ACCOUNT",actor_id=principal.account.id,
        operation="patient.insurance_saved",target_type="patient_profile",target_id=patient_id,
        details={"version":version,"coverage_status":body.coverage_status,
                 "before":{k:str(v) if v is not None else None for k,v in previous.items()} if previous else None,
                 "supplementary_id":str(params["supplementary"]) if params["supplementary"] else None,
                 "insurer_id":str(body.insurer_id) if body.insurer_id else None},
    )
    return {"version":version}


@router.get("/ops/insurance/insurers")
async def coverage_insurers(principal: Principal, uow: Uow, active_only: bool = False) -> dict:
    require_object_scope(await load_scopes(principal, uow, perm.PATIENTS_VIEW_PROFILE))
    await require_coverage_schema(uow)
    rows = (await uow.session.execute(text("""
        SELECT id, insurer_name FROM clinic_insurers
        WHERE tenant_id=:tenant AND (NOT :active_only OR is_active) ORDER BY insurer_name,id
    """), {"tenant":principal.claims.tenant_id, "active_only":active_only})).mappings().all()
    return {"items": [dict(row) for row in rows]}


@router.get("/ops/insurance/summary")
async def coverage_summary(principal: Principal, uow: Uow) -> dict:
    require_object_scope(await load_scopes(principal, uow, perm.PATIENTS_VIEW_PROFILE))
    require_object_scope(await load_scopes(principal, uow, perm.FINANCE_SUMMARY))
    await require_coverage_schema(uow)
    rows = (await uow.session.execute(text("""
        SELECT COALESCE(c.coverage_status,'UNKNOWN') AS coverage_status, c.insurer_id,
          i.insurer_name, COUNT(*) AS patient_count
        FROM patient_profiles p
        LEFT JOIN patient_insurance_coverages c ON c.tenant_id=p.tenant_id AND c.patient_profile_id=p.id
        LEFT JOIN clinic_insurers i ON i.tenant_id=c.tenant_id AND i.id=c.insurer_id
        WHERE p.tenant_id=:tenant AND p.is_active
        GROUP BY 1,c.insurer_id,i.insurer_name ORDER BY 1,i.insurer_name,c.insurer_id
    """), {"tenant":principal.claims.tenant_id})).mappings().all()
    return {"items":[dict(row) for row in rows]}


@router.get("/ops/insurance/registration-options")
async def registration_coverage_options(principal: Principal, uow: Uow) -> dict:
    """Tenant-local active insurer labels for a user authorized to register a new patient."""
    require_object_scope(await load_scopes(principal, uow, perm.PATIENTS_REGISTER))
    await require_coverage_schema(uow)
    rows = (await uow.session.execute(text("""
        SELECT id, insurer_name FROM clinic_insurers
        WHERE tenant_id=:tenant AND is_active ORDER BY insurer_name,id
    """), {"tenant": principal.claims.tenant_id})).mappings().all()
    return {"items": [dict(row) for row in rows]}
