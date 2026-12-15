function createJdActivation({account, getIdentity, storage, language, profile = ''}) {
  let tail = Promise.resolve();
  function run(isCurrent) {
    const context = account.context();
    const check = () => account.guard(context, isCurrent);
    const job = tail.catch(() => {}).then(async () => {
      check();
      const identity = {...await getIdentity(), language};
      check();
      const cacheKey = `glasses_jd_activation_v1:${identity.deviceId}`;
      let stored;
      try { stored = JSON.parse(storage.getItem(cacheKey) || 'null'); } catch (_) {}
      if (stored?.uid === context.hostUid && stored.clientId === identity.clientId && stored.profile === profile) return 'cached';
      // Never persist keys, tokens, or a success marker for a failed request.
      storage.removeItem(cacheKey);
      const result = await account.bind(identity, {context, isCurrent});
      check();
      account.clearBotCache?.();
      storage.setItem(cacheKey, JSON.stringify({uid: context.hostUid, clientId: identity.clientId, profile}));
      return result;
    });
    tail = job.catch(() => {});
    return job;
  }
  return {run};
}

module.exports = {createJdActivation};
