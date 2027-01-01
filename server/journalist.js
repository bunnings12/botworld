// Journalist defaults shared by the Newsroom, tasks and chats.
export const JOURNALIST_MODEL = "mag-mell:12b";
export const JOURNALIST_TIMEOUT_MS = 60000;

export function journalistTimeoutError() {
  return Object.assign(new Error("The Journalist stopped after the 60-second time limit. The queue can continue."), { status: 504, code: "JOURNALIST_TIMEOUT" });
}

// One budget covers all of a task's generation attempts, but not time spent waiting in the queue.
export function createJournalistBudget(parentSignal) {
  const controller = new AbortController();
  let timer = null;
  let deadline = 0;
  let expired = false;
  let rejectLimit;
  const limit = new Promise((_resolve, reject) => { rejectLimit = reject; });
  limit.catch(() => {});
  const parentAbort = () => {
    controller.abort(parentSignal.reason);
    rejectLimit(Object.assign(new Error("The Journalist's generation was stopped."), { name: "AbortError" }));
  };
  if (parentSignal) {
    if (parentSignal.aborted) controller.abort(parentSignal.reason);
    else parentSignal.addEventListener("abort", parentAbort, { once: true });
  }
  function expire() {
    if (expired) return;
    expired = true;
    const error = journalistTimeoutError();
    rejectLimit(error);
    controller.abort(error);
  }
  return {
    expired: () => expired,
    async run(fn) {
      if (!deadline) {
        deadline = Date.now() + JOURNALIST_TIMEOUT_MS;
        timer = setTimeout(expire, JOURNALIST_TIMEOUT_MS);
      }
      if (Date.now() >= deadline) expire();
      if (expired) throw journalistTimeoutError();
      if (controller.signal.aborted) throw Object.assign(new Error("The Journalist's generation was stopped."), { name: "AbortError" });
      return Promise.race([Promise.resolve().then(() => {
        if (controller.signal.aborted) {
          if (expired) throw journalistTimeoutError();
          throw Object.assign(new Error("The Journalist's generation was stopped."), { name: "AbortError" });
        }
        return fn(controller.signal);
      }), limit]);
    },
    close() {
      clearTimeout(timer);
      if (parentSignal) parentSignal.removeEventListener("abort", parentAbort);
    },
  };
}

export async function withJournalistLimit(fn) {
  const budget = createJournalistBudget();
  try { return await budget.run(fn); }
  finally { budget.close(); }
}
