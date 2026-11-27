import asyncio
import os
import unittest

import httpx
from openai import AsyncOpenAI, OpenAI

from multi_llm import APIError, AsyncMultiLLM, MultiLLM

CONFIG = {"base_url": os.environ["FIXTURE_URL"], "api_key": os.environ["FIXTURE_TOKEN"]}
MODEL = "groq:openai/gpt-oss-20b"
MESSAGES = [{"role": "user", "content": "What is the color?"}]
HOLD = [{"role": "user", "content": "hold-stream"}]
TOOL = {"type": "function", "function": {"name": "color", "parameters": {"type": "object"}}}


class SyncProtocol(unittest.TestCase):
    def test_official_client(self):
        with OpenAI(**CONFIG, max_retries=0) as client:
            model = client.models.list().data[0]
            self.assertEqual(model.id, MODEL)
            self.assertEqual(client.models.retrieve(model.id).id, MODEL)
            result = client.chat.completions.create(model=MODEL, messages=MESSAGES)
            self.assertEqual(result.choices[0].message.content, "Teal ☀️")
            result = client.chat.completions.create(model=MODEL, messages=MESSAGES, tools=[TOOL])
            self.assertEqual(result.choices[0].message.tool_calls[0].id, "call_color")
            with client.chat.completions.create(model=MODEL, messages=MESSAGES, tools=[TOOL], stream=True) as stream:
                chunks = list(stream)
            self.assertEqual(chunks[1].choices[0].delta.tool_calls[0].index, 0)

    def test_installed_client(self):
        with MultiLLM(**CONFIG) as client:
            listed = client.models.list()["data"][0]
            self.assertEqual(listed["id"], MODEL)
            self.assertEqual(client.models.retrieve(MODEL), listed)
            response = client.chat.completions.create(model=MODEL, messages=MESSAGES)
            self.assertEqual(response["choices"][0]["message"]["content"], "Teal ☀️")
            with client.chat.completions.create(model=MODEL, messages=MESSAGES, tools=[TOOL], stream=True,
                                                stream_options={"include_usage": True}) as stream:
                frames = list(stream)
            self.assertEqual(frames[1]["choices"][0]["delta"]["tool_calls"][0]["id"], "call_color")
            self.assertEqual(frames[-1]["usage"]["total_tokens"], 13)
            with client.chat.completions.create(model=MODEL, messages=HOLD, stream=True) as stream:
                self.assertEqual(next(stream)["choices"][0]["delta"]["role"], "assistant")

            conversation = client.conversations.create()
            identifier = conversation["id"]
            self.assertEqual(client.conversations.get(identifier), conversation)
            first = client.conversations.turn(identifier, {"expected_revision": 0, "message": MESSAGES[0],
                                                            "tools": [TOOL]}, idempotency_key="turn-one", max_retries=1)
            self.assertEqual(first["revision"], 1)
            call_id = first["completion"]["choices"][0]["message"]["tool_calls"][0]["id"]
            second = client.conversations.turn(identifier, {
                "expected_revision": 1, "tool_results": [{"role": "tool", "tool_call_id": call_id, "content": "Teal"}],
            }, idempotency_key="turn-two")
            self.assertEqual(second["revision"], 2)
            page = client.conversations.list_messages(identifier, limit=2)
            self.assertEqual([item["position"] for item in page["messages"]], ["0", "1"])
            page = client.conversations.list_messages(identifier, after=page["next_cursor"])
            self.assertEqual([item["position"] for item in page["messages"]], ["2", "3"])
            client.conversations.delete(identifier)
            with self.assertRaises(APIError) as error:
                client.conversations.get(identifier)
            self.assertEqual(error.exception.status, 404)
            self.assertTrue(error.exception.request_id)

    def test_retries_and_stream_errors(self):
        attempts = []
        def handle(request):
            attempts.append(request.method)
            if request.url.path.endswith("/models") and len(attempts) == 3:
                return httpx.Response(200, json={"object": "list", "data": []})
            return httpx.Response(429, json={"error": {"message": "Limited", "code": "project_rate_limit",
                                                      "type": "rate_limit_error", "param": "model"}},
                                  headers={"Retry-After": "0", "X-Request-Id": "rate"})
        with MultiLLM(**CONFIG, max_retries=1, transport=httpx.MockTransport(handle)) as client:
            with self.assertRaises(APIError) as error:
                client.chat.completions.create(messages=MESSAGES)
            self.assertEqual((error.exception.status, error.exception.code, error.exception.type,
                              error.exception.param, error.exception.request_id),
                             (429, "project_rate_limit", "rate_limit_error", "model", "rate"))
            self.assertEqual(client.models.list()["data"], [])
            self.assertEqual(attempts, ["POST", "GET", "GET"])

        with MultiLLM(**CONFIG, max_retries=1, transport=httpx.MockTransport(lambda _: httpx.Response(
                429, headers={"Retry-After": "60", "X-Request-Id": "rate"}))) as client:
            with self.assertRaises(APIError) as error:
                client.models.list(timeout=0.04)
            self.assertEqual((error.exception.code, error.exception.request_id), ("timeout", "rate"))

        class Bytes(httpx.SyncByteStream):
            closed = False

            def __iter__(self):
                yield b"data: {"
                yield b'"object":"chat.completion.chunk","choices":[]}\r'
                yield b"\n\r\n"

            def close(self):
                self.closed = True

        body = Bytes()
        with MultiLLM(**CONFIG, transport=httpx.MockTransport(lambda _: httpx.Response(
            200, stream=body, headers={"content-type": "text/event-stream", "x-request-id": "truncated"},
        ))) as client:
            with client.chat.completions.create(messages=MESSAGES, stream=True) as stream:
                self.assertEqual(next(stream)["choices"], [])
                with self.assertRaises(APIError) as error:
                    next(stream)
            self.assertEqual((error.exception.code, error.exception.request_id), ("incomplete_stream", "truncated"))
            self.assertTrue(body.closed)


