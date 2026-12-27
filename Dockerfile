FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /app
COPY app/*.py ./
COPY app/index.html ./
COPY app/ui/ ./ui/
COPY app/assets/ ./assets/
RUN useradd --system --uid 10001 --create-home zhixing \
    && mkdir -p /data/attachments \
    && chown -R zhixing:zhixing /data

USER zhixing
EXPOSE 8765
CMD ["python", "/app/server.py"]

