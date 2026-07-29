FROM node:20-slim
WORKDIR /app

COPY package*.json ./
RUN if [ -f package.json ]; then npm install --omit=dev; fi
RUN npm install -g serve

COPY . .

RUN useradd -m previewuser && chown -R previewuser:previewuser /app
USER previewuser

EXPOSE 3000
CMD ["sh", "-c", "npm start 2>/dev/null || serve -s . -l tcp://0.0.0.0:3000"]