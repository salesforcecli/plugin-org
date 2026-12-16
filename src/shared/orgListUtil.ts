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

import { basename, join } from 'node:path';
import fs from 'node:fs/promises';

import {
  Org,
  AuthInfo,
  Connection,
  Global,
  Logger,
  Messages,
  SfError,
  trimTo15,
  ConfigAggregator,
  OrgConfigProperties,
} from '@salesforce/core';
import type { Record } from '@jsforce/jsforce-node';
import { omit } from '@salesforce/kit';
import { isObject } from '@salesforce/ts-types';
import utils, { isDefined } from './utils.js';
import type {
  ScratchOrgInfoSObject,
  ExtendedAuthFields,
  ExtendedAuthFieldsScratch,
  FullyPopulatedScratchOrgFields,
  AuthFieldsFromFS,
} from './orgTypes.js';

Messages.importMessagesDirectoryFromMetaUrl(import.meta.url);
const secretsMessages = Messages.loadMessages('@salesforce/plugin-org', 'secrets-redacted');

type OrgGroups = {
  nonScratchOrgs: ExtendedAuthFields[];
  scratchOrgs: ExtendedAuthFieldsScratch[];
};

type OrgGroupsFullyPopulated = {
  nonScratchOrgs: ExtendedAuthFields[];
  scratchOrgs: FullyPopulatedScratchOrgFields[];
  other: ExtendedAuthFields[];
  sandboxes: ExtendedAuthFields[];
  devHubs: ExtendedAuthFields[];
};

type ExtendedScratchOrgInfo = Record &
  ScratchOrgInfoSObject & {
    // extra property populated by this command by resolving the devHubUsername to a devHubUsername
    devHubOrgId: string;
  };

export class OrgListUtil {
  private static logger: Logger;

  public static async retrieveLogger(): Promise<Logger> {
    if (!OrgListUtil.logger) {
      OrgListUtil.logger = await Logger.child('OrgListUtil');
    }
    return OrgListUtil.logger;
  }

  /**
   * This method takes all locally configured orgs and organizes them into the following buckets:
   * { nonScratchOrgs: [{}], scratchOrgs: [{}] }
   * the scratchOrgInfo query.
   *
   * @param {string[]|null} userFilenames- an array of strings that are validated against the server.
   * @param {object} flags - the result of this.flags on an sfdx command
   */
  public static async readLocallyValidatedMetaConfigsGroupedByOrgType(
    userFilenames: string[],
    skipConnection = false
  ): Promise<OrgGroupsFullyPopulated> {
    const contents = await OrgListUtil.readAuthFiles(userFilenames);
    const orgs = await OrgListUtil.groupOrgs(contents);

    // parallelize two very independent operations
    const [nonScratchOrgs, scratchOrgs] = await Promise.all([
      Promise.all(
        orgs.nonScratchOrgs.map(async (fields) => {
          if (!skipConnection && fields.username) {
            // skip completely if we're skipping the connection
            const { connectedStatus, isDevHub } = await OrgListUtil.determineConnectedStatusAndDevHub(
              fields.username,
              // activating DevHub setting is irreversible so don't waste time checking any org we already know is a hub
              { checkDevHub: !fields.isDevHub }
            );
            fields.connectedStatus = connectedStatus;
            if (isDevHub !== undefined) {
              fields.isDevHub = isDevHub;
            }
          }
          return fields;
        })
      ),

      OrgListUtil.processScratchOrgs(orgs.scratchOrgs),
    ]);

    const redactSecrets = <T extends { accessToken?: string; password?: string }>(org: T): T => ({
      ...org,
      accessToken: secretsMessages.getMessage('redacted.accessToken'),
      password: org.password ? secretsMessages.getMessage('redacted.userPassword') : undefined,
    });

    const redactedNonScratchOrgs = nonScratchOrgs.map(redactSecrets);
    const redactedScratchOrgs = scratchOrgs.map(redactSecrets);

    return {
      nonScratchOrgs: redactedNonScratchOrgs,
      scratchOrgs: redactedScratchOrgs,
      sandboxes: redactedNonScratchOrgs.filter(sandboxFilter),
      other: redactedNonScratchOrgs.filter(regularOrgFilter),
      devHubs: redactedNonScratchOrgs.filter(devHubFilter),
    };
  }

