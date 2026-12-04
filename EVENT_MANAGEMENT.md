# INFINITY 8 — Event Management (WO-044, local development)

WO-044 lives on `feature/wo-044-event-dashboard-guestbook`. Do not merge, deploy, or run migrations against production before approval. The public website and admin remain separate Node services. Both use PostgreSQL through server-side `DATABASE_URL`; the browser never receives a connection string or token secret.

## Local setup

Use a dedicated development PostgreSQL database and a separate test database. PostgreSQL 18 is installed on the current workstation; the isolated WO-044 cluster is bound to `127.0.0.1:55433`, with its listener and port persisted in ignored `data/postgres-dev/postgresql.conf`. Its data is under ignored `data/postgres-dev/`. Never point development or tests to Railway's production database.

Copy `.env.example` into a Git-ignored local environment file and fill it **locally**. `DATABASE_URL` must point to the development database. `INVITATION_TOKEN_SECRET` must be a 64-character hexadecimal test secret for local UAT. Use a distinct test-only admin username, scrypt password hash, and session signing secret. Do not copy production secrets into test files. `PUBLIC_BASE_URL` for local UAT is `http://localhost:3000`; production must use its actual HTTPS origin. For the public server use `PORT=3000`; for the admin server use `PORT=4178`. In local development the admin binds to `127.0.0.1` only.

```powershell
$env:DATABASE_URL = 'postgresql://USER@127.0.0.1:55433/infinity8_dev'
npm.cmd run db:migrate
Remove-Item Env:DATABASE_URL
```

The migration runner skips applied versions recorded in `schema_migrations`. The SQL files in `db/migrations/` are append-only migration history. Check migration results and take a backup before any future production run.

Start the public server with `npm.cmd start` and the authenticated admin with `npm.cmd run invitation-manager:public`, each in a process whose environment contains the relevant variables. On the current workstation, synthetic local UAT configuration is in ignored `.env.wo044`; start using `node --env-file=.env.wo044 server.js` and `node --env-file=.env.wo044 scripts/invitation-manager-public-server.js` with `PORT=4178` for the second process. The synthetic admin password is stored in ignored `data/wo044-test-admin-password.txt`, never in Git or this document. Stop each process with Ctrl+C in its terminal; restart with the same commands. Do not run the old `invitation-manager` script for authenticated dashboard UAT.

After a computer restart, from this workspace run `powershell -ExecutionPolicy Bypass -File scripts/start-event-dev.ps1`. It starts the existing PostgreSQL cluster and the two application servers, and checks their health. It refuses to start another application instance if port 3000 or 4178 is already listening. The script does not create a database or seed data; use the same ignored `.env.wo044` and retain the existing cluster. If Windows denies starting PostgreSQL, run the command from an appropriately authorized local terminal and inspect `data/postgres-wo044.log` without sharing credentials.

Local URLs: `http://localhost:3000/` and `http://127.0.0.1:4178/`. The admin login uses the locally configured credentials. After login, the Invitation Manager can add up to 150 names, generate V2 links, copy links, and export URLs. The generated identity is registered in PostgreSQL in the same transaction before the link is returned. Full tokens are not stored in PostgreSQL; export the CSV before closing the page. New G001–G150 IDs skip codes already present in the active registry. Existing duplicate IDs remain distinguishable by their exact token digests and internal UUIDs.

For the approved final clean UAT, `.env.wo044` points to the separate `infinity8_clean_uat` database. The earlier `infinity8_dev` database is retained as the UAT archive, and `infinity8_test` remains reserved for automated tests. The clean database is initialized by migrations only; do not run the development seed against it. The existing UAT administrator credentials remain in the ignored local files described above. Use synthetic names, export generated URLs before closing the manager page, and test manual approval before switching to automatic publication.

If an API response is lost after registration, use **Buat Ulang URL Terdaftar**, then **Generate Token**, and export the resulting CSV. This issues a new URL for the existing registry identity without adding another guest row; earlier links continue to work. The old URL cannot be reconstructed because full tokens are not stored. A reused ID with a different name is rejected unless an authenticated name edit supplies the current valid token. Duplicate IDs are ambiguous even when the names match: automatic recovery rejects them unless an existing valid token identifies the exact record. Do not merge records based only on a matching ID or name. Migration `002_guest_token_claims` stores only token digests and claim snapshots for this recovery path; it does not store complete invitation URLs or tokens.

For an explicitly approved LAN UAT only, set `PUBLIC_BASE_URL` and `INVITATION_MANAGER_ALLOWED_LAN_ORIGIN` to the same exact `http://PRIVATE_IP:3000` origin on the local manager. Only private IPv4 addresses are accepted; the manager remains bound to loopback. Remove the LAN setting after UAT. Production requires an HTTPS origin and does not accept HTTP, even if the LAN variable is present.

