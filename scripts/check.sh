#!/bin/sh
# Runs Ledger's module checker on this repository: validates the manifest the
# way Ledger does, then (with TEST_DATABASE_URL) loads the module into a real
# Ledger on a scratch database and calls its routes.
#
#   sh scripts/check.sh [--serve 8098]
#
# Needs a Ledger checkout: $LEDGER_DIR, a sibling directory (../Accounting,
# ../Bookeeping, ../ledger), or it shallow-clones mastifdogo/Bookeeping. The
# checker is <ledger>/tools/modules/check-module.ts (older Ledger checkouts:
# <ledger>/.claude/skills/ledger-module/scripts/check-module.ts).
set -eu
repo=$(cd "$(dirname "$0")/.." && pwd)
checkers="tools/modules/check-module.ts .claude/skills/ledger-module/scripts/check-module.ts"
# Prints the checker path inside Ledger checkout $1, or fails if it has none.
find_checker() {
	for c in $checkers; do
		if [ -f "$1/$c" ]; then
			echo "$c"
			return 0
		fi
	done
	return 1
}
ledger=${LEDGER_DIR:-}
if [ -z "$ledger" ]; then
	for d in "$repo/../Accounting" "$repo/../Bookeeping" "$repo/../ledger" "$repo/../../Accounting" "${TMPDIR:-/tmp}/ledger-for-modules"; do
		if find_checker "$d" >/dev/null; then
			ledger=$(cd "$d" && pwd)
			break
		fi
	done
fi
if [ -z "$ledger" ]; then
	ledger="${TMPDIR:-/tmp}/ledger-for-modules"
	echo "Cloning Ledger into $ledger (set LEDGER_DIR to use another checkout)" >&2
	git clone --quiet --depth 1 https://github.com/mastifdogo/Bookeeping "$ledger"
fi
checker=$(find_checker "$ledger") || { echo "$ledger has no tools/modules/check-module.ts; update that Ledger checkout" >&2; exit 2; }
[ -d "$ledger/backend/node_modules" ] || (cd "$ledger/backend" && npm ci --silent)
exec node "$ledger/$checker" "$repo" "$@"
