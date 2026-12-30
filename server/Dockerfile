FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
ENV NODE_ENV=production DATA_DIR=/data HOST=0.0.0.0 PORT=8791
RUN mkdir /data && chown node:node /data
USER node
EXPOSE 8791
HEALTHCHECK --interval=60s --timeout=5s CMD wget -qO- http://127.0.0.1:8791/health || exit 1
CMD ["node", "src/index.js"]
