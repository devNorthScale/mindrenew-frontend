FROM node:24-bookworm-slim

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund \
    && install -d -m 755 /app/data
COPY src/ ./src/
COPY web/ ./web/
COPY content/ ./content/

EXPOSE 4320
CMD ["node", "--disable-warning=ExperimentalWarning", "src/server.ts"]
