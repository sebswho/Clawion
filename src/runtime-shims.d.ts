declare module "bun:test" {
  export const describe: (name: string, fn: () => void) => void;
  export const test: ((name: string, fn: () => void | Promise<void>) => void) & {
    todo(name: string): void;
  };
  export const expect: any;
}

declare module "node:fs" {
  export function mkdirSync(path: string, options?: { recursive?: boolean }): void;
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
}

interface ImportMeta {
  main?: boolean;
}

declare const Bun: {
  argv: string[];
  spawn(args: string[], options?: Record<string, unknown>): {
    stdout: ReadableStream<Uint8Array>;
    stderr: ReadableStream<Uint8Array>;
    exited: Promise<number>;
  };
  serve(options: {
    port: number;
    fetch(request: Request): Response | Promise<Response>;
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
  exit(code?: number): never;
};
