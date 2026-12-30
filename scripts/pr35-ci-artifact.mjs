import {resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {readJson, sha256, verifyManifest} from './pr35-release-preflight.mjs';

export const revision = '4d897b0399e1ba1a0fdcc9664330ecb0fbcdb6a1';
export const manifestPin = 'c3fc3275bafff9505132c521f02413dd9b0f0dd645fdd7fd6f6c859f144f3be7';
export const manifestPath = fileURLToPath(new URL('../config/pr35-release/runtime-budget-4d897b0-win-node24.json', import.meta.url));

export function classify(files) {
  const result = {runtime: 0, tests: 0, fixtures: 0};
  for (const {file} of files) {
    if (/^src\/(?:[a-z0-9-]+\/)*[a-z0-9-]+\.(?:js|mjs)$/.test(file)) result.runtime++;
    else if (/^test\/[a-z0-9-]+\.test\.js$/.test(file)) result.tests++;
    else if (file === 'test/catalog-memory-fixture.js' || file === 'test/mockupify-writer-fixture.js') result.fixtures++;
    else throw new Error('Unclassified candidate output.');
  }
  return result;
}

export async function verifyCandidate(build, path = manifestPath) {
  if (await sha256(path) !== manifestPin) throw new Error('Reviewed candidate manifest digest differs.');
  const manifest = readJson(path);
  const categories = classify(manifest.files);
  if (categories.runtime !== 140 || categories.tests !== 64 || categories.fixtures !== 2) throw new Error('Reviewed candidate classes differ.');
  return {...await verifyManifest(build, manifest, revision), categories};
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const result = await verifyCandidate(process.argv[2]);
    console.log(JSON.stringify(result));
    if (!result.ok) process.exitCode = 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
