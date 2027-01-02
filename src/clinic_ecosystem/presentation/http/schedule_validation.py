"""Pre-handler tenant-scoped service/resource validation for BETA-01B scheduling."""

from __future__ import annotations

from uuid import UUID

from fastapi import HTTPException, status
from sqlalchemy import text

from clinic_ecosystem.application.shared.errors import Conflict
from clinic_ecosystem.application.scheduling.exceptions import ServiceRequirementsNotMet
from clinic_ecosystem.application.scheduling.ports import validate_resource_set
from clinic_ecosystem.infrastructure.persistence.resources_catalog import (
    SqlResourcesCatalogRepository,
)
from clinic_ecosystem.infrastructure.persistence.services_catalog import (
    SqlServicesCatalogRepository,
)
from clinic_ecosystem.infrastructure.persistence.uow import SqlAlchemyUnitOfWork
from clinic_ecosystem.presentation.http.dependencies import AuthenticatedPrincipal
from clinic_ecosystem.presentation.http.scope_access import load_scopes, require_object_scope


async def validate_schedule_catalog(
    *,
    uow: SqlAlchemyUnitOfWork,
    tenant_id: UUID,
    service_id: UUID,
    resource_ids: list[UUID],
) -> list[UUID]:
    """Reject unknown/inactive/cross-tenant services and incompatible resources with 4xx.

    Empty requirement lists are allowed only when the service exists and is active
    (approved domain contract via validate_resource_set). Missing services must never
    fall through to foreign-key failures.
    """
    services = SqlServicesCatalogRepository(uow.session)
    service = await services.get_by_id(tenant_id=tenant_id, service_id=service_id)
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

    unique_ids = list(dict.fromkeys(resource_ids))
    if len(unique_ids) != len(resource_ids):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail={
                "error": "invalid_resources",
                "message": "Duplicate resource ids are not allowed",
            },
        )

    resources_repo = SqlResourcesCatalogRepository(uow.session)
    found = await resources_repo.get_resources_by_ids(
        tenant_id=tenant_id, resource_ids=unique_ids
    )
    found_by_id = {item.id: item for item in found}
    missing = [rid for rid in unique_ids if rid not in found_by_id]
    if missing:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={
                "error": "resource_not_found",
                "message": "One or more resources were not found",
            },
        )
    inactive = [rid for rid in unique_ids if not found_by_id[rid].is_active]
    if inactive:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail={
                "error": "resource_inactive",
                "message": "One or more resources are not active",
            },
        )

    requirements = await resources_repo.list_requirements_for_service(
        tenant_id=tenant_id, service_id=service_id
    )
    req_dicts = [
        {
            "requirement_group": item.requirement_group,
            "required_resource_type": item.required_resource_type,
            "specific_resource_id": item.specific_resource_id,
            "quantity_required": item.quantity_required,
        }
        for item in requirements
    ]
    resource_types = {item.id: item.resource_type for item in found}
    try:
        validate_resource_set(req_dicts, resource_types, unique_ids)
    except ServiceRequirementsNotMet as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail={"error": "invalid_resources", "message": str(exc)},
        ) from None
    return [resource.id for resource in found if resource.resource_type == "PRACTITIONER"]


async def require_schedule_scope(
    principal: AuthenticatedPrincipal,
    uow: SqlAlchemyUnitOfWork,
    permission: str,
    *,
    department_id: UUID | None,
    service_id: UUID,
    practitioner_ids: list[UUID],
) -> None:
    scopes = await load_scopes(principal, uow, permission)
    for practitioner in practitioner_ids or [None]:
        require_object_scope(
            scopes, department_id=department_id, service_id=service_id, provider_resource_id=practitioner,
        )


async def require_department_eligibility(
    uow: SqlAlchemyUnitOfWork,
    *,
    tenant_id: UUID,
    department_id: UUID,
    service_id: UUID,
    practitioner_ids: list[UUID],
) -> None:
    if not await uow.session.scalar(text("SELECT to_regclass('public.department_service_links') IS NOT NULL")):
        raise Conflict("Department schema unavailable", code="ops_schema_unavailable")
    params = {"tenant": tenant_id, "dept": department_id, "service": service_id, "practitioners": practitioner_ids}
    service = await uow.session.scalar(text("""
        SELECT l.id FROM department_service_links l
        JOIN departments d ON d.id=l.department_id AND d.tenant_id=l.tenant_id
        WHERE l.tenant_id=:tenant AND l.department_id=:dept AND l.service_id=:service
          AND l.is_active AND d.is_active
        FOR SHARE OF d, l
    """), params)
    if service is None:
        raise Conflict("Service is unavailable in this department", code="department_service_unavailable")
    if practitioner_ids:
        practitioners = (await uow.session.scalars(text("""
            SELECT m.bookable_resource_id FROM department_practitioner_links l
            JOIN staff_practitioner_resources m ON m.tenant_id=l.tenant_id AND m.id=l.practitioner_mapping_id
            WHERE l.tenant_id=:tenant AND l.department_id=:dept AND l.is_active AND m.is_active
              AND m.bookable_resource_id=ANY(:practitioners)
            FOR SHARE OF l, m
        """), params)).all()
        if set(practitioners) != set(practitioner_ids):
            raise Conflict("Practitioner is unavailable in this department", code="department_practitioner_unavailable")


async def staff_service_configuration_exists(uow: SqlAlchemyUnitOfWork, tenant_id: UUID) -> bool:
    """Legacy catalogs without any configured assignments retain resource-based behavior."""
    if not await uow.session.scalar(text("SELECT to_regclass('public.staff_service_links') IS NOT NULL")):
        return False
    return bool(await uow.session.scalar(text("SELECT EXISTS(SELECT 1 FROM staff_service_links WHERE tenant_id=:tenant)"), {"tenant":tenant_id}))


async def require_staff_service_eligibility(uow: SqlAlchemyUnitOfWork, *, tenant_id: UUID,
                                            service_id: UUID, practitioner_ids: list[UUID]) -> None:
    if not practitioner_ids or not await staff_service_configuration_exists(uow,tenant_id):
        return
    rows = await uow.session.scalars(text("""
        SELECT m.bookable_resource_id FROM staff_service_links l
        JOIN staff_practitioner_resources m ON m.tenant_id=l.tenant_id AND m.id=l.practitioner_mapping_id
        WHERE l.tenant_id=:tenant AND l.service_id=:service AND l.is_active AND m.is_active
          AND m.bookable_resource_id=ANY(:practitioners)
        FOR SHARE OF l,m
    """), {"tenant":tenant_id,"service":service_id,"practitioners":practitioner_ids})
    if set(rows.all()) != set(practitioner_ids):
        raise Conflict("Practitioner is not assigned to this service",code="staff_service_unavailable")
