#!/usr/bin/env bash
# Prints a Gradle log tail and re-emits it as workflow annotations + step
# summary. Raw Actions logs are served from a storage host that some clients
# cannot reach; annotations and step summaries always are.
#
# Usage: report-gradle-failure.sh <logfile> <exit-status>
set -uo pipefail

LOG="${1:?log file required}"
STATUS="${2:-1}"

[ -f "$LOG" ] || { echo "No Gradle log at $LOG"; exit 0; }

echo "----- last 80 lines of $LOG -----"
tail -80 "$LOG"

if [ "$STATUS" -eq 0 ]; then
  exit 0
fi

# 1. Annotations: real compile errors first, then the raw tail as a fallback.
MATCHES=$(grep -hE "error:|^e: |FAILURE:|What went wrong|Caused by:|Execution failed|Task .* FAILED|Could not (resolve|find|download)|Unsupported class|Android Gradle plugin requires|SDK location not found|license" "$LOG" | head -40 || true)

if [ -n "$MATCHES" ]; then
  printf '%s\n' "$MATCHES" | while IFS= read -r line; do
    [ -z "$line" ] && continue
    # GitHub truncates an annotation at 900 chars in practice.
    echo "::error::$(printf '%s' "$line" | tail -c 800)"
  done
fi

# 2. The decisive lines: "> Task ... FAILED", "e: file:line: message", "error: "
echo "----- failing task / compiler errors -----"
DECISIVE=$(grep -hE "^> Task .*FAILED|^e: |error: |What went wrong|Execution failed|Caused by:|Unresolved reference|^[a-zA-Z0-9_/.]+\\.java:[0-9]+: error" "$LOG" | head -30 || true)
if [ -n "$DECISIVE" ]; then
  printf '%s\n' "$DECISIVE"
  printf '%s\n' "$DECISIVE" | while IFS= read -r line; do
    echo "::error::$(printf '%s' "$line" | tail -c 800)"
  done
else
  echo "(no decisive lines found)"
fi

# 3. Step summary, so the failure is readable in the UI without the raw log.
{
  echo "### Gradle failed (exit $STATUS)"
  echo ""
  echo "#### Decisive lines"
  echo '```'
  [ -n "$DECISIVE" ] && printf '%s\n' "$DECISIVE" || echo "(none)"
  echo '```'
  echo "#### Tail"
  echo '```'
  tail -40 "$LOG"
  echo '```'
} >> "${GITHUB_STEP_SUMMARY:-/dev/null}"

exit 0
