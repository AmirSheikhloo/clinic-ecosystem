"""SqlTreatmentCourseStore.list_courses_for_patient must exist and query by tenant+patient."""

from __future__ import annotations

from types import SimpleNamespace
from uuid import uuid4

import pytest

from clinic_ecosystem.infrastructure.persistence.treatment_courses import (
    SqlTreatmentCourseStore,
)


class _Result:
    def __init__(self, rows: list[dict]) -> None:
        self._rows = rows

    def mappings(self) -> SimpleNamespace:
        return SimpleNamespace(all=lambda: self._rows)


class _Session:
    def __init__(self) -> None:
        self.executed: list[tuple[object, dict]] = []

    async def execute(self, statement: object, params: dict | None = None):
        self.executed.append((statement, params or {}))
        return _Result(
            [
                {
                    "id": uuid4(),
                    "service_id": uuid4(),
                    "service_name": "فیزیوتراپی",
                    "planned_sessions": 4,
                    "completed_session_count": 1,
                    "status": "ACTIVE",
                    "billing_mode": "PAY_PER_SESSION",
                    "next_suggested_date_tehran": None,
                    "last_completion_date_tehran": None,
                    "interval_kind": "JALALI_CALENDAR_MONTH",
                    "interval_value": 1,
                    "reminder_lead_days": 2,
                    "aggregate_version": 1,
                }
            ]
        )


@pytest.mark.asyncio
async def test_list_courses_for_patient_scopes_by_tenant_and_patient() -> None:
    session = _Session()
    store = SqlTreatmentCourseStore(session)  # type: ignore[arg-type]
    tenant_id = uuid4()
    patient_id = uuid4()
    rows = await store.list_courses_for_patient(tenant_id=tenant_id, patient_id=patient_id)
    assert len(rows) == 1
    assert rows[0]["status"] == "ACTIVE"
    assert rows[0]["service_name"] == "فیزیوتراپی"
    assert len(session.executed) == 1
    _stmt, params = session.executed[0]
    assert params["t"] == tenant_id
    assert params["p"] == patient_id
    sql = str(_stmt)
    assert "treatment_courses" in sql
    assert "JOIN services" in sql or "join services" in sql.lower()
    assert "s.service_name" in sql
    assert "patient_id" in sql
