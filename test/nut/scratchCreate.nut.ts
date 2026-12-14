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

import fs from 'node:fs';
import path from 'node:path';

import { parseJsonMap } from '@salesforce/kit';
import { execCmd, genUniqueString, TestSession } from '@salesforce/cli-plugins-testkit';
import { assert, expect } from 'chai';
import { AuthFields, Global, Messages } from '@salesforce/core';
import { ScratchCreateResponse } from '../../src/shared/orgTypes.js';

Messages.importMessagesDirectoryFromMetaUrl(import.meta.url);
const messages = Messages.loadMessages('@salesforce/plugin-org', 'create_scratch');
describe('env create scratch NUTs', () => {
  let session: TestSession;

  const readAuthFile = async (uname: string): Promise<AuthFields> => {
    const filePath = path.join(session.homeDir, Global.STATE_FOLDER, `${uname}.json`);
    return JSON.parse(await fs.promises.readFile(filePath, 'utf8')) as AuthFields;
  };

  const readAliases = async (): Promise<Record<'orgs', Record<string, string>>> => {
    const filePath = path.join(session.homeDir, Global.STATE_FOLDER, 'alias.json');
    return JSON.parse(await fs.promises.readFile(filePath, 'utf8')) as Record<'orgs', Record<string, string>>;
  };

  before(async () => {
    session = await TestSession.create({
      project: { name: 'scratchOrgCreate' },
      devhubAuthStrategy: 'AUTO',
    });
  });

  after(async () => {
    await session?.clean();
  });

  describe('flag failures', () => {
    it('non-existent config file', () => {
      execCmd('org:create:scratch -f badfile.json', { ensureExitCode: 'nonZero' });
    });
    it('wait zero', () => {
      execCmd('org:create:scratch -f config/project-scratch-def.json --wait 0', { ensureExitCode: 'nonZero' });
    });
    it('no edition or config', () => {
      execCmd('org:create:scratch', { ensureExitCode: 'nonZero' });
    });
    it('days out of bounds', () => {
      execCmd('org:create:scratch -f config/project-scratch-def.json -d 50', { ensureExitCode: 'nonZero' });
    });
    it('prompts for client secret if client id present and times out', () => {
      const error = execCmd('org:create:scratch --edition developer --client-id someConnectedApp', {
        ensureExitCode: 1,
      }).shellOutput;
      expect(error.stdout).to.include(messages.getMessage('prompt.secret'));
      // this is the message from the prompt library when .cancel is called on timeout
      expect(error.stderr).to.include('Prompt timed out.');
    });
  });

  describe('successes', () => {
    const keys = ['username', 'orgId', 'scratchOrgInfo', 'authFields', 'warnings'];

    it('creates an org with capitalized record types if no config var is set', async () => {
      const scratchDefJson = parseJsonMap(
        await fs.promises.readFile(path.join(session.project.dir, 'config', 'project-scratch-def.json'), 'utf8')
      );
      scratchDefJson.objectSettings = {
        case: {
          defaultRecordType: 'Svc_Technical_Support',
        },
      };

      // NOTE: remove this once it starts capitalizing record types by default.
      // we are unsetting it here to ensure the warning from sfdx-core is emitted.
      await execCmd('config unset org-capitalize-record-types', {
        async: true,
        cli: 'sf',
        ensureExitCode: 0,
      });

      await fs.promises.writeFile(
        path.join(session.project.dir, 'config', 'project-scratch-def-1.json'),
        JSON.stringify(scratchDefJson),
        'utf-8'
      );

      const jsonOutput = execCmd<ScratchCreateResponse>(
        'org create scratch -d -f config/project-scratch-def-1.json -a dreamhouse --duration-days 1 --json',
        {
          ensureExitCode: 0,
        }
      ).jsonOutput;

      const noConfigVarWarning =
        'Record types defined in the scratch org definition file will stop being capitalized by default in a future release.\nSet the `org-capitalize-record-types` config var to `true` to enforce capitalization.';

      expect(jsonOutput?.warnings[0] === noConfigVarWarning);

      const username = jsonOutput?.result.username;

      const recordTypes = execCmd<{ recordTypeInfos: Array<{ name: string }> }>(
        `sobject describe --sobject Case --target-org ${username}`,
        {
          cli: 'sf',
          ensureExitCode: 0,
        }
      ).jsonOutput?.result.recordTypeInfos;

      expect(recordTypes?.find((rt) => rt.name === 'Svc_Technical_Support'));
    });
    it('creates an org without capitalized record types', async () => {
      const scratchDefJson = parseJsonMap(
        await fs.promises.readFile(path.join(session.project.dir, 'config', 'project-scratch-def.json'), 'utf8')
      );
      scratchDefJson.objectSettings = {
        case: {
          defaultRecordType: 'Svc_Technical_Support',
        },
      };

      // NOTE: remove this once it starts capitalizing record types by default.
      await execCmd('config set org-capitalize-record-types=false', {
        async: true,
        cli: 'sf',
        ensureExitCode: 0,
      });

      await fs.promises.writeFile(
        path.join(session.project.dir, 'config', 'project-scratch-def-1.json'),
        JSON.stringify(scratchDefJson),
        'utf-8'
      );

      const jsonOutput = execCmd<ScratchCreateResponse>(
        'org create scratch -d -f config/project-scratch-def-1.json -a dreamhouse --duration-days 1 --json',
        {
          ensureExitCode: 0,
        }
      ).jsonOutput;

      const username = jsonOutput?.result.username;

      const recordTypes = execCmd<{ recordTypeInfos: Array<{ name: string }> }>(
        `sobject describe --sobject Case --target-org ${username}`,
        {
          cli: 'sf',
          ensureExitCode: 0,
        }
      ).jsonOutput?.result.recordTypeInfos;

      expect(recordTypes?.find((rt) => rt.name === 'svc_Technical_Support'));
    });
    it('creates an org from edition flag only and sets tracking to true by default', async () => {
      const resp = execCmd<ScratchCreateResponse>('org:create:scratch --edition developer --json  --wait 60', {
        ensureExitCode: 0,
      }).jsonOutput?.result;
      expect(resp).to.have.all.keys(keys);
      assert(resp?.username);
      expect(resp?.orgId).to.match(/^00D.{15}/);
      expect(await readAuthFile(resp.username)).to.have.property('tracksSource', true);
    });
    it('creates an org from config file flag only', () => {
      const resp = execCmd<ScratchCreateResponse>(
        'org:create:scratch -f config/project-scratch-def.json --json  --wait 60',
        {
          ensureExitCode: 0,
        }
      ).jsonOutput?.result;
      expect(resp).to.have.all.keys(keys);
      expect(resp?.orgId).to.match(/^00D.{15}/);
    });
    it('creates an org from config file with "override" flags and custom admin email', () => {
      const expectedUsername = genUniqueString('%s@nut.org');
      const resp = execCmd<ScratchCreateResponse>(
        `org:create:scratch -f config/project-scratch-def.json --json --username ${expectedUsername} --description "new one" --name TheOrg --wait 60 --admin-email shane@mailinator.com`,
        {
          ensureExitCode: 0,
        }
      ).jsonOutput?.result;
      expect(resp).to.have.all.keys(keys);
      expect(resp?.username).to.equal(expectedUsername);
      expect(resp?.scratchOrgInfo?.AdminEmail).to.equal('shane@mailinator.com');
    });
    it('creates an org with tracking disabled ', async () => {
      const resp = execCmd<ScratchCreateResponse>(
        'org:create:scratch --edition developer --no-track-source --json  --wait 60',
        {
          ensureExitCode: 0,
        }
      ).jsonOutput?.result;
      expect(resp).to.have.all.keys(keys);
      assert(resp?.username);
      expect(await readAuthFile(resp.username)).to.have.property('tracksSource', false);
    });

    it('stores default in local sf config', async () => {
      const resp = execCmd<ScratchCreateResponse>(
        'org:create:scratch --edition developer --json --set-default  --wait 60',
        {
          ensureExitCode: 0,
        }
      ).jsonOutput?.result;
      expect(resp).to.have.all.keys(keys);
      assert(resp?.username);

      expect(
        JSON.parse(await fs.promises.readFile(path.join(session.project.dir, '.sf', 'config.json'), 'utf8'))
      ).to.have.property('target-org', resp.username);
    });
    it('stores alias in global sf.json', async () => {
      const testAlias = 'testAlias-create';
      const resp = execCmd<ScratchCreateResponse>(
        `org:create:scratch --edition developer --json --alias ${testAlias}  --wait 60`,
        {
          ensureExitCode: 0,
        }
      ).jsonOutput?.result;
      expect(resp).to.have.all.keys(keys);
      assert(resp?.username);

      const authFile = await readAuthFile(resp.username);
      expect(authFile).to.include.keys(['orgId', 'devHubUsername', 'accessToken']);

      const aliases = await readAliases();
      expect(aliases.orgs).to.have.property(testAlias, resp.username);
    });
  });

  describe('configuration bundle', () => {
    // the bundle is stored on the Dev Hub's ScratchOrgInfo record, so ask the Dev Hub
    const queryBundle = (username: string): string | undefined =>
      execCmd<{ records: Array<{ ConfigurationBundle?: string }> }>(
        `data query --target-org ${session.hubOrg.username} --query "SELECT ConfigurationBundle FROM ScratchOrgInfo WHERE SignupUsername = '${username}'" --json`,
        { cli: 'sf', ensureExitCode: 0 }
      ).jsonOutput?.result.records[0]?.ConfigurationBundle;

    describe('failures (no org is created)', () => {
      it('rejects a bundle without an edition', () => {
        const { stderr } = execCmd('org:create:scratch --configuration-bundle SSOT', {
          ensureExitCode: 'nonZero',
        }).shellOutput;
        expect(stderr).to.include('configuration bundle requires an edition');
      });
      it('rejects an unsupported bundle', () => {
        const { stderr } = execCmd('org:create:scratch --edition developer --configuration-bundle NOPE', {
          ensureExitCode: 'nonZero',
        }).shellOutput;
        expect(stderr).to.include("isn't supported. Supported values: SSOT");
      });
      it('rejects an unsupported edition', () => {
        const { stderr } = execCmd('org:create:scratch --edition professional --configuration-bundle SSOT', {
          ensureExitCode: 'nonZero',
        }).shellOutput;
        expect(stderr).to.include('Use a Developer or Enterprise edition');
      });
      it('rejects --configuration-bundle with --snapshot', () => {
        const { stderr } = execCmd(
          'org:create:scratch --edition developer --configuration-bundle SSOT --snapshot nope',
          {
            ensureExitCode: 'nonZero',
          }
        ).shellOutput;
        expect(stderr).to.include('cannot also be provided');
      });
      it('rejects --configuration-bundle with --source-org', () => {
        const { stderr } = execCmd('org:create:scratch --configuration-bundle SSOT --source-org 00D000000000000', {
          ensureExitCode: 'nonZero',
        }).shellOutput;
        expect(stderr).to.include('cannot also be provided');
      });
      it('rejects the alias --config-bundle with --snapshot', () => {
        const { stderr } = execCmd('org:create:scratch --edition developer --config-bundle SSOT --snapshot nope', {
          ensureExitCode: 'nonZero',
        }).shellOutput;
        expect(stderr).to.include('cannot also be provided');
      });
    });

    describe('successes', () => {
      // The ConfigurationBundle field on ScratchOrgInfo exists from API v69 (release 266).
      // Skip these tests if the Dev Hub is on an older release.
      before(function () {
        const { stdout } = execCmd(`api request rest /services/data --target-org ${session.hubOrg.username}`, {
          cli: 'sf',
          ensureExitCode: 0,
        }).shellOutput;
        const latest = Math.max(...(JSON.parse(stdout) as Array<{ version: string }>).map((v) => Number(v.version)));
        if (latest < 69) {
          // eslint-disable-next-line no-console
          console.log(`Skipping: the Dev Hub supports API v${latest}, the configuration bundle needs v69 or later.`);
          this.skip();
        }
      });

      it('creates an org with --configuration-bundle (not case sensitive)', () => {
        const resp = execCmd<ScratchCreateResponse>(
          'org:create:scratch --edition developer --configuration-bundle ssot --json --wait 60',
          { ensureExitCode: 0 }
        ).jsonOutput?.result;
        assert(resp?.username);
        expect(queryBundle(resp.username)).to.equal('SSOT');
      });
      it('creates an org with configurationBundle from the definition file', async () => {
        await fs.promises.writeFile(
          path.join(session.project.dir, 'config', 'project-scratch-def-bundle.json'),
          JSON.stringify({ orgName: 'bundle nut', edition: 'Developer', configurationBundle: 'SSOT' }),
          'utf-8'
        );
        const resp = execCmd<ScratchCreateResponse>(
          'org:create:scratch -f config/project-scratch-def-bundle.json --json --wait 60',
          { ensureExitCode: 0 }
        ).jsonOutput?.result;
        assert(resp?.username);
        expect(queryBundle(resp.username)).to.equal('SSOT');
      });
    });
  });

  describe('partial success', () => {
    before(async () => {
      // create settings that will fail to deploy
      const scratchDefJson = parseJsonMap(
        await fs.promises.readFile(path.join(session.project.dir, 'config', 'project-scratch-def.json'), 'utf8')
      );
      scratchDefJson.objectSettings = {
        NotAnObject: {
          defaultRecordType: 'bogusType',
        },
      };
      await fs.promises.writeFile(
        path.join(session.project.dir, 'config', 'project-scratch-def-1.json'),
        JSON.stringify(scratchDefJson),
        'utf-8'
      );
    });
    it('creates org, auths, and sets alias even if settings deploy fails', async () => {
      const alias = 'badSettingsAlias';
      const result = execCmd<ScratchCreateResponse>(
        `org create scratch -d -f config/project-scratch-def-1.json -a ${alias} --duration-days 1 --json`,
        {
          ensureExitCode: 68,
        }
      ).jsonOutput;

      // message comes from sfdx-core.  if it changes, this test will need to be updated
      expect(result?.message).to.include('A scratch org was created with username');
      // eslint-disable-next-line no-console
      console.log(result?.message);
      assert(result?.data);
      assert(typeof result.data === 'object');
      assert('username' in result.data);
      assert(typeof result.data.username === 'string');
      const authFile = await readAuthFile(result.data.username);
      expect(authFile).to.include.keys(['orgId', 'devHubUsername', 'accessToken']);

      const aliases = await readAliases();
      expect(aliases.orgs).to.have.property(alias, result.data.username);

      expect(
        JSON.parse(await fs.promises.readFile(path.join(session.project.dir, '.sf', 'config.json'), 'utf8'))
      ).to.have.property('target-org', alias);
    });
  });
});
