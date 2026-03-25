declare const Bun: {
  argv: string[];
  spawn(args: string[], options?: Record<string, unknown>): {
    stdout: ReadableStream<Uint8Array>;
    stderr: ReadableStream<Uint8Array>;
    exited: Promise<number>;
  };
};
