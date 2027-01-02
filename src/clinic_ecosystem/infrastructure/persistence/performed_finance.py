"""Reconcile performed-service cohorts without repeating a charge for each practitioner."""

from sqlalchemy import text


async def performed_finance(session, *, tenant, start, end, staff, service, department, limit, offset):
    rows = (await session.execute(text("""
        WITH performed AS MATERIALIZED (
          SELECT p.id,p.appointment_id,p.service_id,p.department_id,p.occurred_at_utc
          FROM effective_service_records p
          WHERE p.tenant_id=:tenant AND p.record_kind='PERFORMED'
            AND p.occurred_at_utc>=:start AND p.occurred_at_utc<:end
            AND (CAST(:service AS uuid) IS NULL OR p.service_id=:service)
            AND (CAST(:department AS uuid) IS NULL OR p.department_id=:department)
        ), provider_ids AS (
          SELECT p.id AS record_id,t.staff_profile_id AS staff_id
          FROM performed p JOIN revenue_share_performed_terms t ON t.tenant_id=:tenant AND t.service_record_id=p.id
          UNION
          SELECT p.id,m.staff_profile_id
          FROM performed p JOIN service_record_practitioners o ON o.tenant_id=:tenant AND o.service_record_id=p.id
          JOIN staff_practitioner_resources m ON m.tenant_id=o.tenant_id AND m.id=o.practitioner_mapping_id
        ), providers AS (
          SELECT link.record_id,link.staff_id,concat_ws(' ',person.first_name,person.last_name) AS name
          FROM provider_ids link JOIN staff_profiles sp ON sp.tenant_id=:tenant AND sp.id=link.staff_id
          JOIN tenant_persons person ON person.tenant_id=sp.tenant_id AND person.id=sp.person_id
        ), page AS MATERIALIZED (
          SELECT p.*,coalesce(team.names,ARRAY[]::text[]) AS practitioners,count(*) OVER () AS total
          FROM performed p LEFT JOIN (
            SELECT record_id,array_agg(name ORDER BY name,staff_id) AS names,
              bool_or(staff_id=CAST(:staff AS uuid)) AS matches
            FROM providers GROUP BY record_id
          ) team ON team.record_id=p.id
          WHERE CAST(:staff AS uuid) IS NULL OR team.matches
          ORDER BY p.occurred_at_utc DESC,p.id DESC LIMIT :limit OFFSET :offset
        ), assigned AS MATERIALIZED (
          SELECT p.id AS performed_id,l.*,i.invoice_number
          FROM page p JOIN invoice_lines l ON l.tenant_id=:tenant
            AND (l.appointment_id=p.appointment_id OR l.service_record_id=p.id OR EXISTS (
              SELECT 1 FROM service_record_charge_links c
              WHERE c.tenant_id=:tenant AND c.service_record_id=p.id AND c.invoice_line_id=l.id
            ))
          JOIN invoice_documents i ON i.tenant_id=l.tenant_id AND i.id=l.invoice_id
          LEFT JOIN LATERAL (
            SELECT count(*) AS count,bool_or(c.service_record_id=p.id) AS matches
            FROM service_record_charge_links c WHERE c.tenant_id=:tenant AND c.invoice_line_id=l.id
          ) direct ON true
          WHERE i.status='POSTED' AND i.posted_at_utc<:end AND l.line_status='ACTIVE' AND l.line_kind='SERVICE'
            AND (l.service_record_id=p.id OR (l.service_record_id IS NULL AND (
              (direct.count=1 AND direct.matches) OR (direct.count=0 AND l.appointment_id=p.appointment_id)
            )))
        ), cash AS (
          SELECT x.invoice_line_id,
            coalesce(sum(x.amount_irr) FILTER (WHERE x.allocation_kind='APPLY'),0) AS applied,
            coalesce(sum(x.amount_irr) FILTER (WHERE x.allocation_kind='REVERSE'),0) AS reversed
          FROM receipt_allocations x JOIN assigned a ON a.id=x.invoice_line_id
          WHERE x.tenant_id=:tenant AND x.occurred_at_utc<:end GROUP BY x.invoice_line_id
        ), refunds AS (
          SELECT x.invoice_line_id,sum(x.amount_irr) AS amount
          FROM clinic_payment_refunds x JOIN assigned a ON a.id=x.invoice_line_id
          WHERE x.tenant_id=:tenant AND x.occurred_at_utc<:end GROUP BY x.invoice_line_id
        ), adjustments AS (
          SELECT x.invoice_line_id,sum(x.patient_delta_irr) AS amount
          FROM financial_adjustments x JOIN assigned a ON a.id=x.invoice_line_id
          WHERE x.tenant_id=:tenant AND x.occurred_at_utc<:end GROUP BY x.invoice_line_id
        ), terms AS (
          SELECT e.invoice_line_id,e.terms_id,e.contractual_irr,e.cumulative_irr,e.clinic_funded_irr,
            row_number() OVER (PARTITION BY e.terms_id ORDER BY e.position DESC) AS last_event,
            sum(greatest(e.delta_irr,0)) OVER (PARTITION BY e.terms_id) AS earned,
            sum(least(e.delta_irr,0)) OVER (PARTITION BY e.terms_id) AS adjusted
          FROM revenue_share_realization_events e JOIN assigned a ON a.id=e.invoice_line_id
          WHERE e.tenant_id=:tenant AND e.occurred_at_utc<:end
        ), shares AS (
          SELECT invoice_line_id,sum(contractual_irr) AS contractual,sum(cumulative_irr) AS net,
            sum(clinic_funded_irr) AS funded,sum(earned) AS earned,sum(adjusted) AS adjusted
          FROM terms WHERE last_event=1 GROUP BY invoice_line_id
        ), historical AS (
          SELECT h.invoice_line_id,sum(h.amount_irr+coalesce(x.delta,0)) AS net
          FROM revenue_share_allocations h JOIN assigned a ON a.id=h.invoice_line_id
          LEFT JOIN LATERAL (
            SELECT sum(delta_irr) AS delta FROM revenue_share_adjustments
            WHERE tenant_id=:tenant AND original_share_id=h.id AND occurred_at_utc<:end
          ) x ON true
          WHERE h.tenant_id=:tenant AND h.beneficiary_kind IN ('DOCTOR','SPECIALIST') AND h.created_at_utc<:end
          GROUP BY h.invoice_line_id
        ), billed AS (
          SELECT a.performed_id,count(*) AS invoice_lines,
            sum(a.gross_service_amount) AS gross,sum(a.discount_amount) AS discount,
            sum(a.subsidy_amount+a.rounding_reduction_amount) AS other_reduction,
            sum(a.rounding_surcharge_amount) AS surcharge,
            sum(a.basic_insurance_expected_share+a.supplementary_insurance_expected_share) AS insurance,
            sum(a.patient_payable_amount+coalesce(adjustments.amount,0)) AS payable,
            sum(coalesce(cash.applied,0)) AS applied,sum(coalesce(cash.reversed,0)) AS reversed,
            sum(coalesce(refunds.amount,0)) AS refunded,sum(coalesce(shares.contractual,0)) AS contractual,
            sum(coalesce(shares.earned,0)) AS earned,sum(coalesce(shares.adjusted,0)) AS adjusted,
            sum(coalesce(shares.net,0)) AS net,sum(coalesce(shares.funded,0)) AS funded,
            sum(coalesce(historical.net,0)) AS historical_net,
            bool_or(historical.invoice_line_id IS NOT NULL) AS has_historical,
            sum(greatest(coalesce(cash.applied,0)-coalesce(cash.reversed,0)-coalesce(shares.net,0),0)) AS remainder,
            jsonb_agg(jsonb_build_object('line_id',a.id,'invoice_id',a.invoice_id,'invoice_number',a.invoice_number,
              'unit_tariff_irr',a.unit_price_irr::text) ORDER BY a.line_no,a.id) AS sources
          FROM assigned a LEFT JOIN cash ON cash.invoice_line_id=a.id
          LEFT JOIN refunds ON refunds.invoice_line_id=a.id LEFT JOIN shares ON shares.invoice_line_id=a.id
          LEFT JOIN adjustments ON adjustments.invoice_line_id=a.id LEFT JOIN historical ON historical.invoice_line_id=a.id
          GROUP BY a.performed_id
        ), packaged AS (
          SELECT p.id AS performed_id,x.id AS use_id,i.id AS invoice_id,i.invoice_number,pkg.id AS package_id,
            u.value_irr,
            least(u.value_irr,greatest(collections.net-prior.amount,0)) AS covered,
            shares.contractual,shares.earned,shares.adjusted,shares.net
          FROM page p JOIN effective_package_uses x ON x.tenant_id=:tenant AND x.service_record_id=p.id
          JOIN treatment_package_units u ON u.tenant_id=x.tenant_id AND u.package_id=x.package_id AND u.ordinal=x.unit_ordinal
          JOIN treatment_package_agreements pkg ON pkg.tenant_id=x.tenant_id AND pkg.id=x.package_id
          JOIN invoice_documents i ON i.tenant_id=pkg.tenant_id AND i.id=pkg.invoice_id
          CROSS JOIN LATERAL (
            SELECT coalesce(sum(CASE WHEN a.allocation_kind='APPLY' THEN a.amount_irr ELSE -a.amount_irr END),0) AS net
            FROM receipt_allocations a WHERE a.tenant_id=x.tenant_id AND a.invoice_line_id=pkg.invoice_line_id
              AND a.occurred_at_utc<:end
          ) collections
          CROSS JOIN LATERAL (
            SELECT coalesce(sum(earlier_unit.value_irr),0) AS amount
            FROM effective_package_uses earlier JOIN treatment_package_units earlier_unit ON earlier_unit.tenant_id=earlier.tenant_id
              AND earlier_unit.package_id=earlier.package_id AND earlier_unit.ordinal=earlier.unit_ordinal
            JOIN effective_service_records r ON r.tenant_id=earlier.tenant_id AND r.id=earlier.service_record_id
            WHERE earlier.tenant_id=x.tenant_id AND earlier.package_id=x.package_id AND earlier.recorded_at_utc<:end
              AND (r.occurred_at_utc,r.id)<(p.occurred_at_utc,p.id)
          ) prior
          CROSS JOIN LATERAL (
            SELECT coalesce(sum(term.contract),0) AS contractual,coalesce(sum(term.earned),0) AS earned,
              coalesce(sum(term.adjusted),0) AS adjusted,coalesce(sum(term.net),0) AS net
            FROM (
              SELECT (array_agg(e.contractual_irr ORDER BY e.position DESC))[1] AS contract,
                (array_agg(e.cumulative_irr ORDER BY e.position DESC))[1] AS net,
                sum(greatest(e.delta_irr,0)) AS earned,sum(least(e.delta_irr,0)) AS adjusted
              FROM revenue_share_realization_events e WHERE e.tenant_id=x.tenant_id AND e.package_use_id=x.id
                AND e.occurred_at_utc<:end GROUP BY e.terms_id
            ) term
          ) shares
          WHERE x.recorded_at_utc<:end AND i.status='POSTED' AND i.posted_at_utc<:end
        )
        SELECT p.id,p.occurred_at_utc,p.practitioners,p.total,s.service_name,d.department_name,
          coalesce(b.invoice_lines,CASE WHEN pkg.use_id IS NOT NULL THEN 1 ELSE 0 END) AS invoice_lines,
          coalesce(b.sources,CASE WHEN pkg.use_id IS NOT NULL THEN jsonb_build_array(jsonb_build_object(
            'invoice_id',pkg.invoice_id,'invoice_number',pkg.invoice_number,'line_id',pkg.use_id,
            'unit_tariff_irr',pkg.value_irr::text,'package_id',pkg.package_id))
            ELSE '[]'::jsonb END) AS sources,
          pkg.covered::text AS package_unit_allocated_irr,
          coalesce(b.gross,pkg.value_irr)::text AS gross_irr,b.discount::text AS discount_irr,
          b.other_reduction::text AS other_reduction_irr,b.surcharge::text AS surcharge_irr,
          b.insurance::text AS insurance_irr,coalesce(b.payable,pkg.value_irr)::text AS payable_irr,
          b.applied::text AS applied_irr,b.reversed::text AS reversed_irr,b.refunded::text AS refunded_irr,
          coalesce(b.contractual,pkg.contractual)::text AS contractual_irr,
          coalesce(b.earned,pkg.earned)::text AS earned_irr,coalesce(b.adjusted,pkg.adjusted)::text AS adjusted_irr,
          coalesce(b.net,pkg.net)::text AS net_irr,b.funded::text AS funded_irr,
          b.historical_net::text AS historical_net_irr,
          CASE WHEN b.has_historical THEN NULL WHEN pkg.use_id IS NOT NULL THEN greatest(pkg.covered-pkg.net,0)::text
            ELSE b.remainder::text END AS remainder_irr
        FROM page p JOIN services s ON s.tenant_id=:tenant AND s.id=p.service_id
        LEFT JOIN departments d ON d.tenant_id=:tenant AND d.id=p.department_id
        LEFT JOIN billed b ON b.performed_id=p.id LEFT JOIN packaged pkg ON pkg.performed_id=p.id
        ORDER BY p.occurred_at_utc DESC,p.id DESC
    """), {"tenant":tenant,"start":start,"end":end,"staff":staff,"service":service,
           "department":department,"limit":limit,"offset":offset})).mappings().all()
    return [dict(row) for row in rows]
