"""Patient registry HTTP routes (Workstream A)."""

from __future__ import annotations

from datetime import date, datetime
from typing import Annotated, Literal
from uuid import UUID

from clinic_ecosystem.presentation.http.course_projection import course_labels
from clinic_ecosystem.infrastructure.persistence.patient_contacts import contacts, display_contacts, masked_policy
from fastapi import HTTPException, APIRouter, Depends, Header, Query, Response
from pydantic import BaseModel

from clinic_ecosystem.application.patient_registry.service import (
    PatientChanges,
    PatientRegistryService,
)
from clinic_ecosystem.application.shared.preconditions import parse_if_match
from clinic_ecosystem.domain.access import permissions as perm
from clinic_ecosystem.infrastructure.persistence.patient_registry import (
    PatientProfileRow,
    SqlPatientRegistry,
)
from clinic_ecosystem.infrastructure.persistence.permissions import SqlPermissionService
from clinic_ecosystem.infrastructure.persistence.uow import SqlAlchemyUnitOfWork
from clinic_ecosystem.presentation.http.common import (
    actor_of,
    load_granted,
    require,
    set_etag,
)
from clinic_ecosystem.presentation.http.dependencies import (
    AuthenticatedPrincipal,
    get_authenticated_principal,
    get_uow,
)
from clinic_ecosystem.presentation.http.patient_insurance import require_coverage_schema, CoverageIn, write_coverage
from clinic_ecosystem.presentation.http.scope_access import load_scopes, require_object_scope

router = APIRouter(prefix="/api/v1/patients", tags=["patient-registry"])
Principal = Annotated[AuthenticatedPrincipal, Depends(get_authenticated_principal)]
Uow = Annotated[SqlAlchemyUnitOfWork, Depends(get_uow)]


class PatientProfile(BaseModel):
    display_identifier: str | None = None
    display_phone: str | None = None
    patient_profile_id: str
    person_id: str
    first_name: str
    last_name: str
    birth_date: date | None
    gender: str | None = None
    dossier_number: str | None
    is_active: bool
    aggregate_version: int
    created_at_utc: datetime
    masked_identifier: str | None = None
    identifier_type: str | None = None
    masked_phone: str | None = None


class PatientPage(BaseModel):
    items: list[PatientProfile]
    total: int
    limit: int
    offset: int


class PatientPatch(BaseModel):
    gender: Literal["MALE","FEMALE"] | None = None
    coverage: CoverageIn | None = None
    phone: str | None = None
    national_id: str | None = None
    first_name: str | None = None
    last_name: str | None = None
    birth_date: date | None = None
    dossier_number: str | None = None
    is_active: bool | None = None


class HistoryItem(BaseModel):
    course_session: dict[str, int | str] | None = None
    appointment_id: str
    status: str
    booking_channel: str
    scheduled_start_at_utc: datetime
    scheduled_end_at_utc: datetime
    service_id: str
    service_name: str


class HistoryPage(BaseModel):
    items: list[HistoryItem]
    total: int
    limit: int
    offset: int


def to_profile(
    row: PatientProfileRow,
    *,
    masked_identifier: str | None = None,
    identifier_type: str | None = None,
    masked_phone: str | None = None,
) -> PatientProfile:
    return PatientProfile(
        patient_profile_id=str(row.patient_profile_id),
        person_id=str(row.person_id),
        first_name=row.first_name,
        last_name=row.last_name,
        birth_date=row.birth_date,
        gender=row.gender,
        dossier_number=row.dossier_number,
        is_active=row.is_active,
        aggregate_version=row.aggregate_version,
        created_at_utc=row.created_at_utc,
        masked_identifier=masked_identifier,
        identifier_type=identifier_type,
        masked_phone=masked_phone,
    )


async def to_profile_with_masks(
    registry: SqlPatientRegistry, *, tenant_id: UUID, row: PatientProfileRow
) -> PatientProfile:
    masks = await registry.masked_identity(tenant_id=tenant_id, person_id=row.person_id)
    visible = await display_contacts(registry._session, tenant_id, [row.patient_profile_id])
    return to_profile(
        row,
        masked_identifier=masks.masked_identifier,
        identifier_type=masks.identifier_type,
        masked_phone=masks.masked_phone,
    ).model_copy(update=visible.get(row.patient_profile_id, {}))


@router.get("/directory", response_model=PatientPage)
async def list_directory(
    response: Response,
    principal: Principal,
    uow: Uow,
    q: Annotated[str | None, Query(max_length=120)] = None,
    status: Annotated[str, Query(pattern="^(active|inactive|all)$")] = "active",
    limit: Annotated[int, Query(ge=1, le=50)] = 20,
    offset: Annotated[int, Query(ge=0, le=10_000)] = 0,
    coverage_status: Literal["RECORDED", "UNINSURED", "UNKNOWN"] | None = None,
    insurer_id: UUID | None = None,
) -> PatientPage:
    granted = await load_granted(principal, uow)
    require(granted, perm.PATIENTS_SEARCH)
    require_object_scope(await load_scopes(principal, uow, perm.PATIENTS_SEARCH))
    if status != "active" or coverage_status or insurer_id:
        require(granted, perm.PATIENTS_VIEW_PROFILE)
        require_object_scope(await load_scopes(principal, uow, perm.PATIENTS_VIEW_PROFILE))
    if coverage_status or insurer_id:
        await require_coverage_schema(uow)
    rows, total = await SqlPatientRegistry(uow.session).list_page(
        tenant_id=principal.claims.tenant_id,
        q=(q or "").strip() or None,
        is_active={"active": True, "inactive": False, "all": None}[status],
        limit=limit,
        offset=offset,
        coverage_status=coverage_status,
        insurer_id=insurer_id,
    )
    response.headers["Cache-Control"] = "private, no-store"
    visible = {}
    if perm.PATIENTS_VIEW_PROFILE in granted and SqlPermissionService(uow.session).is_unrestricted(
        await load_scopes(principal, uow, perm.PATIENTS_VIEW_PROFILE)
    ):
        visible = await display_contacts(uow.session, principal.claims.tenant_id, [r.patient_profile_id for r in rows])
    return PatientPage(
        items=[to_profile(r).model_copy(update=visible.get(r.patient_profile_id, {})) for r in rows], total=total, limit=limit, offset=offset
    )


