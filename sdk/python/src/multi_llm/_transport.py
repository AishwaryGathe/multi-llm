import asyncio
import json
import math
import time
from dataclasses import dataclass, field
from email.utils import parsedate_to_datetime
from urllib.parse import urlsplit

import httpx


class APIError(Exception):
    """HTTP, transport, or streaming failure returned by the MultiLLM client."""

    def __init__(self, message: str, *, response: httpx.Response | None = None,
                 code: str | None = None, type: str | None = None,
                 param: str | None = None, request_id: str | None = None):
        super().__init__(message)
        self.status = response.status_code if response is not None else None
        self.request_id = response.headers.get("x-request-id") if response is not None else request_id
        self.code = code
        self.type = type
        self.param = param


def api_error(response: httpx.Response, payload: object, fallback: str) -> APIError:
    error = payload.get("error") if isinstance(payload, dict) else None
    fields = error if isinstance(error, dict) else {}

    def string(key: str) -> str | None:
        value = fields.get(key)
        return value if isinstance(value, str) else None

    return APIError(string("message") or fallback, response=response,
                    code=string("code"), type=string("type"), param=string("param"))


def transport_error(error: Exception, response: httpx.Response | None = None) -> APIError:
    request_id = response.headers.get("x-request-id") if response is not None else None
    if isinstance(error, (TimeoutError, httpx.TimeoutException)):
        return APIError("Request deadline exceeded", code="timeout", request_id=request_id)
    return APIError("Network request failed", code="network_error", request_id=request_id)


def retry_count(value: int) -> int:
    if type(value) is not int or not 0 <= value <= 5:
        raise ValueError("max_retries must be an integer from 0 to 5")
    return value


def retry_delay(response: httpx.Response | None, attempt: int) -> float:
    value = response.headers.get("retry-after", "").strip() if response is not None else ""
    if value.isascii() and value.isdecimal():
        try:
            return float(value)
        except OverflowError:
            return math.inf
    if value:
        try:
            return max(0, parsedate_to_datetime(value).timestamp() - time.time())
        except (ValueError, OverflowError, OSError):
            pass
    return 0.25 * 2**attempt


@dataclass(frozen=True)
class Deadline:
    end: float

    def remaining(self) -> float:
        remaining = self.end - time.monotonic()
        if remaining <= 0:
            raise TimeoutError
        return remaining


def read_json(response: httpx.Response) -> object:
    try:
        return response.json()
    except (ValueError, UnicodeError) as error:
        if not response.is_success:
            raise api_error(response, None, f"HTTP {response.status_code}") from error
        raise APIError("Invalid JSON response", response=response, code="invalid_response") from error


def json_response(response: httpx.Response) -> object:
    if response.status_code == 204:
        return None
    payload = read_json(response)
    if not response.is_success:
        raise api_error(response, payload, f"HTTP {response.status_code}")
    return payload


@dataclass(frozen=True)
class Request:
    method: str
    path: str
    body: object = None
    idempotency_key: str | None = None
    content: bytes | None = field(init=False, repr=False)

    def __post_init__(self) -> None:
        encoded = None if self.body is None else json.dumps(
            self.body, ensure_ascii=False, separators=(",", ":"), allow_nan=False,
        ).encode("utf-8")
        object.__setattr__(self, "content", encoded)


_RETRYABLE = {408, 429, 500, 502, 503, 504}


class Settings:
    def __init__(self, base_url: str, api_key: str, timeout: float, max_retries: int):
        url = urlsplit(base_url)
        if (url.scheme not in {"http", "https"} or not url.hostname or url.username is not None
                or url.password is not None or url.query or url.fragment):
            raise ValueError("base_url must be an HTTP(S) URL without credentials, query, or fragment")
        if not api_key.strip():
            raise ValueError("api_key is required")
        self.base_url = base_url.rstrip("/")
        self.headers = {"Authorization": f"Bearer {api_key}"}
        self.timeout = self.validate_timeout(timeout)
        self.read_retries = retry_count(max_retries)

    @staticmethod
    def validate_timeout(timeout: float) -> float:
        if not math.isfinite(timeout) or timeout <= 0:
            raise ValueError("timeout must be a finite positive number of seconds")
        return timeout

    def deadline(self, timeout: float | None) -> Deadline:
        return Deadline(time.monotonic() + (self.timeout if timeout is None else self.validate_timeout(timeout)))

    def build(self, client: httpx.Client | httpx.AsyncClient, request: Request, deadline: Deadline) -> httpx.Request:
        headers = self.headers.copy()
        if request.idempotency_key is not None:
            headers["Idempotency-Key"] = request.idempotency_key
        if request.content is not None:
            headers["Content-Type"] = "application/json"
        return client.build_request(request.method, self.base_url + request.path,
                                    headers=headers, content=request.content, timeout=deadline.remaining())


def sync_send(client: httpx.Client, settings: Settings, request: Request, *,
              stream: bool, deadline: Deadline, retries: int) -> httpx.Response:
    response = None
    try:
        for attempt in range(retry_count(retries) + 1):
            try:
                response = client.send(settings.build(client, request, deadline), stream=stream,
                                       follow_redirects=False)
                deadline.remaining()
            except httpx.TransportError:
                if attempt >= retries:
                    raise
                # Do not reuse the previous response's Retry-After after an I/O error.
                delay = retry_delay(None, attempt)
            else:
                if response.status_code not in _RETRYABLE or attempt >= retries:
                    if stream and not response.is_success:
                        response.read()
                        deadline.remaining()
                        json_response(response)
                    return response
                delay = retry_delay(response, attempt)
                response.close()
            remaining = deadline.remaining()
            time.sleep(min(delay, remaining))
            deadline.remaining()
    except BaseException as error:
        if response is not None:
            response.close()
        if isinstance(error, (httpx.TransportError, TimeoutError)):
            raise transport_error(error, response) from error
        raise
    raise AssertionError("retry loop exhausted")


async def async_send(client: httpx.AsyncClient, settings: Settings, request: Request, *,
                     stream: bool, deadline: Deadline, retries: int) -> httpx.Response:
    response = None
    try:
        async with asyncio.timeout(deadline.remaining()):
            for attempt in range(retry_count(retries) + 1):
                try:
                    response = await client.send(settings.build(client, request, deadline), stream=stream,
                                                 follow_redirects=False)
                except httpx.TransportError:
                    if attempt >= retries:
                        raise
                    delay = retry_delay(None, attempt)
                else:
                    if response.status_code not in _RETRYABLE or attempt >= retries:
                        if stream and not response.is_success:
                            await response.aread()
                            json_response(response)
                        return response
                    delay = retry_delay(response, attempt)
                    await response.aclose()
                await asyncio.sleep(delay)
    except BaseException as error:
        if response is not None:
            await response.aclose()
        if isinstance(error, (httpx.TransportError, TimeoutError)):
            raise transport_error(error, response) from error
        raise
    raise AssertionError("retry loop exhausted")
