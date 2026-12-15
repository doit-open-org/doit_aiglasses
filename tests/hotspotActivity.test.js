const test = require('node:test');
const assert = require('node:assert/strict');
const {createHotspotActivity} = require('../src/services/hotspotActivity');

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return {promise, resolve};
}
const flush = () => new Promise(resolve => setImmediate(resolve));

function setup(write) {
  const values = [];
  let tick;
  let cleared = 0;
  const errors = [];
  const activity = createHotspotActivity({
    write: async value => { values.push(value); return write?.(value); },
    onError: error => errors.push(error),
    setIntervalFn: (callback, ms) => {
      assert.equal(ms, 30000);
      tick = callback;
      return 1;
    },
    clearIntervalFn: () => { cleared += 1; },
  });
  return {activity, values, errors, tick: () => tick(), cleared: () => cleared};
}

test('overlapping HTTP operations share activation and send 0 only after both finish', async () => {
  const {activity, values, tick, cleared} = setup();
  const first = await activity.begin();
  const second = await activity.begin();
  assert.deepEqual(values, [1]);
  tick();
  await flush();
  assert.deepEqual(values, [1, 1]);
  await first();
  assert.deepEqual(values, [1, 1]);
  await second();
  assert.deepEqual(values, [1, 1, 0]);
  await second();
  assert.deepEqual(values, [1, 1, 0]);
  assert.equal(cleared(), 1);
});

test('HTTP starts only after activity=1 is acknowledged', async () => {
  const ack = deferred();
  const {activity, values} = setup(value => value === 1 ? ack.promise : undefined);
  let started = false;
  const operation = activity.run(async () => { started = true; });
  await flush();
  assert.equal(started, false);
  ack.resolve();
  await operation;
  assert.equal(started, true);
  assert.deepEqual(values, [1, 0]);
});

test('BUSY rejects activation and no HTTP request is made', async () => {
  const {activity, cleared} = setup(value => {
    if (value === 1) throw new Error('BUSY');
  });
  let started = false;
  await assert.rejects(activity.run(() => { started = true; }), /BUSY/);
  assert.equal(started, false);
  assert.equal(cleared(), 1);
});

test('HTTP failure or cancellation releases its lease without masking the error', async () => {
  const {activity, values, errors} = setup(value => {
    if (value === 0) throw new Error('BLE lost');
  });
  await assert.rejects(activity.run(async () => { throw new Error('CANCELLED'); }), /CANCELLED/);
  assert.deepEqual(values, [1, 0]);
  assert.equal(errors.length, 1);
});

test('renewals do not overlap and are stopped when disposed during a download', async () => {
  const ack = deferred();
  let writes = 0;
  const {activity, values, tick} = setup(value => {
    if (value === 1 && ++writes === 2) return ack.promise;
  });
  const release = await activity.begin();
  tick();
  tick();
  await flush();
  assert.deepEqual(values, [1, 1]);
  let disposed = false;
  const closing = activity.dispose().then(() => { disposed = true; });
  tick();
  await assert.rejects(activity.begin(), /SESSION_STOPPED/);
  assert.equal(disposed, false);
  ack.resolve();
  await release();
  await closing;
  assert.equal(disposed, true);
  assert.deepEqual(values, [1, 1, 0]);
});

test('a new request suppresses a queued idle write and reactivates before HTTP', async () => {
  const {activity, values} = setup();
  const release = await activity.begin();
  const ending = release();
  const next = await activity.begin();
  await ending;
  assert.deepEqual(values, [1, 1]);
  await next();
  assert.deepEqual(values, [1, 1, 0]);
});
