FROM node:24-slim

ENV NODE_ENV=production \
    INVENTORY_HOST=0.0.0.0 \
    INVENTORYOPS_DEPLOYMENT_MODE=web \
    INVENTORYOPS_HTTPS_ONLY=0 \
    INVENTORY_DB=/data/inventory.sqlite

WORKDIR /app

COPY . .

RUN mkdir -p /data && chown -R node:node /app /data

USER node

EXPOSE 4310

CMD ["node", "--disable-warning=ExperimentalWarning", "app.mjs"]