  /**
   * Organizes the scratchOrgs by DevHub to optimize calls to retrieveScratchOrgInfoFromDevHub(), then calls reduceScratchOrgInfo()
   *
   * @param {ExtendedAuthFields[]} scratchOrgs- an array of strings that are validated against the server.
   * @returns the same scratch org list, but with updated information from the server.
   */
  public static async processScratchOrgs(
    scratchOrgs: ExtendedAuthFieldsScratch[]
  ): Promise<FullyPopulatedScratchOrgFields[]> {
    const orgIdsGroupedByDevHub = new Map<string, string[]>();
    scratchOrgs.forEach((fields) => {
      orgIdsGroupedByDevHub.set(
        fields.devHubUsername,
        (orgIdsGroupedByDevHub.get(fields.devHubUsername) ?? []).concat([trimTo15(fields.orgId)])
      );
    });
    const updatedContents = (
      await Promise.all(
        Array.from(orgIdsGroupedByDevHub).map(([devHubUsername, orgIds]) =>
          OrgListUtil.retrieveScratchOrgInfoFromDevHub(devHubUsername, orgIds)
        )
      )
    ).reduce((accumulator, iterator) => [...accumulator, ...iterator], []);

    return OrgListUtil.reduceScratchOrgInfo(updatedContents, scratchOrgs);
  }

  /**
   * Used to retrieve authInfo of the auth files
   *
   * @param fileNames All the filenames in the global hidden folder
   */
  public static async readAuthFiles(fileNames: string[]): Promise<AuthInfo[]> {
    // Ensure that the Global.SFDX_DIR exists
    // https://github.com/forcedotcom/cli/issues/2222
    await fs.mkdir(Global.SFDX_DIR, { recursive: true });

    const orgFileNames = (await fs.readdir(Global.SFDX_DIR)).filter((filename: string) =>
      filename.match(/^00D.{15}\.json$/g)
    );

    // Get default org configuration to always include it even if it's a secondary user
    const configAggregator = await ConfigAggregator.create();
    const defaultOrg = configAggregator.getPropertyValue(OrgConfigProperties.TARGET_ORG);

    const allAuths: Array<AuthInfo | undefined> = await Promise.all(
      fileNames.map(async (fileName) => {
        try {
          const orgUsername = basename(fileName, '.json');
          const auth = await AuthInfo.create({ username: orgUsername });

          const userId = auth?.getFields().userId;

          // no userid?  Definitely an org primary user
          if (!userId) {
            return auth;
          }
          const orgId = auth.getFields().orgId;
          if (!orgId) {
            throw new SfError('No orgId found in auth file');
          }
          const orgFileName = `${orgId}.json`;
          // if userId, it could be created from password:generate command.  If <orgId>.json doesn't exist, it's also not a secondary user auth file
          if (orgId && !orgFileNames.includes(orgFileName)) {
            return auth;
          }
          // Theory: within <orgId>.json, if the userId is the first entry, that's the primary username.
          if (orgFileNames.includes(orgFileName)) {
            const orgFileContent = JSON.parse(await fs.readFile(join(Global.SFDX_DIR, orgFileName), 'utf8')) as {
              usernames: string[];
            };
            const usernames = orgFileContent.usernames;

            // Always include the default org, even if it's a secondary user
            if (defaultOrg === auth.getFields().username) {
              return auth;
            }

            // Otherwise, only include primary users (first in the usernames array)
            if (usernames && usernames[0] === auth.getFields().username) {
              return auth;
            }
          }
        } catch (error) {
          const err = error as SfError;
          const logger = await OrgListUtil.retrieveLogger();
          logger.warn(`Problem reading file: ${fileName} skipping`);
          logger.warn(err.message);
        }
      })
    );
    return allAuths.filter(isDefined);
  }

