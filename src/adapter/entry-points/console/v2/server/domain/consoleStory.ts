export type ConsoleStory = {
  storyOptionId: string;
  name: string;
  color: string;
  description: string;
  order: number;
  openItemCount?: number;
  storyViewUrl?: string | null;
};
