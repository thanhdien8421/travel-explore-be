# Travel Explore Backend

REST API for Travel Explore, a place-discovery app for Ho Chi Minh City.
Live: https://travel-explore-be.vercel.app (interactive docs at [`/api-docs`](https://travel-explore-be.vercel.app/api-docs)).

## Tech stack

- Node.js (ESM) + TypeScript, Express 5
- Prisma 7 (`prisma-client` generator, `@prisma/adapter-pg`) on Supabase PostgreSQL
- Supabase Storage for images (signed upload URLs)
- JWT auth (HS256, 7-day tokens), bcrypt password hashing
- Optional AI: Gemini review summaries, semantic search via `ai-server/`

## Features and endpoints

Full request/response docs are in Swagger (`/api-docs`). In short:

| Area | Endpoints | Who |
| --- | --- | --- |
| Auth | `POST /api/auth/register`, `POST /api/auth/login` (rate-limited) | public |
| Places | `GET /api/places`, `GET /api/places/:slug`, `GET /api/places/:slug/reviews`, `GET /api/places/:slug/summary`, `GET /api/places/search-ai` | public |
| Place submission | `POST /api/places/submit` (created as PENDING) | logged in |
| Reviews / visits | `POST /api/places/:placeId/reviews`, `GET/POST /api/me/visits`, `DELETE /api/me/visits/:placeId` | logged in |
| Travel plans | `/api/plans`, `/api/plans/:id`, `/api/plans/:id/items` | logged in |
| Bookings | `POST/GET /api/bookings`, `DELETE /api/bookings/:id` | logged in |
| Profile | `PUT /api/users/profile`, `PUT /api/users/change-password`, `GET /api/users/stats`, `GET /api/users/reviews` | logged in |
| Partner | `POST /api/partners/register` (public lead form); `/api/partner/stats`, `/api/partner/places`, `/api/partner/bookings` | PARTNER |
| Contributor | `/api/contributor/stats`, `/api/contributor/places` | CONTRIBUTOR |
| Admin | `/api/admin/places` (CRUD, approve/reject/restore, AI summary, stats), `/api/admin/users`, `/api/admin/partners`, `/api/admin/bookings` | ADMIN |
| Uploads | `POST /api/upload/signed-url`, `PATCH/DELETE /api/upload/image/:id` | owner or ADMIN |
| Geocoding | `GET /api/geocode/search?q=`, `GET /api/geocode/reverse?lat=&lon=` (Nominatim proxy for the map picker; some VN networks cannot reach openstreetmap.org) | logged in |
| Reference data | `GET /api/categories`, `GET /api/wards`, `GET /health` | public |

Partners and contributors can also `GET`/`PUT /api/admin/places/:id` for places **they created**.

Roles: `USER`, `CONTRIBUTOR`, `PARTNER`, `ADMIN`. Registration always creates `USER`; promote accounts from the admin Users screen (`PATCH /api/admin/users/:id/role`). The first ADMIN has to be set directly in the database.

## Getting started

```bash
npm install
cp .env.example .env   # or create .env, see below
npx prisma generate
npm run dev            # http://localhost:8000
```

There are no migrations or seed scripts in this repo: it runs against the existing Supabase database. Generate types with `npx prisma generate`. Do not run `prisma migrate` against the shared database.

### Scripts

