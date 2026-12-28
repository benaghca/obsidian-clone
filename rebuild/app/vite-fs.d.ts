// The app tsconfig has no Node types. The Vite allow list only needs this.
declare module "node:fs" {
  export function realpathSync(path: string): string;
  export function readFileSync(path: string): Uint8Array;
}
