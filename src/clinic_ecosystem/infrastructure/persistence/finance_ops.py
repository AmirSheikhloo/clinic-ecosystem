"""SQL access for disposable ACR-D0.11 finance tables (synthetic ops only)."""

from __future__ import annotations

from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from clinic_ecosystem.shared_kernel.uuid7 import new_uuid7
from clinic_ecosystem.application.shared.errors import Conflict


INVOICE_REFERENCE_FILTER = """
    (
        invoice_number = :reference OR id::text = :reference OR EXISTS (
            SELECT 1 FROM receipt_allocations a JOIN payment_receipts r
              ON r.tenant_id=a.tenant_id AND r.id=a.receipt_id
            WHERE a.tenant_id=invoice_documents.tenant_id AND a.invoice_id=invoice_documents.id
              AND r.receipt_number=:reference
        ) OR EXISTS (
            SELECT 1 FROM clinic_payment_refunds r
            WHERE r.tenant_id=invoice_documents.tenant_id AND r.invoice_id=invoice_documents.id
              AND r.refund_number=:reference
        )
    )
"""

BOOKING_AGREEMENT_SQL = """
    SELECT 1 FROM appointment_agreed_charges c
    WHERE c.tenant_id=a.tenant_id AND c.appointment_id=a.id
      AND c.service_id=a.service_id AND c.patient_id=a.beneficiary_patient_id
"""


# Fixed SQL fragment; callers use the literal appointments alias a.
# Conservative absence of appointment-linked facts, not general patient debt.
NO_APPOINTMENT_FINANCE_FACTS_SQL = """
    NOT EXISTS (
        SELECT 1 FROM invoice_lines il
        WHERE il.tenant_id = a.tenant_id AND il.appointment_id = a.id
    )
    AND NOT EXISTS (
        SELECT 1 FROM service_records sr
        WHERE sr.tenant_id = a.tenant_id AND sr.appointment_id = a.id
    )
    AND NOT EXISTS (
        SELECT 1 FROM payment_attempts pa
        WHERE pa.tenant_id = a.tenant_id AND pa.appointment_id = a.id
    )
    AND NOT EXISTS (
        SELECT 1 FROM reception_group_appointments rga
        JOIN invoice_documents inv
          ON inv.tenant_id = rga.tenant_id AND inv.reception_group_id = rga.group_id
        WHERE rga.tenant_id = a.tenant_id AND rga.appointment_id = a.id
    )
    AND NOT EXISTS (
        SELECT 1 FROM visit_appointments va
        JOIN invoice_documents inv
          ON inv.tenant_id = va.tenant_id AND inv.visit_id = va.visit_id
        WHERE va.tenant_id = a.tenant_id AND va.appointment_id = a.id
    )
"""

# Used both for read projection and filtering before pagination. This says
# nothing about unrelated patient credit or whether a new charge is allowed.
APPOINTMENT_NO_DOCUMENT_CASES_SQL = f"""
    WHEN a.status = 'COMPLETED' THEN 'FINANCE_REVIEW'
    WHEN a.status = 'CANCELLED' AND ({NO_APPOINTMENT_FINANCE_FACTS_SQL}) THEN 'NO_PAYMENT'
    WHEN a.status IN ('CONFIRMED', 'CHECKED_IN') AND ({NO_APPOINTMENT_FINANCE_FACTS_SQL})
      AND NOT EXISTS (SELECT 1 FROM reception_group_appointments g
                      WHERE g.tenant_id = a.tenant_id AND g.appointment_id = a.id)
      THEN 'NO_INVOICE'
"""


_RECEIVABLE_AGE_DAYS = """((CAST(:cutoff AS timestamptz) - interval '1 microsecond') AT TIME ZONE 'Asia/Tehran')::date
                         - (b.posted_at_utc AT TIME ZONE 'Asia/Tehran')::date"""


def _posted_receivable_balances(department_ids: set[UUID] | None, params: dict) -> str:
    scope = _finance_document_department_filter(department_ids, params)
    return f"""
        SELECT i.id,i.invoice_number,i.posted_at_utc,i.department_id,
          GREATEST(0,charges.amount+COALESCE(adjustments.amount,0)-COALESCE(allocations.amount,0)) AS amount
        FROM invoice_documents i
        JOIN LATERAL (
          SELECT SUM(l.patient_payable_amount) AS amount
          FROM invoice_lines l WHERE l.tenant_id=i.tenant_id AND l.invoice_id=i.id AND l.line_status='ACTIVE'
        ) charges ON charges.amount IS NOT NULL
        LEFT JOIN LATERAL (
          SELECT SUM(a.patient_delta_irr) AS amount FROM financial_adjustments a
          WHERE a.tenant_id=i.tenant_id AND a.invoice_id=i.id AND a.occurred_at_utc<:cutoff
        ) adjustments ON true
        LEFT JOIN LATERAL (
          SELECT SUM(CASE a.allocation_kind WHEN 'APPLY' THEN a.amount_irr WHEN 'REVERSE' THEN -a.amount_irr ELSE 0 END) AS amount
          FROM receipt_allocations a
          WHERE a.tenant_id=i.tenant_id AND a.invoice_id=i.id AND a.occurred_at_utc<:cutoff
        ) allocations ON true
        WHERE i.tenant_id=:tenant_id AND i.status='POSTED' AND i.posted_at_utc<:cutoff {scope}
    """



APPOINTMENT_FINANCE_TOTALS_SQL = """
SELECT
  COUNT(*) AS line_count,
  BOOL_AND(document.status = 'DRAFT') AS draft_only,
  COALESCE(SUM(il.patient_payable_amount), 0) AS payable,
  COALESCE((
    SELECT SUM(ra.amount_irr) FROM receipt_allocations ra
    JOIN invoice_lines ilr ON ilr.tenant_id=ra.tenant_id AND ilr.id=ra.invoice_line_id
    WHERE ilr.tenant_id=:tenant_id AND ilr.appointment_id=:appointment_id
      AND ilr.line_status='ACTIVE' AND ra.allocation_kind='APPLY'
  ), 0) AS received,
  COALESCE((
    SELECT SUM(fa.patient_delta_irr)
    FROM financial_adjustments fa
    JOIN invoice_lines ila
      ON ila.tenant_id = fa.tenant_id AND ila.id = fa.invoice_line_id
    WHERE ila.tenant_id = :tenant_id
      AND ila.appointment_id = :appointment_id
      AND ila.line_status = 'ACTIVE'
  ), 0) AS adjustment_delta,
  COALESCE((
    SELECT SUM(
      CASE WHEN ra.allocation_kind = 'APPLY' THEN ra.amount_irr
           WHEN ra.allocation_kind = 'REVERSE' THEN -ra.amount_irr
           ELSE 0 END
    )
    FROM receipt_allocations ra
    JOIN invoice_lines il2
      ON il2.tenant_id = ra.tenant_id AND il2.id = ra.invoice_line_id
    WHERE il2.tenant_id = :tenant_id
      AND il2.appointment_id = :appointment_id
      AND il2.line_status = 'ACTIVE'
  ), 0) AS allocated,
  COALESCE((
    SELECT SUM(r.amount_irr)
    FROM clinic_payment_refunds r
    JOIN receipt_allocations ra
      ON ra.tenant_id = r.tenant_id AND ra.id = r.original_allocation_id
    JOIN invoice_lines il3
      ON il3.tenant_id = ra.tenant_id AND il3.id = ra.invoice_line_id
    WHERE il3.tenant_id = :tenant_id
      AND il3.appointment_id = :appointment_id
      AND il3.line_status = 'ACTIVE'
  ), 0) AS refunded,
  COALESCE((
    SELECT SUM(GREATEST(0, COALESCE((
        SELECT SUM(rev.amount_irr) FROM receipt_allocations rev
        WHERE rev.tenant_id=ra.tenant_id AND rev.reverses_allocation_id=ra.id AND rev.allocation_kind='REVERSE'
    ),0) - COALESCE((
        SELECT SUM(r.amount_irr) FROM clinic_payment_refunds r
        WHERE r.tenant_id=ra.tenant_id AND r.original_allocation_id=ra.id
    ),0)))
    FROM receipt_allocations ra JOIN payment_receipts pr
      ON pr.tenant_id=ra.tenant_id AND pr.id=ra.receipt_id
    JOIN invoice_lines il4 ON il4.tenant_id=ra.tenant_id AND il4.id=ra.invoice_line_id
    WHERE il4.tenant_id=:tenant_id AND il4.appointment_id=:appointment_id
      AND il4.line_status='ACTIVE' AND ra.allocation_kind='APPLY'
      AND pr.actor_type='STAFF_USER' AND pr.payment_method IN ('CASH','POS','MANUAL_CARD_TRANSFER')
  ),0) AS pending
FROM invoice_lines il
JOIN invoice_documents document ON document.tenant_id = il.tenant_id AND document.id = il.invoice_id
WHERE il.tenant_id = :tenant_id
  AND il.appointment_id = :appointment_id
  AND il.line_status = 'ACTIVE'
  AND document.status IN ('DRAFT', 'POSTED')
"""


