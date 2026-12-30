const fs = require('node:fs');
const path = require('node:path');

class MeasureReporter {
  steps = new WeakMap();

  onStepEnd(test, result, step) {
    if (step.category !== 'expect') return;
    const list = this.steps.get(result) ?? [];
    list.push({
      title: step.title,
      line: step.location?.line,
      ms: step.duration,
      failed: Boolean(step.error),
    });
    this.steps.set(result, list);
  }

  onTestEnd(test, result) {
    const record = {
      role: process.env.MEASURE_ROLE,
      side: process.env.MEASURE_SIDE,
      shard: Number(process.env.MEASURE_SHARD),
      block: Number(process.env.MEASURE_BLOCK),
      file: path.basename(test.location.file),
      line: test.location.line,
      title: test.title,
      status: result.status,
      ms: result.duration,
      start: result.startTime.toISOString(),
      steps: this.steps.get(result) ?? [],
      errorLine: result.error?.location?.line,
      error: result.error?.message?.slice(0, 800),
    };
    fs.appendFileSync(process.env.MEASURE_OUT, `${JSON.stringify(record)}\n`);
  }
}

module.exports = MeasureReporter;
