"""Read tenant-local receipt branding; no patient data is returned here."""
from sqlalchemy import text


async def receipt_brand(session, tenant):
    default = {"clinic_name": "مرکز درمانی", "show_software_name": True, "version": 0}
    if not await session.scalar(text("SELECT to_regclass('public.clinic_receipt_settings') IS NOT NULL")):
        return default
    row = (await session.execute(text("""
        SELECT clinic_name,show_software_name,version
        FROM clinic_receipt_settings WHERE tenant_id=:t
    """), {"t": tenant})).mappings().one_or_none()
    return dict(row) if row else default
