FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/package-lock.json ./server/
COPY server/prisma ./server/prisma
ENV DATABASE_URL=postgresql://workflow:local-dev-only@localhost:5432/workflow?schema=public
RUN npm ci --prefix server
COPY server/src ./server/src
COPY server/tsconfig.json server/vitest.config.ts ./server/
RUN npm run prisma:generate --prefix server && npm run build --prefix server
WORKDIR /app/server
COPY server/docker-entrypoint.sh ./docker-entrypoint.sh
RUN chmod +x docker-entrypoint.sh
ENV NODE_ENV=production
EXPOSE 5000
CMD ["./docker-entrypoint.sh"]
