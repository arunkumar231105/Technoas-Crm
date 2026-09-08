#!/bin/sh
# Put the /api/printshop/ route back if it is missing, before nginx starts.
#
# WHY: the lead panel's Quote / Invoice / Payment / Sales Order tabs all talk to
# the Printshop bridge, which is a separate container. If nginx has no route for
# /api/printshop/, the request falls through to the CRM backend, which does not
# know those paths and answers 404 — and every tab shows "Printshop is not
# reachable / Not found". That route has been lost more than once, because the
# deploy tooling rewrites nginx.conf.
#
# So the route is not trusted to survive in nginx.conf alone. This script lives
# outside the app image and is mounted in by docker-compose.override.yml, which
# the deploy tooling does not touch. nginx's own entrypoint runs everything in
# /docker-entrypoint.d/ before starting, so the route is checked on every single
# start and restored if it is gone. It is idempotent: when the route is already
# there, it does nothing.
set -e

CONF=/etc/nginx/conf.d/default.conf
[ -f "$CONF" ] || exit 0

if grep -q 'location /api/printshop/' "$CONF"; then
  echo "$0: /api/printshop/ route present"
  exit 0
fi

echo "$0: /api/printshop/ route MISSING — restoring it"

# Insert into the first server block. A location may sit anywhere inside it, so
# the opening brace is the one anchor that cannot drift with the rest of the file.
# The anchor is matched as plain fields, not a regex: busybox awk (this is an
# alpine image) reads the brace in /^server[[:space:]]*{/ as the start of an
# interval and rejects the pattern outright — the guard failed on the very run
# it was written for.
awk '
  !done && $1 == "server" && $NF == "{" {
    print
    print "  # Restored by /docker-entrypoint.d/40-ensure-printshop-route.sh —"
    print "  # nginx.conf lost this route again. See that script for why."
    print "  location /api/printshop/ {"
    print "    set $printshop_bridge printshop_bridge;"
    print "    proxy_pass http://$printshop_bridge:3005;"
    print "    proxy_http_version 1.1;"
    print "    proxy_set_header Host $host;"
    print "    proxy_set_header X-Real-IP $remote_addr;"
    print "    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;"
    print "    proxy_set_header Authorization $http_authorization;"
    print "    proxy_set_header Connection \"\";"
    print "    proxy_buffering off;"
    print "    proxy_cache off;"
    print "    proxy_read_timeout 3600s;"
    print "    proxy_send_timeout 3600s;"
    print "  }"
    done = 1
    next
  }
  { print }
' "$CONF" > "$CONF.tmp"

# Only swap it in if nginx agrees the result parses. A broken config would take
# the whole CRM down, which is far worse than the tab this is fixing.
cp "$CONF" "$CONF.bak"
mv "$CONF.tmp" "$CONF"
if ! nginx -t >/dev/null 2>&1; then
  echo "$0: restored config did not parse — putting the original back"
  mv "$CONF.bak" "$CONF"
  exit 0
fi
rm -f "$CONF.bak"
echo "$0: route restored"
