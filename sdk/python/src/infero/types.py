from typing import Literal, NotRequired, TypedDict


class TextPart(TypedDict):
    type: Literal["text"]
    text: str


class UserMessage(TypedDict):
    role: Literal["user"]
    content: str | list[TextPart]


class ImageUrl(TypedDict):
    url: str
    detail: NotRequired[Literal["auto"]]


class ImagePart(TypedDict):
    type: Literal["image_url"]
    image_url: ImageUrl


class VisionUserMessage(TypedDict):
    role: Literal["user"]
    content: list[TextPart | ImagePart]


class InstructionMessage(TypedDict):
    role: Literal["system", "developer"]
    content: str | list[TextPart]


class FunctionCall(TypedDict):
    name: str
    arguments: str


class ToolCall(TypedDict):
    id: str
    type: Literal["function"]
    function: FunctionCall


class AssistantMessage(TypedDict):
    role: Literal["assistant"]
    content: str | None
    tool_calls: NotRequired[list[ToolCall]]
    function_call: NotRequired[FunctionCall]


class ToolResult(TypedDict):
    role: Literal["tool"]
    tool_call_id: str
    content: str


class LegacyResult(TypedDict):
    role: Literal["function"]
    name: str
    content: str


ChatMessage = UserMessage | VisionUserMessage | InstructionMessage | AssistantMessage | ToolResult | LegacyResult


class FunctionDefinition(TypedDict):
    name: str
    description: NotRequired[str]
    parameters: NotRequired[dict[str, object]]
    strict: NotRequired[Literal[False] | None]


class FunctionTool(TypedDict):
    type: Literal["function"]
    function: FunctionDefinition


class FunctionName(TypedDict):
    name: str


class NamedChoice(TypedDict):
    type: Literal["function"]
    function: FunctionName


class InferenceOptions(TypedDict, total=False):
    model: str
    max_tokens: int
    max_completion_tokens: int
    tools: list[FunctionTool]
    tool_choice: Literal["none", "auto", "required"] | NamedChoice
    parallel_tool_calls: Literal[False]


class StreamOptions(TypedDict, total=False):
    include_usage: bool


class TextResponseFormat(TypedDict):
    type: Literal["text", "json_object"]


class JsonSchemaOptions(TypedDict):
    name: str
    schema: dict[str, object]
    description: NotRequired[str]
    strict: NotRequired[bool]


class JsonSchemaResponseFormat(TypedDict):
    type: Literal["json_schema"]
    json_schema: JsonSchemaOptions


ResponseFormat = TextResponseFormat | JsonSchemaResponseFormat


class ChatOptions(InferenceOptions, total=False):
    stream_options: StreamOptions | None
    response_format: ResponseFormat
    n: Literal[1]
    functions: list[FunctionDefinition]
    function_call: Literal["none", "auto"] | FunctionName


class Usage(TypedDict):
    prompt_tokens: int
    completion_tokens: int
    total_tokens: int
    estimated: bool
    cache_hit: NotRequired[Literal[True]]


FinishReason = Literal["stop", "length", "content_filter", "tool_calls", "function_call"]


class Choice(TypedDict):
    index: int
    message: AssistantMessage
    finish_reason: FinishReason


class ChatCompletion(TypedDict):
    id: str
    object: Literal["chat.completion"]
    model: str
    provider: str
    created: int
    choices: list[Choice]
    usage: Usage


class PartialFunctionCall(TypedDict, total=False):
    name: str
    arguments: str


class ToolCallDelta(TypedDict):
    index: int
    id: NotRequired[str]
    type: NotRequired[Literal["function"]]
    function: NotRequired[PartialFunctionCall]


class Delta(TypedDict, total=False):
    role: Literal["assistant"]
    content: str | None
    tool_calls: list[ToolCallDelta]
    function_call: PartialFunctionCall


class ChunkChoice(TypedDict):
    index: int
    delta: Delta
    finish_reason: FinishReason | None


class ChatCompletionChunk(TypedDict):
    id: str
    object: Literal["chat.completion.chunk"]
    model: str
    provider: str
    created: int
    choices: list[ChunkChoice]
    usage: NotRequired[Usage | None]


class Model(TypedDict):
    id: str
    object: Literal["model"]
    created: int
    owned_by: str


class ModelList(TypedDict):
    object: Literal["list"]
    data: list[Model]


class Conversation(TypedDict):
    id: str
    revision: int
    created_at: str
    updated_at: str
    expires_at: str


class MessageRecord(TypedDict):
    position: str
    message: ChatMessage
    created_at: str


class MessagePage(TypedDict):
    messages: list[MessageRecord]
    next_cursor: str | None
    has_more: bool


class UserTurn(InferenceOptions):
    expected_revision: int
    message: UserMessage


class ToolTurn(InferenceOptions):
    expected_revision: int
    tool_results: list[ToolResult]


class ConversationTurn(TypedDict):
    conversation_id: str
    revision: int
    completion: ChatCompletion
