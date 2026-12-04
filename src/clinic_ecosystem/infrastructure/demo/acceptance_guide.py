"""Generate the Persian scenario index for the exact seeded preview."""

from __future__ import annotations

from datetime import datetime

from clinic_ecosystem.domain.treatment_courses import to_jalali
from clinic_ecosystem.infrastructure.demo.acceptance import LIST_PAGE_SIZE, TEHRAN
from clinic_ecosystem.infrastructure.demo.builders_appointments import AppointmentBundle
from clinic_ecosystem.infrastructure.demo.builders_catalog import CatalogBundle
from clinic_ecosystem.infrastructure.demo.builders_people import PeopleBundle
from clinic_ecosystem.infrastructure.demo.ids import demo_uuid

FINANCE = "/finance"
SHARES = "/finance/shares"
APPOINTMENTS = "/appointments"
DASHBOARD = "/dashboard"
INVENTORY = "/ops"
PATIENTS = "/patients"
WAITLIST = "/waitlist"

# Initial figures are synthetic contractual examples in IRR; PG integration
# tests check them against the real allocation and realized-share ledgers.
FINANCIAL_EXPECTATIONS = {
    "FIN-00": ("تخفیف و بدهی کامل همراه هشدار بررسی", "تعرفه 400,000، تخفیف 40,000، دریافت 0 و مانده 360,000 ریال."),
    "FIN-01": ("دریافت جزئی کارت‌خوان", "دریافت 200,000 و مانده 200,000 ریال؛ سهم محقق‌شده 42,500 ریال."),
    "FIN-02": ("دریافت جزئی نقدی", "دریافت 325,000 و مانده 325,000 ریال؛ سهم درمانگر ثبت نشده است."),
    "FIN-03": ("حفظ نرخ تاریخی", "دریافت 400,000، مانده صفر و سهم نسخهٔ 20 درصد برابر 80,000 ریال."),
    "FIN-04": ("پورسانت درصدی با اثر تخفیف", "خالص دریافت 360,000، مانده صفر و سهم 25 درصد برابر 90,000 ریال."),
    "FIN-05": ("پورسانت ثابت و تخفیف بر عهدهٔ کلینیک", "خالص دریافت 360,000، مانده صفر و سهم ثابت 85,000 ریال."),
    "FIN-06": ("خدمت انجام‌شده بدون پورسانت", "دریافت 650,000، مانده صفر و هیچ ردیف سهم برای این خدمت."),
    "FIN-12": ("نیازمند بازپرداخت", "دریافت 750,000، بازپرداخت واقعی 57,000، خالص وجه 693,000، تخصیص خالص صفر، مانده صورتحساب 750,000 و مبلغ نیازمند بازپرداخت 693,000 ریال."),
    "FIN-13": ("بازپرداخت کامل", "تمام مبلغ دریافت‌شده بازپرداخت شده است؛ خالص وجه و مبلغ نیازمند بازپرداخت صفرند."),
    "FIN-14": ("خدمت بدون هزینه", "صورتحساب بدون هزینه و بدون دریافت ثبت شده و دریافت جدید لازم نیست."),
    "FIN-07": ("استرداد جزئی", "دریافت 400,000، استرداد 50,000، خالص 350,000، مانده 50,000 و سهم 87,500 ریال."),
}


def _local_date(at: datetime) -> str:
    local = at.astimezone(TEHRAN)
    day = to_jalali(local.year, local.month, local.day)
    return f"{day.year:04d}/{day.month:02d}/{day.day:02d}، {local:%H:%M}"


