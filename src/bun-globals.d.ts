interface BunServer {
  port: number;
  stop(closeActiveConnections?: boolean): void;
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
    fetch(request: Request): Response | Promise<Response>;
  }): BunServer;
};
