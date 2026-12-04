FROM node:26.13.0-bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    DISPLAY=:99 \
    PULSE_SINK=meetbot \
    LANG=C.UTF-8 \
    NODE_ENV=production

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      tini xvfb pulseaudio pulseaudio-utils ffmpeg ca-certificates \
      fonts-liberation fonts-noto-color-emoji procps \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /bot

COPY dist/package.json ./package.json
RUN npm install --omit=dev --no-audit --no-fund \
 && npx playwright install --with-deps --no-shell chromium \
 && rm -rf /var/lib/apt/lists/* /root/.npm /root/.cache

RUN useradd --create-home --uid 10001 bot

COPY --chmod=755 entrypoint.sh ./entrypoint.sh
COPY NOTICE ./NOTICE
COPY licenses ./licenses
COPY dist/main.mjs ./dist/main.mjs

ARG BOT_VERSION=dev
ENV BOT_VERSION=$BOT_VERSION

USER bot
ENTRYPOINT ["/usr/bin/tini", "--", "/bot/entrypoint.sh"]
CMD ["node", "/bot/dist/main.mjs"]
