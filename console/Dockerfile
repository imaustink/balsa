# balsa console: the frontend built with node, embedded in a static Go
# binary, on distroless. Both build stages run on the build machine's own
# platform and cross-compile, so an arm64 image doesn't need emulation.
FROM --platform=$BUILDPLATFORM node:22-alpine AS web
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
RUN npm run build

FROM --platform=$BUILDPLATFORM golang:1.26-alpine AS build
ARG TARGETOS TARGETARCH
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY *.go ./
COPY --from=web /src/web/dist ./web/dist
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH go build -trimpath -ldflags="-s -w" -o /console .

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /console /console
USER 65532:65532
EXPOSE 8080
ENTRYPOINT ["/console"]