  /**
   * Helper to group orgs by {scratchOrg, nonScratchOrgs}
   * Also identifies which are default orgs from config
   *
   * @param {object} contents -The authinfo retrieved from the auth files
   * @param {string[]} excludeProperties - properties to exclude from the grouped configs ex. ['refreshToken', 'clientSecret']
   * @private
   */
  public static async groupOrgs(authInfos: AuthInfo[]): Promise<OrgGroups> {
    const configAggregator = await ConfigAggregator.create();

    const results = await Promise.all(
      authInfos.map(async (authInfo): Promise<ExtendedAuthFields | ExtendedAuthFieldsScratch> => {
        // for (const authInfo of authInfos) {
        let currentValue: AuthFieldsFromFS;
        try {
          // we're going to assert that these have a username/orgId because they came from the auth files
          currentValue = removeRestrictedInfoFromConfig(authInfo.getFields(true) as AuthFieldsFromFS);
        } catch {
          const logger = await OrgListUtil.retrieveLogger();
          logger.warn(`Error decrypting ${authInfo.getUsername()}`);
          currentValue = removeRestrictedInfoFromConfig(authInfo.getFields() as AuthFieldsFromFS);
        }

        const [alias, lastUsed] = await Promise.all([
          utils.getAliasByUsername(currentValue.username),
          fs.stat(join(Global.SFDX_DIR, `${currentValue.username}.json`)),
        ]);

        return {
          ...identifyDefaultOrgs({ ...currentValue, alias }, configAggregator),
          lastUsed: lastUsed.atime,
          alias,
        };
      })
    );

    return {
      scratchOrgs: results.filter((result) => 'expirationDate' in result),
      nonScratchOrgs: results.filter((result) => !('expirationDate' in result)),
    };
  }

  public static async retrieveScratchOrgInfoFromDevHub(
    devHubUsername: string,
    orgIdsToQuery: string[]
  ): Promise<ExtendedScratchOrgInfo[]> {
    const fields = [
      'CreatedDate',
      'Edition',
      'Status',
      'ExpirationDate',
      'Namespace',
      'OrgName',
      'CreatedBy.Username',
      'SignupUsername',
      'LoginUrl',
      'ScratchOrg',
    ];

    try {
      const devHubOrg = await Org.create({ aliasOrUsername: devHubUsername });
      const conn = devHubOrg.getConnection();
      const data = await conn
        .sobject('ScratchOrgInfo')
        .find<ExtendedScratchOrgInfo>({ ScratchOrg: { $in: orgIdsToQuery } }, fields);
      return data.map((org) => ({
        ...org,
        devHubOrgId: devHubOrg.getOrgId(),
      }));
    } catch {
      const logger = await OrgListUtil.retrieveLogger();
      logger.warn(`Error querying ${devHubUsername} for ${orgIdsToQuery.length} orgIds`);
      return [];
    }
  }