def build_scenario_index(
    schedule: AppointmentBundle, people: PeopleBundle, staff: PeopleBundle,
    catalog: CatalogBundle, now: datetime, seed: int,
) -> list[dict[str, str]]:
    cases = []
    person = {p.id: f"{p.first_name} {p.last_name}" for p in people.persons}
    patients = {p.id: f"{person[p.person_id]} ({p.dossier_number})" for p in people.patients}
    service = {s.id: s for s in catalog.services}
    provider = {s.resource_id: s.resource_name or "" for s in staff.staff}

    def add(key, feature, account, path, initial, steps, expected, *, appointment=None, record="—", target=""):
        if not target and appointment is not None:
            ymd = appointment.start_utc.astimezone(TEHRAN).date().isoformat()
            target = f"{APPOINTMENTS}?view=list&date={ymd}&open={appointment.id}"
        cases.append({
            "id": key, "feature": feature, "account": account, "path": path,
            "record": patients[appointment.patient_id] if appointment else record,
            "date": _local_date(appointment.start_utc) if appointment else "—",
            "practitioner_service": (
                f"{provider[appointment.practitioner_resource_id]}، {service[appointment.service_id].name}"
                if appointment else "—"
            ),
            "initial": initial, "steps": steps, "expected": expected, "target": target,
        })

    for appointment in sorted((a for a in schedule.appointments if a.case_key), key=lambda a: a.case_key):
        key = appointment.case_key
        if key in {"FIN-12", "FIN-13", "FIN-14"}:
            title, expected = FINANCIAL_EXPECTATIONS[key]
            add(key, title, "receptionist", f"مدیریت نوبت‌ها ({APPOINTMENTS}) ← مالی یا داشبورد ← جزئیات مالی",
                "فاکتور ثبت قطعی دارد و تراکنش‌ها مستقل از وضعیت پذیرش ثبت شده‌اند.",
                "ردیف را از روی تاریخ، ساعت و نام بیمار پیدا کنید. دکمه مالی را بزنید و خلاصه را با تراکنش‌ها تطبیق دهید.",
                expected, appointment=appointment)
        elif key in FINANCIAL_EXPECTATIONS:
            title, expected = FINANCIAL_EXPECTATIONS[key]
            add(key, title, "cashier", f"امور مالی ({FINANCE}) و سهم درمانگران ({SHARES})",
                "سند ثبت قطعی شده و خدمت انجام شده است.",
                "در امور مالی تاریخ شمسی و بیمار را فیلتر کنید. جزئیات فاکتور، دریافت و استرداد را باز کنید. همان خدمت و تاریخ را در سهم درمانگران بررسی کنید.",
                expected, appointment=appointment,
                target="" if key in {"FIN-01", "FIN-03", "FIN-07"} else f"{FINANCE}?invoice={demo_uuid(seed, 'invoice', int(key[-2:]))}")
        elif key.startswith("FIN-TODAY-"):
            gross = service[appointment.service_id].price_irr
            paid = (0, gross // 2, gross, 0)[int(key[-1])]
            add(key, "نشان وضعیت مالی نوبت امروز", "receptionist",
                f"داشبورد ({DASHBOARD}) یا مدیریت نوبت‌ها ({APPOINTMENTS}) ← مدیریت مالی",
                "فاکتور ثبت قطعی دارد و ممکن است نوبت هنوز انجام نشده باشد.",
                "ردیف را از روی بیمار و ساعت پیدا کنید؛ نشان مالی و مبلغ داخل مدیریت مالی را مقایسه کنید.",
                f"تعرفه {gross:,}، دریافت {paid:,} و مانده {gross - paid:,} ریال.", appointment=appointment)
        elif key == "STOCK-APPOINTMENT":
            add(key, "مصرف اعشاری با انجام خدمت", "receptionist / stock",
                f"مدیریت نوبت‌ها ({APPOINTMENTS}) ← انجام خدمت، سپس پیکربندی عملیات ({INVENTORY}) ← انبار",
                "نوبت امروز و ژل کافی در دو بچ مصرف‌پذیر.",
                "پس از شروع ساعت، نوبت را پذیرش و انجام خدمت را ثبت کنید. اگر در صف پذیرش است، مستقیماً انجام را ثبت کنید. گردش ژل را باز کنید.",
                "از بچ اول 2.50 و از بچ دوم 0.75 میلی‌لیتر کم می‌شود؛ ماندهٔ قابل مصرف 4.75 است.",
                appointment=appointment)
        elif key.startswith("ARR-"):
            add(key, "صف پذیرش و انجام خدمت", "receptionist", f"داشبورد ({DASHBOARD}) ← پذیرش‌شده",
                "بیمار پذیرش شده و هنوز انجام خدمت ثبت نشده است.",
                "ردیف بیمار را باز کنید و زمان حضور را بررسی کنید. در نسخهٔ تازه، انجام خدمت را ثبت کنید.",
                "یک سابقهٔ پذیرش و پس از انجام یک سابقهٔ خدمت ایجاد می‌شود.", appointment=appointment)
        elif key == "COURSE-NEXT":
            add(key, "دورهٔ مشترک و جلسهٔ بعد", "owner", f"بیماران ({PATIENTS}) ← پرونده ← دوره‌های درمانی",
                "دوره فعال؛ دو جلسه انجام شده و جلسهٔ سوم رزرو شده است.",
                "پرونده را با شماره جست‌وجو کنید. شمار جلسات، رزرو بعدی و اعضای تیم را باز کنید.",
                "پیشرفت 2 از 4، تاریخ جلسهٔ سوم مطابق ردیف و دو درمانگر مجاز.", appointment=appointment,
                target=f"{PATIENTS}/{appointment.patient_id}")
        else:
            add(key, "نوبت روز و افق رزرو", "receptionist", f"مدیریت نوبت‌ها ({APPOINTMENTS}) ← لیست",
                "نوبت در برنامهٔ روز مشخص ثبت شده است.",
                f"تاریخ ردیف را انتخاب کنید. اندازهٔ صفحه را روی {LIST_PAGE_SIZE} بگذارید و هر دو صفحه را باز کنید.",
                f"هر صفحه شامل {LIST_PAGE_SIZE} ردیف است. بیمار، ساعت و خدمت با راهنما منطبق‌اند.",
                appointment=appointment)

    first_patients = [p for p in people.patients if p.is_active]
    working_date = next(a for a in schedule.appointments if a.case_key == "COURSE-NEXT").start_utc
    inactive = next(p for p in people.patients if not p.is_active)
    add("PAT-01", "جست‌وجو با نام مشابه", "owner", f"بیماران ({PATIENTS})",
        "سه پروندهٔ جدا با نام مشابه.", "«محمدی» را جست‌وجو و دو پرونده را با شماره مقایسه کنید.",
        "شماره و سابقهٔ هر بیمار جداست.", record="، ".join(patients[p.id] for p in first_patients[:3]))
    add("PAT-02", "بیمار غیرفعال", "owner", f"بیماران ({PATIENTS}) ← فیلتر غیرفعال",
        "پرونده غیرفعال است.", "با شماره پرونده را باز کنید؛ سپس در میز پذیرش برای بیمار نوبت بگیرید.",
        "پرونده قابل مشاهده است و برای نوبت جدید انتخاب نمی‌شود.", record=patients[inactive.id])
    add("PAT-03", "پروندهٔ ساده و پذیرش اول", "receptionist", f"میز پذیرش (/desk) ← جست‌وجوی بیمار",
        "پرونده فعال با سابقهٔ نوبت خالی.", "بیمار را انتخاب و یک زمان آزاد برای مشاوره ثبت کنید.",
        "تنها یک نوبت و بیمار صحیح در خلاصهٔ پذیرش دیده می‌شود.", record=patients[first_patients[-1].id])
    add("WAIT-01", "تبدیل لیست انتظار", "desk.rehab", f"لیست انتظار ({WAITLIST})",
        "درخواست باز با یادداشت ترجیح مراجعه در صبح.", "درخواست تمرین‌درمانی را باز کنید، زمان آزاد را انتخاب و درخواست را تبدیل کنید. دوباره همان درخواست را باز کنید.",
        "همان بیمار و خدمت در یک نوبت حفظ می‌شود. درخواست دوباره قابل تبدیل نیست.",
        record=f"{patients[first_patients[0].id]}، تمرین‌درمانی، روز ترجیحی {_local_date(working_date).split('،')[0]}")
    add("WAIT-02", "هم‌پوشانی و ثبت تکراری", "desk.rehab", f"لیست انتظار ({WAITLIST}) ← تبدیل به نوبت",
        "درخواست باز و یک زمان اشغال‌شده در برنامهٔ درمانگر.",
        "ابتدا یک زمان اشغال‌شده را امتحان و سپس یک زمان آزاد را ثبت کنید.",
        "تلاش اول نوبت اضافی نمی‌سازد. تلاش دوم یک نوبت می‌سازد و درخواست بسته می‌شود.",
        record=f"{patients[first_patients[1].id]}، درمان دستی")
    add("ACL-01", "منشی تک‌بخشی و چندبخشی", "desk.rehab / desk.multi", APPOINTMENTS,
        "توان‌بخشی و قلب هر دو نوبت دارند.", "با هر دو حساب جداگانه وارد شوید. فهرست روز جاری و فیلتر بخش‌ها را مقایسه کنید.",
        "منشی اول فقط توان‌بخشی را می‌بیند. منشی چندبخشی توان‌بخشی و قلب را می‌بیند.",
        record=f"توان‌بخشی و قلب و عروق، {_local_date(now).split('،')[0]}")
    add("ACL-02", "نمای درمانگر و محدودهٔ پرونده", "clinician", f"داشبورد ({DASHBOARD}) و مدیریت نوبت‌ها ({APPOINTMENTS})",
        "درمانگر فقط برای برنامهٔ خودش مجوز نوبت دارد.", "نوبت‌های امروز و سهم شخصی را باز کنید. تلاش کنید نوبت درمانگر دیگر را از نشانی مستقیم باز کنید.",
        "نوبت و سهم شخصی قابل مشاهده است و نوبت خارج از محدوده باز نمی‌شود.", record=staff.staff[0].resource_name)
    add("ACL-03", "تفکیک امور مالی و انبار", "cashier / stock", f"داشبورد ({DASHBOARD})، امور مالی ({FINANCE})، پیکربندی عملیات ({INVENTORY})",
        "دو حساب با دسترسی‌های مستقل.", "با مسئول صندوق وارد امور مالی شوید. با مسئول انبار کالا را پیدا کنید و امور مالی را باز کنید.",
        "صندوق امور مالی و انبار فقط عملیات مجاز خود را می‌بیند.", record="صندوق توان‌بخشی و ژل رسانای فیزیوتراپی")
    add("ACL-04", "نقش مالک، مدیر و معاون", "owner / manager / deputy", "/dashboard و /access",
        "هر نقش با حساب جداگانه ثبت شده است.", "داشبورد و دسترسی‌ها را با هر حساب مقایسه کنید.",
        "تنظیم حاکمیتی از مالک در دسترس است و معاون دسترسی کامل مالک را ندارد.", record="حساب‌های مدیریتی")
    add("STK-01", "موجودی اعشاری و FEFO", "owner / stock", f"پیکربندی عملیات ({INVENTORY}) ← انبار و موجودی",
        "ژل قابل مصرف 8.00 میلی‌لیتر؛ بچ منقضی 1.50 میلی‌لیتر جداست.",
        "با مالک، یک نوبت تحریک الکتریکی عضلات را پذیرش و انجام کنید. با انبار، گردش ژل را باز کنید.",
        "3.25 میلی‌لیتر مصرف می‌شود. بچ نخست 2.50 و بچ بعدی 0.75 کم می‌شود؛ مانده قابل مصرف 4.75 است.", record="ژل رسانای فیزیوتراپی")
    add("STK-02", "قرنطینه و بازرسی", "stock", f"پیکربندی عملیات ({INVENTORY}) ← انبار و موجودی ← بچ‌ها",
        "چسب-بازرسی با 4 عدد در قرنطینه است.", "بچ را پس از بازرسی با دلیل «بسته‌بندی سالم است» آزاد کنید.",
        "4 عدد به موجودی قابل مصرف اضافه می‌شود و دلیل در سابقه ثبت می‌شود.", record="چسب پانسمان، چسب-بازرسی")
    add("STK-03", "جلوگیری از آزادسازی منقضی و خروج از رده", "stock", f"پیکربندی عملیات ({INVENTORY}) ← انبار و موجودی ← بچ‌ها",
        "بچ ژل-منقضی دارای 1.50 میلی‌لیتر غیرقابل مصرف است.", "در بازرسی، نبود گزینهٔ رفع قرنطینه را بررسی کنید. کل بچ را با دلیل انقضا از رده خارج کنید.",
        "آزادسازی ممکن نیست. خروج از رده موجودی قابل مصرف را تغییر نمی‌دهد.", record="ژل رسانای فیزیوتراپی، ژل-منقضی")
    add("STK-04", "هشدار کمبود و ورود کالا", "stock", f"پیکربندی عملیات ({INVENTORY}) ← انبار و موجودی",
        "2 عدد گاز استریل در برابر نقطه سفارش 5.", "ابتدا هشدار را ببینید. در نسخهٔ تازه 6 عدد با مشخصات بچ و تاریخ معتبر دریافت کنید.",
        "موجودی 8 و هشدار کمبود برطرف می‌شود.", record="گاز استریل")
    future_draft = next(a for a in schedule.appointments if a.case_key is None and a.status == "CONFIRMED"
        and a.start_utc.astimezone(TEHRAN).date() > now.astimezone(TEHRAN).date())
    add("FIN-FUTURE-DRAFT", "ایجاد پیش‌نویس صورتحساب نوبت آینده", "cashier",
        f"مدیریت نوبت‌ها ({APPOINTMENTS}) ← مالی",
        "نوبت تأییدشدهٔ آینده بدون صورتحساب.",
        "تعرفه را بررسی کنید. پیش‌نویس را ایجاد و در صورت داشتن مجوز آن را ثبت نهایی کنید.",
        "فقط یک صورتحساب ساخته می‌شود. دریافت پس از ثبت نهایی و مطابق مجوز و صندوق قابل انجام است.",
        appointment=future_draft)
    unknown = next(a for a in schedule.appointments
        if a.case_key is None and a.status == "COMPLETED" and a.start_utc.astimezone(TEHRAN).date() < now.astimezone(TEHRAN).date())
    add("FIN-UNKNOWN", "بررسی نوبت انجام‌شده بدون ردیف مالی", "receptionist",
        f"مدیریت نوبت‌ها ({APPOINTMENTS}) ← مالی",
        "نوبت انجام شده است و ردیف صورتحساب مرتبط ندارد.",
        "روی آیکون هشدار نشان مالی مکث کنید. جزئیات مالی را باز کنید.",
        "علت هشدار در دسترس است. برای صورتحساب گذشته بدون مبلغ تاریخی تأییدشده، دریافت و ایجاد خودکار غیرفعال است.",
        appointment=unknown)
    completed = next(a for a in schedule.appointments if a.case_key == "FIN-04")
    add("COR-01", "محافظت از سابقهٔ انجام‌شده", "owner",
        f"مدیریت نوبت‌ها ({APPOINTMENTS}) ← جزئیات ← اصلاح وضعیت",
        "خدمت انجام شده، جلسهٔ دوره ثبت شده و دریافت و سهم تحقق یافته است.",
        "اصلاح به وضعیت نوبت انجام‌نشده را امتحان کنید. سپس فاکتور و دوره را دوباره بررسی کنید.",
        "سامانه اصلاح ناسازگار را منع می‌کند. فاکتور، خدمت و شمار جلسات قبلی حفظ می‌شوند.",
        appointment=completed)
    add("NOTE-01", "یادداشت مشترک دوره و جداسازی یادداشت پذیرش", "clinician / clinician.peer / receptionist",
        f"مدیریت نوبت‌ها ({APPOINTMENTS}) ← جزئیات نوبت ← پروندهٔ درمانی",
        "یادداشت دارای اجازهٔ اشتراک برای دو عضو درمانی دوره ثبت شده است.",
        "درمانگر این نوبت را باز کند. همکار از نوبت خودش در COURSE-NEXT به سوابق درمانی برسد. منشی در نوبت بعدی یادداشت تماس را باز کند.",
        "یادداشت درمانی به اعضای مجاز نمایش داده می‌شود و یادداشت پیگیری پذیرش جدا می‌ماند.",
        appointment=completed)
    add("SHIFT-01", "صندوق باز و گزارش مغایرت", "cashier",
        f"امور مالی ({FINANCE}) ← شیفت‌های صندوق",
        "صندوق توان‌بخشی باز و صندوق پایان هفته بسته است.",
        "گزارش شیفت بسته را باز کنید و ارقام شمارش را با مبلغ مورد انتظار مقایسه کنید.",
        "مبلغ مورد انتظار 150,000، شمارش 145,000 و مغایرت منفی 5,000 ریال.",
        record="صندوق پایان هفته")

    add("CFG-01", "بخش، منابع اختیاری و ساعات کار", "manager", "/ops و /catalog",
        "توان‌بخشی اتاق دارد؛ تغذیه فقط درمانگر لازم دارد.", "شرایط رزرو خدمت هر بخش و بازه‌های کاری درمانگران را مقایسه کنید.",
        "اتاق الزامی در توان‌بخشی قابل انتخاب است؛ در تغذیه انتخاب اتاق و دستگاه لازم نیست.", record="توان‌بخشی و تغذیه")
    credit_case = next(a for a in schedule.appointments if a.case_key == "FIN-01")
    credit_link = f"{FINANCE}?invoice={demo_uuid(seed, 'invoice', 1)}"
    add("FIN-CREDIT", "تخصیص اعتبار دریافت‌شده", "cashier",
        f"امور مالی ({FINANCE}) ← جزئیات فاکتور ← تخصیص اعتبار بیمار",
        "ماندهٔ فاکتور 200,000 و رسید نقدیِ تخصیص‌نیافته 70,000 ریال.",
        "رسید نقدی را انتخاب کنید. 500 تومان به ردیف تمرین‌درمانی تخصیص دهید و صفحه را تازه کنید.",
        "مانده به 195,000 و اعتبار آزاد به 65,000 ریال می‌رسد؛ رسید دوم ایجاد نمی‌شود.",
        appointment=credit_case, target=credit_link)
    add("FIN-PRINT", "رسید، گزارش و خروجی", "cashier",
        f"امور مالی ({FINANCE}) ← جزئیات فاکتور و سهم درمانگران ({SHARES})",
        "فاکتور ثبت‌شده و رسید کارت‌خوان 200,000 ریالی.",
        "جزئیات فاکتور و رسید را در پیش‌نمایش چاپ باز کنید. به سهم درمانگران بروید و CSV کل بازه را بگیرید.",
        "مبلغ رسید، بیمار و ردیف خدمت با دفتر مالی تطبیق دارند. CSV همان ردیف‌های گزارش را دارد.",
        appointment=credit_case, target=credit_link)
    booked = next(a for a in schedule.appointments if a.case_key == "COURSE-NEXT")
    add("NOTE-PEER", "یادداشت مشترک برای همکار درمانگر", "clinician.peer",
        f"مدیریت نوبت‌ها ({APPOINTMENTS}) ← نوبت جلسهٔ بعد ← سوابق درمانی مرتبط",
        "نوبت جلسهٔ سوم به حساب همکار و یادداشت جلسهٔ دوم به تیم مشترک تعلق دارد.",
        "نوبت را با پیوند باز کنید و «سوابق درمانی مرتبط» را بزنید.",
        "متن «ادامه تمرین‌های خانگی» در سوابق مشترک نمایش داده می‌شود.", appointment=booked)
    add("BOOK-CAPACITY", "ظرفیت اشغال، علت و هم‌پوشانی مجاز", "owner",
        "/desk ← انتخاب بیمار ← ثبت نوبت",
        "درمانگر و اتاقِ ردیف مرجع در تاریخ و ساعت مشخص اشغال‌اند.",
        "برای بیماری از PAT-03 همان زمان را درخواست کنید. هشدار را بررسی و انصراف دهید؛ در نسخهٔ تازه، مسیر تأیید هم‌پوشانی مجاز را جداگانه بررسی کنید.",
        "انصراف تعداد نوبت‌ها را تغییر نمی‌دهد. ثبت هم‌پوشان بدون تأیید لازم انجام نمی‌شود.",
        appointment=booked, target="/desk")
    horizon = next(a for a in schedule.appointments if a.case_key == "BOOK-HORIZON")
    add("BOOK-CANCEL", "لغو با علت و آزادشدن ظرفیت", "receptionist",
        f"مدیریت نوبت‌ها ({APPOINTMENTS}) ← جزئیات ← لغو",
        "نوبت آینده تأییدشده و بدون فاکتور.",
        "یک بار بدون انتخاب علت امتحان کنید. سپس دلیل لغو را انتخاب و ثبت کنید. ظرفیت همان زمان را از میز پذیرش بررسی کنید.",
        "لغو بدون دلیل ثبت نمی‌شود. پس از لغو معتبر، تاریخچهٔ نوبت باقی می‌ماند و ظرفیت آزاد است.",
        appointment=horizon)
    add("BOOK-RESCHEDULE", "جابه‌جایی زمان و جلوگیری از درخواست بدون تغییر", "receptionist",
        f"مدیریت نوبت‌ها ({APPOINTMENTS}) ← جزئیات ← جابه‌جایی",
        "نوبت آینده فعال است. این آزمون را روی نسخهٔ تازه اجرا کنید.",
        "ابتدا همان ساعت و منابع را نگه دارید؛ سپس در یک زمان آزاد، ساعت تازه را ذخیره کنید و صفحه را تازه کنید.",
        "ثبت بدون تغییر مسدود است. زمان جدید با همان بیمار و خدمت در فهرست باقی می‌ماند.",
        appointment=horizon)
    add("BOOK-TIMING", "کنترل زمان ثبت عدم حضور", "receptionist",
        f"مدیریت نوبت‌ها ({APPOINTMENTS}) ← جزئیات نوبت آینده",
        "زمان شروع این نوبت هنوز نرسیده است.",
        "امکان ثبت عدم حضور را بررسی کنید. اگر در یک روز کاری بعد از زمان نوبت تأییدشدهٔ دیگری بررسی می‌کنید، ثبت عدم حضور را روی آن آزمایش کنید.",
        "عدم حضور برای نوبت آینده ثبت نمی‌شود. نوبت گذشتهٔ واجد شرایط علت و وضعیت جدید را حفظ می‌کند.",
        appointment=horizon)
    add("BOOK-GROUP", "رزرو چند خدمت برای یک بیمار", "receptionist",
        "/desk ← انتخاب بیمار ← افزودن ردیف خدمت",
        "یک پروندهٔ ساده بدون نوبت قبلی و زمان‌های آزاد در برنامه.",
        "بیمار را انتخاب کنید. دو خدمت مرتبط با ساعت‌های جدا اضافه کنید، خلاصه را کنترل و ثبت کنید.",
        "دو نوبت مستقل با یک بیمار ساخته می‌شوند. هر ردیف ساعت و درمانگر خودش را دارد.",
        record=patients[first_patients[-1].id], target="/desk")
    add("BOOK-ONLINE", "بررسی نوبت آنلاین شبیه‌سازی‌شده", "receptionist",
        f"داشبورد ({DASHBOARD}) ← نوبت‌های آنلاین",
        "ردیف‌های سایت و ربات در برنامهٔ روز شروع وجود دارند.",
        "فیلتر نوبت‌های آنلاین را بزنید و یک ردیف بررسی‌نشده را باز و بررسی را ثبت کنید.",
        "کانال رزرو و نتیجهٔ بررسی در همان ردیف دیده می‌شوند.", record="کانال وب و ربات", target=DASHBOARD)
    add("STK-ACTIVE", "ویرایش کالا و غیرفعالسازی با حفظ گردش", "stock",
        f"پیکربندی عملیات ({INVENTORY}) ← انبار و موجودی ← ویرایش یا تغییر وضعیت کالا",
        "حوله کاغذی موجودی خرید ثبت‌شده دارد و در نسخهٔ تازه مصرف نشده است.",
        "در نسخهٔ تازه کالا را ویرایش کنید. هنگام غیرفعالسازی پیام موجودی باقی‌مانده را بخوانید؛ پس از تعیین تکلیف، سابقهٔ گردش را دوباره باز کنید.",
        "حرکت خرید اولیه باقی می‌ماند و کالای غیرفعال در عملیات تازهٔ مصرف قابل انتخاب نیست.",
        record="حوله کاغذی", target=INVENTORY)
    stock_appointment = next(a for a in schedule.appointments if a.case_key == "STOCK-APPOINTMENT")
    add("STK-RETURN", "برگشت مصرف و بررسی جلوگیری از مازاد", "stock",
        f"پیکربندی عملیات ({INVENTORY}) ← انبار و موجودی ← برگشت مصرف",
        "سناریوی STOCK-APPOINTMENT اجرا و گردش مصرف ثبت شده است.",
        "از بچ ژل-دیرتر 0.25 میلی‌لیتر را به‌عنوان قابل استفاده برگشت دهید؛ سپس مقدار بیشتر از قابل‌برگشت را امتحان کنید.",
        "مانده قابل استفاده به 5.00 میلی‌لیتر می‌رسد و عملیات مازاد موجودی را تغییر نمی‌دهد.",
        appointment=stock_appointment, target=INVENTORY)
    return cases


def render_scenario_index(manifest: dict, panel_url: str | None = None) -> str:
    lines = [
        "# راهنمای پذیرش دستی کلینیک", "",
        "این داده‌ها مصنوعی‌اند. هر راه‌اندازی تازه، وضعیت اولیه را بازمی‌گرداند.",
        "رمز مشترک حساب‌ها در فایل کنار این راهنما با نام `preview.env` قرار دارد.",
        "سناریوهای خواندنی را پیش از سناریوهای تغییردهنده اجرا کنید. مبالغ این راهنما ریال‌اند.",
        "برای بررسی صفحه‌بندی فهرست نوبت، تاریخ شمسی و اندازهٔ صفحهٔ 25 را انتخاب کنید.",
        "پذیرش‌شده‌های امروز فقط در صورتی آماده‌اند که یک بازهٔ مراجعه آغاز شده باشد.", "",
    ]
    cases = manifest["acceptance_cases"]
    sections = (
        ("نوبت‌دهی و پذیرش", ("BOOK", "ARR", "WAIT", "COR")),
        ("پرونده و درمان", ("PAT", "COURSE", "NOTE")),
        ("امور مالی و صندوق", ("FIN", "SHIFT")),
        ("انبار و مصرف خدمت", ("STK", "STOCK")),
        ("دسترسی و پیکربندی", ("ACL", "CFG")),
    )
    for section, prefixes in sections:
        lines += [f"## {section}", ""]
        for case in (case for case in cases if case["id"].startswith(prefixes)):
            lines += [
                f"### {case['id']} — {case['feature']}", "",
                f"- رکورد و تاریخ نوبت — {case['record']} | {case['date']}",
                f"- درمانگر و خدمت — {case['practitioner_service']}",
                f"- حساب و مسیر — `{case['account']}` | {case['path']}",
                *([f"- [باز کردن رکورد آزمایشی]({panel_url}{case['target']})"] if panel_url and case["target"] else []),
                f"- وضعیت اولیه — {case['initial']}",
                f"- مراحل — {case['steps']}",
                f"- نتیجهٔ مورد انتظار — {case['expected']}", "",
            ]
    lines += [
        "## ترتیب پیشنهادی بررسی یک روز کاری", "",
        "CFG-01 و ACL-01 ← PAT-03 ← BOOK-CAPACITY و WAIT-01 ← STOCK-APPOINTMENT ← COURSE-NEXT و NOTE-01 ← FIN-01 و FIN-CREDIT ← FIN-PRINT و SHIFT-01.",
        "برای مرور دوباره پس از هر عملیات، صفحه را تازه کنید و فقط همان پرونده یا رسید را باز کنید. اگر مقادیر اولیه لازم است، پیش‌نمایش را دوباره راه‌اندازی کنید.", "",
        "زمان‌بندی، خطای هم‌زمانی و رزرو تکراری در تست‌های PostgreSQL 15 و مرورگر هم پوشش دارند. قبولی بانک تست جای ثبت نتیجهٔ اجرای دستی سناریوها را نمی‌گیرد.", "",
        "## موارد منتظر قرارداد", "",
        "بیمه در نرم‌افزار داخلی برای ثبت و مشاهدهٔ نوع پوشش است و بر تعرفه، تخفیف و سهم درمانگر اثری ندارد. سهم ارجاع‌دهنده و گزارش تاریخی SRC-10 وابستگی‌های جداگانهٔ قراردادی و معماری‌اند. جبران آثار قطعی خدمت اشتباه، سهم مثبت با مبلغ قابل پرداخت صفر، گردکردن و یارانه چندذی‌نفعی، و هویت هزینه مستقل دوره بدون نوبت به سیاست مصوب نیاز دارند.",
        "",
    ]
    return "\n".join(lines)
