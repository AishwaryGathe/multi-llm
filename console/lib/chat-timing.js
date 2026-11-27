const firstTextMs = 6000;
const idleMs = 15000;
export const chatFirstTextBudgetMs = 20000;
export const maxChatAttempts = 3;

export function chatWaitError() {
  return Object.assign(
    new Error("No model started answering in time. Please retry."),
    { status: 504, timeoutKind: "first_text_budget" },
  );
}

export function timeChatAttempt(signal, firstTextDeadline) {
  const controller = new AbortController();
  let timer;
  function arm(ms, timeoutKind, message) {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(Object.assign(new Error(message), {
      status: 504,
      timeoutKind,
    })), Math.max(0, ms));
  }

  const remaining = firstTextDeadline - performance.now();
  if (remaining < firstTextMs) {
    arm(remaining, "first_text_budget", chatWaitError().message);
  } else {
    arm(firstTextMs, "first_text", "The model did not start answering within 6 seconds.");
  }
  return {
    signal: AbortSignal.any([signal, controller.signal]),
    timeout: controller.signal,
    textReceived() {
      arm(idleMs, "idle", "The model stopped sending text. You can continue the partial response.");
    },
    stop() {
      clearTimeout(timer);
    },
  };
}
