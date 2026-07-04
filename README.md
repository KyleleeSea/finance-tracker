# Finance Tracker

A personal finance tracker for budgets, bills, and monthly spending. Runs locally, stores everything on your machine, and works on both laptop and phone.

## Run it

```sh
npm install
npm start
```

Then open http://localhost:3000. On first visit you'll set a password; your browser can remember it, and you stay unlocked for 180 days per device.

To use it from your phone on the same Wi-Fi, open `http://<your-computer's-ip>:3000`.

## Pages

- **Track** — the home page. Tabs for last/current/next month (older months live in the Archive). Shows your bills checklist at the top-left (check off paid bills, disable ones that don't apply this month, type in amounts for variable bills), subscription toggles, budget picker, a quick add-transaction form, per-category spending bars (month and year-to-date), and the transaction list.
- **Budgets** — create/edit budgets: annual income → subtract off-the-top items (taxes, 401k…) → monthly and annual categories, entered as dollars or percentages. Live donut chart with $ and % per category; warns if you allocate more than 100%.
- **Bills** — manage the bill list (name, due day, amount or "var" for variable) and subscriptions (auto-included in each month's transactions while enabled; they count toward the matching budget category by name).

## Data & security

- All data is stored in `./data/` as JSON (git-ignored). Back it up by copying that folder.
- The password is stored as a bcrypt hash; the session cookie is HttpOnly and signed with a server secret.
- To reset the password, delete `data/config.json` and restart the server (data is kept).
