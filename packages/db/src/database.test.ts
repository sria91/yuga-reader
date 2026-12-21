import { createMemoryDatabase, describeDatabaseContract } from './testing.ts';

describeDatabaseContract('node:sqlite (test double)', createMemoryDatabase);
