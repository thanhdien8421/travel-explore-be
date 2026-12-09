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
| `DEMO_PASSWORD=... npm run demo:accounts` | Create or reset `demo.{admin,partner,contributor,user}@travelexplore.demo` with that password |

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
| `AI_SERVER_URL` | no | URL of the `ai-server/` semantic search service. Without it `/api/places/search-ai` falls back to keyword search. |
| `PORT` | no | Local only (default 8000). Do not set on Vercel. |

## Project structure

```
api/index.ts            Vercel serverless entry (exports the Express app)
src/app.ts              Express app: CORS, security headers, rate limits, routes
src/index.ts            Local/Docker bootstrap (app.listen)
src/config/             JWT config, Swagger options, generated OpenAPI spec
src/middleware/         authenticateToken, requireRole/requireAdmin, error handler
src/routes/             One router per area (see table above)
src/services/           Business logic and Prisma queries
src/lib/                Prisma client and Supabase helpers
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
