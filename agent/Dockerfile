FROM node:24-slim

WORKDIR /app

# 先安装依赖，源码变化时可以复用这一层缓存。
COPY package.json package-lock.json ./
RUN --mount=type=cache,id=bili-npm,target=/root/.npm npm ci --prefer-offline --no-audit --fetch-retries=1 --fetch-timeout=20000

COPY . .
RUN mkdir -p /app/data && chown -R node:node /app /app/data

USER node
EXPOSE 3000

CMD ["sh", "./docker-entrypoint.sh"]
