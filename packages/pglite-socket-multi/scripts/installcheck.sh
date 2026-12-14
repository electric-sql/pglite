#!/bin/bash
#
# Run the regression tests of Postgres ("make installcheck" of
# src/test/regress) against multi-process PGlite, through the socket server
# of this package.
#
# The server is PGlite; the client side is native: pg_regress and psql are
# built here from the same Postgres source (postgres-pglite), once.
#
# Needs: `pnpm wasm:build:multi` and `pnpm ts:build` done, Node.js >= 24, and
# a C toolchain (gcc, make, bison, flex) for the native tools.
#
# Usage: scripts/installcheck.sh [pg_regress options and/or test names]
#   no argument: the whole parallel_schedule, one test at a time, as
#   "make installcheck" does. With test names, only those tests (test_setup
#   first, most tests need it), for example:
#     scripts/installcheck.sh test_setup boolean int4
#
# Environment:
#   WORK=dir          where everything goes (default: ./.installcheck)
#   PORT=n            port of the server (default: 54329)
#   MAX_CONNECTIONS=n tests run at once (default: 1, as "make installcheck")
#   PG_SETTINGS       more server settings, e.g. "fsync=off shared_buffers=64MB"
#
# The differences end up in $WORK/run/regression.diffs.

set -u
PKG=$(cd "$(dirname "$0")/.." && pwd)
REPO=$(cd "$PKG/../.." && pwd)
PGSRC=$REPO/postgres-pglite
WORK=${WORK:-$PKG/.installcheck}
PORT=${PORT:-54329}
MAX_CONNECTIONS=${MAX_CONNECTIONS:-1}
NATIVE=$WORK/native
RUN=$WORK/run

# ---- the native client tools, from the same source as the server
if [ ! -x "$NATIVE/src/test/regress/pg_regress" ] || [ ! -x "$NATIVE/src/bin/psql/psql" ]; then
    echo "Building native psql and pg_regress in $NATIVE ..."
    rm -rf "$NATIVE" && mkdir -p "$NATIVE" || exit 1
    # (a copy: the source tree itself may be configured for emscripten)
    git -C "$PGSRC" archive HEAD | tar -x -C "$NATIVE" || exit 1
    (
        cd "$NATIVE" &&
        ./configure --without-readline --without-zlib --without-icu > configure.log 2>&1 &&
        make -C src/backend generated-headers > make.log 2>&1 &&
        for dir in src/common src/port src/interfaces/libpq src/fe_utils src/bin/psql; do
            make -j"$(nproc)" -C $dir >> make.log 2>&1 || exit 1
        done &&
        make -j"$(nproc)" -C src/test/regress pg_regress >> make.log 2>&1
    ) || { echo "error: native build failed, see $NATIVE/configure.log and $NATIVE/make.log"; exit 1; }
fi

REGRESS_SO=$PGSRC/dist-multi/regress/regress.so
[ -f "$REGRESS_SO" ] || { echo "error: $REGRESS_SO is missing, run pnpm wasm:build:multi"; exit 1; }
[ -f "$PKG/dist/scripts/server.js" ] || { echo "error: $PKG/dist is missing, run pnpm ts:build"; exit 1; }

# ---- a new database, and an installation of its own to add regress.so to
rm -rf "$RUN" && mkdir -p "$RUN/runtime" || exit 1
SERVER_LOG=$RUN/server.log
SETTINGS=()
for s in ${PG_SETTINGS:-}; do SETTINGS+=("--set=$s"); done

# The test files are read and written by the server too (COPY): it sees
# them at the same paths as pg_regress.
INPUTDIR=$NATIVE/src/test/regress
node "$PKG/dist/scripts/server.js" \
    --db="$RUN/pgdata" --port="$PORT" --runtime-dir="$RUN/runtime" \
    --mount="$INPUTDIR" --mount="$RUN" \
    --max-connections=40 "${SETTINGS[@]}" \
    --debug=1 > "$SERVER_LOG" 2>&1 &
SERVER_PID=$!
trap 'kill -INT $SERVER_PID 2>/dev/null; wait $SERVER_PID 2>/dev/null' EXIT

# the installation is unpacked when the server starts: add the library of
# the tests before the first test asks for it
for i in $(seq 1 600); do
    [ -d "$RUN/runtime/lib/postgresql" ] && break
    kill -0 $SERVER_PID 2>/dev/null || { echo "error: the server did not start"; cat "$SERVER_LOG"; exit 1; }
    sleep 0.1
done
cp "$REGRESS_SO" "$RUN/runtime/lib/postgresql/" || exit 1

export LD_LIBRARY_PATH=$NATIVE/src/interfaces/libpq${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}
export PGSSLMODE=disable
for i in $(seq 1 600); do
    "$NATIVE/src/bin/psql/psql" -h 127.0.0.1 -p "$PORT" -U postgres -d postgres -Atc 'select 1' > /dev/null 2>&1 && break
    kill -0 $SERVER_PID 2>/dev/null || { echo "error: the server did not start"; cat "$SERVER_LOG"; exit 1; }
    sleep 0.1
done

# no argument, or only options: the schedule of "make installcheck"
SCHEDULE=(--schedule="$INPUTDIR/parallel_schedule")
for arg in "$@"; do
    case "$arg" in -*) ;; *) SCHEDULE=() ;; esac
done

cd "$RUN" && "$NATIVE/src/test/regress/pg_regress" \
    --inputdir="$INPUTDIR" --outputdir="$RUN" --bindir="$NATIVE/src/bin/psql" \
    --dlpath=/pglite/lib/postgresql --max-concurrent-tests=20 \
    --host=127.0.0.1 --port="$PORT" --user=postgres \
    --max-connections="$MAX_CONNECTIONS" "${SCHEDULE[@]}" "$@"
STATUS=$?
echo "pg_regress exit status: $STATUS (diffs: $RUN/regression.diffs, server log: $SERVER_LOG)"
exit $STATUS
