/* worker.js — Web Worker ของโหมด Indoor (คำนวณแยกจากหน้าจอ) */
import { createIndoorEngine } from './engine.js';

const engine = createIndoorEngine((msg, transfer) => self.postMessage(msg, transfer || []));
self.onmessage = (e) => engine.handle(e.data);
