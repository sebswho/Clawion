interface BunServer {
  port: number;
  stop(closeActiveConnections?: boolean): void;
  requestIP?(request: Request): {
    address: string;
    port: number;
    family: "IPv4" | "IPv6";
  } | null;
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
