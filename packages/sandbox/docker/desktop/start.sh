#!/bin/sh
# Brings up the virtual screen, then keeps the container alive like the plain sandbox (sleep infinity).
# x11vnc: -localhost = only inside this container; -nopw is fine because the only way in is docker exec,
# which the API allows only for the run's owner.
Xvfb :99 -screen 0 1280x800x24 -nolisten tcp >/dev/null 2>&1 &
for _ in 1 2 3 4 5 6 7 8 9 10; do [ -e /tmp/.X11-unix/X99 ] && break; sleep 0.3; done
fluxbox >/dev/null 2>&1 &
x11vnc -display :99 -localhost -rfbport 5900 -forever -shared -nopw -quiet >/dev/null 2>&1 &
exec sleep infinity
