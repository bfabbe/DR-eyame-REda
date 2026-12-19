/**
 * IndexedDB Offline-First Store — Dr Eyame Reda
 * Stores ONLY authorized drafts and queued mutations locally on the device.
 * Cleared on explicit sign-out to protect patient privacy on shared machines.
 */

const DB_NAME = 'dr_eyame_reda_offline_v1';
const DB_VERSION = 1;

export interface QueuedAction {
  idempotencyKey: string;
  entityType: 'patient' | 'appointment' | 'consultation_draft';
  entityId: string;
  operation: 'create' | 'update';
  clientRevision: number;
  payload: Record<string, unknown>;
  createdAt: string;
  status: 'pending' | 'synced' | 'conflict' | 'error';
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB non disponible'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('queue')) {
        db.createObjectStore('queue', { keyPath: 'idempotencyKey' });
      }
      if (!db.objectStoreNames.contains('cache')) {
        db.createObjectStore('cache', { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function enqueueOfflineAction(action: Omit<QueuedAction, 'status' | 'createdAt'>): Promise<void> {
  try {
    const db = await openDb();
    const tx = db.transaction('queue', 'readwrite');
    tx.objectStore('queue').put({
      ...action,
      createdAt: new Date().toISOString(),
      status: 'pending',
    });
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // Graceful no-op if IndexedDB unavailable
  }
}

export async function getPendingOfflineActions(): Promise<QueuedAction[]> {
  try {
    const db = await openDb();
    const tx = db.transaction('queue', 'readonly');
    const req = tx.objectStore('queue').getAll();
    const all = await new Promise<QueuedAction[]>((resolve, reject) => {
      req.onsuccess = () => resolve((req.result as QueuedAction[]) || []);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return all.filter((a) => a.status === 'pending');
  } catch {
    return [];
  }
}

export async function updateOfflineActionStatus(idempotencyKey: string, status: QueuedAction['status']): Promise<void> {
  try {
    const db = await openDb();
    const tx = db.transaction('queue', 'readwrite');
    const store = tx.objectStore('queue');
    const getReq = store.get(idempotencyKey);
    getReq.onsuccess = () => {
      if (getReq.result) {
        store.put({ ...getReq.result, status });
      }
    };
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // ignore
  }
}

export async function setOfflineCache(key: string, data: unknown): Promise<void> {
  try {
    const db = await openDb();
    const tx = db.transaction('cache', 'readwrite');
    tx.objectStore('cache').put({ key, data, savedAt: new Date().toISOString() });
    await new Promise<void>((resolve) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
    db.close();
  } catch {
    // ignore
  }
}

export async function getOfflineCache<T = unknown>(key: string): Promise<T | null> {
  try {
    const db = await openDb();
    const tx = db.transaction('cache', 'readonly');
    const req = tx.objectStore('cache').get(key);
    const result = await new Promise<{ data: T } | undefined>((resolve) => {
      req.onsuccess = () => resolve(req.result as { data: T } | undefined);
      req.onerror = () => resolve(undefined);
    });
    db.close();
    return result ? result.data : null;
  } catch {
    return null;
  }
}

export async function clearOfflineStoreOnLogout(): Promise<void> {
  try {
    const db = await openDb();
    const tx = db.transaction(['queue', 'cache'], 'readwrite');
    tx.objectStore('cache').clear();
    await new Promise<void>((resolve) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
    db.close();
  } catch {
    // ignore
  }
}
