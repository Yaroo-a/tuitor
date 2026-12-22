// The board runs in renderers with a strict CSP (`script-src 'self'`, no 'unsafe-eval'). Zod 4
// probes for JIT support with `Function('')` on its first object parse; under that CSP the
// probe is a (caught) eval violation on every start. Zod's jitless mode skips the probe and the
// generated code paths. Global zod config, set once by whichever host loads the board first.
import { config } from 'zod';

config({ jitless: true });

export {};
