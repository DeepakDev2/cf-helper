# cf-helper-judge: long-running sandboxed execution service.
# Debian slim + all four toolchains. User code never runs as root and never
# sees a network (compose gives it none beyond the internal one).
FROM debian:bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
      g++ python3 default-jdk-headless nodejs npm coreutils util-linux \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --system --uid 10001 --create-home judge

WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev && npm cache clean --force
COPY judge.js ./

# node runs as root ONLY so it can demote each run to the `judge` user via
# runuser(1). The API surface is the internal network + JUDGE_TOKEN.
EXPOSE 8080
CMD ["node", "judge.js"]
