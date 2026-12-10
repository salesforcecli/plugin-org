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
/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unused-vars */
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { join } from 'node:path';
import * as process from 'node:process';
import { assert, expect } from 'chai';
import { apps } from 'open';
import { Connection, Messages, Org, SfdcUrl, SfError } from '@salesforce/core';
import { stubMethod } from '@salesforce/ts-sinon';
import { MockTestOrgData, shouldThrow, TestContext } from '@salesforce/core/testSetup';
import { stubSfCommandUx, stubSpinner, stubUx } from '@salesforce/sf-plugins-core';
import { OrgOpenCommand } from '../../../src/commands/org/open.js';
import { OrgOpenOutput } from '../../../src/shared/orgTypes.js';
import utils, { getWindowsPrivateBrowserApp } from '../../../src/shared/orgOpenUtils.js';

Messages.importMessagesDirectoryFromMetaUrl(import.meta.url);
const messages = Messages.loadMessages('@salesforce/plugin-org', 'open');
const sharedMessages = Messages.loadMessages('@salesforce/plugin-org', 'messages');

describe('org:open', () => {
  const $$ = new TestContext();
  const testOrg = new MockTestOrgData();

  const testBrowser = 'firefox';
  const testPath = '/lightning/whatever';
  const singleUseToken = (Math.random() + 1).toString(36).substring(2); // random string to simulate a single-use token
  const expectedDefaultSingleUseUrl = `${testOrg.instanceUrl}/secur/frontdoor.jsp?otp=${singleUseToken}`;
  const expectedSingleUseUrlWithRedirect = `${expectedDefaultSingleUseUrl}&startURL=${testPath}`;

  let sfCommandUxStubs: ReturnType<typeof stubSfCommandUx>;

  const testJsonStructure = (response: OrgOpenOutput) => {
    expect(response).to.have.property('url');
    expect(response).to.have.property('username').equal(testOrg.username);
    expect(response).to.have.property('orgId').equal(testOrg.orgId);
  };

  const spies = new Map();

  beforeEach(async () => {
    sfCommandUxStubs = stubSfCommandUx($$.SANDBOX);
    stubUx($$.SANDBOX);
    stubSpinner($$.SANDBOX);
    await $$.stubAuths(testOrg);
    spies.set(
      'open',
      stubMethod($$.SANDBOX, utils, 'openUrl').resolves(Object.assign(new EventEmitter(), { exitCode: 0 }))
    );
    spies.set(
      'requestGet',
      stubMethod($$.SANDBOX, Connection.prototype, 'requestGet').callsFake((url: string) => {
        const urlObj = new URL(url);
        const redirectUri = urlObj.searchParams.get('redirect_uri');
        // see API docs: https://help.salesforce.com/s/articleView?id=xcloud.frontdoor_singleaccess.htm&type=5
        return Promise.resolve({
          // eslint-disable-next-line camelcase
          frontdoor_uri: redirectUri
            ? `${expectedDefaultSingleUseUrl}&startURL=${redirectUri}`
            : expectedDefaultSingleUseUrl,
        });
      })
    );
  });

  afterEach(() => {
    spies.clear();
  });

  describe('url generation', () => {
    it('org without a url defaults to proper default', async () => {
      const response = await OrgOpenCommand.run(['--json', '--targetusername', testOrg.username, '--urlonly']);
      assert(response);
      testJsonStructure(response);
      expect(response.url).to.equal(expectedDefaultSingleUseUrl);
    });

    it('org with a url is built correctly', async () => {
      const response = await OrgOpenCommand.run([
        '--json',
        '--targetusername',
        testOrg.username,
        '--urlonly',
        '--path',
        testPath,
      ]);
      assert(response);
      expect(response.url).to.equal(expectedSingleUseUrlWithRedirect);
    });

    describe('--source-file', () => {
      const flexipagesDir = join('force-app', 'main', 'default', 'flexipages');
      const flexipagePath = join(flexipagesDir, 'test.flexipage-meta.xml');
      const apexDir = join('force-app', 'main', 'default', 'pages');
      const apexPath = join(apexDir, 'test.page');

      before(() => {
        fs.mkdirSync(flexipagesDir, { recursive: true });
        fs.writeFileSync(
          flexipagePath,
          '<?xml version="1.0" encoding="UTF-8" ?><FlexiPage xmlns="http://soap.sforce.com/2006/04/metadata"></FlexiPage>'
        );

        fs.mkdirSync(apexDir, { recursive: true });
        fs.writeFileSync(
          apexPath,
          '<?xml version="1.0" encoding="UTF-8" ?><ApexPage xmlns="http://soap.sforce.com/2006/04/metadata"></ApexPage>'
        );
      });

      after(() => {
        fs.rmSync(flexipagesDir, { force: true, recursive: true });
        fs.rmSync(apexDir, { force: true, recursive: true });
      });

      it('should open a flexipage in lightning app builder', async () => {
        const mockMetadataUrl = `${expectedDefaultSingleUseUrl}&startURL=${encodeURIComponent(
          'visualEditor/appBuilder.app?pageId=123'
        )}`;
        $$.SANDBOX.stub(Org.prototype, 'getMetadataUIURL')
          .withArgs('FlexiPage', flexipagePath)
          .resolves(mockMetadataUrl);

        const response = await OrgOpenCommand.run([
          '--json',
          '--targetusername',
          testOrg.username,
          '--urlonly',
          '--source-file',
          flexipagePath,
        ]);

        expect(response.url).to.equal(
          `${expectedDefaultSingleUseUrl}&startURL=visualEditor%2FappBuilder.app%3FpageId%3D123`
        );
      });

      it('should open an apex page', async () => {
        const mockMetadataUrl = `${expectedDefaultSingleUseUrl}&startURL=${encodeURIComponent('/apex/test')}`;
        $$.SANDBOX.stub(Org.prototype, 'getMetadataUIURL').withArgs('ApexPage', apexPath).resolves(mockMetadataUrl);

        const response = await OrgOpenCommand.run([
          '--json',
          '--targetusername',
          testOrg.username,
          '--urlonly',
          '--source-file',
          apexPath,
        ]);

        expect(response.url).to.equal(`${expectedDefaultSingleUseUrl}&startURL=%2Fapex%2Ftest`);
      });

      it('should return the frontdoor URL with no redirects if unable to resolve source file', async () => {
        $$.SANDBOX.stub(Org.prototype, 'getMetadataUIURL').rejects(new Error('Metadata query failed'));
        const response = await OrgOpenCommand.run([
          '--json',
          '--targetusername',
          testOrg.username,
          '--urlonly',
          '--source-file',
          flexipagesDir,
        ]);

        expect(response.url).to.equal(expectedDefaultSingleUseUrl);
      });
    });

    it('can read url from env', async () => {
      process.env.FORCE_OPEN_URL = testPath;

      const response = await OrgOpenCommand.run(['--json', '--targetusername', testOrg.username, '--urlonly']);
      assert(response);
      testJsonStructure(response);
      expect(response.url).to.equal(expectedSingleUseUrlWithRedirect);
      expect(spies.get('requestGet').callCount).to.equal(1);
      delete process.env.FORCE_OPEN_URL;
    });

    it('generates a single-use frontdoor url when neither --url-only nor --json flag are passed in', async () => {
      spies.set('resolver', stubMethod($$.SANDBOX, SfdcUrl.prototype, 'checkLightningDomain').resolves('1.1.1.1'));
      const response = await OrgOpenCommand.run(['--targetusername', testOrg.username]);
      expect(response.url).to.equal(expectedDefaultSingleUseUrl);
      // verify we called to the correct endpoint to generate the single-use AT
      expect(spies.get('requestGet').callCount).to.equal(1);
      expect(spies.get('requestGet').args[0][0]).to.deep.equal(`${testOrg.instanceUrl}/services/oauth2/singleaccess`);
    });

    it('generates a single-use frontdoor url even if --url-only or --json flag are passed in', async () => {
      spies.set('resolver', stubMethod($$.SANDBOX, SfdcUrl.prototype, 'checkLightningDomain').resolves('1.1.1.1'));
      const response = await OrgOpenCommand.run(['--targetusername', testOrg.username, '--json', '--url-only']);
      expect(response.url).to.equal(expectedDefaultSingleUseUrl);
      // verify we called to the correct endpoint to generate the single-use AT
      expect(spies.get('requestGet').callCount).to.equal(1);
      expect(spies.get('requestGet').args[0][0]).to.deep.equal(`${testOrg.instanceUrl}/services/oauth2/singleaccess`);
    });
  });

  describe('domain resolution, with callout', () => {
    it('waits on domains that need time to resolve', async () => {
      spies.set('resolver', stubMethod($$.SANDBOX, SfdcUrl.prototype, 'checkLightningDomain').resolves('1.1.1.1'));

      const response = await OrgOpenCommand.run(['--json', '--targetusername', testOrg.username, '--path', testPath]);
      assert(response);
      testJsonStructure(response);
      expect(response.url).to.equal(expectedSingleUseUrlWithRedirect);

      expect(spies.get('resolver').callCount).to.equal(1);
    });

    it('handles domain timeouts', async () => {
      spies.set(
        'resolver',
        stubMethod($$.SANDBOX, SfdcUrl.prototype, 'checkLightningDomain').throws(new Error('timeout'))
      );
      try {
        await OrgOpenCommand.run(['--json', '--targetusername', testOrg.username, '--path', testPath]);
      } catch (e) {
        expect(spies.get('resolver').callCount).to.equal(1);
        expect(spies.get('open').callCount).to.equal(0);
        assert(e instanceof SfError, 'should be an SfError');
        expect(e.message).to.equal(messages.getMessage('domainTimeoutError'));
      }
    });
  });

  describe('domain resolution, no callout', () => {
    beforeEach(() => {
      spies.set('resolver', stubMethod($$.SANDBOX, SfdcUrl.prototype, 'checkLightningDomain').resolves('1.1.1.1'));
    });

    it('does not wait for domains in container mode, even without urlonly', async () => {
      process.env.SFDX_CONTAINER_MODE = 'true';
      const response = await OrgOpenCommand.run(['--json', '--targetusername', testOrg.username, '--path', testPath]);
      assert(response);
      testJsonStructure(response);
      expect(response.url).to.equal(expectedSingleUseUrlWithRedirect);
      expect(spies.get('resolver').callCount).to.equal(0);
      delete process.env.SFDX_CONTAINER_MODE;
    });

    it('does not wait for domains when timeouts are zero, even without urlonly', async () => {
      process.env.SF_DOMAIN_RETRY = '0';

      const response = await OrgOpenCommand.run(['--json', '--targetusername', testOrg.username, '--path', testPath]);
      assert(response);
      testJsonStructure(response);
      expect(response.url).to.equal(expectedSingleUseUrlWithRedirect);
      expect(spies.get('resolver').callCount).to.equal(1);
      delete process.env.SF_DOMAIN_RETRY;
    });
  });

  describe('human output', () => {
    it('calls open and outputs proper success message (no url)', async () => {
      spies.set('resolver', stubMethod($$.SANDBOX, SfdcUrl.prototype, 'checkLightningDomain').resolves('1.1.1.1'));
      await OrgOpenCommand.run(['--json', '--targetusername', testOrg.username, '--path', testPath]);

      expect(sfCommandUxStubs.logSuccess.firstCall.args).to.include(
        messages.getMessage('humanSuccessNoUrl', [testOrg.orgId, testOrg.username])
      );
      // expect(spies.get('resolver').callCount).to.equal(1);
      expect(spies.get('open').callCount).to.equal(1);
    });

    it('outputs proper warning and message (includes url for --urlonly)', async () => {
      spies.set('resolver', stubMethod($$.SANDBOX, SfdcUrl.prototype, 'checkLightningDomain').resolves('1.1.1.1'));

      await OrgOpenCommand.run(['--targetusername', testOrg.username, '--path', testPath, '--urlonly']);

      expect(sfCommandUxStubs.logSuccess.firstCall.args[0]).to.deep.equal(
        messages.getMessage('humanSuccess', [testOrg.orgId, testOrg.username, expectedSingleUseUrlWithRedirect])
      );
    });

    it('throws on dns fail', async () => {
      spies.set(
        'resolver',
        stubMethod($$.SANDBOX, SfdcUrl.prototype, 'checkLightningDomain').rejects(new Error('timeout'))
      );

      try {
        await shouldThrow(OrgOpenCommand.run(['--targetusername', testOrg.username, '--path', testPath]));
      } catch (e) {
        const error = e as SfError;
        expect(error.message).to.contain(messages.getMessage('domainTimeoutError'));
        expect(spies.get('resolver').callCount).to.equal(1);
        expect(spies.get('open').callCount).to.equal(0);
      }
    });
  });

  describe('browser argument', () => {
    it('calls open with no browser argument', async () => {
      spies.set('resolver', stubMethod($$.SANDBOX, SfdcUrl.prototype, 'checkLightningDomain').resolves('1.1.1.1'));

      await OrgOpenCommand.run(['--json', '--targetusername', testOrg.username, '--path', testPath]);
      expect(
        sfCommandUxStubs.logSuccess.calledOnceWith(
          messages.getMessage('humanSuccessNoUrl', [testOrg.orgId, testOrg.username])
        )
      );
      expect(sfCommandUxStubs.warn.calledOnceWith(sharedMessages.getMessage('SecurityWarning')));

      expect(spies.get('resolver').callCount).to.equal(1);
      expect(spies.get('open').callCount).to.equal(1);
      expect(spies.get('open').args[0][1]).to.deep.equal({});
    });

    it('calls open with a browser argument', async () => {
      spies.set('resolver', stubMethod($$.SANDBOX, SfdcUrl.prototype, 'checkLightningDomain').resolves('1.1.1.1'));

      await OrgOpenCommand.run(['--json', '--targetusername', testOrg.username, '--path', testPath, '-b', testBrowser]);

      expect(sfCommandUxStubs.warn.calledOnceWith(sharedMessages.getMessage('SecurityWarning')));
      expect(
        sfCommandUxStubs.logSuccess.calledOnceWith(
          messages.getMessage('humanSuccessNoUrl', [testOrg.orgId, testOrg.username])
        )
      );

      expect(spies.get('resolver').callCount).to.equal(1);
      expect(spies.get('open').callCount).to.equal(1);
      expect(spies.get('open').args[0][1]).to.not.eql({});
    });

    it('accepts brave and safari as browser names', async () => {
      spies.set('resolver', stubMethod($$.SANDBOX, SfdcUrl.prototype, 'checkLightningDomain').resolves('1.1.1.1'));
      await OrgOpenCommand.run(['--json', '--targetusername', testOrg.username, '-b', 'brave']);
      expect(spies.get('open').callCount).to.equal(1);
      expect(spies.get('open').args[0][1].app.name).to.equal(apps.brave);
      expect(OrgOpenCommand.flags.browser.options).to.include.members(['brave', 'safari']);
    });

    describe('org-browser config variable', () => {
      const originalEnv = process.env.SF_ORG_BROWSER;

      beforeEach(() => {
        spies.set('resolver', stubMethod($$.SANDBOX, SfdcUrl.prototype, 'checkLightningDomain').resolves('1.1.1.1'));
        delete process.env.SF_ORG_BROWSER;
      });

      afterEach(() => {
        if (originalEnv === undefined) delete process.env.SF_ORG_BROWSER;
        else process.env.SF_ORG_BROWSER = originalEnv;
      });

      it('uses the configured browser when --browser is not specified', async () => {
        await $$.stubConfig({ 'org-browser': 'brave' });
        await OrgOpenCommand.run(['--json', '--targetusername', testOrg.username]);
        expect(spies.get('open').args[0][1].app.name).to.equal(apps.brave);
      });

      it('prefers the --browser flag over the configured browser', async () => {
        await $$.stubConfig({ 'org-browser': 'brave' });
        await OrgOpenCommand.run(['--json', '--targetusername', testOrg.username, '-b', 'firefox']);
        expect(spies.get('open').args[0][1].app.name).to.equal(apps.firefox);
      });

      it('prefers SF_ORG_BROWSER over the configured browser', async () => {
        await $$.stubConfig({ 'org-browser': 'brave' });
        process.env.SF_ORG_BROWSER = 'firefox';
        await OrgOpenCommand.run(['--json', '--targetusername', testOrg.username]);
        expect(spies.get('open').args[0][1].app.name).to.equal(apps.firefox);
      });

      it('ignores the configured browser with --private', async () => {
        await $$.stubConfig({ 'org-browser': 'brave' });
        await OrgOpenCommand.run(['--json', '--targetusername', testOrg.username, '--private']);
        expect(spies.get('open').args[0][1].app.name).to.equal(apps.browserPrivate);
      });

      it('warns about and ignores an unsupported configured browser', async () => {
        await $$.stubConfig({ 'org-browser': 'netscape' });
        await OrgOpenCommand.run(['--json', '--targetusername', testOrg.username]);
        expect(spies.get('open').args[0][1]).to.deep.equal({});
        expect((sfCommandUxStubs.warn.args.flat() as string[]).join(' ')).to.include('netscape');
      });

      it('uses the system default browser when nothing is configured', async () => {
        await OrgOpenCommand.run(['--json', '--targetusername', testOrg.username]);
        expect(spies.get('open').args[0][1]).to.deep.equal({});
      });
    });

    it('does not call open as passed unknown browser name', async () => {
      spies.set('resolver', stubMethod($$.SANDBOX, SfdcUrl.prototype, 'checkLightningDomain').resolves('1.1.1.1'));

      try {
        await shouldThrow(OrgOpenCommand.run(['--targetusername', testOrg.username, '--path', testPath, '-b', 'duff']));
      } catch (e) {
        // as expected
      }
      expect(spies.get('resolver').callCount).to.equal(0);
      expect(spies.get('open').callCount).to.equal(0);
    });
  });
});

