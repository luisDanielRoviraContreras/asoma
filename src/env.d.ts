/// <reference types="vite/client" />

/** Imagen dentro de imagen con cualquier contenido. Solo en Chrome y Edge, y TypeScript aún no la trae. */
interface Window {
  documentPictureInPicture?: { requestWindow(size: { width: number; height: number }): Promise<Window> }
}

/* El hilo del sonido (`*.worklet.ts`), que TypeScript no trae */
declare class AudioWorkletProcessor {
  readonly port: MessagePort
}
declare function registerProcessor(name: string, processor: unknown): void
declare const sampleRate: number
declare const currentTime: number
