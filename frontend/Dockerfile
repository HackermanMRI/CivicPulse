# Build the React app, then serve it with nginx (the only public container, spec §2).
FROM node:22-alpine AS build
WORKDIR /web
# Install exactly what package-lock.json lists (with its integrity hashes); `npm ci` fails if the lockfile and
# package.json disagree, so a build never picks up a new, unreviewed sub-dependency (docs/AUDIT.md N4).
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

FROM nginx:1.27-alpine
COPY docker/nginx/nginx.conf /etc/nginx/nginx.conf
COPY --from=build /web/dist /usr/share/nginx/html
EXPOSE 80 443
