"""Read-only performance projections over posted documents and recorded cash facts."""

from sqlalchemy import text

DIMENSIONS = {
    "service": ("l.service_id", "s.service_name", "LEFT JOIN services s ON s.tenant_id=l.tenant_id AND s.id=l.service_id"),
    "department": ("COALESCE(l.department_id,i.department_id)", "d.department_name",
                   "LEFT JOIN departments d ON d.tenant_id=l.tenant_id AND d.id=COALESCE(l.department_id,i.department_id)"),
    "practitioner": ("l.practitioner_mapping_id", "concat_ws(' ', p.first_name, p.last_name)",
                     """LEFT JOIN staff_practitioner_resources m ON m.tenant_id=l.tenant_id AND m.id=l.practitioner_mapping_id
                     LEFT JOIN staff_profiles sp ON sp.tenant_id=m.tenant_id AND sp.id=m.staff_profile_id
                     LEFT JOIN tenant_persons p ON p.tenant_id=sp.tenant_id AND p.id=sp.person_id"""),
}


async def finance_performance(session, finance, *, tenant, start, end, dimension):
    key, label, join = DIMENSIONS[dimension]
    params = {"tenant": tenant, "start": start, "end": end}
    rows = (await session.execute(text(f"""
        WITH lines AS (
            SELECT l.id, l.invoice_id, {key} AS group_id, NULLIF({label}, '') AS label,
                   l.gross_service_amount, l.discount_amount, l.patient_payable_amount,
                   l.basic_insurance_expected_share::numeric + l.supplementary_insurance_expected_share AS expected
            FROM invoice_lines l
            JOIN invoice_documents i ON i.tenant_id=l.tenant_id AND i.id=l.invoice_id
            {join}
            WHERE l.tenant_id=:tenant AND l.line_status='ACTIVE' AND i.status='POSTED'
              AND i.posted_at_utc>=:start AND i.posted_at_utc<:end
        ), adj AS (
            SELECT a.invoice_line_id, SUM(a.patient_delta_irr) AS delta
            FROM financial_adjustments a JOIN lines l ON l.id=a.invoice_line_id
            WHERE a.tenant_id=:tenant AND a.occurred_at_utc<:end GROUP BY 1
        ), allocations AS (
            SELECT a.invoice_line_id, SUM(CASE a.allocation_kind
                WHEN 'APPLY' THEN a.amount_irr WHEN 'REVERSE' THEN -a.amount_irr ELSE 0 END) AS net
            FROM receipt_allocations a JOIN lines l ON l.id=a.invoice_line_id
            WHERE a.tenant_id=:tenant AND a.occurred_at_utc<:end GROUP BY 1
        ), totals AS (
            SELECT l.group_id, l.label, SUM(l.gross_service_amount) AS gross,
                   SUM(l.discount_amount) AS discounts, SUM(l.expected) AS expected_insurance,
                   SUM(l.patient_payable_amount + COALESCE(adj.delta,0)) AS payable,
                   SUM(COALESCE(allocations.net,0)) AS allocated
            FROM lines l LEFT JOIN adj ON adj.invoice_line_id=l.id
            LEFT JOIN allocations ON allocations.invoice_line_id=l.id
            GROUP BY l.group_id, l.label, l.invoice_id
        )
        SELECT group_id, label, SUM(gross)::text AS gross_irr,
               SUM(discounts)::text AS discount_irr, SUM(expected_insurance)::text AS insurance_expected_irr,
               SUM(payable)::text AS patient_payable_irr, SUM(allocated)::text AS allocated_irr,
               SUM(GREATEST(0, payable-allocated))::text AS outstanding_irr
        FROM totals GROUP BY group_id,label ORDER BY SUM(gross) DESC, group_id, label
    """), params)).mappings().all()
    source, method, _ = await finance.receipt_method_projection()
    cash = (await session.execute(text(f"""
        WITH facts AS (
            SELECT pr.department_id, {method} AS method, pr.instrument_id, pr.amount_irr, false AS refund
            FROM {source} pr WHERE pr.tenant_id=:tenant AND pr.occurred_at_utc>=:start AND pr.occurred_at_utc<:end
            UNION ALL
            SELECT department_id, refund_method, instrument_id, amount_irr, true
            FROM clinic_payment_refunds WHERE tenant_id=:tenant AND occurred_at_utc>=:start AND occurred_at_utc<:end
        )
        SELECT d.department_name AS department, f.method, c.instrument_label AS instrument,
               COALESCE(SUM(f.amount_irr) FILTER (WHERE NOT f.refund),0)::text AS received_irr,
               COALESCE(SUM(f.amount_irr) FILTER (WHERE f.refund),0)::text AS refunded_irr
        FROM facts f LEFT JOIN departments d ON d.tenant_id=:tenant AND d.id=f.department_id
        LEFT JOIN clinic_payment_instruments c ON c.tenant_id=:tenant AND c.id=f.instrument_id
        GROUP BY f.department_id,d.department_name,f.method,f.instrument_id,c.instrument_label
        ORDER BY d.department_name,f.method,c.instrument_label,f.instrument_id
    """), params)).mappings().all()
    insurance = (await session.execute(text("""
        WITH received AS (
            SELECT expectation_id, SUM(CASE entry_kind WHEN 'REMITTANCE' THEN amount_irr ELSE -amount_irr END) AS net
            FROM insurer_settlement_entries WHERE tenant_id=:tenant AND occurred_at_utc<:end GROUP BY 1
        )
        SELECT c.insurer_name AS label, SUM(e.expected_amount_irr)::text AS expected_irr,
               SUM(COALESCE(r.net,0))::text AS settled_irr
        FROM invoice_insurer_expectations e
        JOIN clinic_insurers c ON c.tenant_id=e.tenant_id AND c.id=e.insurer_id
        JOIN invoice_documents i ON i.tenant_id=e.tenant_id AND i.id=e.invoice_id
        JOIN invoice_lines l ON l.tenant_id=e.tenant_id AND l.id=e.invoice_line_id AND l.line_status='ACTIVE'
        LEFT JOIN received r ON r.expectation_id=e.id
        WHERE e.tenant_id=:tenant AND i.status='POSTED' AND i.posted_at_utc>=:start AND i.posted_at_utc<:end
        GROUP BY c.id,c.insurer_name ORDER BY c.insurer_name,c.id
    """), params)).mappings().all()
    referrers = (await session.execute(text("""
        WITH adjustments AS (
            SELECT original_share_id, SUM(delta_irr) AS delta FROM revenue_share_adjustments
            WHERE tenant_id=:tenant AND occurred_at_utc<:end GROUP BY 1
        )
        SELECT concat_ws(' ', p.first_name,p.last_name) AS label, SUM(a.amount_irr)::text AS initial_irr,
            SUM(a.amount_irr+COALESCE(x.delta,0))::text AS net_irr
        FROM revenue_share_allocations a
        JOIN clinic_service_referrers r ON r.tenant_id=a.tenant_id AND r.id=a.referrer_id
        JOIN tenant_persons p ON p.tenant_id=r.tenant_id AND p.id=r.person_id
        JOIN invoice_documents i ON i.tenant_id=a.tenant_id AND i.id=a.invoice_id
        JOIN invoice_lines l ON l.tenant_id=a.tenant_id AND l.id=a.invoice_line_id AND l.line_status='ACTIVE'
        LEFT JOIN adjustments x ON x.original_share_id=a.id
        WHERE a.tenant_id=:tenant AND a.beneficiary_kind='REFERRER' AND i.status='POSTED'
            AND i.posted_at_utc>=:start AND i.posted_at_utc<:end
        GROUP BY r.id,p.first_name,p.last_name ORDER BY p.last_name,p.first_name,r.id
    """), params)).mappings().all()
    return {"items": [dict(row) for row in rows], "cash": [dict(row) for row in cash],
            "insurance": [dict(row) for row in insurance], "referrers": [dict(row) for row in referrers]}
