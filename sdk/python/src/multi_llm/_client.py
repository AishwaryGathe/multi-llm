import re
from collections.abc import Sequence
from typing import Literal, Unpack, cast, overload
from urllib.parse import quote, urlencode

import httpx

from ._stream import AsyncStream, Stream
from ._transport import Request, Settings, async_send, json_response, sync_send
from .types import (
    ChatCompletion, ChatMessage, ChatOptions, Conversation, ConversationTurn, MessagePage,
    Model, ModelList, ToolTurn, UserTurn,
)

_CONVERSATIONS = "/multi-llm/conversations"


def _segment(identifier: str) -> str:
    if not identifier or identifier in {".", ".."}:
        raise ValueError("A valid resource ID is required")
    return quote(identifier, safe="")


def _conversation(identifier: str) -> str:
    return _CONVERSATIONS + "/" + _segment(identifier)


def _messages(identifier: str, after: str | None, limit: int | None) -> str:
    params = {key: value for key, value in (("after", after), ("limit", limit)) if value is not None}
    query = "?" + urlencode(params) if params else ""
    return _conversation(identifier) + "/messages" + query


def _turn(identifier: str, params: UserTurn | ToolTurn, key: str) -> Request:
    if not re.fullmatch(r"[!-~]{1,128}", key):
        raise ValueError("idempotency_key must contain 1 to 128 visible ASCII characters")
    return Request("POST", _conversation(identifier) + "/turns", params, key)


class Completions:
    def __init__(self, client: "MultiLLM"):
        self._client = client

    @overload
    def create(self, *, messages: Sequence[ChatMessage], stream: Literal[True],
               timeout: float | None = None, **options: Unpack[ChatOptions]) -> Stream: ...
    @overload
    def create(self, *, messages: Sequence[ChatMessage], stream: Literal[False] = False,
               timeout: float | None = None, **options: Unpack[ChatOptions]) -> ChatCompletion: ...
    @overload
    def create(self, *, messages: Sequence[ChatMessage], stream: bool,
               timeout: float | None = None, **options: Unpack[ChatOptions]) -> ChatCompletion | Stream: ...

    def create(self, *, messages: Sequence[ChatMessage], stream: bool = False,
               timeout: float | None = None, **options: Unpack[ChatOptions]) -> ChatCompletion | Stream:
        request = Request("POST", "/chat/completions", {"messages": list(messages), "stream": stream, **options})
        if not stream:
            return cast(ChatCompletion, self._client._json(request, timeout))
        deadline = self._client._settings.deadline(timeout)
        response = sync_send(self._client._http, self._client._settings, request,
                             stream=True, deadline=deadline, retries=0)
        return Stream(response, deadline)


class AsyncCompletions:
    def __init__(self, client: "AsyncMultiLLM"):
        self._client = client

    @overload
    async def create(self, *, messages: Sequence[ChatMessage], stream: Literal[True],
                     timeout: float | None = None, **options: Unpack[ChatOptions]) -> AsyncStream: ...
    @overload
    async def create(self, *, messages: Sequence[ChatMessage], stream: Literal[False] = False,
                     timeout: float | None = None, **options: Unpack[ChatOptions]) -> ChatCompletion: ...
    @overload
    async def create(self, *, messages: Sequence[ChatMessage], stream: bool,
                     timeout: float | None = None, **options: Unpack[ChatOptions]) -> ChatCompletion | AsyncStream: ...

    async def create(self, *, messages: Sequence[ChatMessage], stream: bool = False,
                     timeout: float | None = None, **options: Unpack[ChatOptions]) -> ChatCompletion | AsyncStream:
        request = Request("POST", "/chat/completions", {"messages": list(messages), "stream": stream, **options})
        if not stream:
            return cast(ChatCompletion, await self._client._json(request, timeout))
        deadline = self._client._settings.deadline(timeout)
        response = await async_send(self._client._http, self._client._settings, request,
                                    stream=True, deadline=deadline, retries=0)
        return AsyncStream(response, deadline)


class Chat:
    def __init__(self, client: "MultiLLM"):
        self.completions = Completions(client)


class AsyncChat:
    def __init__(self, client: "AsyncMultiLLM"):
        self.completions = AsyncCompletions(client)


class Models:
    def __init__(self, client: "MultiLLM"):
        self._client = client

    def list(self, *, timeout: float | None = None, max_retries: int | None = None) -> ModelList:
        return cast(ModelList, self._client._json(Request("GET", "/models"), timeout, max_retries))

    def retrieve(self, model: str, *, timeout: float | None = None, max_retries: int | None = None) -> Model:
        return cast(Model, self._client._json(Request("GET", "/models/" + _segment(model)), timeout, max_retries))


