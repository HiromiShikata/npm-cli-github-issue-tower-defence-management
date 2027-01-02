import { Button } from '../../../../shared/ui/Button';
import {
  Dialog,
  DialogClose,
  DialogCloseButton,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '../../../../shared/ui/dialog';
import type { RejectedOperationListEntry } from '../../../../usecase/rejectedOperationListRead';

export type RejectedOperationListDialogProps = {
  open: boolean;
  entries: RejectedOperationListEntry[];
  failure: string | null;
  now: Date;
  onOpenChange: (open: boolean) => void;
  onResend: (operationId: string) => void;
  onDiscard: (operationId: string) => void;
};

const relativeFailureTime = (failedAt: Date | null, now: Date) => {
  if (failedAt === null) return 'Unknown time';
  const elapsedSeconds = Math.max(
    0,
    Math.floor((now.getTime() - failedAt.getTime()) / 1000),
  );
  if (elapsedSeconds < 60) return `${elapsedSeconds} sec ago`;
  const elapsedMinutes = Math.floor(elapsedSeconds / 60);
  if (elapsedMinutes < 60) return `${elapsedMinutes} min ago`;
  const elapsedHours = Math.floor(elapsedMinutes / 60);
  if (elapsedHours < 24) return `${elapsedHours} hr ago`;
  return `${Math.floor(elapsedHours / 24)} day ago`;
};

const reasonText = (reason: string | null): string =>
  reason === 'serverValueChanged'
    ? 'Server value changed on GitHub'
    : (reason ?? 'No reason provided');

export const RejectedOperationListDialog = ({
  open,
  entries,
  failure,
  now,
  onOpenChange,
  onResend,
  onDiscard,
}: RejectedOperationListDialogProps) => (
  <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent aria-describedby={undefined}>
      <DialogHeader>
        <DialogTitle>Rejected operations ({entries.length})</DialogTitle>
        <DialogClose asChild>
          <DialogCloseButton aria-label="Close rejected operations">
            Close
          </DialogCloseButton>
        </DialogClose>
      </DialogHeader>
      {failure === null ? null : (
        <p role="alert" className="mt-4 text-sm text-[#f85149]">
          {failure}
        </p>
      )}
      <div className="mt-5 space-y-3">
        {entries.map((entry) => (
          <article
            key={entry.operationId}
            className="rounded border border-[#30363d] p-4"
          >
            <p className="text-sm font-bold">{entry.targetLabel}</p>
            <p className="mt-2 font-bold">{entry.kind}</p>
            <p className="mt-1 text-sm text-[#8b949e]">
              {reasonText(entry.reason)}
            </p>
            <div className="mt-4 flex items-end justify-between gap-3">
              <time
                className="text-xs text-[#8b949e]"
                dateTime={entry.failedAt?.toISOString()}
              >
                {relativeFailureTime(entry.failedAt, now)}
              </time>
              <div className="flex gap-2">
                <Button
                  type="button"
                  className="bg-[#238636] hover:bg-[#2ea043]"
                  onClick={() => onResend(entry.operationId)}
                >
                  Resend
                </Button>
                <Button
                  type="button"
                  className="bg-[#30363d] text-[#e6edf3] hover:bg-[#484f58]"
                  onClick={() => onDiscard(entry.operationId)}
                >
                  Discard
                </Button>
              </div>
            </div>
          </article>
        ))}
      </div>
    </DialogContent>
  </Dialog>
);
