interface BunServer {
  port: number;
  stop(closeActiveConnections?: boolean): void;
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
