declare module 'ws' {
  import type { ClientRequest, IncomingMessage } from 'http';
  import type { Duplex } from 'stream';

  export class WebSocket {
    constructor(
      url: string,
      options: {
        rejectUnauthorized?: boolean;
        ca?: string | Buffer;
        headers: Record<string, string>;
      },
    );
    on(
      event: 'unexpected-response',
      listener: (request: ClientRequest, response: IncomingMessage) => void,
    ): this;
    on(event: 'open', listener: () => void): this;
    on(event: 'message', listener: (data: Buffer) => void): this;
    readonly OPEN: number;
    readonly readyState: number;
    on(event: 'error', listener: (error: Error) => void): this;
    once(
      event: 'message',
      listener: (data: Buffer, isBinary: boolean) => void,
    ): this;
    send(data: string): void;
    close(code?: number): void;
  }

  export class WebSocketServer {
    constructor(options: { noServer: boolean; maxPayload: number });
    handleUpgrade(
      request: IncomingMessage,
      socket: Duplex,
      head: Buffer,
      callback: (socket: WebSocket) => void,
    ): void;
  }
}
