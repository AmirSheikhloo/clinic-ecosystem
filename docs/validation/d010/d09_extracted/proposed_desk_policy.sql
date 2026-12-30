-- Disposable preview extension only. No policy row means the independent staff queue.
CREATE TABLE IF NOT EXISTS public.desk_service_policy (
 tenant_id uuid NOT NULL, service_id uuid NOT NULL, version int NOT NULL CHECK(version>0),
 mode text NOT NULL CHECK(mode IN ('FREE','SHARED','SEPARATE')),
 capacity int NOT NULL CHECK(capacity BETWEEN 1 AND 1000),
 online_capacity int NOT NULL CHECK(online_capacity BETWEEN 1 AND 1000),
 first_minute int NOT NULL CHECK(first_minute BETWEEN 0 AND 1439),
 last_minute int NOT NULL CHECK(last_minute BETWEEN 1 AND 1440 AND last_minute>first_minute),
 course_defaults jsonb NOT NULL CHECK(jsonb_typeof(course_defaults)='object'),
 PRIMARY KEY(tenant_id,service_id),
 FOREIGN KEY(tenant_id,service_id) REFERENCES public.services(tenant_id,id)
);
ALTER TABLE public.desk_service_policy ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.desk_service_policy FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.desk_service_policy FROM PUBLIC, db_app_runtime;
GRANT SELECT,INSERT,UPDATE ON public.desk_service_policy TO db_app_runtime;
DROP POLICY IF EXISTS desk_tenant ON public.desk_service_policy;
CREATE POLICY desk_tenant ON public.desk_service_policy TO db_app_runtime
 USING (tenant_id=NULLIF(current_setting('app.current_tenant_id',true),'')::uuid)
 WITH CHECK (tenant_id=NULLIF(current_setting('app.current_tenant_id',true),'')::uuid);
DROP POLICY IF EXISTS desk_migration ON public.desk_service_policy;
CREATE POLICY desk_migration ON public.desk_service_policy TO db_migrator USING(true) WITH CHECK(true);

-- All three channels, reschedules and restorations use the same row lock.
-- Keep the original online resource exclusion independently of this service cap.
CREATE OR REPLACE FUNCTION public.desk_capacity_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE
 p public.desk_service_policy%ROWTYPE;
 tm timestamp;
 mm integer;
 duration integer;
 used integer;
BEGIN
 IF NEW.status NOT IN ('PENDING_PAYMENT_HOLD','CONFIRMED','CHECKED_IN') THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' AND OLD.status IN ('PENDING_PAYMENT_HOLD','CONFIRMED','CHECKED_IN')
    AND (OLD.scheduled_start_at_utc,OLD.scheduled_end_at_utc,OLD.service_id,OLD.capacity_pool)
      = (NEW.scheduled_start_at_utc,NEW.scheduled_end_at_utc,NEW.service_id,NEW.capacity_pool) THEN
    RETURN NEW;
 END IF;
 SELECT * INTO p FROM public.desk_service_policy WHERE tenant_id=NEW.tenant_id AND service_id=NEW.service_id FOR UPDATE;
 IF NOT FOUND OR p.mode='FREE' THEN RETURN NEW; END IF;
 SELECT default_duration_minutes INTO duration FROM public.services WHERE tenant_id=NEW.tenant_id AND id=NEW.service_id;
 tm := NEW.scheduled_start_at_utc AT TIME ZONE 'Asia/Tehran';
 mm := extract(hour FROM tm)::int*60 + extract(minute FROM tm)::int;
 IF duration IS NULL OR duration<=0 OR extract(second FROM tm)<>0 OR mm<p.first_minute OR mm+duration>p.last_minute
    OR mod(mm-p.first_minute,duration)<>0 OR NEW.scheduled_end_at_utc<>NEW.scheduled_start_at_utc+make_interval(mins=>duration)
 THEN RAISE EXCEPTION 'Invalid slot' USING ERRCODE='CE401'; END IF;
 SELECT count(*) INTO used FROM public.appointments a WHERE a.tenant_id=NEW.tenant_id AND a.service_id=NEW.service_id
   AND a.id<>NEW.id AND a.status IN ('PENDING_PAYMENT_HOLD','CONFIRMED','CHECKED_IN')
   AND (p.mode='SHARED' OR a.capacity_pool=NEW.capacity_pool)
   AND a.scheduled_start_at_utc<NEW.scheduled_end_at_utc AND a.scheduled_end_at_utc>NEW.scheduled_start_at_utc;
 IF used >= (CASE WHEN p.mode='SEPARATE' AND NEW.capacity_pool='ONLINE' THEN p.online_capacity ELSE p.capacity END)
 THEN RAISE EXCEPTION 'No capacity' USING ERRCODE='CE401'; END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS desk_capacity_limit ON public.appointments;
CREATE TRIGGER desk_capacity_limit BEFORE INSERT OR UPDATE OF scheduled_start_at_utc,scheduled_end_at_utc,status,service_id,capacity_pool
 ON public.appointments FOR EACH ROW EXECUTE FUNCTION public.desk_capacity_guard();

