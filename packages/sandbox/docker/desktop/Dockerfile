# Desktop sandbox for runs with a live view: harness-sandbox + a virtual screen, a window manager,
# Chromium and a VNC server. Build once (after pnpm sandbox:build): pnpm sandbox:build:desktop
# The container still runs with --network none. VNC listens on the container's own loopback only;
# the API reaches it through `docker exec ... socat`, so no port is ever published on the host.
FROM harness-sandbox:latest

RUN apt-get update \
 && apt-get install -y --no-install-recommends xvfb x11vnc fluxbox socat chromium fonts-dejavu-core \
 && rm -rf /var/lib/apt/lists/*

# No wallpaper setter: without one, fluxbox pops up a warning window on the shared screen.
RUN ln -sf /bin/true /usr/bin/fbsetbg

COPY start.sh /usr/local/bin/harness-desktop
RUN chmod +x /usr/local/bin/harness-desktop

# docker exec inherits this, so commands the agent runs draw on the same screen.
ENV DISPLAY=:99
WORKDIR /workspace
CMD ["harness-desktop"]
