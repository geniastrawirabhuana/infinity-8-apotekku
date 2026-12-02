# Invitation token operations

The site remains stateless: invite tokens are AES-256-GCM authenticated ciphertext, and neither the website nor the generator uses a database or browser storage. New links use compact V2 tokens with a length-prefixed UTF-8 payload and fixed-width millisecond timestamps. Existing V1 JSON tokens remain resolvable with the same secret. A token carries a guest ID and name, its issue time, and the fixed expiry `2026-12-31 00:00 Asia/Makassar` (`2026-12-30T16:00:00Z`). Expired links resolve to the general invitation.

## Configure local development

Use Node.js 20 or newer. Generate a fresh 32-byte key directly in the local shell; do not paste it into source control, chat, or a guest file.

PowerShell:

```powershell
$env:INVITATION_TOKEN_SECRET = node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))"
$env:PUBLIC_BASE_URL = 'https://YOUR-PUBLIC-HOST'
npm start
```

`INVITATION_TOKEN_SECRET` must be exactly 64 hexadecimal characters. Do not reuse a development key in production. If a key is rotated, all links signed with the previous key stop resolving.

## Generate invitation links

Create `data/guests.csv` locally with UTF-8 content and the exact header below. Quote CSV fields containing commas, quotes, or line breaks.

```csv
guestId,guestName
G001,Guest One
G002,"Company, Example"
```

Set `INVITATION_TOKEN_SECRET` and `PUBLIC_BASE_URL`, then run:

```powershell
npm run invitations:generate
```

The generator writes `output/invitations.csv`. That directory and the source guest list are git-ignored. Treat the output as confidential, transfer it only through an approved channel, and remove it from shared devices after distribution. The output contains guest names and each guest's unique link. The generator reports only the number of generated links, never names or tokens.

## Railway

Run the Node service with `npm start`. Keep the existing production `INVITATION_TOKEN_SECRET` configured as a sealed Railway service variable; never rotate it as part of the V2 rollout. The local generator and Invitation Manager must use that same key through the approved protected local secret file. Set `PUBLIC_BASE_URL` to the final HTTPS public origin for the generator operator; it is not required by the web server. Never put either variable in frontend code. The server can serve the public site if the signing secret is absent, but token resolution then returns the generic invitation and token generation is unavailable.

The app has no persistent state. Its in-memory rate limiter resets on restart and is a basic abuse guard, not a durable quota. Stateless links cannot be individually revoked before the fixed expiry; forwarded links remain usable and do not prove the visitor's identity. RSVP stays in the browser and opens WhatsApp only after the visitor chooses to send it.
