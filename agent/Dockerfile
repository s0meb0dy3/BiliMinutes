FROM node:24-slim

WORKDIR /app

# 先安装依赖，源码变化时可以复用这一层缓存。
COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN mkdir -p /app/data && chown -R node:node /app /app/data

USER node
EXPOSE 3000

CMD ["sh", "./docker-entrypoint.sh"]
