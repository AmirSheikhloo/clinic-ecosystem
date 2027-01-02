-- Both helpers use integer arithmetic. The order in the input arrays is part of the contract.
CREATE OR REPLACE FUNCTION public.ops_allocate_frozen_pool(p_total bigint,p_targets bigint[])
RETURNS bigint[] LANGUAGE plpgsql IMMUTABLE STRICT SECURITY INVOKER
SET search_path=pg_catalog,public AS $$
DECLARE
  n integer := cardinality(p_targets);
  half integer;
  target numeric;
  left_target numeric;
  left_amount bigint;
BEGIN
  IF n=0 OR array_ndims(p_targets)<>1 OR array_lower(p_targets,1)<>1 OR p_total<0
      OR EXISTS (SELECT 1 FROM unnest(p_targets) x WHERE x IS NULL OR x<0) THEN
    RAISE EXCEPTION USING ERRCODE='CE301', MESSAGE='Invalid frozen share distribution';
  END IF;
  SELECT sum(x) INTO target FROM unnest(p_targets) x;
  IF p_total>target THEN
    RAISE EXCEPTION USING ERRCODE='CE301', MESSAGE='Recognized pool exceeds frozen distribution';
  END IF;
  IF p_total=0 THEN RETURN array_fill(0::bigint,ARRAY[n]); END IF;
  IF n=1 THEN RETURN ARRAY[p_total]; END IF;
  half := n/2;
  SELECT sum(x) INTO left_target FROM unnest(p_targets[1:half]) x;
  left_amount := div(p_total::numeric*left_target,target)::bigint;
  RETURN public.ops_allocate_frozen_pool(left_amount,p_targets[1:half])
      || public.ops_allocate_frozen_pool(p_total-left_amount,p_targets[half+1:n]);
END $$;

CREATE OR REPLACE FUNCTION public.ops_freeze_weighted_pool(p_total bigint,p_weights bigint[])
RETURNS bigint[] LANGUAGE plpgsql IMMUTABLE STRICT SECURITY INVOKER
SET search_path=pg_catalog,public AS $$
DECLARE result bigint[];
BEGIN
  IF cardinality(p_weights)=0 OR array_ndims(p_weights)<>1 OR array_lower(p_weights,1)<>1 OR p_total<0
      OR EXISTS (SELECT 1 FROM unnest(p_weights) w WHERE w IS NULL OR w<=0) THEN
    RAISE EXCEPTION USING ERRCODE='CE301', MESSAGE='Invalid shared service weights';
  END IF;
  WITH weights AS (
    SELECT ordinal,p_total::numeric*w AS numerator,sum(w) OVER () AS denominator
    FROM unnest(p_weights) WITH ORDINALITY AS input(w,ordinal)
  ), parts AS (
    SELECT ordinal,div(numerator,denominator) AS whole,mod(numerator,denominator) AS remainder FROM weights
  )
  SELECT array_agg((whole + CASE WHEN rank<=p_total-total_whole THEN 1 ELSE 0 END)::bigint ORDER BY ordinal)
  INTO result FROM (
    SELECT *,row_number() OVER (ORDER BY remainder DESC,ordinal) AS rank,sum(whole) OVER () AS total_whole
    FROM parts
  ) positions;
  RETURN result;
END $$;

REVOKE ALL ON FUNCTION public.ops_allocate_frozen_pool(bigint,bigint[]),
  public.ops_freeze_weighted_pool(bigint,bigint[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ops_allocate_frozen_pool(bigint,bigint[]),
  public.ops_freeze_weighted_pool(bigint,bigint[]) TO db_app_runtime;
