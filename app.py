import os
from queue import SimpleQueue
from threading import Event, Thread
import torch
import gradio as gr
import spaces
from transformers import AutoProcessor, AutoModelForImageTextToText, StoppingCriteria, TextStreamer

# Configuration
MODEL_ID = os.environ.get("MODEL_ID", "google/gemma-4-E2B-it")
HF_TOKEN = os.environ.get("HF_TOKEN")

print(f"Loading processor and model for {MODEL_ID}...")

# Model loading at module startup (ZeroGPU recommended practice)
processor = AutoProcessor.from_pretrained(
    MODEL_ID,
    token=HF_TOKEN,
    padding_side="left",
)

model = AutoModelForImageTextToText.from_pretrained(
    MODEL_ID,
    token=HF_TOKEN,
    torch_dtype=torch.bfloat16,
    attn_implementation="eager",
).to("cuda")

print(f"Successfully loaded {MODEL_ID}.")


def generation_inputs(prompt):
    if not prompt or not prompt.strip():
        raise gr.Error("Prompt cannot be empty")

    messages = [
        {
            "role": "user",
            "content": [
                {
                    "type": "text",
                    "text": prompt,
                }
            ],
        }
    ]

    return processor.apply_chat_template(
        messages,
        tokenize=True,
        return_dict=True,
        return_tensors="pt",
        add_generation_prompt=True,
    ).to("cuda")


def sample(inputs, max_tokens, **kwargs):
    with torch.inference_mode():
        return model.generate(
            **inputs,
            max_new_tokens=int(max_tokens),
            do_sample=True,
            temperature=0.7,
            top_p=0.9,
            **kwargs,
        )


@spaces.GPU(duration=120)
def generate_metered(prompt: str, max_tokens: int = 256):
    inputs = generation_inputs(prompt)
    input_length = inputs["input_ids"].shape[-1]
    output = sample(inputs, max_tokens)
    response = processor.decode(
        output[0][input_length:],
        skip_special_tokens=True,
    )
    return response, input_length, output.shape[-1] - input_length


class StreamingText(TextStreamer):
    def __init__(self, events):
        super().__init__(processor.tokenizer, skip_prompt=True, skip_special_tokens=True)
        self.events = events

    def on_finalized_text(self, text, stream_end=False):
        if text:
            self.events.put(("text", text))


class StopOnDisconnect(StoppingCriteria):
    def __init__(self, cancelled):
        self.cancelled = cancelled

    def __call__(self, input_ids, scores, **kwargs):
        return torch.full(
            (input_ids.shape[0],), self.cancelled.is_set(),
            dtype=torch.bool, device=input_ids.device,
        )


@spaces.GPU(duration=120)
def generate_stream(prompt: str, max_tokens: int = 256):
    inputs = generation_inputs(prompt)
    input_length = inputs["input_ids"].shape[-1]
    events = SimpleQueue()
    cancelled = Event()

    def run():
        try:
            output = sample(
                inputs, max_tokens, streamer=StreamingText(events),
                stopping_criteria=[StopOnDisconnect(cancelled)],
            )
            events.put(("done", output.shape[-1] - input_length))
        except Exception as error:
            events.put(("error", error))

    worker = Thread(target=run, daemon=True)
    worker.start()
    content = ""
    try:
        while True:
            kind, value = events.get()
            if kind == "error":
                raise value
            if kind == "done":
                yield content, input_length, value
                return
            content += value
            yield content, None, None
    finally:
        cancelled.set()
        worker.join()


def generate(prompt: str, max_tokens: int = 256):
    return generate_metered(prompt, max_tokens)[0]


demo = gr.Interface(
    fn=generate,
    inputs=[
        gr.Textbox(
            label="Prompt",
            placeholder="Ask Gemma 4 something...",
            lines=3,
        ),
        gr.Slider(
            minimum=32,
            maximum=1024,
            value=256,
            step=32,
            label="Max Tokens",
        ),
    ],
    outputs=gr.Textbox(label="Response", lines=5),
    title="Google Gemma 4 API & Playground",
    description="Interactive demo and API endpoint for Google Gemma 4 (E2B) running on ZeroGPU.",
    api_name="generate",
)

# Additional endpoints preserve the existing one-output /generate contract.
with demo:
    metered_outputs = [gr.Textbox(visible=False), gr.Number(visible=False), gr.Number(visible=False)]
    gr.Button(visible=False).click(
        generate_metered, inputs=demo.input_components, outputs=metered_outputs,
        api_name="generate_metered", concurrency_limit=1, concurrency_id="gemma",
    )
    gr.Button(visible=False).click(
        generate_stream, inputs=demo.input_components, outputs=metered_outputs,
        api_name="generate_stream", concurrency_limit=1, concurrency_id="gemma",
    )

if __name__ == "__main__":
    demo.queue(default_concurrency_limit=1)
    demo.launch()
