FROM node:22-alpine
WORKDIR /web
COPY web/package*.json ./
RUN npm ci --omit=dev || npm i --omit=dev
COPY web/. .
EXPOSE 8080
CMD ["node","server.js"]