class AsyncModels:
    def __init__(self, client: "AsyncMultiLLM"):
        self._client = client

    async def list(self, *, timeout: float | None = None, max_retries: int | None = None) -> ModelList:
        return cast(ModelList, await self._client._json(Request("GET", "/models"), timeout, max_retries))

    async def retrieve(self, model: str, *, timeout: float | None = None,
                       max_retries: int | None = None) -> Model:
        return cast(Model, await self._client._json(Request("GET", "/models/" + _segment(model)), timeout, max_retries))


class Conversations:
    def __init__(self, client: "MultiLLM"):
        self._client = client

    def create(self, *, timeout: float | None = None) -> Conversation:
        return cast(Conversation, self._client._json(Request("POST", _CONVERSATIONS), timeout))

    def get(self, identifier: str, *, timeout: float | None = None, max_retries: int | None = None) -> Conversation:
        return cast(Conversation, self._client._json(Request("GET", _conversation(identifier)), timeout, max_retries))

    def list_messages(self, identifier: str, *, after: str | None = None, limit: int | None = None,
                      timeout: float | None = None, max_retries: int | None = None) -> MessagePage:
        return cast(MessagePage, self._client._json(Request("GET", _messages(identifier, after, limit)),
                                                   timeout, max_retries))

    def delete(self, identifier: str, *, timeout: float | None = None) -> None:
        self._client._json(Request("DELETE", _conversation(identifier)), timeout)

    def turn(self, identifier: str, params: UserTurn | ToolTurn, *, idempotency_key: str,
             timeout: float | None = None, max_retries: int = 0) -> ConversationTurn:
        return cast(ConversationTurn, self._client._json(_turn(identifier, params, idempotency_key),
                                                         timeout, max_retries))


class AsyncConversations:
    def __init__(self, client: "AsyncMultiLLM"):
        self._client = client

    async def create(self, *, timeout: float | None = None) -> Conversation:
        return cast(Conversation, await self._client._json(Request("POST", _CONVERSATIONS), timeout))

    async def get(self, identifier: str, *, timeout: float | None = None,
                  max_retries: int | None = None) -> Conversation:
        return cast(Conversation, await self._client._json(Request("GET", _conversation(identifier)),
                                                           timeout, max_retries))

    async def list_messages(self, identifier: str, *, after: str | None = None, limit: int | None = None,
                            timeout: float | None = None, max_retries: int | None = None) -> MessagePage:
        return cast(MessagePage, await self._client._json(Request("GET", _messages(identifier, after, limit)),
                                                         timeout, max_retries))

    async def delete(self, identifier: str, *, timeout: float | None = None) -> None:
        await self._client._json(Request("DELETE", _conversation(identifier)), timeout)

    async def turn(self, identifier: str, params: UserTurn | ToolTurn, *, idempotency_key: str,
                   timeout: float | None = None, max_retries: int = 0) -> ConversationTurn:
        return cast(ConversationTurn, await self._client._json(_turn(identifier, params, idempotency_key),
                                                               timeout, max_retries))


class MultiLLM:
    """Synchronous MultiLLM client."""

    def __init__(self, *, base_url: str, api_key: str, timeout: float = 200, max_retries: int = 0,
                 transport: httpx.BaseTransport | None = None):
        self._settings = Settings(base_url, api_key, timeout, max_retries)
        self._http = httpx.Client(transport=transport)
        self.chat = Chat(self)
        self.models = Models(self)
        self.conversations = Conversations(self)

    def __enter__(self) -> "MultiLLM":
        return self

    def __exit__(self, *_exc: object) -> None:
        self.close()

    def close(self) -> None:
        self._http.close()

    def _json(self, request: Request, timeout: float | None, retries: int | None = None) -> object:
        default = self._settings.read_retries if request.method == "GET" else 0
        response = sync_send(self._http, self._settings, request, stream=False,
                             deadline=self._settings.deadline(timeout), retries=default if retries is None else retries)
        return json_response(response)


class AsyncMultiLLM:
    """Asyncio MultiLLM client."""

    def __init__(self, *, base_url: str, api_key: str, timeout: float = 200, max_retries: int = 0,
                 transport: httpx.AsyncBaseTransport | None = None):
        self._settings = Settings(base_url, api_key, timeout, max_retries)
        self._http = httpx.AsyncClient(transport=transport)
        self.chat = AsyncChat(self)
        self.models = AsyncModels(self)
        self.conversations = AsyncConversations(self)

    async def __aenter__(self) -> "AsyncMultiLLM":
        return self

    async def __aexit__(self, *_exc: object) -> None:
        await self.aclose()

    async def aclose(self) -> None:
        await self._http.aclose()

    async def _json(self, request: Request, timeout: float | None, retries: int | None = None) -> object:
        default = self._settings.read_retries if request.method == "GET" else 0
        response = await async_send(self._http, self._settings, request, stream=False,
                                    deadline=self._settings.deadline(timeout), retries=default if retries is None else retries)
        return json_response(response)
