#!/usr/bin/env bash
# Encrypted logical backup of the ops database (field guide FG-104, brief N-04).
# Runbook: docs/crm/runbooks/backup-and-restore.md. Owner task: OT-BACKUP-01.
#
#   scripts/ops-backup.sh [backup] [--retention-days N] [--dry-run]
#   scripts/ops-backup.sh prune --retention-days N [--dry-run]
#
# Nothing here runs on a schedule. The owner schedules it (OT-BACKUP-01).
#
# What `backup` does:
#   1. Opens one read-only REPEATABLE READ transaction on OPS_DATABASE_URL and
#      exports its snapshot, so the dumps and the integrity counts below all
#      see the same moment (the recovery point).
#   2. pg_dump --format=custom of schema `ops`, and of the migration ledger
#      `public.ops_schema_migrations` (a second file: pg_dump's --table would
#      otherwise override --schema). Nothing else in the database is read.
#   3. Records counts, ledger sums and the migration level
#      (scripts/ops-backup-stats.sql) from the same snapshot.
#   4. Bundles both dumps into a tar and encrypts it:
#        age     if OPS_BACKUP_AGE_RECIPIENT (an age public key) is set
#                (preferred: authenticated encryption, no secret on this host)
#        openssl otherwise, with the passphrase in OPS_BACKUP_PASSPHRASE
#                (AES-256-CBC + PBKDF2; integrity comes from the manifest hash)
#      With neither set it refuses: there is no unencrypted mode.
#   5. Writes ops-<UTC timestamp>.manifest.json next to the archive: file,
#      size, sha-256, migration level, timestamp, per-dump hashes, stats.
#      The manifest is written last, so a manifest means a complete backup.
#   6. Uploads: the local directory OPS_BACKUP_DIR always holds the copy.
#      An S3-compatible target (e.g. Cloudflare R2; UNVERIFIED, never run
#      against a real bucket) is used only when OPS_BACKUP_S3_BUCKET is set,
#      and then needs OPS_BACKUP_S3_ENDPOINT, AWS_ACCESS_KEY_ID,
#      AWS_SECRET_ACCESS_KEY and the `aws` CLI. Optional OPS_BACKUP_S3_PREFIX.
#   7. With --retention-days N (or OPS_BACKUP_RETENTION_DAYS), prunes local
#      backups older than N days. The newest backup is always kept.
#
# Environment (names only; values live in the scheduler's secret settings):
#   OPS_DATABASE_URL           source database (secret)
#   OPS_BACKUP_DIR             local directory for archives and manifests
#   OPS_BACKUP_AGE_RECIPIENT   age public key (not secret)    } one of
#   OPS_BACKUP_PASSPHRASE      openssl passphrase (secret)    } these two
#   OPS_BACKUP_RETENTION_DAYS  optional default for --retention-days
#   OPS_BACKUP_S3_BUCKET, OPS_BACKUP_S3_ENDPOINT, OPS_BACKUP_S3_PREFIX,
#   AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY   optional S3 target (unverified)
#
# Output: one JSON summary on stdout; JSON log lines on stderr. Neither ever
# contains a URL, password, passphrase or key. Use pg_dump of the same major
# version as the server (see ops/README.md).
#
# Exit codes: 0 ok, 1 failure, 2 usage or configuration refused.

set -euo pipefail
umask 077

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
STATS_SQL="$SCRIPT_DIR/ops-backup-stats.sql"
NAME_RE='^ops-[0-9]{8}T[0-9]{6}Z\.(tar\.age|tar\.enc|manifest\.json)$'

