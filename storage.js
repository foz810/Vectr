(function (global) {
  'use strict';

  const VF = (global.VF = global.VF || {});
  const DB_NAME = 'VectorCraftStudioDB';
  const DB_VERSION = 1;
  const STORE_NAME = 'projects';
  const LAST_ID_KEY = 'vc_last_project_id';

  let dbPromise = null;
  const memoryFallback = new Map();

  function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve) => {
      if (!('indexedDB' in global)) {
        resolve(null);
        return;
      }
      try {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = (e) => {
          const db = e.target.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
            store.createIndex('updatedAt', 'updatedAt', { unique: false });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch (_) {
        resolve(null);
      }
    });
    return dbPromise;
  }

  function runTx(mode, fn, fallbackFn) {
    return openDB().then((db) => {
      if (!db) return fallbackFn();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, mode);
        const store = tx.objectStore(STORE_NAME);
        let req;
        try {
          req = fn(store);
        } catch (err) {
          reject(err);
          return;
        }
        tx.oncomplete = () => resolve(req && 'result' in req ? req.result : req);
        tx.onerror = () => reject(tx.error || new Error('خطأ في عملية الحفظ'));
        tx.onabort = () => reject(tx.error || new Error('تم إلغاء عملية الحفظ'));
      });
    });
  }

  function generateId(prefix = 'proj') {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  }

  function createEmptyProject(name = 'مشروع شعار جديد') {
    const now = Date.now();
    return {
      id: generateId('proj'),
      name,
      createdAt: now,
      updatedAt: now,
      thumbnailSvg: '',
      data: {
        shapes: [],
        refImage: null,
        settings: {
          showGrid: true,
          magnetSnap: true,
          activeColor: '#111827'
        }
      }
    };
  }

  async function saveProject(project) {
    const record = {
      ...project,
      id: project.id || generateId('proj'),
      name: (project.name || 'مشروع بدون اسم').trim(),
      createdAt: project.createdAt || Date.now(),
      updatedAt: Date.now()
    };
    await runTx(
      'readwrite',
      (store) => store.put(record),
      () => { memoryFallback.set(record.id, JSON.parse(JSON.stringify(record))); return record; }
    );
    setLastProjectId(record.id);
    return record;
  }

  async function getProject(id) {
    if (!id) return null;
    return runTx(
      'readonly',
      (store) => store.get(id),
      () => {
        const hit = memoryFallback.get(id);
        return hit ? JSON.parse(JSON.stringify(hit)) : null;
      }
    );
  }

  async function listProjects() {
    const all = await runTx(
      'readonly',
      (store) => store.getAll(),
      () => Array.from(memoryFallback.values())
    );
    return (all || [])
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      .map((p) => ({
        id: p.id,
        name: p.name,
        createdAt: p.createdAt,
        updatedAt: p.updatedAt,
        thumbnailSvg: p.thumbnailSvg || '',
        shapeCount: (p.data && Array.isArray(p.data.shapes)) ? p.data.shapes.length : 0
      }));
  }

  async function deleteProject(id) {
    await runTx(
      'readwrite',
      (store) => store.delete(id),
      () => { memoryFallback.delete(id); }
    );
    if (getLastProjectId() === id) {
      try { localStorage.removeItem(LAST_ID_KEY); } catch (_) {}
    }
  }

  async function renameProject(id, newName) {
    const proj = await getProject(id);
    if (!proj) return null;
    proj.name = (newName || proj.name).trim();
    proj.updatedAt = Date.now();
    await saveProject(proj);
    return proj;
  }

  async function duplicateProject(id) {
    const orig = await getProject(id);
    if (!orig) return null;
    const copy = JSON.parse(JSON.stringify(orig));
    copy.id = generateId('proj');
    copy.name = `${orig.name} (نسخة)`;
    copy.createdAt = Date.now();
    copy.updatedAt = Date.now();
    await saveProject(copy);
    return copy;
  }

  function getLastProjectId() {
    try { return localStorage.getItem(LAST_ID_KEY); } catch (_) { return null; }
  }

  function setLastProjectId(id) {
    try { if (id) localStorage.setItem(LAST_ID_KEY, id); } catch (_) {}
  }

  function exportProjectBackup(project) {
    const payload = {
      format: 'vectorcraft-project',
      version: 1,
      exportedAt: new Date().toISOString(),
      project
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const safeName = (project.name || 'logo').replace(/[^\w\u0600-\u06FF-]+/g, '_');
    a.href = url;
    a.download = `${safeName}.vfproj.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function importProjectBackup(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = async () => {
        try {
          const parsed = JSON.parse(reader.result);
          const proj = parsed && parsed.project ? parsed.project : parsed;
          if (!proj || !proj.data || !Array.isArray(proj.data.shapes)) {
            throw new Error('ملف المشروع غير صالح');
          }
          proj.id = generateId('proj');
          proj.name = proj.name || file.name.replace(/\.vfproj\.json$|\.json$/i, '');
          proj.updatedAt = Date.now();
          const saved = await saveProject(proj);
          resolve(saved);
        } catch (err) {
          reject(err);
        }
      };
      reader.onerror = () => reject(new Error('تعذر قراءة الملف'));
      reader.readAsText(file);
    });
  }

  VF.Storage = {
    init: openDB,
    generateId,
    createEmptyProject,
    saveProject,
    getProject,
    listProjects,
    deleteProject,
    renameProject,
    duplicateProject,
    getLastProjectId,
    setLastProjectId,
    exportProjectBackup,
    importProjectBackup
  };
})(window);
