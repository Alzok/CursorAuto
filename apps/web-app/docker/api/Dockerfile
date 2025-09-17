FROM node:22-alpine
WORKDIR /app
COPY api/package*.json ./
RUN npm ci --omit=dev || npm i --omit=dev
COPY api/. .
EXPOSE 8081
CMD ["node","server.js"]
