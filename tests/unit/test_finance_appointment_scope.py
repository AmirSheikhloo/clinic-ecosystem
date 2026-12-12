"""Appointment-scoped finance contract: allocate/refund must not cross lines."""

from __future__ import annotations

import inspect
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def test_appointment_balance_and_line_outstandings_exist() -> None:
    src = (
        ROOT / "src/clinic_ecosystem/infrastructure/persistence/finance_ops.py"
    ).read_text(encoding="utf-8")
    assert "async def appointment_balance" in src
    assert "async def appointment_line_outstandings" in src
    assert "already_refunded" in src
    # Obligation must include financial_adjustments patient_delta (B-033).
    assert "FROM financial_adjustments" in src
    assert "adjustment_delta" in src
    assert "patient_delta_irr" in src
    # Must join invoice_lines on appointment_id — never latest invoice APPLY alone.
    refund_fn = src[src.index("async def quick_refund_for_appointment") :]
    assert "il.appointment_id = :appointment_id" in refund_fn
    assert "ORDER BY ra.occurred_at_utc DESC" in refund_fn
    assert "invoice_id = :invoice_id\n                  AND ra.allocation_kind = 'APPLY'" not in refund_fn


def test_money_mutations_use_run_idempotent() -> None:
    src = (ROOT / "src/clinic_ecosystem/presentation/http/finance.py").read_text(
        encoding="utf-8"
    )
    for scope in (
        "finance.receipt",
        "finance.refund",
        "finance.adjustment",
        "finance.discount",
        "finance.invoice_draft",
    ):
        assert f'scope="{scope}"' in src
    assert "validate_key(idempotency_key or body.idempotency_key)" in src
    ops = (
        ROOT / "src/clinic_ecosystem/infrastructure/persistence/finance_ops.py"
    ).read_text(encoding="utf-8")
    assert "AND aggregate_version = :expected_version" in ops
    overview = (
        ROOT / "src/clinic_ecosystem/presentation/http/overview.py"
    ).read_text(encoding="utf-8")
    assert "finance.quick:" in overview
    assert "raw_identifier_rejected" in overview


def test_finance_quick_allocates_only_appointment_lines() -> None:
    overview = (
        ROOT / "src/clinic_ecosystem/presentation/http/overview.py"
    ).read_text(encoding="utf-8")
    assert "appointment_line_outstandings" in overview
    assert "active[0]" not in overview
    assert "refund_note_required" in overview
    assert "card_to_card_disabled" in overview


def test_patient_balance_uses_count_for_posted_invoices() -> None:
    """posted_invoices must not be len(last_page); use COUNT across all POSTED rows."""
    src = (ROOT / "src/clinic_ecosystem/presentation/http/finance.py").read_text(
        encoding="utf-8"
    )
    fn = src[src.index("async def patient_balance") :]
    assert "count_invoices" in fn
    assert 'status="POSTED"' in fn
    assert '"posted_invoices": posted_count' in fn
    assert '"posted_invoices": len(rows)' not in fn
