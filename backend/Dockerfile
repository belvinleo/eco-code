# ============================================================
# Eco-Code BACKEND SERVICE container (FastAPI + uvicorn)
# ============================================================
# NOTE: This Dockerfile is for the *backend API service* only.
# The code-execution SANDBOX is a separate python:3.11-slim image
# pulled directly by run_docker_sandbox() in app/main.py via the
# Docker SDK — it is intentionally minimal and has no packages.
# ============================================================

# Use a lightweight Python base image for ARM64 (Apple Silicon)
FROM python:3.11-slim-bookworm

# Prevent Python from writing .pyc files and enable unbuffered logging
ENV PYTHONDONTWRITEBYTECODE=1
ENV PYTHONUNBUFFERED=1

# Install system dependencies required for benchmarking and telemetry
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    gcc \
    && rm -rf /var/lib/apt/lists/*

# Set the working directory inside the container
WORKDIR /app

# Install FastAPI backend dependencies (fastapi, uvicorn, pydantic, docker SDK)
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Create a non-root user for secure execution
RUN useradd -m appuser
USER appuser

# Copy application source
COPY --chown=appuser:appuser app/ ./app/

# Start the backend server
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]