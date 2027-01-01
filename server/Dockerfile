FROM node:24-alpine
WORKDIR /app
COPY package.json ./
COPY src ./src
ENV HOST=0.0.0.0 PORT=8080 DATA_DIR=/data
USER node
CMD ["node", "src/main.js"]
