"""Use previously verified receipts through the existing allocation ledger."""

from sqlalchemy import text

from clinic_ecosystem.application.shared.errors import Conflict, Forbidden, ValidationFailed
from clinic_ecosystem.shared_kernel.uuid7 import new_uuid7


_CREDITS = """
    SELECT r.id,r.receipt_number,r.department_id,r.occurred_at_utc,
      r.amount_irr - COALESCE(a.allocated,0) - COALESCE(f.refunded,0) AS available
    FROM payment_receipts r LEFT JOIN receipt_beneficiary_attributions attributed
      ON attributed.tenant_id=r.tenant_id AND attributed.receipt_id=r.id
    LEFT JOIN LATERAL (
      SELECT SUM(CASE allocation_kind WHEN 'APPLY' THEN amount_irr ELSE -amount_irr END) AS allocated
      FROM receipt_allocations WHERE tenant_id=r.tenant_id AND receipt_id=r.id
    ) a ON true
    LEFT JOIN LATERAL (
      SELECT SUM(amount_irr) AS refunded FROM clinic_payment_refunds
      WHERE tenant_id=r.tenant_id AND original_receipt_id=r.id
    ) f ON true
    WHERE r.tenant_id=:tenant AND r.verified_at_utc IS NOT NULL
      AND COALESCE(r.credit_beneficiary_patient_id,attributed.beneficiary_patient_id)=:patient
"""


async def invoice_credit_sources(session, *, tenant, patient, departments, offset):
    rows = (await session.execute(text(f"""
        SELECT id,receipt_number,department_id,occurred_at_utc,available::text AS available_irr
        FROM ({_CREDITS}) sources WHERE available>0
          AND (:unrestricted OR department_id=ANY(CAST(:departments AS uuid[])))
        ORDER BY occurred_at_utc,id LIMIT 26 OFFSET :offset
    """), {"tenant":tenant,"patient":patient,"unrestricted":departments is None,
           "departments":list(departments or ()),"offset":offset})).mappings().all()
    return {"items":[dict(row) for row in rows[:25]],"has_more":len(rows)>25}


async def require_credit_source_scope(session, *, tenant, patient, receipt, departments):
    # Replays still need access to the source receipt even when all credit was consumed.
    accessible = await session.scalar(text(f"""
        SELECT EXISTS (SELECT 1 FROM ({_CREDITS} AND r.id=:receipt) sources
        WHERE :unrestricted OR department_id=ANY(CAST(:departments AS uuid[])))
    """), {"tenant":tenant,"patient":patient,"receipt":receipt,"unrestricted":departments is None,
           "departments":list(departments or ())})
    if not accessible:
        raise Forbidden("Credit source is outside the permitted scope", code="permission_denied")


async def apply_existing_credit(session, *, tenant, invoice, line, patient, receipt, departments, amount, actor, now):
    params = {"tenant":tenant,"invoice":invoice,"line":line,"patient":patient,"receipt":receipt,
              "unrestricted":departments is None,"departments":list(departments or ())}
    # Match the order of the normal allocation triggers: service, document, receipt.
    await session.execute(text("""
        SELECT a.id FROM invoice_lines l LEFT JOIN service_records s
          ON s.tenant_id=l.tenant_id AND s.id=l.service_record_id
        JOIN appointments a ON a.tenant_id=l.tenant_id AND a.id=COALESCE(l.appointment_id,s.appointment_id)
        WHERE l.tenant_id=:tenant AND l.invoice_id=:invoice AND l.id=:line FOR UPDATE OF a
    """), params)
    await session.execute(text("""
        SELECT id FROM invoice_documents WHERE tenant_id=:tenant AND id=:invoice FOR UPDATE
    """), params)
    guard = await session.scalar(text("""
        SELECT receipt_id FROM ledger_receipt_guards WHERE tenant_id=:tenant AND receipt_id=:receipt FOR UPDATE
    """), params)
    if guard is None:
        raise ValidationFailed("Verified credit is unavailable", code="patient_credit_unavailable")
    available = await session.scalar(text(f"""
        SELECT available FROM ({_CREDITS} AND r.id=:receipt) sources
        WHERE :unrestricted OR department_id=ANY(CAST(:departments AS uuid[]))
    """), params)
    if available is None or amount>available:
        raise Conflict("Credit amount is no longer available", code="patient_credit_unavailable")
    outstanding = await session.scalar(text("""
        SELECT l.patient_payable_amount::numeric + COALESCE((
          SELECT SUM(patient_delta_irr) FROM financial_adjustments
          WHERE tenant_id=l.tenant_id AND invoice_line_id=l.id
        ),0) - COALESCE((
          SELECT SUM(CASE allocation_kind WHEN 'APPLY' THEN amount_irr ELSE -amount_irr END)
          FROM receipt_allocations WHERE tenant_id=l.tenant_id AND invoice_line_id=l.id
        ),0)
        FROM invoice_lines l JOIN invoice_documents i ON i.tenant_id=l.tenant_id AND i.id=l.invoice_id
        WHERE l.tenant_id=:tenant AND l.invoice_id=:invoice AND l.id=:line
          AND i.status='POSTED' AND l.line_status='ACTIVE'
    """), params)
    if outstanding is None or amount>outstanding:
        raise Conflict("Credit exceeds the active line's remaining amount", code="credit_exceeds_outstanding")
    allocation_id = new_uuid7()
    await session.execute(text("""
        INSERT INTO receipt_allocations (
          id,tenant_id,receipt_id,invoice_id,invoice_line_id,allocation_kind,amount_irr,
          operator_user_id,correlation_id,reason_code,occurred_at_utc,created_at_utc
        ) VALUES (
          :id,:tenant,:receipt,:invoice,:line,'APPLY',:amount,:actor,:id,'PATIENT_CREDIT',:now,:now
        )
    """), {**params,"id":allocation_id,"amount":amount,"actor":actor,"now":now})
    return allocation_id
