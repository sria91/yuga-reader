import type { Database, Row, SqlValue } from '@yuga/db';
import { folderStorage } from '../folderStorage.ts';
import type { CoreApi, DeviceIdStore, PlatformAdapter } from '../types.ts';
import { createWebLibrarySource } from './folder.ts';
import { onlineLookUpUrl, onlineTranslateUrl } from '../textServices.ts';
import { webSpeechEngine } from '../webSpeech.ts';
import type { WorkerReply, WorkerRequest } from './protocol.ts';

/**
 * Browser/PWA implementation. yuga-core runs as WASM on this thread; the
 * database (wa-sqlite, in memory) lives in a dedicated worker; books, the
 * library and its covers are in the library folder (folder.ts, ADR-0013).
 */
export function createWebAdapter(): PlatformAdapter {
  const call = connectWorker();

  const wasm = import('@yuga/core-wasm').then(async (m) => {
    await m.default();
    return m;
  });

  const core: CoreApi = {
    async inspect(bytes) {
      const m = await wasm;
      return { contentHash: m.contentHash(bytes), metadata: m.readMetadata(bytes) };
    },
    async extractCover(bytes) {
      return (await wasm).extractCover(bytes) ?? null;
    },
    async thumbnail(image) {
      return (await wasm).thumbnail(image);
    },
  };

  const db: Database = {
    select: <T extends Row>(sql: string, params: SqlValue[] = []) =>
      call({ op: 'select', sql, params }) as Promise<T[]>,
    execute: (sql, params = []) => call({ op: 'execute', sql, params }) as Promise<number>,
    batch: (statements) => call({ op: 'batch', statements }) as Promise<void>,
  };

  const source = createWebLibrarySource();
  const device = localDeviceId();

  return {
    async info() {
      return { kind: 'web', os: 'web', coreVersion: (await wasm).coreVersion() };
    },
    core,
    db,
    openDatabase: () => call({ op: 'open' }) as Promise<{ legacy: boolean }>,
    dropLegacy: () => call({ op: 'dropLegacy' }) as Promise<void>,
    readLegacyCover: (path) => call({ op: 'legacyCover', path }) as Promise<Uint8Array>,
    storage: folderStorage(source, device, db),
    source,
    device,
    async openExternal(url) {
      // noopener: the page gets no handle back to the app.
      window.open(url, '_blank', 'noopener,noreferrer');
    },
    async lookUp(text) {
      window.open(onlineLookUpUrl(text), '_blank', 'noopener,noreferrer');
    },
    async translate(text) {
      window.open(onlineTranslateUrl(text), '_blank', 'noopener,noreferrer');
    },
    speech: webSpeechEngine(),
    async exportFile({ name, mime, data }) {
      const url = URL.createObjectURL(new Blob([data.slice()], { type: mime }));
      const link = Object.assign(document.createElement('a'), { href: url, download: name });
      document.body.append(link);
      link.click();
      link.remove();
      // After the download has started.
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      return true;
    },
  };
}

function connectWorker() {
  let worker: Worker | undefined;
  let nextId = 0;
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

  return (req: WorkerRequest): Promise<unknown> => {
    if (!worker) {
      worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = (event: MessageEvent<WorkerReply>) => {
        const reply = event.data;
        const p = pending.get(reply.id);
        pending.delete(reply.id);
        if (reply.ok) p?.resolve(reply.value);
        else p?.reject(new Error(reply.error));
      };
      worker.onerror = (event) => {
        const error = new Error(event.message || 'Database worker failed');
        for (const p of pending.values()) p.reject(error);
        pending.clear();
      };
    }
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      worker!.postMessage({ id, ...req });
    });
  };
}

/** This device's sync id, in the page's local storage. */
function localDeviceId(): DeviceIdStore {
  const KEY = 'yuga.device';
  return {
    get: async () => localStorage.getItem(KEY),
    set: async (id) => localStorage.setItem(KEY, id),
  };
}
