// Side-effect stylesheet imports (bundled by Vite in the host app).
declare module '*.css';
/** `?inline`: the file as a data URL. */
declare module '*.woff2?inline' {
  const url: string;
  export default url;
}
