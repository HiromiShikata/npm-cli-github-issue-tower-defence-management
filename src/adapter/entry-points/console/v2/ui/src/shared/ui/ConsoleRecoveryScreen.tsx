import type { ReactElement } from 'react';

export type ConsoleRecoveryScreenProps = {
  onOpenV1: () => void;
  onReload: () => void;
};

export const ConsoleRecoveryScreen = ({
  onOpenV1,
  onReload,
}: ConsoleRecoveryScreenProps): ReactElement => (
  <section
    role="alert"
    className="flex min-h-screen flex-col items-center justify-center gap-6 bg-[#0d1117] p-6 text-center text-[#e6edf3]"
  >
    <h1 className="m-0 text-xl font-semibold">
      TDPM Console V2 could not be shown
    </h1>
    <div className="flex max-w-full flex-wrap justify-center gap-3">
      <button
        type="button"
        className="rounded bg-[#2f81f7] px-3 py-2 text-sm font-medium text-white hover:bg-[#388bfd]"
        onClick={onOpenV1}
      >
        Open V1
      </button>
      <button
        type="button"
        className="rounded bg-[#2f81f7] px-3 py-2 text-sm font-medium text-white hover:bg-[#388bfd]"
        onClick={onReload}
      >
        Reload
      </button>
    </div>
  </section>
);