  public static async reduceScratchOrgInfo(
    updatedContents: Array<Partial<Record> & ExtendedScratchOrgInfo>,
    orgs: ExtendedAuthFieldsScratch[]
  ): Promise<FullyPopulatedScratchOrgFields[]> {
    const contentMap = new Map(updatedContents.map((org) => [org.SignupUsername, org]));

    // Also create map by ScratchOrg (orgId) to handle cases where user authenticated as different user
    const contentMapByOrgId = new Map(updatedContents.map((org) => [org.ScratchOrg, org]));

    const results = orgs.map((scratchOrgInfo): FullyPopulatedScratchOrgFields | string => {
      // Try to match by username first, then by orgId
      const updatedOrgInfo =
        contentMap.get(scratchOrgInfo.username) ?? contentMapByOrgId.get(trimTo15(scratchOrgInfo.orgId));

      return updatedOrgInfo
        ? {
            ...scratchOrgInfo,
            signupUsername: updatedOrgInfo.SignupUsername,
            createdBy: updatedOrgInfo.CreatedBy.Username,
            createdDate: updatedOrgInfo.CreatedDate,
            devHubOrgId: updatedOrgInfo.devHubOrgId,
            devHubId: updatedOrgInfo.devHubOrgId,
            attributes: updatedOrgInfo.attributes,
            orgName: updatedOrgInfo.OrgName,
            edition: updatedOrgInfo.Edition,
            status: updatedOrgInfo.Status,
            expirationDate: updatedOrgInfo.ExpirationDate,
            isExpired: updatedOrgInfo.Status === 'Deleted',
            namespace: updatedOrgInfo.Namespace,
          }
        : `Can't find ${scratchOrgInfo.username} in the updated contents`;
    });

    const warnings = results.filter((result): result is string => typeof result === 'string');
    if (warnings.length) {
      const logger = await OrgListUtil.retrieveLogger();
      warnings.forEach((warning) => logger.warn(warning));
    }

    return results.filter((result): result is FullyPopulatedScratchOrgFields => typeof result !== 'string');
  }

  /**
   * Checks the org's connection. Waits for the host to resolve before it sends the request (slow for a new org).
   *
   * @returns 'Connected', or the reason the org is not connected
   */
  public static async determineConnectedStatus(org: Org): Promise<string> {
    try {
      await org.getConnection().isResolvable();
    } catch (err) {
      return authErrorHandler(err, org.getUsername() as string);
    }
    return refreshAuthStatus(org);
  }

  /**
   * Gets the connection status and, if asked, whether the org is a Dev Hub. Both requests run at once on one
   * connection; the Dev Hub result is used and saved only when the org is connected.
   */
  private static async determineConnectedStatusAndDevHub(
    username: string,
    { checkDevHub }: { checkDevHub: boolean }
  ): Promise<{ connectedStatus?: string; isDevHub?: boolean }> {
    let authInfo: AuthInfo;
    let connection: Connection;
    let org: Org;
    let orgApiVersion: string | undefined;
    try {
      authInfo = await AuthInfo.create({ username });
      orgApiVersion = (await ConfigAggregator.create()).getPropertyValue<string>(OrgConfigProperties.ORG_API_VERSION);
      // passing a version stops Connection.create looking it up before the checks
      connection = await Connection.create({
        authInfo,
        connectionOptions: { version: orgApiVersion ?? CHECK_API_VERSION },
      });
      // send nothing until the host resolves, as Connection.create does before its version lookup (slow for a new org)
      await connection.isResolvable();
      org = await Org.create({ connection });
    } catch (err) {
      return { connectedStatus: await authErrorHandler(err, username) };
    }
    // the version lookup and save Connection.create does when org-api-version is not set, run beside the checks instead of before them
    const versionLookup = orgApiVersion ? undefined : connection.retrieveMaxApiVersion().catch(() => undefined);
    if (org.getField(Org.Fields.DEV_HUB_USERNAME)) {
      await versionLookup;
      return {};
    }

    // run both at once to save a round trip; an org that is not connected also gets the dev hub query, whose result is ignored
    const [connectedStatus, isDevHub] = await Promise.all([
      refreshAuthStatus(org),
      checkDevHub ? queryIsDevHub(org) : undefined,
      versionLookup,
    ]);
    if (connectedStatus !== 'Connected' || isDevHub === undefined) {
      return { connectedStatus };
    }
    try {
      await authInfo.save({ isDevHub });
      return { connectedStatus, isDevHub };
    } catch {
      return { connectedStatus, isDevHub: false };
    }
  }
}

export const identifyActiveOrgByStatus = (org: FullyPopulatedScratchOrgFields): boolean =>
  'status' in org && org.status === 'Active';

