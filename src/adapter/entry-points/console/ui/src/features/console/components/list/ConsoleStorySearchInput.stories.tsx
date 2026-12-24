import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { ConsoleStorySearchInput } from './ConsoleStorySearchInput';

const meta: Meta<typeof ConsoleStorySearchInput> = {
  title: 'Console/ConsoleStorySearchInput',
  component: ConsoleStorySearchInput,
};

export default meta;

type Story = StoryObj<typeof ConsoleStorySearchInput>;

export const SearchWithJapaneseQuery: Story = {
  render: () => {
    const [query, setQuery] = useState('運用手順の確認');
    return <ConsoleStorySearchInput value={query} onChange={setQuery} />;
  },
};
