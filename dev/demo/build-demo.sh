#!/bin/sh
# Builds the online demo of Router Home: the real pages from home-ui/files/www/home, with the
# pretend router (dev/mock-core.js) answering instead of a router. Output: a folder you can open
# from any web server, e.g. GitHub Pages.
#   sh dev/demo/build-demo.sh [out-dir] [owner/repo]
set -e
HERE="$(cd "$(dirname "$0")" && pwd)"; TOP="$HERE/../.."
OUT="${1:-$TOP/demo-site}"; SLUG="${2:-${GITHUB_REPOSITORY:-}}"
rm -rf "$OUT"; mkdir -p "$OUT"
cp -r "$TOP/home-ui/files/www/home/." "$OUT/"
cp "$TOP/dev/mock-core.js" "$HERE/demo.js" "$HERE/demo.css" "$OUT/"
[ -n "$SLUG" ] && sed -i "s|REPO_SLUG|$SLUG|" "$OUT/demo.js" || sed -i 's|<a href="https://github.com/REPO_SLUG">Get Router Home</a>||' "$OUT/demo.js"
# the pretend router loads before the app's own scripts
sed -i 's|<script src="theme.js|<link rel="stylesheet" href="demo.css">\n<script src="mock-core.js"></script>\n<script src="demo.js"></script>\n<script src="theme.js|' "$OUT/index.html"
# the demo lives in a sub-folder (yourname.github.io/repo/), not at /home/ like on a router
sed -i "s#'/home/?u=#'./?u=#g" "$OUT"/*.js
touch "$OUT/.nojekyll"
echo "Demo built in $OUT"
