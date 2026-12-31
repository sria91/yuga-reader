import { createContext, useContext } from 'react';

export interface OpenLibrary {
  /** Opens the library again from the folder: after another folder is chosen. */
  reopen(): Promise<void>;
  /** Changes can't be saved to the folder: they last until the app closes. */
  readOnly: boolean;
}

export const OpenLibraryContext = createContext<OpenLibrary | null>(null);

/** The gate's, inside it; null where there is none (screens tested on their own). */
export const useOpenLibrary = () => useContext(OpenLibraryContext);
