import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

afterEach(cleanup);

// jsdom has no layout: the virtualised grid's scroll calls have nothing to do.
window.scrollTo = () => undefined;
