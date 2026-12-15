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
/* eslint-disable @typescript-eslint/no-unsafe-member-access */
import fs from 'node:fs/promises';
import { expect } from 'chai';
import sinon from 'sinon';
import { AuthInfo, ConfigAggregator, Connection, Org, SfError } from '@salesforce/core';
import { stubMethod } from '@salesforce/ts-sinon';
import { OrgListUtil } from '../../src/shared/orgListUtil.js';
import utils from '../../src/shared/utils.js';

const orgAuthConfigFields = {
  username: 'gaz@foo.org',
  expirationDate: '2099-03-30T00:00:00.000Z',
  devHubUsername: 'devhub@testOrg.com',
  accessToken: '123456abc',
  refreshToken: 'axb123',
  clientSecret: '123455',
  orgId: '00Dxx0000000000',
};

const orgScratchOrgInfo = {
  SignupUsername: orgAuthConfigFields.username,
  OrgName: 'Baz',
  CreatedDate: '2017-04-11T17:58:43.000+0000',
  CreatedBy: 'SRV',
  Edition: 'Developer',
  ScratchOrg: orgAuthConfigFields.orgId,
  Status: 'Active',
};

const expiredAuthConfigFields = {
  username: 'test@foo.org',
  expirationDate: '2019-03-30T00:00:00.000Z',
  devHubUsername: 'devhub@testOrg.com',
  accessToken: '121abc',
  refreshToken: 'test123',
  clientSecret: '121',
  orgId: '00Dxx0000000001',
};

const expiredOrgScratchOrgInfo = {
  SignupUsername: expiredAuthConfigFields.username,
  OrgName: 'Baz',
  CreatedDate: '2017-04-11T17:58:43.000+0000',
  CreatedBy: 'SRV',
  Edition: 'Developer',
  ScratchOrg: expiredAuthConfigFields.orgId,
  Status: 'Expired',
};

const expiredAuthConfig = {
  getFields: () => expiredAuthConfigFields,
  getConnectionOptions: () => ({ accessToken: '00D!XX' }),
  isJwt: () => false,
  isOauth: () => false,
  getUsername: () => expiredAuthConfigFields.username,
};

const orgAuthConfig = {
  getFields: () => orgAuthConfigFields,
  getConnectionOptions: () => ({ accessToken: '00D!XX' }),
  isJwt: () => false,
  isOauth: () => false,
  getUsername: () => orgAuthConfigFields.username,
};

const devHubConfigFields = {
  username: 'foo@example.com',
  orgId: '00Dxx0000000002',
  isDevHub: false, // we want to simulate updating this as part of the flow
};

const devHubConfig = {
  getFields: () => devHubConfigFields,
  getConnectionOptions: () => ({ accessToken: '00D!XX' }),
  isJwt: () => false,
  isOauth: () => false,
  getUsername: () => devHubConfigFields.username,
};
const fileNames = ['gaz@foo.org', 'test@org.com'];

