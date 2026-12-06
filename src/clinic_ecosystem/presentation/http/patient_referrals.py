"""The patient's reported acquisition channel and aggregate management counts."""

from datetime import date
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

router = APIRouter(prefix="/api/v1", tags=["patient-referrals"])
Principal = Annotated[AuthenticatedPrincipal, Depends(get_authenticated_principal)]
Uow = Annotated[SqlAlchemyUnitOfWork, Depends(get_uow)]
Source = Literal["DIRECT", "PATIENT_RECOMMENDATION", "PROFESSIONAL_REFERRAL", "WEB_SEARCH", "SOCIAL", "OTHER"]


class SourceChange(BaseModel):
    source_code: Source | None
    expected_version: int = Field(ge=0, lt=2_147_483_647)


async def require_source_schema(uow: Uow) -> None:
    if not await uow.session.scalar(text("SELECT to_regclass('public.patient_referral_source_versions') IS NOT NULL")):
        raise Conflict("Patient referral source schema unavailable", code="ops_schema_unavailable")


async def require_profile_scope(principal: Principal, uow: Uow, patient_id: UUID, *, write: bool = False) -> dict:
    require_object_scope(await load_scopes(principal, uow, perm.PATIENTS_VIEW_PROFILE))
    if write:
        require_object_scope(await load_scopes(principal, uow, perm.PATIENTS_UPDATE))
    await require_source_schema(uow)
    params = {"tenant": principal.claims.tenant_id, "patient": patient_id}
    query = "SELECT id FROM patient_profiles WHERE tenant_id=:tenant AND id=:patient"
    if not await uow.session.scalar(text(query + (" FOR UPDATE" if write else "")), params):
        raise NotFound("Patient profile not found", code="patient_not_found")
    return params


async def latest_source(uow: Uow, params: dict) -> dict:
    row = (await uow.session.execute(text("""
        SELECT source_code, version, recorded_at_utc FROM patient_referral_source_versions
        WHERE tenant_id=:tenant AND patient_profile_id=:patient ORDER BY version DESC LIMIT 1
    """), params)).mappings().one_or_none()
    return dict(row) if row else {"source_code": None, "version": 0, "recorded_at_utc": None}


@router.get("/patients/{patient_id}/referral-source")
async def get_referral_source(principal: Principal, uow: Uow, patient_id: UUID) -> dict:
    params = await require_profile_scope(principal, uow, patient_id)
    edits = await load_scopes(principal, uow, perm.PATIENTS_UPDATE)
    return {**await latest_source(uow, params), "can_edit": any(scope.scope_mode == "ALL" for scope in edits)}


@router.put("/patients/{patient_id}/referral-source")
async def save_referral_source(principal: Principal, uow: Uow, patient_id: UUID, body: SourceChange) -> dict:
    params = await require_profile_scope(principal, uow, patient_id, write=True)
    current = await latest_source(uow, params)
    if current["version"] != body.expected_version:
        raise PreconditionFailed("Referral source changed. Reload the patient profile before saving")
    if current["source_code"] == body.source_code:
        return current
    version = current["version"] + 1
    recorded = await uow.session.scalar(text("""
        INSERT INTO patient_referral_source_versions
            (tenant_id,patient_profile_id,version,source_code,recorded_by_user_id,recorded_at_utc)
        VALUES (:tenant,:patient,:version,:source,:actor,clock_timestamp())
        RETURNING recorded_at_utc
    """), {**params, "version": version, "source": body.source_code, "actor": principal.account.id})
    await SqlAuditStore(uow.session).append(
        tenant_id=params["tenant"], actor_type="USER_ACCOUNT", actor_id=principal.account.id,
        operation="patient.referral_source_saved", target_type="patient_profile", target_id=patient_id,
        details={"source_code": body.source_code, "version": version},
    )
    await uow.commit()
    return {"source_code": body.source_code, "version": version, "recorded_at_utc": recorded}


@router.get("/ops/referrals/summary")
async def referral_summary(
    principal: Principal, uow: Uow, start_date: date | None = None, end_date: date | None = None,
) -> dict:
    # Same unrestricted profile and summary permissions as informational coverage.
    require_object_scope(await load_scopes(principal, uow, perm.PATIENTS_VIEW_PROFILE))
    require_object_scope(await load_scopes(principal, uow, perm.FINANCE_SUMMARY))
    if start_date and end_date and start_date > end_date:
        raise ValidationFailed("Registration date range is reversed", code="registration_date_range_invalid")
    await require_source_schema(uow)
    rows = (await uow.session.execute(text("""
        SELECT source.source_code, count(*) AS patient_count
        FROM patient_profiles p
        LEFT JOIN LATERAL (
            SELECT s.source_code FROM patient_referral_source_versions s
            WHERE s.tenant_id=p.tenant_id AND s.patient_profile_id=p.id
            ORDER BY s.version DESC LIMIT 1
        ) source ON true
        WHERE p.tenant_id=:tenant
          AND (CAST(:start AS date) IS NULL OR p.created_at_utc >=
               (CAST(:start AS date)::timestamp AT TIME ZONE 'Asia/Tehran'))
          AND (CAST(:end AS date) IS NULL OR p.created_at_utc <
               ((CAST(:end AS date) + 1)::timestamp AT TIME ZONE 'Asia/Tehran'))
        GROUP BY source.source_code ORDER BY patient_count DESC, source.source_code NULLS LAST
    """), {"tenant": principal.claims.tenant_id, "start": start_date, "end": end_date})).mappings().all()
    return {"items": [dict(row) for row in rows], "total": sum(row["patient_count"] for row in rows)}
