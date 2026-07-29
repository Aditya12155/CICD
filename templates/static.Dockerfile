FROM node:20-slim
WORKDIR /app
COPY . .
RUN npm install -g serve
RUN useradd -m previewuser && chown -R previewuser:previewuser /app
USER previewuser
EXPOSE 3000
CMD ["serve", "-s", ".", "-l", "tcp://0.0.0.0:3000"]