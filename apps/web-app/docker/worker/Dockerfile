FROM node:22-alpine
WORKDIR /worker
COPY worker/package*.json ./
RUN npm ci --omit=dev || npm i --omit=dev
COPY worker/. .
CMD ["node","worker.js"]
