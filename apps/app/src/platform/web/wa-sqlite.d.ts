// wa-sqlite ships no types for this example VFS.
declare module '@journeyapps/wa-sqlite/src/examples/OPFSCoopSyncVFS.js' {
  import type { Base } from '@journeyapps/wa-sqlite/src/VFS.js';
  export class OPFSCoopSyncVFS extends Base {
    static create(name: string, module: unknown): Promise<OPFSCoopSyncVFS>;
  }
}

declare module '@journeyapps/wa-sqlite/src/examples/MemoryVFS.js' {
  import type { Base } from '@journeyapps/wa-sqlite/src/VFS.js';
  export class MemoryVFS extends Base {
    static create(name: string, module: unknown): Promise<MemoryVFS>;
  }
}
