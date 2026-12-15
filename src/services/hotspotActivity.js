// A lease covers actual HTTP work, including the native download's completion.
// All DP69 writes share one queue so a late idle write cannot follow a new 1.
function createHotspotActivity({write, onError = () => {},
  setIntervalFn = setInterval, clearIntervalFn = clearInterval}) {
  let count = 0;
  let closed = false;
  let timer = null;
  let activation = null;
  let renewalPending = false;
  let tail = Promise.resolve();
  let idle = Promise.resolve();
  let resolveDisposed;
  let disposed;

  function enqueue(value) {
    const result = tail.then(() => {
      if (value === 1 && (closed || count === 0)) return;
      if (value === 0 && count > 0) return;
      return write(value);
    });
    tail = result.catch(() => {});
    return result;
  }

  function finish() {
    count -= 1;
    if (count > 0) return Promise.resolve();
    if (timer !== null) clearIntervalFn(timer);
    timer = null;
    activation = null;
    idle = enqueue(0).catch(onError);
    idle.then(() => resolveDisposed?.());
    return idle;
  }

  async function begin() {
    if (closed) throw new Error('SESSION_STOPPED');
    count += 1;
    if (count === 1) {
      activation = enqueue(1);
      timer = setIntervalFn(() => {
        if (closed || count === 0 || renewalPending) return;
        renewalPending = true;
        void enqueue(1).catch(onError).finally(() => { renewalPending = false; });
      }, 30000);
    }
    try {
      await activation;
      if (closed) throw new Error('SESSION_STOPPED');
    } catch (error) {
      await finish();
      throw error;
    }
    let released = false;
    return () => {
      if (released) return Promise.resolve();
      released = true;
      return finish();
    };
  }

  async function run(operation) {
    const release = await begin();
    try {
      return await operation();
    } finally {
      await release();
    }
  }

  function dispose() {
    if (disposed) return disposed;
    closed = true;
    if (timer !== null) clearIntervalFn(timer);
    timer = null;
    // The caller cancels downloads first. Keep BLE alive until HTTP has settled
    // and the last lease's idle write has completed.
    disposed = count === 0 ? idle : new Promise(resolve => { resolveDisposed = resolve; });
    return disposed;
  }

  return {begin, run, dispose};
}

module.exports = {createHotspotActivity};