ALTER TABLE public.treatment_courses ADD COLUMN IF NOT EXISTS desk_terms jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE public.treatment_courses ADD COLUMN IF NOT EXISTS display_number bigint;
ALTER TABLE public.treatment_courses ADD COLUMN IF NOT EXISTS valid_through date;
ALTER TABLE public.treatment_courses ADD COLUMN IF NOT EXISTS fixed_anchor date;
ALTER TABLE public.treatment_course_sessions ADD COLUMN IF NOT EXISTS forfeited boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX IF NOT EXISTS desk_session_appointment_uq ON public.treatment_course_sessions(tenant_id,appointment_id)
 WHERE appointment_id IS NOT NULL AND status IN ('BOOKED','COMPLETED');
CREATE UNIQUE INDEX IF NOT EXISTS desk_course_number_uq ON public.treatment_courses(tenant_id,display_number);
CREATE OR REPLACE FUNCTION public.desk_course_number() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('course-number:'||NEW.tenant_id::text,0));
 SELECT coalesce(max(display_number),0)+1 INTO NEW.display_number FROM public.treatment_courses WHERE tenant_id=NEW.tenant_id;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS desk_number ON public.treatment_courses;
CREATE TRIGGER desk_number BEFORE INSERT ON public.treatment_courses FOR EACH ROW EXECUTE FUNCTION public.desk_course_number();
WITH numbers AS (
 SELECT id,tenant_id, row_number() OVER (PARTITION BY tenant_id ORDER BY created_at_utc,id) AS num
 FROM public.treatment_courses WHERE display_number IS NULL
) UPDATE public.treatment_courses c SET display_number=n.num FROM numbers n WHERE n.tenant_id=c.tenant_id AND n.id=c.id;
-- The partial active-slot constraint remains in force. Allow repeated cancelled visits to the same slot.
DROP INDEX IF EXISTS public.course_session_status_current_uq;
CREATE UNIQUE INDEX course_session_status_current_uq ON public.treatment_course_sessions(tenant_id,course_id,session_no,status)
 WHERE exceptional_review_id IS NULL AND status NOT IN ('VOIDED','SUPERSEDED');

-- Explicit tenant isolation on course parent and reservation history, including direct SQL reads.
DO $$
DECLARE relation text;
BEGIN
 FOREACH relation IN ARRAY ARRAY['treatment_courses','treatment_course_sessions',
     'notification_outbox_synthetic','synthetic_notification_deliveries','patient_notification_preferences',
     'treatment_recall_schedules','treatment_reminder_policy_snapshots'] LOOP
  EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',relation);
  EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY',relation);
  EXECUTE format('DROP POLICY IF EXISTS desk_tenant ON public.%I',relation);
  EXECUTE format('CREATE POLICY desk_tenant ON public.%I TO db_app_runtime
    USING (tenant_id=NULLIF(current_setting(''app.current_tenant_id'',true),'''')::uuid)
    WITH CHECK (tenant_id=NULLIF(current_setting(''app.current_tenant_id'',true),'''')::uuid)',relation);
  EXECUTE format('DROP POLICY IF EXISTS desk_migration ON public.%I',relation);
  EXECUTE format('CREATE POLICY desk_migration ON public.%I TO db_migrator USING(true) WITH CHECK(true)',relation);
 END LOOP;
END $$;

-- A capped service cannot double-assign a physical resource. A FREE queue
-- remains independent of other FREE queues under the existing PO contract.
CREATE OR REPLACE FUNCTION public.desk_physical_resource_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE
 kind text;
 capped boolean;
BEGIN
 IF NEW.allocation_status NOT IN ('PENDING_PAYMENT_HOLD','CONFIRMED','CHECKED_IN') THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' AND OLD.allocation_status IN ('PENDING_PAYMENT_HOLD','CONFIRMED','CHECKED_IN')
    AND OLD.time_slot=NEW.time_slot AND OLD.resource_id=NEW.resource_id THEN RETURN NEW; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.desk_service_policy WHERE tenant_id=NEW.tenant_id AND mode<>'FREE')
 THEN RETURN NEW; END IF;
 SELECT resource_type INTO kind FROM public.bookable_resources
 WHERE tenant_id=NEW.tenant_id AND id=NEW.resource_id FOR UPDATE;
 IF kind='PRACTITIONER' THEN RETURN NEW; END IF;
 SELECT EXISTS(SELECT 1 FROM public.appointments a JOIN public.desk_service_policy p
    ON p.tenant_id=a.tenant_id AND p.service_id=a.service_id
    WHERE a.tenant_id=NEW.tenant_id AND a.id=NEW.appointment_id AND p.mode<>'FREE') INTO capped;
 IF EXISTS (
    SELECT 1 FROM public.appointment_resource_allocations r
    JOIN public.appointments a ON a.tenant_id=r.tenant_id AND a.id=r.appointment_id
    LEFT JOIN public.desk_service_policy p ON p.tenant_id=a.tenant_id AND p.service_id=a.service_id
    WHERE r.tenant_id=NEW.tenant_id AND r.resource_id=NEW.resource_id AND r.appointment_id<>NEW.appointment_id
      AND r.time_slot && NEW.time_slot AND r.allocation_status IN ('PENDING_PAYMENT_HOLD','CONFIRMED','CHECKED_IN')
      AND (capped OR p.mode<>'FREE')
 ) THEN RAISE EXCEPTION 'Physical resource unavailable' USING ERRCODE='CE401'; END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS desk_physical_resource_limit ON public.appointment_resource_allocations;
CREATE TRIGGER desk_physical_resource_limit BEFORE INSERT OR UPDATE OF time_slot,resource_id,allocation_status
 ON public.appointment_resource_allocations FOR EACH ROW EXECUTE FUNCTION public.desk_physical_resource_guard();
