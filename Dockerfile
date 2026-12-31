# For hosting the app, for example on Railway. On your own computer, use npm start instead.
FROM node:26-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npx vite build

FROM node:26-slim
WORKDIR /app
# ASK_AI_HOSTED opens the app to other computers and turns the sign-in on. It stays locked until ASK_AI_PASSWORD is set.
# /data needs a volume. Without one, chats, files and keys are lost each time a new version starts.
ENV NODE_ENV=production ASK_AI_HOSTED=1 ASK_AI_DATA=/data
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY server server
COPY shared shared
COPY --from=build /app/dist dist
CMD ["node", "server/index.ts"]
