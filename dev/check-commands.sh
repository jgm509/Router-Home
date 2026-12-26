#!/bin/sh
# Finds commands that stock OpenWrt 25.12 doesn't have (or lacks options of) in the router's scripts.
# A line may use one when it checks first (have x, command -v x), or ends with "# ok: <reason>".
cd "$(dirname "$0")/../home-ui/files" || exit 1
MISSING="timeout od stat tac paste diff base64 shuf arping pkill nohup usleep realpath xxd comm join fold expand column seq2 numfmt bash python3 perl sudo getent ss jq rev tee2 split csplit nl truncate2 install dig host whois"
find usr etc -type f | while read -r f; do
	head -c 40 "$f" | grep -q '^#!/bin/sh' || case "$f" in *.sh) ;; *) continue ;; esac
	awk -v F="$f" -v M="$MISSING" 'BEGIN { n = split(M, m, " ") }
		/^[ \t]*#/ || /# ok:/ { next }
		{ l = $0; gsub(/"[^"$`]*"/, "\"\"", l); gsub(/\047[^\047]*\047/, "\047\047", l)
		for (i = 1; i <= n; i++) { c = m[i]
			if (l ~ ("(^[ \t]*|[;|&(`{!][ \t]*|(then|do|else)[ \t]+)" c "([ \t]|$)") && l !~ ("(have|command -v|which) " c) && l !~ (c "\\)")) printf "%s:%d: “%s” is not in stock OpenWrt: %s\n", F, NR, c, substr($0, 1, 90) } }' "$f"
	grep -nE '(^|[^p])grep -[a-zA-Z]*P|sed -[a-zA-Z]*z|ip neigh del|date -Is|readlink -e' "$f" | sed "s#^#$f:#; s#\$#   <- option stock OpenWrt lacks#"
done
