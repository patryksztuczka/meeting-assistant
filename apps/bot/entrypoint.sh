#!/bin/bash
set -euo pipefail

export XDG_RUNTIME_DIR="/tmp/runtime-$(id -u)"
mkdir -p "$XDG_RUNTIME_DIR"
chmod 700 "$XDG_RUNTIME_DIR"

Xvfb :99 -screen 0 1280x800x24 -nolisten tcp >/tmp/xvfb.log 2>&1 &

pulseaudio -D --exit-idle-time=-1 --disallow-exit --log-target=file:/tmp/pulse.log
for _ in $(seq 1 50); do pactl info >/dev/null 2>&1 && break; sleep 0.1; done
pactl load-module module-null-sink sink_name=meetbot sink_properties=device.description=meetbot >/dev/null
pactl set-default-sink meetbot
pactl load-module module-null-sink sink_name=nomic sink_properties=device.description=nomic >/dev/null
pactl set-default-source nomic.monitor

for _ in $(seq 1 50); do [ -e /tmp/.X11-unix/X99 ] && break; sleep 0.1; done

exec "$@"
