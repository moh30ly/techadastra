# Builds the static site and serves it with nginx.
FROM node:22-alpine AS build
WORKDIR /site
COPY build.mjs ./
COPY src ./src
RUN node build.mjs

FROM nginx:stable-alpine
# take Alpine security fixes the nginx image has not been rebuilt with yet
RUN apk upgrade --no-cache
COPY deploy/docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /site/dist /usr/share/nginx/html
