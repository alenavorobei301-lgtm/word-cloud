FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production DATA_DIR=/tmp/word-cloud PORT=3000
COPY server.mjs ./
COPY public ./public
EXPOSE 3000
CMD ["node", "server.mjs"]
