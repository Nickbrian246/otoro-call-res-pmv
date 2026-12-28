# Backend de llamadas (NestJS). Imagen de producción: solo dependencias de runtime y el build.
# Debian slim (no Alpine): onnxruntime-node (Silero VAD) trae binarios para glibc y en Alpine (musl) no cargan.
FROM node:22-bookworm-slim AS build
WORKDIR /app
# Sin esto, onnxruntime-node descarga en Linux x64 los binarios de CUDA (GPU, cientos de MB) que no usamos.
ENV ONNXRUNTIME_NODE_INSTALL=skip
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev \
  # onnxruntime-node trae binarios de todas las plataformas (~290 MB): se deja solo el de esta (Linux, x64 o arm64).
  && cd node_modules/onnxruntime-node/bin/napi-v6 \
  && rm -rf darwin win32 \
  && case "$(uname -m)" in x86_64) rm -rf linux/arm64 ;; aarch64) rm -rf linux/x64 ;; esac

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/db ./db
# Modelo de Silero VAD v5 (MIT, ~2.2 MB): lo carga src/voice/silero.ts desde /app/assets.
COPY --from=build /app/assets ./assets
COPY package.json ./
# Certificado de Amazon RDS para verificar la conexión SSL a la base de datos
ADD --chown=node:node https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem /app/certs/rds-global-bundle.pem
EXPOSE 3000
USER node
CMD ["node", "dist/main"]
