"""Short-lived staff API access tokens for the isolated authentication realm."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from functools import lru_cache
from typing import Any
from uuid import UUID

import jwt
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.rsa import RSAPrivateKey

from clinic_ecosystem.infrastructure.auth.settings import AuthSettings, require_token_signing_secret
from clinic_ecosystem.shared_kernel.uuid7 import new_uuid7


class AccessTokenError(ValueError):
    """Token missing, malformed, expired, or otherwise invalid."""


@dataclass(frozen=True, slots=True)
class AccessTokenClaims:
    token_id: UUID
    principal_id: UUID
    tenant_id: UUID
    issued_at: datetime
    expires_at: datetime
    issuer: str
    audience: str
    session_id: UUID | None = None


@lru_cache(maxsize=4)
def _staff_key(pem: str) -> RSAPrivateKey:
    key = serialization.load_pem_private_key(pem.encode("ascii"), password=None)
    if not isinstance(key, RSAPrivateKey) or key.key_size < 2048:
        raise ValueError("Staff sessions require an RSA private key of at least 2048 bits")
    return key


def validate_signing_configuration(settings: AuthSettings) -> None:
    if settings.staff_sessions_enabled:
        _staff_key(settings.staff_session_key_pem)
    else:
        require_token_signing_secret(settings)


def generate_preview_staff_key() -> str:
    from cryptography.hazmat.primitives.asymmetric.rsa import generate_private_key

    return generate_private_key(public_exponent=65537, key_size=2048).private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
    ).decode("ascii")


def issue_access_token(
    *,
    settings: AuthSettings,
    principal_id: UUID,
    tenant_id: UUID,
    now: datetime | None = None,
    session_id: UUID | None = None,
    expires_by: datetime | None = None,
) -> tuple[str, AccessTokenClaims]:
    if settings.staff_sessions_enabled != (session_id is not None):
        raise ValueError("Access-token mode does not match the session identity")
    signing_key = (_staff_key(settings.staff_session_key_pem) if session_id
                   else require_token_signing_secret(settings))
    issued = now or datetime.now(timezone.utc)
    if issued.tzinfo is None:
        raise ValueError("now must be timezone-aware UTC")
    expires = issued + timedelta(seconds=settings.access_token_ttl_seconds)
    if expires_by is not None:
        expires = min(expires, expires_by)
    token_id = new_uuid7()
    payload: dict[str, Any] = {
        "jti": str(token_id),
        "sub": str(principal_id),
        "tid": str(tenant_id),
        "iss": settings.access_token_issuer,
        "aud": settings.access_token_audience,
        "iat": int(issued.timestamp()),
        "nbf": int(issued.timestamp()),
        "exp": int(expires.timestamp()),
    }
    if session_id:
        payload["sid"] = str(session_id)
    token = jwt.encode(payload, signing_key, algorithm="RS256" if session_id else "HS256")
    claims = AccessTokenClaims(
        token_id=token_id,
        principal_id=principal_id,
        tenant_id=tenant_id,
        issued_at=issued,
        expires_at=expires,
        issuer=settings.access_token_issuer,
        audience=settings.access_token_audience,
        session_id=session_id,
    )
    return token, claims


def validate_access_token(token: str, *, settings: AuthSettings) -> AccessTokenClaims:
    enabled = settings.staff_sessions_enabled
    key = _staff_key(settings.staff_session_key_pem).public_key() if enabled else require_token_signing_secret(settings)
    required = ["exp", "iat", "iss", "aud", "sub", "jti", "tid"]
    if enabled:
        required += ["nbf", "sid"]
    if not token or not token.strip():
        raise AccessTokenError("missing token")
    try:
        payload = jwt.decode(
            token,
            key,
            algorithms=["RS256" if enabled else "HS256"],
            audience=settings.access_token_audience,
            issuer=settings.access_token_issuer,
            options={
                "require": required,
            },
        )
    except jwt.PyJWTError as exc:
        raise AccessTokenError("invalid token") from exc

    try:
        return AccessTokenClaims(
            token_id=UUID(str(payload["jti"])),
            principal_id=UUID(str(payload["sub"])),
            tenant_id=UUID(str(payload["tid"])),
            issued_at=datetime.fromtimestamp(int(payload["iat"]), tz=timezone.utc),
            expires_at=datetime.fromtimestamp(int(payload["exp"]), tz=timezone.utc),
            issuer=str(payload["iss"]),
            audience=str(payload["aud"]),
            session_id=UUID(str(payload["sid"])) if enabled else None,
        )
    except (KeyError, TypeError, ValueError) as exc:
        raise AccessTokenError("invalid token claims") from exc
