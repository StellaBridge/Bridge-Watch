## test(backend): add route tests for parse quarantine, permission change notifications, provider latency and reconciliation

Closes #1776
Closes #1777
Closes #1778
Closes #1779

### Summary
Adds vitest route tests (Fastify `inject`, services mocked) for four backend route modules that had no coverage. 73 tests, all passing; lint and `tsc` are clean for the new files.

| Issue | Test file | Route module under test |
|---|---|---|
| #1776 | `backend/src/__tests__/routes/parseQuarantineRecords.routes.test.ts` | `parseQuarantineQueue.routes.ts` |
| #1777 | `backend/src/__tests__/routes/permissionChangeNotifications.routes.test.ts` | `permissionChangeNotification.routes.ts` |
| #1778 | `backend/src/__tests__/routes/providerLatencyComparison.routes.test.ts` | `providerLatency.routes.ts` |
| #1779 | `backend/src/__tests__/routes/reconciliation.routes.test.ts` | `reconciliation.ts` |

Only test files are added; no production code is changed.

### Note on the issue wording vs. the actual routes
The route files and endpoints named in the issues don't exist under those names in the repo, so the tests target the real routes and the new test files keep the names requested in the issues:

- **#1776** – Real endpoints are `GET /`, `GET /:id`, `POST /:id/retry` (replay) and `POST /:id/dispose` (discard) under `/api/v1/admin/quarantine`. Tests cover listing with parse error details, retry/dispose with the acting reviewer passed through for the audit trail, 404/400 paths, and 403 (wrong scope) / 401 (unauthenticated).
- **#1777** – Real routes are `POST /` (dispatch), `GET /` (history), `PATCH /:id/read` and `GET /stats` under `/api/v1/notifications/permission-changes`. Tests verify the dispatched payload shape for role-assignment changes, validation (400), and that unauthenticated callers are rejected. The route currently uses plain `authMiddleware()` with no superadmin scope, so a superadmin-only check can't be asserted without a production change.
- **#1778** – Real routes are `GET /comparison`, `GET /historical` and `POST /benchmark` under `/api/v1/provider-latency`. Tests cover the comparison payload (avg/p95/p99 present and ordered), the aligned multi-provider timeseries, empty-result handling and benchmark triggering. The route has no `providers=` filter and percentiles are computed in the service, so neither is asserted at the route level.
- **#1779** – Real routes are `GET /runs`, `GET /drift-summaries`, `GET /mismatches/:id`, `PATCH /runs/:id/triage` (resolution), `GET /latest/:assetCode` plus the ZK proof endpoints under `/api/v1/reconciliation`. Tests cover listing, query validation (400), triage updates with owner/note, 400s for invalid status/uuid/over-long note, 404 and 500 paths. The triage schema allows an empty note, so "400 on empty note" isn't asserted.

If the maintainers want the missing behaviours (superadmin-only history, `providers` filter, mandatory resolution note), those would be separate production changes.

### Testing
```bash
cd backend
npx vitest run --config vitest.unit.config.ts \
  src/__tests__/routes/parseQuarantineRecords.routes.test.ts \
  src/__tests__/routes/permissionChangeNotifications.routes.test.ts \
  src/__tests__/routes/providerLatencyComparison.routes.test.ts \
  src/__tests__/routes/reconciliation.routes.test.ts
npx eslint src/__tests__/routes/*.test.ts
npx tsc --noEmit
```
