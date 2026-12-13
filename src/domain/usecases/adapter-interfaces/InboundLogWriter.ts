export interface InboundLogWriter {
  write(line: string): void;
}
