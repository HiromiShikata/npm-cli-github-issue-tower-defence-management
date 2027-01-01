declare module 'ws' {
  import type { IncomingMessage } from 'http';
  import type { Duplex } from 'stream';

  export interface WebSocket {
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
