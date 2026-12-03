FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production DATA_DIR=/data PORT=3000
COPY server.mjs ./
COPY public ./public
EXPOSE 3000
VOLUME ["/data"]
CMD ["node", "server.mjs"]
