const { contextBridge, ipcRenderer, webUtils } = require('electron');

const call = async (name, ...args) => {
  const r = await ipcRenderer.invoke(name, ...args);
  if (!r.ok) throw new Error(r.error);
  return r.value;
};

contextBridge.exposeInMainWorld('dc', {
  settings: { get: () => call('settings:get'), set: s => call('settings:set', s) },
  store: {
    list: () => call('store:list'),
    saveItems: items => call('store:saveItems', items),
    deleteItems: ids => call('store:deleteItems', ids),
    saveGroups: groups => call('store:saveGroups', groups),
    deleteGroups: ids => call('store:deleteGroups', ids),
  },
  capture: {
    files: (paths, at) => call('capture:files', paths, at),
    buffer: (bytes, at) => call('capture:buffer', bytes, at),
    link: (url, note, at) => call('capture:link', url, note, at),
    note: (note, at) => call('capture:note', note, at),
  },
  pathForFile: file => webUtils.getPathForFile(file),
  openImages: () => call('dialog:openImages'),
  index: item => call('index:item', item),
  smartMatch: (query, candidates) => call('ai:match', query, candidates),
  synthesize: (prompt, items) => call('ai:synthesize', prompt, items),
  exportBundle: (brief, items) => call('export:bundle', brief, items),
  open: url => call('shell:open', url),
});
