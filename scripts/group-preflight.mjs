import assert from 'node:assert/strict';
import {readFileSync,existsSync,writeFileSync,statfsSync} from 'node:fs';
import {connect} from 'node:net';
import {homedir,tmpdir} from 'node:os';
assert.equal(process.platform,'linux');
assert.equal(process.getuid(),65534);
assert.deepEqual(Object.keys(process.env).sort(),['HOME','PATH','TMPDIR']);
assert.equal(homedir(),'/tmp');
assert.equal(tmpdir(),'/tmp');
assert.equal(statfsSync('/tmp').type,0x01021994);
const status=readFileSync('/proc/self/status','utf8');
for(const pattern of [/^NoNewPrivs:\s+1$/m,/^Seccomp:\s+2$/m,/^CapEff:\s+0+$/m]) assert.match(status,pattern);
assert.equal(readFileSync('/proc/net/route','utf8').trim().split('\n').length,1);
for(const p of ['/root/.config','/tmp/.config','/tmp/.aws','/tmp/.git-credentials','/work/.git','/run/secrets','/var/run/docker.sock'])
  assert.equal(existsSync(p),false);
for(const p of ['/','/work','/work/dist','/work/node_modules','/work/package.json']){
  const mount=readFileSync('/proc/self/mountinfo','utf8').split('\n').find(line=>line.split(' ')[4]===p);
  assert.ok(mount?.split(' ')[5].split(',').includes('ro'),p);
}
for(const path of ['/work/dist/forbidden','/work/forbidden','/forbidden','/dev/shm/forbidden'])
  assert.throws(()=>writeFileSync(path,'blocked',{flag:'wx'}),e=>['EROFS','EACCES','ENOENT'].includes(e.code));
writeFileSync('/tmp/isolation-probe','ok',{flag:'wx'});
for(const [host,port] of [['192.0.2.1',443],['169.254.169.254',80],['192.0.2.1',53],['127.0.0.1',443]]){
  await assert.rejects(new Promise((resolve,reject)=>{
    const socket=connect({host,port},()=>{socket.destroy();resolve()});
    socket.once('error',reject);
  }),{code:'EPERM'});
}
console.log('ISOLATION PASS: sockets including descendant, metadata, DNS port, loopback, credentials, mounts and negative writes');
globalThis[Symbol.for('tees4.isolated.group')]=true;
await import('./dist/test/mockupify-export-group.test.js');
