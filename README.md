# InTouch - The Actually Social Social Media

Open-source social media: text/image posts, stories, snaps, DMs — **chronological Forum, optional personalized For You, no ads**, with a freely choosable FactCheck/Explain/Ask AI (bring your own API keys, including local Ollama models).

## Purpose & Audience

A social media prototype for anyone who wants the strengths of Twitter (threads, replies), Instagram (stories, profiles), and Snapchat (snaps) combined — without an engagement-optimized algorithm, without ads, with self-directed, freely choosable AI assistance for putting posts into context. Intended for developers who want to experiment locally, self-host, or contribute. **Not a finished, production-ready product** — see [Open Items](#open-items).

## Features

- Forum lists posts from followed sources in publication order and marks when you're caught up
- Feed settings offers Classic, Reading and Entertainment looks, optional content filters and a Shorts switch. The choices belong to the account and appear in its data export.
- For You mixes picks from Forum with optional public sources. Swipe in Train or use the arrow keys to rate individual posts. The daily limit starts at ten minutes and can be changed in Feed settings.
- News collects original posts from followed Bluesky accounts at up to five local times per source. Each source can appear only in News, with optional Web Push for new editions. While you read, News checks only the latest edition's ID, delivery time and item count. Select **New edition** or **Edition updated** to load changes without losing your place to an automatic refresh.
- Text/image posts, reply threads, nested comments, comment likes
- Personal notifications for follows, comments, replies, likes, mentions, messages, and Snaps
- Stories (24h) and snaps (view-once) with "close friends" visibility
- In Snaps, red arrows mark outgoing Snaps and rounded squares mark incoming ones. Filled means unopened, outlined means opened. Unopened incoming Snaps always take priority in the list.
- A Snap is marked opened only after the media is shown. If the view confirmation fails, InTouch keeps just its ID and opening time for that account, retries on reconnect or reopening the app and ignores stale unread results. Pending confirmations expire after 24 hours. The sender's arrow changes only after the server confirms the view.
- Tap Send Snap to queue a photo or video, even offline, for friends already loaded on this device. A grey arrow shows "Sending…" or "Sends when online". Closing the camera is safe once the queue confirms the save. InTouch retries when connected with the same account open, not while the app is shut down. Tap "Not sent" to review the saved media, caption and recipients before resending or discarding. Older, upload-only entries have no local preview.
- Direct messages including group chats, realtime via Socket.io. The member count in the chat header opens the group sheet. The group's admin (its creator) creates 7-day invite links (up to 25 joins each, at most ten active), turns them off again and removes members; removing someone also turns off all links so a saved link cannot bring them back. Anyone can leave, and the longest-standing member becomes admin when the admin leaves. People who join later only see messages sent after they joined, and the chat shows who joined, left or was removed.
- A public landing page at `/` (English and German) for visitors. Installed apps open the login directly.
- Profiles (bio, avatar, own posts)
- Moderation: block, report
- Open registration for people aged 16 and over. Optional 30-day invitation links can be used by up to five friends and add a blue invitation badge. Newcomers see who invited them, start out following the inviter, and the inviter gets a follow notification. Group links (`/join#code=...`) show the group before anyone joins and put new accounts straight into it.
- Freely choosable FactCheck/Explain/Ask AI: bring your own provider configuration (OpenAI-compatible APIs including local Ollama, Anthropic), with an opt-in FactCheck transparency log

## Status

The core features have Vitest API tests and Playwright coverage. GitHub Actions applies the Prisma migrations to a fresh PostgreSQL service, checks TypeScript, runs API tests, and builds the workspace.

See [Open Items](#open-items) for known limitations and next steps.

## Architecture

- `apps/api` — Fastify + TypeScript + Prisma + PostgreSQL + S3-compatible storage (SeaweedFS)
- `apps/web` — React + Vite + TypeScript + Tailwind
- `packages/shared` — shared types/Zod schemas

```
code/
├── apps/
│   ├── api/    # Fastify backend (REST + Socket.io), Prisma schema/migrations
│   └── web/    # React frontend (Vite)
├── packages/
│   └── shared/ # shared TypeScript types and Zod validation schemas
├── docker-compose.yml  # local dev infrastructure (Postgres, SeaweedFS)
└── pnpm-workspace.yaml
```

Forum is ordered by publication time. Reading uses larger type and smaller previews. Entertainment shows the full frame. An optional format filter changes which Forum posts are shown.

For You is an opt-in tab alongside Forum and News. It selects up to six posts from 48 recent items with at most two per source. After the first two, selected public sources start to appear. Reading or Entertainment gives matching posts a 12-hour boost. Filtering by format is optional. More promotes the first hashtag or, for untagged posts, the account by 36 hours on the next visit. Less hides matches immediately and can be undone.

In Train, swipe right or press → to see more like a post. Swipe left or press ← to hide that post and lower the score of similar ones. Skip has no effect. The account stores up to 120 recent ratings as signed choices with identifiers for the post, creator, tags, topics and terms. It keeps up to 80 direct More and Less choices separately. The influence of a swipe halves after 32 newer ratings. Only its strongest matching feature counts for a given candidate. Training ignores common format and distribution tags such as #shorts and #fyp. Direct More and Less choices remain independent. Matching features contribute at most 60 hours of adjustment in either direction. On each public platform, one in three slots can surface a strong match with a slower age penalty, especially for less frequent videos. When eligible choices exist, every sixth spot leaves room for a recent post without a matching preference. Unrated posts on that platform appear before the examples already used in training. The client and API use the same scoring code. Viewing time, clicks, chat contents and private media are excluded from the profile. Reset in Train or Feed settings clears both kinds of feedback. Turning suggestions off preserves them.

Discovery draws from public Bluesky feeds, Mastodon trends and tag timelines, YouTube channel feeds and publicly shared video links. A server-only `YOUTUBE_API_KEY` enables YouTube Data API v3 charts for Germany and the US and batch checks for public video metadata. Travel and education use public category searches for recent videos where regional charts have few or no results. The server shares the video IDs from four category queries across readers for twelve hours and rechecks their public availability when refreshing the catalog. Chart results are cached for thirty minutes. Keep it in the server's .env.production and restrict it to YouTube Data API v3. Public catalogs are shared, refreshed on demand after ten minutes, and may serve cached posts for up to an hour during outages. No reader profile is sent to these feeds. Platform attribution and original links stay with each post. Loading a preview or opening the original may connect the browser to the media provider. Selected sources, hidden platforms, the Shorts filter and news-only Bluesky follows apply. The authenticated discovery endpoint returns 24 items per page with a nullable `nextPage`. Only a sample of each network is available.

The account-wide timer applies while For You or Train is open in a visible tab. The screen rounds the remaining time up to whole minutes. The API enforces the exact limit even after a feedback reset. It starts at ten minutes per day, can be set from one to sixty minutes, and resets at midnight UTC. The API keeps one current budget and a short-lived session per account. Leaving For You, opening feed settings or hiding the tab pauses the timer. External sites run outside the InTouch time limit.

Feed views use the same account, follows and visibility rules. Alternate clients can read and write /feed/preferences and read the chronological /feed?view=friends. The export includes native and external follows and feed settings. Federated identity, account migration between servers and importing those archives are future work. [Nostr protocol](https://nostrcg.github.io/devguide/protocol/overview/) · [Mastodon account migration](https://docs.joinmastodon.org/user/moving/)

Dependabot raises npm security PRs after repository alerts and security updates are enabled. The `Checks / check` job verifies migrations, types, tests and the production build. Playwright runs the critical flows in WebKit and Chromium against isolated PostgreSQL and S3 storage. Configure that job as a required status check in the default branch's GitHub ruleset to enforce passing checks before merges. Daily, manual and Dependabot runs also audit the npm lockfile.

The `InTouch service health` workflow checks public API readiness and the web page's entry bundle on a 15-minute schedule. It uses the production URLs by default. Override them for a self-hosted deployment with the GitHub variables `INTOUCH_READINESS_URL` and `INTOUCH_WEB_URL`. The same check requires a certificate-verified TLS 1.3 connection using X25519MLKEM768 to each configured endpoint and the default site's www alias. This tests server support. The negotiated group depends on the client.

The web client records Core Web Vitals (LCP, INP and CLS), media load durations and retries, API and upload outcomes, and counts of browser exceptions. Vitals use the entry route for the document visit. Request metrics use the route where the request started. Events contain a category for each route, a build SHA, a duration or count, and a fixed outcome. The collector stores daily aggregates for up to 30 days. It discards extra fields and the browser sends events without cookies. Browser support and network availability determine which measurements arrive.

Set `QUALITY_METRICS_TOKEN` in the API environment to read the aggregates. For example, send a bearer token in the `Authorization` header of `GET /system/quality?release=<build-sha>&days=7`. The report shows outcome counts, failure rates, average durations and approximate p75 upper bounds by route. Durations use milliseconds and CLS is unitless. The deployment script tags the web build with the Git commit SHA. When building manually, set `INTOUCH_RELEASE` to the full or abbreviated commit SHA before running Compose.

The maintenance workflow can merge a signed Dependabot security patch after **Checks** succeeds for the same commit, when the PR only updates `pnpm-lock.yaml` and includes a GitHub advisory. It requires a protected default branch with **Checks** required, GitHub Auto-merge enabled and a repository that permits squash merges. Package manifest changes, larger updates and application vulnerabilities remain in the regular review process. Repository automation and production deployment are separate.

### Profile pictures and Story covers

The authenticated `GET /media/:key?thumb=160` returns a centered 160 × 160 WebP. The API checks access to the original before every request, including cache hits. Saving a profile starts thumbnail generation. Existing uploads are processed on demand. The API shares concurrent requests and keeps up to 32 MiB of derivatives in memory. Restarting it requires no backfill. Animated uploads use a still frame for the circle. The original remains available in the large view.

On Forum, the client can preload up to twelve recent contact pictures from `GET /users/me/inbox-avatars` during idle time. This endpoint returns only image keys. Data Saver and 2G connections skip speculative preloading. The client uses the browser's private HTTP cache and keeps authenticated images out of the service worker cache. If a thumbnail fails, the circle tries the original once and then shows initials.

## Post-quantum messaging rollout

New direct messages, group messages and Snaps use AES-256-GCM for content. Each recipient device receives a separately wrapped content key through [HPKE](https://www.rfc-editor.org/rfc/rfc9180.html) with the [X-Wing draft](https://datatracker.ietf.org/doc/draft-connolly-cfrg-xwing-kem/), which combines X25519 and [ML-KEM-768](https://www.nist.gov/publications/module-lattice-based-key-encapsulation-mechanism-standard). Messages and Snaps have separate key-wrapping contexts. Device secrets stay in the browser's IndexedDB and are protected there by a non-exportable Web Crypto key.

Apply the Prisma migration and release the web and API together. Participants register a new device key when they open the updated app. The API requires new encrypted sends to cover the current device keys of every participant. Old clients need to refresh before sending. Each account keeps up to ten device keys. A device refreshes its key whenever it opens the app. When an eleventh device registers, a key that has gone unseen for 60 days is replaced, so abandoned browser data does not lock anyone out; if every key was used recently, the new device waits until the owner removes one. A replaced device registers again the next time it opens. Messages sent in between need that device's key and stay unreadable there. Previously delivered RSA ciphertext still opens on a device with its original key. Any unsent Snap left in the pre-upgrade queue needs to be composed again.

An account can register up to ten device keys. Clearing browser data or signing in on a new browser adds a key. **Settings › Security › Encrypted devices** lists them with a short code and the date they were last active. Members can remove keys they no longer use there, and the current device registers itself as soon as a slot is free. Removal only stops new content from being encrypted for that key. Content it already received stays readable on that device. A device that is still signed in registers again when it opens InTouch. Sessions cannot be revoked individually yet, but changing the password increments `authVersion` and signs out every other session. To lock out a lost device, change the password first and then remove its key.

The Snap outbox saves media and caption in IndexedDB before contacting the server, encrypted with a separate non-exportable Web Crypto key per draft. Account, recipient IDs and names, timestamps and delivery metadata remain locally readable. The key is stored in the same browser profile; this is not protection from someone controlling that profile. At upload, InTouch checks the selected accounts and uses the normal recipient encryption and verification checks. A lost final response reuses the uploaded ciphertext and request ID. Drafts are removed on success, discard or local account deletion, and expire after 24 hours (cleaned on the next queue check). Clearing site data loses pending Snaps.

Compare new security codes through a trusted channel. If a previously verified code changes, the client pauses sending to that contact until it is verified again. HPKE protects new content against passive collection for later decryption, subject to the security of the hybrid scheme. This version uses long-lived recipient keys and relies on verified key distribution and the application server for sender identity. Forward secrecy after device-key compromise, post-compromise recovery and cryptographic sender authentication require a reviewed session protocol. Existing plaintext and RSA history retain their original protection. Server-readable social content, routing metadata, browser security, classical certificate signatures and third-party services are outside the hybrid guarantee.

### Calls and Live Rooms

On supported browsers, each pair of participants establishes separate sending keys using X-Wing. A temporary call key protects the connection descriptions and ICE candidates. The receiving installation also needs its registered private device key to open the wrapped media key. The wrapping context includes the call ID, both parties, temporary keys, device fingerprints and direction. The relay checks membership and forwards sealed signals only between the participating sockets. The service still sees call invitations, participants, times, status and which device joined. Peers and the configured STUN service may learn network addresses.

Encoded transforms use [SFrame (RFC 9605)](https://www.rfc-editor.org/rfc/rfc9605.html), suite `AES_256_GCM_SHA512_128`. KIDs 1 and 2 separate audio and video. Opus and VP8 packetization headers are authenticated as metadata. Receivers reject duplicate or stale frames. Devices need WebRTC encoded transforms, Web Crypto, Opus and VP8 for video. Older clients must update. Calls fail closed if the protections cannot be installed and end on a signaling disconnect. A Live Room can include anyone admitted by its audience setting. Radio room text remains readable by the service.

Run `pnpm test` for the RFC example, replay, tampering, device and context checks. The browser test `e2e/tests/encrypted-calls.spec.mjs` uses local synthetic media, checks both directions, a nonparticipating tab, an unsupported client and a three-person room. The application protocol has not received an independent security audit.

**Storage note:** `minio/minio` is no longer pullable anonymously from Docker Hub/Quay (MinIO restricted distribution after their AGPL re-licensing). [SeaweedFS](https://github.com/seaweedfs/seaweedfs) is used locally instead as an S3-compatible object store (`docker-compose.yml`, service `storage`, port 8333).

## Prerequisites

Tested with:
- Node.js 20.15.1 locally and Node.js 22 in production. The image processor requires Node.js 20.9.0 or later.
- pnpm 12.8.1 (other 9.x/12.x versions should also work)
- Docker 29.x (for Postgres + SeaweedFS locally)

If `corepack`/`npx pnpm` fails with a signature error: `curl -fsSL https://get.pnpm.io/install.sh | sh -` installs pnpm via the official installer instead of corepack.

## Installation & Quickstart

```bash
# Start infrastructure (Postgres + SeaweedFS S3 gateway)
docker compose up -d

# Install dependencies
pnpm install

# Create .env files (see "Configuration" below for the values)
cp apps/api/.env.example apps/api/.env
cp apps/web/.env.example apps/web/.env

# Apply the DB schema (run from the project root)
pnpm --filter @app/api prisma:migrate

# Start the API (terminal 1, from the project root)
pnpm dev:api

# Start the web app (terminal 2, from the project root)
pnpm dev:web
```

Web app: http://localhost:5173, API: http://localhost:4000

These steps were run repeatedly during development and work with the versions listed above.

## Configuration

Both apps load their configuration from `.env` files (see `apps/api/.env.example` and `apps/web/.env.example`). **These files only contain placeholders, no real secrets.**

`apps/api/.env`:

For non-local deployments, generate independent secrets (for example, run `openssl rand -hex 32` three times) and set `JWT_SECRET`, and `AI_KEY_ENCRYPTION_SECRET` to the three outputs. The API refuses known placeholders and secrets shorter than 32 characters when `NODE_ENV=production`.

| Variable | Purpose | Example/placeholder |
|---|---|---|
| `DATABASE_URL` | Postgres connection string | `postgresql://app:app@localhost:5432/app` (dev default from `docker-compose.yml`) |
| `JWT_SECRET` | Signing key for auth cookies | **Must be replaced with a long random string before any real deployment** |
| `AI_KEY_ENCRYPTION_SECRET` | Key used to encrypt stored AI API keys (AES-256-GCM) | **Must be replaced before any real deployment** |
| `BOOTSTRAP_INVITE_CODE` | One-time invite used only to register the first account in a fresh database | **Set a random value of at least 32 characters; remove it after the first account is created** |
| `OPENROUTER_API_KEY` | Optional shared key for the default OpenRouter Free provider; users can also add personal keys in AI Tools | Leave empty to require each user to provide a key |
| `OPENAI_API_KEY` and `OPENAI_MODEL` | Optional shared OpenAI provider ("InTouch AI") for every member; it becomes the default for members who were still on the shared free default. `OPENAI_MODEL` is the model ID (default `gpt-6-luna` in `compose.production.yaml`) | Set the key to enable it |
| `RESEND_API_KEY` and `AUTH_EMAIL_FROM` | Sends one-time password-reset links through Resend; the sender domain must be verified with Resend | Configure both to enable password reset |
| `PORT` | API port | `4000` |
| `CORS_ORIGIN` | Allowed frontend origin | `http://localhost:5173` |
| `NODE_ENV` | Environment | `development` |
| `S3_ENDPOINT`, `S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | S3-compatible object storage (SeaweedFS in the dev setup, without real auth) | see `.env.example` |

`apps/web/.env`:

| Variable | Purpose |
|---|---|
| `VITE_API_BASE` | Base URL of the API the frontend talks to |

## Production Deployment (Hetzner)

The repository includes a single-server Docker Compose deployment for a small deployment. It uses Caddy for HTTPS, PostgreSQL and media storage on private Docker networks, and persistent Docker volumes. This is not high availability: keep off-server backups and monitor disk space. The bundled SeaweedFS S3 gateway has no authentication and is intentionally not published to the internet; for a public launch, use authenticated object storage such as Hetzner Object Storage and set its endpoint and credentials in `.env.production`.

1. Create an Ubuntu 24.04 server at Hetzner. Allow inbound TCP `22`, `80`, and `443`, plus UDP `443` for HTTP/3. Do not expose PostgreSQL `5432` or SeaweedFS `8333`. Point DNS records `A intouchsocial.com`, `A www.intouchsocial.com`, and `A api.intouchsocial.com` to the server's public IPv4 address. Only add `AAAA` records if IPv6 is configured and reachable.
2. Install Docker Engine and the Docker Compose plugin using Docker's official Ubuntu instructions. Clone this repository on the server and enter the project directory.
3. Create the private production environment file and generate separate random values for `POSTGRES_PASSWORD`, `JWT_SECRET`, and `AI_KEY_ENCRYPTION_SECRET`:

	```bash
	cp .env.production.example .env.production
	chmod 600 .env.production
	openssl rand -hex 32
	```

	Run `openssl rand -hex 32` separately for each value. Paste the outputs directly into `.env.production`; never commit or share that file. Set `ACME_EMAIL` to an address you control. The default `S3_ENDPOINT` uses the private, single-server SeaweedFS service. `OPENROUTER_API_KEY` is optional. Configure `RESEND_API_KEY` and a verified `AUTH_EMAIL_FROM` to enable password-reset email.
4. Build and start the stack:

	```bash
	docker compose --env-file .env.production -f compose.production.yaml up -d --build
	docker compose --env-file .env.production -f compose.production.yaml ps
	curl https://api.intouchsocial.com/health
	```

	Caddy obtains and renews HTTPS certificates after DNS resolves and ports `80`/`443` are reachable. The API applies Prisma migrations before it starts. On the first boot, open `https://intouchsocial.com/register` to create the first account.

5. Before inviting friends, configure automated off-server backups for both PostgreSQL and uploaded media, test restoring them, and monitor disk space and container health. Docker volumes survive container replacement but are not backups. Deploy pushed `main` updates with `./scripts/deploy-production.sh`. It builds the API and web client from a clean Git archive so files left behind by earlier releases cannot affect the build. Compose keeps the existing project directory, `.env.production` and volumes. The script notifies connected users before the rollout and again after the health checks pass. The first rollout of this announcement feature necessarily bootstraps without a notice. Take a database backup before releases that change Prisma migrations.

The frontend is built with `PUBLIC_API_URL` (default `https://api.intouchsocial.com`) and the API allows `CORS_ORIGIN` (default `https://intouchsocial.com`). If you use different hostnames, update both values, the site names and the API address inside the `Content-Security-Policy` in `Caddyfile`, then rebuild. The policy allows scripts from the app's own origin plus the one inline theme script in `apps/web/index.html` (by hash; `pnpm --filter @app/web test` fails when they drift apart) and never `eval`. The example deployment is a single VPS; it does not provide redundancy, or automated off-site backups.

## Public registration and moderation

Anyone can sign up. New participants confirm they are at least 16 years old and accept the community rules before sharing. Have the minimum age wording reviewed for your jurisdiction. A blue check marks accounts that joined via an invitation, including the original invite-only members.

Set the public operator and contact values in the production environment file with the `LEGAL_*` keys from the example. The web routes are `/imprint`, `/privacy`, `/community` and `/delete-account`. Keep the site's operator details current and confirm the privacy notice covers your actual hosting, backup retention and service providers.

Grant the moderation role to an existing account from the production server with:

```bash
docker compose --env-file .env.production -f compose.production.yaml exec -T api \
  node --import=tsx dist/setModerator.js grant <username>
```

Without `RESEND_API_KEY` and `AUTH_EMAIL_FROM`, **Forgot password?** tells people to contact the operator. Issue them a single-use link that expires after 30 minutes, once you have confirmed who is asking:

```bash
docker compose --env-file .env.production -f compose.production.yaml exec -T api \
  node --import=tsx dist/createResetLink.js <username or email>
```

Open the queue as a moderator and process a synthetic post reported from a separate account. Verify that only authorized moderators can decide it, and that both the author and reporter can see the decision. GitHub CI runs this exercise in both mobile browser profiles and checks the denial of moderation access to ordinary users. Have a designated operator monitor the queue and respond to reports and appeals via the published support address.

InTouch Social is the intended store listing name and InTouch is the in-app short name. Check both versions for similarity in the launch markets before filing or submitting the store listings. The repository currently ships a PWA. TestFlight requires a signed iOS build and an App Store Connect team. Play testing requires a signed Android App Bundle and Play Console access. Prepare automated filtering for publicly shared content, native permissions and privacy declarations, review credentials, age rating and encryption disclosures before submitting builds for review. Keep working account deletion available on the public website for Play Console.

## Web Push Notifications

Browser push is optional and requires VAPID keys. Generate a key pair with `pnpm --filter @app/api exec web-push generate-vapid-keys`, then set `WEB_PUSH_PUBLIC_KEY`, `WEB_PUSH_PRIVATE_KEY`, and `WEB_PUSH_SUBJECT` in the API environment (or `.env.production`). Keep the private key secret. Rebuild/restart the API after changing these values. Message and Snap contents are never included in a push alert.

Deploy migration `20261217120000_push_encryption`, the API, the web build and its service worker together. The nullable column holds an installation public key. An opted-in browser registers it on opening the updated app. The API pads and seals alert details, including deep links and tags, with X-Wing HPKE for that installation. The same-origin worker reader `/push-crypto.js` uses a separate IndexedDB key that the client clears on sign-out. Missing keys, invalid ciphertext and old installations give a generic alert. The API creates the alert and knows its details. Web Push still uses the platform's transport and VAPID signatures. Providers can observe delivery timing and endpoints.

On Android, users can enable push from **Notifications** and allow the browser prompt. On iPhone/iPad (iOS/iPadOS 16.4+), users must open InTouch in Safari, choose **Share → Add to Home Screen**, open the installed web app, then enable push from **Notifications**. Push requires HTTPS and a browser with Web Push support.

## Usage

Open `http://localhost:5173/register` to create an account. Members can create optional invitation links from **Invite friends**. Each link works for up to five signups, expires after 30 days, and members may have up to 100 active links. Share links manually. Then post and follow others from the feed. Each user gets an **OpenRouter Free** provider by default under **AI Tools**; it uses OpenRouter's free-model router and requires either `OPENROUTER_API_KEY` on the server or a personal API key. Users can also configure other providers, such as a local Ollama instance at `http://localhost:11434/v1`.

## Tests, Typecheck & Build

```bash
# TypeScript type-checking per package
pnpm --filter @app/shared typecheck
pnpm --filter @app/api typecheck
pnpm --filter @app/web typecheck

# Production build
pnpm build
```

Run API tests with `pnpm test`. Browser tests live in `e2e/` and use a separate local test database.

## External Services & Costs

- **No required third-party services.** Postgres and SeaweedFS run locally via Docker, free of charge.
- **AI tools:** When the operator sets `OPENAI_API_KEY` and `OPENAI_MODEL`, every member gets **InTouch AI** (OpenAI, shared key) as the default provider; otherwise OpenRouter Free is configured by default and needs a shared `OPENROUTER_API_KEY` or a personal API key. Provider policies apply to submitted content. Users may instead configure a local Ollama model or another provider. Personal API keys are stored encrypted server-side.

## Data Handling

**What this software stores (when self-hosted)**, locally in your own Postgres database and S3 storage — none of it leaves your own server except where explicitly stated below:
- Account data (email, username, password hash, bio, avatar)
- Posts, comments, stories, profile details, general social activity, and their media are server-readable and are not end-to-end encrypted
- New Snap image and caption content is encrypted in the sender's browser; Snap sender/recipient identities, delivery times, expiry, and viewed status remain server-readable
- New direct/group message content is encrypted in the sender's browser; older messages retain their original format. Message metadata and device public keys are server-readable. Device private keys stay in browser IndexedDB (see [Open Items](#open-items))
- Call event details and device public keys. The service does not record encrypted call media or store session descriptions.
- Optional browser push subscriptions, including a delivery endpoint and public key. The browser's notification service relays alerts.
- Uploaded images (in the configured S3-compatible storage)
- Invitation token hashes and inviter/group/expiry/redemption metadata; raw invite codes are only returned once to the creator and are not stored. Group link previews show the inviter, group name and member count to anyone holding the link
- User-configured AI provider settings; personal API keys are stored AES-256-GCM encrypted and never returned to the client in plaintext. A shared OpenAI or OpenRouter key, if configured, remains in the server environment.

**What is sent to third parties:** when a user actively triggers Fact-check/Explain/Ask on a post, the post text (plus author and timestamp) is sent to the selected AI provider. The default provider is InTouch AI (OpenAI) when the operator configured it, otherwise OpenRouter Free, unless the user selects another provider. When "share anonymously" (fact-check transparency log) is used, a generated summary is additionally stored server-side and shown to other users.

Running this software (self-hosting) carries its own data-protection obligations toward your users depending on your jurisdiction (e.g. GDPR) — this is not covered by this repository and is the responsibility of whoever operates it.

## Common Issues

- **`pnpm approve-builds`/`ERR_PNPM_IGNORED_BUILDS`**: pnpm blocks native build scripts (Prisma, argon2, esbuild) by default. Already allow-listed via `allowBuilds` in `pnpm-workspace.yaml`.
- **`ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION`**: pnpm blocks very recently published packages by default. Already disabled via `minimumReleaseAge: 0` in `pnpm-workspace.yaml`.
- **MinIO image not pullable**: see the note above — SeaweedFS is used instead.
- **`corepack`/`npx pnpm` fails with a signature error**: see "Prerequisites" — use the official pnpm installer instead of corepack.
- **AI provider request fails**: the error message shows the requested URL and the provider's HTTP status/response body — usually a typo in the base URL or model name (e.g. for Ollama: correct port `11434`, model name exactly as in `ollama list`, watch case-sensitivity).

## License

The project's original code is licensed under **GNU Affero General Public License v3.0 only (AGPL-3.0-only)**. See [`LICENSE`](LICENSE) for the SPDX identifier and the complete license text. This license does not replace the licenses of third-party dependencies or grant rights to material the project authors do not own.

## Third-Party Components / Dependency Licenses

Run `pnpm -r licenses list` after installing the locked dependencies on each target platform. The API uses `sharp` (Apache-2.0). The prebuilt `@img/sharp-libvips` package for macOS arm64 reports LGPL-3.0-or-later. Native binaries and their bundled notices depend on the target platform.

The transitive build-data dependency `caniuse-lite` reports CC-BY-4.0. Its upstream project says the data is from [caniuse.com](https://caniuse.com/) and is available under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). If redistributing that data or an artifact containing it, attribute the source as caniuse.com, link the license, and identify modifications as required by the license. The dependency package includes its license text.

This automated metadata check does not replace a legal license review, verify every dependency's bundled notices, or cover future package versions. Redistributing built bundles may require shipping third-party license notices.

## Contributing

Contributing guidelines to follow. The project is deliberately open to suggestions on architecture and product principles.

## Open Items

Known limitations and next steps before this project should be run in production or made public:

**Security & Privacy**
- Direct and group messages and Snap media/captions use the versioned encryption described in [Post-quantum messaging rollout](#post-quantum-messaging-rollout). Historic unencrypted content and social feed content are server-readable.
- Device private keys are browser-local with no recovery or history transfer. Public keys are distributed by the server; users must compare fingerprints through another trusted channel to detect key substitution. E2EE does not protect against compromised devices, malicious served client code, or unverified keys.
- `/media/:key` now requires authentication and checks access against upload ownership and the referenced post/story/snap visibility; responses are marked private/no-store. Keep the S3 service itself private in production.
- Uploaded files that are never attached to a post, story, snap, message, mix, or avatar do not yet have an orphan cleanup policy. Custom page backgrounds keep their upload key only in browser storage, so the server must learn about those references before a sweep may delete unreferenced uploads. Snaps rejected after upload ("Not sent") also leave encrypted orphans behind.
- Invite creation is capped at 100 active links per account. A global limit of 600 API requests per minute applies per IP address for visitors and per account and connection for signed-in people, with a 6,000 per minute ceiling for one address, so shared networks (campus, carrier NAT) do not throttle each other. Stricter limits for registration, login and password resets run in memory, so they apply per API instance and reset on restart. A multi-instance deployment needs a shared limiter.

**Moderation**
- Moderators handle reports from **Settings → Reports → Open moderation queue**. A moderator can close a case, record a warning or remove reported InTouch content. Both parties can see the result and the operator can review objections received through support. For staffing, automatic filtering and store requirements, see the public registration and moderation notes.
- No automated action on repeated reports (e.g. shadow-ban, temporary suspension).
- Groups have a single admin who manages links and members. The role passes to the longest-standing member when the admin leaves or deletes their account, but there is no way to hand it over on purpose, to appoint several admins or to ban someone beyond removal plus turning links off. Treat group links like a shared password.
- Messages are encrypted for every member's device, so a member without a registered device key (for example someone who joined through a link but never opened the app) makes sending fail for the whole group until an admin removes them. The chat names who is still missing a key, but the member list does not flag them yet.

**Infrastructure**
- The cleanup job for expired story/snap media currently runs as a simple `setInterval` in the API process — for multi-instance deployments this should become a dedicated, coordinated worker/cron job.
- SeaweedFS runs without auth in the dev setup; Docker Compose binds its port and Postgres to loopback. Production needs private storage networking and real credentials.
- Postgres still uses the development-only `app`/`app` credentials. Do not expose this dev configuration to an untrusted network.

**Product/Legal**
- No age verification or minor-safety measures.

**Other**
- Reply threads currently show only one level (direct replies), not a full nested reply tree.
- No retry/backoff on failed AI provider requests (single attempt, the error is surfaced directly to the user).
