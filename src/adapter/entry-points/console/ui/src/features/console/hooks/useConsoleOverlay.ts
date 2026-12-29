import { useCallback, useEffect, useRef, useState } from 'react';
import {
  type OverlayCloseSuccess,
  overlayCloseSuccessRead,
  overlayEntryClosedAtUpdate,
  overlayEntryDeliveryStamp,
  overlayStorageKey,
  removeOverlayEntry,
  writeOverlayEntry,
} from '../logic/overlay';
import type {
  ConsoleOverlay,
  ConsoleOverlayEntry,
  ConsoleOverlayPatch,
  ConsoleTabName,
} from '../logic/types';

const isOverlayEntry = (value: unknown): value is ConsoleOverlayEntry =>
  value !== null &&
  typeof value === 'object' &&
  typeof (value as { ts?: unknown }).ts === 'number';

const readOverlay = (pjcode: string): ConsoleOverlay => {
  if (typeof localStorage === 'undefined') {
    return {};
  }
  const raw = localStorage.getItem(overlayStorageKey(pjcode));
  if (raw === null) {
    return {};
  }
  const parsed: unknown = JSON.parse(raw);
  if (parsed === null || typeof parsed !== 'object') {
    return {};
  }
  const overlay: ConsoleOverlay = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (isOverlayEntry(value)) {
      overlay[key] = value;
    }
  }
  return overlay;
};

const persistOverlay = (pjcode: string, overlay: ConsoleOverlay): void => {
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(overlayStorageKey(pjcode), JSON.stringify(overlay));
  }
};

type OverlayCloseSuccessListener = (success: OverlayCloseSuccess) => void;

const overlayCloseSuccessListeners = new Set<OverlayCloseSuccessListener>();
type OverlayDelivery = { pjcode: string; key: string };
type OverlayDeliveryListener = (delivery: OverlayDelivery) => void;
const overlayDeliveryListeners = new Set<OverlayDeliveryListener>();

const recordOverlayDelivery = (delivery: OverlayDelivery): void => {
  const current = readOverlay(delivery.pjcode);
  const next = overlayEntryDeliveryStamp(current, delivery.key, Date.now());
  if (next !== current) {
    persistOverlay(delivery.pjcode, next);
  }
  for (const listener of overlayDeliveryListeners) {
    listener(delivery);
  }
};

export const overlayActionDeliveredRecord = (
  request: Record<string, unknown>,
): void => {
  const { pjcode, projectItemId } = request;
  if (
    typeof pjcode !== 'string' ||
    pjcode === '' ||
    typeof projectItemId !== 'string' ||
    projectItemId === ''
  ) {
    return;
  }
  recordOverlayDelivery({ pjcode, key: projectItemId });
};

export const overlayCloseSuccessRecord = (
  request: Record<string, unknown>,
  response: unknown,
): void => {
  const success = overlayCloseSuccessRead(request, response);
  if (success === null) {
    return;
  }
  const current = readOverlay(success.pjcode);
  const next = overlayEntryClosedAtUpdate(
    current,
    success.key,
    success.closedAtMs,
  );
  const delivered = overlayEntryDeliveryStamp(
    next,
    success.key,
    Date.now(),
  );
  if (delivered !== current) {
    persistOverlay(success.pjcode, delivered);
  }
  for (const listener of overlayCloseSuccessListeners) {
    listener(success);
  }
};

export type ConsoleOverlayState = {
  overlay: ConsoleOverlay;
  patchOverlay: (
    key: string,
    patch: ConsoleOverlayPatch,
    mode: ConsoleTabName,
  ) => void;
  revertOverlayEntry: (key: string) => void;
};

type ConsoleOverlayByProject = {
  pjcode: string;
  overlay: ConsoleOverlay;
};

export const useConsoleOverlay = (pjcode: string): ConsoleOverlayState => {
  const currentPjcodeRef = useRef(pjcode);
  currentPjcodeRef.current = pjcode;
  const [stored, setStored] = useState<ConsoleOverlayByProject>(() => ({
    pjcode,
    overlay: readOverlay(pjcode),
  }));
  const overlay =
    stored.pjcode === pjcode ? stored.overlay : readOverlay(pjcode);

  useEffect(() => {
    setStored((current) =>
      current.pjcode === pjcode
        ? current
        : { pjcode, overlay: readOverlay(pjcode) },
    );
  }, [pjcode]);

  const updateOverlay = useCallback(
    (
      update: (current: ConsoleOverlay) => ConsoleOverlay,
      alwaysPersist: boolean,
    ) => {
      setStored((current) => {
        const base =
          current.pjcode === pjcode ? current.overlay : readOverlay(pjcode);
        const next = update(base);
        if (alwaysPersist || next !== base) {
          persistOverlay(pjcode, next);
        }
        if (currentPjcodeRef.current !== pjcode) {
          return current;
        }
        return { pjcode, overlay: next };
      });
    },
    [pjcode],
  );

  const patchOverlay = useCallback(
    (key: string, patch: ConsoleOverlayPatch, mode: ConsoleTabName) => {
      updateOverlay(
        (current) => writeOverlayEntry(current, key, patch, mode, Date.now()),
        true,
      );
    },
    [updateOverlay],
  );

  const revertOverlayEntry = useCallback(
    (key: string) => {
      updateOverlay((current) => removeOverlayEntry(current, key), true);
    },
    [updateOverlay],
  );

  useEffect(() => {
    const listener: OverlayCloseSuccessListener = (success) => {
      if (success.pjcode !== pjcode) {
        return;
      }
      updateOverlay(
        (current) =>
          overlayEntryDeliveryStamp(
            overlayEntryClosedAtUpdate(current, success.key, success.closedAtMs),
            success.key,
            Date.now(),
          ),
        false,
      );
    };
    overlayCloseSuccessListeners.add(listener);
    return () => {
      overlayCloseSuccessListeners.delete(listener);
    };
  }, [pjcode, updateOverlay]);

  useEffect(() => {
    const listener: OverlayDeliveryListener = (delivery) => {
      if (delivery.pjcode !== pjcode) {
        return;
      }
      updateOverlay(
        (current) =>
          overlayEntryDeliveryStamp(current, delivery.key, Date.now()),
        false,
      );
    };
    overlayDeliveryListeners.add(listener);
    return () => {
      overlayDeliveryListeners.delete(listener);
    };
  }, [pjcode, updateOverlay]);

  return {
    overlay,
    patchOverlay,
    revertOverlayEntry,
  };
};
