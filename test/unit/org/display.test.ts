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

import { expect, config as chaiConfig } from 'chai';
import { MockTestOrgData, TestContext } from '@salesforce/core/testSetup';
import type sinon from 'sinon';
import { Connection, SfError } from '@salesforce/core';
import { ensureJsonMap, ensureString } from '@salesforce/ts-types';
import { stubSfCommandUx } from '@salesforce/sf-plugins-core';
import { OrgDisplayCommand } from '../../../src/commands/org/display.js';
import { OrgListUtil } from '../../../src/shared/orgListUtil.js';
import { OrgDisplayReturn } from '../../../src/shared/orgTypes.js';

chaiConfig.truncateThreshold = 0;

const refreshToken = '5Aep8616XE5JLxJp3EMunMMUzXg.Ye8T6EJDtnvz0aSok0TzLMkNbW7YRi99Yx85XLvz6zP44x_hVTl8pIW8S5_IW';

describe('org:display', () => {
  // Create new TestContext, which automatically creates and restores stubs
  // pertaining to authorization, orgs, config files, etc...
  // There is no need to call $$.restore() in afterEach() since that is
  // done automatically by the TestContext.
  const $$ = new TestContext();
  let testOrg = new MockTestOrgData();
  let sfCommandUxStubs: ReturnType<typeof stubSfCommandUx>;

  const commonAssert = (result: OrgDisplayReturn) => {
    expect(result).to.have.property('username', testOrg.username);
    expect(result).to.have.property('id', testOrg.orgId);
    expect(result.accessToken).to.include('[REDACTED]');
    expect(result).to.have.property('instanceUrl', testOrg.instanceUrl);
    expect(result).to.have.property('clientId', testOrg.clientId);
  };

  beforeEach(() => {
    testOrg = new MockTestOrgData();
    testOrg.orgId = '00Dxx0000000000';
    // Stub the ux methods on SfCommand so that you don't get any command output in your tests.
    // You can also make assertions on the ux methods to ensure that they are called with the
    // correct arguments.
    sfCommandUxStubs = stubSfCommandUx($$.SANDBOX);
  });

  describe('stdout', () => {
    it('includes correct rows in non-json (table) mode with verbose', async () => {
      await $$.stubAuths(testOrg);

      await OrgDisplayCommand.run(['--targetusername', testOrg.username, '--verbose']);
      const data = sfCommandUxStubs.table.firstCall.args[0].data;
      expect(data).to.deep.include({
        key: 'Client Id',
        value: testOrg.clientId,
      });

      const accessToken = data.find((row) => row.key === 'Access Token');
      expect(accessToken).to.exist;
      expect(accessToken?.value).to.include('[REDACTED]');

      const authUrl = data.find((row) => row.key === 'Sfdx Auth Url');
      expect(authUrl).to.exist;
      expect(authUrl?.value).to.include('[REDACTED]');
    });

    it('includes correct rows in non-json (table) mode', async () => {
      await $$.stubAuths(testOrg);

      await OrgDisplayCommand.run(['--targetusername', testOrg.username]);

      const columns = sfCommandUxStubs.table.firstCall.args[0].data.map((row) => row.key);

      expect(columns).to.include('Connected Status');
      expect(columns).to.include('Access Token');
      expect(columns).to.include('Client Id');
      expect(columns).to.include('Instance Url');
      // not without verbose
      expect(columns).to.not.include('Sfdx Auth Url');
    });
  });

  it('gets an org from local auth files by username', async () => {
    testOrg.aliases = ['nonscratchalias'];
    $$.stubAliases({ nonscratchalias: testOrg.username });
    await $$.stubAuths(testOrg);

    const result = await OrgDisplayCommand.run(['--json', '--targetusername', testOrg.username]);
    expect(commonAssert(result));
    expect(result.sfdxAuthUrl).to.be.undefined;
    expect(result.password).to.be.undefined;
    expect(result.expirationDate).to.be.undefined;
    expect(result.alias).to.equal('nonscratchalias');
  });

  it('gets the correct org if multiple scratch org records are found', async () => {
    const testHub = new MockTestOrgData();
    testOrg.devHubUsername = testHub.username;
    testOrg.isScratchOrg = true;

    await $$.stubAuths(testOrg, testHub);

    $$.SANDBOX.stub(OrgListUtil, 'retrieveScratchOrgInfoFromDevHub').resolves([
      {
        CreatedDate: '2024-06-15T05:52:42.000+0000',
        Edition: 'Developer',
        Status: 'Deleted',
        ExpirationDate: '2024-06-16',
        Namespace: 'null',
        OrgName: 'ACME',
        CreatedBy: {
          Username: 'admin@integrationtesthubna40.org',
        },
        Username: 'johndoe@hi.com',
        SignupUsername: 'johndoe@hi.com',
        devHubOrgId: testHub.orgId,
        LoginUrl: testHub.instanceUrl,
      },
      {
        CreatedDate: '2024-06-16T05:52:42.000+0000',
        Edition: 'Developer',
        Status: 'Active',
        ExpirationDate: '2024-06-17',
        Namespace: 'null',
        OrgName: 'Dreamhouse',
        CreatedBy: {
          Username: testHub.username,
        },
        Username: testOrg.username,
        SignupUsername: testOrg.username,
        devHubOrgId: testHub.orgId,
        LoginUrl: testHub.instanceUrl,
      },
    ]);
    const result = await OrgDisplayCommand.run(['--targetusername', testOrg.username]);
    expect(commonAssert(result));
    // check specifically `orgName` because it's one of the fields that comes from the payload instead of the auth file
    expect(result.orgName).to.equal('Dreamhouse');
  });

  it('gets the correct org when username is not the scratch org username and instanceUrl matches', async () => {
    const testHub = new MockTestOrgData();
    const scratchOrgAdminUser = 'scratchOrgAdmin@test.org';
    testOrg.devHubUsername = testHub.username;
    testOrg.isScratchOrg = true;

    await $$.stubAuths(testOrg, testHub);

    $$.SANDBOX.stub(OrgListUtil, 'retrieveScratchOrgInfoFromDevHub').resolves([
      {
        CreatedDate: '2024-06-15T05:52:42.000+0000',
        Edition: 'Developer',
        Status: 'Active',
        ExpirationDate: '2024-06-16',
        Namespace: 'null',
        OrgName: 'ACME',
        CreatedBy: {
          Username: 'admin@integrationtesthubna40.org',
        },
        Username: scratchOrgAdminUser,
        SignupUsername: scratchOrgAdminUser, // This won't match but the LoginUrl/instanceUrl will
        devHubOrgId: testHub.orgId,
        LoginUrl: testOrg.instanceUrl,
      },
    ]);
    const result = await OrgDisplayCommand.run(['--targetusername', testOrg.username]);
    expect(commonAssert(result));
    // check specifically `orgName` because it's one of the fields that comes from the payload instead of the auth file
    expect(result.orgName).to.equal('ACME');
    expect(result.username).to.equal(testOrg.username);
    expect(result.signupUsername).to.equal(scratchOrgAdminUser);
    expect(result.instanceUrl).to.equal(testOrg.instanceUrl);
  });

  it('gets an org from local auth files by alias', async () => {
    await $$.stubAuths(testOrg);
    $$.stubAliases({ nonscratchalias: testOrg.username });
    const result = await OrgDisplayCommand.run(['--json', '--targetusername', 'nonscratchalias']);
    // expect(commonAssert(result));
    expect(result.sfdxAuthUrl).to.be.undefined;
    expect(result.alias).to.equal('nonscratchalias');
  });

  it('redacts authUrl when using refresh token AND verbose', async () => {
    testOrg.refreshToken = refreshToken;
    await $$.stubAuths(testOrg);

    const result = await OrgDisplayCommand.run(['--json', '--targetusername', testOrg.username, '--verbose']);
    expect(result.sfdxAuthUrl).to.include('[REDACTED]');
    expect(result.sfdxAuthUrl).to.include('show-sfdx-auth-url');
  });

  it('omits authUrl when not using refresh token, despite verbose', async () => {
    testOrg.refreshToken = undefined;
    await $$.stubAuths(testOrg);
    const result = await OrgDisplayCommand.run(['--json', '--targetusername', testOrg.username, '--verbose']);

    expect(commonAssert(result));
    expect(result.sfdxAuthUrl).to.be.undefined;
  });

  it('omits authUrl when using refresh token without verbose', async () => {
    await $$.stubAuths(testOrg);
    const result = await OrgDisplayCommand.run(['--json', '--targetusername', testOrg.username]);

    expect(commonAssert(result));
    expect(result.sfdxAuthUrl).to.be.undefined;
  });

  it("omits alias when alias doesn't exist for username", async () => {
    testOrg.aliases = [];
    await $$.stubAuths(testOrg);

    const result = await OrgDisplayCommand.run(['--json', '--targetusername', testOrg.username]);
    expect(commonAssert(result));
    expect(result.alias).to.be.undefined;
  });

  it('redacts password if password exists', async () => {
    testOrg.password = 'encrypted';
    await $$.stubAuths(testOrg);

    const result = await OrgDisplayCommand.run(['--json', '--targetusername', testOrg.username]);
    expect(commonAssert(result));
    expect(result.password).to.include('[REDACTED]');
    expect(result.password).to.include('show-user-password');
  });

  it('queries server for scratch org info', async () => {
    const testHub = new MockTestOrgData();
    testOrg.devHubUsername = testHub.username;
    await $$.stubAuths(testOrg, testHub);

    $$.SANDBOX.stub(Connection.prototype, 'sobject').returns({
      find: async () =>
        // @ts-expect-error we all know this is not the full type
        Promise.resolve([
          {
            Status: 'Active',
            ExpirationDate: '2021-01-23',
            CreatedBy: { Username: testHub.username },
            Edition: 'Developer',
            OrgName: 'MyOrg',
            CreatedDate: '2020-12-24T15:18:55.000+0000',
            SignupUsername: testOrg.username,
            LoginUrl: testOrg.instanceUrl,
          },
        ]),
    });

    const result = await OrgDisplayCommand.run(['--json', '--targetusername', testOrg.username]);
    expect(result).to.not.be.undefined;
    expect(result.status).to.equal('Active');
  });

  it('no longer recommends the "SF_TEMP_SHOW_SECRETS" env var workaround, this will be removed on 2026-10-28', async () => {
    await $$.stubAuths(testOrg);
    await OrgDisplayCommand.run(['--targetusername', testOrg.username]);
    const warnCalls = sfCommandUxStubs.warn.getCalls().flatMap((c) => c.args);
    expect(warnCalls.some((w) => typeof w === 'string' && w.includes('SF_TEMP_SHOW_SECRETS'))).to.be.false;
  });

  describe('connection check', () => {
    const CONNECTION_CHECK_URL = /\/services\/data\/v\d+\.\d+$/;
    let connectionChecks: string[];
    let failConnectionCheckWith: Error | undefined;

    beforeEach(async () => {
      connectionChecks = [];
      failConnectionCheckWith = undefined;
      await $$.stubAuths(testOrg);
      $$.fakeConnectionRequest = (request) => {
        const url = typeof request === 'string' ? request : ensureString(ensureJsonMap(request).url);
        if (!CONNECTION_CHECK_URL.test(url)) return Promise.resolve({});
        connectionChecks.push(url);
        return failConnectionCheckWith ? Promise.reject(failConnectionCheckWith) : Promise.resolve({});
      };
    });

    it('gets non-scratch org connectedStatus from one connection check', async () => {
      const result = await OrgDisplayCommand.run(['--json', '--target-org', testOrg.username]);

      expect(result.connectedStatus).to.equal('Connected');
      expect(connectionChecks).to.have.lengthOf(1);
    });

    it('reports why a non-scratch org is not connected and warns', async () => {
      failConnectionCheckWith = new Error('bad auth');

      const result = await OrgDisplayCommand.run(['--json', '--target-org', testOrg.username]);

      expect(result.connectedStatus).to.equal('bad auth');
      expect(sfCommandUxStubs.warn.getCalls().flatMap((c) => c.args)).to.deep.equal(['unable to refresh auth for org']);
    });

    it('sends no connection check when the org host does not resolve', async () => {
      // with the API version known, creating the connection does not wait for the host
      await $$.stubConfig({ 'org-api-version': '60.0' });
      (Connection.prototype.isResolvable as sinon.SinonStub).rejects(
        new SfError('The org cannot be found', 'DomainNotFoundError')
      );

      const result = await OrgDisplayCommand.run(['--json', '--target-org', testOrg.username]);

      expect(result.connectedStatus).to.equal('DomainNotFoundError');
      expect(connectionChecks).to.deep.equal([]);
      expect(sfCommandUxStubs.warn.getCalls().flatMap((c) => c.args)).to.include('unable to refresh auth for org');
    });

    it('does not let --api-version change connectedStatus', async () => {
      $$.fakeConnectionRequest = (request) => {
        const url = typeof request === 'string' ? request : ensureString(ensureJsonMap(request).url);
        return url.endsWith('/v99.0') ? Promise.reject(new Error('no such version')) : Promise.resolve({});
      };

      const result = await OrgDisplayCommand.run(['--json', '--target-org', testOrg.username, '--api-version', '99.0']);

      expect(result.connectedStatus).to.equal('Connected');
    });
  });

  it('handles properly when username is an accessToken?');
  it('displays scratch-org-only properties for scratch orgs');
  it('displays no scratch-org-only properties for non-scratch orgs');

  describe('SF_TEMP_SHOW_SECRETS env var has no effect', () => {
    const SHOW_TOKENS_ENV = 'SF_TEMP_SHOW_SECRETS';

    beforeEach(() => {
      process.env[SHOW_TOKENS_ENV] = 'true';
    });

    afterEach(() => {
      delete process.env[SHOW_TOKENS_ENV];
    });

    it('still redacts the access token', async () => {
      await $$.stubAuths(testOrg);
      const result = await OrgDisplayCommand.run(['--json', '--targetusername', testOrg.username]);
      expect(result.accessToken).to.include('[REDACTED]');
    });

    it('still redacts the sfdx auth url when --verbose and refresh token exist', async () => {
      testOrg.refreshToken = refreshToken;
      await $$.stubAuths(testOrg);
      const result = await OrgDisplayCommand.run(['--json', '--targetusername', testOrg.username, '--verbose']);
      expect(result.sfdxAuthUrl).to.include('[REDACTED]');
      expect(result.sfdxAuthUrl).to.not.include(refreshToken);
    });

    it('still redacts the password when one exists', async () => {
      testOrg.password = 'somepassword';
      await $$.stubAuths(testOrg);
      const result = await OrgDisplayCommand.run(['--json', '--targetusername', testOrg.username]);
      expect(result.password).to.include('[REDACTED]');
      expect(result.password).to.not.equal('somepassword');
    });

    it('does not emit any SF_TEMP_SHOW_SECRETS or removal warning', async () => {
      await $$.stubAuths(testOrg);
      await OrgDisplayCommand.run(['--targetusername', testOrg.username]);
      const warnCalls = sfCommandUxStubs.warn.getCalls().flatMap((c) => c.args);
      expect(warnCalls.some((w) => typeof w === 'string' && w.includes('SF_TEMP_SHOW_SECRETS'))).to.be.false;
      expect(warnCalls.some((w) => typeof w === 'string' && w.includes('will be removed'))).to.be.false;
    });
  });
});
