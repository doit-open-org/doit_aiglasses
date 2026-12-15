function createLocalMediaStore({fs, storage, scope}) {
  const directory = `${fs.DocumentDirectoryPath}/GlassesLibrary`;
  const key = `glasses_media_v1:${encodeURIComponent(scope)}`;
  let tail = Promise.resolve();
  function records() {
    try {
      const rows = JSON.parse(storage.getItem(key) || '[]');
      return Array.isArray(rows) ? rows.filter(row => row && /^[a-z0-9-]+\.[a-z0-9]+$/i.test(row.localName)) : [];
    } catch (_) { return []; }
  }
  function resolve(row) { return {...row, path: `${directory}/${row.localName}`}; }
  async function list() {
    const rows = await Promise.all(records().map(async row => await fs.exists(`${directory}/${row.localName}`) ? resolve(row) : null));
    return rows.filter(Boolean).sort((a, b) => b.importedAt - a.importedAt);
  }
  function retain(file, fileName) {
    const operation = tail.catch(() => {}).then(async () => {
      await fs.mkdir(directory);
      const existing = records().find(row => row.fileName === fileName && Number(row.size) === Number(file.size));
      if (existing && await fs.exists(`${directory}/${existing.localName}`)) return resolve(existing);
      const extension = String(fileName.split('.').pop() || 'bin').toLowerCase().replace(/[^a-z0-9]/g, '') || 'bin';
      const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
      const row = {id, localName: `${id}.${extension}`, fileName, importedAt: Date.now(), size: file.size || 0};
      const path = `${directory}/${row.localName}`;
      let source = file.path;
      if (source.startsWith('file://')) source = decodeURIComponent(source.slice(7));
      try {
        await fs.copyFile(source, `${path}.part`);
        const stat = await fs.stat(`${path}.part`);
        if (row.size > 0 && Number(stat.size) !== Number(row.size)) throw new Error('LOCAL_MEDIA_SIZE_MISMATCH');
        row.size = Number(stat.size);
        await fs.moveFile(`${path}.part`, path);
        storage.setItem(key, JSON.stringify([...records(), row]));
        return resolve(row);
      } catch (error) {
        await fs.unlink(`${path}.part`).catch(() => {});
        await fs.unlink(path).catch(() => {});
        throw Object.assign(new Error('LOCAL_MEDIA_SAVE_FAILED'), {code: 'LOCAL_MEDIA_SAVE_FAILED'});
      }
    });
    tail = operation.catch(() => {});
    return operation;
  }
  return {list, retain};
}

module.exports = {createLocalMediaStore};
