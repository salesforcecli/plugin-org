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

import type { ConfigValue } from '@salesforce/core';
import { Messages } from '@salesforce/core/messages';
import { BROWSERS, isSupportedBrowser } from './shared/browsers.js';

Messages.importMessagesDirectoryFromMetaUrl(import.meta.url);
const messages = Messages.loadMessages('@salesforce/plugin-org', 'config');

export enum ConfigVars {
  /**
   * Browser that commands such as `org open` and `org login web` use by default.
   */
  ORG_BROWSER = 'org-browser',
}

export default [
  {
    key: ConfigVars.ORG_BROWSER,
    description: messages.getMessage(ConfigVars.ORG_BROWSER),
    input: {
      // unsetting the value (`sf config unset org-browser`) never reaches the validator
      validator: (value: ConfigValue): boolean => isSupportedBrowser(value),
      failedMessage: messages.getMessage('error.invalidBrowserConfigValue', [BROWSERS.join(', ')]),
    },
  },
];
