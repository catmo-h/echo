import {spawnSync} from 'node:child_process';

export const signingIdentity=process.env.ECHO_SIGNING_IDENTITY?.trim() || '-';
if(signingIdentity!=='-'&&!/^[0-9a-f]{40}$/i.test(signingIdentity)) {
 throw new Error('ECHO_SIGNING_IDENTITY must be a certificate SHA-1 fingerprint.');
}
export const adHocSigning=signingIdentity==='-';

export function signProduct(target) {
 const args=['-s',signingIdentity,'-f','--deep','--timestamp=none',target];
 const result=spawnSync('/usr/bin/codesign',args,{stdio:'inherit',timeout:180000});
 if(result.error)throw new Error('Code signing failed: '+result.error.message);
 if(result.status!==0)throw new Error('Code signing failed ('+(result.status??result.signal)+').');
}
