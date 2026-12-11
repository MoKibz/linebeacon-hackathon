FROM node:24-bookworm-slim
ENV NODE_ENV=production PORT=8080 BEACON_HOST=0.0.0.0
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY server.js gemini-guide.js presentation-stream.js materials.js whisper.js ./
COPY services/ ./services/
COPY public/ ./public/
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.PORT+'/healthz').then(r=>{if(!r.ok)process.exit(1)},()=>process.exit(1))"]
CMD ["node", "server.js"]
