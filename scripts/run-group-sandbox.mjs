import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync,copyFileSync,chmodSync,mkdirSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve,join} from 'node:path';
import assert from 'node:assert/strict';

assert.equal(process.platform,'linux','Unsupported rehearsal platform. Requires Linux x64, Docker, Landlock and seccomp.');
assert.equal(process.arch,'x64');
const image='node:24-bookworm@sha256:94e2ee3f505eff24c7ce2b866a6df9285f9652c42c9beefd1070ec3effc13e1f';
const root=mkdtempSync(join(tmpdir(),'tees4-boundary-'));
let id;
try {
  chmodSync(root,0o755);
  mkdirSync(join(root,'config'));
  copyFileSync('config/mockupify-approved-v1.json',join(root,'config/mockupify-approved-v1.json'));
  for(const d of ['dist','node_modules']) mkdirSync(join(root,d));
  writeFileSync(join(root,'package.json'),'');
  execFileSync('cc',['-static','-Wall','-Werror','scripts/group-sandbox.c','-o',join(root,'guard')]);
  copyFileSync('scripts/group-preflight.mjs',join(root,'preflight.mjs'));
  const args=['create','--network=none','--ipc=none','--read-only','--cap-drop=ALL',
    '--security-opt=no-new-privileges','--user=65534:65534','--workdir=/work',
    '--pids-limit=96','--memory=2g','--tmpfs=/tmp:rw,noexec,nodev,nosuid,size=512m,mode=1777'];
  for(const [src,dst] of [[root,'/work'],['dist','/work/dist'],['node_modules','/work/node_modules'],['package.json','/work/package.json']])
    args.push('--mount','type=bind,src='+resolve(src)+',dst='+dst+',readonly');
  // Bind targets are created before mounting the read-only parent.
  id=execFileSync('docker',[...args,'--entrypoint=/work/guard',image],{encoding:'utf8'}).trim();
  const [c]=JSON.parse(execFileSync('docker',['inspect',id],{encoding:'utf8'}));
  assert.equal(c.HostConfig.NetworkMode,'none');
  assert.equal(c.HostConfig.ReadonlyRootfs,true);
  assert.equal(c.HostConfig.Privileged,false);
  assert.deepEqual(c.Mounts.filter(m=>m.Type==='bind').map(m=>[m.Destination,m.RW]).sort(),
    ['/work','/work/dist','/work/node_modules','/work/package.json'].map(x=>[x,false]));
  const out=execFileSync('docker',['start','-a',id],{encoding:'utf8',timeout:180000});
  console.log(out);
  assert.equal(execFileSync('docker',['inspect','-f','{{.State.ExitCode}}',id],{encoding:'utf8'}).trim(),'0');
  assert.match(out,/ISOLATION PASS/);
  const families=['7266042326','5412199015','2901009900'];
  const cases=['none','revision','supplier','identity','uncertain'];
  assert.deepEqual([...out.matchAll(/^FOUR ROW PASS (\d+)$/gm)].map(m=>m[1]).sort(),[...families].sort());
  assert.deepEqual([...out.matchAll(/^✔ isolated four-row (\d+ \w+) \(/gm)].map(m=>m[1]).sort(),
    families.flatMap(id=>cases.map(name=>id+' '+name)).sort());
  assert.match(out,/^ℹ pass 15$/m);
  assert.match(out,/^ℹ skipped 0$/m);
} finally {
  try { if(id) execFileSync('docker',['rm','-f',id]); }
  finally { rmSync(root,{recursive:true,force:true}); }
}
