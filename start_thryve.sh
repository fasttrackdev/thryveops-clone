#!/bin/bash
set -Eeuo pipefail

# ===== Config =====
QDRANT_NAME="qdrant_temp_container"
QDRANT_PORT=6333
BACKEND_PORT=8082
BACKEND_DIR="backend"
FRONTEND_DIR="mobile"
UVICORN_LOG="$BACKEND_DIR/uvicorn.log"
HEALTH_URL="http://127.0.0.1:${BACKEND_PORT}/openapi.json"

cleanup() {
  echo "Shutting down services..."
  [[ -n "${TAIL_PID:-}"    ]] && kill "${TAIL_PID}" 2>/dev/null || true
  [[ -n "${BACKEND_PID:-}" ]] && kill "${BACKEND_PID}" 2>/dev/null || true
  [[ -n "${FRONTEND_PID:-}" ]] && kill "${FRONTEND_PID}" 2>/dev/null || true
  docker stop "$QDRANT_NAME" 2>/dev/null || true
}
trap cleanup SIGINT SIGTERM ERR

echo "Starting Qdrant on port $QDRANT_PORT..."
docker run -d --rm --name "$QDRANT_NAME" -p "$QDRANT_PORT:$QDRANT_PORT" qdrant/qdrant

echo -n "Waiting for Qdrant"
until curl -sf "http://127.0.0.1:$QDRANT_PORT/collections" >/dev/null; do
  printf '.'
  sleep 1
done
echo " Qdrant is ready."

echo "Starting backend on port $BACKEND_PORT..."
: > "$UVICORN_LOG"

pushd "$BACKEND_DIR" >/dev/null
# shellcheck disable=SC1091
[[ -d venv ]] && source venv/bin/activate
export PYTHONPATH=".:${PYTHONPATH:-}"

# Start uvicorn in background -> log to file
uvicorn main:app --host 0.0.0.0 --port "$BACKEND_PORT" --reload >> "../$UVICORN_LOG" 2>&1 &
BACKEND_PID=$!
popd >/dev/null

# Live-print backend logs to console
tail -F "$UVICORN_LOG" &
TAIL_PID=$!

# Health check: don't start frontend until backend is actually up
echo -n "Waiting for backend"
for i in {1..40}; do
  if ! kill -0 "$BACKEND_PID" 2>/dev/null; then
    echo -e "\nBackend exited during startup. Last 120 log lines:"
    tail -n 120 "$UVICORN_LOG" || true
    exit 1
  fi
  if curl -sf "$HEALTH_URL" >/dev/null; then
    echo " Backend is ready."
    break
  fi
  printf '.'
  sleep 0.5
done

# Start frontend after backend is healthy
echo "Starting frontend (Expo web)..."
pushd "$FRONTEND_DIR" >/dev/null
npm install --legacy-peer-deps >/dev/null 2>&1 || true
npx expo start --web --host lan --no-dev -c &
FRONTEND_PID=$!
popd >/dev/null

echo "All services started."
echo " - Qdrant:   http://127.0.0.1:${QDRANT_PORT}"
echo " - Backend:  http://127.0.0.1:${BACKEND_PORT}  (logs: ${UVICORN_LOG}; mirrored live here)"
echo " - Health:   ${HEALTH_URL}"
echo " - Frontend: http://localhost:8081"

# Keep script attached to backend; Ctrl+C will trigger cleanup
wait "$BACKEND_PID"

