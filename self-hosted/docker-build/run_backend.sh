#! /bin/bash

export DATA_DIR=${DATA_DIR:-/convex/data}
export TMPDIR=${TMPDIR:-"$DATA_DIR/tmp"}
export STORAGE_DIR=${STORAGE_DIR:-"$DATA_DIR/storage"}
export SQLITE_DB=${SQLITE_DB:-"$DATA_DIR/db.sqlite3"}

# Database driver flags matching DbDriverTag values
POSTGRES_DB_FLAGS=(--db postgres-v5)
MYSQL_DB_FLAGS=(--db mysql-v5)

set -e
mkdir -p "$TMPDIR" "$STORAGE_DIR"

source ./read_credentials.sh

# Determine database configuration
if [ -n "$POSTGRES_URL" ]; then
    DB_SPEC="$POSTGRES_URL"
    DB_FLAGS=("${POSTGRES_DB_FLAGS[@]}")
elif [ -n "$MYSQL_URL" ]; then
    DB_SPEC="$MYSQL_URL"
    DB_FLAGS=("${MYSQL_DB_FLAGS[@]}")
elif [ -n "$DATABASE_URL" ]; then
    echo "Warning: DATABASE_URL is deprecated. Please use POSTGRES_URL for PostgreSQL or MYSQL_URL for MySQL connections instead."
    DB_SPEC="$DATABASE_URL"
    DB_FLAGS=("${POSTGRES_DB_FLAGS[@]}")  # Maintain backwards compatibility with existing DATABASE_URL behavior
else
    # Otherwise fallback to SQLite
    DB_SPEC="$SQLITE_DB"
    DB_FLAGS=()
fi

# Check if all required S3 environment variables are present
MISSING_VARS=()
[ -z "$AWS_REGION" ] && MISSING_VARS+=("AWS_REGION")
[ -z "$S3_STORAGE_EXPORTS_BUCKET" ] && MISSING_VARS+=("S3_STORAGE_EXPORTS_BUCKET")
[ -z "$S3_STORAGE_SNAPSHOT_IMPORTS_BUCKET" ] && MISSING_VARS+=("S3_STORAGE_SNAPSHOT_IMPORTS_BUCKET")
[ -z "$S3_STORAGE_MODULES_BUCKET" ] && MISSING_VARS+=("S3_STORAGE_MODULES_BUCKET")
[ -z "$S3_STORAGE_FILES_BUCKET" ] && MISSING_VARS+=("S3_STORAGE_FILES_BUCKET")
[ -z "$S3_STORAGE_SEARCH_BUCKET" ] && MISSING_VARS+=("S3_STORAGE_SEARCH_BUCKET")

if [ ${#MISSING_VARS[@]} -eq 0 ]; then
    STORAGE_FLAGS=(--s3-storage)
else
    if [ ${#MISSING_VARS[@]} -lt 6 ]; then
        echo "Warning: Some AWS/S3 environment variables are missing. Falling back to local storage."
        echo "Missing variables: ${MISSING_VARS[*]}"
    fi
    STORAGE_FLAGS=(--local-storage "$STORAGE_DIR")
fi

# Keep the instance secret and the database URL out of the backend's command
# line, and out of its environment, which Node.js action processes inherit.
# read_credentials.sh has saved the secret to disk. The database URL is handed
# over on a pipe (file descriptor 3), so it isn't written to the data volume.
DB_SPEC_ARGS=("$DB_SPEC")
if [ "$DB_SPEC" != "$SQLITE_DB" ]; then
    exec 3<<<"$DB_SPEC"
    DB_SPEC_ARGS=(--db-spec-file /dev/fd/3)
fi
unset INSTANCE_SECRET POSTGRES_URL MYSQL_URL DATABASE_URL DB_SPEC

# --port and --site-proxy-port are internal to the container, so we pick them to
# avoid conflicts in the container.
# --convex-origin and --convex-site are how the backend can be contacted from
# the outside world. They show up in storage urls, action callbacks, etc.

exec ./convex-local-backend "$@" \
    --instance-name "$INSTANCE_NAME" \
    --instance-secret-file "$CREDENTIALS_DIR/instance_secret" \
    --port 3210 \
    --site-proxy-port 3211 \
    --convex-origin "$CONVEX_CLOUD_ORIGIN" \
    --convex-site "$CONVEX_SITE_ORIGIN" \
    --beacon-tag "self-hosted-docker" \
    ${DISABLE_BEACON:+--disable-beacon} \
    ${REDACT_LOGS_TO_CLIENT:+--redact-logs-to-client} \
    ${DO_NOT_REQUIRE_SSL:+--do-not-require-ssl} \
    "${DB_FLAGS[@]}" \
    "${STORAGE_FLAGS[@]}" \
    "${DB_SPEC_ARGS[@]}"
