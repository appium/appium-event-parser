#!/usr/bin/env node

import {glob, readFile, stat} from 'node:fs/promises';
import path from 'node:path';
import {inspect, parseArgs} from 'node:util';

import {asyncmap} from 'asyncbox';

import {computeXcuitestStats} from './stats.js';
import {Timeline, type EventData} from './timeline.js';

const READ_CONCURRENCY = 10;
// globs skip dot-prefixed names unless the pattern starts with a dot
const JSON_GLOBS = ['*.json', '.*.json', '.json'];

interface CliOptions {
  input: string;
  lines: number;
  timeline?: boolean;
  stats?: boolean;
}

async function readJson(file: string): Promise<EventData> {
  // strip a leading BOM, as require() did
  return JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
}

async function run({input, lines, timeline: showTimeline, stats: showStats}: CliOptions): Promise<void> {
  const data: EventData[] = [];
  if ((await stat(input)).isDirectory()) {
    const files: string[] = [];
    for await (const file of glob(JSON_GLOBS, {cwd: input})) {
      if ((await stat(path.resolve(input, file))).isFile()) {
        files.push(file);
      }
    }
    // asyncmap keeps the input order
    data.push(
      ...(await asyncmap(files.sort(), (file) => readJson(path.resolve(input, file)), {concurrency: READ_CONCURRENCY})),
    );
  } else {
    data.push(await readJson(path.resolve(input)));
  }
  if (!data.length) {
    throw new Error(`No .json files found in ${input}`);
  }
  if (showTimeline) {
    if (data.length > 1) {
      throw new Error('timeline can only have one json file');
    }
    Timeline.fromData(data[0].events || data[0]).print(lines);
    return;
  }
  if (showStats) {
    const [, avgs, stdevs] = computeXcuitestStats(data);
    process.stdout.write(`${inspect({avgs, stdevs})}\n`);
    return;
  }
  throw new Error('Use -t to print a timeline or -s to print stats');
}

const USAGE = `Usage: appium-event-parser -i <path> (-t | -s) [-l <number>]

Parse Appium event timings

Options:
  -i, --input <path>    path to an input .json file or a directory of them (required)
  -l, --lines <number>  number of timeline lines (default: 50)
  -t, --timeline        print a timeline of the events
  -s, --stats           print XCUITest stats
  -h, --help            display help
`;

class UsageError extends Error {}

/** Returns null if help was requested. */
function parseCliArgs(): CliOptions | null {
  let values;
  try {
    ({values} = parseArgs({
      options: {
        input: {type: 'string', short: 'i'},
        lines: {type: 'string', short: 'l', default: '50'},
        timeline: {type: 'boolean', short: 't'},
        stats: {type: 'boolean', short: 's'},
        help: {type: 'boolean', short: 'h'},
      },
    }));
  } catch (err) {
    throw new UsageError((err as Error).message);
  }
  if (values.help) {
    process.stdout.write(USAGE);
    return null;
  }
  if (!values.input) {
    throw new UsageError("required option '-i, --input <path>' not specified");
  }
  if (!/^\d+$/.test(values.lines) || !Number(values.lines)) {
    throw new UsageError(`option '-l, --lines <number>' must be a positive integer, got '${values.lines}'`);
  }
  return {...values, input: values.input, lines: Number(values.lines)};
}

try {
  const options = parseCliArgs();
  if (options) {
    await run(options);
  }
} catch (err) {
  process.stderr.write(`${(err as Error).message}\n`);
  if (err instanceof UsageError) {
    process.stderr.write(`\n${USAGE}`);
  }
  process.exitCode = 1;
}
