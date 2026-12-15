ARG NODE_IMAGE=docker.m.daocloud.io/library/node:22-alpine

# Build stage
FROM ${NODE_IMAGE} AS builder

WORKDIR /app

RUN apk add --no-cache openssl

ARG NPM_REGISTRY=https://registry.npmmirror.com

# Copy package files
COPY package*.json ./

# Install full dependencies for build-time tooling such as Nest CLI and Prisma
RUN npm config set registry "${NPM_REGISTRY}" \
  && npm config set fund false \
  && npm config set audit false \
  && npm ci --prefer-offline --no-audit --no-fund \
  && npm cache clean --force

COPY nest-cli.json tsconfig.json tsconfig.build.json prisma.config.ts ./
COPY prisma ./prisma
COPY src ./src

# The build generates the Prisma client using a placeholder URL.
RUN npm run build \
  && npm prune --omit=dev --no-audit --no-fund

# Production stage
FROM ${NODE_IMAGE} AS runner

# Install dumb-init
RUN apk add --no-cache dumb-init curl openssl

# Create non-root user
RUN addgroup -g 1001 -S nodejs && adduser -S nestjs -u 1001

RUN mkdir -p /app && chown nestjs:nodejs /app
WORKDIR /app

# Copy runtime artifacts from builder stage
COPY --from=builder --chown=nestjs:nodejs /app/package*.json ./
COPY --from=builder --chown=nestjs:nodejs /app/dist ./dist
COPY --from=builder --chown=nestjs:nodejs /app/node_modules ./node_modules
COPY --from=builder --chown=nestjs:nodejs /app/prisma ./prisma
COPY --from=builder --chown=nestjs:nodejs /app/prisma.config.ts ./prisma.config.ts
COPY --chown=nestjs:nodejs docs ./docs

USER nestjs

# Set environment to production
ENV NODE_ENV=production

# Add health check
HEALTHCHECK --interval=30s --timeout=10s --start-period=5s --retries=3 \
  CMD curl -f http://localhost:3000/api/v1/health || exit 1

# Expose port
EXPOSE 3000

# Use dumb-init to handle signals properly
ENTRYPOINT ["dumb-init", "--"]
CMD ["node", "dist/src/main.js"]
