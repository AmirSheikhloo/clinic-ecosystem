"""Dashboard operational projections must follow scope and omit independent attendance."""

from __future__ import annotations

import ast
from pathlib import Path


def _overview_source() -> str:
    root = Path(__file__).resolve().parents[2]
    return (root / "src/clinic_ecosystem/presentation/http/overview.py").read_text(
        encoding="utf-8"
    )


def test_dashboard_summary_has_no_independent_attendance_projection() -> None:
    src = _overview_source()
    tree = ast.parse(src)
    summary = next(node for node in tree.body
                   if isinstance(node, ast.AsyncFunctionDef) and node.name == "dashboard_summary")
    body = ast.get_source_segment(src, summary) or ""
    assert "waiting_checked_in" not in body
    assert "physical_waiting_count" not in body
    assert "checked_in_count" not in body


def test_status_and_unique_patient_counts_pass_appointment_scopes() -> None:
    src = _overview_source()
    assert "appt_scopes = await load_scopes(principal, uow, perm.APPOINTMENTS_LIST)" in src
    # Both status counts and unique patients must be scoped like ops metrics.
    assert src.count("scopes=appt_scopes") >= 3
