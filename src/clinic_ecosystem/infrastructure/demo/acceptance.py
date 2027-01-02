"""Small, deterministic fixtures for the disposable Product Owner preview."""

from __future__ import annotations

from dataclasses import replace
from datetime import datetime, timedelta
from uuid import UUID

from clinic_ecosystem.infrastructure.demo.builders_appointments import (
    TEHRAN,
    AppointmentBundle,
    AppointmentRow,
    tehran_day_window,
)
from clinic_ecosystem.infrastructure.demo.builders_catalog import (
    CatalogBundle,
    RequirementRow,
    ResourceRow,
    ServiceRow,
)
from clinic_ecosystem.infrastructure.demo.builders_people import PeopleBundle, build_staff
from clinic_ecosystem.infrastructure.demo.ids import demo_uuid
from clinic_ecosystem.infrastructure.demo.profiles import DemoTargets

PAST_DAYS = 60
FUTURE_DAYS = 45
LIST_PAGE_SIZE = 25
DAILY_APPOINTMENTS = 2 * LIST_PAGE_SIZE

DEPARTMENTS = (
    ("REHAB", "توان‌بخشی", "فیزیوتراپی"),
    ("HEART", "قلب و عروق", "متخصص قلب و عروق"),
    ("NURSING", "خدمات پرستاری", "پرستار"),
    ("NUTRITION", "تغذیه", "متخصص تغذیه"),
    ("COUNSEL", "مشاوره", "روان‌شناس"),
)
SERVICES = (
    ("MOVEMENT", "تمرین‌درمانی", 30, 400_000),
    ("MANUAL", "ماساژ و درمان دستی", 45, 600_000),
    ("TENS", "تحریک الکتریکی عضلات", 30, 500_000),
    ("POSTURE", "ارزیابی وضعیت بدنی", 20, 350_000),
    ("HEART-CONSULT", "ویزیت قلب و عروق", 30, 650_000),
    ("PRESSURE", "ارزیابی فشار خون", 15, 180_000),
    ("ECG-DEMO", "نوار قلب", 25, 300_000),
    ("HEART-FOLLOW", "پیگیری قلب و عروق", 20, 400_000),
    ("DRESSING", "تعویض پانسمان", 20, 260_000),
    ("INJECTION", "تزریق عضلانی", 15, 180_000),
    ("WOUND-CARE", "بررسی زخم", 30, 340_000),
    ("SUTURE-FOLLOW", "کشیدن بخیه", 15, 200_000),
    ("NUTRITION-FIRST", "ارزیابی تغذیه", 45, 480_000),
    ("NUTRITION-FOLLOW", "پیگیری تغذیه", 25, 310_000),
    ("BODY-COMPOSITION", "ارزیابی ترکیب بدن", 30, 380_000),
    ("SPORT-NUTRITION", "مشاوره تغذیه ورزشی", 40, 440_000),
    ("COUNSEL-FIRST", "مشاوره فردی", 50, 550_000),
    ("COUNSEL-FOLLOW", "پیگیری مشاوره", 40, 440_000),
    ("SLEEP", "مشاوره خواب", 35, 390_000),
    ("STRESS", "مدیریت استرس", 45, 510_000),
)
ROOMS = ("سالن تمرین", "اتاق درمان دستی", "اتاق نوار قلب", "اتاق معاینه", "اتاق پانسمان")
DEVICES = ("دستگاه تحریک عضلات غرب", "دستگاه تحریک عضلات شرق", "نوار قلب غرب", "نوار قلب شرق")
# A specific device is required for these services in the acceptance clinic.
# Keep seeded appointments consistent with the same requirements.
DEVICE_BY_SERVICE = {2: 0, 6: 2}
ADMIN_LOGINS = ("desk.rehab", "desk.multi", "cashier", "stock", "clinician")
STAFF_NAMES = (
    ("شادی", "کاشانی"), ("امین", "واعظی"), ("رها", "خالقی"), ("نوید", "رفیعی"),
    ("شبنم", "جلالی"), ("بهزاد", "سلیمی"), ("یاسمن", "حبیبی"), ("روشنک", "نیک‌خواه"),
    ("سپهر", "بهشتی"), ("مهناز", "پاکزاد"), ("مهدیه", "داوری"), ("آناهیتا", "دریایی"),
    ("سمیه", "فرهمند"), ("پیمان", "یوسفی"), ("مهسا", "طاهری"), ("آرش", "باقری"),
)

