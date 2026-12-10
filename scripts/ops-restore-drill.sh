#!/usr/bin/env bash
# Timed restore drill for ops backups (field guide FG-104, brief N-04).
# Runbook: docs/crm/runbooks/backup-and-restore.md. Owner task: OT-BACKUP-01.
#
#   scripts/ops-restore-drill.sh [--backup latest|<name>|<path to manifest>]
#                                [--migration-check auto|app|files] [--allow-pending]
#
# Restores a backup made by scripts/ops-backup.sh into a FRESH SCRATCH
# database and proves it is complete. It never writes to the source.
#
# Steps (each one timed):
#   safety           refuses (exit 2) when the target is the source: same URL
#                    as OPS_DATABASE_URL, same database as the manifest's
#                    source (or as the live OPS_DATABASE_URL), or a target that
#                    already has schema `ops` or the migration ledger.
#   verify_hash      size and sha-256 of the archive against the manifest.
#   decrypt          age (identity from OPS_BACKUP_AGE_IDENTITY_FILE or
#                    OPS_BACKUP_AGE_IDENTITY) or openssl (OPS_BACKUP_PASSPHRASE).
#   extract          unpacks and checks each dump's sha-256 against the manifest.
#   restore_schema   pg_restore of schema `ops` (one transaction).
#   restore_ledger   pg_restore of public.ops_schema_migrations.
#   migration_status the app's own check (`node dist-server/ops.js
#                    migrate:status`) when it is built here; otherwise the same
#                    comparison in shell (sha-256 of ops/db/migrations/*.sql vs
#                    the restored ledger). Drift fails; pending fails unless
#                    --allow-pending (an older backup restored with newer code).
#   integrity        scripts/ops-backup-stats.sql on the restored copy must equal
#                    the manifest's: counts of organizations, clients,
#                    engagements, approvals, ledger entries, ledger sums per
#                    currency and kind, row counts of every ops table, numbers
#                    of tables, indexes, constraints and triggers, no
#                    unvalidated constraints, and the migration ledger.
#
# Prints one JSON report on stdout with per-step timings (milliseconds), the
# recovery point (the backup's snapshot time) and every check. Logs go to
# stderr. Neither contains a URL, password, passphrase or key.
#
# Environment (names only):
#   OPS_RESTORE_DATABASE_URL  the scratch database (required, must be empty)
#   OPS_DATABASE_URL          the source (optional; when set it is compared and refused)
#   OPS_BACKUP_DIR            where the archives and manifests are
#   OPS_BACKUP_AGE_IDENTITY_FILE or OPS_BACKUP_AGE_IDENTITY   for age backups (secret)
#   OPS_BACKUP_PASSPHRASE     for openssl backups (secret)
#   OPS_MIGRATIONS_DIR        optional; default <repo>/ops/db/migrations
#
# Exit codes: 0 every check passed, 1 a check failed or a step errored,
# 2 refused (unsafe target, bad arguments or configuration).

set -euo pipefail
umask 077

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
REPO_DIR=$(cd "$SCRIPT_DIR/.." && pwd)
STATS_SQL="$SCRIPT_DIR/ops-backup-stats.sql"

