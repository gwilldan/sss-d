# Production image of the SolarSave frontend. From frontend/:
#   docker build -t solarsave-frontend .
#   docker run --rm -p 3000:3000 --env-file .env solarsave-frontend
# API keys come in when the container starts: .dockerignore keeps .env out of the image.
FROM node:24-alpine
WORKDIR /app

COPY package.json ./
RUN npm install --no-audit --no-fund

COPY . .
RUN npm run build

EXPOSE 3000
CMD ["npm", "start"]
