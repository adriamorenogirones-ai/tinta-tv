/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** URL pública de la app (para el QR de traspaso). Opcional. */
  readonly VITE_PUBLIC_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