describe('orgListUtil tests', () => {
  const spies = new Map();
  let retrieveScratchOrgInfoFromDevHubStub: sinon.SinonStub;
  let readAuthFiles: sinon.SinonStub;
  let save: sinon.SinonStub;
  let orgCreate: sinon.SinonStub;
  let refreshAuth: sinon.SinonStub;
  let connectionCreate: sinon.SinonStub;
  let query: sinon.SinonStub;
  let getPropertyValue: sinon.SinonStub;
  let isResolvable: sinon.SinonStub;
  let retrieveMaxApiVersion: sinon.SinonStub;
  const sandbox = sinon.createSandbox();
  const waitFor = async (stub: sinon.SinonStub): Promise<boolean> => {
    for (let i = 0; i < 20 && !stub.called; i++) {
      // eslint-disable-next-line no-await-in-loop
      await new Promise((resolve) => setImmediate(resolve));
    }
    return stub.called;
  };

  describe('readLocallyValidatedMetaConfigsGroupedByOrgType', () => {
    afterEach(() => spies.clear());

    beforeEach(() => {
      save = sandbox.stub().resolves();
      sandbox.stub(AuthInfo, 'create').resolves({ save } as unknown as AuthInfo);
      query = sandbox.stub().resolves({ records: [] });
      isResolvable = sandbox.stub().resolves(true);
      retrieveMaxApiVersion = sandbox.stub().resolves('68.0');
      connectionCreate = stubMethod(sandbox, Connection, 'create').resolves({
        isResolvable,
        retrieveMaxApiVersion,
      });
      getPropertyValue = sandbox.stub().returns(undefined);

      readAuthFiles = stubMethod(sandbox, OrgListUtil, 'readAuthFiles').resolves([
        orgAuthConfig,
        expiredAuthConfig,
        devHubConfig,
      ]);
      orgCreate = stubMethod(sandbox, Org, 'create').resolves(Org.prototype);
      stubMethod(sandbox, Org.prototype, 'getConnection').returns({ query });
      refreshAuth = stubMethod(sandbox, Org.prototype, 'refreshAuth').resolves();
      stubMethod(sandbox, Org.prototype, 'getField').returns(undefined);
      stubMethod(sandbox, Org.prototype, 'getUsername').returns(devHubConfigFields.username);
      retrieveScratchOrgInfoFromDevHubStub = stubMethod(
        sandbox,
        OrgListUtil,
        'retrieveScratchOrgInfoFromDevHub'
      ).resolves([orgScratchOrgInfo, expiredOrgScratchOrgInfo]);

      spies.set('reduceScratchOrgInfo', sandbox.spy(OrgListUtil, 'reduceScratchOrgInfo'));
      stubMethod(sandbox, ConfigAggregator, 'create').resolves({
        getConfig: () => ({
          defaultusername: orgAuthConfigFields.username,
          defaultdevhubusername: devHubConfigFields.username,
        }),
        getPropertyValue,
      });

      stubMethod(sandbox, fs, 'stat').resolves({ atime: 'test' });

      sandbox.stub(utils, 'getAliasByUsername').withArgs('gaz@foo.org').resolves('gaz');
    });

    afterEach(() => {
      sandbox.restore();
    });

    it('readLocallyValidatedMetaConfigsGroupedByOrgType', async () => {
      const orgs = await OrgListUtil.readLocallyValidatedMetaConfigsGroupedByOrgType(fileNames, false);
      expect(orgs.nonScratchOrgs.every((nonScratchOrg) => nonScratchOrg.connectedStatus !== undefined)).to.be.true;
      expect(orgs.scratchOrgs.length).to.equal(2);
      expect(orgs.scratchOrgs[0]).to.haveOwnProperty('username').to.equal('gaz@foo.org');
      expect(orgs.nonScratchOrgs.length).to.equal(1);
      expect(retrieveScratchOrgInfoFromDevHubStub.calledOnce).to.be.true;
    });

    it('skipconnectionstatus', async () => {
      const orgs = await OrgListUtil.readLocallyValidatedMetaConfigsGroupedByOrgType(fileNames, true);

      // we didn't check the status, so the hub is still not known to be a devhub
      expect(orgs.nonScratchOrgs[0].isDevHub).to.be.false;

      expect(orgs.nonScratchOrgs.every((nonScratchOrg) => nonScratchOrg.connectedStatus === undefined)).to.be.true;

      expect(refreshAuth.called).to.be.false;
      expect(query.called).to.be.false;
    });

    it('skipconnectionstatus with default', async () => {
      const orgs = await OrgListUtil.readLocallyValidatedMetaConfigsGroupedByOrgType(fileNames);
      expect(orgs.nonScratchOrgs.every((org) => org.connectedStatus !== undefined)).to.be.true;
      expect(orgs.other.every((org) => org.connectedStatus !== undefined)).to.be.true;
      expect(orgs.sandboxes.every((org) => org.connectedStatus !== undefined)).to.be.true;

      expect(refreshAuth.called).to.be.true;
    });

    it('should omit sensitive information and catergorise active and non-active scracth orgs', async () => {
      const orgs = await OrgListUtil.readLocallyValidatedMetaConfigsGroupedByOrgType(fileNames, false);

      expect(orgs.scratchOrgs[0]).to.not.haveOwnProperty('clientSecret');
      expect(orgs.scratchOrgs[1]).to.not.haveOwnProperty('clientSecret');
      expect(orgs.scratchOrgs[0]).to.not.haveOwnProperty('refreshToken');
      expect(orgs.scratchOrgs[1]).to.not.haveOwnProperty('refreshToken');
    });

    it('should execute queries to check for org information if --verbose is used', async () => {
      await OrgListUtil.readLocallyValidatedMetaConfigsGroupedByOrgType(fileNames, true);
      expect(retrieveScratchOrgInfoFromDevHubStub.calledOnce).to.be.true;
      expect(spies.get('reduceScratchOrgInfo').calledOnce).to.be.true;
    });

    it('execute queries should add information to grouped orgs', async () => {
      const orgGroups = await OrgListUtil.readLocallyValidatedMetaConfigsGroupedByOrgType(fileNames, true);
      expect(retrieveScratchOrgInfoFromDevHubStub.calledOnce).to.be.true;
      expect(spies.get('reduceScratchOrgInfo').calledOnce).to.be.true;
      expect(orgGroups.scratchOrgs[0].signupUsername).to.equal(orgAuthConfigFields.username);
      expect(orgGroups.scratchOrgs[0]).to.include.keys([
        'signupUsername',
        'createdBy',
        'createdDate',
        'devHubOrgId',
        'orgName',
        'edition',
        'status',
        'expirationDate',
        'isExpired',
      ]);
    });

    it('handles connection errors for non-scratch orgs', async () => {
      // the dev hub query succeeds, but the org is not connected, so the result must be ignored
      refreshAuth.rejects({ message: 'bad auth' });

      const orgGroups = await OrgListUtil.readLocallyValidatedMetaConfigsGroupedByOrgType(fileNames, false);
      expect(orgGroups.nonScratchOrgs).to.have.length(1);
      expect(orgGroups.nonScratchOrgs[0].connectedStatus).to.equal('bad auth');
      expect(orgGroups.nonScratchOrgs[0].isDevHub).to.be.false;
      expect(save.called).to.be.false;
    });

    it('handles html responses for non-scratch orgs under maintenance', async () => {
      refreshAuth.rejects({
        message: `<html>
  <body>
  <center>
    <table bgcolor="white" cellpadding="0" cellspacing="0" width="758">
      <tbody>
      <tr>
        <td><span style="font-family: Verdana; font-size: medium; font-weight: bold;">We are down for maintenance.</span><br><br>Sorry for the inconvenience. We'll be back shortly.</td><br>
      </tr>
      </tbody>
    </table>
  </center>
  </body>
  </html>`,
      });

      const orgGroups = await OrgListUtil.readLocallyValidatedMetaConfigsGroupedByOrgType(fileNames, false);
      expect(orgGroups.nonScratchOrgs).to.have.length(1);
      expect(orgGroups.nonScratchOrgs[0].connectedStatus).to.equal('Down (Maintenance)');
    });

    it('handles html responses for deactivated/expired non-scratch orgs', async () => {
      refreshAuth.rejects({
        message: `
<!DOCTYPE HTML>
<html lang=en-US>

<head>
    <meta charset=UTF-8>
    <title>Error Page</title>
    <style>
        /*! normalize.css v3.0.2 | MIT License | git.io/normalize */          html {             font-family: sans-serif;             -ms-text-size-adjust: 100%;             -webkit-text-size-adjust: 100%         }          body {             margin: 0         }          article,         aside,         details,         figcaption,         figure,         footer,         header,         hgroup,   …if (result.success === hostnames.length) {       clearInterval(interval);       success();       return;     }      if (Date.now() - startTime > totalThresholdDelay) {       clearInterval(interval);       failure();       return;     }      for (var i = 0; i < hostnames.length; i++) {       if (result["host" + i] === undefined) {         result["host" + i] = false;       }       if (!result["host" + i]) {         test(i);       }     }   }, retry); }  start(hosts);  </script> </body> </html>
`,
      });

      const orgGroups = await OrgListUtil.readLocallyValidatedMetaConfigsGroupedByOrgType(fileNames, false);
      expect(orgGroups.nonScratchOrgs).to.have.length(1);
      expect(orgGroups.nonScratchOrgs[0].connectedStatus).to.equal('Bad Response');
    });

    it('handles auth file problems for non-scratch orgs', async () => {
      orgCreate.rejects({ message: 'bad file' });

      const orgGroups = await OrgListUtil.readLocallyValidatedMetaConfigsGroupedByOrgType(fileNames, false);
      expect(orgGroups.nonScratchOrgs).to.have.length(1);
      expect(orgGroups.nonScratchOrgs[0].connectedStatus).to.equal('bad file');
    });

    describe('API version lookup', () => {
      it('checks the connection without waiting for the version lookup', async () => {
        let finishLookup = (): void => {};
        retrieveMaxApiVersion.returns(new Promise<void>((resolve) => (finishLookup = resolve)));

        const pending = OrgListUtil.determineConnectedStatusForNonScratchOrg('gaz@foo.org');
        const checkedBeforeLookup = await waitFor(refreshAuth);
        finishLookup();
        expect(await pending).to.equal('Connected');
        expect(checkedBeforeLookup).to.be.true;
      });

      it('sends nothing to the org until its host resolves', async () => {
        let resolveHost = (): void => {};
        isResolvable.returns(new Promise<void>((resolve) => (resolveHost = resolve)));

        const pending = OrgListUtil.determineConnectedStatusForNonScratchOrg('gaz@foo.org');
        const sentBeforeResolve = await waitFor(refreshAuth);
        const orgCreatedBeforeResolve = orgCreate.called;
        resolveHost();
        expect(await pending).to.equal('Connected');
        expect([sentBeforeResolve, orgCreatedBeforeResolve]).to.deep.equal([false, false]);
      });

      it('looks up the API version once when org-api-version is not set', async () => {
        await OrgListUtil.determineConnectedStatusForNonScratchOrg('gaz@foo.org');
        expect(retrieveMaxApiVersion.callCount).to.equal(1);
      });

      it('checks the connection at the org-api-version, without a version lookup, when it is set', async () => {
        getPropertyValue.withArgs('org-api-version').returns('58.0');
        expect(await OrgListUtil.determineConnectedStatusForNonScratchOrg('gaz@foo.org')).to.equal('Connected');
        expect(connectionCreate.firstCall.args[0]).to.nested.include({ 'connectionOptions.version': '58.0' });
        expect(retrieveMaxApiVersion.called).to.be.false;
      });

      it('checks the connection at API version 51.0 when org-api-version is not set', async () => {
        await OrgListUtil.determineConnectedStatusForNonScratchOrg('gaz@foo.org');
        expect(connectionCreate.firstCall.args[0]).to.nested.include({ 'connectionOptions.version': '51.0' });
      });

      it('waits for the version lookup before returning for an org with a dev hub', async () => {
        (Org.prototype.getField as sinon.SinonStub).withArgs(Org.Fields.DEV_HUB_USERNAME).returns('hub@foo.org');
        let finishLookup = (): void => {};
        retrieveMaxApiVersion.returns(new Promise<void>((resolve) => (finishLookup = resolve)));
        let settled = false;

        const pending = OrgListUtil.determineConnectedStatusForNonScratchOrg('gaz@foo.org').then((status) => {
          settled = true;
          return status;
        });
        await waitFor(retrieveMaxApiVersion);
        const settledBeforeLookup = settled;
        finishLookup();
        expect([await pending, settledBeforeLookup, refreshAuth.called]).to.deep.equal([undefined, false, false]);
      });

      it('reports a host that does not resolve without checking the connection', async () => {
        isResolvable.rejects(new SfError('The org cannot be found', 'DomainNotFoundError'));
        expect(await OrgListUtil.determineConnectedStatusForNonScratchOrg('gaz@foo.org')).to.equal(
          'DomainNotFoundError'
        );
        expect(refreshAuth.called).to.be.false;
      });

      it('reports the org as connected when the version lookup fails', async () => {
        retrieveMaxApiVersion.rejects(new Error('version lookup failed'));
        expect(await OrgListUtil.determineConnectedStatusForNonScratchOrg('gaz@foo.org')).to.equal('Connected');
      });
    });

    describe('dev hub check', () => {
      it('marks a connected org that can query ScratchOrgInfo as a dev hub and saves it', async () => {
        const orgGroups = await OrgListUtil.readLocallyValidatedMetaConfigsGroupedByOrgType(fileNames, false);
        expect(orgGroups.nonScratchOrgs[0]).to.include({ connectedStatus: 'Connected', isDevHub: true });
        expect(save.args).to.deep.equal([[{ isDevHub: true }]]);
      });

      it('saves isDevHub false for a connected org without ScratchOrgInfo', async () => {
        query.rejects({ errorCode: 'INVALID_TYPE' });

        const orgGroups = await OrgListUtil.readLocallyValidatedMetaConfigsGroupedByOrgType(fileNames, false);
        expect(orgGroups.nonScratchOrgs[0]).to.include({ connectedStatus: 'Connected', isDevHub: false });
        expect(save.args).to.deep.equal([[{ isDevHub: false }]]);
      });

      it('reports isDevHub false when saving the result fails', async () => {
        save.rejects(new Error('cannot write auth file'));

        const orgGroups = await OrgListUtil.readLocallyValidatedMetaConfigsGroupedByOrgType(fileNames, false);
        expect(orgGroups.nonScratchOrgs[0]).to.include({ connectedStatus: 'Connected', isDevHub: false });
      });

      it('does not query an org already known to be a dev hub', async () => {
        readAuthFiles.resolves([
          orgAuthConfig,
          expiredAuthConfig,
          { ...devHubConfig, getFields: () => ({ ...devHubConfigFields, isDevHub: true }) },
        ]);

        const orgGroups = await OrgListUtil.readLocallyValidatedMetaConfigsGroupedByOrgType(fileNames, false);
        expect(orgGroups.nonScratchOrgs[0]).to.include({ connectedStatus: 'Connected', isDevHub: true });
        expect(query.called).to.be.false;
        expect(save.called).to.be.false;
      });

      it('starts the dev hub query before the connection check finishes', async () => {
        let finishRefresh = (): void => {};
        refreshAuth.returns(new Promise<void>((resolve) => (finishRefresh = resolve)));

        const pending = OrgListUtil.readLocallyValidatedMetaConfigsGroupedByOrgType(fileNames, false);
        const queriedBeforeRefresh = await waitFor(query);
        finishRefresh();
        await pending;
        expect(queriedBeforeRefresh).to.be.true;
      });
    });

    describe('secret redaction', () => {
      it('redacts access tokens in nonScratchOrgs', async () => {
        const orgs = await OrgListUtil.readLocallyValidatedMetaConfigsGroupedByOrgType(fileNames, false);
        expect(orgs.nonScratchOrgs[0].accessToken).to.include('[REDACTED]');
      });

      it('redacts access tokens in scratchOrgs', async () => {
        const orgs = await OrgListUtil.readLocallyValidatedMetaConfigsGroupedByOrgType(fileNames, false);
        for (const org of orgs.scratchOrgs) {
          expect(org.accessToken).to.include('[REDACTED]');
        }
      });

      it('redacts access tokens in devHubs', async () => {
        const orgs = await OrgListUtil.readLocallyValidatedMetaConfigsGroupedByOrgType(fileNames, false);
        for (const org of orgs.devHubs) {
          expect(org.accessToken).to.include('[REDACTED]');
        }
      });

      it('redacts the tokens and removes the client secret of linked client apps', async () => {
        const clientApps = {
          myApp: {
            clientId: 'my-client-id',
            clientSecret: 'app-secret',
            accessToken: 'app-access-token',
            refreshToken: 'app-refresh-token',
            oauthFlow: 'web',
          },
        };
        readAuthFiles.resolves([
          { ...orgAuthConfig, getFields: () => ({ ...orgAuthConfigFields, clientApps }) },
          expiredAuthConfig,
          { ...devHubConfig, getFields: () => ({ ...devHubConfigFields, clientApps }) },
        ]);
        const orgs = await OrgListUtil.readLocallyValidatedMetaConfigsGroupedByOrgType(fileNames, false);
        const output = JSON.stringify(orgs);
        for (const secret of ['app-secret', 'app-access-token', 'app-refresh-token']) {
          expect(output).to.not.include(secret);
        }
        for (const org of [...orgs.scratchOrgs, ...orgs.nonScratchOrgs].filter((o) => o.clientApps)) {
          expect(org.clientApps?.myApp).to.deep.equal({
            clientId: 'my-client-id',
            oauthFlow: 'web',
            accessToken: '[REDACTED] Client app tokens are not shown',
            refreshToken: '[REDACTED] Client app tokens are not shown',
          });
        }
        expect([...orgs.scratchOrgs, ...orgs.nonScratchOrgs].filter((o) => o.clientApps)).to.have.length(2);
      });
    });

    describe('SF_TEMP_SHOW_SECRETS env var has no effect', () => {
      const SHOW_TOKENS_ENV = 'SF_TEMP_SHOW_SECRETS';

      beforeEach(() => {
        process.env[SHOW_TOKENS_ENV] = 'true';
      });

      afterEach(() => {
        delete process.env[SHOW_TOKENS_ENV];
      });

      it('still redacts access tokens in scratchOrgs', async () => {
        const orgs = await OrgListUtil.readLocallyValidatedMetaConfigsGroupedByOrgType(fileNames, false);
        for (const org of orgs.scratchOrgs) {
          expect(org.accessToken).to.include('[REDACTED]');
        }
      });
    });
  });

  describe('auth file reading tests', () => {
    // mock reading 2 org files
    beforeEach(() => {
      stubMethod(sandbox, fs, 'readdir').resolves(['00D000000000000001.json', '00D000000000000002.json']);
    });

    afterEach(() => {
      sandbox.restore();
    });

    it('will return an org with userId without an org file', async () => {
      stubMethod(sandbox, AuthInfo, 'create').resolves({
        getFields: () => ({ ...orgAuthConfigFields, userId: '005xxxxxxxxxxxxx', orgId: '00D000000000000003' }),
        getConnectionOptions: () => ({ accessToken: orgAuthConfigFields.accessToken }),
        isJwt: () => false,
        isOauth: () => false,
        getUsername: () => orgAuthConfigFields.username,
      });
      const authFiles = await OrgListUtil.readAuthFiles([`${orgAuthConfigFields.username}.json`]);
      expect(authFiles.length).to.equal(1);
      expect(authFiles[0].getFields()).to.have.property('username').equals(orgAuthConfigFields.username);
    });

    it('will return an org with userId with an org file where the userid is primary', async () => {
      stubMethod(sandbox, AuthInfo, 'create').resolves({
        getFields: () => ({ ...orgAuthConfigFields, userId: '005xxxxxxxxxxxxx', orgId: '00D000000000000001' }),
        getConnectionOptions: () => ({ accessToken: orgAuthConfigFields.accessToken }),
        isJwt: () => false,
        isOauth: () => false,
        getUsername: () => orgAuthConfigFields.username,
      });
      stubMethod(sandbox, fs, 'readFile').resolves(
        JSON.stringify({
          usernames: [orgAuthConfigFields.username, 'secondary@user.test'],
        })
      );
      const authFiles = await OrgListUtil.readAuthFiles([`${orgAuthConfigFields.username}.json`]);
      expect(authFiles.length).to.equal(1);
      expect(authFiles[0].getFields()).to.have.property('username').equals(orgAuthConfigFields.username);
    });

    it('will NOT return an org with userId with an org file where the userid is NOT listed', async () => {
      stubMethod(sandbox, AuthInfo, 'create').resolves({
        getFields: () => ({ ...orgAuthConfigFields, userId: '005xxxxxxxxxxxxx', orgId: '00D000000000000001' }),
        getConnectionOptions: () => ({ accessToken: orgAuthConfigFields.accessToken }),
        isJwt: () => false,
        isOauth: () => false,
        getUsername: () => orgAuthConfigFields.username,
      });
      stubMethod(sandbox, fs, 'readFile').resolves('{"usernames":["secondary@user.test"]}');
      const authFiles = await OrgListUtil.readAuthFiles([`${orgAuthConfigFields.username}.json`]);
      expect(authFiles.length).to.equal(0);
    });

    it('will NOT return an org with userId with an org file where the userid is listed but not first', async () => {
      stubMethod(sandbox, AuthInfo, 'create').resolves({
        getFields: () => ({ ...orgAuthConfigFields, userId: '005xxxxxxxxxxxxx', orgId: '00D000000000000001' }),
        getConnectionOptions: () => ({ accessToken: orgAuthConfigFields.accessToken }),
        isJwt: () => false,
        isOauth: () => false,
        getUsername: () => orgAuthConfigFields.username,
      });
      stubMethod(sandbox, fs, 'readFile').resolves(
        JSON.stringify({
          usernames: ['secondary@user.test', orgAuthConfigFields.username],
        })
      );
      const authFiles = await OrgListUtil.readAuthFiles([`${orgAuthConfigFields.username}.json`]);
      expect(authFiles.length).to.equal(0);
    });
  });
});
