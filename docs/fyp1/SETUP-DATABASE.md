# Database setup — Closr

`schema-core.sql` builds the 7 tables listed in SDS v1.1 §5.1: `profiles`, `products`, `deals`, `calls`, `documents`, `usage_events` and `meetings` (reserved for the FYP-II appointment record; unused in this build). It also adds row-level security, so each user can only ever see and change their own rows. This is everything the build needs.


The file was rebuilt from the application code, because the original SQL was never committed to the repository. It has been tested on PostgreSQL 16:

- It runs cleanly on an empty database and runs again with no errors.
- A second user sees 0 rows belonging to the first user, and cannot update them.
- A user cannot attach a call or document to another user's client.
- A user cannot insert a row claiming someone else's `user_id`.
- Requests that are not logged in (the `anon` role) are refused.

Pick the path that matches your situation.

---

## Path A — You have no database, or can't reach the old one (most likely)

You need about 10 minutes and a free Supabase account.

1. **Create a project.** Go to https://supabase.com → New project. Choose a region close to you (for Karachi, an Asia region such as Mumbai or Singapore keeps latency low). Save the database password somewhere safe.
2. **Run the schema.** In the dashboard, open **SQL Editor → New query**, paste the whole of `schema-core.sql`, and click **Run**. You should see "Success. No rows returned".
3. **Check it.** In a new query, run:
   ```sql
   select tablename, policyname from pg_policies where schemaname = 'public' order by 1, 2;
   ```
   You should see 13 rows: 7 tables with an `owner access` policy, 4 with `own deal only` and 2 with `own product only`.
4. **Turn on email login.** **Authentication → Sign In / Providers → Email** should be enabled (it is by default). While you are testing, you can switch off "Confirm email" so new accounts work immediately.
5. **Copy the keys into `.env`.** Open **Project Settings → API** (or the **Connect** button), then:
   ```
   SUPABASE_URL=https://<your-project-ref>.supabase.co
   SUPABASE_KEY=<the anon / publishable key>      # NOT the service_role / secret key
   ```
6. **Create the team's accounts.** Start the app (`npm start`), open http://localhost:7801, and sign up one account per team member. Each account's data is separate.

> Free Supabase projects pause after about a week without use. If login hangs, open the dashboard and click **Restore**.

---

## Path B — You still have the original Supabase project and want its exact schema

Use this to confirm that `schema-core.sql` matches what was really deployed. If they differ, keep the real one: commit it as `sql/schema-dump.sql` and mention the difference in your report.

### B1. With `pg_dump` (no Docker needed)

1. Install the PostgreSQL client tools, version 15 or newer. On Windows, use the EDB installer and tick only "Command Line Tools"; on a Mac, `brew install libpq`; on Ubuntu, `sudo apt install postgresql-client`.
2. In the Supabase dashboard, click **Connect** and copy the **Session pooler** connection string (port 5432). Don't use the Transaction pooler (port 6543); `pg_dump` hangs on it.
3. Run the following, replacing the placeholders with values from that connection string. It asks for your database password.
   ```bash
   pg_dump -h <region>.pooler.supabase.com -p 5432 -d postgres -U postgres.<project-ref> \
     --schema-only --schema=public --no-owner -f sql/schema-dump.sql
   ```
   `--schema=public` keeps out Supabase's internal schemas (`auth`, `storage` and so on), which you must not copy. The dump contains structure only, no data, so it is safe to commit.

### B2. With the Supabase CLI (needs Docker Desktop running)

The CLI runs `pg_dump` inside a Docker container and filters out Supabase internals for you.

```bash
npx supabase db dump --db-url "<session pooler connection string>" -f sql/schema-dump.sql
```

### B3. Compare

Open `sql/schema-dump.sql` and `sql/schema-core.sql` side by side. For each of the 7 tables, check that the column names match. Small differences in defaults or index names don't matter. A missing or extra column does: tell Claude so it can update the data-model docs.

---

## Never do this

- Never put the `service_role` / secret key in `.env` for normal use, in the client, or in git. It bypasses row-level security.
- Never commit a **data** dump. It contains real call transcripts.
