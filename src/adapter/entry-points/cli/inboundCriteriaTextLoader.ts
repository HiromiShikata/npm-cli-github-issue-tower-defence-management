import { INBOUND_TRIAGE_CRITERIA_MAX_BYTES } from '../../../domain/services/inboundMessage/inboundTriage';

export const createInboundCriteriaTextLoader = (input: {
  projectCode: string;
  criteriaFilePath: string;
  initialText: string;
  readCriteriaFile: (criteriaFilePath: string) => string;
  logError: (message: string) => void;
}): (() => string) => {
  let lastSuccessfullyLoadedText = input.initialText;

  return (): string => {
    let criteriaText: string;
    try {
      criteriaText = input.readCriteriaFile(input.criteriaFilePath);
    } catch (error) {
      input.logError(
        `Failed to reload inbound triage criteria for project ${input.projectCode} at ${input.criteriaFilePath}: read error (${error instanceof Error ? error.message : String(error)})`,
      );
      return lastSuccessfullyLoadedText;
    }
    if (criteriaText.length === 0) {
      input.logError(
        `Failed to reload inbound triage criteria for project ${input.projectCode} at ${input.criteriaFilePath}: empty text`,
      );
      return lastSuccessfullyLoadedText;
    }
    if (
      Buffer.byteLength(criteriaText, 'utf8') >
      INBOUND_TRIAGE_CRITERIA_MAX_BYTES
    ) {
      input.logError(
        `Failed to reload inbound triage criteria for project ${input.projectCode} at ${input.criteriaFilePath}: byte limit exceeded`,
      );
      return lastSuccessfullyLoadedText;
    }
    lastSuccessfullyLoadedText = criteriaText;
    return lastSuccessfullyLoadedText;
  };
};
