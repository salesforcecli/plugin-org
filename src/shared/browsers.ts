/*
 * Copyright 2026, Salesforce, Inc.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { apps } from 'open';
import { Messages, SfError } from '@salesforce/core';

Messages.importMessagesDirectoryFromMetaUrl(import.meta.url);
const messages = Messages.loadMessages('@salesforce/plugin-org', 'config');

/**
 * Browsers that can be passed to `--browser` and set in the `org-browser` config variable.
 * These are the browsers the "open" package knows how to locate on macOS, Windows, and Linux.
 */
export const BROWSERS = ['chrome', 'edge', 'firefox', 'brave', 'safari'] as const;

export type Browser = (typeof BROWSERS)[number];

export const isSupportedBrowser = (value: unknown): value is Browser =>
  typeof value === 'string' && (BROWSERS as readonly string[]).includes(value);

/**
 * Resolves the application name or names that the "open" package uses to launch a browser on this platform.
 *
 * "open" resolves these lazily and throws a bare "<platform> is not supported" when a browser can't exist on the
 * current OS (for example, Safari outside macOS), so wrap that in a clearer error.
 */
export const getBrowserApp = (browser: Browser): string | readonly string[] => {
  try {
    // the "open" typings don't list "safari", but it's present at runtime on macOS
    return (apps as Record<string, string | readonly string[]>)[browser];
  } catch (e) {
    throw new SfError(
      messages.getMessage('error.browserNotSupportedOnPlatform', [browser, process.platform]),
      'BrowserNotSupported',
      [],
      1,
      e instanceof Error ? e : undefined
    );
  }
};
