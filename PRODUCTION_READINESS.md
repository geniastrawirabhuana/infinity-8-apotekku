# WO-045 production readiness (local preparation)

This document describes a future release. Do not run these commands against Railway until production provisioning, cost, and deployment receive separate approval.

## Database roles

Run `db/provisioning/001_roles.sql` as the owner of a **new, dedicated, empty** database. The file creates three `NOLOGIN` group roles; it contains no passwords. Create three distinct login identities through an operator-controlled secret channel, grant each its corresponding group role, and put only the private connection URLs in the relevant Railway service variables. Do not reuse the local UAT credentials. Run `npm run db:migrate` once using the migration login, then run `db/provisioning/002_grants.sql` using that same login. The migration login owns schema objects; application logins must not be members of the migration role.

| Object | Website role | Admin role | Migration role |
| --- | --- | --- | --- |
| `guests` | SELECT | SELECT, INSERT, UPDATE | owner/DDL |
| `guest_token_claims` | SELECT | SELECT, INSERT | owner/DDL |
| `event_settings` | SELECT | SELECT, UPDATE | owner/DDL |
| `rsvp_responses` | SELECT, INSERT, UPDATE | SELECT | owner/DDL |
| `rsvp_idempotency` | SELECT, INSERT | none | owner/DDL |
| `guestbook_messages` | INSERT; quota via function | SELECT, UPDATE | owner/DDL |
| `public_guestbook_messages` | SELECT published only | none | owner/DDL |
| `count_active_guest_messages(uuid)` | EXECUTE | none | owner/DDL |
| `admin_audit_logs` | none | SELECT, INSERT | owner/DDL |
| `schema_migrations`, schema DDL | none | none | owner/DDL |

The website role cannot read pending guestbook messages directly. The security-definer quota function counts active messages for one UUID, and its `search_path` is fixed. Neither application role receives DELETE, TRUNCATE, or CREATE. Both application roles need only CONNECT and schema USAGE. Avoid a PostgreSQL superuser for either application. Keep database port private. The local source creates a pool of at most five connections per process; with one web replica and one admin replica allow at least ten application connections plus migration, maintenance, and monitoring headroom.

## Migration sequencing

The runner obtains a session-level PostgreSQL advisory lock before checking `schema_migrations`. All three WO-044 migrations retain their original filenames and ledger keys; `003_public_guestbook_access.sql` adds the read-only published view and quota function needed for database privilege separation. Each migration file executes in its own SQL transaction. On failure the runner rolls back, releases its lock, and exits nonzero. Never run the migration login inside a public service. Back up the production database first, then run one controlled migration job and inspect the ledger before deploying applications. A concurrent invocation waits on the advisory lock and skips versions already recorded.

## Proxy and health

Railway documents `X-Real-IP` as the client IP header at its public edge. In production, set `TRUST_RAILWAY_PROXY=1` only after confirming the application socket peer is an internal Railway proxy address. The helper accepts this header only when the peer is private and the value is one valid IP; arbitrary forwarded headers and public direct peers are ignored. Without that opt-in, rate limits use the socket peer and can group visitors behind the edge. The login also retains its global limiter. For more than one replica, replace process-local rate-limit and admin-session maps with shared state before scaling.

Both applications expose `GET /healthz` as a process liveness probe. It returns `ok` without credentials or database details; it does not certify database readiness. Check readiness separately with authenticated admin operations and synthetic RSVP during release validation. A database outage must not be reported as a successful RSVP.

## Local evidence and production gates

Local role tests used a separate `wo045_readiness` database with test-only login roles. Local concurrent migration and failure probes used a separate `wo045_migration_concurrent` database. The WO-044 clean UAT, archive, and automated test databases were not reset for this work. Before production: verify the Railway plan and cost, private database networking, managed backup/restore, exact token-secret parity, admin HTTPS origin compatibility, proxy address behavior, and the approved source SHA. No production migration, role provisioning, or deployment was performed here.
