#!/bin/sh
# only one service may drive the front light: turn the others off
for s in sbe-led status-led home-ui-light; do
	[ -x /etc/init.d/$s ] || continue
	/etc/init.d/$s stop >/dev/null 2>&1
	/etc/init.d/$s disable >/dev/null 2>&1
done
# 1.0.1 and older used 18 % green, which looks magenta: move the old default to the new one
[ "$(uci -q get sbe-rgb-led.main.green_balance)" = 18 ] && { uci set sbe-rgb-led.main.green_balance=75; uci commit sbe-rgb-led; }
/etc/init.d/sbe-rgb-led enable
/etc/init.d/sbe-rgb-led restart
