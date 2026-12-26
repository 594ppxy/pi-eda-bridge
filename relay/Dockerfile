FROM python:3.12-slim
WORKDIR /app
COPY relay/eda_relay.py relay/server.py relay/api-index.json /app/
ENV HOST=0.0.0.0 PORT=8080 DATA_DIR=/data
VOLUME ["/data"]
EXPOSE 8080
CMD ["python3", "server.py"]
