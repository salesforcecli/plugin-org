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

import { Config, ConfigAggregator, Messages } from '@salesforce/core';
import customConfigMeta, { ConfigVars } from '../configMeta.js';
import { BROWSERS, type Browser, isSupportedBrowser } from './browsers.js';

Messages.importMessagesDirectoryFromMetaUrl(import.meta.url);
const messages = Messages.loadMessages('@salesforce/plugin-org', 'config');

/**
 * Returns the browser configured with the `org-browser` config variable, or undefined if it isn't set.
 *
 * ConfigAggregator resolves the value in this order: the SF_ORG_BROWSER environment variable,
 * then the project (local) config, then the global config.
 *
 * An unsupported value (for example, from the environment variable, which isn't validated like `sf config set` is)
 * is reported through `warn` and ignored, so the system default browser is used.
 */
export const getConfiguredBrowser = async (warn?: (message: string) => void): Promise<Browser | undefined> => {
  // Register the variable before creating the aggregator so that it is part of the properties the aggregator
  // resolves from the environment (SF_ORG_BROWSER) and config files.
  Config.addAllowedProperties(customConfigMeta);
  // Drop any cached aggregator: a cached instance keeps the list of allowed properties it snapshotted when it was
  // created, and ConfigAggregator.create({ customConfigMeta }) only registers the metadata after that snapshot.
  await ConfigAggregator.clearInstance();
  const aggregator = await ConfigAggregator.create();
  const value = aggregator.getInfo(ConfigVars.ORG_BROWSER)?.value;
  if (value === undefined || value === null || value === '') return undefined;
  if (isSupportedBrowser(value)) return value;
  const display = typeof value === 'string' ? value : JSON.stringify(value);
  warn?.(messages.getMessage('warning.ignoringInvalidBrowser', [display, BROWSERS.join(', ')]));
  return undefined;
};
