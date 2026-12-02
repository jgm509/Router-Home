#!/bin/sh
# Set Router Home's version everywhere it appears, in one go:
#   tools/set-version.sh 3.2.1 [build]
# Makefile, usr/share/home-ui/version (shown in the app), the service worker
# cache name and the ?v= cache-busting on every file in index.html.
# A build stamp (make-release.sh passes the date and time) goes into the cache
# name and ?v= only, so two test builds of the same version don't get served
# from the browser's cache; the version the app shows stays X.Y.Z.
set -e
V="$1"
echo "$V" | grep -qE '^[0-9]+\.[0-9]+\.[0-9]+$' || { echo "usage: $0 X.Y.Z [build]" >&2; exit 1; }
K="$V"; [ -n "$2" ] && K="$V-$(echo "$2" | tr -cd '0-9')"
cd "$(dirname "$0")/.."
F=files
sed -i "s/^PKG_VERSION:=.*/PKG_VERSION:=$V/" Makefile
echo "$V" > $F/usr/share/home-ui/version
sed -i "s/^const VERSION = '[^']*';/const VERSION = '$K';/" $F/www/home/sw.js
sed -i "s/?v=[0-9][0-9.-]*\"/?v=$K\"/g" $F/www/home/index.html
echo "Version set to $V (cache key $K):"
grep -n '^PKG_VERSION' Makefile
grep -n '^const VERSION' $F/www/home/sw.js
printf 'index.html: %s files now ?v=%s, %s other\n' \
	"$(grep -c "?v=$K\"" $F/www/home/index.html)" "$K" "$(grep -o '?v=[0-9.-]*"' $F/www/home/index.html | grep -vc "?v=$K\"")"
