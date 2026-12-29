#!/usr/bin/env bash
set -euo pipefail
# Únicamente una base efímera VACÍA. No acepta una URL ni secretos como argumento.
# La conexión utiliza las variables PG* del runner; no imprime sus valores.
if [[ "${CUSCO_DB_TEST_DISPOSABLE:-}" != "yes" ]]; then
  echo 'Prueba bloqueada: requiere CUSCO_DB_TEST_DISPOSABLE=yes y una base efímera vacía.' >&2
  exit 1
fi
if ! command -v psql >/dev/null; then
  echo 'PostgreSQL client (psql) no está instalado.' >&2
  exit 1
fi
repo_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/db/tests/roles.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/db/schema.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/db/access.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/db/payments.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/db/admin-access.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/db/imports.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/db/maintenance.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/db/security-remediation.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/db/settlements.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/db/receipts.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/db/pins.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/db/pin-exports.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/db/bilateral-settlements.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/db/group-settlements.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/db/tests/persistence.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/db/tests/access.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/db/tests/payments.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/db/tests/admin-access.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/db/tests/imports.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/db/tests/maintenance.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/db/tests/settlements.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/db/tests/receipts.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/db/tests/pins.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/db/tests/pin-exports.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/db/tests/bilateral-settlements.sql"
node "$repo_dir/scripts/check-group-sql.mjs"
node "$repo_dir/scripts/check-db-concurrency.mjs"
node "$repo_dir/scripts/check-payment-db-concurrency.mjs"

node "$repo_dir/scripts/check-settlement-concurrency.mjs"

node "$repo_dir/scripts/check-pin-db-concurrency.mjs"

node "$repo_dir/scripts/check-bilateral-concurrency.mjs"

node "$repo_dir/scripts/check-group-concurrency.mjs"

psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/supabase/migrations/20261226000000_expense_spaces.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/supabase/migrations/20261226000001_cross_space_settlements.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/supabase/migrations/20261226000002_guest_delegation.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/supabase/migrations/20261226000003_review_fixes.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/supabase/migrations/20261226000004_resettle_corrections.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/supabase/migrations/20261226000005_resettle_space_payments.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/supabase/migrations/20261226000006_space_images.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/supabase/migrations/20261227000000_loose_expenses.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/supabase/migrations/20261227000001_unnamed_people.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/supabase/migrations/20261228000000_expense_items.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/supabase/migrations/20261228000001_pinned_spaces.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/supabase/migrations/20261228000002_space_roles.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/supabase/migrations/20261229000000_users_contacts.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/supabase/migrations/20261229000001_balance_types.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/db/tests/personal-sharing-fixture.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/supabase/migrations/20261230000000_personal_sharing.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/supabase/migrations/20261231000000_paid_for_others.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/supabase/migrations/20261231000001_move_expenses.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/supabase/migrations/20261231000002_daily_records.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/supabase/migrations/20261231000003_netting_from_three.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/supabase/migrations/20261231000004_expense_details.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/supabase/migrations/20261231000005_several_payers.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/db/tests/spaces.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/db/tests/guests.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/db/tests/review-fixes.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/db/tests/resettle.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/db/tests/space-images.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/db/tests/personal-sharing.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/db/tests/items.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/db/tests/pinned.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/db/tests/space-roles.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/db/tests/users-contacts.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/db/tests/balance-types.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/db/tests/paid-for-others.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/db/tests/move-expenses.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/db/tests/daily-records.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/db/tests/expense-details.sql"
psql -X --no-password -v ON_ERROR_STOP=1 -f "$repo_dir/db/tests/several-payers.sql"
