import { useParams } from '@tanstack/react-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { dexieOpenLocalStore } from '../../adapter/repository/dexieLocalStore';
import { createHttpServerProjectItemDetailGateway } from '../../adapter/repository/httpServerProjectItemDetailGateway';
import { foldComments } from '../../domain/CommentFold';
import {
  CONSOLE_COMMENT_FOLD_SETTINGS_STORAGE_KEY,
  parseConsoleCommentFoldSettings,
} from '../../domain/ConsoleDeviceSettings';
import type { ProjectItemAction } from '../../domain/ProjectItemAction';
import { buildProjectItemActionChanges } from '../../domain/ProjectItemAction';
import { Button } from '../../shared/ui/Button';
import { pendingOperationCreate } from '../../usecase/pendingOperationCreate';
import { projectItemDetailSync } from '../../usecase/projectItemDetailSync';
import type { ScreenItemDetail } from '../../usecase/screenData';
import { screenItemDetailLoad } from '../../usecase/screenItemDetailLoad';

const TOKEN_KEY = 'tdpm-console-v2-token';
const readToken = () => {
  const token = new URLSearchParams(window.location.search).get('k');
  if (token !== null) window.localStorage.setItem(TOKEN_KEY, token);
  return token ?? window.localStorage.getItem(TOKEN_KEY) ?? '';
};
const currentScreenUrl = () =>
  `${window.location.pathname}${window.location.search}`;