class SqlFinanceOps:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def schema_ready(self) -> bool:
        row = await self._session.execute(
            text("SELECT to_regclass('public.invoice_documents') IS NOT NULL AS ok")
        )
        return bool(row.mappings().one()["ok"])

    async def receipt_correction_ready(self) -> bool:
        result = await self._session.execute(text(
            "SELECT to_regclass('public.ops_effective_payment_receipts') IS NOT NULL "
            "AND to_regclass('public.receipt_method_corrections') IS NOT NULL"
        ))
        return bool(result.scalar_one())

    async def receipt_method_projection(self) -> tuple[str, str, str]:
        """Only fixed internal SQL fragments; never interpolate user input."""
        if await self.receipt_correction_ready():
            return "public.ops_effective_payment_receipts", "pr.effective_payment_method", "pr.method_revision"
        return "public.payment_receipts", "pr.payment_method", "0"

    async def no_payment_evidence_ready(self) -> bool:
        """Only classify absent records when the complete relevant schema exists."""
        result = await self._session.execute(
            text("""
                SELECT to_regclass('public.invoice_lines') IS NOT NULL
                   AND to_regclass('public.invoice_documents') IS NOT NULL
                   AND to_regclass('public.service_records') IS NOT NULL
                   AND to_regclass('public.payment_attempts') IS NOT NULL
                   AND to_regclass('public.reception_group_appointments') IS NOT NULL
                   AND to_regclass('public.visit_appointments') IS NOT NULL AS ok
            """)
        )
        return bool(result.mappings().one()["ok"])

    async def appointment_no_document_statuses(
        self, *, tenant_id: UUID, appointment_ids: list[UUID]
    ) -> dict[UUID, str]:
        """Classify rows with no active balance after the caller checks full visibility and schema."""
        if not appointment_ids:
            return {}
        result = await self._session.execute(
            text(f"""
                SELECT a.id, CASE {APPOINTMENT_NO_DOCUMENT_CASES_SQL} ELSE 'UNKNOWN' END
                FROM appointments a
                WHERE a.tenant_id = :tenant_id AND a.id = ANY(:appointment_ids)
            """),
            {"tenant_id": tenant_id, "appointment_ids": appointment_ids},
        )
        return {appointment_id: code for appointment_id, code in result.all()}

    async def list_invoices(
        self,
        *,
        tenant_id: UUID,
        patient_id: UUID | None,
        appointment_id: UUID | None = None,
        status: str | None,
        limit: int,
        offset: int,
        reference: str | None = None,
    ) -> list[dict[str, Any]]:
        clauses = ["tenant_id = :tenant_id"]
        params: dict[str, Any] = {
            "tenant_id": tenant_id,
            "limit": limit,
            "offset": offset,
        }
        if patient_id is not None:
            clauses.append("beneficiary_patient_id = :patient_id")
            params["patient_id"] = patient_id
        if appointment_id is not None:
            clauses.append("""EXISTS (
                SELECT 1 FROM invoice_lines il
                WHERE il.tenant_id = invoice_documents.tenant_id
                  AND il.invoice_id = invoice_documents.id
                  AND il.appointment_id = :appointment_id AND il.line_status = 'ACTIVE'
            )""")
            params["appointment_id"] = appointment_id
        if status:
            clauses.append("status = :status")
            params["status"] = status
        if reference:
            clauses.append(INVOICE_REFERENCE_FILTER)
            params["reference"] = reference
        where = " AND ".join(clauses)
        result = await self._session.execute(
            text(
                f"""
                SELECT id, invoice_number, status, beneficiary_patient_id, department_id,
                       issued_at_utc, posted_at_utc, aggregate_version, created_at_utc,
                       (
                         SELECT il.service_id
                         FROM invoice_lines il
                         WHERE il.tenant_id = invoice_documents.tenant_id
                           AND il.invoice_id = invoice_documents.id
                           AND il.line_status = 'ACTIVE'
                           AND il.service_id IS NOT NULL
                         ORDER BY il.line_no ASC, il.id ASC
                         LIMIT 1
                       ) AS service_id,
                       NULL::uuid AS provider_resource_id
                FROM invoice_documents
                WHERE {where}
                ORDER BY created_at_utc DESC, id DESC
                LIMIT :limit OFFSET :offset
                """
            ),
            params,
        )
        return [dict(r) for r in result.mappings().all()]

    async def count_invoices(
        self,
        *,
        tenant_id: UUID,
        patient_id: UUID | None = None,
        appointment_id: UUID | None = None,
        status: str | None = None,
        reference: str | None = None,
    ) -> int:
        clauses = ["tenant_id = :tenant_id"]
        params: dict[str, Any] = {"tenant_id": tenant_id}
        if patient_id is not None:
            clauses.append("beneficiary_patient_id = :patient_id")
            params["patient_id"] = patient_id
        if appointment_id is not None:
            clauses.append("""EXISTS (
                SELECT 1 FROM invoice_lines il
                WHERE il.tenant_id = invoice_documents.tenant_id
                  AND il.invoice_id = invoice_documents.id
                  AND il.appointment_id = :appointment_id AND il.line_status = 'ACTIVE'
            )""")
            params["appointment_id"] = appointment_id
        if status:
            clauses.append("status = :status")
            params["status"] = status
        if reference:
            clauses.append(INVOICE_REFERENCE_FILTER)
            params["reference"] = reference
        where = " AND ".join(clauses)
        result = await self._session.execute(
            text(f"SELECT count(*) FROM invoice_documents WHERE {where}"),
            params,
        )
        return int(result.scalar_one())

    @staticmethod
    def _financial_status(*, payable: int, allocated: int, refunded: int, received: int, pending: int) -> str:
        """Classify actual cash-out separately from reversals of allocations."""
        if pending > 0:
            return "REFUND_PENDING"
        if refunded > 0:
            return "FULL_REFUND" if refunded == received else "PARTIAL_REFUND"
        if payable == 0 and allocated == 0:
            return "ZERO_PAYABLE"
        if allocated <= 0:
            return "UNPAID"
        return "PAID" if payable <= allocated else "PARTIAL"

    async def invoice_balance(self, *, tenant_id: UUID, invoice_id: UUID) -> dict[str, Any]:
        return (await self.balances_for_invoices(tenant_id=tenant_id, invoice_ids=[invoice_id]))[invoice_id]

    async def balances_for_invoices(
        self, *, tenant_id: UUID, invoice_ids: list[UUID]
    ) -> dict[UUID, dict[str, Any]]:
        """Read invoice obligations and allocation, refund and receipt attribution facts."""
        if not invoice_ids:
            return {}
        empty = {
            "patient_payable_total": 0,
            "adjustment_delta_total": 0,
            "allocated_total": 0,
            "outstanding": 0,
            "refunded_total": 0,
            "financial_status": "UNPAID",
            "received_attributed_total": 0,
            "pending_refund_irr": 0,
        }
        out: dict[UUID, dict[str, Any]] = {iid: dict(empty) for iid in invoice_ids}
        payable = await self._session.execute(
            text(
                """
                SELECT invoice_id, COALESCE(SUM(patient_payable_amount), 0) AS payable
                FROM invoice_lines
                WHERE tenant_id = :tenant_id
                  AND invoice_id = ANY(:invoice_ids)
                  AND line_status = 'ACTIVE'
                GROUP BY invoice_id
                """
            ),
            {"tenant_id": tenant_id, "invoice_ids": list(invoice_ids)},
        )
        for row in payable.mappings().all():
            out[row["invoice_id"]]["patient_payable_total"] = int(row["payable"])
        adjustments = await self._session.execute(
            text(
                """
                SELECT fa.invoice_id, COALESCE(SUM(fa.patient_delta_irr), 0) AS adj
                FROM financial_adjustments fa
                JOIN invoice_lines il
                  ON il.tenant_id = fa.tenant_id AND il.id = fa.invoice_line_id
                WHERE fa.tenant_id = :tenant_id
                  AND fa.invoice_id = ANY(:invoice_ids)
                  AND il.line_status = 'ACTIVE'
                GROUP BY fa.invoice_id
                """
            ),
            {"tenant_id": tenant_id, "invoice_ids": list(invoice_ids)},
        )
        for row in adjustments.mappings().all():
            out[row["invoice_id"]]["adjustment_delta_total"] = int(row["adj"])
        facts = await self._session.execute(
            text("""
                WITH applies AS (
                    SELECT a.id, a.tenant_id, a.invoice_id, a.amount_irr,
                           pr.actor_type='STAFF_USER' AND
                           pr.payment_method IN ('CASH','POS','MANUAL_CARD_TRANSFER') AS refundable,
                           COALESCE(rev.amount, 0) AS reversed,
                           COALESCE(rf.amount, 0) AS refunded
                    FROM receipt_allocations a
                    JOIN payment_receipts pr ON pr.tenant_id=a.tenant_id AND pr.id=a.receipt_id
                    LEFT JOIN LATERAL (
                        SELECT SUM(r.amount_irr) AS amount FROM receipt_allocations r
                        WHERE r.tenant_id=a.tenant_id AND r.reverses_allocation_id=a.id
                          AND r.allocation_kind='REVERSE'
                    ) rev ON TRUE
                    LEFT JOIN LATERAL (
                        SELECT SUM(r.amount_irr) AS amount FROM clinic_payment_refunds r
                        WHERE r.tenant_id=a.tenant_id AND r.original_allocation_id=a.id
                    ) rf ON TRUE
                    WHERE a.tenant_id=:tenant_id AND a.invoice_id=ANY(:invoice_ids)
                      AND a.allocation_kind='APPLY'
                )
                SELECT invoice_id, SUM(amount_irr) AS received, SUM(refunded) AS refunded,
                       SUM(amount_irr-reversed) AS paid,
                       COALESCE(SUM(GREATEST(0, reversed-refunded)) FILTER (WHERE refundable), 0) AS pending
                FROM applies GROUP BY invoice_id
            """),
            {"tenant_id": tenant_id, "invoice_ids": list(invoice_ids)},
        )
        for row in facts.mappings():
            out[row["invoice_id"]].update(
                allocated_total=int(row["paid"]), refunded_total=int(row["refunded"]),
                received_attributed_total=int(row["received"]), pending_refund_irr=int(row["pending"]),
            )
        for bal in out.values():
            base = int(bal["patient_payable_total"])
            adj = int(bal.get("adjustment_delta_total") or 0)
            p = base + adj
            bal["patient_payable_total"] = p
            bal["adjustment_delta_total"] = adj
            paid = int(bal["allocated_total"])
            refunded = int(bal.get("refunded_total") or 0)
            outstanding = max(0, p - paid)
            bal["outstanding"] = outstanding
            bal["refunded_total"] = refunded
            bal["financial_status"] = self._financial_status(
                payable=p, allocated=paid, refunded=refunded,
                received=bal["received_attributed_total"], pending=bal["pending_refund_irr"]
            )
        return out

    async def appointment_balance(
        self, *, tenant_id: UUID, appointment_id: UUID
    ) -> dict[str, Any] | None:
        """Payable/allocated/outstanding restricted to ACTIVE lines for one appointment."""
        result = await self._session.execute(
            text(APPOINTMENT_FINANCE_TOTALS_SQL),
            {"tenant_id": tenant_id, "appointment_id": appointment_id},
        )
        row = result.mappings().one()
        if not row["line_count"]:
            return None
        adj = int(row["adjustment_delta"])
        payable = int(row["payable"]) + adj
        allocated = max(0, int(row["allocated"]))
        refunded = int(row["refunded"])
        outstanding = max(0, payable - allocated)
        pending = int(row["pending"])
        status = self._financial_status(
            payable=payable, allocated=allocated, refunded=refunded, received=int(row["received"]), pending=pending
        )
        receipt_source, method_expr, _ = await self.receipt_method_projection()
        method_row = await self._session.execute(
            text(
                f"""
                SELECT DISTINCT {method_expr} AS payment_method
                FROM receipt_allocations ra
                JOIN {receipt_source} pr
                  ON pr.tenant_id = ra.tenant_id AND pr.id = ra.receipt_id
                JOIN invoice_lines il
                  ON il.tenant_id = ra.tenant_id AND il.id = ra.invoice_line_id
                WHERE ra.tenant_id = :tenant_id
                  AND il.appointment_id = :appointment_id
                  AND il.line_status = 'ACTIVE'
                  AND ra.allocation_kind = 'APPLY'
                """
            ),
            {"tenant_id": tenant_id, "appointment_id": appointment_id},
        )
        methods = [r["payment_method"] for r in method_row.mappings().all()]
        return {
            "patient_payable_total": payable,
            "adjustment_delta_total": adj,
            "allocated_total": allocated,
            "outstanding": outstanding,
            "refunded_total": refunded,
            "received_attributed_total": int(row["received"]),
            "financial_status": status,
            "draft_only": row["draft_only"],
            "pending_refund_irr": pending,
            "payment_method": "MIXED" if len(methods) > 1 else methods[0] if methods else None,
        }

    async def appointment_line_outstandings(
        self, *, tenant_id: UUID, appointment_id: UUID
    ) -> list[dict[str, Any]]:
        """Per-line outstanding for ACTIVE lines belonging to the appointment."""
        result = await self._session.execute(
            text(
                """
                SELECT il.id AS invoice_line_id, il.invoice_id,
                       il.patient_payable_amount AS payable,
                       COALESCE((
                         SELECT SUM(fa.patient_delta_irr)
                         FROM financial_adjustments fa
                         WHERE fa.tenant_id = il.tenant_id
                           AND fa.invoice_line_id = il.id
                       ), 0) AS adjustment_delta,
                       COALESCE((
                         SELECT SUM(
                           CASE WHEN ra.allocation_kind = 'APPLY' THEN ra.amount_irr
                                WHEN ra.allocation_kind = 'REVERSE' THEN -ra.amount_irr
                                ELSE 0 END
                         )
                         FROM receipt_allocations ra
                         WHERE ra.tenant_id = il.tenant_id AND ra.invoice_line_id = il.id
                       ), 0) AS allocated
                FROM invoice_lines il
                WHERE il.tenant_id = :tenant_id
                  AND il.appointment_id = :appointment_id
                  AND il.line_status = 'ACTIVE'
                ORDER BY il.id ASC
                """
            ),
            {"tenant_id": tenant_id, "appointment_id": appointment_id},
        )
        out: list[dict[str, Any]] = []
        for row in result.mappings().all():
            net_paid = max(0, int(row["allocated"]))
            effective = int(row["payable"]) + int(row["adjustment_delta"])
            outstanding = max(0, effective - net_paid)
            if outstanding > 0:
                out.append(
                    {
                        "invoice_line_id": row["invoice_line_id"],
                        "invoice_id": row["invoice_id"],
                        "outstanding": outstanding,
                    }
                )
        return out

    async def balances_for_appointments(
        self, *, tenant_id: UUID, appointment_ids: list[UUID]
    ) -> dict[UUID, dict[str, Any]]:
        """Aggregate payable/allocated/outstanding per appointment (line-scoped)."""
        if not appointment_ids:
            return {}
        out: dict[UUID, dict[str, Any]] = {}
        for appt_id in appointment_ids:
            bal = await self.appointment_balance(
                tenant_id=tenant_id, appointment_id=appt_id
            )
            if bal is not None:
                out[appt_id] = bal
        remaining = set(appointment_ids)-out.keys()
        if remaining:
            for appointment_id in await self.packaged_appointments(tenant_id=tenant_id,appointment_ids=list(remaining)):
                out[appointment_id] = {"financial_status":"PACKAGE_COVERED","outstanding":None,
                                       "pending_refund_irr":None,"payment_method":None}
        return out

    async def packaged_appointments(self, *, tenant_id: UUID, appointment_ids: list[UUID]) -> set[UUID]:
        if not appointment_ids or not await self._session.scalar(text(
            "SELECT to_regclass('public.effective_package_uses') IS NOT NULL"
        )):
            return set()
        result = await self._session.scalars(text("""
            SELECT s.appointment_id FROM effective_package_uses u
            JOIN effective_service_records s ON s.tenant_id=u.tenant_id AND s.id=u.service_record_id
            WHERE u.tenant_id=:tenant AND s.appointment_id=ANY(:appointments)
        """), {"tenant":tenant_id,"appointments":appointment_ids})
        return set(result.all())

    async def get_invoice(self, *, tenant_id: UUID, invoice_id: UUID, lock: bool = False) -> dict[str, Any] | None:
        locking = "FOR UPDATE" if lock else ""
        result = await self._session.execute(
            text(
                f"""
                SELECT id, invoice_number, status, beneficiary_patient_id, department_id,
                       reception_group_id, issued_at_utc, posted_at_utc, aggregate_version,
                       created_at_utc, updated_at_utc
                FROM invoice_documents
                WHERE tenant_id = :tenant_id AND id = :invoice_id {locking}
                """
            ),
            {"tenant_id": tenant_id, "invoice_id": invoice_id},
        )
        row = result.mappings().one_or_none()
        return dict(row) if row else None

    async def list_lines(self, *, tenant_id: UUID, invoice_id: UUID) -> list[dict[str, Any]]:
        result = await self._session.execute(
            text(
                """
                SELECT l.id, l.line_no, l.line_status, l.line_kind, l.description_snapshot, l.code_snapshot,
                       l.service_id, l.billable_item_id, l.appointment_id, l.unit_price_irr,
                       l.gross_service_amount, l.discount_amount, l.patient_payable_amount,
                       l.quantity_scaled, l.quantity_scale, l.department_id,
                       m.bookable_resource_id AS provider_resource_id
                FROM invoice_lines l
                LEFT JOIN staff_practitioner_resources m
                  ON m.tenant_id=l.tenant_id AND m.id=l.practitioner_mapping_id
                WHERE l.tenant_id = :tenant_id AND l.invoice_id = :invoice_id
                ORDER BY l.line_no
                """
            ),
            {"tenant_id": tenant_id, "invoice_id": invoice_id},
        )
        return [dict(r) for r in result.mappings().all()]

    async def default_department(self, *, tenant_id: UUID) -> UUID | None:
        result = await self._session.execute(
            text(
                """
                SELECT id FROM departments
                WHERE tenant_id = :tenant_id AND is_active = TRUE
                ORDER BY department_code LIMIT 1
                """
            ),
            {"tenant_id": tenant_id},
        )
        row = result.mappings().one_or_none()
        return row["id"] if row else None

    async def current_shift(
        self, *, tenant_id: UUID, department_id: UUID | None, required: bool = False,
    ) -> UUID | None:
        result = await self._session.execute(
            text("""
                SELECT id FROM cashier_shifts
                WHERE tenant_id=:tenant_id AND closed_at_utc IS NULL
                  AND department_id IS NOT DISTINCT FROM :department_id
                ORDER BY opened_at_utc DESC, id DESC
                LIMIT 1 FOR UPDATE
            """),
            {"tenant_id": tenant_id, "department_id": department_id},
        )
        shift = result.scalar_one_or_none()
        if required and shift is None:
            raise Conflict("Open cashier shift required", code="cashier_shift_required")
        return shift

    async def create_draft_invoice(
        self,
        *,
        tenant_id: UUID,
        patient_id: UUID,
        department_id: UUID | None,
        reception_group_id: UUID | None,
        lines: list[dict[str, Any]],
        now: datetime,
    ) -> UUID:
        invoice_id = new_uuid7()
        await self._session.execute(
            text(
                """
                INSERT INTO invoice_documents (
                  id, tenant_id, status, beneficiary_patient_id, department_id,
                  reception_group_id, currency_code, aggregate_version,
                  created_at_utc, updated_at_utc
                ) VALUES (
                  :id, :tenant_id, 'DRAFT', :patient_id, :department_id,
                  :reception_group_id, 'IRR', 1, :now, :now
                )
                """
            ),
            {
                "id": invoice_id,
                "tenant_id": tenant_id,
                "patient_id": patient_id,
                "department_id": department_id,
                "reception_group_id": reception_group_id,
                "now": now,
            },
        )
        for idx, line in enumerate(lines, start=1):
            gross = int(line["unit_price_irr"]) * int(line.get("quantity_scaled", 1))
            discount = int(line.get("discount_amount", 0))
            payable = gross - discount
            await self._session.execute(
                text(
                    """
                    INSERT INTO invoice_lines (
                      id, tenant_id, invoice_id, beneficiary_patient_id, line_no, line_status,
                      department_id, service_id, billable_item_id, appointment_id, practitioner_mapping_id, line_kind,
                      description_snapshot, code_snapshot, quantity_scaled, quantity_scale,
                      unit_code_snapshot, unit_price_irr, gross_service_amount, discount_amount,
                      patient_payable_amount, pricing_rule_version, payer_policy_version,
                      revenue_policy_version, charge_without_service_reason, created_at_utc
                    ) VALUES (
                      :id, :tenant_id, :invoice_id, :patient_id, :line_no, 'ACTIVE',
                      :department_id, :service_id, :billable_item_id, :appointment_id,
                      (SELECT CASE WHEN count(*)=1 THEN min(m.id::text)::uuid END
                       FROM appointment_resource_allocations ra
                       JOIN staff_practitioner_resources m
                         ON m.tenant_id=ra.tenant_id AND m.bookable_resource_id=ra.resource_id
                       WHERE ra.tenant_id=:tenant_id AND ra.appointment_id=:appointment_id),
                      :line_kind,
                      :description, :code, :qty, :scale, :unit, :unit_price, :gross, :discount,
                      :payable, 'price-v1', 'payer-v1', 'rev-v1', :charge_reason, :now
                    )
                    """
                ),
                {
                    "id": new_uuid7(),
                    "tenant_id": tenant_id,
                    "invoice_id": invoice_id,
                    "patient_id": patient_id,
                    "line_no": idx,
                    "department_id": line.get("department_id", department_id),
                    "service_id": line.get("service_id"),
                    "billable_item_id": line.get("billable_item_id"),
                    "appointment_id": line.get("appointment_id"),
                    "line_kind": line["line_kind"],
                    "description": line["description"],
                    "code": line["code"],
                    "qty": int(line.get("quantity_scaled", 1)),
                    "scale": int(line.get("quantity_scale", 0)),
                    "unit": line.get("unit_code", "EA"),
                    "unit_price": int(line["unit_price_irr"]),
                    "gross": gross,
                    "discount": discount,
                    "payable": payable,
                    "charge_reason": line.get("charge_without_service_reason"),
                    "now": now,
                },
            )
        return invoice_id

    async def lock_invoice_postings(self, *, tenant_id: UUID, invoice_id: UUID) -> None:
        """Use the same appointment → document order as service and allocation transitions."""
        params = {"tenant": tenant_id, "invoice": invoice_id}
        await self._session.execute(text("""
            SELECT a.id FROM appointments a WHERE a.tenant_id=:tenant AND a.id IN (
              SELECT coalesce(l.appointment_id,s.appointment_id) FROM invoice_lines l
              LEFT JOIN service_records s ON s.tenant_id=l.tenant_id AND s.id=l.service_record_id
              WHERE l.tenant_id=:tenant AND l.invoice_id=:invoice AND l.line_status='ACTIVE'
            ) ORDER BY a.id FOR UPDATE
        """), params)
        await self._session.execute(text("""
            SELECT id FROM invoice_documents WHERE tenant_id=:tenant AND id=:invoice FOR UPDATE
        """), params)

    async def post_invoice(
        self,
        *,
        tenant_id: UUID,
        invoice_id: UUID,
        user_id: UUID,
        now: datetime,
        expected_version: int | None = None,
    ) -> str:
        await self.lock_invoice_postings(tenant_id=tenant_id, invoice_id=invoice_id)
        number = f"I{str(invoice_id).replace('-', '')[:31]}"
        if await self._session.scalar(text("SELECT to_regclass('public.clinic_invoice_counter') IS NOT NULL")):
            # Prefix separates new references from legacy UUID-derived and imported references.
            # Atomic upsert serializes numbering for concurrent posts within one tenant.
            serial = await self._session.scalar(text("""
                INSERT INTO clinic_invoice_counter (tenant_id,last_number) VALUES (:tenant,100001)
                ON CONFLICT (tenant_id) DO UPDATE SET last_number=clinic_invoice_counter.last_number+1
                RETURNING last_number
            """), {"tenant": tenant_id})
            number = f"F-{serial}"

        version_clause = ""
        params: dict[str, Any] = {
            "number": number,
            "now": now,
            "user_id": user_id,
            "tenant_id": tenant_id,
            "invoice_id": invoice_id,
        }
        if expected_version is not None:
            version_clause = " AND aggregate_version = :expected_version"
            params["expected_version"] = expected_version
        result = await self._session.execute(
            text(
                f"""
                UPDATE invoice_documents SET
                  status = 'POSTED',
                  invoice_number = :number,
                  issued_at_utc = :now,
                  posted_at_utc = :now,
                  posted_by_user_id = :user_id,
                  aggregate_version = aggregate_version + 1,
                  updated_at_utc = :now
                WHERE tenant_id = :tenant_id AND id = :invoice_id AND status = 'DRAFT'
                  {version_clause}
                """
            ),
            params,
        )
        if result.rowcount == 0:
            from clinic_ecosystem.application.shared.errors import Conflict

            raise Conflict("Invoice version mismatch", code="version_conflict")
        return number

    async def record_cash_or_pos_receipt(
        self,
        *,
        tenant_id: UUID,
        patient_id: UUID,
        amount_irr: int,
        payment_method: str,
        department_id: UUID | None,
        shift_id: UUID | None,
        user_id: UUID,
        invoice_id: UUID,
        allocations: list[dict[str, Any]],
        now: datetime,
        receipt_number: str | None = None,
    ) -> UUID:
        if payment_method not in {"CASH", "POS", "MANUAL_CARD_TRANSFER"}:
            raise Conflict("Unsupported staff payment method", code="payment_method_unsupported")
        manual_card = payment_method == "MANUAL_CARD_TRANSFER"
        if shift_id is None:
            raise Conflict("Open cashier shift required", code="cashier_shift_required")
        if manual_card:
            ready = await self._session.execute(text("SELECT to_regclass('public.ops_manual_card_candidate_marker') IS NOT NULL AS ok"))
            if not ready.scalar_one():
                raise Conflict("Manual card receipt schema unavailable", code="ops_schema_unavailable")
        receipt_id = new_uuid7()
        number = receipt_number or f"R{str(receipt_id).replace('-', '')[:31]}"
        evidence = f"pos-sim-{receipt_id}" if payment_method == "POS" else None
        terminal = "SETTLED" if payment_method == "POS" else None
        # POS requires an active POS_TERMINAL instrument; CASH uses shift only.
        instrument_id = None
        if payment_method == "POS":
            row = await self._session.execute(
                text(
                    """
                    SELECT id FROM clinic_payment_instruments
                    WHERE tenant_id = :tenant_id AND instrument_kind = 'POS_TERMINAL'
                      AND is_active = TRUE
                      AND (department_id IS NULL OR department_id = :department_id)
                    ORDER BY department_id IS NULL, created_at_utc, id LIMIT 1
                    """
                ),
                {"tenant_id": tenant_id, "department_id": department_id},
            )
            inst = row.mappings().one_or_none()
            if inst is None:
                raise Conflict("Active POS instrument required", code="missing_pos_instrument")
            instrument_id = inst["id"]
        await self._session.execute(
            text(
                """
                INSERT INTO payment_receipts (
                  id, tenant_id, receipt_number, amount_irr, currency_code, payment_method,
                  occurred_at_utc, operator_user_id, actor_type, actor_id, correlation_id,
                  payer_patient_id, credit_beneficiary_patient_id, payer_source,
                  department_id, shift_id, instrument_id, verification_evidence_ref,
                  terminal_state, verified_at_utc, created_at_utc
                ) VALUES (
                  :id, :tenant_id, :number, :amount, 'IRR', :method,
                  :now, :user_id, 'STAFF_USER', :user_id, :corr,
                  :patient_id, :patient_id, 'patient',
                  :department_id, :shift_id, :instrument_id, :evidence,
                  :terminal, :verified_at, :now
                )
                """
            ),
            {
                "id": receipt_id,
                "tenant_id": tenant_id,
                "number": number,
                "amount": amount_irr,
                "method": payment_method,
                "now": now,
                "user_id": user_id,
                "corr": new_uuid7(),
                "patient_id": patient_id,
                "department_id": department_id,
                "shift_id": shift_id,
                "instrument_id": instrument_id,
                "evidence": evidence,
                "terminal": terminal,
                "verified_at": None if manual_card else now,
            },
        )
        for alloc in allocations:
            await self._session.execute(
                text(
                    """
                    INSERT INTO receipt_allocations (
                      id, tenant_id, receipt_id, invoice_id, invoice_line_id, allocation_kind,
                      amount_irr, operator_user_id, correlation_id, occurred_at_utc, created_at_utc
                    ) VALUES (
                      :id, :tenant_id, :receipt_id, :invoice_id, :line_id, 'APPLY',
                      :amount, :user_id, :corr, :now, :now
                    )
                    """
                ),
                {
                    "id": new_uuid7(),
                    "tenant_id": tenant_id,
                    "receipt_id": receipt_id,
                    "invoice_id": invoice_id,
                    "line_id": alloc["invoice_line_id"],
                    "amount": int(alloc["amount_irr"]),
                    "user_id": user_id,
                    "corr": new_uuid7(),
                    "now": now,
                },
            )
        return receipt_id

    async def invoice_id_for_appointment(
        self, *, tenant_id: UUID, appointment_id: UUID
    ) -> UUID | None:
        result = await self._session.execute(
            text(
                """
                SELECT il.invoice_id
                FROM invoice_lines il
                JOIN invoice_documents inv
                  ON inv.tenant_id = il.tenant_id AND inv.id = il.invoice_id
                WHERE il.tenant_id = :tenant_id
                  AND il.appointment_id = :appointment_id
                  AND inv.status = 'POSTED'
                ORDER BY inv.posted_at_utc DESC NULLS LAST, il.id ASC
                LIMIT 1
                """
            ),
            {"tenant_id": tenant_id, "appointment_id": appointment_id},
        )
        row = result.mappings().one_or_none()
        return row["invoice_id"] if row else None

    async def quick_refund_for_appointment(
        self,
        *,
        tenant_id: UUID,
        appointment_id: UUID,
        patient_id: UUID,
        user_id: UUID,
        reason_code: str,
        note: str | None,
        now: datetime,
        amount_irr: int | None = None,
    ) -> dict[str, Any]:
        """Refund remaining on the latest APPLY allocation for THIS appointment's lines.

        Never selects an unrelated invoice-level APPLY. Prior refunds reduce the
        refundable remainder. LIVE card providers stay disabled — only CASH/POS evidence.
        """
        del note  # retained on HTTP audit path; ledger table has reason_code only
        from clinic_ecosystem.application.shared.errors import Conflict, NotFound, ValidationFailed

        invoice_id = await self.invoice_id_for_appointment(
            tenant_id=tenant_id, appointment_id=appointment_id
        )
        if invoice_id is None:
            raise NotFound("صورتحساب مرتبط یافت نشد", code="invoice_not_found")
        balance = await self.appointment_balance(tenant_id=tenant_id, appointment_id=appointment_id)
        if balance and balance.get("pending_refund_irr", 0) > 0:
            raise Conflict("Settle pending refund in invoice details", code="use_finance_detail")
        # Appointment-line APPLY candidates only (no invoice-wide latest APPLY).
        # Avoid SELECT FOR UPDATE: tp_app may lack UPDATE privilege on allocations;
        # idempotency + refund remainder checks still prevent double-spend.
        receipt_source, _, revision_expr = await self.receipt_method_projection()
        alloc = await self._session.execute(
            text(
                f"""
                SELECT ra.id AS allocation_id, ra.receipt_id, ra.invoice_line_id, ra.amount_irr,
                       ra.invoice_id,
                       pr.payment_method, {revision_expr} AS method_revision, pr.instrument_id, pr.credit_beneficiary_patient_id,
                       COALESCE((
                         SELECT SUM(r.amount_irr)
                         FROM clinic_payment_refunds r
                         WHERE r.tenant_id = ra.tenant_id
                           AND r.original_allocation_id = ra.id
                       ), 0) AS already_refunded
                FROM receipt_allocations ra
                JOIN {receipt_source} pr
                  ON pr.tenant_id = ra.tenant_id AND pr.id = ra.receipt_id
                JOIN invoice_lines il
                  ON il.tenant_id = ra.tenant_id AND il.id = ra.invoice_line_id
                WHERE ra.tenant_id = :tenant_id
                  AND il.appointment_id = :appointment_id
                  AND il.line_status = 'ACTIVE'
                  AND ra.allocation_kind = 'APPLY'
                ORDER BY ra.occurred_at_utc DESC, ra.id DESC
                """
            ),
            {"tenant_id": tenant_id, "appointment_id": appointment_id},
        )
        candidates = list(alloc.mappings().all())
        row = None
        remaining = 0
        for cand in candidates:
            rem = int(cand["amount_irr"]) - int(cand["already_refunded"])
            if rem > 0:
                row = cand
                remaining = rem
                break
        if row is None or remaining <= 0:
            raise Conflict("رسید قابل عودت برای این نوبت یافت نشد", code="receipt_not_found")
        if row["credit_beneficiary_patient_id"] != patient_id:
            raise ValidationFailed("بیمار با رسید هم‌خوان نیست", code="patient_mismatch")
        refund_amount = remaining if amount_irr is None else min(int(amount_irr), remaining)
        if refund_amount <= 0:
            raise ValidationFailed("مبلغ عودت نامعتبر است", code="invalid_refund_amount")
        if int(row["method_revision"]) > 0:
            raise Conflict("Select the actual refund method in invoice details", code="use_finance_detail")
        method = row["payment_method"] if row["payment_method"] in {"CASH", "POS", "MANUAL_CARD_TRANSFER"} else None
        if method == "MANUAL_CARD_TRANSFER" and not await self.receipt_correction_ready():
            raise Conflict("Manual refund schema unavailable", code="ops_schema_unavailable")
        if method is None:
            # Do not fabricate POS/card evidence for unsupported methods.
            raise Conflict(
                "روش پرداخت اصلی برای عودت سریع پشتیبانی نمی‌شود؛ از جزئیات مالی استفاده کنید",
                code="refund_method_unsupported",
            )
        invoice = await self.get_invoice(tenant_id=tenant_id, invoice_id=invoice_id)
        if invoice is None:
            raise NotFound("Invoice not found", code="invoice_not_found")
        dept = invoice["department_id"]
        shift = await self.current_shift(tenant_id=tenant_id, department_id=dept, required=method != "MANUAL_CARD_TRANSFER")
        # Ledger guards require a REVERSE of the APPLY before the refund row may land.
        reverse_id = new_uuid7()
        await self._session.execute(
            text(
                """
                INSERT INTO receipt_allocations (
                  id, tenant_id, receipt_id, invoice_id, invoice_line_id, allocation_kind,
                  reverses_allocation_id, amount_irr, operator_user_id, correlation_id,
                  reason_code, occurred_at_utc, created_at_utc
                ) VALUES (
                  :id, :tenant_id, :receipt_id, :invoice_id, :line_id, 'REVERSE',
                  :alloc_id, :amount, :user_id, :corr, :reason, :now, :now
                )
                """
            ),
            {
                "id": reverse_id,
                "tenant_id": tenant_id,
                "receipt_id": row["receipt_id"],
                "invoice_id": row["invoice_id"],
                "line_id": row["invoice_line_id"],
                "alloc_id": row["allocation_id"],
                "amount": refund_amount,
                "user_id": user_id,
                "corr": new_uuid7(),
                "reason": reason_code[:64],
                "now": now,
            },
        )
        refund_id = new_uuid7()
        number = f"RF{str(refund_id).replace('-', '')[:30]}"
        evidence = f"pos-refund-evidence-{refund_id}" if method == "POS" else None
        instrument_id = row["instrument_id"] if method == "POS" else None
        await self._session.execute(
            text(
                """
                INSERT INTO clinic_payment_refunds (
                  id, tenant_id, refund_number, original_receipt_id, invoice_id,
                  invoice_line_id, original_allocation_id, amount_irr, currency_code,
                  refund_method, instrument_id, verification_evidence_ref, reason_code,
                  operator_user_id, actor_type, actor_id, department_id, shift_id,
                  correlation_id, occurred_at_utc, created_at_utc
                ) VALUES (
                  :id, :tenant_id, :number, :receipt_id, :invoice_id, :line_id, :alloc_id,
                  :amount, 'IRR', :method, :instrument, :evidence, :reason,
                  :user_id, 'STAFF_USER', :user_id, :dept, :shift,
                  :corr, :now, :now
                )
                """
            ),
            {
                "id": refund_id,
                "tenant_id": tenant_id,
                "number": number,
                "receipt_id": row["receipt_id"],
                "invoice_id": row["invoice_id"],
                "line_id": row["invoice_line_id"],
                "alloc_id": row["allocation_id"],
                "amount": refund_amount,
                "method": method,
                "instrument": instrument_id,
                "evidence": evidence,
                "reason": reason_code[:64],
                "user_id": user_id,
                "dept": dept,
                "shift": shift,
                "corr": new_uuid7(),
                "now": now,
            },
        )
        bal = await self.appointment_balance(
            tenant_id=tenant_id, appointment_id=appointment_id
        )
        status = bal["financial_status"] if bal else "UNKNOWN"
        return {
            "refund_id": refund_id,
            "financial_status": status,
            "amount_irr": refund_amount,
            "allocation_id": row["allocation_id"],
        }

    async def posted_receivable_totals(
        self, *, tenant_id: UUID, cutoff: datetime, department_ids: set[UUID] | None = None,
    ) -> dict[str, str]:
        """Current posted receivables and balances posted at least 30 civil days ago."""
        params = {"tenant_id":tenant_id,"cutoff":cutoff}
        balance_query = _posted_receivable_balances(department_ids,params)
        result = (await self._session.execute(text(f"""
            SELECT COALESCE(SUM(amount),0)::text AS outstanding_irr,
              COALESCE(SUM(amount) FILTER (WHERE {_RECEIVABLE_AGE_DAYS}>=30),0)::text AS aged_30_irr
            FROM ({balance_query}) b
        """),params)).mappings().one()
        return dict(result)

    async def posted_receivables(
        self, *, tenant_id: UUID, cutoff: datetime, department_ids: set[UUID] | None,
        department_id: UUID | None, min_age_days: int, limit: int, offset: int,
    ) -> dict:
        params = {"tenant_id":tenant_id,"cutoff":cutoff,"department":department_id,
                  "min_age":min_age_days,"limit":limit,"offset":offset}
        balance_query = _posted_receivable_balances(department_ids,params)
        result = (await self._session.execute(text(f"""
            WITH balances AS ({balance_query}), aged AS MATERIALIZED (
                SELECT b.id,b.invoice_number,b.posted_at_utc,d.department_name,b.amount,
                  {_RECEIVABLE_AGE_DAYS} AS age_days
                FROM balances b LEFT JOIN departments d ON d.tenant_id=:tenant_id AND d.id=b.department_id
                WHERE b.amount>0 AND (CAST(:department AS uuid) IS NULL OR b.department_id=:department)
            ), selected AS MATERIALIZED (
                SELECT * FROM aged WHERE age_days>=:min_age
            ), page_scope AS (
                SELECT id,invoice_number,posted_at_utc,department_name,age_days,amount::text AS outstanding_irr
                FROM selected ORDER BY posted_at_utc,id LIMIT :limit OFFSET :offset
            ), page AS (
                SELECT p.*, terms.due_date,
                    CASE WHEN terms.due_date IS NOT NULL THEN terms.due_date <
                        ((CAST(:cutoff AS timestamptz) - interval '1 microsecond') AT TIME ZONE 'Asia/Tehran')::date
                    END AS is_overdue
                FROM page_scope p LEFT JOIN LATERAL (
                    SELECT due_date FROM receivable_due_date_versions
                    WHERE tenant_id=:tenant_id AND invoice_id=p.id AND recorded_at_utc<:cutoff
                    ORDER BY revision DESC LIMIT 1
                ) terms ON true
            )
            SELECT (SELECT count(*) FROM selected) AS total,
                   (SELECT COALESCE(SUM(amount),0)::text FROM selected) AS outstanding_irr,
                   (SELECT COALESCE(SUM(amount) FILTER (WHERE age_days>=30),0)::text FROM selected) AS aged_30_irr,
                   COALESCE(jsonb_agg(to_jsonb(page) ORDER BY page.posted_at_utc,page.id),'[]'::jsonb) AS items
            FROM page
        """),params)).mappings().one()
        return dict(result)

    async def booked_charge_context(
        self, *, tenant_id: UUID, patient_id: UUID, appointment_ids: list[UUID],
    ) -> dict[UUID, dict[str, Any]]:
        if not appointment_ids:
            return {}
        rows = (await self._session.execute(text("""
            SELECT a.id, a.department_id, a.service_id, a.status, a.aggregate_version, a.scheduled_start_at_utc, ARRAY(
                SELECT ar.resource_id FROM appointment_resource_allocations ar
                JOIN bookable_resources r ON r.tenant_id=ar.tenant_id AND r.id=ar.resource_id
                WHERE ar.tenant_id=a.tenant_id AND ar.appointment_id=a.id AND r.resource_type='PRACTITIONER'
                ORDER BY ar.resource_id
            ) AS practitioners
            FROM appointments a
            WHERE a.tenant_id=:tenant_id AND a.beneficiary_patient_id=:patient_id AND a.id=ANY(:appointment_ids)
            ORDER BY a.id FOR UPDATE OF a
        """), {"tenant_id": tenant_id, "patient_id": patient_id,
                "appointment_ids": appointment_ids})).mappings().all()
        return {row["id"]: dict(row) for row in rows}

    async def appointments_with_active_invoices(
        self, *, tenant_id: UUID, appointment_ids: list[UUID],
    ) -> set[UUID]:
        if not appointment_ids:
            return set()
        result = await self._session.scalars(text("""
            SELECT DISTINCT l.appointment_id FROM invoice_lines l
            JOIN invoice_documents d ON d.tenant_id=l.tenant_id AND d.id=l.invoice_id
            WHERE l.tenant_id=:tenant AND l.appointment_id=ANY(:appointments)
                AND l.line_status='ACTIVE' AND d.status IN ('DRAFT','POSTED')
        """), {"tenant": tenant_id, "appointments": appointment_ids})
        return set(result.all())

    async def has_active_appointment_invoice(
        self, *, tenant_id: UUID, appointment_ids: list[UUID],
    ) -> bool:
        return bool(await self.appointments_with_active_invoices(
            tenant_id=tenant_id, appointment_ids=appointment_ids,
        ))

    async def booking_agreements_ready(self) -> bool:
        return bool(await self._session.scalar(text(
            "SELECT to_regclass('public.appointment_agreed_charges') IS NOT NULL"
        )))

    async def agreed_booking_prices(self, *, tenant_id: UUID, appointment_ids: list[UUID]) -> dict[UUID, int]:
        if not appointment_ids or not await self.booking_agreements_ready():
            return {}
        rows = (await self._session.execute(text("""
            SELECT a.id,c.agreed_amount_irr FROM appointment_agreed_charges c
            JOIN appointments a ON a.tenant_id=c.tenant_id AND a.id=c.appointment_id
              AND a.service_id=c.service_id AND a.beneficiary_patient_id=c.patient_id
            WHERE c.tenant_id=:tenant AND c.appointment_id=ANY(:appointments)
        """), {"tenant": tenant_id, "appointments": appointment_ids})).mappings().all()
        return {row["id"]: int(row["agreed_amount_irr"]) for row in rows}

    async def appointments_in_reception_groups(
        self, *, tenant_id: UUID, appointment_ids: list[UUID],
    ) -> set[UUID]:
        if not appointment_ids:
            return set()
        result = await self._session.scalars(text("""
            SELECT appointment_id FROM reception_group_appointments
            WHERE tenant_id=:tenant AND appointment_id=ANY(:appointments)
        """), {"tenant": tenant_id, "appointments": appointment_ids})
        return set(result.all())

    async def in_reception_group(self, *, tenant_id: UUID, appointment_id: UUID) -> bool:
        return bool(await self.appointments_in_reception_groups(
            tenant_id=tenant_id, appointment_ids=[appointment_id],
        ))

    async def has_shared_checkout(self, *, tenant_id: UUID, appointment_ids: list[UUID]) -> bool:
        if not appointment_ids:
            return False
        return bool(await self._session.scalar(text("""
            SELECT EXISTS (
              SELECT 1 FROM reception_group_appointments a JOIN invoice_documents d
                ON d.tenant_id=a.tenant_id AND d.reception_group_id=a.group_id
              WHERE a.tenant_id=:tenant AND a.appointment_id=ANY(:appointments)
                AND d.department_id IS NULL AND d.status IN ('DRAFT','POSTED')
            )
        """), {"tenant": tenant_id, "appointments": appointment_ids}))

    async def require_shared_checkout_group(
        self, *, tenant_id: UUID, patient_id: UUID, appointment_ids: list[UUID],
    ) -> UUID:
        # booked_charge_context already locks every appointment in stable ID order.
        # Reception group membership is append-only for the runtime role.
        params = {"tenant": tenant_id, "patient": patient_id, "appointments": appointment_ids}
        group_id = await self._session.scalar(text("""
            SELECT g.id FROM reception_groups g
            WHERE g.tenant_id=:tenant AND g.patient_id=:patient
              AND EXISTS (SELECT 1 FROM reception_group_appointments a
                WHERE a.tenant_id=g.tenant_id AND a.group_id=g.id AND a.appointment_id=ANY(:appointments))
              AND NOT EXISTS (SELECT 1 FROM reception_group_appointments a
                WHERE a.tenant_id=g.tenant_id AND a.group_id=g.id AND NOT (a.appointment_id=ANY(:appointments)))
              AND (SELECT COUNT(*) FROM reception_group_appointments a
                WHERE a.tenant_id=g.tenant_id AND a.group_id=g.id)=cardinality(CAST(:appointments AS uuid[]))
        """), params)
        if group_id is None:
            raise Conflict("Select all lines from one reception group", code="invoice_department_mismatch")
        existing = await self._session.scalar(text("""
            SELECT d.id FROM invoice_documents d
            WHERE d.tenant_id=:tenant AND d.status IN ('DRAFT','POSTED') AND (
              d.reception_group_id=:group OR EXISTS (
                SELECT 1 FROM invoice_lines l WHERE l.tenant_id=d.tenant_id AND l.invoice_id=d.id
                 AND l.line_status='ACTIVE' AND l.appointment_id=ANY(:appointments))
            ) LIMIT 1
        """), {**params, "group": group_id})
        if existing is not None:
            raise Conflict("A reception group line is already invoiced", code="group_checkout_already_invoiced")
        return group_id

    async def financial_summary(
        self, *, tenant_id: UUID, start_at_utc: datetime, end_at_utc: datetime,
        include_method_breakdown: bool = False,
        department_ids: set[UUID] | None = None,
    ) -> dict[str, Any]:
        params = {"tenant_id": tenant_id, "start_at": start_at_utc, "end_at": end_at_utc}
        invoice_scope = _finance_document_department_filter(department_ids, params)
        cash_scope = "AND mv.department_id=ANY(:department_ids)" if department_ids is not None else ""
        inv = await self._session.execute(
            text(
                f"""
                SELECT
                  COUNT(*) FILTER (WHERE status = 'POSTED') AS posted_count,
                  COUNT(*) FILTER (WHERE status = 'DRAFT') AS draft_count
                FROM invoice_documents i
                WHERE tenant_id = :tenant_id
                  AND created_at_utc >= :start_at AND created_at_utc < :end_at
                  {invoice_scope}
                """
            ),
            params,
        )
        receipts = await self._session.execute(
            text(
                f"""
                SELECT COALESCE(SUM(amount_irr), 0) AS receipt_total,
                       COUNT(*) AS receipt_count
                FROM payment_receipts mv
                WHERE tenant_id = :tenant_id
                  AND occurred_at_utc >= :start_at AND occurred_at_utc < :end_at
                  {cash_scope}
                """
            ),
            params,
        )
        refunds = await self._session.execute(
            text(
                f"""
                SELECT COALESCE(SUM(amount_irr), 0) AS refund_total,
                       COUNT(*) AS refund_count
                FROM clinic_payment_refunds mv
                WHERE tenant_id = :tenant_id
                  AND occurred_at_utc >= :start_at AND occurred_at_utc < :end_at
                  {cash_scope}
                """
            ),
            params,
        )
        i = inv.mappings().one()
        r = receipts.mappings().one()
        rf = refunds.mappings().one()
        result = {
            "posted_invoices": int(i["posted_count"]),
            "draft_invoices": int(i["draft_count"]),
            "receipt_count": int(r["receipt_count"]),
            "receipt_total_irr": int(r["receipt_total"]),
            "refund_count": int(rf["refund_count"]),
            "refund_total_irr": int(rf["refund_total"]),
            "net_collected_irr": int(r["receipt_total"]) - int(rf["refund_total"]),
        }
        if include_method_breakdown:
            source, method, _ = await self.receipt_method_projection()
            rows = await self._session.execute(text(f"""
                SELECT {method} AS method, SUM(pr.amount_irr) AS amount_irr, COUNT(*) AS count
                FROM {source} pr WHERE pr.tenant_id=:tenant_id AND pr.occurred_at_utc>=:start_at AND pr.occurred_at_utc<:end_at
                {cash_scope.replace('mv.', 'pr.')}
                GROUP BY {method} ORDER BY {method}
            """), params)
            result["receipt_methods"] = [{"method":row["method"],"amount_irr":int(row["amount_irr"]),"count":int(row["count"])} for row in rows.mappings().all()]
        return result


def _finance_document_department_filter(department_ids: set[UUID] | None, params: dict) -> str:
    if department_ids is None:
        return ""
    params["department_ids"] = list(department_ids)
    return """
        AND i.department_id=ANY(:department_ids)
        AND NOT EXISTS (
            SELECT 1 FROM invoice_lines l WHERE l.tenant_id=i.tenant_id AND l.invoice_id=i.id
              AND l.line_status='ACTIVE' AND NOT (COALESCE(l.department_id,i.department_id)=ANY(:department_ids))
        )
    """