log() { # level msg [extra json fields without braces]
  local extra=${3:+,$3}
  printf '{"time":"%s","level":"%s","msg":"%s"%s}\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1" "$2" "$extra" >&2
}
die() { log error "$(scrub "$1")"; exit "${2:-1}"; }
# Removes every secret value (URL, its password, passphrase, S3 keys) from a
# message before it is printed. psql/pg_dump errors don't normally include
# them; this makes sure. Also strips quotes so the log line stays valid JSON.
scrub() {
  local s=$1 v pw
  for v in OPS_DATABASE_URL OPS_BACKUP_PASSPHRASE AWS_SECRET_ACCESS_KEY AWS_ACCESS_KEY_ID; do
    [[ -n ${!v:-} ]] && s=${s//"${!v}"/[redacted]}
  done
  if [[ ${OPS_DATABASE_URL:-} == *://*@* ]]; then
    pw=${OPS_DATABASE_URL#*://}; pw=${pw%%@*}
    if [[ $pw == *:* ]]; then pw=${pw#*:}; [[ -n $pw ]] && s=${s//"$pw"/[redacted]}; fi
  fi
  printf '%s' "$s" | tr '\n\t"\\' '    '
}
json_list() { # args -> ["a","b"]
  local out="" x
  for x in "$@"; do out+="${out:+,}\"$x\""; done
  printf '[%s]' "$out"
}

cmd=backup
if [[ ${1:-} == backup || ${1:-} == prune ]]; then cmd=$1; shift; fi
retention_days=${OPS_BACKUP_RETENTION_DAYS:-}
dry_run=0
while (($#)); do
  case $1 in
    --retention-days) retention_days=${2:-}; shift 2 || die "--retention-days needs a number" 2 ;;
    --dry-run) dry_run=1; shift ;;
    -h|--help) sed -n '2,50p' "${BASH_SOURCE[0]}"; exit 0 ;;
    *) die "unknown argument: $1" 2 ;;
  esac
done
[[ -z $retention_days || $retention_days =~ ^[0-9]+$ ]] || die "--retention-days must be a whole number of days" 2
[[ -n ${OPS_BACKUP_DIR:-} ]] || die "OPS_BACKUP_DIR is required (local directory for backups)" 2
mkdir -p "$OPS_BACKUP_DIR"

# ── retention ───────────────────────────────────────────────────────────────
# Deletes (or with --dry-run, lists) files named ops-<ts>.* whose timestamp is
# older than N days. Never touches other files; always keeps the newest backup.
prune() {
  local days=$1 cutoff newest f ts
  cutoff=$(date -u -d "-$days days" +%Y%m%dT%H%M%SZ)
  newest=$(find "$OPS_BACKUP_DIR" -maxdepth 1 -type f -name 'ops-*.manifest.json' -printf '%f\n' | sort | tail -n 1)
  newest=${newest%.manifest.json}
  local victims=()
  while IFS= read -r f; do
    [[ $f =~ $NAME_RE ]] || continue
    ts=${f#ops-}; ts=${ts%%.*}
    [[ ops-$ts == "$newest" ]] && continue
    [[ $ts < $cutoff ]] && victims+=("$f")
  done < <(find "$OPS_BACKUP_DIR" -maxdepth 1 -type f -printf '%f\n' | sort)
  if ((dry_run)); then
    log info "retention dry run: nothing deleted" "\"retention_days\":$days,\"count\":${#victims[@]}"
  else
    for f in "${victims[@]}"; do rm -f -- "$OPS_BACKUP_DIR/$f"; done
    log info "retention applied" "\"retention_days\":$days,\"deleted\":${#victims[@]}"
  fi
  PRUNED_JSON=$(json_list "${victims[@]}")
}

if [[ $cmd == prune ]]; then
  [[ -n $retention_days ]] || die "prune needs --retention-days N" 2
  prune "$retention_days"
  printf '{"ok":true,"command":"prune","dry_run":%s,"retention_days":%s,"%s":%s}\n' \
    "$([[ $dry_run == 1 ]] && echo true || echo false)" "$retention_days" \
    "$([[ $dry_run == 1 ]] && echo would_delete || echo deleted)" "$PRUNED_JSON"
  exit 0
fi

# ── configuration checks (before touching the database) ─────────────────────
[[ -n ${OPS_DATABASE_URL:-} ]] || die "OPS_DATABASE_URL is required" 2
for t in psql pg_dump tar sha256sum; do command -v "$t" >/dev/null || die "missing tool: $t" 2; done
if [[ -n ${OPS_BACKUP_AGE_RECIPIENT:-} ]]; then
  enc=age; ext=tar.age
  command -v age >/dev/null || die "missing tool: age (OPS_BACKUP_AGE_RECIPIENT is set)" 2
elif [[ -n ${OPS_BACKUP_PASSPHRASE:-} ]]; then
  enc=openssl; ext=tar.enc
  command -v openssl >/dev/null || die "missing tool: openssl" 2
  ((${#OPS_BACKUP_PASSPHRASE} >= 20)) || die "OPS_BACKUP_PASSPHRASE must be at least 20 characters" 2
else
  die "no encryption configured: set OPS_BACKUP_AGE_RECIPIENT (preferred) or OPS_BACKUP_PASSPHRASE" 2
fi
s3=0
if [[ -n ${OPS_BACKUP_S3_BUCKET:-} ]]; then
  for v in OPS_BACKUP_S3_ENDPOINT AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY; do
    [[ -n ${!v:-} ]] || die "OPS_BACKUP_S3_BUCKET is set but $v is not (S3 upload refused)" 2
  done
  command -v aws >/dev/null || die "missing tool: aws (needed for the S3 target)" 2
  s3=1
fi

# Plaintext dumps live only in this private temp dir (umask 077) and are
# removed on exit. It is under TMPDIR (default /tmp) so pg_dump can also run
# in a sibling container that shares /tmp (as CI does).
work=$(mktemp -d "${TMPDIR:-/tmp}/ops-backup.XXXXXXXX")
snap_pid=""
cleanup() {
  [[ -n $snap_pid ]] && kill "$snap_pid" 2>/dev/null || true
  rm -rf -- "$work"
}
trap cleanup EXIT

# ── 1. snapshot session ─────────────────────────────────────────────────────
coproc SNAP { exec psql -X -q -A -t -v ON_ERROR_STOP=1 --dbname="$OPS_DATABASE_URL" 2>"$work/psql.err"; }
snap_pid=$SNAP_PID
exec {snap_out}<&"${SNAP[0]}" {snap_in}>&"${SNAP[1]}"
sq() { # send SQL to the snapshot session; output in $OUT
  printf '%s\n\\echo __END__\n' "$1" >&"$snap_in"
  OUT=""
  local line
  while IFS= read -r -t 600 line <&"$snap_out"; do
    [[ $line == __END__ ]] && return 0
    OUT+="$line"
  done
  # psql's own error text names the server and user, never the password.
  die "database query failed: $(head -c 300 "$work/psql.err")"
}
sq "begin transaction isolation level repeatable read, read only;"
sq "select to_regclass('ops.organizations') is not null and to_regclass('public.ops_schema_migrations') is not null;"
[[ $OUT == t ]] || die "source has no migrated ops schema (ops.organizations / public.ops_schema_migrations missing)"
sq "select pg_export_snapshot();"; snapshot=$OUT
sq "select to_char(now() at time zone 'utc', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"');"; snapshot_at=$OUT
sq "\\i '$STATS_SQL'"; stats=$OUT
sq "select coalesce(max(id), '') from public.ops_schema_migrations;"; level=$OUT
sq "select current_database();"; src_db=$OUT
sq "select has_function_privilege('pg_control_system()', 'execute');"
if [[ $OUT == t ]]; then sq "select system_identifier::text from pg_control_system();"; src_sysid="\"$OUT\""; else src_sysid=null; fi
sq "select current_setting('server_version_num');"; server_version=$OUT

# ── 2. dumps, inside the exported snapshot ──────────────────────────────────
dump_opts=(--format=custom --no-owner --no-privileges "--snapshot=$snapshot")
pg_dump "${dump_opts[@]}" --schema=ops "--file=$work/ops-schema.dump" "$OPS_DATABASE_URL" 2>"$work/dump.err" \
  || die "pg_dump of schema ops failed: $(head -c 300 "$work/dump.err")"
pg_dump "${dump_opts[@]}" --table=public.ops_schema_migrations "--file=$work/ops-ledger.dump" "$OPS_DATABASE_URL" 2>"$work/dump.err" \
  || die "pg_dump of the migration ledger failed: $(head -c 300 "$work/dump.err")"
sq "commit;"
printf '\\q\n' >&"$snap_in"
exec {snap_in}>&- {snap_out}<&-
wait "$snap_pid" 2>/dev/null || true
snap_pid=""
pg_dump_version=$(pg_dump --version | tr -d '"\\')

# ── 3. bundle and encrypt ───────────────────────────────────────────────────
members=""
for m in ops-schema.dump ops-ledger.dump; do
  members+="${members:+,}{\"name\":\"$m\",\"size_bytes\":$(stat -c %s "$work/$m"),\"sha256\":\"$(sha256sum "$work/$m" | cut -d' ' -f1)\"}"
done
tar -C "$work" -cf "$work/bundle.tar" ops-schema.dump ops-ledger.dump

# Unique name (two runs in the same second wait for the next one).
while :; do
  stamp=$(date -u +%Y%m%dT%H%M%SZ)
  base="ops-$stamp"
  [[ -e $OPS_BACKUP_DIR/$base.$ext || -e $OPS_BACKUP_DIR/$base.manifest.json ]] || break
  sleep 1
done
archive="$base.$ext"
partial="$OPS_BACKUP_DIR/.$archive.partial"
if [[ $enc == age ]]; then
  age -r "$OPS_BACKUP_AGE_RECIPIENT" -o "$partial" "$work/bundle.tar" 2>"$work/enc.err" \
    || { rm -f -- "$partial"; die "age encryption failed (check OPS_BACKUP_AGE_RECIPIENT is an age public key)"; }
else
  # -pass env: keeps the passphrase out of the process list.
  openssl enc -aes-256-cbc -pbkdf2 -iter 600000 -salt -pass env:OPS_BACKUP_PASSPHRASE \
    -in "$work/bundle.tar" -out "$partial" 2>"$work/enc.err" \
    || { rm -f -- "$partial"; die "openssl encryption failed"; }
fi
mv -- "$partial" "$OPS_BACKUP_DIR/$archive"
size=$(stat -c %s "$OPS_BACKUP_DIR/$archive")
hash=$(sha256sum "$OPS_BACKUP_DIR/$archive" | cut -d' ' -f1)

# ── 4. manifest (one top-level key per line; the drill reads it with sed) ──
manifest="$base.manifest.json"
cat >"$OPS_BACKUP_DIR/.$manifest.partial" <<EOF
{
  "format": "mbm-ops-backup/1",
  "file": "$archive",
  "size_bytes": $size,
  "sha256": "$hash",
  "encryption": "$enc",
  "created_at": "$snapshot_at",
  "migration_level": "$level",
  "source": {"database": "$src_db", "system_identifier": $src_sysid, "server_version_num": "$server_version"},
  "pg_dump_version": "$pg_dump_version",
  "members": [$members],
  "stats": $stats
}
EOF
mv -- "$OPS_BACKUP_DIR/.$manifest.partial" "$OPS_BACKUP_DIR/$manifest"
log info "backup written" "\"file\":\"$archive\",\"size_bytes\":$size,\"migration_level\":\"$level\""

# ── 5. uploads ──────────────────────────────────────────────────────────────
uploaded=("local:$archive" "local:$manifest")
if ((s3)); then
  prefix=${OPS_BACKUP_S3_PREFIX:-ops-backups}
  for f in "$archive" "$manifest"; do
    aws s3 cp --only-show-errors --endpoint-url "$OPS_BACKUP_S3_ENDPOINT" \
      "$OPS_BACKUP_DIR/$f" "s3://$OPS_BACKUP_S3_BUCKET/$prefix/$f" 2>"$work/s3.err" \
      || die "S3 upload failed for $f (the local copy is kept)"
    uploaded+=("s3:$prefix/$f")
  done
else
  log info "S3 upload disabled (OPS_BACKUP_S3_BUCKET not set); local copy only"
fi

# ── 6. retention ────────────────────────────────────────────────────────────
PRUNED_JSON=null
[[ -n $retention_days ]] && prune "$retention_days"

printf '{"ok":true,"command":"backup","file":"%s","manifest":"%s","size_bytes":%s,"sha256":"%s","encryption":"%s","created_at":"%s","migration_level":"%s","uploaded":%s,"pruned":%s,"pruned_dry_run":%s}\n' \
  "$archive" "$manifest" "$size" "$hash" "$enc" "$snapshot_at" "$level" "$(json_list "${uploaded[@]}")" "$PRUNED_JSON" \
  "$([[ $dry_run == 1 ]] && echo true || echo false)"
