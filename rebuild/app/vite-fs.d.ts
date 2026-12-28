// The app tsconfig has no Node types. Built-ins used by the dev font handler.
declare module "node:fs" {
  export function realpathSync(path: string): string;
  export function readFileSync(path: string): Uint8Array;
}
declare module "node:url" {
  export function fileURLToPath(url: URL): string;
}
