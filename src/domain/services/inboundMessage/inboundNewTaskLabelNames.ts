import type { InboundIngestProjectConfig } from '../../entities/inboundMessage/InboundIngestConfig';

export const newTaskLabelNamesOf = (input: {
  title: string;
  project: InboundIngestProjectConfig;
}): string[] => {
  const labelNames = [...input.project.newTaskLabelNames];
  for (const rule of input.project.newTaskLabelRules) {
    if (!rule.titleIncludesAny.some((phrase) => input.title.includes(phrase))) {
      continue;
    }
    labelNames.push(...rule.labelNames);
  }
  return [...new Set(labelNames)];
};
