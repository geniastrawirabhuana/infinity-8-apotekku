# WO-052 Local UAT

This setup uses only the isolated PostgreSQL instance at `127.0.0.1:55433`.
The WO-052 demo database is `infinity8_wo052_demo`; automated tests use the
separate `infinity8_test` database. The launch scripts refuse non-local hosts
or ports. Do not point them at a production database.

## Prepare and seed the local demo

From the repository root, with the local PostgreSQL service running:

```powershell
node --env-file=.env.wo044 scripts/prepare-wo052-local-demo.js
node --env-file=.env.wo044 scripts/seed-wo052-local-demo.js
node --env-file=.env.wo044 scripts/set-wo052-demo-draft.js
```

The seed creates three synthetic invitations, two RSVP records, six published
messages, one pending message, one hidden message, published sample content,
and a local-only live rundown. It refuses to seed a second time and preserves
existing demo data. The draft fixture uses the repository's ApotekKU logo and
an inactive synthetic WhatsApp contact. No synthetic fixture is inserted into
production.

## Start public and administrator servers

Use separate PowerShell terminals. Default ports are 3000 and 4178. If they are
already occupied, choose unused local ports; these settings affect only this
development launcher.

```powershell
$env:WO052_WEB_PORT='3001'
node --env-file=.env.wo044 scripts/start-wo052-local.js web
```

```powershell
$env:WO052_WEB_PORT='3001'
$env:WO052_ADMIN_PORT='4179'
node --env-file=.env.wo044 scripts/start-wo052-local.js admin
```

Open the printed website and administrator URLs. Use the existing local UAT
administrator access file for login; do not use production credentials here.
In the administrator, choose **Pengaturan Website** to inspect draft and
published content, edit rundown/Maps/WhatsApp/logo settings, open the visual
draft preview, and publish to the local demo website. The published demo has
automatic WITA state calculation with one synthetic live agenda; the draft
contains an inactive sample WhatsApp number so no real contact is exposed.

## Run the complete test suite without skipped database tests

```powershell
node --env-file=.env.wo044 scripts/migrate-wo052-test-db.js
node --env-file=.env.wo044 scripts/run-wo052-tests.js
```

The test runner verifies the local host and port, directs all database tests to
`infinity8_test`, and strips unrelated invitation/admin credentials from the
test child process. It never targets the demo, Clean UAT, or production DB.

## Stop the local servers

Press `Ctrl+C` in each terminal running a WO-052 server. Existing processes on
ports 3000 and 4178 are not stopped by this setup.
