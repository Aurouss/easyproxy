#!/usr/bin/env node
import React from 'react';
import { render } from 'ink';
import { AppContext } from './data.js';
import { App } from './App.js';
import type { PageId } from './nav.js';

export interface RunTuiOptions {
  dataRoot?: string;
  endpoint?: string;
  secret?: string;
  page?: PageId;
}

export async function runTui(opts: RunTuiOptions = {}): Promise<void> {
  const ctx = await AppContext.create({ dataRoot: opts.dataRoot, endpoint: opts.endpoint, secret: opts.secret });
  const { waitUntilExit } = render(React.createElement(App, { ctx, initialPage: opts.page }));
  await waitUntilExit();
}

const isDirect = process.argv[1] && /tui[\\/]index\.(tsx|js)$/.test(process.argv[1]);
if (isDirect) {
  const args = process.argv.slice(2);
  const get = (flag: string): string | undefined => {
    const i = args.indexOf(flag);
    return i >= 0 ? args[i + 1] : undefined;
  };
  runTui({
    dataRoot: get('--home'),
    endpoint: get('--endpoint'),
    secret: get('--secret'),
    page: get('--page') as PageId | undefined,
  }).catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
