import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {chromium} from 'playwright';

// Explicit synthetic React fixture: verifies saved row callbacks receive the
// updated timing evidence; does not establish media playback or recognition.
test('memoized transcript bookmarks retain updated Japanese joins and original timing evidence',async()=>{
 const bundle=await build({stdin:{contents:`
 import React from 'react';import{createRoot}from'react-dom/client';import{flushSync}from'react-dom';import{TranscriptRows}from'./src/renderer/TranscriptRows';
 const root=createRoot(document.getElementById('root'));
 const props={activeId:'fixture-cue',subtitleMode:'both',practiceMode:'watch',savedIds:new Set(),rangeStart:null,rangeEnd:null,activeRow:{current:null},jump(){},lookup(){},selectText(){},toggleSaved(caption){window.picked=structuredClone(caption)},revealEnglish(){}};
 window.renderCaption=caption=>flushSync(()=>root.render(React.createElement(TranscriptRows,{...props,captions:[caption]})));
 `,resolveDir:process.cwd(),loader:'tsx'},bundle:true,write:false,format:'iife',platform:'browser',define:{'process.env.NODE_ENV':'"production"'}});
 const browser=await chromium.launch({executablePath:process.env.TINGJU_CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true,chromiumSandbox:true});
 try{
  const page=await browser.newPage();await page.setContent('<div id="root"></div>');await page.addScriptTag({content:bundle.outputFiles[0].text});
  const caption={id:'fixture-cue',start:1,end:3,text:'AIを学ぶ。',translation:'学习 AI。',source:'automatic',words:[{text:'A',start:1,end:1.2},{text:'I',start:1.2,end:1.4,joinLeft:false},{text:'を学ぶ。',start:1.4,end:3}],original:{text:'AIを学ぶ。',translation:'学习 AI。',start:1,end:3,words:[{text:'AIを学ぶ。',start:1,end:3}],sourceTiming:{start:1,end:3,words:[{text:'AIを学ぶ。',start:1,end:3}]}}};
  const save=async value=>{await page.evaluate(c=>window.renderCaption(c),value);await page.getByRole('button',{name:'收藏句子',exact:true}).click();return page.evaluate(()=>window.picked);};
  assert.deepEqual(await save(caption),caption);
  const joined=structuredClone(caption);joined.words[1].joinLeft=true;
  assert.deepEqual(await save(joined),joined,'bookmark retained stale Japanese token-join evidence');
  const original=structuredClone(joined);original.original.words[0].start=1.1;original.original.sourceTiming.words[0].start=1.15;original.original.timingAdjusted=true;original.original.userOffset=.1;original.original.imported=true;
  assert.deepEqual(await save(original),original,'bookmark retained stale original/source timing evidence');
  const source=structuredClone(original);source.sourceTiming={start:.5,end:2.5,words:[{text:'AIを学ぶ。',start:.5,end:2.5}]};source.pendingOrganization=true;
  assert.deepEqual(await save(source),source,'bookmark retained stale source timing or organization status');
 }finally{await browser.close();}
});
