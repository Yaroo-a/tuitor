export interface DocumentLimits {
  /** Size of the source file on disk. */
  maxFileBytes: number;
  /** PDF pages or presentation slides. */
  maxPages: number;
  /** Total size of all unpacked parts of a presentation (zip-bomb guard). */
  maxUnpackedBytes: number;
  maxZipEntries: number;
  /** Total characters of extracted text. */
  maxTextChars: number;
  /** Time budget for PDF text extraction. */
  timeoutMs: number;
  /** Time budget for one LibreOffice conversion. */
  convertTimeoutMs: number;
  /** JS heap limit of the PDF worker thread. */
  workerHeapMb: number;
  /**
   * How much the process may grow while a PDF is read. Decoded streams live outside the heap, so
   * this is watched by sampling: a soft limit that the peak can overshoot.
   */
  maxMemoryMb: number;
}

export const DEFAULT_LIMITS: Readonly<DocumentLimits> = {
  maxFileBytes: 200 * 1024 * 1024,
  maxPages: 2000,
  maxUnpackedBytes: 512 * 1024 * 1024,
  maxZipEntries: 10_000,
  maxTextChars: 10_000_000,
  timeoutMs: 120_000,
  convertTimeoutMs: 180_000,
  workerHeapMb: 1024,
  maxMemoryMb: 1024,
};

/** A program and the arguments that precede ours. Never interpreted by a shell. */
export interface Command {
  command: string;
  args?: readonly string[];
}

export interface ProcessDocumentOptions {
  /**
   * LibreOffice from the app config: a path to `soffice`, or a command. `undefined` looks it up
   * in `PATH`; `null` disables conversion.
   */
  libreOffice?: string | Command | null | undefined;
  /** Where to keep the PDF converted from a presentation. Written only on a successful conversion. */
  pdfOutputPath?: string | undefined;
  /** Parent of the temporary directory (default: the OS one). */
  tmpRoot?: string | undefined;
  /** Root of the installed `pdfjs-dist` package, for bundled apps that cannot resolve it. */
  pdfjsRoot?: string | undefined;
  signal?: AbortSignal | undefined;
  limits?: Partial<DocumentLimits> | undefined;
}

export type WarningCode =
  /** No page has any text (e.g. a scan): the file must not count as processed. */
  | 'no_text'
  /** Some pages have no text. */
  | 'pages_without_text'
  /** Some pages could not be parsed. */
  | 'pages_failed'
  /** Text used glyphs with no Unicode mapping; they were dropped. */
  | 'unreadable_glyphs'
  /** Install LibreOffice to get rendered slides; only the slide text was read. */
  | 'libreoffice_missing'
  | 'libreoffice_failed'
  | 'libreoffice_timeout'
  /** Linked (not embedded) content was cut off before conversion. */
  | 'external_links_removed'
  | 'macros_ignored'
  /** Hidden slides are not part of the pages (LibreOffice does not export them either). */
  | 'hidden_slides_skipped';

export interface DocumentWarning {
  code: WarningCode;
  message: string;
  /** Affected 1-based page numbers, when the warning is about pages. */
  pages?: number[];
}

export interface DocumentPage {
  /** 1-based. */
  number: number;
  /** NFC, `\n`-separated. */
  text: string;
  hasText: boolean;
}

export interface ProcessedDocument {
  format: 'pdf' | 'pptx';
  /** `no_text`: nothing searchable was found, do not mark the file as processed. */
  status: 'ok' | 'no_text';
  /** Where the text came from. */
  source: 'pdf' | 'libreoffice' | 'slides-xml';
  pages: DocumentPage[];
  warnings: DocumentWarning[];
  /** Set when `pdfOutputPath` was requested and written. */
  pdfPath?: string;
}
