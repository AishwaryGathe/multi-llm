# Multi-LLM Python SDK

Sync and asyncio clients for Python 3.11+. Build a local wheel under the provisional package name `multi-llm` and install it in your application environment.

```sh
python -m pip wheel --no-deps --wheel-dir sdk/python/dist sdk/python
python -m pip install sdk/python/dist/multi_llm-0.1.0-py3-none-any.whl
```

```python
import os
from multi_llm import MultiLLM

with MultiLLM(base_url="http://localhost:3000/v1", api_key=os.environ["MULTI_LLM_API_KEY"]) as client:
    model = client.models.list()["data"][0]["id"]
    messages = [{"role": "user", "content": "Say hello."}]
    completion = client.chat.completions.create(model=model, messages=messages)
    print(completion["choices"][0]["message"]["content"])

    with client.chat.completions.create(model=model, messages=messages, stream=True) as stream:
        for chunk in stream:
            if chunk["choices"]:
                print(chunk["choices"][0]["delta"].get("content", ""), end="")
```

The responses are typed dictionaries. For asyncio, use `async with AsyncMultiLLM(...)`, await calls, and consume streams with `async with` and `async for`. Context managers close streams if you stop early. Tool calls arrive as indexed deltas. Wait for successful completion before using the assembled arguments.

Use `conversations.create()`, `get(id)`, `list_messages(id, after=..., limit=...)`, and `delete(id)` for stored resources. For a new turn, submit the current revision and either a user message or a batch of tool results.

```python
conversation = client.conversations.create()
turn = client.conversations.turn(conversation["id"], {
    "expected_revision": conversation["revision"],
    "message": {"role": "user", "content": "Remember that my name is Ada."},
}, idempotency_key="remember-name-1", max_retries=1)
```

The default timeout is 200 seconds. Async calls support task cancellation and enforce a deadline across retries and stream reads. Sync calls use HTTPX I/O timeouts and check the operation deadline between attempts and reads. Catch `APIError` to inspect `status`, `request_id`, `type`, `code`, and `param`. Closing a stream via its context manager releases the response connection.

Retries default to zero. Client-level `max_retries` applies to reads. A stored turn retries only when you opt in on that call. Its idempotency key and payload stay the same across attempts. Reads and opted-in turns retry transient failures and honor `Retry-After` within the timeout.
