import {build} from 'esbuild';
import {access,copyFile} from 'node:fs/promises';
await build({entryPoints:['src/backend/service.ts'],bundle:true,platform:'node',target:'node22',format:'cjs',outfile:'dist/backend.cjs',sourcemap:false,loader:{'.wav':'binary'}});
// A prepared development media runtime must use the current worker protocol too.
const mediaPrepared=await access('.media/manifest.json').then(()=>true,error=>{if(error.code==='ENOENT')return false;throw error;});
if(mediaPrepared)for (const file of ['transcribe-local.py','proofread.py','media-runtime.py']) await copyFile('scripts/'+file,'.media/'+file);
