#!/bin/bash
# Syntax-check every ES module of the web app (as .mjs, so module rules apply).
# usage: check-modules.sh <web/js dir>
dir=$(mktemp -d)
bad=0; n=0
while IFS= read -r f; do
  cp "$f" "$dir/check.mjs"; n=$((n+1))
  if ! out=$(node --check "$dir/check.mjs" 2>&1); then echo "FAIL  $f"; echo "$out" | head -6; bad=1; fi
done < <(find "$1" -name '*.js' | sort)
rm -rf "$dir"
echo "checked $n modules, failures: $bad"
exit $bad
