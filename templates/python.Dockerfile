FROM python:3.12-slim
WORKDIR /app

COPY requirements.txt* ./
RUN if [ -f requirements.txt ]; then pip install --no-cache-dir -r requirements.txt; fi

COPY . .

RUN useradd -m previewuser && chown -R previewuser:previewuser /app
USER previewuser

EXPOSE 8000
CMD ["sh", "-c", "\
    if [ -f manage.py ]; then \
      python manage.py migrate --noinput || true; \
      python manage.py runserver 0.0.0.0:8000 --noreload; \
    elif [ -f app.py ]; then python app.py; \
    else python -m http.server 8000 --bind 0.0.0.0; \
    fi"]