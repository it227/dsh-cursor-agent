export function createQueue() {
  const items = [];
  const waiters = [];
  let closed = false;
  let failure;

  const wake = () => {
    while (waiters.length > 0) waiters.shift()();
  };

  return {
    push(item) {
      if (closed) return;
      items.push(item);
      wake();
    },
    fail(error) {
      failure = error;
      closed = true;
      wake();
    },
    close() {
      closed = true;
      wake();
    },
    async *iterate() {
      while (true) {
        if (items.length > 0) {
          yield items.shift();
          continue;
        }
        if (failure) throw failure;
        if (closed) return;
        await new Promise((resolve) => waiters.push(resolve));
      }
    },
  };
}
