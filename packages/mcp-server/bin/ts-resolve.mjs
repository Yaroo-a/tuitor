// Lets plain Node (>= 22.18, type stripping) run the workspace TypeScript sources: their
// relative imports say `.js`, the files on disk are `.ts`. Load with `node --import`.
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      const fromTs = context.parentURL?.endsWith('.ts') === true;
      if (!fromTs || !specifier.startsWith('.') || !specifier.endsWith('.js')) throw error;
      return nextResolve(`${specifier.slice(0, -3)}.ts`, context);
    }
  },
});
