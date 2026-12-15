// One read-all covers messages delivered together when Android resumes JS.
// Keep the window fixed so a busy conversation cannot postpone reads forever.
export function createReadBatch(send: () => Promise<void>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let sending = false;
  let pending = false;
  let closed = false;

  function request() {
    if (closed) return;
    pending = true;
    if (sending || timer !== undefined) return;
    timer = setTimeout(async () => {
      timer = undefined;
      pending = false;
      sending = true;
      try {
        await send();
      } finally {
        sending = false;
        // The server may have processed the request before the next arrival.
        if (pending) request();
      }
    }, 250);
  }

  return {
    request,
    close() {
      closed = true;
      if (timer !== undefined) clearTimeout(timer);
    },
  };
}
