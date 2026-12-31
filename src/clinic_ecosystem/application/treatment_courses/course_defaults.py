from typing import Literal
from pydantic import BaseModel, Field


class CourseDefaults(BaseModel):
    sessions: int | None = Field(default=None, ge=1, le=100)
    allow_custom: bool = True
    allow_count: bool = False
    validity_days: int | None = Field(default=None, ge=1, le=3650)
    same_provider: bool = False
    interval_kind: Literal["FIXED_DAYS", "JALALI_CALENDAR_MONTH"] = "FIXED_DAYS"
    interval_value: int = Field(default=14, ge=1, le=366)
    scheduling_mode: Literal["ROLLING", "FIXED"] = "ROLLING"
    reminders: bool = False
    appointment_reminder: bool = False
    appointment_lead: int = Field(default=1, ge=0, le=30)
    absence_followup: bool = False
    absence_spacing: int = Field(default=2, ge=1, le=90)
    absence_attempts: int = Field(default=2, ge=1, le=10)
    recurring_followup: bool = False
    send_minute: int = Field(default=720, ge=0, le=1439)
    lead: int = Field(default=2, ge=0, le=30)
    deduct_cancel: bool = False
    deduct_absence: bool = False
    advance_some: bool = False
    advance_all: bool = False