@router.get("/{patient_profile_id}", response_model=PatientProfile)
async def get_patient(
    patient_profile_id: UUID, principal: Principal, uow: Uow, response: Response
) -> PatientProfile:
    require(await load_granted(principal, uow), perm.PATIENTS_VIEW_PROFILE)
    require_object_scope(await load_scopes(principal, uow, perm.PATIENTS_VIEW_PROFILE))
    row = await PatientRegistryService(uow).require(actor_of(principal), patient_profile_id)
    set_etag(response, row.aggregate_version)
    response.headers["Cache-Control"] = "private, no-store"
    return await to_profile_with_masks(
        SqlPatientRegistry(uow.session),
        tenant_id=principal.claims.tenant_id,
        row=row,
    )


@router.get("/{patient_profile_id}/contacts")
async def edit_contacts(patient_profile_id: UUID, principal: Principal, uow: Uow, response: Response):
    granted = await load_granted(principal, uow)
    for permission in (perm.PATIENTS_VIEW_PROFILE, perm.PATIENTS_UPDATE):
        require(granted, permission)
        require_object_scope(await load_scopes(principal, uow, permission))
    row = await PatientRegistryService(uow).require(actor_of(principal), patient_profile_id)
    response.headers["Cache-Control"] = "private, no-store"
    if await masked_policy(uow.session, principal.claims.tenant_id):
        return {"masked": True, "phone": None, "national_id": None}
    return await contacts(uow.session, principal.claims.tenant_id, row.person_id)


@router.patch("/{patient_profile_id}", response_model=PatientProfile)
async def patch_patient(
    patient_profile_id: UUID,
    body: PatientPatch,
    principal: Principal,
    uow: Uow,
    response: Response,
    if_match: Annotated[str | None, Header()] = None,
) -> PatientProfile:
    granted = await load_granted(principal, uow)
    require(granted, perm.PATIENTS_VIEW_PROFILE)
    require_object_scope(await load_scopes(principal, uow, perm.PATIENTS_VIEW_PROFILE))
    if "dossier_number" in body.model_fields_set:
        raise HTTPException(status_code=400,detail="Dossier number is assigned automatically")
    if body.model_fields_set & {"phone","national_id","first_name", "last_name", "birth_date", "gender", "dossier_number"}:
        require_object_scope(await load_scopes(principal, uow, perm.PATIENTS_UPDATE))
    if "is_active" in body.model_fields_set:
        require_object_scope(await load_scopes(principal, uow, perm.PATIENTS_SET_ACTIVE))
    expected = parse_if_match(if_match)
    changes = PatientChanges(
        fields_set=frozenset(body.model_fields_set),
        first_name=body.first_name,
        last_name=body.last_name,
        birth_date=body.birth_date,
        gender=body.gender,
        dossier_number=body.dossier_number,
        is_active=body.is_active,
    )
    service = PatientRegistryService(uow)
    try:
        row = await service.update(
            actor_of(principal), granted, patient_profile_id, expected, changes,
            contact_changes=body.model_dump(include={"phone","national_id"},exclude_unset=True),
        )
        if body.coverage is not None:
            await write_coverage(principal, uow, patient_profile_id, body.coverage)
        profile = await to_profile_with_masks(
            SqlPatientRegistry(uow.session), tenant_id=principal.claims.tenant_id, row=row)
        await uow.commit()
    except BaseException:
        await uow.rollback()
        raise
    set_etag(response, row.aggregate_version)
    response.headers["Cache-Control"] = "private, no-store"
    return profile


@router.get("/{patient_profile_id}/appointments", response_model=HistoryPage, response_model_exclude_none=True)
async def patient_history(
    patient_profile_id: UUID,
    principal: Principal,
    uow: Uow,
    limit: Annotated[int, Query(ge=1, le=50)] = 20,
    offset: Annotated[int, Query(ge=0, le=10_000)] = 0,
) -> HistoryPage:
    require(await load_granted(principal, uow), perm.PATIENTS_VIEW_HISTORY)
    actor = actor_of(principal)
    scopes = await load_scopes(principal, uow, perm.PATIENTS_VIEW_HISTORY)
    if SqlPermissionService(uow.session).is_unrestricted(scopes):
        await PatientRegistryService(uow).require(actor, patient_profile_id)
    rows, total = await SqlPatientRegistry(uow.session).appointment_history(
        tenant_id=actor.tenant_id,
        patient_profile_id=patient_profile_id,
        limit=limit,
        offset=offset,
        scopes=scopes,
    )
    labels=await course_labels(principal,uow,[row["appointment_id"] for row in rows])
    return HistoryPage(
        items=[
            HistoryItem(
                **labels.get(str(r["appointment_id"]),{}),
                appointment_id=str(r["appointment_id"]),
                status=r["status"],
                booking_channel=r["booking_channel"],
                scheduled_start_at_utc=r["scheduled_start_at_utc"],
                scheduled_end_at_utc=r["scheduled_end_at_utc"],
                service_id=str(r["service_id"]),
                service_name=r["service_name"],
            )
            for r in rows
        ],
        total=total,
        limit=limit,
        offset=offset,
    )
