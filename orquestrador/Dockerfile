FROM node:22-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run admin:build
ENV NODE_ENV=production
EXPOSE 3100
CMD ["sh", "-c", "npm run migrate && npm run start"]
