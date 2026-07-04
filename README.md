# Finance Tracker

A personal finance tracker for budgets, bills, and monthly spending. Designed to be hosted on Vercel with a Postgres database, single-user, password-protected.

## Deploy to Vercel

1. Push this repo to GitHub and import it into Vercel (or run `npx vercel`).
2. Add a Postgres database: in the Vercel dashboard go to **Storage → Create Database → Neon (Postgres)** and connect it to the project. This sets the `POSTGRES_URL` environment variable automatically. (Any Postgres provider works — just set `POSTGRES_URL` or `DATABASE_URL` yourself.)
3. Deploy. The app creates its own table (`app_state`) on first use.

Set the `APP_PASSWORD` environment variable in Vercel project settings — this is the login password, and it is required (logins are disabled until it's set). Optionally set `SESSION_SECRET` to any random string; if you later change the password or secret, existing logins are invalidated.

Your browser can remember the password via its password manager, and each device stays unlocked for 180 days per login.

## Run locally

```sh
npm install
APP_PASSWORD=yourpassword npm start
```

Open http://localhost:3000. Without a `POSTGRES_URL`/`DATABASE_URL` env var, data is stored in `./data/data.json` (git-ignored) instead of Postgres — handy for development. Point `DATABASE_URL` at any Postgres instance to use SQL locally too.

## Pages

- **Track** — the home page. Tabs for last/current/next month (older months live in the Archive). Shows your bills checklist at the top-left (check off paid bills, disable ones that don't apply this month, type in amounts for variable bills), subscription toggles, budget picker, a quick add-transaction form, per-category spending bars (month and year-to-date), and the transaction list.
- **Budgets** — create/edit budgets: annual income → subtract off-the-top items (taxes, 401k…) → monthly and annual categories, entered as dollars or percentages. Live donut chart with $ and % per category; warns if you allocate more than 100%.
- **Bills** — manage the bill list (name, due day, amount or "var" for variable) and subscriptions (auto-included in each month's transactions while enabled; they count toward the matching budget category by name).

## Architecture

- `api/index.js` — Express app run as a Vercel serverless function (all `/api/*` routes).
- `lib/storage.js` — storage layer: Postgres (JSONB in an `app_state` table) when a database URL is set, local JSON file otherwise.
- `public/` — static frontend (vanilla JS, no build step), served by Vercel's CDN.
- `server.js` — local dev entry point that mounts the same app plus static files.