| Script | What it does |
| --- | --- |
| `npm run dev` | Start with hot reload (`tsx watch src/index.ts`) |
| `npm run openapi` | Regenerate `src/config/openapi.generated.ts` from the `@swagger` JSDoc in `src/routes` |
| `npm run build` | `openapi` + `tsc` to `dist/` |
| `npm start` | Run the compiled server |
| `DEMO_PASSWORD=... npm run demo:accounts` | Create or reset `{admin,partner,contributor,user}@travelexplore.com` with that password |
| `npm test` | Fast API tests with **no database** (auth, role guards, validation, CORS, docs) |
| `DEMO_PASSWORD=... npm run test:e2e` | End-to-end flows for every role against a running API (see [Testing](#testing)) |
| `npm run data:health` | Report broken image links, oversized images, places without coordinates. Add `-- --apply` to fix them |

## Environment variables

| Variable | Required | Notes |
| --- | --- | --- |
| `DATABASE_URL` | yes | Supabase Postgres URL. On Vercel use the pooler connection string. |
| `JWT_SECRET` | yes | Long random string. The server refuses to sign or verify tokens in production without it. |
| `FRONTEND_URL` | yes | FE origin(s), comma-separated, `*` wildcards allowed, e.g. `https://travel-explore-fe.vercel.app,https://travel-explore-fe-*.vercel.app`. If unset, any origin is allowed. |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | yes | Signed upload URLs and image deletion |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` | yes | Building public image URLs |
| `GEMINI_API_KEY` | no | Enables admin "generate AI summary". Without it that endpoint returns 503. |
| `GEMINI_MODEL` | no | Defaults to `gemini-2.5-flash` |
| `PG_POOL_MAX` | no | Max DB connections per serverless instance (default 5) |
| `PG_IDLE_TIMEOUT_MS` | no | How long an idle DB connection is kept (default 10 s in production, 5 min locally, since reconnecting to a far-away database costs 1-2 s) |
| `AI_SERVER_URL` | no | URL of the `ai-server/` semantic search service. Without it `/api/places/search-ai` falls back to keyword search. |
| `PORT` | no | Local only (default 8000). Do not set on Vercel. |
| `LOG_LEVEL` | no | `debug`, `info`, `warn`, `error` (default `debug` locally, `info` in production) |
| `LOG_REQUESTS` | no | One log line per request (default on locally, off on Vercel, which logs requests itself) |
| `LOG_SQL` | no | `true` logs every Prisma query with its duration |
| `LOG_FILE` | no | Also append every log entry as a JSON line to this file, e.g. `logs/dev.log` |
| `LOG_FORMAT` | no | `json` for JSON lines on the console (default: coloured text) |

## Logging

Every response carries an `X-Request-Id` header; the same id appears in the log line for that request and in any error logged while handling it, so a failing call in the browser's Network tab can be found in the server log.

Locally (`npm run dev`) you get one line per request:

```
14:02:11.532 INFO  GET /api/places?limit=12 200 84ms {"id":"9af6b6c4"}
14:02:13.020 WARN  POST /api/places/x/reviews 400 3ms {"id":"d89dae17","user":"USER:1a2b3c4d"}
```

Useful combinations in `.env`:

```bash
LOG_SQL=true                 # see each query and how long it took
LOG_FILE=logs/dev.log        # keep a JSON-lines log to grep later (logs/ is git-ignored)
LOG_LEVEL=warn               # only problems
```

Request bodies are never logged (they contain passwords). In code, use `logger` from `src/lib/logger.ts` instead of `console.*`.

## Testing

| Command | Needs | Covers |
| --- | --- | --- |
| `npm test` | nothing (no database, no network) | 401/403 on every protected area, input validation, CORS, request ids, OpenAPI paths |
| `DEMO_PASSWORD=... npm run test:e2e` | a running API (`npm run dev`) and the demo accounts | 46 checks: browsing, search, auth, and each role's flow (contributor submits, admin approves/rejects/creates/manages users, user reviews/visits/plans, partner lead -> account, bookings and confirmation) |

The e2e run writes to the real database, but only its own data: places named `[QA] …`, users `qa.*@qa.travelexplore.test`, and `[QA]` partner leads. Reviews and bookings go to those QA places, so real ratings never change. Everything is hard-deleted when the run ends (and at the start, in case an earlier run crashed). To test a deployment instead: `API_URL=https://travel-explore-be.vercel.app DEMO_PASSWORD=... npm run test:e2e` (note the auth rate limit: 30 logins per 15 minutes per IP).

## Project structure

```
api/index.ts            Vercel serverless entry (exports the Express app)
src/app.ts              Express app: CORS, security headers, rate limits, routes
src/index.ts            Local/Docker bootstrap (app.listen)
src/config/             JWT config, Swagger options, generated OpenAPI spec
src/middleware/         authenticateToken, requireRole/requireAdmin, error handler
src/routes/             One router per area (see table above)
src/services/           Business logic and Prisma queries
src/lib/                Prisma client, Supabase helpers, logger
src/docs/               Extra OpenAPI paths (YAML) for routes without @swagger comments
tests/api/              No-database API tests (npm test)
tests/e2e/              Role flow tests against a running API (npm run test:e2e)
scripts/                OpenAPI generator, demo accounts, data health check
prisma/schema.prisma    Data model (maps to existing snake_case tables)
ai-server/              Optional embedding search service (needs an OpenAI-compatible embedding server)
```

## Deploying to Vercel

- `api/index.ts` exports the app; `vercel.json` rewrites every path to it and runs `npx prisma generate && npm run build`.
- `NODE_ENV=production` is set by Vercel, so `.env` is not loaded there. Set the variables above in *Project → Settings → Environment Variables*.

Check CORS after a deploy with curl:

```bash
curl -i -X OPTIONS "https://travel-explore-be.vercel.app/api/places" \
  -H "Origin: https://travel-explore-fe.vercel.app" \
  -H "Access-Control-Request-Method: GET"
```

The response should be `204` with `Access-Control-Allow-Origin: https://travel-explore-fe.vercel.app`.

## License

ISC