describe('getWindowsPrivateBrowserApp', () => {
  const makeExecStub =
    (stdout: string) =>
    async (_cmd: string, _args: string[]): Promise<{ stdout: string }> => ({ stdout });

  it('detects Chrome as default browser', async () => {
    const result = await getWindowsPrivateBrowserApp(
      makeExecStub('HKEY_CURRENT_USER\\Software\\...\\UserChoice\r\n    ProgId    REG_SZ    ChromeHTML\r\n')
    );
    expect(result.arguments).to.deep.equal(['--incognito']);
  });

  it('detects Firefox as default browser', async () => {
    const result = await getWindowsPrivateBrowserApp(
      makeExecStub('HKEY_CURRENT_USER\\Software\\...\\UserChoice\r\n    ProgId    REG_SZ    FirefoxURL\r\n')
    );
    expect(result.arguments).to.deep.equal(['--private-window']);
  });

  it('detects Edge as default browser', async () => {
    const result = await getWindowsPrivateBrowserApp(
      makeExecStub('HKEY_CURRENT_USER\\Software\\...\\UserChoice\r\n    ProgId    REG_SZ    MSEdgeHTM\r\n')
    );
    expect(result.arguments).to.deep.equal(['--inPrivate']);
  });

  it('detects Brave as default browser', async () => {
    const result = await getWindowsPrivateBrowserApp(
      makeExecStub('HKEY_CURRENT_USER\\Software\\...\\UserChoice\r\n    ProgId    REG_SZ    BraveHTML\r\n')
    );
    expect(result.arguments).to.deep.equal(['--incognito']);
  });

  it('handles hyphen-suffixed ProgIds (e.g. FirefoxURL-6F193CCC56814779)', async () => {
    const result = await getWindowsPrivateBrowserApp(
      makeExecStub(
        'HKEY_CURRENT_USER\\Software\\...\\UserChoice\r\n    ProgId    REG_SZ    FirefoxURL-6F193CCC56814779\r\n'
      )
    );
    expect(result.arguments).to.deep.equal(['--private-window']);
  });

  it('handles dot-suffixed ProgIds (e.g. ChromeHTML.ABC123)', async () => {
    const result = await getWindowsPrivateBrowserApp(
      makeExecStub('HKEY_CURRENT_USER\\Software\\...\\UserChoice\r\n    ProgId    REG_SZ    ChromeHTML.ABC123\r\n')
    );
    expect(result.arguments).to.deep.equal(['--incognito']);
  });

  it('throws for unsupported browser ProgId', async () => {
    try {
      await getWindowsPrivateBrowserApp(
        makeExecStub('HKEY_CURRENT_USER\\Software\\...\\UserChoice\r\n    ProgId    REG_SZ    UnknownBrowser\r\n')
      );
      assert.fail('should have thrown');
    } catch (e) {
      assert(e instanceof SfError);
      expect(e.message).to.include('Unsupported default browser');
    }
  });

  it('throws when registry output cannot be parsed', async () => {
    try {
      await getWindowsPrivateBrowserApp(makeExecStub('unexpected output'));
      assert.fail('should have thrown');
    } catch (e) {
      assert(e instanceof SfError);
      expect(e.message).to.include('Unable to detect default browser');
    }
  });

  it('uses fully-qualified reg.exe path from SYSTEMROOT', async () => {
    const originalSystemRoot = process.env.SYSTEMROOT;
    process.env.SYSTEMROOT = 'D:\\Windows';
    let capturedCmd = '';
    const execStub = async (cmd: string, _args: string[]): Promise<{ stdout: string }> => {
      capturedCmd = cmd;
      return { stdout: '    ProgId    REG_SZ    ChromeHTML\r\n' };
    };

    await getWindowsPrivateBrowserApp(execStub);
    expect(capturedCmd).to.equal('D:\\Windows\\System32\\reg.exe');

    if (originalSystemRoot === undefined) {
      delete process.env.SYSTEMROOT;
    } else {
      process.env.SYSTEMROOT = originalSystemRoot;
    }
  });
});
