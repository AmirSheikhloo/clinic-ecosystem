# Windows acceptance corrections

## Baseline and scope

The branch baseline for this batch is `255c23c8737aab1f78d0d2b56565fa816c7fbc07` on PR #10. The disposable acceptance profile remains the manual review environment. Its patient, practitioner, staff, service, department, item, room and device targets are unchanged. The new walkthroughs reuse existing appointments. The load profile and official migration order are unchanged.

## Evidence and limits

| Issue | Implementation and evidence |
| --- | --- |
| UI-01, UI-02 | The shared financial pill owns a single warning icon and two sibling actions. Chromium exercises pointer, keyboard and touch, checks the badge geometry and compares the two appointment tables. The approved terminal appointment badge behavior is covered separately. |
| UI-03 | Notifications use the upper-left of the workspace and enter the active dialog in a dedicated area below its header. Dismissal pauses during hover or keyboard focus. The browser exercises the clear-filter undo, a successful note, a recorded payment and a session warning. |
| UI-04 | The schedule table shell, column headers and pagination remain mounted. Stale results are marked and inert while the latest query resolves. Chromium measures table height and the lower dashboard position while two searches are pending and verifies the latest result, in-table empty state, error retry and undo. |
| UI-05 to UI-09 | Appointment notes preserve report visibility, search, history and export. The section, search and editor open separately, with draft protection when the appointment closes. The appointment facts share a label/value structure. Appointment and financial selectors use the existing viewport-aware component, with Escape handled before the drawer. |
| UI-10 to UI-17 | The primary figure follows the posted ledger state, and the accounting disclosure preserves amounts and references. The transaction history distinguishes receipts, patient credit, adjustments and actual refunds. Allocation reversals remain in the accounting disclosure. Payment methods are equally prominent, and empty histories are omitted after a successful read. |
| UI-18, UI-19 | Operational cards keep their existing role boundaries. Cash-shift variance is labeled as closed-shift history because this projection carries no resolution status. Dashboard balances and on-screen aging use exact Toman formatting even for values beyond JavaScript's safe integer range when the API provides decimal strings. Established accounting exports remain explicitly labeled in IRR. |
| FIN-01 | An authorized operator can inspect a tariff and create exactly one active draft for an eligible standalone future appointment. Draft creation uses the established checkout persistence and audit path. Posting and receiving remain separately authorized. PostgreSQL 15 covers concurrent requests, replay, a changed quote, denied roles, the required cash shift and payment. A completed or past appointment without evidence of the agreed historic price remains blocked. A restricted financial view cannot establish the absence of a related invoice. |
| AUTH-01 | Access expiry comes from the verified credential. The configured acceptance token and cookie live for 900 seconds. A real diagnostic run with a 5-second token returned five successful requests and then 401 twice despite a request every second. The panel warns before expiry and supports retry after a transient permission-check failure. Shift-long renewal, idle/absolute policies and refresh-family revocation require the approved session protocol described by specification clauses 248–251. No new credential or TTL was introduced. |

## Financial reconciliation

| Scenario | Original receipt IRR | Actual refund IRR | Net attributed IRR | Net allocation IRR | Invoice-line outstanding IRR | Refund due IRR |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Synthetic POS partial refund | 380,000 | 100,000 | 280,000 | 280,000 | 100,000 | 0 |
| FIN-12 after full allocation reversal | 750,000 | 57,000 | 693,000 | 0 | 750,000 | 693,000 |

A clinic-wide receipt or the patient's available credit cannot be labeled as the external payment for one service. The drawer uses amounts attributed to the selected line. Insurance remains informational. No adjustment to historical commission facts or pricing rules is part of this batch.

## Open contract decisions

- Identify an authoritative recorded price when the historic appointment has no invoice. The application must not price those services from the current catalog.
- Approve and implement the refresh protocol and policy limits for a staffed workstation. Establish independent idle and absolute expiration, atomic refresh-family handling and administrative revocation before attesting shift continuity.
- Complete visual acceptance on the Product Owner's Windows device. Repository CI and isolated Chromium are recorded separately from that acceptance.
