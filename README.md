# Blog API (Express + Postgres)

Dummy blog backend implementing `../../API_CONTRACT.md`. Plain JS (ESM), runtime deps: `express`, `pg`.

## Setup

1. Create a `.env` in this folder (not committed):

   ```
   # Postgres container (read by docker compose)
   POSTGRES_USER=blog_user
   POSTGRES_PASSWORD=<your-password>
   POSTGRES_DB=blog

   # App
   DATABASE_URL=postgres://blog_user:<your-password>@localhost:5434/blog
   PORT=4000
   ```

   Postgres is exposed on host port **5434** (5433 is often taken by a local Postgres install).
   Credentials are fixed when the volume is first initialized; to change them later run
   `docker compose down -v` (deletes data) and start again.

2. Install and run:

   ```
   npm install
   npm run db:up      # starts postgres:17 with named volume blog_pgdata
   npm run dev        # http://0.0.0.0:4000/api  (schema + seed run on startup)
   ```

## Scripts

| Script | What it does |
|---|---|
| `npm run db:up` | `docker compose up -d` |
| `npm run db:down` | `docker compose down` (data kept in the volume) |
| `npm run dev` | `node --watch` with `.env` |
| `npm start` | run once with `.env` |
| `npm test` | `node:test` suite against the real DB on an ephemeral port (DB must be up) |

Without a `.env`, the variables can be passed inline, e.g.
`DATABASE_URL=postgres://blog_user:<your-password>@localhost:5434/blog npm run dev`.

## Notes

- No real auth: send `X-User-Id: <id>` (seeded users 1-4) on mutating requests.
- Schema: `src/db/schema.sql` (idempotent). Seed data: `src/db/init.js` (only when `users` is empty).
