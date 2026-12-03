# Round 4 internal clinic operations checkpoint

Baseline: `a913ba3a57fe37c7fb52e5b1fcdcb8e19f4cdcd3`, PR #10. Work uses synthetic data and the disposable PostgreSQL 15 operations schema.

## Note search and complete report output

Appointment, clinical and invoice workspaces search the text of notes inside the existing appointment, encounter or invoice permission boundary. Search is a literal, case-insensitive substring. Retracted text is excluded from search even for callers authorized to review the retained history. Each report continues to include only opted-in, accessible and current notes. Clinical team membership and the separate finance-share note permission still apply. The UI shows pages of 25, and complete print and CSV outputs reload all matching authorized notes together. Oversize exports above 2,000 notes require a narrower search.

Recorded-share summaries and movement details can print every row of their authorized server-side export. The print document repeats headers across pages and isolates signed amounts left-to-right. The page-level CSV and print actions are still available. Larger ranges respect the existing 10,000-row cap.

Three targeted PostgreSQL 15 cases passed, covering note search permission, retraction, membership, pagination and full export. Three Chromium scenarios passed for the appointment search and clinical workspace and share/CSV/print reconciliation. The compiled panel passed TypeScript, ESLint and all 168 frontend unit tests.
