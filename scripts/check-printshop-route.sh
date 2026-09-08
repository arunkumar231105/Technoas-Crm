#!/bin/sh
# Is the Printshop bridge reachable through every door the CRM is opened by?
#
# The lead panel's Quote / Invoice / Payment / Sales Order tabs all go through
# /api/printshop/. When nginx has no route for it the request lands on the CRM
# backend, which answers 404, and every tab reads "Printshop is not reachable /
# Not found". That route has been dropped more than once by the deploy tooling,
# and it was once present on the domain but missing on the IP-and-port endpoint,
# so the same build worked on one laptop and failed on another.
#
# A healthy answer here is 401 "Missing token" — that is the bridge itself
# turning away an unauthenticated check. A 404 means the request never reached
# the bridge, which is the fault this watches for.
#
# Runs from cron. Writes only when something is wrong, so a quiet log means the
# doors are open.
LOG=/var/log/technocas-printshop-route.log
FAILED=0

check() {
  name=$1
  url=$2
  code=$(curl -s -k -o /dev/null -w '%{http_code}' --max-time 10 "$url" 2>/dev/null)
  case "$code" in
    401|403|200)
      ;;
    404)
      echo "$(date -Is)  BROKEN  $name -> 404, nginx has no /api/printshop/ route ($url)" >> "$LOG"
      FAILED=1
      ;;
    *)
      echo "$(date -Is)  UNREACHABLE  $name -> HTTP $code ($url)" >> "$LOG"
      FAILED=1
      ;;
  esac
}

check "IP endpoint"  "http://127.0.0.1:8190/api/printshop/health"
check "lms domain"   "https://lms.decoinkssuite.com/api/printshop/health"
check "bridge direct" "http://127.0.0.1:8195/api/printshop/health"

if [ "$FAILED" = "1" ]; then
  # Restarting the frontend re-runs the entrypoint guard, which puts a missing
  # route back. Cheap, and it fixes the commonest cause on its own.
  echo "$(date -Is)  restarting technocas_frontend to re-run the route guard" >> "$LOG"
  docker restart technocas_frontend >/dev/null 2>&1 || true
fi

tail -n 500 "$LOG" > "$LOG.tmp" 2>/dev/null && mv "$LOG.tmp" "$LOG"
exit 0
