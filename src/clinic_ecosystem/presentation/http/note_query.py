"""Common search and export bounds for existing scoped note projections."""

from pydantic import BaseModel, Field

from clinic_ecosystem.application.shared.errors import ValidationFailed

MAX_EXPORT_ROWS = 2_000


class NoteQuery(BaseModel):
    q: str = Field(default="", max_length=120)
    limit: int = Field(default=25, ge=1, le=100)
    offset: int = Field(default=0, ge=0)
    report_only: bool = False
    export_all: bool = False

    def sql_params(self) -> dict:
        if self.export_all and not self.report_only:
            raise ValidationFailed("Select reportable notes before exporting", code="report_not_selected")
        limit = MAX_EXPORT_ROWS if self.export_all else self.limit
        return {
            "note_query": self.q.strip(),
            "report_only": self.report_only,
            "note_limit": limit + 1,
            "note_offset": 0 if self.export_all else self.offset,
        }

    def read_page(self, rows) -> tuple[list[dict], bool]:
        if self.export_all and len(rows) > MAX_EXPORT_ROWS:
            raise ValidationFailed("Narrow the note search before exporting", code="report_export_too_large")
        limit = MAX_EXPORT_ROWS if self.export_all else self.limit
        return [dict(row) for row in rows[:limit]], len(rows) > limit
