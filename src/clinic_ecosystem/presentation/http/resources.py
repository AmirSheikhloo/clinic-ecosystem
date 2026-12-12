"""Read-only bookable resources and service requirements (BETA-01B)."""

from __future__ import annotations

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel
from sqlalchemy import text
from clinic_ecosystem.infrastructure.auth.settings import APPOINTMENTS_SCHEDULE_MANUAL, CATALOG_SERVICES_READ
from clinic_ecosystem.presentation.http.scope_access import filter_rows_by_scope, load_scopes
from clinic_ecosystem.presentation.http.schedule_validation import staff_service_configuration_exists

from clinic_ecosystem.infrastructure.auth.settings import CATALOG_RESOURCES_READ
from clinic_ecosystem.infrastructure.persistence.resources_catalog import (
    SqlResourcesCatalogRepository,
)
from clinic_ecosystem.infrastructure.persistence.services_catalog import (
    SqlServicesCatalogRepository,
)
from clinic_ecosystem.infrastructure.persistence.uow import SqlAlchemyUnitOfWork
from clinic_ecosystem.presentation.http.dependencies import (
    AuthenticatedPrincipal,
    get_authenticated_principal,
    get_uow,
    require_permission,
)

router = APIRouter(prefix="/api/v1/catalog", tags=["catalog"])


class ResourceItemResponse(BaseModel):
    id: str
    resource_type: str
    resource_name: str
    is_active: bool


class ResourceListResponse(BaseModel):
    items: list[ResourceItemResponse]


class RequirementItemResponse(BaseModel):
    id: str
    service_id: str
    requirement_group: str
    required_resource_type: str
    specific_resource_id: str | None
    quantity_required: int


class RequirementListResponse(BaseModel):
    items: list[RequirementItemResponse]


@router.get("/resources", response_model=ResourceListResponse)
async def list_resources(
    principal: Annotated[AuthenticatedPrincipal, Depends(get_authenticated_principal)],
    uow: Annotated[SqlAlchemyUnitOfWork, Depends(get_uow)],
) -> ResourceListResponse:
    await require_permission(CATALOG_RESOURCES_READ, principal=principal, uow=uow)
    repo = SqlResourcesCatalogRepository(uow.session)
    rows = await repo.list_active_resources(tenant_id=principal.claims.tenant_id)
    return ResourceListResponse(
        items=[
            ResourceItemResponse(
                id=str(item.id),
                resource_type=item.resource_type,
                resource_name=item.resource_name,
                is_active=item.is_active,
            )
            for item in rows
        ]
    )


@router.get(
    "/services/{service_id}/resource-requirements",
    response_model=RequirementListResponse,
)
async def list_service_requirements(
    service_id: UUID,
    principal: Annotated[AuthenticatedPrincipal, Depends(get_authenticated_principal)],
    uow: Annotated[SqlAlchemyUnitOfWork, Depends(get_uow)],
) -> RequirementListResponse:
    await require_permission(CATALOG_RESOURCES_READ, principal=principal, uow=uow)
    services = SqlServicesCatalogRepository(uow.session)
    service = await services.get_by_id(
        tenant_id=principal.claims.tenant_id,
        service_id=service_id,
    )
    if service is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={"error": "service_not_found", "message": "Service not found"},
        )
    if not service.is_active:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail={
                "error": "service_inactive",
                "message": "Service is not active",
            },
        )

    repo = SqlResourcesCatalogRepository(uow.session)
    rows = await repo.list_requirements_for_service(
        tenant_id=principal.claims.tenant_id,
        service_id=service_id,
    )
    # Empty list is valid for an existing active service with no requirements.
    return RequirementListResponse(
        items=[
            RequirementItemResponse(
                id=str(item.id),
                service_id=str(item.service_id),
                requirement_group=item.requirement_group,
                required_resource_type=item.required_resource_type,
                specific_resource_id=(
                    str(item.specific_resource_id)
                    if item.specific_resource_id is not None
                    else None
                ),
                quantity_required=item.quantity_required,
            )
            for item in rows
        ]
    )


