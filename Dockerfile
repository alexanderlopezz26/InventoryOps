FROM node:24-slim

ENV NODE_ENV=production \
    INVENTORY_DB=/data/inventory.sqlite

WORKDIR /app

COPY . .

RUN mkdir -p /data

EXPOSE 3000

CMD ["node", "--disable-warning=ExperimentalWarning", "app.mjs"]