The local UAT database currently contains duplicate G001–G005 records. Keep all records and exported links until the operator confirms which UUID and token belong together. Take and verify a fresh backup, review the ignored `data/wo044-integrity-audit.json` report and relationships, and approve a specific cleanup plan before deleting or merging anything. The optional `scripts/reset-event-dev.js` is a destructive full local UAT reset: it requires the exact loopback `infinity8_dev` target, a backup path in `WO044_VERIFIED_BACKUP`, a TTY, and typed confirmation. Creating the script does not authorize running it. A reset invalidates registry mappings for existing test links, so archive or retire the synthetic CSV separately after approval.

For a clean production initialization, provision a new empty database with a dedicated least-privilege application role and separate migration role, verify the database target, take an initial backup, and run the versioned migrations once. Verify the migration ledger, default manual publication settings, and zero rows in guests, RSVP, messages, token claims, and audit logs before starting services. Do not run the development seed or restore the UAT backup to production. Existing invitations must be imported with their exact tokens and reviewed individually where identities are ambiguous. Production provisioning, migration, and deployment remain subject to separate approval.

To attach old links, use the admin registry import with a UTF-8 CSV headed `guestId,guestName,invitationUrl`. Each legacy token is cryptographically validated against the same configured secret and matched to the CSV identity before registration. A two-column `guestId,guestName` import stores identities but cannot map old tokens; those guests cannot RSVP until an exact token mapping is supplied. Ambiguous or invalid rows must be resolved by the operator. Do not rotate the production token secret.

The unified public form requires a validated, registered personal token. Visitors without one may still browse the invitation and read published messages. RSVP updates one row per guest; an optional message creates a new row up to the configured quota. Manual publication is the default. A retry uses the same idempotency key, and the server serializes submissions per guest. Public wall responses contain only name, message, and timestamp, five per cursor page. Contact WhatsApp remains a separate optional communication channel.

## Testing and recovery

```powershell
$env:DATABASE_URL = 'postgresql://USER@127.0.0.1:55433/infinity8_test'
npm.cmd run db:migrate
Remove-Item Env:DATABASE_URL
$env:TEST_DATABASE_URL = 'postgresql://USER@127.0.0.1:55433/infinity8_test'
npm.cmd test
Remove-Item Env:TEST_DATABASE_URL
node --check app.js
node --check server.js
git diff --check
```

The database tests use synthetic guests and truncate **only the isolated test database**. Without `TEST_DATABASE_URL`, PostgreSQL integration tests are skipped; a green test run then does not prove persistence. `npm.cmd run db:seed:dev` prepares ten synthetic UAT links only when `NODE_ENV` is not production and the URL points to the dedicated loopback development database. The output goes to ignored `data/wo044-local-links.json`. The seed refuses to overwrite an existing file.

For a development backup, use `pg_dump -Fc` against the dedicated database and store the dump outside Git. Create a separate empty restore database, run `pg_restore`, then verify guest, RSVP, message, and settings counts. This was exercised on the local synthetic database. Stop writes during a production backup or use a consistent PostgreSQL snapshot. Do not treat Git rollback as database rollback. Before deployment, take a database backup, run migrations once, deploy both application services, and smoke-test with synthetic tokens. If application rollback is required, restore the previous code and use the compatible schema; restoring database contents requires a separate approved recovery decision.

When PostgreSQL is unavailable, invitation content remains readable but RSVP and guestbook endpoints return unavailable. The UI does not report a successful confirmation. No RSVP is buffered in memory.

## Production preparation (not executed)

Provision one PostgreSQL service inside the dedicated ApotekKU Railway project, with no public database domain. Use private networking between the web, admin, and database services if available. Configure distinct least-privilege application roles and a migration role. Set `DATABASE_URL` separately on the public and admin services; keep the existing `INVITATION_TOKEN_SECRET` exactly unchanged. Admin variables remain server-only. Run migration against production only after backup and explicit approval. Confirm both services' source commits, health checks, custom domain, SSL, and online admin login before allowing customer RSVP. Existing token links remain readable even before legacy registry import; RSVP for those links requires mapping.

No retention/deletion schedule is active. Panitia must approve a post-event retention policy before any automated deletion. In-memory rate limiting is per service instance; multiple replicas require shared rate-limit state before relying on a global quota. The current admin login session map is also process-local, so use one admin replica until a shared session design is approved. Railway subscription and actual resource pricing must be checked before creating a paid database.