@router.get("/reception-eligibility")
async def reception_eligibility(
    principal: Annotated[AuthenticatedPrincipal, Depends(get_authenticated_principal)],
    uow: Annotated[SqlAlchemyUnitOfWork, Depends(get_uow)],
    department_id: UUID | None = None,
) -> dict:
    """Read-only compatibility pairs from the active scheduling catalog, within scheduling scope."""
    for permission in (CATALOG_RESOURCES_READ, CATALOG_SERVICES_READ, APPOINTMENTS_SCHEDULE_MANUAL):
        await require_permission(permission, principal=principal, uow=uow)
    configured = await staff_service_configuration_exists(uow, principal.claims.tenant_id)
    # The only interpolated SQL is a fixed internal predicate; all values remain bound.
    assignments = """ AND EXISTS (SELECT 1 FROM staff_service_links l
        JOIN staff_practitioner_resources m ON m.tenant_id=l.tenant_id AND m.id=l.practitioner_mapping_id
        WHERE l.tenant_id=s.tenant_id AND l.service_id=s.id AND l.is_active AND m.is_active
          AND m.bookable_resource_id=r.id) """ if configured else ""
    result = await uow.session.execute(text("""
        SELECT s.id AS service_id, r.id AS provider_resource_id
        FROM services s JOIN bookable_resources r ON r.tenant_id=s.tenant_id
        WHERE s.tenant_id=:tenant AND s.is_active AND r.is_active
          AND r.resource_type='PRACTITIONER'
          AND (NOT EXISTS (SELECT 1 FROM service_resource_requirements q
                           WHERE q.tenant_id=s.tenant_id AND q.service_id=s.id)
               OR EXISTS (SELECT 1 FROM service_resource_requirements q
                          WHERE q.tenant_id=s.tenant_id AND q.service_id=s.id
                            AND q.required_resource_type='PRACTITIONER'
                            AND (q.specific_resource_id IS NULL OR q.specific_resource_id=r.id)))
        """ + assignments + """ ORDER BY s.id,r.id
    """), {"tenant": principal.claims.tenant_id})
    rows = [dict(row, department_id=department_id) for row in result.mappings().all()]
    scopes = await load_scopes(principal, uow, APPOINTMENTS_SCHEDULE_MANUAL)
    return {"items": [{"service_id": str(row["service_id"]), "provider_resource_id": str(row["provider_resource_id"])}
                      for row in filter_rows_by_scope(scopes, rows)]}


@router.get("/reception-departments")
async def reception_departments(
    service_id: UUID,
    principal: Annotated[AuthenticatedPrincipal, Depends(get_authenticated_principal)],
    uow: Annotated[SqlAlchemyUnitOfWork, Depends(get_uow)],
    practitioner_id: UUID | None = None,
) -> dict:
    """Return only configured, active departments for the selected service and scope."""
    for permission in (CATALOG_RESOURCES_READ, CATALOG_SERVICES_READ, APPOINTMENTS_SCHEDULE_MANUAL):
        await require_permission(permission, principal=principal, uow=uow)
    if not await uow.session.scalar(text("SELECT to_regclass('public.department_service_links') IS NOT NULL")):
        return {"items": []}
    params = {"tenant": principal.claims.tenant_id, "service": service_id, "provider": practitioner_id}
    provider_filter = """ AND EXISTS (
        SELECT 1 FROM department_practitioner_links p
        JOIN staff_practitioner_resources m ON m.tenant_id=p.tenant_id AND m.id=p.practitioner_mapping_id
        WHERE p.tenant_id=d.tenant_id AND p.department_id=d.id AND p.is_active
          AND m.is_active AND m.bookable_resource_id=:provider
    )""" if practitioner_id is not None else ""
    rows = (await uow.session.execute(text("""
        SELECT d.id AS department_id,d.department_name,l.service_id
        FROM department_service_links l
        JOIN departments d ON d.id=l.department_id AND d.tenant_id=l.tenant_id
        JOIN services s ON s.id=l.service_id AND s.tenant_id=l.tenant_id
        WHERE l.tenant_id=:tenant AND l.service_id=:service AND l.is_active AND d.is_active AND s.is_active
    """ + provider_filter + " ORDER BY d.department_name,d.id"), params)).mappings().all()
    scoped = filter_rows_by_scope(
        await load_scopes(principal,uow,APPOINTMENTS_SCHEDULE_MANUAL),
        [dict(row, provider_resource_id=practitioner_id) for row in rows],
    )
    return {"items": [{"id":str(row["department_id"]), "department_name":row["department_name"]}
                      for row in scoped]}