now_ms() { date +%s%3N; }
T0=$(now_ms)
log() { printf '{"time":"%s","level":"%s","msg":"%s"}\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1" "$(scrub "$2")" >&2; }
scrub() {
  local s=$1 v pw u
  for v in OPS_RESTORE_DATABASE_URL OPS_DATABASE_URL OPS_BACKUP_PASSPHRASE OPS_BACKUP_AGE_IDENTITY; do
    [[ -n ${!v:-} ]] && s=${s//"${!v}"/[redacted]}
  done
  for u in "${OPS_RESTORE_DATABASE_URL:-}" "${OPS_DATABASE_URL:-}"; do
    [[ $u == *://*@* ]] || continue
    pw=${u#*://}; pw=${pw%%@*}
    if [[ $pw == *:* ]]; then pw=${pw#*:}; [[ -n $pw ]] && s=${s//"$pw"/[redacted]}; fi
  done
  printf '%s' "$s" | tr '\n\t"\\' '    '
}

# ── report ──────────────────────────────────────────────────────────────────
TIMINGS=""; CHECKS=""; BACKUP_NAME=null; RECOVERY_POINT=null; LEVEL=null; RESTORED=null
add_timing() { TIMINGS+="${TIMINGS:+,}\"$1\":$2"; }
add_check() { CHECKS+="${CHECKS:+,}\"$1\":$2"; }
report() { # ok failed_step error
  local backup_age=null
  if [[ $RECOVERY_POINT != null ]]; then
    backup_age=$(( $(date +%s) - $(date -d "${RECOVERY_POINT//\"/}" +%s) ))
  fi
  printf '{"ok":%s,"failed_step":%s,"error":%s,"backup":%s,"recovery_point":%s,"backup_age_seconds":%s,"migration_level":%s,"timings_ms":{%s},"total_ms":%s,"checks":{%s},"restored":%s,"note":"total_ms covers fetch-from-local-disk through verification. A real recovery also needs time to provision a database, download the archive off-host and repoint the app; add those to estimate RTO."}\n' \
    "$1" "$2" "$3" "$BACKUP_NAME" "$RECOVERY_POINT" "$backup_age" "$LEVEL" "$TIMINGS" "$(( $(now_ms) - T0 ))" "$CHECKS" "$RESTORED"
}
fail() { # step message [exit code]
  log error "$1: $2"
  report false "\"$1\"" "\"$(scrub "$2")\""
  exit "${3:-1}"
}
STEP=""; STEP_T=0
begin() { STEP=$1; STEP_T=$(now_ms); log info "step $1"; }
end() { add_timing "$STEP" $(( $(now_ms) - STEP_T )); }

# ── arguments and configuration ─────────────────────────────────────────────
backup_arg=latest; mig_check=auto; allow_pending=0
while (($#)); do
  case $1 in
    --backup) backup_arg=${2:-}; shift 2 || fail args "--backup needs a value" 2 ;;
    --migration-check) mig_check=${2:-}; shift 2 || fail args "--migration-check needs a value" 2 ;;
    --allow-pending) allow_pending=1; shift ;;
    -h|--help) sed -n '2,48p' "${BASH_SOURCE[0]}"; exit 0 ;;
    *) fail args "unknown argument: $1" 2 ;;
  esac
done
[[ $mig_check =~ ^(auto|app|files)$ ]] || fail args "--migration-check must be auto, app or files" 2
TARGET=${OPS_RESTORE_DATABASE_URL:-}
[[ -n $TARGET ]] || fail config "OPS_RESTORE_DATABASE_URL is required (an empty scratch database)" 2
for t in psql pg_restore tar sha256sum; do command -v "$t" >/dev/null || fail config "missing tool: $t" 2; done

work=$(mktemp -d "${TMPDIR:-/tmp}/ops-drill.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
q() { # url sql -> stdout (one value per line)
  psql -X -q -A -t -v ON_ERROR_STOP=1 --dbname="$1" -c "$2" 2>"$work/psql.err" \
    || { echo "query failed: $(head -c 300 "$work/psql.err")" >"$work/qerr"; return 1; }
}
qerr() { cat "$work/qerr" 2>/dev/null || echo "query failed"; }

# ── locate ──────────────────────────────────────────────────────────────────
begin locate
dir=${OPS_BACKUP_DIR:-}
case $backup_arg in
  latest)
    [[ -n $dir && -d $dir ]] || fail locate "OPS_BACKUP_DIR is not set or not a directory" 2
    manifest=$(find "$dir" -maxdepth 1 -type f -name 'ops-*.manifest.json' | sort | tail -n 1)
    [[ -n $manifest ]] || fail locate "no backups (ops-*.manifest.json) in OPS_BACKUP_DIR" ;;
  */*) manifest=$backup_arg ;;
  *) [[ -n $dir ]] || fail locate "OPS_BACKUP_DIR is not set" 2
     manifest="$dir/${backup_arg%.manifest.json}.manifest.json" ;;
esac
[[ -f $manifest ]] || fail locate "manifest not found: $(basename "$manifest")"
mdir=$(dirname "$manifest")
mf() { sed -n "s/^  \"$1\": \"\{0,1\}\([^\",]*\)\"\{0,1\},\{0,1\}\$/\1/p" "$manifest" | head -n 1; }
[[ $(mf format) == mbm-ops-backup/1 ]] || fail locate "not an ops backup manifest (format mbm-ops-backup/1)"
archive=$(mf file); exp_size=$(mf size_bytes); exp_hash=$(mf sha256); enc=$(mf encryption)
[[ $archive =~ ^ops-[0-9]{8}T[0-9]{6}Z\.tar\.(age|enc)$ ]] || fail locate "manifest names an unexpected file"
BACKUP_NAME="\"$archive\""; RECOVERY_POINT="\"$(mf created_at)\""; LEVEL="\"$(mf migration_level)\""
exp_stats=$(sed -n 's/^  "stats": //p' "$manifest")
src_line=$(sed -n 's/^  "source": //p' "$manifest")
src_db=$(sed -n 's/.*"database": "\([^"]*\)".*/\1/p' <<<"$src_line")
src_sysid=$(sed -n 's/.*"system_identifier": "\([0-9]*\)".*/\1/p' <<<"$src_line")
[[ -n $exp_stats && -n $exp_hash ]] || fail locate "manifest is incomplete"
end

# ── safety: never restore into the source ───────────────────────────────────
begin safety
[[ -n ${OPS_DATABASE_URL:-} && $TARGET == "$OPS_DATABASE_URL" ]] \
  && fail safety "refused: the restore target is the source database (OPS_RESTORE_DATABASE_URL equals OPS_DATABASE_URL)" 2
fp() { # url -> "dbname|sysid-or-empty|addr|port"
  local db sysid="" addr
  db=$(q "$1" "select current_database()") || return 1
  if [[ $(q "$1" "select has_function_privilege('pg_control_system()', 'execute')") == t ]]; then
    sysid=$(q "$1" "select system_identifier from pg_control_system()") || return 1
  fi
  addr=$(q "$1" "select coalesce(host(inet_server_addr()), 'local') || '|' || coalesce(inet_server_port()::text, '')") || return 1
  printf '%s|%s|%s' "$db" "$sysid" "$addr"
}
tfp=$(fp "$TARGET") || fail safety "cannot connect to the restore target: $(qerr)" 2
t_db=${tfp%%|*}; rest=${tfp#*|}; t_sysid=${rest%%|*}
if [[ -n $src_sysid && -n $t_sysid ]]; then
  [[ $t_sysid == "$src_sysid" && $t_db == "$src_db" ]] \
    && fail safety "refused: the restore target is the database this backup was taken from" 2
elif [[ $t_db == "$src_db" ]]; then
  fail safety "refused: cannot prove the target differs from the source (same database name, server identity unavailable); use a scratch database with another name" 2
fi
if [[ -n ${OPS_DATABASE_URL:-} ]]; then
  sfp=$(fp "$OPS_DATABASE_URL") || fail safety "cannot connect to OPS_DATABASE_URL to compare it with the target: $(qerr)" 2
  s_db=${sfp%%|*}; srest=${sfp#*|}; s_sysid=${srest%%|*}
  if [[ -n $s_sysid && -n $t_sysid ]]; then same=$([[ $s_sysid == "$t_sysid" && $s_db == "$t_db" ]] && echo 1 || echo 0)
  else same=$([[ $sfp == "$tfp" ]] && echo 1 || echo 0); fi
  [[ $same == 1 ]] && fail safety "refused: the restore target is the source database (OPS_DATABASE_URL)" 2
fi
nonempty=$(q "$TARGET" "select (select count(*) from pg_namespace where nspname = 'ops') + (case when to_regclass('public.ops_schema_migrations') is null then 0 else 1 end)") \
  || fail safety "cannot inspect the restore target: $(qerr)" 2
[[ $nonempty == 0 ]] || fail safety "refused: the restore target already has schema ops or the migration ledger; use a fresh scratch database" 2
add_check target_is_fresh_and_not_source true
end

# ── verify_hash ─────────────────────────────────────────────────────────────
begin verify_hash
[[ -f $mdir/$archive ]] || fail verify_hash "archive missing: $archive"
size=$(stat -c %s "$mdir/$archive"); hash=$(sha256sum "$mdir/$archive" | cut -d' ' -f1)
if [[ $size != "$exp_size" || $hash != "$exp_hash" ]]; then
  add_check archive_sha256 false
  fail verify_hash "archive does not match its manifest (size or sha-256 differs): it was altered or is incomplete"
fi
add_check archive_sha256 true
end

# ── decrypt ─────────────────────────────────────────────────────────────────
begin decrypt
case $enc in
  age)
    command -v age >/dev/null || fail decrypt "missing tool: age" 2
    idf=${OPS_BACKUP_AGE_IDENTITY_FILE:-}
    if [[ -z $idf && -n ${OPS_BACKUP_AGE_IDENTITY:-} ]]; then
      idf="$work/identity"; printf '%s\n' "$OPS_BACKUP_AGE_IDENTITY" >"$idf"
    fi
    [[ -n $idf ]] || fail decrypt "set OPS_BACKUP_AGE_IDENTITY_FILE or OPS_BACKUP_AGE_IDENTITY to decrypt an age backup" 2
    age -d -i "$idf" -o "$work/bundle.tar" "$mdir/$archive" 2>"$work/dec.err" \
      || fail decrypt "age could not decrypt the archive (wrong identity?)" ;;
  openssl)
    [[ -n ${OPS_BACKUP_PASSPHRASE:-} ]] || fail decrypt "set OPS_BACKUP_PASSPHRASE to decrypt an openssl backup" 2
    openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -pass env:OPS_BACKUP_PASSPHRASE \
      -in "$mdir/$archive" -out "$work/bundle.tar" 2>"$work/dec.err" \
      || fail decrypt "openssl could not decrypt the archive (wrong passphrase?)" ;;
  *) fail decrypt "unknown encryption in manifest" ;;
esac
end

# ── extract ─────────────────────────────────────────────────────────────────
begin extract
mkdir "$work/x"
tar -C "$work/x" -xf "$work/bundle.tar" ops-schema.dump ops-ledger.dump 2>"$work/tar.err" \
  || fail extract "archive does not contain the two expected dumps"
rm -f -- "$work/bundle.tar"
for m in ops-schema.dump ops-ledger.dump; do
  want=$(grep -o "{\"name\":\"$m\",\"size_bytes\":[0-9]*,\"sha256\":\"[0-9a-f]*\"}" "$manifest" | sed 's/.*"sha256":"\([0-9a-f]*\)".*/\1/')
  got=$(sha256sum "$work/x/$m" | cut -d' ' -f1)
  [[ -n $want && $want == "$got" ]] || { add_check dump_sha256 false; fail extract "$m does not match its manifest hash"; }
done
add_check dump_sha256 true
end

# ── restore ─────────────────────────────────────────────────────────────────
restore() {
  pg_restore --no-owner --no-privileges --exit-on-error --single-transaction "--dbname=$TARGET" "$1" 2>"$work/restore.err" \
    || fail "$STEP" "pg_restore failed: $(head -c 300 "$work/restore.err")"
}
begin restore_schema; restore "$work/x/ops-schema.dump"; end
begin restore_ledger; restore "$work/x/ops-ledger.dump"; end

# ── migration_status ────────────────────────────────────────────────────────
begin migration_status
method=$mig_check
if [[ $method == auto ]]; then
  if [[ -f $REPO_DIR/dist-server/ops.js ]] && command -v node >/dev/null; then method=app; else method=files; fi
fi
if [[ $method == app ]]; then
  [[ -f $REPO_DIR/dist-server/ops.js ]] || fail migration_status "dist-server/ops.js is not built (npm run build:ops)" 2
  # Only the two variables the status command needs; nothing else from this
  # environment (provider keys, live mode) reaches the app.
  out=$(cd "$REPO_DIR" && env -i PATH="$PATH" HOME="${HOME:-/tmp}" OPS_ENVIRONMENT=development \
        OPS_DATABASE_URL="$TARGET" node dist-server/ops.js migrate:status 2>"$work/status.err") \
    || fail migration_status "the app's migrate:status failed: $(head -c 300 "$work/status.err")"
  flat=$(tr -d ' \n' <<<"$out")
  pending=$(grep -o '"pending":\[[^]]*\]' <<<"$flat" | sed 's/^"pending"://')
  drift=$(grep -o '"drift":\[[^]]*\]' <<<"$flat" | sed 's/^"drift"://')
  [[ -n $pending && -n $drift ]] || fail migration_status "unexpected migrate:status output"
else
  mdir_sql=${OPS_MIGRATIONS_DIR:-$REPO_DIR/ops/db/migrations}
  [[ -d $mdir_sql ]] || fail migration_status "migrations directory not found (set OPS_MIGRATIONS_DIR)" 2
  ledger=$(q "$TARGET" "select id || ' ' || checksum from public.ops_schema_migrations order by id") \
    || fail migration_status "$(qerr)"
  p=(); d=()
  for f in "$mdir_sql"/*.sql; do
    n=$(basename "$f")
    [[ $n =~ ^([0-9]{4}_[a-z0-9_]+)\.sql$ ]] || continue
    id=${BASH_REMATCH[1]}; sum=$(sha256sum "$f" | cut -d' ' -f1)
    row=$(grep -E "^$id " <<<"$ledger" || true)
    if [[ -z $row ]]; then p+=("\"$id\""); elif [[ ${row#* } != "$sum" ]]; then d+=("\"$id\""); fi
  done
  pending="[$(IFS=,; echo "${p[*]}")]"; drift="[$(IFS=,; echo "${d[*]}")]"
fi
add_check migration_status "{\"method\":\"$method\",\"pending\":$pending,\"drift\":$drift}"
[[ $drift == '[]' ]] || fail migration_status "applied migrations differ from the code (drift)"
[[ $pending == '[]' || $allow_pending == 1 ]] || fail migration_status "migrations pending against this code (use --allow-pending for an older backup)"
end

# ── integrity ───────────────────────────────────────────────────────────────
begin integrity
actual=$(psql -X -q -A -t -v ON_ERROR_STOP=1 --dbname="$TARGET" -f "$STATS_SQL" 2>"$work/psql.err") \
  || fail integrity "integrity query failed: $(head -c 300 "$work/psql.err")"
# Compared as jsonb so formatting can't cause a false mismatch.
cmp=$(printf '%s\n' \
  "select (:'e')::jsonb = (:'a')::jsonb," \
  "  coalesce((select json_agg(key order by key) from jsonb_each(:'e'::jsonb) e full join jsonb_each(:'a'::jsonb) a using (key) where e.value is distinct from a.value), '[]')," \
  "  ((:'a')::jsonb - 'row_counts' - 'migrations')::text;" \
  | psql -X -q -A -t -F $'\t' -v ON_ERROR_STOP=1 -v e="$exp_stats" -v a="$actual" --dbname="$TARGET" 2>"$work/psql.err") \
  || fail integrity "comparison failed: $(head -c 300 "$work/psql.err")"
IFS=$'\t' read -r equal mismatched RESTORED <<<"$cmp"
add_check stats_match "$([[ $equal == t ]] && echo true || echo false)"
add_check stats_mismatched_keys "$mismatched"
[[ $equal == t ]] || fail integrity "restored data differs from the backup's manifest in: $(tr -d '"[]' <<<"$mismatched")"
nv=$(q "$TARGET" "select count(*) from pg_constraint where connamespace = 'ops'::regnamespace and not convalidated") || fail integrity "$(qerr)"
[[ $nv == 0 ]] || fail integrity "$nv constraints are not validated"
end

report true null null
