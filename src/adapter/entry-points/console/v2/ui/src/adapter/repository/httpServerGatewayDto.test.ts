import { describe, expect, it } from 'vitest';
import { httpServerProjectDtoSchema } from './httpServerGatewayDto';

const projectDto = {
  pjcode: 'UMINO-1',
  name: 'Project',
  githubProjectUrl: 'https://github.com/example/project',
};

describe('httpServerProjectDtoSchema', () => {
  it.each([
    {
      name: 'keeps the nameWithOwner of a project that carries one',
      dto: { ...projectDto, nameWithOwner: 'example/acme' },
      expected: { ...projectDto, nameWithOwner: 'example/acme' },
    },
    {
      name: 'parses a project without nameWithOwner',
      dto: projectDto,
      expected: projectDto,
    },
  ])('$name', ({ dto, expected }) => {
    expect(httpServerProjectDtoSchema.parse(dto)).toStrictEqual(expected);
  });
});
