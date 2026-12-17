// Protocol constants used by the app, API and standalone push worker.
export const XWING_FORMAT = "hpke-xwing-v1";
export const XWING_PUBLIC_KEY_BYTES = 1216;
export const XWING_ENCAPSULATION_BYTES = 1120;
export const PQ_WRAPPED_KEY_BYTES = XWING_ENCAPSULATION_BYTES + 32 + 16;
export const PUSH_PADDED_BYTES = 1024;
