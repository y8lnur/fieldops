# FieldOps BI frontend (Next.js 16, кастомная сборка). Multi-stage: build → run.
FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
# BACKEND_URL нужен только для rewrites в рантайме (next start), при билде не важен.
RUN npm run build

FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production
# next start обслуживает готовый билд; нужны node_modules (не standalone-режим).
COPY --from=build /app/package.json /app/package-lock.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/.next ./.next
COPY --from=build /app/public ./public
COPY --from=build /app/next.config.ts ./
EXPOSE 3000
CMD ["npm", "run", "start"]
