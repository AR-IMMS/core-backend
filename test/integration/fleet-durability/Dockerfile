FROM node:22.22.3-bookworm-slim
WORKDIR /app
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN HUSKY=0 corepack pnpm install --frozen-lockfile
COPY tsconfig.json ./
COPY src/modules/agent-management/presentation/restate/fleet-lifecycle.contract.ts src/modules/agent-management/presentation/restate/agent-unlink-workflow.types.ts ./src/modules/agent-management/presentation/restate/
COPY src/modules/agent-management/application/unlink/unlink-operation-id.ts ./src/modules/agent-management/application/unlink/
COPY test/integration/fleet-durability ./test/integration/fleet-durability
USER node
CMD ["node", "-r", "ts-node/register", "test/integration/fleet-durability/delivery/test-host.ts"]