ITEMS = (
    "ژل رسانای فیزیوتراپی", "گاز استریل", "چسب پانسمان", "دستکش معاینه",
    "سرنگ یک‌بارمصرف", "پد الکلی", "محلول شست‌وشو", "باند کشی",
    "روکش تخت معاینه", "الکترود نوار قلب", "سوزن تزریق", "پنبه استریل",
    "ماسک جراحی", "لیوان بادکش", "روغن ماساژ تک‌نفره", "حوله کاغذی",
)
# Index in the finance seeder, workday rank before today, wave, practitioner.
FINANCE_CASES = (
    (0, 1, 0, 0),  # Discounted, unpaid
    (1, 1, 0, 1),  # Partial card payment
    (2, 1, 0, 2),  # Partial cash payment, no commission
    (3, 10, 0, 0), # Historical rate, paid
    (4, 1, 1, 0),  # New percentage, discount affects share
    (5, 1, 1, 1),  # Fixed amount, clinic-funded discount
    (6, 1, 1, 2),  # Paid with no commission
    (7, 1, 2, 0),  # Partial refund on fully collected invoice
    (15, 2, 2, 1), # Clinic bears the full discount
    (16, 2, 3, 0), # Full discount affects the practitioner
)
WORK_STARTS = (8, 9, 8, 9, 8, 9, 8, 9, 9, 10)


def acceptance_agreement_cases(appointments: list[AppointmentRow], now: datetime) -> tuple[AppointmentRow, AppointmentRow, AppointmentRow]:
    today = now.astimezone(TEHRAN).date()
    past = (appointment for appointment in appointments
            if appointment.case_key is None and appointment.status == "COMPLETED"
            and appointment.start_utc.astimezone(TEHRAN).date() < today)
    missing_evidence, preserved_price = next(past), next(past)
    future_confirmation = next(appointment for appointment in appointments
                               if appointment.case_key is None and appointment.status == "CONFIRMED"
                               and appointment.start_utc.astimezone(TEHRAN).date() > today)
    return missing_evidence, preserved_price, future_confirmation


