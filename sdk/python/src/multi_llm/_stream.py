import asyncio
import json
import re
from collections.abc import AsyncGenerator, AsyncIterator, Generator, Iterator
from types import TracebackType
from typing import cast

import httpx

from ._transport import APIError, Deadline, api_error, transport_error
from .types import ChatCompletionChunk

_FRAME_LIMIT = 512 * 1024
_NEWLINE = re.compile(rb"\r\n|[\r\n]")


class EventParser:
    def __init__(self, response: httpx.Response):
        self.response = response
        self.line = bytearray()
        self.data: list[bytes] = []
        self.size = 0
        self.skip_lf = False
        self.done = False

    def error(self, message: str, code: str = "invalid_stream") -> APIError:
        return APIError(message, response=self.response, code=code)

    def check_content_type(self) -> None:
        media_type = self.response.headers.get("content-type", "").partition(";")[0].strip().lower()
        if media_type != "text/event-stream":
            raise self.error("Expected a chat completion event stream")

    def add(self, chunk: bytes) -> None:
        self.size += len(chunk)
        if self.size > _FRAME_LIMIT:
            raise self.error("Completion stream frame is too large")
        self.line.extend(chunk)

    def feed(self, chunk: bytes) -> Iterator[ChatCompletionChunk]:
        start = int(self.skip_lf and chunk.startswith(b"\n"))
        self.skip_lf = chunk.endswith(b"\r")
        for separator in _NEWLINE.finditer(chunk, start):
            self.add(chunk[start:separator.start()])
            self.size += 1
            if self.size > _FRAME_LIMIT:
                raise self.error("Completion stream frame is too large")
            start = separator.end()
            line = bytes(self.line)
            self.line.clear()
            if line.startswith(b"data:") or line == b"data":
                data = line[5:]
                self.data.append(data[1:] if data.startswith(b" ") else data)
            elif not line:
                event = b"\n".join(self.data)
                self.data.clear()
                self.size = 0
                if not event:
                    continue
                if event == b"[DONE]":
                    self.done = True
                    return
                try:
                    payload = json.loads(event.decode("utf-8"))
                except (ValueError, UnicodeError) as error:
                    raise self.error("Invalid completion stream event") from error
                if isinstance(payload, dict) and "error" in payload:
                    raise api_error(self.response, payload, "Completion stream failed")
                if (not isinstance(payload, dict) or payload.get("object") != "chat.completion.chunk"
                        or not isinstance(payload.get("choices"), list)):
                    raise self.error("Invalid chat completion chunk")
                yield cast(ChatCompletionChunk, payload)
        self.add(chunk[start:])


class Stream(Iterator[ChatCompletionChunk]):
    """A single-use SSE iterator. Use a context manager when stopping early."""

    def __init__(self, response: httpx.Response, deadline: Deadline):
        self._response = response
        self._events = self._iterate(deadline)

    def __enter__(self) -> "Stream":
        return self

    def __exit__(self, *_exc: object) -> None:
        self.close()

    def __next__(self) -> ChatCompletionChunk:
        return next(self._events)

    def close(self) -> None:
        try:
            self._events.close()
        finally:
            self._response.close()

    def _iterate(self, deadline: Deadline) -> Generator[ChatCompletionChunk, None, None]:
        parser = EventParser(self._response)
        try:
            parser.check_content_type()
            chunks = self._response.iter_bytes()
            while True:
                # HTTPX forwards this request timeout dictionary to httpcore.
                self._response.request.extensions["timeout"]["read"] = deadline.remaining()
                chunk = next(chunks, None)
                deadline.remaining()
                if chunk is None:
                    raise parser.error("Completion stream closed before [DONE]", "incomplete_stream")
                for event in parser.feed(chunk):
                    deadline.remaining()
                    yield event
                if parser.done:
                    return
        except (TimeoutError, httpx.TransportError) as error:
            raise transport_error(error, self._response) from error
        finally:
            self._response.close()


class AsyncStream(AsyncIterator[ChatCompletionChunk]):
    """A single-use SSE async iterator that closes on exhaustion or cancellation."""

    def __init__(self, response: httpx.Response, deadline: Deadline):
        self._response = response
        self._events = self._iterate(deadline)

    async def __aenter__(self) -> "AsyncStream":
        return self

    async def __aexit__(self, *_exc: object) -> None:
        await self.aclose()

    async def __anext__(self) -> ChatCompletionChunk:
        return await anext(self._events)

    async def aclose(self) -> None:
        try:
            await self._events.aclose()
        finally:
            await self._response.aclose()

    async def _iterate(self, deadline: Deadline) -> AsyncGenerator[ChatCompletionChunk, None]:
        parser = EventParser(self._response)
        try:
            parser.check_content_type()
            chunks = self._response.aiter_bytes()
            while True:
                async with asyncio.timeout(deadline.remaining()):
                    chunk = await anext(chunks, None)
                if chunk is None:
                    raise parser.error("Completion stream closed before [DONE]", "incomplete_stream")
                for event in parser.feed(chunk):
                    deadline.remaining()
                    yield event
                if parser.done:
                    return
        except (TimeoutError, httpx.TransportError) as error:
            raise transport_error(error, self._response) from error
        finally:
            await self._response.aclose()
