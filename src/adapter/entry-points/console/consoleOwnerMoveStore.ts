import fs from 'fs';
import path from 'path';
import type { ConsoleTabName } from '../../../domain/usecases/console/GenerateConsoleListsUseCase';
import { isRecord } from './consoleTabNames';

const OWNER_MOVE_FILE_NAME = '.owner-moves.jsonl';
const OWNER_MOVE_RETENTION_MS = 24 * 60 * 60 * 1000;

export type ConsoleListTabName = ConsoleTabName | 'in-tmux-by-human';

export type ConsoleOwnerMove = {
  projectItemId: string;
  tabs: ConsoleListTabName[];
  movedAtMs: number;
};

const ownerMoveFilePath = (consoleDataOutputDir: string, pjcode: string) =>
  path.join(consoleDataOutputDir, pjcode, OWNER_MOVE_FILE_NAME);

const isConsoleOwnerMove = (value: unknown): value is ConsoleOwnerMove => {
  if (!isRecord(value)) return false;
  const record = value;
  return (
    typeof record.projectItemId === 'string' &&
    Array.isArray(record.tabs) &&
    record.tabs.every((tab) => typeof tab === 'string') &&
    typeof record.movedAtMs === 'number' &&
    Number.isFinite(record.movedAtMs)
  );
};

const writeMoves = (filePath: string, moves: ConsoleOwnerMove[]): void => {
  const temporaryPath = `${filePath}.tmp.${process.pid}`;
  fs.writeFileSync(
    temporaryPath,
    moves.map((move) => JSON.stringify(move)).join('\n'),
  );
  fs.renameSync(temporaryPath, filePath);
};

export const listConsoleOwnerMoves = (
  consoleDataOutputDir: string,
  pjcode: string,
): ConsoleOwnerMove[] => {
  const filePath = ownerMoveFilePath(consoleDataOutputDir, pjcode);
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    if (isRecord(error) && error.code === 'ENOENT') return [];
    console.error(`Failed to read console owner moves: ${filePath}`, error);
    return [];
  }
  const cutoffMs = Date.now() - OWNER_MOVE_RETENTION_MS;
  const moves: ConsoleOwnerMove[] = [];
  for (const line of raw.split('\n')) {
    if (line.trim() === '') continue;
    try {
      const parsed: unknown = JSON.parse(line);
      if (!isConsoleOwnerMove(parsed) || parsed.movedAtMs < cutoffMs) {
        if (!isConsoleOwnerMove(parsed)) {
          console.error(`Invalid console owner move record: ${filePath}`);
        }
        continue;
      }
      moves.push(parsed);
    } catch (error) {
      console.error(
        `Failed to parse console owner move record: ${filePath}`,
        error,
      );
    }
  }
  if (
    moves.length !== raw.split('\n').filter((line) => line.trim() !== '').length
  ) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    writeMoves(filePath, moves);
  }
  return moves;
};

export const appendConsoleOwnerMove = (
  consoleDataOutputDir: string,
  pjcode: string,
  move: ConsoleOwnerMove,
): void => {
  const filePath = ownerMoveFilePath(consoleDataOutputDir, pjcode);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const moves = listConsoleOwnerMoves(consoleDataOutputDir, pjcode);
  moves.push(move);
  writeMoves(filePath, moves);
};
