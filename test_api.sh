#!/usr/bin/env bash

# Test script for Google Gemma 4 API on Hugging Face Spaces
set -euo pipefail

PROMPT="${1:-give me captial of delhi}"
MAX_TOKENS="${2:-256}"
HF_TOKEN="${HF_TOKEN:-}"

if [ -z "$HF_TOKEN" ]; then
  # Try to retrieve from macOS keychain if available
  HF_TOKEN=$(printf "protocol=https\nhost=huggingface.co\n\n" | git credential-osxkeychain get 2>/dev/null | grep '^password=' | cut -d'=' -f2- || true)
fi

if [ -z "$HF_TOKEN" ]; then
  echo "Error: HF_TOKEN environment variable is not set."
  echo "Usage: HF_TOKEN=your_token ./test_api.sh \"your prompt\""
  exit 1
fi

SPACE_URL="https://aishwarygathe-gemma4-api.hf.space"

echo "Prompt: $PROMPT"
echo "Submitting request..."

EVENT_RESPONSE=$(curl -s -X POST "$SPACE_URL/gradio_api/call/generate" \
  -H "Authorization: Bearer $HF_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{\"data\": [\"$PROMPT\", $MAX_TOKENS]}")

EVENT_ID=$(echo "$EVENT_RESPONSE" | grep -o '"event_id":"[^"]*' | cut -d'"' -f4)

if [ -z "$EVENT_ID" ]; then
  echo "Error: Failed to obtain event_id. Response:"
  echo "$EVENT_RESPONSE"
  exit 1
fi

echo "Event ID: $EVENT_ID. Awaiting response..."
curl -N -s "$SPACE_URL/gradio_api/call/generate/$EVENT_ID" \
  -H "Authorization: Bearer $HF_TOKEN" | grep -E '^data:' | sed 's/^data: //'
