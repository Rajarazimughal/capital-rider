# Capital Rider database migrations

These PostgreSQL migrations are prepared from the repository's SQL usage. They have **not** been run against Neon. No database connection was made while preparing them.

## Required order

Run the files in this exact order, one at a time, against the intended Neon database:

1. `001_core_profiles_locations.sql`
2. `002_rides_offers_messaging.sql`
3. `003_courier_wallet_feedback.sql`
4. `004_admin_safety_city_services.sql`
5. `005_safe_unique_constraints.sql`

Use the Neon SQL Editor. Before running migration 001, create a Neon backup/restore point and confirm the selected project/branch/database. Run each entire file, wait for a successful completion, then proceed to the next file. If any file errors, stop and preserve the error text; do not skip ahead or manually improvise fixes.

## Safety and scope

- Scripts use `CREATE TABLE IF NOT EXISTS`, `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`, and `CREATE INDEX IF NOT EXISTS`.
- They do not drop, truncate, delete, or overwrite existing rows.
- They do not seed credentials, PINs, or secrets.
- They do not run automatically from the app or GitHub Actions.
- No migration is guaranteed safe against every unknown legacy schema. Existing columns with incompatible types, duplicate data, or differently named constraints must be inspected in Neon before execution. Migration 005 checks for duplicate key groups before creating unique indexes needed by application upserts. If duplicates exist, it emits a NOTICE and skips that index without changing rows; resolve duplicates only after a separate review.
- Existing table definitions are not altered to change types or remove data. Nullable columns are added where a legacy table may already contain rows.
- The repository does not contain an authoritative historical schema, so these files are a conservative additive baseline inferred from current server queries. Foreign-key constraints are intentionally not added automatically because legacy ID types and orphan rows cannot be verified without inspecting the live schema. After the first Neon backup, compare the live schema with these files before applying them if the database already contains application data.

## Not included

The platform-managed `files` table is intentionally not created here. Admin credentials are not inserted. No database access, migration execution, or live deployment is performed by this repository change.
