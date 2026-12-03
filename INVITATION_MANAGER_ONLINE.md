# Online Invitation Manager

The authenticated panel runs as a separate Railway application service. It does not replace the public invitation website and serves only the files under `manager/` plus the manager API. The public website continues to use `node server.js`; the admin service starts with `node scripts/invitation-manager-public-server.js`.

## Railway configuration

Configure these variables on the manager service in the production environment:

- `INVITATION_TOKEN_SECRET`: Railway service reference to the existing website service's variable, `${{infinity-8-apotekku-web.INVITATION_TOKEN_SECRET}}`.
- `INVITATION_MANAGER_USERNAME`: administrator username.
- `INVITATION_MANAGER_PASSWORD_HASH`: scrypt password verifier generated from the administrator password; use the `scrypt$16384$8$1$...` format implemented in `lib/invitation-manager-auth.js`.
- `INVITATION_MANAGER_SESSION_SECRET`: at least 32 random bytes encoded as hexadecimal.
- `PUBLIC_BASE_URL`: HTTPS origin of the customer website, without a trailing slash.
- `NODE_ENV`: `production`.
- `PORT`: supplied by Railway at runtime.

Do not place plaintext admin passwords or any secret in repository files. No credential has a built-in default. The service refuses to start if any required secret or admin setting is absent or malformed. The token secret is referenced from the existing website service; it must not be replaced.

Use one production replica because login sessions are intentionally held in process memory. Restarting the service invalidates active logins. Invitation names and generated URLs are held in the page session only and must be exported before refresh or closing the tab. There is no database or browser storage.

## Local development

The existing localhost-only manager remains available with `npm run invitation-manager` at `127.0.0.1:4178`. To run the authenticated public-server variant locally, set the same required variables in the process environment and run `npm run invitation-manager:public`; outside production it binds only to `127.0.0.1`.

The manager service's static allowlist excludes the website, source files, scripts, environment files, guest CSV files, and generated output. Login uses an HttpOnly, Secure, SameSite=Strict cookie, in-memory session integrity, CSRF checks, and an in-memory login rate limit. No database or external authentication package is used.
