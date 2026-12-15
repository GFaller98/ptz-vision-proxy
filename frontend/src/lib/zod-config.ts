import { z } from 'zod';

// The CSP forbids eval. Without this, zod probes `new Function` once and the browser logs a CSP violation.
z.config({ jitless: true });
