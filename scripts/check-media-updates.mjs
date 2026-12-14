// Controlled update results. These tests do not download or run external packages.
import assert from 'node:assert/strict';
import path from 'node:path';

export async function checkMediaUpdates(page,qa) {
  page.setDefaultTimeout(5500);
  const button=name=>page.getByRole('button',{name,exact:true});
  const tools=button('本机工具状态');
  const calls=kind=>page.evaluate(kind=>window.__calls.filter(([name])=>name===kind).map(call=>call.slice(1)),kind);
  const setResult=(result,hold=false)=>page.evaluate(({result,hold})=>{
    window.__mediaResult=result; window.__holdMedia=hold; window.__releaseMedia=null;
  },{result,hold});
  const current={state:'current',currentVersion:'2026.12.12'};
  const available={state:'available',currentVersion:'2026.10.26',latestVersion:'2026.12.12'};
  await page.goto('http://127.0.0.1:51799/?updates');
  await page.locator('.nav-update').waitFor();
  await button('设置').click();
  await tools.getByText('立即更新').waitFor();
  assert.deepEqual(await calls('mediaUpdate'),[['auto']]);
  assert.match(await tools.textContent(),/2026.10.26 → 2026.12.12/);
  const sizes=await page.locator('.settings-card').evaluateAll(rows=>rows.map(row=>{
    const info=row.querySelector('.settings-summary');
    const items=info.querySelector('.dependency-items');
    return [row.offsetHeight,info.clientWidth>=info.scrollWidth,!items||[...items.children].every(item=>item.scrollWidth<=item.clientWidth+1)];
  }));
  assert.ok(sizes.length===4&&new Set(sizes.map(([height])=>height)).size===1&&sizes.every(row=>row[1]&&row[2]),JSON.stringify(sizes));
  await page.screenshot({path:path.join(qa,'frontend-update-available-fixture.png')});

  await setResult({state:'recovered',currentVersion:available.currentVersion,message:'验证失败，已回退。'});
  await tools.click();
  await tools.getByText('重试更新').waitFor();
  assert.match(await tools.textContent(),/已回退/);
  await setResult({...current,updated:true});
  await tools.click();
  await page.locator('.toast').filter({hasText:'组件已更新'}).waitFor();
  await tools.getByText('重新检测').waitFor();
  await setResult(current);
  await tools.click();
  await page.locator('.toast').filter({hasText:'已是最新'}).waitFor();
  await setResult(available);
  await tools.click();
  await tools.getByText('立即更新').waitFor();
  assert.deepEqual(await calls('mediaUpdate'),[['auto'],['install'],['install'],['check'],['check']]);
  await page.locator('.advanced-settings summary').click();
  await page.getByLabel('视频获取程序路径',{exact:true}).fill('/tmp/fixture-downloader');
  assert.ok(await tools.isDisabled());
  await button('保存设置').click();
  await tools.getByText(/自定义/).waitFor();
  assert.equal(await page.locator('.nav-update').count(),0);
  await tools.click();
  assert.equal((await calls('mediaUpdate')).length,5);
  await page.getByLabel('视频获取程序路径',{exact:true}).fill('');
  await button('保存设置').click();
  await tools.getByText('立即更新').waitFor();
  assert.deepEqual((await calls('mediaUpdate')).at(-1),['auto']);

  // A failed repair of a complete lesson must not rerun a destructive request.
  await button('发现视频').click();
  await page.evaluate(()=>window.__emit({ready:true}));
  await button('开始精听').click();
  await page.locator('.transcript-row').first().waitFor();
  await page.evaluate(()=>{
    const failure={videoId:'abcdefghijk',id:'repair',stage:'字幕处理失败',status:'error',failure:'component',error:'视频获取组件可能需要更新。'};
    window.__publishJob(failure);
  });
  await setResult({...current,updated:true});
  await button('更新组件').click();
  await page.locator('.toast').filter({hasText:'原字幕已保留'}).waitFor();
  assert.equal((await calls('prepare')).length,0);
  assert.ok(await page.locator('.transcript-row').count()>0);

  // No lesson on disk. Reproduce a component failure as both an event and an RPC rejection.
  await button('发现视频').click();
  await page.evaluate(()=>{
    window.tingju.prepareVideo=async (videoId,force)=>{
      window.__calls.push(['prepare',videoId,force]);
      const job={videoId,id:'download',status:'error',stage:'字幕处理失败',failure:'component',error:'视频获取组件可能需要更新。'};
      if (!window.__allowPrepare) {
        window.__publishJob(job);
        throw Error(job.error);
      }
      const result={...window.__fixtureData.videos[0],id:videoId};
      window.__publishJob({...job,status:'complete',stage:'已完成',error:undefined,failure:undefined});
      return structuredClone(result);
    };
    window.__emit({videoId:'abcdefghij2',ready:true});
  });
  await button('开始精听').click();
  const upgrade=button('更新并重试');
  await upgrade.waitFor();
  assert.equal(await page.locator('.error-banner').count(),0);
  await page.screenshot({path:path.join(qa,'frontend-update-retry-fixture.png')});
  await setResult(current);
  await upgrade.click();
  await page.locator('.component-feedback').filter({hasText:'已是最新'}).waitFor();
  await setResult({state:'failed',currentVersion:'2026.10.26',message:'本次更新未完成。'});
  await upgrade.click();
  await page.locator('.component-feedback').filter({hasText:'本次更新未完成'}).waitFor();
  assert.equal((await calls('prepare')).length,1);
  await setResult({...current,updated:true},true);
  await upgrade.click();
  await page.waitForFunction(()=>!!window.__releaseMedia);
  assert.ok(await button('更新中…').isDisabled());
  await page.evaluate(()=>window.__emit({videoId:'abcdefghij3',ready:true}));
  await page.waitForFunction(()=>window.__calls.some(c=>c[0]==='prepare'&&c[1]==='abcdefghij3'));
  await page.evaluate(()=>{window.__holdMedia=false;window.__releaseMedia();});
  await upgrade.waitFor();
  assert.equal((await calls('prepare')).length,2);
  await page.evaluate(()=>{window.__allowPrepare=true;});
  await upgrade.click();
  await page.locator('.job-panel.complete').waitFor();
  assert.deepEqual((await calls('prepare')).at(-1),['abcdefghij3',false]);
  assert.equal((await calls('prepare')).length,3);
  await page.evaluate(()=>window.__publishJob({videoId:'abcdefghij3',id:'net',stage:'字幕处理失败',status:'error',failure:'network',error:'请检查网络。'}));
  await page.locator('.job-panel').filter({hasText:'请检查网络'}).waitFor();
  assert.equal(await upgrade.count()+await button('更新组件').count(),0);
}
