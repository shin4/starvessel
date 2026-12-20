import type { zh } from './zh';

/** Chinese is the source of truth: every other locale must match its shape exactly. */
export type Messages = typeof zh;