def acceptance_online_finance_cases(appointments: list[AppointmentRow], now: datetime) -> dict[str, AppointmentRow]:
    """Reuse four online bookings created today for the standalone finance journeys."""
    today = now.astimezone(TEHRAN).date()
    future_exercise = acceptance_agreement_cases(appointments, now)[2].id
    online = [row for row in appointments if row.status == "CONFIRMED"
              and row.booking_channel in {"ONLINE_WEB", "ONLINE_BOT"}]
    # Keep the four examples in the dashboard's default unreviewed list as well.
    reviewed = {row.id for row in online[:max(1, min(len(online) // 4, 40))]}
    eligible = sorted(
        (row for row in online if row.case_key is None and row.id != future_exercise and row.id not in reviewed
         and row.created_at.astimezone(TEHRAN).date() == today
         and row.start_utc.astimezone(TEHRAN).date() > today),
        key=lambda row: (row.start_utc, row.id),
    )
    web = iter(row for row in eligible if row.booking_channel == "ONLINE_WEB")
    bot = iter(row for row in eligible if row.booking_channel == "ONLINE_BOT")
    return {
        "FIN-ONLINE-DRAFT": next(web),
        "FIN-ONLINE-UNPAID": next(bot),
        "FIN-ONLINE-PARTIAL": next(web),
        "FIN-ONLINE-PAID": next(bot),
    }


def department_id(seed: int, index: int) -> UUID:
    return demo_uuid(seed, "acceptance_department", index)


def build_acceptance_catalog(targets: DemoTargets) -> CatalogBundle:
    seed = targets.seed
    services = [
        ServiceRow(demo_uuid(seed, "service", i), code, name, duration, price)
        for i, (code, name, duration, price) in enumerate(SERVICES)
    ]
    rooms = [ResourceRow(demo_uuid(seed, "room", i), "ROOM", name) for i, name in enumerate(ROOMS)]
    devices = [ResourceRow(demo_uuid(seed, "device", i), "DEVICE", name) for i, name in enumerate(DEVICES)]
    requirements = []
    for i, service in enumerate(services):
        required = ["PRACTITIONER"]
        if i // 4 < 3:
            required.append("ROOM")
        if i in DEVICE_BY_SERVICE:
            required.append("DEVICE")
        for kind in required:
            requirements.append(RequirementRow(
                demo_uuid(seed, f"requirement_{kind}", i), service.id, kind.lower(), kind,
                devices[DEVICE_BY_SERVICE[i]].id if kind == "DEVICE" else None,
            ))
    return CatalogBundle(services, rooms, requirements, devices)


def build_acceptance_staff(targets: DemoTargets) -> PeopleBundle:
    base = build_staff(replace(targets, receptionist_logins=0))
    for i, staff in enumerate(base.staff):
        first, last = STAFF_NAMES[i]
        base.persons[i].first_name, base.persons[i].last_name = first, last
        if i < 11:
            staff.resource_name = f"{first} {last}"
            staff.job_title = DEPARTMENTS[min(i // 2, 4)][2]
            staff.is_active = i != 10
            if i in (0, 1):
                staff.with_login = True
                staff.login_identifier = ADMIN_LOGINS[4] if i == 0 else "clinician.peer"
            continue
        staff.staff_kind = "RECEPTIONIST" if i < 13 else "ADMIN"
        staff.resource_id = None
        staff.resource_name = None
        staff.medical_council_code = None
        staff.job_title = ("منشی توان‌بخشی", "منشی بخش‌های بالینی", "مسئول صندوق", "مسئول انبار", "کارشناس پذیرش")[i - 11]
        staff.with_login = i < 15
        staff.login_identifier = ADMIN_LOGINS[i - 11] if staff.with_login else None
    return base


def build_acceptance_appointments(
    targets: DemoTargets,
    people: PeopleBundle,
    staff: PeopleBundle,
    catalog: CatalogBundle,
    receptionist: UUID,
    now: datetime,
) -> AppointmentBundle:
    today = now.astimezone(TEHRAN).date()
    active = [p for p in people.patients if p.is_active]
    # Keep several simple profiles out of the daily schedule for intake exercises.
    routine = active[:-6]
    finance_patients = active[-6:-3]
    patients = routine[3:]
    horizon = today + timedelta(days=FUTURE_DAYS)
    if horizon.weekday() == 4:
        horizon += timedelta(days=1)
    days = [
        today + timedelta(days=offset)
        for offset in range(-PAST_DAYS, (horizon - today).days + 1)
        if offset == 0 or (today + timedelta(days=offset)).weekday() != 4
    ]
    next_working_day = next(day for day in days if day > today)
    past = [day for day in days if day < today]
    finance_slots = {(past[-rank], wave, provider): index for index, rank, wave, provider in FINANCE_CASES}
    bundle = AppointmentBundle()
    for day_index, day in enumerate(days):
        used_by_start: dict[datetime, set[UUID]] = {}
        for wave in range(DAILY_APPOINTMENTS // 10):
            for provider in range(10):
                case = finance_slots.get((day, wave, provider))
                specialty = provider // 2
                service_index = specialty * 4 + (day_index + wave + provider) % 4
                patient = patients[(day_index * 11 + wave * 10 + provider) % len(patients)]
                start_hour = WORK_STARTS[provider] + wave * 2
                if case is not None:
                    service_index = specialty * 4
                    patient = finance_patients[provider]
                stock_slot = day == today and (wave, provider) == (0, 0)
                if stock_slot:
                    service_index = 2
                course_slot = day == next_working_day and (wave, provider) == (0, 1)
                shared_slot = day == next_working_day and (wave, provider) == (1, 0)
                legacy_share_slot = day == past[-8] and (wave, provider) == (2, 4)
                funding_slot = day == past[-1] and (wave, provider) == (3, 1)
                if course_slot:
                    patient = finance_patients[0]
                    service_index = 0
                if shared_slot or funding_slot:
                    service_index = 0
                service = catalog.services[service_index]
                start, end = tehran_day_window(day, start_hour, 0, service.duration_minutes)
                at_start = used_by_start.setdefault(start, set())
                while patient.id in at_start:
                    patient = patients[(patients.index(patient) + 1) % len(patients)]
                at_start.add(patient.id)
                # Equivalent bookings stay non-overlapping across practitioners, rooms and devices.
                note = None
                if case is not None:
                    note = "پیگیری جلسه و ثبت گردش مالی"
                elif day >= today and (wave, provider) == (4, 9):
                    note = "بیمار ترجیح می‌دهد پیش از مراجعه تماس گرفته شود."
                identity = len(bundle.appointments)
                status = "CONFIRMED"
                if end <= now:
                    if case is not None:
                        status = "COMPLETED"
                    elif day == today and (wave, provider) == (0, 2):
                        status = "CONFIRMED"
                    elif (day_index + wave + provider) % 9 == 0:
                        status = "CANCELLED"
                    elif (day_index + wave + provider) % 9 == 1:
                        status = "NO_SHOW"
                    else:
                        status = "COMPLETED"
                channel = ("ONLINE_WEB", "ONLINE_BOT")[wave % 2] if case is None and provider == 8 else "MANUAL_STAFF"
                room = catalog.rooms[provider if provider < 4 else 4].id if specialty < 3 else None
                # Both nurses share one room but work different starts.
                device = (catalog.devices[DEVICE_BY_SERVICE[service_index]].id
                          if service_index in DEVICE_BY_SERVICE else None)
                case_key = f"FIN-{case:02d}" if case is not None else None
                if day == today and wave in (0, 1) and provider in (6, 8):
                    case_key = f"FIN-TODAY-{wave * 2 + (provider == 8)}"
                    if status in {"CANCELLED", "NO_SHOW"}:
                        status = "CONFIRMED" if end > now else "COMPLETED"
                if day == past[-6] and (wave, provider) == (2, 6):
                    case_key = "FIN-PACKAGE-UNIT"
                    status = "COMPLETED"
                if day == today and (wave, provider) == (0, 2):
                    case_key = "OUTCOME-01"
                if course_slot:
                    case_key = "COURSE-NEXT"
                if shared_slot:
                    case_key = "FIN-SHARED-EXERCISE"
                if legacy_share_slot:
                    case_key = "COR-LEGACY-SHARE"
                    status = "COMPLETED"
                if funding_slot:
                    case_key = "FIN-FUND-EXERCISE"
                    status = "CONFIRMED"
                if stock_slot:
                    case_key = "STOCK-APPOINTMENT"
                # Reuse scheduled visits without adding patients or capacity.
                if day == today and wave == 2 and provider in (6, 7, 8):
                    case_key = ("FIN-12", "FIN-13", "FIN-14")[provider - 6]
                    if status in {"CANCELLED", "NO_SHOW"}:
                        status = "CONFIRMED"
                if day == today and (wave, provider) == (4, 9):
                    case_key = "BOOK-TODAY"
                if day == days[-1] and wave == 4 and provider == 9:
                    case_key = "BOOK-HORIZON"
                bundle.appointments.append(AppointmentRow(
                    id=demo_uuid(targets.seed, "appointment", identity),
                    patient_id=patient.id,
                    booker_person_id=receptionist,
                    service_id=service.id,
                    status=status,
                    booking_channel=channel,
                    capacity_pool="MANUAL" if channel == "MANUAL_STAFF" else "ONLINE",
                    start_utc=start,
                    end_utc=end,
                    note=note,
                    resource_id=room,
                    allocation_status=status,
                    created_at=min(now, start - timedelta(days=2)),
                    practitioner_resource_id=staff.staff[provider].resource_id,
                    device_resource_id=device,
                    department_id=department_id(targets.seed, specialty),
                    case_key=case_key,
                    assisting_practitioner_resource_id=staff.staff[1].resource_id if shared_slot else None,
                ))
    return bundle
