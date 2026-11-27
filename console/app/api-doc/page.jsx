import Dashboard from "../dashboard";
import { Copy } from "../controls";
import { Terminal } from "lucide-react";
export const metadata = { title: "API documentation" };
const snippet = `curl "$GEMMA_BASE_URL/v1/chat/completions" \\
  -H "Authorization: Bearer $PROJECT_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "auto",
    "messages": [{"role": "user", "content": "Hello!"}],
    "max_tokens": 256
  }'`;

function Reference() {
  return (
    <section className="panel docs">
      <h2>Generate text</h2>
      <p>
        Set GEMMA_BASE_URL to your console origin and PROJECT_API_KEY to a
        project key on your application server.
      </p>
      <div className="codehead">
        <span>
          <Terminal size={15} /> cURL
        </span>
        <Copy text={snippet} />
      </div>
      <pre>{snippet}</pre>
      <h3>Response</h3>
      <p>
        Read <code>choices[0].message.content</code> for the reply and{" "}
        <code>usage</code> for prompt and completion tokens. Check{" "}
        <code>usage.estimated</code> before using counts for billing.
      </p>
      <h3>Provider routing</h3>
      <p>
        Product requests follow the project's model policy or inherit workspace
        settings from Providers. Use <code>auto</code> or omit the model field.
        The existing <code>gemma-4-e2b</code> request alias also follows the
        project's routing.
        Read <code>provider</code> and <code>model</code> in the response to see
        which model served it.
      </p>
      <h3>Streaming</h3>
      <p>
        Set <code>stream: true</code> to receive server-sent events. Append
        <code> choices[0].delta.content</code> from content chunks. The final
        usage event has an empty choices array, followed by <code>[DONE]</code>.
        Set <code>stream_options.include_usage</code> to <code>false</code>
        to skip the usage event.
        If an error arrives after content, keep any partial output you need
        and treat the request as interrupted.
      </p>
      <h3>Request limits</h3>
      <p>
        Send up to 64 KiB of JSON. Groq GPT-OSS deployments support ordered
        conversation history and higher output allowances via <code>max_completion_tokens</code>.
        Other deployments accept one user text message and up to 1,024 output
        tokens. All keys for a project share its request, concurrency, and
        monthly token limits.
      </p>
      <h3>Errors</h3>
      <p>
        401 means the key is invalid, expired, or revoked. For project limits, HTTP 429
        includes an error code: <code>project_rate_limit</code>,{" "}
        <code>project_concurrency_limit</code>, or <code>project_token_budget</code>.
        503 means capacity or credentials are unavailable. 502 and 504 indicate
        an upstream failure or timeout. Use the <code>X-Request-Id</code>
        response header to find the request in the Audit log.
      </p>
    </section>
  );
}

export default function Page() {
  return (
    <Dashboard
      section="Documentation"
      title="API documentation"
      description="Connect your application to the Multi-LLM API."
    >
      <Reference />
    </Dashboard>
  );
}
