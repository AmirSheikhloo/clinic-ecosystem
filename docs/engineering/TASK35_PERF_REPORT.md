# Task 35 — Performance evidence (WS28)

**Tip:** `515e447` (+ subsequent docs)  
**Environment:** disposable preview Postgres (demo profile ~10.5k appointments baseline) + Next panel `:50310` / API `:59275` on the Cloud Agent VM.

## Appointment-list SQL bench (`scripts/bench_appointment_list_100k.py`)

Synthetic CONFIRMED/CANCELLED rows inserted with a unique marker, timed, then deleted. No migrations.

| Profile | Extra rows | `count_all_tenant` median | `count_day_window` median | `page_day_limit_50` median | Artifact |
|---------|------------|---------------------------|---------------------------|----------------------------|----------|
| +1k | 1 000 | 0.9 ms | 1.1 ms | 1.1 ms | [`TASK35_BENCH_1K.json`](./TASK35_BENCH_1K.json) |
| +10k | 10 000 | 1.8 ms | 1.9 ms | 2.0 ms | [`TASK35_BENCH_10K.json`](./TASK35_BENCH_10K.json) |
| +100k | 100 000 | 6.4 ms | 7.5 ms | 8.2 ms | [`TASK35_BENCH_100K.json`](./TASK35_BENCH_100K.json) |

At ~110k total appointments, representative list/filter counts stay under ~10 ms median on this VM. No unapproved indexes added.

## Preview navigation medians (`e2e/tools/measure-perf.ts`)

Warm owner session, `REPEAT=3`, 1440×900. See [`TASK35_PERF_PREVIEW_MEDIANS.json`](./TASK35_PERF_PREVIEW_MEDIANS.json).

| Route | Median ms | BFF requests |
|-------|-----------|--------------|
| `/dashboard` | 43 | 0 (warm) |
| `/desk` | 99 | 3 |
| `/appointments` | 47 | 3 |
| `/patients` | 47 | 1 |
| `/catalog` | 45 | 2 |
| `/staff` | 49 | 1 |
| `/access` | 47 | 2 |
| `/audit` | 49 | 1 |

## BFF API warm medians (panel proxy, owner cookie)

See [`TASK35_PERF_API_MEDIANS.json`](./TASK35_PERF_API_MEDIANS.json).

| Endpoint | Status | Median ms |
|----------|--------|-----------|
| dashboard-day | 200 | 105 |
| appointments-mgmt | 200 | 50 |
| patients-dir | 200 | 7 |
| finance-invoices | 200 | 10 |
| waitlist OPEN | 200 | 7 |
| catalog-services | 200 | 5 |
| staff | 200 | 6 |

## Notes / remaining

- Bench script no longer inserts `CHECKED_IN` without arrival facts (DB CHECK).
- Further gains that need new indexes remain **B-MIG** (out of authorized scope).
- Numbers are machine-specific; compare only within this disposable stack.
