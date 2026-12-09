# Optional local-only Docker image for Secret Santa persistence & SMTP email dispatch.
# NOT needed for GitHub Pages (which serves /docs statically with zero persistence).
FROM node:22-alpine

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY bin ./bin
COPY src ./src
COPY docs ./docs
COPY templates ./templates

RUN mkdir -p /app/data

ENV HOST=0.0.0.0
ENV PORT=8787
ENV SECRET_SANTA_DATA_DIR=/app/data

EXPOSE 8787

CMD ["node", "bin/santas-helper.mjs", "secret-santa", "serve", "--host", "0.0.0.0", "--port", "8787", "--data-dir", "/app/data"]