/** Identify the default orgs */
const identifyDefaultOrgs = (
  orgInfo: AuthFieldsFromFS,
  config: ConfigAggregator
): ExtendedAuthFields | ExtendedAuthFieldsScratch => {
  // remove undefined, since the config might also be undefined
  const possibleDefaults = [orgInfo.alias, orgInfo.username].filter(Boolean);
  return {
    ...orgInfo,
    isDefaultDevHubUsername: possibleDefaults.includes(config.getPropertyValue(OrgConfigProperties.TARGET_DEV_HUB)),
    isDefaultUsername: possibleDefaults.includes(config.getPropertyValue(OrgConfigProperties.TARGET_ORG)),
  };
};

type ClientApps = NonNullable<AuthFieldsFromFS['clientApps']>;

/**
 * Linked client apps with their tokens redacted and their client secret removed. The real values stay in the auth
 * file, where core reads them through `Connection.create({ clientApp })`. The shape matches core's type so the
 * command schemas don't change. Malformed entries are dropped so one bad auth file can't break the command.
 *
 * No CLI command uses client app tokens, so by design no command shows them. Core keeps them in the auth file for
 * programmatic use through `Connection.create({ clientApp })`. Don't add a way to print them (for example, to
 * `org auth show-access-token`). See W-25065965.
 */
const redactClientApps = (clientApps: ClientApps): ClientApps => {
  const redacted = secretsMessages.getMessage('redacted.clientAppToken');
  return Object.fromEntries(
    Object.entries(clientApps)
      .filter(([, app]) => isObject(app))
      .map(([name, app]) => [
        name,
        { clientId: app.clientId, oauthFlow: app.oauthFlow, accessToken: redacted, refreshToken: redacted },
      ])
  );
};

/**
 * Helper utility to remove sensitive information from a scratch org auth config. By default refreshTokens and client secrets are removed.
 * Linked client apps keep their names and client IDs, but their tokens are redacted and their client secrets removed.
 *
 * @param {*} config - scratch org auth object.
 * @param {string[]} properties - properties to exclude ex ['refreshToken', 'clientSecret']
 * @returns the config less the sensitive information.
 */
const removeRestrictedInfoFromConfig = (
  config: AuthFieldsFromFS,
  properties: string[] = ['refreshToken', 'clientSecret']
): AuthFieldsFromFS => {
  const result = omit<Omit<AuthFieldsFromFS, 'refreshToken' | 'clientSecret'>>(config, properties);
  return config.clientApps ? { ...result, clientApps: redactClientApps(config.clientApps) } : result;
};

const sandboxFilter = (org: AuthFieldsFromFS): boolean => Boolean(org.isSandbox);
const regularOrgFilter = (org: AuthFieldsFromFS): boolean => !org.isSandbox && !org.isDevHub;
const devHubFilter = (org: AuthFieldsFromFS): boolean => Boolean(org.isDevHub);

// same fixed version @salesforce/core uses for its dev hub check at login (AuthInfo.determineIfDevHub)
const CHECK_API_VERSION = '51.0';

/**
 * Same check as Org.determineIfDevHubOrg in @salesforce/core, without saving the result; keep the query in step with it
 * https://github.com/forcedotcom/sfdx-core/blob/main/src/org/org.ts
 */
const queryIsDevHub = async (org: Org): Promise<boolean> => {
  try {
    await org.getConnection().query('SELECT Id FROM ScratchOrgInfo limit 1');
    return true;
  } catch {
    return false;
  }
};

const refreshAuthStatus = (org: Org): Promise<string> =>
  org.refreshAuth().then(
    () => 'Connected',
    (err: unknown) => authErrorHandler(err, org.getUsername() as string)
  );

const authErrorHandler = async (err: unknown, username: string): Promise<string> => {
  const error = err as SfError;
  const logger = await OrgListUtil.retrieveLogger();
  logger.trace(`error refreshing auth for org: ${username}`);
  logger.trace(error);
  // Orgs under maintenance return html as the error message.
  if (error.message.includes('maintenance')) return 'Down (Maintenance)';
  // handle other potential html responses
  if (error.message.includes('<html>') || error.message.includes('<!DOCTYPE HTML>')) return 'Bad Response';
  return error.code ?? error.message;
};
