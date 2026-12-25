import type { Database, Row, SqlValue } from '@yuga/db';
import type { BookStorage, CoreApi, PlatformAdapter } from '../types.ts';
import { createWebLibrarySource } from './folder.ts';
import { onlineLookUpUrl, onlineTranslateUrl } from '../textServices.ts';
import { webSpeechEngine } from '../webSpeech.ts';
import type { WorkerReply, WorkerRequest } from './protocol.ts';

/**
 * Browser/PWA implementation. yuga-core runs as WASM on this thread; the
 * database (wa-sqlite) and cover storage (OPFS) live in a dedicated worker;
 * books are read from the library folder (folder.ts).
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

  const storage: BookStorage = {
    // Copy, then transfer the copy: the caller keeps its own bytes.
    write: (path, bytes) =>
      call({ op: 'storageWrite', path, bytes: bytes.slice() }) as Promise<void>,
    read: (path) => call({ op: 'storageRead', path }) as Promise<Uint8Array>,
    remove: (path) => call({ op: 'storageRemove', path }) as Promise<void>,
  };

  return {
    async info() {
      return { kind: 'web', os: 'web', coreVersion: (await wasm).coreVersion() };
    },
    core,
    db,
    storage,
    source: createWebLibrarySource(),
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
    const transfer = req.op === 'storageWrite' ? [req.bytes.buffer] : [];
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      worker!.postMessage({ id, ...req }, { transfer });
    });
  };
}
