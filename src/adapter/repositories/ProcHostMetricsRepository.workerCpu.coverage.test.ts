import {
  parseLogicalCpuCount,
  parseWorkerCpuUserUsec,
} from './ProcHostMetricsRepository';

describe('worker CPU proc metrics', () => {
  it.each([
    ['user_usec 12345\n', 12345],
    ['usage_usec 12345\n', null],
    ['user_usec not-an-integer\n', null],
    ['', null],
  ])('parses user_usec text %p', (text, expected) => {
    expect(parseWorkerCpuUserUsec(text)).toBe(expected);
  });

  it.each([
    ['logical_cpus 4\n', 4],
    ['logical_cpus 0\n', 0],
    ['cpu_count 4\n', null],
  ])('parses logical CPU text %p', (text, expected) => {
    expect(parseLogicalCpuCount(text)).toBe(expected);
  });
});
