# syntax=docker/dockerfile:1
# Final image: one static binary (UI embedded) + CA certs on scratch, non-root.
# Build stages run on the build machine's arch and cross-compile, so building
# for a NAS (--platform linux/arm64) needs no emulation.

FROM --platform=$BUILDPLATFORM node:24-alpine AS web
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund
COPY web/ ./
RUN npm run build

FROM --platform=$BUILDPLATFORM golang:1.27-alpine AS go
WORKDIR /src
COPY go.mod go.sum ./
RUN --mount=type=cache,target=/go/pkg/mod go mod download
COPY cmd cmd
COPY dcc dcc
COPY irc irc
COPY queue queue
COPY search search
COPY --from=web /src/cmd/dccd/ui/dist cmd/dccd/ui/dist
ARG TARGETOS TARGETARCH VERSION=dev
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH \
    go build -trimpath -ldflags="-s -w -X main.version=$VERSION" -o /out/dccd ./cmd/dccd \
 && mkdir /out/data /out/downloads

FROM scratch
COPY --from=go /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/
COPY --from=go --chown=65532:65532 /out/ /
USER 65532:65532
ENV DCCD_ADDR=:8080 DCCD_DATA=/data DCCD_DOWNLOADS=/downloads
VOLUME ["/data", "/downloads"]
EXPOSE 8080
ENTRYPOINT ["/dccd"]
