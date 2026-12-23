"""Offline click-to-frame check. Optional Python Playwright and system Chromium."""
from pathlib import Path
from playwright.sync_api import sync_playwright
import subprocess,os
root=Path(__file__).resolve().parents[1]
proc=subprocess.Popen(['node','scripts/view-fixture.cjs'],cwd=root,stdout=subprocess.PIPE,text=True)
try:
 url=proc.stdout.readline().strip()
 with sync_playwright() as pw:
  for software in [False,True]:
   browser=pw.chromium.launch(executable_path=os.getenv('CHROMIUM','/usr/bin/chromium'),args=['--no-sandbox']+(['--disable-webgl'] if software else ['--enable-unsafe-swiftshader','--use-angle=swiftshader']))
   for edition in ['Java','Bedrock']:
    page=browser.new_page(viewport={'width':390 if software else 1120,'height':840})
    errors=[];requests=[]
    page.on('pageerror',lambda e:errors.append(str(e)))
    page.on('request',lambda r:requests.append(r.url))
    page.set_default_timeout(6000)
    session=page.context.new_cdp_session(page)
    session.send('Network.enable')
    session.send('Network.emulateNetworkConditions',dict(offline=False,latency=90,downloadThroughput=625000,uploadThroughput=200000))
    page.goto(url)
    page.locator('#edition'+edition).click()
    page.locator('button.view-action:visible').click()
    try:
     page.wait_for_function('document.getElementById("viewDialog").classList.contains("has-frame")')
    except Exception:
     print(page.locator('#viewStatus').text_content(),errors,flush=True);raise
    ms=page.evaluate('worldRenderer.firstMs')
    mode=page.evaluate("worldRenderer.software?'CPU':'WebGL'")
    status=page.locator('#viewStatus').text_content()
    print(edition,mode,ms,'ms',status,flush=True)
    assert ms<2000 and 'Vanilla textures' in status
    assert (mode=='CPU')==software and not errors,errors
    assert page.evaluate('worldRenderer.uploaded>=15')
    assert page.evaluate("""()=>{
      const c=document.createElement('canvas');c.width=40;c.height=30;
      const g=c.getContext('2d');g.drawImage(document.querySelector('#worldCanvas'),0,0,40,30);
      return new Set(new Uint32Array(g.getImageData(0,0,40,30).data.buffer)).size>20;
    }""")
    page.wait_for_function('worldRenderer.last?.far?.range===256')
    page.select_option('#viewRange','32')
    page.wait_for_function('worldRenderer.last?.n===65')
    if os.getenv('DM_VIEW_CAPTURE'):page.screenshot(path=os.getenv('DM_VIEW_CAPTURE')+'/'+edition+mode+'.png')
    page.locator('#viewDialog [data-close]').click()
    page.wait_for_function('worldRenderer===null')
    assert not any('/api/viewer-assets/' in r for r in requests)
    assert not errors,errors
    page.close()
   browser.close()
finally:
 proc.terminate();proc.wait(timeout=6)
