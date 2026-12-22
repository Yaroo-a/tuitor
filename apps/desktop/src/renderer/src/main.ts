// Renderer entry. The React app lives in @tutor/ui (the renderer has no React of its own);
// there is no Vite React plugin, so dev adds no inline preamble and the CSP needs no
// 'unsafe-inline' for scripts.
import { mountApp } from '@tutor/ui/app';

const root = document.getElementById('app');
if (!root) throw new Error('#app container is missing in index.html');
mountApp(root);
