# Task 35 — Windows preview commands (PowerShell-safe)

PR branch: `cursor/d010-ops-contracts-validation-95a4`  
Confirm tip with `git rev-parse HEAD` after pull.

```powershell
# 1) Verify clean or stash local work
git status

# 2) Fetch and switch without destroying local changes
git fetch origin cursor/d010-ops-contracts-validation-95a4
git switch cursor/d010-ops-contracts-validation-95a4
git pull --ff-only origin cursor/d010-ops-contracts-validation-95a4
git rev-parse HEAD

# 3) Launch disposable preview (Docker + demo dataset)
# Requires Docker Desktop running. Uses disposable Postgres — not production.
.\scripts\start_preview.ps1

# 4) Frontend unit tests (from beta-panel)
cd beta-panel
npm ci
npm test
npx tsc --noEmit
npm run build

# 5) Playwright (needs preview credentials in env — see repo preview docs)
# $env:BETA01B_RECEPTIONIST_LOGIN = "..."
# $env:BETA01B_RECEPTIONIST_PASSWORD = "..."
npx playwright test
```

Demo roles come from the synthetic dataset seeded by the preview stack. Do not use real patient data.
