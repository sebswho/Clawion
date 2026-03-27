declare module "bun:test" {
  export const describe: (name: string, fn: () => void) => void;
  export const test: ((name: string, fn: () => void | Promise<void>) => void) & {
    todo(name: string): void;
  };
  export const expect: any;
}

declare module "node:fs" {
  export function mkdirSync(path: string, options?: { recursive?: boolean }): void;
  export function mkdtempSync(prefix: string): string;
  export function readFileSync(path: string, encoding: string): string;
  export function rmSync(path: string, options?: { recursive?: boolean; force?: boolean }): void;
  export function existsSync(path: string): boolean;
  export function writeFileSync(path: string, data: string): void;
}

declare module "node:fs/promises" {
  export function appendFile(path: string, data: string, encoding?: string): Promise<void>;
  export function readFile(path: string, encoding: string): Promise<string>;
}

declare module "node:path" {
  export function dirname(path: string): string;
  export function join(...paths: string[]): string;
}

declare module "node:os" {
  export function homedir(): string;
  export function tmpdir(): string;
}

declare module "node:crypto" {
  export function createHash(algorithm: string): {
    update(data: string): {
      digest(encoding: "hex" | "base64"): string;
    };
    digest(encoding: "hex" | "base64"): string;
  };
}

interface ImportMeta {
  main?: boolean;
}

declare const Bun: {
  argv: string[];
  file(path: string): {
    exists(): Promise<boolean>;
    json(): Promise<unknown>;
  };
  write(path: string, data: string): Promise<number>;
  spawn(args: string[], options?: Record<string, unknown>): {
    stdout: ReadableStream<Uint8Array>;
    stderr: ReadableStream<Uint8Array>;
    exited: Promise<number>;
  };
  serve(options: {
    port: number;
    hostname?: string;
    fetch(request: Request, server?: BunServer): Response | Promise<Response>;
  }): BunServer;
};

declare module "bun:sqlite" {
  export class Database {
    constructor(filename?: string);
    exec(sql: string): void;
    query(sql: string): {
      run(...args: unknown[]): void;
      all(...args: unknown[]): unknown[];
      get(...args: unknown[]): unknown;
    };
  }
}

declare const process: {
  cwd(): string;
  env: Record<string, string | undefined>;
  exit(code?: number): never;
};