export const ProjectItemDetailPage = () => {
  const { pjcode = '', projectItemId = '' } = useParams({ strict: false }) as {
    pjcode?: string;
    projectItemId?: string;
  };
  const [screen, setScreen] = useState<ScreenItemDetail | null>(null);
  const [store, setStore] = useState<Awaited<
    ReturnType<typeof dexieOpenLocalStore>
  > | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [comment, setComment] = useState('');
  const [feedback, setFeedback] = useState('');
  const [itemStatus, setItemStatus] = useState<string | null>(null);
  const hasRenderedStoredDetail = useRef(false);
  const foldSettings = useMemo(
    () =>
      parseConsoleCommentFoldSettings(
        window.localStorage.getItem(CONSOLE_COMMENT_FOLD_SETTINGS_STORAGE_KEY),
      ).settings,
    [],
  );

  useEffect(() => {
    let active = true;
    void dexieOpenLocalStore().then(async (opened) => {
      if (!active) {
        opened.close();
        return;
      }
      setStore(opened);
      const items =
        await opened.repositories.projectItemRepository.listByProject(pjcode);
      setItemStatus(
        items.find((item) => item.projectItemId === projectItemId)?.status ??
          null,
      );
      const initial = await screenItemDetailLoad(opened.repositories)(
        projectItemId,
      );
      if (active && (initial.detail !== null || initial.comments.length > 0))
        setScreen(initial);
      hasRenderedStoredDetail.current = true;
      void projectItemDetailSync(
        createHttpServerProjectItemDetailGateway(fetch, readToken()),
        opened.repositories,
      )(pjcode, projectItemId).then(async () => {
        const updated = await screenItemDetailLoad(opened.repositories)(
          projectItemId,
        );
        if (
          active &&
          !hasRenderedStoredDetail.current &&
          (updated.detail !== null || updated.comments.length > 0)
        )
          setScreen(updated);
        hasRenderedStoredDetail.current = true;
      });
    });
    return () => {
      active = false;
    };
  }, [pjcode, projectItemId]);

  const submit = async (action: ProjectItemAction) => {
    if (!store) return;
    const items =
      await store.repositories.projectItemRepository.listByProject(pjcode);
    const item = items.find((entry) => entry.projectItemId === projectItemId);
    if (!item) return;
    const changes = buildProjectItemActionChanges(action, item, new Date());
    for (const change of changes) {
      const result = await pendingOperationCreate({
        localStore: store.repositories,
        clock: { now: () => new Date() },
      })({
        pjcode,
        screenUrl: currentScreenUrl(),
        itemDetailProjectItemId: projectItemId,
        draft: {
          operationId: crypto.randomUUID(),
          kind: change.kind,
          projectItemId,
          value: 'value' in change ? change.value : change.change,
        } as never,
      });
      if (result.kind === 'created') {
        setScreen(result.screen.itemDetail ?? null);
        setFeedback(reflection(action));
      }
    }
  };
  if (screen === null || screen.detail === null)
    return <div role="status">Loading project item detail</div>;
  const detail = screen.detail;
  const folded = foldComments(screen.comments, foldSettings);
  const comments =
    expanded || !folded.isFolded
      ? [
          ...folded.oldestComments,
          ...folded.foldedComments,
          ...folded.latestComments,
        ]
      : [...folded.oldestComments, ...folded.latestComments];
  const buttons: [string, ProjectItemAction][] = [
    ['+1h', { type: 'Snooze', preset: '+1h' }],
    ['+3h', { type: 'Snooze', preset: '+3h' }],
    ['+6h', { type: 'Snooze', preset: '+6h' }],
    ['+1d', { type: 'Snooze', preset: '+1d' }],
    ['+2d', { type: 'Snooze', preset: '+2d' }],
    ['+3d', { type: 'Snooze', preset: '+3d' }],
    ['+5d', { type: 'Snooze', preset: '+5d' }],
    ['+1w', { type: 'Snooze', preset: '+1w' }],
    ['+1mo', { type: 'Snooze', preset: '+1mo' }],
    ['Awaiting Workspace', { type: 'OkAndAwaitingWorkspace' }],
    ['In Tmux by human', { type: 'SetInTmuxByHuman' }],
    ['Todo by human', { type: 'SetStatus', statusName: 'Todo by human' }],
    ['Close as not planned', { type: 'CloseNotPlanned' }],
    ['Close', { type: 'Close' }],
  ];
  return (
    <article className="mx-auto max-w-5xl pb-48">
      <header className="mb-4 rounded border border-[#30363d] bg-[#161b22] p-4">
        <h1 className="text-xl font-semibold">
          {detail.title ?? 'Project item detail'}
        </h1>
        {detail.labels?.map((label) => (
          <span
            className="mr-2 inline-block rounded bg-[#30363d] px-2 py-1 text-sm"
            key={label}
          >
            {label}
          </span>
        ))}
        <div className="mt-2 text-[#8b949e]">
          {itemStatus ?? detail.state ?? 'open'}
        </div>
      </header>
      <section className="mb-4 rounded border border-[#30363d] bg-[#161b22] p-4">
        <h2 className="mb-2 text-lg font-semibold">Description</h2>
        <p className="whitespace-pre-wrap">{detail.body}</p>
      </section>
      {detail.pullRequest?.files.length ? (
        <section className="mb-4 rounded border border-[#30363d] bg-[#161b22] p-4">
          <h2 className="mb-2 text-lg font-semibold">Changed files</h2>
          {detail.pullRequest.files.map((file) => (
            <div key={file.path} className="py-2">
              {file.path}
            </div>
          ))}
        </section>
      ) : null}
      {detail.pullRequest?.commits.length ? (
        <section className="mb-4 rounded border border-[#30363d] bg-[#161b22] p-4">
          <h2 className="mb-2 text-lg font-semibold">Commits</h2>
          {detail.pullRequest.commits.map((commit) => (
            <div key={commit.sha} className="py-2">
              {commit.message}
            </div>
          ))}
        </section>
      ) : null}
      <section className="rounded border border-[#30363d] bg-[#161b22] p-4">
        <h2 className="mb-2 text-lg font-semibold">Comments</h2>
        {comments.map((entry) => (
          <article
            key={entry.commentId}
            className="mb-3 rounded bg-[#21262d] p-3"
          >
            <strong>{entry.author}</strong>
            <p className="whitespace-pre-wrap">{entry.body}</p>
          </article>
        ))}
        {folded.isFolded ? (
          <Button
            variant="ghost"
            onClick={() => setExpanded((value) => !value)}
          >
            {expanded ? 'Hide comments' : 'Show more comments'}
          </Button>
        ) : null}
      </section>
      <div className="fixed inset-x-0 bottom-0 z-10 border-t border-[#30363d] bg-[#161b22] p-3">
        <div className="mx-auto flex max-w-5xl flex-wrap gap-2">
          {buttons.map(([label, action]) => (
            <Button key={label} onClick={() => void submit(action)}>
              {label}
            </Button>
          ))}
          <label className="sr-only" htmlFor="item-comment">
            Comment
          </label>
          <textarea
            id="item-comment"
            aria-label="Comment"
            value={comment}
            onChange={(event) => setComment(event.target.value)}
          />
          <Button
            onClick={() => {
              void submit({ type: 'Comment', body: comment });
              setComment('');
            }}
          >
            Comment
          </Button>
          {feedback ? (
            <span role="status" className="basis-full">
              {feedback}
            </span>
          ) : null}
        </div>
      </div>
    </article>
  );
};

const reflection = (action: ProjectItemAction) => {
  if (action.type === 'Snooze')
    return `Next Action ${action.preset.includes('h') ? 'Hour' : 'Date'} ${action.preset}`;
  if (action.type === 'OkAndAwaitingWorkspace')
    return 'Status → Awaiting Workspace';
  if (action.type === 'SetInTmuxByHuman') return 'Added to In Tmux by human';
  if (action.type === 'SetStatus') return `Status → ${action.statusName}`;
  if (action.type === 'CloseNotPlanned') return 'Closed as not planned';
  if (action.type === 'Close') return 'Closed';
  return action.type === 'Comment' ? action.body : action.type;
};
