//! File bytes in an S3 or R2 bucket, through the same client the backups use.

import {prefixedObjects} from '@pairlobby/server-core';
import type {ObjectStore} from '@pairlobby/server-core';

import {s3Client} from './s3.js';
import type {S3Environment} from './s3.js';
import type {RelayFilesSettings} from './settings.js';

/** Region and credentials come from the environment, as for backups. */
export function fileObjects(settings: RelayFilesSettings, environment: S3Environment = process.env): ObjectStore {
    const region = environment['AWS_REGION'] || environment['AWS_DEFAULT_REGION'] || 'us-east-1';
    return prefixedObjects(s3Client({bucket: settings.bucket, region, ...(settings.endpoint ? {endpoint: settings.endpoint} : {})}), settings.prefix);
}
