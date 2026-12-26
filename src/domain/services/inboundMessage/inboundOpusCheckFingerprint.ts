export const inboundOpusCheckFingerprintSourceOf = (input: {
  gateModel: string | null;
  gateSystemPrompt: string | null;
  gateUserPromptTemplate: string;
  rulesText: string;
}): string =>
  JSON.stringify({
    gateModel: input.gateModel,
    gateSystemPrompt: input.gateSystemPrompt,
    gateUserPromptTemplate: input.gateUserPromptTemplate,
    rulesText: input.rulesText,
  });
