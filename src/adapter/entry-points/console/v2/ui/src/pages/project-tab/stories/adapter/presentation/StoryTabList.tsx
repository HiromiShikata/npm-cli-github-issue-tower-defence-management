import type { CSSProperties } from 'react';
import { Badge } from '../../../../../shared/ui/Badge';
import type {
  StoryTabRow as StoryTabRowValue,
  StoryTabSummary as StoryTabSummaryValue,
} from '../../domain/storyTabRows';

type ColorTone = { dot: string; background: string; border: string };

const COLOR_TONES: Record<string, ColorTone> = {
  RED: {
    dot: '#f85149',
    background: 'rgba(248,81,73,0.1)',
    border: 'rgba(248,81,73,0.4)',
  },
  YELLOW: {
    dot: '#d29922',
    background: 'rgba(187,128,9,0.15)',
    border: 'rgba(187,128,9,0.4)',
  },
  BLUE: {
    dot: '#4493f8',
    background: 'rgba(56,139,253,0.1)',
    border: 'rgba(56,139,253,0.4)',
  },
  GREEN: {
    dot: '#3fb950',
    background: 'rgba(46,160,67,0.15)',
    border: 'rgba(46,160,67,0.4)',
  },
  ORANGE: {
    dot: '#db6d28',
    background: 'rgba(219,109,40,0.1)',
    border: 'rgba(219,109,40,0.4)',
  },
  PINK: {
    dot: '#db61a2',
    background: 'rgba(219,97,162,0.1)',
    border: 'rgba(219,97,162,0.4)',
  },
  PURPLE: {
    dot: '#a371f7',
    background: 'rgba(163,113,247,0.1)',
    border: 'rgba(163,113,247,0.4)',
  },
  GRAY: {
    dot: '#848d97',
    background: 'rgba(110,118,129,0.1)',
    border: 'rgba(110,118,129,0.4)',
  },
};

const toneOf = (color: string): ColorTone =>
  COLOR_TONES[color] ?? COLOR_TONES.GRAY;

const colorTagStyle = (color: string): CSSProperties => {
  const tone = toneOf(color);
  return {
    backgroundColor: tone.background,
    borderColor: tone.border,
    color: tone.dot,
  };
};

export const StoryTabSummary = ({
  summary,
}: {
  summary: StoryTabSummaryValue;
}) => (
  <div className="flex gap-6 text-[1.05rem] leading-[1.4] font-bold text-[#e6edf3]">
    <span>{`Stories ${summary.visibleStoryCount} / ${summary.totalStoryCount}`}</span>
    <span>{`Tasks ${summary.visibleTaskCount} / ${summary.totalTaskCount}`}</span>
  </div>
);

export const StoryTabRowView = ({
  row,
  isExpanded,
  onToggle,
}: {
  row: StoryTabRowValue;
  isExpanded: boolean;
  onToggle: () => void;
}) => (
  <li className="border-b border-[#30363d] py-2">
    <div className="flex items-center gap-2">
      <span
        className="inline-flex items-center gap-1.5 rounded border px-2 py-0.5 text-[0.8125rem] font-semibold"
        style={colorTagStyle(row.color)}
      >
        <span
          className="inline-block size-2 rounded-full"
          style={{ backgroundColor: toneOf(row.color).dot }}
        />
        {row.name}
      </span>
      <Badge>{String(row.badgeCount)}</Badge>
      <button
        type="button"
        aria-label={isExpanded ? 'Hide tasks' : 'Show tasks'}
        onClick={onToggle}
        className="ml-auto shrink-0 bg-transparent px-1 py-0.5 text-[0.625rem] leading-none text-[#8b949e] hover:text-[#e6edf3]"
      >
        {isExpanded ? '▾' : '▸'}
      </button>
    </div>
    {row.description !== '' && (
      <p className="mt-1 text-[0.8125rem] text-[#8b949e]">{row.description}</p>
    )}
    {isExpanded && (
      <ul className="mt-2 flex flex-col gap-1 pl-4">
        {row.items.map((item) => (
          <li
            key={item.projectItemId}
            className="text-[0.8125rem] text-[#e6edf3]"
          >
            {item.title}
          </li>
        ))}
      </ul>
    )}
  </li>
);

export const StoryTabList = ({
  rows,
  summary,
  expandedStoryIds,
  onToggleStory,
}: {
  rows: StoryTabRowValue[];
  summary: StoryTabSummaryValue;
  expandedStoryIds: string[];
  onToggleStory: (storyOptionId: string) => void;
}) => (
  <section className="flex flex-col gap-3 bg-[#0d1117] p-4">
    <StoryTabSummary summary={summary} />
    <ul className="flex flex-col">
      {rows.map((row) => (
        <StoryTabRowView
          key={row.storyOptionId}
          row={row}
          isExpanded={expandedStoryIds.includes(row.storyOptionId)}
          onToggle={() => onToggleStory(row.storyOptionId)}
        />
      ))}
    </ul>
  </section>
);