class AsyncProtocol(unittest.IsolatedAsyncioTestCase):
    async def test_official_client(self):
        async with AsyncOpenAI(**CONFIG, max_retries=0) as client:
            self.assertEqual((await client.models.retrieve(MODEL)).id, MODEL)
            stream = await client.chat.completions.create(model=MODEL, messages=MESSAGES, tools=[TOOL], stream=True)
            async with stream:
                chunks = [chunk async for chunk in stream]
            self.assertEqual(chunks[1].choices[0].delta.tool_calls[0].id, "call_color")

    async def test_installed_client_and_cancel(self):
        async with AsyncMultiLLM(**CONFIG) as client:
            self.assertEqual((await client.models.list())["data"][0], await client.models.retrieve(MODEL))
            response = await client.chat.completions.create(model=MODEL, messages=MESSAGES)
            self.assertEqual(response["choices"][0]["message"]["content"], "Teal ☀️")
            stream = await client.chat.completions.create(model=MODEL, messages=MESSAGES, stream=True)
            async with stream:
                frames = [chunk async for chunk in stream]
            self.assertEqual(frames[1]["choices"][0]["delta"]["content"], "Teal ☀️")
            conversation = await client.conversations.create()
            identifier = conversation["id"]
            self.assertEqual(await client.conversations.get(identifier), conversation)
            result = await client.conversations.turn(identifier, {"expected_revision": 0, "message": MESSAGES[0]},
                                                     idempotency_key="async")
            self.assertEqual(result["revision"], 1)
            self.assertEqual(len((await client.conversations.list_messages(identifier))["messages"]), 2)
            await client.conversations.delete(identifier)

            stream = await client.chat.completions.create(model=MODEL, messages=HOLD, stream=True)
            async with stream:
                await anext(stream)
                await anext(stream)
                task = asyncio.create_task(anext(stream))
                await asyncio.sleep(0)
                task.cancel()
                with self.assertRaises(asyncio.CancelledError):
                    await task

    async def test_deadline_closes_stream(self):
        class Delayed(httpx.AsyncByteStream):
            closed = False

            async def __aiter__(self):
                await asyncio.sleep(2)
                yield b"data: [DONE]\n\n"

            async def aclose(self):
                self.closed = True

        body = Delayed()
        async with AsyncMultiLLM(**CONFIG, transport=httpx.MockTransport(lambda _: httpx.Response(
            200, stream=body, headers={"content-type": "text/event-stream", "x-request-id": "slow"},
        ))) as client:
            stream = await client.chat.completions.create(messages=MESSAGES, stream=True, timeout=0.05)
            async with stream:
                with self.assertRaises(APIError) as error:
                    await anext(stream)
            self.assertEqual((error.exception.code, error.exception.request_id), ("timeout", "slow"))
            self.assertTrue(body.closed)


if __name__ == "__main__":
    unittest.main(verbosity=2)
