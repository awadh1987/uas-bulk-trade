FROM node:22-alpine AS base
WORKDIR /app

FROM base AS deps
COPY package.json package-lock.json ./
RUN npm ci

FROM base AS builder
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npx prisma generate
ENV UAS_BUILD_TARGET=cloud
ENV NEXT_PUBLIC_UAS_BUILD_TARGET=cloud
ENV UAS_STANDALONE=1
RUN npm run build

FROM base AS runner
RUN apk add --no-cache postgresql-client curl \
  && addgroup -S -g 1001 nextjs \
  && adduser -S -u 1001 -G nextjs nextjs
ENV NODE_ENV=production
ENV PORT=3010
ENV HOSTNAME=0.0.0.0
COPY --from=builder --chown=nextjs:nextjs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nextjs /app/.next/static ./.next/static
COPY --from=builder --chown=nextjs:nextjs /app/public ./public
COPY --from=builder --chown=nextjs:nextjs /app/prisma ./prisma

USER nextjs
EXPOSE 3010
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD curl -fsS http://127.0.0.1:${PORT}/api/health || exit 1
CMD ["node", "server.js"]
