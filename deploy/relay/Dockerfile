FROM node:24.23.0-bookworm-slim AS build
WORKDIR /build
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages/relay/package.json packages/relay/
RUN npm install --global pnpm@10.34.10 && pnpm install --frozen-lockfile
COPY packages/relay/tsconfig*.json packages/relay/
COPY packages/relay/src/ packages/relay/src/
RUN pnpm --filter @clef/relay build && pnpm --filter @clef/relay deploy --legacy --prod /out

FROM node:24.23.0-bookworm-slim
ENV STATE_DIRECTORY=/var/lib/clef-relay RUNTIME_DIRECTORY=/run/clef-relay
RUN install -d -o node -g node -m 0700 "$STATE_DIRECTORY" "$RUNTIME_DIRECTORY"
WORKDIR /opt/clef-relay
COPY --from=build /out/package.json ./
COPY --from=build /out/node_modules/ node_modules/
COPY --from=build /out/dist/ dist/
USER node
CMD ["node", "dist/main.js"]
