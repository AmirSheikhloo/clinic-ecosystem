"""Contact reads for authorized, tenant-scoped patient views."""
import re
from cryptography.exceptions import InvalidTag
from clinic_ecosystem.infrastructure.crypto.pii_box import CryptoUnavailable
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from clinic_ecosystem.infrastructure.crypto.pii_box import (
    load_pii_keys, open_phone, open_identifier, seal_phone, seal_identifier, normalize_phone_e164,
)
from clinic_ecosystem.domain.identity.national_id import normalize_national_id, is_valid_national_id_checksum
from clinic_ecosystem.application.shared.errors import ValidationFailed, Conflict
from clinic_ecosystem.infrastructure.persistence.person_identifiers import SqlPersonIdentifierStore, DuplicateOfficialIdentifier
from clinic_ecosystem.infrastructure.persistence.person_phones import SqlPersonPhoneStore


async def contacts(db, tenant, person, updates=None):
    result = {}
    args = dict(tenant_id=tenant, person_id=person)
    for field, query in [
        ("phone", """SELECT * FROM person_phones WHERE tenant_id=:tenant_id AND person_id=:person_id
            ORDER BY is_primary DESC,created_at_utc,id LIMIT 1"""),
        ("national_id", """SELECT * FROM person_identifiers WHERE tenant_id=:tenant_id AND person_id=:person_id
            AND id_type='IR_NATIONAL_ID' ORDER BY created_at_utc,id LIMIT 1"""),
    ]:
        if updates is not None and field not in updates:
            continue
        phone = field == "phone"
        row = (await db.execute(text(query + (" FOR UPDATE" if updates else "")),args)).mappings().first()
        identity = dict(id_type="IR_NATIONAL_ID", issuing_country_or_authority="IR")
        if not updates:
            result[field] = None
            if row:
                common = dict(**args,keys=load_pii_keys(),record_id=row["id"],
                              nonce_96bit=row["nonce_96bit"],auth_tag_128bit=row["auth_tag_128bit"])
                if phone:
                    value = open_phone(**common,ciphertext=row["phone_ciphertext"])
                    result[field] = "0"+value[3:] if value.startswith("+98") else value
                else:
                    result[field] = open_identifier(**common,ciphertext=row["id_ciphertext"],
                        id_type=row["id_type"],issuing_country_or_authority=row["issuing_country_or_authority"])
            continue
        keys = load_pii_keys()
        raw = updates[field] or ""
        if phone:
            if not re.fullmatch("09[0-9]{9}",raw):
                raise ValidationFailed("Invalid mobile number")
            value = normalize_phone_e164(raw)
            if not row:
                await SqlPersonPhoneStore(db).insert(**args,keys=keys,phone=value)
                continue
            if row["phone_verified_at_utc"]:
                raise Conflict("Verified phone requires separate verification")
            sealed = seal_phone(**args,keys=keys,record_id=row["id"],e164=value)
            query = """UPDATE person_phones SET phone_ciphertext=:cipher,masked_phone=:mask,
                phone_lookup_hmac=:digest,hmac_key_version=:ver,is_shared_phone=false,"""
        else:
            if not re.fullmatch("[0-9]{10}",raw) or not is_valid_national_id_checksum(raw):
                raise ValidationFailed("Invalid national identifier")
            value = normalize_national_id(raw)
            if not row:
                try:
                    await SqlPersonIdentifierStore(db).insert(**args,**identity,keys=keys,normalized_value=value)
                except DuplicateOfficialIdentifier as exc:
                    raise Conflict("Duplicate identifier",code="duplicate_official_identifier") from exc
                continue
            if row["verification_status"]=="OFFICIALLY_VERIFIED" or row["lookup_hmac_next"] is not None or row["issuing_country_or_authority"]!="IR":
                raise Conflict("Identifier cannot be changed")
            sealed = seal_identifier(**args,**identity,keys=keys,record_id=row["id"],normalized_value=value)
            query = """UPDATE person_identifiers SET id_ciphertext=:cipher,masked_display=:mask,
                lookup_hmac_active=:digest,hmac_key_version_active=:ver,"""
        try:
            await db.execute(text(query+"""
                encryption_key_version=:ver,aad_version=:aad,nonce_96bit=:nonce,auth_tag_128bit=:tag
                WHERE tenant_id=:tenant_id AND person_id=:person_id AND id=:id"""),
                dict(**args,id=row["id"],cipher=sealed.ciphertext,mask=sealed.masked_display,
                     digest=sealed.lookup_hmac,ver=keys.key_version,aad=sealed.aad_version,
                     nonce=sealed.nonce_96bit,tag=sealed.auth_tag_128bit))
        except IntegrityError as exc:
            raise Conflict("Duplicate identifier",code="duplicate_official_identifier") from exc
    return result


async def masked_policy(db, tenant):
    if not await db.scalar(text("SELECT to_regclass('public.patient_display_policy') IS NOT NULL")):
        return True
    return bool(await db.scalar(text(
        "SELECT masked FROM patient_display_policy WHERE tenant_id=:t"
    ), {"t": tenant}))


async def display_contacts(db, tenant, patients):
    """Only call with an already authorized page. Do not decrypt masked results."""
    if not patients:
        return {}
    masked = await masked_policy(db, tenant)
    output = {}
    for phone in (True, False):
        table = "person_phones" if phone else "person_identifiers"
        condition = "" if phone else "AND d.id_type='IR_NATIONAL_ID'"
        order = "d.is_primary DESC," if phone else ""
        rows = await db.execute(text(f"""
            SELECT DISTINCT ON (p.id) p.id AS profile, d.*
            FROM patient_profiles p JOIN {table} d
              ON d.tenant_id=p.tenant_id AND d.person_id=p.person_id
            WHERE p.tenant_id=:tenant AND p.id=ANY(CAST(:ids AS uuid[])) {condition}
            ORDER BY p.id,{order}d.created_at_utc,d.id
        """), {"tenant":tenant,"ids":list(set(patients))})
        for row in rows.mappings():
            display = row["masked_phone" if phone else "masked_display"]
            if not masked:
                try:
                    common = dict(keys=load_pii_keys(),tenant_id=tenant,person_id=row["person_id"],
                                  record_id=row["id"],nonce_96bit=row["nonce_96bit"],
                                  auth_tag_128bit=row["auth_tag_128bit"])
                    if phone:
                        number = open_phone(**common,ciphertext=row["phone_ciphertext"])
                        display = "0"+number[3:] if number.startswith("+98") else number
                    else:
                        display = open_identifier(**common,ciphertext=row["id_ciphertext"],
                            id_type=row["id_type"],issuing_country_or_authority=row["issuing_country_or_authority"])
                except (CryptoUnavailable, InvalidTag):
                    pass  # Retain only the masked projection on key or authentication failure.
            output.setdefault(row["profile"], {})["display_phone" if phone else "display_identifier"] = display
    return output
