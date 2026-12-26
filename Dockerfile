FROM node:24-slim

ENV NODE_ENV=production \
    INVENTORY_DB=/data/inventory.sqlite

WORKDIR /app

COPY . .

RUN mkdir -p /data && chown -R node:node /app /data

USER node

EXPOSE 4310

CMD ["node", "--disable-warning=ExperimentalWarning", "app.mjs"]
