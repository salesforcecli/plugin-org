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

import { expect } from 'chai';
import { Config } from '@salesforce/core';
import configMeta, { ConfigVars } from '../../src/configMeta.js';
import { BROWSERS, isSupportedBrowser } from '../../src/shared/browsers.js';

describe('configMeta', () => {
  const meta = configMeta.find((m) => m.key === ConfigVars.ORG_BROWSER);

  it('registers org-browser', () => {
    expect(meta).to.exist;
    expect(ConfigVars.ORG_BROWSER).to.equal('org-browser');
    expect(meta?.description).to.be.a('string').and.not.empty;
  });

  it('accepts every supported browser', () => {
    for (const browser of BROWSERS) {
      expect(meta?.input?.validator(browser), browser).to.be.true;
    }
  });

  it('rejects unsupported values', () => {
    for (const value of ['netscape', '', 'Brave', 'true', 5, undefined]) {
      expect(meta?.input?.validator(value as string), String(value)).to.be.false;
    }
    expect(isSupportedBrowser(undefined)).to.be.false;
  });

  it('can be set (and rejected) through core Config once registered', async () => {
    Config.addAllowedProperties(configMeta);
    const config = await Config.create({ isGlobal: true });
    expect(() => config.set('org-browser', 'brave')).to.not.throw();
    expect(() => config.set('org-browser', 'netscape')).to.throw(
      /must be one of: chrome, edge, firefox, brave, safari/
    );
  });
});
