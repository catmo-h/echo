#!/usr/bin/env node
/** 把 native/AppIcon.svg 渲染成 native/AppIcon.icns。只在图标设计改动后运行；打包脚本直接使用生成好的 icns。 */
import {chromium} from 'playwright';
import {readFile,mkdtemp,mkdir,cp,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {run} from './verify-package.mjs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const svg=await readFile(path.join(root,'native','AppIcon.svg'),'utf8');
const stage=await mkdtemp(path.join(os.tmpdir(),'tingju-icon-')),iconset=path.join(stage,'AppIcon.iconset');
await mkdir(iconset);
const sizes=[['icon_16x16',16],['icon_16x16@2x',32],['icon_32x32',32],['icon_32x32@2x',64],['icon_128x128',128],['icon_128x128@2x',256],['icon_256x256',256],['icon_256x256@2x',512],['icon_512x512',512],['icon_512x512@2x',1024]];
const browser=await chromium.launch({executablePath:process.env.TINGJU_CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true});
try{
 const page=await browser.newPage({deviceScaleFactor:1});
 for(const [name,size] of sizes){
  await page.setViewportSize({width:size,height:size});
  await page.setContent(`<style>html,body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`);
  await page.screenshot({path:path.join(iconset,`${name}.png`),omitBackground:true});
 }
}finally{await browser.close();}
const target=path.join(root,'native','AppIcon.icns'),preview=path.join(root,'work','qa','app-icon.png');
await run('/usr/bin/iconutil',['-c','icns','-o',target,iconset]);
await mkdir(path.dirname(preview),{recursive:true});
await cp(path.join(iconset,'icon_512x512@2x.png'),preview);
await rm(stage,{recursive:true});
console.log(JSON.stringify({icns:target,preview},null,2));
