# Reception capacity policy — PO decision

- Manual staff appointments are queue entries. Any number may share a service, practitioner, resources and scheduled time. No overlap acknowledgement or additional overbooking permission is required for otherwise authorized staff.
- Manual staff appointments do not consume online capacity and online appointments do not constrain staff appointments. Online opening hours apply to online bookings only.
- ONLINE_WEB and ONLINE_BOT share the same ONLINE capacity pool and database exclusion constraint. The same online resource/time cannot be reserved twice; online holds and expiry retain existing rules.
- Service/practitioner eligibility, tenant isolation, ordinary scheduling permissions, appointment lifecycle rules and idempotency remain mandatory.
- Applies to manual creation, grouped creation, rescheduling and permitted status correction.
- Integration evidence includes 600 simultaneous-time manual entries on one synthetic patient and web/bot exclusion; actual web and bot UI integration is outside the internal panel scope.
