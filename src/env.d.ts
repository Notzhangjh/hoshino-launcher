/// <reference types="vite/client" />

interface Window {
  launcher?: {
    isElectron: true;
    platform: string;
    versions: { electron: string; chrome: string; node: string };
    minimize: () => void;
    maximize: () => void;
    close: () => void;
    quit: () => void;
  };
}
