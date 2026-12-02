#!/bin/sh
# Build a Router Home release, ready to attach to a GitHub release:
#   tools/make-release.sh 3.2.2
# Sets the version everywhere, then writes to ./release/:
#   home-ui.tar.gz          the release (with the add-on catalog packed in)
#   home-ui.tar.gz.sig      its signature (made with ~/router-home-keys/release.sec)
#   home-ui-X.Y.Z.tar.gz    the same file with the version in its name
#   home-ui-X.Y.Z.tar.gz.sig  and its signature
#   install.sh              the one-line installer
# Routers before 3.4.0 only find the plain home-ui.tar.gz, so attach both names.
set -e
V="${1#v}"
cd "$(dirname "$0")/.."
. tools/usign.sh
SEC="${HOME_UI_KEY:-$HOME/router-home-keys/release.sec}"
PUB=files/usr/share/home-ui/release.pub
die() { echo "make-release: $*" >&2; exit 1; }
echo "$V" | grep -qE '^[0-9]+\.[0-9]+(\.[0-9]+)?$' || die "give the version like 3.4.0 or 3.4"
[ -s "$PUB" ] || die "no $PUB (only for the very first release ever: tools/make-key.sh)"
[ -s "$SEC" ] || die "the release key is not at $SEC. Do NOT make a new one (routers would refuse the update): copy your backup of release.sec there, or set HOME_UI_KEY=/path/to/release.sec"
# the secret key must be the one whose public half ships in release.pub — checked before anything is built
[ "$("$USIGN" -F -s "$SEC")" = "$("$USIGN" -F -p "$PUB")" ] || die "$SEC is not the Router Home release key (its id differs from release.pub). Use the right backup"
# install.sh carries the same public key as release.pub: write it in (a fresh
# copy of the source has an empty KEY line)
sed -i "s|^KEY='[^']*'|KEY='$(sed -n 2p "$PUB")'|" install.sh
grep -q "^KEY='$(sed -n 2p "$PUB")'" install.sh || die "could not write the key from $PUB into install.sh"

sh tools/set-version.sh "$V" "$(date +%Y%m%d%H%M%S)"

OUT=release; rm -rf "$OUT"; mkdir "$OUT"
STAGE="$(mktemp -d)"; trap 'rm -rf "$STAGE"' EXIT
mkdir "$STAGE/home-ui"
tar --exclude=./release --exclude=./.git --exclude=./addons/dist -cf - . | tar -xf - -C "$STAGE/home-ui"
rm -rf "$STAGE/home-ui/files/usr/share/home-ui/catalog"
sh addons/pack.sh "$STAGE/home-ui/files/usr/share/home-ui/catalog" >/dev/null
tar --owner=0 --group=0 -C "$STAGE" -czf "$OUT/home-ui.tar.gz" home-ui
! tar tzf "$OUT/home-ui.tar.gz" | grep -qE '\.sec$|keystore|\.jks$' || die "a private key ended up in the release: stopped"

"$USIGN" -S -m "$OUT/home-ui.tar.gz" -s "$SEC" -x "$OUT/home-ui.tar.gz.sig"
"$USIGN" -V -q -m "$OUT/home-ui.tar.gz" -p "$PUB" -x "$OUT/home-ui.tar.gz.sig" || die "the signature doesn't verify"
# the same release under its versioned name (same bytes, so the same signature)
cp "$OUT/home-ui.tar.gz" "$OUT/home-ui-$V.tar.gz"
cp "$OUT/home-ui.tar.gz.sig" "$OUT/home-ui-$V.tar.gz.sig"
"$USIGN" -V -q -m "$OUT/home-ui-$V.tar.gz" -p "$PUB" -x "$OUT/home-ui-$V.tar.gz.sig" || die "the signature of home-ui-$V.tar.gz doesn't verify"
cp install.sh "$OUT/"

echo ""
echo "Router Home $V is ready in $(pwd)/$OUT:"
ls -l "$OUT" | sed 1d
echo "sha256 $(sha256sum "$OUT/home-ui.tar.gz" | cut -d' ' -f1)"
echo "Attach all five files to the v$V release on GitHub."
