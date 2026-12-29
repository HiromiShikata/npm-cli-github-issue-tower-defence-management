import type { Meta, StoryObj } from '@storybook/react-vite';
import { ProjectItemChangedFileDiff } from './ProjectItemChangedFileDiff';

const meta = {
  title: 'Console V2/ProjectItemChangedFileDiff',
  component: ProjectItemChangedFileDiff,
} satisfies Meta<typeof ProjectItemChangedFileDiff>;
export default meta;

export const WithPendingComment: StoryObj<typeof meta> = {
  args: {
    path: 'src/fictional/example.ts',
    patch: [
      '@@ -2,2 +2,3 @@ first fictional hunk',
      ' const value = 1;',
      '-return value;',
      '+return value + 1;',
      '@@ -12,2 +13,2 @@ second fictional hunk',
      '-export default value;',
      '+export default value + 1;',
    ].join('\n'),
    pendingReviewComments: [
      {
        operationId: 'fictional-operation',
        line: 3,
        side: 'RIGHT',
        body: 'Please keep this example focused.',
      },
    ],
    onAddReviewComment: async () => undefined,
  },
};
